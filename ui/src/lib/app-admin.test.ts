import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";
import { canPin, managedApp, managedApps, versionsHref } from "./app-admin";
import { setAppPinned } from "./app-pins";
import { setAppLive } from "./strut/client";

let fake: FakeStack;
const saved = { ...process.env };

beforeAll(async () => {
  fake = await startFakeStack({ token: "admin-test-token" });
});
afterAll(() => fake.close());
afterEach(async () => {
  process.env = { ...saved };
  await db.org.deleteMany();
});

const configure = () => Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl });

describe("managedApps", () => {
  it("lists every app a person opens, in the launcher's order, with what is live, drafts, pin and warnings", async () => {
    configure();
    fake.publish("acme/legal", "Legal");
    fake.publish("acme/books", "Books");
    fake.publish("acme/books");
    // Books held at v1, then two publishes: drafts.
    await setAppLive("acme/books", { version: "v1" }, "ada-0f3c");
    fake.publish("acme/books");
    fake.publish("acme/books");
    // Legal held at v1; Books out of the rail.
    await setAppLive("acme/legal", { version: "v1" }, "ada-0f3c");
    await setAppPinned("acme/books", false);
    fake.state.appRecords.get("acme/legal")!.warnings.push({
      kind: "repeat",
      version: "v1",
      type: "graph/graph-get",
      times: 2,
      firstAt: new Date(Date.now() - 600_000).toISOString(),
      lastAt: new Date().toISOString(),
      message: "the same graph/graph-get call, config and all, 145 times in a minute from one page",
      fix: "Poll less often or share one query between components.",
      example: '{"node_type":"Concept","name":"Home"}',
    });

    const apps = await managedApps();
    // Earnings is an admin's app (§14.14), and this page is an admin's: it is listed.
    expect(apps.map((a) => a.name)).toEqual(["strut/jamie", "acme/books", "strut/earnings", "acme/legal"]);
    expect(apps[0]).toMatchObject({ title: "Jamie", seeded: true, held: false, drafts: 0, warningDetails: [] });
    // v2, v3 and v4 are newer than the held v1 and were never made live: drafts, as strut's rows count them.
    expect(apps[1]).toMatchObject({ title: "Books", active: "v1", held: true, drafts: 3, pinned: false, warnings: 0, warningDetails: [] });
    // Every app takes a pin, seeded or admin-only, and is pinned until an admin unpins it; the assistant is the home.
    expect(apps[2]).toMatchObject({ title: "Earnings", seeded: true, admin: true, pinned: true });
    expect(apps[3]).toMatchObject({ title: "Legal", active: "v1", live: "r1", held: true, drafts: 0, pinned: true, warnings: 1, seeded: false });
    expect(apps[3]!.warningDetails).toHaveLength(1);
    expect(apps[3]!.warningDetails[0]).toMatchObject({
      kind: "repeat",
      type: "graph/graph-get",
      example: '{"node_type":"Concept","name":"Home"}',
    });
    expect(apps.map(canPin)).toEqual([false, true, true, true]);
    expect(fake.state.requests).toContain("GET /strut/apps/acme%2Fbooks/versions");
    expect(fake.state.requests).toContain("GET /strut/apps/acme%2Flegal/usage");
    expect(fake.state.requests).not.toContain("GET /strut/apps/acme%2Fbooks/usage");
    expect(fake.state.requests).not.toContain("GET /strut/apps/strut%2Fviews/versions");
  });
});

describe("managedApp", () => {
  it("reads one app with its versions and warnings, and nothing for a library or an unknown app", async () => {
    configure();
    const legal = await managedApp("acme/legal");
    expect(legal?.app.title).toBe("Legal");
    expect(Object.keys(legal!.versions.versions)).toEqual(["v1"]);
    expect(legal?.usage.map((w) => w.kind)).toEqual(["repeat"]);
    expect(await managedApp("strut/views")).toBeNull();
    expect(await managedApp("acme/nope")).toBeNull();
  });

  it("throws when strut is down, so the page can say so", async () => {
    configure();
    fake.state.down.strut = true;
    try {
      await expect(managedApp("acme/legal")).rejects.toThrow();
      await expect(managedApps()).rejects.toThrow();
    } finally {
      fake.state.down.strut = false;
    }
  });
});

describe("versionsHref", () => {
  it("encodes the name and the version", () => {
    expect(versionsHref("acme/hvac/invoices")).toBe("/apps/acme%2Fhvac%2Finvoices/versions");
    expect(versionsHref("strut/jamie", "v2")).toBe("/apps/strut%2Fjamie/versions/v2");
  });
});
