"use client";

import { useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass } from "@/components/form";
import { Modal } from "@/components/modal";
import { andWords, typedDomains, type SharedLine } from "@/lib/public-view";
import { makePublic, setAppDomains, stopSharing } from "./actions";
import { Confirm, small } from "./manage";

/**
 * Whether anyone may open the app, and its own domains: an admin's, on the
 * app's page. Make public shows what else it shares first, as strut's
 * `app/make-public` card does; a domain works once its DNS points at the box.
 */
export function PublicSection(props: {
  name: string;
  title: string;
  /** In the public view, with its domains and what taking it out leaves public; null when it is not. */
  shared: { domains: string[]; stays: string[] } | null;
  /** What making it public also shares, by kind. */
  needs: Array<{ label: string; lines: SharedLine[] }>;
  /** Why strut can't make it public now, in its words. */
  needsError?: string;
  /** The version strut holds it at once it is public, when it follows every publish now. */
  holdsAt?: string;
  link: string;
  boxHost: string;
}) {
  const { name, shared } = props;
  return (
    <div className="rounded-xl border border-rule bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="flex flex-col gap-1">
          <span className="text-[15px] font-medium text-ink">{shared ? "Public" : "Not public"}</span>
          <span className="text-[13px] text-ink-3">{shared ? "Anyone with the link can open it." : "Only people on this Stadeum can open it."}</span>
        </div>
        {shared ? (
          <div className="flex flex-wrap gap-1.5">
            <CopyLink link={props.link} />
            <Confirm
              label="Stop sharing"
              note={[
                "Only people on this Stadeum can open it again.",
                ...(shared.domains.length ? [`${andWords(shared.domains)} ${shared.domains.length > 1 ? "stop" : "stops"} showing it.`] : []),
                ...(shared.stays.length ? [`${andWords(shared.stays)} ${shared.stays.length > 1 ? "stay" : "stays"} public.`] : []),
              ].join(" ")}
              confirmLabel="Stop sharing"
              run={() => stopSharing(name)}
            />
          </div>
        ) : (
          <MakePublic {...props} />
        )}
      </div>
      {shared && <Domains name={name} domains={shared.domains} boxHost={props.boxHost} />}
    </div>
  );
}

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={small}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(link);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          window.open(link, "_blank", "noopener");
        }
      }}
    >
      {copied ? "Copied" : "Copy link"}
    </button>
  );
}

function MakePublic(props: { name: string; title: string; needs: Array<{ label: string; lines: SharedLine[] }>; needsError?: string; holdsAt?: string }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const close = () => {
    setOpen(false);
    setError(undefined);
  };
  const run = () =>
    start(async () => {
      const r = await makePublic(props.name);
      if (r.error) return setError(r.error);
      close();
    });

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={small}>
        Make public
      </button>
      {open && (
        <Modal label={`Make ${props.title} public`} onClose={pending ? () => {} : close}>
          <h2 className="text-[19px] font-medium">Make {props.title} public?</h2>
          <p className="text-[14px] text-ink-2">
            Anyone with the link can open it.
            {props.holdsAt ? ` It stays at ${props.holdsAt} until someone makes another version live.` : ""}
          </p>
          {props.needsError ? (
            <p className="text-[13.5px] text-warn">{props.needsError}</p>
          ) : (
            props.needs.length > 0 && (
              <div className="flex flex-col gap-3">
                <p className="text-[14px] text-ink-2">It also shares:</p>
                {props.needs.map((g) => (
                  <div key={g.label} className="flex flex-col gap-1.5">
                    <span className="text-[12px] font-semibold tracking-[0.06em] text-ink-3 uppercase">{g.label}</span>
                    <ul className="flex flex-col gap-1.5">
                      {g.lines.map((l) => (
                        <li key={l.name} className="flex flex-col text-[13.5px] leading-snug">
                          <span className="font-mono text-[13px] text-ink">{l.name}</span>
                          <span className={l.warn ? "text-warn" : "text-ink-3"}>{l.note}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )
          )}
          {error && (
            <p role="alert" className="text-[13.5px] text-warn">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-1.5">
            <button type="button" disabled={pending} onClick={close} className={buttonClass.quiet}>
              Cancel
            </button>
            <button type="button" disabled={pending || !!props.needsError} onClick={run} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
              {pending ? "Making it public…" : "Make public"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

function Domains({ name, domains, boxHost }: { name: string; domains: string[]; boxHost: string }) {
  const [text, setText] = useState(domains.join(", "));
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const typed = typedDomains(text);
  const unchanged = typed.length === domains.length && typed.every((d, i) => d === domains[i]);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (unchanged || pending) return;
        start(async () => {
          const r = await setAppDomains(name, text);
          setError(r.error);
          // Saved: the box shows the names as kept, a pasted address cut to its host.
          if (!r.error) setText(typed.join(", "));
        });
      }}
      className="flex flex-col gap-2 border-t border-rule-soft px-5 py-4"
    >
      <label htmlFor="app-domain" className="text-[13.5px] text-ink-2">
        Domain
      </label>
      <div className="flex gap-1.5">
        <input
          id="app-domain"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError(undefined);
          }}
          placeholder="app.example.com"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={pending}
          className={`${fieldClass} h-9 max-w-md text-[14px]`}
        />
        <button type="submit" disabled={unchanged || pending} className={`${small} h-9`}>
          {pending ? "Saving…" : "Save"}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-[13px] text-warn">
          {error}
        </p>
      ) : (
        domains.length > 0 && (
          <p className="text-[13px] text-ink-3">
            Point {domains.length > 1 ? "their" : "its"} DNS at the same address as {boxHost}.
          </p>
        )
      )}
    </form>
  );
}
