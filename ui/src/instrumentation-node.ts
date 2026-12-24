import { bootstrapAdminPeel } from "@/lib/access";
import { allowProviderModels, applyModels } from "@/lib/models/apply";
import { applyGivenProviders, recheckGivenFederation } from "@/lib/models/providers";
import { ensureGatewayLogRetention } from "@/lib/mothership/gateway-settings";
import { sweepGrantKeys } from "@/lib/mothership/grant-key";
import { renewAllDelegations } from "@/lib/mothership/renew";
import { settleRevocations } from "@/lib/mothership/revoke";
import { applyGivenBackup } from "@/lib/ops/store";
import { namePublisher } from "@/lib/publisher-name";
import { applyLimits } from "@/lib/spend/limits";
import { renewLinks } from "@/lib/stadeums";
import { payForStrutSchedules } from "@/lib/strut-schedules";

/**
 * Background upkeep, a minute after start and every six hours:
 * - every person's delegation, kept alive even when they don't visit
 *   (Hive's `strut-delegations` cron);
 * - the gateway's log retention;
 * - the providers the box's host gives (STADEUM_MODEL_PROVIDERS), so a
 *   gateway that lost them gets them back before the models are applied;
 *   one given its first key has its models allowed, as a pasted key's are.
 *   A given federation Anthropic refuses at the first of these is checked
 *   again each minute, for a quarter of an hour: a new box's first check
 *   comes before Anthropic has read its gateway's key set;
 * - the org's models: each virtual key and strut's list and default
 *   (a wiped strut or a new person's key is put right here);
 * - spending limits: every person's budget, so a limit the gateway missed
 *   on a save is put right;
 * - the backup destination the box's host gives (STADEUM_BACKUP_DESTINATION),
 *   so an edit to it is put right;
 * - grants' model keys past their expiry, which the gateway already
 *   refuses, deleted in case strut never released them;
 * - the box's publisher name, its own name (`peel` for peel.stadeum.ai),
 *   while strut has none (lib/publisher-name.ts): a new box is named in its
 *   first minutes, one set up before once. Checked again each minute, for a
 *   quarter of an hour, while strut doesn't answer: a new box's strut may
 *   still be starting.
 * And every hour, the tokens this box holds on other Stadeums, which last
 * a day, renewed with half their life left (lib/stadeums.ts), and what
 * strut runs on its own schedule put on the box's owner's budget, when it
 * has nobody to pay for it (lib/strut-schedules.ts): hourly, as an update
 * of strut can bring one at any time and a new box has no admin yet.
 * And every minute, each removed person's model access the gateway has yet
 * to end, because it was down then (lib/mothership/revoke.ts).
 * `STADEUM_RENEWAL=0` turns it off.
 */
const EVERY_MS = 6 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const RECHECK_MS = 60_000;
const RECHECKS = 15;

const warn = (what: string) => (err: unknown) =>
  console.warn(`[upkeep] ${what} failed: ${err instanceof Error ? err.message : String(err)}`);

if (process.env.STADEUM_RENEWAL !== "0") {
  const tick = async () => {
    await renewAllDelegations().catch(warn("delegation renewal"));
    await ensureGatewayLogRetention().catch(warn("gateway log retention"));
    await applyGivenProviders(allowProviderModels).catch(warn("given providers"));
    await applyModels().catch(warn("models"));
    await applyLimits().catch(warn("spending limits"));
    await applyGivenBackup().catch(warn("given backup destination"));
    await sweepGrantKeys().catch(warn("expired grant keys"));
    await namePublisher().catch(warn("publisher name"));
    await bootstrapAdminPeel().catch(warn("initial Peel admin"));
  };
  /** Each minute until `check` says it is settled, at most `left` times. */
  const recheck = (what: string, check: () => Promise<boolean>, left = RECHECKS) => {
    setTimeout(async () => {
      const settled = await check().catch((err) => (warn(what)(err), false));
      if (!settled && left > 1) recheck(what, check, left - 1);
    }, RECHECK_MS).unref?.();
  };
  const revocations = () => {
    setTimeout(() => void settleRevocations().catch(warn("ending removed people's model access")).then(revocations), RECHECK_MS).unref?.();
  };
  const links = () => renewLinks().catch(warn("links to other Stadeums"));
  const schedules = () => payForStrutSchedules().catch(warn("who pays for strut's schedules"));
  const first = () => {
    recheck("given federation", recheckGivenFederation);
    recheck("publisher name", namePublisher);
    recheck("initial Peel admin", bootstrapAdminPeel);
  };
  void bootstrapAdminPeel().catch(warn("initial Peel admin"));
  revocations();
  setTimeout(() => tick().then(links).then(schedules).then(first), 60_000).unref?.();
  setInterval(tick, EVERY_MS).unref?.();
  setInterval(links, HOUR_MS).unref?.();
  setInterval(schedules, HOUR_MS).unref?.();
}
