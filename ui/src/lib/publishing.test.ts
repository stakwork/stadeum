import { describe, expect, it } from "vitest";

import { canList, listAsk, listingRef, listingState, takeOffAsk, waitWords } from "./publishing";
import type { ListingLine } from "./strut/client";

const BASE = "https://strut.acme.example.com";
const CANVAS = "git+https://github.com/acme/canvas@main";
const TOOLS = "git+https://github.com/acme/tools@main#package";
const line = (over: Partial<ListingLine> = {}): ListingLine => ({ index: "index-stakwork-ai", label: "index.stakwork.ai", requests: "https://index.stakwork.ai/index/requests", listed: false, ...over });
const row = (repos: Record<string, string>, more: { description?: string; url?: string } = {}) => ({ key: "pub", urls: [`${BASE}/packages/catalog?public=1`], repos, ...more });

describe("a package's listing", () => {
  it("names the repo by the branch the box follows, in its folder", () => {
    expect(listingRef({ url: "https://github.com/acme/tools/", branch: "main", path: "package" })).toBe(TOOLS);
    expect(listingRef({ url: "https://github.com/acme/canvas", branch: "main" })).toBe(CANVAS);
    expect(listingRef({ url: "https://github.com/acme/canvas", branch: "dev", ref: CANVAS })).toBe(CANVAS);
  });

  it("lists a package only under the box's name, or its own first segment before there is one", () => {
    expect(canList("acme/canvas", undefined)).toBe(true);
    expect(canList("acme/canvas", "acme")).toBe(true);
    expect(canList("acme/canvas", "stakwork")).toBe(false);
  });

  it("reads how a package stands off the index's row and the last answer", () => {
    expect(listingState(line({ listed: true, row: row({ "acme/canvas": CANVAS }) }), "acme/canvas")).toEqual({ state: "listed" });
    // Listed, but the row doesn't name this one yet.
    expect(listingState(line({ listed: true, row: row({ "acme/tools": TOOLS }) }), "acme/canvas")).toEqual({ state: "none" });
    expect(listingState(line({ heldBy: "other" }), "acme/canvas")).toEqual({ state: "held" });
    expect(listingState(line({ asked: { status: "pending", reason: "host", repos: { "acme/canvas": CANVAS }, at: "" } }), "acme/canvas")).toEqual({
      state: "waiting",
      words: "The index’s operator approves new servers.",
    });
    expect(listingState(line({ asked: { status: "refused", reason: "listing_refused: Not ours (refused 2026-11-28)", repos: { "acme/canvas": CANVAS }, at: "" } }), "acme/canvas")).toEqual({
      state: "refused",
      words: "Not ours (refused 2026-11-28)",
    });
    expect(listingState(line({ asked: { status: "error", reason: "listing_repo_invalid: private", repos: { "acme/canvas": CANVAS }, at: "" } }), "acme/canvas")).toEqual({
      state: "failed",
      words: "The index can’t read that repo. It must be public. Strut says: private",
    });
    // Another package's answer says nothing of this one.
    expect(listingState(line({ asked: { status: "pending", reason: "host", repos: { "acme/tools": TOOLS }, at: "" } }), "acme/canvas")).toEqual({ state: "none" });
    expect(listingState(line({ requests: undefined }), "acme/canvas")).toEqual({ state: "by-hand" });
  });

  it("says why a request waits in words, and an unknown reason as it came", () => {
    expect(waitWords("takeover")).toBe("Another key holds the name.");
    expect(waitWords("something new")).toBe("something new");
    expect(waitWords(undefined)).toBeUndefined();
  });
});

describe("what List on and Take off ask", () => {
  it("adds the repo to the row as it stands, keeping its words, and what a waiting request adds", () => {
    expect(listAsk(line(), "acme/canvas", CANVAS, BASE)).toEqual({ index: "index-stakwork-ai", base: BASE, repos: { "acme/canvas": CANVAS } });
    const listed = line({ listed: true, row: row({ "acme/tools": TOOLS }, { description: "Acme's tools", url: "https://acme.example.com" }) });
    expect(listAsk(listed, "acme/canvas", CANVAS, BASE)).toEqual({ index: "index-stakwork-ai", base: BASE, description: "Acme's tools", url: "https://acme.example.com", repos: { "acme/tools": TOOLS, "acme/canvas": CANVAS } });
    const waiting = line({ asked: { status: "pending", reason: "host", repos: { "acme/tools": TOOLS }, at: "" } });
    expect(listAsk(waiting, "acme/canvas", CANVAS, BASE).repos).toEqual({ "acme/tools": TOOLS, "acme/canvas": CANVAS });
    // A row another key holds lends nothing.
    expect(listAsk(line({ heldBy: "other", row: row({ "acme/x": TOOLS }) }), "acme/canvas", CANVAS, BASE).repos).toEqual({ "acme/canvas": CANVAS });
  });

  it("asks for the row without the package, or takes it off when nothing else would keep it there", () => {
    const both = line({ listed: true, row: row({ "acme/tools": TOOLS, "acme/canvas": CANVAS }, { description: "Acme's tools" }) });
    expect(takeOffAsk(both, "acme/canvas", BASE, 0)).toEqual({ index: "index-stakwork-ai", base: BASE, description: "Acme's tools", repos: { "acme/tools": TOOLS } });
    const one = line({ listed: true, row: row({ "acme/canvas": CANVAS }) });
    expect(takeOffAsk(one, "acme/canvas", BASE, 0)).toEqual({ remove: true });
    // A row that shows public packages, or the public view, keeps them.
    expect(takeOffAsk(one, "acme/canvas", BASE, 1)).toEqual({ index: "index-stakwork-ai", base: BASE, repos: {} });
    expect(takeOffAsk({ ...one, live: { url: BASE } }, "acme/canvas", BASE, 0)).toEqual({ index: "index-stakwork-ai", base: BASE, repos: {}, live: true });
    // A request that waits: withdrawn when it was this one's alone.
    const waiting = line({ asked: { status: "pending", reason: "host", repos: { "acme/canvas": CANVAS }, at: "" } });
    expect(takeOffAsk(waiting, "acme/canvas", BASE, 1)).toEqual({ remove: true });
  });
});
