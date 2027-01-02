# Stack spec

Source of truth for `stack/stadeum.yml`: what each service is, what it is
given, and why. Refs to other repos are `file` or `file:line` at the commit
named.

## Containers

`docker compose -f stack/stadeum.yml [-f stack/dev.yml] up` starts exactly
these; there are no profiles. The Status page in stadeum-ui lists them all
but maple (`ui/src/lib/status.ts`, `SERVICES`). An admin may add images of
their own beside them (ops, "Added images").

| Service | Image | Role | Status page check |
| --- | --- | --- | --- |
| `caddy` | `caddy:2.11.8-alpine` | TLS and routing, the only published ports: `$HOST` → stadeum-ui, `strut.$HOST` → strut, an app's own domain → strut | None (stadeum-ui never calls it) |
| `neo4j` | `neo4j:5.26.32` | The graph: strut's workflows, steps and knowledge graph; bifrost's agent catalog | `GET {NEO4J_HTTP_URL}/` |
| `redis` | `redis:7.4.12-alpine` | bifrost's plugin state | None (stadeum-ui never calls it) |
| `bifrost` | `ghcr.io/stakwork/mothership:stable` | Model gateway: provider keys, a virtual key and a cap per person, the price table; accepts macaroon v2 (and Baklava, when set to); its own OIDC issuer for Anthropic | `/_plugin/trust/status` |
| `maple` | `ghcr.io/mapleprivacylabs/maple-proxy:0.4.5` | Maple's inference proxy: encrypts each request to Maple's enclave. The gateway's `maple` provider | None (stadeum-ui never calls it) |
| `strut-browser` | `ghcr.io/stakwork/strut-browser:stable` | The Playwright server strut's browser steps drive | None (stadeum-ui never calls it) |
| `strut` | `ghcr.io/stakwork/strut:stable` | The product: workflows, apps, the assistant | `GET {STRUT_URL}/health` with the key |
| `voice` | `sphinxlightning/sphinx-voice:stable` | A person's voice call with the assistant (sphinx-voice's 1:1 mode): the LiveKit room and the agent in it | None (stadeum-ui never calls it) |
| `treasury` | `ghcr.io/stakwork/sphinx-daemon:stable` | The Lightning wallet strut sells paid public runs through, Support in DMs and Jamie in linked tribes: a Sphinx daemon on an account of its own | None (stadeum-ui never calls it) |
| `bootstrap` | `node:22.20.0-alpine` | One shot: org signing key + trust registration | Org key registered with bifrost, same key as stadeum-ui's |
| `stadeum-ui` | `ghcr.io/stakwork/stadeum-ui:stable` (built from `ui/`) | Sign-in, the person, Calls, Members, Packages, Status, Updates, Backups; Earnings is strut's app (`strut/earnings`) framed among them for an admin | Running (it serves the page) |
| `ops` | `ghcr.io/stakwork/stadeum-ops:stable` (built from `ops/`, carrying `stack/`) | stadeum's releases, strut's updates, backups; the Docker socket | Reported in the last 3 minutes |

stadeum-ui has no Docker socket, so it cannot see container state; each
row's health is the HTTP check it already makes, and the rest show "Not
checked".

## Conventions

- Services reach each other by their compose service name on the networks
  they share ("Networks", below): `http://strut:3000`,
  `http://bifrost:8181`, `bolt://neo4j:7687`.
- Only caddy publishes host ports (`HTTP_PORT`, `HTTPS_PORT`).
- `restart: unless-stopped` on every long-running service.
- Logs rotate locally; shipping them to CloudWatch is opt-in ("Logging").
- One named volume per service that keeps state, named after it.
- Every image is pinned to a version or follows a channel, never `latest`.
  ops moves a service whose `stadeum.ops.update` label names a group, on the
  channel its tag names (`stable`). Every other pin is in the stack files,
  which are a release's: it moves when a release changes it, and Neo4j's
  only when an admin confirms it, after a backup.
- stadeum's own images are published by `.github/workflows/publish-images.yml`
  (amd64 + arm64, tagged with the short commit sha and `latest`) when what
  goes into one changes on main: `ui/` for stadeum-ui; `ops/`, `stack/`,
  `.env.example` or `scripts/init-env.sh` for stadeum-ops, which carries
  them. `promote-images.yml` moves `stable` for both to a commit's images,
  as strut's `promote-image.yml` does for strut's: that is a release.
  `scripts/promote.sh strut|stadeum` runs either on main's newest images
  and waits for it; `scripts/promote.sh voice` moves sphinx-voice's `stable`
  to its newest release (below, "voice"), `scripts/promote.sh mothership`
  the gateway's to its newest release (below, "bifrost"), and
  `scripts/promote.sh daemon`
  the treasury's to stakwork/sphinx master's newest image (below,
  "treasury").
  `stack/dev.yml` builds them from the checkout instead (`stadeum-ui:dev`,
  `stadeum-ops:dev`), and ops never pulls a service that has a build.
- A box's own changes go in `stack/local.yml`: a compose override beside
  `stadeum.yml` that ops and `scripts/install.sh` add last when it is there,
  and that no release writes. `.env` is the box's too. The images an admin
  adds on the Updates page are in `stack/images.yml`, which ops writes from
  their settings and adds before `local.yml` (ops, "Added images").

## Networks

strut's agents run shell commands in its container, so whatever shares a
network with strut is what they can reach. Four networks keep that to what
strut calls and what calls it:

| Network | On it | For |
| --- | --- | --- |
| `default` | caddy, neo4j, bifrost, strut, voice, treasury, stadeum-ui | What strut calls (Neo4j, the gateway, stadeum-ui's grant and refresh routes, voice, the treasury) and what calls strut |
| `private` | bifrost, maple, bootstrap, stadeum-ui, ops, fluent-bit | What strut has no business with; bifrost and stadeum-ui are what those call |
| `redis` | bifrost, redis | Redis is bifrost's alone |
| `browser` | strut, strut-browser, the images an admin adds | A page or an added image reaches strut and nothing else |

- **A new service** goes on `private`, unless strut calls it or it calls
  strut: one with no `networks:` lands on `default`, in strut's reach.
  `scripts/install-test.sh` lists who strut can reach, and fails until a
  change to that list is meant.
- **A release that moves ops to another network** leaves stadeum-ui on the
  old one too. The one-off ops that applies a release is made from the
  files it replaces (ops, "A release"), so it is on ops's old networks,
  and it says there what it did.
- ops asks strut's `/health` from inside strut's container (`docker compose
  exec`), with the key that is there, so the two share no network.

## Services

### caddy
- `stack/caddy/Caddyfile`, three sites: `{SCHEME}://{HOST}` → `stadeum-ui:3000`,
  `{SCHEME}://strut.{HOST}` → `strut:3000`, and
  `{SCHEME}://mothership.{HOST}` → `bifrost:8181`. The compose file sets
  `SCHEME=https`, `HOST` and `ACME_EMAIL` in its environment. Over https a
  fourth, with no name, is an app's own domain (below).
- **https:** Caddy fetches and renews the certificates (Let's Encrypt; also
  ZeroSSL when `ACME_EMAIL` is set) and redirects http to https. Ports 80
  and 443 must reach the box from the internet.
- **No HTTP/3.** The Caddyfile serves HTTP/1.1 and HTTP/2 only, and 443/udp
  is not published. Over QUIC, Caddy 2.11.8 sometimes could not deliver a
  response to a browser. The write stalled until Caddy's one-minute write
  idle timeout, and every later response on that connection failed the
  same way (`writing: deadline exceeded`). Strut stayed healthy, and the
  app frame showed "Request timed out". HTTP/2 never did this
  (2026-11-26). A browser that cached the old `Alt-Svc: h3` falls back to
  TCP by itself.
  Volume `caddy` at `/data` keeps the certificates and the ACME account.
- **strut:** `flush_interval -1`, so run tails and the chat (SSE) pass every
  chunk on at once. WebSocket upgrades (`/rooms`, `/channels`,
  `/audio/stream`) pass through `reverse_proxy` as they are. Precedent:
  strut `deploy/voice/Caddyfile`.
- **Same site.** strut's session cookie is `SameSite=Lax`, so the browser
  sends it to the framed UI only when strut and stadeum-ui are the same site:
  strut at `strut.$HOST`, under `$HOST`. Keep that layout.
- **Local (`stack/dev.yml`):** `SCHEME=http`, so Caddy serves port 80 only and
  fetches no certificate. `HOST` stays `stadeum.localhost`: every
  `*.localhost` resolves to the machine, and with a dot in it
  `strut.stadeum.localhost` is the same site as `stadeum.localhost`. Bare
  `localhost` and `strut.localhost` are two sites (`localhost` has no
  registrable domain), and the frame's cookie would not reach strut.
- No Docker socket: the routes are in the Caddyfile, not in labels.
- **bifrost's providers' endpoints alone are routed**, at
  `mothership.{HOST}`: `/openai/*`, `/anthropic/*` and `/genai/*`, for a
  machine outside the box that strut grants model calls (a pod's apps),
  with a grant's key (`docs/models.md`, "A grant's key"); and its two issuer
  documents, `/.well-known/openid-configuration` and
  `/.well-known/mothership-jwks.json`, public keys for Anthropic to check the
  identity tokens it signs. And its dashboard, the plugin's `/_plugin/*`,
  for an admin who opens it from stadeum-ui's Mothership link with a
  one-use ticket (`docs/mothership-spec.md`, "Opening the gateway's
  dashboard"). The three ways to a dashboard session answer 404 there:
  `/_plugin/login` (the password), `/_plugin/admin-credentials` (the
  password itself) and `/_plugin/auth/ticket` (a new ticket). Everything
  else there is a 404 too: strut and stadeum-ui call the rest on the
  network.
- **Routes for the box's network alone**: the `{HOST}` site answers
  `/api/ops/*` (ops's), `/api/mothership/*` (strut's grant keys) and
  `/api/connect/*/refresh` (strut's refresh of a person's token) with 404.
- **A box's old name** (`OLD_HOST`, after a move to `HOST`; a host that
  moves boxes gives it as `STADEUM_OLD_HOST`). The compose file makes
  `OLD_UI`, `OLD_STRUT` and `OLD_MOTHERSHIP` from it (`, https://<old
  name>`, empty without one), and the Caddyfile adds each to its site's
  addresses. So the old name's three answer as long as they point here:
  - `{OLD_HOST}` sends people on to `{HOST}` with a 308, path and query
    kept. Sign-in keeps its state in a cookie on one host, so the pages are
    on `{HOST}` alone. Another Stadeum's calls follow no redirect
    (`ui/src/lib/stadeums.ts`), so `/.well-known/stadeum`,
    `/api/stadeums/token` and `/api/stadeums/revoke` are answered there
    as they are, and the links other boxes made to this one keep renewing.
  - `strut.{OLD_HOST}` is strut, never redirected. Peel keeps the address
    of an app a person opened (a worker's Tasks) and follows no redirect
    to another host; strut signs a visitor in on the host they asked.
  - `mothership.{OLD_HOST}` is the gateway: a pod's key granted before the
    move names it until it is renewed.

  What a move does not carry: everyone signs in again at `{HOST}`; a
  member's Peel link renews against strut's address as `STRUT_PUBLIC_URL`
  names it, so they link Peel again; and this box's own links to other
  Stadeums were made under its old address, which the other box checks at
  each renewal, so they end there and are made again on the Account page.
  The gateway signs as `https://mothership.{HOST}` from the restart on
  (`BIFROST_IDENTITY_ISSUER`): for Anthropic without a key, its new issuer
  is registered first (`docs/models.md`, "Anthropic without a key").
- **An app's own domain.** A public app can be the whole of a domain its
  owner has (`example.com` shows the app at `/`): strut's public view keeps
  the names (an app's `domains`, which an admin types on the app's page,
  Sharing, `ui/src/app/(app)/apps/public.tsx`, once it is public; strut's own
  Public view tab writes the same list) and answers a listed host with that
  app alone. The Caddyfile's last site,
  `https://` with no name, is every name that is none of the box's own: it
  is strut's, the `Host` kept. Its certificate is fetched ON DEMAND, at the
  first request for the name, and only after strut says a public app lists
  it (`on_demand_tls`'s `ask`, strut's open `GET /public/domain?domain=`,
  called on the box's network). So:
  - The owner does two things and an operator none: type the domain in,
    and point its DNS at the box with one record: a subdomain a `CNAME` to
    `{HOST}`, which follows the box if its address changes; a registered
    domain itself (`example.com`, `example.co.uk`: the public suffix list,
    `tldts`) an `A` record at the address `{HOST}` has, since it cannot be a
    `CNAME`. The app's page shows each domain's record under "How to point
    a domain here", and whether the domain reaches the box now, by its
    `CNAME` or its address (`ui/src/lib/domain-dns.ts`, looked up when the
    page loads). The first visit waits while the certificate is fetched.
    Nothing in `.env` changes.
  - A name nothing lists gets no certificate, whoever points it here, so
    its https never connects; its plain http is sent on to https like any
    other. Taking a domain off the app stops the next certificate, not the
    one Caddy holds.
  - A request that names one of the box's own hosts in TLS and another in
    `Host` reaches strut under that other name. It gains nothing: strut
    answers a host no app lists as it answers its own name, behind the
    same key.
  - Plain http (`stack/dev.yml`) has no certificate to fetch and no such
    site: the snippet `app_domains_http` is empty, `app_domains_https` is
    the site, and the Caddyfile imports `app_domains_{$SCHEME}`.
  - A visitor's browser sign-in is kept per site, so a person who used the
    app at `strut.{HOST}` is a new visitor on the domain.
  - `scripts/install-test.sh` (15) runs it over https with Caddy's own CA
    and a stand-in strut.

### neo4j
- The stock `neo4j:5.26.32`: no APOC, no GDS, no index initializers. 5.26 is
  the last 5.x (the LTS) and the patch strut's own `docker-compose.yml` pins.
- **PINNED, and held.** Neo4j cannot open a store a newer version wrote.
  Its label `stadeum.ops.upgrade: confirm` makes ops hold a release that
  changes its image until an admin presses Upgrade Neo4j on the Updates
  page; ops then backs up and applies it ("ops", below).
- Who needs what from it:
  - strut's graph backend (`STRUT_WORKSPACE_BACKEND=graph`) needs fulltext
    and vector indexes (5.13+) and makes its own at boot.
  - bifrost keeps its agent catalog and evals in it, over the HTTP Cypher
    endpoint (`NEO4J_HTTP_URL` + `/db/neo4j/tx/commit`, user `neo4j`,
    `NEO4J_PASSWORD`). Its schema is three `CREATE … IF NOT EXISTS`
    statements run before the first write (stakgraph
    `gateway/internal/graphclient/schema.go`), and no query in
    `gateway/internal` calls APOC or GDS (stakgraph `b8f16c5b`). Nothing on
    the inference path reads the catalog.
  - So nothing in the stack needs sphinx-swarm's plugins or `apoc.initializer`
    indexes.
- Memory: `NEO4J_HEAP_INITIAL/HEAP_MAX/PAGECACHE/TX_TOTAL_MAX/TX_MAX`,
  defaults `1g/1g/1g/1g/512m` (laptop sizes; raise them on a real box).
- Private: no published port, no route.

### redis
- `redis:7.4.12-alpine`, `redis-server --appendonly yes`, volume `/data`.
  Only bifrost uses it (`BIFROST_PLUGIN_REDIS_URL`): what each run and
  agent spent, revocations, and its dashboard's sessions. The two share a
  network with nobody else.
- **A password**, `REDIS_PASSWORD`, which `scripts/init-env.sh` makes and
  redis and bifrost alone are given. It is an argument, never kept in the
  volume, so a new one needs only a restart of the two. A box from before
  it takes the release with none (the stack reads a blank as no password),
  and gets it when the installer runs again.
- **PINNED** to the newest 7.4: 7.4.3 to 7.4.12 are fixes, most of them
  security ones (Redis's `00-RELEASENOTES`), and change neither the RDB nor
  the AOF format: 7.4.12 opens what 7.4.2 wrote and 7.4.2 opens it again,
  so an update can be rolled back.
- The healthcheck is `redis-cli -e ping`: without `-e` it exits 0 on an
  error answer, a refused password among them.

### bifrost (mothership / LLM gateway)
- `ghcr.io/stakwork/mothership:${MOTHERSHIP_TAG:-stable}`, amd64 + arm64,
  port 8181 (a wrapper that proxies to bifrost-http on 127.0.0.1:8080). Do
  NOT set `APP_PORT`/`APP_HOST`. Its version tags are stakwork/mothership's
  releases: the gateway left stakgraph for its own repository (its image
  was `ghcr.io/stakwork/stakgraph-gateway`, last pinned at `v0.4.399`).
  `v0.5.0` (stakwork/mothership `628da7d`) runs Bifrost v2.6.0, accepts
  only macaroon v2 (stakwork/mothership#2; `docs/mothership-spec.md`, d)
  and can sign for itself (stakwork/mothership#1; below).
- **Its channel.** mothership publishes an image per GitHub Release
  (`:<tag>` and `:latest`, amd64 + arm64). Its `promote-image.yml` copies a
  release's image to `:stable` by digest, and refuses one without both
  platforms; `scripts/promote.sh mothership [version]` runs it for the
  newest release, or the one named, and checks the tag moved. Every model
  call strut makes goes through the gateway, so ops moves it in strut's
  group (`stadeum.ops.update: strut`): one restart, one health check, one
  rollback. A release's tag in `MOTHERSHIP_TAG` (`v0.5.0`) pins a box's;
  the old `BIFROST_TAG` is no longer read. A release of its that moves
  Bifrost can migrate `config.db` and `logs.db` one way (next): ops's
  rollback then puts back an image that cannot open them, and going back
  is that image plus the last backup.
- Moving to `v0.5.0` is one-way on two counts. Bifrost migrates `config.db` and
  `logs.db` from v2.2.2 on its first boot, and some of those migrations
  cannot be undone by the old image (mothership README, "Upgrading
  Bifrost"): going back is the old image plus the last backup. And the old
  image accepts only v1 macaroons, the new one only v2: stadeum-ui re-mints
  every person's delegation as v2 on its first upkeep pass, a minute after
  it starts, which needs a strut that takes v2 (`PUT /llm/delegations`) in
  the same release.
- Volume `/app/data`.
- Env: `BIFROST_ADMIN_USER=admin`, `BIFROST_ADMIN_PASS` (bcrypted on first
  boot into `/app/data`), `BIFROST_PROVISIONING_TOKEN` ("The box's keys"),
  `BIFROST_PLUGIN_REDIS_URL`, `NEO4J_HTTP_URL`, `NEO4J_PASSWORD`. No
  provider key: an admin sets each on stadeum's Models page, which writes it
  to bifrost's config store, the only place it lives (`docs/models.md`).
- stadeum-ui keeps bifrost's request log (prompts included) 60 days, not the
  image's 365, through bifrost's `PUT /api/config`.
- `BIFROST_PLUGIN_ENFORCE_MACAROONS` and `BIFROST_PLUGIN_ENFORCE_BUDGETS` are
  fixed `true`: a call without a valid macaroon is a 401, one over a cap a
  402. `docs/mothership-spec.md` has the contract.
- `BIFROST_PLUGIN_TOKENS=${MOTHERSHIP_TOKENS:-v2}`: the token formats it
  takes, `v2`, `both` or `baklava`. It goes with stadeum-ui's
  `MOTHERSHIP_MINT`, in an order (`docs/mothership-spec.md`, g). A gateway
  from before Baklava ignores it.
- `HIVE_ORIGIN=https://${HOST}` (`http://` in `stack/dev.yml`): the one
  page besides its own that may frame the dashboard (its
  `frame-ancestors`), the box's own, in place of the image's default, Hive.
- `BIFROST_IDENTITY_ISSUER=https://mothership.${HOST}` (`http://` in
  `stack/dev.yml`): the gateway is its own OIDC issuer. It keeps a P-256
  signing key in `/app/data/identity/` (so in the backup), serves
  `/.well-known/openid-configuration` and `/.well-known/mothership-jwks.json`
  (the public key), and rewrites a signed identity token for Anthropic every
  30 s. Nothing uses it until an admin connects Anthropic without a key
  (`docs/models.md`).

### maple
- `ghcr.io/mapleprivacylabs/maple-proxy:${MAPLE_PROXY_TAG:-0.4.5}`, port 8080
  on the private network only: no published port, no route in Caddy. It reads each
  prompt in plaintext and encrypts it to Maple's attested enclave.
- The gateway holds it as the OpenAI-compatible custom provider `maple`
  (`http://maple:8080`, `allow_private_network`), which stadeum-ui adds
  when an admin sets Maple's key on the Models page. Until then nothing
  calls it. It holds no key: the gateway sends Maple's on each request.
- `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, 256 MB. No state, so
  no backup label; pinned, so a release that changes the pin moves it. It
  passes Maple's stream through, `[DONE]` included, so the gateway needs
  none of its stream flags for it (stakwork/stakgraph#1844).

### strut-browser
- `ghcr.io/stakwork/strut-browser:${STRUT_BROWSER_TAG:-stable}`: the
  Playwright server behind strut's `browser/*` steps. The builder looks at
  the apps it makes through it.
- Its version must match strut's `playwright-core` major.minor (the server
  refuses any other). strut's `promote-image.yml` moves both `stable` tags
  together, and ops moves the two containers together (group `strut`). A
  pinned strut (`STRUT_IMAGE_TAG=2fe953a`) needs the browser pinned to the
  version that commit uses (`STRUT_BROWSER_TAG=1.63.0`).
- It sits on its own network (`browser`) that strut joins: a page it loads can
  reach strut, but not Neo4j, bifrost or stadeum-ui.
- `BROWSER_WS_PATH`, generated by `scripts/init-env.sh`, is its one door; a
  page it loads must not be able to guess it.

### strut
- `ghcr.io/stakwork/strut:${STRUT_IMAGE_TAG:-stable}`, amd64 + arm64, port
  3000. `stable` is the channel strut's promote workflow moves
  (stakwork/strut#527); ops follows it. A commit tag pins one image.
- Based on strut's own `docker-compose.yml`:
  `STRUT_WORKSPACE_BACKEND=graph` with `NEO4J_URI=bolt://neo4j:7687`,
  `NEO4J_USER`, `NEO4J_PASSWORD`;
  `STRUT_WORKSPACE=/data/workspace`, `STRUT_MODEL_DIR=/data/models`;
  `BROWSER_WS_URL=ws://strut-browser:3000` + `BROWSER_WS_PATH`.
- No Jarvis ontology: strut seeds its own types on Neo4j (Claim, Check,
  Evidence, Concept and its `Strut*` types, stakwork/strut#536) and agents
  and apps add theirs at runtime. Strut no longer carries Jarvis's library
  (stakwork/strut#543).
- `STRUT_API_KEY` ("The box's keys"): every route needs it, or a session
  cookie. It never reaches a browser.
- `STRUT_SECRET_KEY`, generated: encrypts strut's secret stores
  (`secrets.json`, and the delegations in `mothership.json`). Losing it loses
  what they hold; the backup must keep it.
- `STRUT_MOTHERSHIP=1` mounts `/llm/delegations`; `STRUT_MOTHERSHIP_REQUIRED=1`
  makes a model call with nobody to bill a step error. Both are fixed on, like
  bifrost's flags.
- `STRUT_MOTHERSHIP_GRANTS_URL=http://stadeum-ui:3000/api/mothership/keys`:
  where strut asks for a grant's key, when a step grants model calls to a
  machine outside strut (a pod), with `STRUT_MOTHERSHIP_GRANTS_TOKEN`
  (`docs/models.md`, "A grant's key"). A strut from before grants ignores
  it; one from before the grants key sends `STRUT_API_KEY`, which
  stadeum-ui takes only while the grants key is unset.
- `STRUT_MOTHERSHIP_PROVIDERS_URL=http://stadeum-ui:3000/api/mothership/providers`,
  set only when `.env` has `STRUT_MOTHERSHIP_PROVIDERS_TOKEN`: where strut
  adds a model provider an admin approved, with a key a person stored
  there (`docs/models.md`, "A provider strut adds"). The key has no
  fallback; a box from before it gets it by running the installer again.
- `CONNECT_URL=http://stadeum-ui:3000` and `CONNECT_TOKEN`, the secret
  strut and stadeum-ui share: strut refreshes a person's secret whose
  access token expires (`GOOGLE_TOKEN`, some GitHub Apps' too) at stadeum-ui's
  `POST /api/connect/<provider>/refresh`, with the token as the bearer (the
  connect seam, below). The URL is set only when the token is in `.env`;
  `scripts/init-env.sh` generates it, and a box from before it gets it by
  running the installer again. Without it strut refreshes nothing.
- No provider keys and no `LLM_PROVIDER`: strut calls a model only through
  bifrost, on the caller's delegation, so it boots and runs with none.
- `STRUT_HOST_CONFIG` (`stack/strut/host-config.json`) takes the model pin
  off strut's shipped workflows (job, orchestrator, builder), so they run on
  `STRUT_DEFAULT_MODEL`: the org default, which stadeum-ui writes to strut's
  settings with the allowed list (`STRUT_MODELS`). The env value is only
  what strut uses before stadeum-ui first sets it (`docs/models.md`). Its
  `"jamieConnect": false` takes Jamie's Connect icon away: a person links
  Peel on the Account page here (Sphinx, below). It is a top-level key, as
  strut reads it: an older strut ignores it and keeps the icon, where
  anything under `"jamie"` would stop it booting.
  `EXA_API_KEY` is optional (web search on a routed call; without it a routed
  call has `web_fetch` only). A host that gives every box one key passes
  it as `STADEUM_EXA_API_KEY`; a key saved in strut's secrets comes first.
- `STRUT_PUBLIC_URL=https://strut.${HOST}`: the base of the links strut hands
  a caller outside its UI (MCP artifact links, `ui` deep links).
- `STRUT_SIGN_IN_URL=https://${HOST}/strut`: where strut's own UI, opened
  directly with no session, sends a person to sign in ("The frame", below).
- Volumes: `strut-workspace` (runs, chats, artifacts, apps, the secret
  stores) and `strut-models` (`STRUT_MODEL_DIR`: the embedding model,
  fetched on first boot, and the speech models, fetched on first use: Kroko
  for speech to text, 57 MB, and Kokoro for text to speech, 350 MB; about
  500 MB in all). `strut-models` is not in the backup: a restored box
  fetches the models again. strut's uv cache is not kept: it is a cache.
- Calls: `STRUT_VOICE_URL=http://voice:8080` and `STRUT_VOICE_TOKEN`, the
  secret strut and the voice service share. strut's `POST /voice/calls`
  (`specs/API.md` §15.2) hands a person's call to the voice service as they
  sent it, with the person as `x-strut-actor` and the token as the bearer,
  and answers what the service answers; it logs and keeps nothing of
  either. The URL is set only when LiveKit's key, its secret and the token
  are all in `.env` (compose's `${…:+…}`); without them strut answers 503,
  no voice service is configured, and the Calls page says so.
- The wallet: `LIGHTNING_DAEMON_URL=http://treasury:8095`,
  `LIGHTNING_DAEMON_TOKEN` (the treasury's receive token) and
  `LIGHTNING_DAEMON_PAY_TOKEN` (its pay token), set only when `.env` has
  all three of the treasury's wallet tokens (below, "treasury"). strut
  writes them into its encrypted `payments.json` at every boot (strut
  `specs/API.md` §18) and its wallet form shows the wallet as the
  deployment's.
- Support: `LIGHTNING_DAEMON_MESSAGE_TOKEN` (the treasury's message
  token), set only along with the wallet and only when `.env` has it.
  strut keeps it beside the pay token, off the services bag, and answers
  workers' DMs to "Support" with it, in its staff app's Support tab
  (strut `plans/support-chat.md`). Unset, the staff app shows no Support
  tab.
- The treasury as a host: `STRUT_HOST_KEYS=sphinx:<STRUT_HOST_KEY>`, set
  only when `.env` has `STRUT_HOST_KEY`. The treasury hands strut every DM
  to Support with it, as the worker who sent it (strut `specs/API.md`
  §13.4, §13.5; `plans/people-and-hosts.md` §5): a strut with hosts reads
  no DM itself. A strut from before hosts ignores the setting and reads
  the DMs with the message token. With it the treasury also runs each
  `@jamie` in a linked tribe as a turn, and follows the tribes people link
  from Peel (below, "treasury").
- `STRUT_PACKAGES` (`.env`, empty by default): packages strut installs at
  first boot, a JSON list of `{ ref, url?, digest? }`, what `POST
  /packages/install` takes (`specs/API.md` §16). A listed package not
  installed yet is installed once strut is up, in the background; one
  already installed is left alone, so the list never updates anything. A
  failed install is logged and tried again at the next boot; it never holds
  the box. Stadeum passes the value through and knows nothing of what is
  in it. After boot, an admin installs and uninstalls on the Packages page
  (stadeum-ui, below).
- Run logs (strut `plans/retention.md`, `plans/run-archive.md`):
  `STRUT_RETENTION` and `STRUT_ARCHIVE_S3_*` pass through from `.env`, blank
  by default, which strut reads as unset: logs stay, as before. Past the
  window (a duration, or a count of each workflow's newest runs; 7 days with
  a bucket) a finished run's event log leaves `strut-workspace`. With a
  bucket it is uploaded first and a read brings it back for a day; with
  none it is deleted and the run's summary stays. Nothing else strut keeps
  leaves without a bucket. The bucket is S3 or a store that speaks it (R2,
  B2, MinIO), versioned, with one prefix per box. The key pair is in
  strut's container, where its agents run shell: scope it to the box's
  prefix (`s3:PutObject`, `GetObject`, `DeleteObject`,
  `AbortMultipartUpload`; strut lists nothing). A host gives them at
  install as `STADEUM_STRUT_ARCHIVE_S3_*`, never asked, each taken only
  when given; a re-run keeps them, and `STADEUM_REPLACE` rotates the key.
  Strut reads them from the image that carries stakwork/strut#705 on.
- `STRUT_PUBLIC_RUNS_MAX` (`.env`, 1000 when blank): the most public runs
  (what the public view lets anyone start, a scanner app's title check
  among them) in flight on the box at once; past it a launch is a 429 to
  try again. Strut's own default is 10.
- `STRUT_TRIAL_CONCURRENCY` (`.env`, strut's 4 when blank): how many
  trial samples run at once on the box. Each runs in a throwaway strut
  and its journeys drive browser pages, about 1 GB a sample in flight:
  12 suits a 64 GB box, 4 a 16 GB one. Strut reads it from the image
  that carries stakwork/strut#1534 on.
  A host that gives no key pair but mounts credentials as strut's `~/.aws`
  names their profile in `STRUT_ARCHIVE_S3_PROFILE` and leaves `default`
  out, so nothing else in strut's container (a package's AWS SDK, the
  `aws` CLI in a shell) picks them up by default.
- Healthcheck: `GET /health`, which answers `{ ok }` without the key.
  `start_period` 180 s: the first boot seeds the schema and ontology and
  fetches the embedding model before it listens.
- strut's default server empties its own `process.env` after boot
  (`STRUT_ENV_SCRUB`), and its secrets answer a step nothing for strut's own
  keys, so a step cannot read strut's key by name.

### voice
- `sphinxlightning/sphinx-voice:${VOICE_TAG:-stable}` (Docker Hub), run as
  `node dist/one-to-one.js`: sphinx-voice's 1:1 mode, not the image's
  default meeting mode. From 0.44 the same process also joins a group call
  it is asked into (below). Port 8080 on the network only (`LISTEN_HOST=0.0.0.0`):
  no published port, no route in Caddy. No state, so no volume and no backup
  label.
- **Its channel.** sphinx-voice publishes an image per GitHub Release
  (`:<version>` and `:latest`, amd64 + arm64 from 0.42: an amd64-only image
  crash-loops on an arm64 box without emulation, and `up --wait` fails with
  it). Its `promote-image.yml` copies a release's image to `:stable` by
  digest, and refuses one without both platforms; `scripts/promote.sh voice
  [version]` runs it for the newest release, or the one named, and checks
  the tag moved. The service speaks strut's turn and call contracts, so ops
  moves it in strut's group (`stadeum.ops.update: strut`): one restart, one
  health check, one rollback for the three. A release's tag in `VOICE_TAG`
  (`0.43`) pins a box's.
- **A call** (strut `plans/private-voice.md` §4.1). The person's browser
  makes a fresh 32-byte key and sends it, as base64, to stadeum-ui's
  `POST /api/calls`, which hands it to strut's `POST /voice/calls` as the
  person; strut hands it here (`POST /calls`, `STRUT_VOICE_TOKEN` as the
  bearer). The service names a fresh room (`sphinx.call.voice.<32 hex>`)
  and two random identities, mints the person's token (this room, the
  microphone, 10 minutes to join), joins the room itself with the key,
  and only then answers `{ url, room, token, identity, agent, encrypted:
  true, voice }`. Each turn runs strut's orchestrator as the person
  (`x-strut-actor`, on the session `<person>/voice/<call>`), so what is said
  lands in the assistant's conversation; speech goes through strut's
  `/audio/transcribe` and `/audio/speak` with strut's key
  (`STRUT_API_KEY`). strut posts a turn's end back to
  `CALLBACK_URL_BASE=http://voice:8080`.
- **End-to-end encrypted.** Both sides key the room with the key STRING's
  UTF-8 bytes (LiveKit's PBKDF2, salt `LKFrameEncryptionKey`), not its
  base64 decoding, with `encryption` (audio and data channel), not the
  legacy `e2ee`. The browser publishes without Opus RED and DTX. The
  LiveKit server, the network and any relay carry audio and text they
  cannot read; the room name, the identities and the agent's state
  attribute go over LiveKit's signaling in the clear. The key crosses TLS
  to the box, so whoever runs the box could read it there.
- **LiveKit** is reached outbound only, by this container and by the
  person's browser: `LIVEKIT_URL` (default `wss://livekit.sphinx.chat`, the
  central server; any LiveKit server works), `LIVEKIT_API_KEY`,
  `LIVEKIT_API_SECRET`. A LiveKit key is admin over every room on its
  server; with the calls encrypted, one that leaks lets its holder join or
  end a call but not hear it. Every box shares the central server's pair
  (decided 2026-11-14), so it is not revocable one box at a time, and a
  box's admin can read it from their own backup's `.env`: accepted, since
  the calls stay unheard. `scripts/install.sh` asks for them on a fresh
  box (`STADEUM_LIVEKIT_API_KEY`, `STADEUM_LIVEKIT_API_SECRET`). Later: an
  option for a box to run its own LiveKit.
- **Calls off.** Without LiveKit's key and secret, or the token, its config
  refuses to start, so the command waits instead (`sleep infinity`, under
  `init: true`) and says why in its log: the box comes up, strut has no
  `STRUT_VOICE_URL`, and the Calls page says no voice service is
  configured. `scripts/init-env.sh` generates `STRUT_VOICE_TOKEN`; a box
  from before calls gets one by running `scripts/install.sh` again, which
  runs the release's `init-env.sh` (a box has no `scripts/` of its own: the
  script is in ops's image).
- **A group call** (`plans/group-calls.md`, from 0.44). Peel asks the box
  into a group call it started: `POST /voice/calls { mode: "group", room,
  key, record? }` as the person, which strut forwards as it forwards a
  person's own call. The room is Peel's (`sphinx.call.<name>`, never one of
  the box's own `sphinx.call.voice.` rooms), the key the call's, made by
  the Peel that starts it and posted in the call's link after `#`. The box
  joins first, encrypted, then Peel posts the link. `GET /voice/calls`
  answers `{ group, livekit }`: whether the box can join one (once strut's
  streaming recognizer answered; the service loads it at start, downloading
  it on a box without it) and the LiveKit it joins, so Peel offers the box
  only on that server. A person linked to the box joins with its ticket
  (`POST /voice/calls/ticket`, a `box_` identity), so their requests run as
  them; anyone else's run as the call's starter, on the conversation
  `host/voice/<call>`. A ticket is refused for a room the box is not in:
  the LiveKit key the box holds is admin over Hive's unencrypted calls too.
  The box hears each person through strut's `/audio/stream`, speaks with
  Kokoro, puts live words on encrypted `lk.transcription` text streams, and
  runs its gate through strut's `llm` step. Nothing new is needed in `.env`: no
  service, port, secret or setting.
- **Recording a call on the canvas** (`plans/call-canvas.md`, from 0.44).
  "Jamie, take notes on the canvas", or `record: true` when Peel asks the
  box in, starts a job of kind `Call Canvas` whose turns the service sends
  chunks of the call, cut at pauses; everyone in the call is told. While a
  call is recorded, everything said reaches the box's model, not only what
  a request sends. `STRUT_PUBLIC_URL=https://strut.${HOST}` is strut's
  address outside the box: Jamie names the app it shows by its link there,
  so a Peel linked to the box can show the app itself in place of the
  video (`plans/call-canvas.md` §6.5).
- **The model.** From 0.44 the voice turns ask for none unless
  `VOICE_MODEL` is set, so they run on strut's default: the org's model
  from the Models page, as a person's turns in Jamie do. A group call's
  gate asks for `VOICE_GATE_MODEL`, else the same default.

### treasury
- `ghcr.io/stakwork/sphinx-daemon:${TREASURY_TAG:-stable}` (stakwork/sphinx
  `wasm/daemon`): a Sphinx daemon on an account of its own, the wallet
  strut sells paid public runs through (strut `plans/paid-runs.md`,
  `specs/LIGHTNING.md`) and an admin withdraws from in strut's Earnings
  (`strut/earnings`, framed for an admin on stadeum's `/earnings`). Copied
  from sphinx-swarm's treasury. Why and what is open: `plans/treasury.md`.
- **Support.** Its alias is the org's name and `Support` ("Stakwork
  Support"; plain `Support` with no `STADEUM_ORG_NAME`; `DAEMON_ALIAS`):
  the contact an invite gives every new worker, who DMs it from Peel; staff
  answer from the Support tab of strut's staff app, every reply from it (strut
  `plans/support-chat.md`). A daemon with the DM routes takes a changed
  alias at start, so an account made as `treasury` is renamed, and a
  worker's contact follows with the next message they get.
- **Jamie in tribes.** In tribes it is `Jamie` (`DAEMON_TRIBE_ALIAS`),
  mentioned as `@jamie`; DMs keep Support's alias. A person linked to the
  box turns Jamie on in a tribe's details in Peel, which tells strut (a
  linked place, `POST /people/places`); strut nudges the treasury, which
  joins (strut `plans/jamie-in-tribes.md` §4). Each `@jamie` there is a
  turn of strut's orchestrator, launched with the host key as the person
  who spoke, or as the tribe's linker when strut doesn't know them, and
  strut posts the turn's end back to the treasury, which posts the reply
  in the tribe, threaded under the mention (`DAEMON_REPLY=strut`;
  stakwork/sphinx `wasm/daemon/README.md`, "Answering in tribes as strut's
  host"). A reply's files are linked to the Jamie app on the box's home
  (`DAEMON_JAMIE_URL=https://${HOST}/`, `?input=session=…`). Set only when
  `.env` has `STRUT_HOST_KEY`; without it `DAEMON_REPLY` is `none` (the
  command fills an empty one in, as the daemon's own default is `echo`),
  and it answers no mention and joins no tribe. A daemon from before its
  strut mode (stakwork/sphinx#440) refuses `strut` and does not start, and
  a strut from before linked places (stakwork/strut#787) has none, so
  Peel finds no host ready.
- **The tribe log.** Every message in the tribes it is in, not only the
  `@jamie` ones, goes to strut a batch at a time, at most a minute behind
  (`DAEMON_LOG=on`, set with the host key as `DAEMON_REPLY` is): one call
  of the `stadeum/messages` package's `log` step a batch
  (stakwork/strut-messages), which keeps each as a `Message` node in the
  graph, linked to its sender's Person when they linked their account. A
  box without that package refuses each batch, the daemon says so once in
  its log, and the messages are not kept. A daemon from before its strut
  log (stakwork/sphinx#456) refuses `DAEMON_LOG=on` beside
  `DAEMON_REPLY=strut` and does not start.
- **A workflow's post in a tribe.** A strut workflow posts in a linked
  tribe with its `place/post` step, run as any person linked to the box,
  in any tribe linked there: strut hands the post to the treasury on the
  places' hook (`{ "event": "post" }` on `/strut/places`), which posts it
  as Jamie and answers the message's id, one post per id (strut
  `plans/place-posts.md`; stakwork/sphinx `wasm/daemon/README.md`, "A
  workflow's post"). Only a workflow's step: never an agent's tool. A
  member's reply to such a post is a turn only with `@jamie`. A daemon
  from before posts answers the post as a nudge, and the step fails with
  `host_cannot_post:`, posting nothing.
- **Money.** Every tribe charges its join price and its price per message,
  and every reply or workflow post costs at least 1 sat, from the
  treasury's balance, the money paid runs earned. No cap (strut `plans/jamie-in-tribes.md` §9,
  decision 6).
- **Who calls it.** strut alone, at `http://treasury:8095`, on the stack's
  network: no published port, no route in the Caddyfile. Besides the
  wallet and Support's sends, strut posts each turn's end there
  (`/strut/end`), and nudges it when the linked tribes change or hands it
  a workflow's post in one (`/strut/places`), both opened by the callback
  token alone
  (`DAEMON_CALLBACK_URL=http://treasury:8095`; the daemon makes the token
  once and keeps it in `/data`). It connects out to its LSP (the image's
  default, `mqtt-broker.v2.sphinx.chat:8883`), the tribes it joins, and
  strut. While it can't reach the LSP it restarts and is never healthy;
  the box works without it, and the install only warns ("The install
  takes turns with ops", below).
- **What it calls.** strut, at `http://strut:3000` (`DAEMON_STRUT_URL`),
  with `STRUT_HOST_KEY` as `DAEMON_STRUT_KEY`, strut's `sphinx` host key:
  it hands strut's `support/receive` every DM, in order, a worker's file
  with it, again until strut takes it, and keeps how far strut has taken
  (stakwork/sphinx `wasm/daemon/README.md`, "Strut"). Both are set only
  when `.env` has the key. A strut that refuses the call (one from before
  hosts, or with no key) is tried again each minute and logged
  (`strut.push_failed`); nothing is lost, and once strut takes the calls
  the backlog goes from the first DM. With the same key it launches each
  `@jamie`'s turn, says at start who and where it is (`PUT /hosts/me`, its
  account and the nudge's address), and reads its linked tribes (`GET
  /hosts/places`) at start, on each nudge and every ten minutes.
- **Four tokens**, generated by `scripts/init-env.sh`, all different (the
  daemon and strut each refuse two equal ones): `DAEMON_RECEIVE_TOKEN`
  (invoices, lookups, payments in, the balance), `DAEMON_PAY_TOKEN` (those
  and `POST /pay`) and `DAEMON_MESSAGE_TOKEN` (the DM routes alone: read
  1:1 messages, fetch a worker's file, send a DM to an existing contact;
  no tribes, invoices, payments or invites) go to strut;
  `DAEMON_ADMIN_TOKEN` (every route: posting and tribes as the account) to
  the treasury alone. Without the three wallet tokens the command waits
  (`sleep infinity`, under `init: true`) instead of making an account
  nothing uses, strut has no wallet, and the box runs as before. The
  message token is optional: without it the wallet is as before and strut
  shows no Support tab. A fifth, `STRUT_HOST_KEY`, goes the other way
  (above, "What it calls"). A box from before the treasury, before
  Support, or before the host key gets what it lacks by running
  `scripts/install.sh` again: it runs the release's `init-env.sh`, which
  keeps every value `.env` has, and starts the stack.
- **The risk accepted.** strut hides `LIGHTNING_*` from steps and empties
  its `process.env` after boot, but a shell in strut's container can still
  read the environment the process started with, so an agent can read the
  pay token and spend the balance. Accepted on purpose: the treasury holds
  only what paid runs brought in, and the seed is never in strut's
  container (`plans/treasury.md` §2). The same goes for the message token:
  with it, a shell could read every worker's DM and write to any contact
  as Support (strut `plans/support-chat.md`, ruling 3 and §9). The host
  key is in strut's container too (`STRUT_HOST_KEYS`): with it a shell
  could hand strut a DM as any worker. That adds nothing: the same shell
  holds strut's key, which signs anyone in. So is the callback
  token, in the address strut posts each turn's end to: with it a shell
  could make Jamie post in a linked tribe. That adds nothing either: what
  Jamie posts there is already an agent's words, and every post's price
  is the balance the pay token spends.
- **`treasury` (`/data`) is the money**: the account's seed, made on the
  first start (never passed in), and `wallet.jsonl`, the payments it took.
  Beside them, `strut.json`: the linked tribes it follows and Jamie's
  conversations in them.
  In the backup, stopped for the snapshot (`stadeum.ops.backup: stop`):
  `wallet.jsonl` is appended as payments settle. Lose the volume and every
  snapshot of it, and the sats are gone. `scripts/backup-restore-e2e.sh`
  checks the account (`GET /me`'s public key) comes back.
- **From an invite.** An LSP that requires invites (`INVITE_PRICE` on the
  mixer, stakwork/sphinx#465) registers no new account without one, and
  the treasury then never comes up: it waits 45 s for the registration,
  logs `could not reach the LSP`, exits and starts again. `DAEMON_INVITE`,
  a Sphinx invite link a host gives at install (`STADEUM_DAEMON_INVITE`),
  is the one the account starts from: its LSP and its sats. The daemon
  reads it only on the first start, the one that makes the account, so it
  must be in `.env` before the treasury first starts; after that it is
  ignored (`invite.ignored`). A host makes it ready first: an invite the
  LSP has not yet taken the payment for fails the registration the same
  way. Existing accounts, restores and moves need none.
- **One container per account.** A second daemon on the same seed knocks
  the first off the broker, so a box restored from a backup must not run
  beside the box it came from. `scripts/install.sh`'s restore and the
  Backups page say so.
- **Its channel.** stakwork/sphinx's `publish-daemon.yml` pushes an image
  per change to `wasm/daemon` (or what it builds from) on master, tagged
  with the short commit sha and `latest`; `promote-daemon.yml` copies one
  to `stable`, by digest, and refuses one without both platforms.
  `scripts/promote.sh daemon [commit]` runs it on master's newest image.
  ops moves the treasury in strut's group: strut's payer and the daemon's
  wallet routes are one contract. A recreate keeps the volume.
- Every capability dropped, `no-new-privileges`; the image runs as its own
  `node` user. Healthcheck: `GET /health` (no token), or healthy at once
  while it waits for its tokens.

### bootstrap
- `node:22.20.0-alpine`, runs `stack/bootstrap/org-identity.mjs` once: the org
  signing key in the `org` volume, and its registration with bifrost.
  Idempotent; `docker compose … run --rm bootstrap` re-runs it. An update
  never starts it (`restart: "no"` makes it a one-shot to ops).

### stadeum-ui
- `ghcr.io/stakwork/stadeum-ui:${STADEUM_IMAGE_TAG:-stable}`, built from
  `ui/`, port 3000, volume `/data` (`stadeum.db`), the `org` volume
  read-only. Healthcheck: `GET /api/health` (the database answers).
- Stops at once: the image runs its migrations, then `exec`s node, and the
  service runs under `init: true`. Before (2026-12-18) sh was PID 1 and
  Docker's SIGTERM went unheard, so every stop, a nightly backup's among
  them, waited the 2 minutes ops gives it and ended in a kill.
- `STRUT_URL=http://strut:3000` (every API call) and
  `STRUT_PUBLIC_URL=https://strut.${HOST}` (the frame).
- One strut client, `ui/src/lib/strut/client.ts`, with
  `Authorization: Bearer <STRUT_API_KEY>`: `GET /health` (Status),
  `GET/PUT/DELETE /llm/delegations[/:actor]` (each person's delegation),
  `GET /llm/mothership` (the formats it takes),
  `PUT /actors/:actor/secrets/:NAME` (a person's connected token, the
  connect seam's), `POST /auth/ticket` (the frame, and
  a call's artifact), `POST /peers/tokens`, `GET /peers`,
  `PUT/DELETE /peers/:id` and `PUT/DELETE /peers/:id/people/:actor` (other
  Stadeums), `POST /voice/calls` with the person as
  `x-strut-actor` (a call), and for the Packages page `GET /packages`,
  `GET /packages/search`, `GET/PUT/DELETE /packages/indexes[/:id]`,
  `POST /packages/install` and `DELETE /packages/:publisher/:name` with
  the admin as `x-strut-actor`, `GET /packages/installs[/:id]`,
  `GET /packages/subscriptions`, `PUT /packages/subscriptions/:id` with
  the admin as `x-strut-actor`, `POST /packages/subscriptions/:id/sync`,
  `DELETE /packages/subscriptions/:id?uninstall=1`,
  `GET /secrets` (names) and `PUT /secrets/:name`; and `GET /automations`
  with `PUT /workflows/:name/owner` (who pays for strut's own schedules,
  below).
- `MOTHERSHIP_MINT=${MOTHERSHIP_MINT:-v2}`: the format of the delegations
  it mints, `v2` or `baklava` (`docs/mothership-spec.md`, g).
- **Removing a person ends their model access** (`removeMember`,
  `ui/src/lib/mothership/revoke.ts`). The gateway checks a delegation by
  itself, so it is told as well as strut: a cutoff for their actor
  (`PUT /_plugin/revoke/user/:actor`), which refuses every delegation
  issued to it so far, and their virtual keys deleted, grants' among them.
  The removal records what is owed in the same transaction (`Revocation`),
  and the row goes once the gateway has done both; until then stadeum-ui
  tries again each minute. Invited again, the person has a new actor, which
  the cutoff doesn't name.
- **The box's owner pays for what strut runs on its own schedule**
  (`ui/src/lib/strut-schedules.ts`). Strut runs some work with nobody
  asking: the dream, which each hour tends the organization's memory from
  what people said and what happened, and calls no model when nothing is
  new. Strut runs a schedule as its workflow's owner, on their delegation,
  and its own workflows have none, so with
  `STRUT_MOTHERSHIP_REQUIRED=1` they would launch nothing. Each hour, and a
  minute after start, stadeum-ui gives each one that is on and has nobody
  to pay the admin who has been here longest, the first admin on most
  boxes. One whose owner was removed here goes to them too. An owner who is
  still a person here is kept, so another admin can be given it with
  `PUT /workflows/:name/owner`. Stadeum names no workflow: strut marks its
  own schedules (`setBy`), and a strut from before that mark has none to
  pay for. A package's schedule, and one a person made, are not touched.
- **Sign-in comes back.** A signed-out visitor is sent to
  `/signin?next=<the page, query and all>` and lands there after signing
  in. The middleware (`ui/src/middleware.ts`) hands each page its own
  address in `x-stadeum-path`, set by it whatever the request carried;
  `next` is kept only as a path on this site, never sign-in or the API
  (`ui/src/lib/next-path.ts`).
- **Sign-in with a password** (`ui/src/lib/password.ts`), for a person
  with neither a Google nor a Microsoft account. Stadeum sends no mail, so
  nothing proves who owns an address, and a password is never chosen by
  signing up: whoever guessed an invited address would take the invite.
  - **The link.** On the Members page an admin makes a link (the row's
    menu, Password link) and sends it themselves. It is shown that once,
    and only its hash is kept. It works once, for seven days; a new one
    replaces it; revoking the invite or removing the person deletes it. A
    forgotten password is a new link.
  - **Who gets one.** An invited email, or a member who already signs in
    with a password. Never a member who signs in with a provider: whoever
    held the link could sign in as them unnoticed, since their own sign-in
    would go on working. An invite's link stops working the same way once
    the person has joined through a provider. An admin can still take over
    a person who signs in with a password, by making a new link: that
    person's own password stops working, which is how they find out.
  - **Choosing.** The link opens `/password`, where the person chooses a
    password of ten characters or more and is signed in. An invited person
    becomes a member there, with the invite's role. The password is kept
    as scrypt's hash on the person's row (N 2^15, r 8, p 3, the cost kept
    in the hash so it can be raised).
  - **Signing in.** The sign-in page shows an email and password under the
    providers once anyone on the box has a password or a link, so a box
    that uses neither looks as before. It is an Auth.js Credentials
    provider (`password`), on every box, with no setting: without a link
    from an admin nobody has a password to try.
  - **Wrong tries.** Ten for an email, then none, right password or not,
    until fifteen minutes after the first. An unknown email and a person
    with no password are answered as a wrong password is, in the same
    time. The count is in the process's memory, so a restart clears it.
  - **Not built.** A password for the first admin of a new box, who has no
    invite and no admin to make the link: they sign in with a provider, or
    someone who can invites them. A person changing their own password. A
    link sent by mail: the same link, once stadeum can send any.
  - A person's email is their identity whichever way they sign in: Google
    signs the same person in as a password does, when it vouches for the
    same address.
- **Sign-in with Microsoft** (`ui/src/auth.ts`, `microsoftEmails`). A
  person's email is their identity here, and in Microsoft's tokens it is
  whatever the person's tenant wrote. So it depends on the issuer
  (`AUTH_MICROSOFT_ENTRA_ID_ISSUER`):
  - **One tenant** (`https://login.microsoftonline.com/<tenant-id>/v2.0`):
    Auth.js takes only that tenant's tokens (their `iss` must be the
    issuer), so its addresses are the org's own: `email`, else
    `preferred_username`, else `upn`.
  - **Any other** (`.../organizations/v2.0`, `.../common/v2.0`, or blank,
    which is Auth.js's `common`): every tenant's people may ask. Only
    `email` counts, and only when the token carries `xms_edov`, Microsoft's
    word that the email's domain owner is verified: `true`, though some
    tokens carry it as `"1"`. Without it the sign-in is refused ("No
    verified email came back from the sign-in provider."), and the log says
    whether the claim was missing or false.
  - **The claim is optional**, so the app registration asks for it. On the
    app's Manifest page in the Entra admin center, under `optionalClaims`:

    ```json
    "idToken": [
      { "name": "email", "essential": false },
      { "name": "xms_edov", "essential": false }
    ]
    ```

    Leave `acceptMappedClaims` unset in such an app, as Microsoft asks of
    every multi-tenant one.
- **Sign-in through a bounce** (`STADEUM_SIGNIN_BOUNCE`,
  `ui/src/lib/signin-bounce.ts`). Google takes no wildcard in a redirect
  URL and has no API to add one, so boxes under one domain can't each
  register their own. With the setting (e.g. `https://auth.example.com`)
  they share the bounce's. Google and Microsoft are registered once, with
  `<bounce>/api/auth/callback/google` and
  `<bounce>/api/auth/callback/microsoft-entra-id`, for every box.
  - Auth.js sends the provider to the bounce on both legs
    (`redirectProxyUrl`): the authorization, and the code exchange that
    must repeat its `redirect_uri`.
  - The box puts its label, its host's first name (`acme` for
    `acme.example.com`), in front of the OAuth `state`: `acme.<state>`.
  - The bounce reads the label and redirects to
    `https://<label>.<its domain>`, with the path and query unchanged. It
    holds no secret, checks nothing else and stores nothing. A Caddy site
    does it:

    ```
    auth.example.com {
    	@box vars_regexp box {query.state} ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)\.
    	redir @box https://{re.box.1}.example.com{uri} 302
    	respond 400
    }
    ```

  - The box takes its label off when the callback comes back, before
    Auth.js checks the state against its own cookie.
  - Every box behind one bounce holds the same client secrets. The state
    cookie and PKCE still bind each code to the browser that started the
    sign-in, so one box can't sign in to another. Run a bounce only for
    boxes whose `.env` you alone hold, and name no box like the bounce.
  - Not Auth.js's own redirect proxy (`AUTH_REDIRECT_PROXY_URL`): its
    proxy decrypts the state, so every box would share one `AUTH_SECRET`,
    and any box could forge another's sessions.
- **Google sign-in through a host's service** (`ui/src/lib/signin-service.ts`).
  A host's connect service ("Through a host's service", below) can hold the
  Google sign-in client's secret in the box's place. There is no setting of
  its own: sign-in goes through the service when `.env` has `AUTH_GOOGLE_ID`,
  a blank `AUTH_GOOGLE_SECRET` and all three `CONNECT_SERVICE_*`. With a
  secret, the box asks Google itself, as before. `install.sh` takes an ID
  with no secret only when there is a service.
  - It is OAuth 2 again, with the box's id and secret at the service as the
    client, PKCE (S256) and a state. The box sends the person to
    `<url>/signin/o/oauth2/v2/auth`. The service sends them on to Google
    with its own callback, `<url>/api/signin/google/callback`, the one
    redirect URI the client lists for every box, and then back to
    `https://<box>/api/auth/callback/google`, the address it holds for that
    id. The box trades the code it gets at `<url>/signin/token`, and gets
    Google's ID token and nothing else: `{ id_token }`.
  - **The box checks the token itself**, and takes nobody's word for who
    signed in: Google's signature, against Google's published keys (RS256
    alone); the issuer; `aud`, which must be `AUTH_GOOGLE_ID`; that it hasn't
    run out; and `nonce`, which must be the PKCE challenge of the sign-in
    this box began. So the service sends Google the challenge as the nonce.
    `email_verified` is held to as ever. Auth.js doesn't check the signature
    on a token it is handed over TLS, so this isn't left to it.
  - It is still Auth.js's `google` provider, with the same account id
    (Google's `sub`) and callback, so nobody is a second person, and
    sessions go on.
  - The box asks `<url>/health` before it sends anyone there. When that
    fails, the sign-in page says that Google sign-in isn't answering, and
    the other ways in work as ever.
  - The box's own Google app still comes first, and never goes through the
    service. Neither does Microsoft.
- **The box's own Google app** (`ui/src/lib/google-app.ts`, the Google
  page under Members). An admin gives the box a Google OAuth client of the
  org's own, for sign-in, Gmail or both, in place of the host's
  (`AUTH_GOOGLE_*`, `CONNECT_GOOGLE_*`). Google's pages then show the
  org's app, and Gmail is held to no host app's limits.
  - It is kept in stadeum-ui's database, the secret encrypted under
    `STADEUM_ENCRYPTION_KEY`, never in `.env`: a host that gives every box
    the same answers (fleet's Send to all, `STADEUM_REPLACE`) writes
    `.env` alone, so it can't put its own apps back. Remove goes back to
    the host's.
  - **Where Google sends people back:** the box itself, or a redirect
    address the admin gives: an address on the org's own domain that
    forwards here with the path and query kept (a 302). Google checks only
    that the redirect URI is one the app lists, so an app Google verified
    for the org's domain works on a box under another one, `stadeum.ai`
    with its same-site pods among them, without that domain proven in the
    org's Google project. Never through the bounce: its redirect URIs are
    in the host's apps alone. The page shows the two URIs the app must
    list: `<base>/api/auth/callback/google` and
    `<base>/api/connect/google/callback`.
  - **Sign-in waits for an admin.** A wrong app would keep everyone out,
    so sign-in keeps the host's app until an admin has signed in with the
    box's own. The page's Sign in with it marks that admin's browser
    (`stadeum-google-try`, a quarter of an hour) and sends it to Google
    with the box's app; Auth.js's config is made per request, so that
    browser alone gets it. Back here, an admin signed in: from then on
    everyone does. A member who sets the cookie changes nothing. Any
    change to what sign-in uses (the client, its secret, the redirect
    address, sign-in turned on) waits for an admin again. A box with no
    host app offers no Google sign-in until then.
  - Gmail uses the app at once: a failed connect costs only the person
    trying. A token connected through the host's app is that app's, so
    whoever connected before connects again.
- **An app's link from its Google sign-in** (`ui/src/lib/app-link.ts`,
  `POST /api/link/token`). A desktop or mobile app that signs a person in
  with Google gets the person's link to this box's strut with no screen
  here and nothing typed: it sends the ID token Google gave it.
  - A form, as OAuth's token URL takes one, public: `grant_type`
    `urn:ietf:params:oauth:grant-type:jwt-bearer` (RFC 7523) and
    `assertion`, the ID token. The token is checked as sign-in checks a
    person: Google's signature (its published keys, read again for a key
    it rotated in), its issuer, a client this box accepts, an
    `email_verified` email that sign-in admits (`admit`: a member, an
    invite, an allowed domain). An invited person becomes a member as at
    sign-in, and their delegation is made as it is.
  - **The clients it accepts:** the one sign-in uses, and, while the box's
    own Google app is for sign-in, that app and the other clients of its
    Google project an admin lists on the Google page (Other apps' client
    IDs): an app's own client, which a desktop app usually has.
  - It answers `{ access_token, token_type, expires_in, name, strut }`, as
    another Stadeum is answered: a person token through strut (`POST
    /peers/tokens`, one day), the box's name and its strut's address. A
    link is renewed by the same call with a fresh ID token, so a person
    removed here, or by their company at Google, is out within a day.
    Refusals: 400 `invalid_grant` (with why), 403 `access_denied` (not
    let in), 503 `temporarily_unavailable` (Google's keys or strut
    unreachable).
  - An app whose secret can't be read (the encryption key changed) is
    none, and the host's apps take its place.
- **The connect seam** (`ui/src/lib/connect.ts`, `ui/src/app/api/connect/`,
  `ui/src/app/connect/`;
  `plans/software.md` §2.1). A person connects an OAuth provider, GitHub
  or Google, and strut gets the token as their own actor secret
  (`PUT /actors/:actor/secrets/GITHUB_TOKEN`, `GOOGLE_TOKEN`). Every token
  the seam writes is a person's: there is no box token, and the seam never
  writes a deployment secret. Trading the code, and refreshing a token,
  needs the provider's client secret, which only stadeum-ui holds
  (`CONNECT_GITHUB_CLIENT_ID`, `_CLIENT_SECRET`, `_SLUG`;
  `CONNECT_GOOGLE_CLIENT_ID`, `_CLIENT_SECRET`; never in strut's
  container), or a host's connect service ("Through a host's service",
  below); everything else is a package's. A provider is one entry in
  the table in `connect.ts`, the only place that names one, and is there
  only when it has a client: the box's own app (an entry's `own`), else the
  box's at a host's connect service, else its client id and secret in
  `.env`; otherwise its routes are a 404.
  - **GitHub:** a GitHub App. Its settings decide its permissions, so a
    package asks for no scope, and whether its user tokens expire. Expiry
    can be off only on an App registered before 5 January 2027. With it on,
    a token lasts eight hours and comes with a refresh token, good for six
    months and for one use: using it ends it and the token before it. So
    the entry's `refresh` is `when sent`: strut gets what GitHub sends.
  - **Google** (`plans/gmail.md` §2, §3): a web OAuth client. It is a
    shared app a host gives the box (`CONNECT_GOOGLE_*`), as fleet gives
    GitHub's, or the box's own, which an admin sets on the Google page and
    which takes the host's place ("The box's own Google app", above; the
    table entry's `own`), with the redirect URI at the box's own base. The
    host's is never the sign-in's (`AUTH_GOOGLE_*`):
    Gmail's scopes are restricted, and would put sign-in behind Google's
    review. Its scopes are `gmail.readonly` and `gmail.compose`. Its authorize URL
    carries `access_type=offline` and `prompt=consent`, so every connect
    brings a refresh token, and `include_granted_scopes=true`, so one
    `GOOGLE_TOKEN` holds what every Google package asked for. Its access
    tokens last an hour: the entry's `refresh` is `always`.
  - A connect is always a person's click on the box's own page, never a
    link they followed: GitHub skips its consent page for someone who
    authorized the App before, so a link alone could connect them.
  - `GET /api/connect/:provider?return=&scope=&install=1`, the
    link a package's app opens, sends nobody to the provider. It forwards
    to the confirm page, `/connect/:provider` with the same parameters,
    from wherever it was followed (a signed-out person signs in first and
    comes back to it). The page says which provider, which box (its host),
    and that it is for the person signed in, and that an install installs
    the app too. It has one
    Continue and a way back to `return`, or says what is wrong. It can't
    be framed (`frame-ancestors 'none'`, `X-Frame-Options: DENY`, from
    `next.config.ts`).
  - Continue is `POST /api/connect/:provider` with the same parameters,
    taken only with an `Origin` that is stadeum's own public origin: not
    strut's, so a package's app can't skip the page, not another box's,
    and not none. The page and the POST check the ask alike: `return`
    must be on stadeum's origin or strut's (a path is stadeum's; absent,
    the home); each `scope` must be one the entry lists (GitHub's: none,
    the App's settings decide); `install=1` needs an install page
    (`github.com/apps/<slug>/installations/new`). Any other parameter
    is ignored. The POST signs the state then, so its hour starts at the
    click, and answers 303 to the provider.
  - The state is `<label>.<body>.<sig>`: the body base64url JSON of the
    provider, the person's actor, `return`, a nonce and the time;
    the signature HMAC-SHA256 under a key derived from `AUTH_SECRET`; the
    label as sign-in's, only with a bounce. It lasts an hour.
  - `GET /api/connect/:provider/callback` refuses a state that is bad,
    expired, or for another provider or another person. It trades the
    code at the provider's token URL with the client id and secret, writes
    each secret the entry names that the response holds as the person's
    own, and redirects to `return`. A response
    with none of them is a failure (GitHub answers a spent code with a 200
    and `{ error }`). For an entry with `refresh`, strut gets the access
    token with its lifetime, the refresh token and the provider:
    `{ value, expires_in, refresh_token, provider }`, and a response with
    no `expires_in` or no `refresh_token` is a failure too. With `when
    sent`, one with neither is a token that lasts, and strut gets
    `{ value }`. A refusal is a short page with a link back to
    `return` when the state was good. It keeps nothing and logs no code or
    token. An install comes back here with a code, and is a connect: its
    `installation_id` is ignored, the package reads installations itself.
  - `POST /api/connect/:provider/refresh { refresh_token }`: strut, when a
    person's secret is near its expiry. Strut alone calls it, on the box's
    network (Caddy's public site 404s it), with
    `Authorization: Bearer <CONNECT_TOKEN>`, compared in constant time. It
    posts `grant_type=refresh_token` with the client id and secret to the
    provider's token URL, and answers
    `200 { access_token, expires_in, refresh_token? }`, the last only when
    the provider rotated it, as GitHub does each time. `400 { error }`
    when the provider refuses the refresh token (the person revoked it,
    say), and for nothing else: `invalid_grant`, or GitHub's own
    `bad_refresh_token`, which it sends with a 200 (the entry's
    `refused`). Strut then deletes the secret, and the person
    connects again (strut `specs/API.md` §8.2). `502 { error }` when the
    provider doesn't answer, or answers anything else: `invalid_client`
    is the client's settings gone wrong, and costs nobody their token. Another
    bearer is a 401, and a body with no refresh token a 422. Without
    `CONNECT_TOKEN`, or for a provider with no `refresh`, it is a 404.
    Strut keeps the secret on all but the 400. It keeps and logs nothing:
    strut keeps the new token.
  - Through a bounce, the redirect URI is the bounce's
    `/api/connect/<provider>/callback`, so a GitHub App registers that one
    callback URL for every box behind it, and a Google client one redirect
    URI (`install.sh` prints each), registered once by whoever made the
    app. Without a bounce it is the box's own URL. The box's own Google
    app's is at its own base, the box or its redirect address, never the
    bounce's.
  - **Through a host's service.** A host that runs several boxes can keep
    its apps' client secrets off them. It runs a connect service, which
    holds them, and gives each box the service's address
    (`CONNECT_SERVICE_URL`) and an id and a secret of the box's own there
    (`CONNECT_SERVICE_ID`, `_SECRET`; stadeum-ui's alone, as a client
    secret is). With all three, GitHub and Google both go through it, in
    place of `.env`'s two clients; the box's own Google app still comes
    first. With any of them blank it isn't used. Google sign-in can go
    through it too ("Google sign-in through a host's service", above).
    - To the box the service is the provider: OAuth 2 with the provider's
      own paths, under `<url>/github` and `<url>/google`, and the box's id
      and secret as the client. Only two things are more than the provider
      gets. The link carries a PKCE challenge (RFC 7636, S256), whose
      verifier goes with the code: an HMAC of the state under a key derived
      from `AUTH_SECRET`, so the box keeps nothing in between. And an
      install's link carries the challenge and the `client_id` too, beside
      the state. It is still `CONNECT_GITHUB_SLUG` that gives the install
      page.
    - The service shows the person which box they are connecting, sends them
      to the provider, and sends them back to
      `https://<box>/api/connect/<provider>/callback`, the address it holds
      for that id, with the box's state as it was and a code that only that
      box can trade (or `error`). So the provider's callback is the
      service's, not the box's or the bounce's.
    - Its token URLs answer as the provider's do. The refresh token a box
      gets is one that only the service can use, for that box. Strut deletes
      a secret on `invalid_grant`, so the service answers that only for a
      token or a code that is no good, and any fault of its own, or a box it
      doesn't know, some other way. The provider's own refusal, GitHub's
      `bad_refresh_token` say, it passes on as it came.
    - While it is down, nobody makes a new connection, and a token that
      runs out is renewed once it is back: strut keeps the secret and says
      to try again. A GitHub token that doesn't expire goes on.
    - A box that starts using it keeps its people's GitHub tokens. Whoever
      connected Google before connects again, as with any other client.
  - `npm run fake-stack` has a fake GitHub App (`/github`): its authorize
    and install pages, with a button back to the callback, and its token
    URL, one use per code. With `FAKE_GITHUB_EXPIRES=1` its tokens expire,
    each with a refresh token good once. `CONNECT_GITHUB_URL` points GitHub's entry at
    it; compose never hands that to a box. It has a fake Google too
    (`/google`): its consent page, and its token URL, which trades a code
    for an access token that lasts an hour and a refresh token, and a
    refresh token for a new access token. Google's two URLs are on two
    hosts, so `CONNECT_GOOGLE_URL` puts both under the fake's; compose
    never hands that to a box either. A fake of a host's connect service
    (`/service`) stands in front of both.
- **Other Stadeums** (`ui/src/lib/stadeums.ts`; `plans/peering.md`). One
  box works on another through strut's peers, and every Stadeum plays both
  sides with nothing registered in advance.
  - `GET /.well-known/stadeum`, public: `{ name, strut }`, the org's name
    (already on the sign-in page: `STADEUM_ORG_NAME`, else the first part
    of the box's address) and strut's public URL.
  - **Two kinds of link.** The box's, for everyone here, an admin's: its
    token is the peer record's own. A person's own: strut keeps it under
    their actor and uses it in place of the box's for their work. Every
    link to one box shares one peer id.
  - **Connect** (anyone, on the Account page; **For everyone here**, an
    admin's alone, makes the box's link): the address must be
    https at a DNS name, never an IP address or a bare name (plain http
    only at a local name, in local mode), and answer the well-known
    document with a strut address at its own host or under it. The box
    signs a state (HMAC under a key derived from `AUTH_SECRET`, an hour)
    and sends the browser to the other's `/allow` with `client_id` (its
    own origin), `redirect_uri` (`<origin>/api/stadeums/callback`), the
    state, a PKCE S256 challenge and, for the box's link, `for=everyone`.
    The verifier is an
    HMAC of the state's nonce, so nothing is kept until the exchange.
  - **Allow** (`/allow`, an admin's, never framed): it names the asking
    box by its host and says what it may do. Its button posts from the
    box's own origin to `/api/stadeums/allow`, which keeps a grant
    (`PeerGrant`) with a code's hash, good once for a minute, and sends the
    browser back to the callback with the code and the state. Cancel sends
    it back with `error=access_denied`.
  - `POST /api/stadeums/token`, a form, public: `authorization_code` (the
    code, `client_id`, `redirect_uri` and the verifier, checked against the
    grant) or `refresh_token` (the renewal credential and `client_id`).
    Each mints a person token through strut (`POST /peers/tokens`, one
    day) for the person who allowed it, while they are an admin, and
    answers `{ access_token, expires_in, refresh_token?, name, strut }`.
    Anything else is `invalid_grant`. A new grant for the asking box's
    link replaces the one before it; a person's own are each their own,
    since the box that allows can't tell the people there apart.
  - The callback trades the code server to server and puts the token in
    strut: the box's in the peer record (`PUT /peers/:id { baseUrl, token,
    label, description }`), a person's under their actor (`PUT
    /peers/:id/people/:actor { token }`, the record made first with no
    token when strut has none). The id is the one the box's other links
    have, else the first part of the address typed, numbered when taken:
    never the other box's name, which repeats. The label is that name, the
    description `The Stadeum at <host>`. It keeps the link (`PeerLink`, the
    renewal credential AES-256-GCM). The upkeep loop renews each token
    every hour once less than half a day is left, and at once a link whose
    id doesn't follow its address: its token goes into the record at the
    new id and out of the old one, which goes with the last link on it.
    `invalid_grant` means the other box removed it, and the link goes here
    and in strut.
  - Remove on the asking box (the box's link by an admin, a person's own by
    them, and a person's own when they are removed here) takes the token
    out of strut at once: the person's, or the record's, keeping the record
    for those with their own; the last link takes the record. It tells the
    other box (`POST /api/stadeums/revoke`, a form), which drops the grant.
    Remove on the box that allowed, or removing the person there, drops the
    grant: the token out there ends within a day. No token is ever in a
    URL, and nothing logs a code or a token.
- **Sphinx** (the Account page; strut `specs/API.md` §13.6, "From a host's
  settings"). A person links Peel (their Sphinx account) to themselves here,
  so Jamie in a Sphinx tribe knows them and Peel opens the box's apps as
  them. The link is strut's (`people.db`): stadeum-ui calls
  strut as the person (the key and `x-strut-actor`). The page lists their
  links (`GET /people/accounts`), each with Remove, a server action
  (`DELETE /people/accounts/:account`, which removes nothing that isn't
  theirs). Link Peel, a server action, gets a challenge naming them (`POST
  /people/accounts/challenge { role }`): strut's QR of its `peel://` link, the link
  itself to open or copy, and its expiry, ten minutes. While it waits the
  page reads `GET /api/me/sphinx` every 3 s, the person's links through the
  same client, until one newer than the challenge shows. A strut from before
  the routes answers 404, and the section isn't shown. `npm run fake-stack`
  takes its own challenge at `POST /strut/people/link` with any key, so the
  link is made without Peel.
  - **Sign-in.** Peel signs in with a challenge of stadeum-ui's own
    (`peel://stadeum/signin`, posted to `/api/signin/peel/verify`). The key
    signs in the person it is kept for in `stadeum.db`: the one they were
    admitted by (`User.peelPubkey`), or one they signed for from their own
    session (`PeelKey`). One linked in strut alone signs in a member, never
    an admin (`403 sign_in_off`), and that session ends if its person
    becomes one. To keep a key, an admin's Link Peel shows this server's
    challenge in place of strut's, and Turn on Peel sign-in asks for it for
    a link made before. It is the sign-in's, with `keepFor`, the person's
    id, and `name`, for Peel's question, among its signed claims, so any
    Peel that signs in can sign it, and it signs nobody in. Someone with no
    email always has one key kept: Remove leaves the last.
  - **One scan for both.** Strut takes a signature of its own, for the
    token Peel opens the apps with. A Peel that posts `follows: true` gets
    strut's link in the answer, `{ ok, next: "peel://strut/link?…" }`, and
    does it next, asking again only when its address is neither the one the
    person said yes to nor under it (peel `docs/box-link.md`). Strut never
    sees this server's challenge. A Peel from before it posts no `follows`,
    and the page shows strut's QR as a second scan. A member's Link Peel is
    strut's challenge alone.
  - **The role.** `role` on the challenge is the person's role here, as
    the frame's ticket sends it (`admin` or `member`). Strut keeps it on
    the link, so an admin's Peel accepts what only an admin does
    (stakwork/strut#1362; a strut from before ignores it). A role change
    on the Members page, or removing the person, unlinks every account
    linked to them (as them, best-effort, like the delegation), which ends
    the token their Peel holds: after a role change they link Peel again
    here. Admins who linked Peel before the role was sent link once more
    to accept as one.
- **The frame.** Per page load the server mints a sign-in ticket for the
  person (`POST /auth/ticket { actor, role }` → `{ ticket, expiresAt }`, good
  once for 60 s; `role` is the person's stadeum role, `admin` or `member`:
  strut gives an admin the operator console and a member their apps alone,
  strut `plans/member-rights.md`) and frames
  `{STRUT_PUBLIC_URL}/?ticket=<ticket>&embed_origin=<stadeum origin>[&wf=&run=]`,
  with `&embed_page=<stadeum's page for the app>` for an app: strut hands it
  to the app, whose links to paste are built on it (strut `specs/API.md`
  §14.3).
  strut's UI trades the ticket for its own session cookie as that person and
  takes it off the URL (strut `specs/API.md` §13.1). The framed page posts
  stadeum `strut:ready` once the app is on screen, `strut:location` as the
  person moves in it (stadeum's `?input=` follows), and `strut:open` when
  the app opens another as the page: stadeum goes to that app's page with
  its `input` (`/` for Jamie), if it is one of the person's. Strut's
  session is shorter than stadeum's (12 hours), so a page left open
  outlives it: the framed page then posts `strut:signed-out`, and stadeum
  opens the frame again with a new ticket, where the person was.
  `strut.${HOST}` opened directly, with no session, comes to `GET
  /strut?next=<path>` (`ui/src/app/(app)/strut/route.ts`): the person signs
  in here if they aren't, and goes back to `next` on strut, and no other
  host, with a ticket in their role.
- **Packages** (admins; `ui/src/app/(app)/packages/`, strut `specs/API.md`
  §16). Installed: each package, its version, apps, workflows, steps and
  Concepts (an item edited here is marked), and the secrets it requires
  that strut has no value for: strut's own `missing`, which counts its
  environment as its gate does, so the `PODS_URL` and `PODS_TOKEN` compose
  hands strut are never asked for (from a strut that doesn't report it,
  `GET /secrets` names, the store's alone), less the package's `optional`
  and its `provides.secrets`, each with a write-only field that `PUT`s it to strut's deployment store.
  An optional secret is read only when set, and nothing asks for it. A
  secret a package provides is managed by its own steps: a person's own,
  which they connect or paste in the package's app, or one its admin app
  makes; no admin pastes one for the box (`stadeum/github`'s
  `GITHUB_TOKEN` is each person's). Strut reports `optional` for a release
  installed since 2026-11-21 (stakwork/strut#805); an older one shows its
  optional secrets as required until another release of it goes in. Only
  a name an installed package requires and does not provide, or one a
  followed package waits for, is set there, never `STRUT_DEFAULT_MODEL` or
  `STRUT_MODELS`. Uninstall asks
  first and says what strut kept. Find: `GET /packages/search` over the
  indexes strut follows, as the admin types (nothing before, but the
  store's link's package), each hit by its name (peers' installs are left
  out: a hit is installed by its name through an index). Clicking one
  asks first, with what the index read off the release: what it brings,
  whether it spends model calls, acts on the world or runs code, and its
  secrets. For a package its publisher keeps in git (the hit's `source`,
  a `git+` ref), the question also offers the admin's own forks of that
  repository: `GET /packages/repos/forks?url=<source>` as the admin, the
  GitHub forks their connected account can push to (none with no account
  connected, and none from a strut that has no such route). **Install
  fork** is `POST /packages/repos { url, path? }`, Publishing's Add: the
  package is installed from the fork, editable here, and a Commit on
  Publishing sends the changes to the repository the package is kept in
  as a pull request. It is how someone who means to change a package
  takes it, since strut refuses to open a repository over a package
  installed by name. Install, on that question, is `POST /packages/install { ref: <name>, index, digest, wait:
  false }`: the release reviewed, through the index that listed it, as
  the admin. Strut answers at once with the install's record (stakwork/
  strut#588; an older strut answers when it is done), and the dialog
  reads `GET /packages/installs/:id` every 600 ms, not while the tab is
  hidden, showing the phase and how far ("Concepts 312 / 752", a bar)
  until it ends. Closing the dialog leaves the install going, shown under
  Installing; so is any install strut was running when the page loaded
  (`GET /packages/installs`: another admin's, a proposal someone
  accepted, the boot list, the distro), until dismissed.
  Strut's refusals are said plainly, strut's own words after
  (`package_update_not_built`: uninstall first; `package_busy`,
  `package_conflict`, `package_distro_owned`, `catalog_*`). Indexes: the
  ones strut follows, a form to follow one by its key and card address
  (filed under its host, as strut's own UI does), and Remove.
- **From a repository** (the Packages page, admins; `plans/software.md`
  §4). A package's repository by its address, `git+https://host/owner/
  repo[@<branch>][#<folder>]` (`git+` may be left off), checked as strut
  checks it before anything is sent (`parseRepositoryRef`: http(s), no
  name or password in it, an owner and a name, a branch and a folder
  that can be one). Then one of two. **Follow**, the default, follows
  the branch: `PUT /packages/subscriptions/:id { ref }` with the admin as
  `x-strut-actor`, never a person in the body. That admin is then the
  subscription's person (strut `specs/API.md` §16, "Whose a subscription
  is"): what it installs is theirs, its schedules run as them, and a
  private repository is read with their own token for its host alone
  (strut's `github.com` → `GITHUB_TOKEN`, "Git credentials by host"; the
  request names no secret, and strut refuses a `tokenSecret`). The id is
  the repository's name and a hash of where the package is (host, path,
  folder), and a subscription already following that package (on any
  branch, made by anyone) is reused, so following it again moves it to
  this branch and makes it this admin's. A package a followed bundle
  lists is refused: strut would leave it to the bundle's part (`held`),
  so a second subscription would do nothing. Strut answers at once and
  reads the branch behind the answer; the row under **Followed** reads
  `GET /packages/subscriptions` and the install strut files under
  `subscription:<id>` (a bundle's part's under `subscription:<id>/<part>`)
  every second until the read is done. **Install once** is one
  install, `POST /packages/install { ref, wait: false }` as the admin,
  followed as any install is (a tag or a commit after @ is fine there; a
  commit is refused for following, as strut refuses it). Opening one to
  change on the box and commit back is Publishing's (below). Followed lists
  every subscription strut has: where it comes from, whose it is, when it
  was last checked, the commit and the packages it is at, the keys a
  package waits for (each settable there; setting one reads it again at
  once), a package another subscription holds (`held`: left to it, and
  that row named) and the last error. A bundle (strut `specs/API.md` §16,
  "Bundles") is one row: its name and version (`applied.bundle`), whose
  it is, and beneath it each of its `parts` as strut reports it, drawn as
  a followed repository is: where it comes from, the commit and packages
  it is at, the keys it waits for, what another subscription holds, its
  last error. The part strut is installing says so. The page knows no
  bundle's contents. A followed repository's install (a part's too)
  shows in its row, not under Installing, and Installed says "Kept up to
  date from" it, and for a part, of which bundle. **Check now** is `POST
  /packages/subscriptions/:id/sync`, which strut answers once the read is
  done (a bundle's, once every part is read): the action starts it and
  the row follows it, so the page never waits on it. **Stop following**
  is `DELETE /packages/subscriptions/:id?uninstall=1`, which uninstalls
  what it brought (a bundle's: every part's; what people edited here is
  kept), and the page says so first: strut installed it through the
  distro's door, which alone updates and removes it, so left behind it
  would be a package nothing updates and no admin can uninstall here.
  When strut can't read a private repository (`package_repo_denied`), the
  row (or the part) shows strut's words, and for the admin whose
  subscription it is, **Connect** for the connect seam's provider whose
  secret serves the repository's host (`tokenSecret`, as strut reports
  it, or the secret its words name; none for a host no secret serves)
  (`connectOffers`, `ui/src/lib/connect.ts`): the Packages page names no
  forge.
- **Publishing** (admins; `ui/src/app/(app)/publishing/`, strut
  `specs/API.md` §16, "Working on a repository", and strut
  `plans/index-listing.md`). What the box publishes, on its own page beside
  Apps and Packages; Packages keeps what the box takes from others. At the
  top, the box's **publisher name**, the first part of every package it
  lists and of everything made here that has a name of its own
  (`peel/contract-review`), in a field an admin saves (`PUT /publisher
  { name }`, `nameBox`). A box has one from its first minutes: its own
  name, the first part of its address (`peel` for peel.stadeum.ai, made to
  fit strut's rule), which upkeep gives a box whose strut has none, a new
  one or one set up before (`ui/src/lib/publisher-name.ts`). It never
  changes a name strut has. Until upkeep has run, or on a box with no name
  to give (`localhost`, an IP address), the field holds the name the first
  listing would save: the first segment most of the box's packages share. The name
  stays as it is while an index lists the box under it or holds its
  request, since the row would be left on the index under the old name:
  Take off, or Withdraw, comes first. A name none of the box's packages
  has lists nothing, and the page says so. Under it, the box's listing:
  one line per index it follows that takes requests
  (`GET /publisher/listings`, each card read now). An index lists
  a box once, under its publisher name, in one row whose `repos` (the
  whole list) and description each request replaces, so the box is listed
  as a whole, never a package alone (`ui/src/lib/publishing.ts`). **List**
  is `POST /publisher/listings { index, base, description, repos }` as the
  admin, with every package the box keeps in git under its name, each by
  the branch the box follows (`git+<url>@<branch>#<folder>`). The admin
  types nothing more: `base` is `STRUT_PUBLIC_URL`; the name is the box's
  publisher name, which the first listing saves as the field shows it when
  no admin has; the description is the row's own, else the org's name. The first ask mints the public key
  and an empty public catalog, which the index fetches at
  `<base>/packages/catalog?public=1` to prove the key. The line then reads
  **Listed** (the name with the box's public key on the index's signed
  card), **Waiting for approval** (Stakwork's index lists its swarms' hosts
  with no person, any other after its operator approves), **Name held by
  another key**, or **Refused** with the operator's reason. **Update**
  shows when the box's packages differ from the row's (or the waiting
  request's) and sends them again. **Take off** and **Withdraw** are
  `DELETE /publisher/listings/:index`; boxes that installed a package keep
  it. Strut's refusals are said plainly: `listing_invalid` on the base
  (the box isn't at a public https address, so an index can't read it),
  `listing_repo_invalid` (the index reads each repository as anyone would,
  so it must be public), `listing_refused`. The key binds the name, so the
  same box changes its own row later with no approval. A line shows once
  the box has a package to list, or is listed; with no index followed, the
  page points to Packages' Indexes.
  Below it, the page's sections: Packages, and last strut's Selling app,
  framed, when strut lists it (what anyone may run here and for how much:
  stadeum draws none of it). Packages: the packages
  opened as git repos (`GET /packages/repos`), changed on the box by
  anyone, from any door (the builder, Jamie, an app's own pages), and
  committed back by an admin. **Add**, above them, takes one by its
  repository: `POST /packages/repos { url, ref?, path? }` as the admin, a
  branch only (a commit is refused before anything is sent; strut refuses
  a tag): strut fetches it with the admin's own token for its host,
  installs it through the repo's door, and answers once installed. Each
  row: the repo and branch, the commit installed, and what was added,
  edited or deleted there since (`added`, `forked`, `deleted`). With
  nothing changed, a commit the branch doesn't hold yet (`onBranch:
  false`, as strut last fetched the branch: a Commit to a new branch, its
  pull request not merged) reads "Not in <branch> yet", on GitHub a link
  to the compare page of the branch it was pushed to (`pushedTo`).
  **Commit…** asks first: the files strut would push (`GET …/diff`, the
  patch behind a toggle), a message, and **Push straight to <branch>**, on
  by default, which sends the branch strut has on file (the browser never
  names one); off, strut pushes a new branch and opens a pull request into
  it on GitHub, whose link the result shows. A branch that moved is
  refused (`push_rejected`: Pull, then commit again), never forced.
  **Pull** (`POST …/pull`) commits what changed here first, then merges
  and installs; a conflict installs nothing and the row names its files
  and strut's copy (`workdir`) to resolve them in, and Commit… waits until
  a Pull finishes the merge. **Close** (`DELETE
  /packages/repos/:publisher/:name`) asks first: the package stays
  installed (uninstalled as any is), and a commit made there and never
  pushed is lost. While one is open, Packages' Installed says "Edited
  here, from" it, the mark a link to Publishing, with no Uninstall: strut
  refuses any other door's write to it (`package_repo_owned`). When strut
  can't read the repository or push to it with the admin's account
  (`package_repo_denied`, or strut's `package_repo_unreachable` with git
  asking for credentials; `no_push_permission`), **Connect** offers the
  seam's provider whose token serves the repository's host (its `hosts`,
  `ui/src/lib/connect.ts`), and brings the admin back to Publishing.
- **The Software card** (the Packages page, admins; `plans/software.md`
  §4). One sentence, and **Add Software**: From a repository's follow of
  one constant ref, `SOFTWARE_REF` in `ui/src/lib/packages.ts`
  (`git+https://github.com/stakwork/strut-software@stable`, the
  `stadeum/software` bundle). That is one `PUT
  /packages/subscriptions/<its id> { ref }` as the admin, who is then the
  person of everything the bundle brings. Once the box follows that
  repository (on any branch, by anyone), the card says it is on and
  whose, and links to the bundle's row under Followed; **Remove
  Software** opens that row's Stop following, with its warning. What the
  bundle holds is its own `strut.yaml`'s: stadeum names none of it.
- **The store's Install link.** The store (`https://index.stakwork.ai/?store=1`)
  opens `<the address a visitor saved>/?install=<publisher/name>&index=<z-base-32 key>&index_url=<its card>`,
  keeping the saved path: an admin who saves `https://<HOST>/packages`
  lands on this page (Next drops the trailing slash and keeps the query;
  signed out, they come back to it after sign-in), and one who saves the
  box's address alone asks for the home page, which the middleware sends
  on to this page when the link names a package (`ui/src/middleware.ts`,
  `installLinkHref`). The page reads it as
  strut's shell does (`parseInstallLink`: a package name; the index only
  with a 52-character z-base-32 key and an http(s) address). When strut
  follows no index with that key, the page shows the key and offers
  Follow this index (`PUT /packages/indexes/<its host> { key, urls:
  [index_url], label }`); then, or at once when it does, it opens the
  package's confirmation. Nothing installs on load: Install is always the
  admin's click. A link never replaces another key filed under the same
  host: the admin removes that index first.
- **Calls.** The one live thing stadeum draws: a strut app's frame cannot
  carry media. The `(app)` layout holds the call (`ui/src/components/call.tsx`),
  so it goes on while the person moves between pages, the framed apps among
  them; the rail shows it and hangs it up. Talk makes the call's key in the
  browser and posts it to `POST /api/calls`, which checks the person's
  session and that the request came from stadeum's own origin (strut's
  subdomain is the same site, so the cookie alone would not do), and hands
  it to strut. The answer passes through, `no-store`; 400, 402 and 503 are
  strut's, said plainly on the page. The browser refuses an answer without
  `encrypted: true`, a LiveKit server that is not `wss://` (or `ws://` on
  this machine) and a token for another room (`ui/src/lib/calls.ts`), then
  joins with livekit-client's E2EE worker (`ui/src/lib/call-room.ts`, loaded
  only on a call). Nothing logs, keeps or puts in a URL the key, the room
  or the tokens. The page knows a call, never a conversation, a run or a
  job.
- **What a call shows** (`ui/src/lib/call-transcript.ts`). Both sides' words
  as LiveKit Agents publish them on `lk.transcription`, folded one line per
  speaker and `lk.segment_id` (the agent's reply word by word in time with
  its audio; the person's words replaced as the recogniser revises them);
  whose they are is `lk.transcribed_track_id`, the agent's own track or the
  person's. With `artifacts: true` on the call, sphinx-voice sends the
  artifacts strut's turn ended with on `sphinx.artifacts`, strut's
  `ArtifactRef`s untouched, and its agent may say "on your screen". Each
  becomes a card under the reply it came with. A text stream is read only
  from the agent's identity and only when it came encrypted (GCM). A card
  opens through strut: a file in strut's artifact viewer alone
  (`?artifact=<served path>&solo=1`, a peer's through `/peers/<id>`), an
  app by its key (`?app=<name>[@vN]&solo=1`), each framed beside the call
  with a one-use ticket minted by a server action (which checks the path or
  key again); an `https` link in a new tab; anything else is shown, not
  linked. The words and the cards are in memory only: they stay after the
  call to read and open, until the next one.
- **The page** has no header: the waveform in its orb (bars that breathe,
  follow the assistant's voice or the person's microphone, roll while it
  thinks, lie flat when muted; still under reduced motion), and Talk. As
  the call starts the orb rises, the transcript flows in under it, and Mute
  (`M`) and End settle at the bottom; a card's viewer sits beside the
  transcript, or over it on a phone (`Esc` closes it).

### ops
- `ghcr.io/stakwork/stadeum-ops:${STADEUM_IMAGE_TAG:-stable}`, built from
  `ops/` with the repository's root as its context: Node running the loop,
  the docker CLI with its compose plugin, and restic, each from a pinned
  image. No runtime npm dependencies. It also carries its commit's release
  at `/usr/local/share/stadeum`: `stack/` (without `local.yml` and
  `dev.yml`), `.env.example` and `scripts/init-env.sh`
  (`ops/Dockerfile.dockerignore`).
- **No port.** It starts every connection itself: stadeum-ui
  (`STADEUM_UI_URL`) for its settings and to post back, with
  `STADEUM_OPS_TOKEN` as Bearer ("The box's keys"). It asks strut's `/health`
  inside strut's container ("Networks"). Healthcheck: a heartbeat file its loop writes every 15 s.
- **The Docker socket**, mounted here and nowhere else. ops drives the
  containers with `docker compose`, run against the files and env file the
  stack was started with: compose's own labels on ops's container
  (`com.docker.compose.project`, `…config_files`, `…environment_file`,
  `…working_dir`) say which, then the added images' `stack/images.yml` and
  the box's `stack/local.yml`, each when it is there. The box's directory (`/opt/stadeum`; on a laptop, the
  checkout) is mounted at `/stadeum`, and ops links its host path to it, so
  compose resolves `./caddy/Caddyfile` to the host path the daemon needs. Why compose and not the Docker API: compose
  already knows how to recreate a container with its networks, volumes,
  labels and healthcheck, so an update is the `compose pull` + `compose up`
  a person would type, and ops reimplements none of it.
- **Every volume but `strut-models`** is mounted at `/volumes/<name>`, for
  the snapshot and the restore (strut fetches its models again; a restore
  leaves a volume the snapshot lacks as it is), and the box's `backups/` at
  `/backups` (a local destination).
- **Three labels** in `stack/stadeum.yml` say what ops does to a service:
  `stadeum.ops.update: <group>` (strut, strut-browser, bifrost, voice and treasury in `strut`;
  stadeum-ui + ops in `stadeum`, ops's own group: the release),
  `stadeum.ops.backup: stop` (neo4j, redis, bifrost, strut, treasury, stadeum-ui) and
  `stadeum.ops.upgrade: confirm` (neo4j). A service with `restart: "no"`
  (bootstrap) is a one-shot: an update never starts it.

**Its settings** live in stadeum-ui's database (`OpsSettings`), set on the
admin pages Updates and Backups: the daily window (start, end, IANA time
zone; default 03:00–05:00 UTC), whether updates and backups run on their
own, and the backup destination. The destination's credentials and
restic's password are encrypted under `STADEUM_ENCRYPTION_KEY`, as the org
key is.

**The contract** (`ops/src/contract.ts`, copied in
`ui/src/lib/ops/contract.ts`), every call by ops, with `STADEUM_OPS_TOKEN`:

| Method | Path | |
| --- | --- | --- |
| GET | `/api/ops/settings` | The window, updates on or off, the destination (decrypted), the admin's open requests (check, update, back up now, and `confirm` with the image references an admin agreed to), the window last run, and the images that failed their health check |
| PUT | `/api/ops/status` | What ops is doing, every service's running image (with the digests it was pulled as) and, for one on a channel, what its registry said the tag names (`latest`: when, the digest, whether it runs, a newer one's commit and build time, or why the check failed), the release that runs and what the channel's would change (files, pins, what holds it), the newest snapshots, and the requests it answered |
| POST | `/api/ops/history` | What it did: an update (with each image's from and to), a rollback, a backup (its snapshot), a restore |
| POST | `/api/ops/update` | An Update now from the command line (`ops update`): the open one, or a new one; its id |
| GET | `/api/ops/update?id=` | Where that Update now stands, as the Updates page follows it: waiting, the phase ops reports, or what came of it (updated, nothing to update, nothing updated, rolled back, held back, failed) with the history's words |

Caddy answers `/api/ops/*` with 404: the routes are for the box's network
only.

**The loop** ticks every 30 s. It reads its settings, does what an admin
asked for, and once in each day's window runs the daily pass: the backup,
then the updates, held back if tonight's backup failed: strut's group, then
stadeum's release. stadeum-ui keeps the window last run, so a restarted ops
does not run it twice. While a release is being applied (the one-off below
runs), the loop keeps still.

**Stopped** (`docker stop`, as the install does, below), ops finishes the
update (with its rollback) or the backup under way and starts nothing more:
not the updates after a backup, not a release's hand-over, nor an open
request. Each update it leaves is said in the history as skipped; a release
waits for the next update, and an Upgrade Neo4j stopped after its backup
for the admin to confirm it again. Idle, it goes at once. The service's
`stop_grace_period` (10 minutes) bounds the wait, and Docker kills it after.
It runs under `init: true`, so node is not PID 1: a stop that comes before
its handler is set ends it, rather than going unheard until the kill.

**What the channels name** (`ops/src/registry.ts`, `lookUp` in
`ops/src/update.ts`): every 10 minutes, on Check now, and after an update,
ops asks each channel's registry what its tag names, pulling nothing. It
follows the registry's own token challenge anonymously, and `HEAD`s
`/v2/<repository>/manifests/<tag>` accepting a multi-arch index, which
answers with the index's digest: the one `docker pull` records in the
image's RepoDigests (and, on Docker's containerd store, its ID). An image is
current when what runs was pulled as that digest. A newer one's commit and
build time come from its manifest for this box's platform, two small GETs,
once per image. Only the four images on a channel are asked about (strut,
strut-browser, stadeum-ui, stadeum-ops, all on ghcr.io): about 1,150 small
requests a day. The pinned images (Neo4j, Caddy, Redis, the gateway) move
with a release and the page claims nothing of them; a `HEAD` would not count
against Docker Hub's anonymous pull limit anyway (a manifest `GET` does).
When stadeum-ops's tag names another release, ops pulls that release's two
small images once (about 260 MB) to say what it would change, a held Neo4j
among it; strut's images move only in the window or on Update now.

The Updates page says an image is current only from that answer, and when
it was given (`ui/src/lib/ops/channel.ts`): "Current · checked 4 minutes
ago"; "c15177a is out, built 2 hours ago"; "Not checked yet"; "Current when
checked 3 hours ago" once the answer is more than 30 minutes old; or "Could
not check" with why, and what the last answer was.

**Check now and Update now** each file a request, one open of a kind: a
second click shows the open one, never another. The page follows it from
what stadeum-ui already has (`ui/src/lib/ops/progress.ts`), re-reading
`GET /api/updates` every 3 s while it is open: waiting until ops takes it
up (or why not: ops busy, or not answering); then each phase ops reports,
with the time it began; then what ops recorded since it was asked (updated,
from and to which commit or release; rolled back or failed, and why), or
nothing to update with what the check found. A check ends with what the
registries said, and when. ops marks an update done before it hands a
release over, and says so (updating) until the ops it brings has recorded
the release's outcome and gone idle, so the page follows the release too,
across stadeum-ui's own restart.

**`ops update`**, from the command line (`docker exec` in ops's container),
is the same Update now: it files
the request through `/api/ops/update` and follows it as the page does,
never updating beside the loop, where two composes would work one stack.
It prints the request's id (`update asked: <id>`), each phase, then what
came of it (`update ended: <outcome>`, and the history's words), and exits
0 when updated or nothing was to update, 1 when it failed, rolled back or
updated nothing, 3 when held back for the admin. A release replaces ops's
container, and a command run in it with it: `ops update <id>`, in the new
one, follows that request on and asks nothing. `ops update-now` is the
same under a name an ops from before this refuses (unknown command, exit
2) rather than updating beside its loop: stadeum-fleet's Update all runs
that one.

**An update** of a group that follows a channel (strut's):

1. `compose pull` the group, and compare the image ID each tag now names
   with the one its container runs. A pull that fails is tried twice more,
   15 s and 30 s later: a registry slow to answer once (ghcr's "timeout
   awaiting response headers") would otherwise cost the night's update.
   A release's images are pulled the same way.
2. If any differ: `compose up -d --no-deps --wait`: recreate what changed
   and wait for the containers' healthchecks; then strut's `GET /health`
   with the key, asked in its container. Strut is not drained first: waiting for its runs to end
   could take as long as the longest agent at work. The restart cuts the
   runs it has going, and strut resumes them when it starts, an agent's
   turn from its last finished step (strut `docs/agent-step.md`, "A turn a
   restart cut off"). Caddy holds requests while it is down.
3. Unhealthy: tag the images it replaced back onto the reference and
   `compose up` again. The bad image is held back (not tried again) until
   the channel moves on or an admin presses Update now.
4. Record what changed.

**A release** is stadeum's channel: stadeum-ops's image, stadeum-ui's, and
the stack files ops's image carries (`ops/src/release.ts`). The files pin
every image that follows no channel, so a release moves Caddy and Redis
too.

1. When the registry names another stadeum-ops (above), or an update
   runs, ops pulls stadeum-ui and ops. If either moved, ops reads the new
   release's files out of the new ops image (`docker create` + `docker
   cp`), stages them, and has compose read them with the box's `.env` and
   `local.yml`, which proves they parse. It reports what they change: the
   files, and each service whose pin moves. It puts the release's tags back
   on what runs, so a person's `compose up` cannot bring half a release in.
2. A release that changes the image of a service labelled
   `stadeum.ops.upgrade: confirm` (Neo4j) is **held**: nothing of it moves,
   files or images. The Updates page says a release is waiting and what it
   upgrades, from what to what, which cannot be undone, with an **Upgrade
   Neo4j** button. The button files a `confirm` request naming the
   references the admin saw. ops then takes a fresh backup (the nightly
   one's restic snapshot), and only if it succeeded hands the release over
   with those references; a release that has moved on since is held again.
3. Otherwise ops hands the release to the ops it brings: it tags the
   release's images and starts a one-off ops on the new image (`compose
   run -d --rm ops hand-over <previous ops image> [--confirm <refs>]`). The
   new ops applies its own files, because they are its: the code that
   knows a release is the release's own, and it may change how a release
   goes in without waiting a release. And `compose up` must run outside the
   ops service's container, since it may recreate ops itself. The old ops
   waits; if the new code dies, it is still there.
4. The one-off plans again (and holds again, unless told the admin
   confirmed), pulls what the files pin and the box lacks, and works out
   what compose will recreate: a service whose config hash (`compose config
   --hash`, the `com.docker.compose.config-hash` it was made with) or image
   differs, a new one, or one that bind-mounts a file that changes (a new
   Caddyfile needs a new Caddy). It writes the files that change (each
   renamed over the old) and
   removes those the release dropped, then `compose up -d --no-deps
   --force-recreate --remove-orphans --wait` those services, ops among
   them, and checks strut's health with the key if strut moved.
5. Unhealthy: the previous ops image's stack files go back (or, from an ops
   older than releases, the box's own copies), every image's tag goes back
   on what ran, and `compose up` again. The release's images are held back
   (not tried again) until the channel moves on or an admin presses Update
   now.

The release never writes `.env`, `stack/local.yml` or `stack/images.yml`, and an ops built here
(`stack/dev.yml`) has no releases: the files are the checkout's.
`scripts/release-e2e.sh` proves it on a box of its own, with a registry
standing in for ghcr.io: a release that changes a Caddy route, a setting
and a pin goes in; a broken one comes back off; one that moves Neo4j waits
for Upgrade Neo4j, which backs up first.

**Old images.** strut and strut-browser are 3.5 GB or more each, and every
update leaves the image it replaced behind, so ops removes what it no
longer needs: at the end of each update pass, and of each release's apply,
whether it went in or rolled back (`ops/src/images.ts`). With Docker's
containerd image store an image whose tag moved keeps no name at all, and
labels do not tell strut's images from strut-browser's, so ops keeps a name
on each image it wants:

- the service's reference names what runs;
- `<repository>:ops-previous` names what ran before it, kept for a rollback
  by hand (`docker tag …:ops-previous …:stable`, then `compose up`);
- `<repository>:ops-channel` names what the channel had at the last check:
  a release not applied yet, or one held back. A held-back image stays while
  the channel names it, so the nightly check finds it without downloading
  it again, and goes once the channel moves on.

An image goes only if ops moved one of those names off it, no container on
the machine uses it (any project, running or stopped), and it has no name
ops does not own. A release that moves a pin moves the old pin's name to
`ops-previous` too, unless another project on the machine runs that image.
Images ops never named are never touched. The update's history line says
what went and the space it freed (each removed image's own layers, from
`docker system df -v`).

**Added images** (`ops/src/added.ts`, `ui/src/lib/ops/added.ts`). An admin
adds an image of their own on the Updates page, such as a browser strut
drives over MCP: a name, a pinned image (a version tag other than `latest`,
or a digest), its settings, the CPUs and memory it may use, a folder to
keep, and whether it runs Chromium.
stadeum-ui keeps them (`AddedImage`, the settings encrypted under
`STADEUM_ENCRYPTION_KEY`) and hands them to ops in its settings
(`OpsSettings.images`). On every tick ops writes them into
`stack/images.yml`, its own compose file, which a release never brings or
writes, and brings the containers to it: pulls an image that is not here,
`compose up` for what changed (waiting until it runs), and removes the
containers of one taken away. The history says each change, or why it did
not work; a change that failed is not tried again until the admin changes
the images. A stadeum-ui that says nothing of them (`images` absent) leaves
the box's as they are.

What an added image gets, and nothing more:

- **strut's `browser` network alone.** strut reaches it by its name
  (`http://<name>:<port>`); nothing else in the stack does, and it reaches
  only strut and strut-browser. No published port.
- **Its settings as its environment**, each a literal value: a `$` is a
  `$`, never compose's interpolation, so `.env` is out of its reach. A
  setting marked "Strut too" is written to strut's settings as well
  (`PUT /secrets/:name`), so the two share a token nobody copies: a browser's
  `BROWSER_MCP_TOKEN`, which strut sends it. A value left
  blank is made: 32 random bytes.
- **The CPUs and memory the admin gave it** (`cpus`, `mem_limit`), and
  half the box's of each when they gave none, never more than the box has:
  an image that spins (one took 3.8 of a box's 4 cores, by hand, before
  this) slows strut down, never stops it. ops reads the box's CPUs and
  memory where it runs, which are the daemon's.
- **A folder kept** in a volume of its own, `added-<name>`, apart from every
  volume of the stack's. It stays when the image is removed, for one added
  again by that name. It is not in the backup: ops mounts the volumes it
  snapshots in its own service, fixed in the release.
- **Runs Chromium:** `stack/seccomp/chromium.json`, Docker's default
  profile plus the namespace calls Chromium's sandbox makes, so the browser
  keeps its sandbox (from conceptivehq/unblockable-browser, Apache-2.0), and
  1 GB of shared memory. compose reads the profile and hands its contents to
  the daemon.
- `no-new-privileges` always; no host path, no Docker socket, no capability
  beyond Docker's defaults. A name one of the stack's services has is
  refused, by the page and again by ops, since a compose file of the same
  name would change that service.

An added image is pinned, so nothing moves it but the admin: a new version
is a new reference typed on the page.

**A package's image** (strut `plans/package-images.md` §3,
stakwork/strut#1153). A package names the containers it needs in its
`strut.yaml`'s `requires.images`, with the fields above (the image pinned by
its digest, settings by name), and `GET /packages` lists them with
`missing.images`, the names that don't answer on strut's network. strut
never starts one, and neither does stadeum-ui: the Packages page shows
"Needs an image" on an installed package with a declared image no added
image has the name of (`imagesNeeded`, `ui/src/lib/packages.ts`), and the
install's done view says so too. The admin's Add saves an added image from
the declaration (`savePackageImage`): its CPUs and memory as the admin
leaves or changes them, each setting made unless they type a value, and
`mcp.token` marked "Strut too", so strut and the image share it. strut
registers the image's MCP server itself once it answers; stadeum-ui never
calls `/mcp-servers`. ops runs it as any added image.

- **Whose it is.** `AddedImage.package` names the package that asked; the
  Updates page's row says it, and a change there keeps it. Uninstalling the
  package, or Stop following what installed it, removes the image
  (`releaseImages`; its kept folder stays), unless another installed package
  declares the name, whose it is then. An image whose package left the box
  another way (strut's own uninstall) is the next declaring package's.
- **A new version.** A package update that declares another image for the
  name shows "Update image"; the old one runs until the admin accepts. The
  settings and limits stay as they are; a newly declared setting is made.
- **One name, one container.** A name another package's image holds, one
  added by hand on Updates, or a service of the stack's is said to be taken,
  with no Add.

**The box needs no git checkout.** `scripts/install.sh` writes the stack
files from stadeum-ops's image: on a fresh box the stable channel's, after
that the release the box's ops runs, so running it again writes back what
ops last put in place instead of fighting it. A checkout would be a second
source of the same files, one that `git pull` and ops would both write.

**The install takes turns with ops** (`quiet_ops`, `scripts/install.sh`).
Both drive compose on the same stack, and two at once break it: an Update
now once handed a release to its one-off while a host ran the install
again, both recreated stadeum-ui, the install's `up` stopped on Docker's
"removal of container … is already in progress", and the box was left with
its services created but not started. So before the install writes the
stack files, it:

1. waits for any one-off ops container (`compose run`: a release's
   hand-over, or a command someone ran) to end;
2. stops the ops service, which finishes what it is doing first (above);
3. looks again, since a hand-over brings up a new ops;
4. removes what a compose up cut short left: the container it was
   recreating, under a temporary name (`<12 hex>_stadeum-strut-1`), made and
   never started. The next up takes it for the service and fails on it
   ("has no healthcheck configured"), so a run after an interrupted one
   would not recover by itself.

It writes the files, `.env` and, on a restore, the volumes, then brings the
rest of the stack up and ops last, so ops's first pass starts no update or
backup while the install's `up` still waits for health. A treasury that
is the only service not healthy, as while it can't reach its LSP, is a
warning: the rest is waited for again without it and the run goes on, so a
host's re-run (new answers, a move) still lands on a box whose wallet is
down. Anything else not healthy stops the run. A run that ends
before that (DNS not pointing here yet, a restore refused, a prepare) starts
the ops it stopped again. An ops from before this has no handler for the
stop: Docker kills it after 10 s, as compose itself would.

**Answers replaced** (`STADEUM_REPLACE`). Run again, `scripts/install.sh`
keeps every value `.env` has: a given answer fills only what is missing. A
host that gives every box the same answers (its sign-in clients, the
bounce, the LiveKit pair) rotates one by running it again with the new
answer and its name in `STADEUM_REPLACE`, space-separated: its `.env` name
(`AUTH_GOOGLE_SECRET`) or its `STADEUM_` name (`STADEUM_AUTH_GOOGLE_SECRET`),
alike.

```bash
curl -fsSL https://raw.githubusercontent.com/stakwork/stadeum/main/scripts/install.sh | sudo STADEUM_REPLACE='AUTH_GOOGLE_SECRET LIVEKIT_API_SECRET' STADEUM_AUTH_GOOGLE_SECRET=… STADEUM_LIVEKIT_API_SECRET=… bash
```

- Each named value is written in its line's place, through the same check
  as at install. Every other value stays as it was.
- Each name needs its answer: a replaced value is never blank, and never
  asked for. A name the run takes no answer for (not an answer at all, or
  a client secret on a box without that client's ID) stops it before the
  stack starts.
- The run ends in `compose up -d --wait` (the rest of the stack, then ops),
  as every run does, so the containers whose settings changed are
  recreated with them.

`scripts/install-test.sh` runs the install's settings step on a box's
`.env`: a re-run keeps every value, and `STADEUM_REPLACE` changes the ones
it names and nothing else.

**A backup**, in the window, or when an admin presses Back up now:

1. Open the restic repository, making it on first use.
2. Warm-up (strut is not drained for a backup): `restic backup --tag stadeum-warmup /volumes /env` with the
   stack running. It may tear files, so it is never a restore point (the
   tag keeps it out of listings, verification and restores). Nothing is
   drained or stopped. A failure only costs speed.
3. Stopped pass: `compose stop` the services labelled
   `stadeum.ops.backup: stop` (Neo4j community has no online dump; SQLite
   and redis tear mid-write), copy the env file to `/env/.env`,
   `restic backup /volumes /env`, and start them again whatever happened.
   restic uses the warm-up as its parent and skips files unchanged since,
   so only the delta is read: seconds of downtime. Strut's runs in flight
   are resumed by strut when it starts. While services are stopped, Caddy's `hold_while_down`
   (`stack/caddy/Caddyfile`) keeps each request for up to two minutes
   (`lb_try_duration`, retried every 500 ms) and forwards it when the
   service answers; only dial failures are retried, so nothing is sent
   twice. Past two minutes the caller gets Caddy's 502. Requests already
   being served when a service stops (an open stream) are cut, and
   callers retry those.
4. `restic forget` every snapshot tagged `stadeum-warmup` (by the tag, so
   one a failed night left behind goes too), then `restic forget --prune`
   the `stadeum` ones: 7 daily, 4 weekly, 12 monthly. One prune for both.

Destinations are restic's: S3 and S3-compatible (R2, MinIO), Azure Blob,
GCS, B2, and a folder under `/backups` for testing. stadeum-ui turns the
admin's fields into restic's repository string and its own variables
(`ui/src/lib/ops/destination.ts`). restic's password is made with the first
destination and never changes; the Backups page shows it, with a restore
kit, until the admin says they keep it off the box, and never again.

**Backups given at install** (`STADEUM_BACKUP_DESTINATION`,
`STADEUM_BACKUP_PASSWORD`; `ui/src/lib/ops/given.ts`). A host that keeps a
box's backups for it gives the destination at install, so backups run from
the first night and nobody fills in the Backups page. The destination is
the page's own fields with the kind, as JSON:

```
STADEUM_BACKUP_DESTINATION='{"kind":"s3","bucket":"…","path":"boxes/acme","region":"us-east-1","accessKeyId":"…","secretAccessKey":"…"}'
```

- **S3 with no key pair.** Leave `accessKeyId` and `secretAccessKey` out
  (both, or it is refused) and restic is given no key: it reads AWS's own
  places instead, `~/.aws/credentials` in the `ops` container and then the
  machine's role. So a host can keep short-lived credentials fresh in a
  directory it mounts there (in `stack/local.yml`, the box's own override)
  and no long-lived key is on the box. A `credential_process` in that file
  is run again as the credentials near their end, so a backup longer than
  they last goes on. The Backups page takes the same: the two key fields
  blank use the server's own AWS credentials. The restore kit then names
  the credentials another server needs, a session token among them.
- **Written by upkeep.** stadeum-ui writes it into the backup settings, its
  secrets encrypted as an admin's are, with backups on, a minute after it
  starts and every six hours. An edit to them is put right. ops reads them
  as it reads any destination.
- **The password.** A given password (at least 16 characters) is the
  backups' password from the start, so the host can keep a copy. It is
  used only when the box has none yet: a repository keeps the password it
  was made with, so a different one given later is logged and left.
  Blank, the box makes its own. Either way the Backups page still shows it
  to the admin, with the restore kit, until they keep it off the box.
- **Shown, not changed.** The Backups page says the destination is given
  and drops its form. Changing the destination, or turning nightly backups
  off, is refused.
- **Left out whole.** A setting that can't be used (not JSON, an unknown
  kind, a missing field, a short password) is left out with a line in the
  log, and the box has no given destination.
- **Where it lives.** In `.env` (so in each backup, which it can't help
  read: the password opens the backup, not the other way round) and, once
  written, encrypted in `stadeum.db`. stadeum-ui alone gets it.

**Run logs in strut's archive** (strut, above, "Run logs"). A log strut's
retention moved to its archive bucket is no longer on `strut-workspace`, so
no backup holds it: the bucket does, and the run's summary, which is in the
backup, says where. `.env` is in the backup with the archive's key, so a
restored box reads those logs back as the old one did.

**A restore** is the install on a new box, with the restore kit (saved as
`/root/restore.env`): it puts the release's files in place, restores the
snapshot, then starts the stack.

```bash
curl -fsSL https://raw.githubusercontent.com/stakwork/stadeum/main/scripts/install.sh | sudo STADEUM_RESTORE=/root/restore.env bash
```

From a checkout, it is these. `ops restore <id>` (for the install,
`STADEUM_SNAPSHOT=<id>`) restores another snapshot than the latest.

```bash
scripts/init-env.sh
docker compose --env-file .env -f stack/stadeum.yml run --rm --env-from-file restore.env ops restore [snapshot]
docker compose --env-file .env -f stack/stadeum.yml up -d --wait
```

It stops the stack, empties each volume the snapshot has, restores them,
and puts the snapshot's `.env` back (keeping the one it replaced as
`.env.before-restore`). That `.env` names the old box's `HOST`: for another
name, pass `STADEUM_HOST` to the install, or change it before `up`. `scripts/backup-restore-e2e.sh` proves it: data in
strut, stadeum-ui and Neo4j, a backup, every volume wiped and `.env`
regenerated, a restore, and the same data back.

**Checking the backups** (`ops verify`). A backup nobody has read back is
a hope. `ops verify` runs restic's own check of the repository, reading a
tenth of the data (a different tenth each week, so all of it every ten
weeks), and reads the newest snapshot's `.env` back, saying its size and
never what is in it. It only reads, and takes no lock: a plain check takes
an exclusive one, and a backup that started beside it would fail. It
refuses inside the upkeep window, where backups and their pruning run, and
exits 3 then; otherwise 0 when the backups read back, 1 when they don't.
`--json` prints one line, for a script.

```bash
docker compose --env-file .env -f stack/stadeum.yml run --rm --no-deps ops verify
```

## Logging

- **Local, rotated.** Every service logs with Docker's `json-file` driver
  (`x-common` in `stack/stadeum.yml`, and `bootstrap`), each file up to
  `LOG_MAX_SIZE` (default `10m`), `LOG_MAX_FILE` of them (default `5`). The
  driver also writes each line's compose service and project, for the
  shipper below. `docker compose logs` works as before, on or off.
- **CloudWatch, opt-in.** `fluent-bit` (`fluent/fluent-bit:3.2.10`, pinned;
  it carries the `cloudwatch_logs` output) is a sidecar under the compose
  profile `cloudwatch`. It tails `/var/lib/docker/containers/*/*-json.log`,
  mounted read-only, and sends each line to CloudWatch Logs as a JSON record
  (see below), one stream per
  compose service (`CLOUDWATCH_STREAM_PREFIX` + the service; the prefix is never
  blank: blank defaults to `<HOST>-`). Its config is
  `stack/fluent-bit/`. No published port, no Docker socket, no volume of its
  own (so it is not in the backup, and holds nothing to restore). It starts
  at the end of each file: a restart ships only the lines after it.
- **Record shape.** Each CloudWatch event is the whole JSON record, not the
  raw line (the output has no `log_key`). A `record_modifier` filter adds
  `source` (`stadeum`), `log_group` (`CLOUDWATCH_LOG_GROUP`) and `host`
  (`LOG_HOST`, set in `stack/stadeum.yml` from `HOST`, else `unknown`) to the
  `service` and `project` the compose labels give. Example:

  ```json
  {"log":"GET /health 200\n","stream":"stdout","time":"2025-01-01T12:00:00.123456789Z","service":"org","project":"stadeum","source":"stadeum","log_group":"stadeum","host":"box1"}
  ```

  `log` is the original line, unchanged (ANSI colour codes kept). No field
  is dropped. Consequences: CloudWatch console lines are now JSON (the
  original line is in `log`); in Athena use
  `json_extract_scalar(line, '$.service')`, `'$.log_group'`, `'$.source'`
  (and `'$.log'` for the line); text searches that matched quotes must
  account for JSON escaping (`\"`). Firehose message extraction passes the
  JSON through unchanged. Stream names, group and retention are as before.
  A restart of the sidecar (`docker compose --profile cloudwatch up -d
  fluent-bit`) applies a changed config.
- **Access log.** Caddy writes a JSON access line to stdout for all three
  sites (the `(access_log)` snippet in `stack/caddy/Caddyfile`), so the
  shipper carries it like any other line, wrapped as
  `{"log":"<caddy json line>",...}`. Each line has `request.remote_ip`,
  `request.client_ip`, `request.host`, `request.method`, `request.uri` (the
  path alone), `status`, `duration`, `size` and `ua` (the User-Agent). The
  Cloud Advisor scan needs the client IP. Removed on purpose: the query
  string (tokens travel there), all request headers (Authorization, Cookie,
  `x-macaroon`), the TLS block and all response headers. Behind a load
  balancer or proxy, set `trusted_proxies` in the Caddyfile's `servers`
  block, or `client_ip` is the proxy's address.
- **Why a sidecar, not the `awslogs` driver.** A logging driver is chosen
  per container in the compose file, so `.env` could turn it on only by
  changing every service's logging, and `docker compose logs` does not read
  from it. With `json-file` as the default and a sidecar in a profile, off
  means no change at all, local logs stay, and no cloud is assumed of any
  other service.
- **Turn it on.** In `.env`: `COMPOSE_PROFILES=cloudwatch`, `CLOUDWATCH_REGION`
  (e.g. `us-east-1`), and optionally `CLOUDWATCH_LOG_GROUP` (default
  `stadeum`, created when missing), `CLOUDWATCH_STREAM_PREFIX` and
  `CLOUDWATCH_RETENTION_DAYS` (default `7`). Then
  `docker compose --env-file .env -f stack/stadeum.yml up -d`. ops reads the
  same `.env`, so it keeps the sidecar updated with the release's pin.
  Blank means off.
- **Retention.** `CLOUDWATCH_RETENTION_DAYS` (default `7`) goes to the
  output's `log_retention_days`. Fluent Bit 3.2 documents these values: 1, 3,
  5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1827, 3653 (it does
  not check them: CloudWatch rejects others). It applies only to a group the
  sidecar creates (`auto_create_group`). A group that already exists (e.g.
  `stadeum`, made earlier on a box) keeps its retention, usually never expire;
  change it once with `aws logs put-retention-policy --log-group-name <group>
  --retention-in-days 7`.
- **Credentials.** Blank `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`
  use the EC2 instance role through the metadata service (recommended; set
  IMDSv2's hop limit to 2 so a container can reach it). Off AWS, give an IAM
  user's keys.
- **IAM permissions**: `logs:CreateLogGroup`, `logs:CreateLogStream`,
  `logs:PutLogEvents`, `logs:DescribeLogStreams`, `logs:PutRetentionPolicy`, on the log group's ARN
  (`arn:aws:logs:REGION:ACCOUNT:log-group:stadeum:*`; CreateLogGroup on the
  group itself). Docker 20.10+ is not required.

## The box's keys

One key per door, so holding one opens nothing else. `scripts/init-env.sh`
generates each; none reaches a browser.

| Key | Opens | Held by |
| --- | --- | --- |
| `STRUT_API_KEY` | strut's every route; it also signs strut's session cookies, tickets, invites and file links (rotating it ends every session) | strut, voice, stadeum-ui; ops asks strut's `/health` inside strut's container and holds none |
| `BIFROST_PROVISIONING_TOKEN` | bifrost's `/_plugin/*`, which hands out bifrost's admin login | bifrost, bootstrap, stadeum-ui |
| `STADEUM_OPS_TOKEN` | stadeum-ui's `/api/ops/*`, which hands ops the backup credentials | ops, stadeum-ui |
| `STRUT_MOTHERSHIP_GRANTS_TOKEN` | stadeum-ui's `/api/mothership/keys`, a grant's model key | strut, stadeum-ui |
| `STRUT_MOTHERSHIP_PROVIDERS_TOKEN` | stadeum-ui's `/api/mothership/providers`, a model provider an admin approved in strut | strut, stadeum-ui |

strut holds neither bifrost's key nor ops's: a step that read strut's env
(strut hides its own keys from steps, but a step is code in strut's
process) could open strut, and ask for grants on a person's budget,
never bifrost's admin or the backups. `scripts/install-test.sh` checks the
stack file hands each key to its holders alone.

Until 2026-12, one `SHARED_API_TOKEN` was all four (in sphinx-swarm it was
boltwall's `stakwork_secret`). A box from then keeps it: the stack falls
back to it for any key `.env` lacks, and `init-env.sh`, which a fleet
Update runs (install.sh), gives the box the keys, `STRUT_API_KEY` with
`SHARED_API_TOKEN`'s value, so the sessions and invites strut signed stay
good, and the other three new. To rotate strut's key as well (it may have
leaked), delete the `SHARED_API_TOKEN` line, set `STRUT_API_KEY` empty in
`.env` and run `init-env.sh` again: everyone signs in again, and invite
links are made again.

## Where it came from

The stack began as sphinx-swarm's containers (`dd0f132d`) under compose.
Step 2 replaced repo2graph (stakgraph-mcp with Strut embedded at `/lab`,
behind mcp's `/mint-token`) with strut's own image, Traefik and its Docker
socket with Caddy, the swarm's network and `<name>.sphinx` hostnames with
compose's own, and the swarm's Neo4j (5.19 with APOC, GDS and index
initializers) with the stock image strut needs. repo2graph's arm64 image
crash-looped, and its lab would not boot without a provider key.

## Still open

- **Calls.** A box running its own LiveKit, as an option beside the central
  one (decided 2026-11-14: until then, every box shares the central pair).

- The node `created_by` property: `graph/create-node` passes `ctx.actor`, but
  a verify run's node came back with `created_by = NULL` although the run's
  actor was set (seen under repo2graph). Check before relying on it.
