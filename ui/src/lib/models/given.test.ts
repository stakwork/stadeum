import { afterEach, describe, expect, it, vi } from "vitest";

import { givenProviders } from "./given";

afterEach(() => vi.restoreAllMocks());

const read = (v: unknown) => givenProviders(JSON.stringify(v));

describe("providers given at install", () => {
  it("none when the setting is blank", () => {
    expect(givenProviders(undefined)).toEqual([]);
    expect(givenProviders("  ")).toEqual([]);
  });

  it("reads each entry: the provider, its key, and an address without a trailing slash", () => {
    expect(
      read([
        { provider: "anthropic", key: " sk-bf-1 ", url: "https://models.example.com/anthropic/" },
        { provider: "openrouter", key: "sk-or-2" },
        { provider: "numes", key: "sk-nm-3" },
        { provider: "maple", key: "sk-mp-4", url: "http://maple:8080" },
      ]),
    ).toEqual([
      { id: "anthropic", key: "sk-bf-1", url: "https://models.example.com/anthropic" },
      { id: "openrouter", key: "sk-or-2" },
      { id: "numes", key: "sk-nm-3" },
      { id: "maple", key: "sk-mp-4", url: "http://maple:8080" },
    ]);
  });

  it("leaves out what it cannot use, with a line in the log, and keeps the rest", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(
      read([
        { provider: "google", key: "k" },
        { provider: "together", key: "k" },
        { provider: "openai" },
        { provider: "openai", key: "has space" },
        { provider: "xai", key: "k", url: "ftp://x" },
        { provider: "gemini", key: "k" },
        { provider: "gemini", key: "k2" },
      ]),
    ).toEqual([{ id: "gemini", key: "k" }]);
    expect(warn).toHaveBeenCalledTimes(6);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringContaining('entry 1 left out: "google" is not one of anthropic, openai, gemini, xai, openrouter, maple, numes'),
      expect.stringContaining('entry 2 left out: "together" is not one of'),
      expect.stringContaining("entry 3 left out: it has no key"),
      expect.stringContaining("entry 4 left out: it has no key"),
      expect.stringContaining("entry 5 left out: its url is not http(s)"),
      expect.stringContaining("entry 7 left out: gemini is given twice"),
    ]);
  });

  it("reads every box's list after the box's own, which wins a provider both give", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(
      givenProviders(
        JSON.stringify([{ provider: "anthropic", key: "sk-own" }]),
        JSON.stringify([
          { provider: "numes", key: "nm-shared" },
          { provider: "anthropic", key: "sk-shared" },
        ]),
      ),
    ).toEqual([
      { id: "anthropic", key: "sk-own" },
      { id: "numes", key: "nm-shared" },
    ]);
    expect(givenProviders(undefined, JSON.stringify([{ provider: "numes", key: "nm-shared" }]))).toEqual([{ id: "numes", key: "nm-shared" }]);
    expect(givenProviders(JSON.stringify([{ provider: "numes", key: "nm-own" }]), "{not json")).toEqual([{ id: "numes", key: "nm-own" }]);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringContaining("STADEUM_SHARED_MODEL_PROVIDERS entry 2 left out: anthropic is given twice"),
      expect.stringContaining("STADEUM_SHARED_MODEL_PROVIDERS is not JSON"),
    ]);
  });

  it("none, with a line in the log, when the setting is not a JSON list", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(givenProviders("{not json")).toEqual([]);
    expect(givenProviders('{"provider":"anthropic","key":"k"}')).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("reads Anthropic's federation in place of a key, and leaves out what can't be used", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fed = {
      organization_id: " 0d6f2c3a-1b2c-4d5e-8f90-123456789abc ",
      federation_rule_id: "fdrl_abc",
      service_account_id: "svac_def",
      workspace_id: "wrkspc_ghi",
    };
    expect(
      read([
        { provider: "anthropic", federation: fed },
        { provider: "openai", federation: fed },
        { provider: "numes", federation: fed },
        { provider: "anthropic", key: "sk-1", federation: fed },
        { provider: "anthropic", federation: { ...fed, federation_rule_id: "abc" } },
        { provider: "anthropic", federation: fed, url: "https://models.example.com/anthropic" },
      ]),
    ).toEqual([
      {
        id: "anthropic",
        federation: {
          organizationId: "0d6f2c3a-1b2c-4d5e-8f90-123456789abc",
          ruleId: "fdrl_abc",
          serviceAccountId: "svac_def",
          workspaceId: "wrkspc_ghi",
        },
      },
    ]);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringContaining("entry 2 left out: only anthropic can be given federation"),
      expect.stringContaining("entry 3 left out: only anthropic can be given federation"),
      expect.stringContaining("entry 4 left out: it has both a key and federation"),
      expect.stringContaining("entry 5 left out: The federation rule’s ID starts fdrl_"),
      expect.stringContaining("entry 6 left out: federation takes no url"),
    ]);
  });
});
