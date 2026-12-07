import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import type {
  CapabilityAmendment,
  CapabilityFile,
  CapabilityRevisionFile,
  CapabilityRevisionSummary,
  CapabilityRootRevisionMeta,
  SpaceConfig,
} from "@groundwork/schema";
import { evaluateCapabilityRevision } from "./capability-check.js";
import {
  computeAmendmentAffectsFromDiff,
  diffCapabilitySnapshots,
  type CapabilitySemanticDiff,
} from "./capability-revision-diff.js";
import {
  computeCapabilityTreeSha256,
  listCapabilitySnapshotFiles,
} from "./capability-tree-hash.js";
import { IncrementalFileCache } from "./file-cache.js";
import { loadSpace } from "./loader.js";
import type { LoadedCapability, LoadedCapabilityRevision } from "./model.js";

export { computeCapabilityTreeSha256, listCapabilitySnapshotFiles } from "./capability-tree-hash.js";

// ── Constants ───────────────────────────────────────────────────────────────

export const RESERVED_REVISION_SLUGS = new Set([
  "accepted",
  "current",
  "root",
  "latest",
  "initial",
]);

const VALID_REV_SLUG_RE = /^[a-z0-9][a-z0-9._-]*$/;

// ── GitHub Remote & UI URL Detection (zero subprocess) ──────────────────────

export interface WorkspaceGitHubMeta {
  readonly repo?: string;
  readonly issues_url?: string;
  readonly ui_url?: string;
}

function parseGitHubRepoFromRemoteUrl(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return undefined;

  // git@github.com:owner/repo.git
  const scpMatch = trimmed.match(/^[^@]+@github\.com:([^/]+\/[^/\s]+?)(?:\.git)?\/?$/i);
  if (scpMatch) return scpMatch[1]!;

  // https://github.com/owner/repo(.git) or ssh://git@github.com/owner/repo(.git)
  const urlMatch = trimmed.match(/^(?:https?|ssh):\/\/(?:[^@/\s]+@)?github\.com\/([^/]+\/[^/\s]+?)(?:\.git)?\/?$/i);
  if (urlMatch) return urlMatch[1]!;

  return undefined;
}

function findGitConfigPath(startDir: string): string | undefined {
  let current = path.resolve(startDir);
  while (true) {
    const dotGit = path.join(current, ".git");
    if (fs.existsSync(dotGit)) {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) {
        const cfg = path.join(dotGit, "config");
        return fs.existsSync(cfg) ? cfg : undefined;
      }
      if (stat.isFile()) {
        // Worktree / submodule pointer: `gitdir: <path>`
        const content = fs.readFileSync(dotGit, "utf8");
        const match = content.match(/^gitdir:\s*(.+)$/m);
        if (match) {
          const gitDir = path.resolve(current, match[1]!.trim());
          // Check commondir for worktrees (remotes live in common gitdir/config)
          const commonDirFile = path.join(gitDir, "commondir");
          if (fs.existsSync(commonDirFile) && fs.statSync(commonDirFile).isFile()) {
            const relCommon = fs.readFileSync(commonDirFile, "utf8").trim();
            const commonConfig = path.resolve(gitDir, relCommon, "config");
            if (fs.existsSync(commonConfig)) return commonConfig;
          }
          const directConfig = path.join(gitDir, "config");
          if (fs.existsSync(directConfig)) return directConfig;
        }
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

function parseOriginUrlFromGitConfig(configContent: string): string | undefined {
  const lines = configContent.split(/\r?\n/);
  let inOrigin = false;
  for (const line of lines) {
    const section = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (section) {
      const header = section[1]!.trim();
      inOrigin = /^remote\s+"origin"$/i.test(header);
      continue;
    }
    if (inOrigin) {
      const urlMatch = line.match(/^\s*url\s*=\s*(.+?)\s*$/);
      if (urlMatch) return urlMatch[1]!.trim();
    }
  }
  return undefined;
}

/**
 * Detects GitHub repository metadata and Studio UI URL for a workspace without spawning git.
 * Priority: explicit `config.github` / `config.ui_url` -> `.git/config` `[remote "origin"]` -> `GITHUB_REPOSITORY` env var.
 */
export function detectWorkspaceGitHubMeta(
  spaceDir: string,
  config?: Pick<SpaceConfig, "github" | "ui_url">,
): WorkspaceGitHubMeta {
  let repo = config?.github?.repo?.trim() || undefined;
  let issuesUrl = config?.github?.issues_url?.trim() || undefined;
  const uiUrl = config?.ui_url?.trim() || undefined;

  if (!repo) {
    const gitConfigPath = findGitConfigPath(spaceDir);
    if (gitConfigPath) {
      try {
        const cfgText = fs.readFileSync(gitConfigPath, "utf8");
        const originUrl = parseOriginUrlFromGitConfig(cfgText);
        if (originUrl) {
          repo = parseGitHubRepoFromRemoteUrl(originUrl);
        }
      } catch {
        // Ignore unreadable git config
      }
    }
  }

  if (!repo && process.env.GITHUB_REPOSITORY) {
    const envRepo = process.env.GITHUB_REPOSITORY.trim();
    if (/^[^/\s]+\/[^/\s]+$/.test(envRepo)) {
      repo = envRepo;
    }
  }

  if (!issuesUrl && repo) {
    issuesUrl = `https://github.com/${repo}/issues`;
  }

  return {
    ...(repo ? { repo } : {}),
    ...(issuesUrl ? { issues_url: issuesUrl } : {}),
    ...(uiUrl ? { ui_url: uiUrl } : {}),
  };
}

// ── File Helpers ────────────────────────────────────────────────────────────

function copySnapshotFiles(fromDir: string, toDir: string): string[] {
  const files = listCapabilitySnapshotFiles(fromDir);
  fs.mkdirSync(toDir, { recursive: true });
  for (const relPosix of files) {
    const src = path.join(fromDir, ...relPosix.split("/"));
    const dst = path.join(toDir, ...relPosix.split("/"));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  return files;
}

function removeSnapshotFiles(dir: string): void {
  const files = listCapabilitySnapshotFiles(dir);
  for (const relPosix of files) {
    const full = path.join(dir, ...relPosix.split("/"));
    if (fs.existsSync(full)) {
      fs.rmSync(full, { force: true });
    }
  }
}

function writeYamlFile(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const dumped = yaml.dump(data, { lineWidth: 120, noRefs: true, sortKeys: false });
  fs.writeFileSync(filePath, dumped, "utf8");
}

function loadCapabilityOrThrow(spaceDir: string, capSlug: string): {
  space: ReturnType<typeof loadSpace>;
  cap: LoadedCapability;
} {
  const space = loadSpace(spaceDir, new IncrementalFileCache());
  const cap = space.capabilities.find((c) => c.slug === capSlug || c.id === capSlug);
  if (!cap) {
    throw new Error(`Capability '${capSlug}' not found in ${path.resolve(spaceDir)}.`);
  }
  return { space, cap };
}

function findRevisionOrThrow(cap: LoadedCapability, revSlug: string): LoadedCapabilityRevision {
  const rev = cap.revisions.find((r) => r.meta.id === revSlug || path.basename(r.dir) === revSlug);
  if (!rev) {
    throw new Error(`Revision '${revSlug}' not found on capability '${cap.slug}'.`);
  }
  return rev;
}

// ── 1. Propose ──────────────────────────────────────────────────────────────

export interface ProposeCapabilityRevisionOptions {
  readonly spaceDir: string;
  readonly capSlug: string;
  readonly revSlug: string;
  readonly summary: string;
  readonly author: string;
  readonly issue?: string;
  readonly proposePr?: string;
  readonly createdAt?: string;
}

export interface ProposeCapabilityRevisionResult {
  readonly capability_id: string;
  readonly capability_slug: string;
  readonly revision_id: string;
  readonly dir: string;
  readonly meta: CapabilityRevisionFile;
  readonly copied_files: readonly string[];
}

export function proposeCapabilityRevision(
  opts: ProposeCapabilityRevisionOptions,
): ProposeCapabilityRevisionResult {
  const revSlug = opts.revSlug.trim();
  if (!revSlug || !VALID_REV_SLUG_RE.test(revSlug)) {
    throw new Error(
      `Invalid revision slug '${opts.revSlug}'. Must match /^[a-z0-9][a-z0-9._-]*$/ (lowercase alphanumeric, dashes, dots, underscores).`,
    );
  }
  if (RESERVED_REVISION_SLUGS.has(revSlug.toLowerCase())) {
    throw new Error(
      `Revision slug '${revSlug}' is reserved. Reserved names: ${[...RESERVED_REVISION_SLUGS].join(", ")}.`,
    );
  }
  if (!opts.summary.trim()) {
    throw new Error("Revision summary must be non-empty.");
  }
  if (!opts.author.trim()) {
    throw new Error("Revision author must be non-empty.");
  }

  const { cap } = loadCapabilityOrThrow(opts.spaceDir, opts.capSlug);

  if (cap.manifest.revision?.id === revSlug) {
    throw new Error(`Revision '${revSlug}' is already the current accepted revision on '${cap.slug}'.`);
  }
  const revDir = path.join(cap.dir, "revisions", revSlug);
  if (fs.existsSync(revDir)) {
    throw new Error(`Revision '${revSlug}' already exists on capability '${cap.slug}'.`);
  }

  const baseRevId = cap.manifest.revision?.id ?? "initial";
  const baseTreeSha = computeCapabilityTreeSha256(cap.dir);
  const copiedFiles = copySnapshotFiles(cap.dir, revDir);

  const meta: CapabilityRevisionFile = {
    schema_version: 2,
    id: revSlug,
    capability: cap.id,
    status: "in_review",
    base_rev_id: baseRevId,
    base_tree_sha256: baseTreeSha,
    summary: opts.summary.trim(),
    author: opts.author.trim(),
    created_at: opts.createdAt ?? new Date().toISOString(),
    ...(opts.issue?.trim() ? { issue: opts.issue.trim() } : {}),
    ...(opts.proposePr?.trim() ? { propose_pr: opts.proposePr.trim() } : {}),
  };

  writeYamlFile(path.join(revDir, "revision.yaml"), meta);

  return {
    capability_id: cap.id,
    capability_slug: cap.slug,
    revision_id: revSlug,
    dir: revDir,
    meta,
    copied_files: copiedFiles,
  };
}

// ── 2. List ─────────────────────────────────────────────────────────────────

export interface CapabilityRevisionListResult {
  readonly capability_id: string;
  readonly capability_slug: string;
  readonly accepted: CapabilityRevisionSummary;
  readonly revisions: readonly CapabilityRevisionSummary[];
}

export function listCapabilityRevisions(cap: LoadedCapability): CapabilityRevisionListResult {
  const rootMeta = cap.manifest.revision;
  const accepted: CapabilityRevisionSummary = {
    id: rootMeta?.id ?? "initial",
    status: "accepted",
    ...(rootMeta?.seq !== undefined ? { seq: rootMeta.seq } : {}),
    base_rev_id: rootMeta?.id ?? "initial",
    base_tree_sha256: cap.tree_sha256,
    is_stale: false,
    summary: rootMeta?.summary ?? "Current accepted capability specification",
    author: "accepted",
    created_at: rootMeta?.accepted_at ?? "",
    ...(rootMeta?.issue ? { issue: rootMeta.issue } : {}),
    ...(rootMeta?.pr ? { propose_pr: rootMeta.pr } : {}),
  };

  const summaries: CapabilityRevisionSummary[] = cap.revisions.map((rev) => {
    const diff = diffCapabilitySnapshots(cap, rev.snapshot, {
      baseDir: cap.dir,
      targetDir: rev.dir,
    });
    return {
      id: rev.meta.id,
      status: rev.meta.status,
      ...(rev.meta.seq !== undefined ? { seq: rev.meta.seq } : {}),
      base_rev_id: rev.meta.base_rev_id,
      base_tree_sha256: rev.meta.base_tree_sha256,
      is_stale: rev.is_stale,
      summary: rev.meta.summary,
      author: rev.meta.author,
      created_at: rev.meta.created_at,
      ...(rev.meta.issue ? { issue: rev.meta.issue } : {}),
      ...(rev.meta.propose_pr ? { propose_pr: rev.meta.propose_pr } : {}),
      ...(rev.meta.decided_at ? { decided_at: rev.meta.decided_at } : {}),
      ...(rev.meta.decided_by ? { decided_by: rev.meta.decided_by } : {}),
      ...(rev.meta.decision_note ? { decision_note: rev.meta.decision_note } : {}),
      ...(rev.meta.superseded_by ? { superseded_by: rev.meta.superseded_by } : {}),
      changed_tabs: diff.summary.changed_tabs,
      changed_count: diff.summary.total_changes,
    };
  });

  // Sort: in_review first (newest first), then others by seq desc / created_at desc
  summaries.sort((a, b) => {
    if (a.status === "in_review" && b.status !== "in_review") return -1;
    if (b.status === "in_review" && a.status !== "in_review") return 1;
    if (a.seq !== undefined && b.seq !== undefined && a.seq !== b.seq) return b.seq - a.seq;
    return b.created_at.localeCompare(a.created_at);
  });

  return {
    capability_id: cap.id,
    capability_slug: cap.slug,
    accepted,
    revisions: summaries,
  };
}

// ── 3. Rebase ───────────────────────────────────────────────────────────────

export interface RebaseCapabilityRevisionOptions {
  readonly spaceDir: string;
  readonly capSlug: string;
  readonly revSlug: string;
  readonly dryRun?: boolean;
}

export interface RebaseCapabilityRevisionResult {
  readonly capability_id: string;
  readonly revision_id: string;
  readonly rebased: boolean;
  readonly already_up_to_date: boolean;
  readonly dry_run: boolean;
  readonly old_base_rev_id: string;
  readonly new_base_rev_id: string;
  readonly new_base_tree_sha256: string;
  readonly updated_files: readonly string[];
  readonly conflicts: readonly string[];
}

export function rebaseCapabilityRevision(
  opts: RebaseCapabilityRevisionOptions,
): RebaseCapabilityRevisionResult {
  const { cap } = loadCapabilityOrThrow(opts.spaceDir, opts.capSlug);
  const rev = findRevisionOrThrow(cap, opts.revSlug);

  if (rev.meta.status !== "in_review") {
    throw new Error(
      `Cannot rebase revision '${rev.meta.id}' with status '${rev.meta.status}'. Only 'in_review' revisions can be rebased.`,
    );
  }

  const newBaseRevId = cap.manifest.revision?.id ?? "initial";
  const newBaseTreeSha = cap.tree_sha256;

  if (rev.meta.base_tree_sha256 === newBaseTreeSha) {
    return {
      capability_id: cap.id,
      revision_id: rev.meta.id,
      rebased: false,
      already_up_to_date: true,
      dry_run: Boolean(opts.dryRun),
      old_base_rev_id: rev.meta.base_rev_id,
      new_base_rev_id: newBaseRevId,
      new_base_tree_sha256: newBaseTreeSha,
      updated_files: [],
      conflicts: [],
    };
  }

  const baseDirCandidate = path.join(cap.dir, "revisions", rev.meta.base_rev_id);
  const hasArchivedBase = fs.existsSync(baseDirCandidate) && fs.statSync(baseDirCandidate).isDirectory();

  const baseFiles = new Set(hasArchivedBase ? listCapabilitySnapshotFiles(baseDirCandidate) : []);
  const rootFiles = new Set(listCapabilitySnapshotFiles(cap.dir));
  const revFiles = new Set(listCapabilitySnapshotFiles(rev.dir));
  const allFiles = [...new Set([...baseFiles, ...rootFiles, ...revFiles])].sort();

  const updatedFiles: string[] = [];
  const conflicts: string[] = [];
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-rev-rebase-"));

  try {
    const emptyBaseFile = path.join(tempDir, "empty-base");
    fs.writeFileSync(emptyBaseFile, "", "utf8");

    for (const relPosix of allFiles) {
      const basePath = path.join(baseDirCandidate, ...relPosix.split("/"));
      const rootPath = path.join(cap.dir, ...relPosix.split("/"));
      const revPath = path.join(rev.dir, ...relPosix.split("/"));

      const baseExists = hasArchivedBase && fs.existsSync(basePath);
      const rootExists = fs.existsSync(rootPath);
      const revExists = fs.existsSync(revPath);

      const baseContent = baseExists ? fs.readFileSync(basePath, "utf8") : undefined;
      const rootContent = rootExists ? fs.readFileSync(rootPath, "utf8") : undefined;
      const revContent = revExists ? fs.readFileSync(revPath, "utf8") : undefined;

      // Both identical already -> nothing to do
      if (rootContent === revContent) continue;

      // Root didn't change this file relative to base -> keep revision's version
      if (hasArchivedBase && baseContent === rootContent) continue;

      // Revision didn't change this file relative to base -> take root's version
      if (hasArchivedBase && baseContent === revContent) {
        updatedFiles.push(relPosix);
        if (!opts.dryRun) {
          if (rootExists) {
            fs.mkdirSync(path.dirname(revPath), { recursive: true });
            fs.copyFileSync(rootPath, revPath);
          } else if (revExists) {
            fs.rmSync(revPath, { force: true });
          }
        }
        continue;
      }

      // File added only in root (not in rev, not in base) -> copy from root
      if (!baseExists && rootExists && !revExists) {
        updatedFiles.push(relPosix);
        if (!opts.dryRun) {
          fs.mkdirSync(path.dirname(revPath), { recursive: true });
          fs.copyFileSync(rootPath, revPath);
        }
        continue;
      }

      // File exists only in rev (not in root) -> keep rev's addition
      if (!rootExists && revExists && !baseExists) {
        continue;
      }

      // Both modified (or no archived base): run 3-way `git merge-file`
      if (rootExists && revExists) {
        const mergeBase = baseExists ? basePath : emptyBaseFile;
        const mergeRes = spawnSync(
          "git",
          [
            "merge-file",
            "-p",
            "-L",
            `revision:${rev.meta.id}`,
            "-L",
            `base:${rev.meta.base_rev_id}`,
            "-L",
            `accepted:${newBaseRevId}`,
            revPath,
            mergeBase,
            rootPath,
          ],
          { encoding: "utf8" },
        );

        if (mergeRes.error) {
          throw new Error(`Failed to execute 'git merge-file' during rebase: ${mergeRes.error.message}`);
        }

        const mergedOutput = mergeRes.stdout ?? "";
        if (mergeRes.status === 0) {
          updatedFiles.push(relPosix);
          if (!opts.dryRun) {
            fs.writeFileSync(revPath, mergedOutput, "utf8");
          }
        } else {
          conflicts.push(relPosix);
          if (!opts.dryRun) {
            fs.writeFileSync(revPath, mergedOutput, "utf8");
          }
        }
      } else {
        // Delete/modify conflict
        conflicts.push(relPosix);
      }
    }

    if (!opts.dryRun && conflicts.length === 0) {
      const updatedMeta: CapabilityRevisionFile = {
        ...rev.meta,
        base_rev_id: newBaseRevId,
        base_tree_sha256: newBaseTreeSha,
      };
      writeYamlFile(path.join(rev.dir, "revision.yaml"), updatedMeta);
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    capability_id: cap.id,
    revision_id: rev.meta.id,
    rebased: conflicts.length === 0,
    already_up_to_date: false,
    dry_run: Boolean(opts.dryRun),
    old_base_rev_id: rev.meta.base_rev_id,
    new_base_rev_id: newBaseRevId,
    new_base_tree_sha256: newBaseTreeSha,
    updated_files: updatedFiles,
    conflicts,
  };
}

// ── 4. Accept ───────────────────────────────────────────────────────────────

export interface AcceptCapabilityRevisionOptions {
  readonly spaceDir: string;
  readonly capSlug: string;
  readonly revSlug: string;
  readonly decidedBy?: string;
  readonly note?: string;
  readonly pr?: string;
  readonly acceptedAt?: string;
  readonly dryRun?: boolean;
}

export interface AcceptCapabilityRevisionResult {
  readonly capability_id: string;
  readonly capability_slug: string;
  readonly revision_id: string;
  readonly seq: number;
  readonly archived_root_rev_id: string;
  readonly amendment: CapabilityAmendment;
  readonly diff: CapabilitySemanticDiff;
  readonly dry_run: boolean;
}

export function acceptCapabilityRevision(
  opts: AcceptCapabilityRevisionOptions,
): AcceptCapabilityRevisionResult {
  const { space, cap } = loadCapabilityOrThrow(opts.spaceDir, opts.capSlug);
  const rev = findRevisionOrThrow(cap, opts.revSlug);

  if (rev.meta.status !== "in_review") {
    throw new Error(
      `Cannot accept revision '${rev.meta.id}' with status '${rev.meta.status}'. Only 'in_review' revisions can be accepted.`,
    );
  }

  if (rev.meta.base_tree_sha256 !== cap.tree_sha256) {
    throw new Error(
      `Cannot accept stale revision '${rev.meta.id}': base_tree_sha256 (${rev.meta.base_tree_sha256.slice(0, 12)}) does not match current accepted root (${cap.tree_sha256.slice(0, 12)}). Rebase first.`,
    );
  }

  const evalReport = evaluateCapabilityRevision(space, cap, rev);
  if (!evalReport.passed) {
    const summary = evalReport.errors.map((e) => `[${e.code}] ${e.message}`).join("; ");
    throw new Error(
      `Cannot accept revision '${rev.meta.id}': validation failed with ${evalReport.errors.length} error(s): ${summary}`,
    );
  }

  const diff = diffCapabilitySnapshots(cap, rev.snapshot, {
    baseDir: cap.dir,
    targetDir: rev.dir,
  });
  const affects = computeAmendmentAffectsFromDiff(diff);

  const prevSeq = cap.manifest.revision?.seq ?? 0;
  const maxAmendmentRev = Math.max(0, ...(cap.manifest.amendments ?? []).map((a) => a.rev));
  const nextSeq = Math.max(prevSeq, maxAmendmentRev) + 1;

  const oldRevId = cap.manifest.revision?.id ?? "initial";
  const now = opts.acceptedAt ?? new Date().toISOString();
  const decidedBy = opts.decidedBy?.trim() || "reviewer";

  const amendment: CapabilityAmendment = {
    rev: nextSeq,
    at: now,
    summary: rev.meta.summary,
    affects: affects.length > 0 ? affects : ["brief"],
  };

  if (opts.dryRun) {
    return {
      capability_id: cap.id,
      capability_slug: cap.slug,
      revision_id: rev.meta.id,
      seq: nextSeq,
      archived_root_rev_id: oldRevId,
      amendment,
      diff,
      dry_run: true,
    };
  }

  // 1. Archive old root into revisions/<oldRevId>/
  const archiveDir = path.join(cap.dir, "revisions", oldRevId);
  copySnapshotFiles(cap.dir, archiveDir);
  const archivedMeta: CapabilityRevisionFile = {
    schema_version: 2,
    id: oldRevId,
    capability: cap.id,
    status: "superseded",
    ...(cap.manifest.revision?.seq !== undefined ? { seq: cap.manifest.revision.seq } : {}),
    base_rev_id: oldRevId,
    base_tree_sha256: cap.tree_sha256,
    summary: cap.manifest.revision?.summary ?? "Archived accepted capability snapshot",
    author: decidedBy,
    created_at: cap.manifest.revision?.accepted_at ?? now,
    ...(cap.manifest.revision?.issue ? { issue: cap.manifest.revision.issue } : {}),
    ...(cap.manifest.revision?.pr ? { propose_pr: cap.manifest.revision.pr } : {}),
    decided_at: now,
    decided_by: decidedBy,
    ...(opts.note?.trim() ? { decision_note: opts.note.trim() } : {}),
    superseded_by: rev.meta.id,
  };
  writeYamlFile(path.join(archiveDir, "revision.yaml"), archivedMeta);

  // 2. Promote revision files to root
  const promotedTreeSha = computeCapabilityTreeSha256(rev.dir);
  removeSnapshotFiles(cap.dir);
  copySnapshotFiles(rev.dir, cap.dir);

  // 3. Stamp root capability.yaml with revision meta + auto-appended amendment
  const rootManifestPath = path.join(cap.dir, "capability.yaml");
  const rawPromotedManifest = yaml.load(fs.readFileSync(rootManifestPath, "utf8")) as CapabilityFile;
  const prValue = opts.pr?.trim() || rev.meta.propose_pr;
  const rootRevMeta: CapabilityRootRevisionMeta = {
    id: rev.meta.id,
    seq: nextSeq,
    accepted_at: now,
    tree_sha256: promotedTreeSha,
    ...(rev.meta.issue ? { issue: rev.meta.issue } : {}),
    ...(prValue ? { pr: prValue } : {}),
    summary: rev.meta.summary,
  };

  const existingAmendments = rawPromotedManifest.amendments ?? [];
  const updatedManifest: CapabilityFile = {
    ...rawPromotedManifest,
    revision: rootRevMeta,
    amendments: [...existingAmendments, amendment],
  };
  writeYamlFile(rootManifestPath, updatedManifest);

  // 4. Remove promoted revisions/<revSlug>/ folder (root.manifest.revision.id === revSlug still resolves ?rev=<revSlug>)
  fs.rmSync(rev.dir, { recursive: true, force: true });

  return {
    capability_id: cap.id,
    capability_slug: cap.slug,
    revision_id: rev.meta.id,
    seq: nextSeq,
    archived_root_rev_id: oldRevId,
    amendment,
    diff,
    dry_run: false,
  };
}

// ── 5. Reject ───────────────────────────────────────────────────────────────

export interface RejectCapabilityRevisionOptions {
  readonly spaceDir: string;
  readonly capSlug: string;
  readonly revSlug: string;
  readonly decidedBy?: string;
  readonly note: string;
  readonly decidedAt?: string;
  readonly dryRun?: boolean;
}

export interface RejectCapabilityRevisionResult {
  readonly capability_id: string;
  readonly capability_slug: string;
  readonly revision_id: string;
  readonly status: "rejected";
  readonly meta: CapabilityRevisionFile;
  readonly dry_run: boolean;
}

export function rejectCapabilityRevision(
  opts: RejectCapabilityRevisionOptions,
): RejectCapabilityRevisionResult {
  if (!opts.note || !opts.note.trim()) {
    throw new Error("Rejecting a capability revision requires a non-empty 'note' explaining why.");
  }

  const { cap } = loadCapabilityOrThrow(opts.spaceDir, opts.capSlug);
  const rev = findRevisionOrThrow(cap, opts.revSlug);

  if (rev.meta.status !== "in_review") {
    throw new Error(
      `Cannot reject revision '${rev.meta.id}' with status '${rev.meta.status}'. Only 'in_review' revisions can be rejected.`,
    );
  }

  const updatedMeta: CapabilityRevisionFile = {
    ...rev.meta,
    status: "rejected",
    decided_at: opts.decidedAt ?? new Date().toISOString(),
    decided_by: opts.decidedBy?.trim() || "reviewer",
    decision_note: opts.note.trim(),
  };

  if (!opts.dryRun) {
    writeYamlFile(path.join(rev.dir, "revision.yaml"), updatedMeta);
  }

  return {
    capability_id: cap.id,
    capability_slug: cap.slug,
    revision_id: rev.meta.id,
    status: "rejected",
    meta: updatedMeta,
    dry_run: Boolean(opts.dryRun),
  };
}
