import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { discoverWorkspaces, syncSkillsToWorkspace, type SyncSkillsResult } from "@groundwork/core";

export interface InitGroundworkOptions {
  readonly groundworkRoot: string;
  readonly skipInstall?: boolean;
  readonly skipBuild?: boolean;
  readonly quiet?: boolean;
}

export interface InitGroundworkResult {
  readonly root: string;
  readonly node_version: string;
  readonly node_supported: boolean;
  readonly installed_dependencies: boolean;
  readonly ui_built: boolean;
  readonly workspaces_dir: string;
  readonly skills: SyncSkillsResult;
  readonly discovered_workspaces: readonly { id: string; name: string; source: string }[];
}

function parseMajorNodeVersion(version: string): number {
  const m = version.replace(/^v/, "").match(/^(\d+)/);
  return m ? Number(m[1]) : 0;
}

function runNpm(args: string[], cwd: string, quiet: boolean): void {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  execFileSync(npmCmd, args, {
    cwd,
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
  });
}

export function initGroundworkRepo(options: InitGroundworkOptions): InitGroundworkResult {
  const root = path.resolve(options.groundworkRoot);
  const quiet = Boolean(options.quiet);
  const nodeVersion = process.version;
  const nodeSupported = parseMajorNodeVersion(nodeVersion) >= 24;

  const pkgJsonPath = path.join(root, "package.json");
  if (!fs.existsSync(pkgJsonPath)) {
    throw new Error(
      `No package.json found at ${root}. Run 'groundwork init' from the root of a GroundWork repository.`,
    );
  }

  let installedDependencies = false;
  if (!options.skipInstall) {
    if (!quiet) console.log("1/4 Installing dependencies (npm install)...");
    runNpm(["install"], root, quiet);
    installedDependencies = true;
  }

  // Ensure workspaces/ directory exists
  const workspacesDir = path.join(root, "workspaces");
  fs.mkdirSync(workspacesDir, { recursive: true });

  // Sync canonical .agents/skills/ and create/verify symlinks for Claude, Copilot, Gemini, Antigravity
  if (!quiet) console.log(`${options.skipInstall ? "1" : "2"}/${options.skipInstall ? "3" : "4"} Syncing GroundWork skills into .agents/skills/ and linking agent directories...`);
  const skills = syncSkillsToWorkspace(root);

  let uiBuilt = false;
  const uiPkgDir = path.join(root, "packages", "ui");
  if (!options.skipBuild && fs.existsSync(uiPkgDir)) {
    if (!quiet) console.log(`${options.skipInstall ? "2" : "3"}/${options.skipInstall ? "3" : "4"} Building @groundwork/ui bundle...`);
    runNpm(["--workspace", "@groundwork/ui", "run", "build"], root, quiet);
    uiBuilt = true;
  }

  const discovered = discoverWorkspaces(root).map((w) => ({
    id: w.id,
    name: w.name,
    source: w.source,
  }));

  return {
    root,
    node_version: nodeVersion,
    node_supported: nodeSupported,
    installed_dependencies: installedDependencies,
    ui_built: uiBuilt,
    workspaces_dir: workspacesDir,
    skills,
    discovered_workspaces: discovered,
  };
}

export function formatInitSummary(res: InitGroundworkResult): string {
  const lines: string[] = [];
  lines.push("");
  lines.push("GroundWork is ready.");
  if (!res.node_supported) {
    lines.push(`  Warning: Node ${res.node_version} detected; GroundWork recommends Node >= 24.`);
  }
  lines.push(`  Skills synced: ${res.skills.total} -> .agents/skills/ (${res.skills.written.length} written, ${res.skills.unchanged.length} unchanged)`);
  for (const link of res.skills.symlinks) {
    lines.push(`    • ${link.link_path} -> ${link.target} (${link.status})`);
  }
  lines.push(`  Workspaces discovered: ${res.discovered_workspaces.length}`);
  for (const w of res.discovered_workspaces) {
    lines.push(`    • ${w.id} (${w.name}) [${w.source}]`);
  }
  lines.push("");
  lines.push("Next steps:");
  lines.push("  • Connect an existing workspace repo:  npm run groundwork -- workspace add <owner/repo>");
  lines.push("  • Create a brand-new workspace:        npm run groundwork -- workspace init workspaces/<slug> --name \"<Name>\"");
  lines.push("  • Launch the interactive Web UI:       npm run serve   (http://localhost:3456)");
  lines.push("  • Learn GroundWork concepts & CLI:     npm run groundwork -- help concepts");
  return lines.join("\n");
}
