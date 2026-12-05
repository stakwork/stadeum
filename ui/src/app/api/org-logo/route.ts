import { NextResponse } from "next/server";

import { orgLogo } from "@/lib/org-logo";

export const dynamic = "force-dynamic";

const DATA_URL = /^data:(image\/[a-z+.-]+);base64,(.+)$/i;

/** The org's logo as an image (for the favicon): its upload's bytes, a redirect to its https URL, or 404 for the default mark. */
export async function GET() {
  const logo = await orgLogo().catch(() => null);
  if (!logo) return new NextResponse(null, { status: 404 });
  const match = DATA_URL.exec(logo);
  if (!match) return NextResponse.redirect(logo, 307);
  return new NextResponse(Buffer.from(match[2]!, "base64"), {
    headers: { "content-type": match[1]!, "cache-control": "no-cache" },
  });
}
