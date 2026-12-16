import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const syncRolesToStrut = vi.fn<() => Promise<boolean>>();
const namePublisher = vi.fn<() => Promise<boolean>>();
const recheckGivenFederation = vi.fn<() => Promise<boolean>>();

vi.mock("@/lib/members", () => ({ syncRolesToStrut }));
vi.mock("@/lib/publisher-name", () => ({ namePublisher }));
vi.mock("@/lib/models/apply", () => ({ allowProviderModels: vi.fn(), applyModels: vi.fn(async () => undefined) }));
vi.mock("@/lib/models/providers", () => ({ applyGivenProviders: vi.fn(async () => undefined), recheckGivenFederation }));
vi.mock("@/lib/mothership/gateway-settings", () => ({ ensureGatewayLogRetention: vi.fn(async () => undefined) }));
vi.mock("@/lib/mothership/grant-key", () => ({ sweepGrantKeys: vi.fn(async () => undefined) }));
vi.mock("@/lib/mothership/renew", () => ({ renewAllDelegations: vi.fn(async () => undefined) }));
vi.mock("@/lib/ops/store", () => ({ applyGivenBackup: vi.fn(async () => undefined) }));
vi.mock("@/lib/spend/limits", () => ({ applyLimits: vi.fn(async () => undefined) }));
vi.mock("@/lib/stadeums", () => ({ renewLinks: vi.fn(async () => undefined) }));

const savedRenewal = process.env.STADEUM_RENEWAL;

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  delete process.env.STADEUM_RENEWAL;
  syncRolesToStrut.mockReset().mockResolvedValue(true);
  namePublisher.mockReset().mockResolvedValue(true);
  recheckGivenFederation.mockReset().mockResolvedValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  if (savedRenewal === undefined) delete process.env.STADEUM_RENEWAL;
  else process.env.STADEUM_RENEWAL = savedRenewal;
});

describe("upkeep admin role reconciliation", () => {
  it("runs a minute after boot, retries minute-by-minute until settled, then reconciles every six hours", async () => {
    syncRolesToStrut.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);

    await import("./instrumentation-node");
    expect(syncRolesToStrut).not.toHaveBeenCalled();

    // 1 minute after boot: initial tick runs, Strut isn't up yet (returns false).
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncRolesToStrut).toHaveBeenCalledTimes(1);

    // 1 minute later: first startup recheck still returns false.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncRolesToStrut).toHaveBeenCalledTimes(2);

    // 1 minute later: second startup recheck settles (returns true).
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncRolesToStrut).toHaveBeenCalledTimes(3);

    // Subsequent minutes do not recheck again once settled.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(syncRolesToStrut).toHaveBeenCalledTimes(3);

    // 6-hour periodic tick reconciles again.
    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000);
    expect(syncRolesToStrut).toHaveBeenCalledTimes(4);
  });

  it("skips startup recheck when the initial tick already settled, and still reconciles every six hours", async () => {
    syncRolesToStrut.mockResolvedValue(true);

    await import("./instrumentation-node");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncRolesToStrut).toHaveBeenCalledTimes(1);

    // No extra startup recheck at 2..5 minutes.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(syncRolesToStrut).toHaveBeenCalledTimes(1);

    // Reconciles at the 6-hour interval.
    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000);
    expect(syncRolesToStrut).toHaveBeenCalledTimes(2);
  });

  it("does nothing when STADEUM_RENEWAL=0", async () => {
    process.env.STADEUM_RENEWAL = "0";
    await import("./instrumentation-node");
    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000);
    expect(syncRolesToStrut).not.toHaveBeenCalled();
  });
});
