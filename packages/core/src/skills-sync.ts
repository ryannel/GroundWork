import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface SkillManifestEntry {
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly version: string;
}

export interface SkillManifest {
  readonly schema_version: number;
  readonly skills: readonly SkillManifestEntry[];
}

export interface SkillsLockEntry {
  readonly version: string;
  readonly sha256: string;
  readonly target_path: string;
}

export interface SkillsLockfile {
  readonly schema_version: number;
  readonly synced_at: string;
  readonly skills: Record<string, SkillsLockEntry>;
}

export const AGENT_SKILL_SYMLINK_DIRS = [
  ".claude/skills",
  ".github/skills",
  ".gemini/skills",
  ".agent/skills",
] as const;

export interface SkillSymlinkStatus {
  readonly link_path: string;
  readonly target: string;
  readonly status: "created" | "unchanged" | "updated" | "per_skill" | "skipped";
}

export interface SyncSkillsResult {
  readonly source_dir: string;
  readonly target_dir: string;
  readonly lockfile_path: string;
  readonly written: readonly string[];
  readonly unchanged: readonly string[];
  readonly symlinks: readonly SkillSymlinkStatus[];
  readonly total: number;
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Locates the GroundWork repository's canonical `skills/` directory containing `manifest.json`.
 */
export function resolveBundledSkillsDir(startDir: string): string {
  let cur = path.resolve(startDir);
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(cur, "skills", "manifest.json");
    if (fs.existsSync(candidate)) {
      return path.join(cur, "skills");
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error(`Could not locate bundled GroundWork skills/manifest.json starting from ${startDir}`);
}

function tryLstat(p: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(p);
  } catch {
    return undefined;
  }
}

function ensureAgentSkillSymlinks(
  absWorkspace: string,
  canonicalSkillsDir: string,
  skillNames: readonly string[],
  dryRun: boolean,
): SkillSymlinkStatus[] {
  const symlinkType = process.platform === "win32" ? "junction" : "dir";
  const statuses: SkillSymlinkStatus[] = [];

  for (const relLink of AGENT_SKILL_SYMLINK_DIRS) {
    const linkAbs = path.join(absWorkspace, relLink);
    const parentAbs = path.dirname(linkAbs);
    const expectedTarget = path.relative(parentAbs, canonicalSkillsDir);
    const stat = tryLstat(linkAbs);

    if (!stat) {
      if (!dryRun) {
        fs.mkdirSync(parentAbs, { recursive: true });
        fs.symlinkSync(expectedTarget, linkAbs, symlinkType);
      }
      statuses.push({ link_path: relLink, target: expectedTarget, status: "created" });
      continue;
    }

    if (stat.isSymbolicLink()) {
      const currentTarget = fs.readlinkSync(linkAbs);
      if (currentTarget === expectedTarget) {
        statuses.push({ link_path: relLink, target: expectedTarget, status: "unchanged" });
      } else {
        if (!dryRun) {
          fs.unlinkSync(linkAbs);
          fs.symlinkSync(expectedTarget, linkAbs, symlinkType);
        }
        statuses.push({ link_path: relLink, target: expectedTarget, status: "updated" });
      }
      continue;
    }

    if (stat.isDirectory()) {
      // Preserve existing user-managed skill directories by symlinking each GroundWork skill inside them.
      for (const skillName of skillNames) {
        const skillLinkAbs = path.join(linkAbs, skillName);
        const skillTarget = path.relative(linkAbs, path.join(canonicalSkillsDir, skillName));
        const skillStat = tryLstat(skillLinkAbs);
        if (!skillStat) {
          if (!dryRun) {
            fs.symlinkSync(skillTarget, skillLinkAbs, symlinkType);
          }
        } else if (skillStat.isSymbolicLink() && fs.readlinkSync(skillLinkAbs) !== skillTarget) {
          if (!dryRun) {
            fs.unlinkSync(skillLinkAbs);
            fs.symlinkSync(skillTarget, skillLinkAbs, symlinkType);
          }
        }
      }
      statuses.push({ link_path: relLink, target: expectedTarget, status: "per_skill" });
      continue;
    }

    statuses.push({ link_path: relLink, target: expectedTarget, status: "skipped" });
  }

  return statuses;
}

/**
 * Copies the bundled GroundWork skills into `<workspaceDir>/.agents/skills/`,
 * links agent-specific skill directories (`.claude/skills`, `.github/skills`,
 * `.gemini/skills`, `.agent/skills`) to `../.agents/skills`, and writes
 * `<workspaceDir>/.groundwork/skills-lock.json`.
 */
export function syncSkillsToWorkspace(
  workspaceDir: string,
  options?: { readonly skillsDir?: string; readonly dryRun?: boolean },
): SyncSkillsResult {
  const absWorkspace = path.resolve(workspaceDir);
  const skillsDir = options?.skillsDir ? path.resolve(options.skillsDir) : resolveBundledSkillsDir(import.meta.dirname);
  const manifestPath = path.join(skillsDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as SkillManifest;

  const targetBase = path.join(absWorkspace, ".agents", "skills");
  const lockDir = path.join(absWorkspace, ".groundwork");
  const lockfilePath = path.join(lockDir, "skills-lock.json");

  const written: string[] = [];
  const unchanged: string[] = [];
  const lockSkills: Record<string, SkillsLockEntry> = {};

  for (const entry of manifest.skills) {
    const srcPath = path.join(skillsDir, entry.name, "SKILL.md");
    const content = fs.readFileSync(srcPath, "utf8");
    const hash = sha256Text(content);
    const dstDir = path.join(targetBase, entry.name);
    const dstPath = path.join(dstDir, "SKILL.md");
    const relTarget = path.relative(absWorkspace, dstPath);

    let same = false;
    if (fs.existsSync(dstPath)) {
      const existing = fs.readFileSync(dstPath, "utf8");
      if (sha256Text(existing) === hash) {
        same = true;
      }
    }

    if (same) {
      unchanged.push(entry.name);
    } else {
      written.push(entry.name);
      if (!options?.dryRun) {
        fs.mkdirSync(dstDir, { recursive: true });
        fs.writeFileSync(dstPath, content, "utf8");
      }
    }

    lockSkills[entry.name] = {
      version: entry.version,
      sha256: hash,
      target_path: relTarget,
    };
  }

  const symlinks = ensureAgentSkillSymlinks(
    absWorkspace,
    targetBase,
    manifest.skills.map((s) => s.name),
    Boolean(options?.dryRun),
  );

  if (!options?.dryRun) {
    fs.mkdirSync(lockDir, { recursive: true });
    const lockfile: SkillsLockfile = {
      schema_version: 1,
      synced_at: new Date().toISOString(),
      skills: lockSkills,
    };
    fs.writeFileSync(lockfilePath, `${JSON.stringify(lockfile, null, 2)}\n`, "utf8");
  }

  return {
    source_dir: skillsDir,
    target_dir: targetBase,
    lockfile_path: lockfilePath,
    written,
    unchanged,
    symlinks,
    total: manifest.skills.length,
  };
}
