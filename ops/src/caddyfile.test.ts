import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const caddyfile = readFileSync(new URL("../../stack/caddy/Caddyfile", import.meta.url), "utf8");

describe("the Caddyfile", () => {
  it("holds a request while its service is down, on every proxy to a stack service", () => {
    expect(caddyfile).toMatch(/\(hold_while_down\) \{\s*lb_try_duration \{\$HOLD_WHILE_DOWN:2m\}\s*lb_try_interval 500ms\s*\}/);
    const proxies = [...caddyfile.matchAll(/reverse_proxy [\w-]+:\d+( \{[^}]*\})?/g)];
    expect(proxies.length).toBeGreaterThan(0);
    for (const [proxy] of proxies) expect(proxy, proxy).toContain("import hold_while_down");
  });
});
