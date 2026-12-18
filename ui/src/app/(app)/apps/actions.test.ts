import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { adminApps, listApps, railApps } from "@/lib/apps";
import { db } from "@/lib/db";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

// Who is signed in: the real role check runs (lib/session.ts) on the person this email names.
const who = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (who.email ? { user: { email: who.email } } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { makePublic, pin, remove, setAppDomains, stopSharing } = await import("./actions");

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
  fake.state.publicView = { concepts: [], workflows: [], steps: [], types: [], apps: [], runnable: [] };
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

describe("sharing", () => {
  const BOOKS = "acme/books";
  const books = () => fake.state.apps.find((a) => a.name === BOOKS)!;
  const puts = () => fake.state.requests.filter((r) => r === "PUT /strut/public-view");

  beforeEach(() => {
    process.env.AUTH_URL = "https://acme.stadeum.ai";
    fake.publish(BOOKS, "Book Scanner");
    books().grants = { workflows: ["scan-book"], steps: ["books/list"], sqlite: false, automations: [] };
  });

  it("makes an app public with what it needs, keeps the rest of the record, and holds it as the admin", async () => {
    fake.state.publicView.runnable = [{ kind: "workflow", name: "cve/scan", dailyCapUsd: 5 }];
    fake.state.publicView.visitors = { signIn: ["lnurl"] };
    expect(await makePublic(BOOKS)).toEqual({});
    expect(fake.state.publicView).toEqual({
      concepts: [],
      workflows: [{ name: "scan-book", runs: true }],
      steps: [],
      types: [],
      apps: [{ name: BOOKS, reads: ["books/list"] }],
      runnable: [{ kind: "workflow", name: "cve/scan", dailyCapUsd: 5 }],
      visitors: { signIn: ["lnurl"] },
    });
    // Strut holds an app it adds at the version it shows, stamped with who did it.
    const ada = await db.user.findUniqueOrThrow({ where: { email: "ada@acme.test" } });
    expect(books().live).toBe("r1");
    expect(fake.state.appRecords.get(BOOKS)!.releases).toEqual([expect.objectContaining({ id: "r1", version: "v1", by: ada.actor })]);
  });

  it("never shares the assistant or an admin's own app", async () => {
    expect(await makePublic("strut/jamie")).toEqual({ error: "That change isn’t allowed." });
    expect(await makePublic("strut/earnings")).toEqual({ error: "That change isn’t allowed." });
    expect(await setAppDomains("strut/earnings", "earn.example.com")).toEqual({ error: "That change isn’t allowed." });
    expect(puts()).toEqual([]);
  });

  it("gives a public app its own domains, as typed, and takes them away with an empty box", async () => {
    expect(await setAppDomains(BOOKS, "books.example.com")).toEqual({ error: "Make it public first." });
    await makePublic(BOOKS);
    expect(await setAppDomains(BOOKS, " https://Books.Example.com/, www.books.example.com")).toEqual({});
    expect(fake.state.publicView.apps).toEqual([{ name: BOOKS, reads: ["books/list"], domains: ["books.example.com", "www.books.example.com"] }]);
    expect(await setAppDomains(BOOKS, "")).toEqual({});
    expect(fake.state.publicView.apps).toEqual([{ name: BOOKS, reads: ["books/list"] }]);
  });

  it("refuses a name that isn't a domain, the box's own, or another app's, and writes nothing", async () => {
    fake.publish("acme/shop", "Shop");
    await makePublic(BOOKS);
    await makePublic("acme/shop");
    await setAppDomains("acme/shop", "shop.example.com");
    const before = puts().length;
    expect(await setAppDomains(BOOKS, "books")).toEqual({ error: "“books” isn’t a domain name." });
    expect(await setAppDomains(BOOKS, "acme.stadeum.ai")).toEqual({ error: "acme.stadeum.ai is this Stadeum’s own address." });
    expect(await setAppDomains(BOOKS, "shop.example.com")).toEqual({ error: "shop.example.com is already Shop’s domain." });
    expect(puts().length).toBe(before);
  });

  it("stops sharing: the app and its domains leave the record, what it shared stays", async () => {
    await makePublic(BOOKS);
    await setAppDomains(BOOKS, "books.example.com");
    expect(await stopSharing(BOOKS)).toEqual({});
    expect(fake.state.publicView.apps).toEqual([]);
    expect(fake.state.publicView.workflows).toEqual([{ name: "scan-book", runs: true }]);
  });

  it("shows strut's refusal in its words", async () => {
    expect(await makePublic("acme/nothing")).toEqual({ error: "That change isn’t allowed." });
    fake.state.apps.push({ name: "acme/empty", activeVersion: "", versions: [], title: "Empty", grants: { workflows: [], steps: [], sqlite: false, automations: [] } });
    expect(await makePublic("acme/empty")).toEqual({ error: 'no app "acme/empty" on this strut server' });
  });

  it("is an admin's: a member is sent home", async () => {
    who.email = "ben@acme.test";
    await expect(makePublic(BOOKS)).rejects.toEqual(expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/;/) }));
    await expect(setAppDomains(BOOKS, "books.example.com")).rejects.toEqual(expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/;/) }));
    expect(puts()).toEqual([]);
  });
});
