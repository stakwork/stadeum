import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { isAssistant, launcherOrder } from "@/lib/apps";
import { requireAdmin } from "@/lib/session";
import { BrandUnsupportedError, getBrand, listApps, type StrutBrand } from "@/lib/strut/client";
import { orgLogo } from "@/lib/org-logo";
import { LogoForm } from "./logo-form";
import { BrandForm, type BrandApp } from "./forms";

export const metadata: Metadata = { title: "Branding" };
export const dynamic = "force-dynamic";

/**
 * The look of every strut app on the box: one color, the corners and the
 * font. Strut keeps the brand (`GET /brand`, `PUT /brand`) and hands it to
 * every app page it hosts; stadeum keeps no copy.
 */
export default async function BrandingPage() {
  await requireAdmin();
  const [read, apps]: [{ brand: StrutBrand } | { problem: string }, BrandApp[]] = await Promise.all([
    getBrand().catch((err: unknown) => {
      if (err instanceof BrandUnsupportedError) {
        return { problem: "Branding needs a newer version of strut." };
      }
      console.warn(`[branding] GET /brand failed: ${err instanceof Error ? err.message : String(err)}`);
      return { problem: "Strut isn’t answering." };
    }),
    listApps()
      .then((all) =>
        launcherOrder(all).map((a) => ({
          name: a.name,
          title: a.title,
          assistant: isAssistant(a.name),
        })),
      )
      .catch((err: unknown) => {
        console.warn(`[branding] GET /apps failed: ${err instanceof Error ? err.message : String(err)}`);
        return [];
      }),
  ]);

  return (
    <>
      <PageHeader title="Branding" />
      <LogoForm logo={await orgLogo()} />
      {"problem" in read ? (
        <p className="rounded-xl border border-dashed border-dash px-5 py-8 text-[14px] text-ink-2">{read.problem}</p>
      ) : (
        <BrandForm saved={read.brand} apps={apps} />
      )}
    </>
  );
}
