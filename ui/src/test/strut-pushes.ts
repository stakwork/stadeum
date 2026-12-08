/**
 * The box's own catalog and the pushes to it, for the fake strut: after
 * strut `src/packages/pushes.ts` and `moveChannel` / `markRelease` in
 * `src/packages/publisher.ts`, so the fake refuses what the real routes do
 * (`specs/API.md`, "Pushes"). A test pushes as a person's desktop would,
 * through its link (`pushRelease`), or publishes as the box itself
 * (`publishRelease`); the page reads the catalog and the record, and
 * releases, merges and declines through the routes.
 */
import { createHash } from "node:crypto";

/** Where a push lands once it is in, and what an admin released. */
const PUSHED = "main";
const WAITING = "waiting for review";
const DECLINED = "declined";
const CHANNEL_NAME = /^[a-z0-9][a-z0-9._-]*$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

export type FakeFile = { path: string; status: "added" | "modified" | "deleted" };

/** A line of `pushes.json` (strut `PushRecord`). */
export interface FakePushRecord {
  package: string;
  version: string;
  digest: string;
  base?: string;
  actor?: string;
  at: string;
  state: "main" | "waiting" | "merged" | "declined";
  by?: string;
  decidedAt?: string;
}

export interface FakeTeam {
  /** The box's catalog; null before its first release (404). */
  catalog: {
    seq: number;
    packages: Record<string, { description?: string; releases: Array<{ version: string; digest: string; yanked?: string }> }>;
    channels: Record<string, Record<string, string>>;
  } | null;
  /** `pushes.json`, oldest first. */
  pushes: FakePushRecord[];
  /** What each release changed since the one before it, by its digest: what a review's diff shows. */
  changes: Map<string, FakeFile[]>;
  /** Set to answer as a strut from before pushes (stakwork/strut#1118): no `/packages/releases`. */
  unsupported?: boolean;
}

export const freshTeam = (): FakeTeam => ({ catalog: null, pushes: [], changes: new Map() });

/** A test release's digest, by its package and version. */
export const releaseDigest = (pkg: string, version: string) => `sha256:${createHash("sha256").update(`${pkg}@${version}`).digest("hex")}`;

/** A route's answer. */
export type FakeAnswer = { status: number; body: Record<string, unknown> };
const no = (status: number, error: string, extra: Record<string, unknown> = {}): FakeAnswer => ({ status, body: { error, ...extra } });

/** A release added to the catalog, newest first, as `publishRelease` does: on `channel`, or on none, yanked. */
function add(team: FakeTeam, pkg: string, version: string, opts: { channel?: string; yanked?: string; files?: FakeFile[] }) {
  const digest = releaseDigest(pkg, version);
  const catalog = (team.catalog ??= { seq: 0, packages: {}, channels: {} });
  const entry = (catalog.packages[pkg] ??= { releases: [] });
  // One release per digest: published again, it only moves the channel.
  if (!entry.releases.some((r) => r.digest === digest)) entry.releases.unshift({ version, digest, ...(opts.yanked ? { yanked: opts.yanked } : {}) });
  if (opts.channel) (catalog.channels[opts.channel] ??= {})[pkg] = digest;
  catalog.seq += 1;
  team.changes.set(digest, opts.files ?? [{ path: "workflows/run.yaml", status: "modified" }]);
  return digest;
}

/** The box publishes a release itself (an admin's own publish): onto `channel`, no line in the record. */
export function publishRelease(team: FakeTeam, pkg: string, version: string, channel = PUSHED): string {
  return add(team, pkg, version, { channel });
}

/**
 * A person's desktop pushes a release through its link (`POST
 * /packages/releases?base=`): onto `main` under `on`, held for review
 * under `review`. `base`: the release `main` held that it was built on.
 * Fast-forward only, as strut's: throws `release_behind` otherwise.
 */
export function pushRelease(
  team: FakeTeam,
  push: { package: string; version: string; base?: string; actor?: string; waiting: boolean; files?: FakeFile[]; at?: string },
): FakePushRecord {
  const current = team.catalog?.channels[PUSHED]?.[push.package];
  if (current !== push.base) throw new Error(`release_behind: ${PUSHED} holds ${push.package} at ${current ?? "nothing"}`);
  const digest = add(team, push.package, push.version, { ...(push.waiting ? { yanked: WAITING } : { channel: PUSHED }), ...(push.files ? { files: push.files } : {}) });
  const record: FakePushRecord = {
    package: push.package,
    version: push.version,
    digest,
    ...(push.base ? { base: push.base } : {}),
    ...(push.actor ? { actor: push.actor } : {}),
    at: push.at ?? new Date().toISOString(),
    state: push.waiting ? "waiting" : "main",
  };
  team.pushes.push(record);
  return record;
}

const catalogRef = (team: FakeTeam, key: string) => ({ key, seq: team.catalog!.seq, digest: `sha256:${createHash("sha256").update(String(team.catalog!.seq)).digest("hex")}` });

/** `GET /packages/catalog`, the fleet catalog as served (its seal a stand-in). */
export function catalogCard(team: FakeTeam, key: string): FakeAnswer {
  if (!team.catalog) return no(404, "catalog_none: this strut server has published nothing yet");
  const { seq, packages, channels } = team.catalog;
  return { status: 200, body: { v: 1, key, seq, packages, ...(Object.keys(channels).length ? { channels } : {}), sig: "0".repeat(128) } };
}

/** `PUT /packages/channels/:channel { package, digest }`: a channel moved to a release the catalog lists. A yanked one is no refusal: strut moves it. */
export function moveChannel(team: FakeTeam, key: string, channel: string, body: { package?: unknown; digest?: unknown }): FakeAnswer {
  if (typeof body?.package !== "string" || !(body.digest === null || (typeof body.digest === "string" && DIGEST.test(body.digest)))) {
    return no(400, "package is publisher/name, and digest is sha256:<64 hex> or null");
  }
  if (!CHANNEL_NAME.test(channel)) return no(400, `catalog_channel: ${JSON.stringify(channel)} is not a channel name ([a-z0-9][a-z0-9._-]*)`);
  const releases = team.catalog?.packages[body.package]?.releases;
  if (!releases) return no(404, `catalog_no_release: ${body.package} is not in this strut server's catalog`);
  const held = (team.catalog!.channels[channel] ??= {});
  if (body.digest === null) delete held[body.package];
  else if (!releases.some((r) => r.digest === body.digest)) return no(404, `catalog_no_release: ${body.package} has no release at ${body.digest} in this strut server's catalog`);
  else held[body.package] = body.digest as string;
  team.catalog!.seq += 1;
  return { status: 200, body: { channel, package: body.package, digest: body.digest, public: false, catalog: catalogRef(team, key) } };
}

/** `GET /packages/releases`: waiting ones first, then newest first. */
export function listPushes(team: FakeTeam): FakePushRecord[] {
  const newest = [...team.pushes].reverse();
  return [...newest.filter((r) => r.state === "waiting"), ...newest.filter((r) => r.state !== "waiting")];
}

const recordOf = (team: FakeTeam, digest: string): FakePushRecord | FakeAnswer => {
  if (!DIGEST.test(digest)) return no(400, "release_invalid: a release is named by its digest, sha256:<64 hex>");
  return team.pushes.find((r) => r.digest === digest) ?? no(404, `release_unknown: no push of ${digest} here`);
};

/** `GET /packages/releases/:digest/diff`: what the push changed since `base`, in a repo diff's shape. */
export function pushDiff(team: FakeTeam, digest: string): FakeAnswer {
  const rec = recordOf(team, digest);
  if ("status" in rec) return rec;
  const files = team.changes.get(digest) ?? [];
  const patch = files.map((f) => `diff --git a/${f.path} b/${f.path}\n--- ${f.status === "added" ? "/dev/null" : `a/${f.path}`}\n+++ ${f.status === "deleted" ? "/dev/null" : `b/${f.path}`}\n@@ -1 +1 @@\n-before\n+after\n`).join("");
  return {
    status: 200,
    body: { package: rec.package, version: rec.version, digest, ...(rec.base ? { base: rec.base } : {}), files, stat: files.length ? ` ${files.length} file${files.length === 1 ? "" : "s"} changed` : "", patch },
  };
}

/** `POST /packages/releases/:digest/merge` or `…/decline`: an admin's, behind the push's own fast-forward check for a merge. */
export function decidePush(team: FakeTeam, key: string, digest: string, decision: "merge" | "decline", actor: string | undefined): FakeAnswer {
  const rec = recordOf(team, digest);
  if ("status" in rec) return rec;
  if (rec.state !== "waiting") return no(409, `release_not_waiting: ${rec.package} at ${rec.digest} is ${rec.state}, not waiting for review`);
  const release = team.catalog!.packages[rec.package]!.releases.find((r) => r.digest === digest)!;
  if (decision === "merge") {
    const current = team.catalog!.channels[PUSHED]?.[rec.package];
    if (current !== rec.base) {
      return no(409, `release_behind: ${PUSHED} holds ${rec.package} at ${current ?? "nothing"}${rec.base ? `, not ${rec.base}` : ""}: pull it and push again`, { current: current ?? null });
    }
    delete release.yanked;
    (team.catalog!.channels[PUSHED] ??= {})[rec.package] = digest;
  } else release.yanked = DECLINED;
  team.catalog!.seq += 1;
  Object.assign(rec, { state: decision === "merge" ? "merged" : "declined", ...(actor ? { by: actor } : {}), decidedAt: new Date().toISOString() });
  return { status: 200, body: { ...rec, catalog: catalogRef(team, key) } };
}
