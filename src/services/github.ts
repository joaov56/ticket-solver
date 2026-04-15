import { Octokit } from "@octokit/rest";
import { config } from "../config.js";

const [owner, repo] = config.github.repo.split("/");

const octokit = new Octokit({ auth: config.github.token });

export interface FileEntry {
  path: string;
  type: "file" | "dir";
  size?: number;
}

/**
 * Lists files and directories at a given path in the repo.
 * Returns a flat list up to the specified depth.
 */
export async function listFiles(
  path: string = "",
  depth: number = 2
): Promise<FileEntry[]> {
  const results: FileEntry[] = [];

  async function walk(currentPath: string, currentDepth: number) {
    if (currentDepth > depth) return;

    const { data } = await octokit.repos.getContent({
      owner,
      repo,
      path: currentPath,
      ref: config.github.branch,
    });

    const items = Array.isArray(data) ? data : [data];

    for (const item of items) {
      if (item.type === "file" || item.type === "dir") {
        results.push({
          path: item.path,
          type: item.type as "file" | "dir",
          size: item.size,
        });
        if (item.type === "dir" && currentDepth < depth) {
          await walk(item.path, currentDepth + 1);
        }
      }
    }
  }

  await walk(path, 1);
  return results;
}

/**
 * Reads a single file from the repo.
 * Returns null if the file doesn't exist or is too large.
 */
export async function readFile(path: string): Promise<string | null> {
  try {
    const { data } = await octokit.repos.getContent({
      owner,
      repo,
      path,
      ref: config.github.branch,
    });

    if (Array.isArray(data) || data.type !== "file") {
      return null;
    }

    // Skip files larger than 200KB to avoid token overload
    if (data.size > 200 * 1024) {
      return `[File too large: ${data.size} bytes. Consider searching for specific patterns instead.]`;
    }

    const content = Buffer.from(data.content, "base64").toString("utf-8");
    return content;
  } catch (err: unknown) {
    if (isHttpError(err) && err.status === 404) return null;
    throw err;
  }
}

/**
 * Searches for a pattern in the repo using the GitHub code search API.
 * Returns matching file paths and snippets.
 */
export async function searchCode(query: string): Promise<string> {
  const { data } = await octokit.search.code({
    q: `${query} repo:${owner}/${repo}`,
    per_page: 10,
  });

  if (data.total_count === 0) {
    return "No results found.";
  }

  const results = data.items.map((item) => {
    const snippets = (item.text_matches ?? [])
      .map((m) => `  ...${m.fragment}...`)
      .join("\n");
    return `File: ${item.path}\n${snippets || "  (no snippet available)"}`;
  });

  return `Found ${data.total_count} results (showing top ${data.items.length}):\n\n${results.join("\n\n")}`;
}

function isHttpError(err: unknown): err is { status: number } {
  return typeof err === "object" && err !== null && "status" in err;
}
