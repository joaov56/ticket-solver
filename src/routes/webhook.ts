import crypto from "crypto";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { config } from "../config.js";
import { analyzeBug } from "../services/claude.js";
import { postSolution } from "../services/slack.js";
import type { JiraWebhookPayload, BugTicket } from "../types/index.js";

export async function webhookRoutes(app: FastifyInstance) {
  app.post("/jira", async (req: FastifyRequest, reply: FastifyReply) => {
    // Verify webhook signature if secret is configured
    if (config.jira.webhookSecret) {
      const signature = req.headers["x-hub-signature-256"] as string | undefined;
      const rawBody = (req as FastifyRequest & { rawBody?: string }).rawBody ?? "";

      if (!verifySignature(rawBody, signature, config.jira.webhookSecret)) {
        req.log.warn("Invalid webhook signature — request rejected");
        return reply.status(401).send({ error: "Invalid signature" });
      }
    }

    const payload = req.body as JiraWebhookPayload;

    // Only process issue_created events (or label-added updates)
    const isCreate = payload.webhookEvent === "jira:issue_created";
    const isLabelUpdate =
      payload.webhookEvent === "jira:issue_updated" &&
      payload.issue_event_type_name === "issue_updated";

    if (!isCreate && !isLabelUpdate) {
      return reply.send({ status: "ignored", reason: "not a relevant event" });
    }

    const issue = payload.issue;
    if (!issue) {
      return reply.status(400).send({ error: "Missing issue in payload" });
    }

    const labels: string[] = issue.fields?.labels ?? [];
    const hasTriggerLabel = labels.includes(config.jira.triggerLabel);

    if (!hasTriggerLabel) {
      return reply.send({
        status: "ignored",
        reason: `trigger label "${config.jira.triggerLabel}" not present`,
      });
    }

    // Acknowledge the webhook immediately — analysis happens async
    reply.send({ status: "accepted", key: issue.key });

    // Run analysis in background
    processTicket(issue.key, issue.fields, labels, req.log).catch((err) => {
      req.log.error({ err, key: issue.key }, "Failed to process ticket");
    });
  });
}

async function processTicket(
  key: string,
  fields: JiraWebhookPayload["issue"]["fields"],
  labels: string[],
  log: FastifyInstance["log"]
) {
  log.info({ key, summary: fields.summary }, "Processing ticket");

  const ticket: BugTicket = {
    key,
    summary: fields.summary,
    description: descriptionToText(fields.description),
    priority: fields.priority?.name ?? "Unknown",
    reporter: fields.reporter?.displayName ?? "Unknown",
    labels,
    url: config.jira.baseUrl ? `${config.jira.baseUrl}/browse/${key}` : "",
  };

  log.info({ key }, "Starting Claude analysis");
  const analysis = await analyzeBug(ticket);

  log.info({ key }, "Posting solution to Slack");
  await postSolution(ticket, analysis);

  log.info({ key }, "Ticket processed successfully");
}

/**
 * Converts Jira's description (Atlassian Document Format or plain string) to plain text.
 */
function descriptionToText(description: unknown): string {
  if (!description) return "";
  if (typeof description === "string") return description;
  if (typeof description === "object") {
    return extractAdfText(description as Record<string, unknown>);
  }
  return String(description);
}

function extractAdfText(node: Record<string, unknown>): string {
  if (node.type === "text" && typeof node.text === "string") {
    return node.text;
  }

  const children = (node.content as Record<string, unknown>[] | undefined) ?? [];
  const text = children
    .map((child) => extractAdfText(child as Record<string, unknown>))
    .join("");

  const blockTypes = new Set([
    "paragraph", "heading", "bulletList", "orderedList",
    "listItem", "codeBlock", "blockquote",
  ]);

  return text + (blockTypes.has(node.type as string) ? "\n" : "");
}

function verifySignature(
  rawBody: string,
  signature: string | undefined,
  secret: string
): boolean {
  if (!signature) return false;
  const expected =
    "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}
