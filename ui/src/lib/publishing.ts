import { explainRefusal } from "@/lib/packages";
import type { ListingAsk, ListingAsked, ListingLine, PackageCatalog, PackagePush, PackageRepo } from "@/lib/strut/client";

/**
 * The Publishing page's reading of strut's listings (strut
 * `plans/index-listing.md`). An index lists the box once, under its
 * publisher name, in one row: its description, what the box made public,
 * and the packages it keeps in git that were put on the store (`repos`,
 * the whole list, replaced by each request). A package goes on the store
 * one at a time, for good (package-homes Decided 29, 32). The name is the
 * box's publisher name, from setup, which an admin may change while
 * nothing is listed under it; the rest nobody types: the repos are the
 * branches the box follows, the address the box's, the description its
 * organisation's name.
 */

/** A publisher's name as strut takes it (`PUBLISHER_NAME`). */
export const PUBLISHER_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/;

export const prefixOf = (pkg: string) => pkg.split("/")[0] ?? "";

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

/**
 * The packages in git the box is listed with on an index now: the row's,
 * once listed, else a request's that waits. A request the index refused
 * lists nothing, so a repository it couldn't read never goes again.
 */
export function listedRepos(line: ListingLine, name: string | undefined): Record<string, string> {
  if (line.listed) return line.row?.repos ?? {};
  const asked = askedAs(line, name);
  return asked?.status === "pending" ? (asked.repos ?? {}) : {};
}

/**
 * A repository opened here, on the store: listed, waiting for the index's
 * operator, or refused because the index couldn't read it (a private
 * repository); nothing while it isn't on the store.
 */
export function repoOnStore(lines: ReadonlyArray<ListingLine>, name: string | undefined, r: Pick<PackageRepo, "package" | "url">): "on" | "waiting" | "private" | undefined {
  if (lines.some((l) => l.listed && l.row?.repos?.[r.package])) return "on";
  const asks = lines.map((l) => askedAs(l, name));
  if (asks.some((a) => a?.status === "pending" && a.repos?.[r.package])) return "waiting";
  const where = r.url.replace(/^[a-z+]+:\/\//i, "").replace(/\/+$/, "").replace(/\.git$/, "").toLowerCase();
  const unread = (a: ListingAsked | undefined) =>
    (a?.status === "refused" || a?.status === "error") && /listing_repo_invalid/.test(a.reason ?? "") && (a.reason ?? "").toLowerCase().includes(where);
  return asks.some(unread) ? "private" : undefined;
}

/** A listing request: the whole row, every repository on the store (none: the row lists what the box made public); a row's own description and homepage kept, else the box's. */
export function listAsk(line: ListingLine, wanted: Record<string, string>, base: string, description: string): ListingAsk {
  const kept = line.listed ? line.row : undefined;
  const words = kept?.description ?? description;
  return { index: line.index, base, ...(words ? { description: words } : {}), ...(kept?.url ? { url: kept.url } : {}), ...(Object.keys(wanted).length ? { repos: wanted } : {}) };
}

// ── team packages ───────────────────────────────────────────────────────

/**
 * The box's own catalog as the Team packages section reads it (strut
 * `plans/private-registry.md` §2). Two channels, by these names, which the
 * page never shows: `main`, where a member's push lands once it is in, and
 * `stable`, what an admin released. A push that waits for review is a
 * release on no channel, and its line in strut's record of pushes says who
 * sent it.
 */
export const PUSHED = "main";
export const RELEASED = "stable";
/** The box's public channel: what the store lists of a package kept here. Strut moves it with each Release once it holds the package. */
export const STORE = "public";

/** A release in a row: its version, and who pushed it and when, from strut's record of pushes. */
export interface TeamRelease {
  version: string;
  digest: string;
  actor?: string;
  at?: string;
}

/** One package of the box's catalog. */
export interface TeamRow {
  package: string;
  /** What members' pushes have brought in. */
  latest?: TeamRelease;
  /** What an admin released. */
  released?: TeamRelease;
  /** Pushes waiting for an admin, newest first; `behind` when the latest moved since the one it was built on, so it can't be merged. */
  waiting: Array<TeamRelease & { behind: boolean }>;
  /** What Roll back offers: the releases before the released one, newest first, none withdrawn. */
  earlier: TeamRelease[];
  /** What the store lists: the release the box made public. */
  store?: TeamRelease;
}

/** One row per package in the box's catalog, by name: what each holds, and what waits. */
export function teamRows(catalog: PackageCatalog | null, pushes: ReadonlyArray<PackagePush>): TeamRow[] {
  if (!catalog) return [];
  const pushed = catalog.channels[PUSHED] ?? {};
  const released = catalog.channels[RELEASED] ?? {};
  return Object.keys(catalog.packages)
    .sort()
    .map((pkg) => {
      const releases = catalog.packages[pkg]!.releases;
      const mine = pushes.filter((p) => p.package === pkg);
      const at = (digest: string): TeamRelease => {
        const r = releases.find((x) => x.digest === digest);
        // The push that brought it in: one that went straight in, or was merged.
        const p = mine.find((x) => x.digest === digest && (x.state === "main" || x.state === "merged"));
        return { version: r?.version ?? p?.version ?? digest.slice(7, 14), digest, ...(p?.actor ? { actor: p.actor } : {}), ...(p?.at ? { at: p.at } : {}) };
      };
      const latest = pushed[pkg];
      const stable = released[pkg];
      const store = catalog.channels[STORE]?.[pkg];
      const from = stable ? releases.findIndex((r) => r.digest === stable) : -1;
      return {
        package: pkg,
        ...(latest ? { latest: at(latest) } : {}),
        ...(stable ? { released: at(stable) } : {}),
        waiting: mine
          .filter((p) => p.state === "waiting")
          .map((p) => ({ version: p.version, digest: p.digest, ...(p.actor ? { actor: p.actor } : {}), at: p.at, behind: p.base !== latest })),
        earlier: from < 0 ? [] : releases.slice(from + 1).filter((r) => !r.yanked).map((r) => at(r.digest)),
        ...(store ? { store: at(store) } : {}),
      };
    });
}
