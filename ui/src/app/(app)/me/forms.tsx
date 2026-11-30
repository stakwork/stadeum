"use client";

import { useActionState } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass, FormNote, Submit } from "@/components/form";
import { connectStadeum, type FormState } from "./actions";

/** Connect: another Stadeum's address, then its Allow page. An admin may make the link everyone's here. */
export function ConnectForm({ admin }: { admin: boolean }) {
  const [state, action] = useActionState<FormState, FormData>(connectStadeum, {});
  // Mounted again with what an action returns: React sets a default only at mount, and resets the form to it.
  const kept = `${state.address ?? ""}|${state.everyone ? 1 : 0}`;
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-1.5">
        <label htmlFor="stadeum-address" className="text-[13px] font-medium text-ink">
          Address
        </label>
        <input
          key={kept}
          id="stadeum-address"
          name="address"
          required
          placeholder="team.example.com"
          defaultValue={state.address}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className={fieldClass}
        />
      </div>
      <Submit className={buttonClass.primary}>Connect</Submit>
      {admin && (
        <label className="flex basis-full items-center gap-2.5 text-[14px] text-ink">
          <input key={kept} type="checkbox" name="everyone" defaultChecked={state.everyone} className="size-4 accent-accent" />
          For everyone here
        </label>
      )}
      {state.error && (
        <div className="basis-full">
          <FormNote state={state} />
        </div>
      )}
    </form>
  );
}
