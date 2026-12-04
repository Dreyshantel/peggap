// US equity session (NYSE/Nasdaq) at a moment in time, from our own
// calendar: no dependency on any price provider.

import type { TradingPeriods } from "../sources/stocks.ts";

export type Session = "open" | "pre" | "post" | "closed" | "unknown";

export const SESSION_LABEL: Record<Session, string> = {
  open: "Market open",
  pre: "Pre-market",
  post: "After hours",
  closed: "Market closed",
  unknown: "Session unknown",
};

/** Full-day NYSE closures (YYYY-MM-DD, New York date). */
export const HOLIDAYS = new Set([
  // 2026
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
  "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  // 2027
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31",
  "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
]);

/** Days the regular session closes at 13:00 New York time. */
export const EARLY_CLOSES = new Set(["2026-11-27", "2026-12-24", "2027-11-26"]);

const NY = "America/New_York";

/** New York calendar date and UTC offset (minutes) at a moment. */
export function nyDate(sec: number): { date: string; weekday: number; offsetMin: number } {
  const d = new Date(sec * 1000);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: NY,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    timeZoneName: "longOffset",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  // "GMT-05:00" or "GMT-04:00"
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(get("timeZoneName"));
  const offsetMin = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  return { date, weekday, offsetMin };
}

/** Unix seconds for hh:mm New York time on the New York date that contains `sec`. */
function nyTime(sec: number, hh: number, mm: number): number {
  const { date, offsetMin } = nyDate(sec);
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, mo - 1, d, hh, mm) / 1000 - offsetMin * 60;
}

/** Trading periods for the New York day containing `sec`, or null on weekends and holidays. */
export function usTradingPeriods(sec: number): TradingPeriods | null {
  const { date, weekday } = nyDate(sec);
  if (weekday === 0 || weekday === 6 || HOLIDAYS.has(date)) return null;
  const early = EARLY_CLOSES.has(date);
  return {
    pre: { start: nyTime(sec, 4, 0), end: nyTime(sec, 9, 30) },
    regular: { start: nyTime(sec, 9, 30), end: nyTime(sec, early ? 13 : 16, 0) },
    post: { start: nyTime(sec, early ? 13 : 16, 0), end: nyTime(sec, early ? 17 : 20, 0) },
  };
}

export function sessionAt(periods: TradingPeriods | null, nowSec: number): Session {
  if (!periods) return "closed";
  const { pre, regular, post } = periods;
  if (nowSec >= regular.start && nowSec < regular.end) return "open";
  if (nowSec >= pre.start && nowSec < pre.end) return "pre";
  if (nowSec >= post.start && nowSec < post.end) return "post";
  return "closed";
}

/** The US equity session right now. */
export function usSession(nowSec: number): Session {
  return sessionAt(usTradingPeriods(nowSec), nowSec);
}
