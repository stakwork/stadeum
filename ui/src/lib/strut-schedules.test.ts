import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { startFakeStack, type FakeStack } from "@/test/fake-stack";

import { admit } from "./access";
import { db } from "./db";
import { removeUser, setRole } from "./members";
import { payForStrutSchedules } from "./strut-schedules";

let fake: FakeStack;
const saved = { ...process.env };
const person = async (email: string) => (await admit(email)).user!;
const owners = () => Object.fromEntries(fake.state.workflowOwners);
const writes = () => fake.state.requests.filter((r) => r.startsWith("PUT /strut/workflows/"));

beforeAll(async () => {
  fake = await startFakeStack({ token: "strut-schedules-test-token" });
});
afterAll(async () => {
  await fake.close();
  await db.$disconnect();
});
beforeEach(async () => {
  Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl, STADEUM_ALLOWED_DOMAINS: "acme.test" });
  Object.assign(fake.state, { schedules: [{ workflow: "dream", enabled: true, setBy: "strut" }], workflowOwners: new Map(), requests: [] });
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

describe("who pays for what strut runs on its own schedule", () => {
  it("is the admin who has been here longest, once", async () => {
    const ada = await person("ada@acme.test"); // the first person: an admin
    const ben = await person("ben@acme.test");
    await setRole(ada, ben.id, "admin");
    expect(await payForStrutSchedules()).toEqual(["dream"]);
    expect(owners()).toEqual({ dream: ada.actor });
    expect(await payForStrutSchedules()).toEqual([]);
    expect(writes()).toHaveLength(1);
  });

  it("is never a member, however long they have been here", async () => {
    const ada = await person("ada@acme.test");
    const ben = await person("ben@acme.test");
    await setRole(ada, ben.id, "admin");
    await setRole(ben, ada.id, "member");
    await payForStrutSchedules();
    expect(owners()).toEqual({ dream: ben.actor });
  });

  it("stays whoever was chosen, while they are here", async () => {
    await person("ada@acme.test");
    const ben = await person("ben@acme.test");
    fake.state.workflowOwners.set("dream", ben.actor);
    expect(await payForStrutSchedules()).toEqual([]);
    expect(owners()).toEqual({ dream: ben.actor });
  });

  it("goes to the box's owner when the one who paid is removed", async () => {
    const ada = await person("ada@acme.test");
    const ben = await person("ben@acme.test");
    fake.state.workflowOwners.set("dream", ben.actor);
    await removeUser(ada, ben.id);
    expect(await payForStrutSchedules()).toEqual(["dream"]);
    expect(owners()).toEqual({ dream: ada.actor });
  });

  it("leaves alone one that is off, a package's, a person's own, and a strut that marks none as its own", async () => {
    await person("ada@acme.test");
    fake.state.schedules = [
      { workflow: "tidy-memory", enabled: false, setBy: "person" },
      { workflow: "acme/code/check", enabled: true, package: "acme/code" },
      { workflow: "weekly-report", enabled: true },
    ];
    expect(await payForStrutSchedules()).toEqual([]);
    expect(writes()).toEqual([]);
  });

  it("waits while the box has no admin", async () => {
    expect(await payForStrutSchedules()).toEqual([]);
    expect(writes()).toEqual([]);
    const ada = await person("ada@acme.test");
    await payForStrutSchedules();
    expect(owners()).toEqual({ dream: ada.actor });
  });

  it("throws while strut doesn't answer, for upkeep to try again", async () => {
    await person("ada@acme.test");
    process.env.STRUT_URL = "http://127.0.0.1:9";
    await expect(payForStrutSchedules()).rejects.toThrow();
  });
});
