# Cloud Configuration Snapshot Job (`snapshot/`)

AWS-managed, non-VPC snapshot Lambda with a provider-pluggable multi-cloud interface, deterministic sensitive-data filter, untrusted-input schema validation, and draft Terraform IaC.

## Architecture

- **Non-VPC AWS Lambda** (`infra/lambda.tf`): runs in AWS's managed Lambda network (no `vpc_config`, `$0` NAT, zero route to `stadeum-dev` VPC), triggered by EventBridge schedule or no-input on-demand invocation with `reserved_concurrent_executions = 1`.
- **Provider-pluggable collector interface** (`src/types.ts`, `src/providers/`):
  - **Phase 1 — AWS** (`src/providers/aws/`): collects from hybrid AWS Config recording across `us-east-1` (continuous + daily + global resources) and `us-east-2` (continuous + daily) via aggregator `stakwork`, AWS Resource Explorer, and a fixed configuration-only `Describe*` allowlist. Cross-account `sts:AssumeRole` hops run from the Lambda using the slimmed `aws-advisor-read` role (`ViewOnlyAccess` + explicit data-read Denies + no `ssm:SendCommand`).
  - **Future — Azure** (`src/providers/azure/collector.ts`, deferred): AWS `sts:GetWebIdentityToken` into a federated credential on our Entra app querying Azure Resource Graph with management-group `Reader` scope (unable to list keys).
  - **Future — GCP** (`src/providers/gcp/collector.ts`, deferred): AWS Workload Identity Federation to a service account with `roles/cloudasset.viewer` and `roles/iam.securityReviewer` (never basic `roles/viewer`) exporting Cloud Asset Inventory.
- **Deterministic filter** (`src/filter.ts`): strips `userData`, Lambda/ECS environment variable values (preserving keys), secret-like tags, secret values (AKIA/JWT/PEM/DSNs/tokens), log/object contents, command lines, and shell history.
- **Untrusted-input schema validation** (`src/schema.ts`): validates all collected payloads and snapshot envelopes with Zod (`dataClassification: "untrusted-configuration-only"`, `trustBoundary: "untrusted-input-never-agent-instructions"`).
- **Write-only Object-Locked S3** (`src/storage.ts`, `infra/s3_kms.tf`): writes gzipped JSON to `snapshots/<tenant>/<provider>/<timestamp>.json.gz` with SSE-KMS and 180-day Object Lock retention. Bucket, KMS, and role trust policies lock down access by `aws:PrincipalArn` and `aws:PrincipalOrgID`, deny `stadeum-dev` (`aws:SourceIp = 34.228.120.166`), and prevent the writer from reading or deleting snapshots.

## Verification

```bash
cd snapshot
npm ci
npm run typecheck
npm run build
npm test
```

`tests/policy-simulator.test.ts` loads the exact JSON policy templates from `infra/policies/` and simulates AWS IAM evaluation precedence (`explicitDeny > allowed > implicitDeny`).

> **Note:** Terraform under `infra/` is draft IaC on a feature branch only — no deploys are performed here.
