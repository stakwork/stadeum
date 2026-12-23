/**
 * Strut's delegation shape check for a macaroon v2 or a Baklava token, after
 * strut `src/mothership.ts`, so tests and the fake strut apply the rules the
 * real `PUT /llm/delegations` does: the org's grant (block 0, layer 1) and
 * strut's own (block 1, layer 2), nothing appended yet.
 */
import { PREFIX, Token as BaklavaToken } from "@stakwork/baklava";
import { decodeToken, type Token } from "gatekey";

import type { DelegationLayer } from "@/lib/strut/client";

const STRUT_AGENT = "strut-agent";

export interface DelegationShape {
  v: 2 | 3;
  orgId: string;
  userId: string;
  delegationId: string;
  exp: string;
  ceilingUsd: number;
  layers: DelegationLayer[];
}

export function checkDelegationShape(encoded: string): DelegationShape {
  if (encoded.startsWith(PREFIX)) return checkBaklavaShape(encoded);
  let m: Token;
  try {
    m = decodeToken(encoded);
  } catch (err) {
    throw new Error(`macaroon does not decode: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (m.v !== 2) throw new Error(`macaroon v=${String(m.v)}; expected 2`);
  if (!Array.isArray(m.blocks) || m.blocks.length !== 2) {
    throw new Error("a delegation must be two blocks, the org's grant and strut's — strut appends its own");
  }
  if (typeof m.proof !== "string" || !m.proof) throw new Error("a delegation must carry its proof key");
  const grant = m.blocks[0]!.caveats;
  const own = m.blocks[1]!.caveats;
  if (!grant.user_id) throw new Error("block 0 must name the person (user_id)");
  if (own.agent !== STRUT_AGENT) throw new Error(`block 1 must hand the run to agent "${STRUT_AGENT}"`);
  if (typeof own.max_cost_usd !== "number" || !(own.max_cost_usd > 0)) {
    throw new Error("block 1's max_cost_usd (the delegation ceiling) must be a positive number");
  }
  if (typeof own.run_id !== "string" || !own.run_id) throw new Error("block 1 must carry a run_id (the delegation id)");
  for (const [i, c] of [grant, own].entries()) {
    if (typeof c.exp !== "string" || !Number.isFinite(Date.parse(c.exp))) throw new Error(`block ${i}'s exp is not a timestamp`);
  }
  const exp = Date.parse(grant.exp) <= Date.parse(own.exp) ? grant.exp : own.exp;
  const layers = [grant, own].map((c) => ({ runId: c.run_id, nonce: c.nonce, iat: c.iat, exp: c.exp }));
  return { v: 2, orgId: m.org_id, userId: grant.user_id, delegationId: own.run_id, exp, ceilingUsd: own.max_cost_usd, layers };
}

function checkBaklavaShape(encoded: string): DelegationShape {
  const { grant } = BaklavaToken.parse(encoded, ["ed25519", "secp256k1"]);
  if (grant.app !== "mothership") throw new Error(`the token is for the app "${grant.app}", not "mothership"`);
  const [first, own] = grant.layers;
  if (!first || !own || grant.layers.length !== 2) {
    throw new Error("a delegation must be two layers, the org's and the person's to strut — strut appends its own");
  }
  const { user_id: userId, run_id: grantRun } = first.terms;
  const { agent, max_usd_micros: ceiling, run_id: delegationId } = own.terms;
  if (typeof userId !== "string" || !userId) throw new Error("layer 1 must name the person (user_id)");
  if (typeof grantRun !== "string" || !grantRun) throw new Error("layer 1 must carry a run_id");
  if (agent !== STRUT_AGENT) throw new Error(`layer 2 must hand the run to agent "${STRUT_AGENT}"`);
  if (typeof ceiling !== "number" || !(ceiling > 0)) {
    throw new Error("layer 2's max_usd_micros (the delegation ceiling) must be a whole number above 0");
  }
  if (typeof delegationId !== "string" || !delegationId) throw new Error("layer 2 must carry a run_id (the delegation id)");
  if (own.pass < 3) throw new Error("layer 2 must let three more follow (pass): a job's, a run's and a step's");
  const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
  return {
    v: 3,
    orgId: grant.org,
    userId,
    delegationId,
    exp: iso(Math.min(first.until, own.until)),
    ceilingUsd: ceiling / 1e6,
    layers: [first, own].map((l, i) => ({ runId: i ? delegationId : grantRun, nonce: l.nonce, iat: iso(l.from), exp: iso(l.until) })),
  };
}
