import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { signState } from "@/lib/connect";
import { FAKE_SERVICE_BOX, startFakeStack, type FakeStack } from "@/test/fake-stack";

const who = vi.hoisted(() => ({ user: null as null | { actor: string; role: string } }));
vi.mock("@/lib/session", () => ({ currentUser: async () => who.user }));

const { POST: start } = await import("../route");
const { GET: callback } = await import("./route");

let fake: FakeStack;
const saved = { ...process.env };
const BOX = "https://acme.example.com";
const params = Promise.resolve({ provider: "github" });

beforeAll(async () => {
  fake = await startFakeStack({
    token: "connect-test-token",
    github: { callbackUrl: `${BOX}/api/connect/github/callback` },
    google: { callbackUrl: `${BOX}/api/connect/google/callback` },
    service: { origin: BOX },
  });
  fake.state.service.boxes.set("other", { id: "other", secret: "other-secret", origin: "https://other.example.com" });
});
afterAll(() => fake.close());
beforeEach(() => {
  Object.assign(process.env, {
    AUTH_SECRET: "test-auth-secret",
    AUTH_URL: BOX,
    STRUT_PUBLIC_URL: "https://strut.acme.example.com",
    STRUT_URL: fake.strutUrl,
    SHARED_API_TOKEN: fake.token,
    CONNECT_GITHUB_CLIENT_ID: fake.state.github.app.clientId,
    CONNECT_GITHUB_CLIENT_SECRET: fake.state.github.app.clientSecret,
    CONNECT_GITHUB_SLUG: fake.state.github.app.slug,
    CONNECT_GITHUB_URL: fake.githubUrl,
    CONNECT_GOOGLE_CLIENT_ID: fake.state.google.client.clientId,
    CONNECT_GOOGLE_CLIENT_SECRET: fake.state.google.client.clientSecret,
    CONNECT_GOOGLE_URL: fake.googleUrl,
  });
  who.user = { actor: "ada-c1", role: "member" };
  fake.state.secrets.clear();
  fake.state.secretRefresh.clear();
  fake.state.google.omit = [];
  fake.state.github.omit = [];
  fake.state.github.app.expires = false;
  fake.state.deploymentSecrets.clear();
  fake.state.github.app.callbackUrl = `${BOX}/api/connect/github/callback`;
  fake.state.down.strut = false;
  fake.state.service.down = false;
  fake.state.service.sealed.clear();
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

const unescape = (s: string) => s.replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)));

/** The confirm page's Continue, then the person clicks the fake GitHub's button: where GitHub sends the browser back. */
async function authorize(query: string, button: "go" | "cancel" = "go"): Promise<URL> {
  const started = await start(new NextRequest(`${BOX}/api/connect/github${query}`, { method: "POST", headers: { origin: BOX } }), { params });
  expect(started.status).toBe(303);
  const page = await (await fetch(started.headers.get("location")!)).text();
  const links = [...page.matchAll(/<a (class="go" )?href="([^"]+)"/g)].map((m) => unescape(m[2]!));
  return new URL(button === "go" ? links[0]! : links[1]!);
}

/** GitHub's redirect, as it lands on the box (through the bounce or not). */
const land = (back: URL) => callback(new NextRequest(`${BOX}${back.pathname}${back.search}`), { params });

const GMAIL = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"];
const google = Promise.resolve({ provider: "google" });

/** The same for Google, asking for Gmail's two scopes: where Google sends the browser back once the person allows it. */
async function allowGoogle(query = ""): Promise<URL> {
  const ask = `?scope=${encodeURIComponent(GMAIL.join(" "))}${query ? `&${query.slice(1)}` : ""}`;
  const started = await start(new NextRequest(`${BOX}/api/connect/google${ask}`, { method: "POST", headers: { origin: BOX } }), { params: google });
  expect(started.status).toBe(303);
  const page = await (await fetch(started.headers.get("location")!)).text();
  return new URL(unescape(page.match(/<a class="go" href="([^"]+)"/)![1]!));
}

const landGoogle = (back: URL) => callback(new NextRequest(`${BOX}${back.pathname}${back.search}`), { params: google });

describe("GET /api/connect/:provider/callback", () => {
  it("trades the code and gives strut the person's GITHUB_TOKEN, then goes back", async () => {
    const res = await land(await authorize("?return=/apps/stadeum/github"));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${BOX}/apps/stadeum/github`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect([...fake.state.secrets]).toEqual([["ada-c1/GITHUB_TOKEN", fake.state.github.tokens.at(-1)]]);
    expect(fake.state.deploymentSecrets.size).toBe(0);
    expect(fake.state.requests).toContain("PUT /strut/actors/ada-c1/secrets/GITHUB_TOKEN");
    // The App's expiry is off: strut gets the value alone.
    expect(fake.state.secretRefresh.size).toBe(0);
  });

  it("gives strut a GitHub token that expires with its expiry, its refresh token and the provider, from an install too", async () => {
    fake.state.github.app.expires = true;
    for (const query of ["", "?install=1"]) {
      fake.state.secretRefresh.clear();
      expect((await land(await authorize(query))).status).toBe(302);
      expect([...fake.state.secrets]).toEqual([["ada-c1/GITHUB_TOKEN", fake.state.github.tokens.at(-1)]]);
      const refresh = fake.state.secretRefresh.get("ada-c1/GITHUB_TOKEN");
      expect(refresh).toEqual({ expires_in: 28800, refresh_token: expect.stringMatching(/^ghr_/), provider: "github" });
      expect(fake.state.github.refreshTokens.get(refresh!.refresh_token)).toEqual({ token: fake.state.github.tokens.at(-1), used: false });
    }
  });

  it("drops the refresh strut held when a GitHub token that lasts takes its place", async () => {
    fake.state.github.app.expires = true;
    await land(await authorize(""));
    expect(fake.state.secretRefresh.size).toBe(1);
    fake.state.github.app.expires = false;
    await land(await authorize(""));
    expect(fake.state.secrets.get("ada-c1/GITHUB_TOKEN")).toBe(fake.state.github.tokens.at(-1));
    expect(fake.state.secretRefresh.size).toBe(0);
  });

  it("is a failure when GitHub gives an expiry with no refresh token, or the other way round, and strut gets nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fake.state.github.app.expires = true;
    for (const left of ["refresh_token", "expires_in"] as const) {
      fake.state.github.omit = [left];
      const res = await land(await authorize(""));
      expect(res.status, left).toBe(502);
      expect(await res.text()).toContain(`no ${left}`);
      expect(fake.state.secrets.size).toBe(0);
    }
    const logged = warn.mock.calls.flat().join(" ");
    for (const token of [...fake.state.github.tokens, ...fake.state.github.refreshTokens.keys()]) expect(logged).not.toContain(token);
  });

  it("gives strut a Google token with its expiry, its refresh token and the provider, so strut can refresh it", async () => {
    const res = await landGoogle(await allowGoogle("?return=/apps"));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${BOX}/apps`);
    expect([...fake.state.secrets]).toEqual([["ada-c1/GOOGLE_TOKEN", fake.state.google.tokens.at(-1)]]);
    const refresh = fake.state.secretRefresh.get("ada-c1/GOOGLE_TOKEN");
    expect(refresh).toEqual({ expires_in: 3599, refresh_token: expect.stringMatching(/^1\/\//), provider: "google" });
    expect(fake.state.google.refreshTokens.get(refresh!.refresh_token)).toMatchObject({ scope: GMAIL.join(" "), revoked: false });
  });

  it("is a failure when Google gives no refresh token or no expiry, and strut gets nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const left of ["refresh_token", "expires_in"] as const) {
      fake.state.google.omit = [left];
      const res = await landGoogle(await allowGoogle());
      expect(res.status, left).toBe(502);
      expect(await res.text()).toContain(`no ${left}`);
      expect(fake.state.secrets.size).toBe(0);
    }
    const logged = warn.mock.calls.flat().join(" ");
    for (const token of fake.state.google.tokens) expect(logged).not.toContain(token);
  });

  it("gives an admin's token to strut as their own, and a for=box link writes nothing to the deployment", async () => {
    who.user = { actor: "root-a1", role: "admin" };
    const deploymentWrites = () => fake.state.requests.filter((r) => r.startsWith("PUT /strut/secrets/")).length;
    const before = deploymentWrites();
    const res = await land(await authorize("?for=box&return=" + encodeURIComponent("https://strut.acme.example.com/?app=stadeum/github")));
    expect(res.headers.get("location")).toBe("https://strut.acme.example.com/?app=stadeum/github");
    expect([...fake.state.secrets]).toEqual([["root-a1/GITHUB_TOKEN", fake.state.github.tokens.at(-1)]]);
    expect(fake.state.deploymentSecrets.size).toBe(0);
    expect(deploymentWrites()).toBe(before);
  });

  it("takes an install's return as a connect, and ignores its installation_id", async () => {
    const back = await authorize("?install=1");
    expect(back.searchParams.get("installation_id")).toBe("4242");
    const res = await land(back);
    expect(res.headers.get("location")).toBe(`${BOX}/`);
    expect(fake.state.secrets.get("ada-c1/GITHUB_TOKEN")).toBe(fake.state.github.tokens.at(-1));
  });

  it("refuses the same return twice: the code is spent", async () => {
    const back = await authorize("");
    expect((await land(back)).status).toBe(302);
    const first = fake.state.secrets.get("ada-c1/GITHUB_TOKEN");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const again = await land(back);
    expect(again.status).toBe(502);
    expect(await again.text()).toContain("bad_verification_code");
    expect(fake.state.secrets.get("ada-c1/GITHUB_TOKEN")).toBe(first);
  });

  it("refuses an altered state, another person's, and an expired one, before trading the code", async () => {
    const back = await authorize("");
    const trades = () => fake.state.requests.filter((r) => r === "POST /github/login/oauth/access_token").length;
    const before = trades();
    const state = back.searchParams.get("state")!;
    const altered = new URL(back);
    altered.searchParams.set("state", `${state.slice(0, -3)}AAA`);
    expect((await land(altered)).status).toBe(400);

    who.user = { actor: "bob-c2", role: "member" };
    const res = await land(back);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("someone else");
    who.user = { actor: "ada-c1", role: "member" };

    const old = new URL(back);
    old.searchParams.set("state", signState({ provider: "github", actor: "ada-c1", return: `${BOX}/` }, Date.now() - 61 * 60_000));
    const stale = await land(old);
    expect(stale.status).toBe(400);
    expect(await stale.text()).toContain("more than an hour old");

    const none = new URL(back);
    none.searchParams.delete("state");
    expect((await land(none)).status).toBe(400);

    expect(trades()).toBe(before);
    // The code was never spent: the right person, with the state as it came, still connects.
    expect((await land(back)).status).toBe(302);
    expect(fake.state.secrets.has("ada-c1/GITHUB_TOKEN")).toBe(true);
  });

  it("needs a signed-in person", async () => {
    const back = await authorize("");
    who.user = null;
    expect((await land(back)).status).toBe(401);
  });

  it("says so, with a way back, when the person cancels on GitHub", async () => {
    const res = await land(await authorize("?return=/packages", "cancel"));
    expect(res.status).toBe(400);
    const page = await res.text();
    expect(page).toContain("access_denied");
    expect(page).toContain(`href="${BOX}/packages"`);
    expect(fake.state.secrets.size).toBe(0);
  });

  it("is a failure when the token URL gives no token, and logs neither the code nor any secret", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const back = await authorize("");
    process.env.CONNECT_GITHUB_CLIENT_SECRET = "wrong-secret";
    const res = await land(back);
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("incorrect_client_credentials");
    expect(fake.state.secrets.size).toBe(0);
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("incorrect_client_credentials");
    expect(logged).not.toContain(back.searchParams.get("code")!);
    expect(logged).not.toContain("wrong-secret");
  });

  it("is a failure when strut doesn't keep the token, and never logs it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const back = await authorize("");
    fake.state.down.strut = true;
    const res = await land(back);
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("The token couldn’t be saved");
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).not.toContain(fake.state.github.tokens.at(-1)!);
    expect(logged).not.toContain(back.searchParams.get("code")!);
  });

  it("comes back through the bounce: the bounce's callback, and the label taken off the state", async () => {
    process.env.STADEUM_SIGNIN_BOUNCE = "https://auth.example.com";
    fake.state.github.app.callbackUrl = "https://auth.example.com/api/connect/github/callback";
    const back = await authorize("?return=/apps");
    expect(back.origin + back.pathname).toBe("https://auth.example.com/api/connect/github/callback");
    expect(back.searchParams.get("state")).toMatch(/^acme\./);
    // The bounce redirects to https://acme.<domain> with the path and query unchanged.
    const res = await land(back);
    expect(res.headers.get("location")).toBe(`${BOX}/apps`);
    expect(fake.state.secrets.get("ada-c1/GITHUB_TOKEN")).toBe(fake.state.github.tokens.at(-1));
  });

  it("sends the provider's token URL the code, the redirect URI and the client, and nothing of a host's service", async () => {
    const sent = vi.spyOn(globalThis, "fetch");
    for (const [provider, connect] of [["github", async () => land(await authorize(""))], ["google", async () => landGoogle(await allowGoogle())]] as const) {
      sent.mockClear();
      expect((await connect()).status, provider).toBe(302);
      const [, init] = sent.mock.calls.find(([, i]) => i?.method === "POST")!;
      expect([...(init!.body as URLSearchParams).keys()].sort(), provider).toEqual(["client_id", "client_secret", "code", "grant_type", "redirect_uri"]);
    }
  });

  it("is a 404 when the provider's client isn't set", async () => {
    delete process.env.CONNECT_GITHUB_CLIENT_ID;
    expect((await land(new URL(`${BOX}/api/connect/github/callback?code=x&state=y`))).status).toBe(404);
  });
});

describe("GET /api/connect/:provider/callback, through a host's connect service", () => {
  const { id, secret } = FAKE_SERVICE_BOX;
  beforeEach(() => {
    for (const name of Object.keys(process.env)) if (/^CONNECT_(GITHUB|GOOGLE)_(CLIENT|URL)/.test(name)) delete process.env[name];
    Object.assign(process.env, { CONNECT_SERVICE_URL: fake.serviceUrl, CONNECT_SERVICE_ID: id, CONNECT_SERVICE_SECRET: secret, STADEUM_SIGNIN_BOUNCE: "https://auth.example.com" });
  });
  const tradedAtGithub = () => fake.state.requests.filter((r) => r === "POST /github/login/oauth/access_token").length;
  const warns = () => vi.spyOn(console, "warn").mockImplementation(() => {});
  /** `state`'s return, with `code`'s code in it. */
  const swapped = (state: URL, code: URL) => {
    const url = new URL(state);
    url.searchParams.set("code", code.searchParams.get("code")!);
    return url;
  };

  it("connects GitHub, back at the box itself whatever its bounce", async () => {
    const back = await authorize("?return=/apps");
    expect(back.origin + back.pathname).toBe(`${BOX}/api/connect/github/callback`);
    const res = await land(back);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${BOX}/apps`);
    expect([...fake.state.secrets]).toEqual([["ada-c1/GITHUB_TOKEN", fake.state.github.tokens.at(-1)]]);
    expect(fake.state.secretRefresh.size).toBe(0);
  });

  it("connects GitHub from an install", async () => {
    expect((await land(await authorize("?install=1"))).status).toBe(302);
    expect(fake.state.secrets.get("ada-c1/GITHUB_TOKEN")).toBe(fake.state.github.tokens.at(-1));
  });

  it("connects GitHub with tokens that expire, and strut gets the refresh token as the service sealed it", async () => {
    fake.state.github.app.expires = true;
    expect((await land(await authorize(""))).status).toBe(302);
    expect(fake.state.secrets.get("ada-c1/GITHUB_TOKEN")).toBe(fake.state.github.tokens.at(-1));
    const refresh = fake.state.secretRefresh.get("ada-c1/GITHUB_TOKEN")!;
    expect(refresh).toMatchObject({ expires_in: 28800, provider: "github" });
    expect(fake.state.github.refreshTokens.has(refresh.refresh_token)).toBe(false);
    expect(fake.state.service.sealed.get(refresh.refresh_token)).toMatchObject({ box: id, provider: "github" });
  });

  it("connects Gmail, and strut gets the refresh token as the service sealed it", async () => {
    expect((await landGoogle(await allowGoogle())).status).toBe(302);
    expect(fake.state.secrets.get("ada-c1/GOOGLE_TOKEN")).toBe(fake.state.google.tokens.at(-1));
    const refresh = fake.state.secretRefresh.get("ada-c1/GOOGLE_TOKEN")!;
    expect(refresh).toMatchObject({ expires_in: 3599, provider: "google" });
    expect(fake.state.google.refreshTokens.has(refresh.refresh_token)).toBe(false);
    expect(fake.state.service.sealed.get(refresh.refresh_token)).toMatchObject({ box: id, provider: "google" });
  });

  it("refuses the same return twice: the code is spent", async () => {
    warns();
    const back = await authorize("");
    expect((await land(back)).status).toBe(302);
    const first = fake.state.secrets.get("ada-c1/GITHUB_TOKEN");
    expect((await land(back)).status).toBe(502);
    expect(fake.state.secrets.get("ada-c1/GITHUB_TOKEN")).toBe(first);
  });

  it("refuses an altered state, another person's, an expired one or none, before asking the service", async () => {
    const back = await authorize("");
    const asked = fake.state.requests.length;
    const state = back.searchParams.get("state")!;
    const old = signState({ provider: "github", actor: "ada-c1", return: `${BOX}/` }, Date.now() - 61 * 60_000);
    for (const bad of [`${state.slice(0, -3)}AAA`, old, ""]) {
      const url = new URL(back);
      url.searchParams.set("state", bad);
      expect((await land(url)).status, bad).toBe(400);
    }
    who.user = { actor: "bob-c2", role: "member" };
    expect((await land(back)).status).toBe(400);
    expect(fake.state.requests.length).toBe(asked);
    expect(fake.state.secrets.size).toBe(0);
  });

  it("refuses a code from another connect, the same person's or another's, and spends neither", async () => {
    const warn = warns();
    const [first, second] = [await authorize(""), await authorize("")];
    who.user = { actor: "bob-c2", role: "member" };
    const bobs = await authorize("");
    who.user = { actor: "ada-c1", role: "member" };
    const before = tradedAtGithub();
    for (const url of [swapped(first, second), swapped(first, bobs)]) {
      const res = await land(url);
      expect(res.status).toBe(502);
      expect(await res.text()).toContain("invalid_grant");
    }
    expect(tradedAtGithub()).toBe(before);
    expect(fake.state.secrets.size).toBe(0);
    expect((await land(first)).status).toBe(302);
    expect(warn.mock.calls.flat().join(" ")).not.toContain(second.searchParams.get("code")!);
  });

  it("refuses a code made for another box, and one that never went through the service", async () => {
    warns();
    const back = await authorize("");
    const ours = back.searchParams.get("code")!;
    const { value, challenge } = fake.state.service.sealed.get(ours)!;
    fake.state.service.sealed.set("for-other", { box: "other", provider: "github", challenge, value });
    for (const code of ["for-other", value]) {
      const url = new URL(back);
      url.searchParams.set("code", code);
      expect((await land(url)).status, code).toBe(502);
    }
    expect(fake.state.secrets.size).toBe(0);
  });

  it("says so, with a way back, when the service is down, or doesn't know the box; and keeps the token there was", async () => {
    const warn = warns();
    expect((await land(await authorize(""))).status).toBe(302);
    const first = fake.state.secrets.get("ada-c1/GITHUB_TOKEN");
    const back = await authorize("?return=/packages");

    fake.state.service.down = true;
    let page = await (await land(back)).text();
    expect(page).toContain("Connect again");
    expect(page).toContain(`href="${BOX}/packages"`);
    fake.state.service.down = false;

    process.env.CONNECT_SERVICE_SECRET = "wrong-secret";
    page = await (await land(back)).text();
    expect(page).toContain("invalid_client");
    process.env.CONNECT_SERVICE_SECRET = secret;

    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("fetch failed"));
    const res = await land(back);
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("Try again");

    expect(fake.state.secrets.get("ada-c1/GITHUB_TOKEN")).toBe(first);
    const logged = warn.mock.calls.flat().join(" ");
    for (const hidden of [back.searchParams.get("code")!, secret, "wrong-secret"]) expect(logged).not.toContain(hidden);
    // Nothing was spent meanwhile: the same return still connects.
    expect((await land(back)).status).toBe(302);
  });
});
