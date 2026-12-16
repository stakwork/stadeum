import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { db } from "@/lib/db";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

const who = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (who.email ? { user: { email: who.email } } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { changeRole, removeMember } = await import("./actions");

let fake: FakeStack;
const saved = { ...process.env };

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeAll(async () => {
  fake = await startFakeStack({ token: "members-actions-test-token" });
});
afterAll(async () => {
  process.env = { ...saved };
  await fake.close();
  await db.$disconnect();
});
beforeEach(async () => {
  Object.assign(process.env, {
    SHARED_API_TOKEN: fake.token,
    STRUT_URL: fake.strutUrl,
    STADEUM_ALLOWED_DOMAINS: "acme.test",
    STADEUM_ADMIN_EMAIL: "",
  });
  await db.peerLink.deleteMany();
  await db.passwordLink.deleteMany();
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  fake.state.admins = [];
  fake.state.rolesMissing = false;
  fake.state.down.strut = false;
  fake.state.requests = [];
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("members actions role sync", () => {
  it("syncs admin roles to strut on promotion and demotion, and skips when a guard refuses", async () => {
    const ada = (await admit("ada@acme.test")).user!; // admin
    const ben = (await admit("ben@acme.test")).user!; // member
    who.email = ada.email;

    // Promote Ben -> both Ada and Ben are synced.
    await changeRole(form({ id: ben.id, role: "admin" }));
    expect(fake.state.admins).toEqual([ada.actor, ben.actor].sort());
    expect(fake.state.requests.filter((r) => r === "PUT /strut/people/roles")).toHaveLength(1);

    // Demote Ben -> only Ada remains.
    await changeRole(form({ id: ben.id, role: "member" }));
    expect(fake.state.admins).toEqual([ada.actor]);
    expect(fake.state.requests.filter((r) => r === "PUT /strut/people/roles")).toHaveLength(2);

    // Self-demotion is refused by setRole -> no PUT /people/roles sent.
    await changeRole(form({ id: ada.id, role: "member" }));
    expect(fake.state.requests.filter((r) => r === "PUT /strut/people/roles")).toHaveLength(2);
  });

  it("syncs admin roles to strut when an admin or member is removed", async () => {
    const ada = (await admit("ada@acme.test")).user!;
    const ben = (await admit("ben@acme.test")).user!;
    const cy = (await admit("cy@acme.test")).user!;
    who.email = ada.email;

    await changeRole(form({ id: ben.id, role: "admin" }));
    expect(fake.state.admins).toEqual([ada.actor, ben.actor].sort());

    // Removing admin Ben immediately removes Ben from Strut's admin list.
    await removeMember(form({ id: ben.id }));
    expect(fake.state.admins).toEqual([ada.actor]);
    expect(await db.user.findUnique({ where: { id: ben.id } })).toBeNull();

    // Removing member Cy reconciles Strut's admin list cleanly.
    await removeMember(form({ id: cy.id }));
    expect(fake.state.admins).toEqual([ada.actor]);
    expect(await db.user.findUnique({ where: { id: cy.id } })).toBeNull();
  });

  it("still updates the database when strut is down or predates /people/roles (404)", async () => {
    const ada = (await admit("ada@acme.test")).user!;
    const ben = (await admit("ben@acme.test")).user!;
    who.email = ada.email;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    fake.state.rolesMissing = true;
    await changeRole(form({ id: ben.id, role: "admin" }));
    expect((await db.user.findUniqueOrThrow({ where: { id: ben.id } })).role).toBe("admin");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("404"));

    fake.state.rolesMissing = false;
    fake.state.down.strut = true;
    await removeMember(form({ id: ben.id }));
    expect(await db.user.findUnique({ where: { id: ben.id } })).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("could not sync admin roles"));
  });
});
