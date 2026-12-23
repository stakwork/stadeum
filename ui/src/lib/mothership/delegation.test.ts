import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { db } from "@/lib/db";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";
import { checkDelegationShape } from "@/test/strut-shape";
import { ensureDelegation, isPastHalfLife } from "./delegation";
import { renewAllDelegations } from "./renew";
import { ensureOrgTrust } from "./trust";

let fake: FakeStack;

/** An address nothing listens on: a port the system just handed out, then closed. */
async function closedPortUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return `http://127.0.0.1:${port}`;
}

beforeAll(async () => {
  fake = await startFakeStack();
  Object.assign(process.env, {
    SHARED_API_TOKEN: fake.token,
    BIFROST_URL: fake.bifrostUrl,
    BIFROST_ADMIN_PASS: "",
    STRUT_URL: fake.strutUrl,
    STADEUM_ORG_SLUG: "acme",
    AUTH_URL: "http://localhost:3000",
  });
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  await db.org.deleteMany();
});
afterAll(async () => {
  await fake.close();
  await db.$disconnect();
});

describe("ensureOrgTrust", () => {
  it("registers the org key, sets the realm, seeds agents, then caches", async () => {
    const first = await ensureOrgTrust();
    expect(first.status).toBe("upserted");
    expect(first.orgId).toBe("stadeum_acme");
    expect(fake.state.trust.get("stadeum_acme")?.pubkey).toBe(first.pubkey);
    expect(fake.state.realmId).toBe("acme");
    expect(fake.state.agents).toHaveLength(2);

    expect((await ensureOrgTrust()).status).toBe("cached");
    expect((await ensureOrgTrust({ force: true })).status).toBe("already-registered");
  });

  it("stores the org private key encrypted", async () => {
    const org = await db.org.findUniqueOrThrow({ where: { id: "org" } });
    expect(org.orgPrivkeyEnc).toMatch(/^v1:/);
    // Admin creds came from /_plugin/admin-credentials and are encrypted too.
    expect(org.bifrostAdminPassEnc ?? "").not.toContain(fake.adminPass);
  });
});

describe("ensureDelegation", () => {
  it("first person: customer, VK, mint, push; the fake strut verifies it against the trust registry", async () => {
    const { user } = await admit("ada@acme.test", "Ada");
    expect(user?.role).toBe("admin");
    const r = await ensureDelegation(user!);
    expect(r.status).toBe("pushed");
    expect(r.actor).toBe(user!.actor);

    const held = fake.state.delegations.get(user!.actor);
    expect(held?.baseUrl).toBe(fake.bifrostUrl);
    expect(held?.apiKey).toMatch(/^sk-bf-/);
    expect(fake.state.customers.map((c) => c.name)).toEqual([user!.actor]);

    const row = await db.mothershipUser.findUniqueOrThrow({ where: { userId: user!.id } });
    expect(row.delegationStatus).toBe("pushed");
    expect(row.vkValueEnc).not.toContain(held!.apiKey);
    expect(row.userPrivkeyEnc).toMatch(/^v1:/);
  });

  it("second call is fresh: no new mint", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { email: "ada@acme.test" } });
    const before = fake.state.delegations.get(user.actor)!.delegationId;
    const r = await ensureDelegation(user);
    expect(r.status).toBe("fresh");
    expect(fake.state.delegations.get(user.actor)!.delegationId).toBe(before);
  });

  it("re-mints a copy strut holds from before macaroon v2, even when fresh", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { email: "ada@acme.test" } });
    for (const v of [1, undefined]) {
      const held = fake.state.delegations.get(user.actor)!;
      // A strut from before v2 reports no `v`; one that knows v2 reports 1 for an old copy.
      fake.state.delegations.set(user.actor, { ...held, v });
      const r = await ensureDelegation(user);
      expect(r.status).toBe("pushed");
      expect(r.delegationId).not.toBe(held.delegationId);
      expect(fake.state.delegations.get(user.actor)!.v).toBe(2);
    }
    expect((await ensureDelegation(user)).status).toBe("fresh");
  });

  it("renews past half-life", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { email: "ada@acme.test" } });
    const later = new Date(Date.now() + 31 * 24 * 3600 * 1000);
    const r = await ensureDelegation(user, { now: later });
    expect(r.status).toBe("pushed");
  });

  it("never throws: a strut that doesn't answer (5xx, refused) leaves the last result", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { email: "ada@acme.test" } });
    const before = await db.mothershipUser.findUniqueOrThrow({ where: { userId: user.id } });
    expect(before.delegationStatus).toBe("pushed");

    fake.state.down.strut = true;
    try {
      const r = await ensureDelegation(user, { force: true });
      expect(r.status).toBe("unreachable");
      expect(r.error).toContain("503");
    } finally {
      fake.state.down.strut = false;
    }

    const saved = process.env.STRUT_URL;
    process.env.STRUT_URL = await closedPortUrl();
    try {
      const r = await ensureDelegation(user);
      expect(r.status).toBe("unreachable");
      expect(r.error).toContain("connection refused");
    } finally {
      process.env.STRUT_URL = saved;
    }

    expect(await db.mothershipUser.findUniqueOrThrow({ where: { userId: user.id } })).toEqual(before);
  });

  it("a new person strut doesn't answer for gets no row: still setting up", async () => {
    const user = await db.user.create({ data: { email: "bea@acme.test", actor: "bea-test" } });
    const saved = process.env.STRUT_URL;
    process.env.STRUT_URL = await closedPortUrl();
    try {
      expect((await ensureDelegation(user)).status).toBe("unreachable");
    } finally {
      process.env.STRUT_URL = saved;
    }
    const row = await db.mothershipUser.findUnique({ where: { userId: user.id } });
    expect(row?.delegationStatus ?? null).toBeNull();
  });

  it("a delegation strut refuses is recorded as failed", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { email: "ada@acme.test" } });
    const trusted = fake.state.trust.get("stadeum_acme")!;
    fake.state.trust.delete("stadeum_acme");
    try {
      const r = await ensureDelegation(user, { force: true });
      expect(r.status).toBe("failed");
      const row = await db.mothershipUser.findUniqueOrThrow({ where: { userId: user.id } });
      expect(row.delegationStatus).toBe("failed");
      expect(row.delegationError).toContain("400");
    } finally {
      fake.state.trust.set("stadeum_acme", trusted);
    }
    expect((await ensureDelegation(user, { force: true })).status).toBe("pushed");
  });

  it("not-configured when there is no shared token", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { email: "ada@acme.test" } });
    const saved = process.env.SHARED_API_TOKEN;
    process.env.SHARED_API_TOKEN = "";
    try {
      expect((await ensureDelegation(user)).status).toBe("not-configured");
    } finally {
      process.env.SHARED_API_TOKEN = saved;
    }
  });
});

describe("ensureDelegation, the format", () => {
  const DAY = 86_400_000;
  type User = { id: string; actor: string };
  let user: User;
  let n = 0;
  const newPerson = () => db.user.create({ data: { email: `format-${++n}@acme.test`, actor: `format-${n}` } });
  const held = (u: User = user) => fake.state.delegations.get(u.actor)!;
  const both = () => (fake.state.tokens = ["v2", "baklava"]);
  const mint = (format: string) => (process.env.MOTHERSHIP_MINT = format);
  /** When one minted now is past half its life. */
  const halfway = () => new Date(Date.now() + 31 * DAY);
  let warn: ReturnType<typeof vi.spyOn>;
  const warned = () => warn.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");

  /** Every call for which `match` holds gets no answer, or `status`. */
  function refuse(match: (method: string, path: string) => boolean, status?: number) {
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (!match(init?.method ?? "GET", new URL(String(url)).pathname)) return real(url, init);
      if (status) return Response.json({ error: "no" }, { status });
      throw new TypeError("fetch failed");
    });
  }
  const silent = (path: string) => refuse((_, p) => p.endsWith(path));
  /** The calls `fn` makes. */
  async function calls(fn: () => Promise<unknown>) {
    const before = fake.state.requests.length;
    await fn();
    return fake.state.requests.slice(before);
  }

  beforeEach(async () => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    user = await newPerson();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.MOTHERSHIP_MINT;
    delete process.env.STRUT_DELEGATION_MAX_COST_USD;
    process.env.STADEUM_ORG_SLUG = "acme";
    fake.state.tokens = ["v2"];
    fake.state.strutTakes = ["v1", "v2", "baklava"];
  });

  it("is v2 unless set, and a fresh v2 one asks nobody what they take", async () => {
    both();
    for (const set of [undefined, "", " ", "v2", " V2 "]) {
      const who = await newPerson();
      if (set !== undefined) mint(set);
      const minting = await calls(() => ensureDelegation(who));
      expect(held(who)).toMatchObject({ v: 2, macaroon: expect.stringMatching(/^eyJ/) });
      expect(minting).toContain(`PUT /strut/llm/delegations/${who.actor}`);
      expect(await calls(() => ensureDelegation(who))).toEqual(["GET /strut/llm/delegations"]);
    }
    expect(warned()).toBe("");
  });

  it("is v2 for a setting it can't read, which it says once", async () => {
    both();
    mint("macaroon");
    await ensureDelegation(user);
    await ensureDelegation(user, { force: true });
    expect(held().v).toBe(2);
    expect(warned().match(/MOTHERSHIP_MINT is "macaroon"/g)).toHaveLength(1);
  });

  it("is Baklava when set and both take it, with stadeum's own ceiling", async () => {
    both();
    mint("baklava");
    process.env.STRUT_DELEGATION_MAX_COST_USD = "250";
    expect((await ensureDelegation(user)).status).toBe("pushed");
    expect(held()).toMatchObject({ v: 3, macaroon: expect.stringMatching(/^bklv1_/) });
    expect(checkDelegationShape(held().macaroon).ceilingUsd).toBe(250);
    // A gateway that takes nothing else will do too.
    fake.state.tokens = ["baklava"];
    expect((await ensureDelegation(user, { force: true })).status).toBe("pushed");
    const before = held();
    expect(before.v).toBe(3);
    // Asked each time: a gateway or strut set back to v2 must not go unnoticed.
    const asked = await calls(async () => expect((await ensureDelegation(user)).status).toBe("fresh"));
    expect(asked.sort()).toEqual(["GET /bifrost/_plugin/trust/status", "GET /strut/llm/delegations", "GET /strut/llm/mothership"]);
    expect(held()).toBe(before);
    expect(warned()).toBe("");
  });

  const cannot: Array<[string, () => void, RegExp]> = [
    ["a gateway from before Baklava", () => (fake.state.tokens = null), /the gateway takes only v2/],
    ["a gateway set to v2", () => (fake.state.tokens = ["v2"]), /the gateway takes only v2/],
    ["a strut from before Baklava", () => (fake.state.strutTakes = null), /strut takes only v1 and v2/],
    ["an org name Baklava does not take", () => (process.env.STADEUM_ORG_SLUG = "Acme"), /stadeum_Acme/],
  ];
  it.each(cannot)("%s: a new one and a renewed one are v2, and say why; a live v2 one is left alone", async (_, arrange, why) => {
    both();
    mint("baklava");
    await ensureDelegation(user);
    expect(held().v).toBe(3);
    arrange();
    const joiner = await newPerson();
    for (const [who, now] of [[joiner, new Date()], [user, halfway()]] as const) {
      expect((await ensureDelegation(who, { now })).status).toBe("pushed");
      expect(held(who).v).toBe(2);
      expect(warned()).toContain(`delegation for ${who.actor} minted as v2, not baklava`);
    }
    expect(warned()).toMatch(why);

    const before = held();
    expect(await ensureDelegation(user)).toMatchObject({ status: "fresh", delegationId: before.delegationId });
    expect(held()).toBe(before);
  });

  const noAnswer: Array<[string, () => void, string]> = [
    ["a gateway that doesn't answer", () => silent("/_plugin/trust/status"), "failed"],
    ["a gateway that fails", () => refuse((_, p) => p.endsWith("/_plugin/trust/status"), 500), "failed"],
    ["a strut that lists but doesn't say what it takes", () => silent("/llm/mothership"), "unreachable"],
    ["a strut that lists but fails to say what it takes", () => refuse((_, p) => p.endsWith("/llm/mothership"), 500), "unreachable"],
  ];
  it.each(noAnswer)("%s: nothing is minted, what strut holds stays, and the next pass renews it", async (_, arrange, status) => {
    await ensureDelegation(user);
    const live = held();
    both();
    mint("baklava");
    const [away, joiner] = [await newPerson(), await newPerson()];
    await ensureDelegation(away);
    const before = held(away);
    expect(before.v).toBe(3);

    arrange();
    const made = await calls(async () => {
      expect((await ensureDelegation(away, { now: halfway() })).status).toBe(status);
      expect((await ensureDelegation(away, { force: true })).status).toBe(status);
      expect((await ensureDelegation(joiner)).status).toBe(status);
      // A live one in the other format is no failure: it works.
      expect((await ensureDelegation(user)).status).toBe("fresh");
    });
    expect(made.filter((c) => !c.startsWith("GET "))).toEqual([]);
    expect([held(away), held(joiner), held()]).toEqual([before, undefined, live]);
    expect(warned()).not.toContain("minted as v2");

    vi.mocked(globalThis.fetch).mockRestore();
    expect((await ensureDelegation(away, { now: halfway() })).status).toBe("pushed");
    expect(held(away).v).toBe(3);
    expect(held(away).delegationId).not.toBe(before.delegationId);
  });

  it("is v2 for a person whose actor the gateway takes in no Baklava token, and Baklava for the rest", async () => {
    both();
    mint("baklava");
    for (const actor of ["ada lovelace", "ada/lovelace", "adä", "a".repeat(257)]) {
      const odd = await db.user.create({ data: { email: `format-${++n}@acme.test`, actor } });
      expect((await ensureDelegation(odd)).status).toBe("pushed");
      expect(held(odd).v).toBe(2);
      expect(warned()).toContain(`minted as v2, not baklava: the gateway takes no Baklava token for the actor "${actor}"`);
      const before = held(odd);
      expect((await ensureDelegation(odd)).status).toBe("fresh");
      expect(held(odd)).toBe(before);
    }
    await ensureDelegation(user);
    expect(held().v).toBe(3);
  });

  const refusesBaklava: Array<[string, () => void, RegExp]> = [
    ["a gateway set back to v2", () => (fake.state.tokens = ["v2"]), /the gateway takes only v2/],
    ["a gateway from before Baklava", () => (fake.state.tokens = null), /the gateway takes only v2/],
    ["a strut that takes it no more", () => (fake.state.strutTakes = ["v1", "v2"]), /strut takes only v1 and v2/],
  ];
  it.each(refusesBaklava)("%s, with Baklava still set: upkeep mints each live one again as v2, the same delegation", async (_, arrange, why) => {
    both();
    mint("baklava");
    const people = [user, await newPerson()];
    for (const p of people) await ensureDelegation(p);
    const before = people.map((p) => held(p));
    arrange();
    await renewAllDelegations();
    for (const [i, p] of people.entries()) {
      expect(before[i]!.v).toBe(3);
      expect(held(p)).toMatchObject({ v: 2, delegationId: before[i]!.delegationId, layers: before[i]!.layers });
      expect(warned()).toContain(`delegation for ${p.actor} minted as v2, not baklava`);
    }
    expect(warned()).toMatch(why);
    const after = held();
    expect((await ensureDelegation(user)).status).toBe("fresh");
    expect(held()).toBe(after);
    // And back again once it is taken.
    both();
    fake.state.strutTakes = ["v1", "v2", "baklava"];
    await ensureDelegation(user);
    expect(held()).toMatchObject({ v: 3, delegationId: before[0]!.delegationId, layers: before[0]!.layers });
  });

  it("a live Baklava one that can be neither, by what the gateway and strut take, is left and said to fail", async () => {
    both();
    mint("baklava");
    await ensureDelegation(user);
    const before = held();
    fake.state.tokens = ["baklava"];
    fake.state.strutTakes = null;
    expect(await ensureDelegation(user)).toMatchObject({ status: "failed", error: expect.stringMatching(/strut takes only v1 and v2.*the gateway takes only baklava/) });
    expect(held()).toBe(before);
  });

  const unanswered: Array<[string, () => void]> = [
    ["a gateway that doesn't answer", () => silent("/_plugin/trust/status")],
    ["a strut that doesn't say what it takes", () => silent("/llm/mothership")],
  ];
  it.each(unanswered)("%s: a live Baklava one is left alone, with Baklava set", async (_, arrange) => {
    both();
    mint("baklava");
    await ensureDelegation(user);
    const before = held();
    arrange();
    expect((await ensureDelegation(user)).status).toBe("fresh");
    expect(held()).toBe(before);
    expect(warned()).toBe("");
  });

  const refusesV2: Array<[string, () => void, RegExp]> = [
    ["a gateway set to Baklava only", () => (fake.state.tokens = ["baklava"]), /the gateway takes only baklava/],
    ["a strut that takes no v2", () => (fake.state.strutTakes = ["baklava"]), /strut takes only baklava/],
    // The gateway's no is enough.
    ["the same gateway, and a strut that doesn't answer", () => ((fake.state.tokens = ["baklava"]), silent("/llm/mothership")), /the gateway takes only baklava/],
  ];
  it.each(refusesV2)("%s, with v2 set, or nothing, or a mistake: no v2 is minted, what strut holds stays, and it says why", async (_, arrange, why) => {
    both();
    const [old, joiner] = [await newPerson(), await newPerson()];
    await ensureDelegation(old);
    mint("baklava");
    await ensureDelegation(user);
    const before = [held(), held(old)];
    expect(before.map((d) => d.v)).toEqual([3, 2]);
    arrange();
    for (const set of ["v2", "", "baclava"]) {
      mint(set);
      const made = await calls(async () => {
        for (const [who, opts] of [[user, { now: halfway() }], [user, { force: true }], [old, { now: halfway() }], [joiner, {}]] as const) {
          expect(await ensureDelegation(who, opts)).toMatchObject({ status: "failed", error: expect.stringMatching(why) });
          expect(await db.mothershipUser.findUnique({ where: { userId: who.id } })).toMatchObject({ delegationStatus: "failed", delegationError: expect.stringMatching(why) });
        }
        // One with over half its life left still works: no failure.
        expect((await ensureDelegation(user)).status).toBe("fresh");
      });
      expect(made.filter((c) => !c.startsWith("GET "))).toEqual([]);
      expect([held(), held(old), held(joiner)]).toEqual([...before, undefined]);
    }
  });

  it.each(unanswered)("%s, with v2 set: a v2 one, a v1 and a new one are minted as before, and no Baklava one becomes v2", async (_, arrange) => {
    both();
    const [old, older, joiner] = [await newPerson(), await newPerson(), await newPerson()];
    await ensureDelegation(old);
    await ensureDelegation(older);
    fake.state.delegations.set(older.actor, { ...held(older), v: undefined });
    mint("baklava");
    await ensureDelegation(user);
    const [baklava, v2] = [held(), held(old)];
    mint("v2");
    arrange();
    for (const [who, opts] of [[old, { now: halfway() }], [older, {}], [joiner, {}]] as const) {
      expect((await ensureDelegation(who, opts)).status).toBe("pushed");
      expect(held(who).v).toBe(2);
    }
    expect(held(old).delegationId).not.toBe(v2.delegationId);
    for (const opts of [{ now: halfway() }, { force: true }]) expect((await ensureDelegation(user, opts)).status).not.toBe("pushed");
    expect(held()).toBe(baklava);
  });

  it.each(unanswered)("%s, and an org name Baklava does not take: a new one is v2, and no Baklava one becomes v2", async (_, arrange) => {
    both();
    mint("baklava");
    await ensureDelegation(user);
    const before = held();
    process.env.STADEUM_ORG_SLUG = "Acme";
    arrange();
    const joiner = await newPerson();
    expect((await ensureDelegation(joiner)).status).toBe("pushed");
    expect(held(joiner).v).toBe(2);
    expect((await ensureDelegation(user, { now: halfway() })).status).not.toBe("pushed");
    expect(held()).toBe(before);
  });

  const cannotGoBack: Array<[string, () => void]> = [
    ["a gateway set to Baklava only", () => (fake.state.tokens = ["baklava"])],
    ["a gateway that doesn't answer", () => silent("/_plugin/trust/status")],
    ["a strut that doesn't answer", () => silent("/llm/mothership")],
  ];
  it.each(cannotGoBack)("going back to v2, %s: a live Baklava one is left alone", async (_, arrange) => {
    both();
    mint("baklava");
    await ensureDelegation(user);
    const before = held();
    mint("v2");
    arrange();
    expect((await ensureDelegation(user)).status).toBe("fresh");
    expect(held()).toBe(before);
    expect(before.v).toBe(3);
  });

  it("moves a live one as the same delegation, there and back, and neither longer nor again", async () => {
    await ensureDelegation(user);
    const first = held();
    const whole = first.layers!.map((l) => ({ ...l, iat: l.iat.replace(/\.\d+Z$/, ".000Z"), exp: l.exp.replace(/\.\d+Z$/, ".000Z") }));

    both();
    let puts = 0;
    for (const [i, format] of ["baklava", "v2", "baklava", "v2"].entries()) {
      mint(format);
      // The ceiling is stadeum's setting now, whatever the one before had.
      process.env.STRUT_DELEGATION_MAX_COST_USD = String(100 + i);
      const made = await calls(() => ensureDelegation(user));
      puts += made.filter((c) => c.startsWith("PUT /strut/llm/delegations/")).length;
      expect(held().v).toBe(format === "v2" ? 2 : 3);
      expect(held().layers).toEqual(whole);
      expect(held().delegationId).toBe(first.delegationId);
      expect(checkDelegationShape(held().macaroon)).toMatchObject({ layers: whole, ceilingUsd: 100 + i, userId: user.actor });
      expect(Date.parse(held().exp)).toBeLessThanOrEqual(Date.parse(first.exp));
      expect((await ensureDelegation(user)).status).toBe("fresh");
    }
    expect(puts).toBe(4);
  });

  it("takes each layer's own times, and an old start", async () => {
    await ensureDelegation(user);
    const ago = (days: number) => `${new Date(Date.now() - days * DAY).toISOString().slice(0, 19)}Z`;
    const [org, person] = held().layers!;
    const layers = [{ ...org!, iat: ago(20), exp: ago(-40) }, { ...person!, iat: ago(10), exp: ago(-35) }];
    fake.state.delegations.set(user.actor, { ...held(), exp: ago(-35), layers });
    both();
    mint("baklava");
    await ensureDelegation(user);
    expect(held().layers).toEqual(layers.map((l) => ({ ...l, iat: l.iat.replace("Z", ".000Z"), exp: l.exp.replace("Z", ".000Z") })));
  });

  const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
  type Layer = { runId: string; nonce: string; iat: string; exp: string };
  const bad: Array<[string, (org: Layer, person: Layer) => unknown]> = [
    ["none", () => undefined],
    ["null", () => null],
    ["a text", () => "layers"],
    ["one layer", (org) => [org]],
    ["three layers", (org, person) => [org, person, person]],
    ["the two the other way round", (org, person) => [person, org]],
    ["a null for a layer", (org) => [org, null]],
    ["an org's run id without ua_", (org, person) => [{ ...org, runId: org.runId.slice(3) }, person]],
    ["an org's run id that is no uuid", (org, person) => [{ ...org, runId: "ua_1" }, person]],
    ["an org's run id with a colon", (org, person) => [{ ...org, runId: `${org.runId}:x` }, person]],
    ["a run id with a line end", (org, person) => [{ ...org, runId: `${org.runId}\n` }, person]],
    ["a run id that is not the delegation id", (org, person) => [org, { ...person, runId: crypto.randomUUID() }]],
    ["a run id in capitals", (org, person) => [{ ...org, runId: `ua_${org.runId.slice(3).toUpperCase()}` }, person]],
    ["a run id that is a number", (org, person) => [{ ...org, runId: 1 }, person]],
    ["a short nonce", (org, person) => [{ ...org, nonce: org.nonce.slice(2) }, person]],
    ["a nonce that is not hex", (org, person) => [org, { ...person, nonce: "z".repeat(32) }]],
    ["no nonce", (org, person) => [org, { ...person, nonce: undefined }]],
    ["a start to come", (org, person) => [org, { ...person, iat: iso(60_000) }]],
    ["an end that has passed", (org, person) => [{ ...org, exp: iso(-1000) }, person]],
    ["an end over 60 days away", (org, person) => [org, { ...person, exp: iso(60 * DAY + 5000) }]],
    ["a person's that starts before the org's", (org, person) => [org, { ...person, iat: iso(-DAY) }]],
    ["a person's that ends after the org's", (org, person) => [{ ...org, exp: iso(50 * DAY) }, person]],
    ["one nonce for both", (org, person) => [org, { ...person, nonce: org.nonce }]],
    ["a time that is no ISO time", (org, person) => [org, { ...person, exp: "2027" }]],
    ["a time with a zone nobody has", (org, person) => [org, { ...person, exp: "2027-01-20T00:00:00+99:99" }]],
    ["a time that is a number", (org, person) => [org, { ...person, iat: 0 }]],
  ];
  it.each(bad)("layers that are %s: a new delegation, with new ids", async (_, layers) => {
    await ensureDelegation(user);
    const before = held();
    const [org, person] = before.layers!;
    fake.state.delegations.set(user.actor, { ...before, layers: layers(org!, person!) as never });
    both();
    mint("baklava");
    expect((await ensureDelegation(user)).status).toBe("pushed");
    const after = held();
    expect(after.v).toBe(3);
    const ids = (l: Layer[]) => l.flatMap((one) => [one.runId, one.nonce]);
    expect(ids(after.layers!).filter((id) => ids([org!, person!]).includes(id))).toEqual([]);
    // Sixty days of its own, from now.
    expect(Date.parse(after.exp) - Date.now()).toBeGreaterThan(60 * DAY - 10_000);
  });

  it("past half its life, forced, or a v1: a new delegation, with new ids", async () => {
    both();
    await ensureDelegation(user);
    mint("baklava");
    const renewed = async (again: () => Promise<unknown>) => {
      const before = held();
      await again();
      expect(held().v).toBe(3);
      expect(held().delegationId).not.toBe(before.delegationId);
      expect(held().layers![0]!.runId).not.toBe(before.layers![0]!.runId);
    };
    // From v2, then as Baklava already.
    for (let i = 0; i < 2; i++) await renewed(() => ensureDelegation(user, { now: new Date(Date.now() + 31 * DAY) }));
    for (let i = 0; i < 2; i++) await renewed(() => ensureDelegation(user, { force: true }));
    for (const v of [1, undefined]) {
      fake.state.delegations.set(user.actor, { ...held(), v });
      await renewed(() => ensureDelegation(user));
    }
    // And with v2 wanted, a Baklava one past half its life is renewed as v2.
    mint("v2");
    const before = held().delegationId;
    await ensureDelegation(user, { now: new Date(Date.now() + 31 * DAY) });
    expect(held()).toMatchObject({ v: 2 });
    expect(held().delegationId).not.toBe(before);
  });

  it("upkeep moves everybody, and one person's failure stops nobody else", async () => {
    const people = [user, await newPerson(), await newPerson()];
    for (const p of people) await ensureDelegation(p);
    const before = new Map(people.map((p) => [p.actor, held(p).delegationId]));
    both();
    mint("baklava");
    const [, failing] = people;
    refuse((m, p) => m === "PUT" && p.endsWith(`/llm/delegations/${failing!.actor}`), 400);
    const first = await renewAllDelegations();
    expect(people.map((p) => first[p.actor])).toEqual(["pushed", "failed", "pushed"]);
    expect(people.map((p) => held(p).v)).toEqual([3, 2, 3]);
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const second = await renewAllDelegations();
    expect(people.map((p) => second[p.actor])).toEqual(["fresh", "pushed", "fresh"]);
    for (const p of people) expect(held(p)).toMatchObject({ v: 3, delegationId: before.get(p.actor) });
    expect(new Set(Object.values(await renewAllDelegations()))).toEqual(new Set(["fresh"]));
  }, 30_000); // Three passes over everybody the tests above left: about 4 s.
});

describe("isPastHalfLife", () => {
  it("is true at 30 days left, false at 31, true for garbage", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const days = (n: number) => new Date(now.getTime() + n * 86400_000).toISOString();
    expect(isPastHalfLife(days(30), now)).toBe(true);
    expect(isPastHalfLife(days(31), now)).toBe(false);
    expect(isPastHalfLife("nope", now)).toBe(true);
  });
});
