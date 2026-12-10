import { afterEach, describe, expect, it, vi } from "vitest";
import { parseKeepAwake, startKeepAwake } from "../src/keepawake.ts";

const log = { info: vi.fn(), warn: vi.fn() };
afterEach(() => vi.useRealTimers());

describe("keep-awake", () => {
  it("only runs where Render gives a public URL, and honours off/never/dates", () => {
    expect(parseKeepAwake({}).url).toBeUndefined();
    expect(parseKeepAwake({ RENDER_EXTERNAL_URL: "https://x.onrender.com" })).toEqual({ url: "https://x.onrender.com", until: Date.parse("2026-12-23T23:59:59Z") });
    expect(parseKeepAwake({ RENDER_EXTERNAL_URL: "https://x", KEEP_AWAKE_UNTIL: "off" }).url).toBeUndefined();
    expect(parseKeepAwake({ RENDER_EXTERNAL_URL: "https://x", KEEP_AWAKE_UNTIL: "never" }).until).toBeNull();
    expect(parseKeepAwake({ RENDER_EXTERNAL_URL: "https://x", KEEP_AWAKE_UNTIL: "2027-01-05" }).until).toBe(Date.parse("2027-01-05"));
    expect(startKeepAwake({ url: undefined, until: null }, log)).toBeNull();
  });

  it("pings /api/health on a timer and stops after the end date", async () => {
    vi.useFakeTimers();
    let now = 1_000;
    const fetch = vi.fn(async (_url: string) => new Response("{}"));
    const stop = startKeepAwake({ url: "https://x.onrender.com/", until: 5_000 }, log, { fetch: fetch as unknown as typeof globalThis.fetch, now: () => now, every: 1_000 });
    expect(stop).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]![0]).toBe("https://x.onrender.com/api/health");
    now = 6_000;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(startKeepAwake({ url: "https://x", until: 5_000 }, log, { now: () => 6_000 })).toBeNull();
  });
});
