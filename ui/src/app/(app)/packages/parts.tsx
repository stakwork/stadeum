"use client";

import { useEffect, useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass } from "@/components/form";
import { Dot } from "@/components/state";
import { connectHref, groupWarnings, takenBy, warningsSubject, type ConnectOffer, type ImageNeed } from "@/lib/packages";
import { addImage, imagesFor, setSecret } from "./actions";

/** What the Packages and Publishing pages share: their cards, a key or an image a package needs, and an account to connect. */

export const card = "rounded-xl border border-rule bg-surface";
export const small =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-rule-strong bg-surface px-3 text-[13px] font-medium text-ink transition-colors duration-150 hover:border-ink-3 disabled:pointer-events-none disabled:opacity-50";
export const empty = "rounded-xl border border-dashed border-dash px-5 py-6 text-[14px] text-ink-2";

/** Each package's full status, read in the background (`/api/packages/status`): the keys it still needs, and how many changes were made here. */
export type PackageStatus = { needs: Record<string, string[]>; changes: Record<string, number> };

/** The full status, read after the page drew from the light list; `reload` reads it again (after a Commit…). Null while it is read, or when it failed. */
export function usePackageStatus(): { status: PackageStatus | null; failed: boolean; reload: () => void } {
  const [status, setStatus] = useState<PackageStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    fetch("/api/packages/status", { signal: ctl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<{ needs: Record<string, string[]>; changes?: Record<string, number> }>) : Promise.reject(new Error(String(r.status)))))
      .then((r) => setStatus({ needs: r.needs, changes: r.changes ?? {} }))
      .catch(() => {
        if (!ctl.signal.aborted) setFailed(true);
      });
    return () => ctl.abort();
  }, [n]);
  return { status, failed, reload: () => setN((x) => x + 1) };
}

/** One key a package reads: write-only, it goes to strut's store and is never shown again. */
export function SecretField({ name, onSaved }: { name: string; onSaved?: () => void }) {
  const [value, setValue] = useState("");
  const [state, setState] = useState<{ ok?: boolean; error?: string }>({});
  const [pending, start] = useTransition();
  const id = `secret-${name}`;
  const save = () =>
    start(async () => {
      const r = await setSecret(name, value);
      if (r.error) return setState({ error: r.error });
      setValue("");
      setState({ ok: true });
      onSaved?.();
    });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="flex flex-col gap-1.5"
    >
      <label htmlFor={id} className="font-mono text-[13px] text-ink">
        {name}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          disabled={state.ok}
          placeholder={state.ok ? "Saved" : "Paste the value"}
          onChange={(e) => {
            setValue(e.target.value);
            setState({});
          }}
          className={`${fieldClass} h-10 max-w-[420px] min-w-0 flex-1 font-mono text-[14px]`}
        />
        {state.ok ? (
          <Dot tone="ok" label="Saved" />
        ) : (
          <button type="submit" disabled={pending || !value.trim()} className={`${buttonClass.secondary} h-10 px-4 text-[14px]`}>
            {pending ? "Saving…" : "Save"}
          </button>
        )}
      </div>
      {state.error && <p className="text-[13px] text-warn">{state.error}</p>}
    </form>
  );
}

/** The keys a package still needs to run, each settable here. */
export function KeysNeeded({ names }: { names: string[] }) {
  if (!names.length) return null;
  return (
    <div className="flex flex-col gap-3 rounded-[12px] bg-warn-soft px-4 py-3.5">
      <p className="text-[13.5px] text-ink-2">Needs these keys to run:</p>
      {names.map((name) => (
        <SecretField key={name} name={name} />
      ))}
    </div>
  );
}

/**
 * Strut's warnings about a package, folded to one line: how many, and what
 * they are about when they all name it. Opened, the warnings that say the
 * same thing say it once, around a line for each thing they name.
 */
export function Warnings({ warnings }: { warnings: readonly string[] }) {
  const groups = groupWarnings(warnings);
  if (!groups.length) return null;
  const count = groups.reduce((n, g) => n + Math.max(1, g.items.length), 0);
  const subject = count > 1 ? warningsSubject(warnings) : undefined;
  // Said once, in the line: not again in each group.
  const unnamed = (s: string) => (subject && s === `${subject}:` ? "" : subject && s.startsWith(`${subject}: `) ? s.slice(subject.length + 2) : s);
  return (
    <details className="group/warnings text-[13px]">
      <summary className="flex w-fit cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 [&::-webkit-details-marker]:hidden">
        <Dot tone="attention" label={count === 1 ? "1 warning" : `${count} warnings`} />
        {subject && <span className="break-all text-ink-2">about {subject}</span>}
        <span className="text-ink-3">
          <span className="group-open/warnings:hidden">Show</span>
          <span className="hidden group-open/warnings:inline">Hide</span>
        </span>
      </summary>
      <div className="mt-2 flex flex-col gap-3 border-l-2 border-rule-soft pl-3 text-ink-3">
        {groups.map((g, i) => (
          <div key={i} className="flex flex-col gap-1.5">
            {unnamed(g.head) && <p className="break-words">{unnamed(g.head)}</p>}
            {g.items.length > 0 && (
              <ul className="flex flex-col gap-1">
                {g.items.map((item) => (
                  <li key={item} className="font-mono text-[12.5px] break-all text-ink-2">
                    {item}
                  </li>
                ))}
              </ul>
            )}
            {g.tail && <p className="break-words">…{g.tail}</p>}
          </div>
        ))}
      </div>
    </details>
  );
}

/** The images a package declares that the box doesn't run as declared: each to add, to update, or taken by another. */
export function ImagesNeeded({ pkg, needs }: { pkg: string; needs: readonly ImageNeed[] }) {
  const open = needs.filter((n) => n.state !== "added");
  if (!open.length) return null;
  return (
    <div className="flex flex-col gap-4 rounded-[12px] bg-warn-soft px-4 py-3.5">
      {open.map((n) => (
        <ImageNeeded key={n.want.name} pkg={pkg} need={n} />
      ))}
    </div>
  );
}

/** An install's package, once it is done: its images, read now, when strut says one isn't answering. */
export function ImagesNeededFor({ pkg, names }: { pkg: string; names: readonly string[] }) {
  const [needs, setNeeds] = useState<ImageNeed[]>([]);
  const asked = names.length > 0;
  useEffect(() => {
    if (!asked) return;
    let live = true;
    void imagesFor(pkg)
      .then((found) => live && setNeeds(found))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [pkg, asked]);
  return <ImagesNeeded pkg={pkg} needs={needs} />;
}

const fieldId = (pkg: string, name: string, part: string) => `image-${pkg.replace("/", "-")}-${name}-${part}`;

function ImageNeeded({ pkg, need }: { pkg: string; need: ImageNeed }) {
  const { want } = need;
  const [cpus, setCpus] = useState(want.cpus !== undefined ? String(want.cpus) : "");
  const [memoryGb, setMemoryGb] = useState(want.memoryGb !== undefined ? String(want.memoryGb) : "");
  const [values, setValues] = useState<Record<string, string>>({});
  const [state, setState] = useState<{ ok?: boolean; error?: string }>({});
  const [pending, start] = useTransition();
  const save = (typed: Parameters<typeof addImage>[2]) =>
    start(async () => {
      const r = await addImage(pkg, want.name, typed);
      setState(r.error ? { error: r.error } : { ok: true });
    });
  const done = state.ok && <Dot tone="ok" label={need.state === "update" ? "Updated" : "Added"} />;
  const error = state.error && <p className="text-[13px] text-warn">{state.error}</p>;

  if (need.state === "taken") {
    return (
      <p className="text-[13.5px] text-ink-2">
        Needs an image: <span className="font-mono text-[13px]">{want.name}</span> is taken by {takenBy(need.by)}.
      </p>
    );
  }
  if (need.state === "update") {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-[13.5px] text-ink-2">
          New image for <span className="font-mono text-[13px]">{want.name}</span>:
        </p>
        <code className="font-mono text-[12.5px] text-ink [overflow-wrap:anywhere]">{want.image}</code>
        <p className="text-[12.5px] text-ink-3">
          Runs now: <code className="font-mono [overflow-wrap:anywhere]">{need.runs}</code>
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {done || (
            <button type="button" disabled={pending} onClick={() => save({})} className={`${buttonClass.secondary} h-9 px-4 text-[14px]`}>
              {pending ? "Updating…" : "Update image"}
            </button>
          )}
        </div>
        {error}
      </div>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save({ cpus, memoryGb, values });
      }}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <p className="text-[13.5px] text-ink-2">Needs an image:</p>
        <span className="font-mono text-[14px] text-ink">{want.name}</span>
        <code className="font-mono text-[12.5px] text-ink-3 [overflow-wrap:anywhere]">{want.image}</code>
        {want.chromium && <span className="text-[12.5px] text-ink-3">Runs Chromium</span>}
      </div>
      {(want.settings ?? []).map((name) => (
        <div key={name} className="flex flex-col gap-1.5">
          <label htmlFor={fieldId(pkg, want.name, name)} className="font-mono text-[13px] text-ink">
            {name}
            {name === want.mcp?.token && <span className="ml-2 font-sans text-[12px] text-ink-3">Strut too</span>}
          </label>
          <input
            id={fieldId(pkg, want.name, name)}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={values[name] ?? ""}
            disabled={pending || state.ok}
            placeholder="Random if blank"
            onChange={(e) => setValues((now) => ({ ...now, [name]: e.target.value }))}
            className={`${fieldClass} h-10 max-w-[420px] font-mono text-[14px]`}
          />
        </div>
      ))}
      <div className="flex flex-wrap gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fieldId(pkg, want.name, "cpus")} className="text-[13px] text-ink">
            CPUs
          </label>
          <input
            id={fieldId(pkg, want.name, "cpus")}
            inputMode="decimal"
            value={cpus}
            disabled={pending || state.ok}
            placeholder="Half"
            onChange={(e) => setCpus(e.target.value)}
            className={`${fieldClass} h-10 w-[120px] text-[14px]`}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fieldId(pkg, want.name, "memory")} className="text-[13px] text-ink">
            Memory (GB)
          </label>
          <input
            id={fieldId(pkg, want.name, "memory")}
            inputMode="decimal"
            value={memoryGb}
            disabled={pending || state.ok}
            placeholder="Half"
            onChange={(e) => setMemoryGb(e.target.value)}
            className={`${fieldClass} h-10 w-[120px] text-[14px]`}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {done || (
          <button type="submit" disabled={pending} className={`${buttonClass.secondary} h-10 px-4 text-[14px]`}>
            {pending ? "Adding…" : "Add"}
          </button>
        )}
      </div>
      {error}
    </form>
  );
}

/** What to do when strut could not read a private repository with this admin's own account: connect it, through the box's seam, then come `back`. */
export function ConnectLine({ offer, then, back }: { offer: ConnectOffer; then: string; back?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13.5px] text-ink-2">
      <a href={connectHref(offer, back)} className={`${buttonClass.secondary} h-9 px-4 text-[14px]`}>
        Connect {offer.name}
      </a>
      <span>
        Connect your {offer.name} account, then {then}.
      </span>
    </div>
  );
}
