"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass } from "@/components/form";
import { Modal } from "@/components/modal";
import { SectionLabel } from "@/components/page-header";
import { Dot, type Tone } from "@/components/state";
import { relativeTime } from "@/lib/format";
import {
  boxSecrets,
  bringsWords,
  canWords,
  changesWords,
  connectFor,
  explainRefusal,
  followedBySource,
  followedFrom,
  followedHome,
  followedState,
  hitSecrets,
  homeWords,
  hostOf,
  itemsByKind,
  linkIndexState,
  parseRepositoryRef,
  refusalCode,
  shortKey,
  shortName,
  SOFTWARE_REF,
  SOFTWARE_WORDS,
  softwareOf,
  type ConnectOffer,
  type Followed,
  type ImageNeed,
  type InstallLink,
  type InstallWatch,
} from "@/lib/packages";
import type { InstalledPackage, PackageHit, PackageIndex, PackageRepo, PackageSearch, PeerHit, RepoFork, UninstallResult } from "@/lib/strut/client";
import {
  checkFollowed,
  findPackages,
  followedProgress,
  followFromStadeum,
  followIndex,
  followRepository,
  forksOf,
  install,
  installFork,
  installFromRepository,
  uninstall,
  unfollow,
} from "./actions";
import { InstallBar, Installing, useInstallWatch } from "./install-progress";
import { HomeCommitDialog } from "./commit";
import { card, empty, ImagesNeeded, ImagesNeededFor, KeysNeeded, SecretField, small, ConnectLine, usePackageStatus, Warnings } from "./parts";

type Installed = InstalledPackage & { needs: string[]; imageNeeds: ImageNeed[] };
/** Followed from this page: what strut answered, and the read it started (`n`: which follow it was). */
type Started = { f: Followed; n: number; before?: string };
type Found = PackageSearch;
/** A row's state: a dot and a word. */
type RowState = { tone: Tone; label: string };

/**
 * The page: what the box takes from others. Find at the top (the store and
 * the linked Stadeums), with Add from a repository beside it; the store's
 * link when it brought the admin here; the installs going on; then one
 * list, On this Stadeum: each package by its home, what it needs, and
 * what can be done behind the row. Install and Uninstall each ask first;
 * the link only ever opens the question. What is kept or worked on here is
 * on Publishing.
 */
export function PackagesView(props: {
  link: InstallLink | null;
  installing: InstallWatch[];
  installed: Installed[];
  secretsKnown: boolean;
  /** What the box follows; null when strut couldn't say. */
  followed: Followed[] | null;
  /** The ones strut is installing a release of now. */
  reading: string[];
  /** The packages opened here as git repos: Publishing's, so not listed here. */
  editing: PackageRepo[];
  /** The accounts a person can connect here, for a repository strut couldn't read. */
  connect: ConnectOffer[];
  /** The linked Stadeums' names, by strut's peer id. */
  peers: Record<string, string>;
  indexes: PackageIndex[];
  initial: Found | null;
}) {
  const { link, indexes, editing, peers } = props;
  // The page drew from the light list; each package's full status is read here, in the background, and merged in.
  const { status: statusNow, failed: statusFailed, reload } = usePackageStatus();
  const installed = useMemo(
    () => (statusNow ? props.installed.map((p) => ({ ...p, needs: statusNow.needs[p.package] ?? p.needs })) : props.installed),
    [props.installed, statusNow],
  );
  const changes = statusNow?.changes ?? {};
  const statusLoading = statusNow === null && !statusFailed;
  // Followed here and not yet in the page's reading of strut, each with the read it started; stopped here, and gone from it.
  const [followedNow, setFollowedNow] = useState<Started[]>([]);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const known = new Set((props.followed ?? []).map((f) => f.id));
  const followed =
    props.followed && [...props.followed, ...followedNow.filter((s) => !known.has(s.f.id)).map((s) => s.f)].filter((f) => !gone.has(f.id));
  const onFollowed = (f: Followed, before?: string) => {
    setFollowedNow((now) => [...now.filter((x) => x.f.id !== f.id), { f, n: now.length + 1, ...(before ? { before } : {}) }]);
    setGone((now) => {
      const next = new Set(now);
      next.delete(f.id);
      return next;
    });
  };
  const byName = useMemo(() => new Map(installed.map((p) => [p.package, p])), [installed]);
  const indexLabel = (id: string) => indexes.find((i) => i.id === id)?.label ?? id;

  // The link's package, as the indexes list it: from the link's index when it names one.
  const linkState = link?.index ? linkIndexState(link.index, indexes) : null;
  const linkHit = (found: Found | null) =>
    link ? found?.hits.find((h) => h.package === link.pkg && (linkState?.state !== "followed" || h.index === linkState.id)) : undefined;
  const opensAtOnce = !!link && (!link.index || linkState?.state === "followed") && !byName.has(link.pkg);
  const [reviewing, setReviewing] = useState<PackageHit | null>(() => (opensAtOnce ? (linkHit(props.initial) ?? null) : null));
  const [found, setFound] = useState<Found | null>(props.initial);
  const [adding, setAdding] = useState(false);

  // The installs this page follows: those strut was running when the page
  // was read (again after each install ends), and one whose dialog was
  // closed before it ended. Each stays until dismissed.
  const [following, setFollowing] = useState<InstallWatch[]>(props.installing);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [inDialog, setInDialog] = useState<string | null>(null);
  useEffect(() => {
    setFollowing((now) => [...now, ...props.installing.filter((w) => !now.some((f) => f.id === w.id))]);
  }, [props.installing]);
  const follow = (w: InstallWatch) => setFollowing((now) => [...now.filter((f) => f.id !== w.id), w]);

  return (
    <>
      <Find
        initialQuery={link?.pkg ?? ""}
        found={found}
        onFound={setFound}
        installed={byName}
        followed={followed ?? []}
        indexLabel={indexLabel}
        peers={peers}
        onInstall={setReviewing}
        onFollowed={onFollowed}
        aside={
          <button type="button" onClick={() => setAdding(true)} className={`${buttonClass.secondary} h-10 shrink-0 px-4 text-[14px]`}>
            Add from a repository
          </button>
        }
      />

      {link && (
        <StoreLink
          link={link}
          state={linkState}
          installed={byName.get(link.pkg)}
          hit={linkHit(found)}
          searched={found !== null}
          follows={indexes.length > 0}
          onFollowed={async (index) => {
            const r = await findPackages(link.pkg);
            if ("error" in r) return r.error;
            setFound(r);
            const hit = r.hits.find((h) => h.package === link.pkg && h.index === index);
            if (!hit) return `Followed. ${index} doesn’t list ${link.pkg} yet.`;
            if (!byName.has(link.pkg)) setReviewing(hit);
            return undefined;
          }}
          onReview={setReviewing}
        />
      )}

      <Installing
        installs={following.filter((w) => w.id !== inDialog && !dismissed.has(w.id))}
        onDismiss={(id) => setDismissed((now) => new Set(now).add(id))}
      />

      <OnThisStadeum
        statusLoading={statusLoading}
        installed={installed}
        changes={changes}
        secretsKnown={props.secretsKnown}
        followed={followed}
        editing={editing}
        peers={peers}
        reading={props.reading}
        started={followedNow}
        connect={props.connect}
        onFollowed={onFollowed}
        onGone={(id) => setGone((now) => new Set(now).add(id))}
        onCommitted={reload}
      />

      {adding && <FromRepository connect={props.connect} onFollowed={onFollowed} onClose={() => setAdding(false)} />}

      {reviewing && (
        <InstallDialog
          key={`${reviewing.index}:${reviewing.package}`}
          hit={reviewing}
          indexLabel={indexLabel(reviewing.index)}
          installed={byName.get(reviewing.package)}
          onStarted={setInDialog}
          onClose={(going) => {
            if (going) follow(going);
            setInDialog(null);
            setReviewing(null);
          }}
        />
      )}
    </>
  );
}

// ── the store's link ────────────────────────────────────────────────────

/**
 * What the store's Install link asked for. When the box does not follow
 * the link's index, following it comes first, with its key shown: the key
 * is what names are checked against from then on. A key filed under the
 * same address already is never replaced from a link.
 */
function StoreLink(props: {
  link: InstallLink;
  state: ReturnType<typeof linkIndexState> | null;
  installed: Installed | undefined;
  hit: PackageHit | undefined;
  searched: boolean;
  follows: boolean;
  /** After following: the index's id. Answers what to say, if anything. */
  onFollowed: (index: string) => Promise<string | undefined>;
  onReview: (hit: PackageHit) => void;
}) {
  const { link, state, installed, hit } = props;
  const router = useRouter();
  const [note, setNote] = useState<string>();
  const [pending, start] = useTransition();
  const follow = () =>
    start(async () => {
      setNote(undefined);
      const r = await followIndex(link.index!.key, link.index!.url);
      if (r.error !== undefined) return setNote(r.error);
      if (r.index.error) return setNote(`Followed, but the index couldn’t be read: ${r.index.error}`);
      setNote(await props.onFollowed(r.index.id));
    });

  let body: React.ReactNode;
  if (state?.state === "new") {
    body = (
      <>
        <p>
          To install <code className="font-mono text-ink">{link.pkg}</code>, first follow the index at{" "}
          <b className="font-medium text-ink">{hostOf(link.index!.url)}</b>. Only follow it if you trust this key.
        </p>
        <KeyBlock value={link.index!.key} />
        <p className="text-[13px] text-ink-3">{link.index!.url}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={pending} onClick={follow} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
            {pending ? "Following…" : "Follow this index"}
          </button>
        </div>
      </>
    );
  } else if (state?.state === "clash") {
    body = (
      <>
        <p>
          You already follow the index at <b className="font-medium text-ink">{hostOf(link.index!.url)}</b> with a different key (
          <code className="font-mono">{shortKey(state.key)}</code>). To switch keys, remove it under Indexes first.
        </p>
        <KeyBlock value={link.index!.key} label="The new key" />
      </>
    );
  } else if (installed) {
    body = (
      <p>
        <code className="font-mono text-ink">{link.pkg}</code> is installed here{installed.version ? `, version ${installed.version}` : ""}.
      </p>
    );
  } else if (hit) {
    body = (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          <code className="font-mono text-ink">{link.pkg}</code> {hit.version} is available.
        </p>
        <button type="button" onClick={() => props.onReview(hit)} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
          Review and install
        </button>
      </div>
    );
  } else {
    body = (
      <p>
        {!props.follows ? (
          <>
            Follow an index under Indexes to find <code className="font-mono text-ink">{link.pkg}</code>.
          </>
        ) : props.searched ? (
          <>
            No index you follow lists <code className="font-mono text-ink">{link.pkg}</code>.
          </>
        ) : (
          "Strut isn’t answering."
        )}
      </p>
    );
  }

  return (
    <section aria-label="From the store" className={`${card} relative flex flex-col gap-3 p-5 text-[14px] text-ink-2 md:p-6`}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-[12px] font-semibold tracking-[0.06em] text-ink-3 uppercase">From the store</span>
        <button type="button" onClick={() => router.replace("/packages")} aria-label="Dismiss" className="-m-1 grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-raised hover:text-ink">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
            <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
          </svg>
        </button>
      </div>
      {body}
      {note && (
        <p role="alert" className="text-[13.5px] text-warn">
          {note}
        </p>
      )}
    </section>
  );
}

function KeyBlock({ value, label = "Its key" }: { value: string; label?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[12.5px] text-ink-3">{label}</span>
      <code className="rounded-lg bg-raised px-3 py-2 font-mono text-[13px] break-all text-ink select-all">{value}</code>
    </div>
  );
}

// ── on this Stadeum ─────────────────────────────────────────────────────

/** How often a read of something the box follows is looked at again. */
const READ_POLL_MS = 1000;

/** "Needs GITHUB_TOKEN", "Needs A and 1 more": the key a package waits for. */
const needsWords = (names: readonly string[]) => `Needs ${names[0]}${names.length > 1 ? ` and ${names.length - 1} more` : ""}`;

/** What an installed package still needs, or what changed here; nothing when neither. */
function packageState(p: Installed, changed: number): RowState | null {
  if (p.needs.length) return { tone: "attention", label: needsWords(p.needs) };
  if (p.imageNeeds.some((n) => n.state !== "added")) return { tone: "attention", label: "Needs an image" };
  if (changed) return { tone: "pending", label: changesWords(changed) };
  return null;
}

/**
 * A followed row's state: what stopped its last read, the key it waits
 * for, then what its package needs or what changed here, a change sent
 * home that waits for review there, else Up to date.
 */
function followedRowState(f: Followed, pkgs: readonly Installed[], changes: Readonly<Record<string, number>>): RowState {
  if (f.waiting) return { tone: "attention", label: needsWords(f.waiting.secrets) };
  const base = followedState(f);
  if (base.tone !== "ok") return base;
  for (const p of pkgs) {
    const s = packageState(p, changes[p.package] ?? 0);
    if (s) return s;
  }
  if (f.pushed?.length) return { tone: "pending", label: "Waiting for review" };
  return base;
}

/** The packages a followed thing installed, as the box has them now (a bundle's parts' too). */
const installedBy = (f: Followed, byName: ReadonlyMap<string, Installed>): Installed[] =>
  [...f.packages, ...(f.parts ?? []).flatMap((p) => p.packages)].flatMap((p) => byName.get(p.package) ?? []);

/**
 * One list: each package the box runs that is kept somewhere else, by its
 * home. Something followed (a linked Stadeum's package, a repository's
 * branch, Software with its parts) is a row of its own, read and checked
 * as it goes; a package installed once is a row too. A package kept here,
 * or opened here as a repository, is Publishing's.
 */
function OnThisStadeum(props: {
  statusLoading: boolean;
  installed: Installed[];
  changes: Record<string, number>;
  secretsKnown: boolean;
  followed: Followed[] | null;
  editing: PackageRepo[];
  peers: Record<string, string>;
  reading: string[];
  started: Started[];
  connect: ConnectOffer[];
  onFollowed: (f: Followed, before?: string) => void;
  onGone: (id: string) => void;
  /** After a Commit…: what changed here read again (the action has the page read strut again). */
  onCommitted: () => void;
}) {
  const { installed, followed, peers, changes } = props;
  const [committing, setCommitting] = useState<string | null>(null);
  const [notice, setNotice] = useState<string>();
  const [removing, setRemoving] = useState<Installed | null>(null);
  const byName = useMemo(() => new Map(installed.map((p) => [p.package, p])), [installed]);
  const reads = new Map(props.started.map((s) => [s.f.id, s]));

  // What another place keeps: not this box's own (Publishing's), nor a repository opened here.
  const theirs = (followed ?? []).filter((f) => !f.here);
  const software = softwareOf(theirs);
  const held = new Set(theirs.flatMap((f) => [f.id, ...(f.parts ?? []).map((p) => p.id)]).map((id) => `subscription:${id}`));
  const once = installed.filter(
    (p) =>
      p.door !== "repo" &&
      !(p.home && "here" in p.home) &&
      !props.editing.some((r) => r.package === p.package) &&
      !(p.source && (held.has(p.source.ref) || held.has(`subscription:${p.source.ref.slice("subscription:".length).split("/")[0]}`))),
  );
  const nameOf = (f: Followed) => f.package ?? f.packages[0]?.package ?? followedFrom(f);
  const rows = [
    ...theirs.filter((f) => f !== software).map((f) => ({ key: `f:${f.id}`, name: nameOf(f), f })),
    ...once.map((p) => ({ key: `p:${p.package}`, name: p.package, p })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  if (followed === null) return <p className={empty}>Strut isn’t answering.</p>;

  const followedRow = (f: Followed, isSoftware: boolean) => (
    <FollowedRow
      key={`${f.id}:${reads.get(f.id)?.n ?? 0}`}
      first={f}
      all={theirs}
      software={isSoftware}
      name={isSoftware ? "Software" : nameOf(f)}
      home={homeWords(followedHome(f), peers)}
      pkgs={installedBy(f, byName)}
      changes={changes}
      secretsKnown={props.secretsKnown}
      read={reads.get(f.id) ?? (props.reading.includes(f.id) ? { ...(f.checkedAt ? { before: f.checkedAt } : {}) } : undefined)}
      connect={props.connect}
      settled={!props.statusLoading}
      // Commit… on a linked Stadeum's package changed here (Decided 15): one from a repository isn't changed here.
      {...(f.peer && f.package && (changes[f.package] ?? 0) > 0 ? { onCommit: () => setCommitting(f.package!) } : {})}
      onGone={(uninstalled) => {
        props.onGone(f.id);
        setNotice(`${isSoftware ? "Removed Software" : `Stopped following ${nameOf(f)}`}.${uninstalled.length ? ` Uninstalled ${uninstalled.join(", ")}.` : ""}`);
      }}
    />
  );

  return (
    <section aria-labelledby="on-this-stadeum" className="flex flex-col gap-3">
      <SectionLabel id="on-this-stadeum">On this Stadeum</SectionLabel>
      {props.statusLoading ? (
        <p role="status" className="text-[12.5px] text-ink-2">
          Checking what each package still needs…
        </p>
      ) : null}
      {notice && (
        <p aria-live="polite" className="rounded-xl bg-ok-soft px-4 py-3 text-[13.5px] text-ink-2">
          {notice}
        </p>
      )}
      <ul className={`${card} divide-y divide-rule-soft`}>
        {software ? followedRow(software, true) : <AddSoftware onFollowed={props.onFollowed} />}
        {rows.map((r) =>
          "f" in r ? (
            followedRow(r.f, false)
          ) : (
            <Row
              key={r.key}
              name={r.p.package}
              version={r.p.version}
              home={homeWords(r.p.home, peers)}
              state={packageState(r.p, changes[r.p.package] ?? 0) ?? { tone: "ok", label: "Installed" }}
              // The keys it needs are the light list's guess until the full status is read.
              open={(!props.statusLoading && r.p.needs.length > 0) || r.p.imageNeeds.some((n) => n.state !== "added")}
            >
              <PackageDetails p={r.p} secretsKnown={props.secretsKnown} />
              {r.p.door !== "distro" && (
                <div className="flex justify-end">
                  <button type="button" onClick={() => setRemoving(r.p)} className={small}>
                    Uninstall
                  </button>
                </div>
              )}
            </Row>
          ),
        )}
      </ul>
      {committing && (
        <HomeCommitDialog
          pkg={committing}
          peers={peers}
          onClose={(done) => {
            setCommitting(null);
            if (done) props.onCommitted();
          }}
        />
      )}
      {removing && (
        <UninstallDialog
          pkg={removing}
          goes={imagesGoing(removing, installed)}
          onClose={() => setRemoving(null)}
          onDone={(kept) => {
            setNotice(`Uninstalled ${removing.package}.${kept.length ? ` Kept edits to ${kept.map((k) => k.name).join(", ")}.` : ""}`);
            setRemoving(null);
          }}
        />
      )}
    </section>
  );
}

/**
 * A row: the package, where it is kept, and how it stands; behind it, what
 * it holds and needs and what can be done. It opens by itself when it needs
 * the admin, on the first look or once a later one says so, and stays as
 * the admin leaves it.
 */
function Row(props: { id?: string; name: string; mono?: boolean; version?: string; home: string; state: RowState; open?: boolean; action?: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(!!props.open);
  const [opened, setOpened] = useState(!!props.open);
  if (props.open && !opened) {
    setOpened(true);
    setOpen(true);
  }
  return (
    <li id={props.id} className="scroll-mt-6">
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3.5 transition-colors duration-150 hover:bg-raised/60 [&::-webkit-details-marker]:hidden">
          <span className={`min-w-0 flex-[2_1_14rem] break-all text-ink ${props.mono === false ? "text-[14.5px]" : "font-mono text-[14px]"}`}>
            {props.name}
            {props.version && <span className="ml-2 font-sans text-[13px] text-ink-3">{props.version}</span>}
          </span>
          <span className="min-w-0 flex-[1.4_1_10rem] text-[13px] break-all text-ink-2">{props.home}</span>
          <span className="ml-auto flex shrink-0 items-center gap-3 text-[13px]">
            <Dot tone={props.state.tone} label={props.state.label} />
            {props.action}
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden className="text-ink-3 transition-transform duration-150 group-open:rotate-180">
              <path d="M3 4.5l3 3 3-3" />
            </svg>
          </span>
        </summary>
        <div className="flex flex-col gap-3 px-5 pt-1 pb-4">{props.children}</div>
      </details>
    </li>
  );
}

/** What an installed package holds, the keys it still needs (each settable here) or has, and its images. */
function PackageDetails({ p, secretsKnown, named }: { p: Installed; secretsKnown: boolean; named?: boolean }) {
  return (
    <div className="flex flex-col gap-3">
      {named && (
        <span className="font-mono text-[13.5px] text-ink">
          {p.package}
          {p.version && <span className="ml-2 font-sans text-[12.5px] text-ink-3">{p.version}</span>}
        </span>
      )}
      <Items pkg={p} />
      {p.needs.length > 0 ? (
        <div className="flex flex-col gap-3 rounded-[12px] bg-warn-soft px-4 py-3.5">
          <p className="text-[13.5px] text-ink-2">Needs {p.needs.length === 1 ? "a key" : "keys"} to run:</p>
          {p.needs.map((name) => (
            <SecretField key={name} name={name} />
          ))}
        </div>
      ) : boxSecrets(p).length > 0 ? (
        <p className="text-[13px] text-ink-3">
          {secretsKnown || p.missing ? "Keys set: " : "Keys: "}
          <span className="font-mono">{boxSecrets(p).join(", ")}</span>
        </p>
      ) : null}
      <ImagesNeeded pkg={p.package} needs={p.imageNeeds} />
      {p.imageNeeds
        .filter((n) => n.state === "added")
        .map((n) => (
          <p key={n.want.name} className="text-[13px] text-ink-3">
            Image: <span className="font-mono">{n.want.name}</span>
            {p.missing?.images?.includes(n.want.name) && " · not answering yet"}
          </p>
        ))}
    </div>
  );
}

// ── Software ────────────────────────────────────────────────────────────

/**
 * Software before it is added (`plans/software.md` §4): one row, its one
 * sentence, and Add, which follows one bundle's repository as this admin.
 * Once added it is a followed row like any other, opening to its parts.
 */
function AddSoftware({ onFollowed }: { onFollowed: (f: Followed, before?: string) => void }) {
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const add = () =>
    start(async () => {
      setError(undefined);
      const out = await followRepository(SOFTWARE_REF);
      if (out.error !== undefined) return setError(out.error);
      onFollowed(out.followed, out.before);
    });
  return (
    <li className="flex flex-col gap-2 px-5 py-3.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="min-w-0 flex-[2_1_14rem] text-[14.5px] text-ink">Software</span>
        <span className="min-w-0 flex-[1.4_1_10rem] text-[13px] text-ink-2">{SOFTWARE_WORDS}</span>
        <button type="button" disabled={pending} onClick={add} className={`${small} ml-auto`}>
          {pending ? "Adding…" : "Add Software"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-[13.5px] break-words text-warn">
          {error}
        </p>
      )}
    </li>
  );
}

// ── from a repository ───────────────────────────────────────────────────

/** How a repository's package comes in: once, or followed. Opening one to edit here and commit back is on Publishing. */
type Way = "once" | "follow";
const WAYS: ReadonlyArray<{ way: Way; label: string; words: string; button: string; going: string }> = [
  { way: "once", label: "Install once", words: "Installs it once, as it is now.", button: "Install", going: "Installing…" },
  { way: "follow", label: "Follow", words: "Installs each new commit on the branch.", button: "Follow", going: "Following…" },
];

/**
 * Add from a repository: a package's repository, given by its address.
 * Followed (the default), strut installs the branch's package and each new
 * commit's after it, as this admin's; once, it is one install. What is
 * wrong with the address is said before anything is sent.
 */
function FromRepository({ connect, onFollowed, onClose }: { connect: ConnectOffer[]; onFollowed: (f: Followed, before?: string) => void; onClose: () => void }) {
  const [ref, setRef] = useState("");
  const [way, setWay] = useState<Way>("follow");
  const [error, setError] = useState<string>();
  const [followed, setFollowed] = useState<string>();
  const [pending, start] = useTransition();
  const chosen = WAYS.find((w) => w.way === way)!;
  const { watch, follow, note } = useInstallWatch(null);
  const going = !!watch && (watch.status === "queued" || watch.status === "running") && !note?.final;

  const submit = () => {
    const r = parseRepositoryRef(ref);
    if ("error" in r) return setError(r.error);
    start(async () => {
      setError(undefined);
      setFollowed(undefined);
      if (way === "follow") {
        const out = await followRepository(ref);
        if (out.error !== undefined) return setError(out.error);
        onFollowed(out.followed, out.before);
        setRef("");
        setFollowed(out.followed.ref);
        return;
      }
      const out = await installFromRepository(ref);
      if (out.status === undefined) return setError(out.error);
      follow(out);
    });
  };
  // The address goes once its package is in.
  const landed = watch?.status === "done";
  useEffect(() => {
    if (landed) setRef("");
  }, [landed]);

  const done = watch?.status === "done" ? watch.result : null;
  const failed = watch?.status === "failed" ? watch : null;
  const offer = failed ? connectFor(failed.code, failed.error, connect) : undefined;

  return (
    <Modal label="Add from a repository" onClose={pending ? () => {} : onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex flex-col gap-3"
      >
        <h2 className="text-[19px] font-medium">Add from a repository</h2>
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
        <fieldset className="flex flex-col gap-1.5">
          <legend className="sr-only">How to add it</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {WAYS.map((w) => (
              <label key={w.way} className="flex items-center gap-2 text-[14px] text-ink">
                <input
                  type="radio"
                  name="repository-way"
                  value={w.way}
                  checked={way === w.way}
                  disabled={pending}
                  onChange={() => {
                    setWay(w.way);
                    setError(undefined);
                  }}
                  className="size-4 accent-accent"
                />
                {w.label}
              </label>
            ))}
          </div>
          <span className="text-[13px] text-ink-3">{chosen.words}</span>
        </fieldset>
        <p aria-live="polite" className="min-w-0 text-[13px] break-words">
          {error ? (
            <span role="alert" className="text-warn">
              {error}
            </span>
          ) : followed ? (
            <span className="text-ink-2">
              Now following <code className="font-mono break-all">{followed}</code>.
            </span>
          ) : null}
        </p>
        {watch && (
          <div className="flex flex-col gap-3 border-t border-rule-soft pt-3">
            {going && <InstallBar watch={watch} label={`Installing ${watch.ref}`} />}
            {note && <p className={`text-[13px] ${note.final ? "text-warn" : "text-ink-3"}`}>{note.text}</p>}
            {done && (
              <p className="text-[14px] text-ink-2">
                {done.already ? "Already installed: " : "Installed "}
                <code className="font-mono text-ink">{done.package}</code>
                {done.version && !done.already ? `, version ${done.version}` : ""}.
              </p>
            )}
            {done && <KeysNeeded names={done.missingSecrets} />}
            {done && <ImagesNeededFor pkg={done.package} names={done.missingImages} />}
            {failed && (
              <p role="alert" className="text-[13.5px] break-words text-warn">
                {failed.error}
              </p>
            )}
            {offer && <ConnectLine offer={offer} then="install it again" />}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-1.5">
          <button type="button" disabled={pending} onClick={onClose} className={buttonClass.quiet}>
            {followed || done ? "Done" : "Cancel"}
          </button>
          <button type="submit" disabled={pending || going || !ref.trim()} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
            {pending ? chosen.going : chosen.button}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ── something followed ──────────────────────────────────────────────────

/** Whose it is, in a word or two. */
const whoseWords = (f: Followed) => (!f.actor ? "Nobody’s" : f.mine ? "Yours" : `${f.whose}’s`);

/**
 * Something the box follows (strut's subscriptions): a linked Stadeum's
 * package, a repository's branch, or a bundle, Software among them, its
 * parts inside. Its row says where it is kept and how it stands; behind
 * it, what strut last read and installed, whose it is, the keys it waits
 * for, and Check now and Stop following.
 */
function FollowedRow(props: {
  first: Followed;
  /** Everything the box follows: who holds a package this one leaves alone. */
  all: Followed[];
  software: boolean;
  name: string;
  home: string;
  pkgs: Installed[];
  changes: Record<string, number>;
  secretsKnown: boolean;
  read?: { before?: string };
  connect: ConnectOffer[];
  /** The full status is read: until then what its packages need is the light list's guess. */
  settled: boolean;
  onGone: (uninstalled: string[]) => void;
  /** Commit…, on a row with changes made here. */
  onCommit?: () => void;
}) {
  const { first, connect } = props;
  // While a read goes on: strut's record as the page last looked, and its install.
  const [live, setLive] = useState<Followed | null>(null);
  const [read, setRead] = useState<{ before?: string } | null>(props.read ?? null);
  const [install, setInstall] = useState<InstallWatch>();
  const [note, setNote] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  // A newer reading of the page wins over the last look, once no read is going on.
  const [seen, setSeen] = useState(first);
  if (seen !== first) {
    setSeen(first);
    if (!read) setLive(null);
  }
  const f = live ?? first;

  useEffect(() => {
    if (!read) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      if (!stopped) timer = setTimeout(look, READ_POLL_MS);
    };
    async function look() {
      if (stopped) return;
      if (document.visibilityState === "hidden") return again();
      const r = await followedProgress(first.id, read!.before).catch(() => ({ error: "Strut isn’t answering just now. Still trying.", retry: true }));
      if (stopped) return;
      if (r.error !== undefined) {
        setNote(r.error);
        return r.retry ? again() : setRead(null);
      }
      setNote(undefined);
      if (!r.followed) return setRead(null);
      setLive(r.followed);
      setInstall(r.install);
      if (r.followed.checkedAt && r.followed.checkedAt !== read!.before && !r.install) return setRead(null);
      again();
    }
    timer = setTimeout(look, 300);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [read, first.id]);

  const check = () =>
    start(async () => {
      setError(undefined);
      const r = await checkFollowed(f.id);
      if (r.error !== undefined) return setError(r.error);
      setRead({ ...(r.before ? { before: r.before } : {}) });
    });
  const stop = () =>
    start(async () => {
      setError(undefined);
      const r = await unfollow(f.id);
      if (r.error !== undefined) return setError(r.error);
      props.onGone(r.uninstalled);
    });
  // A key set here: the read it starts is followed in this row (a bundle's, once every part is read).
  const reread = () => setRead({ ...(f.checkedAt ? { before: f.checkedAt } : {}) });

  const state = read ? { tone: "pending" as const, label: "Reading…" } : followedRowState(f, props.pkgs, props.changes);
  const bundle = f.applied?.bundle;
  // A bundle installs a part at a time: the one going now, by the install's source.
  const installing = install && f.parts ? followedBySource([f], install.ref)?.part : undefined;
  const details = (p: Followed) =>
    p.packages.flatMap((x) => props.pkgs.find((i) => i.package === x.package) ?? []).map((i) => <PackageDetails key={i.package} p={i} secretsKnown={props.secretsKnown} named={!!f.parts} />);
  // What strut says of the read opens it at once; what its packages need, once the full status says so.
  const needsMe = state.tone === "attention" && (props.settled || followedState(f).tone === "attention");

  return (
    <Row
      name={props.name}
      mono={!props.software}
      home={props.home}
      state={state}
      open={needsMe}
      action={
        props.onCommit && (
          <button
            type="button"
            onClick={(e) => {
              // A button in the row's head: it opens the dialog, not the row.
              e.preventDefault();
              props.onCommit!();
            }}
            className={small}
          >
            Commit…
          </button>
        )
      }
    >
      {props.software && <p className="text-[14px] text-ink-2">{SOFTWARE_WORDS}</p>}
      <span className="text-[13px] text-ink-3">
        {bundle && (
          <>
            Bundle <span className="font-mono text-[12.5px]">{bundle.package}</span>
            {bundle.version ? ` ${bundle.version}` : ""} ·{" "}
          </>
        )}
        {whoseWords(f)}
        {f.checkedAt ? ` · checked ${relativeTime(f.checkedAt)}` : ""}
      </span>

      {read &&
        (install ? (
          <InstallBar watch={install} label={`Installing ${followedFrom(installing ?? f)}`} />
        ) : (
          <p className="text-[13px] text-ink-3">Checking…</p>
        ))}
      {note && <p className="text-[13px] text-ink-3">{note}</p>}

      {f.parts ? (
        <>
          <Problems f={f} read={!!read} connect={connect} again="add it again" />
          {f.parts.length > 0 && (
            <ul aria-label="Its parts" className="flex flex-col gap-3 border-l-2 border-rule-soft pl-4">
              {f.parts.map((p) => (
                <li key={p.id} className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                    <code className="min-w-0 font-mono text-[13px] break-all text-ink-2">{followedFrom(p)}</code>
                    <span className="text-[12.5px]">{installing?.id === p.id ? <Dot tone="pending" label="Installing…" /> : <Dot {...followedState(p)} />}</span>
                  </div>
                  <Release f={p} all={props.all} read={!!read} onSaved={reread} />
                  <Problems f={p} read={!!read} connect={connect} again="add it again" />
                  {details(p)}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <Release f={f} all={props.all} read={!!read} onSaved={reread} />
          <Problems f={f} read={!!read} connect={connect} again="follow it again" />
          {details(f)}
        </>
      )}

      {asking && (
        <p className="text-[13.5px] text-ink-2">
          {props.software ? "Remove Software?" : "Stop following it?"} Everything it installed is removed for everyone. Run history and edits are kept.
        </p>
      )}
      {error && (
        <p role="alert" className="text-[13.5px] break-words text-warn">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {asking ? (
          <>
            <button type="button" disabled={pending} onClick={() => setAsking(false)} className={buttonClass.quiet}>
              Cancel
            </button>
            <button type="button" disabled={pending} onClick={stop} className={small}>
              {pending ? "Stopping…" : props.software ? "Remove Software" : "Stop following"}
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={pending || !!read} onClick={check} className={small}>
              {read ? "Checking…" : "Check now"}
            </button>
            <button type="button" disabled={pending || !!read} onClick={() => setAsking(true)} className={small}>
              {props.software ? "Remove Software" : "Stop following"}
            </button>
          </>
        )}
      </div>
    </Row>
  );
}

// ── find ────────────────────────────────────────────────────────────────

/**
 * Find: the store (the indexes the box follows) and the linked Stadeums,
 * searched together as the admin types (one search per pause), nothing
 * listed before. A store's hit has Install, which opens the install's
 * question; a Stadeum's has Follow, which follows its latest at once.
 */
function Find(props: {
  initialQuery: string;
  found: Found | null;
  onFound: (f: Found) => void;
  installed: Map<string, Installed>;
  followed: Followed[];
  indexLabel: (id: string) => string;
  peers: Record<string, string>;
  onInstall: (hit: PackageHit) => void;
  onFollowed: (f: Followed, before?: string) => void;
  aside: React.ReactNode;
}) {
  const { found, onFound, peers } = props;
  const [q, setQ] = useState(props.initialQuery);
  const [error, setError] = useState<string>();
  const [searching, setSearching] = useState(false);
  const asked = useRef(props.initialQuery);
  const seq = useRef(0);
  const typed = q.trim() !== "";

  // One search per pause in the typing; only the newest answer shows. An empty box searches nothing.
  useEffect(() => {
    if (q.trim() === asked.current.trim()) return;
    const mine = ++seq.current;
    if (!q.trim()) {
      asked.current = q;
      setSearching(false);
      setError(undefined);
      return;
    }
    const t = setTimeout(async () => {
      asked.current = q;
      setSearching(true);
      const r = await findPackages(q);
      if (seq.current !== mine) return;
      setSearching(false);
      if ("error" in r) return setError(r.error);
      setError(undefined);
      onFound(r);
    }, 300);
    return () => clearTimeout(t);
  }, [q, onFound]);

  const hits = found?.hits ?? [];
  const peerHits = found?.peers ?? [];
  const indexes = new Set(hits.map((h) => h.index));
  const nothing = hits.length === 0 && peerHits.length === 0;

  return (
    <section aria-label="Find a package" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          aria-label="Find a package"
          placeholder="Find a package"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className={`${fieldClass} min-w-0 flex-[1_1_18rem]`}
        />
        {props.aside}
      </div>
      {typed && error && <p className="text-[13.5px] text-warn">{error}</p>}
      {typed &&
        found?.errors.map((e) => (
          <p key={e.index ?? `peer:${e.peer}`} className="text-[13px] text-warn">
            {e.index ? props.indexLabel(e.index) : (peers[e.peer!] ?? e.peer)} couldn’t be read: {e.error}
          </p>
        ))}
      {!typed ? null : found === null ? (
        <p className="text-[13.5px] text-ink-3">Strut isn’t answering.</p>
      ) : nothing ? (
        <p className="text-[13.5px] text-ink-3">{searching ? "Searching…" : "Nothing matches."}</p>
      ) : (
        <ul aria-label="Found" className={`${card} divide-y divide-rule-soft ${searching ? "opacity-60" : ""}`}>
          {peerHits.map((h) => (
            <PeerHitRow key={`peer:${h.peer}:${h.package}`} hit={h} from={peers[h.peer] ?? h.peer} followed={props.followed} onFollowed={props.onFollowed} />
          ))}
          {hits.map((h) => {
            const here = props.installed.get(h.package);
            return (
              <HitRow key={`${h.index}:${h.package}`} name={h.package} from={indexes.size > 1 ? `Store · ${props.indexLabel(h.index)}` : "Store"} version={h.version}>
                {here && here.digest === h.digest ? (
                  <Dot tone="ok" label="Installed" />
                ) : here ? (
                  <span className="text-ink-3">Version {here.version ?? "another"} installed</span>
                ) : (
                  <button type="button" onClick={() => props.onInstall(h)} className={small}>
                    Install
                  </button>
                )}
              </HitRow>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** A hit: the package, where it is kept, its version, and what can be done. */
function HitRow({ name, from, version, children, error }: { name: string; from: string; version: string; children: React.ReactNode; error?: string }) {
  return (
    <li className="flex flex-col gap-1.5 px-5 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="min-w-0 flex-[2_1_14rem] font-mono text-[14px] break-all text-ink">{name}</span>
        <span className="min-w-0 flex-[1.4_1_10rem] text-[13px] break-all text-ink-2">{from}</span>
        <span className="ml-auto flex shrink-0 items-center gap-3 text-[13px]">
          {version && <span className="text-ink-3">Version {version}</span>}
          {children}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-[13.5px] break-words text-warn">
          {error}
        </p>
      )}
    </li>
  );
}

/** A linked Stadeum's package: Follow takes its latest, and each change after it. */
function PeerHitRow({ hit, from, followed, onFollowed }: { hit: PeerHit; from: string; followed: Followed[]; onFollowed: (f: Followed, before?: string) => void }) {
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const already = followed.some((f) => f.peer === hit.peer && f.package === hit.package);
  const go = () =>
    start(async () => {
      setError(undefined);
      const r = await followFromStadeum(hit.peer, hit.package);
      if (r.error !== undefined) return setError(r.error);
      onFollowed(r.followed, r.before);
    });
  return (
    <HitRow name={hit.package} from={from} version={hit.version} {...(error ? { error } : {})}>
      {already ? (
        <Dot tone="ok" label="Following" />
      ) : (
        <button type="button" disabled={pending} onClick={go} className={small}>
          {pending ? "Following…" : "Follow"}
        </button>
      )}
    </HitRow>
  );
}

// ── what a package holds ─────────────────────────────────────────────────

/** The images uninstalling `p` removes: its own, which no other installed package declares. */
function imagesGoing(p: Installed, installed: readonly Installed[]): string[] {
  return p.imageNeeds
    .filter((n) => n.state === "added" || n.state === "update")
    .map((n) => n.want.name)
    .filter((name) => !installed.some((q) => q.package !== p.package && q.images?.some((i) => i.name === name)));
}

function Items({ pkg }: { pkg: InstalledPackage }) {
  const groups = itemsByKind(pkg);
  if (!groups.length) return null;
  return (
    <dl className="grid gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-[auto_1fr]">
      {groups.map((g) => (
        <div key={g.kind} className="contents">
          <dt className="text-ink-3">{g.label}</dt>
          <dd className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-ink-2">
            {g.named ? (
              g.items.map((i) => (
                <span key={i.name} className="font-mono text-[13px]" title={i.name}>
                  {shortName(pkg.package, i.name)}
                  {i.modified && <span className="ml-1 font-sans text-[12px] text-warn">edited here</span>}
                </span>
              ))
            ) : (
              <Counted items={g.items} pkg={pkg.package} />
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Too many to name: how many, and which were edited here (an uninstall keeps those). */
function Counted({ items, pkg }: { items: InstalledPackage["items"]; pkg: string }) {
  const edited = items.filter((i) => i.modified);
  return (
    <span>
      <span className="tabular">{items.length.toLocaleString("en-US")}</span>
      {edited.length > 0 && (
        <span className="ml-2 text-[12px] text-warn" title={edited.map((i) => shortName(pkg, i.name)).join(", ")}>
          {edited.length} edited here
        </span>
      )}
    </span>
  );
}

/**
 * What a followed repository (or a bundle's part) is at: the commit and
 * the packages it installed, the keys a package waits for (each settable
 * here, and the read it starts followed), and a package another
 * subscription holds, left to it.
 */
function Release({ f, all, read, onSaved }: { f: Followed; all: Followed[]; read: boolean; onSaved: () => void }) {
  const at = f.applied?.commit?.slice(0, 7);
  return (
    <>
      {f.packages.length > 0 && (
        <p className="text-[13.5px] text-ink-2">
          {at ? `At ${at}: ` : ""}
          {f.packages.map((p, i) => (
            <span key={p.package}>
              {i > 0 && ", "}
              <code className="font-mono text-[13px] text-ink">{p.package}</code>
              {p.version && <span className="text-ink-3"> {p.version}</span>}
              {p.diverged.length > 0 && <span className="text-[12px] text-warn"> · {p.diverged.length} edited here</span>}
            </span>
          ))}
        </p>
      )}
      {f.packages.length === 0 && at && !f.waiting && !f.held && !f.error && !read && <p className="text-[13.5px] text-ink-3">At {at}. Nothing installed.</p>}

      {f.waiting && (
        <div className="flex flex-col gap-3 rounded-[12px] bg-warn-soft px-4 py-3.5">
          <p className="text-[13.5px] text-ink-2">
            Needs {f.waiting.secrets.length === 1 ? "a key" : "keys"} before it installs:
          </p>
          {f.waiting.secrets.map((name) => (
            <SecretField key={name} name={name} onSaved={onSaved} />
          ))}
        </div>
      )}

      {f.held?.map((h) => {
        // Who holds it: what the box follows that installed it, a bundle's part named with its bundle; none, once stopped.
        const at = followedBySource(all, h.by);
        return (
          <p key={h.package} className="text-[13.5px] text-ink-2">
            <code className="font-mono text-[13px] text-ink">{h.package}</code>{" "}
            {at
              ? `is kept up to date by ${at.part ? `${followedFrom(at.part)}, part of ${followedFrom(at.sub)}` : followedFrom(at.sub)} instead.`
              : "moves here at the next check."}
          </p>
        );
      })}
    </>
  );
}

/**
 * What stopped its last read, in plain words, and the account to connect
 * when strut couldn't read a private repository: this admin's own, or
 * whose it is. `again`: how this admin makes it theirs instead.
 */
function Problems({ f, read, connect, again }: { f: Followed; read: boolean; connect: ConnectOffer[]; again: string }) {
  const offer = f.error ? connectFor(refusalCode(f.error), f.error, connect, f.tokenSecret) : undefined;
  return (
    <>
      {f.error && !read && (
        <div className="flex flex-col gap-2">
          <p className="text-[13.5px] break-words text-warn">{explainRefusal(f.error, 500)}</p>
          {offer &&
            (f.mine ? (
              <ConnectLine offer={offer} then="check it now" />
            ) : (
              <p className="text-[13.5px] text-ink-2">
                {f.actor
                  ? `${f.whose} needs to connect their account, or ${again} to use yours.`
                  : `${again.charAt(0).toUpperCase()}${again.slice(1)} to use your account.`}
              </p>
            ))}
        </div>
      )}
      <Warnings warnings={f.warnings} />
    </>
  );
}

/** What a hit brings, what it can do and the keys it reads: the index's reading of the release. */
function Facts({ hit }: { hit: PackageHit }) {
  const secrets = hitSecrets(hit);
  const d = hit.detail;
  return (
    <dl className="grid gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-[auto_1fr]">
      <dt className="text-ink-3">Brings</dt>
      <dd className="text-ink-2">
        {!d ? (
          "Not known yet."
        ) : (
          <>
            {bringsWords(d).join(", ") || "Nothing listed"}
            {d.apps.length > 0 && <span className="text-ink-3"> · {d.apps.map((a) => a.title).join(", ")}</span>}
          </>
        )}
      </dd>
      {d && (
        <>
          <dt className="text-ink-3">Can</dt>
          <dd className="flex flex-wrap gap-1.5">
            {canWords(d.can).map((w) => (
              <span key={w} className={`rounded-md px-2 py-0.5 text-[12.5px] ${w === "Only reads" ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn"}`}>
                {w}
              </span>
            ))}
          </dd>
        </>
      )}
      <dt className="text-ink-3">Needs</dt>
      <dd className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-ink-2">
        {secrets.length ? (
          secrets.map((s) => (
            <span key={s} className="font-mono text-[13px] break-all">
              {s}
            </span>
          ))
        ) : (
          <span className="text-ink-3">No keys</span>
        )}
      </dd>
    </dl>
  );
}

// ── the confirmations ───────────────────────────────────────────────────

/**
 * Install, asked first: what it brings, what it can do, the keys it reads,
 * where it comes from. Then how far it is, phase by phase, read from strut
 * as it goes; closing the dialog leaves the install going, shown under
 * Installing. Once installed, the keys it still needs can be set here. A
 * refusal shows in plain words and changes nothing.
 */
function InstallDialog(props: {
  hit: PackageHit;
  indexLabel: string;
  installed: Installed | undefined;
  onStarted: (id: string) => void;
  /** With the install when it is still going. */
  onClose: (going?: InstallWatch) => void;
}) {
  const { hit, indexLabel, installed } = props;
  const [refused, setRefused] = useState<string>();
  const [starting, start] = useTransition();
  const { watch, follow, note } = useInstallWatch(null);
  const other = installed && installed.digest !== hit.digest ? installed : undefined;
  const going = !!watch && (watch.status === "queued" || watch.status === "running") && !note?.final;
  const run = () =>
    start(async () => {
      setRefused(undefined);
      const r = await install(hit.package, hit.index, hit.digest || undefined);
      if (r.status === undefined) return setRefused(r.error);
      if (r.id) props.onStarted(r.id);
      follow(r);
    });
  // The admin's own forks of the package's repository, when it is kept in git: installed in its place by whoever means to change it.
  const [forks, setForks] = useState<RepoFork[]>([]);
  const [forked, setForked] = useState<{ package: string; fork: string; missingSecrets: string[]; missingImages: string[] }>();
  useEffect(() => {
    if (!hit.source) return;
    let live = true;
    void forksOf(hit.source).then((found) => live && setForks(found));
    return () => {
      live = false;
    };
  }, [hit.source]);
  const runFork = (fork: RepoFork) =>
    start(async () => {
      setRefused(undefined);
      const r = await installFork(fork.url, fork.path);
      if (r.error !== undefined) return setRefused(r.error);
      setForked({ package: r.package, fork: fork.name, missingSecrets: r.missingSecrets, missingImages: r.missingImages });
    });
  const close = () => props.onClose(going ? watch! : undefined);
  const done = watch?.status === "done" ? watch.result : null;
  const error = refused ?? (watch?.status === "failed" ? watch.error : note?.final ? note.text : undefined);

  return (
    <Modal label={`Install ${hit.package}`} onClose={starting ? () => {} : close}>
      {forked ? (
        <>
          <h2 className="text-[19px] font-medium">Installed {forked.package}</h2>
          <p className="text-[14px] text-ink-2">
            From your fork <span className="font-mono text-[13px] break-all">{forked.fork}</span>. Send your changes from{" "}
            <Link href="/publishing" className="underline hover:text-ink">
              Publishing
            </Link>
            .
          </p>
          <KeysNeeded names={forked.missingSecrets} />
          <ImagesNeededFor pkg={forked.package} names={forked.missingImages} />
          <div className="flex justify-end">
            <button type="button" onClick={close} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
              Done
            </button>
          </div>
        </>
      ) : done ? (
        <>
          <h2 className="text-[19px] font-medium">{done.already ? `${done.package} was already installed` : `Installed ${done.package}`}</h2>
          <p className="text-[14px] text-ink-2">
            {done.already ? "Nothing changed." : `Version ${done.version ?? hit.version}. Everyone can use its apps now.`}
          </p>
          <KeysNeeded names={done.missingSecrets} />
          <ImagesNeededFor pkg={done.package} names={done.missingImages} />
          <Warnings warnings={done.warnings} />
          <div className="flex justify-end">
            <button type="button" onClick={close} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
              Done
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <h2 className="text-[19px] font-medium">
              Install <span className="font-mono text-[17px] break-all">{hit.package}</span>?
            </h2>
            <p className="text-[13.5px] text-ink-3">
              Version {hit.version}
              {hit.license ? ` · ${hit.license}` : ""} · published by {hit.publisher}, listed by {indexLabel}
            </p>
          </div>
          {hit.description && <p className="text-[14px] text-ink-2">{hit.description}</p>}
          <Facts hit={hit} />
          <p className="text-[13.5px] text-ink-2">
            Its code runs with the keys you give it. Only install it if you trust {hit.publisher}.
          </p>
          {other && (
            <p className="rounded-[12px] bg-warn-soft px-4 py-3 text-[13.5px] text-ink-2">
              Version {other.version ?? "another"} is installed. Uninstall it first.
            </p>
          )}
          {going && (
            <div className="flex flex-col gap-2 rounded-[12px] bg-raised/60 px-4 py-3.5">
              <InstallBar watch={watch!} label={`Installing ${hit.package}`} />
              <p className="text-[13px] text-ink-3">{note ? note.text : "You can close this. The install keeps going."}</p>
            </div>
          )}
          {forks.length > 0 && !going && !other && (
            <div className="flex flex-col gap-2 rounded-[12px] bg-raised/60 px-4 py-3.5">
              <p className="text-[13.5px] text-ink-2">Install your fork to change it and send changes back.</p>
              {forks.map((fork) => (
                <div key={fork.url} className="flex items-center justify-between gap-3">
                  <span className="font-mono text-[13px] break-all text-ink">{fork.name}</span>
                  <button type="button" disabled={starting} onClick={() => runFork(fork)} className={`${buttonClass.secondary} h-9 shrink-0 px-3 text-[14px]`}>
                    Install fork
                  </button>
                </div>
              ))}
            </div>
          )}
          {error && (
            <p role="alert" className="text-[13.5px] break-words text-warn">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-1.5">
            <button type="button" disabled={starting} onClick={close} className={buttonClass.quiet}>
              {going ? "Close" : "Cancel"}
            </button>
            <button type="button" disabled={starting || going || !!other} onClick={run} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
              {starting || going ? "Installing…" : error ? "Try again" : "Install"}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

function UninstallDialog({ pkg, goes, onClose, onDone }: { pkg: Installed; goes: string[]; onClose: () => void; onDone: (kept: UninstallResult["kept"]) => void }) {
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const run = () =>
    start(async () => {
      const r = await uninstall(pkg.package);
      if (r.error !== undefined) return setError(r.error);
      onDone(r.kept);
    });
  return (
    <Modal label={`Uninstall ${pkg.package}`} onClose={pending ? () => {} : onClose}>
      <h2 className="text-[19px] font-medium">
        Uninstall <span className="font-mono text-[17px] break-all">{pkg.package}</span>?
      </h2>
      <p className="text-[14px] text-ink-2">
        It’s removed for everyone. Run history, edits and keys are kept.
      </p>
      {goes.length > 0 && (
        <p className="text-[14px] text-ink-2">
          {goes.length === 1 ? "Its image " : "Its images "}
          <span className="font-mono text-[13px]">{goes.join(", ")}</span> {goes.length === 1 ? "is" : "are"} removed too.
        </p>
      )}
      {error && (
        <p role="alert" className="text-[13.5px] text-warn">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-1.5">
        <button type="button" disabled={pending} onClick={onClose} className={buttonClass.quiet}>
          Cancel
        </button>
        <button type="button" disabled={pending} onClick={run} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
          {pending ? "Uninstalling…" : "Uninstall"}
        </button>
      </div>
    </Modal>
  );
}
