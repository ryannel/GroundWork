import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  applyPlan,
  buildDesignBrief,
  buildHandlersBrief,
  buildIndex,
  buildOrientBrief,
  checkPlanDrift,
  checkWorkspaceRepos,
  computeBaseLock,
  computeCompleteness,
  computePlanNext,
  discoverWorkspaces,
  evaluateComponentHandlers,
  evaluatePlanGates,
  exportPlanGitHub,
  exportPlanMarkdown,
  exportPlanOrchestrate,
  findNearestWorkspaceDir,
  initPlan,
  loadSpace,
  moveId,
  queryContext,
  queryFind,
  queryImpact,
  queryTrace,
  reanchorMovedCitesInSpace,
  reconcilePlanAgainstSpace,
  refreshWorkspaceRepos,
  resolveSpaceDir,
  scaffoldComponentHandlers,
  syncComponentFromEvidence,
  syncSkillsToWorkspace,
  syncSpaceFromEvidence,
  withSpaceStore,
  type ContextFocus,
  type PlanTemplateKind,
} from "@groundwork/core";
import { exportJsonSchemas, generateSchemaMarkdown, type PlanGate } from "@groundwork/schema";
import { checkCiteAnchors, scanRepository } from "@groundwork/scanner";
import { startServer } from "./server.js";
import { addWorkspace } from "./workspace-add.js";

function printHelp(): void {
  console.log(`Groundwork CLI

Usage:
  groundwork serve [--port 3456]

  groundwork workspace list [--json]
  groundwork workspace add <repo-or-path> [--name <dir>] [--branch <branch>] [--json]
  groundwork workspace init <dir> [--id <id>] [--name <name>] [--mode org|projects]
  groundwork workspace check <ws> [--project <id>] [--json]
  groundwork workspace status <ws> [--project <id>] [--fetch] [--repo <key>] [--json]
  groundwork workspace refresh <ws> [--project <id>] [--fetch] [--pull] [--sync] [--force] [--repo <key>] [--json]

  groundwork scan <repo-path> [--out <dir>] [--json]
  groundwork sync <component-id | --all> --workspace <ws> [--project <id>] [--write] [--json]

  groundwork map find <query> [--workspace <ws>] [--kind <k>] [--system <id>] [--component <id>] [--limit <n>] [--json]
  groundwork map show <id> [--workspace <ws>] [--json]
  groundwork map calls <id> [--workspace <ws>] [--json]
  groundwork map callers <id> [--workspace <ws>] [--json]
  groundwork map impact <id> [--workspace <ws>] [--direction upstream|downstream|both] [--depth <n>] [--json]
  groundwork map trace <from-id> [--to <to-id>] [--depth <n>] [--workspace <ws>] [--json]
  groundwork map context <id> [--focus all|behavior|contracts|data|gaps|ui] [--budget <tokens>] [--workspace <ws>] [--json]
  groundwork map gaps [--workspace <ws>] [--axis <axis>] [--severity <sev>] [--blocking] [--component <id>] [--system <id>] [--limit <n>] [--json]
  groundwork map completeness [--workspace <ws>] [--json]

  groundwork cites reanchor [--workspace <ws>] [--dry-run] [--json]
  groundwork skills sync <dir> [--dry-run] [--json]
  groundwork schema export [--out <dir>] [--json]
  groundwork schema docs [--out <file>]

  groundwork orient list --workspace <ws> [--project <id>] [--missing] [--json]
  groundwork orient brief <component-id> --workspace <ws> [--project <id>] [--json]

  groundwork handlers list --workspace <ws> [--project <id>] [--missing] [--json]
  groundwork handlers brief <component-id> --workspace <ws> [--project <id>] [--json]
  groundwork handlers scaffold <component-id> --workspace <ws> [--project <id>] [--write] [--json]

  groundwork plan init <slug> --workspace <ws> [--project <id>] [--template simple|distributed|game|cli] [--title <title>] [--json]
  groundwork plan check <plan-id> --workspace <ws> [--project <id>] [--gate draft|ready] [--milestone <id>] [--json]
  groundwork plan diff <plan-id> --workspace <ws> [--project <id>] [--json]
  groundwork plan next <plan-id> --workspace <ws> [--project <id>] [--json]
  groundwork plan export <plan-id> --format markdown|github|orchestrate [--out <dir>] [--apply] --workspace <ws> [--project <id>] [--json]
  groundwork plan lock-base <plan-id> --workspace <ws> [--project <id>]
  groundwork plan land <plan-id> --workspace <ws> [--project <id>] [--json]

  groundwork design brief <plan-id> --workspace <ws> [--project <id>] [--json]

  groundwork id move <old-id> <new-id> --workspace <ws> [--project <id>] [--dry-run] [--json]
`);
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1] && !args[idx + 1]!.startsWith("--")) {
    return args[idx + 1];
  }
  return undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function findGroundworkRoot(): string {
  return process.cwd();
}

function resolveSpaceFromArgs(args: string[], positionalWs?: string) {
  const root = findGroundworkRoot();
  const wsArg = positionalWs ?? getFlag(args, "--workspace");
  const projectArg = getFlag(args, "--project");
  const all = discoverWorkspaces(root);

  if (!wsArg) {
    // Auto-detect nearest workspace directory from cwd if present
    const nearest = findNearestWorkspaceDir(root);
    if (nearest) {
      return { workspace: undefined, spaceDir: nearest, space: loadSpace(nearest) };
    }
    throw new Error(`Missing --workspace <id>. Registered workspaces: ${all.map((w) => w.id).join(", ") || "(none)"}`);
  }

  // Allow direct path to a space directory containing workspace.yaml or space.yaml
  const maybeDir = path.resolve(wsArg);
  if (
    fs.existsSync(path.join(maybeDir, "workspace.yaml")) ||
    fs.existsSync(path.join(maybeDir, "space.yaml"))
  ) {
    return { workspace: undefined, spaceDir: maybeDir, space: loadSpace(maybeDir) };
  }

  const found = all.find((w) => w.id === wsArg || w.id === `workspace:${wsArg}`);
  if (!found) {
    throw new Error(`Workspace '${wsArg}' not found. Available: ${all.map((w) => w.id).join(", ")}`);
  }
  const spaceDir = resolveSpaceDir(found, projectArg);
  return { workspace: found, spaceDir, space: loadSpace(spaceDir) };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const asJson = hasFlag(args, "--json");

  if (!cmd || cmd === "--help" || cmd === "-h") {
    printHelp();
    process.exit(0);
  }

  try {
    if (cmd === "serve") {
      const port = Number(getFlag(args, "--port") ?? "3456");
      const root = findGroundworkRoot();
      const uiDistDir = path.join(root, "packages", "ui", "dist");
      startServer({ groundworkRoot: root, port, uiDistDir });
      return;
    }

    if (cmd === "scan") {
      const repoPath = args[1];
      if (!repoPath) throw new Error("Missing <repo-path>");
      const outDir = getFlag(args, "--out");
      const result = await scanRepository(repoPath, { outDir });
      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      const { repository, inventory, anchors, callGraph, warnings } = result;
      console.log(`=== Groundwork Scan: ${repository.repo_name} ===`);
      console.log(`Commit:   ${repository.commit.slice(0, 12)} (${repository.branch}${repository.dirty ? ", dirty" : ""})`);
      console.log(`Packages: ${repository.package_roots.length}`);
      console.log(`Surfaces: ${inventory.summary.total_surfaces} total (${Object.keys(anchors.anchors).length} cite anchors)`);
      console.log(`Graph:    ${callGraph.symbols.length} symbols, ${callGraph.edges.length} call edges, ${callGraph.wrappers.length} HTTP wrappers`);
      for (const cc of inventory.cross_checks) {
        console.log(`Cross-check [${cc.facet}]: spec=${cc.spec_count}, code=${cc.code_count}, matched=${cc.matched}, spec_only=${cc.spec_only.length}, code_only=${cc.code_only.length}`);
      }
      for (const w of warnings) {
        console.log(`WARNING:  ${w}`);
      }
      if (outDir) console.log(`Wrote repository.json, inventory.json, cite-anchors.json, structure.json, call-graph.json -> ${outDir}`);
      return;
    }

    if (cmd === "workspace") {
      const sub = args[1];
      const root = findGroundworkRoot();
      if (sub === "list") {
        const list = discoverWorkspaces(root);
        if (asJson) {
          console.log(JSON.stringify(list, null, 2));
          return;
        }
        for (const ws of list) {
          console.log(`${ws.id}  (${ws.mode}, ${ws.source})  ${ws.root_dir}${ws.projects.length ? `  projects: ${ws.projects.join(", ")}` : ""}`);
        }
        return;
      }

      if (sub === "add") {
        const source = args[2];
        if (!source) {
          throw new Error("Usage: groundwork workspace add <owner/repo | git-url | local-dir> [--name <dir>] [--branch <branch>] [--json]");
        }
        const dirName = getFlag(args, "--name");
        const branch = getFlag(args, "--branch");
        const result = addWorkspace({ groundworkRoot: root, source, dirName, branch });
        if (asJson) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        const verb = result.cloned ? "Cloned" : "Registered";
        console.log(`${verb} workspace ${result.id} (${result.name}) at ${result.root_dir}`);
        console.log(`  Systems: ${result.systems_count}  |  Repos: ${result.repos_count}  |  Mode: ${result.mode}`);
        console.log(`  Next: npm run serve   or   groundwork map find <query> --workspace ${result.id}`);
        return;
      }

      if (sub === "init") {
        const targetDir = args[2];
        if (!targetDir) throw new Error("Missing <dir>");
        const absDir = path.resolve(targetDir);
        const slug = path.basename(absDir);
        const id = getFlag(args, "--id") ?? `workspace:${slug}`;
        const name = getFlag(args, "--name") ?? slug;
        const mode = getFlag(args, "--mode") ?? "org";

        fs.mkdirSync(absDir, { recursive: true });
        if (mode === "projects") {
          fs.mkdirSync(path.join(absDir, "projects"), { recursive: true });
          fs.mkdirSync(path.join(absDir, "shared", "externals"), { recursive: true });
          fs.writeFileSync(
            path.join(absDir, "workspace.yaml"),
            `schema_version: 1\nid: ${id}\nname: ${name}\nprojects: []\n`,
          );
        } else {
          for (const d of ["systems", "externals", "flows", "plans", "evidence", "unassigned/stores", "unassigned/topics"]) {
            fs.mkdirSync(path.join(absDir, d), { recursive: true });
          }
          fs.writeFileSync(
            path.join(absDir, "workspace.yaml"),
            `schema_version: 1\nid: ${id}\nname: ${name}\nrepos: {}\n`,
          );
        }
        const ptrFile = path.join(root, "workspaces", `${slug}.yaml`);
        fs.mkdirSync(path.dirname(ptrFile), { recursive: true });
        fs.writeFileSync(
          ptrFile,
          `schema_version: 1\nid: ${id}\nname: ${name}\nroot: ${path.relative(path.dirname(ptrFile), absDir)}\n`,
        );
        try {
          syncSkillsToWorkspace(absDir);
        } catch {
          // Best-effort skill sync if bundled skills directory is unavailable
        }
        console.log(`Initialized ${mode} workspace ${id} at ${absDir} and registered pointer ${ptrFile}`);
        return;
      }

      if (sub === "check") {
        const wsArg = args[2];
        const { space } = resolveSpaceFromArgs(args, wsArg);
        const index = buildIndex(space);
        const completeness = computeCompleteness(space);
        const orientationProblems = completeness.components.flatMap((c) => c.orientation?.problems ?? []);
        const allProblems = [...space.problems, ...index.problems, ...orientationProblems];
        const planReports = space.plans.map((p) => evaluatePlanGates(space, p, p.manifest.status));
        const output = {
          space_id: space.config.id,
          problems: allProblems,
          gaps_count: index.gaps.length,
          completeness: completeness.summary,
          plans: planReports.map((r) => ({ plan_id: r.plan_id, gate: r.target_gate, passed: r.passed, violations: r.violations.length })),
        };
        if (asJson) {
          console.log(JSON.stringify(output, null, 2));
        } else {
          console.log(`Workspace check: ${space.config.id}`);
          console.log(`  Problems: ${allProblems.length} (${allProblems.filter((p) => p.severity === "error").length} errors, ${allProblems.filter((p) => p.severity === "warning").length} warnings)`);
          for (const p of allProblems) console.log(`    [${p.severity}] ${p.code}: ${p.message}`);
          console.log(`  Systems: ${space.systems.length}, Components: ${completeness.summary.total_components}, Edges: ${index.edges.length}, Gaps: ${index.gaps.length}`);
          for (const pr of planReports) {
            console.log(`  Plan ${pr.plan_id} (gate: ${pr.target_gate}): ${pr.passed ? "PASS" : "FAIL"} (${pr.violations.length} findings)`);
          }
        }
        const hasErrors = allProblems.some((p) => p.severity === "error") || planReports.some((r) => !r.passed);
        if (hasErrors) process.exit(1);
        return;
      }

      if (sub === "status") {
        const wsArg = args[2];
        const { space } = resolveSpaceFromArgs(args, wsArg);
        const fetch = hasFlag(args, "--fetch");
        const repoFilter = getFlag(args, "--repo");
        const entries = checkWorkspaceRepos(space, {
          fetch,
          ...(repoFilter ? { repos: repoFilter.split(",").map((s) => s.trim()).filter(Boolean) } : {}),
        });
        if (asJson) {
          console.log(JSON.stringify({ space_id: space.config.id, repos: entries }, null, 2));
          return;
        }
        const staleCount = entries.filter((e) => e.status !== "up_to_date").length;
        console.log(`Workspace repo status: ${space.config.id} (${entries.length} repos, ${staleCount} need attention)`);
        for (const e of entries) {
          const badge = e.status === "up_to_date" ? "✓" : e.status === "missing_path" || e.status === "not_git_repo" ? "✗" : "↻";
          console.log(`  ${badge} ${e.repo_key} [${e.status}] ${e.reason}`);
        }
        return;
      }

      if (sub === "refresh") {
        const wsArg = args[2];
        const { space } = resolveSpaceFromArgs(args, wsArg);
        const fetch = hasFlag(args, "--fetch");
        const pull = hasFlag(args, "--pull");
        const sync = hasFlag(args, "--sync");
        const force = hasFlag(args, "--force");
        const repoFilter = getFlag(args, "--repo");
        const res = await refreshWorkspaceRepos(space, {
          fetch,
          pull,
          sync,
          force,
          ...(repoFilter ? { repos: repoFilter.split(",").map((s) => s.trim()).filter(Boolean) } : {}),
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(`Workspace refresh: ${res.space_id} (checked=${res.checked}, rescanned=${res.rescanned}, skipped=${res.skipped}, errors=${res.errors})`);
        for (const item of res.items) {
          if (item.action === "rescanned") {
            const pullNote = item.pulled ? " [pulled]" : item.pull_skipped_reason ? ` [${item.pull_skipped_reason}]` : "";
            console.log(
              `  ↻ ${item.repo_key} (${item.status_before} -> ${item.after_commit?.slice(0, 12)}): ${item.surfaces_count} surfaces, ${item.symbols_count} symbols, ${item.wrappers_count} wrappers${pullNote}`,
            );
          } else if (item.action === "error") {
            console.log(`  ✗ ${item.repo_key}: ${item.error}`);
          } else {
            console.log(`  – ${item.repo_key} (${item.status_before})`);
          }
        }
        if (res.sync_results) {
          const changed = res.sync_results.filter(
            (r) =>
              r.tables_added.length +
                r.topic_messages_added.length +
                r.promoted_contracts +
                r.promoted_screens +
                r.handlers_created +
                r.subscriptions_linked >
              0,
          );
          console.log(`Auto-sync: updated ${changed.length}/${res.sync_results.length} component(s).`);
        }
        if (res.errors > 0) process.exit(1);
        return;
      }
    }

    if (cmd === "orient") {
      const sub = args[1];
      const { space } = resolveSpaceFromArgs(args);
      const index = buildIndex(space);

      if (sub === "list") {
        const onlyMissing = hasFlag(args, "--missing");
        const report = computeCompleteness(space);
        const rows = report.components
          .map((c) => c.orientation)
          .filter((o): o is NonNullable<typeof o> => Boolean(o))
          .filter((o) => (!onlyMissing ? true : o.orientation_required && (!o.has_orientation || o.coverage_pct < 80 || o.broken_paths.length > 0)));
        if (asJson) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        console.log(`Orientation status for ${space.config.id} (${rows.length} components):`);
        for (const r of rows) {
          const status = !r.orientation_required
            ? "compact (optional)"
            : !r.has_orientation
              ? "MISSING"
              : r.broken_paths.length > 0
                ? `BROKEN (${r.broken_paths.length} paths)`
                : `${r.zone_count} zones · ${r.coverage_pct}% modules`;
          console.log(`  - ${r.component_id} [${r.tier}] ${status}${r.mechanical_does ? " (mechanical does)" : ""}`);
        }
        return;
      }

      if (sub === "brief") {
        const compId = args[2];
        if (!compId) throw new Error("Missing <component-id>");
        const brief = buildOrientBrief(space, index, compId);
        if (!brief) throw new Error(`Component not found: ${compId}`);
        if (asJson) {
          console.log(JSON.stringify(brief, null, 2));
          return;
        }
        console.log(`=== Orient Brief: ${brief.component_id} (${brief.tier}) ===`);
        console.log(`Footprint: ${brief.footprint.source_files} source files, ${brief.footprint.total_loc} LOC`);
        if (brief.doc_summary) console.log(`Doc: ${brief.doc_summary}`);
        console.log(`Entrypoints (${brief.entrypoints.length}): ${brief.entrypoints.map((e) => e.path).join(", ") || "none"}`);
        console.log(`Top Modules (${brief.modules.length}):`);
        for (const m of brief.modules.slice(0, 12)) {
          console.log(`  - ${m.path} [${m.visibility}] ${m.source_files} files, ${m.loc} LOC${m.assigned_zone ? ` -> zone:${m.assigned_zone}` : " (unassigned)"}`);
        }
        if (brief.flags.length > 0) console.log(`Flags: ${brief.flags.join(", ")}`);
        return;
      }
    }

    if (cmd === "sync") {
      const targetArg = args[1];
      const all = hasFlag(args, "--all") || !targetArg || targetArg.startsWith("--");
      const write = hasFlag(args, "--write");
      const { space } = resolveSpaceFromArgs(args);

      const results = all
        ? syncSpaceFromEvidence(space, { write })
        : (() => {
            const single = syncComponentFromEvidence(space, targetArg!, { write });
            if (!single) throw new Error(`Component not found: ${targetArg}`);
            return [single];
          })();

      if (asJson) {
        console.log(JSON.stringify(results, null, 2));
        return;
      }

      console.log(`${write ? "Synced" : "Dry-run sync for"} ${results.length} component(s) in ${space.config.id}:`);
      for (const r of results) {
        const parts: string[] = [];
        if (r.tables_added.length > 0) parts.push(`+${r.tables_added.length} tables (${r.store_file})`);
        if (r.topic_messages_added.length > 0) parts.push(`+${r.topic_messages_added.length} topic msgs (${r.topic_file})`);
        if (r.promoted_contracts > 0) parts.push(`+${r.promoted_contracts} contracts`);
        if (r.promoted_screens > 0) parts.push(`+${r.promoted_screens} screens`);
        if (r.subscriptions_linked > 0) parts.push(`${r.subscriptions_linked} subs linked`);
        if (r.handlers_created > 0) parts.push(`+${r.handlers_created} handlers`);
        console.log(`  - ${r.component_id}: ${parts.length > 0 ? parts.join(" · ") : "up to date"}`);
      }
      if (!write && results.some((r) => r.tables_added.length + r.topic_messages_added.length + r.promoted_contracts + r.promoted_screens + r.handlers_created + r.subscriptions_linked > 0)) {
        console.log(`Re-run with --write to apply these deterministic updates (merge-only; existing entries are never overwritten).`);
      }
      return;
    }

    if (cmd === "handlers") {
      const sub = args[1];
      const { space } = resolveSpaceFromArgs(args);
      const index = buildIndex(space);

      if (sub === "list") {
        const onlyMissing = hasFlag(args, "--missing");
        const rows = space.systems
          .flatMap((sys) => sys.components.map((comp) => evaluateComponentHandlers(space, sys, comp)))
          .filter((r) => (!onlyMissing ? true : r.missing_triggers > 0 || r.unmodeled_scanned_triggers.length > 0));
        if (asJson) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        console.log(`Handler trigger coverage for ${space.config.id} (${rows.length} components):`);
        for (const r of rows) {
          const extra =
            r.unmodeled_scanned_triggers.length > 0
              ? ` · ${r.unmodeled_scanned_triggers.length} scanned triggers not in contracts/screens`
              : "";
          console.log(
            `  - ${r.component_id} [depth=${r.depth}] ${r.handled_triggers}/${r.total_triggers - r.triaged_triggers} triggers (${r.coverage_pct}%)${r.missing_triggers > 0 ? ` · ${r.missing_triggers} missing` : ""}${extra}`,
          );
        }
        return;
      }

      if (sub === "brief") {
        const compId = args[2];
        if (!compId) throw new Error("Missing <component-id>");
        const brief = buildHandlersBrief(space, index, compId);
        if (!brief) throw new Error(`Component not found: ${compId}`);
        if (asJson) {
          console.log(JSON.stringify(brief, null, 2));
          return;
        }
        console.log(`=== Handlers Brief: ${brief.component_id} (depth=${brief.depth}) ===`);
        console.log(`Trigger coverage: ${brief.handled_triggers}/${brief.total_triggers} (${brief.coverage_pct}%), missing=${brief.missing_triggers}`);
        for (const g of brief.groups) {
          console.log(`  [${g.group}] -> ${g.suggested_file} (${g.handled}/${g.total} handled, ${g.missing} missing)`);
          for (const t of g.triggers.slice(0, 10)) {
            const loc = t.file ? ` (${t.file}${t.lines ? `#L${t.lines[0]}` : ""}${t.symbol ? ` · ${t.symbol}` : ""})` : "";
            const mark = t.handled ? "✓" : t.triaged ? "–" : "✗";
            console.log(`    ${mark} ${t.label} [${t.id}]${loc}`);
          }
          if (g.triggers.length > 10) console.log(`    ... +${g.triggers.length - 10} more`);
        }
        if (brief.unmodeled_scanned_triggers.length > 0) {
          console.log(`Scanned triggers not yet in contracts/screens (${brief.unmodeled_scanned_triggers.length}):`);
          for (const u of brief.unmodeled_scanned_triggers.slice(0, 15)) {
            console.log(`  - ${u.surface_id} (${u.file}${u.symbol ? ` · ${u.symbol}` : ""})`);
          }
        }
        return;
      }

      if (sub === "scaffold") {
        const compId = args[2];
        if (!compId) throw new Error("Missing <component-id>");
        const write = hasFlag(args, "--write");
        const result = scaffoldComponentHandlers(space, compId, { write });
        if (!result) throw new Error(`Component not found: ${compId}`);
        if (asJson) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        const promoParts: string[] = [];
        if (result.promoted_contracts > 0) promoParts.push(`${result.promoted_contracts} contracts`);
        if (result.promoted_screens > 0) promoParts.push(`${result.promoted_screens} screens`);
        const promoSuffix = promoParts.length > 0 ? ` (promoted ${promoParts.join(" + ")} from evidence)` : "";
        console.log(`${write ? "Scaffolded" : "Dry-run scaffold for"} ${result.component_id}: ${result.created_count} handlers across ${result.files.length} files${promoSuffix}`);
        for (const f of result.files) {
          console.log(`  - ${f.file}: +${f.handlers_added.length} (${f.handlers_added.join(", ")})`);
        }
        if (!write && (result.created_count > 0 || result.promoted_contracts > 0 || result.promoted_screens > 0)) {
          console.log(`Re-run with --write to promote and create/merge these files (existing contracts/screens/handlers are never overwritten).`);
        }
        return;
      }
    }

    if (cmd === "map") {
      const sub = args[1];
      const { space, spaceDir } = resolveSpaceFromArgs(args);

      if (sub === "find") {
        const query = args[2] ?? "";
        const kind = getFlag(args, "--kind");
        const system_id = getFlag(args, "--system");
        const component_id = getFlag(args, "--component");
        const limitStr = getFlag(args, "--limit");
        const limit = limitStr ? Number(limitStr) : undefined;

        const res = withSpaceStore(spaceDir, (store) =>
          queryFind(store, query, { kind, system_id, component_id, limit }),
        );
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        for (const h of res.hits) {
          console.log(`${h.id}  [${h.kind}]  ${h.name}${h.surface_key ? `  (${h.surface_key})` : ""}`);
        }
        return;
      }

      if (sub === "impact") {
        const id = args[2];
        if (!id) throw new Error("Missing <id>");
        const direction = (getFlag(args, "--direction") ?? "both") as "upstream" | "downstream" | "both";
        const depth = Number(getFlag(args, "--depth") ?? "4");
        const res = withSpaceStore(spaceDir, (store) => queryImpact(store, id, { direction, depth }));
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(`Impact (${res.direction}, depth<=${res.depth}) for ${id}: ${res.impacted.length} entities across ${res.impacted_systems.length} systems`);
        for (const r of res.impacted) {
          console.log(`  d=${r.depth} [${r.via_edge_kind}] ${r.entity_id}${r.entity_name ? ` (${r.entity_name})` : ""}`);
        }
        return;
      }

      if (sub === "trace") {
        const fromId = args[2];
        if (!fromId) throw new Error("Missing <from-id>");
        const to = getFlag(args, "--to");
        const maxDepth = Number(getFlag(args, "--depth") ?? "6");
        const res = withSpaceStore(spaceDir, (store) => queryTrace(store, fromId, { to, maxDepth }));
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        if (!res.found) {
          console.log(`No trace found from ${fromId}${to ? ` to ${to}` : ""}.`);
          return;
        }
        for (let i = 0; i < res.hops.length; i++) {
          const hop = res.hops[i]!;
          console.log(`  ${i + 1}. ${hop.entity_id} [${hop.kind ?? "?"}] ${hop.name ?? ""}`);
        }
        return;
      }

      if (sub === "context") {
        const id = args[2];
        if (!id) throw new Error("Missing <id>");
        const focus = (getFlag(args, "--focus") ?? "all") as ContextFocus;
        const budget = Number(getFlag(args, "--budget") ?? "4000");
        const packet = withSpaceStore(spaceDir, (store) => queryContext(store, id, { focus, budget }));
        if (!packet) throw new Error(`Entity not found: ${id}`);
        if (asJson) {
          console.log(JSON.stringify(packet, null, 2));
          return;
        }
        console.log(`Context for ${packet.entity.id} [${packet.entity.kind}] (~${packet.estimated_tokens}/${packet.budget_tokens} tokens${packet.truncated ? ", truncated" : ""})`);
        console.log(`  Edges: ${packet.edges.outgoing.length} outgoing, ${packet.edges.incoming.length} incoming`);
        if (packet.steps) console.log(`  Steps: ${packet.steps.length}`);
        if (packet.screens) console.log(`  Screen blueprints: ${packet.screens.length}`);
        if (packet.gaps) console.log(`  Gaps: ${packet.gaps.length}`);
        return;
      }

      if (sub === "gaps") {
        const axis = getFlag(args, "--axis");
        const severity = getFlag(args, "--severity");
        const blocking = hasFlag(args, "--blocking") ? true : undefined;
        const component_id = getFlag(args, "--component");
        const system_id = getFlag(args, "--system");
        const limitStr = getFlag(args, "--limit");
        const limit = limitStr ? Number(limitStr) : undefined;
        const rows = withSpaceStore(spaceDir, (store) =>
          store.queryGaps({ axis, severity, blocking, component_id, system_id, limit }),
        );
        if (asJson) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        for (const g of rows) {
          console.log(`[${g.blocking ? "BLOCK" : g.severity.toUpperCase()}][${g.axis}/${g.code}] ${g.subject_id}: ${g.message}`);
        }
        return;
      }

      const index = buildIndex(space);

      if (sub === "show") {
        const id = args[2];
        if (!id) throw new Error("Missing <id>");
        const ent = index.get(id);
        if (!ent) throw new Error(`Entity not found: ${id}`);
        console.log(JSON.stringify(ent, null, 2));
        return;
      }

      if (sub === "calls" || sub === "callers") {
        const id = args[2];
        if (!id) throw new Error("Missing <id>");
        const edges = sub === "calls" ? index.callsOf(id) : index.callersOf(id);
        if (asJson) {
          console.log(JSON.stringify(edges, null, 2));
          return;
        }
        for (const e of edges) console.log(`${e.from} --[${e.kind}: ${e.via}]--> ${e.to}`);
        return;
      }

      if (sub === "completeness") {
        const report = computeCompleteness(space);
        if (asJson) {
          console.log(JSON.stringify(report, null, 2));
          return;
        }
        console.log(`Completeness for ${report.space_id}:`);
        console.log(`  Unclaimed repos: ${report.unclaimed_repos.join(", ") || "none"}`);
        console.log(`  Unclaimed packages: ${report.unclaimed_package_roots.join(", ") || "none"}`);
        for (const c of report.components) {
          console.log(`  - ${c.component_id} [depth=${c.depth}] accounted=${c.accounted_pct}% deferred=${c.has_deferred} unpromoted_edges=${c.unpromoted_observed_edges}`);
        }
        return;
      }
    }

    if (cmd === "cites") {
      const sub = args[1];
      if (sub === "reanchor") {
        const { space, spaceDir } = resolveSpaceFromArgs(args);
        const dryRun = hasFlag(args, "--dry-run");
        const moves: Array<{
          code_file: string;
          old_lines: readonly [number, number];
          new_lines: readonly [number, number];
        }> = [];
        for (const [repoKey, ev] of Object.entries(space.evidence)) {
          if (!ev.anchors) continue;
          const repoCfg = space.config.repos?.[repoKey];
          if (!repoCfg?.path) continue;
          const repoDir = path.resolve(spaceDir, repoCfg.path);
          if (!fs.existsSync(repoDir)) continue;
          const results = checkCiteAnchors(repoDir, ev.anchors);
          for (const r of results) {
            if (r.status === "moved" && r.new_lines) {
              const anchor = ev.anchors.anchors[r.cite_key];
              if (anchor) {
                moves.push({
                  code_file: anchor.file,
                  old_lines: r.old_lines,
                  new_lines: r.new_lines,
                });
              }
            }
          }
        }
        const rewrites = reanchorMovedCitesInSpace(spaceDir, moves, !dryRun);
        if (asJson) {
          console.log(JSON.stringify({ dry_run: dryRun, moves_detected: moves.length, rewrites }, null, 2));
          return;
        }
        console.log(`${dryRun ? "Dry-run reanchor" : "Reanchored"} ${rewrites.length} moved citation(s) (${moves.length} moved anchor(s) detected).`);
        for (const rw of rewrites) console.log(`  - ${rw.yaml_file}: ${rw.old_range} -> ${rw.new_range}`);
        return;
      }
    }

    if (cmd === "skills") {
      const sub = args[1];
      if (sub === "sync") {
        const targetDir = args[2] ?? process.cwd();
        const dryRun = hasFlag(args, "--dry-run");
        const res = syncSkillsToWorkspace(targetDir, { dryRun });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(`${dryRun ? "Dry-run skills sync" : "Synced"} ${res.total} GroundWork skills -> ${res.target_dir} (${res.written.length} written, ${res.unchanged.length} unchanged)`);
        return;
      }
    }

    if (cmd === "plan") {
      const sub = args[1];
      if (sub === "init") {
        const slug = args[2];
        if (!slug) throw new Error("Missing <slug>");
        const { spaceDir } = resolveSpaceFromArgs(args);
        const template = (getFlag(args, "--template") ?? "simple") as PlanTemplateKind;
        const title = getFlag(args, "--title");
        const res = initPlan(spaceDir, slug, { template, ...(title ? { title } : {}) });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`Initialized ${res.template} plan ${res.plan_id} at ${res.dir} (${res.files_written.length} files)`);
        }
        return;
      }

      const planIdArg = args[2];
      if (!planIdArg) throw new Error("Missing <plan-id>");
      const planId = planIdArg.startsWith("plan:") ? planIdArg : `plan:${planIdArg}`;
      const { space } = resolveSpaceFromArgs(args);
      const plan = space.plans.find((p) => p.id === planId);
      if (!plan) throw new Error(`Plan not found: ${planId}`);

      if (sub === "check") {
        const gate = (getFlag(args, "--gate") ?? plan.manifest.status) as PlanGate;
        const milestone = getFlag(args, "--milestone");
        const report = evaluatePlanGates(space, plan, gate, milestone ? { milestone } : undefined);
        if (asJson) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(`Plan ${plan.id} gate=${gate}${milestone ? ` milestone=${milestone}` : ""}: ${report.passed ? "PASS" : "FAIL"}`);
          for (const v of report.violations) console.log(`  [${v.severity}] (${v.gate}) ${v.message}`);
        }
        if (!report.passed) process.exit(1);
        return;
      }

      if (sub === "next") {
        const report = computePlanNext(space, plan);
        if (asJson) {
          console.log(JSON.stringify(report, null, 2));
          return;
        }
        console.log(`Plan ${plan.id} execution waves:`);
        console.log(`  Ready now (${report.ready_now.length}):`);
        for (const r of report.ready_now) console.log(`    [Wave ${r.wave}] ${r.work_item.id} — ${r.work_item.title}`);
        if (report.waiting_on_human.length > 0) {
          console.log(`  Waiting on human (${report.waiting_on_human.length}):`);
          for (const h of report.waiting_on_human) console.log(`    [Wave ${h.wave}] ${h.work_item.id} (${h.needs.join(", ")}) — ${h.work_item.title}`);
        }
        if (report.blocked_by_deps.length > 0) {
          console.log(`  Blocked by deps (${report.blocked_by_deps.length}):`);
          for (const b of report.blocked_by_deps) console.log(`    [Wave ${b.wave}] ${b.work_item.id} <- ${b.waiting_on.join(", ")}`);
        }
        console.log(`  In progress: ${report.in_progress.length} · Done: ${report.done.length}`);
        return;
      }

      if (sub === "export") {
        const format = getFlag(args, "--format") ?? "markdown";
        const outDir = getFlag(args, "--out");
        const apply = hasFlag(args, "--apply");

        if (format === "markdown") {
          const md = exportPlanMarkdown(space, plan);
          if (outDir) {
            const absOut = path.resolve(outDir);
            fs.mkdirSync(path.dirname(absOut), { recursive: true });
            fs.writeFileSync(absOut, md, "utf8");
            console.log(`Wrote markdown export to ${absOut}`);
          } else {
            process.stdout.write(md);
          }
          return;
        }

        if (format === "orchestrate") {
          const absOut = outDir ? path.resolve(outDir) : undefined;
          const bundle = exportPlanOrchestrate(space, plan, absOut);
          if (asJson) {
            console.log(JSON.stringify(bundle, null, 2));
          } else {
            console.log(`Exported Orchestrate bundle for ${plan.id} (${bundle.files.length} files${absOut ? ` -> ${absOut}` : ", dry-run"})`);
            for (const f of bundle.files) console.log(`  - ${f.path}`);
          }
          return;
        }

        if (format === "github") {
          const bundle = exportPlanGitHub(space, plan);
          if (!apply) {
            if (asJson) {
              console.log(JSON.stringify(bundle, null, 2));
            } else {
              console.log(`Dry-run GitHub export for ${plan.id} (${bundle.issues.length} issues; pass --apply to create via gh CLI):`);
              for (const iss of bundle.issues) {
                console.log(`  [Wave ${iss.wave}] ${iss.target_kind}:${iss.target_key} — ${iss.title}${iss.repo_remote ? ` (${iss.repo_remote})` : ""}`);
              }
            }
            return;
          }
          const created: Array<{ work_item_id: string; url: string }> = [];
          for (const iss of bundle.issues) {
            if (!iss.repo_remote) {
              console.warn(`Skipping ${iss.work_item_id}: no remote configured for ${iss.target_kind}:${iss.target_key}`);
              continue;
            }
            const repoSlug = iss.repo_remote.replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "");
            const url = execFileSync(
              "gh",
              ["issue", "create", "--repo", repoSlug, "--title", iss.title, "--body", iss.body],
              { encoding: "utf8" },
            ).trim();
            created.push({ work_item_id: iss.work_item_id, url });
          }
          if (asJson) console.log(JSON.stringify({ plan_id: plan.id, created }, null, 2));
          else for (const c of created) console.log(`Created ${c.work_item_id} -> ${c.url}`);
          return;
        }

        throw new Error(`Unsupported export format: ${format} (expected markdown, github, or orchestrate)`);
      }

      if (sub === "diff") {
        const res = applyPlan(space, plan.id);
        const drift = checkPlanDrift(plan, res.before);
        const out = { plan_id: plan.id, drift, diff: res.diff, errors: res.errors };
        if (asJson) {
          console.log(JSON.stringify(out, null, 2));
          return;
        }
        console.log(`Plan diff for ${plan.id} (drift: ${drift.status}):`);
        for (const d of res.diff) console.log(`  [${d.kind}] ${d.entity_id} (${d.change_id})${d.detail ? ` — ${d.detail}` : ""}`);
        for (const e of res.errors) console.log(`  [error] ${e}`);
        return;
      }

      if (sub === "lock-base") {
        const res = applyPlan(space, plan.id);
        const lock = computeBaseLock(plan, res.before);
        const lockPath = path.join(path.dirname(path.resolve(plan.dir, plan.manifest.pillars.architecture.file)), ".base-lock.json");
        fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n");
        console.log(`Wrote ${lockPath} (${Object.keys(lock.targets).length} targets, ${Object.keys(lock.relies_on).length} relies_on)`);
        return;
      }

      if (sub === "land") {
        const recon = reconcilePlanAgainstSpace(space, plan);
        if (asJson) {
          console.log(JSON.stringify(recon, null, 2));
          return;
        }
        console.log(`Reconciliation for ${plan.id}:`);
        for (const c of recon.changes) {
          console.log(`  [${c.status}] ${c.change_id}`);
          for (const d of c.details) console.log(`    - ${d}`);
        }
        return;
      }
    }

    if (cmd === "design" && args[1] === "brief") {
      const planIdArg = args[2];
      if (!planIdArg) throw new Error("Missing <plan-id>");
      const planId = planIdArg.startsWith("plan:") ? planIdArg : `plan:${planIdArg}`;
      const { space } = resolveSpaceFromArgs(args);
      const plan = space.plans.find((p) => p.id === planId);
      if (!plan) throw new Error(`Plan not found: ${planId}`);
      const brief = buildDesignBrief(space, plan);
      if (asJson) {
        console.log(JSON.stringify(brief, null, 2));
      } else {
        console.log(`=== Design Brief: ${brief.plan_id} (${brief.design_system}) ===`);
        console.log(`Tokens: ${brief.tokens.length} · Screens: ${brief.screens.length} · Artifacts: ${brief.artifacts.length}`);
        if (brief.direction?.anti_patterns?.length) {
          console.log(`Anti-patterns: ${brief.direction.anti_patterns.join("; ")}`);
        }
        for (const s of brief.screens) {
          console.log(`  - ${s.screen} [${s.fidelity}] states: ${s.states.map((st) => st.id).join(", ")}`);
        }
      }
      return;
    }

    if (cmd === "schema") {
      const sub = args[1];
      if (sub === "export") {
        const outDir = path.resolve(getFlag(args, "--out") ?? "schemas");
        const written = exportJsonSchemas(outDir);
        if (asJson) {
          console.log(JSON.stringify({ out_dir: outDir, files: written }, null, 2));
        } else {
          console.log(`Exported ${written.length} JSON Schema files to ${outDir}`);
        }
        return;
      }
      if (sub === "docs") {
        const md = generateSchemaMarkdown();
        const outFile = getFlag(args, "--out");
        if (outFile) {
          const absOut = path.resolve(outFile);
          fs.mkdirSync(path.dirname(absOut), { recursive: true });
          fs.writeFileSync(absOut, md, "utf8");
          console.log(`Wrote schema reference to ${absOut}`);
        } else {
          process.stdout.write(md);
        }
        return;
      }
      throw new Error("Usage: groundwork schema <export|docs> [--out <path>]");
    }

    if (cmd === "id" && args[1] === "move") {
      const oldId = args[2];
      const newId = args[3];
      if (!oldId || !newId) throw new Error("Usage: groundwork id move <old-id> <new-id> --workspace <ws>");
      const { spaceDir } = resolveSpaceFromArgs(args);
      const res = moveId(spaceDir, oldId, newId, { dryRun: hasFlag(args, "--dry-run") });
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`${res.dry_run ? "[DRY RUN] " : ""}Moved ${oldId} -> ${newId}: ${res.total_replacements} replacements across ${res.files_changed.length} files`);
        for (const f of res.files_changed) console.log(`  - ${f.file} (${f.replacements})`);
      }
      return;
    }

    console.error(`Unknown command: ${args.join(" ")}`);
    printHelp();
    process.exit(1);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

main();
