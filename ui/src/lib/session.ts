import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { User } from "@prisma/client";

import { auth } from "@/auth";
import { db } from "@/lib/db";
import { PATH_HEADER, signInHref } from "@/lib/next-path";
import { isAdmin } from "@/lib/roles";
import { listAccounts, validHttpsUrl, validPeelPhotoUrl } from "@/lib/strut/client";

async function findSessionUser(session: { user?: { id?: string | null; email?: string | null } } | null): Promise<User | null> {
  const id = session?.user?.id;
  if (id) {
    const byId = await db.user.findUnique({ where: { id } });
    if (byId) return byId;
  }
  const email = session?.user?.email;
  return email ? db.user.findUnique({ where: { email } }) : null;
}

async function authenticate(): Promise<{ user: User; providerImage: string | null }> {
  const session = await auth();
  const user = await findSessionUser(session);
  if (!user) redirect(signInHref(await askedFor()));
  return { user, providerImage: session?.user?.image ?? null };
}

/**
 * Resolves the member's profile picture URL: a synced Peel `photoUrl` from
 * Strut (HTTPS on an allowed host) takes precedence over the OAuth provider's
 * `session.user.image` (general HTTPS), falling back to `providerImage` (or
 * `null` for initials) when no allowed Peel photo is set or if Strut is
 * unavailable. Non-HTTPS URLs are ignored.
 */
export async function resolveMemberAvatar(actor: string, providerImage?: string | null): Promise<string | null> {
  const fallback = validHttpsUrl(providerImage) ?? null;
  try {
    const accounts = await listAccounts(actor);
    if (Array.isArray(accounts)) {
      const peelPhoto = accounts.find((a) => a.kind === "sphinx" && validPeelPhotoUrl(a.photoUrl))?.photoUrl;
      const valid = validPeelPhotoUrl(peelPhoto);
      if (valid) return valid;
    }
  } catch {
    // Strut unavailable: fall back to the provider photo or initials.
  }
  return fallback;
}

/** The signed-in person, fresh from the DB, with their resolved avatar URL (synced Peel photo first, then provider photo); redirects to /signin when signed out. */
export async function requireSession(): Promise<{ user: User; image: string | null }> {
  const { user, providerImage } = await authenticate();
  const image = await resolveMemberAvatar(user.actor, providerImage);
  return { user, image };
}

/** The signed-in person, fresh from the DB, or a redirect to /signin, which comes back to this page. */
export async function requireUser(): Promise<User> {
  return (await authenticate()).user;
}

/** The page this request is for, as the middleware saw it; null outside a page's request (a test, an action). */
async function askedFor(): Promise<string | null> {
  try {
    return (await headers()).get(PATH_HEADER);
  } catch {
    return null;
  }
}

export async function currentUser(): Promise<User | null> {
  const session = await auth();
  return findSessionUser(session);
}

/** An admin; anyone else is sent home. */
export async function requireAdmin(): Promise<User> {
  const user = await requireUser();
  if (!isAdmin(user.role)) redirect("/");
  return user;
}
