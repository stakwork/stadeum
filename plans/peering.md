# Other Stadeums: one box working on another

> **Status (2026-11-30): steps 1 to 4 built.** The link for everyone, both
> sides, in stakwork/stadeum#131 (one PR, at Evan's word, in place of
> two); strut's half of a person's own in stakwork/strut#961; Stadeum's
> half on `feature/peering-person-links`. Step 5 is only if chosen. What is
> built follows the proposals under **Open** as written; they are still
> Evan's to overrule.
>
> - **The goal (Evan):** one central Stadeum works on the org's other
>   Stadeums through strut's peers, in place of a developer session with
>   pasted API keys.
> - **Read against:** stadeum `main` @36d3e5c and strut `main` @c4d5b0f8.
> - **Decided** holds only what Evan ruled or approved. Everything else is
>   proposed, with its reason, under **Open**.
> - **Companion to:** `plans/software.md` §2.1 (the connect seam, whose
>   shape this reuses), strut `plans/federation.md` (peers) and
>   `plans/chained-orchestrators.md` §2 and §4 (person tokens, pairing).

## Problem

Strut can already work on another strut. A **peer record** on box A holds
box B's strut address and one token. With a person token for B, A may
read every `GET` on B, launch a workflow B opened to peers (`builder` says
`peer: true`, `orchestrator` says `peer: person`), and control the runs it
launched. B mints that token itself (`POST /peers/tokens { actor, days }`)
and it names the person by B's own actor id, so B bills the right person.

There is no screen for any of it. Stadeum-ui's strut client calls nothing
under `/peers`, and strut's own web UI only reads the list. Today a
developer pastes B's key into A by hand.

## Decided

| # | Question | Ruled |
| --- | --- | --- |
| 1 | Where the screen lives | **Stadeum**, not strut's web UI, which is Evan's debugging UI as strut's developer (Evan, 2026-11-29) |
| 2 | What people see | **The three screens of §2.1 to §2.3** (Evan: "good UX") |
| 3 | Kinds of link | **Both, simply:** a box's link for everyone, and a person's own. Evan: an org could have three Stadeums with "the ops guy setting them up for everyone", where users "just stay on the central one" and never see the other boxes' UI, "but i could also see links by person being useful" |
| 4 | A box's name | **The name it was given at setup** when `STADEUM_ORG_NAME` is blank: the first part of its address (`peel` for peel.stakwork.ai), never the slug `org`. Evan, 2026-11-30, after three linked boxes each called themselves "org": "when we set up the Stadeum, we gave it a name!!! (peel, openlaw, legal-benchmarks, etc...) isnt that the org name?" |

## Design in one paragraph

**Every Stadeum can ask, and every Stadeum can allow.** A person types
another Stadeum's address on their Account page and clicks Connect. Their
box checks that the address is a Stadeum and reads its name, then sends
their browser there, the way Connect GitHub does. On the other box they
sign in with their account there and click Allow. The other box makes a
one-use code and sends the browser back; the asking box trades the code
for a person token, server to server, and puts it in its strut's peer
record. No box registers in advance: the asking box is named by its
origin, and PKCE stands in for a client secret. No token is ever in a URL.
The link is one-way: B allowing A lets A work on B, not B on A.

## 1. What strut has today, checked

All of the background holds, against strut's source:

- **The peer record** (`src/peers.ts`): `{ id, baseUrl, token, label?,
  description?, repos?, ca?, servername? }` in an encrypted `peers.json`,
  written by `PUT /peers/:id` and removed by `DELETE`. `GET /peers` never
  returns a token. One record holds one token, for the whole box.
- **Person tokens** (`src/auth.ts`, "Person tokens"): `POST /peers/tokens
  { actor, days? }`, full scope only (the deployment key, or an admin's
  session). Signed under `STRUT_API_KEY`, else `STRUT_SECRET_KEY`. Sixty
  days by default, at most 365, kept nowhere. One token can't be
  cancelled; rotating the secret cancels every one.
- **What it opens** (`docs/security.md`, "Scope"): a request with a person
  token is `peer:person`. Its actor is the token's, and `x-strut-actor`
  can't change it, so a run A launches on B runs as the person B minted
  the token for, whoever asked on A.

Two things the background left out:

- **A person token does more than read, launch and control.** It may also
  call an app's tools (`POST /mcp`), start or join a voice call, decide
  the proposals it made, change or fork its own conversations, and link or
  remove its places. All as that person on B.
- **Strut can already end one token at once.** A token Peel holds for a
  linked account names that account, and the gate checks on every request
  that the account is still linked (`docs/security.md`, Peel's link;
  `createStrut.ts` before the host check). `account/unlink` ends it with
  the next request. `POST /peers/tokens` can't mint such a token today
  (Open, question 1).

## 2. The screens

Box A is the one asking (`dev.example.com` below); box B is the one that
allows (`team.example.com`).

### 2.1 On A: Account, Other Stadeums

A section on the Account page (`ui/src/app/(app)/me/page.tsx`), below AI
access.

- Label: **Other Stadeums**
- A field labelled **Address**, placeholder `team.example.com`
- For an admin, a checkbox: **For everyone here**, unticked: a link is
  the person's own unless an admin makes it everyone's
- A button: **Connect**

What it says when it can't go on, under the field:

- **No Stadeum at team.example.com.** (with the address typed)
- **That's this Stadeum.**
- **Already connected.** (a link of that kind: a person's own beside the
  box's is fine)
- **Only an admin can connect for everyone.**

### 2.2 On B: Allow

A page of its own on B, `/allow`. A signed-out person signs in first and
comes back to it, as with the connect seam's confirm page.

- Above the title, as the confirm page has it: **Example Team ·
  team.example.com** (B's name and host)
- Title: **Let dev.example.com work here as you?**
- Three lines: **Read what is here** · **Ask the assistant** · **Start
  builds**
- For a box's link, one more line: **Everyone on dev.example.com will
  work here as you.**
- Buttons: **Allow** and **Cancel**
- Under them, proposed: **Signed in as** and the person's email, since
  everything A does there is billed to this account.

When it can't be allowed:

- A member, while only admins may allow: **Only an admin can allow
  this.** and **Back**
- A request that doesn't check out: **This link isn't valid.** and no
  button, since its way back can't be trusted.

### 2.3 On A: the link

Back on A, the section lists each link: B's name, its address, and
**Remove**, with the line **For everyone here** or **Just you** and the
hint **Ask for it as @team**. Everyone on A sees the box's links,
so they know what to ask for; only an admin removes one. A person's own
links are theirs alone, to see and to remove.

### 2.4 On B: what you allowed (proposed)

Not one of the three approved screens, but Remove on B needs a place.
The same section on B's Account page lists each box working there as
the person: **dev.example.com**, **Works here as you** (for a box's link,
**Everyone there works here as you**), **Remove** (Open, proposal 8).

## 3. The flow

### 3.1 Step by step

1. **Connect, on A.** The form posts from A's own page, as the seam's
   Continue does. A's stadeum-ui reads `https://team.example.com/.well-known/stadeum`
   (§3.3) for B's name. Then it signs a state, as the seam's
   `signState` does: the address, the person's actor, whether it is for
   everyone, a nonce and the time, good for an hour. From the nonce it
   derives the PKCE verifier, an HMAC under the state's key, so A keeps
   nothing yet and the verifier never leaves A. It sends the browser to
   B's `/allow` with:
   - `client_id=https://dev.example.com` (A's origin)
   - `redirect_uri=https://dev.example.com/api/stadeums/callback`
   - `state`, `code_challenge` (S256), and `for=everyone` for a box's
     link.
2. **Allow, on B.** B's page checks the request: `client_id` an https
   origin that is not B's own, `redirect_uri` on that same origin at that
   path, a challenge. It shows §2.2. **Allow** posts from B's own origin.
   B makes a random code, good once and for a minute, and keeps its hash
   with what it was made for (A's origin, the redirect, the challenge,
   the person's actor, the kind). It sends the browser to the redirect
   with `code` and `state`. **Cancel** sends it back with
   `error=access_denied`, and A shows its Account page again.
3. **The exchange, A to B.** A's callback checks the state (this box's,
   this person's, within the hour), then posts to B's
   `/api/stadeums/token` with the code, `client_id`, `redirect_uri` and
   the verifier. B checks each against what it kept and that the
   verifier hashes to the challenge, spends the code, and mints a person
   token through its own strut (`POST /peers/tokens`, as the person who
   allowed). It answers `{ access_token, expires_in, refresh_token, name,
   strut }`: the token, a credential to renew it, B's name and B's strut
   address.
4. **Into A's strut.** A picks the peer id from the address the person
   typed, the first part of its host (`team`; numbered if taken), not
   from B's name: the host is what the exchange proves, and names repeat
   (Open, proposal 10). It writes `PUT /peers/:id { baseUrl, token, label,
   description }` to its own strut, the label B's name and the
   description `The Stadeum at team.example.com`, so the assistant
   matches either. It keeps the link (§3.4) and shows the Account page.
   A link whose id doesn't follow its address (one named after its box,
   as the first were) moves at the next hourly renewal: strut has no
   rename, so its token goes into a record at the new id and out of the
   old one, which goes with the last link on it.
5. **Renewal.** Tokens last a day (Open, proposal 5). A's upkeep loop
   (`ui/src/instrumentation-node.ts`) renews each one with half its life
   left: `grant_type=refresh_token` to the same route. B mints a fresh
   token while the grant stands, and its answer carries B's name and
   strut address again, so a box that moved is followed. An
   `invalid_grant` means B removed it: A deletes the peer record and the
   link. Any other failure is retried the next hour.
6. **Remove, on A.** A deletes the peer record, tells B
   (`POST /api/stadeums/revoke` with the renewal credential, best effort),
   and deletes the link. On B, **Remove** deletes the grant (§6.5).

Each stadeum-ui talks only to its own strut and to the other box's
stadeum-ui. A never calls B's strut; A's strut does, with the token.

### 3.2 What it takes from the connect seam, and what it can't

It takes the seam's rules and most of its code: a connect is always a
click on the box's own page (`fromTheBox`), the state signed and checked
the same way, the confirm page that can't be framed, the refusal page and
no-referrer redirects, and no code or token kept or logged beyond what
the exchange needs.

It can't take the rest:

- **The provider is typed, not a table entry.** The seam's rule is that a
  token URL is never a package's. Here it is never anyone's: always
  `https://<address>/api/stadeums/token`, at the address the person typed
  and then saw on B's page.
- **No client is registered.** There is no client id or secret to put in
  `.env`. The asking box is its origin, and PKCE proves the exchange
  comes from the box that started it.
- **No bounce.** Providers fix their callbacks at registration, so hosted
  boxes' callbacks go through `auth.stakwork.ai`. B checks a redirect
  against the asking origin itself, so the callback is A's own.
- **Every Stadeum is also a provider.** B's side is new: the Allow page,
  the token and revoke routes, and the grants.
- **The token goes into a peer record,** not an actor secret
  (`pushActorSecret`), and A's upkeep loop renews it. Strut refreshes an
  actor secret when a step reads it, through the seam's refresh route;
  a peer record has nothing like that, and needs nothing.

### 3.3 How A learns B's name and strut address

`GET /.well-known/stadeum` on every Stadeum, public: `{ name, strut }`,
the org's name (`STADEUM_ORG_NAME`, already on its sign-in page, else
the first part of its address: Decided 4) and its
strut's public URL. It is stadeum-ui's, so strut needs nothing for it. A
reads it before sending anyone to B, so a typo fails on A's own page.

### 3.4 What each side keeps

| | A, the asking box | B, the box that allows |
| --- | --- | --- |
| stadeum-ui's database | **A link:** B's address, name and peer id, the kind, who connected, the renewal credential (encrypted under `STADEUM_ENCRYPTION_KEY`) and when the token ends | **A grant:** A's origin, who allowed, the kind, the renewal credential's hash, when it was made and last renewed; for a minute, a code's hash and its challenge |
| strut | The peer record, with the token | Nothing new: a person token is signed, not kept |
| the browser | A state and a one-use code, in URLs | the same |

Both are in the backup, as `stadeum.db` and strut's data are. A restored
A goes on renewing.

## 4. Two kinds of link

- **The box's link (shared).** An admin connects once with **For
  everyone here**. The token goes in the peer record, so everyone on A
  uses it, and on B everything runs as the account that allowed it. This
  is strut as it is: one record, one token, no change.
- **A person's own link (personal).** A person connects their own account
  on B and is themselves there: B bills them, binds their secrets and
  shows their conversations to them.
- **The one rule that joins them:** when a run reaches another Stadeum,
  strut uses the person's own link if they have one, else the box's. Both
  kinds of link to one box share one peer id, `@team`, so a
  person asks for it the same way either way.

**Order:** the box's link first (steps 1 and 2), with no strut change.
Then strut's lookup (step 3), then personal links (step 4).

## 5. What strut needs

Only for personal links. Strut's design for it goes in a strut plan.

1. **A person's token on a peer record,** beside the box's, and a record
   with no box token: a person may link a box nobody linked for
   everyone. Today `checkPeer` requires a token. A person's token is as
   unreadable as the box's.
2. **The lookup:** a run's `peers` capability bound to its principal, as
   `bindPrincipal` binds `remote` (`forPrincipal`, strut `src/runner.ts`
   and `src/remote.ts`): the person's token if they have one, else the
   box's. With neither, the peer isn't there for that person
   (`strut/list-peers` leaves it out, a fetch is `peer_unknown`). The
   read-through and `/peers/:id/mcp` do the same with the request's
   actor.
3. **Only if chosen** (Open, question 1): a person token the allowing box
   can end at once, minted for a grant the way Peel's is for an account.

Nothing else. Minting is `POST /peers/tokens` as it is; B's name and
strut address are stadeum-ui's (§3.3).

## 6. Safety

1. **What the Allow page shows.** Which box asks, by its host; which box
   and which account you are on; what it may do; and, for a box's link,
   that everyone on the asking box will be you. A person token may do
   more than the three lines say (§1): Open, question 2.
2. **Naming the asking box with no registration.** By its origin, the
   `client_id`. B sends the code only to a redirect on that origin, so
   only that origin receives it, and with PKCE only the server that made
   the challenge can trade it. The host is what is proved, so the page
   shows the host, not a name the asking box gives itself.
3. **Why the token never rides in a URL.** The browser carries a code
   that works once, for a minute, and only with the verifier, which never
   leaves A's server. The token comes back in the answer to A's own
   request to B. Neither box logs a code or a token.
4. **Who may allow.** At first, only an admin of B (Open, proposal 4).
   On A, anyone may connect their own account; only an admin connects for
   everyone.
5. **Remove, on each side, and how fast.**
   - **On A** (the person, an admin for a box's link, or a member's
     removal from A): A's strut drops the token at once, and A tells B,
     which drops the grant at once.
   - **On B** (the person, or their removal from B): the grant goes at
     once, and no new token is minted. The token A holds works until it
     ends, within a day, and A's next renewal is refused. Removing a
     person from B also deletes their delegation, so their model calls
     there stop at once.
   - **Everything at once:** rotating B's `STRUT_API_KEY` ends every
     person token B ever minted.
6. **Addresses.** A reads only `https://` at a public name (plain `http`
   on `*.localhost` in local mode), follows no redirect, and reads a
   small JSON document of one shape. The strut address B answers must be
   `https://`, at B's host or under it (`strut.team.example.com`).
   Otherwise a typed address, or a dishonest B, could point A's
   stadeum-ui or A's strut at a service on A's own network.
7. **The token in A's strut.** Strut's container runs agents' shell
   commands (rule 4), so an agent on A could use the token: it could act
   on B as the person who allowed it. Accepted, as each person's GitHub
   token is, with Remove on either side. B can't tell a box's link from
   a person's: it shows what A says, and whoever runs A could use any
   token in its strut. Allowing a box is trusting whoever runs it. On B,
   a person token never reaches a write strut keeps for the deployment
   key (`POST /peers/tokens`, settings, secrets): the gate refuses a
   `peer:person`.

## 7. What changes elsewhere, when built

- `AGENTS.md`: stadeum-ui's row owns the links to other Stadeums; rule 2
  lists the Allow page among stadeum's own pages; rule 4 gains §6.7's
  accepted risk; rule 6's database holds the links and grants.
- `docs/stack-spec.md`: stadeum-ui's routes, and `/.well-known/stadeum`
  on the public site.
- `npm run fake-stack`: the fake strut answers `PUT`, `DELETE` and `GET
  /peers` and `POST /peers/tokens`.

No new container, setting or secret.

## Open

### Proposed, not ruled

| # | Proposal | Why |
| --- | --- | --- |
| 1 | **The flow of §3:** Connect GitHub's redirect, every Stadeum both sides, no registration, the origin as the name, PKCE in place of a secret, a code in the URL and never the token, one-way | Proposed to Evan, not objected to. Each box stands alone (rule 9): nothing central to run or register with |
| 2 | **A box's link works on B as the account that allowed it** | It is what strut does today with one token. Evan didn't answer this question directly; he said "just go ahead and start the plan" |
| 3 | **The box's link first** | It needs no strut change, and it is Evan's "ops guy" case |
| 4 | **Only an admin of B may allow, at first** | A person token reads every `GET` on B (§1), more than a member's own session opens (a member's opens the apps alone) |
| 5 | **One-day tokens, renewed through the exchange, as Google's are** | Removal on B then takes effect within a day with no strut change. It follows strut's own pairing plan: short peer tokens renewed daily, so revoking stops the renewal and the tokens age out (strut `plans/chained-orchestrators.md` §4) |
| 6 | **A box's link connected with an account made for it** | All the spending on B lands on that account's cap, and its name in B's records says what it is |
| 7 | **With a box's link, B doesn't know who on A asked** | B sees the account that allowed it. Who asked is only on A, in the job that started the work |
| 8 | **B lists what a person allowed, with Remove** (§2.4) | Remove on B needs a place. Not one of the three approved screens |
| 9 | **For everyone here starts unticked** | The box's link makes everyone on A work on B as the account that allowed it, the larger grant, so it is the one an admin ticks on purpose |
| 10 | **The peer id from B's address, not its name** (§3.1, step 4), with the address in the record's `description` | The host is what the exchange proves (§6.2), and is B's own: names repeat, as an org's boxes share its name and every box left unnamed was once `org` |

### Questions

1. **Remove at once.** Strut already ends a Peel token the moment its
   account is unlinked (§1). If `POST /peers/tokens` could mint a token
   tied to B's grant, B's Remove would end it with the next request, and
   tokens could live longer. That is a strut change. Worth it now, or
   after a day's delay proves too slow?
2. **The three lines.** A person token may also use B's apps, start a
   voice call there, decide its own proposals and change its own
   conversations. Add a line ("Use its apps")? Narrow what a peering
   token opens in strut instead?
3. **Members allowing.** When may a member of B allow? It needs a person
   token that opens no more than the member's own session, which is a
   strut change.
4. **The peer id.** From B's address, numbered when two share one. May
   a person rename it?
5. **What A's assistant is told about B.** The record's `description` and
   `repos` help a model choose a peer. B could publish a sentence in
   `/.well-known/stadeum`; at first, its name (the label) and its address
   (the description).
6. **A box whose address changes.** Renewal follows a new strut address,
   but not a new stadeum address. Is reconnecting enough?

### Later

- **The central box carrying its members and their caps to the other
  boxes,** so everyone is themselves everywhere without visiting them. A
  note only: not in this plan.

## Steps

Each is its own PR against its repo's `main`, never stacked.

0. This plan.

Steps 1 and 2 are built, together, in stakwork/stadeum#131; step 3 in
stakwork/strut#961; step 4 on `feature/peering-person-links`.

1. **Stadeum, the side that allows:** `/.well-known/stadeum`, the Allow
   page, `POST /api/stadeums/token` and `/revoke`, the grants (a Prisma
   migration), what a person allowed on the Account page (§2.4),
   `POST /peers/tokens` in the strut client and the fake strut, and
   removing a person's grants with the person. Needs nothing from strut.
2. **Stadeum, the side that asks, for a box's link:** the Account
   section for admins, the callback, the links (a Prisma migration),
   renewal in the upkeep loop, Remove, `/peers` in the strut client and
   the fake strut, §7's `AGENTS.md` and `docs/stack-spec.md`. After step
   1 is merged: a box asks only a box that allows.
3. **Strut:** a person's token on a peer record, and the lookup (§5,
   items 1 and 2), with its own plan.
4. **Stadeum, a person's own link:** the section for everyone, **For
   everyone here** for an admin, the person's token pushed with step 3's
   call, and a member's links removed with them. Built on
   `feature/peering-person-links`, on strut's calls (stakwork/strut#961,
   `plans/peer-person-links.md` §2):
   - **Connect and renewal:** `PUT /peers/:id/people/:actor { token }`;
     when strut has no record, `PUT /peers/:id { baseUrl, label }` first,
     with no token. Every `PUT /peers/:id` for the box's link carries its
     token: one sent without drops it.
   - **Remove:** a person's own is `DELETE /peers/:id/people/:actor`; the
     box's is `PUT /peers/:id { baseUrl, label }` with no token while
     anyone keeps their own; the last link of either kind is
     `DELETE /peers/:id`, which drops every person's token with the
     record.
   - **On B,** a new grant replaces an older one only for the box's link,
     which A has one of. A person's own are each their own grant: B can't
     tell the people on A apart, and one person's link must not end
     another's.
5. **Only if chosen:** Remove at once (question 1), in strut, then here.
