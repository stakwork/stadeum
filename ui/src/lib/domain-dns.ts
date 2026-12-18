import { Resolver } from "node:dns/promises";
import { getSubdomain } from "tldts";

/**
 * Where an app's own domain points, for the admin who gave it one: the one
 * DNS record it needs to reach this box, and whether it reaches it now.
 * Server-side only. A domain needs nothing else from stadeum: the box's
 * Caddy fetches its certificate at the first request (docs/stack-spec.md,
 * "An app's own domain").
 */

export interface DnsRecord {
  type: "CNAME" | "A";
  /** As a DNS provider asks for it: the part before the registered domain, `@` for the domain itself. */
  name: string;
  value: string;
}

export interface DomainDns {
  domain: string;
  record: DnsRecord;
  /** It reaches this box now. */
  here: boolean;
}

/** What the lookups need: `node:dns`'s Resolver, or a test's stand-in. */
export interface Lookup {
  resolve4(name: string): Promise<string[]>;
  resolveCname(name: string): Promise<string[]>;
}

/**
 * The one record a domain needs. A subdomain is a CNAME to the box's name,
 * which follows the box if its address changes; a registered domain itself
 * (`example.com`, `example.co.uk`) cannot be a CNAME, so it is an A record
 * with the box's address.
 */
export function recordFor(domain: string, boxHost: string, boxIps: string[]): DnsRecord {
  const sub = getSubdomain(domain);
  if (sub) return { type: "CNAME", name: sub, value: boxHost };
  return { type: "A", name: "@", value: boxIps[0] ?? `the IP address of ${boxHost}` };
}

const bare = (name: string) => name.toLowerCase().replace(/\.$/, "");

/** Whether the domain reaches the box now: its CNAME names the box, or its addresses are the box's. */
export async function pointsHere(domain: string, boxHost: string, boxIps: string[], dns: Lookup): Promise<boolean> {
  const cname = await dns.resolveCname(domain).catch(() => []);
  if (cname.some((c) => bare(c) === bare(boxHost))) return true;
  if (!boxIps.length) return false;
  const ips = await dns.resolve4(domain).catch(() => []);
  return ips.some((ip) => boxIps.includes(ip));
}

/** Each domain's record and whether it points here, looked up now. A lookup that fails or takes over two seconds counts as not yet. */
export async function domainDns(domains: string[], publicUrl: string, dns: Lookup = new Resolver({ timeout: 2000, tries: 1 })): Promise<DomainDns[]> {
  if (!domains.length) return [];
  const boxHost = new URL(publicUrl).hostname.toLowerCase();
  const boxIps = await dns.resolve4(boxHost).catch(() => []);
  return Promise.all(
    domains.map(async (domain) => ({ domain, record: recordFor(domain, boxHost, boxIps), here: await pointsHere(domain, boxHost, boxIps, dns) })),
  );
}
