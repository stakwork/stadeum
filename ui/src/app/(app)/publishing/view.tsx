"use client";

import { useEffect, useRef, useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass } from "@/components/form";
import { Modal } from "@/components/modal";
import { SectionLabel } from "@/components/page-header";
import { Dot } from "@/components/state";
import { absoluteTime, relativeTime } from "@/lib/format";
import { changesWords, parseRepositoryRef, repoConnectFor, repoEdits, repoPushedUrl, repoWhere, shortName, type ConnectOffer } from "@/lib/packages";
import { boxName, listedRepos, listingState, nameHeld, prefixOf, PUBLISHER_NAME_RE, repoOnStore, type TeamRelease, type TeamRow } from "@/lib/publishing";
import type { ListingLine, MembersPush, PackagePushDiff, PackageRepo, PackageRepoCommit, PackageRepoDiff } from "@/lib/strut/client";
import { HomeCommitDialog } from "../packages/commit";
import { card, ConnectLine, empty, KeysNeeded, small, usePackageStatus } from "../packages/parts";
import {
  closeRepo,
  commitRepo,
  declinePush,
  editRepository,
  listAgain,
  mergePush,
  nameBox,
  pullRepo,
  pushChanges,
  putOnStore,
  releasePackage,
  repoChanges,
  runHere,
  setMembersCanPush,
} from "./actions";

/** Where the connect seam brings a person back. */
const BACK = "/publishing";

/**
 * The page: one list, Kept or worked on here. A package kept on this
 * Stadeum (its home: the box's own catalog), with its Latest, Released and
 * Waiting lines; and a repository opened here (strut `specs/API.md` §16,
 * "Working on a repository"), changed here by anyone, from any door (the
 * builder, Jamie, an app's own pages), and committed back by an admin.
 * Each has a Store line: what the store lists of it, or Put on the store.
 * Above the list, whether others may send changes; below it, the Store:
 * the box's publisher name and where it is listed. Last, what anyone may
 * run here, strut's Selling app framed (`selling`).
 */
export function PublishingView(props: {
  repos: PackageRepo[];
  /** The box's publisher name, once set. */
  name: string | undefined;
  /** One line per index the box follows; null when strut couldn't say. */
  listings: ListingLine[] | null;
  /** The accounts a person can connect here, for a repository strut couldn't read or push to. */
  connect: ConnectOffer[];
  /** The packages kept here; null from a strut that takes no pushes. */
  team?: TeamPackagesProps | null;
  /** The packages the box runs from its own catalog; null when strut couldn't say. */
  runs?: string[] | null;
  /** What anyone may run here and for how much: strut's Selling app, framed, when strut lists it. */
  selling?: React.ReactNode;
}) {
  const { connect, team } = props;
  // What changed here in each package, read in the background: a kept one with changes has Commit….
  const { status, reload } = usePackageStatus();
  // Added here and not yet in the page's reading of strut; closed here, and gone from it.
  const [addedNow, setAddedNow] = useState<PackageRepo[]>([]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string>();
  const [adding, setAdding] = useState(false);
  const open = new Set(props.repos.map((r) => r.package));
  const repos = [...props.repos, ...addedNow.filter((r) => !open.has(r.package))].filter((r) => !closed.has(r.package));
  const onAdded = (r: PackageRepo) => {
    setNotice(undefined);
    setAddedNow((now) => [...now.filter((x) => x.package !== r.package), r]);
    setClosed((now) => {
      const next = new Set(now);
      next.delete(r.package);
      return next;
    });
  };

  const name = boxName(props.name, repos);
  const lines = props.listings ?? [];
  const store: StoreProps = { name, lines, known: props.listings !== null };
  const rows = [
    ...(team?.rows ?? []).filter((t) => !open.has(t.package)).map((t) => ({ name: t.package, t })),
    ...repos.map((r) => ({ name: r.package, r })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <>
      <section aria-labelledby="kept" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <SectionLabel id="kept">Kept or worked on here</SectionLabel>
          {team && <OthersCanSendChanges value={team.membersPush} />}
        </div>
        {notice && (
          <p aria-live="polite" className="rounded-xl bg-ok-soft px-4 py-3 text-[13.5px] text-ink-2">
            {notice}
          </p>
        )}
        {rows.length === 0 ? (
          <p className={empty}>No packages yet.</p>
        ) : (
          <ul className={`${card} divide-y divide-rule-soft`}>
            {rows.map((row) =>
              "t" in row ? (
                <KeptRow
                  key={row.name}
                  row={row.t}
                  people={team!.people}
                  runs={props.runs ?? null}
                  store={store}
                  changes={status?.changes[row.name] ?? 0}
                  onCommitted={reload}
                />
              ) : (
                <PackageRow
                  key={row.name}
                  repo={row.r}
                  connect={connect}
                  store={store}
                  onClosed={() => {
                    setClosed((now) => new Set(now).add(row.r.package));
                    setNotice(`Closed ${row.r.package}. It stays installed.`);
                  }}
                />
              ),
            )}
          </ul>
        )}
        <div>
          <button type="button" onClick={() => setAdding(true)} className={small}>
            Add a repository
          </button>
        </div>
        {adding && <AddPackage connect={connect} onAdded={onAdded} onClose={() => setAdding(false)} />}
      </section>

      <Store saved={props.name} {...store} held={props.listings ? nameHeld(props.listings, props.name) : undefined} />

      {props.selling}
    </>
  );
}

// ── the store ───────────────────────────────────────────────────────────

/** What a row's Store line reads: the box's name, its listing on each index it follows, and whether strut said. */
interface StoreProps {
  name: string | undefined;
  lines: ListingLine[];
  known: boolean;
}

/**
 * The Store: the box's publisher name, the first part of every package it
 * puts on the store, and where the box is listed, one line per index that
 * takes requests. With none saved the field holds the name the box would
 * take, the first part most of its packages share. It stays as it is
 * while an index lists the box under it, or holds its request.
 */
function Store({ saved, name, lines, known, held }: StoreProps & { saved: string | undefined; held: { on: string; state: "listed" | "waiting" } | undefined }) {
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();
  const value = draft ?? saved ?? name ?? "";
  const typed = value.trim();
  const save = () =>
    start(async () => {
      setError(undefined);
      setDone(false);
      const r = await nameBox(typed);
      if (r.error !== undefined) return setError(r.error);
      setDraft(undefined);
      setDone(true);
    });
  const shown = lines.filter((l) => l.requests && (l.listed || l.asked || l.heldBy));

  return (
    <section aria-labelledby="store" className="flex flex-col gap-3">
      <SectionLabel id="store">Store</SectionLabel>
      <div className={`${card} flex flex-col divide-y divide-rule-soft`}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
          className="flex flex-col gap-2 px-5 py-4"
        >
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="publisher-name" className="w-[120px] shrink-0 text-[14px] text-ink-2">
              Publisher name
            </label>
            <input
              id="publisher-name"
              placeholder="acme"
              value={value}
              disabled={!!held}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="none"
              maxLength={64}
              onChange={(e) => {
                setDraft(e.target.value);
                setError(undefined);
                setDone(false);
              }}
              className={`${fieldClass} h-10 min-w-0 flex-1 font-mono text-[14px] disabled:text-ink-3`}
            />
            <button type="submit" disabled={pending || !!held || !PUBLISHER_NAME_RE.test(typed) || typed === saved} className={`${buttonClass.secondary} h-10 px-4 text-[14px]`}>
              {pending ? "Saving…" : "Save"}
            </button>
          </div>
          {(error || held || done) && (
            <p aria-live="polite" className="text-[13px] break-words">
              {error ? (
                <span role="alert" className="text-warn">
                  {error}
                </span>
              ) : held ? (
                <span className="text-ink-3">{held.state === "listed" ? `Listed on ${held.on} under this name.` : `Waiting for approval on ${held.on} under this name.`}</span>
              ) : (
                <span className="text-ink-2">Saved.</span>
              )}
            </p>
          )}
        </form>
        {shown.length === 0 ? (
          known && <p className="px-5 py-4 text-[14px] text-ink-3">{lines.some((l) => l.requests) ? "Not listed yet." : "No store to list on."}</p>
        ) : (
          <ul aria-label="Listed on" className="divide-y divide-rule-soft">
            {shown.map((l) => (
              <ListingRow key={l.index} name={name} line={l} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Where the box is listed, and how it stands there, with Try again when the index refused or failed. */
function ListingRow({ name, line }: { name: string | undefined; line: ListingLine }) {
  const s = listingState(line, listedRepos(line, name), name);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const again = () =>
    start(async () => {
      setError(undefined);
      const r = await listAgain(line.index);
      if (r.error !== undefined) setError(r.error);
    });
  const on = line.label ?? line.index;
  const dot =
    s.state === "listed"
      ? ({ tone: "ok", label: `Listed on ${on}` } as const)
      : s.state === "waiting"
        ? ({ tone: "pending", label: `Waiting for approval on ${on}` } as const)
        : s.state === "held"
          ? ({ tone: "attention", label: `Name held by another key on ${on}` } as const)
          : s.state === "refused"
            ? ({ tone: "attention", label: `Refused on ${on}` } as const)
            : s.state === "failed"
              ? ({ tone: "attention", label: `Not listed on ${on}` } as const)
              : ({ tone: "muted", label: `Not listed on ${on}` } as const);

  return (
    <li className="flex flex-col gap-1.5 px-5 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-[13.5px]">
        <Dot tone={dot.tone} label={dot.label} />
        {(s.state === "refused" || s.state === "failed") && (
          <button type="button" disabled={pending} onClick={again} className={small}>
            {pending ? "Listing…" : "Try again"}
          </button>
        )}
      </div>
      {(s.state === "refused" || s.state === "failed") && s.words && <p className={`text-[13px] break-words ${s.state === "failed" ? "text-warn" : "text-ink-3"}`}>{s.words}</p>}
      {error && (
        <p role="alert" className="text-[13.5px] break-words text-warn">
          {error}
        </p>
      )}
    </li>
  );
}

/** Put on the store, asked once: it can't be undone. */
function PutOnStore({ pkg, disabled }: { pkg: string; disabled?: boolean }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const put = () =>
    start(async () => {
      setError(undefined);
      const r = await putOnStore(pkg);
      if (r.error !== undefined) setError(r.error);
      setAsking(false);
    });
  return (
    <span className="flex flex-col items-end gap-1.5">
      {asking ? (
        <span className="flex flex-wrap items-center justify-end gap-2">
          <span className="text-[13px] text-ink-2">Anyone can install it from now on. This can’t be undone.</span>
          <button type="button" disabled={pending} onClick={() => setAsking(false)} className={buttonClass.quiet}>
            Cancel
          </button>
          <button type="button" disabled={pending} onClick={put} className={smallPrimary}>
            {pending ? "Putting it on…" : "Put on the store"}
          </button>
        </span>
      ) : (
        <button type="button" disabled={disabled || pending} onClick={() => setAsking(true)} className={small}>
          Put on the store
        </button>
      )}
      {error && (
        <span role="alert" className="text-[13px] break-words text-warn">
          {error}
        </span>
      )}
    </span>
  );
}

/** The name the box goes on the store under: a package under another can't go from here. */
const underName = (pkg: string, name: string | undefined) => !!name && prefixOf(pkg) === name;

/**
 * A repository's Store line: on the store, waiting for the index's
 * operator, private (the index couldn't read it), or Put on the store.
 */
function RepoStoreLine({ repo, store }: { repo: PackageRepo; store: StoreProps }) {
  const at = repoOnStore(store.lines, store.name, repo);
  return (
    <Line
      label="Store"
      actions={
        at === "on" ? (
          <Dot tone="ok" label="On the store" />
        ) : at === "waiting" ? (
          <Dot tone="pending" label="Waiting for approval" />
        ) : at === "private" ? (
          <span className="text-ink-3">Private repository</span>
        ) : !underName(repo.package, store.name) ? (
          <span className="text-ink-3">Not under {store.name ?? "your publisher name"}/</span>
        ) : (
          <PutOnStore pkg={repo.package} />
        )
      }
    >
      {at === "on" || at === "waiting" ? <span className="text-ink-2">From {repo.branch}</span> : <span className="text-ink-3">Not on the store</span>}
    </Line>
  );
}

// ── add one ─────────────────────────────────────────────────────────────

/**
 * Add a repository: strut opens the branch, installs it, and takes changes
 * to it for a commit back. What is wrong with the address is said before
 * anything is sent.
 */
function AddPackage({ connect, onAdded, onClose }: { connect: ConnectOffer[]; onAdded: (r: PackageRepo) => void; onClose: () => void }) {
  const [ref, setRef] = useState("");
  const [error, setError] = useState<{ text: string; offer?: ConnectOffer }>();
  const [added, setAdded] = useState<{ pkg: string; missingSecrets: string[] }>();
  const [pending, start] = useTransition();

  const submit = () => {
    const r = parseRepositoryRef(ref);
    if ("error" in r) return setError({ text: r.error });
    start(async () => {
      setError(undefined);
      setAdded(undefined);
      const out = await editRepository(ref);
      if (out.error !== undefined) return setError({ text: out.error, offer: repoConnectFor(out.code, out.error, connect, r.address) });
      onAdded(out.repo);
      setRef("");
      setAdded({ pkg: out.repo.package, missingSecrets: out.missingSecrets });
    });
  };

  return (
    <Modal label="Add a repository" onClose={pending ? () => {} : onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex flex-col gap-3"
      >
        <h2 className="text-[19px] font-medium">Add a repository</h2>
        <label htmlFor="repository" className="text-[14px] text-ink-2">
          A git repo’s address. Add @branch or #folder if needed.
        </label>
        <input
          id="repository"
          placeholder="git+https://host/owner/repo@branch#folder"
          value={ref}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => {
            setRef(e.target.value);
            setError(undefined);
          }}
          className={`${fieldClass} font-mono text-[14px]`}
        />
        <p aria-live="polite" className="min-w-0 text-[13px] break-words">
          {error ? (
            <span role="alert" className="text-warn">
              {error.text}
            </span>
          ) : pending ? (
            <span className="text-ink-3">Installing it. This can take a minute.</span>
          ) : added ? (
            <span className="text-ink-2">
              Added <code className="font-mono break-all">{added.pkg}</code>.
            </span>
          ) : null}
        </p>
        {error?.offer && <ConnectLine offer={error.offer} then="try again" back={BACK} />}
        {added && <KeysNeeded names={added.missingSecrets} />}
        <div className="flex flex-wrap justify-end gap-1.5">
          <button type="button" disabled={pending} onClick={onClose} className={buttonClass.quiet}>
            {added ? "Done" : "Cancel"}
          </button>
          <button type="submit" disabled={pending || !ref.trim()} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
            {pending ? "Adding…" : "Add"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ── one package ─────────────────────────────────────────────────────────

/** A commit, short. */
const short = (sha: string) => sha.slice(0, 7);

/** How a change here is marked, in the row and the commit's file list. */
const MARKS = {
  new: "bg-ok-soft text-ok",
  edited: "bg-warn-soft text-warn",
  deleted: "bg-raised text-ink-3",
} as const;
const FILE_MARKS = { added: "new", modified: "edited", deleted: "deleted" } as const;

function Mark({ mark }: { mark: keyof typeof MARKS }) {
  return <span className={`rounded-md px-1.5 py-px font-sans text-[12px] ${MARKS[mark]}`}>{mark}</span>;
}

/** How many changes a row shows before Show all. */
const EDITS_SHOWN = 12;

/** What changed here, the first few until Show all: a package can have dozens. */
function Edits(props: { pkg: string; edits: ReturnType<typeof repoEdits> }) {
  const [all, setAll] = useState(false);
  const many = props.edits.length > EDITS_SHOWN;
  const shown = many && !all ? props.edits.slice(0, EDITS_SHOWN) : props.edits;
  return (
    <ul aria-label="Changed here" className="flex flex-wrap gap-x-3 gap-y-1.5 text-[13px] text-ink-2">
      {shown.map((e) => (
        <li key={`${e.kind}:${e.name}`} className="inline-flex items-center gap-1.5" title={`${e.kind} ${e.name}`}>
          <span className="font-mono">{shortName(props.pkg, e.name)}</span>
          <Mark mark={e.mark} />
        </li>
      ))}
      {many && (
        <li className="inline-flex items-center">
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="text-ink-3 underline decoration-rule-strong underline-offset-2 hover:text-ink hover:decoration-ink-3">
            {all ? "Show less" : `Show all ${props.edits.length}`}
          </button>
        </li>
      )}
    </ul>
  );
}

/**
 * One package: the repo and branch, the commit installed, what changed
 * here since, and Commit…, Pull and Close.
 */
function PackageRow(props: { repo: PackageRepo; connect: ConnectOffer[]; store: StoreProps; onClosed: () => void }) {
  const { repo: r, connect } = props;
  const [committing, setCommitting] = useState(false);
  const [asking, setAsking] = useState(false);
  const [pulled, setPulled] = useState<{ text: string; missingSecrets: string[] }>();
  // A conflict the last pull stopped on, until the page's reading of strut has it.
  const [stopped, setStopped] = useState<string[]>();
  const [failed, setFailed] = useState<{ error: string; code?: string }>();
  const [pending, start] = useTransition();
  const edits = repoEdits(r);
  const conflict = r.conflict ?? stopped;
  const waiting = !!conflict || !!r.merge;
  const offer = failed ? repoConnectFor(failed.code, failed.error, connect, r.url) : undefined;
  const notIn = `Not in ${r.branch} yet`;
  const pushed = r.onBranch === false ? repoPushedUrl(r) : undefined;

  const pull = () =>
    start(async () => {
      setFailed(undefined);
      setPulled(undefined);
      const p = await pullRepo(r.package);
      if (p.error !== undefined) return setFailed(p);
      setStopped(p.conflict);
      if (p.conflict) return;
      const saved = p.local ? ` Your changes here went in first as ${short(p.local)}. Commit to push them.` : "";
      setPulled({ text: p.commit === r.commit && !p.local ? "Already up to date." : `Pulled. Now at ${short(p.commit)}.${saved}`, missingSecrets: p.missingSecrets });
    });
  const close = () =>
    start(async () => {
      setFailed(undefined);
      const c = await closeRepo(r.package);
      if (c.error) return setFailed({ error: c.error });
      props.onClosed();
    });

  return (
    <li className="flex flex-col gap-3 px-5 py-4">
      <RowHead
        name={r.package}
        version={r.version}
        home={
          <>
            {repoWhere(r)} @ {r.branch} · at <span className="font-mono text-[12.5px]">{short(r.commit)}</span>
          </>
        }
      >
          {conflict ? (
            <Dot tone="attention" label="Conflict" />
          ) : edits.length ? (
            <Dot tone="pending" label={`${edits.length} change${edits.length === 1 ? "" : "s"}`} />
          ) : r.onBranch === false ? (
            <Dot
              tone="pending"
              label={
                pushed ? (
                  <a href={pushed} target="_blank" rel="noopener noreferrer" className="underline decoration-rule-strong underline-offset-2 hover:decoration-ink-3">
                    {notIn}
                  </a>
                ) : (
                  notIn
                )
              }
            />
          ) : (
            <Dot tone="ok" label="No changes" />
          )}
      </RowHead>

      {edits.length > 0 && <Edits pkg={r.package} edits={edits} />}

      {conflict ? (
        <div className="rounded-[12px] bg-warn-soft px-4 py-3 text-[13.5px] text-ink-2">
          Pull stopped on a conflict in <span className="font-mono text-[13px] break-all text-ink">{conflict.join(", ")}</span>. Resolve{" "}
          {conflict.length === 1 ? "it" : "them"} in <code className="font-mono text-[13px] break-all text-ink">{r.workdir}</code>, then pull again.
        </div>
      ) : r.merge ? (
        <p className="text-[13.5px] text-ink-2">A merge is ready. Pull again to finish it.</p>
      ) : null}

      {pulled && <p className="text-[13.5px] text-ink-2">{pulled.text}</p>}
      {pulled && <KeysNeeded names={pulled.missingSecrets} />}
      {failed && (
        <p role="alert" className="text-[13.5px] break-words text-warn">
          {failed.error}
        </p>
      )}
      {offer && <ConnectLine offer={offer} then="try again" back={BACK} />}

      <RepoStoreLine repo={r} store={props.store} />

      {asking && <p className="text-[13.5px] text-ink-2">Close it? It stays installed. A commit made here and not pushed is lost.</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {asking ? (
          <>
            <button type="button" disabled={pending} onClick={() => setAsking(false)} className={buttonClass.quiet}>
              Cancel
            </button>
            <button type="button" disabled={pending} onClick={close} className={small}>
              {pending ? "Closing…" : "Close"}
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={pending || waiting} onClick={() => setCommitting(true)} className={small} title={waiting ? "Finish the pull first" : undefined}>
              Commit…
            </button>
            <button type="button" disabled={pending} onClick={pull} className={small}>
              {pending ? "Pulling…" : "Pull"}
            </button>
            <button type="button" disabled={pending} onClick={() => setAsking(true)} className={small}>
              Close
            </button>
          </>
        )}
      </div>

      {committing && <CommitDialog repo={r} connect={connect} onClose={() => setCommitting(false)} />}
    </li>
  );
}

// ── changes ─────────────────────────────────────────────────────────────

const PATCH = "max-h-[280px] overflow-auto rounded-lg bg-raised p-3 font-mono text-[12px] leading-[1.5] text-ink-2";

/**
 * What changed, file by file, and the patch: what a Commit would push, or
 * what a push brought. `shown`: the patch at once (a review is the diff),
 * else behind Show the diff.
 */
function Changes({ diff, none, shown }: { diff: PackageRepoDiff; none: string; shown?: boolean }) {
  if (diff.files.length === 0) return <p className="text-[13.5px] text-ink-3">{none}</p>;
  const cut = diff.truncated ? " (cut short)" : "";
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label="Files" className="flex max-h-[200px] flex-col gap-1 overflow-y-auto text-[13px]">
        {diff.files.map((f) => (
          <li key={f.path} className="flex items-center gap-2">
            <Mark mark={FILE_MARKS[f.status]} />
            <span className="min-w-0 font-mono break-all text-ink-2">{f.path}</span>
          </li>
        ))}
      </ul>
      {diff.patch &&
        (shown ? (
          <pre className={PATCH}>
            {diff.patch}
            {cut && `\n…${cut}`}
          </pre>
        ) : (
          <details className="text-[13px]">
            <summary className="text-ink-2">Show the diff{cut}</summary>
            <pre className={`mt-2 ${PATCH}`}>{diff.patch}</pre>
          </details>
        ))}
    </div>
  );
}

// ── commit ──────────────────────────────────────────────────────────────

/**
 * Commit, asked first: the files it would push (strut writes the changes
 * made here into its copy and says what differs), a message (starting from
 * the one the agents who made the edits saved), and where it
 * goes: straight to the branch (the default), or a new branch with a pull
 * request into it. Strut commits as this admin and pushes with their own
 * account. A refusal shows in plain words, with the account to connect
 * when strut couldn't push with theirs.
 */
function CommitDialog({ repo: r, connect, onClose }: { repo: PackageRepo; connect: ConnectOffer[]; onClose: () => void }) {
  const [changes, setChanges] = useState<PackageRepoDiff | null>(null);
  const [message, setMessage] = useState(r.message ?? "");
  const [straight, setStraight] = useState(true);
  const [done, setDone] = useState<PackageRepoCommit>();
  const [failed, setFailed] = useState<{ error: string; code?: string }>();
  const [pending, start] = useTransition();
  useEffect(() => {
    let live = true;
    void repoChanges(r.package).then((c) => {
      if (!live) return;
      if (c.error !== undefined) setFailed(c);
      else setChanges(c.diff);
    });
    return () => {
      live = false;
    };
  }, [r.package]);
  const commit = () =>
    start(async () => {
      setFailed(undefined);
      const c = await commitRepo(r.package, message, straight);
      if (c.error !== undefined) return setFailed(c);
      setDone(c.commit);
    });
  const offer = failed ? repoConnectFor(failed.code, failed.error, connect, r.url) : undefined;

  if (done) {
    return (
      <Modal label={`Commit ${r.package}`} onClose={onClose}>
        <h2 className="text-[19px] font-medium">{done.committed ? `Pushed to ${done.branch ?? r.branch}` : "Nothing to commit"}</h2>
        <p className="text-[14px] text-ink-2">
          {done.committed ? (
            <>
              Commit <span className="font-mono text-[13px]">{short(done.commit)}</span>
              {done.branch && done.branch !== r.branch ? `, on a new branch.` : "."}
            </>
          ) : (
            `The repo has everything changed here.`
          )}
        </p>
        {done.pr && (
          <a href={done.pr.url} target="_blank" rel="noopener noreferrer" className="text-[14px] text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-ink-3">
            Pull request #{done.pr.number}
          </a>
        )}
        {done.prSkipped && <p className="text-[13.5px] text-ink-3">No pull request: {done.prSkipped}.</p>}
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
            Done
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal label={`Commit ${r.package}`} onClose={pending ? () => {} : onClose}>
      <div className="flex flex-col gap-1">
        <h2 className="text-[19px] font-medium">
          Commit <span className="font-mono text-[17px] break-all">{r.package}</span>
        </h2>
        <p className="text-[13.5px] break-all text-ink-3">
          {repoWhere(r)} @ {r.branch}
        </p>
      </div>

      {changes === null ? !failed && <p className="text-[13.5px] text-ink-3">Reading the changes…</p> : <Changes diff={changes} none={`No file changes since ${short(r.commit)}.`} />}

      <label className="flex flex-col gap-1.5 text-[14px] text-ink-2">
        Message
        <textarea
          rows={3}
          value={message}
          placeholder="What changed"
          onChange={(e) => setMessage(e.target.value)}
          className={`${fieldClass} h-auto py-2.5 text-[14px]`}
        />
      </label>
      <label className="flex items-start gap-2.5 text-[14px] text-ink">
        <input type="checkbox" checked={straight} onChange={(e) => setStraight(e.target.checked)} className="mt-[3px] size-4 accent-accent" />
        <span className="flex flex-col gap-0.5">
          Push straight to {r.branch}
          <span className="text-[13px] text-ink-3">{straight ? `Goes onto ${r.branch} itself.` : `Goes on a new branch, with a pull request into ${r.branch}.`}</span>
        </span>
      </label>

      {failed && (
        <p role="alert" className="text-[13.5px] break-words text-warn">
          {failed.error}
        </p>
      )}
      {offer && <ConnectLine offer={offer} then="commit again" back={BACK} />}
      <div className="flex flex-wrap justify-end gap-1.5">
        <button type="button" disabled={pending} onClick={onClose} className={buttonClass.quiet}>
          Cancel
        </button>
        <button type="button" disabled={pending || !message.trim()} onClick={commit} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
          {pending ? "Pushing…" : "Commit and push"}
        </button>
      </div>
    </Modal>
  );
}

// ── kept here ───────────────────────────────────────────────────────────

export interface TeamPackagesProps {
  membersPush: MembersPush;
  rows: TeamRow[];
  /** Who pushed, by their actor here. */
  people: Record<string, string>;
}

/** A row's head: the package, its version when known, where it is kept, and how it stands. */
function RowHead({ name, version, home, children }: { name: string; version?: string; home: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className="min-w-0 flex-[2_1_14rem] break-all">
        <code className="font-mono text-[14px] text-ink">{name}</code>
        {version && <span className="ml-2 font-sans text-[13px] text-ink-3">{version}</span>}
      </span>
      <span className="min-w-0 flex-[1.4_1_10rem] text-[13px] break-all text-ink-2">{home}</span>
      <span className="ml-auto flex shrink-0 items-center gap-2 text-[13px]">{children}</span>
    </div>
  );
}

/** A row's main action, the size of its others. */
const smallPrimary =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-lg bg-accent px-3 text-[13px] font-medium text-accent-ink transition-colors duration-150 hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50";

const PUSH_CHOICES: ReadonlyArray<[MembersPush, string]> = [
  ["off", "Off"],
  ["review", "Review first"],
  ["on", "On"],
];

/** "Others can send changes": Off, Review first or On, saved as it is chosen. */
function OthersCanSendChanges({ value }: { value: MembersPush }) {
  const [chosen, setChosen] = useState<MembersPush>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  // The page's reading of strut has it now: it holds from here.
  useEffect(() => setChosen(undefined), [value]);
  const now = chosen ?? value;
  const choose = (v: MembersPush) => {
    if (v === now || pending) return;
    start(async () => {
      setError(undefined);
      setChosen(v);
      const r = await setMembersCanPush(v);
      if (r.error === undefined) return;
      setChosen(undefined);
      setError(r.error);
    });
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2.5">
        <span id="others-send" className="text-[13.5px] text-ink-2">
          Others can send changes
        </span>
        <div role="radiogroup" aria-labelledby="others-send" aria-busy={pending} className="inline-flex rounded-[10px] border border-rule-strong bg-surface p-0.5">
          {PUSH_CHOICES.map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={now === v}
              onClick={() => choose(v)}
              className={`h-7 rounded-lg px-2.5 text-[13px] transition-colors duration-150 ${now === v ? "bg-raised font-medium text-ink" : "text-ink-2 hover:text-ink"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-[13px] break-words text-warn">
          {error}
        </p>
      )}
    </div>
  );
}

/** "1.3 · ana, 2 hours ago": a release, and who pushed it and when, when strut's record of pushes says. */
function Pushed({ release: r, people, version = true }: { release: TeamRelease; people: Record<string, string>; version?: boolean }) {
  const who = r.actor ? people[r.actor] : undefined;
  const when = r.at ? (
    <time dateTime={r.at} title={absoluteTime(r.at)} suppressHydrationWarning>
      {relativeTime(r.at)}
    </time>
  ) : null;
  const by = who || when ? (
    <>
      {who}
      {who && when ? ", " : null}
      {when}
    </>
  ) : null;
  if (!version) return by;
  return (
    <>
      <span className="text-ink">{r.version}</span>
      {by && <span className="text-ink-3"> · {by}</span>}
    </>
  );
}

/** One line of a row: what it is, the release, and what can be done. */
function Line({ label, children, actions }: { label: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <span className="flex min-w-0 items-baseline gap-3 text-[14px]">
        <span className="w-[68px] shrink-0 text-[13px] text-ink-3">{label}</span>
        <span className="min-w-0 break-words">{children}</span>
      </span>
      {actions && <span className="flex flex-wrap items-center gap-2 text-[13px]">{actions}</span>}
    </div>
  );
}

/**
 * A package kept on this Stadeum: Latest (what Commit… and others' changes
 * brought in) with Release when it isn't what was released; Released, with
 * Roll back to a release before it; each change that waits, with Review;
 * and Store, what the store lists of it, or Put on the store once
 * something is released. A package sent from elsewhere that the box
 * doesn't run yet has Run here: an admin's yes, once. A change made before
 * the latest moved is out of date: it can be declined, never merged.
 */
function KeptRow(props: { row: TeamRow; people: Record<string, string>; runs: string[] | null; store: StoreProps; changes: number; onCommitted: () => void }) {
  const { row: r, people, runs, store } = props;
  const [reviewing, setReviewing] = useState<TeamRow["waiting"][number]>();
  const [committing, setCommitting] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const release = (to: TeamRelease) =>
    start(async () => {
      setError(undefined);
      const x = await releasePackage(r.package, to.digest);
      if (x.error !== undefined) setError(x.error);
    });
  const run = () =>
    start(async () => {
      setError(undefined);
      const x = await runHere(r.package);
      if (x.error !== undefined) setError(x.error);
      setAsking(false);
    });
  const same = !!r.latest && r.latest.digest === r.released?.digest;
  const rollBack = r.released && r.earlier.length > 0 ? <RollBack to={r.earlier} disabled={pending} onPick={release} /> : null;
  const notRun = runs !== null && !runs.includes(r.package);

  return (
    <li className="flex flex-col gap-2 px-5 py-4">
      <RowHead name={r.package} home="This Stadeum">
        {!notRun && props.changes > 0 && (
          <>
            <Dot tone="pending" label={changesWords(props.changes)} />
            <button type="button" onClick={() => setCommitting(true)} className={small}>
              Commit…
            </button>
          </>
        )}
        {notRun &&
          (asking ? (
            <>
              <span className="text-ink-2">Run it here? It updates by itself from then on.</span>
              <button type="button" disabled={pending} onClick={() => setAsking(false)} className={buttonClass.quiet}>
                Cancel
              </button>
              <button type="button" disabled={pending} onClick={run} className={smallPrimary}>
                {pending ? "Starting…" : "Run here"}
              </button>
            </>
          ) : (
            <>
              <Dot tone="muted" label="Not run here" />
              <button type="button" onClick={() => setAsking(true)} className={small}>
                Run here
              </button>
            </>
          ))}
      </RowHead>
      <div className="flex min-w-0 flex-col gap-1">
        {r.latest && (
          <Line
            label="Latest"
            actions={
              same ? (
                <>
                  <Dot tone="ok" label="Released" />
                  {rollBack}
                </>
              ) : (
                <button type="button" disabled={pending} onClick={() => release(r.latest!)} className={smallPrimary}>
                  Release {r.latest.version}
                </button>
              )
            }
          >
            <Pushed release={r.latest} people={people} />
          </Line>
        )}
        {!same && (r.released || r.latest) && (
          <Line label="Released" actions={rollBack}>
            {r.released ? <Pushed release={r.released} people={people} /> : <span className="text-ink-3">None</span>}
          </Line>
        )}
        {r.waiting.map((w) => (
          <Line
            key={w.digest}
            label="Waiting"
            actions={
              <>
                {w.behind && <Dot tone="attention" label="Out of date" />}
                <button type="button" onClick={() => setReviewing(w)} className={small}>
                  Review
                </button>
              </>
            }
          >
            <Pushed release={w} people={people} />
          </Line>
        ))}
        <Line
          label="Store"
          actions={
            r.store ? undefined : !underName(r.package, store.name) ? (
              <span className="text-ink-3">Not under {store.name ?? "your publisher name"}/</span>
            ) : (
              <PutOnStore pkg={r.package} disabled={!r.released} />
            )
          }
        >
          {r.store ? <span className="text-ink">{r.store.version}</span> : <span className="text-ink-3">{r.released ? "Not on the store" : "Not on the store. Release it first."}</span>}
        </Line>
        {error && (
          <p role="alert" className="text-[13.5px] break-words text-warn">
            {error}
          </p>
        )}
      </div>
      {reviewing && <ReviewDialog pkg={r.package} push={reviewing} people={people} onClose={() => setReviewing(undefined)} />}
      {committing && (
        <HomeCommitDialog
          pkg={r.package}
          peers={{}}
          onClose={(done) => {
            setCommitting(false);
            if (done) props.onCommitted();
          }}
        />
      )}
    </li>
  );
}

/** Roll back ▾: the releases before the released one, newest first; one picked is released. */
function RollBack({ to, disabled, onPick }: { to: TeamRelease[]; disabled: boolean; onPick: (r: TeamRelease) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)} className={`${small} gap-1`}>
        Roll back <span aria-hidden>▾</span>
      </button>
      <div role="menu" aria-label="Roll back to" hidden={!open} className="menu-pop absolute top-full right-0 z-20 mt-1.5 flex min-w-32 origin-top-right flex-col rounded-[12px] border border-rule bg-surface p-1 shadow-soft">
        {to.map((r) => (
          <button
            key={r.digest}
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onPick(r);
            }}
            className="rounded-lg px-3 py-1.5 text-left text-[13.5px] text-ink hover:bg-raised"
          >
            {r.version}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Review: what the push changed since the release it was built on, with
 * Merge and Decline. Out of date, Merge is closed: whoever pushed it pushes
 * again from their own machine, and this one is declined.
 */
function ReviewDialog({ pkg, push, people, onClose }: { pkg: string; push: TeamRow["waiting"][number]; people: Record<string, string>; onClose: () => void }) {
  const [changes, setChanges] = useState<PackagePushDiff | null>(null);
  const [failed, setFailed] = useState<string>();
  const [behind, setBehind] = useState(push.behind);
  const [acting, setActing] = useState<"merge" | "decline">();
  const [pending, start] = useTransition();
  useEffect(() => {
    let live = true;
    void pushChanges(push.digest).then((c) => {
      if (!live) return;
      if (c.error !== undefined) setFailed(c.error);
      else setChanges(c.diff);
    });
    return () => {
      live = false;
    };
  }, [push.digest]);
  const decide = (what: "merge" | "decline") =>
    start(async () => {
      setFailed(undefined);
      setActing(what);
      const r: { error?: string; behind?: true } = what === "merge" ? await mergePush(push.digest) : await declinePush(push.digest);
      setActing(undefined);
      if (r.behind) return setBehind(true);
      if (r.error !== undefined) return setFailed(r.error);
      onClose();
    });

  return (
    <Modal label={`Review ${pkg} ${push.version}`} onClose={pending ? () => {} : onClose}>
      <div className="flex flex-col gap-1">
        <h2 className="text-[19px] font-medium">
          <span className="font-mono text-[17px] break-all">{pkg}</span> {push.version}
        </h2>
        <p className="text-[13.5px] text-ink-3">
          <Pushed release={push} people={people} version={false} />
        </p>
      </div>

      {changes === null ? !failed && <p className="text-[13.5px] text-ink-3">Reading the changes…</p> : <Changes diff={changes} none="No file changes." shown />}

      {behind && (
        <p className="text-[13.5px]">
          <Dot tone="attention" label="Out of date" />
        </p>
      )}
      {failed && (
        <p role="alert" className="text-[13.5px] break-words text-warn">
          {failed}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-1.5">
        <button type="button" disabled={pending} onClick={onClose} className={buttonClass.quiet}>
          Cancel
        </button>
        <button type="button" disabled={pending} onClick={() => decide("decline")} className={`${buttonClass.secondary} h-9 px-4 text-[14px]`}>
          {acting === "decline" ? "Declining…" : "Decline"}
        </button>
        <button type="button" disabled={pending || behind} onClick={() => decide("merge")} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
          {acting === "merge" ? "Merging…" : "Merge"}
        </button>
      </div>
    </Modal>
  );
}
