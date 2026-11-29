"use client";

import { useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass } from "@/components/form";
import { Dot } from "@/components/state";
import { connectHref, type ConnectOffer } from "@/lib/packages";
import { setSecret } from "./actions";

/** What the Packages and Publishing pages share: their cards, a key a package needs, and an account to connect. */

export const card = "rounded-xl border border-rule bg-surface";
export const small =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-rule-strong bg-surface px-3 text-[13px] font-medium text-ink transition-colors duration-150 hover:border-ink-3 disabled:pointer-events-none disabled:opacity-50";
export const empty = "rounded-xl border border-dashed border-dash px-5 py-6 text-[14px] text-ink-2";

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
