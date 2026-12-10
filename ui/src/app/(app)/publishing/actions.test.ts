import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { connectOffers } from "@/lib/connect";
import { db } from "@/lib/db";
import { repoConnectFor, repoEdits, repoWhere } from "@/lib/packages";
import { listApps, listPackageRepos, listPackages, listPublisherListings } from "@/lib/strut/client";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";
import { approveListing, refuseListing } from "@/test/strut-listings";
import { freshTeam, publishRelease, pushRelease, releaseDigest } from "@/test/strut-pushes";
import { ACME_TOOLS_REPO, fakeIndexes, fakeRepos, STAKWORK_INDEX_KEY, STAKWORK_INDEX_URL, STRUT_CANVAS_REPO, STRUT_CODE_REPO } from "@/test/strut-packages";

// Who is signed in: the real role check runs (lib/session.ts) on the person this email names.
const who = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (who.email ? { user: { email: who.email } } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
// Strut's Selling frame asks for the app router, which a static render has none of.
vi.mock("next/navigation", async (real) => ({ ...(await real<typeof import("next/navigation")>()), useRouter: () => ({ push: () => undefined, replace: () => undefined }) }));

const { closeRepo, commitRepo, declinePush, editRepository, listBox, mergePush, nameBox, pullRepo, pushChanges, releasePackage, repoChanges, setMembersCanPush, unlistBox } = await import("./actions");
const { followIndex, installFromRepository, installProgress, uninstall } = await import("../packages/actions");
const { default: PublishingPage } = await import("./page");
const { default: PackagesPage } = await import("../packages/page");

/** The pages as the admin signed in gets them, rendered. */
const page = async () => renderToStaticMarkup(await PublishingPage());
const packagesPage = async () => renderToStaticMarkup(await PackagesPage({ searchParams: Promise.resolve({}) }));

let fake: FakeStack;
const saved = { ...process.env };
let adminActor = "";
let memberActor = "";

beforeAll(async () => {
  fake = await startFakeStack({ token: "publishing-test-token" });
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
  adminActor = (await admit("ada@acme.test")).user!.actor; // the first person: an admin
  memberActor = (await admit("ben@acme.test")).user!.actor; // a member
  who.email = "ada@acme.test";
  Object.assign(fake.state, { indexes: fakeIndexes(), followed: [], installed: [], refusePackage: null, installMs: 0, installs: [], installWaits: false, requests: [] });
  Object.assign(fake.state, { repos: fakeRepos(), subscriptions: [], subscriptionPuts: [], opened: [], pullConflict: null, pushes: [] });
  Object.assign(fake.state, { publisher: null, listingRecords: {}, listingAsks: [], team: freshTeam() });
  fake.state.deploymentSecrets.clear();
  fake.state.secrets.clear();
  fake.state.apps = fake.state.apps.filter((a) => a.name.startsWith("strut/"));
});
afterEach(() => {
  process.env = { ...saved };
});

const packageCalls = () => fake.state.requests.filter((r) => r.includes("/strut/packages") || r.includes("/strut/publisher"));

const CANVAS = "stadeum/canvas";
const opened = () => fake.state.opened.find((o) => o.package === CANVAS)!;
const main = () => fake.state.repos.get(STRUT_CANVAS_REPO)!.refs.main!;
/** The admin's own GitHub account, connected: what strut pushes with. */
const connected = () => fake.state.secrets.set(`${adminActor}/GITHUB_TOKEN`, "gho_ada");
async function edit(ref = STRUT_CANVAS_REPO) {
  const r = await editRepository(ref);
  if (r.error !== undefined) throw new Error(r.error);
  return r.repo;
}

describe("a package edited here", () => {
  /** What the builder and Jamie change in the package, as strut reads it off the versions. */
  const change = () =>
    Object.assign(opened(), {
      added: [{ kind: "app", name: `${CANVAS}/sticky` }],
      forked: [{ kind: "workflow", name: `${CANVAS}/brainstorm` }],
      deleted: [{ kind: "step", name: `${CANVAS}/layout` }],
    });

  it("opens a branch as this admin: strut installs its package, Publishing lists it, and Packages marks it with a link here", async () => {
    expect(await page()).toContain("No packages yet.");
    const repo = await edit();
    expect(repo).toMatchObject({ package: CANVAS, url: STRUT_CANVAS_REPO, branch: "main", ref: `git+${STRUT_CANVAS_REPO}@main`, commit: "c3".repeat(20), added: [], forked: [], deleted: [], workdir: expect.stringContaining(CANVAS) });
    expect(packageCalls()).toContain("POST /strut/packages/repos");
    expect(opened()).toMatchObject({ by: adminActor, ref: `git+${STRUT_CANVAS_REPO}@main` });
    expect(fake.state.installed.map((p) => [p.release.package, p.door, p.actor])).toEqual([[CANVAS, "repo", adminActor]]);
    expect((await listPackages())[0]).toMatchObject({ package: CANVAS, door: "repo", source: { ref: `git+${STRUT_CANVAS_REPO}@main` } });
    expect((await listApps()).map((a) => a.name)).toContain(`${CANVAS}/canvas`);
    expect(await listPackageRepos()).toEqual([repo]);
    expect(repoWhere(repo)).toBe("github.com/stakwork/strut-canvas");

    const html = await page();
    expect(html).toContain('id="packages"');
    expect(html).toContain("Commit…");
    expect(html).toMatch(/github\.com\/stakwork\/strut-canvas @ main · at <span[^>]*>c3c3c3c<\/span>/);
    expect(html).toContain("No changes");

    // Packages keeps what the box takes from others: the mark links here, and there is no Edit here, no Commit.
    const pkgs = await packagesPage();
    expect(pkgs).toMatch(/<a [^>]*href="\/publishing"[^>]*>Edited here<\/a>, from github\.com\/stakwork\/strut-canvas @ main/);
    expect(pkgs).not.toContain('value="edit"');
    expect(pkgs).not.toContain("Commit…");
    expect(pkgs).toContain('value="follow"');
    expect(pkgs).toContain('value="once"');

    // While it's open, nothing else writes it: not an uninstall, not an install of the same name.
    expect((await uninstall(CANVAS)).error).toMatch(/^It’s open for editing here\. Close it on the Publishing page first\./);
    const again = await installFromRepository(STRUT_CANVAS_REPO);
    if (again.status === undefined) throw new Error(again.error);
    expect(await installProgress(again.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/^It’s open for editing here/) });
  });

  it("says what is wrong before asking strut, and plainly when strut refuses: a tag, a package installed another way, one already open", async () => {
    expect((await editRepository("")).error).toMatch(/Enter the repo’s address/);
    expect((await editRepository(`${STRUT_CANVAS_REPO}@${"c3".repeat(20)}`)).error).toBe("A commit can’t be edited. Name a branch.");
    expect(packageCalls()).toEqual([]);

    expect((await editRepository(`${STRUT_CODE_REPO}@v0.1.0`)).error).toMatch(/^That isn’t a branch\. Name a branch to edit\./);

    const once = await installFromRepository(`${STRUT_CODE_REPO}@main`);
    if (once.status === undefined) throw new Error(once.error);
    await installProgress(once.id);
    const taken = await editRepository(`${STRUT_CODE_REPO}@main`);
    expect(taken.error).toMatch(/^It’s already installed here another way\. Uninstall it, or stop following it, first\. Strut says: stadeum\/code is installed here already/);
    expect(fake.state.opened).toEqual([]);

    await edit();
    expect((await editRepository(STRUT_CANVAS_REPO)).error).toMatch(/^It’s already open for editing here\./);
  });

  it("commits what changed here straight to the branch by default, as this admin, or to a new branch with a pull request", async () => {
    connected();
    await edit();
    change();
    const [repo] = await listPackageRepos();
    expect(repoEdits(repo!).map((e) => [e.name, e.mark])).toEqual([
      [`${CANVAS}/sticky`, "new"],
      [`${CANVAS}/brainstorm`, "edited"],
      [`${CANVAS}/layout`, "deleted"],
    ]);
    expect(await page()).toMatch(/sticky.*new/);

    const changes = await repoChanges(CANVAS);
    if (changes.error !== undefined) throw new Error(changes.error);
    expect(changes.diff.files).toEqual([
      { path: "apps/sticky/index.html", status: "added" },
      { path: "workflows/brainstorm.json", status: "modified" },
      { path: "steps/layout.ts", status: "deleted" },
    ]);
    expect(changes.diff.patch).toContain("diff --git a/apps/sticky/index.html");

    expect((await commitRepo(CANVAS, "  ", true)).error).toBe("Say what changed first.");
    expect(fake.state.pushes).toEqual([]);

    // Straight to main: the branch the page read from strut, never one the browser names.
    const straight = await commitRepo(CANVAS, " Sticky notes ", true);
    if (straight.error !== undefined) throw new Error(straight.error);
    expect(straight.commit).toMatchObject({ package: CANVAS, committed: true, branch: "main", pushed: true });
    expect(straight.commit.pr).toBeUndefined();
    expect(fake.state.pushes).toEqual([{ package: CANVAS, branch: "main", message: "Sticky notes", actor: adminActor }]);
    expect(main().commit).toBe(straight.commit.commit);
    expect((await listPackageRepos())[0]).toMatchObject({ commit: straight.commit.commit, onBranch: true, added: [], forked: [], deleted: [] });
    expect(await page()).toContain("No changes");

    // Nothing changed since: nothing to push.
    const none = await commitRepo(CANVAS, "Again", true);
    expect(none.commit).toMatchObject({ committed: false });

    // Off: a new branch, and a pull request into main; main stays.
    change();
    const pr = await commitRepo(CANVAS, "Try a darker theme", false);
    if (pr.error !== undefined) throw new Error(pr.error);
    expect(pr.commit.branch).toMatch(/^strut\/canvas-[0-9a-f]{7}$/);
    expect(pr.commit.pr).toEqual({ url: `${STRUT_CANVAS_REPO}/pull/42`, number: 42 });
    expect(main().commit).toBe(straight.commit.commit);

    // The box runs the new branch's commit: its row says main doesn't have it yet, and links to the branch.
    expect((await listPackageRepos())[0]).toMatchObject({ commit: pr.commit.commit, onBranch: false, pushedTo: pr.commit.branch });
    const html = await page();
    expect(html).toMatch(new RegExp(`<a href="${STRUT_CANVAS_REPO}/compare/main\\.\\.\\.${pr.commit.branch}"[^>]*>Not in main yet</a>`));
    expect(html).not.toContain("No changes");
  });

  it("reads the commit message the agents who made the edits saved, which Commit starts from, until the edits are committed", async () => {
    connected();
    await edit();
    expect((await listPackageRepos())[0]!.message).toBeUndefined();

    change();
    opened().message = "Sticky notes\n\nA new app for notes on the canvas.";
    expect((await listPackageRepos())[0]!.message).toBe("Sticky notes\n\nA new app for notes on the canvas.");

    const done = await commitRepo(CANVAS, "Sticky notes", true);
    if (done.error !== undefined) throw new Error(done.error);
    expect((await listPackageRepos())[0]!.message).toBeUndefined();

    // A pull commits the edits first, with the saved message: it goes then too.
    change();
    opened().message = "Darker theme";
    expect((await pullRepo(CANVAS)).error).toBeUndefined();
    expect((await listPackageRepos())[0]!.message).toBeUndefined();
  });

  it("says what stops a push, offers the account to connect, and takes a pull before a branch that moved", async () => {
    Object.assign(process.env, { CONNECT_GITHUB_CLIENT_ID: "Iv23.test", CONNECT_GITHUB_CLIENT_SECRET: "test-secret" });
    const offers = await connectOffers();
    const repo = await edit();
    change();

    // No account of the admin's for github.com: strut can't push.
    const refused = await commitRepo(CANVAS, "Sticky notes", true);
    expect(refused).toMatchObject({ error: expect.stringMatching(/^Your account can’t push to that repo\./), code: "no_push_permission" });
    expect(repoConnectFor(refused.code, refused.error!, offers, repo.url)).toEqual(offers[0]);

    // Connected, but main moved on GitHub: never forced.
    connected();
    const theirs = "d4".repeat(20);
    Object.assign(main(), { commit: theirs });
    const moved = await commitRepo(CANVAS, "Sticky notes", true);
    expect(moved).toMatchObject({ error: expect.stringMatching(/^The branch has new commits\. Pull, then commit again\./), code: "push_rejected" });
    expect(repoConnectFor(moved.code, moved.error!, offers, repo.url)).toBeUndefined();

    // Pull: what was edited here is committed first, then main is merged and installed.
    const pulled = await pullRepo(CANVAS);
    if (pulled.error !== undefined) throw new Error(pulled.error);
    expect(pulled).toMatchObject({ commit: expect.stringMatching(/^[0-9a-f]{40}$/), local: expect.stringMatching(/^[0-9a-f]{40}$/), missingSecrets: [] });
    expect(pulled.conflict).toBeUndefined();
    expect(fake.state.installed[0]!.commit).toBe(pulled.commit);

    // Then the commit that waits goes straight on top of main.
    const pushed = await commitRepo(CANVAS, "Sticky notes", true);
    expect(pushed.commit).toMatchObject({ committed: true, branch: "main" });
    expect(main().commit).toBe(pushed.commit!.commit);
  });

  it("says when a pull stops on a conflict, installs nothing, and holds Commit until a pull finishes it", async () => {
    connected();
    const repo = await edit();
    change();
    Object.assign(main(), { commit: "d4".repeat(20) });
    fake.state.pullConflict = ["apps/canvas/index.html"];

    const stopped = await pullRepo(CANVAS);
    expect(stopped).toMatchObject({ conflict: ["apps/canvas/index.html"], local: expect.any(String) });
    expect(fake.state.installed[0]!.commit).toBe(repo.commit);
    expect((await listPackageRepos())[0]).toMatchObject({ conflict: ["apps/canvas/index.html"], merge: expect.any(String) });
    const html = await page();
    expect(html).toContain("Pull stopped on a conflict in");
    expect(html).toContain(`/data/packages/work/${CANVAS}`);

    expect((await repoChanges(CANVAS)).error).toMatch(/^A pull is waiting on a conflict\. Resolve it, then pull again\./);
    expect((await commitRepo(CANVAS, "Sticky notes", true)).error).toMatch(/^A pull is waiting on a conflict/);

    // Resolved in strut's copy: the next pull finishes the merge.
    fake.state.pullConflict = null;
    const done = await pullRepo(CANVAS);
    if (done.error !== undefined) throw new Error(done.error);
    expect(done.conflict).toBeUndefined();
    const [after] = await listPackageRepos();
    expect(after).toMatchObject({ commit: done.commit });
    expect(after!.conflict).toBeUndefined();
    expect(after!.merge).toBeUndefined();
  });

  it("reads a private repo with this admin's own account, and offers it to connect when strut can't", async () => {
    Object.assign(process.env, { CONNECT_GITHUB_CLIENT_ID: "Iv23.test", CONNECT_GITHUB_CLIENT_SECRET: "test-secret" });
    const offers = await connectOffers();
    const ref = `git+${ACME_TOOLS_REPO}#package`;

    const denied = await editRepository(ref);
    expect(denied).toMatchObject({ error: expect.stringMatching(/^Can’t read that repo\. It may be private, or not exist\. Strut says: could not fetch/), code: "package_repo_denied" });
    expect(repoConnectFor(denied.code, denied.error!, offers, ACME_TOOLS_REPO)).toEqual(offers[0]);
    // A repo that isn't answering is no account's to fix.
    expect(repoConnectFor("package_repo_unreachable", "The repo isn’t answering.", offers, ACME_TOOLS_REPO)).toBeUndefined();

    connected();
    const r = await editRepository(ref);
    if (r.error !== undefined) throw new Error(r.error);
    expect(r).toMatchObject({ repo: { package: "acme/tools", path: "package", branch: "main" }, missingSecrets: ["ACME_API_KEY"] });
    expect(repoWhere(r.repo)).toBe("github.com/acme/tools#package");
  });

  it("shows the first dozen changes and Show all, and every change when there are few", async () => {
    await edit();
    const flows = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "workflow", name: `${CANVAS}/flow-${String(i).padStart(2, "0")}` }));
    Object.assign(opened(), { forked: flows(61) });
    let html = await page();
    expect(html).toContain("61 changes");
    expect(html).toContain("flow-11");
    expect(html).not.toContain("flow-12");
    expect(html).toMatch(/<button [^>]*aria-expanded="false"[^>]*>Show all 61<\/button>/);

    Object.assign(opened(), { forked: flows(12) });
    html = await page();
    expect(html).toContain("flow-11");
    expect(html).not.toContain("Show all");
  });

  it("closes it: what it installed stays, and can be uninstalled then", async () => {
    await edit();
    expect(await closeRepo(CANVAS)).toEqual({});
    expect(await listPackageRepos()).toEqual([]);
    expect(fake.state.installed.map((p) => [p.release.package, p.door])).toEqual([[CANVAS, "repo"]]);
    expect(await page()).toContain("No packages yet.");
    expect((await uninstall(CANVAS)).error).toBeUndefined();
    expect((await closeRepo("../../secrets")).error).toBe("That isn’t a package name.");
  });
});

describe("the box listed on an index", () => {
  const INDEX = "index-stakwork-ai";
  /** This box at a swarm's address: Stakwork's index lists it with no person. */
  const SWARM = "https://strut-acme.sphinx.chat";
  const CODE = "stadeum/code";
  const desk = () => fake.state.indexes.get(STAKWORK_INDEX_KEY)!.desk!;
  const asks = () => fake.state.listingAsks;
  async function followStakwork() {
    const r = await followIndex(STAKWORK_INDEX_KEY, STAKWORK_INDEX_URL);
    if (r.error !== undefined) throw new Error(r.error);
  }
  beforeEach(async () => {
    Object.assign(process.env, { STRUT_PUBLIC_URL: SWARM, STADEUM_ORG_NAME: "Acme" });
    await followStakwork();
  });

  it("lists the whole box, every package under its name together, with nothing typed, and packages rows have no List of their own", async () => {
    // Nothing to list yet: no line.
    expect(await page()).not.toContain(" on index.stakwork.ai");
    await edit();
    await edit(`${STRUT_CODE_REPO}@main`);
    let html = await page();
    expect(html).toMatch(/<code[^>]*>stadeum<\/code> <span[^>]*>on index\.stakwork\.ai<\/span>/);
    expect(html.match(/>List</g)).toHaveLength(1);
    expect(html).toContain('id="packages"');
    expect(fake.state.publisher).toBeNull();

    expect(await listBox(INDEX)).toEqual({ status: "listed" });
    // The name is the packages' first segment, set as this admin; one ask names them all, the box's address and its organisation.
    expect(fake.state.publisher).toMatchObject({ name: "stadeum", public: expect.any(String) });
    const repos = { [CANVAS]: `git+${STRUT_CANVAS_REPO}@main`, [CODE]: `git+${STRUT_CODE_REPO}@main` };
    expect(asks()).toEqual([{ actor: adminActor, body: { index: INDEX, base: SWARM, description: "Acme", repos } }]);
    expect(desk().rows.stadeum).toEqual({ key: fake.state.publisher!.public, urls: [`${SWARM}/packages/catalog?public=1`], description: "Acme", repos });

    html = await page();
    expect(html).toContain("Listed");
    expect(html).toContain("Take off");
    expect(html).not.toContain("Update");
    expect(html).not.toContain(">List<");

    // A package closed here: the row is behind until Update sends the box as it is now.
    await closeRepo(CODE);
    expect(await page()).toContain("Update");
    expect(await listBox(INDEX)).toEqual({ status: "listed" });
    expect(desk().rows.stadeum!.repos).toEqual({ [CANVAS]: `git+${STRUT_CANVAS_REPO}@main` });
    expect(await page()).not.toContain("Update");

    // Take off: the box's row goes.
    expect(await unlistBox(INDEX)).toEqual({});
    expect(asks().at(-1)!.body).toEqual({ remove: INDEX });
    expect(desk().rows.stadeum).toBeUndefined();
    expect((await listPublisherListings())[0]).toMatchObject({ listed: false, asked: { status: "removed" } });
    expect(await page()).toContain(">List<");
  });

  it("keeps the row's own words, and lists only packages under the box's name", async () => {
    await edit();
    connected(); // acme/tools is private: opened with the admin's own account
    await edit(`git+${ACME_TOOLS_REPO}#package`);
    fake.state.publisher = { key: "k".repeat(52), name: "stadeum", publicChannels: [] };
    desk().rows.stadeum = { key: "p".repeat(52), urls: [`${SWARM}/packages/catalog?public=1`], description: "Canvases", url: "https://canvas.example.com" };
    fake.state.publisher.public = "p".repeat(52);
    expect(await listBox(INDEX)).toEqual({ status: "listed" });
    expect(asks().at(-1)!.body).toEqual({ index: INDEX, base: SWARM, description: "Canvases", url: "https://canvas.example.com", repos: { [CANVAS]: `git+${STRUT_CANVAS_REPO}@main` } });
  });

  it("takes an admin's own name for the box: the field holds the one List would save, and a name listed or waiting stays", async () => {
    const field = (html: string) => html.match(/<input[^>]*id="publisher-name"[^>]*>/)![0];
    const line = (name: string) => new RegExp(`<code[^>]*>${name}</code> <span[^>]*>on index\\.stakwork\\.ai</span>`);
    expect(field(await page())).toContain('value=""');
    await edit();
    fake.state.repos.get(ACME_TOOLS_REPO)!.private = false;
    await edit(`git+${ACME_TOOLS_REPO}#package`);
    // No name yet: the first segment most of its packages share, on a tie the first opened. Shown, not saved.
    expect(field(await page())).toContain('value="stadeum"');
    expect(fake.state.publisher).toBeNull();

    // Not a name: said before strut is asked.
    for (const bad of ["", "Acme", "9lives", "acme tools", "a".repeat(65)]) {
      expect(await nameBox(bad)).toEqual({ error: "Use lowercase letters, digits and hyphens, starting with a letter." });
    }
    expect(fake.state.publisher).toBeNull();

    // The admin's own: saved, and the box is listed under it, with its packages alone.
    expect(await nameBox(" acme ")).toEqual({});
    expect(fake.state.publisher).toMatchObject({ name: "acme" });
    let html = await page();
    expect(field(html)).toContain('value="acme"');
    expect(field(html)).not.toContain('disabled=""');
    expect(html).toMatch(line("acme"));
    expect(await listBox(INDEX)).toEqual({ status: "listed" });
    expect(desk().rows).toEqual({ acme: expect.objectContaining({ repos: { "acme/tools": `git+${ACME_TOOLS_REPO}@main#package` } }) });

    // Listed: the name stays, and the field is closed. The same name again is no change.
    expect(await nameBox("stadeum")).toEqual({ error: "It’s listed on index.stakwork.ai. Take it off first." });
    expect(await nameBox("acme")).toEqual({});
    expect(fake.state.publisher!.name).toBe("acme");
    html = await page();
    expect(field(html)).toContain('disabled=""');
    expect(html).toContain("Take it off index.stakwork.ai to change it.");

    // Taken off: it changes, and the box's other package is the one to list.
    expect(await unlistBox(INDEX)).toEqual({});
    expect(await nameBox("stadeum")).toEqual({});
    html = await page();
    expect(field(html)).not.toContain('disabled=""');
    expect(html).toMatch(line("stadeum"));
    expect(html).not.toMatch(line("acme"));

    // A request that waits holds the name too, until it is withdrawn.
    process.env.STRUT_PUBLIC_URL = "https://strut.acme.example.com";
    expect(await listBox(INDEX)).toEqual({ status: "pending" });
    expect(await nameBox("acme")).toEqual({ error: "A request waits on index.stakwork.ai. Withdraw it first." });
    html = await page();
    expect(field(html)).toContain('disabled=""');
    expect(html).toContain("Withdraw the request on index.stakwork.ai to change it.");

    // Refused under one name, the box takes another: the refusal is the old name's, and the new one can be listed.
    refuseListing(desk(), "stadeum", "Not a package we list");
    expect((await listBox(INDEX)).error).toMatch(/^The index refused it\./);
    expect(await page()).toContain("Refused");
    expect(await nameBox("acme")).toEqual({});
    html = await page();
    expect(html).toMatch(line("acme"));
    expect(html).not.toContain("Refused");
    expect(html.match(/>List</g)).toHaveLength(1);

    // A name none of its packages has: nothing to list, and the page says so.
    expect(await nameBox("other")).toEqual({});
    html = await page();
    expect(html).toMatch(/None of your packages start with <code[^>]*>other\/<\/code>\./);
    expect(html).not.toContain(" on index.stakwork.ai");
    expect(await listBox(INDEX)).toEqual({ error: "Add a package first." });
  });

  it("waits for the index's operator on an address it doesn't list by itself, withdraws, and shows the operator's answer", async () => {
    process.env.STRUT_PUBLIC_URL = "https://strut.acme.example.com";
    await edit();
    expect(await listBox(INDEX)).toEqual({ status: "pending" });
    expect(desk().pending).toMatchObject([{ prefix: "stadeum", reason: "host" }]);
    let html = await page();
    expect(html).toContain("Waiting for approval");
    expect(html).toContain("Withdraw");

    // Withdraw: the request goes.
    expect(await unlistBox(INDEX)).toEqual({});
    expect(desk().pending).toEqual([]);
    expect(await page()).toContain(">List<");

    // Asked again and approved: listed, read off the index's card.
    await listBox(INDEX);
    approveListing(desk(), "stadeum");
    html = await page();
    expect(html).toContain("Listed");
    expect(html).not.toContain("Waiting for approval");
    await unlistBox(INDEX);

    // Asked again and refused: the next ask says so, and the line shows it.
    await listBox(INDEX);
    refuseListing(desk(), "stadeum", "Not a package we list");
    expect((await listBox(INDEX)).error).toMatch(/^The index refused it\. Strut says: Not a package we list/);
    html = await page();
    expect(html).toContain("Refused");
    expect(html).toContain("Not a package we list");
  });

  it("says plainly when the box isn't at a public https address, and when the index can't read a repo", async () => {
    await edit();
    // No STRUT_PUBLIC_URL: the box's strut is reached at its address on the network alone.
    delete process.env.STRUT_PUBLIC_URL;
    expect((await listBox(INDEX)).error).toMatch(/^This box isn’t at a public https address, so an index can’t read it\. Strut says: base "http:\/\/127\.0\.0\.1:\d+\/strut" is not https/);
    expect(desk().rows).toEqual({});

    process.env.STRUT_PUBLIC_URL = SWARM;
    fake.state.repos.get(STRUT_CANVAS_REPO)!.private = true;
    expect((await listBox(INDEX)).error).toMatch(/^The index can’t read that repo\. It must be public\. Strut says: /);
    expect(desk().rows).toEqual({});
    expect(await page()).toContain("The index can’t read that repo.");
  });

  it("shows a name another key holds, says where to follow an index, and asks nothing of one whose card is a file", async () => {
    expect(await listBox(INDEX)).toEqual({ error: "Add a package first." });
    await edit();
    desk().rows.stadeum = { key: "o".repeat(52), urls: ["https://other.example.com/packages/catalog?public=1"] };
    fake.state.publisher = { key: "k".repeat(52), name: "stadeum", public: "p".repeat(52), publicChannels: [] };
    let html = await page();
    expect(html).toContain("Name held by another key");
    expect(html).not.toContain(">List<");

    delete fake.state.indexes.get(STAKWORK_INDEX_KEY)!.desk;
    expect(await page()).not.toContain(" on index.stakwork.ai");

    fake.state.followed = [];
    html = await page();
    expect(html).toMatch(/To list your packages, follow an index on <a [^>]*href="\/packages#indexes"/);
    expect(asks()).toEqual([]);
  });

  it("refuses a member every read and write, sending them home, and strut sees nothing", async () => {
    await edit();
    fake.state.requests = [];
    who.email = "ben@acme.test";
    const home = expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/;/) });
    await expect(editRepository(STRUT_CANVAS_REPO)).rejects.toEqual(home);
    await expect(repoChanges(CANVAS)).rejects.toEqual(home);
    await expect(commitRepo(CANVAS, "x", true)).rejects.toEqual(home);
    await expect(pullRepo(CANVAS)).rejects.toEqual(home);
    await expect(closeRepo(CANVAS)).rejects.toEqual(home);
    await expect(nameBox("acme")).rejects.toEqual(home);
    await expect(listBox(INDEX)).rejects.toEqual(home);
    await expect(unlistBox(INDEX)).rejects.toEqual(home);
    await expect(PublishingPage()).rejects.toEqual(home);
    expect(packageCalls()).toEqual([]);
    expect(fake.state.publisher).toBeNull();
  });
});

describe("team packages", () => {
  const TOOL = "acme/tool";
  const NOTES = "acme/notes";
  const d = (pkg: string, v: string) => releaseDigest(pkg, v);
  const team = () => fake.state.team;
  const main = (pkg = TOOL) => team().catalog?.channels.main?.[pkg];
  const stable = (pkg = TOOL) => team().catalog?.channels.stable?.[pkg];
  const record = (digest: string) => team().pushes.find((p) => p.digest === digest)!;
  /** Ben, the member, pushes from his own machine, as his link's token does. */
  const push = (version: string, base?: string, waiting = false, files?: Array<{ path: string; status: "added" | "modified" | "deleted" }>) =>
    pushRelease(team(), { package: TOOL, version, ...(base ? { base } : {}), actor: memberActor, waiting, ...(files ? { files } : {}) });
  /** The section, rendered, and the rows in it. */
  const section = async () => {
    const html = await page();
    return html.slice(html.indexOf('aria-labelledby="team-packages"'));
  };
  const row = (html: string, pkg: string) => {
    const at = html.indexOf(`>${pkg}</code>`);
    expect(at).toBeGreaterThan(-1);
    return html.slice(at + 1, html.indexOf("</li>", at));
  };
  /** A row as it reads: its lines' words, in order. */
  const says = (html: string, pkg: string) =>
    row(html, pkg)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const checked = (html: string) => html.match(/role="radio" aria-checked="true"[^>]*>([^<]+)</)?.[1];
  const teamCalls = () => fake.state.requests.filter((r) => /\/strut\/(packages\/(catalog|channels|releases)|publisher)/.test(r));

  beforeEach(async () => {
    fake.state.publisher = { key: "k".repeat(52), name: "acme", publicChannels: [] };
    await db.user.update({ where: { actor: memberActor }, data: { name: "Ben" } });
  });

  it("shows whether members can push, off at first, and saves each choice as this admin", async () => {
    const html = await section();
    expect(html).toContain(">Team packages<");
    expect(html).toContain("Members can push");
    expect(checked(html)).toBe("Off");
    expect(html).toContain("No team packages yet.");
    // Its own section, after the packages kept in git.
    const whole = await page();
    expect(whole.indexOf('id="team-packages"')).toBeGreaterThan(whole.indexOf('id="packages"'));

    expect(await setMembersCanPush("review")).toEqual({});
    expect(fake.state.publisher).toMatchObject({ membersPush: "review" });
    expect(checked(await section())).toBe("Review first");
    expect(await setMembersCanPush("on")).toEqual({});
    expect(checked(await section())).toBe("On");
    expect(await setMembersCanPush("off")).toEqual({});
    expect(fake.state.publisher!.membersPush).toBeUndefined();
    expect(checked(await section())).toBe("Off");

    // Strut mints the publisher's key for a box that has none yet.
    fake.state.publisher = null;
    expect(await setMembersCanPush("review")).toEqual({});
    expect(fake.state.publisher).toMatchObject({ key: expect.any(String), membersPush: "review" });

    // Not a choice: said before strut is asked.
    fake.state.requests = [];
    expect(await setMembersCanPush("always" as never)).toEqual({ error: "Choose Off, Review first or On." });
    expect(teamCalls()).toEqual([]);

    // Never the channels' names on the screen.
    expect(await section()).not.toMatch(/channel|\bmain\b|\bstable\b/i);
  });

  it("shows each package's latest with who pushed it, what was released, and releases and rolls back as this admin", async () => {
    push("1.0");
    publishRelease(team(), NOTES, "0.4", "main");
    publishRelease(team(), NOTES, "0.4", "stable");
    expect(await releasePackage(TOOL, d(TOOL, "1.0"))).toEqual({});
    expect(stable()).toBe(d(TOOL, "1.0"));
    push("1.1", d(TOOL, "1.0"));
    push("1.2", d(TOOL, "1.1"));

    let html = await section();
    // One row per package in the box's catalog, by name.
    expect(html.indexOf(`>${NOTES}</code>`)).toBeLessThan(html.indexOf(`>${TOOL}</code>`));
    // Nothing before what was released: nothing to roll back to.
    expect(says(html, TOOL)).toBe("acme/tool Latest 1.2 · Ben, just now Release 1.2 Released 1.0 · Ben, just now");
    expect(row(html, TOOL)).toMatch(/<time dateTime="[^"]+" title="[^"]+">just now<\/time>/);
    // A release the box published itself: no one pushed it. Latest is what was released.
    expect(says(html, NOTES)).toBe("acme/notes Latest 0.4 Released");

    // Release: what desktops that take only released packages get next.
    expect(await releasePackage(TOOL, d(TOOL, "1.2"))).toEqual({});
    expect(stable()).toBe(d(TOOL, "1.2"));
    // Roll back offers what came before, newest first.
    html = await section();
    expect(says(html, TOOL)).toBe("acme/tool Latest 1.2 · Ben, just now Released Roll back ▾ 1.1 1.0");
    expect([...row(html, TOOL).matchAll(/role="menuitem"[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["1.1", "1.0"]);

    // Roll back: the released one moves back, and Release brings it forward again.
    expect(await releasePackage(TOOL, d(TOOL, "1.0"))).toEqual({});
    expect(stable()).toBe(d(TOOL, "1.0"));
    expect(main()).toBe(d(TOOL, "1.2"));
    expect(says(await section(), TOOL)).toBe("acme/tool Latest 1.2 · Ben, just now Release 1.2 Released 1.0 · Ben, just now");

    // What strut refuses comes back in the page's words; what isn't a release is said before strut is asked.
    expect(await releasePackage(TOOL, d(TOOL, "9.9"))).toEqual({ error: "That release isn’t here any more." });
    fake.state.requests = [];
    expect(await releasePackage("acme", d(TOOL, "1.0"))).toEqual({ error: "That isn’t a package name." });
    expect(await releasePackage(TOOL, "1.0")).toEqual({ error: "That isn’t a release." });
    expect(teamCalls()).toEqual([]);
  });

  it("holds a member's push for review: Review shows what it changed, Merge puts it in, and one made before the latest moved is out of date", async () => {
    expect(await setMembersCanPush("review")).toEqual({});
    // The package's first push: nothing in yet, only the push that waits.
    push("1.0", undefined, true, [{ path: "workflows/triage.yaml", status: "added" }]);
    expect(says(await section(), TOOL)).toBe("acme/tool Waiting 1.0 · Ben, just now Review");

    const first = await pushChanges(d(TOOL, "1.0"));
    if (first.error !== undefined) throw new Error(first.error);
    expect(first.diff).toMatchObject({ package: TOOL, version: "1.0", digest: d(TOOL, "1.0"), files: [{ path: "workflows/triage.yaml", status: "added" }], stat: " 1 file changed" });
    expect(first.diff.base).toBeUndefined();
    expect(first.diff.patch).toContain("+++ b/workflows/triage.yaml");

    // Merge: in, as this admin. Nothing is released until an admin says so.
    expect(await mergePush(d(TOOL, "1.0"))).toEqual({});
    expect(record(d(TOOL, "1.0"))).toMatchObject({ state: "merged", by: adminActor });
    expect(main()).toBe(d(TOOL, "1.0"));
    expect(says(await section(), TOOL)).toBe("acme/tool Latest 1.0 · Ben, just now Release 1.0 Released None");

    // Two pushes made on 1.0. Once one is in, the other is out of date: it can't be merged, only declined.
    push("1.1", d(TOOL, "1.0"), true);
    push("1.2", d(TOOL, "1.0"), true);
    expect(says(await section(), TOOL)).toBe("acme/tool Latest 1.0 · Ben, just now Release 1.0 Released None Waiting 1.2 · Ben, just now Review Waiting 1.1 · Ben, just now Review");
    expect((await pushChanges(d(TOOL, "1.1"))).diff).toMatchObject({ base: d(TOOL, "1.0") });
    expect(await mergePush(d(TOOL, "1.1"))).toEqual({});
    expect(says(await section(), TOOL)).toBe("acme/tool Latest 1.1 · Ben, just now Release 1.1 Released None Waiting 1.2 · Ben, just now Out of date Review");
    expect(await mergePush(d(TOOL, "1.2"))).toEqual({ error: "Out of date.", behind: true });
    expect(main()).toBe(d(TOOL, "1.1"));
    expect(record(d(TOOL, "1.2")).state).toBe("waiting");

    // Decline: it stays out, and is never offered to roll back to.
    expect(await declinePush(d(TOOL, "1.2"))).toEqual({});
    expect(record(d(TOOL, "1.2"))).toMatchObject({ state: "declined", by: adminActor });
    expect(await releasePackage(TOOL, d(TOOL, "1.1"))).toEqual({});
    expect(says(await section(), TOOL)).toBe("acme/tool Latest 1.1 · Ben, just now Released Roll back ▾ 1.0");

    // Decided already, or never pushed: plain words. Not a push at all: said before strut is asked.
    expect(await declinePush(d(TOOL, "1.2"))).toEqual({ error: "It isn’t waiting any more." });
    expect(await mergePush(d(TOOL, "9.9"))).toEqual({ error: "That push isn’t here any more." });
    expect(await pushChanges(d(TOOL, "9.9"))).toEqual({ error: "That push isn’t here any more." });
    fake.state.requests = [];
    expect(await mergePush("1.2")).toEqual({ error: "That isn’t a push." });
    expect(await pushChanges("")).toEqual({ error: "That isn’t a push." });
    expect(teamCalls()).toEqual([]);
  });

  it("shows no section from a strut that takes no pushes", async () => {
    team().unsupported = true;
    const html = await page();
    expect(html).not.toContain("Team packages");
    expect(html).toContain('id="packages"');
  });

  it("refuses a member every read and write, sending them home, and strut sees nothing", async () => {
    push("1.0", undefined, true);
    fake.state.requests = [];
    who.email = "ben@acme.test";
    const home = expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/;/) });
    await expect(setMembersCanPush("on")).rejects.toEqual(home);
    await expect(releasePackage(TOOL, d(TOOL, "1.0"))).rejects.toEqual(home);
    await expect(pushChanges(d(TOOL, "1.0"))).rejects.toEqual(home);
    await expect(mergePush(d(TOOL, "1.0"))).rejects.toEqual(home);
    await expect(declinePush(d(TOOL, "1.0"))).rejects.toEqual(home);
    expect(teamCalls()).toEqual([]);
    expect(record(d(TOOL, "1.0")).state).toBe("waiting");
    expect(fake.state.publisher!.membersPush).toBeUndefined();
  });
});

describe("what anyone may run here", () => {
  const SELLING = { name: "strut/selling", activeVersion: "v1", versions: ["v1"], title: "Selling", icon: "store", grants: { workflows: [], steps: ["selling/view"], sqlite: false, automations: [] }, publisher: "strut", admin: true as const };
  beforeEach(() => {
    process.env.STRUT_PUBLIC_URL = "https://strut.acme.test";
  });

  it("frames strut's Selling app last, below the packages, when strut lists it, and shows nothing of it when strut doesn't", async () => {
    expect(await page()).not.toContain('title="Selling"');
    fake.state.apps.push({ ...SELLING });
    try {
      const html = await page();
      expect(html).toContain('<section aria-label="Selling"');
      expect(html).toContain('<iframe title="Selling"');
      expect(html.indexOf('title="Selling"')).toBeGreaterThan(html.lastIndexOf("No packages yet."));
      expect(html.indexOf('id="packages"')).toBeGreaterThan(html.indexOf('id="publisher-name"'));
      // Stadeum draws none of it: no price, no workflow, only the frame.
      expect(html).not.toMatch(/per run|markup/i);
    } finally {
      fake.state.apps = fake.state.apps.filter((a) => a.name !== SELLING.name);
    }
  });
});
