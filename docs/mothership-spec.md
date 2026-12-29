# Mothership contract: what stadeum-ui does instead of Hive

How a signed-in person gets to run LLM steps on Strut. Extracted from Hive
([stakwork/hive](https://github.com/stakwork/hive)), Strut ([stakwork/strut](https://github.com/stakwork/strut)) and gatekey. Refs are
`file:line` in those repos.

## Topology and secrets

- Bifrost gateway root: `http(s)://<host>:8181` (Hive `src/services/bifrost/resolve.ts:39-54`). In stadeum: `http://bifrost:8181` on the network.
- Strut: its own image, `http://strut:3000` on the network (stadeum-ui's `STRUT_URL`). Hive reaches it inside mcp at `<repo2graph>:3355/lab` instead (Hive `src/lib/utils/swarm.ts:22-30`, `strut-delegation.ts:137`).
- In stadeum each door has a key of its own (`docs/stack-spec.md`, "The box's keys"): `BIFROST_PROVISIONING_TOKEN` (Bearer on `/_plugin/*`) and strut's `STRUT_API_KEY` (Bearer) are different keys. In Hive ONE shared secret is both, and Hive also sends it as mcp's `x-api-token` (`strut-delegation.ts:161-167`).

## Steps per (gateway, user)

### a. Bifrost admin credentials
`GET {gw}/_plugin/admin-credentials`, Bearer provisioning token → `{admin_username, admin_password}` (Hive `bifrost/bootstrap.ts:56-188`). Store encrypted. All `/api/*` calls then use `Authorization: Basic base64(user:pass)` (`BifrostClient.ts:123-130`). In stadeum we also set `BIFROST_ADMIN_PASS` ourselves, so this call is a fallback/check.

### b. Org key + trust registry
1. Org keypair: **secp256k1**, 32-byte private, 33-byte compressed public, hex (`macaroon-org-keys.ts:63-153`; gatekey `ecdsaPublicKey`). `org_id` stable string (Hive uses `gh_<login>`; stadeum: e.g. `stadeum_<orgslug>`).
2. `GET {gw}/_plugin/trust/status` → `{claimed, org_count, orgs[], seed_source, last_modified, realm_id?, tokens?}` (`tokens`: the formats it takes, "Baklava" below).
3. If `realm_id` differs: `PUT {gw}/_plugin/trust/realm_id` `{realm_id}`.
4. If `org_id` in `orgs`: `GET {gw}/_plugin/trust/{org_id}` → `{org_id, pubkey, ...}`; matching pubkey = done.
5. Else `POST {gw}/_plugin/trust` `{org_id, pubkey, issuer_url, revocation_poll_seconds: 60}`.
(`trust-reconciler.ts:121-375`.) Optional, best-effort: `POST {gw}/_plugin/agents` `{source, agents:[{name:"strut-agent"},{name:"strut-assistant"}]}`.

### c. Customer + virtual key per user (`reconciler.ts:87-456`)
- Name = actor string (Hive `${login}-${userId}`, `reconciler.ts:736-742`). **Same string is the macaroon `user_id` and the Strut actor.**
- Find: `GET {gw}/api/governance/customers?search=<name>&limit=50` (exact name; oldest wins). Create: `POST {gw}/api/governance/customers` `{name, budget:{max_limit, reset_duration}, rate_limit:{request_max_limit:1000, request_reset_duration:"1m"}}`; a 400 matching `duplicate key|already exists|UNIQUE constraint` = race, re-read. The budget is the person's spending limit: their own, else the org's (Spending page; $1,000 a day until an admin sets one).
- Spending limits: `PUT {gw}/api/governance/customers/{id}` `{budget:{max_limit, reset_duration}}` replaces the budget and keeps its id, its usage so far and its last reset. Stadeum writes every person's on a save and again on each upkeep pass (`lib/spend/limits.ts`), so the gateway's budgets follow stadeum's settings: one changed in the gateway's own dashboard is overwritten. A limit is at most the delegation ceiling (`max_cost_usd` below), which the gateway also enforces.
- Providers: `GET {gw}/api/providers` → desired = `["anthropic","openai","openrouter","gemini","xai"]` ∩ configured (fallback all).
- Find VK: `GET {gw}/api/governance/virtual-keys?search=<name>&customer_id=<id>&limit=50`. Create: `POST {gw}/api/governance/virtual-keys` `{name, description, customer_id, provider_configs:[{provider, allowed_models:["*"], key_ids:["*"]}]}` → `{virtual_key:{id, value:"sk-bf-…"}}`. `key_ids:["*"]` is required.
- `PUT /api/governance/virtual-keys/{id}` replaces the whole provider set (re-send existing configs with ids).
- Store VK value encrypted + vkId + customerId.

### d. Mint the macaroon (macaroon v2: mothership `plans/phases/phase-13-signed-block-chain.md`; `ui/src/lib/mothership/mint.ts`)
A v2 macaroon is a chain of signed blocks plus a proof key: each block is `{caveats, next_key, sig}`, signed by the key the block before named (block 0 by the org), and `proof` is the private half of the last block's `next_key`. A holder can append a block but never drop one, so strut cannot get the person's grant back from its own block. (v1, `gatekey` 0.x, Hive's format, could be unwrapped that way; the mothership gateway accepts only v2, stakgraph's only v1.)
- User key: **ed25519**, 32-byte random seed, `ed25519PublicKey(seed)`, private encrypted at rest (`macaroon-user-keys.ts:108-156`).
- `iat = now`, `exp = now + 60 days`, ISO strings; nonces = 16 random bytes hex.
- Block 0, the org's grant to the person: `signRoot(orgId, {run_id: "ua_" + randomUUID(), user_id: actor, agents: ["strut-agent"], iat, exp, nonce}, {alg: "ed25519", key: userPubHex}, {alg: "ecdsa-secp256k1-sha256", priv: orgPriv})`. No cap of its own; the gateway counts the person's total under its `run_id`.
- Block 1, the person's run for strut: `attenuate({v: 2, org_id, blocks: [block0], proof: hex(userPriv)}, {run_id: randomUUID(), agent: "strut-agent", max_cost_usd: 10000, iat, exp, nonce})`. It names a fresh key and the token's `proof` becomes it, so the person's key never leaves stadeum. No `max_steps`: a present optional caveat must be non-zero, and absent is no cap.
- `token = encodeToken(...)` (base64url of the JCS JSON). Self-test with gatekey `verify(token, {type:"single", key:{alg:"ecdsa-secp256k1-sha256", key: orgPubHex}}, new Date())` before pushing.
- Strut's shape check (`strut/src/mothership.ts`, `checkDelegationMacaroon`): v=2, exactly the two blocks (strut appends its own per run), block 1's `agent` is `strut-agent`, its `max_cost_usd` > 0 (the delegation ceiling) and its `run_id` set (the delegation id), valid exps. `ui/src/test/strut-shape.ts` mirrors it.

### e. Push to Strut (`strut-delegation.ts:194-245,301-361`)
- `PUT {strut}/llm/delegations/{encodeURIComponent(actor)}`, headers `Content-Type: application/json`, `Authorization: Bearer` (strut's key; in Hive the shared token), body `{macaroon, apiKey: vk.value, baseUrl: gatewayRoot}` (`baseUrl` = gateway ROOT, `^https?://`) → `{actor, exp, delegationId}`.
- `GET {strut}/llm/delegations` lists `[{actor, exp, delegationId, v, layers?}]` (404 = mothership not mounted; a strut from before v2 sends no `v`, read as 1; `v: 3` and `layers`: "Baklava" below); `DELETE` removes; `GET /llm/mothership` → `{enabled:true, delegations?}`.
- Renewal: re-push if missing, past half-life (`isPastHalfLife`, `:501`) or not in the format `MOTHERSHIP_MINT` asks for (`v: 2`); re-mint within 15 days of exp. Upkeep runs it for everyone a minute after stadeum-ui starts and every six hours, so a change of format reaches people who are away too.

### f. End a removed person's access (`ui/src/lib/mothership/revoke.ts`)
- `PUT {gw}/_plugin/revoke/user/{actor}` `{before}` (RFC 3339) → `{user_id, before}`: the gateway refuses every macaroon whose block 0 names that `user_id` and was issued before `before`. It keeps whole seconds and compares strictly, so stadeum sends the next whole second.
- Delete every virtual key of the customers named exactly `actor`: `GET {gw}/api/governance/virtual-keys?customer_id=<id>&limit=100&offset=<n>`, then `DELETE {gw}/api/governance/virtual-keys/{id}` (a 404 is done). The customer stays, with its spend.
- In strut: `DELETE {strut}/llm/delegations/{actor}` (a 404 is done), the accounts linked to them, and every secret it keeps for them.
- What fails, at either, is tried again each minute (`docs/stack-spec.md`, "Removing a person ends their access").

### g. Baklava, the format meant to replace v2 (off)

[Baklava](https://github.com/stakwork/baklava) is a draft nobody outside has
reviewed, so every box stays on v2 until its owner decides otherwise. What it
says for the gateway, why, and the whole order are in mothership
`plans/phases/phase-14-baklava.md`; the package is a copy,
`ui/third_party/baklava`. Stadeum can mint the same delegation in it
(`ui/src/lib/mothership/baklava.ts`):

- Layer 1, signed by the org, held by the person's key: `proof: "sign"`, `pass: 15`, terms `{run_id: "ua_<uuid>", user_id: actor, agents: ["strut-agent"]}`.
- Layer 2, signed by the person's key, held by a fresh key inside the token: `proof: "carry"`, `pass: 14`, terms `{run_id: <delegation id>, agent: "strut-agent", max_usd_micros: <the ceiling>}` (millionths of a dollar, rounded down; a ceiling that comes to 0 is an error).
- Both last 60 days, in whole seconds. The token is text that starts `bklv1_` (v2's starts `eyJ`), sent in the same fields and headers, and checked before it leaves with the gateway's own rules.

**The settings** (`.env`), each `v2` when blank or, with a line in the log, unreadable:

| Setting | For | Values |
| --- | --- | --- |
| `MOTHERSHIP_TOKENS` | the gateway (`BIFROST_PLUGIN_TOKENS`): what it takes | `v2`, `both`, `baklava` |
| `MOTHERSHIP_MINT` | stadeum-ui: what it mints | `v2`, `baklava` |

**Which is minted** (`delegation.ts`). Baklava only when it is set, the gateway's `tokens` and strut's `delegations` (`GET /llm/mothership`) both name it, Baklava takes the org's name (`[a-z0-9][a-z0-9._-]{0,63}`), and the gateway the person's actor. Otherwise v2, with the reason in the log, and only if both take v2. The gateway wants every `run_id`, `user_id` and agent in 1 to 256 printable ASCII characters, with no space and no `/`: what `buildActor` makes always is. A gateway without `tokens` takes v2; a strut without `delegations` takes v1 and v2. Stadeum asks both before it mints, and on every visit and upkeep pass while Baklava is set or held:

| They say | Then |
| --- | --- |
| Baklava is set, and one does not take it | v2. A live Baklava delegation is minted again as v2, the same one |
| One does not take v2, where v2 is what would be minted | Nothing is minted, what strut holds stays, and the person's page says why. A live Baklava one goes on |
| One doesn't answer, and the other has no objection | What strut holds stays, and the next visit or pass asks again. Where v2 is due anyway (it is set, or the org's name or the actor rules Baklava out), whoever holds no Baklava one still gets it |

**A change of format keeps the delegation.** Strut lists each one's `layers`, `[{runId, nonce, iat, exp}]`, the org's then the person's. One with over half its life left is minted again with those ids, nonces and times (rounded down to the second) and stadeum's own ceiling. So what was spent stays spent, and a revoked nonce, a cutoff and a kill still hold. Layers that stadeum could not have minted itself (`sameLayers`) make a new delegation instead.

**To change a box**, once its gateway, strut and stadeum images all know Baklava. Set each in `.env`, then `docker compose … up -d`:

1. **On:** `MOTHERSHIP_TOKENS=both`, then `MOTHERSHIP_MINT=baklava`. When strut lists no `v: 2`, and a day after that, `MOTHERSHIP_TOKENS=baklava`.
2. **Back:** `MOTHERSHIP_TOKENS=both`, then `MOTHERSHIP_MINT=v2`. When strut lists no `v: 3`, and a day after that, `MOTHERSHIP_TOKENS=v2`. The gateway last: the other way round refuses every token in use. No older strut or stadeum image before then.
3. **If Baklava itself is broken:** both to `v2` at once. Calls fail until upkeep has run, about a minute after stadeum-ui starts. Runs in progress then go on with their delegation's new format; a key an outside machine already has (`docs/models.md`, "A grant's key") fails until it asks for another. With `MOTHERSHIP_TOKENS` alone set to `v2`, the next visit or upkeep pass, at most six hours on, does the same.

**Refusals.** The gateway answers 401 with `baklava_<code>` (Baklava's own codes: `baklava_expired`, `baklava_bad_signature`, …) or `token_format_not_accepted`. Revoked, killed and spent keep v2's codes.

## Strut side

- Mothership routes mount only when `STRUT_MOTHERSHIP=1`; stored in `{STRUT_WORKSPACE}/mothership.json`, encrypted with `STRUT_SECRET_KEY` (`strut/src/server.ts:24-56`). `stack/stadeum.yml` sets both flags and a `STRUT_SECRET_KEY` of its own.
- `STRUT_MOTHERSHIP_REQUIRED=1` → LLM call with no principal or no delegation throws (`mothership.ts:299,304`).
- Actor: `x-strut-actor` header is honoured only when `STRUT_API_KEY` is set and the Bearer matches (`auth.ts:73-77`). A browser session's actor is its sign-in ticket's (below).
- Actor secrets: `PUT /actors/:actor/secrets/:NAME` `{value}` (`createStrut.ts:1558-1597`) — e.g. `GITHUB_TOKEN` for the code pack.
- Runs: `POST /workflows/:name/run` `{input?, params?, runId?, callback?:{url}}` → `202 {runId}`; SSE `GET /workflows/:name/runs/:runId/stream` (ends with `event: done`); `GET …/events`, `GET …/runs/:runId`. Chat: `POST /chat`, `GET /chat/:id/stream?turn=`.

## Embedding the Strut UI

- Stadeum: per page load, `POST {strut}/auth/ticket {actor, role}` (Bearer strut's key; `role` the person's stadeum role, `admin` | `member`) → `{ticket, expiresAt}`, a sign-in ticket good once for 60 s; iframe `{STRUT_PUBLIC_URL}/?ticket=<ticket>&embed_origin=<stadeum origin>[&wf=&run=]` (`ui/src/lib/strut/client.ts`). Strut's UI trades it at `POST /auth/session {ticket}` for its own `SameSite=Lax` session cookie as that actor, with that role, and takes it off the URL (strut `specs/API.md` §13.1).
- The cookie reaches the frame only when strut and stadeum-ui are the same site: `strut.$HOST` under `$HOST` (`stack/caddy/Caddyfile`).
- `?embed_origin=` makes strut's UI post `{type:"strut:location", params:{wf,run,v,chat,elicit}}` to the parent (`web/src/embed.ts`); an app's page alone posts `{type:"strut:ready"}` once it is on screen, `strut:location` with its `input`, and `{type:"strut:open", app, input}` when it opens another app as the page, which stadeum shows as that app's page (`ui/src/app/(app)/apps/strut-frame.tsx`). `&embed_page=` (on that origin) names stadeum's page for an app, which strut hands the app to build its links to paste on.
- Hive instead mints mcp's `POST {mcp}/mint-token` JWT and frames `{mcp}/lab/?key=<jwt>` (Hive `src/services/strut-embed.ts:45-136`).

## Opening the gateway's dashboard

- An admin's Mothership link (the Models pages) is `GET /mothership` (`ui/src/app/(app)/mothership/route.ts`), opened in a new tab. For an admin it calls `POST {gw}/_plugin/auth/ticket` (Bearer provisioning token) → `{ticket, expires_in: 30}`, a ticket good once for 30 s, and answers `303` to `https://mothership.$HOST/_plugin/ui/?ticket=<ticket>` (`no-store`, `no-referrer`). A member is sent home, a signed-out person to sign in; a gateway that gives no ticket is a `502`.
- The dashboard takes the ticket off its address, trades it at `POST /_plugin/auth/redeem {ticket}` for its own session cookie (8 hours, path `/_plugin`) as the gateway's admin user, and calls only `/_plugin/*` with it (mothership `internal/adminapi/ui/src/main.tsx`, `tickets.go`). When the session ends it shows its password sign-in, which is not routed: the admin opens the link again.
- Caddy routes `/_plugin/*` at `mothership.$HOST` but for `/_plugin/login`, `/_plugin/admin-credentials` and `/_plugin/auth/ticket` (`stack/caddy/Caddyfile`). The plugin's other Bearer-only routes answer there as on the network: only with the provisioning token, which no browser holds.
- Gotcha: a raw `?key=STRUT_API_KEY` gives the browser admin rights and NO actor. Never hand the key to a browser.

## gatekey

npm `gatekey@1.x` (macaroon v2), ESM-only (source: stakwork/mothership `auth/ts`; 0.x is v1, stakgraph's `gateway/auth/ts`). Exports used: `signRoot`, `attenuate`, `encodeToken`, `decodeToken`, `verify`, `ed25519PublicKey`, `ecdsaPublicKey`, `bytesToHex`, `hexToBytes`.

## Hive code worth copying (replace Prisma with stadeum's store)

| File | Lines | What |
| --- | --- | --- |
| `src/services/bifrost/BifrostClient.ts` | ~295 | Basic-auth governance client |
| `src/services/bifrost/BifrostPluginClient.ts` | ~240 | Bearer `/_plugin/*` client (drop hive callback) |
| `src/services/bifrost/bootstrap.ts` | ~100 | admin credentials |
| `src/services/bifrost/trust-reconciler.ts:233-375` | ~140 | trust sync |
| `src/services/bifrost/reconciler.ts:288-573,736-754` | ~300 | customer + VK |
| `src/services/bifrost/macaroon-issuer.ts:154-305` | ~150 | mint |
| `macaroon-org-keys.ts:114-123`, `macaroon-user-keys.ts:125-128` | ~20 | keygen |
| `src/services/bifrost/strut-delegation.ts:161-245,387-505` | ~200 | push/list/renew |
| `src/services/strut-actor-secret.ts` | ~100 | actor secrets |
| `src/services/strut-embed.ts:45-136` | ~90 | embed via mint-token |
| `src/services/bifrost/constants.ts` | — | defaults |

## Org identity file (phase 2 contract for stadeum-ui)

The stack, not stadeum-ui, makes the org key. `stack/bootstrap/org-identity.mjs`
runs as the one-shot `bootstrap` service after bifrost is healthy, and
stadeum-ui starts only after it exits 0 (`depends_on: service_completed_successfully`).

- **Where:** docker volume `org` (`<project>_org`, e.g. `stadeum_org`),
  mounted read-write at `/org` in `bootstrap` and read-only at `/org` in
  `stadeum-ui`. Path: `/org/org-key.json`, passed to the UI as
  `STADEUM_ORG_KEY_FILE=/org/org-key.json`. Mode `0644`, owner root (the UI
  runs as a non-root user; the private half is encrypted).
- **Format** (`v: 1`):

  ```json
  {
    "v": 1,
    "org_id": "stadeum_<STADEUM_ORG_SLUG>",
    "realm_id": "<STADEUM_ORG_SLUG>",
    "alg": "secp256k1",
    "pubkey": "02…  (33-byte compressed public key, lowercase hex)",
    "privkey_enc": "v1:<iv b64url>:<tag b64url>:<ciphertext b64url>",
    "created_at": "2026-11-04T22:21:47.815Z"
  }
  ```

- **`privkey_enc`** is byte-for-byte the format of `ui/src/lib/crypto.ts`
  `encryptField("orgPrivkey", privHex)`: AES-256-GCM, key
  `STADEUM_ENCRYPTION_KEY` (32 bytes, hex or base64; the same value is passed
  to `bootstrap` and `stadeum-ui`), 12-byte IV, field name `orgPrivkey` as
  AAD, plaintext = the 32-byte private key as 64 lowercase hex chars. So the
  UI can copy it straight into `Org.orgPrivkeyEnc`, or
  `hexToBytes(decryptField("orgPrivkey", file.privkey_enc))`.
- **Lifecycle:** written once. Re-runs keep the key, check it decrypts and
  matches `pubkey`, and only relabel `org_id`/`realm_id` if
  `STADEUM_ORG_SLUG` changed (as `ensureOrgKeys` does). Losing
  `STADEUM_ENCRYPTION_KEY` means re-keying: delete the file and re-run.
- **Trust registration** is done by bootstrap too: `realm_id` = slug,
  `POST /_plugin/trust {org_id, pubkey, issuer_url: STADEUM_ISSUER_URL (may be ""), revocation_poll_seconds: 60}`
  when the registered pubkey differs, then the agent catalog seed. Like the
  UI's `ensureOrgTrust`, a pubkey match is "done", so the two never fight over
  `issuer_url`.
- **What stadeum-ui must change** (not done here; `ui/` is out of scope):
  `ensureOrgKeys()` (`ui/src/lib/mothership/keys.ts`) must, when the `Org`
  row has no key, import `STADEUM_ORG_KEY_FILE` instead of calling
  `generateOrgKeypair()`, and refuse to generate when the env var is set but
  the file is missing. Today it generates its own key, and its
  `ensureOrgTrust()` would then replace bootstrap's pubkey in bifrost; the
  next `bootstrap` run would put it back, and every macaroon minted by the
  loser fails verification (401).

## Answers (phase 2, from gateway source at stakgraph `643e12fd` — no gateway changes since the `stakgraph-gateway:latest` image of 2026-10-23 — and the live stack)

The gateway has since moved to stakwork/mothership (the same code, its own
repository and image) and to macaroon v2; the answers hold there, with the
v2 changes marked.

- **`realm_id` is not required.** `CheckRealmMembership`
  (`gateway/internal/auth/enforcement.go:124-150`) only rejects when the
  macaroon carries `realm_budgets` and the gateway's realm is not among them
  (v2: when a block sets `realms`, checked on every block that does). Our
  macaroons carry none, so they pass with or without a realm. Stadeum
  sets it (= slug) anyway, as Hive and the UI do.
- **An empty `issuer_url` is accepted.** It is validated only when non-empty
  (`gateway/internal/trust/types.go:175`). Live: the row reads back
  `"issuer_url":""`.
- **The agent catalog is not needed** to accept a macaroon. It is a neo4j
  registry for the dashboard (`internal/adminapi/catalog.go`); nothing on the
  inference path (`internal/hooks/llm_prehook.go`, `internal/auth/*`) reads
  it. Bootstrap seeds it best-effort; it succeeds on this stack.
- **`/_plugin/admin-credentials` exists** in this image
  (`internal/adminapi/server.go:213`, Bearer provisioning token) and returns
  `{admin_username:"admin", admin_password: BIFROST_ADMIN_PASS}`.
- **Enforcement flags:** both on. `BIFROST_PLUGIN_ENFORCE_MACAROONS=true`
  turns verification failures into 401s (`x-macaroon header is required`
  for a call without one). `BIFROST_PLUGIN_ENFORCE_BUDGETS=true` turns the
  cap walk into 402s, and only works with macaroons enforced
  (`internal/auth/config.go`, `BudgetsEnforced`). The cap walk checks
  `cost:run:<run_id>` for every block: block 0's `ua_…` run (the person's
  total; it has no cap of its own), the delegation's own `run_id` (person
  ceiling = block 1's `max_cost_usd`) and Strut's per-run block (run cap).
  v2 checks every block's caps; v1 compared each link with its parent's. bifrost's own `enforce_auth_on_inference: true` (baked config) also
  requires a VK.
- **`baseUrl: http://bifrost:8181` is right** for the delegation: strut
  runs on the same network (UI hand-over question 1).
- **Delegation ceiling must be at least Strut's run cap.** Strut gives every
  run a cap (workflow `maxRunCostUsd`, else `STRUT_RUN_MAX_COST_USD`, else
  $100; strut `src/mothership.ts:46,192-205`) and refuses a run whose cap is
  above the ceiling: "workflow cap $100 exceeds the delegation ceiling". The
  UI's default ceiling ($10,000) is fine; `STRUT_DELEGATION_MAX_COST_USD`
  below 100 breaks every uncapped workflow.
- **Customer reads return `budgets[]`**, not `budget`
  (`GET /api/governance/customers/:id` → `customer.budgets[0].current_usage`).
  `POST` with `budget:{…}` still works. The UI's `BifrostCustomer.budget`
  type only matters if it reads usage.

## Unknowns (phase 0; answered above)

- Whether the gateway requires `realm_id` / the agent catalog before accepting a macaroon (Hive does both, best-effort).
- Whether an empty `issuer_url` is rejected.
- `/_plugin/admin-credentials` exists only in the stakgraph-gateway wrapper image (which stadeum uses).
