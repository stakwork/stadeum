import { describe, expect, it } from "vitest";

import { domainDns, recordFor, type Lookup } from "./domain-dns";

/** DNS as a table: each name's A records and CNAME; anything else is not found. */
function fakeDns(table: Record<string, { a?: string[]; cname?: string }>): Lookup {
  const missing = () => Promise.reject(Object.assign(new Error("not found"), { code: "ENOTFOUND" }));
  const a = (name: string): string[] | undefined => table[name]?.a ?? (table[name]?.cname ? a(table[name]!.cname!) : undefined);
  return {
    resolve4: (name) => (a(name) ? Promise.resolve(a(name)!) : missing()),
    resolveCname: (name) => (table[name]?.cname ? Promise.resolve([table[name]!.cname!]) : missing()),
  };
}

describe("recordFor", () => {
  it("is a CNAME to the box's name for a subdomain, however deep", () => {
    expect(recordFor("books.example.com", "acme.stadeum.ai", ["203.0.113.7"])).toEqual({ type: "CNAME", name: "books", value: "acme.stadeum.ai" });
    expect(recordFor("a.b.example.co.uk", "acme.stadeum.ai", [])).toEqual({ type: "CNAME", name: "a.b", value: "acme.stadeum.ai" });
  });

  it("is an A record with the box's address for a registered domain itself, which can't be a CNAME", () => {
    expect(recordFor("example.com", "acme.stadeum.ai", ["203.0.113.7"])).toEqual({ type: "A", name: "@", value: "203.0.113.7" });
    expect(recordFor("example.co.uk", "acme.stadeum.ai", ["203.0.113.7"])).toEqual({ type: "A", name: "@", value: "203.0.113.7" });
    expect(recordFor("example.com", "acme.stadeum.ai", [])).toEqual({ type: "A", name: "@", value: "the IP address of acme.stadeum.ai" });
  });
});

describe("domainDns", () => {
  const box = { "acme.stadeum.ai": { a: ["203.0.113.7"] } };

  it("says a domain points here by its CNAME or by the box's address", async () => {
    const dns = fakeDns({
      ...box,
      "books.example.com": { cname: "acme.stadeum.ai." },
      "example.com": { a: ["203.0.113.7"] },
      "shop.example.com": { cname: "strut.acme.stadeum.ai" },
      "strut.acme.stadeum.ai": { a: ["203.0.113.7"] },
    });
    expect(await domainDns(["books.example.com", "example.com", "shop.example.com"], "https://acme.stadeum.ai", dns)).toEqual([
      { domain: "books.example.com", record: { type: "CNAME", name: "books", value: "acme.stadeum.ai" }, here: true },
      { domain: "example.com", record: { type: "A", name: "@", value: "203.0.113.7" }, here: true },
      { domain: "shop.example.com", record: { type: "CNAME", name: "shop", value: "acme.stadeum.ai" }, here: true },
    ]);
  });

  it("says not yet for a name that is missing or points elsewhere (a proxy in front included)", async () => {
    const dns = fakeDns({ ...box, "example.com": { a: ["104.16.0.1"] } });
    const out = await domainDns(["books.example.com", "example.com"], "https://acme.stadeum.ai", dns);
    expect(out.map((d) => d.here)).toEqual([false, false]);
  });

  it("asks nothing for no domains", async () => {
    const dns: Lookup = { resolve4: () => Promise.reject(new Error("asked")), resolveCname: () => Promise.reject(new Error("asked")) };
    expect(await domainDns([], "https://acme.stadeum.ai", dns)).toEqual([]);
  });
});
