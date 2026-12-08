import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const box = vi.hoisted(() => ({
  options: { microsoft: false, google: false, dev: false },
  passwords: false,
}));
// next-auth's entry imports next/server, which vitest's node env cannot resolve; the page needs only its error classes.
vi.mock("next-auth", () => ({ AuthError: class extends Error {}, CredentialsSignin: class extends Error {} }));
vi.mock("@/auth", () => ({ signIn: vi.fn(), signInOptions: async () => box.options }));
vi.mock("@/lib/password", () => ({ passwordsInUse: async () => box.passwords }));
vi.mock("@/lib/session", () => ({ currentUser: async () => null }));

const { default: SignInPage } = await import("./page");

beforeEach(() => {
  box.options = { microsoft: false, google: false, dev: false };
  box.passwords = false;
});

async function page(): Promise<string> {
  return renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve({}) }));
}

/** The button whose text includes `label`, from its opening tag to its end. */
function button(html: string, label: string): string | undefined {
  return html
    .split("<button")
    .slice(1)
    .map((rest) => `<button${rest.slice(0, rest.indexOf("</button>"))}`)
    .find((b) => b.includes(label));
}

const dark = (b: string | undefined) => /^<button[^>]*data-ink-button/.test(b ?? "");

describe("the sign-in page", () => {
  it("offers only the providers set up here, the first one dark", async () => {
    box.options = { microsoft: false, google: true, dev: false };
    const html = await page();
    expect(html).not.toContain("Microsoft");
    expect(dark(button(html, "Continue with Google"))).toBe(true);
  });

  it("puts Microsoft first when both are set up, each with its mark", async () => {
    box.options = { microsoft: true, google: true, dev: false };
    const html = await page();
    const microsoft = button(html, "Continue with Microsoft");
    const google = button(html, "Continue with Google");
    expect(html.indexOf("Continue with Microsoft")).toBeLessThan(html.indexOf("Continue with Google"));
    expect(dark(microsoft)).toBe(true);
    expect(dark(google)).toBe(false);
    expect(microsoft).toContain("<svg");
    expect(google).toContain("<svg");
  });

  it("shows the password form alone, with no divider, when no provider is set up", async () => {
    box.passwords = true;
    const html = await page();
    expect(html).not.toContain("Continue with");
    expect(html).not.toMatch(/>\s*or\s*</);
    expect(dark(button(html, "Sign in"))).toBe(true);
  });

  it("shows the dev field without its switch when there is nothing else", async () => {
    box.options = { microsoft: false, google: false, dev: true };
    const html = await page();
    expect(html).not.toContain('role="switch"');
    expect(html).toMatch(/<form(?![^>]*aria-hidden="true")[^>]*>(?:(?!<\/form>).)*id="dev-email"/);
  });

  it("keeps the dev switch beside a provider", async () => {
    box.options = { microsoft: false, google: true, dev: true };
    const html = await page();
    expect(html).toContain('role="switch"');
    expect(html).toContain("Continue with Google");
  });

  it("says sign-in isn't set up when there is no way in", async () => {
    const html = await page();
    expect(html).not.toContain("Continue with");
    expect(html).toContain("set up yet.");
  });
});
