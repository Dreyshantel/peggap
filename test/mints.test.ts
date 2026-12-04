import { afterEach, describe, expect, it, vi } from "vitest";
import { CoinGecko } from "../src/sources/coingecko.ts";
import { loadConfig } from "../src/config.ts";

afterEach(() => vi.unstubAllGlobals());

describe("solanaMints", () => {
  it("falls back to the bundled snapshot when CoinGecko rate limits, and backs off", async () => {
    const fetchMock = vi.fn(async () => new Response('{"status":{"error_code":429}}', { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    const cg = new CoinGecko(loadConfig({}).coingecko);
    const mints = await cg.solanaMints();
    expect(mints.get("tesla-xstock")).toBe("XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB");
    expect(mints.size).toBeGreaterThan(500);
    await cg.solanaMints();
    expect(fetchMock).toHaveBeenCalledTimes(1); // no retry during the cooldown
  });

  it("merges live listings over the snapshot", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json([
          { id: "brand-new-xstock", platforms: { solana: "NewMint111111111111111111111111111111111111" } },
          { id: "bitcoin", platforms: {} },
        ]),
      ),
    );
    const mints = await new CoinGecko(loadConfig({}).coingecko).solanaMints();
    expect(mints.get("brand-new-xstock")).toBe("NewMint111111111111111111111111111111111111");
    expect(mints.has("tesla-xstock")).toBe(true);
    expect(mints.has("bitcoin")).toBe(false);
  });
});
