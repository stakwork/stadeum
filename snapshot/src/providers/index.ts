import type { CloudProvider, ProviderCollector } from "../types.js";

export class ProviderRegistry {
  private readonly collectors = new Map<CloudProvider, ProviderCollector>();

  register(collector: ProviderCollector): this {
    if (this.collectors.has(collector.provider)) {
      throw new Error(`Provider already registered: ${collector.provider}`);
    }
    this.collectors.set(collector.provider, collector);
    return this;
  }

  get(provider: CloudProvider): ProviderCollector | undefined {
    return this.collectors.get(provider);
  }

  list(): ProviderCollector[] {
    return Array.from(this.collectors.values());
  }
}

export { AwsCollector } from "./aws/collector.js";
export { AzureCollector } from "./azure/collector.js";
export { GcpCollector } from "./gcp/collector.js";
