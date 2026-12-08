import { jsonClient } from "./http";
import type {
  BifrostBudget,
  BifrostConfigResponse,
  BifrostCustomProviderInput,
  BifrostKey,
  BifrostKeyInput,
  BifrostProvider,
  BifrostRateLimit,
  CreateCustomerResponse,
  ListCustomersResponse,
  ListProviderKeysResponse,
  ListProvidersResponse,
  ListVirtualKeysResponse,
  VirtualKeyResponse,
  BifrostNetworkConfig,
  BifrostProviderConfig,
} from "./types";

/**
 * Bifrost governance client (`/api/*`, Basic admin auth). Ported from Hive
 * `src/services/bifrost/BifrostClient.ts`; the customer get/update used
 * only by Hive's token-limit migration is dropped.
 */

export interface BifrostClientOptions {
  baseUrl: string;
  adminUser: string;
  adminPassword: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface ProviderConfigInput {
  id?: number;
  provider: BifrostProvider | string;
  allowed_models: string[];
  blacklisted_models?: string[];
  weight?: number | null;
  /** `["*"]` = every provider key on the gateway. Omitted = none, and
   *  inference fails with "no keys found for provider". */
  key_ids?: string[];
}

export class BifrostClient {
  private readonly request: ReturnType<typeof jsonClient>;

  constructor(opts: BifrostClientOptions) {
    const token = Buffer.from(`${opts.adminUser}:${opts.adminPassword}`, "utf-8").toString("base64");
    this.request = jsonClient({
      baseUrl: opts.baseUrl,
      authHeader: `Basic ${token}`,
      label: "Bifrost",
      fetchImpl: opts.fetchImpl,
      timeoutMs: opts.timeoutMs,
    });
  }

  listCustomers(params: { search?: string; limit?: number; offset?: number } = {}) {
    return this.request<ListCustomersResponse>("GET", `/api/governance/customers${buildQuery(params)}`);
  }

  createCustomer(input: { name: string; budget?: BifrostBudget; rate_limit?: BifrostRateLimit }) {
    return this.request<CreateCustomerResponse>("POST", `/api/governance/customers`, input);
  }

  /** Replace a customer's budget. The gateway keeps the budget's id and its usage so far. */
  updateCustomerBudget(customerId: string, budget: { max_limit: number; reset_duration: string }) {
    return this.request<CreateCustomerResponse>("PUT", `/api/governance/customers/${encodeURIComponent(customerId)}`, {
      budget,
    });
  }

  listVirtualKeys(params: { search?: string; customer_id?: string; limit?: number; offset?: number } = {}) {
    return this.request<ListVirtualKeysResponse>("GET", `/api/governance/virtual-keys${buildQuery(params)}`);
  }

  createVirtualKey(input: {
    name: string;
    description?: string;
    customer_id: string;
    provider_configs: ProviderConfigInput[];
    /** The key's own budgets, each with its own period, beside its customer's. */
    budgets?: Array<{ max_limit: number; reset_duration: string }>;
    /** RFC 3339, in the future: the gateway refuses the key after it. Omitted: it never expires. */
    expires_at?: string;
  }) {
    return this.request<VirtualKeyResponse>("POST", `/api/governance/virtual-keys`, input);
  }

  getVirtualKey(vkId: string) {
    return this.request<VirtualKeyResponse>("GET", `/api/governance/virtual-keys/${encodeURIComponent(vkId)}`);
  }

  deleteVirtualKey(vkId: string) {
    return this.request<unknown>("DELETE", `/api/governance/virtual-keys/${encodeURIComponent(vkId)}`);
  }

  /** Bifrost REPLACES the VK's provider_configs with this set: always send all of them. */
  updateVirtualKey(vkId: string, input: { provider_configs: ProviderConfigInput[] }) {
    return this.request<VirtualKeyResponse>("PUT", `/api/governance/virtual-keys/${encodeURIComponent(vkId)}`, input);
  }

  listProviders() {
    return this.request<ListProvidersResponse>("GET", `/api/providers`);
  }

  /** An OpenAI-compatible custom provider, without a key: add it with createProviderKey. */
  createProvider(input: BifrostCustomProviderInput) {
    return this.request<unknown>("POST", `/api/providers`, input);
  }

  deleteProvider(provider: string) {
    return this.request<unknown>("DELETE", `/api/providers/${encodeURIComponent(provider)}`);
  }

  /** One provider's config: its network settings and concurrency among them. */
  getProvider(provider: string) {
    return this.request<BifrostProviderConfig>("GET", `/api/providers/${encodeURIComponent(provider)}`);
  }

  /** Bifrost replaces the provider's network settings and concurrency with these: send both, as getProvider read them, and a custom provider's config. */
  updateProvider(provider: string, input: { network_config: BifrostNetworkConfig; concurrency_and_buffer_size?: unknown; custom_provider_config?: unknown }) {
    return this.request<unknown>("PUT", `/api/providers/${encodeURIComponent(provider)}`, input);
  }

  // ── provider keys (bifrost transports/v2.2.2 handlers/provider_keys.go) ──

  listProviderKeys(provider: string) {
    return this.request<ListProviderKeysResponse>("GET", keysPath(provider));
  }

  createProviderKey(provider: string, key: BifrostKeyInput) {
    return this.request<BifrostKey>("POST", keysPath(provider), key);
  }

  /** Bifrost REPLACES the key with this one: send every field. */
  updateProviderKey(provider: string, keyId: string, key: BifrostKeyInput) {
    return this.request<BifrostKey>("PUT", keysPath(provider, keyId), key);
  }

  deleteProviderKey(provider: string, keyId: string) {
    return this.request<unknown>("DELETE", keysPath(provider, keyId));
  }

  /** Lists the provider's models with this key, and returns the key with the outcome as its `status`. */
  checkProviderKey(provider: string, keyId: string) {
    return this.request<BifrostKey>("POST", `${keysPath(provider, keyId)}/refresh-models`);
  }

  // ── client config (handlers/config.go) ──

  getConfig() {
    return this.request<BifrostConfigResponse>("GET", `/api/config`);
  }

  /** Bifrost copies most client fields from the body as sent: pass the whole section read from getConfig. */
  updateClientConfig(clientConfig: BifrostConfigResponse["client_config"]) {
    return this.request<unknown>("PUT", `/api/config`, { client_config: clientConfig });
  }
}

const keysPath = (provider: string, keyId?: string) =>
  `/api/providers/${encodeURIComponent(provider)}/keys${keyId ? `/${encodeURIComponent(keyId)}` : ""}`;

function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") usp.set(k, String(v));
  }
  const s = usp.toString();
  return s ? `?${s}` : "";
}
