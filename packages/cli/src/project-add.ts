import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import {
  discoverWorkspaces,
  loadSpace,
  withSpaceStore,
  type RepoStatusEntry,
} from "@groundwork/core";
import { ArchivedRepositoryError, isGitHubRepoArchived, parseGitHubRepoSlug, scanRepository } from "@groundwork/scanner";
import { validateWorkspaceFile, type WorkspaceFile } from "@groundwork/schema";
import { normalizeWorkspaceSource } from "./workspace-add.js";

export interface AddProjectOptions {
  readonly groundworkRoot: string;
  readonly workspaceRef: string;
  readonly source: string;
  readonly id?: string;
  readonly name?: string;
  readonly repoKey?: string;
  readonly branch?: string;
  readonly skipScan?: boolean;
}

export interface AddProjectResult {
  readonly workspace_id: string;
  readonly project_id: string;
  readonly name: string;
  readonly project_dir: string;
  readonly repo_key: string;
  readonly repo_path: string;
  readonly cloned: boolean;
  readonly scanned: boolean;
  readonly surfaces_count: number;
}

export interface EnrichedRepoStatusEntry extends RepoStatusEntry {
  readonly local_branch: string;
  readonly detached_head: boolean;
  readonly ahead_of_origin: number;
  readonly behind_origin: number;
  readonly dirty: boolean;
  readonly submodules_detached: readonly string[];
}

function runGit(repoDir: string, args: readonly string[], timeoutMs = 10_000): string | undefined {
  try {
    return execFileSync("git", args, {
      cwd: repoDir,
      encoding: "utf8",
      timeout: timeoutMs,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

function sanitizeProjectSlug(raw: string): string {
  return raw
    .replace(/^project:/, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "project";
}

function titleCaseFromSlug(slug: string): string {
  return slug
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function resolveMultiProjectWorkspaceDir(groundworkRoot: string, workspaceRef: string): { dir: string; meta: WorkspaceFile } {
  const maybeDir = path.resolve(workspaceRef);
  let wsDir: string | undefined;
  if (fs.existsSync(path.join(maybeDir, "workspace.yaml"))) {
    wsDir = maybeDir;
  } else {
    const all = discoverWorkspaces(groundworkRoot);
    const found = all.find((w) => w.id === workspaceRef || w.id === `workspace:${workspaceRef}`);
    if (!found) {
      throw new Error(
        `Workspace '${workspaceRef}' not found. Available: ${all.map((w) => w.id).join(", ") || "none"}`,
      );
    }
    wsDir = found.root_dir;
  }

  const wsYamlPath = path.join(wsDir, "workspace.yaml");
  if (!fs.existsSync(wsYamlPath)) {
    throw new Error(`No workspace.yaml found in ${wsDir}`);
  }
  const parsed = yaml.load(fs.readFileSync(wsYamlPath, "utf8")) as WorkspaceFile;
  const check = validateWorkspaceFile(parsed);
  if (!check.valid) {
    throw new Error(`Invalid workspace.yaml in ${wsDir}: ${check.errors.join("; ")}`);
  }
  if (!Array.isArray(parsed.projects)) {
    const hasRepos = parsed.repos && Object.keys(parsed.repos).length > 0;
    if (hasRepos) {
      throw new Error(
        `Workspace '${parsed.id}' is a single-space workspace (has top-level 'repos:' and no 'projects:'). Create a multi-project workspace with 'groundwork workspace init <dir> --mode projects'.`,
      );
    }
  }
  return { dir: wsDir, meta: parsed };
}

/**
 * Registers a new project inside a multi-project workspace:
 * scaffolds projects/<slug>/project.yaml + standard directories, appends project:<slug>
 * to workspace.yaml, runs initial repository scan (unless skipScan), and warms .groundwork/index.db.
 */
export async function addProject(options: AddProjectOptions): Promise<AddProjectResult> {
  const { groundworkRoot, workspaceRef, source, id, name, repoKey, branch, skipScan } = options;
  const { dir: wsDir, meta: wsMeta } = resolveMultiProjectWorkspaceDir(groundworkRoot, workspaceRef);
  const normalized = normalizeWorkspaceSource(source);

  const slug = sanitizeProjectSlug(id ?? normalized.fallbackSlug);
  const projectId = `project:${slug}`;
  const displayName = name?.trim() || titleCaseFromSlug(slug);
  const resolvedRepoKey = sanitizeProjectSlug(repoKey ?? normalized.fallbackSlug);

  const projectDir = path.join(wsDir, "projects", slug);
  const projectYamlPath = path.join(projectDir, "project.yaml");
  if (fs.existsSync(projectYamlPath)) {
    throw new Error(`Project '${projectId}' already exists at ${projectDir}`);
  }

  let repoAbsPath: string;
  let cloned = false;
  let remoteUrl: string | undefined;

  if (normalized.kind === "local") {
    repoAbsPath = normalized.resolved;
    remoteUrl = runGit(repoAbsPath, ["remote", "get-url", "origin"]);
    if (remoteUrl && isGitHubRepoArchived(remoteUrl)) {
      throw new ArchivedRepositoryError(remoteUrl, parseGitHubRepoSlug(remoteUrl) ?? remoteUrl);
    }
  } else {
    if (isGitHubRepoArchived(normalized.resolved)) {
      throw new ArchivedRepositoryError(normalized.resolved, parseGitHubRepoSlug(normalized.resolved) ?? normalized.resolved);
    }
    const reposRoot = path.join(wsDir, ".groundwork", "repos");
    fs.mkdirSync(reposRoot, { recursive: true });
    repoAbsPath = path.join(reposRoot, resolvedRepoKey);
    if (!fs.existsSync(repoAbsPath)) {
      const cloneArgs = ["clone"];
      if (branch) cloneArgs.push("--branch", branch);
      cloneArgs.push(normalized.resolved, repoAbsPath);
      execFileSync("git", cloneArgs, { stdio: ["ignore", "pipe", "pipe"] });
      cloned = true;
    }
    remoteUrl = normalized.resolved;
  }

  const detectedBranch =
    branch ||
    runGit(repoAbsPath, ["symbolic-ref", "--short", "HEAD"]) ||
    "main";

  for (const d of [
    "systems",
    "externals",
    "flows",
    "plans",
    "evidence",
    "unassigned/stores",
    "unassigned/topics",
  ]) {
    fs.mkdirSync(path.join(projectDir, d), { recursive: true });
  }

  const repoEntry: Record<string, string> = {
    path: repoAbsPath,
    ...(remoteUrl ? { remote: remoteUrl } : {}),
    default_branch: detectedBranch,
  };

  const projectYamlObj = {
    schema_version: 1,
    id: projectId,
    name: displayName,
    repos: {
      [resolvedRepoKey]: repoEntry,
    },
  };
  fs.writeFileSync(projectYamlPath, yaml.dump(projectYamlObj, { lineWidth: 120, noRefs: true }), "utf8");

  // Update workspace.yaml projects list
  const existingProjects = Array.isArray(wsMeta.projects) ? [...wsMeta.projects] : [];
  if (!existingProjects.includes(projectId)) {
    existingProjects.push(projectId);
    const updatedWs = {
      ...wsMeta,
      projects: existingProjects,
    };
    fs.writeFileSync(
      path.join(wsDir, "workspace.yaml"),
      yaml.dump(updatedWs, { lineWidth: 120, noRefs: true }),
      "utf8",
    );
  }

  let surfacesCount = 0;
  let scanned = false;
  if (!skipScan) {
    const outDir = path.join(projectDir, "evidence", resolvedRepoKey);
    const scanRes = await scanRepository(repoAbsPath, { outDir });
    surfacesCount = scanRes.inventory.summary.total_surfaces;
    scanned = true;
  }

  // Warm SQLite index for the new project
  loadSpace(projectDir);
  withSpaceStore(projectDir, () => undefined);

  return {
    workspace_id: wsMeta.id,
    project_id: projectId,
    name: displayName,
    project_dir: projectDir,
    repo_key: resolvedRepoKey,
    repo_path: repoAbsPath,
    cloned,
    scanned,
    surfaces_count: surfacesCount,
  };
}

/**
 * Enriches a RepoStatusEntry with branch, detached-HEAD, ahead/behind origin/<default_branch>,
 * working-tree dirty state, and detached submodule paths for `workspace status`.
 */
export function enrichRepoStatusWithGitDivergence(entry: RepoStatusEntry): EnrichedRepoStatusEntry {
  const localBranch = entry.current_branch ?? "HEAD";
  if (entry.status === "missing_path" || entry.status === "not_git_repo" || !fs.existsSync(entry.path)) {
    return {
      ...entry,
      local_branch: localBranch,
      detached_head: false,
      ahead_of_origin: 0,
      behind_origin: 0,
      dirty: false,
      submodules_detached: [],
    };
  }

  const symRef = runGit(entry.path, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const detachedHead = !symRef;
  const resolvedBranch = symRef ?? "HEAD";

  let aheadOfOrigin = 0;
  let behindOrigin = 0;
  const originRef = `origin/${entry.default_branch}`;
  const hasOriginRef = runGit(entry.path, ["rev-parse", "--verify", "--quiet", `refs/remotes/${originRef}`]);
  const compareRef = hasOriginRef ? originRef : entry.remote_head_commit;
  if (compareRef) {
    const lr = runGit(entry.path, ["rev-list", "--left-right", "--count", `HEAD...${compareRef}`]);
    if (lr) {
      const parts = lr.split(/\s+/);
      aheadOfOrigin = Number.parseInt(parts[0] ?? "0", 10) || 0;
      behindOrigin = Number.parseInt(parts[1] ?? "0", 10) || 0;
    }
  }

  const porcelain = runGit(entry.path, ["status", "--porcelain"]);
  const dirty = Boolean(porcelain && porcelain.length > 0);

  const submodulesDetached: string[] = [];
  const subStatus = runGit(entry.path, ["submodule", "status"]);
  if (subStatus) {
    for (const line of subStatus.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      const subRel = parts[1];
      if (!subRel) continue;
      const subDir = path.join(entry.path, subRel);
      if (fs.existsSync(subDir)) {
        const subSym = runGit(subDir, ["symbolic-ref", "--short", "-q", "HEAD"]);
        if (!subSym) submodulesDetached.push(subRel);
      }
    }
  }

  return {
    ...entry,
    local_branch: resolvedBranch,
    detached_head: detachedHead,
    ahead_of_origin: aheadOfOrigin,
    behind_origin: behindOrigin,
    dirty,
    submodules_detached: submodulesDetached,
  };
}

export function formatRepoStatusLine(entry: EnrichedRepoStatusEntry): string {
  const badge =
    entry.status === "up_to_date"
      ? "✓"
      : entry.status === "missing_path" || entry.status === "not_git_repo" || entry.status === "archived"
        ? "✗"
        : "↻";

  const tags: string[] = [];
  if (entry.status !== "missing_path" && entry.status !== "not_git_repo" && entry.status !== "archived") {
    if (entry.detached_head) {
      tags.push(`DETACHED HEAD (default: ${entry.default_branch})`);
    } else if (entry.local_branch !== entry.default_branch) {
      tags.push(`branch=${entry.local_branch} (default: ${entry.default_branch})`);
    } else {
      tags.push(`branch=${entry.local_branch}`);
    }
    if (entry.ahead_of_origin > 0 || entry.behind_origin > 0) {
      const parts: string[] = [];
      if (entry.ahead_of_origin > 0) parts.push(`ahead ${entry.ahead_of_origin}`);
      if (entry.behind_origin > 0) parts.push(`behind ${entry.behind_origin}`);
      tags.push(`${parts.join(", ")} vs origin/${entry.default_branch}`);
    }
    if (entry.dirty) {
      tags.push("dirty");
    }
    if (entry.submodules_detached.length > 0) {
      tags.push(`submodules detached: ${entry.submodules_detached.join(", ")}`);
    }
  }

  const tagStr = tags.length > 0 ? ` (${tags.join("; ")})` : "";
  return `  ${badge} ${entry.repo_key} [${entry.status}]${tagStr} — ${entry.reason}`;
}
