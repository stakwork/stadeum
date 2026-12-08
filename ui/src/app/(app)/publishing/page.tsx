import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { adminApps, SELLING } from "@/lib/apps";
import { connectOffers } from "@/lib/connect";
import { db } from "@/lib/db";
import { teamRows } from "@/lib/publishing";
import { requireAdmin } from "@/lib/session";
import { getPackageCatalog, getPublisher, listPackagePushes, listPackageRepos, listPublisherListings, type PackagePush } from "@/lib/strut/client";
import { AppFrame } from "../apps/app-frame";
import { PublishingView } from "./view";

export const metadata: Metadata = { title: "Publishing" };
export const dynamic = "force-dynamic";

const warn = (what: string) => (err: unknown) => {
  console.warn(`[publishing] ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
  return null;
};

/**
 * What the box publishes, for an admin: its publisher name and its listing
 * under it on each index it follows, then its sections: the packages it
 * works on as git repos (changed here, committed back, pulled, closed),
 * the packages the team pushes to it from their own machines (strut
 * `plans/private-registry.md` §2.5; not shown by a strut that takes no
 * pushes), and last what anyone may run here and for how much (strut's
 * Selling app, framed: stadeum draws no app and knows no price). What the
 * box takes from others is on Packages. Strut keeps all of it.
 */
export default async function PublishingPage() {
  const user = await requireAdmin();
  const [repos, publisher, listings, admins, catalog, pushes] = await Promise.all([
    listPackageRepos().catch(warn("GET /packages/repos")),
    getPublisher().catch(warn("GET /publisher")),
    listPublisherListings().catch(warn("GET /publisher/listings")),
    adminApps(user.role),
    getPackageCatalog().catch(warn("GET /packages/catalog")),
    listPackagePushes().catch(warn("GET /packages/releases")),
  ]);
  const selling = admins.find((a) => a.name === SELLING);

  return (
    <>
      <PageHeader title="Publishing" />
      {repos === null ? (
        <p className="rounded-xl border border-dashed border-dash px-5 py-8 text-[14px] text-ink-2">Strut isn’t answering.</p>
      ) : (
        <PublishingView
          repos={repos}
          name={publisher?.name}
          listings={listings}
          connect={await connectOffers()}
          team={pushes && { membersPush: publisher?.membersPush ?? "off", rows: teamRows(catalog, pushes), people: await pushers(pushes) }}
          selling={
            selling && (
              // The app is a page of its own: a card as tall as a screen, which it scrolls within.
              <section aria-label={selling.title} className="flex h-[min(760px,85dvh)] overflow-hidden rounded-xl border border-rule">
                <AppFrame app={selling} />
              </section>
            )
          }
        />
      )}
    </>
  );
}

/** Who pushed, by their actor here: the person's name, else their email. */
async function pushers(pushes: PackagePush[]): Promise<Record<string, string>> {
  const actors = [...new Set(pushes.flatMap((p) => (p.actor ? [p.actor] : [])))];
  if (!actors.length) return {};
  const people = await db.user.findMany({ where: { actor: { in: actors } }, select: { actor: true, name: true, email: true } });
  return Object.fromEntries(people.map((p) => [p.actor, p.name?.trim() || p.email]));
}
