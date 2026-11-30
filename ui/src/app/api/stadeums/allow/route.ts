import type { NextRequest } from "next/server";

import { fromTheBox, goTo, refusal } from "@/lib/connect";
import { allow, cancelUrl, readAllowAsk } from "@/lib/stadeums";
import { currentUser } from "@/lib/session";

/**
 * `POST /api/stadeums/allow?<the ask>`: the Allow page's button
 * (`/allow`). Taken only from this box's own origin, for the person signed
 * in, and only an admin's. It checks the ask again, makes the grant and its
 * one-use code, and sends the browser back to the asking box with it
 * (lib/stadeums.ts).
 */
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!fromTheBox(req.headers.get("origin"))) return refusal(403, "Allow it from this site.");
  const user = await currentUser();
  if (!user) return refusal(401, "Sign in, then try again.");
  const ask = readAllowAsk(req.nextUrl.searchParams);
  if (!ask) return refusal(400, "This link isn’t valid.");
  const to = await allow(user, ask);
  if (!to) return refusal(403, "Only an admin can allow this.", cancelUrl(ask));
  return goTo(to, 303);
}
