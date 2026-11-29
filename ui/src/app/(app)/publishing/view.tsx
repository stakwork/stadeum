"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass } from "@/components/form";
import { Modal } from "@/components/modal";
import { SectionLabel } from "@/components/page-header";
import { Dot } from "@/components/state";
import { parseRepositoryRef, repoConnectFor, repoEdits, repoWhere, shortName, type ConnectOffer } from "@/lib/packages";
import { canList, listingState, type ListingState } from "@/lib/publishing";
import type { ListingLine, PackageRepo, PackageRepoCommit, PackageRepoDiff } from "@/lib/strut/client";
import { card, ConnectLine, empty, KeysNeeded, small } from "../packages/parts";
import { closeRepo, commitRepo, editRepository, listPackage, pullRepo, repoChanges, unlistPackage } from "./actions";

/** Where the connect seam brings a person back. */
const BACK = "/publishing";

/**
 * The page: "Your packages", the repositories the box works on (strut
 * `specs/API.md` §16, "Working on a repository"), one more added by its
 * repository above them. Each is changed here by anyone, from any door
 * (the builder, Jamie, an app's own pages), committed back by an admin,
 * and listed on each index the box follows.
 */
export function PublishingView(props: {
  repos: PackageRepo[];
  /** The box's publisher name, once set. */
  name: string | undefined;
  /** One line per index the box follows; null when strut couldn't say. */
  listings: ListingLine[] | null;
  /** The accounts a person can connect here, for a repository strut couldn't read or push to. */
  connect: ConnectOffer[];
}) {
  const { listings, connect } = props;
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

  return (
    <section aria-labelledby="your-packages" className="flex flex-col gap-3">
      <SectionLabel id="your-packages">Your packages</SectionLabel>
      <AddPackage connect={connect} onAdded={onAdded} />
      {notice && (
        <p aria-live="polite" className="rounded-xl bg-ok-soft px-4 py-3 text-[13.5px] text-ink-2">
          {notice}
        </p>
      )}
      {repos.length === 0 ? (
        <p className={empty}>No packages yet.</p>
      ) : (
        <>
          <ul className={`${card} divide-y divide-rule-soft`}>
            {repos.map((r) => (
              <PackageRow
                key={r.package}
                repo={r}
                name={props.name}
                listings={listings}
                connect={connect}
                onClosed={() => {
                  setClosed((now) => new Set(now).add(r.package));
                  setNotice(`Closed ${r.package}. It stays installed.`);
                }}
              />
            ))}
          </ul>
          {listings === null ? (
            <p className="text-[13.5px] text-ink-3">The indexes can’t be read now.</p>
          ) : listings.length === 0 ? (
            <p className="text-[13.5px] text-ink-3">
              To list these, follow an index on{" "}
              <Link href="/packages#indexes" className="text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-ink-3">
                Packages
              </Link>
              .
            </p>
          ) : null}
        </>
      )}
    </section>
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
        Add one by its git repo. Add @branch or #folder if needed.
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
          ) : (
            <span className="text-ink-3">Change it here, then commit back to the branch.</span>
          )}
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

/**
 * One package: the repo and branch, the commit installed, what changed
 * here since, how it stands on each index the box follows, and Commit…,
 * Pull and Close.
 */
function PackageRow(props: { repo: PackageRepo; name: string | undefined; listings: ListingLine[] | null; connect: ConnectOffer[]; onClosed: () => void }) {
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
          ) : (
            <Dot tone="ok" label="No changes" />
          )}
        </span>
      </div>

      {edits.length > 0 && (
        <ul aria-label="Changed here" className="flex flex-wrap gap-x-3 gap-y-1.5 text-[13px] text-ink-2">
          {edits.map((e) => (
            <li key={`${e.kind}:${e.name}`} className="inline-flex items-center gap-1.5" title={`${e.kind} ${e.name}`}>
              <span className="font-mono">{shortName(r.package, e.name)}</span>
              <Mark mark={e.mark} />
            </li>
          ))}
        </ul>
      )}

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

      {props.listings && props.listings.length > 0 && <Listings pkg={r.package} name={props.name} lines={props.listings} />}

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

// ── listed on each index ────────────────────────────────────────────────

/** How a package stands on each index the box follows; none for a package under another name than the box's. */
function Listings({ pkg, name, lines }: { pkg: string; name: string | undefined; lines: ListingLine[] }) {
  if (!canList(pkg, name)) return name ? <p className="text-[13px] text-ink-3">Only {name}/ packages can be listed from this box.</p> : null;
  return (
    <ul aria-label="Indexes" className="flex flex-col gap-2 border-t border-rule-soft pt-3">
      {lines.map((l) => (
        <ListingRow key={l.index} pkg={pkg} line={l} />
      ))}
    </ul>
  );
}

const STATE_DOTS: Partial<Record<ListingState["state"], { tone: "ok" | "attention" | "pending"; label: string }>> = {
  listed: { tone: "ok", label: "Listed" },
  waiting: { tone: "pending", label: "Waiting for approval" },
  held: { tone: "attention", label: "Name held by another key" },
  refused: { tone: "attention", label: "Refused" },
};

function ListingRow({ pkg, line }: { pkg: string; line: ListingLine }) {
  const label = line.label ?? line.index;
  const s = listingState(line, pkg);
  const dot = STATE_DOTS[s.state];
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  const list = () =>
    start(async () => {
      setError(undefined);
      const r = await listPackage(pkg, line.index);
      if (r.error !== undefined) setError(r.error);
    });
  const takeOff = () =>
    start(async () => {
      setError(undefined);
      const r = await unlistPackage(pkg, line.index);
      if (r.error) setError(r.error);
      setAsking(false);
    });
  const words = s.state === "waiting" || s.state === "refused" || s.state === "failed" ? s.words : undefined;

  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
          <span className="text-ink">{label}</span>
          {dot && <Dot tone={dot.tone} label={dot.label} />}
        </span>
        <span className="flex items-center gap-2">
          {s.state === "listed" && !asking && (
            <button type="button" disabled={pending} onClick={() => setAsking(true)} className={small}>
              Take off
            </button>
          )}
          {s.state === "listed" && asking && (
            <>
              <button type="button" disabled={pending} onClick={() => setAsking(false)} className={buttonClass.quiet}>
                Cancel
              </button>
              <button type="button" disabled={pending} onClick={takeOff} className={small}>
                {pending ? "Taking off…" : "Take off"}
              </button>
            </>
          )}
          {s.state === "waiting" && (
            <button type="button" disabled={pending} onClick={takeOff} className={small}>
              {pending ? "Withdrawing…" : "Withdraw"}
            </button>
          )}
          {(s.state === "none" || s.state === "refused" || s.state === "failed") && (
            <button type="button" disabled={pending} onClick={list} className={small}>
              {pending ? "Asking…" : `List on ${label}`}
            </button>
          )}
        </span>
      </div>
      {s.state === "by-hand" && <p className="text-[13px] text-ink-3">Only its operator lists packages there.</p>}
      {words && <p className={`text-[13px] break-words ${s.state === "failed" ? "text-warn" : "text-ink-3"}`}>{words}</p>}
      {line.cardError && <p className="text-[13px] break-words text-ink-3">Can’t be read now.</p>}
      {asking && <p className="text-[13px] text-ink-2">Take it off {label}? New boxes stop finding it. Boxes that have it keep it.</p>}
      {error && (
        <p role="alert" className="text-[13.5px] break-words text-warn">
          {error}
        </p>
      )}
    </li>
  );
}

// ── commit ──────────────────────────────────────────────────────────────

/**
 * Commit, asked first: the files it would push (strut writes the changes
 * made here into its copy and says what differs), a message, and where it
 * goes: straight to the branch (the default), or a new branch with a pull
 * request into it. Strut commits as this admin and pushes with their own
 * account. A refusal shows in plain words, with the account to connect
 * when strut couldn't push with theirs.
 */
function CommitDialog({ repo: r, connect, onClose }: { repo: PackageRepo; connect: ConnectOffer[]; onClose: () => void }) {
  const [changes, setChanges] = useState<PackageRepoDiff | null>(null);
  const [message, setMessage] = useState("");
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

      {changes === null ? (
        !failed && <p className="text-[13.5px] text-ink-3">Reading the changes…</p>
      ) : changes.files.length === 0 ? (
        <p className="text-[13.5px] text-ink-3">No file changes since {short(r.commit)}.</p>
      ) : (
        <div className="flex flex-col gap-2">
          <ul aria-label="Files" className="flex max-h-[200px] flex-col gap-1 overflow-y-auto text-[13px]">
            {changes.files.map((f) => (
              <li key={f.path} className="flex items-center gap-2">
                <Mark mark={FILE_MARKS[f.status]} />
                <span className="min-w-0 font-mono break-all text-ink-2">{f.path}</span>
              </li>
            ))}
          </ul>
          {changes.patch && (
            <details className="text-[13px]">
              <summary className="text-ink-2">Show the diff{changes.truncated ? " (cut short)" : ""}</summary>
              <pre className="mt-2 max-h-[280px] overflow-auto rounded-lg bg-raised p-3 font-mono text-[12px] leading-[1.5] text-ink-2">{changes.patch}</pre>
            </details>
          )}
        </div>
      )}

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
