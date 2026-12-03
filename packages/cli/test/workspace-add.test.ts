import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverWorkspaces } from "@groundwork/core";
import { addWorkspace, normalizeWorkspaceSource } from "../src/workspace-add.js";

function initGitWorkspaceRepo(dir: string, id: string, name: string): void {
  fs.mkdirSync(path.join(dir, "systems"), { recursive: true });
  fs.mkdirSync(path.join(dir, "externals"), { recursive: true });
  fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
  fs.mkdirSync(path.join(dir, "evidence"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "workspace.yaml"),
    `schema_version: 1\nid: ${id}\nname: ${name}\nrepos: {}\n`,
  );
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
}

describe("groundwork workspace add", () => {
  it("normalizes GitHub shorthand, HTTPS/SSH URLs, and rejects invalid sources", () => {
    expect(normalizeWorkspaceSource("volvo-cars/groundwork")).toEqual({
      kind: "git",
      resolved: "https://github.com/volvo-cars/groundwork.git",
      fallbackSlug: "groundwork",
    });
    expect(normalizeWorkspaceSource("https://github.com/volvo-cars/groundwork")).toEqual({
      kind: "git",
      resolved: "https://github.com/volvo-cars/groundwork",
      fallbackSlug: "groundwork",
    });
    expect(normalizeWorkspaceSource("git@github.com:volvo-cars/groundwork.git")).toEqual({
      kind: "git",
      resolved: "git@github.com:volvo-cars/groundwork.git",
      fallbackSlug: "groundwork",
    });
    expect(() => normalizeWorkspaceSource("not a valid source")).toThrow(/Cannot resolve workspace source/);
  });

  it("clones a git workspace repo into workspaces/<id>, builds index, and makes it discoverable", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-ws-add-"));
    try {
      const remoteRepo = path.join(tmp, "remote-groundwork");
      const gwRoot = path.join(tmp, "gw-root");
      fs.mkdirSync(gwRoot, { recursive: true });
      initGitWorkspaceRepo(remoteRepo, "commercial-digital", "Commercial Digital");

      const result = addWorkspace({
        groundworkRoot: gwRoot,
        source: `file://${remoteRepo}`,
      });

      expect(result.cloned).toBe(true);
      expect(result.id).toBe("commercial-digital");
      expect(result.root_dir).toBe(path.join(gwRoot, "workspaces", "commercial-digital"));
      expect(fs.existsSync(path.join(result.root_dir, "workspace.yaml"))).toBe(true);

      const discovered = discoverWorkspaces(gwRoot);
      const found = discovered.find((w) => w.id === "commercial-digital");
      expect(found).toBeDefined();
      expect(found?.source).toBe("cloned");

      // Synced skills & symlinks must not dirty git status inside the cloned workspace repo
      const gitStatus = execFileSync("git", ["status", "--porcelain"], {
        cwd: result.root_dir,
        encoding: "utf8",
      }).trim();
      expect(gitStatus).toBe("");

      // Duplicate add into the same directory fails cleanly
      expect(() =>
        addWorkspace({ groundworkRoot: gwRoot, source: `file://${remoteRepo}` }),
      ).toThrow(/already exists/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("registers an existing local workspace directory via pointer manifest", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-ws-local-"));
    try {
      const localWs = path.join(tmp, "my-local-ws");
      const gwRoot = path.join(tmp, "gw-root");
      fs.mkdirSync(gwRoot, { recursive: true });
      initGitWorkspaceRepo(localWs, "local-org", "Local Org");

      const result = addWorkspace({
        groundworkRoot: gwRoot,
        source: localWs,
      });

      expect(result.cloned).toBe(false);
      expect(result.pointer_file).toBe(path.join(gwRoot, "workspaces", "local-org.yaml"));
      const discoveredLocal = discoverWorkspaces(gwRoot).find((w) => w.id === "local-org");
      expect(discoveredLocal?.source).toBe("pointer");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("cleans up temp directory when cloned repo lacks workspace.yaml", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-ws-invalid-"));
    try {
      const badRepo = path.join(tmp, "not-a-workspace");
      const gwRoot = path.join(tmp, "gw-root");
      fs.mkdirSync(badRepo, { recursive: true });
      fs.mkdirSync(gwRoot, { recursive: true });
      fs.writeFileSync(path.join(badRepo, "README.md"), "# Not a workspace\n");
      execFileSync("git", ["init", "-b", "main"], { cwd: badRepo, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: badRepo, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: badRepo, stdio: "ignore" });
      execFileSync("git", ["add", "-A"], { cwd: badRepo, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: badRepo, stdio: "ignore" });

      expect(() =>
        addWorkspace({ groundworkRoot: gwRoot, source: `file://${badRepo}` }),
      ).toThrow(/No workspace\.yaml found/);

      const leftovers = fs.readdirSync(path.join(gwRoot, "workspaces"));
      expect(leftovers).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
