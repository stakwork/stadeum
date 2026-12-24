import { PALETTE_FIELDS } from "@/lib/brand";
import { env } from "@/lib/env";
import { requireStrutKey } from "@/lib/mothership/admin-credentials";
import { isAdmin } from "@/lib/roles";

/**
 * The strut client: stadeum-ui reaches strut through its HTTP API (strut
 * `specs/API.md`) from here and nowhere else. Every call carries strut's
 * admin key, `Authorization: Bearer <STRUT_API_KEY>`, which never leaves
 * the server: a browser gets a per-person sign-in ticket instead.
 */

export const STRUT_HTTP_TIMEOUT_MS = 10_000;

export class StrutHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Strut's own `{ error }`, as it wrote it: what a person may read. */
    public readonly detail?: string,
  ) {
    super(message);
    this.name = "StrutHttpError";
  }
}

/** Strut never answered: the request timed out, was refused, or failed on the way. `reason` says which, in words a person can read. */
export class StrutUnreachableError extends Error {
  constructor(
    method: string,
    path: string,
    public readonly reason: string,
    cause?: unknown,
  ) {
    super(`${method} ${path} failed: ${reason}`, { cause });
    this.name = "StrutUnreachableError";
  }
}

/** A fetch failure's cause, plainly: a timeout, a refused connection, or the system's own code or message. */
function reasonOf(err: unknown, timeoutMs: number): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return `timed out after ${timeoutMs / 1000}s`;
  const code = e?.cause?.code;
  if (code === "ECONNREFUSED") return "connection refused";
  return code ?? e?.cause?.message ?? e?.message ?? String(err);
}

/** Strut answered 404 for `/llm/delegations`: it runs without `STRUT_MOTHERSHIP=1`. */
export class DelegationsUnsupportedError extends Error {
  constructor(base: string) {
    super(`${base} has no /llm/delegations route (STRUT_MOTHERSHIP is off)`);
    this.name = "DelegationsUnsupportedError";
  }
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

/** `actor`: who a write is for (`x-strut-actor`, beside the key): strut stamps it, e.g. as a release's `by`. */
async function strutFetch(method: Method, path: string, body?: unknown, timeoutMs = STRUT_HTTP_TIMEOUT_MS, actor?: string): Promise<Response> {
  const token = requireStrutKey();
  return fetch(`${env.strutUrl()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(actor ? { "x-strut-actor": actor } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((err: unknown) => {
    throw new StrutUnreachableError(method, path, reasonOf(err, timeoutMs), err);
  });
}

async function fail(method: Method, path: string, res: Response): Promise<never> {
  // The whole body is read for strut's `{ error }`: a listing's refusal carries its `record` beside it, past the cut the message takes.
  const text = (await res.text().catch(() => "")).slice(0, 64 * 1024);
  let detail: string | undefined;
  try {
    const { error } = JSON.parse(text) as { error?: unknown };
    if (typeof error === "string" && error) detail = error;
  } catch {
    // Not JSON: no message of strut's to show.
  }
  throw new StrutHttpError(res.status, `${method} ${path} returned ${res.status}: ${text.slice(0, 300)}`, detail);
}

// ── health ──────────────────────────────────────────────────────────────

export interface StrutHealth {
  ok: boolean;
  /** Present only when the key was accepted: the keyless answer is `{ ok }`. */
  stepCount?: number;
  workspace?: { backend: string; path?: string };
  drain?: { since: string; reason?: string; until?: string; idle: boolean };
}

/** `GET /health` with the key, for the status page. */
export async function health(timeoutMs?: number): Promise<StrutHealth> {
  const res = await strutFetch("GET", "/health", undefined, timeoutMs);
  if (!res.ok) await fail("GET", "/health", res);
  return (await res.json()) as StrutHealth;
}

// ── delegations (strut src/mothership.ts) ───────────────────────────────

export interface DelegationSummary {
  actor: string;
  /** RFC 3339; the earliest expiry in the chain. */
  exp: string;
  delegationId: string;
  /** The token's version: 3 is a Baklava one. A strut from before macaroon v2 reports none: read that as 1. */
  v?: number;
  /** Two `DelegationLayer`s, for a v2 or v3 one. Strut's word, not checked here. An older strut reports none. */
  layers?: unknown;
}

/** What one layer of a delegation (a macaroon v2's block) says of itself. */
export interface DelegationLayer {
  runId: string;
  /** 32 hex. */
  nonce: string;
  /** Both ISO 8601. */
  iat: string;
  exp: string;
}

const isSummary = (d: unknown): d is DelegationSummary =>
  !!d &&
  typeof d === "object" &&
  typeof (d as DelegationSummary).actor === "string" &&
  typeof (d as DelegationSummary).exp === "string" &&
  typeof (d as DelegationSummary).delegationId === "string";

export async function listDelegations(): Promise<DelegationSummary[]> {
  const res = await strutFetch("GET", "/llm/delegations");
  if (res.status === 404) throw new DelegationsUnsupportedError(env.strutUrl());
  if (!res.ok) await fail("GET", "/llm/delegations", res);
  const data = (await res.json()) as unknown;
  if (!Array.isArray(data)) throw new Error("GET /llm/delegations did not return a list");
  return data.filter(isSummary);
}

/** `GET /llm/mothership`: the delegation formats strut takes. One from before Baklava names none, and takes v1 and v2. */
export async function delegationFormats(): Promise<string[]> {
  const res = await strutFetch("GET", "/llm/mothership");
  if (!res.ok) await fail("GET", "/llm/mothership", res);
  const { delegations } = (await res.json()) as { delegations?: unknown };
  return Array.isArray(delegations) ? delegations : ["v1", "v2"];
}

/** `PUT /llm/delegations/:actor`: `macaroon` is the token, of either format. Strut 400s one of the wrong shape. */
export async function putDelegation(
  actor: string,
  body: { macaroon: string; apiKey: string; baseUrl: string },
): Promise<DelegationSummary> {
  const path = `/llm/delegations/${encodeURIComponent(actor)}`;
  const res = await strutFetch("PUT", path, body);
  if (!res.ok) await fail("PUT", path, res);
  const data = (await res.json().catch(() => ({}))) as Partial<DelegationSummary>;
  if (typeof data.exp !== "string" || typeof data.delegationId !== "string") {
    throw new Error(`PUT ${path} returned no exp / delegationId`);
  }
  return { actor: data.actor ?? actor, exp: data.exp, delegationId: data.delegationId };
}

/** `false` when strut held none. */
export async function deleteDelegation(actor: string): Promise<boolean> {
  const path = `/llm/delegations/${encodeURIComponent(actor)}`;
  const res = await strutFetch("DELETE", path);
  if (res.status === 404) return false;
  if (!res.ok) await fail("DELETE", path, res);
  return true;
}

// ── a person's secrets ──────────────────────────────────────────────────

/** Strut's rule for a secret name (`isValidSecretName`). */
const SECRET_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type ActorSecretStatus = "skipped" | "pushed" | "unsupported" | "failed";

/** Beside a secret that expires: its lifetime in seconds, its refresh token, and the seam's provider that refreshes it. */
export interface SecretRefresh {
  expires_in: number;
  refresh_token: string;
  provider: string;
}

/**
 * `PUT /actors/:actor/secrets/:NAME { value }` — e.g. a person's
 * `GITHUB_TOKEN` for steps that clone code. A secret that expires carries
 * `{ expires_in, refresh_token, provider }` too, and strut refreshes it
 * through the seam (lib/connect.ts). Never throws; never logs a value.
 */
export async function pushActorSecret(
  actor: string,
  name: string,
  value: string | null | undefined,
  refresh?: SecretRefresh,
): Promise<ActorSecretStatus> {
  if (!value) return "skipped";
  if (!SECRET_NAME_RE.test(name)) return "failed";
  try {
    const res = await strutFetch("PUT", `/actors/${encodeURIComponent(actor)}/secrets/${name}`, { value, ...refresh });
    if (res.status === 404) return "unsupported";
    if (!res.ok) {
      console.warn(`[strut] actor secret ${name} push for ${actor} returned ${res.status}`);
      return "failed";
    }
    return "pushed";
  } catch (err) {
    console.warn(`[strut] actor secret ${name} push for ${actor} threw: ${err instanceof Error ? err.message : String(err)}`);
    return "failed";
  }
}

// ── models (strut src/llm.ts) ───────────────────────────────────────────

/** One model of `GET /llm/models`: aieo's catalog, as strut lists it. */
export interface StrutModel {
  /** aieo's provider: `anthropic`, `google`, `openrouter`, … */
  provider: string;
  /** The friendly name (`sonnet`), when the model has one. */
  alias?: string;
  modelId: string;
  /** Canonical `provider/id`: what a workflow's `model` takes. */
  name: string;
  /** The provider's default model. */
  default: boolean;
  /** USD per million tokens, only where the model has its own rate (Maple, Numes): strut#542. Absent is unknown, not free. */
  pricing?: { inputTokenPrice: number; outputTokenPrice: number; cacheReadPrice?: number; cacheWritePrice?: number };
}

export interface StrutModelCatalog {
  /** The deployment's default chat model, canonical. */
  default: string;
  models: StrutModel[];
}

const isModel = (m: unknown): m is StrutModel =>
  !!m &&
  typeof m === "object" &&
  typeof (m as StrutModel).provider === "string" &&
  typeof (m as StrutModel).modelId === "string" &&
  typeof (m as StrutModel).name === "string";

/** `GET /llm/models`: the models strut knows. Stadeum keeps no list of its own. */
export async function getModelCatalog(): Promise<StrutModelCatalog> {
  const res = await strutFetch("GET", "/llm/models");
  if (!res.ok) await fail("GET", "/llm/models", res);
  const data = (await res.json()) as { default?: unknown; models?: unknown };
  return {
    default: typeof data.default === "string" ? data.default : "",
    models: Array.isArray(data.models) ? data.models.filter(isModel).map((m) => ({ ...m, default: !!m.default })) : [],
  };
}

/**
 * `PUT /secrets/:name { value }`: one of strut's deployment secrets. Either
 * a setting, such as `STRUT_DEFAULT_MODEL`, which strut reads from its
 * secret store before its env, or a key a package's steps read (the
 * Packages page). Throws on failure; never logs the value.
 */
export async function putDeploymentSetting(name: string, value: string): Promise<void> {
  if (!SECRET_NAME_RE.test(name)) throw new Error(`invalid setting name ${name}`);
  const path = `/secrets/${name}`;
  const res = await strutFetch("PUT", path, { value });
  if (!res.ok) await fail("PUT", path, res);
}

/**
 * `GET /secrets`: the names in strut's deployment secret store, never a
 * value. A name strut's own environment sets is not among them.
 */
export async function listDeploymentSecretNames(): Promise<string[]> {
  const res = await strutFetch("GET", "/secrets");
  if (!res.ok) await fail("GET", "/secrets", res);
  const { secrets } = (await res.json()) as { secrets?: unknown };
  if (!Array.isArray(secrets)) throw new Error("GET /secrets returned no secrets list");
  return secrets.map((s) => (s && typeof s === "object" ? (s as { name?: unknown }).name : undefined)).filter((n): n is string => typeof n === "string");
}

// ── packages (strut specs/API.md §16) ───────────────────────────────────

/**
 * An uninstall waits on strut's one-write-at-a-time queue: minutes, not
 * seconds. An install answers at once (`wait: false`) unless strut is older
 * than that, and then only when it is done, after building each app.
 */
export const PACKAGE_WRITE_TIMEOUT_MS = 300_000;
/**
 * `GET /packages` folds every package's status (what it is missing, what is
 * edited), slow work on a loaded box: it gets a minute, not the default ten seconds.
 */
export const PACKAGE_LIST_TIMEOUT_MS = 60_000;
/** Strut gives each index 15 s to answer a search or a card read. */
const PACKAGE_READ_TIMEOUT_MS = 30_000;

/** What running a package (or one of its apps) reaches: model calls, a step that writes to the world, code of its own. */
export interface PackageCan {
  spends: boolean;
  acts: boolean;
  code: boolean;
}

/** One item of an installed package, by its full name. `modified`: edited here since the install. */
export interface InstalledPackageItem {
  kind: "workflow" | "step" | "app" | "concept";
  name: string;
  helper?: boolean;
  installed?: string;
  active?: string;
  modified?: boolean;
}

/**
 * One of a package's `requires.images` (strut `src/packages/format.ts`,
 * `plans/package-images.md` §1): a container it needs beside strut, which
 * strut never starts. The fields are an added image's (`lib/ops/added.ts`);
 * `settings` are names, never values. `mcp`: strut registers the image's MCP
 * server itself once it answers, under `as` (its `name` when absent).
 */
export interface DeclaredImage {
  /** Its host name on strut's network: the added image's name. */
  name: string;
  /** Pinned by its digest. */
  image: string;
  chromium?: boolean;
  keep?: string;
  /** Suggestions: the admin changes them. */
  cpus?: number;
  memoryGb?: number;
  settings?: string[];
  /** `token`: the one of `settings` strut gets too. */
  mcp?: { port: number; path: string; token: string; as?: string };
}

/** One entry of `GET /packages` (strut `src/packages/installed.ts`). */
export interface InstalledPackage {
  package: string;
  version?: string;
  digest?: string;
  /** Where it came from: `pk:…`, `git+…`, or `subscription:<id>` when something the box follows installed it. */
  source?: { ref: string; url?: string };
  /** A `git+` source's commit. */
  commit?: string;
  /** The secret names its steps read, the only ones they may: its `requires.secrets` and `requires.optional` together. */
  secrets: string[];
  /** Its `requires.optional`: those of `secrets` read only when set, which nothing asks for. Absent when none, and from a strut that doesn't say. */
  optional?: string[];
  /** Its `strut.yaml`'s `provides.secrets`: those its own steps manage, a person's own value among them. */
  provides?: { secrets: string[] };
  /**
   * The secrets it requires that strut has no value for, read as strut's own
   * gate reads them: its store, then its environment (where a box's
   * `PODS_URL` and `PODS_TOKEN` are). Absent from a strut that doesn't say,
   * and for a package that reads no secret.
   */
  missing?: { secrets: string[]; /** Of `images`, the names that don't answer on strut's network. */ images?: string[] };
  /** Its `requires.images`: absent when it declares none, and from a strut from before stakwork/strut#1153. */
  images?: DeclaredImage[];
  /** `distro`: the box's distro wrote it, and only the distro updates or removes it. `repo`: a repository opened here wrote it (`listPackageRepos`). */
  door?: "install" | "distro" | "repo";
  items: InstalledPackageItem[];
  /** Where it is kept, and where a change to it goes (strut `PackageHome`). Absent from a strut from before package homes. */
  home?: PackageHome;
  /** A team's (followed from a linked Stadeum's latest): that Stadeum, and the subscription. */
  team?: { peer: string; subscription: string };
  /** What is edited, made or set aside here, for a team's package or one kept here. Never in the light list. */
  changes?: PackageChange[];
}

/**
 * Where a package is kept (strut `src/packages/installed.ts`): this box's
 * own catalog, a repository (`host/owner/name`), a linked Stadeum (its
 * peer id), or its publisher (the store, or a catalog at `url`).
 */
export type PackageHome = { here: true } | { repository: string } | { peer: string } | { publisher: string; url?: string };

/**
 * One item changed here (strut `PackageChange`): edited, made under the
 * package's name, or an edit a release set aside. `locked`: an edit that
 * stays through a release; `replaces`: a locked one the team changed since,
 * which a Commit… sends over the team's change only when named.
 */
export interface PackageChange {
  kind: string;
  name: string;
  change: "edited" | "new" | "set-aside";
  locked?: true;
  replaces?: true;
}

function readChanges(v: unknown): PackageChange[] {
  return records(v)
    .filter((c) => typeof c.name === "string" && (c.change === "edited" || c.change === "new" || c.change === "set-aside"))
    .map((c) => ({
      kind: String(c.kind ?? ""),
      name: c.name as string,
      change: c.change as PackageChange["change"],
      ...(c.locked === true ? { locked: true as const } : {}),
      ...(c.replaces === true ? { replaces: true as const } : {}),
    }));
}

function readHome(v: unknown): PackageHome | undefined {
  if (!v || typeof v !== "object") return undefined;
  const h = v as Record<string, unknown>;
  if (h.here === true) return { here: true };
  if (str(h.repository)) return { repository: h.repository as string };
  if (str(h.peer)) return { peer: h.peer as string };
  if (str(h.publisher)) return { publisher: h.publisher as string, ...(str(h.url) ? { url: h.url as string } : {}) };
  return undefined;
}

/** One hit of `GET /packages/search`: a package's newest release on an index this strut follows. */
export interface PackageHit {
  package: string;
  publisher: string;
  version: string;
  digest: string;
  /** The followed index it came from: its id. */
  index: string;
  description?: string;
  license?: string;
  /** What the index read off the release's archive; absent until it has. */
  detail?: {
    apps: Array<{ name: string; title: string; description?: string }>;
    workflows: number;
    steps: number;
    concepts: number;
    secrets: string[];
    can: PackageCan;
  };
  /** The catalog's `requires.secrets`, for a hit with no `detail` yet. */
  secrets: string[];
  /** A package its publisher keeps in git: the `git+` ref a box installs it from. */
  source?: string;
}

/** An index this strut follows (`GET /packages/indexes`), and its last read. */
export interface PackageIndex {
  id: string;
  key: string;
  urls: string[];
  label?: string;
  read?: { at: string; publishers: number };
  error?: string;
}

export interface InstallResult {
  package: string;
  /** Each package written, requirements first: its version, and `installed`, `present` or `updated`. */
  packages: Array<{ package: string; version?: string; status: string; items: number }>;
  /** Secrets the box cannot resolve yet: reported, never refused. */
  missingSecrets: string[];
  /** Images it declares that don't answer on strut's network yet. */
  missingImages: string[];
  warnings: string[];
}

export interface UninstallResult {
  removed: Array<{ kind: string; name: string }>;
  /** Kept as the people here left them: a fork, an edited page. */
  kept: Array<{ kind: string; name: string; reason: string }>;
}

const records = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const readCan = (v: unknown): PackageCan => {
  const c = (v ?? {}) as Record<string, unknown>;
  return { spends: c.spends === true, acts: c.acts === true, code: c.code === true };
};
const ITEM_KINDS = ["workflow", "step", "app", "concept"] as const;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** `requires.images` as `GET /packages` lists them: each needs a name and an image; what else it has is kept when it has the right type. */
function readImages(v: unknown): DeclaredImage[] {
  return (Array.isArray(v) ? v : [])
    .filter((i): i is Record<string, unknown> => !!i && typeof i === "object" && !!str((i as { name?: unknown }).name) && !!str((i as { image?: unknown }).image))
    .map((i) => {
      const mcp = (i.mcp ?? {}) as Record<string, unknown>;
      const port = num(mcp.port);
      return {
        name: i.name as string,
        image: i.image as string,
        ...(typeof i.chromium === "boolean" ? { chromium: i.chromium } : {}),
        ...(str(i.keep) ? { keep: i.keep as string } : {}),
        ...(num(i.cpus) !== undefined ? { cpus: num(i.cpus) } : {}),
        ...(num(i.memoryGb) !== undefined ? { memoryGb: num(i.memoryGb) } : {}),
        ...(Array.isArray(i.settings) ? { settings: strings(i.settings) } : {}),
        ...(port !== undefined && str(mcp.path) && str(mcp.token)
          ? { mcp: { port, path: mcp.path as string, token: mcp.token as string, ...(str(mcp.as) ? { as: mcp.as as string } : {}) } }
          : {}),
      };
    });
}
const packagePath = (pkg: string) => `/packages/${pkg.split("/").map(encodeURIComponent).join("/")}`;

/**
 * `GET /packages`: what is installed, a fold over strut's workspace.
 * `light`: ask strut to leave out the slow per-package status (`?light=1`);
 * a strut that doesn't know the flag answers in full, so it is always safe.
 */
export async function listPackages(opts: { light?: boolean } = {}): Promise<InstalledPackage[]> {
  const res = await strutFetch("GET", opts.light ? "/packages?light=1" : "/packages", undefined, PACKAGE_LIST_TIMEOUT_MS);
  if (!res.ok) await fail("GET", "/packages", res);
  const { packages } = (await res.json()) as { packages?: unknown };
  if (!Array.isArray(packages)) throw new Error("GET /packages returned no packages list");
  return packages
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object" && typeof (p as { package?: unknown }).package === "string")
    .map((p) => {
      const source = p.source as { ref?: unknown; url?: unknown } | undefined;
      const provides = p.provides as { secrets?: unknown } | undefined;
      const missing = p.missing as { secrets?: unknown; images?: unknown } | undefined;
      const images = readImages(p.images);
      const home = readHome(p.home);
      const team = p.team as { peer?: unknown; subscription?: unknown } | undefined;
      return {
        package: p.package as string,
        ...(str(p.version) ? { version: p.version as string } : {}),
        ...(str(p.digest) ? { digest: p.digest as string } : {}),
        ...(source && typeof source.ref === "string" ? { source: { ref: source.ref, ...(str(source.url) ? { url: source.url as string } : {}) } } : {}),
        ...(str(p.commit) ? { commit: p.commit as string } : {}),
        secrets: strings(p.secrets),
        ...(Array.isArray(p.optional) ? { optional: strings(p.optional) } : {}),
        ...(Array.isArray(provides?.secrets) ? { provides: { secrets: strings(provides.secrets) } } : {}),
        ...(Array.isArray(missing?.secrets)
          ? { missing: { secrets: strings(missing.secrets), ...(Array.isArray(missing.images) ? { images: strings(missing.images) } : {}) } }
          : {}),
        ...(images.length ? { images } : {}),
        ...(p.door === "install" || p.door === "distro" || p.door === "repo" ? { door: p.door } : {}),
        items: (Array.isArray(p.items) ? p.items : [])
          .filter((i): i is Record<string, unknown> => !!i && typeof i === "object" && (ITEM_KINDS as readonly unknown[]).includes((i as { kind?: unknown }).kind) && typeof (i as { name?: unknown }).name === "string")
          .map((i) => ({
            kind: i.kind as InstalledPackageItem["kind"],
            name: i.name as string,
            ...(i.helper === true ? { helper: true } : {}),
            ...(str(i.installed) ? { installed: i.installed as string } : {}),
            ...(str(i.active) ? { active: i.active as string } : {}),
            ...(typeof i.modified === "boolean" ? { modified: i.modified } : {}),
          })),
        ...(home ? { home } : {}),
        ...(team && str(team.peer) && str(team.subscription) ? { team: { peer: team.peer as string, subscription: team.subscription as string } } : {}),
        ...(Array.isArray(p.changes) ? { changes: readChanges(p.changes) } : {}),
      };
    });
}

/** One hit of `GET /packages/search` from a linked Stadeum: a package it keeps, on its latest. Followed, never installed by name. */
export interface PeerHit {
  /** The linked Stadeum: strut's peer id. */
  peer: string;
  package: string;
  version: string;
  digest: string;
  description?: string;
}

/** What Find found: the store's hits (the indexes strut follows), the linked Stadeums', and what couldn't be read. */
export interface PackageSearch {
  hits: PackageHit[];
  peers: PeerHit[];
  errors: Array<{ index?: string; peer?: string; error: string }>;
}

/**
 * `GET /packages/search?q=`: the indexes strut follows, each hit with what
 * it brings, and what each linked Stadeum keeps (its latest), read as the
 * box reaches it. `errors`: an index or a Stadeum that could not be read,
 * and why.
 */
export async function searchPackages(q: string, limit = 50): Promise<PackageSearch> {
  const path = `/packages/search?${new URLSearchParams({ q, limit: String(limit) })}`;
  const res = await strutFetch("GET", path, undefined, PACKAGE_READ_TIMEOUT_MS);
  if (!res.ok) await fail("GET", "/packages/search", res);
  const data = (await res.json()) as { packages?: unknown; peers?: unknown; errors?: unknown };
  const hits = (Array.isArray(data.packages) ? data.packages : [])
    .filter((h): h is Record<string, unknown> => !!h && typeof h === "object" && typeof (h as { package?: unknown }).package === "string")
    .map((h): PackageHit => {
      const d = h.detail as Record<string, unknown> | undefined;
      const requires = h.requires as { secrets?: unknown } | undefined;
      return {
        package: h.package as string,
        publisher: str(h.publisher) ?? (h.package as string).split("/")[0]!,
        version: str(h.version) ?? "",
        digest: str(h.digest) ?? "",
        index: str(h.index) ?? "",
        ...(str(h.description) ? { description: h.description as string } : {}),
        ...(str(h.license) ? { license: h.license as string } : {}),
        ...(d && typeof d === "object"
          ? {
              detail: {
                apps: (Array.isArray(d.apps) ? d.apps : [])
                  .filter((a): a is Record<string, unknown> => !!a && typeof a === "object" && typeof (a as { name?: unknown }).name === "string")
                  .map((a) => ({ name: a.name as string, title: str(a.title) ?? (a.name as string), ...(str(a.description) ? { description: a.description as string } : {}) })),
                workflows: typeof d.workflows === "number" ? d.workflows : 0,
                steps: typeof d.steps === "number" ? d.steps : 0,
                concepts: typeof d.concepts === "number" ? d.concepts : 0,
                secrets: strings(d.secrets),
                can: readCan(d.can),
              },
            }
          : {}),
        secrets: strings(requires?.secrets),
        ...(str(h.source)?.startsWith("git+") ? { source: h.source as string } : {}),
      };
    });
  const peers = records(data.peers)
    .filter((h) => str(h.peer) && str(h.package) && str(h.digest))
    .map((h): PeerHit => ({
      peer: h.peer as string,
      package: h.package as string,
      version: str(h.version) ?? "",
      digest: h.digest as string,
      ...(str(h.description) ? { description: h.description as string } : {}),
    }));
  const errors = records(data.errors)
    .filter((e) => str(e.index) || str(e.peer))
    .map((e) => ({ ...(str(e.index) ? { index: e.index as string } : { peer: e.peer as string }), error: String(e.error ?? "") }));
  return { hits, peers, errors };
}

const readIndex = (i: Record<string, unknown>): PackageIndex => {
  const read = i.read as { at?: unknown; publishers?: unknown } | undefined;
  return {
    id: String(i.id),
    key: String(i.key ?? ""),
    urls: strings(i.urls),
    ...(str(i.label) ? { label: i.label as string } : {}),
    ...(read && typeof read === "object" ? { read: { at: String(read.at ?? ""), publishers: typeof read.publishers === "number" ? read.publishers : 0 } } : {}),
    ...(str(i.error) ? { error: i.error as string } : {}),
  };
};

/** `GET /packages/indexes`: the indexes strut follows, in order: a name resolves through the first whose card lists its publisher. */
export async function listPackageIndexes(): Promise<PackageIndex[]> {
  const res = await strutFetch("GET", "/packages/indexes", undefined, PACKAGE_LIST_TIMEOUT_MS);
  if (!res.ok) await fail("GET", "/packages/indexes", res);
  const { indexes } = (await res.json()) as { indexes?: unknown };
  if (!Array.isArray(indexes)) throw new Error("GET /packages/indexes returned no indexes list");
  return indexes.filter((i): i is Record<string, unknown> => !!i && typeof i === "object" && typeof (i as { id?: unknown }).id === "string").map(readIndex);
}

/**
 * `PUT /packages/indexes/:id { key, urls, label? }`: follow an index, by its
 * key, replacing the record of that id. Strut reads its card at once: a
 * wrong key or address is the answer's `error`, not a refusal.
 */
export async function followPackageIndex(id: string, body: { key: string; urls: string[]; label?: string }): Promise<PackageIndex> {
  const path = `/packages/indexes/${encodeURIComponent(id)}`;
  const res = await strutFetch("PUT", path, body, PACKAGE_READ_TIMEOUT_MS);
  if (!res.ok) await fail("PUT", path, res);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return readIndex({ id, ...body, ...data });
}

/** `DELETE /packages/indexes/:id`. `false` when strut followed no such index. */
export async function unfollowPackageIndex(id: string): Promise<boolean> {
  const path = `/packages/indexes/${encodeURIComponent(id)}`;
  const res = await strutFetch("DELETE", path);
  if (res.status === 404) return false;
  if (!res.ok) await fail("DELETE", path, res);
  return true;
}

/**
 * An install as it goes (strut `src/packages/progress.ts`, `specs/API.md`
 * §16 "An install as it goes"), whichever door started it: this page, a
 * proposal an admin accepted, the boot list, a subscription. Strut keeps
 * the record in memory until an hour after the install ends.
 */
export interface PackageInstall {
  /** `inst_<16 hex>`. */
  id: string;
  /** What was asked: the ref, or a subscription's refs joined. */
  ref: string;
  /** A person's install, or the box's distro (a subscription). */
  door: "install" | "distro";
  actor?: string;
  status: "queued" | "running" | "done" | "failed";
  /**
   * `queued | resolving | checking | types | steps | workflows | apps |
   * concepts | concept-tree | retiring | claims`, as strut has them now;
   * a newer strut may add one.
   */
  phase: string;
  /** The package of the set the phase is about. */
  package?: string;
  /** How far, of what, when the phase counts: steps, workflows, apps, Concept pages, edges. */
  done?: number;
  total?: number;
  /** Epoch ms. */
  startedAt: number;
  finishedAt?: number;
  /** Once done: what the install wrote. */
  result?: InstallResult;
  /** Once failed: the refusal, as strut words it (`package_conflict: …`). */
  error?: string;
}

const INSTALL_STATUSES = new Set(["queued", "running", "done", "failed"]);
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

/** `InstallResult` as strut answers it: `POST /packages/install`'s 201, an install record's `result`. */
function readInstallResult(v: unknown, ref: string): InstallResult {
  const d = (v ?? {}) as { package?: unknown; packages?: unknown; missing?: { secrets?: unknown; images?: unknown }; warnings?: unknown };
  return {
    package: str(d.package) ?? ref,
    packages: (Array.isArray(d.packages) ? d.packages : [])
      .filter((p): p is Record<string, unknown> => !!p && typeof p === "object" && typeof (p as { package?: unknown }).package === "string")
      .map((p) => ({
        package: p.package as string,
        ...(str(p.version) ? { version: p.version as string } : {}),
        status: str(p.status) ?? "installed",
        items: Array.isArray(p.items) ? p.items.length : 0,
      })),
    missingSecrets: strings(d.missing?.secrets),
    missingImages: strings(d.missing?.images),
    warnings: strings(d.warnings),
  };
}

function readInstall(v: unknown): PackageInstall | null {
  const s = (v ?? {}) as Record<string, unknown>;
  if (typeof s.id !== "string" || typeof s.ref !== "string" || typeof s.status !== "string" || !INSTALL_STATUSES.has(s.status)) return null;
  const at = (k: string) => (typeof s[k] === "number" ? (s[k] as number) : undefined);
  return {
    id: s.id,
    ref: s.ref,
    door: s.door === "distro" ? "distro" : "install",
    ...(str(s.actor) ? { actor: s.actor as string } : {}),
    status: s.status as PackageInstall["status"],
    phase: str(s.phase) ?? "queued",
    ...(str(s.package) ? { package: s.package as string } : {}),
    ...(count(s.done) !== undefined ? { done: count(s.done) } : {}),
    ...(count(s.total) !== undefined ? { total: count(s.total) } : {}),
    startedAt: at("startedAt") ?? 0,
    ...(at("finishedAt") !== undefined ? { finishedAt: at("finishedAt") } : {}),
    ...(s.status === "done" ? { result: readInstallResult(s.result, s.ref) } : {}),
    ...(s.status === "failed" ? { error: str(s.error) ?? "the install failed" } : {}),
  };
}

/**
 * `POST /packages/install { ref, index?, digest?, wait: false }` as
 * `actor`: strut answers 202 with the install's record at once and goes on
 * behind it; follow it with `getPackageInstall`. A bare `publisher/name`
 * resolves through the followed indexes (the one `index` names) and is
 * checked against the publisher's own signed catalog, so a refusal of that
 * kind (`package_not_listed: …`) comes as the record's `error`. A body
 * strut will not take throws a StrutHttpError, as before.
 *
 * A strut from before 2026-11-10 (stakwork/strut#588) does not know
 * `wait`: it answers 201 with the result once the install is done, which
 * comes back here as a record that is already done.
 */
export async function startPackageInstall(ref: string, opts: { index?: string; digest?: string }, actor: string): Promise<PackageInstall> {
  const body = { ref, ...(opts.index ? { index: opts.index } : {}), ...(opts.digest ? { digest: opts.digest } : {}), wait: false };
  const res = await strutFetch("POST", "/packages/install", body, PACKAGE_WRITE_TIMEOUT_MS, actor);
  if (!res.ok) await fail("POST", "/packages/install", res);
  const d = (await res.json()) as { install?: unknown };
  if (res.status === 201) {
    const now = Date.now();
    return { id: "", ref, door: "install", status: "done", phase: "claims", startedAt: now, finishedAt: now, result: readInstallResult(d, ref) };
  }
  const install = readInstall(d.install);
  if (!install) throw new Error("POST /packages/install answered with no install record");
  return install;
}

/** `GET /packages/installs/:id`; `null` when strut holds no such record (a restart forgets them, and an ended one goes after an hour). */
export async function getPackageInstall(id: string): Promise<PackageInstall | null> {
  const path = `/packages/installs/${encodeURIComponent(id)}`;
  const res = await strutFetch("GET", path);
  if (res.status === 404) return null;
  if (!res.ok) await fail("GET", path, res);
  const install = readInstall(await res.json());
  if (!install) throw new Error(`GET ${path} returned no install record`);
  return install;
}

/** `GET /packages/installs`: the installs going on, and those that ended within the hour, newest first. */
export async function listPackageInstalls(): Promise<PackageInstall[]> {
  const res = await strutFetch("GET", "/packages/installs");
  if (!res.ok) await fail("GET", "/packages/installs", res);
  const { installs } = (await res.json()) as { installs?: unknown };
  if (!Array.isArray(installs)) throw new Error("GET /packages/installs returned no installs list");
  return installs.map(readInstall).filter((i): i is PackageInstall => i !== null);
}

/** `DELETE /packages/:publisher/:name` as `actor`: what went, and what stayed. */
export async function uninstallPackage(pkg: string, actor: string): Promise<UninstallResult> {
  const path = packagePath(pkg);
  const res = await strutFetch("DELETE", path, undefined, PACKAGE_WRITE_TIMEOUT_MS, actor);
  if (!res.ok) await fail("DELETE", path, res);
  const d = (await res.json()) as { removed?: unknown; kept?: unknown };
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
  return {
    removed: list(d.removed).map((r) => ({ kind: String(r.kind ?? ""), name: String(r.name ?? "") })),
    kept: list(d.kept).map((r) => ({ kind: String(r.kind ?? ""), name: String(r.name ?? ""), reason: String(r.reason ?? "") })),
  };
}

/**
 * What the box follows (strut `src/packages/subscriptions.ts`,
 * `SubscriptionInfo`): a git branch (`ref`) or a publisher's catalog
 * (`url`), whose it is, what strut last read and applied, and what it
 * installed. A bundle's (strut `specs/API.md` §16, "Bundles") is one
 * record with its `parts`, each reported as a subscription to that ref
 * alone. Never a token: a branch shows the NAME of the secret it is read
 * with.
 */
export interface PackageSubscription {
  id: string;
  /** A git branch's package: `git+https://host/org/repo[@<branch>][#<folder>]`. */
  ref?: string;
  /**
   * A branch's: the secret that serves its repository's host, which strut
   * reads it with (strut's `github.com` → `GITHUB_TOKEN`, or one a package
   * provides for another host). Absent when none serves it. Strut works it
   * out; nobody names it in a request any more.
   */
  tokenSecret?: string;
  /** A publisher's catalog: the strut that serves it, and the channel. */
  url?: string;
  channel?: string;
  /** A linked Stadeum's catalog (strut's peer id), in place of `url`. */
  peer?: string;
  /** The one package it follows of a catalog (a linked Stadeum's, or this box's own). */
  package?: string;
  /** This box's own catalog: the box runs a package it keeps. */
  here?: true;
  /** A team's: releases this box sent to the package's home that it hasn't applied yet (one held for review there). */
  pushed?: string[];
  /** The person who made it: what it installs is theirs, and a private branch is read with their own secret. None: nobody's. A bundle's parts are its person's. */
  actor?: string;
  /**
   * The release last applied: a branch's commit (or a catalog's seq), and
   * what of it went in. A bundle's installs nothing of its own: `bundle`
   * is its name, its version and the refs it lists.
   */
  applied?: {
    commit?: string;
    seq?: number;
    digest: string;
    at: string;
    packages: Array<{ package: string; version?: string; digest?: string }>;
    bundle?: { package: string; version?: string; refs: string[] };
  };
  /** The last read, and what stopped it (a bundle's: its own read; a part's is on the part). */
  checkedAt?: string;
  error?: string;
  /** The secrets a package of it waits for: nothing of it is installed until they are set. A bundle's: its parts', together. */
  waiting?: { secrets: string[] };
  /** The packages another subscription here holds (`by`: `subscription:<its id>`), left to it. A bundle's: its parts', together. */
  held?: Array<{ package: string; by: string }>;
  warnings: string[];
  /** Each package it installed, as the box has it now, and its items edited here. A bundle's: its parts', together. */
  packages: Array<{ package: string; version?: string; diverged: string[] }>;
  /** A bundle's: each package it lists, in its order, as a subscription to that ref alone. */
  parts?: PackageSubscription[];
}

/** One read of a subscription (`SyncOutcome`): `applied`, `current`, `waiting`, `held` or `error`; a bundle's is its parts' most pressing. */
export interface SubscriptionSync {
  id: string;
  status: "applied" | "current" | "waiting" | "held" | "error";
  /** A branch's: the commit applied before, and the one it is at. */
  from?: string;
  to?: string;
  error?: string;
  waiting?: { secrets: string[] };
}


function readSubscription(s: Record<string, unknown>): PackageSubscription {
  const applied = s.applied as Record<string, unknown> | undefined;
  const bundle = applied && typeof applied === "object" ? (applied.bundle as Record<string, unknown> | undefined) : undefined;
  const waiting = s.waiting as { secrets?: unknown } | undefined;
  const held = records(s.held).filter((h) => typeof h.package === "string" && typeof h.by === "string");
  return {
    id: String(s.id),
    ...(str(s.ref) ? { ref: s.ref as string } : {}),
    ...(str(s.tokenSecret) ? { tokenSecret: s.tokenSecret as string } : {}),
    ...(str(s.url) ? { url: s.url as string } : {}),
    ...(str(s.channel) ? { channel: s.channel as string } : {}),
    ...(str(s.peer) ? { peer: s.peer as string } : {}),
    ...(str(s.package) ? { package: s.package as string } : {}),
    ...(s.here === true ? { here: true as const } : {}),
    ...(strings(s.pushed).length ? { pushed: strings(s.pushed) } : {}),
    ...(str(s.actor) ? { actor: s.actor as string } : {}),
    ...(applied && typeof applied === "object"
      ? {
          applied: {
            ...(str(applied.commit) ? { commit: applied.commit as string } : {}),
            ...(typeof applied.seq === "number" ? { seq: applied.seq } : {}),
            digest: String(applied.digest ?? ""),
            at: String(applied.at ?? ""),
            packages: records(applied.packages)
              .filter((p) => typeof p.package === "string")
              .map((p) => ({ package: p.package as string, ...(str(p.version) ? { version: p.version as string } : {}), ...(str(p.digest) ? { digest: p.digest as string } : {}) })),
            ...(bundle && typeof bundle === "object" && str(bundle.package)
              ? { bundle: { package: bundle.package as string, ...(str(bundle.version) ? { version: bundle.version as string } : {}), refs: strings(bundle.refs) } }
              : {}),
          },
        }
      : {}),
    ...(str(s.checkedAt) ? { checkedAt: s.checkedAt as string } : {}),
    ...(str(s.error) ? { error: s.error as string } : {}),
    ...(waiting && typeof waiting === "object" && strings(waiting.secrets).length ? { waiting: { secrets: strings(waiting.secrets) } } : {}),
    ...(held.length ? { held: held.map((h) => ({ package: h.package as string, by: h.by as string })) } : {}),
    warnings: strings(s.warnings),
    packages: records(s.packages)
      .filter((p) => typeof p.package === "string")
      .map((p) => ({ package: p.package as string, ...(str(p.version) ? { version: p.version as string } : {}), diverged: strings(p.diverged) })),
    ...(Array.isArray(s.parts) ? { parts: records(s.parts).filter((p) => typeof p.id === "string").map(readSubscription) } : {}),
  };
}

const subscriptionPath = (id: string) => `/packages/subscriptions/${encodeURIComponent(id)}`;

/** `GET /packages/subscriptions`: everything the box follows. */
export async function listPackageSubscriptions(): Promise<PackageSubscription[]> {
  const res = await strutFetch("GET", "/packages/subscriptions");
  if (!res.ok) await fail("GET", "/packages/subscriptions", res);
  const { subscriptions } = (await res.json()) as { subscriptions?: unknown };
  if (!Array.isArray(subscriptions)) throw new Error("GET /packages/subscriptions returned no subscriptions list");
  return records(subscriptions).filter((s) => typeof s.id === "string").map(readSubscription);
}

/**
 * `PUT /packages/subscriptions/:id { ref }` as `actor`: follow a git
 * branch's package, or every package a bundle there lists. The request's
 * actor is its person, never a field of the body, and the body names no
 * secret: what it installs is theirs, and a private repository is read
 * with their own token for its host alone. A later PUT by another person
 * hands it to them. Strut answers at once and starts the first read
 * behind it.
 */
export async function followPackageRef(id: string, ref: string, actor: string): Promise<PackageSubscription> {
  const path = subscriptionPath(id);
  const res = await strutFetch("PUT", path, { ref }, PACKAGE_READ_TIMEOUT_MS, actor);
  if (!res.ok) await fail("PUT", path, res);
  return readSubscription({ id, ref, ...((await res.json().catch(() => ({}))) as Record<string, unknown>) });
}

/**
 * `PUT /packages/subscriptions/:id { peer, package, channel: "main" }` as
 * `actor`: follow a package a linked Stadeum keeps, on its latest, read as
 * `actor` reaches it (their own link, else the box's). Or
 * `{ here: true, package }`: the box runs a package it keeps itself, on
 * its latest. Strut answers at once and starts the first read behind it.
 */
export async function followPackageCatalog(id: string, body: { peer: string; package: string; channel: "main" } | { here: true; package: string }, actor: string): Promise<PackageSubscription> {
  const path = subscriptionPath(id);
  const res = await strutFetch("PUT", path, body, PACKAGE_READ_TIMEOUT_MS, actor);
  if (!res.ok) await fail("PUT", path, res);
  return readSubscription({ id, ...body, ...((await res.json().catch(() => ({}))) as Record<string, unknown>) });
}

/** `POST /packages/subscriptions/:id/sync`: one read now, answered when it is done (an install it makes included). `null`: strut follows no such thing. */
export async function syncPackageSubscription(id: string): Promise<SubscriptionSync | null> {
  const path = `${subscriptionPath(id)}/sync`;
  const res = await strutFetch("POST", path, undefined, PACKAGE_WRITE_TIMEOUT_MS);
  if (res.status === 404) return null;
  if (!res.ok) await fail("POST", path, res);
  const d = (await res.json()) as Record<string, unknown>;
  const waiting = d.waiting as { secrets?: unknown } | undefined;
  return {
    id,
    status: d.status === "applied" || d.status === "current" || d.status === "waiting" || d.status === "held" ? d.status : "error",
    ...(str(d.from) ? { from: d.from as string } : {}),
    ...(str(d.to) ? { to: d.to as string } : {}),
    ...(str(d.error) ? { error: d.error as string } : {}),
    ...(waiting && strings(waiting.secrets).length ? { waiting: { secrets: strings(waiting.secrets) } } : {}),
  };
}

/**
 * `DELETE /packages/subscriptions/:id?uninstall=1`: stop following (a
 * bundle's parts with it), and uninstall what it installed through the
 * distro's door, every part's (what people edited here is kept). `null`:
 * strut follows no such thing.
 */
export async function unfollowPackageSubscription(id: string): Promise<{ uninstalled: string[] } | null> {
  const path = `${subscriptionPath(id)}?uninstall=1`;
  const res = await strutFetch("DELETE", path, undefined, PACKAGE_WRITE_TIMEOUT_MS);
  if (res.status === 404) return null;
  if (!res.ok) await fail("DELETE", path, res);
  const d = (await res.json()) as { uninstalled?: unknown };
  return { uninstalled: strings(d.uninstalled) };
}

// ── a package edited here, as a git repo (strut specs/API.md §16, "Working on a repository") ──

/** A workflow, step, app or Concept page of a package edited here. */
export interface PackageRepoItem {
  kind: "workflow" | "step" | "app" | "concept";
  name: string;
}

/**
 * A package opened here as a git repo (strut `src/packages/repos.ts`,
 * `RepoView`): the branch it follows, the commit last installed, and what
 * was added, edited or deleted here since. `conflict`: the files a pull's
 * merge left for a person; `merge`: a pull waits to be finished.
 */
export interface PackageRepo {
  package: string;
  /** The repository's address, as strut fetches it. */
  url: string;
  /** What Pull merges and a straight Commit pushes to. */
  branch: string;
  /** The folder holding its `strut.yaml`; absent: the root. */
  path?: string;
  /** `git+<url>@<branch>[#<path>]`, as strut records it; absent from a strut that doesn't say. */
  ref?: string;
  /** The commit last installed. */
  commit: string;
  openedAt?: string;
  /** Strut's copy of the repository, where a conflict is resolved. */
  workdir: string;
  /** Is `commit` on `branch`, as strut last fetched it? False: pushed to a branch not merged yet. Absent from a strut that doesn't say. */
  onBranch?: boolean;
  /** When not: the branch that holds it (a Commit's new branch). */
  pushedTo?: string;
  added: PackageRepoItem[];
  forked: PackageRepoItem[];
  deleted: PackageRepoItem[];
  conflict?: string[];
  merge?: string;
  /** The commit message the agents who made the edits saved (`package/commit-message`): Commit starts from it. Gone once those edits are committed. */
  message?: string;
}

/** What a Commit would push (`RepoDiff`): each file, how it changed, and the patch (cut at 200,000 characters). */
export interface PackageRepoDiff {
  files: Array<{ path: string; status: "added" | "modified" | "deleted" }>;
  stat: string;
  patch: string;
  truncated?: boolean;
}

/** A Commit (`CommitResult`): `committed: false` when nothing changed here and nothing waited to be pushed. */
export interface PackageRepoCommit {
  package: string;
  committed: boolean;
  commit: string;
  branch?: string;
  pushed?: boolean;
  /** A new branch's pull request on GitHub. */
  pr?: { url: string; number: number };
  /** Why a new branch has none. */
  prSkipped?: string;
}

/** A Pull (`PullResult`): the commit installed, the commit that saved what was edited here first, or the files git could not merge. */
export interface PackageRepoPull {
  package: string;
  commit: string;
  local?: string;
  conflict?: string[];
  install?: InstallResult;
}

const REPO_ITEM_KINDS = new Set<string>(ITEM_KINDS);
const repoItems = (v: unknown): PackageRepoItem[] =>
  records(v)
    .filter((i) => REPO_ITEM_KINDS.has(i.kind as string) && typeof i.name === "string")
    .map((i) => ({ kind: i.kind as PackageRepoItem["kind"], name: i.name as string }));

function readRepo(r: Record<string, unknown>): PackageRepo {
  return {
    package: String(r.package),
    url: String(r.url ?? ""),
    branch: String(r.branch ?? ""),
    ...(str(r.path) ? { path: r.path as string } : {}),
    ...(str(r.ref) ? { ref: r.ref as string } : {}),
    commit: String(r.commit ?? ""),
    ...(str(r.openedAt) ? { openedAt: r.openedAt as string } : {}),
    workdir: String(r.workdir ?? ""),
    ...(typeof r.onBranch === "boolean" ? { onBranch: r.onBranch } : {}),
    ...(str(r.pushedTo) ? { pushedTo: r.pushedTo as string } : {}),
    added: repoItems(r.added),
    forked: repoItems(r.forked),
    deleted: repoItems(r.deleted),
    ...(Array.isArray(r.conflict) ? { conflict: strings(r.conflict) } : {}),
    ...(str(r.merge) ? { merge: r.merge as string } : {}),
    ...(str(r.message) ? { message: r.message as string } : {}),
  };
}

const repoPath = (pkg: string) => `/packages/repos/${pkg.split("/").map(encodeURIComponent).join("/")}`;

/** `GET /packages/repos`: every package opened here as a repo. */
export async function listPackageRepos(): Promise<PackageRepo[]> {
  const res = await strutFetch("GET", "/packages/repos", undefined, PACKAGE_READ_TIMEOUT_MS);
  if (!res.ok) await fail("GET", "/packages/repos", res);
  const { repos } = (await res.json()) as { repos?: unknown };
  if (!Array.isArray(repos)) throw new Error("GET /packages/repos returned no repos list");
  return records(repos).filter((r) => typeof r.package === "string").map(readRepo);
}

/** `GET /packages/repos/:publisher/:name`; `null` when it isn't open here. */
export async function getPackageRepo(pkg: string): Promise<PackageRepo | null> {
  const path = repoPath(pkg);
  const res = await strutFetch("GET", path, undefined, PACKAGE_READ_TIMEOUT_MS);
  if (res.status === 404) return null;
  if (!res.ok) await fail("GET", path, res);
  return readRepo((await res.json()) as Record<string, unknown>);
}

/**
 * `POST /packages/repos { url, ref?, path? }` as `actor`: Open. Strut
 * fetches the branch with the actor's own token for the repository's host,
 * installs its package through the repo's door, and keeps a copy of the
 * repository it commits from. Answered once installed.
 */
export async function openPackageRepo(body: { url: string; ref?: string; path?: string }, actor: string): Promise<{ repo: PackageRepo; install: InstallResult }> {
  const res = await strutFetch("POST", "/packages/repos", body, PACKAGE_WRITE_TIMEOUT_MS, actor);
  if (!res.ok) await fail("POST", "/packages/repos", res);
  const d = (await res.json()) as Record<string, unknown>;
  const repo = readRepo(d);
  return { repo, install: readInstallResult(d.install, repo.package) };
}

/** A GitHub fork of the repository a package is kept in, which this person can push to (strut `RepoFork`). */
export interface RepoFork {
  /** `owner/name`. */
  name: string;
  /** Its address, as `openPackageRepo` takes it. */
  url: string;
  /** The package's folder in it, when it is not the repository's root. */
  path?: string;
}

/**
 * `GET /packages/repos/forks?url=` as `actor`: the forks of a repository
 * (its address, or a package's `git+` ref) that the actor's own GitHub
 * token can push to. None is the usual answer, and a strut that has no
 * such route yet answers none.
 */
export async function listRepoForks(url: string, actor: string): Promise<RepoFork[]> {
  const res = await strutFetch("GET", `/packages/repos/forks?${new URLSearchParams({ url })}`, undefined, PACKAGE_READ_TIMEOUT_MS, actor);
  if (res.status === 404) return [];
  if (!res.ok) await fail("GET", "/packages/repos/forks", res);
  const data = (await res.json()) as { forks?: unknown };
  return (Array.isArray(data.forks) ? data.forks : [])
    .filter((f): f is Record<string, unknown> => !!f && typeof f === "object" && typeof (f as { name?: unknown }).name === "string" && typeof (f as { url?: unknown }).url === "string")
    .map((f) => ({ name: f.name as string, url: f.url as string, ...(str(f.path) ? { path: f.path as string } : {}) }));
}

const DIFF_STATUSES = new Set(["added", "modified", "deleted"]);
/** A diff as strut draws one (`RepoDiff`): a repo's edits, or a push's. */
function readDiff(d: Record<string, unknown>): PackageRepoDiff {
  return {
    files: records(d.files)
      .filter((f) => typeof f.path === "string")
      .map((f) => ({ path: f.path as string, status: DIFF_STATUSES.has(f.status as string) ? (f.status as PackageRepoDiff["files"][number]["status"]) : "modified" })),
    stat: String(d.stat ?? ""),
    patch: String(d.patch ?? ""),
    ...(d.truncated === true ? { truncated: true } : {}),
  };
}

/** `GET /packages/repos/:publisher/:name/diff`: what a Commit would push. */
export async function packageRepoDiff(pkg: string): Promise<PackageRepoDiff> {
  const path = `${repoPath(pkg)}/diff`;
  const res = await strutFetch("GET", path, undefined, PACKAGE_WRITE_TIMEOUT_MS);
  if (!res.ok) await fail("GET", path, res);
  return readDiff((await res.json()) as Record<string, unknown>);
}

/**
 * `POST /packages/repos/:publisher/:name/commit { message, branch? }` as
 * `actor`, who the commit is by: `branch` the one it follows pushes
 * straight to it; none, a new branch and a pull request into it.
 */
export async function commitPackageRepo(pkg: string, body: { message: string; branch?: string }, actor: string): Promise<PackageRepoCommit> {
  const path = `${repoPath(pkg)}/commit`;
  const res = await strutFetch("POST", path, body, PACKAGE_WRITE_TIMEOUT_MS, actor);
  if (!res.ok) await fail("POST", path, res);
  const d = (await res.json()) as Record<string, unknown>;
  const pr = d.pr as { url?: unknown; number?: unknown } | undefined;
  return {
    package: str(d.package) ?? pkg,
    committed: d.committed === true,
    commit: String(d.commit ?? ""),
    ...(str(d.branch) ? { branch: d.branch as string } : {}),
    ...(typeof d.pushed === "boolean" ? { pushed: d.pushed } : {}),
    ...(pr && typeof pr.url === "string" && typeof pr.number === "number" ? { pr: { url: pr.url, number: pr.number } } : {}),
    ...(str(d.prSkipped) ? { prSkipped: d.prSkipped as string } : {}),
  };
}

/**
 * `POST /packages/repos/:publisher/:name/pull` as `actor`: what was edited
 * here is committed first, then git merges the branch and strut installs
 * it. A conflict (409 with `conflict`) installs nothing and comes back as
 * the files; any other refusal throws.
 */
export async function pullPackageRepo(pkg: string, actor: string): Promise<PackageRepoPull> {
  const path = `${repoPath(pkg)}/pull`;
  const res = await strutFetch("POST", path, undefined, PACKAGE_WRITE_TIMEOUT_MS, actor);
  const d = res.ok || res.status === 409 ? ((await res.clone().json().catch(() => ({}))) as Record<string, unknown>) : {};
  if (!res.ok && !(res.status === 409 && Array.isArray(d.conflict))) await fail("POST", path, res);
  return {
    package: str(d.package) ?? pkg,
    commit: String(d.commit ?? ""),
    ...(str(d.local) ? { local: d.local as string } : {}),
    ...(Array.isArray(d.conflict) ? { conflict: strings(d.conflict) } : {}),
    ...(d.install ? { install: readInstallResult(d.install, pkg) } : {}),
  };
}

/** `DELETE /packages/repos/:publisher/:name`: Close. What it installed stays; `false` when it wasn't open. */
export async function closePackageRepo(pkg: string, actor: string): Promise<boolean> {
  const path = repoPath(pkg);
  const res = await strutFetch("DELETE", path, undefined, PACKAGE_WRITE_TIMEOUT_MS, actor);
  if (res.status === 404) return false;
  if (!res.ok) await fail("DELETE", path, res);
  return true;
}

/**
 * What a Commit… would do for a package whose home is a strut (strut
 * `GET /packages/:publisher/:name/commit`): kept here, a release onto the
 * box's latest, `version` counted on from `base`; followed from a linked
 * Stadeum (`peer`), sent there, which takes it at once, holds it for
 * review, or takes no changes (`membersPush`; `reachable: false` when it
 * didn't answer). `message`: one an agent saved for these edits.
 */
export interface PackageCommitPlan {
  package: string;
  home: { here: true } | { peer: string };
  version?: string;
  base?: { version?: string; digest: string };
  changes: PackageChange[];
  reachable?: boolean;
  membersPush?: MembersPush;
  message?: string;
}

/** A Commit… done: the release made, on the latest (`main`) or held for review on the linked Stadeum (`waiting`), and where it went (`to`). */
export interface PackageCommitDone {
  package: string;
  version: string;
  digest: string;
  state: "main" | "waiting";
  to?: string;
}

/** `GET /packages/:publisher/:name/commit` as `actor`: a linked Stadeum is read as they reach it. */
export async function getPackageCommit(pkg: string, actor: string): Promise<PackageCommitPlan> {
  const path = `${packagePath(pkg)}/commit`;
  const res = await strutFetch("GET", path, undefined, PACKAGE_READ_TIMEOUT_MS, actor);
  if (!res.ok) await fail("GET", path, res);
  const d = (await res.json()) as Record<string, unknown>;
  const home = d.home as { here?: unknown; peer?: unknown } | undefined;
  const base = d.base as { version?: unknown; digest?: unknown } | undefined;
  return {
    package: str(d.package) ?? pkg,
    home: str(home?.peer) ? { peer: home!.peer as string } : { here: true },
    ...(str(d.version) ? { version: d.version as string } : {}),
    ...(base && str(base.digest) ? { base: { ...(str(base.version) ? { version: base.version as string } : {}), digest: base.digest as string } } : {}),
    changes: readChanges(d.changes),
    ...(typeof d.reachable === "boolean" ? { reachable: d.reachable } : {}),
    ...(d.membersPush === "off" || d.membersPush === "review" || d.membersPush === "on" ? { membersPush: d.membersPush } : {}),
    ...(str(d.message) ? { message: d.message as string } : {}),
  };
}

/** `POST /packages/:publisher/:name/commit { message, replace? }` as `actor`: an admin's Commit…. 202 is held for review on the linked Stadeum. */
export async function commitPackage(pkg: string, body: { message: string; replace?: string[] }, actor: string): Promise<PackageCommitDone> {
  const path = `${packagePath(pkg)}/commit`;
  const res = await strutFetch("POST", path, body, PACKAGE_WRITE_TIMEOUT_MS, actor);
  if (!res.ok) await fail("POST", path, res);
  const d = (await res.json()) as Record<string, unknown>;
  return {
    package: str(d.package) ?? pkg,
    version: String(d.version ?? ""),
    digest: String(d.digest ?? ""),
    state: res.status === 202 || d.state === "waiting" ? "waiting" : "main",
    ...(str(d.to) ? { to: d.to as string } : {}),
  };
}

// ── the publisher and its listings (strut specs/API.md §16, plans/index-listing.md) ──

/** Strut waits a minute for an index's answer to a listing request. */
const LISTING_TIMEOUT_MS = 90_000;

/** `GET /publisher` (strut `src/packages/publisher.ts`): the box as a publisher. */
export interface PublisherInfo {
  /** The fleet key: what a subscribing strut follows. */
  key: string;
  /** The first segment of every package it lists, once set. */
  name?: string;
  /** The public key, once a channel was made public or an index was asked. */
  public?: string;
  /** The channels in its public catalog. */
  publicChannels: string[];
  /** What a member's push does here (strut `specs/API.md`, "Pushes"): waits for an admin, or goes straight in. Absent: refused. */
  membersPush?: "review" | "on";
}

/** "Members can push packages": `off` (the default) refuses a member's push, `review` holds it for an admin, `on` takes it. */
export type MembersPush = "off" | "review" | "on";

/** A row on an index's card (strut `src/packages/card.ts`, `IndexRow`): `repos` the packages kept in git, name → `git+https://…` ref. */
export interface ListingRow {
  key: string;
  urls: string[];
  description?: string;
  url?: string;
  repos?: Record<string, string>;
}

/** The last answer an index gave this box (`ListingRecord`). */
export interface ListingAsked {
  status: "listed" | "pending" | "removed" | "refused" | "error";
  /** Why it waits (`host`, `takeover`, …), or why it was refused or failed. */
  reason?: string;
  /** The publisher name it was asked under: the box's name then, which an admin may have changed since. */
  prefix?: string;
  base?: string;
  description?: string;
  url?: string;
  live?: boolean;
  repos?: Record<string, string>;
  at: string;
}

/** One index the box follows, as `GET /publisher/listings` draws it (`ListingLine`). */
export interface ListingLine {
  index: string;
  label?: string;
  /** Where requests go; absent when the card is a file no index serves. */
  requests?: string;
  /** The publisher's name with its public key on the index's card, read now. */
  listed: boolean;
  row?: ListingRow;
  /** Another key holds the name there. */
  heldBy?: string;
  /** The card's live row under the name: the store shows the box's public view. */
  live?: { url: string; description?: string };
  cardError?: string;
  asked?: ListingAsked;
}

const stringMap = (v: unknown): Record<string, string> | undefined => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
};

function readPublisher(d: Record<string, unknown>): PublisherInfo {
  return {
    key: String(d.key ?? ""),
    ...(str(d.name) ? { name: d.name as string } : {}),
    ...(str(d.public) ? { public: d.public as string } : {}),
    publicChannels: strings(d.publicChannels),
    ...(d.membersPush === "review" || d.membersPush === "on" ? { membersPush: d.membersPush } : {}),
  };
}

/** `GET /publisher`; `null` before strut has a publisher key. */
export async function getPublisher(): Promise<PublisherInfo | null> {
  const res = await strutFetch("GET", "/publisher");
  if (res.status === 404) return null;
  if (!res.ok) await fail("GET", "/publisher", res);
  return readPublisher((await res.json()) as Record<string, unknown>);
}

/** `PUT /publisher { name }`: the publisher's name, `[a-z][a-z0-9-]*`. Strut mints the key first when there is none. No actor: the box's own, from upkeep. */
export async function setPublisherName(name: string, actor?: string): Promise<PublisherInfo> {
  const res = await strutFetch("PUT", "/publisher", { name }, STRUT_HTTP_TIMEOUT_MS, actor);
  if (!res.ok) await fail("PUT", "/publisher", res);
  return readPublisher((await res.json()) as Record<string, unknown>);
}

/** `PUT /publisher { membersPush }`: what a member's push does here. Strut mints the key first when there is none. */
export async function setMembersPush(membersPush: MembersPush, actor: string): Promise<PublisherInfo> {
  const res = await strutFetch("PUT", "/publisher", { membersPush }, STRUT_HTTP_TIMEOUT_MS, actor);
  if (!res.ok) await fail("PUT", "/publisher", res);
  return readPublisher((await res.json()) as Record<string, unknown>);
}

/** `GET /publisher/listings`: one line per index the box follows, each card read now. */
export async function listPublisherListings(): Promise<ListingLine[]> {
  const res = await strutFetch("GET", "/publisher/listings", undefined, PACKAGE_READ_TIMEOUT_MS);
  if (!res.ok) await fail("GET", "/publisher/listings", res);
  const { listings } = (await res.json()) as { listings?: unknown };
  if (!Array.isArray(listings)) throw new Error("GET /publisher/listings returned no listings list");
  return records(listings)
    .filter((l) => typeof l.index === "string")
    .map((l) => {
      const row = l.row as Record<string, unknown> | undefined;
      const live = l.live as Record<string, unknown> | undefined;
      const asked = l.asked as Record<string, unknown> | undefined;
      const repos = stringMap(row?.repos);
      const askedRepos = stringMap(asked?.repos);
      const STATUSES = ["listed", "pending", "removed", "refused", "error"];
      return {
        index: l.index as string,
        ...(str(l.label) ? { label: l.label as string } : {}),
        ...(str(l.requests) ? { requests: l.requests as string } : {}),
        listed: l.listed === true,
        ...(row && typeof row === "object" && typeof row.key === "string"
          ? {
              row: {
                key: row.key,
                urls: strings(row.urls),
                ...(str(row.description) ? { description: row.description as string } : {}),
                ...(str(row.url) ? { url: row.url as string } : {}),
                ...(repos ? { repos } : {}),
              },
            }
          : {}),
        ...(str(l.heldBy) ? { heldBy: l.heldBy as string } : {}),
        ...(live && typeof live === "object" && typeof live.url === "string" ? { live: { url: live.url, ...(str(live.description) ? { description: live.description as string } : {}) } } : {}),
        ...(str(l.cardError) ? { cardError: l.cardError as string } : {}),
        ...(asked && typeof asked === "object" && STATUSES.includes(asked.status as string)
          ? {
              asked: {
                status: asked.status as ListingAsked["status"],
                ...(str(asked.reason) ? { reason: asked.reason as string } : {}),
                ...(str(asked.prefix) ? { prefix: asked.prefix as string } : {}),
                ...(str(asked.base) ? { base: asked.base as string } : {}),
                ...(str(asked.description) ? { description: asked.description as string } : {}),
                ...(str(asked.url) ? { url: asked.url as string } : {}),
                ...(typeof asked.live === "boolean" ? { live: asked.live } : {}),
                ...(askedRepos ? { repos: askedRepos } : {}),
                at: String(asked.at ?? ""),
              },
            }
          : {}),
      };
    });
}

/** What a listing request asks: the box's address, the row's words, and the packages it keeps in git (the whole list; `{}` drops it). */
export interface ListingAsk {
  index: string;
  base: string;
  description?: string;
  url?: string;
  live?: boolean;
  repos?: Record<string, string>;
}

/**
 * `POST /publisher/listings` as `actor`: ask a followed index to list the
 * box's name, or change its row. `listed` at once, or `pending` with the
 * reason it waits for the index's operator. Strut mints the public key
 * and an empty public catalog on the first ask; the index's refusals come
 * back as strut passes them on.
 */
export async function askPublisherListing(body: ListingAsk, actor: string): Promise<{ status: "listed" | "pending"; reason?: string }> {
  const res = await strutFetch("POST", "/publisher/listings", body, LISTING_TIMEOUT_MS, actor);
  if (!res.ok) await fail("POST", "/publisher/listings", res);
  const d = (await res.json()) as { status?: unknown; reason?: unknown };
  return { status: d.status === "listed" ? "listed" : "pending", ...(str(d.reason) ? { reason: d.reason as string } : {}) };
}

// ── the box's catalog and the pushes to it (strut specs/API.md, "Publish" and "Pushes") ──

/** One release in the box's catalog, newest first; `yanked` says why no reader of "newest" takes it (a push waiting, or declined). */
export interface CatalogRelease {
  version: string;
  digest: string;
  yanked?: string;
}

/** `GET /packages/catalog`, the box's own catalog as stadeum reads it: each package's releases, and what each channel holds. */
export interface PackageCatalog {
  packages: Record<string, { description?: string; releases: CatalogRelease[] }>;
  /** Channel → package → the digest of the release it holds. */
  channels: Record<string, Record<string, string>>;
}

/** A push another strut sent the box (strut `src/packages/pushes.ts`, `PushRecord`): who, when, on what, and where it stands. */
export interface PackagePush {
  package: string;
  version: string;
  digest: string;
  /** The release `main` held that it was built on; none for a package new to the box. */
  base?: string;
  /** Who pushed it: their actor here. */
  actor?: string;
  at: string;
  state: "main" | "waiting" | "merged" | "declined";
  /** Who merged or declined it, and when. */
  by?: string;
  decidedAt?: string;
}

/** What a push changed since the release it was built on, drawn as a repo's diff is. */
export interface PackagePushDiff extends PackageRepoDiff {
  package: string;
  version: string;
  digest: string;
  base?: string;
}

/** A package release's digest, as strut names one. */
export const RELEASE_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

const PUSH_STATES = new Set(["main", "waiting", "merged", "declined"]);
function readPush(r: Record<string, unknown>): PackagePush {
  return {
    package: String(r.package),
    version: String(r.version ?? ""),
    digest: String(r.digest),
    ...(str(r.base) ? { base: r.base as string } : {}),
    ...(str(r.actor) ? { actor: r.actor as string } : {}),
    at: String(r.at ?? ""),
    state: r.state as PackagePush["state"],
    ...(str(r.by) ? { by: r.by as string } : {}),
    ...(str(r.decidedAt) ? { decidedAt: r.decidedAt as string } : {}),
  };
}

/** `GET /packages/catalog`: the box's catalog with its own key, private channels included; `null` before its first release. */
export async function getPackageCatalog(): Promise<PackageCatalog | null> {
  const res = await strutFetch("GET", "/packages/catalog", undefined, PACKAGE_READ_TIMEOUT_MS);
  if (res.status === 404) return null;
  if (!res.ok) await fail("GET", "/packages/catalog", res);
  const d = (await res.json()) as { packages?: unknown; channels?: unknown };
  const packages: PackageCatalog["packages"] = {};
  for (const [name, p] of Object.entries(d.packages && typeof d.packages === "object" ? (d.packages as Record<string, unknown>) : {})) {
    if (!p || typeof p !== "object") continue;
    const entry = p as { description?: unknown; releases?: unknown };
    packages[name] = {
      ...(str(entry.description) ? { description: entry.description as string } : {}),
      releases: records(entry.releases)
        .filter((r) => typeof r.digest === "string")
        .map((r) => ({ version: String(r.version ?? ""), digest: r.digest as string, ...(str(r.yanked) ? { yanked: r.yanked as string } : {}) })),
    };
  }
  const channels: PackageCatalog["channels"] = {};
  for (const [name, held] of Object.entries(d.channels && typeof d.channels === "object" ? (d.channels as Record<string, unknown>) : {})) {
    channels[name] = stringMap(held) ?? {};
  }
  return { packages, channels };
}

/**
 * `PUT /packages/channels/:channel { package, digest, public? }` as
 * `actor`: the channel moved to a release the catalog lists (a rollback is
 * moving it back). `public`: the channel made public first, for good.
 */
export async function moveChannel(channel: string, pkg: string, digest: string, actor: string, opts: { public?: true } = {}): Promise<void> {
  const path = `/packages/channels/${encodeURIComponent(channel)}`;
  const res = await strutFetch("PUT", path, { package: pkg, digest, ...(opts.public ? { public: true } : {}) }, PACKAGE_WRITE_TIMEOUT_MS, actor);
  if (!res.ok) await fail("PUT", path, res);
}

/** `GET /packages/releases`: every push the box took, waiting ones first, then newest first; `null` from a strut that takes none (no route). */
export async function listPackagePushes(): Promise<PackagePush[] | null> {
  const res = await strutFetch("GET", "/packages/releases", undefined, PACKAGE_READ_TIMEOUT_MS);
  if (res.status === 404) return null;
  if (!res.ok) await fail("GET", "/packages/releases", res);
  const { releases } = (await res.json()) as { releases?: unknown };
  if (!Array.isArray(releases)) throw new Error("GET /packages/releases returned no releases list");
  return records(releases)
    .filter((r) => typeof r.package === "string" && typeof r.digest === "string" && PUSH_STATES.has(r.state as string))
    .map(readPush);
}

const pushPath = (digest: string, rest = "") => `/packages/releases/${encodeURIComponent(digest)}${rest}`;

/** `GET /packages/releases/:digest/diff`: what a push changed since the release it was built on. */
export async function packagePushDiff(digest: string): Promise<PackagePushDiff> {
  const path = pushPath(digest, "/diff");
  const res = await strutFetch("GET", path, undefined, PACKAGE_WRITE_TIMEOUT_MS);
  if (!res.ok) await fail("GET", path, res);
  const d = (await res.json()) as Record<string, unknown>;
  return {
    ...readDiff(d),
    package: String(d.package ?? ""),
    version: String(d.version ?? ""),
    digest: str(d.digest) ?? digest,
    ...(str(d.base) ? { base: d.base as string } : {}),
  };
}

/**
 * `POST /packages/releases/:digest/merge` or `…/decline` as `actor`: a
 * waiting push onto `main`, behind the same check as a push (409
 * `release_behind` when `main` moved since), or left on no channel.
 */
export async function decidePackagePush(digest: string, decision: "merge" | "decline", actor: string): Promise<PackagePush> {
  const path = pushPath(digest, `/${decision}`);
  const res = await strutFetch("POST", path, undefined, PACKAGE_WRITE_TIMEOUT_MS, actor);
  if (!res.ok) await fail("POST", path, res);
  return readPush((await res.json()) as Record<string, unknown>);
}

// ── apps (strut specs/API.md §14) ───────────────────────────────────────

// ── schedules ───────────────────────────────────────────────────────────

/** One entry of `GET /automations`, the fields stadeum reads. */
export interface StrutSchedule {
  workflow: string;
  enabled: boolean;
  /** On a workflow strut ships (`setBy`, which strut keeps on those alone), not one a package or a person made. */
  fromStrut: boolean;
  /** The actor its runs are billed to: the workflow's owner. Absent when it has none. */
  runsAs?: string;
}

/** `GET /automations`: what strut runs on a schedule. A strut from before `setBy` marks none as its own. */
export async function listSchedules(): Promise<StrutSchedule[]> {
  const res = await strutFetch("GET", "/automations");
  if (!res.ok) await fail("GET", "/automations", res);
  const { automations } = (await res.json()) as { automations?: unknown };
  if (!Array.isArray(automations)) throw new Error("GET /automations returned no automations list");
  return (automations as Array<Record<string, unknown> | null>).flatMap((a) =>
    a && typeof a.workflow === "string" && a.workflow
      ? [
          {
            workflow: a.workflow,
            enabled: a.enabled === true,
            fromStrut: typeof a.setBy === "string",
            ...(typeof a.runsAs === "string" && a.runsAs ? { runsAs: a.runsAs } : {}),
          },
        ]
      : [],
  );
}

/** `PUT /workflows/:name/owner`: whom a workflow's scheduled runs act as and are billed to. */
export async function setWorkflowOwner(workflow: string, actor: string): Promise<void> {
  const path = `/workflows/${encodeURIComponent(workflow)}/owner`;
  const res = await strutFetch("PUT", path, { owner: actor });
  if (!res.ok) await fail("PUT", path, res);
}

/** One entry of `GET /apps`, the fields stadeum reads. */
export interface StrutApp {
  /** May carry a package prefix: `strut/jamie`, `acme/hvac/invoices`. */
  name: string;
  title: string;
  description?: string;
  /** The version people open. */
  activeVersion: string;
  /** The live release's id, only while the app is held (§14.5). */
  live?: string;
  /** The live version's usage warnings in the last day (§14.6), when it has any. */
  warnings?: number;
  /** An admin's app alone (§14.14): strut lists it only to full scope, as stadeum's key is. */
  admin?: true;
}

const isApp = (a: unknown): a is StrutApp =>
  !!a && typeof a === "object" && typeof (a as StrutApp).name === "string" && !!(a as StrutApp).name;

const appPath = (name: string, rest = "") => `/apps/${encodeURIComponent(name)}${rest}`;

/** `GET /apps`: every app in strut's workspace, as strut lists them. */
export async function listApps(timeoutMs?: number): Promise<StrutApp[]> {
  const res = await strutFetch("GET", "/apps", undefined, timeoutMs);
  if (!res.ok) await fail("GET", "/apps", res);
  const { apps } = (await res.json()) as { apps?: unknown };
  if (!Array.isArray(apps)) throw new Error("GET /apps returned no apps list");
  return apps.filter(isApp).map((a) => ({
    name: a.name,
    title: typeof a.title === "string" && a.title ? a.title : a.name,
    ...(typeof a.description === "string" && a.description ? { description: a.description } : {}),
    activeVersion: typeof a.activeVersion === "string" ? a.activeVersion : "",
    ...(typeof a.live === "string" && a.live ? { live: a.live } : {}),
    ...(typeof a.warnings === "number" && a.warnings > 0 ? { warnings: a.warnings } : {}),
    ...(a.admin === true ? { admin: true as const } : {}),
  }));
}

/** `GET /apps/:name/versions`, without `behind` and the release locks, which stadeum never shows (strut's own Versions flyout doesn't). */
export interface StrutAppVersions {
  name: string;
  /** The live version. */
  active: string;
  /** `source: "seed"`: strut makes this version live at every start, so it cannot be held. */
  versions: Record<string, { createdAt: string; source?: string }>;
  /** The live release's id, or `latest` while following. */
  live: string;
  /** Oldest first. `by` is the actor who made it live. */
  releases: Array<{ id: string; version: string; createdAt: string; by?: string }>;
}

export async function getAppVersions(name: string): Promise<StrutAppVersions> {
  const path = appPath(name, "/versions");
  const res = await strutFetch("GET", path);
  if (!res.ok) await fail("GET", path, res);
  const d = (await res.json()) as Partial<StrutAppVersions> & { releases?: Array<Record<string, unknown>> };
  if (typeof d.active !== "string" || !d.versions || typeof d.versions !== "object") throw new Error(`GET ${path} returned no versions`);
  const versions: StrutAppVersions["versions"] = {};
  for (const [v, info] of Object.entries(d.versions)) {
    versions[v] = { createdAt: String(info?.createdAt ?? ""), ...(typeof info?.source === "string" ? { source: info.source } : {}) };
  }
  return {
    name: d.name ?? name,
    active: d.active,
    versions,
    live: typeof d.live === "string" && d.live ? d.live : "latest",
    releases: (Array.isArray(d.releases) ? d.releases : []).map((r) => ({
      id: String(r.id),
      version: String(r.version),
      createdAt: String(r.createdAt ?? ""),
      ...(typeof r.by === "string" && r.by ? { by: r.by } : {}),
    })),
  };
}

/** One pattern strut's usage monitor caught, on the version that caused it (§14.6). */
export interface StrutAppWarning {
  kind: string;
  version: string;
  perViewer?: boolean;
  type?: string;
  window?: string;
  peak?: number;
  distinct?: number;
  times: number;
  firstAt?: string;
  lastAt: string;
  message: string;
  fix: string;
  example?: string;
  error?: string;
}

/** `GET /apps/:name/usage`: the last day's warnings. */
export async function getAppUsage(name: string): Promise<{ warnings: StrutAppWarning[] }> {
  const path = appPath(name, "/usage");
  const res = await strutFetch("GET", path);
  if (!res.ok) await fail("GET", path, res);
  const { warnings } = (await res.json()) as { warnings?: unknown };
  return { warnings: Array.isArray(warnings) ? (warnings as StrutAppWarning[]) : [] };
}

/** What people open: `{ version: "vN" }` (held there), `{ release: "rN" }` (an earlier release again), or `{ version: "latest" }` (every publish from now on). */
export type LiveTarget = { version: string } | { release: string };

/**
 * `PUT /apps/:name/active`. A refusal throws a StrutHttpError whose
 * `detail` is strut's message: 409 for a version that no longer builds, an
 * app strut seeds, or a release whose lock names something gone.
 */
export async function setAppLive(name: string, target: LiveTarget, actor: string): Promise<{ active: string; live: string }> {
  const path = appPath(name, "/active");
  const res = await strutFetch("PUT", path, target, undefined, actor);
  if (!res.ok) await fail("PUT", path, res);
  const d = (await res.json()) as { active?: string; live?: string };
  return { active: d.active ?? "", live: d.live ?? "latest" };
}

/** `DELETE /apps/:name`: unpublish the app (strut removes its pointers and grants; its files stay). */
export async function deleteApp(name: string, actor: string): Promise<void> {
  const path = appPath(name);
  const res = await strutFetch("DELETE", path, undefined, undefined, actor);
  if (!res.ok) await fail("DELETE", path, res);
}

// ── the public view (strut specs/API.md §17.1) ──────────────────────────

/** One app anyone may open. `domains`: the names it answers alone at `/`, its own domains. */
export interface PublicViewApp {
  name: string;
  reads?: string[];
  domains?: string[];
  peer?: string;
}

/**
 * What anyone may see on this box, as strut keeps it. `PUT` replaces the
 * whole record, so every field stadeum does not change (what anyone may
 * run, who may sign in, the node types) goes back as it came.
 */
export interface PublicViewRecord {
  concepts: string[];
  workflows: Array<{ name: string; runs?: boolean }>;
  steps: string[];
  apps: PublicViewApp[];
  [field: string]: unknown;
}

const listOf = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** `GET /public-view`: the record as strut keeps it. */
export async function getPublicView(): Promise<PublicViewRecord> {
  const res = await strutFetch("GET", "/public-view");
  if (!res.ok) await fail("GET", "/public-view", res);
  const { surface } = (await res.json()) as { surface?: Record<string, unknown> };
  if (!surface || typeof surface !== "object") throw new Error("GET /public-view returned no record");
  return {
    ...surface,
    concepts: listOf(surface.concepts),
    workflows: listOf(surface.workflows),
    steps: listOf(surface.steps),
    apps: listOf(surface.apps),
  };
}

/**
 * `PUT /public-view`, as this admin: strut holds an app it adds at the
 * version it shows. A refusal throws a StrutHttpError in strut's words: 400
 * for a record it refuses, 409 on a box whose package writes the record.
 */
export async function putPublicView(record: PublicViewRecord, actor: string): Promise<void> {
  const res = await strutFetch("PUT", "/public-view", record, undefined, actor);
  if (!res.ok) await fail("PUT", "/public-view", res);
}

/** One thing making an app public shares with it; strut adds the `checked` ones. */
export interface PublicViewNeedLine {
  name: string;
  checked: boolean;
  note: string;
}

/** What making an app public also shares (strut `src/public-view.ts`), at the version live now. */
export interface PublicViewNeeds {
  app?: { name: string; version: string; title: string };
  workflows: Array<PublicViewNeedLine & { runs: boolean }>;
  steps: PublicViewNeedLine[];
  reads: PublicViewNeedLine[];
  concepts: PublicViewNeedLine[];
}

/** `GET /public-view/needs?app=`; a 404 (no such app, or nothing published) throws with strut's words. */
export async function getPublicViewNeeds(name: string): Promise<PublicViewNeeds> {
  const path = `/public-view/needs?${new URLSearchParams({ app: name })}`;
  const res = await strutFetch("GET", path);
  if (!res.ok) await fail("GET", path, res);
  const d = (await res.json()) as Partial<PublicViewNeeds>;
  return {
    ...(d.app ? { app: d.app } : {}),
    workflows: listOf(d.workflows),
    steps: listOf(d.steps),
    reads: listOf(d.reads),
    concepts: listOf(d.concepts),
  };
}

// ── the brand (strut specs/API.md §14.12) ───────────────────────────────

/** The look of every app on the box. A field left out is the kit's own. */
export interface StrutBrand {
  /** The name people know this server by: the employer, the org. Plain text, 1 to 60 characters. */
  name?: string;
  /** `#rrggbb`: primary buttons, switches, the selected item, focus rings. */
  color?: string;
  /** The same in the dark theme. Each color falls back to the other. */
  colorDark?: string;
  /** `0`, or a length in px, rem or em. */
  radius?: string;
  /** A font-family list. */
  font?: string;
  /** The page's colors per theme. A theme or color left out keeps the kit's. */
  palette?: StrutBrandPalette;
  /** Every page in this one theme, whatever its host asks for. Absent: each person's light or dark. */
  scheme?: "light" | "dark";
  /** App names that opt out of visual brand styles (colors, palette, radius, font, forced scheme). */
  unbranded?: string[];
}

/** One theme's colors, each `#rrggbb` (strut#988). */
export interface StrutPalette {
  /** The page. */
  background?: string;
  /** Quiet fills: a choice to tap, a hover. */
  muted?: string;
  /** A card on the page; `muted` without it. */
  card?: string;
  text?: string;
  /** Secondary text. */
  textMuted?: string;
  /** Hairlines. */
  border?: string;
  success?: string;
  warning?: string;
  danger?: string;
}

export type StrutBrandPalette = { light?: StrutPalette; dark?: StrutPalette };

/**
 * What strut's host sends every app page: each theme's MCP Apps style
 * variables, and the one theme every page is shown in when the brand holds
 * it to one. Null for an empty brand.
 */
export type StrutBrandStyles = (Record<"light" | "dark", { variables: Record<string, string> }> & { scheme?: "light" | "dark" }) | null;

const BRAND_FIELDS = ["name", "color", "colorDark", "radius", "font"] as const;

/** A palette with only its `#rrggbb` colors, or undefined when it sets none. */
function readPalette(v: unknown): StrutBrandPalette | undefined {
  if (!v || typeof v !== "object") return undefined;
  const out: StrutBrandPalette = {};
  for (const theme of ["light", "dark"] as const) {
    const colors = (v as Record<string, unknown>)[theme];
    if (!colors || typeof colors !== "object") continue;
    const kept: StrutPalette = {};
    for (const k of PALETTE_FIELDS) {
      const c = (colors as Record<string, unknown>)[k];
      if (typeof c === "string" && c) kept[k] = c;
    }
    if (Object.keys(kept).length) out[theme] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}

function readUnbranded(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const names = [...new Set(v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean))].sort();
  return names.length ? names : undefined;
}

function readBrand(data: unknown): { brand: StrutBrand; styles: StrutBrandStyles } {
  const { brand, styles } = (data ?? {}) as { brand?: Record<string, unknown>; styles?: unknown };
  const out: StrutBrand = {};
  for (const k of BRAND_FIELDS) {
    const v = brand?.[k];
    if (typeof v === "string" && v) out[k] = v;
  }
  const palette = readPalette(brand?.palette);
  if (palette) out.palette = palette;
  if (brand?.scheme === "light" || brand?.scheme === "dark") out.scheme = brand.scheme;
  const unbranded = readUnbranded(brand?.unbranded);
  if (unbranded) out.unbranded = unbranded;
  return { brand: out, styles: styles && typeof styles === "object" ? (styles as StrutBrandStyles) : null };
}

/**
 * Strut has no `/brand` (it is older than branding, stakwork/strut#538), or
 * has one without `feature`: palette and scheme came in stakwork/strut#988,
 * unbranded came later.
 */
export class BrandUnsupportedError extends Error {
  constructor(
    base: string,
    readonly feature?: "palette" | "scheme" | "unbranded",
  ) {
    super(
      feature
        ? `${base} keeps no brand ${feature} (strut is older than ${feature === "unbranded" ? "per-app brand opt-out" : "stakwork/strut#988"})`
        : `${base} has no /brand route (strut is older than branding)`,
    );
    this.name = "BrandUnsupportedError";
  }
}

/**
 * `GET /brand`. An older strut answers 404, or its web UI's page (its
 * catch-all `GET *`): a BrandUnsupportedError.
 */
export async function getBrand(timeoutMs?: number): Promise<{ brand: StrutBrand; styles: StrutBrandStyles }> {
  const res = await strutFetch("GET", "/brand", undefined, timeoutMs);
  if (res.status === 404) throw new BrandUnsupportedError(env.strutUrl());
  if (!res.ok) await fail("GET", "/brand", res);
  if (!res.headers.get("content-type")?.includes("application/json")) throw new BrandUnsupportedError(env.strutUrl());
  return readBrand(await res.json());
}

/**
 * `PUT /brand`: replaces the whole brand, so a field left out is unset and
 * `{}` resets it. A bad field is a 400 whose `detail` is strut's message,
 * and nothing changes. A strut older than palettes/unbranded refuses
 * `palette`, `scheme`, or `unbranded` as an unknown field: a
 * BrandUnsupportedError naming it.
 */
export async function putBrand(brand: StrutBrand): Promise<{ brand: StrutBrand; styles: StrutBrandStyles }> {
  const body: StrutBrand = {};
  for (const k of BRAND_FIELDS) if (brand[k]) body[k] = brand[k];
  const palette = readPalette(brand.palette);
  if (palette) body.palette = palette;
  if (brand.scheme === "light" || brand.scheme === "dark") body.scheme = brand.scheme;
  const unbranded = readUnbranded(brand.unbranded);
  if (unbranded) body.unbranded = unbranded;
  const res = await strutFetch("PUT", "/brand", body);
  if (!res.ok) {
    const err = await fail("PUT", "/brand", res).catch((e: unknown) => e);
    const unknown = err instanceof StrutHttpError && err.status === 400 ? /unknown field "(palette|scheme|unbranded)"/.exec(err.detail ?? "") : null;
    if (unknown) throw new BrandUnsupportedError(env.strutUrl(), unknown[1] as "palette" | "scheme" | "unbranded");
    throw err;
  }
  return readBrand(await res.json());
}

// ── a voice call (strut specs/API.md §15.2) ─────────────────────────────

/**
 * Strut waits up to 15 s for the voice service, which answers once its
 * agent is in the room.
 */
export const VOICE_CALL_TIMEOUT_MS = 30_000;

/**
 * `POST /voice/calls { key, voice?, artifacts? }` as `actor`: strut hands the body to
 * the voice service beside it, which answers with the LiveKit room its
 * agent joined with the key. Strut's status and JSON come back as they
 * are, a refusal (400, 402, 503) included: the caller shows it. The body
 * and the answer hold the call's key and tokens, so nothing of either is
 * logged or put in an error message.
 */
export async function startVoiceCall(actor: string, body: { key: string; voice?: string; artifacts?: true }): Promise<{ status: number; data: unknown }> {
  const res = await strutFetch("POST", "/voice/calls", body, VOICE_CALL_TIMEOUT_MS, actor);
  const data = (await res.json().catch(() => ({}))) as unknown;
  return { status: res.status, data };
}

// ── a person's linked accounts (strut specs/API.md §13.6) ───────────────

/**
 * An account linked to a person in strut (`AccountLink`, strut §13.4): a
 * Sphinx key Peel linked, say. `account` is `<kind>:<key>`; `at`, when it
 * was linked, is ms on strut's clock.
 */
export interface AccountLink {
  account: string;
  kind: string;
  key: string;
  address?: string;
  name?: string;
  host?: string;
  /** Synced profile picture URL (HTTPS-only), when set. */
  photoUrl?: string;
  at: number;
}

/** A link challenge for Peel to sign (strut §13.6): good once, until `exp` (ms); `link` is its `peel://` link, `qr` that link as an SVG data URL. */
export interface AccountChallenge {
  challenge: string;
  exp: number;
  link: string;
  qr: string;
}

const MAX_PHOTO_URL = 2048;
const DEFAULT_PEEL_PHOTO_HOSTS = ["memes.sphinx.chat", "*.stadeum.ai"] as const;

/** Returns a trimmed `https://` URL (≤ 2048 chars), or `undefined` when missing or non-HTTPS. */
export function validHttpsUrl(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  if (!trimmed || trimmed.length > MAX_PHOTO_URL) return undefined;
  try {
    return new URL(trimmed).protocol === "https:" ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

function matchesPhotoHost(hostname: string, pattern: string): boolean {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p.startsWith("*.")) {
    const base = p.slice(2);
    if (!base || base.includes("*") || base.startsWith(".")) return false;
    return hostname.endsWith(`.${base}`) && hostname.length > base.length + 1;
  }
  if (p.includes("*")) return false;
  return hostname === p;
}

/**
 * Returns a trimmed `https://` URL (≤ 2048 chars) whose hostname matches the
 * synced Peel photo host allowlist (`memes.sphinx.chat`, `*.stadeum.ai`, plus
 * any comma-separated hosts or `*.domain` patterns in `STADEUM_PHOTO_HOSTS`).
 */
export function validPeelPhotoUrl(v: unknown): string | undefined {
  const url = validHttpsUrl(v);
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return undefined;
    const host = parsed.hostname.toLowerCase();
    const allowed = [...DEFAULT_PEEL_PHOTO_HOSTS, ...env.photoHosts()];
    return allowed.some((pattern) => matchesPhotoHost(host, pattern)) ? url : undefined;
  } catch {
    return undefined;
  }
}

function parseAccountLink(l: unknown): AccountLink | null {
  if (!l || typeof l !== "object") return null;
  const raw = l as Record<string, unknown>;
  if (
    typeof raw.account !== "string" ||
    typeof raw.kind !== "string" ||
    typeof raw.key !== "string" ||
    typeof raw.at !== "number"
  ) {
    return null;
  }
  const photoUrl = validPeelPhotoUrl(raw.photoUrl);
  return {
    account: raw.account,
    kind: raw.kind,
    key: raw.key,
    ...(typeof raw.address === "string" ? { address: raw.address } : {}),
    ...(typeof raw.name === "string" ? { name: raw.name } : {}),
    ...(typeof raw.host === "string" ? { host: raw.host } : {}),
    ...(photoUrl ? { photoUrl } : {}),
    at: raw.at,
  };
}

/**
 * `GET /people/accounts` as `actor`: the accounts linked to them, newest
 * first. `"unsupported"` from a strut older than the route (404).
 */
export async function listAccounts(actor: string): Promise<AccountLink[] | "unsupported"> {
  const res = await strutFetch("GET", "/people/accounts", undefined, undefined, actor);
  if (res.status === 404) return "unsupported";
  if (!res.ok) await fail("GET", "/people/accounts", res);
  const { links } = (await res.json()) as { links?: unknown };
  if (!Array.isArray(links)) throw new Error("GET /people/accounts returned no links");
  return links.map(parseAccountLink).filter((l): l is AccountLink => l !== null);
}

/**
 * `POST /people/accounts/challenge { role }` as `actor`: a challenge naming
 * them, for Peel to sign. `role` is the person's stadeum role, sent as the
 * frame's ticket sends it (`admin`, anything else `member`): strut keeps it
 * on the link Peel makes, so an admin's Peel accepts what only an admin
 * does (stakwork/strut#1362; a strut from before ignores it). Strut 503s
 * `no_secret:` when it cannot sign one.
 */
export async function accountChallenge(actor: string, role: string): Promise<AccountChallenge> {
  const body = { role: isAdmin(role) ? "admin" : "member" };
  const res = await strutFetch("POST", "/people/accounts/challenge", body, undefined, actor);
  if (!res.ok) await fail("POST", "/people/accounts/challenge", res);
  const data = (await res.json()) as Partial<AccountChallenge>;
  if (typeof data.challenge !== "string" || typeof data.exp !== "number" || typeof data.link !== "string" || typeof data.qr !== "string") {
    throw new Error("POST /people/accounts/challenge returned no challenge, exp, link or qr");
  }
  return { challenge: data.challenge, exp: data.exp, link: data.link, qr: data.qr };
}

/** `DELETE /people/accounts/:account` as `actor`: `false` when the account isn't theirs, and nothing changes. */
export async function unlinkAccount(actor: string, account: string): Promise<boolean> {
  const path = `/people/accounts/${encodeURIComponent(account)}`;
  const res = await strutFetch("DELETE", path, undefined, undefined, actor);
  if (!res.ok) await fail("DELETE", path, res);
  const { removed } = (await res.json()) as { removed?: unknown };
  return removed === true;
}

/** Result of `GET /people/accounts/lookup?account=<kind>:<key>`. */
export type AccountLookup =
  | { linked: true; actor: string; role?: string; name?: string; address?: string; photoUrl?: string; at: number }
  | { linked: false }
  | "unsupported";

/**
 * `GET /people/accounts/lookup?account=<kind>:<key>` (host-keyed, no actor):
 * resolves a linked account to its Strut actor and metadata, or `{ linked: false }`.
 * Returns `"unsupported"` from a strut older than the route (404).
 */
export async function lookupAccount(account: string): Promise<AccountLookup> {
  const path = `/people/accounts/lookup?account=${encodeURIComponent(account)}`;
  const res = await strutFetch("GET", path);
  if (res.status === 404) return "unsupported";
  if (!res.ok) await fail("GET", path, res);
  const data = (await res.json()) as Partial<{
    linked: unknown;
    actor: unknown;
    role: unknown;
    name: unknown;
    address: unknown;
    photoUrl: unknown;
    at: unknown;
  }>;
  if (data.linked === false) return { linked: false };
  if (data.linked === true && typeof data.actor === "string" && typeof data.at === "number") {
    const photoUrl = validPeelPhotoUrl(data.photoUrl);
    return {
      linked: true,
      actor: data.actor,
      ...(typeof data.role === "string" ? { role: data.role } : {}),
      ...(typeof data.name === "string" ? { name: data.name } : {}),
      ...(typeof data.address === "string" ? { address: data.address } : {}),
      ...(photoUrl ? { photoUrl } : {}),
      at: data.at,
    };
  }
  throw new Error("GET /people/accounts/lookup returned an unexpected body");
}

/**
 * `POST /people/accounts` as `actor`: idempotently links or updates `account`
 * for `actor` in strut's `people.db` (updating `role` in place; omitted `name`/`address`
 * keeps existing metadata). Throws `StrutHttpError` (status 409) if `account` is linked
 * to a different actor. Returns `"unsupported"` on an older strut (404).
 */
export async function linkAccount(
  actor: string,
  account: string,
  opts: { role?: string; name?: string; address?: string } = {},
): Promise<AccountLink | "unsupported"> {
  const body: Record<string, unknown> = {
    account,
    role: opts.role !== undefined ? (isAdmin(opts.role) ? "admin" : "member") : "member",
    ...(opts.name !== undefined ? { name: opts.name } : {}),
    ...(opts.address !== undefined ? { address: opts.address } : {}),
  };
  const res = await strutFetch("POST", "/people/accounts", body, undefined, actor);
  if (res.status === 404) return "unsupported";
  if (!res.ok) await fail("POST", "/people/accounts", res);
  const { link } = (await res.json()) as { link?: unknown };
  const parsed = parseAccountLink(link);
  if (!parsed) throw new Error("POST /people/accounts returned no link");
  return parsed;
}

// ── peers: other Stadeums (lib/stadeums.ts) ─────────────────────────────

/**
 * `POST /peers/tokens { actor, days }`: a person token for `actor`, which
 * another box's strut holds to work here as them (strut `src/auth.ts`,
 * "Person tokens"). Strut keeps none. `exp` is ms. The token is never logged.
 */
export async function mintPersonToken(actor: string, days: number): Promise<{ token: string; exp: number }> {
  const res = await strutFetch("POST", "/peers/tokens", { actor, days });
  if (!res.ok) await fail("POST", "/peers/tokens", res);
  const data = (await res.json()) as { token?: unknown; exp?: unknown };
  if (typeof data.token !== "string" || !data.token || typeof data.exp !== "number") throw new Error("POST /peers/tokens returned no token or exp");
  return { token: data.token, exp: data.exp };
}

/** The ids of strut's peer records: `GET /peers`, which never returns a token. */
export async function listPeerIds(): Promise<string[]> {
  const res = await strutFetch("GET", "/peers");
  if (!res.ok) await fail("GET", "/peers", res);
  const { peers } = (await res.json()) as { peers?: Array<{ id?: unknown }> };
  return (peers ?? []).map((p) => p.id).filter((id): id is string => typeof id === "string");
}

/**
 * `PUT /peers/:id { baseUrl, token?, label, description }`: another strut this one may
 * call. `token` is the box's, for everyone here; without one the record is
 * only where the peer is, for the people who hold their own, and a box's
 * token already there is dropped. People's own tokens are kept either way.
 */
export async function putPeer(id: string, peer: { baseUrl: string; token?: string; label: string; description?: string }): Promise<void> {
  const path = `/peers/${encodeURIComponent(id)}`;
  const res = await strutFetch("PUT", path, peer);
  if (!res.ok) await fail("PUT", path, res);
}

/** `DELETE /peers/:id`: the record and every person's token on it; `false` when strut held none. */
export async function deletePeer(id: string): Promise<boolean> {
  const path = `/peers/${encodeURIComponent(id)}`;
  const res = await strutFetch("DELETE", path);
  if (res.status === 404) return false;
  if (!res.ok) await fail("DELETE", path, res);
  return true;
}

/**
 * `PUT /peers/:id/people/:actor { token }`: a person's own token for the
 * peer, used in place of the box's for their runs and requests. `false`
 * when strut has no record for `id` (`putPeer` first).
 */
export async function putPeerPerson(id: string, actor: string, token: string): Promise<boolean> {
  const path = `/peers/${encodeURIComponent(id)}/people/${encodeURIComponent(actor)}`;
  const res = await strutFetch("PUT", path, { token });
  if (res.status === 404) return false;
  if (!res.ok) await fail("PUT", path, res);
  return true;
}

/** `DELETE /peers/:id/people/:actor`; `false` when the person held none. */
export async function deletePeerPerson(id: string, actor: string): Promise<boolean> {
  const path = `/peers/${encodeURIComponent(id)}/people/${encodeURIComponent(actor)}`;
  const res = await strutFetch("DELETE", path);
  if (res.status === 404) return false;
  if (!res.ok) await fail("DELETE", path, res);
  return true;
}

// ── the frame ───────────────────────────────────────────────────────────

/** Who a frame signs in: the person's actor, stadeum role and name, if they have one. */
export type FramedPerson = { actor: string; role: string; name?: string | null };

/**
 * One strut app for one person, to frame: `POST /auth/ticket { actor, role,
 * name? }` mints a sign-in ticket (good once, for a minute), and strut's UI
 * loaded with `?ticket=` trades it for its own session cookie as that actor
 * (strut `specs/API.md` §13.1), then shows the app's page alone (`solo=1`,
 * §14.3). `role` is the person's stadeum role: strut gives an admin's
 * session the operator console and a member's their apps alone (strut
 * `plans/member-rights.md`); anything but `admin` is sent as `member`.
 * `name` is the person's name, which strut keeps as the host's and shows
 * in place of the actor (§13.3; a strut from before names ignores it).
 * `input` is the app's own query, the deep link it reports back
 * (`strut:location`). `page` is stadeum's page for the app (`/`, or
 * `/apps/<name>`): strut hands it to the app as where a person opens it
 * (`embed_page`, strut `specs/API.md` §14.3), so its Copy link gives
 * stadeum's address, the one the address bar shows. Mint one per page
 * load. The cookie reaches the frame only because STRUT_PUBLIC_URL is a
 * subdomain of stadeum-ui's site.
 */
export async function embedUrl(person: FramedPerson, app: string, input?: string, page?: string): Promise<string> {
  return framed(person, { app, ...(input ? { input } : {}), ...(page ? { page } : {}) });
}

/**
 * One of strut's files for one person, to frame: strut's artifact viewer
 * alone (`?artifact=<path>&solo=1`, `specs/API.md` §14.3, "One file
 * alone"), signed in as `embedUrl` signs in. `path` is a file strut serves
 * (`/jobs/<job>/files/…`, `/artifacts/<runId>/…`, behind any `/peers/<id>`).
 */
export async function embedArtifactUrl(person: FramedPerson, path: string): Promise<string> {
  return framed(person, { artifact: path });
}

/**
 * Strut's own UI for one person, as a page of its own: `next` (a path and
 * query on strut, `/` for anything that leads elsewhere) with a sign-in
 * ticket. `embed_origin` goes with it so the session this makes, which
 * replaces the frame's, is still one stadeum may frame.
 */
export async function strutPageUrl(person: FramedPerson, next: string): Promise<string> {
  const home = new URL(`${env.strutPublicUrl()}/`);
  let url = home;
  try {
    const asked = new URL(next, home);
    if (asked.origin === home.origin && !asked.username && !asked.password) url = asked;
  } catch {
    // Not an address: strut's home.
  }
  url.searchParams.set("ticket", await signInTicket(person));
  url.searchParams.set("embed_origin", new URL(env.publicUrl()).origin);
  return url.toString();
}

async function signInTicket({ actor, role, name }: FramedPerson): Promise<string> {
  const res = await strutFetch("POST", "/auth/ticket", {
    actor,
    role: isAdmin(role) ? "admin" : "member",
    ...(name?.trim() ? { name } : {}),
  });
  if (!res.ok) await fail("POST", "/auth/ticket", res);
  const { ticket } = (await res.json()) as { ticket?: unknown };
  if (typeof ticket !== "string" || !ticket) throw new Error("POST /auth/ticket returned no ticket");
  return ticket;
}

async function framed(person: FramedPerson, open: Record<string, string>): Promise<string> {
  const ticket = await signInTicket(person);
  const url = new URL(`${env.strutPublicUrl()}/`);
  url.searchParams.set("ticket", ticket);
  for (const k of ["app", "artifact"]) if (open[k]) url.searchParams.set(k, open[k]);
  url.searchParams.set("solo", "1");
  const origin = new URL(env.publicUrl()).origin;
  url.searchParams.set("embed_origin", origin);
  if (open.page) url.searchParams.set("embed_page", new URL(open.page, origin).href);
  if (open.input) url.searchParams.set("input", open.input);
  return url.toString();
}
