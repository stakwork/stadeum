import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const signedIn = vi.hoisted(() => ({ session: null as null | { user: { id: string; byLink?: boolean } } }));
vi.mock("@/auth", () => ({ auth: async () => signedIn.session }));

const { db } = await import("./db");
const { currentUser } = await import("./session");

const person = (role: string) => db.user.create({ data: { email: "ada@acme.test", role, actor: "ada-0f3c" } });

beforeEach(async () => {
  await db.user.deleteMany();
});
afterAll(() => db.$disconnect());

describe("a session strut's link opened", () => {
  it("is a member's, and ends when they become an admin", async () => {
    const { id } = await person("member");
    signedIn.session = { user: { id, byLink: true } };
    expect(await currentUser()).toMatchObject({ id });
    await db.user.update({ where: { id }, data: { role: "admin" } });
    expect(await currentUser()).toBeNull();
  });

  it("is told apart from any other, which goes on", async () => {
    const { id } = await person("admin");
    signedIn.session = { user: { id, byLink: false } };
    expect(await currentUser()).toMatchObject({ id, role: "admin" });
  });
});
