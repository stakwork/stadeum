import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { env } from "@/lib/env";
import { googleApp, redirectUris, tryingHere } from "@/lib/google-app";
import { requireAdmin } from "@/lib/session";
import { GoogleForm } from "./forms";

export const metadata: Metadata = { title: "Google" };
export const dynamic = "force-dynamic";

/**
 * The box's own Google app (lib/google-app.ts): an admin's, for sign-in,
 * Gmail or both, in place of the host's. The page shows the redirect URIs
 * the app must list, and sign-in waits until the admin signed in with it.
 */
export default async function GooglePage() {
  await requireAdmin();
  const app = await googleApp();
  return (
    <>
      <PageHeader title="Google" />
      <GoogleForm
        saved={app && { clientId: app.clientId, returnUrl: app.returnUrl, signIn: app.signIn, gmail: app.gmail, appClientIds: app.appClientIds, inUse: !!app.triedAt }}
        uris={redirectUris(app ?? { returnUrl: null })}
        boxUrl={env.publicUrl()}
        tryUnfinished={!!app?.signIn && !app.triedAt && (await tryingHere())}
        gmailBefore={!!(env.connectService() ?? env.connect("google", "CLIENT_ID"))}
      />
    </>
  );
}
