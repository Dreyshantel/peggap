# PegGap

**Is your tokenized stock priced right?**

**Live app: [peggap.onrender.com](https://peggap.onrender.com)** · Data-source health: [/api/status](https://peggap.onrender.com/api/status)

> The free hosting sleeps when idle; the first visit after a quiet spell can take up to a minute.

Tokenized stocks (xStocks such as TSLAx, NVDAx and SPYx) trade on Solana 24/7, but their price can drift from the real share. PegGap shows, for every tokenized stock with Solana liquidity:

- the **premium or discount** of the Solana onchain price against the live share price,
- **how deep the Solana pools are**, and whether they agree with each other,
- what **your trade size would really fill at**, from a live Jupiter route, and the premium you would actually pay or receive, with a button to **execute that route from your own wallet**,
- **risk flags** that stop bad numbers from looking like opportunities (thin pools, stale quotes, market closed, or a gap too big to be real, such as a stock split the token never followed),
- **alerts** when a token's premium or discount crosses the level you set,
- for a connected wallet, how much of your holdings' value is premium over the real shares.

Built for the CoinGecko API × Superteam **Long Tail** Solana hackathon, *Trading & Financial Markets* track. All code in this repository was written from 3 December 2026.

![Premium board](docs/board.jpg)

![Asset detail: price at your size, 7-day history and Solana pools](docs/detail.jpg)

## Why it matters

A tokenized stock is only useful if it tracks the share. Buyers on Solana often pay a premium without noticing, especially:

- **at size**: a $50k TSLAx buy fills about 0.5% above the share price even when the headline price looks fair,
- **in thin pools**: many tokens hold under $100k of liquidity, so their "premium" is just a stale or easily moved price,
- **after corporate actions**: during development PegGap found NFLXx trading at about 10× NFLX, consistent with the token not following Netflix's 10-for-1 split. A naive tracker would show that as a +900% premium.

PegGap answers the trader's real question: *what will I pay at my size, compared with just buying the stock, and can I trust that number?*

## Features

| | |
|---|---|
| **Premium board** | 40 tokenized stocks ranked by volume: Solana price, share price (live, extended hours or last close), premium, liquidity, 24h volume, risk. Filter by deep liquidity, wide gap or high risk; sort any column; refreshes every 60s. |
| **Price at your size** | Buy or sell any USD amount. A live Jupiter quote across every Solana DEX gives the fill price, the premium you pay or receive against the share, the cost of size, and the route. |
| **Swap with wallet** | With a wallet connected, execute the quoted route: PegGap checks your USDC, token and SOL balances, builds an unsigned Jupiter transaction (0.5% slippage cap, size cap), and your wallet shows, signs and sends it. The page then tracks the transaction until it confirms. PegGap never holds keys or funds. |
| **Premium alerts** | Set a level on any token (for example ±1%). PegGap checks on every 60-second refresh and notifies you on the page (and with a browser notification when the tab is in the background) once each time the premium or discount crosses it. The alert re-arms when the gap falls back. Alerts live in your browser: no account needed. |
| **7-day history** | Hourly Solana pool candles against hourly share bars, aligned in time, with the average and range of the premium. |
| **Pool view** | Every Solana pool for the token, with price, liquidity and volume; the spread between USD- and SOL-paired pools is flagged when they disagree. |
| **Wallet** | Connect Phantom, Solflare or Backpack (or paste any address, read only) to see your tokenized stock holdings valued at Solana prices and at share prices. |
| **Risk flags** | Thin or shallow liquidity, wide or extreme premium, reference mismatch (split / corporate action), market closed, extended hours, stale quote, pools disagree, no public share (pre-IPO). |

## How CoinGecko API is used

CoinGecko data drives every number on the page:

| Endpoint | Used for |
|---|---|
| `GET /coins/markets?category=xstocks-ecosystem` | The tokenized-stock universe, ranked by 24h volume, with names, logos, 24h change and the aggregated price as a fallback. |
| `GET /coins/list?include_platform=true` | Each token's Solana mint address and recognising xStocks in a wallet (refreshed every 12h, merged over a bundled snapshot in `data/xstock-mints.json`). |
| `GET /onchain/simple/networks/solana/token_price/{mints}?include_total_reserve_in_usd=true&include_24hr_vol=true` | Solana onchain price, total pool liquidity and 24h volume for up to 30 tokens per call: the basis of the premium and the liquidity flags. |
| `GET /onchain/networks/solana/tokens/{mint}` | Token decimals (to size Jupiter quotes) and metadata for holdings not on the board. |
| `GET /onchain/networks/solana/tokens/{mint}/pools` | Pool list, per-pool prices, and the pool-divergence check. |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour?token={mint}` | 7 days of hourly candles for the premium history. |

Responses are cached briefly on the server (30s to 12h, depending on the endpoint), and concurrent requests share one upstream call, so the app stays within rate limits. Without a key, the app falls back to CoinGecko's public API and GeckoTerminal (CoinGecko's public onchain API), which have much lower rate limits.

## How Solana is used

- **Solana onchain data**: every token price, pool, liquidity figure and candle comes from Solana DEX pools (Raydium, Orca, Meteora and others) via CoinGecko's onchain API.
- **Jupiter routing**: trade-size quotes come from Jupiter's quote API, the main Solana swap router, so the "price at your size" is a real executable route across Solana liquidity.
- **Swaps signed by the user's wallet**: `POST /api/swap/:id` checks balances (`getTokenAccountsByOwner`, `getBalance`), gets a fresh Jupiter quote and asks Jupiter's swap API to build an unsigned versioned transaction for the user's public key. The browser decodes it with `@solana/web3.js` and the wallet signs and sends it (`signAndSendTransaction`). `GET /api/tx/:signature` follows it with `getSignatureStatuses` until it confirms or fails.
- **Wallet connection**: users connect a Solana wallet (Phantom, Solflare or Backpack); the server reads Token-2022 and SPL token accounts with `getTokenAccountsByOwner` over Solana RPC.

## Methodology

- **Premium** = Solana onchain price ÷ reference share price − 1.
- **Market session**: from PegGap's own NYSE calendar (New York time, daylight saving, 2026–27 holidays and early closes), so it never depends on a price provider.
- **Reference price**: the live share price in the regular session; the latest extended-hours trade before and after it (flagged as less reliable); and the **last close** when the market is shut. Off-hours gaps are labelled as the market's guess about the next open, not as mispricing.
- **Ticker mapping**: an xStock symbol minus its trailing `x` (TSLAx → TSLA, BRK.Bx → BRK-B). Pre-IPO tokens (SpaceX, Anthropic) and foreign-currency listings (SK hynix, AIA) get no premium.
- **Thresholds**: wide gap ≥1% with the market open (extreme ≥5%); a gap above 20% is a reference mismatch, so no premium is shown; thin liquidity under $100k; shallow under $500k; stale quote over 15 minutes in session; pools disagree when USD- and SOL-paired pools with at least $10k differ by ≥1%.
- **Cost of size** = Jupiter fill price against the Solana mid price.
- **Typical gap** (summary card) = median absolute premium of tokens with at least $500k of Solana liquidity.

All thresholds are in [`src/core/premium.ts`](src/core/premium.ts) and covered by tests.

## Run it

Requires Node 22 or later.

```bash
npm install
cp .env.example .env     # add COINGECKO_API_KEY (Analyst/Pro: COINGECKO_PLAN=pro, Demo: COINGECKO_PLAN=demo)
npm run dev              # http://localhost:3200
```

It also runs without a key, on the keyless public APIs, but history and pool data then hit rate limits quickly.

```bash
npm test                 # 44 unit tests: premium engine, flags, market calendar, failover, history, quotes, swaps, keep-awake
npm run typecheck
```

### Configuration

| Variable | Default | |
|---|---|---|
| `COINGECKO_API_KEY` | none | Your CoinGecko key. Never commit it. |
| `COINGECKO_PLAN` | `pro` | `pro` for Analyst and other paid plans (pro-api.coingecko.com); `demo` for a free Demo key. |
| `FINNHUB_API_KEY` | none | Free key from finnhub.io. Backup share prices if Yahoo Finance is unreachable (recommended for hosted deployments). |
| `SOLANA_RPC_URL` | public mainnet RPC | Used for wallet reads. The public RPC is rate limited; use a free Helius (or similar) URL for the live site. |
| `SWAP_ENABLED` | `true` | Show "Swap with wallet" and build swap transactions. |
| `SWAP_MAX_USD` | `1000` | Largest swap the app will build, in USD. |
| `BOARD_SIZE` | `40` | Number of tokens on the board. |
| `KEEP_AWAKE_UNTIL` | `2026-12-23T23:59:59Z` | On Render, the app requests its own `/api/health` every 10 minutes so the free instance doesn't sleep, until this date (or `never`, or `off`). It stops by itself so it doesn't use a month of Render's free hours. |
| `PORT` | `3200` | |

### Reliability

- **Always warm**: the board is built when the server starts and refreshed in the background (every 45s with a key, every 2 min on the keyless API), so visitors get it instantly. If a refresh fails, the last good board stays up and shows its age; if only the Solana price call is rate limited, prices up to 15 minutes old are reused rather than dropping liquidity data.
- **Share-price failover**: Yahoo Finance first; if it fails (for example, blocked from a cloud host), quotes switch to Finnhub for 5 minutes before Yahoo is retried.
- **Rate limits**: responses are cached, concurrent requests share one upstream call, interactive calls retry once, and token mints come from a bundled snapshot if CoinGecko's coin list is unavailable.
- **Status**: `GET /api/status` shows the CoinGecko plan in use, board age, which share-price source is active, the last error of each source, and the Solana RPC host. Check it after deploying.

### Deploy

`render.yaml` is a Render Blueprint: **New > Blueprint**, pick this repo, and enter `COINGECKO_API_KEY`, `FINNHUB_API_KEY` and `SOLANA_RPC_URL` when asked. Then open `/api/status` on the live site and check that `stockPrices.yahoo.lastOkAt` (or `finnhub.lastOkAt`) is set.

## API

| Route | Returns |
|---|---|
| `GET /api/board` | All rows, summary and market session. |
| `GET /api/asset/:id` | One token: pools, pool spread, 7-day history, flags. |
| `GET /api/quote/:id?side=buy&usd=10000` | Jupiter fill for that size, effective premium, cost of size. |
| `POST /api/swap/:id` `{side, usd, wallet}` | Unsigned Jupiter swap transaction for that wallet to sign, after balance and size checks. |
| `GET /api/tx/:signature` | `pending`, `confirmed`, `finalized` or `failed`. |
| `GET /api/wallet/:address` | Tokenized stock holdings at Solana and share prices. |
| `GET /api/status` | Data-source health (see Reliability). |
| `GET /api/health` | Liveness check. |

## Project layout

```
src/
  sources/coingecko.ts   CoinGecko REST + onchain client
  sources/stocks.ts      share prices: Yahoo Finance with Finnhub failover
  sources/jupiter.ts     sized quotes and unsigned swap transactions
  sources/solana.ts      wallet balances and transaction status over RPC
  core/premium.ts        premium maths and risk flags
  core/history.ts        aligns 24/7 token candles with market-hours bars
  core/tickers.ts        token -> share ticker mapping
  core/market.ts         NYSE calendar and market session
  service.ts             builds the board, detail, quotes and wallet views
  server.ts, main.ts     Fastify API and static site
data/xstock-mints.json   snapshot of xStock Solana mints from CoinGecko
public/                  the web app (no build step)
test/                    Vitest unit tests
```

## Limits

- Share prices come from Yahoo Finance's public chart endpoint (no official SLA) with Finnhub as backup; both may be delayed. Finnhub's free tier has no pre/post-market prices, so while it is active, off-hours premiums compare with the last close. Share-price history (the chart's green line) comes from Yahoo only.
- Premiums compare spot prices. They do not account for dividends a token may accrue.
- Alerts run while PegGap is open in a browser tab (no server-side push), and are stored in that browser only.
- Swaps are real mainnet trades the user signs; they are capped (`SWAP_MAX_USD`) and limited to 0.5% slippage.
- Information only, not financial advice.

## Attribution

[Data provided by CoinGecko](https://www.coingecko.com/en/api). Trade quotes by [Jupiter](https://jup.ag). Share prices from Yahoo Finance.

## License

MIT
