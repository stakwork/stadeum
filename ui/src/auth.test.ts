import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// next-auth's entry imports next/server, which vitest's node env cannot resolve; only the provider list is under test.
vi.mock("next-auth", () => ({
  default: () => ({ handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }),
  AuthError: class extends Error {},
  CredentialsSignin: class extends Error {
    code = "credentials";
  },
  customFetch: Symbol("custom-fetch"),
}));

const checkPassword = vi.fn();
vi.mock("@/lib/password", () => ({ checkPassword: (...args: unknown[]) => checkPassword(...args) }));

const checkSignIn = vi.fn();
vi.mock("@/lib/signin-check", () => ({ checkSignIn: (...args: unknown[]) => checkSignIn(...args) }));

const signedInWithIt = vi.fn();
vi.mock("@/lib/google-app", () => ({
  signedInWithIt: (...args: unknown[]) => signedInWithIt(...args),
  signInGoogle: vi.fn(),
  tryingHere: vi.fn(),
}));

import { authConfig, providers, TooManyAttempts } from "./auth";

type GoogleOptions = { options?: { clientId?: string; redirectProxyUrl?: string; authorization?: { params?: Record<string, string> } } };
const googleIn = (list: ReturnType<typeof providers>) => list.find((p) => (p as { id?: string }).id === "google") as GoogleOptions | undefined;

describe("providers", () => {
  it("asks Google for its account picker", () => {
    const google = googleIn(providers({ clientId: "id", clientSecret: "secret" }));
    expect(google?.options?.authorization?.params?.prompt).toBe("select_account");
  });

  it("has Google with the app it is given, sent back where that app says, and none without one", () => {
    const own = googleIn(providers({ clientId: "own.apps.googleusercontent.com", clientSecret: "s", redirectProxyUrl: "https://oauth.acme.test/api/auth" }));
    expect(own?.options).toMatchObject({ clientId: "own.apps.googleusercontent.com", redirectProxyUrl: "https://oauth.acme.test/api/auth" });
    expect(googleIn(providers({ clientId: "direct", clientSecret: "s" }))?.options?.redirectProxyUrl).toBeUndefined();
    expect(googleIn(providers())).toBeUndefined();
  });

  it("has one Google, a host's service in the client's place, and every other way in as before", () => {
    const ids = (list: ReturnType<typeof providers>) => list.map((p) => { const { id, options } = p as { id?: string; options?: { id?: string } }; return options?.id ?? id; });
    const through = providers({ clientId: "id", service: { url: "https://connect.example.com", id: "b1", secret: "s" } });
    expect(ids(through)).toEqual(ids(providers({ clientId: "id", clientSecret: "secret" })));
    expect(googleIn(through)).toMatchObject({ clientId: "b1", clientSecret: "s", token: "https://connect.example.com/signin/token" });
  });
});

describe("the password provider", () => {
  const authorize = () => {
    const provider = providers().find((p) => (p as { options?: { id?: string } }).options?.id === "password") as unknown as {
      options: { authorize: (creds: Record<string, unknown>) => Promise<unknown> };
    };
    return provider.options.authorize;
  };

  it("is offered on every box, and signs in the person the check names", async () => {
    checkPassword.mockResolvedValueOnce({ ok: true, user: { id: "u1", email: "pat@elsewhere.test", name: "Pat", passwordHash: "scrypt$…" } });
    expect(await authorize()({ email: "Pat@Elsewhere.test", password: "pw" })).toEqual({ id: "u1", email: "pat@elsewhere.test", name: "Pat" });
    expect(checkPassword).toHaveBeenCalledWith("Pat@Elsewhere.test", "pw");
  });

  it("refuses a wrong password, says so past the limit, and logs only a masked address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    checkPassword.mockResolvedValueOnce({ ok: false, reason: "wrong" });
    expect(await authorize()({ email: "pat@elsewhere.test", password: "secret-guess" })).toBeNull();
    checkPassword.mockResolvedValueOnce({ ok: false, reason: "too-many" });
    await expect(authorize()({ email: "not an\naddress", password: "secret-guess" })).rejects.toBeInstanceOf(TooManyAttempts);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("p***t@elsewhere.test");
    expect(logged).toContain("email=unreadable");
    expect(logged).not.toContain("secret-guess");
    expect(logged).not.toContain("pat@elsewhere.test");
    warn.mockRestore();
  });
});

describe("authConfig callbacks", () => {
  const jwt = authConfig().callbacks!.jwt!;
  const session = authConfig().callbacks!.session!;

  it("captures an https profile picture from user.image or profile.picture on sign-in", async () => {
    const fromUser = await jwt({
      token: {},
      user: { email: "Ada@Example.com", image: "https://lh3.googleusercontent.com/a/avatar" },
      account: null,
    });
    expect(fromUser).toMatchObject({
      email: "ada@example.com",
      picture: "https://lh3.googleusercontent.com/a/avatar",
    });

    const fromProfile = await jwt({
      token: {},
      user: { email: "ada@example.com" },
      profile: { picture: "https://lh3.googleusercontent.com/a/from-profile" },
      account: null,
    });
    expect(fromProfile?.picture).toBe("https://lh3.googleusercontent.com/a/from-profile");
  });

  it("strips non-https pictures pre-populated on the token at sign-in", async () => {
    const entraDataUri = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    const fromEntra = await jwt({
      token: { picture: entraDataUri },
      user: { email: "ada@example.com", image: entraDataUri },
      account: null,
    });
    expect(fromEntra?.picture).toBeUndefined();

    const fromHttp = await jwt({
      token: { picture: "http://example.com/a.png" },
      user: { email: "ada@example.com", image: "http://example.com/a.png" },
      account: null,
    });
    expect(fromHttp?.picture).toBeUndefined();

    const fromNone = await jwt({
      token: { picture: "https://stale.example.com/old.png" },
      user: { email: "ada@example.com" },
      account: null,
    });
    expect(fromNone?.picture).toBeUndefined();
  });

  it("preserves token.picture on subsequent requests without user", async () => {
    const kept = await jwt({
      token: { email: "ada@example.com", picture: "https://lh3.googleusercontent.com/a/avatar" },
      user: undefined as never,
      account: null,
    });
    expect(kept?.picture).toBe("https://lh3.googleusercontent.com/a/avatar");
  });

  it("copies only https token.picture onto session.user.image", async () => {
    const baseSession = (image?: string) =>
      ({ user: { id: "1", email: "", emailVerified: null, ...(image ? { image } : {}) }, expires: "" }) as Parameters<
        typeof session
      >[0]["session"];

    const ok = await session({
      session: baseSession(),
      token: { email: "ada@example.com", picture: "https://lh3.googleusercontent.com/a/avatar" },
      user: undefined as never,
      newSession: undefined,
      trigger: "update",
    });
    expect(ok.user).toMatchObject({
      email: "ada@example.com",
      image: "https://lh3.googleusercontent.com/a/avatar",
    });

    const stripped = await session({
      session: baseSession("data:image/jpeg;base64,abc"),
      token: { email: "ada@example.com", picture: "data:image/jpeg;base64,abc" },
      user: undefined as never,
      newSession: undefined,
      trigger: "update",
    });
    expect(stripped.user?.image).toBeNull();
  });

  it("keys Peel-only sessions on user.id without requiring an email", async () => {
    const signIn = authConfig().callbacks!.signIn!;
    expect(
      await signIn({
        user: { id: "u_peel_1", email: null, name: "Peel User" },
        account: { provider: "peel", type: "credentials", providerAccountId: "peel" },
      }),
    ).toBe(true);
    expect(checkSignIn).not.toHaveBeenCalled();

    const token = await jwt({
      token: { email: "stale@example.com" },
      user: { id: "u_peel_1", email: null, name: "Peel User" },
      account: null,
    });
    expect(token?.userId).toBe("u_peel_1");
    expect(token?.email).toBeUndefined();

    const baseSession = { user: { id: "", email: "", emailVerified: null }, expires: "" } as Parameters<
      typeof session
    >[0]["session"];
    const out = await session({
      session: baseSession,
      token: token!,
      user: undefined as never,
      newSession: undefined,
      trigger: "update",
    });
    expect(out.user?.id).toBe("u_peel_1");
  });
});

describe("a session strut's Peel link opened", () => {
  const { jwt, session } = authConfig().callbacks as unknown as {
    jwt: (p: { token: Record<string, unknown>; user?: unknown }) => Promise<Record<string, unknown>> | Record<string, unknown>;
    session: (p: { session: { user: Record<string, unknown> }; token: Record<string, unknown> }) => Promise<{ user: Record<string, unknown> }> | { user: Record<string, unknown> };
  };

  it("says so on every request, until the person signs in another way", async () => {
    const token = await jwt({ token: {}, user: { id: "u-1", byLink: true } });
    expect((await session({ session: { user: {} }, token: await jwt({ token }) })).user.byLink).toBe(true);
    const again = await jwt({ token, user: { id: "u-1", email: "ada@acme.test" } });
    expect((await session({ session: { user: {} }, token: again })).user.byLink).toBe(false);
  });
});

describe("signing in with Microsoft", () => {
  const TENANT = "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0";
  const OTHER = "https://login.microsoftonline.com/99999999-8888-7777-6666-555555555555/v2.0";
  const saved = { ...process.env };
  let warn: ReturnType<typeof vi.spyOn>;
  /** The email the sign-in check is handed for a token with these claims. */
  const emailFor = async (issuer: string | undefined, claims: Record<string, unknown>) => {
    process.env.AUTH_MICROSOFT_ENTRA_ID_ID = "app";
    process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER = issuer ?? "";
    checkSignIn.mockReset().mockResolvedValue(true);
    await authConfig().callbacks!.signIn!({
      // As Auth.js makes it from the token: the email lower-cased.
      user: { email: typeof claims.email === "string" ? claims.email.toLowerCase() : undefined },
      account: { provider: "microsoft-entra-id", type: "oidc", providerAccountId: "1" },
      profile: claims,
    });
    return checkSignIn.mock.calls[0]![1];
  };

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...saved };
    warn.mockRestore();
  });

  it("takes the address the one tenant it is set to gives", async () => {
    expect(await emailFor(TENANT, { iss: TENANT, email: "ada@acme.test" })).toBe("ada@acme.test");
    expect(await emailFor(TENANT, { iss: TENANT, preferred_username: "ada@acme.test" })).toBe("ada@acme.test");
    expect(await emailFor(TENANT, { iss: TENANT, upn: "ada@acme.test" })).toBe("ada@acme.test");
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["organizations", "https://login.microsoftonline.com/organizations/v2.0"],
    ["common", "https://login.microsoftonline.com/common/v2.0"],
    ["no issuer", undefined],
    ["another tenant", TENANT],
  ])("open to every tenant (%s), takes an email only with its domain verified", async (_name, issuer) => {
    const token = { iss: OTHER, email: "ada@acme.test", preferred_username: "ada@acme.test", upn: "ada@acme.test" };
    for (const xms_edov of [undefined, false, "0", "false", 0, null]) {
      expect(await emailFor(issuer, { ...token, xms_edov })).toBeNull();
    }
    for (const xms_edov of [true, "1", "true"]) {
      expect(await emailFor(issuer, { ...token, xms_edov })).toBe("ada@acme.test");
    }
  });

  it("never takes a username for the verified email, and logs why without the address", async () => {
    expect(await emailFor(undefined, { iss: OTHER, xms_edov: true, preferred_username: "ada@acme.test", upn: "ada@acme.test" })).toBeNull();
    expect(await emailFor(undefined, { email: "ada@acme.test" })).toBeNull();
    expect(JSON.stringify(warn.mock.calls)).toContain("xms_edov missing");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("ada@");
  });
});

describe("signing in with the box's own Google app while an admin tries it", () => {
  const signIn = (google?: Parameters<typeof authConfig>[0], provider = "google") =>
    authConfig(google).callbacks!.signIn!({
      user: { email: "ada@acme.test" },
      account: { provider, type: "oidc", providerAccountId: "1" },
      profile: { email: "ada@acme.test", email_verified: true },
    });
  const trying = { clientId: "own.apps.googleusercontent.com", clientSecret: "s", trying: true as const };

  beforeEach(() => {
    checkSignIn.mockReset();
    signedInWithIt.mockReset();
  });

  it("tells the app who got in, once the check lets them", async () => {
    checkSignIn.mockResolvedValue(true);
    expect(await signIn(trying)).toBe(true);
    expect(signedInWithIt).toHaveBeenCalledWith("ada@acme.test");
  });

  it("tells it nothing for the app in use, another provider, or someone the check refused", async () => {
    checkSignIn.mockResolvedValue(true);
    await signIn({ clientId: "own.apps.googleusercontent.com", clientSecret: "s" });
    await signIn(trying, "password");
    checkSignIn.mockResolvedValue("/signin?error=NotInvited");
    expect(await signIn(trying)).toBe("/signin?error=NotInvited");
    expect(signedInWithIt).not.toHaveBeenCalled();
  });
});
