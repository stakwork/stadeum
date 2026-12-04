"use client";

import { useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass } from "@/components/form";
import {
  cleanBrand,
  colorName,
  contrast,
  contrastProblems,
  darkFor,
  darkOnDark,
  deeperForLight,
  derivePalette,
  FONTS,
  KIT_FONT,
  kitTokens,
  lighterForDark,
  PALETTE_FIELDS,
  PALETTE_PRESETS,
  paleOnLight,
  parseHex,
  RADII,
  sameBrand,
  samePalette,
  shownTheme,
  STATUS_FIELDS,
  SWATCHES,
  textOn,
  textOnColor,
  TEXT_CONTRAST,
  themeColor,
  withAppBranded,
  type PalettePreset,
  type Theme,
} from "@/lib/brand";
import type { StrutBrand, StrutPalette } from "@/lib/strut/client";
import { RELOAD_HOME_EVENT } from "../apps/home-frame";
import { saveBrand } from "./actions";
import { Preview } from "./preview";

export interface BrandApp {
  name: string;
  title: string;
  assistant?: boolean;
}

const LIGHT = SWATCHES.map((s) => ({ name: s.name, hex: s.light }));
const DARK = SWATCHES.map((s) => ({ name: s.name, hex: s.dark }));

/**
 * The brand, picked: every pick restyles the preview at once, and nothing
 * reaches strut until Save. Starts from what strut holds.
 */
export function BrandForm({ saved: initial, apps = [] }: { saved: StrutBrand; apps?: BrandApp[] }) {
  const [saved, setSaved] = useState(() => cleanBrand(initial));
  const [brand, setBrand] = useState(() => cleanBrand(initial));
  const [theme, setTheme] = useState<Theme>("light");
  const [note, setNote] = useState<{ ok?: string; error?: string }>({});
  const [confirmReset, setConfirmReset] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [pending, start] = useTransition();

  const assistant = apps.find((a) => a.assistant)?.name;
  const dirty = !sameBrand(brand, saved);
  const set = (patch: StrutBrand, show?: Theme) => {
    setBrand((b) => cleanBrand({ ...b, ...patch }));
    setNote({});
    if (show) setTheme(show);
  };
  const toggleApp = (name: string, branded: boolean) => {
    setBrand((b) => withAppBranded(b, name, branded));
    setNote({});
  };
  const save = (next: StrutBrand) =>
    start(async () => {
      const r = await saveBrand(cleanBrand({ ...next, name: next.name?.trim() }));
      setConfirmReset(false);
      if (r.error !== undefined) return setNote({ error: r.error });
      const nextSaved = cleanBrand(r.brand);
      const assistantChanged =
        !!assistant && (saved.unbranded ?? []).includes(assistant) !== (nextSaved.unbranded ?? []).includes(assistant);
      setSaved(nextSaved);
      setBrand(nextSaved);
      setNote({ ok: Object.keys(nextSaved).length ? "Saved." : "Reset to the default look." });
      if (assistantChanged) window.dispatchEvent(new Event(RELOAD_HOME_EVENT));
    });

  // A radius or font strut holds that is not one of ours stays a choice.
  const radii =
    saved.radius && !RADII.some((r) => r.value === saved.radius)
      ? [...RADII, { name: saved.radius, value: saved.radius, px: parseFloat(saved.radius) * (/em$/.test(saved.radius) ? 16 : 1) }]
      : RADII;
  const fonts = saved.font && !FONTS.some((f) => f.value === saved.font) ? [...FONTS, { name: "Current", value: saved.font }] : FONTS;

  // The theme whose page colors are edited: the one every page is held to, else the one previewed.
  const shown = shownTheme(brand, theme);
  const preset = PALETTE_PRESETS.find((p) => samePalette(brand.palette, p.brand.palette));
  const look = !brand.palette && !customOpen ? "default" : preset && !customOpen ? preset.name : "custom";
  const pickPreset = (p: PalettePreset) => {
    setCustomOpen(false);
    set({ palette: p.brand.palette, scheme: p.brand.scheme, color: p.brand.color, colorDark: p.brand.colorDark }, p.brand.scheme ?? shown);
  };
  const pickCustom = () => {
    setCustomOpen(true);
    if (!brand.palette?.[shown]) set({ palette: { ...brand.palette, [shown]: derivePalette(kitTokens(brand, shown)["--k-background"]!) } });
  };

  const ownDark = !!brand.colorDark;
  const darkShown = brand.colorDark ?? brand.color;
  const previewTokens = {
    ...kitTokens(brand, shown),
    "--k-radius-sm": "calc(var(--k-radius) * 0.6)",
    "--k-radius-md": "calc(var(--k-radius) * 0.8)",
    "--k-radius-xl": "calc(var(--k-radius) * 1.4)",
    fontFamily: "var(--k-font)",
    colorScheme: shown,
  } as React.CSSProperties;
  const shownPalette = brand.palette?.[shown] ?? {};
  const setShownPalette = (patch: Partial<StrutPalette>) =>
    set({ palette: { ...brand.palette, [shown]: { ...shownPalette, ...patch } } });

  return (
    <>
      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,330px)] xl:grid-cols-[minmax(0,1fr)_minmax(0,370px)] xl:gap-10">
        <div className="lg:sticky lg:top-8 lg:order-2">
          <Preview brand={brand} theme={theme} onTheme={setTheme} />
        </div>

        <div className="@container flex min-w-0 flex-col gap-8 lg:order-1">
          <Group id="brand-name" title="Name" hint="Shown in apps, sign-in pages and invites. Plain text, up to 60 characters.">
            <input
              type="text"
              aria-labelledby="brand-name"
              value={brand.name ?? ""}
              placeholder="Acme"
              maxLength={60}
              autoComplete="off"
              onChange={(e) => set({ name: e.target.value })}
              className={fieldClass}
            />
          </Group>

          <Group id="brand-look" title="Page colors" hint="The page, cards, choices, text and lines behind every app.">
            <div role="radiogroup" aria-labelledby="brand-look" className="grid gap-2 @md:grid-cols-2">
              <LookTile
                name="Default"
                hint="The kit’s own neutral page."
                on={look === "default"}
                tokens={kitTokens({ color: brand.color, colorDark: brand.colorDark }, shown)}
                onClick={() => {
                  setCustomOpen(false);
                  set({ palette: undefined, scheme: undefined });
                }}
              />
              {PALETTE_PRESETS.map((p) => (
                <LookTile
                  key={p.name}
                  name={p.name}
                  hint={p.hint}
                  on={look === p.name}
                  tokens={kitTokens(p.brand, p.brand.scheme ?? shown)}
                  onClick={() => pickPreset(p)}
                />
              ))}
              <LookTile
                name="Custom"
                hint="Pick a background and a color; the rest follows."
                on={look === "custom"}
                tokens={look === "custom" ? kitTokens(brand, shown) : undefined}
                onClick={pickCustom}
              />
            </div>
            {look === "custom" && (
              <CustomPalette brand={brand} theme={shown} onTheme={brand.scheme ? undefined : setTheme} onChange={(patch) => set(patch)} />
            )}
            {brand.palette && <ContrastNote brand={brand} theme={shown} />}
          </Group>

          <Group id="brand-scheme" title="Theme" hint="Whether apps follow each person’s light or dark setting.">
            <div role="radiogroup" aria-labelledby="brand-scheme" className="grid grid-cols-1 gap-1 self-start rounded-[12px] bg-raised p-1 @md:inline-flex">
              {(
                [
                  [undefined, "Follow device"],
                  ["light", "Always light"],
                  ["dark", "Always dark"],
                ] as const
              ).map(([value, label]) => {
                const on = brand.scheme === value;
                return (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => set({ scheme: value }, value)}
                    className={`h-9 rounded-[9px] px-4 text-[14px] transition-colors duration-150 ${
                      on ? "bg-surface font-medium text-ink shadow-soft" : "text-ink-3 hover:text-ink"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <p className="text-[13px] text-ink-3">
              {brand.scheme
                ? `Every app shows its ${brand.scheme} theme, whatever the device asks for.`
                : brand.palette && (!brand.palette.light || !brand.palette.dark)
                  ? `The ${brand.palette.light ? "dark" : "light"} theme keeps the default colors: these page colors are drawn for ${brand.palette.light ? "light" : "dark"}.`
                  : "Each person sees the light or dark theme their device asks for."}
            </p>
          </Group>

          <Group id="brand-color" title="Primary button" hint="Main action buttons, active switches, selected choices and focus rings.">
            <div style={previewTokens} className="flex flex-wrap items-center gap-3 rounded-[12px] border border-(--k-border) bg-(--k-background) p-3.5 text-[13.5px]">
              <span className="inline-flex h-10 items-center justify-center rounded-(--k-radius-md) bg-(--k-primary) px-4 font-semibold text-(--k-primary-foreground) shadow-xs">
                Submit answer
              </span>
              <span className="inline-flex h-10 items-center justify-center rounded-(--k-radius-md) bg-(--k-primary) px-4 font-medium text-(--k-primary-foreground) opacity-50">
                Disabled
              </span>
              <span className="text-[12.5px] text-(--k-muted-foreground)">Shown in the {shown} theme</span>
            </div>
            <ColorPicker
              label="Primary button color"
              options={LIGHT}
              value={brand.color}
              background={brand.palette?.[brand.scheme ?? "light"]?.background}
              onChange={(color) => set({ color }, brand.scheme ?? "light")}
              withDefault
            />
            {brand.scheme !== "dark" && brand.color && paleOnLight(brand.color) && (
              <Suggestion
                hex={deeperForLight(brand.color)}
                onUse={(color) => set({ color }, "light")}
                label="Use a deeper shade"
              >
                This color is hard to see on white. Try a deeper shade:
              </Suggestion>
            )}
          </Group>

          {brand.scheme !== "light" && (
            <Group
              id="brand-dark"
              title="Dark theme"
              hint={brand.scheme === "dark" ? "Every app is shown in the dark theme." : "Apps follow each person’s light or dark setting."}
            >
              <label className={`flex items-start gap-3 text-[14.5px] text-ink ${brand.color || ownDark ? "" : "opacity-60"}`}>
                <input
                  type="checkbox"
                  checked={ownDark}
                  disabled={!brand.color && !ownDark}
                  onChange={(e) => set({ colorDark: e.target.checked ? darkFor(brand.color!) : undefined }, "dark")}
                  className="mt-1 size-4 accent-[var(--accent)]"
                />
                <span className="flex flex-col gap-0.5">
                  Use a different color in dark mode
                  <span className="text-[13px] text-ink-3">
                    {ownDark ? (
                      "Lighter colors read best on a dark background."
                    ) : brand.color ? (
                      <>
                        Dark mode uses <ColorWord hex={brand.color} /> too.
                      </>
                    ) : (
                      "Pick a color above first."
                    )}
                  </span>
                </span>
              </label>

              {ownDark ? (
                <>
                  <ColorPicker
                    label="Dark mode color"
                    options={DARK}
                    value={brand.colorDark}
                    background={brand.palette?.dark?.background}
                    onChange={(colorDark) => set({ colorDark }, "dark")}
                  />
                  {!brand.color && <p className="text-[13px] text-ink-3">With no color above, light mode uses this too.</p>}
                </>
              ) : null}
              {darkShown && darkOnDark(darkShown) && (
                <Suggestion
                  hex={ownDark ? lighterForDark(darkShown) : darkFor(darkShown)}
                  onUse={(colorDark) => set({ colorDark }, "dark")}
                  label="Use it in dark mode"
                >
                  {colorName(darkShown) ?? "This color"} is hard to see on dark. Try a lighter one:
                </Suggestion>
              )}
            </Group>
          )}

          <Group
            id="brand-secondary"
            title="Secondary buttons"
            hint="Cancel, Skip, outline actions and subtle fills — drawn from the page’s fill, border and text colors."
          >
            <div style={previewTokens} className="flex flex-wrap items-center gap-3 rounded-[12px] border border-(--k-border) bg-(--k-background) p-3.5 text-[13.5px] text-(--k-foreground)">
              <span className="inline-flex h-10 items-center justify-center rounded-(--k-radius-md) bg-(--k-muted) px-4 font-medium">
                Skip
              </span>
              <span className="inline-flex h-10 items-center justify-center rounded-(--k-radius-md) border border-(--k-border) bg-(--k-background) px-4 font-medium shadow-xs">
                Cancel
              </span>
              <span className="inline-flex h-10 items-center justify-center rounded-(--k-radius-md) px-3 font-medium text-(--k-muted-foreground)">
                Quiet action
              </span>
            </div>
            <div className="grid gap-x-6 gap-y-4 @md:grid-cols-2">
              <ColorField
                label="Secondary fill"
                value={shownPalette.muted}
                fallback={kitTokens(brand, shown)["--k-muted"]}
                clearable
                onChange={(muted) => setShownPalette({ muted })}
              />
              <ColorField
                label="Outline border"
                value={shownPalette.border}
                fallback={kitTokens(brand, shown)["--k-border"]}
                clearable
                onChange={(border) => setShownPalette({ border })}
              />
              <ColorField
                label="Quiet text"
                value={shownPalette.textMuted}
                fallback={kitTokens(brand, shown)["--k-muted-foreground"]}
                clearable
                onChange={(textMuted) => setShownPalette({ textMuted })}
              />
            </div>
          </Group>

          <Group
            id="brand-states"
            title="States"
            hint="Consistent status colors across every app. Use amber for fixable errors and items needing attention; reserve red strictly for uncaught errors."
          >
            <div
              style={previewTokens}
              className="grid gap-3 rounded-[12px] border border-(--k-border) bg-(--k-background) p-4 text-[13px] text-(--k-foreground) @md:grid-cols-2"
            >
              <div className="flex flex-col gap-1.5 rounded-(--k-radius-md) border border-(--k-border) bg-(--k-card) p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">Complete</span>
                  <span
                    className="inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      color: "var(--k-success)",
                      borderColor: "color-mix(in oklab, var(--k-success) 35%, transparent)",
                      backgroundColor: "color-mix(in oklab, var(--k-success) 10%, transparent)",
                    }}
                  >
                    Approved
                  </span>
                </div>
                <span className="text-[12px] text-(--k-muted-foreground)">Completed, approved, or paid work.</span>
              </div>

              <div className="flex flex-col gap-1.5 rounded-(--k-radius-md) border border-(--k-border) bg-(--k-card) p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">In progress</span>
                  <span
                    className="inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      borderColor: "color-mix(in oklab, var(--k-primary) 40%, transparent)",
                      backgroundColor: "color-mix(in oklab, var(--k-primary) 12%, transparent)",
                    }}
                  >
                    In progress
                  </span>
                </div>
                <span className="text-[12px] text-(--k-muted-foreground)">Active task, current step, or selected item.</span>
              </div>

              <div className="flex flex-col gap-1.5 rounded-(--k-radius-md) border border-(--k-border) bg-(--k-card) p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">Needs attention</span>
                  <span
                    className="inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      color: "var(--k-warning)",
                      borderColor: "color-mix(in oklab, var(--k-warning) 35%, transparent)",
                      backgroundColor: "color-mix(in oklab, var(--k-warning) 10%, transparent)",
                    }}
                  >
                    Sent back
                  </span>
                </div>
                <span className="text-[12px]" style={{ color: "var(--k-warning)" }}>
                  To fix: retake photo with the whole page visible
                </span>
                <span className="text-[12px] text-(--k-muted-foreground)">Amber for fixable errors, retakes, and warnings a person can act on.</span>
              </div>

              <div className="flex flex-col gap-1.5 rounded-(--k-radius-md) border border-(--k-border) bg-(--k-card) p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">Uncaught error</span>
                  <span
                    className="inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      color: "var(--k-danger)",
                      borderColor: "color-mix(in oklab, var(--k-danger) 35%, transparent)",
                      backgroundColor: "color-mix(in oklab, var(--k-danger) 10%, transparent)",
                    }}
                  >
                    Error
                  </span>
                </div>
                <span className="text-[12px] text-(--k-muted-foreground)">Red is reserved strictly for uncaught exceptions and system failures.</span>
              </div>
            </div>

            <div className="grid gap-x-6 gap-y-4 @md:grid-cols-2">
              <ColorField
                label="Complete (green)"
                value={shownPalette.success}
                fallback={kitTokens(brand, shown)["--k-success"]}
                clearable
                onChange={(success) => setShownPalette({ success })}
              />
              <ColorField
                label="Needs attention (amber)"
                value={shownPalette.warning}
                fallback={kitTokens(brand, shown)["--k-warning"]}
                clearable
                onChange={(warning) => setShownPalette({ warning })}
              />
              <ColorField
                label="Uncaught error (red)"
                value={shownPalette.danger}
                fallback={kitTokens(brand, shown)["--k-danger"]}
                clearable
                onChange={(danger) => setShownPalette({ danger })}
              />
            </div>
          </Group>

          <Group id="brand-corners" title="Corners" hint="Buttons, fields, cards and the selected item.">
            <div role="radiogroup" aria-labelledby="brand-corners" className="grid grid-cols-2 gap-1 self-start rounded-[12px] bg-raised p-1 @md:inline-flex">
              {radii.map((r) => {
                const on = (brand.radius || undefined) === r.value;
                return (
                  <button
                    key={r.name}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => set({ radius: r.value })}
                    className={`flex flex-col items-center gap-1.5 rounded-[9px] px-4 pt-3 pb-2 text-[12.5px] @md:min-w-[88px] transition-colors duration-150 ${
                      on ? "bg-surface font-medium text-ink shadow-soft" : "text-ink-3 hover:text-ink"
                    }`}
                  >
                    <svg width="46" height="30" viewBox="0 0 46 30" aria-hidden>
                      <rect x="1.5" y="1.5" width="43" height="27" rx={r.px * 0.75} fill={on ? "var(--accent-soft)" : "none"} stroke="currentColor" strokeWidth="1.5" />
                    </svg>
                    {r.name}
                  </button>
                );
              })}
            </div>
          </Group>

          <Group
            id="brand-font"
            title="Font"
            hint="Only fonts installed on each person’s computer show."
          >
            <div role="radiogroup" aria-labelledby="brand-font" className="grid gap-2 @md:grid-cols-2">
              {fonts.map((f) => {
                const on = (brand.font || undefined) === f.value;
                return (
                  <button
                    key={f.name}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => set({ font: f.value })}
                    className={`flex min-w-0 flex-col items-start gap-1 rounded-[12px] border px-4 py-3 text-left transition-colors duration-150 ${
                      on ? "border-ink bg-surface shadow-[0_0_0_1px_var(--ink)]" : "border-rule bg-surface hover:border-rule-strong"
                    }`}
                  >
                    <span className="flex w-full items-center justify-between gap-2 text-[12.5px] text-ink-3">
                      {f.name}
                      {on && <Check className="text-ink" />}
                    </span>
                    <span className="truncate text-[18px] leading-tight text-ink" style={{ fontFamily: f.value ?? KIT_FONT }}>
                      The quick brown fox
                    </span>
                  </button>
                );
              })}
            </div>
          </Group>

          {apps.length > 0 && (
            <Group id="brand-apps" title="Applies to" hint="Turn branding off for any app that should keep its own default look.">
              <ul className="-my-2 divide-y divide-rule-soft">
                {apps.map((app) => {
                  const branded = !(brand.unbranded ?? []).includes(app.name);
                  const labelId = `brand-app-${app.name}`;
                  return (
                    <li key={app.name} className="flex items-center justify-between gap-4 py-3">
                      <div id={labelId} className="flex min-w-0 flex-col gap-0.5">
                        <span className="truncate text-[14.5px] font-medium text-ink">{app.title}</span>
                        <span className="truncate font-mono text-[12px] text-ink-3">{app.name}</span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={branded}
                        aria-labelledby={labelId}
                        onClick={() => toggleApp(app.name, !branded)}
                        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                          branded ? "bg-accent" : "bg-rule-strong"
                        }`}
                      >
                        <span
                          aria-hidden
                          className={`inline-block size-5 rounded-full shadow-soft transition-transform duration-150 ease-out ${
                            branded ? "translate-x-[22px] bg-accent-ink" : "translate-x-0.5 bg-surface"
                          }`}
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Group>
          )}
        </div>
      </div>

      <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[14px] border border-rule bg-surface py-2.5 pr-2.5 pl-5 shadow-soft">
        <p aria-live="polite" className="text-[13px] text-ink-3">
          {confirmReset ? (
            <span className="text-ink">Reset every app to the default look?</span>
          ) : note.error ? (
            <span className="text-warn">{note.error}</span>
          ) : note.ok ? (
            <>
              <span className="text-ok">{note.ok}</span> Open apps pick it up when they reload.
            </>
          ) : dirty ? (
            <span className="text-ink">Not saved yet.</span>
          ) : (
            <span className="max-sm:hidden">Apps pick up a saved change the next time they load.</span>
          )}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {confirmReset ? (
            <>
              <button type="button" onClick={() => setConfirmReset(false)} className={buttonClass.quiet}>
                Cancel
              </button>
              <button type="button" disabled={pending} onClick={() => save({})} className={`${buttonClass.primary} h-9 px-3 text-[14px]`}>
                {pending ? "Resetting…" : "Reset"}
              </button>
            </>
          ) : (
            <>
              {dirty && (
                <button
                  type="button"
                  onClick={() => {
                    setBrand(saved);
                    setCustomOpen(false);
                    setNote({});
                  }}
                  className={buttonClass.quiet}
                >
                  Discard
                </button>
              )}
              <button
                type="button"
                disabled={pending || (!Object.keys(saved).length && !Object.keys(brand).length)}
                onClick={() => {
                  setConfirmReset(true);
                  setNote({});
                }}
                className={buttonClass.quiet}
              >
                Reset to default
              </button>
              <button type="button" disabled={!dirty || pending} onClick={() => save(brand)} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
                {pending ? "Saving…" : "Save"}
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}

/** A look to pick, drawn as a small page: its background, a card with text, and a button. */
function LookTile({ name, hint, on, tokens, onClick }: { name: string; hint: string; on: boolean; tokens?: Record<string, string>; onClick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={`flex min-w-0 items-center gap-3 rounded-[12px] border p-2.5 pr-4 text-left transition-colors duration-150 ${
        on ? "border-ink bg-surface shadow-[0_0_0_1px_var(--ink)]" : "border-rule bg-surface hover:border-rule-strong"
      }`}
    >
      {tokens ? (
        <span aria-hidden style={tokens as React.CSSProperties} className="flex h-14 w-20 shrink-0 rounded-[8px] bg-(--k-background) p-1.5 shadow-[inset_0_0_0_1px_rgb(0_0_0/0.08)]">
          <span className="flex flex-1 flex-col gap-1 rounded-[4px] border border-(--k-border) bg-(--k-card) p-1.5">
            <span className="h-1.5 w-8 rounded-full bg-(--k-foreground)" />
            <span className="h-1 w-10 rounded-full bg-(--k-muted-foreground)" />
            <span className="mt-auto h-2.5 rounded-[3px] bg-(--k-primary)" />
          </span>
        </span>
      ) : (
        <span aria-hidden className="grid h-14 w-20 shrink-0 place-items-center rounded-[8px] border border-dashed border-dash text-[18px] text-ink-3">
          +
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center justify-between gap-2 text-[14px] font-medium text-ink">
          {name}
          {on && <Check className="text-ink" />}
        </span>
        <span className="text-[13px] text-ink-3">{hint}</span>
      </span>
    </button>
  );
}

const PALETTE_LABELS: Record<keyof StrutPalette, string> = {
  background: "Background",
  muted: "Choices and fills",
  card: "Cards",
  text: "Text",
  textMuted: "Secondary text",
  border: "Lines",
  success: "Complete (green)",
  warning: "Needs attention (amber)",
  danger: "Uncaught error (red)",
};

/** The kit token each palette color takes the place of, for what a color left unset shows. */
const PALETTE_TOKENS: Record<keyof StrutPalette, string> = {
  background: "--k-background",
  muted: "--k-muted",
  card: "--k-card",
  text: "--k-foreground",
  textMuted: "--k-muted-foreground",
  border: "--k-border",
  success: "--k-success",
  warning: "--k-warning",
  danger: "--k-danger",
};

/**
 * One theme's page colors, picked from a background and the color: the
 * background derives cards, fills, text and lines in its own hue, and
 * Advanced sets any of them by hand (status colors are under States).
 */
function CustomPalette({
  brand,
  theme,
  onTheme,
  onChange,
}: {
  brand: StrutBrand;
  theme: Theme;
  /** Absent when the brand holds every page to one theme. */
  onTheme?: (t: Theme) => void;
  onChange: (patch: StrutBrand) => void;
}) {
  const palette = brand.palette?.[theme] ?? {};
  const tokens = kitTokens(brand, theme);
  const setPalette = (next: StrutPalette) => onChange({ palette: { ...brand.palette, [theme]: next } });
  // The dark theme's own color when it has one; otherwise the one color both themes use.
  const accentField = theme === "dark" && brand.colorDark ? "colorDark" : "color";

  return (
    <div className="flex flex-col gap-4 border-t border-rule pt-4">
      {onTheme && (
        <div className="flex flex-wrap items-center gap-3">
          <span id="brand-custom-theme" className="text-[13px] text-ink-3">
            Colors for
          </span>
          <div role="radiogroup" aria-labelledby="brand-custom-theme" className="inline-flex gap-0.5 rounded-lg bg-raised p-0.5">
            {(["light", "dark"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={theme === t}
                onClick={() => onTheme(t)}
                className={`h-7 rounded-md px-2.5 text-[12.5px] font-medium transition-colors duration-150 ${
                  theme === t ? "bg-surface text-ink shadow-soft" : "text-ink-3 hover:text-ink"
                }`}
              >
                {t === "light" ? "Light theme" : "Dark theme"}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-x-6 gap-y-4">
        <ColorField
          label="Background"
          value={palette.background ?? tokens["--k-background"]}
          onChange={(background) => background && setPalette({ success: palette.success, warning: palette.warning, danger: palette.danger, ...derivePalette(background) })}
        />
        <ColorField label="Button color" value={themeColor(brand, theme)} onChange={(color) => color && onChange({ [accentField]: color })} />
      </div>
      <p className="text-[13px] text-ink-3">Cards, choices, text and lines follow the background in its own hue. A new background redraws them.</p>

      <details className="group">
        <summary className="inline-flex cursor-pointer items-center gap-1.5 text-[13.5px] font-medium text-ink-2 select-none hover:text-ink">
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="transition-transform duration-150 group-open:rotate-90">
            <path d="M4.5 2.5l3.5 3.5-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Advanced
        </summary>
        <div className="mt-4 grid gap-x-6 gap-y-4 @md:grid-cols-2">
          {PALETTE_FIELDS.filter((k) => k !== "background" && !(STATUS_FIELDS as readonly string[]).includes(k)).map((k) => (
            <ColorField
              key={k}
              label={PALETTE_LABELS[k]}
              value={palette[k]}
              fallback={tokens[PALETTE_TOKENS[k]]}
              clearable
              onChange={(hex) => setPalette({ ...palette, [k]: hex })}
            />
          ))}
        </div>
      </details>
    </div>
  );
}

/** A labelled color: the platform's picker on a swatch, and a hex field. Unset shows what the kit draws instead. */
function ColorField({
  label,
  value,
  fallback,
  clearable,
  onChange,
}: {
  label: string;
  value: string | undefined;
  fallback?: string;
  clearable?: boolean;
  onChange: (hex: string | undefined) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13px] font-medium text-ink-2">{label}</span>
      <span className="flex items-center gap-2">
        <span className="relative size-10 shrink-0 rounded-[10px]">
          <input
            type="color"
            data-own-ring
            aria-label={`${label}: any color`}
            value={value ?? (fallback && parseHex(fallback)) ?? "#000000"}
            onChange={(e) => {
              const hex = parseHex(e.target.value);
              if (hex) onChange(hex);
            }}
            className="peer absolute inset-0 z-10 size-full cursor-pointer rounded-[10px] opacity-0"
          />
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-[10px] shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent"
            style={{ background: value ?? fallback }}
          />
        </span>
        <HexField label={label} value={value} clearable={clearable} onChange={(hex) => (hex || clearable ? onChange(hex) : undefined)} />
        {clearable && value && (
          <button
            type="button"
            onClick={() => onChange(undefined)}
            aria-label={`Reset ${label}`}
            className="text-[12.5px] text-ink-3 transition-colors hover:text-ink"
          >
            Reset
          </button>
        )}
      </span>
    </div>
  );
}

/** Each pair on the theme's page that reads under 4.5:1, measured, rounded down so 4.44 never shows as 4.5. */
function ContrastNote({ brand, theme }: { brand: StrutBrand; theme: Theme }) {
  const problems = contrastProblems(brand, theme);
  if (!problems.length) return null;
  return (
    <div role="status" className="flex flex-col gap-1 rounded-[12px] bg-warn-soft px-4 py-3 text-[13.5px] text-ink-2">
      {problems.map((p) => (
        <span key={p.what}>
          {p.what} reads at <span className="font-medium text-ink tabular-nums">{(Math.floor(p.ratio * 10) / 10).toFixed(1)}:1</span> in the {theme} theme.
        </span>
      ))}
      <span className="text-ink-3">Text needs {TEXT_CONTRAST}:1 to read easily. Pick a lighter or darker color.</span>
    </div>
  );
}

function Group({ id, title, hint, children }: { id: string; title: string; hint: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="text-[12px] font-semibold tracking-[0.06em] text-ink-3 uppercase md:text-[13px]">
          {title}
        </h2>
        <p className="text-[14px] text-ink-2">{hint}</p>
      </div>
      <div className="flex flex-col gap-4 rounded-[14px] border border-rule bg-surface p-5 md:p-6">{children}</div>
    </section>
  );
}

const RAINBOW = "conic-gradient(from 0deg, #f43f5e, #f59e0b, #84cc16, #10b981, #06b6d4, #3b82f6, #8b5cf6, #ec4899, #f43f5e)";
const KIT_DEFAULT = "linear-gradient(135deg, #171717 50%, #e5e5e5 50%)";
const ring = "ring-2 ring-ink ring-offset-2 ring-offset-surface";
const swatch =
  "relative grid size-9 shrink-0 place-items-center rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.1)] transition-transform duration-150 hover:scale-110 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent";

/**
 * A row of swatches, the kit's default first (where unset is a choice) and
 * a custom color last (the platform's own picker), with a hex field kept in
 * sync and the button text strut will pick for the color.
 */
function ColorPicker({
  label,
  options,
  value,
  background,
  onChange,
  withDefault,
}: {
  label: string;
  options: Array<{ name: string; hex: string }>;
  value: string | undefined;
  background?: string;
  onChange: (hex: string | undefined) => void;
  withDefault?: boolean;
}) {
  const named = options.find((o) => o.hex === value);
  const custom = !!value && !named;
  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label={label} className="flex flex-wrap gap-2.5 p-1">
        {withDefault && (
          <button
            type="button"
            data-own-ring
            aria-pressed={!value}
            aria-label="Default"
            title="Default: near-black, light grey in dark mode"
            onClick={() => onChange(undefined)}
            className={`${swatch} ${!value ? ring : ""}`}
            style={{ background: KIT_DEFAULT }}
          >
            {!value && <Check className="text-white mix-blend-difference" />}
          </button>
        )}
        {options.map((o) => (
          <button
            key={o.hex}
            type="button"
            data-own-ring
            aria-pressed={value === o.hex}
            aria-label={o.name}
            title={`${o.name} ${o.hex}`}
            onClick={() => onChange(o.hex)}
            className={`${swatch} ${value === o.hex ? ring : ""}`}
            style={{ background: o.hex }}
          >
            {value === o.hex && <Check style={{ color: textOn(o.hex) }} />}
          </button>
        ))}
        <span className={`relative size-9 shrink-0 rounded-full transition-transform duration-150 hover:scale-110 ${custom ? ring : ""}`} title="Any color">
          <input
            type="color"
            data-own-ring
            aria-label={`${label}: any color`}
            value={value ?? "#4f46e5"}
            onChange={(e) => onChange(parseHex(e.target.value) ?? undefined)}
            className="peer absolute inset-0 z-10 size-full rounded-full opacity-0"
          />
          <span aria-hidden className="absolute inset-0 rounded-full peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-accent" style={{ background: RAINBOW }} />
          {custom && (
            <span aria-hidden className="absolute inset-[5px] grid place-items-center rounded-full" style={{ background: value }}>
              <Check style={{ color: textOn(value) }} />
            </span>
          )}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <HexField label={label} value={value} onChange={onChange} />
        <span className="text-[14px] text-ink">{named?.name ?? (custom ? "Custom" : "Default")}</span>
        {value ? <TextOn hex={value} background={background} /> : <span className="text-[13px] text-ink-3">Default: near-black buttons, light grey in dark mode.</span>}
      </div>
    </div>
  );
}

/**
 * `#rrggbb` applies as it is typed; `#rgb` once the field is left, so
 * typing a long one never flashes the short one it starts with.
 */
function HexField({
  label,
  value,
  clearable,
  onChange,
}: {
  label: string;
  value: string | undefined;
  clearable?: boolean;
  onChange: (hex: string | undefined) => void;
}) {
  const [text, setText] = useState(value ?? "");
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (parseHex(text) !== value) setText(value ?? "");
  }
  const commit = () => {
    if (clearable && text.trim() === "") {
      onChange(undefined);
      setText("");
      return;
    }
    const hex = parseHex(text);
    if (hex) {
      onChange(hex);
      setText(hex);
    } else setText(value ?? "");
  };
  const bad = text.trim() !== "" && !parseHex(text);
  return (
    <input
      aria-label={`${label}, hex`}
      value={text}
      placeholder="#rrggbb"
      spellCheck={false}
      autoComplete="off"
      maxLength={7}
      onChange={(e) => {
        setText(e.target.value);
        if (/^#?[0-9a-f]{6}$/i.test(e.target.value.trim())) onChange(parseHex(e.target.value)!);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        commit();
      }}
      aria-invalid={bad || undefined}
      className={`h-10 w-[116px] rounded-[10px] border bg-surface px-3 font-mono text-[14px] text-ink placeholder:text-ink-3 focus:outline-none ${
        bad ? "border-warn" : "border-rule-strong focus:border-ink-3"
      }`}
    />
  );
}

/** The text strut will put on the color, and how well it reads. */
function TextOn({ hex, background }: { hex: string; background?: string }) {
  const text = textOnColor(hex, background);
  const label = text === "#ffffff" ? "White" : text === "#0a0a0a" ? "Near-black" : "Page";
  return (
    <span className="inline-flex items-center gap-2 text-[13px] text-ink-3">
      <span className="inline-flex h-7 items-center rounded-md px-2.5 text-[12.5px] font-semibold" style={{ background: hex, color: text }}>
        Button
      </span>
      {label} text, {contrast(hex, text).toFixed(1)}:1
    </span>
  );
}

function Suggestion({
  hex,
  onUse,
  label,
  children,
}: {
  hex: string;
  onUse: (hex: string) => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[12px] bg-warn-soft px-4 py-3 text-[13.5px] text-ink-2">
      <span className="min-w-0 flex-[1_1_240px]">
        {children}{" "}
        <span className="inline-flex items-center gap-1.5 align-middle font-mono text-[13px] text-ink">
          <span aria-hidden className="inline-block size-3.5 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)]" style={{ background: hex }} />
          {hex}
        </span>
      </span>
      <button
        type="button"
        onClick={() => onUse(hex)}
        className="inline-flex h-8 items-center rounded-lg border border-rule-strong bg-surface px-3 text-[13px] font-medium text-ink transition-colors duration-150 hover:border-ink-3"
      >
        {label}
      </button>
    </div>
  );
}

function ColorWord({ hex }: { hex: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 align-middle">
      <span aria-hidden className="inline-block size-3 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)]" style={{ background: hex }} />
      {colorName(hex) ?? hex}
    </span>
  );
}

function Check({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className} style={style}>
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  );
}
