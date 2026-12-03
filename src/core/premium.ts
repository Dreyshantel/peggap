// Premium/discount of a tokenized stock against its real share price, and
// the risk flags that say how far that number can be trusted.

import type { Session } from "./market.ts";

export const THRESHOLDS = {
  /** |premium| at or above this, with the market open, is worth a look. */
  widePremiumPct: 1,
  /** |premium| at or above this is extreme: either unreliable or very costly. */
  extremePremiumPct: 5,
  /** |premium| above this almost always means a wrong mapping or a corporate action. */
  mismatchPct: 20,
  /** Total Solana pool reserve below this: big trades move the price a lot. */
  thinLiquidityUsd: 100_000,
  /** Below this: watch. */
  shallowLiquidityUsd: 500_000,
  /** Stock quote older than this during an open session is stale. */
  staleQuoteSec: 15 * 60,
  /** Token price older than this is stale. */
  staleTokenSec: 30 * 60,
  /** Spread between Solana pools above this means venues disagree. */
  poolDivergencePct: 1,
} as const;

export type FlagLevel = "info" | "warn" | "high";
export type Risk = "ok" | "watch" | "high";

export interface Flag {
  code:
    | "NO_REFERENCE"
    | "REFERENCE_MISMATCH"
    | "MARKET_CLOSED"
    | "EXTENDED_HOURS"
    | "THIN_LIQUIDITY"
    | "SHALLOW_LIQUIDITY"
    | "STALE_QUOTE"
    | "STALE_TOKEN"
    | "WIDE_PREMIUM"
    | "POOL_DIVERGENCE";
  level: FlagLevel;
  label: string;
  detail: string;
}

export interface PremiumInput {
  tokenPrice: number;
  reserveUsd: number | null;
  tokenUpdatedSec: number | null;
  reference:
    | {
        price: number;
        time: number;
        regularPrice: number;
        session: Session;
      }
    | { missing: string };
  nowSec: number;
}

export interface PremiumResult {
  /** Price the token is compared against, or null when there is no fair reference. */
  referencePrice: number | null;
  referenceKind: "live" | "extended" | "last-close" | null;
  /** (token / reference - 1) * 100, or null when not meaningful. */
  premiumPct: number | null;
  flags: Flag[];
  risk: Risk;
}

export function premiumPct(token: number, reference: number): number {
  return (token / reference - 1) * 100;
}

export function evaluate(input: PremiumInput): PremiumResult {
  const flags: Flag[] = [];
  const { tokenPrice, reserveUsd, nowSec } = input;

  liquidityFlags(reserveUsd, flags);
  if (input.tokenUpdatedSec !== null && nowSec - input.tokenUpdatedSec > THRESHOLDS.staleTokenSec) {
    flags.push({
      code: "STALE_TOKEN",
      level: "warn",
      label: "Stale token price",
      detail: `Token price last updated ${minutes(nowSec - input.tokenUpdatedSec)} ago.`,
    });
  }

  const ref = input.reference;
  if ("missing" in ref) {
    flags.push({ code: "NO_REFERENCE", level: "info", label: "No reference price", detail: ref.missing });
    return { referencePrice: null, referenceKind: null, premiumPct: null, flags: bySeverity(flags), risk: riskOf(flags) };
  }

  let referencePrice: number;
  let referenceKind: PremiumResult["referenceKind"];
  if (ref.session === "open") {
    referencePrice = ref.price;
    referenceKind = "live";
  } else if (ref.session === "pre" || ref.session === "post") {
    referencePrice = ref.price;
    referenceKind = "extended";
    flags.push({
      code: "EXTENDED_HOURS",
      level: "info",
      label: ref.session === "pre" ? "Pre-market" : "After hours",
      detail: "Compared with thin extended-hours trading; premiums here are less reliable than in the regular session.",
    });
  } else {
    referencePrice = ref.regularPrice;
    referenceKind = "last-close";
    flags.push({
      code: "MARKET_CLOSED",
      level: "info",
      label: "Market closed",
      detail:
        "The token trades 24/7 but the stock does not. The gap to the last close is the market's guess about the next open, not a mispricing.",
    });
  }

  const pct = premiumPct(tokenPrice, referencePrice);
  if (Math.abs(pct) > THRESHOLDS.mismatchPct) {
    flags.push({
      code: "REFERENCE_MISMATCH",
      level: "high",
      label: "Reference mismatch",
      detail: `Token and stock differ by ${pct.toFixed(1)}%. This usually means a split, a corporate action or a wrong mapping, so no premium is shown.`,
    });
    return { referencePrice, referenceKind, premiumPct: null, flags: bySeverity(flags), risk: riskOf(flags) };
  }

  if (ref.session === "open" && nowSec - ref.time > THRESHOLDS.staleQuoteSec) {
    flags.push({
      code: "STALE_QUOTE",
      level: "warn",
      label: "Stale stock quote",
      detail: `Stock price is ${minutes(nowSec - ref.time)} old.`,
    });
  }

  if (ref.session === "open" && Math.abs(pct) >= THRESHOLDS.widePremiumPct) {
    const extreme = Math.abs(pct) >= THRESHOLDS.extremePremiumPct;
    flags.push({
      code: "WIDE_PREMIUM",
      level: extreme ? "high" : "warn",
      label: `${extreme ? "Extreme" : "Wide"} ${pct > 0 ? "premium" : "discount"}`,
      detail: `Token is ${Math.abs(pct).toFixed(2)}% ${pct > 0 ? "above" : "below"} the live share price while the market is open.`,
    });
  }

  return { referencePrice, referenceKind, premiumPct: pct, flags: bySeverity(flags), risk: riskOf(flags) };
}

const LEVEL_RANK: Record<FlagLevel, number> = { high: 0, warn: 1, info: 2 };
/** Most severe first (stable). */
export function bySeverity(flags: Flag[]): Flag[] {
  return [...flags].sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level]);
}

function liquidityFlags(reserveUsd: number | null, flags: Flag[]) {
  if (reserveUsd === null) return;
  if (reserveUsd < THRESHOLDS.thinLiquidityUsd) {
    flags.push({
      code: "THIN_LIQUIDITY",
      level: "high",
      label: "Thin liquidity",
      detail: `Only ${usd(reserveUsd)} in Solana pools. Trades of a few thousand dollars move the price.`,
    });
  } else if (reserveUsd < THRESHOLDS.shallowLiquidityUsd) {
    flags.push({
      code: "SHALLOW_LIQUIDITY",
      level: "warn",
      label: "Shallow liquidity",
      detail: `${usd(reserveUsd)} in Solana pools. Check the price at your trade size.`,
    });
  }
}

/** Quote assets whose pools price a token directly (not via a meme coin). */
const MAJOR_QUOTE = /(^|\s)(USDC|USDT|SOL|WSOL|PYUSD|USD1|USDG)(\s|$)/i;

export function isMajorPair(name: string): boolean {
  return name.split("/").some((side) => MAJOR_QUOTE.test(side.trim()));
}

/**
 * Largest gap between pool prices, as % of the lowest. Only pools paired with
 * USD stablecoins or SOL and holding at least $10k count.
 */
export function poolSpreadPct(pools: { name: string; priceUsd: number | null; reserveUsd: number | null }[]): number | null {
  const prices = pools
    .filter((p) => p.priceUsd !== null && (p.reserveUsd ?? 0) >= 10_000 && isMajorPair(p.name))
    .map((p) => p.priceUsd!);
  if (prices.length < 2) return null;
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  return (hi / lo - 1) * 100;
}

export function poolDivergenceFlag(spreadPct: number | null): Flag | null {
  if (spreadPct === null || spreadPct < THRESHOLDS.poolDivergencePct) return null;
  return {
    code: "POOL_DIVERGENCE",
    level: "warn",
    label: "Pools disagree",
    detail: `Solana pools quote prices up to ${spreadPct.toFixed(2)}% apart. Route through an aggregator.`,
  };
}

export function riskOf(flags: Flag[]): Risk {
  if (flags.some((f) => f.level === "high")) return "high";
  if (flags.some((f) => f.level === "warn")) return "watch";
  return "ok";
}

function minutes(sec: number) {
  const m = Math.round(sec / 60);
  return m >= 120 ? `${Math.round(m / 60)}h` : `${m} min`;
}

function usd(n: number) {
  return n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : `$${Math.round(n / 1000)}k`;
}
