"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { syncRolesToStrut } from "@/lib/members";
import { isAdmin } from "@/lib/roles";
import { requireUser } from "@/lib/session";
import { removeGrant, removeLink, startConnect } from "@/lib/stadeums";
import { accountChallenge, StrutHttpError, unlinkAccount, type AccountChallenge } from "@/lib/strut/client";

/** Why Connect stopped, and what it was given, kept in the form. */
export type FormState = { error?: string; address?: string; everyone?: boolean };

/** Connect: on to the other Stadeum's Allow page, or why not (lib/stadeums.ts). */
export async function connectStadeum(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const address = String(form.get("address") ?? "");
  const everyone = form.get("everyone") === "on";
  const started = await startConnect(user, address, everyone);
  if (!started.ok) return { error: started.error, address, everyone };
  redirect(started.url);
}

/** Remove a link to another Stadeum: the box's, by an admin; a person's own, by them. */
export async function removeStadeum(form: FormData) {
  const user = await requireUser();
  await removeLink(user, String(form.get("id"))).catch((err) =>
    console.warn(`[stadeums] the link was not removed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`),
  );
  revalidatePath("/me");
}

/** Remove another Stadeum's leave to work here as you. */
export async function removeAllowed(form: FormData) {
  const user = await requireUser();
  await removeGrant(user.id, String(form.get("id")));
  revalidatePath("/me");
}

/** Link Peel: a challenge naming the person signed in, for Peel to sign (strut specs/API.md §13.6), or why there is none. */
export async function linkPeel(): Promise<{ offer?: AccountChallenge; error?: string }> {
  const user = await requireUser();
  try {
    const offer = await accountChallenge(user.actor);
    if (isAdmin(user.role)) await syncRolesToStrut();
    return { offer };
  } catch (err) {
    console.warn(`[sphinx] no link challenge for ${user.actor}: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
    return { error: err instanceof StrutHttpError && err.detail ? err.detail : "Strut isn’t answering. Try again in a moment." };
  }
}

/** Remove a linked account: only ever the person's own, as strut removes nothing of anyone else's for them. */
export async function removeAccount(form: FormData) {
  const user = await requireUser();
  await unlinkAccount(user.actor, String(form.get("account") ?? "")).catch((err) =>
    console.warn(`[sphinx] the link was not removed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`),
  );
  revalidatePath("/me");
}
