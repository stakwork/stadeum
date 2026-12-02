/**
 * Strut's brand check, copied from strut `src/brand.ts` (`brandProblem`,
 * `normalizeBrand`, stakwork/strut#538 and #988) so the fake strut's
 * `PUT /brand` refuses and keeps exactly what the real one does.
 */
import { PALETTE_FIELDS } from "@/lib/brand";
import type { StrutBrand, StrutPalette } from "@/lib/strut/client";

const FIELDS = ["name", "color", "colorDark", "radius", "font", "palette", "scheme", "unbranded"] as const;
const SHAPE = "the brand is { name?, color?, colorDark?, radius?, font?, palette?, scheme?, unbranded? }";
/** Plain text, no control characters. */
const NAME = /^[^\p{Cc}]{1,60}$/u;
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const LENGTH = /^(?:0|\d{1,3}(?:\.\d{1,3})?(?:px|rem|em))$/;
/** Names, quotes, commas and spaces: nothing that could end the value. */
const FONT = /^[\p{L}\p{N} "',._-]{1,200}$/u;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Why `body` is not a brand, or undefined. An empty string or null clears a field. */
export function brandProblem(body: unknown): string | undefined {
  if (!isRecord(body)) return SHAPE;
  for (const [k, v] of Object.entries(body)) {
    if (!(FIELDS as readonly string[]).includes(k)) return `unknown field "${k}" (${SHAPE})`;
    if (v === null || v === "") continue;
    if (k === "palette") {
      const problem = paletteProblem(v);
      if (problem) return problem;
      continue;
    }
    if (k === "unbranded") {
      const problem = unbrandedProblem(v);
      if (problem) return problem;
      continue;
    }
    if (typeof v !== "string") return `${k} is a string`;
    if ((k === "color" || k === "colorDark") && !HEX.test(v)) return `${k} is a hex color, #rrggbb`;
    if (k === "radius" && !LENGTH.test(v)) return "radius is a length in px, rem or em (0.5rem, 6px)";
    if (k === "font" && !FONT.test(v)) return 'font is a font-family list ("Avenir Next", system-ui, sans-serif)';
    if (k === "name" && !NAME.test(v.trim())) return "name is plain text, 1 to 60 characters";
    if (k === "scheme" && v !== "light" && v !== "dark") return 'scheme is "light" or "dark"';
  }
  return undefined;
}

function paletteProblem(v: unknown): string | undefined {
  if (!isRecord(v)) return "palette is { light?, dark? }";
  for (const [theme, colors] of Object.entries(v)) {
    if (theme !== "light" && theme !== "dark") return `unknown palette theme "${theme}" (palette is { light?, dark? })`;
    if (colors === null) continue;
    if (!isRecord(colors)) return `palette.${theme} is { ${PALETTE_FIELDS.join("?, ")}? }`;
    for (const [k, c] of Object.entries(colors)) {
      if (!(PALETTE_FIELDS as readonly string[]).includes(k)) return `unknown palette color "${k}" (${PALETTE_FIELDS.join(", ")})`;
      if (c === null || c === "") continue;
      if (typeof c !== "string" || !HEX.test(c)) return `palette.${theme}.${k} is a hex color, #rrggbb`;
    }
  }
  return undefined;
}

function unbrandedProblem(v: unknown): string | undefined {
  if (!Array.isArray(v)) return "unbranded is an array of app names";
  for (const item of v) {
    if (typeof item !== "string" || !item.trim()) return "unbranded entries are non-empty app names";
    const name = item.trim();
    if (name.length > 120 || name.includes("@") || name.startsWith("/") || name.endsWith("/") || name.includes("//") || name.includes("\\")) {
      return `Invalid app name "${name}"`;
    }
    for (const seg of name.split("/")) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(seg) || seg === "." || seg === ".." || /^v\d+$/.test(seg) || seg === "data.db") {
        return `Invalid app name "${name}"`;
      }
    }
  }
  return undefined;
}

/** The brand as kept: empty fields dropped, a color as lowercase `#rrggbb`. */
export function normalizeBrand(body: Record<string, unknown>): StrutBrand {
  const out: StrutBrand = {};
  for (const k of FIELDS) {
    const v = body[k];
    if (k === "palette") {
      const palette = normalizePalette(v);
      if (palette) out.palette = palette;
      continue;
    }
    if (k === "unbranded") {
      if (!Array.isArray(v)) continue;
      const names = [...new Set(v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean))].sort();
      if (names.length) out.unbranded = names;
      continue;
    }
    if (typeof v !== "string" || !v.trim()) continue;
    if (k === "scheme") out.scheme = v.trim() as "light" | "dark";
    else out[k] = k === "color" || k === "colorDark" ? longHex(v) : v.trim();
  }
  return out;
}

function normalizePalette(v: unknown): StrutBrand["palette"] {
  if (!isRecord(v)) return undefined;
  const out: NonNullable<StrutBrand["palette"]> = {};
  for (const theme of ["light", "dark"] as const) {
    const colors = v[theme];
    if (!isRecord(colors)) continue;
    const kept: StrutPalette = {};
    for (const k of PALETTE_FIELDS) {
      const c = colors[k];
      if (typeof c === "string" && c.trim()) kept[k] = longHex(c);
    }
    if (Object.keys(kept).length) out[theme] = kept;
  }
  return Object.keys(out).length ? out : undefined;
}

function longHex(hex: string): string {
  const h = hex.trim().toLowerCase();
  return h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h;
}
