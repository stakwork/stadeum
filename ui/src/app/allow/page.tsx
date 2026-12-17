import type { Metadata } from "next";

import { buttonClass } from "@/components/button";
import { env } from "@/lib/env";
import { isAdmin } from "@/lib/roles";
import { requireUser } from "@/lib/session";
import { allowQuery, cancelUrl, hostOf, readAllowAsk } from "@/lib/stadeums";

/**
 * Allow: another Stadeum asks to work here as the person signed in
 * (lib/stadeums.ts). It says which box asks, by its host, which box and
 * account this is, and what it may do. Allow posts from this origin to
 * `/api/stadeums/allow`; Cancel goes back. An admin's alone, at first. It
 * can't be framed (next.config.ts).
 */
export const metadata: Metadata = { title: "Allow" };
export const dynamic = "force-dynamic";

type Search = Record<string, string | string[] | undefined>;

const toQuery = (search: Search) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(search)) for (const one of [v].flat()) if (one !== undefined) q.append(k, one);
  return q;
};

const linkClass = "text-[14px] text-ink-3 underline hover:text-ink-2";

export default async function AllowPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requireUser();
  const ask = readAllowAsk(toQuery(await searchParams));
  const host = new URL(env.publicUrl()).host;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[400px] flex-col justify-center gap-4 px-4 py-16">
      <span className="text-[14px] text-ink-3">
        {env.orgName()} · {host}
      </span>
      {!ask ? (
        <p role="alert" className="rounded-[10px] bg-warn-soft px-4 py-3 text-[15px]">
          This link isn’t valid.
        </p>
      ) : !isAdmin(user.role) ? (
        <>
          <p role="alert" className="rounded-[10px] bg-warn-soft px-4 py-3 text-[15px]">
            Only an admin can allow this.
          </p>
          <a href={cancelUrl(ask)} className={linkClass}>
            Back
          </a>
        </>
      ) : (
        <>
          <h1 className="mb-1 font-serif text-[30px] font-medium tracking-[-0.01em] [overflow-wrap:anywhere]">
            Let {hostOf(ask.client)} work here as you?
          </h1>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-[15px] text-ink-2">
            <li>Read what is here</li>
            <li>Ask the assistant</li>
            <li>Start builds</li>
          </ul>
          {ask.everyone && <p className="text-[15px] text-ink-2">Everyone on {hostOf(ask.client)} will work here as you.</p>}
          <form method="post" action={`/api/stadeums/allow?${allowQuery(ask)}`} className="mt-2">
            <button type="submit" className={`${buttonClass.primary} h-12 w-full`}>
              Allow
            </button>
          </form>
          <a href={cancelUrl(ask)} className={linkClass}>
            Cancel
          </a>
          <p className="text-[13px] text-ink-3">Signed in as {user.name || user.email || user.actor}</p>
        </>
      )}
    </main>
  );
}
