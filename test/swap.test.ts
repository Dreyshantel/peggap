import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { clearCache } from "../src/http.ts";
import { buildApp } from "../src/server.ts";
import { Service } from "../src/service.ts";
import { USDC_MINT } from "../src/sources/jupiter.ts";

const MINT = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const WALLET = "m7VmSjdSN6isudY6PVRa7GuZbG8rPBpB2X2DGHR5awz";
const SIG = "5".repeat(88);

interface Fake {
  usdc: number;
  tokens: number;
  sol: number;
  txStatus: { confirmationStatus?: string; err: unknown } | null;
  swapBodies: unknown[];
  tokenPrice?: string;
}

function tokenAccounts(entries: [string, number][]) {
  return {
    value: entries.map(([mint, amount]) => ({
      account: { data: { parsed: { info: { mint, tokenAmount: { uiAmount: amount } } } } },
    })),
  };
}

function stub(f: Fake) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/coins/markets"))
        return Response.json([
          { id: "tesla-xstock", symbol: "tslax", name: "Tesla xStock", image: "", current_price: 400, market_cap: 1, total_volume: 1e6, price_change_percentage_24h: 0, last_updated: new Date().toISOString() },
        ]);
      if (url.includes("/coins/list")) return Response.json([{ id: "tesla-xstock", platforms: { solana: MINT } }]);
      if (url.includes("/token_price/"))
        return Response.json({ data: { attributes: { token_prices: { [MINT]: f.tokenPrice ?? "401" }, total_reserve_in_usd: { [MINT]: "2000000" }, h24_volume_usd: {} } } });
      if (url.includes(`/tokens/${MINT}`))
        return Response.json({ data: { attributes: { address: MINT, symbol: "TSLAx", name: "Tesla xStock", decimals: 8, image_url: null } } });
      if (url.includes("yahoo"))
        return Response.json({
          chart: { result: [{ meta: { currency: "USD", regularMarketPrice: 400, regularMarketTime: Math.floor(Date.now() / 1000) }, timestamp: [], indicators: { quote: [{ close: [] }] } }] },
        });
      if (url.includes("/swap/v1/quote"))
        return Response.json({
          inAmount: "500000000",
          outAmount: "124000000",
          otherAmountThreshold: "123380000",
          priceImpactPct: "0.001",
          routePlan: [{ swapInfo: { label: "Raydium CLMM" }, percent: 100 }],
        });
      if (url.includes("/swap/v1/swap")) {
        f.swapBodies.push(JSON.parse(String(init?.body)));
        return Response.json({ swapTransaction: "AQID", lastValidBlockHeight: 123 });
      }
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { method: string; params: unknown[] };
        if (body.method === "getBalance") return Response.json({ result: { value: f.sol * 1e9 } });
        if (body.method === "getSignatureStatuses") return Response.json({ result: { value: [f.txStatus] } });
        if (body.method === "getTokenAccountsByOwner") {
          const program = (body.params[1] as { programId: string }).programId;
          const entries: [string, number][] = program.startsWith("Tokenz") ? [[MINT, f.tokens]] : [[USDC_MINT, f.usdc]];
          return Response.json({ result: tokenAccounts(entries.filter(([, a]) => a > 0)) });
        }
      }
      return new Response("{}", { status: 404 });
    }),
  );
}

async function app(f: Fake, env: Record<string, string> = {}) {
  stub(f);
  return buildApp(new Service(loadConfig({ LOG_LEVEL: "silent", ...env })));
}

const fake = (over: Partial<Fake> = {}): Fake => ({ usdc: 1000, tokens: 0, sol: 0.1, txStatus: null, swapBodies: [], ...over });
const post = (a: Awaited<ReturnType<typeof app>>, payload: object) =>
  a.inject({ method: "POST", url: "/api/swap/tesla-xstock", payload });

beforeEach(() => clearCache());
afterEach(() => vi.unstubAllGlobals());

describe("POST /api/swap", () => {
  it("builds an unsigned transaction for the user's wallet", async () => {
    const f = fake();
    const res = await post(await app(f), { side: "buy", usd: 500, wallet: WALLET });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ transaction: "AQID", side: "buy", usdSize: 500, symbol: "TSLAx" });
    expect(body.minimumReceived).toBeCloseTo(1.2338, 6);
    expect(f.swapBodies[0]).toMatchObject({ userPublicKey: WALLET });
  });

  it("refuses trades over the cap", async () => {
    const res = await post(await app(fake(), { SWAP_MAX_USD: "100" }), { side: "buy", usd: 500, wallet: WALLET });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("capped at $100.00");
  });

  it("explains a USDC shortfall before building anything", async () => {
    const f = fake({ usdc: 20 });
    const res = await post(await app(f), { side: "buy", usd: 500, wallet: WALLET });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("has $20.00 USDC");
    expect(f.swapBodies).toHaveLength(0);
  });

  it("checks the token balance on a sell", async () => {
    const res = await post(await app(fake({ tokens: 0.1 })), { side: "sell", usd: 500, wallet: WALLET });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("holds 0.1000 TSLAx");
  });

  it("needs SOL for fees", async () => {
    const res = await post(await app(fake({ sol: 0.001 })), { side: "buy", usd: 500, wallet: WALLET });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("SOL");
  });

  it("rejects bad input and can be turned off", async () => {
    expect((await post(await app(fake()), { side: "buy", usd: 500, wallet: "0xabc" })).statusCode).toBe(400);
    expect((await post(await app(fake()), { side: "hold", usd: 500, wallet: WALLET })).statusCode).toBe(400);
    const off = await post(await app(fake(), { SWAP_ENABLED: "false" }), { side: "buy", usd: 500, wallet: WALLET });
    expect(off.statusCode).toBe(403);
  });
});

describe("GET /api/quote with a reference mismatch", () => {
  it("does not compare with, or size by, a share price the token does not track", async () => {
    const quotes: string[] = [];
    const a = await app(fake({ tokenPrice: "4010" }));
    const fetchMock = globalThis.fetch as unknown as { mock: { calls: [string][] } };
    const res = await a.inject("/api/quote/tesla-xstock?side=sell&usd=500");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.referencePrice).toBeNull();
    expect(body.effectivePremiumPct).toBeNull();
    for (const [url] of fetchMock.mock.calls) if (String(url).includes("/swap/v1/quote")) quotes.push(String(url));
    // $500 at the token's own price (4010), 8 decimals: about 12.47M base units, not 125M.
    const amount = Number(new URL(quotes[0]!).searchParams.get("amount"));
    expect(amount).toBeGreaterThan(12_000_000);
    expect(amount).toBeLessThan(13_000_000);
  });
});

describe("GET /api/tx/:signature", () => {
  it("reports confirmation and failure", async () => {
    let a = await app(fake({ txStatus: { confirmationStatus: "confirmed", err: null } }));
    expect((await a.inject(`/api/tx/${SIG}`)).json()).toEqual({ state: "confirmed", error: null });
    clearCache();
    a = await app(fake({ txStatus: { confirmationStatus: "confirmed", err: { InstructionError: [2, "Custom"] } } }));
    expect((await a.inject(`/api/tx/${SIG}`)).json().state).toBe("failed");
    clearCache();
    a = await app(fake({ txStatus: null }));
    expect((await a.inject(`/api/tx/${SIG}`)).json().state).toBe("pending");
    expect((await a.inject("/api/tx/not-a-signature")).statusCode).toBe(400);
  });
});

describe("GET /api/board", () => {
  it("tells the page whether swaps are on and the cap", async () => {
    const res = await (await app(fake(), { SWAP_MAX_USD: "250" })).inject("/api/board");
    expect(res.json().swap).toEqual({ enabled: true, maxUsd: 250 });
  });
});
