import type {
  CollectionContext,
  ProviderCollectionResult,
  ProviderCollector,
} from "../../types.js";

export interface GcpCollectorConfig {
  /** Workload Identity Pool Provider resource name configured for AWS provider. */
  workloadIdentityProvider: string;
  /** Target GCP service account email granted `roles/cloudasset.viewer` + `roles/iam.securityReviewer` (never `roles/viewer`). */
  serviceAccountEmail: string;
  /** Organization or folder scope (`organizations/<id>` or `folders/<id>`). */
  scope: string;
}

/**
 * Deferred Phase 2 GCP collector stub.
 *
 * Planned authentication & collection path:
 * 1. Exchange AWS Lambda caller identity via GCP Workload Identity Federation
 *    (AWS provider) for short-lived STS credentials.
 * 2. Impersonate the target service account holding only
 *    `roles/cloudasset.viewer` and `roles/iam.securityReviewer` (explicitly
 *    not basic `roles/viewer`).
 * 3. Export Cloud Asset Inventory configuration metadata for `scope`.
 */
export class GcpCollector implements ProviderCollector {
  readonly provider = "gcp" as const;
  readonly version = "0.0.0-deferred";

  readonly config: GcpCollectorConfig;

  constructor(config: GcpCollectorConfig) {
    this.config = config;
  }

  async collect(_ctx: CollectionContext): Promise<ProviderCollectionResult> {
    throw new Error(
      "GcpCollector is deferred past Phase 1 AWS delivery (planned: AWS WIF -> cloudasset.viewer + iam.securityReviewer -> Cloud Asset Inventory).",
    );
  }
}
