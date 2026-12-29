import { NextResponse } from "next/server";

import { orgLogo } from "@/lib/org-logo";

export const dynamic = "force-dynamic";

const DATA_URL = /^data:(image\/[a-z+.-]+);base64,(.+)$/i;

/**
 * An SVG is a document as well as a picture. Sandboxed with nothing allowed
 * but its own styles, it is a picture alone, opened by its address too; in
 * an `<img>` or as the favicon it draws as before.
 */
const PICTURE_ONLY = {
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
  "x-content-type-options": "nosniff",
};

/** The org's logo as an image (for the favicon): its upload's bytes, a redirect to its https URL, or 404 for the default mark. */
export async function GET() {
  const logo = await orgLogo().catch(() => null);
  if (!logo) return new NextResponse(null, { status: 404 });
  const match = DATA_URL.exec(logo);
  if (!match) return NextResponse.redirect(logo, 307);
  return new NextResponse(Buffer.from(match[2]!, "base64"), {
    headers: { "content-type": match[1]!, "cache-control": "no-cache", ...PICTURE_ONLY },
  });
}
