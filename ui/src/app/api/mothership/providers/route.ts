import { hasProvidersToken } from "@/lib/deployment-key";
import { addProviderFor, addProviderRefusal, addProviderRequest } from "@/lib/models/add-provider";

/**
 * Add a model provider for strut (lib/models/add-provider.ts): strut calls
 * it on the box's network with STRUT_MOTHERSHIP_PROVIDERS_TOKEN and the
 * actor of the admin who approved it; Caddy's public site answers
 * /api/mothership/* with 404.
 *
 *   POST { name, address, key, allow?, prices? } → 201 { provider, working, reason?, allowed }
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(req: Request) {
  if (!hasProvidersToken(req.headers.get("authorization"))) return Response.json({ error: "unauthorized" }, { status: 401 });
  const actor = req.headers.get("x-strut-actor")?.trim();
  if (!actor) return Response.json({ error: "x-strut-actor: the admin who approved it" }, { status: 400 });
  const parsed = addProviderRequest.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    // Where and zod's message: never the value it read, which may be the key.
    const issue = parsed.error.issues[0];
    const at = issue?.path.join(".");
    const error = !issue ? "bad request" : at && !issue.message.startsWith(`${String(issue.path[0])}:`) ? `${at}: ${issue.message}` : issue.message;
    return Response.json({ error }, { status: 400 });
  }
  try {
    return Response.json(await addProviderFor(actor, parsed.data), { status: 201, headers: NO_STORE });
  } catch (err) {
    return addProviderRefusal(err);
  }
}
