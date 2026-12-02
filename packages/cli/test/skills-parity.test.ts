import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SKILLS_DIR = path.join(REPO_ROOT, "skills");
const CLI_ENTRY = path.join(REPO_ROOT, "packages/cli/src/index.ts");

describe("GroundWork non-plan skills parity", () => {
  it("manifest lists all 6 non-plan skills with valid frontmatter and existing files", () => {
    const manifestPath = path.join(SKILLS_DIR, "manifest.json");
    expect(fs.existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      schema_version: number;
      skills: Array<{ name: string; description: string; path: string; version: string }>;
    };

    expect(manifest.schema_version).toBe(1);
    expect(manifest.skills.length).toBe(6);

    for (const s of manifest.skills) {
      expect(s.name).not.toContain("plan");
      const abs = path.join(REPO_ROOT, s.path);
      expect(fs.existsSync(abs)).toBe(true);
      const md = fs.readFileSync(abs, "utf8");
      expect(md.startsWith("---\n")).toBe(true);
      expect(md).toContain(`name: ${s.name}`);
      expect(md).toContain("description:");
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
