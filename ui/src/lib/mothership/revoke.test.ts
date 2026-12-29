import type { User } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { db } from "@/lib/db";
import { removeUser } from "@/lib/members";
import { linkAccount, pushActorSecret } from "@/lib/strut/client";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";
import { STRUT_DELEGATION_TTL_SECONDS } from "./constants";
import { ensureDelegation } from "./delegation";
import { endAccess, nextSecond, settleRevocations } from "./revoke";

let fake: FakeStack;
let ada: User;
let ben: User;
const saved = { ...process.env };

beforeAll(async () => {
  fake = await startFakeStack();
});
afterAll(async () => {
  process.env = saved;
  await fake.close();
  await db.$disconnect();
});
beforeEach(async () => {
  Object.assign(process.env, {
    SHARED_API_TOKEN: fake.token,
    BIFROST_URL: fake.bifrostUrl,
    BIFROST_ADMIN_PASS: fake.adminPass,
    STRUT_URL: fake.strutUrl,
    STADEUM_ALLOWED_DOMAINS: "acme.test",
  });
  fake.state.cutoffs.clear();
  fake.state.accounts.clear();
  fake.state.secrets.clear();
  fake.state.secretRefresh.clear();
  fake.state.accountsMissing = false;
  fake.state.down.strut = false;
  // Its record of the gateway's trust is of another file's gateway.
  await db.org.deleteMany();
  await db.revocation.deleteMany();
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  ada = (await admit("ada@acme.test")).user!;
  ben = (await admit("ben@acme.test")).user!;
});
afterEach(() => vi.restoreAllMocks());

/** The person signs in: strut and the gateway get their delegation and key. */
const signedIn = async (person: User) => expect(await ensureDelegation(person)).toMatchObject({ status: "pushed" });
const keysOf = (person: User) => fake.state.vks.filter((v) => v.name === person.actor);
const issuedAt = (person: User) => Date.parse(fake.state.delegations.get(person.actor)!.exp) - STRUT_DELEGATION_TTL_SECONDS * 1000;
/** The gateway's own test (mothership internal/auth/revocation.go): refused when issued strictly before the cutoff. */
const refused = (person: User, issued: number) => issued < Date.parse(fake.state.cutoffs.get(person.actor) ?? "");

/** A route that ends in `path` answers `status`; every other one as it does. */
function answering(path: string, status: number, method?: string) {
  const real = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input).endsWith(path) && (!method || init?.method === method) ? new Response(JSON.stringify({ error: "no" }), { status }) : real(input, init),
  );
}
/** The gateway's cutoff route answers 503 for `actor`, as it does without its Redis. */
const failCutoff = (actor: string) => answering(`/_plugin/revoke/user/${actor}`, 503);

describe("the cutoff", () => {
  it("is past everything issued up to now, in whole seconds", () => {
    for (const at of ["2026-12-23T10:00:00.000Z", "2026-12-23T10:00:00.001Z", "2026-12-23T10:00:00.999Z"]) {
      expect(nextSecond(new Date(at)).toISOString()).toBe("2026-12-23T10:00:01.000Z");
    }
  });

  it("covers a delegation minted in the same second", async () => {
    await signedIn(ben);
    const issued = issuedAt(ben);
    await removeUser(ada, ben.id);
    await endAccess(ben);
    expect(refused(ben, issued)).toBe(true);
  });

  it("waits for a sign-in's delegation under way when the person is removed, and takes the key it made", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // The gateway is slow to make their key: they are removed meanwhile.
    let asked = () => {};
    let answer = () => {};
    const reached = new Promise<void>((done) => (asked = done));
    const held = new Promise<void>((done) => (answer = done));
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/api/governance/virtual-keys")) {
        asked();
        await held;
      }
      return real(input, init);
    });
    const underWay = ensureDelegation(ben);
    await reached;
    await removeUser(ada, ben.id);
    const ended = endAccess(ben);
    // Long enough for an ending that didn't wait to be over.
    await Promise.race([ended, new Promise((done) => setTimeout(done, 300))]);
    answer();
    expect((await underWay).status).toBe("failed");
    await ended;
    expect(fake.state.customers.some((c) => c.name === ben.actor)).toBe(true);
    expect(keysOf(ben)).toEqual([]);
    expect(fake.state.delegations.has(ben.actor)).toBe(false);
    expect(await db.revocation.count()).toBe(0);
  });

  it("leaves the same person, invited again, alone: they are a new actor", async () => {
    await signedIn(ben);
    await removeUser(ada, ben.id);
    await endAccess(ben);
    const again = (await admit("ben@acme.test")).user!;
    expect(again.actor).not.toBe(ben.actor);
    expect((await ensureDelegation(again)).status).toBe("pushed");
    expect(fake.state.cutoffs.has(again.actor)).toBe(false);
    expect(keysOf(again)).toHaveLength(1);
  });
});

describe("in strut", () => {
  const KEY = { ada: `02${"a1".repeat(32)}`, ben: `03${"b2".repeat(32)}` };
  /** Signed in, their Peel linked, and two tokens connected, one of which refreshes itself. */
  async function settledIn(person: User, key: string) {
    await signedIn(person);
    await linkAccount(person.actor, `sphinx:${key}`, { role: person.role });
    expect(await pushActorSecret(person.actor, "GITHUB_TOKEN", "ghu_1")).toBe("pushed");
    expect(await pushActorSecret(person.actor, "GOOGLE_TOKEN", "ya29.1", { expires_in: 3600, refresh_token: "1//1", provider: "google" })).toBe("pushed");
  }
  const held = ({ actor }: User) => ({
    delegation: fake.state.delegations.has(actor),
    accounts: [...fake.state.accounts.values()].filter((a) => a.actor === actor).length,
    secrets: [...fake.state.secrets.keys()].filter((k) => k.startsWith(`${actor}/`)).map((k) => k.slice(actor.length + 1)),
    refreshes: [...fake.state.secretRefresh.keys()].filter((k) => k.startsWith(`${actor}/`)).length,
  });
  const NOTHING = { delegation: false, accounts: 0, secrets: [], refreshes: 0 };

  it("ends their delegation, unlinks their Peel and deletes every secret of theirs, and nobody else's", async () => {
    await settledIn(ada, KEY.ada);
    await settledIn(ben, KEY.ben);
    const adas = held(ada);
    expect(adas).toEqual({ delegation: true, accounts: 1, secrets: ["GITHUB_TOKEN", "GOOGLE_TOKEN"], refreshes: 1 });
    await removeUser(ada, ben.id);
    await endAccess(ben);
    expect(held(ben)).toEqual(NOTHING);
    expect(held(ada)).toEqual(adas);
    expect(await db.revocation.count()).toBe(0);
  });

  it("is still owed while strut is down, with the gateway's part done, and ends once it is back", async () => {
    await settledIn(ben, KEY.ben);
    const issued = issuedAt(ben);
    await removeUser(ada, ben.id);
    fake.state.down.strut = true;
    await expect(endAccess(ben)).rejects.toThrow("503");
    expect(refused(ben, issued)).toBe(true);
    expect(keysOf(ben)).toEqual([]);
    expect(await db.revocation.count()).toBe(1);

    fake.state.down.strut = false;
    await settleRevocations();
    expect(held(ben)).toEqual(NOTHING);
    expect(await db.revocation.count()).toBe(0);
  });

  it("one secret strut fails to delete holds up nothing else, and is tried again", async () => {
    await settledIn(ben, KEY.ben);
    await removeUser(ada, ben.id);
    const failing = answering("/secrets/GITHUB_TOKEN", 500, "DELETE");
    await expect(endAccess(ben)).rejects.toThrow("500");
    expect(held(ben)).toEqual({ ...NOTHING, secrets: ["GITHUB_TOKEN"] });
    expect(await db.revocation.count()).toBe(1);

    failing.mockRestore();
    await settleRevocations();
    expect(held(ben)).toEqual(NOTHING);
    expect(await db.revocation.count()).toBe(0);
  });

  it("owes nothing to a strut from before these routes, which answers 404", async () => {
    await removeUser(ada, ben.id);
    fake.state.accountsMissing = true;
    answering(`/actors/${ben.actor}/secrets`, 404);
    await endAccess(ben);
    expect(await db.revocation.count()).toBe(0);
  });
});

describe("what is owed", () => {
  it("is recorded with the removal, and only with one", async () => {
    await removeUser(ada, ben.id);
    expect(await db.revocation.findMany()).toMatchObject([{ userId: ben.id, actor: ben.actor }]);
    await removeUser(ada, ada.id);
    expect(await db.revocation.count()).toBe(1);
  });

  it("deletes the keys even while the cutoff fails, and stays owed until both are done", async () => {
    await signedIn(ben);
    const issued = issuedAt(ben);
    await removeUser(ada, ben.id);
    const failing = failCutoff(ben.actor);
    await expect(endAccess(ben)).rejects.toThrow("503");
    expect(keysOf(ben)).toEqual([]);
    expect(await db.revocation.count()).toBe(1);

    failing.mockRestore();
    await settleRevocations();
    expect(refused(ben, issued)).toBe(true);
    expect(await db.revocation.count()).toBe(0);
  });

  it("is settled for each person, whatever another's try did", async () => {
    const cy = (await admit("cy@acme.test")).user!;
    await removeUser(ada, ben.id);
    await removeUser(ada, cy.id);
    failCutoff(ben.actor);
    await expect(settleRevocations()).rejects.toThrow("503");
    expect(fake.state.cutoffs.has(cy.actor)).toBe(true);
    expect(await db.revocation.findMany()).toMatchObject([{ actor: ben.actor }]);
  });

  it("deletes nothing of a customer whose name only contains the actor", async () => {
    await signedIn(ben);
    const near = { id: "near", name: `x-${ben.actor}`, created_at: new Date().toISOString() };
    fake.state.customers.push(near);
    fake.state.vks.push({ id: "near-key", name: near.name, value: "sk-bf-near", customer_id: near.id, created_at: near.created_at, provider_configs: [] });
    await removeUser(ada, ben.id);
    await endAccess(ben);
    expect(fake.state.vks.some((v) => v.id === "near-key")).toBe(true);
    expect(keysOf(ben)).toEqual([]);
  });
});
