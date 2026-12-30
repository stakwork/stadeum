import { afterEach, describe, expect, it } from "vitest";

import { hasGrantsToken, hasOpsToken, hasProvidersToken } from "./deployment-key";
import { env } from "./env";

const KEYS = ["SHARED_API_TOKEN", "STRUT_API_KEY", "BIFROST_PROVISIONING_TOKEN", "STADEUM_OPS_TOKEN", "STRUT_MOTHERSHIP_GRANTS_TOKEN", "STRUT_MOTHERSHIP_PROVIDERS_TOKEN"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
const set = (values: Partial<Record<(typeof KEYS)[number], string>>) => {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, values);
};
const bearer = (t: string) => `Bearer ${t}`;

describe("the box's keys", () => {
  it("one per door: ops's opens /api/ops/* alone, the grants key /api/mothership/keys alone, the providers key /api/mothership/providers alone, strut's and bifrost's none", () => {
    set({ STRUT_API_KEY: "strut-k", BIFROST_PROVISIONING_TOKEN: "bifrost-k", STADEUM_OPS_TOKEN: "ops-k", STRUT_MOTHERSHIP_GRANTS_TOKEN: "grants-k", STRUT_MOTHERSHIP_PROVIDERS_TOKEN: "providers-k" });
    expect(hasOpsToken(bearer("ops-k"))).toBe(true);
    expect(hasGrantsToken(bearer("grants-k"))).toBe(true);
    expect(hasProvidersToken(bearer("providers-k"))).toBe(true);
    for (const other of ["strut-k", "bifrost-k", "grants-k", "providers-k"]) expect(hasOpsToken(bearer(other)), other).toBe(false);
    for (const other of ["strut-k", "bifrost-k", "ops-k", "providers-k"]) expect(hasGrantsToken(bearer(other)), other).toBe(false);
    for (const other of ["strut-k", "bifrost-k", "ops-k", "grants-k"]) expect(hasProvidersToken(bearer(other)), other).toBe(false);
    for (const h of ["ops-k", "Bearer ops-k2", "Bearer ops-", "bearer ops-k", "Bearer ", "", null]) expect(hasOpsToken(h), String(h)).toBe(false);
  });

  it("a box from before them: SHARED_API_TOKEN is every one, until init-env.sh gives the box its own", () => {
    set({ SHARED_API_TOKEN: "old" });
    expect([env.strutApiKey(), env.bifrostProvisioningToken(), env.opsToken(), env.grantsToken()]).toEqual(["old", "old", "old", "old"]);
    expect(hasOpsToken(bearer("old"))).toBe(true);
    expect(hasGrantsToken(bearer("old"))).toBe(true);
    set({ SHARED_API_TOKEN: "old", STRUT_API_KEY: "old", STADEUM_OPS_TOKEN: "ops-k", BIFROST_PROVISIONING_TOKEN: "bifrost-k", STRUT_MOTHERSHIP_GRANTS_TOKEN: "grants-k" });
    expect(hasOpsToken(bearer("old"))).toBe(false);
    expect(hasGrantsToken(bearer("old"))).toBe(false);
  });

  it("with no grants key, strut's own admin key asks for a grant (a strut from before it); with no key at all, nothing opens", () => {
    set({ STRUT_API_KEY: "strut-k", STADEUM_OPS_TOKEN: "ops-k" });
    expect(hasGrantsToken(bearer("strut-k"))).toBe(true);
    expect(hasOpsToken(bearer("strut-k"))).toBe(false);
    set({});
    expect(hasOpsToken(bearer("x"))).toBe(false);
    expect(hasGrantsToken(bearer("x"))).toBe(false);
  });

  it("the providers key falls back to none: without it, SHARED_API_TOKEN and strut's key open nothing", () => {
    set({ SHARED_API_TOKEN: "old", STRUT_API_KEY: "strut-k" });
    expect(env.providersToken()).toBeUndefined();
    for (const t of ["old", "strut-k", ""]) expect(hasProvidersToken(bearer(t)), t).toBe(false);
  });
});
