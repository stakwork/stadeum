import type { NextRequest } from "next/server";

import { token } from "@/lib/stadeums";

/**
 * `POST /api/stadeums/token`: another Stadeum, server to server, trading
 * the code its admin was given at Allow, or renewing what it was given
 * (lib/stadeums.ts, `token`). A form, as OAuth's token URL takes one;
 * JSON back, never cached. Public: the code with its verifier, or the
 * renewal credential, is the credential.
 */
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const form = new URLSearchParams(await req.text().catch(() => ""));
  const { status, body } = await token(form);
  return Response.json(body, { status, headers: { "cache-control": "no-store", pragma: "no-cache" } });
}
