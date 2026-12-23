import { afterEach, describe, expect, it } from "vitest";

import { env, hostName } from "./env";

const saved = {
  STADEUM_ORG_NAME: process.env.STADEUM_ORG_NAME,
  AUTH_URL: process.env.AUTH_URL,
};

afterEach(() => {
  if (saved.STADEUM_ORG_NAME === undefined) delete process.env.STADEUM_ORG_NAME;
  else process.env.STADEUM_ORG_NAME = saved.STADEUM_ORG_NAME;
  if (saved.AUTH_URL === undefined) delete process.env.AUTH_URL;
  else process.env.AUTH_URL = saved.AUTH_URL;
});

describe("hostName", () => {
  it("extracts the first label of a hostname", () => {
    expect(hostName("https://peel.stakwork.ai")).toBe("peel");
    expect(hostName("https://infosec.stadeum.ai/apps")).toBe("infosec");
    expect(hostName("http://stadeum.localhost:3000")).toBe("stadeum");
  });

  it("returns undefined for IP addresses and invalid URLs", () => {
    expect(hostName("https://10.0.0.5")).toBeUndefined();
    expect(hostName("http://[::1]:3000")).toBeUndefined();
    expect(hostName("not a url")).toBeUndefined();
  });
});

describe("env.siteName", () => {
  it("uses STADEUM_ORG_NAME verbatim when set", () => {
    process.env.STADEUM_ORG_NAME = "Infosec";
    process.env.AUTH_URL = "https://other.stadeum.ai";
    expect(env.siteName()).toBe("Infosec");
  });

  it("falls back to the capitalized hostname from AUTH_URL", () => {
    delete process.env.STADEUM_ORG_NAME;
    process.env.AUTH_URL = "https://peel.stakwork.ai";
    expect(env.siteName()).toBe("Peel");

    process.env.AUTH_URL = "https://stakwork.stadeum.ai";
    expect(env.siteName()).toBe("Stakwork");
  });

  it("falls back to Stadeum for localhost, IP addresses, or unset AUTH_URL", () => {
    delete process.env.STADEUM_ORG_NAME;
    delete process.env.AUTH_URL;
    expect(env.siteName()).toBe("Stadeum");

    process.env.AUTH_URL = "http://localhost:3000";
    expect(env.siteName()).toBe("Stadeum");

    process.env.AUTH_URL = "https://10.0.0.5";
    expect(env.siteName()).toBe("Stadeum");
  });
});
