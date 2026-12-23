import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  askedScopes,
  connectable,
  connectOffers,
  exchange,
  fromStrut,
  fromTheBox,
  pickSecrets,
  readAsk,
  redirectUri,
  safeReturn,
  signState,
  startUrl,
  STATE_TTL_MS,
  verifyState,
  type Connectable,
} from "./connect";
import { removeGoogleApp, saveGoogleApp } from "./google-app";

const saved = { ...process.env };
const ada = { provider: "github", actor: "ada-c1" };

beforeEach(() => {
  Object.assign(process.env, {
    AUTH_SECRET: "test-auth-secret",
    AUTH_URL: "https://acme.example.com",
    STRUT_PUBLIC_URL: "https://strut.acme.example.com",
    CONNECT_GITHUB_CLIENT_ID: "Iv23.client",
    CONNECT_GITHUB_CLIENT_SECRET: "gh-secret",
  });
});
afterEach(() => {
  process.env = { ...saved };
});

const github = async () => (await connectable("github"))!;
/** A provider shaped like Slack's (plans/software.md §2.1), to show the table's other fields at work. */
const slackLike: Connectable = {
  id: "slack",
  name: "Slack",
  clientId: "s-client",
  clientSecret: "s-secret",
  authorize: "https://slack.example/oauth/v2/authorize",
  token: "https://slack.example/api/oauth.v2.access",
  scopes: ["chat:write", "channels:read", "search:read"],
  params: { team: "T1" },
  secrets: { SLACK_TOKEN: ["authed_user.access_token", "access_token"] },
};

describe("the provider table", () => {
  it("has GitHub only when its client id and secret are both set", async () => {
    expect(await github()).toMatchObject({ id: "github", clientId: "Iv23.client", clientSecret: "gh-secret", scopes: [], secrets: { GITHUB_TOKEN: ["access_token"] }, refresh: "when sent", refused: "bad_refresh_token" });
    delete process.env.CONNECT_GITHUB_CLIENT_SECRET;
    expect(await connectable("github")).toBeUndefined();
    process.env.CONNECT_GITHUB_CLIENT_SECRET = "gh-secret";
    delete process.env.CONNECT_GITHUB_CLIENT_ID;
    expect(await connectable("github")).toBeUndefined();
  });

  it("knows no other provider, nor anything an object has of its own", async () => {
    for (const id of ["slack", "GITHUB", "GOOGLE", "__proto__", "constructor", "toString", ""]) expect(await connectable(id)).toBeUndefined();
  });

  it("has Google only with its connect client set, never with the sign-in's", async () => {
    Object.assign(process.env, { AUTH_GOOGLE_ID: "signin.apps.googleusercontent.com", AUTH_GOOGLE_SECRET: "signin-secret" });
    expect(await connectable("google")).toBeUndefined();
    process.env.CONNECT_GOOGLE_CLIENT_ID = "box.apps.googleusercontent.com";
    expect(await connectable("google")).toBeUndefined();
    process.env.CONNECT_GOOGLE_CLIENT_SECRET = "GOCSPX-box";
    expect(await connectable("google")).toMatchObject({ id: "google", clientId: "box.apps.googleusercontent.com", clientSecret: "GOCSPX-box" });
  });

  it("has Google's two URLs, Gmail's two scopes, a refresh token on every connect, and GOOGLE_TOKEN that refreshes", async () => {
    Object.assign(process.env, { CONNECT_GOOGLE_CLIENT_ID: "box.apps.googleusercontent.com", CONNECT_GOOGLE_CLIENT_SECRET: "GOCSPX-box" });
    const google = (await connectable("google"))!;
    expect(google).toMatchObject({
      name: "Google",
      authorize: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"],
      params: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
      secrets: { GOOGLE_TOKEN: ["access_token"] },
      refresh: "always",
    });
    expect(google.base).toBeUndefined();

    const url = new URL(startUrl(google, { state: "s.t", scopes: google.scopes, install: false }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      response_type: "code",
      client_id: "box.apps.googleusercontent.com",
      redirect_uri: "https://acme.example.com/api/connect/google/callback",
      scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose",
      state: "s.t",
    });
  });

  it("has Google with the box's own app for Gmail in place of .env's, back at its return address, never through the bounce", async () => {
    Object.assign(process.env, {
      CONNECT_GOOGLE_CLIENT_ID: "host.apps.googleusercontent.com",
      CONNECT_GOOGLE_CLIENT_SECRET: "GOCSPX-host",
      STADEUM_SIGNIN_BOUNCE: "https://auth.example.com",
    });
    const own = { clientId: "cabal.apps.googleusercontent.com", clientSecret: "GOCSPX-cabal", returnUrl: "https://oauth.cabal.test", signIn: false, gmail: true };
    try {
      await saveGoogleApp(own);
      const google = (await connectable("google"))!;
      expect(google).toMatchObject({ clientId: own.clientId, clientSecret: "GOCSPX-cabal", returnBase: "https://oauth.cabal.test" });
      const url = new URL(startUrl(google, { state: "acme.s.t", scopes: google.scopes, install: false }));
      expect(url.searchParams.get("redirect_uri")).toBe("https://oauth.cabal.test/api/connect/google/callback");
      expect(url.searchParams.get("client_id")).toBe(own.clientId);
      await saveGoogleApp({ ...own, clientSecret: "", returnUrl: null });
      expect(redirectUri((await connectable("google"))!)).toBe("https://acme.example.com/api/connect/google/callback");
      await saveGoogleApp({ ...own, clientSecret: "", gmail: false, signIn: true });
      expect(await connectable("google")).toMatchObject({ clientId: "host.apps.googleusercontent.com" });
      expect(redirectUri((await connectable("google"))!)).toBe("https://auth.example.com/api/connect/google/callback");
    } finally {
      await removeGoogleApp();
    }
  });

  it("puts both of Google's URLs under CONNECT_GOOGLE_URL, a fake Google's", async () => {
    Object.assign(process.env, { CONNECT_GOOGLE_CLIENT_ID: "c", CONNECT_GOOGLE_CLIENT_SECRET: "s", CONNECT_GOOGLE_URL: "http://127.0.0.1:4555/google" });
    const google = (await connectable("google"))!;
    expect(new URL(startUrl(google, { state: "s.t", scopes: [], install: false })).pathname).toBe("/google/o/oauth2/v2/auth");
    expect(google).toMatchObject({ base: "http://127.0.0.1:4555/google", token: "/token" });
  });

  it("has GitHub's install page only with its slug, and github.com unless CONNECT_GITHUB_URL says otherwise", async () => {
    expect((await github()).install).toBeUndefined();
    expect((await github()).base).toBe("https://github.com");
    process.env.CONNECT_GITHUB_SLUG = "stadeum";
    process.env.CONNECT_GITHUB_URL = "http://127.0.0.1:4555/github/";
    expect(await github()).toMatchObject({ install: "/apps/stadeum/installations/new", base: "http://127.0.0.1:4555/github/" });
  });
});

describe("a host's connect service", () => {
  const SERVICE = { CONNECT_SERVICE_URL: "https://connect.example.com/", CONNECT_SERVICE_ID: "acme-1", CONNECT_SERVICE_SECRET: "its-secret" };
  const s256 = (v: string) => createHash("sha256").update(v).digest("base64url");
  const link = async (id: string, state = "s.t", install = false) => new URL(startUrl((await connectable(id))!, { state, scopes: [], install }));

  it("is the client of every provider, in place of .env's, with none of theirs set", async () => {
    Object.assign(process.env, SERVICE);
    const its = { clientId: "acme-1", clientSecret: "its-secret", returnBase: "https://acme.example.com", service: true };
    expect(await github()).toMatchObject({ ...its, base: "https://connect.example.com/github", token: "/login/oauth/access_token" });
    delete process.env.CONNECT_GITHUB_CLIENT_ID;
    delete process.env.CONNECT_GITHUB_CLIENT_SECRET;
    expect(await github()).toMatchObject(its);
    expect(await connectable("google")).toMatchObject({ ...its, base: "https://connect.example.com/google", token: "/token", refresh: "always" });
    expect((await connectOffers()).map((o) => o.id)).toEqual(["github", "google"]);
    expect(await connectable("slack")).toBeUndefined();
  });

  it("is not used unless its address, the box's id and its secret are all set", async () => {
    const before = await github();
    for (const left of Object.keys(SERVICE)) {
      Object.assign(process.env, SERVICE, { [left]: " " });
      expect(await github(), left).toEqual(before);
      expect(await connectable("google"), left).toBeUndefined();
    }
  });

  it("comes after the box's own Google app", async () => {
    Object.assign(process.env, SERVICE);
    try {
      await saveGoogleApp({ clientId: "org.apps.googleusercontent.com", clientSecret: "GOCSPX-org", returnUrl: null, signIn: false, gmail: true });
      const google = (await connectable("google"))!;
      expect(google).toMatchObject({ clientId: "org.apps.googleusercontent.com", authorize: "https://accounts.google.com/o/oauth2/v2/auth" });
      expect(google.service).toBeUndefined();
      expect((await link("google")).searchParams.has("code_challenge")).toBe(false);
      expect((await github()).service).toBe(true);
    } finally {
      await removeGoogleApp();
    }
  });

  it("gets the box's id and a PKCE challenge, on an install link too, and comes back to the box, never the bounce", async () => {
    Object.assign(process.env, SERVICE, { CONNECT_GITHUB_SLUG: "stadeum", STADEUM_SIGNIN_BOUNCE: "https://auth.example.com" });
    const pkce = { client_id: "acme-1", state: "acme.s.t", code_challenge: expect.stringMatching(/^[\w-]{43}$/), code_challenge_method: "S256" };
    const url = await link("github", "acme.s.t");
    expect(url.origin + url.pathname).toBe("https://connect.example.com/github/login/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({ ...pkce, response_type: "code", redirect_uri: "https://acme.example.com/api/connect/github/callback" });
    const install = await link("github", "acme.s.t", true);
    expect(install.origin + install.pathname).toBe("https://connect.example.com/github/apps/stadeum/installations/new");
    expect(Object.fromEntries(install.searchParams)).toEqual(pkce);
    const google = await link("google", "acme.s.t");
    expect(google.origin + google.pathname).toBe("https://connect.example.com/google/o/oauth2/v2/auth");
    expect(Object.fromEntries(google.searchParams)).toMatchObject({ ...pkce, redirect_uri: "https://acme.example.com/api/connect/google/callback" });
  });

  it("gets, with the code, the verifier of that state's challenge: another for another state or another box", async () => {
    Object.assign(process.env, SERVICE);
    const p = await github();
    const sent = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ access_token: "ghu_1" }));
    try {
      const verifier = async (state: string) => {
        await exchange(p, "code", state);
        return (sent.mock.calls.at(-1)![1]!.body as URLSearchParams).get("code_verifier")!;
      };
      const challenge = async (state: string) => (await link("github", state)).searchParams.get("code_challenge");
      const [a, b] = [await verifier("s.a"), await verifier("s.b")];
      expect(a).toMatch(/^[\w-]{43}$/);
      expect(b).not.toBe(a);
      expect(await challenge("s.a")).toBe(s256(a));
      expect(await challenge("s.b")).toBe(s256(b));
      process.env.AUTH_SECRET = "another-box";
      expect(await verifier("s.a")).not.toBe(a);
    } finally {
      sent.mockRestore();
    }
  });
});

describe("the state", () => {
  it("is <body>.<sig>, and comes back as it was signed", () => {
    const raw = signState({ ...ada, return: "https://acme.example.com/" });
    expect(raw.split(".")).toHaveLength(2);
    const back = verifyState(raw, ada);
    expect(back.ok && back.state).toMatchObject({ ...ada, return: "https://acme.example.com/" });
    expect(back.ok && Object.keys(back.state).sort()).toEqual(["actor", "iat", "nonce", "provider", "return"]);
    expect(back.ok && back.state.nonce).toMatch(/^[\w-]{22}$/);
  });

  it("is new each time, from the same ask", () => {
    const ask = { ...ada, return: "https://acme.example.com/" };
    expect(signState(ask, 1000)).not.toBe(signState(ask, 1000));
  });

  it("lasts an hour", () => {
    const now = Date.now();
    const raw = signState({ ...ada, return: "https://acme.example.com/" }, now);
    expect(verifyState(raw, ada, now + STATE_TTL_MS).ok).toBe(true);
    expect(verifyState(raw, ada, now + STATE_TTL_MS + 1)).toEqual({ ok: false, why: "expired" });
  });

  it("is someone else's when it names another person", () => {
    const raw = signState({ ...ada, return: "https://acme.example.com/" });
    expect(verifyState(raw, { provider: "github", actor: "bob-c2" })).toEqual({ ok: false, why: "someone else" });
  });

  it("is bad when changed, made under another secret, for another provider, or missing", () => {
    const raw = signState({ ...ada, return: "https://acme.example.com/" });
    const [body, sig] = raw.split(".") as [string, string];
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), return: "https://evil.example/" })).toString("base64url");
    const flipped = sig.slice(0, -2) + (sig.endsWith("AA") ? "BB" : "AA");
    for (const bad of [`${forged}.${sig}`, `${body}.${flipped}`, `${body}.`, body, `${body}.${sig}.x`, "", "a.b"]) {
      expect(verifyState(bad, ada)).toEqual({ ok: false, why: "bad" });
    }
    expect(verifyState(null, ada)).toEqual({ ok: false, why: "bad" });
    expect(verifyState(raw, { provider: "slack", actor: "ada-c1" })).toEqual({ ok: false, why: "bad" });
    process.env.AUTH_SECRET = "another-box";
    expect(verifyState(raw, ada)).toEqual({ ok: false, why: "bad" });
  });

  it("refuses to sign without AUTH_SECRET", () => {
    delete process.env.AUTH_SECRET;
    expect(() => signState({ ...ada, return: "https://acme.example.com/" })).toThrow(/AUTH_SECRET/);
  });

  it("has the box's label in front with a bounce, which it takes off again; another box's label is bad", () => {
    process.env.STADEUM_SIGNIN_BOUNCE = "https://auth.example.com";
    const raw = signState({ ...ada, return: "https://acme.example.com/" });
    expect(raw.startsWith("acme.")).toBe(true);
    expect(raw.split(".")).toHaveLength(3);
    expect(verifyState(raw, ada).ok).toBe(true);
    expect(verifyState(raw.replace(/^acme\./, "other."), ada)).toEqual({ ok: false, why: "bad" });
    expect(verifyState(raw.replace(/^acme\./, ""), ada).ok).toBe(true);
    delete process.env.STADEUM_SIGNIN_BOUNCE;
    expect(verifyState(raw, ada)).toEqual({ ok: false, why: "bad" });
  });
});

describe("return", () => {
  it("is a page on stadeum's origin or strut's", () => {
    expect(safeReturn(null)).toBe("https://acme.example.com/");
    expect(safeReturn("")).toBe("https://acme.example.com/");
    expect(safeReturn("/apps/stadeum/github?x=1")).toBe("https://acme.example.com/apps/stadeum/github?x=1");
    expect(safeReturn("https://acme.example.com/packages")).toBe("https://acme.example.com/packages");
    expect(safeReturn("https://strut.acme.example.com/?app=stadeum/github")).toBe("https://strut.acme.example.com/?app=stadeum/github");
  });

  it("is refused anywhere else", () => {
    for (const raw of [
      "https://evil.example/",
      "//evil.example/x",
      "https://acme.example.com.evil.example/",
      "http://acme.example.com/",
      "https://other.example.com/",
      "https://acme.example.com:8443/",
      "javascript:alert(1)",
      "data:text/html,hi",
      `/${"x".repeat(2000)}`,
    ]) {
      expect(safeReturn(raw), raw).toBeNull();
    }
  });
});

describe("what a connect asks for", () => {
  const ask = async (query: string) => readAsk(await github(), new URLSearchParams(query));

  it("is the person's own, back home, with nothing asked", async () => {
    expect(await ask("")).toEqual({ ok: true, ask: { back: "https://acme.example.com/", scopes: [], install: false } });
    expect(await ask("return=/apps/x")).toMatchObject({ ok: true, ask: { back: "https://acme.example.com/apps/x" } });
  });

  it("is always the person's own: a for=box from before the box token went is ignored", async () => {
    expect(await ask("for=box&return=/apps/x")).toEqual(await ask("return=/apps/x"));
  });

  it("comes back only to the box's own origins, and offers no way back otherwise", async () => {
    expect(await ask("return=https%3A%2F%2Fevil.example%2F")).toEqual({ ok: false, status: 400, message: "The page to come back to is not on this site." });
  });

  it("asks for no scope GitHub doesn't list, and installs only with an install page", async () => {
    expect(await ask("scope=repo")).toMatchObject({ ok: false, status: 400, message: "GitHub takes no scope here." });
    expect(await ask("install=1")).toMatchObject({ ok: false, status: 400, message: "GitHub has no install page here." });
    process.env.CONNECT_GITHUB_SLUG = "stadeum";
    expect(await ask("install=1")).toMatchObject({ ok: true, ask: { install: true } });
  });
});

describe("strut, on the refresh route", () => {
  it("is the bearer of CONNECT_TOKEN, and nobody is without it", () => {
    process.env.CONNECT_TOKEN = "connect-secret";
    expect(fromStrut("Bearer connect-secret")).toBe(true);
    for (const h of ["Bearer connect-secreT", "Bearer connect-secret2", "Bearer connect", "bearer connect-secret", "connect-secret", "Bearer ", "", null]) {
      expect(fromStrut(h), String(h)).toBe(false);
    }
    process.env.SHARED_API_TOKEN = "deployment-key";
    expect(fromStrut("Bearer deployment-key")).toBe(false);
    delete process.env.CONNECT_TOKEN;
    expect(fromStrut("Bearer connect-secret")).toBe(false);
    expect(fromStrut("Bearer ")).toBe(false);
  });
});

describe("Continue's origin", () => {
  it("is stadeum's own, never strut's, another box's, another site's or none", () => {
    expect(fromTheBox("https://acme.example.com")).toBe(true);
    for (const origin of ["https://strut.acme.example.com", "https://other.example.com", "https://evil.example", "http://acme.example.com", "null", "", null]) {
      expect(fromTheBox(origin), String(origin)).toBe(false);
    }
  });
});

describe("scopes", () => {
  it("are each one the provider lists, or the ask is refused", async () => {
    expect(askedScopes((await github()), null)).toEqual([]);
    expect(askedScopes((await github()), "")).toEqual([]);
    expect(askedScopes((await github()), "repo")).toBeNull();
    expect(askedScopes(slackLike, "chat:write channels:read,chat:write")).toEqual(["chat:write", "channels:read"]);
    expect(askedScopes(slackLike, "chat:write admin")).toBeNull();
  });
});

describe("where a connect starts", () => {
  it("is GitHub's authorize page, back to the box's own callback", async () => {
    const url = new URL(startUrl((await github()), { state: "s.t", scopes: [], install: false }));
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "Iv23.client",
      redirect_uri: "https://acme.example.com/api/connect/github/callback",
      state: "s.t",
    });
  });

  it("is GitHub's install page with install, carrying the state alone", async () => {
    process.env.CONNECT_GITHUB_SLUG = "stadeum";
    const url = new URL(startUrl((await github()), { state: "s.t", scopes: [], install: true }));
    expect(url.toString()).toBe("https://github.com/apps/stadeum/installations/new?state=s.t");
  });

  it("comes back through the bounce when the box has one", async () => {
    process.env.STADEUM_SIGNIN_BOUNCE = "https://auth.example.com/";
    expect(redirectUri({ id: "github" })).toBe("https://auth.example.com/api/connect/github/callback");
    expect(new URL(startUrl((await github()), { state: "acme.s.t", scopes: [], install: false })).searchParams.get("redirect_uri")).toBe(
      "https://auth.example.com/api/connect/github/callback",
    );
  });

  it("puts a provider's fixed extras and the scopes asked for on", () => {
    const url = new URL(startUrl(slackLike, { state: "s.t", scopes: ["chat:write", "search:read"], install: false }));
    expect(url.searchParams.get("scope")).toBe("chat:write search:read");
    expect(url.searchParams.get("team")).toBe("T1");
    expect(url.searchParams.get("redirect_uri")).toBe("https://acme.example.com/api/connect/slack/callback");
  });
});

describe("the secrets in a token response", () => {
  it("are each entry's first path present", async () => {
    expect(pickSecrets((await github()), { access_token: "ghu_1", token_type: "bearer" })).toEqual({ GITHUB_TOKEN: "ghu_1" });
    expect(pickSecrets(slackLike, { ok: true, access_token: "xoxb-bot", authed_user: { access_token: "xoxp-person" } })).toEqual({ SLACK_TOKEN: "xoxp-person" });
    expect(pickSecrets(slackLike, { ok: true, access_token: "xoxb-bot" })).toEqual({ SLACK_TOKEN: "xoxb-bot" });
  });

  it("are none in an error, an empty value, or something that isn't an object", async () => {
    for (const data of [{ error: "bad_verification_code" }, { ok: false, error: "invalid_code" }, { access_token: "" }, { access_token: 7 }, null, "ghu_1", undefined]) {
      expect(pickSecrets((await github()), data)).toEqual({});
    }
  });
});
