import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCache } from "../src/http.ts";
import { loadConfig } from "../src/config.ts";
import { Service } from "../src/service.ts";

beforeEach(() => clearCache());
afterEach(() => vi.unstubAllGlobals());

const MINT = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";

/** Fake upstreams: one tokenized stock, onchain prices that can be switched to 429. */
function stubUpstreams(state: { onchainDown: boolean }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url.includes("/coins/markets"))
        return Response.json([
          { id: "tesla-xstock", symbol: "tslax", name: "Tesla xStock", image: "", current_price: 400, market_cap: 1, total_volume: 1e6, price_change_percentage_24h: 0, last_updated: new Date().toISOString() },
        ]);
      if (url.includes("/coins/list")) return Response.json([{ id: "tesla-xstock", platforms: { solana: MINT } }]);
      if (url.includes("/token_price/")) {
        if (state.onchainDown) return new Response("{}", { status: 429 });
        return Response.json({
          data: { attributes: { token_prices: { [MINT]: "401" }, total_reserve_in_usd: { [MINT]: "2000000" }, h24_volume_usd: { [MINT]: "900000" } } },
        });
      }
      if (url.includes("yahoo"))
        return Response.json({
          chart: { result: [{ meta: { currency: "USD", regularMarketPrice: 400, regularMarketTime: Math.floor(Date.now() / 1000) }, timestamp: [], indicators: { quote: [{ close: [] }] } }] },
        });
      return new Response("{}", { status: 404 });
    }),
  );
}

describe("board refresh when onchain prices are rate limited", () => {
  it("keeps Solana prices and liquidity instead of degrading the board", async () => {
    const state = { onchainDown: false };
    stubUpstreams(state);
    const svc = new Service(loadConfig({}));
    const refresh = () => (svc as unknown as { refresh(): Promise<import("../src/service.ts").Board> }).refresh();

    const first = await refresh();
    expect(first.rows[0]).toMatchObject({ priceSource: "solana", reserveUsd: 2_000_000 });

    state.onchainDown = true;
    clearCache();
    const second = await refresh();
    expect(second.rows[0]).toMatchObject({ priceSource: "solana", reserveUsd: 2_000_000 });
  }, 20_000); // retries back off for real time, so this takes about 5s

  it("keeps the last good board once cached onchain prices are too old", async () => {
    const state = { onchainDown: false };
    stubUpstreams(state);
    const svc = new Service(loadConfig({}));
    const internals = svc as unknown as { refresh(): Promise<unknown>; lastOnchain: { at: number } | null };
    await internals.refresh();
    const good = await svc.board();

    state.onchainDown = true;
    clearCache();
    internals.lastOnchain!.at = 0; // pretend the cached prices are old
    await expect(internals.refresh()).rejects.toThrow();
    expect(await svc.board()).toBe(good);
  });

  it("uses aggregated prices on the very first build if onchain prices are unavailable", async () => {
    stubUpstreams({ onchainDown: true });
    const board = await new Service(loadConfig({})).board();
    expect(board.rows[0]).toMatchObject({ priceSource: "coingecko", reserveUsd: null });
  });
});
