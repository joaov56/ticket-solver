import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import crypto from "crypto";
import type { FastifyInstance } from "fastify";

const mockJiraConfig = vi.hoisted(() => ({
  webhookSecret: "",
  triggerLabel: "ai-solver",
  baseUrl: "https://test.atlassian.net",
}));

vi.mock("../config.js", () => ({
  config: {
    port: 3000,
    jira: mockJiraConfig,
    anthropic: { apiKey: "test-key" },
    github: { token: "ghp_test", repo: "owner/repo", branch: "main" },
    slack: { botToken: "xoxb-test", channel: "#bugs" },
  },
}));

const mockAnalyzeBug = vi.fn().mockResolvedValue({
  rootCause: "Test root cause.",
  affectedFiles: ["src/foo.ts"],
  proposedSolution: "Fix it.",
  fullAnalysis: "Full analysis.",
});
const mockPostSolution = vi.fn().mockResolvedValue(undefined);

vi.mock("../services/claude.js", () => ({ analyzeBug: mockAnalyzeBug }));
vi.mock("../services/slack.js", () => ({ postSolution: mockPostSolution }));

const { createApp } = await import("../app.js");
const { descriptionToText, verifySignature } = await import("../routes/webhook.js");

// ---------------------------------------------------------------------------

let app: FastifyInstance;

beforeEach(async () => {
  vi.clearAllMocks();
  app = await createApp({ logger: false });
});

afterAll(async () => {
  await app.close();
});

// ---------------------------------------------------------------------------
// Route: POST /webhook/jira
// ---------------------------------------------------------------------------

function issueCreatedPayload(overrides: Record<string, unknown> = {}) {
  return {
    webhookEvent: "jira:issue_created",
    issue: {
      key: "PROJ-1",
      fields: {
        summary: "Login fails after password change",
        description: "Some description",
        labels: ["ai-solver"],
        priority: { name: "High" },
        issuetype: { name: "Bug" },
        reporter: { displayName: "Alice" },
        created: new Date().toISOString(),
      },
    },
    ...overrides,
  };
}

describe("POST /webhook/jira", () => {
  it("returns 200 and accepted for a valid bug ticket with the trigger label", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/webhook/jira",
      payload: issueCreatedPayload(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "accepted", key: "PROJ-1" });
  });

  it("ignores events that are not issue_created or issue_updated", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/webhook/jira",
      payload: { webhookEvent: "jira:issue_deleted", issue: {} },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ignored" });
    expect(mockAnalyzeBug).not.toHaveBeenCalled();
  });

  it("ignores tickets that lack the trigger label", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/webhook/jira",
      payload: issueCreatedPayload({
        issue: {
          key: "PROJ-2",
          fields: {
            summary: "Some bug",
            description: null,
            labels: ["backend"],
            priority: { name: "Low" },
            issuetype: { name: "Bug" },
            reporter: null,
            created: new Date().toISOString(),
          },
        },
      }),
    });

    expect(res.json()).toMatchObject({ status: "ignored" });
    expect(mockAnalyzeBug).not.toHaveBeenCalled();
  });

  it("returns 400 when the issue field is missing", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/webhook/jira",
      payload: { webhookEvent: "jira:issue_created" },
    });

    expect(res.statusCode).toBe(400);
  });

  it("triggers background analysis with correct ticket data", async () => {
    await app.inject({
      method: "POST",
      url: "/webhook/jira",
      payload: issueCreatedPayload(),
    });

    // Give the background task a tick to run
    await new Promise((r) => setTimeout(r, 10));

    expect(mockAnalyzeBug).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "PROJ-1",
        summary: "Login fails after password change",
        priority: "High",
        reporter: "Alice",
        labels: ["ai-solver"],
      })
    );
    expect(mockPostSolution).toHaveBeenCalled();
  });

  it("accepts jira:issue_updated with the trigger label", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/webhook/jira",
      payload: {
        ...issueCreatedPayload(),
        webhookEvent: "jira:issue_updated",
        issue_event_type_name: "issue_updated",
      },
    });

    expect(res.json()).toMatchObject({ status: "accepted" });
  });
});

// ---------------------------------------------------------------------------
// Route: POST /webhook/jira — with signature verification
// ---------------------------------------------------------------------------

describe("POST /webhook/jira (with webhook secret)", () => {
  const SECRET = "my-webhook-secret";

  beforeEach(async () => {
    mockJiraConfig.webhookSecret = SECRET;
    vi.clearAllMocks();
    app = await createApp({ logger: false });
  });

  afterEach(() => {
    mockJiraConfig.webhookSecret = "";
  });

  it("returns 401 when no signature header is provided", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/webhook/jira",
      payload: issueCreatedPayload(),
    });

    expect(res.statusCode).toBe(401);
  });

  it("returns 401 for an incorrect signature", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/webhook/jira",
      headers: { "x-hub-signature-256": "sha256=deadbeef" },
      payload: issueCreatedPayload(),
    });

    expect(res.statusCode).toBe(401);
  });

  it("accepts a request with the correct HMAC-SHA256 signature", async () => {
    const body = JSON.stringify(issueCreatedPayload());
    const sig =
      "sha256=" + crypto.createHmac("sha256", SECRET).update(body).digest("hex");

    const res = await app.inject({
      method: "POST",
      url: "/webhook/jira",
      headers: {
        "x-hub-signature-256": sig,
        "content-type": "application/json",
      },
      body,
    });

    expect(res.statusCode).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe("verifySignature", () => {
  const SECRET = "s3cr3t";

  it("returns true for a valid signature", () => {
    const body = '{"foo":"bar"}';
    const sig = "sha256=" + crypto.createHmac("sha256", SECRET).update(body).digest("hex");

    expect(verifySignature(body, sig, SECRET)).toBe(true);
  });

  it("returns false when signature is undefined", () => {
    expect(verifySignature("{}", undefined, SECRET)).toBe(false);
  });

  it("returns false for a tampered body", () => {
    const sig = "sha256=" + crypto.createHmac("sha256", SECRET).update("original").digest("hex");

    expect(verifySignature("tampered", sig, SECRET)).toBe(false);
  });
});

describe("descriptionToText", () => {
  it("returns empty string for null/undefined", () => {
    expect(descriptionToText(null)).toBe("");
    expect(descriptionToText(undefined)).toBe("");
  });

  it("returns the string unchanged when already plain text", () => {
    expect(descriptionToText("plain text")).toBe("plain text");
  });

  it("extracts text from Atlassian Document Format (ADF)", () => {
    const adf = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hello " },
            { type: "text", text: "world" },
          ],
        },
      ],
    };

    expect(descriptionToText(adf)).toBe("Hello world\n");
  });

  it("adds newlines after block-level ADF nodes", () => {
    const adf = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "First" }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Second" }],
        },
      ],
    };

    expect(descriptionToText(adf)).toBe("First\nSecond\n");
  });

  it("handles deeply nested ADF nodes", () => {
    const adf = {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Item one" }],
            },
          ],
        },
      ],
    };

    const result = descriptionToText(adf);
    expect(result).toContain("Item one");
  });
});
