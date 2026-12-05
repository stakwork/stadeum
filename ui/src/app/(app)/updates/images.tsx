"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass, FormNote, Labelled } from "@/components/form";
import type { ImageForPage } from "@/lib/ops/added";
import { saveImage, type FormState } from "./actions";

type Row = { key: number; name: string; strut: boolean; saved: boolean };

/**
 * Add an image, or change one (`image`). A saved setting's value is never
 * sent back to the page: left blank, it stays as it is. Submitted by hand,
 * not as the form's action, so a refusal keeps what was typed (React resets
 * a form after its action); the add form is emptied once it is added.
 */
export function ImageForm({ image }: { image?: ImageForPage }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveImage, {});
  const form = useRef<HTMLFormElement>(null);
  const id = image ? `image-${image.name}` : "image-new";
  const [rows, setRows] = useState<Row[]>(() => (image?.settings ?? []).map((s, key) => ({ key, name: s.name, strut: s.strut, saved: true })));
  const [next, setNext] = useState(rows.length);
  const add = () => {
    setRows((r) => [...r, { key: next, name: "", strut: false, saved: false }]);
    setNext((n) => n + 1);
  };
  useEffect(() => {
    if (image || !state.ok) return;
    form.current?.reset();
    setRows([]);
  }, [image, state]);
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => action(data));
  };

  return (
    <form ref={form} onSubmit={submit} className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
        <Labelled id={`${id}-name`} label="Name" hint="Strut reaches it by this name.">
          {image ? (
            <>
              <input type="hidden" name="name" value={image.name} />
              <input id={`${id}-name`} value={image.name} disabled className={`${fieldClass} font-mono text-[14px]`} />
            </>
          ) : (
            <input id={`${id}-name`} name="name" required placeholder="search-tools" className={`${fieldClass} font-mono text-[14px]`} />
          )}
        </Labelled>
        <Labelled id={`${id}-image`} label="Image">
          <input
            id={`${id}-image`}
            name="image"
            required
            defaultValue={image?.image}
            placeholder="ghcr.io/acme/search-tools:1.2.0"
            className={`${fieldClass} font-mono text-[14px]`}
          />
        </Labelled>
      </div>

      <fieldset className="flex flex-col gap-2.5">
        <legend className="mb-1.5 text-[13px] font-medium text-ink">Settings</legend>
        {rows.map((r, i) => (
          <div key={r.key} className="grid items-center gap-2 sm:grid-cols-[minmax(0,220px)_minmax(0,1fr)_auto_auto]">
            <input
              name={`setting-${i}-name`}
              aria-label="Setting name"
              defaultValue={r.name}
              readOnly={r.saved}
              placeholder="API_TOKEN"
              className={`${fieldClass} font-mono text-[14px]`}
            />
            <input
              name={`setting-${i}-value`}
              aria-label="Value"
              type="password"
              autoComplete="off"
              placeholder={r.saved ? "Unchanged" : "Random if blank"}
              className={`${fieldClass} font-mono text-[14px]`}
            />
            <label className="flex items-center gap-2 text-[13.5px] whitespace-nowrap text-ink-2">
              <input type="checkbox" name={`setting-${i}-strut`} defaultChecked={r.strut} className="size-4 accent-[var(--accent)]" />
              Strut too
            </label>
            <button type="button" onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))} className={buttonClass.quiet}>
              Remove
            </button>
          </div>
        ))}
        <div>
          <button type="button" onClick={add} className={buttonClass.quiet}>
            Add a setting
          </button>
        </div>
      </fieldset>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-[repeat(2,minmax(0,140px))_minmax(0,1fr)]">
        <Labelled id={`${id}-cpus`} label="CPUs">
          <input id={`${id}-cpus`} name="cpus" inputMode="decimal" defaultValue={image?.cpus ?? ""} placeholder="Half" className={fieldClass} />
        </Labelled>
        <Labelled id={`${id}-memory`} label="Memory (GB)">
          <input id={`${id}-memory`} name="memoryGb" inputMode="decimal" defaultValue={image?.memoryGb ?? ""} placeholder="Half" className={fieldClass} />
        </Labelled>
        <p className="col-span-2 self-end pb-3 text-[13px] text-ink-3 sm:col-span-1">The most it may use. Blank: half of this server&rsquo;s.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Labelled id={`${id}-keep`} label="Keep files in" hint="Kept across restarts and new versions. Not in the backups.">
          <input id={`${id}-keep`} name="keep" defaultValue={image?.keep ?? ""} placeholder="/data" className={`${fieldClass} font-mono text-[14px]`} />
        </Labelled>
        <label className="flex items-start gap-3 self-center text-[14.5px] text-ink">
          <input type="checkbox" name="chromium" defaultChecked={image?.chromium} className="mt-1 size-4 accent-[var(--accent)]" />
          <span className="flex flex-col gap-0.5">
            Runs Chromium
            <span className="text-[13px] text-ink-3">Chromium&rsquo;s sandbox and more shared memory.</span>
          </span>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={pending} className={buttonClass.primary}>
          {pending ? "Saving…" : image ? "Save" : "Add"}
        </button>
        <FormNote state={state} />
      </div>
    </form>
  );
}
