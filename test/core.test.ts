import { describe, expect, it } from "vitest";
import { mapTicker } from "../src/core/tickers.ts";
import { sessionAt } from "../src/core/market.ts";
import { alignPremium, summarize } from "../src/core/history.ts";
import { toSizedQuote } from "../src/sources/jupiter.ts";
import { displaySymbol, median } from "../src/service.ts";
import { isSolanaAddress } from "../src/sources/solana.ts";

describe("mapTicker", () => {
  it("strips the trailing x", () => {
    expect(mapTicker("tesla-xstock", "tslax")).toEqual({ ok: true, ticker: "TSLA" });
    expect(mapTicker("berkshire-hathaway-xstock", "brk.bx")).toEqual({ ok: true, ticker: "BRK-B" });
  });
  it("refuses pre-IPO and foreign listings", () => {
    expect(mapTicker("spacex-xstocks", "spcxx").ok).toBe(false);
    expect(mapTicker("sk-hynix-xstock", "skhyx").ok).toBe(false);
  });
});

describe("sessionAt", () => {
  const periods = {
    pre: { start: 100, end: 200 },
    regular: { start: 200, end: 300 },
    post: { start: 300, end: 400 },
  };
  it("classifies the time of day", () => {
    expect(sessionAt(periods, 150)).toBe("pre");
    expect(sessionAt(periods, 200)).toBe("open");
    expect(sessionAt(periods, 350)).toBe("post");
    expect(sessionAt(periods, 450)).toBe("closed");
    expect(sessionAt(null, 0)).toBe("closed"); // weekend or holiday
  });
});

describe("alignPremium", () => {
  it("matches each stock bar to the nearest token candle", () => {
    const H = 3600;
    // Token candles every hour on the hour; stock bars start at :30.
    const candles = [0, 1, 2, 3, 4].map((h) => [h * H, 0, 0, 0, 100 + h, 0]);
    const bars = [
      { time: 1.5 * H, close: 102 }, // closes 2.5h -> candle closing at 3h (price 102)
      { time: 2.5 * H, close: 100 }, // closes 3.5h -> tie between 3h and 4h, takes the later one (103)
      { time: 50 * H, close: 100 }, // far outside any candle
    ];
    const pts = alignPremium(candles, bars);
    expect(pts).toHaveLength(2);
    expect(pts[0]!.premiumPct).toBeCloseTo(0, 10);
    expect(pts[1]!.token).toBe(103);
    expect(summarize(pts)?.points).toBe(2);
    expect(summarize([])).toBeNull();
  });
});

describe("toSizedQuote", () => {
  it("computes the fill price for buys and sells", () => {
    const buy = toSizedQuote(
      { inAmount: "10000000000", outAmount: "2348511168", otherAmountThreshold: "2336768613", priceImpactPct: "0.001", routePlan: [{ swapInfo: { label: "Raydium CLMM" }, percent: 100 }] },
      "buy",
      8,
    );
    expect(buy.usdSize).toBe(10_000);
    expect(buy.tokenAmount).toBeCloseTo(23.48511168, 8);
    expect(buy.effectivePrice).toBeCloseTo(425.8, 1);
    expect(buy.priceImpactPct).toBeCloseTo(0.1, 6);
    expect(buy.minimumReceived).toBeCloseTo(23.36768613, 8);

    const sell = toSizedQuote(
      { inAmount: "100000000", outAmount: "420000000", otherAmountThreshold: "417900000", priceImpactPct: "0", routePlan: [] },
      "sell",
      8,
    );
    expect(sell.effectivePrice).toBeCloseTo(420, 6);
    expect(sell.minimumReceived).toBeCloseTo(417.9, 6);
  });
  it("throws when nothing fills", () => {
    expect(() => toSizedQuote({ inAmount: "1", outAmount: "0", otherAmountThreshold: "0", priceImpactPct: "0", routePlan: [] }, "buy", 8)).toThrow();
  });
});

describe("helpers", () => {
  it("formats symbols and medians", () => {
    expect(displaySymbol("tslax")).toBe("TSLAx");
    expect(displaySymbol("brk.bx")).toBe("BRK.Bx");
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });
  it("validates Solana addresses", () => {
    expect(isSolanaAddress("XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB")).toBe(true);
    expect(isSolanaAddress("0xabc")).toBe(false);
  });
});
