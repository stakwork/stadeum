import { explainRefusal } from "@/lib/packages";
import type { ListingAsk, ListingLine, PackageRepo } from "@/lib/strut/client";

/**
 * The Publishing page's reading of strut's listings (strut
 * `plans/index-listing.md`). An index lists the box once, under its
 * publisher name, in one row: its description, and every package the box
 * keeps in git under that name (`repos`, the whole list, replaced by each
 * request). So the box is listed as a whole, never a package alone. The
 * name is the box's publisher name, which an admin sets on the page, or
 * which the first listing sets to its packages' first segment; the rest
 * nobody types: the repos are the branches the box follows, the address
 * the box's, the description its organisation's name.
 */

/** A publisher's name as strut takes it (`PUBLISHER_NAME`). */
export const PUBLISHER_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/;

const prefixOf = (pkg: string) => pkg.split("/")[0] ?? "";

/** The ref an index reads a package edited here from: the branch the box follows, in its folder. */
export function listingRef(r: Pick<PackageRepo, "url" | "branch" | "path" | "ref">): string {
  if (r.ref?.startsWith("git+")) return r.ref;
  return `git+${r.url.replace(/\/+$/, "")}@${r.branch}${r.path ? `#${r.path}` : ""}`;
}

/** The name the box is listed under: its publisher name, else the first segment most of its packages share. */
export function boxName(name: string | undefined, repos: ReadonlyArray<Pick<PackageRepo, "package">>): string | undefined {
  if (name) return name;
  const counts = new Map<string, number>();
  for (const r of repos) {
    const p = prefixOf(r.package);
    if (PUBLISHER_NAME_RE.test(p)) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** Every package the box keeps in git under its name, by the ref an index reads it from. */
export function boxRepos(name: string | undefined, repos: ReadonlyArray<Pick<PackageRepo, "package" | "url" | "branch" | "path" | "ref">>): Record<string, string> {
  return Object.fromEntries(repos.filter((r) => name && prefixOf(r.package) === name).map((r) => [r.package, listingRef(r)]));
}

/** How the box stands on one index, and whether the row (or the request) lacks what the box has now. */
export type ListingState = { state: "listed" | "waiting"; stale: boolean } | { state: "held" | "none" } | { state: "refused" | "failed"; words: string };

const same = (a: Record<string, string> | undefined, b: Record<string, string>) => {
  const x = Object.entries(a ?? {}).sort().join("\n");
  return x === Object.entries(b).sort().join("\n");
};

/** The last answer under `name`: one given under a name the box had before says nothing of this one. */
const askedAs = (line: ListingLine, name: string | undefined) => (line.asked?.prefix && name && line.asked.prefix !== name ? undefined : line.asked);

export function listingState(line: ListingLine, wanted: Record<string, string>, name?: string): ListingState {
  if (line.listed) return { state: "listed", stale: !same(line.row?.repos, wanted) };
  if (line.heldBy) return { state: "held" };
  const asked = askedAs(line, name);
  if (asked?.status === "pending") return { state: "waiting", stale: !same(asked.repos, wanted) };
  if (asked?.status === "refused") return { state: "refused", words: (asked.reason ?? "").replace(/^listing_refused:\s*/, "") };
  if (asked?.status === "error") return { state: "failed", words: explainRefusal(asked.reason, 500) };
  return { state: "none" };
}

/**
 * The index that keeps the box's name as it is: one that lists the box
 * under it, or holds its request. Changed then, the row would stay on the
 * index under the old name, with no line here to take it off.
 */
export function nameHeld(lines: ReadonlyArray<ListingLine>, name: string | undefined): { on: string; state: "listed" | "waiting" } | undefined {
  for (const l of lines) {
    const state = l.listed ? "listed" : askedAs(l, name)?.status === "pending" ? "waiting" : undefined;
    if (state) return { on: l.label ?? l.index, state };
  }
  return undefined;
}

/** List (or Update): the whole row, every package under the name; a row's own description and homepage kept, else the box's. */
export function listAsk(line: ListingLine, wanted: Record<string, string>, base: string, description: string): ListingAsk {
  const kept = line.listed ? line.row : undefined;
  const words = kept?.description ?? description;
  return { index: line.index, base, ...(words ? { description: words } : {}), ...(kept?.url ? { url: kept.url } : {}), repos: wanted };
}
