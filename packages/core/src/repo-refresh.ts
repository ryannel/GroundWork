import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SCANNER_VERSION, isGitHubRepoArchived, scanRepository } from "@groundwork/scanner";
import { loadSpace } from "./loader.js";
import type { SpaceModel } from "./model.js";
import { syncSpaceFromEvidence, type ComponentSyncResult } from "./sync-evidence.js";

export type RepoFreshnessStatus =
  | "up_to_date"
  | "stale"
  | "remote_ahead"
  | "scanner_outdated"
  | "unscanned"
  | "archived"
  | "missing_path"
  | "not_git_repo";

export interface RepoStatusEntry {
  readonly repo_key: string;
  readonly path: string;
  readonly default_branch: string;
  readonly current_branch?: string;
  readonly dirty?: boolean;
  readonly scanned_commit?: string;
  readonly scanned_at?: string;
  readonly scanner_version?: string;
  readonly has_call_graph: boolean;
  readonly local_head_commit?: string;
  readonly remote_head_commit?: string;
  readonly commits_behind_local: number;
  readonly changed_files_count: number;
  readonly status: RepoFreshnessStatus;
  readonly reason: string;
}

export interface RepoRefreshItem {
  readonly repo_key: string;
  readonly action: "rescanned" | "skipped" | "error";
  readonly status_before: RepoFreshnessStatus;
  readonly pulled?: boolean;
  readonly pull_skipped_reason?: string;
  readonly before_commit?: string;
  readonly after_commit?: string;
  readonly surfaces_count?: number;
  readonly symbols_count?: number;
  readonly wrappers_count?: number;
  readonly incremental?: boolean;
  readonly changed_files_count?: number;
  readonly warnings?: readonly string[];
  readonly error?: string;
}

export interface WorkspaceRefreshResult {
  readonly space_id: string;
  readonly checked: number;
  readonly rescanned: number;
  readonly skipped: number;
  readonly errors: number;
  readonly items: readonly RepoRefreshItem[];
  readonly sync_results?: readonly ComponentSyncResult[];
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

function readGitRefsFast(repoDir: string): {
  readonly head?: string;
  readonly currentBranch?: string;
  readonly refs: Map<string, string>;
} | null {
  const out = runGit(repoDir, ["show-ref", "--head"]);
  if (out === undefined) return null;
  const refs = new Map<string, string>();
  for (const line of out.split("\n")) {
    const sp = line.indexOf(" ");
    if (sp > 0) refs.set(line.slice(sp + 1).trim(), line.slice(0, sp).trim());
  }
  const head = refs.get("HEAD");
  if (!head) return null;

  // Read current branch directly from .git/HEAD without spawning another process
  let currentBranch = "HEAD";
  try {
    const dotGit = path.join(repoDir, ".git");
    const stat = fs.statSync(dotGit);
    const headFile = stat.isDirectory() ? path.join(dotGit, "HEAD") : undefined;
    if (headFile && fs.existsSync(headFile)) {
      const raw = fs.readFileSync(headFile, "utf8").trim();
      const m = raw.match(/^ref:\s+refs\/heads\/(.+)$/);
      if (m?.[1]) currentBranch = m[1];
    }
  } catch {
    // ignore
  }
  return { head, currentBranch, refs };
}

function resolveDefaultBranchFromRefs(
  refs: ReadonlyMap<string, string>,
  currentBranch: string | undefined,
  configured?: string,
): string {
  if (configured && configured.trim()) return configured.trim();
  for (const candidate of ["main", "master"]) {
    if (refs.has(`refs/heads/${candidate}`) || refs.has(`refs/remotes/origin/${candidate}`)) return candidate;
  }
  return currentBranch && currentBranch !== "HEAD" ? currentBranch : "main";
}

function queryRemoteHeadCommit(repoDir: string, branch: string): string | undefined {
  const out = runGit(repoDir, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`], 10_000);
  if (!out) return undefined;
  const firstLine = out.split("\n")[0]?.trim();
  const sha = firstLine?.split(/\s+/)[0];
  return sha && /^[a-f0-9]{40}$/i.test(sha) ? sha : undefined;
}

/**
 * Checks every configured repo in `workspace.yaml` (`repos:`) against its last scan in `evidence/<repo_key>/`.
 * Read-only: never mutates working trees. Pass `fetch: true` to query `origin/<default_branch>` via `git ls-remote`.
 */
export function checkWorkspaceRepos(
  space: SpaceModel,
  opts: {
    fetch?: boolean;
    repos?: readonly string[];
    checkArchived?: (remote: string) => boolean;
  } = {},
): RepoStatusEntry[] {
  const repos = space.config.repos ?? {};
  const filter = opts.repos && opts.repos.length > 0 ? new Set(opts.repos) : undefined;
  const archivedChecker = opts.checkArchived ?? (opts.fetch ? isGitHubRepoArchived : undefined);
  const entries: RepoStatusEntry[] = [];

  for (const [repoKey, cfg] of Object.entries(repos).sort(([a], [b]) => a.localeCompare(b))) {
    if (filter && !filter.has(repoKey)) continue;

    const resolvedPath = cfg.path ? path.resolve(space.root_dir, cfg.path) : "";
    const ev = space.evidence[repoKey];
    const scannedCommit = ev?.repository.commit;
    const scannedAt = ev?.repository.scanned_at;
    const scannerVersion = ev?.repository.scanner_version;
    const hasCallGraph = Boolean(ev?.call_graph);

    const configuredRemote = cfg.remote ?? ev?.repository.remote;
    if (archivedChecker && configuredRemote && archivedChecker(configuredRemote)) {
      entries.push({
        repo_key: repoKey,
        path: resolvedPath || "(unconfigured)",
        default_branch: cfg.default_branch ?? "main",
        ...(scannedCommit ? { scanned_commit: scannedCommit } : {}),
        ...(scannedAt ? { scanned_at: scannedAt } : {}),
        ...(scannerVersion ? { scanner_version: scannerVersion } : {}),
        has_call_graph: hasCallGraph,
        commits_behind_local: 0,
        changed_files_count: 0,
        status: "archived",
        reason: `Repository '${configuredRemote}' is archived on GitHub — remove it from workspace.yaml and the service map`,
      });
      continue;
    }

    if (!resolvedPath || !fs.existsSync(resolvedPath)) {
      entries.push({
        repo_key: repoKey,
        path: resolvedPath || "(unconfigured)",
        default_branch: cfg.default_branch ?? "main",
        ...(scannedCommit ? { scanned_commit: scannedCommit } : {}),
        ...(scannedAt ? { scanned_at: scannedAt } : {}),
        ...(scannerVersion ? { scanner_version: scannerVersion } : {}),
        has_call_graph: hasCallGraph,
        commits_behind_local: 0,
        changed_files_count: 0,
        status: "missing_path",
        reason: resolvedPath ? `Local checkout not found at ${resolvedPath}` : "No local path configured in workspace.yaml",
      });
      continue;
    }

    const refInfo = readGitRefsFast(resolvedPath);
    if (!refInfo?.head) {
      entries.push({
        repo_key: repoKey,
        path: resolvedPath,
        default_branch: cfg.default_branch ?? "main",
        ...(scannedCommit ? { scanned_commit: scannedCommit } : {}),
        ...(scannedAt ? { scanned_at: scannedAt } : {}),
        ...(scannerVersion ? { scanner_version: scannerVersion } : {}),
        has_call_graph: hasCallGraph,
        commits_behind_local: 0,
        changed_files_count: 0,
        status: "not_git_repo",
        reason: `Directory ${resolvedPath} is not a git repository`,
      });
      continue;
    }

    const headCommit = refInfo.head;
    const currentBranch = refInfo.currentBranch ?? "HEAD";
    const defaultBranch = resolveDefaultBranchFromRefs(refInfo.refs, currentBranch, cfg.default_branch);
    // Prefer the local default branch ref (e.g. refs/heads/main) if it exists, otherwise current HEAD
    const localDefaultCommit = refInfo.refs.get(`refs/heads/${defaultBranch}`) ?? headCommit;

    const remoteHeadCommit = opts.fetch
      ? queryRemoteHeadCommit(resolvedPath, defaultBranch)
      : refInfo.refs.get(`refs/remotes/origin/${defaultBranch}`);

    let commitsBehindLocal = 0;
    let changedFilesCount = 0;
    if (scannedCommit && scannedCommit !== localDefaultCommit) {
      const countRaw = runGit(resolvedPath, ["rev-list", "--count", `${scannedCommit}..${localDefaultCommit}`]);
      commitsBehindLocal = countRaw ? Number.parseInt(countRaw, 10) || 0 : 0;
      const diffRaw = runGit(resolvedPath, ["diff", "--name-only", `${scannedCommit}..${localDefaultCommit}`]);
      changedFilesCount = diffRaw ? diffRaw.split("\n").filter(Boolean).length : 0;
    }

    let status: RepoFreshnessStatus = "up_to_date";
    let reason = `Up to date at ${localDefaultCommit.slice(0, 12)} (${defaultBranch})`;

    if (!scannedCommit) {
      status = "unscanned";
      reason = `No evidence/${repoKey}/repository.json found`;
    } else if (remoteHeadCommit && remoteHeadCommit !== localDefaultCommit) {
      status = "remote_ahead";
      reason = `origin/${defaultBranch} (${remoteHeadCommit.slice(0, 12)}) differs from local ${defaultBranch} (${localDefaultCommit.slice(0, 12)})`;
    } else if (scannedCommit !== localDefaultCommit) {
      status = "stale";
      reason = `Local ${defaultBranch} moved ${scannedCommit.slice(0, 12)} -> ${localDefaultCommit.slice(0, 12)} (${commitsBehindLocal} commit(s), ${changedFilesCount} file(s) changed)`;
    } else if (scannerVersion !== SCANNER_VERSION || !hasCallGraph) {
      status = "scanner_outdated";
      reason = !hasCallGraph
        ? `Missing call-graph.json (scanned with ${scannerVersion ?? "unknown"}, current ${SCANNER_VERSION})`
        : `Scanner upgraded ${scannerVersion ?? "unknown"} -> ${SCANNER_VERSION}`;
    }

    entries.push({
      repo_key: repoKey,
      path: resolvedPath,
      default_branch: defaultBranch,
      current_branch: currentBranch,
      ...(scannedCommit ? { scanned_commit: scannedCommit } : {}),
      ...(scannedAt ? { scanned_at: scannedAt } : {}),
      ...(scannerVersion ? { scanner_version: scannerVersion } : {}),
      has_call_graph: hasCallGraph,
      local_head_commit: localDefaultCommit,
      ...(remoteHeadCommit ? { remote_head_commit: remoteHeadCommit } : {}),
      commits_behind_local: commitsBehindLocal,
      changed_files_count: changedFilesCount,
      status,
      reason,
    });
  }

  return entries;
}

/**
 * Selectively re-scans stale, unscanned, or scanner-outdated repos in `workspace.yaml`.
 * Optionally fast-forward pulls clean checkouts on their default branch (`pull: true`)
 * and runs deterministic `syncSpaceFromEvidence(..., { write: true })` afterwards (`sync: true`).
 */
export interface RepoRefreshProgress {
  readonly index: number;
  readonly total: number;
  readonly item: RepoRefreshItem;
  readonly duration_ms: number;
}

export async function refreshWorkspaceRepos(
  space: SpaceModel,
  opts: {
    fetch?: boolean;
    pull?: boolean;
    sync?: boolean;
    force?: boolean;
    repos?: readonly string[];
    checkArchived?: (remote: string) => boolean;
    onProgress?: (progress: RepoRefreshProgress) => void;
  } = {},
): Promise<WorkspaceRefreshResult> {
  const archivedChecker = opts.checkArchived ?? isGitHubRepoArchived;
  const statuses = checkWorkspaceRepos(space, {
    fetch: Boolean(opts.fetch || opts.pull),
    ...(opts.repos ? { repos: opts.repos } : {}),
    ...(opts.checkArchived ? { checkArchived: opts.checkArchived } : {}),
  });

  const items: RepoRefreshItem[] = [];
  let rescanned = 0;
  let skipped = 0;
  let errors = 0;
  const total = statuses.length;

  for (let i = 0; i < statuses.length; i++) {
    const entry = statuses[i]!;
    const t0 = Date.now();
    const recordItem = (item: RepoRefreshItem) => {
      items.push(item);
      opts.onProgress?.({ index: i + 1, total, item, duration_ms: Date.now() - t0 });
    };

    if (entry.status === "missing_path" || entry.status === "not_git_repo" || entry.status === "archived") {
      skipped++;
      recordItem({
        repo_key: entry.repo_key,
        action: "skipped",
        status_before: entry.status,
        error: entry.reason,
      });
      continue;
    }

    const needsScan =
      Boolean(opts.force) ||
      entry.status === "stale" ||
      entry.status === "remote_ahead" ||
      entry.status === "scanner_outdated" ||
      entry.status === "unscanned";

    if (!needsScan) {
      skipped++;
      recordItem({
        repo_key: entry.repo_key,
        action: "skipped",
        status_before: entry.status,
        before_commit: entry.scanned_commit,
        after_commit: entry.local_head_commit,
      });
      continue;
    }

    const cfgRemote = space.config.repos?.[entry.repo_key]?.remote ?? space.evidence[entry.repo_key]?.repository.remote;
    if (cfgRemote && archivedChecker(cfgRemote)) {
      skipped++;
      recordItem({
        repo_key: entry.repo_key,
        action: "skipped",
        status_before: "archived",
        error: `Repository '${cfgRemote}' is archived on GitHub — remove it from workspace.yaml and the service map`,
      });
      continue;
    }

    let pulled = false;
    let pull_skipped_reason: string | undefined;

    if (opts.pull && (entry.status === "remote_ahead" || opts.force)) {
      const isDirty = (runGit(entry.path, ["status", "--porcelain", "-uno"]) ?? "").length > 0;
      if (isDirty) {
        pull_skipped_reason = "Working tree has uncommitted changes; skipped git pull";
      } else if (entry.current_branch !== entry.default_branch) {
        pull_skipped_reason = `Checked out on '${entry.current_branch}' (not '${entry.default_branch}'); skipped git pull`;
      } else {
        const pullOut = runGit(entry.path, ["pull", "--ff-only", "origin", entry.default_branch], 30_000);
        if (pullOut !== undefined) {
          pulled = true;
        } else {
          pull_skipped_reason = `git pull --ff-only origin ${entry.default_branch} failed (diverged or offline)`;
        }
      }
    }

    try {
      const outDir = path.join(space.root_dir, "evidence", entry.repo_key);
      // Use incremental git-diff call-graph reuse when the repo was previously scanned with the current scanner
      // and only a bounded set of files changed since the pinned commit.
      let incrementalCallGraph:
        | { readonly previousCallGraph: NonNullable<SpaceModel["evidence"][string]["call_graph"]>; readonly changedFiles: ReadonlySet<string> }
        | undefined;
      const prevCg = space.evidence[entry.repo_key]?.call_graph;
      if (
        !opts.force &&
        prevCg &&
        entry.scanned_commit &&
        entry.status === "stale" &&
        entry.scanner_version === SCANNER_VERSION
      ) {
        const diffRaw = runGit(entry.path, ["diff", "--name-only", `${entry.scanned_commit}..HEAD`]);
        if (diffRaw !== undefined) {
          const changed = new Set(
            diffRaw
              .split("\n")
              .map((l) => l.trim().replace(/\\/g, "/"))
              .filter(Boolean),
          );
          if (changed.size > 0 && changed.size <= 500) {
            incrementalCallGraph = { previousCallGraph: prevCg, changedFiles: changed };
          }
        }
      }

      const scanRes = await scanRepository(entry.path, {
        outDir,
        checkArchived: archivedChecker,
        ...(incrementalCallGraph ? { incrementalCallGraph } : {}),
      });
      rescanned++;
      recordItem({
        repo_key: entry.repo_key,
        action: "rescanned",
        status_before: entry.status,
        ...(pulled ? { pulled: true } : {}),
        ...(pull_skipped_reason ? { pull_skipped_reason } : {}),
        ...(entry.scanned_commit ? { before_commit: entry.scanned_commit } : {}),
        after_commit: scanRes.repository.commit,
        surfaces_count: scanRes.inventory.summary.total_surfaces,
        symbols_count: scanRes.callGraph.symbols.length,
        wrappers_count: scanRes.callGraph.wrappers.length,
        ...(incrementalCallGraph ? { incremental: true, changed_files_count: incrementalCallGraph.changedFiles.size } : {}),
        ...(scanRes.warnings.length > 0 ? { warnings: scanRes.warnings } : {}),
      });
    } catch (err) {
      errors++;
      recordItem({
        repo_key: entry.repo_key,
        action: "error",
        status_before: entry.status,
        ...(entry.scanned_commit ? { before_commit: entry.scanned_commit } : {}),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let sync_results: ComponentSyncResult[] | undefined;
  if (opts.sync && rescanned > 0) {
    const reloaded = loadSpace(space.root_dir);
    sync_results = syncSpaceFromEvidence(reloaded, { write: true });
  }

  return {
    space_id: space.config.id,
    checked: statuses.length,
    rescanned,
    skipped,
    errors,
    items,
    ...(sync_results ? { sync_results } : {}),
  };
}
