"use client";

import { useActionState } from "react";

import { LogoMark } from "@/components/logo-mark";
import { fieldClass, FormNote, Labelled, Submit } from "@/components/form";
import { saveLogo, type LogoResult } from "./actions";

/** The org's logo: an uploaded image or a URL, shown in the rail; empty goes back to the stadeum mark. */
export function LogoForm({ logo }: { logo: string | null }) {
  const [state, action] = useActionState<LogoResult, FormData>(saveLogo, {});
  const shown = state.logo === undefined ? logo : state.logo;
  return (
    <form action={action} className="flex flex-col gap-4 rounded-xl border border-rule p-5">
      <div className="flex items-center gap-4">
        <span className="grid size-14 place-items-center rounded-xl border border-rule bg-surface text-ink">
          {shown ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={shown} alt="Logo" className="size-10 object-contain" />
          ) : (
            <LogoMark size={32} />
          )}
        </span>
        <div>
          <h2 className="text-[15px] font-medium text-ink">Logo</h2>
          <p className="text-[13px] text-ink-3">Shown beside the wordmark in the rail. Without one, the stadeum mark.</p>
        </div>
      </div>
      <Labelled id="logo-file" label="Upload an image" hint="PNG, JPEG, WebP, GIF or SVG, up to 256 KB.">
        <input id="logo-file" name="file" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" className={fieldClass} />
      </Labelled>
      <Labelled id="logo-url" label="Or an image URL" hint="https only.">
        <input id="logo-url" name="url" type="url" placeholder="https://example.com/logo.png" className={fieldClass} />
      </Labelled>
      <label className="flex items-center gap-2 text-[13px] text-ink-2">
        <input type="checkbox" name="clear" /> Remove the logo
      </label>
      <div className="flex items-center gap-4">
        <Submit pendingLabel="Saving…" className="h-10 rounded-[10px] bg-ink px-4 text-[14px] font-medium text-paper disabled:opacity-60">
          Save logo
        </Submit>
        <FormNote state={state} />
      </div>
    </form>
  );
}
