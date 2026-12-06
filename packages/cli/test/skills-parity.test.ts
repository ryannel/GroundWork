import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SKILLS_DIR = path.join(REPO_ROOT, "skills");
const CLI_ENTRY = path.join(REPO_ROOT, "packages/cli/src/index.ts");
const EXAMPLE_ACME = path.join(REPO_ROOT, "packages/core/test/fixtures/acme-org");
const TSX_LOADER = createRequire(import.meta.url).resolve("tsx");

describe("GroundWork skills parity", () => {
  it("manifest lists all 7 GroundWork skills with valid frontmatter and existing files", () => {
    const manifestPath = path.join(SKILLS_DIR, "manifest.json");
    expect(fs.existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      schema_version: number;
      skills: Array<{ name: string; description: string; path: string; version: string }>;
    };

    expect(manifest.schema_version).toBe(1);
    expect(manifest.skills.length).toBe(7);

    for (const s of manifest.skills) {
      const abs = path.join(REPO_ROOT, s.path);
      expect(fs.existsSync(abs)).toBe(true);
      const md = fs.readFileSync(abs, "utf8");
      expect(md.startsWith("---\n")).toBe(true);
      expect(md).toContain(`name: ${s.name}`);
      expect(md).toContain("description:");

      const syncedPath = path.join(REPO_ROOT, ".agents", "skills", s.name, "SKILL.md");
      expect(
        fs.existsSync(syncedPath),
        `Skill '${s.name}' is missing from .agents/skills/. Run 'npm run groundwork -- skills sync .'`,
      ).toBe(true);
      expect(
        fs.readFileSync(syncedPath, "utf8"),
        `Skill '${s.name}' in .agents/skills/ is out of sync with ${s.path}. Run 'npm run groundwork -- skills sync .'`,
      ).toBe(md);
    }

    for (const relLink of [".claude/skills", ".github/skills", ".gemini/skills", ".agent/skills"]) {
      const linkAbs = path.join(REPO_ROOT, relLink);
      const stat = fs.lstatSync(linkAbs, { throwIfNoEntry: false });
      expect(
        stat?.isSymbolicLink(),
        `Expected symlink at ${relLink} -> ../.agents/skills. Run 'npm run groundwork -- skills sync .'`,
      ).toBe(true);
      expect(fs.readlinkSync(linkAbs)).toBe(path.join("..", ".agents", "skills"));
    }
  });

  it("every CLI command referenced in skills/*/SKILL.md exists in packages/cli/src/index.ts", () => {
    const cliSrc = fs.readFileSync(CLI_ENTRY, "utf8");
    const allowedTopCommands = new Set([
      "serve",
      "scan",
      "workspace",
      "orient",
      "sync",
      "handlers",
      "map",
      "cites",
      "skills",
      "plan",
      "capability",
      "initiative",
      "project",
      "design",
      "id",
    ]);

    const manifest = JSON.parse(fs.readFileSync(path.join(SKILLS_DIR, "manifest.json"), "utf8")) as {
      skills: Array<{ name: string; path: string }>;
    };

    for (const s of manifest.skills) {
      const md = fs.readFileSync(path.join(REPO_ROOT, s.path), "utf8");
      const matches = md.matchAll(/groundwork\s+([a-z-]+)(?:\s+([a-z-]+))?/g);
      for (const m of matches) {
        const topCmd = m[1]!;
        expect(allowedTopCommands.has(topCmd), `Unknown top command '${topCmd}' in ${s.name}`).toBe(true);
        expect(cliSrc).toContain(`cmd === "${topCmd}"`);
      }
    }
  });
});

describe("GroundWork CLI map ergonomics", () => {
  function runCli(args: string[]): string {
    return execFileSync(process.execPath, ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
  }

  it("prints map help on 'map --help' and leaf 'map calls --help' without requiring --workspace", () => {
    const mapHelp = runCli(["map", "--help"]);
    expect(mapHelp).toContain("groundwork map sql");
    expect(mapHelp).toContain("groundwork map context");

    const leafHelp = runCli(["map", "calls", "--help"]);
    expect(leafHelp).toContain("groundwork map calls");
  });

  it("renders readable map context output and supports map sql --schema and read-only queries", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cli-map-"));
    try {
      fs.cpSync(EXAMPLE_ACME, tmpDir, { recursive: true });

      const ctxOut = runCli(["map", "context", "service:orders-api", "--workspace", tmpDir]);
      expect(ctxOut).toContain("Context for service:orders-api");
      expect(ctxOut).toContain("Outgoing edges");
      expect(ctxOut).toContain("Incoming edges");

      const schemaOut = runCli(["map", "sql", "--schema", "--workspace", tmpDir]);
      expect(schemaOut).toContain("entities (");
      expect(schemaOut).toContain("edges (");

      const sqlOut = runCli([
        "map",
        "sql",
        "SELECT id, kind FROM entities WHERE id = 'service:orders-api'",
        "--workspace",
        tmpDir,
      ]);
      expect(sqlOut).toContain("service:orders-api\tcomponent");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
