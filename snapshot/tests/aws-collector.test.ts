import { describe, expect, it } from "vitest";
import type { AwsClientAdapter } from "../src/providers/aws/client.js";
import { AwsCollector } from "../src/providers/aws/collector.js";
import {
  CONTINUOUS_CONFIG_RESOURCE_TYPES,
  DAILY_PERIODIC_CONFIG_RESOURCE_TYPES,
  DEFAULT_ACTIVE_REGIONS,
  DEFAULT_CONFIG_AGGREGATOR_NAME,
  FIXED_DESCRIBE_ALLOWLIST,
  GLOBAL_RECORDER_REGION,
} from "../src/providers/aws/config.js";

function createFakeAwsAdapter() {
  const assumedRoles: string[] = [];
  const globalRegionsCalled: string[] = [];
  const regionalCalls: Array<{ region: string; accessKeyId: string }> = [];
  const aggregatorNames: string[] = [];

  const adapter: AwsClientAdapter = {
    async assumeRole({ roleArn }) {
      assumedRoles.push(roleArn);
      return {
        accessKeyId: `AKIA-FAKE-${assumedRoles.length}`,
        secretAccessKey: "fake-secret",
        sessionToken: "fake-token",
      };
    },

    async selectAggregateResourceConfig({ aggregatorName }) {
      aggregatorNames.push(aggregatorName);
      return {
        results: [
          JSON.stringify({
            arn: "arn:aws:s3:::stakwork-prod-assets",
            resourceId: "stakwork-prod-assets",
            resourceType: "AWS::S3::Bucket",
            resourceName: "stakwork-prod-assets",
            accountId: "111122223333",
            awsRegion: "us-east-1",
            configuration: { bucketName: "stakwork-prod-assets" },
            tags: [{ key: "Environment", value: "prod" }],
          }),
        ],
      };
    },

    async searchResourceExplorer() {
      return {
        resources: [
          {
            arn: "arn:aws:ec2:us-east-2:444455556666:vpc/vpc-0abc1234",
            owningAccountId: "444455556666",
            region: "us-east-2",
            resourceType: "ec2:vpc",
            service: "ec2",
            lastReportedAt: "2026-12-22T13:55:00Z",
          },
        ],
      };
    },

    async describeGlobalResources({ region }) {
      globalRegionsCalled.push(region);
      return {
        s3Buckets: [{ Name: "stakwork-prod-assets" }],
        iamRoles: [
          {
            Arn: "arn:aws:iam::111122223333:role/aws-advisor-read",
            RoleName: "aws-advisor-read",
          },
        ],
        iamAccountSummary: { Roles: 12, Users: 2 },
      };
    },

    async describeRegionalResources({ region, credentials }) {
      regionalCalls.push({ region, accessKeyId: credentials.accessKeyId });
      return {
        ec2Instances: [
          {
            InstanceId: `i-${region}-001`,
            InstanceType: "t3.micro",
            userData: "sensitive-userdata-to-be-filtered-later",
          },
        ],
        ec2Vpcs: [{ VpcId: `vpc-${region}-001` }],
        ec2SecurityGroups: [{ GroupId: `sg-${region}-001`, GroupName: "default" }],
        ec2Subnets: [],
        ec2RouteTables: [],
        rdsInstances: [],
        rdsClusters: [],
        lambdaFunctions: [
          {
            FunctionArn: `arn:aws:lambda:${region}:111122223333:function:worker`,
            FunctionName: "worker",
            Environment: { Variables: { SECRET_KEY: "raw-secret" } },
          },
        ],
        ecsClusters: [],
        kmsKeys: [],
        cloudTrailTrails: [],
        secretsMetadata: [
          {
            ARN: `arn:aws:secretsmanager:${region}:111122223333:secret:app/db`,
            Name: "app/db",
            RotationEnabled: true,
          },
        ],
        ssmInstances: [],
      };
    },
  };

  return { adapter, assumedRoles, globalRegionsCalled, regionalCalls, aggregatorNames };
}

describe("AwsCollector", () => {
  it("collects from Config aggregator stakwork, Resource Explorer, and fixed Describe* across cross-account targets", async () => {
    const fake = createFakeAwsAdapter();
    const collector = new AwsCollector(
      {
        aggregatorRegion: "us-east-1",
        aggregatorName: DEFAULT_CONFIG_AGGREGATOR_NAME,
        activeRegions: DEFAULT_ACTIVE_REGIONS,
        targetAccounts: [
          {
            accountId: "111122223333",
            roleArn: "arn:aws:iam::111122223333:role/aws-advisor-read",
          },
          {
            accountId: "444455556666",
            roleArn: "arn:aws:iam::444455556666:role/aws-advisor-read",
          },
        ],
      },
      fake.adapter,
    );

    const result = await collector.collect({
      tenant: "stakwork",
      now: new Date("2026-12-22T14:00:00Z"),
    });

    expect(result.provider).toBe("aws");
    expect(result.errors).toEqual([]);
    expect(result.accounts).toEqual(["111122223333", "444455556666"]);
    expect(result.regions).toEqual(["us-east-1", "us-east-2"]);

    // Verified cross-account STS AssumeRole hops from the Lambda
    expect(fake.assumedRoles).toEqual([
      "arn:aws:iam::111122223333:role/aws-advisor-read",
      "arn:aws:iam::444455556666:role/aws-advisor-read",
    ]);

    // Verified Config aggregator name
    expect(fake.aggregatorNames).toEqual(["stakwork"]);

    // Global resources queried in us-east-1 only
    expect(fake.globalRegionsCalled).toEqual([GLOBAL_RECORDER_REGION, GLOBAL_RECORDER_REGION]);

    // Both active regions queried for both target accounts (2 accounts x 2 regions = 4)
    expect(fake.regionalCalls).toHaveLength(4);

    // Sources present: aws-config, aws-resource-explorer, aws-describe
    const sources = new Set(result.resources.map((r) => r.source));
    expect(sources).toEqual(new Set(["aws-config", "aws-resource-explorer", "aws-describe"]));
  });

  it("defines hybrid Config recording sets and a configuration-only fixed Describe* allowlist", () => {
    expect(DEFAULT_ACTIVE_REGIONS).toEqual(["us-east-1", "us-east-2"]);
    expect(CONTINUOUS_CONFIG_RESOURCE_TYPES).toContain("AWS::IAM::Role");
    expect(CONTINUOUS_CONFIG_RESOURCE_TYPES).toContain("AWS::S3::Bucket");
    expect(CONTINUOUS_CONFIG_RESOURCE_TYPES).toContain("AWS::KMS::Key");
    expect(DAILY_PERIODIC_CONFIG_RESOURCE_TYPES).toContain("AWS::EC2::NetworkInterface");
    expect(DAILY_PERIODIC_CONFIG_RESOURCE_TYPES).toContain("AWS::Logs::LogGroup");

    // Ensure no data-plane or command-execution action appears in the fixed Describe* allowlist
    for (const op of FIXED_DESCRIBE_ALLOWLIST) {
      expect(op).not.toMatch(/GetObject|GetLogEvents|GetSecretValue|GetParameter|SendCommand|Decrypt/i);
    }
  });
});
