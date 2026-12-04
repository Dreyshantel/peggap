// CoinGecko API: tokenized-stock market list, Solana mints, and onchain
// (DEX) data for Solana: batched token prices, pools and pool OHLCV.

import type { Config } from "../config.ts";
import { readFileSync } from "node:fs";
import { fetchJson } from "../http.ts";

/**
 * Bundled snapshot of xStock Solana mints from CoinGecko's /coins/list.
 * Mint addresses never change, so this keeps the board working if the (large,
 * heavily rate-limited) list endpoint is unavailable; live data is merged on top.
 */
function loadMintSnapshot(): Map<string, string> {
  try {
    const raw = readFileSync(new URL("../../data/xstock-mints.json", import.meta.url), "utf8");
    return new Map(Object.entries((JSON.parse(raw) as { mints: Record<string, string> }).mints));
  } catch {
    return new Map();
  }
}

/** CoinGecko category that holds the Backed xStocks tokenized equities. */
export const XSTOCKS_CATEGORY = "xstocks-ecosystem";

export interface MarketCoin {
  id: string;
  symbol: string;
  name: string;
  image: string;
  current_price: number | null;
  market_cap: number | null;
  total_volume: number | null;
  price_change_percentage_24h: number | null;
  last_updated: string | null;
}

export interface OnchainPrice {
  priceUsd: number;
  reserveUsd: number | null;
  volume24hUsd: number | null;
}

export interface Pool {
  address: string;
  name: string;
  dex: string;
  priceUsd: number | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  /** Whether our token is the pool's base token (price fields refer to base). */
  tokenIsBase: boolean;
}

export interface TokenInfo {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  imageUrl: string | null;
}

export class CoinGecko {
  private readonly snapshot = loadMintSnapshot();
  private liveMints: { at: number; map: Map<string, string> } | null = null;
  private listRetryAt = 0;

  constructor(private readonly cfg: Config["coingecko"]) {}

  get plan() {
    return this.cfg.plan;
  }

  private rest<T>(path: string, ttl: number) {
    return fetchJson<T>(`${this.cfg.restBase}${path}`, { headers: this.cfg.headers, ttl });
  }

  private onchain<T>(path: string, ttl: number, retries = 2) {
    return fetchJson<T>(`${this.cfg.onchainBase}${path}`, { headers: this.cfg.headers, ttl, retries });
  }

  /** Tokenized stocks ranked by 24h volume (CoinGecko aggregated prices). */
  async tokenizedStocks(limit: number): Promise<MarketCoin[]> {
    const q = new URLSearchParams({
      vs_currency: "usd",
      category: XSTOCKS_CATEGORY,
      order: "volume_desc",
      per_page: String(Math.min(250, limit)),
      page: "1",
      price_change_percentage: "24h",
    });
    return this.rest<MarketCoin[]>(`/coins/markets?${q}`, 60);
  }

  /**
   * CoinGecko coin id -> Solana mint for tokenized stocks: the bundled snapshot
   * plus CoinGecko's live list (refreshed every 12h). If the live list fails,
   * the snapshot is used and the list is not retried for 30 minutes.
   */
  async solanaMints(): Promise<Map<string, string>> {
    const fresh = this.liveMints && Date.now() - this.liveMints.at < 12 * 3600_000;
    if (!fresh && Date.now() >= this.listRetryAt) {
      try {
        const list = await fetchJson<{ id: string; platforms?: Record<string, string | null> }[]>(
          `${this.cfg.restBase}/coins/list?include_platform=true`,
          { headers: this.cfg.headers, ttl: 0, retries: 0, timeoutMs: 20_000 },
        );
        const map = new Map<string, string>();
        for (const c of list) {
          const mint = c.platforms?.solana;
          if (mint && c.id.includes("xstock")) map.set(c.id, mint);
        }
        this.liveMints = { at: Date.now(), map };
      } catch {
        this.listRetryAt = Date.now() + 30 * 60_000;
      }
    }
    if (!this.liveMints) return this.snapshot;
    return new Map([...this.snapshot, ...this.liveMints.map]);
  }

  /** Solana onchain USD price, total pool reserve and 24h volume per mint. */
  async solanaPrices(mints: string[]): Promise<Map<string, OnchainPrice>> {
    const out = new Map<string, OnchainPrice>();
    // Endpoint accepts up to 30 addresses per call on most plans.
    for (let i = 0; i < mints.length; i += 30) {
      const chunk = mints.slice(i, i + 30);
      const res = await this.onchain<{
        data: {
          attributes: {
            token_prices: Record<string, string | null>;
            total_reserve_in_usd?: Record<string, string | null>;
            h24_volume_usd?: Record<string, string | null>;
          };
        };
      }>(
        `/simple/networks/solana/token_price/${chunk.join(",")}?include_total_reserve_in_usd=true&include_24hr_vol=true`,
        30,
      );
      const a = res.data.attributes;
      for (const mint of chunk) {
        const price = num(pick(a.token_prices, mint));
        if (price === null) continue;
        out.set(mint, {
          priceUsd: price,
          reserveUsd: num(pick(a.total_reserve_in_usd, mint)),
          volume24hUsd: num(pick(a.h24_volume_usd, mint)),
        });
      }
    }
    return out;
  }

  async tokenInfo(mint: string): Promise<TokenInfo> {
    const res = await this.onchain<{
      data: { attributes: { address: string; symbol: string; name: string; decimals: number; image_url: string | null } };
    }>(`/networks/solana/tokens/${mint}`, 24 * 3600, 1);
    const a = res.data.attributes;
    return { address: a.address, symbol: a.symbol, name: a.name, decimals: a.decimals, imageUrl: a.image_url };
  }

  /** Top Solana pools that trade this token, with price in terms of our token. */
  async pools(mint: string): Promise<Pool[]> {
    const res = await this.onchain<{
      data: {
        attributes: {
          address: string;
          name: string;
          base_token_price_usd: string | null;
          quote_token_price_usd: string | null;
          reserve_in_usd: string | null;
          volume_usd?: { h24?: string | null };
        };
        relationships: {
          base_token: { data: { id: string } };
          dex: { data: { id: string } };
        };
      }[];
    }>(`/networks/solana/tokens/${mint}/pools?page=1`, 60, 1);
    return res.data.map((p) => {
      const tokenIsBase = p.relationships.base_token.data.id === `solana_${mint}`;
      return {
        address: p.attributes.address,
        name: p.attributes.name,
        dex: p.relationships.dex.data.id,
        priceUsd: num(tokenIsBase ? p.attributes.base_token_price_usd : p.attributes.quote_token_price_usd),
        reserveUsd: num(p.attributes.reserve_in_usd),
        volume24hUsd: num(p.attributes.volume_usd?.h24),
        tokenIsBase,
      };
    });
  }

  /**
   * CoinGecko aggregated price history (hourly for 2-90 days), returned in the
   * same candle shape as poolHourly: [startSeconds, 0, 0, 0, price, 0].
   */
  async marketChartHourly(coinId: string, days: number): Promise<number[][]> {
    const res = await this.rest<{ prices: [number, number][] }>(
      `/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=usd&days=${days}`,
      300,
    );
    return res.prices.map(([ms, price]) => [Math.floor(ms / 1000) - 3600, 0, 0, 0, price, 0]);
  }

  /** Hourly candles [unixSeconds, open, high, low, close, volume] priced in our token, oldest first. */
  async poolHourly(pool: string, mint: string, hours: number): Promise<number[][]> {
    const q = new URLSearchParams({ aggregate: "1", limit: String(hours), currency: "usd", token: mint });
    const res = await this.onchain<{ data: { attributes: { ohlcv_list: number[][] } } }>(
      `/networks/solana/pools/${pool}/ohlcv/hour?${q}`,
      300,
      1,
    );
    return [...res.data.attributes.ohlcv_list].sort((a, b) => a[0]! - b[0]!);
  }
}

function pick(rec: Record<string, string | null> | undefined, key: string) {
  if (!rec) return null;
  // Some responses lowercase addresses; Solana mints are case sensitive, so try exact first.
  return rec[key] ?? rec[key.toLowerCase()] ?? null;
}

export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
