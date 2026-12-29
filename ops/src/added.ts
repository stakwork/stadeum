import { availableParallelism, totalmem } from "node:os";

import type { ServiceDef, Stack } from "./compose.js";
import type { AddedImage, OpsEvent } from "./contract.js";
import { errorText } from "./deps.js";

/**
 * The images an admin added on the Updates page (AddedImage). ops writes
 * them into `stack/images.yml`, a compose file of its own that a release
 * never brings and the box's own `local.yml` still overrides, and brings
 * the containers to match: pulls what is not here, recreates what
 * changed, removes what was taken away. docs/stack-spec.md, "Added images".
 *
 * Each runs on strut's `browser` network alone, so strut reaches it by its
 * name and nothing else in the stack does: no published port, no host path,
 * no Docker socket, no capability, and nothing from `.env` (a `$` in a
 * value is a `$`, never compose's interpolation). Its volume is named
 * `added-<name>`, apart from every volume of the stack's. It may use the
 * CPUs and memory the admin gave it, and half the box's of each when they
 * gave none: an image that spins (one took 3.8 of a box's 4 cores) slows
 * strut down, never stops it.
 */

/** ops's own compose file for them, beside stadeum.yml. */
export const ADDED_FILE = "images.yml";
/** The label each carries: what makes a service one of them. */
export const ADDED_LABEL = "stadeum.ops.added";
/** The seccomp profile a Chromium image runs under: the release's (stack/seccomp/). */
export const CHROMIUM_SECCOMP = "seccomp/chromium.json";

const NAME = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const COMPONENT = "[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*";
const REF = new RegExp(
  `^(?:[a-zA-Z0-9.-]+(?::\\d+)?/)?${COMPONENT}(?:/${COMPONENT})*(?::(?<tag>[\\w][\\w.-]{0,127}))?(?:@(?<digest>sha256:[a-f0-9]{64}))?$`,
);
const ENV = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const KEEP = /^\/[A-Za-z0-9._/-]{0,255}$/;

/** The machine ops runs on: its CPUs, and its memory in bytes. */
export interface Machine {
  cpus: number;
  memory: number;
}

/** This one: what the Docker daemon beside ops has (a container sees the host's CPUs and memory). */
export const thisMachine = (): Machine => ({ cpus: availableParallelism(), memory: totalmem() });

const MB = 2 ** 20;

/** What it may use on `box`: what the admin gave, else half the box's, and never more than the box has. */
export function limits(i: AddedImage, box: Machine): { cpus: number; mem_limit: string } {
  const cpus = Math.min(i.cpus ?? box.cpus / 2, box.cpus);
  const mb = Math.min(i.memoryGb !== undefined ? i.memoryGb * 1024 : box.memory / 2 / MB, box.memory / MB);
  return { cpus: Math.max(0.01, Math.round(cpus * 100) / 100), mem_limit: `${Math.max(64, Math.floor(mb))}m` };
}

/** Why ops will not run it, or undefined. The same rules stadeum-ui says to the admin (ui/src/lib/ops/added.ts). */
export function problem(i: AddedImage): string | undefined {
  if (!NAME.test(i.name)) return `${i.name} is not a name: lowercase letters, digits and -`;
  const ref = REF.exec(i.image);
  if (!ref) return `${i.image} is not an image reference`;
  if (!ref.groups?.digest && (!ref.groups?.tag || ref.groups.tag === "latest")) return `${i.image} is not pinned: give it a version tag`;
  for (const [k, v] of Object.entries(i.env)) {
    if (!ENV.test(k)) return `${k} is not a variable name`;
    if (v.includes("\0")) return `${k}'s value holds a NUL`;
  }
  if (i.keep !== undefined && (!KEEP.test(i.keep) || i.keep === "/" || i.keep.split("/").includes(".."))) return `${i.keep} is not a directory in the container`;
  if (i.cpus !== undefined && !(Number.isFinite(i.cpus) && i.cpus >= 0.1 && i.cpus <= 1024)) return `${i.cpus} CPUs is not a limit: 0.1 or more`;
  if (i.memoryGb !== undefined && !(Number.isFinite(i.memoryGb) && i.memoryGb >= 0.1 && i.memoryGb <= 65536)) return `${i.memoryGb} GB is not a limit: 0.1 or more`;
  return undefined;
}

/** compose's interpolation reads `$`: a value's own is `$$`. */
const literal = (v: string) => v.replaceAll("$", () => "$$");

/**
 * The compose file for `images`: YAML, as JSON. `dir` is the stack
 * directory at the path compose reads it by (the box's host path), where
 * the release's seccomp profile is; `box`, the machine their limits are
 * cut from.
 */
export function composeFile(images: AddedImage[], dir: string, box: Machine): string {
  const services: Record<string, unknown> = {};
  const volumes: Record<string, object> = {};
  for (const i of [...images].sort((a, b) => a.name.localeCompare(b.name))) {
    services[i.name] = {
      image: i.image,
      restart: "unless-stopped",
      // As the stack's own (stadeum.yml's x-common): rotated, and named for the CloudWatch shipper.
      logging: {
        driver: "json-file",
        options: { "max-size": "${LOG_MAX_SIZE:-10m}", "max-file": "${LOG_MAX_FILE:-5}", labels: "com.docker.compose.service,com.docker.compose.project" },
      },
      labels: { [ADDED_LABEL]: "true" },
      networks: ["browser"],
      environment: Object.fromEntries(Object.entries(i.env).map(([k, v]) => [k, literal(v)])),
      security_opt: ["no-new-privileges:true", ...(i.chromium ? [`seccomp=${dir}/${CHROMIUM_SECCOMP}`] : [])],
      ...limits(i, box),
      ...(i.chromium ? { shm_size: "1gb" } : {}),
      ...(i.keep ? { volumes: [{ type: "volume", source: `added-${i.name}`, target: i.keep }] } : {}),
    };
    if (i.keep) volumes[`added-${i.name}`] = {};
  }
  const body = { services, ...(Object.keys(volumes).length ? { volumes } : {}) };
  return `# ops writes this from the images added on the Updates page: change them there.\n${JSON.stringify(body, null, 2)}\n`;
}

/** The services a file of ours holds, by name: their compose config, to say what changed. */
function servicesIn(file: string | null): Map<string, { image?: string }> {
  if (!file) return new Map();
  try {
    const body = JSON.parse(file.replace(/^#.*\n/gm, "")) as { services?: Record<string, { image?: string }> };
    return new Map(Object.entries(body.services ?? {}));
  } catch {
    return new Map();
  }
}

/** What applying them did, as the history says it. */
function said(before: Map<string, { image?: string }>, after: Map<string, { image?: string }>): string[] {
  const out: string[] = [];
  for (const [name, s] of after) {
    const was = before.get(name);
    if (!was) out.push(`Added ${name} (${s.image}).`);
    else if (was.image !== s.image) out.push(`${name} now runs ${s.image}.`);
    else if (JSON.stringify(was) !== JSON.stringify(s)) out.push(`Changed ${name}'s settings.`);
  }
  for (const name of before.keys()) if (!after.has(name)) out.push(`Removed ${name}.`);
  return out;
}

export class AddedImages {
  /** The file last applied that failed (null: none, the images all removed): not tried again until the images change, or ops restarts. */
  private failed: { file: string | null } | null = null;
  /** The refusals last said, so each is said once. */
  private refusedSaid = "";

  constructor(
    private readonly stack: Stack,
    private readonly record: (e: OpsEvent) => Promise<void>,
    private readonly log: (msg: string) => void,
    private readonly now: () => Date,
    private readonly box: Machine = thisMachine(),
  ) {}

  /** Bring the box to `images`. True when it changed anything (the page's list of images is then stale). */
  async apply(images: AddedImage[] | undefined): Promise<boolean> {
    if (!images) return false;
    const defs = await this.stack.services();
    // Compose makes one service of an image and a stack service of its name,
    // with the stack's mounts and networks. So the names come from the stack's
    // own files too: `defs` leaves out a service whose profile is off, and has
    // one an image already joined (a release brought it later) as the image's.
    const own = images.length || this.stack.readAdded() ? await this.stack.ownNames() : new Set<string>();
    const taken = new Set([...own, ...defs.filter((d) => !d.added).map((d) => d.name)]);
    const ok: AddedImage[] = [];
    const refused: string[] = [];
    for (const i of images) {
      const why = problem(i) ?? (taken.has(i.name) ? `${i.name} is the name of one of the stack's own services` : undefined);
      if (why) refused.push(why);
      else ok.push(i);
    }
    const startedAt = this.now().toISOString();
    if (refused.join("\n") !== this.refusedSaid) {
      this.refusedSaid = refused.join("\n");
      if (refused.length) {
        await this.record({ kind: "update", outcome: "skipped", startedAt, endedAt: startedAt, detail: `Not run: ${refused.join("; ")}.` });
      }
    }

    const next = ok.length ? composeFile(ok, this.stack.dir, this.box) : null;
    const now = this.stack.readAdded();
    const missing = await this.missing(ok.map((i) => i.name), defs);
    if (next === now && !missing.length) {
      this.failed = null;
      return false;
    }
    if (this.failed && this.failed.file === next) return false;

    const sentences = said(servicesIn(now), servicesIn(next));
    if (!sentences.length && missing.length) sentences.push(`Started ${missing.join(", ")} again.`);
    const gone = [...servicesIn(now).keys()].filter((n) => !ok.some((i) => i.name === n));
    // A name the stack has taken since the image was added: the stack's own service again, unless its profile is off.
    const back = gone.filter((n) => own.has(n) && defs.some((d) => d.name === n));
    this.log(`added images: ${sentences.join(" ")}`);
    try {
      this.stack.writeAdded(next);
      const pull: string[] = [];
      for (const i of ok) if (!(await this.stack.imageId(i.image))) pull.push(i.name);
      if (pull.length) await this.stack.pull(pull);
      if (ok.length) await this.stack.up(ok.map((i) => i.name));
      for (const name of gone) if (!back.includes(name)) await this.stack.remove(name);
      if (back.length) {
        await this.stack.pull(back);
        await this.stack.up(back);
      }
      this.failed = null;
      await this.record({ kind: "update", outcome: "ok", startedAt, endedAt: this.now().toISOString(), detail: sentences.join(" ") });
    } catch (err) {
      this.failed = { file: next };
      this.log(`added images failed: ${errorText(err)}`);
      await this.record({
        kind: "update",
        outcome: "failed",
        startedAt,
        endedAt: this.now().toISOString(),
        detail: `${sentences.join(" ")} It did not work: ${errorText(err)}`.trim(),
      });
    }
    return true;
  }

  /** Those of `names` with no container: removed by hand, or never started. */
  private async missing(names: string[], defs: ServiceDef[]): Promise<string[]> {
    const out: string[] = [];
    for (const name of names) if (defs.some((d) => d.name === name) && !(await this.stack.container(name))) out.push(name);
    return out;
  }
}
