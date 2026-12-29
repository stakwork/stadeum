# Gmail: a person's mail, for Jamie and for their own workflows

> **Status (2026-11-24): proposed, and being built.** Items 1 to 7 are
> merged (stakwork/strut#867, stakwork/stadeum#107, stakwork/strut#871,
> stakwork/strut-gmail#1, #2, #3 and #5), and so are `reply`'s schedule
> and cap (stakwork/strut-gmail#4), strut's cost cap (stakwork/strut#874)
> and its fence fix (stakwork/strut#880, §7). Item 8, the last of the
> package, is built and going up for review. Nothing merged since the
> morning of 2026-11-24 is on a box yet: strut's `stable` holds neither
> #871, #874 nor #880, stadeum's holds no Google in the seam (#107), and
> the package has no `stable` yet (§11).
> Revised 2026-11-23:
> after rulings 5 to 7, building blocks in place of one feature; after a
> mock-up of the app, rulings 8 and 9; and rulings 10 to 12, on whose
> Google app, strut holding a person's token, and the runs a check makes.
> Ruling 14, on mail that went to several people, is from 2026-11-24.
>
> - **The goal (Evan, 2026-11-23):** "letting Jamie send and receive email
>   as you". Three uses came up: "help me respond to things", email as a
>   way to reach Jamie ("i can send an email and get a pod link, pr etc
>   back"), and a person's own workflows on their mail.
> - **Read against:** stadeum `main` @8f734a7, strut `main` @07101d4b, and
>   Google's documentation as it read on 2026-11-23. §13 lists what was
>   checked and what was not.
> - **The Rulings** are Evan's. **The decisions in §10** are this plan's
>   defaults; Evan may overrule them.
> - **Companion to:**
>   - `plans/software.md` §2, the connect seam, built for GitHub, with a
>     Google row and a refresh route planned; and §5 item 8, secrets that
>     refresh themselves;
>   - strut `plans/support-ai.md`: Support's reply turn, the shape the
>     reply workflow copies;
>   - `plans/jamie-in-slack.md`: the other integration planned through
>     the seam.

## Rulings (2026-11-23)

| # | Question | Ruled |
| --- | --- | --- |
| 1 | What it is for first | **"Help me respond to things."** |
| 2 | The reply's shape | **Support's reply turn** (strut `plans/support-ai.md`). Mail arrives, a run gathers what it may read, an agent with no tool that writes answers, and a step keeps a draft or sends |
| 3 | Sending without a click | **Wanted**, as Support's `auto` |
| 4 | Where the logic lives | **In Concept pages, not in workflow YAML.** "That is the generic solution" |
| 5 | One feature, or several | **Building blocks.** Mail steps any workflow can use, and ready-made workflows built from them. Asked: "how can we support all these without building a lot?" |
| 6 | Whose mailbox | **Each person's own,** as their GitHub token is theirs. Never one for the box |
| 7 | A team address | **Later.** "Just make sure its generic enough for now" (§6) |
| 8 | Who may get a reply without a click | **The person picks one of three:** Draft, Send to people I've written to, Send to anyone. Sending only to people the person has written to was "too strict" as the one rule |
| 9 | A person's own instructions | **A text box in the app,** kept for each person by the package and read into their replies. It moves to a page of the person's own when strut has one |
| 10 | Whose Google app | **Both, "just as easily".** A shared app, so a person can "just connect and go", and a box's own, on the same two settings (§3) |
| 11 | Strut holding each person's Google token | **Accepted,** as GitHub's was, with the person's or their Google admin's revocation (§9) |
| 12 | The runs a look every five minutes makes | **Kept, with their logs dropped after a day.** Old run summaries piling up is strut's to fix (§7) |
| 13 | A message whose Reply-To is not its sender | **Always a draft.** Found while building Send, and kept (§4.3) |
| 14 | Mail that went to several people | **"Let it send,"** as any other mail is, under the person's choice. The reply goes to its sender alone (§4.3) |

How a person connects was decided before: the connect seam
(`plans/software.md`, Decided row 4).

## Design in one paragraph

A person connects Google on the box, through the connect seam, and their
token goes to strut as their own, beside their GitHub token. A strut
package, `stadeum/gmail`, ships **mail steps** that any workflow on the
box may use, as whoever runs it: new mail since the last look, read,
search, draft, send. It ships two **ready-made workflows** built from
them. `reply` answers a person's mail, as a draft in Gmail or sent, in
the shape of Support's reply turn. `ask` takes mail a person sends to
themselves to Jamie as a job, and answers in the thread with its links. A
person's own workflow is a third, built the same way. **There is no rules
engine:** strut already runs a workflow on a schedule and hands it where
the last run stopped. How to answer is in Concept pages, with each
person's own instructions beside them. Stadeum gains a
Google row and a refresh route. Strut gains secrets that refresh and a
schedule that runs for each person. Neither learns what an email is.

## 1. What is already built

| Gmail needs | Built |
| --- | --- |
| A person connecting a provider | The seam: `/api/connect/:provider`, the confirm page, the callback, the provider table (`ui/src/lib/connect.ts`), with GitHub's entry alone |
| The callback through the bounce | `ui/src/lib/signin-bounce.ts` carries `/api/connect/<provider>/callback` for any provider |
| A token that is the person's | `PUT /actors/:actor/secrets/:name`. A run reads its person's value first (strut `src/actor-secrets.ts`) |
| A package's steps managing the secret it provides | `provides.secrets` and `secrets.own` (strut#789, #790): "Connected as", Disconnect |
| A workflow on a schedule, handed where its last run stopped | Automations, and `last` in a fire's input (strut `docs/automations.md`, "Dynamic inputs"). A person's own runs as them today |
| A package's workflow on a schedule | `schedules:` (strut#791). It fires once, as the workflow's owner (§7) |
| An agent with no built-in tools | `toolFilter: ["none"]` in a workflow's YAML (strut `src/workflows/browser-captcha.yaml`, `orchestrator.yaml`) |
| A page in a prompt | `context/concept` (strut `src/steps/lib/context/concept.ts`) |
| A page a box edited, kept at a release | strut `src/packages/install.ts`: an edited Concept is left as it is |
| An app's own SQLite, with migrations | strut `docs/apps.md`, "An app's own SQLite" |
| The job agent's tools from a package, and the ones that ask first | `job.tools` and `job.approve` (strut `src/packages/format.ts`) |
| Following a package from its repository | The Packages page's From a repository (`plans/software.md` §4) |

**Not built:**

- secrets that refresh themselves (`plans/software.md` §5 item 8), and the
  seam's refresh route. A Google token lasts about an hour, so both come
  first;
- a schedule that runs for each person (§7).

## 2. Connecting Google: the seam's row

One entry in the provider table, as `plans/software.md` §2.1 planned it:

```ts
google: () => ({
  name: "Google",
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  scopes: [
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.compose",
  ],
  params: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
  secrets: { GOOGLE_TOKEN: ["access_token"] },
  refresh: true, // new: its access tokens expire
}),
```

- **Two scopes.** `gmail.readonly` reads mail and the person's address.
  `gmail.compose` makes drafts and sends. Google has no scope for drafts
  alone.
- **`prompt=consent`** on every connect, so Google sends a refresh token
  each time and not only the first.
- **One `GOOGLE_TOKEN` for every Google package.** With
  `include_granted_scopes`, a later package's connect adds its scopes to
  the same grant. So Disconnect ends the whole grant, for every Google
  package at once.
- **The callback's new step.** For an entry with `refresh`, it hands strut
  the access token with its expiry and the refresh token. Today it hands
  a plain value (`keep`, `ui/src/lib/connect.ts`).
- **The refresh route,** `POST /api/connect/:provider/refresh`, exactly as
  `plans/software.md` §2.1 describes it. Strut alone calls it, with
  `CONNECT_TOKEN`. It keeps and logs nothing.
- **A fake Google** in `npm run fake-stack`, as GitHub has: authorize, the
  token URL, a refresh.

Settings, all for stadeum-ui alone: `CONNECT_GOOGLE_CLIENT_ID` and
`CONNECT_GOOGLE_CLIENT_SECRET`. `CONNECT_TOKEN` is shared with strut,
which also gets `CONNECT_URL`.

## 3. Whose Google app

**Either, just as easily** (ruling 10). The seam reads one client id and
secret from the box's settings and doesn't know whose they are. A person
clicks **Connect Google** in both cases.

| | A shared app, Stakwork's | The box's own app |
| --- | --- | --- |
| What the admin does | Nothing | Makes the app in the company's Google Cloud project, once, in about ten minutes |
| Who can connect | Anyone with a Google account, gmail.com too | The company's Google Workspace accounts |
| What it needs first | Google's review | Nothing |
| Who gives the box its two settings | Fleet, as it gives GitHub's | The admin, on the Google page |
| Whose name Google's consent page shows | Stakwork's app | The company's own |

**The shared app is the goal:** connect and go. What Google's pages say
about it (2026-11-23):

- **Both scopes are restricted.** A public app that asks for one must
  pass Google's verification. One that keeps the data on a server must
  also pass a security assessment by an outside assessor, again at least
  every 12 months.
- **Until it is verified,** it shows a warning page and is held to 100
  people in all. In testing, each person's grant also ends after seven
  days.

The review is slow, so it starts now (§11 item 9).

**The box's own app is how a box starts before that,** and what a
self-hosted box uses for good: Stakwork's secret stays on Stakwork's
machines (`plans/software.md` §8). Google exempts an Internal app from
the review: one owned by a Google Workspace organisation and offered
only to its own people. The admin:

1. makes a project and turns on the Gmail API;
2. sets the consent screen's audience to Internal;
3. makes a web OAuth client with the redirect URI the Google page shows:
   the box's own, or a redirect address on the company's domain that
   forwards to the box (never the bounce's);
4. gives the box the client id and secret on that page
   (`docs/stack-spec.md`, "The box's own Google app").

An app Google already verified for the company's domain, Internal or not,
works the same way through a redirect address on that domain.

**Neither is a way for mail to leave the box.** With either app the box
talks to Google itself and keeps its own people's tokens. Nothing passes
through Stakwork.

**It is never the sign-in's Google client** (`AUTH_GOOGLE_*`). Restricted
scopes on it would put every box's sign-in behind Google's review.

## 4. The package: `stadeum/gmail`

A public repository, `stakwork/strut-gmail`, with a `stable` branch a box
follows, as the other packages are (`plans/software.md`, Decided row 19).

```yaml
# strut.yaml
package: stadeum/gmail
version: 0.1.0
requires:
  optional: [GOOGLE_TOKEN]
provides:
  secrets: [GOOGLE_TOKEN]
job:
  tools: [search, read, draft, send]
  approve: [send]
schedules:
  - workflow: reply
    trigger: { every: interval, minutes: 5 }
    each: GOOGLE_TOKEN   # new (§7): once for each person who holds it, as them
  - workflow: ask
    trigger: { every: interval, minutes: 5 }
    each: GOOGLE_TOKEN
maxRunCostUsd:           # new (§7): the most one run may spend, in dollars
  reply: 1
```

```
steps/       me, disconnect, new, read, search, draft, send, context, answer
workflows/   reply.yaml, ask.yaml
concepts/    Mail Replies.md, Email.md
apps/gmail/  the app and its SQLite
```

### 4.1 The mail steps

Ordinary steps. Any workflow on the box may use them, and each call acts
on the mailbox of whoever the run is for.

| Step | What it does |
| --- | --- |
| `new { search, since? }` | Mail that matches a Gmail search and came after `since`, oldest first, with where it stopped. With no `since` it returns no mail, only where to start, so a first run never takes a backlog |
| `read { thread }` | A thread's messages |
| `search { query }` | Mail that matches, newest first |
| `draft { thread?, to?, subject?, text }` | A draft, in a thread or new |
| `send { thread?, to?, subject?, text }` | The same, sent |

A message comes as its id, its thread, who it is from and to, its
subject, date and text, the names of its attachments, and two facts the
step works out:

- **`mine`:** this mailbox sent it;
- **`machine`:** a list or a machine sent it. It has a `List-Id` or
  `List-Unsubscribe` header, `Auto-Submitted` other than `no`,
  `Precedence` of `bulk`, `list` or `junk`, or a sender such as
  `no-reply` or `mailer-daemon`.

**A person's own workflow** starts with `new`, on a schedule of their
own, with `since` taken from where its last run stopped. Then it does
whatever its steps say. It runs as its owner, with their token. Strut
needs nothing new for this.

### 4.2 Ready-made: `reply`

Support's `support-reply`, with Gmail's names. It runs for each connected
person, as them, on their own spending cap, with `maxRunCostUsd: 1`. Its
runs' logs are dropped after a day (`retain`, ruling 12).

1. **`new`,** with the person's search: `in:inbox category:primary to:me`
   unless they changed it. Mail marked `machine` is dropped. No search
   and no page loosens that.
2. For each message, **`context`** stands down when the person has
   answered in the thread, or the thread has a newer message. Otherwise it
   gathers:
   - the thread;
   - the last 20 messages between the person and the sender, so the
     reply sounds like the person and knows what was said;
   - `Mail Replies` and every page under it, then the person's own
     instructions (§5);
   - whether the person has written to this sender before.

   When the mail went to more people than the person, it gathers the
   thread alone.
3. **`agent`,** with `toolFilter: ["none"]`, no `agentTools`, `mcp: false`,
   no session, and a schema of `{ reply?, handoff? }`. Its prompt is the
   pages, then the person's instructions, then the mail, marked as
   someone else's words. The YAML holds no instructions of its own.
4. **`answer`** stands down as step 2 does. Otherwise:
   - **Draft:** it leaves a draft in Gmail, in the thread, in place of
     one it left there before. The person edits and sends it in Gmail.
   - **Either Send choice:** it sends the reply when §4.3 allows it, and
     leaves a draft when it doesn't.
   - **A handoff:** nothing is sent. The thread is listed under Needs
     you with the reason, with the draft if the model wrote one.
   - **Neither:** nothing. Most mail needs no reply.

**The recipient is the step's.** A reply goes to whoever sent the
message, or to its `Reply-To`. The model never names anyone, and it
attaches nothing. `answer` records what it did with each message, so it
never acts on one twice.

### 4.3 Sending without a click

The person picks one of three (ruling 8):

| Choice | A reply is sent to |
| --- | --- |
| Draft | Nobody. Every reply is a draft |
| Send to people I've written to | A sender the person has written to before. Anyone else gets a draft |
| Send to anyone | Any sender |

Under both Send choices `answer` still leaves a draft, and sends nothing,
when any of these holds. They are in the step, and no page or
instruction changes them:

1. three replies have already gone out this way in the thread since the
   person last wrote in it themselves;
2. the model handed the mail off;
3. the message's `Reply-To` points somewhere other than its sender.
   Someone could forge the From of a person the mailbox writes to and
   set a Reply-To of their own, and so be sent a reply written from the
   real person's mail. `context` reads the thread alone for such a
   message. Found while building, and kept (ruling 13).

Mail that went to more people than the person is not on that list
(ruling 14). Its reply is sent as any other is, under the person's
choice, and goes to its sender alone, never to all: the others on the
thread don't get it. It is written from the thread alone (§4.2), which
everyone on it has seen. A reply to all is not built (§12).

Mail from a list or a machine never gets this far (§4.2). "Written to
before" counts the person's own sent mail, never a reply sent for them.

What makes sending safe is §4.2's reading rule: **a reply is written from
what its recipient has already seen, and from what the box and the person
wrote for replies.** So the worst a planted email can do is get a wrong
reply sent to its own sender. A stranger has no earlier mail with the
person, so their reply is written from their own message alone.

What **Send to anyone** gives up is that a stranger gets an answer in the
person's name before the person sees it. The pages say what to hand off
(money, a contract, a date the person hasn't given), and that part is
guidance, not a wall.

### 4.4 Ready-made: `ask`

Email as a way to reach Jamie.

1. The person sends mail to themselves, at their own address with
   `+jamie` in it.
2. **`new`** finds it. The workflow goes on only for mail marked `mine`:
   the mailbox itself sent it, so it is the person's own words. Mail
   anyone else sends to that address starts nothing.
3. It runs a job with the mail as its brief, as the person, so with
   their GitHub token and their pods.
4. On its next look after the job ends, **`send`** answers in the thread
   with the job's reply and its links: a pull request, a pod. Strut has
   no way to tell a package's workflow that a job ended, so `ask` looks
   at the jobs it started each time it runs. An answer can be up to five
   minutes late (§12).

A reply the person sends in that thread continues the same job.

It is off until the person turns it on (§10 decision 5). The package's
schedule runs `ask` for everyone who has connected, so a run for a person
with it off does nothing: no call to Gmail and no job.

`ask` ships no cost cap, as built. Its own run calls no model, and the
job it starts is strut's `job` workflow in runs of its own, so a cap on
`ask` would count nothing. What a job may spend is the box's cap on
`job`, a budget the person gives it, and the person's own spending cap.

### 4.5 Asked in a chat

The package grants the job agent `search`, `read`, `draft` and `send`,
with `send` in `job.approve`, so a send is a proposal the person accepts.
A page under `Job`, `Email`, says how to use them. "Tell Bob Tuesday
works" is then a job, as any work Jamie starts.

### 4.6 The app, Gmail

Every person's own, one page, as mocked up on 2026-11-23. It is small,
because the drafts are in Gmail.

- **Before connecting:** one button, **Connect Google**, a link to the
  seam with the two scopes.
- **At the top, once connected:** the person's address, read from Gmail
  with their own token, and **Disconnect**, which revokes the grant at
  Google and deletes the secret.
- **Replies,** a switch, with one line under it saying what it does. On,
  it shows:
  - the choice of §4.3, a dropdown, with a few words beside it that
    change with the choice;
  - how many drafts are waiting, with a link that opens Gmail's drafts;
  - **Your instructions,** a text box that saves as the person types
    (ruling 9). Beside its label a link, **Shared instructions**, opens
    the `Mail Replies` page;
  - **Mail to answer,** the search.
- **Email Jamie,** a switch. On, it shows the address to write to.
- **Needs you:** the threads handed to the person, each with the sender,
  the subject and the reason.
- **Sent for you:** what went out without a click, each with the sender
  and the reply's first line. It is empty for someone who has only used
  Draft (§10 decision 15).

A row in either list opens its thread in Gmail.

Its SQLite keeps each person's choices and instructions, and what
`answer` did with each message. It keeps no mail.

## 5. Where the logic lives

Ruling 4.

| What | Where | Who changes it |
| --- | --- | --- |
| How to answer: tone, length, what to hand off, when to say nothing | The `Mail Replies` page, the package's | A release |
| This box's own rules | Pages the box adds under `Mail Replies` | The box's people, or Jamie when asked |
| A person's own instructions: how they sign off, how short, what they never agree to | A text box in the app, per person | The person |
| Which mail a ready-made workflow takes, and whether it is on | Per person, in the app | The person |
| Draft, or which of the two Send choices | Per person, in the app | The person |
| Anything else a person wants done with their mail | A workflow of their own, from the mail steps | The person, or Jamie when asked |
| The Gmail calls, who a reply goes to, when one may be sent | The steps | A release |
| The order of the steps | `reply.yaml` and `ask.yaml` | A release |

- **A box adds pages; it never edits the package's.** Strut keeps an
  edit, and then that item stops taking releases: an edited page is left
  as it is, and an edited workflow becomes a fork with the release beside
  it (strut `src/packages/install.ts`). A page of the box's own under
  `Mail Replies` loses nothing.
- **What is on these pages, and in a person's instructions, can end up
  in a reply.** They are written for that.
- **A person's instructions come after the shared pages, and win where
  they disagree.** Neither loosens what the steps hold.
- **The text box is the one place instructions sit outside a Concept
  page.** Pages are the box's, and strut has none that is one person's.
  The instructions move there when it does (§12).

## 6. Kept generic

Ruling 7. Three rules hold in every step and workflow of the package:

1. **A mailbox is whoever's token the run has.** No step takes a person
   or an address to act for. None compares the mailbox's address with the
   address the person signs in to the box with. What the package keeps is
   kept by person, never by address.
2. **The steps describe mail and decide nothing.** Who sent it, whether
   this mailbox sent it, whether a machine did: each is a fact on the
   message. What to do about it is a workflow's.
3. **A workflow takes a message and doesn't care what handed it over.**
   Today a schedule does.

A message's shape names nothing of Gmail's but the search text. So an
Outlook package can hand over the same shape, and the ready-made
workflows and their pages could serve both.

**What a team address needs later,** by these rules:

- **A shared address, such as support@:** nothing to build. It is a
  Google account added to the box as a member, and it connects like
  anyone. Its runs are its own.
- **One address a whole team writes to, each as themselves:** something
  that trusts a sender's address and runs the same workflows as that
  person. It is a host, as `plans/jamie-in-slack.md` is for Slack. It
  adds a way in, and changes no step and no workflow.

**What these rules don't cover:** one person with two mailboxes. The seam
keeps one `GOOGLE_TOKEN` for each person (`plans/software.md` §2.1). A
second mailbox is a second member.

## 7. What strut gains

1. **Secrets that refresh themselves,** as `plans/software.md` §5 item 8
   says. Nothing here adds to it.
2. **A schedule for each person.** A package's schedule may name one of
   the secrets it provides: `each: GOOGLE_TOKEN`. A fire then launches
   one run for each person who holds that secret, as them, on their own
   spending cap. Each person's run is handed where their own last run
   stopped. A person whose last run is still going is skipped, as a fire
   is today.
   - Today a fire runs once, as its workflow's owner (strut
     `docs/automations.md`, "Whom a fire runs as"). A package's step works
     only for its run's person, so one run can't read a second person's
     mail.
   - The secret store lists one person's names, not who holds a name
     (strut `src/actor-secrets.ts`).
   - It names no domain. Calendar, Outlook and a Slack package need the
     same thing.
   - Built: stakwork/strut#871.
   - **What it costs.** A look every five minutes is 288 runs a day for
     each person and workflow. Strut keeps every run's summary, and reads
     the whole list at each fire. The package drops its runs' logs after
     a day (ruling 12). Removing old summaries too is strut's own work,
     and is needed before a box has many people (§12).

3. **A cost cap a package ships.** Found while building `reply`: a
   workflow's `maxRunCostUsd` was set only on the box (`PUT
   /workflows/:name/run-cap`), so a package couldn't carry the cap §4.2
   gives `reply`. Built as stakwork/strut#874: `maxRunCostUsd:` in
   `strut.yaml`, a map from a workflow of the package to dollars. An
   admin's own cap wins, and an older strut refuses the package.
4. **The fence on a step's `describe`.** Found while building the chat
   tools: strut fences a package step's `run` and nothing else
   (`fenceStep`, strut `src/packages/fence.ts`), and a proposal calls the
   step's `describe` with the agent's own context (strut
   `src/proposals.ts`). So any package's `describe` could read a secret
   on the box by name. The Gmail package's reads none. A step's
   `answerGated` and `onReplay` were called the same way. Built as
   stakwork/strut#880: every function of a package's step runs behind
   its fence, and a card whose code reads past it fails the call.

Nothing else. No webhook route, no host key, no Gmail code.

## 8. What stadeum gains

- **The seam:** Google's entry, `refresh` on an entry, the callback's new
  step, the refresh route (§2).
- **Settings:** `CONNECT_GOOGLE_CLIENT_ID` and `_SECRET` in
  `stack/stadeum.yml` (stadeum-ui's block), `.env.example` and
  `install.sh`'s answers, as `CONNECT_GITHUB_*` are. `init-env.sh` makes
  `CONNECT_TOKEN`. `install.sh` prints Google's redirect URL beside
  GitHub's.
- **Docs:** `docs/stack-spec.md`, "The connect seam".
- **Rule 4 gains a line** (`AGENTS.md`): strut holds each person's Google
  token and its refresh token, so an agent could read a person's mail and
  send as them. Accepted (ruling 11).

No table, no page and no route that knows an email. The package is
followed from the Packages page's From a repository. It is not in the
Software bundle.

## 9. Security

- **A stranger's words are untrusted.** In `reply` they steer one reply,
  to themselves, written from what they had already seen, the box's reply
  pages and the person's instructions. The model holds no tool. The step
  names the recipient.
- **In Draft, the person reads every word before it goes.** Under Send
  to anyone, a stranger gets an answer in the person's name unseen. It
  is written from the stranger's own message, the pages and the person's
  instructions, and from nothing else in the mailbox.
- **`ask` takes only mail the mailbox itself sent.** Text the person
  forwards into it is a stranger's all the same, as a page a job reads
  is.
- **A person's own workflow is theirs to judge.** One that hands a
  stranger's mail to an agent with tools can be steered by that mail. The
  `Email` page says so.
- **The token is the whole mailbox.** It sits in strut's secrets, where an
  agent's shell can read it. `gmail.compose` sends as well as drafts, so
  the token can send whatever the person chose. Draft binds the package,
  not the token.
- **The shared app's secret is on every hosted box,** in stadeum-ui
  alone, as GitHub's and the sign-in's are (`plans/software.md` §10). A
  refresh token copied off a box is no use without it.
- **A page under `Mail Replies` steers everyone's replies.** Whoever may
  edit pages on the box may do that. Open: whether these pages should be
  an admin's to change.
- **Loops.** Mail from lists and machines starts no reply (§4.2), and a
  thread is capped (§4.3).
- **A person who leaves.** Removing them deletes their token and its
  refresh token from strut. The grant itself stands at Google until
  strut's `actor.removed` is built (`plans/software.md` §5 item 4). Until
  then the company's Google admin, or the person, ends it there.

## 10. Decisions (defaults; Evan may overrule)

| # | Question | Default | Why |
| --- | --- | --- | --- |
| 1 | Which Google app a box uses first | **Its own, until the shared one is verified.** Then a hosted box uses the shared one | Ruling 10: both work on the same two settings. Before Google's review the shared app can't take more than 100 people (§3) |
| 2 | The sign-in's Google client, or a new one | **A new one** | §3 |
| 3 | Which scopes | **`gmail.readonly` and `gmail.compose`** | The least that reads and drafts. `gmail.modify` would add labels, which nothing here needs |
| 4 | How new mail is noticed | **Looked for every five minutes** | A few minutes is soon enough for mail. Gmail's push needs a Pub/Sub topic, a public route in strut and a check of Google's signed token (§12) |
| 5 | What is on when a person connects | **`reply`, in Draft.** `ask` is off | Drafts are what they connected for, and a draft sends nothing |
| 6 | Mail that went to several people | **Ruled: sent as any other** (ruling 14), to its sender alone | The default was always a draft. A reply to all would reach people the sender chose, not the person, so the reply never goes to all |
| 7 | What a reply reads | **The thread, the last 20 messages with that sender, the pages and the person's instructions** | What the recipient has already seen, and what was written for replies. It is Support's ruling 1, turned around |
| 8 | Does a sent reply say Jamie wrote it | **No** | As Support's replies don't. A box that wants a line adds it on its own page |
| 9 | Strut holding the Google token | **Ruled: accepted** (ruling 11) | Rule 4. Without it there is no feature |
| 10 | Attachments | **Named to the model, never read or sent** | Simple first |
| 11 | Where the client id and secret go | **`.env`**, through `install.sh`'s answers: fleet's for the shared app, the admin's for a box's own | As `CONNECT_GITHUB_*`. On a box fleet runs, `.env` is fleet's to write, so that box's own app needs fleet's hand until there is an admin page (§12) |
| 12 | Whose mail `ask` takes | **Only mail the mailbox itself sent** | The mailbox proves who wrote it, so nothing has to trust a From address |
| 13 | Whose instructions win | **The person's, over the shared pages** | They steer only that person's replies |
| 14 | A message whose Reply-To is not its sender | **Ruled: always a draft** (ruling 13) | It closes a forged From with the forger's own Reply-To (§4.3) |
| 15 | Sent for you after switching back to Draft | **Still shows what was sent before** | Built that way: more useful than hiding it. Hiding it is a small change |

## 11. Work items

Each is its own PR against its repo's default branch, never stacked.

| Item | Repo | What | Needs |
| --- | --- | --- | --- |
| 1 | strut | **Secrets that refresh themselves** (`plans/software.md` §5 item 8) | — |
| 2 | stadeum | **Google in the seam** (§2, §8): the entry, the callback's step, the refresh route, the settings, the fake Google, the docs, rule 4's line | 1 released |
| 3 | strut | **A schedule for each person** (§7): `each:` on a package's schedule, and who holds a secret | — |
| 4 | strut-gmail | **Connect and the mail steps** (§4.1): the app's Connect and Disconnect, and `new`, `read`, `search`, `draft`, `send`. A person's own workflow works from here. Its tests stand in for Gmail | 1, 2 |
| 5 | strut-gmail | **`reply`, in Draft** (§4.2): `context`, `answer`, the workflow, the `Mail Replies` page, and the app's Replies card (§4.6) with Your instructions, the drafts waiting and Needs you. Its tests stand in for the model too | 3, 4 |
| 6 | strut-gmail | **Send** (§4.3): the two Send choices, the rules, Sent for you | 5 |
| 7 | strut-gmail | **`ask`** (§4.4): the workflow and its row | 3, 4 |
| 8 | strut-gmail | **Asked in a chat** (§4.5): the job agent's four tools and the `Email` page | 4 |
| 9 | none | **The shared Google app** (§3): Stakwork registers it, with a client of its own, and takes it through Google's review. Fleet then gives every hosted box its two values, as it gives GitHub's. No code | 2 |

**The schedule and the cap** (§4's `schedules:` and `maxRunCostUsd:`) are
not in item 5 as merged: `reply` runs only when someone runs it. They are
a small PR of their own in strut-gmail for `reply`
(stakwork/strut-gmail#4), and `ask`'s schedule comes with item 7.

**The release order.** A merge to the package's `main` changes no box:
boxes follow its `stable` branch, which someone moves (`promote.yml`).
Strut's `stable` must hold stakwork/strut#871 and #874 before the
package's `stable` holds those two keys, since an older strut refuses a
manifest with keys it does not know. Strut's `main` has held both since
`0d6ec1fe`, and the fence fix since `85993103`. Stadeum's `stable` must hold
stakwork/stadeum#107 before anyone can connect Google at all.

## 12. Later

- **A team address** (§6): a shared mailbox needs nothing built, and one
  address a team writes to, each as themselves, needs a host.
- **How each person writes.** Notes learned from their sent mail and from
  what they changed in a draft, as Support's notes job learns an app.
  Where a person's own page lives is open: Concept pages are the box's.
- **A page that is one person's,** in strut. Your instructions moves
  there from the app's text box (ruling 9), and every package gets the
  same place for a person's own instructions.
- **A handoff that opens a chat** with Jamie about the thread
  (`conversation/start`).
- **A workflow told when a job it started ends,** in strut, so Email
  Jamie answers at once and not on its next look.
- **Old run summaries removed,** by strut's retention, keeping each
  person's newest success for where their next run starts. Needed before
  a box has many people (ruling 12).
- **Gmail's push** in place of the five-minute look. It also ends the
  runs that find nothing. Google signs each
  delivery with a token of its own, which none of the three schemes
  planned for strut's webhook routes checks.
- **A page where an admin sets a box's own Google app,** so a hosted box
  needs nobody at fleet and no restart. `plans/jamie-in-slack.md` §11 has
  the same for Slack.
- **A reply to all.** A reply goes to its sender alone today (ruling
  14). To all, it would reach people the sender chose, so "people I've
  written to" would have to hold for each of them.
- **Attachments** read and sent.
- **Calendar,** a second Google package on the same token, so a reply can
  answer "are you free Tuesday".
- **Outlook,** with Microsoft's row in the seam (§6).
- **Mail as a source for the dream** (`plans/software.md` §5 item 10).

## 13. Checked, and not

**Read in Google's documentation, 2026-11-23:**

- both scopes are restricted, and `gmail.compose` sends as well as
  drafts;
- the Internal exemption, the yearly assessment, and testing's 100
  people and seven days;
- a refresh token comes with `access_type=offline`, and revoking a token
  ends the whole grant;
- Gmail's address for the person is readable with `gmail.readonly`;
- a draft costs 10 quota units, a send 100 and a history read 2, against
  6,000 a minute for one person;
- a reply joins a thread with the thread's id, the two reply headers and
  a matching subject; Gmail's Sent label can't be put on mail from
  outside; and mail to `name+tag@` arrives in the same mailbox. The
  package's README names the pages.

**Read in strut's code** (`main` @3a8e900e, by the package's session, and
run by its tests):

- a package's workflow may run `agent` with no built-in tools;
- a package's step reaches its app's SQLite from a run no page started;
- a step reads the pages under a Concept by name with `graph/graph-get`.
  `context/concept` would not do: it inlines the entry page alone;
- a package's workflow can start and continue a job as the person, but
  nothing tells it that the job ended (§4.4).

**To check before building:**

- that Google's refresh never sends a new refresh token. Its sample
  answer has none;
- with a real account: that mail a mailbox sends to itself carries both
  Sent and Inbox, which `ask` relies on; that Gmail keeps the header
  `ask` marks its answers with; and that its search finds mail sent from
  any of the person's send-as addresses.

## 14. Rejected

- **One mailbox for the whole box** (ruling 6). Every token is a
  person's (`plans/software.md`, Decided row 6).
- **A rules engine, or a list of rules in the app** (ruling 5). A
  workflow on a schedule is the rule, and strut has that.
- **A service account that reads every mailbox in the company.** That is
  a box token.
- **A send tool, a mailbox search or `graph/graph-get` in the reply
  agent's hands.** A planted email could name another recipient, or pull
  anything into a reply.
- **The `job` workflow for a stranger's mail.** Its agent has a shell.
- **A chat for every arriving email.** Most mail needs one cheap answer,
  or none.
- **The instructions in the workflow's YAML** (ruling 4). A box that
  changed them would fork the workflow and stop taking releases.
- **Labels in Gmail to mark what was handled.** They need `gmail.modify`.
  The app's SQLite keeps it.
