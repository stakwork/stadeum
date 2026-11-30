"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAdmin, requireUser } from "@/lib/session";
import { removeGrant, removeLink, startConnect } from "@/lib/stadeums";

/** Why Connect stopped, and the address it was given, kept in the field. */
export type FormState = { error?: string; address?: string };

/** Connect: on to the other Stadeum's Allow page, or why not (lib/stadeums.ts). */
export async function connectStadeum(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const address = String(form.get("address") ?? "");
  const started = await startConnect(user, address);
  if (!started.ok) return { error: started.error, address };
  redirect(started.url);
}

/** Remove a link to another Stadeum: an admin's, since it is everyone's. */
export async function removeStadeum(form: FormData) {
  await requireAdmin();
  await removeLink(String(form.get("id"))).catch((err) =>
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
