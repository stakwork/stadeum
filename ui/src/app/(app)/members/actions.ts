"use server";

import { revalidatePath } from "next/cache";

import { normaliseEmail } from "@/lib/access";
import { db } from "@/lib/db";
import { removeUser, setRole } from "@/lib/members";
import { endModelAccess } from "@/lib/mothership/revoke";
import { makePasswordLink } from "@/lib/password";
import { parsePeelPubkey, shortPubkey, sphinxAccount } from "@/lib/peel-key";
import { isRole, type Role } from "@/lib/roles";
import { requireAdmin } from "@/lib/session";
import { forgetLinks, linksOf } from "@/lib/stadeums";
import { deleteDelegation, linkAccount, listAccounts, lookupAccount, unlinkAccount } from "@/lib/strut/client";

export type FormState = { ok?: string; error?: string };

export async function invite(_prev: FormState, form: FormData): Promise<FormState> {
  const me = await requireAdmin();
  const role = form.get("role");
  if (!isRole(role)) return { error: "Choose Admin or Member." };

  const method = String(form.get("method") ?? "email");
  if (method === "peel") {
    const peelPubkey = parsePeelPubkey(String(form.get("peelPubkey") ?? ""));
    if (!peelPubkey) return { error: "Enter a 66-hex Peel pubkey (starting with 02 or 03) or full Sphinx address." };
    if (await db.user.findUnique({ where: { peelPubkey } })) {
      return { error: `Peel key ${shortPubkey(peelPubkey)} is already a member.` };
    }
    const existingLink = await lookupAccount(sphinxAccount(peelPubkey)).catch(() => null);
    if (existingLink && existingLink !== "unsupported" && existingLink.linked) {
      const existingUser = await db.user.findUnique({ where: { actor: existingLink.actor } });
      if (existingUser) return { error: `Peel key ${shortPubkey(peelPubkey)} is already linked to a member.` };
    }
    await db.invite.upsert({
      where: { peelPubkey },
      create: { peelPubkey, role, invitedById: me.id },
      update: { role, invitedById: me.id, acceptedAt: null, createdAt: new Date() },
    });
    revalidatePath("/members");
    return { ok: `Invited Peel ${shortPubkey(peelPubkey)}.` };
  }

  const email = normaliseEmail(String(form.get("email") ?? ""));
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "That doesn't look like an email address." };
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
      ...(invite.email ? [db.passwordLink.deleteMany({ where: { email: invite.email } })] : []),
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
  const email = row?.email;
  const url = email && (await makePasswordLink(email));
  return email && url ? { email, url } : { error: "No link can be made for this person." };
}

export async function changeRole(form: FormData) {
  const me = await requireAdmin();
  const id = String(form.get("id"));
  const role = form.get("role");
  if (!isRole(role)) return;
  const changed = await setRole(me, id, role);
  // Update their Peel link role in place via POST /people/accounts so Peel-only
  // members are never locked out; fall back to unlink only on older Struts (404).
  if (changed.user) await syncPeelRole(changed.user.actor, role);
  revalidatePath("/members");
}

export async function removeMember(form: FormData) {
  const me = await requireAdmin();
  const id = String(form.get("id"));
  const links = await linksOf(id);
  const removed = await removeUser(me, id);
  if (!removed.user) return;
  const target = removed.user;
  // Their model access at the gateway. The removal recorded it as owed, so
  // upkeep finishes what fails here.
  await endModelAccess(target).catch((err) =>
    console.warn(`[members] could not end ${target.actor}'s model access yet: ${err instanceof Error ? err.message : String(err)}`),
  );
  // Their own links to other Stadeums: out of strut, and each other box told.
  await forgetLinks(links);
  // Strut should stop billing to someone who has left. Best-effort: the
  // person can no longer sign in either way.
  await deleteDelegation(target.actor).catch((err) =>
    console.warn(`[members] could not remove Strut delegation for ${target.actor}: ${err instanceof Error ? err.message : String(err)}`),
  );
  // Their Peel too, or it keeps renewing its token.
  await unlinkPeel(target.actor);
  revalidatePath("/members");
}

/**
 * Update the role on every account linked to `actor` in strut in place
 * (`POST /people/accounts`). Only falls back to unlinking on an older strut
 * that does not implement `POST /people/accounts` (404 `"unsupported"`).
 */
async function syncPeelRole(actor: string, role: Role) {
  const warn = (err: unknown) =>
    console.warn(`[members] could not update ${actor}'s Peel role: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
  const links = await listAccounts(actor).catch(warn);
  if (!Array.isArray(links)) return;
  for (const { account } of links) {
    const updated = await linkAccount(actor, account, { role }).catch(warn);
    if (updated === "unsupported") {
      await unlinkAccount(actor, account).catch(warn);
    }
  }
}

/**
 * Unlink every account linked to the person in strut (their Peel, strut
 * specs/API.md §13.6), as them. Best-effort, like the delegation: a strut
 * that fails never fails the removal.
 */
async function unlinkPeel(actor: string) {
  const warn = (err: unknown) =>
    console.warn(`[members] could not unlink ${actor}'s accounts: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
  const links = await listAccounts(actor).catch(warn);
  if (!Array.isArray(links)) return;
  for (const { account } of links) await unlinkAccount(actor, account).catch(warn);
}
