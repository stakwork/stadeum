import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { admit } from "@/lib/access";
import { db } from "@/lib/db";
import { applyModels } from "@/lib/models/apply";
import { setProviderKey } from "@/lib/models/providers";
import { readModelSettings, saveModelSettings } from "@/lib/models/settings";
import { ensureVirtualKey } from "@/lib/mothership/virtual-key";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";

const who = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (who.email ? { user: { email: who.email } } : null) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { addProvider } = await import("./actions");

const INKLING = "tinker/thinkingmachines/Inkling-2-Mini:peft:262144:serving";

let fake: FakeStack;
let boKey: string;
const saved = { ...process.env };

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const configsOfBo = () =>
  (fake.state.vks.find((v) => v.id === boKey)!.provider_configs as Array<{ provider: string; allowed_models: string[] }>).map((c) => [c.provider, c.allowed_models]);

beforeAll(async () => {
  fake = await startFakeStack({ providers: ["anthropic", "openai"] });
  Object.assign(process.env, {
    SHARED_API_TOKEN: fake.token,
    BIFROST_URL: fake.bifrostUrl,
    BIFROST_ADMIN_PASS: fake.adminPass,
    STRUT_URL: fake.strutUrl,
    STADEUM_ALLOWED_DOMAINS: "acme.test",
  });
  await db.org.deleteMany();
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  await admit("ada@acme.test"); // the admin
  who.email = "ada@acme.test";
  const bo = await db.user.create({ data: { email: "bo@acme.test", actor: "bo-0002" } });
  boKey = (await ensureVirtualKey(bo)).vkId;
  // The admin has saved a list, so each person's key carries only what is on it.
  await setProviderKey("openai", "sk-good-openai-1111");
  await saveModelSettings({ models: ["openai/gpt-5.6-luna"], defaultModel: "openai/gpt-5.6-luna", prices: {} });
  await applyModels();
});
afterAll(async () => {
  process.env = { ...saved };
  await fake.close();
  await db.$disconnect();
});

describe("addProvider", () => {
  it("allows the models strut knows for the provider, as a pasted key does, so each person's key can call them", async () => {
    expect(configsOfBo()).toEqual([["openai", ["gpt-5.6-luna"]]]);
    const r = await addProvider({}, form({ name: "tinker", url: "https://serving.thinkingmachines.dev/prod/oai/api/v1", key: "sk-good-tinker-2222" }));
    expect(r).toEqual({ ok: "Added, with 1 model allowed." });
    expect((await readModelSettings()).models).toEqual(["openai/gpt-5.6-luna", INKLING]);
    expect(configsOfBo()).toContainEqual(["tinker", ["thinkingmachines/Inkling-2-Mini:peft:262144:serving"]]);
  });

  it("adds a provider strut knows no models for, and leaves the list for the admin to fill", async () => {
    const r = await addProvider({}, form({ name: "together", url: "https://api.together.xyz/v1", key: "sk-good-together-3333" }));
    expect(r).toEqual({ ok: "Added. Now allow its models below." });
    expect((await readModelSettings()).models).toEqual(["openai/gpt-5.6-luna", INKLING]);
    expect(configsOfBo().map(([p]) => p)).not.toContain("together");
  });
});
