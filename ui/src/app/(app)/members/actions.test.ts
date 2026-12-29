import type { User } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { db } from "@/lib/db";
import { STRUT_DELEGATION_TTL_SECONDS } from "@/lib/mothership/constants";
import { ensureDelegation } from "@/lib/mothership/delegation";
import { createGrantKey } from "@/lib/mothership/grant-key";
import { settleRevocations } from "@/lib/mothership/revoke";
import { accountChallenge, listAccounts, lookupAccount } from "@/lib/strut/client";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

// The admin acting: requireAdmin hands the action whoever is signed in.
const who = vi.hoisted(() => ({ user: null as null | User }));
vi.mock("@/lib/session", () => ({ requireAdmin: async () => who.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { changeRole, invite, removeMember, revokeInvite } = await import("./actions");

const KEY_A = `02${"a1".repeat(32)}`;
const KEY_B = `03${"b2".repeat(32)}`;
const KEY_C = `02${"c3".repeat(32)}`;
const KEY_D = `03${"d4".repeat(32)}`;

let fake: FakeStack;
const saved = { ...process.env };
let ada: User;
let ben: User;

beforeAll(async () => {
  fake = await startFakeStack({ token: "members-test-token" });
});
afterAll(async () => {
  await fake.close();
  await db.$disconnect();
});
beforeEach(async () => {
  Object.assign(process.env, {
    SHARED_API_TOKEN: fake.token,
    STRUT_URL: fake.strutUrl,
    BIFROST_URL: fake.bifrostUrl,
    BIFROST_ADMIN_PASS: fake.adminPass,
    STADEUM_ALLOWED_DOMAINS: "acme.test",
  });
  fake.state.down.bifrost = false;
  fake.state.accounts.clear();
  fake.state.accountsMissing = false;
  fake.state.down.strut = false;
  // Its record of the gateway's trust is of another file's gateway.
  await db.org.deleteMany();
  await db.revocation.deleteMany();
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  // The first person in is the admin.
  ada = (await admit("ada@acme.test")).user!;
  ben = (await admit("ben@acme.test")).user!;
  who.user = ada;
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

/** Peel links `key` to `person`, through a challenge strut minted for them. */
async function linked(person: User, key: string) {
  expect(await fake.peelLink((await accountChallenge(person.actor, person.role)).challenge, key)).toBe(200);
}
const keysOf = async (person: User) => ((await listAccounts(person.actor)) as Array<{ key: string }>).map((l) => l.key).sort();
const roleOf = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id } })).role;

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

/** Strut answers 500 to every unlink, and to nothing else. */
function failUnlinks() {
  const real = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    init?.method === "DELETE" && String(input).includes("/people/accounts/")
      ? new Response(JSON.stringify({ error: "boom" }), { status: 500 })
      : real(input, init),
  );
}

/** Strut answers `status` to POST /people/accounts, and passes everything else through. */
function mockPostAccounts(status: number) {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    init?.method === "POST" && String(input).endsWith("/people/accounts")
      ? new Response(JSON.stringify({ error: status === 404 ? "not found" : "boom" }), { status })
      : real(input, init),
  );
}

describe("invite by Peel pubkey", () => {
  it("creates a pending invite from a raw 66-hex pubkey or full Sphinx address, and revokes cleanly", async () => {
    const res1 = await invite({}, form({ method: "peel", peelPubkey: KEY_D.toUpperCase(), role: "admin" }));
    expect(res1.ok).toContain("Invited Peel");
    const row = await db.invite.findUnique({ where: { peelPubkey: KEY_D } });
    expect(row).toMatchObject({ peelPubkey: KEY_D, email: null, role: "admin", acceptedAt: null });

    // Full Sphinx address normalizes to the same 66-hex pubkey and updates role in place.
    const fullAddr = `${KEY_D}_03${"99".repeat(32)}_42`;
    const res2 = await invite({}, form({ method: "peel", peelPubkey: fullAddr, role: "member" }));
    expect(res2.ok).toContain("Invited Peel");
    expect((await db.invite.findUnique({ where: { peelPubkey: KEY_D } }))?.role).toBe("member");

    // Revoke removes the pending invite cleanly.
    await revokeInvite(form({ id: row!.id }));
    expect(await db.invite.findUnique({ where: { peelPubkey: KEY_D } })).toBeNull();
  });

  it("rejects invalid pubkeys and keys already linked to a member", async () => {
    const bad = await invite({}, form({ method: "peel", peelPubkey: "not-a-key", role: "member" }));
    expect(bad.error).toContain("66-hex");

    await linked(ben, KEY_A);
    const already = await invite({}, form({ method: "peel", peelPubkey: KEY_A, role: "member" }));
    expect(already.error).toContain("already linked");
  });
});

describe("changeRole", () => {
  it("updates the person's Peel role in place without locking them out", async () => {
    await linked(ben, KEY_A);
    await linked(ben, KEY_B);
    await linked(ada, KEY_C);

    await changeRole(form({ id: ben.id, role: "admin" }));
    expect(await roleOf(ben.id)).toBe("admin");
    // Links stay active with the updated admin role.
    expect(await keysOf(ben)).toEqual([KEY_A, KEY_B]);
    expect(await lookupAccount(`sphinx:${KEY_A}`)).toMatchObject({ linked: true, actor: ben.actor, role: "admin" });
    expect(await lookupAccount(`sphinx:${KEY_B}`)).toMatchObject({ linked: true, actor: ben.actor, role: "admin" });
    expect(await keysOf(ada)).toEqual([KEY_C]);

    // Demoting back to member updates role in place (no admin role).
    await changeRole(form({ id: ben.id, role: "member" }));
    expect(await roleOf(ben.id)).toBe("member");
    expect(await keysOf(ben)).toEqual([KEY_A, KEY_B]);
    const looked = await lookupAccount(`sphinx:${KEY_A}`);
    expect(looked).toMatchObject({ linked: true, actor: ben.actor });
    expect(looked !== "unsupported" && looked.linked ? looked.role : undefined).toBeUndefined();
  });

  it("falls back to unlinking on an older Strut returning 404 for POST /people/accounts", async () => {
    await linked(ben, KEY_A);
    mockPostAccounts(404);
    await changeRole(form({ id: ben.id, role: "admin" }));
    expect(await roleOf(ben.id)).toBe("admin");
    expect(await keysOf(ben)).toEqual([]);
  });

  it("changes nothing in Strut when the role is the one they have, or isn't changed", async () => {
    await linked(ben, KEY_A);
    await changeRole(form({ id: ben.id, role: "member" }));
    // Ada is the last admin: she stays one.
    who.user = { ...ben, role: "admin" };
    await linked(ada, KEY_C);
    await changeRole(form({ id: ada.id, role: "member" }));
    expect(await roleOf(ada.id)).toBe("admin");
    expect(await keysOf(ben)).toEqual([KEY_A]);
    expect(await keysOf(ada)).toEqual([KEY_C]);
  });

  it("changes the role when strut fails the role update", async () => {
    await linked(ben, KEY_A);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockPostAccounts(500);
    await changeRole(form({ id: ben.id, role: "admin" }));
    expect(await roleOf(ben.id)).toBe("admin");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`could not update ${ben.actor}'s Peel role`));

    fake.state.down.strut = true;
    await changeRole(form({ id: ben.id, role: "member" }));
    expect(await roleOf(ben.id)).toBe("member");
  });
});

describe("removeMember", () => {
  it("ends the person's model access at the gateway, and nobody else's", async () => {
    for (const person of [ada, ben]) expect(await ensureDelegation(person)).toMatchObject({ status: "pushed" });
    await createGrantKey(ben.actor, { name: "job-1", macaroon: "bWFj", max_cost_usd: 5, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    const issued = Date.parse(fake.state.delegations.get(ben.actor)!.exp) - STRUT_DELEGATION_TTL_SECONDS * 1000;
    const customerOf = (person: User) => fake.state.customers.find((c) => c.name === person.actor)!.id;
    const keysIn = (customer: string) => fake.state.vks.filter((v) => v.customer_id === customer).length;
    expect(keysIn(customerOf(ben))).toBe(2);

    await removeMember(form({ id: ben.id }));
    expect(Date.parse(fake.state.cutoffs.get(ben.actor)!)).toBeGreaterThan(issued);
    expect(keysIn(customerOf(ben))).toBe(0);
    expect(fake.state.delegations.has(ben.actor)).toBe(false);
    expect(await db.revocation.count()).toBe(0);

    expect(fake.state.cutoffs.has(ada.actor)).toBe(false);
    expect(keysIn(customerOf(ada))).toBe(1);
    expect(fake.state.delegations.has(ada.actor)).toBe(true);
  });

  it("removes the person while the gateway is down, and keeps what it owes until it is back", async () => {
    expect(await ensureDelegation(ben)).toMatchObject({ status: "pushed" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fake.state.down.bifrost = true;
    await removeMember(form({ id: ben.id }));
    expect(await db.user.findUnique({ where: { id: ben.id } })).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`could not end ${ben.actor}'s access yet`));
    await expect(settleRevocations()).rejects.toThrow("503");
    expect(await db.revocation.findMany()).toMatchObject([{ userId: ben.id, actor: ben.actor }]);

    fake.state.down.bifrost = false;
    await settleRevocations();
    expect(fake.state.cutoffs.has(ben.actor)).toBe(true);
    expect(fake.state.vks.some((v) => v.name === ben.actor)).toBe(false);
    expect(await db.revocation.count()).toBe(0);
  });

  it("unlinks the person's Peel, so it stops renewing its token", async () => {
    await linked(ben, KEY_A);
    await linked(ada, KEY_C);
    await removeMember(form({ id: ben.id }));
    expect(await db.user.findUnique({ where: { id: ben.id } })).toBeNull();
    expect(await keysOf(ben)).toEqual([]);
    expect(await keysOf(ada)).toEqual([KEY_C]);
    expect(fake.state.requests).toContain(`DELETE /strut/people/accounts/sphinx%3A${KEY_A}`);
  });

  it("removes the person when strut fails the unlink or is down, and finishes there once it answers", async () => {
    await linked(ben, KEY_A);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failing = failUnlinks();
    await removeMember(form({ id: ben.id }));
    expect(await db.user.findUnique({ where: { id: ben.id } })).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`could not end ${ben.actor}'s access yet`));
    failing.mockRestore();

    const cy = (await admit("cy@acme.test")).user!;
    fake.state.down.strut = true;
    await removeMember(form({ id: cy.id }));
    expect(await db.user.findUnique({ where: { id: cy.id } })).toBeNull();
    expect(await db.revocation.count()).toBe(2);

    fake.state.down.strut = false;
    await settleRevocations();
    expect(await keysOf(ben)).toEqual([]);
    expect(await db.revocation.count()).toBe(0);
  });
});
