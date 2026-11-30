import { NextRequest } from "next/server";
import type { User } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

const who = vi.hoisted(() => ({ user: null as null | User }));
vi.mock("@/lib/session", () => ({ currentUser: async () => who.user }));

const {
  allow,
  allowQuery,
  asOrigin,
  followsAddress,
  forgetLinks,
  linksOf,
  removeGrant,
  removeLink,
  renewLinks,
  readAllowAsk,
  signState,
  slug,
  startConnect,
  strutOk,
  token,
  wellKnown,
} = await import("./stadeums");
const { GET: wellKnownRoute } = await import("@/app/.well-known/stadeum/route");
const { POST: tokenRoute } = await import("@/app/api/stadeums/token/route");
const { POST: revokeRoute } = await import("@/app/api/stadeums/revoke/route");
const { POST: allowRoute } = await import("@/app/api/stadeums/allow/route");
const { GET: callbackRoute } = await import("@/app/api/stadeums/callback/route");

/** Two boxes, one process: A asks, B allows. They share the fake strut, as each would have its own. */
const A = "https://dev.example.com";
const B = "https://team.example.com";
const BOXES: Record<string, Record<string, string>> = {
  [A]: { AUTH_URL: A, STRUT_PUBLIC_URL: "https://strut.dev.example.com", STADEUM_ORG_NAME: "Dev" },
  [B]: { AUTH_URL: B, STRUT_PUBLIC_URL: "https://strut.team.example.com", STADEUM_ORG_NAME: "Example Team" },
};

let fake: FakeStack;
const saved = { ...process.env };
const realFetch = globalThis.fetch;
let ada: User; // A's admin
let al: User; // A's member
let bo: User; // B's admin
let mo: User; // B's member

/** Runs `fn` as box `origin`: its settings, then the ones before. */
async function as<T>(origin: string, fn: () => T | Promise<T>): Promise<T> {
  const before = { ...process.env };
  Object.assign(process.env, BOXES[origin]);
  try {
    return await fn();
  } finally {
    process.env = before;
  }
}

/** B's public routes, answering A's requests to it, as B. Any other https name has no Stadeum. */
async function routed(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.origin === new URL(fake.strutUrl).origin) return realFetch(input, init);
  if (url.origin !== B) return new Response("not found", { status: 404 });
  const req = new NextRequest(url, { method: init?.method ?? "GET", headers: init?.headers, body: init?.body ?? null });
  return as(B, () => {
    if (url.pathname === "/.well-known/stadeum") return wellKnownRoute();
    if (url.pathname === "/api/stadeums/token") return tokenRoute(req);
    if (url.pathname === "/api/stadeums/revoke") return revokeRoute(req);
    return new Response("not found", { status: 404 });
  });
}

const person = (email: string, actor: string, role: string) =>
  db.user.upsert({ where: { email }, create: { email, actor, role }, update: { actor, role } });

beforeAll(async () => {
  fake = await startFakeStack({ token: "peering-test-token" });
});
afterAll(() => fake.close());
beforeEach(async () => {
  Object.assign(process.env, { AUTH_SECRET: "test-auth-secret", STRUT_URL: fake.strutUrl, SHARED_API_TOKEN: fake.token, ...BOXES[A] });
  vi.spyOn(globalThis, "fetch").mockImplementation(routed);
  await db.peerGrant.deleteMany();
  await db.peerLink.deleteMany();
  ada = await person("ada@dev.example.com", "ada-a1", "admin");
  al = await person("al@dev.example.com", "al-a2", "member");
  bo = await person("bo@team.example.com", "bo-b1", "admin");
  mo = await person("mo@team.example.com", "mo-b2", "member");
  fake.state.peers.clear();
  fake.state.peerPeople.clear();
  fake.state.personTokens.clear();
  fake.state.requests.length = 0;
  who.user = null;
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

/** Who connects on A, and whether for everyone there: A's admin for everyone, unless said. */
type Asker = { asker?: User; everyone?: boolean };

/** A's Connect, B's Allow as `allower`: where B sends the browser back to A. */
async function allowed(allower: User = bo, { asker = ada, everyone = true }: Asker = {}): Promise<URL> {
  const started = await as(A, () => startConnect(asker, "team.example.com", everyone));
  if (!started.ok) throw new Error(started.error);
  const page = new URL(started.url);
  expect(page.origin + page.pathname).toBe(`${B}/allow`);
  const ask = await as(B, () => readAllowAsk(page.searchParams));
  expect(ask).toMatchObject({ client: A, redirect: `${A}/api/stadeums/callback`, everyone });
  who.user = allower;
  const res = await as(B, () => allowRoute(new NextRequest(`${B}/api/stadeums/allow?${allowQuery(ask!)}`, { method: "POST", headers: { origin: B } })));
  expect(res.status).toBe(303);
  return new URL(res.headers.get("location")!);
}

/** The browser lands back on A's callback, signed in as the person who connected. */
const land = (back: URL, asker: User = ada) => {
  who.user = asker;
  return as(A, () => callbackRoute(new NextRequest(`${A}${back.pathname}${back.search}`)));
};

/** A link to B, allowed there by B's admin: the box's, unless said. */
async function connected({ asker = ada, everyone = true }: Asker = {}) {
  const res = await land(await allowed(bo, { asker, everyone }), asker);
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe(`${A}/me`);
  return db.peerLink.findFirstOrThrow({ where: { origin: B, userId: everyone ? null : asker.id } });
}

describe("connecting another Stadeum", () => {
  it("puts a person token for B's admin in A's strut, and keeps the link and the grant", async () => {
    const back = await allowed();
    expect([...back.searchParams.keys()].sort()).toEqual(["code", "state"]);
    const res = await land(back);
    expect(res.status).toBe(302);

    const peer = fake.state.peers.get("team");
    expect(peer).toEqual({
      id: "team",
      baseUrl: "https://strut.team.example.com",
      token: expect.any(String),
      label: "Example Team",
      description: "The Stadeum at team.example.com",
    });
    const minted = fake.state.personTokens.get(peer!.token!);
    expect(minted?.actor).toBe("bo-b1");
    expect(minted!.exp - Date.now()).toBeGreaterThan(23 * 3_600_000);
    expect(minted!.exp - Date.now()).toBeLessThanOrEqual(24 * 3_600_000);

    const link = await db.peerLink.findFirstOrThrow({ where: { origin: B } });
    expect(link).toMatchObject({ name: "Example Team", peerId: "team", strutUrl: "https://strut.team.example.com", userId: null });
    expect(link.refreshTokenEnc).toMatch(/^v1:/);
    const grant = await db.peerGrant.findFirstOrThrow({ where: { clientOrigin: A } });
    expect(grant).toMatchObject({ userId: bo.id, everyone: true, codeHash: null, codeChallenge: null });
    expect(grant.refreshHash).toBeTruthy();

    // No token rode in a URL: not the browser's, not strut's.
    expect(back.href).not.toContain(peer!.token!);
    for (const r of fake.state.requests) expect(r).not.toContain(peer!.token!);
  });

  it("refuses an address with no Stadeum, this box, one already connected, and a member for everyone", async () => {
    await as(A, async () => {
      expect(await startConnect(ada, "nothing.example.com", true)).toEqual({ ok: false, error: "No Stadeum at nothing.example.com." });
      expect(await startConnect(ada, "bifrost:8181", true)).toEqual({ ok: false, error: "No Stadeum at bifrost:8181." });
      expect(await startConnect(ada, "https://dev.example.com/", true)).toEqual({ ok: false, error: "That's this Stadeum." });
      expect(await startConnect(al, "team.example.com", true)).toEqual({ ok: false, error: "Only an admin can connect for everyone." });
    });
    await connected();
    expect(await as(A, () => startConnect(ada, "team.example.com", true))).toEqual({ ok: false, error: "Already connected." });
    // The box's link is there: a person may still connect their own.
    expect(await as(A, () => startConnect(ada, "team.example.com", false))).toMatchObject({ ok: true });
  });

  it("numbers the peer id when strut has a peer of that name", async () => {
    fake.state.peers.set("team", { id: "team", baseUrl: "https://elsewhere.example.org", token: "theirs" });
    const link = await connected();
    expect(link.peerId).toBe("team-2");
    expect(fake.state.peers.get("team")?.token).toBe("theirs");
  });

  it("names the peer from the address, not the name the other box gives itself", async () => {
    // Every box left unnamed was `org`: two of them must not be told apart by a number alone.
    Object.assign(BOXES[B]!, { STADEUM_ORG_NAME: "org" });
    try {
      const link = await connected();
      expect(link).toMatchObject({ peerId: "team", name: "org" });
      expect(fake.state.peers.get("team")?.description).toBe("The Stadeum at team.example.com");
    } finally {
      Object.assign(BOXES[B]!, { STADEUM_ORG_NAME: "Example Team" });
    }
  });

  it("goes back to the Account page with nothing kept after Cancel", async () => {
    const back = await allowed();
    back.searchParams.delete("code");
    back.searchParams.set("error", "access_denied");
    const res = await land(back);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${A}/me`);
    expect(await db.peerLink.count()).toBe(0);
    expect(fake.state.peers.size).toBe(0);
  });

  it("takes a code once", async () => {
    const back = await allowed();
    await land(back);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const again = await land(back);
    expect(again.status).toBe(502);
    expect(await again.text()).toContain("team.example.com gave no token");
    expect(warn.mock.calls.flat().join(" ")).toContain("invalid_grant");
  });

  it("refuses a state signed for someone else", async () => {
    const back = await allowed();
    who.user = bo;
    const res = await as(A, () => callbackRoute(new NextRequest(`${A}${back.pathname}${back.search}`)));
    expect(res.status).toBe(400);
    expect(await db.peerLink.count()).toBe(0);
  });

  it("lets only an admin allow", async () => {
    const started = await as(A, () => startConnect(ada, "team.example.com", true));
    const ask = await as(B, () => readAllowAsk(new URL((started as { url: string }).url).searchParams));
    who.user = mo;
    const res = await as(B, () => allowRoute(new NextRequest(`${B}/api/stadeums/allow?${allowQuery(ask!)}`, { method: "POST", headers: { origin: B } })));
    expect(res.status).toBe(403);
    expect(await db.peerGrant.count()).toBe(0);
    // And only from B's own page.
    who.user = bo;
    const elsewhere = await as(B, () => allowRoute(new NextRequest(`${B}/api/stadeums/allow?${allowQuery(ask!)}`, { method: "POST", headers: { origin: A } })));
    expect(elsewhere.status).toBe(403);
  });
});

describe("B's token route", () => {
  /** A grant B made at Allow, and its code, without A's half. */
  async function code(now = Date.now()) {
    const challenge = "x".repeat(43);
    const ask = { client: A, redirect: `${A}/api/stadeums/callback`, state: "s", challenge, everyone: true };
    const to = await as(B, () => allow(bo, ask, now));
    return new URL(to!).searchParams.get("code")!;
  }
  const exchange = (c: string, extra: Record<string, string> = {}) =>
    as(B, () =>
      token(new URLSearchParams({ grant_type: "authorization_code", code: c, client_id: A, redirect_uri: `${A}/api/stadeums/callback`, code_verifier: "wrong", ...extra })),
    );

  it("refuses a wrong verifier, and the grant goes", async () => {
    expect(await exchange(await code())).toEqual({ status: 400, body: { error: "invalid_grant" } });
    expect(await db.peerGrant.count()).toBe(0);
    expect(fake.state.personTokens.size).toBe(0);
  });

  it("refuses a code more than a minute old, another box's, and an unknown grant type", async () => {
    expect((await exchange(await code(Date.now() - 61_000))).body).toEqual({ error: "invalid_grant" });
    expect((await exchange(await code(), { client_id: "https://evil.example.org" })).body).toEqual({ error: "invalid_grant" });
    expect(await as(B, () => token(new URLSearchParams({ grant_type: "password", client_id: A })))).toEqual({ status: 400, body: { error: "unsupported_grant_type" } });
  });

  it("answers the well-known document with B's name and strut", async () => {
    const res = await as(B, () => wellKnownRoute());
    expect(await res.json()).toEqual({ name: "Example Team", strut: "https://strut.team.example.com" });
  });

  it("names a box with no org name after its address, never its slug", async () => {
    await as(B, () => {
      delete process.env.STADEUM_ORG_NAME;
      process.env.STADEUM_ORG_SLUG = "org";
      expect(wellKnown().name).toBe("team");
      process.env.AUTH_URL = "https://10.0.0.5";
      expect(wellKnown().name).toBe("Your organisation");
    });
  });
});

describe("renewal and Remove", () => {
  const due = () => db.peerLink.updateMany({ data: { tokenExp: new Date(Date.now() + 3_600_000) } });

  it("renews a token with half its life left, into the same peer record", async () => {
    const link = await connected();
    const first = fake.state.peers.get(link.peerId)!.token!;
    await as(A, () => renewLinks());
    expect(fake.state.peers.get(link.peerId)!.token).toBe(first); // a day left: not yet
    await due();
    await as(A, () => renewLinks());
    const renewed = fake.state.peers.get(link.peerId)!.token!;
    expect(renewed).not.toBe(first);
    expect(fake.state.personTokens.get(renewed)?.actor).toBe("bo-b1");
    const after = await db.peerLink.findUniqueOrThrow({ where: { id: link.id } });
    expect(after.tokenExp.getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);
    expect(after.renewedAt).toBeTruthy();
  });

  it("moves a link named after its box to the id its address gives, at the next upkeep", async () => {
    const link = await connected();
    const before = fake.state.peers.get("team")!;
    fake.state.peers.delete("team");
    fake.state.peers.set("org", { ...before, id: "org" });
    await db.peerLink.update({ where: { id: link.id }, data: { peerId: "org" } });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await as(A, () => renewLinks()); // a day left on its token, but its id is off
    expect(fake.state.peers.has("org")).toBe(false);
    expect(fake.state.peers.get("team")).toMatchObject({ label: "Example Team", description: "The Stadeum at team.example.com" });
    expect(fake.state.personTokens.get(fake.state.peers.get("team")!.token!)?.actor).toBe("bo-b1");
    expect((await db.peerLink.findUniqueOrThrow({ where: { id: link.id } })).peerId).toBe("team");
    expect(info.mock.calls.flat().join(" ")).toContain("@org is @team now");

    const renewed = fake.state.peers.get("team")!.token;
    await as(A, () => renewLinks()); // and then it is left alone until it is due
    expect(fake.state.peers.get("team")!.token).toBe(renewed);
  });

  it("drops the link on A when B removed it, at the next renewal", async () => {
    const link = await connected();
    const grant = await db.peerGrant.findFirstOrThrow();
    await as(B, () => removeGrant(bo.id, grant.id));
    await due();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await as(A, () => renewLinks());
    expect(fake.state.peers.has(link.peerId)).toBe(false);
    expect(await db.peerLink.count()).toBe(0);
  });

  it("ends the grant when the person who allowed is no longer an admin there", async () => {
    await connected();
    await db.user.update({ where: { id: bo.id }, data: { role: "member" } });
    await due();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await as(A, () => renewLinks());
    expect(await db.peerLink.count()).toBe(0);
    expect(await db.peerGrant.count()).toBe(0);
  });

  it("keeps the link when B doesn't answer, and tries again", async () => {
    const link = await connected();
    await due();
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) =>
      new URL(String(input instanceof Request ? input.url : input)).origin === B ? new Response("down", { status: 503 }) : routed(input, init),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await as(A, () => renewLinks());
    expect(await db.peerLink.count()).toBe(1);
    expect(fake.state.peers.has(link.peerId)).toBe(true);
    expect(warn.mock.calls.flat().join(" ")).toContain("not renewed");
  });

  it("removes on A at once, and tells B, which drops the grant", async () => {
    const link = await connected();
    await as(A, () => removeLink(ada, link.id));
    expect(fake.state.peers.has(link.peerId)).toBe(false);
    expect(await db.peerLink.count()).toBe(0);
    expect(await db.peerGrant.count()).toBe(0);
  });

  it("removes a person's grants with the person", async () => {
    await connected();
    await db.user.delete({ where: { id: bo.id } });
    expect(await db.peerGrant.count()).toBe(0);
  });
});

describe("a person's own link", () => {
  /** A's strut: the record for B, and each person's own token on it. */
  const record = (id = "team") => fake.state.peers.get(id);
  const own = (actor: string, id = "team") => fake.state.peerPeople.get(`${id}/${actor}`);

  it("puts a member's own token under their actor, on a record with no box token", async () => {
    const link = await connected({ asker: al, everyone: false });
    expect(link).toMatchObject({ userId: al.id, peerId: "team" });
    expect(record()).toEqual({ id: "team", baseUrl: "https://strut.team.example.com", label: "Example Team", description: "The Stadeum at team.example.com" });
    expect(fake.state.personTokens.get(own("al-a2")!)?.actor).toBe("bo-b1");
    const grant = await db.peerGrant.findFirstOrThrow({ where: { clientOrigin: A } });
    expect(grant.everyone).toBe(false);
    expect(await as(A, () => startConnect(al, "team.example.com", false))).toEqual({ ok: false, error: "Already connected." });
  });

  it("shares the box's peer id, whichever came first, and keeps each kind's token", async () => {
    const box = await connected();
    const boxToken = record()!.token;
    const mine = await connected({ asker: al, everyone: false });
    expect(mine.peerId).toBe(box.peerId);
    expect(record()!.token).toBe(boxToken);
    expect(own("al-a2")).toBeTruthy();
    // On B, two grants for its admin: one of each kind.
    expect(await db.peerGrant.count({ where: { userId: bo.id, refreshHash: { not: null } } })).toBe(2);

    await db.peerLink.delete({ where: { id: box.id } });
    fake.state.peers.set("team", { ...record()!, token: undefined });
    const again = await connected();
    expect(again.peerId).toBe("team");
    expect(record()!.token).toBeTruthy();
    expect(own("al-a2")).toBeTruthy();
  });

  it("keeps two people's own links allowed by one account there", async () => {
    await connected({ asker: ada, everyone: false });
    await connected({ asker: al, everyone: false });
    expect(await db.peerGrant.count({ where: { everyone: false, refreshHash: { not: null } } })).toBe(2);
    await db.peerLink.updateMany({ data: { tokenExp: new Date(Date.now() + 3_600_000) } });
    await as(A, () => renewLinks());
    expect(await db.peerLink.count()).toBe(2);
    expect(own("ada-a1")).toBeTruthy();
    expect(own("al-a2")).toBeTruthy();
  });

  it("renews each kind into its own place", async () => {
    await connected();
    await connected({ asker: al, everyone: false });
    const [boxToken, alToken] = [record()!.token, own("al-a2")];
    await db.peerLink.updateMany({ data: { tokenExp: new Date(Date.now() + 3_600_000) } });
    await as(A, () => renewLinks());
    expect(record()!.token).not.toBe(boxToken);
    expect(own("al-a2")).not.toBe(alToken);
    expect(fake.state.personTokens.get(own("al-a2")!)?.actor).toBe("bo-b1");
  });

  it("drops only the person's token when B ends their grant", async () => {
    await connected();
    await connected({ asker: al, everyone: false });
    await db.peerGrant.deleteMany({ where: { everyone: false } });
    await db.peerLink.updateMany({ data: { tokenExp: new Date(Date.now() + 3_600_000) } });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await as(A, () => renewLinks());
    expect(own("al-a2")).toBeUndefined();
    expect(record()!.token).toBeTruthy();
    expect(await db.peerLink.count()).toBe(1);
  });

  it("removes the box's link and keeps the record for those with their own, until the last goes", async () => {
    const box = await connected();
    const mine = await connected({ asker: al, everyone: false });
    await as(A, () => removeLink(ada, box.id));
    expect(record()).toEqual({ id: "team", baseUrl: "https://strut.team.example.com", label: "Example Team", description: "The Stadeum at team.example.com" });
    expect(own("al-a2")).toBeTruthy();
    expect(await db.peerGrant.count({ where: { everyone: true } })).toBe(0);

    await as(A, () => removeLink(al, mine.id));
    expect(record()).toBeUndefined();
    expect(fake.state.peerPeople.size).toBe(0);
    expect(await db.peerLink.count()).toBe(0);
    expect(await db.peerGrant.count()).toBe(0);
  });

  it("removes a person's own and keeps the box's", async () => {
    await connected();
    const mine = await connected({ asker: al, everyone: false });
    await as(A, () => removeLink(al, mine.id));
    expect(own("al-a2")).toBeUndefined();
    expect(record()!.token).toBeTruthy();
  });

  it("lets the box's link be removed by an admin alone, and a person's own by them alone", async () => {
    const box = await connected();
    const mine = await connected({ asker: al, everyone: false });
    await as(A, () => removeLink(al, box.id));
    await as(A, () => removeLink(ada, mine.id));
    expect(await db.peerLink.count()).toBe(2);
    expect(record()!.token).toBeTruthy();
    expect(own("al-a2")).toBeTruthy();
  });

  it("refuses a member's state for everyone at the callback", async () => {
    const { state } = await as(A, () => signState({ origin: B, actor: al.actor, everyone: true }));
    const res = await land(new URL(`${A}/api/stadeums/callback?code=c&state=${encodeURIComponent(state)}`), al);
    expect(res.status).toBe(403);
    expect(await db.peerLink.count()).toBe(0);
  });

  it("moves the box's link and a person's own together, each token to the new record", async () => {
    await connected();
    await connected({ asker: al, everyone: false });
    // As before ids followed addresses: both on `org`.
    const before = record()!;
    fake.state.peers.delete("team");
    fake.state.peers.set("org", { ...before, id: "org" });
    fake.state.peerPeople.set("org/al-a2", own("al-a2")!);
    fake.state.peerPeople.delete("team/al-a2");
    await db.peerLink.updateMany({ data: { peerId: "org" } });
    vi.spyOn(console, "info").mockImplementation(() => {});

    await as(A, () => renewLinks());
    expect(record("org")).toBeUndefined();
    expect(fake.state.peerPeople.has("org/al-a2")).toBe(false);
    expect(record()).toMatchObject({ label: "Example Team", description: "The Stadeum at team.example.com" });
    expect(fake.state.personTokens.get(record()!.token!)?.actor).toBe("bo-b1");
    expect(fake.state.personTokens.get(own("al-a2")!)?.actor).toBe("bo-b1");
    expect(await db.peerLink.count({ where: { peerId: "team" } })).toBe(2);
  });

  it("takes a person's links out of strut, and off B, when they are removed here", async () => {
    await connected();
    await connected({ asker: al, everyone: false });
    const links = await linksOf(al.id);
    await db.user.delete({ where: { id: al.id } });
    await as(A, () => forgetLinks(links));
    expect(own("al-a2")).toBeUndefined();
    expect(record()!.token).toBeTruthy();
    expect(await db.peerGrant.count({ where: { everyone: false } })).toBe(0);
    expect(await db.peerLink.count()).toBe(1);
  });
});

describe("addresses", () => {
  it("takes https at a DNS name, and nothing on the box's own network", () => {
    expect(asOrigin("team.example.com")).toBe(B);
    expect(asOrigin(" https://team.example.com/ ")).toBe(B);
    expect(asOrigin("Team.Example.com:8443")).toBe("https://team.example.com:8443");
    for (const bad of ["http://team.example.com", "team.example.com/x", "team.example.com?a=1", "10.0.0.1", "[::1]", "strut", "bifrost:8181", "localhost:3001", "ftp://team.example.com", ""]) {
      expect(asOrigin(bad), bad).toBeNull();
    }
  });

  it("takes a local name on plain http in local mode alone", () => {
    process.env.AUTH_URL = "http://a.localhost:3000";
    expect(asOrigin("b.localhost:3001")).toBe("http://b.localhost:3001");
    expect(asOrigin("http://localhost:3001")).toBe("http://localhost:3001");
    expect(asOrigin("team.example.com")).toBe(B);
    expect(asOrigin("http://team.example.com")).toBeNull();
  });

  it("takes a strut address only at the box's host or under it", () => {
    expect(strutOk("https://strut.team.example.com", B)).toBe(true);
    expect(strutOk("https://team.example.com/strut", B)).toBe(true);
    expect(strutOk("https://strut.evil.example.org", B)).toBe(false);
    expect(strutOk("https://xteam.example.com", B)).toBe(false);
    expect(strutOk("http://strut.team.example.com", B)).toBe(false);
    expect(strutOk("http://127.0.0.1:4555/strut", B)).toBe(false);
  });

  it("refuses an ask whose callback is not on the asking origin, or this box's own", async () => {
    const q = (over: Record<string, string>) =>
      new URLSearchParams({ client_id: A, redirect_uri: `${A}/api/stadeums/callback`, state: "s", code_challenge: "x".repeat(43), code_challenge_method: "S256", ...over });
    await as(B, () => {
      expect(readAllowAsk(q({}))).toMatchObject({ client: A, everyone: false });
      expect(readAllowAsk(q({ redirect_uri: "https://evil.example.org/api/stadeums/callback" }))).toBeNull();
      expect(readAllowAsk(q({ redirect_uri: `${A}/elsewhere` }))).toBeNull();
      expect(readAllowAsk(q({ client_id: B, redirect_uri: `${B}/api/stadeums/callback` }))).toBeNull();
      expect(readAllowAsk(q({ code_challenge_method: "plain" }))).toBeNull();
      expect(readAllowAsk(q({ for: "someone" }))).toBeNull();
    });
  });

  it("tells a peer id that follows its address", () => {
    expect(followsAddress("legal-benchmarks", "https://legal-benchmarks.stakwork.ai")).toBe(true);
    expect(followsAddress("legal-benchmarks-2", "https://legal-benchmarks.stakwork.ai")).toBe(true);
    expect(followsAddress("org", "https://legal-benchmarks.stakwork.ai")).toBe(false);
    expect(followsAddress("org-2", "https://legal-benchmarks.stakwork.ai")).toBe(false);
    expect(followsAddress("legal-benchmarks-x", "https://legal-benchmarks.stakwork.ai")).toBe(false);
  });

  it("makes a peer id strut takes", () => {
    expect(slug("Example Team")).toBe("example-team");
    expect(slug("  Équipe — Ops! ")).toBe("equipe-ops");
    expect(slug("***")).toBe("");
  });
});
