import { randomBytes, randomUUID } from "node:crypto";
import { attenuate, bytesToHex, encodeToken, signRoot, verify } from "gatekey";

import type { DelegationLayer } from "@/lib/strut/client";
import { checkBaklava, signBaklava } from "./baklava";
import { STRUT_DELEGATION_AGENT, STRUT_DELEGATION_DEFAULT_MAX_COST_USD, STRUT_DELEGATION_TTL_SECONDS } from "./constants";

/**
 * Mint the standing Strut delegation: a macaroon v2 (gatekey 1.x, a signed
 * block chain with a proof key) of two blocks, or the same said as a
 * Baklava token of two layers (./baklava.ts).
 *
 * - Block 0, signed by the org, grants the person: `user_id` = the actor,
 *   `agents: ["strut-agent"]`, run id `ua_<uuid>`, no cap of its own. It
 *   names the person's key as the next key.
 * - Block 1, signed by the person's key, hands strut one run: `agent:
 *   "strut-agent"`, the USD ceiling, run id = the delegation id. It names
 *   a fresh key, and the token's `proof` is that key.
 *
 * So the person's key never leaves stadeum, and strut can only append
 * blocks under its own: it cannot get block 0's grant back. No
 * `max_steps`: in v2 a present cap must be non-zero, and absent means no
 * cap. 60-day life. Pure: keys in, token out.
 *
 * Every token is verified against the org pubkey before it is returned,
 * so a key mix-up fails here rather than at the gateway.
 */

/** Named as the gateway and strut name what they take. */
export type DelegationFormat = "v2" | "baklava";

export interface MintInput {
  /** Default `v2`. */
  format?: DelegationFormat;
  /** To mint a delegation strut holds again, in the other format: its layers, the org's first. Default: a new one's. */
  layers?: readonly [DelegationLayer, DelegationLayer];
  orgId: string;
  orgPrivkey: Uint8Array;
  orgPubkey: string;
  /** Block 0's `user_id` = Strut actor = Bifrost customer name. */
  actor: string;
  userPubkey: string;
  userPrivkey: Uint8Array;
  maxCostUsd?: number;
  ttlSeconds?: number;
  now?: Date;
}

export interface MintedDelegation {
  token: string;
  delegationId: string;
  exp: string;
}

export class MintError extends Error {}

export function mintDelegation(input: MintInput): MintedDelegation {
  const now = input.now ?? new Date();
  const layers = input.layers ?? newLayers(now, input.ttlSeconds ?? STRUT_DELEGATION_TTL_SECONDS);
  const maxCostUsd = input.maxCostUsd ?? delegationMaxCostUsd();
  const baklava = input.format === "baklava";
  const token = baklava ? signBaklava({ ...input, layers, maxUsdMicros: toMicros(maxCostUsd) }) : signMacaroon(input, layers, maxCostUsd);

  try {
    if (baklava) checkBaklava(token, { orgId: input.orgId, pubkey: input.orgPubkey }, now);
    else verify(token, { type: "single", key: { alg: "ecdsa-secp256k1-sha256", key: input.orgPubkey } }, now);
  } catch (err) {
    throw new MintError(`minted ${baklava ? "token" : "macaroon"} failed self-verification: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { token, delegationId: layers[1].runId, exp: layers[1].exp };
}

function newLayers(now: Date, ttlSeconds: number): [DelegationLayer, DelegationLayer] {
  const times = { iat: now.toISOString(), exp: new Date(now.getTime() + ttlSeconds * 1000).toISOString() };
  return [
    { runId: `ua_${randomUUID()}`, nonce: nonce(), ...times },
    { runId: randomUUID(), nonce: nonce(), ...times },
  ];
}

function signMacaroon(input: MintInput, [org, person]: readonly [DelegationLayer, DelegationLayer], maxCostUsd: number): string {
  const said = (l: DelegationLayer) => ({ run_id: l.runId, iat: l.iat, exp: l.exp, nonce: l.nonce });
  const grant = signRoot(
    input.orgId,
    { ...said(org), user_id: input.actor, agents: [STRUT_DELEGATION_AGENT] },
    { alg: "ed25519", key: input.userPubkey },
    { alg: "ecdsa-secp256k1-sha256", priv: input.orgPrivkey },
  );
  return encodeToken(
    attenuate(
      { v: 2, org_id: input.orgId, blocks: [grant], proof: bytesToHex(input.userPrivkey) },
      { ...said(person), agent: STRUT_DELEGATION_AGENT, max_cost_usd: maxCostUsd },
    ),
  );
}

/** Baklava's unit, millionths of a dollar, rounded down, and at most what a layer can say. 0 is an error: it must not turn into "no cap". */
function toMicros(usd: number): number {
  const micros = Math.min(Math.floor(usd * 1e6), Number.MAX_SAFE_INTEGER);
  if (!Number.isFinite(usd) || micros < 1) throw new MintError(`a delegation ceiling of $${usd} is no amount of a millionth of a dollar or more`);
  return micros;
}

/** `STRUT_DELEGATION_MAX_COST_USD` when it is a positive number, else the default. */
export function delegationMaxCostUsd(): number {
  const raw = process.env.STRUT_DELEGATION_MAX_COST_USD?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : STRUT_DELEGATION_DEFAULT_MAX_COST_USD;
}

/** 16 random bytes, hex — the nonce shape the gateway expects. */
const nonce = () => bytesToHex(new Uint8Array(randomBytes(16)));
