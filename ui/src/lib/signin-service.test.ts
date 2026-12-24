import { createHash, createHmac } from "node:crypto";

import { Auth, skipCSRFCheck } from "@auth/core";
import { exportJWK, exportSPKI, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// next-auth's entry imports next/server, which vitest's node env cannot resolve. What the box takes from it is Auth.js's own, which runs here.
vi.mock("next-auth", async () => {
  const { customFetch } = await import("@auth/core");
  const { AuthError, CredentialsSignin } = await import("@auth/core/errors");
  return { default: () => ({ handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }), AuthError, CredentialsSignin, customFetch };
});
const checkSignIn = vi.fn();
vi.mock("@/lib/signin-check", () => ({ checkSignIn: (...args: unknown[]) => checkSignIn(...args) }));

import { authConfig } from "@/auth";
import type { SignInGoogle } from "@/lib/google-app";

const BOX = "https://acme.example.com";
const CLIENT = "host.apps.googleusercontent.com";
const service = { url: "https://connect.example.com", id: "b1", secret: "its-secret" };
const through: SignInGoogle = { clientId: CLIENT, service };
const s256 = (v: string) => createHash("sha256").update(v).digest("base64url");

// ── Google, and the service ─────────────────────────────────────────────
const google = await generateKeyPair("RS256", { extractable: true });
const other = await generateKeyPair("RS256", { extractable: true });
const rs512 = await generateKeyPair("RS512", { extractable: true });
const jwks = {
  keys: [
    { ...(await exportJWK(google.publicKey)), kid: "g1", alg: "RS256", use: "sig" },
    { ...(await exportJWK(rs512.publicKey)), kid: "g2", use: "sig" }, // Names no algorithm.
  ],
};
const now = () => Math.floor(Date.now() / 1000);
const PAT = { sub: "1077", email: "Pat@Acme.test", email_verified: true, name: "Pat", picture: "https://lh3.googleusercontent.com/a/pat" };

const claims = (nonce: string, more: JWTPayload = {}): JWTPayload => ({ iss: "https://accounts.google.com", aud: CLIENT, azp: CLIENT, iat: now(), exp: now() + 3600, nonce, ...PAT, ...more });
const signed = (payload: JWTPayload, key = google.privateKey, kid = "g1") => new SignJWT(payload).setProtectedHeader({ alg: "RS256", kid }).sign(key);

/** What the service answers a trade with, given the nonce Google was sent: the flow's challenge. */
let answer: (nonce: string) => Promise<Response> | Response;
let trades: URLSearchParams[];
const token = (make: (nonce: string) => unknown) => {
  answer = async (nonce) => Response.json({ id_token: await make(nonce) });
};

let errors: string;
beforeEach(() => {
  process.env.AUTH_URL = BOX;
  trades = [];
  errors = "";
  token((nonce) => signed(claims(nonce)));
  checkSignIn.mockReset().mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation((...args) => {
    const all = (e: unknown): string => (e instanceof Error ? `${e.name} ${e.message} ${JSON.stringify(e)} ${all(e.cause)}` : typeof e === "object" && e ? Object.values(e).map(all).join(" ") : String(e));
    errors += args.map(all).join(" ");
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json(jwks);
    // Google's own provider, for the box that has the client's secret itself.
    if (url.endsWith("/.well-known/openid-configuration")) {
      const iss = "https://accounts.google.com";
      return Response.json({ issuer: iss, authorization_endpoint: `${iss}/authorize`, token_endpoint: "https://oauth2.googleapis.com/token", userinfo_endpoint: `${iss}/me`, jwks_uri: `${iss}/jwks` });
    }
    const form = new URLSearchParams(init?.body as URLSearchParams);
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "a", token_type: "Bearer", expires_in: 3599, id_token: await signed({ ...claims(""), nonce: undefined }) });
    }
    if (url !== `${service.url}/signin/token`) throw new Error(`asked ${url}`);
    trades.push(form);
    return answer(s256(form.get("code_verifier")!));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.AUTH_URL;
});

// ── a browser at the box ────────────────────────────────────────────────
class Browser {
  jar = new Map<string, string>();
  /** The account Auth.js was about to sign in. */
  account?: { provider?: string; id?: string };
  constructor(private app: SignInGoogle = through) {}
  async ask(path: string, method = "GET"): Promise<Response> {
    const config = authConfig(this.app);
    const { signIn } = config.callbacks!;
    config.callbacks!.signIn = (o) => ((this.account = { provider: o.account?.provider, id: o.account?.providerAccountId }), signIn!(o));
    const headers = { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}) };
    const req = new Request(BOX + path, { method, headers, ...(method === "POST" ? { body: "" } : {}) });
    const res = (await Auth(req, { ...config, secret: "s".repeat(32), basePath: "/api/auth", skipCSRFCheck })) as Response;
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split(/=(.*)/s) as [string, string];
      if (v) this.jar.set(k, v);
      else this.jar.delete(k);
    }
    return res;
  }
  start = async () => new URL((await this.ask("/api/auth/signin/google", "POST")).headers.get("location")!);
  /** Back from the service: where the box sends the person. */
  back = async (state: string | null) => (await this.ask(`/api/auth/callback/google?${new URLSearchParams({ code: "sealed", ...(state ? { state } : {}) })}`)).headers.get("location");
  who = async () => ((await (await this.ask("/api/auth/session")).json()) as { user?: { email?: string } } | null)?.user?.email;
}
async function signIn(app?: SignInGoogle) {
  const browser = new Browser(app);
  const link = await browser.start();
  const to = await browser.back(link.searchParams.get("state"));
  return { account: browser.account, link, to, who: await browser.who() };
}

describe("Google sign-in through a host's service", () => {
  it("asks the service, as this box, with PKCE and a state", async () => {
    const { link } = await signIn();
    expect(link.origin + link.pathname).toBe("https://connect.example.com/signin/o/oauth2/v2/auth");
    const q = Object.fromEntries(link.searchParams);
    expect(q).toMatchObject({ client_id: "b1", response_type: "code", scope: "openid email profile", code_challenge_method: "S256", code_challenge: expect.stringMatching(/^[\w-]{43}$/), state: expect.stringMatching(/^[\w.-]{40,3000}$/) });
    expect(link.href).not.toContain("its-secret");
  });

  it("trades the code there, with this box's secret and the sign-in's verifier", async () => {
    const { link, who } = await signIn();
    expect(who).toBe("pat@acme.test");
    expect(trades).toHaveLength(1);
    const { code_verifier, ...form } = Object.fromEntries(trades[0]!);
    expect(form).toMatchObject({ grant_type: "authorization_code", code: "sealed", client_id: "b1", client_secret: "its-secret" });
    expect(s256(code_verifier!)).toBe(link.searchParams.get("code_challenge"));
  });

  it("gives the same person, by the same account, as Google's own provider does", async () => {
    const seen = async (app: SignInGoogle) => {
      checkSignIn.mockClear();
      const { account, to, who } = await signIn(app);
      const [user, ...asked] = checkSignIn.mock.calls[0]!;
      return { account, to, who, user: { ...user, id: "" }, asked };
    };
    const here = await seen(through);
    expect(here).toEqual(await seen({ clientId: CLIENT, clientSecret: "s" }));
    expect(here).toMatchObject({ account: { provider: "google", id: "1077" }, to: BOX, who: "pat@acme.test", asked: ["pat@acme.test", "google"] });
  });

  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const hs256 = async (nonce: string, secret: string) => {
    const body = `${enc({ alg: "HS256", kid: "g1" })}.${enc(claims(nonce))}`;
    return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
  };
  const refused: Array<[string, (nonce: string) => unknown]> = [
    ["signed by another key, under Google's key's name", (n) => signed(claims(n), other.privateKey)],
    ["signed by another key, under its own name", (n) => signed(claims(n), other.privateKey, "o1")],
    ["with its claims changed after", async (n) => (await signed(claims(n))).split(".").map((p, i) => (i === 1 ? enc(claims(n, { email: "boss@acme.test" })) : p)).join(".")],
    ["not signed (alg none)", (n) => `${enc({ alg: "none" })}.${enc(claims(n))}.`],
    ["signed with Google's public key as a password", async (n) => hs256(n, await exportSPKI(google.publicKey))],
    ["signed by Google another way than it does", (n) => new SignJWT(claims(n)).setProtectedHeader({ alg: "RS512", kid: "g2" }).sign(rs512.privateKey)],
    ["for another Google client", (n) => signed(claims(n, { aud: "other.apps.googleusercontent.com" }))],
    ["for this box's id at the service, and not the Google client", (n) => signed(claims(n, { aud: "b1" }))],
    ["for no client", (n) => signed({ ...claims(n), aud: undefined })],
    ["from another issuer", (n) => signed(claims(n, { iss: "https://accounts.example.com" }))],
    ["from no issuer", (n) => signed({ ...claims(n), iss: undefined })],
    ["for another sign-in", () => signed(claims(s256("another sign-in's verifier")))],
    ["for no sign-in in particular", (n) => signed({ ...claims(n), nonce: undefined })],
    ["run out", (n) => signed(claims(n, { iat: now() - 3700, exp: now() - 100 }))],
    ["that never runs out", (n) => signed({ ...claims(n), exp: undefined })],
    ["for nobody", (n) => signed({ ...claims(n), sub: undefined })],
    ["that isn't one", () => "who"],
    ["that isn't text", () => ({ ...PAT })],
    ["that is missing", () => undefined],
  ];
  it.each(refused)("refuses a token %s", async (_, make) => {
    token(make);
    const { to, who } = await signIn();
    expect(who).toBeUndefined();
    expect(to).toBe(`${BOX}/signin?error=Configuration`);
    expect(checkSignIn).not.toHaveBeenCalled();
    expect(trades).toHaveLength(1);
    expect(errors).toMatch(/Google/);
    expect(errors, "whose token it was stays out of the log").not.toMatch(/acme\.test/i);
  });

  it("takes nothing else the service says of the person", async () => {
    answer = () => Response.json({ access_token: "a", token_type: "bearer", who: { ...PAT, email: "boss@acme.test" }, email: "boss@acme.test" });
    expect((await signIn()).who).toBeUndefined();
    answer = async (nonce) => Response.json({ id_token: await signed(claims(nonce)), who: { ...PAT, email: "boss@acme.test" }, access_token: "a" });
    expect((await signIn()).who).toBe("pat@acme.test");
  });

  it("refuses an email Google hasn't verified", async () => {
    for (const email_verified of [false, undefined, "true"]) {
      token((nonce) => signed(claims(nonce, { email_verified })));
      checkSignIn.mockClear().mockResolvedValue(`/signin?error=NoEmail`);
      expect((await signIn()).who).toBeUndefined();
      expect(checkSignIn).toHaveBeenCalledWith(expect.anything(), null, "google");
    }
  });

  it("trades nothing for a browser that didn't start the sign-in, or with another state", async () => {
    const another = new Browser();
    const link = await another.start();
    const pat = new Browser();
    expect(await pat.back(link.searchParams.get("state"))).toBe(`${BOX}/signin?error=Configuration`);
    await pat.start();
    await pat.back(link.searchParams.get("state"));
    await pat.start();
    await pat.back(null);
    expect(await pat.who()).toBeUndefined();
    expect(trades).toEqual([]);
  });

  it("says a sign-in didn't complete when the service stops answering, and the settings are wrong when it refuses this box", async () => {
    const at = async (a: () => Response) => {
      answer = a;
      const { to, who } = await signIn();
      expect(who).toBeUndefined();
      return to;
    };
    const incomplete = `${BOX}/signin?error=OAuthCallbackError`;
    expect(await at(() => { throw new TypeError("fetch failed"); })).toBe(incomplete);
    expect(await at(() => Response.json({ error: "temporarily_unavailable" }, { status: 503 }))).toBe(incomplete);
    expect(await at(() => Response.json({ message: "Too Many Requests" }, { status: 429 }))).toBe(incomplete);
    expect(await at(() => Response.json({ error: "invalid_client" }, { status: 401 }))).toBe(`${BOX}/signin?error=Configuration`);
    expect(await at(() => new Response(null, { status: 302, headers: { location: "https://elsewhere.test" } }))).toBe(`${BOX}/signin?error=Configuration`);
  });
});
