"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Dot } from "@/components/state";
import { absoluteTime, relativeTime } from "@/lib/format";
import type { StrutAppWarning } from "@/lib/strut/client";

/** Human-readable titles for strut's usage warning kinds (strut `web/src/components/AppUsageFlyout.tsx`). */
export const WARNING_KIND_LABEL: Record<string, string> = {
  fanout: "One call per item",
  repeat: "Polling too fast",
  volume: "Too many calls",
  bytes: "Too much data",
  failing: "Failing in a loop",
};

export function warningKindLabel(kind: string): string {
  return WARNING_KIND_LABEL[kind] ?? kind;
}

/** One-line summary of active warnings for the table cell, before clicking. */
export function warningSummary(warnings: StrutAppWarning[]): string {
  if (warnings.length === 0) return "";
  const first = warningKindLabel(warnings[0]!.kind);
  return warnings.length === 1 ? first : `${first}, +${warnings.length - 1} more`;
}

/**
 * Full details for a list of usage warnings: kind, step type, version,
 * message, suggested fix, last error, example call config, and frequency.
 * Used both in the Apps table popover and on the app's Versions page.
 */
export function WarningList({
  warnings,
  earlier = false,
  compact = false,
}: {
  warnings: StrutAppWarning[];
  earlier?: boolean;
  compact?: boolean;
}) {
  return (
    <ul className={`flex flex-col ${compact ? "gap-2.5" : "gap-3"}`}>
      {warnings.map((w, i) => {
        const whenTitle = w.firstAt
          ? `First seen ${absoluteTime(w.firstAt)}, last seen ${absoluteTime(w.lastAt)}`
          : absoluteTime(w.lastAt);
        return (
          <li
            key={`${w.version}:${w.kind}:${w.type ?? ""}:${w.window ?? ""}:${i}`}
            className={`flex flex-col gap-2 rounded-xl border border-rule bg-surface ${compact ? "p-3.5" : "px-5 py-4"} ${earlier ? "opacity-75" : ""}`}
          >
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <Dot tone={earlier ? "muted" : "attention"} label={<span className="font-medium">{warningKindLabel(w.kind)}</span>} />
              {w.type && (
                <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-[11.5px] text-ink-2">{w.type}</code>
              )}
              <span className="rounded border border-rule px-1.5 py-0.5 font-mono text-[11px] text-ink-3">{w.version}</span>
              <span className="ml-auto text-[12px] text-ink-3" title={whenTitle}>
                {w.times === 1 ? "once" : `${w.times} times`}, last{" "}
                <time dateTime={w.lastAt} suppressHydrationWarning>
                  {relativeTime(w.lastAt)}
                </time>
              </span>
            </div>
            <p className="text-[13.5px] leading-snug text-ink">{w.message}</p>
            <p className="text-[13px] leading-snug text-ink-2">{w.fix}</p>
            {w.error && (
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] font-medium tracking-[0.04em] text-ink-3 uppercase">Last error</span>
                <code className="block overflow-x-auto rounded-lg border border-rule-soft bg-raised px-2.5 py-1.5 font-mono text-[12px] break-all text-warn">
                  {w.error}
                </code>
              </div>
            )}
            {w.example && (
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] font-medium tracking-[0.04em] text-ink-3 uppercase">Example call</span>
                <code className="block overflow-x-auto rounded-lg border border-rule-soft bg-raised px-2.5 py-1.5 font-mono text-[12px] break-all text-ink-2">
                  {w.example}
                </code>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Interactive warning cell for the Apps admin table: shows the count and a
 * short kind summary, and opens a popover with full warning details and a
 * link to the app's warnings section.
 */
export function WarningsPopover({
  title,
  count,
  warnings,
  detailsHref,
}: {
  title: string;
  count: number;
  warnings: StrutAppWarning[];
  detailsHref: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  function toggle() {
    const r = trigger.current?.getBoundingClientRect();
    if (r) {
      const width = Math.min(420, window.innerWidth - 32);
      const left = Math.max(16, Math.min(r.left, window.innerWidth - width - 16));
      setPos({ top: r.bottom + 6, left });
    }
    setOpen((o) => !o);
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const close = () => setOpen(false);
    const onScroll = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const label = count === 1 ? "1 warning" : `${count} warnings`;
  const summary = warningSummary(warnings);

  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button"
        ref={trigger}
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="group flex cursor-pointer flex-col items-start gap-0.5 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-warn"
      >
        <span className="inline-flex items-center gap-1 group-hover:underline group-hover:decoration-warn/60 group-hover:underline-offset-4">
          <Dot tone="attention" label={label} />
          <span aria-hidden className="text-[11px] text-warn/80">
            {open ? "▴" : "▾"}
          </span>
        </span>
        {summary && <span className="text-[12px] text-ink-3">{summary}</span>}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={`${title} warnings`}
          style={pos ? { top: pos.top, left: pos.left } : undefined}
          className="menu-pop fixed z-20 flex max-h-[70vh] w-[420px] max-w-[calc(100vw-2rem)] origin-top-left flex-col gap-3 overflow-y-auto rounded-[12px] border border-rule bg-surface p-4 text-left shadow-soft"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13.5px] font-medium text-ink">
              {title} · {label}
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close warnings"
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-[15px] text-ink-3 hover:bg-raised hover:text-ink"
            >
              ×
            </button>
          </div>
          {warnings.length > 0 ? (
            <WarningList warnings={warnings} compact />
          ) : (
            <p className="text-[13px] leading-snug text-ink-2">
              Warning details aren&rsquo;t available right now. Open the app&rsquo;s page to check its usage warnings.
            </p>
          )}
          <div className="flex justify-end border-t border-rule-soft pt-2.5">
            <Link
              href={detailsHref}
              onClick={() => setOpen(false)}
              className="text-[13px] font-medium text-ink-2 hover:text-ink hover:underline hover:underline-offset-4"
            >
              View versions &amp; warnings →
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
