import type { User } from "@prisma/client";

import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { withLock } from "@/lib/mothership/lock";
import type { Role } from "@/lib/roles";
import { syncAdminRoles } from "@/lib/strut/client";

/**
 * Role changes and removals, with the guards: nobody changes their own
 * role or removes themselves, and the last admin can be neither demoted
 * nor removed. Each runs in one transaction, so two admins acting at once
 * cannot leave the org without one.
 */

export type MemberChange = { ok: true } | { ok: false; reason: "self" | "not-found" | "last-admin" };

export async function setRole(me: Pick<User, "id">, id: string, role: Role): Promise<MemberChange> {
  if (id === me.id) return { ok: false, reason: "self" };
  return db.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { id } });
    if (!target) return { ok: false, reason: "not-found" } as const;
    if (target.role === "admin" && role !== "admin" && (await tx.user.count({ where: { role: "admin" } })) <= 1) {
      return { ok: false, reason: "last-admin" } as const;
    }
    await tx.user.update({ where: { id }, data: { role } });
    return { ok: true } as const;
  });
}

/** Removes the person, any invite for their email and any password link; returns them so the caller can clean up elsewhere. */
export async function removeUser(me: Pick<User, "id">, id: string): Promise<MemberChange & { user?: User }> {
  if (id === me.id) return { ok: false, reason: "self" };
  return db.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { id } });
    if (!target) return { ok: false, reason: "not-found" } as const;
    if (target.role === "admin" && (await tx.user.count({ where: { role: "admin" } })) <= 1) {
      return { ok: false, reason: "last-admin" } as const;
    }
    await tx.invite.deleteMany({ where: { email: target.email } });
    await tx.passwordLink.deleteMany({ where: { email: target.email } });
    await tx.user.delete({ where: { id } });
    return { ok: true, user: target } as const;
  });
}

/** Each actor strut names, as a person here reads it: their name, else their email. An actor nobody here has is left out. */
export async function namesOf(actors: Iterable<string | undefined>): Promise<Map<string, string>> {
  const wanted = [...new Set([...actors].filter((a): a is string => !!a))];
  if (!wanted.length) return new Map();
  const people = await db.user.findMany({ where: { actor: { in: wanted } }, select: { actor: true, name: true, email: true } });
  return new Map(people.map((p) => [p.actor, p.name || p.email]));
}

/**
 * Reconciles the box's admin actors with strut (`PUT /people/roles`).
 * Serialised on one lock so rapid role changes and background upkeep never
 * overwrite each other out of order. Best-effort: logs warnings and never
 * throws when strut is unreachable or predates the route (404). Returns
 * `true` once settled (synced, unsupported, or unconfigured) and `false` on
 * a transient failure so startup upkeep retries.
 */
export function syncRolesToStrut(): Promise<boolean> {
  return withLock("strut-roles", async () => {
    if (!env.sharedToken()) return true;
    try {
      const admins = (await db.user.findMany({ where: { role: "admin" }, select: { actor: true }, orderBy: { actor: "asc" } })).map((u) => u.actor);
      const res = await syncAdminRoles(admins);
      if (res === "unsupported") {
        console.warn("[roles] strut does not support /people/roles (404); admin roles were not synced");
        return true;
      }
      return true;
    } catch (err) {
      console.warn(`[roles] could not sync admin roles to strut: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  });
}
