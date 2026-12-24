import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MothershipConfigError } from "@/lib/mothership/admin-credentials";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";
import { brandProblem } from "@/test/strut-brand";
import {
  accountChallenge,
  BrandUnsupportedError,
  embedUrl,
  getAppUsage,
  getAppVersions,
  getBrand,
  health,
  listAccounts,
  listApps,
  lookupAccount,
  putBrand,
  setAppLive,
  StrutHttpError,
  unlinkAccount,
  validHttpsUrl,
  validPeelPhotoUrl,
} from "./client";

let fake: FakeStack;
const saved = { ...process.env };
const ada = { actor: "ada-0f3c", role: "member", name: null };

beforeAll(async () => {
  fake = await startFakeStack({ token: "strut-test-token" });
});
afterAll(() => fake.close());
afterEach(() => {
  process.env = { ...saved };
});

function configure(over: Record<string, string | undefined> = {}) {
  Object.assign(process.env, {
    SHARED_API_TOKEN: fake.token,
    STRUT_URL: fake.strutUrl,
    STRUT_PUBLIC_URL: "https://strut.acme.example/",
    AUTH_URL: "https://acme.example/some/path",
  });
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

describe("embedUrl", () => {
  it("frames {public strut}/ with a one-use ticket for the person, the app alone, our origin and its input", async () => {
    configure();
    const u = new URL(await embedUrl(ada, "strut/jamie", "session=ada-0f3c/s1"));
    expect(u.origin).toBe("https://strut.acme.example");
    expect(u.pathname).toBe("/");
    expect([...u.searchParams.keys()]).toEqual(["ticket", "app", "solo", "embed_origin", "input"]);
    expect(u.searchParams.has("embed_page")).toBe(false);
    expect(u.searchParams.get("app")).toBe("strut/jamie");
    expect(u.search).toContain("app=strut%2Fjamie");
    expect(u.searchParams.get("solo")).toBe("1");
    expect(u.searchParams.get("embed_origin")).toBe("https://acme.example");
    expect(u.searchParams.get("input")).toBe("session=ada-0f3c/s1");

    const ticket = u.searchParams.get("ticket")!;
    expect(fake.state.tickets.get(ticket)?.actor).toBe("ada-0f3c");
    expect(fake.state.tickets.get(ticket)?.role).toBe("member");
    expect(u.toString()).not.toContain(fake.token);
    expect(fake.state.requests).toContain("POST /strut/auth/ticket");
  });

  it("names stadeum's page for the app, on our origin, when given one: what strut builds its links to paste on", async () => {
    configure();
    const home = new URL(await embedUrl(ada, "strut/jamie", "session=ada-0f3c/s1", "/"));
    expect([...home.searchParams.keys()]).toEqual(["ticket", "app", "solo", "embed_origin", "embed_page", "input"]);
    expect(home.searchParams.get("embed_page")).toBe("https://acme.example/");
    const legal = new URL(await embedUrl(ada, "acme/legal", undefined, "/apps/acme%2Flegal"));
    expect(legal.searchParams.get("embed_page")).toBe("https://acme.example/apps/acme%2Flegal");
  });

  it("signs an admin in as an admin, and anyone else as a member", async () => {
    configure();
    const role = async (r: string) => fake.state.tickets.get(new URL(await embedUrl({ ...ada, role: r }, "strut/jamie")).searchParams.get("ticket")!)?.role;
    expect(await role("admin")).toBe("admin");
    expect(await role("member")).toBe("member");
    // A role stadeum does not know never reaches strut as anything but a member.
    expect(await role("owner")).toBe("member");
    expect(await role("")).toBe("member");
  });

  it("sends the person's name when they have one, and none otherwise", async () => {
    configure();
    const ticket = async (name: string | null | undefined) =>
      fake.state.tickets.get(new URL(await embedUrl({ ...ada, name }, "strut/jamie")).searchParams.get("ticket")!);
    expect((await ticket("Ada Lovelace"))?.name).toBe("Ada Lovelace");
    for (const none of [null, undefined, "", "   "]) expect(await ticket(none)).not.toHaveProperty("name");
  });

  it("mints a fresh ticket every time, and each opens the UI once", async () => {
    configure({ STRUT_PUBLIC_URL: undefined });
    const a = new URL(await embedUrl(ada, "strut/jamie"));
    const b = new URL(await embedUrl(ada, "strut/jamie"));
    expect(a.searchParams.get("ticket")).not.toBe(b.searchParams.get("ticket"));
    // Without a public URL the frame falls back to STRUT_URL.
    expect(`${a.origin}${a.pathname}`).toBe(`${fake.strutUrl}/`);
    expect(a.searchParams.has("input")).toBe(false);

    const first = await fetch(a);
    expect(first.status).toBe(200);
    const page = await first.text();
    expect(page).toContain("ada-0f3c");
    expect(page).toContain("role <code>member</code>");
    expect(page).toContain("Jamie");
    expect((await fetch(a)).status).toBe(401);
  });

  it("refuses without the shared token, and when strut rejects it", async () => {
    configure({ SHARED_API_TOKEN: undefined });
    await expect(embedUrl(ada, "strut/jamie")).rejects.toBeInstanceOf(MothershipConfigError);
    configure({ SHARED_API_TOKEN: "wrong" });
    await expect(embedUrl(ada, "strut/jamie")).rejects.toThrow("returned 401");
  });

  it("refuses when strut is down", async () => {
    configure();
    fake.state.down.strut = true;
    try {
      await expect(embedUrl(ada, "strut/jamie")).rejects.toBeInstanceOf(StrutHttpError);
    } finally {
      fake.state.down.strut = false;
    }
  });
});

describe("listApps", () => {
  it("reads GET /apps with the key: name, title, description, admin", async () => {
    configure();
    const apps = await listApps();
    expect(fake.state.requests).toContain("GET /strut/apps");
    expect(apps.map((a) => a.name)).toEqual(["strut/earnings", "strut/jamie", "strut/views"]);
    expect(apps[0]).toMatchObject({ name: "strut/earnings", admin: true });
    expect(apps[1]).toEqual({ name: "strut/jamie", title: "Jamie", description: "Jamie, the person's assistant.", activeVersion: "v1" });
  });

  it("falls back to the name for a title, and leaves strut's pin out: the rail is stadeum's", async () => {
    configure();
    const saved = fake.state.apps;
    fake.state.apps = [
      { ...saved[0]!, name: "acme/legal", title: "", pinned: true },
      { ...saved[0]!, name: "acme/books", title: "Books", pinned: false },
    ];
    try {
      expect(await listApps()).toEqual([
        { name: "acme/books", title: "Books", activeVersion: "v1" },
        { name: "acme/legal", title: "acme/legal", activeVersion: "v1" },
      ]);
    } finally {
      fake.state.apps = saved;
    }
  });

  it("refuses with a key strut does not hold, and when strut is down", async () => {
    configure({ SHARED_API_TOKEN: "wrong" });
    await expect(listApps()).rejects.toThrow("GET /apps returned 401");
    configure();
    fake.state.down.strut = true;
    try {
      await expect(listApps()).rejects.toBeInstanceOf(StrutHttpError);
    } finally {
      fake.state.down.strut = false;
    }
  });
});

describe("an app's versions", () => {
  it("reads the versions, what is live and the releases, and makes changes as the actor", async () => {
    configure();
    fake.publish("acme/legal", "Legal");
    fake.publish("acme/legal");
    let v = await getAppVersions("acme/legal");
    expect(v).toMatchObject({ name: "acme/legal", active: "v2", live: "latest", releases: [] });
    expect(Object.keys(v.versions)).toEqual(["v1", "v2"]);
    expect(fake.state.requests).toContain("GET /strut/apps/acme%2Flegal/versions");

    // Holding at v1 makes a release, stamped with who asked; a publish is then a draft.
    expect(await setAppLive("acme/legal", { version: "v1" }, "ada-0f3c")).toEqual({ active: "v1", live: "r1" });
    fake.publish("acme/legal");
    v = await getAppVersions("acme/legal");
    expect(v).toMatchObject({ active: "v1", live: "r1", releases: [{ id: "r1", version: "v1", by: "ada-0f3c" }] });
    expect(Object.keys(v.versions)).toEqual(["v1", "v2", "v3"]);
    // The listing says the app is held.
    expect((await listApps()).find((a) => a.name === "acme/legal")).toMatchObject({ activeVersion: "v1", live: "r1" });

    await setAppLive("acme/legal", { version: "v3" }, "ada-0f3c");
    expect(await setAppLive("acme/legal", { release: "r1" }, "ada-0f3c")).toEqual({ active: "v1", live: "r1" });
    expect(await setAppLive("acme/legal", { version: "latest" }, "ada-0f3c")).toEqual({ active: "v3", live: "latest" });
  });

  it("refuses in strut's own words", async () => {
    configure();
    fake.publish("acme/tax", "Tax");
    await setAppLive("acme/tax", { version: "v1" }, "ada-0f3c");
    fake.state.refuseRelease = "release r1 locks workflow tax-run, which no longer exists";
    const err = await setAppLive("acme/tax", { release: "r1" }, "ada-0f3c").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StrutHttpError);
    expect((err as StrutHttpError).status).toBe(409);
    expect((err as StrutHttpError).detail).toBe("release r1 locks workflow tax-run, which no longer exists");

    // A seeded app cannot be held.
    await expect(setAppLive("strut/jamie", { version: "v1" }, "ada-0f3c")).rejects.toMatchObject({ status: 409, detail: expect.stringMatching(/cannot be held/) });
    expect((await getAppVersions("strut/jamie")).versions.v1?.source).toBe("seed");

    await expect(getAppVersions("acme/nope")).rejects.toMatchObject({ status: 404, detail: 'App "acme/nope" not found' });
  });

  it("reads the last day's warnings", async () => {
    configure();
    fake.publish("acme/dash", "Dash");
    const warning = { kind: "fanout", version: "v1", times: 6, lastAt: new Date().toISOString(), message: "run/events called 214 times in 10 s", fix: "Gather it in one call." };
    fake.state.appRecords.get("acme/dash")!.warnings.push(warning);
    expect(await getAppUsage("acme/dash")).toEqual({ warnings: [warning] });
    expect((await listApps()).find((a) => a.name === "acme/dash")?.warnings).toBe(1);
  });
});

describe("the brand", () => {
  afterEach(() => {
    fake.state.brand = {};
  });

  it("starts empty: no brand, no styles", async () => {
    configure();
    expect(await getBrand()).toEqual({ brand: {}, styles: null });
    expect(fake.state.requests).toContain("GET /strut/brand");
  });

  it("saves the whole brand and reads back what strut keeps, with each theme's variables", async () => {
    configure();
    const saved = await putBrand({ name: "Northwind", color: "#0D9488", colorDark: "#2dd4bf", radius: "1rem", font: "Georgia, serif" });
    expect(saved.brand).toEqual({ name: "Northwind", color: "#0d9488", colorDark: "#2dd4bf", radius: "1rem", font: "Georgia, serif" });
    expect(saved.styles?.light.variables).toMatchObject({ "--color-background-inverse": "#0d9488", "--color-text-inverse": "#0a0a0a" });
    expect(saved.styles?.dark.variables).toMatchObject({ "--color-background-inverse": "#2dd4bf", "--border-radius-md": "1rem", "--font-sans": "Georgia, serif" });
    expect(fake.state.requests).toContain("PUT /strut/brand");
    expect(await getBrand()).toEqual(saved);
  });

  it("replaces it: a field left out or empty is unset, and {} resets", async () => {
    configure();
    await putBrand({ name: " Northwind ", color: "#f80", radius: "0" });
    expect((await getBrand()).brand).toEqual({ name: "Northwind", color: "#ff8800", radius: "0" });
    expect((await putBrand({ radius: "0", font: "" })).brand).toEqual({ radius: "0" });
    expect(await putBrand({})).toEqual({ brand: {}, styles: null });
    expect(fake.state.brand).toEqual({});
  });

  it("refuses a bad field in strut's own words, and keeps the brand", async () => {
    configure();
    await putBrand({ color: "#0d9488" });
    for (const [bad, said] of [
      [{ name: "x".repeat(61) }, "name is plain text, 1 to 60 characters"],
      [{ name: "Acme\nInc" }, "name is plain text, 1 to 60 characters"],
      [{ color: "teal" }, "color is a hex color, #rrggbb"],
      [{ radius: "1.5" }, "radius is a length in px, rem or em (0.5rem, 6px)"],
      [{ font: "Georgia; color: red" }, 'font is a font-family list ("Avenir Next", system-ui, sans-serif)'],
      [{ colorDark: "#12345" }, "colorDark is a hex color, #rrggbb"],
      [{ radius: "10vh" }, "radius is a length in px, rem or em (0.5rem, 6px)"],
    ] as const) {
      const err = await putBrand(bad).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(StrutHttpError);
      expect(err).toMatchObject({ status: 400, detail: said });
    }
    expect((await getBrand()).brand).toEqual({ color: "#0d9488" });
  });

  it("checks like strut: null and empty clear, a stranger field or a number is refused", () => {
    expect(brandProblem({ name: "Northwind", color: null, colorDark: "", radius: "0", font: '"Avenir Next", system-ui' })).toBeUndefined();
    expect(brandProblem({ name: "", radius: "6px" })).toBeUndefined();
    expect(brandProblem({ name: "   " })).toBe("name is plain text, 1 to 60 characters");
    expect(brandProblem({ primary: "#fff" })).toMatch(/^unknown field "primary"/);
    expect(brandProblem({ radius: 6 })).toBe("radius is a string");
    expect(brandProblem([])).toBe("the brand is { name?, color?, colorDark?, radius?, font?, palette?, scheme?, unbranded? }");
    expect(brandProblem(undefined)).toBe("the brand is { name?, color?, colorDark?, radius?, font?, palette?, scheme?, unbranded? }");
  });

  it("saves and reads back unbranded app opt-outs, and handles older strut refusals", async () => {
    configure();
    const saved = await putBrand({ color: "#0d9488", unbranded: [" strut/jamie ", "acme/books", "strut/jamie"] });
    expect(saved.brand).toEqual({ color: "#0d9488", unbranded: ["acme/books", "strut/jamie"] });
    expect((await getBrand()).brand).toEqual({ color: "#0d9488", unbranded: ["acme/books", "strut/jamie"] });
    expect((await putBrand({ color: "#0d9488", unbranded: [] })).brand).toEqual({ color: "#0d9488" });

    const old = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ error: 'unknown field "unbranded" (the brand is { name?, color?, colorDark?, radius?, font?, palette?, scheme? })' }, { status: 400 }));
    try {
      const err = await putBrand({ unbranded: ["strut/jamie"] }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BrandUnsupportedError);
      expect(err).toMatchObject({ feature: "unbranded" });
    } finally {
      old.mockRestore();
    }
  });

  it("saves and reads back a palette and a scheme, with the styles strut sends", async () => {
    configure();
    const palette = { dark: { background: "#0D3B29", muted: "#21503c", card: "#1a4a35", text: "#f2f5ee", textMuted: "#a7c2b1", border: "#2a5c46" } };
    const saved = await putBrand({ color: "#d0ff4f", scheme: "dark", palette });
    expect(saved.brand).toEqual({ color: "#d0ff4f", scheme: "dark", palette: { dark: { ...palette.dark, background: "#0d3b29" } } });
    expect(saved.styles?.scheme).toBe("dark");
    expect(saved.styles?.dark.variables).toMatchObject({ "--color-background-primary": "#0d3b29", "--color-text-inverse": "#0d3b29" });
    expect(await getBrand()).toEqual(saved);
    // A palette of nothing is no palette.
    expect((await putBrand({ color: "#d0ff4f", palette: { light: {}, dark: { text: "" } } })).brand).toEqual({ color: "#d0ff4f" });
  });

  it("refuses a bad palette color in strut's own words, and sends no scheme but light or dark", async () => {
    configure();
    await expect(putBrand({ palette: { dark: { background: "green" } } })).rejects.toMatchObject({ status: 400, detail: "palette.dark.background is a hex color, #rrggbb" });
    expect(brandProblem({ scheme: "dim" })).toBe('scheme is "light" or "dark"');
    expect((await putBrand({ color: "#0d9488", scheme: "dim" as "dark" })).brand).toEqual({ color: "#0d9488" });
  });

  it("knows a strut older than palettes: its 400 on an unknown field", async () => {
    configure();
    const old = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ error: 'unknown field "palette" (the brand is { name?, color?, colorDark?, radius?, font? })' }, { status: 400 }));
    try {
      const err = await putBrand({ palette: { dark: { background: "#0d3b29" } } }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BrandUnsupportedError);
      expect(err).toMatchObject({ feature: "palette" });
      old.mockResolvedValue(Response.json({ error: "color is a hex color, #rrggbb" }, { status: 400 }));
      await expect(putBrand({ color: "teal" })).rejects.toBeInstanceOf(StrutHttpError);
    } finally {
      old.mockRestore();
    }
  });

  it("sends only the brand's fields", async () => {
    configure();
    const sneaky = { name: "Northwind", color: "#0d9488", primary: "#ff0000" } as Parameters<typeof putBrand>[0];
    expect((await putBrand(sneaky)).brand).toEqual({ name: "Northwind", color: "#0d9488" });
  });

  it("refuses with a key strut does not hold", async () => {
    configure({ SHARED_API_TOKEN: "wrong" });
    await expect(getBrand()).rejects.toMatchObject({ status: 401 });
    await expect(putBrand({})).rejects.toMatchObject({ status: 401 });
  });

  it("knows a strut older than branding: a 404, or its web UI's page in place of JSON", async () => {
    configure({ STRUT_URL: `${fake.base}/old-strut` });
    await expect(getBrand()).rejects.toBeInstanceOf(BrandUnsupportedError);
    configure();
    const spa = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("<!doctype html><title>Strut</title>", { headers: { "Content-Type": "text/html" } }));
    try {
      await expect(getBrand()).rejects.toBeInstanceOf(BrandUnsupportedError);
    } finally {
      spa.mockRestore();
    }
  });
});

describe("health", () => {
  it("reads the keyed view, and only { ok } with a key strut does not hold", async () => {
    configure();
    const h = await health();
    expect(h.ok).toBe(true);
    expect(h.workspace?.backend).toBe("neo4j");
    expect(fake.state.requests).toContain("GET /strut/health");

    configure({ SHARED_API_TOKEN: "wrong" });
    expect(await health()).toEqual({ ok: true });
  });
});

describe("a person's linked accounts", () => {
  const BEN = "ben-77aa";
  const KEY_A = `02${"a1".repeat(32)}`;
  const KEY_B = `03${"b2".repeat(32)}`;

  beforeEach(() => {
    configure();
    fake.state.accounts.clear();
    fake.state.accountsMissing = false;
  });

  it("asks for a challenge naming the person, lists the link Peel made through it, and removes it, each as the person", async () => {
    expect(await listAccounts(ada.actor)).toEqual([]);
    const offer = await accountChallenge(ada.actor, "member");
    expect(fake.state.linkChallenges.get(offer.challenge)?.actor).toBe(ada.actor);
    expect(offer.link).toMatch(/^peel:\/\/strut\/link\?url=/);
    expect(new URL(offer.link).searchParams.get("challenge")).toBe(offer.challenge);
    expect(offer.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(offer.exp).toBeGreaterThan(Date.now());

    expect(await fake.peelLink(offer.challenge, KEY_A, "Ada’s phone")).toBe(200);
    const links = await listAccounts(ada.actor);
    expect(links).toEqual([{ account: `sphinx:${KEY_A}`, kind: "sphinx", key: KEY_A, name: "Ada’s phone", at: expect.any(Number) }]);
    expect(await listAccounts(BEN)).toEqual([]);

    expect(await unlinkAccount(ada.actor, `sphinx:${KEY_A}`)).toBe(true);
    expect(fake.state.requests).toContain(`DELETE /strut/people/accounts/sphinx%3A${KEY_A}`);
    expect(await listAccounts(ada.actor)).toEqual([]);
  });

  it("sends the person's role on the challenge as the frame's ticket does: admin, anything else member", async () => {
    const roleSent = async (role: string) => fake.state.linkChallenges.get((await accountChallenge(ada.actor, role)).challenge)?.role;
    expect(await roleSent("admin")).toBe("admin");
    expect(await roleSent("member")).toBe("member");
    expect(await roleSent("owner")).toBe("member");
  });

  it("lists newest first, and removes nothing that isn't the person's", async () => {
    expect(await fake.peelLink((await accountChallenge(ada.actor, "member")).challenge, KEY_A)).toBe(200);
    await new Promise((r) => setTimeout(r, 5));
    expect(await fake.peelLink((await accountChallenge(ada.actor, "member")).challenge, KEY_B)).toBe(200);
    expect(((await listAccounts(ada.actor)) as Array<{ key: string }>).map((l) => l.key)).toEqual([KEY_B, KEY_A]);

    expect(await unlinkAccount(BEN, `sphinx:${KEY_A}`)).toBe(false);
    expect(((await listAccounts(ada.actor)) as Array<{ key: string }>).map((l) => l.key)).toEqual([KEY_B, KEY_A]);
  });

  it("reads a strut from before the routes (404) as unsupported, and throws on any other refusal", async () => {
    fake.state.accountsMissing = true;
    expect(await listAccounts(ada.actor)).toBe("unsupported");
    fake.state.accountsMissing = false;

    fake.state.down.strut = true;
    try {
      await expect(listAccounts(ada.actor)).rejects.toBeInstanceOf(StrutHttpError);
      await expect(accountChallenge(ada.actor, "member")).rejects.toMatchObject({ status: 503 });
      await expect(unlinkAccount(ada.actor, `sphinx:${KEY_A}`)).rejects.toMatchObject({ status: 503 });
    } finally {
      fake.state.down.strut = false;
    }
  });

  it("reads allowlisted HTTPS photoUrl from listAccounts and lookupAccount, strips disallowed/non-HTTPS URLs, and honors STADEUM_PHOTO_HOSTS", async () => {
    const PEEL_PHOTO = "https://memes.sphinx.chat/public/ada-avatar.jpg";
    const STADEUM_PHOTO = "https://memes.stadeum.ai/public/ada-avatar.jpg";
    const NESTED_STADEUM_PHOTO = "https://cdn.box.stadeum.ai/public/ada-avatar.jpg";
    const offer = await accountChallenge(ada.actor, "member");
    expect(await fake.peelLink(offer.challenge, KEY_A, "Ada’s phone", PEEL_PHOTO)).toBe(200);

    const links = await listAccounts(ada.actor);
    expect(links).toEqual([
      {
        account: `sphinx:${KEY_A}`,
        kind: "sphinx",
        key: KEY_A,
        name: "Ada’s phone",
        photoUrl: PEEL_PHOTO,
        at: expect.any(Number),
      },
    ]);
    expect(await lookupAccount(`sphinx:${KEY_A}`)).toEqual({
      linked: true,
      actor: ada.actor,
      name: "Ada’s phone",
      photoUrl: PEEL_PHOTO,
      at: expect.any(Number),
    });

    // Subdomains of *.stadeum.ai are allowed.
    for (const ok of [STADEUM_PHOTO, NESTED_STADEUM_PHOTO]) {
      const entry = fake.state.accounts.get(`sphinx:${KEY_A}`)!;
      entry.link = { ...entry.link, photoUrl: ok };

      const listed = await listAccounts(ada.actor);
      expect(Array.isArray(listed) && listed[0]?.photoUrl).toBe(ok);

      const looked = await lookupAccount(`sphinx:${KEY_A}`);
      expect(looked !== "unsupported" && looked.linked && looked.photoUrl).toBe(ok);
    }

    // Non-HTTPS, arbitrary external HTTPS hosts, bare apex, and suffix-spoofing hosts are stripped.
    for (const bad of [
      "http://memes.sphinx.chat/a.jpg",
      "javascript:alert(1)",
      "data:image/png;base64,abc",
      "not-a-url",
      `https://memes.sphinx.chat/${"a".repeat(2040)}`,
      "https://evil.example/a.jpg",
      "https://lh3.googleusercontent.com/a/ada",
      "https://stadeum.ai/a.jpg",
      "https://evilstadeum.ai/a.jpg",
      "https://stadeum.ai.evil.example/a.jpg",
      "https://evilmemes.sphinx.chat/a.jpg",
      "https://sub.memes.sphinx.chat/a.jpg",
      "https://user:pass@memes.sphinx.chat/a.jpg",
    ]) {
      const entry = fake.state.accounts.get(`sphinx:${KEY_A}`)!;
      entry.link = { ...entry.link, photoUrl: bad };

      const listed = await listAccounts(ada.actor);
      expect(Array.isArray(listed) && listed[0]?.photoUrl).toBeUndefined();

      const looked = await lookupAccount(`sphinx:${KEY_A}`);
      expect(looked !== "unsupported" && looked.linked && looked.photoUrl).toBeUndefined();
    }

    // STADEUM_PHOTO_HOSTS extends the allowlist with exact hosts and *.domain patterns.
    process.env.STADEUM_PHOTO_HOSTS = "cdn.acme.example, *.assets.acme.example";
    expect(validPeelPhotoUrl("https://cdn.acme.example/u/1.jpg")).toBe("https://cdn.acme.example/u/1.jpg");
    expect(validPeelPhotoUrl("https://img.assets.acme.example/u/1.jpg")).toBe("https://img.assets.acme.example/u/1.jpg");
    expect(validPeelPhotoUrl("https://evilassets.acme.example/u/1.jpg")).toBeUndefined();
    expect(validPeelPhotoUrl("https://assets.acme.example/u/1.jpg")).toBeUndefined();
    expect(validPeelPhotoUrl("https://other.example/u/1.jpg")).toBeUndefined();

    // General validHttpsUrl remains host-agnostic (used for OAuth provider fallback photos).
    expect(validHttpsUrl("https://lh3.googleusercontent.com/a/ada")).toBe("https://lh3.googleusercontent.com/a/ada");
    expect(validHttpsUrl("http://insecure.example/a.jpg")).toBeUndefined();
    expect(validHttpsUrl("javascript:alert(1)")).toBeUndefined();
    expect(validHttpsUrl(null)).toBeUndefined();
  });
});
