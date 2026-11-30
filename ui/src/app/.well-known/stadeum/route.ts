import { wellKnown } from "@/lib/stadeums";

/**
 * `GET /.well-known/stadeum`: `{ name, strut }`, this box's name (already on
 * its sign-in page) and its strut's public URL. Another Stadeum reads it to
 * check an address is a Stadeum before sending anyone here
 * (lib/stadeums.ts). Public.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(wellKnown(), { headers: { "cache-control": "no-store" } });
}
