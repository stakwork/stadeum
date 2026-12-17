"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { buttonClass } from "@/components/button";
import { fieldClass, Select, Submit } from "@/components/form";
import { Modal } from "@/components/modal";
import type { Role } from "@/lib/roles";
import { changeRole, invite, passwordLink, removeMember, revokeInvite, type FormState } from "./actions";

export function InviteForm({ domainNote, placeholderDomain }: { domainNote?: React.ReactNode; placeholderDomain: string }) {
  const [state, action] = useActionState<FormState, FormData>(invite, {});
  const [method, setMethod] = useState<"email" | "peel">("email");

  return (
    <form action={action} className="flex flex-wrap items-end gap-3 rounded-[14px] border border-rule bg-surface p-5 md:p-6">
      <div className="flex basis-full items-center gap-2">
        <div role="radiogroup" aria-label="Invite method" className="inline-flex rounded-lg border border-rule bg-raised p-0.5 text-[13px]">
          <button
            type="button"
            role="radio"
            aria-checked={method === "email"}
            onClick={() => setMethod("email")}
            className={`rounded-md px-3 py-1 font-medium transition-colors ${
              method === "email" ? "bg-surface text-ink shadow-xs" : "text-ink-3 hover:text-ink"
            }`}
          >
            Email
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={method === "peel"}
            onClick={() => setMethod("peel")}
            className={`rounded-md px-3 py-1 font-medium transition-colors ${
              method === "peel" ? "bg-surface text-ink shadow-xs" : "text-ink-3 hover:text-ink"
            }`}
          >
            Peel pubkey
          </button>
        </div>
        <input type="hidden" name="method" value={method} />
      </div>

      {method === "email" ? (
        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1.5">
          <label htmlFor="invite-email" className="text-[13px] font-medium text-ink">
            Invite by email
          </label>
          <input id="invite-email" name="email" type="email" required placeholder={`name@${placeholderDomain}`} className={fieldClass} />
        </div>
      ) : (
        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1.5">
          <label htmlFor="invite-peel" className="text-[13px] font-medium text-ink">
            Invite by Peel pubkey
          </label>
          <input
            id="invite-peel"
            name="peelPubkey"
            type="text"
            required
            autoComplete="off"
            spellCheck={false}
            placeholder="02… (66-hex pubkey or full Sphinx address)"
            className={`${fieldClass} font-mono text-[13px]`}
          />
        </div>
      )}

      <div className="flex flex-[0_1_160px] flex-col gap-1.5">
        <label htmlFor="invite-role" className="text-[13px] font-medium text-ink">
          Role
        </label>
        <Select id="invite-role" name="role" defaultValue="member">
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </Select>
      </div>
      <Submit className={buttonClass.primary}>Send invite</Submit>
      <p aria-live="polite" className="mt-1 basis-full text-[13px] text-ink-3">
        {state.error ? (
          <span className="text-warn">{state.error}</span>
        ) : state.ok ? (
          <span className="text-ok">{state.ok}</span>
        ) : method === "peel" ? (
          "Creates a pending invite. Their account and Peel link are created on their first Peel sign-in."
        ) : (
          domainNote
        )}
      </p>
    </form>
  );
}

/** A password link, shown the one time it can be: the admin copies it and sends it on. Asking again makes a new one. */
function PasswordLinkModal({ email, url, days, onClose }: { email: string; url: string; days: number; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  async function copy() {
    input.current?.select();
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // No clipboard here: the link is selected, to copy by hand.
    }
  }
  return (
    <Modal label="Password link" onClose={onClose}>
      <h2 className="font-serif text-[22px] font-medium">Password link</h2>
      <p className="text-[14px] text-ink-2 [overflow-wrap:anywhere]">
        Send this to {email}. It works once, for {days} days.
      </p>
      <input
        ref={input}
        readOnly
        value={url}
        aria-label="Password link"
        onFocus={(e) => e.currentTarget.select()}
        className={`${fieldClass} font-mono text-[13px]`}
      />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className={buttonClass.quiet}>
          Done
        </button>
        <button type="button" onClick={copy} className={buttonClass.primary}>
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
    </Modal>
  );
}

/**
 * The ⋯ menu for one row. It opens beside its trigger, closes on Escape
 * or an outside click, and asks before removing anyone.
 */
export function RowMenu(
  props: (
    | { kind: "member"; id: string; name: string; role: Role; /** They sign in with a password, so a link can give them a new one. */ hasPassword: boolean }
    | { kind: "invite"; id: string; label: string; hasEmail: boolean }
  ) & {
    /** How long a password link works, in days. */
    linkDays: number;
  },
) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [link, setLink] = useState<{ email: string; url: string } | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [making, startMaking] = useTransition();

  function makeLink() {
    startMaking(async () => {
      const made = await passwordLink(props.kind, props.id);
      if ("error" in made) return setLinkError(made.error);
      setOpen(false);
      setLink(made);
    });
  }

  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  // Fixed to the trigger's corner, so the table's scroll box never clips it.
  function toggle() {
    const r = trigger.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 4, right: window.innerWidth - r.right });
    setOpen((o) => !o);
  }

  useEffect(() => {
    if (!open) {
      setConfirming(false);
      setLinkError(null);
      return;
    }
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const close = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [open]);

  const label = props.kind === "member" ? `Options for ${props.name}` : `Options for the invite to ${props.label}`;
  const item = "flex h-9 w-full items-center rounded-md px-3 text-left text-[14px] text-ink hover:bg-raised";
  const linkItem = (
    <>
      <button type="button" role="menuitem" disabled={making} onClick={makeLink} className={`${item} disabled:opacity-50`}>
        Password link
      </button>
      {linkError && (
        <p role="alert" className="px-3 py-1 text-[13px] text-warn">
          {linkError}
        </p>
      )}
    </>
  );

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        ref={trigger}
        onClick={toggle}
        className="grid size-8 place-items-center rounded-lg text-ink-3 hover:bg-raised hover:text-ink"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
          <circle cx="3" cy="8" r="1.4" />
          <circle cx="8" cy="8" r="1.4" />
          <circle cx="13" cy="8" r="1.4" />
        </svg>
      </button>
      <div
        role="menu"
        hidden={!open}
        style={pos ? { top: pos.top, right: pos.right } : undefined}
        className="menu-pop fixed z-20 w-56 origin-top-right rounded-[10px] border border-rule bg-surface p-1 shadow-soft"
      >
        {props.kind === "invite" ? (
          <>
            {props.hasEmail && linkItem}
            <form action={revokeInvite} onSubmit={() => setOpen(false)}>
              <input type="hidden" name="id" value={props.id} />
              <button type="submit" role="menuitem" className={item}>
                Revoke invite
              </button>
            </form>
          </>
        ) : confirming ? (
          <form action={removeMember} className="flex flex-col gap-1 p-2">
            <input type="hidden" name="id" value={props.id} />
            <p className="pb-1 text-[13px] text-ink-2">Remove {props.name}?</p>
            <div className="flex gap-1">
              <button type="button" onClick={() => setConfirming(false)} className={buttonClass.quiet}>
                Keep
              </button>
              <Submit className={buttonClass.danger}>Remove</Submit>
            </div>
          </form>
        ) : (
          <>
            <form action={changeRole} onSubmit={() => setOpen(false)}>
              <input type="hidden" name="id" value={props.id} />
              <input type="hidden" name="role" value={props.role === "admin" ? "member" : "admin"} />
              <button type="submit" role="menuitem" className={item}>
                {props.role === "admin" ? "Make member" : "Make admin"}
              </button>
            </form>
            {props.hasPassword && linkItem}
            <button type="button" role="menuitem" onClick={() => setConfirming(true)} className={`${item} text-warn`}>
              Remove from organisation
            </button>
          </>
        )}
      </div>
      {link && <PasswordLinkModal {...link} days={props.linkDays} onClose={() => setLink(null)} />}
    </div>
  );
}
