import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";
import { GET } from "./route";

let fake: FakeStack;
const saved = { ...process.env };

beforeAll(async () => {
  fake = await startFakeStack({ token: "health-route-test-token" });
});
afterAll(async () => {
  process.env = { ...saved };
  await fake.close();
  await db.$disconnect();
});
beforeEach(() => {
  Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl });
});

describe("GET /api/health", () => {
  it("reports ok when the database answers, even if strut is down", async () => {
    process.env.STRUT_URL = "http://127.0.0.1:9";
    const res = await GET(new Request("http://localhost/api/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("reports ok for ?strut=1 when both database and strut answer", async () => {
    const res = await GET(new Request("http://localhost/api/health?strut=1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("reports 503 for ?strut=1 when strut is unreachable", async () => {
    process.env.STRUT_URL = "http://127.0.0.1:9";
    const res = await GET(new Request("http://localhost/api/health?strut=1"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false });
  });
});
