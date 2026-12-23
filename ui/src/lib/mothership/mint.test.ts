import { Grant, newNonce, PREFIX, SecretKey, Signer, Token, type JsonObject } from "@stakwork/baklava";
import { bytesToHex, decodeToken, encodeToken, verify } from "gatekey";
import { describe, expect, it } from "vitest";

import { checkDelegationShape } from "@/test/strut-shape";
import { STRUT_DELEGATION_TTL_SECONDS } from "./constants";
import { buildActor } from "./actor";
import { checkBaklava } from "./baklava";
import { generateOrgKeypair, generateUserKeypair } from "./keys";
import { mintDelegation, MintError } from "./mint";

function mint(overrides: Partial<Parameters<typeof mintDelegation>[0]> = {}) {
  const org = generateOrgKeypair();
  const user = generateUserKeypair();
  const input = {
    orgId: "stadeum_acme",
    orgPrivkey: org.privkey,
    orgPubkey: org.pubkey,
    actor: "ada-0f3c",
    userPubkey: user.pubkey,
    userPrivkey: user.privkey,
    ...overrides,
  };
  return { minted: mintDelegation(input), org, user, input };
}

describe("key generation", () => {
  it("makes a 33-byte compressed secp256k1 org key and a 32-byte ed25519 user key", () => {
    expect(generateOrgKeypair().pubkey).toMatch(/^0[23][0-9a-f]{64}$/);
    expect(generateUserKeypair().pubkey).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("mintDelegation", () => {
  it("decodes to the documented shape: the org's grant, then strut's block", () => {
    const now = new Date("2026-11-04T12:00:00Z");
    const { minted, user } = mint({ now });
    const t = decodeToken(minted.token);
    expect(t.v).toBe(2);
    expect(t.org_id).toBe("stadeum_acme");
    expect(t.blocks).toHaveLength(2);
    const [grant, own] = t.blocks;
    expect(grant!.caveats).toMatchObject({ user_id: "ada-0f3c", agents: ["strut-agent"] });
    expect(grant!.caveats.run_id).toMatch(/^ua_[0-9a-f-]{36}$/);
    expect(grant!.caveats.max_cost_usd).toBeUndefined();
    expect(grant!.next_key).toEqual({ alg: "ed25519", key: user.pubkey });
    expect(grant!.sig.alg).toBe("ecdsa-secp256k1-sha256");
    expect(own!.caveats).toMatchObject({ agent: "strut-agent", max_cost_usd: 10_000, run_id: minted.delegationId });
    expect(own!.caveats.user_id).toBeUndefined();
    // v2: a present cap must be non-zero; absent is no call-count cap.
    expect("max_steps" in own!.caveats).toBe(false);
    expect(own!.sig.alg).toBe("ed25519");
    expect(own!.caveats.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(grant!.caveats.nonce).not.toBe(own!.caveats.nonce);
    expect(Date.parse(minted.exp) - now.getTime()).toBe(STRUT_DELEGATION_TTL_SECONDS * 1000);
  });

  it("hands strut a key of its own: the person's key is not in the token", () => {
    const { minted, user } = mint();
    const t = decodeToken(minted.token);
    expect(t.proof).toMatch(/^[0-9a-f]{64}$/);
    expect(t.proof).not.toBe(bytesToHex(user.privkey));
    expect(minted.token).not.toContain(bytesToHex(user.privkey));
  });

  it("verifies against the org public key", () => {
    const { minted, org } = mint();
    const claims = verify(minted.token, { type: "single", key: { alg: "ecdsa-secp256k1-sha256", key: org.pubkey } }, new Date());
    expect(claims.user_id).toBe("ada-0f3c");
    expect(claims.agent_name).toBe("strut-agent");
    expect(claims.run_id).toBe(minted.delegationId);
    expect(claims.chain.map((c) => c.max_cost_usd)).toEqual([0, 10_000]);
  });

  it("cannot be shortened to the person's grant", () => {
    const { minted, org } = mint();
    const t = decodeToken(minted.token);
    const grantOnly = encodeToken({ ...t, blocks: t.blocks.slice(0, 1) });
    expect(() => verify(grantOnly, { type: "single", key: { alg: "ecdsa-secp256k1-sha256", key: org.pubkey } }, new Date())).toThrow(
      /proof/,
    );
  });

  it("does not verify against another org's key", () => {
    const { minted } = mint();
    const other = generateOrgKeypair();
    expect(() =>
      verify(minted.token, { type: "single", key: { alg: "ecdsa-secp256k1-sha256", key: other.pubkey } }, new Date()),
    ).toThrow();
  });

  it("passes Strut's PUT /llm/delegations shape rules", () => {
    const { minted } = mint();
    const shape = checkDelegationShape(minted.token);
    expect(shape.delegationId).toBe(minted.delegationId);
    expect(shape.exp).toBe(minted.exp);
    expect(shape.ceilingUsd).toBe(10_000);
  });

  it("honours STRUT_DELEGATION_MAX_COST_USD", () => {
    process.env.STRUT_DELEGATION_MAX_COST_USD = "250";
    try {
      expect(checkDelegationShape(mint().minted.token).ceilingUsd).toBe(250);
    } finally {
      delete process.env.STRUT_DELEGATION_MAX_COST_USD;
    }
  });

  it("refuses to return a token signed with the wrong org key", () => {
    const wrong = generateOrgKeypair();
    expect(() => mint({ orgPubkey: wrong.pubkey })).toThrow(MintError);
  });
});

describe("mintDelegation, as a Baklava token", () => {
  const baklava = (over: Parameters<typeof mint>[0] = {}) => mint({ format: "baklava", ...over });
  const now = new Date("2026-12-22T12:00:00.789Z");
  const from = Date.parse("2026-12-22T12:00:00Z") / 1000;

  it("has exactly the two layers: the org's to the person, the person's to strut", () => {
    const { minted, user } = baklava({ now });
    expect(minted.token).toMatch(/^bklv1_[A-Za-z0-9_-]+$/);
    const { grant } = Token.parse(minted.token);
    expect([grant.org, grant.app]).toEqual(["stadeum_acme", "mothership"]);
    const [org, person] = grant.layers;
    const times = { from, until: from + STRUT_DELEGATION_TTL_SECONDS, nonce: expect.stringMatching(/^[0-9a-f]{32}$/) };
    const said = grant.layers.map(({ holder, terms, ...l }) => ({ ...l, holder: holder.toValue(), terms: { ...terms } }));
    expect(said).toEqual([
      {
        ...times,
        proof: "sign",
        pass: 15,
        holder: { alg: "ed25519", key: user.pubkey },
        terms: { run_id: expect.stringMatching(/^ua_[0-9a-f-]{36}$/), user_id: "ada-0f3c", agents: ["strut-agent"] },
      },
      {
        ...times,
        proof: "carry",
        pass: 14,
        holder: { alg: "ed25519", key: expect.stringMatching(/^[0-9a-f]{64}$/) },
        terms: { run_id: minted.delegationId, agent: "strut-agent", max_usd_micros: 10_000_000_000 },
      },
    ]);
    expect(person!.nonce).not.toBe(org!.nonce);
    expect(person!.holder.key!.hex).not.toBe(user.pubkey);
  });

  it("does not hold the person's key, nor the org's", () => {
    const { minted, org, user } = baklava();
    const said = Buffer.from(minted.token.slice(PREFIX.length), "base64url").toString("utf8");
    expect(said).toContain(minted.delegationId);
    expect(said).not.toContain(bytesToHex(user.privkey));
    expect(said).not.toContain(bytesToHex(org.privkey));
  });

  it("passes the gateway's rules, and Strut's shape rules", () => {
    const { minted, org } = baklava({ now });
    const at = (ms: number) => () => checkBaklava(minted.token, { orgId: "stadeum_acme", pubkey: org.pubkey }, new Date(now.getTime() + ms));
    expect(at(0)).not.toThrow();
    expect(at(STRUT_DELEGATION_TTL_SECONDS * 1000 - 1000)).not.toThrow();
    expect(at(STRUT_DELEGATION_TTL_SECONDS * 1000)).toThrow(/^baklava_expired/);
    expect(checkDelegationShape(minted.token)).toMatchObject({ v: 3, delegationId: minted.delegationId, ceilingUsd: 10_000, userId: "ada-0f3c" });
  });

  it("refuses to return a token signed with the wrong key, the org's or the person's", () => {
    expect(() => baklava({ orgPubkey: generateOrgKeypair().pubkey })).toThrow(MintError);
    expect(() => baklava({ orgPubkey: generateOrgKeypair().pubkey })).toThrow(/baklava_bad_signature/);
    expect(() => baklava({ userPubkey: generateUserKeypair().pubkey })).toThrow(/baklava_bad_signature/);
  });

  it("rounds the ceiling down to millionths of a dollar, and never to none", () => {
    const cap = (usd: number) => Token.parse(baklava({ maxCostUsd: usd }).minted.token).grant.last.terms.max_usd_micros;
    expect(cap(250)).toBe(250_000_000);
    expect(cap(1.0000019)).toBe(1_000_001);
    expect(cap(0.000001)).toBe(1);
    // More than a layer can say is the most it can.
    expect(cap(9_999_999_999)).toBe(Number.MAX_SAFE_INTEGER);
    for (const usd of [0.0000009, 0, -1, NaN, Infinity]) expect(() => cap(usd), String(usd)).toThrow();
    expect(() => cap(0.0000009)).toThrow(MintError);
  });

  it("mints the layers it is given, in either format: the same ids, nonces and times", () => {
    const layers = checkDelegationShape(baklava({ now }).minted.token).layers as unknown as NonNullable<Parameters<typeof mintDelegation>[0]["layers"]>;
    for (const format of ["v2", "baklava", "v2"] as const) {
      const again = mint({ format, layers, now }).minted;
      expect(checkDelegationShape(again.token)).toMatchObject({ layers, delegationId: layers[1].runId, exp: layers[1].exp });
    }
  });
});

describe("checkBaklava", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  const at = now.getTime() / 1000;
  const org = SecretKey.generate("secp256k1");
  const [person, strut] = [SecretKey.generate("ed25519"), SecretKey.generate("ed25519")];
  const GRANT: JsonObject = { run_id: "ua_1", user_id: "ada", agents: ["strut-agent"] };
  const OWN: JsonObject = { run_id: "d1", agent: "strut-agent", max_usd_micros: 1 };

  function refusal({ first = GRANT, second = OWN, from = at, orgId = "stadeum_acme", app = "mothership" }: { first?: JsonObject; second?: JsonObject; from?: number; orgId?: string; app?: string } = {}) {
    const times = { from, until: from + 60 };
    const a = Grant.first(orgId, app, { ...times, nonce: newNonce(), holder: Signer.single(person.publicKey), proof: "sign", pass: 15, terms: first });
    const b = a.add(org.sign(a.message)).passOn({ ...times, nonce: newNonce(), holder: Signer.single(strut.publicKey), proof: "carry", pass: 14, terms: second });
    const token = Token.make(b.add(person.sign(b.message)), strut).toText();
    try {
      checkBaklava(token, { orgId: "stadeum_acme", pubkey: org.publicKey.hex }, now);
    } catch (err) {
      return (err as Error).message.split(":")[0];
    }
  }

  it("refuses what the gateway does, with its codes", () => {
    expect(refusal()).toBeUndefined();
    expect(refusal({ second: { ...OWN, max_steps: 5, realms: { acme: { max_usd_micros: 1 } } } })).toBeUndefined();
    expect(refusal({ second: { ...OWN, max_cost_usd: 1 } })).toBe("baklava_unknown_term");
    expect(refusal({ second: { ...OWN, max_usd_micros: 0 } })).toBe("baklava_unknown_term");
    expect(refusal({ second: { ...OWN, realms: {} } })).toBe("baklava_unknown_term");
    for (const name of ["", "a b", "a/b", "a\n", "a\u007f", "adä", "a".repeat(257), 1]) {
      expect(refusal({ first: { ...GRANT, run_id: name } })).toBe("baklava_unknown_term");
      expect(refusal({ first: { ...GRANT, user_id: name } })).toBe("baklava_unknown_term");
      expect(refusal({ first: { ...GRANT, agents: ["strut-agent", name] } })).toBe("baklava_unknown_term");
      expect(refusal({ second: { ...OWN, agent: name } })).toBe("baklava_unknown_term");
    }
    for (const user_id of ["a", "a".repeat(256), "!~.0@:_-+"]) expect(refusal({ first: { ...GRANT, user_id } })).toBeUndefined();
    expect(refusal({ second: { ...OWN, user_id: "bob" } })).toBe("baklava_malformed");
    expect(refusal({ first: { run_id: "ua_1" } })).toBe("baklava_malformed");
    expect(refusal({ first: { user_id: "ada" } })).toBe("baklava_malformed");
    expect(refusal({ first: { ...GRANT, run_id: "ua:1" } })).toBe("macaroon_malformed");
    expect(refusal({ second: { ...OWN, agent: "another" } })).toBe("agent_not_permitted");
    expect(refusal({ second: { run_id: "d1", max_usd_micros: 1 } })).toBe("agent_not_permitted");
    expect(refusal({ from: at + 61 })).toBe("baklava_not_yet");
    expect(refusal({ from: at - 60 })).toBe("baklava_expired");
    expect(refusal({ orgId: "stadeum_other" })).toBe("baklava_wrong_org");
    expect(refusal({ app: "another" })).toBe("baklava_wrong_app");
  });
});

describe("buildActor", () => {
  it("is <email-local>-<id>, lowercased and safe", () => {
    expect(buildActor("Ada.Lovelace+x@Acme.test", "abc123")).toBe("ada-lovelace-x-abc123");
    expect(buildActor("@nolocal", "abc123")).toBe("abc123");
  });
});
