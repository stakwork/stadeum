import { describe, expect, it } from "vitest";

import { boxName, boxRepos, listAsk, listingRef, listingState, nameHeld } from "./publishing";
import type { ListingLine } from "./strut/client";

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

  it("lists the box under its name, else the first segment most of its packages share, with every package under it", () => {
    expect(boxName("acme", [other])).toBe("acme");
    expect(boxName(undefined, [other, canvas, tools])).toBe("acme");
    expect(boxName(undefined, [])).toBeUndefined();
    expect(boxRepos("acme", [canvas, other, tools])).toEqual({ "acme/canvas": CANVAS, "acme/tools": TOOLS });
    expect(boxRepos(undefined, [canvas])).toEqual({});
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
  });
});
