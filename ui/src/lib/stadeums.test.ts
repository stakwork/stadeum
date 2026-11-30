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
  removeGrant,
  removeLink,
  renewLinks,
  readAllowAsk,
  slug,
  startConnect,
  strutOk,
  token,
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
  bo = await person("bo@team.example.com", "bo-b1", "admin");
  mo = await person("mo@team.example.com", "mo-b2", "member");
  fake.state.peers.clear();
  fake.state.personTokens.clear();
  fake.state.requests.length = 0;
  who.user = null;
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

/** A's Connect, B's Allow as `allower`: where B sends the browser back to A. */
async function allowed(allower: User = bo): Promise<URL> {
  const started = await as(A, () => startConnect(ada, "team.example.com"));
  if (!started.ok) throw new Error(started.error);
  const page = new URL(started.url);
  expect(page.origin + page.pathname).toBe(`${B}/allow`);
  const ask = await as(B, () => readAllowAsk(page.searchParams));
  expect(ask).toMatchObject({ client: A, redirect: `${A}/api/stadeums/callback`, everyone: true });
  who.user = allower;
  const res = await as(B, () => allowRoute(new NextRequest(`${B}/api/stadeums/allow?${allowQuery(ask!)}`, { method: "POST", headers: { origin: B } })));
  expect(res.status).toBe(303);
  return new URL(res.headers.get("location")!);
}

/** The browser lands back on A's callback, signed in as A's admin. */
const land = (back: URL) => {
  who.user = ada;
  return as(A, () => callbackRoute(new NextRequest(`${A}${back.pathname}${back.search}`)));
};

async function connected() {
  const res = await land(await allowed());
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe(`${A}/me`);
  return (await db.peerLink.findUniqueOrThrow({ where: { origin: B } }))!;
}

describe("connecting another Stadeum", () => {
  it("puts a person token for B's admin in A's strut, and keeps the link and the grant", async () => {
    const back = await allowed();
    expect([...back.searchParams.keys()].sort()).toEqual(["code", "state"]);
    const res = await land(back);
    expect(res.status).toBe(302);

    const peer = fake.state.peers.get("example-team");
    expect(peer).toMatchObject({ baseUrl: "https://strut.team.example.com", label: "Example Team" });
    const minted = fake.state.personTokens.get(peer!.token);
    expect(minted?.actor).toBe("bo-b1");
    expect(minted!.exp - Date.now()).toBeGreaterThan(23 * 3_600_000);
    expect(minted!.exp - Date.now()).toBeLessThanOrEqual(24 * 3_600_000);

    const link = await db.peerLink.findUniqueOrThrow({ where: { origin: B } });
    expect(link).toMatchObject({ name: "Example Team", peerId: "example-team", strutUrl: "https://strut.team.example.com" });
    expect(link.refreshTokenEnc).toMatch(/^v1:/);
    const grant = await db.peerGrant.findFirstOrThrow({ where: { clientOrigin: A } });
    expect(grant).toMatchObject({ userId: bo.id, everyone: true, codeHash: null, codeChallenge: null });
    expect(grant.refreshHash).toBeTruthy();

    // No token rode in a URL: not the browser's, not strut's.
    expect(back.href).not.toContain(peer!.token);
    for (const r of fake.state.requests) expect(r).not.toContain(peer!.token);
  });

  it("refuses an address with no Stadeum, this box, one already connected, and a member", async () => {
    await as(A, async () => {
      expect(await startConnect(ada, "nothing.example.com")).toEqual({ ok: false, error: "No Stadeum at nothing.example.com." });
      expect(await startConnect(ada, "bifrost:8181")).toEqual({ ok: false, error: "No Stadeum at bifrost:8181." });
      expect(await startConnect(ada, "https://dev.example.com/")).toEqual({ ok: false, error: "That's this Stadeum." });
      expect(await startConnect({ ...ada, role: "member" }, "team.example.com")).toMatchObject({ ok: false, error: "Only an admin can connect another Stadeum." });
    });
    await connected();
    expect(await as(A, () => startConnect(ada, "team.example.com"))).toEqual({ ok: false, error: "Already connected." });
  });

  it("numbers the peer id when strut has a peer of that name", async () => {
    fake.state.peers.set("example-team", { id: "example-team", baseUrl: "https://elsewhere.example.org", token: "theirs" });
    const link = await connected();
    expect(link.peerId).toBe("example-team-2");
    expect(fake.state.peers.get("example-team")?.token).toBe("theirs");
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
    const started = await as(A, () => startConnect(ada, "team.example.com"));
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
});

describe("renewal and Remove", () => {
  const due = () => db.peerLink.updateMany({ data: { tokenExp: new Date(Date.now() + 3_600_000) } });

  it("renews a token with half its life left, into the same peer record", async () => {
    const link = await connected();
    const first = fake.state.peers.get(link.peerId)!.token;
    await as(A, () => renewLinks());
    expect(fake.state.peers.get(link.peerId)!.token).toBe(first); // a day left: not yet
    await due();
    await as(A, () => renewLinks());
    const renewed = fake.state.peers.get(link.peerId)!.token;
    expect(renewed).not.toBe(first);
    expect(fake.state.personTokens.get(renewed)?.actor).toBe("bo-b1");
    const after = await db.peerLink.findUniqueOrThrow({ where: { id: link.id } });
    expect(after.tokenExp.getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);
    expect(after.renewedAt).toBeTruthy();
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
    await as(A, () => removeLink(link.id));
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

  it("makes a peer id strut takes", () => {
    expect(slug("Example Team")).toBe("example-team");
    expect(slug("  Équipe — Ops! ")).toBe("equipe-ops");
    expect(slug("***")).toBe("");
  });
});
