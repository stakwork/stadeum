"use server";

import { revalidatePath } from "next/cache";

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
