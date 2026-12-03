// Reference prices for the real-world stock behind each token.
// Source: Yahoo Finance chart endpoint (no key; prices can be delayed).

import { fetchJson } from "../http.ts";

export interface TradingPeriods {
  pre: { start: number; end: number };
  regular: { start: number; end: number };
  post: { start: number; end: number };
}

export interface StockQuote {
  ticker: string;
  currency: string;
  /** Latest trade, including pre/post market when available. */
  price: number;
  /** Unix seconds of that trade. */
  time: number;
  /** Last regular-session price (close when the market is shut). */
  regularPrice: number;
  regularTime: number;
  previousClose: number | null;
  periods: TradingPeriods | null;
}

export interface StockBar {
  time: number; // bar start, unix seconds
  close: number;
}

interface ChartResponse {
  chart: {
    result:
      | {
          meta: {
            currency: string;
            regularMarketPrice: number;
            regularMarketTime: number;
            chartPreviousClose?: number;
            previousClose?: number;
            currentTradingPeriod?: {
              pre: { start: number; end: number };
              regular: { start: number; end: number };
              post: { start: number; end: number };
            };
          };
          timestamp?: number[];
          indicators: { quote: { close: (number | null)[] }[] };
        }[]
      | null;
    error: unknown;
  };
}

const BASE = "https://query1.finance.yahoo.com/v8/finance/chart";

export async function stockQuote(ticker: string): Promise<StockQuote> {
  const q = new URLSearchParams({ interval: "1m", range: "1d", includePrePost: "true" });
  const res = await fetchJson<ChartResponse>(`${BASE}/${encodeURIComponent(ticker)}?${q}`, { ttl: 60 });
  const r = res.chart.result?.[0];
  if (!r) throw new Error(`No stock data for ${ticker}`);
  const m = r.meta;

  // Latest non-null 1-minute close (covers pre/post market).
  let price = m.regularMarketPrice;
  let time = m.regularMarketTime;
  const ts = r.timestamp ?? [];
  const closes = r.indicators.quote[0]?.close ?? [];
  for (let i = ts.length - 1; i >= 0; i--) {
    const c = closes[i];
    if (c != null && Number.isFinite(c)) {
      if (ts[i]! > time) {
        price = c;
        time = ts[i]!;
      }
      break;
    }
  }

  const p = m.currentTradingPeriod;
  return {
    ticker,
    currency: m.currency,
    price,
    time,
    regularPrice: m.regularMarketPrice,
    regularTime: m.regularMarketTime,
    previousClose: m.chartPreviousClose ?? m.previousClose ?? null,
    periods: p
      ? {
          pre: { start: p.pre.start, end: p.pre.end },
          regular: { start: p.regular.start, end: p.regular.end },
          post: { start: p.post.start, end: p.post.end },
        }
      : null,
  };
}

/** Hourly regular-session bars for the last `days` trading days, oldest first. */
export async function stockHourly(ticker: string, days = 5): Promise<StockBar[]> {
  const q = new URLSearchParams({ interval: "1h", range: `${days}d` });
  const res = await fetchJson<ChartResponse>(`${BASE}/${encodeURIComponent(ticker)}?${q}`, { ttl: 300 });
  const r = res.chart.result?.[0];
  if (!r) return [];
  const ts = r.timestamp ?? [];
  const closes = r.indicators.quote[0]?.close ?? [];
  const out: StockBar[] = [];
  ts.forEach((t, i) => {
    const c = closes[i];
    if (c != null && Number.isFinite(c)) out.push({ time: t, close: c });
  });
  return out;
}
