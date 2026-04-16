import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../config.js", () => ({
  config: {
    slack: { botToken: "xoxb-test", channel: "#bugs" },
  },
}));

const mockPostMessage = vi.fn().mockResolvedValue({ ok: true, ts: "111.222" });

vi.mock("@slack/web-api", () => ({
  WebClient: vi.fn().mockImplementation(() => ({
    chat: { postMessage: mockPostMessage },
  })),
}));

const { postSolution } = await import("../services/slack.js");

// ---------------------------------------------------------------------------

const baseTicket = {
  key: "PROJ-99",
  summary: "Payment fails on retry",
  description: "Payment fails when retried after initial failure.",
  priority: "High",
  reporter: "Bob",
  labels: ["ai-solver", "payments"],
  url: "https://example.atlassian.net/browse/PROJ-99",
};

const baseAnalysis = {
  rootCause: "HTTP client is reused after timeout.",
  affectedFiles: ["src/services/payment.ts", "src/utils/http.ts"],
  proposedSolution: "Reset the client on TimeoutError.",
  fullAnalysis: "Short analysis.",
};

describe("postSolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPostMessage.mockResolvedValue({ ok: true, ts: "111.222" });
  });

  it("calls chat.postMessage with the correct channel", async () => {
    await postSolution(baseTicket, baseAnalysis);

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "#bugs" })
    );
  });

  it("includes the ticket key and summary in the fallback text", async () => {
    await postSolution(baseTicket, baseAnalysis);

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("PROJ-99"),
      })
    );
  });

  it("includes root cause in the blocks", async () => {
    await postSolution(baseTicket, baseAnalysis);

    const { blocks } = mockPostMessage.mock.calls[0][0] as { blocks: object[] };
    const blockText = JSON.stringify(blocks);
    expect(blockText).toContain("HTTP client is reused after timeout.");
  });

  it("formats affected files as inline code", async () => {
    await postSolution(baseTicket, baseAnalysis);

    const { blocks } = mockPostMessage.mock.calls[0][0] as { blocks: object[] };
    const blockText = JSON.stringify(blocks);
    expect(blockText).toContain("`src/services/payment.ts`");
    expect(blockText).toContain("`src/utils/http.ts`");
  });

  it("shows '_not identified_' when there are no affected files", async () => {
    await postSolution(baseTicket, { ...baseAnalysis, affectedFiles: [] });

    const { blocks } = mockPostMessage.mock.calls[0][0] as { blocks: object[] };
    expect(JSON.stringify(blocks)).toContain("_not identified_");
  });

  it("uses the correct priority emoji for High priority", async () => {
    await postSolution(baseTicket, baseAnalysis);

    const { blocks } = mockPostMessage.mock.calls[0][0] as { blocks: object[] };
    expect(JSON.stringify(blocks)).toContain("🟠 High");
  });

  it("falls back to ⚪ for unknown priorities", async () => {
    await postSolution({ ...baseTicket, priority: "Unknown" }, baseAnalysis);

    const { blocks } = mockPostMessage.mock.calls[0][0] as { blocks: object[] };
    expect(JSON.stringify(blocks)).toContain("⚪ Unknown");
  });

  it("builds a linked ticket reference when url is present", async () => {
    await postSolution(baseTicket, baseAnalysis);

    const { blocks } = mockPostMessage.mock.calls[0][0] as { blocks: object[] };
    expect(JSON.stringify(blocks)).toContain(
      "<https://example.atlassian.net/browse/PROJ-99|PROJ-99>"
    );
  });

  it("renders the plain key when url is empty", async () => {
    await postSolution({ ...baseTicket, url: "" }, baseAnalysis);

    const { blocks } = mockPostMessage.mock.calls[0][0] as { blocks: object[] };
    const blockText = JSON.stringify(blocks);
    expect(blockText).toContain("PROJ-99");
    expect(blockText).not.toContain("<https://");
  });

  it("posts a thread reply when fullAnalysis is longer than 200 characters", async () => {
    const longAnalysis = {
      ...baseAnalysis,
      fullAnalysis: "A".repeat(300),
    };

    await postSolution(baseTicket, longAnalysis);

    expect(mockPostMessage).toHaveBeenCalledTimes(2);
    expect(mockPostMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ thread_ts: "111.222" })
    );
  });

  it("does not post a thread reply when fullAnalysis is short", async () => {
    await postSolution(baseTicket, { ...baseAnalysis, fullAnalysis: "Short." });

    expect(mockPostMessage).toHaveBeenCalledTimes(1);
  });

  it("splits a very long full analysis into multiple thread replies", async () => {
    const longAnalysis = {
      ...baseAnalysis,
      fullAnalysis: "B".repeat(7000),
    };

    await postSolution(baseTicket, longAnalysis);

    // 1 main + 3 thread replies (7000 / 2800 = ceil 3)
    expect(mockPostMessage).toHaveBeenCalledTimes(4);
  });
});
