import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ path: "/models" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path }));

const { SettingsSwitcher } = await import("./settings-switcher");
const { settingsPage } = await import("./settings-nav");

describe("the Models pages' switcher", () => {
  it("opens Mothership in a new tab as a plain link, beside Models and Spending", () => {
    for (const path of ["/models", "/spending"]) {
      nav.path = path;
      const html = renderToStaticMarkup(<SettingsSwitcher />);
      expect(html, path).toContain('href="/models"');
      expect(html, path).toContain('href="/spending"');
      expect(html, path).toMatch(/<a href="\/mothership" target="_blank" rel="noopener"[^>]*>Mothership<span aria-hidden="true"[^>]*>↗<\/span><\/a>/);
    }
  });

  it("never counts Mothership as one of stadeum's pages", () => {
    expect(settingsPage("/mothership")).toBeUndefined();
    expect(settingsPage("/spending")).toBe("/spending");
  });
});
