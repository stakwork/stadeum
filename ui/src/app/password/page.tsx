import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthError } from "next-auth";

import { signIn } from "@/auth";
import { buttonClass } from "@/components/button";
import { env } from "@/lib/env";
import { PASSWORD_MAX, PASSWORD_MIN, choosePassword, readPasswordLink } from "@/lib/password";

/**
 * Where a password link lands (lib/password.ts): the person it was made for
 * chooses a password and is signed in. The link works once, so a second
 * visit, or one after it expired, says to ask for a new one. The address
 * carries the link's token, so the page sends no referrer.
 */
export const metadata: Metadata = { title: "Choose a password", referrer: "no-referrer" };
export const dynamic = "force-dynamic";

const problems: Record<string, string> = {
  mismatch: "Those two don't match.",
  short: `Use at least ${PASSWORD_MIN} characters.`,
  long: `Use at most ${PASSWORD_MAX} characters.`,
};

async function choose(form: FormData) {
  "use server";
  const token = String(form.get("t") ?? "");
  const password = String(form.get("password") ?? "");
  const back = (error: string): never => redirect(`/password?${new URLSearchParams({ t: token, error })}`);
  if (password !== String(form.get("again") ?? "")) back("mismatch");
  const chosen = await choosePassword(token, password);
  if (!chosen.ok) return back(chosen.reason);
  try {
    await signIn("password", { email: chosen.email, password, redirectTo: "/" });
  } catch (err) {
    // The password is saved either way: the sign-in page takes it from here.
    if (err instanceof AuthError) redirect("/signin?error=SignInFailed");
    throw err;
  }
}

const fieldClass =
  "h-12 rounded-[10px] border border-rule-strong bg-surface px-3.5 text-[15px] placeholder:text-ink-3 focus:border-ink-3 focus:outline-none";

export default async function PasswordPage({ searchParams }: { searchParams: Promise<{ t?: string; error?: string }> }) {
  const { t, error } = await searchParams;
  const email = await readPasswordLink(t);
  const problem = error ? problems[error] : undefined;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[400px] flex-col justify-center gap-4 px-4 py-16">
      <span className="text-[14px] text-ink-3">{env.orgName()}</span>
      {!email ? (
        <>
          <p role="alert" className="rounded-[10px] bg-warn-soft px-4 py-3 text-[15px]">
            This link no longer works. Ask an admin for a new one.
          </p>
          <Link href="/signin" className="text-[14px] text-ink-3 underline hover:text-ink-2">
            Sign in
          </Link>
        </>
      ) : (
        <>
          <h1 className="mb-1 font-serif text-[30px] font-medium tracking-[-0.01em]">Choose a password</h1>
          <p className="text-[15px] text-ink-2 [overflow-wrap:anywhere]">{email}</p>
          {problem && (
            <p role="alert" className="rounded-[10px] bg-warn-soft px-4 py-3 text-[14px]">
              {problem}
            </p>
          )}
          <form action={choose} className="flex flex-col gap-3">
            <input type="hidden" name="t" value={t} />
            {/* For a password manager, which saves the pair under this address. */}
            <input type="email" name="email" value={email} readOnly autoComplete="username" hidden />
            <label htmlFor="new-password" className="sr-only">
              Password
            </label>
            <input
              id="new-password"
              name="password"
              type="password"
              required
              minLength={PASSWORD_MIN}
              maxLength={PASSWORD_MAX}
              autoComplete="new-password"
              autoFocus
              placeholder={`Password, ${PASSWORD_MIN} characters or more`}
              className={fieldClass}
            />
            <label htmlFor="new-password-again" className="sr-only">
              Password again
            </label>
            <input
              id="new-password-again"
              name="again"
              type="password"
              required
              autoComplete="new-password"
              placeholder="Password again"
              className={fieldClass}
            />
            <button type="submit" className={`${buttonClass.primary} mt-1 h-12 w-full`}>
              Continue
            </button>
          </form>
        </>
      )}
    </main>
  );
}
