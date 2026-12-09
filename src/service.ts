// Puts the sources together into what the UI shows: the premium board,
// one asset's detail, a sized Jupiter quote, and a wallet's holdings.

import type { Config } from "./config.ts";
import { CoinGecko, type MarketCoin, type OnchainPrice, type Pool } from "./sources/coingecko.ts";
import { Stocks, type StockQuote } from "./sources/stocks.ts";
import { rawQuote, sizedQuote, swapTransaction, toSizedQuote, USDC_MINT, type SizedQuote } from "./sources/jupiter.ts";
import { signatureStatus, solBalance, UserFacingError, walletBalances } from "./sources/solana.ts";
import { HttpError, mapLimit } from "./http.ts";
import { mapTicker } from "./core/tickers.ts";
import { usSession, type Session } from "./core/market.ts";
import { bySeverity, evaluate, isMajorPair, poolDivergenceFlag, poolSpreadPct, premiumPct, riskOf, type Flag, type Risk } from "./core/premium.ts";
import { alignPremium, summarize, type HistoryPoint } from "./core/history.ts";

export interface BoardRow {
  id: string;
  symbol: string;
  name: string;
  image: string | null;
  mint: string;
  ticker: string | null;
  /** Solana onchain price (falls back to CoinGecko's aggregated price). */
  tokenPrice: number;
  priceSource: "solana" | "coingecko";
  aggregatePrice: number | null;
  referencePrice: number | null;
  referenceKind: "live" | "extended" | "last-close" | null;
  premiumPct: number | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  flags: Flag[];
  risk: Risk;
}

export interface Board {
  updatedAt: number;
  session: Session;
  dataPlan: string;
  stockSource: "yahoo" | "finnhub";
  rows: BoardRow[];
  summary: {
    tracked: number;
    withReference: number;
    medianAbsPremiumPct: number | null;
    /** Tokens with >= $500k Solana liquidity and a share price. */
    deepCount: number;
    wideCount: number;
    highRiskCount: number;
    totalReserveUsd: number;
  };
}

export class Service {
  private readonly cg: CoinGecko;
  private readonly stocks: Stocks;
  /** Last good board, served instantly while a newer one is built. */
  private current: Board | null = null;
  private building: Promise<Board> | null = null;
  private lastBuildError: string | null = null;
  /** Last successful Solana onchain prices, reused briefly if a refresh is rate limited. */
  private lastOnchain: { at: number; map: Map<string, OnchainPrice> } | null = null;

  constructor(private readonly cfg: Config) {
    this.cg = new CoinGecko(cfg.coingecko);
    this.stocks = new Stocks(cfg.finnhubApiKey);
  }

  /**
   * The board, stale-while-revalidate: a board under 30s old is returned as is;
   * an older one is returned at once while a refresh runs in the background.
   * Only a missing or very old (10 min) board makes the caller wait, and if
   * that refresh fails the last good board is still served (its updatedAt
   * shows its age) rather than an error.
   */
  async board(): Promise<Board> {
    const age = this.current ? Date.now() - this.current.updatedAt : Infinity;
    if (age < 30_000) return this.current!;
    if (age < 10 * 60_000) {
      this.refresh().catch(() => {});
      return this.current!;
    }
    try {
      return await this.refresh();
    } catch (err) {
      if (this.current) return this.current;
      throw err;
    }
  }

  private refresh(): Promise<Board> {
    if (!this.building) {
      this.building = this.buildBoard()
        .then((b) => {
          this.current = b;
          this.lastBuildError = null;
          return b;
        })
        .catch((err: unknown) => {
          this.lastBuildError = err instanceof Error ? err.message.slice(0, 200) : String(err);
          throw err;
        })
        .finally(() => {
          this.building = null;
        });
    }
    return this.building;
  }

  /** Build the board now and keep it fresh, so visitors never wait for a cold load. */
  warm(intervalMs = 45_000) {
    this.refresh().catch(() => {});
    const t = setInterval(() => this.refresh().catch(() => {}), intervalMs);
    t.unref();
    return () => clearInterval(t);
  }

  /**
   * Solana onchain prices for the board. If the call fails (usually a rate
   * limit), reuse prices under 15 minutes old. Failing that, keep serving the
   * last good board rather than replacing it with one built on aggregated
   * prices and no liquidity data; only the very first build falls back to that.
   */
  private async onchainPrices(mints: string[]): Promise<Map<string, OnchainPrice>> {
    try {
      const map = await this.cg.solanaPrices(mints);
      if (map.size) this.lastOnchain = { at: Date.now(), map };
      return map;
    } catch (err) {
      if (this.lastOnchain && Date.now() - this.lastOnchain.at < 15 * 60_000) return this.lastOnchain.map;
      if (this.current) throw err;
      return new Map();
    }
  }

  status() {
    const ageSec = this.current ? Math.round((Date.now() - this.current.updatedAt) / 1000) : null;
    return {
      ok: this.current !== null,
      coingeckoPlan: this.cg.plan,
      board: { rows: this.current?.rows.length ?? 0, ageSec, lastError: this.lastBuildError },
      stockPrices: {
        active: this.stocks.activeSource(),
        backupConfigured: this.stocks.hasBackup,
        yahoo: this.stocks.status.yahoo,
        finnhub: this.stocks.status.finnhub,
      },
      solanaRpc: new URL(this.cfg.solanaRpcUrl).host,
    };
  }

  private async buildBoard(): Promise<Board> {
    const [coins, mints] = await Promise.all([
      this.cg.tokenizedStocks(Math.min(250, this.cfg.boardSize * 2)),
      this.cg.solanaMints(),
    ]);
    const listed = coins
      .filter((c) => mints.has(c.id))
      .slice(0, this.cfg.boardSize)
      .map((c) => ({ coin: c, mint: mints.get(c.id)! }));

    const onchain = await this.onchainPrices(listed.map((l) => l.mint));
    const mappings = listed.map((l) => mapTicker(l.coin.id, l.coin.symbol));
    const quotes = await mapLimit(mappings, 6, (m) => (m.ok ? this.stocks.quote(m.ticker) : Promise.resolve(undefined)));

    const nowSec = Math.floor(Date.now() / 1000);
    const session = usSession(nowSec);
    const rows = listed.map((l, i) =>
      buildRow(l.coin, l.mint, onchain.get(l.mint), mappings[i]!, quotes[i], session, nowSec),
    );
    // Keep the board in volume order but drop tokens with no price at all.
    const priced = rows.filter((r): r is BoardRow => r !== null);

    const premiums = priced.map((r) => r.premiumPct).filter((p): p is number => p !== null);
    // The headline gap uses tokens deep enough to trade, so dust pools don't skew it.
    const deepPremiums = priced
      .filter((r) => (r.reserveUsd ?? 0) >= 500_000)
      .map((r) => r.premiumPct)
      .filter((p): p is number => p !== null);
    return {
      updatedAt: Date.now(),
      session,
      dataPlan: this.cg.plan,
      stockSource: this.stocks.activeSource(),
      rows: priced,
      summary: {
        tracked: priced.length,
        withReference: premiums.length,
        medianAbsPremiumPct: median(deepPremiums.map(Math.abs)),
        deepCount: deepPremiums.length,
        wideCount: priced.filter((r) => r.flags.some((f) => f.code === "WIDE_PREMIUM")).length,
        highRiskCount: priced.filter((r) => r.risk === "high").length,
        totalReserveUsd: priced.reduce((a, r) => a + (r.reserveUsd ?? 0), 0),
      },
    };
  }

  async row(id: string): Promise<BoardRow> {
    const board = await this.board();
    const row = board.rows.find((r) => r.id === id);
    if (!row) throw new NotFound(`Unknown asset "${id}"`);
    return row;
  }

  async detail(id: string) {
    const row = await this.row(id);
    // Share-price bars don't depend on the pool, so fetch them alongside.
    const barsP = row.ticker ? this.stocks.hourly(row.ticker, 7) : Promise.resolve([]);
    const [pools, info] = await Promise.all([
      this.cg.pools(row.mint).catch(() => [] as Pool[]),
      this.cg.tokenInfo(row.mint).catch(() => null),
    ]);
    pools.sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0));
    const spread = poolSpreadPct(pools);
    const divergence = poolDivergenceFlag(spread);
    const flags = bySeverity(divergence ? [...row.flags, divergence] : row.flags);

    let history: HistoryPoint[] = [];
    let tokenSeries: { time: number; price: number }[] = [];
    let historyError: string | null = null;
    let historySource: "solana-pool" | "coingecko-aggregate" | null = null;
    // Chart the deepest pool priced directly in USD stablecoins or SOL.
    const top = pools.find((p) => isMajorPair(p.name)) ?? pools[0];
    let candles: number[][] = [];
    if (top) {
      candles = await this.cg.poolHourly(top.address, row.mint, 168).catch((e: unknown) => {
        historyError = isRateLimit(e)
          ? "Solana pool history is rate limited on the keyless API; showing CoinGecko's aggregated price instead."
          : "Solana pool history is unavailable; showing CoinGecko's aggregated price instead.";
        return [] as number[][];
      });
      if (candles.length) historySource = "solana-pool";
    }
    if (!candles.length) {
      candles = await this.cg.marketChartHourly(row.id, 7).catch(() => [] as number[][]);
      if (candles.length) historySource = "coingecko-aggregate";
      else historyError = "Price history is unavailable right now.";
    }
    tokenSeries = candles.map((c) => ({ time: c[0]! + 3600, price: c[4]! }));
    if (row.ticker && candles.length) {
      const bars = await barsP;
      history = alignPremium(candles, bars);
    }

    return {
      ...row,
      flags,
      risk: riskOf(flags),
      decimals: info?.decimals ?? null,
      pools: pools.slice(0, 10),
      poolSpreadPct: spread,
      historyPool: top ? { address: top.address, name: top.name, dex: top.dex } : null,
      history,
      historyError: historySource === "solana-pool" ? null : historyError,
      historySource,
      historySummary: summarize(history),
      tokenSeries,
    };
  }

  async quote(id: string, side: "buy" | "sell", usd: number) {
    const row = await this.row(id);
    const info = await this.cg.tokenInfo(row.mint);
    const ref = comparableReference(row);
    const q: SizedQuote = await sizedQuote({
      mint: row.mint,
      decimals: info.decimals,
      side,
      usd,
      refPrice: ref ?? row.tokenPrice,
    });
    return {
      id: row.id,
      symbol: row.symbol,
      ...q,
      tokenPrice: row.tokenPrice,
      referencePrice: ref,
      referenceKind: ref === null ? null : row.referenceKind,
      /** Premium you actually pay (buy) or receive (sell) at this size vs the share price. */
      effectivePremiumPct: ref ? premiumPct(q.effectivePrice, ref) : null,
      /** Extra cost of size: effective price vs the quoted token price. */
      sizeCostPct: (side === "buy" ? 1 : -1) * premiumPct(q.effectivePrice, row.tokenPrice),
    };
  }

  /** Swap settings the page needs. */
  swapConfig() {
    return { enabled: this.cfg.swap.enabled, maxUsd: this.cfg.swap.maxUsd };
  }

  /**
   * Build an unsigned Jupiter swap transaction for `wallet` to sign in the
   * browser. Checks the size cap and the wallet's balances first so the user
   * gets a clear message instead of a failed transaction.
   */
  async swap(id: string, side: "buy" | "sell", usd: number, wallet: string) {
    const { enabled, maxUsd } = this.cfg.swap;
    if (!enabled) throw new UserFacingError("Swaps are turned off on this deployment.", 403);
    if (usd > maxUsd) throw new UserFacingError(`Swaps are capped at ${money(maxUsd)} on this demo.`, 400);

    const row = await this.row(id);
    const info = await this.cg.tokenInfo(row.mint);
    const ref = comparableReference(row);
    const refPrice = ref ?? row.tokenPrice;
    const req = { mint: row.mint, decimals: info.decimals, side, usd, refPrice };

    const [balances, sol] = await Promise.all([
      walletBalances(this.cfg.solanaRpcUrl, wallet, 0),
      solBalance(this.cfg.solanaRpcUrl, wallet),
    ]);
    if (side === "buy") {
      const usdc = balances.get(USDC_MINT) ?? 0;
      if (usdc < usd) {
        throw new UserFacingError(
          `This wallet has ${money(usdc)} USDC; a ${money(usd)} buy needs ${money(usd)}. Lower the size or add USDC.`,
          400,
        );
      }
    } else {
      const need = usd / refPrice;
      const have = balances.get(row.mint) ?? 0;
      if (have < need * 0.999) {
        throw new UserFacingError(
          `This wallet holds ${have.toFixed(4)} ${row.symbol} (about ${money(have * refPrice)}). Lower the size to sell.`,
          400,
        );
      }
    }
    if (sol < MIN_SOL_FOR_FEES) {
      throw new UserFacingError(
        `Keep at least ${MIN_SOL_FOR_FEES} SOL in the wallet for network fees and the token account (it has ${sol.toFixed(4)}).`,
        400,
      );
    }

    // A fresh quote: this one is about to be executed.
    const quote = await rawQuote(req, true);
    const sized = toSizedQuote(quote, side, info.decimals);
    const tx = await swapTransaction(quote, wallet);
    return {
      ...tx,
      id: row.id,
      symbol: row.symbol,
      ...sized,
      referencePrice: ref,
      referenceKind: ref === null ? null : row.referenceKind,
      effectivePremiumPct: ref ? premiumPct(sized.effectivePrice, ref) : null,
    };
  }

  txStatus(signature: string) {
    return signatureStatus(this.cfg.solanaRpcUrl, signature);
  }

  async wallet(owner: string) {
    const [balances, mints, board] = await Promise.all([
      walletBalances(this.cfg.solanaRpcUrl, owner),
      this.cg.solanaMints(),
      this.board(),
    ]);
    const xstockByMint = new Map<string, string>();
    for (const [id, mint] of mints) xstockByMint.set(mint, id);

    const held = [...balances.entries()].filter(([mint]) => xstockByMint.has(mint)).slice(0, 40);
    const boardByMint = new Map(board.rows.map((r) => [r.mint, r]));
    const missing = held.map(([m]) => m).filter((m) => !boardByMint.has(m));

    // Price holdings that are not on the board.
    const extra = new Map<string, BoardRow>();
    if (missing.length) {
      const prices = await this.cg.solanaPrices(missing).catch(() => new Map());
      const infos = await mapLimit(missing, 4, (m) => this.cg.tokenInfo(m));
      const nowSec = Math.floor(Date.now() / 1000);
      await mapLimit(missing, 4, async (mint) => {
        const info = infos[missing.indexOf(mint)];
        const id = xstockByMint.get(mint)!;
        const symbol = info?.symbol ?? id;
        const mapping = mapTicker(id, symbol);
        const q = mapping.ok ? await this.stocks.quote(mapping.ticker).catch(() => undefined) : undefined;
        const coin: MarketCoin = {
          id,
          symbol,
          name: info?.name ?? id,
          image: info?.imageUrl ?? "",
          current_price: null,
          market_cap: null,
          total_volume: null,
          price_change_percentage_24h: null,
          last_updated: null,
        };
        const row = buildRow(coin, mint, prices.get(mint), mapping, q, usSession(nowSec), nowSec);
        if (row) extra.set(mint, row);
      });
    }

    const holdings = held
      .map(([mint, amount]) => {
        const row = boardByMint.get(mint) ?? extra.get(mint);
        if (!row) return null;
        const value = amount * row.tokenPrice;
        const fairValue = row.referencePrice !== null && row.premiumPct !== null ? amount * row.referencePrice : null;
        return {
          id: row.id,
          symbol: row.symbol,
          name: row.name,
          image: row.image,
          amount,
          tokenPrice: row.tokenPrice,
          value,
          referencePrice: row.referencePrice,
          fairValue,
          gapUsd: fairValue !== null ? value - fairValue : null,
          premiumPct: row.premiumPct,
          risk: row.risk,
        };
      })
      .filter((h): h is NonNullable<typeof h> => h !== null)
      .sort((a, b) => b.value - a.value);

    const totalValue = holdings.reduce((a, h) => a + h.value, 0);
    const comparable = holdings.filter((h) => h.fairValue !== null);
    return {
      owner,
      holdings,
      totalValue,
      totalFairValue: comparable.reduce((a, h) => a + h.fairValue!, 0),
      totalGapUsd: comparable.reduce((a, h) => a + h.gapUsd!, 0),
      comparableValue: comparable.reduce((a, h) => a + h.value, 0),
    };
  }
}

export class NotFound extends Error {}

/** SOL to keep for fees and, on a first buy, the new token account's rent. */
export const MIN_SOL_FOR_FEES = 0.005;

function money(n: number) {
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function isRateLimit(e: unknown) {
  return e instanceof HttpError && e.status === 429;
}

function buildRow(
  coin: MarketCoin,
  mint: string,
  onchain: { priceUsd: number; reserveUsd: number | null; volume24hUsd: number | null } | undefined,
  mapping: ReturnType<typeof mapTicker>,
  quote: StockQuote | undefined,
  session: Session,
  nowSec: number,
): BoardRow | null {
  const tokenPrice = onchain?.priceUsd ?? coin.current_price;
  if (tokenPrice === null || tokenPrice === undefined || !(tokenPrice > 0)) return null;

  let reference: Parameters<typeof evaluate>[0]["reference"];
  if (!mapping.ok) reference = { missing: mapping.reason };
  else if (!quote) reference = { missing: `Share price for ${mapping.ticker} is unavailable right now.` };
  else if (quote.currency !== "USD")
    reference = { missing: `${mapping.ticker} is quoted in ${quote.currency}, not USD.` };
  else
    reference = {
      price: quote.price,
      time: quote.time,
      regularPrice: quote.regularPrice,
      // Without extended-hours data, pre/post market compares with the last close.
      session: (session === "pre" || session === "post") && !quote.hasExtended ? "closed" : session,
    };

  // Onchain prices are live; CoinGecko's aggregated price carries last_updated.
  const tokenUpdatedSec =
    !onchain && coin.last_updated ? Math.floor(Date.parse(coin.last_updated) / 1000) : null;
  const res = evaluate({
    tokenPrice,
    reserveUsd: onchain?.reserveUsd ?? null,
    tokenUpdatedSec,
    reference,
    nowSec,
  });

  return {
    id: coin.id,
    symbol: displaySymbol(coin.symbol),
    name: coin.name,
    image: coin.image || null,
    mint,
    ticker: mapping.ok ? mapping.ticker : null,
    tokenPrice,
    priceSource: onchain ? "solana" : "coingecko",
    aggregatePrice: coin.current_price,
    referencePrice: res.referencePrice,
    referenceKind: res.referenceKind,
    premiumPct: res.premiumPct,
    reserveUsd: onchain?.reserveUsd ?? null,
    volume24hUsd: onchain?.volume24hUsd ?? coin.total_volume,
    change24hPct: coin.price_change_percentage_24h,
    flags: res.flags,
    risk: res.risk,
  };
}

/** "tslax" -> "TSLAx" */
export function displaySymbol(s: string) {
  return /x$/i.test(s) ? s.slice(0, -1).toUpperCase() + "x" : s.toUpperCase();
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * The share price to compare a trade with, or null when the board could not
 * compare them (no listed share, or a reference mismatch such as a split the
 * token never followed). Using the share price then would show a fake premium
 * and size sells in the wrong number of tokens.
 */
export function comparableReference(row: { referencePrice: number | null; premiumPct: number | null }) {
  return row.referencePrice !== null && row.premiumPct !== null ? row.referencePrice : null;
}
