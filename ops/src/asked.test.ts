import { describe, expect, it } from "vitest";

import { FOLLOW_EVERY_MS, FOLLOW_FOR_MS, update, type AskApi } from "./asked.js";
import type { AskedUpdate } from "./contract.js";

/** What the door says of an update, without its id. */
type Said<T = AskedUpdate> = T extends unknown ? Omit<T, "id"> : never;

/** stadeum-ui's door, saying each of `answers` in turn (an Error: not answering), then the last again. */
function door(answers: Array<Said | null | Error>) {
  const calls: string[] = [];
  let i = 0;
  const api: AskApi = {
    async askUpdate() {
      calls.push("ask");
      return "req-1";
    },
    async askedUpdate(id) {
      calls.push(`read ${id}`);
      const a = answers[Math.min(i++, answers.length - 1)]!;
      if (a instanceof Error) throw a;
      return a && ({ id, ...a } as AskedUpdate);
    },
  };
  return { api, calls };
}

function deps() {
  const lines: string[] = [];
  let t = Date.UTC(2026, 11, 18, 14);
  return { lines, d: { log: (m: string) => lines.push(m), now: () => new Date(t), sleep: async (ms: number) => void (t += ms) } };
}

describe("ops update", () => {
  it("asks the loop, says each step once, then what came of it in the history's words", async () => {
    const { api, calls } = door([
      { state: "waiting", note: "Starting within half a minute." },
      { state: "waiting", note: "Starting within half a minute." },
      { state: "working", phase: "updating", detail: "strut 1ca5b53 → 9603d68", at: "2026-12-18T14:00:30.000Z" },
      // A release going in: stadeum-ui restarts with it.
      new Error("GET /api/ops/update?id=req-1 returned 502"),
      { state: "ended", outcome: "updated", label: "Updated", notes: ["Done: Updated strut 1ca5b53 → 9603d68 in 41 s.", "Done: Updated stadeum-ui 97c785f → a1b2c3d in 52 s."] },
    ]);
    const { lines, d } = deps();
    expect(await update(api, d)).toBe(0);
    expect(calls).toEqual(["ask", "read req-1", "read req-1", "read req-1", "read req-1", "read req-1"]);
    expect(lines).toEqual([
      "update asked: req-1",
      "waiting: Starting within half a minute.",
      "updating: strut 1ca5b53 → 9603d68",
      "stadeum-ui is not answering: GET /api/ops/update?id=req-1 returned 502",
      "update ended: updated",
      "Done: Updated strut 1ca5b53 → 9603d68 in 41 s.",
      "Done: Updated stadeum-ui 97c785f → a1b2c3d in 52 s.",
    ]);
  });

  it("follows one asked before, asking nothing", async () => {
    const { api, calls } = door([{ state: "ended", outcome: "nothing to update", label: "Nothing to update", notes: ["Everything is up to date."] }]);
    const { lines, d } = deps();
    expect(await update(api, d, "req-1")).toBe(0);
    expect(calls).toEqual(["read req-1"]);
    expect(lines).toEqual(["update ended: nothing to update", "Everything is up to date."]);
  });

  it("exits by what came of it", async () => {
    for (const [outcome, code] of [["held back", 3], ["rolled back", 1], ["failed", 1], ["nothing updated", 1]] as const) {
      const { api } = door([{ state: "ended", outcome, label: outcome, notes: [] }]);
      expect(await update(api, deps().d)).toBe(code);
    }
    const { api } = door([null]);
    const { lines, d } = deps();
    expect(await update(api, d, "gone")).toBe(1);
    expect(lines).toEqual(["update ended: no update gone"]);
  });

  it("stops following after a while, and says where to look", async () => {
    const { api, calls } = door([{ state: "waiting", note: "ops is backing up first." }]);
    const { lines, d } = deps();
    expect(await update(api, d)).toBe(1);
    expect(calls.length).toBe(1 + FOLLOW_FOR_MS / FOLLOW_EVERY_MS + 1);
    expect(lines).toEqual(["update asked: req-1", "waiting: ops is backing up first.", "update not ended after 45 minutes: the Updates page follows it on"]);
  });
});
