# Models: who picks, where the keys live

A plan, 2026-11-05. It covers who chooses a model at each level, what an
admin adds, where each provider's key lives, and how Maple and Numes fit.
It was written against stadeum `main` 30a7c61, strut `main` 5c3fb86,
stakgraph's aieo 0.2.7, and the gateway: bifrost `transports/v2.2.2`
with `core` v1.10.1. "Live" means a read-only call to the local dev
stack's bifrost. Evan ruled on its questions the same day: see
"Rulings" at the end. Every work item is built: "Built so far" under
"Work items" says where.

Refs: `strut …` is stakwork/strut. `aieo …` is
stakgraph `mcp/src/aieo/src/`. `gateway …` is stakgraph `gateway/`.
`gatekey …` is stakgraph `gateway/auth/ts/src/`. `bifrost-core …` is
`github.com/maximhq/bifrost/core@v1.10.1`. Bare paths are this repo.

## The answers

1. **A Jamie thing or an org default? Both.** The admin sets which
   models people may use and the org default, on stadeum's Models page.
   A person picks their own in Jamie, whose picker already exists. A
   workflow or a step may pin a model. Section "The levels" says which
   wins. The gateway's allowlist caps every level.
2. **An admin adds a provider** on one page: pick the provider, paste the
   key, press Test, and it is done. The key goes straight to the
   gateway's admin API, with no restart. The provider's known models
   arrive already allowed; the admin can untick any of them.
3. **The keys live in the gateway** and nowhere else: bifrost's config
   store, on the `bifrost` volume. The one exception is a key the box's
   host gives at install, which `.env` holds too ("Providers given at
   install"). Strut learns the allowed models and
   the default from `STRUT_MODELS` and `STRUT_DEFAULT_MODEL`, which
   stadeum pushes through strut's HTTP API. The gateway enforces the list
   through each person's virtual key.
4. **Maple and Numes go through the local gateway** on a Stadeum box,
   like every other provider. This takes one aieo change, one strut
   change and a price door in the gateway. Confidentiality is kept:
   Maple's proxy is still the only hop to the enclave.

## What was true when this was written

| Fact | Where |
| --- | --- |
| Provider keys reach bifrost from `.env`, through its baked config's `env.*` references | `stack/stadeum.yml:117-123`, `gateway data/config.json:14-65` |
| Bifrost keeps providers and keys in its own SQLite config store, on the `bifrost` volume | `gateway data/config.json:94-100` |
| A provider's URL and keys can change on a running gateway | `scripts/e2e/mothership-e2e.mjs:148-163`; live `GET /api/providers/anthropic/keys` → `{id, name, models, weight}` |
| Each of the five built-in providers always has one key slot that points at `env.*`. With nothing in `.env`, that slot is empty | live: every built-in provider's key `value` is `{value: "", ref: "env.<NAME>", type: "env"}` on a stack with no provider key set |
| Bifrost's log retention and content logging can be changed at run time | live `GET /api/config` → `client_config.log_retention_days: 365`, `disable_content_logging: false`, plus a `restart_required` flag |
| Bifrost has OpenAI-compatible custom providers | `bifrost-core schemas/provider.go:538-546` (`base_provider_type`, `is_key_less`, `request_path_overrides`) |
| A private-network upstream such as `maple:8080` needs `allow_private_network` | `bifrost-core schemas/provider.go:76` |
| Each person's virtual key may call every model of every configured provider | `ui/src/lib/mothership/virtual-key.ts:110,151` (`allowed_models: ["*"]`) |
| Stadeum's provider list is a fixed five | `ui/src/lib/mothership/types.ts:3`, `constants.ts:23` |
| A macaroon can cap spend and steps, but it cannot name models | `gatekey types.ts:143-175` (agents, run_id, max_cost_usd, max_steps, budget, exp) |
| The gateway prices a call from its config `model_pricing`, then from bifrost's datasheet. Otherwise the call counts as **$0**, with a log line | `gateway internal/hooks/llm_posthook.go:202-234`, `internal/auth/pricing.go:34-47` |
| `model_pricing` is read once, from the plugin's config | `gateway internal/auth/config.go:192-206` |
| The datasheet has no Maple or Numes rows | live `GET /api/models?provider=maple` → `total: 0` (anthropic 23, openrouter 689) |
| Bifrost's log keeps each request's prompt, for 365 days | live `/api/logs`: `content_hidden: false`, a `responses_input_history`; `gateway data/config.json:4` |
| Strut does not ask the gateway hook about Maple or Numes calls (aieo's `BASE_URL_ENV`) | `strut src/llm.ts:108-116` |
| `STRUT_MOTHERSHIP_REQUIRED` is checked only inside that hook | `strut src/mothership.ts:297-306` |
| A Maple or Numes call then reads `MAPLE_*` / `NUMES_*` from strut's secret store or env | `aieo resolve.ts:244-256`, `strut AGENTS.md:507-508` |
| Anyone signed in to strut can write its secret store: a ticket session is full scope | `strut src/createStrut.ts:4318`; the strut#530 note |
| `GET /llm/models` marks a model `available` when strut holds a key for its provider | `strut src/llm.ts:428-451` |
| It lists only aieo's aliases: one Maple and one Numes model of the 7 and 8 that aieo knows | `aieo resolve.ts:58-72`, `provider.ts:246,354` |
| Jamie has a model picker. It lists `available` models only, is remembered per viewer, and is sent as the turn's `params.model` | `strut src/apps/jamie/src/components/Composer.tsx:34,190-198`, `hooks.ts:124-129,167-172` |
| The orchestrator template pins `params.model: claude-sonnet-5-5` | `strut src/workflows/orchestrator.yaml:105,220-221` |
| A host config's `model: null` removes that pin, so the workflow runs on `STRUT_DEFAULT_MODEL` | `strut src/job-seed.ts:48-51,86-87`, `AGENTS.md:491` |
| The `agent` step falls back to `STRUT_DEFAULT_MODEL`, read from the secret store and then env, which Peel sets at run time | `strut src/steps/core/agent.ts:1385-1394` |
| The builder chat reads `STRUT_CHAT_MODEL` once, at boot | `strut src/createStrut.ts:1218-1219` |

**Consequence today:** on Stadeum, Jamie's picker shows "Default" and
nothing else. Every turn runs on `claude-sonnet-5-5`, whatever the admin
wants. A Maple or Numes call fails for lack of a key. Once any person
pastes such a key under strut's Secrets, those calls leave the box with
nobody billed and no cap. That is the one gap in "every model call
through the gateway".

## The levels

| Level | Who sets it | Stored | How it reaches the call |
| --- | --- | --- | --- |
| Providers and their keys | admin, Models page | gateway config store (`bifrost` volume) | the gateway attaches the key upstream |
| Models people may use | admin, Models page | stadeum DB, `Org.models` | gateway: each person's VK `allowed_models`, enforced. Strut: `STRUT_MODELS`, displayed |
| Org default | admin, Models page | stadeum DB, `Org.defaultModel` | strut: `STRUT_DEFAULT_MODEL`, in the secret store (the door Peel uses) |
| A person's pick | the person, in Jamie's composer | strut, the app's per-viewer state | the turn's `params.model` |
| A workflow's `params.model` | its author | the workflow, in strut's graph | `{{ params.model }}` in its steps |
| A step's `model:` | its author | the step, in strut's graph | `resolveModel` |

**What wins, for each call:**
1. a step's literal `model:`;
2. the run's `params.model`, which is the person's pick in Jamie;
3. the workflow's `params.model`;
4. the org default;
5. strut's built-in fallback.

The gateway's allowlist is not a level: it caps all of them. A call for a
model the person's key does not allow fails at the gateway, and strut
says so in plain words.

Three notes on this order:

- **It matches strut's settings order.** Strut's settings run step >
  run > workflow > deployment (`strut AGENTS.md:114`). The model keeps
  riding `params` and `STRUT_DEFAULT_MODEL` instead of becoming a
  registered setting. Moving it would be a strut refactor that gains
  Stadeum nothing.
- **Strut's shipped workflows would otherwise beat the org default.**
  Job, orchestrator and builder pin `claude-sonnet-5-5`. Stadeum gives
  strut a host config with `model: null` for those three, as Peel does.
- **A person's pick stays in Jamie.** No stadeum page draws it (rule 2).
  Hive's per-person `chatAgentModel` became this picker
  (`strut plans/jamie-app.md:33,620-624`).

## Adding a provider

A Models page under Organisation, beside Members, Status and Apps
(`ui/src/components/rail.tsx:78-85`).

1. **Providers.** The page lists what the gateway has. Each provider
   shows bifrost's masked preview of its key, whether the key works, and
   Set, Test and Remove: Anthropic, OpenAI, Google, xAI and OpenRouter,
   then Maple and Numes, then each provider an admin added under
   "Another provider" (any OpenAI-compatible API: a name, its address,
   its key). Removing a custom provider removes it whole.
   - **Where the call goes.** stadeum-ui calls the gateway's admin API
     with the credentials it already holds
     (`ui/src/lib/mothership/admin-credentials.ts`):
     - a built-in provider: the pasted key **replaces** the empty
       `env.*` slot in place, under the slot's name:
       `PUT /api/providers/{p}/keys/{id} {name, value, models, weight}`.
       An update keeps the key's stored config hash (bifrost
       `handlers/provider_keys.go:656`), so bifrost keeps it at every
       restart while its config.json is unchanged; a deleted slot comes
       back empty at the next start (`lib/config.go`,
       `reconcileProviderKeys`). A provider with no slot gets a `POST`;
     - Numes, Maple or Other: **two calls**. First
       `POST /api/providers {provider, network_config: {base_url}, custom_provider_config: {base_provider_type: "openai"}}`,
       then the key with `POST /api/providers/{name}/keys {name, value, models, weight}`.
       The first call's payload has no `keys` field
       (`handlers/providers.go:125-136`), so a key sent in it is dropped
       without an error, and every call then fails with
       `no_key_supports_model` (stakwork/stakgraph#1844's e2e).
     - Maple's `base_url` is `http://maple:8080`, with
       `allow_private_network: true`.
     - Each person's virtual key needs a `provider_configs` entry for the
       new provider. Today's provider list is the five built-ins
       (`constants.ts`, `desiredProviders`), so item 6 widens it to the
       custom providers the gateway has.
   - **No restart.** Bifrost's config store holds the change, as the
     e2e already shows.
   - **The key** is never written to stadeum's database or to strut. To
     rotate it, paste the new one over it.
   - **Test** asks bifrost to list the provider's models with the key
     (`POST /api/providers/{p}/keys/{id}/refresh-models`): no model call,
     no cost. Bifrost answers `success`, or `list_models_failed` with the
     provider's own reason, which the row shows. Saving a key runs it too.
     Checked live: a bad xAI key came back "Incorrect API key provided."
2. **Models.** For each provider the page shows the models in strut's
   catalog (`GET /llm/models`, with context windows). Prices come from
   bifrost's datasheet (ruling 7), so the catalog gives a `pricing` only
   where a model has its own rate: Maple's and Numes' tables
   (stakwork/strut#542). An absent price means "unknown", not free.
   - **Adding a provider allows its catalog models at once**, so "paste
     a key, done" holds. That is Numes' 8 free models, Maple's 7, and
     the named models of the others, including an "Another provider"
     strut knows by its name (`tinker`'s Inkling 2 Mini). The admin
     unticks what the org should not use.
   - **Any other id can be typed in**: the gateway's catalog knows 689
     OpenRouter models. An Other provider's other models are typed in, each
     with an optional price per million tokens. A blank price shows as
     "free: no cap applies".
   - **One model is starred as the org default.** Until the admin picks
     one, it is strut's own default when its provider has a key, else a
     keyed provider's default model.
3. **Save carries it out at once**, and the upkeep pass repeats it a
   minute after start and every six hours:
   - every person's VK gets `allowed_models` per provider from
     `Org.models`;
   - strut gets `STRUT_MODELS` and `STRUT_DEFAULT_MODEL` through
     `PUT /secrets/:name`;
   - the gateway gets a price row for every allowed model its datasheet
     cannot price: `PUT /_plugin/pricing` (stakwork/stakgraph#1844), keyed
     `<provider>/<id>` (`maple/gemma4-31b`). The route replaces the whole
     table. The rows for Maple and Numes come from strut's catalog, and
     an Other model's from the price the admin typed. A row of zeros marks
     a free model.

**Keys come in only through this page**, and one way besides that an
admin also approves: a new provider strut adds ("A provider strut adds").
The five provider-key rows leave `.env.example` and `stack/stadeum.yml`
(`.env.example:56-60`, `stadeum.yml:117-123`):
- **One way in.** With a second way, "which key is live" has two
  answers. A provider strut adds is a new one, so the answer is still
  one: changing its key stays on this page.
- **No copies on the host.** A key in `.env` is a plaintext file on the
  host, and it shows in `docker inspect` of the bifrost container.
- **A provider is the admin's choice**, like a member, not a setting of
  the box.
- **Scripted installs** call the gateway's admin API, with the admin
  password `.env` already holds.

**Maple's proxy runs in every stack.** It reads prompts in plaintext,
holds no key and needs no port
(`strut deploy/voice/docker-compose.yml:77-98`). stadeum-ui cannot start
a container: the Docker socket is mounted in `ops` alone (rule 4).
- **The service copies the voice demo's hardening:** pinned `0.4.5`,
  read-only, `cap_drop: [ALL]`, 256 MB, no route in Caddy.
- **Turning Maple on is a pasted key**, as for every other provider.
  With no Maple key in the gateway, nothing calls the proxy.

**aieo moving into strut helps.** The catalog becomes strut's own, and a
new model or provider is one strut PR. Today it takes four steps
(`strut plans/aieo-in-strut.md`). Stadeum reads the catalog through
`GET /llm/models` and keeps no copy, just as its list of apps comes from
strut.

## Providers given at install

A host that pays for a box's models gives them at install, so the box's
admin has nothing to paste (`STADEUM_MODEL_PROVIDERS`,
`ui/src/lib/models/given.ts`):

```
STADEUM_MODEL_PROVIDERS='[{"provider":"anthropic","key":"sk-…","url":"https://models.example.com/anthropic"}]'
```

- **What each entry is.** A built-in, by the gateway's name (`anthropic`,
  `openai`, `gemini`, `xai`, `openrouter`), or Maple or Numes (`maple`,
  `numes`), and its key. Upkeep adds Maple or Numes to the gateway first,
  at its own address, as a pasted key does, and the first time one gets a
  key this way its models join the admin's list. `url`, when set, is
  where its calls go instead of the provider itself: an upstream
  gateway that holds the real keys and a budget for each box, or a
  company's proxy. It is the provider's `network_config.base_url` in the
  gateway: the gateway appends the provider's own path to it, so an
  upstream bifrost's `…/anthropic` takes a box's Anthropic calls. A
  bifrost upstream reads its virtual key from the provider's usual header
  (`x-api-key`, `Authorization`, `x-goog-api-key`).
- **Every box's, beside its own.** `STADEUM_SHARED_MODEL_PROVIDERS` is a
  second list of the same kind, for a host that gives every box the same
  key beside each box's own: stadeum-fleet's one Numes account, say. It
  can change on every box at once (fleet's Send to all) without touching
  each box's own list, whose keys fleet no longer holds. An entry for a
  provider the box's own list gives is left out.

  ```
  STADEUM_SHARED_MODEL_PROVIDERS='[{"provider":"numes","key":"…"}]'
  ```
- **Written by upkeep.** stadeum-ui writes each entry's address and key
  into the gateway a minute after it starts and every six hours, before
  the models are applied (`applyGivenProviders`). A gateway that lost
  them (a restart, a restore, a hand edit) gets them back. The address is
  left alone when it is already right, and the gateway checks the key as
  it does a pasted one. An entry that can't be read is left out, with a
  line in the log.
- **Anthropic may be given without a key.** `federation` in place of
  `key`, with the IDs of the rule in Anthropic's console that trusts the
  box's gateway (next section): none of them a secret, so nothing of
  Anthropic's is in `.env`. It takes no `url`: the gateway's identity token
  goes to Anthropic itself.

  ```
  STADEUM_MODEL_PROVIDERS='[{"provider":"anthropic","federation":{"organization_id":"…","federation_rule_id":"fdrl_…","service_account_id":"svac_…","workspace_id":"wrkspc_…"}}]'
  ```

  `workspace_id` only when the rule is in more than one workspace.
- **Shown, and the admin's own key may take its place.** The Models page
  marks each one "Given by your host" (all but Numes), with its address, and offers Test
  and "Use your own key". Removing its key is refused. The admin still
  picks which of its models people may use, and each person's limit.
- **The admin's own key.** "Use your own key" (or, for Anthropic, its
  federation, once the key is theirs) writes the admin's key over the
  host's at the provider's own address: a host's address may be an
  upstream gateway that holds the real keys, which would refuse the
  admin's. The Org row's `ownKeys` lists the provider first, so upkeep
  and the federation recheck leave it alone (`asOwn` in
  `ui/src/lib/models/providers.ts`); if the gateway refuses the write,
  the host's key goes back. The row then reads "Your own key, in place
  of your host's", with Replace key, Test and "Use your host's key",
  which writes the host's address and key back at once
  (`restoreGivenKey`) and hands the provider to upkeep again. The
  admin's key, like any pasted one, is only in the gateway: a gateway
  that loses it is not given the host's, so the admin pastes theirs again
  or takes the host's back. A provider the host stops giving keeps its
  place in `ownKeys`, so given again, it stays the admin's.
- **Where the key lives.** In `.env` (so in every backup) and the
  gateway. stadeum-ui alone gets the setting; strut's container never
  does.
- **The host taking one back.** Removing an entry leaves its key and its
  address in the gateway. To hand a provider back to the admin, give it
  once more without a `url` (its own address comes back), then remove the
  entry: the admin can then replace or remove its key. An admin who only
  wants their own key in its place needs none of this ("The admin's own
  key", above).

## Anthropic without a key

The gateway is its own OIDC issuer, so Anthropic's workload identity
federation trusts it and no `sk-ant-…` key is stored on the box
(`ui/src/lib/models/federation.ts`; mothership's `wrapper/identity.go`).

- **What the gateway does.** With `BIFROST_IDENTITY_ISSUER`
  (`https://mothership.$HOST`, stack/stadeum.yml) it keeps a P-256 signing
  key in its volume, made on its first boot, and serves the public half at
  `mothership.$HOST/.well-known/openid-configuration` and
  `/.well-known/mothership-jwks.json` (the Caddyfile routes both). Every 30
  seconds it writes a signed identity token to a file: `iss` the issuer,
  `sub` `mothership`, `aud` `https://api.anthropic.com`, 30 minutes of life,
  a fresh `jti`. Bifrost trades it at Anthropic's `/v1/oauth/token` for an
  hour's token, keeps it, renews it before it runs out, and sends it on each
  call. Nothing on the box renews anything; a person's or a grant's call
  sees no difference.
- **What the admin does.** On the Models page, Anthropic's **Connect
  without a key** shows what to enter in Anthropic's console (Workload
  identity, a custom OIDC provider): the issuer URL, and the key set to
  paste instead for a box Anthropic can't reach (a laptop on
  `*.localhost`, a private network). Then a service account, and a
  federation rule for it matching subject `mothership`, audience
  `https://api.anthropic.com`, scope `workspace:inference`. The admin
  pastes back the organization, rule, service account and (when the rule
  spans several) workspace IDs. Stadeum writes them on Anthropic's key in
  the gateway, where a pasted key goes, with no value; the gateway checks
  it at once, which is an exchange at Anthropic, and the row says Working
  or Refused with Anthropic's words.
- **A host can give it instead** (`federation` in
  `STADEUM_MODEL_PROVIDERS`, above): fleet makes each box's issuer,
  service account and rule (`plans/anthropic-federation.md`, §5).
- **A new box's first check is refused.** Anthropic refuses the gateway's
  token until it has read the gateway's key set (`jwks_unavailable`),
  which it does within a minute or so of the box first answering: 45
  seconds for the second such box (2026-11-27). Upkeep's first write comes
  a minute after stadeum-ui starts, before that. So a given federation
  that is refused then is checked again each minute, for a quarter of an
  hour (`recheckGivenFederation`), and the Models page says Working once
  Anthropic has the key set, not six hours on at upkeep's next pass.
- **What counts.** A federated key is a key everywhere a pasted one is:
  strut is told Anthropic's models are there, people's keys allow them.
  Pasting a key over it wins (the gateway keeps the federation beside it,
  unused); Remove takes it out.
- **Where the secret lives.** The signing key is in the gateway's volume,
  so in the backup, and nowhere else. Whoever holds it can sign tokens
  until the rule is archived in Anthropic's console: as with a leaked key,
  but for this box alone. It is never replaced on its own; a new one (the
  file deleted) is picked up within a minute by an issuer registered by
  discovery, and has to be pasted again into one registered inline.
- **A gateway that can't sign** (older than mothership v0.5.0, or the
  variable unset) publishes no issuer: the page says so and offers no form.

## Maple and Numes through the gateway

**The decision.** On a Stadeum box, both go through the local gateway.
- **One path.** Every call gets the per-person cap, the attribution and
  the kill switch, and every key sits in one place.
- **Confidentiality is kept.** The gateway is on the same box and
  network. Maple's proxy is still the only hop to the enclave, and it
  still encrypts to it. Strut already keeps every prompt on this box.
- **Bifrost's log is one more plaintext copy**, included in the backup.
  It stays: the spend pages and debugging read it. Stadeum keeps it 60
  days instead of the image's 365, by setting
  `client_config.log_retention_days` through bifrost's `PUT /api/config`.
- **Numes' free models** are priced 0. They cost nothing, and no cap
  bites. Its paid models need a price row.

**What changes:**

- **aieo** (in strut once it moves):
  - A routed call to an OpenAI-compatible provider goes to the gateway's
    `/openai/v1` with the model id `<provider>/<id>`. The OpenRouter and
    xAI branches already do this (`aieo provider.ts:965,982`), and
    bifrost picks the custom provider of that name.
  - The own-endpoint path (`provider.ts:34-51,991-1012`) stays for hosts
    with no gateway: Peel and the voice demo.
  - A routed name whose provider aieo does not know (`acme/llama-4`)
    becomes an OpenAI chat model on that route, so an admin's Other
    provider needs no aieo release. Today that name is "Unknown LLM
    provider" (`resolve.ts:129`).
- **strut** deletes the special case at `src/llm.ts:110-115` and asks
  the hook for every provider. The hook decides, as it already does for
  the others:
  - **with a delegation**, the call goes through the gateway;
  - **without one**, it goes direct, or is an error under
    `STRUT_MOTHERSHIP_REQUIRED=1`;
  - **with no hook** (Peel, the voice demo), nothing changes.

  No Hive swarm calls Maple or Numes directly. A swarm that wants them
  later adds them to its own gateway, as Stadeum does.
- **The gateway** needs a runtime door for price rows. Without a row, a
  Maple call counts as $0 against every cap. stakwork/stakgraph#1844 adds it, and
  its e2e on the real image confirms the route:
  - **Routing:** `model: "maple/gemma4-31b"` on
    `/openai/v1/chat/completions` reaches the provider named `maple`, and
    the upstream gets `gemma4-31b`.
  - **Streaming:** usage arrives when streaming.
  - **Restarts:** custom providers, their keys and the price table all
    survive one.
- **Stream flags:** maple-proxy 0.4.5 passes Maple's stream through
  unchanged, `[DONE]` included, so it needs neither of bifrost's stream
  flags.
  - An Other upstream that skips `[DONE]` and keeps the connection open
    needs both `does_not_send_done_marker` and `wait_for_usage`.
  - With neither flag, each answer waits for the idle timeout (60 s).
  - With the first flag alone, its usage is dropped and the call counts
    $0.

## How strut answers "available"

**The host says.** `STRUT_MODELS` is a JSON list of canonical names,
read from the secret store and then env, like `STRUT_DEFAULT_MODEL`.
- **When it is set**, `GET /llm/models` marks exactly those models
  available, and its `default` is `STRUT_DEFAULT_MODEL`.
- **The list covers every model aieo knows**, each with its context
  window, plus any listed name aieo has no row for. Stadeum's admin page
  and Jamie's picker read this one route. A model has a `pricing` only
  where its own rate is known (Maple, Numes); the rest come from bifrost's
  datasheet once aieo moves in (ruling 7).
- **When it is unset**, today's key check applies, on Peel and on
  swarms.

**Strut never asks the gateway.**
- It holds no admin credentials.
- The list is the org's and one for everyone, so the host can tell strut
  once.
- The gateway still enforces the list: strut only shows it.

**Jamie and other apps.** Jamie is a strut app, so stadeum never draws
its picker (rule 2). It sees the org list through strut:
- **Jamie's picker** calls the `llm/models` step, which its manifest
  grants (`strut src/apps/jamie/app.yaml:16`). That step returns the
  same list as `GET /llm/models`.
- **Jamie keeps only `available` models** (`Composer.tsx:197`). With
  `STRUT_MODELS` set, those are exactly the org's list.
- **"Default" sends no `params.model`**, so the turn runs on the org
  default.
- **Jamie shows the whole list.** It is the person's own assistant, and
  the list is what the admin allowed.
- **An app that wants fewer filters the same answer in its own code**,
  or its workflow pins a model. Neither strut nor stadeum keeps a list
  per app.
- **An app cannot widen the list.** The gateway refuses any model that
  is not on it, whatever the app sends.

**Known limit.** Both settings sit in strut's deployment secret store,
which anyone signed in can write. Editing them changes what Jamie shows,
not what the gateway lets through, and stadeum's next reconcile puts
them back.

## A grant's key

A machine outside the box that strut grants model calls, such as a pod's
apps (stakwork/pods `PLAN.md` §3.2), never gets a provider's key. It
gets a virtual key of its own on the person's budget, and calls the
gateway's public route with it.

- **Strut asks** with its grants key, on the box's network
  (`STRUT_MOTHERSHIP_GRANTS_URL`, `stack/stadeum.yml`):

  ```
  POST http://stadeum-ui:3000/api/mothership/keys
  Authorization: Bearer <STRUT_MOTHERSHIP_GRANTS_TOKEN>
  x-strut-actor: <the person's actor>
  { "name": "job-42", "macaroon": "<narrowed, base64url>", "max_cost_usd": 10, "expires_at": "<ISO 8601>" }
  → 201 { "id": "…", "key": "sk-bf-….<macaroon>", "address": "https://mothership.<HOST>", "expires_at": "…" }
  ```

  `name` is `[A-Za-z0-9._-]{1,64}`. `expires_at` is in the future and at
  most 24 hours away. A refusal is 400 (the request), 401 (the key), 404
  (no such person), 502 (the gateway) or 503 (the gateway's credentials
  unset), with `{ error }`. `DELETE /api/mothership/keys/<id>`, with the
  grants key alone, deletes it: 200, or 404 when it is gone or is not
  a grant's key. Caddy's public site answers `/api/mothership/*` with 404.
  The grants key opens this route and nothing else, and strut's admin key
  does not open it (docs/stack-spec.md, "The box's keys"); a strut from
  before the grants key sends its admin key, which this route takes only
  while `STRUT_MOTHERSHIP_GRANTS_TOKEN` is unset.
- **The key** (`ui/src/lib/mothership/grant-key.ts`) is under the
  person's customer, so their budget pays and their limit still holds.
  It may call the org's models, as their own key may. It has a budget of
  its own, `max_cost_usd`, over a week, so it never refills while it
  lives; the gateway checks it before each call, so the call that crosses
  it is answered and the next is a 402. The gateway refuses the key after
  `expires_at` (403). It is named
  `grant:<name>:<random>`; an actor never holds a `:`, so the delete and
  the sweep touch no person's key. The gateway is the record: stadeum
  keeps nothing.
- **The answer** joins the key and the macaroon with a dot. The gateway
  itself splits `sk-bf-<uuid>.<macaroon>` out of `Authorization: Bearer`,
  `x-api-key` or `x-goog-api-key` into the key's header and `x-macaroon`
  (stakgraph `gateway/wrapper/authsplit.go`, since stakwork/stakgraph#1297,
  in the pinned v0.4.399). Neither half holds a `.`: a virtual key is
  `sk-bf-<uuid>`, a macaroon unpadded base64url, and a Baklava token
  (`docs/mothership-spec.md`, g), which strut sends in the same field, that
  after its `bklv1_`. So an app on a standard SDK needs a base URL and a
  key, nothing more: `OPENAI_BASE_URL` is `<address>/openai/v1`,
  `ANTHROPIC_BASE_URL` `<address>/anthropic`.
- **The route** is `mothership.$HOST` (`stack/caddy/Caddyfile`): bifrost's
  `/openai/*`, `/anthropic/*` and `/genai/*`. Its admin API (`/api/*`)
  stays on the box's network. Its dashboard is served there too, for an
  admin (`docs/mothership-spec.md`, "Opening the gateway's dashboard"); a
  grant's key opens none of it. Caddy cleans a path before it matches, so `..`
  cannot step out of the three. The address is `mothership.` on
  stadeum-ui's own host, from `AUTH_URL`.
- **What bounds the machine** is the key: its budget, its expiry, and
  its deletion when strut releases the grant. Not the macaroon's
  narrowing: a macaroon carries each link's HMAC, so code that holds one
  can drop strut's link and present the person's whole delegation
  (strut's side found it, 2026-11-20). That is worth nothing without a
  virtual key the gateway honours, and the grant's key stops at its
  budget. The gateway does not yet check that a macaroon's user is the
  key's customer (stakgraph `gateway/internal/auth/doc.go`, "out of
  scope"), so a call is billed to the key's customer whoever's macaroon
  rides with it.
- **The sweep.** stadeum-ui's upkeep (every six hours) deletes every
  grant's key past its expiry, in case strut never released it.
- **Checked** by `scripts/mothership-e2e.sh`, section 6, through Caddy on
  the real gateway: the joined key in both headers, billed to the person;
  every other path on the site a 404, `..` included; the key alone a 401;
  its budget a 402, its expiry a 403, its deletion a 401.
- **DNS.** The certificate for `mothership.$HOST` needs that name to
  point at the box, as `$HOST` and `strut.$HOST` do. `scripts/install.sh`
  says so when it doesn't, but starts the box anyway: only grants need
  the name. Until it resolves, Caddy keeps retrying its certificate.

## A provider strut adds

Jamie can set up a provider the gateway lacks from a key a person stored
in strut, once an admin approves (strut `plans/add-model-provider.md`). It
is "Another provider" plus what that form leaves to the admin, in one call
(`ui/src/lib/models/add-provider.ts`):

```
POST http://stadeum-ui:3000/api/mothership/providers
Authorization: Bearer <STRUT_MOTHERSHIP_PROVIDERS_TOKEN>
x-strut-actor: <the admin who approved it>
{ "name": "tinker",
  "address": "https://serving.thinkingmachines.dev/prod/oai/api/v1",
  "key": "<the stored key>",
  "allow": ["thinkingmachines/Inkling-2-Small:peft:262144:serving"] }
→ 201 { "provider": "tinker", "working": true,
        "allowed": ["tinker/thinkingmachines/Inkling-2-Mini:peft:262144:serving",
                    "tinker/thinkingmachines/Inkling-2-Small:peft:262144:serving"] }
```

- **What it does:** the gateway's custom provider and its key, as the
  form adds them; then the models strut's catalog knows for that name and
  the ones in `allow` (the provider's own ids), with any `prices`, by id
  (`{ "input", "output" }`, USD per million tokens), join the saved list; then every person's key,
  strut and the gateway's prices follow (`applyModels`). Until an admin
  has saved a list, models the catalog knows need none, and one it lacks
  makes the list explicit, from what people may use now, as saving the
  page does.
- **The answer:** `working` is the gateway's check of the key (null when
  it made none), with the provider's `reason` when it refused it. The
  provider stays either way, as the form's does. `allowed` is the models
  people may now use from it. Never the key: not in an answer, an error or
  a log. `Cache-Control: no-store`.
- **Refusals,** with `{ error }`: 401 without this route's own key; 400
  without `x-strut-actor`, or for a request it cannot read; 403 unless
  that person is an admin here; 400 for a name the form refuses (a
  built-in, Maple, Numes, any of the gateway's own), an address that is
  not `https://`, has a name or password in it, is an IP address, or is a
  name on a private network (`maple`, `*.internal`), a model id it cannot
  read, a price for a model not in `allow`; 409 for a provider that is
  there already, whose key stays the Models page's to change; 502 (the
  gateway, or strut's catalog) or 503 (the gateway's credentials unset).
- **Narrower than the form,** since an assistant drove the request: the
  form takes a private address, for Maple's proxy, and replaces a key.
- **Its own key,** `STRUT_MOTHERSHIP_PROVIDERS_TOKEN`, with no fallback:
  unset, the route opens for nobody and strut gets no
  `STRUT_MOTHERSHIP_PROVIDERS_URL` (`stack/stadeum.yml`). A box from
  before it gets the key when the installer runs `scripts/init-env.sh`
  again. Caddy's public site answers `/api/mothership/*` with 404.
- **Strut keeps its copy** of the key, which jobs that call the provider
  from their own shell read. Stadeum keeps none: the key is in the
  gateway alone, as a pasted one is.

## Work items

In order, one PR each.

| # | Repo | What | Needs |
| --- | --- | --- | --- |
| 1 | stadeum | The Models page, providers and keys: list, add (the five built-ins, replacing the empty `env.*` slot), Test, delete, all through the gateway's admin API. The provider list becomes what the gateway has, not a fixed five (`types.ts:3`, `constants.ts:23`, `virtual-key.ts:128-139`). The provider-key rows leave `.env.example` and `stadeum.yml`. Bifrost's log retention is set to 60 days on the upkeep pass | — |
| 2 | strut | `STRUT_MODELS`. `/llm/models` lists every model aieo knows, with context windows, and prices where a model has its own rate. The builder chat's default reads `STRUT_DEFAULT_MODEL` (`createStrut.ts:1218`). Jamie drops a remembered pick that is no longer listed. The gateway's "model not allowed" is explained in plain words. Open: stakwork/strut#542 | — |
| 3 | stadeum | Allowed models and the org default: `Org.models` and `Org.defaultModel` (a migration). Each VK's `allowed_models` comes from them. Stadeum pushes `STRUT_MODELS` and `STRUT_DEFAULT_MODEL`, and adds `stack/strut/host-config.json` (`model: null` for job, orchestrator and builder) as `STRUT_HOST_CONFIG` | 2 |
| 4 | strut, with aieo inside | Routed OpenAI-compatible providers (Maple, Numes, any name) on the gateway's `/openai/v1`. `llm.ts` asks the hook for every provider; the `BASE_URL_ENV` special case goes. If aieo has not moved yet, the aieo half lands in stakgraph, with a strut bump | the aieo move |
| 5 | gateway | `PUT /_plugin/pricing` (Bearer), kept on the `bifrost` volume, checked after the config's `model_pricing` and before the datasheet. Tests: a custom provider added through `/api/providers` routes `/openai/v1` with `maple/<id>` and reports usage when streaming. A key that replaced the `env.*` slot, and a custom provider, both survive a restart with the baked `config.json`. Open: stakwork/stakgraph#1844 | — |
| 6 | stadeum | Numes, Maple and Other on the page, each added in two calls (provider, then key). The provider list widened to the gateway's custom providers. The `maple` service in every stack (`stadeum.yml`). Price rows (`PUT /_plugin/pricing`, keyed `<provider>/<id>`) from strut's catalog for Maple and Numes, and from the admin's typed price for Other. `mothership-e2e.sh` gains a fake OpenAI-compatible provider whose calls are billed per person | 3, 4, 5 |

Items 1, 2 and 5 can run at the same time.

**Built so far.** Items 1 and 3 in stakwork/stadeum#7, beside this
plan; item 2 in stakwork/strut#542, item 4 in stakwork/strut#545, item 5
in stakwork/stakgraph#1844 (gateway v0.4.398), all merged; item 6 in the
PR after #7.
- **Item 6**: Maple and Numes on the page, added on their first key;
  "Another provider"; every person's key widened to the gateway's custom
  providers; the price table pushed with the rest (Maple's and Numes'
  rates from strut's catalog, an added provider's model from the price
  the admin types beside it); the `maple` service; the gateway pinned at
  v0.4.398; the gateway e2e's section 5, an OpenAI-compatible provider
  billed to the person and priced from the table.
- **Item 1**: the page, its gateway calls, the 60-day log, and the
  provider keys out of `.env`. The gateway e2e asks bifrost whether it
  holds an Anthropic key instead of reading `.env`.
- **Item 3**: `Org.models` and `Org.defaultModel`; every person's key
  narrowed to the list; `STRUT_MODELS` and `STRUT_DEFAULT_MODEL` written
  to strut; the host config. Strut's settings read falls back to env
  (`capabilities.ts:72-85` at strut 2fe953a), so the compose value of
  `STRUT_DEFAULT_MODEL` holds until stadeum first writes it.
- **On a box**, Jamie shows the org's list once strut's `stable` carries
  #542, and Maple, Numes and added providers are called once it carries
  #545 (strut `bbfcdc0` and later).
- **Checked against the real bifrost** (the local stack, v2.2.2), on an
  empty xAI slot, then restored: a pasted key replaces the slot in place
  (same id and name, now `plain_text`), only a masked preview comes back,
  the check reaches the provider, and a remove leaves `keys: null`.
- **The retention write** also writes out defaults the GET leaves unset
  (`prefer_idp`, `headers`, 3600) and the deprecated mirrors of
  `enforce_auth_on_inference`. That changes no behavior.

## Rulings

Evan, 2026-11-05:

1. **One list of allowed models per org.** Apps may filter it, but may
   not widen it.
2. **Maple's proxy runs in every stack.** It costs little when unused.
3. **Provider keys leave `.env`.** Evan asked for a recommendation, and
   this is it: "Keys come in only through this page" gives the reasons.
4. **The gateway log stays, kept 60 days** on Stadeum.
5. **No Hive swarm calls Maple or Numes directly.** Routing them through
   a gateway stays an option, so strut drops the special case outright.
6. **A new provider's catalog models arrive already allowed.** This was
   the question about Numes' free models "on for everyone by default".
   With one org list, "for everyone" adds nothing: the question was only
   whether they start ticked. Evan did not rule on this; it is the
   plan's default, and flipping it is one line.
7. **Prices and limits come from bifrost's datasheet**, as data, not as
   tables in code. This is ruling 5 of strut's `plans/aieo-in-strut.md`
   (stakwork/strut#540), and it applies once aieo moves into strut.
   - A model priced nowhere keeps its provider's flat rate in strut.
   - Maple's and Numes' tables stay until the datasheet carries them.
   - Stadeum pushes the gateway's price rows for them from those
     tables.
