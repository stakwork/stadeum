import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { startFakeStack, type FakeStack } from "@/test/fake-stack";

const who = vi.hoisted(() => ({ user: null as null | { actor: string; role: string } }));
vi.mock("@/lib/session", () => ({ currentUser: async () => who.user }));

const { GET } = await import("./route");

let fake: FakeStack;
const saved = { ...process.env };
const BOX = "https://acme.example.com";

beforeAll(async () => {
  fake = await startFakeStack({ token: "mothership-route-test-token" });
});
afterAll(() => fake.close());
beforeEach(() => {
  Object.assign(process.env, { AUTH_URL: BOX, BIFROST_URL: fake.bifrostUrl, SHARED_API_TOKEN: fake.token });
  fake.state.dashboardTickets.length = 0;
  who.user = { actor: "ada-c1", role: "admin" };
});
afterEach(() => {
  process.env = { ...saved };
});

describe("GET /mothership", () => {
  it("sends an admin to the gateway's dashboard with a ticket minted for this click, never cached", async () => {
    const res = await GET();
    expect(res.status).toBe(303);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const to = new URL(res.headers.get("location")!);
    expect(to.origin + to.pathname).toBe("https://mothership.acme.example.com/_plugin/ui/");
    expect(fake.state.dashboardTickets).toHaveLength(1);
    expect(to.searchParams.get("ticket")).toBe(fake.state.dashboardTickets[0]);

    const again = new URL((await GET()).headers.get("location")!);
    expect(again.searchParams.get("ticket")).toBe(fake.state.dashboardTickets[1]);
    expect(fake.state.dashboardTickets[1]).not.toBe(fake.state.dashboardTickets[0]);
  });

  it("sends a member home and a signed-out person to sign in, and mints no ticket for either", async () => {
    who.user = { actor: "bo-d2", role: "member" };
    let res = await GET();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${BOX}/`);

    who.user = null;
    res = await GET();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${BOX}/signin?next=%2Fmothership`);
    expect(fake.state.dashboardTickets).toHaveLength(0);
  });

  it("says so when the gateway gives no ticket", async () => {
    process.env.SHARED_API_TOKEN = "not-the-token";
    const res = await GET();
    expect(res.status).toBe(502);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.text()).toBe("Mothership isn't answering. Try again in a minute.");
  });
});
