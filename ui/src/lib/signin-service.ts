import { createHash } from "node:crypto";

import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { AuthError, customFetch } from "next-auth";
import type { OAuthConfig } from "next-auth/providers";

/**
 * Google sign-in through a host's connect service (docs/stack-spec.md,
 * "Google sign-in through a host's service"): the service holds the Google client's
 * secret in this box's place. It sends the person to Google, sends them back
 * here with a code that only this box can trade, and answers the trade with
 * Google's ID token alone.
 *
 * The token is checked here, against Google's own keys: the service's word
 * for who signed in is never enough. It must be for this Google client and
 * for the sign-in this box began: its nonce is that sign-in's PKCE challenge,
 * whose verifier is in this box's own cookie, in the person's browser.
 *
 * Used when `.env` has a Google client with no secret, and a connect service.
 */

/** The service, and this box's client there. */
export interface Service {
  url: string;
  id: string;
  secret: string;
}

/** Google's own paths, at the service. A host can look for this one in the image, to see that its boxes sign in this way. */
const AUTHORIZE = "/signin/o/oauth2/v2/auth";
const TOKEN = "/signin/token";

const ISSUER = "https://accounts.google.com";
const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

/** The service didn't answer: passing, and not the settings' fault. Auth.js keeps this type's name for the sign-in page, and calls most others "Configuration". */
export class NoAnswer extends AuthError {
  static type = "OAuthCallbackError";
}

/** Who Google says signed in, from its ID token; throws when the token isn't Google's, for `clientId`, current, and for the sign-in whose PKCE verifier is `verifier`. */
async function whoSignedIn(idToken: unknown, clientId: string, verifier: string | null): Promise<JWTPayload> {
  if (typeof idToken !== "string" || !verifier) throw new Error("no Google ID token");
  const { payload } = await jwtVerify(idToken, googleKeys, {
    algorithms: ["RS256"],
    issuer: ISSUER,
    audience: clientId,
    requiredClaims: ["sub", "iat", "exp"],
    clockTolerance: 30,
  }).catch((err: Error) => {
    // Its message says what is wrong; the error itself holds the token's claims, which aren't for the log.
    throw new Error(`Google's ID token is refused: ${err.message}`);
  });
  if (payload.nonce !== createHash("sha256").update(verifier).digest("base64url")) throw new Error("Google's ID token is refused: it is for another sign-in");
  return payload;
}

/** The person as Google's own provider gives them, so they are who they were before. */
const profile = (who: JWTPayload) => {
  const { sub, name, email, picture } = who as { sub: string; name?: string; email?: string; picture?: string };
  return { id: sub, name, email, image: picture };
};

/**
 * Auth.js's `google` provider, at the service. An `oauth` one, not `oidc`:
 * Auth.js would hold the token to this box's id at the service, and trust its
 * signature unread.
 */
export function googleThrough(service: Service, clientId: string): OAuthConfig<JWTPayload> {
  return {
    id: "google",
    name: "Google",
    type: "oauth",
    issuer: ISSUER,
    clientId: service.id,
    clientSecret: service.secret,
    client: { token_endpoint_auth_method: "client_secret_post" },
    checks: ["pkce", "state"],
    authorization: { url: `${service.url}${AUTHORIZE}`, params: { scope: "openid email profile" } },
    token: `${service.url}${TOKEN}`,
    /** The trade, the one request Auth.js makes here: what it gets back is who signed in, checked. */
    [customFetch]: async (url: RequestInfo | URL, init?: RequestInit) => {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }).catch((err: Error) => {
        throw new NoAnswer(`the connect service: ${err.message}`);
      });
      if (res.status === 429 || res.status >= 500) throw new NoAnswer(`the connect service: ${res.status}`);
      if (!res.ok) return res;
      const { id_token } = (await res.json()) as { id_token?: unknown };
      const who = await whoSignedIn(id_token, clientId, new URLSearchParams(init?.body as URLSearchParams).get("code_verifier"));
      // Auth.js asks for an access token: there is none.
      return Response.json({ access_token: "none", token_type: "bearer", who });
    },
    userinfo: { request: ({ tokens }: { tokens: { who: JWTPayload } }) => tokens.who },
    profile,
  };
}
