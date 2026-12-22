import { filterResources } from "./filter.js";
import { validateSnapshotEnvelope } from "./schema.js";
import {
  writeSnapshot,
  type SnapshotObjectStore,
  type SnapshotWriterConfig,
  type WriteSnapshotResult,
} from "./storage.js";
import type { CloudProvider, SnapshotEnvelope } from "./types.js";
import { AwsCollector } from "./providers/aws/collector.js";
import {
  DEFAULT_ACTIVE_REGIONS,
  DEFAULT_CONFIG_AGGREGATOR_NAME,
  type AwsCrossAccountTarget,
} from "./providers/aws/config.js";
import { ProviderRegistry } from "./providers/index.js";

export interface SnapshotRunSummary {
  tenant: string;
  startedAt: string;
  snapshots: Array<{
    provider: CloudProvider;
    key: string;
    bucket: string;
    resourceCount: number;
    errorCount: number;
    compressedBytes: number;
    uncompressedBytes: number;
    sha256Base64: string;
  }>;
}

export interface SnapshotRunnerDeps {
  tenant: string;
  registry: ProviderRegistry;
  writerConfig: SnapshotWriterConfig;
  store?: SnapshotObjectStore;
  now?: () => Date;
}

/**
 * Runs every registered provider collector, filters all sensitive/data-plane
 * fields deterministically, validates the resulting snapshot envelope against
 * the untrusted-input schema, and writes gzipped SSE-KMS JSON to S3.
 */
export async function runSnapshotJob(deps: SnapshotRunnerDeps): Promise<SnapshotRunSummary> {
  const now = deps.now ? deps.now() : new Date();
  const snapshots: SnapshotRunSummary["snapshots"] = [];

  for (const collector of deps.registry.list()) {
    const rawResult = await collector.collect({
      tenant: deps.tenant,
      now,
    });

    const { resources, stats } = filterResources(rawResult.resources);

    const envelope: SnapshotEnvelope = validateSnapshotEnvelope({
      schemaVersion: "1.0.0",
      dataClassification: "untrusted-configuration-only",
      trustBoundary: "untrusted-input-never-agent-instructions",
      tenant: deps.tenant,
      provider: collector.provider,
      collectedAt: rawResult.collectedAt,
      collectorVersion: collector.version,
      accounts: rawResult.accounts,
      regions: rawResult.regions,
      resourceCount: resources.length,
      filterStats: stats,
      resources,
      errors: rawResult.errors,
    });

    const written: WriteSnapshotResult = await writeSnapshot(
      envelope,
      deps.writerConfig,
      deps.store,
    );

    snapshots.push({
      provider: collector.provider,
      key: written.key,
      bucket: written.bucket,
      resourceCount: envelope.resourceCount,
      errorCount: envelope.errors.length,
      compressedBytes: written.compressedBytes,
      uncompressedBytes: written.uncompressedBytes,
      sha256Base64: written.sha256Base64,
    });
  }

  return {
    tenant: deps.tenant,
    startedAt: now.toISOString(),
    snapshots,
  };
}

function requireEnv(env: NodeJS.ProcessEnv, key: string): string {
  const val = env[key]?.trim();
  if (!val) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return val;
}

function parseTargetAccounts(raw: string): AwsCrossAccountTarget[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("SNAPSHOT_TARGET_ACCOUNTS_JSON must be a non-empty JSON array");
  }
  return parsed.map((entry, idx) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`SNAPSHOT_TARGET_ACCOUNTS_JSON[${idx}] must be an object`);
    }
    const rec = entry as Record<string, unknown>;
    if (typeof rec.accountId !== "string" || typeof rec.roleArn !== "string") {
      throw new Error(`SNAPSHOT_TARGET_ACCOUNTS_JSON[${idx}] requires string accountId and roleArn`);
    }
    return {
      accountId: rec.accountId,
      roleArn: rec.roleArn,
      ...(typeof rec.externalId === "string" && rec.externalId.length > 0
        ? { externalId: rec.externalId }
        : {}),
    };
  });
}

export function buildDepsFromEnv(env: NodeJS.ProcessEnv = process.env): SnapshotRunnerDeps {
  const tenant = requireEnv(env, "SNAPSHOT_TENANT");
  const bucket = requireEnv(env, "SNAPSHOT_BUCKET");
  const kmsKeyId = requireEnv(env, "SNAPSHOT_KMS_KEY_ID");
  const aggregatorRegion = env.SNAPSHOT_AGGREGATOR_REGION?.trim() || "us-east-1";
  const aggregatorName = env.SNAPSHOT_CONFIG_AGGREGATOR?.trim() || DEFAULT_CONFIG_AGGREGATOR_NAME;
  const activeRegions = env.SNAPSHOT_ACTIVE_REGIONS
    ? env.SNAPSHOT_ACTIVE_REGIONS.split(",")
        .map((r) => r.trim())
        .filter(Boolean)
    : [...DEFAULT_ACTIVE_REGIONS];
  const targetAccounts = parseTargetAccounts(requireEnv(env, "SNAPSHOT_TARGET_ACCOUNTS_JSON"));
  const resourceExplorerViewArn = env.SNAPSHOT_RESOURCE_EXPLORER_VIEW_ARN?.trim() || undefined;

  const registry = new ProviderRegistry().register(
    new AwsCollector({
      aggregatorRegion,
      aggregatorName,
      activeRegions,
      targetAccounts,
      ...(resourceExplorerViewArn ? { resourceExplorerViewArn } : {}),
    }),
  );

  return {
    tenant,
    registry,
    writerConfig: {
      bucket,
      kmsKeyId,
      region: aggregatorRegion,
    },
  };
}

/**
 * AWS Lambda entrypoint.
 *
 * Strictly NO-INPUT: invocation event payloads (from EventBridge schedule or
 * on-demand refresh) are intentionally ignored so callers can never override
 * tenant, bucket, target role ARNs, or collection scope.
 */
export async function handler(_event?: unknown): Promise<SnapshotRunSummary> {
  const deps = buildDepsFromEnv(process.env);
  return runSnapshotJob(deps);
}
