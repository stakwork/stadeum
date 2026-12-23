/** Wire shapes, ported from Hive `src/services/bifrost/types.ts`. */

/** A provider as bifrost names it: one of PROVIDERS, or one an admin added. */
export type BifrostProvider = string;

export interface BifrostBudget {
  id?: string;
  max_limit: number;
  reset_duration: string;
  current_usage?: number;
  last_reset?: string;
}

export interface BifrostRateLimit {
  id?: string;
  request_max_limit?: number | null;
  request_reset_duration?: string | null;
  token_max_limit?: number | null;
  token_reset_duration?: string | null;
}

export interface BifrostCustomer {
  id: string;
  name: string;
  /** What a POST takes. Reads return `budgets` instead (docs/mothership-spec.md). */
  budget?: BifrostBudget;
  budgets?: BifrostBudget[];
  rate_limit?: BifrostRateLimit | null;
  created_at: string;
  updated_at?: string;
}

export interface BifrostProviderConfig {
  id?: number;
  provider: string;
  weight?: number | null;
  allowed_models: string[];
  key_ids?: string[];
  blacklisted_models?: string[];
  allow_all_keys?: boolean;
  keys?: Array<{ key_id?: string }>;
}

export interface BifrostVirtualKey {
  id: string;
  name: string;
  description?: string;
  /** `sk-bf-…` bearer token. */
  value: string;
  is_active?: boolean;
  customer_id?: string | null;
  provider_configs?: BifrostProviderConfig[];
  /** The key's own budgets, beside its customer's. */
  budgets?: BifrostBudget[];
  /** RFC 3339. The gateway refuses the key after it; absent or null, it never expires. */
  expires_at?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface ListCustomersResponse {
  customers: BifrostCustomer[];
  count: number;
  total_count: number;
  limit: number;
  offset: number;
}

export interface CreateCustomerResponse {
  message: string;
  customer: BifrostCustomer;
}

export interface ListVirtualKeysResponse {
  virtual_keys: BifrostVirtualKey[];
  count: number;
  total_count: number;
  limit: number;
  offset: number;
}

export interface VirtualKeyResponse {
  message?: string;
  virtual_key: BifrostVirtualKey;
}

/** A provider's network settings: its address among them, and fields stadeum sends back as read. */
export type BifrostNetworkConfig = { base_url?: string; allow_private_network?: boolean } & Record<string, unknown>;

/** `GET /api/providers/:p`: a provider's config. */
export interface BifrostProviderConfig {
  name?: string;
  network_config?: BifrostNetworkConfig;
  concurrency_and_buffer_size?: unknown;
  /** A custom provider's: an update must send it back, or bifrost refuses it. */
  custom_provider_config?: { base_provider_type?: string } | null;
}

/** One provider of `GET /api/providers`. A custom one carries `custom_provider_config`. */
export interface BifrostProviderEntry {
  name: string;
  provider_status?: string;
  network_config?: { base_url?: string; allow_private_network?: boolean };
  custom_provider_config?: { base_provider_type?: string } | null;
}

export interface ListProvidersResponse {
  providers: BifrostProviderEntry[];
  total: number;
}

/**
 * `POST /api/providers` for an OpenAI-compatible custom provider. Its
 * payload has no `keys`: a key sent here is dropped without an error, so
 * the key is a second call (bifrost handlers/providers.go:125-136).
 */
export interface BifrostCustomProviderInput {
  provider: string;
  network_config: { base_url: string; allow_private_network?: boolean };
  custom_provider_config: { base_provider_type: "openai" };
}

/** One row of the gateway's runtime price table (`PUT /_plugin/pricing`): USD per million tokens. */
export interface GatewayPriceRow {
  input_per_mtok: number;
  output_per_mtok: number;
  cache_read_per_mtok?: number;
  cache_write_per_mtok?: number;
}

/**
 * One provider key as `GET /api/providers/:p/keys` returns it: redacted.
 * `value` is a masked preview, or `{ value, ref, type }` for a key read
 * from an env variable (`value` is "" when that variable is unset).
 */
export interface BifrostKey {
  id: string;
  name: string;
  value?: BifrostSecret;
  models?: string[];
  weight?: number;
  /** Anthropic only: the key has no value and the gateway federates instead (models/federation.ts). */
  anthropic_key_config?: { workload_identity?: BifrostWorkloadIdentity };
  /** bifrost's last list-models call with the key: `success` or `list_models_failed`. */
  status?: string;
  /** Why that call failed, in the provider's words. */
  description?: string;
}

/** A value bifrost reads back: a string, or `{ value, ref, type }` (an env reference, or a plain value since v2.5). */
export type BifrostSecret = string | { value?: string; ref?: string; type?: string };

/**
 * `anthropic_key_config.workload_identity` (bifrost core schemas/account.go,
 * transports/v2.6.0): what the gateway exchanges its identity token with.
 * Read back unmasked: none of it is a secret.
 */
export interface BifrostWorkloadIdentity {
  federation_rule_id?: BifrostSecret;
  organization_id?: BifrostSecret;
  service_account_id?: BifrostSecret;
  workspace_id?: BifrostSecret;
  identity_source?: { type?: string; path?: BifrostSecret };
}

export interface ListProviderKeysResponse {
  keys: BifrostKey[];
  total: number;
}

/** What stadeum writes to a key: the whole key, since bifrost's PUT replaces it. */
export interface BifrostKeyInput {
  name: string;
  /** "" for a federated key. */
  value: string;
  models: string[];
  weight: number;
  anthropic_key_config?: {
    workload_identity: {
      federation_rule_id: string;
      organization_id: string;
      service_account_id: string;
      workspace_id?: string;
      identity_source: { type: "file"; path: string };
    };
  };
}

/** `GET /api/config`: only the client section, which stadeum reads back whole. */
export interface BifrostConfigResponse {
  client_config: Record<string, unknown> & { log_retention_days?: number };
}

export interface BifrostAdminCreds {
  baseUrl: string;
  adminUser: string;
  adminPassword: string;
}

// ── Trust registry (`/_plugin/trust*`) ───────────────────────────────────

export interface TrustStatusResponse {
  claimed: boolean;
  org_count: number;
  orgs: string[];
  seed_source: "env" | "api" | "" | null;
  last_modified: string;
  realm_id?: string;
  /** The token formats it takes (`BIFROST_PLUGIN_TOKENS`): `v2`, `baklava` or both. A gateway from before Baklava says none, and takes v2. */
  tokens?: string[];
}

export interface TrustOrgUpsert {
  org_id: string;
  pubkey: string;
  issuer_url: string;
  revocation_poll_seconds: number;
}

export interface TrustOrgRow extends TrustOrgUpsert {
  grace_pubkeys?: string[];
  grace_until?: string;
}

export interface AgentCatalogManifest {
  source: string;
  agents: Array<{ name: string; display_name?: string; description?: string; default_model?: string }>;
}

/** The plugin's report windows: a rolling look-back from now (`/_plugin/spend/*`, `/_plugin/histogram/*`). */
export type SpendWindow = "24h" | "7d" | "30d" | "90d";

/** One row of `/_plugin/spend/by-user`: `user_id` is the person's actor. */
export interface UserSpendRow {
  user_id: string;
  user_name: string;
  total_cost: number;
  total_tokens: number;
  request_count: number;
}

/** One row of `/_plugin/spend/by-model`. */
export interface ModelSpendRow {
  model: string;
  provider: string;
  total_cost: number;
  total_tokens: number;
  request_count: number;
}

export interface SpendResponse<Row> {
  window: string;
  results: Row[];
}

/** `/_plugin/histogram/cost` and `/_plugin/histogram/tokens`: one series per dimension value, buckets keyed `ts`. */
export interface HistogramResponse<Point> {
  bucket_size_seconds: number;
  dimension: string;
  series: Array<{ dimension_value: string; points: Point[] }>;
}

export interface CostPoint {
  ts: string;
  cost: number;
}

export interface TokenPoint {
  ts: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}
