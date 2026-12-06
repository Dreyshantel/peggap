// Read a wallet's token balances straight from Solana RPC.
// xStocks are Token-2022 mints, so both token programs are queried.

import { fetchJson, HttpError } from "../http.ts";

/** An error whose message is safe and useful to show the user. */
export class UserFacingError extends Error {
  constructor(
    message: string,
    readonly statusCode = 503,
  ) {
    super(message);
  }
}

const BUSY =
  "The Solana RPC is busy (rate limited). Try again in a minute; the site owner can set SOLANA_RPC_URL to a dedicated RPC such as Helius.";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isSolanaAddress(s: string): boolean {
  return BASE58.test(s);
}

interface TokenAccountsResult {
  value: {
    account: {
      data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null } } } };
    };
  }[];
}

interface RpcResponse<T> {
  result?: T;
  error?: { code?: number; message: string };
}

/** One JSON-RPC call, with errors turned into messages a user can act on. */
async function rpc<T>(rpcUrl: string, method: string, params: unknown[], ttl: number): Promise<T> {
  let res: RpcResponse<T>;
  try {
    res = await fetchJson<RpcResponse<T>>(rpcUrl, {
      method: "POST",
      ttl,
      body: { jsonrpc: "2.0", id: 1, method, params },
    });
  } catch (err) {
    if (err instanceof HttpError && err.status === 429) throw new UserFacingError(BUSY);
    throw new UserFacingError("Couldn't reach the Solana RPC. Try again in a minute.");
  }
  if (res.error) {
    if (res.error.code === 429 || /too many/i.test(res.error.message)) throw new UserFacingError(BUSY);
    throw new UserFacingError(`Solana RPC error: ${res.error.message.slice(0, 160)}`);
  }
  return res.result as T;
}

/**
 * Mint -> balance (UI units) for every non-zero token account the wallet owns.
 * `ttl` 0 reads fresh balances (before a trade).
 */
export async function walletBalances(rpcUrl: string, owner: string, ttl = 30): Promise<Map<string, number>> {
  if (!isSolanaAddress(owner)) throw new UserFacingError("Not a valid Solana address", 400);
  const out = new Map<string, number>();
  for (const programId of [TOKEN_2022_PROGRAM, TOKEN_PROGRAM]) {
    const res = await rpc<TokenAccountsResult>(
      rpcUrl,
      "getTokenAccountsByOwner",
      [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }],
      ttl,
    );
    for (const acc of res?.value ?? []) {
      const info = acc.account.data.parsed.info;
      const amt = info.tokenAmount.uiAmount ?? 0;
      if (amt > 0) out.set(info.mint, (out.get(info.mint) ?? 0) + amt);
    }
  }
  return out;
}

/** SOL balance in SOL. */
export async function solBalance(rpcUrl: string, owner: string): Promise<number> {
  const res = await rpc<{ value: number }>(rpcUrl, "getBalance", [owner, { commitment: "confirmed" }], 0);
  return (res?.value ?? 0) / 1e9;
}

export type TxState = "pending" | "confirmed" | "finalized" | "failed";

/** Where a submitted transaction stands. */
export async function signatureStatus(rpcUrl: string, signature: string): Promise<{ state: TxState; error: string | null }> {
  const res = await rpc<{ value: ({ confirmationStatus?: string; err: unknown } | null)[] }>(
    rpcUrl,
    "getSignatureStatuses",
    [[signature], { searchTransactionHistory: true }],
    0,
  );
  const st = res?.value?.[0];
  if (!st) return { state: "pending", error: null };
  if (st.err) return { state: "failed", error: JSON.stringify(st.err).slice(0, 200) };
  if (st.confirmationStatus === "finalized") return { state: "finalized", error: null };
  if (st.confirmationStatus === "confirmed") return { state: "confirmed", error: null };
  return { state: "pending", error: null };
}

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
export function isSignature(s: string): boolean {
  return SIGNATURE.test(s);
}
