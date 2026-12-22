import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { startFakeStack, type FakeStack } from "@/test/fake-stack";

const who = vi.hoisted(() => ({ user: null as null | { actor: string; role: string } }));
vi.mock("@/lib/session", () => ({ currentUser: async () => who.user }));
vi.mock("@/lib/mothership/delegation", () => ({ ensureDelegation: async () => {} }));

const { GET } = await import("./route");

let fake: FakeStack;
const saved = { ...process.env };
const BOX = "https://acme.example.com";
const STRUT = "https://strut.acme.example.com";

const open = async (next?: string) => {
  const res = await GET(new Request(`http://stadeum-ui:3000/strut${next === undefined ? "" : `?${new URLSearchParams({ next })}`}`));
  return { res, to: new URL(res.headers.get("location") ?? "about:blank") };
};

beforeAll(async () => {
  fake = await startFakeStack({ token: "strut-route-test-token" });
});
afterAll(() => fake.close());
beforeEach(() => {
  Object.assign(process.env, { AUTH_URL: BOX, STRUT_URL: fake.strutUrl, STRUT_PUBLIC_URL: STRUT, SHARED_API_TOKEN: fake.token });
  fake.state.tickets.clear();
  who.user = { actor: "ada-c1", role: "admin" };
});
afterEach(() => {
  process.env = { ...saved };
});

describe("GET /strut", () => {
  it("sends a person back to the strut page they asked for, with a ticket in their own role, never cached", async () => {
    const { res, to } = await open("/?wf=a&run=1#x");
    expect(res.status).toBe(303);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(to.origin + to.pathname).toBe(`${STRUT}/`);
    expect(to.searchParams.get("wf")).toBe("a");
    expect(to.searchParams.get("run")).toBe("1");
    expect(to.hash).toBe("#x");
    expect(to.searchParams.get("embed_origin")).toBe(BOX);
    expect(fake.state.tickets.get(to.searchParams.get("ticket")!)).toMatchObject({ actor: "ada-c1", role: "admin" });

    who.user = { actor: "bo-d2", role: "member" };
    const bo = (await open()).to;
    expect(bo.origin + bo.pathname).toBe(`${STRUT}/`);
    expect(fake.state.tickets.get(bo.searchParams.get("ticket")!)).toMatchObject({ actor: "bo-d2", role: "member" });
  });

  it("never sends a ticket to another host", async () => {
    for (const next of ["https://evil.test/", "//evil.test/", "/\\evil.test", "/\t/evil.test/", "javascript:alert(1)", ".evil.test/", "@evil.test/", "http://["]) {
      const { to } = await open(next);
      expect(to.origin, next).toBe(STRUT);
    }
  });

  it("sends a signed-out person to sign in and then back here, and mints no ticket", async () => {
    who.user = null;
    const { to } = await open("/?wf=a&run=1");
    expect(to.origin + to.pathname).toBe(`${BOX}/signin`);
    const back = new URL(to.searchParams.get("next")!, BOX);
    expect(back.pathname).toBe("/strut");
    expect(back.searchParams.get("next")).toBe("/?wf=a&run=1");
    expect(fake.state.tickets.size).toBe(0);
  });

  it("says so when strut gives no ticket", async () => {
    process.env.SHARED_API_TOKEN = "not-the-token";
    const { res } = await open("/");
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("Strut isn't answering. Try again in a minute.");
  });
});
