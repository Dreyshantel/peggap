// Reference prices for the real-world stock behind each token.
//
// Primary: Yahoo Finance's public chart endpoint (no key, includes pre/post
// market). Backup: Finnhub (free key, regular session only). If Yahoo fails,
// quotes switch to Finnhub for a few minutes before Yahoo is tried again.

import { fetchJson } from "../http.ts";

export interface TradingPeriods {
  pre: { start: number; end: number };
  regular: { start: number; end: number };
  post: { start: number; end: number };
}

export interface StockQuote {
  ticker: string;
  currency: string;
  /** Latest trade (includes pre/post market when `hasExtended`). */
  price: number;
  /** Unix seconds of that trade. */
  time: number;
  /** Last regular-session price (the close when the market is shut). */
  regularPrice: number;
  regularTime: number;
  previousClose: number | null;
  /** Whether `price` can come from pre/post-market trading. */
  hasExtended: boolean;
  source: "yahoo" | "finnhub";
}

export interface StockBar {
  time: number; // bar start, unix seconds
  close: number;
}

interface SourceStatus {
  lastOkAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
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
          };
          timestamp?: number[];
          indicators: { quote: { close: (number | null)[] }[] };
        }[]
      | null;
  };
}

const YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart";
const FINNHUB = "https://finnhub.io/api/v1/quote";
/** How long to skip Yahoo after it fails, when a backup exists. */
const YAHOO_COOLDOWN_MS = 5 * 60_000;

export class Stocks {
  private yahooDownUntil = 0;
  readonly status = {
    yahoo: blank(),
    finnhub: blank(),
  };

  constructor(private readonly finnhubKey: string | undefined) {}

  get hasBackup() {
    return Boolean(this.finnhubKey);
  }

  async quote(ticker: string): Promise<StockQuote> {
    const useYahoo = !this.hasBackup || Date.now() >= this.yahooDownUntil;
    if (useYahoo) {
      try {
        const q = await yahooQuote(ticker);
        this.status.yahoo.lastOkAt = Date.now();
        return q;
      } catch (err) {
        this.fail(this.status.yahoo, err);
        if (!this.hasBackup) throw err;
        // A bad ticker fails everywhere; only trip the breaker on provider-wide errors.
        if (!isNoData(err)) this.yahooDownUntil = Date.now() + YAHOO_COOLDOWN_MS;
      }
    }
    try {
      const q = await finnhubQuote(ticker, this.finnhubKey!);
      this.status.finnhub.lastOkAt = Date.now();
      return q;
    } catch (err) {
      this.fail(this.status.finnhub, err);
      throw err;
    }
  }

  /** Hourly regular-session bars, oldest first. Yahoo only; empty if it is unavailable. */
  async hourly(ticker: string, days = 7): Promise<StockBar[]> {
    if (this.hasBackup && Date.now() < this.yahooDownUntil) return [];
    try {
      return await yahooHourly(ticker, days);
    } catch (err) {
      this.fail(this.status.yahoo, err);
      return [];
    }
  }

  /** Which source is serving quotes right now. */
  activeSource(): "yahoo" | "finnhub" {
    return this.hasBackup && Date.now() < this.yahooDownUntil ? "finnhub" : "yahoo";
  }

  private fail(s: SourceStatus, err: unknown) {
    s.lastErrorAt = Date.now();
    s.lastError = err instanceof Error ? err.message.slice(0, 160) : String(err);
  }
}

class NoDataError extends Error {}
const isNoData = (e: unknown) => e instanceof NoDataError;

function blank(): SourceStatus {
  return { lastOkAt: null, lastErrorAt: null, lastError: null };
}

export async function yahooQuote(ticker: string): Promise<StockQuote> {
  const q = new URLSearchParams({ interval: "1m", range: "1d", includePrePost: "true" });
  const res = await fetchJson<ChartResponse>(`${YAHOO}/${encodeURIComponent(ticker)}?${q}`, { ttl: 60, retries: 1 });
  const r = res.chart.result?.[0];
  if (!r) throw new NoDataError(`No stock data for ${ticker}`);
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
  return {
    ticker,
    currency: m.currency,
    price,
    time,
    regularPrice: m.regularMarketPrice,
    regularTime: m.regularMarketTime,
    previousClose: m.chartPreviousClose ?? m.previousClose ?? null,
    hasExtended: true,
    source: "yahoo",
  };
}

export async function yahooHourly(ticker: string, days: number): Promise<StockBar[]> {
  const q = new URLSearchParams({ interval: "1h", range: `${days}d` });
  const res = await fetchJson<ChartResponse>(`${YAHOO}/${encodeURIComponent(ticker)}?${q}`, { ttl: 300, retries: 1 });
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

interface FinnhubQuote {
  c: number; // current (last regular-session) price
  pc: number; // previous close
  t: number; // unix seconds of `c`
}

export async function finnhubQuote(ticker: string, key: string): Promise<StockQuote> {
  // Finnhub writes share classes with a dot (BRK.B); our tickers use Yahoo's dash.
  const symbol = ticker.replace(/-/g, ".");
  const res = await fetchJson<FinnhubQuote>(`${FINNHUB}?symbol=${encodeURIComponent(symbol)}`, {
    headers: { "X-Finnhub-Token": key },
    ttl: 60,
    retries: 1,
  });
  return parseFinnhub(ticker, res);
}

export function parseFinnhub(ticker: string, res: FinnhubQuote): StockQuote {
  if (!(res.c > 0) || !(res.t > 0)) throw new NoDataError(`No stock data for ${ticker}`);
  return {
    ticker,
    currency: "USD",
    price: res.c,
    time: res.t,
    regularPrice: res.c,
    regularTime: res.t,
    previousClose: res.pc > 0 ? res.pc : null,
    hasExtended: false,
    source: "finnhub",
  };
}
