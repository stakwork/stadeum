import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { adminApps, listApps, railApps } from "@/lib/apps";
import { db } from "@/lib/db";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

// Who is signed in: the real role check runs (lib/session.ts) on the person this email names.
const who = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (who.email ? { user: { email: who.email } } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { pin, remove, setAppBranded } = await import("./actions");

let fake: FakeStack;
const saved = { ...process.env };

beforeAll(async () => {
  fake = await startFakeStack({ token: "apps-actions-test-token" });
});
afterAll(async () => {
  process.env = { ...saved };
  await fake.close();
  await db.$disconnect();
});
beforeEach(async () => {
  Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl, STADEUM_ALLOWED_DOMAINS: "acme.test" });
  await db.org.deleteMany();
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  await admit("ada@acme.test"); // the first person: an admin
  await admit("ben@acme.test"); // a member
  who.email = "ada@acme.test";
  fake.state.apps = fake.state.apps.filter((a) => a.name.startsWith("strut/"));
  fake.state.requests = [];
});

/** The rail as the layout builds it for the person signed in. */
async function rail(role: "admin" | "member") {
  const r = railApps((await listApps()) ?? [], await adminApps(role));
  return { apps: r.apps.map((a) => a.name) };
}

describe("pin", () => {
  it("puts a new app in everyone's rail, and an admin takes it out and back without asking strut", async () => {
    fake.publish("stadeum/code/code", "Code");
    expect(await rail("member")).toEqual({ apps: ["strut/jamie", "stadeum/code/code"] });

    expect(await pin("stadeum/code/code", false)).toEqual({});
    // Out of the rail; an admin still opens it from the Apps page.
    expect(await rail("member")).toEqual({ apps: ["strut/jamie"] });
    expect(await rail("admin")).toEqual({ apps: ["strut/jamie", "strut/earnings"] });

    expect(await pin("stadeum/code/code", true)).toEqual({});
    expect(await rail("member")).toEqual({ apps: ["strut/jamie", "stadeum/code/code"] });
    // Strut's pin holds a version: stadeum's never reaches it.
    expect(fake.state.requests.filter((r) => r.startsWith("PUT "))).toEqual([]);
  });

  it("takes an admin-only app out of an admin's rail", async () => {
    expect(await pin("strut/earnings", false)).toEqual({});
    expect(await rail("admin")).toEqual({ apps: ["strut/jamie"] });
  });

  it("never unpins the assistant, which is the home, or strut's component library", async () => {
    expect(await pin("strut/jamie", false)).toEqual({ error: "That change isn’t allowed." });
    expect(await pin("strut/views", false)).toEqual({ error: "That change isn’t allowed." });
    expect((await db.org.findUnique({ where: { id: "org" } }))?.unpinnedApps ?? null).toBeNull();
  });

  it("is an admin's: a member is sent home", async () => {
    who.email = "ben@acme.test";
    await expect(pin("strut/earnings", false)).rejects.toEqual(expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/;/) }));
  });
});

describe("remove", () => {
  it("unpublishes an app, as the admin, and forgets its unpin", async () => {
    fake.publish("stadeum/code/code", "Code");
    expect(await pin("stadeum/code/code", false)).toEqual({});
    expect(await remove("stadeum/code/code")).toEqual({});
    expect((await listApps())?.map((a) => a.name)).not.toContain("stadeum/code/code");
    expect(fake.state.requests).toContain("DELETE /strut/apps/stadeum%2Fcode%2Fcode");
    // A later app of this name starts in the rail.
    fake.publish("stadeum/code/code", "Code");
    expect(await rail("member")).toEqual({ apps: ["strut/jamie", "stadeum/code/code"] });
  });

  it("never deletes the assistant or an app strut seeds, which comes back at every start", async () => {
    expect(await remove("strut/jamie")).toEqual({ error: "That change isn’t allowed." });
    expect(await remove("strut/earnings")).toEqual({ error: "Strut makes this app at every start, so it can’t be deleted. Unpin it instead." });
    expect(fake.state.requests.filter((r) => r.startsWith("DELETE "))).toEqual([]);
  });

  it("is an admin's: a member is sent home", async () => {
    who.email = "ben@acme.test";
    fake.publish("stadeum/code/code", "Code");
    await expect(remove("stadeum/code/code")).rejects.toEqual(expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/;/) }));
    expect((await listApps())?.map((a) => a.name)).toContain("stadeum/code/code");
  });

  it("prunes a deleted app from brand.unbranded", async () => {
    fake.publish("stadeum/code/code", "Code");
    fake.state.brand = { color: "#0d9488", unbranded: ["stadeum/code/code", "strut/jamie"] };
    expect(await remove("stadeum/code/code")).toEqual({});
    expect(fake.state.brand).toEqual({ color: "#0d9488", unbranded: ["strut/jamie"] });
    fake.state.brand = {};
  });
});

describe("setAppBranded", () => {
  it("toggles branding for any opened app including Jamie and built-in apps while preserving other brand settings", async () => {
    fake.publish("stadeum/code/code", "Code");
    fake.state.brand = { name: "Acme", color: "#0d9488" };

    expect(await setAppBranded("strut/jamie", false)).toEqual({});
    expect(fake.state.brand).toEqual({ name: "Acme", color: "#0d9488", unbranded: ["strut/jamie"] });

    expect(await setAppBranded("strut/earnings", false)).toEqual({});
    expect(fake.state.brand).toEqual({ name: "Acme", color: "#0d9488", unbranded: ["strut/earnings", "strut/jamie"] });

    expect(await setAppBranded("stadeum/code/code", false)).toEqual({});
    expect(fake.state.brand).toEqual({ name: "Acme", color: "#0d9488", unbranded: ["stadeum/code/code", "strut/earnings", "strut/jamie"] });

    expect(await setAppBranded("strut/jamie", true)).toEqual({});
    expect(fake.state.brand).toEqual({ name: "Acme", color: "#0d9488", unbranded: ["stadeum/code/code", "strut/earnings"] });

    expect(await setAppBranded("strut/earnings", true)).toEqual({});
    expect(await setAppBranded("stadeum/code/code", true)).toEqual({});
    expect(fake.state.brand).toEqual({ name: "Acme", color: "#0d9488" });
    fake.state.brand = {};
  });

  it("refuses strut/views and non-admins", async () => {
    expect(await setAppBranded("strut/views", false)).toEqual({ error: "That change isn’t allowed." });
    who.email = "ben@acme.test";
    await expect(setAppBranded("strut/jamie", false)).rejects.toEqual(expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/;/) }));
  });
});
