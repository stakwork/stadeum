import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { startFakeStack, type FakeStack } from "@/test/fake-stack";

import { admit } from "./access";
import { db } from "./db";
import { removeUser, setRole, syncRolesToStrut } from "./members";

beforeEach(async () => {
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  process.env.STADEUM_ALLOWED_DOMAINS = "acme.test";
});
afterAll(() => db.$disconnect());

const person = async (email: string) => (await admit(email)).user!;
const roleOf = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id } })).role;

describe("setRole", () => {
  it("promotes and demotes someone else", async () => {
    const ada = await person("ada@acme.test");
    const ben = await person("ben@acme.test");
    expect(await setRole(ada, ben.id, "admin")).toEqual({ ok: true });
    expect(await roleOf(ben.id)).toBe("admin");
    expect(await setRole(ada, ben.id, "member")).toEqual({ ok: true });
    expect(await roleOf(ben.id)).toBe("member");
  });

  it("refuses your own role", async () => {
    const ada = await person("ada@acme.test");
    expect(await setRole(ada, ada.id, "member")).toEqual({ ok: false, reason: "self" });
    expect(await roleOf(ada.id)).toBe("admin");
  });

  it("never demotes the last admin", async () => {
    const ada = await person("ada@acme.test");
    const ben = await person("ben@acme.test");
    // Ben is a member acting on stale state; Ada is the only admin.
    expect(await setRole(ben, ada.id, "member")).toEqual({ ok: false, reason: "last-admin" });
    expect(await roleOf(ada.id)).toBe("admin");
  });
});

describe("removeUser", () => {
  it("removes someone else and their invite", async () => {
    const ada = await person("ada@acme.test");
    const ben = await person("ben@acme.test");
    await db.invite.create({ data: { email: ben.email, role: "member" } });
    const res = await removeUser(ada, ben.id);
    expect(res.ok).toBe(true);
    expect(res.user?.email).toBe(ben.email);
    expect(await db.user.findUnique({ where: { id: ben.id } })).toBeNull();
    expect(await db.invite.count({ where: { email: ben.email } })).toBe(0);
  });

  it("refuses yourself and the last admin", async () => {
    const ada = await person("ada@acme.test");
    const ben = await person("ben@acme.test");
    expect(await removeUser(ada, ada.id)).toEqual({ ok: false, reason: "self" });
    expect(await removeUser(ben, ada.id)).toEqual({ ok: false, reason: "last-admin" });
    expect(await db.user.count()).toBe(2);
  });

  it("removes an admin while another admin remains", async () => {
    const ada = await person("ada@acme.test");
    const ben = await person("ben@acme.test");
    await setRole(ada, ben.id, "admin");
    expect((await removeUser(ada, ben.id)).ok).toBe(true);
  });
});

describe("syncRolesToStrut", () => {
  let fake: FakeStack;
  const saved = { ...process.env };

  beforeAll(async () => {
    fake = await startFakeStack({ token: "members-roles-test-token" });
  });
  afterAll(async () => {
    await fake.close();
  });
  beforeEach(() => {
    Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl });
    fake.state.admins = [];
    fake.state.rolesMissing = false;
    fake.state.down.strut = false;
    fake.state.requests = [];
  });
  afterEach(() => {
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  it("pushes only admin actors and reconciles stale strut state", async () => {
    const ada = await person("ada@acme.test"); // admin
    const ben = await person("ben@acme.test"); // member
    const cy = await person("cy@acme.test");
    await setRole(ada, cy.id, "admin");
    fake.state.admins = ["stale-admin", ben.actor];

    expect(await syncRolesToStrut()).toBe(true);
    expect(fake.state.admins).toEqual([ada.actor, cy.actor].sort());
  });

  it("treats 404 from an older strut as settled and logs a warning without throwing", async () => {
    await person("ada@acme.test");
    fake.state.rolesMissing = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(await syncRolesToStrut()).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("404"));
  });

  it("returns false while strut is down or unreachable so upkeep retries, then settles when strut recovers", async () => {
    const ada = await person("ada@acme.test");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    fake.state.down.strut = true;
    expect(await syncRolesToStrut()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);

    fake.state.down.strut = false;
    process.env.STRUT_URL = "http://127.0.0.1:9";
    expect(await syncRolesToStrut()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);

    process.env.STRUT_URL = fake.strutUrl;
    expect(await syncRolesToStrut()).toBe(true);
    expect(fake.state.admins).toEqual([ada.actor]);
  });

  it("is a quiet no-op returning true when SHARED_API_TOKEN is unset", async () => {
    await person("ada@acme.test");
    delete process.env.SHARED_API_TOKEN;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(await syncRolesToStrut()).toBe(true);
    expect(fake.state.requests).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});
