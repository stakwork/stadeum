import { z } from "zod";
import { isSensitiveFieldName } from "./filter.js";
import type { SnapshotEnvelope } from "./types.js";

const SAFE_IDENTIFIER = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export const CloudProviderSchema = z.enum(["aws", "azure", "gcp"]);

export const CollectionSourceSchema = z.enum([
  "aws-config",
  "aws-resource-explorer",
  "aws-describe",
  "azure-resource-graph",
  "gcp-cloud-asset-inventory",
]);

/**
 * Recursively asserts that no forbidden data-plane or secret field name survived
 * filtering. Acts as defense-in-depth at the untrusted-input schema boundary.
 */
function hasForbiddenKeys(value: unknown, depth = 0): string | null {
  if (depth > 32 || value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = hasForbiddenKeys(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") {
      return k;
    }
    if (isSensitiveFieldName(k)) {
      return k;
    }
    const hit = hasForbiddenKeys(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

export const NormalizedResourceSchema = z
  .object({
    id: z.string().min(1).max(2048),
    type: z.string().min(1).max(256),
    accountId: z.string().min(1).max(128),
    region: z.string().min(1).max(64),
    source: CollectionSourceSchema,
    name: z.string().min(1).max(512).optional(),
    capturedAt: z.string().regex(ISO_TIMESTAMP, "capturedAt must be an ISO-8601 UTC timestamp"),
    configuration: z.record(z.string(), z.unknown()).superRefine((cfg, ctx) => {
      const forbidden = hasForbiddenKeys(cfg);
      if (forbidden) {
        ctx.addIssue({
          code: "custom",
          message: `Forbidden sensitive/data-plane field present in configuration: ${forbidden}`,
        });
      }
    }),
    tags: z.record(z.string().max(256), z.string().max(1024)).optional(),
  })
  .strict();

export const CollectorErrorSchema = z
  .object({
    source: CollectionSourceSchema,
    accountId: z.string().max(128).optional(),
    region: z.string().max(64).optional(),
    operation: z.string().min(1).max(256),
    message: z.string().min(1).max(2048),
  })
  .strict();

export const FilterStatsSchema = z
  .object({
    strippedSensitiveFields: z.number().int().nonnegative(),
    strippedEnvValues: z.number().int().nonnegative(),
    strippedSecretTags: z.number().int().nonnegative(),
    strippedSecretValues: z.number().int().nonnegative(),
  })
  .strict();

export const SnapshotEnvelopeSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    dataClassification: z.literal("untrusted-configuration-only"),
    trustBoundary: z.literal("untrusted-input-never-agent-instructions"),
    tenant: z.string().regex(SAFE_IDENTIFIER, "tenant must be a safe identifier"),
    provider: CloudProviderSchema,
    collectedAt: z.string().regex(ISO_TIMESTAMP, "collectedAt must be an ISO-8601 UTC timestamp"),
    collectorVersion: z.string().min(1).max(64),
    accounts: z.array(z.string().min(1).max(128)),
    regions: z.array(z.string().min(1).max(64)),
    resourceCount: z.number().int().nonnegative(),
    filterStats: FilterStatsSchema,
    resources: z.array(NormalizedResourceSchema),
    errors: z.array(CollectorErrorSchema),
  })
  .strict()
  .refine((env) => env.resourceCount === env.resources.length, {
    message: "resourceCount must match resources.length",
    path: ["resourceCount"],
  });

/**
 * Validates any snapshot payload (produced or received) as untrusted input.
 * Throws a ZodError if any field violates the configuration-only schema.
 */
export function validateSnapshotEnvelope(raw: unknown): SnapshotEnvelope {
  return SnapshotEnvelopeSchema.parse(raw);
}

/**
 * Validates raw JSON text from an untrusted provider API (e.g. AWS Config
 * `configuration` JSON string) into a plain object without prototype pollution.
 */
export function parseUntrustedJsonObject(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Expected a JSON object from untrusted provider payload");
  }
  return parsed as Record<string, unknown>;
}
