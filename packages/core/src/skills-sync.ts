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

export interface SyncSkillsResult {
  readonly source_dir: string;
  readonly target_dir: string;
  readonly lockfile_path: string;
  readonly written: readonly string[];
  readonly unchanged: readonly string[];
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

/**
 * Copies the bundled GroundWork non-plan skills into `<workspaceDir>/.agents/skills/`
 * and writes `<workspaceDir>/.groundwork/skills-lock.json`.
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
    total: manifest.skills.length,
  };
}
