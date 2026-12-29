import { z } from "zod";

import { db } from "@/lib/db";
import { MothershipConfigError } from "@/lib/mothership/admin-credentials";
import { isAdmin } from "@/lib/roles";
import { getModelCatalog } from "@/lib/strut/client";
import { allowModels, applyModels } from "./apply";
import { isModelName, type TypedPrice } from "./plan";
import { addOtherProvider, isPrivateHost, otherNameProblem, providerStates } from "./providers";

/**
 * A model provider strut adds, from a key a person stored in strut
 * (`/api/mothership/providers`; strut `plans/add-model-provider.md`). It is
 * the Models page's "Add a provider" and what that form leaves to the
 * admin, in one call: the gateway's custom provider and its key, the models
 * strut's catalog knows for it and the ones strut lists, with their prices,
 * on the saved list, then every person's key and strut follow
 * (applyModels).
 *
 * Strut sends it only from a step an admin there approved, and the person
 * must be an admin here too. It is narrower than the form, since the
 * request comes from code an assistant drove: only an https:// name on the
 * public internet (the form allows Maple's proxy on this box's network), and
 * never a provider that is there already (changing a key stays on the page).
 * The key goes to the gateway alone: it is in no answer and no log.
 */

const price = z.object({
  input: z.number().min(0).max(99_999),
  output: z.number().min(0).max(99_999),
});

/** What strut sends. Models are the provider's own ids; their names here are `<name>/<id>`. */
export const addProviderRequest = z.object({
  name: z.string().trim().toLowerCase(),
  address: z.string().trim().max(500, "address: too long"),
  key: z
    .string()
    .trim()
    .min(1, "key: empty")
    .max(1000, "key: too long")
    .regex(/^\S+$/, "key: keys don't have spaces"),
  allow: z.array(z.string().trim().min(1).max(200)).max(50, "allow: at most 50 models").default([]),
  prices: z.record(z.string(), price).default({}),
});
export type AddProviderRequest = z.input<typeof addProviderRequest>;

/** What strut gets back. */
export interface AddedProvider {
  provider: string;
  /** The gateway's check of the key (it lists the provider's models with it); null when it made none. */
  working: boolean | null;
  /** The provider's reason, when it refused the key. */
  reason?: string;
  /** The models people may now use from it, by their names here. */
  allowed: string[];
}

/** A refusal strut can act on: the request (400), the person (403), a provider there already (409). */
export class AddProviderError extends Error {
  constructor(
    public readonly status: 400 | 403 | 409,
    message: string,
  ) {
    super(message);
  }
}

/** An address the route takes: https://, a name, and none on this box's network or any other private one. */
export function addressProblem(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return "address: not a URL";
  }
  if (url.protocol !== "https:") return "address: https:// only";
  if (url.username || url.password) return "address: no name or password in it";
  const host = url.hostname;
  // The URL parser writes every IPv4 form as a.b.c.d, and IPv6 in brackets.
  if (/^\d+(\.\d+){3}$/.test(host) || host.startsWith("[")) return "address: the provider's name, not an IP address";
  if (isPrivateHost(address) || /\.(localhost|local|internal)$/.test(host)) return "address: not a name on a private network";
  return undefined;
}

export async function addProviderFor(actor: string, input: z.output<typeof addProviderRequest>): Promise<AddedProvider> {
  const user = await db.user.findUnique({ where: { actor }, select: { role: true } });
  if (!user || !isAdmin(user.role)) throw new AddProviderError(403, "only an admin here adds a model provider");

  const { name, address, key } = input;
  const named = otherNameProblem(name);
  if (named) throw new AddProviderError(400, `name: ${named}`);
  const where = addressProblem(address);
  if (where) throw new AddProviderError(400, where);
  const listed = input.allow.map((id) => `${name}/${id}`);
  const bad = listed.find((n) => !isModelName(n, new Set([name])));
  if (bad) throw new AddProviderError(400, `allow: “${bad.slice(name.length + 1)}” is not a model id`);
  const unlisted = Object.keys(input.prices).find((id) => !input.allow.includes(id));
  if (unlisted) throw new AddProviderError(400, `prices: “${unlisted}” is not in allow`);

  if ((await providerStates()).some((s) => s.id === name || s.strut === name)) {
    throw new AddProviderError(409, `the gateway has a provider named “${name}” already: change its key on the Models page`);
  }
  // Before anything is made: strut is the caller, so it answers.
  const catalog = await getModelCatalog();

  const state = await addOtherProvider(name, address, key).catch((err: unknown) => {
    throw withoutKey(err, key);
  });
  const allowed = [...new Set([...catalog.models.filter((m) => m.provider === name).map((m) => m.name), ...listed])];
  const prices: Record<string, TypedPrice> = Object.fromEntries(Object.entries(input.prices).map(([id, p]) => [`${name}/${id}`, p]));
  await allowModels(allowed, prices, catalog).catch((err: unknown) => {
    // The provider is there, so asking again is a 409: say where to finish.
    throw new Error(`${name} was added, but its models were not allowed (${err instanceof Error ? err.message : String(err)}): allow them on the Models page`);
  });
  // As the page's: the next upkeep pass retries a failure.
  await applyModels().catch((err) => console.warn(`[models] apply failed: ${err instanceof Error ? err.message : String(err)}`));

  const working = state.check ? state.check.ok : null;
  console.info(
    `[models] ${actor} added the provider ${name} (${new URL(address).host}) from strut, allowing ${allowed.join(", ") || "no models"}${working === false ? "; its key was refused" : ""}`,
  );
  return {
    provider: name,
    working,
    ...(working === false && state.check?.detail ? { reason: state.check.detail.split(key).join("[the key]") } : {}),
    allowed,
  };
}

/** The gateway's or the provider's words, should they ever repeat the key. */
function withoutKey(err: unknown, key: string): unknown {
  if (!(err instanceof Error) || !err.message.includes(key)) return err;
  return new Error(err.message.split(key).join("[the key]"));
}

/** A failure, in strut's terms: its request or the person (400, 403, 409), the gateway's setup (503), the gateway or strut (502). */
export function addProviderRefusal(err: unknown): Response {
  if (err instanceof AddProviderError) return Response.json({ error: err.message }, { status: err.status });
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof MothershipConfigError) return Response.json({ error: message }, { status: 503 });
  console.warn(`[models] add a provider: ${message}`);
  return Response.json({ error: message }, { status: 502 });
}
