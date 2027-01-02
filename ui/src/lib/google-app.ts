import { cookies } from "next/headers";

import { decryptField, encryptField } from "@/lib/crypto";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { isAdmin } from "@/lib/roles";
import { bounceOptions } from "@/lib/signin-bounce";
import type { Service } from "@/lib/signin-service";

/**
 * The box's own Google app (docs/stack-spec.md, "The box's own Google app"):
 * an admin's, set on the Google page, kept in stadeum-ui's database with its
 * secret encrypted. It takes the place of the host's apps in `.env`
 * (`AUTH_GOOGLE_*`, `CONNECT_GOOGLE_*`) for sign-in, Gmail or both. A host
 * writes `.env` alone, so nothing it sends a box replaces the admin's app.
 *
 * Google sends people back to the box itself, or to `returnUrl`: an address
 * on the org's own domain that forwards here with the path and query kept.
 * That is how an app Google verified for the org's domain works on a box
 * under another one: Google checks only that the redirect URI is one the app
 * lists. Never through the sign-in bounce, whose redirect URIs are in the
 * host's apps alone.
 *
 * A wrong app at sign-in would keep everyone out, so it signs people in only
 * once an admin has signed in with it (`triedAt`). The Google page's Try
 * sends that admin's browser through it, marked by TRY_COOKIE; everyone else
 * keeps the host's app meanwhile. Any change to what sign-in uses clears
 * `triedAt`.
 */

export interface GoogleApp {
  clientId: string;
  clientSecret: string;
  /** Where Google sends people back, when not to this box. */
  returnUrl: string | null;
  signIn: boolean;
  gmail: boolean;
  /** When an admin signed in with it: sign-in uses it from then on. */
  triedAt: Date | null;
  /** Other clients of the same Google project whose sign-ins link an app to this box (lib/app-link.ts). */
  appClientIds: string[];
}

const ID = "org";
const SECRET = "GoogleApp.clientSecret";

/** The browser of an admin trying the app at sign-in (the Google page's Try). */
export const TRY_COOKIE = "stadeum-google-try";
/** A try is good for a quarter of an hour. */
export const TRY_SECONDS = 15 * 60;

/** The box's own Google app, or none. One whose secret can't be read (the encryption key changed) is none, so sign-in falls back to the host's. */
export async function googleApp(): Promise<GoogleApp | null> {
  const row = await db.googleApp.findUnique({ where: { id: ID } });
  if (!row) return null;
  let clientSecret: string;
  try {
    clientSecret = decryptField(SECRET, row.clientSecretEnc);
  } catch (err) {
    console.error(`[google-app] its secret can't be read, so it is not used: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
  const { clientId, returnUrl, signIn, gmail, triedAt } = row;
  return { clientId, clientSecret, returnUrl, signIn, gmail, triedAt, appClientIds: row.appClientIds.split(" ").filter(Boolean) };
}

/** Where Google sends people back for the box's own app: its return address, else this box. */
export const returnBase = (app: Pick<GoogleApp, "returnUrl">) => app.returnUrl ?? env.publicUrl();

/** The redirect URIs the app must list: sign-in's and Gmail's. */
export const redirectUris = (app: Pick<GoogleApp, "returnUrl">) => ({
  signIn: `${returnBase(app)}/api/auth/callback/google`,
  gmail: `${returnBase(app)}/api/connect/google/callback`,
});

/** The Google app sign-in uses: its client, where Google sends people back, and whether it is the box's own being tried. */
export interface SignInGoogle {
  clientId: string;
  clientSecret?: string;
  /** A host's connect service, which holds the client's secret in this box's place (lib/signin-service.ts). */
  service?: Service;
  /** Auth.js's: the redirect URI's base, when it isn't this box (lib/signin-bounce.ts). */
  redirectProxyUrl?: string;
  /** The box's own app, not yet signed in with by an admin: this browser is trying it. */
  trying?: true;
}

/**
 * The Google app people sign in with here: the box's own once an admin has
 * signed in with it, or for a browser trying it; else the host's
 * (`AUTH_GOOGLE_*`): through a connect service when `.env` has no secret for
 * it, else through the bounce when the box has one. None: no Google sign-in.
 */
export async function signInGoogle(trying = false): Promise<SignInGoogle | undefined> {
  const own = await googleApp();
  if (own?.signIn && (own.triedAt || trying)) {
    return {
      clientId: own.clientId,
      clientSecret: own.clientSecret,
      ...(own.returnUrl ? { redirectProxyUrl: `${own.returnUrl}/api/auth` } : {}),
      ...(own.triedAt ? {} : { trying: true as const }),
    };
  }
  const host = env.google();
  if (!host) return undefined;
  const service = host.clientSecret ? undefined : env.connectService();
  return service ? { clientId: host.clientId, service } : { ...host, ...bounceOptions() };
}

/** Whether a sign-in with Google can start: not while the service it goes through isn't answering, which would leave the person on a page that never comes. */
export async function googleAnswers(): Promise<boolean> {
  const service = (await signInGoogle(await tryingHere()))?.service;
  if (!service) return true;
  try {
    return (await fetch(`${service.url}/health`, { signal: AbortSignal.timeout(5_000) })).ok;
  } catch {
    return false;
  }
}

/** Whether this request's browser is trying the box's own app. Outside a request, no. */
export async function tryingHere(): Promise<boolean> {
  try {
    return (await cookies()).get(TRY_COOKIE)?.value === "1";
  } catch {
    return false;
  }
}

/** An admin's browser starts a try; the page's Try sends it on to Google. */
export async function startTry(): Promise<void> {
  (await cookies()).set(TRY_COOKIE, "1", {
    maxAge: TRY_SECONDS,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: env.publicUrl().startsWith("https:"),
  });
}

/** A try is over: it worked, or the app changed. Never fails what called it. */
export async function endTry(): Promise<void> {
  try {
    (await cookies()).delete(TRY_COOKIE);
  } catch {
    // Outside a request there is no cookie to clear.
  }
}

/**
 * Someone signed in with the box's own app while trying it. An admin: from
 * now on everyone does. Anyone else changes nothing.
 */
export async function signedInWithIt(email: string): Promise<boolean> {
  const user = await db.user.findUnique({ where: { email }, select: { role: true } });
  if (!user || !isAdmin(user.role)) return false;
  const { count } = await db.googleApp.updateMany({ where: { id: ID, signIn: true, triedAt: null }, data: { triedAt: new Date() } });
  await endTry();
  return count > 0;
}

/** The Gmail client the connect seam uses: the box's own app, when it is for Gmail. */
export async function gmailClient(): Promise<{ clientId: string; clientSecret: string; returnBase: string } | undefined> {
  const own = await googleApp();
  return own?.gmail ? { clientId: own.clientId, clientSecret: own.clientSecret, returnBase: returnBase(own) } : undefined;
}

// ── what the Google page saves ─────────────────────────────────────────

export interface GoogleAppInput {
  clientId: string;
  /** Blank keeps the saved one. */
  clientSecret: string;
  returnUrl: string | null;
  signIn: boolean;
  gmail: boolean;
  /** Left out: the saved ones stay. */
  appClientIds?: string[];
}

const LONGEST = 500;

/**
 * A return address as it is kept: `https://` (or `http://` on a box served
 * over http, a laptop), with no query, fragment or user, without its
 * trailing slash. This box's own address is none. Null when it is none of
 * these; `""` when blank.
 */
export function parseReturnUrl(raw: string): string | null | "" {
  const value = raw.trim();
  if (!value) return "";
  if (value.length > LONGEST) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const http = env.publicUrl().startsWith("http:");
  if (url.protocol !== "https:" && !(http && url.protocol === "http:")) return null;
  if (url.search || url.hash || url.username || url.password) return null;
  const kept = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  return kept === env.publicUrl() ? "" : kept;
}

export type ReadInput = { ok: true; input: GoogleAppInput } | { ok: false; error: string };

const CLIENT_ID = /^\S{1,200}\.apps\.googleusercontent\.com$/;

/** The Google page's form, checked. `saved`: whether a secret is kept already, so a blank one keeps it. */
export function readInput(form: FormData, saved: boolean): ReadInput {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const clientId = text("clientId");
  if (!CLIENT_ID.test(clientId)) return { ok: false, error: "A client ID ends in .apps.googleusercontent.com." };
  const appClientIds = [...new Set(text("appClientIds").split(/[\s,]+/).filter(Boolean))];
  if (appClientIds.length > 10 || appClientIds.some((id) => !CLIENT_ID.test(id))) return { ok: false, error: "Each other client ID ends in .apps.googleusercontent.com." };
  const clientSecret = text("clientSecret");
  if (!clientSecret && !saved) return { ok: false, error: "Enter the client secret." };
  if (clientSecret.length > 200 || /\s/.test(clientSecret)) return { ok: false, error: "That doesn’t look like a client secret." };
  const returnUrl = parseReturnUrl(text("returnUrl"));
  if (returnUrl === null) return { ok: false, error: "The redirect address must be an https URL with no query." };
  const signIn = form.get("signIn") === "on";
  const gmail = form.get("gmail") === "on";
  if (!signIn && !gmail) return { ok: false, error: "Use it for sign-in, Gmail or both." };
  return { ok: true, input: { clientId, clientSecret, returnUrl: returnUrl || null, signIn, gmail, appClientIds: appClientIds.filter((id) => id !== clientId) } };
}

/**
 * Keeps the app. Sign-in goes on using it only when nothing it uses changed:
 * the client, its secret, the return address, or sign-in being turned on.
 */
export async function saveGoogleApp(input: GoogleAppInput): Promise<void> {
  const before = await db.googleApp.findUnique({ where: { id: ID } });
  if (!before && !input.clientSecret) throw new Error("a new Google app needs its secret");
  const clientSecretEnc = input.clientSecret ? encryptField(SECRET, input.clientSecret) : before!.clientSecretEnc;
  const same =
    !!before && before.signIn && before.clientId === input.clientId && !input.clientSecret && before.returnUrl === input.returnUrl;
  const triedAt = input.signIn && same ? before.triedAt : null;
  const data = { clientId: input.clientId, clientSecretEnc, returnUrl: input.returnUrl, signIn: input.signIn, gmail: input.gmail, triedAt, appClientIds: input.appClientIds ? input.appClientIds.join(" ") : (before?.appClientIds ?? "") };
  await db.googleApp.upsert({ where: { id: ID }, create: { id: ID, ...data }, update: data });
  if (!triedAt) await endTry();
}

/** Back to the host's apps, for sign-in and Gmail alike. */
export async function removeGoogleApp(): Promise<void> {
  await db.googleApp.deleteMany({ where: { id: ID } });
  await endTry();
}
