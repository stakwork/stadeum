import type { NextRequest } from "next/server";

import { linkToken } from "@/lib/app-link";

/**
 * `POST /api/link/token`: an app trades the Google ID token it holds for the
 * person's link to this box's strut (lib/app-link.ts). A form, as OAuth's
 * token URL takes one; JSON back, never cached. Public: the ID token is the
 * credential.
 */
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const form = new URLSearchParams(await req.text().catch(() => ""));
  const { status, body } = await linkToken(form);
  return Response.json(body, { status, headers: { "cache-control": "no-store", pragma: "no-cache" } });
}
