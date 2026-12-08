import type { Metadata } from "next";

import Link from "next/link";

import { buttonClass } from "@/components/button";
import { Submit } from "@/components/form";
import { History, shortImage, tagOf } from "@/components/ops";
import { PageHeader, SectionLabel } from "@/components/page-header";
import { Dot } from "@/components/state";
import { absoluteTime, relativeTime } from "@/lib/format";
import { listImages, type ImageForPage } from "@/lib/ops/added";
import { channelLine } from "@/lib/ops/channel";
import type { ReleaseStatus, ServiceImage } from "@/lib/ops/contract";
import { history, liveUpdates, readStatus, settingsForOps, settingsRow } from "@/lib/ops/store";
import { requireAdmin } from "@/lib/session";
import { confirmRelease, removeImage } from "./actions";
import { ScheduleForm } from "./forms";
import { ImageForm } from "./images";
import { AskButtons, LiveUpdates, NowPanel } from "./live";

export const metadata: Metadata = { title: "Updates" };
export const dynamic = "force-dynamic";

function timeZones(current: string): string[] {
  const all = Intl.supportedValuesOf("timeZone");
  return [...new Set(["UTC", current, ...all])];
}

const td = "px-5 py-3.5 align-top";

/** A service as the page names it. */
const NAMES: Record<string, string> = { neo4j: "Neo4j", caddy: "Caddy", redis: "Redis", bifrost: "the gateway" };
const named = (service: string) => NAMES[service] ?? service;
const upgrade = (held: NonNullable<ReleaseStatus["held"]>) =>
  held.map((h) => `${named(h.service)} from ${tagOf(h.from)} to ${tagOf(h.to)}`).join(" and ");

export default async function UpdatesPage() {
  await requireAdmin();
  const [row, report, live, entries, forOps, added] = await Promise.all([
    settingsRow(),
    readStatus(),
    liveUpdates(),
    history(["update"]),
    settingsForOps(),
    listImages(),
  ]);
  const services = report?.status.services ?? [];
  const followed = services.filter((s) => s.group && !s.built);
  const pinned = services.filter((s) => (!s.group || s.built) && !s.added);
  const failed = new Set(forOps.failedImages);
  const checkedAt = report?.status.checkedAt;
  const release = report?.status.release;
  const held = release?.held ?? [];
  const confirming = live.asked.includes("confirm");

  return (
    <LiveUpdates initial={live}>
      <PageHeader title="Updates">
        <AskButtons />
      </PageHeader>

      {held.length > 0 && (
        <section aria-labelledby="held" className="flex max-w-3xl flex-col gap-4 rounded-[14px] border border-warn bg-warn-soft p-5 md:p-6">
          <h2 id="held" className="text-[17px] font-medium text-ink">
            A release is waiting for you
          </h2>
          <p className="text-[14.5px] text-ink-2">
            {release?.available ? <>Release {shortImage(release.available)} </> : <>The next release </>}
            upgrades {upgrade(held)}. This can&rsquo;t be undone, so a backup is taken first.
          </p>
          {confirming ? (
            <p className="text-[14px] text-ink-2">Confirmed. Backing up, then upgrading.</p>
          ) : forOps.backups ? (
            <form action={confirmRelease}>
              <input type="hidden" name="target" value={held.map((h) => h.to).join(",")} />
              <Submit className={buttonClass.primary} pendingLabel="Confirming…">
                Upgrade {held.length === 1 ? named(held[0]!.service) : "them"}
              </Submit>
            </form>
          ) : (
            <p className="text-[14px] text-ink-2">
              Set up{" "}
              <Link href="/backups" className="text-accent underline underline-offset-2">
                backups
              </Link>{" "}
              first.
            </p>
          )}
        </section>
      )}

      <section aria-labelledby="now" className="flex flex-col gap-3">
        <SectionLabel id="now">Now</SectionLabel>
        <div className="flex flex-col gap-4 rounded-[14px] border border-rule bg-surface p-5 md:p-6">
          <NowPanel />
          <p className="text-[13px] text-ink-3">
            {row.updatesEnabled ? (
              <>
                Daily, {row.windowStart}–{row.windowEnd} {row.timeZone.replaceAll("_", " ")}.
              </>
            ) : (
              <>Automatic updates are off.</>
            )}{" "}
            {checkedAt ? (
              <>
                Checked for updates <time title={absoluteTime(checkedAt)}>{relativeTime(checkedAt)}</time>.
              </>
            ) : (
              "Not checked for updates yet."
            )}
          </p>
        </div>
      </section>

      {release && <Release release={release} held={held.length > 0} />}

      <section aria-labelledby="images" className="flex flex-col gap-3">
        <SectionLabel id="images">Images</SectionLabel>
        {services.length === 0 ? (
          <p className="text-[14px] text-ink-3">Waiting for ops.</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-rule bg-surface">
            <table className="w-full min-w-[620px] border-collapse text-[14px]">
              <thead>
                <tr className="text-left text-[12px] text-ink-3">
                  <th scope="col" className="px-5 py-3 font-medium">
                    Service
                  </th>
                  <th scope="col" className="w-[150px] px-5 py-3 font-medium">
                    Running
                  </th>
                  <th scope="col" className="px-5 py-3 font-medium">
                    Channel
                  </th>
                </tr>
              </thead>
              <tbody>
                {followed.map((s) => (
                  <ImageRow key={s.service} s={s} channel={<Channel s={s} failed={failed} held={held.length > 0} />} />
                ))}
                {pinned.length > 0 && (
                  <tr className="border-t border-rule-soft">
                    <td colSpan={3} className="px-5 pt-5 pb-1 text-[12px] text-ink-3">
                      Updated with each release. Neo4j waits for you to confirm. To pin one yourself, set its image in <code className="font-mono">stack/local.yml</code>.
                    </td>
                  </tr>
                )}
                {pinned.map((s) => (
                  <ImageRow
                    key={s.service}
                    s={s}
                    channel={<span className="text-ink-3">{s.built ? "Built here" : <>Pinned · <code className="font-mono text-[13px]">{tagOf(s.image)}</code></>}</span>}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="added" className="flex flex-col gap-3">
        <SectionLabel id="added">Added images</SectionLabel>
        <p className="text-[14px] text-ink-2">Run beside strut, which reaches each by its name.</p>
        {added.length > 0 && (
          <ul className="flex flex-col divide-y divide-rule-soft rounded-xl border border-rule bg-surface">
            {added.map((image) => (
              <AddedRow key={image.name} image={image} running={services.find((s) => s.added && s.service === image.name)} />
            ))}
          </ul>
        )}
        <details className="group rounded-[14px] border border-rule bg-surface">
          <summary className="cursor-pointer list-none px-5 py-4 text-[14.5px] font-medium text-ink md:px-6">Add an image</summary>
          <div className="border-t border-rule-soft p-5 md:p-6">
            <ImageForm />
          </div>
        </details>
      </section>

      <section aria-labelledby="schedule" className="flex max-w-3xl flex-col gap-3">
        <SectionLabel id="schedule">Window</SectionLabel>
        <p className="text-[14px] text-ink-2">The nightly backup runs in the same window, before the updates.</p>
        <ScheduleForm
          start={row.windowStart}
          end={row.windowEnd}
          timeZone={row.timeZone}
          enabled={row.updatesEnabled}
          zones={timeZones(row.timeZone)}
        />
      </section>

      <section aria-labelledby="history" className="flex flex-col gap-3">
        <SectionLabel id="history">History</SectionLabel>
        <History entries={entries} empty="Nothing has been updated yet." />
      </section>
    </LiveUpdates>
  );
}

/** An added image: what it runs, and its form to change or remove it. */
function AddedRow({ image, running }: { image: ImageForPage; running?: ServiceImage }) {
  const now = running?.image === image.image && running.running;
  return (
    <li className="flex flex-col">
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3.5">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-medium text-ink">{image.name}</span>
            <code className="font-mono text-[12px] text-ink-3 [overflow-wrap:anywhere]">{image.image}</code>
            {image.package && <span className="text-[12.5px] text-ink-3">For {image.package}</span>}
          </span>
          <span className="text-[13px]">
            {now ? (
              <Dot tone="ok" label={`Running · ${shortImage(running.running!)}`} />
            ) : running?.image === image.image ? (
              <Dot tone="attention" label="Not running" />
            ) : (
              <Dot tone="pending" label="Starting" />
            )}
          </span>
          <span className="text-[13px] text-accent group-open:hidden">Change</span>
        </summary>
        <div className="flex flex-col gap-5 border-t border-rule-soft px-5 py-5">
          <ImageForm image={image} />
          <form action={removeImage} className="border-t border-rule-soft pt-4">
            <input type="hidden" name="name" value={image.name} />
            <Submit className={buttonClass.danger} pendingLabel="Removing…">
              Remove {image.name}
            </Submit>
          </form>
        </div>
      </details>
    </li>
  );
}

function ImageRow({ s, channel }: { s: ServiceImage; channel: React.ReactNode }) {
  return (
    <tr className="border-t border-rule-soft">
      <td className={td}>
        <span className="flex flex-col gap-0.5">
          <span className="font-medium text-ink">{s.service}</span>
          <code className="font-mono text-[12px] text-ink-3 [overflow-wrap:anywhere]">{s.image}</code>
        </span>
      </td>
      <td className={`${td} font-mono text-[13px]`} title={s.running?.created ? `Built ${absoluteTime(s.running.created)}` : undefined}>
        {s.running ? shortImage(s.running) : <span className="text-ink-3">Not running</span>}
      </td>
      <td className={`${td} text-[13px]`}>{channel}</td>
    </tr>
  );
}

function Channel({ s, failed, held }: { s: ServiceImage; failed: Set<string>; held: boolean }) {
  const line = channelLine(s, { failed, held });
  return (
    <span className="flex flex-col gap-0.5" title={line.title}>
      <span>
        <Dot tone={line.tone} label={line.label} />
      </span>
      {line.note && <span className="text-[12.5px] text-ink-3 [overflow-wrap:anywhere]">{line.note}</span>}
    </span>
  );
}

/** stadeum's release: what runs, and what the next one changes. */
function Release({ release, held }: { release: ReleaseStatus; held: boolean }) {
  const moves = release.images ?? [];
  return (
    <section aria-labelledby="release" className="flex flex-col gap-3">
      <SectionLabel id="release">Release</SectionLabel>
      <div className="flex flex-col gap-3 rounded-[14px] border border-rule bg-surface p-5 text-[14px] md:p-6">
        <p className="text-ink-2">
          Running release <code className="font-mono text-[13px] text-ink">{shortImage(release.running)}</code>. Put your own changes in{" "}
          <code className="font-mono text-[13px]">stack/local.yml</code> and <code className="font-mono text-[13px]">.env</code>: releases never
          touch them.
        </p>
        {release.available && (
          <div className="flex flex-col gap-1.5">
            <span>
              <Dot
                tone={held ? "attention" : "pending"}
                label={`Release ${shortImage(release.available)} is out${held ? ": waiting for you" : ": next window, or Update now"}`}
              />
            </span>
            <span className="text-[13px] text-ink-3 [overflow-wrap:anywhere]">
              {release.files?.length ? (
                <>
                  Changes {release.files.map((f, i) => (
                    <span key={f}>
                      {i > 0 && ", "}
                      <code className="font-mono">stack/{f}</code>
                    </span>
                  ))}
                  .
                </>
              ) : (
                "Changes no stack file."
              )}{" "}
              {moves.map((m) => (
                <span key={m.service}>
                  {named(m.service)}: {m.from ? tagOf(m.from) : "new"} → {m.to ? tagOf(m.to) : "removed"}.{" "}
                </span>
              ))}
            </span>
          </div>
        )}
        {release.problem && <Dot tone="attention" label={`Couldn’t check for a release: ${release.problem}`} />}
      </div>
    </section>
  );
}
