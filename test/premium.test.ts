import { describe, expect, it } from "vitest";
import { evaluate, poolDivergenceFlag, poolSpreadPct, premiumPct, THRESHOLDS } from "../src/core/premium.ts";

const now = 1_800_000_000;
const live = (price: number, extra: Partial<{ time: number; session: "open" | "pre" | "post" | "closed" }> = {}) => ({
  price,
  time: extra.time ?? now - 30,
  regularPrice: price,
  session: extra.session ?? ("open" as const),
});
const codes = (r: ReturnType<typeof evaluate>) => r.flags.map((f) => f.code);

describe("premiumPct", () => {
  it("is positive when the token is above the stock", () => {
    expect(premiumPct(101, 100)).toBeCloseTo(1, 10);
    expect(premiumPct(99, 100)).toBeCloseTo(-1, 10);
  });
});

describe("evaluate", () => {
  it("reports a clean premium with deep liquidity in an open market", () => {
    const r = evaluate({ tokenPrice: 100.2, reserveUsd: 2e6, tokenUpdatedSec: null, reference: live(100), nowSec: now });
    expect(r.premiumPct).toBeCloseTo(0.2, 6);
    expect(r.referenceKind).toBe("live");
    expect(r.flags).toEqual([]);
    expect(r.risk).toBe("ok");
  });

  it("treats a gap of 5% or more as high risk and lists it first", () => {
    const r = evaluate({ tokenPrice: 106, reserveUsd: 300_000, tokenUpdatedSec: null, reference: live(100), nowSec: now });
    expect(r.flags[0]!.code).toBe("WIDE_PREMIUM");
    expect(r.flags[0]!.label).toBe("Extreme premium");
    expect(r.risk).toBe("high");
  });

  it("flags a wide premium only while the market is open", () => {
    const open = evaluate({ tokenPrice: 102, reserveUsd: 2e6, tokenUpdatedSec: null, reference: live(100), nowSec: now });
    expect(codes(open)).toContain("WIDE_PREMIUM");
    expect(open.risk).toBe("watch");

    const closed = evaluate({
      tokenPrice: 102,
      reserveUsd: 2e6,
      tokenUpdatedSec: null,
      reference: live(100, { session: "closed" }),
      nowSec: now,
    });
    expect(codes(closed)).toEqual(["MARKET_CLOSED"]);
    expect(closed.referenceKind).toBe("last-close");
    expect(closed.risk).toBe("ok");
  });

  it("uses the last close, not an extended-hours trade, when the market is closed", () => {
    const r = evaluate({
      tokenPrice: 100,
      reserveUsd: 2e6,
      tokenUpdatedSec: null,
      reference: { price: 105, time: now - 60, regularPrice: 100, session: "closed" },
      nowSec: now,
    });
    expect(r.referencePrice).toBe(100);
    expect(r.premiumPct).toBeCloseTo(0, 10);
  });

  it("hides the premium on an implausible gap (split / wrong mapping)", () => {
    const r = evaluate({ tokenPrice: 590, reserveUsd: 2e6, tokenUpdatedSec: null, reference: live(59), nowSec: now });
    expect(r.premiumPct).toBeNull();
    expect(codes(r)).toContain("REFERENCE_MISMATCH");
    expect(r.risk).toBe("high");
  });

  it("grades liquidity", () => {
    const thin = evaluate({ tokenPrice: 100, reserveUsd: 5_000, tokenUpdatedSec: null, reference: live(100), nowSec: now });
    expect(codes(thin)).toContain("THIN_LIQUIDITY");
    expect(thin.risk).toBe("high");
    const shallow = evaluate({ tokenPrice: 100, reserveUsd: 300_000, tokenUpdatedSec: null, reference: live(100), nowSec: now });
    expect(codes(shallow)).toContain("SHALLOW_LIQUIDITY");
    expect(shallow.risk).toBe("watch");
  });

  it("flags a stale stock quote during the session", () => {
    const r = evaluate({
      tokenPrice: 100,
      reserveUsd: 2e6,
      tokenUpdatedSec: null,
      reference: live(100, { time: now - THRESHOLDS.staleQuoteSec - 60 }),
      nowSec: now,
    });
    expect(codes(r)).toContain("STALE_QUOTE");
  });

  it("returns no premium when there is no reference", () => {
    const r = evaluate({ tokenPrice: 100, reserveUsd: 2e6, tokenUpdatedSec: null, reference: { missing: "pre-IPO" }, nowSec: now });
    expect(r.premiumPct).toBeNull();
    expect(codes(r)).toEqual(["NO_REFERENCE"]);
  });
});

describe("pool spread", () => {
  it("ignores dust pools and flags real disagreement", () => {
    const spread = poolSpreadPct([
      { name: "TSLAx / USDC", priceUsd: 100, reserveUsd: 1e6 },
      { name: "TSLAx / SOL", priceUsd: 101.5, reserveUsd: 50_000 },
      { name: "TSLAx / USDC", priceUsd: 150, reserveUsd: 500 },
      { name: "MEME / TSLAx", priceUsd: 120, reserveUsd: 80_000 },
    ]);
    expect(spread).toBeCloseTo(1.5, 6);
    expect(poolDivergenceFlag(spread)?.code).toBe("POOL_DIVERGENCE");
    expect(poolDivergenceFlag(0.2)).toBeNull();
    expect(poolSpreadPct([{ name: "TSLAx / USDC", priceUsd: 100, reserveUsd: 1e6 }])).toBeNull();
  });
});
