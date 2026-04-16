import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";
import { listFiles, readFile, searchCode } from "./github.js";
import type { BugTicket } from "../types/index.js";

const client = new Anthropic({ apiKey: config.anthropic.apiKey });

export interface AnalysisResult {
  rootCause: string;
  affectedFiles: string[];
  proposedSolution: string;
  fullAnalysis: string;
}

const TOOLS: Anthropic.Tool[] = [
  {
    name: "get_file_tree",
    description:
      'Lists files and directories in the repository at a given path. Use empty string "" for the root.',
    input_schema: {
      type: "object" as const,
      properties: {
        path: { type: "string", description: "Directory path to list." },
        depth: { type: "number", description: "Levels to expand (1-3). Default 2." },
      },
      required: ["path"],
    },
  },
  {
    name: "read_file",
    description: "Reads the full content of a file from the repository.",
    input_schema: {
      type: "object" as const,
      properties: {
        path: { type: "string", description: "Full file path, e.g. src/services/auth.ts" },
      },
      required: ["path"],
    },
  },
  {
    name: "search_code",
    description:
      'Searches for a string or pattern across all files. Example: "handlePayment language:typescript"',
    input_schema: {
      type: "object" as const,
      properties: {
        query: { type: "string", description: "GitHub code search query." },
      },
      required: ["query"],
    },
  },
];

async function executeTool(name: string, input: Record<string, unknown>): Promise<string> {
  switch (name) {
    case "get_file_tree": {
      const files = await listFiles(
        (input.path as string) ?? "",
        Math.min((input.depth as number) ?? 2, 3)
      );
      if (files.length === 0) return "Directory is empty or does not exist.";
      return files.map((f) => `${f.type === "dir" ? "📁" : "📄"} ${f.path}`).join("\n");
    }
    case "read_file": {
      const content = await readFile(input.path as string);
      return content ?? `File not found: ${input.path}`;
    }
    case "search_code":
      return searchCode(input.query as string);
    default:
      return `Unknown tool: ${name}`;
  }
}

const SYSTEM_PROMPT = `You are a senior software engineer doing root cause analysis on bug reports.
You have access to the full codebase via tools. Your job is to:
1. Explore the relevant parts of the codebase to understand the problem
2. Identify the root cause of the bug
3. Propose a concrete solution with code changes

Repository: ${config.github.repo} (branch: ${config.github.branch})

Be thorough but focused. Read only files that are relevant to the bug.
End your response with this exact block:

---ANALYSIS---
ROOT CAUSE: <one sentence>
AFFECTED FILES: <comma-separated file paths>
PROPOSED SOLUTION: <description and code snippets>`;

export async function analyzeBug(ticket: BugTicket): Promise<AnalysisResult> {
  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: `Analyze this bug report and propose a solution:

**Ticket:** ${ticket.key}
**Summary:** ${ticket.summary}
**Priority:** ${ticket.priority}
**Reporter:** ${ticket.reporter}

**Description:**
${ticket.description || "(no description provided)"}

Start by exploring the repo structure, then locate the relevant code and identify the root cause.`,
    },
  ];

  let fullText = "";

  while (true) {
    const stream = client.messages.stream({
      model: "claude-opus-4-6",
      max_tokens: 8192,
      // @ts-expect-error — adaptive thinking added after SDK types were published
      thinking: { type: "adaptive" },
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      messages,
    });

    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        process.stdout.write(event.delta.text);
        fullText += event.delta.text;
      }
    }

    const response = await stream.finalMessage();

    if (response.stop_reason !== "tool_use") break;

    messages.push({ role: "assistant", content: response.content });

    const toolResults: Anthropic.ToolResultBlockParam[] = await Promise.all(
      response.content
        .filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use")
        .map(async (block) => {
          console.log(`\n[Tool] ${block.name}(${JSON.stringify(block.input)})`);
          const result = await executeTool(block.name, block.input as Record<string, unknown>);
          console.log(`[Tool Result] ${result.slice(0, 200)}${result.length > 200 ? "…" : ""}`);
          return { type: "tool_result" as const, tool_use_id: block.id, content: result };
        })
    );

    messages.push({ role: "user", content: toolResults });
  }

  return parseAnalysis(fullText);
}

const ANALYSIS_MARKER = "---ANALYSIS---";

export function parseAnalysis(fullText: string): AnalysisResult {
  const markerIndex = fullText.lastIndexOf(ANALYSIS_MARKER);

  if (markerIndex === -1) {
    return { rootCause: "See full analysis below.", affectedFiles: [], proposedSolution: fullText, fullAnalysis: fullText };
  }

  const structured = fullText.slice(markerIndex + ANALYSIS_MARKER.length);
  const fullAnalysis = fullText.slice(0, markerIndex).trim();

  const extract = (label: string) =>
    new RegExp(`^${label}:\\s*(.+)`, "m").exec(structured)?.[1]?.trim() ?? "";

  const rootCause = extract("ROOT CAUSE") || "See full analysis.";
  const affectedFiles = extract("AFFECTED FILES")
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean);
  const proposedSolution =
    /^PROPOSED SOLUTION:\s*([\s\S]+)/m.exec(structured)?.[1]?.trim() || fullText;

  return { rootCause, affectedFiles, proposedSolution, fullAnalysis };
}
