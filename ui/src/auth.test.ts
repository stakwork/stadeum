import { afterEach, describe, expect, it, vi } from "vitest";

// next-auth's entry imports next/server, which vitest's node env cannot resolve; only the provider list is under test.
vi.mock("next-auth", () => ({
  default: () => ({ handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }),
  CredentialsSignin: class extends Error {
    code = "credentials";
  },
}));

const checkPassword = vi.fn();
vi.mock("@/lib/password", () => ({ checkPassword: (...args: unknown[]) => checkPassword(...args) }));

import { authConfig, providers, TooManyAttempts } from "./auth";

afterEach(() => {
  delete process.env.AUTH_GOOGLE_ID;
  delete process.env.AUTH_GOOGLE_SECRET;
});

describe("providers", () => {
  it("asks Google for its account picker", () => {
    process.env.AUTH_GOOGLE_ID = "id";
    process.env.AUTH_GOOGLE_SECRET = "secret";
    const google = providers().find((p) => (p as { id?: string }).id === "google") as {
      options?: { authorization?: { params?: Record<string, string> } };
    };
    expect(google.options?.authorization?.params?.prompt).toBe("select_account");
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
  const jwt = authConfig.callbacks!.jwt!;
  const session = authConfig.callbacks!.session!;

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
});
