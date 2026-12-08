import { db } from "@/lib/db";
import { KNOWN_CUSTOM, PROVIDERS } from "@/lib/mothership/constants";
import { federationOfFields, federationProblem, type Federation } from "./federation";

/**
 * Providers the box's host gives at install (`STADEUM_MODEL_PROVIDERS`;
 * docs/models.md, "Providers given at install"): a host that pays for a
 * box's models gives it a key, and an address when the calls go somewhere
 * other than the provider itself (an upstream gateway, a company's proxy).
 *
 *   STADEUM_MODEL_PROVIDERS='[{"provider":"anthropic","key":"sk-…","url":"https://models.example.com/anthropic"}]'
 *
 * `provider` is one of the built-ins, by the gateway's name (anthropic,
 * openai, gemini, xai, openrouter), or Maple or Numes (maple, numes), which
 * upkeep adds to the gateway first, as a pasted key does; `url` is
 * optional. Anthropic may be given `federation` in place of `key`: the IDs
 * of the rule in Anthropic's console that trusts the box's gateway
 * (models/federation.ts), none of them a secret.
 *
 *   STADEUM_MODEL_PROVIDERS='[{"provider":"anthropic","federation":{"organization_id":"…","federation_rule_id":"fdrl_…","service_account_id":"svac_…","workspace_id":"wrkspc_…"}}]'
 *
 * `STADEUM_SHARED_MODEL_PROVIDERS` is a second list of the same kind, for a
 * host that gives every box the same key (a Numes account, say) beside
 * each box's own: it can change on every box at once without touching the
 * box's own list. An entry for a provider the box's own list gives is left
 * out.
 *
 * Upkeep writes each into the gateway (models/providers.ts,
 * applyGivenProviders), and the Models page shows it as given. An admin may
 * set their own key in its place (ownKeys below): upkeep then leaves it
 * alone until they take the host's back. An entry that cannot be read is
 * left out, with a line in the log.
 */
export type GivenProvider = {
  /** The gateway's name for the provider. */
  id: string;
  /** Where the provider's calls go instead of the provider itself: a root, without a trailing slash. */
  url?: string;
} & ({ key: string; federation?: undefined } | { key?: undefined; federation: Federation });

/** What a host may give: the built-ins, then Maple and Numes. */
const offered = new Set<string>([...PROVIDERS, ...KNOWN_CUSTOM].map((p) => p.id));

export function givenProviders(
  raw = process.env.STADEUM_MODEL_PROVIDERS,
  shared = process.env.STADEUM_SHARED_MODEL_PROVIDERS,
): GivenProvider[] {
  const given = new Map<string, GivenProvider>();
  readList("STADEUM_MODEL_PROVIDERS", raw, given);
  readList("STADEUM_SHARED_MODEL_PROVIDERS", shared, given);
  return [...given.values()];
}

/** One list's entries, into `given`; each it can't use is left out, with a line in the log. */
function readList(name: string, raw: string | undefined, given: Map<string, GivenProvider>): void {
  if (!raw?.trim()) return;
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    console.warn(`[models] ${name} is not JSON: no provider is given there.`);
    return;
  }
  if (!Array.isArray(list)) {
    console.warn(`[models] ${name} is not a list: no provider is given there.`);
    return;
  }
  for (const [i, entry] of list.entries()) {
    const e = (entry ?? {}) as { provider?: unknown; key?: unknown; url?: unknown; federation?: unknown };
    const id = typeof e.provider === "string" ? e.provider.trim() : "";
    const key = typeof e.key === "string" ? e.key.trim() : "";
    const url = typeof e.url === "string" ? e.url.trim().replace(/\/+$/, "") : "";
    const fed = e.federation && typeof e.federation === "object" ? (e.federation as Record<string, unknown>) : undefined;
    const federation = fed
      ? federationOfFields({ organizationId: fed.organization_id, ruleId: fed.federation_rule_id, serviceAccountId: fed.service_account_id, workspaceId: fed.workspace_id })
      : undefined;
    const problem = !offered.has(id)
      ? `"${id}" is not one of ${[...offered].join(", ")}`
      : federation && id !== "anthropic"
        ? "only anthropic can be given federation"
        : federation && e.key !== undefined
          ? "it has both a key and federation"
          : federation && e.url !== undefined
            ? "federation takes no url: the gateway's identity token goes to Anthropic itself"
          : federation
            ? federationProblem(federation)?.replace(/\.$/, "")
            : !key || /\s/.test(key)
              ? "it has no key"
              : undefined;
    const later =
      problem ??
      (url && !/^https?:\/\/[^\s/]+/.test(url) ? "its url is not http(s)" : given.has(id) ? `${id} is given twice` : undefined);
    if (later) {
      console.warn(`[models] ${name} entry ${i + 1} left out: ${later}.`);
      continue;
    }
    given.set(id, federation ? { id, federation, ...(url ? { url } : {}) } : { id, key, ...(url ? { url } : {}) });
  }
}

/** The gateway's names of the given providers. */
export const givenIds = (): Set<string> => new Set(givenProviders().map((g) => g.id));

/** What an admin reads when they try to remove a given provider's key: they take the host's back instead. */
export const GIVEN_REFUSAL = "Your host gives this key, so it can’t be removed.";

/**
 * The given providers whose key an admin set in place of the host's (the
 * Org row's `ownKeys`). One the host no longer gives stays listed: given
 * again, it is still the admin's.
 */
export async function ownKeys(): Promise<Set<string>> {
  const org = await db.org.findUnique({ where: { id: "org" }, select: { ownKeys: true } });
  try {
    const v = JSON.parse(org?.ownKeys ?? "[]") as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** Mark the provider's key as the admin's own (true) or the host's again (false). */
export async function setOwnKey(id: string, own: boolean): Promise<void> {
  const ids = await ownKeys();
  if (own) ids.add(id);
  else ids.delete(id);
  const data = { ownKeys: ids.size ? JSON.stringify([...ids].sort()) : null };
  await db.org.upsert({ where: { id: "org" }, create: { id: "org", ...data }, update: data });
}
