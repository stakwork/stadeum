import { NextResponse, type NextRequest } from "next/server";

import { PATH_HEADER } from "@/lib/next-path";
import { installLinkHref, parseInstallLink } from "@/lib/packages";

/**
 * Hands each page the address it was asked for, so a sign-in it sends a
 * person to comes back there (`lib/next-path.ts`). It sets the header
 * itself, whatever a request carried.
 *
 * And it sends the store's Install link on to Packages, which reads it. The
 * link names only the address a visitor saved, so with the box's address
 * alone it asks for the home page (`/?install=<publisher/name>&…`). Sent on
 * here, before any page, so a person who signs in on the way comes back to
 * Packages as well. It decides nothing else.
 */
export function middleware(req: NextRequest) {
  if (req.nextUrl.pathname === "/") {
    const link = parseInstallLink(req.nextUrl.searchParams);
    if (link) return NextResponse.redirect(new URL(installLinkHref(link), req.nextUrl));
  }
  const headers = new Headers(req.headers);
  headers.set(PATH_HEADER, `${req.nextUrl.pathname}${req.nextUrl.search}`);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ["/((?!api/|_next/|signin|icon\\.svg|icon\\.png|apple-icon\\.png|opengraph-image\\.png|twitter-image\\.png|favicon\\.ico).*)"] };
