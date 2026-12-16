import { goTo } from "@/lib/connect";
import { env } from "@/lib/env";
import { pluginClient } from "@/lib/mothership/admin-credentials";
import { signInHref } from "@/lib/next-path";
import { isAdmin } from "@/lib/roles";
import { currentUser } from "@/lib/session";

/**
 * `GET /mothership`, the Models pages' Mothership link: the gateway's own
 * dashboard, for an admin, signed in. stadeum-ui asks the gateway on the
 * box's network for a one-use ticket (30 s) and sends the admin to the
 * dashboard at `mothership.HOST` with it; the dashboard trades it for its
 * session and takes it off the address. Its password never reaches a
 * browser, and its sign-in with one is not routed there (the Caddyfile).
 *
 * A plain link opened in a new tab, never `next/link`: a prefetch would
 * ask for a ticket each time the page drew the link.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await currentUser();
  if (!user) return goTo(`${env.publicUrl()}${signInHref("/mothership")}`, 303);
  if (!isAdmin(user.role)) return goTo(`${env.publicUrl()}/`, 303);
  let ticket: string;
  try {
    ticket = await pluginClient().mintDashboardTicket();
  } catch (err) {
    console.warn(`[mothership] no dashboard ticket: ${err instanceof Error ? err.message : String(err)}`);
    return new Response("Mothership isn't answering. Try again in a minute.", {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return goTo(`${env.mothershipUrl()}/_plugin/ui/?ticket=${encodeURIComponent(ticket)}`, 303);
}
