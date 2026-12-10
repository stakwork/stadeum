"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass } from "@/components/form";
import { Modal } from "@/components/modal";
import { SectionLabel } from "@/components/page-header";
import { Dot } from "@/components/state";
import { absoluteTime, relativeTime } from "@/lib/format";
import { parseRepositoryRef, repoConnectFor, repoEdits, repoPushedUrl, repoWhere, shortName, type ConnectOffer } from "@/lib/packages";
import { boxName, boxRepos, listingState, nameHeld, PUBLISHER_NAME_RE, type TeamRelease, type TeamRow } from "@/lib/publishing";
import type { ListingLine, MembersPush, PackagePushDiff, PackageRepo, PackageRepoCommit, PackageRepoDiff } from "@/lib/strut/client";
import { card, ConnectLine, empty, KeysNeeded, small } from "../packages/parts";
import {
  closeRepo,
  commitRepo,
  declinePush,
  editRepository,
  listBox,
  mergePush,
  nameBox,
  pullRepo,
  pushChanges,
  releasePackage,
  repoChanges,
  setMembersCanPush,
  unlistBox,
} from "./actions";

/** Where the connect seam brings a person back. */
const BACK = "/publishing";

/**
 * The page: the box's publisher name and its listing, one line per index
 * it follows, then its sections: Packages, the repositories the box works
 * on (strut `specs/API.md` §16, "Working on a repository"), one more added
 * by its repository above them, each changed here by anyone, from any door
 * (the builder, Jamie, an app's own pages), and committed back by an
 * admin; Team packages, what the team pushes to the box from their own
 * machines (`team`); and last what anyone may run here, strut's Selling
 * app framed (`selling`).
 */
export function PublishingView(props: {
  repos: PackageRepo[];
  /** The box's publisher name, once set. */
  name: string | undefined;
  /** One line per index the box follows; null when strut couldn't say. */
  listings: ListingLine[] | null;
  /** The accounts a person can connect here, for a repository strut couldn't read or push to. */
  connect: ConnectOffer[];
  /** The packages the team pushes to the box; null from a strut that takes no pushes. */
  team?: TeamPackagesProps | null;
  /** What anyone may run here and for how much: strut's Selling app, framed, when strut lists it. */
  selling?: React.ReactNode;
}) {
  const { connect } = props;
  // Added here and not yet in the page's reading of strut; closed here, and gone from it.
  const [addedNow, setAddedNow] = useState<PackageRepo[]>([]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string>();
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

  return (
    <>
      <PublisherName saved={props.name} suggested={name} held={props.listings ? nameHeld(props.listings, props.name) : undefined} />

      {props.listings && <Listing name={name} wanted={boxRepos(name, repos)} lines={props.listings} packages={repos.length} />}

      <section aria-labelledby="packages" className="flex flex-col gap-3">
        <SectionLabel id="packages">Packages</SectionLabel>
        <AddPackage connect={connect} onAdded={onAdded} />
        {notice && (
          <p aria-live="polite" className="rounded-xl bg-ok-soft px-4 py-3 text-[13.5px] text-ink-2">
            {notice}
          </p>
        )}
        {repos.length === 0 ? (
          <p className={empty}>No packages yet.</p>
        ) : (
          <ul className={`${card} divide-y divide-rule-soft`}>
            {repos.map((r) => (
              <PackageRow
                key={r.package}
                repo={r}
                connect={connect}
                onClosed={() => {
                  setClosed((now) => new Set(now).add(r.package));
                  setNotice(`Closed ${r.package}. It stays installed.`);
                }}
              />
            ))}
          </ul>
        )}
      </section>

      {props.team && <TeamPackages {...props.team} />}

      {props.selling}
    </>
  );
}

// ── the box's name ──────────────────────────────────────────────────────

/**
 * The box's publisher name: the first part of every package it lists. With
 * none saved the field holds the one List would save, the first part most
 * of the box's packages share. An admin's own takes Save. It stays as it
 * is while an index lists the box under it, or holds its request.
 */
function PublisherName({ saved, suggested, held }: { saved: string | undefined; suggested: string | undefined; held: { on: string; state: "listed" | "waiting" } | undefined }) {
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();
  const value = draft ?? saved ?? suggested ?? "";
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

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className={`${card} flex flex-col gap-3 p-5`}
    >
      <label htmlFor="publisher-name" className="text-[14px] text-ink-2">
        Publisher name. Your packages are listed under it.
      </label>
      <div className="flex flex-wrap items-center gap-3">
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
          className={`${fieldClass} min-w-0 flex-1 font-mono text-[14px] disabled:text-ink-3`}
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
            <span className="text-ink-3">{held.state === "listed" ? `Take it off ${held.on} to change it.` : `Withdraw the request on ${held.on} to change it.`}</span>
          ) : (
            <span className="text-ink-2">Saved.</span>
          )}
        </p>
      )}
    </form>
  );
}

// ── the box's listing ───────────────────────────────────────────────────

/**
 * One line per index the box follows (an index strut, which takes
 * requests): the box's name there and how it stands, with List, Update
 * (the box's packages changed since), Take off or Withdraw. A line shows
 * once there is something to list, or something listed.
 */
function Listing({ name, wanted, lines, packages }: { name: string | undefined; wanted: Record<string, string>; lines: ListingLine[]; packages: number }) {
  const some = Object.keys(wanted).length > 0;
  const shown = lines.filter((l) => l.requests && (some || l.listed || l.asked?.status === "pending"));
  if (!lines.length) {
    return some ? (
      <p className="text-[14px] text-ink-2">
        To list your packages, follow an index on{" "}
        <Link href="/packages#indexes" className="text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-ink-3">
          Packages
        </Link>
        .
      </p>
    ) : null;
  }
  if (!shown.length || !name) {
    // A name none of the box's packages has: nothing to list under it.
    return name && packages > 0 && !some ? (
      <p className="text-[14px] text-ink-2">
        None of your packages start with <code className="font-mono">{name}/</code>.
      </p>
    ) : null;
  }
  return (
    <ul aria-label="Listed on" className={`${card} divide-y divide-rule-soft`}>
      {shown.map((l) => (
        <ListingRow key={l.index} name={name} line={l} wanted={wanted} />
      ))}
    </ul>
  );
}

function ListingRow({ name, line, wanted }: { name: string; line: ListingLine; wanted: Record<string, string> }) {
  const s = listingState(line, wanted, name);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const run = (act: () => Promise<{ error?: string }>) =>
    start(async () => {
      setError(undefined);
      const r = await act();
      if (r.error !== undefined) setError(r.error);
    });
  const list = () => run(() => listBox(line.index));
  const off = () => run(() => unlistBox(line.index));
  const dot =
    s.state === "listed"
      ? ({ tone: "ok", label: "Listed" } as const)
      : s.state === "waiting"
        ? ({ tone: "pending", label: "Waiting for approval" } as const)
        : s.state === "held"
          ? ({ tone: "attention", label: "Name held by another key" } as const)
          : s.state === "refused"
            ? ({ tone: "attention", label: "Refused" } as const)
            : null;

  return (
    <li className="flex flex-col gap-1.5 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[14px]">
          <span className="text-ink">
            <code className="font-mono">{name}</code> <span className="text-ink-2">on {line.label ?? line.index}</span>
          </span>
          {dot && (
            <span className="text-[13px]">
              <Dot tone={dot.tone} label={dot.label} />
            </span>
          )}
        </span>
        <span className="flex items-center gap-2">
          {(s.state === "listed" || s.state === "waiting") && s.stale && (
            <button type="button" disabled={pending} onClick={list} className={small}>
              Update
            </button>
          )}
          {s.state === "listed" && (
            <button type="button" disabled={pending} onClick={off} className={small}>
              Take off
            </button>
          )}
          {s.state === "waiting" && (
            <button type="button" disabled={pending} onClick={off} className={small}>
              Withdraw
            </button>
          )}
          {(s.state === "none" || s.state === "refused" || s.state === "failed") && (
            <button type="button" disabled={pending} onClick={list} className={`${buttonClass.primary} h-8 px-3 text-[13px]`}>
              {pending ? "Listing…" : "List"}
            </button>
          )}
        </span>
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

// ── add one ─────────────────────────────────────────────────────────────

/**
 * Add a package by its repository: strut opens the branch, installs it,
 * and takes changes to it for a commit back. What is wrong with the
 * address is said before anything is sent.
 */
function AddPackage({ connect, onAdded }: { connect: ConnectOffer[]; onAdded: (r: PackageRepo) => void }) {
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
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className={`${card} flex flex-col gap-3 p-5`}
    >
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
      <div className="flex flex-wrap items-center justify-between gap-3">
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
        <button type="submit" disabled={pending || !ref.trim()} className={`${buttonClass.secondary} h-10 px-4 text-[14px]`}>
          {pending ? "Adding…" : "Add"}
        </button>
      </div>
      {error?.offer && <ConnectLine offer={error.offer} then="try again" back={BACK} />}
      {added && <KeysNeeded names={added.missingSecrets} />}
    </form>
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
function PackageRow(props: { repo: PackageRepo; connect: ConnectOffer[]; onClosed: () => void }) {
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
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <code className="font-mono text-[14px] break-all text-ink">{r.package}</code>
          <span className="text-[13px] break-all text-ink-3">
            {repoWhere(r)} @ {r.branch} · at <span className="font-mono text-[12.5px]">{short(r.commit)}</span>
          </span>
        </div>
        <span className="text-[13px]">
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
        </span>
      </div>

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

// ── team packages ───────────────────────────────────────────────────────

export interface TeamPackagesProps {
  membersPush: MembersPush;
  rows: TeamRow[];
  /** Who pushed, by their actor here. */
  people: Record<string, string>;
}

/**
 * What the team pushes to the box from their own machines (strut
 * `plans/private-registry.md` §2.5): whether members may push, and one row
 * per package in the box's catalog with its latest, what was released,
 * and each push that waits for review. Release, Roll back, Merge and
 * Decline are an admin's.
 */
function TeamPackages({ membersPush, rows, people }: TeamPackagesProps) {
  return (
    <section aria-labelledby="team-packages" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <SectionLabel id="team-packages">Team packages</SectionLabel>
        <MembersCanPush value={membersPush} />
      </div>
      {rows.length === 0 ? (
        <p className={empty}>No team packages yet.</p>
      ) : (
        <ul className={`${card} divide-y divide-rule-soft`}>
          {rows.map((r) => (
            <TeamPackageRow key={r.package} row={r} people={people} />
          ))}
        </ul>
      )}
    </section>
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

/** "Members can push": Off, Review first or On, saved as it is chosen. */
function MembersCanPush({ value }: { value: MembersPush }) {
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
        <span id="members-push" className="text-[13.5px] text-ink-2">
          Members can push
        </span>
        <div role="radiogroup" aria-labelledby="members-push" aria-busy={pending} className="inline-flex rounded-[10px] border border-rule-strong bg-surface p-0.5">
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
 * One package: Latest (what members' pushes brought in) with Release when
 * it isn't what was released; Released, with Roll back to a release before
 * it; and each push that waits, with Review. A push made before the latest
 * moved is out of date: it can be declined, never merged.
 */
function TeamPackageRow({ row: r, people }: { row: TeamRow; people: Record<string, string> }) {
  const [reviewing, setReviewing] = useState<TeamRow["waiting"][number]>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const release = (to: TeamRelease) =>
    start(async () => {
      setError(undefined);
      const x = await releasePackage(r.package, to.digest);
      if (x.error !== undefined) setError(x.error);
    });
  const same = !!r.latest && r.latest.digest === r.released?.digest;
  const rollBack = r.released && r.earlier.length > 0 ? <RollBack to={r.earlier} disabled={pending} onPick={release} /> : null;

  return (
    <li className="flex flex-col gap-2 px-5 py-4 md:flex-row md:gap-6">
      <code className="font-mono text-[14px] break-all text-ink md:w-48 md:shrink-0 md:pt-1">{r.package}</code>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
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
        {error && (
          <p role="alert" className="text-[13.5px] break-words text-warn">
            {error}
          </p>
        )}
      </div>
      {reviewing && <ReviewDialog pkg={r.package} push={reviewing} people={people} onClose={() => setReviewing(undefined)} />}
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
