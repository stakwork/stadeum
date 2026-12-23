"use client";

import { useEffect, useRef, useState } from "react";

import { buttonClass } from "@/components/button";

const STORAGE_KEY = "stadeum.signin.dev";
const PEEL_POLL_MS = 2_000;

interface PeelOffer {
  challenge: string;
  exp: number;
  link: string;
  qr: string;
  pollToken: string;
}

interface NativeWalletHandler {
  postMessage(message: unknown): Promise<unknown>;
}

function nativeWallet(): NativeWalletHandler | undefined {
  const win = window as unknown as { webkit?: { messageHandlers?: { strutWallet?: NativeWalletHandler } } };
  const handler = win.webkit?.messageHandlers?.strutWallet;
  return handler && typeof handler.postMessage === "function" ? handler : undefined;
}

function MicrosoftMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <rect width="7" height="7" fill="#F25022" />
      <rect x="9" width="7" height="7" fill="#7FBA00" />
      <rect y="9" width="7" height="7" fill="#00A4EF" />
      <rect x="9" y="9" width="7" height="7" fill="#FFB900" />
    </svg>
  );
}

function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden>
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

function PeelMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
    </svg>
  );
}

const fieldClass =
  "h-12 rounded-[10px] border border-rule-strong bg-surface px-3.5 text-[15px] placeholder:text-ink-3 focus:border-ink-3 focus:outline-none";

type Action = (form: FormData) => Promise<void>;

/**
 * A button for each provider set up here, the first one dark, with Continue
 * with Peel directly below Google, and an email + password form under them
 * once anyone here has a password, or (with the dev switch on) an email field
 * in the same space. Both panes share one grid cell, so the card keeps the
 * height of the taller one and nothing below it moves when they swap. With
 * nothing else to offer, the dev field shows without its switch.
 */
export function SignInChoices({
  microsoft,
  google,
  peel,
  orgName,
  password,
  dev,
  devAvailable,
  next,
}: {
  /** Left out while Microsoft isn't set up. */
  microsoft?: Action;
  /** Left out while Google isn't set up. */
  google?: Action;
  /** Left out when Peel sign-in isn't available. */
  peel?: Action;
  /** Org display name for Peel's native WebView sign-in sheet. */
  orgName?: string;
  /** Left out while nobody here has a password. */
  password?: Action;
  dev: Action;
  devAvailable: boolean;
  /** The page to come back to after sign-in. */
  next?: string;
}) {
  const back = next ? <input type="hidden" name="next" value={next} /> : null;
  const providers: { name: string; action: Action; mark: React.ReactNode }[] = [];
  if (microsoft) providers.push({ name: "Microsoft", action: microsoft, mark: <MicrosoftMark /> });
  if (google) providers.push({ name: "Google", action: google, mark: <GoogleMark /> });
  const providerCount = providers.length + (peel ? 1 : 0);
  const nothingElse = providerCount === 0 && !password;

  const [devOn, setDevOn] = useState(false);
  // Only a toggle animates; restoring the saved state on load just shows it.
  const [animate, setAnimate] = useState(false);
  // The switch's ring follows the keyboard only: never on load, a click, or a programmatic focus.
  const [keyboard, setKeyboard] = useState(false);

  // Peel sign-in state
  const [peelBusy, setPeelBusy] = useState(false);
  const [peelOffer, setPeelOffer] = useState<PeelOffer | null>(null);
  const [peelError, setPeelError] = useState<string | null>(null);
  const [peelCopied, setPeelCopied] = useState(false);
  const [peelTicket, setPeelTicket] = useState<string | null>(null);
  const peelFormRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab" || e.key.startsWith("Arrow")) setKeyboard(true);
    };
    const onPointer = () => setKeyboard(false);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, []);
  const email = useRef<HTMLInputElement>(null);
  const userToggled = useRef(false);

  // Restored after mount, so the server render (always the providers) matches the first client render.
  useEffect(() => {
    if (!devAvailable) return;
    try {
      if (window.localStorage.getItem(STORAGE_KEY) === "1") setDevOn(true);
    } catch {
      // Storage blocked: start with the providers.
    }
  }, [devAvailable]);

  useEffect(() => {
    if (devOn) email.current?.focus();
    if (!userToggled.current) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, devOn ? "1" : "0");
    } catch {
      // Not remembered; the switch still works for this visit.
    }
  }, [devOn]);

  // Submit the NextAuth Credentials("peel") form as soon as a verified ticket arrives.
  useEffect(() => {
    if (peelTicket && peelFormRef.current) {
      peelFormRef.current.requestSubmit();
    }
  }, [peelTicket]);

  // Poll for QR / deep-link verification while a Peel challenge is open.
  useEffect(() => {
    if (!peelOffer || peelTicket) return;
    let cancelled = false;
    const check = async () => {
      if (cancelled) return;
      if (Date.now() >= peelOffer.exp) {
        setPeelOffer(null);
        setPeelError("This Peel sign-in code has expired. Try again.");
        return;
      }
      const res = await fetch(`/api/signin/peel/status?token=${encodeURIComponent(peelOffer.pollToken)}`, {
        cache: "no-store",
      }).catch(() => null);
      if (!res?.ok || cancelled) return;
      const data = (await res.json()) as {
        status?: string;
        ticket?: string;
        message?: string;
      };
      if (cancelled) return;
      if (data.status === "verified" && data.ticket) {
        setPeelTicket(data.ticket);
      } else if (data.status === "refused" || data.status === "error") {
        setPeelOffer(null);
        setPeelError(data.message ?? "Sign-in with Peel did not complete.");
      } else if (data.status === "expired") {
        setPeelOffer(null);
        setPeelError("This Peel sign-in code has expired. Try again.");
      }
    };
    const timer = setInterval(() => void check(), PEEL_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [peelOffer, peelTicket]);

  async function startPeelSignIn() {
    setPeelBusy(true);
    setPeelError(null);
    setPeelOffer(null);
    setPeelTicket(null);
    try {
      const res = await fetch("/api/signin/peel/challenge", { method: "POST", cache: "no-store" });
      const data = (await res.json().catch(() => null)) as (PeelOffer & { message?: string }) | null;
      if (!res.ok || !data?.challenge) {
        setPeelError(data?.message ?? "Could not start Peel sign-in. Try again.");
        return;
      }

      // Inside Peel's WebView, invoke the native sign_in bridge directly on tap.
      const wallet = nativeWallet();
      if (wallet) {
        try {
          const reply = (await wallet.postMessage({
            v: 1,
            op: "sign_in",
            seller: window.location.origin,
            app: { name: "stadeum", version: "1", title: orgName || "Stadeum" },
            challenge: data.challenge,
          })) as {
            result?: { key?: string; sig?: string; alias?: string; name?: string; address?: string };
            error?: { code?: string; message?: string };
            key?: string;
            sig?: string;
            alias?: string;
            name?: string;
            address?: string;
          } | null;

          if (reply?.error) {
            if (reply.error.code === "USER_REJECTED") {
              setPeelError("Sign-in was cancelled in Peel.");
            } else {
              setPeelError(reply.error.message || "Peel could not sign the request.");
            }
            return;
          }
          const payload = reply?.result ?? reply;
          if (!payload?.key || !payload?.sig) {
            setPeelError("Peel did not return a signature.");
            return;
          }
          const verified = await fetch("/api/signin/peel/verify", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              challenge: data.challenge,
              key: payload.key,
              sig: payload.sig,
              name: payload.alias ?? payload.name,
              address: payload.address,
            }),
          });
          const vData = (await verified.json().catch(() => null)) as { ok?: boolean; ticket?: string; message?: string } | null;
          if (!verified.ok || !vData?.ticket) {
            setPeelError(vData?.message ?? "Sign-in with Peel was refused.");
            return;
          }
          setPeelTicket(vData.ticket);
          return;
        } catch {
          // If the bridge failed unexpectedly, fall back to QR/deep-link below.
        }
      }

      setPeelOffer(data);
    } catch {
      setPeelError("Could not start Peel sign-in. Try again.");
    } finally {
      setPeelBusy(false);
    }
  }

  const showDev = devAvailable && (devOn || nothingElse);
  const pane = `col-start-1 row-start-1 flex flex-col gap-3 ${
    animate ? "transition-[opacity,transform] duration-200 ease-out-soft motion-reduce:transition-opacity" : ""
  }`;
  const shown = "opacity-100 translate-y-0";
  const hidden = "pointer-events-none opacity-0 translate-y-1 motion-reduce:translate-y-0";

  return (
    <>
      <div className="grid">
        <div className={`${pane} ${showDev ? hidden : shown}`} inert={showDev} aria-hidden={showDev}>
          {providers.map(({ name, action, mark }, i) => (
            <form key={name} action={action}>
              {back}
              <button
                type="submit"
                data-ink-button={i === 0 || undefined}
                className={`${i === 0 ? buttonClass.ink : buttonClass.secondary} h-12 w-full gap-3`}
              >
                {mark}
                {`Continue with ${name}`}
              </button>
            </form>
          ))}
          {peel && (
            <>
              <form ref={peelFormRef} action={peel} className="hidden">
                {back}
                <input type="hidden" name="ticket" value={peelTicket ?? ""} />
              </form>
              <button
                type="button"
                disabled={peelBusy || !!peelTicket}
                onClick={() => void startPeelSignIn()}
                data-ink-button={providers.length === 0 || undefined}
                className={`${providers.length === 0 ? buttonClass.ink : buttonClass.secondary} h-12 w-full gap-3 disabled:opacity-60`}
              >
                <PeelMark />
                {peelTicket ? "Signing in with Peel…" : peelBusy ? "Starting Peel sign-in…" : "Continue with Peel"}
              </button>
              {peelError && (
                <div role="alert" className="rounded-[10px] bg-warn-soft px-3.5 py-2.5 text-[13px] leading-relaxed text-ink">
                  {peelError}
                </div>
              )}
              {peelOffer && !peelTicket && (
                <div className="flex flex-col items-center gap-3 rounded-[12px] border border-rule bg-surface p-4 text-center">
                  {/* eslint-disable-next-line @next/next/no-img-element -- SVG QR data URL */}
                  <img
                    src={peelOffer.qr}
                    alt="QR code to sign in with Peel"
                    className="size-44 rounded-[10px] border border-rule bg-white p-1.5"
                  />
                  <p className="text-[13px] leading-relaxed text-ink-2">
                    Scan with Peel, or tap below on the device where Peel is installed.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <a href={peelOffer.link} className={buttonClass.primary}>
                      Open in Peel
                    </a>
                    <button
                      type="button"
                      className={buttonClass.secondary}
                      onClick={() =>
                        navigator.clipboard.writeText(peelOffer.link).then(
                          () => {
                            setPeelCopied(true);
                            setTimeout(() => setPeelCopied(false), 2000);
                          },
                          () => setPeelCopied(false),
                        )
                      }
                    >
                      {peelCopied ? "Copied" : "Copy link"}
                    </button>
                    <button
                      type="button"
                      className={buttonClass.quiet}
                      onClick={() => {
                        setPeelOffer(null);
                        setPeelError(null);
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                  <p className="text-[12px] text-ink-3">Waiting for Peel…</p>
                </div>
              )}
            </>
          )}
          {nothingElse && <p className="text-[14px] text-ink-2">Sign-in isn&apos;t set up yet.</p>}
          {password && (
            <>
              {providerCount > 0 && (
                <div aria-hidden className="flex items-center gap-3 py-1 text-[12px] text-ink-3">
                  <span className="h-px flex-1 bg-rule" />
                  or
                  <span className="h-px flex-1 bg-rule" />
                </div>
              )}
              <form action={password} className="flex flex-col gap-3">
                {back}
                <label htmlFor="signin-email" className="sr-only">
                  Email
                </label>
                <input id="signin-email" name="email" type="email" required autoComplete="username" placeholder="Email" className={fieldClass} />
                <label htmlFor="signin-password" className="sr-only">
                  Password
                </label>
                <input
                  id="signin-password"
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  placeholder="Password"
                  className={fieldClass}
                />
                <button
                  type="submit"
                  data-ink-button={providerCount === 0 || undefined}
                  className={`${providerCount === 0 ? buttonClass.ink : buttonClass.secondary} h-12 w-full`}
                >
                  Sign in
                </button>
              </form>
            </>
          )}
        </div>

        {devAvailable && (
          <form action={dev} className={`${pane} ${showDev ? shown : hidden}`} inert={!showDev} aria-hidden={!showDev}>
            {back}
            <label htmlFor="dev-email" className="sr-only">
              Email
            </label>
            <input
              ref={email}
              id="dev-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              placeholder="Email"
              className={fieldClass}
            />
            <button type="submit" data-ink-button className={`${buttonClass.ink} h-12 w-full`}>
              Continue
            </button>
          </form>
        )}
      </div>

      {devAvailable && !nothingElse && (
        <button
          type="button"
          role="switch"
          aria-checked={devOn}
          data-own-ring
          onClick={() => {
            userToggled.current = true;
            setAnimate(true);
            setDevOn((on) => !on);
          }}
          className={`mt-6 inline-flex items-center gap-2 self-start rounded-full px-1 py-1 text-[12px] text-ink-3 outline-none hover:text-ink-2 ${
            keyboard ? "focus-visible:ring-2 focus-visible:ring-accent" : ""
          }`}
        >
          <span
            aria-hidden
            className={`relative inline-block h-4 w-7 rounded-full transition-colors duration-150 ${devOn ? "bg-ink-3" : "bg-rule-strong"}`}
          >
            <span
              className={`absolute top-0.5 left-0.5 size-3 rounded-full bg-[var(--knob,var(--surface))] transition-transform duration-150 ease-out ${devOn ? "translate-x-3" : ""}`}
            />
          </span>
          Dev
        </button>
      )}
    </>
  );
}
