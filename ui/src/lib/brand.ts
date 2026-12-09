import type { StrutBrand, StrutPalette } from "@/lib/strut/client";

/**
 * The Branding page's arithmetic, none of it a copy of the brand: strut
 * keeps that (`GET /brand`, specs/API.md §14.12). `textOn` and
 * `brandStyles` are strut's own (`src/brand.ts`), so the preview hands its
 * components exactly the variables strut's host hands an app, and
 * `kitTokens` reads them the way the kit's stylesheet does
 * (`kit/src/styles/base.css`), falling back to the kit's neutral defaults.
 */

export type Theme = "light" | "dark";

/** A palette's colors, in strut's order (strut `src/brand.ts`). */
export const PALETTE_FIELDS = ["background", "muted", "card", "text", "textMuted", "border", "success", "warning", "danger"] as const;

/** Semantic status colors within a palette. */
export const STATUS_FIELDS = ["success", "warning", "danger"] as const;

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** `#rgb`, `#rrggbb`, or either without the `#`, as lowercase `#rrggbb`; null for anything else. */
export function parseHex(input: string): string | null {
  const m = HEX.exec(input.trim());
  if (!m) return null;
  const h = m[1]!.toLowerCase();
  return h.length === 3 ? `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}` : `#${h}`;
}

const rgb = (hex: string): [number, number, number] => {
  const h = (parseHex(hex) ?? "#000000").slice(1);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
};

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Strut's pick for the text on a brand color: near-black `#0a0a0a` or white, whichever has the higher contrast. */
export function textOn(hex: string): string {
  const l = luminance(hex);
  const dark = 0.0032; // #0a0a0a, the kit's foreground
  return (l + 0.05) / (dark + 0.05) >= 1.05 / (l + 0.05) ? "#0a0a0a" : "#ffffff";
}

/**
 * Strut's `textOnColor`: the theme's page background when it reads on the
 * color (dark green on lime), else `textOn`.
 */
export function textOnColor(color: string, background?: string): string {
  return background && contrast(color, background) >= 4.5 ? background : textOn(color);
}

/** Each palette field and the standard variable strut sends it as. */
const PALETTE_VARS: Record<keyof StrutPalette, string> = {
  background: "--color-background-primary",
  muted: "--color-background-secondary",
  card: "--color-background-tertiary",
  text: "--color-text-primary",
  textMuted: "--color-text-secondary",
  border: "--color-border-primary",
  success: "--color-text-success",
  warning: "--color-text-warning",
  danger: "--color-text-danger",
};

export type BrandStyleSet = Record<Theme, { variables: Record<string, string> }> & { scheme?: Theme };

/** Strut's `brandStyles`: each theme's MCP Apps style variables and the scheme, or null when the brand sets no look. */
export function brandStyles(brand: StrutBrand): BrandStyleSet | null {
  const palette = cleanPalette(brand.palette);
  if (!brand.color && !brand.colorDark && !brand.radius && !brand.font && !palette && !brand.scheme) return null;
  const forTheme = (color: string | undefined, p: StrutPalette | undefined) => {
    const v: Record<string, string> = {};
    for (const k of PALETTE_FIELDS) if (p?.[k]) v[PALETTE_VARS[k]] = p[k];
    // No card of its own: a card is the quiet fill.
    if (p?.muted && !p.card) v["--color-background-tertiary"] = p.muted;
    if (color) {
      v["--color-background-inverse"] = color;
      v["--color-text-inverse"] = textOnColor(color, p?.background);
      v["--color-ring-primary"] = color;
    }
    if (brand.radius) v["--border-radius-md"] = brand.radius;
    if (brand.font) v["--font-sans"] = brand.font;
    return { variables: v };
  };
  return {
    light: forTheme(brand.color ?? brand.colorDark, palette?.light),
    dark: forTheme(brand.colorDark ?? brand.color, palette?.dark),
    ...(brand.scheme ? { scheme: brand.scheme } : {}),
  };
}

/** The kit's defaults (base.css, shadcn neutral, as hex), for what a brand leaves unset. */
const KIT = {
  light: {
    background: "#ffffff",
    foreground: "#0a0a0a",
    card: "#ffffff",
    border: "#e5e5e5",
    input: "#e5e5e5",
    muted: "#f5f5f5",
    mutedForeground: "#737373",
    sidebar: "#fafafa",
    sidebarAccent: "#f5f5f5",
    primary: "#171717",
    primaryForeground: "#fafafa",
    sidebarPrimary: "#171717",
    sidebarPrimaryForeground: "#fafafa",
    ring: "#a1a1a1",
    success: "#03813a",
    warning: "#b55200",
    danger: "#e30117",
  },
  dark: {
    background: "#0a0a0a",
    foreground: "#fafafa",
    card: "#171717",
    border: "rgb(255 255 255 / 0.1)",
    input: "rgb(255 255 255 / 0.15)",
    muted: "#262626",
    mutedForeground: "#a1a1a1",
    sidebar: "#171717",
    sidebarAccent: "#262626",
    primary: "#e5e5e5",
    primaryForeground: "#171717",
    sidebarPrimary: "#1447e6",
    sidebarPrimaryForeground: "#fafafa",
    ring: "#737373",
    success: "#05df72",
    warning: "#f9bc06",
    danger: "#ff6668",
  },
} as const;

/** Tailwind's `font-sans`, which the kit keeps when no font is sent. */
export const KIT_FONT = 'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"';
export const KIT_RADIUS = "0.625rem";

/**
 * The kit's tokens for one theme under a brand: `--k-*` custom properties
 * for the preview's wrapper, each read from strut's variables the way
 * `kit/src/styles/base.css` reads them.
 */
export function kitTokens(brand: StrutBrand, theme: Theme): Record<string, string> {
  const v = brandStyles(brand)?.[theme].variables ?? {};
  const k = KIT[theme];
  const primary = v["--color-background-inverse"];
  const primaryForeground = v["--color-text-inverse"];
  const background = v["--color-background-primary"];
  const muted = v["--color-background-secondary"];
  const tertiary = v["--color-background-tertiary"];
  const border = v["--color-border-primary"];
  return {
    "--k-background": background ?? k.background,
    "--k-foreground": v["--color-text-primary"] ?? k.foreground,
    "--k-card": tertiary ?? background ?? k.card,
    "--k-border": border ?? k.border,
    "--k-input": border ?? k.input,
    "--k-muted": muted ?? k.muted,
    "--k-muted-foreground": v["--color-text-secondary"] ?? k.mutedForeground,
    "--k-sidebar": muted ?? k.sidebar,
    "--k-sidebar-accent": tertiary ?? k.sidebarAccent,
    "--k-primary": primary ?? k.primary,
    "--k-primary-foreground": primaryForeground ?? k.primaryForeground,
    "--k-sidebar-primary": primary ?? k.sidebarPrimary,
    "--k-sidebar-primary-foreground": primaryForeground ?? k.sidebarPrimaryForeground,
    "--k-ring": v["--color-ring-primary"] ?? k.ring,
    "--k-success": v["--color-text-success"] ?? k.success,
    "--k-warning": v["--color-text-warning"] ?? k.warning,
    "--k-danger": v["--color-text-danger"] ?? k.danger,
    "--k-radius": v["--border-radius-md"] ?? KIT_RADIUS,
    "--k-font": v["--font-sans"] ?? KIT_FONT,
  };
}

/** The theme a page is shown in: the brand's scheme when it holds one, else the one asked for. */
export const shownTheme = (brand: StrutBrand, theme: Theme): Theme => brand.scheme ?? theme;

/** The color each theme shows: each falls back to the other, then to the kit's. */
export function themeColor(brand: StrutBrand, theme: Theme): string {
  return kitTokens(brand, theme)["--k-primary"]!;
}

// ── reading a color against its page ───────────────────────────────────

/** What a button sits on: the kit's white page, and its dark card (the lighter of its dark surfaces). */
export const PAGE: Record<Theme, string> = { light: "#ffffff", dark: "#171717" };

/** WCAG's floor for a control against what is around it. Below it, a button is hard to pick out. */
const READABLE = 3;
/** Where a suggestion lands: comfortably past the floor. */
const COMFORTABLE = 4.5;

/** Too pale to pick out on a white page. */
export const paleOnLight = (hex: string) => contrast(hex, PAGE.light) < READABLE;
/** Too dark to pick out on the dark theme's background. */
export const darkOnDark = (hex: string) => contrast(hex, PAGE.dark) < READABLE;

function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = rgb(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    const c = u < 1 / 6 ? p + (q - p) * 6 * u : u < 1 / 2 ? q : u < 2 / 3 ? p + (q - p) * (2 / 3 - u) * 6 : p;
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(h + 1 / 3)}${channel(h)}${channel(h - 1 / 3)}`;
}

/** The same hue and saturation, lighter or darker until it reads comfortably on `page`. */
function shiftUntilReadable(hex: string, page: string, step: 1 | -1): string {
  const [h, s, l] = toHsl(hex);
  for (let i = Math.round(l * 100); i >= 0 && i <= 100; i += step) {
    const c = fromHsl(h, s, i / 100);
    if (contrast(c, page) >= COMFORTABLE) return c;
  }
  return step > 0 ? "#ffffff" : "#000000";
}

/** A lighter tint of `hex` that reads on the dark theme's background. */
export const lighterForDark = (hex: string) => shiftUntilReadable(hex, PAGE.dark, 1);
/** A deeper shade of `hex` that reads on a white page. */
export const deeperForLight = (hex: string) => shiftUntilReadable(hex, PAGE.light, -1);

// ── the choices ─────────────────────────────────────────────────────────

/** Brand colors to click, each with a lighter twin for the dark theme. */
export const SWATCHES: ReadonlyArray<{ name: string; light: string; dark: string }> = [
  { name: "Rose", light: "#e11d48", dark: "#fb7185" },
  { name: "Orange", light: "#ea580c", dark: "#fb923c" },
  { name: "Amber", light: "#d97706", dark: "#fbbf24" },
  { name: "Emerald", light: "#059669", dark: "#34d399" },
  { name: "Teal", light: "#0d9488", dark: "#2dd4bf" },
  { name: "Sky", light: "#0284c7", dark: "#38bdf8" },
  { name: "Blue", light: "#2563eb", dark: "#60a5fa" },
  { name: "Indigo", light: "#4f46e5", dark: "#818cf8" },
  { name: "Violet", light: "#7c3aed", dark: "#a78bfa" },
  { name: "Pink", light: "#db2777", dark: "#f472b6" },
  { name: "Navy", light: "#1e3a8a", dark: "#93c5fd" },
  { name: "Slate", light: "#475569", dark: "#94a3b8" },
];

/** A swatch's name for a color, in either theme. */
export const colorName = (hex: string | undefined) => (hex ? SWATCHES.find((s) => s.light === hex || s.dark === hex)?.name : undefined);

/**
 * The color to offer the dark theme for a light one: a swatch's own twin,
 * else a lighter tint when it is too dark to read there, else itself.
 */
export function darkFor(hex: string): string {
  return SWATCHES.find((s) => s.light === hex)?.dark ?? (darkOnDark(hex) ? lighterForDark(hex) : hex);
}

/** Corners, smallest first. Default (unset) is the kit's 0.625rem. */
export const RADII: ReadonlyArray<{ name: string; value: string | undefined; px: number }> = [
  { name: "Square", value: "0", px: 0 },
  { name: "Subtle", value: "0.375rem", px: 6 },
  { name: "Default", value: undefined, px: 10 },
  { name: "Round", value: "1rem", px: 16 },
];

/**
 * The fonts a brand can pick. An app's page loads no font from the network:
 * strut ships Inter, Figtree and Instrument Sans and sends the one a brand
 * names with its styles (strut's src/brand.ts `SHIPPED_FONTS`; this page
 * draws them from public/fonts); the rest are the viewer's own, and Avenir
 * Next and Rounded are Apple's, so elsewhere the system's sans shows.
 * Default is the kit's: the system font.
 */
export const FONTS: ReadonlyArray<{ name: string; value: string | undefined }> = [
  { name: "Default", value: undefined },
  { name: "System sans", value: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
  { name: "Avenir Next", value: '"Avenir Next", Avenir, "Segoe UI", system-ui, sans-serif' },
  { name: "Inter", value: "Inter, ui-sans-serif, system-ui, sans-serif" },
  { name: "Figtree", value: "Figtree, ui-sans-serif, system-ui, sans-serif" },
  { name: "Instrument Sans", value: '"Instrument Sans", ui-sans-serif, system-ui, sans-serif' },
  { name: "Rounded", value: 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif' },
  { name: "Mono", value: 'ui-monospace, "SF Mono", Menlo, monospace' },
];

// ── the page's colors ───────────────────────────────────────────────────

type Oklch = [l: number, c: number, h: number];

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** OKLCH of a hex color: lightness 0 to 1, chroma, hue in degrees. */
export function toOklch(hex: string): Oklch {
  const [r, g, b] = rgb(hex).map((x) => toLinear(x / 255)) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.hypot(A, B);
  return [L, C, C < 1e-4 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}

function oklchToLinear([L, C, h]: Oklch): [number, number, number] {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** A hex color for an OKLCH one, its chroma lowered until it fits sRGB. */
export function fromOklch(l: number, c: number, h: number): string {
  const L = Math.min(1, Math.max(0, l));
  let C = Math.max(0, c);
  let lin = oklchToLinear([L, C, h]);
  while (C > 0 && lin.some((x) => x < -1e-4 || x > 1 + 1e-4)) {
    C = Math.max(0, C - 0.002);
    lin = oklchToLinear([L, C, h]);
  }
  return `#${lin
    .map((x) => Math.round(fromLinear(Math.min(1, Math.max(0, x))) * 255).toString(16).padStart(2, "0"))
    .join("")}`;
}

/**
 * A page's colors from its background alone, in OKLCH with the background's
 * hue: surfaces a step lighter on a dark page and a step either side of a
 * light one, text near the far end, secondary text between, each moved
 * further out until it reads at 4.5:1 on the page and on a card. Status
 * colors stay the kit's.
 */
export function derivePalette(background: string): StrutPalette {
  const bg = parseHex(background) ?? "#ffffff";
  const [L, C, h] = toOklch(bg);
  const at = (l: number, c: number) => fromOklch(l, c, h);
  const dark = contrast(bg, "#ffffff") > contrast(bg, "#000000");
  /** From `l` toward white on a dark page, black on a light one, until it reads on every surface. */
  const readable = (l: number, c: number, on: string[]) => {
    const step = dark ? 0.01 : -0.01;
    let hex = at(l, c);
    for (let i = l + step; i >= 0 && i <= 1 && on.some((s) => contrast(hex, s) < TEXT_CONTRAST); i += step) hex = at(i, c);
    return on.some((s) => contrast(hex, s) < TEXT_CONTRAST) ? (dark ? "#ffffff" : "#000000") : hex;
  };
  const surfaces = dark
    ? { card: at(L + 0.055, C * 1.05), muted: at(L + 0.075, C * 1.05), border: at(L + 0.115, C * 1.1) }
    : { card: at(Math.min(1, L + 0.035), C * 0.3), muted: at(L - 0.04, C * 1.6), border: at(L - 0.065, C * 1.6) };
  const on = [bg, surfaces.card];
  return {
    background: bg,
    ...surfaces,
    text: dark ? readable(0.965, Math.min(C * 0.2, 0.012), [...on, surfaces.muted]) : readable(0.2, Math.min(C * 1.2, 0.02), [...on, surfaces.muted]),
    textMuted: dark ? readable(0.79, Math.min(C * 0.65, 0.05), on) : readable(0.47, Math.min(C * 1.5, 0.03), on),
  };
}

/** WCAG's line for text under 24px. */
export const TEXT_CONTRAST = 4.5;

/** Each pair of a theme's page that reads under 4.5:1, with its ratio. */
export function contrastProblems(brand: StrutBrand, theme: Theme): Array<{ what: string; ratio: number }> {
  const t = kitTokens(brand, theme);
  const bg = t["--k-background"]!;
  const card = t["--k-card"]!;
  const pairs: Array<[string, string, string]> = [
    ["Text", t["--k-foreground"]!, bg],
    ["Secondary text", t["--k-muted-foreground"]!, bg],
    ["Text on a card", t["--k-foreground"]!, card],
    ["Text on choices", t["--k-foreground"]!, t["--k-muted"]!],
    ["Button text", t["--k-primary-foreground"]!, t["--k-primary"]!],
  ];
  for (const [label, key] of [
    ["Success", "--k-success"],
    ["Warning", "--k-warning"],
    ["Danger", "--k-danger"],
  ] as const) {
    const color = t[key]!;
    if (!color.startsWith("#")) continue;
    const onBg = bg.startsWith("#") ? contrast(color, bg) : Infinity;
    const onCard = card !== bg && card.startsWith("#") ? contrast(color, card) : Infinity;
    if (onCard < onBg) pairs.push([`${label} on a card`, color, card]);
    else pairs.push([label, color, bg]);
  }
  return pairs
    .filter(([, a, b]) => a.startsWith("#") && b.startsWith("#"))
    .map(([what, a, b]) => ({ what, ratio: contrast(a, b) }))
    .filter((p) => p.ratio < TEXT_CONTRAST);
}

/** A ready look: the palette, and the color and scheme drawn for it. */
export interface PalettePreset {
  name: string;
  hint: string;
  brand: Pick<StrutBrand, "color" | "colorDark" | "palette" | "scheme">;
}

export const PALETTE_PRESETS: ReadonlyArray<PalettePreset> = [
  {
    name: "Stadeum paper",
    hint: "Warm paper and ink, light and dark.",
    brand: {
      color: "#23436b",
      colorDark: "#9db7d9",
      palette: {
        light: { background: "#f6f4ee", muted: "#ece8de", card: "#ffffff", text: "#1b1a17", textMuted: "#5f5b52", border: "#e4e0d6", danger: "#d40015" },
        dark: { background: "#161513", muted: "#2a2824", card: "#1f1e1b", text: "#eeebe4", textMuted: "#a19b8f", border: "#34322d" },
      },
    },
  },
  {
    name: "Forest",
    hint: "Deep green with lime buttons, always dark.",
    brand: {
      color: "#d0ff4f",
      scheme: "dark",
      palette: {
        dark: {
          background: "#0d3b29",
          muted: "#21503c",
          card: "#1a4a35",
          text: "#f2f5ee",
          textMuted: "#a7c2b1",
          border: "#2a5c46",
          success: "#6ee7b7",
          warning: "#f5d87a",
          danger: "#fca5a5",
        },
      },
    },
  },
];

// ── comparing ───────────────────────────────────────────────────────────

const LOOK_FIELDS = ["name", "color", "colorDark", "radius", "font", "scheme"] as const;

function cleanPalette(p: StrutBrand["palette"]): StrutBrand["palette"] {
  const out: NonNullable<StrutBrand["palette"]> = {};
  for (const theme of ["light", "dark"] as const) {
    const kept: StrutPalette = {};
    for (const k of PALETTE_FIELDS) if (p?.[theme]?.[k]) kept[k] = p[theme][k];
    if (Object.keys(kept).length) out[theme] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The brand as strut keeps it: fields set to nothing dropped, keys in one order. */
export function cleanBrand(b: StrutBrand): StrutBrand {
  const out: StrutBrand = {};
  for (const k of LOOK_FIELDS) if (b[k]) (out as Record<string, unknown>)[k] = b[k];
  const palette = cleanPalette(b.palette);
  if (palette) out.palette = palette;
  if (Array.isArray(b.unbranded)) {
    const unbranded = [...new Set(b.unbranded.map((x) => x.trim()).filter(Boolean))].sort();
    if (unbranded.length) out.unbranded = unbranded;
  }
  return out;
}

/** Return a copy of `brand` with one app opted into (`branded: true`) or out of (`branded: false`) branding. */
export function withAppBranded(brand: StrutBrand, name: string, branded: boolean): StrutBrand {
  const unbranded = new Set(brand.unbranded ?? []);
  if (branded) unbranded.delete(name);
  else unbranded.add(name);
  return cleanBrand({ ...brand, unbranded: unbranded.size ? [...unbranded] : undefined });
}

/** Whether two palettes set the same colors. */
export const samePalette = (a: StrutBrand["palette"], b: StrutBrand["palette"]) => JSON.stringify(cleanPalette(a)) === JSON.stringify(cleanPalette(b));

/** Whether two brands set the same name and look. */
export const sameBrand = (a: StrutBrand, b: StrutBrand) => JSON.stringify(cleanBrand(a)) === JSON.stringify(cleanBrand(b));
