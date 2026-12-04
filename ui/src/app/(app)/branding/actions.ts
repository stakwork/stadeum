"use server";

import { revalidatePath } from "next/cache";

import { dataUrl, MAX_LOGO_BYTES, parseLogo, setOrgLogo } from "@/lib/org-logo";
import { requireAdmin } from "@/lib/session";
import { BrandUnsupportedError, putBrand, StrutHttpError, type StrutBrand } from "@/lib/strut/client";

/** What strut kept, or its refusal in its own words. */
export type SaveResult = { brand: StrutBrand; error?: never } | { error: string; brand?: never };

/**
 * `PUT /brand` with the deployment key: the whole brand, so `{}` resets it.
 * Strut checks every field; a refusal changes nothing. A strut older than
 * palettes (stakwork/strut#988) refuses page colors and a fixed theme.
 */
export async function saveBrand(brand: StrutBrand): Promise<SaveResult> {
  await requireAdmin();
  try {
    const saved = (await putBrand(brand && typeof brand === "object" ? brand : {})).brand;
    revalidatePath("/branding");
    return { brand: saved };
  } catch (err) {
    if (err instanceof BrandUnsupportedError) {
      return {
        error:
          err.feature === "unbranded"
            ? "Per-app brand opt-out needs a newer version of strut. Nothing changed."
            : "Page colors and a fixed light or dark theme need a newer version of strut. Nothing changed.",
      };
    }
    if (err instanceof StrutHttpError) return { error: err.detail ?? `Strut answered ${err.status}. Nothing changed.` };
    return { error: "Strut isn’t answering. Nothing changed." };
  }
}

export type LogoResult = { ok?: string; error?: string; logo?: string | null };

/**
 * Keep the org's logo: an uploaded image, else a URL, else (with `clear`) none.
 * Stadeum's own, not strut's brand: it is the rail's, which only stadeum draws.
 */
export async function saveLogo(_prev: LogoResult, form: FormData): Promise<LogoResult> {
  await requireAdmin();
  const file = form.get("file");
  let logo: string | null;
  if (form.get("clear")) logo = null;
  else if (file instanceof File && file.size > 0) {
    logo = dataUrl(file.type, new Uint8Array(await file.arrayBuffer()));
    if (!logo) return { error: `Use a PNG, JPEG, WebP, GIF or SVG image up to ${MAX_LOGO_BYTES / 1024} KB.` };
  } else {
    const parsed = parseLogo(String(form.get("url") ?? ""));
    if (parsed === null) return { error: "Use an https image URL." };
    if (parsed === "") return { error: "Choose an image or enter a URL." };
    logo = parsed;
  }
  await setOrgLogo(logo);
  revalidatePath("/", "layout");
  return { ok: logo ? "Saved." : "Logo removed.", logo };
}
