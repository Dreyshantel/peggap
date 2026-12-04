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

interface RpcResponse {
  result?: {
    value: {
      account: {
        data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null } } } };
      };
    }[];
  };
  error?: { code?: number; message: string };
}

/** Mint -> balance (UI units) for every non-zero token account the wallet owns. */
export async function walletBalances(rpcUrl: string, owner: string): Promise<Map<string, number>> {
  if (!isSolanaAddress(owner)) throw new Error("Not a valid Solana address");
  const out = new Map<string, number>();
  for (const programId of [TOKEN_2022_PROGRAM, TOKEN_PROGRAM]) {
    let res: RpcResponse;
    try {
      res = await fetchJson<RpcResponse>(rpcUrl, {
      method: "POST",
      ttl: 30,
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "getTokenAccountsByOwner",
        params: [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }],
      },
      });
    } catch (err) {
      if (err instanceof HttpError && err.status === 429) throw new UserFacingError(BUSY);
      throw new UserFacingError("Couldn't reach the Solana RPC to read this wallet. Try again in a minute.");
    }
    if (res.error) {
      if (res.error.code === 429 || /too many/i.test(res.error.message)) throw new UserFacingError(BUSY);
      throw new UserFacingError(`Solana RPC error: ${res.error.message.slice(0, 160)}`);
    }
    for (const acc of res.result?.value ?? []) {
      const info = acc.account.data.parsed.info;
      const amt = info.tokenAmount.uiAmount ?? 0;
      if (amt > 0) out.set(info.mint, (out.get(info.mint) ?? 0) + amt);
    }
  }
  return out;
}
