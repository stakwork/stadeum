import { NextResponse } from "next/server";

import { mintPeelChallenge, signInOrigin } from "@/lib/peel";

export async function POST(req: Request) {
  const offer = mintPeelChallenge(signInOrigin(req));
  if (!offer) {
    return NextResponse.json({ error: "no_secret", message: "Sign-in isn't configured correctly." }, { status: 503 });
  }
  return NextResponse.json(offer, { headers: { "cache-control": "no-store" } });
}
