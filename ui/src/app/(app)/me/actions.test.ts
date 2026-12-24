import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";
import { PEEL_OFF_MESSAGE } from "@/lib/peel";
import { accountChallenge, listAccounts } from "@/lib/strut/client";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

// Who is signed in: the session's person is the only one the page and its actions act as.
const who = vi.hoisted(() => ({
  user: null as null | { id: string; name: string | null; email: string | null; peelPubkey?: string | null; role: string; actor: string },
  byLink: false,
}));
vi.mock("@/lib/session", () => ({
  requireUser: async () => who.user,
  currentUser: async () => who.user,
  requireSession: async () => ({ user: who.user, image: null, byLink: who.byLink }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "box.acme.test", "x-forwarded-proto": "https" }) }));
vi.mock("@/auth", () => ({ auth: async () => null, signOut: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
// Link Peel asks for the app router, which a static render has none of.
vi.mock("next/navigation", async (real) => ({ ...(await real<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => undefined }) }));

const { linkPeel, removeAccount, turnOnPeelSignIn } = await import("./actions");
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
beforeEach(async () => {
  Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl, AUTH_SECRET: "test-auth-secret-32-bytes-minimum-ok" });
  delete process.env.AUTH_URL;
  await db.user.deleteMany();
  await db.user.createMany({ data: [ADA, BEN] });
  who.byLink = false;
  fake.state.accounts.clear();
  fake.state.accountsMissing = false;
  fake.state.down.strut = false;
  who.user = ADA;
});
afterEach(() => {
  process.env = { ...saved };
});

/** Peel links `key` to `actor`, through a challenge strut minted for them. */
async function linked(actor: string, key: string, name?: string) {
  expect(await fake.peelLink((await accountChallenge(actor, "member")).challenge, key, name)).toBe(200);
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

  it("names the person's role, so strut keeps it on the link: an admin's for an admin, a member's for a member", async () => {
    who.user = { ...ADA, role: "admin" };
    expect(fake.state.linkChallenges.get((await linkPeel()).offer!.challenge)?.role).toBe("admin");
    who.user = ADA;
    expect(fake.state.linkChallenges.get((await linkPeel()).offer!.challenge)?.role).toBe("member");
  });

  it("says why when strut gives no challenge, and never throws", async () => {
    fake.state.down.strut = true;
    expect(await linkPeel()).toEqual({ error: "down" });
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

  it("blocks unlinking the last Peel link for a Peel-only user, but allows it when they have a second Peel link", async () => {
    const PEEL_ONLY = { id: "u-peel", name: "Peel User", email: null, peelPubkey: KEY_A, role: "member", actor: "peel-02a1a1a1-u-peel" };
    who.user = PEEL_ONLY;
    await db.user.create({ data: PEEL_ONLY });
    await linked(PEEL_ONLY.actor, KEY_A);

    // Last Peel link with no email: blocked.
    await removeAccount(form({ account: `sphinx:${KEY_A}` }));
    expect(await listAccounts(PEEL_ONLY.actor)).toHaveLength(1);

    // With a second Peel link, unlinking one is allowed.
    await linked(PEEL_ONLY.actor, KEY_B);
    await removeAccount(form({ account: `sphinx:${KEY_B}` }));
    expect(await listAccounts(PEEL_ONLY.actor)).toHaveLength(1);
  });
});

describe("Turn on Peel sign-in", () => {
  it("gets a challenge from this server, naming the person signed in", async () => {
    const { offer } = await turnOnPeelSignIn();
    expect(offer!.link).toContain(`peel://stadeum/signin?url=${encodeURIComponent("https://box.acme.test")}&`);
    const claims = JSON.parse(Buffer.from(offer!.challenge.split(".")[1]!, "base64url").toString());
    expect(claims).toMatchObject({ host: "box.acme.test", visitorKey: "root", keepFor: ADA.id });
  });

  it("gives none to a session strut's link opened", async () => {
    who.byLink = true;
    expect(await turnOnPeelSignIn()).toEqual({ error: PEEL_OFF_MESSAGE });
  });

  it("ends with Remove, even while strut is down", async () => {
    await db.peelKey.create({ data: { pubkey: KEY_A, userId: ADA.id } });
    fake.state.down.strut = true;
    await removeAccount(form({ account: `sphinx:${KEY_A}` }));
    expect(await db.peelKey.count()).toBe(0);
  });
});

describe("the Peel section", () => {
  const page = async () => renderToStaticMarkup(await MePage());

  it("sits between Profile and AI access, and lists the person's own links alone", async () => {
    await linked(ADA.actor, KEY_A, "Ada’s phone");
    await linked(BEN.actor, KEY_B, "Ben’s phone");
    const html = await page();
    const at = (id: string) => html.indexOf(`id="${id}"`);
    expect(at("profile")).toBeGreaterThan(-1);
    expect(at("peel")).toBeGreaterThan(at("profile"));
    expect(at("access")).toBeGreaterThan(at("peel"));
    expect(html).toContain('aria-labelledby="peel"');
    expect(html).toContain(">Peel<");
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

  it("tells an admin which Peel doesn't sign them in yet, with a button for it", async () => {
    who.user = { ...ADA, role: "admin" };
    await linked(ADA.actor, KEY_A);
    const off = await page();
    expect(off).toContain("Sign-in off");
    expect(off).toContain(">Turn on Peel sign-in<");
    expect(off).not.toContain("You can sign into Stadeum with Peel");

    await db.peelKey.create({ data: { pubkey: KEY_A, userId: ADA.id } });
    const on = await page();
    expect(on).not.toContain("Sign-in off");
    expect(on).not.toContain(">Turn on Peel sign-in<");
    expect(on).toContain("You can sign into Stadeum with Peel");
  });

  it("says nothing of it to a member, whose link is enough", async () => {
    await linked(ADA.actor, KEY_A);
    const html = await page();
    expect(html).not.toContain("Sign-in off");
    expect(html).not.toContain("Turn on Peel sign-in");
    expect(html).toContain("You can sign into Stadeum with Peel");
  });

  it("lists a key kept here that strut doesn't", async () => {
    await db.peelKey.create({ data: { pubkey: KEY_B, userId: ADA.id } });
    expect(await page()).toContain(`value="sphinx:${KEY_B}"`);
  });

  it("is hidden on a strut from before the routes (404)", async () => {
    fake.state.accountsMissing = true;
    const html = await page();
    expect(html).not.toContain('id="peel"');
    expect(html).toContain('id="profile"');
    expect(html).toContain('id="access"');
  });

  it("says strut isn't answering when the links can't be read", async () => {
    fake.state.down.strut = true;
    const html = await page();
    expect(html).toContain('id="peel"');
    expect(html).toContain("Strut isn’t answering, so your links can’t be shown.");
    expect(html).not.toContain(">Link Peel<");
  });
});
