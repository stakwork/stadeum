import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { connectOffers } from "@/lib/connect";
import { db } from "@/lib/db";
import { namesOf } from "@/lib/members";
import { addedNames } from "@/lib/ops/added";
import { stackServices } from "@/lib/ops/store";
import { followedActors, followedIdOf, followedOf, imagesNeeded, installWatch, parseInstallLink, secretsNeeded } from "@/lib/packages";
import { requireAdmin } from "@/lib/session";
import { listDeploymentSecretNames, listPackageIndexes, listPackageInstalls, listPackageRepos, listPackages, listPackageSubscriptions, searchPackages } from "@/lib/strut/client";
import { PackagesView } from "./view";

export const metadata: Metadata = { title: "Packages" };
export const dynamic = "force-dynamic";

/** Why each call that failed did, by call: logged, and shown when the page cannot draw without it. */
const warn = (what: string, failures?: string[]) => (err: unknown) => {
  const reason = err instanceof Error ? err.message : String(err);
  console.warn(`[packages] ${what} failed: ${reason}`);
  failures?.push(reason);
  return null;
};

/**
 * What the box takes from others, for an admin: the installs going on (any
 * door's: this page, a proposal someone accepted, the boot list, the
 * distro), then one list, On this Stadeum: each package the box runs that
 * is kept somewhere else (a linked Stadeum, a repository, the store), by
 * that home, with what it still needs; Software one row of it, its parts
 * inside. Find, at the top, searches the store and the linked Stadeums
 * together, once the admin types. A package kept here, or a repository
 * opened here, is Publishing's. The store's Install link lands here, sent
 * on by the middleware when it asked for the home page
 * (`?install=<publisher/name>&index=<key>&index_url=<url>`): it opens the
 * package's confirmation, after following its index when the box does not
 * yet, and nothing installs until the admin says so. Strut keeps all of it.
 */
export default async function PackagesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireAdmin();
  const link = parseInstallLink(await searchParams);
  const failures: string[] = [];
  const [installs, installed, indexes, secretNames, found, subscriptions, repos, added, services] = await Promise.all([
    listPackageInstalls().catch(warn("GET /packages/installs")),
    listPackages({ light: true }).catch(warn("GET /packages", failures)),
    listPackageIndexes().catch(warn("GET /packages/indexes", failures)),
    listDeploymentSecretNames().catch(warn("GET /secrets")),
    // Find searches as the admin types; the store's link names its package, so that one is looked up now.
    link ? searchPackages(link.pkg).catch(warn("GET /packages/search")) : { hits: [], peers: [], errors: [] },
    listPackageSubscriptions().catch(warn("GET /packages/subscriptions")),
    listPackageRepos().catch(warn("GET /packages/repos")),
    addedNames(),
    stackServices(),
  ]);
  // The linked Stadeums, by strut's peer id: the name each gave.
  const peers = Object.fromEntries((await db.peerLink.findMany({ select: { peerId: true, name: true } })).map((l) => [l.peerId, l.name]));
  const set = secretNames ? new Set(secretNames) : null;
  const followed = subscriptions ? followedOf(subscriptions, await namesOf(followedActors(subscriptions)), me.actor) : null;
  // A followed repository's install (a bundle's part's too) shows in its own row under Followed, not under Installing.
  const running = (installs ?? []).filter((i) => i.finishedAt === undefined);
  const reading = running.map((i) => followedIdOf(i.ref)).filter((id): id is string => !!id);

  return (
    <>
      <PageHeader title="Packages" />
      {installed === null || indexes === null ? (
        <p className="rounded-xl border border-dashed border-dash px-5 py-8 text-[14px] text-ink-2">
          Strut isn’t answering.
          {failures.length > 0 ? <span className="mt-1 block font-mono text-[12px] text-ink-3">{failures.join(" · ")}</span> : null}
        </p>
      ) : (
        <PackagesView
          link={link}
          installing={running.filter((i) => !followedIdOf(i.ref)).map(installWatch)}
          installed={installed.map((p) => ({ ...p, needs: secretsNeeded(p, set), imageNeeds: imagesNeeded(p, installed, added, services) }))}
          secretsKnown={set !== null}
          followed={followed}
          reading={reading}
          editing={repos ?? []}
          connect={await connectOffers()}
          peers={peers}
          indexes={indexes}
          initial={found}
        />
      )}
    </>
  );
}
