import "dotenv/config";
import Fastify from "fastify";
import rawBody from "fastify-raw-body";
import { config } from "./config.js";
import { webhookRoutes } from "./routes/webhook.js";

const app = Fastify({ logger: true });

// Store raw body for webhook signature verification
await app.register(rawBody, { field: "rawBody", global: true, encoding: "utf8" });

app.get("/health", async () => {
  return { status: "ok", timestamp: new Date().toISOString() };
});

app.register(webhookRoutes, { prefix: "/webhook" });

try {
  await app.listen({ port: config.port, host: "0.0.0.0" });

  console.log(`
╔═══════════════════════════════════════════╗
║         ticket-solver is running          ║
╠═══════════════════════════════════════════╣
║  Port:          ${String(config.port).padEnd(25)} ║
║  Trigger label: ${config.jira.triggerLabel.padEnd(25)} ║
║  GitHub repo:   ${config.github.repo.padEnd(25)} ║
║  Slack channel: ${config.slack.channel.padEnd(25)} ║
╚═══════════════════════════════════════════╝

Waiting for Jira webhooks at POST /webhook/jira
  `);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
