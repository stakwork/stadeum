import { governanceClient } from "@/lib/mothership/admin-credentials";
import type { BifrostClient } from "@/lib/mothership/bifrost-client";
import { KNOWN_CUSTOM, PROVIDERS, RESERVED_PROVIDER_NAMES } from "@/lib/mothership/constants";
import { BifrostHttpError } from "@/lib/mothership/http";
import type { BifrostKey, BifrostProviderEntry } from "@/lib/mothership/types";
import { federationInput, federationOfKey, federationProblem, type Federation } from "./federation";
import { GIVEN_REFUSAL, givenProviders, ownKeys, setOwnKey, type GivenProvider } from "./given";

/**
 * Each provider's key, in the gateway and nowhere else (docs/models.md).
 * Stadeum writes it through bifrost's admin API and reads back only bifrost's
 * masked preview; the value is never stored here or sent to strut.
 *
 * Three kinds:
 * - built-in (PROVIDERS): in the gateway's baked config.json, with one key
 *   slot read from an env variable stadeum no longer sets. A pasted key
 *   REPLACES that slot under its name: bifrost keeps an edited key across
 *   restarts while config.json is unchanged, and a deleted one comes back
 *   empty at the next start (bifrost lib/config.go, reconcileProviderKeys).
 * - known (KNOWN_CUSTOM: Maple, Numes) and other (any OpenAI-compatible
 *   endpoint an admin names): custom providers, added in two calls (the
 *   provider, then its key: bifrost drops a key sent with the provider) and
 *   removed whole. Strut's model names start with the provider's name, and
 *   bifrost routes `<name>/<id>` on its OpenAI route to it.
 *
 * A provider the box's host gives (models/given.ts) is written by upkeep,
 * with its address when it has one: a built-in, or Maple or Numes, which
 * upkeep adds to the gateway first. An admin can test it, and can set their
 * own key in its place (asOwn), which upkeep then leaves alone until they
 * take the host's back (restoreGivenKey). They can't remove it.
 *
 * Anthropic's key may instead be federated (models/federation.ts): no
 * value, and the IDs of the rule in Anthropic's console that trusts the
 * gateway. It counts as a key everywhere a pasted one does (hasKey).
 */

export type ProviderKind = "builtin" | "known" | "other";

export interface ProviderState {
  /** bifrost's name. */
  id: string;
  /** strut's name for the provider: the first segment of its model names. */
  strut: string;
  label: string;
  kind: ProviderKind;
  /** A custom provider's address (what bifrost appends `/v1/chat/completions` to), or a given one's. */
  baseUrl?: string;
  /** The box's host gives this provider's key. */
  given?: boolean;
  /** A given provider whose key an admin set in place of the host's. */
  own?: boolean;
  /** One line about a known provider. */
  note?: string;
  /** bifrost's masked preview of the key; "" when none is set, or the key is federated. */
  preview: string;
  /** Anthropic's key is federated: the gateway signs for itself, with these IDs. */
  federation?: Federation;
  /** bifrost's last check of the key (listing the provider's models with it), when it made one. */
  check?: { ok: boolean; detail?: string };
  /** A built-in the gateway has no provider for, so no key can be set. */
  missing?: boolean;
}

const previewOf = (k: BifrostKey): string => (typeof k.value === "string" ? k.value : (k.value?.value ?? ""));
/** A key that works when set: a pasted one, or a federated one. */
const isSet = (k: BifrostKey): boolean => !!(previewOf(k) || federationOfKey(k));

/**
 * The provider's own sentence out of bifrost's description, which wraps the
 * provider's body: `provider API error: {"code":…,"error":"Incorrect API key provided…"}`.
 */
export function providerSays(description: string | undefined): string | undefined {
  if (!description) return undefined;
  const body = description.match(/\{.*\}/s)?.[0];
  if (body) {
    try {
      const j = JSON.parse(body) as { error?: unknown; message?: unknown };
      const said = typeof j.error === "string" ? j.error : (j.error as { message?: unknown } | undefined)?.message ?? j.message;
      if (typeof said === "string" && said) return said.slice(0, 300);
    } catch {
      // Not JSON: bifrost's words as they are.
    }
  }
  return description.slice(0, 300);
}

function checkOf(k: BifrostKey | undefined): ProviderState["check"] {
  if (k?.status === "success") return { ok: true };
  if (k?.status === "list_models_failed") return { ok: false, detail: providerSays(k.description) };
  return undefined;
}

async function keysOf(client: BifrostClient, id: string): Promise<BifrostKey[] | null> {
  try {
    return (await client.listProviderKeys(id)).keys ?? [];
  } catch (err) {
    if (err instanceof BifrostHttpError && err.status === 404) return null;
    throw err;
  }
}

/** What a provider is, before its keys are read. */
type Shape = Omit<ProviderState, "preview" | "federation" | "check" | "missing">;

const builtinShape = (id: string): Shape | undefined => {
  const p = PROVIDERS.find((x) => x.id === id);
  return p && { id: p.id, strut: p.strut, label: p.label, kind: "builtin" };
};
const knownShape = (id: string): Shape | undefined => {
  const p = KNOWN_CUSTOM.find((x) => x.id === id);
  return p && { id: p.id, strut: p.strut, label: p.label, kind: "known", baseUrl: p.baseUrl, note: p.note };
};
const otherShape = (e: BifrostProviderEntry): Shape => ({ id: e.name, strut: e.name, label: e.name, kind: "other", baseUrl: e.network_config?.base_url });

function stateOf(shape: Shape, keys: BifrostKey[] | null): ProviderState {
  if (keys === null) return { ...shape, preview: "", ...(shape.kind === "builtin" ? { missing: true } : {}) };
  const set = keys.find(isSet);
  const federation = set && federationOfKey(set);
  return { ...shape, preview: set ? previewOf(set) : "", ...(federation ? { federation } : {}), check: checkOf(set) };
}

/**
 * Every provider stadeum offers, with its key's state: the built-ins, Maple
 * and Numes (set up or not), then each other provider the gateway holds.
 * Throws when the gateway does not answer.
 */
export async function providerStates(client?: BifrostClient): Promise<ProviderState[]> {
  const c = client ?? (await governanceClient());
  const entries = (await c.listProviders()).providers ?? [];
  const has = new Set(entries.map((e) => e.name));
  const others = entries
    .filter((e) => !builtinShape(e.name) && !knownShape(e.name) && e.custom_provider_config)
    .sort((a, b) => a.name.localeCompare(b.name));
  const shapes: Shape[] = [...PROVIDERS.map((p) => builtinShape(p.id)!), ...KNOWN_CUSTOM.map((p) => knownShape(p.id)!), ...others.map(otherShape)];
  const given = new Map(givenProviders().map((g) => [g.id, g]));
  const own = given.size ? await ownKeys() : new Set<string>();
  return Promise.all(
    shapes.map(async (s) => {
      const state = stateOf(s, s.kind === "known" && !has.has(s.id) ? [] : await keysOf(c, s.id));
      const g = given.get(s.id);
      if (!g) return state;
      if (own.has(s.id)) return { ...state, given: true, own: true };
      return { ...state, given: true, ...(g.url ? { baseUrl: g.url } : {}) };
    }),
  );
}

/** The provider has a key: pasted, or federated. */
export const hasKey = (s: ProviderState): boolean => !!(s.preview || s.federation);

/** strut's names of the providers that have a key. */
export const keyedProviders = (states: ProviderState[]) => new Set(states.filter(hasKey).map((s) => s.strut));

/** The custom provider's address as bifrost wants it: a root, without `/v1` or a trailing slash. */
export function rootOf(url: string): string {
  return url.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
}

/**
 * Bifrost refuses a private address (RFC 1918, a single-label docker name)
 * unless the provider allows it: Maple's proxy is `maple:8080` on this
 * box's network. Link-local stays refused whatever the flag.
 */
export function isPrivateHost(url: string): boolean {
  const host = new URL(url).hostname;
  return (
    !host.includes(".") ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === "127.0.0.1"
  );
}

async function ensureCustomProvider(c: BifrostClient, name: string, baseUrl: string): Promise<void> {
  if ((await keysOf(c, name)) !== null) return;
  await c.createProvider({
    provider: name,
    network_config: { base_url: baseUrl, ...(isPrivateHost(baseUrl) ? { allow_private_network: true } : {}) },
    custom_provider_config: { base_provider_type: "openai" },
  });
}

/** What a key holds: a pasted value, or Anthropic's federation. */
type Secret = { value: string } | { federation: Federation };

/**
 * Write the key: replace the provider's first key (a built-in's env slot),
 * or add one. Then bifrost checks it: it lists the provider's models with
 * it, which for a federated key means an exchange at Anthropic.
 */
async function writeKey(c: BifrostClient, shape: Shape, secret: Secret): Promise<ProviderState> {
  const keys = await keysOf(c, shape.id);
  if (keys === null) throw new Error(`The gateway has no ${shape.label} provider.`);
  const slot = keys[0];
  const input = {
    name: slot?.name ?? `${shape.id}-key-1`,
    models: slot?.models?.length ? slot.models : ["*"],
    weight: slot?.weight || 1,
    ...("value" in secret ? { value: secret.value } : { value: "", anthropic_key_config: federationInput(secret.federation) }),
  };
  const written = slot ? await c.updateProviderKey(shape.id, slot.id, input) : await c.createProviderKey(shape.id, input);
  const checked = await c.checkProviderKey(shape.id, written.id).catch(() => written);
  return stateOf(shape, [checked, ...keys.slice(1)]);
}

async function shapeOf(c: BifrostClient, id: string): Promise<Shape | undefined> {
  const known = builtinShape(id) ?? knownShape(id);
  if (known) return known;
  const entry = ((await c.listProviders()).providers ?? []).find((e) => e.name === id && e.custom_provider_config);
  return entry && otherShape(entry);
}

/**
 * Set a provider's key. A known provider (Maple, Numes) is added to the
 * gateway first when it is not there; a given one takes the admin's key in
 * place of the host's (asOwn). Throws when the gateway refuses, or for a
 * provider stadeum does not offer.
 */
export async function setProviderKey(id: string, value: string, client?: BifrostClient): Promise<ProviderState> {
  const c = client ?? (await governanceClient());
  const shape = await shapeOf(c, id);
  if (!shape) throw new Error("Unknown provider.");
  if (shape.kind === "known") await ensureCustomProvider(c, shape.id, shape.baseUrl!);
  return asOwn(c, id, () => writeKey(c, shape, { value }));
}

/**
 * Connect Anthropic without a key: its key becomes a federated one, with
 * the IDs of the rule in Anthropic's console that trusts the gateway. When
 * the host gives Anthropic, this takes the host's place (asOwn). Throws
 * when the IDs are malformed, when the gateway refuses (one too old to
 * federate), or for any other provider.
 */
export async function setProviderFederation(id: string, federation: Federation, client?: BifrostClient): Promise<ProviderState> {
  if (id !== "anthropic") throw new Error("Only Anthropic can be connected without a key.");
  const problem = federationProblem(federation);
  if (problem) throw new Error(problem);
  const c = client ?? (await governanceClient());
  return asOwn(c, id, () => writeKey(c, builtinShape(id)!, { federation }));
}

/** A name an Other provider may take: aieo's rule for a gateway provider (strut src/aieo/resolve.ts), not one taken. */
export function otherNameProblem(name: string): string | undefined {
  if (!/^[a-z0-9]+([._-][a-z0-9]+)*$/.test(name) || name.length > 40) {
    return "Use lowercase letters, digits, and - _ or . only.";
  }
  if (RESERVED_PROVIDER_NAMES.has(name)) return `“${name}” is taken: pick another name.`;
  return undefined;
}

/**
 * Add an OpenAI-compatible provider: the provider, then its key (bifrost
 * drops a key sent with the provider). If the key is refused by the
 * gateway, the provider is taken back out.
 */
export async function addOtherProvider(name: string, baseUrl: string, value: string, client?: BifrostClient): Promise<ProviderState> {
  const c = client ?? (await governanceClient());
  const problem = otherNameProblem(name);
  if (problem) throw new Error(problem);
  if ((await keysOf(c, name)) !== null) throw new Error(`The gateway already has a provider named “${name}”.`);
  const root = rootOf(baseUrl);
  await c.createProvider({
    provider: name,
    network_config: { base_url: root, ...(isPrivateHost(root) ? { allow_private_network: true } : {}) },
    custom_provider_config: { base_provider_type: "openai" },
  });
  try {
    return await writeKey(c, { id: name, strut: name, label: name, kind: "other", baseUrl: root }, { value });
  } catch (err) {
    await c.deleteProvider(name).catch(() => undefined);
    throw err;
  }
}

/** Ask bifrost to check the provider's key again. */
export async function checkProviderKey(id: string, client?: BifrostClient): Promise<ProviderState> {
  const c = client ?? (await governanceClient());
  const shape = await shapeOf(c, id);
  if (!shape) throw new Error("Unknown provider.");
  const keys = await keysOf(c, id);
  const set = keys?.find(isSet);
  if (!keys || !set) return stateOf(shape, keys ?? (shape.kind === "known" ? [] : null));
  const checked = await c.checkProviderKey(id, set.id);
  return stateOf(shape, keys.map((k) => (k.id === set.id ? checked : k)));
}

/**
 * A given federation Anthropic refuses, checked again. A new box's first
 * check comes before Anthropic has read its gateway's key set, which it
 * does within a minute or so of the box first answering, and until then
 * Anthropic refuses the gateway's token (`jwks_unavailable`). Upkeep's
 * next check is six hours on, so the Models page would say Refused all
 * that time, of a key that works. One an admin set their own key for is
 * theirs to test. True once none is refused.
 */
export async function recheckGivenFederation(client?: BifrostClient): Promise<boolean> {
  const federated = givenProviders().filter((g) => g.federation);
  if (!federated.length) return true;
  const own = await ownKeys();
  const c = client ?? (await governanceClient());
  let settled = true;
  for (const g of federated) {
    if (own.has(g.id)) continue;
    if (stateOf(builtinShape(g.id)!, await keysOf(c, g.id)).check?.ok) continue;
    const again = await checkProviderKey(g.id, c).catch(() => undefined);
    if (!again?.check?.ok) settled = false;
  }
  return settled;
}

/**
 * Remove a provider's key. A built-in keeps its slot (its empty env slot
 * comes back at the gateway's next start); a custom provider goes whole.
 */
export async function removeProviderKey(id: string, client?: BifrostClient): Promise<void> {
  if (givenProviders().some((g) => g.id === id)) throw new Error(GIVEN_REFUSAL);
  const c = client ?? (await governanceClient());
  const shape = await shapeOf(c, id);
  if (!shape) throw new Error("Unknown provider.");
  if (shape.kind !== "builtin") {
    if ((await keysOf(c, id)) !== null) await c.deleteProvider(id);
    return;
  }
  for (const k of (await keysOf(c, id)) ?? []) {
    if (isSet(k)) await c.deleteProviderKey(id, k.id);
  }
}

// ── given providers ─────────────────────────────────────────────────────

/**
 * The provider's address: `url`, or the provider's own (a built-in's is no
 * `base_url`, a known one's is its `baseUrl`). Untouched when it already
 * is; the rest of its network settings, and its concurrency, are sent back
 * as read.
 */
async function setAddress(c: BifrostClient, id: string, url?: string): Promise<void> {
  const current = await c.getProvider(id);
  const net = { ...(current.network_config ?? {}) };
  const want = url ? rootOf(url) : knownShape(id)?.baseUrl;
  if ((net.base_url || undefined) === want) return;
  delete net.base_url;
  delete net.allow_private_network;
  if (want) Object.assign(net, { base_url: want }, isPrivateHost(want) ? { allow_private_network: true } : {});
  await c.updateProvider(id, {
    network_config: net,
    concurrency_and_buffer_size: current.concurrency_and_buffer_size,
    ...(current.custom_provider_config ? { custom_provider_config: current.custom_provider_config } : {}),
  });
}

/** A given provider's shape: a built-in, or a known one (given.ts reads no other). */
const givenShape = (id: string): Shape => (builtinShape(id) ?? knownShape(id))!;

/**
 * The host's address and key for the provider, written into the gateway,
 * which then checks the key. A known provider is added to the gateway
 * first when it is not there.
 */
async function writeGiven(c: BifrostClient, g: GivenProvider): Promise<ProviderState> {
  const shape = givenShape(g.id);
  if (shape.kind === "known") await ensureCustomProvider(c, shape.id, g.url ? rootOf(g.url) : shape.baseUrl!);
  await setAddress(c, g.id, g.url);
  return writeKey(c, shape, g.federation ? { federation: g.federation } : { value: g.key });
}

/**
 * Write the admin's key (`write`). For a provider the host gives, it takes
 * the host's place: marked as the admin's first, so upkeep leaves it, and
 * at the provider's own address, since the host's may be an upstream
 * gateway that would not take this key. If the write fails, the host's key
 * goes back.
 */
async function asOwn(c: BifrostClient, id: string, write: () => Promise<ProviderState>): Promise<ProviderState> {
  const g = givenProviders().find((x) => x.id === id);
  if (!g) return write();
  const taking = !(await ownKeys()).has(id);
  try {
    if (taking) {
      await setOwnKey(id, true);
      await setAddress(c, id);
    }
    return { ...(await write()), given: true, own: true };
  } catch (err) {
    if (taking) {
      await setOwnKey(id, false).catch(() => undefined);
      await writeGiven(c, g).catch(() => undefined);
    }
    throw err;
  }
}

/**
 * Take the host's key back in place of the admin's: written into the
 * gateway at once, with its address, as upkeep would. Throws for a provider
 * the host does not give, or when the gateway refuses (upkeep then writes
 * it on its next pass).
 */
export async function restoreGivenKey(id: string, client?: BifrostClient): Promise<ProviderState> {
  const g = givenProviders().find((x) => x.id === id);
  if (!g) throw new Error("Your host gives no key for this provider.");
  const c = client ?? (await governanceClient());
  await setOwnKey(id, false);
  const state = await writeGiven(c, g);
  return { ...state, given: true, ...(g.url ? { baseUrl: g.url } : {}) };
}

/**
 * Write each given provider into the gateway: its address, then its key,
 * which the gateway then checks. Upkeep runs it, so a gateway that lost
 * them (a restart, a restore, a hand edit) gets them back. One an admin set
 * their own key for is left alone. One that fails is logged and the others
 * go on. `firstKey` is told strut's name of each that had no key before
 * (upkeep allows its models, as a pasted key's are). Returns how many were
 * written.
 */
export async function applyGivenProviders(firstKey?: (strut: string) => Promise<unknown>, client?: BifrostClient): Promise<number> {
  const given = givenProviders();
  if (!given.length) return 0;
  const own = await ownKeys();
  const c = client ?? (await governanceClient());
  let written = 0;
  for (const g of given) {
    if (own.has(g.id)) continue;
    let had: boolean;
    try {
      had = !!(await keysOf(c, g.id))?.some(isSet);
      await writeGiven(c, g);
      written++;
    } catch (err) {
      console.warn(`[models] given provider ${g.id} not written: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (!had && firstKey) {
      await firstKey(givenShape(g.id).strut).catch((err) =>
        console.warn(`[models] given provider ${g.id}'s models not allowed: ${err instanceof Error ? err.message : String(err)}`),
      );
    }
  }
  return written;
}
