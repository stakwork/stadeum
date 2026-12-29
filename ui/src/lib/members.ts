import type { User } from "@prisma/client";

import { peelKeysOf } from "@/lib/access";
import { db } from "@/lib/db";
import { personLabel } from "@/lib/peel-key";
import type { Role } from "@/lib/roles";

/**
 * Role changes and removals, with the guards: nobody changes their own
 * role or removes themselves, and the last admin can be neither demoted
 * nor removed. Each runs in one transaction, so two admins acting at once
 * cannot leave the org without one.
 */

export type MemberChange = { ok: true } | { ok: false; reason: "self" | "not-found" | "last-admin" };

/** Sets the person's role; returns them, as they were, only when it changed, so the caller can clean up elsewhere. */
export async function setRole(me: Pick<User, "id">, id: string, role: Role): Promise<MemberChange & { user?: User }> {
  if (id === me.id) return { ok: false, reason: "self" };
  return db.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { id } });
    if (!target) return { ok: false, reason: "not-found" } as const;
    if (target.role === role) return { ok: true } as const;
    if (target.role === "admin" && (await tx.user.count({ where: { role: "admin" } })) <= 1) {
      return { ok: false, reason: "last-admin" } as const;
    }
    await tx.user.update({ where: { id }, data: { role } });
    return { ok: true, user: target } as const;
  });
}

/**
 * Removes the person, any invite for their email or Peel pubkey, and any
 * password link, and records that what they have at the gateway and in strut
 * is to be ended (lib/mothership/revoke.ts); returns them so the caller can
 * clean up elsewhere.
 */
export async function removeUser(me: Pick<User, "id">, id: string): Promise<MemberChange & { user?: User }> {
  if (id === me.id) return { ok: false, reason: "self" };
  return db.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { id } });
    if (!target) return { ok: false, reason: "not-found" } as const;
    if (target.role === "admin" && (await tx.user.count({ where: { role: "admin" } })) <= 1) {
      return { ok: false, reason: "last-admin" } as const;
    }
    if (target.email) {
      await tx.invite.deleteMany({ where: { email: target.email } });
      await tx.passwordLink.deleteMany({ where: { email: target.email } });
    }
    await tx.invite.deleteMany({ where: { peelPubkey: { in: await peelKeysOf(target, tx) } } });
    await tx.user.delete({ where: { id } });
    await tx.revocation.create({ data: { userId: target.id, actor: target.actor } });
    return { ok: true, user: target } as const;
  });
}

/** Each actor strut names, as a person here reads it: their name, else email, else short Peel pubkey. An actor nobody here has is left out. */
export async function namesOf(actors: Iterable<string | undefined>): Promise<Map<string, string>> {
  const wanted = [...new Set([...actors].filter((a): a is string => !!a))];
  if (!wanted.length) return new Map();
  const people = await db.user.findMany({
    where: { actor: { in: wanted } },
    select: { actor: true, name: true, email: true, peelPubkey: true },
  });
  return new Map(people.map((p) => [p.actor, personLabel(p)]));
}
