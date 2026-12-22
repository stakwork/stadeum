import type {
  CollectionContext,
  ProviderCollectionResult,
  ProviderCollector,
} from "../../types.js";

export interface AzureCollectorConfig {
  /** Entra application (client) ID configured with an AWS OIDC federated credential. */
  entraAppClientId: string;
  /** Azure AD / Entra tenant ID. */
  azureTenantId: string;
  /** Management group ID scoped to Reader (never able to list storage/service keys). */
  managementGroupId: string;
  /** Audience configured on the Entra federated credential for sts:GetWebIdentityToken. */
  tokenAudience: string;
}

/**
 * Deferred Phase 2 Azure collector stub.
 *
 * Planned authentication & collection path:
 * 1. Call AWS `sts:GetWebIdentityToken` from the snapshot Lambda.
 * 2. Exchange the signed OIDC JWT for an Azure access token via a federated
 *    credential on our Entra app (zero long-lived secrets).
 * 3. Query Azure Resource Graph across `managementGroupId` using built-in
 *    `Reader` scope (which cannot invoke `listKeys` or read data-plane secrets).
 */
export class AzureCollector implements ProviderCollector {
  readonly provider = "azure" as const;
  readonly version = "0.0.0-deferred";

  readonly config: AzureCollectorConfig;

  constructor(config: AzureCollectorConfig) {
    this.config = config;
  }

  async collect(_ctx: CollectionContext): Promise<ProviderCollectionResult> {
    throw new Error(
      "AzureCollector is deferred past Phase 1 AWS delivery (planned: sts:GetWebIdentityToken -> Entra federated credential -> Azure Resource Graph Reader).",
    );
  }
}
