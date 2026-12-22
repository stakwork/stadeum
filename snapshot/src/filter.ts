import type { FilterStats, NormalizedResource } from "./types.js";

export const REDACTED_MARKER = "[REDACTED]";
export const MAX_FILTER_DEPTH = 32;

const FORBIDDEN_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Field names whose values are unconditionally stripped because they carry
 * data-plane content, user data, command lines, shell history, or secret values.
 */
const STRIPPED_FIELD_PATTERNS: readonly RegExp[] = [
  /^user_?data$/i,
  /^console_?(output|screenshot)$/i,
  /^shell_?history$/i,
  /^command_?(line|s|input|output|document|parameters)?$/i,
  /^entry_?point$/i,
  /^log_?(events|contents|messages|lines|data)$/i,
  /^object_?(body|content|data)$/i,
  /^secret_?(string|binary|value|key|access_?key|token)s?$/i,
  /^(master_?user_?|db_?|admin_?|root_?)?pass(word|wd|phrase)$/i,
  /^private_?key$/i,
  /^client_?secret$/i,
  /^api_?key$/i,
  /^access_?key_?secret$/i,
  /^session_?token$/i,
  /^(auth|bearer|refresh|id|access)_?token$/i,
  /^credentials?$/i,
  /^plaintext$/i,
  /^connection_?string$/i,
  /^dsn$/i,
];

/**
 * Tag keys that look like secrets/credentials and must be stripped completely.
 */
const SECRET_TAG_KEY_PATTERNS: readonly RegExp[] = [
  /secret/i,
  /pass(word|wd|phrase)/i,
  /token/i,
  /api[_-]?key/i,
  /access[_-]?key/i,
  /private[_-]?key/i,
  /credential/i,
  /auth(orization)?/i,
  /bearer/i,
  /cert(ificate)?[_-]?key/i,
  /webhook[_-]?url/i,
  /connection[_-]?string/i,
  /\bdsn\b/i,
  /\bpem\b/i,
];

/**
 * Value patterns that look like secrets regardless of field or tag name.
 */
const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bsk-(?:live|test|ant|proj)-[A-Za-z0-9_-]{16,}\b/,
  /\b(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps):\/\/[^/\s:@]+:[^/\s@]+@/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i,
];

export function isSensitiveFieldName(key: string): boolean {
  return STRIPPED_FIELD_PATTERNS.some((re) => re.test(key));
}

export function isSecretLikeTagKey(key: string): boolean {
  return SECRET_TAG_KEY_PATTERNS.some((re) => re.test(key));
}

export function isSecretLikeValue(value: string): boolean {
  return SECRET_VALUE_PATTERNS.some((re) => re.test(value));
}

export function createEmptyFilterStats(): FilterStats {
  return {
    strippedSensitiveFields: 0,
    strippedEnvValues: 0,
    strippedSecretTags: 0,
    strippedSecretValues: 0,
  };
}

/**
 * Strips environment variable values while preserving variable names so
 * configuration structure (which env vars exist) remains visible without values.
 */
function sanitizeEnvMap(
  obj: Record<string, unknown>,
  stats: FilterStats,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
    out[key] = REDACTED_MARKER;
    stats.strippedEnvValues += 1;
  }
  return out;
}

/**
 * Handles ECS-style environment arrays: [{ name: "FOO", value: "bar" }]
 * and AWS secrets arrays: [{ name: "FOO", valueFrom: "arn:..." }].
 */
function isEnvEntryArray(arr: unknown[]): boolean {
  if (arr.length === 0) return false;
  return arr.every((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return false;
    }
    const rec = item as Record<string, unknown>;
    const hasName = typeof rec.name === "string" || typeof rec.Name === "string";
    const hasValue = "value" in rec || "Value" in rec;
    return hasName && hasValue;
  });
}

function sanitizeEnvEntryArray(
  arr: unknown[],
  stats: FilterStats,
): Array<Record<string, unknown>> {
  return arr.map((item) => {
    const rec = item as Record<string, unknown>;
    const nameKey = "name" in rec ? "name" : "Name";
    const valueKey = "value" in rec ? "value" : "Value";
    stats.strippedEnvValues += 1;
    return {
      [nameKey]: rec[nameKey],
      [valueKey]: REDACTED_MARKER,
    };
  });
}

/**
 * Handles AWS-style tag arrays: [{ Key: "k", Value: "v" }] or [{ key: "k", value: "v" }].
 */
function isTagEntryArray(arr: unknown[]): boolean {
  if (arr.length === 0) return false;
  return arr.every((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return false;
    }
    const rec = item as Record<string, unknown>;
    return (
      (typeof rec.Key === "string" && "Value" in rec) ||
      (typeof rec.key === "string" && "value" in rec)
    );
  });
}

function sanitizeTagEntryArray(
  arr: unknown[],
  stats: FilterStats,
): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  for (const item of arr) {
    const rec = item as Record<string, unknown>;
    const kField = typeof rec.Key === "string" ? "Key" : "key";
    const vField = kField === "Key" ? "Value" : "value";
    const tagKey = String(rec[kField] ?? "");
    const tagVal = rec[vField] == null ? "" : String(rec[vField]);
    if (isSecretLikeTagKey(tagKey) || isSecretLikeValue(tagVal)) {
      stats.strippedSecretTags += 1;
      continue;
    }
    out.push({ [kField]: tagKey, [vField]: tagVal });
  }
  return out;
}

export function sanitizeTagsMap(
  tags: Record<string, unknown> | undefined,
  stats: FilterStats,
): Record<string, string> | undefined {
  if (!tags) return undefined;
  const out: Record<string, string> = {};
  for (const [k, raw] of Object.entries(tags)) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
    const v = raw == null ? "" : String(raw);
    if (isSecretLikeTagKey(k) || isSecretLikeValue(v)) {
      stats.strippedSecretTags += 1;
      continue;
    }
    out[k] = v;
  }
  return out;
}

function sanitizeValue(
  value: unknown,
  stats: FilterStats,
  depth: number,
): unknown {
  if (depth > MAX_FILTER_DEPTH) {
    stats.strippedSensitiveFields += 1;
    return "[MAX_DEPTH_EXCEEDED]";
  }
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    if (isSecretLikeValue(value)) {
      stats.strippedSecretValues += 1;
      return REDACTED_MARKER;
    }
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, stats, depth + 1));
  }
  if (typeof value === "object") {
    return sanitizeObject(value as Record<string, unknown>, stats, depth + 1);
  }
  return undefined;
}

export function sanitizeObject(
  input: Record<string, unknown>,
  stats: FilterStats,
  depth = 0,
): Record<string, unknown> {
  if (depth > MAX_FILTER_DEPTH) {
    stats.strippedSensitiveFields += 1;
    return { _truncated: "[MAX_DEPTH_EXCEEDED]" };
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) continue;

    // 1. Unconditionally strip known data-plane / secret / command / user-data fields.
    if (isSensitiveFieldName(key)) {
      stats.strippedSensitiveFields += 1;
      continue;
    }

    // 2. Lambda/ECS environment variables: keep names, strip all values.
    if (/^environment$/i.test(key)) {
      if (Array.isArray(val) && isEnvEntryArray(val)) {
        out[key] = sanitizeEnvEntryArray(val, stats);
        continue;
      }
      if (typeof val === "object" && val !== null && !Array.isArray(val)) {
        const envObj = val as Record<string, unknown>;
        const sanitizedEnv: Record<string, unknown> = {};
        for (const [ek, ev] of Object.entries(envObj)) {
          if (FORBIDDEN_PROTO_KEYS.has(ek)) continue;
          if (/^variables$/i.test(ek) && typeof ev === "object" && ev !== null && !Array.isArray(ev)) {
            sanitizedEnv[ek] = sanitizeEnvMap(ev as Record<string, unknown>, stats);
          } else {
            sanitizedEnv[ek] = sanitizeValue(ev, stats, depth + 1);
          }
        }
        out[key] = sanitizedEnv;
        continue;
      }
    }

    if (/^(env|env_?vars|environment_?variables)$/i.test(key)) {
      if (Array.isArray(val) && isEnvEntryArray(val)) {
        out[key] = sanitizeEnvEntryArray(val, stats);
        continue;
      }
      if (typeof val === "object" && val !== null && !Array.isArray(val)) {
        out[key] = sanitizeEnvMap(val as Record<string, unknown>, stats);
        continue;
      }
    }

    // 3. Tags (map or AWS Key/Value array): strip secret-like tag keys and values.
    if (/^tags?$/i.test(key)) {
      if (Array.isArray(val) && isTagEntryArray(val)) {
        out[key] = sanitizeTagEntryArray(val, stats);
        continue;
      }
      if (typeof val === "object" && val !== null && !Array.isArray(val)) {
        out[key] = sanitizeTagsMap(val as Record<string, unknown>, stats) ?? {};
        continue;
      }
    }

    // 4. Recurse into nested values.
    out[key] = sanitizeValue(val, stats, depth + 1);
  }
  return out;
}

/**
 * Deterministically filters a NormalizedResource so only configuration metadata
 * remains (no userData, no Lambda/ECS env var values, no secret-like tags,
 * no secret values, no log/object contents, no command lines or shell history).
 */
export function filterResource(
  resource: NormalizedResource,
  stats: FilterStats,
): NormalizedResource {
  const configuration = sanitizeObject(resource.configuration, stats, 0);
  const tags = sanitizeTagsMap(resource.tags, stats);
  return {
    ...resource,
    configuration,
    ...(tags !== undefined ? { tags } : {}),
  };
}

export function filterResources(resources: NormalizedResource[]): {
  resources: NormalizedResource[];
  stats: FilterStats;
} {
  const stats = createEmptyFilterStats();
  const filtered = resources.map((r) => filterResource(r, stats));
  return { resources: filtered, stats };
}
