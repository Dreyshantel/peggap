// Read a wallet's token balances straight from Solana RPC.
// xStocks are Token-2022 mints, so both token programs are queried.

import { fetchJson } from "../http.ts";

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
  error?: { message: string };
}

/** Mint -> balance (UI units) for every non-zero token account the wallet owns. */
export async function walletBalances(rpcUrl: string, owner: string): Promise<Map<string, number>> {
  if (!isSolanaAddress(owner)) throw new Error("Not a valid Solana address");
  const out = new Map<string, number>();
  for (const programId of [TOKEN_2022_PROGRAM, TOKEN_PROGRAM]) {
    const res = await fetchJson<RpcResponse>(rpcUrl, {
      method: "POST",
      ttl: 30,
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "getTokenAccountsByOwner",
        params: [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }],
      },
    });
    if (res.error) throw new Error(`Solana RPC: ${res.error.message}`);
    for (const acc of res.result?.value ?? []) {
      const info = acc.account.data.parsed.info;
      const amt = info.tokenAmount.uiAmount ?? 0;
      if (amt > 0) out.set(info.mint, (out.get(info.mint) ?? 0) + amt);
    }
  }
  return out;
}
