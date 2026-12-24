import { NextResponse } from "next/server";

import { signInOrigin, verifyPeelChallenge } from "@/lib/peel";

export async function POST(req: Request) {
  const raw = await req.json().catch(() => null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return NextResponse.json(
      { error: "invalid_body", message: "Expected JSON { challenge, key, sig, name?, address?, follows? }." },
      { status: 400 },
    );
  }
  const body = raw as Record<string, unknown>;
  const expectedHost = new URL(signInOrigin(req)).hostname;
  const result = await verifyPeelChallenge({
    challenge: body.challenge,
    key: body.key,
    sig: body.sig,
    name: body.name,
    address: body.address,
    follows: body.follows,
    expectedHost,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, message: result.message },
      { status: result.status, headers: { "cache-control": "no-store" } },
    );
  }
  return NextResponse.json({ ok: true, ticket: result.ticket, next: result.next }, { headers: { "cache-control": "no-store" } });
}
