import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { REDACTED_MARKER } from "../src/filter.js";
import { runSnapshotJob } from "../src/handler.js";
import { AzureCollector, GcpCollector, ProviderRegistry } from "../src/providers/index.js";
import type { PutSnapshotInput, SnapshotObjectStore } from "../src/storage.js";
import type { ProviderCollector, SnapshotEnvelope } from "../src/types.js";

describe("snapshot job runner & multi-cloud provider registry", () => {
  it("runs registered providers, filters secrets/env/userData, validates schema, and writes gzipped S3 snapshot", async () => {
    const writes: PutSnapshotInput[] = [];
    const fakeStore: SnapshotObjectStore = {
      async putObject(input) {
        writes.push(input);
        return { etag: '"etag-1"', versionId: "ver-1" };
      },
    };

    const fakeAwsProvider: ProviderCollector = {
      provider: "aws",
      version: "1.0.0",
      async collect(ctx) {
        return {
          provider: "aws",
          collectedAt: ctx.now.toISOString(),
          accounts: ["111122223333"],
          regions: ["us-east-1", "us-east-2"],
          resources: [
            {
              id: "arn:aws:lambda:us-east-1:111122223333:function:api",
              type: "AWS::Lambda::Function",
              accountId: "111122223333",
              region: "us-east-1",
              source: "aws-describe",
              name: "api",
              capturedAt: ctx.now.toISOString(),
              configuration: {
                runtime: "nodejs22.x",
                userData: "must-be-stripped",
                Environment: {
                  Variables: {
                    DB_PASS: "super-secret",
                    LOG_LEVEL: "info",
                  },
                },
              },
              tags: {
                env: "prod",
                api_token: "secret-tag-value",
              },
            },
          ],
          errors: [],
        };
      },
    };

    const registry = new ProviderRegistry().register(fakeAwsProvider);
    const summary = await runSnapshotJob({
      tenant: "stakwork",
      registry,
      writerConfig: {
        bucket: "stakwork-snapshots",
        kmsKeyId: "arn:aws:kms:us-east-1:111122223333:key/abcd",
      },
      store: fakeStore,
      now: () => new Date("2026-12-22T15:00:00Z"),
    });

    expect(summary.tenant).toBe("stakwork");
    expect(summary.snapshots).toHaveLength(1);
    expect(summary.snapshots[0]!.key).toBe("snapshots/stakwork/aws/2026-12-22T15-00-00Z.json.gz");
    expect(writes).toHaveLength(1);

    const envelope = JSON.parse(gunzipSync(writes[0]!.body).toString("utf8")) as SnapshotEnvelope;
    expect(envelope.dataClassification).toBe("untrusted-configuration-only");
    expect(envelope.trustBoundary).toBe("untrusted-input-never-agent-instructions");
    expect(envelope.filterStats.strippedSensitiveFields).toBe(1);
    expect(envelope.filterStats.strippedEnvValues).toBe(2);
    expect(envelope.filterStats.strippedSecretTags).toBe(1);

    const fnCfg = envelope.resources[0]!.configuration;
    expect(fnCfg.userData).toBeUndefined();
    expect((fnCfg.Environment as { Variables: Record<string, string> }).Variables).toEqual({
      DB_PASS: REDACTED_MARKER,
      LOG_LEVEL: REDACTED_MARKER,
    });
    expect(envelope.resources[0]!.tags).toEqual({ env: "prod" });
  });

  it("exposes deferred Phase 2 Azure and GCP collectors conforming to ProviderCollector", async () => {
    const azure = new AzureCollector({
      entraAppClientId: "00000000-0000-0000-0000-000000000001",
      azureTenantId: "00000000-0000-0000-0000-000000000002",
      managementGroupId: "stakwork-mg",
      tokenAudience: "api://AzureADTokenExchange",
    });
    const gcp = new GcpCollector({
      workloadIdentityProvider: "projects/123/locations/global/workloadIdentityPools/aws/providers/aws",
      serviceAccountEmail: "cloud-snapshot@stakwork.iam.gserviceaccount.com",
      scope: "organizations/1234567890",
    });

    expect(azure.provider).toBe("azure");
    expect(gcp.provider).toBe("gcp");

    await expect(azure.collect({ tenant: "stakwork", now: new Date() })).rejects.toThrow(
      /deferred past Phase 1/,
    );
    await expect(gcp.collect({ tenant: "stakwork", now: new Date() })).rejects.toThrow(
      /deferred past Phase 1/,
    );
  });
});
