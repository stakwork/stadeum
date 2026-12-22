import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { CloudProvider, SnapshotEnvelope } from "./types.js";
import { validateSnapshotEnvelope } from "./schema.js";

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export interface SnapshotWriterConfig {
  bucket: string;
  kmsKeyId: string;
  region?: string;
}

export interface PutSnapshotInput {
  bucket: string;
  key: string;
  body: Uint8Array;
  contentType: "application/json";
  contentEncoding: "gzip";
  serverSideEncryption: "aws:kms";
  sseKmsKeyId: string;
  checksumSha256: string;
  metadata: Record<string, string>;
}

export interface SnapshotObjectStore {
  putObject(input: PutSnapshotInput): Promise<{ etag?: string; versionId?: string }>;
}

export interface WriteSnapshotResult {
  bucket: string;
  key: string;
  uncompressedBytes: number;
  compressedBytes: number;
  sha256Base64: string;
  etag?: string;
  versionId?: string;
}

/**
 * Formats a UTC timestamp into a sortable, S3-safe token:
 * `2026-12-22T14-30-00Z` (no colons).
 */
export function formatSnapshotTimestamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-");
}

/**
 * Builds the provider-pluggable S3 object key:
 * `snapshots/<tenant>/<provider>/<timestamp>.json.gz`
 */
export function buildSnapshotKey(
  tenant: string,
  provider: CloudProvider,
  timestamp: Date,
): string {
  if (!SAFE_SEGMENT.test(tenant)) {
    throw new Error(`Invalid tenant identifier for snapshot key: ${tenant}`);
  }
  const ts = formatSnapshotTimestamp(timestamp);
  return `snapshots/${tenant}/${provider}/${ts}.json.gz`;
}

export function createAwsS3SnapshotStore(region?: string): SnapshotObjectStore {
  const client = new S3Client(region ? { region } : {});
  return {
    async putObject(input: PutSnapshotInput) {
      const res = await client.send(
        new PutObjectCommand({
          Bucket: input.bucket,
          Key: input.key,
          Body: input.body,
          ContentType: input.contentType,
          ContentEncoding: input.contentEncoding,
          ServerSideEncryption: input.serverSideEncryption,
          SSEKMSKeyId: input.sseKmsKeyId,
          ChecksumSHA256: input.checksumSha256,
          Metadata: input.metadata,
        }),
      );
      return {
        ...(res.ETag ? { etag: res.ETag } : {}),
        ...(res.VersionId ? { versionId: res.VersionId } : {}),
      };
    },
  };
}

/**
 * Schema-validates the snapshot envelope, serializes to JSON, gzips it, and
 * writes it to the SSE-KMS Object-Locked S3 bucket using PutObject only.
 */
export async function writeSnapshot(
  envelope: SnapshotEnvelope,
  config: SnapshotWriterConfig,
  store: SnapshotObjectStore = createAwsS3SnapshotStore(config.region),
): Promise<WriteSnapshotResult> {
  // Always re-validate the envelope before persisting.
  const validated = validateSnapshotEnvelope(envelope);
  const collectedDate = new Date(validated.collectedAt);
  const key = buildSnapshotKey(validated.tenant, validated.provider, collectedDate);

  const jsonBytes = Buffer.from(JSON.stringify(validated), "utf8");
  const gzipped = gzipSync(jsonBytes, { level: 9 });
  const sha256Base64 = createHash("sha256").update(gzipped).digest("base64");

  const putResult = await store.putObject({
    bucket: config.bucket,
    key,
    body: gzipped,
    contentType: "application/json",
    contentEncoding: "gzip",
    serverSideEncryption: "aws:kms",
    sseKmsKeyId: config.kmsKeyId,
    checksumSha256: sha256Base64,
    metadata: {
      "snapshot-schema-version": validated.schemaVersion,
      "snapshot-tenant": validated.tenant,
      "snapshot-provider": validated.provider,
      "snapshot-classification": validated.dataClassification,
    },
  });

  return {
    bucket: config.bucket,
    key,
    uncompressedBytes: jsonBytes.byteLength,
    compressedBytes: gzipped.byteLength,
    sha256Base64,
    ...(putResult.etag ? { etag: putResult.etag } : {}),
    ...(putResult.versionId ? { versionId: putResult.versionId } : {}),
  };
}
