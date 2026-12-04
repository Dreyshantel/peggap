import { afterEach, describe, expect, it, vi } from "vitest";
import { parseFinnhub, Stocks } from "../src/sources/stocks.ts";

afterEach(() => vi.unstubAllGlobals());

const yahooBody = (price: number) => ({
  chart: {
    result: [
      {
        meta: { currency: "USD", regularMarketPrice: price, regularMarketTime: 1_800_000_000, chartPreviousClose: price },
        timestamp: [],
        indicators: { quote: [{ close: [] }] },
      },
    ],
  },
});

function stubFetch(handler: (url: string) => { status: number; body: unknown }) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      const { status, body } = handler(url);
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

describe("parseFinnhub", () => {
  it("maps a quote and rejects unknown symbols", () => {
    const q = parseFinnhub("TSLA", { c: 425.1, pc: 420, t: 1_800_000_000 });
    expect(q).toMatchObject({ price: 425.1, regularPrice: 425.1, previousClose: 420, hasExtended: false, source: "finnhub" });
    expect(() => parseFinnhub("NOPE", { c: 0, pc: 0, t: 0 })).toThrow();
  });
});

describe("Stocks failover", () => {
  it("uses Yahoo when it works", async () => {
    stubFetch(() => ({ status: 200, body: yahooBody(100) }));
    const s = new Stocks("key");
    const q = await s.quote("AAA1");
    expect(q.source).toBe("yahoo");
    expect(s.activeSource()).toBe("yahoo");
  });

  it("switches to Finnhub when Yahoo is blocked, and stays there", async () => {
    const calls = stubFetch((url) =>
      url.includes("yahoo") ? { status: 403, body: { error: "blocked" } } : { status: 200, body: { c: 50, pc: 49, t: 1_800_000_000 } },
    );
    const s = new Stocks("key");
    const q = await s.quote("BBB2");
    expect(q.source).toBe("finnhub");
    expect(s.activeSource()).toBe("finnhub");
    expect(s.status.yahoo.lastError).toContain("403");

    const before = calls.filter((u) => u.includes("yahoo")).length;
    await s.quote("CCC3");
    expect(calls.filter((u) => u.includes("yahoo")).length).toBe(before); // breaker open: Yahoo skipped
    expect(await s.hourly("CCC3")).toEqual([]);
  });

  it("converts share-class tickers for Finnhub", async () => {
    const calls = stubFetch((url) =>
      url.includes("yahoo") ? { status: 500, body: {} } : { status: 200, body: { c: 500, pc: 499, t: 1_800_000_000 } },
    );
    await new Stocks("key").quote("BRK-B");
    expect(calls.some((u) => u.includes("symbol=BRK.B"))).toBe(true);
  });

  it("throws when Yahoo fails and there is no backup", async () => {
    stubFetch(() => ({ status: 403, body: {} }));
    await expect(new Stocks(undefined).quote("DDD4")).rejects.toThrow();
  });
});
