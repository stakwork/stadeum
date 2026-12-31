import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";
import { governanceClient } from "@/lib/mothership/admin-credentials";
import { ensureGatewayLogRetention } from "@/lib/mothership/gateway-settings";
import { ensureVirtualKey } from "@/lib/mothership/virtual-key";
import { startFakeStack, type FakeKey, type FakeStack } from "@/test/fake-stack";
import { allowProviderModels, applyModels, modelsView, STRUT_DEFAULT_MODEL, STRUT_MODELS } from "./apply";
import { gatewayIssuer, IDENTITY_TOKEN_FILE } from "./federation";
import { GIVEN_REFUSAL, ownKeys } from "./given";
import {
  addOtherProvider,
  applyGivenProviders,
  checkProviderKey,
  recheckGivenFederation,
  keyedProviders,
  otherNameProblem,
  providerSays,
  providerStates,
  removeProviderKey,
  restoreGivenKey,
  setProviderFederation,
  setProviderKey,
} from "./providers";
import { parseModelsForm } from "./plan";
import { readModelSettings, saveModelSettings } from "./settings";

let fake: FakeStack;

beforeAll(async () => {
  fake = await startFakeStack({ providers: ["anthropic", "openai", "gemini", "xai", "openrouter"] });
  Object.assign(process.env, {
    SHARED_API_TOKEN: fake.token,
    BIFROST_URL: fake.bifrostUrl,
    BIFROST_ADMIN_PASS: fake.adminPass,
    STRUT_URL: fake.strutUrl,
  });
  await db.mothershipUser.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
  await db.org.deleteMany();
});
afterAll(async () => {
  await fake.close();
  await db.$disconnect();
});
beforeEach(() => {
  fake.state.down.bifrost = false;
  fake.state.down.strut = false;
});

const slot = (p: string): FakeKey => fake.state.providerKeys.get(p)![0]!;

describe("provider keys", () => {
  it("starts with each provider's empty env slot: no key anywhere", async () => {
    const states = await providerStates();
    // The built-ins, then Maple and Numes, which the gateway holds only once a key is set.
    expect(states.map((s) => [s.id, s.kind])).toEqual([
      ["anthropic", "builtin"],
      ["openai", "builtin"],
      ["gemini", "builtin"],
      ["xai", "builtin"],
      ["openrouter", "builtin"],
      ["maple", "known"],
      ["numes", "known"],
    ]);
    expect(states.every((s) => s.preview === "" && !s.missing)).toBe(true);
  });

  it("replaces the env slot in place, under its name, and the gateway checks the key", async () => {
    const before = slot("anthropic");
    const state = await setProviderKey("anthropic", "sk-good-anthropic-1234");
    expect(state).toMatchObject({ id: "anthropic", strut: "anthropic", kind: "builtin", preview: "sk-****1234", check: { ok: true } });
    const keys = fake.state.providerKeys.get("anthropic")!;
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ id: before.id, name: "anthropic-key-1", value: "sk-good-anthropic-1234", models: ["*"], weight: 1 });
    // Only bifrost's masked preview ever comes back.
    expect(JSON.stringify(await providerStates())).not.toContain("sk-good-anthropic-1234");
  });

  it("reports a key the provider refuses, in its words", async () => {
    const state = await setProviderKey("openai", "sk-bad-openai-9999");
    // The provider's sentence, out of bifrost's wrapper.
    expect(state.check).toEqual({ ok: false, detail: "Incorrect API key provided." });
    expect((await checkProviderKey("openai")).check).toEqual({ ok: false, detail: "Incorrect API key provided." });
  });

  it("adds a key to a provider that has no slot left", async () => {
    await removeProviderKey("openai");
    expect(fake.state.providerKeys.get("openai")).toEqual([]);
    const state = await setProviderKey("openai", "sk-good-openai-5555");
    expect(state.check?.ok).toBe(true);
    expect(fake.state.providerKeys.get("openai")![0]).toMatchObject({ name: "openai-key-1", value: "sk-good-openai-5555" });
  });

  it("says when the gateway has no such provider", async () => {
    fake.state.providerKeys.delete("xai");
    expect((await providerStates()).find((s) => s.id === "xai")).toMatchObject({ missing: true, preview: "" });
    await expect(setProviderKey("xai", "sk-good-x")).rejects.toThrow("no xAI provider");
    await expect(setProviderKey("nope", "sk-good-x")).rejects.toThrow("Unknown provider.");
  });
});

describe("providerSays", () => {
  it("takes the provider's sentence out of bifrost's wrapper, or keeps the words as they are", () => {
    expect(providerSays('provider API error: {"code":"invalid-argument","error":"Incorrect API key provided."}')).toBe("Incorrect API key provided.");
    expect(providerSays('provider API error: {"error":{"type":"authentication_error","message":"invalid x-api-key"}}')).toBe("invalid x-api-key");
    expect(providerSays("dial tcp: lookup api.x.ai: no such host")).toBe("dial tcp: lookup api.x.ai: no such host");
    expect(providerSays(undefined)).toBeUndefined();
  });
});

describe("applyModels", () => {
  it("leaves every key allowing everything, and tells strut the keyed catalog, until the admin saves a list", async () => {
    const ada = await db.user.create({ data: { email: "ada@acme.test", actor: "ada-0001" } });
    const vk = await ensureVirtualKey(ada);
    const r = await applyModels();
    expect(r).toEqual({ updated: 0, failed: 0, strut: true, prices: true });
    const configs = fake.state.vks.find((v) => v.id === vk.vkId)!.provider_configs as Array<{ provider: string; allowed_models: string[] }>;
    // Every provider the gateway lists, keyed or not, as before.
    expect(configs.map((c) => [c.provider, c.allowed_models])).toEqual([
      ["anthropic", ["*"]],
      ["openai", ["*"]],
      ["gemini", ["*"]],
      ["xai", ["*"]],
      ["openrouter", ["*"]],
    ]);
    expect(fake.state.deploymentSecrets.get(STRUT_DEFAULT_MODEL)).toBe("anthropic/claude-sonnet-5-5");
    expect(JSON.parse(fake.state.deploymentSecrets.get(STRUT_MODELS)!)).toEqual([
      "anthropic/claude-sonnet-5-5",
      "anthropic/claude-opus-5-5",
      "openai/gpt-5.6-luna",
    ]);
  });

  it("pushes google/gemini-4-neon as STRUT_DEFAULT_MODEL when Google has a key and no default is saved", async () => {
    await setProviderKey("gemini", "sk-good-gemini-1111");
    await applyModels();
    expect(fake.state.deploymentSecrets.get(STRUT_DEFAULT_MODEL)).toBe("google/gemini-4-neon");
    await removeProviderKey("gemini");
  });

  it("narrows every person's key to the saved list, keeping config ids, and tells strut", async () => {
    const bo = await db.user.create({ data: { email: "bo@acme.test", actor: "bo-0002" } });
    await ensureVirtualKey(bo);
    await saveModelSettings({ models: ["anthropic/claude-opus-5-5", "openai/gpt-5.6-luna"], defaultModel: "openai/gpt-5.6-luna", prices: {} });
    expect(await applyModels()).toEqual({ updated: 2, failed: 0, strut: true, prices: true });
    for (const vk of fake.state.vks) {
      const configs = vk.provider_configs as Array<{ id: number; provider: string; allowed_models: string[] }>;
      expect(configs.map((c) => [c.id, c.provider, c.allowed_models])).toEqual([
        [1, "anthropic", ["claude-opus-5-5"]],
        [2, "openai", ["gpt-5.6-luna"]],
      ]);
    }
    expect(fake.state.deploymentSecrets.get(STRUT_DEFAULT_MODEL)).toBe("openai/gpt-5.6-luna");
    expect(JSON.parse(fake.state.deploymentSecrets.get(STRUT_MODELS)!)).toEqual(["anthropic/claude-opus-5-5", "openai/gpt-5.6-luna"]);
    // A second pass changes nothing.
    expect((await applyModels()).updated).toBe(0);
    // A new person's key is made with the list.
    const cy = await db.user.create({ data: { email: "cy@acme.test", actor: "cy-0003" } });
    const cyKey = await ensureVirtualKey(cy);
    const cyConfigs = fake.state.vks.find((v) => v.id === cyKey.vkId)!.provider_configs as Array<{ provider: string; allowed_models: string[] }>;
    expect(cyConfigs.map((c) => c.provider)).toEqual(["anthropic", "openai"]);
  });

  it("adds a newly keyed provider's catalog models to a saved list", async () => {
    await setProviderKey("gemini", "sk-good-gemini-7777");
    await allowProviderModels("google");
    expect((await readModelSettings()).models).toEqual(["anthropic/claude-opus-5-5", "openai/gpt-5.6-luna", "google/gemini-4-neon"]);
    await applyModels();
    const configs = fake.state.vks[0]!.provider_configs as Array<{ provider: string; allowed_models: string[] }>;
    expect(configs.find((c) => c.provider === "gemini")?.allowed_models).toEqual(["gemini-4-neon"]);
  });

  it("still narrows the keys when strut is down, and says strut was not told", async () => {
    fake.state.down.strut = true;
    await saveModelSettings({ models: ["anthropic/claude-opus-5-5"], defaultModel: "anthropic/claude-opus-5-5", prices: {} });
    const r = await applyModels();
    expect(r.strut).toBe(false);
    expect(r.updated).toBe(3);
    expect(fake.state.deploymentSecrets.get(STRUT_DEFAULT_MODEL)).toBe("openai/gpt-5.6-luna");
  });
});

describe("modelsView", () => {
  it("groups each keyed provider's catalog and typed-in models, marking what is allowed and the default", async () => {
    await saveModelSettings({ models: ["anthropic/claude-opus-5-5", "openrouter/deepseek/deepseek-v4"], defaultModel: "anthropic/claude-opus-5-5", prices: {} });
    await setProviderKey("openrouter", "sk-good-or-3333");
    const view = await modelsView();
    expect(view.groups?.map((g) => g.provider.id)).toEqual(["anthropic", "openai", "gemini", "openrouter"]);
    const anthropic = view.groups![0]!.models;
    expect(anthropic.map((m) => [m.modelId, m.alias, m.allowed, m.isDefault])).toEqual([
      ["claude-sonnet-5-5", "sonnet", false, false],
      ["claude-opus-5-5", "opus", true, true],
    ]);
    const openrouter = view.groups![3]!.models;
    expect(openrouter.map((m) => [m.name, m.alias, m.allowed])).toEqual([
      ["openrouter/moonshotai/kimi-k3", "kimi", false],
      ["openrouter/deepseek/deepseek-v4", undefined, true],
    ]);
  });

  it("has providers but no groups when strut does not answer", async () => {
    fake.state.down.strut = true;
    const view = await modelsView();
    expect(view.providers).toHaveLength(7);
    expect(view.groups).toBeNull();
  });
});

describe("custom providers", () => {
  type Config = { provider: string; allowed_models: string[] };
  const configsOf = (i: number) => (fake.state.vks[i]!.provider_configs as Config[]).map((c) => [c.provider, c.allowed_models]);

  it("adds Maple in two calls, the provider then its key, at the proxy's private address", async () => {
    const state = await setProviderKey("maple", "sk-good-maple-1111");
    expect(state).toMatchObject({ id: "maple", kind: "known", preview: "sk-****1111", check: { ok: true } });
    expect(fake.state.customProviders.get("maple")).toEqual({ base_url: "http://maple:8080", allow_private_network: true, base_provider_type: "openai" });
    // The fake, like bifrost, drops a key sent with the provider: this one came in the second call.
    expect(fake.state.providerKeys.get("maple")).toMatchObject([{ name: "maple-key-1", value: "sk-good-maple-1111", models: ["*"] }]);
    expect(fake.state.requests).toContain("POST /bifrost/api/providers");
  });

  it("allows Maple's models, gives each person's key the provider, and prices them in the gateway", async () => {
    await allowProviderModels("maple");
    expect((await readModelSettings()).models).toContain("maple/gemma4-31b");
    expect(await applyModels()).toMatchObject({ failed: 0, strut: true, prices: true });
    expect(configsOf(0)).toContainEqual(["maple", ["gemma4-31b", "gpt-oss-120b"]]);
    expect(fake.state.pricing).toEqual({
      "maple/gemma4-31b": { input_per_mtok: 0.8, output_per_mtok: 2 },
      "maple/gpt-oss-120b": { input_per_mtok: 0.3, output_per_mtok: 1.2 },
      "numes/z-ai/glm-5.3": { input_per_mtok: 0, output_per_mtok: 0 },
    });
    expect(JSON.parse(fake.state.deploymentSecrets.get(STRUT_MODELS)!)).toContain("maple/gemma4-31b");
  });

  it("adds an OpenAI-compatible provider under its own name, at its root address", async () => {
    const state = await addOtherProvider("together", "https://api.together.xyz/v1/", "sk-good-together-2222");
    expect(state).toMatchObject({ id: "together", strut: "together", kind: "other", baseUrl: "https://api.together.xyz", check: { ok: true } });
    expect(fake.state.customProviders.get("together")).toEqual({ base_url: "https://api.together.xyz", base_provider_type: "openai" });
    expect((await providerStates()).find((s) => s.id === "together")).toMatchObject({ kind: "other", preview: "sk-****2222" });
    await expect(addOtherProvider("together", "https://x.test", "sk-good")).rejects.toThrow("already has a provider");
  });

  it("refuses a name that is taken or would not start a model name, and takes the provider back out when its key is refused", async () => {
    expect(otherNameProblem("maple")).toContain("taken");
    expect(otherNameProblem("mistral")).toContain("taken");
    expect(otherNameProblem("My Provider")).toContain("lowercase");
    expect(otherNameProblem("acme-ai")).toBeUndefined();
    await expect(addOtherProvider("acme-ai", "https://acme.test", "")).rejects.toThrow("must not be empty");
    expect(fake.state.customProviders.has("acme-ai")).toBe(false);
  });

  it("prices a typed model of an added provider, and lets it on everyone's key", async () => {
    const settings = await readModelSettings();
    await saveModelSettings({
      models: [...settings.models!, "together/llama-4"],
      defaultModel: settings.defaultModel,
      prices: { "together/llama-4": { input: 0.5, output: 1.5 } },
    });
    await applyModels();
    expect(fake.state.pricing).toMatchObject({ "together/llama-4": { input_per_mtok: 0.5, output_per_mtok: 1.5 } });
    expect(configsOf(0)).toContainEqual(["together", ["llama-4"]]);
    const view = await modelsView();
    const together = view.groups!.find((g) => g.provider.id === "together")!;
    expect(together.models).toEqual([{ name: "together/llama-4", modelId: "llama-4", price: { input: 0.5, output: 1.5 }, allowed: true, isDefault: false }]);
    expect(view.groups!.find((g) => g.provider.id === "maple")!.models[0]).toMatchObject({ price: { input: 0.8, output: 2 } });
  });

  it("syncs a Tinker checkpoint model ID with semicolons to virtual keys and STRUT_MODELS", async () => {
    const checkpointId =
      "Qwen/Qwen4-35B-A3B:peft:262144:serving;tinker://065d1a02-1004-5f4a-a1b2-751e20f1b423:train:0/sampler_weights/strut-work-cycle2-sft";
    const fullName = `tinker/${checkpointId}`;
    await addOtherProvider("tinker", "https://tinker.thinkingmachines.dev/services/tinker-prod/oai/api/v1", "sk-good-tinker-3333");
    const before = await readModelSettings();
    const parsed = parseModelsForm(
      { ticked: before.models!, other: fullName, default: before.defaultModel! },
      new Set((await providerStates()).map((s) => s.strut)),
      before.prices,
    );
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) throw new Error(parsed.error);
    await saveModelSettings(parsed);
    expect(await applyModels()).toMatchObject({ failed: 0, strut: true, prices: true });
    expect(configsOf(0)).toContainEqual(["tinker", [checkpointId]]);
    expect(JSON.parse(fake.state.deploymentSecrets.get(STRUT_MODELS)!)).toContain(fullName);
    const view = await modelsView();
    const tinker = view.groups!.find((g) => g.provider.id === "tinker")!;
    expect(tinker.models).toContainEqual({ name: fullName, modelId: checkpointId, allowed: true, isDefault: false });
    await saveModelSettings(before);
    await removeProviderKey("tinker");
    await applyModels();
  });

  it("removes a custom provider whole, and it leaves everyone's key", async () => {
    await removeProviderKey("together");
    expect(fake.state.customProviders.has("together")).toBe(false);
    await applyModels();
    expect(configsOf(0).map(([p]) => p)).not.toContain("together");
    await removeProviderKey("maple");
    expect(fake.state.customProviders.has("maple")).toBe(false);
    expect((await providerStates()).find((s) => s.id === "maple")).toMatchObject({ kind: "known", preview: "" });
  });

  it("says the gateway took no prices when it predates the route", async () => {
    fake.state.pricing = null;
    try {
      expect((await applyModels()).prices).toBe(false);
    } finally {
      fake.state.pricing = {};
    }
  });
});

describe("ensureGatewayLogRetention", () => {
  it("sets 60 days once, sending the rest of the client config back as it was", async () => {
    expect(await ensureGatewayLogRetention()).toBe("set");
    expect(fake.state.clientConfig).toEqual({ log_retention_days: 60, enable_logging: true, disable_content_logging: false, drop_excess_requests: false });
    expect(await ensureGatewayLogRetention()).toBe("kept");
  });
});

describe("providers given at install", () => {
  const give = (v: unknown) => {
    process.env.STADEUM_MODEL_PROVIDERS = JSON.stringify(v);
  };
  const share = (v: unknown) => {
    process.env.STADEUM_SHARED_MODEL_PROVIDERS = JSON.stringify(v);
  };
  const net = (p: string) => fake.state.providerNetwork.get(p)!;
  afterAll(() => {
    delete process.env.STADEUM_MODEL_PROVIDERS;
    delete process.env.STADEUM_SHARED_MODEL_PROVIDERS;
  });

  it("writes nothing when none is given", async () => {
    delete process.env.STADEUM_MODEL_PROVIDERS;
    expect(await applyGivenProviders()).toBe(0);
  });

  it("writes each one's address and key; the gateway checks the key, and the page shows it as given", async () => {
    give([
      { provider: "openai", key: "sk-good-given-openai", url: "https://models.example.com/openai/" },
      { provider: "openrouter", key: "sk-good-given-openrouter" },
    ]);
    const before = slot("openai");
    expect(await applyGivenProviders()).toBe(2);
    // The address, with the rest of the network settings sent back as they were.
    expect(net("openai")).toEqual({
      default_request_timeout_in_seconds: 30,
      max_retries: 0,
      retry_backoff_initial: 500,
      retry_backoff_max: 5000,
      base_url: "https://models.example.com/openai",
    });
    expect(net("openrouter").base_url).toBeUndefined();
    // The key replaces the env slot in place, as a pasted one does.
    expect(fake.state.providerKeys.get("openai")).toHaveLength(1);
    expect(slot("openai")).toMatchObject({ id: before.id, name: before.name, value: "sk-good-given-openai" });
    const states = await providerStates();
    expect(states.find((s) => s.id === "openai")).toMatchObject({ given: true, baseUrl: "https://models.example.com/openai", check: { ok: true } });
    expect(states.find((s) => s.id === "openrouter")).toMatchObject({ given: true, check: { ok: true } });
    expect(states.find((s) => s.id === "openrouter")!.baseUrl).toBeUndefined();
    expect(states.find((s) => s.id === "gemini")!.given).toBeUndefined();
  });

  it("refuses an admin's removal, and still tests the key", async () => {
    await expect(removeProviderKey("openai")).rejects.toThrow(GIVEN_REFUSAL);
    expect(slot("openai").value).toBe("sk-good-given-openai");
    expect(await checkProviderKey("openai")).toMatchObject({ check: { ok: true } });
  });

  it("puts back what the gateway lost, and leaves an address that is already right", async () => {
    const openrouterNet = net("openrouter");
    fake.state.providerNetwork.set("openai", { default_request_timeout_in_seconds: 30 });
    slot("openai").value = { value: "", ref: "env.OPENAI_API_KEY", type: "env" };
    expect(await applyGivenProviders()).toBe(2);
    expect(net("openai")).toEqual({ default_request_timeout_in_seconds: 30, base_url: "https://models.example.com/openai" });
    expect(slot("openai").value).toBe("sk-good-given-openai");
    expect(net("openrouter")).toBe(openrouterNet);
  });

  it("gives an address on the box's network the gateway's leave, and dropping it gives the provider its own back", async () => {
    give([{ provider: "openai", key: "sk-good-given-openai", url: "http://models:8080" }]);
    await applyGivenProviders();
    expect(net("openai")).toMatchObject({ base_url: "http://models:8080", allow_private_network: true });
    give([{ provider: "openai", key: "sk-good-given-openai" }]);
    await applyGivenProviders();
    expect(net("openai").base_url).toBeUndefined();
    expect(net("openai").allow_private_network).toBeUndefined();
  });

  it("takes an admin's own key in place of the host's, at the provider's own address, and upkeep leaves it", async () => {
    give([{ provider: "openai", key: "sk-good-given-openai", url: "https://models.example.com/openai" }]);
    await applyGivenProviders();
    const state = await setProviderKey("openai", "sk-good-mine-openai");
    expect(state).toMatchObject({ given: true, own: true, preview: "sk-****enai", check: { ok: true } });
    expect(fake.state.providerKeys.get("openai")).toHaveLength(1);
    expect(slot("openai").value).toBe("sk-good-mine-openai");
    expect(net("openai").base_url).toBeUndefined();
    expect([...(await ownKeys())]).toEqual(["openai"]);
    // Upkeep leaves it, and the page shows it as the admin's, without the host's address.
    expect(await applyGivenProviders()).toBe(0);
    expect(slot("openai").value).toBe("sk-good-mine-openai");
    expect(net("openai").base_url).toBeUndefined();
    const shown = (await providerStates()).find((s) => s.id === "openai")!;
    expect(shown).toMatchObject({ given: true, own: true });
    expect(shown.baseUrl).toBeUndefined();
    // Replaced again, it stays the admin's; removing it is still refused.
    expect(await setProviderKey("openai", "sk-wrong-mine")).toMatchObject({ own: true, check: { ok: false } });
    await expect(removeProviderKey("openai")).rejects.toThrow(GIVEN_REFUSAL);
  });

  it("takes the host's key back: its address and key, at once, and upkeep's again", async () => {
    const state = await restoreGivenKey("openai");
    expect(state).toMatchObject({ given: true, baseUrl: "https://models.example.com/openai", check: { ok: true } });
    expect(state.own).toBeUndefined();
    expect(slot("openai").value).toBe("sk-good-given-openai");
    expect(net("openai").base_url).toBe("https://models.example.com/openai");
    expect((await ownKeys()).size).toBe(0);
    expect(await applyGivenProviders()).toBe(1);
    await expect(restoreGivenKey("gemini")).rejects.toThrow("Your host gives no key");
  });

  it("puts the host's key back when the gateway refuses the admin's", async () => {
    const c = await governanceClient();
    vi.spyOn(c, "updateProviderKey").mockRejectedValueOnce(new Error("refused"));
    await expect(setProviderKey("openai", "sk-good-mine-openai", c)).rejects.toThrow("refused");
    expect(slot("openai").value).toBe("sk-good-given-openai");
    expect(net("openai").base_url).toBe("https://models.example.com/openai");
    expect((await ownKeys()).size).toBe(0);
  });

  it("adds Numes, given to every box, to the gateway at its own address beside the box's own, and allows its models the first time, as a pasted key's are", async () => {
    const settings = await readModelSettings();
    await saveModelSettings({ ...settings, models: settings.models!.filter((m) => !m.startsWith("numes/")) });
    expect(fake.state.customProviders.has("numes")).toBe(false);
    share([{ provider: "numes", key: "sk-good-given-numes" }]);
    const first: string[] = [];
    const allow = async (p: string) => {
      first.push(p);
      await allowProviderModels(p);
    };
    // The box's own OpenAI, and every box's Numes: only Numes is new.
    expect(await applyGivenProviders(allow)).toBe(2);
    expect(slot("openai").value).toBe("sk-good-given-openai");
    expect(fake.state.customProviders.get("numes")).toEqual({ base_url: "https://api.numes.ai/api", base_provider_type: "openai" });
    expect(fake.state.providerKeys.get("numes")).toMatchObject([{ name: "numes-key-1", value: "sk-good-given-numes", models: ["*"] }]);
    expect(first).toEqual(["numes"]);
    expect((await readModelSettings()).models).toContain("numes/z-ai/glm-5.3");
    expect((await providerStates()).find((s) => s.id === "numes")).toMatchObject({ kind: "known", given: true, preview: "sk-****umes", check: { ok: true } });
    await expect(removeProviderKey("numes")).rejects.toThrow(GIVEN_REFUSAL);
    // It has its key now: upkeep writes it again, and leaves its models as the admin has them.
    await saveModelSettings({ ...(await readModelSettings()), models: settings.models!.filter((m) => !m.startsWith("numes/")) });
    expect(await applyGivenProviders(allow)).toBe(2);
    expect(first).toEqual(["numes"]);
    expect((await readModelSettings()).models).not.toContain("numes/z-ai/glm-5.3");
  });

  it("sends Numes' calls to the host's address, and an admin's own key back to Numes itself", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // The box's own list wins over every box's.
    give([{ provider: "numes", key: "sk-good-given-numes", url: "https://models.example.com/numes/" }]);
    expect(await applyGivenProviders()).toBe(1);
    const numes = () => fake.state.customProviders.get("numes")!;
    expect(numes()).toEqual({ base_url: "https://models.example.com/numes", base_provider_type: "openai" });
    expect(await setProviderKey("numes", "sk-good-mine-numes")).toMatchObject({ kind: "known", given: true, own: true, check: { ok: true } });
    expect(numes().base_url).toBe("https://api.numes.ai/api");
    expect(fake.state.providerKeys.get("numes")).toMatchObject([{ value: "sk-good-mine-numes" }]);
    expect(await restoreGivenKey("numes")).toMatchObject({ given: true, baseUrl: "https://models.example.com/numes", check: { ok: true } });
    expect(numes().base_url).toBe("https://models.example.com/numes");
    expect(fake.state.providerKeys.get("numes")).toMatchObject([{ value: "sk-good-given-numes" }]);
  });
});

describe("Anthropic without a key", () => {
  const ORG = "0d6f2c3a-1b2c-4d5e-8f90-123456789abc";
  const good = { organizationId: ORG, ruleId: "fdrl_good1", serviceAccountId: "svac_box1" };
  afterAll(() => {
    delete process.env.STADEUM_MODEL_PROVIDERS;
  });

  it("writes the federation on Anthropic's key slot, with no value, and the gateway checks it", async () => {
    const before = slot("anthropic");
    const state = await setProviderFederation("anthropic", { ...good, workspaceId: "wrkspc_main" });
    expect(state).toMatchObject({ id: "anthropic", preview: "", federation: { ...good, workspaceId: "wrkspc_main" }, check: { ok: true } });
    const keys = fake.state.providerKeys.get("anthropic")!;
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({
      id: before.id,
      name: "anthropic-key-1",
      value: "",
      anthropic_key_config: {
        workload_identity: {
          federation_rule_id: "fdrl_good1",
          organization_id: ORG,
          service_account_id: "svac_box1",
          workspace_id: "wrkspc_main",
          identity_source: { type: "file", path: IDENTITY_TOKEN_FILE },
        },
      },
    });
    // It counts as a key: strut is told Anthropic's models are there.
    expect(keyedProviders(await providerStates()).has("anthropic")).toBe(true);
    expect((await checkProviderKey("anthropic")).check).toEqual({ ok: true });
  });

  it("shows a rule Anthropic refuses as refused, in the gateway's words", async () => {
    const state = await setProviderFederation("anthropic", { ...good, ruleId: "fdrl_wrong" });
    expect(state.check).toEqual({ ok: false, detail: expect.stringContaining("not accepted by any federation rule") });
  });

  it("refuses malformed IDs, and any provider but Anthropic, writing nothing", async () => {
    const was = JSON.stringify(slot("anthropic"));
    await expect(setProviderFederation("anthropic", { ...good, organizationId: "acme" })).rejects.toThrow("organization ID is a UUID");
    await expect(setProviderFederation("anthropic", { ...good, ruleId: "rule1" })).rejects.toThrow("starts fdrl_");
    await expect(setProviderFederation("anthropic", { ...good, serviceAccountId: "" })).rejects.toThrow("starts svac_");
    await expect(setProviderFederation("anthropic", { ...good, workspaceId: "main" })).rejects.toThrow("starts wrkspc_");
    await expect(setProviderFederation("openai", good)).rejects.toThrow("Only Anthropic");
    expect(JSON.stringify(slot("anthropic"))).toBe(was);
  });

  it("a key pasted over it wins, though the gateway keeps the federation beside it", async () => {
    await setProviderFederation("anthropic", good);
    const state = await setProviderKey("anthropic", "sk-good-anthropic-9876");
    expect(state).toMatchObject({ preview: "sk-****9876", check: { ok: true } });
    expect(state.federation).toBeUndefined();
    expect(slot("anthropic").anthropic_key_config?.workload_identity?.federation_rule_id).toBe("fdrl_good1");
  });

  it("removing it takes the federated key out", async () => {
    await setProviderFederation("anthropic", good);
    await removeProviderKey("anthropic");
    const anthropic = (await providerStates()).find((p) => p.id === "anthropic")!;
    expect(anthropic.preview).toBe("");
    expect(anthropic.federation).toBeUndefined();
    expect(fake.state.providerKeys.get("anthropic")).toHaveLength(0);
  });

  it("is given at install, as a host's federation: written by upkeep, shown as given; an admin's own key takes its place until the host's is back", async () => {
    process.env.STADEUM_MODEL_PROVIDERS = JSON.stringify([
      { provider: "anthropic", federation: { organization_id: ORG, federation_rule_id: "fdrl_good2", service_account_id: "svac_box2" } },
    ]);
    expect(await applyGivenProviders()).toBe(1);
    expect(slot("anthropic")).toMatchObject({ value: "", anthropic_key_config: { workload_identity: { federation_rule_id: "fdrl_good2" } } });
    const anthropic = (await providerStates()).find((p) => p.id === "anthropic")!;
    expect(anthropic).toMatchObject({ given: true, federation: { ruleId: "fdrl_good2", serviceAccountId: "svac_box2" }, check: { ok: true } });
    await expect(removeProviderKey("anthropic")).rejects.toThrow(GIVEN_REFUSAL);
    // The admin's own key: upkeep and the recheck leave it alone.
    expect(await setProviderKey("anthropic", "sk-good-mine-1234")).toMatchObject({ own: true, preview: "sk-****1234", check: { ok: true } });
    expect(await applyGivenProviders()).toBe(0);
    expect(await recheckGivenFederation()).toBe(true);
    expect((await providerStates()).find((p) => p.id === "anthropic")).toMatchObject({ given: true, own: true, preview: "sk-****1234" });
    // Their own federation in its place, the same way.
    expect(await setProviderFederation("anthropic", good)).toMatchObject({ own: true, federation: { ruleId: "fdrl_good1" } });
    expect(await applyGivenProviders()).toBe(0);
    // The host's back.
    expect(await restoreGivenKey("anthropic")).toMatchObject({ given: true, federation: { ruleId: "fdrl_good2" }, check: { ok: true } });
    expect((await ownKeys()).size).toBe(0);
    delete process.env.STADEUM_MODEL_PROVIDERS;
  });

  it("given to a new box, is refused until Anthropic has read the gateway's key set, then checked again and found working", async () => {
    process.env.STADEUM_MODEL_PROVIDERS = JSON.stringify([
      { provider: "anthropic", federation: { organization_id: ORG, federation_rule_id: "fdrl_good3", service_account_id: "svac_box3" } },
    ]);
    const anthropic = async () => (await providerStates()).find((p) => p.id === "anthropic")!;
    fake.state.keySetUnread = true;
    try {
      // Upkeep's first write, a minute after the box starts: too early.
      expect(await applyGivenProviders()).toBe(1);
      expect((await anthropic()).check).toEqual({ ok: false, detail: expect.stringContaining("Authentication failed") });
      // Still unread a minute on: still refused, to be looked at again.
      expect(await recheckGivenFederation()).toBe(false);
      fake.state.keySetUnread = false;
      expect(await recheckGivenFederation()).toBe(true);
      expect((await anthropic()).check).toEqual({ ok: true });
      // Working: nothing more is asked of the gateway.
      const checked = slot("anthropic");
      expect(await recheckGivenFederation()).toBe(true);
      expect(slot("anthropic")).toEqual(checked);
    } finally {
      fake.state.keySetUnread = false;
      delete process.env.STADEUM_MODEL_PROVIDERS;
    }
  });

  it("has nothing to check again for a box given a key, or nothing", async () => {
    delete process.env.STADEUM_MODEL_PROVIDERS;
    expect(await recheckGivenFederation()).toBe(true);
    process.env.STADEUM_MODEL_PROVIDERS = JSON.stringify([{ provider: "openai", key: "sk-wrong-given" }]);
    expect(await recheckGivenFederation()).toBe(true);
    delete process.env.STADEUM_MODEL_PROVIDERS;
  });

  it("reads the gateway's issuer and key set from its own documents; none from a gateway that publishes none", async () => {
    const issuer = await gatewayIssuer();
    expect(issuer).toMatchObject({ issuer: "http://mothership.fake.localhost", subject: "mothership", audience: "https://api.anthropic.com" });
    expect(JSON.parse(issuer!.jwks).keys[0]).toMatchObject({ kty: "EC", crv: "P-256", alg: "ES256" });
    expect(JSON.parse(issuer!.jwks).keys[0].d).toBeUndefined();
    const was = fake.state.issuer;
    fake.state.issuer = null;
    try {
      expect(await gatewayIssuer()).toBeNull();
    } finally {
      fake.state.issuer = was;
    }
  });
});
