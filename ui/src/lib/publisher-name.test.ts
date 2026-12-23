import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { startFakeStack, type FakeStack } from "@/test/fake-stack";

import { givenPublisherName, namePublisher } from "./publisher-name";

describe("the publisher name a box is given", () => {
  it("is the first part of its address", () => {
    expect(givenPublisherName("https://peel.stadeum.ai")).toBe("peel");
    expect(givenPublisherName("https://openlaw-1.stadeum.ai/")).toBe("openlaw-1");
    expect(givenPublisherName("http://stadeum.localhost")).toBe("stadeum");
  });

  it("is made to fit strut's rule: a letter first, at most 64 characters", () => {
    expect(givenPublisherName("https://3m.stadeum.ai")).toBe("m");
    expect(givenPublisherName("https://Acme.example.com")).toBe("acme");
    expect(givenPublisherName(`https://${"a".repeat(70)}.example.com`)).toBe("a".repeat(64));
  });

  it("is none for an address no one named", () => {
    expect(givenPublisherName("http://localhost:3000")).toBeUndefined();
    expect(givenPublisherName("http://10.0.0.4:3000")).toBeUndefined();
    expect(givenPublisherName("http://[::1]:3000")).toBeUndefined();
    expect(givenPublisherName("https://42.example.com")).toBeUndefined();
    expect(givenPublisherName("not an address")).toBeUndefined();
  });
});

describe("naming the box in strut", () => {
  let fake: FakeStack;
  const saved = { ...process.env };
  const calls = () => fake.state.requests.filter((r) => r.endsWith("/strut/publisher"));

  beforeAll(async () => {
    fake = await startFakeStack({ token: "publisher-name-test-token" });
  });
  afterAll(async () => {
    await fake.close();
  });
  beforeEach(() => {
    Object.assign(process.env, { SHARED_API_TOKEN: fake.token, STRUT_URL: fake.strutUrl, AUTH_URL: "https://peel.stadeum.ai" });
    Object.assign(fake.state, { publisher: null, requests: [] });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  it("names a new box by its own name, strut minting the key first", async () => {
    expect(await namePublisher()).toBe(true);
    expect(fake.state.publisher).toMatchObject({ name: "peel", key: expect.any(String) });
    expect(calls()).toEqual(["GET /strut/publisher", "PUT /strut/publisher"]);
  });

  it("names a box set up before, which has a key and no name, keeping its key", async () => {
    fake.state.publisher = { key: "k".repeat(52), publicChannels: [], membersPush: "review" };
    expect(await namePublisher()).toBe(true);
    expect(fake.state.publisher).toEqual({ key: "k".repeat(52), name: "peel", publicChannels: [], membersPush: "review" });
  });

  it("never renames a box that has a name", async () => {
    fake.state.publisher = { key: "k".repeat(52), name: "acme", publicChannels: [] };
    expect(await namePublisher()).toBe(true);
    expect(await namePublisher("https://other.stadeum.ai")).toBe(true);
    expect(fake.state.publisher.name).toBe("acme");
    expect(calls()).toEqual(["GET /strut/publisher", "GET /strut/publisher"]);
  });

  it("asks strut nothing when the box has no name to give", async () => {
    expect(await namePublisher("http://localhost:3000")).toBe(true);
    expect(calls()).toEqual([]);
    expect(fake.state.publisher).toBeNull();
  });

  it("throws while strut doesn't answer, for upkeep to try again", async () => {
    process.env.STRUT_URL = "http://127.0.0.1:9";
    await expect(namePublisher()).rejects.toThrow();
    process.env.STRUT_URL = fake.strutUrl;
    expect(await namePublisher()).toBe(true);
    expect(fake.state.publisher?.name).toBe("peel");
  });
});
