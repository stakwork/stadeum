import type { NextRequest } from "next/server";

import { revoke } from "@/lib/stadeums";

/**
 * `POST /api/stadeums/revoke { token, client_id }`, a form: another
 * Stadeum removed its link to this one, so the grant behind it goes
 * (lib/stadeums.ts). Always 200, as OAuth's revocation answers.
 */
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await revoke(new URLSearchParams(await req.text().catch(() => "")));
  return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
}
