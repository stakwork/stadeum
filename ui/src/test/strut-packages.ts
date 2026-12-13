/**
 * Strut's packages, for the fake strut: its index check, copied from strut
 * `src/packages/indexes.ts` (`indexSubscriptionProblem`), so the fake's
 * `PUT /packages/indexes/:id` refuses exactly what the real one does, and
 * the packages an index lists, shaped as `GET /index/packages` serves
 * them (`IndexHit`, `detail` from `src/packages/detail.ts`).
 */

import type { DeclaredImage } from "@/lib/strut/client";

import type { FakeIndexDesk } from "./strut-listings";

const Z32_KEY = /^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/;
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** An index as strut files it, or the reason it is not one. */
export function indexSubscriptionProblem(sub: unknown): string | undefined {
  const s = sub as { id?: unknown; key?: unknown; urls?: unknown; label?: unknown } | undefined;
  if (!s || typeof s !== "object") return "an index is { id, key, urls, label? }";
  if (typeof s.id !== "string" || !ID.test(s.id)) return "id is [a-z0-9][a-z0-9_-]*, at most 64 characters";
  if (typeof s.key !== "string" || !Z32_KEY.test(s.key)) return "key is the index key in z-base-32 (52 characters)";
  if (!Array.isArray(s.urls) || s.urls.length === 0 || !s.urls.every((u) => typeof u === "string" && /^https?:\/\/\S+$/.test(u))) {
    return "urls is a non-empty list of http(s) URLs where the index's card is served (an index strut's /index/catalog)";
  }
  if (s.label !== undefined && typeof s.label !== "string") return "label is a string";
  return undefined;
}

/** One release an index lists, and what installing it writes (each item by its name inside the package). */
export interface FakeRelease {
  package: string;
  publisher: string;
  /** The publisher's public key. */
  key: string;
  urls: string[];
  version: string;
  digest: string;
  description?: string;
  license?: string;
  /** `secrets`: what an install's `missing` and a subscription's gate ask for. `optional`: read if present, never asked for. `images`: containers it needs beside strut (stakwork/strut#1153). */
  requires?: { secrets?: string[]; optional?: string[]; images?: DeclaredImage[] };
  /** What its own steps manage (`secrets`), and the hosts a token it holds serves (`git`). */
  provides?: { secrets?: string[]; git?: Array<{ host: string; secret: string }> };
  /** A bundle's: the `git+` refs it lists, each followed on its own branch. A bundle holds nothing else. */
  bundle?: string[];
  /** A package its publisher keeps in git: the `git+` ref an index's hit says it is installed from. */
  source?: string;
  detail?: {
    apps: Array<{ name: string; title: string; description?: string; can: { spends: boolean; acts: boolean; code: boolean } }>;
    workflows: number;
    steps: number;
    concepts: number;
    secrets: string[];
    can: { spends: boolean; acts: boolean; code: boolean };
    readme: boolean;
  };
  items: Array<{ kind: "workflow" | "step" | "app" | "concept"; name: string; helper?: true }>;
  /** What strut's install of it warns (its lint of the apps' grants, say): an install's `warnings`, and a subscription's once applied. */
  warnings?: string[];
}

/** Of a release's declared images, the names that don't answer on strut's network: `answering` holds those that do. */
export const missingImages = (r: FakeRelease, answering: ReadonlySet<string>): string[] =>
  (r.requires?.images ?? []).map((i) => i.name).filter((n) => !answering.has(n)).sort();

/** What an install's `missing` asks for: `requires.secrets`, else the index's reading of it. */
export const requiredSecrets = (r: FakeRelease): string[] => (r.requires ? (r.requires.secrets ?? []) : (r.detail?.secrets ?? []));

/** What its steps may read, as `GET /packages` says it (strut's `readableSecrets`): required and optional together. */
export const readableSecrets = (r: FakeRelease): string[] => [...new Set([...requiredSecrets(r), ...(r.requires?.optional ?? [])])];

/** An index strut can reach: where its card is served, what it lists, and, on an index strut that takes listing requests, its desk. */
export interface FakeIndex {
  urls: string[];
  releases: FakeRelease[];
  /** Absent: the card is a file, and only its operator lists anyone. */
  desk?: FakeIndexDesk;
}

/** Stakwork's index as the fake knows it. The real one has no key yet: this one is made up. */
export const STAKWORK_INDEX_KEY = "8pbk1qyeg5aoxzj3fm4xixu9nru3tcqd7w6gbk5ny1hsrzm1p9ro";
export const STAKWORK_INDEX_URL = "https://index.stakwork.ai/index/catalog";

const digest = (n: string) => `sha256:${n.repeat(64).slice(0, 64)}`;

/** openlaw1's legal desk, as it will be listed: one app, its workflows and steps, a Concept tree, three keys, and one it reads only when set. */
export const LEGAL_DESK: FakeRelease = {
  package: "openlaw/legal-desk",
  publisher: "openlaw",
  key: "hs9mdejf1pyx7ybfu8bkr3aw1pyqa43c5r8xb1o9pzn6e5dddpgo",
  urls: ["https://openlaw1.example/packages/catalog?public=1"],
  version: "1.0.0",
  digest: digest("1a"),
  description: "A legal desk: matters, research on CourtListener, filings in Google Drive.",
  license: "Apache-2.0",
  requires: { secrets: ["COURTLISTENER_API_KEY", "GOOGLE_SERVICE_ACCOUNT_JSON", "SERPA_API_KEY"], optional: ["PACER_LOGIN"] },
  detail: {
    apps: [{ name: "desk", title: "Legal desk", description: "Matters, research and filings.", can: { spends: true, acts: true, code: true } }],
    workflows: 4,
    steps: 3,
    concepts: 12,
    secrets: ["COURTLISTENER_API_KEY", "GOOGLE_SERVICE_ACCOUNT_JSON", "SERPA_API_KEY"],
    can: { spends: true, acts: true, code: true },
    readme: true,
  },
  items: [
    { kind: "app", name: "desk" },
    { kind: "workflow", name: "research" },
    { kind: "workflow", name: "intake" },
    { kind: "workflow", name: "draft-filing" },
    { kind: "workflow", name: "file" },
    { kind: "step", name: "courtlistener-search" },
    { kind: "step", name: "serpa-search" },
    { kind: "step", name: "drive-upload" },
    { kind: "step", name: "_http", helper: true },
    ...["Legal", "Matter", "Party", "Contract", "Clause", "Filing", "Court", "Judge", "Statute", "Precedent", "Deadline", "Exhibit"].map((name) => ({ kind: "concept" as const, name })),
  ],
};

/** A package that only reads: one workflow, no secrets. */
export const DOCS_DIGEST: FakeRelease = {
  package: "stakwork/docs-digest",
  publisher: "stakwork",
  key: "zfyxfh3dgy7qtmrxyfu5a7z3cgkmybs4he4hqwrhmzaxpcx6q3yy",
  urls: ["https://stakwork.example/packages/catalog?public=1"],
  version: "0.3.1",
  digest: digest("2b"),
  description: "A weekly digest of the documents the team added.",
  license: "MIT",
  detail: { apps: [], workflows: 1, steps: 0, concepts: 0, secrets: [], can: { spends: false, acts: false, code: false }, readme: false },
  items: [{ kind: "workflow", name: "weekly" }],
};

/** The indexes the fake strut can reach, by key. */
/** The hosts Stakwork's index lists with no person: its swarms. */
export const STAKWORK_AUTO_HOSTS = ["*.sphinx.chat"];

export const fakeIndexes = (): Map<string, FakeIndex> =>
  new Map([
    [
      STAKWORK_INDEX_KEY,
      {
        urls: [STAKWORK_INDEX_URL],
        releases: [structuredClone(LEGAL_DESK), structuredClone(DOCS_DIGEST)],
        desk: { rows: {}, pending: [], refused: {}, autoHosts: [...STAKWORK_AUTO_HOSTS] },
      },
    ],
  ]);

/** A package that needs a container beside strut (`requires.images`, stakwork/strut#1153): a browser strut drives over MCP. */
export const BROWSER_IMAGE: DeclaredImage = {
  name: "unblockable-browser",
  image: `ghcr.io/conceptivehq/unblockable-browser:0.3.0@sha256:${"4".repeat(64)}`,
  chromium: true,
  keep: "/opt/unblockable-browser/profiles",
  cpus: 2,
  memoryGb: 2,
  settings: ["BROWSER_MCP_TOKEN"],
  mcp: { port: 8930, path: "/mcp", token: "BROWSER_MCP_TOKEN", as: "browser" },
};
export const UNBLOCKABLE_BROWSER: FakeRelease = {
  package: "conceptive/unblockable-browser",
  publisher: "conceptive",
  key: LEGAL_DESK.key,
  urls: LEGAL_DESK.urls,
  version: "0.3.0",
  digest: digest("2b"),
  description: "A browser sites don't block.",
  requires: { images: [BROWSER_IMAGE] },
  items: [{ kind: "workflow", name: "browser-capture" }],
};

/** Strut's search matcher: every word of `q` in the name, the description or the publisher. */
export const matches = (r: FakeRelease, q: string) => {
  const hay = `${r.package} ${r.description ?? ""} ${r.publisher}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
};

/**
 * A git repository strut can read (`git+` refs): whether it is private (read
 * only with a token), its default branch, and each branch or tag with its
 * commit and the package there, at the root or in `folder`.
 */
export interface FakeRepo {
  private?: boolean;
  defaultBranch: string;
  folder?: string;
  refs: Record<string, { commit: string; release: FakeRelease; tag?: true }>;
}

const commit = (n: string) => n.repeat(40).slice(0, 40);

/** `stadeum/code`, as stakwork/strut-code holds it: the repository list, its app, `check` on a schedule. */
export const STADEUM_CODE: FakeRelease = {
  package: "stadeum/code",
  publisher: "stadeum",
  key: "",
  urls: [],
  version: "0.1.0",
  digest: digest("3c"),
  description: "Your team's repos and workspaces, kept up to date, so agents can read and change your code.",
  detail: { apps: [{ name: "code", title: "Code", can: { spends: false, acts: true, code: true } }], workflows: 2, steps: 3, concepts: 1, secrets: [], can: { spends: false, acts: true, code: true }, readme: true },
  items: [
    { kind: "app", name: "code" },
    { kind: "workflow", name: "check" },
    { kind: "workflow", name: "ingest" },
    { kind: "step", name: "add" },
    { kind: "step", name: "remove" },
    { kind: "step", name: "list" },
    { kind: "concept", name: "Repositories" },
  ],
};

/** A private package that requires a key: its subscription waits until the key is set. */
export const ACME_TOOLS: FakeRelease = {
  package: "acme/tools",
  publisher: "acme",
  key: "",
  urls: [],
  version: "1.2.0",
  digest: digest("4d"),
  requires: { secrets: ["ACME_API_KEY"] },
  detail: { apps: [], workflows: 1, steps: 1, concepts: 0, secrets: ["ACME_API_KEY"], can: { spends: false, acts: true, code: true }, readme: false },
  items: [
    { kind: "workflow", name: "sync" },
    { kind: "step", name: "fetch" },
  ],
};

/**
 * `stadeum/github`, made up for the fake: connecting GitHub and picking
 * repositories. Its steps read and write each person's own `GITHUB_TOKEN`,
 * as stakwork/strut-github's `strut.yaml` says: it needs no key of the box's.
 */
export const STADEUM_GITHUB: FakeRelease = {
  package: "stadeum/github",
  publisher: "stadeum",
  key: "",
  urls: [],
  version: "0.1.0",
  digest: digest("6a"),
  description: "GitHub integration for the Stadeum GitHub App. Run agents in your repos and open PRs.",
  requires: { optional: ["GITHUB_TOKEN"] },
  provides: { secrets: ["GITHUB_TOKEN"], git: [{ host: "github.com", secret: "GITHUB_TOKEN" }] },
  detail: { apps: [{ name: "github", title: "GitHub", can: { spends: false, acts: true, code: true } }], workflows: 1, steps: 2, concepts: 0, secrets: [], can: { spends: false, acts: true, code: true }, readme: true },
  items: [
    { kind: "app", name: "github" },
    { kind: "workflow", name: "on-event" },
    { kind: "step", name: "installations" },
    { kind: "step", name: "pick" },
  ],
};

/** `stadeum/pods`, made up for the fake: it waits for the pods service's address and token. */
export const STADEUM_PODS: FakeRelease = {
  package: "stadeum/pods",
  publisher: "stadeum",
  key: "",
  urls: [],
  version: "0.4.0",
  digest: digest("7b"),
  description: "A machine for every coding job.",
  requires: { secrets: ["PODS_TOKEN", "PODS_URL"] },
  detail: { apps: [], workflows: 1, steps: 2, concepts: 0, secrets: ["PODS_TOKEN", "PODS_URL"], can: { spends: false, acts: true, code: true }, readme: true },
  items: [
    { kind: "workflow", name: "release" },
    { kind: "step", name: "claim" },
    { kind: "step", name: "git" },
  ],
};

/** `stadeum/canvas`, made up for the fake: the Infinite Canvas app, a package edited on the box and committed back. */
export const STADEUM_CANVAS: FakeRelease = {
  package: "stadeum/canvas",
  publisher: "stadeum",
  key: "",
  urls: [],
  version: "0.1.0",
  digest: digest("9e"),
  description: "An infinite canvas to think on with Jamie.",
  detail: { apps: [{ name: "canvas", title: "Canvas", can: { spends: true, acts: false, code: false } }], workflows: 2, steps: 1, concepts: 0, secrets: [], can: { spends: true, acts: false, code: false }, readme: true },
  items: [
    { kind: "app", name: "canvas" },
    { kind: "workflow", name: "brainstorm" },
    { kind: "workflow", name: "summarize" },
    { kind: "step", name: "layout" },
  ],
};

/** The repositories the fake strut can read, by address (lowercase, no `.git`). */
export const STRUT_CODE_REPO = "https://github.com/stakwork/strut-code";
export const STRUT_GITHUB_REPO = "https://github.com/stakwork/strut-github";
export const STRUT_PODS_REPO = "https://github.com/stakwork/strut-pods";
/** A bundle's repository, as stakwork/strut-software is to hold it (it does not exist yet): the Software card's `SOFTWARE_REF`. */
export const STRUT_SOFTWARE_REPO = "https://github.com/stakwork/strut-software";
export const ACME_TOOLS_REPO = "https://github.com/acme/tools";
export const STRUT_CANVAS_REPO = "https://github.com/stakwork/strut-canvas";

/** `stadeum/software`: a bundle of the three, each on its `stable` branch. */
export const STADEUM_SOFTWARE: FakeRelease = {
  package: "stadeum/software",
  publisher: "stadeum",
  key: "",
  urls: [],
  version: "0.1.0",
  digest: digest("8c"),
  description: "Everything for coding with agents: GitHub, your repos, and a cloud machine for each job.",
  bundle: [`git+${STRUT_GITHUB_REPO}@stable`, `git+${STRUT_PODS_REPO}@stable`, `git+${STRUT_CODE_REPO}@stable`],
  items: [],
};

/**
 * Which secret serves a repository's host (strut `src/git-hosts.ts`):
 * strut's own `github.com` → `GITHUB_TOKEN`; no package here provides
 * another. None: the repository is read with no token.
 */
export const secretOfHost = (url: string): string | undefined => (new URL(url).host.toLowerCase() === "github.com" ? "GITHUB_TOKEN" : undefined);

export const fakeRepos = (): Map<string, FakeRepo> =>
  new Map<string, FakeRepo>([
    [
      STRUT_CODE_REPO,
      {
        defaultBranch: "main",
        refs: {
          main: { commit: commit("a1"), release: structuredClone(STADEUM_CODE) },
          stable: { commit: commit("a1"), release: structuredClone(STADEUM_CODE) },
          "v0.1.0": { commit: commit("a1"), release: structuredClone(STADEUM_CODE), tag: true },
        },
      },
    ],
    [STRUT_GITHUB_REPO, { defaultBranch: "main", refs: { stable: { commit: commit("d4"), release: structuredClone(STADEUM_GITHUB) } } }],
    [STRUT_PODS_REPO, { defaultBranch: "main", refs: { stable: { commit: commit("e5"), release: structuredClone(STADEUM_PODS) } } }],
    [STRUT_SOFTWARE_REPO, { defaultBranch: "main", refs: { stable: { commit: commit("f6"), release: structuredClone(STADEUM_SOFTWARE) } } }],
    [ACME_TOOLS_REPO, { private: true, defaultBranch: "main", folder: "package", refs: { main: { commit: commit("b2"), release: structuredClone(ACME_TOOLS) } } }],
    [STRUT_CANVAS_REPO, { defaultBranch: "main", refs: { main: { commit: commit("c3"), release: structuredClone(STADEUM_CANVAS) } } }],
  ]);
