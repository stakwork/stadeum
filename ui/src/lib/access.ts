import { randomBytes } from "node:crypto";
import type { Prisma, User } from "@prisma/client";

import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { buildActor } from "@/lib/mothership/actor";
import { parsePeelPubkey, sphinxAccount } from "@/lib/peel-key";
import { isAdmin, isRole, type Role } from "@/lib/roles";
import { linkAccount, StrutHttpError } from "@/lib/strut/client";

/**
 * Who may sign in. Existing people always; otherwise, in order: the first
 * admin (becomes admin), an invited email or Peel pubkey (the invite's role),
 * or an allowlisted email domain (member). Everyone else is refused.
 *
 * The first admin is the person `STADEUM_ADMIN_EMAIL` and/or
 * `STADEUM_ADMIN_PEEL_PUBKEY` names, while the box has no admin; with
 * neither named, the very first person to sign in. A box whose name is
 * public before its admin arrives names them, so the first stranger through
 * the door is not it.
 */

export const normaliseEmail = (e: string) => e.trim().toLowerCase();

export const emailDomain = (email: string) => email.split("@")[1] ?? "";

const newUserId = () => randomBytes(10).toString("hex");

export type AdmitResult = { user: User; created: boolean } | { user: null; reason: "not-invited" | "invalid-email" };

export async function admit(rawEmail: string, name?: string | null): Promise<AdmitResult> {
  const email = normaliseEmail(rawEmail);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { user: null, reason: "invalid-email" };

  // One transaction: SQLite serialises writers, so two first sign-ins
  // cannot both see an empty table and both become admin.
  return db.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({ where: { email } });
    if (existing) {
      const user = await tx.user.update({
        where: { id: existing.id },
        data: { lastSeenAt: new Date(), ...(name && !existing.name ? { name } : {}) },
      });
      return { user, created: false };
    }

    let role: Role | null = null;
    const invite = await tx.invite.findUnique({ where: { email } });
    const namedEmail = env.adminEmail();
    const namedPeel = env.adminPeelPubkey();
    const hasNamedAdmin = !!(namedEmail || namedPeel);
    const firstAdmin = hasNamedAdmin
      ? !!namedEmail && email === namedEmail && (await tx.user.count({ where: { role: "admin" } })) === 0
      : (await tx.user.count()) === 0;
    if (firstAdmin) role = "admin";
    else if (invite && !invite.acceptedAt) role = isRole(invite.role) ? invite.role : "member";
    else if (env.allowedDomains().includes(emailDomain(email))) role = "member";
    if (!role) return { user: null, reason: "not-invited" as const };

    const id = newUserId();
    const peelPubkey = firstAdmin && namedPeel ? namedPeel : null;
    const user = await tx.user.create({
      data: { id, email, peelPubkey, name: name ?? null, role, actor: buildActor(email, id, peelPubkey), lastSeenAt: new Date() },
    });
    if (invite) await tx.invite.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } });
    return { user, created: true };
  });
}

/** The person a Peel key signs in: the one admitted by it, or who signed for it from their own session. */
export const personByPeel = (pubkey: string, tx: Prisma.TransactionClient = db): Promise<User | null> =>
  tx.user.findFirst({ where: { OR: [{ peelPubkey: pubkey }, { peelKeys: { some: { pubkey } } }] } });

/** Every Peel key that signs the person in, the one they were admitted by first. */
export async function peelKeysOf(user: Pick<User, "id" | "peelPubkey">, tx: Prisma.TransactionClient = db): Promise<string[]> {
  const kept = await tx.peelKey.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
  return [...new Set([...(user.peelPubkey ? [user.peelPubkey] : []), ...kept.map((k) => k.pubkey)])];
}

/** Keeps a Peel key the person signed for. False, keeping nothing, when it signs someone else in. */
export async function keepPeelKey(userId: string, pubkey: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const held = await personByPeel(pubkey, tx);
    if (held) return held.id === userId;
    await tx.peelKey.create({ data: { pubkey, userId } });
    return true;
  });
}

/**
 * Stops a Peel key signing the person in. False, changing nothing, when it
 * is the only way in for someone with no email.
 */
export async function dropPeelKey(userId: string, pubkey: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) return false;
    const others = (await peelKeysOf(user, tx)).filter((k) => k !== pubkey);
    if (!user.email && !others.length) return false;
    await tx.peelKey.deleteMany({ where: { userId, pubkey } });
    if (user.peelPubkey === pubkey) await tx.user.update({ where: { id: userId }, data: { peelPubkey: others[0] ?? null } });
    return true;
  });
}

export type AdmitPeelResult =
  | { user: User; created: boolean; inviteId?: string }
  | { user: null; reason: "not-invited" | "invalid-pubkey" };

/**
 * Admit a person by their verified Peel pubkey (66-hex compressed secp256k1).
 * Matches a key that signs someone in already (`personByPeel`), the named
 * `STADEUM_ADMIN_PEEL_PUBKEY` initial admin (or first-ever user when no admin is
 * named), or a pending Peel invite. Members linked in Strut alone are resolved
 * before calling this.
 */
export async function admitPeel(rawPubkey: string, name?: string | null): Promise<AdmitPeelResult> {
  const pubkey = parsePeelPubkey(rawPubkey);
  if (!pubkey) return { user: null, reason: "invalid-pubkey" };

  return db.$transaction(async (tx) => {
    const existing = await personByPeel(pubkey, tx);
    if (existing) {
      const user = await tx.user.update({
        where: { id: existing.id },
        data: { lastSeenAt: new Date(), ...(name && !existing.name ? { name } : {}) },
      });
      return { user, created: false };
    }

    let role: Role | null = null;
    const invite = await tx.invite.findUnique({ where: { peelPubkey: pubkey } });
    const namedEmail = env.adminEmail();
    const namedPeel = env.adminPeelPubkey();
    const hasNamedAdmin = !!(namedEmail || namedPeel);
    const firstAdmin = hasNamedAdmin
      ? !!namedPeel && pubkey === namedPeel && (await tx.user.count({ where: { role: "admin" } })) === 0
      : (await tx.user.count()) === 0;
    if (firstAdmin) role = "admin";
    else if (invite && !invite.acceptedAt) role = isRole(invite.role) ? invite.role : "member";
    if (!role) return { user: null, reason: "not-invited" as const };

    const id = newUserId();
    const email = firstAdmin && namedEmail ? namedEmail : null;
    const user = await tx.user.create({
      data: {
        id,
        email,
        peelPubkey: pubkey,
        name: name ?? null,
        role,
        actor: buildActor(email, id, pubkey),
        lastSeenAt: new Date(),
      },
    });
    if (invite) await tx.invite.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } });
    return { user, created: true, ...(invite ? { inviteId: invite.id } : {}) };
  });
}

/**
 * Idempotently bootstrap the initial Peel admin named by `STADEUM_ADMIN_PEEL_PUBKEY`
 * and register their `sphinx:<pubkey> -> actor` admin link in Strut so they can
 * sign straight in with Peel on first boot.
 *
 * Returns `true` when settled (nothing to do, linked, or Strut returned 404/409),
 * or `false` when Strut was unreachable so the startup recheck loop retries.
 */
export async function bootstrapAdminPeel(): Promise<boolean> {
  const pubkey = env.adminPeelPubkey();
  if (!pubkey) return true;

  const namedEmail = env.adminEmail();
  const admin = await db.$transaction(async (tx) => {
    const byPubkey = await personByPeel(pubkey, tx);
    if (byPubkey) return byPubkey;

    if (namedEmail) {
      const byEmail = await tx.user.findUnique({ where: { email: namedEmail } });
      if (byEmail && byEmail.role === "admin") {
        return byEmail.peelPubkey
          ? byEmail
          : tx.user.update({ where: { id: byEmail.id }, data: { peelPubkey: pubkey } });
      }
    }

    if ((await tx.user.count({ where: { role: "admin" } })) > 0) return null;

    const id = newUserId();
    return tx.user.create({
      data: {
        id,
        email: namedEmail ?? null,
        peelPubkey: pubkey,
        role: "admin",
        actor: buildActor(namedEmail ?? null, id, pubkey),
      },
    });
  });

  if (!admin || admin.peelPubkey !== pubkey) return true;

  try {
    await linkAccount(admin.actor, sphinxAccount(pubkey), {
      role: isAdmin(admin.role) ? "admin" : "member",
      ...(admin.name ? { name: admin.name } : {}),
    });
    return true;
  } catch (err) {
    if (err instanceof StrutHttpError && err.status === 409) {
      console.warn(`[bootstrap] initial Peel admin key is already linked to another actor in Strut: ${err.detail ?? err.message}`);
      return true;
    }
    console.warn(`[bootstrap] could not register initial Peel admin in Strut: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
