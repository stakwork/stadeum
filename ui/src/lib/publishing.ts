import { explainRefusal } from "@/lib/packages";
import type { ListingAsk, ListingLine, PackageRepo } from "@/lib/strut/client";

/**
 * The Publishing page's own reading of strut's listings (strut
 * `plans/index-listing.md`): an index lists the box under one name, the
 * publisher's, in one row that names the packages the box keeps in git
 * (`repos`). Each package edited here is listed by adding its repo to that
 * row, and taken off by asking for the row without it. The person types
 * none of it: the name is the package's first segment, the address the
 * box's, the repo the one it was opened from.
 */

/** A publisher's name as strut takes it (`PUBLISHER_NAME`). */
export const PUBLISHER_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/;

/** The name a package is listed under: its first segment. */
export const prefixOf = (pkg: string) => pkg.split("/")[0] ?? "";

/** Whether a package can be listed under the box's name: its own, or the first, which then becomes the box's. */
export const canList = (pkg: string, name: string | undefined) => PUBLISHER_NAME_RE.test(prefixOf(pkg)) && (!name || name === prefixOf(pkg));

/** The ref an index reads a package edited here from: the branch the box follows, in its folder. */
export function listingRef(r: Pick<PackageRepo, "url" | "branch" | "path" | "ref">): string {
  if (r.ref?.startsWith("git+")) return r.ref;
  return `git+${r.url.replace(/\/+$/, "")}@${r.branch}${r.path ? `#${r.path}` : ""}`;
}

/** Why a request waits for the index's operator, in words (strut `WAIT_WORDS`, `PendingListing.reason`). */
const WAIT_WORDS: Record<string, string> = {
  host: "The index’s operator approves new servers.",
  "second name": "This box has another name there already.",
  "same host": "This box’s address has another name there already.",
  move: "The name is moving to this box’s address.",
  takeover: "Another key holds the name.",
  "live row": "The name is in use there already.",
};

export const waitWords = (reason: string | undefined): string | undefined => (reason ? (WAIT_WORDS[reason] ?? reason) : undefined);

/** How one package stands on one index. */
export type ListingState =
  | { state: "listed" }
  | { state: "waiting"; words?: string }
  | { state: "held" }
  | { state: "refused"; words?: string }
  | { state: "failed"; words: string }
  /** The index's card is a file: only its operator lists anyone. */
  | { state: "by-hand" }
  | { state: "none" };

export function listingState(line: ListingLine, pkg: string): ListingState {
  if (line.listed && line.row?.repos?.[pkg] !== undefined) return { state: "listed" };
  if (line.heldBy) return { state: "held" };
  const asked = line.asked;
  const mine = asked?.repos?.[pkg] !== undefined;
  if (mine && asked?.status === "pending") return { state: "waiting", ...(asked.reason ? { words: waitWords(asked.reason) } : {}) };
  if (!line.requests) return { state: "by-hand" };
  if (mine && asked?.status === "refused") return { state: "refused", ...(asked.reason ? { words: asked.reason.replace(/^listing_refused:\s*/, "") } : {}) };
  if (mine && asked?.status === "error") return { state: "failed", words: explainRefusal(asked.reason, 500) };
  return { state: "none" };
}

/** The packages the row keeps in git, as the next request carries them: the row's, and those a waiting request adds. */
function reposKept(line: ListingLine): Record<string, string> {
  return { ...(line.listed ? line.row?.repos : undefined), ...(line.asked?.status === "pending" ? line.asked.repos : undefined) };
}

/** The row's own words, kept: a request replaces them. */
function wordsKept(line: ListingLine): Pick<ListingAsk, "description" | "url"> {
  const from = line.listed ? line.row : line.asked?.status === "pending" ? line.asked : undefined;
  return { ...(from?.description ? { description: from.description } : {}), ...(from?.url ? { url: from.url } : {}) };
}

/** List on: the row as it stands, with this package's repo added. */
export function listAsk(line: ListingLine, pkg: string, ref: string, base: string): ListingAsk {
  return { index: line.index, base, ...wordsKept(line), repos: { ...reposKept(line), [pkg]: ref } };
}

/**
 * Take off or Withdraw: the row asked for again without this package, or,
 * when nothing else would keep it there, the row (or the request) taken off
 * the index. A listed row that shows public packages or the box's public
 * view keeps them.
 */
export function takeOffAsk(line: ListingLine, pkg: string, base: string, publicChannels: number): ListingAsk | { remove: true } {
  const rest = Object.fromEntries(Object.entries(reposKept(line)).filter(([name]) => name !== pkg));
  const ask = { index: line.index, base, ...wordsKept(line) };
  if (Object.keys(rest).length) return { ...ask, repos: rest };
  if (!line.listed) return { remove: true };
  if (publicChannels > 0) return { ...ask, repos: {} };
  if (line.live) return { ...ask, repos: {}, live: true };
  return { remove: true };
}
