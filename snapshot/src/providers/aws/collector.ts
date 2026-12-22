import { parseUntrustedJsonObject } from "../../schema.js";
import type {
  CollectionContext,
  CollectorError,
  NormalizedResource,
  ProviderCollectionResult,
  ProviderCollector,
} from "../../types.js";
import {
  createAwsSdkClientAdapter,
  type AwsClientAdapter,
  type AwsTemporaryCredentials,
} from "./client.js";
import {
  GLOBAL_RECORDER_REGION,
  type AwsCollectorConfig,
} from "./config.js";

const COLLECTOR_VERSION = "1.0.0";
const MAX_PAGES = 100;

/**
 * AWS Config SQL expression selecting configuration metadata across all recorded
 * resource types in the `stakwork` aggregator.
 */
const AGGREGATOR_QUERY =
  "SELECT resourceId, resourceType, resourceName, accountId, awsRegion, arn, configuration, tags, resourceCreationTime";

function extractTagsMap(rawTags: unknown): Record<string, string> | undefined {
  if (!rawTags) return undefined;
  if (Array.isArray(rawTags)) {
    const out: Record<string, string> = {};
    for (const item of rawTags) {
      if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>;
        const key = typeof rec.key === "string" ? rec.key : typeof rec.Key === "string" ? rec.Key : null;
        if (key) {
          const val = rec.value ?? rec.Value ?? "";
          out[key] = String(val);
        }
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  if (typeof rawTags === "object") {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawTags as Record<string, unknown>)) {
      out[k] = v == null ? "" : String(v);
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
}

function asString(val: unknown): string | undefined {
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

export class AwsCollector implements ProviderCollector {
  readonly provider = "aws" as const;
  readonly version = COLLECTOR_VERSION;

  private readonly config: AwsCollectorConfig;
  private readonly client: AwsClientAdapter;

  constructor(config: AwsCollectorConfig, client?: AwsClientAdapter) {
    this.config = config;
    this.client = client ?? createAwsSdkClientAdapter(config.aggregatorRegion);
  }

  async collect(ctx: CollectionContext): Promise<ProviderCollectionResult> {
    const collectedAt = ctx.now.toISOString();
    const resources: NormalizedResource[] = [];
    const errors: CollectorError[] = [];
    const accounts = new Set<string>();
    const regions = new Set<string>(this.config.activeRegions);

    const sessionPrefix = this.config.roleSessionName ?? "stadeum-snapshot";

    // Primary account credentials for Config aggregator + Resource Explorer.
    const primaryTarget = this.config.targetAccounts[0];
    if (!primaryTarget) {
      throw new Error("AwsCollector requires at least one targetAccount to assume aws-advisor-read");
    }

    let primaryCreds: AwsTemporaryCredentials | null = null;
    try {
      primaryCreds = await this.client.assumeRole({
        roleArn: primaryTarget.roleArn,
        roleSessionName: `${sessionPrefix}-${primaryTarget.accountId}`,
        externalId: primaryTarget.externalId,
      });
    } catch (err) {
      errors.push({
        source: "aws-config",
        accountId: primaryTarget.accountId,
        region: this.config.aggregatorRegion,
        operation: "sts:AssumeRole",
        message: err instanceof Error ? err.message : String(err),
      });
    }

    // 1. Collect from AWS Config Aggregator (`stakwork`)
    if (primaryCreds) {
      await this.collectFromConfigAggregator(
        primaryCreds,
        collectedAt,
        resources,
        errors,
        accounts,
        regions,
      );

      // 2. Collect from AWS Resource Explorer
      await this.collectFromResourceExplorer(
        primaryCreds,
        collectedAt,
        resources,
        errors,
        accounts,
        regions,
      );
    }

    // 3. Collect fixed Describe* allowlist per target account (cross-account hops from Lambda)
    for (const target of this.config.targetAccounts) {
      accounts.add(target.accountId);
      let creds: AwsTemporaryCredentials;
      if (target.accountId === primaryTarget.accountId && primaryCreds) {
        creds = primaryCreds;
      } else {
        try {
          creds = await this.client.assumeRole({
            roleArn: target.roleArn,
            roleSessionName: `${sessionPrefix}-${target.accountId}`,
            externalId: target.externalId,
          });
        } catch (err) {
          errors.push({
            source: "aws-describe",
            accountId: target.accountId,
            operation: "sts:AssumeRole",
            message: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
      }

      // Global resources collected in us-east-1 only (matches global Config recording policy)
      try {
        const globalBatch = await this.client.describeGlobalResources({
          region: GLOBAL_RECORDER_REGION,
          credentials: creds,
        });
        for (const bucket of globalBatch.s3Buckets) {
          const name = asString(bucket.Name) ?? "unknown-bucket";
          resources.push({
            id: `arn:aws:s3:::${name}`,
            type: "AWS::S3::Bucket",
            accountId: target.accountId,
            region: "global",
            source: "aws-describe",
            name,
            capturedAt: collectedAt,
            configuration: bucket,
          });
        }
        for (const role of globalBatch.iamRoles) {
          const id = asString(role.Arn) ?? asString(role.RoleId) ?? "unknown-role";
          const name = asString(role.RoleName);
          resources.push({
            id,
            type: "AWS::IAM::Role",
            accountId: target.accountId,
            region: "global",
            source: "aws-describe",
            ...(name ? { name } : {}),
            capturedAt: collectedAt,
            configuration: role,
            ...(extractTagsMap(role.Tags) ? { tags: extractTagsMap(role.Tags) } : {}),
          });
        }
        if (Object.keys(globalBatch.iamAccountSummary).length > 0) {
          resources.push({
            id: `arn:aws:iam::${target.accountId}:account-summary`,
            type: "AWS::IAM::AccountSummary",
            accountId: target.accountId,
            region: "global",
            source: "aws-describe",
            name: "account-summary",
            capturedAt: collectedAt,
            configuration: globalBatch.iamAccountSummary,
          });
        }
      } catch (err) {
        errors.push({
          source: "aws-describe",
          accountId: target.accountId,
          region: GLOBAL_RECORDER_REGION,
          operation: "describeGlobalResources",
          message: err instanceof Error ? err.message : String(err),
        });
      }

      // Regional Describe* allowlist across every active region (us-east-1, us-east-2)
      for (const region of this.config.activeRegions) {
        try {
          const batch = await this.client.describeRegionalResources({
            region,
            credentials: creds,
          });
          this.appendRegionalResources(target.accountId, region, collectedAt, batch, resources);
        } catch (err) {
          errors.push({
            source: "aws-describe",
            accountId: target.accountId,
            region,
            operation: "describeRegionalResources",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return {
      provider: this.provider,
      collectedAt,
      accounts: Array.from(accounts).sort(),
      regions: Array.from(regions).sort(),
      resources,
      errors,
    };
  }

  private async collectFromConfigAggregator(
    credentials: AwsTemporaryCredentials,
    collectedAt: string,
    resources: NormalizedResource[],
    errors: CollectorError[],
    accounts: Set<string>,
    regions: Set<string>,
  ): Promise<void> {
    let nextToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      try {
        const res = await this.client.selectAggregateResourceConfig({
          region: this.config.aggregatorRegion,
          aggregatorName: this.config.aggregatorName,
          expression: AGGREGATOR_QUERY,
          nextToken,
          credentials,
        });

        for (const rawJson of res.results) {
          try {
            const row = parseUntrustedJsonObject(rawJson);
            const id = asString(row.arn) ?? asString(row.resourceId);
            const type = asString(row.resourceType);
            const accountId = asString(row.accountId);
            const region = asString(row.awsRegion) ?? "global";
            if (!id || !type || !accountId) continue;

            accounts.add(accountId);
            if (region !== "global") regions.add(region);

            const cfg =
              typeof row.configuration === "object" &&
              row.configuration !== null &&
              !Array.isArray(row.configuration)
                ? (row.configuration as Record<string, unknown>)
                : typeof row.configuration === "string"
                  ? parseUntrustedJsonObject(row.configuration)
                  : {};

            const name = asString(row.resourceName);
            const tags = extractTagsMap(row.tags);

            resources.push({
              id,
              type,
              accountId,
              region,
              source: "aws-config",
              ...(name ? { name } : {}),
              capturedAt: collectedAt,
              configuration: cfg,
              ...(tags ? { tags } : {}),
            });
          } catch (parseErr) {
            errors.push({
              source: "aws-config",
              region: this.config.aggregatorRegion,
              operation: "parseAggregateResourceConfig",
              message: parseErr instanceof Error ? parseErr.message : String(parseErr),
            });
          }
        }

        nextToken = res.nextToken;
        if (!nextToken) break;
      } catch (err) {
        errors.push({
          source: "aws-config",
          region: this.config.aggregatorRegion,
          operation: "config:SelectAggregateResourceConfig",
          message: err instanceof Error ? err.message : String(err),
        });
        break;
      }
    }
  }

  private async collectFromResourceExplorer(
    credentials: AwsTemporaryCredentials,
    collectedAt: string,
    resources: NormalizedResource[],
    errors: CollectorError[],
    accounts: Set<string>,
    regions: Set<string>,
  ): Promise<void> {
    let nextToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      try {
        const res = await this.client.searchResourceExplorer({
          region: this.config.aggregatorRegion,
          viewArn: this.config.resourceExplorerViewArn,
          queryString: "*",
          nextToken,
          credentials,
        });

        for (const item of res.resources) {
          accounts.add(item.owningAccountId);
          if (item.region !== "global") regions.add(item.region);
          const tagsProp = item.properties?.find((p) => p.name === "tags");
          const tags = extractTagsMap(tagsProp?.data);

          resources.push({
            id: item.arn,
            type: item.resourceType,
            accountId: item.owningAccountId,
            region: item.region,
            source: "aws-resource-explorer",
            capturedAt: item.lastReportedAt ?? collectedAt,
            configuration: {
              ...(item.service ? { service: item.service } : {}),
              ...(item.properties ? { properties: item.properties } : {}),
            },
            ...(tags ? { tags } : {}),
          });
        }

        nextToken = res.nextToken;
        if (!nextToken) break;
      } catch (err) {
        errors.push({
          source: "aws-resource-explorer",
          region: this.config.aggregatorRegion,
          operation: "resource-explorer-2:Search",
          message: err instanceof Error ? err.message : String(err),
        });
        break;
      }
    }
  }

  private appendRegionalResources(
    accountId: string,
    region: string,
    capturedAt: string,
    batch: Awaited<ReturnType<AwsClientAdapter["describeRegionalResources"]>>,
    out: NormalizedResource[],
  ): void {
    const pushList = (
      items: Array<Record<string, unknown>>,
      type: string,
      idField: string,
      nameField?: string,
      tagsField = "Tags",
    ) => {
      for (const item of items) {
        const id = asString(item[idField]);
        if (!id) continue;
        const name = nameField ? asString(item[nameField]) : undefined;
        const tags = extractTagsMap(item[tagsField]);
        out.push({
          id,
          type,
          accountId,
          region,
          source: "aws-describe",
          ...(name ? { name } : {}),
          capturedAt,
          configuration: item,
          ...(tags ? { tags } : {}),
        });
      }
    };

    pushList(batch.ec2Instances, "AWS::EC2::Instance", "InstanceId");
    pushList(batch.ec2Vpcs, "AWS::EC2::VPC", "VpcId");
    pushList(batch.ec2SecurityGroups, "AWS::EC2::SecurityGroup", "GroupId", "GroupName");
    pushList(batch.ec2Subnets, "AWS::EC2::Subnet", "SubnetId");
    pushList(batch.ec2RouteTables, "AWS::EC2::RouteTable", "RouteTableId");
    pushList(batch.rdsInstances, "AWS::RDS::DBInstance", "DBInstanceArn", "DBInstanceIdentifier", "TagList");
    pushList(batch.rdsClusters, "AWS::RDS::DBCluster", "DBClusterArn", "DBClusterIdentifier", "TagList");
    pushList(batch.lambdaFunctions, "AWS::Lambda::Function", "FunctionArn", "FunctionName");
    pushList(batch.ecsClusters, "AWS::ECS::Cluster", "clusterArn", "clusterName", "tags");
    pushList(batch.kmsKeys, "AWS::KMS::Key", "Arn", "KeyId");
    pushList(batch.cloudTrailTrails, "AWS::CloudTrail::Trail", "TrailARN", "Name");
    pushList(batch.secretsMetadata, "AWS::SecretsManager::Secret", "ARN", "Name");
    pushList(batch.ssmInstances, "AWS::SSM::ManagedInstance", "InstanceId", "ComputerName");
  }
}
