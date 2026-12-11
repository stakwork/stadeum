import { describe, expect, it } from "vitest";

import { boxName, listAsk, listedRepos, listingRef, listingState, nameHeld, repoOnStore, teamRows } from "./publishing";
import type { ListingLine, PackageCatalog, PackagePush } from "./strut/client";

const BASE = "https://strut.acme.example.com";
const CANVAS = "git+https://github.com/acme/canvas@main";
const TOOLS = "git+https://github.com/acme/tools@main#package";
const canvas = { package: "acme/canvas", url: "https://github.com/acme/canvas", branch: "main" };
const tools = { package: "acme/tools", url: "https://github.com/acme/tools/", branch: "main", path: "package" };
const other = { package: "stakwork/notes", url: "https://github.com/stakwork/notes", branch: "main" };
const line = (over: Partial<ListingLine> = {}): ListingLine => ({ index: "index-stakwork-ai", label: "index.stakwork.ai", requests: "https://index.stakwork.ai/index/requests", listed: false, ...over });
const row = (repos: Record<string, string>, more: { description?: string; url?: string } = {}) => ({ key: "pub", urls: [`${BASE}/packages/catalog?public=1`], repos, ...more });

describe("the box's listing", () => {
  it("names each repo by the branch the box follows, in its folder", () => {
    expect(listingRef(tools)).toBe(TOOLS);
    expect(listingRef(canvas)).toBe(CANVAS);
    expect(listingRef({ ...canvas, branch: "dev", ref: CANVAS })).toBe(CANVAS);
  });

  it("lists the box under its name, else the first segment most of its packages share", () => {
    expect(boxName("acme", [other])).toBe("acme");
    expect(boxName(undefined, [other, canvas, tools])).toBe("acme");
    expect(boxName(undefined, [])).toBeUndefined();
  });

  it("reads which repositories are on the store: listed, waiting, or one the index couldn't read, never one a refused request named", () => {
    const listed = line({ listed: true, row: row({ "acme/canvas": CANVAS }) });
    const waiting = line({ asked: { status: "pending", repos: { "acme/tools": TOOLS }, at: "" } });
    const unread = line({ asked: { status: "error", reason: "listing_repo_invalid: git+https://github.com/acme/tools@main#package: not found", repos: { "acme/tools": TOOLS }, at: "" } });
    expect(listedRepos(listed, "acme")).toEqual({ "acme/canvas": CANVAS });
    expect(listedRepos(waiting, "acme")).toEqual({ "acme/tools": TOOLS });
    expect(listedRepos(unread, "acme")).toEqual({});
    expect(repoOnStore([listed], "acme", canvas)).toBe("on");
    expect(repoOnStore([waiting], "acme", tools)).toBe("waiting");
    expect(repoOnStore([unread], "acme", tools)).toBe("private");
    expect(repoOnStore([unread], "acme", canvas)).toBeUndefined();
    expect(repoOnStore([line()], "acme", canvas)).toBeUndefined();
  });

  it("reads how the box stands off the index's row and the last answer, and whether its packages changed since", () => {
    const wanted = { "acme/canvas": CANVAS, "acme/tools": TOOLS };
    expect(listingState(line({ listed: true, row: row({ "acme/tools": TOOLS, "acme/canvas": CANVAS }) }), wanted)).toEqual({ state: "listed", stale: false });
    expect(listingState(line({ listed: true, row: row({ "acme/canvas": CANVAS }) }), wanted)).toEqual({ state: "listed", stale: true });
    expect(listingState(line({ heldBy: "other" }), wanted)).toEqual({ state: "held" });
    expect(listingState(line({ asked: { status: "pending", reason: "host", repos: wanted, at: "" } }), wanted)).toEqual({ state: "waiting", stale: false });
    expect(listingState(line({ asked: { status: "refused", reason: "listing_refused: Not ours (refused 2026-11-28)", at: "" } }), wanted)).toEqual({ state: "refused", words: "Not ours (refused 2026-11-28)" });
    expect(listingState(line({ asked: { status: "error", reason: "listing_repo_invalid: private", at: "" } }), wanted)).toEqual({
      state: "failed",
      words: "The index can’t read that repo. It must be public. Strut says: private",
    });
    expect(listingState(line({ asked: { status: "removed", at: "" } }), wanted)).toEqual({ state: "none" });
  });

  it("reads an answer given under a name the box had before as none, and says which index keeps the name as it is", () => {
    const wanted = { "acme/canvas": CANVAS };
    const refused = line({ asked: { status: "refused", prefix: "stadeum", reason: "listing_refused: Not ours", at: "" } });
    expect(listingState(refused, wanted, "stadeum")).toEqual({ state: "refused", words: "Not ours" });
    expect(listingState(refused, wanted, "acme")).toEqual({ state: "none" });
    // An answer that names no name is the box's own, as before.
    expect(listingState(line({ asked: { status: "pending", repos: wanted, at: "" } }), wanted, "acme")).toEqual({ state: "waiting", stale: false });

    const waiting = line({ asked: { status: "pending", prefix: "acme", at: "" } });
    expect(nameHeld([line(), line({ index: "other", label: undefined, listed: true })], "acme")).toEqual({ on: "other", state: "listed" });
    expect(nameHeld([waiting], "acme")).toEqual({ on: "index.stakwork.ai", state: "waiting" });
    expect(nameHeld([waiting], "other")).toBeUndefined();
    expect(nameHeld([line(), refused, line({ heldBy: "other" })], "stadeum")).toBeUndefined();
  });

  it("asks for the whole row: every package, the row's own words kept, else the box's", () => {
    const wanted = { "acme/canvas": CANVAS };
    expect(listAsk(line(), wanted, BASE, "Acme")).toEqual({ index: "index-stakwork-ai", base: BASE, description: "Acme", repos: wanted });
    const listed = line({ listed: true, row: row({ "acme/tools": TOOLS }, { description: "Acme's tools", url: "https://acme.example.com" }) });
    expect(listAsk(listed, wanted, BASE, "Acme")).toEqual({ index: "index-stakwork-ai", base: BASE, description: "Acme's tools", url: "https://acme.example.com", repos: wanted });
    expect(listAsk(line(), wanted, BASE, "")).toEqual({ index: "index-stakwork-ai", base: BASE, repos: wanted });
    // Nothing in git on the store: the row lists what the box made public.
    expect(listAsk(line(), {}, BASE, "Acme")).toEqual({ index: "index-stakwork-ai", base: BASE, description: "Acme" });
  });
});

describe("team packages", () => {
  const dig = (n: number) => `sha256:${String(n).repeat(64).slice(0, 64)}`;
  const AT = "2026-12-07T10:00:00.000Z";
  const catalog = (over: Partial<PackageCatalog> = {}): PackageCatalog => ({
    packages: {
      "acme/tool": {
        releases: [
          { version: "1.4", digest: dig(4), yanked: "waiting for review" },
          { version: "1.3", digest: dig(3) },
          { version: "1.2b", digest: dig(5), yanked: "declined" },
          { version: "1.2", digest: dig(2) },
          { version: "1.1", digest: dig(1) },
          { version: "1.0", digest: dig(6), yanked: "withdrawn" },
          { version: "0.9", digest: dig(7) },
        ],
      },
      "acme/notes": { releases: [{ version: "0.4", digest: dig(8) }] },
      "acme/new": { releases: [{ version: "1.0", digest: dig(9), yanked: "waiting for review" }] },
    },
    channels: { main: { "acme/tool": dig(3) }, stable: { "acme/tool": dig(2), "acme/notes": dig(8) } },
    ...over,
  });
  const pushes: PackagePush[] = [
    { package: "acme/tool", version: "1.4", digest: dig(4), base: dig(2), actor: "bo-1", at: AT, state: "waiting" },
    { package: "acme/new", version: "1.0", digest: dig(9), actor: "bo-1", at: AT, state: "waiting" },
    { package: "acme/tool", version: "1.3", digest: dig(3), base: dig(2), actor: "ana-2", at: AT, state: "merged", by: "ada-0", decidedAt: AT },
    { package: "acme/tool", version: "1.2b", digest: dig(5), base: dig(1), actor: "bo-1", at: AT, state: "declined" },
    { package: "acme/tool", version: "1.2", digest: dig(2), base: dig(1), at: AT, state: "main" },
  ];

  it("reads one row per package, by name: the latest and who pushed it, what was released, what waits, and what to roll back to", () => {
    expect(teamRows(null, pushes)).toEqual([]);
    expect(teamRows(catalog(), pushes)).toEqual([
      // A first push waits on a package with nothing in yet: not behind, nothing released.
      { package: "acme/new", waiting: [{ version: "1.0", digest: dig(9), actor: "bo-1", at: AT, behind: false }], earlier: [] },
      // Released by the box itself, nothing pushed: no one to name.
      { package: "acme/notes", released: { version: "0.4", digest: dig(8) }, waiting: [], earlier: [] },
      {
        package: "acme/tool",
        latest: { version: "1.3", digest: dig(3), actor: "ana-2", at: AT },
        // A push that went straight in names its pusher, even with no actor.
        released: { version: "1.2", digest: dig(2), at: AT },
        // Built on 1.2, and the latest is 1.3 now: out of date.
        waiting: [{ version: "1.4", digest: dig(4), actor: "bo-1", at: AT, behind: true }],
        // Before what was released, none withdrawn, waiting or declined.
        earlier: [
          { version: "1.1", digest: dig(1) },
          { version: "0.9", digest: dig(7) },
        ],
      },
    ]);
  });

  it("names a release by its digest when the catalog doesn't, and leaves Roll back empty with nothing released", () => {
    const rows = teamRows(catalog({ channels: { main: { "acme/tool": dig(3) } } }), []);
    expect(rows.find((r) => r.package === "acme/tool")).toEqual({ package: "acme/tool", latest: { version: "1.3", digest: dig(3) }, waiting: [], earlier: [] });
    const lost = teamRows({ packages: { "acme/x": { releases: [] } }, channels: { main: { "acme/x": dig(3) } } }, []);
    expect(lost[0]!.latest).toEqual({ version: "3333333", digest: dig(3) });
  });

  it("reads what the store lists of a package kept here: the release made public, none before", () => {
    const rows = teamRows(catalog({ channels: { ...catalog().channels, public: { "acme/tool": dig(2) } } }), []);
    expect(rows.find((r) => r.package === "acme/tool")?.store).toEqual({ version: "1.2", digest: dig(2) });
    expect(rows.find((r) => r.package === "acme/notes")?.store).toBeUndefined();
  });
});
