import { loadConfig } from "./config.ts";
import { buildApp } from "./server.ts";
import { Service } from "./service.ts";

const cfg = loadConfig();
const service = new Service(cfg);
const app = await buildApp(service);
await app.listen({ port: cfg.port, host: "0.0.0.0" });
service.warm();
app.log.info(`PegGap on http://localhost:${cfg.port} (CoinGecko plan: ${cfg.coingecko.plan}, share-price backup: ${cfg.finnhubApiKey ? "Finnhub" : "none"})`);
