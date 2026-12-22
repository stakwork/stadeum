import {
  ConfigServiceClient,
  SelectAggregateResourceConfigCommand,
} from "@aws-sdk/client-config-service";
import {
  ResourceExplorer2Client,
  SearchCommand,
} from "@aws-sdk/client-resource-explorer-2";
import {
  DescribeInstancesCommand,
  DescribeRouteTablesCommand,
  DescribeSecurityGroupsCommand,
  DescribeSubnetsCommand,
  DescribeVpcsCommand,
  EC2Client,
} from "@aws-sdk/client-ec2";
import { DescribeClustersCommand, ECSClient, ListClustersCommand } from "@aws-sdk/client-ecs";
import { GetAccountSummaryCommand, IAMClient, ListRolesCommand } from "@aws-sdk/client-iam";
import { DescribeKeyCommand, KMSClient, ListKeysCommand } from "@aws-sdk/client-kms";
import { DescribeTrailsCommand, CloudTrailClient } from "@aws-sdk/client-cloudtrail";
import { LambdaClient, ListFunctionsCommand } from "@aws-sdk/client-lambda";
import { DescribeDBClustersCommand, DescribeDBInstancesCommand, RDSClient } from "@aws-sdk/client-rds";
import { ListBucketsCommand, S3Client } from "@aws-sdk/client-s3";
import { ListSecretsCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { DescribeInstanceInformationCommand, SSMClient } from "@aws-sdk/client-ssm";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";

export interface AwsTemporaryCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
}

export interface AwsConfigQueryResult {
  results: string[];
  nextToken?: string;
}

export interface AwsResourceExplorerItem {
  arn: string;
  owningAccountId: string;
  region: string;
  resourceType: string;
  service?: string;
  lastReportedAt?: string;
  properties?: Array<{ name?: string; data?: unknown }>;
}

export interface AwsResourceExplorerResult {
  resources: AwsResourceExplorerItem[];
  nextToken?: string;
}

export interface DescribeBatchResult {
  ec2Instances: Array<Record<string, unknown>>;
  ec2Vpcs: Array<Record<string, unknown>>;
  ec2SecurityGroups: Array<Record<string, unknown>>;
  ec2Subnets: Array<Record<string, unknown>>;
  ec2RouteTables: Array<Record<string, unknown>>;
  rdsInstances: Array<Record<string, unknown>>;
  rdsClusters: Array<Record<string, unknown>>;
  lambdaFunctions: Array<Record<string, unknown>>;
  ecsClusters: Array<Record<string, unknown>>;
  kmsKeys: Array<Record<string, unknown>>;
  cloudTrailTrails: Array<Record<string, unknown>>;
  secretsMetadata: Array<Record<string, unknown>>;
  ssmInstances: Array<Record<string, unknown>>;
}

export interface GlobalDescribeBatchResult {
  s3Buckets: Array<Record<string, unknown>>;
  iamRoles: Array<Record<string, unknown>>;
  iamAccountSummary: Record<string, number>;
}

/**
 * Dependency-injectable AWS client surface.
 * All cross-account hops occur via `assumeRole` inside the Lambda.
 */
export interface AwsClientAdapter {
  assumeRole(params: {
    roleArn: string;
    roleSessionName: string;
    externalId?: string;
  }): Promise<AwsTemporaryCredentials>;

  selectAggregateResourceConfig(params: {
    region: string;
    aggregatorName: string;
    expression: string;
    nextToken?: string;
    credentials: AwsTemporaryCredentials;
  }): Promise<AwsConfigQueryResult>;

  searchResourceExplorer(params: {
    region: string;
    viewArn?: string;
    queryString: string;
    nextToken?: string;
    credentials: AwsTemporaryCredentials;
  }): Promise<AwsResourceExplorerResult>;

  describeRegionalResources(params: {
    region: string;
    credentials: AwsTemporaryCredentials;
  }): Promise<DescribeBatchResult>;

  describeGlobalResources(params: {
    region: string;
    credentials: AwsTemporaryCredentials;
  }): Promise<GlobalDescribeBatchResult>;
}

function toPlainRecord(obj: unknown): Record<string, unknown> {
  if (typeof obj !== "object" || obj === null) return {};
  return JSON.parse(JSON.stringify(obj)) as Record<string, unknown>;
}

export function createAwsSdkClientAdapter(stsRegion: string): AwsClientAdapter {
  const sts = new STSClient({ region: stsRegion });

  return {
    async assumeRole({ roleArn, roleSessionName, externalId }) {
      const res = await sts.send(
        new AssumeRoleCommand({
          RoleArn: roleArn,
          RoleSessionName: roleSessionName,
          DurationSeconds: 900,
          ...(externalId ? { ExternalId: externalId } : {}),
        }),
      );
      const creds = res.Credentials;
      if (!creds?.AccessKeyId || !creds.SecretAccessKey || !creds.SessionToken) {
        throw new Error(`STS AssumeRole returned incomplete credentials for ${roleArn}`);
      }
      return {
        accessKeyId: creds.AccessKeyId,
        secretAccessKey: creds.SecretAccessKey,
        sessionToken: creds.SessionToken,
      };
    },

    async selectAggregateResourceConfig({
      region,
      aggregatorName,
      expression,
      nextToken,
      credentials,
    }) {
      const client = new ConfigServiceClient({ region, credentials });
      const res = await client.send(
        new SelectAggregateResourceConfigCommand({
          ConfigurationAggregatorName: aggregatorName,
          Expression: expression,
          Limit: 100,
          ...(nextToken ? { NextToken: nextToken } : {}),
        }),
      );
      return {
        results: res.Results ?? [],
        ...(res.NextToken ? { nextToken: res.NextToken } : {}),
      };
    },

    async searchResourceExplorer({
      region,
      viewArn,
      queryString,
      nextToken,
      credentials,
    }) {
      const client = new ResourceExplorer2Client({ region, credentials });
      const res = await client.send(
        new SearchCommand({
          QueryString: queryString,
          MaxResults: 100,
          ...(viewArn ? { ViewArn: viewArn } : {}),
          ...(nextToken ? { NextToken: nextToken } : {}),
        }),
      );
      const resources: AwsResourceExplorerItem[] = (res.Resources ?? [])
        .filter((r): r is NonNullable<typeof r> & { Arn: string } => typeof r.Arn === "string")
        .map((r) => ({
          arn: r.Arn,
          owningAccountId: r.OwningAccountId ?? "unknown",
          region: r.Region ?? region,
          resourceType: r.ResourceType ?? "unknown",
          ...(r.Service ? { service: r.Service } : {}),
          ...(r.LastReportedAt ? { lastReportedAt: r.LastReportedAt.toISOString() } : {}),
          ...(r.Properties
            ? {
                properties: r.Properties.map((p) => ({
                  ...(p.Name ? { name: p.Name } : {}),
                  data: p.Data,
                })),
              }
            : {}),
        }));
      return {
        resources,
        ...(res.NextToken ? { nextToken: res.NextToken } : {}),
      };
    },

    async describeRegionalResources({ region, credentials }) {
      const cfg = { region, credentials };
      const ec2 = new EC2Client(cfg);
      const rds = new RDSClient(cfg);
      const lambda = new LambdaClient(cfg);
      const ecs = new ECSClient(cfg);
      const kms = new KMSClient(cfg);
      const cloudtrail = new CloudTrailClient(cfg);
      const secrets = new SecretsManagerClient(cfg);
      const ssm = new SSMClient(cfg);

      const [
        instancesRes,
        vpcsRes,
        sgsRes,
        subnetsRes,
        rtsRes,
        dbInstancesRes,
        dbClustersRes,
        lambdaRes,
        ecsListRes,
        kmsListRes,
        trailsRes,
        secretsRes,
        ssmRes,
      ] = await Promise.all([
        ec2.send(new DescribeInstancesCommand({})),
        ec2.send(new DescribeVpcsCommand({})),
        ec2.send(new DescribeSecurityGroupsCommand({})),
        ec2.send(new DescribeSubnetsCommand({})),
        ec2.send(new DescribeRouteTablesCommand({})),
        rds.send(new DescribeDBInstancesCommand({})),
        rds.send(new DescribeDBClustersCommand({})),
        lambda.send(new ListFunctionsCommand({})),
        ecs.send(new ListClustersCommand({})),
        kms.send(new ListKeysCommand({})),
        cloudtrail.send(new DescribeTrailsCommand({ includeShadowTrails: false })),
        // ListSecrets returns metadata only (ARN, Name, KMSKeyId, RotationEnabled, Tags) — NEVER SecretString.
        secrets.send(new ListSecretsCommand({})),
        ssm.send(new DescribeInstanceInformationCommand({})),
      ]);

      const ec2Instances = (instancesRes.Reservations ?? []).flatMap((r) =>
        (r.Instances ?? []).map(toPlainRecord),
      );

      const clusterArns = ecsListRes.clusterArns ?? [];
      const ecsClusters =
        clusterArns.length > 0
          ? ((await ecs.send(new DescribeClustersCommand({ clusters: clusterArns }))).clusters ?? []).map(
              toPlainRecord,
            )
          : [];

      const kmsKeys: Array<Record<string, unknown>> = [];
      for (const k of kmsListRes.Keys ?? []) {
        if (!k.KeyId) continue;
        const meta = await kms.send(new DescribeKeyCommand({ KeyId: k.KeyId }));
        if (meta.KeyMetadata) {
          kmsKeys.push(toPlainRecord(meta.KeyMetadata));
        }
      }

      return {
        ec2Instances,
        ec2Vpcs: (vpcsRes.Vpcs ?? []).map(toPlainRecord),
        ec2SecurityGroups: (sgsRes.SecurityGroups ?? []).map(toPlainRecord),
        ec2Subnets: (subnetsRes.Subnets ?? []).map(toPlainRecord),
        ec2RouteTables: (rtsRes.RouteTables ?? []).map(toPlainRecord),
        rdsInstances: (dbInstancesRes.DBInstances ?? []).map(toPlainRecord),
        rdsClusters: (dbClustersRes.DBClusters ?? []).map(toPlainRecord),
        lambdaFunctions: (lambdaRes.Functions ?? []).map(toPlainRecord),
        ecsClusters,
        kmsKeys,
        cloudTrailTrails: (trailsRes.trailList ?? []).map(toPlainRecord),
        secretsMetadata: (secretsRes.SecretList ?? []).map(toPlainRecord),
        ssmInstances: (ssmRes.InstanceInformationList ?? []).map(toPlainRecord),
      };
    },

    async describeGlobalResources({ region, credentials }) {
      const s3 = new S3Client({ region, credentials });
      const iam = new IAMClient({ region, credentials });

      const [bucketsRes, rolesRes, summaryRes] = await Promise.all([
        s3.send(new ListBucketsCommand({})),
        iam.send(new ListRolesCommand({})),
        iam.send(new GetAccountSummaryCommand({})),
      ]);

      return {
        s3Buckets: (bucketsRes.Buckets ?? []).map(toPlainRecord),
        iamRoles: (rolesRes.Roles ?? []).map(toPlainRecord),
        iamAccountSummary: (summaryRes.SummaryMap ?? {}) as Record<string, number>,
      };
    },
  };
}
