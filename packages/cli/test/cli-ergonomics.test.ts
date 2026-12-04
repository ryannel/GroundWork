import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getHelpText, TOP_LEVEL_COMMANDS } from "../src/help.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const CLI_ENTRY = path.join(REPO_ROOT, "packages/cli/src/index.ts");
const EXAMPLE_ACME = path.join(REPO_ROOT, "packages/core/test/fixtures/acme-org");
const TSX_LOADER = createRequire(import.meta.url).resolve("tsx");

function runCli(args: string[], cwd = REPO_ROOT): { stdout: string; stderr: string; status: number } {
  try {
    const stdout = execFileSync(process.execPath, ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { stdout, stderr: "", status: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return {
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
      status: e.status ?? 1,
    };
  }
}

describe("GroundWork CLI init, help, and robustness", () => {
  it("prints version with --version and -v", () => {
    const res = runCli(["--version"]);
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/^groundwork v\d+\.\d+\.\d+/);
  });

  it("renders rich man-page help for overview, concepts, workflow, and every top-level command", () => {
    for (const topic of ["concepts", "workflow", ...TOP_LEVEL_COMMANDS]) {
      const text = getHelpText(topic);
      expect(text, `help topic '${topic}' should exist`).toBeTruthy();
      expect(text).toMatch(/NAME|CORE CONCEPTS|COMMON WORKFLOWS/);
    }

    const overview = runCli(["help"]);
    expect(overview.status).toBe(0);
    expect(overview.stdout).toContain("HOW GROUNDWORK WORKS");
    expect(overview.stdout).toContain("groundwork help concepts");

    const concepts = runCli(["help", "concepts"]);
    expect(concepts.status).toBe(0);
    expect(concepts.stdout).toContain("CORE CONCEPTS");
    expect(concepts.stdout).toContain(".agents/skills/");

    const wsHelp = runCli(["workspace", "--help"]);
    expect(wsHelp.status).toBe(0);
    expect(wsHelp.stdout).toContain("GROUNDWORK-WORKSPACE(1)");
  }, 15000);

  it("shows command help instead of crashing when a subcommand is omitted", () => {
    for (const cmd of ["workspace", "orient", "handlers", "plan", "id"]) {
      const res = runCli([cmd]);
      expect(res.status, `bare '${cmd}' should print help and exit 0`).toBe(0);
      expect(res.stdout).toContain("SYNOPSIS");
    }
  }, 15000);

  it("suggests close matches for mistyped commands and subcommands", () => {
    const badTop = runCli(["workspce"]);
    expect(badTop.status).toBe(1);
    expect(badTop.stderr).toContain("Did you mean 'workspace'?");

    const badSub = runCli(["workspace", "lst"]);
    expect(badSub.status).toBe(1);
    expect(badSub.stderr).toContain("Did you mean 'workspace list'?");
  });

  it("validates numeric and enum flags cleanly instead of crashing", () => {
    const badPort = runCli(["serve", "--port", "notanumber"]);
    expect(badPort.status).toBe(1);
    expect(badPort.stderr).toContain("Invalid value 'notanumber' for --port");

    const badDepth = runCli(["map", "impact", "service:orders-api", "--depth", "-2", "--workspace", EXAMPLE_ACME]);
    expect(badDepth.status).toBe(1);
    expect(badDepth.stderr).toContain("Invalid value '-2' for --depth");

    const badDir = runCli(["map", "impact", "service:orders-api", "--direction", "sideways", "--workspace", EXAMPLE_ACME]);
    expect(badDir.status).toBe(1);
    expect(badDir.stderr).toContain("expected one of upstream, downstream, both");
  });

  it("handles flags placed before positional arguments without breaking", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cli-pos-"));
    try {
      fs.cpSync(EXAMPLE_ACME, tmpDir, { recursive: true });
      const res = runCli(["map", "find", "--limit=2", "--workspace", tmpDir, "orders"]);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("orders");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs 'groundwork init --skip-install --skip-build --json' cleanly in a temp repo", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cli-init-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "gw-test", private: true }), "utf8");
      const res = runCli(["init", "--skip-install", "--skip-build", "--json"], tmpDir);
      expect(res.status, res.stderr).toBe(0);
      const parsed = JSON.parse(res.stdout) as {
        skills: { total: number; symlinks: Array<{ link_path: string; status: string }> };
        workspaces_dir: string;
      };
      expect(parsed.skills.total).toBe(7);
      expect(fs.existsSync(parsed.workspaces_dir)).toBe(true);
      expect(parsed.skills.symlinks.map((s) => s.link_path)).toEqual([
        ".claude/skills",
        ".github/skills",
        ".gemini/skills",
        ".agent/skills",
      ]);
      for (const rel of [".claude/skills", ".github/skills", ".gemini/skills", ".agent/skills"]) {
        expect(fs.lstatSync(path.join(tmpDir, rel)).isSymbolicLink()).toBe(true);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
