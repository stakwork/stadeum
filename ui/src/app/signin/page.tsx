import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AuthError, CredentialsSignin } from "next-auth";

import { signIn, signInOptions } from "@/auth";
import { env } from "@/lib/env";
import { googleAnswers } from "@/lib/google-app";
import { safeNext, signInHref } from "@/lib/next-path";
import { passwordsInUse } from "@/lib/password";
import { labelState } from "@/lib/signin-bounce";
import { REJECTED_COOKIE, signInMessage } from "@/lib/signin-message";
import { currentUser } from "@/lib/session";
import { buttonClass } from "@/components/button";
import { ThemeButton } from "@/components/theme-switch";
import { ArtCarousel } from "./art/carousel";
import { SignInChoices } from "./sign-in-choices";

export const metadata: Metadata = { title: "Sign in" };

/** Where a sign-in lands: the page that sent the person here (each form's `next`), else home. */
const landing = (form: FormData) => safeNext(form.get("next")) ?? "/";

/** This page again, saying why, and still going to the page the person was going to. */
function refused(error: string, form: FormData): never {
  const query = new URLSearchParams({ error });
  const next = safeNext(form.get("next"));
  if (next && next !== "/") query.set("next", next);
  redirect(`/signin?${query}`);
}

/**
 * The page offers only the providers set up here. One that is no longer set
 * up (the page was open, or the form was sent by hand) does nothing; the
 * page just reloads. A configured one goes to the provider, with this box's
 * label on the state when it signs in through a bounce (lib/signin-bounce.ts).
 */
async function microsoft(form: FormData) {
  "use server";
  if (!(await signInOptions()).microsoft) redirect(signInHref(form.get("next")));
  redirect(labelState(await signIn("microsoft-entra-id", { redirectTo: landing(form), redirect: false })));
}

/** Google's sign-in, when it can start: else the page again, with why. */
async function canAskGoogle(form: FormData) {
  if (!(await signInOptions()).google) redirect(signInHref(form.get("next")));
  if (!(await googleAnswers())) refused("GoogleAway", form);
}

async function google(form: FormData) {
  "use server";
  await canAskGoogle(form);
  redirect(labelState(await signIn("google", { redirectTo: landing(form), redirect: false })));
}

/** Clears what could keep a refused person stuck, then asks Google again, with its account picker. */
async function otherAccount(form: FormData) {
  "use server";
  await canAskGoogle(form);
  const jar = await cookies();
  for (const { name } of jar.getAll()) {
    if (name === REJECTED_COOKIE || /^(__Secure-|__Host-)?authjs\./.test(name)) jar.delete(name);
  }
  redirect(
    labelState(await signIn("google", { redirectTo: landing(form), redirect: false }, { prompt: "select_account" })),
  );
}

/** A refused password comes back here with why, and with the page the person was going to. */
async function password(form: FormData) {
  "use server";
  try {
    await signIn("password", {
      email: String(form.get("email") ?? ""),
      password: String(form.get("password") ?? ""),
      redirectTo: landing(form),
    });
  } catch (err) {
    if (!(err instanceof AuthError)) throw err;
    refused(!(err instanceof CredentialsSignin) ? "SignInFailed" : err.code === "too-many" ? "TooManyAttempts" : "WrongPassword", form);
  }
}

async function peel(form: FormData) {
  "use server";
  try {
    await signIn("peel", {
      ticket: String(form.get("ticket") ?? ""),
      redirectTo: landing(form),
    });
  } catch (err) {
    if (!(err instanceof AuthError)) throw err;
    refused("SignInFailed", form);
  }
}

async function dev(form: FormData) {
  "use server";
  if (!(await signInOptions()).dev) redirect(signInHref(form.get("next")));
  await signIn("dev", { email: String(form.get("email") ?? ""), redirectTo: landing(form) });
}

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const { error, next: asked } = await searchParams;
  const next = safeNext(asked) ?? undefined;
  if (await currentUser()) redirect(next ?? "/");
  const options = await signInOptions();
  const hasPasswords = await passwordsInUse();
  const hasOtherMethods = options.microsoft || options.google || !!options.peel || hasPasswords;
  const podDevHint = env.pod() && options.dev;
  const adminEmail = env.adminEmail();
  const message = error
    ? signInMessage(error, error === "NotInvited" || error === "AccessDenied" ? (await cookies()).get(REJECTED_COOKIE)?.value : undefined, { canSwitch: options.google })
    : null;

  return (
    <div className="signin-page flex min-h-dvh flex-col bg-paper text-ink md:flex-row">
      <ArtCarousel />

      <section className="relative flex flex-1 flex-col justify-start px-4 pt-10 pb-10 md:flex-[1_1_440px] md:justify-center md:px-[72px] md:py-12">
        <ThemeButton className="absolute top-3 right-3 md:top-5 md:right-5" />
        <div className="mx-auto flex w-full max-w-[360px] flex-col gap-4">
          <span className="text-[14px] text-ink-3">{env.orgName()}</span>
          <h2 className="mb-1 font-serif text-[30px] font-medium tracking-[-0.01em]">Sign in</h2>
          {message && (
            <div role="alert" className="flex flex-col gap-1 rounded-[10px] bg-warn-soft px-4 py-3 text-[14px] text-ink">
              <p>{message.title}</p>
              {message.detail && <p className="text-ink-2">{message.detail}</p>}
            </div>
          )}
          {message?.notInvited && options.google && (
            <form action={otherAccount}>
              {next && <input type="hidden" name="next" value={next} />}
              <button type="submit" className={`${buttonClass.secondary} h-12 w-full`}>
                Use a different account
              </button>
            </form>
          )}
          {message && (
            <Link href={signInHref(next)} className="text-[13px] text-ink-3 underline hover:text-ink-2">
              Back to sign in
            </Link>
          )}
          <SignInChoices
            microsoft={options.microsoft ? microsoft : undefined}
            google={options.google ? google : undefined}
            peel={options.peel ? peel : undefined}
            orgName={env.orgName()}
            password={hasPasswords ? password : undefined}
            dev={dev}
            devAvailable={options.dev}
            next={next}
          />
          {podDevHint && (
            <div
              role="note"
              aria-label="Pod dev sign-in"
              className="mt-2 flex flex-col gap-1 rounded-[10px] border border-rule bg-neutral-soft px-4 py-3 text-[13px] leading-relaxed text-ink-2"
            >
              <p className="font-medium text-ink">Pod dev sign-in</p>
              <p>
                {hasOtherMethods ? "Turn on the Dev switch above, then enter " : "Enter "}
                {adminEmail ? (
                  <code className="rounded border border-rule bg-surface px-1.5 py-0.5 font-mono text-[12px] text-ink">
                    {adminEmail}
                  </code>
                ) : (
                  "any email"
                )}
                {" and click Continue to sign in"}
                {adminEmail ? " as admin" : ""}
                {" without a password."}
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
