import { currentUser } from "@/lib/session";
import { isAdmin } from "@/lib/roles";
import { changesHere, secretsNeeded } from "@/lib/packages";
import { listDeploymentSecretNames, listPackages } from "@/lib/strut/client";

/**
 * The slow half of the Packages page: the full `GET /packages` (each
 * package's status) read in the background after the page drew from the
 * light list. Answers the keys each package still needs, and how many of
 * its items are changed here, by package name.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const me = await currentUser();
  if (!me || !isAdmin(me.role)) return Response.json({ error: "forbidden" }, { status: 403 });
  try {
    const [packages, names] = await Promise.all([listPackages(), listDeploymentSecretNames().catch(() => null)]);
    const set = names ? new Set(names) : null;
    return Response.json({
      needs: Object.fromEntries(packages.map((p) => [p.package, secretsNeeded(p, set)])),
      changes: Object.fromEntries(packages.flatMap((p) => (changesHere(p) ? [[p.package, changesHere(p)]] : []))),
    });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
