import NextAuth, { CredentialsSignin, type NextAuthConfig } from "next-auth";
import type { Provider } from "next-auth/providers";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";

import { env } from "@/lib/env";
import { signedInWithIt, signInGoogle, tryingHere, type SignInGoogle } from "@/lib/google-app";
import { checkPassword } from "@/lib/password";
import { redeemPeelTicket } from "@/lib/peel";
import { bounceOptions } from "@/lib/signin-bounce";
import { checkSignIn } from "@/lib/signin-check";
import { maskEmail } from "@/lib/signin-message";
import { googleThrough } from "@/lib/signin-service";

/**
 * Sign-in: Microsoft Entra ID and Google when configured, an email and the
 * password its person chose through an admin's link (lib/password.ts), plus
 * an email-only login when STADEUM_DEV_LOGIN=1. JWT sessions; the session
 * carries the email (and optional profile picture URL), and role/membership
 * are read fresh from the DB on every request (lib/session.ts), so a removal
 * takes effect at once.
 *
 * The config is made for each request: Google's app is the box's own when an
 * admin set one and signed in with it, which the database says
 * (lib/google-app.ts), else the host's from `.env`, whose secret a host's
 * connect service can hold (lib/signin-service.ts).
 */

declare module "next-auth" {
  interface User {
    /** Signed in by a Peel key linked in strut alone (lib/peel.ts): a member's session, which ends if they become an admin (lib/session.ts). */
    byLink?: boolean;
  }
}

/** Past the attempt limit. Its code reaches the sign-in page, which says to wait (lib/signin-message.ts). */
export class TooManyAttempts extends CredentialsSignin {
  code = "too-many";
}

/** Only an address that reads as one is logged, masked: this one is typed by anyone. */
const loggable = (email: unknown) => (typeof email === "string" && /^[^@\s]{1,64}@[^@\s]{1,255}$/.test(email) ? maskEmail(email) : "unreadable");

/** The providers, with the Google app `signInGoogle` chose (lib/google-app.ts). */
export function providers(google?: SignInGoogle): Provider[] {
  const list: Provider[] = [];
  const entra = env.entra();
  if (entra) list.push(MicrosoftEntraID({ ...entra, ...bounceOptions() }));
  if (google?.service) list.push(googleThrough(google.service, google.clientId));
  else if (google) {
    const { clientId, clientSecret, redirectProxyUrl } = google;
    list.push(Google({ clientId, clientSecret, ...(redirectProxyUrl ? { redirectProxyUrl } : {}), authorization: { params: { prompt: "select_account" } } }));
  }
  list.push(
    Credentials({
      id: "peel",
      name: "Peel",
      credentials: { ticket: { label: "Ticket", type: "text" } },
      authorize: async (creds) => {
        const user = await redeemPeelTicket(creds?.ticket);
        if (!user) return null;
        return { id: user.id, email: user.email, name: user.name, byLink: user.byLink };
      },
    }),
  );
  list.push(
    Credentials({
      id: "password",
      name: "Password",
      credentials: { email: { label: "Email", type: "email" }, password: { label: "Password", type: "password" } },
      authorize: async (creds) => {
        const checked = await checkPassword(creds?.email, creds?.password);
        if (checked.ok) return { id: checked.user.id, email: checked.user.email, name: checked.user.name };
        console.warn(`[signin] rejected provider=password reason=${checked.reason} email=${loggable(creds?.email)}`);
        if (checked.reason === "too-many") throw new TooManyAttempts();
        return null;
      },
    }),
  );
  if (env.devLogin()) {
    list.push(
      Credentials({
        id: "dev",
        name: "Development",
        credentials: { email: { label: "Email", type: "email" } },
        authorize: (creds) => {
          const email = typeof creds?.email === "string" ? creds.email.trim() : "";
          return email ? { id: email, email, name: email.split("@")[0] } : null;
        },
      }),
    );
  }
  return list;
}

/**
 * The addresses in Microsoft's token that may stand for the person. With an
 * issuer that names one tenant, they are that organization's own; it may
 * only give `preferred_username`. Any other issuer (`organizations`,
 * `common`, none set) takes every tenant's people: then only `email` counts,
 * and only with `xms_edov`, Microsoft's word that its domain's owner is
 * verified, sent as `true` or "1" (docs/stack-spec.md, "Sign-in with
 * Microsoft").
 */
function microsoftEmails(profile: Record<string, unknown> | undefined): unknown[] {
  if (profile?.iss && profile.iss === env.entra()?.issuer) return [profile.email, profile.preferred_username, profile.upn];
  const verified = profile?.xms_edov;
  if (verified === true || verified === "1" || verified === "true") return [profile?.email];
  console.warn(`[signin] microsoft-entra-id: email not verified (xms_edov ${verified === undefined ? "missing" : "false"}, issuer not one tenant's)`);
  return [];
}

/** The provider's verified email. */
function emailFrom(
  user: { email?: string | null },
  profile: Record<string, unknown> | undefined,
  provider: string | undefined,
): string | null {
  if (provider === "google" && profile && profile.email_verified !== true) return null;
  const candidates = provider === "microsoft-entra-id" ? microsoftEmails(profile) : [user.email, profile?.email];
  return candidates.find((c): c is string => typeof c === "string" && c.includes("@")) ?? null;
}

const isHttpsUrl = (v: unknown): v is string => typeof v === "string" && /^https:\/\//.test(v);

/** Auth.js's config, with the Google app `signInGoogle` chose for this request. */
export const authConfig = (google?: SignInGoogle): NextAuthConfig => ({
  providers: providers(google),
  session: { strategy: "jwt" },
  pages: { signIn: "/signin", error: "/signin" },
  trustHost: true,
  logger: {
    // A wrong password is the person's mistake, logged above in one line. Anything else keeps its stack.
    error(error) {
      if (!(error instanceof CredentialsSignin)) console.error("[auth]", error);
    },
  },
  callbacks: {
    async signIn({ user, account, profile }) {
      if (account?.provider === "peel") return !!user.id;
      const email = emailFrom(user, profile as Record<string, unknown> | undefined, account?.provider);
      const admitted = await checkSignIn(user, email, account?.provider);
      // An admin trying the box's own Google app got in with it: everyone signs in with it now.
      if (admitted === true && google?.trying && account?.provider === "google" && user.email) await signedInWithIt(user.email);
      return admitted;
    },
    jwt({ token, user, profile }) {
      if (user) {
        if (user.id) token.userId = user.id;
        if (user.email) token.email = user.email.toLowerCase();
        else delete token.email;
        if (user.byLink) token.byLink = true;
        else delete token.byLink;
        // The provider's profile picture (Google's `picture`), kept on the token so the avatar can show it.
        // Auth.js pre-populates `token.picture = user.image`, so strip non-https values (e.g. Entra data URIs).
        const picture = user.image ?? (profile as { picture?: unknown } | undefined)?.picture;
        if (isHttpsUrl(picture)) token.picture = picture;
        else delete token.picture;
      }
      return token;
    },
    session({ session, token }) {
      if (typeof token.userId === "string") session.user.id = token.userId;
      if (typeof token.email === "string") session.user.email = token.email;
      session.user.byLink = token.byLink === true;
      session.user.image = isHttpsUrl(token.picture) ? token.picture : null;
      return session;
    },
  },
});

export const { handlers, auth, signIn, signOut } = NextAuth(async () => authConfig(await signInGoogle(await tryingHere())));

/** What the sign-in page offers, read as `providers()` is. */
export const signInOptions = async () => ({
  microsoft: !!env.entra(),
  google: !!(await signInGoogle()),
  peel: !!env.authSecret(),
  dev: env.devLogin(),
});
