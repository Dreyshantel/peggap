import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import rateLimit from "@fastify/rate-limit";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { NotFound, Service } from "./service.ts";
import { isSignature, isSolanaAddress, UserFacingError } from "./sources/solana.ts";

export async function buildApp(service: Service) {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" }, disableRequestLogging: true });
  await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });
  await app.register(fastifyStatic, {
    root: fileURLToPath(new URL("../public", import.meta.url)),
  });

  // Liveness for Render: always 200 once the server is up.
  app.get("/api/health", async () => ({ ok: true }));
  // Data-source status, to check a deployment is really getting prices.
  app.get("/api/status", async () => service.status());

  app.get("/api/board", async () => ({ ...(await service.board()), swap: service.swapConfig() }));

  app.get("/api/asset/:id", async (req) => {
    const { id } = z.object({ id: z.string().regex(/^[a-z0-9-]{1,100}$/) }).parse(req.params);
    return service.detail(id);
  });

  app.get("/api/quote/:id", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { id } = z.object({ id: z.string().regex(/^[a-z0-9-]{1,100}$/) }).parse(req.params);
    const q = z
      .object({
        side: z.enum(["buy", "sell"]).default("buy"),
        usd: z.coerce.number().min(10).max(5_000_000).default(10_000),
      })
      .parse(req.query);
    return service.quote(id, q.side, q.usd);
  });

  // Builds an unsigned transaction for the user's wallet to sign; never signs or sends.
  app.post("/api/swap/:id", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const { id } = z.object({ id: z.string().regex(/^[a-z0-9-]{1,100}$/) }).parse(req.params);
    const body = z
      .object({
        side: z.enum(["buy", "sell"]),
        usd: z.coerce.number().min(1).max(5_000_000),
        wallet: z.string().refine(isSolanaAddress, "Not a valid Solana address"),
      })
      .parse(req.body);
    return service.swap(id, body.side, body.usd, body.wallet);
  });

  app.get("/api/tx/:signature", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const { signature } = z
      .object({ signature: z.string().refine(isSignature, "Not a valid transaction signature") })
      .parse(req.params);
    return service.txStatus(signature);
  });

  app.get("/api/wallet/:address", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const { address } = z
      .object({ address: z.string().refine(isSolanaAddress, "Not a valid Solana address") })
      .parse(req.params);
    return service.wallet(address);
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) {
      return reply.status(400).send({ error: err.issues.map((i) => i.message).join("; ") });
    }
    if (err instanceof NotFound) return reply.status(404).send({ error: err.message });
    if (err instanceof UserFacingError) return reply.status(err.statusCode).send({ error: err.message });
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: e.message });
    app.log.error(err);
    return reply.status(502).send({ error: "Upstream data source failed. Try again in a moment." });
  });

  return app;
}
