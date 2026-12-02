"use server";

import { revalidatePath } from "next/cache";

import { env } from "@/lib/env";
import { explainRefusal, INDEX_ID_RE, PACKAGE_NAME_RE, parseRepositoryRef, repoRefusal } from "@/lib/packages";
import { boxName, boxRepos, listAsk, nameHeld, PUBLISHER_NAME_RE } from "@/lib/publishing";
import { requireAdmin } from "@/lib/session";
import {
  askPublisherListing,
  closePackageRepo,
  commitPackageRepo,
  getPackageRepo,
  getPublisher,
  listPackageRepos,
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
 * committed back, pulled and closed; the box's publisher name
 * (`/publisher`); and the box listed under it, with those packages, on an
 * index it follows (`/publisher/listings`, strut
 * `plans/index-listing.md`). A refusal comes back in plain words with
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

/**
 * The box's publisher name, set or changed: `PUT /publisher { name }` as
 * this admin. Not while an index lists the box under the name it has, or
 * holds its request: the row would stay there under the old name, with no
 * line here to take it off. Take off, or Withdraw, comes first.
 */
export async function nameBox(raw: string): Promise<{ error?: string }> {
  const me = await requireAdmin();
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!PUBLISHER_NAME_RE.test(name)) return { error: "Use lowercase letters, digits and hyphens, starting with a letter." };
  try {
    const [publisher, lines] = await Promise.all([getPublisher(), listPublisherListings()]);
    if (publisher?.name === name) return {};
    const held = nameHeld(lines, publisher?.name);
    if (held) return { error: held.state === "listed" ? `It’s listed on ${held.on}. Take it off first.` : `A request waits on ${held.on}. Withdraw it first.` };
    await setPublisherName(name, me.actor);
  } catch (err) {
    return listingFailure(err);
  }
  revalidatePath("/publishing");
  return {};
}

export type ListOutcome = { status: "listed" | "pending"; error?: never } | (Failed & { status?: never });

/**
 * List the box on an index, or Update its row: `POST /publisher/listings`
 * as this admin, with every package the box keeps in git under its name
 * (`repos`, the whole list). The address is the box's
 * (`STRUT_PUBLIC_URL`), each repo the branch the box follows, the name the
 * box's publisher name, and the description the row's own, else the
 * organisation's name. A box with no name yet takes the first segment most
 * of its packages share (`PUT /publisher`), which the page shows before
 * the admin lists. Listed at once, or waiting for the index's operator.
 */
export async function listBox(index: string): Promise<ListOutcome> {
  const me = await requireAdmin();
  if (typeof index !== "string" || !INDEX_ID_RE.test(index)) return { error: "That isn’t an index you follow." };
  try {
    const [repos, publisher, lines] = await Promise.all([listPackageRepos(), getPublisher(), listPublisherListings()]);
    const name = boxName(publisher?.name, repos);
    const wanted = boxRepos(name, repos);
    if (!name || !Object.keys(wanted).length) return { error: "Add a package first." };
    const line = lines.find((l) => l.index === index);
    if (!line) return { error: "You don’t follow that index any more." };
    if (!publisher?.name) await setPublisherName(name, me.actor);
    const r = await askPublisherListing(listAsk(line, wanted, env.strutPublicUrl(), env.orgName()), me.actor);
    revalidatePath("/publishing");
    return { status: r.status };
  } catch (err) {
    return listingFailure(err);
  }
}

/** Take off, or Withdraw a request that waits: `DELETE /publisher/listings/:index`. Boxes that installed a package keep it. */
export async function unlistBox(index: string): Promise<{ error?: string }> {
  const me = await requireAdmin();
  if (typeof index !== "string" || !INDEX_ID_RE.test(index)) return { error: "That isn’t an index you follow." };
  try {
    await withdrawPublisherListing(index, me.actor);
  } catch (err) {
    return listingFailure(err);
  }
  revalidatePath("/publishing");
  return {};
}
