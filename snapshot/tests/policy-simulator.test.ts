import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  renderPolicyTemplate,
  simulatePolicies,
  type PolicyDocument,
} from "../src/policy/simulator.js";

const POLICIES_DIR = resolve(import.meta.dirname, "../infra/policies");

const VARS = {
  account_id: "111122223333",
  aws_region: "us-east-1",
  bucket_name: "stakwork-cloud-snapshots",
  kms_key_arn: "arn:aws:kms:us-east-1:111122223333:key/11111111-2222-3333-4444-555555555555",
  lambda_name: "stadeum-cloud-snapshot",
  lambda_role_arn: "arn:aws:iam::111122223333:role/stadeum-cloud-snapshot-exec",
  advisor_role_name: "aws-advisor-read",
  org_id: "o-stakwork123",
  stadeum_dev_ip: "34.228.120.166",
};

const ADVISOR_ROLE_ARN = `arn:aws:iam::111122223333:role/${VARS.advisor_role_name}`;
const OTHER_ROLE_ARN = "arn:aws:iam::111122223333:role/some-other-role";
const EXTERNAL_ROLE_ARN = "arn:aws:iam::999988887777:role/external-attacker";

function loadPolicy(filename: string): PolicyDocument {
  const raw = readFileSync(resolve(POLICIES_DIR, filename), "utf8");
  return renderPolicyTemplate(raw, VARS);
}

/**
 * Representative AWS managed ViewOnlyAccess policy excerpt covering config/read
 * operations plus the data-plane actions that ViewOnlyAccess would otherwise expose
 * if not explicitly denied by aws-advisor-read-deny.json.
 */
const VIEW_ONLY_ACCESS_SIM: PolicyDocument = {
  Version: "2012-10-17",
  Statement: [
    {
      Sid: "ViewOnlyAccessReadMetadata",
      Effect: "Allow",
      Action: [
        "config:SelectAggregateResourceConfig",
        "config:Describe*",
        "resource-explorer-2:Search",
        "ec2:Describe*",
        "rds:Describe*",
        "lambda:List*",
        "lambda:GetFunctionConfiguration",
        "ecs:List*",
        "ecs:Describe*",
        "s3:List*",
        "s3:GetBucket*",
        "iam:List*",
        "iam:Get*",
        "kms:List*",
        "kms:Describe*",
        "cloudtrail:Describe*",
        "secretsmanager:ListSecrets",
        "secretsmanager:DescribeSecret",
        "ssm:DescribeInstanceInformation",
        // Actions that might be granted by broader read policies and MUST be blocked by explicit Deny
        "logs:GetLogEvents",
        "logs:FilterLogEvents",
        "s3:GetObject",
        "ssm:GetParameter",
      ],
      Resource: "*",
    },
  ],
};

describe("IAM Policy Simulator — aws-advisor-read (ViewOnlyAccess + explicit Denies)", () => {
  const denyPolicy = loadPolicy("aws-advisor-read-deny.json");
  const policies = [VIEW_ONLY_ACCESS_SIM, denyPolicy];

  it("allows configuration-only Config, Resource Explorer, and fixed Describe* actions", () => {
    const allowedActions = [
      "config:SelectAggregateResourceConfig",
      "resource-explorer-2:Search",
      "ec2:DescribeInstances",
      "ec2:DescribeVpcs",
      "ec2:DescribeSecurityGroups",
      "rds:DescribeDBInstances",
      "lambda:ListFunctions",
      "s3:ListBuckets",
      "iam:ListRoles",
      "kms:DescribeKey",
      "cloudtrail:DescribeTrails",
      "secretsmanager:ListSecrets",
      "ssm:DescribeInstanceInformation",
    ];

    for (const action of allowedActions) {
      const res = simulatePolicies(policies, {
        principalArn: ADVISOR_ROLE_ARN,
        action,
        resource: "*",
      });
      expect(res.decision, `expected ${action} to be allowed`).toBe("allowed");
    }
  });

  it("explicitly denies all data-plane reads, secrets, userData, logs, and command execution", () => {
    const deniedActions = [
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:SelectObjectContent",
      "logs:GetLogEvents",
      "logs:FilterLogEvents",
      "logs:StartQuery",
      "logs:StartLiveTail",
      "secretsmanager:GetSecretValue",
      "secretsmanager:BatchGetSecretValue",
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:SendCommand",
      "ssm:StartSession",
      "ssm:GetCommandInvocation",
      "kms:Decrypt",
      "ec2:DescribeInstanceAttribute",
      "ec2:GetConsoleOutput",
      "ec2:GetConsoleScreenshot",
      "ec2:GetPasswordData",
      "ec2-instance-connect:SendSSHPublicKey",
      "ecs:ExecuteCommand",
      "lambda:InvokeFunction",
    ];

    for (const action of deniedActions) {
      const res = simulatePolicies(policies, {
        principalArn: ADVISOR_ROLE_ARN,
        action,
        resource: "*",
      });
      expect(res.decision, `expected ${action} to be explicitDeny`).toBe("explicitDeny");
    }
  });
});

describe("IAM Policy Simulator — aws-advisor-read trust policy", () => {
  const trustPolicy = loadPolicy("aws-advisor-read-trust.json");

  it("allows AssumeRole ONLY from snapshot Lambda role within PrincipalOrgID", () => {
    const ok = simulatePolicies([trustPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "sts:AssumeRole",
      resource: ADVISOR_ROLE_ARN,
      context: {
        "aws:PrincipalOrgID": VARS.org_id,
        "aws:SourceIp": "52.94.133.130",
      },
    });
    expect(ok.decision).toBe("allowed");
  });

  it("explicitly denies AssumeRole from stadeum-dev IP 34.228.120.166 even with valid principal", () => {
    const denied = simulatePolicies([trustPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "sts:AssumeRole",
      resource: ADVISOR_ROLE_ARN,
      context: {
        "aws:PrincipalOrgID": VARS.org_id,
        "aws:SourceIp": VARS.stadeum_dev_ip,
      },
    });
    expect(denied.decision).toBe("explicitDeny");
    expect(denied.matchedDenySids).toContain("DenyStadeumDevSourceIp");
  });

  it("denies AssumeRole from wrong principal or wrong OrgID", () => {
    const wrongPrincipal = simulatePolicies([trustPolicy], {
      principalArn: OTHER_ROLE_ARN,
      action: "sts:AssumeRole",
      resource: ADVISOR_ROLE_ARN,
      context: { "aws:PrincipalOrgID": VARS.org_id },
    });
    expect(wrongPrincipal.decision).toBe("implicitDeny");

    const wrongOrg = simulatePolicies([trustPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "sts:AssumeRole",
      resource: ADVISOR_ROLE_ARN,
      context: { "aws:PrincipalOrgID": "o-otherorg999" },
    });
    expect(wrongOrg.decision).toBe("implicitDeny");
  });
});

describe("IAM Policy Simulator — S3 bucket policy (SSE-KMS, Object Lock, write-only, stadeum-dev Deny)", () => {
  const bucketPolicy = loadPolicy("s3-bucket-policy.json");
  const snapshotKeyArn = `arn:aws:s3:::${VARS.bucket_name}/snapshots/stakwork/aws/2026-12-22T14-00-00Z.json.gz`;

  it("allows snapshot Lambda PutObject with TLS, SSE-KMS key, PrincipalArn, and PrincipalOrgID", () => {
    const res = simulatePolicies([bucketPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "s3:PutObject",
      resource: snapshotKeyArn,
      context: {
        "aws:SecureTransport": true,
        "aws:PrincipalOrgID": VARS.org_id,
        "aws:SourceIp": "52.94.133.130",
        "s3:x-amz-server-side-encryption": "aws:kms",
        "s3:x-amz-server-side-encryption-aws-kms-key-id": VARS.kms_key_arn,
      },
    });
    expect(res.decision).toBe("allowed");
  });

  it("explicitly denies writer from reading, deleting, or bypassing Object Lock retention", () => {
    for (const action of [
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:DeleteObject",
      "s3:DeleteObjectVersion",
      "s3:PutObjectRetention",
      "s3:BypassGovernanceRetention",
    ]) {
      const res = simulatePolicies([bucketPolicy], {
        principalArn: VARS.lambda_role_arn,
        action,
        resource: snapshotKeyArn,
        context: {
          "aws:SecureTransport": true,
          "aws:PrincipalOrgID": VARS.org_id,
        },
      });
      expect(res.decision, `writer must not perform ${action}`).toBe("explicitDeny");
      expect(res.matchedDenySids).toContain("DenyWriterReadOrDelete");
    }
  });

  it("explicitly denies stadeum-dev IP 34.228.120.166", () => {
    const res = simulatePolicies([bucketPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "s3:PutObject",
      resource: snapshotKeyArn,
      context: {
        "aws:SecureTransport": true,
        "aws:PrincipalOrgID": VARS.org_id,
        "aws:SourceIp": VARS.stadeum_dev_ip,
        "s3:x-amz-server-side-encryption": "aws:kms",
        "s3:x-amz-server-side-encryption-aws-kms-key-id": VARS.kms_key_arn,
      },
    });
    expect(res.decision).toBe("explicitDeny");
    expect(res.matchedDenySids).toContain("DenyStadeumDevSourceIp");
  });

  it("explicitly denies unencrypted PutObject, non-TLS requests, and external OrgIDs", () => {
    const noKms = simulatePolicies([bucketPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "s3:PutObject",
      resource: snapshotKeyArn,
      context: {
        "aws:SecureTransport": true,
        "aws:PrincipalOrgID": VARS.org_id,
        "s3:x-amz-server-side-encryption": "AES256",
      },
    });
    expect(noKms.decision).toBe("explicitDeny");
    expect(noKms.matchedDenySids).toContain("DenyUnencryptedOrWrongKmsKey");

    const httpOnly = simulatePolicies([bucketPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "s3:PutObject",
      resource: snapshotKeyArn,
      context: {
        "aws:SecureTransport": false,
        "aws:PrincipalOrgID": VARS.org_id,
      },
    });
    expect(httpOnly.decision).toBe("explicitDeny");
    expect(httpOnly.matchedDenySids).toContain("DenyInsecureTransport");

    const externalOrg = simulatePolicies([bucketPolicy], {
      principalArn: EXTERNAL_ROLE_ARN,
      action: "s3:GetObject",
      resource: snapshotKeyArn,
      context: {
        "aws:SecureTransport": true,
        "aws:PrincipalOrgID": "o-external999",
      },
    });
    expect(externalOrg.decision).toBe("explicitDeny");
    expect(externalOrg.matchedDenySids).toContain("DenyOutsideOrganization");
  });
});

describe("IAM Policy Simulator — KMS key policy & Lambda execution policy", () => {
  const kmsPolicy = loadPolicy("kms-key-policy.json");
  const lambdaPolicy = loadPolicy("lambda-execution-policy.json");

  it("allows Lambda GenerateDataKey/Encrypt and explicitly denies Decrypt on KMS key", () => {
    const gen = simulatePolicies([kmsPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "kms:GenerateDataKey",
      resource: VARS.kms_key_arn,
      context: { "aws:PrincipalOrgID": VARS.org_id, "aws:SourceIp": "52.94.133.130" },
    });
    expect(gen.decision).toBe("allowed");

    const dec = simulatePolicies([kmsPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "kms:Decrypt",
      resource: VARS.kms_key_arn,
      context: { "aws:PrincipalOrgID": VARS.org_id, "aws:SourceIp": "52.94.133.130" },
    });
    expect(dec.decision).toBe("explicitDeny");
    expect(dec.matchedDenySids).toContain("DenyWriterDecrypt");
  });

  it("explicitly denies stadeum-dev IP 34.228.120.166 on KMS key", () => {
    const res = simulatePolicies([kmsPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "kms:GenerateDataKey",
      resource: VARS.kms_key_arn,
      context: { "aws:PrincipalOrgID": VARS.org_id, "aws:SourceIp": VARS.stadeum_dev_ip },
    });
    expect(res.decision).toBe("explicitDeny");
    expect(res.matchedDenySids).toContain("DenyStadeumDevSourceIp");
  });

  it("scopes Lambda execution policy to PutObject, GenerateDataKey, and Org-scoped AssumeRole", () => {
    const assumeOk = simulatePolicies([lambdaPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "sts:AssumeRole",
      resource: "arn:aws:iam::444455556666:role/aws-advisor-read",
      context: { "aws:ResourceOrgID": VARS.org_id },
    });
    expect(assumeOk.decision).toBe("allowed");

    const assumeOutsideOrg = simulatePolicies([lambdaPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "sts:AssumeRole",
      resource: "arn:aws:iam::999988887777:role/aws-advisor-read",
      context: { "aws:ResourceOrgID": "o-otherorg" },
    });
    expect(assumeOutsideOrg.decision).toBe("implicitDeny");

    const s3Read = simulatePolicies([lambdaPolicy], {
      principalArn: VARS.lambda_role_arn,
      action: "s3:GetObject",
      resource: `arn:aws:s3:::${VARS.bucket_name}/snapshots/stakwork/aws/test.json.gz`,
    });
    expect(s3Read.decision).toBe("explicitDeny");
  });
});
