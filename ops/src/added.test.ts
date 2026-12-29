import { describe, expect, it } from "vitest";

import { ADDED_FILE, composeFile, limits, problem } from "./added.js";
import type { AddedImage } from "./contract.js";
import { writeFiles } from "./files.js";
import { loop as setup, releaseFiles, settings, standardServices } from "./test/fakes.js";

const browser: AddedImage = {
  name: "unblockable-browser",
  image: "ghcr.io/conceptivehq/unblockable-browser:0.3.0",
  env: { BROWSER_MCP_TOKEN: "a-token-of-at-least-32-characters-$HOME" },
  chromium: true,
  keep: "/opt/unblockable-browser/profiles",
};

/** A box of 4 CPUs and 8 GB, as the loop's test machine. */
const box = { cpus: 4, memory: 8 * 2 ** 30 };

const body = (file: string | null) => JSON.parse((file ?? "").replace(/^#.*\n/gm, "")) as { services: Record<string, Record<string, unknown>>; volumes?: object };

describe("an added image's rules", () => {
  it("takes a pinned image with a plain name", () => {
    expect(problem(browser)).toBeUndefined();
    expect(problem({ ...browser, image: "nginx:1.27.3" })).toBeUndefined();
    expect(problem({ ...browser, image: `ghcr.io/a/b@sha256:${"a".repeat(64)}` })).toBeUndefined();
    expect(problem({ ...browser, image: "localhost:5000/a/b:1" })).toBeUndefined();
  });

  it("refuses what is not pinned, not a name, or not a directory", () => {
    expect(problem({ ...browser, image: "ghcr.io/a/b" })).toMatch(/not pinned/);
    expect(problem({ ...browser, image: "ghcr.io/a/b:latest" })).toMatch(/not pinned/);
    expect(problem({ ...browser, image: "ghcr.io/a/b:1 --privileged" })).toMatch(/not an image/);
    expect(problem({ ...browser, name: "Strut" })).toMatch(/not a name/);
    expect(problem({ ...browser, name: "a_b" })).toMatch(/not a name/);
    expect(problem({ ...browser, env: { "A-B": "x" } })).toMatch(/not a variable/);
    expect(problem({ ...browser, keep: "relative" })).toMatch(/not a directory/);
    expect(problem({ ...browser, keep: "/" })).toMatch(/not a directory/);
    expect(problem({ ...browser, keep: "/a/../etc" })).toMatch(/not a directory/);
    expect(problem({ ...browser, keep: "/a:/b" })).toMatch(/not a directory/);
    expect(problem({ ...browser, cpus: 0 })).toMatch(/not a limit/);
    expect(problem({ ...browser, cpus: Number.NaN })).toMatch(/not a limit/);
    expect(problem({ ...browser, memoryGb: 0.01 })).toMatch(/not a limit/);
    expect(problem({ ...browser, cpus: 0.5, memoryGb: 2 })).toBeUndefined();
  });
});

describe("the compose file", () => {
  it("puts it on strut's browser network alone, with no port, no host path, and nothing read from .env", () => {
    const s = body(composeFile([browser], "/opt/stadeum/stack", box)).services["unblockable-browser"]!;
    expect(s).toEqual({
      image: "ghcr.io/conceptivehq/unblockable-browser:0.3.0",
      restart: "unless-stopped",
      logging: {
        driver: "json-file",
        options: { "max-size": "${LOG_MAX_SIZE:-10m}", "max-file": "${LOG_MAX_FILE:-5}", labels: "com.docker.compose.service,com.docker.compose.project" },
      },
      labels: { "stadeum.ops.added": "true" },
      networks: ["browser"],
      // compose reads `$$` as `$`: the value is what the admin typed.
      environment: { BROWSER_MCP_TOKEN: "a-token-of-at-least-32-characters-$$HOME" },
      security_opt: ["no-new-privileges:true", "seccomp=/opt/stadeum/stack/seccomp/chromium.json"],
      // Half the box's, as the admin gave none.
      cpus: 2,
      mem_limit: "4096m",
      shm_size: "1gb",
      volumes: [{ type: "volume", source: "added-unblockable-browser", target: "/opt/unblockable-browser/profiles" }],
    });
    expect(body(composeFile([browser], "/x", box)).volumes).toEqual({ "added-unblockable-browser": {} });
  });

  it("gives an image that is not Chromium Docker's own sandbox, and no volume unless it keeps one", () => {
    const f = body(composeFile([{ name: "echo", image: "hashicorp/http-echo:1.0", env: {}, chromium: false }], "/x", box));
    expect(f.services.echo!.security_opt).toEqual(["no-new-privileges:true"]);
    expect(f.services.echo!.shm_size).toBeUndefined();
    expect(f.services.echo!.volumes).toBeUndefined();
    expect(f.volumes).toBeUndefined();
  });

  it("takes the admin's limits, never more than the box has, and half of each when none is given", () => {
    expect(limits({ ...browser, cpus: 1.5, memoryGb: 2 }, box)).toEqual({ cpus: 1.5, mem_limit: "2048m" });
    expect(limits({ ...browser, cpus: 16, memoryGb: 64 }, box)).toEqual({ cpus: 4, mem_limit: "8192m" });
    expect(limits(browser, box)).toEqual({ cpus: 2, mem_limit: "4096m" });
    expect(limits(browser, { cpus: 1, memory: 2 ** 30 })).toEqual({ cpus: 0.5, mem_limit: "512m" });
    expect(limits({ ...browser, cpus: 0.333 }, box).cpus).toBe(0.33);
  });
});

describe("ops and the added images", () => {
  it("writes images.yml, pulls the image, starts it, and says so; then leaves it be", async () => {
    const { ops, stack, stadeum } = setup();
    stack.registry.set(browser.image, "sha256:ub-1");
    stadeum.current = settings({ images: [browser] });
    await ops.tick();
    expect(stack.read(ADDED_FILE)).toContain('"unblockable-browser"');
    expect(stack.calls).toEqual([`write ${ADDED_FILE}`, "pull unblockable-browser", "up unblockable-browser"]);
    expect(stack.containers.get("unblockable-browser")).toBe("sha256:ub-1");
    expect(stadeum.events.map((e) => [e.outcome, e.detail])).toEqual([["ok", `Added unblockable-browser (${browser.image}).`]]);
    expect(stadeum.statuses.at(-1)!.services.find((s) => s.service === "unblockable-browser")).toMatchObject({ added: true, image: browser.image });

    stack.calls = [];
    await ops.tick();
    expect(stack.calls).toEqual([]);
    expect(stadeum.events).toHaveLength(1);
  });

  it("moves it to a new version, and removes it when the admin does", async () => {
    const { ops, stack, stadeum } = setup();
    stack.registry.set(browser.image, "sha256:ub-1");
    stadeum.current = settings({ images: [browser] });
    await ops.tick();

    const next = { ...browser, image: "ghcr.io/conceptivehq/unblockable-browser:0.4.0" };
    stack.registry.set(next.image, "sha256:ub-2");
    stadeum.current = settings({ images: [next] });
    stack.calls = [];
    await ops.tick();
    expect(stack.calls).toEqual([`write ${ADDED_FILE}`, "pull unblockable-browser", "up unblockable-browser"]);
    expect(stack.containers.get("unblockable-browser")).toBe("sha256:ub-2");
    expect(stadeum.events.at(-1)!.detail).toBe(`unblockable-browser now runs ${next.image}.`);

    stadeum.current = settings({ images: [] });
    stack.calls = [];
    await ops.tick();
    expect(stack.calls).toEqual([`remove ${ADDED_FILE}`, "rm unblockable-browser"]);
    expect(stack.read(ADDED_FILE)).toBeNull();
    expect(stack.containers.has("unblockable-browser")).toBe(false);
    expect(stadeum.events.at(-1)!.detail).toBe("Removed unblockable-browser.");
  });

  it("starts it again when its container is gone, and changes only settings without a pull", async () => {
    const { ops, stack, stadeum } = setup();
    stack.registry.set(browser.image, "sha256:ub-1");
    stadeum.current = settings({ images: [browser] });
    await ops.tick();

    stack.containers.delete("unblockable-browser");
    stack.calls = [];
    await ops.tick();
    expect(stack.calls).toEqual([`write ${ADDED_FILE}`, "up unblockable-browser"]);
    expect(stadeum.events.at(-1)!.detail).toBe("Started unblockable-browser again.");

    stadeum.current = settings({ images: [{ ...browser, env: { BROWSER_MCP_TOKEN: "another-token-of-at-least-32-characters" } }] });
    stack.calls = [];
    await ops.tick();
    expect(stack.calls).toEqual([`write ${ADDED_FILE}`, "up unblockable-browser"]);
    expect(stadeum.events.at(-1)!.detail).toBe("Changed unblockable-browser's settings.");

    stadeum.current = settings({ images: [{ ...browser, cpus: 1 }] });
    stack.calls = [];
    await ops.tick();
    expect(stack.calls).toEqual([`write ${ADDED_FILE}`, "up unblockable-browser"]);
    expect(body(stack.read(ADDED_FILE)).services["unblockable-browser"]!.cpus).toBe(1);
  });

  it("refuses a name the stack uses and an image that is not pinned, once, and runs the rest", async () => {
    const { ops, stack, stadeum } = setup();
    stack.registry.set(browser.image, "sha256:ub-1");
    stadeum.current = settings({ images: [{ ...browser, name: "strut" }, { ...browser, name: "other", image: "ghcr.io/a/b:latest" }, browser] });
    await ops.tick();
    await ops.tick();
    expect(stadeum.events.map((e) => [e.outcome, e.detail])).toEqual([
      ["skipped", "Not run: strut is the name of one of the stack's own services; ghcr.io/a/b:latest is not pinned: give it a version tag."],
      ["ok", `Added unblockable-browser (${browser.image}).`],
    ]);
    expect(stack.def("strut").image).toBe("ghcr.io/stakwork/strut:stable");
  });

  it("refuses the name of a service whose profile is off, and tells the page it is taken", async () => {
    const { ops, stack, stadeum } = setup();
    stack.off = ["fluent-bit"];
    stadeum.current = settings({ images: [{ ...browser, name: "fluent-bit" }] });
    await ops.tick();
    expect(stadeum.events.map((e) => [e.outcome, e.detail])).toEqual([["skipped", "Not run: fluent-bit is the name of one of the stack's own services."]]);
    expect(stack.calls).toEqual([]);
    expect(stack.read(ADDED_FILE)).toBeNull();
    const said = stadeum.statuses.at(-1)!;
    expect(said.ownNames).toEqual(expect.arrayContaining(["strut", "fluent-bit"]));
    expect(said.services.map((s) => s.service)).not.toContain("fluent-bit");
  });

  it("takes away one that has such a name already, and starts nothing in its place", async () => {
    const { ops, stack, stadeum } = setup();
    const taken = { ...browser, name: "fluent-bit" };
    stack.off = ["fluent-bit"];
    stack.writeAdded(composeFile([taken], stack.dir, box));
    stack.containers.set("fluent-bit", "sha256:ub-1");
    stack.calls = [];
    stadeum.current = settings({ images: [taken] });
    await ops.tick();
    expect(stack.calls).toEqual([`remove ${ADDED_FILE}`, "rm fluent-bit"]);
    expect(stack.containers.has("fluent-bit")).toBe(false);
  });

  it("gives a name up to a service a release brings, which then runs as the stack has it", async () => {
    const { ops, stack, stadeum } = setup();
    const search = { ...browser, name: "search" };
    stack.registry.set(search.image, "sha256:ub-1");
    stadeum.current = settings({ images: [search] });
    await ops.tick();
    expect(stack.containers.get("search")).toBe("sha256:ub-1");

    const brought = "ghcr.io/stakwork/search:1.0.0";
    stack.registry.set(brought, "sha256:search-1");
    writeFiles(stack.dir, releaseFiles({ ...standardServices(), search: { image: brought, restart: "unless-stopped" } }));
    stack.calls = [];
    await ops.tick();
    expect(stack.calls).toEqual([`remove ${ADDED_FILE}`, "pull search", "up search"]);
    expect(stack.containers.get("search")).toBe("sha256:search-1");
    expect(stadeum.events.slice(1).map((e) => [e.outcome, e.detail])).toEqual([
      ["skipped", "Not run: search is the name of one of the stack's own services."],
      ["ok", "Removed search."],
    ]);

    stack.calls = [];
    await ops.tick();
    expect(stack.calls).toEqual([]);
  });

  it("says a failure once, and tries again only when the images change", async () => {
    const { ops, stack, stadeum } = setup();
    stack.registry.set(browser.image, "sha256:ub-1");
    stack.unhealthy.add("sha256:ub-1");
    stadeum.current = settings({ images: [browser] });
    await ops.tick();
    await ops.tick();
    expect(stadeum.events.map((e) => e.outcome)).toEqual(["failed"]);
    expect(stadeum.events[0]!.detail).toBe(`Added unblockable-browser (${browser.image}). It did not work: container unblockable-browser is unhealthy`);

    stack.unhealthy.clear();
    stadeum.current = settings({ images: [{ ...browser, chromium: false }] });
    await ops.tick();
    expect(stadeum.events.map((e) => e.outcome)).toEqual(["failed", "ok"]);
  });

  it("leaves the box's added images alone when stadeum-ui says nothing of them", async () => {
    const { ops, stack, stadeum } = setup();
    stack.registry.set(browser.image, "sha256:ub-1");
    stadeum.current = settings({ images: [browser] });
    await ops.tick();
    stadeum.current = settings();
    stack.calls = [];
    await ops.tick();
    expect(stack.calls).toEqual([]);
    expect(stack.containers.has("unblockable-browser")).toBe(true);
  });
});
