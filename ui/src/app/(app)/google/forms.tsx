"use client";

import { useActionState, useState } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass, FormNote, Labelled, Submit } from "@/components/form";
import { Dot } from "@/components/state";
import { removeGoogle, saveGoogle, trySignIn, type SaveResult } from "./actions";

interface Saved {
  clientId: string;
  returnUrl: string | null;
  signIn: boolean;
  gmail: boolean;
  appClientIds: string[];
  /** An admin signed in with it: everyone does. */
  inUse: boolean;
}

const card = "flex flex-col gap-4 rounded-xl border border-rule p-5";
const save = "h-10 rounded-[10px] bg-ink px-4 text-[14px] font-medium text-paper disabled:opacity-60";

export function GoogleForm({
  saved,
  uris,
  boxUrl,
  tryUnfinished,
  gmailBefore,
}: {
  saved: Saved | null;
  uris: { signIn: string; gmail: string };
  boxUrl: string;
  tryUnfinished: boolean;
  gmailBefore: boolean;
}) {
  const [state, action] = useActionState<SaveResult, FormData>(saveGoogle, {});
  return (
    <>
      {/* Keyed by what is saved, so Remove clears the fields. */}
      <form key={saved ? "saved" : "none"} action={action} className={card}>
        <Labelled id="google-client" label="Client ID">
          <input
            id="google-client"
            name="clientId"
            defaultValue={saved?.clientId}
            placeholder="1234-abc.apps.googleusercontent.com"
            autoComplete="off"
            spellCheck={false}
            className={fieldClass}
          />
        </Labelled>
        <Labelled id="google-secret" label="Client secret" hint={saved ? "Blank keeps the saved one." : undefined}>
          <input id="google-secret" name="clientSecret" type="password" placeholder={saved ? "Saved" : ""} autoComplete="off" className={fieldClass} />
        </Labelled>
        <Labelled id="google-return" label="Redirect address" hint={`An address that forwards to ${boxUrl}. Blank: this server.`}>
          <input
            id="google-return"
            name="returnUrl"
            type="url"
            defaultValue={saved?.returnUrl ?? ""}
            placeholder="https://oauth.example.com"
            spellCheck={false}
            className={fieldClass}
          />
        </Labelled>
        <Labelled id="google-apps" label="Other apps' client IDs" hint="A desktop or mobile app's own, if it has one.">
          <input
            id="google-apps"
            name="appClientIds"
            defaultValue={saved?.appClientIds.join(" ") ?? ""}
            placeholder="5678-def.apps.googleusercontent.com"
            spellCheck={false}
            className={fieldClass}
          />
        </Labelled>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-[13px] font-medium text-ink">Use it for</legend>
          <label className="flex items-center gap-2 text-[14px] text-ink-2">
            <input type="checkbox" name="signIn" defaultChecked={saved?.signIn ?? true} /> Sign-in
          </label>
          <label className="flex items-center gap-2 text-[14px] text-ink-2">
            <input type="checkbox" name="gmail" defaultChecked={saved?.gmail ?? true} /> Gmail
          </label>
        </fieldset>
        <div className="flex items-center gap-4">
          <Submit pendingLabel="Saving…" className={save}>
            Save
          </Submit>
          <FormNote state={saved || state.error ? state : {}}>The secret is stored encrypted.</FormNote>
        </div>
      </form>

      {saved && (
        <section className={card} aria-labelledby="google-uris">
          <div>
            <h2 id="google-uris" className="text-[15px] font-medium text-ink">
              Redirect URIs
            </h2>
            <p className="text-[13px] text-ink-3">Add these to the app in Google Cloud.</p>
          </div>
          {saved.signIn && <Uri label="Sign-in" uri={uris.signIn} />}
          {saved.gmail && <Uri label="Gmail" uri={uris.gmail} />}
        </section>
      )}

      {saved?.signIn && (
        <section className={card} aria-label="Sign-in">
          {saved.inUse ? (
            <Dot tone="ok" label="Members sign in with it" />
          ) : (
            <>
              <Dot tone="attention" label="Sign in with it once, then members do too" />
              {tryUnfinished && <p className="text-[13px] text-warn">That sign-in didn’t finish. Check the secret and the redirect URIs.</p>}
              <form action={trySignIn}>
                <Submit pendingLabel="Opening Google…" className={save}>
                  Sign in with it
                </Submit>
              </form>
            </>
          )}
        </section>
      )}

      {saved?.gmail && gmailBefore && <p className="text-[13px] text-ink-3">Anyone who connected Gmail before connects again.</p>}

      {saved && (
        <form action={removeGoogle}>
          <button type="submit" className={buttonClass.danger}>
            Remove
          </button>
        </form>
      )}
    </>
  );
}

function Uri({ label, uri }: { label: string; uri: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="w-16 text-[13px] text-ink-3">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded-md bg-raised px-2.5 py-1.5 text-[13px] text-ink">{uri}</code>
      <button
        type="button"
        className={`${buttonClass.quiet}`}
        onClick={() =>
          navigator.clipboard.writeText(uri).then(
            () => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            },
            () => setCopied(false),
          )
        }
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
