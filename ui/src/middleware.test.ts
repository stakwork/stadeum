import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { PATH_HEADER } from "@/lib/next-path";
import { STAKWORK_INDEX_KEY, STAKWORK_INDEX_URL } from "@/test/strut-packages";

import { middleware } from "./middleware";

const BOX = "https://acme.example.com";
const ask = (path: string, headers: Record<string, string> = {}) => middleware(new NextRequest(`${BOX}${path}`, { headers }));

describe("the middleware and the store's Install link", () => {
  it("sends a link that asks for the home page on to Packages, whole, on this box", () => {
    const query = `install=stadeum%2Fgmail&index=${STAKWORK_INDEX_KEY}&index_url=${encodeURIComponent(STAKWORK_INDEX_URL)}`;
    const res = ask(`/?${query}`);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${BOX}/packages?${query}`);
    expect(ask("/?install=stadeum%2Fgmail").headers.get("location")).toBe(`${BOX}/packages?install=stadeum%2Fgmail`);
  });

  it("leaves every other request alone: the home page, an install that names no package, the link already on Packages", () => {
    for (const path of ["/", "/?install=1", "/?install=..%2Fpackages", "/packages?install=stadeum%2Fgmail", "/apps?install=stadeum%2Fgmail"]) {
      const res = ask(path);
      expect(res.headers.get("location"), path).toBeNull();
      expect(res.status, path).toBe(200);
    }
  });

  it("hands a page the address it was asked for, whatever the request said it was", () => {
    const res = ask("/packages?install=stadeum%2Fgmail", { [PATH_HEADER]: "/elsewhere" });
    expect(res.headers.get(`x-middleware-request-${PATH_HEADER}`)).toBe("/packages?install=stadeum%2Fgmail");
  });
});
