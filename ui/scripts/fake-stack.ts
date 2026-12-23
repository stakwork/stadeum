/**
 * Run the fake stack for local development without bifrost, strut or neo4j:
 *   npm run fake-stack        # listens on 127.0.0.1:4555
 * Then point .env at it (see README "Local development").
 *
 * A call (`/voice/calls`) answers with a token for `livekit-server --dev`
 * on this machine, or for LIVEKIT_URL with LIVEKIT_API_KEY and
 * LIVEKIT_API_SECRET when they are set (the box's .env names). No agent
 * joins the room. FAKE_VOICE=402 or 503 makes every call refused that way;
 * FAKE_VOICE=off answers as a strut with no voice service. With
 * STRUT_VOICE_URL (and STRUT_VOICE_TOKEN), calls go to that voice service
 * instead, as strut hands them on. FAKE_READY_AFTER=<ms> holds the framed
 * app page's `strut:ready` that long, as a slow app would: how the frame's
 * "Opening…" is seen.
 *
 * Strut follows no package index at first; the fake knows one, Stakwork's
 * (a made-up key), listing openlaw/legal-desk: the store's Install link it
 * prints opens the Packages page on following it. A package install takes
 * FAKE_INSTALL_MS (default 8000) and walks strut's phases meanwhile, so the
 * page's progress can be seen. From a repository, it reads stadeum/code's
 * (public) and acme/tools's (private, so read only once the admin connects
 * the fake GitHub; its package then waits for ACME_API_KEY). The Software
 * card's bundle is there too, as stakwork/strut-software is to hold it
 * (made up: the real one does not exist yet): three parts on `stable`,
 * one of which waits for PODS_URL and PODS_TOKEN.
 *
 * FAKE_FORKS=1: Stakwork's index also lists stadeum/code from its
 * repository, which has a fork the admin can push to (acme/strut-code): the
 * install dialog offers "Install fork" beside Install, and the link it
 * prints opens it.
 *
 * FAKE_IMAGES=1: Stakwork's index also lists conceptive/unblockable-browser,
 * which declares an image (`requires.images`): installed, the Packages page
 * says "Needs an image". FAKE_IMAGES_ANSWER=<name,…> are the images that
 * answer on strut's network; the rest are `missing.images`.
 *
 * FAKE_WARNINGS=1: stadeum/code, followed from its repository, installs
 * with three warnings strut's lint of an app's grants would give: its row
 * on the Packages page folds them to one line.
 *
 * FAKE_TOKENS=both (or v2, the default, or baklava): the formats the gateway
 * says it takes, as BIFROST_PLUGIN_TOKENS sets a real one's. With
 * MOTHERSHIP_MINT=baklava in ui/.env, delegations are then Baklava tokens.
 *
 * A linked Stadeum, `legal-benchmarks`, keeps legal/citations: Find lists
 * it beside the store's hits, with Follow. Followed, its row says two
 * changes were made here, with Commit…, which that Stadeum holds for
 * review. Its name shows once ui's database has a link with that peer id;
 * until then the row shows the id.
 *
 * Kept here, on Publishing: what people's desktops pushed to the box.
 * stadeum/tool's latest is 1.3, 1.2 is released, and 1.4 waits for review;
 * stadeum/notes is released as it is. The box runs neither, so each has
 * Run here. Run here, stadeum/notes has a change made here, with Commit…. The pushers are `ana-dev` and `bo-dev`: a person with that
 * actor in ui's database is named.
 *
 * Apps: acme/books (Book Scanner) is the box's own and not public, so its
 * page's Sharing section can make it public and give it a domain.
 *
 * Publishing: strut/selling is listed, so its section frames the stand-in
 * app page. stadeum/canvas (stakwork/strut-canvas, made up) is open to edit
 * here, with a new app, an edited workflow and a deleted step since its
 * commit. A Commit pushes with the admin's own GitHub token, so the first
 * one asks to connect the fake GitHub. FAKE_PULL_CONFLICT=<file,…> makes
 * every Pull stop on a conflict in those files. Once Stakwork's index is
 * followed, Put on the store lists the box at once when stadeum-ui's
 * STRUT_PUBLIC_URL is a swarm's (`https://<one label>.sphinx.chat`), waits
 * for the index's operator at any other https name, and is refused at an
 * http address.
 *
 * Link Peel on Your settings (`/me`) gets a challenge Peel would sign. With
 * no Peel, link it by hand: post the challenge (its Open in Peel link's
 * `challenge`) with any key; the fake checks no signature.
 *   curl -s localhost:4555/strut/people/link -d '{"challenge":"strut-link.…","key":"02<64 hex>","sig":"x","name":"Ada"}'
 *
 * A fake GitHub App answers the connect seam (`/api/connect/github`): it
 * prints the CONNECT_GITHUB_* lines for ui/.env. Its one callback URL is
 * FAKE_GITHUB_CALLBACK_URL (default stadeum-ui's on localhost:3000): set it
 * to a bounce's to see the bounce's redirect URI accepted.
 * FAKE_GITHUB_EXPIRES=1 turns the App's token expiry on: a connect brings an
 * eight-hour token and a refresh token, good once.
 *
 * A fake Google answers it too (`/api/connect/google`): it prints the
 * CONNECT_GOOGLE_* lines. Its access tokens last an hour, and its token URL
 * refreshes them. Its one redirect URI is FAKE_GOOGLE_CALLBACK_URL (default
 * stadeum-ui's on localhost:3000).
 *
 * A fake of a host's connect service stands in front of both: the
 * CONNECT_SERVICE_* lines it prints take the place of the two clients.
 */
import { DEV_LIVEKIT, FAKE_GITHUB_APP, FAKE_GOOGLE_CLIENT, startFakeStack } from "../src/test/fake-stack";
import {
  ACME_TOOLS_REPO,
  STADEUM_CODE,
  STAKWORK_INDEX_KEY,
  STAKWORK_INDEX_URL,
  STRUT_CANVAS_REPO,
  STRUT_CODE_REPO,
  STRUT_SOFTWARE_REPO,
  UNBLOCKABLE_BROWSER,
} from "../src/test/strut-packages";
import { publishRelease, pushRelease, releaseDigest } from "../src/test/strut-pushes";

const port = Number(process.env.FAKE_STACK_PORT ?? 4555);
const { LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, FAKE_VOICE, FAKE_READY_AFTER, STRUT_VOICE_URL, STRUT_VOICE_TOKEN, FAKE_GITHUB_CALLBACK_URL, FAKE_GITHUB_EXPIRES, FAKE_GOOGLE_CALLBACK_URL } =
  process.env;
const livekit = LIVEKIT_URL && LIVEKIT_API_KEY && LIVEKIT_API_SECRET ? { url: LIVEKIT_URL, apiKey: LIVEKIT_API_KEY, apiSecret: LIVEKIT_API_SECRET } : DEV_LIVEKIT;
// The five providers the real gateway has, each with its empty env key slot.
const fake = await startFakeStack(
  {
    token: process.env.SHARED_API_TOKEN ?? "fake-shared-token",
    providers: ["anthropic", "openai", "gemini", "xai", "openrouter"],
    livekit,
    github: { callbackUrl: FAKE_GITHUB_CALLBACK_URL ?? FAKE_GITHUB_APP.callbackUrl, expires: FAKE_GITHUB_EXPIRES === "1" },
    google: { callbackUrl: FAKE_GOOGLE_CALLBACK_URL ?? FAKE_GOOGLE_CLIENT.callbackUrl },
  },
  port,
);
if (process.env.FAKE_TOKENS) fake.state.tokens = process.env.FAKE_TOKENS === "both" ? ["v2", "baklava"] : [process.env.FAKE_TOKENS];
if (FAKE_VOICE === "off") fake.state.voice.livekit = null;
if (FAKE_VOICE === "402") fake.state.voice.refuse = { status: 402, body: { error: "your balance is below the minimum", balance: 120, minimum: 500 } };
if (FAKE_VOICE === "503") fake.state.voice.refuse = { status: 503, body: { error: "the voice service is not answering" } };
if (FAKE_READY_AFTER) fake.state.readyAfter = Number(FAKE_READY_AFTER);
// Strut's Selling app (strut/selling), framed on Publishing, as a strut that ships it lists it.
fake.state.apps.push({ name: "strut/selling", activeVersion: "v1", versions: ["v1"], title: "Selling", icon: "store", grants: { workflows: [], steps: ["selling/view", "selling/save"], sqlite: false, automations: [] }, publisher: "strut", admin: true });
fake.state.appRecords.set("strut/selling", { versions: { v1: { createdAt: "2026-11-05T12:00:00.000Z", source: "seed" } }, releases: [], warnings: [] });
// An app of the box's own, not public yet: its page's Sharing section makes it public, with the workflow and read it grants, and gives it a domain.
fake.publish("acme/books", "Book Scanner");
fake.state.apps.find((a) => a.name === "acme/books")!.grants = { workflows: ["scan-book"], steps: ["books/list"], sqlite: false, automations: [] };
fake.state.appRecords.get("acme/books")!.warnings.push({
  kind: "fanout",
  version: "v1",
  type: "books/list",
  window: "10s",
  peak: 64,
  distinct: 32,
  times: 3,
  firstAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
  lastAt: new Date(Date.now() - 12 * 60_000).toISOString(),
  message: "books/list called 64 times in 10 s from one page, with 32 different configs — a loop that makes one call per item",
  fix: "Gather what the view needs in one call: a step or a workflow that returns it all (granted in app.yaml), instead of a books/list per item.",
  example: '{"shelf":"fiction","limit":1}',
});
fake.state.installMs = Number(process.env.FAKE_INSTALL_MS ?? 8000);
// The canvas, opened to edit as Edit here opens one, then changed here.
const opened = await fetch(`${fake.strutUrl}/packages/repos`, {
  method: "POST",
  headers: { authorization: `Bearer ${fake.token}`, "content-type": "application/json" },
  body: JSON.stringify({ url: STRUT_CANVAS_REPO }),
});
if (!opened.ok) throw new Error(`opening ${STRUT_CANVAS_REPO} failed: ${await opened.text()}`);
Object.assign(fake.state.opened[0]!, {
  added: [{ kind: "app", name: "stadeum/canvas/sticky-notes" }],
  forked: [{ kind: "workflow", name: "stadeum/canvas/brainstorm" }],
  deleted: [{ kind: "step", name: "stadeum/canvas/layout" }],
});
// Team packages: pushed from people's own desktops, some released, one waiting for review.
{
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const team = fake.state.team;
  const tool = (v: string) => releaseDigest("stadeum/tool", v);
  pushRelease(team, { package: "stadeum/tool", version: "1.1", actor: "ana-dev", waiting: false, at: ago(5 * 1440) });
  pushRelease(team, { package: "stadeum/tool", version: "1.2", base: tool("1.1"), actor: "bo-dev", waiting: false, at: ago(3 * 1440) });
  publishRelease(team, "stadeum/tool", "1.2", "stable");
  pushRelease(team, { package: "stadeum/tool", version: "1.3", base: tool("1.2"), actor: "ana-dev", waiting: false, at: ago(120) });
  pushRelease(team, {
    package: "stadeum/tool",
    version: "1.4",
    base: tool("1.3"),
    actor: "bo-dev",
    waiting: true,
    at: ago(10),
    files: [
      { path: "workflows/triage.yaml", status: "modified" },
      { path: "steps/label.ts", status: "added" },
    ],
  });
  pushRelease(team, { package: "stadeum/notes", version: "0.4", actor: "bo-dev", waiting: false, at: ago(1500) });
  publishRelease(team, "stadeum/notes", "0.4", "stable");
}
// A linked Stadeum's catalog: what Find lists of it, and what Follow installs.
fake.state.peerCatalogs.set("legal-benchmarks", [
  { package: "legal/citations", publisher: "legal", key: "", urls: [], version: "1.3.0", digest: releaseDigest("legal/citations", "1.3.0"), description: "Find a case's citations", items: [{ kind: "workflow", name: "cite" }] },
]);
fake.state.peerSettings.set("legal-benchmarks", { membersPush: "review" });
fake.state.commitMessages.set("legal/citations", "Cite state courts too");
fake.state.changesHere.set("stadeum/notes", [{ kind: "concept", name: "Meeting notes", change: "edited" }]);
fake.state.changesHere.set("legal/citations", [
  { kind: "workflow", name: "legal/citations/cite", change: "edited" },
  { kind: "app", name: "legal/citations/board", change: "new" },
]);
if (process.env.FAKE_PULL_CONFLICT) fake.state.pullConflict = process.env.FAKE_PULL_CONFLICT.split(",");
// FAKE_FORKS=1: Stakwork's index lists stadeum/code from its repository, which has a fork the admin can push to, and a GitHub token to ask as.
if (process.env.FAKE_FORKS) {
  const fork = "https://github.com/acme/strut-code";
  fake.state.indexes.get(STAKWORK_INDEX_KEY)!.releases.push({ ...structuredClone(STADEUM_CODE), source: `git+${STRUT_CODE_REPO}@main` });
  fake.state.repos.set(fork, structuredClone(fake.state.repos.get(STRUT_CODE_REPO)!));
  fake.state.forks.set(STRUT_CODE_REPO.toLowerCase(), [{ name: "acme/strut-code", url: fork, push: true }]);
  fake.state.deploymentSecrets.set("GITHUB_TOKEN", "fake-token");
  console.log(`a fork to install: /packages?install=stadeum/code&index=${STAKWORK_INDEX_KEY}&index_url=${encodeURIComponent(STAKWORK_INDEX_URL)}`);
}
// FAKE_IMAGES=1: Stakwork's index lists a package that needs an image beside strut; FAKE_IMAGES_ANSWER names the images that answer once added.
if (process.env.FAKE_IMAGES) {
  fake.state.indexes.get(STAKWORK_INDEX_KEY)!.releases.push(structuredClone(UNBLOCKABLE_BROWSER));
  for (const name of (process.env.FAKE_IMAGES_ANSWER ?? "").split(",").filter(Boolean)) fake.state.imagesAnswering.add(name);
  console.log(`a package that needs an image: /packages?install=${UNBLOCKABLE_BROWSER.package}&index=${STAKWORK_INDEX_KEY}&index_url=${encodeURIComponent(STAKWORK_INDEX_URL)}`);
}
// FAKE_WARNINGS=1: an install of stadeum/code from its repository warns, as strut's lint of an app's granted steps words it.
if (process.env.FAKE_WARNINGS) {
  const lint = (step: string, uses: string) =>
    `the app stadeum/code/code: grants.steps: "stadeum/code/${step}" uses ${uses}, which a visitor's call never carries — ` +
    "a member's page runs it, but on a public page it fails for every visitor, each worker who signs in through Peel included. " +
    'Keep what the page lists in rows of a type the app declares (data.graph) or in useAppState, and do shell, file or app-database work in a workflow the app grants and launches (the App Concept, "Signed-in visitors")';
  const warnings = [lint("add", "ctx.services.shell"), lint("remove", "ctx.services.shell"), lint("list", "ctx.services.artifacts, ctx.services.shell")];
  for (const ref of Object.values(fake.state.repos.get(STRUT_CODE_REPO)!.refs)) ref.release.warnings = warnings;
  console.log(`warnings: following git+${STRUT_CODE_REPO}@main installs stadeum/code with ${warnings.length} of them`);
}
if (STRUT_VOICE_URL) fake.state.voice.forward = { url: STRUT_VOICE_URL.replace(/\/+$/, ""), token: STRUT_VOICE_TOKEN ?? "" };
console.log(
  `fake stack on ${fake.base}  (bifrost ${fake.bifrostUrl}, strut ${fake.strutUrl}, neo4j ${fake.neo4jUrl}, github ${fake.githubUrl}, google ${fake.googleUrl})`,
);
console.log(
  `the store's Install link: /packages?install=openlaw/legal-desk&index=${STAKWORK_INDEX_KEY}&index_url=${encodeURIComponent(STAKWORK_INDEX_URL)}`,
);
console.log(`from a repository: git+${STRUT_CODE_REPO}@main (public), git+${ACME_TOOLS_REPO}#package (private); Software: git+${STRUT_SOFTWARE_REPO}@stable (a bundle)`);
console.log(`publishing: stadeum/canvas from ${STRUT_CANVAS_REPO}@main, changed here; Stakwork's index key ${STAKWORK_INDEX_KEY} at ${STAKWORK_INDEX_URL}`);
console.log(`calls: ${STRUT_VOICE_URL ? `handed to ${STRUT_VOICE_URL}` : `tokens for ${livekit.url}`}${FAKE_VOICE ? `, FAKE_VOICE=${FAKE_VOICE}` : ""}`);
const app = fake.state.github.app;
console.log(
  `github: an App calling back to ${app.callbackUrl}${app.expires ? ", its tokens good for eight hours" : ""}; in ui/.env:\n` +
    `  CONNECT_GITHUB_CLIENT_ID=${app.clientId}\n  CONNECT_GITHUB_CLIENT_SECRET=${app.clientSecret}\n` +
    `  CONNECT_GITHUB_SLUG=${app.slug}\n  CONNECT_GITHUB_URL=${fake.githubUrl}`,
);
const google = fake.state.google.client;
console.log(
  `google: a client calling back to ${google.callbackUrl}; in ui/.env:\n` +
    `  CONNECT_GOOGLE_CLIENT_ID=${google.clientId}\n  CONNECT_GOOGLE_CLIENT_SECRET=${google.clientSecret}\n` +
    `  CONNECT_GOOGLE_URL=${fake.googleUrl}`,
);
const [box] = fake.state.service.boxes.values();
console.log(
  `connect service: in place of both clients (CONNECT_GITHUB_SLUG stays), in ui/.env:\n` +
    `  CONNECT_SERVICE_URL=${fake.serviceUrl}\n  CONNECT_SERVICE_ID=${box!.id}\n  CONNECT_SERVICE_SECRET=${box!.secret}`,
);
