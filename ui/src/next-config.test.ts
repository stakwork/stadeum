import { unstable_getResponseFromNextConfig as answer } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";

import nextConfig from "../next.config";

/** The headers next.config.ts puts on a path, matched as Next matches them. */
const headersOn = async (path: string) => (await answer({ url: `https://acme.example.com${path}`, nextConfig })).headers;

describe("what every page is served with", () => {
  it.each(["/", "/signin", "/password", "/members", "/apps/strut/jamie", "/connect/github", "/allow", "/not-a-page"])("lets nothing frame %s", async (path) => {
    const headers = await headersOn(path);
    expect(headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(headers.get("x-frame-options")).toBe("DENY");
  });

  // Next puts its own over a route's header of the same name, and the logo's
  // policy is what keeps an uploaded SVG a picture (api/org-logo/route.ts).
  it("leaves the org's logo the policy its route sets", async () => {
    expect((await headersOn("/api/org-logo")).get("content-security-policy")).toBeNull();
  });
});
