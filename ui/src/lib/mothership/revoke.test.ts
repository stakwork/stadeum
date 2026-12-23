import type { User } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { db } from "@/lib/db";
import { removeUser } from "@/lib/members";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";
import { STRUT_DELEGATION_TTL_SECONDS } from "./constants";
import { ensureDelegation } from "./delegation";
import { endModelAccess, nextSecond, settleRevocations } from "./revoke";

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
const refused = (person: User) => issuedAt(person) < Date.parse(fake.state.cutoffs.get(person.actor) ?? "");

/** The gateway's cutoff route answers 503 for `actor`, as it does without its Redis. */
function failCutoff(actor: string) {
  const real = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input).endsWith(`/_plugin/revoke/user/${actor}`) ? new Response("redis", { status: 503 }) : real(input, init),
  );
}

describe("the cutoff", () => {
  it("is past everything issued up to now, in whole seconds", () => {
    for (const at of ["2026-12-23T10:00:00.000Z", "2026-12-23T10:00:00.001Z", "2026-12-23T10:00:00.999Z"]) {
      expect(nextSecond(new Date(at)).toISOString()).toBe("2026-12-23T10:00:01.000Z");
    }
  });

  it("covers a delegation minted in the same second", async () => {
    await signedIn(ben);
    await removeUser(ada, ben.id);
    await endModelAccess(ben);
    expect(refused(ben)).toBe(true);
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
    const ended = endModelAccess(ben);
    // Long enough for an ending that didn't wait to be over.
    await Promise.race([ended, new Promise((done) => setTimeout(done, 300))]);
    answer();
    expect((await underWay).status).toBe("failed");
    await ended;
    expect(fake.state.customers.some((c) => c.name === ben.actor)).toBe(true);
    expect(keysOf(ben)).toEqual([]);
    expect(await db.revocation.count()).toBe(0);
  });

  it("leaves the same person, invited again, alone: they are a new actor", async () => {
    await signedIn(ben);
    await removeUser(ada, ben.id);
    await endModelAccess(ben);
    const again = (await admit("ben@acme.test")).user!;
    expect(again.actor).not.toBe(ben.actor);
    expect((await ensureDelegation(again)).status).toBe("pushed");
    expect(fake.state.cutoffs.has(again.actor)).toBe(false);
    expect(keysOf(again)).toHaveLength(1);
  });
});

describe("what the gateway owes", () => {
  it("is recorded with the removal, and only with one", async () => {
    await removeUser(ada, ben.id);
    expect(await db.revocation.findMany()).toMatchObject([{ userId: ben.id, actor: ben.actor }]);
    await removeUser(ada, ada.id);
    expect(await db.revocation.count()).toBe(1);
  });

  it("deletes the keys even while the cutoff fails, and stays owed until both are done", async () => {
    await signedIn(ben);
    await removeUser(ada, ben.id);
    const failing = failCutoff(ben.actor);
    await expect(endModelAccess(ben)).rejects.toThrow("503");
    expect(keysOf(ben)).toEqual([]);
    expect(await db.revocation.count()).toBe(1);

    failing.mockRestore();
    await settleRevocations();
    expect(refused(ben)).toBe(true);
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
    await endModelAccess(ben);
    expect(fake.state.vks.some((v) => v.id === "near-key")).toBe(true);
    expect(keysOf(ben)).toEqual([]);
  });
});
