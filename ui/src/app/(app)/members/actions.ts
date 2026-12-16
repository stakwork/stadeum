"use server";

import { revalidatePath } from "next/cache";

import { normaliseEmail } from "@/lib/access";
import { db } from "@/lib/db";
import { removeUser, setRole, syncRolesToStrut } from "@/lib/members";
import { makePasswordLink } from "@/lib/password";
import { isRole } from "@/lib/roles";
import { requireAdmin } from "@/lib/session";
import { forgetLinks, linksOf } from "@/lib/stadeums";
import { deleteDelegation } from "@/lib/strut/client";

export type FormState = { ok?: string; error?: string };

export async function invite(_prev: FormState, form: FormData): Promise<FormState> {
  const me = await requireAdmin();
  const email = normaliseEmail(String(form.get("email") ?? ""));
  const role = form.get("role");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "That doesn't look like an email address." };
  if (!isRole(role)) return { error: "Choose Admin or Member." };
  if (await db.user.findUnique({ where: { email } })) return { error: `${email} is already a member.` };
  await db.invite.upsert({
    where: { email },
    create: { email, role, invitedById: me.id },
    update: { role, invitedById: me.id, acceptedAt: null, createdAt: new Date() },
  });
  revalidatePath("/members");
  return { ok: `Invited ${email}.` };
}

export async function revokeInvite(form: FormData) {
  await requireAdmin();
  const invite = await db.invite.findFirst({ where: { id: String(form.get("id")), acceptedAt: null } });
  if (invite) {
    // Its password link goes with it, or the link would still let the person in.
    await db.$transaction([
      db.passwordLink.deleteMany({ where: { email: invite.email } }),
      db.invite.deleteMany({ where: { id: invite.id, acceptedAt: null } }),
    ]);
  }
  revalidatePath("/members");
}

/**
 * A new link the admin hands an invited person, or a member who signs in
 * with a password, who chooses a password with it (lib/password.ts). It is
 * shown this once, and the one made before stops working.
 */
export async function passwordLink(kind: "member" | "invite", id: string): Promise<{ email: string; url: string } | { error: string }> {
  await requireAdmin();
  const row =
    kind === "member"
      ? await db.user.findUnique({ where: { id }, select: { email: true } })
      : await db.invite.findFirst({ where: { id, acceptedAt: null }, select: { email: true } });
  const url = row && (await makePasswordLink(row.email));
  return url ? { email: row.email, url } : { error: "No link can be made for this person." };
}

export async function changeRole(form: FormData) {
  const me = await requireAdmin();
  const id = String(form.get("id"));
  const role = form.get("role");
  if (!isRole(role)) return;
  const changed = await setRole(me, id, role);
  if (changed.ok) await syncRolesToStrut();
  revalidatePath("/members");
}

export async function removeMember(form: FormData) {
  const me = await requireAdmin();
  const id = String(form.get("id"));
  const links = await linksOf(id);
  const removed = await removeUser(me, id);
  if (!removed.user) return;
  const target = removed.user;
  // Their own links to other Stadeums: out of strut, and each other box told.
  await forgetLinks(links);
  // Strut should stop billing to someone who has left. Best-effort: the
  // person can no longer sign in either way.
  await deleteDelegation(target.actor).catch((err) =>
    console.warn(`[members] could not remove Strut delegation for ${target.actor}: ${err instanceof Error ? err.message : String(err)}`),
  );
  await syncRolesToStrut();
  revalidatePath("/members");
}
