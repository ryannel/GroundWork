#!/usr/bin/env node
/**
 * Zero-dependency GroundWork bootstrapper.
 *
 * Works immediately on a fresh `git clone` before `node_modules/` exists:
 *   1. Runs `npm install` (unless `--skip-install` is passed)
 *   2. Delegates to `groundwork init --skip-install` to sync `.agents/skills/`,
 *      create agent symlinks (Claude, Copilot, Gemini, Antigravity), and build the UI.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const skipInstall = args.includes("--skip-install");
const isJson = args.includes("--json");
const wantsHelp = args.includes("--help") || args.includes("-h");

if (wantsHelp) {
  console.log(`GroundWork Repository Bootstrap (npm run init)

Usage:
  npm run init [-- --skip-install] [-- --skip-build] [-- --json]

What it does:
  1. Installs npm dependencies (unless --skip-install)
  2. Syncs bundled skills into .agents/skills/ and creates symlinks for:
       • .claude/skills  -> ../.agents/skills  (Claude Code)
       • .github/skills  -> ../.agents/skills  (GitHub Copilot)
       • .gemini/skills  -> ../.agents/skills  (Google Gemini CLI)
       • .agent/skills   -> ../.agents/skills  (Google Antigravity)
     (OpenAI Codex reads .agents/skills natively.)
  3. Builds @groundwork/ui (unless --skip-build)
  4. Prints available workspaces and next steps
`);
  process.exit(0);
}

try {
  const tsxBin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
  if (!skipInstall || !fs.existsSync(tsxBin)) {
    if (!isJson) {
      console.log("Installing GroundWork dependencies (npm install)...");
    }
    execFileSync(npmCmd, ["install"], {
      cwd: root,
      stdio: isJson ? ["ignore", "pipe", "pipe"] : "inherit",
    });
  }

  const forwarded = ["run", "--silent", "groundwork", "--", "init", "--skip-install", ...args.filter((a) => a !== "--skip-install")];
  execFileSync(npmCmd, forwarded, {
    cwd: root,
    stdio: "inherit",
  });
} catch (err) {
  console.error(`GroundWork init failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
