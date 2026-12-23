import { isName } from "@stakwork/baklava";
import { z } from "zod";

import { db } from "@/lib/db";
import { env } from "@/lib/env";
import {
  delegationFormats,
  DelegationsUnsupportedError,
  listDelegations,
  putDelegation,
  StrutHttpError,
  StrutUnreachableError,
  type DelegationLayer,
  type DelegationSummary,
} from "@/lib/strut/client";
import { MothershipConfigError, pluginClient } from "./admin-credentials";
import { isLabel, toSeconds } from "./baklava";
import { STRUT_DELEGATION_TTL_SECONDS } from "./constants";
import { ensureOrgKeys, ensureUserKeys } from "./keys";
import { withLock } from "./lock";
import { mintDelegation, type DelegationFormat, type MintInput } from "./mint";
import { ensureOrgTrust } from "./trust";
import { ensureVirtualKey } from "./virtual-key";

/**
 * Make sure Strut holds a live delegation for this person. Ported from
 * Hive `strut-delegation.ts:301-505` (pushStrutDelegation,
 * ensureStrutDelegation, isPastHalfLife), with the workspace and rollout
 * gates removed: stadeum has one org and one Strut.
 */

export type DelegationStatus =
  /** Strut already holds one with more than half its life left. */
  | "fresh"
  /** Minted and pushed (first time or renewal). */
  | "pushed"
  /** Strut has no `/llm/delegations` route. */
  | "unsupported"
  /** STRUT_API_KEY or BIFROST_PROVISIONING_TOKEN missing: nothing to talk to. */
  | "not-configured"
  /** Attempted and failed; the error is recorded. */
  | "failed"
  /**
   * Strut didn't answer (refused, timed out, or a 5xx): that says nothing
   * about this person's delegation, so nothing is recorded and the last
   * result stands. Never stored.
   */
  | "unreachable";

export interface DelegationResult {
  status: DelegationStatus;
  actor: string;
  exp?: string;
  delegationId?: string;
  error?: string;
}

export interface DelegationUser {
  id: string;
  actor: string;
}

/** Mint and push unconditionally: a new one as v2, unless `as` says otherwise. Throws on failure. */
export async function pushDelegation(user: DelegationUser, as: Pick<MintInput, "format" | "layers"> = {}): Promise<DelegationSummary> {
  try {
    await ensureOrgTrust();
  } catch (err) {
    // As in Hive: the gateway may still accept the macaroon (shadow mode), so carry on.
    console.warn(`[mothership] trust reconcile failed before push: ${err instanceof Error ? err.message : String(err)}`);
  }
  const vk = await ensureVirtualKey(user);
  const [org, keys] = await Promise.all([ensureOrgKeys(), ensureUserKeys(user.id)]);
  const minted = mintDelegation({
    ...as,
    orgId: org.orgId,
    orgPrivkey: org.privkey,
    orgPubkey: org.pubkey,
    actor: user.actor,
    userPubkey: keys.pubkey,
    userPrivkey: keys.privkey,
  });
  // The gateway ROOT: Strut hands it to aieo, which appends each provider's path.
  return putDelegation(user.actor, { macaroon: minted.token, apiKey: vk.vkValue, baseUrl: env.bifrostUrl() });
}

/**
 * One `GET /llm/delegations`; mint + push only when missing, past half
 * its life, or not in the format wanted (`MOTHERSHIP_MINT`). Never throws.
 * The outcome is recorded on the person's MothershipUser row for their page,
 * except when Strut didn't answer (`unreachable`): a box's update starts
 * this UI before Strut is up, and a Strut that is restarting says nothing
 * about anyone's delegation.
 *
 * Only the format changes of a live v2 or Baklava one: it stays the same
 * delegation (`sameLayers`). Everything else is a new delegation with new
 * ids, a macaroon v1 (which the mothership gateway refuses) among them. It
 * is minted in the format wanted, or as v2 where that is Baklava and can't
 * be used, or not at all (`chooseFormat`).
 */
export function ensureDelegation(user: DelegationUser, opts: { now?: Date; force?: boolean } = {}): Promise<DelegationResult> {
  return withLock(`delegation:${user.id}`, async () => {
    const now = opts.now ?? new Date();
    let result: DelegationResult;
    try {
      const current = (await listDelegations()).find((d) => d.actor === user.actor);
      const live = !opts.force && current && !isPastHalfLife(current.exp, now) ? current : undefined;
      const held = live && FORMATS[live.v ?? 1];
      const wanted = wantedFormat();
      const { format, why } = await chooseFormat(user.actor, wanted, held, current?.v);
      if (live && held === format) {
        if (why) warnOnce(`delegations stay ${held}, not ${wanted}: ${why}`);
        result = { status: "fresh", actor: user.actor, exp: live.exp, delegationId: live.delegationId };
      } else {
        if (why) console.warn(`[mothership] delegation for ${user.actor} minted as ${format}, not ${wanted}: ${why}`);
        const pushed = await pushDelegation(user, { format, layers: live && held ? sameLayers(live, now) : undefined });
        result = { status: "pushed", actor: user.actor, exp: pushed.exp, delegationId: pushed.delegationId };
      }
    } catch (err) {
      if (err instanceof DelegationsUnsupportedError) {
        result = { status: "unsupported", actor: user.actor, error: err.message };
      } else if (err instanceof MothershipConfigError) {
        result = { status: "not-configured", actor: user.actor, error: err.message };
      } else if (didNotAnswer(err)) {
        console.warn(`[mothership] delegation for ${user.actor} not checked: ${err.message}`);
        return { status: "unreachable", actor: user.actor, error: err.message };
      } else {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[mothership] delegation for ${user.actor} failed: ${message}`);
        result = { status: "failed", actor: user.actor, error: message };
      }
    }
    await record(user.id, result, now).catch((err) =>
      console.warn(`[mothership] could not record delegation state: ${err instanceof Error ? err.message : String(err)}`),
    );
    return result;
  });
}

/** Strut never answered, or failed on its own side (5xx): it is restarting or slow. */
function didNotAnswer(err: unknown): err is Error {
  return err instanceof StrutUnreachableError || (err instanceof StrutHttpError && err.status >= 500);
}

async function record(userId: string, r: DelegationResult, now: Date) {
  const data = {
    delegationStatus: r.status,
    delegationError: r.error?.slice(0, 500) ?? null,
    checkedAt: now,
    ...(r.exp ? { delegationExp: new Date(r.exp), delegationId: r.delegationId ?? null } : {}),
  };
  await db.mothershipUser.upsert({ where: { userId }, create: { userId, ...data }, update: data });
}

/** The formats stadeum mints, by the `v` strut reports. No `v` is 1, a macaroon v1. */
const FORMATS: Partial<Record<number, DelegationFormat>> = { 2: "v2", 3: "baklava" };

/** `MOTHERSHIP_MINT`, read as the gateway reads its own setting: v2 unless it says otherwise. */
function wantedFormat(): DelegationFormat {
  const set = env.mothershipMint()?.toLowerCase() ?? "v2";
  if (set === "v2" || set === "baklava") return set;
  warnOnce(`MOTHERSHIP_MINT is "${set}": want v2 or baklava. Minting v2`);
  return "v2";
}

/**
 * The format to mint, or the live one's (`held`) to leave it as it is, and
 * why it is not the one wanted. Throws where nothing may be minted: a token
 * the gateway or strut refuses would replace one that may still work, and
 * look fresh after. `holds` is the `v` of what strut has, live or not.
 */
async function chooseFormat(actor: string, wanted: DelegationFormat, held?: DelegationFormat, holds?: number): Promise<{ format: DelegationFormat; why?: string }> {
  // A box on v2 asks only when it is about to mint.
  if (held === "v2" && wanted === "v2") return { format: "v2" };
  const [gateway, strut] = await Promise.allSettled([gatewayFormats(), delegationFormats()]);

  /** Why a delegation can't be minted in `format`, or nothing. Throws when that isn't known. */
  async function whyNot(format: DelegationFormat): Promise<string | undefined> {
    if (format === "baklava") {
      const { orgId } = await ensureOrgKeys();
      if (!isName(orgId)) return `Baklava does not take the org's name, ${orgId}`;
      if (!isLabel(actor)) return `the gateway takes no Baklava token for the actor ${JSON.stringify(actor)}`;
    }
    // One's no is enough, whether or not the other answers.
    if (gateway.status === "fulfilled" && !gateway.value.includes(format)) return `the gateway takes only ${gateway.value.join(" and ")}`;
    if (strut.status === "fulfilled" && !strut.value.includes(format)) return `strut takes only ${strut.value.join(" and ")}`;
    // A box that never had Baklava must not fail for a question nobody answered.
    if (format === "v2" && holds !== 3) return undefined;
    if (gateway.status === "rejected") throw gateway.reason;
    if (strut.status === "rejected") throw strut.reason;
  }

  let why: string | undefined;
  try {
    why = await whyNot(wanted);
  } catch (err) {
    if (!held) throw err;
    return { format: held, why: held === wanted ? undefined : err instanceof Error ? err.message : String(err) };
  }
  if (!why) return { format: wanted };
  if (wanted === "v2") {
    // Baklava is never minted unasked, but a live one still works.
    if (held) return { format: held, why };
    throw new Error(`not minted as v2: ${why}`);
  }
  const norV2 = await whyNot("v2");
  if (norV2) throw new Error(`not minted: ${why}, and ${norV2}`);
  return { format: "v2", why };
}

/** The formats the gateway takes. One from before Baklava names none, and takes v2. */
async function gatewayFormats(): Promise<string[]> {
  const { tokens } = await pluginClient().getTrustStatus();
  return Array.isArray(tokens) ? tokens : ["v2"];
}

const said = new Set<string>();

/** For what every visit and every upkeep pass would say again. */
function warnOnce(line: string) {
  if (said.has(line)) return;
  said.add(line);
  console.warn(`[mothership] ${line}`);
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** v2 has milliseconds and Baklava whole seconds: rounded down in both, so the way there and back adds nothing. */
const wholeSecond = z.string().datetime().transform((t) => new Date(toSeconds(t) * 1000).toISOString());
const layer = (runId: string) =>
  z.object({ runId: z.string().regex(new RegExp(`^${runId}$`)), nonce: z.string().regex(/^[0-9a-f]{32}$/), iat: wholeSecond, exp: wholeSecond });
const layers = z.tuple([layer(`ua_${UUID}`), layer(UUID)]);

/**
 * The layers of a delegation strut holds, to mint that same one in the other
 * format: with the same run ids, nonces and times, what was spent on it stays
 * spent, and a revoked nonce, a cutoff and a kill still hold. Its ceiling is
 * stadeum's own setting, never strut's word.
 *
 * Stadeum signs these, so nothing is taken that it could not have minted
 * itself. Undefined, for a new delegation with new ids, when strut reports
 * none or anything else: a strut that lies gains no more than one that says
 * it holds no delegation.
 */
export function sameLayers(d: DelegationSummary, now: Date): [DelegationLayer, DelegationLayer] | undefined {
  const read = layers.safeParse(d.layers);
  if (!read.success || read.data[1].runId !== d.delegationId) return undefined;
  const ends = now.getTime() + STRUT_DELEGATION_TTL_SECONDS * 1000;
  const good = read.data.every(({ iat, exp }) => Date.parse(iat) <= now.getTime() && Date.parse(exp) > now.getTime() && Date.parse(exp) <= ends);
  const [org, person] = read.data;
  const within = person.iat >= org.iat && person.exp <= org.exp && person.nonce !== org.nonce;
  return good && within ? read.data : undefined;
}

/** Renew on a visit once past half the 60-day life. Unparseable = expired. */
export function isPastHalfLife(exp: string, now: Date = new Date()): boolean {
  const expMs = Date.parse(exp);
  if (!Number.isFinite(expMs)) return true;
  return expMs - now.getTime() <= (STRUT_DELEGATION_TTL_SECONDS * 1000) / 2;
}

/** Renewal-job rule: renew when within `withinMs` of exp. */
export function isWithinRenewWindow(exp: string | Date, withinMs: number, now: Date = new Date()): boolean {
  const expMs = exp instanceof Date ? exp.getTime() : Date.parse(exp);
  if (!Number.isFinite(expMs)) return true;
  return expMs - now.getTime() <= withinMs;
}
