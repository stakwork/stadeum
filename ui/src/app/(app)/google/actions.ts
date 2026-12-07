"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { signIn } from "@/auth";
import { googleApp, readInput, removeGoogleApp, saveGoogleApp, startTry } from "@/lib/google-app";
import { requireAdmin } from "@/lib/session";

export type SaveResult = { ok?: string; error?: string };

/** Keeps the box's own Google app. A blank secret keeps the saved one. */
export async function saveGoogle(_prev: SaveResult, form: FormData): Promise<SaveResult> {
  await requireAdmin();
  const read = readInput(form, !!(await googleApp()));
  if (!read.ok) return { error: read.error };
  await saveGoogleApp(read.input);
  revalidatePath("/google");
  return { ok: "Saved." };
}

/** Back to the host's apps. */
export async function removeGoogle(): Promise<void> {
  await requireAdmin();
  await removeGoogleApp();
  revalidatePath("/google");
}

/**
 * An admin signs in with the box's own app before anyone else does
 * (lib/google-app.ts): their browser is marked as trying it, and goes to
 * Google with it. Back here, signed in, everyone signs in with it.
 */
export async function trySignIn(): Promise<void> {
  await requireAdmin();
  if (!(await googleApp())?.signIn) redirect("/google");
  await startTry();
  redirect(await signIn("google", { redirectTo: "/google", redirect: false }));
}
