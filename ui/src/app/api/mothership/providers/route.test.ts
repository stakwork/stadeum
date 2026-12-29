import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { admit } from "@/lib/access";
import { db } from "@/lib/db";
import { applyModels } from "@/lib/models/apply";
import { removeProviderKey, setProviderKey } from "@/lib/models/providers";
import { readModelSettings, saveModelSettings } from "@/lib/models/settings";
import { ensureVirtualKey } from "@/lib/mothership/virtual-key";
import { startFakeStack, type FakeStack } from "@/test/fake-stack";
import { POST } from "./route";

const TOKEN = "providers-k";
const TINKER = "https://serving.thinkingmachines.dev/prod/oai/api/v1";
const KEY = "sk-good-tinker-secret-4444";
const MINI = "thinkingmachines/Inkling-2-Mini:peft:262144:serving";
const SMALL = "thinkingmachines/Inkling-2-Small:peft:262144:serving";
const LUNA = "openai/gpt-5.6-luna";

let fake: FakeStack;
let ada: string;
let boKey: string;
const saved = { ...process.env };

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://stadeum-ui:3000/api/mothership/providers", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "x-strut-actor": ada, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}
const tinker = (over: Record<string, unknown> = {}) => ({ name: "tinker", address: TINKER, key: KEY, ...over });
const configsOfBo = () =>
  (fake.state.vks.find((v) => v.id === boKey)!.provider_configs as Array<{ provider: string; allowed_models: string[] }>).map((c) => [c.provider, c.allowed_models]);
const custom = () => [...fake.state.customProviders.keys()];

beforeAll(async () => {
  fake = await startFakeStack({ providers: ["anthropic", "openai"] });
  Object.assign(process.env, {
    SHARED_API_TOKEN: fake.token,
    BIFROST_URL: fake.bifrostUrl,
    BIFROST_ADMIN_PASS: fake.adminPass,
    STRUT_URL: fake.strutUrl,
    STADEUM_ALLOWED_DOMAINS: "acme.test",
    STRUT_MOTHERSHIP_PROVIDERS_TOKEN: TOKEN,
    STRUT_MOTHERSHIP_GRANTS_TOKEN: "grants-k",
    STADEUM_OPS_TOKEN: "ops-k",
  });
  await db.org.deleteMany();
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  ada = (await admit("ada@acme.test")).user!.actor; // the admin
  const bo = await db.user.create({ data: { email: "bo@acme.test", actor: "bo-0002" } });
  boKey = (await ensureVirtualKey(bo)).vkId;
  await setProviderKey("openai", "sk-good-openai-1111");
});
afterAll(async () => {
  process.env = { ...saved };
  await fake.close();
  await db.$disconnect();
});
beforeEach(async () => {
  for (const name of custom()) await removeProviderKey(name);
  // The admin has saved a list, so each person's key carries only what is on it.
  await saveModelSettings({ models: [LUNA], defaultModel: LUNA, prices: {} });
  await applyModels();
});

describe("POST /api/mothership/providers", () => {
  it("adds the provider with its key, allows the models strut knows for it and the ones listed, with their prices, and every person's key follows", async () => {
    expect(configsOfBo()).toEqual([["openai", ["gpt-5.6-luna"]]]);
    const res = await post(tinker({ allow: [SMALL], prices: { [SMALL]: { input: 0.2, output: 0.8 } } }));
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toEqual({ provider: "tinker", working: true, allowed: [`tinker/${MINI}`, `tinker/${SMALL}`] });

    // The gateway's provider, at the address's root, with the key.
    expect(fake.state.customProviders.get("tinker")).toMatchObject({ base_url: "https://serving.thinkingmachines.dev/prod/oai/api", base_provider_type: "openai" });
    expect(fake.state.customProviders.get("tinker")?.allow_private_network).toBeUndefined();
    expect(fake.state.providerKeys.get("tinker")?.map((k) => k.value)).toEqual([KEY]);
    // The saved list, the price, each person's key, the gateway's prices.
    const settings = await readModelSettings();
    expect(settings.models).toEqual([LUNA, `tinker/${MINI}`, `tinker/${SMALL}`]);
    expect(settings.prices).toEqual({ [`tinker/${SMALL}`]: { input: 0.2, output: 0.8 } });
    expect(configsOfBo()).toContainEqual(["tinker", [MINI, SMALL]]);
    expect(fake.state.pricing).toMatchObject({ [`tinker/${SMALL}`]: { input_per_mtok: 0.2, output_per_mtok: 0.8 } });
  });

  it("answers a refused key with the provider's reason, never the key", async () => {
    const key = "sk-bad-tinker-5555";
    const res = await post(tinker({ key }));
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(key);
    expect(JSON.parse(text)).toEqual({ provider: "tinker", working: false, reason: "Incorrect API key provided.", allowed: [`tinker/${MINI}`] });
  });

  it("needs its own key: strut's admin key, the grants key and ops's add nothing, and with none set nothing opens", async () => {
    for (const authorization of ["", `Bearer ${fake.token}`, "Bearer grants-k", "Bearer ops-k", "Bearer wrong", TOKEN]) {
      expect((await post(tinker(), { authorization })).status, authorization).toBe(401);
    }
    delete process.env.STRUT_MOTHERSHIP_PROVIDERS_TOKEN;
    try {
      expect((await post(tinker(), { authorization: "Bearer " })).status).toBe(401);
      expect((await post(tinker(), { authorization: `Bearer ${fake.token}` })).status).toBe(401);
    } finally {
      process.env.STRUT_MOTHERSHIP_PROVIDERS_TOKEN = TOKEN;
    }
    expect(custom()).toEqual([]);
  });

  it("is for an admin here alone", async () => {
    for (const actor of ["bo-0002", "nobody-0000"]) {
      const res = await post(tinker(), { "x-strut-actor": actor });
      expect([res.status, (await res.json()).error], actor).toEqual([403, expect.stringContaining("admin")]);
    }
    expect(custom()).toEqual([]);
  });

  it("refuses a name that is taken, an address that isn't a public https:// name, and models or prices it cannot read, and says why", async () => {
    const refused = async (body: unknown, headers?: Record<string, string>) => {
      const res = await post(body, headers);
      const text = await res.text();
      expect(text).not.toContain(KEY);
      return [res.status, JSON.parse(text).error];
    };
    expect(await refused(tinker(), { "x-strut-actor": "" })).toEqual([400, expect.stringContaining("x-strut-actor")]);
    expect(await refused("not json")).toEqual([400, expect.any(String)]);
    for (const name of ["openai", "anthropic", "maple", "Bad Name", ""]) {
      expect(await refused(tinker({ name })), name).toEqual([400, expect.stringContaining("name")]);
    }
    for (const address of [
      "http://serving.thinkingmachines.dev/v1",
      "https://maple:8080/v1",
      "https://10.0.0.5/v1",
      "https://127.0.0.1/v1",
      "https://0x7f000001/v1",
      "https://[::1]/v1",
      "https://8.8.8.8/v1",
      "https://gateway.internal/v1",
      "https://me:pw@serving.thinkingmachines.dev/v1",
      "serving.thinkingmachines.dev",
    ]) {
      expect(await refused(tinker({ address })), address).toEqual([400, expect.stringContaining("address")]);
    }
    expect(await refused(tinker({ key: "sk good" }))).toEqual([400, expect.stringContaining("key")]);
    expect(await refused(tinker({ key: "" }))).toEqual([400, expect.stringContaining("key")]);
    expect(await refused(tinker({ allow: ["has space"] }))).toEqual([400, expect.stringContaining("allow")]);
    expect(await refused(tinker({ allow: [SMALL], prices: { other: { input: 1, output: 1 } } }))).toEqual([400, expect.stringContaining("prices")]);
    expect(await refused(tinker({ allow: [SMALL], prices: { [SMALL]: { input: -1, output: 1 } } }))).toEqual([400, expect.stringContaining("prices")]);
    expect(custom()).toEqual([]);
    expect((await readModelSettings()).models).toEqual([LUNA]);
  });

  it("refuses a provider that is there already: changing its key stays on the Models page", async () => {
    expect((await post(tinker())).status).toBe(201);
    const res = await post(tinker({ key: "sk-good-tinker-other-6666" }));
    expect([res.status, (await res.json()).error]).toEqual([409, expect.stringContaining("Models page")]);
    expect(fake.state.providerKeys.get("tinker")?.map((k) => k.value)).toEqual([KEY]);
  });

  it("until the admin saves a list: a provider strut knows needs no list, one it doesn't makes the list explicit, from what people may use now", async () => {
    await saveModelSettings({ models: null, defaultModel: null, prices: {} });
    expect((await post(tinker())).status).toBe(201);
    expect((await readModelSettings()).models).toBeNull();

    const res = await post({ name: "together", address: "https://api.together.xyz/v1", key: "sk-good-together-7777", allow: ["meta-llama/Llama-5-70B"] });
    expect(await res.json()).toEqual({ provider: "together", working: true, allowed: ["together/meta-llama/Llama-5-70B"] });
    const models = (await readModelSettings()).models!;
    expect(models).toEqual(expect.arrayContaining([`tinker/${MINI}`, LUNA, "together/meta-llama/Llama-5-70B"]));
    expect(configsOfBo()).toContainEqual(["together", ["meta-llama/Llama-5-70B"]]);
  });
});
