import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { update } from "./asked.js";
import { backup, restore, verify, type Verified } from "./backup.js";
import { ComposeStack, discover } from "./compose.js";
import type { Destination, OpsEvent } from "./contract.js";
import { errorText, type Deps } from "./deps.js";
import { run } from "./exec.js";
import { readFiles, RELEASE_STACK } from "./files.js";
import { Ops } from "./ops.js";
import { Registry } from "./registry.js";
import { applyRelease } from "./release.js";
import { destinationFromEnv, Restic } from "./restic.js";
import { Stadeum } from "./stadeum.js";
import { Strut } from "./strut.js";
import { currentWindow } from "./window.js";

/**
 * stadeum-ops. No port: it starts every connection itself.
 *
 *   ops run                 the loop (the service's command)
 *   ops check               ask the registries what the channels name, and
 *                           say what is new (stadeum's release is pulled
 *                           when it moved, to say what it changes)
 *   ops update [request]    update now: the admin page's "Update now",
 *                           asked of the loop that runs (asked.ts), and
 *                           followed to its end, the release's included:
 *                           its id first, then what came of it in the
 *                           history's words. Exits 0 updated or nothing to
 *                           update, 1 failed, rolled back or nothing
 *                           updated, 3 held back for the admin. With
 *                           `request`, follows that one and asks nothing
 *   ops update-now [request]
 *                           the same, by a name an ops from before this
 *                           refuses (unknown command, exit 2) rather than
 *                           updating beside its loop: what another
 *                           program runs (stadeum-fleet's Update all)
 *   ops backup              back up now
 *   ops snapshots           list the repository's snapshots
 *   ops verify [n/t] [--json]
 *                           check the backups can be read back: restic's
 *                           check reading a tenth of the data (a different
 *                           one each week), and the newest snapshot's env
 *                           file read back; reads only, no lock. Exits 0
 *                           when they can, 1 when not, 3 when skipped:
 *                           inside the upkeep window, where backups run
 *   ops restore [snapshot]  put a snapshot back (default: latest)
 *   ops hand-over <image> [--confirm <ref,…>]
 *                           internal, in a one-off container on a new
 *                           release's image: apply it (release.ts);
 *                           <image> is the ops image that ran before
 *
 * backup, snapshots, verify and restore take the destination from
 * RESTIC_REPOSITORY + RESTIC_PASSWORD (and the backend's own variables)
 * when they are set, as on a fresh box, else from stadeum-ui.
 */

const TICK_MS = 30_000;
const HEARTBEAT = "/tmp/heartbeat";

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

async function main(argv: string[]): Promise<number> {
  const [cmd = "run", arg] = argv;
  const flag = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  // One key per door (docs/stack-spec.md, "The box's keys"); SHARED_API_TOKEN
  // is the one key a box had for both before them.
  const key = (name: string) => {
    const v = process.env[name]?.trim() || process.env.SHARED_API_TOKEN?.trim();
    if (!v) throw new Error(`${name} is not set`);
    return v;
  };
  const project = await discover(run);
  const stack = new ComposeStack(project, run);
  const strut = new Strut(process.env.STRUT_URL ?? "http://strut:3000", key("STRUT_API_KEY"));
  const stadeum = new Stadeum(process.env.STADEUM_UI_URL ?? "http://stadeum-ui:3000", key("STADEUM_OPS_TOKEN"));
  const version = process.env.STADEUM_VERSION ?? "dev";
  const ops = new Ops({
    stack,
    strut,
    stadeum,
    registry: new Registry(),
    restic: (dest) => new Restic(dest, run),
    log,
    now: () => new Date(),
    sleep: (ms) => sleep(ms),
    version,
    host: project.name,
  });
  const d: Deps = { ...ops.deps, phase: async (phase, detail) => log(`${phase}${detail ? `: ${detail}` : ""}`) };

  const destination = async (): Promise<Destination> => {
    const fromEnv = destinationFromEnv(process.env);
    if (fromEnv) return fromEnv;
    const settings = await stadeum.settings().catch((err: Error) => {
      throw new Error(`no RESTIC_REPOSITORY and RESTIC_PASSWORD here, and stadeum-ui did not answer (${err.message})`);
    });
    if (!settings.backups) throw new Error("no backup destination: pick one on the Backups page, or set RESTIC_REPOSITORY and RESTIC_PASSWORD");
    return settings.backups;
  };
  const say = async (event: OpsEvent) => {
    log(`${event.kind} ${event.outcome}: ${event.detail}`);
    await stadeum.record(event).catch(() => undefined);
    return event.outcome === "ok" ? 0 : 1;
  };

  switch (cmd) {
    case "run": {
      log(`ops ${version} for project ${project.name} (${project.files.join(", ")})`);
      const beat = () => writeFileSync(HEARTBEAT, new Date().toISOString());
      beat();
      setInterval(beat, 15_000);
      // `docker stop` (scripts/install.sh, before its own compose): finish
      // what is under way, start nothing more, and go, within the service's
      // stop_grace_period. Without this, Docker kills it mid-update.
      const stopped = new AbortController();
      process.once("SIGTERM", () => {
        log("stopping: once what is under way is done");
        ops.stop();
        stopped.abort();
      });
      while (!stopped.signal.aborted) {
        await ops.tick().catch((err) => log(`tick failed: ${errorText(err)}`));
        await sleep(TICK_MS, undefined, { signal: stopped.signal }).catch(() => undefined);
      }
      await ops.flush();
      log("stopped");
      return 0;
    }
    case "check": {
      await ops.look();
      const { services, release } = ops.state;
      for (const s of services) {
        const l = s.latest;
        if (!l) continue;
        const state = l.problem
          ? `could not check: ${l.problem}`
          : l.current
            ? "current"
            : `newer: ${(l.revision ?? l.digest ?? "").replace(/^sha256:/, "").slice(0, 12)}${l.created ? `, built ${l.created}` : ""}`;
        console.log(`${s.service.padEnd(16)} ${s.image.padEnd(44)} ${state}`);
      }
      if (release?.available) {
        console.log(`\nThe release on the channel changes ${release.files?.length ? release.files.join(", ") : "no stack file"}.`);
        for (const m of release.images ?? []) console.log(`  ${m.service}: ${m.from ?? "(new)"} → ${m.to ?? "(removed)"}`);
        if (release.held?.length) console.log(`Held: ${release.held.map((h) => `${h.service} ${h.from} → ${h.to}`).join(", ")} waits for an admin (Updates page).`);
      }
      if (release?.problem) console.log(`\nThe release: ${release.problem}`);
      return 0;
    }
    case "update":
    case "update-now":
      // Never beside the loop: two composes on one stack break it.
      return update(stadeum, { log, now: () => new Date(), sleep: (ms) => sleep(ms) }, arg && !arg.startsWith("--") ? arg : undefined);
    case "backup":
      return say(await backup(d, new Restic(await destination(), run), { host: project.name, envFile: stack.envFiles[0] }));
    case "snapshots": {
      for (const s of await new Restic(await destination(), run).snapshots()) console.log(`${s.id.slice(0, 8)}  ${s.time}`);
      return 0;
    }
    case "verify": {
      const now = new Date();
      const json = argv.includes("--json");
      const subset = arg && !arg.startsWith("--") ? arg : undefined;
      const say = (v: Verified) => (json ? console.log(JSON.stringify(v)) : log(v.detail));
      let window: Awaited<ReturnType<Stadeum["settings"]>>["window"];
      try {
        window = (await stadeum.settings()).window;
      } catch (err) {
        say({ ok: false, skipped: "stadeum-ui", detail: `stadeum-ui isn't answering, so the upkeep window can't be read: try again later (${errorText(err)}).`, snapshots: 0, subset: subset ?? "" });
        return 3;
      }
      if (currentWindow(now, window)) {
        say({ ok: false, skipped: "the upkeep window", detail: `Inside the upkeep window (${window.start}–${window.end} ${window.timeZone}), where backups run: try again after it.`, snapshots: 0, subset: subset ?? "" });
        return 3;
      }
      let v: Verified;
      try {
        v = await verify(new Restic(await destination(), run), now, subset);
      } catch (err) {
        v = { ok: false, detail: `No backups to check: ${errorText(err)}`, snapshots: 0, subset: subset ?? "" };
      }
      say(v);
      return v.ok ? 0 : 1;
    }
    case "restore": {
      const event = await restore(d, new Restic(await destination(), run), arg ?? "latest", { envFile: stack.envFiles[0] });
      log(event.detail);
      const files = project.files.map((f) => `-f ${f}`).join(" ");
      const env = stack.envFiles[0] ? `--env-file ${stack.envFiles[0]} ` : "";
      console.log(`\nStart the stack:\n  docker compose ${env}${files} up -d --wait\n`);
      return 0;
    }
    case "hand-over": {
      // Let the ops that handed over finish what it was saying; from here it waits for this one.
      await sleep(3_000);
      await ops.refresh();
      const event = await applyRelease(ops.deps, {
        next: readFiles(RELEASE_STACK),
        ...(arg && !arg.startsWith("--") ? { previous: arg } : {}),
        confirmed: new Set((flag("--confirm") ?? "").split(",").filter(Boolean)),
        images: ops.images,
      }).catch((err) => {
        const at = new Date().toISOString();
        return { kind: "update" as const, outcome: "failed" as const, startedAt: at, endedAt: at, detail: `Applying the release failed: ${errorText(err)}` };
      });
      await ops.refresh();
      if (event) {
        log(`${event.kind} ${event.outcome}: ${event.detail}`);
        // stadeum-ui may just have been recreated: give it a while to take the history.
        await ops.record(event);
        for (let i = 0; i < 24 && ops.unsent; i++) {
          await sleep(5_000);
          await ops.flush();
        }
      }
      // Idle only once the history has it: the Updates page reads the outcome when ops goes idle.
      await ops.report({ phase: "idle" });
      return !event || event.outcome === "ok" ? 0 : 1;
    }
    default:
      console.error(`unknown command ${cmd}: run, check, update [request], update-now [request], backup, snapshots, verify [n/t] [--json], restore [snapshot]`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`ops: ${errorText(err)}`);
    process.exit(1);
  },
);
