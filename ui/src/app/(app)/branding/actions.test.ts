import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { db } from "@/lib/db";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

const who = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (who.email ? { user: { email: who.email } } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { saveBrand } = await import("./actions");

let fake: FakeStack;
const saved = { ...process.env };

beforeAll(async () => {
  fake = await startFakeStack({ token: "branding-actions-test-token" });
});
afterAll(async () => {
  process.env = { ...saved };
  await fake.close();
  await db.$disconnect();
});
beforeEach(async () => {
  Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl, STADEUM_ALLOWED_DOMAINS: "acme.test" });
  await db.org.deleteMany();
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  await admit("ada@acme.test"); // admin
  await admit("ben@acme.test"); // member
  who.email = "ada@acme.test";
  fake.state.brand = {};
  fake.state.requests = [];
});

describe("saveBrand", () => {
  it("saves colors and per-app unbranded opt-outs together, and clears unbranded when empty", async () => {
    const first = await saveBrand({ name: "Acme", color: "#0d9488", unbranded: ["strut/jamie", "stadeum/code/code"] });
    expect(first).toEqual({
      brand: { name: "Acme", color: "#0d9488", unbranded: ["stadeum/code/code", "strut/jamie"] },
    });
    expect(fake.state.brand).toEqual({ name: "Acme", color: "#0d9488", unbranded: ["stadeum/code/code", "strut/jamie"] });

    const second = await saveBrand({ name: "Acme", color: "#0d9488", unbranded: [] });
    expect(second).toEqual({ brand: { name: "Acme", color: "#0d9488" } });
    expect(fake.state.brand).toEqual({ name: "Acme", color: "#0d9488" });
  });

  it("reports a clear message when an older strut refuses unbranded", async () => {
    const old = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json(
          { error: 'unknown field "unbranded" (the brand is { name?, color?, colorDark?, radius?, font?, palette?, scheme? })' },
          { status: 400 },
        ),
      );
    try {
      expect(await saveBrand({ color: "#0d9488", unbranded: ["strut/jamie"] })).toEqual({
        error: "Per-app brand opt-out needs a newer version of strut. Nothing changed.",
      });
    } finally {
      old.mockRestore();
    }
  });

  it("refuses non-admins", async () => {
    who.email = "ben@acme.test";
    await expect(saveBrand({ color: "#0d9488" })).rejects.toEqual(
      expect.objectContaining({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/;/) }),
    );
  });
});
