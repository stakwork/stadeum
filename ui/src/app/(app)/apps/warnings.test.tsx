import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { StrutAppWarning } from "@/lib/strut/client";
import { WarningList, WarningsPopover, warningKindLabel, warningSummary } from "./warnings";

const sample: StrutAppWarning = {
  kind: "fanout",
  version: "v18",
  type: "graph/graph-get",
  window: "10s",
  peak: 84,
  distinct: 42,
  times: 3,
  firstAt: "2026-12-19T06:00:00.000Z",
  lastAt: "2026-12-19T07:10:00.000Z",
  message: "graph/graph-get called 84 times in 10 s from one page, with 42 different configs — a loop that makes one call per item",
  fix: "Gather what the view needs in one call instead of one per item.",
  example: '{"ref_id":"abc-123"}',
  error: "timeout after 10000ms",
};

describe("warning labels and summary", () => {
  it("maps known warning kinds to plain-English labels and falls back for unknown kinds", () => {
    expect(warningKindLabel("fanout")).toBe("One call per item");
    expect(warningKindLabel("repeat")).toBe("Polling too fast");
    expect(warningKindLabel("volume")).toBe("Too many calls");
    expect(warningKindLabel("bytes")).toBe("Too much data");
    expect(warningKindLabel("failing")).toBe("Failing in a loop");
    expect(warningKindLabel("custom-kind")).toBe("custom-kind");
  });

  it("summarises one or multiple warnings cleanly", () => {
    expect(warningSummary([])).toBe("");
    expect(warningSummary([sample])).toBe("One call per item");
    expect(warningSummary([sample, { ...sample, kind: "repeat" }])).toBe("One call per item, +1 more");
  });
});

describe("WarningList", () => {
  it("renders kind label, step type, version, message, fix, error and example", () => {
    const html = renderToStaticMarkup(<WarningList warnings={[sample]} />);
    expect(html).toContain("One call per item");
    expect(html).toContain("graph/graph-get");
    expect(html).toContain("v18");
    expect(html).toContain("3 times");
    expect(html).toContain(sample.message);
    expect(html).toContain(sample.fix);
    expect(html).toContain("Last error");
    expect(html).toContain("timeout after 10000ms");
    expect(html).toContain("Example call");
    expect(html).toContain("abc-123");
  });
});

describe("WarningsPopover", () => {
  it("renders an interactive button with the count and kind summary", () => {
    const html = renderToStaticMarkup(
      <WarningsPopover title="Knowledge" count={1} warnings={[sample]} detailsHref="/apps/strut%2Fknowledge/versions#warnings" />,
    );
    expect(html).toContain("<button");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("1 warning");
    expect(html).toContain("One call per item");
  });
});
