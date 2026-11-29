import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { connectOffers } from "@/lib/connect";
import { requireAdmin } from "@/lib/session";
import { getPublisher, listPackageRepos, listPublisherListings } from "@/lib/strut/client";
import { PublishingView } from "./view";

export const metadata: Metadata = { title: "Publishing" };
export const dynamic = "force-dynamic";

const warn = (what: string) => (err: unknown) => {
  console.warn(`[publishing] ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
  return null;
};

/**
 * What the box publishes, for an admin: the packages it works on as git
 * repos (changed here, committed back, pulled, closed), each listed on
 * the indexes the box follows under the box's publisher name, shown once
 * set. What the box takes from others is on Packages. Strut keeps all of it.
 */
export default async function PublishingPage() {
  await requireAdmin();
  const [repos, publisher, listings] = await Promise.all([
    listPackageRepos().catch(warn("GET /packages/repos")),
    getPublisher().catch(warn("GET /publisher")),
    listPublisherListings().catch(warn("GET /publisher/listings")),
  ]);

  return (
    <>
      <PageHeader title="Publishing">
        {publisher?.name && (
          <p className="text-[14px] text-ink-2">
            Publisher name <code className="ml-1 font-mono text-ink">{publisher.name}</code>
          </p>
        )}
      </PageHeader>
      {repos === null ? (
        <p className="rounded-xl border border-dashed border-dash px-5 py-8 text-[14px] text-ink-2">Strut isn’t answering.</p>
      ) : (
        <PublishingView repos={repos} name={publisher?.name} listings={listings} connect={connectOffers()} />
      )}
    </>
  );
}
