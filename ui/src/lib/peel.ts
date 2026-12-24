import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1";
import type { User } from "@prisma/client";
import qrcode from "qrcode-generator";

import { admitPeel, keepPeelKey, personByPeel } from "@/lib/access";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { ensureDelegation } from "@/lib/mothership/delegation";
import { parsePeelPubkey, personLabel, sphinxAccount, validSphinxAddress } from "@/lib/peel-key";
import { isAdmin } from "@/lib/roles";
import { accountChallenge, linkAccount, lookupAccount, StrutHttpError } from "@/lib/strut/client";

/**
 * Peel sign-in: single-use host-bound HMAC challenges (`strut-visitor.<claims>.<hmac>`),
 * `ln-message` secp256k1 signature verification, automatic Strut `people.db` resolution
 * and linking, and single-use sign-in tickets for NextAuth's `peel` Credentials provider.
 *
 * Who a key signs in: the person it is kept for here (`personByPeel`), else a
 * member it is linked to in Strut. An admin's key is always one kept here. A
 * person has theirs kept from their own session: a challenge naming them
 * (`mintPeelKeyChallenge`), which Peel signs and posts as it does a sign-in's.
 * A Peel that says it `follows` is answered strut's own link to do `next`, so
 * one scan links it in both.
 */

export const PEEL_CHALLENGE_TTL_MS = 10 * 60_000;
export const PEEL_TICKET_TTL_MS = 2 * 60_000;
const CHALLENGE_PREFIX = "strut-visitor.";
const LN_MESSAGE_PREFIX = "Lightning Signed Message:";

export const NOT_INVITED_PEEL_MESSAGE =
  "This Peel account isn't linked or invited here. If you already have an account, sign in with Google and link Peel in Your Settings — otherwise ask an admin to add your Peel pubkey.";

export const PEEL_OFF_MESSAGE =
  "Peel can’t sign you in yet. Sign in another way, then turn on Peel sign-in on the Account page.";
const LINKED_ELSEWHERE_MESSAGE = "This Peel account is already linked to another person here.";
const LINK_FAILED_MESSAGE = "Could not finish linking Peel right now. Please try again in a moment.";

export interface PeelChallengeOffer {
  challenge: string;
  exp: number;
  link: string;
  qr: string;
  pollToken: string;
}

export type PeelPollStatus =
  | { status: "pending" }
  | { status: "verified"; ticket: string }
  /** `followed`: Peel was handed strut's link too, and needs no second scan for it. */
  | { status: "kept"; account: string; followed: boolean }
  | { status: "refused"; error: string; message: string }
  | { status: "error"; error: string; message: string }
  | { status: "expired" };

/** How a signed challenge ended, for the browser polling it. */
type PollResult = {
  exp: number;
  status: "verified" | "kept" | "refused" | "error";
  ticket?: string;
  account?: string;
  followed?: boolean;
  error?: string;
  message?: string;
};

/**
 * Nothing is kept for a challenge until Peel's signature on it checks out:
 * minting is open to anyone, so it stores nothing (its poll token is signed,
 * not remembered), and only a verified signature adds a result.
 */
type PeelState = {
  /** By challenge nonce. */
  results: Map<string, PollResult>;
  spentNonces: Map<string, number>;
  tickets: Map<string, { userId: string; byLink: boolean; exp: number }>;
};

const globalForPeel = globalThis as unknown as { __stadeumPeelState?: PeelState };
const state = (): PeelState =>
  (globalForPeel.__stadeumPeelState ??= {
    results: new Map(),
    spentNonces: new Map(),
    tickets: new Map(),
  });

/** Clear in-memory challenge/nonce/ticket state (for tests). */
export function resetPeelStateForTests() {
  const s = state();
  s.results.clear();
  s.spentNonces.clear();
  s.tickets.clear();
}

function prune(now: number) {
  const s = state();
  for (const [nonce, result] of s.results) {
    if (result.exp <= now) s.results.delete(nonce);
  }
  for (const [nonce, exp] of s.spentNonces) {
    if (exp <= now) s.spentNonces.delete(nonce);
  }
  for (const [ticket, entry] of s.tickets) {
    if (entry.exp <= now) s.tickets.delete(ticket);
  }
}

function hmacKey(): Buffer | null {
  const secret = env.authSecret();
  if (!secret) return null;
  return createHash("sha256").update(`stadeum-peel-signin:${secret}`).digest();
}

/** The browser's handle on its challenge: `<nonce>.<exp>.<hmac>`, which only this server can make. */
function pollTokenFor(key: Buffer, nonce: string, exp: number): string {
  return `${nonce}.${exp}.${createHmac("sha256", key).update(`poll:${nonce}.${exp}`).digest("base64url")}`;
}

/** The nonce and expiry a poll token this server made names, or null. */
function readPollToken(token: string): { nonce: string; exp: number } | null {
  const key = hmacKey();
  const [nonce, expText] = token.split(".");
  const exp = Number(expText);
  if (!key || !nonce || !Number.isSafeInteger(exp)) return null;
  const expected = Buffer.from(pollTokenFor(key, nonce, exp));
  const actual = Buffer.from(token);
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? { nonce, exp } : null;
}

/** Derive the public origin for Peel sign-in challenges and verification. */
export function signInOrigin(req: { headers: Headers; url?: string }): string {
  const configured = process.env.AUTH_URL?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      // fall through
    }
  }
  const url = new URL(req.url ?? "http://localhost");
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || url.protocol.replace(/:$/, "");
  const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || req.headers.get("host") || url.host;
  return `${proto}://${host}`;
}

/** Generate a crisp SVG QR code as a data URL with a 4-module quiet zone. */
export function qrDataUrl(text: string): string {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const size = count + 8;
  let d = "";
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      if (qr.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code for Peel sign-in"><rect width="${size}" height="${size}" fill="#fff"/><path fill="#000" d="${d}"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

/**
 * Mint a single-use, host-bound HMAC challenge for Peel sign-in.
 * Uses the `strut-visitor.<base64url-json>.<base64url-hmac>` envelope with
 * `visitorKey: "root"` so Peel's native WebView bridge (`sign_in`) and mobile
 * deep-link/QR handler accept the same challenge format.
 */
export function mintPeelChallenge(origin: string, now = Date.now()): PeelChallengeOffer | null {
  return mint(origin, {}, now);
}

/**
 * The same challenge, naming the person whose session asked: the key that
 * signs it is kept as theirs, and nobody is signed in by it. `name` is for
 * Peel, which asks "Link Peel to … as …?" by it.
 */
export function mintPeelKeyChallenge(
  origin: string,
  person: Pick<User, "id" | "name" | "email" | "peelPubkey" | "actor">,
  now = Date.now(),
): PeelChallengeOffer | null {
  return mint(origin, { keepFor: person.id, name: personLabel(person).slice(0, 80) }, now);
}

function mint(origin: string, naming: { keepFor?: string; name?: string }, now: number): PeelChallengeOffer | null {
  const key = hmacKey();
  if (!key) return null;
  prune(now);

  const parsed = new URL(origin);
  const cleanOrigin = parsed.origin;
  const host = parsed.hostname.toLowerCase();
  const nonce = randomBytes(16).toString("hex");
  const exp = now + PEEL_CHALLENGE_TTL_MS;

  const claimsB64 = Buffer.from(JSON.stringify({ host, visitorKey: "root", nonce, exp, ...naming })).toString("base64url");
  const sigB64 = createHmac("sha256", key).update(claimsB64).digest("base64url");
  const challenge = `${CHALLENGE_PREFIX}${claimsB64}.${sigB64}`;
  const link = `peel://stadeum/signin?url=${encodeURIComponent(cleanOrigin)}&challenge=${encodeURIComponent(challenge)}`;
  const qr = qrDataUrl(link);
  const pollToken = pollTokenFor(key, nonce, exp);

  return { challenge, exp, link, qr, pollToken };
}

interface ChallengeClaims {
  host: string;
  visitorKey: "root";
  nonce: string;
  exp: number;
  /** The person the signing key is kept for (their `User.id`). None: it signs its person in. */
  keepFor?: string;
}

function parseChallenge(challenge: unknown): ChallengeClaims | null {
  if (typeof challenge !== "string" || !challenge.startsWith(CHALLENGE_PREFIX)) return null;
  const key = hmacKey();
  if (!key) return null;
  const rest = challenge.slice(CHALLENGE_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot <= 0 || rest.indexOf(".", dot + 1) !== -1) return null;
  const claimsB64 = rest.slice(0, dot);
  const sigB64 = rest.slice(dot + 1);
  const expected = createHmac("sha256", key).update(claimsB64).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(sigB64, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(claimsB64, "base64url").toString("utf8")) as Partial<ChallengeClaims>;
    if (
      typeof parsed.host !== "string" ||
      !parsed.host ||
      parsed.visitorKey !== "root" ||
      typeof parsed.nonce !== "string" ||
      !parsed.nonce ||
      typeof parsed.exp !== "number" ||
      (parsed.keepFor !== undefined && (typeof parsed.keepFor !== "string" || !parsed.keepFor))
    ) {
      return null;
    }
    const { host, nonce, exp, keepFor } = parsed;
    return { host, visitorKey: "root", nonce, exp, ...(keepFor ? { keepFor } : {}) };
  } catch {
    return null;
  }
}

const sha256 = (b: Uint8Array | string) => new Uint8Array(createHash("sha256").update(b).digest());

/**
 * Verify a Lightning Signed Message (`ln-message`, matching `strut/src/visitors.ts`):
 * `sigHex` is 65 bytes (`[31 + recoveryId] || r || s`), recoverable ECDSA over
 * `sha256(sha256("Lightning Signed Message:" || message))`, recovering `keyHex` (33-byte compressed pubkey).
 */
export function verifyLnMessageSignature(message: string, keyHex: string, sigHex: string): boolean {
  if (!/^0[23][0-9a-f]{64}$/i.test(keyHex) || !/^[0-9a-f]{130}$/i.test(sigHex)) return false;
  try {
    const keyBytes = new Uint8Array(Buffer.from(keyHex, "hex"));
    const sigBytes = new Uint8Array(Buffer.from(sigHex, "hex"));
    const recovery = sigBytes[0]! - 31;
    if (recovery < 0 || recovery > 3) return false;
    const prefixed = new Uint8Array([
      ...new TextEncoder().encode(LN_MESSAGE_PREFIX),
      ...new TextEncoder().encode(message),
    ]);
    const digest = sha256(sha256(prefixed));
    const recovered = secp256k1.Signature.fromCompact(sigBytes.slice(1))
      .addRecoveryBit(recovery)
      .recoverPublicKey(digest)
      .toRawBytes(true);
    return Buffer.from(recovered).toString("hex") === Buffer.from(keyBytes).toString("hex");
  } catch {
    return false;
  }
}

/** `ticket` signs the person in; none when the challenge only had their key kept, which may hand Peel a link to do `next`. */
export type VerifyPeelResult =
  | { ok: true; ticket?: string; next?: string; userId: string }
  | { ok: false; status: number; error: string; message: string };

/** Keeps how a signed challenge ended, until the challenge expires. */
function settle(claims: ChallengeClaims, result: Omit<PollResult, "exp">) {
  state().results.set(claims.nonce, { exp: claims.exp, ...result });
}

/** Ends a signed challenge with why nothing came of it, for Peel and the browser alike. */
function refuse(claims: ChallengeClaims, status: number, error: string, message: string): VerifyPeelResult {
  settle(claims, { status: status >= 500 ? "error" : "refused", error, message });
  return { ok: false, status, error, message };
}

/** The person Strut says an account is linked to (Link Peel on the Account page), or null when it names nobody here. */
async function linkedInStrut(account: string): Promise<User | null> {
  const lookup = await lookupAccount(account).catch((err) => {
    console.warn(`[peel-signin] Strut lookup failed for ${account}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  });
  return lookup && lookup !== "unsupported" && lookup.linked ? db.user.findUnique({ where: { actor: lookup.actor } }) : null;
}

/** Strut's own link for the person (`peel://strut/link`), which gets Peel its token there; none while strut has none to give. */
async function strutLink(user: User): Promise<string | undefined> {
  try {
    return (await accountChallenge(user.actor, user.role)).link;
  } catch (err) {
    console.warn(`[peel-signin] no Strut link for ${user.actor}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Keeps the key that signed `claims` for the person they name, linked in Strut too. A Peel that `follows` gets strut's link to do next. */
async function keepSigned(
  claims: ChallengeClaims,
  userId: string,
  pubkey: string,
  named: { name?: string; address?: string },
  follows: boolean,
): Promise<VerifyPeelResult> {
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user) return refuse(claims, 403, "no_person", "This account is no longer here.");
  const held = await personByPeel(pubkey);
  if (held && held.id !== user.id) return refuse(claims, 409, "linked_elsewhere", LINKED_ELSEWHERE_MESSAGE);
  try {
    await linkAccount(user.actor, sphinxAccount(pubkey), { role: user.role, ...named });
  } catch (err) {
    if (err instanceof StrutHttpError && err.status === 409) return refuse(claims, 409, "linked_elsewhere", LINKED_ELSEWHERE_MESSAGE);
    console.warn(`[peel-signin] Strut link failed for ${user.actor}: ${err instanceof Error ? err.message : String(err)}`);
    return refuse(claims, 503, "strut_unavailable", LINK_FAILED_MESSAGE);
  }
  if (!(await keepPeelKey(user.id, pubkey))) return refuse(claims, 409, "linked_elsewhere", LINKED_ELSEWHERE_MESSAGE);
  const next = follows ? await strutLink(user) : undefined;
  settle(claims, { status: "kept", account: sphinxAccount(pubkey), followed: !!next });
  return { ok: true, userId: user.id, ...(next ? { next } : {}) };
}

/**
 * Verify a signed Peel challenge, resolve or admit the Stadeum user, ensure their
 * Strut `sphinx:<pubkey> -> actor` link is registered, and issue a single-use sign-in ticket.
 * One that names a person has the key kept for them instead (`keepSigned`).
 */
export async function verifyPeelChallenge(
  input: {
    challenge: unknown;
    key: unknown;
    sig: unknown;
    name?: unknown;
    address?: unknown;
    follows?: unknown;
    expectedHost: string;
  },
  now = Date.now(),
): Promise<VerifyPeelResult> {
  prune(now);

  const claims = parseChallenge(input.challenge);
  if (!claims) {
    return { ok: false, status: 401, error: "invalid_challenge", message: "This sign-in challenge is invalid." };
  }
  if (claims.host !== input.expectedHost.toLowerCase()) {
    return { ok: false, status: 401, error: "host_mismatch", message: "This sign-in challenge is for a different server." };
  }
  if (claims.exp <= now) {
    return { ok: false, status: 401, error: "expired_challenge", message: "This sign-in challenge has expired. Request a new one." };
  }
  const s = state();
  if (s.spentNonces.has(claims.nonce)) {
    return { ok: false, status: 401, error: "used_challenge", message: "This sign-in challenge was already used." };
  }

  const rawKey = typeof input.key === "string" ? input.key.trim().toLowerCase() : "";
  const pubkey = /^0[23][0-9a-f]{64}$/.test(rawKey) ? rawKey : parsePeelPubkey(rawKey);
  if (!pubkey || rawKey !== pubkey) {
    return { ok: false, status: 400, error: "invalid_key", message: "Key must be a 66-hex compressed secp256k1 public key." };
  }
  if (typeof input.sig !== "string" || !verifyLnMessageSignature(input.challenge as string, pubkey, input.sig.trim())) {
    // Do NOT spend the nonce on a failed signature check.
    return { ok: false, status: 401, error: "invalid_signature", message: "The Peel signature did not verify." };
  }

  // Signature is valid: spend the nonce now so the challenge cannot be replayed.
  s.spentNonces.set(claims.nonce, claims.exp);

  const cleanName = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 120) : undefined;
  const cleanAddress = validSphinxAddress(input.address, pubkey);
  const account = sphinxAccount(pubkey);
  const named = { ...(cleanName ? { name: cleanName } : {}), ...(cleanAddress ? { address: cleanAddress } : {}) };

  if (claims.keepFor) return keepSigned(claims, claims.keepFor, pubkey, named, input.follows === true);

  let user: User | null = null;
  let created = false;
  let inviteId: string | undefined;

  // 1. A key not kept here may be linked in Strut (a person who linked Peel in /me).
  // That signs in a member; an admin has the key kept here first (`mintPeelKeyChallenge`).
  const linked = (await personByPeel(pubkey)) ? null : await linkedInStrut(account);
  if (linked && isAdmin(linked.role)) return refuse(claims, 403, "sign_in_off", PEEL_OFF_MESSAGE);
  if (linked) {
    user = await db.user.update({
      where: { id: linked.id },
      data: { lastSeenAt: new Date(), ...(cleanName && !linked.name ? { name: cleanName } : {}) },
    });
  }

  // 2. Otherwise the person the key is kept for, or a matching Peel invite / STADEUM_ADMIN_PEEL_PUBKEY.
  if (!user) {
    const admitted = await admitPeel(pubkey, cleanName);
    if (!admitted.user) return refuse(claims, 403, "not_invited", NOT_INVITED_PEEL_MESSAGE);
    user = admitted.user;
    created = admitted.created;
    inviteId = admitted.inviteId;
  }

  // Rollback helper if first-time Strut linking fails closed.
  const rollbackCreated = async () => {
    if (!created || !user) return;
    await db.$transaction(async (tx) => {
      await tx.user.deleteMany({ where: { id: user!.id } });
      if (inviteId) await tx.invite.updateMany({ where: { id: inviteId }, data: { acceptedAt: null } });
    });
  };

  // 3. Ensure Strut's people.db has `sphinx:<pubkey> -> user.actor` (+ role, name, address).
  try {
    await linkAccount(user.actor, account, { role: user.role, ...named });
  } catch (err) {
    if (err instanceof StrutHttpError && err.status === 409) {
      await rollbackCreated();
      return refuse(claims, 409, "linked_elsewhere", LINKED_ELSEWHERE_MESSAGE);
    }
    console.warn(`[peel-signin] Strut auto-link failed for ${user.actor}: ${err instanceof Error ? err.message : String(err)}`);
    // Only someone this sign-in just created is turned away (and rolled back). A person
    // already here was matched by their own key, so they sign in while Strut is down
    // (a Peel-only admin among them) and the link is mended on a later sign-in.
    if (created) {
      await rollbackCreated();
      return refuse(claims, 503, "strut_unavailable", LINK_FAILED_MESSAGE);
    }
  }

  // 4. Kick off delegation provisioning in the background (same as email sign-in).
  void ensureDelegation(user).catch((err) =>
    console.warn(`[peel-signin] delegation for ${user!.actor} failed: ${err instanceof Error ? err.message : String(err)}`),
  );

  // 5. Issue single-use ticket for NextAuth Credentials("peel").
  const ticket = randomBytes(24).toString("base64url");
  s.tickets.set(ticket, { userId: user.id, byLink: !!linked, exp: now + PEEL_TICKET_TTL_MS });
  settle(claims, { status: "verified", ticket });

  return { ok: true, ticket, userId: user.id };
}

/** Poll the status of a Peel sign-in challenge by its `pollToken`. A token this server didn't make reads as expired. */
export function pollPeelChallenge(pollToken: string, now = Date.now()): PeelPollStatus {
  prune(now);
  const polled = readPollToken(pollToken);
  if (!polled || polled.exp <= now) return { status: "expired" };
  const entry = state().results.get(polled.nonce);
  if (!entry) return { status: "pending" };
  if (entry.status === "verified" && entry.ticket) return { status: "verified", ticket: entry.ticket };
  if (entry.status === "kept" && entry.account) return { status: "kept", account: entry.account, followed: !!entry.followed };
  if (entry.status === "refused") {
    return { status: "refused", error: entry.error ?? "refused", message: entry.message ?? NOT_INVITED_PEEL_MESSAGE };
  }
  if (entry.status === "error") {
    return { status: "error", error: entry.error ?? "error", message: entry.message ?? "Sign-in failed. Please try again." };
  }
  return { status: "pending" };
}

/** Redeem a single-use Peel sign-in ticket into the DB `User`, with `byLink` when only Strut's link said who they are. */
export async function redeemPeelTicket(ticket: unknown, now = Date.now()): Promise<(User & { byLink: boolean }) | null> {
  if (typeof ticket !== "string" || !ticket) return null;
  prune(now);
  const s = state();
  const entry = s.tickets.get(ticket);
  if (!entry) return null;
  s.tickets.delete(ticket);
  if (entry.exp <= now) return null;
  const user = await db.user.findUnique({ where: { id: entry.userId } });
  return user && { ...user, byLink: entry.byLink };
}
