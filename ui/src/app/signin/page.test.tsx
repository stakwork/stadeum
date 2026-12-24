import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const box = vi.hoisted(() => ({
  options: { microsoft: false, google: false, peel: false, dev: false } as {
    microsoft: boolean;
    google: boolean;
    peel?: boolean;
    dev: boolean;
  },
  passwords: false,
  googleAnswers: true,
}));
// next-auth's entry imports next/server, which vitest's node env cannot resolve; the page needs only its error classes.
vi.mock("next-auth", () => ({ AuthError: class extends Error {}, CredentialsSignin: class extends Error {} }));
const signIn = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({ signIn, signInOptions: async () => box.options }));
vi.mock("@/lib/google-app", () => ({ googleAnswers: async () => box.googleAnswers }));
vi.mock("@/lib/password", () => ({ passwordsInUse: async () => box.passwords }));
vi.mock("@/lib/session", () => ({ currentUser: async () => null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [] }) }));

const { default: SignInPage } = await import("./page");

const savedEnv = { podName: process.env.POD_NAME, adminEmail: process.env.STADEUM_ADMIN_EMAIL };

beforeEach(() => {
  box.options = { microsoft: false, google: false, dev: false };
  box.passwords = false;
  delete process.env.POD_NAME;
  delete process.env.STADEUM_ADMIN_EMAIL;
});

afterEach(() => {
  if (savedEnv.podName === undefined) delete process.env.POD_NAME;
  else process.env.POD_NAME = savedEnv.podName;
  if (savedEnv.adminEmail === undefined) delete process.env.STADEUM_ADMIN_EMAIL;
  else process.env.STADEUM_ADMIN_EMAIL = savedEnv.adminEmail;
});

async function page(query: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve(query) }));
}

type Action = (form: FormData) => Promise<void>;
/** What the page's forms do, by the function's name. */
function actions(node: unknown, found: Record<string, Action> = {}): Record<string, Action> {
  if (Array.isArray(node)) for (const n of node) actions(n, found);
  else if (node && typeof node === "object" && "props" in node) {
    for (const p of Object.values(node.props as object)) {
      if (typeof p === "function") found[p.name] = p as Action;
      else actions(p, found);
    }
  }
  return found;
}
/** Where an action sends the person: next/navigation's redirect throws it. */
async function sentTo(action: Action, form: Record<string, string> = {}): Promise<string> {
  const data = new FormData();
  for (const [k, v] of Object.entries(form)) data.set(k, v);
  const thrown = (await action(data).then(() => undefined, (err: unknown) => err)) as { digest?: string } | undefined;
  return thrown?.digest?.split(";")[2] ?? `not sent on: ${String(thrown)}`;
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

describe("Continue with Google", () => {
  const doing = async (name: string, query = {}) => actions(await SignInPage({ searchParams: Promise.resolve(query) }))[name]!;
  const google = () => doing("google");
  beforeEach(() => {
    box.options = { microsoft: false, google: true, dev: false };
    box.googleAnswers = true;
    signIn.mockReset().mockResolvedValue("https://accounts.google.com/authorize?state=x");
  });

  it("goes to Google", async () => {
    expect(await sentTo(await google(), { next: "/calls" })).toBe("https://accounts.google.com/authorize?state=x");
    expect(signIn).toHaveBeenCalledWith("google", { redirectTo: "/calls", redirect: false });
  });

  it("stays here, and says so, while Google can't be asked; every other way in is still there", async () => {
    box.googleAnswers = false;
    expect(await sentTo(await google(), { next: "/calls" })).toBe("/signin?error=GoogleAway&next=%2Fcalls");
    expect(await sentTo(await google(), { next: "https://elsewhere.test" })).toBe("/signin?error=GoogleAway");
    expect(await sentTo(await doing("otherAccount", { error: "AccessDenied" }))).toBe("/signin?error=GoogleAway");
    expect(signIn).not.toHaveBeenCalled();
    Object.assign(box.options, { microsoft: true, peel: true });
    box.passwords = true;
    const html = await page({ error: "GoogleAway" });
    expect(html).toContain("Google sign-in isn&#x27;t answering. Try again in a minute.");
    for (const way of ["Continue with Microsoft", "Continue with Google", "Continue with Peel"]) expect(html).toContain(way);
    expect(html).toContain('type="password"');
  });

  it("does nothing once Google is no longer set up", async () => {
    const action = await google();
    box.options.google = false;
    expect(await sentTo(action, { next: "/calls" })).toBe("/signin?next=%2Fcalls");
    expect(signIn).not.toHaveBeenCalled();
  });
});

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

  it("hides pod dev sign-in instructions outside a pod", async () => {
    box.options = { microsoft: false, google: false, dev: true };
    process.env.STADEUM_ADMIN_EMAIL = "test@example.com";
    const html = await page();
    expect(html).not.toContain("Pod dev sign-in");
    expect(html).not.toContain("test@example.com");
  });

  it("hides pod dev sign-in instructions in a pod when dev login is off", async () => {
    process.env.POD_NAME = "pod-abc123";
    process.env.STADEUM_ADMIN_EMAIL = "test@example.com";
    box.options = { microsoft: false, google: true, dev: false };
    const html = await page();
    expect(html).not.toContain("Pod dev sign-in");
    expect(html).not.toContain("test@example.com");
  });

  it("shows pod dev sign-in instructions with the admin email when dev is the only method", async () => {
    process.env.POD_NAME = "pod-abc123";
    process.env.STADEUM_ADMIN_EMAIL = "test@example.com";
    box.options = { microsoft: false, google: false, dev: true };
    const html = await page();
    expect(html).toContain("Pod dev sign-in");
    expect(html).toContain("test@example.com");
    expect(html).not.toContain("Turn on the Dev switch");
  });

  it("mentions the Dev switch in pod dev sign-in instructions when another method is configured", async () => {
    process.env.POD_NAME = "pod-abc123";
    process.env.STADEUM_ADMIN_EMAIL = "test@example.com";
    box.options = { microsoft: false, google: true, dev: true };
    const html = await page();
    expect(html).toContain("Pod dev sign-in");
    expect(html).toContain("Turn on the Dev switch");
    expect(html).toContain("test@example.com");
  });

  it("places Continue with Peel directly below Continue with Google, secondary when Google is configured and primary when alone", async () => {
    box.options = { microsoft: false, google: true, peel: true, dev: false };
    const html = await page();
    const google = button(html, "Continue with Google");
    const peelBtn = button(html, "Continue with Peel");
    expect(html.indexOf("Continue with Google")).toBeLessThan(html.indexOf("Continue with Peel"));
    expect(dark(google)).toBe(true);
    expect(dark(peelBtn)).toBe(false);

    box.options = { microsoft: false, google: false, peel: true, dev: false };
    const peelOnly = await page();
    expect(dark(button(peelOnly, "Continue with Peel"))).toBe(true);
  });

  it("tells the user to enter any email in a pod when no admin email is set", async () => {
    process.env.POD_NAME = "pod-abc123";
    box.options = { microsoft: false, google: false, dev: true };
    const html = await page();
    expect(html).toContain("Pod dev sign-in");
    expect(html).toContain("any email");
    expect(html).not.toContain("as admin");
  });
});
