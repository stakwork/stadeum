import { timingSafeEqual } from "node:crypto";

import { env } from "@/lib/env";

/**
 * The routes for the box's network alone, which Caddy's public site 404s
 * (stack/caddy/Caddyfile), each answering a key of its own
 * (docs/stack-spec.md, "The box's keys"), compared in constant time: ops's
 * `/api/ops/*` (the backup credentials) `STADEUM_OPS_TOKEN`, strut's
 * `/api/mothership/keys` `STRUT_MOTHERSHIP_GRANTS_TOKEN` and
 * `/api/mothership/providers` `STRUT_MOTHERSHIP_PROVIDERS_TOKEN`. None opens
 * another, and strut's admin key opens none but the grants route on a box
 * from before the grants key.
 */
export const hasOpsToken = (authorization: string | null) => bearerIs(authorization, env.opsToken());
export const hasGrantsToken = (authorization: string | null) => bearerIs(authorization, env.grantsToken());
export const hasProvidersToken = (authorization: string | null) => bearerIs(authorization, env.providersToken());

function bearerIs(authorization: string | null, token: string | undefined): boolean {
  const given = /^Bearer (.+)$/.exec(authorization ?? "")?.[1];
  if (!token || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
