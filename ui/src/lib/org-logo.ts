import { cache } from "react";

import { db } from "@/lib/db";

/** The biggest logo an admin may upload, as bytes of the image. */
export const MAX_LOGO_BYTES = 256 * 1024;

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"];
const DATA_URL = /^data:(image\/[a-z+.-]+);base64,[a-z0-9+/]+={0,2}$/i;

/** The org's logo (`Org.logo`), or null for the default mark. */
export const orgLogo = cache(async (): Promise<string | null> => {
  const org = await db.org.findUnique({ where: { id: "org" }, select: { logo: true } });
  return org?.logo ?? null;
});

/** A logo as it may be kept: an https URL or a small base64 image, trimmed; null when it is neither. Empty is `""`. */
export function parseLogo(raw: string): string | null | "" {
  const value = raw.trim();
  if (!value) return "";
  if (DATA_URL.test(value)) {
    const type = DATA_URL.exec(value)![1]!.toLowerCase();
    return IMAGE_TYPES.includes(type) && value.length * 0.75 <= MAX_LOGO_BYTES * 1.34 ? value : null;
  }
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** The data URL of an uploaded image, or null when its type is not an image we keep or it is too big. */
export function dataUrl(type: string, bytes: Uint8Array): string | null {
  if (!IMAGE_TYPES.includes(type) || bytes.byteLength > MAX_LOGO_BYTES) return null;
  return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
}

/** Keep the logo, or with null go back to the default mark. */
export async function setOrgLogo(logo: string | null): Promise<void> {
  await db.org.upsert({ where: { id: "org" }, create: { id: "org", logo }, update: { logo } });
}
