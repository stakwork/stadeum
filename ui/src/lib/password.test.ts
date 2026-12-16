import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { startFakeStack, type FakeStack } from "@/test/fake-stack";

import { admit } from "./access";
import { db } from "./db";
import { removeUser } from "./members";
import {
  checkPassword,
  choosePassword,
  forgetAttempts,
  hashPassword,
  makePasswordLink,
  passwordsInUse,
  readPasswordLink,
  verifyPassword,
} from "./password";

const GOOD = "correct horse battery";
const tokenOf = (url: string) => new URL(url).searchParams.get("t")!;
const DAY = 24 * 60 * 60_000;

beforeEach(async () => {
  forgetAttempts();
  await db.passwordLink.deleteMany();
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  process.env.STADEUM_ALLOWED_DOMAINS = "";
  process.env.STADEUM_ADMIN_EMAIL = "";
  process.env.AUTH_URL = "https://box.example.test";
});
afterAll(() => db.$disconnect());

/** The admin, and an invite for Pat. */
async function setUp(role = "member") {
  const admin = (await admit("ada@acme.test")).user!;
  await db.invite.create({ data: { email: "pat@elsewhere.test", role } });
  return admin;
}

describe("hashing", () => {
  it("takes the password it hashed and no other, and never keeps it", async () => {
    const hash = await hashPassword(GOOD);
    expect(hash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(hash).not.toContain(GOOD);
    expect(await verifyPassword(GOOD, hash)).toBe(true);
    expect(await verifyPassword(`${GOOD}!`, hash)).toBe(false);
    expect(await hashPassword(GOOD)).not.toBe(hash);
  });

  it("refuses a hash it can't read", async () => {
    for (const stored of ["", "plain", "bcrypt$1$2$3$4$5", "scrypt$x$8$3$c2FsdA==$a2V5"]) {
      expect(await verifyPassword(GOOD, stored)).toBe(false);
    }
  });
});

describe("a password link", () => {
  it("is made for an invited email, and for nobody else", async () => {
    await setUp();
    expect(await makePasswordLink("stranger@elsewhere.test")).toBeNull();
    const invited = await makePasswordLink(" Pat@Elsewhere.test ");
    expect(invited).toMatch(/^https:\/\/box\.example\.test\/password\?t=[A-Za-z0-9_-]{43}$/);
    expect(await readPasswordLink(tokenOf(invited!))).toBe("pat@elsewhere.test");
  });

  it("is never made for a member who signs in with a provider, only for one with a password", async () => {
    await setUp();
    expect(await makePasswordLink("ada@acme.test")).toBeNull();
    await choosePassword(tokenOf((await makePasswordLink("pat@elsewhere.test"))!), GOOD);
    expect(await makePasswordLink("pat@elsewhere.test")).not.toBeNull();
  });

  it("stops working once the invited person has joined through a provider", async () => {
    await setUp();
    const token = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    const joined = await admit("pat@elsewhere.test");
    expect(joined.user && joined.created).toBe(true);
    expect(await choosePassword(token, GOOD)).toEqual({ ok: false, reason: "link" });
    expect((await db.user.findUniqueOrThrow({ where: { email: "pat@elsewhere.test" } })).passwordHash).toBeNull();
    expect(await readPasswordLink(token)).toBeNull();
  });

  it("keeps only the token's hash", async () => {
    await setUp();
    const token = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    expect(JSON.stringify(await db.passwordLink.findMany())).not.toContain(token);
  });

  it("stops working after seven days, and when a new one is made", async () => {
    await setUp();
    const now = new Date();
    const first = tokenOf((await makePasswordLink("pat@elsewhere.test", now))!);
    expect(await readPasswordLink(first, new Date(now.getTime() + 6 * DAY))).toBe("pat@elsewhere.test");
    expect(await readPasswordLink(first, new Date(now.getTime() + 8 * DAY))).toBeNull();
    expect((await choosePassword(first, GOOD, new Date(now.getTime() + 8 * DAY))).ok).toBe(false);

    const second = tokenOf((await makePasswordLink("pat@elsewhere.test", now))!);
    expect(await readPasswordLink(first, now)).toBeNull();
    expect(await readPasswordLink(second, now)).toBe("pat@elsewhere.test");
  });

  it("reads nothing from a token that isn't one", async () => {
    for (const token of [undefined, "", "short", "a".repeat(44), ["a".repeat(43)]]) expect(await readPasswordLink(token)).toBeNull();
  });
});

describe("choosing a password", () => {
  it("makes an invited person a member with the invite's role, and signs them in from then on", async () => {
    await setUp("admin");
    const token = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    expect(await choosePassword(token, GOOD)).toEqual({ ok: true, email: "pat@elsewhere.test" });

    const pat = await db.user.findUniqueOrThrow({ where: { email: "pat@elsewhere.test" } });
    expect(pat.role).toBe("admin");
    expect((await db.invite.findUniqueOrThrow({ where: { email: "pat@elsewhere.test" } })).acceptedAt).not.toBeNull();

    const checked = await checkPassword("Pat@Elsewhere.test", GOOD);
    expect(checked.ok && checked.user.id).toBe(pat.id);
  });

  it("works once", async () => {
    await setUp();
    const token = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    expect((await choosePassword(token, GOOD)).ok).toBe(true);
    expect(await choosePassword(token, "another password")).toEqual({ ok: false, reason: "link" });
    expect((await checkPassword("pat@elsewhere.test", GOOD)).ok).toBe(true);
  });

  it("gives a member a new password, and the old one stops working", async () => {
    await setUp();
    await choosePassword(tokenOf((await makePasswordLink("pat@elsewhere.test"))!), GOOD);
    await choosePassword(tokenOf((await makePasswordLink("pat@elsewhere.test"))!), "a newer password");
    expect((await checkPassword("pat@elsewhere.test", GOOD)).ok).toBe(false);
    expect((await checkPassword("pat@elsewhere.test", "a newer password")).ok).toBe(true);
  });

  it("refuses a short or an endless password and keeps the link", async () => {
    await setUp();
    const token = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    expect(await choosePassword(token, "too short")).toEqual({ ok: false, reason: "short" });
    expect(await choosePassword(token, "x".repeat(201))).toEqual({ ok: false, reason: "long" });
    expect(await choosePassword(token, undefined)).toEqual({ ok: false, reason: "short" });
    expect(await readPasswordLink(token)).toBe("pat@elsewhere.test");
  });

  it("lets nobody in whose invite was withdrawn after the link was made", async () => {
    await setUp();
    const token = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    await db.invite.deleteMany({ where: { email: "pat@elsewhere.test" } });
    expect(await choosePassword(token, GOOD)).toEqual({ ok: false, reason: "link" });
    expect(await db.user.findUnique({ where: { email: "pat@elsewhere.test" } })).toBeNull();
  });

  it("a removed member's link goes with them", async () => {
    const admin = await setUp();
    await choosePassword(tokenOf((await makePasswordLink("pat@elsewhere.test"))!), GOOD);
    const again = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    const pat = await db.user.findUniqueOrThrow({ where: { email: "pat@elsewhere.test" } });
    await removeUser(admin, pat.id);
    expect(await readPasswordLink(again)).toBeNull();
    expect((await checkPassword("pat@elsewhere.test", GOOD)).ok).toBe(false);
  });
});

describe("checkPassword", () => {
  it("answers the same for a wrong password, an unknown email and a person with no password", async () => {
    await setUp();
    await choosePassword(tokenOf((await makePasswordLink("pat@elsewhere.test"))!), GOOD);
    const wrong = { ok: false, reason: "wrong" };
    expect(await checkPassword("pat@elsewhere.test", "not the password")).toEqual(wrong);
    expect(await checkPassword("nobody@elsewhere.test", GOOD)).toEqual(wrong);
    expect(await checkPassword("ada@acme.test", GOOD)).toEqual(wrong);
    expect(await checkPassword("ada@acme.test", "")).toEqual(wrong);
    expect(await checkPassword(undefined, undefined)).toEqual(wrong);
  });

  it("stops after ten wrong tries, for the right password too, until fifteen minutes have passed", async () => {
    await setUp();
    await choosePassword(tokenOf((await makePasswordLink("pat@elsewhere.test"))!), GOOD);
    const start = Date.now();
    for (let i = 0; i < 10; i++) expect(await checkPassword("pat@elsewhere.test", "x", start)).toEqual({ ok: false, reason: "wrong" });
    expect(await checkPassword("pat@elsewhere.test", GOOD, start + 60_000)).toEqual({ ok: false, reason: "too-many" });
    // Someone else's tries are their own.
    expect((await checkPassword("ada@acme.test", GOOD, start)).ok).toBe(false);
    expect(await checkPassword("ada@acme.test", GOOD, start)).not.toEqual({ ok: false, reason: "too-many" });
    expect((await checkPassword("pat@elsewhere.test", GOOD, start + 15 * 60_000)).ok).toBe(true);
  });

  it("a new password clears the count", async () => {
    await setUp();
    await choosePassword(tokenOf((await makePasswordLink("pat@elsewhere.test"))!), GOOD);
    for (let i = 0; i < 10; i++) await checkPassword("pat@elsewhere.test", "x");
    expect(await checkPassword("pat@elsewhere.test", GOOD)).toEqual({ ok: false, reason: "too-many" });
    await choosePassword(tokenOf((await makePasswordLink("pat@elsewhere.test"))!), "a newer password");
    expect((await checkPassword("pat@elsewhere.test", "a newer password")).ok).toBe(true);
  });
});

describe("passwordsInUse", () => {
  it("is false until someone has a link or a password", async () => {
    await setUp();
    expect(await passwordsInUse()).toBe(false);
    const token = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    expect(await passwordsInUse()).toBe(true);
    await choosePassword(token, GOOD);
    expect(await db.passwordLink.count()).toBe(0);
    expect(await passwordsInUse()).toBe(true);
  });
});

describe("choosePassword role sync", () => {
  let fake: FakeStack;
  const saved = { ...process.env };

  beforeAll(async () => {
    fake = await startFakeStack({ token: "password-roles-test-token" });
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

  it("syncs admin roles to strut when an invited admin chooses a password, and skips for members or resets", async () => {
    const ada = await setUp("admin");
    const token = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    expect(await choosePassword(token, GOOD)).toEqual({ ok: true, email: "pat@elsewhere.test" });
    const pat = await db.user.findUniqueOrThrow({ where: { email: "pat@elsewhere.test" } });
    expect(fake.state.admins).toEqual([ada.actor, pat.actor].sort());
    expect(fake.state.requests.filter((r) => r === "PUT /strut/people/roles")).toHaveLength(1);

    // Resetting an existing admin's password does not re-sync.
    const reset = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    expect(await choosePassword(reset, "a newer password")).toEqual({ ok: true, email: "pat@elsewhere.test" });
    expect(fake.state.requests.filter((r) => r === "PUT /strut/people/roles")).toHaveLength(1);

    // Admitting an invited member does not sync.
    await db.invite.create({ data: { email: "ben@elsewhere.test", role: "member" } });
    const memToken = tokenOf((await makePasswordLink("ben@elsewhere.test"))!);
    expect(await choosePassword(memToken, GOOD)).toEqual({ ok: true, email: "ben@elsewhere.test" });
    expect(fake.state.requests.filter((r) => r === "PUT /strut/people/roles")).toHaveLength(1);
  });

  it("still completes password setup when strut returns 404 or is down", async () => {
    await setUp("admin");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fake.state.rolesMissing = true;
    const token = tokenOf((await makePasswordLink("pat@elsewhere.test"))!);
    expect(await choosePassword(token, GOOD)).toEqual({ ok: true, email: "pat@elsewhere.test" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("404"));
  });
});
