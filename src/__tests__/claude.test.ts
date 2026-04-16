import { describe, it, expect, vi, beforeEach } from "vitest";

const mockStreamFn = vi.hoisted(() => vi.fn());

vi.mock("../config.js", () => ({
  config: {
    anthropic: { apiKey: "test-key" },
    github: { token: "ghp_test", repo: "owner/repo", branch: "main" },
    slack: { botToken: "xoxb-test", channel: "#bugs" },
    jira: { webhookSecret: "", triggerLabel: "ai-solver", baseUrl: "" },
    port: 3000,
  },
}));

vi.mock("@anthropic-ai/sdk", () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: { stream: mockStreamFn },
  })),
}));

vi.mock("../services/github.js", () => ({
  listFiles: vi.fn(),
  readFile: vi.fn(),
  searchCode: vi.fn(),
}));

// Must be imported after vi.mock calls
const { parseAnalysis, analyzeBug } = await import("../services/claude.js");
const { listFiles, readFile } = await import("../services/github.js");

// ---------------------------------------------------------------------------
// parseAnalysis — pure function, no mocks needed
// ---------------------------------------------------------------------------

describe("parseAnalysis", () => {
  it("extracts all three sections from a well-formed response", () => {
    const input = `
Some analysis text here.

---ANALYSIS---
ROOT CAUSE: The retry function reuses an expired HTTP client.
AFFECTED FILES: src/services/payment.ts, src/utils/http.ts
PROPOSED SOLUTION: Reset the client on timeout by calling this.reset().
    `.trim();

    const result = parseAnalysis(input);

    expect(result.rootCause).toBe("The retry function reuses an expired HTTP client.");
    expect(result.affectedFiles).toEqual(["src/services/payment.ts", "src/utils/http.ts"]);
    expect(result.proposedSolution).toBe("Reset the client on timeout by calling this.reset().");
    expect(result.fullAnalysis).toBe("Some analysis text here.");
  });

  it("captures a multiline proposed solution", () => {
    const input = `
---ANALYSIS---
ROOT CAUSE: Off-by-one in the pagination cursor.
AFFECTED FILES: src/paginator.ts
PROPOSED SOLUTION: Change line 42 from:
  cursor = page * size
to:
  cursor = (page - 1) * size
    `.trim();

    const result = parseAnalysis(input);

    expect(result.proposedSolution).toContain("cursor = page * size");
    expect(result.proposedSolution).toContain("cursor = (page - 1) * size");
  });

  it("trims whitespace from all extracted values", () => {
    const input = `
---ANALYSIS---
ROOT CAUSE:   leading and trailing spaces
AFFECTED FILES:   src/a.ts  ,  src/b.ts
PROPOSED SOLUTION: Fix it.
    `.trim();

    const result = parseAnalysis(input);

    expect(result.rootCause).toBe("leading and trailing spaces");
    expect(result.affectedFiles).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("filters empty strings from AFFECTED FILES", () => {
    const input = `
---ANALYSIS---
ROOT CAUSE: Some cause.
AFFECTED FILES: src/a.ts,,src/b.ts,
PROPOSED SOLUTION: Fix.
    `.trim();

    expect(parseAnalysis(input).affectedFiles).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("falls back gracefully when the marker is missing", () => {
    const input = "Claude just gave a free-form response with no marker.";
    const result = parseAnalysis(input);

    expect(result.rootCause).toBe("See full analysis below.");
    expect(result.affectedFiles).toEqual([]);
    expect(result.proposedSolution).toBe(input);
    expect(result.fullAnalysis).toBe(input);
  });

  it("uses the LAST occurrence of the marker (handles repeated markers)", () => {
    const input = `
---ANALYSIS---
ROOT CAUSE: First (should be ignored).
AFFECTED FILES: src/old.ts
PROPOSED SOLUTION: Old fix.

---ANALYSIS---
ROOT CAUSE: Second (correct one).
AFFECTED FILES: src/new.ts
PROPOSED SOLUTION: New fix.
    `.trim();

    const result = parseAnalysis(input);

    expect(result.rootCause).toBe("Second (correct one).");
    expect(result.affectedFiles).toEqual(["src/new.ts"]);
  });
});

// ---------------------------------------------------------------------------
// analyzeBug — mocks Anthropic SDK + github tools
// ---------------------------------------------------------------------------

describe("analyzeBug", () => {
  const mockTicket = {
    key: "PROJ-42",
    summary: "Login fails after password change",
    description: "Steps: 1) Change password 2) Try to log in → 401",
    priority: "High",
    reporter: "Alice",
    labels: ["ai-solver", "auth"],
    url: "https://example.atlassian.net/browse/PROJ-42",
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns a parsed AnalysisResult when Claude responds with the marker", async () => {
    const claudeText = `
I will explore the repo now.

---ANALYSIS---
ROOT CAUSE: Session token is not invalidated on password change.
AFFECTED FILES: src/auth/session.ts
PROPOSED SOLUTION: Call session.invalidate() after password update.
    `.trim();

    mockStreamFn.mockReturnValue(makeMockStream([claudeText], "end_turn"));

    const result = await analyzeBug(mockTicket);

    expect(result.rootCause).toBe("Session token is not invalidated on password change.");
    expect(result.affectedFiles).toEqual(["src/auth/session.ts"]);
    expect(result.proposedSolution).toContain("session.invalidate()");
  });

  it("executes tool calls before producing the final answer", async () => {
    vi.mocked(listFiles).mockResolvedValue([
      { path: "src/auth", type: "dir" },
      { path: "src/auth/session.ts", type: "file", size: 1024 },
    ]);
    vi.mocked(readFile).mockResolvedValue("export function invalidateSession() {}");

    const toolUseBlock = {
      type: "tool_use" as const,
      id: "tool_1",
      name: "get_file_tree",
      input: { path: "" },
    };
    const textBlock = {
      type: "text" as const,
      text: "---ANALYSIS---\nROOT CAUSE: Found it.\nAFFECTED FILES: src/auth/session.ts\nPROPOSED SOLUTION: Fix here.",
    };

    const firstStream = makeMockStream([], "tool_use", [toolUseBlock]);
    const secondStream = makeMockStream([textBlock.text], "end_turn");

    mockStreamFn
      .mockReturnValueOnce(firstStream)
      .mockReturnValueOnce(secondStream);

    const result = await analyzeBug(mockTicket);

    expect(listFiles).toHaveBeenCalledWith("", 2);
    expect(mockStreamFn).toHaveBeenCalledTimes(2);
    expect(result.rootCause).toBe("Found it.");
  });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeMockStream(
  textChunks: string[],
  stopReason: string,
  contentBlocks: object[] = []
) {
  const events = textChunks.map((text) => ({
    type: "content_block_delta" as const,
    index: 0,
    delta: { type: "text_delta" as const, text },
  }));

  return {
    [Symbol.asyncIterator]() {
      let i = 0;
      return {
        next: async () =>
          i < events.length
            ? { value: events[i++], done: false as const }
            : { value: undefined, done: true as const },
      };
    },
    finalMessage: vi.fn().mockResolvedValue({
      stop_reason: stopReason,
      content: contentBlocks,
    }),
  };
}
