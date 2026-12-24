import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";
import { accountChallenge } from "@/lib/strut/client";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

const sessionState = vi.hoisted(() => ({
  session: null as null | { user?: { id?: string | null; email?: string | null; image?: string | null } },
}));

vi.mock("@/auth", () => ({ auth: async () => sessionState.session }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

const { requireSession, resolveMemberAvatar } = await import("./session");

const KEY_A = `02${"a1".repeat(32)}`;
const KEY_B = `03${"b2".repeat(32)}`;
const GOOGLE_PHOTO = "https://lh3.googleusercontent.com/a/ada-google";
const PEEL_PHOTO = "https://memes.sphinx.chat/public/ada-peel.jpg";
const PEEL_PHOTO_2 = "https://cdn.stadeum.ai/public/ada-peel-2.jpg";

let fake: FakeStack;
const saved = { ...process.env };
let userId: string;
const actor = "ada-avatar-test";

beforeAll(async () => {
  fake = await startFakeStack({ token: "session-avatar-token" });
  const user = await db.user.create({
    data: {
      email: "ada-avatar@acme.test",
      name: "Ada Lovelace",
      role: "member",
      actor,
    },
  });
  userId = user.id;
});

afterAll(async () => {
  await db.user.deleteMany({ where: { id: userId } });
  await fake.close();
  await db.$disconnect();
});

beforeEach(() => {
  Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl });
  fake.state.accounts.clear();
  fake.state.accountsMissing = false;
  fake.state.down.strut = false;
  sessionState.session = { user: { id: userId, email: "ada-avatar@acme.test", image: GOOGLE_PHOTO } };
});

afterEach(() => {
  process.env = { ...saved };
});

describe("requireSession and resolveMemberAvatar", () => {
  it("prefers a synced Peel photoUrl over the OAuth provider image", async () => {
    const offer = await accountChallenge(actor, "member");
    expect(await fake.peelLink(offer.challenge, KEY_A, "Ada’s phone", PEEL_PHOTO)).toBe(200);

    const { user, image } = await requireSession();
    expect(user.id).toBe(userId);
    expect(image).toBe(PEEL_PHOTO);
  });

  it("uses the newest linked Peel account's photoUrl when multiple devices are linked", async () => {
    const offerA = await accountChallenge(actor, "member");
    expect(await fake.peelLink(offerA.challenge, KEY_A, "Old phone", PEEL_PHOTO)).toBe(200);
    await new Promise((r) => setTimeout(r, 5));
    const offerB = await accountChallenge(actor, "member");
    expect(await fake.peelLink(offerB.challenge, KEY_B, "New phone", PEEL_PHOTO_2)).toBe(200);

    expect(await resolveMemberAvatar(actor, GOOGLE_PHOTO)).toBe(PEEL_PHOTO_2);
  });

  it("falls back to the OAuth provider image when the synced Peel photo is cleared or unset", async () => {
    const offer = await accountChallenge(actor, "member");
    expect(await fake.peelLink(offer.challenge, KEY_A, "Ada’s phone", PEEL_PHOTO)).toBe(200);
    expect((await requireSession()).image).toBe(PEEL_PHOTO);

    // Clearing the synced photo on Strut takes effect immediately without re-sign-in.
    const entry = fake.state.accounts.get(`sphinx:${KEY_A}`)!;
    entry.link = { ...entry.link, photoUrl: undefined };

    expect((await requireSession()).image).toBe(GOOGLE_PHOTO);
  });

  it("falls back to null (initials) when neither Peel nor OAuth provider has a photo", async () => {
    sessionState.session = { user: { id: userId, email: "ada-avatar@acme.test", image: null } };
    expect((await requireSession()).image).toBeNull();
  });

  it("falls back to the OAuth provider image when Strut is unreachable or older (404)", async () => {
    fake.state.down.strut = true;
    expect((await requireSession()).image).toBe(GOOGLE_PHOTO);
    fake.state.down.strut = false;

    fake.state.accountsMissing = true;
    expect((await requireSession()).image).toBe(GOOGLE_PHOTO);
  });

  it("rejects non-HTTPS URLs from both Peel and the OAuth provider", async () => {
    const offer = await accountChallenge(actor, "member");
    expect(await fake.peelLink(offer.challenge, KEY_A, "Ada’s phone", "http://memes.sphinx.chat/peel.jpg")).toBe(200);

    // Non-HTTPS Peel photo is ignored, falling back to HTTPS Google photo.
    expect((await requireSession()).image).toBe(GOOGLE_PHOTO);

    // Non-HTTPS provider photo is also ignored, falling back to null (initials).
    expect(await resolveMemberAvatar(actor, "javascript:alert(1)")).toBeNull();
    expect(await resolveMemberAvatar(actor, "http://lh3.googleusercontent.com/a/ada")).toBeNull();
    expect(await resolveMemberAvatar(actor, "data:image/png;base64,abc")).toBeNull();
  });

  it("strips disallowed external and suffix-spoofing Peel hosts, falling back to Google photo or initials", async () => {
    const offer = await accountChallenge(actor, "member");
    expect(await fake.peelLink(offer.challenge, KEY_A, "Ada’s phone", "https://evil.example/peel.jpg")).toBe(200);

    // Disallowed external HTTPS Peel photo falls back to Google OAuth photo.
    expect((await requireSession()).image).toBe(GOOGLE_PHOTO);

    // Without a Google photo, disallowed Peel photo falls back to null (initials).
    expect(await resolveMemberAvatar(actor, null)).toBeNull();

    // Suffix-spoofing hosts are also rejected.
    for (const spoofed of ["https://evilstadeum.ai/p.jpg", "https://stadeum.ai/p.jpg", "https://evilmemes.sphinx.chat/p.jpg"]) {
      const entry = fake.state.accounts.get(`sphinx:${KEY_A}`)!;
      entry.link = { ...entry.link, photoUrl: spoofed };
      expect((await requireSession()).image).toBe(GOOGLE_PHOTO);
      expect(await resolveMemberAvatar(actor, null)).toBeNull();
    }
  });

  it("allows extra Peel photo hosts configured via STADEUM_PHOTO_HOSTS while preserving Google OAuth fallback", async () => {
    const customPhoto = "https://avatars.acme.example/ada.jpg";
    const offer = await accountChallenge(actor, "member");
    expect(await fake.peelLink(offer.challenge, KEY_A, "Ada’s phone", customPhoto)).toBe(200);

    // Rejected by default → falls back to Google photo.
    expect((await requireSession()).image).toBe(GOOGLE_PHOTO);

    // Allowed when configured in STADEUM_PHOTO_HOSTS.
    process.env.STADEUM_PHOTO_HOSTS = "avatars.acme.example, *.cdn.acme.example";
    expect((await requireSession()).image).toBe(customPhoto);

    const entry = fake.state.accounts.get(`sphinx:${KEY_A}`)!;
    entry.link = { ...entry.link, photoUrl: "https://img.cdn.acme.example/ada.jpg" };
    expect((await requireSession()).image).toBe("https://img.cdn.acme.example/ada.jpg");

    // Suffix spoofing against a configured wildcard is still rejected → falls back to Google photo.
    entry.link = { ...entry.link, photoUrl: "https://evilcdn.acme.example/ada.jpg" };
    expect((await requireSession()).image).toBe(GOOGLE_PHOTO);
  });
});
