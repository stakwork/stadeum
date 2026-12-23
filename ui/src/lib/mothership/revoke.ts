import { db } from "@/lib/db";
import { governanceClient, pluginClient } from "./admin-credentials";
import { withLock } from "./lock";
import { dropVirtualKeysOf } from "./virtual-key";

/**
 * End a removed person's model access at the gateway, which checks a
 * delegation by itself, without asking stadeum or strut. It gets a cutoff
 * for their actor, which refuses every delegation issued to it so far,
 * whatever the token's format, and their virtual keys are deleted, grants'
 * among them.
 *
 * What is owed is a `Revocation` row, written in the transaction that
 * removes the person (lib/members.ts) and deleted once the gateway has done
 * both, so a gateway that is down only delays it: upkeep tries again each
 * minute (instrumentation-node.ts).
 *
 * Someone invited again is a new person here with a new actor
 * (lib/access.ts), so no cutoff made for the old one touches them.
 */
export function endModelAccess(person: { id: string; actor: string }): Promise<void> {
  // The delegation's own lock: a renewal under way when they were removed
  // finishes first, so the cutoff is later than anything it minted.
  return withLock(`delegation:${person.id}`, async () => {
    // Each on its own, so one that fails doesn't hold up the other.
    const done = await Promise.allSettled([
      (async () => pluginClient().revokeUser(person.actor, nextSecond(new Date())))(),
      (async () => dropVirtualKeysOf(await governanceClient(), person.actor))(),
    ]);
    for (const r of done) if (r.status === "rejected") throw r.reason;
    await db.revocation.deleteMany({ where: { userId: person.id } });
  });
}

/** The gateway keeps a cutoff in whole seconds and refuses what is strictly older: the next one covers this whole second. */
export const nextSecond = (now: Date) => new Date((Math.floor(now.getTime() / 1000) + 1) * 1000);

/** Every removal the gateway still owes, tried again. Throws the last failure, once each has had its try. */
export async function settleRevocations(): Promise<void> {
  let failed: unknown;
  for (const { userId, actor } of await db.revocation.findMany({ orderBy: { createdAt: "asc" } })) {
    await endModelAccess({ id: userId, actor }).catch((err) => (failed = err));
  }
  if (failed) throw failed;
}
