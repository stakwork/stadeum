import { hasDeploymentKey } from "@/lib/deployment-key";
import { askedUpdate, request } from "@/lib/ops/store";

/**
 * Update now from the command line (`ops update`): asked of the loop that
 * runs, as the Updates page asks it, never done beside it; then read back
 * until it ends, with what came of it (ui/src/lib/ops/contract.ts). The
 * deployment key only, and never through Caddy, as the other ops routes.
 */
export const dynamic = "force-dynamic";

const unauthorized = () => Response.json({ error: "unauthorized" }, { status: 401 });

/** The open Update now, or a new one: its id. */
export async function POST(req: Request) {
  if (!hasDeploymentKey(req.headers.get("authorization"))) return unauthorized();
  return Response.json({ id: await request("update") }, { status: 201 });
}

/** Where an Update now stands: waiting, worked on, or what came of it. */
export async function GET(req: Request) {
  if (!hasDeploymentKey(req.headers.get("authorization"))) return unauthorized();
  const id = new URL(req.url).searchParams.get("id");
  const asked = id ? await askedUpdate(id) : null;
  if (!asked) return Response.json({ error: "no such update" }, { status: 404 });
  return Response.json(asked, { headers: { "Cache-Control": "no-store" } });
}
