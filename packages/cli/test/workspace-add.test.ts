import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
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

  it("does not overwrite registrations or hide a workspace with the same ID", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-ws-conflict-"));
    vi.stubEnv("GROUNDWORK_WORKSPACES", "");
    try {
      const gwRoot = path.join(tmp, "gw-root");
      const first = path.join(tmp, "first");
      const sameId = path.join(tmp, "same-id");
      const other = path.join(tmp, "other");
      fs.mkdirSync(gwRoot, { recursive: true });
      initGitWorkspaceRepo(first, "local-org", "First");
      initGitWorkspaceRepo(sameId, "local-org", "Second");
      initGitWorkspaceRepo(other, "other-org", "Other");

      const result = addWorkspace({ groundworkRoot: gwRoot, source: first });
      const originalPointer = fs.readFileSync(result.pointer_file!, "utf8");
      expect(() => addWorkspace({ groundworkRoot: gwRoot, source: sameId, dirName: "another-name" }))
        .toThrow(/already registered/);
      expect(() => addWorkspace({ groundworkRoot: gwRoot, source: `file://${sameId}`, dirName: "another-name" }))
        .toThrow(/already registered/);
      expect(() => addWorkspace({ groundworkRoot: gwRoot, source: other, dirName: "local-org" }))
        .toThrow(/pointer .* already exists/);
      expect(() => addWorkspace({ groundworkRoot: gwRoot, source: `file://${other}`, dirName: "local-org" }))
        .toThrow(/pointer .* already exists/);
      expect(fs.readFileSync(result.pointer_file!, "utf8")).toBe(originalPointer);
      expect(discoverWorkspaces(gwRoot).find((workspace) => workspace.id === "local-org")?.root_dir).toBe(first);
      expect(addWorkspace({ groundworkRoot: gwRoot, source: first }).root_dir).toBe(first);
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps local workspaces out of clones and preserves them across pulls", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-ws-git-"));
    vi.stubEnv("GROUNDWORK_WORKSPACES", "");
    try {
      const source = path.join(tmp, "source");
      const checkout = path.join(tmp, "checkout");
      const fresh = path.join(tmp, "fresh");
      fs.mkdirSync(path.join(source, "examples", "acme-studios"), { recursive: true });
      fs.mkdirSync(path.join(source, "workspaces"), { recursive: true });
      fs.copyFileSync(path.resolve(import.meta.dirname, "../../../.gitignore"), path.join(source, ".gitignore"));
      fs.writeFileSync(path.join(source, "workspaces", ".gitkeep"), "");
      fs.writeFileSync(path.join(source, "examples", "acme-studios", "workspace.yaml"),
        "schema_version: 1\nid: workspace:acme-studios\nname: Acme Studios\nrepos: {}\n");
      execFileSync("git", ["init", "-b", "main"], { cwd: source, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: source });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: source });
      execFileSync("git", ["add", "-A"], { cwd: source });
      execFileSync("git", ["commit", "-m", "Initial"], { cwd: source, stdio: "ignore" });
      execFileSync("git", ["clone", source, checkout], { stdio: "ignore" });

      const pointers: string[] = [];
      for (const id of ["x", "y"]) {
        const local = path.join(tmp, id);
        initGitWorkspaceRepo(local, id, id);
        const result = addWorkspace({ groundworkRoot: checkout, source: local });
        pointers.push(fs.readFileSync(result.pointer_file!, "utf8"));
      }
      const localDirectory = path.join(checkout, "workspaces", "local-directory");
      fs.mkdirSync(localDirectory);
      fs.writeFileSync(path.join(localDirectory, "workspace.yaml"),
        "schema_version: 1\nid: local-directory\nname: Local Directory\nrepos: {}\n");
      expect(execFileSync("git", ["status", "--porcelain"], { cwd: checkout, encoding: "utf8" }).trim()).toBe("");
      fs.writeFileSync(path.join(source, "README.md"), "Updated GroundWork\n");
      execFileSync("git", ["add", "README.md"], { cwd: source });
      execFileSync("git", ["commit", "-m", "Update"], { cwd: source, stdio: "ignore" });
      execFileSync("git", ["pull", "--ff-only"], { cwd: checkout, stdio: "ignore" });
      expect(["x", "y"].map((id) => fs.readFileSync(path.join(checkout, "workspaces", `${id}.yaml`), "utf8")))
        .toEqual(pointers);
      expect(discoverWorkspaces(checkout).map((workspace) => workspace.id))
        .toEqual(["local-directory", "workspace:acme-studios", "x", "y"]);

      execFileSync("git", ["clone", source, fresh], { stdio: "ignore" });
      expect(discoverWorkspaces(fresh).map((workspace) => workspace.id)).toEqual(["workspace:acme-studios"]);
      expect(fs.readdirSync(path.join(fresh, "workspaces"))).toEqual([".gitkeep"]);
      expect(execFileSync("git", ["ls-files", "workspaces"], {
        cwd: path.resolve(import.meta.dirname, "../../.."),
        encoding: "utf8",
      }).trim()).toBe("workspaces/.gitkeep");
      const trackedExamples = execFileSync("git", ["ls-files", "examples"], {
        cwd: path.resolve(import.meta.dirname, "../../.."),
        encoding: "utf8",
      }).trim().split("\n").map((file) => file.split("/")[1]);
      expect([...new Set(trackedExamples)]).toEqual(["acme-studios"]);
    } finally {
      vi.unstubAllEnvs();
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
