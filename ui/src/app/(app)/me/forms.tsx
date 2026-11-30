"use client";

import { useActionState } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass, FormNote, Submit } from "@/components/form";
import { connectStadeum, type FormState } from "./actions";

/** An admin's Connect: another Stadeum's address, then its Allow page. */
export function ConnectForm() {
  const [state, action] = useActionState<FormState, FormData>(connectStadeum, {});
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-1.5">
        <label htmlFor="stadeum-address" className="text-[13px] font-medium text-ink">
          Address
        </label>
        {/* Mounted again with each address an action returns: React sets a default only at mount, and resets the form to it. */}
        <input
          key={state.address ?? ""}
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
      {state.error && (
        <div className="basis-full">
          <FormNote state={state} />
        </div>
      )}
    </form>
  );
}
