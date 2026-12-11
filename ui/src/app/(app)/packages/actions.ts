"use server";

import { revalidatePath } from "next/cache";

import { namesOf } from "@/lib/members";
import { addedNames, releaseImages, savePackageImage, type PackageImageInput } from "@/lib/ops/added";
import { stackServices } from "@/lib/ops/store";
import {
  catalogSubscriptionId,
  DIGEST_RE,
  explainRefusal,
  followedActors,
  followedFrom,
  followedIdOf,
  followedOf,
  followingFrom,
  hostOf,
  imagesNeeded,
  type ImageNeed,
  INDEX_ID_RE,
  indexIdOf,
  INSTALL_ID_RE,
  installWatch,
  PACKAGE_NAME_RE,
  parseRepositoryRef,
  repoRefusal,
  settableSecret,
  SUBSCRIPTION_ID_RE,
  subscriptionIdOf,
  takenBy,
  Z32_KEY_RE,
  type Followed,
  type InstallWatch,
} from "@/lib/packages";
import { requireAdmin } from "@/lib/session";
import {
  commitPackage,
  followPackageCatalog,
  followPackageIndex,
  followPackageRef,
  getPackageCommit,
  getPackageInstall,
  listPackageIndexes,
  listPackageInstalls,
  listPackages,
  listPackageSubscriptions,
  listRepoForks,
  openPackageRepo,
  putDeploymentSetting,
  searchPackages,
  startPackageInstall,
  StrutHttpError,
  syncPackageSubscription,
  uninstallPackage,
  unfollowPackageIndex,
  unfollowPackageSubscription,
  type PackageCommitDone,
  type PackageCommitPlan,
  type PackageIndex,
  type PackageSearch,
  type PackageSubscription,
  type RepoFork,
  type UninstallResult,
} from "@/lib/strut/client";

/**
 * The Packages page's writes and its search, each an admin's, each through
 * strut's API with the deployment key on the server (strut `specs/API.md`
 * §16). A refusal comes back in plain words with strut's own after them;
 * nothing here installs without the admin's click on Install. A package
 * edited here is Publishing's (`../publishing/actions.ts`).
 */

type Failed = { error: string };

function refusal(err: unknown): string {
  if (err instanceof StrutHttpError) return explainRefusal(err.detail, err.status);
  return "Strut isn’t answering. Nothing changed.";
}

/** Every page: the rail lists the apps a package brings. */
const changed = () => revalidatePath("/", "layout");

export type FindResult = PackageSearch | Failed;

/** `GET /packages/search`: the indexes the box follows (the store), and what each linked Stadeum keeps. An empty query lists what they have. */
export async function findPackages(q: string): Promise<FindResult> {
  await requireAdmin();
  try {
    return await searchPackages(typeof q === "string" ? q.trim().slice(0, 200) : "");
  } catch (err) {
    console.warn(`[packages] search failed: ${err instanceof Error ? err.message : String(err)}`);
    return { error: "Strut isn’t answering." };
  }
}

export type InstallOutcome = InstallWatch | (Failed & { status?: never });

/**
 * `POST /packages/install { ref, index, digest, wait: false }` as this
 * admin: the package by its name, through the index the hit came from, at
 * the release the admin reviewed. Strut answers at once with the install's
 * record and goes on behind it: the page follows it with `installProgress`.
 * Strut checks it against the publisher's signed catalog and builds its
 * apps before it writes anything.
 */
export async function install(pkg: string, index: string, digest?: string): Promise<InstallOutcome> {
  const me = await requireAdmin();
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  if (typeof index !== "string" || !INDEX_ID_RE.test(index)) return { error: "That isn’t an index you follow." };
  if (digest !== undefined && (typeof digest !== "string" || !DIGEST_RE.test(digest))) return { error: "That isn’t a release." };
  try {
    const watch = installWatch(await startPackageInstall(pkg, { index, ...(digest ? { digest } : {}) }, me.actor));
    if (watch.status === "done") changed();
    return watch;
  } catch (err) {
    return { error: refusal(err) };
  }
}

/**
 * The admin's own forks of the repository a package is kept in
 * (`GET /packages/repos/forks`, with their GitHub account): the install
 * dialog offers them beside Install, for someone who means to change the
 * package. None is the usual answer, and a failure is none too.
 */
export async function forksOf(source: string): Promise<RepoFork[]> {
  const me = await requireAdmin();
  if (typeof source !== "string" || !source.startsWith("git+https://") || source.length > 500) return [];
  try {
    return await listRepoForks(source, me.actor);
  } catch (err) {
    console.warn(`[packages] forks not read: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

export type ForkOutcome = { package: string; missingSecrets: string[]; missingImages: string[]; error?: never } | (Failed & { package?: never });

/**
 * Install a fork in place of the package it is a fork of:
 * `POST /packages/repos { url, path? }` as this admin, which is Publishing's
 * Add. The package is installed from the fork and can be edited here; a
 * Commit on Publishing sends the changes back as a pull request.
 */
export async function installFork(url: string, path?: string): Promise<ForkOutcome> {
  const me = await requireAdmin();
  if (typeof url !== "string" || !/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(url)) return { error: "That isn’t a fork." };
  if (path !== undefined && (typeof path !== "string" || path.length > 300 || !path.split("/").every((part) => /^[A-Za-z0-9._-]+$/.test(part) && !/^\.+$/.test(part)))) {
    return { error: "That isn’t a folder." };
  }
  try {
    const { repo, install: result } = await openPackageRepo({ url, ...(path ? { path } : {}) }, me.actor);
    changed();
    return { package: repo.package, missingSecrets: result.missingSecrets, missingImages: result.missingImages };
  } catch (err) {
    if (err instanceof StrutHttpError) return { error: repoRefusal(err.detail, err.status).error };
    return { error: "Strut isn’t answering. Nothing changed." };
  }
}

/** Following an install: its record, or why there is none now. `retry`: strut didn't answer this time. */
export type ProgressOutcome = InstallWatch | (Failed & { retry: boolean; status?: never });

/**
 * `GET /packages/installs/:id`: how far an install is, whichever door
 * started it. Once it is done every page reads the box again, since a
 * package's apps join everyone's list.
 */
export async function installProgress(id: string): Promise<ProgressOutcome> {
  await requireAdmin();
  if (typeof id !== "string" || !INSTALL_ID_RE.test(id)) return { error: "That isn’t an install.", retry: false };
  try {
    const install = await getPackageInstall(id);
    if (!install) {
      return { error: "This install is no longer tracked. Check the Installed list.", retry: false };
    }
    const watch = installWatch(install);
    if (watch.status === "done") changed();
    return watch;
  } catch (err) {
    console.warn(`[packages] install ${id}: ${err instanceof Error ? err.message : String(err)}`);
    return { error: "Strut isn’t answering. Still trying.", retry: true };
  }
}

export type UninstallOutcome = (UninstallResult & { error?: never }) | (Failed & { removed?: never; kept?: never });

/** `DELETE /packages/:publisher/:name` as this admin. What people edited here stays. */
export async function uninstall(pkg: string): Promise<UninstallOutcome> {
  const me = await requireAdmin();
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  try {
    const r = await uninstallPackage(pkg, me.actor);
    await letGoOfImages([pkg]);
    changed();
    return r;
  } catch (err) {
    return { error: refusal(err) };
  }
}

export type FollowOutcome = { index: PackageIndex; error?: never } | (Failed & { index?: never });

/**
 * Follow an index by its key, from the store's link or the form: `PUT
 * /packages/indexes/<its host> { key, urls: [url], label: host }`. Never
 * replaces another key filed under that id: a link must not change which
 * key this box trusts for names.
 */
export async function followIndex(key: string, url: string): Promise<FollowOutcome> {
  await requireAdmin();
  key = typeof key === "string" ? key.trim() : "";
  url = typeof url === "string" ? url.trim() : "";
  if (!Z32_KEY_RE.test(key)) return { error: "That key isn’t valid. Copy it exactly from the index." };
  if (!/^https?:\/\/\S+$/.test(url)) return { error: "Give the address its card is served at, starting https://." };
  const id = indexIdOf(url);
  try {
    const followed = await listPackageIndexes();
    const same = followed.find((i) => i.key === key);
    if (same) return { index: same };
    if (followed.some((i) => i.id === id)) {
      return { error: `You already follow an index at ${hostOf(url)} with a different key. Remove it first.` };
    }
    const index = await followPackageIndex(id, { key, urls: [url], label: hostOf(url) });
    revalidatePath("/packages");
    return { index };
  } catch (err) {
    return { error: refusal(err) };
  }
}

/** `DELETE /packages/indexes/:id`. What was installed through it stays. */
export async function unfollowIndex(id: string): Promise<{ error?: string }> {
  await requireAdmin();
  if (typeof id !== "string" || !INDEX_ID_RE.test(id)) return { error: "That isn’t an index you follow." };
  try {
    await unfollowPackageIndex(id);
  } catch (err) {
    return { error: refusal(err) };
  }
  revalidatePath("/packages");
  return {};
}

/**
 * `PUT /secrets/:name { value }`: a key an installed package requires, in
 * strut's deployment store, for every run. Only a name an installed package
 * requires and does not manage itself (`boxSecrets`: never one it reads
 * only when set, nor a person's own), or one a package the box follows
 * waits for; the value
 * goes to strut and nowhere else. What waited for it is read again now, so
 * it installs without waiting for strut's next look.
 */
export async function setSecret(name: string, value: string): Promise<{ error?: string }> {
  await requireAdmin();
  value = typeof value === "string" ? value.trim() : "";
  if (!value) return { error: "Paste the value first." };
  if (value.length > 64 * 1024) return { error: "That is longer than any key." };
  try {
    const [installed, followed] = await Promise.all([listPackages(), listPackageSubscriptions().catch(() => [])]);
    if (typeof name !== "string" || !settableSecret(name, installed, followed)) return { error: "No installed package needs that key." };
    await putDeploymentSetting(name, value);
    for (const s of followed.filter((f) => f.waiting?.secrets.includes(name))) readInBackground(s.id);
  } catch (err) {
    return { error: refusal(err) };
  }
  revalidatePath("/packages");
  return {};
}

// ── from a repository ───────────────────────────────────────────────────

/** Strut's subscriptions, each with whose it is: the page's Followed list. */
async function followedAs(subs: PackageSubscription[], me: { actor: string }): Promise<Followed[]> {
  return followedOf(subs, await namesOf(followedActors(subs)), me.actor);
}

/**
 * A subscription read now, the page not waiting on it: strut answers only
 * once the read is done, an install it makes included, so the page follows
 * it with `followedProgress` instead.
 */
function readInBackground(id: string) {
  void syncPackageSubscription(id).catch((err) => console.warn(`[packages] reading ${id} failed: ${err instanceof Error ? err.message : String(err)}`));
}

/** Following started: what strut answered, and when it was last read before (none: never), so the page knows when the new read is done. */
export type FollowRepoOutcome = { followed: Followed; before?: string; error?: never } | (Failed & { followed?: never });

/**
 * From a repository, kept up to date: `PUT /packages/subscriptions/:id
 * { ref }` as this admin, who is then its person (strut `specs/API.md`
 * §16, "Whose a subscription is"): what it installs is theirs, and a
 * private repository is read with their own account alone. The body never
 * names a person. The repository's package already followed (on any
 * branch, by anyone) is the same subscription, so following it again
 * moves it to this branch and makes it this admin's. A package a followed
 * bundle lists is that bundle's: strut would leave a second subscription
 * nothing to do. A bundle's repository is followed the same way, every
 * package it lists with it (the Software card is one). Strut answers at
 * once and reads it behind the answer.
 */
export async function followRepository(raw: string): Promise<FollowRepoOutcome> {
  const me = await requireAdmin();
  const r = parseRepositoryRef(raw);
  if ("error" in r) return { error: r.error };
  if (r.commit) return { error: "A commit can’t be kept up to date. Name a branch, or turn off Keep it up to date." };
  try {
    const found = followingFrom(await listPackageSubscriptions(), r.ref);
    if (found?.part) {
      return { error: `It’s already part of ${followedFrom(found.sub)}.` };
    }
    const same = found?.sub;
    const sub = await followPackageRef(same?.id ?? subscriptionIdOf(r), r.ref, me.actor);
    revalidatePath("/packages");
    const [followed] = await followedAs([sub], me);
    return { followed: followed!, ...(same?.ref === r.ref && same.checkedAt ? { before: same.checkedAt } : {}) };
  } catch (err) {
    return { error: refusal(err) };
  }
}

/**
 * Follow a package a linked Stadeum keeps: `PUT /packages/subscriptions/:id
 * { peer, package, channel: "main" }` as this admin, who is then its
 * person, so it is read through their own link to that Stadeum, else the
 * box's. Its latest installs, and each change after it. The same package
 * already followed from there is the same subscription. Strut answers at
 * once and reads it behind the answer.
 */
export async function followFromStadeum(peer: string, pkg: string): Promise<FollowRepoOutcome> {
  const me = await requireAdmin();
  if (typeof peer !== "string" || !SUBSCRIPTION_ID_RE.test(peer)) return { error: "That isn’t a Stadeum you’re linked to." };
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  try {
    const subs = await listPackageSubscriptions();
    const same = subs.find((s) => s.peer === peer && s.package === pkg);
    const sub = await followPackageCatalog(catalogSubscriptionId(peer, pkg, subs), { peer, package: pkg, channel: "main" }, me.actor);
    revalidatePath("/packages");
    const [followed] = await followedAs([sub], me);
    return { followed: followed!, ...(same?.checkedAt ? { before: same.checkedAt } : {}) };
  } catch (err) {
    return { error: refusal(err) };
  }
}

/**
 * From a repository, once: `POST /packages/install { ref, wait: false }`
 * as this admin, followed as any install is (`installProgress`). A private
 * repository is read with this admin's own account; a tag or a commit
 * after @ is fine here.
 */
export async function installFromRepository(raw: string): Promise<InstallOutcome> {
  const me = await requireAdmin();
  const r = parseRepositoryRef(raw);
  if ("error" in r) return { error: r.error };
  try {
    const watch = installWatch(await startPackageInstall(r.ref, {}, me.actor));
    if (watch.status === "done") changed();
    return watch;
  } catch (err) {
    return { error: refusal(err) };
  }
}

/** Check now: strut reads it again (`POST /packages/subscriptions/:id/sync`) behind the answer. `before`: when it was last read. */
export async function checkFollowed(id: string): Promise<{ before?: string; error?: never } | Failed> {
  await requireAdmin();
  if (typeof id !== "string" || !SUBSCRIPTION_ID_RE.test(id)) return { error: "That isn’t followed." };
  try {
    const sub = (await listPackageSubscriptions()).find((s) => s.id === id);
    if (!sub) return { error: "That isn’t followed any more." };
    readInBackground(id);
    return sub.checkedAt ? { before: sub.checkedAt } : {};
  } catch (err) {
    return { error: refusal(err) };
  }
}

/** A followed thing as it stands, and the install it is making now. `followed: null`: the box no longer follows it. `retry`: strut didn't answer this time. */
export type FollowedProgress = { followed: Followed | null; install?: InstallWatch; error?: never } | (Failed & { retry: boolean; followed?: never });

/**
 * How a read is going: strut's record of the subscription, and its
 * install while one runs (a bundle's: the part strut is installing now).
 * Once its last read is newer than `before`, the read is done (a
 * bundle's, once every part is read), and every page reads the box again.
 */
export async function followedProgress(id: string, before?: string): Promise<FollowedProgress> {
  const me = await requireAdmin();
  if (typeof id !== "string" || !SUBSCRIPTION_ID_RE.test(id)) return { error: "That isn’t followed.", retry: false };
  try {
    const [subs, installs] = await Promise.all([listPackageSubscriptions(), listPackageInstalls()]);
    const sub = subs.find((s) => s.id === id);
    if (!sub) return { followed: null };
    const running = installs.find((i) => followedIdOf(i.ref) === id && i.finishedAt === undefined);
    if (sub.checkedAt && sub.checkedAt !== before && !running) changed();
    const [followed] = await followedAs([sub], me);
    return { followed: followed!, ...(running ? { install: installWatch(running) } : {}) };
  } catch (err) {
    console.warn(`[packages] reading ${id}: ${err instanceof Error ? err.message : String(err)}`);
    return { error: "Strut isn’t answering. Still trying.", retry: true };
  }
}

/**
 * Stop following: `DELETE /packages/subscriptions/:id?uninstall=1`, a
 * bundle's parts with it. What it installed goes too, every part's, as an
 * uninstall does (what people edited here is kept): strut installed it
 * through the distro's door, which alone updates and removes it, so left
 * behind it would be a package nothing updates and no admin can uninstall
 * here. Remove Software is this, on the bundle's row.
 */
export async function unfollow(id: string): Promise<{ uninstalled: string[]; error?: never } | (Failed & { uninstalled?: never })> {
  await requireAdmin();
  if (typeof id !== "string" || !SUBSCRIPTION_ID_RE.test(id)) return { error: "That isn’t followed." };
  try {
    const r = await unfollowPackageSubscription(id);
    await letGoOfImages(r?.uninstalled ?? []);
    changed();
    return r ?? { uninstalled: [] };
  } catch (err) {
    return { error: refusal(err) };
  }
}

// ── Commit… ─────────────────────────────────────────────────────────────

export type CommitPlanOutcome = { plan: PackageCommitPlan; error?: never } | (Failed & { plan?: never });

/**
 * What Commit… would do for a package kept here or followed from a linked
 * Stadeum: `GET /packages/:publisher/:name/commit` as this admin, so the
 * linked Stadeum is read as they reach it. A repository's Commit… is
 * Publishing's own.
 */
export async function commitPlan(pkg: string): Promise<CommitPlanOutcome> {
  const me = await requireAdmin();
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  try {
    return { plan: await getPackageCommit(pkg, me.actor) };
  } catch (err) {
    return { error: refusal(err) };
  }
}

export type CommitOutcome = { done: PackageCommitDone; error?: never } | (Failed & { done?: never });

/**
 * Commit…: `POST /packages/:publisher/:name/commit { message, replace? }`
 * as this admin. Kept here, a release onto the box's latest; followed, sent
 * to the Stadeum it comes from, which takes it or holds it for review.
 * `replace`: the locked edits the admin chose to send over the team's
 * change, never more than they confirmed.
 */
export async function commitHere(pkg: string, message: string, replace: string[] = []): Promise<CommitOutcome> {
  const me = await requireAdmin();
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  message = typeof message === "string" ? message.trim() : "";
  if (!message) return { error: "Say what changed first." };
  if (message.length > 4000) return { error: "That message is too long." };
  if (!Array.isArray(replace) || replace.length > 200 || !replace.every((n) => typeof n === "string" && n.length > 0 && n.length <= 300)) return { error: "That isn’t a change made here." };
  try {
    const done = await commitPackage(pkg, { message, ...(replace.length ? { replace } : {}) }, me.actor);
    changed();
    return { done };
  } catch (err) {
    return { error: refusal(err) };
  }
}

// ── a package's own images ──────────────────────────────────────────────

/** Each declared image of `pkg`'s, as the box has it; `pkg` not installed: none. */
async function needsOf(pkg: string): Promise<ImageNeed[]> {
  const installed = await listPackages();
  const p = installed.find((x) => x.package === pkg);
  if (!p?.images) return [];
  const [added, services] = await Promise.all([addedNames(), stackServices()]);
  return imagesNeeded(p, installed, added, services);
}

/** The images a package declares, as the box has them: what an install's done view asks the admin to add. */
export async function imagesFor(pkg: string): Promise<ImageNeed[]> {
  await requireAdmin();
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return [];
  try {
    return await needsOf(pkg);
  } catch (err) {
    console.warn(`[packages] images of ${pkg} not read: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/**
 * Add the image `pkg` declares by `name` (`requires.images`), or move it to
 * the version `pkg` now declares: an added image ops runs beside strut,
 * remembered as `pkg`'s. strut registers its MCP server once it answers.
 * Never a name another holds: another package's image, one added by hand,
 * a service of the stack's.
 */
export async function addImage(pkg: string, name: string, typed: PackageImageInput = {}): Promise<{ error?: string }> {
  await requireAdmin();
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 64 * 1024) : undefined);
  const values = typed && typeof typed.values === "object" && typed.values !== null ? typed.values : {};
  const clean: PackageImageInput = {
    ...(text(typed?.cpus) !== undefined ? { cpus: text(typed.cpus) } : {}),
    ...(text(typed?.memoryGb) !== undefined ? { memoryGb: text(typed.memoryGb) } : {}),
    values: Object.fromEntries(Object.entries(values).flatMap(([k, v]) => (text(v) !== undefined ? [[k, text(v)!]] : []))),
  };
  try {
    const need = (await needsOf(pkg)).find((n) => n.want.name === name);
    if (!need) return { error: `${pkg} doesn’t ask for that image.` };
    if (need.state === "taken") return { error: `${name} is taken by ${takenBy(need.by)}.` };
    if (need.state === "added") return {};
    const saved = await savePackageImage(pkg, need.want, clean, await stackServices());
    revalidatePath("/packages");
    revalidatePath("/updates");
    return saved.ok ? {} : { error: saved.error };
  } catch (err) {
    return { error: refusal(err) };
  }
}

/**
 * After an uninstall: each image those packages asked for goes, unless
 * another installed package declares its name. Strut not answering leaves
 * them as they are, for the next to declare them.
 */
async function letGoOfImages(pkgs: string[]) {
  try {
    await releaseImages(pkgs, listPackages);
  } catch (err) {
    console.warn(`[packages] images of ${pkgs.join(", ")} left: ${err instanceof Error ? err.message : String(err)}`);
  }
}
