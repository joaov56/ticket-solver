import "dotenv/config";
import { config } from "./config.js";
import { createApp } from "./app.js";

const app = await createApp();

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
