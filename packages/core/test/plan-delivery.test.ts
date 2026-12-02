import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDesignBrief,
  compileDtcgTokens,
  computePlanNext,
  evaluatePlanGates,
  exportPlanGitHub,
  exportPlanMarkdown,
  exportPlanOrchestrate,
  initPlan,
  loadSpace,
} from "../src/index.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `gw-delivery-${prefix}-`));
}

describe("Blocks 2–4: DTCG Tokens, Design Brief, Plan Init & Delivery Exporters", () => {
  it("compiles W3C DTCG tokens with alias resolution, light/dark modes, and patch overlays", () => {
    const base = {
      palette: {
        $type: "color",
        indigo500: { $value: "#6366f1" },
        slate950: { $value: "#020617" },
      },
      surface: {
        $type: "color",
        canvas: { $value: { light: "#ffffff", dark: "{palette.slate950}" } },
        accent: { $value: "{palette.indigo500}" },
      },
    };
    const patch = {
      surface: {
        accent: { $value: "#4f46e5" },
      },
    };

    const compiled = compileDtcgTokens(base, patch);
    const canvas = compiled.tokens.find((t) => t.path === "surface.canvas");
    const accent = compiled.tokens.find((t) => t.path === "surface.accent");

    expect(canvas?.light).toBe("#ffffff");
    expect(canvas?.dark).toBe("#020617");
    expect(accent?.light).toBe("#4f46e5");
    expect(compiled.css).toContain("--surface-canvas: #ffffff;");
    expect(compiled.css).toContain('[data-gw-theme="dark"]');
    expect(compiled.css).toContain("--surface-canvas: #020617;");
  });

  it("scaffolds all 4 plan templates with initPlan and validates cleanly at draft gate", () => {
    for (const template of ["simple", "distributed", "game", "cli"] as const) {
      const dir = makeTempDir(template);
      try {
        fs.writeFileSync(
          path.join(dir, "workspace.yaml"),
          `schema_version: 1\nid: workspace:tpl-${template}\nname: Template ${template}\nrepos:\n  main-repo: { path: ./main, remote: https://github.com/acme/main }\n`,
          "utf8",
        );
        const res = initPlan(dir, `pilot-${template}`, { template });
        expect(res.plan_id).toBe(`plan:pilot-${template}`);
        expect(res.files_written.length).toBeGreaterThanOrEqual(4);

        // For game template, create placeholder lookdev png so file existence check passes
        if (template === "game") {
          fs.writeFileSync(path.join(res.dir, "design/assets/lookdev.png"), "png");
        }

        const space = loadSpace(dir);
        expect(space.problems).toEqual([]);
        const plan = space.plans.find((p) => p.id === res.plan_id)!;
        const draft = evaluatePlanGates(space, plan, "draft");
        expect(draft.passed).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("exports Markdown, GitHub Issues, Orchestrate bundle, Design Brief, and Plan Next waves", () => {
    const dir = makeTempDir("export");
    const orchOut = makeTempDir("orch-out");
    try {
      fs.writeFileSync(
        path.join(dir, "workspace.yaml"),
        `schema_version: 1
id: workspace:exp-test
name: Export Test
repos:
  api: { path: ./api, remote: https://github.com/acme/api.git }
  web: { path: ./web, remote: https://github.com/acme/web.git }
`,
        "utf8",
      );
      fs.mkdirSync(path.join(dir, "design-system"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "design-system/direction.yaml"),
        `name: Crisp Editorial\nsummary: High-contrast utility UI.\nanti_patterns:\n  - Purple glassmorphism gradients\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(dir, "domains.yaml"),
        `schema_version: 1\ndomains:\n  - { id: core, name: Core, purpose: Core domain }\nglossary:\n  - { term: Campaign, definition: A tabletop play space. }\n`,
        "utf8",
      );

      const res = initPlan(dir, "hosted-mvp", { template: "simple", title: "Hosted MVP" });
      const space = loadSpace(dir);
      const plan = space.plans.find((p) => p.id === res.plan_id)!;

      // 1. Design Brief
      const brief = buildDesignBrief(space, plan);
      expect(brief.tokens.length).toBeGreaterThan(0);
      expect(brief.direction?.anti_patterns).toContain("Purple glassmorphism gradients");

      // 2. Markdown export
      const md = exportPlanMarkdown(space, plan);
      expect(md).toContain("# Hosted MVP (`plan:hosted-mvp`)");
      expect(md).toContain("## Decision Records");
      expect(md).toContain("## 3. Execution Waves");

      // 3. GitHub Issues export
      const gh = exportPlanGitHub(space, plan);
      expect(gh.issues.length).toBe(1);
      expect(gh.issues[0]?.body).toContain("### Acceptance Criteria (Proof)");
      expect(gh.issues[0]?.body).toContain("### Settled Decisions (ADRs)");

      // 4. Orchestrate export (written to disk)
      const orch = exportPlanOrchestrate(space, plan, orchOut);
      expect(orch.files.some((f) => f.path === "VISION-AND-SCOPE.md")).toBe(true);
      expect(orch.files.some((f) => f.path === "GLOSSARY.md")).toBe(true);
      expect(orch.files.some((f) => f.path === "ARCHITECTURE.md")).toBe(true);
      expect(orch.files.some((f) => f.path.endsWith("/DONE.json"))).toBe(true);
      expect(fs.existsSync(path.join(orchOut, "VISION-AND-SCOPE.md"))).toBe(true);

      // 5. Plan Next waves
      const next = computePlanNext(space, plan);
      expect(next.ready_now.length).toBe(1);
      expect(next.ready_now[0]?.wave).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(orchOut, { recursive: true, force: true });
    }
  });
});
