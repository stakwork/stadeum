import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const set = vi.fn();
vi.mock("next/headers", () => ({ cookies: async () => ({ set }) }));
vi.mock("./mothership/delegation", () => ({ ensureDelegation: vi.fn(async () => ({ status: "fresh", actor: "" })) }));

import { startFakeStack, type FakeStack } from "@/test/fake-stack";

import { admit } from "./access";
import { db } from "./db";
import { checkSignIn } from "./signin-check";

vi.mock("./access", async (orig) => {
  const real = await orig<typeof import("./access")>();
  return { ...real, admit: vi.fn(real.admit) };
});

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
const logged = () => JSON.stringify([...warn.mock.calls, ...error.mock.calls]);

beforeEach(async () => {
  set.mockClear();
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  process.env.STADEUM_ALLOWED_DOMAINS = "";
  process.env.STADEUM_ADMIN_EMAIL = "";
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => db.$disconnect());

describe("checkSignIn", () => {
  it("lets an admitted person in and normalises their email", async () => {
    const user = { email: "Ada@Acme.test", name: "Ada" };
    expect(await checkSignIn(user, "Ada@Acme.test", "google")).toBe(true);
    expect(user.email).toBe("ada@acme.test");
    expect(set).not.toHaveBeenCalled();
  });

  it("redirects an uninvited person, logging and remembering only the masked email", async () => {
    await admit("ada@acme.test");
    const res = await checkSignIn({}, "eve@elsewhere.com", "google");
    expect(res).toBe("/signin?error=NotInvited");
    expect(logged()).toContain("e***e@elsewhere.com");
    expect(logged()).toContain("not-invited");
    expect(logged()).toContain("google");
    expect(logged()).not.toContain("eve@elsewhere.com");
    expect(set).toHaveBeenCalledWith(
      "stadeum.signin.rejected",
      "e***e@elsewhere.com",
      expect.objectContaining({ httpOnly: true, sameSite: "lax", maxAge: 600 }),
    );
  });

  it("logs an invalid email's reason", async () => {
    expect(await checkSignIn({}, "bad@nodot", "google")).toBe("/signin?error=NotInvited");
    expect(logged()).toContain("invalid-email");
    expect(logged()).not.toContain("bad@nodot");
  });

  it("returns SignInFailed and logs when admit throws", async () => {
    vi.mocked(admit).mockRejectedValueOnce(new Error("db down"));
    expect(await checkSignIn({}, "eve@elsewhere.com", "google")).toBe("/signin?error=SignInFailed");
    expect(error).toHaveBeenCalledTimes(1);
    expect(logged()).toContain("db down");
    expect(logged()).not.toContain("eve@elsewhere.com");
  });

  it("returns NoEmail and logs it", async () => {
    expect(await checkSignIn({}, null, "google")).toBe("/signin?error=NoEmail");
    expect(logged()).toContain("no-email");
  });
});

describe("checkSignIn role sync", () => {
  let fake: FakeStack;
  const saved = { ...process.env };

  beforeAll(async () => {
    fake = await startFakeStack({ token: "signin-roles-test-token" });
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
  });

  it("syncs admin roles to strut when admitting a new admin, and skips for members or returning admins", async () => {
    // First person admitted becomes admin -> synced to Strut.
    expect(await checkSignIn({ email: "ada@acme.test", name: "Ada" }, "ada@acme.test", "google")).toBe(true);
    const ada = await db.user.findUniqueOrThrow({ where: { email: "ada@acme.test" } });
    expect(fake.state.admins).toEqual([ada.actor]);
    expect(fake.state.requests.filter((r) => r === "PUT /strut/people/roles")).toHaveLength(1);

    // Returning admin sign-in does not re-push roles.
    expect(await checkSignIn({ email: "ada@acme.test" }, "ada@acme.test", "google")).toBe(true);
    expect(fake.state.requests.filter((r) => r === "PUT /strut/people/roles")).toHaveLength(1);

    // Invited member admitted does not push roles.
    await db.invite.create({ data: { email: "ben@acme.test", role: "member" } });
    expect(await checkSignIn({ email: "ben@acme.test" }, "ben@acme.test", "google")).toBe(true);
    expect(fake.state.requests.filter((r) => r === "PUT /strut/people/roles")).toHaveLength(1);

    // Invited admin admitted pushes both admins.
    await db.invite.create({ data: { email: "cy@acme.test", role: "admin" } });
    expect(await checkSignIn({ email: "cy@acme.test" }, "cy@acme.test", "google")).toBe(true);
    const cy = await db.user.findUniqueOrThrow({ where: { email: "cy@acme.test" } });
    expect(fake.state.admins).toEqual([ada.actor, cy.actor].sort());
    expect(fake.state.requests.filter((r) => r === "PUT /strut/people/roles")).toHaveLength(2);
  });

  it("never breaks sign-in when strut is down or returns 404 on /people/roles", async () => {
    fake.state.rolesMissing = true;
    expect(await checkSignIn({ email: "ada@acme.test" }, "ada@acme.test", "google")).toBe(true);
    expect(logged()).toContain("404");

    await db.invite.create({ data: { email: "cy@acme.test", role: "admin" } });
    fake.state.rolesMissing = false;
    fake.state.down.strut = true;
    expect(await checkSignIn({ email: "cy@acme.test" }, "cy@acme.test", "google")).toBe(true);
    expect(logged()).toContain("could not sync admin roles");
  });
});
