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
  const handlerByOn = new Map(comp.handlers.handlers.map((h) => [h.on, h.id]));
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
      const handlerId = handlerByOn.get(ep.id);
      const triaged = !handlerId && isTriaged([ep.surface, synthRoute, ep.id]);

      triggers.push({
        id: ep.id,
        kind,
        label: fullPath ? `${method} ${fullPath}` : ep.id,
        group: kind === "websocket" ? "realtime" : deriveGroupFromPath(fullPath, iface.id),
        handled: Boolean(handlerId),
        ...(handlerId ? { handler_id: handlerId } : {}),
        triaged,
        ...(scanned ? { file: scanned.file, lines: scanned.lines, symbol: scanned.symbol } : {}),
      });
    }
  }

  for (const sub of comp.contracts.subscriptions ?? []) {
    const scanned = sub.surface ? scannedById.get(sub.surface) : undefined;
    const handlerId = handlerByOn.get(sub.id);
    const triaged = !handlerId && isTriaged([sub.surface, sub.id]);
    triggers.push({
      id: sub.id,
      kind: "subscription",
      label: `SUB ${sub.message}`,
      group: "subscriptions",
      handled: Boolean(handlerId),
      ...(handlerId ? { handler_id: handlerId } : {}),
      triaged,
      ...(scanned ? { file: scanned.file, lines: scanned.lines, symbol: scanned.symbol } : {}),
    });
  }

  for (const job of comp.contracts.jobs ?? []) {
    const scanned = job.surface ? scannedById.get(job.surface) : undefined;
    const handlerId = handlerByOn.get(job.id);
    const triaged = !handlerId && isTriaged([job.surface, job.id]);
    triggers.push({
      id: job.id,
      kind: "job",
      label: `JOB ${job.cron ?? job.every ?? job.trigger ?? job.id}`,
      group: "jobs",
      handled: Boolean(handlerId),
      ...(handlerId ? { handler_id: handlerId } : {}),
      triaged,
      ...(scanned ? { file: scanned.file, lines: scanned.lines, symbol: scanned.symbol } : {}),
    });
  }

  for (const inter of comp.contracts.interactions ?? []) {
    const handlerId = handlerByOn.get(inter.id);
    const triaged = !handlerId && isTriaged([inter.id]);
    triggers.push({
      id: inter.id,
      kind: "interaction",
      label: `${inter.action} (${inter.on})`,
      group: "interactions",
      handled: Boolean(handlerId),
      ...(handlerId ? { handler_id: handlerId } : {}),
      triaged,
    });
  }

  for (const scr of comp.screens.screens ?? []) {
    const scanned =
      (scr.surface ? scannedById.get(scr.surface) : undefined) ??
      (scr.route ? scannedById.get(`screen:${scr.route}`) : undefined);
    const handlerId = handlerByOn.get(scr.id);
    const triaged = !handlerId && isTriaged([scr.surface, scr.route ? `screen:${scr.route}` : undefined, scr.id]);
    triggers.push({
      id: scr.id,
      kind: "screen",
      label: `SCREEN ${scr.route ?? scr.name ?? scr.id}`,
      group: deriveGroupFromPath(scr.route, "screens"),
      handled: Boolean(handlerId),
      ...(handlerId ? { handler_id: handlerId } : {}),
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

export interface ScaffoldHandlersResult {
  readonly component_id: string;
  readonly written: boolean;
  readonly trigger_additions: readonly UnmodeledScannedTrigger[];
  readonly promoted_contracts: number;
  readonly promoted_screens: number;
  readonly created_count: number;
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
    const kind = typeof s.kind === "string" ? s.kind.toLowerCase() : "";
    const label = String(s.label ?? s.say ?? "").trim();
    const isExecStub =
      id === "execute" ||
      /^Execute\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS)\b/i.test(label) ||
      /^Handle\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS)\b/i.test(label);
    const isRespondStub =
      id === "respond" ||
      kind === "respond" ||
      (s.return !== undefined && !s.call && !s.read && !s.write);
    if (isExecStub) {
      hasMechanicalExecute = true;
    } else if (!isRespondStub) {
      return false;
    }
  }
  return hasMechanicalExecute;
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

    const missing = [...check.triggers.filter((t) => !t.handled && !t.triaged), ...promotedTriggers];
    const existingHandlerByTrigger = new Map<string, (typeof comp.handlers.handlers)[number]>();
    for (const h of comp.handlers.handlers) {
      const trig = h.trigger ?? h.on;
      if (trig) existingHandlerByTrigger.set(trig, h);
    }
    const upgradeable = check.triggers.filter((t) => {
      if (!t.handled || t.triaged) return false;
      const existing = existingHandlerByTrigger.get(t.id);
      if (!existing || existing.status === "verified") return false;
      return (
        !Array.isArray(existing.steps) ||
        existing.steps.length === 0 ||
        existing.status === "scaffold" ||
        isPlaceholderStubSteps(existing.steps)
      );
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
      for (const t of [...missing, ...upgradeable]) {
        const sym = findTriggerSymbol(callGraph, t.file, t.lines, t.symbol);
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

    for (const t of missing) {
      const meta = triggerMeta.get(t.id);
      const slug = meta?.slug ?? t.id.replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
      let steps: HandlerStep[] = [];
      let failures: HandlerDef["failures"] | undefined;
      let status: "scaffold" | "traced" = "scaffold";

      const triggerSymId = triggerSymbolByTriggerId.get(t.id);
      if (synthCtx && triggerSymId) {
        const synth = synthesizeHandlerLogic(synthCtx, triggerSymId, sharedProcMap);
        if (synth.steps.length > 0) {
          steps = [...synth.steps];
          status = "traced";
          if (synth.failures.length > 0) failures = synth.failures;
        }
      }

      const fullCite = t.file
        ? `${buildCiteBase(t.file, resolved, comp.slug)}${t.lines ? `#L${t.lines[0]}` : ""}`
        : undefined;

      const handler = {
        id: slug,
        trigger: t.id,
        status,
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

    if (opts.write && sharedProcedures.length > 0) {
      const procFile = path.join(handlersDir, "procedures.yaml");
      let existingProcs: ProcedureDef[] = [];
      let existingHandlers: HandlerDef[] = [];
      if (fs.existsSync(procFile)) {
        const parsed = yaml.load(fs.readFileSync(procFile, "utf8")) as HandlersFile | null;
        if (parsed && typeof parsed === "object") {
          existingProcs = [...(parsed.procedures ?? [])];
          existingHandlers = [...(parsed.handlers ?? [])];
        }
      }
      const existingIds = new Set(existingProcs.map((p) => p.id));
      const toAdd = sharedProcedures.filter((p) => !existingIds.has(p.id));
      if (toAdd.length > 0) {
        fs.mkdirSync(handlersDir, { recursive: true });
        fs.writeFileSync(
          procFile,
          yaml.dump({ procedures: [...existingProcs, ...toAdd], handlers: existingHandlers }, { lineWidth: 120, noRefs: true }),
          "utf8",
        );
      }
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
    if (synthCtx && upgradeable.length > 0) {
      const upgradesByFile = new Map<string, Map<string, { steps: HandlerStep[]; failures?: HandlerDef["failures"] }>>();
      for (const t of upgradeable) {
        const existing = existingHandlerByTrigger.get(t.id);
        const triggerSymId = triggerSymbolByTriggerId.get(t.id);
        if (!existing?.source_file || !triggerSymId) continue;
        const synth = synthesizeHandlerLogic(synthCtx, triggerSymId, sharedProcMap);
        if (synth.steps.length === 0) continue;
        const perFile = upgradesByFile.get(existing.source_file) ?? new Map();
        perFile.set(t.id, {
          steps: [...synth.steps],
          ...(synth.failures.length > 0 ? { failures: synth.failures } : {}),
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

    return {
      component_id: comp.id,
      written: Boolean(opts.write),
      trigger_additions: check.unmodeled_scanned_triggers,
      promoted_contracts: promotedContractsCount,
      promoted_screens: promotedScreensCount,
      created_count: files.reduce((n, f) => n + f.handlers_added.length, 0),
      files,
    };
  }
  return null;
}
