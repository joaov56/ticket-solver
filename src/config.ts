import "dotenv/config";

function require(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function optional(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}

export const config = {
  port: parseInt(optional("PORT", "3000"), 10),

  jira: {
    webhookSecret: optional("JIRA_WEBHOOK_SECRET", ""),
    triggerLabel: optional("TRIGGER_LABEL", "ai-solver"),
    baseUrl: optional("JIRA_BASE_URL", ""),
  },

  anthropic: {
    apiKey: require("ANTHROPIC_API_KEY"),
  },

  github: {
    token: require("GITHUB_TOKEN"),
    repo: require("GITHUB_REPO"),
    branch: optional("GITHUB_BRANCH", "main"),
  },

  slack: {
    botToken: require("SLACK_BOT_TOKEN"),
    channel: require("SLACK_CHANNEL"),
  },
} as const;
