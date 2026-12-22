import { describe, expect, it } from "vitest";
import {
  REDACTED_MARKER,
  filterResources,
  isSecretLikeTagKey,
  isSecretLikeValue,
} from "../src/filter.js";
import type { NormalizedResource } from "../src/types.js";

function makeResource(
  configuration: Record<string, unknown>,
  tags?: Record<string, string>,
): NormalizedResource {
  return {
    id: "arn:aws:lambda:us-east-1:111122223333:function:demo",
    type: "AWS::Lambda::Function",
    accountId: "111122223333",
    region: "us-east-1",
    source: "aws-describe",
    capturedAt: "2026-12-22T14:00:00Z",
    configuration,
    ...(tags ? { tags } : {}),
  };
}

describe("deterministic sensitive-data filter", () => {
  it("strips EC2 userData, console output, shell history, and command lines", () => {
    const { resources, stats } = filterResources([
      makeResource({
        instanceId: "i-1234567890abcdef0",
        instanceType: "t3.medium",
        userData: "IyEvYmluL2Jhc2gKZXhwb3J0IFNFQ1JFVD1mb28=",
        launchTemplateData: {
          UserData: "secret-bootstrap-script",
          imageId: "ami-0123456789abcdef0",
        },
        consoleOutput: "boot logs with creds",
        shellHistory: "curl -H 'Authorization: Bearer xyz'",
        command: ["sh", "-c", "echo $SECRET"],
        entryPoint: ["/bin/sh"],
      }),
    ]);

    const cfg = resources[0]!.configuration;
    expect(cfg.instanceId).toBe("i-1234567890abcdef0");
    expect(cfg.userData).toBeUndefined();
    expect((cfg.launchTemplateData as Record<string, unknown>).UserData).toBeUndefined();
    expect((cfg.launchTemplateData as Record<string, unknown>).imageId).toBe("ami-0123456789abcdef0");
    expect(cfg.consoleOutput).toBeUndefined();
    expect(cfg.shellHistory).toBeUndefined();
    expect(cfg.command).toBeUndefined();
    expect(cfg.entryPoint).toBeUndefined();
    expect(stats.strippedSensitiveFields).toBe(6);
  });

  it("strips Lambda and ECS environment variable values while keeping keys", () => {
    const { resources, stats } = filterResources([
      makeResource({
        FunctionName: "my-fn",
        Environment: {
          Variables: {
            NODE_ENV: "production",
            DATABASE_URL: "postgres://user:pass@db.internal:5432/app",
            API_TOKEN: "super-secret-value",
          },
        },
        containerDefinitions: [
          {
            name: "web",
            image: "ghcr.io/stakwork/stadeum-ui:stable",
            environment: [
              { name: "PORT", value: "3000" },
              { name: "AUTH_SECRET", value: "top-secret-123" },
            ],
          },
        ],
      }),
    ]);

    const cfg = resources[0]!.configuration;
    const lambdaVars = (cfg.Environment as { Variables: Record<string, string> }).Variables;
    expect(lambdaVars).toEqual({
      NODE_ENV: REDACTED_MARKER,
      DATABASE_URL: REDACTED_MARKER,
      API_TOKEN: REDACTED_MARKER,
    });

    const ecsEnv = (cfg.containerDefinitions as Array<{ environment: Array<{ name: string; value: string }> }>)[0]!
      .environment;
    expect(ecsEnv).toEqual([
      { name: "PORT", value: REDACTED_MARKER },
      { name: "AUTH_SECRET", value: REDACTED_MARKER },
    ]);
    expect(stats.strippedEnvValues).toBe(5);
  });

  it("strips secret-like tags in both map and AWS Key/Value array forms", () => {
    const { resources, stats } = filterResources([
      makeResource(
        {
          Tags: [
            { Key: "Environment", Value: "prod" },
            { Key: "db_password", Value: "hunter2" },
            { Key: "Owner", Value: "AKIAIOSFODNN7EXAMPLE" },
          ],
        },
        {
          Team: "platform",
          Api_Key: "xyz",
          WebhookUrl: "https://hooks.slack.com/services/T00/B00/XXXX",
          Notes: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
        },
      ),
    ]);

    const r = resources[0]!;
    expect(r.configuration.Tags).toEqual([{ Key: "Environment", Value: "prod" }]);
    expect(r.tags).toEqual({ Team: "platform" });
    expect(stats.strippedSecretTags).toBe(5);
  });

  it("strips log contents, object contents, secret values, and secret patterns in arbitrary strings", () => {
    const { resources, stats } = filterResources([
      makeResource({
        logEvents: [{ message: "sensitive request body" }],
        objectBody: "customer-pii-csv",
        SecretString: "{\"pw\":\"abc\"}",
        description: "uses key AKIAIOSFODNN7EXAMPLE for legacy sync",
        pemBlock: "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----",
        safeField: "us-east-1",
      }),
    ]);

    const cfg = resources[0]!.configuration;
    expect(cfg.logEvents).toBeUndefined();
    expect(cfg.objectBody).toBeUndefined();
    expect(cfg.SecretString).toBeUndefined();
    expect(cfg.description).toBe(REDACTED_MARKER);
    expect(cfg.pemBlock).toBe(REDACTED_MARKER);
    expect(cfg.safeField).toBe("us-east-1");
    expect(stats.strippedSensitiveFields).toBe(3);
    expect(stats.strippedSecretValues).toBe(2);
  });

  it("drops prototype pollution keys", () => {
    const malicious = JSON.parse('{"__proto__":{"polluted":true},"safe":"ok"}') as Record<
      string,
      unknown
    >;
    const { resources } = filterResources([makeResource(malicious)]);
    expect(Object.prototype.hasOwnProperty.call(resources[0]!.configuration, "__proto__")).toBe(
      false,
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(resources[0]!.configuration.safe).toBe("ok");
  });

  it("identifies secret-like tag keys and values accurately", () => {
    expect(isSecretLikeTagKey("github_token")).toBe(true);
    expect(isSecretLikeTagKey("Environment")).toBe(false);
    expect(isSecretLikeValue("ghp_1234567890abcdefghijklmnop")).toBe(true);
    expect(isSecretLikeValue("postgres://admin:s3cr3t@db.example.com/prod")).toBe(true);
    expect(isSecretLikeValue("stakwork-prod")).toBe(false);
  });
});
