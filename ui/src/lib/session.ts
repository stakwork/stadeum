import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { User } from "@prisma/client";

import { auth } from "@/auth";
import { db } from "@/lib/db";
import { PATH_HEADER, signInHref } from "@/lib/next-path";
import { isAdmin } from "@/lib/roles";

async function findSessionUser(session: { user?: { id?: string | null; email?: string | null; byLink?: boolean } } | null): Promise<User | null> {
  const id = session?.user?.id;
  const email = session?.user?.email;
  const user = (id && (await db.user.findUnique({ where: { id } }))) || (email ? await db.user.findUnique({ where: { email } }) : null);
  // An admin's Peel key is one kept here: a session opened by strut's link alone ends once its person is one.
  return user && session?.user?.byLink && isAdmin(user.role) ? null : user;
}

/**
 * The signed-in person, fresh from the DB, with their provider avatar URL if
 * any, and whether strut's link alone signed them in (lib/peel.ts); redirects
 * to /signin when signed out.
 */
export async function requireSession(): Promise<{ user: User; image: string | null; byLink: boolean }> {
  const session = await auth();
  const user = await findSessionUser(session);
  if (!user) redirect(signInHref(await askedFor()));
  return { user, image: session?.user?.image ?? null, byLink: !!session?.user?.byLink };
}

/** The signed-in person, fresh from the DB, or a redirect to /signin, which comes back to this page. */
export async function requireUser(): Promise<User> {
  return (await requireSession()).user;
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
