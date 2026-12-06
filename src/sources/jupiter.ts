// Jupiter (Solana's swap aggregator): what a trade of a given size would
// really fill at across every Solana DEX route, and the unsigned swap
// transaction for a user's wallet to sign. PegGap never holds keys or funds.

import { fetchJson } from "../http.ts";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDC_DECIMALS = 6;
const QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const SWAP_URL = "https://lite-api.jup.ag/swap/v1/swap";
/** Maximum slippage for quotes and swaps: 0.5%. */
export const SLIPPAGE_BPS = 50;

/** Jupiter's quote response. Kept whole: the swap endpoint needs it back unchanged. */
export interface JupQuote {
  inAmount: string;
  outAmount: string;
  /** Minimum output after slippage (ExactIn). */
  otherAmountThreshold: string;
  priceImpactPct: string;
  routePlan: { swapInfo: { label?: string }; percent: number }[];
  [key: string]: unknown;
}

export interface SizedQuote {
  side: "buy" | "sell";
  usdSize: number;
  tokenAmount: number;
  /** USD per token actually paid (buy) or received (sell). */
  effectivePrice: number;
  priceImpactPct: number;
  route: string[];
  /** Least the user receives after slippage: tokens (buy) or USDC (sell). */
  minimumReceived: number;
}

export interface QuoteRequest {
  mint: string;
  decimals: number;
  side: "buy" | "sell";
  usd: number;
  refPrice: number;
}

/** Input amount in base units: USDC for a buy, tokens (sized by `refPrice`) for a sell. */
export function amountIn({ decimals, side, usd, refPrice }: QuoteRequest): bigint {
  const n =
    side === "buy" ? BigInt(Math.round(usd * 10 ** USDC_DECIMALS)) : BigInt(Math.round((usd / refPrice) * 10 ** decimals));
  if (n <= 0n) throw new Error("Trade size too small");
  return n;
}

/** Raw Jupiter quote. `fresh` skips the cache, for a quote about to be executed. */
export async function rawQuote(req: QuoteRequest, fresh = false): Promise<JupQuote> {
  const q = new URLSearchParams({
    inputMint: req.side === "buy" ? USDC_MINT : req.mint,
    outputMint: req.side === "buy" ? req.mint : USDC_MINT,
    amount: amountIn(req).toString(),
    slippageBps: String(SLIPPAGE_BPS),
    swapMode: "ExactIn",
  });
  return fetchJson<JupQuote>(`${QUOTE_URL}?${q}`, { ttl: fresh ? 0 : 15, retries: 1 });
}

/** Quote buying `usd` of the token with USDC, or selling about `usd` worth of it for USDC. */
export async function sizedQuote(req: QuoteRequest): Promise<SizedQuote> {
  return toSizedQuote(await rawQuote(req), req.side, req.decimals);
}

export function toSizedQuote(res: JupQuote, side: "buy" | "sell", decimals: number): SizedQuote {
  const inAmt = Number(res.inAmount);
  const outAmt = Number(res.outAmount);
  const usdc = (side === "buy" ? inAmt : outAmt) / 10 ** USDC_DECIMALS;
  const tokens = (side === "buy" ? outAmt : inAmt) / 10 ** decimals;
  if (!(tokens > 0) || !(usdc > 0)) throw new Error("No liquidity for this trade size");
  const labels = res.routePlan.map((r) => r.swapInfo.label ?? "unknown");
  const minOut = Number(res.otherAmountThreshold ?? res.outAmount);
  return {
    side,
    usdSize: usdc,
    tokenAmount: tokens,
    effectivePrice: usdc / tokens,
    priceImpactPct: Number(res.priceImpactPct) * 100,
    route: [...new Set(labels)],
    minimumReceived: minOut / 10 ** (side === "buy" ? decimals : USDC_DECIMALS),
  };
}

export interface SwapTransaction {
  /** Unsigned versioned transaction, base64. */
  transaction: string;
  lastValidBlockHeight: number;
}

/** Ask Jupiter to build the unsigned swap transaction for `userPublicKey` to sign. */
export async function swapTransaction(quote: JupQuote, userPublicKey: string): Promise<SwapTransaction> {
  const res = await fetchJson<{ swapTransaction?: string; lastValidBlockHeight?: number; simulationError?: unknown }>(
    SWAP_URL,
    {
      method: "POST",
      ttl: 0,
      retries: 1,
      body: {
        quoteResponse: quote,
        userPublicKey,
        dynamicComputeUnitLimit: true,
        // Modest priority fee, capped at 0.001 SOL.
        prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 1_000_000, priorityLevel: "high" } },
      },
    },
  );
  if (!res.swapTransaction) throw new Error("Jupiter did not return a transaction");
  return { transaction: res.swapTransaction, lastValidBlockHeight: res.lastValidBlockHeight ?? 0 };
}
