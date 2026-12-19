import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

import { checkGoogleIdToken, JWT_BEARER, linkToken, type GoogleKey, type GoogleKeys } from "./app-link";
import { readInput, saveGoogleApp } from "./google-app";

const { POST: tokenRoute } = await import("@/app/api/link/token/route");

const BOX = "https://team.example.com";
const WEB = "web.apps.googleusercontent.com";
const DESKTOP = "desktop.apps.googleusercontent.com";
const NOW = Date.UTC(2026, 11, 12, 12);

/** A Google-like signer: a key pair, and the key set it publishes. */
function signer(kid: string) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: "jwk" }) as GoogleKey), kid, alg: "RS256", use: "sig" };
  return { kid, privateKey, jwk };
}
const google = signer("g1");
const other = signer("x1");

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** An ID token as Google signs one, with `claims` over the defaults. */
function idToken(claims: Record<string, unknown> = {}, key: { kid: string; privateKey: KeyObject } = google) {
  const head = b64({ alg: "RS256", kid: key.kid, typ: "JWT" });
  const body = b64({
    iss: "https://accounts.google.com",
    aud: WEB,
    sub: "1234",
    email: "pat@example.com",
    email_verified: true,
    name: "Pat",
    iat: Math.floor(NOW / 1000) - 10,
    exp: Math.floor(NOW / 1000) + 3600,
    ...claims,
  });
  return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key.privateKey).toString("base64url")}`;
}

const keys: GoogleKeys = async () => [google.jwk];
const form = (assertion: string, grantType = JWT_BEARER) => new URLSearchParams({ grant_type: grantType, assertion });
const link = (assertion: string, k: GoogleKeys = keys) => linkToken(form(assertion), k, NOW);

let fake: FakeStack;
const saved = { ...process.env };

beforeAll(async () => {
  fake = await startFakeStack({ token: "app-link-test-token" });
});
afterAll(() => fake.close());
beforeEach(async () => {
  Object.assign(process.env, {
    AUTH_SECRET: "test-auth-secret",
    AUTH_URL: BOX,
    STRUT_URL: fake.strutUrl,
    STRUT_PUBLIC_URL: "https://strut.team.example.com",
    SHARED_API_TOKEN: fake.token,
    STADEUM_ORG_NAME: "Example Team",
    AUTH_GOOGLE_ID: WEB,
    AUTH_GOOGLE_SECRET: "GOCSPX-web",
  });
  delete process.env["STADEUM_ADMIN_EMAIL"];
  await db.googleApp.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  // Someone is here already, so the first link never makes an admin.
  await db.user.create({ data: { email: "ada@example.com", actor: "ada-1", role: "admin" } });
  fake.state.personTokens.clear();
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

describe("an app's link from its Google sign-in", () => {
  it("links an invited person with no screen: a day's person token for this box's strut, its name and its address", async () => {
    await db.invite.create({ data: { email: "pat@example.com", role: "member" } });
    const out = await link(idToken());
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ token_type: "Bearer", expires_in: expect.any(Number), name: "Example Team", strut: "https://strut.team.example.com" });
    const pat = await db.user.findUniqueOrThrow({ where: { email: "pat@example.com" } });
    expect([pat.role, pat.name]).toEqual(["member", "Pat"]);
    expect((await db.invite.findUniqueOrThrow({ where: { email: "pat@example.com" } })).acceptedAt).not.toBeNull();
    expect([...fake.state.personTokens.values()].map((t) => t.actor)).toEqual([pat.actor]);
    // Renewing is the same call with a fresh token, for as long as they are here.
    const fresh = await linkToken(form(idToken({ iat: Math.floor(NOW / 1000) + 3000, exp: Math.floor(NOW / 1000) + 7200 })), keys, NOW + 3_000_000);
    expect(fresh.status).toBe(200);
    await db.user.delete({ where: { id: pat.id } });
    expect((await link(idToken())).body).toMatchObject({ error: "access_denied" });
  });

  it("refuses someone sign-in would not let in", async () => {
    const out = await link(idToken({ email: "stranger@example.com" }));
    expect(out).toEqual({ status: 403, body: { error: "access_denied", error_description: "not invited" } });
    expect(await db.user.findUnique({ where: { email: "stranger@example.com" } })).toBeNull();
    expect(fake.state.personTokens.size).toBe(0);
  });

  it("takes another client of the box's own Google project only once an admin lists it", async () => {
    await db.user.create({ data: { email: "pat@example.com", actor: "pat-2", role: "member" } });
    const desktop = idToken({ aud: DESKTOP });
    expect((await link(desktop)).body).toEqual({ error: "invalid_grant", error_description: "for another app" });
    const fd = new FormData();
    for (const [k, v] of Object.entries({ clientId: WEB, clientSecret: "GOCSPX-own", returnUrl: "", signIn: "on", appClientIds: `${DESKTOP}, ${WEB}` })) fd.set(k, v);
    const read = readInput(fd, false);
    if (!read.ok) throw new Error(read.error);
    expect(read.input.appClientIds).toEqual([DESKTOP]);
    await saveGoogleApp(read.input);
    expect((await link(desktop)).status).toBe(200);
    fd.set("appClientIds", "not-a-client");
    expect(readInput(fd, true)).toEqual({ ok: false, error: "Each other client ID ends in .apps.googleusercontent.com." });
  });

  it("refuses a token Google didn't sign, another issuer's, an expired one, and one with no verified email", async () => {
    await db.user.create({ data: { email: "pat@example.com", actor: "pat-2", role: "member" } });
    const why = async (token: string) => (await link(token)).body["error_description"];
    expect(await why(idToken({}, other))).toBe("not signed by Google");
    expect(await why(`${idToken().split(".").slice(0, 2).join(".")}.${"A".repeat(342)}`)).toBe("not signed by Google");
    expect(await why(idToken({ iss: "https://evil.example.com" }))).toBe("not Google's");
    expect(await why(idToken({ exp: Math.floor(NOW / 1000) - 120 }))).toBe("expired");
    expect(await why(idToken({ email_verified: false }))).toBe("no verified email");
    expect(await why("not.a.token")).toBe("not a token");
    expect((await linkToken(form(idToken(), "authorization_code"), keys, NOW)).body).toEqual({ error: "unsupported_grant_type" });
    expect(fake.state.personTokens.size).toBe(0);
  });

  it("reads Google's keys again for one it rotated in", async () => {
    const seen: boolean[] = [];
    const rotated: GoogleKeys = async (fresh) => {
      seen.push(fresh);
      return fresh ? [google.jwk] : [other.jwk];
    };
    expect(await checkGoogleIdToken(idToken(), new Set([WEB]), rotated, NOW)).toEqual({ email: "pat@example.com", name: "Pat" });
    expect(seen).toEqual([false, true]);
  });

  it("answers on POST /api/link/token, never cached", async () => {
    await db.user.create({ data: { email: "pat@example.com", actor: "pat-2", role: "member" } });
    const res = await tokenRoute(new NextRequest(`${BOX}/api/link/token`, { method: "POST", body: new URLSearchParams({ grant_type: JWT_BEARER, assertion: "x.y.z" }) }));
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
