/**
 * Strut's listings, for the fake strut (strut `plans/index-listing.md`):
 * the rules for a base and a row's `repos`, copied from strut
 * `src/packages/listing.ts` (`baseProblem`, `reposProblem`, `hostMatches`),
 * and an index's decision on a request, after `src/packages/index-requests.ts`:
 * listed at once, waiting for its operator with the reason, or refused.
 * The fake has no seal: a request is the publisher's public key and what it
 * asks for.
 */

/** A publisher's name (`PUBLISHER_NAME`, strut `src/packages/publisher.ts`). */
export const PUBLISHER_NAME = /^[a-z][a-z0-9-]{0,63}$/;

const SEGMENT = /^[A-Za-z0-9._~-]+$/;

/** A host a stranger may make the index read: a name with a dot, never an address or a name inside a network. */
function isPublicName(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host.includes(".") && !/^[\d.]+$/.test(host) && !host.startsWith("[") && !/\.(local|localhost|internal|lan|home\.arpa)$/.test(host);
}

/** A base as a request names it, checked (`baseProblem`): the publisher's side allows http, an index does not. */
export function baseProblem(base: unknown, opts: { allowHttp?: boolean } = {}): string | undefined {
  if (typeof base !== "string" || base.length > 500) return "base is the server's address: an https origin and at most one path segment (https://<swarm>:3355/lab)";
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return `base ${JSON.stringify(base)} is not a URL`;
  }
  if (u.protocol !== "https:" && !(opts.allowHttp && u.protocol === "http:")) return `base ${JSON.stringify(base)} is not https`;
  if (u.username || u.password) return "base carries no credentials";
  if (!opts.allowHttp && !isPublicName(u.hostname)) {
    return `base ${JSON.stringify(base)} is not a public name: an index reads only a server it can reach by its name over https`;
  }
  if (u.search || u.hash || base.includes("?") || base.includes("#")) return "base has no query and no fragment: the index builds the catalog's URL itself";
  const segments = u.pathname.split("/").filter(Boolean);
  if (segments.length > 1 || !segments.every((s) => SEGMENT.test(s))) return "base is the server's root or its mount: at most one path segment (/lab)";
  return undefined;
}

export const normalizeBase = (base: string) => {
  const u = new URL(base);
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
};

const hostOf = (url: string) => new URL(url).host.toLowerCase();

/** An auto host pattern: `*`, an exact host, or `*.domain` (one label in front). */
export function hostMatches(pattern: string, host: string): boolean {
  const p = pattern.toLowerCase();
  const h = host.toLowerCase();
  if (p === "*") return true;
  if (!p.startsWith("*.")) return p === h;
  const rest = p.slice(1);
  if (!h.endsWith(rest)) return false;
  const label = h.slice(0, -rest.length);
  return label.length > 0 && !label.includes(".") && !label.includes(":");
}

/** A row's `repos`, checked (`reposProblem`): names under the prefix, each a `git+` branch ref; an index takes only https repositories at public names. */
export function reposProblem(prefix: string, repos: unknown, opts: { local?: boolean } = {}): string | undefined {
  if (!repos || typeof repos !== "object" || Array.isArray(repos)) return "repos is an object: package name → git+https://host/org/repo[@branch][#folder]";
  for (const [name, ref] of Object.entries(repos as Record<string, unknown>)) {
    if (!/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(name) || !name.startsWith(`${prefix}/`)) return `repos: ${JSON.stringify(name)} is not a package name under ${prefix}/`;
    if (typeof ref !== "string" || !/^git\+https?:\/\/[^@#?\s]+(@[^#\s]+)?(#\S+)?$/.test(ref)) return `repos: ${name}: a git+ ref of at most 500 characters`;
    if (opts.local) continue;
    const url = new URL(ref.slice(4).replace(/[@#].*$/, ""));
    if (url.protocol !== "https:" || !isPublicName(url.hostname)) return `repos: ${name}: ${ref} is not an https repository at a public name — the index reads it as anyone would`;
  }
  return undefined;
}

/** A row on an index's card (`IndexRow`). */
export interface FakeIndexRow {
  key: string;
  urls: string[];
  description?: string;
  url?: string;
  repos?: Record<string, string>;
}

/** A request that waits for the index's operator (`PendingListing`). */
export interface FakePendingListing {
  id: string;
  prefix: string;
  key: string;
  base: string;
  reason: "host" | "second name" | "same host" | "move" | "takeover" | "live row";
  description?: string;
  url?: string;
  repos?: Record<string, string>;
}

/** An index strut's side of listings: its card's rows, what waits, what its operator refused, and the hosts it lists with no person. */
export interface FakeIndexDesk {
  rows: Record<string, FakeIndexRow>;
  pending: FakePendingListing[];
  /** `<prefix> <key>` → the operator's reason. */
  refused: Record<string, string>;
  autoHosts: string[];
}

/** What a publisher asks (the fake's request: no seal, no seq). */
export interface FakeListingRequest {
  prefix: string;
  key: string;
  base?: string;
  description?: string;
  url?: string;
  repos?: Record<string, string>;
  remove?: true;
}

export type FakeIndexAnswer = { status: number; body: Record<string, unknown> };

/**
 * The index's answer to a request (`index-requests.ts`, `submit`): a
 * removal; else the base and the repos checked (`readRepo` reads one as
 * anyone would: its problem, or none), the name used (`used`: the
 * publisher's public catalog lists a package under it, or the row names
 * one in git), then the decision against the card as it is.
 */
export function decideListing(desk: FakeIndexDesk, r: FakeListingRequest, opts: { used: boolean; readRepo: (name: string, ref: string) => string | undefined }): FakeIndexAnswer {
  const no = (status: number, error: string): FakeIndexAnswer => ({ status, body: { error } });
  const held = desk.rows[r.prefix];
  const own = !!r.remove || (held?.key === r.key && hostOf(held.urls[0]!) === hostOf(r.base!));
  const refusal = own ? undefined : desk.refused[`${r.prefix} ${r.key}`];
  if (refusal) return no(403, `listing_refused: ${refusal} (refused today; this key may ask again after 30 days)`);
  const dropPending = () => (desk.pending = desk.pending.filter((p) => !(p.prefix === r.prefix && p.key === r.key)));

  if (r.remove) {
    if (held?.key === r.key) {
      delete desk.rows[r.prefix];
      dropPending();
      return { status: 200, body: { status: "removed", prefix: r.prefix } };
    }
    if (desk.pending.some((p) => p.prefix === r.prefix && p.key === r.key)) {
      dropPending();
      return { status: 200, body: { status: "removed", prefix: r.prefix } };
    }
    return no(404, `listing_not_listed: ${r.prefix} is not listed under this key here`);
  }

  const badBase = baseProblem(r.base);
  if (badBase) return no(400, `listing_invalid: ${badBase}`);
  if (r.repos) {
    const bad = reposProblem(r.prefix, r.repos);
    if (bad) return no(400, `listing_invalid: ${bad}`);
    for (const [name, ref] of Object.entries(r.repos)) {
      const problem = opts.readRepo(name, ref);
      if (problem) return no(422, `listing_repo_invalid: ${problem}`);
    }
  }
  const repos = r.repos ?? (held?.key === r.key ? held.repos : undefined);
  const catalog = `${normalizeBase(r.base!)}/packages/catalog?public=1`;
  if (!opts.used && !(repos && Object.keys(repos).length)) {
    return no(422, `listing_no_catalog: ${catalog}: it lists no package under ${r.prefix}/ — publish one and make it public first, name the packages it keeps in git (repos), or ask for this server's public view (live: true)`);
  }

  const row = (): FakeIndexRow => ({
    key: r.key,
    urls: [catalog],
    ...(r.description !== undefined ? { description: r.description } : {}),
    ...(r.url !== undefined ? { url: r.url } : {}),
    ...(repos && Object.keys(repos).length ? { repos } : {}),
  });
  const apply = (): FakeIndexAnswer => {
    desk.rows[r.prefix] = row();
    dropPending();
    return { status: 200, body: { status: "listed", row: desk.rows[r.prefix] } };
  };
  const wait = (reason: FakePendingListing["reason"], extra: Record<string, unknown> = {}): FakeIndexAnswer => {
    const id = `req_${r.prefix}_${r.key.slice(0, 6)}`;
    dropPending();
    desk.pending.push({ id, prefix: r.prefix, key: r.key, base: normalizeBase(r.base!), reason, ...(r.description !== undefined ? { description: r.description } : {}), ...(r.url !== undefined ? { url: r.url } : {}), ...(r.repos ? { repos: r.repos } : {}) });
    return { status: 202, body: { status: "pending", id, reason, ...extra } };
  };

  const host = hostOf(r.base!);
  if (held) {
    if (held.key !== r.key) return wait("takeover", { heldBy: held.key });
    if (hostOf(held.urls[0]!) !== host) return wait("move");
    return apply();
  }
  const rows = Object.values(desk.rows);
  if (rows.some((x) => x.key === r.key)) return wait("second name");
  if (rows.some((x) => x.urls.some((u) => hostOf(u) === host))) return wait("same host");
  if (!desk.autoHosts.some((p) => hostMatches(p, host))) return wait("host");
  return apply();
}

/** The index's operator approves what waits under a name: its row, as asked. */
export function approveListing(desk: FakeIndexDesk, prefix: string) {
  const p = desk.pending.find((x) => x.prefix === prefix);
  if (!p) throw new Error(`nothing waits under ${prefix}`);
  desk.rows[prefix] = {
    key: p.key,
    urls: [`${p.base}/packages/catalog?public=1`],
    ...(p.description !== undefined ? { description: p.description } : {}),
    ...(p.url !== undefined ? { url: p.url } : {}),
    ...(p.repos && Object.keys(p.repos).length ? { repos: p.repos } : {}),
  };
  desk.pending = desk.pending.filter((x) => x !== p);
}

/** The index's operator refuses what waits under a name. */
export function refuseListing(desk: FakeIndexDesk, prefix: string, reason: string) {
  const p = desk.pending.find((x) => x.prefix === prefix);
  if (!p) throw new Error(`nothing waits under ${prefix}`);
  desk.refused[`${prefix} ${p.key}`] = reason;
  desk.pending = desk.pending.filter((x) => x !== p);
}
