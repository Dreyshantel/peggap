import { loadConfig } from "./config.ts";
import { buildApp } from "./server.ts";
import { Service } from "./service.ts";

const cfg = loadConfig();
const app = await buildApp(new Service(cfg));
await app.listen({ port: cfg.port, host: "0.0.0.0" });
app.log.info(`PegGap on http://localhost:${cfg.port} (CoinGecko plan: ${cfg.coingecko.plan})`);
