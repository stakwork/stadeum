import { goTo } from "@/lib/connect";
import { env } from "@/lib/env";
import { ensureDelegation } from "@/lib/mothership/delegation";
import { signInHref } from "@/lib/next-path";
import { currentUser } from "@/lib/session";
import { strutPageUrl } from "@/lib/strut/client";

/**
 * `GET /strut?next=<path>`: strut's own UI, opened as a page, signed in.
 * Strut sends a person here who opened `strut.HOST` directly with no
 * session (its `STRUT_SIGN_IN_URL`); they go back to the address they asked
 * for with a one-use ticket. Strut decides what their role opens.
 *
 * Never link here with `next/link`: a prefetch would spend a ticket.
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const next = new URL(req.url).searchParams.get("next") ?? "/";
  const user = await currentUser();
  if (!user) return goTo(`${env.publicUrl()}${signInHref(`/strut?${new URLSearchParams({ next })}`)}`, 303);
  // As a framed app does (`openApp`): renews past half-life, never throws.
  await ensureDelegation(user);
  try {
    return goTo(await strutPageUrl(user, next), 303);
  } catch (err) {
    console.warn(`[strut] no sign-in ticket: ${err instanceof Error ? err.message : String(err)}`);
    return new Response("Strut isn't answering. Try again in a minute.", {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
}
