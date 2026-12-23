import { AppSaysNo, asWhole, Grant, PublicKey, Refusal, Revoked, SecretKey, Signer, Token, Trust, Verifier } from "@stakwork/baklava";
import type { App, Json, Terms } from "@stakwork/baklava";

import type { DelegationLayer } from "@/lib/strut/client";
import { STRUT_DELEGATION_AGENT } from "./constants";

/**
 * The Strut delegation as a Baklava token, the format meant to replace
 * macaroon v2 (`MOTHERSHIP_MINT`, docs/mothership-spec.md, "Baklava"), and
 * the gateway's rules for one, after mothership `auth/baklava/app.ts`.
 * Baklava is a draft nobody outside has reviewed: v2 is the default.
 */

const APP = "mothership";
const ALGS = ["ed25519", "secp256k1"] as const;

export interface BaklavaDelegation {
  orgId: string;
  orgPrivkey: Uint8Array;
  actor: string;
  userPubkey: string;
  userPrivkey: Uint8Array;
  /** Above 0: the gateway refuses 0, and none would mean no cap. */
  maxUsdMicros: number;
  /** The org's, then the person's. */
  layers: readonly [DelegationLayer, DelegationLayer];
}

/** Whole seconds, rounded down: Baklava has no smaller unit. */
export const toSeconds = (time: Date | string) => Math.floor(new Date(time).getTime() / 1000);

/**
 * Two layers, as v2's two blocks: the org's to the person (`sign`: the
 * person's key never travels), and the person's to strut (`carry`: a fresh
 * key goes in the token).
 */
export function signBaklava(d: BaklavaDelegation): string {
  const [org, person] = d.layers;
  const strutKey = SecretKey.generate("ed25519");
  const times = (l: DelegationLayer) => ({ nonce: l.nonce, from: toSeconds(l.iat), until: toSeconds(l.exp) });

  const first = Grant.first(d.orgId, APP, {
    ...times(org),
    holder: Signer.single(new PublicKey("ed25519", d.userPubkey)),
    proof: "sign",
    pass: 15,
    terms: { run_id: org.runId, user_id: d.actor, agents: [STRUT_DELEGATION_AGENT] },
  });
  first.add(new SecretKey("secp256k1", d.orgPrivkey).sign(first.message));

  const second = first.passOn({
    ...times(person),
    holder: Signer.single(strutKey.publicKey),
    proof: "carry",
    pass: 14,
    terms: { run_id: person.runId, agent: STRUT_DELEGATION_AGENT, max_usd_micros: d.maxUsdMicros },
  });
  second.add(new SecretKey("ed25519", d.userPrivkey).sign(second.message));
  return Token.make(second, strutKey).toText();
}

// ── the gateway's rules ─────────────────────────────────────────────────

interface LayerTerms {
  run_id: string;
  user_id?: string;
  agent?: string;
  agents?: readonly string[];
}

/** What a run, a person or an agent may be called: printable ASCII, with no space and no `/`. */
export const isLabel = (v: Json): v is string => typeof v === "string" && /^[!-.0-~]{1,256}$/.test(v);
const label = (v: Json) => (isLabel(v) ? v : undefined);
const labels = (v: Json) => (Array.isArray(v) && v.length > 0 && v.every((one) => label(one)) ? (v as string[]) : undefined);
const above0 = (v: Json) => asWhole(v) || undefined;
const isObject = (v: Json): v is { readonly [key: string]: Json } => typeof v === "object" && !Array.isArray(v);
const realms = (v: Json) =>
  isObject(v) &&
  Object.keys(v).length > 0 &&
  Object.values(v).every((cap) => isObject(cap) && Object.entries(cap).every(([term, n]) => term === "max_usd_micros" && above0(n)))
    ? v
    : undefined;

const gateway: App<LayerTerms, null> = {
  rules: { name: APP, algs: ALGS, types: {}, listBytes: 0 },
  terms(t: Terms) {
    const run_id = t.take("run_id", label);
    const rest = { user_id: t.take("user_id", label), agent: t.take("agent", label), agents: t.take("agents", labels) };
    t.take("max_usd_micros", above0);
    t.take("max_steps", above0);
    t.take("realms", realms);
    if (run_id === undefined) throw new Refusal("malformed", "a layer has a run_id");
    return { run_id, ...rest };
  },
  ask() {
    throw new AppSaysNo("this app takes no actions");
  },
  judge: () => true,
};

/** Throws, with the gateway's code first, where the gateway would answer 401 to a token of this org's. */
export function checkBaklava(token: string, org: { orgId: string; pubkey: string }, now: Date): void {
  try {
    const signer = Signer.single(new PublicKey("secp256k1", org.pubkey));
    const verifier = new Verifier(gateway, Trust.first(org.orgId, signer, signer), [APP]);
    const { layers } = verifier.token(token, null, toSeconds(now), new Revoked(org.orgId)).stack;
    layers.forEach(({ terms }, i) => {
      if ((i === 0) !== (terms.user_id !== undefined)) throw new Refusal("malformed", "the first layer has a user_id, and no other");
      if (i === 0 && terms.run_id.includes(":")) throw new Error("macaroon_malformed: the first run_id has a colon");
      const allowed = layers[i - 1]?.terms.agents;
      if (allowed && !allowed.includes(terms.agent ?? "")) throw new Error(`agent_not_permitted: layer ${i + 1}`);
    });
  } catch (err) {
    throw err instanceof Refusal ? new Error(`baklava_${err.code}: ${err.message}`) : err;
  }
}
