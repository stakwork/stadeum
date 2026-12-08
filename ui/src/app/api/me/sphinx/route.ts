import { currentUser } from "@/lib/session";
import { listAccounts } from "@/lib/strut/client";

/**
 * `GET /api/me/sphinx`: the Sphinx accounts linked to the person signed in,
 * newest first, read from strut as them (strut specs/API.md §13.6). Link
 * Peel on /me reads it while its challenge waits, to see the link Peel made.
 * It only reads: /me's server actions make and remove links.
 */
export const dynamic = "force-dynamic";

const answer = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function GET() {
  const user = await currentUser();
  if (!user) return answer({ error: "sign in first" }, 401);
  try {
    const links = await listAccounts(user.actor);
    if (links === "unsupported") return answer({ error: "this strut links no accounts" }, 404);
    return answer({ links: links.filter((l) => l.kind === "sphinx") });
  } catch (err) {
    console.warn(`[sphinx] strut did not list the links of ${user.actor}: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
    return answer({ error: "strut isn’t answering" }, 503);
  }
}
