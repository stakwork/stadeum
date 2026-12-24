import { parsePeelPubkey } from "@/lib/peel-key";

/**
 * Every setting stadeum-ui reads, in one place. Read at call time (not
 * module load) so tests and phase-2 bootstrap can set env late.
 */

const trimmed = (name: string): string | undefined => {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
};

const stripSlash = (u: string) => u.replace(/\/+$/, "");

/** The first part of an address's host (`peel` for `https://peel.stakwork.ai`): the name a box was given at setup. None for an IP address. */
export function hostName(url: string): string | undefined {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }
  if (!host || host.startsWith("[") || /^[\d.]+$/.test(host)) return undefined;
  return host.split(".")[0] || undefined;
}

export const env = {
  devLogin: () => process.env.STADEUM_DEV_LOGIN === "1",
  /** True only inside a pod (set by the pod runtime; never set in production). */
  pod: () => !!trimmed("POD_NAME"),
  allowedDomains: (): string[] =>
    (trimmed("STADEUM_ALLOWED_DOMAINS") ?? "")
      .split(",")
      .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
      .filter(Boolean),
  /** Additional allowed hosts (or `*.domain` patterns) for synced Peel profile pictures, comma-separated. */
  photoHosts: (): string[] =>
    (trimmed("STADEUM_PHOTO_HOSTS") ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  /** The first admin, named at install: lower-cased, as `admit` compares. */
  adminEmail: () => trimmed("STADEUM_ADMIN_EMAIL")?.toLowerCase(),
  /** The first admin's Peel pubkey (or full Sphinx address), normalized to 66-hex. */
  adminPeelPubkey: () => parsePeelPubkey(trimmed("STADEUM_ADMIN_PEEL_PUBKEY")) ?? undefined,
  orgSlug: () => trimmed("STADEUM_ORG_SLUG") ?? "org",
  /**
   * Shown beside the wordmark, on sign-in and to other Stadeums: STADEUM_ORG_NAME,
   * else the box's name from its address (`peel` for peel.stakwork.ai). Never the
   * slug, which names the org's signing identity and is `org` unless set.
   */
  orgName: () => trimmed("STADEUM_ORG_NAME") ?? hostName(env.publicUrl()) ?? "Your organisation",
  /**
   * Browser tab and link-preview site name: STADEUM_ORG_NAME, else the box's
   * host name capitalized (`Peel` for peel.stakwork.ai), else "Stadeum".
   */
  siteName: () => {
    const org = trimmed("STADEUM_ORG_NAME");
    if (org) return org;
    const host = hostName(env.publicUrl());
    if (!host || host.toLowerCase() === "localhost") return "Stadeum";
    return host[0]!.toUpperCase() + host.slice(1);
  },
  /**
   * The box's keys, one per door (docs/stack-spec.md, "The box's keys"), so
   * holding one opens nothing else. Each falls back to SHARED_API_TOKEN, the
   * one key a box had for all four before them (and a laptop's one key).
   */
  strutApiKey: () => trimmed("STRUT_API_KEY") ?? trimmed("SHARED_API_TOKEN"),
  bifrostProvisioningToken: () => trimmed("BIFROST_PROVISIONING_TOKEN") ?? trimmed("SHARED_API_TOKEN"),
  opsToken: () => trimmed("STADEUM_OPS_TOKEN") ?? trimmed("SHARED_API_TOKEN"),
  /** What strut sends for a grant's key: strut's own key on a strut from before it. */
  grantsToken: () => trimmed("STRUT_MOTHERSHIP_GRANTS_TOKEN") ?? env.strutApiKey(),
  /** The org identity file the stack's bootstrap writes (docs/mothership-spec.md). Set = the stack owns the key. */
  orgKeyFile: () => trimmed("STADEUM_ORG_KEY_FILE"),
  bifrostUrl: () => stripSlash(trimmed("BIFROST_URL") ?? "http://bifrost:8181"),
  bifrostAdminUser: () => trimmed("BIFROST_ADMIN_USER") ?? "admin",
  bifrostAdminPass: () => trimmed("BIFROST_ADMIN_PASS"),
  /** Strut on the network: every API call. */
  strutUrl: () => stripSlash(trimmed("STRUT_URL") ?? "http://strut:3000"),
  /** Where the browser loads strut's UI from, in the frame. Falls back to STRUT_URL. */
  strutPublicUrl: () => stripSlash(trimmed("STRUT_PUBLIC_URL") ?? env.strutUrl()),
  neo4jHttpUrl: () => stripSlash(trimmed("NEO4J_HTTP_URL") ?? "http://neo4j:7474"),
  /** stadeum-ui's own public origin: the Strut embed origin and the trust issuer URL. */
  publicUrl: () => stripSlash(trimmed("AUTH_URL") ?? "http://localhost:3000"),
  /** The format of the delegations stadeum mints, as set: `v2`, `baklava` or none (lib/mothership/delegation.ts reads it). */
  mothershipMint: () => trimmed("MOTHERSHIP_MINT"),
  /** The gateway's public route, for machines outside the box: `mothership.` on stadeum-ui's host (stack/caddy/Caddyfile). */
  mothershipUrl: () => {
    const own = new URL(env.publicUrl());
    return `${own.protocol}//mothership.${own.host}`;
  },
  /** The sign-in bounce's origin, https only (lib/signin-bounce.ts). */
  signinBounce: (): string | undefined => {
    const value = trimmed("STADEUM_SIGNIN_BOUNCE");
    if (!value) return undefined;
    try {
      const url = new URL(value);
      return url.protocol === "https:" ? url.origin : undefined;
    } catch {
      return undefined;
    }
  },
  entra: () =>
    trimmed("AUTH_MICROSOFT_ENTRA_ID_ID")
      ? {
          clientId: trimmed("AUTH_MICROSOFT_ENTRA_ID_ID")!,
          clientSecret: trimmed("AUTH_MICROSOFT_ENTRA_ID_SECRET"),
          issuer: trimmed("AUTH_MICROSOFT_ENTRA_ID_ISSUER"),
        }
      : undefined,
  google: () =>
    trimmed("AUTH_GOOGLE_ID")
      ? { clientId: trimmed("AUTH_GOOGLE_ID")!, clientSecret: trimmed("AUTH_GOOGLE_SECRET") }
      : undefined,
  /** Auth.js's session secret: the connect seam derives its state key from it. */
  authSecret: () => trimmed("AUTH_SECRET"),
  /** The secret strut and stadeum-ui share: strut's bearer on the connect seam's refresh route. */
  connectToken: () => trimmed("CONNECT_TOKEN"),
  /** A connect provider's setting, `CONNECT_<PROVIDER>_<NAME>` (lib/connect.ts names the providers). */
  connect: (provider: string, name: string) => trimmed(`CONNECT_${provider.toUpperCase()}_${name}`),
  /** A host's connect service and this box's client there (lib/connect.ts): all three settings, or none. */
  connectService: (): { url: string; id: string; secret: string } | undefined => {
    const [url, id, secret] = [trimmed("CONNECT_SERVICE_URL"), trimmed("CONNECT_SERVICE_ID"), trimmed("CONNECT_SERVICE_SECRET")];
    return url && id && secret ? { url: url.replace(/\/+$/, ""), id, secret } : undefined;
  },
};
