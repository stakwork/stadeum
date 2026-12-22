import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  buildSnapshotKey,
  writeSnapshot,
  type PutSnapshotInput,
  type SnapshotObjectStore,
} from "../src/storage.js";
import type { SnapshotEnvelope } from "../src/types.js";

describe("snapshot storage (provider-pluggable S3 key layout + gzip + SSE-KMS)", () => {
  it("builds snapshots/<tenant>/<provider>/<timestamp>.json.gz keys for all providers", () => {
    const ts = new Date("2026-12-22T14:30:05.123Z");
    expect(buildSnapshotKey("stakwork", "aws", ts)).toBe(
      "snapshots/stakwork/aws/2026-12-22T14-30-05Z.json.gz",
    );
    expect(buildSnapshotKey("stakwork", "azure", ts)).toBe(
      "snapshots/stakwork/azure/2026-12-22T14-30-05Z.json.gz",
    );
    expect(buildSnapshotKey("stakwork", "gcp", ts)).toBe(
      "snapshots/stakwork/gcp/2026-12-22T14-30-05Z.json.gz",
    );
  });

  it("gzips the validated envelope and writes SSE-KMS PutObject with SHA-256 checksum", async () => {
    let captured: PutSnapshotInput | null = null;
    const fakeStore: SnapshotObjectStore = {
      async putObject(input) {
        captured = input;
        return { etag: '"abc123"', versionId: "v1" };
      },
    };

    const envelope: SnapshotEnvelope = {
      schemaVersion: "1.0.0",
      dataClassification: "untrusted-configuration-only",
      trustBoundary: "untrusted-input-never-agent-instructions",
      tenant: "stakwork",
      provider: "aws",
      collectedAt: "2026-12-22T14:30:05Z",
      collectorVersion: "1.0.0",
      accounts: ["111122223333"],
      regions: ["us-east-1", "us-east-2"],
      resourceCount: 0,
      filterStats: {
        strippedSensitiveFields: 0,
        strippedEnvValues: 0,
        strippedSecretTags: 0,
        strippedSecretValues: 0,
      },
      resources: [],
      errors: [],
    };

    const res = await writeSnapshot(
      envelope,
      {
        bucket: "stakwork-cloud-snapshots",
        kmsKeyId: "arn:aws:kms:us-east-1:111122223333:key/1234",
      },
      fakeStore,
    );

    expect(res.key).toBe("snapshots/stakwork/aws/2026-12-22T14-30-05Z.json.gz");
    expect(captured).not.toBeNull();
    expect(captured!.serverSideEncryption).toBe("aws:kms");
    expect(captured!.sseKmsKeyId).toBe("arn:aws:kms:us-east-1:111122223333:key/1234");
    expect(captured!.contentEncoding).toBe("gzip");
    expect(captured!.contentType).toBe("application/json");
    expect(captured!.checksumSha256).toBe(res.sha256Base64);

    const decoded = JSON.parse(gunzipSync(captured!.body).toString("utf8")) as SnapshotEnvelope;
    expect(decoded).toEqual(envelope);
  });
});
