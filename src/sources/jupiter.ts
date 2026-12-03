// Jupiter (Solana's swap aggregator) quotes: what a trade of a given size
// would really fill at, across every Solana DEX route.

import { fetchJson } from "../http.ts";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDC_DECIMALS = 6;
const QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";

interface JupQuote {
  inAmount: string;
  outAmount: string;
  priceImpactPct: string;
  routePlan: { swapInfo: { label?: string }; percent: number }[];
}

export interface SizedQuote {
  side: "buy" | "sell";
  usdSize: number;
  tokenAmount: number;
  /** USD per token actually paid (buy) or received (sell). */
  effectivePrice: number;
  priceImpactPct: number;
  route: string[];
}

/**
 * Quote buying `usd` of the token with USDC, or selling roughly `usd` worth of
 * the token for USDC (`refPrice` sizes the sell).
 */
export async function sizedQuote(opts: {
  mint: string;
  decimals: number;
  side: "buy" | "sell";
  usd: number;
  refPrice: number;
}): Promise<SizedQuote> {
  const { mint, decimals, side, usd, refPrice } = opts;
  const inputMint = side === "buy" ? USDC_MINT : mint;
  const outputMint = side === "buy" ? mint : USDC_MINT;
  const amountIn =
    side === "buy"
      ? BigInt(Math.round(usd * 10 ** USDC_DECIMALS))
      : BigInt(Math.round((usd / refPrice) * 10 ** decimals));
  if (amountIn <= 0n) throw new Error("Trade size too small");

  const q = new URLSearchParams({
    inputMint,
    outputMint,
    amount: amountIn.toString(),
    slippageBps: "50",
    swapMode: "ExactIn",
  });
  const res = await fetchJson<JupQuote>(`${QUOTE_URL}?${q}`, { ttl: 15, retries: 1 });
  return toSizedQuote(res, side, decimals);
}

export function toSizedQuote(res: JupQuote, side: "buy" | "sell", decimals: number): SizedQuote {
  const inAmt = Number(res.inAmount);
  const outAmt = Number(res.outAmount);
  const usdc = (side === "buy" ? inAmt : outAmt) / 10 ** USDC_DECIMALS;
  const tokens = (side === "buy" ? outAmt : inAmt) / 10 ** decimals;
  if (!(tokens > 0) || !(usdc > 0)) throw new Error("No liquidity for this trade size");
  const labels = res.routePlan.map((r) => r.swapInfo.label ?? "unknown");
  return {
    side,
    usdSize: usdc,
    tokenAmount: tokens,
    effectivePrice: usdc / tokens,
    priceImpactPct: Number(res.priceImpactPct) * 100,
    route: [...new Set(labels)],
  };
}
