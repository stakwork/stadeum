import type { NextRequest } from "next/server";

import { goTo, refusal } from "@/lib/connect";
import { env } from "@/lib/env";
import { isAdmin } from "@/lib/roles";
import { currentUser } from "@/lib/session";
import { finishConnect, verifyState } from "@/lib/stadeums";

/**
 * `GET /api/stadeums/callback?code=&state=`: the other Stadeum sends the
 * browser back here after Allow, or with `error` after Cancel. It refuses a
 * state this box didn't sign for this person within the hour, trades the
 * code server to server, puts the token in strut's peer record and keeps
 * the link (lib/stadeums.ts). Then the Account page.
 */
export const dynamic = "force-dynamic";

const WHY = {
  bad: "This link isn’t valid. Connect again.",
  expired: "This link is more than an hour old. Connect again.",
  "someone else": "This link was made for someone else. Sign in as them, or connect again.",
} as const;

export async function GET(req: NextRequest) {
  const user = await currentUser();
  if (!user) return refusal(401, "Sign in, then connect again.");
  const q = req.nextUrl.searchParams;
  const checked = verifyState(q.get("state"), user.actor);
  if (!checked.ok) return refusal(400, WHY[checked.why]);
  const back = `${env.publicUrl()}/me`;
  if (q.get("error")) return goTo(back);
  const code = q.get("code");
  if (!code) return refusal(400, "The other Stadeum sent no code.", back);
  if (!isAdmin(user.role)) return refusal(403, "Only an admin can connect another Stadeum.", back);
  const done = await finishConnect(checked.state, code);
  if (!done.ok) return refusal(done.status, done.message, back);
  return goTo(back);
}
