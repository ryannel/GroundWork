import fs from "node:fs";
import path from "node:path";
import { compileDtcgTokens, loadJsonObjectSafe, type CompiledToken } from "./design-tokens.js";
import type { LoadedPlan, SpaceModel } from "./model.js";

export type PlanTemplateKind = "simple" | "distributed" | "game" | "cli";

export interface InitPlanResult {
  readonly plan_id: string;
  readonly slug: string;
  readonly dir: string;
  readonly template: PlanTemplateKind;
  readonly files_written: readonly string[];
}

export function initPlan(
  spaceDir: string,
  rawSlug: string,
  options?: { readonly title?: string; readonly template?: PlanTemplateKind },
): InitPlanResult {
  const slug = rawSlug.replace(/^plan:/, "").replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
  const planId = `plan:${slug}`;
  const template: PlanTemplateKind = options?.template ?? "simple";
  const title = options?.title ?? slug.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  const today = new Date().toISOString().slice(0, 10);
  const planDir = path.join(spaceDir, "plans", slug);

  if (fs.existsSync(planDir)) {
    throw new Error(`Plan directory already exists: ${planDir}`);
  }

  const written: string[] = [];
  const write = (rel: string, content: string) => {
    const full = path.join(planDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
    written.push(rel);
  };

  const designApplicable = template !== "cli";
  const designPillarYaml = designApplicable
    ? `  design:\n    applicable: true\n    file: ./design/design.yaml`
    : `  design:\n    applicable: false\n    reason: "Non-UI CLI/SDK/MCP surface; contracts and ergonomics are verified via Architecture & Proof."`;

  write(
    "plan.yaml",
    `schema_version: 1
id: ${planId}
title: ${title}
status: draft
date: "${today}"
problem:
  summary: Describe the problem and target user value in 1-2 sentences.
  why: Why this matters now.
  outcomes:
    - Concrete observable outcome 1.
  non_goals:
    - Explicitly deferred scope item.
  must_not_change:
    - Existing invariants or compatibility contracts that must stay intact.
pillars:
  architecture:
    file: ./architecture/changes.yaml
    additions: ./architecture/additions
${designPillarYaml}
  execution:
    file: ./execution/execution.yaml
    progress: ./execution/progress.yaml
  proof:
    file: ./proof/proof.yaml
decisions:
  - id: decision:${slug}/primary-mechanism
    title: Key one-way architectural decision
    status: proposed
    reversibility: one-way
    choice: State the chosen mechanism.
    rationale: Why this mechanism fits the constraints.
    rejected:
      - { option: "Alternative approach", why_not: "Why it was ruled out" }
assumptions:
  - id: assumption:${slug}/initial-scope
    statement: State any open assumption made during drafting.
    if_wrong: What would need to change if this assumption is flipped.
questions: []
risks: []
`,
  );

  write(
    "architecture/changes.yaml",
    `schema_version: 1
relies_on: []
changes:
  - id: change:${slug}/foundation
    title: Core architecture and contracts
    requires:
      - id: requirement:${slug}/core-behavior
        text: Core contract and behavior verified end-to-end.
    adds: []
    ops: []
`,
  );

  fs.mkdirSync(path.join(planDir, "architecture", "additions", "systems"), { recursive: true });
  fs.mkdirSync(path.join(planDir, "architecture", "additions", "flows"), { recursive: true });
  fs.mkdirSync(path.join(planDir, "architecture", "additions", "externals"), { recursive: true });
  fs.mkdirSync(path.join(planDir, "reviews"), { recursive: true });

  if (template === "game") {
    write(
      "design/design.yaml",
      `schema_version: 1
design_system: new
artifacts:
  - id: lookdev-reference
    kind: image
    path: ./assets/lookdev.png
    label: Visual direction & palette reference
`,
    );
    fs.mkdirSync(path.join(planDir, "design", "assets"), { recursive: true });
  } else if (designApplicable) {
    write(
      "design/tokens.patch.json",
      JSON.stringify(
        {
          color: {
            $type: "color",
            surface: {
              canvas: { $value: { light: "#ffffff", dark: "#0f172a" } },
              muted: { $value: { light: "#f8fafc", dark: "#1e293b" } },
            },
            accent: {
              primary: { $value: { light: "#4f46e5", dark: "#818cf8" } },
            },
          },
        },
        null,
        2,
      ) + "\n",
    );
    write(
      "design/prototypes/main.html",
      `<!doctype html>
<html>
<head><meta charset="utf-8"><style>
  body { margin: 0; font-family: system-ui, sans-serif; background: var(--color-surface-canvas, #fff); color: #0f172a; padding: 24px; }
  .card { background: var(--color-surface-muted, #f8fafc); border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; }
</style></head>
<body>
  <div class="card" data-gw-state="default">Main Screen Prototype (Default State)</div>
  <div class="card" data-gw-state="loading">Loading...</div>
  <div class="card" data-gw-state="error">Something went wrong. Retry.</div>
</body>
</html>
`,
    );
    write(
      "design/design.yaml",
      `schema_version: 1
design_system: ${template === "simple" ? "new" : "extend"}
tokens_patch: ./tokens.patch.json
screens:
  - screen: screen:web-app/main
    prototype: ./prototypes/main.html
    fidelity: low
    viewports: [mobile-390, desktop-1280]
    states:
      - { id: default, label: "Default state" }
      - { id: loading, label: "Loading state" }
      - { id: error, label: "Recoverable error" }
    bindings: []
`,
    );
  }

  const defaultTarget =
    template === "distributed"
      ? `{ repo: main-repo }`
      : `{ new_repo: ${slug} }`;

  write(
    "execution/execution.yaml",
    `schema_version: 1
milestones:
  - id: milestone:${slug}/m1-foundation
    name: M1 · Foundation & Contracts
work_items:
  - id: work-item:${slug}/contracts
    title: Lay shared contracts and schemas
    summary: Define core types, persistence schema, and API/event interfaces.
    milestone: milestone:${slug}/m1-foundation
    target: ${defaultTarget}
    owns: [packages/contracts]
    implements: [change:${slug}/foundation]
    verified_by: [test:${slug}/core-check]
`,
  );

  write(
    "execution/progress.yaml",
    `schema_version: 1
events: []
`,
  );

  const defaultLevel = template === "game" ? "benchmark" : template === "cli" ? "contract" : "integration";
  write(
    "proof/proof.yaml",
    `schema_version: 1
tests:
  - id: test:${slug}/core-check
    level: ${defaultLevel}
    kind: check
    name: Verify core requirement end-to-end
    env: local
    proves:
      - change:${slug}/foundation
      - requirement:${slug}/core-behavior
    given: A clean local test environment
    when: The core flow is executed
    then:
      - All assertions pass with zero errors
`,
  );

  return { plan_id: planId, slug, dir: planDir, template, files_written: written };
}

export interface DesignBrief {
  readonly plan_id: string;
  readonly design_system: string;
  readonly direction?: SpaceModel["design_system"] extends infer T ? (T extends { direction?: infer D } ? D : never) : never;
  readonly components: readonly NonNullable<NonNullable<SpaceModel["design_system"]>["components"]>[number][];
  readonly tokens: readonly CompiledToken[];
  readonly tokens_css: string;
  readonly screens: readonly {
    readonly screen: string;
    readonly prototype: string;
    readonly baseline?: string;
    readonly fidelity: string;
    readonly states: readonly { readonly id: string; readonly label: string }[];
    readonly a11y?: { readonly live_regions?: readonly string[]; readonly keyboard_order?: readonly string[] };
    readonly bindings: readonly { readonly selector: string; readonly region?: string; readonly calls?: string; readonly reads?: readonly string[] }[];
  }[];
  readonly artifacts: readonly { readonly id: string; readonly kind: string; readonly path: string; readonly label?: string }[];
}

export function buildDesignBrief(space: SpaceModel, plan: LoadedPlan): DesignBrief {
  const designDir = plan.manifest.pillars.design.applicable
    ? path.dirname(path.resolve(plan.dir, plan.manifest.pillars.design.file))
    : plan.dir;
  const patchTokens = plan.design?.tokens_patch
    ? loadJsonObjectSafe(path.resolve(designDir, plan.design.tokens_patch))
    : undefined;
  const compiled = compileDtcgTokens(
    space.design_system?.tokens as Record<string, unknown> | undefined,
    patchTokens,
  );
  return {
    plan_id: plan.id,
    design_system: plan.design?.design_system ?? "inherit",
    ...(space.design_system?.direction ? { direction: space.design_system.direction } : {}),
    components: space.design_system?.components ?? [],
    tokens: compiled.tokens,
    tokens_css: compiled.css,
    screens: (plan.design?.screens ?? []).map((s) => ({
      screen: s.screen,
      prototype: s.prototype,
      ...(s.baseline ? { baseline: s.baseline } : {}),
      fidelity: s.fidelity,
      states: s.states,
      ...(s.a11y ? { a11y: s.a11y } : {}),
      bindings: s.bindings ?? [],
    })),
    artifacts: (plan.design?.artifacts ?? []).map((a) => ({
      id: a.id,
      kind: a.kind,
      path: a.path,
      ...(a.label ? { label: a.label } : {}),
    })),
  };
}
