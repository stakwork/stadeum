"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass } from "@/components/form";
import { Modal } from "@/components/modal";
import { SectionLabel } from "@/components/page-header";
import { Dot } from "@/components/state";
import { relativeTime } from "@/lib/format";
import {
  boxSecrets,
  bringsWords,
  canWords,
  connectFor,
  explainRefusal,
  followedBySource,
  followedFrom,
  followedState,
  hitSecrets,
  hostOf,
  itemsByKind,
  linkIndexState,
  parseRepositoryRef,
  refusalCode,
  repoWhere,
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
import type { InstalledPackage, PackageHit, PackageIndex, PackageRepo, RepoFork, UninstallResult } from "@/lib/strut/client";
import {
  checkFollowed,
  findPackages,
  followedProgress,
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
import { card, ConnectLine, empty, ImagesNeeded, ImagesNeededFor, KeysNeeded, SecretField, small } from "./parts";

type Installed = InstalledPackage & { needs: string[]; imageNeeds: ImageNeed[] };
/** Followed from this page: what strut answered, and the read it started (`n`: which follow it was). */
type Started = { f: Followed; n: number; before?: string };
type Found = { hits: PackageHit[]; errors: Array<{ index: string; error: string }> };

/**
 * The page: what the box takes from others. The store's link when it
 * brought the admin here, the installs going on, what is installed, a
 * package from a repository, what the box follows, a search over the
 * indexes, and the indexes. Install and Uninstall each ask first; the link
 * only ever opens the question. What the box publishes is on Publishing.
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
  /** The packages opened here as git repos (Publishing's): Installed marks them. */
  editing: PackageRepo[];
  /** The accounts a person can connect here, for a repository strut couldn't read. */
  connect: ConnectOffer[];
  indexes: PackageIndex[];
  initial: Found | null;
}) {
  const { link, indexes, editing } = props;
  // The page drew from the light list; each package's full status is read here, in the background, and merged in.
  const [needsNow, setNeedsNow] = useState<Record<string, string[]> | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    fetch("/api/packages/status", { signal: ctl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<{ needs: Record<string, string[]> }>) : Promise.reject(new Error(String(r.status)))))
      .then((r) => setNeedsNow(r.needs))
      .catch((err) => {
        if (!ctl.signal.aborted) setStatusFailed(true);
        void err;
      });
    return () => ctl.abort();
  }, []);
  const installed = useMemo(() => (needsNow ? props.installed.map((p) => ({ ...p, needs: needsNow[p.package] ?? p.needs })) : props.installed), [props.installed, needsNow]);
  const statusLoading = needsNow === null && !statusFailed;
  // Followed here and not yet in the page's reading of strut, each with the read it started;
  // stopped here, and gone from it; and the row the Software card asked to stop (`n`: which ask).
  const [followedNow, setFollowedNow] = useState<Started[]>([]);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [stopAsk, setStopAsk] = useState<{ id: string; n: number } | null>(null);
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

      <InstalledList statusLoading={statusLoading} installed={installed} secretsKnown={props.secretsKnown} followed={props.followed ?? []} editing={editing} />

      {followed && <SoftwareCard software={softwareOf(followed)} onFollowed={onFollowed} onRemove={(id) => setStopAsk((now) => ({ id, n: (now?.n ?? 0) + 1 }))} />}

      <FromRepository connect={props.connect} onFollowed={onFollowed} />

      <FollowedList
        followed={followed}
        reading={props.reading}
        started={followedNow}
        connect={props.connect}
        ask={stopAsk}
        onGone={(id) => setGone((now) => new Set(now).add(id))}
      />

      <Find
        initialQuery={link?.pkg ?? ""}
        found={found}
        onFound={setFound}
        installed={byName}
        indexLabel={indexLabel}
        follows={indexes.length > 0}
        onInstall={setReviewing}
      />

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

// ── installed ───────────────────────────────────────────────────────────

/** Where an installed package came from, in a few words: a repo edited here (its mark a link to Publishing), what the box follows (a bundle's part), a repository, a publisher's catalog. */
function CameFrom({ p, followed, repo }: { p: Installed; followed: readonly Followed[]; repo: PackageRepo | undefined }) {
  if (!repo) return <>{cameFrom(p, followed)}</>;
  return (
    <>
      <Link href="/publishing" className="text-ink-2 underline decoration-rule-strong underline-offset-2 hover:decoration-ink-3">
        Edited here
      </Link>
      , from {repoWhere(repo)} @ {repo.branch}
    </>
  );
}

function cameFrom(p: Installed, followed: readonly Followed[]): string {
  const at = followedBySource(followed, p.source?.ref);
  if (at) {
    const { sub, part } = at;
    return part ? `Part of ${followedFrom(sub)}` : `Kept up to date from ${followedFrom(sub)}`;
  }
  if (p.door === "distro") return "Installed automatically";
  if (p.source?.ref.startsWith("git+")) return `From ${p.source.ref}${p.commit ? ` at ${p.commit.slice(0, 7)}` : ""}`;
  return p.source?.url ? `From ${hostOf(p.source.url)}` : "Installed";
}

function InstalledList({ installed, secretsKnown, followed, editing, statusLoading }: { statusLoading: boolean; installed: Installed[]; secretsKnown: boolean; followed: Followed[]; editing: PackageRepo[] }) {
  const [removing, setRemoving] = useState<Installed | null>(null);
  const repoOf = (pkg: string) => editing.find((r) => r.package === pkg);
  const [notice, setNotice] = useState<{ pkg: string; kept: UninstallResult["kept"] } | null>(null);
  return (
    <section aria-labelledby="installed" className="flex flex-col gap-3">
      <SectionLabel id="installed">Installed</SectionLabel>
      {statusLoading ? (
        <p role="status" className="text-[12.5px] text-ink-2">
          Checking what each package still needs…
        </p>
      ) : null}
      {notice && (
        <p aria-live="polite" className="rounded-xl bg-ok-soft px-4 py-3 text-[13.5px] text-ink-2">
          <span className="text-ok">Uninstalled {notice.pkg}.</span>{" "}
          {notice.kept.length
            ? `Kept edits to ${notice.kept.map((k) => k.name).join(", ")}.`
            : ""}
        </p>
      )}
      {installed.length === 0 ? (
        <p className={empty}>No packages yet.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {installed.map((p) => (
            <li key={p.package} className={`${card} flex flex-col gap-4 p-5`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-mono text-[14.5px] font-medium break-all text-ink">
                    {p.package}
                    {p.version && <span className="ml-2 font-sans text-[13px] font-normal text-ink-3">{p.version}</span>}
                  </span>
                  <span className="text-[13px] break-words text-ink-3">
                    <CameFrom p={p} followed={followed} repo={repoOf(p.package)} />
                  </span>
                </div>
                {p.door !== "distro" && !repoOf(p.package) && (
                  <button type="button" onClick={() => setRemoving(p)} className={small}>
                    Uninstall
                  </button>
                )}
              </div>
              <Items pkg={p} />
              {p.needs.length > 0 ? (
                <div className="flex flex-col gap-3 rounded-[12px] bg-warn-soft px-4 py-3.5">
                  <p className="text-[13.5px] text-ink-2">
                    Needs {p.needs.length === 1 ? "a key" : "keys"} to run:
                  </p>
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
            </li>
          ))}
        </ul>
      )}
      {removing && (
        <UninstallDialog
          pkg={removing}
          goes={imagesGoing(removing, installed)}
          onClose={() => setRemoving(null)}
          onDone={(kept) => {
            setNotice({ pkg: removing.package, kept });
            setRemoving(null);
          }}
        />
      )}
    </section>
  );
}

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

// ── Software ────────────────────────────────────────────────────────────

/**
 * The Software card (`plans/software.md` §4): one button that follows one
 * bundle's repository, as this admin, through From a repository's path.
 * What the bundle brings, and how each part stands, is its row under
 * Followed: the card knows the bundle's ref and one sentence, nothing it
 * holds. Remove Software is that row's Stop following.
 */
function SoftwareCard({ software, onFollowed, onRemove }: { software?: Followed; onFollowed: (f: Followed, before?: string) => void; onRemove: (id: string) => void }) {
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
    <section aria-labelledby="software" className="flex flex-col gap-3">
      <SectionLabel id="software">Software</SectionLabel>
      <div className={`${card} flex flex-col gap-3 p-5`}>
        <p className="text-[14.5px] text-ink">{SOFTWARE_WORDS}</p>
        {software ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 text-[13.5px] text-ink-2">
              <Dot tone="ok" label="On" />
              <span className="text-ink-3"> · {whoseWords(software)}.</span> Details under{" "}
              <a href={`#${rowAnchor(software.id)}`} className="text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-ink-3">
                Followed
              </a>
              .
            </p>
            <button type="button" onClick={() => onRemove(software.id)} className={small}>
              Remove Software
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span />
            <button type="button" disabled={pending} onClick={add} className={`${buttonClass.secondary} h-10 px-4 text-[14px]`}>
              {pending ? "Adding…" : "Add Software"}
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-[13.5px] break-words text-warn">
            {error}
          </p>
        )}
      </div>
    </section>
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
 * A package's repository, given by its address: followed (the default),
 * strut installs the branch's package and each new commit's after it, as
 * this admin's; once, it is one install. What is wrong with the address is
 * said before anything is sent.
 */
function FromRepository({ connect, onFollowed }: { connect: ConnectOffer[]; onFollowed: (f: Followed, before?: string) => void }) {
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
    <section aria-labelledby="from-repository" className="flex flex-col gap-3">
      <SectionLabel id="from-repository">From a repository</SectionLabel>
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
        <div className="flex flex-wrap items-center justify-between gap-3">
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
          <button type="submit" disabled={pending || going || !ref.trim()} className={`${buttonClass.secondary} h-10 px-4 text-[14px]`}>
            {pending ? chosen.going : chosen.button}
          </button>
        </div>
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
      </form>
    </section>
  );
}

/** How often a read of something the box follows is looked at again. */
const READ_POLL_MS = 1000;

/** A Followed row's anchor, which the Software card links to. */
const rowAnchor = (id: string) => `followed-${id}`;

/**
 * What the box follows (strut's subscriptions), each with what strut last
 * read and installed, whose it is, and Check now and Stop following; a
 * bundle as one row, its parts beneath it. `started`: followed from this
 * page, and the read each started; `reading`: those strut was installing
 * a release of when the page loaded; `ask`: the row whose Stop following
 * the Software card opened.
 */
function FollowedList(props: {
  followed: Followed[] | null;
  reading: string[];
  started: Started[];
  connect: ConnectOffer[];
  ask: { id: string; n: number } | null;
  onGone: (id: string) => void;
}) {
  const { followed: list, started, connect, ask } = props;
  const [notice, setNotice] = useState<string>();
  const reads = new Map(started.map((s) => [s.f.id, s]));
  if (list === null) return <p className={empty}>Strut isn’t answering.</p>;
  if (list.length === 0 && !notice) return null;

  return (
    <section aria-labelledby="followed" className="flex flex-col gap-3">
      <SectionLabel id="followed">Followed</SectionLabel>
      {notice && (
        <p aria-live="polite" className="rounded-xl bg-ok-soft px-4 py-3 text-[13.5px] text-ink-2">
          {notice}
        </p>
      )}
      {list.length > 0 && (
        <ul className={`${card} divide-y divide-rule-soft`}>
          {list.map((f) => (
            <FollowedRow
              key={`${f.id}:${reads.get(f.id)?.n ?? 0}`}
              first={f}
              all={list}
              read={reads.get(f.id) ?? (props.reading.includes(f.id) ? { ...(f.checkedAt ? { before: f.checkedAt } : {}) } : undefined)}
              connect={connect}
              {...(ask?.id === f.id ? { ask: ask.n } : {})}
              onGone={(uninstalled) => {
                props.onGone(f.id);
                setNotice(
                  `Stopped following ${followedFrom(f)}.${uninstalled.length ? ` Uninstalled ${uninstalled.join(", ")}.` : ""}`,
                );
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Whose it is, in a word or two. */
const whoseWords = (f: Followed) => (!f.actor ? "Nobody’s" : f.mine ? "Yours" : `${f.whose}’s`);

function FollowedRow(props: {
  first: Followed;
  /** Everything the box follows: who holds a package this one leaves alone. */
  all: Followed[];
  read?: { before?: string };
  connect: ConnectOffer[];
  /** Asked, by the Software card, to stop following: open the question here. */
  ask?: number;
  onGone: (uninstalled: string[]) => void;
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
  // Each ask from the card opens the question, and brings the row into view.
  const [asked, setAsked] = useState(props.ask);
  if (asked !== props.ask) {
    setAsked(props.ask);
    if (props.ask) setAsking(true);
  }
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (props.ask) row.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [props.ask]);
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

  const state = followedState(f);
  const bundle = f.applied?.bundle;
  // A bundle installs a part at a time: the one going now, by the install's source.
  const installing = install && f.parts ? followedBySource([f], install.ref)?.part : undefined;

  return (
    <li ref={row} id={rowAnchor(f.id)} className="flex scroll-mt-6 flex-col gap-3 px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <code className="font-mono text-[14px] break-all text-ink">{followedFrom(f)}</code>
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
        </div>
        <span className="text-[13px]">{read ? <Dot tone="pending" label="Reading…" /> : <Dot tone={state.tone} label={state.label} />}</span>
      </div>

      {read &&
        (install ? (
          <InstallBar watch={install} label={`Installing ${followedFrom(installing ?? f)}`} />
        ) : (
          <p className="text-[13px] text-ink-3">Checking…</p>
        ))}
      {note && <p className="text-[13px] text-ink-3">{note}</p>}

      {f.parts ? (
        <>
          <Problems f={f} read={!!read} connect={connect} again="follow it again above" />
          {f.parts.length > 0 && (
            <ul aria-label="Its parts" className="flex flex-col gap-3 border-l-2 border-rule-soft pl-4">
              {f.parts.map((p) => (
                <li key={p.id} className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                    <code className="min-w-0 font-mono text-[13px] break-all text-ink-2">{followedFrom(p)}</code>
                    <span className="text-[12.5px]">{installing?.id === p.id ? <Dot tone="pending" label="Installing…" /> : <Dot {...followedState(p)} />}</span>
                  </div>
                  <Release f={p} all={props.all} read={!!read} onSaved={reread} />
                  <Problems f={p} read={!!read} connect={connect} again="follow the bundle again above" />
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <Release f={f} all={props.all} read={!!read} onSaved={reread} />
          <Problems f={f} read={!!read} connect={connect} again="follow it again above" />
        </>
      )}

      {asking && (
        <p className="text-[13.5px] text-ink-2">
          Stop following it? Everything it installed is removed for everyone. Run history and edits are kept.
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
              {pending ? "Stopping…" : "Stop following"}
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={pending || !!read} onClick={check} className={small}>
              {read ? "Checking…" : "Check now"}
            </button>
            <button type="button" disabled={pending || !!read} onClick={() => setAsking(true)} className={small}>
              Stop following
            </button>
          </>
        )}
      </div>
    </li>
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
      {f.warnings.length > 0 && (
        <ul className="flex flex-col gap-1 text-[13px] text-ink-3">
          {f.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </>
  );
}

// ── find ────────────────────────────────────────────────────────────────

/**
 * Find: the indexes the box follows, searched as the admin types (one
 * search per pause), nothing listed before. A hit is its name; clicking it
 * opens the install's question, which says what it brings, can do and
 * needs. The index is named only when two list the same package.
 */
function Find(props: {
  initialQuery: string;
  found: Found | null;
  onFound: (f: Found) => void;
  installed: Map<string, Installed>;
  indexLabel: (id: string) => string;
  follows: boolean;
  onInstall: (hit: PackageHit) => void;
}) {
  const { found, onFound } = props;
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
  const listedTwice = new Set(hits.filter((h, i) => hits.findIndex((o) => o.package === h.package) !== i).map((h) => h.package));

  return (
    <section aria-labelledby="find" className="flex flex-col gap-3">
      <SectionLabel id="find">Find</SectionLabel>
      <input
        type="search"
        aria-label="Search packages"
        placeholder={props.follows ? "Search the indexes you follow" : "Follow an index below to search it"}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        className={fieldClass}
      />
      {typed && error && <p className="text-[13.5px] text-warn">{error}</p>}
      {typed &&
        found?.errors.map((e) => (
          <p key={e.index} className="text-[13px] text-warn">
            {props.indexLabel(e.index)} couldn’t be read: {e.error}
          </p>
        ))}
      {!props.follows || !typed ? null : found === null ? (
        <p className="text-[13.5px] text-ink-3">Strut isn’t answering.</p>
      ) : hits.length === 0 ? (
        <p className="text-[13.5px] text-ink-3">{searching ? "Searching…" : "Nothing matches."}</p>
      ) : (
        <ul className={`${card} divide-y divide-rule-soft ${searching ? "opacity-60" : ""}`}>
          {hits.map((h) => {
            const here = props.installed.get(h.package);
            return (
              <li key={`${h.index}:${h.package}`}>
                <button
                  type="button"
                  onClick={() => props.onInstall(h)}
                  className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors duration-150 first:rounded-t-xl last:rounded-b-xl hover:bg-raised"
                >
                  <span className="min-w-0 font-mono text-[14px] break-all text-ink">
                    {h.package}
                    {listedTwice.has(h.package) && <span className="ml-2 font-sans text-[13px] text-ink-3">{props.indexLabel(h.index)}</span>}
                  </span>
                  {here && (
                    <span className="shrink-0 text-[13px]">
                      {here.digest === h.digest ? <Dot tone="ok" label="Installed" /> : <span className="text-ink-3">Version {here.version ?? "another"} installed</span>}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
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
          {done.warnings.length > 0 && (
            <ul className="flex flex-col gap-1 text-[13px] text-ink-3">
              {done.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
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
