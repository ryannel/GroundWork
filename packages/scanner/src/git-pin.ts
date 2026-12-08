import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { SubmodulePin } from "@groundwork/schema";

export interface GitPinInfo {
  readonly repo_name: string;
  readonly remote?: string;
  readonly commit: string;
  readonly branch: string;
  readonly dirty: boolean;
  readonly sparse_checkout: boolean;
  readonly submodules: readonly SubmodulePin[];
}

function runGit(repoDir: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", args, {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

function parseGitmodules(repoDir: string): Array<{ name: string; path: string; url?: string }> {
  const file = path.join(repoDir, ".gitmodules");
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, "utf8");
  const results: Array<{ name: string; path: string; url?: string }> = [];
  let current: { name: string; path?: string; url?: string } | null = null;

  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    const header = trimmed.match(/^\[submodule\s+"([^"]+)"\]$/);
    if (header) {
      if (current?.path) results.push({ name: current.name, path: current.path, url: current.url });
      current = { name: header[1]! };
      continue;
    }
    if (!current) continue;
    const kv = trimmed.match(/^(path|url)\s*=\s*(.+)$/);
    if (kv) {
      if (kv[1] === "path") current.path = kv[2]!.trim();
      if (kv[1] === "url") current.url = kv[2]!.trim();
    }
  }
  if (current?.path) results.push({ name: current.name, path: current.path, url: current.url });
  return results;
}

export function resolveSubmodule(
  relPath: string,
  submodules: readonly SubmodulePin[],
): SubmodulePin | undefined {
  let best: SubmodulePin | undefined;
  for (const sm of submodules) {
    if (relPath === sm.path || relPath.startsWith(sm.path + "/")) {
      if (!best || sm.path.length > best.path.length) best = sm;
    }
  }
  return best;
}

export class ArchivedRepositoryError extends Error {
  readonly remote: string;
  readonly repo_slug: string;

  constructor(remote: string, repoSlug: string) {
    super(
      `Refusing to scan archived repository '${repoSlug}'. Archived repositories are not live and must not be part of the scan or service map.`,
    );
    this.name = "ArchivedRepositoryError";
    this.remote = remote;
    this.repo_slug = repoSlug;
  }
}

const archivedRepoCache = new Map<string, boolean>();

/**
 * Extracts `owner/repo` from a GitHub remote URL or shorthand slug.
 * Returns `undefined` for non-GitHub remotes or local paths.
 */
export function parseGitHubRepoSlug(remote: string | undefined): string | undefined {
  if (!remote) return undefined;
  const trimmed = remote.trim().replace(/\/+$/, "");
  if (!trimmed) return undefined;

  // Shorthand: owner/repo (no scheme, no colon, no leading dot/slash)
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed) && !trimmed.startsWith(".")) {
    return trimmed.replace(/\.git$/i, "");
  }

  // https://github.com/owner/repo(.git) or http://github.com/owner/repo(.git)
  const httpsMatch = trimmed.match(/^https?:\/\/(?:[^/@]+@)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i);
  if (httpsMatch?.[1]) return httpsMatch[1];

  // git@github.com:owner/repo(.git) or ssh://git@github.com/owner/repo(.git)
  const sshMatch = trimmed.match(/^(?:ssh:\/\/)?git@github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i);
  if (sshMatch?.[1]) return sshMatch[1];

  return undefined;
}

/**
 * Checks whether a GitHub repository is archived via `gh api`.
 * Fails open (`false`) when `gh` is unavailable, unauthenticated, offline, or the remote is not GitHub.
 */
export function isGitHubRepoArchived(remote: string | undefined): boolean {
  const slug = parseGitHubRepoSlug(remote);
  if (!slug) return false;
  const cacheKey = slug.toLowerCase();
  const cached = archivedRepoCache.get(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const out = execFileSync("gh", ["api", `repos/${slug}`, "--jq", ".archived"], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out === "true" || out === "false") {
      const archived = out === "true";
      archivedRepoCache.set(cacheKey, archived);
      return archived;
    }
  } catch {
    // Fail open when offline, unauthenticated, or gh CLI is unavailable
  }
  return false;
}

export function readGitPin(repoDir: string): GitPinInfo {
  const absDir = path.resolve(repoDir);
  const repo_name = path.basename(absDir);
  const commit = runGit(absDir, ["rev-parse", "HEAD"]) ?? "0000000000000000000000000000000000000000";
  const branch = runGit(absDir, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "unknown";
  const remote = runGit(absDir, ["remote", "get-url", "origin"]);
  const status = runGit(absDir, ["status", "--porcelain"]) ?? "";
  const sparseRaw = runGit(absDir, ["config", "--bool", "core.sparsecheckout"]);
  const sparse_checkout = sparseRaw === "true";

  const submodules: SubmodulePin[] = [];
  for (const sm of parseGitmodules(absDir)) {
    const smDir = path.join(absDir, sm.path);
    if (!fs.existsSync(smDir)) continue;
    const smCommit = runGit(smDir, ["rev-parse", "HEAD"]) ?? "0000000000000000000000000000000000000000";
    const smBranch = runGit(smDir, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "unknown";
    const smRemote = runGit(smDir, ["remote", "get-url", "origin"]) ?? sm.url;
    const smStatus = runGit(smDir, ["status", "--porcelain"]) ?? "";
    submodules.push({
      path: sm.path,
      name: path.basename(sm.path),
      ...(smRemote ? { remote: smRemote } : {}),
      commit: smCommit,
      branch: smBranch,
      dirty: smStatus.length > 0,
    });
  }

  return {
    repo_name,
    ...(remote ? { remote } : {}),
    commit,
    branch,
    dirty: status.length > 0,
    sparse_checkout,
    submodules: submodules.sort((a, b) => a.path.localeCompare(b.path)),
  };
}
