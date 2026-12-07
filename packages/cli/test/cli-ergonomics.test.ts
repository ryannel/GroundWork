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
      expect(parsed.skills.total).toBe(8);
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

  it("registers a project inside a multi-project workspace via 'groundwork project add' and runs initial scan", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cli-proj-add-"));
    try {
      const wsDir = path.join(tmpDir, "my-ws");
      const repoDir = path.join(tmpDir, "demo-service");
      fs.mkdirSync(path.join(wsDir, "projects"), { recursive: true });
      fs.writeFileSync(
        path.join(wsDir, "workspace.yaml"),
        "schema_version: 1\nid: workspace:my-ws\nname: My Workspace\nprojects: []\n",
        "utf8",
      );
      fs.mkdirSync(repoDir, { recursive: true });
      fs.writeFileSync(
        path.join(repoDir, "package.json"),
        JSON.stringify({ name: "demo-service", dependencies: { express: "4" } }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(repoDir, "index.js"),
        'import express from "express"; const app = express(); app.get("/health", (req, res) => res.json({ ok: true }));\n',
        "utf8",
      );

      const res = runCli([
        "project",
        "add",
        repoDir,
        "--workspace",
        wsDir,
        "--id",
        "project:demo-app",
        "--name",
        "Demo App",
        "--json",
      ]);
      expect(res.status, res.stderr).toBe(0);
      const parsed = JSON.parse(res.stdout) as {
        workspace_id: string;
        project_id: string;
        name: string;
        repo_key: string;
        scanned: boolean;
        surfaces_count: number;
      };
      expect(parsed.workspace_id).toBe("workspace:my-ws");
      expect(parsed.project_id).toBe("project:demo-app");
      expect(parsed.name).toBe("Demo App");
      expect(parsed.scanned).toBe(true);
      expect(parsed.surfaces_count).toBeGreaterThanOrEqual(1);

      // Verify project.yaml, workspace.yaml, evidence, and sqlite index
      expect(fs.existsSync(path.join(wsDir, "projects/demo-app/project.yaml"))).toBe(true);
      expect(fs.existsSync(path.join(wsDir, "projects/demo-app/evidence/demo-service/inventory.json"))).toBe(true);
      expect(fs.existsSync(path.join(wsDir, "projects/demo-app/.groundwork/index.db"))).toBe(true);
      const updatedWs = fs.readFileSync(path.join(wsDir, "workspace.yaml"), "utf8");
      expect(updatedWs).toContain("project:demo-app");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 15000);

  it("reports branch, detached HEAD, and origin/<default_branch> ahead/behind in 'workspace status'", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cli-status-"));
    try {
      const bareRemote = path.join(tmpDir, "origin.git");
      const localRepo = path.join(tmpDir, "app-repo");
      const wsDir = path.join(tmpDir, "ws");

      const git = (cwd: string, gitArgs: string[]) =>
        execFileSync("git", gitArgs, {
          cwd,
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
          },
          stdio: ["ignore", "pipe", "pipe"],
        }).trim();

      fs.mkdirSync(bareRemote, { recursive: true });
      git(bareRemote, ["init", "--bare", "-b", "main"]);
      git(tmpDir, ["clone", bareRemote, localRepo]);
      fs.writeFileSync(path.join(localRepo, "README.md"), "v1\n", "utf8");
      git(localRepo, ["add", "."]);
      git(localRepo, ["commit", "-m", "init"]);
      git(localRepo, ["push", "-u", "origin", "main"]);
      const firstSha = git(localRepo, ["rev-parse", "HEAD"]);

      // Make a local commit ahead of origin/main and detach HEAD
      fs.writeFileSync(path.join(localRepo, "README.md"), "v2\n", "utf8");
      git(localRepo, ["add", "."]);
      git(localRepo, ["commit", "-m", "local ahead"]);
      const secondSha = git(localRepo, ["rev-parse", "HEAD"]);
      git(localRepo, ["checkout", "--detach", secondSha]);

      fs.mkdirSync(wsDir, { recursive: true });
      fs.writeFileSync(
        path.join(wsDir, "workspace.yaml"),
        `schema_version: 1\nid: workspace:status-test\nname: Status Test\nrepos:\n  app:\n    path: ${localRepo}\n    default_branch: main\n`,
        "utf8",
      );
      fs.mkdirSync(path.join(wsDir, "evidence/app"), { recursive: true });
      fs.writeFileSync(
        path.join(wsDir, "evidence/app/repository.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "app",
          commit: firstSha,
          branch: "main",
          dirty: false,
          scanned_at: "2026-12-05T00:00:00.000Z",
          scanner_version: "0.6.1-gitops-wiring",
          package_roots: [],
        }),
        "utf8",
      );

      const jsonRes = runCli(["workspace", "status", wsDir, "--json"]);
      expect(jsonRes.status, jsonRes.stderr).toBe(0);
      const parsed = JSON.parse(jsonRes.stdout) as {
        repos: Array<{
          repo_key: string;
          detached_head: boolean;
          ahead_of_origin: number;
          behind_origin: number;
        }>;
      };
      expect(parsed.repos[0]?.detached_head).toBe(true);
      expect(parsed.repos[0]?.ahead_of_origin).toBe(1);
      expect(parsed.repos[0]?.behind_origin).toBe(0);

      const textRes = runCli(["workspace", "status", wsDir]);
      expect(textRes.status, textRes.stderr).toBe(0);
      expect(textRes.stdout).toContain("DETACHED HEAD");
      expect(textRes.stdout).toContain("ahead 1 vs origin/main");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 15000);
});
