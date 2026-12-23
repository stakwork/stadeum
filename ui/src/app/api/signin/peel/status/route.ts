import { NextResponse } from "next/server";

import { pollPeelChallenge } from "@/lib/peel";

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("token")?.trim();
  if (!token) {
    return NextResponse.json({ error: "missing_token" }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  return NextResponse.json(pollPeelChallenge(token), { headers: { "cache-control": "no-store" } });
}
