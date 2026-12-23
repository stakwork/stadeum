import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader, SectionLabel } from "@/components/page-header";
import { canPin, managedApp, versionsHref } from "@/lib/app-admin";
import {
  STATE_LABEL,
  appVersionRows,
  followNote,
  holdNote,
  liveLabel,
  liveRelease,
  makeLiveNote,
  pinNote,
  restoreNote,
} from "@/lib/app-versions";
import { isAssistant, listApps } from "@/lib/apps";
import { db } from "@/lib/db";
import { domainDns, type DomainDns } from "@/lib/domain-dns";
import { env } from "@/lib/env";
import { absoluteTime, relativeTime } from "@/lib/format";
import { publicLink, sharedWith, staysPublic } from "@/lib/public-view";
import { requireAdmin } from "@/lib/session";
import { getPublicView, getPublicViewNeeds, StrutHttpError, type PublicViewNeeds } from "@/lib/strut/client";
import { appName } from "../../app-name";
import { LiveChange, PinToggle } from "../../manage";
import { PublicSection } from "../../public";
import { WarningList } from "../../warnings";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ name: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const name = appName((await params).name);
  return { title: `${(await listApps())?.find((a) => a.name === name)?.title ?? name} versions` };
}

const td = "px-5 py-3";

/**
 * One app's versions, newest first, for an admin: what is live, and how
 * to change it. Every change asks first and says what everyone will get.
 */
export default async function AppVersionsPage({ params }: Params) {
  await requireAdmin();
  const name = appName((await params).name);
  const found = await managedApp(name).catch((err: unknown) => {
    console.warn(`[apps] versions of ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  });
  if (found === null) notFound();
  if (!found) {
    return (
      <>
        <PageHeader title={name} />
        <p className="rounded-xl border border-dashed border-dash px-5 py-8 text-[14px] text-ink-2">
          Strut isn&rsquo;t answering.
        </p>
      </>
    );
  }

  const { app, versions, usage } = found;
  const rows = appVersionRows(versions);
  const release = liveRelease(versions);
  const by = release?.by ? await db.user.findUnique({ where: { actor: release.by } }) : null;
  const published = versions.versions[app.active]?.createdAt;
  const sharing = app.admin || isAssistant(app.name) ? null : await publicState(app.name);
  const currentWarnings = usage.filter((w) => w.version === app.active);
  const earlierWarnings = usage.filter((w) => w.version !== app.active);

  return (
    <>
      <PageHeader title={app.title}>
        {canPin(app) && <PinToggle name={app.name} pinned={app.pinned} note={pinNote(app)} />}
      </PageHeader>

      <section aria-labelledby="live" className="flex flex-col gap-3">
        <SectionLabel id="live">What&rsquo;s live</SectionLabel>
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-rule bg-surface px-5 py-4">
          <div className="flex flex-col gap-1">
            <span className="text-[15px] font-medium text-ink">{app.seeded ? `Built in, ${app.active}` : liveLabel(app.active, app.live)}</span>
            <span className="text-[13px] text-ink-3">
              {app.seeded
                ? "Built-in apps always run their latest version."
                : release
                  ? `Live since ${relativeTime(release.createdAt)}${by ? `, by ${by.name || by.email || by.actor}` : ""}`
                  : `${app.active}${published ? `, published ${relativeTime(published)}` : ""}`}
            </span>
          </div>
          {!app.seeded &&
            (app.held ? (
              <LiveChange name={app.name} label="Follow latest again" note={followNote(versions)} confirmLabel="Go live with every publish" target={{ version: "latest" }} />
            ) : (
              <LiveChange name={app.name} label={`Hold at ${app.active}`} note={holdNote(app.active)} confirmLabel={`Hold at ${app.active}`} target={{ version: app.active }} />
            ))}
        </div>
      </section>

      {usage.length > 0 && (
        <section aria-labelledby="warnings" className="flex flex-col gap-3">
          <SectionLabel id="warnings">Usage warnings, last day</SectionLabel>
          {currentWarnings.length > 0 && <WarningList warnings={currentWarnings} />}
          {earlierWarnings.length > 0 && (
            <div className="flex flex-col gap-2">
              {currentWarnings.length > 0 && <span className="text-[12.5px] font-medium text-ink-3">Earlier versions</span>}
              <WarningList warnings={earlierWarnings} earlier />
            </div>
          )}
        </section>
      )}

      {sharing && (
        <section aria-labelledby="sharing" className="flex flex-col gap-3">
          <SectionLabel id="sharing">Sharing</SectionLabel>
          <PublicSection
            name={app.name}
            title={app.title}
            shared={sharing.shared}
            needs={sharing.needs ? sharedWith(sharing.needs) : []}
            needsError={sharing.needsError}
            holdsAt={!app.held && !app.seeded ? app.active : undefined}
            link={publicLink(env.strutPublicUrl(), app.name)}
          />
        </section>
      )}

      <section aria-labelledby="versions" className="flex flex-col gap-3">
        <SectionLabel id="versions">Versions</SectionLabel>
        <div className="overflow-x-auto rounded-xl border border-rule bg-surface">
          <table className="w-full min-w-[560px] border-collapse text-[14px]">
            <tbody>
              {rows.map((row, i) => (
                <tr key={row.version} className={i ? "border-t border-rule-soft" : ""}>
                  <td className={`${td} w-[90px] font-medium text-ink`}>{row.version}</td>
                  <td className={`${td} w-[110px] text-[13px]`}>
                    {row.state === "live" ? (
                      <span className="text-ok">{STATE_LABEL.live}</span>
                    ) : (
                      <span className="text-ink-3">{STATE_LABEL[row.state]}</span>
                    )}
                  </td>
                  <td className={`${td} text-[13px] text-ink-3`}>
                    <time dateTime={row.createdAt} title={absoluteTime(row.createdAt)}>
                      {relativeTime(row.createdAt)}
                    </time>
                  </td>
                  <td className="px-5 py-2">
                    <div className="flex justify-end gap-1.5">
                      <Link
                        href={versionsHref(app.name, row.version)}
                        className="inline-flex h-8 items-center rounded-lg px-3 text-[13px] font-medium text-ink-2 hover:bg-raised hover:text-ink"
                      >
                        View
                      </Link>
                      {!app.seeded &&
                        row.state !== "live" &&
                        (row.state === "was-live" && row.release ? (
                          <LiveChange
                            name={app.name}
                            label="Restore"
                            note={restoreNote(row.version)}
                            confirmLabel={`Restore ${row.version}`}
                            target={{ release: row.release }}
                            restores={row.version}
                          />
                        ) : (
                          <LiveChange
                            name={app.name}
                            label="Make live"
                            note={makeLiveNote(row.version, app.live)}
                            confirmLabel={`Make ${row.version} live`}
                            target={{ version: row.version }}
                          />
                        ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

/**
 * The app in strut's public view: its domains (each with its record and
 * whether it points here) and what taking it out leaves public when it is
 * there, else what making it public would share. Null when strut can't say (it isn't
 * answering, or is older than the public view): the section is left out.
 */
async function publicState(
  name: string,
): Promise<{ shared: { domains: string[]; dns: DomainDns[]; stays: string[] } | null; needs?: PublicViewNeeds; needsError?: string } | null> {
  const view = await getPublicView().catch((err: unknown) => {
    console.warn(`[apps] GET /public-view failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  });
  if (!view) return null;
  const listed = view.apps.find((a) => a.name === name);
  if (listed) {
    const domains = listed.domains ?? [];
    const [needs, dns] = await Promise.all([getPublicViewNeeds(name).catch(() => null), domainDns(domains, env.publicUrl())]);
    return { shared: { domains, dns, stays: needs ? staysPublic(view, needs) : [] } };
  }
  try {
    return { shared: null, needs: await getPublicViewNeeds(name) };
  } catch (err) {
    return { shared: null, needsError: err instanceof StrutHttpError && err.detail ? err.detail : "Strut isn’t answering." };
  }
}
