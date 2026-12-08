import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getSettings } from "@/app/api/ops/settings/route";
import { PUT as putStatus } from "@/app/api/ops/status/route";
import { admit } from "@/lib/access";
import { db } from "@/lib/db";
import { problemOf, saveImage as save } from "@/lib/ops/added";
import type { OpsSettings, OpsStatus } from "@/lib/ops/contract";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

/**
 * An added image end to end in stadeum-ui: the admin's form (the server
 * actions), what ops reads, what strut gets, and what the page shows.
 */

const who = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (who.email ? { user: { email: who.email } } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", async (real) => ({ ...(await real<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => undefined }) }));

const { saveImage, removeImage } = await import("./actions");
const { default: UpdatesPage } = await import("./page");

let fake: FakeStack;
const saved = { ...process.env };

beforeAll(async () => {
  fake = await startFakeStack({ token: "images-test-token" });
});
afterAll(async () => {
  await fake.close();
  await db.$disconnect();
});
beforeEach(async () => {
  Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl, STADEUM_ALLOWED_DOMAINS: "acme.test" });
  await db.addedImage.deleteMany();
  await db.opsStatus.deleteMany();
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  await admit("ada@acme.test"); // the first person: an admin
  await admit("ben@acme.test");
  who.email = "ada@acme.test";
  fake.state.deploymentSecrets.clear();
});
afterEach(() => {
  process.env = { ...saved };
});

const ops = (method: string, body?: unknown) =>
  new Request("http://stadeum-ui:3000/api/ops", {
    method,
    headers: { Authorization: `Bearer ${fake.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const opsReads = async () => (await (await getSettings(ops("GET"))).json()) as OpsSettings;
const opsSays = async (services: OpsStatus["services"]) =>
  expect((await putStatus(ops("PUT", { phase: "idle", version: "ops-1", services }))).status).toBe(204);

/** The form as the page posts it. */
function form(fields: Record<string, string>, settings: Array<{ name: string; value?: string; strut?: boolean }> = []) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  settings.forEach((s, i) => {
    f.set(`setting-${i}-name`, s.name);
    f.set(`setting-${i}-value`, s.value ?? "");
    if (s.strut) f.set(`setting-${i}-strut`, "on");
  });
  return f;
}

const BROWSER = { name: "unblockable-browser", image: "ghcr.io/conceptivehq/unblockable-browser:0.3.0", chromium: "on", keep: "/opt/unblockable-browser/profiles" };

describe("adding an image", () => {
  it("gives ops the image with its settings, makes a blank one, and gives strut the one marked for it", async () => {
    const r = await saveImage({}, form(BROWSER, [{ name: "BROWSER_MCP_TOKEN", strut: true }, { name: "LANG", value: "en_US.UTF-8" }]));
    expect(r).toEqual({ ok: "Saved. Applied within a minute." });

    const { images } = await opsReads();
    expect(images).toHaveLength(1);
    const [image] = images!;
    expect(image).toMatchObject({ name: "unblockable-browser", image: BROWSER.image, chromium: true, keep: BROWSER.keep });
    expect(image!.env.LANG).toBe("en_US.UTF-8");
    expect(image!.env.BROWSER_MCP_TOKEN).toMatch(/^[\w-]{43}$/);
    expect(fake.state.deploymentSecrets.get("BROWSER_MCP_TOKEN")).toBe(image!.env.BROWSER_MCP_TOKEN);
    expect(fake.state.deploymentSecrets.has("LANG")).toBe(false);

    // At rest, encrypted.
    const row = await db.addedImage.findUniqueOrThrow({ where: { name: "unblockable-browser" } });
    expect(row.envEnc).not.toContain("en_US");
  });

  it("gives ops the limits the admin set, and none when they are blank, so ops takes half the server's", async () => {
    await saveImage({}, form({ ...BROWSER, cpus: "2", memoryGb: "1.5" }));
    expect((await opsReads()).images![0]).toMatchObject({ cpus: 2, memoryGb: 1.5 });
    await saveImage({}, form({ ...BROWSER, cpus: "", memoryGb: "" }));
    const [image] = (await opsReads()).images!;
    expect(image!.cpus).toBeUndefined();
    expect(image!.memoryGb).toBeUndefined();
  });

  it("keeps a saved value left blank, takes a new one, and drops a setting taken away", async () => {
    await saveImage({}, form(BROWSER, [{ name: "BROWSER_MCP_TOKEN", strut: true }, { name: "LANG", value: "en_US.UTF-8" }]));
    const token = (await opsReads()).images![0]!.env.BROWSER_MCP_TOKEN;

    await saveImage({}, form({ ...BROWSER, image: "ghcr.io/conceptivehq/unblockable-browser:0.4.0" }, [{ name: "BROWSER_MCP_TOKEN", strut: true }]));
    const [image] = (await opsReads()).images!;
    expect(image!.image).toBe("ghcr.io/conceptivehq/unblockable-browser:0.4.0");
    expect(image!.env).toEqual({ BROWSER_MCP_TOKEN: token });

    await saveImage({}, form(BROWSER, [{ name: "BROWSER_MCP_TOKEN", value: "a-new-token-the-admin-typed-in-here", strut: true }]));
    expect((await opsReads()).images![0]!.env.BROWSER_MCP_TOKEN).toBe("a-new-token-the-admin-typed-in-here");
    expect(fake.state.deploymentSecrets.get("BROWSER_MCP_TOKEN")).toBe("a-new-token-the-admin-typed-in-here");
  });

  it("refuses what ops would not run, and a name the stack uses", async () => {
    expect(await saveImage({}, form({ ...BROWSER, image: "ghcr.io/conceptivehq/unblockable-browser" }))).toEqual({ error: "Give the image a version, like :1.2.0." });
    expect(await saveImage({}, form({ ...BROWSER, image: "ghcr.io/conceptivehq/unblockable-browser:latest" }))).toEqual({ error: "Give the image a version, like :1.2.0." });
    expect((await saveImage({}, form({ ...BROWSER, name: "Browser" }))).error).toMatch(/lowercase/);
    expect((await saveImage({}, form({ ...BROWSER, keep: "/a/../b" }))).error).toMatch(/folder/);
    expect((await saveImage({}, form(BROWSER, [{ name: "A-B" }]))).error).toMatch(/not a setting name/);
    await opsSays([{ service: "strut", image: "ghcr.io/stakwork/strut:stable" }]);
    expect(await saveImage({}, form({ ...BROWSER, name: "strut" }))).toEqual({ error: "strut is already one of this box's services." });
    expect((await opsReads()).images).toEqual([]);
  });

  it("saves the image when strut does not take a setting, and says which", async () => {
    process.env.STRUT_URL = "http://127.0.0.1:9";
    const r = await saveImage({}, form(BROWSER, [{ name: "BROWSER_MCP_TOKEN", strut: true }]));
    expect(r).toEqual({ error: "Saved, but strut did not take BROWSER_MCP_TOKEN. Save again to retry." });
    expect((await opsReads()).images).toHaveLength(1);
  });

  it("is an admin's alone", async () => {
    who.email = "ben@acme.test";
    await expect(saveImage({}, form(BROWSER))).rejects.toThrow();
    expect(await db.addedImage.count()).toBe(0);
  });

  it("is removed for ops", async () => {
    await saveImage({}, form(BROWSER));
    await removeImage(form({ name: "unblockable-browser" }));
    expect((await opsReads()).images).toEqual([]);
  });
});

describe("the page", () => {
  it("lists an added image with what runs, never a setting's value", async () => {
    await saveImage({}, form(BROWSER, [{ name: "LANG", value: "en_US.UTF-8" }]));
    await opsSays([
      { service: "strut", image: "ghcr.io/stakwork/strut:stable", group: "strut" },
      { service: "unblockable-browser", image: BROWSER.image, added: true, running: { id: "sha256:0123456789abcdef", revision: "4414657" } },
    ]);
    const html = renderToStaticMarkup(await UpdatesPage());
    expect(html).toContain("Added images");
    expect(html).toContain("unblockable-browser");
    expect(html).toContain("Running");
    expect(html).toContain('value="LANG"');
    expect(html).not.toContain("en_US.UTF-8");
    // Not among the stack's own pinned images.
    expect(html).not.toContain("Pinned · <code");
  });

  it("says one that is not running yet is starting", async () => {
    await saveImage({}, form(BROWSER));
    expect(renderToStaticMarkup(await UpdatesPage())).toContain("Starting");
  });

  it("says which package asked for an image, and a change here keeps it that package's", async () => {
    await save({ name: BROWSER.name, image: BROWSER.image, chromium: true, keep: "", cpus: "", memoryGb: "", settings: [] }, new Set(), "conceptive/unblockable-browser");
    await saveImage({}, form({ name: "search-tools", image: "ghcr.io/acme/search-tools:1.2.0" }));
    const html = renderToStaticMarkup(await UpdatesPage());
    expect(html).toContain("For conceptive/unblockable-browser");
    expect(html.match(/For [a-z-]+\/[a-z-]+/g)).toEqual(["For conceptive/unblockable-browser"]);

    await saveImage({}, form({ ...BROWSER, cpus: "1" }));
    expect((await db.addedImage.findUniqueOrThrow({ where: { name: BROWSER.name } })).package).toBe("conceptive/unblockable-browser");
    expect((await db.addedImage.findUniqueOrThrow({ where: { name: "search-tools" } })).package).toBeNull();
  });
});

describe("the rules", () => {
  const ok = { name: "search-tools", image: "ghcr.io/acme/search-tools:1.2.0", chromium: false, keep: "", cpus: "", memoryGb: "", settings: [] };
  it("take a digest, a registry with a port, and a plain Docker Hub image", () => {
    expect(problemOf({ ...ok, image: `ghcr.io/acme/x@sha256:${"0".repeat(64)}` })).toBeUndefined();
    expect(problemOf({ ...ok, image: "registry.local:5000/x:1" })).toBeUndefined();
    expect(problemOf({ ...ok, image: "nginx:1.27.3" })).toBeUndefined();
  });
  it("take limits as plain numbers of at least 0.1", () => {
    expect(problemOf({ ...ok, cpus: "0.5", memoryGb: "4" })).toBeUndefined();
    expect(problemOf({ ...ok, cpus: "2 cores" })).toBe("CPUs is a number like 2 or 0.5.");
    expect(problemOf({ ...ok, cpus: "0" })).toBe("CPUs is a number like 2 or 0.5.");
    expect(problemOf({ ...ok, memoryGb: "4g" })).toBe("Memory is a number of GB like 4 or 0.5.");
  });
  it("refuse a setting named twice", () => {
    expect(problemOf({ ...ok, settings: [{ name: "A", value: "", strut: false }, { name: "A", value: "", strut: false }] })).toBe("A is there twice.");
  });
});
