import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { accountChallenge } from "@/lib/strut/client";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

const who = vi.hoisted(() => ({ user: null as null | { actor: string } }));
vi.mock("@/lib/session", () => ({ currentUser: async () => who.user }));

const { GET } = await import("./route");

const KEY_A = `02${"a1".repeat(32)}`;
const KEY_B = `03${"b2".repeat(32)}`;

let fake: FakeStack;
const saved = { ...process.env };

beforeAll(async () => {
  fake = await startFakeStack({ token: "me-sphinx-test-token" });
});
afterAll(() => fake.close());
beforeEach(() => {
  Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl });
  fake.state.accounts.clear();
  fake.state.accountsOld = null;
  fake.state.down.strut = false;
  who.user = { actor: "ada-0f3c" };
});
afterEach(() => {
  process.env = { ...saved };
});

async function linked(actor: string, key: string) {
  expect(await fake.peelLink((await accountChallenge(actor)).challenge, key)).toBe(200);
}

describe("GET /api/me/sphinx", () => {
  it("answers the signed-in person's own links, never cached", async () => {
    await linked("ada-0f3c", KEY_A);
    await linked("ben-77aa", KEY_B);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { links } = (await res.json()) as { links: Array<{ account: string }> };
    expect(links.map((l) => l.account)).toEqual([`sphinx:${KEY_A}`]);

    who.user = { actor: "ben-77aa" };
    const ben = (await (await GET()).json()) as { links: Array<{ account: string }> };
    expect(ben.links.map((l) => l.account)).toEqual([`sphinx:${KEY_B}`]);
  });

  it("needs a signed-in person", async () => {
    who.user = null;
    fake.state.requests.length = 0;
    expect((await GET()).status).toBe(401);
    expect(fake.state.requests).not.toContain("GET /strut/people/accounts");
  });

  it("answers 404 on a strut from before the routes (a 404, or its web UI's page), and 503 when strut isn't answering", async () => {
    fake.state.accountsOld = "404";
    expect((await GET()).status).toBe(404);
    fake.state.accountsOld = "page";
    expect((await GET()).status).toBe(404);
    fake.state.accountsOld = null;
    fake.state.down.strut = true;
    expect((await GET()).status).toBe(503);
  });
});
