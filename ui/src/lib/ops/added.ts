import { randomBytes } from "node:crypto";
import type { AddedImage as Row } from "@prisma/client";

import { decryptField, encryptField } from "@/lib/crypto";
import { db } from "@/lib/db";
import { putDeploymentSetting } from "@/lib/strut/client";
import type { AddedImage } from "./contract";

/**
 * The images an admin adds on the Updates page: each a container ops runs
 * beside strut, on strut's browser network, which strut reaches by its
 * name (ops/src/added.ts writes them into `stack/images.yml`). Its
 * settings are its environment, encrypted under STADEUM_ENCRYPTION_KEY as
 * the backup credentials are; ops gets them through `/api/ops/settings`
 * alone. A setting marked `strut` is written to strut's settings too, so
 * the two share a token without anyone copying it.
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
  }));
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
 * and the error says which, so a save again tries it again.
 */
export async function saveImage(input: ImageInput, taken: ReadonlySet<string> = new Set()): Promise<Saved> {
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
  await db.addedImage.upsert({ where: { name: trimmed.name }, create: { name: trimmed.name, ...data }, update: data });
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

/** Take it away: ops removes its container. Its kept files stay on the box, for an image added again by that name. */
export async function removeImage(name: string): Promise<void> {
  await db.addedImage.deleteMany({ where: { name } });
}
