import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FAKE_SERVICE_BOX, startFakeStack, type FakeStack } from "@/test/fake-stack";

import { POST } from "./route";

let fake: FakeStack;
const saved = { ...process.env };
const BOX = "https://acme.example.com";
const CONNECT_TOKEN = "connect-test-secret";
const SEEDED = "1//seeded-refresh-token";
const GITHUB_SEEDED = "ghr_seeded";

beforeAll(async () => {
  fake = await startFakeStack({ token: "deployment-test-key" });
});
afterAll(() => fake.close());
beforeEach(() => {
  Object.assign(process.env, {
    AUTH_URL: BOX,
    SHARED_API_TOKEN: fake.token,
    CONNECT_TOKEN,
    CONNECT_GITHUB_CLIENT_ID: fake.state.github.app.clientId,
    CONNECT_GITHUB_CLIENT_SECRET: fake.state.github.app.clientSecret,
    CONNECT_GITHUB_URL: fake.githubUrl,
    CONNECT_GOOGLE_CLIENT_ID: fake.state.google.client.clientId,
    CONNECT_GOOGLE_CLIENT_SECRET: fake.state.google.client.clientSecret,
    CONNECT_GOOGLE_URL: fake.googleUrl,
  });
  const g = fake.state.google;
  g.refreshTokens.clear();
  g.refreshTokens.set(SEEDED, { clientId: g.client.clientId, scope: "https://www.googleapis.com/auth/gmail.readonly", revoked: false });
  g.tokens.length = 0;
  g.rotate = false;
  g.down = false;
  g.omit = [];
  const gh = fake.state.github;
  gh.refreshTokens.clear();
  gh.refreshTokens.set(GITHUB_SEEDED, { token: "ghu_seeded", used: false });
  gh.tokens = ["ghu_seeded"];
  gh.down = false;
  gh.omit = [];
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

/** Strut's call: its bearer, and a body. */
function refresh(body: unknown = { refresh_token: SEEDED }, { provider = "google", bearer = CONNECT_TOKEN as string | null } = {}) {
  return POST(
    new NextRequest(`http://stadeum-ui:3000/api/connect/${provider}/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ provider }) },
  );
}

const asked = () => fake.state.requests.filter((r) => r === "POST /google/token").length;

describe("POST /api/connect/:provider/refresh", () => {
  it("gives strut, with the right token, a new access token and how long it lasts", async () => {
    const before = asked();
    const res = await refresh();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ access_token: fake.state.google.tokens.at(-1), expires_in: 3599 });
    expect(asked()).toBe(before + 1);
    // Google sends no new refresh token: the one strut holds still works.
    expect(fake.state.google.refreshTokens.get(SEEDED)?.revoked).toBe(false);
  });

  it("passes on a refresh token the provider rotated", async () => {
    fake.state.google.rotate = true;
    const body = (await (await refresh()).json()) as { refresh_token?: string };
    expect(body.refresh_token).toMatch(/^1\/\//);
    expect(body.refresh_token).not.toBe(SEEDED);
    expect(fake.state.google.refreshTokens.get(SEEDED)?.revoked).toBe(true);
    expect((await refresh({ refresh_token: body.refresh_token })).status).toBe(200);
  });

  it("refuses any other bearer with a 401, and never asks the provider", async () => {
    const before = asked();
    for (const bearer of ["wrong", `${CONNECT_TOKEN}x`, CONNECT_TOKEN.slice(0, -1), fake.token, "", null]) {
      const res = await refresh(undefined, { bearer });
      expect(res.status, String(bearer)).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
    expect(asked()).toBe(before);
  });

  it("is a 404 without CONNECT_TOKEN, and for a provider not set up, or one not in the table", async () => {
    expect((await refresh(undefined, { provider: "slack" })).status).toBe(404);
    expect((await refresh(undefined, { provider: "__proto__" })).status).toBe(404);
    delete process.env.CONNECT_GITHUB_CLIENT_SECRET;
    expect((await refresh({ refresh_token: GITHUB_SEEDED }, { provider: "github" })).status).toBe(404);
    expect(fake.state.github.refreshTokens.get(GITHUB_SEEDED)?.used).toBe(false);
    delete process.env.CONNECT_GOOGLE_CLIENT_SECRET;
    expect((await refresh()).status).toBe(404);
    process.env.CONNECT_GOOGLE_CLIENT_SECRET = fake.state.google.client.clientSecret;
    delete process.env.CONNECT_TOKEN;
    expect((await refresh()).status).toBe(404);
    expect((await refresh(undefined, { bearer: null })).status).toBe(404);
  });

  it("is a 400 when the provider refuses the refresh token, and only then: strut deletes the secret on it", async () => {
    fake.state.google.refreshTokens.get(SEEDED)!.revoked = true;
    let res = await refresh();
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_grant" });

    res = await refresh({ refresh_token: "1//never-given" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_grant" });

    // A wrong client secret is no reason to drop anyone's token.
    fake.state.google.refreshTokens.get(SEEDED)!.revoked = false;
    process.env.CONNECT_GOOGLE_CLIENT_SECRET = "not-the-secret";
    res = await refresh();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "invalid_client" });
  });

  it("is a 422 without a refresh token, never a 400, and never asks the provider", async () => {
    const before = asked();
    for (const body of [{}, { refresh_token: "" }, { refresh_token: 7 }, "not json", "null"]) {
      const res = await refresh(body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(await res.json()).toEqual({ error: "refresh_token is required" });
    }
    expect(asked()).toBe(before);
  });

  it("is a 502 when the provider doesn't answer, or answers with no token or no lifetime", async () => {
    fake.state.google.down = true;
    let res = await refresh();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "HTTP 503" });
    fake.state.google.down = false;

    fake.state.google.omit = ["expires_in"];
    res = await refresh();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "no expires_in" });
    fake.state.google.omit = [];

    // Nobody listening where the provider should be.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    process.env.CONNECT_GOOGLE_URL = `http://127.0.0.1:${port}/google`;
    res = await refresh();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "the provider did not answer" });
  });

  it("logs nothing, whatever happens", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    await refresh();
    await refresh({ refresh_token: "1//never-given" });
    await refresh(undefined, { bearer: "wrong" });
    fake.state.google.down = true;
    await refresh();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

/** A renewal of GitHub's: its status and body. */
async function renewGithub(refresh_token = GITHUB_SEEDED) {
  const res = await refresh({ refresh_token }, { provider: "github" });
  return { status: res.status, body: (await res.json()) as { error?: string; access_token?: string; expires_in?: number; refresh_token?: string } };
}

describe("POST /api/connect/github/refresh", () => {
  it("gives strut a new token, how long it lasts and the next refresh token, each good once", async () => {
    let token = GITHUB_SEEDED;
    for (let i = 0; i < 3; i++) {
      const { status, body } = await renewGithub(token);
      expect(status).toBe(200);
      expect(body).toEqual({ access_token: fake.state.github.tokens.at(-1), expires_in: 28800, refresh_token: expect.stringMatching(/^ghr_/) });
      // The token before it stopped working there and then.
      expect(fake.state.github.tokens).toEqual([body.access_token]);
      expect(fake.state.github.refreshTokens.get(token)?.used).toBe(true);
      token = body.refresh_token!;
    }
  });

  it("is a 400 when GitHub refuses the refresh token, though it says so with a 200: the person connects again", async () => {
    expect((await renewGithub()).status).toBe(200);
    for (const token of [GITHUB_SEEDED, "ghr_never-given"]) expect(await renewGithub(token), token).toEqual({ status: 400, body: { error: "bad_refresh_token" } });
  });

  it("is a 502, never the 400 strut deletes the secret on, for anything else", async () => {
    process.env.CONNECT_GITHUB_CLIENT_SECRET = "not-the-secret";
    expect(await renewGithub()).toEqual({ status: 502, body: { error: "incorrect_client_credentials" } });
    process.env.CONNECT_GITHUB_CLIENT_SECRET = fake.state.github.app.clientSecret;

    fake.state.github.down = true;
    expect(await renewGithub()).toEqual({ status: 502, body: { error: "HTTP 503" } });
    fake.state.github.down = false;

    const answers = [
      ...["unsupported_grant_type", "bad_verification_code", "server_error"].map((error) => async () => Response.json({ error })),
      async () => Response.json({ message: "Bad credentials" }, { status: 401 }),
      async () => Promise.reject(new DOMException("timed out", "TimeoutError")),
    ];
    for (const answer of answers) {
      const spy = vi.spyOn(globalThis, "fetch").mockImplementationOnce(answer);
      expect((await renewGithub()).status).toBe(502);
      spy.mockRestore();
    }
    // Nothing above used it up.
    expect((await renewGithub()).status).toBe(200);
  });

  it("takes GitHub's word for it from GitHub alone", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => Response.json({ error: "bad_refresh_token" }));
    expect((await refresh()).status).toBe(502);
  });
});

describe("POST /api/connect/:provider/refresh, through a host's connect service", () => {
  const { id, secret } = FAKE_SERVICE_BOX;
  const SEALED = "sealed-for-this-box";
  beforeEach(() => {
    for (const p of ["GITHUB", "GOOGLE"]) for (const name of ["CLIENT_ID", "CLIENT_SECRET", "URL"]) delete process.env[`CONNECT_${p}_${name}`];
    Object.assign(process.env, { CONNECT_SERVICE_URL: fake.serviceUrl, CONNECT_SERVICE_ID: id, CONNECT_SERVICE_SECRET: secret });
    const sv = fake.state.service;
    sv.down = false;
    sv.sealed.clear();
    sv.sealed.set(SEALED, { box: id, provider: "google", value: SEEDED });
    sv.sealed.set("github-sealed", { box: id, provider: "github", value: GITHUB_SEEDED });
  });
  const renew = async (refresh_token = SEALED) => {
    const res = await refresh({ refresh_token });
    return { status: res.status, body: (await res.json()) as { error?: string; access_token?: string; refresh_token?: string } };
  };

  it("gives strut a new access token for the sealed refresh token", async () => {
    expect(await renew()).toEqual({ status: 200, body: { access_token: fake.state.google.tokens.at(-1), expires_in: 3599 } });
  });

  it("passes on a refresh token the provider rotated, sealed, and it renews", async () => {
    fake.state.google.rotate = true;
    const { body } = await renew();
    expect(fake.state.service.sealed.get(body.refresh_token!)).toMatchObject({ box: id });
    expect((await renew(body.refresh_token)).status).toBe(200);
  });

  it("renews GitHub's too, each refresh token sealed and good once", async () => {
    const { status, body } = await renewGithub("github-sealed");
    expect(status).toBe(200);
    expect(body).toMatchObject({ access_token: fake.state.github.tokens.at(-1), expires_in: 28800 });
    expect(fake.state.service.sealed.get(body.refresh_token!)).toMatchObject({ box: id, provider: "github" });
    expect((await renewGithub(body.refresh_token)).status).toBe(200);

    expect(await renewGithub("github-sealed")).toEqual({ status: 400, body: { error: "bad_refresh_token" } });
    for (const token of [GITHUB_SEEDED, SEALED]) expect(await renewGithub(token), token).toEqual({ status: 400, body: { error: "invalid_grant" } });
  });

  it("keeps GitHub's token when the service or GitHub is down", async () => {
    fake.state.service.down = true;
    expect((await renewGithub("github-sealed")).status).toBe(502);
    fake.state.service.down = false;
    fake.state.github.down = true;
    expect((await renewGithub("github-sealed")).status).toBe(502);
    fake.state.github.down = false;
    expect((await renewGithub("github-sealed")).status).toBe(200);
  });

  it("is a 400 for a token the provider refuses, one sealed for another box, and one never sealed", async () => {
    fake.state.service.sealed.set("for-other", { box: "other", provider: "google", value: SEEDED });
    for (const token of ["for-other", SEEDED]) expect(await renew(token), token).toEqual({ status: 400, body: { error: "invalid_grant" } });
    fake.state.google.refreshTokens.get(SEEDED)!.revoked = true;
    expect(await renew()).toEqual({ status: 400, body: { error: "invalid_grant" } });
  });

  it("is a 502, never the 400 strut deletes the secret on, whatever goes wrong at the service", async () => {
    fake.state.service.down = true;
    expect(await renew()).toEqual({ status: 502, body: { error: "temporarily_unavailable" } });
    fake.state.service.down = false;

    fake.state.google.down = true;
    expect(await renew()).toEqual({ status: 502, body: { error: "HTTP 503" } });
    fake.state.google.down = false;

    process.env.CONNECT_SERVICE_SECRET = "wrong-secret";
    expect(await renew()).toEqual({ status: 502, body: { error: "invalid_client" } });
    process.env.CONNECT_SERVICE_SECRET = secret;

    const box = fake.state.service.boxes.get(id)!;
    fake.state.service.boxes.delete(id);
    expect(await renew()).toEqual({ status: 502, body: { error: "invalid_client" } });
    fake.state.service.boxes.set(id, box);

    // A gateway's own answers, nobody there, and no answer in time.
    const answers = [
      async () => new Response("<h1>Bad Request</h1>", { status: 400 }),
      async () => Response.json({ message: "Too Many Requests" }, { status: 429 }),
      async () => Promise.reject(new TypeError("fetch failed")),
      async () => Promise.reject(new DOMException("timed out", "TimeoutError")),
    ];
    for (const answer of answers) {
      const spy = vi.spyOn(globalThis, "fetch").mockImplementationOnce(answer);
      expect((await renew()).status).toBe(502);
      spy.mockRestore();
    }
    expect((await renew()).status).toBe(200);
  });
});
