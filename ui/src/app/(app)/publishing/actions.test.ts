import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { connectOffers } from "@/lib/connect";
import { db } from "@/lib/db";
import { repoConnectFor, repoEdits, repoWhere } from "@/lib/packages";
import { listApps, listPackageRepos, listPackages, listPublisherListings } from "@/lib/strut/client";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";
import { approveListing, refuseListing } from "@/test/strut-listings";
import { ACME_TOOLS_REPO, fakeIndexes, fakeRepos, STAKWORK_INDEX_KEY, STAKWORK_INDEX_URL, STRUT_CANVAS_REPO, STRUT_CODE_REPO } from "@/test/strut-packages";

// Who is signed in: the real role check runs (lib/session.ts) on the person this email names.
const who = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (who.email ? { user: { email: who.email } } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
// Strut's Selling frame asks for the app router, which a static render has none of.
vi.mock("next/navigation", async (real) => ({ ...(await real<typeof import("next/navigation")>()), useRouter: () => ({ push: () => undefined, replace: () => undefined }) }));

const { closeRepo, commitRepo, editRepository, listBox, nameBox, pullRepo, repoChanges, unlistBox } = await import("./actions");
const { followIndex, installFromRepository, installProgress, uninstall } = await import("../packages/actions");
const { default: PublishingPage } = await import("./page");
const { default: PackagesPage } = await import("../packages/page");

/** The pages as the admin signed in gets them, rendered. */
const page = async () => renderToStaticMarkup(await PublishingPage());
const packagesPage = async () => renderToStaticMarkup(await PackagesPage({ searchParams: Promise.resolve({}) }));

let fake: FakeStack;
const saved = { ...process.env };
let adminActor = "";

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
  await admit("ben@acme.test"); // a member
  who.email = "ada@acme.test";
  Object.assign(fake.state, { indexes: fakeIndexes(), followed: [], installed: [], refusePackage: null, installMs: 0, installs: [], installWaits: false, requests: [] });
  Object.assign(fake.state, { repos: fakeRepos(), subscriptions: [], subscriptionPuts: [], opened: [], pullConflict: null, pushes: [] });
  Object.assign(fake.state, { publisher: null, listingRecords: {}, listingAsks: [] });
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
