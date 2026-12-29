import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // No page is ever framed: a framed copy would invite a click the person
  // didn't mean. Stadeum frames strut's apps, and nothing frames stadeum:
  // strut sends a visitor to sign in here from a page of its own, never
  // from a frame. What is set here replaces a route's own header of that
  // name, so the org's logo, whose policy is stricter, is left out.
  async headers() {
    return [
      {
        source: "/((?!api/org-logo$).*)",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default config;
