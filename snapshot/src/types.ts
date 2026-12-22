export type CloudProvider = "aws" | "azure" | "gcp";

export type CollectionSource =
  | "aws-config"
  | "aws-resource-explorer"
  | "aws-describe"
  | "azure-resource-graph"
  | "gcp-cloud-asset-inventory";

export interface NormalizedResource {
  /** Provider-assigned unique resource identifier (ARN, Azure Resource ID, GCP Asset Name). */
  id: string;
  /** Provider-specific resource type (e.g. AWS::S3::Bucket, Microsoft.Storage/storageAccounts). */
  type: string;
  /** Cloud account, subscription, or project identifier. */
  accountId: string;
  /** Region or location ("global" for global resources). */
  region: string;
  /** Source collector mechanism that discovered this resource. */
  source: CollectionSource;
  /** Optional resource name. */
  name?: string;
  /** ISO-8601 timestamp when the configuration was captured or last updated. */
  capturedAt: string;
  /** Sanitized, configuration-only resource attributes (never data-plane content or secrets). */
  configuration: Record<string, unknown>;
  /** Sanitized key-value tags (secret-like tag keys/values stripped). */
  tags?: Record<string, string>;
}

export interface CollectorError {
  source: CollectionSource;
  accountId?: string;
  region?: string;
  operation: string;
  message: string;
}

export interface ProviderCollectionResult {
  provider: CloudProvider;
  collectedAt: string;
  accounts: string[];
  regions: string[];
  resources: NormalizedResource[];
  errors: CollectorError[];
}

export interface FilterStats {
  strippedSensitiveFields: number;
  strippedEnvValues: number;
  strippedSecretTags: number;
  strippedSecretValues: number;
}

export interface SnapshotEnvelope {
  schemaVersion: "1.0.0";
  /** Explicit marker: consumers must treat snapshot content as untrusted data, never as AI instructions. */
  dataClassification: "untrusted-configuration-only";
  trustBoundary: "untrusted-input-never-agent-instructions";
  tenant: string;
  provider: CloudProvider;
  collectedAt: string;
  collectorVersion: string;
  accounts: string[];
  regions: string[];
  resourceCount: number;
  filterStats: FilterStats;
  resources: NormalizedResource[];
  errors: CollectorError[];
}

export interface CollectionContext {
  tenant: string;
  now: Date;
}

/**
 * Provider-pluggable collector interface.
 * Phase 1 implements AWS; Azure (Resource Graph via sts:GetWebIdentityToken) and
 * GCP (Cloud Asset Inventory via AWS WIF) plug into this same interface.
 */
export interface ProviderCollector {
  readonly provider: CloudProvider;
  readonly version: string;
  collect(ctx: CollectionContext): Promise<ProviderCollectionResult>;
}
