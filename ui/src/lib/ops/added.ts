import { randomBytes } from "node:crypto";
import type { AddedImage as Row } from "@prisma/client";

import { decryptField, encryptField } from "@/lib/crypto";
import { db } from "@/lib/db";
import type { AddedName } from "@/lib/packages";
import { putDeploymentSetting, type DeclaredImage, type InstalledPackage } from "@/lib/strut/client";
import type { AddedImage } from "./contract";

/**
 * The images an admin adds on the Updates page: each a container ops runs
 * beside strut, on strut's browser network, which strut reaches by its
 * name (ops/src/added.ts writes them into `stack/images.yml`). Its
 * settings are its environment, encrypted under STADEUM_ENCRYPTION_KEY as
 * the backup credentials are; ops gets them through `/api/ops/settings`
 * alone. A setting marked `strut` is written to strut's settings too, so
 * the two share a token without anyone copying it.
 *
 * An image a package declares (strut's `requires.images`) is added from
 * the Packages page and remembers that package (`package`): uninstalling
 * it removes the image, unless another installed package declares the
 * same name.
 */

/** One of an image's settings: its environment variable, and whether strut gets the value too. */
export interface Setting {
  name: string;
  value: string;
  strut: boolean;
}

/** An added image as the page shows it: its settings by name, never a value. */
export interface ImageForPage {
  name: string;
  image: string;
  chromium: boolean;
  keep: string | null;
  cpus: number | null;
  memoryGb: number | null;
  settings: Array<{ name: string; strut: boolean }>;
  /** The package that asked for it; null: added by hand. */
  package: string | null;
}

export interface ImageInput {
  name: string;
  image: string;
  chromium: boolean;
  keep: string;
  /** The CPUs and the memory in GB it may use, as typed; blank: half the box's (ops). */
  cpus: string;
  memoryGb: string;
  /** A blank value keeps the one saved under that name, or for a new name is made: 32 random bytes. */
  settings: Setting[];
}

export type Saved = { ok: true } | { ok: false; error: string };

// The same rules ops holds (ops/src/added.ts `problem`), said to the admin.
const NAME = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const COMPONENT = "[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*";
const REF = new RegExp(
  `^(?:[a-zA-Z0-9.-]+(?::\\d+)?/)?${COMPONENT}(?:/${COMPONENT})*(?::(?<tag>[\\w][\\w.-]{0,127}))?(?:@(?<digest>sha256:[a-f0-9]{64}))?$`,
);
const ENV = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const KEEP = /^\/[A-Za-z0-9._/-]{0,255}$/;

/** A limit as typed: undefined when blank, NaN when it is not a number of at least 0.1. */
function limit(typed: string, most: number): number | undefined {
  const t = typed.trim();
  if (!t) return undefined;
  const n = /^\d+(\.\d+)?$/.test(t) ? Number(t) : Number.NaN;
  return n >= 0.1 && n <= most ? n : Number.NaN;
}

/** What is wrong with it, for the admin; undefined when ops will run it. `taken`: the stack's own services. */
export function problemOf(input: ImageInput, taken: ReadonlySet<string> = new Set()): string | undefined {
  if (!NAME.test(input.name)) return "A name is lowercase letters, digits and dashes, like search-tools.";
  if (taken.has(input.name)) return `${input.name} is already one of this box's services.`;
  const ref = REF.exec(input.image);
  if (!ref) return `${input.image || "That"} is not an image.`;
  if (!ref.groups?.digest && (!ref.groups?.tag || ref.groups.tag === "latest")) return "Give the image a version, like :1.2.0.";
  const seen = new Set<string>();
  for (const s of input.settings) {
    if (!ENV.test(s.name)) return `${s.name || "A setting"} is not a setting name: letters, digits and _.`;
    if (seen.has(s.name)) return `${s.name} is there twice.`;
    seen.add(s.name);
    if (s.value.includes("\0")) return `${s.name}'s value is not text.`;
  }
  const keep = input.keep.trim();
  if (keep && (!KEEP.test(keep) || keep === "/" || keep.split("/").includes(".."))) return "Kept files are in a folder like /data.";
  if (Number.isNaN(limit(input.cpus, 1024))) return "CPUs is a number like 2 or 0.5.";
  if (Number.isNaN(limit(input.memoryGb, 65536))) return "Memory is a number of GB like 4 or 0.5.";
  return undefined;
}

const settingsOf = (row: Row): Setting[] => JSON.parse(decryptField("addedImageEnv", row.envEnc)) as Setting[];

export async function listImages(): Promise<ImageForPage[]> {
  const rows = await db.addedImage.findMany({ orderBy: { name: "asc" } });
  return rows.map((r) => ({
    name: r.name,
    image: r.image,
    chromium: r.chromium,
    keep: r.keep,
    cpus: r.cpus,
    memoryGb: r.memoryGb,
    settings: settingsOf(r).map((s) => ({ name: s.name, strut: s.strut })),
    package: r.package,
  }));
}

/** Every added image's name, what runs, and whose it is: what the Packages page weighs a package's images against. */
export async function addedNames(): Promise<AddedName[]> {
  return db.addedImage.findMany({ select: { name: true, image: true, package: true }, orderBy: { name: "asc" } });
}

/** What ops reads (OpsSettings.images). */
export async function imagesForOps(): Promise<AddedImage[]> {
  const rows = await db.addedImage.findMany({ orderBy: { name: "asc" } });
  return rows.map((r) => ({
    name: r.name,
    image: r.image,
    env: Object.fromEntries(settingsOf(r).map((s) => [s.name, s.value])),
    chromium: r.chromium,
    ...(r.keep ? { keep: r.keep } : {}),
    ...(r.cpus !== null ? { cpus: r.cpus } : {}),
    ...(r.memoryGb !== null ? { memoryGb: r.memoryGb } : {}),
  }));
}

/**
 * Add an image, or change the one of that name. Then strut gets each value
 * marked for it; when strut does not take one, the image is saved anyway
 * and the error says which, so a save again tries it again. `pkg`: the
 * package that asked for it; without one, a change keeps whose it was.
 */
export async function saveImage(input: ImageInput, taken: ReadonlySet<string> = new Set(), pkg?: string): Promise<Saved> {
  const trimmed = { ...input, name: input.name.trim(), image: input.image.trim(), keep: input.keep.trim(), settings: input.settings.map((s) => ({ ...s, name: s.name.trim() })) };
  const why = problemOf(trimmed, taken);
  if (why) return { ok: false, error: why };
  const row = await db.addedImage.findUnique({ where: { name: trimmed.name } });
  const saved = new Map((row ? settingsOf(row) : []).map((s) => [s.name, s.value]));
  const settings = trimmed.settings.map((s) => ({ ...s, value: s.value || saved.get(s.name) || randomBytes(32).toString("base64url") }));
  const data = {
    image: trimmed.image,
    envEnc: encryptField("addedImageEnv", JSON.stringify(settings)),
    chromium: trimmed.chromium,
    keep: trimmed.keep || null,
    cpus: limit(trimmed.cpus, 1024) ?? null,
    memoryGb: limit(trimmed.memoryGb, 65536) ?? null,
  };
  await db.addedImage.upsert({
    where: { name: trimmed.name },
    create: { name: trimmed.name, ...data, package: pkg ?? null },
    update: { ...data, ...(pkg ? { package: pkg } : {}) },
  });
  const refused: string[] = [];
  for (const s of settings.filter((x) => x.strut)) {
    try {
      await putDeploymentSetting(s.name, s.value);
    } catch {
      refused.push(s.name);
    }
  }
  if (refused.length) return { ok: false, error: `Saved, but strut did not take ${refused.join(", ")}. Save again to retry.` };
  return { ok: true };
}

/** What the admin typed for a package's image; each left out keeps what runs, or for a new one takes the declaration's. */
export interface PackageImageInput {
  cpus?: string;
  memoryGb?: string;
  /** By setting name; blank or absent: the saved value, or for a new one 32 random bytes. */
  values?: Record<string, string>;
}

/**
 * Add the image a package declares, or move the package's image to the
 * version it now declares. The declaration gives the image, Chromium and
 * the kept folder; its settings join any the image has, each value made
 * unless the admin typed one, and its MCP token is marked for strut so
 * strut gets the same value. The limits are the admin's, else what runs,
 * else the declaration's suggestion.
 */
export async function savePackageImage(pkg: string, want: DeclaredImage, typed: PackageImageInput, taken: ReadonlySet<string> = new Set()): Promise<Saved> {
  const row = await db.addedImage.findUnique({ where: { name: want.name } });
  const had = row ? settingsOf(row) : [];
  const names = [...new Set([...(want.settings ?? []), ...had.map((s) => s.name)])];
  const typedOr = (v: string | undefined, now: number | null | undefined, suggested: number | undefined) => v ?? String(now ?? suggested ?? "");
  return saveImage(
    {
      name: want.name,
      image: want.image,
      chromium: !!want.chromium,
      keep: want.keep ?? row?.keep ?? "",
      cpus: typedOr(typed.cpus, row?.cpus, want.cpus),
      memoryGb: typedOr(typed.memoryGb, row?.memoryGb, want.memoryGb),
      settings: names.map((name) => ({
        name,
        value: typed.values?.[name]?.trim() ?? "",
        strut: name === want.mcp?.token || !!had.find((s) => s.name === name)?.strut,
      })),
    },
    taken,
    pkg,
  );
}

/**
 * `pkgs` were uninstalled: each image they asked for goes, unless another
 * installed package declares that name, whose it is then. Kept files stay,
 * as `removeImage` keeps them. `installed` is read only when one of them
 * asked for an image. The names removed.
 */
export async function releaseImages(pkgs: readonly string[], installed: () => Promise<readonly InstalledPackage[]>): Promise<string[]> {
  const rows = pkgs.length ? await db.addedImage.findMany({ where: { package: { in: [...pkgs] } } }) : [];
  if (!rows.length) return [];
  const now = await installed();
  const removed: string[] = [];
  for (const row of rows) {
    const next = now.find((p) => !pkgs.includes(p.package) && p.images?.some((i) => i.name === row.name));
    if (next) {
      await db.addedImage.update({ where: { name: row.name }, data: { package: next.package } });
    } else {
      await db.addedImage.delete({ where: { name: row.name } });
      removed.push(row.name);
    }
  }
  return removed;
}

/** Take it away: ops removes its container. Its kept files stay on the box, for an image added again by that name. */
export async function removeImage(name: string): Promise<void> {
  await db.addedImage.deleteMany({ where: { name } });
}
