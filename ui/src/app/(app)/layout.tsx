import { Suspense } from "react";

import { CallProvider } from "@/components/call";
import { describeDelegation } from "@/components/delegation";
import { personLabel, personSecondary } from "@/lib/peel-key";
import { Rail } from "@/components/rail";
import { VisibleViewport } from "@/components/visible-viewport";
import { adminApps, listApps, railApps } from "@/lib/apps";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { orgLogo } from "@/lib/org-logo";
import { isAdmin, isRole, roleLabel } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { HomeFrame } from "./apps/home-frame";
import { strutOrigin } from "./apps/app-frame";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, image } = await requireSession();
  const [apps, admins, mothership, logo] = await Promise.all([
    listApps(),
    adminApps(user.role),
    db.mothershipUser.findUnique({ where: { userId: user.id } }),
    orgLogo(),
  ]);
  const access = describeDelegation(mothership);
  const home = apps?.find((a) => a.assistant);
  const rail = railApps(apps ?? [], admins);

  // The call and the assistant's frame live here, above every page, so they keep going as the person moves between them.
  // `app-shell` (globals.css): a framed app's page is held to the visible viewport, above a phone's keyboard.
  return (
    <CallProvider assistant={home?.title ?? "Jamie"}>
      <VisibleViewport />
      <div className="app-shell flex min-h-dvh flex-col md:flex-row">
        <Rail
          orgName={env.orgName()}
          logo={logo}
          home={home?.title ?? "Home"}
          apps={rail.apps.filter((a) => !a.assistant).map((a) => ({ title: a.title, href: a.href }))}
          admin={isAdmin(user.role)}
          person={{
            name: personLabel(user),
            email: personSecondary(user) ?? "",
            role: isRole(user.role) ? roleLabel[user.role] : user.role,
            tone: access.tone,
            state: access.label,
            image,
          }}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {env.devLogin() && (
            <p className="bg-warn-soft px-4 py-1.5 text-center text-[12.5px] text-warn">Development sign-in is on</p>
          )}
          {/* A framed app (`data-bleed`) fills the page: no width cap, no padding. */}
          <main className="mx-auto flex w-full max-w-[1048px] flex-1 flex-col gap-10 px-4 pt-6 pb-20 md:gap-11 md:px-14 md:pt-12 has-[>[data-bleed]]:min-h-0 has-[>[data-bleed]]:max-w-none has-[>[data-bleed]]:gap-0 has-[>[data-bleed]]:p-0">
            {children}
            {home && (
              <Suspense>
                <HomeFrame app={home} origin={strutOrigin()} />
              </Suspense>
            )}
          </main>
        </div>
      </div>
    </CallProvider>
  );
}
