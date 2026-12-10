// Runtime configuration, read once from the environment.

import { parseKeepAwake, type KeepAwake } from "./keepawake.ts";

export type CoinGeckoPlan = "pro" | "demo" | "public";

export interface Config {
  port: number;
  boardSize: number;
  coingecko: {
    plan: CoinGeckoPlan;
    apiKey: string | undefined;
    /** Base for /coins, /simple etc. */
    restBase: string;
    /** Base for onchain (DEX) endpoints. */
    onchainBase: string;
    headers: Record<string, string>;
  };
  solanaRpcUrl: string;
  /** Backup source for share prices. */
  finnhubApiKey: string | undefined;
  swap: {
    /** Show the "Swap with wallet" button and build swap transactions. */
    enabled: boolean;
    /** Largest swap, in USD, the app will build a transaction for. */
    maxUsd: number;
  };
  keepAwake: KeepAwake;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiKey = env.COINGECKO_API_KEY?.trim() || undefined;
  const requested = (env.COINGECKO_PLAN ?? "pro").trim().toLowerCase();
  const plan: CoinGeckoPlan = !apiKey ? "public" : requested === "demo" ? "demo" : "pro";

  let restBase: string;
  let onchainBase: string;
  const headers: Record<string, string> = { accept: "application/json" };
  if (plan === "pro") {
    restBase = "https://pro-api.coingecko.com/api/v3";
    onchainBase = `${restBase}/onchain`;
    headers["x-cg-pro-api-key"] = apiKey!;
  } else if (plan === "demo") {
    restBase = "https://api.coingecko.com/api/v3";
    onchainBase = `${restBase}/onchain`;
    headers["x-cg-demo-api-key"] = apiKey!;
  } else {
    // Keyless: CoinGecko's public REST API, and GeckoTerminal (CoinGecko's
    // public onchain API, same data and paths minus the /onchain prefix).
    restBase = "https://api.coingecko.com/api/v3";
    onchainBase = "https://api.geckoterminal.com/api/v2";
  }

  const boardSize = clampInt(env.BOARD_SIZE, 40, 5, 100);
  return {
    port: clampInt(env.PORT, 3200, 1, 65535),
    boardSize,
    coingecko: { plan, apiKey, restBase, onchainBase, headers },
    solanaRpcUrl: env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com",
    finnhubApiKey: env.FINNHUB_API_KEY?.trim() || undefined,
    swap: {
      enabled: (env.SWAP_ENABLED ?? "true").trim().toLowerCase() !== "false",
      maxUsd: clampInt(env.SWAP_MAX_USD, 1000, 10, 100_000),
    },
    keepAwake: parseKeepAwake(env),
  };
}

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
