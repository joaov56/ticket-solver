import { WebClient, type KnownBlock } from "@slack/web-api";
import { config } from "../config.js";
import type { BugTicket } from "../types/index.js";
import type { AnalysisResult } from "./claude.js";

const slack = new WebClient(config.slack.botToken);

const PRIORITY_EMOJI: Record<string, string> = {
  Highest: "🔴",
  High: "🟠",
  Medium: "🟡",
  Low: "🔵",
  Lowest: "⚪",
};

export async function postSolution(
  ticket: BugTicket,
  analysis: AnalysisResult
): Promise<void> {
  const priorityEmoji = PRIORITY_EMOJI[ticket.priority] ?? "⚪";
  const ticketLink = ticket.url
    ? `<${ticket.url}|${ticket.key}>`
    : ticket.key;

  const affectedFilesText =
    analysis.affectedFiles.length > 0
      ? analysis.affectedFiles.map((f) => `\`${f}\``).join(", ")
      : "_not identified_";

  // Main notification block
  const blocks: KnownBlock[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: `🤖 Bug Analysis: ${ticket.key}`,
      },
    },
    {
      type: "section",
      fields: [
        {
          type: "mrkdwn",
          text: `*Ticket:*\n${ticketLink}`,
        },
        {
          type: "mrkdwn",
          text: `*Priority:*\n${priorityEmoji} ${ticket.priority}`,
        },
        {
          type: "mrkdwn",
          text: `*Reporter:*\n${ticket.reporter}`,
        },
        {
          type: "mrkdwn",
          text: `*Labels:*\n${ticket.labels.map((l) => `\`${l}\``).join(", ")}`,
        },
      ],
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Summary:*\n${ticket.summary}`,
      },
    },
    { type: "divider" },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*🔍 Root Cause:*\n${analysis.rootCause}`,
      },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*📁 Affected Files:*\n${affectedFilesText}`,
      },
    },
    { type: "divider" },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*💡 Proposed Solution:*\n${truncate(analysis.proposedSolution, 2800)}`,
      },
    },
  ];

  // Post the main message
  const result = await slack.chat.postMessage({
    channel: config.slack.channel,
    text: `Bug analysis for ${ticket.key}: ${ticket.summary}`,
    blocks,
  });

  // If the full analysis is long, post it as a thread reply
  if (analysis.fullAnalysis.length > 200 && result.ts) {
    const chunks = splitIntoChunks(analysis.fullAnalysis, 2800);
    for (const [i, chunk] of chunks.entries()) {
      await slack.chat.postMessage({
        channel: config.slack.channel,
        thread_ts: result.ts,
        text: `Full analysis (${i + 1}/${chunks.length}):\n\n${chunk}`,
      });
    }
  }

  console.log(`[Slack] Posted solution for ${ticket.key} to ${config.slack.channel}`);
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength - 3) + "...";
}

function splitIntoChunks(text: string, chunkSize: number): string[] {
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    chunks.push(text.slice(i, i + chunkSize));
    i += chunkSize;
  }
  return chunks;
}
