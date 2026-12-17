import { createHash } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit, bootstrapAdminPeel } from "@/lib/access";
import { db } from "@/lib/db";
import {
  mintPeelChallenge,
  NOT_INVITED_PEEL_MESSAGE,
  pollPeelChallenge,
  redeemPeelTicket,
  resetPeelStateForTests,
  verifyLnMessageSignature,
  verifyPeelChallenge,
} from "@/lib/peel";
import { parsePeelPubkey, sphinxAccount } from "@/lib/peel-key";
import { accountChallenge, lookupAccount } from "@/lib/strut/client";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

const sha256 = (b: Uint8Array | string) => new Uint8Array(createHash("sha256").update(b).digest());

/** Generate a real secp256k1 keypair and an `ln-message` signer matching Peel / sphinx-rs. */
function makePeelSigner(seedHex: string) {
  const priv = new Uint8Array(Buffer.from(seedHex.padEnd(64, "1").slice(0, 64), "hex"));
  const key = Buffer.from(secp256k1.getPublicKey(priv, true)).toString("hex");
  const sign = (message: string) => {
    const prefixed = new Uint8Array([
      ...new TextEncoder().encode("Lightning Signed Message:"),
      ...new TextEncoder().encode(message),
    ]);
    const digest = sha256(sha256(prefixed));
    const sig = secp256k1.sign(digest, priv, { prehash: false });
    const compact = sig.toCompactRawBytes();
    const out = new Uint8Array(65);
    out[0] = 31 + sig.recovery;
    out.set(compact, 1);
    return Buffer.from(out).toString("hex");
  };
  return { key, sign, address: `${key}_03${"44".repeat(32)}_99` };
}

let fake: FakeStack;
const saved = { ...process.env };
const ORIGIN = "https://box.acme.test";
const HOST = "box.acme.test";

beforeAll(async () => {
  fake = await startFakeStack({ token: "peel-test-token" });
});
afterAll(async () => {
  await fake.close();
  await db.$disconnect();
});
beforeEach(async () => {
  resetPeelStateForTests();
  Object.assign(process.env, {
    AUTH_SECRET: "test-auth-secret-32-bytes-minimum-ok",
    SHARED_API_TOKEN: fake.token,
    STRUT_URL: fake.strutUrl,
    BIFROST_URL: fake.bifrostUrl,
    STADEUM_ALLOWED_DOMAINS: "acme.test",
  });
  delete process.env.STADEUM_ADMIN_EMAIL;
  delete process.env.STADEUM_ADMIN_PEEL_PUBKEY;
  fake.state.accounts.clear();
  fake.state.accountsMissing = false;
  fake.state.down.strut = false;
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
});
afterEach(() => {
  process.env = { ...saved };
  vi.restoreAllMocks();
});

describe("parsePeelPubkey & ln-message verification", () => {
  it("normalizes 66-hex pubkeys and full Sphinx addresses", () => {
    const signer = makePeelSigner("aa");
    expect(parsePeelPubkey(signer.key.toUpperCase())).toBe(signer.key);
    expect(parsePeelPubkey(`  ${signer.address.toUpperCase()}  `)).toBe(signer.key);
    expect(parsePeelPubkey("04" + "a".repeat(64))).toBeNull();
    expect(parsePeelPubkey("not-hex")).toBeNull();
  });

  it("verifies valid ln-message signatures and rejects wrong keys or tampered messages", () => {
    const alice = makePeelSigner("11");
    const bob = makePeelSigner("22");
    const msg = "strut-visitor.test.sig";
    const sig = alice.sign(msg);
    expect(verifyLnMessageSignature(msg, alice.key, sig)).toBe(true);
    expect(verifyLnMessageSignature(msg, bob.key, sig)).toBe(false);
    expect(verifyLnMessageSignature(`${msg}-tampered`, alice.key, sig)).toBe(false);
    expect(verifyLnMessageSignature(msg, alice.key, "deadbeef")).toBe(false);
  });
});

describe("Peel challenge & verification flow", () => {
  it("mints host-bound strut-visitor challenge, checks host/expiry/sig, and only spends nonce after valid sig", async () => {
    const alice = makePeelSigner("33");
    process.env.STADEUM_ADMIN_PEEL_PUBKEY = alice.key;

    const now = 1_700_000_000_000;
    const offer = mintPeelChallenge(ORIGIN, now)!;
    expect(offer.challenge).toMatch(/^strut-visitor\.[^.]+\.[^.]+$/);
    expect(offer.link).toBe(`peel://stadeum/signin?url=${encodeURIComponent(ORIGIN)}&challenge=${encodeURIComponent(offer.challenge)}`);
    expect(offer.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(pollPeelChallenge(offer.pollToken, now)).toEqual({ status: "pending" });

    // Wrong host is rejected without spending nonce.
    const wrongHost = await verifyPeelChallenge(
      { challenge: offer.challenge, key: alice.key, sig: alice.sign(offer.challenge), expectedHost: "evil.test" },
      now + 1000,
    );
    expect(wrongHost).toMatchObject({ ok: false, status: 401, error: "host_mismatch" });

    // Bad signature is rejected WITHOUT spending the nonce.
    const badSig = await verifyPeelChallenge(
      { challenge: offer.challenge, key: alice.key, sig: "00".repeat(65), expectedHost: HOST },
      now + 1000,
    );
    expect(badSig).toMatchObject({ ok: false, status: 401, error: "invalid_signature" });

    // Valid signature on the same challenge still succeeds!
    const ok = await verifyPeelChallenge(
      { challenge: offer.challenge, key: alice.key, sig: alice.sign(offer.challenge), name: "Alice", address: alice.address, expectedHost: HOST },
      now + 2000,
    );
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;

    // Poll returns verified + ticket; ticket is single-use.
    expect(pollPeelChallenge(offer.pollToken, now + 2000)).toEqual({ status: "verified", ticket: ok.ticket });
    const user = await redeemPeelTicket(ok.ticket, now + 2000);
    expect(user?.id).toBe(ok.userId);
    expect(user?.role).toBe("admin");
    expect(user?.email).toBeNull();
    expect(user?.peelPubkey).toBe(alice.key);
    expect(await redeemPeelTicket(ok.ticket, now + 2000)).toBeNull();

    // Replaying the spent challenge fails.
    const replay = await verifyPeelChallenge(
      { challenge: offer.challenge, key: alice.key, sig: alice.sign(offer.challenge), expectedHost: HOST },
      now + 3000,
    );
    expect(replay).toMatchObject({ ok: false, status: 401, error: "used_challenge" });

    // Strut auto-link was created with admin role, name, and address.
    expect(await lookupAccount(sphinxAccount(alice.key))).toMatchObject({
      linked: true,
      actor: user!.actor,
      role: "admin",
      name: "Alice",
      address: alice.address,
    });
  });

  it("keeps nothing for a minted challenge: its poll token is signed, and a forged one reads as expired", () => {
    const now = 1_700_000_000_000;
    const kept = () => (globalThis as unknown as { __stadeumPeelState: { results: Map<string, unknown> } }).__stadeumPeelState.results.size;
    for (let i = 0; i < 50; i++) mintPeelChallenge(ORIGIN, now);
    expect(kept()).toBe(0);

    const offer = mintPeelChallenge(ORIGIN, now)!;
    resetPeelStateForTests();
    expect(pollPeelChallenge(offer.pollToken, now)).toEqual({ status: "pending" });

    const [nonce, exp, mac] = offer.pollToken.split(".");
    expect(pollPeelChallenge(`${nonce}.${Number(exp) + 60_000}.${mac}`, now)).toEqual({ status: "expired" });
    expect(pollPeelChallenge(`${"0".repeat(32)}.${exp}.${mac}`, now)).toEqual({ status: "expired" });
    expect(pollPeelChallenge("not-a-token", now)).toEqual({ status: "expired" });
    expect(pollPeelChallenge(offer.pollToken, offer.exp)).toEqual({ status: "expired" });
  });

  it("signs an email user who linked Peel in /me straight into their same account", async () => {
    const emailUser = (await admit("ada@acme.test", "Ada")).user!;
    const peel = makePeelSigner("44");

    // Email user links Peel in /me (stored in Strut people.db).
    const linkCh = await accountChallenge(emailUser.actor, emailUser.role);
    expect(await fake.peelLink(linkCh.challenge, peel.key, "Ada on Peel")).toBe(200);

    // Now signs in with Peel: resolves to the SAME emailUser via GET /people/accounts/lookup.
    const offer = mintPeelChallenge(ORIGIN)!;
    const res = await verifyPeelChallenge({
      challenge: offer.challenge,
      key: peel.key,
      sig: peel.sign(offer.challenge),
      expectedHost: HOST,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.userId).toBe(emailUser.id);
    expect(await db.user.count()).toBe(1);
  });

  it("admits a pending Peel pubkey invite with its role and auto-links in Strut", async () => {
    // Existing admin so first-user slot is taken.
    const admin = (await admit("admin@acme.test")).user!;
    const bob = makePeelSigner("55");
    await db.invite.create({ data: { peelPubkey: bob.key, role: "member", invitedById: admin.id } });

    const offer = mintPeelChallenge(ORIGIN)!;
    const res = await verifyPeelChallenge({
      challenge: offer.challenge,
      key: bob.key,
      sig: bob.sign(offer.challenge),
      name: "Bob",
      expectedHost: HOST,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const user = await db.user.findUniqueOrThrow({ where: { id: res.userId } });
    expect(user.email).toBeNull();
    expect(user.peelPubkey).toBe(bob.key);
    expect(user.role).toBe("member");
    expect(user.name).toBe("Bob");
    expect(user.actor).toMatch(new RegExp(`^peel-${bob.key.slice(0, 8)}-`));

    const inv = await db.invite.findUnique({ where: { peelPubkey: bob.key } });
    expect(inv?.acceptedAt).not.toBeNull();

    expect(await lookupAccount(sphinxAccount(bob.key))).toMatchObject({
      linked: true,
      actor: user.actor,
      name: "Bob",
    });
  });

  it("refuses unlinked, uninvited Peel keys with guidance and updates poll status", async () => {
    await admit("admin@acme.test");
    const stranger = makePeelSigner("66");

    const offer = mintPeelChallenge(ORIGIN)!;
    const res = await verifyPeelChallenge({
      challenge: offer.challenge,
      key: stranger.key,
      sig: stranger.sign(offer.challenge),
      expectedHost: HOST,
    });
    expect(res).toEqual({
      ok: false,
      status: 403,
      error: "not_invited",
      message: NOT_INVITED_PEEL_MESSAGE,
    });
    expect(pollPeelChallenge(offer.pollToken)).toEqual({
      status: "refused",
      error: "not_invited",
      message: NOT_INVITED_PEEL_MESSAGE,
    });
  });

  it("fails closed and rolls back newly created user + invite when Strut is down on first-time link", async () => {
    const admin = (await admit("admin@acme.test")).user!;
    const bob = makePeelSigner("77");
    await db.invite.create({ data: { peelPubkey: bob.key, role: "member", invitedById: admin.id } });

    fake.state.down.strut = true;
    const offer = mintPeelChallenge(ORIGIN)!;
    const res = await verifyPeelChallenge({
      challenge: offer.challenge,
      key: bob.key,
      sig: bob.sign(offer.challenge),
      expectedHost: HOST,
    });
    expect(res).toMatchObject({ ok: false, status: 503, error: "strut_unavailable" });
    // Rolled back cleanly so bob can retry once Strut recovers.
    expect(await db.user.findUnique({ where: { peelPubkey: bob.key } })).toBeNull();
    expect((await db.invite.findUnique({ where: { peelPubkey: bob.key } }))?.acceptedAt).toBeNull();

    fake.state.down.strut = false;
    const retryOffer = mintPeelChallenge(ORIGIN)!;
    const retry = await verifyPeelChallenge({
      challenge: retryOffer.challenge,
      key: bob.key,
      sig: bob.sign(retryOffer.challenge),
      expectedHost: HOST,
    });
    expect(retry.ok).toBe(true);
  });

  it("signs a returning Peel user in while Strut is down", async () => {
    const admin = (await admit("admin@acme.test")).user!;
    const bob = makePeelSigner("bc");
    await db.invite.create({ data: { peelPubkey: bob.key, role: "member", invitedById: admin.id } });
    const signIn = () => {
      const offer = mintPeelChallenge(ORIGIN)!;
      return verifyPeelChallenge({ challenge: offer.challenge, key: bob.key, sig: bob.sign(offer.challenge), expectedHost: HOST });
    };

    const first = await signIn();
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    fake.state.down.strut = true;
    expect(await signIn()).toMatchObject({ ok: true, userId: first.userId });
    expect(await db.user.count({ where: { peelPubkey: bob.key } })).toBe(1);
  });

  it("fails closed on 409 linked_elsewhere", async () => {
    const admin = (await admit("admin@acme.test")).user!;
    const bob = makePeelSigner("88");
    // Pretend Strut already linked bob's key to a stale/different actor.
    fake.state.accounts.set(sphinxAccount(bob.key), {
      actor: "other-deleted-actor",
      link: { account: sphinxAccount(bob.key), kind: "sphinx", key: bob.key, at: Date.now() },
    });
    await db.invite.create({ data: { peelPubkey: bob.key, role: "member", invitedById: admin.id } });

    const offer = mintPeelChallenge(ORIGIN)!;
    const res = await verifyPeelChallenge({
      challenge: offer.challenge,
      key: bob.key,
      sig: bob.sign(offer.challenge),
      expectedHost: HOST,
    });
    expect(res).toMatchObject({ ok: false, status: 409, error: "linked_elsewhere" });
    expect(await db.user.findUnique({ where: { peelPubkey: bob.key } })).toBeNull();
  });
});

describe("initial Peel admin bootstrap (STADEUM_ADMIN_PEEL_PUBKEY)", () => {
  it("idempotently bootstraps the initial admin user and Strut admin link, and blocks strangers", async () => {
    const adminPeel = makePeelSigner("99");
    process.env.STADEUM_ADMIN_PEEL_PUBKEY = adminPeel.address;

    // Before bootstrap runs, a stranger with email cannot claim first-admin slot.
    const strangerEmail = await admit("stranger@other.test");
    expect(strangerEmail).toEqual({ user: null, reason: "not-invited" });

    // Bootstrap runs idempotently.
    expect(await bootstrapAdminPeel()).toBe(true);
    expect(await bootstrapAdminPeel()).toBe(true);

    const admin = await db.user.findUniqueOrThrow({ where: { peelPubkey: adminPeel.key } });
    expect(admin.role).toBe("admin");
    expect(admin.email).toBeNull();
    expect(await lookupAccount(sphinxAccount(adminPeel.key))).toMatchObject({
      linked: true,
      actor: admin.actor,
      role: "admin",
    });
  });

  it("returns false when Strut is unreachable during bootstrap so upkeep retries", async () => {
    const adminPeel = makePeelSigner("ab");
    process.env.STADEUM_ADMIN_PEEL_PUBKEY = adminPeel.key;
    fake.state.down.strut = true;
    expect(await bootstrapAdminPeel()).toBe(false);

    fake.state.down.strut = false;
    expect(await bootstrapAdminPeel()).toBe(true);
    const admin = await db.user.findUniqueOrThrow({ where: { peelPubkey: adminPeel.key } });
    expect(await lookupAccount(sphinxAccount(adminPeel.key))).toMatchObject({ linked: true, actor: admin.actor, role: "admin" });
  });
});
