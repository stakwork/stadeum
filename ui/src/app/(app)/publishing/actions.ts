"use server";

import { revalidatePath } from "next/cache";

import { env } from "@/lib/env";
import { explainRefusal, INDEX_ID_RE, PACKAGE_NAME_RE, parseRepositoryRef, repoRefusal } from "@/lib/packages";
import { canList, listAsk, listingRef, listingState, prefixOf, takeOffAsk, waitWords } from "@/lib/publishing";
import { requireAdmin } from "@/lib/session";
import {
  askPublisherListing,
  closePackageRepo,
  commitPackageRepo,
  getPackageRepo,
  getPublisher,
  listPublisherListings,
  openPackageRepo,
  packageRepoDiff,
  pullPackageRepo,
  setPublisherName,
  StrutHttpError,
  withdrawPublisherListing,
  type PackageRepo,
  type PackageRepoCommit,
  type PackageRepoDiff,
} from "@/lib/strut/client";

/**
 * The Publishing page's writes, each an admin's, each through strut's API
 * with the deployment key on the server: a package opened here as a git
 * repo (strut `specs/API.md` §16, "Working on a repository"), changed here,
 * committed back, pulled and closed; and each one listed on an index the
 * box follows, under the box's publisher name (`/publisher/listings`,
 * strut `plans/index-listing.md`). A refusal comes back in plain words with
 * strut's own after them.
 */

type Failed = { error: string };

/** A refusal for a package edited here: plain words, and strut's code, by which the page offers an account to connect. */
type RepoFailed = Failed & { code?: string };

function repoFailure(err: unknown, leads?: Record<string, string>): RepoFailed {
  if (err instanceof StrutHttpError) return repoRefusal(err.detail, err.status, leads);
  return { error: "Strut isn’t answering. Nothing changed." };
}

/** Every page: the rail lists the apps a package brings. */
const changed = () => revalidatePath("/", "layout");

/** Open's own word for a name taken: strut says it for a package installed any other way. */
const OPEN_LEADS = { package_conflict: "It’s already installed here another way. Uninstall it, or stop following it, first." };

export type EditOutcome = { repo: PackageRepo; missingSecrets: string[]; error?: never; code?: never } | (RepoFailed & { repo?: never });

/**
 * Add: `POST /packages/repos { url, ref?, path? }` as this admin. Strut
 * fetches the branch with the admin's own account, installs its package,
 * and from then on takes edits to it from any door (the builder, Jamie, an
 * app's own pages) for a Commit to push. A branch only: a tag or a commit
 * never takes a push. Answered once installed, minutes for a big package.
 */
export async function editRepository(raw: string): Promise<EditOutcome> {
  const me = await requireAdmin();
  const r = parseRepositoryRef(raw);
  if ("error" in r) return { error: r.error };
  if (r.commit) return { error: "A commit can’t be edited. Name a branch." };
  try {
    const { repo, install: result } = await openPackageRepo({ url: r.address, ...(r.rev ? { ref: r.rev } : {}), ...(r.folder ? { path: r.folder } : {}) }, me.actor);
    changed();
    return { repo, missingSecrets: result.missingSecrets };
  } catch (err) {
    return repoFailure(err, OPEN_LEADS);
  }
}

export type ChangesOutcome = { diff: PackageRepoDiff; error?: never; code?: never } | (RepoFailed & { diff?: never });

/** What a Commit would push: `GET /packages/repos/:publisher/:name/diff`, the edits made here written into strut's copy. */
export async function repoChanges(pkg: string): Promise<ChangesOutcome> {
  await requireAdmin();
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  try {
    return { diff: await packageRepoDiff(pkg) };
  } catch (err) {
    return repoFailure(err);
  }
}

export type CommitOutcome = { commit: PackageRepoCommit; error?: never; code?: never } | (RepoFailed & { commit?: never });

/**
 * Commit and push: `POST /packages/repos/:publisher/:name/commit` as this
 * admin, the commit theirs. `straight`: onto the branch it follows, which
 * strut names (the page never does); else a new branch, and a pull
 * request into it where the repository is on GitHub. Never forced: a
 * branch that moved is `push_rejected`, and Pull comes first.
 */
export async function commitRepo(pkg: string, message: string, straight: boolean): Promise<CommitOutcome> {
  const me = await requireAdmin();
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  message = typeof message === "string" ? message.trim() : "";
  if (!message) return { error: "Say what changed first." };
  if (message.length > 10_000) return { error: "That message is too long." };
  try {
    const repo = await getPackageRepo(pkg);
    if (!repo) return { error: "It isn’t open for editing here any more." };
    const commit = await commitPackageRepo(pkg, { message, ...(straight === true ? { branch: repo.branch } : {}) }, me.actor);
    changed();
    return { commit };
  } catch (err) {
    return repoFailure(err);
  }
}

export type PullOutcome = { commit: string; local?: string; conflict?: string[]; missingSecrets: string[]; error?: never; code?: never } | (RepoFailed & { commit?: never });

/**
 * Pull: `POST /packages/repos/:publisher/:name/pull` as this admin. What
 * was edited here is committed first (`local`), then git merges the
 * branch and strut installs it. A conflict installs nothing: its files
 * wait, in strut's copy, for a person (or an agent) to resolve them and
 * Pull again.
 */
export async function pullRepo(pkg: string): Promise<PullOutcome> {
  const me = await requireAdmin();
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  try {
    const r = await pullPackageRepo(pkg, me.actor);
    changed();
    return {
      commit: r.commit,
      ...(r.local ? { local: r.local } : {}),
      ...(r.conflict ? { conflict: r.conflict } : {}),
      missingSecrets: r.install?.missingSecrets ?? [],
    };
  } catch (err) {
    return repoFailure(err);
  }
}

/**
 * Close: `DELETE /packages/repos/:publisher/:name`. What it installed
 * stays, uninstalled like any package's; strut's copy goes, and with it a
 * commit made here that was never pushed. A listing stays as it is.
 */
export async function closeRepo(pkg: string): Promise<{ error?: string }> {
  const me = await requireAdmin();
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  try {
    await closePackageRepo(pkg, me.actor);
  } catch (err) {
    return { error: repoFailure(err).error };
  }
  changed();
  return {};
}

// ── listed on an index ──────────────────────────────────────────────────

/** Strut's words for an address an index can't read, said plainly first. */
const ADDRESS_LEAD = "This box isn’t at a public https address, so an index can’t read it.";

function listingFailure(err: unknown): Failed {
  if (!(err instanceof StrutHttpError)) return { error: "Strut isn’t answering. Nothing changed." };
  const address = /^listing_invalid:\s*base\b/.test(err.detail ?? "");
  return { error: explainRefusal(err.detail, err.status, address ? { listing_invalid: ADDRESS_LEAD } : undefined) };
}

export type ListOutcome = { status: "listed" | "pending"; words?: string; error?: never } | (Failed & { status?: never });

function checked(pkg: unknown, index: unknown): Failed | undefined {
  if (typeof pkg !== "string" || !PACKAGE_NAME_RE.test(pkg)) return { error: "That isn’t a package name." };
  if (typeof index !== "string" || !INDEX_ID_RE.test(index)) return { error: "That isn’t an index you follow." };
  return undefined;
}

/**
 * List on an index: `POST /publisher/listings` as this admin, the box's
 * row on that index with this package's repo added (`repos`), the rest of
 * the row as it stands. The person types nothing: the address is the
 * box's (`STRUT_PUBLIC_URL`), the repo the branch the box follows, and the
 * name the package's first segment, set as the box's publisher name on
 * its first listing (`PUT /publisher`). A package under another name is
 * refused before strut is asked. Listed at once, or waiting for the
 * index's operator, with the reason in words.
 */
export async function listPackage(pkg: string, index: string): Promise<ListOutcome> {
  const me = await requireAdmin();
  const bad = checked(pkg, index);
  if (bad) return bad;
  try {
    const [repo, publisher, lines] = await Promise.all([getPackageRepo(pkg), getPublisher(), listPublisherListings()]);
    if (!repo) return { error: "It isn’t open for editing here any more." };
    if (!canList(pkg, publisher?.name)) return { error: `This box lists only packages named ${publisher?.name}/….` };
    const line = lines.find((l) => l.index === index);
    if (!line) return { error: "You don’t follow that index any more." };
    if (!publisher?.name) await setPublisherName(prefixOf(pkg), me.actor);
    const r = await askPublisherListing(listAsk(line, pkg, listingRef(repo), env.strutPublicUrl()), me.actor);
    revalidatePath("/publishing");
    const words = waitWords(r.reason);
    return r.status === "listed" ? { status: "listed" } : { status: "pending", ...(words ? { words } : {}) };
  } catch (err) {
    return listingFailure(err);
  }
}

/**
 * Take off, or Withdraw a request that waits: the row asked for again
 * without this package, or, when nothing else keeps the row there, the
 * row (or the request) taken off the index (`DELETE
 * /publisher/listings/:index`). Boxes that installed it keep it.
 */
export async function unlistPackage(pkg: string, index: string): Promise<{ error?: string }> {
  const me = await requireAdmin();
  const bad = checked(pkg, index);
  if (bad) return bad;
  try {
    const [publisher, lines] = await Promise.all([getPublisher(), listPublisherListings()]);
    const line = lines.find((l) => l.index === index);
    if (!line) return { error: "You don’t follow that index any more." };
    const state = listingState(line, pkg).state;
    if (state !== "listed" && state !== "waiting") return { error: "It isn’t listed there." };
    const ask = takeOffAsk(line, pkg, env.strutPublicUrl(), publisher?.publicChannels.length ?? 0);
    if ("remove" in ask) await withdrawPublisherListing(index, me.actor);
    else await askPublisherListing(ask, me.actor);
  } catch (err) {
    return listingFailure(err);
  }
  revalidatePath("/publishing");
  return {};
}
