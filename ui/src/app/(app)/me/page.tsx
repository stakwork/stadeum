import type { Metadata } from "next";
import { revalidatePath } from "next/cache";

import { buttonClass } from "@/components/button";
import { describeDelegation } from "@/components/delegation";
import { PageHeader, SectionLabel } from "@/components/page-header";
import { Dot } from "@/components/state";
import { ThemeCards } from "@/components/theme-switch";
import { peelKeysOf } from "@/lib/access";
import { db } from "@/lib/db";
import { absoluteTime, longDate, relativeTime } from "@/lib/format";
import { ensureDelegation } from "@/lib/mothership/delegation";
import { personLabel, personSecondary, shortPubkey, sphinxAccount } from "@/lib/peel-key";
import { isAdmin, roleLabel, isRole } from "@/lib/roles";
import { requireSession, requireUser } from "@/lib/session";
import { grantsOf, hostOf } from "@/lib/stadeums";
import { listAccounts, type AccountLink } from "@/lib/strut/client";
import { signOutAction } from "../actions";
import { removeAccount, removeAllowed, removeStadeum } from "./actions";
import { ConnectForm, LinkPeel } from "./forms";

export const metadata: Metadata = { title: "Account" };
export const dynamic = "force-dynamic";

async function checkAgain() {
  "use server";
  const user = await requireUser();
  await ensureDelegation(user);
  revalidatePath("/me");
}

export default async function MePage() {
  const { user, byLink } = await requireSession();
  const [m, links, grants, keys, accounts] = await Promise.all([
    db.mothershipUser.findUnique({ where: { userId: user.id } }),
    // The box's links, everyone's, then this person's own.
    db.peerLink.findMany({ where: { OR: [{ userId: null }, { userId: user.id }] }, orderBy: [{ origin: "asc" }, { createdAt: "asc" }] }),
    grantsOf(user.id),
    // The Peel keys kept here, which sign this person in.
    peelKeysOf(user),
    // The accounts linked to this person in strut; null when strut isn't answering.
    listAccounts(user.actor).catch((err) => {
      console.warn(`[sphinx] strut did not list the links of ${user.actor}: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
      return null;
    }),
  ]);
  const inStrut = Array.isArray(accounts) ? accounts.filter((a) => a.kind === "sphinx") : [];
  // A key kept here is listed whether or not strut lists it.
  const sphinx: (Pick<AccountLink, "account" | "key" | "name"> & { at?: number })[] = [
    ...inStrut,
    ...keys.filter((key) => !inStrut.some((a) => a.key === key)).map((key) => ({ account: sphinxAccount(key), key })),
  ];
  const access = describeDelegation(m);
  const admin = isAdmin(user.role);
  // An admin signs in with a key kept here; for a member, strut's link does (lib/peel.ts).
  const signsIn = (key: string) => !admin || keys.includes(key);
  const canUnlinkPeel = (key: string) => !!user.email || keys.some((k) => k !== key);
  const profileName = personLabel(user);
  const profileSecondary = personSecondary(user);
  const now = new Date();

  return (
    <>
      <PageHeader title="Account" />

      <section aria-labelledby="profile" className="flex max-w-3xl flex-col gap-3">
        <SectionLabel id="profile">Profile</SectionLabel>
        <div className="rounded-[14px] border border-rule bg-surface p-5 shadow-soft md:p-7">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="truncate text-[15px] font-medium text-ink">{profileName}</span>
              {profileSecondary && <span className="truncate text-[14px] text-ink-3">{profileSecondary}</span>}
            </div>
            <form action={signOutAction}>
              <button type="submit" className={buttonClass.secondary}>
                Sign out
              </button>
            </form>
          </div>

          <dl className="mt-7 grid grid-cols-1 gap-x-10 gap-y-1 border-t border-rule-soft pt-6 text-[14.5px] sm:grid-cols-[max-content_1fr] sm:gap-y-4">
            <Row label="Role">{isRole(user.role) ? roleLabel[user.role] : user.role}</Row>
          </dl>
        </div>
      </section>

      {/* A strut from before the accounts routes answers 404: nothing to show. */}
      {accounts !== "unsupported" && (
        <section aria-labelledby="peel" className="flex max-w-3xl flex-col gap-3">
          <SectionLabel id="peel">Peel</SectionLabel>
          <div className="flex flex-col gap-4 rounded-[14px] border border-rule bg-surface p-5 shadow-soft md:p-7">
            <p className="max-w-xl text-[14.5px] text-ink-2">
              {sphinx.length > 0
                ? sphinx.some((a) => signsIn(a.key))
                  ? "Peel is linked to your account. You can sign into Stadeum with Peel, open this Stadeum’s apps from Peel as you, and Jamie in your Sphinx tribes knows it’s you."
                  : "Peel is linked to your account. You can open this Stadeum’s apps from Peel as you, and Jamie in your Sphinx tribes knows it’s you."
                : "Link Peel so you can sign into Stadeum with Peel, open this Stadeum’s apps from Peel as you, and let Jamie in a Sphinx tribe know it’s you."}
            </p>
            {accounts === null ? (
              <p className="text-[13px] text-warn">Strut isn’t answering, so your links can’t be shown. Try again in a moment.</p>
            ) : (
              <LinkPeel
                accounts={sphinx.map((a) => a.account)}
                // Someone with no email keeps one key here at least, so a new link's is kept too.
                keep={!byLink && (admin || !user.email)}
                off={sphinx.some((a) => !signsIn(a.key))}
              />
            )}
            {sphinx.length > 0 && (
              <ul className="divide-y divide-rule-soft border-t border-rule-soft">
                {sphinx.map((a) => (
                  <li key={a.account} className="flex items-start justify-between gap-4 py-4 last:pb-0">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate text-[15px] font-medium text-ink">{a.name || "Sphinx account"}</span>
                      <span className="text-[13px] text-ink-3">
                        <code className="font-mono text-[12.5px] text-ink-2" title={a.key}>
                          {shortPubkey(a.key)}
                        </code>
                        {a.at !== undefined && <> · Linked {longDate(new Date(a.at))}</>}
                        {!signsIn(a.key) && " · Sign-in off"}
                      </span>
                      {!canUnlinkPeel(a.key) && (
                        <span className="mt-1 text-[12.5px] text-ink-3">
                          Peel is your only sign-in method, so this link cannot be removed.
                        </span>
                      )}
                    </div>
                    {canUnlinkPeel(a.key) && (
                      <form action={removeAccount}>
                        <input type="hidden" name="account" value={a.account} />
                        <button type="submit" className={buttonClass.danger}>
                          Remove
                        </button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      <section aria-labelledby="access" className="flex max-w-3xl flex-col gap-3">
        <SectionLabel id="access">AI access</SectionLabel>
        <div className="rounded-[14px] border border-rule bg-surface p-5 shadow-soft md:p-7">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="max-w-xl">
              <span className="text-[13px]">
                <Dot tone={access.tone} label={access.label} />
              </span>
            </div>
            <form action={checkAgain}>
              <button type="submit" className={buttonClass.secondary}>
                Check again
              </button>
            </form>
          </div>

          <dl className="mt-7 grid grid-cols-1 gap-x-10 gap-y-1 border-t border-rule-soft pt-6 text-[14.5px] sm:grid-cols-[max-content_1fr] sm:gap-y-4">
            <Row label="Last checked">
              {m?.checkedAt ? (
                <time dateTime={m.checkedAt.toISOString()} title={absoluteTime(m.checkedAt)}>
                  {relativeTime(m.checkedAt)}
                </time>
              ) : (
                "Not yet"
              )}
            </Row>
            {m?.delegationExp && <Row label="Valid until">{longDate(m.delegationExp)}</Row>}
            <Row label="Billed as">
              <code className="font-mono text-[13px] text-ink-2 [overflow-wrap:anywhere]">{user.actor}</code>
            </Row>
            {m?.delegationError && !access.ready && (
              <Row label="Technical detail">
                <span className="text-ink-2 [overflow-wrap:anywhere]">{m.delegationError}</span>
              </Row>
            )}
          </dl>
        </div>
      </section>

      <section aria-labelledby="stadeums" className="flex max-w-3xl flex-col gap-3">
        <SectionLabel id="stadeums">Other Stadeums</SectionLabel>
        <div className="flex flex-col gap-2 rounded-[14px] border border-rule bg-surface p-5 shadow-soft md:p-7">
          <ConnectForm admin={admin} />
          {(links.length > 0 || grants.length > 0) && (
            <ul className="mt-4 divide-y divide-rule-soft border-t border-rule-soft">
              {links.map((link) => (
                <li key={link.id} className="flex items-start justify-between gap-4 py-4 last:pb-0">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-[15px] font-medium text-ink">{link.name}</span>
                    <span className="truncate text-[14px] text-ink-3">{hostOf(link.origin)}</span>
                    <span className="text-[13px] text-ink-3">
                      {link.userId ? "Just you" : "For everyone here"} · Ask for it as{" "}
                      <code className="font-mono text-[12.5px] text-ink-2">@{link.peerId}</code>
                    </span>
                    {link.tokenExp < now && <span className="text-[13px] text-warn">Not reachable</span>}
                  </div>
                  {(link.userId || admin) && (
                    <form action={removeStadeum}>
                      <input type="hidden" name="id" value={link.id} />
                      <button type="submit" className={buttonClass.danger}>
                        Remove
                      </button>
                    </form>
                  )}
                </li>
              ))}
              {grants.map((grant) => (
                <li key={grant.id} className="flex items-start justify-between gap-4 py-4 last:pb-0">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-[15px] font-medium text-ink">{hostOf(grant.clientOrigin)}</span>
                    <span className="text-[14px] text-ink-3">
                      {grant.everyone ? "Everyone there works here as you" : "Works here as you"}
                    </span>
                  </div>
                  <form action={removeAllowed}>
                    <input type="hidden" name="id" value={grant.id} />
                    <button type="submit" className={buttonClass.danger}>
                      Remove
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section aria-labelledby="appearance" className="flex max-w-3xl flex-col gap-3">
        <SectionLabel id="appearance">Appearance</SectionLabel>
        <ThemeCards />
        <p className="text-[13px] text-ink-3">System follows your computer’s setting. Apps open in the same theme.</p>
      </section>
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="pt-2 text-[13px] text-ink-3 first:pt-0 sm:pt-0 sm:text-[14.5px]">{label}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </>
  );
}
