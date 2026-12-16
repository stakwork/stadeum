import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import type { User } from "@prisma/client";

import { admit, normaliseEmail } from "@/lib/access";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { syncRolesToStrut } from "@/lib/members";
import { isAdmin } from "@/lib/roles";

/**
 * Sign-in with an email and a password, for a person with neither a Google
 * nor a Microsoft account.
 *
 * Stadeum sends no mail, so nothing proves who owns an address, and a
 * password is never chosen by signing up: whoever guessed an invited address
 * would take the invite. An admin makes a link on the Members page and hands
 * it over themselves. It is shown once; making another takes its place.
 * Whoever opens the link chooses the password, once. A forgotten password is
 * a new link. When stadeum can send mail, the same link goes out by mail.
 *
 * A link is for an invited email, or for a member who already signs in with
 * a password. Never for a member who signs in with a provider: whoever held
 * that link could sign in as them, and they would never know, since their
 * own sign-in would go on working.
 */

export const PASSWORD_MIN = 10;
/** Bounds the hashing a request can ask for. */
export const PASSWORD_MAX = 200;

// --- hashing: scrypt, with its cost kept in the hash so it can be raised ---

const COST = { N: 2 ** 15, r: 8, p: 3 };
const MAXMEM = 64 * 1024 * 1024;

const scrypt = (password: string, salt: Buffer, length: number, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(password.normalize("NFKC"), salt, length, options, (err, key) => (err ? reject(err) : resolve(key))),
  );

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, { ...COST, maxmem: MAXMEM });
  return ["scrypt", COST.N, COST.r, COST.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, N, r, p, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !key) return false;
  const want = Buffer.from(key, "base64");
  try {
    const got = await scrypt(password, Buffer.from(salt, "base64"), want.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: MAXMEM });
    return timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

// --- wrong attempts: ten for an email, then none until fifteen minutes after the first ---

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 10;
const MAX_TRACKED = 10_000;

// On globalThis, as lib/db.ts keeps its client: one count however many times the module is loaded.
const store = globalThis as unknown as { stadeumPasswordFailures?: Map<string, { count: number; until: number }> };
const failures = (store.stadeumPasswordFailures ??= new Map());

const blocked = (email: string, now: number) => {
  const entry = failures.get(email);
  return !!entry && now < entry.until && entry.count >= MAX_FAILURES;
};

function failed(email: string, now: number) {
  const entry = failures.get(email);
  if (entry && now < entry.until) {
    entry.count += 1;
    return;
  }
  if (failures.size >= MAX_TRACKED) {
    for (const [key, old] of failures) if (now >= old.until) failures.delete(key);
    if (failures.size >= MAX_TRACKED) failures.clear();
  }
  failures.set(email, { count: 1, until: now + WINDOW_MS });
}

/** Forgets every count: for tests. */
export const forgetAttempts = () => failures.clear();

// An unknown email is checked against this, so it costs what a wrong password costs.
let decoy: Promise<string> | undefined;

export type PasswordCheck = { ok: true; user: User } | { ok: false; reason: "wrong" | "too-many" };

/** The person this email and password sign in. `wrong` covers an unknown email and a person with no password alike. */
export async function checkPassword(rawEmail: unknown, password: unknown, now = Date.now()): Promise<PasswordCheck> {
  const email = typeof rawEmail === "string" ? normaliseEmail(rawEmail) : "";
  if (!email || email.length > 320 || typeof password !== "string" || !password || password.length > PASSWORD_MAX) {
    return { ok: false, reason: "wrong" };
  }
  if (blocked(email, now)) return { ok: false, reason: "too-many" };
  const user = await db.user.findUnique({ where: { email } });
  const right = await verifyPassword(password, user?.passwordHash ?? (await (decoy ??= hashPassword(randomBytes(16).toString("hex")))));
  if (!user?.passwordHash || !right) {
    failed(email, now);
    return { ok: false, reason: "wrong" };
  }
  failures.delete(email);
  return { ok: true, user };
}

// --- the link ---

const LINK_MS = 7 * 24 * 60 * 60_000;
export const LINK_DAYS = 7;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const isToken = (token: unknown): token is string => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);

/**
 * A new link for an invited email, or a member with a password, in place of
 * the one before, which stops working. Null for anyone else. Shown once:
 * only its hash is kept.
 */
export async function makePasswordLink(rawEmail: string, now = new Date()): Promise<string | null> {
  const email = normaliseEmail(rawEmail);
  const [user, invite] = await Promise.all([db.user.findUnique({ where: { email } }), db.invite.findUnique({ where: { email } })]);
  if (user ? !user.passwordHash : !(invite && !invite.acceptedAt)) return null;
  const token = randomBytes(32).toString("base64url");
  const data = { tokenHash: tokenHash(token), expiresAt: new Date(now.getTime() + LINK_MS), createdAt: now };
  await db.passwordLink.upsert({ where: { email }, create: { email, ...data }, update: data });
  return `${env.publicUrl()}/password?t=${token}`;
}

/** Whose link this is, while it works. */
export async function readPasswordLink(token: unknown, now = new Date()): Promise<string | null> {
  if (!isToken(token)) return null;
  const link = await db.passwordLink.findUnique({ where: { tokenHash: tokenHash(token) } });
  return link && link.expiresAt > now ? link.email : null;
}

export type Chosen = { ok: true; email: string } | { ok: false; reason: "link" | "short" | "long" };

/** Spends the link and saves the password. An invited person becomes a member here, with the invite's role. */
export async function choosePassword(token: unknown, password: unknown, now = new Date()): Promise<Chosen> {
  if (typeof password !== "string" || password.length < PASSWORD_MIN) return { ok: false, reason: "short" };
  if (password.length > PASSWORD_MAX) return { ok: false, reason: "long" };
  const email = await readPasswordLink(token, now);
  if (!email || !isToken(token)) return { ok: false, reason: "link" };
  const passwordHash = await hashPassword(password);
  // The delete is the spend: of two requests with one link, one finds nothing to delete.
  const spent = await db.passwordLink.deleteMany({ where: { tokenHash: tokenHash(token), expiresAt: { gt: now } } });
  if (spent.count !== 1) return { ok: false, reason: "link" };
  const admitted = await admit(email);
  if (!admitted.user) return { ok: false, reason: "link" };
  // Invited, then joined through a provider before the link was used: the link is not theirs to be taken over with.
  if (!admitted.created && !admitted.user.passwordHash) return { ok: false, reason: "link" };
  await db.user.update({ where: { id: admitted.user.id }, data: { passwordHash } });
  failures.delete(email);
  if (admitted.created && isAdmin(admitted.user.role)) await syncRolesToStrut();
  return { ok: true, email };
}

/** Whether the sign-in page shows the password form: someone has a password, or a link to choose one. */
export async function passwordsInUse(): Promise<boolean> {
  const [people, links] = await Promise.all([db.user.count({ where: { passwordHash: { not: null } } }), db.passwordLink.count()]);
  return people + links > 0;
}
