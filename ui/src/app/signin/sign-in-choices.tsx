"use client";

import { useEffect, useRef, useState } from "react";

import { buttonClass } from "@/components/button";

const STORAGE_KEY = "stadeum.signin.dev";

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

const fieldClass =
  "h-12 rounded-[10px] border border-rule-strong bg-surface px-3.5 text-[15px] placeholder:text-ink-3 focus:border-ink-3 focus:outline-none";

type Action = (form: FormData) => Promise<void>;

/**
 * A button for each provider set up here, the first one dark, with an email
 * and password under them once anyone here has a password, or (with the dev
 * switch on) an email field in the same space. Both panes share one grid
 * cell, so the card keeps the height of the taller one and nothing below it
 * moves when they swap. With nothing else to offer, the dev field shows
 * without its switch.
 */
export function SignInChoices({
  microsoft,
  google,
  password,
  dev,
  devAvailable,
  next,
}: {
  /** Left out while Microsoft isn't set up. */
  microsoft?: Action;
  /** Left out while Google isn't set up. */
  google?: Action;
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
  const nothingElse = providers.length === 0 && !password;
  const [devOn, setDevOn] = useState(false);
  // Only a toggle animates; restoring the saved state on load just shows it.
  const [animate, setAnimate] = useState(false);
  // The switch's ring follows the keyboard only: never on load, a click, or a programmatic focus.
  const [keyboard, setKeyboard] = useState(false);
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
          {nothingElse && <p className="text-[14px] text-ink-2">Sign-in isn&apos;t set up yet.</p>}
          {password && (
            <>
              {providers.length > 0 && (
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
                  data-ink-button={providers.length === 0 || undefined}
                  className={`${providers.length === 0 ? buttonClass.ink : buttonClass.secondary} h-12 w-full`}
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
