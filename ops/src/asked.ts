import type { AskedUpdate, UpdateOutcome } from "./contract.js";
import { errorText } from "./deps.js";

/**
 * `ops update` (and `ops update-now`, the same): an Update now asked of the loop that runs, as the Updates
 * page asks it (`request("update")` in stadeum-ui), never an update beside
 * the loop's own. The loop takes it on its next tick, in line with the
 * daily pass and anything an admin asked, and records what came of it; this
 * follows it there (`/api/ops/update`) until it ends, the release's outcome
 * included, and says it in the history's words.
 *
 * A release replaces ops's own container as it goes in, and a command run
 * in it (`docker exec`) ends with it. So the first line names the request,
 * and `ops update <request>`, run again in the new one, follows it on and
 * asks nothing. A program runs `update-now`: an ops from before this
 * refuses that name (unknown command, exit 2) where it would run `update`
 * beside its loop.
 */

/** stadeum-ui's side of it (stadeum.ts). */
export interface AskApi {
  askUpdate(): Promise<string>;
  /** Null for no such update. */
  askedUpdate(id: string): Promise<AskedUpdate | null>;
}

export interface FollowDeps {
  log: (msg: string) => void;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}

/** How often it reads where the update stands: the Updates page reads every 3 s. */
export const FOLLOW_EVERY_MS = 5_000;
/** Longer than this, and it stops following: a daily pass first (its backup), then the update and a release. */
export const FOLLOW_FOR_MS = 45 * 60_000;

/** Its exit code, by what came of it: 0 done (or nothing to do), 1 not done, 3 held back for the admin. */
export const EXIT: Record<UpdateOutcome, number> = {
  updated: 0,
  "nothing to update": 0,
  "nothing updated": 1,
  "rolled back": 1,
  failed: 1,
  "held back": 3,
};

/** Ask for an Update now, unless `id` names one asked before; then follow it to its end. Returns the exit code. */
export async function update(api: AskApi, d: FollowDeps, id?: string): Promise<number> {
  if (!id) {
    id = await api.askUpdate();
    d.log(`update asked: ${id}`);
  }
  return follow(api, d, id);
}

/** Follow an Update now until it ends: each change in where it stands, then what came of it. */
export async function follow(api: AskApi, d: FollowDeps, id: string): Promise<number> {
  const since = d.now().getTime();
  let said = "";
  const say = (line: string) => {
    if (line !== said) d.log(line);
    said = line;
  };
  for (;;) {
    // stadeum-ui restarts as a release goes in: unanswered, it is read again.
    const asked = await api.askedUpdate(id).catch((err: unknown) => {
      say(`stadeum-ui is not answering: ${errorText(err)}`);
      return undefined;
    });
    if (asked === null) {
      d.log(`update ended: no update ${id}`);
      return 1;
    }
    if (asked?.state === "ended") {
      d.log(`update ended: ${asked.outcome}`);
      for (const note of asked.notes) d.log(note);
      return EXIT[asked.outcome] ?? 1;
    }
    if (asked) say(asked.state === "waiting" ? `waiting: ${asked.note}` : `${asked.phase}${asked.detail ? `: ${asked.detail}` : ""}`);
    if (d.now().getTime() - since >= FOLLOW_FOR_MS) {
      d.log(`update not ended after ${FOLLOW_FOR_MS / 60_000} minutes: the Updates page follows it on`);
      return 1;
    }
    await d.sleep(FOLLOW_EVERY_MS);
  }
}
