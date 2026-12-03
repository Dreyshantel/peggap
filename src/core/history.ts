// Line up hourly token candles (24/7) with hourly stock bars (market hours)
// to get a premium history.

import type { StockBar } from "../sources/stocks.ts";
import { premiumPct } from "./premium.ts";

export interface HistoryPoint {
  time: number; // unix seconds, close time of the stock bar
  token: number;
  stock: number;
  premiumPct: number;
}

const HOUR = 3600;
/** A token candle counts as "the same moment" if its close is within this of the stock bar's close. */
const MATCH_WINDOW = 40 * 60;

/**
 * @param candles token candles [start, open, high, low, close, volume], oldest first
 * @param bars stock bars, oldest first (bar start times)
 */
export function alignPremium(candles: number[][], bars: StockBar[]): HistoryPoint[] {
  if (!candles.length || !bars.length) return [];
  const closes = candles.map((c) => ({ closeTime: c[0]! + HOUR, price: c[4]! }));
  const out: HistoryPoint[] = [];
  let j = 0;
  for (const bar of bars) {
    const barClose = bar.time + HOUR;
    // Move j forward while the next candle is at least as close in time.
    while (
      j + 1 < closes.length &&
      Math.abs(closes[j + 1]!.closeTime - barClose) <= Math.abs(closes[j]!.closeTime - barClose)
    ) {
      j++;
    }
    const c = closes[j]!;
    if (Math.abs(c.closeTime - barClose) > MATCH_WINDOW) continue;
    if (!(c.price > 0) || !(bar.close > 0)) continue;
    out.push({ time: barClose, token: c.price, stock: bar.close, premiumPct: premiumPct(c.price, bar.close) });
  }
  return out;
}

export function summarize(points: HistoryPoint[]) {
  if (!points.length) return null;
  const p = points.map((x) => x.premiumPct);
  const mean = p.reduce((a, b) => a + b, 0) / p.length;
  const absMean = p.reduce((a, b) => a + Math.abs(b), 0) / p.length;
  return {
    points: p.length,
    meanPct: mean,
    meanAbsPct: absMean,
    minPct: Math.min(...p),
    maxPct: Math.max(...p),
  };
}
