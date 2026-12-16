import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";
import { accountChallenge, listAccounts } from "@/lib/strut/client";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

// Who is signed in: the session's person is the only one the page and its actions act as.
const who = vi.hoisted(() => ({ user: null as null | { id: string; name: string | null; email: string; role: string; actor: string } }));
vi.mock("@/lib/session", () => ({ requireUser: async () => who.user, currentUser: async () => who.user }));
vi.mock("@/auth", () => ({ auth: async () => null, signOut: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
// Link Peel asks for the app router, which a static render has none of.
vi.mock("next/navigation", async (real) => ({ ...(await real<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => undefined }) }));

const { linkPeel, removeAccount } = await import("./actions");
const { default: MePage } = await import("./page");

const ADA = { id: "u-ada", name: "Ada", email: "ada@acme.test", role: "member", actor: "ada-0f3c" };
const BEN = { id: "u-ben", name: "Ben", email: "ben@acme.test", role: "member", actor: "ben-77aa" };
const KEY_A = `02${"a1".repeat(32)}`;
const KEY_B = `03${"b2".repeat(32)}`;

let fake: FakeStack;
const saved = { ...process.env };

beforeAll(async () => {
  fake = await startFakeStack({ token: "me-test-token" });
});
afterAll(async () => {
  await fake.close();
  await db.$disconnect();
});
beforeEach(() => {
  Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl });
  fake.state.accounts.clear();
  fake.state.accountsMissing = false;
  fake.state.admins = [];
  fake.state.rolesMissing = false;
  fake.state.requests = [];
  fake.state.down.strut = false;
  who.user = ADA;
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

/** Peel links `key` to `actor`, through a challenge strut minted for them. */
async function linked(actor: string, key: string, name?: string) {
  expect(await fake.peelLink((await accountChallenge(actor)).challenge, key, name)).toBe(200);
}

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe("Link Peel", () => {
  it("gets a challenge naming the person signed in, and no one else", async () => {
    const { offer, error } = await linkPeel();
    expect(error).toBeUndefined();
    expect(fake.state.linkChallenges.get(offer!.challenge)?.actor).toBe(ADA.actor);
    expect(offer!.link).toContain(encodeURIComponent(offer!.challenge));

    // Peel signs it: the link is Ada's.
    expect(await fake.peelLink(offer!.challenge, KEY_A)).toBe(200);
    expect(await listAccounts(ADA.actor)).toHaveLength(1);
    expect(await listAccounts(BEN.actor)).toEqual([]);
  });

  it("says why when strut gives no challenge, and never throws", async () => {
    fake.state.down.strut = true;
    expect(await linkPeel()).toEqual({ error: "down" });
  });

  it("syncs admin roles to strut when an admin starts linking Peel, and skips it for members", async () => {
    await db.user.deleteMany();
    const admin = await db.user.create({ data: { id: "u-adm", email: "adm@acme.test", name: "Adm", role: "admin", actor: "adm-1111" } });

    // Member linking does not push roles.
    who.user = ADA;
    expect((await linkPeel()).offer).toBeDefined();
    expect(fake.state.requests).not.toContain("PUT /strut/people/roles");

    // Admin linking pushes admin roles immediately alongside the challenge.
    who.user = admin;
    expect((await linkPeel()).offer).toBeDefined();
    expect(fake.state.admins).toEqual([admin.actor]);

    // Older strut (404 on /people/roles) still returns the link challenge.
    fake.state.rolesMissing = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const res = await linkPeel();
    expect(res.error).toBeUndefined();
    expect(res.offer?.challenge).toBeTruthy();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("404"));
  });
});

describe("Remove", () => {
  it("removes the person's own link", async () => {
    await linked(ADA.actor, KEY_A);
    await removeAccount(form({ account: `sphinx:${KEY_A}` }));
    expect(await listAccounts(ADA.actor)).toEqual([]);
  });

  it("never removes another person's account, whatever the form says", async () => {
    await linked(ADA.actor, KEY_A);
    who.user = BEN;
    await removeAccount(form({ account: `sphinx:${KEY_A}`, actor: ADA.actor }));
    expect(await listAccounts(ADA.actor)).toEqual([expect.objectContaining({ account: `sphinx:${KEY_A}` })]);
    expect(fake.state.requests).toContain(`DELETE /strut/people/accounts/sphinx%3A${KEY_A}`);
  });

  it("keeps the page up when strut refuses", async () => {
    await removeAccount(form({ account: "not an account" }));
    fake.state.down.strut = true;
    await removeAccount(form({ account: `sphinx:${KEY_A}` }));
  });
});

describe("the Sphinx section", () => {
  const page = async () => renderToStaticMarkup(await MePage());

  it("sits between Profile and AI access, and lists the person's own links alone", async () => {
    await linked(ADA.actor, KEY_A, "Ada’s phone");
    await linked(BEN.actor, KEY_B, "Ben’s phone");
    const html = await page();
    const at = (id: string) => html.indexOf(`id="${id}"`);
    expect(at("profile")).toBeGreaterThan(-1);
    expect(at("sphinx")).toBeGreaterThan(at("profile"));
    expect(at("access")).toBeGreaterThan(at("sphinx"));
    expect(html).toContain('aria-labelledby="sphinx"');
    expect(html).toContain("Ada’s phone");
    expect(html).toContain(`${KEY_A.slice(0, 8)}…${KEY_A.slice(-6)}`);
    expect(html).toContain(`value="sphinx:${KEY_A}"`);
    expect(html).toContain("Link another Peel");
    expect(html).not.toContain("Ben’s phone");
    expect(html).not.toContain(KEY_B.slice(-6));
  });

  it("names a link with no name of its own, and offers Link Peel when there is none", async () => {
    expect(await page()).toContain(">Link Peel<");
    await linked(ADA.actor, KEY_A);
    expect(await page()).toContain("Sphinx account");
  });

  it("is hidden on a strut from before the routes (404)", async () => {
    fake.state.accountsMissing = true;
    const html = await page();
    expect(html).not.toContain('id="sphinx"');
    expect(html).toContain('id="profile"');
    expect(html).toContain('id="access"');
  });

  it("says strut isn't answering when the links can't be read", async () => {
    fake.state.down.strut = true;
    const html = await page();
    expect(html).toContain('id="sphinx"');
    expect(html).toContain("Strut isn’t answering, so your links can’t be shown.");
    expect(html).not.toContain(">Link Peel<");
  });
});
