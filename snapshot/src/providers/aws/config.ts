/**
 * Phase 1 AWS active regions and hybrid AWS Config recording specification.
 *
 * - Continuous recording: security-critical, low-churn types (IAM, S3, KMS,
 *   VPC, Security Groups, RDS, CloudTrail, Secrets metadata).
 * - Daily periodic recording: high-churn types (ENIs, EC2, Lambda, LogGroups).
 * - Global resource recording: enabled in us-east-1 only to avoid duplicate
 *   global IAM/CloudFront records across regions.
 * - Aggregator: `stakwork`.
 */

export const DEFAULT_ACTIVE_REGIONS = ["us-east-1", "us-east-2"] as const;
export const GLOBAL_RECORDER_REGION = "us-east-1" as const;
export const DEFAULT_CONFIG_AGGREGATOR_NAME = "stakwork" as const;

export const CONTINUOUS_CONFIG_RESOURCE_TYPES = [
  "AWS::IAM::Role",
  "AWS::IAM::Policy",
  "AWS::IAM::User",
  "AWS::IAM::Group",
  "AWS::S3::Bucket",
  "AWS::S3::AccountPublicAccessBlock",
  "AWS::KMS::Key",
  "AWS::EC2::VPC",
  "AWS::EC2::SecurityGroup",
  "AWS::EC2::Subnet",
  "AWS::EC2::RouteTable",
  "AWS::EC2::NetworkAcl",
  "AWS::RDS::DBInstance",
  "AWS::RDS::DBCluster",
  "AWS::RDS::DBSubnetGroup",
  "AWS::CloudTrail::Trail",
  "AWS::SecretsManager::Secret",
] as const;

export const DAILY_PERIODIC_CONFIG_RESOURCE_TYPES = [
  "AWS::EC2::NetworkInterface",
  "AWS::EC2::Instance",
  "AWS::Lambda::Function",
  "AWS::Logs::LogGroup",
] as const;

/**
 * Explicit, finite allowlist of configuration-only AWS Describe/List operations.
 * Never includes data-plane reads (no s3:GetObject, no logs:GetLogEvents,
 * no secretsmanager:GetSecretValue, no ssm:GetParameter, no ssm:SendCommand,
 * no ec2:DescribeInstanceAttribute userData).
 */
export const FIXED_DESCRIBE_ALLOWLIST = [
  "ec2:DescribeInstances",
  "ec2:DescribeVpcs",
  "ec2:DescribeSecurityGroups",
  "ec2:DescribeSubnets",
  "ec2:DescribeRouteTables",
  "rds:DescribeDBInstances",
  "rds:DescribeDBClusters",
  "lambda:ListFunctions",
  "ecs:ListClusters",
  "ecs:DescribeClusters",
  "s3:ListBuckets",
  "iam:ListRoles",
  "iam:GetAccountSummary",
  "kms:ListKeys",
  "kms:DescribeKey",
  "cloudtrail:DescribeTrails",
  "secretsmanager:ListSecrets",
  "ssm:DescribeInstanceInformation",
] as const;

export type FixedDescribeOperation = (typeof FIXED_DESCRIBE_ALLOWLIST)[number];

export interface AwsCrossAccountTarget {
  accountId: string;
  roleArn: string;
  externalId?: string;
}

export interface AwsCollectorConfig {
  /** Primary region where the AWS Config aggregator and Resource Explorer aggregator view live. */
  aggregatorRegion: string;
  /** AWS Config aggregator name (default: "stakwork"). */
  aggregatorName: string;
  /** Optional explicit Resource Explorer aggregator view ARN. */
  resourceExplorerViewArn?: string;
  /** Active AWS regions to collect (default: ["us-east-1", "us-east-2"]). */
  activeRegions: readonly string[];
  /**
   * Target accounts to collect via cross-account STS AssumeRole from the Lambda
   * (never from the master box). Each entry assumes the slimmed `aws-advisor-read` role.
   */
  targetAccounts: readonly AwsCrossAccountTarget[];
  /** Optional STS session name prefix. */
  roleSessionName?: string;
}
