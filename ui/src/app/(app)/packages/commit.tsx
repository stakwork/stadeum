"use client";

import { useEffect, useState, useTransition } from "react";

import { buttonClass } from "@/components/button";
import { fieldClass } from "@/components/form";
import { Modal } from "@/components/modal";
import { shortName } from "@/lib/packages";
import type { PackageCommitDone, PackageCommitPlan } from "@/lib/strut/client";
import { commitHere, commitPlan } from "./actions";

/** How a change here is marked. */
const MARKS = { edited: "bg-warn-soft text-warn", new: "bg-ok-soft text-ok" } as const;

/**
 * Commit… for a package kept on this Stadeum or followed from a linked
 * one (package-homes §5.3): what changed here, a message (starting from
 * one an agent saved), and one line saying where it goes. Kept here, it
 * makes the next release here. Followed, it goes to that Stadeum, which
 * takes it at once, holds it for review, or takes no changes now. An edit
 * the team changed since goes over the team's change only once the admin
 * ticks it. `peers`: the linked Stadeums' names, by strut's peer id.
 */
export function HomeCommitDialog({ pkg, peers, onClose }: { pkg: string; peers: Readonly<Record<string, string>>; onClose: (done?: PackageCommitDone) => void }) {
  const [plan, setPlan] = useState<PackageCommitPlan | null>(null);
  const [message, setMessage] = useState("");
  const [over, setOver] = useState(false);
  const [done, setDone] = useState<PackageCommitDone>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  useEffect(() => {
    let live = true;
    void commitPlan(pkg).then((r) => {
      if (!live) return;
      if (r.error !== undefined) return setError(r.error);
      setPlan(r.plan);
      setMessage(r.plan.message ?? "");
    });
    return () => {
      live = false;
    };
  }, [pkg]);

  const sent = plan?.changes.filter((c) => c.change !== "set-aside") ?? [];
  const asideNames = plan?.changes.filter((c) => c.change === "set-aside").map((c) => c.name) ?? [];
  const replaces = plan?.changes.filter((c) => c.replaces).map((c) => c.name) ?? [];
  const peer = plan && "peer" in plan.home ? plan.home.peer : undefined;
  const there = peer ? (peers[peer] ?? peer) : undefined;
  const off = !!peer && plan?.reachable !== false && plan?.membersPush === "off";
  const commit = () =>
    start(async () => {
      setError(undefined);
      const r = await commitHere(pkg, message, over ? replaces : []);
      if (r.error !== undefined) return setError(r.error);
      setDone(r.done);
    });
  const close = () => onClose(done);

  if (done) {
    return (
      <Modal label={`Commit ${pkg}`} onClose={close}>
        <h2 className="text-[19px] font-medium">
          {done.state === "waiting" ? `Waits for review on ${there ?? "the other Stadeum"}` : peer ? `Sent to ${there}` : `Released ${done.version} here`}
        </h2>
        <p className="text-[14px] text-ink-2">
          <span className="font-mono text-[13px]">{pkg}</span> {done.version}
        </p>
        <div className="flex justify-end">
          <button type="button" onClick={close} className={`${buttonClass.primary} h-9 px-4 text-[14px]`}>
            Done
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal label={`Commit ${pkg}`} onClose={pending ? () => {} : close}>
      <h2 className="text-[19px] font-medium">
        Commit <span className="font-mono text-[17px] break-all">{pkg}</span>
      </h2>

      {plan === null ? (
        !error && <p className="text-[13.5px] text-ink-3">Reading the changes…</p>
      ) : (
        <>
          {sent.length === 0 ? (
            <p className="text-[13.5px] text-ink-3">Nothing changed here.</p>
          ) : (
            <ul aria-label="Changed here" className="flex max-h-[200px] flex-wrap gap-x-3 gap-y-1.5 overflow-y-auto text-[13px] text-ink-2">
              {sent.map((c) => (
                <li key={`${c.kind}:${c.name}`} className="inline-flex items-center gap-1.5" title={`${c.kind} ${c.name}`}>
                  <span className="font-mono">{shortName(pkg, c.name)}</span>
                  <span className={`rounded-md px-1.5 py-px font-sans text-[12px] ${MARKS[c.change as keyof typeof MARKS]}`}>{c.change}</span>
                </li>
              ))}
            </ul>
          )}
          {asideNames.length > 0 && (
            <p className="text-[13px] text-ink-3">
              Not sent: <span className="font-mono">{asideNames.map((n) => shortName(pkg, n)).join(", ")}</span>
            </p>
          )}
          {replaces.length > 0 && (
            <label className="flex items-start gap-2.5 rounded-[12px] bg-warn-soft px-4 py-3 text-[13.5px] text-warn">
              <input type="checkbox" checked={over} onChange={(e) => setOver(e.target.checked)} className="mt-[3px] size-4 accent-accent" />
              <span>
                Replaces the team’s change: <span className="font-mono">{replaces.map((n) => shortName(pkg, n)).join(", ")}</span>
              </span>
            </label>
          )}
          <p className="text-[13.5px] text-ink-2">
            {!peer
              ? plan.version
                ? `Makes release ${plan.version} here.`
                : "Makes a release here."
              : plan.reachable === false
                ? `${there} didn’t answer.`
                : off
                  ? `${there} takes no changes now.`
                  : `Goes to ${there}.${plan.membersPush === "review" ? " Waits for review." : ""}`}
          </p>
        </>
      )}

      <label className="flex flex-col gap-1.5 text-[14px] text-ink-2">
        Message
        <textarea
          rows={3}
          value={message}
          placeholder="What changed"
          onChange={(e) => setMessage(e.target.value)}
          className={`${fieldClass} h-auto py-2.5 text-[14px]`}
        />
      </label>

      {error && (
        <p role="alert" className="text-[13.5px] break-words text-warn">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-1.5">
        <button type="button" disabled={pending} onClick={close} className={buttonClass.quiet}>
          Cancel
        </button>
        <button
          type="button"
          disabled={pending || !plan || !message.trim() || sent.length === 0 || off || (replaces.length > 0 && !over)}
          onClick={commit}
          className={`${buttonClass.primary} h-9 px-4 text-[14px]`}
        >
          {pending ? "Committing…" : "Commit"}
        </button>
      </div>
    </Modal>
  );
}
