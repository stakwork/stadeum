"use client";

import { useState } from "react";

import { kitTokens, shownTheme, themeColor, type Theme } from "@/lib/brand";
import type { StrutBrand } from "@/lib/strut/client";

type View = "tasks" | "app";

/**
 * Two screens drawn the way strut's kit draws them, every color and corner
 * read from the `--k-*` tokens `kitTokens` sets on the wrapper: the brand's
 * variables where it sets them, the kit's defaults where it does not. Tasks
 * on a phone (a reward card, answers to pick, one wide button), and a
 * small app (shadcn's button, switch, input, card, badge, sidebar and
 * progress). A brand that holds every page to one theme shows only that
 * one. Nothing is saved or sent to draw it.
 */
export function Preview({ brand, theme: asked, onTheme }: { brand: StrutBrand; theme: Theme; onTheme: (t: Theme) => void }) {
  const [view, setView] = useState<View>("tasks");
  const theme = shownTheme(brand, asked);
  const tokens = {
    ...kitTokens(brand, theme),
    "--k-radius-sm": "calc(var(--k-radius) * 0.6)",
    "--k-radius-md": "calc(var(--k-radius) * 0.8)",
    "--k-radius-xl": "calc(var(--k-radius) * 1.4)",
    fontFamily: "var(--k-font)",
    colorScheme: theme,
  } as React.CSSProperties;
  const dark = theme === "dark";
  const brandName = brand.name?.trim() || "Acme";

  return (
    <div className="@container flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="radiogroup" aria-label="Preview screen" className="inline-flex gap-0.5 rounded-lg bg-raised p-0.5">
          {(
            [
              ["tasks", "Tasks"],
              ["app", "App"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={view === v}
              onClick={() => setView(v)}
              className={`inline-flex h-7 items-center rounded-md px-2.5 text-[12.5px] font-medium transition-colors duration-150 ${
                view === v ? "bg-surface text-ink shadow-soft" : "text-ink-3 hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div role="radiogroup" aria-label="Preview theme" className="inline-flex gap-0.5 rounded-lg bg-raised p-0.5">
          {(["light", "dark"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={theme === t}
              disabled={!!brand.scheme && brand.scheme !== t}
              title={brand.scheme && brand.scheme !== t ? `Apps are always ${brand.scheme}` : undefined}
              onClick={() => onTheme(t)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] font-medium transition-colors duration-150 disabled:opacity-40 ${
                theme === t ? "bg-surface text-ink shadow-soft" : "text-ink-3 enabled:hover:text-ink"
              }`}
            >
              <span aria-hidden className="size-2.5 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)]" style={{ background: themeColor(brand, t) }} />
              {t === "light" ? "Light" : "Dark"}
            </button>
          ))}
        </div>
      </div>

      {view === "tasks" ? (
        <TasksPhone tokens={tokens} theme={theme} brandName={brandName} />
      ) : (
        <div
          aria-label={`An app in the ${theme} theme, as the brand would draw it`}
          role="img"
          style={tokens}
          className="grid min-h-[540px] grid-cols-[104px_minmax(0,1fr)] overflow-hidden rounded-[14px] border border-rule bg-(--k-background) text-[13px] leading-snug text-(--k-foreground) shadow-soft @md:grid-cols-[120px_minmax(0,1fr)]"
        >
          <aside className="flex flex-col gap-0.5 border-r border-(--k-border) bg-(--k-sidebar) p-2">
            <span className="flex min-w-0 items-center gap-2 px-2 pt-1 pb-2.5 font-semibold">
              <span className="grid size-5 shrink-0 place-items-center rounded-(--k-radius-sm) bg-(--k-primary) text-[10px] text-(--k-primary-foreground)">
                {brandName[0]?.toUpperCase()}
              </span>
              <span className="truncate">{brandName}</span>
            </span>
            {["Overview", "Invoices", "Clients", "Reports"].map((item) => (
              <span
                key={item}
                className={`flex h-8 items-center rounded-(--k-radius-md) px-2 ${
                  item === "Invoices" ? "bg-(--k-sidebar-primary) font-medium text-(--k-sidebar-primary-foreground)" : "opacity-80"
                }`}
              >
                {item}
              </span>
            ))}
          </aside>

          <div className="flex min-w-0 flex-col gap-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[15px] font-semibold">Invoices</span>
              <span className="inline-flex h-7 items-center rounded-(--k-radius) bg-(--k-muted) p-[3px] text-[12px]">
                <span className={`rounded-(--k-radius-md) px-2 py-0.5 font-medium shadow-sm ${dark ? "border border-(--k-input) bg-(--k-input)/30" : "bg-(--k-background)"}`}>
                  Open
                </span>
                <span className="px-2 py-0.5 text-(--k-muted-foreground)">Paid</span>
              </span>
            </div>

            <div className="flex flex-col gap-3 rounded-(--k-radius-xl) border border-(--k-border) bg-(--k-card) p-3.5 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">INV-1042</span>
                <span className="rounded-(--k-radius-md) bg-(--k-primary) px-2 py-0.5 text-[11px] font-medium text-(--k-primary-foreground)">Sent</span>
              </div>
              <span className="text-(--k-muted-foreground)">Northwind Traders · $4,200</span>
              <span className="flex items-center gap-2.5">
                <span className="h-2 flex-1 overflow-hidden rounded-full bg-(--k-primary)/20">
                  <span className="block h-full w-[64%] rounded-full bg-(--k-primary)" />
                </span>
                <span className="text-[12px] text-(--k-muted-foreground) tabular-nums">64%</span>
              </span>
            </div>

            <span className="flex flex-col gap-1.5">
              <span className="text-[12.5px] font-medium">Client</span>
              <span
                className={`flex h-9 items-center rounded-(--k-radius-md) border border-(--k-ring) px-3 ring-[3px] ring-(--k-ring)/50 ${dark ? "bg-(--k-input)/30" : "bg-(--k-background)"}`}
              >
                Northwind Traders<span aria-hidden className="ml-px h-4 w-px animate-pulse bg-(--k-foreground)" />
              </span>
            </span>

            <span className="flex items-center gap-2.5">
              <span className="inline-flex h-[1.15rem] w-8 shrink-0 items-center rounded-full bg-(--k-primary) p-px">
                <span className={`size-4 translate-x-[calc(100%-2px)] rounded-full ${dark ? "bg-(--k-primary-foreground)" : "bg-(--k-background)"}`} />
              </span>
              Email a reminder
            </span>

            <span className="mt-auto flex flex-wrap gap-2">
              <span className="inline-flex h-9 items-center rounded-(--k-radius-md) bg-(--k-primary) px-4 font-medium text-(--k-primary-foreground) shadow-xs">
                Send invoice
              </span>
              <span
                className={`inline-flex h-9 items-center rounded-(--k-radius-md) border px-4 font-medium shadow-xs ${
                  dark ? "border-(--k-input) bg-(--k-input)/30" : "border-(--k-border) bg-(--k-background)"
                }`}
              >
                Cancel
              </span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

const ANSWERS = ["A receipt from a café", "A shipping label", "A handwritten note"];

/**
 * Tasks as a worker sees it on a phone: the server's name over "Tasks", the
 * reward, a question with one answer picked (the color's fill) and the
 * wide button that sends it.
 */
function TasksPhone({ tokens, theme, brandName }: { tokens: React.CSSProperties; theme: Theme; brandName: string }) {
  return (
    <div className="grid min-h-[540px] place-items-center rounded-[14px] border border-rule bg-raised px-4 py-5">
      <div
        aria-label={`Tasks on a phone in the ${theme} theme, as the brand would draw it`}
        role="img"
        style={tokens}
        className="flex h-[500px] w-full max-w-[272px] flex-col gap-4 overflow-hidden rounded-[28px] border-[5px] border-[#1b1a17] bg-(--k-background) px-4 pt-6 pb-4 text-[13px] leading-snug text-(--k-foreground) shadow-soft"
      >
        <span className="flex flex-col">
          <span className="truncate text-[17px] font-semibold">{brandName}</span>
          <span className="text-(--k-muted-foreground)">Tasks</span>
        </span>

        <span className="flex flex-col gap-2 rounded-(--k-radius-xl) border border-(--k-border) bg-(--k-card) p-3">
          <span className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[12px] text-(--k-muted-foreground)">Reward</span>
              <span className="text-[17px] font-semibold tabular-nums">500 sats</span>
            </span>
            <span className="text-[12px] text-(--k-muted-foreground) tabular-nums">3 of 20 left</span>
          </span>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-(--k-border) pt-2 text-[11.5px] font-medium tabular-nums">
            <span className="text-(--k-success)">12 approved</span>
            <span className="text-(--k-warning)">2 pending</span>
            <span className="text-(--k-danger)">1 rejected</span>
          </span>
        </span>

        <span className="flex flex-col gap-2">
          <span className="font-medium">What does this photo show?</span>
          {ANSWERS.map((a, i) => {
            const picked = i === 0;
            return (
              <span
                key={a}
                className={`flex h-11 items-center justify-between gap-2 rounded-(--k-radius-md) px-3 ${
                  picked ? "bg-(--k-primary) font-medium text-(--k-primary-foreground)" : "bg-(--k-muted)"
                }`}
              >
                {a}
                {picked && (
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M3.5 8.5l3 3 6-7" />
                  </svg>
                )}
              </span>
            );
          })}
        </span>

        <span className="mt-auto flex h-11 w-full items-center justify-center rounded-(--k-radius-md) bg-(--k-primary) font-semibold text-(--k-primary-foreground)">
          Submit answer
        </span>
      </div>
    </div>
  );
}
