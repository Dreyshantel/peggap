// US equity session at a moment in time, from the exchange's trading periods.

import type { TradingPeriods } from "../sources/stocks.ts";

export type Session = "open" | "pre" | "post" | "closed" | "unknown";

export function sessionAt(periods: TradingPeriods | null, nowSec: number): Session {
  if (!periods) return "unknown";
  const { pre, regular, post } = periods;
  if (nowSec >= regular.start && nowSec < regular.end) return "open";
  if (nowSec >= pre.start && nowSec < pre.end) return "pre";
  if (nowSec >= post.start && nowSec < post.end) return "post";
  return "closed";
}

export const SESSION_LABEL: Record<Session, string> = {
  open: "Market open",
  pre: "Pre-market",
  post: "After hours",
  closed: "Market closed",
  unknown: "Session unknown",
};
