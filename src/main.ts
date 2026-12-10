import { loadConfig } from "./config.ts";
import { startKeepAwake } from "./keepawake.ts";
import { buildApp } from "./server.ts";
import { Service } from "./service.ts";

const cfg = loadConfig();
const service = new Service(cfg);
const app = await buildApp(service);
await app.listen({ port: cfg.port, host: "0.0.0.0" });
// The keyless CoinGecko tier allows few calls per minute, so refresh less often there.
service.warm(cfg.coingecko.plan === "public" ? 120_000 : 45_000);
startKeepAwake(cfg.keepAwake, app.log);
app.log.info(`PegGap on http://localhost:${cfg.port} (CoinGecko plan: ${cfg.coingecko.plan}, share-price backup: ${cfg.finnhubApiKey ? "Finnhub" : "none"})`);
