"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass, FormNote, Submit } from "@/components/form";
import type { PeelChallengeOffer, PeelPollStatus } from "@/lib/peel";
import type { AccountChallenge, AccountLink } from "@/lib/strut/client";
import { connectStadeum, linkPeel, turnOnPeelSignIn, type FormState } from "./actions";

/** Connect: another Stadeum's address, then its Allow page. An admin may make the link everyone's here. */
export function ConnectForm({ admin }: { admin: boolean }) {
  const [state, action] = useActionState<FormState, FormData>(connectStadeum, {});
  // Mounted again with what an action returns: React sets a default only at mount, and resets the form to it.
  const kept = `${state.address ?? ""}|${state.everyone ? 1 : 0}`;
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-1.5">
        <label htmlFor="stadeum-address" className="text-[13px] font-medium text-ink">
          Address
        </label>
        <input
          key={kept}
          id="stadeum-address"
          name="address"
          required
          placeholder="team.example.com"
          defaultValue={state.address}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className={fieldClass}
        />
      </div>
      <Submit className={buttonClass.primary}>Connect</Submit>
      {admin && (
        <label className="flex basis-full items-center gap-2.5 text-[14px] text-ink">
          <input key={kept} type="checkbox" name="everyone" defaultChecked={state.everyone} className="size-4 accent-accent" />
          For everyone here
        </label>
      )}
      {state.error && (
        <div className="basis-full">
          <FormNote state={state} />
        </div>
      )}
    </form>
  );
}

/** How long strut's link challenge is good for (strut src/auth.ts `LINK_CHALLENGE_MS`): a link at or after its `exp` less this was made through it. */
const CHALLENGE_MS = 10 * 60_000;
/** How often a waiting challenge looks for what Peel did with it. */
const POLL_MS = 3_000;

const GONE = "This link has expired. Ask for a new one.";

/** What Peel is asked to sign: strut's link, or this server's own challenge, which turns sign-in on. */
type Offer = ({ for: "link" } & AccountChallenge) | ({ for: "sign-in" } & PeelChallengeOffer);

/** What came of a waiting offer: nothing yet (null), it's done (with the account a link made), or why not. */
async function outcome(offer: Offer): Promise<{ done: true; account?: string } | { error: string } | null> {
  if (Date.now() >= offer.exp) return { error: GONE };
  const url = offer.for === "link" ? "/api/me/sphinx" : `/api/signin/peel/status?token=${encodeURIComponent(offer.pollToken)}`;
  const res = await fetch(url, { cache: "no-store" }).catch(() => null);
  if (!res?.ok) return null;
  if (offer.for === "link") {
    const { links } = (await res.json()) as { links?: AccountLink[] };
    const made = links?.find((l) => l.at >= offer.exp - CHALLENGE_MS);
    return made ? { done: true, account: made.account } : null;
  }
  const answer = (await res.json()) as PeelPollStatus;
  if (answer.status === "kept") return { done: true };
  if (answer.status === "expired") return { error: GONE };
  return "message" in answer ? { error: answer.message } : null;
}

/**
 * Link Peel: a challenge naming the person, as a QR for Peel on another
 * device and a link for Peel on this one. While it waits, the person's links
 * are read every few seconds (`GET /api/me/sphinx`); one newer than the
 * challenge is the link Peel made, and the page's list is read again.
 * `accounts` are the links the page lists.
 *
 * `keep`: the key is to be kept here too (lib/peel.ts), so a link just made
 * goes on to a second challenge, this server's own. `off`: one of `accounts`
 * doesn't sign the person in until then, and a button asks for it.
 */
export function LinkPeel({ accounts, keep, off }: { accounts: string[]; keep: boolean; off: boolean }) {
  const router = useRouter();
  const [offer, setOffer] = useState<Offer | null>(null);
  const [linked, setLinked] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  const askLink = () =>
    startTransition(async () => {
      const got = await linkPeel();
      setLinked(null);
      setError(got.error);
      setOffer(got.offer ? { for: "link", ...got.offer } : null);
    });
  const askSignIn = () =>
    startTransition(async () => {
      const got = await turnOnPeelSignIn();
      setError(got.error);
      setOffer(got.offer ? { for: "sign-in", ...got.offer } : null);
    });

  // What a poll does once Peel answered, as of the last render: a new render never restarts the poll.
  const settled = useRef<(account?: string) => void>(() => undefined);
  useEffect(() => {
    settled.current = (account) => {
      if (account) setLinked(account);
      // The link's own challenge stays up until the next one is here.
      if (account && keep && (off || !accounts.includes(account))) askSignIn();
      else setOffer(null);
      startTransition(() => router.refresh());
    };
  });

  useEffect(() => {
    if (!offer) return;
    let over = false;
    const look = async () => {
      const came = await outcome(offer);
      if (over || !came) return;
      over = true;
      if ("done" in came) return settled.current(came.account);
      setOffer(null);
      setError(came.error);
    };
    const timer = setInterval(() => void look(), POLL_MS);
    return () => {
      over = true;
      clearInterval(timer);
    };
  }, [offer]);

  // "Linked" speaks of the link just made, until the list shows it gone.
  const showLinked = !!linked && (pending || accounts.includes(linked));
  return (
    <div className="flex flex-col gap-4">
      <div aria-live="polite" className="text-[13px] empty:hidden">
        {showLinked && !offer && !off && (
          <p className="text-ok">Linked. You can now sign into Stadeum with Peel, Peel opens this Stadeum as you, and Jamie in your tribes knows it’s you.</p>
        )}
        {showLinked && offer?.for === "sign-in" && <p className="text-ok">Linked. Scan once more to turn on sign-in.</p>}
        {error && <p className="text-warn">{error}</p>}
      </div>
      {offer ? (
        <PeelOffer key={offer.challenge} offer={offer} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {off && (
            <button type="button" onClick={askSignIn} disabled={pending} className={buttonClass.primary}>
              Turn on Peel sign-in
            </button>
          )}
          <button type="button" onClick={askLink} disabled={pending} className={accounts.length ? buttonClass.secondary : buttonClass.primary}>
            {accounts.length ? "Link another Peel" : "Link Peel"}
          </button>
        </div>
      )}
    </div>
  );
}

const ASKS: Record<Offer["for"], string> = {
  link: "Scan this with Peel, or open it on the phone where Peel is. Peel asks you to confirm, then links itself to you here.",
  "sign-in": "Scan this with Peel, or open it on the phone where Peel is. Once you confirm, Peel can sign you in here.",
};

/** The challenge to sign: the QR, Open in Peel, Copy, and until when it works. */
function PeelOffer({ offer }: { offer: Offer }) {
  const [copied, setCopied] = useState(false);
  const until = new Date(offer.exp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
      {/* eslint-disable-next-line @next/next/no-img-element -- the QR, an SVG data URL */}
      <img src={offer.qr} alt="QR code: the link for Peel to sign" className="size-40 shrink-0 self-center rounded-[10px] border border-rule bg-white p-1.5 sm:self-start" />
      <div className="flex min-w-0 flex-col gap-3">
        <p className="text-[14.5px] text-ink-2">{ASKS[offer.for]}</p>
        <div className="flex flex-wrap items-center gap-2">
          <a href={offer.link} className={buttonClass.primary}>
            Open in Peel
          </a>
          <button
            type="button"
            className={buttonClass.secondary}
            onClick={() =>
              navigator.clipboard.writeText(offer.link).then(
                () => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                },
                () => setCopied(false),
              )
            }
          >
            {copied ? "Copied" : "Copy the link"}
          </button>
        </div>
        <p className="text-[13px] text-ink-3">Waiting for Peel. The link works once, until {until}.</p>
      </div>
    </div>
  );
}
