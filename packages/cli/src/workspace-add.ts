import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { discoverWorkspaces, loadSpace, syncSkillsToWorkspace, withSpaceStore } from "@groundwork/core";
import { validateWorkspaceFile, validateWorkspacePointer, type WorkspaceFile, type WorkspacePointerFile } from "@groundwork/schema";

export interface AddWorkspaceOptions {
  readonly groundworkRoot: string;
  readonly source: string;
  readonly dirName?: string;
  readonly branch?: string;
}

export interface AddWorkspaceResult {
  readonly id: string;
  readonly name: string;
  readonly root_dir: string;
  readonly source: string;
  readonly cloned: boolean;
  readonly pointer_file?: string;
  readonly mode: "single-space" | "multi-project";
  readonly systems_count: number;
  readonly repos_count: number;
}

const GITHUB_SHORTHAND_RX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function normalizeWorkspaceSource(source: string): {
  kind: "local" | "git";
  resolved: string;
  fallbackSlug: string;
} {
  const trimmed = source.trim();
  const absLocal = path.resolve(trimmed);
  if (fs.existsSync(absLocal) && fs.statSync(absLocal).isDirectory()) {
    return { kind: "local", resolved: absLocal, fallbackSlug: path.basename(absLocal) };
  }

  if (GITHUB_SHORTHAND_RX.test(trimmed)) {
    const repoName = trimmed.split("/")[1]!.replace(/\.git$/i, "");
    return {
      kind: "git",
      resolved: `https://github.com/${trimmed.replace(/\.git$/i, "")}.git`,
      fallbackSlug: repoName,
    };
  }

  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("git@") ||
    trimmed.startsWith("ssh://") ||
    trimmed.startsWith("file://")
  ) {
    const clean = trimmed.replace(/\/+$/, "").replace(/\.git$/i, "");
    const parts = clean.split(/[/:]/).filter(Boolean);
    const fallbackSlug = parts[parts.length - 1] ?? "workspace";
    return { kind: "git", resolved: trimmed, fallbackSlug };
  }

  throw new Error(
    `Cannot resolve workspace source '${source}'. Provide a GitHub 'owner/repo', a Git URL, or an existing local directory containing workspace.yaml.`,
  );
}

function sanitizeSlug(raw: string): string {
  return raw
    .replace(/^workspace:/, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "workspace";
}

function readAndValidateWorkspaceYaml(dir: string): WorkspaceFile {
  const wsYaml = path.join(dir, "workspace.yaml");
  if (!fs.existsSync(wsYaml)) {
    throw new Error(`No workspace.yaml found at the root of ${dir}`);
  }
  const parsed = yaml.load(fs.readFileSync(wsYaml, "utf8")) as WorkspaceFile;
  const check = validateWorkspaceFile(parsed);
  if (!check.valid) {
    throw new Error(`Invalid workspace.yaml in ${dir}: ${check.errors.join("; ")}`);
  }
  return parsed;
}

function sameDirectory(left: string, right: string): boolean {
  const resolvedLeft = fs.existsSync(left) ? fs.realpathSync(left) : path.resolve(left);
  const resolvedRight = fs.existsSync(right) ? fs.realpathSync(right) : path.resolve(right);
  return resolvedLeft === resolvedRight;
}

function assertWorkspaceIdAvailable(
  workspaces: ReturnType<typeof discoverWorkspaces>,
  id: string,
  targetDir: string,
): void {
  const existing = workspaces.find((workspace) => workspace.id === id);
  if (existing && !sameDirectory(existing.root_dir, targetDir)) {
    throw new Error(
      `Workspace '${id}' is already registered at '${existing.root_dir}'. The existing registration was not changed.`,
    );
  }
}

function ensureLocalGitExcludes(repoDir: string): void {
  const excludePath = path.join(repoDir, ".git", "info", "exclude");
  if (!fs.existsSync(path.dirname(excludePath))) return;

  const markerStart = "# >>> GroundWork local excludes >>>";
  const markerEnd = "# <<< GroundWork local excludes <<<";
  const block = [
    markerStart,
    ".groundwork/",
    ".agents/skills/",
    ".claude/skills",
    ".github/skills",
    ".gemini/skills",
    ".agent/skills",
    markerEnd,
  ].join("\n");

  const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
  if (existing.includes(markerStart)) return;

  const sep = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  fs.writeFileSync(excludePath, `${existing}${sep}\n${block}\n`, "utf8");
}

export function addWorkspace(options: AddWorkspaceOptions): AddWorkspaceResult {
  const { groundworkRoot, source, dirName, branch } = options;
  const workspacesDir = path.join(groundworkRoot, "workspaces");
  fs.mkdirSync(workspacesDir, { recursive: true });

  const normalized = normalizeWorkspaceSource(source);
  const existingWorkspaces = discoverWorkspaces(groundworkRoot);

  if (normalized.kind === "local") {
    const wsMeta = readAndValidateWorkspaceYaml(normalized.resolved);
    const slug = sanitizeSlug(dirName ?? wsMeta.id ?? normalized.fallbackSlug);
    const ptrFile = path.join(workspacesDir, `${slug}.yaml`);
    const existingDir = path.join(workspacesDir, slug);
    if (fs.existsSync(existingDir) && !sameDirectory(existingDir, normalized.resolved)) {
      throw new Error(`Workspace directory '${existingDir}' already exists. The existing registration was not changed.`);
    }
    if (fs.existsSync(ptrFile)) {
      const pointer = yaml.load(fs.readFileSync(ptrFile, "utf8")) as WorkspacePointerFile;
      if (!validateWorkspacePointer(pointer).valid || !sameDirectory(path.resolve(workspacesDir, pointer.root), normalized.resolved)) {
        throw new Error(`Workspace pointer '${ptrFile}' already exists. The existing registration was not changed.`);
      }
    }
    assertWorkspaceIdAvailable(existingWorkspaces, wsMeta.id, normalized.resolved);
    const relRoot = path.relative(workspacesDir, normalized.resolved);
    fs.writeFileSync(
      ptrFile,
      `schema_version: 1\nid: ${wsMeta.id}\nname: ${wsMeta.name}\nroot: ${relRoot}\n`,
    );

    const space = loadSpace(normalized.resolved);
    withSpaceStore(normalized.resolved, () => undefined);
    try {
      syncSkillsToWorkspace(normalized.resolved);
    } catch (err) {
      console.warn(`Warning: failed to sync GroundWork skills to ${normalized.resolved}: ${(err as Error).message}`);
    }

    return {
      id: wsMeta.id,
      name: wsMeta.name,
      root_dir: normalized.resolved,
      source: normalized.resolved,
      cloned: false,
      pointer_file: ptrFile,
      mode: (wsMeta.projects?.length ?? 0) > 0 ? "multi-project" : "single-space",
      systems_count: space.systems.length,
      repos_count: Object.keys(wsMeta.repos ?? {}).length,
    };
  }

  // Clone remote git repository into a temporary folder under workspaces/, then move to workspaces/<slug>
  const tmpDir = path.join(workspacesDir, `.tmp-add-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    const cloneArgs = ["clone"];
    if (branch) cloneArgs.push("--branch", branch);
    cloneArgs.push(normalized.resolved, tmpDir);
    execFileSync("git", cloneArgs, { stdio: ["ignore", "pipe", "pipe"] });

    const wsMeta = readAndValidateWorkspaceYaml(tmpDir);
    const slug = sanitizeSlug(dirName ?? wsMeta.id ?? normalized.fallbackSlug);
    const targetDir = path.join(workspacesDir, slug);
    if (fs.existsSync(targetDir)) {
      throw new Error(
        `Workspace directory '${path.relative(groundworkRoot, targetDir)}' already exists. Pass --name <dir> to clone under a different folder name, or run 'git pull' inside it.`,
      );
    }
    if (fs.existsSync(path.join(workspacesDir, `${slug}.yaml`))) {
      throw new Error(`Workspace pointer '${path.join(workspacesDir, `${slug}.yaml`)}' already exists. The existing registration was not changed.`);
    }
    assertWorkspaceIdAvailable(existingWorkspaces, wsMeta.id, targetDir);

    fs.renameSync(tmpDir, targetDir);

    ensureLocalGitExcludes(targetDir);

    const space = loadSpace(targetDir);
    withSpaceStore(targetDir, () => undefined);
    try {
      syncSkillsToWorkspace(targetDir);
    } catch (err) {
      console.warn(`Warning: failed to sync GroundWork skills to ${targetDir}: ${(err as Error).message}`);
    }

    return {
      id: wsMeta.id,
      name: wsMeta.name,
      root_dir: targetDir,
      source: normalized.resolved,
      cloned: true,
      mode: (wsMeta.projects?.length ?? 0) > 0 ? "multi-project" : "single-space",
      systems_count: space.systems.length,
      repos_count: Object.keys(wsMeta.repos ?? {}).length,
    };
  } catch (err) {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    throw err;
  }
}
