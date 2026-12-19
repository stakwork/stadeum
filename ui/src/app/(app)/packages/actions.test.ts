import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PUT as putStatus } from "@/app/api/ops/status/route";
import { GET as packagesStatus } from "@/app/api/packages/status/route";
import { admit } from "@/lib/access";
import { db } from "@/lib/db";
import { imagesForOps, saveImage } from "@/lib/ops/added";
import type { OpsStatus } from "@/lib/ops/contract";
import { connectOffers } from "@/lib/connect";
import {
  connectFor,
  followedBySource,
  followedIdOf,
  followedSourceOf,
  followedState,
  installProgressText,
  installWatch,
  linkIndexState,
  parseInstallLink,
  parseRepositoryRef,
  refusalCode,
  secretsNeeded,
  SOFTWARE_REF,
  SOFTWARE_WORDS,
  softwareOf,
  subscriptionIdOf,
  type Followed,
} from "@/lib/packages";
import {
  listApps,
  listDeploymentSecretNames,
  listPackageIndexes,
  listPackageInstalls,
  listPackages,
  listPackageSubscriptions,
  startPackageInstall,
} from "@/lib/strut/client";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";
import { freshTeam, publishRelease, releaseDigest } from "@/test/strut-pushes";
import {
  ACME_TOOLS_REPO,
  BROWSER_IMAGE,
  DOCS_DIGEST,
  fakeRepos,
  LEGAL_DESK,
  STADEUM_CODE,
  STADEUM_PODS,
  STAKWORK_INDEX_KEY,
  STAKWORK_INDEX_URL,
  STRUT_CODE_REPO,
  STRUT_GITHUB_REPO,
  STRUT_PODS_REPO,
  STRUT_SOFTWARE_REPO,
  UNBLOCKABLE_BROWSER,
  type FakeRelease,
} from "@/test/strut-packages";

// Who is signed in: the real role check runs (lib/session.ts) on the person this email names.
const who = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (who.email ? { user: { email: who.email } } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const {
  addImage,
  checkFollowed,
  commitHere,
  commitPlan,
  findPackages,
  followedProgress,
  followFromStadeum,
  followIndex,
  followRepository,
  forksOf,
  imagesFor,
  install,
  installFork,
  installFromRepository,
  installProgress,
  setSecret,
  uninstall,
  unfollow,
  unfollowIndex,
} = await import("./actions");
const { default: PackagesPage } = await import("./page");
const { runHere } = await import("../publishing/actions");

/** The Packages page as the admin signed in gets it, rendered. */
const page = async () => renderToStaticMarkup(await PackagesPage({ searchParams: Promise.resolve({}) }));

let fake: FakeStack;
const saved = { ...process.env };
let adminActor = "";

beforeAll(async () => {
  fake = await startFakeStack({ token: "packages-test-token" });
});
afterAll(async () => {
  await fake.close();
  await db.$disconnect();
});
beforeEach(async () => {
  Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl, STADEUM_ALLOWED_DOMAINS: "acme.test" });
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  await db.addedImage.deleteMany();
  await db.opsStatus.deleteMany();
  adminActor = (await admit("ada@acme.test")).user!.actor; // the first person: an admin
  await admit("ben@acme.test"); // a member
  who.email = "ada@acme.test";
  Object.assign(fake.state, { followed: [], installed: [], refusePackage: null, installMs: 0, installs: [], installWaits: false, requests: [] });
  Object.assign(fake.state, { repos: fakeRepos(), forks: new Map(), subscriptions: [], subscriptionPuts: [], opened: [], pullConflict: null, pushes: [] });
  fake.state.deploymentSecrets.clear();
  fake.state.strutEnv.clear();
  fake.state.packagesOmitMissing = false;
  fake.state.lightOmitsMissing = false;
  fake.state.imagesAnswering.clear();
  fake.state.secrets.clear();
  fake.state.apps = fake.state.apps.filter((a) => a.name.startsWith("strut/"));
});
afterEach(() => {
  process.env = { ...saved };
});

const LINK = `?install=openlaw/legal-desk&index=${STAKWORK_INDEX_KEY}&index_url=${encodeURIComponent(STAKWORK_INDEX_URL)}`;
const packageCalls = () => fake.state.requests.filter((r) => r.includes("/strut/packages") || r.includes("/strut/secrets"));

/** Install as the page does: start it, then read it until it ends. */
async function installed(pkg: string, index: string, digest?: string) {
  const r = await install(pkg, index, digest);
  if (r.status === undefined) return r;
  let w: Awaited<ReturnType<typeof installProgress>> = r;
  for (let reads = 0; w.status === "queued" || w.status === "running"; reads++) {
    if (reads > 20) throw new Error("the install never ended");
    w = await installProgress(r.id);
  }
  return w;
}

async function followStakwork() {
  const r = await followIndex(STAKWORK_INDEX_KEY, STAKWORK_INDEX_URL);
  if (r.error !== undefined) throw new Error(r.error);
  return r.index;
}

describe("the store's link", () => {
  it("follows the link's index on the admin's click, then installs only on the next", async () => {
    // The page reads the link and the indexes: the box follows none, so following comes first.
    const link = parseInstallLink(new URLSearchParams(LINK))!;
    expect(link).toEqual({ pkg: "openlaw/legal-desk", index: { key: STAKWORK_INDEX_KEY, url: STAKWORK_INDEX_URL } });
    expect(linkIndexState(link.index!, await listPackageIndexes())).toEqual({ state: "new", id: "index-stakwork-ai" });

    // Follow this index: filed under its host, by the link's key, its card read at once.
    const index = await followStakwork();
    expect(index).toMatchObject({ id: "index-stakwork-ai", key: STAKWORK_INDEX_KEY, urls: [STAKWORK_INDEX_URL], label: "index.stakwork.ai", read: { publishers: 2 } });
    expect(fake.state.followed).toEqual([{ id: "index-stakwork-ai", key: STAKWORK_INDEX_KEY, urls: [STAKWORK_INDEX_URL], label: "index.stakwork.ai" }]);
    expect(linkIndexState(link.index!, await listPackageIndexes())).toEqual({ state: "followed", id: "index-stakwork-ai" });

    // The confirmation's facts come from the search; nothing is installed yet.
    const found = await findPackages(link.pkg);
    if ("error" in found) throw new Error(found.error);
    const hit = found.hits.find((h) => h.package === link.pkg && h.index === "index-stakwork-ai")!;
    expect(hit).toMatchObject({ version: "1.0.0", digest: LEGAL_DESK.digest, publisher: "openlaw", license: "Apache-2.0" });
    expect(hit.detail).toMatchObject({ apps: [{ name: "desk", title: "Legal desk" }], workflows: 4, steps: 3, concepts: 12, can: { spends: true, acts: true, code: true } });
    expect(hit.detail?.secrets).toEqual(["COURTLISTENER_API_KEY", "GOOGLE_SERVICE_ACCOUNT_JSON", "SERPA_API_KEY"]);
    expect(fake.state.installed).toEqual([]);
    expect(packageCalls()).not.toContain("POST /strut/packages/install");

    // Install: through the index the hit came from, at the release reviewed, as the admin.
    // Strut answers at once (`wait: false`) and the page reads the install until it ends.
    const started = await install(hit.package, hit.index, hit.digest);
    expect(started).toEqual({ id: expect.stringMatching(/^inst_[0-9a-f]{16}$/), ref: "openlaw/legal-desk", door: "install", status: "queued", phase: "queued" });
    if (started.status === undefined) throw new Error(started.error);
    expect(fake.state.installs.map((i) => i.id)).toEqual([started.id]);
    const r = await installProgress(started.id);
    expect(r).toEqual({
      id: started.id,
      ref: "openlaw/legal-desk",
      door: "install",
      status: "done",
      result: {
        package: "openlaw/legal-desk",
        version: "1.0.0",
        already: false,
        missingSecrets: ["COURTLISTENER_API_KEY", "GOOGLE_SERVICE_ACCOUNT_JSON", "SERPA_API_KEY"],
        missingImages: [],
        warnings: [],
      },
    });
    expect(fake.state.installed.map((p) => [p.release.package, p.actor])).toEqual([["openlaw/legal-desk", adminActor]]);
    // Its app is in everyone's list now.
    expect((await listApps()).map((a) => a.name)).toContain("openlaw/legal-desk/desk");
  });

  it("follows again as the same index when the box already has the key, and never replaces another key at that address", async () => {
    await followStakwork();
    expect((await followStakwork()).id).toBe("index-stakwork-ai");
    expect(fake.state.followed).toHaveLength(1);

    const other = "y".repeat(52);
    const r = await followIndex(other, STAKWORK_INDEX_URL);
    expect(r.error).toMatch(/already follow an index at index\.stakwork\.ai with a different key/);
    expect(fake.state.followed.map((i) => i.key)).toEqual([STAKWORK_INDEX_KEY]);
  });

  it("refuses a key or an address strut would not follow, before asking it", async () => {
    expect((await followIndex("not-a-key", STAKWORK_INDEX_URL)).error).toMatch(/That key isn’t valid/);
    expect((await followIndex(STAKWORK_INDEX_KEY, "file:///etc/passwd")).error).toMatch(/starting https/);
    expect(packageCalls()).toEqual([]);
  });

  it("follows an index whose card can't be read, and says so", async () => {
    const r = await followIndex("y".repeat(52), "https://nowhere.example/index/catalog");
    expect(r.index).toMatchObject({ id: "nowhere-example" });
    expect(r.index?.error).toMatch(/package_index_unreachable/);
    const found = await findPackages("");
    expect("error" in found ? found.error : found.errors).toEqual([{ index: "nowhere-example", error: expect.stringMatching(/could not be read/) }]);
  });
});

describe("listing and search", () => {
  it("lists what is installed, its items and the keys it still needs", async () => {
    await followStakwork();
    await installed("openlaw/legal-desk", "index-stakwork-ai");
    fake.state.deploymentSecrets.set("SERPA_API_KEY", "serpa-secret");

    const [pkg] = await listPackages();
    expect(pkg).toMatchObject({ package: "openlaw/legal-desk", version: "1.0.0", digest: LEGAL_DESK.digest, door: "install" });
    expect(pkg!.source?.url).toBe(LEGAL_DESK.urls[0]);
    expect(pkg!.items.filter((i) => !i.helper).map((i) => i.name)).toContain("openlaw/legal-desk/research");
    expect(pkg!.items.find((i) => i.name === "openlaw/legal-desk/_http")).toMatchObject({ kind: "step", helper: true });
    // GET /secrets says names, never values.
    expect(await listDeploymentSecretNames()).toEqual(["SERPA_API_KEY"]);
    expect(secretsNeeded(pkg!, new Set(await listDeploymentSecretNames()))).toEqual(["COURTLISTENER_API_KEY", "GOOGLE_SERVICE_ACCOUNT_JSON"]);
  });

  it("searches the indexes the box follows, and finds nothing while it follows none", async () => {
    let found = await findPackages("");
    expect("error" in found ? found.error : found.hits).toEqual([]);
    await followStakwork();
    found = await findPackages("");
    expect("error" in found ? found.error : found.hits.map((h) => h.package)).toEqual(["openlaw/legal-desk", "stakwork/docs-digest"]);
    found = await findPackages("weekly digest");
    expect("error" in found ? found.error : found.hits.map((h) => h.package)).toEqual(["stakwork/docs-digest"]);
    expect("error" in found ? null : found.hits[0]!.detail?.can).toEqual(DOCS_DIGEST.detail!.can);
    expect(fake.state.requests).toContain("GET /strut/packages/search");
  });

  it("lists no package on the page until the admin types, except the one the store's link names", async () => {
    await followStakwork();
    fake.state.requests = [];
    const html = await page();
    expect(fake.state.requests).not.toContain("GET /strut/packages/search");
    expect(html).not.toContain("openlaw/legal-desk");
    expect(html).not.toContain("Nothing matches");

    // The link fills the box with its package, which is looked up at once.
    await PackagesPage({ searchParams: Promise.resolve({ install: "openlaw/legal-desk" }) });
    expect(fake.state.requests).toContain("GET /strut/packages/search");
  });

  it("says strut is not answering when it isn't", async () => {
    fake.state.down.strut = true;
    try {
      expect(await findPackages("")).toEqual({ error: expect.stringMatching(/isn’t answering/) });
    } finally {
      fake.state.down.strut = false;
    }
  });
});

describe("install's refusals", () => {
  it("says plainly when another version is installed, when nothing lists it, and when the box doesn't follow the index", async () => {
    // Strut takes the request, then refuses it as the install goes: the record says why.
    const lost = await installed("openlaw/legal-desk", "index-stakwork-ai");
    expect(lost).toMatchObject({ status: "failed", ref: "openlaw/legal-desk" });
    expect(lost.error).toMatch(/^You don’t follow that index any more\./);
    await followStakwork();
    expect((await installed("nobody/nothing", "index-stakwork-ai")).error).toMatch(/^No index you follow lists that publisher\./);
    expect((await installed("openlaw/legal-desk", "elsewhere")).error).toMatch(/^You don’t follow that index any more\./);

    await installed("openlaw/legal-desk", "index-stakwork-ai");
    // The index lists a newer release; the box has the old one.
    fake.state.indexes.get(STAKWORK_INDEX_KEY)!.releases[0]!.digest = `sha256:${"9".repeat(64)}`;
    const r = await installed("openlaw/legal-desk", "index-stakwork-ai", `sha256:${"9".repeat(64)}`);
    expect(r.error).toMatch(/^Another version is installed\. Uninstall it first\. Strut says: /);
    fake.state.indexes.get(STAKWORK_INDEX_KEY)!.releases[0]!.digest = LEGAL_DESK.digest;

    fake.state.refusePackage = { status: 409, error: "catalog_rollback: the catalog's seq 3 is below the 5 accepted" };
    expect((await installed("stakwork/docs-digest", "index-stakwork-ai")).error).toMatch(/^The publisher’s catalog failed its checks/);
  });

  it("says strut isn't answering when it can't start the install, and nothing starts", async () => {
    await followStakwork();
    process.env.STRUT_URL = "http://127.0.0.1:9"; // nothing listens there
    expect(await install("openlaw/legal-desk", "index-stakwork-ai")).toEqual({ error: "Strut isn’t answering. Nothing changed." });
    expect(fake.state.installs).toEqual([]);
  });

  it("refuses what isn't a package name, an index or a release before asking strut", async () => {
    for (const [pkg, index, digest] of [
      ["pk:abc/openlaw/legal-desk", "index-stakwork-ai", undefined],
      ["openlaw/legal-desk", "Bad Index", undefined],
      ["openlaw/legal-desk", "index-stakwork-ai", "sha256:short"],
    ] as const) {
      expect((await install(pkg, index, digest)).error).toBeTruthy();
    }
    expect(packageCalls()).toEqual([]);
  });
});

describe("an install as it goes", () => {
  it("says how far it is, phase by phase, and writes nothing until it ends", async () => {
    await followStakwork();
    fake.state.installMs = 60_000;
    const started = await install("openlaw/legal-desk", "index-stakwork-ai", LEGAL_DESK.digest);
    if (started.status === undefined) throw new Error(started.error);
    const rec = fake.state.installs.find((i) => i.id === started.id)!;
    // Halfway through strut's Concept pages.
    const at = rec.steps.findIndex((s) => s.phase === "concepts");
    rec.startedAt = Date.now() - ((at + 0.55) / rec.steps.length) * rec.ms;
    const w = await installProgress(started.id);
    expect(w).toEqual({ id: started.id, ref: "openlaw/legal-desk", door: "install", status: "running", phase: "concepts", package: "openlaw/legal-desk", done: 6, total: 12 });
    if (w.status === undefined) throw new Error(w.error);
    expect(installProgressText(w)).toEqual({ text: "Concepts 6 / 12", fraction: 0.5 });
    expect(fake.state.installed).toEqual([]);
    expect((await listApps()).map((a) => a.name)).not.toContain("openlaw/legal-desk/desk");

    // Then it ends, and the box has it.
    rec.startedAt = Date.now() - rec.ms - 1;
    expect(await installProgress(started.id)).toMatchObject({ status: "done", result: { package: "openlaw/legal-desk", version: "1.0.0", already: false } });
    expect(fake.state.installed.map((p) => p.release.package)).toEqual(["openlaw/legal-desk"]);
    expect((await listApps()).map((a) => a.name)).toContain("openlaw/legal-desk/desk");
  });

  it("shows an install another door started: the page reads strut's list of them", async () => {
    await followStakwork();
    fake.state.installMs = 60_000;
    // As a proposal someone accepted would: strut's install, not this page's.
    const other = await startPackageInstall("stakwork/docs-digest", {}, "someone-else");
    const running = (await listPackageInstalls()).filter((i) => i.finishedAt === undefined).map(installWatch);
    expect(running).toEqual([expect.objectContaining({ id: other.id, ref: "stakwork/docs-digest", door: "install" })]);
    expect(running[0]!.status === "queued" || running[0]!.status === "running").toBe(true);
    expect(fake.state.requests).toContain("GET /strut/packages/installs");
  });

  it("says when strut no longer knows the install, keeps trying while strut doesn't answer, and refuses what isn't an install", async () => {
    expect(await installProgress(`inst_${"0".repeat(16)}`)).toEqual({ error: expect.stringMatching(/^This install is no longer tracked/), retry: false });
    fake.state.down.strut = true;
    try {
      expect(await installProgress(`inst_${"0".repeat(16)}`)).toEqual({ error: expect.stringMatching(/isn’t answering/), retry: true });
    } finally {
      fake.state.down.strut = false;
    }
    fake.state.requests = [];
    expect(await installProgress("../../secrets")).toEqual({ error: "That isn’t an install.", retry: false });
    expect(packageCalls()).toEqual([]);
  });

  it("takes a strut from before `wait`, which answers once the install is done", async () => {
    await followStakwork();
    fake.state.installWaits = true;
    expect(await install("openlaw/legal-desk", "index-stakwork-ai")).toMatchObject({ id: "", status: "done", result: { package: "openlaw/legal-desk", version: "1.0.0", already: false } });
    expect(fake.state.installed.map((p) => p.release.package)).toEqual(["openlaw/legal-desk"]);
  });
});

describe("uninstall", () => {
  it("uninstalls, takes its apps out of everyone's list, and says what it kept", async () => {
    await followStakwork();
    await installed("openlaw/legal-desk", "index-stakwork-ai");
    fake.state.installed[0]!.modified.push("openlaw/legal-desk/research");

    const r = await uninstall("openlaw/legal-desk");
    expect(r.kept).toEqual([{ kind: "workflow", name: "openlaw/legal-desk/research", reason: expect.any(String) }]);
    expect(r.removed?.map((i) => i.name)).toContain("openlaw/legal-desk/desk");
    expect(await listPackages()).toEqual([]);
    expect((await listApps()).map((a) => a.name)).not.toContain("openlaw/legal-desk/desk");
    expect(fake.state.requests).toContain("DELETE /strut/packages/openlaw/legal-desk");
  });

  it("says plainly when a run is in flight, or the distro owns it", async () => {
    await followStakwork();
    await installed("openlaw/legal-desk", "index-stakwork-ai");
    fake.state.refusePackage = { status: 409, error: "package_busy: openlaw/legal-desk/research has a run in flight" };
    expect((await uninstall("openlaw/legal-desk")).error).toMatch(/^One of its workflows is running\. Try again once the run is done\./);
    expect(await listPackages()).toHaveLength(1);

    fake.state.installed[0]!.door = "distro";
    expect((await uninstall("openlaw/legal-desk")).error).toMatch(/managed automatically/);
    expect((await uninstall("acme/nothing")).error).toMatch(/^That package isn’t installed\./);
  });
});

describe("a missing secret", () => {
  it("sets a key an installed package reads, write-only, into strut's store", async () => {
    await followStakwork();
    await installed("openlaw/legal-desk", "index-stakwork-ai");
    expect(await setSecret("COURTLISTENER_API_KEY", "  cl-secret  ")).toEqual({});
    expect(fake.state.deploymentSecrets.get("COURTLISTENER_API_KEY")).toBe("cl-secret");
    const [pkg] = await listPackages();
    expect(secretsNeeded(pkg!, new Set(await listDeploymentSecretNames()))).toEqual(["GOOGLE_SERVICE_ACCOUNT_JSON", "SERPA_API_KEY"]);
  });

  it("refuses a name no installed package reads, a setting stadeum keeps, and an empty value", async () => {
    await followStakwork();
    await installed("openlaw/legal-desk", "index-stakwork-ai");
    expect((await setSecret("GITHUB_TOKEN", "x")).error).toMatch(/No installed package needs that key/);
    expect((await setSecret("STRUT_DEFAULT_MODEL", "x")).error).toMatch(/No installed package needs that key/);
    expect((await setSecret("SERPA_API_KEY", "   ")).error).toMatch(/Paste the value first/);
    expect([...fake.state.deploymentSecrets.keys()]).toEqual([]);
  });

  it("asks for no key strut has from its environment, as a box's PODS_URL and PODS_TOKEN; an older strut's page asks as before", async () => {
    fake.state.installed.push({ release: STADEUM_PODS, door: "distro", source: { ref: "subscription:strut-software/strut-pods" }, modified: [] });
    fake.state.strutEnv.add("PODS_URL");
    fake.state.strutEnv.add("PODS_TOKEN");
    expect((await listPackages())[0]).toMatchObject({ package: "stadeum/pods", secrets: ["PODS_TOKEN", "PODS_URL"], missing: { secrets: [] } });
    // The full status, which the page reads after it draws, asks for neither.
    const needs = async () => ((await (await packagesStatus()).json()) as { needs: Record<string, string[]> }).needs["stadeum/pods"];
    expect(await needs()).toEqual([]);

    // The page draws from the light list, which doesn't say what is missing (strut keeps that for the full
    // list): its guess, from the store's names, says both, and the row waits for the full status to open.
    fake.state.lightOmitsMissing = true;
    expect((await listPackages({ light: true }))[0]?.missing).toBeUndefined();
    let html = await page();
    expect(html).toContain("Checking what each package still needs…");
    expect(html).toContain("<details");
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);

    // One gone from strut's environment: only that one is asked for.
    fake.state.strutEnv.delete("PODS_TOKEN");
    expect(await needs()).toEqual(["PODS_TOKEN"]);
    fake.state.lightOmitsMissing = false;

    // A strut from before it said what is missing: the store's names, as before.
    fake.state.packagesOmitMissing = true;
    expect((await listPackages())[0]?.missing).toBeUndefined();
    html = await page();
    expect(html).toContain('for="secret-PODS_URL"');
  });

  it("offers no box-wide field for a secret a package reads only when set, nor one its own steps manage, a person's own, and refuses to set either; a required one still gets one", async () => {
    await followStakwork();
    await installed("openlaw/legal-desk", "index-stakwork-ai");
    const started = await installFromRepository(`${STRUT_GITHUB_REPO}@stable`);
    if (started.status === undefined) throw new Error(started.error);
    expect(await installProgress(started.id)).toMatchObject({ status: "done", result: { package: "stadeum/github", missingSecrets: [] } });

    // Strut reports what its steps read, which of those they read only when set, and what they provide.
    const listed = await listPackages();
    const github = listed.find((p) => p.package === "stadeum/github")!;
    const desk = listed.find((p) => p.package === "openlaw/legal-desk")!;
    expect(github).toMatchObject({ secrets: ["GITHUB_TOKEN"], optional: ["GITHUB_TOKEN"], provides: { secrets: ["GITHUB_TOKEN"] } });
    expect(desk).toMatchObject({ secrets: ["COURTLISTENER_API_KEY", "GOOGLE_SERVICE_ACCOUNT_JSON", "SERPA_API_KEY", "PACER_LOGIN"], optional: ["PACER_LOGIN"] });
    expect(desk.provides).toBeUndefined();
    const names = new Set(await listDeploymentSecretNames());
    expect(secretsNeeded(github, names)).toEqual([]);
    expect(secretsNeeded(desk, names)).toEqual(["COURTLISTENER_API_KEY", "GOOGLE_SERVICE_ACCOUNT_JSON", "SERPA_API_KEY"]);

    const html = await page();
    expect(html).toContain('for="secret-COURTLISTENER_API_KEY"');
    expect(html).not.toContain('for="secret-PACER_LOGIN"');
    expect(html).not.toContain('for="secret-GITHUB_TOKEN"');
    // Nor is a person's token said to be the box's, set.
    expect(html).not.toMatch(/Keys set: <span[^>]*>GITHUB_TOKEN/);

    expect((await setSecret("GITHUB_TOKEN", "a-box-token")).error).toMatch(/No installed package needs that key/);
    expect((await setSecret("PACER_LOGIN", "a-login")).error).toMatch(/No installed package needs that key/);
    expect(await setSecret("COURTLISTENER_API_KEY", "cl-secret")).toEqual({});
    expect([...fake.state.deploymentSecrets.keys()]).toEqual(["COURTLISTENER_API_KEY"]);
  });
});

describe("a package's own image", () => {
  const TOKEN = "BROWSER_MCP_TOKEN";
  const NAME = "unblockable-browser";
  const at = (version: string, d: string) => `ghcr.io/conceptivehq/unblockable-browser:${version}@sha256:${d.repeat(64)}`;
  const IMAGE = BROWSER_IMAGE;
  const BROWSER = UNBLOCKABLE_BROWSER;
  const releases = () => fake.state.indexes.get(STAKWORK_INDEX_KEY)!.releases;
  /** Installed as a person installs it, through the index: what its done view says. */
  async function installBrowser() {
    await followStakwork();
    const w = await installed(BROWSER.package, "index-stakwork-ai");
    if (w.status !== "done") throw new Error(`not installed: ${JSON.stringify(w)}`);
    return w.result;
  }
  /** The same image asked for by another package, installed beside it. */
  const alsoAsks = (pkg: string) => fake.state.installed.push({ release: { ...structuredClone(BROWSER), package: pkg }, door: "install", modified: [] });
  const ownerOf = async (name = NAME) => (await db.addedImage.findUnique({ where: { name } }))?.package;
  const opsSays = async (services: OpsStatus["services"]) => {
    const req = new Request("http://stadeum-ui:3000/api/ops/status", {
      method: "PUT",
      headers: { Authorization: `Bearer ${fake.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phase: "idle", version: "ops-1", services }),
    });
    expect((await putStatus(req)).status).toBe(204);
  };

  beforeEach(() => {
    releases().push(structuredClone(BROWSER));
  });
  afterEach(() => {
    releases().splice(0, releases().length, ...releases().filter((r) => r.package !== BROWSER.package));
  });

  it("asks for it at install, never runs it unasked, and Add runs it as declared: its token made and given to strut, the limits as typed", async () => {
    const done = await installBrowser();
    expect(done.missingImages).toEqual([NAME]);
    expect(await imagesFor(BROWSER.package)).toEqual([{ want: IMAGE, state: "add" }]);
    const html = await page();
    expect(html).toContain("Needs an image");
    expect(html).toContain(IMAGE.image);
    expect(html).toContain("Runs Chromium");
    expect(html).toContain(TOKEN);
    expect(html).toContain(">Add</button>");
    expect(await imagesForOps()).toEqual([]);

    expect(await addImage(BROWSER.package, NAME, { cpus: "1.5", memoryGb: "3", values: {} })).toEqual({});
    const [runs] = await imagesForOps();
    expect(runs).toMatchObject({ name: NAME, image: IMAGE.image, chromium: true, keep: IMAGE.keep, cpus: 1.5, memoryGb: 3 });
    expect(runs!.env[TOKEN]).toMatch(/^[\w-]{43}$/);
    expect(fake.state.deploymentSecrets.get(TOKEN)).toBe(runs!.env[TOKEN]);
    expect(await ownerOf()).toBe(BROWSER.package);

    // Asked no more: the image is there, not answering until its container is up.
    let now = await page();
    expect(now).not.toContain("Needs an image");
    expect(now).toContain("not answering yet");
    fake.state.imagesAnswering.add(NAME);
    now = await page();
    expect(now).not.toContain("not answering yet");
    expect(await imagesFor(BROWSER.package)).toEqual([{ want: IMAGE, state: "added" }]);
  });

  it("takes a value the admin types, and leaves the limits to ops when they are cleared", async () => {
    await installBrowser();
    expect(await addImage(BROWSER.package, NAME, { cpus: "", memoryGb: "", values: { [TOKEN]: " a-token-the-admin-typed-in " } })).toEqual({});
    const [runs] = await imagesForOps();
    expect(runs!.env).toEqual({ [TOKEN]: "a-token-the-admin-typed-in" });
    expect(runs!.cpus).toBeUndefined();
    expect(runs!.memoryGb).toBeUndefined();
    expect(fake.state.deploymentSecrets.get(TOKEN)).toBe("a-token-the-admin-typed-in");
    // A name it doesn't declare is not one to add.
    expect(await addImage(BROWSER.package, "search-tools")).toEqual({ error: "conceptive/unblockable-browser doesn’t ask for that image." });
    expect(await addImage("acme/nothing", NAME)).toEqual({ error: "acme/nothing doesn’t ask for that image." });
  });

  it("offers Update image for a new version: the old one runs until the admin accepts, then the new one, with its token and limits", async () => {
    await installBrowser();
    await addImage(BROWSER.package, NAME);
    const [first] = await imagesForOps();
    expect(first).toMatchObject({ cpus: 2, memoryGb: 2 });

    // An update of the package names the next version.
    fake.state.installed[0]!.release.requires!.images![0]!.image = at("0.4.0", "5");
    expect(await page()).toContain("Update image");
    expect(await imagesFor(BROWSER.package)).toMatchObject([{ state: "update", runs: IMAGE.image }]);
    expect((await imagesForOps())[0]!.image).toBe(IMAGE.image);

    expect(await addImage(BROWSER.package, NAME)).toEqual({});
    const [next] = await imagesForOps();
    expect(next).toMatchObject({ image: at("0.4.0", "5"), cpus: 2, memoryGb: 2 });
    expect(next!.env).toEqual(first!.env);
    expect(await page()).not.toContain("Update image");
  });

  it("says whose a taken name is and offers no Add: one added by hand, another package's, a service of the stack's", async () => {
    await installBrowser();
    await saveImage({ name: NAME, image: "ghcr.io/acme/other:1.0.0", chromium: false, keep: "", cpus: "", memoryGb: "", settings: [] });
    const html = await page();
    expect(html).toContain("is taken by an image added on Updates");
    expect(html).not.toContain(">Add</button>");
    expect(await addImage(BROWSER.package, NAME)).toEqual({ error: "unblockable-browser is taken by an image added on Updates." });
    expect((await imagesForOps()).map((i) => i.image)).toEqual(["ghcr.io/acme/other:1.0.0"]);

    await db.addedImage.deleteMany();
    alsoAsks("acme/browser");
    expect(await addImage("acme/browser", NAME)).toEqual({});
    expect(await addImage(BROWSER.package, NAME)).toEqual({ error: "unblockable-browser is taken by acme/browser’s image." });
    expect(await page()).toContain("is taken by acme/browser’s image");
    expect(await ownerOf()).toBe("acme/browser");

    await db.addedImage.deleteMany();
    await opsSays([{ service: NAME, image: "ghcr.io/stakwork/browser:1" }]);
    expect(await addImage(BROWSER.package, NAME)).toEqual({ error: "unblockable-browser is taken by one of this box’s services." });
    expect(await imagesForOps()).toEqual([]);
  });

  it("goes when the package that asked for it is uninstalled, unless another installed package declares it; one added by hand stays", async () => {
    await installBrowser();
    await addImage(BROWSER.package, NAME);
    await saveImage({ name: "search-tools", image: "ghcr.io/acme/search-tools:1.2.0", chromium: false, keep: "", cpus: "", memoryGb: "", settings: [] });
    alsoAsks("acme/browser");

    expect((await uninstall(BROWSER.package)).error).toBeUndefined();
    expect(await ownerOf()).toBe("acme/browser");
    expect(await imagesFor("acme/browser")).toEqual([{ want: IMAGE, state: "added" }]);

    expect((await uninstall("acme/browser")).error).toBeUndefined();
    expect((await imagesForOps()).map((i) => i.name)).toEqual(["search-tools"]);
  });

  it("is taken on by the next package to declare it, once the one that asked was uninstalled elsewhere", async () => {
    await installBrowser();
    await addImage(BROWSER.package, NAME);
    // Uninstalled through strut itself: the image stays, and the next package to ask has it.
    fake.state.installed = [];
    alsoAsks("acme/browser");
    expect(await imagesFor("acme/browser")).toEqual([{ want: IMAGE, state: "added" }]);
    fake.state.installed[0]!.release.requires!.images![0]!.image = at("0.4.0", "5");
    expect(await addImage("acme/browser", NAME)).toEqual({});
    expect(await ownerOf()).toBe("acme/browser");
  });
});

describe("your fork of a package kept in git", () => {
  const FORK = "https://github.com/ada/strut-code";
  const SOURCE = `git+${STRUT_CODE_REPO}@main`;
  /** The index lists stadeum/code from its repository, which has two forks on GitHub: Ada's, and one she can't push to. */
  function listedFromGit() {
    const releases = fake.state.indexes.get(STAKWORK_INDEX_KEY)!.releases;
    releases.push({ ...structuredClone(STADEUM_CODE), source: SOURCE });
    fake.state.repos.set(FORK, structuredClone(fake.state.repos.get(STRUT_CODE_REPO)!));
    fake.state.forks.set(STRUT_CODE_REPO.toLowerCase(), [
      { name: "ada/strut-code", url: FORK, push: true },
      { name: "eve/strut-code", url: "https://github.com/eve/strut-code", push: false },
    ]);
    return () => void releases.pop();
  }

  it("is offered once she has connected GitHub, and installs in the package's place, ready to edit", async () => {
    const unlist = listedFromGit();
    try {
      await followStakwork();
      const found = await findPackages("code");
      const hit = "hits" in found ? found.hits.find((h) => h.package === "stadeum/code") : undefined;
      expect(hit?.source).toBe(SOURCE);
      // A package from a publisher's catalog names no repository.
      expect("hits" in found && found.hits.every((h) => h.package === "stadeum/code" || h.source === undefined)).toBe(true);

      // No GitHub account connected: nobody to ask as, so no fork.
      expect(await forksOf(SOURCE)).toEqual([]);
      fake.state.secrets.set(`${adminActor}/GITHUB_TOKEN`, "ghu_ada");
      expect(await forksOf(SOURCE)).toEqual([{ name: "ada/strut-code", url: FORK }]);
      // The folder a package is kept in goes with the fork.
      expect(await forksOf(`git+${STRUT_CODE_REPO}@main#packages/code`)).toEqual([{ name: "ada/strut-code", url: FORK, path: "packages/code" }]);

      const done = await installFork(FORK);
      expect(done).toEqual({ package: "stadeum/code", missingSecrets: expect.any(Array), missingImages: [] });
      expect(fake.state.opened.map((o) => [o.package, o.url, o.by])).toEqual([["stadeum/code", FORK, adminActor]]);
      expect((await listPackages()).map((p) => [p.package, p.door, p.source?.ref])).toEqual([["stadeum/code", "repo", `git+${FORK}@main`]]);
    } finally {
      unlist();
    }
  });

  it("asks strut for nothing that is not a git ref or a GitHub fork, and says so when strut refuses", async () => {
    const unlist = listedFromGit();
    try {
      fake.state.secrets.set(`${adminActor}/GITHUB_TOKEN`, "ghu_ada");
      fake.state.requests = [];
      expect(await forksOf("pk:abc/openlaw/legal-desk")).toEqual([]);
      expect(await forksOf(STRUT_CODE_REPO)).toEqual([]);
      expect(await installFork("https://gitlab.com/ada/strut-code")).toEqual({ error: "That isn’t a fork." });
      expect(await installFork(`${FORK}/tree/main`)).toEqual({ error: "That isn’t a fork." });
      expect(await installFork(FORK, "../elsewhere")).toEqual({ error: "That isn’t a folder." });
      expect(packageCalls()).toEqual([]);

      // Installed by name already: strut refuses to open the fork over it, and the page says why.
      await followStakwork();
      await installed("stadeum/code", "index-stakwork-ai");
      const refused = await installFork(FORK);
      expect(refused.error).toMatch(/already installed/i);
      expect(fake.state.opened).toEqual([]);
    } finally {
      unlist();
    }
  });
});

describe("who may", () => {
  it("refuses a member every read and write, sending them home, and strut sees nothing", async () => {
    await followStakwork();
    fake.state.requests = [];
    who.email = "ben@acme.test";
    const home = expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/;/) });
    await expect(findPackages("")).rejects.toEqual(home);
    await expect(install("openlaw/legal-desk", "index-stakwork-ai")).rejects.toEqual(home);
    await expect(installProgress(`inst_${"0".repeat(16)}`)).rejects.toEqual(home);
    await expect(uninstall("openlaw/legal-desk")).rejects.toEqual(home);
    await expect(followIndex(STAKWORK_INDEX_KEY, STAKWORK_INDEX_URL)).rejects.toEqual(home);
    await expect(unfollowIndex("index-stakwork-ai")).rejects.toEqual(home);
    await expect(setSecret("COURTLISTENER_API_KEY", "x")).rejects.toEqual(home);
    await expect(addImage("conceptive/unblockable-browser", "unblockable-browser")).rejects.toEqual(home);
    await expect(imagesFor("conceptive/unblockable-browser")).rejects.toEqual(home);
    await expect(followRepository(`git+${STRUT_CODE_REPO}`)).rejects.toEqual(home);
    await expect(installFromRepository(`git+${STRUT_CODE_REPO}`)).rejects.toEqual(home);
    await expect(checkFollowed("strut-code-00000000")).rejects.toEqual(home);
    await expect(followedProgress("strut-code-00000000")).rejects.toEqual(home);
    await expect(unfollow("strut-code-00000000")).rejects.toEqual(home);
    await expect(forksOf(`git+${STRUT_CODE_REPO}@main`)).rejects.toEqual(home);
    await expect(installFork("https://github.com/ben/strut-code")).rejects.toEqual(home);
    // Nor the Software card, nor the page it is on.
    await expect(followRepository(SOFTWARE_REF)).rejects.toEqual(home);
    await expect(PackagesPage({ searchParams: Promise.resolve({}) })).rejects.toEqual(home);
    expect(packageCalls()).toEqual([]);
    expect(fake.state.installed).toEqual([]);
    expect(fake.state.subscriptionPuts).toEqual([]);
  });

  it("sends someone signed out to sign in", async () => {
    who.email = null;
    await expect(install("openlaw/legal-desk", "index-stakwork-ai")).rejects.toEqual(expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/signin;/) }));
  });

  it("lets an admin stop following an index", async () => {
    await followStakwork();
    expect(await unfollowIndex("index-stakwork-ai")).toEqual({});
    expect(fake.state.followed).toEqual([]);
  });
});

/** Wait for a read of something the box follows to end, as the page does: its last read newer than `before`, nothing installing. */
async function readEnds(id: string, before?: string) {
  for (let looks = 0; looks < 100; looks++) {
    const r = await followedProgress(id, before);
    if (r.error !== undefined) throw new Error(r.error);
    if (!r.followed) throw new Error(`${id} isn't followed`);
    if (r.followed.checkedAt && r.followed.checkedAt !== before && !r.install) return r.followed;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error("the read never ended");
}

describe("from a repository", () => {
  const CODE = `git+${STRUT_CODE_REPO}@main`;
  const idOf = (ref: string) => {
    const r = parseRepositoryRef(ref);
    if ("error" in r) throw new Error(r.error);
    return subscriptionIdOf(r);
  };

  it("says what is wrong with a ref that isn't a repository's address, and sends strut nothing", async () => {
    for (const [ref, why] of [
      ["", /Enter the repo’s address/],
      ["stakwork/strut-code", /isn’t a repository’s address/],
      ["git+ftp://example.test/a/b", /starts with https/],
      ["git@github.com:stakwork/strut-code.git", /not SSH/],
      ["git+https://bob:hunter2@example.test/acme/tools", /Leave the name and password out/],
      ["git+https://example.test/tools", /needs an owner and a name/],
      ["git+https://example.test/acme/tools@", /Add a branch after @/],
      ["git+https://example.test/acme/tools@bad..name", /isn’t a branch’s name/],
      ["git+https://example.test/acme/tools#", /Add a folder after #/],
      ["git+https://example.test/acme/tools#../etc", /isn’t a folder/],
      ["https://example.test/acme/tools?tab=readme", /Remove the \?/],
    ] as const) {
      expect((await followRepository(ref)).error).toMatch(why);
      expect((await installFromRepository(ref)).error).toMatch(why);
    }
    // A commit never moves: it installs once, and isn't followed.
    expect((await followRepository(`${CODE.replace("@main", "")}@${"a1".repeat(20)}`)).error).toMatch(/A commit can’t be kept up to date/);
    expect(packageCalls()).toEqual([]);
    // The address alone is taken as the ref strut wants.
    expect(parseRepositoryRef(" https://example.test/acme/tools/ ")).toMatchObject({ ref: "git+https://example.test/acme/tools", source: "example.test/acme/tools" });
  });

  it("follows a repository as this admin: the actor beside the key, never a person in the body, and the package is theirs", async () => {
    const r = await followRepository(CODE);
    if (r.error !== undefined) throw new Error(r.error);
    const id = idOf(CODE);
    expect(r.followed).toMatchObject({ id, ref: CODE, actor: adminActor, whose: "ada@acme.test", mine: true });
    expect(fake.state.subscriptionPuts).toEqual([{ id, actor: adminActor, body: { ref: CODE } }]);

    // Strut reads it behind the answer; the page follows the read.
    const done = await readEnds(id, r.before);
    expect(done).toMatchObject({ applied: { commit: "a1".repeat(20) }, packages: [{ package: "stadeum/code", version: "0.1.0", diverged: [] }], mine: true });
    expect(done.error).toBeUndefined();
    expect(fake.state.installed.map((p) => [p.release.package, p.door, p.actor, p.source?.ref])).toEqual([["stadeum/code", "distro", adminActor, `subscription:${id}`]]);
    expect((await listPackages())[0]).toMatchObject({ package: "stadeum/code", door: "distro", source: { ref: `subscription:${id}` }, commit: "a1".repeat(20) });
    expect((await listApps()).map((a) => a.name)).toContain("stadeum/code/code");
  });

  it("follows the same repository again as the same subscription: on another branch, or as another admin, whose it then is", async () => {
    const first = await followRepository(`${STRUT_CODE_REPO}.git`);
    if (first.error !== undefined) throw new Error(first.error);
    await readEnds(first.followed.id);
    const cy = (await admit("cy@acme.test")).user!;
    await db.user.update({ where: { id: cy.id }, data: { role: "admin" } });
    who.email = "cy@acme.test";
    const again = await followRepository(CODE);
    if (again.error !== undefined) throw new Error(again.error);
    expect(again.followed.id).toBe(first.followed.id);
    expect(fake.state.subscriptions).toHaveLength(1);
    expect(fake.state.subscriptions[0]).toMatchObject({ ref: CODE, actor: cy.actor });
    expect(again.followed).toMatchObject({ actor: cy.actor, whose: "cy@acme.test", mine: true });
  });

  it("installs one once: a person's install of the ref, as this admin, followed as any install is, and the box follows nothing", async () => {
    const started = await installFromRepository(`${STRUT_CODE_REPO}@v0.1.0`);
    if (started.status === undefined) throw new Error(started.error);
    expect(started).toMatchObject({ ref: `git+${STRUT_CODE_REPO}@v0.1.0`, door: "install" });
    const w = await installProgress(started.id);
    expect(w).toMatchObject({ status: "done", result: { package: "stadeum/code", version: "0.1.0", already: false } });
    expect(fake.state.installed.map((p) => [p.release.package, p.door, p.actor, p.source?.ref])).toEqual([["stadeum/code", "install", adminActor, `git+${STRUT_CODE_REPO}@v0.1.0`]]);
    expect(fake.state.subscriptionPuts).toEqual([]);
    // Installed by a person, it is theirs to uninstall; a followed one is the distro's.
    expect((await uninstall("stadeum/code")).error).toBeUndefined();
  });

  it("says why a private repository can't be read, and which account to connect; once it can, waits for its key, then installs", async () => {
    Object.assign(process.env, { CONNECT_GITHUB_CLIENT_ID: "Iv23.test", CONNECT_GITHUB_CLIENT_SECRET: "test-secret" });
    const offers = await connectOffers();
    expect(offers).toEqual([{ id: "github", name: "GitHub", secrets: ["GITHUB_TOKEN"], hosts: ["github.com"] }]);

    const ref = `git+${ACME_TOOLS_REPO}#package`;
    const r = await followRepository(ref);
    if (r.error !== undefined) throw new Error(r.error);
    const denied = await readEnds(r.followed.id);
    expect(denied.error).toMatch(/^package_repo_denied: .* this subscription is .*'s, and is read with their own GITHUB_TOKEN alone/);
    expect(connectFor(refusalCode(denied.error), denied.error!, offers, denied.tokenSecret)).toEqual(offers[0]);
    expect(fake.state.installed).toEqual([]);
    // Once to install: the same refusal, the same account.
    const once = await installFromRepository(ref);
    if (once.status === undefined) throw new Error(once.error);
    const failed = await installProgress(once.id);
    if (failed.status !== "failed") throw new Error("it installed");
    expect(failed.error).toMatch(/^Can’t read that repo/);
    expect(connectFor(failed.code, failed.error, offers)).toEqual(offers[0]);

    // The admin connects their own account (the seam writes their GITHUB_TOKEN); a deployment's value is never read for it.
    fake.state.deploymentSecrets.set("GITHUB_TOKEN", "the-box-token");
    let c = await checkFollowed(r.followed.id);
    if (c.error !== undefined) throw new Error(c.error);
    expect((await readEnds(r.followed.id, c.before)).error).toMatch(/^package_repo_denied/);
    fake.state.secrets.set(`${adminActor}/GITHUB_TOKEN`, "ghu_ada");
    c = await checkFollowed(r.followed.id);
    if (c.error !== undefined) throw new Error(c.error);
    const waiting = await readEnds(r.followed.id, c.before);
    expect(waiting).toMatchObject({ waiting: { secrets: ["ACME_API_KEY"] }, packages: [] });
    expect(waiting.error).toBeUndefined();

    // The key it waits for may be set here, and it is read again at once.
    expect(await setSecret("ACME_API_KEY", "acme-key")).toEqual({});
    const installed = await readEnds(r.followed.id, waiting.checkedAt);
    expect(installed).toMatchObject({ packages: [{ package: "acme/tools", version: "1.2.0" }] });
    expect(installed.waiting).toBeUndefined();
  });

  it("offers no account to connect for a host no secret serves, as strut says it", async () => {
    Object.assign(process.env, { CONNECT_GITHUB_CLIENT_ID: "Iv23.test", CONNECT_GITHUB_CLIENT_SECRET: "test-secret" });
    // Strut's words (src/packages/git-source.ts), with no `tokenSecret` on the subscription: no account would be read.
    const words =
      "package_repo_denied: git+https://git.acme.test/acme/tools: https://git.acme.test/acme/tools asked for credentials — the repository is private or does not exist, and no secret serves git.acme.test here: a package declares the one that does (provides.git in its strut.yaml)";
    expect(connectFor(refusalCode(words), words, await connectOffers(), undefined)).toBeUndefined();
  });

  it("checks it now, and stops following it: what it installed is uninstalled with it", async () => {
    fake.state.installMs = 30;
    const r = await followRepository(CODE);
    if (r.error !== undefined) throw new Error(r.error);
    const read = await readEnds(r.followed.id);

    // The branch moves: Check now reads it again, and the page sees its install going.
    const main = fake.state.repos.get(STRUT_CODE_REPO)!.refs.main!;
    Object.assign(main, { commit: "c3".repeat(20), release: { ...main.release, version: "0.2.0", digest: `sha256:${"5e".repeat(32)}` } });
    const c = await checkFollowed(r.followed.id);
    expect(c).toEqual({ before: read.checkedAt });
    let sawInstall = false;
    for (let looks = 0; looks < 100 && !sawInstall; looks++) {
      const p = await followedProgress(r.followed.id, read.checkedAt);
      sawInstall = !!(p.error === undefined && p.install?.door === "distro");
    }
    expect(sawInstall).toBe(true);
    expect(await readEnds(r.followed.id, read.checkedAt)).toMatchObject({ applied: { commit: "c3".repeat(20) }, packages: [{ package: "stadeum/code", version: "0.2.0" }] });

    // A person's uninstall can't take what the box follows; stopping does.
    expect((await uninstall("stadeum/code")).error).toMatch(/managed automatically/);
    expect(await unfollow(r.followed.id)).toEqual({ uninstalled: ["stadeum/code"] });
    expect(fake.state.subscriptions).toEqual([]);
    expect(await listPackages()).toEqual([]);
    expect((await listApps()).map((a) => a.name)).not.toContain("stadeum/code/code");
    expect(await followedProgress(r.followed.id)).toEqual({ followed: null });
    expect((await checkFollowed(r.followed.id)).error).toMatch(/isn’t followed any more/);
    expect((await unfollow("../../secrets")).error).toBe("That isn’t followed.");
  });
});

describe("a bundle, and the Software card", () => {
  const PARTS = [`git+${STRUT_GITHUB_REPO}@stable`, `git+${STRUT_PODS_REPO}@stable`, `git+${STRUT_CODE_REPO}@stable`];
  const idOf = (ref: string) => {
    const r = parseRepositoryRef(ref);
    if ("error" in r) throw new Error(r.error);
    return subscriptionIdOf(r);
  };
  const SOFTWARE = idOf(SOFTWARE_REF);
  /** A bundle's three parts, in its order. */
  const partsOf = (f: Followed) => {
    expect(f.parts).toHaveLength(3);
    return f.parts as [Followed, Followed, Followed];
  };
  /** What the box follows, as the page reads it. */
  const followedNow = async () => {
    const r = await followedProgress(SOFTWARE);
    if (r.error !== undefined) throw new Error(r.error);
    return r.followed;
  };

  it("follows the bundle as the admin who adds Software: one PUT of its ref alone, and every part it brings is theirs", async () => {
    expect(SOFTWARE_REF).toBe(`git+${STRUT_SOFTWARE_REPO}@stable`);
    let html = await page();
    expect(html).toContain(SOFTWARE_WORDS);
    expect(html).toContain("Add Software");
    expect(html).not.toContain("Remove Software");

    const r = await followRepository(SOFTWARE_REF);
    if (r.error !== undefined) throw new Error(r.error);
    expect(r.followed).toMatchObject({ id: SOFTWARE, ref: SOFTWARE_REF, actor: adminActor, whose: "ada@acme.test", mine: true });
    // One subscription, as this admin beside the key: no person, no secret, no package named.
    expect(fake.state.subscriptionPuts).toEqual([{ id: SOFTWARE, actor: adminActor, body: { ref: SOFTWARE_REF } }]);

    const done = await readEnds(SOFTWARE, r.before);
    expect(done.applied?.bundle).toEqual({ package: "stadeum/software", version: "0.1.0", refs: PARTS });
    expect(done.parts?.map((p) => [p.ref, p.actor, p.whose, p.mine])).toEqual(PARTS.map((ref) => [ref, adminActor, "ada@acme.test", true]));
    const [github, pods, code] = partsOf(done);
    expect(github).toMatchObject({ applied: { commit: "d4".repeat(20) }, packages: [{ package: "stadeum/github", version: "0.1.0" }], tokenSecret: "GITHUB_TOKEN" });
    expect(pods).toMatchObject({ waiting: { secrets: ["PODS_TOKEN", "PODS_URL"] }, packages: [] });
    expect(code).toMatchObject({ packages: [{ package: "stadeum/code", version: "0.1.0" }] });
    // The bundle's own: nothing installed of it, and its parts' packages and waits together.
    expect(done.applied?.packages).toEqual([]);
    expect(done.packages.map((p) => p.package)).toEqual(["stadeum/github", "stadeum/code"]);
    expect(done.waiting).toEqual({ secrets: ["PODS_TOKEN", "PODS_URL"] });
    expect(followedState(done)).toEqual({ tone: "attention", label: "Waiting for keys" });
    // Each package went in as this admin's, under its part, which names the bundle.
    expect(fake.state.installed.map((p) => [p.release.package, p.door, p.actor, followedIdOf(p.source?.ref), followedBySource([done], p.source?.ref)?.part?.ref])).toEqual([
      ["stadeum/github", "distro", adminActor, SOFTWARE, PARTS[0]],
      ["stadeum/code", "distro", adminActor, SOFTWARE, PARTS[2]],
    ]);
    expect(followedSourceOf(fake.state.installed[0]!.source?.ref)).toEqual({ id: SOFTWARE, part: github.id });

    // Software is one row, by where it is kept, that opens to its parts and what each installed.
    expect(softwareOf([done])).toBe(done);
    html = await page();
    expect(html).toContain("Remove Software");
    expect(html).not.toContain("Add Software");
    expect(html.match(/<details/g)).toHaveLength(1);
    expect(html).toMatch(/>Software<\/span><span[^>]*>github\.com\/stakwork\/strut-software<\/span>/);
    expect(html).toContain("Needs PODS_TOKEN and 1 more");
    expect(html).toMatch(/Bundle <span[^>]*>stadeum\/software<\/span> 0\.1\.0/);
    for (const ref of PARTS) expect(html).toContain(ref);
    expect(html).toContain('for="secret-PODS_TOKEN"');
    // stadeum/github's GITHUB_TOKEN is each person's, which the connect seam writes: never a box-wide field.
    expect(html).not.toContain('for="secret-GITHUB_TOKEN"');
    expect(html).toMatch(/<span class="font-mono[^"]*">stadeum\/github<span[^>]*>0\.1\.0<\/span><\/span>/);

    // A key a part waits for is set in place: the bundle is read again, and the part installs.
    for (const [name, value] of [
      ["PODS_URL", "https://pods.test"],
      ["PODS_TOKEN", "pods-token"],
    ]) {
      const before = (await followedNow())!.checkedAt;
      expect(await setSecret(name!, value!)).toEqual({});
      await readEnds(SOFTWARE, before);
    }
    const all = (await followedNow())!;
    expect(all.waiting).toBeUndefined();
    expect(all.parts![1]).toMatchObject({ packages: [{ package: "stadeum/pods", version: "0.4.0" }] });
    expect(followedState(all)).toEqual({ tone: "ok", label: "Up to date" });
  });

  it("shows a part another subscription holds, and a part strut can't read with the account to connect, each on its own beside the others", async () => {
    Object.assign(process.env, { CONNECT_GITHUB_CLIENT_ID: "Iv23.test", CONNECT_GITHUB_CLIENT_SECRET: "test-secret" });
    const offers = await connectOffers();
    // stadeum/code was followed by hand first.
    const hand = await followRepository(`git+${STRUT_CODE_REPO}@main`);
    if (hand.error !== undefined) throw new Error(hand.error);
    await readEnds(hand.followed.id);
    // And stadeum/github's repository is private: read with the admin's own GitHub account alone, which isn't connected.
    fake.state.repos.get(STRUT_GITHUB_REPO)!.private = true;

    const r = await followRepository(SOFTWARE_REF);
    if (r.error !== undefined) throw new Error(r.error);
    const done = await readEnds(SOFTWARE, r.before);
    const [github, pods, code] = partsOf(done);
    // The bundle's own read went fine; each part says what stopped it.
    expect(done.error).toBeUndefined();
    expect(github.error).toMatch(/^package_repo_denied: .* this subscription is .*'s, and is read with their own GITHUB_TOKEN alone/);
    expect(connectFor(refusalCode(github.error), github.error!, offers, github.tokenSecret)).toEqual(offers[0]);
    expect(pods.waiting).toEqual({ secrets: ["PODS_TOKEN", "PODS_URL"] });
    expect(code).toMatchObject({ held: [{ package: "stadeum/code", by: `subscription:${hand.followed.id}` }], packages: [] });
    expect(done.held).toEqual(code.held);
    expect(followedBySource(await listPackageSubscriptions(), code.held![0]!.by)?.sub.id).toBe(hand.followed.id);
    expect([done, github, pods, code].map((f) => followedState(f).label)).toEqual(["A part’s last check failed", "Last check failed", "Waiting for keys", "Held by another"]);
    // stadeum/code stays the hand-followed one's.
    expect(fake.state.installed.find((p) => p.release.package === "stadeum/code")?.source?.ref).toBe(`subscription:${hand.followed.id}`);

    const html = await page();
    expect(html).toContain(`is kept up to date by git+${STRUT_CODE_REPO}@main instead.`);
    expect(html).toContain("Can’t read that repo");
    expect(html).toContain('href="/api/connect/github?return=%2Fpackages"');

    // The admin connects GitHub and stops following stadeum/code by hand: at its next check, the bundle takes both.
    fake.state.secrets.set(`${adminActor}/GITHUB_TOKEN`, "ghu_ada");
    expect(await unfollow(hand.followed.id)).toEqual({ uninstalled: ["stadeum/code"] });
    expect(await page()).toContain("moves here at the next check.");
    const c = await checkFollowed(SOFTWARE);
    if (c.error !== undefined) throw new Error(c.error);
    const after = await readEnds(SOFTWARE, c.before);
    expect(after.parts!.map((p) => [p.error, p.held, p.packages.map((x) => x.package)])).toEqual([
      [undefined, undefined, ["stadeum/github"]],
      [undefined, undefined, []],
      [undefined, undefined, ["stadeum/code"]],
    ]);
    expect(fake.state.installed.find((p) => p.release.package === "stadeum/code")).toMatchObject({ actor: adminActor, source: { ref: `subscription:${after.parts![2]!.id}` } });

    // From a repository won't follow a second time a package the bundle keeps.
    expect((await followRepository(`git+${STRUT_CODE_REPO}@main`)).error).toBe(
      `It’s already part of ${SOFTWARE_REF}.`,
    );
    expect(fake.state.subscriptions.map((s) => s.id)).toEqual([SOFTWARE]);
  });

  it("checks every part at once, shows the part installing in the bundle's row, and Remove Software takes every part's packages with it", async () => {
    const r = await followRepository(SOFTWARE_REF);
    if (r.error !== undefined) throw new Error(r.error);
    const read = await readEnds(SOFTWARE, r.before);

    // A part's branch moves: Check now reads the bundle, and the row sees that part's install going.
    fake.state.installMs = 30;
    const stable = fake.state.repos.get(STRUT_CODE_REPO)!.refs.stable!;
    Object.assign(stable, { commit: "c3".repeat(20), release: { ...stable.release, version: "0.2.0", digest: `sha256:${"5e".repeat(32)}` } });
    const c = await checkFollowed(SOFTWARE);
    expect(c).toEqual({ before: read.checkedAt });
    let going: string | undefined;
    for (let looks = 0; looks < 200 && !going; looks++) {
      const p = await followedProgress(SOFTWARE, read.checkedAt);
      if (p.error === undefined && p.followed && p.install) going = followedBySource([p.followed], p.install.ref)?.part?.ref;
    }
    expect(going).toBe(PARTS[2]);
    expect((await readEnds(SOFTWARE, read.checkedAt)).parts![2]).toMatchObject({ applied: { commit: "c3".repeat(20) }, packages: [{ package: "stadeum/code", version: "0.2.0" }] });

    // Another admin's Software is theirs: the row says whose.
    const cy = (await admit("cy@acme.test")).user!;
    await db.user.update({ where: { id: cy.id }, data: { role: "admin" } });
    who.email = "cy@acme.test";
    expect(await page()).toMatch(/Bundle <span[^>]*>stadeum\/software<\/span> 0\.1\.0 · ada@acme\.test’s/);

    // Remove Software: the bundle's row's Stop following, every part's packages with it.
    expect((await uninstall("stadeum/code")).error).toMatch(/managed automatically/);
    expect(await unfollow(SOFTWARE)).toEqual({ uninstalled: ["stadeum/github", "stadeum/code"] });
    expect(fake.state.subscriptions).toEqual([]);
    expect(await listPackages()).toEqual([]);
    expect((await listApps()).map((a) => a.name).filter((n) => n.startsWith("stadeum/"))).toEqual([]);
    expect(softwareOf(await listPackageSubscriptions())).toBeUndefined();
    const html = await page();
    expect(html).toContain("Add Software");
    expect(html).not.toContain("Remove Software");
  });
});

describe("one list, by home; Find over the store and the linked Stadeums", () => {
  /** A linked Stadeum, by strut's peer id and the name it gave, and what it keeps on its latest. */
  const PEER = "legal-example-com";
  const CITATIONS: FakeRelease = {
    package: "legal/citations",
    publisher: "legal",
    key: "l".repeat(52),
    urls: [],
    version: "1.3.0",
    digest: `sha256:${"ab".repeat(32)}`,
    description: "A case's citations",
    items: [{ kind: "workflow", name: "cite" }],
  };
  const ID = `${PEER}.legal.citations`;
  /** The list, rendered. */
  const list = (html: string) => html.slice(html.indexOf('aria-labelledby="on-this-stadeum"'));
  /** A row's head: its name, its home, and how it stands. */
  const head = (html: string, name: string) => {
    const at = html.indexOf(`>${name}`);
    expect(at).toBeGreaterThan(-1);
    return html
      .slice(at + 1, html.indexOf("</summary>", at))
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  };
  async function follow() {
    const r = await followFromStadeum(PEER, CITATIONS.package);
    if (r.error !== undefined) throw new Error(r.error);
    return readEnds(r.followed.id, r.before);
  }

  beforeEach(async () => {
    await db.peerLink.deleteMany();
    await db.peerLink.create({
      data: { origin: "https://legal.example.com", name: "Legal Benchmarks", peerId: PEER, strutUrl: "https://strut.legal.example.com", refreshTokenEnc: "x", tokenExp: new Date(Date.now() + 86_400_000) },
    });
    fake.state.peerCatalogs = new Map([[PEER, [CITATIONS]]]);
    fake.state.changesHere = new Map();
    Object.assign(fake.state, { peerSettings: new Map(), commitMessages: new Map(), commits: [] });
    fake.state.team = freshTeam();
    fake.state.publisher = null;
  });
  afterEach(async () => {
    await db.peerLink.deleteMany();
    fake.state.peerCatalogs = new Map();
  });

  it("finds the store's packages and the linked Stadeums' together, and follows a Stadeum's latest as this admin", async () => {
    await followStakwork();
    const found = await findPackages("legal");
    if ("error" in found) throw new Error(found.error);
    expect(found.hits.map((h) => [h.package, h.index])).toEqual([["openlaw/legal-desk", "index-stakwork-ai"]]);
    expect(found.peers).toEqual([{ peer: PEER, package: "legal/citations", version: "1.3.0", digest: CITATIONS.digest, description: "A case's citations" }]);
    // Strut answers both: the search asks for the linked Stadeums too.
    expect(packageCalls().find((r) => r.includes("/packages/search"))).not.toContain("peers=0");

    // Follow: its latest, read through the link, as this admin; the body names no person.
    const r = await followFromStadeum(PEER, CITATIONS.package);
    if (r.error !== undefined) throw new Error(r.error);
    expect(r.followed).toMatchObject({ id: ID, peer: PEER, package: CITATIONS.package, channel: "main", actor: adminActor, mine: true });
    expect(fake.state.subscriptionPuts).toEqual([{ id: ID, actor: adminActor, body: { peer: PEER, package: CITATIONS.package, channel: "main" } }]);
    await readEnds(ID, r.before);
    expect((await listPackages()).map((p) => [p.package, p.version, p.home, p.team])).toEqual([[CITATIONS.package, "1.3.0", { peer: PEER }, { peer: PEER, subscription: ID }]]);

    // Its row: the package, the Stadeum it is kept on by its name, up to date.
    expect(head(list(await page()), CITATIONS.package)).toBe("legal/citations Legal Benchmarks Up to date");

    // Following it again is the same subscription.
    expect((await followFromStadeum(PEER, CITATIONS.package)).error).toBeUndefined();
    expect(fake.state.subscriptionPuts.map((p) => p.id)).toEqual([ID, ID]);

    // A Stadeum the box isn't linked to, said plainly; what isn't one, before strut is asked.
    expect((await followFromStadeum("nowhere", CITATIONS.package)).error).toMatch(/^This Stadeum isn’t linked to that one\./);
    fake.state.requests = [];
    expect(await followFromStadeum("not a peer!", CITATIONS.package)).toEqual({ error: "That isn’t a Stadeum you’re linked to." });
    expect(await followFromStadeum(PEER, "citations")).toEqual({ error: "That isn’t a package name." });
    expect(packageCalls()).toEqual([]);
  });

  it("lists each package once, by its home: a linked Stadeum's, a repository's, the store's; one kept here is Publishing's", async () => {
    await followStakwork();
    expect(await installed("openlaw/legal-desk", "index-stakwork-ai")).toMatchObject({ status: "done" });
    const repo = await followRepository(`git+${STRUT_CODE_REPO}@main`);
    if (repo.error !== undefined) throw new Error(repo.error);
    await readEnds(repo.followed.id, repo.before);
    await follow();
    // A package kept here, which the box runs: Publishing's.
    fake.state.publisher = { key: "k".repeat(52), name: "acme", publicChannels: [] };
    publishRelease(fake.state.team, "acme/notes", "0.4");
    expect(await runHere("acme/notes")).toEqual({});
    for (let looks = 0; looks < 50 && !fake.state.installed.some((p) => p.release.package === "acme/notes"); looks++) await new Promise((r) => setTimeout(r, 20));
    expect((await listPackages()).find((p) => p.package === "acme/notes")?.home).toEqual({ here: true });

    const html = await page();
    expect(html).not.toMatch(/>(Installed|Followed|Find|From a repository)<\/h2>/);
    const rows = list(html);
    expect(rows.match(/<details/g)).toHaveLength(3);
    expect(head(rows, CITATIONS.package)).toBe("legal/citations Legal Benchmarks Up to date");
    // The key it needs is its state, with the fields behind it; the row opens to them once the full status
    // says so, not on the first draw from the light list. Set, it is installed.
    expect(head(rows, "openlaw/legal-desk")).toBe("openlaw/legal-desk 1.0.0 Store Needs COURTLISTENER_API_KEY and 2 more");
    expect(rows).not.toMatch(/<details open=""/);
    for (const name of ["COURTLISTENER_API_KEY", "GOOGLE_SERVICE_ACCOUNT_JSON", "SERPA_API_KEY"]) expect(await setSecret(name, "v")).toEqual({});
    expect(head(list(await page()), "openlaw/legal-desk")).toBe("openlaw/legal-desk 1.0.0 Store Installed");
    expect(head(rows, "stadeum/code")).toBe("stadeum/code github.com/stakwork/strut-code Up to date");
    expect(rows).not.toContain("acme/notes");
    // Find is one box at the top; a repository comes in by one button.
    expect(html.indexOf('aria-label="Find a package"')).toBeLessThan(html.indexOf('id="on-this-stadeum"'));
    expect(html).toContain(">Add from a repository</button>");
    // The page names no channel, branch-free words for what it follows.
    expect(rows).not.toMatch(/channel|\bmain\b|\bstable\b|\bpublic\b/i);
  });

  it("says how many changes were made here and when a change sent home waits for review", async () => {
    await follow();
    fake.state.changesHere.set(CITATIONS.package, [
      { kind: "workflow", name: "legal/citations/cite", change: "edited" },
      { kind: "app", name: "legal/citations/board", change: "new" },
      { kind: "workflow", name: "legal/citations/old", change: "set-aside" },
    ]);
    // The light list the page draws from says none; the full one, read behind it, counts them.
    expect((await listPackages({ light: true }))[0]!.changes).toBeUndefined();
    expect((await listPackages())[0]!.changes).toHaveLength(3);
    const status = await packagesStatus();
    expect(await status.json()).toEqual({ needs: { [CITATIONS.package]: [] }, changes: { [CITATIONS.package]: 2 } });

    // A change this box sent home that the home hasn't taken yet.
    fake.state.subscriptions[0]!.pushed = [`sha256:${"cd".repeat(32)}`];
    expect(head(list(await page()), CITATIONS.package)).toBe("legal/citations Legal Benchmarks Waiting for review");
  });
});

describe("Commit…, for a package kept here or followed from a linked Stadeum", () => {
  const PEER = "legal-example-com";
  const CITATIONS: FakeRelease = { package: "legal/citations", publisher: "legal", key: "l".repeat(52), urls: [], version: "1.3.0", digest: `sha256:${"ab".repeat(32)}`, items: [{ kind: "workflow", name: "cite" }] };
  const NOTES = "acme/notes";
  const edited = (pkg: string, more: Record<string, unknown> = {}) => ({ kind: "workflow", name: `${pkg}/cite`, change: "edited" as const, ...more });
  const commitCalls = () => fake.state.requests.filter((r) => r.endsWith("/commit"));
  async function followCitations() {
    const r = await followFromStadeum(PEER, CITATIONS.package);
    if (r.error !== undefined) throw new Error(r.error);
    await readEnds(r.followed.id, r.before);
    return fake.state.subscriptions.find((x) => x.id === r.followed.id)!;
  }

  beforeEach(() => {
    Object.assign(fake.state, { peerCatalogs: new Map([[PEER, [structuredClone(CITATIONS)]]]), changesHere: new Map(), peerSettings: new Map(), commitMessages: new Map(), commits: [], team: freshTeam(), publisher: null });
  });

  it("makes the next release here for a package kept here, as this admin, starting from the message an agent saved", async () => {
    fake.state.publisher = { key: "k".repeat(52), name: "acme", publicChannels: [] };
    publishRelease(fake.state.team, NOTES, "0.4.0");
    expect(await runHere(NOTES)).toEqual({});
    for (let looks = 0; looks < 50 && !fake.state.installed.length; looks++) await new Promise((r) => setTimeout(r, 20));
    fake.state.changesHere.set(NOTES, [edited(NOTES), { kind: "app", name: `${NOTES}/board`, change: "new" }, { kind: "workflow", name: `${NOTES}/old`, change: "set-aside" }]);
    fake.state.commitMessages.set(NOTES, "Cite the notes");

    const p = await commitPlan(NOTES);
    if (p.error !== undefined) throw new Error(p.error);
    expect(p.plan).toEqual({
      package: NOTES,
      home: { here: true },
      version: "0.4.1",
      base: { version: "0.4.0", digest: releaseDigest(NOTES, "0.4.0") },
      changes: [edited(NOTES), { kind: "app", name: `${NOTES}/board`, change: "new" }, { kind: "workflow", name: `${NOTES}/old`, change: "set-aside" }],
      message: "Cite the notes",
    });

    const c = await commitHere(NOTES, "  Cite the notes  ");
    if (c.error !== undefined) throw new Error(c.error);
    expect(c.done).toEqual({ package: NOTES, version: "0.4.1", digest: releaseDigest(NOTES, "0.4.1"), state: "main" });
    // As this admin, the message trimmed, nothing replaced.
    expect(fake.state.commits).toEqual([{ package: NOTES, actor: adminActor, body: { message: "Cite the notes" } }]);
    expect(fake.state.team.catalog!.channels.main![NOTES]).toBe(releaseDigest(NOTES, "0.4.1"));
    // Committed: nothing changed here, and the saved message is spent.
    expect(await (await packagesStatus()).json()).toMatchObject({ changes: {} });
    const again = await commitPlan(NOTES);
    expect(again.plan).toMatchObject({ version: "0.4.2", changes: [] });
    expect(again.plan?.message).toBeUndefined();
  });

  it("sends a followed package's change to the Stadeum it comes from, which holds it for review or takes it", async () => {
    const sub = await followCitations();
    fake.state.changesHere.set(CITATIONS.package, [edited(CITATIONS.package)]);
    fake.state.peerSettings.set(PEER, { membersPush: "review" });

    const p = await commitPlan(CITATIONS.package);
    expect(p.plan).toEqual({
      package: CITATIONS.package,
      home: { peer: PEER },
      base: { version: "1.3.0", digest: CITATIONS.digest },
      changes: [edited(CITATIONS.package)],
      reachable: true,
      membersPush: "review",
    });

    // Held for review there: the row says so.
    const held = await commitHere(CITATIONS.package, "Cite more courts");
    expect(held.done).toMatchObject({ version: "1.3.1", state: "waiting", to: PEER });
    expect(sub.pushed).toEqual([held.done!.digest]);
    expect(await page()).toContain("Waiting for review");

    // Taken at once by a Stadeum that takes changes.
    fake.state.peerSettings.set(PEER, { membersPush: "on" });
    fake.state.changesHere.set(CITATIONS.package, [edited(CITATIONS.package)]);
    const taken = await commitHere(CITATIONS.package, "Again");
    expect(taken.done).toMatchObject({ state: "main", to: PEER });
  });

  it("sends a locked edit over the team's change only when the admin names it", async () => {
    await followCitations();
    fake.state.peerSettings.set(PEER, { membersPush: "on" });
    const locked = edited(CITATIONS.package, { locked: true, replaces: true });
    fake.state.changesHere.set(CITATIONS.package, [locked]);
    expect((await commitPlan(CITATIONS.package)).plan?.changes).toEqual([locked]);

    expect((await commitHere(CITATIONS.package, "Mine")).error).toMatch(/^The team changed something you changed here\. Strut says: /);
    expect(fake.state.commits.at(-1)!.body).toEqual({ message: "Mine" });
    const r = await commitHere(CITATIONS.package, "Mine", [locked.name]);
    expect(r.done).toMatchObject({ state: "main", to: PEER });
    expect(fake.state.commits.at(-1)!.body).toEqual({ message: "Mine", replace: [locked.name] });
  });

  it("says plainly what stops it: a Stadeum that takes no changes or isn't answering, nothing changed, a repository's, nothing here", async () => {
    await followCitations();
    fake.state.changesHere.set(CITATIONS.package, [edited(CITATIONS.package)]);
    // Takes no changes: off is what an answer without the setting means.
    expect((await commitPlan(CITATIONS.package)).plan).toMatchObject({ reachable: true, membersPush: "off" });
    expect((await commitHere(CITATIONS.package, "x")).error).toMatch(/^That Stadeum takes no changes now\./);
    // Not answering just now.
    fake.state.peerSettings.set(PEER, { down: true });
    const p = await commitPlan(CITATIONS.package);
    expect(p.plan).toMatchObject({ reachable: false });
    expect(p.plan?.membersPush).toBeUndefined();
    expect((await commitHere(CITATIONS.package, "x")).error).toMatch(/^That Stadeum isn’t answering\. Try again later\./);
    // Nothing changed here.
    fake.state.peerSettings.set(PEER, { membersPush: "on" });
    fake.state.changesHere.delete(CITATIONS.package);
    expect((await commitHere(CITATIONS.package, "x")).error).toMatch(/^Nothing changed here\./);
    // A repository's Commit… is Publishing's; one nothing here keeps or follows has none.
    fake.state.opened.push({ package: CITATIONS.package, url: "https://github.com/legal/citations" } as never);
    expect((await commitPlan(CITATIONS.package)).error).toMatch(/^It’s opened from a repository\. Commit it on Publishing\./);
    fake.state.opened = [];
    expect((await commitPlan("acme/nothing")).error).toMatch(/^Nothing here keeps or follows it\./);

    // What isn't one is said before strut is asked.
    fake.state.requests = [];
    expect(await commitHere(CITATIONS.package, "  ")).toEqual({ error: "Say what changed first." });
    expect(await commitHere("citations", "x")).toEqual({ error: "That isn’t a package name." });
    expect(await commitHere(CITATIONS.package, "x", [""])).toEqual({ error: "That isn’t a change made here." });
    expect(await commitPlan("citations")).toEqual({ error: "That isn’t a package name." });
    expect(commitCalls()).toEqual([]);
  });

  it("refuses a member, sending them home, and strut sees nothing", async () => {
    who.email = "ben@acme.test";
    fake.state.requests = [];
    const home = expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/;/) });
    await expect(commitPlan(CITATIONS.package)).rejects.toEqual(home);
    await expect(commitHere(CITATIONS.package, "x")).rejects.toEqual(home);
    expect(commitCalls()).toEqual([]);
  });
});
