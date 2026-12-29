import { db } from "@/lib/db";
import { deleteActorSecret, deleteDelegation, listAccounts, listActorSecrets, unlinkAccount } from "@/lib/strut/client";
import { governanceClient, pluginClient } from "./admin-credentials";
import { withLock } from "./lock";
import { dropVirtualKeysOf } from "./virtual-key";

/**
 * End what a removed person still has outside stadeum.
 *
 * At the gateway, which checks a delegation by itself, without asking
 * stadeum or strut: a cutoff for their actor, which refuses every
 * delegation issued to it so far, whatever the token's format, and their
 * virtual keys deleted, grants' among them.
 *
 * In strut: their delegation; the accounts linked to them (their Peel, which
 * would go on renewing its token); and every secret it keeps for them, the
 * tokens they connected (GitHub's, Google's) among them, which a run could
 * go on using.
 *
 * What is owed is a `Revocation` row, written in the transaction that
 * removes the person (lib/members.ts) and deleted once all of it is done, so
 * a gateway or a strut that is down only delays it: upkeep tries again each
 * minute (instrumentation-node.ts).
 *
 * Someone invited again is a new person here with a new actor
 * (lib/access.ts), so nothing ended for the old one touches them.
 */
export function endAccess(person: { id: string; actor: string }): Promise<void> {
  const { id, actor } = person;
  // The delegation's own lock: a renewal under way when they were removed
  // finishes first, so the cutoff is later than anything it minted, and
  // strut's copy is deleted after it was pushed.
  return withLock(`delegation:${id}`, async () => {
    await tryAll([
      () => pluginClient().revokeUser(actor, nextSecond(new Date())),
      async () => dropVirtualKeysOf(await governanceClient(), actor),
      () => deleteDelegation(actor),
      async () => {
        const links = await listAccounts(actor);
        if (links !== "unsupported") await tryAll(links.map(({ account }) => () => unlinkAccount(actor, account)));
      },
      async () => tryAll((await listActorSecrets(actor)).map((name) => () => deleteActorSecret(actor, name))),
    ]);
    await db.revocation.deleteMany({ where: { userId: id } });
  });
}

/** Each on its own, so one that fails doesn't hold up the others; then the first failure is thrown. */
async function tryAll(steps: Array<() => Promise<unknown>>): Promise<void> {
  const done = await Promise.allSettled(steps.map(async (step) => step()));
  for (const r of done) if (r.status === "rejected") throw r.reason;
}

/** The gateway keeps a cutoff in whole seconds and refuses what is strictly older: the next one covers this whole second. */
export const nextSecond = (now: Date) => new Date((Math.floor(now.getTime() / 1000) + 1) * 1000);

/** Every removal still owed, tried again. Throws the last failure, once each has had its try. */
export async function settleRevocations(): Promise<void> {
  let failed: unknown;
  for (const { userId, actor } of await db.revocation.findMany({ orderBy: { createdAt: "asc" } })) {
    await endAccess({ id: userId, actor }).catch((err) => (failed = err));
  }
  if (failed) throw failed;
}
