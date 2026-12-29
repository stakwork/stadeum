import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import { dataUrl, setOrgLogo } from "@/lib/org-logo";
import { GET } from "./route";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><style>circle{fill:red}</style><circle cx="4" cy="4" r="4"/></svg>';

beforeEach(() => db.org.deleteMany());
afterAll(() => db.$disconnect());

describe("GET /api/org-logo", () => {
  it.each([
    ["image/svg+xml", new TextEncoder().encode(SVG)],
    ["image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
  ])("serves an upload (%s) as a picture alone: its own type, sandboxed", async (type, bytes) => {
    await setOrgLogo(dataUrl(type, bytes));
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(type);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    const csp = res.headers.get("content-security-policy")!.split(";").map((d) => d.trim());
    expect(csp).toContain("default-src 'none'");
    // No allow-scripts, no allow-same-origin: nothing is allowed back in.
    expect(csp).toContain("sandbox");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp.some((d) => d.startsWith("script-src"))).toBe(false);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("sends a logo kept as an address there, and is a 404 without one", async () => {
    await setOrgLogo("https://acme.test/logo.svg");
    const res = await GET();
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://acme.test/logo.svg");
    await setOrgLogo(null);
    expect((await GET()).status).toBe(404);
  });
});
