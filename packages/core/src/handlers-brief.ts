import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { isConfiguredApiClient, isDeclarationOnlyOutbound } from "@groundwork/schema";
import type {
  ContractsFile,
  EndpointDef,
  HandlerDef,
  HandlerStep,
  HandlersFile,
  ProcedureDef,
  ScreenDef,
  ScreensFile,
} from "@groundwork/schema";
import type { LoadedComponent, LoadedSystem, SpaceModel } from "./model.js";
import type { SpaceIndex } from "./index-builder.js";
import {
  buildTargetEndpointMap,
  buildTopicMessageMap,
  findTriggerSymbol,
  identifySharedProcedures,
  synthesizeHandlerLogic,
  type SynthesisContext,
} from "./call-graph-synthesis.js";
import {
  buildComponentBindings,
  type ComponentBindingTable,
} from "./binding.js";
import {
  matchesTriagePattern,
  normalizePathForMatch,
} from "./completeness.js";
import { resolveComponentEvidence } from "./orientation.js";
import {
  humanizeIdentifier,
  humanizeScreenName,
  synthesizeEndpointSummary,
  synthesizeJobSummary,
  synthesizeSubscriptionSummary,
} from "./plain-english.js";
import { buildStepGraph } from "./step-graph.js";

export type TriggerKind = "http" | "websocket" | "subscription" | "job" | "interaction" | "screen";

export interface TriggerItem {
  readonly id: string;
  readonly kind: TriggerKind;
  readonly label: string;
  readonly group: string;
  readonly handled: boolean;
  readonly handler_id?: string;
  readonly triaged: boolean;
  readonly file?: string;
  readonly lines?: readonly [number, number];
  readonly symbol?: string;
}

export interface UnmodeledScannedTrigger {
  readonly reason: string;
  readonly extractor: string;
  readonly surface_key: string;
  readonly surface_id: string;
  readonly kind: string;
  readonly file: string;
  readonly lines?: readonly [number, number];
  readonly symbol?: string;
  readonly method?: string;
  readonly path?: string;
  readonly summary?: string;
  readonly cron?: string;
  readonly every?: string;
}

export interface ComponentHandlersCheck {
  readonly component_id: string;
  readonly system_id: string;
  readonly component_kind: string;
  readonly depth: string;
  readonly total_triggers: number;
  readonly handled_triggers: number;
  readonly triaged_triggers: number;
  readonly missing_triggers: number;
  readonly coverage_pct: number;
  readonly triggers: readonly TriggerItem[];
  readonly unmodeled_scanned_triggers: readonly UnmodeledScannedTrigger[];
}

export interface HandlerBriefGroup {
  readonly group: string;
  readonly suggested_file: string;
  readonly total: number;
  readonly handled: number;
  readonly missing: number;
  readonly triggers: readonly TriggerItem[];
}

export interface HandlersBrief {
  readonly component_id: string;
  readonly system_id: string;
  readonly depth: string;
  readonly coverage_pct: number;
  readonly total_triggers: number;
  readonly handled_triggers: number;
  readonly missing_triggers: number;
  readonly groups: readonly HandlerBriefGroup[];
  readonly unmodeled_scanned_triggers: readonly UnmodeledScannedTrigger[];
  readonly known_stores: readonly { readonly id: string; readonly tables: readonly string[] }[];
  readonly known_topics: readonly { readonly id: string; readonly messages: readonly string[] }[];
  readonly scanned_outbound_calls: readonly { readonly method: string; readonly path: string; readonly file: string; readonly usage_count?: number }[];
}

function deriveGroupFromPath(rawPath: string | undefined, fallback: string): string {
  if (!rawPath) return fallback;
  const segs = rawPath
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^v\d+$/i.test(s) && s !== "api");
  const first = segs[0]?.replace(/^\{|\}$/g, "").toLowerCase();
  if (!first) return fallback;
  return first.replace(/[^a-z0-9-]/g, "-") || fallback;
}

export function evaluateComponentHandlers(
  model: SpaceModel,
  sys: LoadedSystem,
  comp: LoadedComponent,
  bindingTable?: ComponentBindingTable,
): ComponentHandlersCheck {
  const table =
    bindingTable ??
    buildComponentBindings(model, sys, comp, buildStepGraph(model), new Map());
  const resolved = table.evidence;
  const handlerByOn = new Map(comp.handlers.handlers.map((h) => [h.on, h]));
  const triageRules = comp.component.triage ?? [];
  const isTriaged = (candidates: readonly (string | undefined)[]): boolean =>
    triageRules.some(
      (r) =>
        r.disposition !== "deferred" &&
        candidates.some((c) => Boolean(c) && matchesTriagePattern(c!, r.surface)),
    );

  // Index scanned surfaces by normalized route key & surface_id for file/line/symbol enrichment
  const scannedByRoute = new Map<string, (typeof resolved.surfaces)[number]>();
  const scannedById = new Map<string, (typeof resolved.surfaces)[number]>();
  for (const s of table.entries.map((entry) => entry.primary_occurrence)) {
    if (!scannedById.has(s.surface_id)) scannedById.set(s.surface_id, s);
    if (s.kind === "route") {
      const method = String(s.details?.method ?? "ANY").toUpperCase();
      const rPath = typeof s.details?.path === "string" ? s.details.path : undefined;
      if (rPath) {
        const key = `${method} ${normalizePathForMatch(rPath)}`;
        // Prefer source_heuristic for file/line/symbol anchors
        const prev = scannedByRoute.get(key);
        if (!prev || (prev.denominator !== "source_heuristic" && s.denominator === "source_heuristic")) {
          scannedByRoute.set(key, s);
        }
      }
    }
  }

  const triggers: TriggerItem[] = [];

  for (const iface of comp.contracts.interfaces ?? []) {
    const kind: TriggerKind = iface.kind === "websocket" ? "websocket" : "http";
    for (const ep of iface.entries) {
      const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
      const method = (ep.method ?? (kind === "websocket" ? "WS" : "ANY")).toUpperCase();
      const synthRoute = ep.method && fullPath ? `route:${method}:${fullPath}` : undefined;
      const normKey = fullPath ? `${method} ${normalizePathForMatch(fullPath)}` : undefined;

      const scanned = (ep.surface ? scannedById.get(ep.surface) : undefined) ?? (normKey ? scannedByRoute.get(normKey) : undefined);
      const handler = handlerByOn.get(ep.id);
      const handled = Boolean(handler && !isStubOrEmptyHandler(handler));
      const triaged = !handled && isTriaged([ep.surface, synthRoute, ep.id]);

      triggers.push({
        id: ep.id,
        kind,
        label: fullPath ? `${method} ${fullPath}` : ep.id,
        group: kind === "websocket" ? "realtime" : deriveGroupFromPath(fullPath, iface.id),
        handled,
        ...(handler ? { handler_id: handler.id } : {}),
        triaged,
        ...(scanned ? { file: scanned.file, lines: scanned.lines, symbol: scanned.symbol } : {}),
      });
    }
  }

  for (const sub of comp.contracts.subscriptions ?? []) {
    const scanned = sub.surface ? scannedById.get(sub.surface) : undefined;
    const handler = handlerByOn.get(sub.id);
    const handled = Boolean(handler && !isStubOrEmptyHandler(handler));
    const triaged = !handled && isTriaged([sub.surface, sub.id]);
    triggers.push({
      id: sub.id,
      kind: "subscription",
      label: `SUB ${sub.message}`,
      group: "subscriptions",
      handled,
      ...(handler ? { handler_id: handler.id } : {}),
      triaged,
      ...(scanned ? { file: scanned.file, lines: scanned.lines, symbol: scanned.symbol } : {}),
    });
  }

  for (const job of comp.contracts.jobs ?? []) {
    const scanned = job.surface ? scannedById.get(job.surface) : undefined;
    const handler = handlerByOn.get(job.id);
    const handled = Boolean(handler && !isStubOrEmptyHandler(handler));
    const triaged = !handled && isTriaged([job.surface, job.id]);
    triggers.push({
      id: job.id,
      kind: "job",
      label: `JOB ${job.cron ?? job.every ?? job.trigger ?? job.id}`,
      group: "jobs",
      handled,
      ...(handler ? { handler_id: handler.id } : {}),
      triaged,
      ...(scanned ? { file: scanned.file, lines: scanned.lines, symbol: scanned.symbol } : {}),
    });
  }

  for (const inter of comp.contracts.interactions ?? []) {
    const handler = handlerByOn.get(inter.id);
    const handled = Boolean(handler && !isStubOrEmptyHandler(handler));
    const triaged = !handled && isTriaged([inter.id]);
    triggers.push({
      id: inter.id,
      kind: "interaction",
      label: `${inter.action} (${inter.on})`,
      group: "interactions",
      handled,
      ...(handler ? { handler_id: handler.id } : {}),
      triaged,
    });
  }

  for (const scr of comp.screens.screens ?? []) {
    const scanned =
      (scr.surface ? scannedById.get(scr.surface) : undefined) ??
      (scr.route ? scannedById.get(`screen:${scr.route}`) : undefined);
    const handler = handlerByOn.get(scr.id);
    const handled = Boolean(handler && !isStubOrEmptyHandler(handler));
    const triaged = !handled && isTriaged([scr.surface, scr.route ? `screen:${scr.route}` : undefined, scr.id]);
    triggers.push({
      id: scr.id,
      kind: "screen",
      label: `SCREEN ${scr.route ?? scr.name ?? scr.id}`,
      group: deriveGroupFromPath(scr.route, "screens"),
      handled,
      ...(handler ? { handler_id: handler.id } : {}),
      triaged,
      ...(scanned ? { file: scanned.file, lines: scanned.lines, symbol: scanned.symbol } : {}),
    });
  }

  // Derive unmodeled scanned triggers directly from ComponentBindingTable (single source of truth)
  const TRIGGER_KINDS = new Set(["route", "ws_channel", "subscription", "job", "screen"]);
  const unmodeled_scanned_triggers: UnmodeledScannedTrigger[] = [];
  for (const entry of table.entries) {
    if (entry.status !== "unaccounted") continue;
    if (!TRIGGER_KINDS.has(entry.kind)) continue;
    const primary = entry.primary_occurrence;
    const declarative = entry.occurrences.find((o) => o.denominator === "declarative_spec");
    const summaryRaw =
      (typeof declarative?.details?.summary === "string" && declarative.details.summary.trim()) ||
      (typeof primary.details?.summary === "string" && primary.details.summary.trim()) ||
      undefined;
    const method =
      entry.kind === "route"
        ? String(primary.details?.method ?? declarative?.details?.method ?? "ANY").toUpperCase()
        : undefined;
    const rawPath =
      entry.kind === "route"
        ? (typeof primary.details?.path === "string"
            ? primary.details.path
            : typeof declarative?.details?.path === "string"
              ? declarative.details.path
              : undefined)
        : entry.kind === "ws_channel"
          ? entry.surface_key.replace(/^ws:/, "")
          : entry.kind === "screen"
            ? (typeof primary.details?.route === "string"
                ? primary.details.route
                : entry.surface_key.replace(/^screen:/, ""))
            : undefined;

    const cronRaw = typeof primary.details?.cron === "string" ? primary.details.cron : undefined;
    const everyRaw = typeof primary.details?.every === "string" ? primary.details.every : undefined;

    unmodeled_scanned_triggers.push({
      reason: `Unmodelled ${primary.kind} observed by ${primary.extractor} in package ${primary.package_root} (${primary.denominator}).`,
      extractor: primary.extractor,
      surface_key: entry.surface_key,
      surface_id: primary.surface_id,
      kind: entry.kind,
      file: primary.file,
      ...(primary.lines ? { lines: primary.lines } : {}),
      ...(primary.symbol ? { symbol: primary.symbol } : {}),
      ...(method ? { method } : {}),
      ...(rawPath ? { path: rawPath } : {}),
      ...(summaryRaw ? { summary: summaryRaw } : {}),
      ...(cronRaw ? { cron: cronRaw } : {}),
      ...(everyRaw ? { every: everyRaw } : {}),
    });
  }

  const activeDeclared = triggers.filter((t) => !t.triaged);
  const handledCount = activeDeclared.filter((t) => t.handled).length;
  const triagedCount = triggers.filter((t) => t.triaged).length;
  const activeTotal = activeDeclared.length + unmodeled_scanned_triggers.length;
  const missingCount = activeTotal - handledCount;

  return {
    component_id: comp.id,
    system_id: sys.id,
    component_kind: comp.component.kind,
    depth: comp.component.depth ?? "full",
    total_triggers: triggers.length + unmodeled_scanned_triggers.length,
    handled_triggers: handledCount,
    triaged_triggers: triagedCount,
    missing_triggers: missingCount,
    coverage_pct: activeTotal === 0 ? 100 : Math.round((handledCount / activeTotal) * 100),
    triggers,
    unmodeled_scanned_triggers,
  };
}

export function buildHandlersBrief(
  model: SpaceModel,
  _index: SpaceIndex,
  componentId: string,
): HandlersBrief | null {
  for (const sys of model.systems) {
    const comp = sys.components.find((c) => c.id === componentId);
    if (!comp) continue;

    const check = evaluateComponentHandlers(model, sys, comp);
    const resolved = resolveComponentEvidence(model, sys, comp);

    const byGroup = new Map<string, TriggerItem[]>();
    for (const t of check.triggers) {
      const arr = byGroup.get(t.group) ?? [];
      arr.push(t);
      byGroup.set(t.group, arr);
    }

    const groups: HandlerBriefGroup[] = [...byGroup.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([group, items]) => {
        const active = items.filter((t) => !t.triaged);
        const handled = active.filter((t) => t.handled).length;
        return {
          group,
          suggested_file: `handlers/${group}.yaml`,
          total: items.length,
          handled,
          missing: active.length - handled,
          triggers: items,
        };
      });

    const known_stores = sys.stores.map((st) => ({
      id: st.id,
      tables: (st.records ?? []).map((r) => r.id),
    }));

    const known_topics = sys.topics.map((top) => ({
      id: top.id,
      messages: (top.messages ?? []).map((m) => m.id),
    }));

    const scanned_outbound_calls: Array<{ method: string; path: string; file: string; usage_count?: number }> = [];
    for (const s of resolved.surfaces) {
      if (s.kind !== "outbound_call") continue;
      const d = (s.details ?? {}) as Record<string, unknown>;
      if (d.dynamic === true) continue;
      if (isConfiguredApiClient(s) || isDeclarationOnlyOutbound(s)) continue;
      const method = String(d.method ?? "ANY").toUpperCase();
      const p = typeof d.path === "string" ? d.path : undefined;
      if (!p) continue;
      scanned_outbound_calls.push({
        method,
        path: p,
        file: s.file,
        ...(typeof d.usage_count === "number" ? { usage_count: d.usage_count } : {}),
      });
    }

    return {
      component_id: comp.id,
      system_id: sys.id,
      depth: check.depth,
      coverage_pct: check.coverage_pct,
      total_triggers: check.total_triggers,
      handled_triggers: check.handled_triggers,
      missing_triggers: check.missing_triggers,
      groups,
      unmodeled_scanned_triggers: check.unmodeled_scanned_triggers,
      known_stores,
      known_topics,
      scanned_outbound_calls,
    };
  }
  return null;
}

export type ScaffoldSkipReason =
  | "no_call_graph"
  | "trigger_symbol_not_found"
  | "empty_synthesized_steps";

export interface ScaffoldSkippedTrigger {
  readonly trigger_id: string;
  readonly label: string;
  readonly reason: ScaffoldSkipReason;
  readonly file?: string;
  readonly lines?: readonly [number, number];
  readonly symbol?: string;
}

export interface ScaffoldHandlersResult {
  readonly component_id: string;
  readonly written: boolean;
  readonly trigger_additions: readonly UnmodeledScannedTrigger[];
  readonly promoted_contracts: number;
  readonly promoted_screens: number;
  readonly created_count: number;
  readonly skipped_untraced: readonly ScaffoldSkippedTrigger[];
  readonly files: readonly {
    readonly file: string;
    readonly handlers_added: readonly string[];
  }[];
}

function slugifyId(raw: string, fallback = "trigger"): string {
  const s = raw
    .replace(/\{[^}]*\}/g, (m) => m.replace(/[^a-z0-9]+/gi, "-"))
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return s || fallback;
}

function uniqueSlug(base: string, used: Set<string>): string {
  let candidate = base;
  let i = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${i}`;
    i++;
  }
  used.add(candidate);
  return candidate;
}

function buildCiteBase(
  file: string,
  resolved: ReturnType<typeof resolveComponentEvidence>,
  compSlug: string,
): string {
  return `${resolved.home_repo ?? compSlug}:${file}`;
}

/**
 * Deterministically promotes unmodeled scanned triggers into `contracts.yaml` / `screens.yaml`
 * and scaffolds missing handlers into `handlers/<group>.yaml` (merge-only:
 * never overwrites or renames existing contracts, screens, handlers, or step IDs).
 */
/**
 * Detects mechanical 1-2 step placeholder stub handlers (e.g. `execute` + `respond`
 * generated before call-graph synthesis existed) that carry no real execution logic.
 */
export function isPlaceholderStubSteps(steps: readonly HandlerStep[] | undefined): boolean {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 2) return false;
  let hasMechanicalExecute = false;
  for (const raw of steps) {
    const s = raw as unknown as Record<string, unknown>;
    // Any real effect, control flow, or sub-procedure call means this is NOT a stub
    if (
      s.call ||
      s.read ||
      s.write ||
      s.publish ||
      s.run ||
      s.if ||
      s.each ||
      s.try ||
      s.parallel ||
      s.transaction ||
      s.navigate ||
      s.validate
    ) {
      return false;
    }
    const id = typeof s.id === "string" ? s.id.toLowerCase() : "";
    const idLeaf = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
    const kind = typeof s.kind === "string" ? s.kind.toLowerCase() : "";
    const label = String(s.label ?? s.say ?? s.does ?? "").trim();
    const hasCite = Boolean(s.cite || (Array.isArray(s.cites) && s.cites.length > 0));
    const isExecStub =
      idLeaf === "execute" ||
      idLeaf === "process" ||
      idLeaf === "process-request" ||
      idLeaf === "handle" ||
      idLeaf === "handle-request" ||
      (!hasCite &&
        (idLeaf === "load-view-data" ||
          idLeaf === "render-screen" ||
          idLeaf === "parse-event" ||
          idLeaf === "process-event")) ||
      /^Execute\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS)\b/i.test(label) ||
      /^Handles?\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS)\b/i.test(label) ||
      (steps.length === 1 && !hasCite && s.return === undefined);
    const isRespondStub =
      idLeaf === "respond" ||
      kind === "respond" ||
      (s.return !== undefined && !hasCite && !s.call && !s.read && !s.write);
    if (isExecStub) {
      hasMechanicalExecute = true;
    } else if (!isRespondStub) {
      return false;
    }
  }
  return hasMechanicalExecute;
}

function hasEmptyControlFlowBranch(steps: readonly HandlerStep[] | undefined): boolean {
  if (!Array.isArray(steps)) return false;
  for (const s of steps) {
    if (s.if !== undefined && (!Array.isArray(s.then) || s.then.length === 0)) return true;
    if (s.each !== undefined && (!Array.isArray(s.steps) || s.steps.length === 0)) return true;
    if (s.try !== undefined && (!Array.isArray(s.try) || s.try.length === 0)) return true;
    if (s.parallel !== undefined && (!Array.isArray(s.parallel) || s.parallel.length === 0 || s.parallel.some((l: { steps?: readonly HandlerStep[] }) => !Array.isArray(l.steps) || l.steps.length === 0))) return true;
    if (hasEmptyControlFlowBranch(s.then) || hasEmptyControlFlowBranch(s.else) || hasEmptyControlFlowBranch(s.steps) || hasEmptyControlFlowBranch(s.try) || hasEmptyControlFlowBranch(s.catch) || hasEmptyControlFlowBranch(s.finally)) return true;
    if (Array.isArray(s.parallel) && s.parallel.some((l: { steps?: readonly HandlerStep[] }) => hasEmptyControlFlowBranch(l.steps))) return true;
  }
  return false;
}

function sanitizeEmptyControlFlowSteps(steps: readonly HandlerStep[] | undefined): HandlerStep[] {
  if (!Array.isArray(steps)) return [];
  const out: HandlerStep[] = [];
  for (const s of steps) {
    if (s.try !== undefined) {
      const trySteps = sanitizeEmptyControlFlowSteps(s.try);
      const catchSteps = s.catch ? sanitizeEmptyControlFlowSteps(s.catch) : [];
      const finSteps = s.finally ? sanitizeEmptyControlFlowSteps(s.finally) : [];
      if (trySteps.length > 0) {
        const { catch: _c, finally: _f, ...rest } = s;
        out.push({
          ...rest,
          try: trySteps,
          ...(catchSteps.length > 0 ? { catch: catchSteps } : {}),
          ...(finSteps.length > 0 ? { finally: finSteps } : {}),
        });
      } else if (catchSteps.length > 0 || finSteps.length > 0) {
        out.push(...catchSteps, ...finSteps);
      }
      continue;
    }
    if (s.if !== undefined) {
      const thenSteps = sanitizeEmptyControlFlowSteps(s.then);
      const elseSteps = s.else ? sanitizeEmptyControlFlowSteps(s.else) : [];
      if (thenSteps.length > 0) {
        const { else: _e, ...rest } = s;
        out.push({
          ...rest,
          then: thenSteps,
          ...(elseSteps.length > 0 ? { else: elseSteps } : {}),
        });
      } else if (elseSteps.length > 0) {
        const { else: _e, ...rest } = s;
        out.push({ ...rest, if: `!(${s.if})`, then: elseSteps });
      }
      continue;
    }
    if (s.each !== undefined) {
      const bodySteps = sanitizeEmptyControlFlowSteps(s.steps);
      if (bodySteps.length > 0) out.push({ ...s, steps: bodySteps });
      continue;
    }
    if (s.transaction !== undefined && Array.isArray(s.steps)) {
      const txSteps = sanitizeEmptyControlFlowSteps(s.steps);
      if (txSteps.length > 0) out.push({ ...s, steps: txSteps });
      continue;
    }
    if (s.parallel !== undefined) {
      const lanes = s.parallel
        .map((l: { lane: string; steps?: readonly HandlerStep[] }) => ({ ...l, steps: sanitizeEmptyControlFlowSteps(l.steps) }))
        .filter((l: { steps: HandlerStep[] }) => l.steps.length > 0);
      if (lanes.length > 0) out.push({ ...s, parallel: lanes });
      continue;
    }
    out.push(s);
  }
  return out;
}

function countUnresolvedCallSteps(steps: readonly HandlerStep[] | undefined): number {
  if (!Array.isArray(steps)) return 0;
  let count = 0;
  for (const s of steps) {
    if (!s || typeof s !== "object") continue;
    if ("unresolved_call" in s && s.unresolved_call) count++;
    if ("then" in s && Array.isArray(s.then)) count += countUnresolvedCallSteps(s.then);
    if ("else" in s && Array.isArray(s.else)) count += countUnresolvedCallSteps(s.else);
    if ("steps" in s && Array.isArray(s.steps)) count += countUnresolvedCallSteps(s.steps);
    if ("parallel" in s && Array.isArray(s.parallel)) {
      for (const lane of s.parallel) {
        count += countUnresolvedCallSteps(lane.steps);
      }
    }
  }
  return count;
}

/**
 * Returns true when a handler carries no real traced execution logic
 * (explicit `status: "scaffold"`, 0 steps, mechanical 1-2 step execute/respond stubs,
 * or a synthesized `status: "traced"` handler with an empty control-flow branch).
 */
export function isStubOrEmptyHandler(
  handler: Pick<HandlerDef, "status" | "steps"> | null | undefined,
): boolean {
  if (!handler) return true;
  if (handler.status === "scaffold") return true;
  if (!Array.isArray(handler.steps) || handler.steps.length === 0) return true;
  if (handler.status === "traced" && hasEmptyControlFlowBranch(handler.steps)) return true;
  return isPlaceholderStubSteps(handler.steps);
}

function synthesizeScreenSteps(
  t: { id: string; label: string; file?: string; lines?: readonly [number, number] },
  comp: LoadedComponent,
  resolved: ReturnType<typeof resolveComponentEvidence>,
): HandlerStep[] {
  const screenSlug = t.id.includes("/") ? t.id.slice(t.id.lastIndexOf("/") + 1) : t.id;
  const modeledScreen = (comp.screens.screens ?? []).find(
    (s) => s.id === screenSlug || `screen:${comp.slug}/${s.id}` === t.id,
  );
  const routeFromLabel = t.label.replace(/^SCREEN\s+/i, "").trim();
  const targetRoute = modeledScreen?.route ?? routeFromLabel;
  const targetSurface = modeledScreen?.surface ?? (targetRoute ? `screen:${targetRoute}` : undefined);

  const blueprints = resolved?.evidence?.screens?.screens ?? [];
  const bp = blueprints.find(
    (b) =>
      (targetSurface && b.surface_id === targetSurface) ||
      (targetRoute && b.route === targetRoute) ||
      (t.file && b.file === t.file),
  );

  const steps: HandlerStep[] = [];

  if (bp) {
    const pageCite = `${buildCiteBase(bp.file, resolved, comp.slug)}#L1`;
    const childNames = (bp.child_components ?? [])
      .map((c) => c.name)
      .filter((n) => n && !/^(Paper|Box|Grid|Stack|Container|Typography|Skeleton|Divider|Icon|Fragment|Suspense)$/i.test(n));
    const uniqueChildren = [...new Set(childNames)].slice(0, 6);
    const renderMode = bp.rendering && bp.rendering !== "unknown" ? `${bp.rendering} ` : "";
    const titleLabel = bp.title || modeledScreen?.name || bp.route;
    const withClause = uniqueChildren.length > 0 ? ` using ${uniqueChildren.join(", ")}` : "";
    steps.push({
      id: "render-screen",
      say: `Render ${titleLabel} (${renderMode}${bp.framework} route ${bp.route})${withClause}`,
      cites: [pageCite],
    });

    const seenApi = new Set<string>();
    for (const api of bp.api_calls ?? []) {
      const key = `${api.method ?? "GET"} ${api.path}`;
      if (seenApi.has(key)) continue;
      seenApi.add(key);
      const citeFile = api.file || bp.file;
      const cite = `${buildCiteBase(citeFile, resolved, comp.slug)}#L${api.line ?? 1}`;
      steps.push({
        id: `fetch-${steps.length}`,
        say: `Call ${key}`,
        cites: [cite],
      });
      if (seenApi.size >= 8) break;
    }

    const seenNav = new Set<string>();
    for (const nav of bp.nav_links ?? []) {
      if (!nav.target_route || seenNav.has(nav.target_route)) continue;
      seenNav.add(nav.target_route);
      const citeFile = nav.file || bp.file;
      const cite = `${buildCiteBase(citeFile, resolved, comp.slug)}#L${nav.line ?? 1}`;
      steps.push({
        id: `nav-${steps.length}`,
        say: `Navigate to ${nav.target_route} via ${nav.via}`,
        cites: [cite],
      });
      if (seenNav.size >= 6) break;
    }
    return steps;
  }

  if (modeledScreen && (modeledScreen.cites?.length || t.file)) {
    const cite =
      modeledScreen.cites?.[0] ??
      (t.file ? `${buildCiteBase(t.file, resolved, comp.slug)}${t.lines ? `#L${t.lines[0]}` : ""}` : undefined);
    steps.push({
      id: "render-screen",
      say: `Render ${modeledScreen.name || modeledScreen.id} screen (${modeledScreen.route || targetRoute || "/"})`,
      ...(cite ? { cites: [cite] } : {}),
    });
  }

  return steps;
}

export function scaffoldComponentHandlers(
  model: SpaceModel,
  componentId: string,
  opts: { write?: boolean } = {},
): ScaffoldHandlersResult | null {
  for (const sys of model.systems) {
    const comp = sys.components.find((c) => c.id === componentId);
    if (!comp) continue;

    const check = evaluateComponentHandlers(model, sys, comp);
    const resolved = resolveComponentEvidence(model, sys, comp);

    // Lookup summary & path per trigger ID from contracts/screens
    const triggerMeta = new Map<string, { summary?: string; method?: string; path?: string; slug: string }>();
    const usedEndpointSlugs = new Set<string>();
    const usedJobSlugs = new Set<string>();
    const usedSubSlugs = new Set<string>();
    const usedScreenSlugs = new Set<string>();
    for (const iface of comp.contracts.interfaces ?? []) {
      for (const ep of iface.entries) {
        const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
        const slug = ep.id.split("/").pop() ?? ep.id;
        usedEndpointSlugs.add(slug);
        triggerMeta.set(ep.id, {
          summary: ep.summary,
          method: ep.method?.toUpperCase(),
          path: fullPath,
          slug,
        });
      }
    }
    for (const sub of comp.contracts.subscriptions ?? []) {
      const slug = sub.id.split("/").pop() ?? sub.id;
      usedSubSlugs.add(slug);
      triggerMeta.set(sub.id, { summary: synthesizeSubscriptionSummary(sub.message), slug });
    }
    for (const job of comp.contracts.jobs ?? []) {
      const slug = job.id.split("/").pop() ?? job.id;
      usedJobSlugs.add(slug);
      triggerMeta.set(job.id, { summary: synthesizeJobSummary(job.name ?? job.trigger ?? job.id), slug });
    }
    for (const scr of comp.screens.screens ?? []) {
      const slug = scr.id.split("/").pop() ?? scr.id;
      usedScreenSlugs.add(slug);
      const scrName = scr.name ?? (scr.route ? humanizeScreenName(scr.route) : humanizeIdentifier(scr.id));
      triggerMeta.set(scr.id, { summary: `Loads data and handles user interactions on the ${scrName} screen.`, path: scr.route, slug });
    }

    // 1. Deterministically promote unmodeled scanned triggers into contracts.yaml / screens.yaml
    const promotedTriggers: TriggerItem[] = [];
    const newRestEntries: EndpointDef[] = [];
    const newWsEntries: EndpointDef[] = [];
    const newJobs: Array<{ id: string; name?: string; trigger?: string; cron?: string; every?: string; surface?: string; cites?: string[] }> = [];
    const newSubs: Array<{ id: string; message: string; surface?: string; cites?: string[] }> = [];
    const newScreens: ScreenDef[] = [];

    for (const u of check.unmodeled_scanned_triggers) {
      const citeBase = buildCiteBase(u.file, resolved, comp.slug);
      const cite = u.lines ? `${citeBase}#L${u.lines[0]}` : citeBase;

      if (u.kind === "route") {
        const method = (u.method ?? "GET").toUpperCase();
        const routePath = u.path ?? "/";
        const slug = uniqueSlug(slugifyId(`${method}-${routePath}`, "route"), usedEndpointSlugs);
        const canonicalId = `endpoint:${comp.slug}/${slug}`;
        const summary = synthesizeEndpointSummary({
          scannedSummary: u.summary,
          method,
          path: routePath,
          symbol: u.symbol,
        });
        const impliedSurface = `route:${method}:${routePath}`;
        newRestEntries.push({
          id: slug,
          ...(u.symbol ? { name: u.symbol } : {}),
          method,
          path: routePath,
          summary,
          ...(u.surface_id !== impliedSurface ? { surface: u.surface_id } : {}),
          cites: [cite],
        });
        triggerMeta.set(canonicalId, { summary, method, path: routePath, slug });
        promotedTriggers.push({
          id: canonicalId,
          kind: "http",
          label: `${method} ${routePath}`,
          group: deriveGroupFromPath(routePath, "rest"),
          handled: false,
          triaged: false,
          file: u.file,
          ...(u.lines ? { lines: u.lines } : {}),
          ...(u.symbol ? { symbol: u.symbol } : {}),
        });
      } else if (u.kind === "ws_channel") {
        const wsPath = u.path ?? "/ws";
        const slug = uniqueSlug(slugifyId(`ws-${wsPath}`, "ws-channel"), usedEndpointSlugs);
        const canonicalId = `endpoint:${comp.slug}/${slug}`;
        const summary = synthesizeEndpointSummary({
          scannedSummary: u.summary,
          method: "WS",
          path: wsPath,
          symbol: u.symbol,
        });
        newWsEntries.push({
          id: slug,
          method: "ANY",
          path: wsPath,
          summary,
          surface: u.surface_id,
          cites: [cite],
        });
        triggerMeta.set(canonicalId, { summary, method: "WS", path: wsPath, slug });
        promotedTriggers.push({
          id: canonicalId,
          kind: "websocket",
          label: `WS ${wsPath}`,
          group: "realtime",
          handled: false,
          triaged: false,
          file: u.file,
          ...(u.lines ? { lines: u.lines } : {}),
          ...(u.symbol ? { symbol: u.symbol } : {}),
        });
      } else if (u.kind === "screen") {
        const route = u.path ?? (u.surface_id.startsWith("screen:") ? u.surface_id.slice("screen:".length) : "/");
        const slug = uniqueSlug(slugifyId(route === "/" ? "home" : route, "screen"), usedScreenSlugs);
        const canonicalId = `screen:${comp.slug}/${slug}`;
        const name = humanizeScreenName(route, u.summary);
        newScreens.push({
          id: slug,
          name,
          kind: "page",
          route,
          surface: u.surface_id,
          cites: [cite],
        });
        triggerMeta.set(canonicalId, { summary: `Loads data and handles user interactions on the ${name} screen.`, path: route, slug });
        promotedTriggers.push({
          id: canonicalId,
          kind: "screen",
          label: `SCREEN ${route}`,
          group: deriveGroupFromPath(route, "screens"),
          handled: false,
          triaged: false,
          file: u.file,
          ...(u.lines ? { lines: u.lines } : {}),
          ...(u.symbol ? { symbol: u.symbol } : {}),
        });
      } else if (u.kind === "job") {
        const rawLabel = u.surface_id.replace(/^job:/, "").split("@")[0] ?? u.surface_id;
        const slug = uniqueSlug(slugifyId(rawLabel, "job"), usedJobSlugs);
        const canonicalId = `job:${comp.slug}/${slug}`;
        const jobSummary = synthesizeJobSummary(u.symbol ?? rawLabel, u.summary);
        newJobs.push({
          id: slug,
          name: humanizeIdentifier(u.symbol ?? rawLabel),
          trigger: rawLabel,
          ...(u.cron ? { cron: u.cron } : {}),
          ...(u.every ? { every: u.every } : {}),
          surface: u.surface_id,
          cites: [cite],
        });
        triggerMeta.set(canonicalId, { summary: jobSummary, slug });
        promotedTriggers.push({
          id: canonicalId,
          kind: "job",
          label: `JOB ${rawLabel}`,
          group: "jobs",
          handled: false,
          triaged: false,
          file: u.file,
          ...(u.lines ? { lines: u.lines } : {}),
          ...(u.symbol ? { symbol: u.symbol } : {}),
        });
      } else if (u.kind === "subscription") {
        const rawMsg = u.surface_id.replace(/^subscription:/, "");
        const slug = uniqueSlug(slugifyId(rawMsg, "subscription"), usedSubSlugs);
        const canonicalId = `subscription:${comp.slug}/${slug}`;
        const subSummary = synthesizeSubscriptionSummary(rawMsg, u.summary);
        newSubs.push({
          id: slug,
          message: rawMsg,
          surface: u.surface_id,
          cites: [cite],
        });
        triggerMeta.set(canonicalId, { summary: subSummary, slug });
        promotedTriggers.push({
          id: canonicalId,
          kind: "subscription",
          label: `SUB ${rawMsg}`,
          group: "subscriptions",
          handled: false,
          triaged: false,
          file: u.file,
          ...(u.lines ? { lines: u.lines } : {}),
          ...(u.symbol ? { symbol: u.symbol } : {}),
        });
      }
    }

    const promotedContractsCount = newRestEntries.length + newWsEntries.length + newJobs.length + newSubs.length;
    const promotedScreensCount = newScreens.length;

    if (opts.write && promotedContractsCount > 0) {
      const contractsPath = path.join(comp.dir, "contracts.yaml");
      let contractsDoc: Record<string, unknown> = {};
      if (fs.existsSync(contractsPath)) {
        const parsed = yaml.load(fs.readFileSync(contractsPath, "utf8")) as ContractsFile | null;
        if (parsed && typeof parsed === "object") contractsDoc = { ...parsed };
      }
      if (newRestEntries.length > 0 || newWsEntries.length > 0) {
        const ifaces: Array<Record<string, unknown> & { entries: EndpointDef[] }> = Array.isArray(contractsDoc.interfaces)
          ? (contractsDoc.interfaces as Array<Record<string, unknown>>).map((i) => ({
              ...i,
              entries: Array.isArray(i.entries) ? [...(i.entries as EndpointDef[])] : [],
            }))
          : [];
        if (newRestEntries.length > 0) {
          let restIface = ifaces.find((i) => i.kind === "rest");
          if (!restIface) {
            restIface = { id: "rest-v1", kind: "rest", known_from: "implementation", entries: [] };
            ifaces.push(restIface);
          }
          restIface.entries.push(...newRestEntries);
        }
        if (newWsEntries.length > 0) {
          let wsIface = ifaces.find((i) => i.kind === "websocket");
          if (!wsIface) {
            wsIface = { id: "ws", kind: "websocket", known_from: "implementation", entries: [] };
            ifaces.push(wsIface);
          }
          wsIface.entries.push(...newWsEntries);
        }
        contractsDoc.interfaces = ifaces;
      }
      if (newSubs.length > 0) {
        const subs = Array.isArray(contractsDoc.subscriptions) ? [...(contractsDoc.subscriptions as unknown[])] : [];
        subs.push(...newSubs);
        contractsDoc.subscriptions = subs;
      }
      if (newJobs.length > 0) {
        const jobs = Array.isArray(contractsDoc.jobs) ? [...(contractsDoc.jobs as unknown[])] : [];
        jobs.push(...newJobs);
        contractsDoc.jobs = jobs;
      }
      fs.mkdirSync(comp.dir, { recursive: true });
      fs.writeFileSync(contractsPath, yaml.dump(contractsDoc, { lineWidth: 120, noRefs: true }), "utf8");
    }

    if (opts.write && promotedScreensCount > 0) {
      const screensPath = path.join(comp.dir, "screens.yaml");
      let screensDoc: { screens: ScreenDef[] } = { screens: [] };
      if (fs.existsSync(screensPath)) {
        const parsed = yaml.load(fs.readFileSync(screensPath, "utf8")) as ScreensFile | null;
        if (parsed && typeof parsed === "object" && Array.isArray(parsed.screens)) {
          screensDoc = { screens: [...parsed.screens] };
        }
      }
      screensDoc.screens.push(...newScreens);
      fs.mkdirSync(comp.dir, { recursive: true });
      fs.writeFileSync(screensPath, yaml.dump(screensDoc, { lineWidth: 120, noRefs: true }), "utf8");
    }

    const existingHandlerByTrigger = new Map<string, (typeof comp.handlers.handlers)[number]>();
    for (const h of comp.handlers.handlers) {
      const trig = h.trigger ?? h.on;
      if (trig) existingHandlerByTrigger.set(trig, h);
    }
    const missing = [
      ...check.triggers.filter((t) => !existingHandlerByTrigger.has(t.id) && !t.triaged),
      ...promotedTriggers,
    ];
    const upgradeable = check.triggers.filter((t) => {
      if (t.triaged) return false;
      const existing = existingHandlerByTrigger.get(t.id);
      if (!existing || existing.status === "verified") return false;
      return isStubOrEmptyHandler(existing) || countUnresolvedCallSteps(existing.steps) > 0;
    });
    const byGroup = new Map<string, HandlerDef[]>();
    const targetEndpointsByRoute = buildTargetEndpointMap(model, comp.id);
    const topicMessagesByChannel = buildTopicMessageMap(model);

    // Optional call-graph-driven AST logic synthesis (full ordered steps, control flow, DI calls, shared procedures)
    const callGraph = resolved.evidence?.call_graph;
    const synthCtx: SynthesisContext | undefined = callGraph
      ? {
          callGraph,
          sys,
          comp,
          resolved,
          targetEndpointsByRoute,
          topicMessagesByChannel,
        }
      : undefined;

    const triggerSymbolByTriggerId = new Map<string, string>();
    if (callGraph) {
      // Index code-extracted route surfaces by normalized "METHOD /path" so OpenAPI-cited endpoints can resolve to their controller symbol.
      const codeRouteByNorm = new Map<string, { file: string; lines?: readonly [number, number]; symbol?: string; normPath: string; method: string }>();
      for (const s of resolved.surfaces) {
        if (s.kind !== "route" || /\.(?:json|ya?ml)$/i.test(s.file)) continue;
        const d = (s.details ?? {}) as Record<string, unknown>;
        const m = typeof d.method === "string" ? d.method.toUpperCase() : undefined;
        let p = typeof d.path === "string" ? d.path : undefined;
        if (!m || !p) continue;
        // Expand ASP.NET Core [controller] token from the controller filename.
        // ASP.NET Core strips a trailing "Controller" suffix (keeping e.g. "ControllerV2" verbatim),
        // so register both the exact ASP.NET expansion and the version-stripped variant.
        const expandedPaths: string[] = [];
        if (/\[controller\]/i.test(p)) {
          const rawBase = path.basename(s.file).replace(/\.[^.]+$/, "").toLowerCase();
          const candidates = new Set<string>();
          const aspNetBase = rawBase.replace(/controller$/i, "");
          const strippedBase = rawBase.replace(/controller(?:v\d+)?$/i, "");
          if (aspNetBase) candidates.add(aspNetBase);
          if (strippedBase) candidates.add(strippedBase);
          for (const base of candidates) {
            expandedPaths.push(p.replace(/\[controller\]/gi, base));
          }
        } else {
          expandedPaths.push(p);
          // Also register a variant with ASP.NET "ControllerV2" suffixes stripped from path segments
          // (e.g. /v2/{siteSlug}/configurationcontrollerv2/... -> /v2/{siteSlug}/configuration/...)
          if (/controllerv\d+/i.test(p)) {
            expandedPaths.push(p.replace(/controllerv\d+/gi, ""));
          }
        }
        for (const ep of expandedPaths) {
          const normPath = ep.toLowerCase().replace(/\{[^}]+\}/g, "{}").replace(/:[a-z0-9_]+/g, "{}").replace(/\/+$/, "") || "/";
          const key = `${m} ${normPath}`;
          if (!codeRouteByNorm.has(key)) {
            codeRouteByNorm.set(key, { file: s.file, lines: s.lines, symbol: s.symbol, normPath, method: m });
          }
        }
      }

      for (const t of [...missing, ...upgradeable]) {
        let sym = findTriggerSymbol(callGraph, t.file, t.lines, t.symbol);
        if (!sym && t.kind === "http" && (!t.file || /\.(?:json|ya?ml)$/i.test(t.file))) {
          const meta = triggerMeta.get(t.id);
          const m = meta?.method?.toUpperCase() ?? t.label.split(/\s+/)[0]?.toUpperCase();
          const p = meta?.path ?? t.label.split(/\s+/)[1];
          if (m && p) {
            const normPath = p.toLowerCase().replace(/\{[^}]+\}/g, "{}").replace(/:[a-z0-9_]+/g, "{}").replace(/\/+$/, "") || "/";
            let fallback = codeRouteByNorm.get(`${m} ${normPath}`);
            if (!fallback) {
              // Handle gateway/APIM prefix differences (e.g. OpenAPI /api/forms-backend/v1/{}/foo vs controller /v1/{}/foo)
              const candidates = [...codeRouteByNorm.values()].filter(
                (cr) =>
                  cr.method === m &&
                  cr.normPath.length > 1 &&
                  (normPath.endsWith(cr.normPath) || cr.normPath.endsWith(normPath)),
              );
              if (candidates.length === 1) fallback = candidates[0];
            }
            if (fallback) {
              sym = findTriggerSymbol(callGraph, fallback.file, fallback.lines, fallback.symbol);
            }
          }
        }
        // Fallback for gRPC RPC endpoints whose cites point to .proto definitions: match the RPC method name
        // against C#/Go/Java/TS gRPC service implementation methods in call-graph.json.
        if (!sym && (/grpc-/i.test(t.id) || (t.file && /\.proto$/i.test(t.file)))) {
          const slug = t.id.includes("/") ? t.id.slice(t.id.lastIndexOf("/") + 1) : t.id;
          const rpcMethod = slug.split("-").pop()?.toLowerCase();
          if (rpcMethod && rpcMethod.length >= 3) {
            const grpcMatches = callGraph.symbols.filter(
              (s) =>
                s.kind === "method" &&
                s.name.toLowerCase() === rpcMethod &&
                (/grpc/i.test(s.file) || /grpc/i.test(s.parent_class ?? "")),
            );
            if (grpcMatches.length === 1) sym = grpcMatches[0];
          }
        }
        if (sym) triggerSymbolByTriggerId.set(t.id, sym.id);
      }
    }

    let sharedProcedures: ProcedureDef[] = [];
    let sharedProcMap: Map<string, { procSlug: string; procId: string; symName: string }> | undefined;
    if (synthCtx && triggerSymbolByTriggerId.size >= 2) {
      const existingProcSlugs = new Set((comp.handlers.procedures ?? []).map((p) => p.id.split("/").pop() ?? p.id));
      const sharedRes = identifySharedProcedures(synthCtx, [...triggerSymbolByTriggerId.values()], existingProcSlugs);
      sharedProcedures = sharedRes.procedures;
      sharedProcMap = sharedRes.sharedMap;
    }

    const skipped_untraced: ScaffoldSkippedTrigger[] = [];

    for (const t of missing) {
      const meta = triggerMeta.get(t.id);
      const slug = meta?.slug ?? t.id.replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
      const triggerSymId = triggerSymbolByTriggerId.get(t.id);

      let steps: HandlerStep[] = [];
      let failures: HandlerDef["failures"] | undefined;

      if (synthCtx && triggerSymId) {
        const synth = synthesizeHandlerLogic(synthCtx, triggerSymId, sharedProcMap);
        if (synth.steps.length > 0 && !isPlaceholderStubSteps(synth.steps)) {
          steps = [...synth.steps];
          failures = synth.failures.length > 0 ? synth.failures : undefined;
        }
      }

      if (steps.length === 0 && t.kind === "screen") {
        steps = synthesizeScreenSteps(t, comp, resolved);
      }

      if (steps.length === 0) {
        skipped_untraced.push({
          trigger_id: t.id,
          label: t.label,
          reason: !synthCtx
            ? "no_call_graph"
            : !triggerSymId
              ? "trigger_symbol_not_found"
              : "empty_synthesized_steps",
          ...(t.file ? { file: t.file } : {}),
          ...(t.lines ? { lines: t.lines } : {}),
          ...(t.symbol ? { symbol: t.symbol } : {}),
        });
        continue;
      }

      const fullCite = t.file
        ? `${buildCiteBase(t.file, resolved, comp.slug)}${t.lines ? `#L${t.lines[0]}` : ""}`
        : undefined;

      const handler = {
        id: slug,
        trigger: t.id,
        status: "traced" as const,
        summary: meta?.summary ?? `Handles ${t.label}.`,
        ...(fullCite ? { cites: [fullCite] } : {}),
        steps,
        ...(failures && failures.length > 0 ? { failures } : {}),
      } as unknown as HandlerDef;

      const arr = byGroup.get(t.group) ?? [];
      arr.push(handler);
      byGroup.set(t.group, arr);
    }

    const files: Array<{ file: string; handlers_added: string[] }> = [];
    const handlersDir = path.join(comp.dir, "handlers");

    const collectReferencedProcedures = (steps: readonly HandlerStep[], out: Set<string>): void => {
      for (const st of steps) {
        if (st.procedure) out.add(st.procedure);
        if (st.then) collectReferencedProcedures(st.then, out);
        if (st.else) collectReferencedProcedures(st.else, out);
        if (st.cases) {
          for (const branch of Object.values(st.cases)) {
            if (Array.isArray(branch)) collectReferencedProcedures(branch, out);
          }
        }
        if (st.steps) collectReferencedProcedures(st.steps, out);
      }
    };
    const referencedProcedureIds = new Set<string>();
    for (const h of comp.handlers.handlers ?? []) {
      collectReferencedProcedures(h.steps ?? [], referencedProcedureIds);
    }
    for (const newHandlers of byGroup.values()) {
      for (const h of newHandlers) collectReferencedProcedures(h.steps ?? [], referencedProcedureIds);
    }

    for (const [group, newHandlers] of [...byGroup.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const safeGroup =
        group
          .split("/")
          .pop()!
          .replace(/[^a-zA-Z0-9._-]+/g, "-")
          .replace(/^-+|-+$/g, "") || "handlers";
      const targetFile = path.join(handlersDir, `${safeGroup}.yaml`);
      const addedIds: string[] = [];

      let existingDoc: { procedures?: unknown[]; handlers?: HandlerDef[] } = { handlers: [] };
      if (fs.existsSync(targetFile)) {
        const parsed = yaml.load(fs.readFileSync(targetFile, "utf8")) as HandlersFile | null;
        if (parsed && typeof parsed === "object") {
          existingDoc = {
            ...(parsed.procedures ? { procedures: [...parsed.procedures] } : {}),
            handlers: [...(parsed.handlers ?? [])],
          };
        }
      }

      const existingOns = new Set((existingDoc.handlers ?? []).map((h) => h.trigger ?? h.on));
      const toAppend = newHandlers.filter((h) => !existingOns.has(h.trigger ?? h.on));
      if (toAppend.length === 0) continue;

      for (const h of toAppend) addedIds.push(h.id);
      if (opts.write) {
        fs.mkdirSync(handlersDir, { recursive: true });
        const mergedDoc = {
          ...(existingDoc.procedures ? { procedures: existingDoc.procedures } : {}),
          handlers: [...(existingDoc.handlers ?? []), ...toAppend],
        };
        fs.writeFileSync(targetFile, yaml.dump(mergedDoc, { lineWidth: 120, noRefs: true }), "utf8");
      }

      files.push({ file: `handlers/${group}.yaml`, handlers_added: addedIds });
    }

    // Upgrade existing unverified placeholder/empty/scaffold handlers when richer call-graph logic is now available
    if (upgradeable.length > 0) {
      const upgradesByFile = new Map<string, Map<string, { steps: HandlerStep[]; failures?: HandlerDef["failures"] }>>();
      for (const t of upgradeable) {
        const existing = existingHandlerByTrigger.get(t.id);
        const triggerSymId = triggerSymbolByTriggerId.get(t.id);
        if (!existing?.source_file) {
          skipped_untraced.push({
            trigger_id: t.id,
            label: t.label,
            reason: "trigger_symbol_not_found",
            ...(t.file ? { file: t.file } : {}),
            ...(t.lines ? { lines: t.lines } : {}),
            ...(t.symbol ? { symbol: t.symbol } : {}),
          });
          continue;
        }
        let upgradedSteps: HandlerStep[] = [];
        let upgradedFailures: HandlerDef["failures"] | undefined;
        if (synthCtx && triggerSymId) {
          const synth = synthesizeHandlerLogic(synthCtx, triggerSymId, sharedProcMap);
          if (synth.steps.length > 0 && !isPlaceholderStubSteps(synth.steps)) {
            upgradedSteps = [...synth.steps];
            upgradedFailures = synth.failures.length > 0 ? synth.failures : undefined;
          }
        }
        if (upgradedSteps.length === 0 && t.kind === "screen") {
          upgradedSteps = synthesizeScreenSteps(t, comp, resolved);
        }
        if (upgradedSteps.length === 0) {
          if (isStubOrEmptyHandler(existing)) {
            skipped_untraced.push({
              trigger_id: t.id,
              label: t.label,
              reason: !synthCtx
                ? "no_call_graph"
                : !triggerSymId
                  ? "trigger_symbol_not_found"
                  : "empty_synthesized_steps",
              ...(t.file ? { file: t.file } : {}),
              ...(t.lines ? { lines: t.lines } : {}),
              ...(t.symbol ? { symbol: t.symbol } : {}),
            });
          }
          continue;
        }
        // For non-stub traced handlers with unresolved_call steps, only replace when synthesis strictly reduces unresolved calls
        if (!isStubOrEmptyHandler(existing)) {
          const prevUnresolved = countUnresolvedCallSteps(existing.steps);
          const nextUnresolved = countUnresolvedCallSteps(upgradedSteps);
          if (nextUnresolved >= prevUnresolved) continue;
        }
        collectReferencedProcedures(upgradedSteps, referencedProcedureIds);
        const perFile = upgradesByFile.get(existing.source_file) ?? new Map();
        perFile.set(t.id, {
          steps: upgradedSteps,
          ...(upgradedFailures && upgradedFailures.length > 0 ? { failures: upgradedFailures } : {}),
        });
        upgradesByFile.set(existing.source_file, perFile);
      }

      for (const [sourceFile, trigUpdates] of upgradesByFile.entries()) {
        const absFile = path.isAbsolute(sourceFile) ? sourceFile : path.join(comp.dir, sourceFile);
        if (!fs.existsSync(absFile)) continue;
        const parsed = yaml.load(fs.readFileSync(absFile, "utf8")) as HandlersFile | null;
        if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.handlers)) continue;
        const upgradedIds: string[] = [];
        const updatedHandlers = parsed.handlers.map((h) => {
          const trig = h.trigger ?? h.on;
          const upd = trig ? trigUpdates.get(trig) : undefined;
          if (!upd) return h;
          upgradedIds.push(h.id);
          return {
            ...h,
            status: "traced" as const,
            steps: upd.steps,
            ...(upd.failures && upd.failures.length > 0 ? { failures: upd.failures } : {}),
          };
        });
        if (upgradedIds.length === 0) continue;
        if (opts.write) {
          const mergedDoc = {
            ...(parsed.procedures ? { procedures: parsed.procedures } : {}),
            handlers: updatedHandlers,
          };
          fs.writeFileSync(absFile, yaml.dump(mergedDoc, { lineWidth: 120, noRefs: true }), "utf8");
        }
        files.push({ file: path.relative(comp.dir, absFile).replace(/\\/g, "/"), handlers_added: upgradedIds });
      }
    }

    const procFile = path.join(handlersDir, "procedures.yaml");
    if (opts.write && (sharedProcedures.length > 0 || fs.existsSync(procFile))) {
      // Include transitive procedure references inside referenced shared procedures
      const procById = new Map(sharedProcedures.map((p) => [p.id, p]));
      const isProcReferenced = (pid: string): boolean =>
        referencedProcedureIds.has(pid) ||
        referencedProcedureIds.has(`procedure:${comp.slug}/${pid}`);
      let grew = true;
      while (grew) {
        grew = false;
        for (const [pid, proc] of procById.entries()) {
          if (!isProcReferenced(pid)) continue;
          const before = referencedProcedureIds.size;
          collectReferencedProcedures(proc.steps ?? [], referencedProcedureIds);
          if (referencedProcedureIds.size > before) grew = true;
        }
      }
      let existingProcs: ProcedureDef[] = [];
      let existingHandlers: HandlerDef[] = [];
      if (fs.existsSync(procFile)) {
        const parsed = yaml.load(fs.readFileSync(procFile, "utf8")) as HandlersFile | null;
        if (parsed && typeof parsed === "object") {
          existingProcs = [...(parsed.procedures ?? [])];
          existingHandlers = [...(parsed.handlers ?? [])];
        }
      }
      let procDirty = false;
      const cleanedProcs: ProcedureDef[] = [];
      for (const p of existingProcs) {
        if (hasEmptyControlFlowBranch(p.steps)) {
          const cleaned = sanitizeEmptyControlFlowSteps(p.steps);
          procDirty = true;
          if (cleaned.length > 0) cleanedProcs.push({ ...p, steps: cleaned });
          else cleanedProcs.push(p);
        } else {
          cleanedProcs.push(p);
        }
      }
      const existingIds = new Set(cleanedProcs.map((p) => p.id));
      const toAdd = sharedProcedures.filter((p) => !existingIds.has(p.id) && isProcReferenced(p.id));
      if (toAdd.length > 0 || procDirty) {
        fs.mkdirSync(handlersDir, { recursive: true });
        fs.writeFileSync(
          procFile,
          yaml.dump({ procedures: [...cleanedProcs, ...toAdd], handlers: existingHandlers }, { lineWidth: 120, noRefs: true }),
          "utf8",
        );
      }
    }

    return {
      component_id: comp.id,
      written: Boolean(opts.write),
      trigger_additions: check.unmodeled_scanned_triggers,
      promoted_contracts: promotedContractsCount,
      promoted_screens: promotedScreensCount,
      created_count: files.reduce((n, f) => n + f.handlers_added.length, 0),
      skipped_untraced,
      files,
    };
  }
  return null;
}
