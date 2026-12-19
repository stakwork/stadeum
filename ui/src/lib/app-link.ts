import { createPublicKey, verify, type JsonWebKey } from "node:crypto";

import { admit } from "@/lib/access";
import { googleApp, signInGoogle } from "@/lib/google-app";
import { ensureDelegation } from "@/lib/mothership/delegation";
import { maskEmail } from "@/lib/signin-message";
import { TOKEN_DAYS, wellKnown } from "@/lib/stadeums";
import { mintPersonToken } from "@/lib/strut/client";

/**
 * An app's link from its Google sign-in (docs/stack-spec.md, "An app's link
 * from its Google sign-in"). An app that signs a person in with Google — with
 * the client this box's sign-in uses, or another of the box's own Google
 * project that an admin listed on the Google page — sends the ID token Google
 * gave it, and gets back the person's link to this box's strut: no screen
 * here, nothing typed. The token is checked as sign-in checks a person:
 * Google signed it, for a client this box accepts, with a verified email that
 * sign-in admits (`admit`: a member, an invite, an allowed domain). A link
 * lasts a day (`TOKEN_DAYS`); renewing it is the same call with a fresh
 * token, so a person removed here, or by their company at Google, is out
 * within a day.
 */

/** The grant type (RFC 7523): the form's `assertion` is the ID token. */
export const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
/** Clock skew allowed on `exp` and `iat`, seconds. */
const SKEW_S = 60;
const MAX_TOKEN = 8192;

export type GoogleKey = JsonWebKey & { kid?: string };
/** Google's signing keys; `fresh` reads them again, for a key Google rotated in. */
export type GoogleKeys = (fresh: boolean) => Promise<GoogleKey[]>;

let cached: { keys: GoogleKey[]; until: number } | null = null;

/** Google's signing keys, kept as long as Google's own `max-age` says (a day at most). */
export const googleKeys: GoogleKeys = async (fresh) => {
  const now = Date.now();
  if (!fresh && cached && cached.until > now) return cached.keys;
  const res = await fetch(GOOGLE_CERTS, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Google's keys answered ${res.status}`);
  const keys = ((await res.json()) as { keys?: GoogleKey[] }).keys ?? [];
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 3600);
  cached = { keys, until: now + Math.min(maxAge, 86_400) * 1000 };
  return keys;
};

export interface GoogleClaims {
  email: string;
  name?: string;
}

const part = (s: string | undefined): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(Buffer.from(s ?? "", "base64url").toString("utf8")) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** An ID token's email and name when Google signed it for one of `audiences` with that email verified; else why not. */
export async function checkGoogleIdToken(token: string, audiences: ReadonlySet<string>, keys: GoogleKeys, now = Date.now()): Promise<GoogleClaims | string> {
  const [h, p, sig] = token.split(".");
  const header = part(h);
  const claims = part(p);
  if (!header || !claims || !sig) return "not a token";
  if (header["alg"] !== "RS256" || typeof header["kid"] !== "string") return "not signed by Google";
  const kid = header["kid"];
  const key = (await keys(false)).find((k) => k.kid === kid) ?? (await keys(true)).find((k) => k.kid === kid);
  if (!key) return "not signed by Google";
  let signed = false;
  try {
    signed = verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key, format: "jwk" }), Buffer.from(sig, "base64url"));
  } catch {
    signed = false;
  }
  if (!signed) return "not signed by Google";
  if (typeof claims["iss"] !== "string" || !ISSUERS.has(claims["iss"])) return "not Google's";
  if (![claims["aud"]].flat().some((a) => typeof a === "string" && audiences.has(a))) return "for another app";
  const s = now / 1000;
  if (typeof claims["exp"] !== "number" || claims["exp"] + SKEW_S < s) return "expired";
  if (typeof claims["iat"] === "number" && claims["iat"] - SKEW_S > s) return "not valid yet";
  const email = claims["email"];
  if ((claims["email_verified"] !== true && claims["email_verified"] !== "true") || typeof email !== "string" || !email.includes("@")) return "no verified email";
  return { email, ...(typeof claims["name"] === "string" ? { name: claims["name"] } : {}) };
}

/** The clients whose sign-ins link an app here: the one sign-in uses, and the box's own app with its others while it is for sign-in. */
export async function linkAudiences(): Promise<Set<string>> {
  const ids = new Set<string>();
  const signIn = await signInGoogle();
  if (signIn) ids.add(signIn.clientId);
  const own = await googleApp();
  if (own?.signIn) for (const id of [own.clientId, ...own.appClientIds]) ids.add(id);
  return ids;
}

export interface LinkAnswer {
  status: number;
  body: Record<string, unknown>;
}

const refused = (status: number, error: string, description?: string): LinkAnswer => ({ status, body: { error, ...(description ? { error_description: description } : {}) } });

/**
 * `POST /api/link/token`'s form: `grant_type` the JWT bearer grant and
 * `assertion` the ID token. 200 `{ access_token, token_type, expires_in,
 * name, strut }`, as another Stadeum is answered (lib/stadeums.ts): a person
 * token for this box's strut, its name, and its strut's address.
 */
export async function linkToken(form: URLSearchParams, keys: GoogleKeys = googleKeys, now = Date.now()): Promise<LinkAnswer> {
  if (form.get("grant_type") !== JWT_BEARER) return refused(400, "unsupported_grant_type");
  const assertion = form.get("assertion");
  if (!assertion || assertion.length > MAX_TOKEN) return refused(400, "invalid_request");
  const audiences = await linkAudiences();
  if (!audiences.size) return refused(400, "invalid_grant", "no Google sign-in here");
  let claims: GoogleClaims | string;
  try {
    claims = await checkGoogleIdToken(assertion, audiences, keys, now);
  } catch (err) {
    console.warn(`[app-link] Google's keys: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
    return refused(503, "temporarily_unavailable");
  }
  if (typeof claims === "string") return refused(400, "invalid_grant", claims);
  const admitted = await admit(claims.email, claims.name);
  if (!admitted.user) {
    console.warn(`[app-link] not admitted reason=${admitted.reason} email=${maskEmail(claims.email)}`);
    return refused(403, "access_denied", "not invited");
  }
  const user = admitted.user;
  // As at sign-in: never blocks the link; the person's page shows the outcome.
  void ensureDelegation(user).catch((err) => console.warn(`[app-link] delegation for ${maskEmail(user.email)} failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
  let minted: { token: string; exp: number };
  try {
    minted = await mintPersonToken(user.actor, TOKEN_DAYS);
  } catch (err) {
    console.warn(`[app-link] no person token for ${user.actor}: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
    return refused(503, "temporarily_unavailable");
  }
  return {
    status: 200,
    body: { access_token: minted.token, token_type: "Bearer", expires_in: Math.max(1, Math.floor((minted.exp - now) / 1000)), ...wellKnown() },
  };
}
