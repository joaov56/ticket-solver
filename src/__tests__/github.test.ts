import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../config.js", () => ({
  config: {
    github: { token: "ghp_test", repo: "owner/repo", branch: "main" },
  },
}));

const mockGetContent = vi.fn();
const mockSearchCode = vi.fn();

vi.mock("@octokit/rest", () => ({
  Octokit: vi.fn().mockImplementation(() => ({
    repos: { getContent: mockGetContent },
    search: { code: mockSearchCode },
  })),
}));

const { listFiles, readFile, searchCode } = await import("../services/github.js");

// ---------------------------------------------------------------------------

describe("listFiles", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns a flat list of files and dirs at the given path", async () => {
    mockGetContent.mockResolvedValue({
      data: [
        { type: "file", path: "src/index.ts", size: 512 },
        { type: "dir", path: "src/services", size: 0 },
      ],
    });

    const result = await listFiles("src", 1);

    expect(result).toEqual([
      { type: "file", path: "src/index.ts", size: 512 },
      { type: "dir", path: "src/services", size: 0 },
    ]);
  });

  it("recurses into subdirectories up to the depth limit", async () => {
    mockGetContent
      .mockResolvedValueOnce({
        data: [{ type: "dir", path: "src/services", size: 0 }],
      })
      .mockResolvedValueOnce({
        data: [{ type: "file", path: "src/services/github.ts", size: 256 }],
      });

    const result = await listFiles("src", 2);

    expect(mockGetContent).toHaveBeenCalledTimes(2);
    expect(result.map((f) => f.path)).toContain("src/services/github.ts");
  });

  it("returns an empty array when the directory is empty", async () => {
    mockGetContent.mockResolvedValue({ data: [] });

    expect(await listFiles("empty-dir", 1)).toEqual([]);
  });

  it("does not recurse when depth is 1", async () => {
    mockGetContent.mockResolvedValue({
      data: [{ type: "dir", path: "src", size: 0 }],
    });

    await listFiles("", 1);

    expect(mockGetContent).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------

describe("readFile", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns decoded file content", async () => {
    const content = "export const x = 1;";
    mockGetContent.mockResolvedValue({
      data: {
        type: "file",
        size: content.length,
        content: Buffer.from(content).toString("base64"),
      },
    });

    expect(await readFile("src/x.ts")).toBe(content);
  });

  it("returns null for a 404", async () => {
    mockGetContent.mockRejectedValue({ status: 404 });

    expect(await readFile("nonexistent.ts")).toBeNull();
  });

  it("returns a truncation message for files over 200 KB", async () => {
    mockGetContent.mockResolvedValue({
      data: { type: "file", size: 250_000, content: "" },
    });

    const result = await readFile("huge.ts");

    expect(result).toMatch(/File too large/);
    expect(result).toContain("250000 bytes");
  });

  it("returns null when the path resolves to a directory", async () => {
    mockGetContent.mockResolvedValue({ data: [{ type: "dir" }] });

    expect(await readFile("src/")).toBeNull();
  });

  it("rethrows non-404 errors", async () => {
    mockGetContent.mockRejectedValue({ status: 500, message: "Server error" });

    await expect(readFile("src/x.ts")).rejects.toMatchObject({ status: 500 });
  });
});

// ---------------------------------------------------------------------------

describe("searchCode", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns formatted results with snippets", async () => {
    mockSearchCode.mockResolvedValue({
      data: {
        total_count: 2,
        items: [
          {
            path: "src/auth.ts",
            text_matches: [{ fragment: "function login()" }],
          },
          {
            path: "src/utils.ts",
            text_matches: [],
          },
        ],
      },
    });

    const result = await searchCode("login");

    expect(result).toContain("Found 2 results");
    expect(result).toContain("src/auth.ts");
    expect(result).toContain("function login()");
    expect(result).toContain("src/utils.ts");
    expect(result).toContain("(no snippet available)");
  });

  it("returns a friendly message when nothing is found", async () => {
    mockSearchCode.mockResolvedValue({ data: { total_count: 0, items: [] } });

    expect(await searchCode("xyzzy")).toBe("No results found.");
  });

  it("includes the repo qualifier in the search query", async () => {
    mockSearchCode.mockResolvedValue({ data: { total_count: 0, items: [] } });

    await searchCode("handlePayment");

    expect(mockSearchCode).toHaveBeenCalledWith(
      expect.objectContaining({ q: expect.stringContaining("repo:owner/repo") })
    );
  });
});
