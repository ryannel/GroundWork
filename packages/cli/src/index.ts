import { GAP_CLASSES, QUALITY_LAYERS, classifyGapClass, type GapClass, type QualityLayer } from "@groundwork/schema";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  acceptCapabilityRevision,
  applyPlan,
  buildDesignBrief,
  buildHandlersBrief,
  buildIndex,
  buildOrientBrief,
  buildSpaceGapLedger,
  buildStepGraph,
  buildSpaceBindings,
  classifySpaceExternals,
  checkPlanDrift,
  checkUnintendedRootEditsDuringProposal,
  checkWorkspaceRepos,
  computeBaseLock,
  computeChangeReadiness,
  computeCompleteness,
  computePlanNext,
  detectWorkspaceGitHubMeta,
  diffCapabilitySnapshots,
  discoverWorkspaces,
  evaluateCapability,
  evaluateCapabilityRevision,
  evaluateComponentHandlers,
  evaluateInitiative,
  evaluatePlanGates,
  exportPlanGitHub,
  exportPlanMarkdown,
  exportPlanOrchestrate,
  findNearestWorkspaceDir,
  formatCapabilityRevisionDiffMarkdown,
  formatOverviewMarkdown,
  formatSymbolMarkdown,
  initCapability,
  initPlan,
  listCapabilityRevisions,
  loadSpace,
  moveId,
  promoteExternalToSystem,
  proposeCapabilityRevision,
  queryContext,
  queryFind,
  queryImpact,
  queryOverview,
  querySchema,
  querySql,
  querySymbol,
  queryTrace,
  reanchorMovedCitesInSpace,
  rebaseCapabilityRevision,
  reconcilePlanAgainstSpace,
  refreshWorkspaceRepos,
  rejectCapabilityRevision,
  resolveSpaceDir,
  scaffoldComponentHandlers,
  summarizeInReviewRevisions,
  syncComponentFromEvidence,
  syncSkillsToWorkspace,
  syncSpaceFromEvidence,
  updateExternalClassification,
  withSpaceStore,
  type CapabilitySemanticDiff,
  type ContextFocus,
  type ContextPacket,
  type LoadedCapability,
  type LoadedCapabilityRevision,
  type LoadedCapabilitySnapshot,
  type PlanTemplateKind,
} from "@groundwork/core";
import { exportJsonSchemas, generateSchemaMarkdown, type PlanGate } from "@groundwork/schema";
import { checkCiteAnchors, scanRepository } from "@groundwork/scanner";
import { startServer } from "./server.js";
import { startMcpServer } from "./mcp.js";
import { addWorkspace } from "./workspace-add.js";
import { addProject, enrichRepoStatusWithGitDivergence, formatRepoStatusLine } from "./project-add.js";
import { printHelp, suggestCommand, TOP_LEVEL_COMMANDS } from "./help.js";
import { formatInitSummary, initGroundworkRepo } from "./init.js";

const BOOLEAN_FLAGS = new Set([
  "--json",
  "--help",
  "-h",
  "--version",
  "-v",
  "--all",
  "--write",
  "--dry-run",
  "--missing",
  "--blocking",
  "--schema",
  "--fetch",
  "--pull",
  "--sync",
  "--force",
  "--apply",
  "--skip-install",
  "--skip-build",
  "--skip-scan",
  "--open-issue",
]);

function getFlag(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === name) {
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        return next;
      }
      return undefined;
    }
    if (token.startsWith(`${name}=`)) {
      return token.slice(name.length + 1);
    }
  }
  return undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

/**
 * Returns non-flag positional arguments, skipping boolean flags and value flags.
 */
function getPositionals(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === "--") {
      out.push(...args.slice(i + 1));
      break;
    }
    if (token.startsWith("-")) {
      if (token.includes("=")) continue;
      if (BOOLEAN_FLAGS.has(token)) continue;
      // Value flag: skip its argument if present and not another flag
      if (i + 1 < args.length && !args[i + 1]!.startsWith("-")) {
        i++;
      }
      continue;
    }
    out.push(token);
  }
  return out;
}

function parsePositiveInt(raw: string | undefined, flagName: string, fallback?: number): number | undefined {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid value '${raw}' for ${flagName}: expected a positive integer.`);
  }
  return n;
}

function parseEnum<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  flagName: string,
  fallback: T,
): T {
  if (raw === undefined) return fallback;
  if ((allowed as readonly string[]).includes(raw)) {
    return raw as T;
  }
  throw new Error(`Invalid value '${raw}' for ${flagName}: expected one of ${allowed.join(", ")}.`);
}

function readCliVersion(): string {
  try {
    const pkgPath = path.resolve(import.meta.dirname, "../package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "0.1.0";
  } catch {
    return "0.1.0";
  }
}

function findGroundworkRoot(): string {
  return process.cwd();
}

function assertSubcommand(
  cmd: string,
  sub: string | undefined,
  validSubs: readonly string[],
): sub is string {
  if (!sub) {
    printHelp(cmd);
    return false;
  }
  if (!validSubs.includes(sub)) {
    const suggestion = suggestCommand(sub, validSubs);
    const hint = suggestion ? ` Did you mean '${cmd} ${suggestion}'?` : "";
    throw new Error(
      `Unknown ${cmd} subcommand '${sub}'.${hint} Available: ${validSubs.join(", ")}. Run 'groundwork help ${cmd}' for usage.`,
    );
  }
  return true;
}

function resolveCapabilityAuthor(args: string[], spaceDir: string, fallback: string): string {
  const explicit = getFlag(args, "--author") ?? getFlag(args, "--decided-by");
  if (explicit?.trim()) return explicit.trim();
  try {
    const gitName = execFileSync("git", ["config", "user.name"], {
      cwd: spaceDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (gitName) return gitName;
  } catch {
    // ignore if not a git repo or git not configured
  }
  return process.env.USER?.trim() || fallback;
}

function getGitChangedFilesInDir(dir: string): string[] {
  try {
    const out = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter(Boolean)
      .map((line) => {
        const raw = line.slice(3).trim();
        const arrowIdx = raw.indexOf(" -> ");
        return arrowIdx >= 0 ? raw.slice(arrowIdx + 4).trim() : raw;
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function formatCapabilityDiffText(
  cap: LoadedCapability,
  revId: string,
  againstRevId: string,
  diff: CapabilitySemanticDiff,
  isStale: boolean,
): string {
  const lines: string[] = [];
  lines.push(
    `Capability diff: ${cap.id} (${againstRevId} → ${revId}) — ${diff.summary.total_changes} change${diff.summary.total_changes === 1 ? "" : "s"} across ${diff.summary.changed_tabs.length} tab${diff.summary.changed_tabs.length === 1 ? "" : "s"}`,
  );
  if (diff.summary.changed_tabs.length > 0) {
    lines.push(`  Changed tabs: ${diff.summary.changed_tabs.join(", ")}`);
  }
  if (isStale) {
    lines.push(
      `  [WARNING] Stale base: accepted root has changed since this revision was proposed. Run 'groundwork capability rebase ${cap.slug} ${revId}' before accepting.`,
    );
  }
  if (diff.summary.security_alerts.length > 0) {
    lines.push(`  [SECURITY ALERTS]`);
    for (const alert of diff.summary.security_alerts) {
      lines.push(`    ! ${alert}`);
    }
  }
  if (diff.summary.disposition_changed) {
    lines.push(`  Disposition: ${diff.summary.disposition_changed.from} → ${diff.summary.disposition_changed.to}`);
  }
  if (diff.summary.posture_changed) {
    lines.push(`  Posture: ${diff.summary.posture_changed.from} → ${diff.summary.posture_changed.to}`);
  }
  if (diff.summary.total_changes === 0) {
    lines.push("  No semantic differences detected.");
    return lines.join("\n");
  }
  if (diff.summary.changed_tabs.includes("brief")) {
    lines.push("  Brief:");
    for (const fd of diff.brief.field_deltas) lines.push(`    - ${fd.field}: ${fd.from ?? "(empty)"} → ${fd.to ?? "(empty)"}`);
    for (const ld of diff.brief.list_deltas) {
      for (const a of ld.added) lines.push(`    + ${ld.list}: ${a}`);
      for (const r of ld.removed) lines.push(`    - ${ld.list}: ${r}`);
    }
    for (const d of diff.brief.decisions) lines.push(`    - decision ${d.id} [${d.kind}]: ${d.title}`);
    for (const q of diff.brief.questions) lines.push(`    - question ${q.id} [${q.kind}]: ${q.text}`);
  }
  if (diff.summary.changed_tabs.includes("walkthroughs")) {
    lines.push("  Walkthroughs:");
    for (const w of diff.walkthroughs.walkthroughs) {
      lines.push(`    - ${w.id} [${w.kind}]: ${w.title} (${w.steps.length} step delta${w.steps.length === 1 ? "" : "s"})`);
    }
  }
  if (diff.summary.changed_tabs.includes("design")) {
    lines.push("  Design:");
    for (const s of diff.design.screens) lines.push(`    - screen ${s.id} [${s.kind}]${s.mockup_file_changed ? " (HTML mockup changed)" : ""}`);
    for (const i of diff.design.interfaces) lines.push(`    - interface ${i.id} [${i.kind}] (${i.operations.length} op delta${i.operations.length === 1 ? "" : "s"})`);
  }
  if (diff.summary.changed_tabs.includes("system")) {
    lines.push("  System:");
    for (const c of diff.system.components) lines.push(`    - component ${c.id} [${c.kind}] (${c.work_items.length} work-item delta${c.work_items.length === 1 ? "" : "s"})`);
    for (const dc of diff.system.domain_concepts) lines.push(`    - concept ${dc.id} [${dc.kind}]`);
    for (const st of diff.system.at_rest) lines.push(`    - store ${st.id} [${st.kind}]`);
    for (const ca of diff.system.caches) lines.push(`    - cache ${ca.id} [${ca.kind}]`);
    for (const pr of diff.system.in_motion) lines.push(`    - projection ${pr.id} [${pr.kind}]`);
    for (const r of diff.system.rules) lines.push(`    - rule ${r.id} [${r.kind}]`);
  }
  if (diff.summary.changed_tabs.includes("delivery")) {
    lines.push("  Delivery:");
    for (const ch of diff.delivery.changes) lines.push(`    - change ${ch.id} [${ch.kind}]: ${ch.title}`);
    for (const ms of diff.delivery.milestones) lines.push(`    - milestone ${ms.id} [${ms.kind}]: ${ms.name}`);
    for (const ro of diff.delivery.production_rollout) lines.push(`    - rollout step ${ro.step} [${ro.kind}]: ${ro.title}`);
  }
  if (diff.summary.changed_tabs.includes("proof")) {
    lines.push("  Proof:");
    for (const t of diff.proof.service_tests) lines.push(`    - service test ${t.id} [${t.kind}]`);
    for (const t of diff.proof.contract_tests) lines.push(`    - contract test ${t.id} [${t.kind}]`);
    for (const t of diff.proof.end_to_end_tests) lines.push(`    - e2e test ${t.id} [${t.kind}]`);
    for (const s of diff.proof.slos) lines.push(`    - slo ${s.metric} [${s.kind}]: ${s.budget_from ?? "—"} → ${s.budget_to ?? "—"}`);
  }
  return lines.join("\n");
}

function findCapabilityAcrossTargets(
  targets: Array<{ projectId?: string; spaceDir: string; space: ReturnType<typeof loadSpace> }>,
  capArg: string,
): { projectId?: string; spaceDir: string; space: ReturnType<typeof loadSpace>; cap: LoadedCapability } {
  for (const { projectId, spaceDir, space } of targets) {
    const cap = space.capabilities.find(
      (c) => c.id === capArg || c.id === `capability:${capArg}` || c.slug === capArg,
    );
    if (cap) {
      return { projectId, spaceDir, space, cap };
    }
  }
  const available = targets.flatMap((t) => t.space.capabilities.map((c) => c.id)).join(", ");
  throw new Error(
    `Capability not found: ${capArg}.${available ? ` Available: ${available}` : " No capabilities exist in this workspace."}`,
  );
}

function resolveSnapshotForAgainst(
  cap: LoadedCapability,
  against: string,
  targetRev?: LoadedCapabilityRevision,
): { snapshot: LoadedCapabilitySnapshot; dir: string; revId: string } {
  if (against === "accepted") {
    return {
      snapshot: cap,
      dir: cap.dir,
      revId: cap.manifest.revision?.id ?? "initial",
    };
  }
  if (against === "base") {
    if (targetRev) {
      const archived = cap.revisions.find((r) => r.meta.id === targetRev.meta.base_rev_id);
      if (archived) {
        return { snapshot: archived.snapshot, dir: archived.dir, revId: archived.meta.id };
      }
    } else if (cap.manifest.revision?.id) {
      const prev = cap.revisions.find((r) => r.meta.superseded_by === cap.manifest.revision?.id);
      if (prev) {
        return { snapshot: prev.snapshot, dir: prev.dir, revId: prev.meta.id };
      }
    }
    return {
      snapshot: cap,
      dir: cap.dir,
      revId: cap.manifest.revision?.id ?? "initial",
    };
  }
  if (cap.manifest.revision?.id === against) {
    return { snapshot: cap, dir: cap.dir, revId: against };
  }
  const named = cap.revisions.find((r) => r.meta.id === against);
  if (!named) {
    throw new Error(
      `Comparison revision '${against}' not found on capability '${cap.slug}'. Expected 'base', 'accepted', or a known revision ID.`,
    );
  }
  return { snapshot: named.snapshot, dir: named.dir, revId: named.meta.id };
}

function formatContextPacket(packet: ContextPacket): string {
  const lines: string[] = [];
  const e = packet.entity;
  lines.push(
    `Context for ${e.id} [${e.kind}] — ${e.name} (~${packet.estimated_tokens}/${packet.budget_tokens} tokens, focus=${packet.focus}${packet.truncated ? ", TRUNCATED — pass --budget <n> or narrow --focus for more" : ""})`,
  );
  if (e.system_id) lines.push(`  System: ${e.system_id}`);
  if (e.summary) lines.push(`  Summary: ${e.summary}`);

  try {
    const payload = JSON.parse(e.payload_json) as Record<string, unknown>;
    const home = payload.home;
    if (typeof home === "string" && home) lines.push(`  Home repo: ${home}`);
    const orient = payload.orientation as
      | { lifecycle?: string; start_here?: Array<{ path: string; why?: string }> }
      | undefined;
    if (orient?.lifecycle) lines.push(`  Lifecycle: ${orient.lifecycle}`);
    if (orient?.start_here && orient.start_here.length > 0) {
      lines.push("  Start here:");
      for (const s of orient.start_here.slice(0, 5)) {
        lines.push(`    - ${s.path}${s.why ? ` — ${s.why}` : ""}`);
      }
    }
  } catch {
    // payload_json is optional display enrichment
  }

  lines.push(`  Outgoing edges (${packet.edges.outgoing.length}):`);
  for (const edge of packet.edges.outgoing) {
    const via = edge.via_entity_id ? ` via ${edge.via_entity_id}` : "";
    const lbl = edge.label ? ` (${edge.label})` : "";
    lines.push(`    -> [${edge.kind}] ${edge.to_id}${via}${lbl}`);
  }

  lines.push(`  Incoming edges (${packet.edges.incoming.length}):`);
  for (const edge of packet.edges.incoming) {
    const via = edge.via_entity_id ? ` via ${edge.via_entity_id}` : "";
    const lbl = edge.label ? ` (${edge.label})` : "";
    lines.push(`    <- [${edge.kind}] ${edge.from_id}${via}${lbl}`);
  }

  if (packet.steps && packet.steps.length > 0) {
    lines.push(`  Steps (${packet.steps.length}):`);
    for (const s of packet.steps) {
      lines.push(`    ${s.seq}. [${s.effect_kind}] ${s.id}${s.target_id ? ` -> ${s.target_id}` : ""}`);
    }
  }

  if (packet.related_entities && packet.related_entities.length > 0) {
    lines.push(`  Related entities (${packet.related_entities.length}):`);
    for (const rel of packet.related_entities) {
      lines.push(`    - ${rel.id} [${rel.kind}] ${rel.name}`);
    }
  }

  if (packet.screens && packet.screens.length > 0) {
    lines.push(`  Screen blueprints (${packet.screens.length}):`);
    for (const scr of packet.screens) {
      lines.push(`    - ${scr.id}${scr.route ? ` (${scr.route})` : ""} — ${scr.file}`);
    }
  }

  if (packet.gaps && packet.gaps.length > 0) {
    lines.push(`  Gaps (${packet.gaps.length}):`);
    for (const g of packet.gaps) {
      lines.push(`    - [${g.severity.toUpperCase()}][${classifyGapClass(g.code, g.axis)}/${g.code}] ${g.message}`);
    }
  }

  return lines.join("\n");
}

function resolveSpaceDirFromArgs(args: string[], positionalWs?: string) {
  const root = findGroundworkRoot();
  const wsArg = positionalWs ?? getFlag(args, "--workspace");
  const projectArg = getFlag(args, "--project");
  const all = discoverWorkspaces(root);

  if (!wsArg) {
    // Auto-detect nearest workspace directory from cwd if present
    const nearest = findNearestWorkspaceDir(root);
    if (nearest) {
      return { workspace: undefined, spaceDir: nearest };
    }
    const available = all.map((w) => w.id).join(", ");
    throw new Error(
      `Missing --workspace <id>.${available ? ` Registered workspaces: ${available}.` : " No workspaces registered yet."} Example: groundwork map find <query> --workspace ${all[0]?.id ?? "workspace:acme-studios"}`,
    );
  }

  // Allow direct path to a space directory containing workspace.yaml or space.yaml
  const maybeDir = path.resolve(wsArg);
  if (
    fs.existsSync(path.join(maybeDir, "workspace.yaml")) ||
    fs.existsSync(path.join(maybeDir, "space.yaml"))
  ) {
    return { workspace: undefined, spaceDir: maybeDir };
  }

  const found = all.find((w) => w.id === wsArg || w.id === `workspace:${wsArg}`);
  if (!found) {
    throw new Error(`Workspace '${wsArg}' not found. Available: ${all.map((w) => w.id).join(", ")}`);
  }
  const spaceDir = resolveSpaceDir(found, projectArg);
  return { workspace: found, spaceDir };
}

function resolveSpaceFromArgs(args: string[], positionalWs?: string) {
  const resolved = resolveSpaceDirFromArgs(args, positionalWs);
  return { ...resolved, space: loadSpace(resolved.spaceDir) };
}

function resolveSpacesFromArgs(args: string[], positionalWs?: string): Array<{
  projectId?: string;
  spaceDir: string;
  space: ReturnType<typeof loadSpace>;
}> {
  const root = findGroundworkRoot();
  const wsArg = positionalWs ?? getFlag(args, "--workspace");
  const projectArg = getFlag(args, "--project");
  if (wsArg && !projectArg) {
    const all = discoverWorkspaces(root);
    const found = all.find((w) => w.id === wsArg || w.id === `workspace:${wsArg}`);
    if (found && found.mode === "multi-project") {
      return found.projects.map((pid) => {
        const spaceDir = resolveSpaceDir(found, pid);
        return { projectId: pid, spaceDir, space: loadSpace(spaceDir) };
      });
    }
  }
  const single = resolveSpaceFromArgs(args, positionalWs);
  return [{ projectId: projectArg, spaceDir: single.spaceDir, space: single.space }];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const pos = getPositionals(args);
  const cmd = pos[0];
  const asJson = hasFlag(args, "--json");

  if (hasFlag(args, "--version") || hasFlag(args, "-v")) {
    if (!cmd) {
      console.log(`groundwork v${readCliVersion()}`);
      process.exit(0);
    }
  }

  if (!cmd) {
    printHelp();
    process.exit(0);
  }

  if (cmd === "help") {
    printHelp(pos[1]);
    process.exit(0);
  }

  if (hasFlag(args, "--help") || hasFlag(args, "-h")) {
    printHelp(cmd);
    process.exit(0);
  }

  try {
    if (cmd === "init") {
      const root = findGroundworkRoot();
      const skipInstall = hasFlag(args, "--skip-install");
      const skipBuild = hasFlag(args, "--skip-build");
      const res = initGroundworkRepo({
        groundworkRoot: root,
        skipInstall,
        skipBuild,
        quiet: asJson,
      });
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(formatInitSummary(res));
      return;
    }

    if (cmd === "serve") {
      const port = parsePositiveInt(getFlag(args, "--port"), "--port", 3456)!;
      if (port > 65535) {
        throw new Error(`Invalid value '${port}' for --port: must be between 1 and 65535.`);
      }
      const root = findGroundworkRoot();
      const uiDistDir = path.join(root, "packages", "ui", "dist");
      startServer({ groundworkRoot: root, port, uiDistDir });
      return;
    }

    if (cmd === "mcp") {
      const root = findGroundworkRoot();
      startMcpServer({
        groundworkRoot: root,
        defaultWorkspace: getFlag(args, "--workspace"),
        defaultProject: getFlag(args, "--project"),
        version: readCliVersion(),
      });
      return;
    }

    if (cmd === "scan") {
      const repoPath = pos[1];
      if (!repoPath) {
        throw new Error("Missing <repo-path>. Usage: groundwork scan <repo-path> [--out <dir>] [--json]");
      }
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

    if (cmd === "project") {
      const sub = pos[1];
      if (!assertSubcommand("project", sub, ["add"])) {
        return;
      }
      const root = findGroundworkRoot();
      if (sub === "add") {
        const source = pos[2];
        const wsRef = getFlag(args, "--workspace");
        if (!source || !wsRef) {
          throw new Error(
            "Usage: groundwork project add <repo-path-or-url> --workspace <ws> [--id <id>] [--name <name>] [--repo-key <key>] [--branch <branch>] [--skip-scan] [--json]",
          );
        }
        const result = await addProject({
          groundworkRoot: root,
          workspaceRef: wsRef,
          source,
          id: getFlag(args, "--id"),
          name: getFlag(args, "--name"),
          repoKey: getFlag(args, "--repo-key"),
          branch: getFlag(args, "--branch"),
          skipScan: hasFlag(args, "--skip-scan"),
        });
        if (asJson) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        const verb = result.cloned ? "Cloned & registered" : "Registered";
        console.log(`${verb} project ${result.project_id} (${result.name}) in ${result.workspace_id}`);
        console.log(`  Dir:  ${result.project_dir}`);
        console.log(`  Repo: ${result.repo_key} -> ${result.repo_path}`);
        console.log(
          `  Scan: ${result.scanned ? `${result.surfaces_count} surfaces scanned` : "skipped (--skip-scan)"}`,
        );
        console.log(
          `  Next: groundwork workspace check ${result.workspace_id} --project ${result.project_id}`,
        );
        return;
      }
    }

    if (cmd === "workspace") {
      const sub = pos[1];
      if (!assertSubcommand("workspace", sub, ["list", "add", "init", "project-add", "check", "status", "refresh"])) {
        return;
      }
      const root = findGroundworkRoot();
      if (sub === "list") {
        const list = discoverWorkspaces(root);
        if (asJson) {
          console.log(JSON.stringify(list, null, 2));
          return;
        }
        if (list.length === 0) {
          console.log('No workspaces found. Connect one with "groundwork workspace add <owner/repo>" or create one with "groundwork workspace init workspaces/<slug> --name \\"<Name>\\"".');
          return;
        }
        for (const ws of list) {
          console.log(`${ws.id}  (${ws.mode}, ${ws.source})  ${ws.root_dir}${ws.projects.length ? `  projects: ${ws.projects.join(", ")}` : ""}`);
        }
        return;
      }

      if (sub === "add") {
        const source = pos[2];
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
        const targetDir = pos[2];
        if (!targetDir) {
          throw new Error("Missing <dir>. Usage: groundwork workspace init <dir> [--id <id>] [--name <name>] [--mode org|projects]");
        }
        const absDir = path.resolve(targetDir);
        const slug = path.basename(absDir);
        const id = getFlag(args, "--id") ?? `workspace:${slug}`;
        const name = getFlag(args, "--name") ?? slug;
        const mode = parseEnum(getFlag(args, "--mode"), ["org", "projects"] as const, "--mode", "org");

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

      if (sub === "project-add") {
        const source = pos[2];
        const wsRef = getFlag(args, "--workspace") ?? pos[3];
        if (!source || !wsRef) {
          throw new Error(
            "Usage: groundwork workspace project-add <repo-path-or-url> --workspace <ws> [--id <id>] [--name <name>] [--repo-key <key>] [--branch <branch>] [--skip-scan] [--json]",
          );
        }
        const result = await addProject({
          groundworkRoot: root,
          workspaceRef: wsRef,
          source,
          id: getFlag(args, "--id"),
          name: getFlag(args, "--name"),
          repoKey: getFlag(args, "--repo-key"),
          branch: getFlag(args, "--branch"),
          skipScan: hasFlag(args, "--skip-scan"),
        });
        if (asJson) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        const verb = result.cloned ? "Cloned & registered" : "Registered";
        console.log(`${verb} project ${result.project_id} (${result.name}) in ${result.workspace_id}`);
        console.log(`  Dir:  ${result.project_dir}`);
        console.log(`  Repo: ${result.repo_key} -> ${result.repo_path}`);
        console.log(
          `  Scan: ${result.scanned ? `${result.surfaces_count} surfaces scanned` : "skipped (--skip-scan)"}`,
        );
        console.log(
          `  Next: groundwork workspace check ${result.workspace_id} --project ${result.project_id}`,
        );
        return;
      }

      if (sub === "check") {
        const wsArg = pos[2];
        const { space } = resolveSpaceFromArgs(args, wsArg);
        const stepGraph = buildStepGraph(space);
        const bindings = buildSpaceBindings(space, stepGraph);
        const index = buildIndex(space, { stepGraph, bindings });
        const completeness = computeCompleteness(space, { stepGraph, bindings, edges: index.edges });
        const ledger = buildSpaceGapLedger({ model: space, index, completeness, stepGraph, bindings });
        const orientationProblems = completeness.components.flatMap((c) => c.orientation?.problems ?? []);
        const allProblems = [...space.problems, ...index.problems, ...orientationProblems];
        const planReports = space.plans.map((p) => evaluatePlanGates(space, p, p.manifest.status));
        const initiativeReports = space.initiatives.map((init) => evaluateInitiative(space, init));
        const capabilityReports = space.capabilities.map((cap) => evaluateCapability(space, cap));
        const capabilityRevisionReports = space.capabilities.flatMap((cap) =>
          cap.revisions.map((rev) => evaluateCapabilityRevision(space, cap, rev)),
        );

        const errorGaps = ledger.entries.filter((g) => g.severity === "error" || g.blocking);
        const scannerErrors = errorGaps.filter((g) => g.tier === "scanner_error");
        const agentPopulate = errorGaps.filter((g) => g.tier === "agent_populate");
        const redFlagClearance = errorGaps.filter((g) => g.tier === "red_flag_clearance");

        const scannerFindings: Record<string, number> = {};
        for (const gap of ledger.entries) {
          if (gap.axis === "scanner") scannerFindings[gap.code] = (scannerFindings[gap.code] ?? 0) + 1;
        }
        const output = {
          space_id: space.config.id,
          complete:
            allProblems.every((p) => p.severity !== "error") &&
            errorGaps.length === 0 &&
            planReports.every((r) => r.passed) &&
            initiativeReports.every((r) => r.passed) &&
            capabilityReports.every((r) => r.passed) &&
            capabilityRevisionReports.every((r) => r.passed),
          problems: allProblems,
          gaps_count: ledger.summary.total,
          errors_count: errorGaps.length,
          scanner_findings_by_code: scannerFindings,
          blocking_gaps: {
            total: errorGaps.length,
            scanner_error: scannerErrors.length,
            agent_populate: agentPopulate.length,
            red_flag_clearance: redFlagClearance.length,
          },
          by_class: ledger.summary.by_class,
          by_tier: ledger.summary.by_tier,
          by_layer: ledger.summary.by_layer,
          completeness: completeness.summary,
          plans: planReports.map((r) => ({ plan_id: r.plan_id, gate: r.target_gate, passed: r.passed, violations: r.violations.length })),
          initiatives: initiativeReports.map((r) => ({
            initiative_id: r.initiative_id,
            slug: r.slug,
            passed: r.passed,
            errors: r.errors.length,
            warnings: r.warnings.length,
            rollup: r.rollup,
          })),
          capabilities: capabilityReports.map((r) => ({
            capability_id: r.capability_id,
            slug: r.slug,
            disposition: r.disposition,
            posture: r.posture,
            passed: r.passed,
            errors: r.errors.length,
            warnings: r.warnings.length,
            failed_projections: r.projections.filter((p) => p.status === "fail").length,
          })),
          capability_revisions: capabilityRevisionReports.map((r) => ({
            capability_id: r.capability_id,
            slug: r.slug,
            revision_id: r.revision_id,
            status: r.status,
            validation_tier: r.validation_tier,
            is_stale: r.is_stale,
            passed: r.passed,
            errors: r.errors.length,
            warnings: r.warnings.length,
          })),
        };
        if (asJson) {
          console.log(JSON.stringify(output, null, 2));
        } else {
          const errorCount = allProblems.filter((p) => p.severity === "error").length;
          const warningCount = allProblems.filter((p) => p.severity === "warning").length;
          const showAll = hasFlag(args, "--all");
          const limit = showAll ? Number.MAX_SAFE_INTEGER : parsePositiveInt(getFlag(args, "--limit"), "--limit", 25)!;
          const orderedProblems = [
            ...allProblems.filter((p) => p.severity === "error"),
            ...allProblems.filter((p) => p.severity !== "error"),
          ];
          const shownProblems = orderedProblems.slice(0, limit);
          console.log(`Workspace check: ${space.config.id} (${output.complete ? "PASS" : "ERRORS FOUND"})`);
          console.log(`  Problems: ${allProblems.length} (${errorCount} errors, ${warningCount} warnings)`);
          for (const p of shownProblems) console.log(`    [${p.severity}] ${p.code}: ${p.message}`);
          if (orderedProblems.length > shownProblems.length) {
            const rest = orderedProblems.slice(shownProblems.length);
            const restErrors = rest.filter((p) => p.severity === "error").length;
            const restWarnings = rest.filter((p) => p.severity === "warning").length;
            console.log(
              `    … and ${rest.length} more (${restErrors} errors, ${restWarnings} warnings). Pass --all or --limit <n> to see more, or --json for full output.`,
            );
          }
          const classOrder: GapClass[] = ["unexpected_scanner", "unexpected_llm", "possible_pattern", "expected"];
          for (const cls of classOrder) {
            const count = ledger.summary.by_class[cls];
            const errSuffix = count.blocking > 0 ? ` (${count.blocking} errors)` : "";
            console.log(`  ${GAP_CLASSES[cls]}: ${count.total}${errSuffix}`);
          }
          for (const [code, count] of Object.entries(scannerFindings).sort()) console.log(`    [scanner] ${code}: ${count}`);
          if (errorGaps.length > 0) {
            console.log(`  Errors (${errorGaps.length} total):`);
            const shownGaps = errorGaps.slice(0, limit);
            for (const g of shownGaps) {
              console.log(`       [${classifyGapClass(g.code, g.axis)}/${g.code}] ${g.message}`);
            }
            if (errorGaps.length > shownGaps.length) {
              console.log(`       … and ${errorGaps.length - shownGaps.length} more (pass --all or run 'groundwork map gaps --severity error' to list all)`);
            }
          }
          console.log(`  Systems: ${space.systems.length}, Components: ${completeness.summary.total_components}, Edges: ${index.edges.length}, Gaps: ${ledger.summary.total}`);
          for (const pr of planReports) {
            console.log(`  Plan ${pr.plan_id} (gate: ${pr.target_gate}): ${pr.passed ? "PASS" : "FAIL"} (${pr.violations.length} findings)`);
          }
          for (const ir of initiativeReports) {
            console.log(
              `  Initiative ${ir.initiative_id}: ${ir.passed ? "PASS" : "FAIL"} (${ir.rollup.total_capabilities} capabilities, ${ir.errors.length} errors, ${ir.warnings.length} warnings)`,
            );
            for (const err of ir.errors) console.log(`    [error] ${err.code}: ${err.message}`);
          }
          for (const cr of capabilityReports) {
            const failedProj = cr.projections.filter((p) => p.status === "fail").length;
            console.log(
              `  Capability ${cr.capability_id} [${cr.disposition}/${cr.posture}]: ${cr.passed ? "PASS" : "FAIL"} (${cr.errors.length} errors, ${cr.warnings.length} warnings${failedProj > 0 ? `, ${failedProj} projection leaks` : ""})`,
            );
            for (const err of cr.errors) console.log(`    [error] ${err.code}: ${err.message}`);
          }
          for (const rr of capabilityRevisionReports) {
            if (rr.status !== "in_review" && rr.passed && rr.warnings.length === 0) continue;
            console.log(
              `  Revision ${rr.capability_id}@${rr.revision_id} [${rr.status}/${rr.validation_tier}${rr.is_stale ? "/stale" : ""}]: ${rr.passed ? "PASS" : "FAIL"} (${rr.errors.length} errors, ${rr.warnings.length} warnings)`,
            );
            for (const err of rr.errors) console.log(`    [error] ${err.code}: ${err.message}`);
          }
        }
        const hasErrors =
          allProblems.some((p) => p.severity === "error") ||
          errorGaps.length > 0 ||
          planReports.some((r) => !r.passed) ||
          initiativeReports.some((r) => !r.passed) ||
          capabilityReports.some((r) => !r.passed) ||
          capabilityRevisionReports.some((r) => !r.passed);
        if (hasErrors) process.exit(1);
        return;
      }

      if (sub === "status") {
        const wsArg = pos[2];
        const { space } = resolveSpaceFromArgs(args, wsArg);
        const fetch = hasFlag(args, "--fetch");
        const repoFilter = getFlag(args, "--repo");
        const rawEntries = checkWorkspaceRepos(space, {
          fetch,
          ...(repoFilter ? { repos: repoFilter.split(",").map((s) => s.trim()).filter(Boolean) } : {}),
        });
        const entries = rawEntries.map(enrichRepoStatusWithGitDivergence);
        if (asJson) {
          console.log(JSON.stringify({ space_id: space.config.id, repos: entries }, null, 2));
          return;
        }
        const staleCount = entries.filter(
          (e) => e.status !== "up_to_date" || e.detached_head || e.behind_origin > 0 || e.submodules_detached.length > 0,
        ).length;
        console.log(`Workspace repo status: ${space.config.id} (${entries.length} repos, ${staleCount} need attention)`);
        for (const e of entries) {
          console.log(formatRepoStatusLine(e));
        }
        return;
      }

      if (sub === "refresh") {
        const wsArg = pos[2];
        const { space } = resolveSpaceFromArgs(args, wsArg);
        const fetch = hasFlag(args, "--fetch");
        const pull = hasFlag(args, "--pull");
        const sync = hasFlag(args, "--sync");
        const force = hasFlag(args, "--force");
        const repoFilter = getFlag(args, "--repo");
        const filterList = repoFilter ? repoFilter.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
        const totalExpected = filterList ? filterList.length : Object.keys(space.config.repos ?? {}).length;
        if (!asJson) {
          console.log(`Refreshing workspace '${space.config.id}' (${totalExpected} repo${totalExpected === 1 ? "" : "s"})...`);
        }
        const res = await refreshWorkspaceRepos(space, {
          fetch,
          pull,
          sync,
          force,
          ...(filterList ? { repos: filterList } : {}),
          ...(!asJson
            ? {
                onProgress: ({ index: idx, total, item, duration_ms }) => {
                  const prefix = `  [${idx}/${total}]`;
                  const secs = `${(duration_ms / 1000).toFixed(1)}s`;
                  if (item.action === "rescanned") {
                    const pullNote = item.pulled ? " [pulled]" : item.pull_skipped_reason ? ` [${item.pull_skipped_reason}]` : "";
                    console.log(
                      `${prefix} ↻ ${item.repo_key} (${item.status_before} -> ${item.after_commit?.slice(0, 12)}): ${item.surfaces_count} surfaces, ${item.symbols_count} symbols, ${item.wrappers_count} wrappers${pullNote} (${secs})`,
                    );
                    for (const w of item.warnings ?? []) {
                      console.log(`         ⚠ ${w}`);
                    }
                  } else if (item.action === "error") {
                    console.log(`${prefix} ✗ ${item.repo_key}: ${item.error} (${secs})`);
                  } else {
                    console.log(`${prefix} – ${item.repo_key} (${item.status_before})`);
                  }
                },
              }
            : {}),
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(`Workspace refresh complete: ${res.space_id} (checked=${res.checked}, rescanned=${res.rescanned}, skipped=${res.skipped}, errors=${res.errors})`);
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
      const sub = pos[1];
      if (!assertSubcommand("orient", sub, ["list", "brief"])) {
        return;
      }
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
        const compId = pos[2];
        if (!compId) {
          throw new Error("Missing <component-id>. Usage: groundwork orient brief <component-id> --workspace <ws>");
        }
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
      const targetArg = pos[1];
      const all = hasFlag(args, "--all") || !targetArg;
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
        if (!write) {
          for (const trigger of r.trigger_additions) {
            const location = trigger.lines ? `${trigger.file}#L${trigger.lines[0]}` : trigger.file;
            console.log(`    ${trigger.surface_key} detected by ${trigger.extractor} at ${location}`);
          }
        }
      }
      if (!write && results.some((r) => r.tables_added.length + r.topic_messages_added.length + r.promoted_contracts + r.promoted_screens + r.handlers_created + r.subscriptions_linked > 0)) {
        console.log(`Re-run with --write to apply these deterministic updates (merge-only; existing entries are never overwritten).`);
      }
      return;
    }

    if (cmd === "handlers") {
      const sub = pos[1];
      if (!assertSubcommand("handlers", sub, ["list", "brief", "scaffold"])) {
        return;
      }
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
        const compId = pos[2];
        if (!compId) {
          throw new Error("Missing <component-id>. Usage: groundwork handlers brief <component-id> --workspace <ws>");
        }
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
        const compId = pos[2];
        if (!compId) {
          throw new Error("Missing <component-id>. Usage: groundwork handlers scaffold <component-id> --workspace <ws> [--write]");
        }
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
        console.log(`${write ? "Synthesized" : "Dry-run synthesis for"} ${result.component_id}: ${result.created_count} traced handlers across ${result.files.length} files${promoSuffix}`);
        for (const f of result.files) {
          console.log(`  - ${f.file}: +${f.handlers_added.length} (${f.handlers_added.join(", ")})`);
        }
        if (result.skipped_untraced.length > 0) {
          console.log(`  Skipped ${result.skipped_untraced.length} untraced trigger(s) (no stubs written — fix scan/call-graph or trace manually):`);
          for (const s of result.skipped_untraced.slice(0, 20)) {
            console.log(`    - [${s.reason}] ${s.label}${s.file ? ` (${s.file}${s.lines ? `#L${s.lines[0]}` : ""})` : ""}`);
          }
          if (result.skipped_untraced.length > 20) {
            console.log(`    ... and ${result.skipped_untraced.length - 20} more`);
          }
        }
        if (!write && (result.created_count > 0 || result.promoted_contracts > 0 || result.promoted_screens > 0)) {
          console.log(`Re-run with --write to promote and create/merge these files (existing contracts/screens/handlers are never overwritten).`);
        }
        return;
      }
    }

    if (cmd === "map") {
      const sub = pos[1];
      if (
        !assertSubcommand("map", sub, [
          "find",
          "show",
          "calls",
          "callers",
          "impact",
          "trace",
          "context",
          "gaps",
          "completeness",
          "sql",
          "overview",
          "symbol",
        ])
      ) {
        return;
      }

      const { spaceDir } = resolveSpaceDirFromArgs(args);

      if (sub === "overview") {
        const res = withSpaceStore(spaceDir, (store) => queryOverview(store));
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(formatOverviewMarkdown(res, path.basename(spaceDir)));
        return;
      }

      if (sub === "symbol") {
        const query = pos[2];
        if (!query) throw new Error("Missing <query>. Usage: groundwork map symbol <name|id> [--repo <repo-key>] [--limit <n>]");
        const repo_key = getFlag(args, "--repo");
        const limit = parsePositiveInt(getFlag(args, "--limit"), "--limit");
        const res = withSpaceStore(spaceDir, (store) => querySymbol(store, query, { repo_key, limit }));
        if (!res) {
          if (asJson) {
            console.log(JSON.stringify({ query, symbol: null }, null, 2));
          } else {
            console.log(`(no code symbol matching '${query}')`);
          }
          return;
        }
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(formatSymbolMarkdown(res, path.basename(spaceDir)));
        return;
      }

      if (sub === "find") {
        const query = pos[2] ?? "";
        const kind = getFlag(args, "--kind");
        const system_id = getFlag(args, "--system");
        const component_id = getFlag(args, "--component");
        const limit = parsePositiveInt(getFlag(args, "--limit"), "--limit");

        const res = withSpaceStore(spaceDir, (store) =>
          queryFind(store, query, { kind, system_id, component_id, limit }),
        );
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        if (res.hits.length === 0) {
          console.log(`(no matches${query ? ` for '${query}'` : ""})`);
          return;
        }
        for (const h of res.hits) {
          console.log(`${h.id}  [${h.kind}]  ${h.name}${h.surface_key ? `  (${h.surface_key})` : ""}`);
        }
        return;
      }

      if (sub === "impact") {
        const id = pos[2];
        if (!id) throw new Error("Missing <id>. Usage: groundwork map impact <id> [--direction upstream|downstream|both] [--depth <n>]");
        const direction = parseEnum(
          getFlag(args, "--direction"),
          ["upstream", "downstream", "both"] as const,
          "--direction",
          "both",
        );
        const depth = parsePositiveInt(getFlag(args, "--depth"), "--depth", 4)!;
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
        const fromId = pos[2];
        if (!fromId) throw new Error("Missing <from-id>. Usage: groundwork map trace <from-id> [--to <to-id>] [--depth <n>]");
        const to = getFlag(args, "--to");
        const maxDepth = parsePositiveInt(getFlag(args, "--depth"), "--depth", 6)!;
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
        const id = pos[2];
        if (!id) throw new Error("Missing <id>. Usage: groundwork map context <id> [--focus all|behavior|contracts|data|gaps|ui] [--budget <tokens>]");
        const focus = parseEnum(
          getFlag(args, "--focus"),
          ["all", "behavior", "contracts", "data", "gaps", "ui"] as const,
          "--focus",
          "all",
        ) as ContextFocus;
        const budget = parsePositiveInt(getFlag(args, "--budget"), "--budget", 4000)!;
        const packet = withSpaceStore(spaceDir, (store) => queryContext(store, id, { focus, budget }));
        if (!packet) throw new Error(`Entity not found: ${id}. Try 'groundwork map find <query>' to discover valid IDs.`);
        if (asJson) {
          console.log(JSON.stringify(packet, null, 2));
          return;
        }
        console.log(formatContextPacket(packet));
        return;
      }

      if (sub === "gaps") {
        const classArg = getFlag(args, "--class");
        if (classArg && !Object.hasOwn(GAP_CLASSES, classArg)) {
          throw new Error(`Unknown gap class: ${classArg}. Choose ${Object.keys(GAP_CLASSES).join(", ")}.`);
        }
        const gap_class = classArg as GapClass | undefined;
        const layer = getFlag(args, "--layer");
        if (layer && !Object.hasOwn(QUALITY_LAYERS, layer)) throw new Error(`Unknown quality layer: ${layer}. Choose ${Object.keys(QUALITY_LAYERS).join(", ")}.`);
        const axis = getFlag(args, "--axis");
        const severity = getFlag(args, "--severity");
        const blocking = hasFlag(args, "--blocking") ? true : undefined;
        const component_id = getFlag(args, "--component");
        const system_id = getFlag(args, "--system");
        const limit = parsePositiveInt(getFlag(args, "--limit"), "--limit");
        const rows = withSpaceStore(spaceDir, (store) =>
          store.queryGaps({ gap_class, layer, axis, severity, blocking, component_id, system_id, limit }),
        );
        if (asJson) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        if (rows.length === 0) {
          console.log("(0 gaps)");
          return;
        }
        for (const g of rows) {
          console.log(`[${g.severity.toUpperCase()}][${classifyGapClass(g.code, g.axis)}/${g.code}] ${g.subject_id}: ${g.message}`);
          if (g.remediation_json) console.log(`  ${JSON.parse(g.remediation_json).summary}`);
        }
        return;
      }

      if (sub === "sql") {
        const showSchema = hasFlag(args, "--schema");
        if (showSchema) {
          const tables = withSpaceStore(spaceDir, (store) => querySchema(store));
          if (asJson) {
            console.log(JSON.stringify(tables, null, 2));
            return;
          }
          for (const t of tables) {
            const cols = t.columns.map((c) => `${c.name}:${c.type}${c.pk ? "(PK)" : ""}`).join(", ");
            console.log(`${t.name} (${t.row_count} rows): ${cols}`);
          }
          return;
        }

        const sqlQuery = pos[2];
        if (!sqlQuery) {
          throw new Error("Missing <query>. Pass a read-only SQL query or --schema to inspect tables.");
        }
        const limit = parsePositiveInt(getFlag(args, "--limit"), "--limit");
        const res = withSpaceStore(spaceDir, (store) => querySql(store, sqlQuery, { limit }));
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        if (res.rows.length === 0) {
          console.log("(0 rows)");
          return;
        }
        console.log(res.columns.join("\t"));
        for (const row of res.rows) {
          console.log(
            res.columns
              .map((c) => {
                const v = row[c];
                if (v === null || v === undefined) return "";
                const s = typeof v === "string" ? v : JSON.stringify(v);
                return s.replace(/[\r\n\t]+/g, " ");
              })
              .join("\t"),
          );
        }
        if (res.truncated) {
          console.log(`... truncated at ${res.limit} rows (pass --limit <n> or add LIMIT/WHERE)`);
        }
        return;
      }

      const space = loadSpace(spaceDir);
      const index = buildIndex(space);

      if (sub === "show") {
        const id = pos[2];
        if (!id) throw new Error("Missing <id>. Usage: groundwork map show <id> [--workspace <ws>]");
        const ent = index.get(id);
        if (!ent) throw new Error(`Entity not found: ${id}. Try 'groundwork map find <query>' to discover valid IDs.`);
        console.log(JSON.stringify(ent, null, 2));
        return;
      }

      if (sub === "calls" || sub === "callers") {
        const id = pos[2];
        if (!id) throw new Error(`Missing <id>. Usage: groundwork map ${sub} <id> [--workspace <ws>]`);
        const edges = sub === "calls" ? index.callsOf(id) : index.callersOf(id);
        if (asJson) {
          console.log(JSON.stringify(edges, null, 2));
          return;
        }
        if (edges.length === 0) {
          console.log(`(no ${sub === "calls" ? "outgoing calls" : "incoming callers"} for ${id})`);
          return;
        }
        for (const e of edges) console.log(`${e.from} --[${e.kind}: ${e.via}]--> ${e.to}`);
        return;
      }

      if (sub === "completeness") {
        const report = computeCompleteness(space, { edges: index.edges });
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
      const sub = pos[1];
      if (!assertSubcommand("cites", sub, ["reanchor"])) {
        return;
      }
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
      const sub = pos[1];
      if (!assertSubcommand("skills", sub, ["sync"])) {
        return;
      }
      if (sub === "sync") {
        const targetDir = pos[2] ?? process.cwd();
        const dryRun = hasFlag(args, "--dry-run");
        const res = syncSkillsToWorkspace(targetDir, { dryRun });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(`${dryRun ? "Dry-run skills sync" : "Synced"} ${res.total} GroundWork skills -> ${res.target_dir} (${res.written.length} written, ${res.unchanged.length} unchanged)`);
        for (const link of res.symlinks) {
          console.log(`  link: ${link.link_path} -> ${link.target} (${link.status})`);
        }
        return;
      }
    }

    if (cmd === "plan") {
      const sub = pos[1];
      if (!assertSubcommand("plan", sub, ["init", "check", "diff", "next", "export", "lock-base", "land"])) {
        return;
      }
      if (sub === "init") {
        const slug = pos[2];
        if (!slug) throw new Error("Missing <slug>. Usage: groundwork plan init <slug> --workspace <ws> [--template simple|distributed|game|cli] [--title <title>]");
        const { spaceDir } = resolveSpaceFromArgs(args);
        const template = parseEnum(
          getFlag(args, "--template"),
          ["simple", "distributed", "game", "cli"] as const,
          "--template",
          "simple",
        ) as PlanTemplateKind;
        const title = getFlag(args, "--title");
        const res = initPlan(spaceDir, slug, { template, ...(title ? { title } : {}) });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`Initialized ${res.template} plan ${res.plan_id} at ${res.dir} (${res.files_written.length} files)`);
        }
        return;
      }

      const planIdArg = pos[2];
      if (!planIdArg) throw new Error(`Missing <plan-id>. Usage: groundwork plan ${sub} <plan-id> --workspace <ws>`);
      const planId = planIdArg.startsWith("plan:") ? planIdArg : `plan:${planIdArg}`;
      const { space } = resolveSpaceFromArgs(args);
      const plan = space.plans.find((p) => p.id === planId);
      if (!plan) {
        const available = space.plans.map((p) => p.id).join(", ");
        throw new Error(`Plan not found: ${planId}.${available ? ` Available plans: ${available}` : " No plans exist in this workspace yet."}`);
      }

      if (sub === "check") {
        const gate = parseEnum(
          getFlag(args, "--gate"),
          ["draft", "ready", "in_progress", "landed", "abandoned"] as const,
          "--gate",
          plan.manifest.status as "draft" | "ready" | "in_progress" | "landed" | "abandoned",
        ) as PlanGate;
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

    if (cmd === "capability") {
      const sub = pos[1];
      if (
        !assertSubcommand("capability", sub, [
          "init",
          "list",
          "check",
          "next",
          "propose",
          "revisions",
          "diff",
          "rebase",
          "accept",
          "reject",
        ])
      ) {
        return;
      }

      if (sub === "init") {
        const slug = pos[2];
        if (!slug) {
          throw new Error(
            "Missing <slug>. Usage: groundwork capability init <slug> [--workspace <ws>] [--project <id>] [--title <title>] [--disposition build|manual|buy|defer] [--initiative <id>] [--json]",
          );
        }
        const { spaceDir } = resolveSpaceFromArgs(args);
        const disposition = parseEnum(
          getFlag(args, "--disposition"),
          ["build", "manual", "buy", "defer"] as const,
          "--disposition",
          "build",
        );
        const title = getFlag(args, "--title");
        const initiative = getFlag(args, "--initiative");
        const res = initCapability(spaceDir, slug, {
          disposition,
          ...(title ? { title } : {}),
          ...(initiative ? { initiative } : {}),
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            `Initialized ${res.disposition} capability ${res.capability_id} at ${res.dir} (${res.files_written.length} files)`,
          );
        }
        return;
      }

      if (sub === "list") {
        const targets = resolveSpacesFromArgs(args);
        const rows = targets.flatMap(({ projectId, space }) =>
          space.capabilities.map((cap) => {
            const report = evaluateCapability(space, cap);
            const readiness = report.change_readiness;
            const inReviewSummary = summarizeInReviewRevisions(space, cap.slug);
            return {
              ...(projectId ? { project_id: projectId } : {}),
              space_id: space.config.id,
              id: cap.id,
              slug: cap.slug,
              title: cap.manifest.title,
              posture: cap.manifest.posture,
              disposition: cap.manifest.approach.disposition,
              ...(cap.manifest.initiative ? { initiative: cap.manifest.initiative } : {}),
              changes_count: readiness.length,
              ready_changes: readiness.filter((r) => r.status === "ready").length,
              blocked_changes: readiness.filter((r) => r.status === "blocked").length,
              draft_changes: readiness.filter((r) => r.status === "draft").length,
              in_review_count: inReviewSummary.in_review_count,
              passed: report.passed,
              errors: report.errors.length,
              warnings: report.warnings.length,
            };
          }),
        );
        if (asJson) {
          console.log(JSON.stringify(rows, null, 2));
          return;
        }
        if (rows.length === 0) {
          console.log("No capabilities found.");
          return;
        }
        console.log(`Capabilities (${rows.length}):`);
        for (const r of rows) {
          const projPrefix = r.project_id ? `[${r.project_id}] ` : "";
          const status = r.passed ? "PASS" : `FAIL(${r.errors}e)`;
          const changeInfo =
            r.changes_count > 0
              ? ` · changes: ${r.ready_changes} ready, ${r.blocked_changes} blocked${r.draft_changes > 0 ? `, ${r.draft_changes} draft` : ""}`
              : "";
          const revInfo = r.in_review_count > 0 ? ` · ${r.in_review_count} in_review` : "";
          console.log(
            `  - ${projPrefix}${r.id} [${r.disposition}/${r.posture}] ${status} — ${r.title}${changeInfo}${revInfo}`,
          );
        }
        return;
      }

      if (sub === "check") {
        const capArg = pos[2];
        const revArg = getFlag(args, "--rev");
        const targets = resolveSpacesFromArgs(args);

        if (revArg) {
          const matchedCaps: Array<{
            projectId?: string;
            spaceDir: string;
            space: ReturnType<typeof loadSpace>;
            cap: LoadedCapability;
            rev: LoadedCapabilityRevision;
          }> = [];
          for (const { projectId, spaceDir, space } of targets) {
            const caps = capArg
              ? space.capabilities.filter(
                  (c) => c.id === capArg || c.id === `capability:${capArg}` || c.slug === capArg,
                )
              : space.capabilities;
            for (const cap of caps) {
              const rev = cap.revisions.find((r) => r.meta.id === revArg);
              if (rev) {
                matchedCaps.push({ projectId, spaceDir, space, cap, rev });
              }
            }
          }
          if (matchedCaps.length === 0) {
            throw new Error(
              capArg
                ? `Revision '${revArg}' not found on capability '${capArg}'.`
                : `Revision '${revArg}' not found in workspace.`,
            );
          }
          const revReports = matchedCaps.map(({ projectId, spaceDir, space, cap, rev }) => {
            const report = evaluateCapabilityRevision(space, cap, rev);
            const rootEditFindings =
              rev.meta.status === "in_review"
                ? checkUnintendedRootEditsDuringProposal(getGitChangedFilesInDir(spaceDir)).filter(
                    (f) => f.entity_id === cap.id,
                  )
                : [];
            return { projectId, report, rootEditFindings };
          });
          const allPassed = revReports.every((r) => r.report.passed && r.rootEditFindings.length === 0);
          if (asJson) {
            console.log(
              JSON.stringify(
                {
                  passed: allPassed,
                  revisions: revReports.map((r) => ({
                    ...(r.projectId ? { project_id: r.projectId } : {}),
                    ...r.report,
                  })),
                  root_edit_findings: revReports.flatMap((r) => r.rootEditFindings),
                },
                null,
                2,
              ),
            );
          } else {
            for (const { projectId, report, rootEditFindings } of revReports) {
              const projPrefix = projectId ? `[${projectId}] ` : "";
              const revPassed = report.passed && rootEditFindings.length === 0;
              console.log(
                `${projPrefix}Revision ${report.capability_id}@${report.revision_id} [${report.status}/${report.validation_tier}${report.is_stale ? "/stale" : ""}]: ${revPassed ? "PASS" : "FAIL"} (${report.errors.length + rootEditFindings.length} errors, ${report.warnings.length} warnings)`,
              );
              for (const err of report.errors) console.log(`  [error] ${err.code}: ${err.message}`);
              for (const err of rootEditFindings) console.log(`  [error] ${err.code}: ${err.message}`);
              for (const warn of report.warnings) console.log(`  [warning] ${warn.code}: ${warn.message}`);
            }
          }
          if (!allPassed) process.exit(1);
          return;
        }

        const matches: Array<{ projectId?: string; report: ReturnType<typeof evaluateCapability> }> = [];
        const revisionMatches: Array<{ projectId?: string; report: ReturnType<typeof evaluateCapabilityRevision> }> = [];
        const rootEditFindings: ReturnType<typeof checkUnintendedRootEditsDuringProposal>[number][] = [];
        const checkedSpaceDirs = new Set<string>();

        for (const { projectId, spaceDir, space } of targets) {
          const caps = capArg
            ? space.capabilities.filter(
                (c) => c.id === capArg || c.id === `capability:${capArg}` || c.slug === capArg,
              )
            : space.capabilities;
          const capIds = new Set(caps.map((c) => c.id));
          for (const cap of caps) {
            matches.push({ projectId, report: evaluateCapability(space, cap) });
            for (const rev of cap.revisions) {
              if (rev.meta.status === "in_review") {
                revisionMatches.push({ projectId, report: evaluateCapabilityRevision(space, cap, rev) });
              }
            }
          }
          if (!checkedSpaceDirs.has(spaceDir)) {
            checkedSpaceDirs.add(spaceDir);
            const findings = checkUnintendedRootEditsDuringProposal(getGitChangedFilesInDir(spaceDir));
            for (const f of findings) {
              if (!capArg || (f.entity_id && capIds.has(f.entity_id))) {
                rootEditFindings.push(f);
              }
            }
          }
        }
        if (capArg && matches.length === 0) {
          const available = targets.flatMap((t) => t.space.capabilities.map((c) => c.id)).join(", ");
          throw new Error(
            `Capability not found: ${capArg}.${available ? ` Available: ${available}` : " No capabilities exist in this workspace."}`,
          );
        }
        const allPassed =
          matches.every((m) => m.report.passed) &&
          revisionMatches.every((r) => r.report.passed) &&
          rootEditFindings.length === 0;
        if (asJson) {
          console.log(
            JSON.stringify(
              {
                passed: allPassed,
                capabilities: matches.map((m) => ({
                  ...(m.projectId ? { project_id: m.projectId } : {}),
                  ...m.report,
                })),
                revisions: revisionMatches.map((r) => ({
                  ...(r.projectId ? { project_id: r.projectId } : {}),
                  ...r.report,
                })),
                root_edit_findings: rootEditFindings,
              },
              null,
              2,
            ),
          );
        } else {
          if (matches.length === 0) {
            console.log("No capabilities to check.");
            return;
          }
          for (const { projectId, report } of matches) {
            const projPrefix = projectId ? `[${projectId}] ` : "";
            const failedProj = report.projections.filter((p) => p.status === "fail").length;
            console.log(
              `${projPrefix}Capability ${report.capability_id} [${report.disposition}/${report.posture}]: ${report.passed ? "PASS" : "FAIL"} (${report.errors.length} errors, ${report.warnings.length} warnings, ${report.projections.length} projections${failedProj > 0 ? `, ${failedProj} failed` : ""})`,
            );
            for (const err of report.errors) console.log(`  [error] ${err.code}: ${err.message}`);
            for (const warn of report.warnings) console.log(`  [warning] ${warn.code}: ${warn.message}`);
          }
          for (const { projectId, report } of revisionMatches) {
            const projPrefix = projectId ? `[${projectId}] ` : "";
            console.log(
              `${projPrefix}Revision ${report.capability_id}@${report.revision_id} [${report.status}${report.is_stale ? "/stale" : ""}]: ${report.passed ? "PASS" : "FAIL"} (${report.errors.length} errors, ${report.warnings.length} warnings)`,
            );
            for (const err of report.errors) console.log(`  [error] ${err.code}: ${err.message}`);
            for (const warn of report.warnings) console.log(`  [warning] ${warn.code}: ${warn.message}`);
          }
          for (const err of rootEditFindings) {
            console.log(`[error] ${err.code}: ${err.message}`);
          }
        }
        if (!allPassed) process.exit(1);
        return;
      }

      if (sub === "propose") {
        const capArg = pos[2];
        const revSlug = pos[3];
        const summary = getFlag(args, "--summary");
        if (!capArg || !revSlug || !summary) {
          throw new Error(
            'Missing required arguments. Usage: groundwork capability propose <cap> <rev-slug> --summary "<why>" [--issue <num|url>] [--open-issue] [--author "<name>"] [--workspace <ws>] [--project <id>] [--json]',
          );
        }
        const targets = resolveSpacesFromArgs(args);
        const { spaceDir, cap } = findCapabilityAcrossTargets(targets, capArg);
        const author = resolveCapabilityAuthor(args, spaceDir, "author");
        let issue = getFlag(args, "--issue");
        const openIssue = hasFlag(args, "--open-issue");

        if (openIssue && !issue) {
          try {
            const issueTitle = `[${cap.slug}] ${summary.trim()}`;
            const issueBody = [
              `Proposed revision \`${revSlug}\` for capability \`${cap.id}\` (${cap.manifest.title}).`,
              "",
              `**Summary:** ${summary.trim()}`,
              `**Author:** ${author}`,
              `**Path:** \`capabilities/${cap.slug}/revisions/${revSlug}/\``,
            ].join("\n");
            issue = execFileSync(
              "gh",
              ["issue", "create", "--title", issueTitle, "--body", issueBody],
              {
                cwd: spaceDir,
                encoding: "utf8",
                stdio: ["ignore", "pipe", "pipe"],
              },
            ).trim();
          } catch (ghErr) {
            const msg = ghErr instanceof Error ? ghErr.message : String(ghErr);
            throw new Error(
              `Failed to open GitHub issue via 'gh issue create' (cwd: ${spaceDir}): ${msg}. Pass --issue <num|url> or omit --open-issue to propose offline.`,
            );
          }
        }

        const res = proposeCapabilityRevision({
          spaceDir,
          capSlug: cap.slug,
          revSlug,
          summary,
          author,
          ...(issue ? { issue } : {}),
        });

        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            `Proposed revision '${res.revision_id}' for ${res.capability_id} (base: ${res.meta.base_rev_id}, ${res.copied_files.length} files copied)`,
          );
          console.log(`  Dir: capabilities/${res.capability_slug}/revisions/${res.revision_id}/`);
          if (res.meta.issue) {
            console.log(`  Issue: ${res.meta.issue}`);
          }
          console.log("");
          console.log("========================================================================");
          console.log(`Edit ONLY files under capabilities/${res.capability_slug}/revisions/${res.revision_id}/`);
          console.log(`Do NOT modify files in the accepted root capabilities/${res.capability_slug}/ directly.`);
          console.log("========================================================================");
        }
        return;
      }

      if (sub === "revisions") {
        const capArg = pos[2];
        if (!capArg) {
          throw new Error(
            "Missing <cap>. Usage: groundwork capability revisions <cap> [--workspace <ws>] [--project <id>] [--json]",
          );
        }
        const targets = resolveSpacesFromArgs(args);
        const { cap } = findCapabilityAcrossTargets(targets, capArg);
        const res = listCapabilityRevisions(cap);
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(`Capability ${res.capability_id} — Revisions:`);
        const accSeq = res.accepted.seq !== undefined ? ` · rev ${res.accepted.seq}` : "";
        const accIssue = res.accepted.issue ? ` · ${res.accepted.issue}` : "";
        console.log(
          `  * ${res.accepted.id} [accepted${accSeq}] up-to-date — ${res.accepted.summary}${accIssue}`,
        );
        if (res.revisions.length === 0) {
          console.log("  (no proposed or archived revisions)");
          return;
        }
        for (const r of res.revisions) {
          const freshness = r.is_stale ? "stale" : "up-to-date";
          const changes =
            r.changed_count !== undefined
              ? `, ${r.changed_count} change${r.changed_count === 1 ? "" : "s"}`
              : "";
          const issuePart = r.issue ? ` · issue: ${r.issue}` : "";
          const supersededPart = r.superseded_by ? ` · superseded by ${r.superseded_by}` : "";
          console.log(
            `  - ${r.id} [${r.status}] ${freshness} (base: ${r.base_rev_id}${changes}) — ${r.summary}${issuePart}${supersededPart}`,
          );
        }
        return;
      }

      if (sub === "diff") {
        const capArg = pos[2];
        if (!capArg) {
          throw new Error(
            "Missing <cap>. Usage: groundwork capability diff <cap> [--rev <rev-slug>] [--against base|accepted|<rev>] [--format text|markdown|json] [--workspace <ws>] [--project <id>] [--json]",
          );
        }
        const targets = resolveSpacesFromArgs(args);
        const { spaceDir, space, cap } = findCapabilityAcrossTargets(targets, capArg);
        const revArg = getFlag(args, "--rev");
        const format = asJson
          ? "json"
          : parseEnum(getFlag(args, "--format"), ["text", "markdown", "json"] as const, "--format", "text");

        let targetRev: LoadedCapabilityRevision | undefined;
        let targetSnapshot: LoadedCapabilitySnapshot;
        let targetDir: string;
        let targetRevId: string;

        if (revArg) {
          if (cap.manifest.revision?.id === revArg) {
            targetSnapshot = cap;
            targetDir = cap.dir;
            targetRevId = revArg;
          } else {
            const foundRev = cap.revisions.find((r) => r.meta.id === revArg);
            if (!foundRev) {
              throw new Error(`Revision '${revArg}' not found on capability '${cap.slug}'.`);
            }
            targetRev = foundRev;
            targetSnapshot = foundRev.snapshot;
            targetDir = foundRev.dir;
            targetRevId = foundRev.meta.id;
          }
        } else {
          const inReview = cap.revisions.filter((r) => r.meta.status === "in_review");
          if (inReview.length === 0) {
            throw new Error(
              `No 'in_review' revisions found on capability '${cap.slug}'. Specify --rev <rev-slug> to diff a specific revision.`,
            );
          }
          const newest = [...inReview].sort((a, b) => b.meta.created_at.localeCompare(a.meta.created_at))[0]!;
          targetRev = newest;
          targetSnapshot = newest.snapshot;
          targetDir = newest.dir;
          targetRevId = newest.meta.id;
        }

        const againstArg = getFlag(args, "--against") ?? "base";
        const base = resolveSnapshotForAgainst(cap, againstArg, targetRev);
        const diff = diffCapabilitySnapshots(base.snapshot, targetSnapshot, {
          baseDir: base.dir,
          targetDir,
        });
        const isStale = targetRev ? targetRev.is_stale : false;

        if (format === "json") {
          console.log(
            JSON.stringify(
              {
                capability_id: cap.id,
                capability_slug: cap.slug,
                revision_id: targetRevId,
                against_rev_id: base.revId,
                is_stale: isStale,
                diff,
              },
              null,
              2,
            ),
          );
          return;
        }

        if (format === "markdown") {
          const ghMeta = detectWorkspaceGitHubMeta(spaceDir, space.config);
          const studioUrl = ghMeta.ui_url
            ? `${ghMeta.ui_url.replace(/\/$/, "")}/capabilities/${cap.slug}?rev=${encodeURIComponent(targetRevId)}`
            : undefined;
          const md = formatCapabilityRevisionDiffMarkdown(diff, {
            capability_id: cap.id,
            capability_title: cap.manifest.title,
            revision_id: targetRevId,
            base_rev_id: base.revId,
            status: targetRev ? targetRev.meta.status : "accepted",
            summary: targetRev?.meta.summary ?? cap.manifest.revision?.summary ?? cap.manifest.title,
            ...(targetRev?.meta.author ? { author: targetRev.meta.author } : {}),
            is_stale: isStale,
            ...(targetRev?.meta.issue
              ? { issue: targetRev.meta.issue }
              : cap.manifest.revision?.issue
                ? { issue: cap.manifest.revision.issue }
                : {}),
            ...(studioUrl ? { studio_url: studioUrl } : {}),
          });
          process.stdout.write(md);
          return;
        }

        console.log(formatCapabilityDiffText(cap, targetRevId, base.revId, diff, isStale));
        return;
      }

      if (sub === "rebase") {
        const capArg = pos[2];
        const revSlug = pos[3];
        if (!capArg || !revSlug) {
          throw new Error(
            "Missing <cap> <rev-slug>. Usage: groundwork capability rebase <cap> <rev-slug> [--dry-run] [--workspace <ws>] [--project <id>] [--json]",
          );
        }
        const targets = resolveSpacesFromArgs(args);
        const { spaceDir, cap } = findCapabilityAcrossTargets(targets, capArg);
        const dryRun = hasFlag(args, "--dry-run");
        const res = rebaseCapabilityRevision({
          spaceDir,
          capSlug: cap.slug,
          revSlug,
          dryRun,
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else if (res.already_up_to_date) {
          console.log(`Revision '${res.revision_id}' on ${res.capability_id} is already up-to-date with '${res.new_base_rev_id}'.`);
        } else if (res.conflicts.length > 0) {
          console.log(
            `${res.dry_run ? "[dry-run] " : ""}Rebase of '${res.revision_id}' onto '${res.new_base_rev_id}' encountered ${res.conflicts.length} conflict(s):`,
          );
          for (const c of res.conflicts) console.log(`  ! ${c}`);
        } else {
          console.log(
            `${res.dry_run ? "[dry-run] " : ""}Rebased '${res.revision_id}' on ${res.capability_id} from '${res.old_base_rev_id}' to '${res.new_base_rev_id}' (${res.updated_files.length} file(s) updated).`,
          );
        }
        if (res.conflicts.length > 0) process.exit(1);
        return;
      }

      if (sub === "accept") {
        const capArg = pos[2];
        const revSlug = pos[3];
        if (!capArg || !revSlug) {
          throw new Error(
            'Missing <cap> <rev-slug>. Usage: groundwork capability accept <cap> <rev-slug> [--note "<decision-note>"] [--dry-run] [--workspace <ws>] [--project <id>] [--json]',
          );
        }
        const targets = resolveSpacesFromArgs(args);
        const { spaceDir, cap } = findCapabilityAcrossTargets(targets, capArg);
        const note = getFlag(args, "--note");
        const pr = getFlag(args, "--pr");
        const decidedBy = resolveCapabilityAuthor(args, spaceDir, "reviewer");
        const dryRun = hasFlag(args, "--dry-run");
        const res = acceptCapabilityRevision({
          spaceDir,
          capSlug: cap.slug,
          revSlug,
          decidedBy,
          ...(note ? { note } : {}),
          ...(pr ? { pr } : {}),
          dryRun,
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            `${res.dry_run ? "[dry-run] " : ""}Accepted revision '${res.revision_id}' as rev ${res.seq} on ${res.capability_id} (archived previous root as '${res.archived_root_rev_id}', ${res.diff.summary.total_changes} semantic change(s)).`,
          );
        }
        return;
      }

      if (sub === "reject") {
        const capArg = pos[2];
        const revSlug = pos[3];
        const note = getFlag(args, "--note");
        if (!capArg || !revSlug || !note) {
          throw new Error(
            'Missing required arguments. Usage: groundwork capability reject <cap> <rev-slug> --note "<rationale>" [--dry-run] [--workspace <ws>] [--project <id>] [--json]',
          );
        }
        const targets = resolveSpacesFromArgs(args);
        const { spaceDir, cap } = findCapabilityAcrossTargets(targets, capArg);
        const decidedBy = resolveCapabilityAuthor(args, spaceDir, "reviewer");
        const dryRun = hasFlag(args, "--dry-run");
        const res = rejectCapabilityRevision({
          spaceDir,
          capSlug: cap.slug,
          revSlug,
          decidedBy,
          note,
          dryRun,
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            `${res.dry_run ? "[dry-run] " : ""}Rejected revision '${res.revision_id}' on ${res.capability_id} (note: ${res.meta.decision_note}).`,
          );
        }
        return;
      }

      if (sub === "next") {
        const capArg = pos[2];
        if (!capArg) {
          throw new Error("Missing <id-or-slug>. Usage: groundwork capability next <id-or-slug> [--workspace <ws>] [--project <id>] [--json]");
        }
        const targets = resolveSpacesFromArgs(args);
        let found: { projectId?: string; space: ReturnType<typeof loadSpace>; cap: ReturnType<typeof loadSpace>["capabilities"][number] } | undefined;
        for (const { projectId, space } of targets) {
          const cap = space.capabilities.find(
            (c) => c.id === capArg || c.id === `capability:${capArg}` || c.slug === capArg,
          );
          if (cap) {
            found = { projectId, space, cap };
            break;
          }
        }
        if (!found) {
          const available = targets.flatMap((t) => t.space.capabilities.map((c) => c.id)).join(", ");
          throw new Error(
            `Capability not found: ${capArg}.${available ? ` Available: ${available}` : " No capabilities exist in this workspace."}`,
          );
        }
        const readiness = computeChangeReadiness(found.space, found.cap);
        const ready = readiness.filter((r) => r.status === "ready");
        const blocked = readiness.filter((r) => r.status === "blocked");
        const draft = readiness.filter((r) => r.status === "draft");
        if (asJson) {
          console.log(
            JSON.stringify(
              {
                ...(found.projectId ? { project_id: found.projectId } : {}),
                capability_id: found.cap.id,
                slug: found.cap.slug,
                disposition: found.cap.manifest.approach.disposition,
                posture: found.cap.manifest.posture,
                ready,
                blocked,
                draft,
              },
              null,
              2,
            ),
          );
          return;
        }
        console.log(
          `Capability ${found.cap.id} [${found.cap.manifest.approach.disposition}/${found.cap.manifest.posture}] — Changes (${readiness.length} total):`,
        );
        console.log(`  Ready (${ready.length}):`);
        for (const r of ready) {
          console.log(
            `    ✓ ${r.change_id} [${r.target}${r.repo ? ` · ${r.repo}` : ""}${r.milestone ? ` · ${r.milestone}` : ""}] — ${r.title}`,
          );
        }
        console.log(`  Blocked (${blocked.length}):`);
        for (const b of blocked) {
          console.log(
            `    ✗ ${b.change_id} [${b.target}${b.repo ? ` · ${b.repo}` : ""}] — ${b.title}`,
          );
          for (const bl of b.blockers) {
            console.log(`        (${bl.kind}) ${bl.message}`);
          }
        }
        if (draft.length > 0) {
          console.log(`  Draft (${draft.length}):`);
          for (const d of draft) {
            console.log(`    ○ ${d.change_id} [${d.target}] — ${d.title}`);
          }
        }
        return;
      }
    }

    if (cmd === "initiative") {
      const sub = pos[1];
      if (!assertSubcommand("initiative", sub, ["list"])) {
        return;
      }
      const targets = resolveSpacesFromArgs(args);
      const rows = targets.flatMap(({ projectId, space }) =>
        space.initiatives.map((init) => {
          const report = evaluateInitiative(space, init);
          return {
            ...(projectId ? { project_id: projectId } : {}),
            space_id: space.config.id,
            id: init.id,
            slug: init.slug,
            title: init.manifest.title,
            ...(init.manifest.posture ? { posture: init.manifest.posture } : {}),
            passed: report.passed,
            errors: report.errors.length,
            warnings: report.warnings.length,
            rollup: report.rollup,
          };
        }),
      );
      if (asJson) {
        console.log(JSON.stringify(rows, null, 2));
        return;
      }
      if (rows.length === 0) {
        console.log("No initiatives found.");
        return;
      }
      console.log(`Initiatives (${rows.length}):`);
      for (const r of rows) {
        const projPrefix = r.project_id ? `[${r.project_id}] ` : "";
        const status = r.passed ? "PASS" : `FAIL(${r.errors}e)`;
        console.log(
          `  - ${projPrefix}${r.id} ${status} — ${r.title} (${r.rollup.total_capabilities} capabilities · ${r.rollup.ready_changes} ready, ${r.rollup.blocked_changes} blocked changes)`,
        );
      }
      return;
    }

    if (cmd === "design") {
      const sub = pos[1];
      if (!assertSubcommand("design", sub, ["brief"])) {
        return;
      }
      const planIdArg = pos[2];
      if (!planIdArg) throw new Error("Missing <plan-id>. Usage: groundwork design brief <plan-id> --workspace <ws>");
      const planId = planIdArg.startsWith("plan:") ? planIdArg : `plan:${planIdArg}`;
      const { space } = resolveSpaceFromArgs(args);
      const plan = space.plans.find((p) => p.id === planId);
      if (!plan) {
        const available = space.plans.map((p) => p.id).join(", ");
        throw new Error(`Plan not found: ${planId}.${available ? ` Available plans: ${available}` : ""}`);
      }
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
      const sub = pos[1];
      if (!assertSubcommand("schema", sub, ["export", "docs"])) {
        return;
      }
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
    }

    if (cmd === "external") {
      const sub = pos[1];
      if (!assertSubcommand("external", sub, ["classify", "set", "promote"])) {
        return;
      }
      const { spaceDir } = resolveSpaceFromArgs(args);

      if (sub === "classify") {
        const apply = hasFlag(args, "--apply") || hasFlag(args, "--write");
        const force = hasFlag(args, "--force");
        const res = classifySpaceExternals(spaceDir, { apply, force });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            `${apply ? "Applied" : "[DRY RUN]"} deterministic vendor classification: ` +
              `${res.matched.length} matched 3rd-party vendors, ${res.already_classified.length} already classified, ${res.needs_llm.length} remaining for LLM triage.`,
          );
          if (res.matched.length > 0) {
            console.log("\nMatched third-party vendors:");
            for (const m of res.matched) {
              console.log(`  - ${m.id} (${m.name}) -> third_party [${m.vendor}]${m.applied ? " ✓" : ""}`);
            }
          }
          if (res.needs_llm.length > 0) {
            console.log("\nRemaining for LLM / org-chart classification:");
            for (const item of res.needs_llm) {
              const callerNote = item.callers.length > 0 ? ` (callers: ${item.callers.slice(0, 3).join(", ")}${item.callers.length > 3 ? ` +${item.callers.length - 3}` : ""})` : "";
              console.log(`  - ${item.id} (${item.name})${callerNote}`);
              console.log(`      ${item.summary}`);
            }
          }
          if (!apply && res.matched.length > 0) {
            console.log("\nRun with --apply to write matched third_party classifications to externals/*/external.yaml.");
          }
        }
        return;
      }

      if (sub === "set") {
        const target = pos[2];
        const boundary = getFlag(args, "--boundary") as "third_party" | "internal_unmapped" | "unclassified" | undefined;
        if (!target || !boundary || !["third_party", "internal_unmapped", "unclassified"].includes(boundary)) {
          throw new Error(
            "Usage: groundwork external set <external-id> --boundary third_party|internal_unmapped|unclassified [--vendor <name>] [--access scan_gap|no_access|out_of_scope] [--note <text>] --workspace <ws>",
          );
        }
        const access = getFlag(args, "--access") as "scan_gap" | "no_access" | "out_of_scope" | undefined;
        if (access && !["scan_gap", "no_access", "out_of_scope"].includes(access)) {
          throw new Error(`Invalid --access '${access}'. Expected scan_gap, no_access, or out_of_scope.`);
        }
        const role = getFlag(args, "--role") as "business" | "infrastructure" | undefined;
        if (role && !["business", "infrastructure"].includes(role)) {
          throw new Error(`Invalid --role '${role}'. Expected business or infrastructure.`);
        }
        const res = updateExternalClassification(spaceDir, target, {
          boundary,
          vendor: getFlag(args, "--vendor"),
          role,
          access,
          access_note: getFlag(args, "--note"),
          organisation: getFlag(args, "--org"),
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`Updated ${res.file} -> boundary=${boundary}${res.external.vendor ? ` vendor=${res.external.vendor}` : ""}${res.external.access ? ` access=${res.external.access}` : ""}`);
        }
        return;
      }

      if (sub === "promote") {
        const target = pos[2];
        if (!target) {
          throw new Error(
            "Usage: groundwork external promote <external-id> --domain <domain-id> [--slug <new-slug>] [--dry-run] --workspace <ws>",
          );
        }
        const res = promoteExternalToSystem(spaceDir, target, {
          domain: getFlag(args, "--domain"),
          targetSlug: getFlag(args, "--slug"),
          name: getFlag(args, "--name"),
          dryRun: hasFlag(args, "--dry-run"),
        });
        if (asJson) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            `${res.dry_run ? "[DRY RUN] " : ""}Promoted ${res.from_id} -> ${res.to_id}` +
              `${res.domain ? ` (${res.domain})` : ""} [mapped: false]: ` +
              `${res.references_rewritten} refs rewritten across ${res.files_updated.length} files` +
              `${res.contracts_migrated ? ", contracts.yaml migrated" : ""}`,
          );
        }
        return;
      }
    }

    if (cmd === "id") {
      const sub = pos[1];
      if (!assertSubcommand("id", sub, ["move"])) {
        return;
      }
      const oldId = pos[2];
      const newId = pos[3];
      if (!oldId || !newId) throw new Error("Usage: groundwork id move <old-id> <new-id> --workspace <ws> [--dry-run]");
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

    const suggestion = suggestCommand(cmd, TOP_LEVEL_COMMANDS);
    console.error(`Unknown command: '${cmd}'.${suggestion ? ` Did you mean '${suggestion}'?` : ""}`);
    console.error(`Run 'groundwork help' for all commands, or 'groundwork help concepts' to learn how GroundWork works.`);
    process.exit(1);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    if (cmd && (TOP_LEVEL_COMMANDS as readonly string[]).includes(cmd)) {
      console.error(`Hint: run 'groundwork help ${cmd}' for usage and examples.`);
    }
    process.exit(1);
  }
}

main();
