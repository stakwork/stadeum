import type { PublicViewNeeds, PublicViewRecord } from "@/lib/strut/client";

/**
 * An app in strut's public view, as an admin changes it from the app's
 * page: made public with what its live version needs, taken out, and its
 * own domains. `typedDomains` and `withNeeds` are strut's
 * (`web/src/public-view.ts`, `src/public-view.ts`), so this page and
 * strut's own Public view tab write the same record.
 *
 * A domain needs nothing from stadeum but the record: the box's Caddy
 * fetches a certificate for any name a public app lists, asking strut
 * first (`stack/caddy/Caddyfile`, docs/stack-spec.md "An app's own domain").
 */

/** A host name as strut takes one (`src/public-surface.ts`'s `HOST`). */
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The domains typed into the box: split on commas or spaces, lowercase,
 *  each once. A pasted address is cut down to its host. */
export function typedDomains(text: string): string[] {
  const hosts = text
    .split(/[\s,]+/)
    .map((t) => t.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, ""))
    .filter(Boolean);
  return [...new Set(hosts)];
}

/** The box's own three names (`stack/caddy/Caddyfile`), which never reach an app. */
export function ownNames(publicUrl: string): string[] {
  let host: string;
  try {
    host = new URL(publicUrl).hostname.toLowerCase();
  } catch {
    return [];
  }
  return [host, `strut.${host}`, `mothership.${host}`];
}

/** Why these domains can't be the app's, in words a person reads; none when they can. */
export function domainProblem(domains: string[], app: string, record: PublicViewRecord, own: string[], titleOf: (name: string) => string): string | undefined {
  for (const d of domains) {
    if (!HOST.test(d)) return `“${d}” isn’t a domain name.`;
    if (own.includes(d)) return `${d} is this Stadeum’s own address.`;
    const other = record.apps.find((a) => a.name !== app && a.domains?.includes(d));
    if (other) return `${d} is already ${titleOf(other.name)}’s domain.`;
  }
  return undefined;
}

/** The record with the app's domains; none takes the list away. */
export function setDomains(record: PublicViewRecord, app: string, domains: string[]): PublicViewRecord {
  return {
    ...record,
    apps: record.apps.map((a) => {
      if (a.name !== app) return a;
      const rest = { ...a };
      delete rest.domains;
      return domains.length ? { ...rest, domains } : rest;
    }),
  };
}

/** What the app shared that taking it out leaves public: the workflows, steps and Concept pages it needs that the record still shows. */
export function staysPublic(record: PublicViewRecord, needs: PublicViewNeeds): string[] {
  return [
    ...needs.workflows.filter((l) => l.checked && record.workflows.some((w) => w.name === l.name)),
    ...needs.steps.filter((l) => l.checked && record.steps.includes(l.name)),
    ...needs.concepts.filter((l) => l.checked && record.concepts.includes(l.name)),
  ].map((l) => l.name);
}

/** "a", "a and b", "a, b and c". */
export const andWords = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));

/** The record without the app: its page and domains go; what it shared stays, as in strut's own tab. */
export const withoutApp = (record: PublicViewRecord, app: string): PublicViewRecord => ({
  ...record,
  apps: record.apps.filter((a) => a.name !== app),
});

/** The record with the app and the lines strut pre-checks: what an admin's
 *  yes to strut's `app/make-public` adds. It only adds. */
export function withNeeds(record: PublicViewRecord, needs: PublicViewNeeds): PublicViewRecord {
  const next: PublicViewRecord = structuredClone(record);
  if (needs.app) {
    const reads = needs.reads.filter((r) => r.checked).map((r) => r.name);
    const at = next.apps.find((a) => a.name === needs.app!.name);
    if (at) at.reads = [...new Set([...(at.reads ?? []), ...reads])];
    else next.apps.push({ name: needs.app.name, ...(reads.length ? { reads } : {}) });
  }
  for (const w of needs.workflows) {
    if (!w.checked) continue;
    const at = next.workflows.find((x) => x.name === w.name);
    if (at) at.runs = at.runs || w.runs || undefined;
    else next.workflows.push({ name: w.name, ...(w.runs ? { runs: true } : {}) });
  }
  for (const s of needs.steps) if (s.checked && !next.steps.includes(s.name)) next.steps.push(s.name);
  for (const c of needs.concepts) if (c.checked && !next.concepts.includes(c.name)) next.concepts.push(c.name);
  for (const w of next.workflows) if (!w.runs) delete w.runs;
  return next;
}

/** The page alone, with no sign-in to the box: strut's link for a visitor. */
export function publicLink(strutPublicUrl: string, app: string): string {
  const url = new URL(`${strutPublicUrl.replace(/\/+$/, "")}/`);
  url.searchParams.set("app", app);
  url.searchParams.set("solo", "1");
  url.searchParams.set("public", "1");
  return url.toString();
}

export interface SharedLine {
  name: string;
  note: string;
  /** Anyone with the link reads it: every run whole, or an outside account's data. */
  warn?: true;
}

/** What making the app public also shares, by kind: the lines strut adds. */
export function sharedWith(needs: PublicViewNeeds): Array<{ label: string; lines: SharedLine[] }> {
  const groups: Array<{ label: string; lines: SharedLine[] }> = [
    { label: "Workflows", lines: needs.workflows.filter((l) => l.checked).map((l) => ({ name: l.name, note: l.note, ...(l.runs ? { warn: true as const } : {}) })) },
    {
      label: "What the page reads",
      lines: needs.reads.filter((l) => l.checked).map((l) => ({ name: l.name, note: l.note, ...(l.note.startsWith("calls ") ? { warn: true as const } : {}) })),
    },
    { label: "Steps", lines: needs.steps.filter((l) => l.checked).map((l) => ({ name: l.name, note: l.note })) },
    { label: "Concept pages", lines: needs.concepts.filter((l) => l.checked).map((l) => ({ name: l.name, note: l.note })) },
  ];
  return groups.filter((g) => g.lines.length > 0);
}
