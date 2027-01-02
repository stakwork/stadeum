/* eslint-disable @typescript-eslint/no-explicit-any -- request bodies are arbitrary JSON in a test fake */
/**
 * A fake of the stadeum stack on one port, for tests and local runs:
 *   /bifrost  — gateway: /_plugin/* (Bearer: its dashboard's tickets and
 *               each person's cutoff among them) and /api/* (Basic): customers,
 *               virtual keys (with their expiry, and deleted), each
 *               provider's keys (Anthropic's federated ones too) and their
 *               check, the client config (bifrost transports/v2.6.0
 *               handlers); and, unauthenticated, the issuer documents a
 *               mothership gateway publishes (`state.issuer`)
 *   /strut    — strut: /health, /apps (the list, each app's versions,
 *               usage, what is live and the pin), /public-view (the
 *               record, and what making an app public brings along), /brand, /auth/ticket and
 *               the app page a ticket opens (it posts `strut:ready` to its
 *               host, as strut's does, and `strut:open` for a chat in
 *               Jamie from a button), /llm/delegations, /llm/mothership, /llm/models,
 *               /secrets[/:name], /actors/:actor/secrets, /packages (what is
 *               installed, search, install — with `wait: false` a record
 *               that walks strut's phases over `state.installMs`, read at
 *               /packages/installs[/:id] — uninstall, the indexes followed,
 *               over the indexes in `state.indexes`, and what each linked
 *               Stadeum keeps, `state.peerCatalogs`; each package's home;
 *               `git+` installs and the subscriptions that follow a branch
 *               or a bundle's parts, over the repositories in
 *               `state.repos`, each read with the token for its host, a
 *               linked Stadeum's package, or the box's own; a package opened as a repo, edited,
 *               committed and pushed, pulled and closed), /publisher and
 *               its listings on the indexes it follows (each index's desk
 *               decides as strut's does), the box's own catalog, its
 *               channels and the pushes to it (`state.team`,
 *               `strut-pushes.ts`), /peers (the records, never a
 *               token; a box's token or none, and people's own under
 *               /peers/:id/people/:actor) and /peers/tokens (a person
 *               token, kept to check),
 *               /automations and /workflows/:name/owner (what strut runs
 *               on a schedule, and whom it bills),
 *               /people/accounts (a person's linked accounts, a link
 *               challenge, removing one) and /people/link, which takes
 *               its own challenge with any key: the signature Peel would
 *               make is not checked,
 *               /voice/calls (strut
 *               specs/API.md): a call's answer carries a real LiveKit token
 *               for `livekit` (default `livekit-server --dev`), but no agent
 *               joins the room, unless the call is forwarded to a voice
 *               service, as strut does
 *   /neo4j    — HTTP discovery
 *   /github   — a GitHub App's web flow, for the connect seam (lib/connect.ts):
 *               the authorize page and the install page, each sending the
 *               browser back with a one-use code and the state, and the
 *               token URL that trades a code for an `access_token`
 *   /google   — Google's OAuth web flow, for the connect seam: the consent
 *               page, and the token URL that trades a code for an access
 *               token that lasts an hour and a refresh token, and a refresh
 *               token for a new access token
 *   /service  — a host's connect service in front of those two
 *               (docs/stack-spec.md, "Through a host's service"): its page,
 *               and the token URLs a box asks with its own id and secret
 *
 * Wire shapes follow docs/mothership-spec.md. The delegation PUT runs
 * Strut's own shape check and verifies the token, a macaroon v2 or a
 * Baklava one, against the org key the trust registry holds, like the real
 * gateway would.
 */
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { decodeToken, verify } from "gatekey";

import { brandStyles } from "@/lib/brand";
import { checkBaklava } from "@/lib/mothership/baklava";
import type { AccountLink, DelegationLayer, StrutBrand } from "@/lib/strut/client";
import { brandProblem, normalizeBrand } from "./strut-brand";
import { catalogCard, decidePush, freshTeam, listPushes, moveChannel, pushDiff, releaseDigest, type FakeTeam } from "./strut-pushes";
import {
  fakeIndexes,
  fakeRepos,
  indexSubscriptionProblem,
  matches,
  missingImages,
  readableSecrets,
  requiredSecrets,
  secretOfHost,
  type FakeIndex,
  type FakeRelease,
  type FakeRepo,
} from "./strut-packages";
import { baseProblem, decideListing, normalizeBase, PUBLISHER_NAME, reposProblem, type FakeIndexAnswer } from "./strut-listings";
import { checkDelegationShape } from "./strut-shape";

/** A key in z-base-32, as strut mints one (a publisher's, its public one). */
const z32 = () => Array.from(randomBytes(52), (b) => "ybndrfg8ejkmcpqxot1uwisza345h769"[b % 32]).join("");

/** Strut's answer to a `tokenSecret` in a request (`src/packages/git-source.ts`, gone 2026-11-20). */
const TOKEN_SECRET_GONE =
  "tokenSecret is gone: a git+ ref is read with the run's token for its host — the secret that serves the host (GITHUB_TOKEN for github.com; a package's provides.git for another), its person's own first";

export interface FakeStackOptions {
  token?: string;
  adminUser?: string;
  adminPass?: string;
  providers?: string[];
  /** The LiveKit server `/voice/calls` mints tokens for. Default: `livekit-server --dev` on this machine. */
  livekit?: FakeLivekit;
  /** The fake GitHub App's settings. */
  github?: Partial<FakeGithubApp>;
  /** The fake Google OAuth client's settings. */
  google?: Partial<FakeGoogleClient>;
  /** The box the fake connect service knows. */
  service?: Partial<FakeServiceBox>;
}

/** A GitHub App as GitHub holds it: its client, its slug, and the callback URL an install comes back to. */
export interface FakeGithubApp {
  clientId: string;
  clientSecret: string;
  slug: string;
  callbackUrl: string;
  /** Its "User-to-server token expiration": tokens last eight hours, and come with a refresh token. */
  expires: boolean;
}

/** The fake App's defaults: what `npm run fake-stack` prints for ui/.env. */
export const FAKE_GITHUB_APP: FakeGithubApp = {
  clientId: "Iv23.fakestadeumapp",
  clientSecret: "fake-github-client-secret",
  slug: "stadeum-dev",
  callbackUrl: "http://localhost:3000/api/connect/github/callback",
  expires: false,
};

/** A Google OAuth client as Google holds it: its id, its secret, and the one redirect URI registered for it. */
export interface FakeGoogleClient {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
}

/** The fake client's defaults: what `npm run fake-stack` prints for ui/.env. */
export const FAKE_GOOGLE_CLIENT: FakeGoogleClient = {
  clientId: "1234-fakestadeum.apps.googleusercontent.com",
  clientSecret: "GOCSPX-fake-google-client-secret",
  callbackUrl: "http://localhost:3000/api/connect/google/callback",
};

/** A box as a host's connect service holds it: its id and secret there, and its address. */
export interface FakeServiceBox {
  id: string;
  secret: string;
  origin: string;
}

/** The box's defaults: what `npm run fake-stack` prints for ui/.env. */
export const FAKE_SERVICE_BOX: FakeServiceBox = { id: "acme", secret: "fake-service-secret", origin: "http://localhost:3000" };

/** The scopes the fake Google grants: Gmail's two the seam lists, and the sign-in's. */
const GOOGLE_SCOPES = new Set([
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  "openid",
  "email",
  "profile",
]);

export interface FakeLivekit {
  url: string;
  apiKey: string;
  apiSecret: string;
}

/** `livekit-server --dev`'s address and keys. */
export const DEV_LIVEKIT: FakeLivekit = { url: "ws://127.0.0.1:7880", apiKey: "devkey", apiSecret: "secret" };

/** The voices strut's `/audio/speak` has, as the voice service checks a call's `voice` against them. */
const FAKE_VOICES = ["af_heart", "am_michael", "bf_emma", "bm_george"];

/** One entry of strut's `GET /apps` (specs/API.md §14, `AppListEntry`). */
export interface FakeApp {
  name: string;
  activeVersion: string;
  versions: string[];
  title: string;
  description?: string;
  icon?: string;
  grants: { workflows: string[]; steps: string[]; sqlite: boolean; automations: string[] };
  publisher?: string;
  owner?: string;
  pinned?: boolean;
  live?: string;
  /** An admin's app alone (§14.14): listed to full scope, the key; refused to a member's session. */
  admin?: true;
}

const grants = (workflows: string[] = [], steps: string[] = []) => ({ workflows, steps, sqlite: false, automations: [] });

/** What strut seeds on every server: its component library, Jamie and Earnings. */
export const SEEDED_APPS: FakeApp[] = [
  { name: "strut/views", activeVersion: "v1", versions: ["v1"], title: "strut views", icon: "layout-grid", grants: grants(), publisher: "strut" },
  {
    name: "strut/jamie",
    activeVersion: "v1",
    versions: ["v1"],
    title: "Jamie",
    description: "Jamie, the person's assistant.",
    icon: "message-circle",
    grants: grants(["orchestrator", "job", "builder"], ["conversation/list", "conversation/get"]),
    publisher: "strut",
  },
  {
    name: "strut/earnings",
    activeVersion: "v1",
    versions: ["v1"],
    title: "Earnings",
    description: "The wallet, and what paid runs earned.",
    icon: "wallet",
    grants: grants([], ["earnings/read", "earnings/wallet"]),
    publisher: "strut",
    admin: true,
  },
];

/** What `GET /apps/:name/versions` and `/usage` read beyond the listing. */
export interface FakeAppRecord {
  versions: Record<string, { createdAt: string; source?: string }>;
  /** Oldest first. Strut keeps every release. */
  releases: Array<{ id: string; version: string; createdAt: string; by?: string }>;
  /** `GET /apps/:name/usage`'s warnings; `GET /apps` counts the live version's. */
  warnings: Array<{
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
  }>;
}

/** Strut's public view (§17.1), the fields its checks read; the rest is kept as sent. */
export interface FakePublicView {
  concepts: string[];
  workflows: Array<{ name: string; runs?: boolean }>;
  steps: string[];
  types: string[];
  apps: Array<{ name: string; reads?: string[]; domains?: string[] }>;
  runnable: unknown[];
  [field: string]: unknown;
}

/** A host name as strut's public view takes one (`src/public-surface.ts`). */
const PUBLIC_HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const seededRecord = (): FakeAppRecord => ({ versions: { v1: { createdAt: "2026-11-05T12:00:00.000Z", source: "seed" } }, releases: [], warnings: [] });
const versionNumber = (v: string) => Number(v.replace(/^v/, "")) || 0;

/** One provider key as bifrost stores it: a plain value, or a slot read from an env variable. */
export interface FakeKey {
  id: string;
  name: string;
  value: string | { value: string; ref: string; type: "env" };
  models: string[];
  weight: number;
  /** As written: `{ workload_identity: { federation_rule_id, … } }`, plain strings. */
  anthropic_key_config?: { workload_identity?: Record<string, any> };
  status?: string;
  description?: string;
}

/** The public key set the fake gateway publishes as its issuer's (a real P-256 key's, never used to sign here). */
export const FAKE_JWKS = {
  keys: [
    {
      kty: "EC",
      crv: "P-256",
      x: "apa4hQBDBHA0tuFPhM_syCtvuKlqcw6IYBwCx1wQ4WM",
      y: "LuOxnNFMeBunbzdjRJaatihHrAA0u8x3yOotQPraGSQ",
      use: "sig",
      alg: "ES256",
      kid: "Kk0NX1iaH4MWcLbe0mHm_EjkwxZHPj6_XzlJSMJcP_c",
    },
  ],
};

/** strut's `GET /llm/models` (aieo's aliases, strut src/llm.ts `listModelOptions`). */
export const FAKE_MODEL_CATALOG = {
  default: "google/gemini-4-neon",
  models: [
    { provider: "anthropic", alias: "sonnet", modelId: "claude-sonnet-5-5", name: "anthropic/claude-sonnet-5-5", default: true, available: false },
    { provider: "anthropic", alias: "opus", modelId: "claude-opus-5-5", name: "anthropic/claude-opus-5-5", default: false, available: false },
    { provider: "google", alias: "neon", modelId: "gemini-4-neon", name: "google/gemini-4-neon", default: true, available: false },
    { provider: "openai", alias: "gpt", modelId: "gpt-5.6-luna", name: "openai/gpt-5.6-luna", default: true, available: false },
    { provider: "openrouter", alias: "kimi", modelId: "moonshotai/kimi-k3", name: "openrouter/moonshotai/kimi-k3", default: true, available: false },
    { provider: "maple", alias: "maple", modelId: "gemma4-31b", name: "maple/gemma4-31b", default: true, available: false, pricing: { inputTokenPrice: 0.8, outputTokenPrice: 2 } },
    { provider: "maple", modelId: "gpt-oss-120b", name: "maple/gpt-oss-120b", default: false, available: false, pricing: { inputTokenPrice: 0.3, outputTokenPrice: 1.2 } },
    { provider: "numes", alias: "numes", modelId: "z-ai/glm-5.3", name: "numes/z-ai/glm-5.3", default: true, available: false, pricing: { inputTokenPrice: 0, outputTokenPrice: 0 } },
    // A provider strut knows that the gateway holds only once an admin adds it ("Add a provider").
    { provider: "tinker", modelId: "thinkingmachines/Inkling-2-Mini:peft:262144:serving", name: "tinker/thinkingmachines/Inkling-2-Mini:peft:262144:serving", default: true, available: false },
  ],
  keyNames: { anthropic: "ANTHROPIC_API_KEY" },
};

/** What bifrost's GET shows of a key: a masked preview, never the value. */
/** Bifrost's reading of a secret it holds: `{ value, type }`, unmasked for the federation's IDs. */
const plainSecret = (v: unknown) => ({ value: typeof v === "string" ? v : "", type: "plain_text" });

const redactKey = (k: FakeKey) => ({
  ...k,
  value:
    typeof k.value === "string"
      ? k.value
        ? `${k.value.slice(0, 3)}****${k.value.slice(-4)}`
        : plainSecret("")
      : { ...k.value, value: k.value.value ? "****" : "" },
  ...(k.anthropic_key_config?.workload_identity
    ? {
        anthropic_key_config: {
          workload_identity: Object.fromEntries(
            Object.entries(k.anthropic_key_config.workload_identity).map(([f, v]) =>
              f === "identity_source" ? [f, { ...v, path: plainSecret(v?.path) }] : [f, plainSecret(v)],
            ),
          ),
        },
      }
    : {}),
});

/**
 * Bifrost's checks on a key it is given (handlers/provider_keys.go, core
 * schemas AnthropicWorkloadIdentityConfig.Validate): a value, or Anthropic's
 * federation with its three IDs. Undefined when the key is fine.
 */
function keyProblem(provider: string, body: any): string | undefined {
  const wi = body?.anthropic_key_config?.workload_identity;
  if (wi && provider === "anthropic") {
    for (const f of ["federation_rule_id", "organization_id", "service_account_id"]) {
      if (typeof wi[f] !== "string" || !wi[f]) return `anthropic_key_config.workload_identity.${f} is required`;
    }
    return undefined;
  }
  return typeof body?.value !== "string" || !body.value ? "Key value must not be empty" : undefined;
}

/** One logged model call. */
export interface FakeCall {
  ts: string;
  user_id: string;
  provider: string;
  model: string;
  cost: number;
  prompt_tokens: number;
  completion_tokens: number;
}

const WINDOW_MS: Record<string, number> = { "24h": 864e5, "7d": 7 * 864e5, "30d": 30 * 864e5, "90d": 90 * 864e5 };

/** The gateway's rollups over its logged calls (`/_plugin/spend/*`, `/_plugin/histogram/*`). */
function rollup(calls: FakeCall[], path: string, url: URL) {
  const window = url.searchParams.get("window") ?? "24h";
  const since = Date.now() - (WINDOW_MS[window] ?? 864e5);
  const rows = calls.filter((c) => Date.parse(c.ts) >= since);
  const group = (key: (c: FakeCall) => string) => {
    const out = new Map<string, FakeCall[]>();
    for (const c of rows) out.set(key(c), [...(out.get(key(c)) ?? []), c]);
    return [...out];
  };
  const sum = (cs: FakeCall[]) => ({
    total_cost: cs.reduce((a, c) => a + c.cost, 0),
    total_tokens: cs.reduce((a, c) => a + c.prompt_tokens + c.completion_tokens, 0),
    request_count: cs.length,
  });
  if (path === "/_plugin/spend/by-user") {
    return { window, results: group((c) => c.user_id).map(([user_id, cs]) => ({ user_id, user_name: user_id, ...sum(cs) })) };
  }
  if (path === "/_plugin/spend/by-model") {
    const results = group((c) => JSON.stringify([c.provider, c.model])).map(([k, cs]) => {
      const [provider, model] = JSON.parse(k) as [string, string];
      return { provider, model, ...sum(cs) };
    });
    return { window, results };
  }
  const size = url.searchParams.get("bucket") === "1h" ? 3600 : 86400;
  const bucket = (c: FakeCall) => new Date(Math.floor(Date.parse(c.ts) / (size * 1000)) * size * 1000).toISOString();
  const points = group(bucket).map(([ts, cs]) =>
    path === "/_plugin/histogram/cost"
      ? { ts, cost: sum(cs).total_cost }
      : {
          ts,
          prompt_tokens: cs.reduce((a, c) => a + c.prompt_tokens, 0),
          completion_tokens: cs.reduce((a, c) => a + c.completion_tokens, 0),
          total_tokens: sum(cs).total_tokens,
        },
  );
  return { bucket_size_seconds: size, dimension: "agent-name", series: rows.length ? [{ dimension_value: "strut-agent", points }] : [] };
}

/** A custom provider bifrost holds (`POST /api/providers`). */
export interface FakeCustomProvider {
  base_url: string;
  allow_private_network?: boolean;
  base_provider_type: string;
}

export interface FakeState {
  /** Each provider's keys. Starts as the baked config.json's one empty env slot per provider. */
  providerKeys: Map<string, FakeKey[]>;
  /** The custom providers an admin added, by name. Their keys are in providerKeys. */
  customProviders: Map<string, FakeCustomProvider>;
  /** Each built-in's network settings (`GET`/`PUT /api/providers/:p`): no `base_url` until one is set. */
  providerNetwork: Map<string, Record<string, unknown>>;
  /** The gateway's runtime price table (`PUT /_plugin/pricing`). Null: the gateway predates the route (404). */
  pricing: Record<string, unknown> | null;
  /** The dashboard tickets minted (`POST /_plugin/auth/ticket`), oldest first. */
  dashboardTickets: string[];
  /** The gateway's client config (`GET /api/config`'s `client_config`). */
  clientConfig: Record<string, unknown>;
  /** The issuer a mothership gateway publishes (`BIFROST_IDENTITY_ISSUER`); null: an older gateway, which publishes none (404). */
  issuer: string | null;
  /** Anthropic has not read the gateway's key set yet, as for a new box's first minute: it refuses a federated key's exchange. */
  keySetUnread: boolean;
  /** strut's deployment secret store (`PUT /secrets/:name`). */
  deploymentSecrets: Map<string, string>;
  /** Strut's peer records (`PUT /peers/:id`), the other struts it may call, with the box's token for each, or none. */
  peers: Map<string, { id: string; baseUrl: string; token?: string; label?: string; description?: string }>;
  /** People's own tokens for a peer (`PUT /peers/:id/people/:actor`), by `<id>/<actor>`. */
  peerPeople: Map<string, string>;
  /** Each person token strut minted (`POST /peers/tokens`): whom it stands for, until when (ms). Strut keeps none; the fake does, to check. */
  personTokens: Map<string, { actor: string; exp: number }>;
  /** Names strut has a value for in its environment, which `GET /secrets` never lists: what compose hands it, as a box's `PODS_URL` and `PODS_TOKEN`. */
  strutEnv: Set<string>;
  /** Set to answer `GET /packages` as a strut from before stakwork/strut#829: no `missing`. */
  packagesOmitMissing: boolean;
  /** What each linked Stadeum keeps on its latest, by strut's peer id: what Find lists of it and a subscription through it installs. */
  peerCatalogs: Map<string, FakeRelease[]>;
  /** What is edited, made or set aside here, by package (strut `PackageChange`): the full `GET /packages` says it, never the light one. */
  changesHere: Map<string, Array<{ kind: string; name: string; change: "edited" | "new" | "set-aside"; locked?: true; replaces?: true }>>;
  /** Each linked Stadeum's own answer to a Commit… sent there: what it does with a change, or that it isn't answering. Absent: takes none ("off"). */
  peerSettings: Map<string, { membersPush?: "off" | "review" | "on"; down?: boolean }>;
  /** The commit message an agent saved for a package's edits (`package/commit-message`): a Commit… starts from it, and spends it. */
  commitMessages: Map<string, string>;
  /** Each `POST /packages/:publisher/:name/commit` as it came: who, and the body. */
  commits: Array<{ package: string; actor?: string; body: unknown }>;
  /** The declared images that answer on strut's network (`requires.images` by name): the rest are `missing.images`. */
  imagesAnswering: Set<string>;
  customers: Array<{
    id: string;
    name: string;
    created_at: string;
    budget?: { max_limit: number; reset_duration: string; last_reset?: string };
  }>;
  /** Model calls the gateway logged: what its spend rollups and each customer's budget usage sum. `user_id` is the actor (= customer name). */
  calls: FakeCall[];
  vks: Array<{
    id: string;
    name: string;
    description?: string;
    value: string;
    customer_id: string;
    created_at: string;
    expires_at?: string;
    budgets?: Array<{ max_limit: number; reset_duration: string }>;
    provider_configs: unknown[];
  }>;
  trust: Map<string, { org_id: string; pubkey: string; issuer_url: string; revocation_poll_seconds: number }>;
  /** The formats the gateway says it takes (`tokens` in its trust status); null: one from before Baklava, which says nothing. */
  tokens: string[] | null;
  realmId: string;
  /** Each person's cutoff (`PUT /_plugin/revoke/user/:user_id`), in whole seconds as the gateway keeps it. */
  cutoffs: Map<string, string>;
  agents: unknown[];
  /** The formats strut says it takes (`GET /llm/mothership`); null: one from before Baklava, which names none, reports no `layers` and refuses a Baklava token. */
  strutTakes: string[] | null;
  /** `v` is the version strut reports; set it to 1 (or delete it) to stand in for a copy minted before v2. `macaroon` is the token itself. */
  delegations: Map<
    string,
    { actor: string; exp: string; delegationId: string; apiKey: string; baseUrl: string; macaroon: string; v?: number; layers?: DelegationLayer[] }
  >;
  secrets: Map<string, string>;
  /** What came beside a person's secret that expires (`<actor>/<NAME>`): its lifetime, its refresh token, its provider. */
  secretRefresh: Map<string, { expires_in: number; refresh_token: string; provider: string }>;
  /** `GET /apps`, in strut's order (by name). Starts as SEEDED_APPS. */
  apps: FakeApp[];
  /** Each app's versions, releases and warnings, by name. */
  appRecords: Map<string, FakeAppRecord>;
  /** Set to make the next `PUT /apps/:name/active { release }` a 409 with this message. */
  refuseRelease: string | null;
  /** `GET /public-view`'s record (strut §17.1): `PUT` replaces it whole, holding an app it adds that follows latest. */
  publicView: FakePublicView;
  /** `GET /brand`'s record, as strut keeps it (normalized). */
  brand: StrutBrand;
  /** The indexes strut can reach, by key: where each card is served and what it lists. Following one by another key or address reads no card. */
  indexes: Map<string, FakeIndex>;
  /** `GET /packages/indexes`: the indexes strut follows, in order. Starts empty, as strut's default does. */
  followed: Array<{ id: string; key: string; urls: string[]; label?: string }>;
  /** `GET /packages`: what is installed, with the release it came from, and its source when not the release's catalog (`git+…`, `subscription:<id>`). */
  installed: Array<{ release: FakeRelease; door: "install" | "distro" | "repo"; actor?: string; source?: { ref: string }; commit?: string; modified: string[] }>;
  /** The git repositories strut can read, by address: `git+` installs and subscriptions, and the remotes a repo opened here pushes to. */
  repos: Map<string, FakeRepo>;
  /** `GET /packages/repos/forks`: a repository's forks on GitHub, by its address, lower-cased, and whether a person with a GitHub token can push to each. */
  forks: Map<string, Array<{ name: string; url: string; push: boolean }>>;
  /** `GET /packages/repos`: each package opened here as a repo, and what was changed here since its commit (a test edits these). */
  opened: FakeOpened[];
  /** Set to make every pull stop on a conflict in these files; cleared, the next pull finishes the merge. */
  pullConflict: string[] | null;
  /** Each push a Commit made: the package, the branch, the message, who, and the pull request's number. */
  pushes: Array<{ package: string; branch: string; message: string; actor?: string; pr?: number }>;
  /** `GET /automations`: what strut runs on a schedule. `setBy` is on the workflows strut ships alone. */
  schedules: Array<{ workflow: string; enabled: boolean; setBy?: "strut" | "person"; package?: string }>;
  /** Each workflow's owner, whom its schedules run as and bill (`PUT /workflows/:name/owner`). */
  workflowOwners: Map<string, string>;
  /** `GET /publisher`: the box as a publisher; null before strut has a key (404). */
  publisher: FakePublisher | null;
  /** The box's own catalog, what its channels hold, and the pushes people's desktops sent it (`strut-pushes.ts`). */
  team: FakeTeam;
  /** The last answer each index gave a listing request, by the followed index's id (`listings.json`). */
  listingRecords: Record<string, FakeListingRecord>;
  /** Each `POST /publisher/listings` and `DELETE` as it came: who, and the body (the index for a DELETE). */
  listingAsks: Array<{ actor?: string; body: unknown }>;
  /** `GET /packages/subscriptions`: each git branch strut follows, whose it is, and its last read; a bundle's parts on it. */
  subscriptions: FakeSubscription[];
  /** Each `PUT /packages/subscriptions/:id` as it came: the actor beside the key, and the body. */
  subscriptionPuts: Array<{ id: string; actor?: string; body: unknown }>;
  /** Set to refuse the next package install or uninstall with this status and `error`. */
  refusePackage: { status: number; error: string } | null;
  /** How long a package install takes, in ms: its record walks strut's phases over that time. 0: ended at the first read. */
  installMs: number;
  /** Every install asked for, oldest first: `GET /packages/installs[/:id]` reads them as they stand now. */
  installs: FakeInstall[];
  /** Set to answer an install as a strut from before `wait` (stakwork/strut#588): 201 once done, whatever `wait` says. */
  installWaits: boolean;
  /** Sign-in tickets strut minted: who each signs in, as what, by what name, until when, whether spent. */
  tickets: Map<string, { actor: string; role: "admin" | "member"; name?: string; exp: number; used: boolean }>;
  /** The accounts linked to people (strut's `people.db` `accounts`), by `<kind>:<key>`: one person each, and the link as strut lists it. */
  accounts: Map<string, { actor: string; role?: "admin" | "member"; link: AccountLink }>;
  /** Link challenges strut minted (`POST /people/accounts/challenge`): whom each names, the role the host sent (none: strut's member), until when (ms), whether Peel spent it. */
  linkChallenges: Map<string, { actor: string; role?: "admin" | "member"; exp: number; used: boolean }>;
  /** Set to answer `/people/accounts` as a strut from before stakwork/strut#1139: 404. */
  accountsMissing: boolean;
  /** Set to make strut's /health report a drain. */
  drain: { since: string; reason: string; idle: boolean } | null;
  requests: string[];
  /** Flip to simulate an outage of one service. */
  down: { bifrost: boolean; strut: boolean; neo4j: boolean };
  /** How long after it loads the framed app page posts `strut:ready` (ms), as strut's does once the app has started: a slow app, to a host. */
  readyAfter: number;
  /**
   * `POST /voice/calls`: the LiveKit server its tokens are for (null: strut
   * has no voice service, a 503), a refusal to give instead (a 402 with
   * `{ error, balance, minimum }`, say), a voice service to hand calls to
   * instead, as strut does with STRUT_VOICE_URL and STRUT_VOICE_TOKEN, and
   * each call answered here: whose and which room, never its key.
   */
  voice: {
    livekit: FakeLivekit | null;
    refuse: { status: number; body: unknown } | null;
    forward: { url: string; token: string } | null;
    calls: Array<{ actor: string; room: string }>;
  };
  /**
   * GitHub: the App, the account that authorizes it, each code given (one
   * use, ten minutes, bound to its client and `redirect_uri`), each token
   * that works, and each refresh token an App with expiry on gave, with the
   * token it came with. Using one ends both.
   * `omit` leaves fields out of the token URL's answer; `down` answers it
   * with a 503 page.
   */
  github: {
    app: FakeGithubApp;
    login: string;
    codes: Map<string, { clientId: string; redirectUri?: string; exp: number; used: boolean }>;
    tokens: string[];
    refreshTokens: Map<string, { token: string; used: boolean }>;
    omit: Array<"expires_in" | "refresh_token">;
    down: boolean;
  };
  /**
   * Google: the client, the account that consents, each code given (one
   * use, bound to its client, `redirect_uri` and whether it asked for
   * offline access), each access token given, and each refresh token with
   * whether it still works. `omit` leaves fields out of the token URL's
   * answer; `rotate` sends a new refresh token on a refresh, as Microsoft
   * does and Google doesn't; `down` answers the token URL with a 503 page.
   */
  google: {
    client: FakeGoogleClient;
    email: string;
    codes: Map<string, { clientId: string; redirectUri: string; offline: boolean; scope: string; exp: number; used: boolean }>;
    tokens: string[];
    refreshTokens: Map<string, { clientId: string; scope: string; revoked: boolean }>;
    omit: Array<"expires_in" | "refresh_token">;
    rotate: boolean;
    down: boolean;
  };
  /**
   * A host's connect service: the boxes it knows, by id, and what it sealed
   * for one, by the string the box holds: a provider's code, with its
   * connect's PKCE challenge, or a refresh token. `down` answers everything
   * with a 503.
   */
  service: {
    boxes: Map<string, FakeServiceBox>;
    sealed: Map<string, { box: string; provider: string; challenge?: string; value: string }>;
    down: boolean;
  };
}

/** One phase of a fake install, as strut reports it. */
interface FakeStep {
  phase: string;
  package?: string;
  total?: number;
}

/** What a fake install will do: the 201's body, or the refusal; its phases; its writes. */
type FakePlan = ({ status: 201; result: unknown; error?: never } | { status: number; error: string; result?: never }) & {
  steps: FakeStep[];
  commit?: () => void;
};

/**
 * A subscription (strut `src/packages/subscriptions.ts`): to a git branch
 * (`ref`), a linked Stadeum's package (`peer`, `package`, `channel`), or
 * the box's own (`here`, `package`); its record and what its last read left.
 */
export interface FakeSubscription {
  id: string;
  ref?: string;
  peer?: string;
  package?: string;
  channel?: string;
  here?: true;
  /** Releases this box sent home and hasn't applied yet. */
  pushed?: string[];
  actor?: string;
  applied?: {
    ref?: string;
    commit?: string;
    digest: string;
    at: string;
    packages: Array<{ package: string; version: string; digest: string }>;
    bundle?: { package: string; version: string; refs: string[] };
  };
  checkedAt?: string;
  error?: string;
  waiting?: { secrets: string[] };
  held?: Array<{ package: string; by: string }>;
  warnings: string[];
  /** A bundle's: what each part's last read left (strut keeps a file each), never listed beside it. */
  parts?: FakeSubscription[];
}

/** The box as a publisher (strut `PublisherInfo`). */
export interface FakePublisher {
  key: string;
  name?: string;
  public?: string;
  publicChannels: string[];
  /** What a member's push does here; absent: off. */
  membersPush?: "review" | "on";
}

/** The last answer an index gave (strut `ListingRecord`). */
export interface FakeListingRecord {
  index: string;
  indexKey: string;
  prefix: string;
  base?: string;
  description?: string;
  url?: string;
  live?: boolean;
  repos?: Record<string, string>;
  status: "listed" | "pending" | "removed" | "refused" | "error";
  reason?: string;
  at: string;
}

/** A package opened here as a repo (strut `RepoRecord` and `RepoView`), and the fake's own reading of its working copy. */
export interface FakeOpened {
  package: string;
  version?: string;
  url: string;
  branch: string;
  path?: string;
  ref: string;
  /** The commit last installed. */
  commit: string;
  digest: string;
  openedAt: string;
  by?: string;
  added: Array<{ kind: "workflow" | "step" | "app" | "concept"; name: string }>;
  forked: Array<{ kind: "workflow" | "step" | "app" | "concept"; name: string }>;
  deleted: Array<{ kind: "workflow" | "step" | "app" | "concept"; name: string }>;
  conflict?: string[];
  merge?: string;
  /** The commit message an agent saved for the edits (a test sets it); a Commit, or a Pull that commits the edits, drops it. */
  message?: string;
  /** The remote branch's commit the working copy has: a straight push needs the branch still there. */
  base: string;
  /** Commits made here that no push has taken yet (a pull's, a push refused). */
  unpushed: boolean;
}

/** A fake install's record: when it started and how long it takes. */
export interface FakeInstall {
  id: string;
  ref: string;
  /** A person's install, or the distro's (a subscription's sync). */
  door?: "install" | "distro";
  actor?: string;
  startedAt: number;
  ms: number;
  steps: FakeStep[];
  plan: FakePlan;
  ended: boolean;
}

export async function startFakeStack(opts: FakeStackOptions = {}, port = 0) {
  const token = opts.token ?? "fake-shared-token";
  const adminUser = opts.adminUser ?? "admin";
  const adminPass = opts.adminPass ?? "fake-admin-pass";
  const providers = opts.providers ?? ["anthropic", "openai"];
  const basic = `Basic ${Buffer.from(`${adminUser}:${adminPass}`).toString("base64")}`;

  const state: FakeState = {
    providerKeys: new Map(
      providers.map((p) => [p, [{ id: randomUUID(), name: `${p}-key-1`, value: { value: "", ref: `env.${p.toUpperCase()}_API_KEY`, type: "env" as const }, models: ["*"], weight: 1 }]]),
    ),
    customProviders: new Map(),
    providerNetwork: new Map(
      providers.map((p) => [p, { default_request_timeout_in_seconds: 30, max_retries: 0, retry_backoff_initial: 500, retry_backoff_max: 5000 }]),
    ),
    pricing: {},
    dashboardTickets: [],
    clientConfig: { log_retention_days: 365, enable_logging: true, disable_content_logging: false, drop_excess_requests: false },
    issuer: "http://mothership.fake.localhost",
    keySetUnread: false,
    deploymentSecrets: new Map(),
    peers: new Map(),
    peerPeople: new Map(),
    personTokens: new Map(),
    strutEnv: new Set(),
    packagesOmitMissing: false,
    peerCatalogs: new Map(),
    changesHere: new Map(),
    peerSettings: new Map(),
    commitMessages: new Map(),
    commits: [],
    imagesAnswering: new Set(),
    customers: [],
    calls: [],
    vks: [],
    trust: new Map(),
    tokens: ["v2"],
    realmId: "",
    cutoffs: new Map(),
    agents: [],
    strutTakes: ["v1", "v2", "baklava"],
    delegations: new Map(),
    secrets: new Map(),
    secretRefresh: new Map(),
    apps: SEEDED_APPS.map((a) => ({ ...a })),
    appRecords: new Map(SEEDED_APPS.map((a) => [a.name, seededRecord()])),
    refuseRelease: null,
    publicView: { concepts: [], workflows: [], steps: [], types: [], apps: [], runnable: [] },
    brand: {},
    indexes: fakeIndexes(),
    followed: [],
    installed: [],
    repos: fakeRepos(),
    forks: new Map(),
    opened: [],
    pullConflict: null,
    pushes: [],
    schedules: [],
    workflowOwners: new Map(),
    publisher: null,
    team: freshTeam(),
    listingRecords: {},
    listingAsks: [],
    subscriptions: [],
    subscriptionPuts: [],
    refusePackage: null,
    installMs: 0,
    installs: [],
    installWaits: false,
    tickets: new Map(),
    accounts: new Map(),
    linkChallenges: new Map(),
    accountsMissing: false,
    drain: null,
    requests: [],
    down: { bifrost: false, strut: false, neo4j: false },
    readyAfter: 0,
    voice: { livekit: opts.livekit ?? DEV_LIVEKIT, refuse: null, forward: null, calls: [] },
    github: { app: { ...FAKE_GITHUB_APP, ...opts.github }, login: "octocat", codes: new Map(), tokens: [], refreshTokens: new Map(), omit: [], down: false },
    google: {
      client: { ...FAKE_GOOGLE_CLIENT, ...opts.google },
      email: "ada@acme.example.com",
      codes: new Map(),
      tokens: [],
      refreshTokens: new Map(),
      omit: [],
      rotate: false,
      down: false,
    },
    service: { boxes: new Map(), sealed: new Map(), down: false },
  };
  const box = { ...FAKE_SERVICE_BOX, ...opts.service };
  state.service.boxes.set(box.id, box);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    state.requests.push(`${req.method} ${url.pathname}`);
    const raw = await readBody(req);
    const body = parseJson(raw);
    try {
      if (url.pathname.startsWith("/github/")) return github(req, res, url.pathname.slice("/github".length), url, raw);
      if (url.pathname.startsWith("/google/")) return google(req, res, url.pathname.slice("/google".length), url, raw);
      if (url.pathname.startsWith("/service/")) return await service(req, res, url.pathname.slice("/service".length), url, raw);
      if (url.pathname.startsWith("/bifrost/")) {
        if (state.down.bifrost) return send(res, 503, { error: "down" });
        return bifrost(req, res, url.pathname.slice("/bifrost".length), url, body);
      }
      if (url.pathname.startsWith("/strut/")) {
        if (state.down.strut) return send(res, 503, { error: "down" });
        return strut(req, res, url.pathname.slice("/strut".length), url, body);
      }
      if (url.pathname === "/neo4j/" || url.pathname === "/neo4j") {
        if (state.down.neo4j) return send(res, 503, { error: "down" });
        return send(res, 200, { bolt_direct: "bolt://neo4j:7687", neo4j_version: "5.26.32", neo4j_edition: "community" });
      }
      send(res, 404, { error: "not found" });
    } catch (err) {
      send(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  function bifrost(req: IncomingMessage, res: ServerResponse, path: string, url: URL, body: any) {
    const m = req.method;
    // The issuer's documents (mothership wrapper/identity.go): public, no auth.
    if (path === "/.well-known/openid-configuration" || path === "/.well-known/mothership-jwks.json") {
      if (!state.issuer) return send(res, 404, { error: "not found" });
      if (path === "/.well-known/mothership-jwks.json") return send(res, 200, FAKE_JWKS);
      return send(res, 200, {
        issuer: state.issuer,
        jwks_uri: `${state.issuer}/.well-known/mothership-jwks.json`,
        response_types_supported: ["id_token"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["ES256"],
      });
    }
    if (path.startsWith("/_plugin/")) {
      if (req.headers.authorization !== `Bearer ${token}`) return send(res, 401, "unauthorized");
      if (path === "/_plugin/admin-credentials") return send(res, 200, { admin_username: adminUser, admin_password: adminPass });
      if (path === "/_plugin/auth/ticket" && m === "POST") {
        const ticket = randomUUID();
        state.dashboardTickets.push(ticket);
        return send(res, 200, { ticket, expires_in: 30 });
      }
      if (path === "/_plugin/trust/status" && m === "GET") {
        return send(res, 200, {
          claimed: state.trust.size > 0,
          org_count: state.trust.size,
          orgs: [...state.trust.keys()],
          seed_source: state.trust.size ? "api" : "",
          last_modified: new Date().toISOString(),
          ...(state.realmId ? { realm_id: state.realmId } : {}),
          ...(state.tokens ? { tokens: state.tokens } : {}),
        });
      }
      if (path === "/_plugin/trust/realm_id" && m === "PUT") {
        state.realmId = body.realm_id;
        return send(res, 200, { ok: true, realm_id: state.realmId });
      }
      if (path === "/_plugin/trust" && m === "POST") {
        if (!/^0[23][0-9a-f]{64}$/.test(body.pubkey)) return send(res, 400, "bad pubkey");
        state.trust.set(body.org_id, body);
        return send(res, 200, { ok: true, org_id: body.org_id });
      }
      if (path.startsWith("/_plugin/trust/") && m === "GET") {
        const row = state.trust.get(decodeURIComponent(path.slice("/_plugin/trust/".length)));
        return row ? send(res, 200, row) : send(res, 404, "not found");
      }
      if (path.startsWith("/_plugin/revoke/user/") && m === "PUT") {
        const userId = decodeURIComponent(path.slice("/_plugin/revoke/user/".length));
        const at = body?.before === undefined ? Date.now() : Date.parse(body.before);
        if (Number.isNaN(at)) return send(res, 400, "before must be RFC3339");
        const before = new Date(at).toISOString().replace(/\.\d+Z$/, "Z");
        state.cutoffs.set(userId, before);
        return send(res, 200, { user_id: userId, before });
      }
      if (path === "/_plugin/pricing") {
        if (state.pricing === null) return send(res, 404, "not found");
        if (m === "PUT") {
          if (!body || typeof body !== "object" || Array.isArray(body)) return send(res, 400, { error: "body must be an object" });
          state.pricing = body;
          return send(res, 200, { ok: true, rows: Object.keys(body).length });
        }
        return send(res, 200, state.pricing);
      }
      if (m === "GET" && (path.startsWith("/_plugin/spend/") || path.startsWith("/_plugin/histogram/"))) {
        return send(res, 200, rollup(state.calls, path, url));
      }
      if (path === "/_plugin/agents" && m === "POST") {
        state.agents = body.agents;
        return send(res, 200, { written: { agents: body.agents.length, prompts: 0, tools: 0, skills: 0 } });
      }
      return send(res, 404, "not found");
    }
    if (path.startsWith("/api/")) {
      if (req.headers.authorization !== basic) return send(res, 401, { error: "unauthorized" });
      const listed = () => [
        ...providers.map((name) => ({ name })),
        ...[...state.customProviders].map(([name, c]) => ({
          name,
          network_config: { base_url: c.base_url, ...(c.allow_private_network ? { allow_private_network: true } : {}) },
          custom_provider_config: { base_provider_type: c.base_provider_type },
        })),
      ];
      if (path === "/api/providers" && m === "GET") return send(res, 200, { providers: listed(), total: listed().length });
      if (path === "/api/providers" && m === "POST") {
        // Bifrost's create payload has no `keys`: a key sent here is dropped, without an error.
        const name = body?.provider;
        const cpc = body?.custom_provider_config;
        if (!name) return send(res, 400, { error: "Missing provider" });
        if (cpc && providers.concat(["gemini", "mistral", "groq"]).includes(name)) return send(res, 400, { error: "Custom provider cannot be same as a standard provider" });
        if (!cpc?.base_provider_type) return send(res, 400, { error: "BaseProviderType is required when CustomProviderConfig is provided" });
        const url = body?.network_config?.base_url ?? "";
        const host = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
        if (!host) return send(res, 400, { error: "Invalid base URL" });
        if (!host.includes(".") && !body.network_config.allow_private_network) return send(res, 400, { error: "Invalid base URL: private network address" });
        if (state.customProviders.has(name) || state.providerKeys.has(name)) return send(res, 409, { error: `Provider ${name} already exists` });
        state.customProviders.set(name, { base_url: url, allow_private_network: body.network_config.allow_private_network, base_provider_type: cpc.base_provider_type });
        state.providerKeys.set(name, []);
        return send(res, 200, { name });
      }
      const one = path.match(/^\/api\/providers\/([^/]+)$/);
      if (one) {
        const name = decodeURIComponent(one[1]!);
        const c = state.customProviders.get(name);
        if (!c && !providers.includes(name)) return send(res, 404, { error: `Provider not found: ${name}` });
        if (m === "DELETE") {
          state.customProviders.delete(name);
          state.providerKeys.delete(name);
          return send(res, 200, { message: "deleted" });
        }
        if (m === "PUT" && c) {
          // Bifrost refuses a custom provider's update without its config (lib.ValidateCustomProviderUpdate).
          if (!body?.custom_provider_config?.base_provider_type) return send(res, 400, { error: "Invalid custom provider config" });
          const nc = body?.network_config ?? {};
          const host = (() => { try { return new URL(nc.base_url).hostname; } catch { return ""; } })();
          if (!host) return send(res, 400, { error: "Invalid base URL" });
          if (!host.includes(".") && !nc.allow_private_network) return send(res, 400, { error: "Invalid base URL: private network address" });
          state.customProviders.set(name, { ...c, base_url: nc.base_url, allow_private_network: nc.allow_private_network });
          return send(res, 200, { name, network_config: nc });
        }
        const net = state.providerNetwork.get(name);
        if (m === "PUT" && net) {
          // Bifrost replaces the network settings with the body's, and refuses a private address without leave.
          const nc = body?.network_config;
          if (!nc || typeof nc !== "object") return send(res, 400, { error: "Invalid request payload" });
          const host = nc.base_url ? (() => { try { return new URL(nc.base_url).hostname; } catch { return ""; } })() : ".";
          if (!host) return send(res, 400, { error: "Invalid base URL" });
          if (!host.includes(".") && !nc.allow_private_network) return send(res, 400, { error: "Invalid base URL: private network address" });
          state.providerNetwork.set(name, nc);
          return send(res, 200, { name, network_config: nc });
        }
        if (net) return send(res, 200, { name, network_config: net, concurrency_and_buffer_size: { concurrency: 1000, buffer_size: 5000 } });
        return send(res, 200, listed().find((p) => p.name === name));
      }
      const keys = path.match(/^\/api\/providers\/([^/]+)\/keys(?:\/([^/]+))?(\/refresh-models)?$/);
      if (keys) return providerKeyRoute(res, m ?? "GET", decodeURIComponent(keys[1]!), keys[2] ? decodeURIComponent(keys[2]) : undefined, !!keys[3], body);
      if (path === "/api/config" && m === "GET") return send(res, 200, { client_config: state.clientConfig, framework_config: {}, auth_config: {} });
      if (path === "/api/config" && m === "PUT") {
        const cc = body?.client_config;
        if (!cc || typeof cc !== "object") return send(res, 400, { error: "Invalid request payload" });
        if (!(cc.log_retention_days >= 1)) return send(res, 400, { error: "log_retention_days must be at least 1" });
        state.clientConfig = cc;
        return send(res, 200, { status: "success" });
      }
      if (path === "/api/governance/customers" && m === "GET") {
        const q = url.searchParams.get("search") ?? "";
        // Reads return `budgets[]`, with what each budget has counted: its customer's calls since its last reset.
        const customers = state.customers
          .filter((c) => c.name.includes(q))
          .map(({ budget, ...c }) => ({
            ...c,
            budgets: budget
              ? [
                  {
                    ...budget,
                    current_usage: state.calls
                      .filter((k) => k.user_id === c.name && k.ts >= (budget.last_reset ?? ""))
                      .reduce((a, k) => a + k.cost, 0),
                  },
                ]
              : [],
          }));
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const page = customers.slice(offset, offset + limit);
        return send(res, 200, { customers: page, count: page.length, total_count: customers.length, limit, offset });
      }

      if (path.startsWith("/api/governance/customers/") && m === "PUT") {
        const customer = state.customers.find((c) => c.id === decodeURIComponent(path.slice("/api/governance/customers/".length)));
        if (!customer) return send(res, 404, { error: "customer not found" });
        // bifrost keeps the budget's id, its usage and its last reset.
        if (body.budget) customer.budget = { ...customer.budget, ...body.budget };
        return send(res, 200, { message: "updated", customer });
      }
      if (path === "/api/governance/customers" && m === "POST") {
        if (state.customers.some((c) => c.name === body.name)) return send(res, 400, { error: "duplicate key value" });
        const customer = { id: randomUUID(), name: body.name, created_at: new Date().toISOString(), budget: body.budget, rate_limit: body.rate_limit };
        state.customers.push(customer);
        return send(res, 200, { message: "created", customer });
      }
      if (path === "/api/governance/virtual-keys" && m === "GET") {
        const q = url.searchParams.get("search") ?? "";
        const cid = url.searchParams.get("customer_id");
        // Oldest first, a page of at most 100 (bifrost's ClampPaginationParams).
        const all = state.vks.filter((v) => v.name.includes(q) && (!cid || v.customer_id === cid));
        const limit = Math.min(Number(url.searchParams.get("limit") ?? 25) || 25, 100);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const virtual_keys = all.slice(offset, offset + limit);
        return send(res, 200, { virtual_keys, count: virtual_keys.length, total_count: all.length, limit, offset });
      }
      if (path === "/api/governance/virtual-keys" && m === "POST") {
        for (const pc of body.provider_configs) {
          if (!providers.includes(pc.provider) && !state.customProviders.has(pc.provider)) return send(res, 400, { error: `provider ${pc.provider} not configured` });
          if (JSON.stringify(pc.key_ids) !== '["*"]') return send(res, 400, { error: "key_ids must be [\"*\"] here" });
        }
        if (state.vks.some((v) => v.name === body.name)) return send(res, 400, { error: "duplicate key value violates unique constraint" });
        if (body.expires_at !== undefined && !(Date.parse(body.expires_at) > Date.now())) return send(res, 400, { error: "expires_at must be a future timestamp" });
        const vk = {
          id: randomUUID(),
          name: body.name,
          description: body.description,
          value: `sk-bf-${randomUUID()}`,
          customer_id: body.customer_id,
          created_at: new Date().toISOString(),
          ...(body.expires_at ? { expires_at: new Date(body.expires_at).toISOString() } : {}),
          ...(body.budgets ? { budgets: body.budgets } : {}),
          provider_configs: body.provider_configs.map((pc: object, i: number) => ({ id: i + 1, ...pc, allow_all_keys: true })),
        };
        state.vks.push(vk);
        return send(res, 200, { message: "created", virtual_key: vk });
      }
      const vkMatch = path.match(/^\/api\/governance\/virtual-keys\/([^/]+)$/);
      if (vkMatch) {
        const vk = state.vks.find((v) => v.id === decodeURIComponent(vkMatch[1]!));
        if (!vk) return send(res, 404, { error: "not found" });
        if (m === "PUT") {
          // Bifrost replaces the set; a config sent without an id is a new one and gets one.
          let next = Math.max(0, ...vk.provider_configs.map((pc: any) => pc.id ?? 0)) + 1;
          vk.provider_configs = body.provider_configs.map((pc: any) => ({ ...pc, id: pc.id ?? next++, allow_all_keys: JSON.stringify(pc.key_ids) === '["*"]' }));
        }
        if (m === "DELETE") {
          state.vks.splice(state.vks.indexOf(vk), 1);
          return send(res, 200, { message: "Virtual key deleted successfully" });
        }
        return send(res, 200, { virtual_key: vk });
      }
    }
    send(res, 404, { error: "not found" });
  }

  /**
   * `/api/providers/:p/keys[/:id[/refresh-models]]`. A key "works" when its
   * value starts with `sk-good`; a federated one when its rule's ID starts
   * `fdrl_good`.
   */
  function providerKeyRoute(res: ServerResponse, m: string, provider: string, id: string | undefined, refresh: boolean, body: any) {
    const list = state.providerKeys.get(provider);
    if (!list) return send(res, 404, { error: `Provider not found: ${provider}` });
    // Bifrost answers `keys: null` for a provider with none.
    if (!id && m === "GET") return send(res, 200, { keys: list.length ? list.map(redactKey) : null, total: list.length });
    if (!id && m === "POST") {
      const problem = keyProblem(provider, body);
      if (problem) return send(res, 400, { error: problem });
      if ([...state.providerKeys.values()].flat().some((k) => k.name === body.name)) {
        return send(res, 409, { error: "API key names must be unique across providers. Choose a different name" });
      }
      const key: FakeKey = {
        id: randomUUID(),
        name: body.name,
        value: body.value ?? "",
        models: body.models ?? [],
        weight: body.weight ?? 1,
        ...(body.anthropic_key_config ? { anthropic_key_config: body.anthropic_key_config } : {}),
      };
      list.push(key);
      return send(res, 200, redactKey(key));
    }
    const key = list.find((k) => k.id === id);
    if (!key) return send(res, 404, { error: "Provider key not found" });
    if (refresh && m === "POST") {
      const value = typeof key.value === "string" ? key.value : key.value.value;
      const rule = key.anthropic_key_config?.workload_identity?.federation_rule_id;
      // A value wins over the federation (core providers/anthropic, resolveKey).
      const works = value ? value.startsWith("sk-good") : typeof rule === "string" && rule.startsWith("fdrl_good") && !state.keySetUnread;
      Object.assign(
        key,
        works
          ? { status: "success", description: "" }
          : value || !rule
            ? { status: "list_models_failed", description: 'provider API error: {"code":"invalid-argument","error":"Incorrect API key provided."}' }
            : {
                status: "list_models_failed",
                description: state.keySetUnread
                  ? "anthropic workload identity token exchange failed (401): Authentication failed (request_id req_fake)"
                  : "anthropic workload identity token exchange failed (401): the assertion was not accepted by any federation rule (request_id req_fake)",
              },
      );
      return send(res, 200, redactKey(key));
    }
    if (m === "GET") return send(res, 200, redactKey(key));
    if (m === "PUT") {
      // Bifrost replaces the key with the body (mergeUpdatedKey): fields left
      // out are lost, except anthropic_key_config, which it keeps (a value
      // written over a federated key leaves the federation in place, unused).
      const problem = keyProblem(provider, body);
      if (problem) return send(res, 400, { error: problem });
      Object.assign(key, {
        name: body.name,
        value: body.value ?? "",
        models: body.models ?? [],
        weight: body.weight ?? 0,
        status: undefined,
        description: undefined,
        ...(body.anthropic_key_config ? { anthropic_key_config: body.anthropic_key_config } : {}),
      });
      return send(res, 200, redactKey(key));
    }
    if (m === "DELETE") {
      list.splice(list.indexOf(key), 1);
      return send(res, 200, { message: "deleted" });
    }
    send(res, 404, { error: "not found" });
  }

  /** Strut with STRUT_API_KEY = the shared token and STRUT_MOTHERSHIP=1. */
  function strut(req: IncomingMessage, res: ServerResponse, path: string, url: URL, body: any) {
    const m = req.method;
    const keyed = req.headers.authorization === `Bearer ${token}`;
    // The keyless probe gets `{ ok }` and nothing else.
    if (path === "/health" && m === "GET") {
      if (!keyed) return send(res, 200, { ok: true });
      return send(res, 200, { ok: true, dataDir: "/data/workspace", stepCount: 42, workspace: { backend: "neo4j" }, ...(state.drain ? { drain: state.drain } : {}) });
    }
    // The UI is served without the key; a ticket signs the page in, once.
    if (path === "/" && m === "GET") {
      const t = state.tickets.get(url.searchParams.get("ticket") ?? "");
      if (!t || t.used || t.exp <= Date.now()) return html(res, embedPage(undefined, url.searchParams, [], state.readyAfter), 401);
      t.used = true;
      return html(res, embedPage(t, url.searchParams, state.apps, state.readyAfter));
    }
    // Peel's own route, open to anyone: the challenge is the credential.
    if (path === "/people/link" && m === "POST") return peelLink(res, body);
    if (!keyed) return send(res, 401, { error: "unauthorized" });
    if (path === "/people/accounts" || path.startsWith("/people/accounts/")) return accountsRoute(req, res, path, body);
    if (path === "/auth/ticket" && m === "POST") {
      const actor = typeof body?.actor === "string" ? body.actor.trim() : "";
      if (!actor || actor.length > 120) return send(res, 400, { error: "actor is required" });
      // No role is a member; a role that is neither is refused (strut plans/member-rights.md).
      const role = body?.role ?? "member";
      if (role !== "admin" && role !== "member") return send(res, 400, { error: 'role must be "admin" or "member"' });
      // The name strut keeps as the host's (§13.3): a string, or none.
      if (body?.name != null && typeof body.name !== "string") return send(res, 400, { error: "name must be a string" });
      const ticket = `strut-ticket.${randomBytes(16).toString("base64url")}`;
      const exp = Date.now() + 60_000;
      state.tickets.set(ticket, { actor, role, ...(typeof body?.name === "string" ? { name: body.name } : {}), exp, used: false });
      return send(res, 200, { ticket, expiresAt: exp });
    }
    if (path === "/voice/calls" && m === "POST") return voiceCall(req, res, body);
    if (path === "/apps" && m === "GET") {
      const listed = [...state.apps].sort((a, b) => a.name.localeCompare(b.name)).map((a) => {
        const warnings = state.appRecords.get(a.name)?.warnings.filter((w) => w.version === a.activeVersion).length ?? 0;
        return warnings ? { ...a, warnings } : a;
      });
      return send(res, 200, { apps: listed });
    }
    if (path === "/brand" && m === "GET") return send(res, 200, { brand: state.brand, styles: brandStyles(state.brand) });
    if (path === "/brand" && m === "PUT") {
      const problem = brandProblem(body);
      if (problem) return send(res, 400, { error: problem });
      state.brand = normalizeBrand(body);
      return send(res, 200, { brand: state.brand, styles: brandStyles(state.brand) });
    }
    const one = path.match(/^\/apps\/([^/]+)\/(versions|usage|active|pin)$/);
    if (one) return appRoute(req, res, decodeURIComponent(one[1]!), one[2]!, body);
    if (path.startsWith("/public-view")) return publicViewRoute(req, res, path, url, body);
    // Unpublish (strut §14): the app leaves the list; strut keeps its files.
    const gone = m === "DELETE" && path.match(/^\/apps\/([^/]+)$/);
    if (gone) {
      const name = decodeURIComponent(gone[1]!);
      if (!state.apps.some((a) => a.name === name)) return send(res, 404, { error: `App "${name}" not found` });
      state.apps = state.apps.filter((a) => a.name !== name);
      state.appRecords.delete(name);
      return send(res, 200, { ok: true, name });
    }
    if (path === "/llm/mothership" && m === "GET") return send(res, 200, { enabled: true, ...(state.strutTakes ? { delegations: state.strutTakes } : {}) });
    if (path === "/llm/delegations" && m === "GET") {
      const list = [...state.delegations.values()].map(({ actor, exp, delegationId, v, layers }) => ({
        actor,
        exp,
        delegationId,
        ...(v ? { v } : {}),
        ...(state.strutTakes && v && v > 1 ? { layers } : {}),
      }));
      return send(res, 200, list);
    }
    const del = path.match(/^\/llm\/delegations\/([^/]+)$/);
    if (del) {
      const who = decodeURIComponent(del[1]!);
      if (m === "DELETE") return state.delegations.delete(who) ? send(res, 200, { ok: true, actor: who }) : send(res, 404, { error: `no delegation for ${who}` });
      if (m === "PUT") {
        if (!/^https?:\/\//.test(body.baseUrl ?? "")) return send(res, 400, { error: "baseUrl (http(s) URL) is required" });
        if (!body.apiKey) return send(res, 400, { error: "apiKey (string) is required" });
        let shape;
        try {
          shape = checkDelegationShape(body.macaroon);
          if (shape.v === 3 && !state.strutTakes?.includes("baklava")) throw new Error("macaroon does not decode");
          const trusted = state.trust.get(shape.orgId);
          if (!trusted) throw new Error(`org ${shape.orgId} is not in the trust registry`);
          if (shape.userId !== who) throw new Error("macaroon user_id is not the actor");
          if (shape.v === 3) checkBaklava(body.macaroon, { orgId: shape.orgId, pubkey: trusted.pubkey }, new Date());
          else verify(decodeToken(body.macaroon), { type: "single", key: { alg: "ecdsa-secp256k1-sha256", key: trusted.pubkey } }, new Date());
        } catch (err) {
          return send(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        const { exp, delegationId, v, layers } = shape;
        state.delegations.set(who, { actor: who, exp, delegationId, apiKey: body.apiKey, baseUrl: body.baseUrl, macaroon: body.macaroon, v, layers });
        return send(res, 200, { actor: who, exp, delegationId, v });
      }
    }
    if (path === "/llm/models" && m === "GET") return send(res, 200, FAKE_MODEL_CATALOG);
    if (path === "/secrets" && m === "GET") {
      return send(res, 200, { secrets: [...state.deploymentSecrets.keys()].sort().map((name) => ({ name, createdAt: "2026-11-05T12:00:00.000Z", updatedAt: "2026-11-05T12:00:00.000Z" })) });
    }
    if (path === "/packages" || path.startsWith("/packages/")) return packagesRoute(req, res, path, url, body);
    if (path === "/publisher" || path.startsWith("/publisher/")) return publisherRoute(req, res, path, body);
    // Schedules: one with nobody to bill says so in the place of whom it runs as.
    if (path === "/automations" && m === "GET") {
      const automations = state.schedules.map((s) => {
        const runsAs = state.workflowOwners.get(s.workflow);
        return { id: `a-${s.workflow}`, name: s.workflow, ...s, ...(runsAs ? { runsAs } : { nobodyToRunAs: `nobody to run as: "${s.workflow}" has no owner` }) };
      });
      return send(res, 200, { automations });
    }
    const owned = path.match(/^\/workflows\/([^/]+)\/owner$/);
    if (owned && m === "PUT") {
      const workflow = decodeURIComponent(owned[1]!);
      if (!state.schedules.some((s) => s.workflow === workflow)) return send(res, 404, { error: `unknown workflow: ${workflow}` });
      const owner = typeof body?.owner === "string" ? body.owner.trim() : "";
      if (owner) state.workflowOwners.set(workflow, owner);
      else state.workflowOwners.delete(workflow);
      return send(res, 200, { ok: true, workflow, owner: owner || null });
    }
    const setting = path.match(/^\/secrets\/([A-Za-z_][A-Za-z0-9_]*)$/);
    if (setting && m === "PUT") {
      if (typeof body?.value !== "string" || !body.value) return send(res, 400, { error: "value (non-empty string) is required" });
      state.deploymentSecrets.set(setting[1]!, body.value);
      return send(res, 200, { ok: true, name: setting[1] });
    }
    // Peers (strut src/peers.ts): GET never returns a token; a person token
    // lives `days` (0 < days ≤ 365), and strut keeps none.
    const peerInfo = (p: { id: string; baseUrl: string; token?: string; label?: string }) => ({
      id: p.id,
      baseUrl: p.baseUrl,
      ...(p.token ? { token: true } : {}),
      ...(p.label ? { label: p.label } : {}),
    });
    if (path === "/peers" && m === "GET") {
      const listed = [...state.peers.values()].sort((a, b) => a.id.localeCompare(b.id)).map(peerInfo);
      return send(res, 200, { peers: listed });
    }
    if (path === "/peers/tokens" && m === "POST") {
      const actor = typeof body?.actor === "string" ? body.actor.trim() : "";
      if (!actor || actor.length > 120) return send(res, 400, { error: "actor is required: a short string, the person the token stands for" });
      const days = body?.days ?? 60;
      if (typeof days !== "number" || !(days > 0) || days > 365) return send(res, 400, { error: "days must be a positive number, at most 365" });
      const minted = `strut-person.${randomBytes(24).toString("base64url")}`;
      const exp = Date.now() + days * 86_400_000;
      state.personTokens.set(minted, { actor, exp });
      return send(res, 200, { token: minted, actor, exp });
    }
    const peer = path.match(/^\/peers\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/);
    if (peer && m === "PUT") {
      const id = peer[1]!;
      if (typeof body?.baseUrl !== "string" || !/^https?:\/\/\S+$/.test(body.baseUrl)) return send(res, 400, { error: "baseUrl must be an http(s) URL" });
      if (body?.token !== undefined && (typeof body.token !== "string" || !body.token)) return send(res, 400, { error: "token, when given, is a non-empty string" });
      // Replaces the record and the box's token (none without one); people's own tokens stay.
      const record = {
        id,
        baseUrl: body.baseUrl.replace(/\/+$/, ""),
        ...(typeof body.token === "string" ? { token: body.token } : {}),
        ...(typeof body.label === "string" && body.label ? { label: body.label } : {}),
        ...(typeof body.description === "string" && body.description ? { description: body.description } : {}),
      };
      state.peers.set(id, record);
      return send(res, 200, { ok: true, ...peerInfo(record) });
    }
    if (peer && m === "DELETE") {
      if (!state.peers.delete(peer[1]!)) return send(res, 404, { error: `peer "${peer[1]}" not found` });
      for (const k of [...state.peerPeople.keys()]) if (k.startsWith(`${peer[1]}/`)) state.peerPeople.delete(k);
      return send(res, 200, { ok: true, id: peer[1] });
    }
    const person = path.match(/^\/peers\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})\/people\/([^/]+)$/);
    if (person && (m === "PUT" || m === "DELETE")) {
      const id = person[1]!;
      const actor = decodeURIComponent(person[2]!);
      const key = `${id}/${actor}`;
      if (m === "DELETE") {
        if (!state.peerPeople.delete(key)) return send(res, 404, { error: `no token of ${actor} for peer "${id}"` });
        return send(res, 200, { ok: true, id, actor });
      }
      if (!state.peers.has(id)) return send(res, 404, { error: `peer "${id}" not found` });
      if (typeof body?.token !== "string" || !body.token) return send(res, 400, { error: "token (non-empty string) is required" });
      state.peerPeople.set(key, body.token);
      return send(res, 200, { ok: true, id, actor });
    }
    const mine = path.match(/^\/actors\/([^/]+)\/secrets$/);
    if (mine && m === "GET") {
      const actor = decodeURIComponent(mine[1]!);
      const names = [...state.secrets.keys()].filter((k) => k.startsWith(`${actor}/`)).map((k) => k.slice(actor.length + 1));
      return send(res, 200, { actor, secrets: names.sort().map((name) => ({ name, createdAt: "2026-11-05T12:00:00.000Z", updatedAt: "2026-11-05T12:00:00.000Z" })) });
    }
    const sec = path.match(/^\/actors\/([^/]+)\/secrets\/([^/]+)$/);
    if (sec && m === "PUT") {
      // Strut's checks (specs/API.md §8.2): a value, and a refresh's three fields together or none of them.
      if (typeof body?.value !== "string" || !body.value) return send(res, 400, { error: "value (non-empty string) is required" });
      const { expires_in, refresh_token, provider } = body;
      const given = [expires_in, refresh_token, provider].filter((v) => v !== undefined).length;
      if (given && given < 3) return send(res, 400, { error: "expires_in, refresh_token and provider come together or not at all" });
      if (given && !(typeof expires_in === "number" && expires_in > 0 && typeof refresh_token === "string" && refresh_token && typeof provider === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(provider))) {
        return send(res, 400, { error: "expires_in is a positive number, refresh_token a string, provider the seam's name" });
      }
      const key = `${decodeURIComponent(sec[1]!)}/${sec[2]}`;
      state.secrets.set(key, body.value);
      if (given) state.secretRefresh.set(key, { expires_in, refresh_token, provider });
      else state.secretRefresh.delete(key);
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: "not found" });
  }

  /**
   * GitHub's web flow for a GitHub App (docs.github.com, "Generating a user
   * access token for a GitHub App"): the authorize page and the install page
   * stand in for GitHub's, with a button that sends the browser back with a
   * code and the state (or `error=access_denied`), and say what they were
   * given. The token URL trades a code once, for the App's client id and
   * secret, as GitHub does: an error is a 200 with `{ error }`. With the
   * App's expiry on it trades a refresh token too, once: each answer brings
   * the next ("Refreshing user access tokens").
   */
  function github(req: IncomingMessage, res: ServerResponse, path: string, url: URL, raw: string) {
    const gh = state.github;
    const m = req.method;
    const q = url.searchParams;
    if (path === "/login/oauth/authorize" && m === "GET") {
      if (q.get("client_id") !== gh.app.clientId) return html(res, githubPage("404", "<p>This client ID is not a GitHub App's.</p>"), 404);
      // A GitHub App sends the browser only to its registered callback URL.
      const redirectUri = q.get("redirect_uri") ?? undefined;
      if (redirectUri && redirectUri !== gh.app.callbackUrl) {
        return html(res, githubPage("Redirect URI mismatch", "<p>The redirect_uri is not associated with this application.</p>"), 400);
      }
      const back = new URL(redirectUri ?? gh.app.callbackUrl);
      return html(res, githubPage(`Authorize ${gh.app.slug}`, consent(githubSays(gh.app.slug), back, q, githubCode(redirectUri), "Authorize")));
    }
    const install = path.match(/^\/apps\/([^/]+)\/installations\/new$/);
    if (install && m === "GET") {
      if (decodeURIComponent(install[1]!) !== gh.app.slug) return html(res, githubPage("404", "<p>No such GitHub App.</p>"), 404);
      // "Request user authorization (OAuth) during installation": back to the App's callback URL, with the install's id.
      const back = new URL(gh.app.callbackUrl);
      back.searchParams.set("installation_id", "4242");
      back.searchParams.set("setup_action", "install");
      return html(res, githubPage(`Install ${gh.app.slug}`, consent(githubSays(gh.app.slug), back, q, githubCode(undefined), "Install")));
    }
    if (path === "/login/oauth/access_token" && m === "POST") {
      if (gh.down) return send(res, 503, "<html><body>Unicorn!</body></html>");
      const form = (req.headers["content-type"] ?? "").includes("json") ? new URLSearchParams(Object.entries((parseJson(raw) ?? {}) as Record<string, string>)) : new URLSearchParams(raw);
      if (form.get("client_id") !== gh.app.clientId || form.get("client_secret") !== gh.app.clientSecret) {
        return send(res, 200, { error: "incorrect_client_credentials", error_description: "The client_id and/or client_secret passed are incorrect." });
      }
      const renews = form.get("grant_type") === "refresh_token";
      if (renews) {
        const held = gh.refreshTokens.get(form.get("refresh_token") ?? "");
        if (!held || held.used) return send(res, 200, { error: "bad_refresh_token", error_description: "The refresh token passed is incorrect or expired." });
        held.used = true;
        gh.tokens = gh.tokens.filter((t) => t !== held.token);
      } else {
        const given = gh.codes.get(form.get("code") ?? "");
        if (!given || given.used || given.exp < Date.now() || given.clientId !== form.get("client_id")) {
          return send(res, 200, { error: "bad_verification_code", error_description: "The code passed is incorrect or expired." });
        }
        given.used = true;
        const redirectUri = form.get("redirect_uri");
        if (given.redirectUri && redirectUri && redirectUri !== given.redirectUri) {
          return send(res, 200, { error: "redirect_uri_mismatch", error_description: "The redirect_uri MUST match the registered callback URL for this application." });
        }
      }
      const token = `ghu_${randomBytes(18).toString("base64url")}`;
      gh.tokens.push(token);
      const answer: Record<string, unknown> = { access_token: token, token_type: "bearer", scope: "" };
      if (renews || gh.app.expires) {
        const refresh = `ghr_${randomBytes(38).toString("base64url")}`;
        gh.refreshTokens.set(refresh, { token, used: false });
        Object.assign(answer, { expires_in: 28800, refresh_token: refresh, refresh_token_expires_in: 15897600 });
      }
      for (const k of gh.omit) delete answer[k];
      return send(res, 200, answer);
    }
    send(res, 404, { message: "Not Found" });
  }

  /**
   * Google's OAuth web flow for a web client (developers.google.com,
   * "Using OAuth 2.0 for Web Server Applications"): the consent page stands
   * in for Google's, with a button that sends the browser back with a code
   * and the state (or `error=access_denied`). Google sends the browser only
   * to a redirect URI registered for the client, exactly. The token URL
   * trades a code once, and a refresh token as long as it isn't revoked,
   * for the client's id and secret. An access token lasts an hour; a code
   * asked for with `access_type=offline` brings a refresh token too. Errors
   * are a 400 (401 for the client) with `{ error, error_description }`.
   */
  function google(req: IncomingMessage, res: ServerResponse, path: string, url: URL, raw: string) {
    const g = state.google;
    const m = req.method;
    const q = url.searchParams;
    if (path === "/o/oauth2/v2/auth" && m === "GET") {
      if (q.get("client_id") !== g.client.clientId) return html(res, googlePage("Error 401: invalid_client", "<p>The OAuth client was not found.</p>"), 401);
      const redirectUri = q.get("redirect_uri") ?? "";
      if (redirectUri !== g.client.callbackUrl) {
        return html(res, googlePage("Error 400: redirect_uri_mismatch", "<p>You can't sign in to this app because it doesn't comply with Google's OAuth 2.0 policy.</p>"), 400);
      }
      const scopes = (q.get("scope") ?? "").split(" ").filter(Boolean);
      if (!scopes.length) return html(res, googlePage("Error 400: invalid_request", "<p>Missing required parameter: scope</p>"), 400);
      if (scopes.some((s) => !GOOGLE_SCOPES.has(s))) return html(res, googlePage("Error 400: invalid_scope", "<p>Some requested scopes were invalid.</p>"), 400);
      const code = googleCode(redirectUri, scopes.join(" "), q.get("access_type") === "offline");
      const says = `<p>Stadeum (fake) wants to access your Google Account, <b>${g.email}</b>:</p><ul>${scopes.map((s) => `<li><code>${s}</code></li>`).join("")}</ul>`;
      return html(res, googlePage("Sign in with Google", consent(says, new URL(redirectUri), q, code, "Allow")));
    }
    if (path === "/token" && m === "POST") {
      if (g.down) return send(res, 503, "<html><body>Service Unavailable</body></html>");
      const form = new URLSearchParams(raw);
      if (form.get("client_id") !== g.client.clientId || form.get("client_secret") !== g.client.clientSecret) {
        return send(res, 401, { error: "invalid_client", error_description: "Unauthorized" });
      }
      const grant = form.get("grant_type");
      let scope: string;
      let refresh: string | undefined;
      if (grant === "authorization_code") {
        const given = g.codes.get(form.get("code") ?? "");
        if (!given || given.used || given.exp < Date.now() || given.clientId !== form.get("client_id")) {
          return send(res, 400, { error: "invalid_grant", error_description: "Bad Request" });
        }
        given.used = true;
        if (form.get("redirect_uri") !== given.redirectUri) return send(res, 400, { error: "redirect_uri_mismatch", error_description: "Bad Request" });
        scope = given.scope;
        if (given.offline) {
          refresh = `1//${randomBytes(24).toString("base64url")}`;
          g.refreshTokens.set(refresh, { clientId: given.clientId, scope, revoked: false });
        }
      } else if (grant === "refresh_token") {
        const held = g.refreshTokens.get(form.get("refresh_token") ?? "");
        if (!held || held.revoked || held.clientId !== form.get("client_id")) {
          return send(res, 400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
        }
        scope = held.scope;
        if (g.rotate) {
          held.revoked = true;
          refresh = `1//${randomBytes(24).toString("base64url")}`;
          g.refreshTokens.set(refresh, { clientId: held.clientId, scope, revoked: false });
        }
      } else {
        return send(res, 400, { error: "unsupported_grant_type", error_description: `Invalid grant_type: ${grant ?? ""}` });
      }
      const token = `ya29.${randomBytes(24).toString("base64url")}`;
      g.tokens.push(token);
      const answer: Record<string, unknown> = { access_token: token, expires_in: 3599, scope, token_type: "Bearer" };
      if (refresh) answer.refresh_token = refresh;
      for (const k of g.omit) delete answer[k];
      return send(res, 200, answer);
    }
    send(res, 404, { error: "not found" });
  }

  function githubCode(redirectUri: string | undefined): string {
    const code = randomBytes(10).toString("hex");
    state.github.codes.set(code, { clientId: state.github.app.clientId, ...(redirectUri ? { redirectUri } : {}), exp: Date.now() + 600_000, used: false });
    return code;
  }

  function googleCode(redirectUri: string, scope: string, offline: boolean): string {
    const code = `4/${randomBytes(12).toString("base64url")}`;
    state.google.codes.set(code, { clientId: state.google.client.clientId, redirectUri, offline, scope, exp: Date.now() + 600_000, used: false });
    return code;
  }

  /**
   * A host's connect service, under `/github` and `/google` with the
   * provider's own paths. Its page stands in for the provider's too: the
   * button sends the browser to the box's address, never to a link's
   * `redirect_uri`, with a code sealed for that box and the link's PKCE
   * challenge. A token URL opens what was sealed for the box that asks, by
   * its id and secret, and trades it at the fake provider with the app's
   * own. `invalid_grant` is for what isn't that box's, or the provider's
   * word; `invalid_client` for a box it doesn't know.
   */
  async function service(req: IncomingMessage, res: ServerResponse, path: string, url: URL, raw: string) {
    const sv = state.service;
    if (sv.down) return send(res, 503, { error: "temporarily_unavailable" });
    const [, provider, its] = path.match(/^\/(github|google)(\/.+)$/) ?? [];
    if (!provider || !its) return send(res, 404, { error: "not found" });
    const seal = (o: { box: string; challenge?: string; value: string }) => {
      const sealed = randomBytes(24).toString("base64url");
      sv.sealed.set(sealed, { provider, ...o });
      return sealed;
    };
    if (req.method === "GET") {
      const q = url.searchParams;
      const pages = provider === "github" ? ["/login/oauth/authorize", `/apps/${state.github.app.slug}/installations/new`] : ["/o/oauth2/v2/auth"];
      const box = sv.boxes.get(q.get("client_id") ?? "");
      const challenge = q.get("code_challenge") ?? "";
      if (!pages.includes(its) || !box || !/^[\w-]{43}$/.test(challenge) || !/^[\w.~-]{1,3000}$/.test(q.get("state") ?? "")) {
        return html(res, servicePage("Not connected", "<p>This link isn’t valid.</p>"), 400);
      }
      const value = provider === "github" ? githubCode(undefined) : googleCode(state.google.client.callbackUrl, q.get("scope") ?? "", true);
      const back = new URL(`${box.origin}/api/connect/${provider}/callback`);
      return html(res, servicePage(`Connect to ${back.host}?`, consent("", back, q, seal({ box: box.id, challenge, value }), "Continue")));
    }
    const form = new URLSearchParams(raw);
    const box = sv.boxes.get(form.get("client_id") ?? "");
    if (!box || box.secret !== form.get("client_secret")) return send(res, 401, { error: "invalid_client" });
    const renews = form.get("grant_type") === "refresh_token";
    const field = renews ? "refresh_token" : "code";
    const held = sv.sealed.get(form.get(field) ?? "");
    const challenge = renews ? undefined : createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (!held || held.box !== box.id || held.provider !== provider || held.challenge !== challenge) return send(res, 400, { error: "invalid_grant" });
    const app = provider === "github" ? state.github.app : state.google.client;
    const got = await fetch(`http://${req.headers.host}/${provider}${its}`, {
      method: "POST",
      body: new URLSearchParams({ grant_type: form.get("grant_type")!, [field]: held.value, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: app.callbackUrl }),
    });
    const answer = (await got.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof answer.refresh_token === "string") answer.refresh_token = seal({ box: box.id, value: answer.refresh_token });
    return send(res, got.status, answer);
  }

  /** What GitHub's page says the App wants. */
  function githubSays(slug: string): string {
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    return `<p><b>${esc(slug)}</b> wants to act for <b>@${esc(state.github.login)}</b> on the repositories it is installed on.</p>`;
  }

  /** The page's buttons: back to `back` with the code and the state, or with `error=access_denied`; and what it was given. */
  function consent(says: string, back: URL, q: URLSearchParams, code: string, verb: string): string {
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const yes = new URL(back);
    yes.searchParams.set("code", code);
    const no = new URL(back);
    no.searchParams.set("error", "access_denied");
    no.searchParams.set("error_description", "The user has denied your application access.");
    for (const u of [yes, no]) if (q.has("state")) u.searchParams.set("state", q.get("state")!);
    const given = [...q].map(([k, v]) => `<tr><td><code>${esc(k)}</code></td><td><code>${esc(v)}</code></td></tr>`).join("");
    return `${says}
<p><a class="go" href="${esc(yes.toString())}">${verb}</a> <a href="${esc(no.toString())}">Cancel</a></p>
<p>Sends you back to <code>${esc(back.origin + back.pathname)}</code>.</p>
<table>${given}</table>`;
  }

  /**
   * `POST /voice/calls` (strut §15.2) with the voice service's checks
   * (sphinx-voice `calls-route.ts`): a fresh room, two random identities,
   * the person's token for the room, `encrypted: true` for a call with a
   * key. The real service answers once its agent is in the room; here none
   * ever joins.
   */
  /**
   * A host's `/people/accounts` routes (strut specs/API.md §13.6, "From a
   * host's settings"), for the person the request names (`x-strut-actor`
   * beside the key): their links, newest first and without `actor`; a link
   * challenge naming them and the role the host sends (`{ role }`, none a
   * member's, any other a 400, stakwork/strut#1362), ten minutes, good once;
   * removing one of their own (`removed: false` for anyone else's, which
   * stays).
   */
  function accountsRoute(req: IncomingMessage, res: ServerResponse, path: string, body: any) {
    if (state.accountsMissing) return send(res, 404, { error: "not found" });
    const m = req.method;
    if (path === "/people/accounts/lookup" && m === "GET") {
      const parsed = new URL(req.url ?? path, "http://127.0.0.1");
      const raw = parsed.searchParams.get("account") ?? "";
      const account = raw.trim().toLowerCase();
      if (!/^sphinx:0[23][0-9a-f]{64}$/.test(account) && !/^[a-z]+:\S+$/.test(account)) {
        return send(res, 400, { error: `"${raw}" is not an account: <kind>:<key>, such as sphinx:<66 hex>` });
      }
      if (account.startsWith("sphinx:") && !/^sphinx:0[23][0-9a-f]{64}$/.test(account)) {
        return send(res, 400, { error: `"${raw}" is not an account: <kind>:<key>, such as sphinx:<66 hex>` });
      }
      const entry = state.accounts.get(account);
      if (!entry) return send(res, 200, { linked: false });
      return send(res, 200, {
        linked: true,
        actor: entry.actor,
        ...(entry.role === "admin" ? { role: "admin" } : {}),
        ...(entry.link.name ? { name: entry.link.name } : {}),
        ...(entry.link.address ? { address: entry.link.address } : {}),
        at: entry.link.at,
      });
    }
    const actor = typeof req.headers["x-strut-actor"] === "string" ? req.headers["x-strut-actor"] : "";
    if (!actor) return send(res, 400, { error: "a person's accounts need x-strut-actor beside the key" });
    if (path === "/people/accounts" && m === "GET") {
      const links = [...state.accounts.values()]
        .filter((a) => a.actor === actor)
        .map((a) => a.link)
        .sort((a, b) => b.at - a.at);
      return send(res, 200, { links });
    }
    if (path === "/people/accounts" && m === "POST") {
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return send(res, 400, { error: "the body is JSON: { account, role?, name?, address? }" });
      }
      const rawAccount = typeof body.account === "string" ? body.account.trim().toLowerCase() : "";
      const mSphinx = /^sphinx:(0[23][0-9a-f]{64})$/.exec(rawAccount);
      if (!mSphinx) {
        return send(res, 400, { error: `"${rawAccount}" is not an account: <kind>:<key>, such as sphinx:<66 hex>` });
      }
      const role = body.role ?? "member";
      if (role !== "admin" && role !== "member") {
        return send(res, 400, { error: 'role must be "admin" or "member"' });
      }
      const held = state.accounts.get(rawAccount);
      if (held && held.actor !== actor) {
        return send(res, 409, { error: `linked_elsewhere: ${rawAccount} is linked to another person here` });
      }
      const link: AccountLink = {
        account: rawAccount,
        kind: "sphinx",
        key: mSphinx[1]!,
        ...(body.name !== undefined ? (typeof body.name === "string" && body.name ? { name: body.name } : {}) : held?.link.name ? { name: held.link.name } : {}),
        ...(body.address !== undefined ? (typeof body.address === "string" && body.address ? { address: body.address } : {}) : held?.link.address ? { address: held.link.address } : {}),
        at: Date.now(),
      };
      state.accounts.set(rawAccount, { actor, ...(role === "admin" ? { role: "admin" } : {}), link });
      return send(res, 200, { link });
    }
    if (path === "/people/accounts/challenge" && m === "POST") {
      const role = body?.role;
      if (role !== undefined && role !== "admin" && role !== "member") return send(res, 400, { error: 'role must be "admin" or "member"' });
      const exp = Date.now() + 10 * 60_000;
      // Bound to the request's address, as strut does without STRUT_PUBLIC_URL.
      const base = `http://${req.headers.host ?? "127.0.0.1"}/strut`;
      // Strut's own shape, which a real Peel reads; the HMAC is made up.
      const claims = { host: new URL(base).hostname, actor, ...(role ? { role } : {}), nonce: randomBytes(16).toString("hex"), exp };
      const challenge = `strut-link.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${randomBytes(32).toString("base64url")}`;
      state.linkChallenges.set(challenge, { actor, ...(role ? { role } : {}), exp, used: false });
      const link = `peel://strut/link?url=${encodeURIComponent(base)}&challenge=${encodeURIComponent(challenge)}`;
      return send(res, 200, { challenge, exp, link, qr: fakeQr(link) });
    }
    const one = m === "DELETE" && path.match(/^\/people\/accounts\/([^/]+)$/);
    if (one) {
      const account = decodeURIComponent(one[1]!);
      if (!/^[a-z]+:\S+$/.test(account)) return send(res, 400, { error: `${account} is not an account: <kind>:<key>` });
      if (state.accounts.get(account)?.actor !== actor) return send(res, 200, { removed: false });
      state.accounts.delete(account);
      return send(res, 200, { removed: true });
    }
    send(res, 404, { error: "not found" });
  }

  /**
   * `POST /people/link { challenge, key, sig, name?, address? }` (strut
   * §13.6), what Peel posts once the person said yes: it links
   * `sphinx:<key>` to the person the challenge names. The fake checks its
   * own challenge (minted here, unexpired, unused) and the key's shape,
   * never the signature, so a test or a person in the pod links without
   * Peel by posting the challenge with any key.
   */
  function peelLink(res: ServerResponse, body: any) {
    const c = state.linkChallenges.get(typeof body?.challenge === "string" ? body.challenge : "");
    if (!c || c.used || c.exp <= Date.now()) return send(res, 401, { error: "unauthorized: the challenge is not this strut's, has expired or was used" });
    const key = typeof body?.key === "string" ? body.key : "";
    if (!/^0[23][0-9a-f]{64}$/.test(key)) return send(res, 400, { error: "key must be a compressed secp256k1 key, 66 hex" });
    if (typeof body?.sig !== "string" || !body.sig) return send(res, 400, { error: "sig is required" });
    const account = `sphinx:${key}`;
    const held = state.accounts.get(account);
    if (held && held.actor !== c.actor) return send(res, 409, { error: "linked_elsewhere: this key is linked to another person here" });
    c.used = true;
    state.accounts.set(account, {
      actor: c.actor,
      ...(c.role === "admin" ? { role: "admin" as const } : {}),
      link: {
        account,
        kind: "sphinx",
        key,
        ...(typeof body.name === "string" && body.name ? { name: body.name.slice(0, 80) } : {}),
        ...(typeof body.address === "string" && body.address ? { address: body.address } : {}),
        at: Date.now(),
      },
    });
    return send(res, 200, { actor: c.actor, token: `strut-person.${randomBytes(24).toString("base64url")}`, exp: Date.now() + 7 * 86_400_000 });
  }

  function voiceCall(req: IncomingMessage, res: ServerResponse, body: any) {
    const actor = typeof req.headers["x-strut-actor"] === "string" ? req.headers["x-strut-actor"] : "";
    if (!actor) return send(res, 403, { error: "a call runs as a person: x-strut-actor is required with the deployment key" });
    if (state.voice.refuse) return send(res, state.voice.refuse.status, state.voice.refuse.body);
    const forward = state.voice.forward;
    if (forward) {
      // As strut does: the body unchanged, the person as x-strut-actor, the shared secret as the bearer, the answer as it came.
      void fetch(`${forward.url}/calls`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-strut-actor": actor, authorization: `Bearer ${forward.token}` },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(15_000),
      })
        .then(async (r) => send(res, r.status, await r.json().catch(() => ({}))))
        .catch(() => send(res, 503, { error: "the voice service is not answering" }));
      return;
    }
    const lk = state.voice.livekit;
    if (!lk) return send(res, 503, { error: "no voice service is configured (STRUT_VOICE_URL)" });
    // An empty body is `{}`, as the voice service reads it.
    if (body !== undefined && (!body || typeof body !== "object" || Array.isArray(body))) return send(res, 400, { error: "the body must be a JSON object" });
    const { key, voice, artifacts } = body ?? {};
    if (artifacts !== undefined && typeof artifacts !== "boolean") return send(res, 400, { error: "artifacts must be a boolean" });
    if (key !== undefined && (typeof key !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(key) || Buffer.from(key, "base64").length !== 32)) {
      return send(res, 400, { error: "key must be 32 bytes, as base64" });
    }
    if (voice !== undefined && !FAKE_VOICES.includes(voice)) return send(res, 400, { error: `unknown voice ${JSON.stringify(voice)}` });
    const hex = () => randomBytes(16).toString("hex");
    const room = `sphinx.call.voice.${hex()}`;
    const identity = hex();
    state.voice.calls.push({ actor, room });
    return send(res, 200, {
      url: lk.url,
      room,
      token: livekitToken(lk, identity, room),
      identity,
      agent: hex(),
      encrypted: key !== undefined,
      voice: voice ?? "af_heart",
    });
  }

  /** A followed index's card, when strut can read it: the key and an address must both be the index's. */
  function cardOf(sub: { key: string; urls: string[] }) {
    const ix = state.indexes.get(sub.key);
    return ix && sub.urls.some((u) => ix.urls.includes(u)) ? ix : undefined;
  }

  /**
   * What an install by name will do, decided now as strut's resolveName and
   * install would: the refusal (as a failed record, under `wait: false`) or
   * the result, with the writes to make once it is done.
   */
  function planInstall(ref: string, body: any, actor: string | undefined): FakePlan {
    const no = (status: number, error: string): FakePlan => ({ status, error, steps: [] });
    if (ref.startsWith("git+")) {
      // A person's install reads the repository with their own token for its host, then the deployment's (strut's `forPrincipal(actor).get`).
      const got = readRepo(ref, { token: (name) => (actor ? state.secrets.get(`${actor}/${name}`) : undefined) ?? state.deploymentSecrets.get(name) });
      if ("error" in got) return no(got.status, got.error);
      if (got.release.bundle) {
        return no(400, `package_is_bundle: ${got.release.package} is a bundle of ${got.release.bundle.length} package(s), followed by their branches, not installed — subscribe to its repository (PUT /packages/subscriptions/:id { ref }), or install a package it lists`);
      }
      return planRelease(got.release, { ref, commit: got.commit }, actor, "install");
    }
    if (!/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(ref)) return no(400, `package_source_unsupported: the fake installs names and git+ refs only, not ${ref}`);
    // As strut's resolveName: the index named first, then none followed at all.
    const subs = body.index ? state.followed.filter((s) => s.id === body.index) : state.followed;
    if (body.index && !subs.length) return no(404, `package_index_unknown: this strut server follows no index "${body.index}"`);
    if (!subs.length) {
      return no(400, `package_source_invalid: ${ref} is a name, and this strut server follows no index to look it up in — install by pk:<key>/${ref} with url, or follow one (PUT /packages/indexes/:id)`);
    }
    const [publisher] = ref.split("/");
    const card = subs.map(cardOf).find((c) => c?.releases.some((r) => r.publisher === publisher));
    if (!card) return no(404, `package_not_listed: no index this strut server follows lists the publisher ${publisher}`);
    const release = card.releases.find((r) => r.package === ref);
    if (!release) return no(404, `package_not_found: ${publisher}'s public catalog has no package ${ref}`);
    if (body.digest && body.digest !== release.digest) return no(404, `package_not_published: ${ref} has no release ${body.digest}`);
    return planRelease(release, undefined, actor, "install");
  }

  /**
   * What installing one release will do, through a person's door or the
   * distro's (a subscription), with strut's refusals: a person's door never
   * writes over the distro's package, nor moves one to another release.
   * `from`: a source other than the release's catalog, and its commit.
   */
  function planRelease(release: FakeRelease, from: { ref: string; commit?: string } | undefined, actor: string | undefined, door: "install" | "distro"): FakePlan {
    const no = (status: number, error: string): FakePlan => ({ status, error, steps: [] });
    const ref = release.package;
    const here = state.installed.find((p) => p.release.package === ref);
    if (here?.door === "repo") return no(409, repoOwned(ref));
    if (door === "install" && here?.door === "distro") return no(409, `package_distro_owned: ${ref} was installed by the distro: only it updates or removes it`);
    const r = state.refusePackage;
    state.refusePackage = null;
    if (r) return no(r.status, r.error);
    if (door === "install" && here && here.release.digest !== release.digest) {
      return no(409, `package_update_not_built: ${ref} is installed here at ${here.release.digest}; updating it to ${release.digest} asks first, which is not built yet`);
    }
    // The distro's door takes a package nobody follows even at the same release: it is the subscription's from then on.
    const same = here?.release.digest === release.digest && (door === "install" || here.source?.ref === from?.ref);
    const secrets = requiredSecrets(release);
    const kinds =(k: string) => release.items.filter((i) => i.kind === k && !i.helper).length;
    const concepts = Math.max(kinds("concept"), release.detail?.concepts ?? 0);
    return {
      status: 201,
      result: {
        package: ref,
        digest: release.digest,
        packages: [
          {
            package: ref,
            version: release.version,
            digest: release.digest,
            source: from ? { ref: from.ref } : { ref: `pk:${release.key}/${ref}`, url: release.urls[0] },
            status: same ? "present" : here ? "updated" : "installed",
            items: release.items.map((i) => ({ kind: i.kind, name: i.kind === "concept" ? i.name : `${ref}/${i.name}`, status: same ? "present" : here ? "updated" : "installed" })),
          },
        ],
        missing: { secrets: secrets.filter((s) => !state.deploymentSecrets.has(s) && !state.strutEnv.has(s)).sort(), binaries: [], runtimes: [], images: missingImages(release, state.imagesAnswering) },
        warnings: release.warnings ?? [],
      },
      // Strut's phases, each with the counts it reports.
      steps: [
        { phase: "checking" },
        ...(kinds("step") ? [{ phase: "steps", package: ref, total: kinds("step") }] : []),
        ...(kinds("workflow") ? [{ phase: "workflows", package: ref, total: kinds("workflow") }] : []),
        ...(kinds("app") ? [{ phase: "apps", package: ref, total: kinds("app") }] : []),
        ...(concepts ? [{ phase: "concepts", package: ref, total: concepts }] : []),
        ...(concepts > 1 ? [{ phase: "concept-tree", package: ref, total: concepts - 1 }] : []),
        { phase: "claims", package: ref },
      ],
      commit: same
        ? undefined
        : () => {
            const rec = {
              release: structuredClone(release),
              door,
              ...(actor ? { actor } : {}),
              ...(from ? { source: { ref: from.ref }, ...(from.commit ? { commit: from.commit } : {}) } : {}),
              modified: here?.modified ?? [],
            };
            if (here) state.installed[state.installed.indexOf(here)] = rec;
            else state.installed.push(rec);
            for (const app of release.detail?.apps ?? []) publish(`${ref}/${app.name}`, app.title);
          },
    };
  }

  /** Strut's install record over a plan: queued, fetching, the plan's phases, then done or failed, `ms` long. */
  function startInstall(ref: string, actor: string | undefined, plan: FakePlan, ms: number, door: "install" | "distro" = "install"): FakeInstall {
    const rec: FakeInstall = {
      id: `inst_${randomBytes(8).toString("hex")}`,
      ref,
      door,
      ...(actor ? { actor } : {}),
      startedAt: Date.now(),
      ms,
      steps: [{ phase: "queued" }, { phase: "resolving" }, ...plan.steps],
      plan,
      ended: false,
    };
    state.installs.push(rec);
    if (ms === 0) endInstall(rec);
    else setTimeout(() => endInstall(rec), ms).unref();
    return rec;
  }

  /** The install's writes, once, when it ends. */
  function endInstall(rec: FakeInstall) {
    if (rec.ended) return;
    rec.ended = true;
    rec.plan.commit?.();
  }

  /** The record as `GET /packages/installs/:id` answers it at `now`. */
  function installView(rec: FakeInstall, now: number) {
    const base = { id: rec.id, ref: rec.ref, door: rec.door ?? "install", ...(rec.actor ? { actor: rec.actor } : {}), startedAt: rec.startedAt };
    const elapsed = now - rec.startedAt;
    if (elapsed >= rec.ms) {
      endInstall(rec);
      const finishedAt = rec.startedAt + rec.ms;
      const last = rec.steps.at(-1)!;
      return rec.plan.status === 201
        ? { ...base, status: "done", phase: last.phase, updatedAt: finishedAt, finishedAt, result: rec.plan.result }
        : { ...base, status: "failed", phase: last.phase, updatedAt: finishedAt, finishedAt, error: rec.plan.error };
    }
    const at = (elapsed / rec.ms) * rec.steps.length;
    const step = rec.steps[Math.floor(at)]!;
    return {
      ...base,
      status: step.phase === "queued" ? "queued" : "running",
      phase: step.phase,
      ...(step.package ? { package: step.package } : {}),
      ...(step.total ? { done: Math.floor((at % 1) * step.total), total: step.total } : {}),
      updatedAt: now,
    };
  }

  /**
   * Strut's packages (§16) over `state.indexes`: what is installed, search,
   * the indexes followed, install by name through them (the first whose
   * card lists the publisher, or the one `index` names) and uninstall, with
   * strut's refusals. An install publishes the package's apps, so the rail
   * lists them, and reports the secrets the store has no value for.
   */
  function packagesRoute(req: IncomingMessage, res: ServerResponse, path: string, url: URL, body: any) {
    const m = req.method;
    const actor = typeof req.headers["x-strut-actor"] === "string" ? req.headers["x-strut-actor"] : undefined;
    const info = (sub: (typeof state.followed)[number]) => {
      const ix = cardOf(sub);
      return ix
        ? { ...sub, read: { seq: 1, digest: `sha256:${"c".repeat(64)}`, at: new Date().toISOString(), url: sub.urls[0], publishers: new Set(ix.releases.map((r) => r.publisher)).size } }
        : { ...sub, error: `package_index_unreachable: no card for ${sub.key.slice(0, 8)}… at ${sub.urls.join(", ")}` };
    };
    const listed = (rec: (typeof state.installed)[number]) => {
      const full = (i: FakeRelease["items"][number]) => (i.kind === "concept" ? i.name : `${rec.release.package}/${i.name}`);
      return {
        package: rec.release.package,
        version: rec.release.version,
        digest: rec.release.digest,
        source: rec.source ?? { ref: `pk:${rec.release.key}/${rec.release.package}`, url: rec.release.urls[0] },
        ...(rec.commit ? { commit: rec.commit } : {}),
        secrets: readableSecrets(rec.release),
        ...(rec.release.requires?.optional?.length ? { optional: rec.release.requires.optional } : {}),
        ...(rec.release.provides ? { provides: rec.release.provides } : {}),
        // Strut's word on what it has no value for: its store, then its environment.
        ...(state.packagesOmitMissing
          ? {}
          : {
              missing: {
                secrets: requiredSecrets(rec.release).filter((s) => !state.deploymentSecrets.has(s) && !state.strutEnv.has(s)),
                ...(rec.release.requires?.images?.length ? { images: missingImages(rec.release, state.imagesAnswering) } : {}),
              },
            }),
        ...(!state.packagesOmitMissing && rec.release.requires?.images?.length ? { images: rec.release.requires.images } : {}),
        door: rec.door,
        items: rec.release.items.map((i) => ({
          kind: i.kind,
          name: full(i),
          ...(i.helper ? { helper: true } : {}),
          ...(i.kind === "concept" ? {} : { installed: "v1", active: rec.modified.includes(full(i)) ? "v2" : "v1" }),
          modified: rec.modified.includes(full(i)),
        })),
      };
    };
    /** The refusal set for the next write, once: true when it was sent. */
    const refused = () => {
      const r = state.refusePackage;
      state.refusePackage = null;
      if (r) send(res, r.status, { error: r.error });
      return !!r;
    };

    if (path === "/packages" && m === "GET") {
      // Each with its home (strut `homeOf`); a team's with what changed here, unless `light`.
      const light = url.searchParams.get("light") === "1";
      const subOf = (id: string) => state.subscriptions.flatMap((x) => [x, ...(x.parts ?? [])]).find((x) => x.id === id);
      const repoOf = (ref: string) => ref.replace(/^git\+[a-z]+:\/\//i, "").replace(/[@#].*$/, "").replace(/\/+$/, "").replace(/\.git$/, "");
      return send(res, 200, {
        packages: state.installed.map((rec) => {
          const out = listed(rec);
          const ref = out.source.ref;
          const sub = ref.startsWith("subscription:") ? subOf(ref.slice("subscription:".length)) : undefined;
          const home =
            rec.door === "repo" || ref.startsWith("git+")
              ? { repository: repoOf(ref) }
              : sub?.here
                ? { here: true }
                : sub?.peer
                  ? { peer: sub.peer }
                  : sub?.ref
                    ? { repository: repoOf(sub.ref) }
                    : { publisher: rec.release.package.split("/")[0] };
          const team = sub && (sub.peer || sub.here) ? sub : undefined;
          const changes = state.changesHere.get(rec.release.package);
          return {
            ...out,
            home,
            ...(team?.peer ? { team: { peer: team.peer, subscription: team.id } } : {}),
            ...(!light && (team || changes) ? { changes: changes ?? [] } : {}),
          };
        }),
      });
    }
    if (path === "/packages/indexes" && m === "GET") return send(res, 200, { indexes: state.followed.map(info) });
    const ix = path.match(/^\/packages\/indexes\/([^/]+)$/);
    if (ix && m === "PUT") {
      const sub = { ...(body ?? {}), id: decodeURIComponent(ix[1]!) };
      const problem = indexSubscriptionProblem(sub);
      if (problem) return send(res, 400, { error: `package_index_invalid: ${problem}` });
      const clean = { id: sub.id, key: sub.key, urls: [...sub.urls], ...(sub.label !== undefined ? { label: sub.label } : {}) };
      const at = state.followed.findIndex((s) => s.id === clean.id);
      if (at >= 0) state.followed[at] = clean;
      else state.followed.push(clean);
      return send(res, 200, info(clean));
    }
    if (ix && m === "DELETE") {
      const id = decodeURIComponent(ix[1]!);
      const at = state.followed.findIndex((s) => s.id === id);
      if (at < 0) return send(res, 404, { error: `this strut server follows no index "${id}"` });
      state.followed.splice(at, 1);
      return send(res, 200, { ok: true, id });
    }
    if (path === "/packages/search" && m === "GET") {
      const q = url.searchParams.get("q") ?? "";
      const limit = Math.min(Number(url.searchParams.get("limit")) || 50, 500);
      const packages: unknown[] = [];
      const errors: Array<{ index: string; error: string }> = [];
      for (const sub of state.followed) {
        const card = cardOf(sub);
        if (!card) errors.push({ index: sub.id, error: "package_index_unreachable: its card could not be read" });
        else for (const r of card.releases.filter((r) => matches(r, q))) packages.push({ ...r, items: undefined, index: sub.id });
      }
      // What each linked Stadeum keeps (its latest), unless `peers=0`.
      const peers =
        url.searchParams.get("peers") === "0"
          ? []
          : [...state.peerCatalogs].flatMap(([peer, releases]) =>
              releases.filter((r) => matches(r, q)).map((r) => ({ peer, package: r.package, version: r.version, digest: r.digest, ...(r.description ? { description: r.description } : {}) })),
            );
      return send(res, 200, { packages: packages.slice(0, limit), peers: peers.slice(0, limit), errors });
    }
    if (path === "/packages/install" && m === "POST") {
      const ref = body?.ref;
      // What strut refuses before anything starts: a body that is not one.
      if (body?.tokenSecret !== undefined) return send(res, 400, { error: TOKEN_SECRET_GONE });
      if (typeof ref !== "string" || !ref) return send(res, 400, { error: "ref is required" });
      if (body.digest !== undefined && !/^sha256:[0-9a-f]{64}$/.test(body.digest)) return send(res, 400, { error: "digest is sha256:<64 hex>" });
      if (body.wait !== undefined && typeof body.wait !== "boolean") return send(res, 400, { error: "wait is a boolean" });
      const plan = planInstall(ref, body, actor);
      const behind = body.wait === false && !state.installWaits;
      const rec = startInstall(ref, actor, plan, behind ? state.installMs : 0);
      // `wait: false`: the record at once, the install going on behind it; as strut, always still queued.
      if (behind) return send(res, 202, { install: { ...installView(rec, rec.startedAt), status: "queued", phase: "queued" } });
      return plan.status === 201 ? send(res, 201, plan.result) : send(res, plan.status, { error: plan.error });
    }
    if (path === "/packages/installs" && m === "GET") {
      const now = Date.now();
      return send(res, 200, { installs: state.installs.map((r) => installView(r, now)).reverse() });
    }
    const inst = path.match(/^\/packages\/installs\/([^/]+)$/);
    if (inst && m === "GET") {
      const rec = state.installs.find((r) => r.id === decodeURIComponent(inst[1]!));
      if (!rec) return send(res, 404, { error: `no install ${decodeURIComponent(inst[1]!)} here: an install's record is kept for an hour after it ends, and a restart forgets it` });
      return send(res, 200, installView(rec, Date.now()));
    }
    // The box's catalog and the pushes to it (strut specs/API.md, "Pushes"). The key is the publisher's; strut has one by its first release.
    const answer = (a: { status: number; body: unknown }) => send(res, a.status, a.body);
    const key = () => state.publisher?.key ?? "";
    if (path === "/packages/catalog" && m === "GET") return answer(catalogCard(state.team, key()));
    const channel = path.match(/^\/packages\/channels\/([^/]+)$/);
    if (channel && m === "PUT") {
      // `public: true` marks the channel public first, for good; moving `stable` moves `public` for a package it holds (Decided 28).
      const name = decodeURIComponent(channel[1]!);
      const isPublic = !!state.publisher?.publicChannels.includes(name);
      if (body?.public === false && isPublic) return send(res, 409, { error: `catalog_channel_public: ${name} is public — what was published stays published` });
      const moved = moveChannel(state.team, key(), name, body);
      if (moved.status !== 200) return answer(moved);
      if (body?.public === true && !isPublic) {
        const pub: FakePublisher = (state.publisher ??= { key: z32(), publicChannels: [] });
        pub.publicChannels.push(name);
        pub.public ??= z32();
      }
      const held = state.team.catalog!.channels.public;
      if (name === "stable" && typeof body.digest === "string" && held?.[body.package]) held[body.package] = body.digest;
      return send(res, 200, { ...moved.body, public: !!state.publisher?.publicChannels.includes(name) });
    }
    if (state.team.unsupported && path.startsWith("/packages/releases")) return send(res, 404, { error: "not found" });
    if (path === "/packages/releases" && m === "GET") return send(res, 200, { releases: listPushes(state.team) });
    const pushed = path.match(/^\/packages\/releases\/([^/]+)\/(diff|merge|decline)$/);
    if (pushed && pushed[2] === "diff" && m === "GET") return answer(pushDiff(state.team, decodeURIComponent(pushed[1]!)));
    if (pushed && pushed[2] !== "diff" && m === "POST") return answer(decidePush(state.team, key(), decodeURIComponent(pushed[1]!), pushed[2] as "merge" | "decline", actor));
    if (path === "/packages/repos/forks" && m === "GET") {
      // As strut (`Repos.forks`): by a repository's address or a package's `git+` ref, and only with a token to ask GitHub as.
      const asked = url.searchParams.get("url");
      if (!asked) return send(res, 400, { error: "url is the repository (https://github.com/acme/moonlander), or the git+ ref a package is installed from" });
      const ref = /^(?:git\+)?(https:\/\/[^@#\s]+?)\/*(?:@[^#\s]+)?(?:#([^\s]+))?$/.exec(asked);
      if (!ref) return send(res, 400, { error: `package_source_invalid: ${asked}: a git ref is git+https://host/org/repo[@<ref>][#<folder>]` });
      const token = (actor ? state.secrets.get(`${actor}/GITHUB_TOKEN`) : undefined) ?? state.deploymentSecrets.get("GITHUB_TOKEN");
      const forks = token ? (state.forks.get(ref[1]!.toLowerCase().replace(/\.git$/, "")) ?? []) : [];
      return send(res, 200, { forks: forks.filter((f) => f.push).map((f) => ({ name: f.name, url: f.url, ...(ref[2] ? { path: ref[2] } : {}) })) });
    }
    if (path === "/packages/repos" || path.startsWith("/packages/repos/")) return reposRoute(res, m, path, body, actor);
    if (path === "/packages/subscriptions" && m === "GET") return send(res, 200, { subscriptions: state.subscriptions.map(subscriptionInfo) });
    const sub = path.match(/^\/packages\/subscriptions\/([^/]+)(\/sync)?$/);
    if (sub) return subscriptionRoute(res, m, decodeURIComponent(sub[1]!), !!sub[2], url, body, actor);
    const commit = path.match(/^\/packages\/([^/]+)\/([^/]+)\/commit$/);
    if (commit) return commitRoute(res, m, `${decodeURIComponent(commit[1]!)}/${decodeURIComponent(commit[2]!)}`, body, actor);
    const one = path.match(/^\/packages\/([^/]+)\/([^/]+)$/);
    if (one && m === "DELETE") {
      const pkg = `${decodeURIComponent(one[1]!)}/${decodeURIComponent(one[2]!)}`;
      const at = state.installed.findIndex((p) => p.release.package === pkg);
      if (at < 0) return send(res, 404, { error: `package_not_installed: ${pkg} is not installed here` });
      const rec = state.installed[at]!;
      if (rec.door === "distro") return send(res, 409, { error: `package_distro_owned: ${pkg} was installed by the distro: only it updates or removes it` });
      if (state.opened.some((o) => o.package === pkg)) return send(res, 409, { error: repoOwned(pkg) });
      if (refused()) return;
      const items = listed(rec).items;
      const kept = items.filter((i) => i.modified).map((i) => ({ kind: i.kind, name: i.name, reason: i.kind === "concept" ? "edited here" : "a fork: its active version was made here" }));
      const removed = items.filter((i) => !i.modified).map((i) => ({ kind: i.kind, name: i.name }));
      state.installed.splice(at, 1);
      for (const app of removed.filter((i) => i.kind === "app")) {
        state.apps = state.apps.filter((a) => a.name !== app.name);
        state.appRecords.delete(app.name);
      }
      return send(res, 200, { ok: true, package: pkg, removed, kept });
    }
    send(res, 404, { error: "not found" });
  }

  /**
   * Commit… for a package whose home is a strut (strut
   * `GET|POST /packages/:publisher/:name/commit`): kept here (the box runs
   * it from its own catalog, or made it under its name and never released
   * it), a release onto the box's latest; followed from a linked Stadeum,
   * sent there, which takes it (`on`), holds it for review (`review`, a
   * 202), takes none (`off`, its 403), or isn't answering (`down`). A
   * locked edit the team changed since (`replaces`) goes only when named.
   */
  function commitRoute(res: ServerResponse, m: string | undefined, pkg: string, body: any, actor: string | undefined) {
    if (!/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(pkg)) return send(res, 400, { error: "package is publisher/name" });
    const nextPatch = (v?: string) => {
      const x = /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? "");
      return x ? `${x[1]}.${x[2]}.${Number(x[3]) + 1}` : undefined;
    };
    const rec = state.installed.find((p) => p.release.package === pkg);
    const sub = rec?.source?.ref.startsWith("subscription:") ? state.subscriptions.find((x) => `subscription:${x.id}` === rec.source!.ref) : undefined;
    const changes = state.changesHere.get(pkg) ?? [];
    const opened = state.opened.find((o) => o.package === pkg);
    let home: { here: true } | { peer: string };
    if (opened) return send(res, 409, { error: `package_commit_repository: ${pkg} is opened from ${opened.url}: its Commit… is POST /packages/repos/${pkg}/commit` });
    if (sub?.here || (!rec && state.publisher?.name === pkg.split("/")[0] && changes.length)) home = { here: true };
    else if (sub?.peer) home = { peer: sub.peer };
    else return send(res, 409, { error: `package_commit_no_home: ${pkg} is not kept here or followed from another strut server, so no Commit… here sends it anywhere` });
    const base = rec ? { version: rec.release.version, digest: rec.release.digest } : undefined;
    const message = state.commitMessages.get(pkg);

    if (m === "GET") {
      if ("here" in home) return send(res, 200, { package: pkg, home, version: base ? nextPatch(base.version) : "1.0.0", ...(base ? { base } : {}), changes, ...(message ? { message } : {}) });
      const there = state.peerSettings.get(home.peer);
      return send(res, 200, {
        package: pkg,
        home,
        ...(base ? { base } : {}),
        changes,
        reachable: !there?.down,
        ...(there?.down ? {} : { membersPush: there?.membersPush ?? "off" }),
        ...(message ? { message } : {}),
      });
    }
    if (m !== "POST") return send(res, 404, { error: "not found" });
    state.commits.push({ package: pkg, ...(actor ? { actor } : {}), body });
    if (typeof body?.message !== "string" || !body.message.trim()) return send(res, 400, { error: "message is what changed, in the person's words" });
    const replace: string[] = Array.isArray(body.replace) ? body.replace : [];
    if (!changes.some((c) => c.change !== "set-aside")) return send(res, 409, { error: `release_present: ${pkg} has nothing changed here` });
    const version = (base ? nextPatch(base.version) : "1.0.0") ?? "1.0.0";
    const digest = releaseDigest(pkg, version);
    const spent = () => {
      state.changesHere.delete(pkg);
      state.commitMessages.delete(pkg);
    };
    if ("here" in home) {
      // Onto the box's own latest, with the message on its record; the box's own subscription runs it.
      const team = state.team;
      const catalog = (team.catalog ??= { seq: 0, packages: {}, channels: {} });
      (catalog.packages[pkg] ??= { releases: [] }).releases.unshift({ version, digest });
      (catalog.channels.main ??= {})[pkg] = digest;
      catalog.seq += 1;
      team.pushes.push({ package: pkg, version, digest, ...(base ? { base: base.digest } : {}), ...(actor ? { actor } : {}), at: new Date().toISOString(), state: "main" });
      if (rec) rec.release = { ...rec.release, version, digest };
      spent();
      return send(res, 201, { package: pkg, version, digest, state: "main", ...(base ? { base: base.digest } : {}) });
    }
    const peer = home.peer;
    const there = state.peerSettings.get(peer);
    if (there?.down) return send(res, 502, { error: `release_unreachable: the peer ${peer}: fetch failed` });
    if ((there?.membersPush ?? "off") === "off") return send(res, 403, { error: `release_push_off: ${peer} takes no pushes from its members` });
    const unnamed = changes.filter((c) => c.replaces && !replace.includes(c.name)).map((c) => c.name);
    if (unnamed.length) return send(res, 409, { error: `release_conflict: the team changed ${unnamed.join(", ")} since your locked edit: name it in replace to send yours over it`, current: base?.digest ?? null });
    const waiting = there!.membersPush === "review";
    if (waiting) sub!.pushed = [...(sub!.pushed ?? []), digest];
    else {
      // In at once: the linked Stadeum's latest, which this box's subscription takes.
      const kept = state.peerCatalogs.get(peer)!;
      const at = kept.findIndex((r) => r.package === pkg);
      if (at >= 0) kept[at] = { ...kept[at]!, version, digest };
      rec!.release = { ...rec!.release, version, digest };
    }
    spent();
    return send(res, waiting ? 202 : 201, { package: pkg, version, digest, state: waiting ? "waiting" : "main", ...(base ? { base: base.digest } : {}), to: peer });
  }

  /**
   * The box as a publisher (strut `src/packages/publisher.ts`) and its
   * listings (`publisher-listings.ts`): its name, set once and minting the
   * key; one line per followed index, "listed" read off that index's card;
   * a request sent to the index's desk (`strut-listings.ts`), its answer
   * kept, strut's refusals before it word for word where they matter.
   */
  function publisherRoute(req: IncomingMessage, res: ServerResponse, path: string, body: any) {
    const m = req.method;
    const actor = typeof req.headers["x-strut-actor"] === "string" ? req.headers["x-strut-actor"] : undefined;
    const info = (p: FakePublisher) => ({
      key: p.key,
      ...(p.name ? { name: p.name } : {}),
      host: "self",
      createdAt: "2026-11-20T12:00:00.000Z",
      ...(p.public ? { public: p.public } : {}),
      publicChannels: p.publicChannels,
      ...(p.membersPush ? { membersPush: p.membersPush } : {}),
    });
    const ensure = () => (state.publisher ??= { key: z32(), publicChannels: [] });
    const deskOf = (id: string) => {
      const sub = state.followed.find((s) => s.id === id);
      return { sub, ix: sub ? cardOf(sub) : undefined };
    };
    /** An index reads a repository as anyone would: no token, the package its name says. */
    const readAsAnyone = (name: string, ref: string) => {
      const got = readRepo(ref, { token: () => undefined, branch: true });
      if ("error" in got) return got.error.replace(/^[a-z_]+: /, "");
      return got.release.package === name ? undefined : `${ref} holds ${got.release.package}, not ${name}`;
    };
    /** Send a request to the index, and keep its answer as strut does. */
    const askIndex = (id: string, fields: Omit<FakeListingRecord, "index" | "indexKey" | "prefix" | "status" | "at" | "reason">, remove: boolean) => {
      const { sub, ix } = deskOf(id);
      const pub = state.publisher!;
      let answer: FakeIndexAnswer;
      if (!ix) answer = { status: 502, body: { error: `listing_index_unreachable: ${sub!.urls[0]}: fetch failed` } };
      else
        answer = decideListing(ix.desk!, { prefix: pub.name!, key: pub.public!, ...(fields.base ? { base: fields.base } : {}), ...(fields.description !== undefined ? { description: fields.description } : {}), ...(fields.url !== undefined ? { url: fields.url } : {}), ...(fields.repos ? { repos: fields.repos } : {}), ...(remove ? { remove: true as const } : {}) }, {
          used: pub.publicChannels.length > 0 || fields.live === true,
          readRepo: readAsAnyone,
        });
      const error = typeof answer.body.error === "string" ? answer.body.error : undefined;
      const said = answer.body.status;
      const record: FakeListingRecord = {
        index: id,
        indexKey: sub!.key,
        prefix: pub.name!,
        ...fields,
        status: error ? (/^listing_refused:/.test(error) ? "refused" : "error") : said === "listed" || said === "pending" || said === "removed" ? said : "error",
        ...(error ? { reason: error } : typeof answer.body.reason === "string" ? { reason: answer.body.reason } : {}),
        at: new Date().toISOString(),
      };
      state.listingRecords[id] = record;
      if (answer.status < 300) return send(res, answer.status, { ...answer.body, record });
      return send(res, answer.status < 500 ? answer.status : 502, { error: error ?? `the index answered ${answer.status}`, record });
    };
    const refuse = (err: string) => {
      const code = /^([a-z_]+):/.exec(err)?.[1] ?? "";
      return send(res, ({ publisher_no_name: 409, listing_nothing_public: 409, listing_invalid: 400, listing_no_route: 409, package_index_unknown: 404 } as Record<string, number>)[code] ?? 500, { error: err });
    };

    if (path === "/publisher" && m === "GET") return state.publisher ? send(res, 200, info(state.publisher)) : send(res, 404, { error: "this strut server has no publisher key yet: POST /publisher, or publish a package" });
    if (path === "/publisher" && m === "PUT") {
      // `{ name?, membersPush? }`, at least one.
      if (body?.name === undefined && body?.membersPush === undefined) return send(res, 400, { error: "name or membersPush is required" });
      if (body.name !== undefined && (typeof body.name !== "string" || !PUBLISHER_NAME.test(body.name))) {
        return send(res, 400, { error: "name is the publisher's prefix segment, lowercase [a-z][a-z0-9-]* (`stakwork` in `stakwork/tools`)" });
      }
      if (body.membersPush !== undefined && !["off", "review", "on"].includes(body.membersPush)) return send(res, 400, { error: 'membersPush is "off", "review" or "on"' });
      const pub = ensure();
      if (body.name !== undefined) pub.name = body.name;
      if (body.membersPush === "off") delete pub.membersPush;
      else if (body.membersPush !== undefined) pub.membersPush = body.membersPush;
      return send(res, 200, info(pub));
    }
    if (path === "/publisher/listings" && m === "GET") {
      const pub = state.publisher;
      return send(res, 200, {
        listings: state.followed.map((sub) => {
          const ix = cardOf(sub);
          const asked = state.listingRecords[sub.id];
          const row = pub?.name && ix?.desk ? ix.desk.rows[pub.name] : undefined;
          return {
            index: sub.id,
            ...(sub.label !== undefined ? { label: sub.label } : {}),
            indexKey: sub.key,
            ...(ix?.desk ? { requests: sub.urls[0]!.replace(/\/index\/catalog$/, "/index/requests") } : {}),
            listed: !!row && !!pub?.public && row.key === pub.public,
            ...(row ? { row } : {}),
            ...(row && row.key !== pub?.public ? { heldBy: row.key } : {}),
            ...(ix ? {} : { cardError: `package_index_unreachable: no card for ${sub.key.slice(0, 8)}… at ${sub.urls.join(", ")}` }),
            ...(asked ? { asked } : {}),
          };
        }),
      });
    }
    if (path === "/publisher/listings" && m === "POST") {
      state.listingAsks.push({ ...(actor ? { actor } : {}), body });
      if (typeof body?.index !== "string") return send(res, 400, { error: "index is the id of an index this strut server follows (GET /packages/indexes)" });
      if (typeof body.base !== "string") return send(res, 400, { error: "base is where this server is reached: an origin and at most one path segment (https://<swarm>:3355/lab)" });
      const { sub, ix } = deskOf(body.index);
      if (!sub) return refuse(`package_index_unknown: this strut server follows no index "${body.index}"`);
      const name = state.publisher?.name;
      if (!name) return refuse("publisher_no_name: set the publisher's name first — it is the name an index lists");
      const badRepos = body.repos === undefined ? undefined : reposProblem(name, body.repos, { local: true });
      if (badRepos) return refuse(`listing_invalid: ${badRepos}`);
      const inGit = !!body.repos && Object.keys(body.repos).length > 0;
      if (body.live !== true && !inGit && !state.publisher!.publicChannels.length) {
        return refuse(`listing_nothing_public: this strut server has made no package under ${name}/ public — make one public, name the packages it keeps in git (repos), or ask for its public view (live: true)`);
      }
      const badBase = baseProblem(body.base, { allowHttp: true });
      if (badBase) return refuse(`listing_invalid: ${badBase}`);
      if (ix && !ix.desk) return refuse(`listing_no_route: the index "${sub.id}" serves its card as a file, not from an index strut server — ask its operator to list this server`);
      state.publisher!.public ??= z32();
      return askIndex(sub.id, { base: normalizeBase(body.base), ...(body.description ? { description: body.description } : {}), ...(body.url ? { url: body.url } : {}), ...(body.live !== undefined ? { live: body.live } : {}), ...(body.repos !== undefined ? { repos: body.repos } : {}) }, false);
    }
    const one = path.match(/^\/publisher\/listings\/([^/]+)$/);
    if (one && m === "DELETE") {
      const id = decodeURIComponent(one[1]!);
      state.listingAsks.push({ ...(actor ? { actor } : {}), body: { remove: id } });
      const { sub, ix } = deskOf(id);
      if (!sub) return refuse(`package_index_unknown: this strut server follows no index "${id}"`);
      if (!state.publisher?.name) return refuse("publisher_no_name: set the publisher's name first — it is the name an index lists");
      if (!state.publisher.public) return send(res, 409, { error: "publisher_not_public: nothing of this server's is public yet" });
      if (ix && !ix.desk) return refuse(`listing_no_route: the index "${id}" serves its card as a file, not from an index strut server — ask its operator to list this server`);
      return askIndex(id, {}, true);
    }
    send(res, 404, { error: "not found" });
  }

  /** Strut's refusal of any other door's write to a package opened here as a repo. */
  const repoOwned = (pkg: string) =>
    `package_repo_owned: ${pkg} is opened here as a git repo, which changes it through its commits alone — Pull brings in the repo's changes; to install it from elsewhere, close the repo (Packages → Repos) and uninstall it first`;

  /**
   * A package worked on as a git repo (strut `src/packages/repos.ts`): Open
   * reads the branch with the actor's own token for its host, then the
   * deployment's, and installs it through the repo's door; the edits a test
   * puts on `state.opened` are what a diff shows and a Commit pushes, with
   * that token, straight to the branch (never over a branch that moved) or
   * to a new one with a pull request; Pull commits the edits first, then
   * merges, or stops on `state.pullConflict`; Close forgets it, its
   * package installed still. Strut's refusals, word for word where it
   * matters.
   */
  function reposRoute(res: ServerResponse, m: string | undefined, path: string, body: any, actor: string | undefined) {
    const sha = () => randomBytes(20).toString("hex");
    const now = () => new Date().toISOString();
    const tokenFor = (url: string) => {
      const secret = secretOfHost(url);
      return secret ? ((actor ? state.secrets.get(`${actor}/${secret}`) : undefined) ?? state.deploymentSecrets.get(secret)) : undefined;
    };
    const pushedTo = (o: FakeOpened) => {
      const refs = state.repos.get(o.url.toLowerCase().replace(/\.git$/, ""))?.refs ?? {};
      const branch = Object.keys(refs).find((b) => refs[b]!.commit === o.commit);
      return branch ? { pushedTo: branch } : {};
    };
    const view = (o: FakeOpened) => ({
      package: o.package,
      ...(o.version ? { version: o.version } : {}),
      url: o.url,
      branch: o.branch,
      ...(o.path ? { path: o.path } : {}),
      ref: o.ref,
      commit: o.commit,
      digest: o.digest,
      openedAt: o.openedAt,
      ...(o.by ? { by: o.by } : {}),
      workdir: `/data/packages/work/${o.package}`,
      // On the branch: the commit is the branch's as the working copy has it; else the branch a Commit pushed it to.
      onBranch: o.commit === o.base,
      ...(o.commit !== o.base ? pushedTo(o) : {}),
      added: o.added,
      forked: o.forked,
      deleted: o.deleted,
      ...(o.conflict ? { conflict: o.conflict } : {}),
      ...(o.merge ? { merge: o.merge } : {}),
      ...(o.message ? { message: o.message } : {}),
    });
    const installResult =(release: FakeRelease, ref: string, status: string) => ({
      package: release.package,
      digest: release.digest,
      packages: [{ package: release.package, version: release.version, digest: release.digest, source: { ref }, status, items: release.items.map((i) => ({ kind: i.kind, name: i.name, status })) }],
      missing: { secrets: requiredSecrets(release).filter((s) => !state.deploymentSecrets.has(s) && !state.strutEnv.has(s)).sort(), binaries: [], runtimes: [], images: missingImages(release, state.imagesAnswering) },
      warnings: release.warnings ?? [],
    });
    /** The package's install through the repo's door, at the remote's commit. */
    const apply = (o: FakeOpened, release: FakeRelease, commit: string) => {
      const here = state.installed.find((p) => p.release.package === o.package);
      const rec = { release: structuredClone(release), door: "repo" as const, ...(actor ? { actor } : {}), source: { ref: o.ref }, commit, modified: here?.modified ?? [] };
      if (here) state.installed[state.installed.indexOf(here)] = rec;
      else state.installed.push(rec);
      for (const app of release.detail?.apps ?? []) publish(`${o.package}/${app.name}`, app.title);
    };
    const edits = (o: FakeOpened) => [...o.added.map((i) => ({ ...i, status: "added" as const })), ...o.forked.map((i) => ({ ...i, status: "modified" as const })), ...o.deleted.map((i) => ({ ...i, status: "deleted" as const }))];
    const diffOf = (o: FakeOpened) => {
      const files = edits(o).map((e) => {
        const short = e.name.startsWith(`${o.package}/`) ? e.name.slice(o.package.length + 1) : e.name;
        const file = { workflow: `workflows/${short}.json`, step: `steps/${short}.ts`, app: `apps/${short}/index.html`, concept: `concepts/${short}.md` }[e.kind];
        return { path: o.path ? `${o.path}/${file}` : file, status: e.status };
      });
      const patch = files.map((f) => `diff --git a/${f.path} b/${f.path}\n--- ${f.status === "added" ? "/dev/null" : `a/${f.path}`}\n+++ ${f.status === "deleted" ? "/dev/null" : `b/${f.path}`}\n@@ -1 +1 @@\n-before\n+after\n`).join("");
      return { files, stat: files.length ? ` ${files.length} file${files.length === 1 ? "" : "s"} changed` : "", patch };
    };

    if (path === "/packages/repos" && m === "GET") return send(res, 200, { repos: state.opened.map(view) });
    if (path === "/packages/repos" && m === "POST") {
      if (body?.tokenSecret !== undefined) return send(res, 400, { error: TOKEN_SECRET_GONE });
      const str = (v: unknown) => v === undefined || typeof v === "string";
      if (typeof body?.url !== "string" || !body.url || !str(body.ref) || !str(body.path)) {
        return send(res, 400, { error: "url is the repository (https://github.com/acme/moonlander); ref (a branch) and path (the folder holding strut.yaml) are strings" });
      }
      const url = body.url.replace(/\/+$/, "");
      const ref = `git+${url}${body.ref ? `@${body.ref}` : ""}${body.path ? `#${body.path}` : ""}`;
      const got = readRepo(ref, { token: (name) => (actor ? state.secrets.get(`${actor}/${name}`) : undefined) ?? state.deploymentSecrets.get(name), branch: true });
      if ("error" in got) {
        const code = /^([a-z_]+):/.exec(got.error)?.[1];
        if (code === "package_repo_denied") return send(res, 502, { error: `package_repo_unreachable: could not fetch ${url}: fatal: could not read Username for 'https://${new URL(url).host}': terminal prompts disabled` });
        if (code === "package_repo_not_found") return send(res, 502, { error: `package_repo_unreachable: could not fetch ${url}: remote: Repository not found.` });
        if (code === "package_ref_not_found") return send(res, 400, { error: `package_repo_branch: ${body.ref} is not a branch of ${url}: a repo is opened on a branch, which Commit and Pull follow` });
        return send(res, got.status, { error: got.error });
      }
      const pkg = got.release.package;
      const repo = state.repos.get(url.toLowerCase().replace(/\.git$/, ""))!;
      const branch = body.ref ?? repo.defaultBranch;
      if (state.opened.some((o) => o.package === pkg)) return send(res, 409, { error: `package_repo_open: ${pkg} is opened here already — one repo per package` });
      const here = state.installed.find((p) => p.release.package === pkg);
      if (here && here.door !== "repo") {
        return send(res, 409, {
          error: `package_conflict: ${pkg} is installed here already (${here.door === "distro" ? "by the distro" : `from ${here.source?.ref ?? "a package"}`}) — uninstall it first (DELETE /packages/${pkg}), then open its repo`,
        });
      }
      const o: FakeOpened = {
        package: pkg,
        ...(got.release.version ? { version: got.release.version } : {}),
        url,
        branch,
        ...(body.path ? { path: body.path } : {}),
        ref: `git+${url}@${branch}${body.path ? `#${body.path}` : ""}`,
        commit: got.commit,
        digest: got.release.digest,
        openedAt: now(),
        ...(actor ? { by: actor } : {}),
        added: [],
        forked: [],
        deleted: [],
        base: got.commit,
        unpushed: false,
      };
      apply(o, got.release, got.commit);
      state.opened.push(o);
      return send(res, 201, { ...view(o), install: installResult(got.release, o.ref, here ? "present" : "installed") });
    }
    const one = path.match(/^\/packages\/repos\/([^/]+)\/([^/]+)(\/diff|\/commit|\/pull)?$/);
    if (!one) return send(res, 404, { error: "not found" });
    const pkg = `${decodeURIComponent(one[1]!)}/${decodeURIComponent(one[2]!)}`;
    const o = state.opened.find((r) => r.package === pkg);
    const what = one[3];
    if (!o) {
      if (!what && m === "GET") return send(res, 404, { error: `${pkg} is not opened here as a repo` });
      if (!what && m === "DELETE") return send(res, 404, { error: `${pkg} is not opened here as a repo` });
      return send(res, 404, { error: `package_repo_not_open: ${pkg} is not opened here as a repo (POST /packages/repos)` });
    }
    const merging = () => send(res, 409, { error: `package_repo_merging: a pull's merge waits in the working copy (${(o.conflict ?? []).join(", ") || "resolved"}) — resolve it and Pull` });
    const remote = state.repos.get(o.url.toLowerCase().replace(/\.git$/, ""))!;

    if (!what && m === "GET") return send(res, 200, view(o));
    if (!what && m === "DELETE") {
      state.opened.splice(state.opened.indexOf(o), 1);
      return send(res, 200, { ok: true });
    }
    if (what === "/diff" && m === "GET") return o.merge ? merging() : send(res, 200, diffOf(o));
    if (what === "/commit" && m === "POST") {
      if (typeof body?.message !== "string" || !body.message.trim() || (body.branch !== undefined && typeof body.branch !== "string") || (body.pr !== undefined && typeof body.pr !== "boolean")) {
        return send(res, 400, { error: "message is the commit message; branch (where to push — the followed branch pushes straight to it) is a string, pr a boolean" });
      }
      if (o.merge) return merging();
      const diff = diffOf(o);
      if (!diff.files.length && !o.unpushed) return send(res, 200, { package: pkg, committed: false, commit: o.commit, diff, stamped: [] });
      // The commit is made in the working copy first: a push refused leaves it there for the next Commit.
      o.unpushed = true;
      if (secretOfHost(o.url) && !tokenFor(o.url)) {
        return send(res, 403, { error: `no_push_permission: the push to ${o.url} was refused — fatal: could not read Username for 'https://${new URL(o.url).host}': terminal prompts disabled` });
      }
      const straight = body.branch === o.branch;
      const tip = remote.refs[o.branch];
      if (straight && tip?.commit !== o.base) {
        return send(res, 409, { error: `push_rejected: the push to ${o.url} was rejected — ! [rejected] ${o.branch} -> ${o.branch} (fetch first): Pull, then Commit again` });
      }
      const commit = sha();
      const branch = straight ? o.branch : (body.branch ?? `strut/${pkg.split("/")[1]}-${commit.slice(0, 7)}`);
      const release = structuredClone(tip?.release ?? state.installed.find((p) => p.release.package === pkg)!.release);
      remote.refs[branch] = { commit, release };
      const onGithub = new URL(o.url).host.toLowerCase() === "github.com";
      const pr = !straight && onGithub && body.pr !== false ? { url: `${o.url}/pull/${42 + state.pushes.filter((p) => p.pr).length}`, number: 42 + state.pushes.filter((p) => p.pr).length, created: true } : undefined;
      state.pushes.push({ package: pkg, branch, message: body.message.trim(), ...(actor ? { actor } : {}), ...(pr ? { pr: pr.number } : {}) });
      const stamped = [...o.added, ...o.forked];
      Object.assign(o, { commit, added: [], forked: [], deleted: [], unpushed: false, ...(straight ? { base: commit } : {}) });
      delete o.message;
      const installed = state.installed.find((p) => p.release.package === pkg);
      if (installed) installed.commit = commit;
      return send(res, 201, {
        package: pkg,
        committed: true,
        commit,
        branch,
        pushed: true,
        ...(pr ? { pr } : {}),
        ...(!straight && !pr ? { prSkipped: body.pr === false ? "pr: false" : `${new URL(o.url).host} is not GitHub` } : {}),
        diff,
        stamped,
        install: installResult(release, o.ref, "present"),
      });
    }
    if (what === "/pull" && m === "POST") {
      // What was edited here is committed first: git has both sides.
      const local = !o.merge && edits(o).length ? sha() : undefined;
      if (local) o.unpushed = true;
      // The edits committed here took the saved message: it goes.
      if (local) delete o.message;
      if (state.pullConflict) {
        Object.assign(o, { conflict: [...state.pullConflict], merge: o.merge ?? local ?? sha() });
        return send(res, 409, {
          error: `package_repo_conflict: git could not merge ${state.pullConflict.join(", ")} — resolve the conflict in the working copy and Pull again; nothing was installed`,
          package: pkg,
          commit: o.commit,
          ...(local ? { local } : {}),
          conflict: [...state.pullConflict],
        });
      }
      const tip = remote.refs[o.branch]!;
      if (tip.commit === o.base && !local && !o.merge && !o.unpushed) return send(res, 200, { package: pkg, commit: o.commit });
      const commit = o.unpushed ? sha() : tip.commit;
      apply(o, tip.release, commit);
      Object.assign(o, { commit, base: tip.commit, digest: tip.release.digest, ...(tip.release.version ? { version: tip.release.version } : {}), added: [], forked: [], deleted: [] });
      delete o.conflict;
      delete o.merge;
      return send(res, 200, { package: pkg, commit, ...(local ? { local } : {}), install: installResult(tip.release, o.ref, "updated") });
    }
    return send(res, 404, { error: "not found" });
  }

  /**
   * A `git+` ref read as strut reads it (`src/packages/git-source.ts`): the
   * repository by its address, the branch (or, outside a subscription, a
   * tag) after @, the package at the root or in the folder after #. A
   * private repository is read only with the token for its host (strut
   * `src/git-hosts.ts`: the secret that serves it); `token` is how this
   * read finds that secret's value. Strut's refusals, word for word where
   * it matters.
   */
  function readRepo(ref: string, opts: { token: (name: string) => string | undefined; branch?: boolean }):
    | { release: FakeRelease; commit: string }
    | { status: number; error: string } {
    const m = /^git\+(https?:\/\/[^@#?]+?)\/*(?:@([^#]+))?(?:#(.+))?$/.exec(ref);
    if (!m) return { status: 400, error: `package_source_invalid: ${ref}: a git ref is git+https://host/org/repo[@<ref>][#<folder>]` };
    const [, url, rev, folder] = m as unknown as [string, string, string | undefined, string | undefined];
    const repo = state.repos.get(url.toLowerCase().replace(/\.git$/, ""));
    if (!repo) return { status: 404, error: `package_repo_not_found: ${ref}: no repository at ${url}` };
    const secret = secretOfHost(url);
    if (repo.private && !(secret && opts.token(secret))) {
      const host = new URL(url).host.toLowerCase();
      return {
        status: 403,
        error: secret
          ? `package_repo_denied: ${ref}: ${url} asked for credentials — the repository is private or does not exist; set the secret ${secret} to a token that can read it`
          : `package_repo_denied: ${ref}: ${url} asked for credentials — the repository is private or does not exist, and no secret serves ${host} here: a package declares the one that does (provides.git in its strut.yaml)`,
      };
    }
    const name = rev ?? repo.defaultBranch;
    const at = repo.refs[name];
    if (!at || (opts.branch && at.tag)) {
      return {
        status: 404,
        error: opts.branch
          ? `package_ref_not_found: ${ref}: no branch "${name}" in ${url} — a subscription follows a branch, not a tag or a commit`
          : `package_ref_not_found: ${ref}: no branch, tag or commit "${name}" in ${url}`,
      };
    }
    if ((folder ?? "") !== (repo.folder ?? "")) {
      const where = folder ? `the folder ${folder}` : "the repository's root";
      return { status: 400, error: `package_source_invalid: ${ref}: ${where} at ${at.commit} holds no strut.yaml${folder ? "" : " — a package in a folder is named with #<folder> after the ref"}` };
    }
    return { release: at.release, commit: at.commit };
  }

  /** A bundle's part's id (strut `partIdOf`): the bundle's, a `/`, the repository's name and a hash of where the package is, the same at any branch. */
  function partIdOf(bundle: string, ref: string): string {
    const m = /^git\+https?:\/\/([^@#?]+?)\/*(?:@[^#]+)?(?:#(.+))?$/.exec(ref);
    const path = (m?.[1] ?? ref).toLowerCase().replace(/\.git$/, "");
    const name = path.split("/").pop()!.replace(/[^a-z0-9._-]+/g, "-");
    return `${bundle}/${name}-${createHash("sha256").update(path + (m?.[2] ? `#${m[2]}` : "")).digest("hex").slice(0, 8)}`;
  }

  /** Every subscription here, and every part of a bundle among them: who may hold a package (strut's `holders`). */
  function holders(): Set<string> {
    const out = new Set<string>();
    for (const s of state.subscriptions) {
      out.add(s.id);
      for (const r of s.applied?.bundle?.refs ?? []) out.add(partIdOf(s.id, r));
    }
    return out;
  }

  /** A bundle's part as strut reads it: at the ref the bundle lists, and the bundle's person's (strut's `partOf`). */
  function partAs(bundle: FakeSubscription, part: FakeSubscription, ref: string): FakeSubscription {
    const out: FakeSubscription = { ...part, ref };
    delete out.actor;
    return bundle.actor ? { ...out, actor: bundle.actor } : out;
  }

  /** What strut files under `subscription:<id>`, and a bundle's parts' under `subscription:<id>/…`. */
  const under = (id: string, p: { source?: { ref: string } }) => p.source?.ref === `subscription:${id}` || !!p.source?.ref.startsWith(`subscription:${id}/`);

  /**
   * A subscription as `GET /packages/subscriptions` answers it: never a
   * token (a branch shows the secret that serves its host, when one does),
   * the packages it installed as the box has them. A bundle's has its
   * parts, each as a subscription to its ref alone reports, and their
   * packages, waits and holds together.
   */
  function subscriptionInfo(s: FakeSubscription): any {
    const { parts, ...rest } = s;
    const secret = s.ref ? secretOfHost(s.ref.replace(/^git\+/, "").replace(/[@#].*$/, "")) : undefined;
    const base = { ...rest, ...(secret ? { tokenSecret: secret } : {}) };
    const refs = s.applied?.bundle?.refs;
    if (!refs) {
      return {
        ...base,
        packages: state.installed
          .filter((p) => p.source?.ref === `subscription:${s.id}`)
          .map((p) => ({ package: p.release.package, version: p.release.version, digest: p.release.digest, diverged: p.modified })),
      };
    }
    const infos = refs.map((ref) => {
      const id = partIdOf(s.id, ref);
      return subscriptionInfo(partAs(s, parts?.find((p) => p.id === id) ?? { id, ref, warnings: [] }, ref));
    });
    const secrets = [...new Set(infos.flatMap((p) => p.waiting?.secrets ?? []))].sort();
    const held = infos.flatMap((p) => p.held ?? []);
    return { ...base, packages: infos.flatMap((p) => p.packages), ...(secrets.length ? { waiting: { secrets } } : {}), ...(held.length ? { held } : {}), parts: infos };
  }

  /** The most pressing of several reads' statuses (strut's `pressing`). */
  const pressing = (all: string[]) => {
    const order = ["current", "applied", "held", "waiting", "error"];
    return all.reduce((a, b) => (order.indexOf(b) > order.indexOf(a) ? b : a), "current");
  };

  /**
   * The release a catalog's subscription is at (strut `syncCatalog`): a
   * linked Stadeum's latest of the package, or the box's own (`main`).
   */
  function catalogRelease(s: FakeSubscription): { release: FakeRelease; commit: undefined } | { error: string } {
    if (s.peer) {
      const release = state.peerCatalogs.get(s.peer)?.find((r) => r.package === s.package);
      return release ? { release, commit: undefined } : { error: `package_not_published: ${s.peer} keeps no ${s.package} on its latest` };
    }
    const digest = state.team.catalog?.channels.main?.[s.package!];
    const r = digest && state.team.catalog!.packages[s.package!]!.releases.find((x) => x.digest === digest);
    if (!r) return { error: `package_not_published: this strut server's latest holds no ${s.package}` };
    const publisher = s.package!.split("/")[0]!;
    return { release: { package: s.package!, publisher, key: state.publisher?.key ?? "", urls: [], version: r.version, digest: r.digest, items: [] }, commit: undefined };
  }

  /**
   * One read of a subscription (strut `syncGit`): the branch read with its
   * person's own token for its host alone (nobody's: the deployment's),
   * then a package another subscription holds left to it, the secrets gate
   * on what its runs would read, then one install through the distro's
   * door, as its person, walking strut's phases over `installMs`. A
   * bundle's reads each part in turn (`syncBundle`). Answers once done.
   */
  async function syncSubscription(s: FakeSubscription): Promise<any> {
    const at = () => new Date().toISOString();
    const from = s.applied?.commit;
    const own = (name: string) => (s.actor ? state.secrets.get(`${s.actor}/${name}`) : state.deploymentSecrets.get(name));
    const got = s.ref ? readRepo(s.ref, { token: own, branch: true }) : catalogRelease(s);
    const fail = (error: string, to?: string) => {
      Object.assign(s, { error, checkedAt: at() });
      return { id: s.id, status: "error", ...(from ? { from } : {}), ...(to ? { to } : {}), error };
    };
    if ("error" in got) {
      const name = s.ref ? secretOfHost(s.ref.replace(/^git\+/, "").replace(/[@#].*$/, "")) : undefined;
      return fail(
        s.actor && name && got.error.startsWith("package_repo_denied:")
          ? `${got.error} — this subscription is ${s.actor}'s, and is read with their own ${name} alone (never the deployment's), which they have not set: they set it (PUT /actors/${encodeURIComponent(s.actor)}/secrets/${name}), or a person who has one makes the subscription again (PUT /packages/subscriptions/${encodeURIComponent(s.id.split("/")[0]!)}) and it is theirs`
          : got.error,
      );
    }
    const { release, commit: to } = got;
    if (release.bundle) {
      if (s.id.includes("/")) return fail(`package_is_bundle: ${s.ref} holds the bundle ${release.package}, and a bundle lists packages, not bundles — list the packages it lists instead`, to);
      return syncBundle(s, release, to!);
    }
    const mine = state.installed.filter((p) => p.source?.ref === `subscription:${s.id}`);
    // What its last read left stays until this one ends, as strut writes its state once done.
    const left = () => {
      delete s.error;
      delete s.held;
      delete s.waiting;
    };
    // One package, one subscription: one another subscription here holds is left to it.
    const here = state.installed.find((p) => p.release.package === release.package);
    const holder = here?.source?.ref.startsWith("subscription:") ? here.source.ref.slice("subscription:".length) : undefined;
    if (holder && holder !== s.id && holders().has(holder)) {
      left();
      Object.assign(s, { held: [{ package: release.package, by: `subscription:${holder}` }], applied: { ref: s.ref, commit: to, digest: release.digest, at: at(), packages: [] }, checkedAt: at() });
      return { id: s.id, status: "held", ...(from ? { from } : {}), to, held: s.held };
    }
    const read = (name: string) => (s.actor ? state.secrets.get(`${s.actor}/${name}`) : undefined) ?? state.deploymentSecrets.get(name) ?? (state.strutEnv.has(name) ? "from strut's environment" : undefined);
    const missing = (release.requires?.secrets ?? []).filter((n) => !read(n)).sort();
    if (missing.length) {
      // It waits: nothing of it is installed, and what it installed before goes out.
      state.installed = state.installed.filter((p) => !mine.includes(p));
      left();
      Object.assign(s, { waiting: { secrets: missing }, applied: { ref: s.ref, commit: to, digest: release.digest, at: at(), packages: [] }, checkedAt: at() });
      return { id: s.id, status: "waiting", ...(from ? { from } : {}), to, waiting: s.waiting };
    }
    if (s.applied?.digest === release.digest && mine.some((p) => p.release.digest === release.digest)) {
      left();
      Object.assign(s, { applied: { ...s.applied, commit: to }, checkedAt: at() });
      return { id: s.id, status: "current", ...(from ? { from } : {}), to };
    }
    const plan = planRelease(release, { ref: `subscription:${s.id}`, commit: to }, s.actor, "distro");
    const rec = startInstall(`subscription:${s.id}`, s.actor, plan, state.installMs, "distro");
    await new Promise<void>((resolve) => {
      const wait = () => (rec.ended ? resolve() : setTimeout(wait, 20).unref());
      wait();
    });
    if (plan.status !== 201) return fail(plan.error!, to);
    left();
    Object.assign(s, {
      applied: { ref: s.ref, commit: to, digest: release.digest, at: at(), packages: [{ package: release.package, version: release.version, digest: release.digest }] },
      checkedAt: at(),
      warnings: release.warnings ?? [],
    });
    return { id: s.id, status: "applied", ...(from ? { from } : {}), to, result: plan.result };
  }

  /**
   * A bundle's read (strut `syncBundle`): the list first, so its parts show
   * while they are read; a part it no longer lists stops, and what it
   * installed goes; then each part is read as a subscription to its ref
   * alone, as the bundle's person, one after another. `checkedAt` moves once
   * every part is read. Nothing of the bundle itself is installed.
   */
  async function syncBundle(s: FakeSubscription, release: FakeRelease, to: string) {
    const from = s.applied?.commit;
    const refs = release.bundle!;
    const ids = refs.map((r) => partIdOf(s.id, r));
    for (const old of s.parts ?? []) {
      if (!ids.includes(old.id)) uninstallUnder(old.id);
    }
    const moved = s.applied?.digest !== release.digest;
    delete s.error;
    s.applied = moved
      ? { ref: s.ref, commit: to, digest: release.digest, at: new Date().toISOString(), packages: [], bundle: { package: release.package, version: release.version, refs } }
      : { ...s.applied!, commit: to };
    s.parts = refs.map((ref, i) => partAs(s, s.parts?.find((p) => p.id === ids[i]) ?? { id: ids[i]!, ref, warnings: [] }, ref));
    const outcomes = [];
    for (const part of s.parts) outcomes.push(await syncSubscription(part));
    s.checkedAt = new Date().toISOString();
    const secrets = [...new Set(outcomes.flatMap((o) => o.waiting?.secrets ?? []))].sort();
    const held = outcomes.flatMap((o) => o.held ?? []);
    return {
      id: s.id,
      status: pressing([moved ? "applied" : "current", ...outcomes.map((o) => o.status)]),
      ...(from ? { from } : {}),
      to,
      ...(secrets.length ? { waiting: { secrets } } : {}),
      ...(held.length ? { held } : {}),
      parts: outcomes,
    };
  }

  /** Uninstall, through the distro's door, what a subscription (a bundle's parts with it) installed: the packages that went. Forks are kept. */
  function uninstallUnder(id: string): string[] {
    const uninstalled: string[] = [];
    for (const p of state.installed.filter((p) => under(id, p))) {
      uninstalled.push(p.release.package);
      for (const app of p.release.detail?.apps ?? []) {
        const name = `${p.release.package}/${app.name}`;
        if (p.modified.includes(name)) continue;
        state.apps = state.apps.filter((a) => a.name !== name);
        state.appRecords.delete(name);
      }
    }
    state.installed = state.installed.filter((p) => !uninstalled.includes(p.release.package));
    return uninstalled;
  }

  /**
   * `PUT /packages/subscriptions/:id { ref }` (the request's actor is its
   * person; an `actor` or a `tokenSecret` in the body is refused), `POST
   * …/sync` and `DELETE …[?uninstall=1]`, as strut answers them. The fake
   * follows git branches only: a package's, or a bundle's.
   */
  function subscriptionRoute(res: ServerResponse, m: string | undefined, id: string, sync: boolean, url: URL, body: any, actor: string | undefined) {
    const at = state.subscriptions.findIndex((s) => s.id === id);
    const s = state.subscriptions[at];
    if (sync && m === "POST") {
      if (!s) return send(res, 404, { id, status: "error", error: `subscription_unknown: no subscription "${id}"` });
      void syncSubscription(s).then((out) => send(res, 200, out));
      return;
    }
    if (sync) return send(res, 404, { error: "not found" });
    if (m === "PUT") {
      state.subscriptionPuts.push({ id, ...(actor ? { actor } : {}), body });
      const bad = (why: string) => send(res, 400, { error: `subscription_invalid: ${why}` });
      if (body && typeof body === "object" && "actor" in body) return bad("a subscription's person is whoever makes the PUT (the request's actor), never a field of its body");
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) return bad(`id "${id}" is not a peer id (letters, digits, ". _ -" inside, a letter or digit first, at most 64)`);
      if (body && typeof body === "object" && body.tokenSecret !== undefined) return bad(TOKEN_SECRET_GONE);
      const shapes = ["ref", "peer", "here", "url"].filter((k) => body?.[k] !== undefined);
      if (shapes.length !== 1) return bad("a subscription is { key, url, channel?, package?, token? } (a catalog), { peer, channel?, package?, key? } (a catalog through a peer), { here: true, package } (this box's own) or { ref } (a git branch), not both");
      const NAME = /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/;
      let next: FakeSubscription;
      if (body.here !== undefined) {
        if (body.here !== true || body.key !== undefined || body.token !== undefined) return bad("a subscription to this box's own catalog is { here: true, package }: it takes no key, url, peer or token");
        if (typeof body.package !== "string" || !NAME.test(body.package)) return bad("package is the package of this box's catalog it runs (publisher/name)");
        if (body.channel !== undefined && body.channel !== "main") return bad("a subscription to this box's own catalog follows its latest (main), no other channel");
        next = { id, here: true, package: body.package, ...(actor ? { actor } : {}), warnings: [] };
      } else if (body.peer !== undefined) {
        if (body.token !== undefined) return bad("a subscription through a peer is { peer, channel?, package?, key? }: it takes no url or token");
        if (typeof body.package !== "string" || !NAME.test(body.package)) return bad("package is publisher/name");
        if (!state.peerCatalogs.has(body.peer)) return send(res, 404, { error: `peer_unknown: no token reaches the peer "${body.peer}" for this person` });
        next = { id, peer: body.peer, package: body.package, ...(typeof body.channel === "string" ? { channel: body.channel } : {}), ...(actor ? { actor } : {}), warnings: [] };
      } else {
        if (typeof body?.ref !== "string" || !body.ref.startsWith("git+")) return bad("ref is git+https://host/org/repo[@<branch>][#<folder>] (the fake follows git branches, linked Stadeums and the box's own catalog)");
        if (/@[0-9a-f]{40}(#|$)/i.test(body.ref)) return bad(`ref ${body.ref}: names a commit, which does not move — a subscription follows a branch`);
        next = { id, ref: body.ref, ...(actor ? { actor } : {}), warnings: [] };
      }
      const source = (x: FakeSubscription) => JSON.stringify([x.ref, x.peer, x.package, x.here]);
      // The same source keeps what its reads left; another starts over. A bundle's parts keep theirs.
      if (s && source(s) === source(next)) Object.assign(next, { ...(s.applied ? { applied: s.applied } : {}), ...(s.checkedAt ? { checkedAt: s.checkedAt } : {}), ...(s.error ? { error: s.error } : {}), ...(s.waiting ? { waiting: s.waiting } : {}), ...(s.held ? { held: s.held } : {}), warnings: s.warnings });
      if (s?.parts) next.parts = s.parts;
      if (s) state.subscriptions[at] = next;
      else state.subscriptions.push(next);
      void syncSubscription(next);
      return send(res, 200, subscriptionInfo(next));
    }
    if (m === "DELETE") {
      if (!s) return send(res, 404, { error: `no subscription "${id}" here` });
      const uninstalled = url.searchParams.get("uninstall") === "1" ? uninstallUnder(id) : [];
      state.subscriptions.splice(at, 1);
      return send(res, 200, { ok: true, removed: true, uninstalled });
    }
    send(res, 404, { error: "not found" });
  }

  /** One app's versions, usage, what is live and the pin (strut §14.5, §14.6). */
  function appRoute(req: IncomingMessage, res: ServerResponse, name: string, what: string, body: any) {
    const m = req.method;
    const app = state.apps.find((a) => a.name === name);
    const rec = state.appRecords.get(name);
    if (!app || !rec) return send(res, 404, { error: `App "${name}" not found` });
    const actor = typeof req.headers["x-strut-actor"] === "string" ? req.headers["x-strut-actor"] : undefined;
    const seeded = rec.versions[app.activeVersion]?.source === "seed";
    const release = (version: string) => {
      const r = { id: `r${rec.releases.length + 1}`, version, createdAt: new Date().toISOString(), ...(actor ? { by: actor } : {}) };
      rec.releases.push(r);
      app.activeVersion = version;
      app.live = r.id;
      return r;
    };
    const cannotHold = () => send(res, 409, { error: `${name} is seeded by strut and always runs its committed version — it cannot be held` });

    if (what === "versions" && m === "GET") {
      return send(res, 200, {
        name,
        active: app.activeVersion,
        versions: rec.versions,
        ...(app.pinned ? { pinned: true } : {}),
        live: app.live ?? "latest",
        releases: rec.releases.map((r) => ({ ...r, lock: { workflows: {}, steps: {} } })),
        behind: [],
      });
    }
    if (what === "usage" && m === "GET") {
      const zero = { calls: 0, errors: 0, bytes: 0, ms: 0 };
      return send(res, 200, { app: name, hour: zero, day: zero, minutes: [], types: [], warnings: rec.warnings });
    }
    if (what === "active" && m === "PUT") {
      const version = typeof body?.version === "string" && body.version ? body.version : undefined;
      const rel = typeof body?.release === "string" && body.release ? body.release : undefined;
      if (!version === !rel) return send(res, 400, { error: "one of version or release is required" });
      if (seeded) return cannotHold();
      if (version === "latest") {
        const newest = Object.keys(rec.versions).sort((a, b) => versionNumber(b) - versionNumber(a))[0]!;
        app.activeVersion = newest;
        delete app.live;
      } else if (version) {
        if (!rec.versions[version]) return send(res, 404, { error: `version ${version} not found` });
        release(version);
      } else {
        const r = rec.releases.find((x) => x.id === rel);
        if (!r) return send(res, 404, { error: `release ${rel} not found` });
        if (state.refuseRelease) {
          const error = state.refuseRelease;
          state.refuseRelease = null;
          return send(res, 409, { error });
        }
        app.activeVersion = r.version;
        app.live = r.id;
      }
      return send(res, 200, { ok: true, name, active: app.activeVersion, live: app.live ?? "latest" });
    }
    if (what === "pin" && m === "PUT") {
      if (typeof body?.pinned !== "boolean") return send(res, 400, { error: "pinned is required: true or false" });
      let made;
      if (body.pinned) {
        // Pinning holds an app that follows latest, at the version it shows; a seeded one is pinned and still follows.
        if (!app.live && !seeded) made = release(app.activeVersion);
        app.pinned = true;
      } else delete app.pinned;
      return send(res, 200, { ok: true, name, pinned: body.pinned, live: app.live ?? "latest", ...(made ? { release: made } : {}) });
    }
    send(res, 404, { error: "not found" });
  }

  /**
   * Strut's public view (§17.1): the record, replaced whole by `PUT` (an
   * app it adds that follows latest is held at the version it shows), and
   * what making an app public brings along: each workflow it grants, with
   * its runs, and each step it grants as a read.
   */
  function publicViewRoute(req: IncomingMessage, res: ServerResponse, path: string, url: URL, body: any) {
    const m = req.method;
    const missing = { workflows: [], steps: [], concepts: [], apps: [] };
    if (path === "/public-view" && m === "GET") return send(res, 200, { surface: state.publicView, missing });
    if (path === "/public-view" && m === "PUT") {
      if (!body || typeof body !== "object" || !Array.isArray(body.apps)) return send(res, 400, { error: "apps is a list of { name, reads?, domains?, peer? }" });
      for (const a of body.apps) {
        if (a?.domains !== undefined && (!Array.isArray(a.domains) || !a.domains.every((d: unknown) => typeof d === "string" && PUBLIC_HOST.test(d)))) {
          return send(res, 400, { error: `apps "${a?.name}": domains is a list of lowercase host names (openlaw.ai)` });
        }
      }
      const actor = typeof req.headers["x-strut-actor"] === "string" ? req.headers["x-strut-actor"] : undefined;
      const before = new Set(state.publicView.apps.map((a) => a.name));
      const held: Array<{ app: string; version: string; release: string }> = [];
      for (const a of body.apps as FakePublicView["apps"]) {
        const app = state.apps.find((x) => x.name === a.name);
        const rec = state.appRecords.get(a.name);
        if (before.has(a.name) || !app || !rec || app.live || rec.versions[app.activeVersion]?.source === "seed") continue;
        const r = { id: `r${rec.releases.length + 1}`, version: app.activeVersion, createdAt: new Date().toISOString(), ...(actor ? { by: actor } : {}) };
        rec.releases.push(r);
        app.live = r.id;
        held.push({ app: a.name, version: r.version, release: r.id });
      }
      state.publicView = { concepts: [], workflows: [], steps: [], types: [], runnable: [], ...body };
      return send(res, 200, { surface: state.publicView, missing, ...(held.length ? { held } : {}) });
    }
    if (path === "/public-view/needs" && m === "GET") {
      const name = url.searchParams.get("app") ?? "";
      const app = state.apps.find((a) => a.name === name);
      if (!app?.activeVersion) return send(res, 404, { error: `no app "${name}" on this strut server` });
      return send(res, 200, {
        app: { name, version: app.activeVersion, title: app.title },
        workflows: app.grants.workflows.map((w) => ({
          name: w,
          runs: true,
          checked: true,
          note: "its definition and versions, and every run, whole: its input, outputs, agents' transcripts and files",
        })),
        steps: [],
        reads: app.grants.steps.map((s) => ({ name: s, checked: true, note: "reads what this server keeps" })),
        concepts: [],
        perRun: [],
      });
    }
    send(res, 404, { error: "not found" });
  }

  /** Publish the next version of an app, as `POST /apps` would: live at once while it follows latest, a draft while held. */
  function publish(name: string, title = name): string {
    let app = state.apps.find((a) => a.name === name);
    if (!app) {
      app = { name, activeVersion: "", versions: [], title, grants: grants() };
      state.apps.push(app);
      state.appRecords.set(name, { versions: {}, releases: [], warnings: [] });
    }
    const rec = state.appRecords.get(name)!;
    const version = `v${app.versions.length + 1}`;
    rec.versions[version] = { createdAt: new Date().toISOString() };
    app.versions.push(version);
    if (!app.live) app.activeVersion = version;
    return version;
  }

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const { port: actual } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${actual}`;
  return {
    state,
    base,
    bifrostUrl: `${base}/bifrost`,
    strutUrl: `${base}/strut`,
    neo4jUrl: `${base}/neo4j`,
    githubUrl: `${base}/github`,
    googleUrl: `${base}/google`,
    serviceUrl: `${base}/service`,
    token,
    adminUser,
    adminPass,
    publish,
    /** What Peel does once the person said yes: post a challenge strut minted, with its key (no signature is checked). Answers the status. */
    peelLink: async (challenge: string, key: string, name?: string) =>
      (
        await fetch(`${base}/strut/people/link`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ challenge, key, sig: "00".repeat(65), ...(name ? { name } : {}) }),
        })
      ).status,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type FakeStack = Awaited<ReturnType<typeof startFakeStack>>;

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function parseJson(raw: string): any {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * The person's LiveKit token, as the voice service mints it
 * (`memberToken`): this room only, the microphone in, audio out, its own
 * attributes; good for joining for ten minutes. HS256 over the API secret,
 * which is all a LiveKit access token is.
 */
export function livekitToken(lk: FakeLivekit, identity: string, room: string): string {
  const now = Math.floor(Date.now() / 1000);
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${part({ alg: "HS256", typ: "JWT" })}.${part({
    iss: lk.apiKey,
    sub: identity,
    jti: identity,
    nbf: now,
    exp: now + 600,
    video: { room, roomJoin: true, canPublish: true, canPublishSources: ["microphone"], canSubscribe: true, canPublishData: false, canUpdateOwnMetadata: true },
  })}`;
  return `${unsigned}.${createHmac("sha256", lk.apiSecret).update(unsigned).digest("base64url")}`;
}

/** A QR-looking SVG data URL drawn from `text`'s hash, where strut draws a real QR of it: stadeum only shows it. */
function fakeQr(text: string): string {
  const bits = createHash("sha256").update(text).digest();
  let cells = "";
  for (let i = 0; i < 21 * 21; i++) if ((bits[i % 32]! >> (i % 8)) & 1) cells += `<rect x="${(i % 21) + 2}" y="${Math.floor(i / 21) + 2}" width="1" height="1"/>`;
  return `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 25 25"><rect width="25" height="25" fill="#fff"/><g fill="#000">${cells}</g></svg>`).toString("base64")}`;
}

function send(res: ServerResponse, status: number, body: unknown) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": typeof body === "string" ? "text/plain" : "application/json" });
  res.end(text);
}

/** A page of the fake GitHub. */
function githubPage(title: string, body: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${title} · GitHub (fake)</title>
<style>body{font:15px/1.5 system-ui;margin:0;padding:40px;color:#1f2328;background:#f6f8fa;max-width:44rem}td{padding:2px 12px 2px 0;vertical-align:top;word-break:break-all}a{color:#0969da}a.go{display:inline-block;background:#1f883d;color:#fff;padding:6px 16px;border-radius:6px;text-decoration:none;margin-right:12px}code{font-size:13px}</style>
<h1 style="font-size:20px">${title}</h1>${body}`;
}

/** A page of the fake Google. */
function googlePage(title: string, body: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${title} · Google (fake)</title>
<style>body{font:15px/1.5 system-ui;margin:0;padding:40px;color:#202124;background:#fff;max-width:44rem}td{padding:2px 12px 2px 0;vertical-align:top;word-break:break-all}a{color:#1a73e8}a.go{display:inline-block;background:#1a73e8;color:#fff;padding:6px 16px;border-radius:4px;text-decoration:none;margin-right:12px}code{font-size:13px}</style>
<h1 style="font-size:20px">${title}</h1>${body}`;
}

/** A page of the fake connect service. */
function servicePage(title: string, body: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${title} · Connect service (fake)</title>
<style>body{font:15px/1.5 system-ui;margin:0;padding:40px;max-width:44rem}td{padding:2px 12px 2px 0;vertical-align:top;word-break:break-all}a.go{margin-right:12px}code{font-size:13px}</style>
<h1 style="font-size:20px">${title}</h1>${body}`;
}

function html(res: ServerResponse, body: string, status = 200) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(body);
}

/** Strut's UI showing one app alone (`?app=<name>&solo=1`), as the frame opens it. It tells
 *  the host that asked (`embed_origin`) when it is on screen, as strut's does (API.md §14.3),
 *  and an app but Jamie has a button that opens a chat in Jamie as the page (`strut:open`).
 *  Every app has a button that ends its session as strut's page says it (`strut:signed-out`). */
function embedPage(who: { actor: string; role: string } | undefined, q: URLSearchParams, apps: FakeApp[] = [], readyAfter = 0): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const name = (q.get("app") ?? "").replace(/@v\d+$/, "");
  const app = apps.find((a) => a.name === name);
  const artifact = q.get("artifact");
  const body = !who
    ? "<p>This sign-in link has expired. Reload the page from the app you opened it in to sign in again.</p>"
    : artifact
      ? `<h1 style="font-weight:600;font-size:18px">${esc(artifact.split("/").pop() ?? artifact)}</h1>
<p>strut's artifact viewer${q.get("solo") === "1" ? " alone" : ""}: <code>${esc(artifact)}</code>, theme <code>${esc(q.get("theme") ?? "dark")}</code></p>
<p>Signed in as actor: <code>${esc(who.actor)}</code>, role <code>${esc(who.role)}</code></p>
<p>This page stands in for the file strut would show. It was opened with a one-use sign-in ticket, not the shared token.</p>`
      : !app
      ? `<p>No app <code>${esc(name || "(none)")}</code>.</p>`
      : app.admin && who.role !== "admin"
      ? `<p>${esc(app.title)} is for admins.</p>`
      : `<h1 style="font-weight:600;font-size:18px">${esc(app.title)}</h1>
<p>App: <code>${esc(app.name)}</code>${q.get("solo") === "1" ? " alone" : ""}, input <code>${esc(q.get("input") ?? "(none)")}</code>, theme <code>${esc(q.get("theme") ?? "dark")}</code></p>
<p>Signed in as actor: <code>${esc(who.actor)}</code>, role <code>${esc(who.role)}</code></p>
<p>This page stands in for strut's app host. It was opened with a one-use sign-in ticket, not the shared token.</p>
<p>Opened at <code>${Date.now()}</code>. <button onclick="parent.postMessage({type:'strut:signed-out'},new URLSearchParams(location.search).get('embed_origin'))">End this session</button></p>${
          app.name === "strut/jamie"
            ? ""
            : `\n<p><button onclick="parent.postMessage({type:'strut:open',app:'strut/jamie',input:'session=fake-chat'},new URLSearchParams(location.search).get('embed_origin'))">Open a chat in Jamie</button></p>`
        }`;
  return `<!doctype html><meta charset="utf-8"><title>Strut (fake)</title>
<style>body{font:15px system-ui;margin:0;padding:32px;color:#333;background:#fafafa}code{background:#eee;padding:2px 6px;border-radius:4px}</style>
${body}
<script>(function(){var o=new URLSearchParams(location.search).get("embed_origin");if(o&&parent!==window)setTimeout(function(){parent.postMessage({type:"strut:ready"},o)},${readyAfter})})()</script>`;
}
