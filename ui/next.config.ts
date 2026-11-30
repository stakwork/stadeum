import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // The connect seam's confirm page and the Allow page are never framed: a
  // framed copy would invite a click the person didn't mean
  // (lib/connect.ts, lib/stadeums.ts).
  async headers() {
    const unframed = [
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
      { key: "X-Frame-Options", value: "DENY" },
    ];
    return [
      { source: "/connect/:path*", headers: unframed },
      { source: "/allow", headers: unframed },
    ];
  },
};

export default config;
