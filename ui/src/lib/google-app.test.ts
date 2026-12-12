import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import {
  gmailClient,
  googleApp,
  parseReturnUrl,
  readInput,
  redirectUris,
  removeGoogleApp,
  saveGoogleApp,
  signedInWithIt,
  signInGoogle,
  type GoogleAppInput,
} from "./google-app";

const saved = { ...process.env };
const app: GoogleAppInput = {
  clientId: "cabal.apps.googleusercontent.com",
  clientSecret: "GOCSPX-cabal",
  returnUrl: "https://oauth.cabal.test",
  signIn: true,
  gmail: true,
};

beforeEach(async () => {
  Object.assign(process.env, {
    AUTH_URL: "https://cabal.example.com",
    STADEUM_SIGNIN_BOUNCE: "https://auth.example.com",
    AUTH_GOOGLE_ID: "host.apps.googleusercontent.com",
    AUTH_GOOGLE_SECRET: "GOCSPX-host",
  });
  await db.googleApp.deleteMany();
  await db.user.deleteMany();
});
afterEach(() => {
  process.env = { ...saved };
});

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe("the box's own Google app, kept", () => {
  it("keeps its secret encrypted, and gives it back", async () => {
    await saveGoogleApp(app);
    const row = await db.googleApp.findUniqueOrThrow({ where: { id: "org" } });
    expect(row.clientSecretEnc).not.toContain("GOCSPX-cabal");
    expect(await googleApp()).toMatchObject({ clientId: app.clientId, clientSecret: "GOCSPX-cabal", returnUrl: "https://oauth.cabal.test", triedAt: null });
  });

  it("is none when its secret can't be read, so sign-in keeps the host's", async () => {
    await saveGoogleApp(app);
    await db.googleApp.update({ where: { id: "org" }, data: { clientSecretEnc: "v1:x:y:z", triedAt: new Date() } });
    const error = console.error;
    console.error = () => undefined;
    try {
      expect(await googleApp()).toBeNull();
      expect(await signInGoogle()).toMatchObject({ clientId: "host.apps.googleusercontent.com" });
    } finally {
      console.error = error;
    }
  });

  it("has the redirect URIs its app must list: at its return address, else this box", () => {
    expect(redirectUris({ returnUrl: "https://oauth.cabal.test" })).toEqual({
      signIn: "https://oauth.cabal.test/api/auth/callback/google",
      gmail: "https://oauth.cabal.test/api/connect/google/callback",
    });
    expect(redirectUris({ returnUrl: null }).signIn).toBe("https://cabal.example.com/api/auth/callback/google");
  });
});

describe("which Google app signs people in", () => {
  it("is the host's, through the bounce, until an admin signed in with the box's own", async () => {
    expect(await signInGoogle()).toEqual({
      clientId: "host.apps.googleusercontent.com",
      clientSecret: "GOCSPX-host",
      redirectProxyUrl: "https://auth.example.com/api/auth",
    });
    await saveGoogleApp(app);
    expect((await signInGoogle())?.clientId).toBe("host.apps.googleusercontent.com");
  });

  it("is the box's own for the browser trying it, sent back to its return address, never the bounce", async () => {
    await saveGoogleApp(app);
    expect(await signInGoogle(true)).toEqual({
      clientId: app.clientId,
      clientSecret: "GOCSPX-cabal",
      redirectProxyUrl: "https://oauth.cabal.test/api/auth",
      trying: true,
    });
    await saveGoogleApp({ ...app, returnUrl: null, clientSecret: "" });
    expect((await signInGoogle(true))?.redirectProxyUrl).toBeUndefined();
  });

  it("is the box's own for everyone once an admin signed in with it; a member trying it changes nothing", async () => {
    await saveGoogleApp(app);
    await db.user.create({ data: { email: "mo@cabal.test", actor: "mo-1", role: "member" } });
    await db.user.create({ data: { email: "ada@cabal.test", actor: "ada-1", role: "admin" } });
    expect(await signedInWithIt("mo@cabal.test")).toBe(false);
    expect((await signInGoogle())?.clientId).toBe("host.apps.googleusercontent.com");
    expect(await signedInWithIt("ada@cabal.test")).toBe(true);
    expect(await signInGoogle()).toEqual({ clientId: app.clientId, clientSecret: "GOCSPX-cabal", redirectProxyUrl: "https://oauth.cabal.test/api/auth" });
  });

  it("is the host's again when anything sign-in uses changes, and stays the own when only Gmail does", async () => {
    const tried = async (input: GoogleAppInput) => {
      await saveGoogleApp(input);
      await db.googleApp.update({ where: { id: "org" }, data: { triedAt: new Date() } });
    };
    for (const change of [{ clientId: "other.apps.googleusercontent.com" }, { clientSecret: "GOCSPX-new" }, { returnUrl: null }]) {
      await tried(app);
      await saveGoogleApp({ ...app, clientSecret: "", ...change });
      expect((await googleApp())?.triedAt, JSON.stringify(change)).toBeNull();
    }
    await tried(app);
    await saveGoogleApp({ ...app, clientSecret: "", gmail: false });
    expect((await googleApp())?.triedAt).not.toBeNull();
    await saveGoogleApp({ ...app, clientSecret: "", signIn: false });
    expect(await signInGoogle()).toMatchObject({ clientId: "host.apps.googleusercontent.com" });
    await saveGoogleApp({ ...app, clientSecret: "", signIn: true });
    expect((await googleApp())?.triedAt).toBeNull();
  });

  it("is none with neither app, and the host's again once the own is removed", async () => {
    delete process.env.AUTH_GOOGLE_ID;
    expect(await signInGoogle()).toBeUndefined();
    process.env.AUTH_GOOGLE_ID = "host.apps.googleusercontent.com";
    await saveGoogleApp(app);
    await db.googleApp.update({ where: { id: "org" }, data: { triedAt: new Date() } });
    await removeGoogleApp();
    expect((await signInGoogle())?.clientId).toBe("host.apps.googleusercontent.com");
  });
});

describe("Gmail's client", () => {
  it("is the box's own when it is for Gmail, with no try, sent back where the app says", async () => {
    expect(await gmailClient()).toBeUndefined();
    await saveGoogleApp(app);
    expect(await gmailClient()).toEqual({ clientId: app.clientId, clientSecret: "GOCSPX-cabal", returnBase: "https://oauth.cabal.test" });
    await saveGoogleApp({ ...app, clientSecret: "", returnUrl: null });
    expect((await gmailClient())?.returnBase).toBe("https://cabal.example.com");
    await saveGoogleApp({ ...app, clientSecret: "", gmail: false });
    expect(await gmailClient()).toBeUndefined();
  });
});

describe("what the Google page saves", () => {
  it("takes a client, its secret, a return address and what it is for", () => {
    expect(readInput(form({ clientId: " cabal.apps.googleusercontent.com ", clientSecret: "GOCSPX-c", returnUrl: "https://oauth.cabal.test/", signIn: "on" }), false)).toEqual({
      ok: true,
      input: { clientId: "cabal.apps.googleusercontent.com", clientSecret: "GOCSPX-c", returnUrl: "https://oauth.cabal.test", signIn: true, gmail: false, appClientIds: [] },
    });
  });

  it("keeps the saved secret when it is left blank, and needs one the first time", () => {
    expect(readInput(form({ clientId: app.clientId, gmail: "on" }), true)).toMatchObject({ ok: true, input: { clientSecret: "" } });
    expect(readInput(form({ clientId: app.clientId, gmail: "on" }), false)).toEqual({ ok: false, error: "Enter the client secret." });
  });

  it("refuses what isn't a client ID, a secret, an address or a use", () => {
    expect(readInput(form({ clientId: "GOCSPX-c", clientSecret: "s", gmail: "on" }), false)).toMatchObject({ ok: false });
    expect(readInput(form({ clientId: app.clientId, clientSecret: "two words", gmail: "on" }), false)).toMatchObject({ ok: false });
    expect(readInput(form({ clientId: app.clientId, clientSecret: "s", returnUrl: "oauth.cabal.test", gmail: "on" }), false)).toMatchObject({ ok: false });
    expect(readInput(form({ clientId: app.clientId, clientSecret: "s" }), false)).toEqual({ ok: false, error: "Use it for sign-in, Gmail or both." });
  });
});

describe("a return address", () => {
  it("is https, may have a path, and loses its trailing slash", () => {
    expect(parseReturnUrl(" https://cabal.test/stadeum/ ")).toBe("https://cabal.test/stadeum");
    expect(parseReturnUrl("https://oauth.cabal.test")).toBe("https://oauth.cabal.test");
  });

  it("is blank for this box's own address, and when empty", () => {
    expect(parseReturnUrl("https://cabal.example.com/")).toBe("");
    expect(parseReturnUrl("  ")).toBe("");
  });

  it("refuses http on an https box, a query, a fragment, a user, and what isn't a URL", () => {
    for (const raw of ["http://oauth.cabal.test", "https://oauth.cabal.test/?x=1", "https://oauth.cabal.test/#x", "https://me@oauth.cabal.test", "oauth.cabal.test", "javascript:alert(1)"]) {
      expect(parseReturnUrl(raw), raw).toBeNull();
    }
  });

  it("may be http on a box served over http, a laptop", () => {
    process.env.AUTH_URL = "http://localhost:3000";
    expect(parseReturnUrl("http://127.0.0.1:4556")).toBe("http://127.0.0.1:4556");
  });
});
