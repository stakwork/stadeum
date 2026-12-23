import { describe, expect, it } from "vitest";

import type { PublicViewNeeds, PublicViewRecord } from "@/lib/strut/client";
import { andWords, domainProblem, ownNames, publicLink, setDomains, sharedWith, staysPublic, typedDomains, withNeeds, withoutApp } from "./public-view";

const empty = (): PublicViewRecord => ({ concepts: [], workflows: [], steps: [], types: [], apps: [], runnable: [] });

const needs: PublicViewNeeds = {
  app: { name: "bench", version: "v3", title: "Bench" },
  workflows: [
    { name: "score-wf", runs: true, checked: true, note: "its definition and versions, and every run, whole" },
    { name: "gone", runs: true, checked: false, note: "not a workflow on this strut server" },
  ],
  steps: [{ name: "bench/_shared-user", checked: true, note: "its schema, its source and the helpers it imports" }],
  reads: [
    { name: "bench/read", checked: true, note: "reads what this server keeps" },
    { name: "sheets/get-values", checked: true, note: "calls Google Sheets with this server's credentials" },
    { name: "bench/write", checked: false, note: "acts on the world" },
  ],
  concepts: [{ name: "Law", checked: true, note: "the root and every page under it (12), live" }],
};

describe("typedDomains (strut's web/src/public-view.ts)", () => {
  it("splits on commas or spaces, lowercases, keeps each once, and cuts a pasted address to its host", () => {
    expect(typedDomains("example.com")).toEqual(["example.com"]);
    expect(typedDomains(" Example.com,  www.example.com ")).toEqual(["example.com", "www.example.com"]);
    expect(typedDomains("https://example.com/path?x=1 example.com:443")).toEqual(["example.com"]);
    expect(typedDomains(" , ")).toEqual([]);
  });
});

describe("setDomains", () => {
  it("sets them on the one app; none takes the list away", () => {
    const start = { ...empty(), apps: [{ name: "a", reads: ["x/read"] }, { name: "b" }] };
    const rec = setDomains(start, "a", ["example.com", "www.example.com"]);
    expect(rec.apps).toEqual([{ name: "a", reads: ["x/read"], domains: ["example.com", "www.example.com"] }, { name: "b" }]);
    expect(setDomains(rec, "a", [])).toEqual(start);
  });
});

describe("domainProblem", () => {
  const rec = { ...empty(), apps: [{ name: "books" }, { name: "shop", domains: ["shop.example.com"] }] };
  const own = ownNames("https://acme.stadeum.ai");
  const titleOf = (n: string) => (n === "shop" ? "Shop" : n);

  it("takes host names no other app lists", () => {
    expect(domainProblem(["books.example.com"], "books", rec, own, titleOf)).toBeUndefined();
    expect(domainProblem([], "books", rec, own, titleOf)).toBeUndefined();
    expect(domainProblem(["shop.example.com"], "shop", rec, own, titleOf), "its own, again").toBeUndefined();
  });

  it("says why it can't take one", () => {
    expect(domainProblem(["books"], "books", rec, own, titleOf)).toBe("“books” isn’t a domain name.");
    expect(domainProblem(["strut.acme.stadeum.ai"], "books", rec, own, titleOf)).toBe("strut.acme.stadeum.ai is this Stadeum’s own address.");
    expect(domainProblem(["shop.example.com"], "books", rec, own, titleOf)).toBe("shop.example.com is already Shop’s domain.");
  });
});

describe("withNeeds (strut's src/public-view.ts)", () => {
  it("adds the app and the lines strut pre-checks, keeping every other field", () => {
    const start: PublicViewRecord = {
      ...empty(),
      workflows: [{ name: "score-wf" }, { name: "other", runs: true }],
      runnable: [{ kind: "workflow", name: "cve/scan", dailyCapUsd: 5 }],
      visitors: { signIn: ["lnurl"] },
    };
    expect(withNeeds(start, needs)).toEqual({
      concepts: ["Law"],
      workflows: [{ name: "score-wf", runs: true }, { name: "other", runs: true }],
      steps: ["bench/_shared-user"],
      types: [],
      apps: [{ name: "bench", reads: ["bench/read", "sheets/get-values"] }],
      runnable: [{ kind: "workflow", name: "cve/scan", dailyCapUsd: 5 }],
      visitors: { signIn: ["lnurl"] },
    });
  });

  it("only adds to an app that is there already", () => {
    const start = { ...empty(), apps: [{ name: "bench", reads: ["acme/y"], domains: ["bench.example.com"] }] };
    expect(withNeeds(start, needs).apps).toEqual([{ name: "bench", reads: ["acme/y", "bench/read", "sheets/get-values"], domains: ["bench.example.com"] }]);
  });
});

describe("withoutApp", () => {
  it("takes the app and its domains out, and leaves what it shared", () => {
    const rec = withNeeds(empty(), needs);
    const out = withoutApp(setDomains(rec, "bench", ["bench.example.com"]), "bench");
    expect(out.apps).toEqual([]);
    expect(out.workflows).toEqual([{ name: "score-wf", runs: true }]);
  });
});

describe("staysPublic", () => {
  it("names what the app shared that the record still shows, once the app is out", () => {
    const rec = withoutApp(withNeeds(empty(), needs), "bench");
    expect(staysPublic(rec, needs)).toEqual(["score-wf", "bench/_shared-user", "Law"]);
    expect(andWords(staysPublic(rec, needs))).toBe("score-wf, bench/_shared-user and Law");
    // Taken out by hand already: nothing to say.
    expect(staysPublic({ ...rec, workflows: [], steps: [], concepts: [] }, needs)).toEqual([]);
  });
});

describe("publicLink", () => {
  it("is the page alone, under strut's address", () => {
    expect(publicLink("https://strut.acme.stadeum.ai", "acme/books")).toBe("https://strut.acme.stadeum.ai/?app=acme%2Fbooks&solo=1&public=1");
  });
});

describe("sharedWith", () => {
  it("lists what strut adds, by kind, marking what anyone with the link reads whole", () => {
    expect(sharedWith(needs)).toEqual([
      { label: "Workflows", lines: [{ name: "score-wf", note: "its definition and versions, and every run, whole", warn: true }] },
      {
        label: "What the page reads",
        lines: [
          { name: "bench/read", note: "reads what this server keeps" },
          { name: "sheets/get-values", note: "calls Google Sheets with this server's credentials", warn: true },
        ],
      },
      { label: "Steps", lines: [{ name: "bench/_shared-user", note: "its schema, its source and the helpers it imports" }] },
      { label: "Concept pages", lines: [{ name: "Law", note: "the root and every page under it (12), live" }] },
    ]);
    expect(sharedWith({ workflows: [], steps: [], reads: [], concepts: [] })).toEqual([]);
  });
});
