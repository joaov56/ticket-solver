import Fastify, { type FastifyInstance } from "fastify";
import rawBody from "fastify-raw-body";
import { webhookRoutes } from "./routes/webhook.js";

export async function createApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? true });

  await app.register(rawBody, { field: "rawBody", global: true, encoding: "utf8" });

  app.get("/health", async () => ({ status: "ok", timestamp: new Date().toISOString() }));

  app.register(webhookRoutes, { prefix: "/webhook" });

  await app.ready();
  return app;
}
