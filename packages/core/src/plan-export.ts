import fs from "node:fs";
import path from "node:path";
import type { PlanWorkItem } from "@groundwork/schema";
import type { LoadedPlan, SpaceModel } from "./model.js";
import { applyPlan } from "./plan-apply.js";

export interface PlanWaveReport {
  readonly plan_id: string;
  readonly ready_now: readonly { readonly work_item: PlanWorkItem; readonly wave: number }[];
  readonly waiting_on_human: readonly { readonly work_item: PlanWorkItem; readonly wave: number; readonly needs: readonly string[] }[];
  readonly in_progress: readonly { readonly work_item: PlanWorkItem; readonly wave: number }[];
  readonly blocked_by_deps: readonly { readonly work_item: PlanWorkItem; readonly wave: number; readonly waiting_on: readonly string[] }[];
  readonly done: readonly { readonly work_item: PlanWorkItem; readonly wave: number }[];
}

export function computeWorkItemWaves(workItems: readonly PlanWorkItem[]): Map<string, number> {
  const idSet = new Set(workItems.map((w) => w.id));
  const depsOf = new Map<string, string[]>();
  for (const wi of workItems) {
    depsOf.set(wi.id, (wi.depends_on ?? []).filter((d) => idSet.has(d)));
  }
  const waveById = new Map<string, number>();
  const visiting = new Set<string>();
  const getWave = (id: string): number => {
    const cached = waveById.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const deps = depsOf.get(id) ?? [];
    const w = deps.length === 0 ? 0 : Math.max(...deps.map(getWave)) + 1;
    visiting.delete(id);
    waveById.set(id, w);
    return w;
  };
  for (const wi of workItems) getWave(wi.id);
  return waveById;
}

export function computePlanNext(_space: SpaceModel, plan: LoadedPlan): PlanWaveReport {
  const items = plan.execution.work_items;
  const waveById = computeWorkItemWaves(items);
  const statusByWi = new Map<string, string>();
  for (const ev of plan.progress?.events ?? []) statusByWi.set(ev.work_item, ev.status);

  const ready_now: { work_item: PlanWorkItem; wave: number }[] = [];
  const waiting_on_human: { work_item: PlanWorkItem; wave: number; needs: readonly string[] }[] = [];
  const in_progress: { work_item: PlanWorkItem; wave: number }[] = [];
  const blocked_by_deps: { work_item: PlanWorkItem; wave: number; waiting_on: readonly string[] }[] = [];
  const done: { work_item: PlanWorkItem; wave: number }[] = [];

  for (const wi of items) {
    const wave = waveById.get(wi.id) ?? 0;
    const status = statusByWi.get(wi.id) ?? "todo";
    if (status === "done") {
      done.push({ work_item: wi, wave });
      continue;
    }
    if (status === "in_progress" || status === "in_review") {
      in_progress.push({ work_item: wi, wave });
      continue;
    }
    const unmetDeps = (wi.depends_on ?? []).filter((d) => statusByWi.get(d) !== "done");
    if (unmetDeps.length > 0) {
      blocked_by_deps.push({ work_item: wi, wave, waiting_on: unmetDeps });
      continue;
    }
    if ((wi.needs?.length ?? 0) > 0) {
      waiting_on_human.push({ work_item: wi, wave, needs: wi.needs! });
      continue;
    }
    ready_now.push({ work_item: wi, wave });
  }

  const byWave = (a: { wave: number }, b: { wave: number }) => a.wave - b.wave;
  ready_now.sort(byWave);
  waiting_on_human.sort(byWave);
  blocked_by_deps.sort(byWave);

  return { plan_id: plan.id, ready_now, waiting_on_human, in_progress, blocked_by_deps, done };
}

export function exportPlanMarkdown(space: SpaceModel, plan: LoadedPlan): string {
  const applied = applyPlan(space, plan.id);
  const waveById = computeWorkItemWaves(plan.execution.work_items);
  const lines: string[] = [];

  lines.push(`# ${plan.manifest.title} (\`${plan.id}\`)`);
  lines.push("");
  lines.push(`**Status:** \`${plan.manifest.status}\`${plan.manifest.date ? ` · **Date:** ${plan.manifest.date}` : ""}`);
  lines.push("");
  lines.push("## Scope & Problem");
  lines.push("");
  lines.push(plan.manifest.problem.summary);
  if (plan.manifest.problem.why) {
    lines.push("");
    lines.push(`> ${plan.manifest.problem.why}`);
  }
  if ((plan.manifest.problem.outcomes?.length ?? 0) > 0) {
    lines.push("", "### In-Scope Outcomes");
    for (const o of plan.manifest.problem.outcomes!) lines.push(`- ${o}`);
  }
  if ((plan.manifest.problem.must_not_change?.length ?? 0) > 0) {
    lines.push("", "### Must Not Change");
    for (const m of plan.manifest.problem.must_not_change!) lines.push(`- ${m}`);
  }
  if ((plan.manifest.problem.non_goals?.length ?? 0) > 0) {
    lines.push("", "### Non-Goals");
    for (const ng of plan.manifest.problem.non_goals!) lines.push(`- ${ng}`);
  }

  if ((plan.manifest.decisions?.length ?? 0) > 0) {
    lines.push("", "## Decision Records");
    for (const d of plan.manifest.decisions!) {
      lines.push("", `### ${d.title} (\`${d.id}\` · ${d.status}${d.reversibility ? ` · ${d.reversibility}` : ""})`);
      if (d.choice) lines.push(`- **Choice:** ${d.choice}`);
      if (d.rationale) lines.push(`- **Rationale:** ${d.rationale}`);
      if ((d.rejected?.length ?? 0) > 0) {
        lines.push(`- **Rejected:** ${d.rejected!.map((r) => `\`${r.option}\` (${r.why_not})`).join("; ")}`);
      }
      if ((d.affects?.length ?? 0) > 0) {
        lines.push(`- **Affects:** ${d.affects!.map((a) => `\`${a}\``).join(", ")}`);
      }
    }
  }

  if ((plan.manifest.assumptions?.length ?? 0) > 0) {
    lines.push("", "## Assumptions");
    for (const a of plan.manifest.assumptions!) {
      lines.push(`- **${a.statement}**${a.if_wrong ? ` _(If wrong: ${a.if_wrong})_` : ""}`);
    }
  }

  lines.push("", `## 1. Architecture Diff (${applied.diff.length} changes)`);
  for (const d of applied.diff) {
    lines.push(`- **[${d.kind}]** \`${d.entity_id}\` _(${d.change_id})_${d.detail ? ` — ${d.detail}` : ""}`);
  }

  lines.push("", `## 3. Execution Waves (${plan.execution.work_items.length} work items)`);
  const sortedWis = [...plan.execution.work_items].sort(
    (a, b) => (waveById.get(a.id) ?? 0) - (waveById.get(b.id) ?? 0),
  );
  for (const wi of sortedWis) {
    const wave = waveById.get(wi.id) ?? 0;
    const target = "repo" in wi.target ? `repo:${wi.target.repo}` : "new_repo" in wi.target ? `new_repo:${wi.target.new_repo}` : `external:${wi.target.external}`;
    const deps = (wi.depends_on?.length ?? 0) > 0 ? ` · depends_on: ${wi.depends_on!.join(", ")}` : "";
    const needs = (wi.needs?.length ?? 0) > 0 ? ` · needs: ${wi.needs!.join(", ")}` : "";
    lines.push(`- **Wave ${wave}** · \`${wi.id}\` — **${wi.title}** (${target}${deps}${needs})`);
  }

  lines.push("", `## 4. Proof Matrix (${plan.proof.tests.length} tests)`);
  for (const t of plan.proof.tests) {
    lines.push(`- \`${t.id}\` **[${t.level}${t.kind ? `/${t.kind}` : ""} · ${t.env}]** ${t.name} — proves: ${t.proves.map((p) => `\`${p}\``).join(", ")}`);
  }

  return lines.join("\n") + "\n";
}

export interface GitHubIssueExportItem {
  readonly work_item_id: string;
  readonly wave: number;
  readonly milestone: string;
  readonly target_kind: "repo" | "new_repo" | "external";
  readonly target_key: string;
  readonly repo_remote?: string;
  readonly title: string;
  readonly labels: readonly string[];
  readonly depends_on: readonly string[];
  readonly body: string;
}

export interface GitHubExportBundle {
  readonly plan_id: string;
  readonly plan_title: string;
  readonly issues: readonly GitHubIssueExportItem[];
}

export function exportPlanGitHub(space: SpaceModel, plan: LoadedPlan): GitHubExportBundle {
  const applied = applyPlan(space, plan.id);
  const waveById = computeWorkItemWaves(plan.execution.work_items);
  const changeById = new Map(plan.changes.changes.map((c) => [c.id, c]));
  const testById = new Map(plan.proof.tests.map((t) => [t.id, t]));
  const msById = new Map(plan.execution.milestones.map((m) => [m.id, m]));

  const issues: GitHubIssueExportItem[] = plan.execution.work_items.map((wi) => {
    const wave = waveById.get(wi.id) ?? 0;
    const targetKind = "repo" in wi.target ? "repo" : "new_repo" in wi.target ? "new_repo" : "external";
    const targetKey = "repo" in wi.target ? wi.target.repo : "new_repo" in wi.target ? wi.target.new_repo : wi.target.external;
    const repoRemote = targetKind === "repo" ? space.config.repos?.[targetKey]?.remote : undefined;

    const labels = [`groundwork:${plan.slug}`, `wave:${wave}`];
    if (wi.team) labels.push(`team:${wi.team.replace(/^team:/, "")}`);
    if (wi.rollout_phase) labels.push(`rollout:${wi.rollout_phase}`);
    if ((wi.needs?.length ?? 0) > 0) labels.push("waiting-on-human");

    const bodyLines: string[] = [];
    bodyLines.push(`> Generated from GroundWork plan \`${plan.id}\` · Work Item \`${wi.id}\` · Wave ${wave}`);
    bodyLines.push("");
    if (wi.summary) {
      bodyLines.push(wi.summary, "");
    }
    bodyLines.push(`**Plan Context:** ${plan.manifest.problem.summary}`);
    if ((plan.manifest.problem.must_not_change?.length ?? 0) > 0) {
      bodyLines.push("", "### Must Not Change");
      for (const m of plan.manifest.problem.must_not_change!) bodyLines.push(`- ${m}`);
    }

    if ((wi.owns?.length ?? 0) > 0) {
      bodyLines.push("", `### Owned Scope`, wi.owns!.map((o) => `- \`${o}\``).join("\n"));
    }

    // Relevant ADRs (matching owned entities or global decisions)
    const relevantDecisions = (plan.manifest.decisions ?? []).filter((d) => {
      if (!d.affects?.length || !wi.owns?.length) return true;
      return d.affects.some((a) => wi.owns!.includes(a));
    });
    if (relevantDecisions.length > 0) {
      bodyLines.push("", "### Settled Decisions (ADRs)");
      for (const d of relevantDecisions) {
        bodyLines.push(`- **${d.title}**${d.reversibility ? ` (${d.reversibility})` : ""}: ${d.choice ?? d.rationale ?? d.status}`);
        if (d.rejected?.length) {
          bodyLines.push(`  - _Do not use:_ ${d.rejected.map((r) => `${r.option} (${r.why_not})`).join("; ")}`);
        }
      }
    }

    // Architecture changes implemented by this work item
    if ((wi.implements?.length ?? 0) > 0) {
      bodyLines.push("", "### Architecture Changes");
      for (const chgId of wi.implements!) {
        const chg = changeById.get(chgId);
        bodyLines.push(`- **${chg?.title ?? chgId}** (\`${chgId}\`)`);
        for (const d of applied.diff.filter((x) => x.change_id === chgId)) {
          bodyLines.push(`  - \`[${d.kind}]\` \`${d.entity_id}\`${d.detail ? ` — ${d.detail}` : ""}`);
        }
      }
    }

    // Acceptance criteria from Proof pillar
    if ((wi.verified_by?.length ?? 0) > 0) {
      bodyLines.push("", "### Acceptance Criteria (Proof)");
      for (const tid of wi.verified_by!) {
        const t = testById.get(tid);
        if (!t) continue;
        bodyLines.push(`- [ ] **${t.name}** (\`${t.id}\` · \`${t.level}\` · \`${t.env}\`)`);
        if (t.given) bodyLines.push(`  - **Given:** ${t.given}`);
        if (t.when) bodyLines.push(`  - **When:** ${t.when}`);
        if (t.then) {
          const thens = Array.isArray(t.then) ? t.then : [t.then];
          for (const th of thens) bodyLines.push(`  - **Then:** ${th}`);
        }
        if (t.command) bodyLines.push(`  - **Command:** \`${t.command}\``);
      }
    }

    if ((wi.depends_on?.length ?? 0) > 0) {
      bodyLines.push("", "### Dependencies");
      for (const dep of wi.depends_on!) bodyLines.push(`- Blocked by \`${dep}\``);
    }

    return {
      work_item_id: wi.id,
      wave,
      milestone: msById.get(wi.milestone)?.name ?? wi.milestone,
      target_kind: targetKind,
      target_key: targetKey,
      ...(repoRemote ? { repo_remote: repoRemote } : {}),
      title: `[${plan.slug}] ${wi.title}`,
      labels,
      depends_on: wi.depends_on ?? [],
      body: bodyLines.join("\n") + "\n",
    };
  });

  return { plan_id: plan.id, plan_title: plan.manifest.title, issues };
}

export interface OrchestrateExportFile {
  readonly path: string;
  readonly content: string;
}

export interface OrchestrateExportBundle {
  readonly plan_id: string;
  readonly files: readonly OrchestrateExportFile[];
}

export function exportPlanOrchestrate(
  space: SpaceModel,
  plan: LoadedPlan,
  outDir?: string,
): OrchestrateExportBundle {
  const applied = applyPlan(space, plan.id);
  const testById = new Map(plan.proof.tests.map((t) => [t.id, t]));
  const files: OrchestrateExportFile[] = [];

  // 1. VISION-AND-SCOPE.md
  const visionLines = [
    `# ${plan.manifest.title}`,
    "",
    "## The request",
    plan.manifest.problem.summary,
    "",
    "## Goal",
    plan.manifest.problem.why ?? plan.manifest.problem.summary,
    "",
    "## First release",
    ...(plan.manifest.problem.outcomes?.length
      ? plan.manifest.problem.outcomes.map((o) => `- ${o}`)
      : plan.changes.changes.map((c) => `- ${c.title}`)),
    "",
    "## Decisions",
    ...(plan.manifest.decisions?.length
      ? plan.manifest.decisions.map(
          (d, idx) =>
            `${idx + 1}. **${d.title}** (${d.reversibility ?? "two-way"}): ${d.choice ?? d.rationale ?? d.status}${d.rejected?.length ? ` — Rejected: ${d.rejected.map((r) => `${r.option} (${r.why_not})`).join("; ")}` : ""}`,
        )
      : ["- None recorded."]),
    "",
    "## How it will be judged",
    ...plan.proof.tests.map((t) => `- **${t.name}** (\`${t.level}\`, \`${t.env}\`)`),
    "",
    "## Never part of this",
    ...(plan.manifest.problem.non_goals?.length ? plan.manifest.problem.non_goals.map((n) => `- ${n}`) : ["- None specified."]),
    "",
    "## Must not change",
    ...(plan.manifest.problem.must_not_change?.length ? plan.manifest.problem.must_not_change.map((m) => `- ${m}`) : ["- None specified."]),
  ];
  files.push({ path: "VISION-AND-SCOPE.md", content: visionLines.join("\n") + "\n" });

  // 2. GLOSSARY.md
  const allGlossary = [...space.glossary, ...plan.additions_glossary];
  if (allGlossary.length > 0) {
    const gLines = ["# Glossary", ""];
    for (const g of allGlossary) {
      gLines.push(`### ${g.term}`, "", g.definition);
      if (g.refers_to) gLines.push("", `Entity: \`${g.refers_to}\``);
      gLines.push("");
    }
    files.push({ path: "GLOSSARY.md", content: gLines.join("\n") });
  }

  // Group work items into Orchestrate modules by target repo / first owns entry
  const modulesMap = new Map<string, PlanWorkItem[]>();
  for (const wi of plan.execution.work_items) {
    const rawMod =
      wi.owns?.[0]?.replace(/^[a-z]+:/, "").replace(/[^a-z0-9-]+/gi, "-") ??
      ("repo" in wi.target ? wi.target.repo : "new_repo" in wi.target ? wi.target.new_repo : wi.target.external);
    const modSlug = rawMod.toLowerCase().replace(/^-|-$/g, "") || "core";
    const list = modulesMap.get(modSlug) ?? [];
    list.push(wi);
    modulesMap.set(modSlug, list);
  }

  // 3. ARCHITECTURE.md
  const archLines = [
    `# Architecture — ${plan.manifest.title}`,
    "",
    "## Modules",
    ...[...modulesMap.entries()].map(
      ([mod, wis]) => `- **${mod}** (\`modules/${mod}/\`): ${wis.map((w) => w.title).join("; ")}`,
    ),
    "",
    "## Systems & Diff",
    ...applied.diff.map((d) => `- \`[${d.kind}]\` \`${d.entity_id}\`${d.detail ? ` — ${d.detail}` : ""}`),
  ];
  files.push({ path: "ARCHITECTURE.md", content: archLines.join("\n") + "\n" });

  // 4. Per-module DESIGN.md, PLAN.md, DONE.json
  for (const [modSlug, wis] of modulesMap.entries()) {
    const designLines = [
      `# Design — ${modSlug}`,
      "",
      "## Scope & Invariants",
      ...(plan.manifest.problem.must_not_change?.map((m) => `- ${m}`) ?? ["- Preserve existing contracts."]),
      "",
      "## Work Packages",
      ...wis.map((w) => `- **${w.title}** (\`${w.id}\`): ${w.summary ?? ""}`),
    ];
    files.push({ path: `modules/${modSlug}/DESIGN.md`, content: designLines.join("\n") + "\n" });

    const planLines = [
      `# Plan — ${modSlug}`,
      "",
      ...(plan.manifest.assumptions?.length
        ? ["## Open for the user", ...plan.manifest.assumptions.map((a) => `- Assumption: ${a.statement}`), ""]
        : []),
      "## Work Packages",
      ...wis.map((w, idx) => `- **WP${idx + 1}: ${w.title}** (\`${w.id}\` · closes \`${w.milestone}\`)`),
    ];
    files.push({ path: `modules/${modSlug}/PLAN.md`, content: planLines.join("\n") + "\n" });

    const doneJson = {
      module: modSlug,
      work_packages: wis.map((w, idx) => ({
        id: `WP${idx + 1}`,
        groundwork_id: w.id,
        name: w.title,
        closes: w.milestone,
        depends_on: w.depends_on ?? [],
        items: (w.verified_by ?? []).map((tid) => {
          const t = testById.get(tid);
          const kind = t?.kind ?? (t?.level === "manual" || t?.level === "visual" || t?.level === "playtest" ? "inspect" : "check");
          return {
            id: tid,
            claim: t?.name ?? tid,
            proof: {
              kind,
              ...(t?.command ? { command: t.command } : {}),
              ...(t?.reference ? { reference: t.reference } : {}),
              ...(t?.budgets?.length ? { budgets: t.budgets } : {}),
            },
            ...(w.needs?.length ? { needs: w.needs } : {}),
          };
        }),
      })),
    };
    files.push({ path: `modules/${modSlug}/DONE.json`, content: JSON.stringify(doneJson, null, 2) + "\n" });
  }

  if (outDir) {
    for (const f of files) {
      const full = path.join(outDir, f.path);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, f.content, "utf8");
    }
  }

  return { plan_id: plan.id, files };
}
