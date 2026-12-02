import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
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
  isServedApiSurface,
  matchesTriagePattern,
  normalizePathForMatch,
  normalizeWsChannelPath,
} from "./completeness.js";
import { resolveComponentEvidence } from "./orientation.js";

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
  readonly surface_id: string;
  readonly kind: string;
  readonly file: string;
  readonly lines?: readonly [number, number];
  readonly symbol?: string;
  readonly method?: string;
  readonly path?: string;
  readonly summary?: string;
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
): ComponentHandlersCheck {
  const resolved = resolveComponentEvidence(model, sys, comp);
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
  for (const s of resolved.surfaces) {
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
  const declaredSurfaceIds = new Set<string>();
  const declaredRouteKeys = new Set<string>();
  const declaredWsPaths = new Set<string>();
  let hasWsInterface = false;

  for (const iface of comp.contracts.interfaces ?? []) {
    const kind: TriggerKind = iface.kind === "websocket" ? "websocket" : "http";
    if (kind === "websocket") hasWsInterface = true;
    for (const ep of iface.entries) {
      const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
      const method = (ep.method ?? (kind === "websocket" ? "WS" : "ANY")).toUpperCase();
      const synthRoute = ep.method && fullPath ? `route:${method}:${fullPath}` : undefined;
      if (ep.surface) declaredSurfaceIds.add(ep.surface);
      if (synthRoute) declaredSurfaceIds.add(synthRoute);
      const normKey = fullPath ? `${method} ${normalizePathForMatch(fullPath)}` : undefined;
      if (normKey) declaredRouteKeys.add(normKey);
      if ((kind === "websocket" || method === "WS") && fullPath) {
        declaredWsPaths.add(normalizePathForMatch(fullPath));
      }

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
    if (sub.surface) declaredSurfaceIds.add(sub.surface);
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
    if (job.surface) declaredSurfaceIds.add(job.surface);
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
    if (scr.surface) declaredSurfaceIds.add(scr.surface);
    if (scr.route) declaredSurfaceIds.add(`screen:${scr.route}`);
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

  // Also report scanned trigger surfaces that are not yet declared in contracts.yaml / screens.yaml
  const unmodeledByKey = new Map<string, UnmodeledScannedTrigger & { _isHeuristic?: boolean }>();
  for (const s of resolved.surfaces) {
    if (s.kind !== "route" && s.kind !== "ws_channel" && s.kind !== "subscription" && s.kind !== "job" && s.kind !== "screen") {
      continue;
    }
    if ((s.kind === "route" || s.kind === "ws_channel") && !isServedApiSurface(s)) {
      continue;
    }
    if (declaredSurfaceIds.has(s.surface_id)) continue;

    let dedupeKey = s.surface_id;
    let method: string | undefined;
    let rawPath: string | undefined;
    const summary = typeof s.details?.summary === "string" && s.details.summary.trim() ? s.details.summary.trim() : undefined;

    if (s.kind === "route") {
      method = String(s.details?.method ?? "ANY").toUpperCase();
      rawPath = typeof s.details?.path === "string" ? s.details.path : undefined;
      if (rawPath) {
        const normKey = `${method} ${normalizePathForMatch(rawPath)}`;
        if (declaredRouteKeys.has(normKey)) continue;
        dedupeKey = `route:${normKey}`;
      }
    } else if (s.kind === "ws_channel") {
      const wsPath = normalizeWsChannelPath(s.surface_id);
      if (wsPath) {
        if (declaredWsPaths.has(wsPath)) continue;
        rawPath = wsPath;
        dedupeKey = `ws:${wsPath}`;
      } else if (hasWsInterface) {
        // Heuristic file-anchor WS hit (e.g. ws:.../ws.go#L43) when the component already declares a WS interface
        continue;
      }
    } else if (s.kind === "screen") {
      rawPath =
        (typeof s.details?.route === "string" ? s.details.route : undefined) ??
        (s.surface_id.startsWith("screen:") ? s.surface_id.slice("screen:".length) : undefined);
    }

    if (isTriaged([s.surface_id, rawPath && method ? `route:${method}:${rawPath}` : undefined])) continue;

    const isHeuristic = s.denominator === "source_heuristic";
    const prev = unmodeledByKey.get(dedupeKey);
    if (!prev) {
      unmodeledByKey.set(dedupeKey, {
        surface_id: s.surface_id,
        kind: s.kind,
        file: s.file,
        ...(s.lines ? { lines: s.lines } : {}),
        ...(s.symbol ? { symbol: s.symbol } : {}),
        ...(method ? { method } : {}),
        ...(rawPath ? { path: rawPath } : {}),
        ...(summary ? { summary } : {}),
        _isHeuristic: isHeuristic,
      });
    } else if (!prev._isHeuristic && isHeuristic) {
      // Upgrade file/lines/symbol from source heuristic while keeping declarative summary/path if richer
      unmodeledByKey.set(dedupeKey, {
        ...prev,
        file: s.file,
        ...(s.lines ? { lines: s.lines } : {}),
        ...(s.symbol ? { symbol: s.symbol } : {}),
        ...(prev.summary ? {} : summary ? { summary } : {}),
        _isHeuristic: true,
      });
    } else if (prev._isHeuristic && !isHeuristic && summary && !prev.summary) {
      unmodeledByKey.set(dedupeKey, { ...prev, summary });
    }
  }

  const unmodeled_scanned_triggers: UnmodeledScannedTrigger[] = [...unmodeledByKey.values()].map(
    ({ _isHeuristic: _, ...rest }) => rest,
  );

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
      if (d.client_kind === "openapi-codegen" && typeof d.usage_count === "number" && d.usage_count === 0) continue;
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
  const repoPrefix = resolved.home_repo ?? compSlug;
  let relInRepo = file;
  const stripPrefix =
    resolved.package_root?.path && resolved.package_root.path !== "."
      ? resolved.package_root.path
      : resolved.repo_subpath;
  if (stripPrefix && relInRepo.startsWith(`${stripPrefix}/`)) {
    relInRepo = relInRepo.slice(stripPrefix.length + 1);
  }
  return `${repoPrefix}:${relInRepo}`;
}

function matchStoreTable(
  sys: LoadedSystem,
  pathStr: string | undefined,
  group: string,
): { storeId: string; schemaId: string; tableName: string } | null {
  const tokens = new Set<string>([group.toLowerCase()]);
  if (pathStr) {
    for (const seg of pathStr.split("/")) {
      const clean = seg.replace(/^\{|\}$/g, "").replace(/-/g, "_").toLowerCase();
      if (clean && !/^v\d+$/.test(clean) && clean !== "api" && clean !== "id") {
        tokens.add(clean);
        if (clean.endsWith("s")) tokens.add(clean.slice(0, -1));
        else tokens.add(`${clean}s`);
      }
    }
  }
  // Prefer deeper/more specific path tokens (e.g. speaker_labels, transcriptions, messages) over top-level group
  const orderedTokens = [...tokens].reverse();
  for (const tok of orderedTokens) {
    for (const st of sys.stores) {
      for (const rec of st.records ?? []) {
        const tName = (rec.table ?? rec.id.split("/").pop() ?? "").toLowerCase();
        if (tName === tok || tName === `${tok}s` || `${tName}s` === tok) {
          return { storeId: st.id, schemaId: rec.id, tableName: tName };
        }
      }
    }
  }
  return null;
}

/**
 * Deterministically promotes unmodeled scanned triggers into `contracts.yaml` / `screens.yaml`
 * and scaffolds missing handlers into `handlers/<group>.yaml` (merge-only:
 * never overwrites or renames existing contracts, screens, handlers, or step IDs).
 */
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
      triggerMeta.set(sub.id, { summary: `Handles ${sub.message} subscription events.`, slug });
    }
    for (const job of comp.contracts.jobs ?? []) {
      const slug = job.id.split("/").pop() ?? job.id;
      usedJobSlugs.add(slug);
      triggerMeta.set(job.id, { summary: `Executes scheduled/worker job ${job.id}.`, slug });
    }
    for (const scr of comp.screens.screens ?? []) {
      const slug = scr.id.split("/").pop() ?? scr.id;
      usedScreenSlugs.add(slug);
      triggerMeta.set(scr.id, { summary: `Handles interactions and data loading for ${scr.name ?? scr.route ?? scr.id}.`, path: scr.route, slug });
    }

    // 1. Deterministically promote unmodeled scanned triggers into contracts.yaml / screens.yaml
    const promotedTriggers: TriggerItem[] = [];
    const newRestEntries: EndpointDef[] = [];
    const newWsEntries: EndpointDef[] = [];
    const newJobs: Array<{ id: string; trigger?: string; surface?: string; cites?: string[] }> = [];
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
        const summary = u.summary ?? `Handles ${method} ${routePath}.`;
        newRestEntries.push({
          id: slug,
          method,
          path: routePath,
          summary,
          surface: u.surface_id,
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
        const summary = u.summary ?? `WebSocket channel ${wsPath}.`;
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
        const name = route === "/" ? "Home" : route.split("/").filter(Boolean).map((s) => s.replace(/^\{|\}$/g, "")).join(" / ");
        newScreens.push({
          id: slug,
          name,
          kind: "page",
          route,
          surface: u.surface_id,
          cites: [cite],
        });
        triggerMeta.set(canonicalId, { summary: `Handles interactions and data loading for ${name}.`, path: route, slug });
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
        newJobs.push({
          id: slug,
          trigger: rawLabel,
          surface: u.surface_id,
          cites: [cite],
        });
        triggerMeta.set(canonicalId, { summary: `Executes background job ${rawLabel}.`, slug });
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
        newSubs.push({
          id: slug,
          message: rawMsg,
          surface: u.surface_id,
          cites: [cite],
        });
        triggerMeta.set(canonicalId, { summary: `Handles ${rawMsg} subscription events.`, slug });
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
      for (const t of missing) {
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

    // Collect deterministically matched outbound calls keyed by their source file (fallback when no call_graph)
    const autoCallsByFile = new Map<string, Array<{ stepId: string; endpointId: string; say: string }>>();
    if (resolved) {
      const normPath = (p: string) =>
        p
          .replace(/\/v\{[^}]+\}/gi, "/v*")
          .replace(/\/v\d+(?:\.\d+)?(?=\/|$)/gi, "/v*")
          .replace(/\{[^}]+\}/g, ":param")
          .replace(/:[A-Za-z0-9_]+/g, ":param")
          .replace(/\/+$/, "")
          .toLowerCase() || "/";

      for (const s of resolved.surfaces) {
        if (s.kind !== "outbound_call") continue;
        const d = (s.details ?? {}) as Record<string, unknown>;
        if (d.dynamic === true) continue;
        if (d.client_kind === "openapi-codegen" && typeof d.usage_count === "number" && d.usage_count === 0) continue;
        if (typeof d.path !== "string") continue;

        const m = String(d.method ?? "ANY").toUpperCase();
        const np = normPath(d.path);
        const stripped = np.replace(/^\/[^/]+(?=\/api\/)/, "");
        const matched = targetEndpointsByRoute.get(`${m} ${np}`) ?? targetEndpointsByRoute.get(`${m} ${stripped}`);
        if (!matched) continue;

        const callFiles = Array.isArray(d.used_in_files) && d.used_in_files.length > 0
          ? (d.used_in_files as string[])
          : [s.file];
        const targetSlug = matched.componentId.replace(/^[a-z]+:/, "");
        for (const cf of callFiles) {
          const arr = autoCallsByFile.get(cf) ?? [];
          if (!arr.some((x) => x.endpointId === matched.endpointId)) {
            arr.push({
              stepId: `call-${targetSlug}-${arr.length + 1}`,
              endpointId: matched.endpointId,
              say: `Call ${matched.label}`,
            });
            autoCallsByFile.set(cf, arr);
          }
        }
      }
    }

    for (const t of missing) {
      const meta = triggerMeta.get(t.id);
      const slug = meta?.slug ?? t.id.replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
      const method = meta?.method ?? (t.kind === "http" ? t.label.split(" ")[0] : undefined);
      let steps: HandlerStep[] = [];
      let failures: HandlerDef["failures"] | undefined;

      const triggerSymId = triggerSymbolByTriggerId.get(t.id);
      if (synthCtx && triggerSymId) {
        const synth = synthesizeHandlerLogic(synthCtx, triggerSymId, sharedProcMap);
        if (synth.steps.length > 0) {
          steps = [...synth.steps];
          if (synth.failures.length > 0) failures = synth.failures;
          if (t.kind === "http" && !steps.some((st) => st.return !== undefined)) {
            const status = method === "POST" ? 201 : method === "DELETE" ? 204 : 200;
            steps.push({ id: "respond", say: `Return HTTP ${status} response`, return: status });
          }
        }
      }

      if (steps.length === 0) {
        const storeMatch = matchStoreTable(sys, meta?.path, t.group);
        if (storeMatch && method) {
          if (method === "GET") {
            steps.push({
              id: `read-${storeMatch.tableName.replace(/_/g, "-")}`,
              say: `Query ${storeMatch.tableName} from ${storeMatch.storeId.replace(/^store:/, "")}`,
              read: storeMatch.schemaId,
              from: storeMatch.storeId,
            });
          } else {
            const verb = method === "DELETE" ? "Delete" : method === "PATCH" || method === "PUT" ? "Update" : "Insert";
            steps.push({
              id: `write-${storeMatch.tableName.replace(/_/g, "-")}`,
              say: `${verb} ${storeMatch.tableName} in ${storeMatch.storeId.replace(/^store:/, "")}`,
              write: storeMatch.schemaId,
              to: storeMatch.storeId,
            });
          }
        } else {
          steps.push({
            id: "execute",
            say: meta?.summary ?? `Execute ${t.label}`,
          });
        }

        const fileAutoCalls = t.file ? autoCallsByFile.get(t.file) : undefined;
        if (fileAutoCalls && fileAutoCalls.length > 0) {
          for (const ac of fileAutoCalls) {
            steps.push({
              id: ac.stepId,
              say: ac.say,
              call: ac.endpointId,
            });
          }
        }

        if (t.kind === "http") {
          const status = method === "POST" ? 201 : method === "DELETE" ? 204 : 200;
          steps.push({
            id: "respond",
            say: `Return HTTP ${status} response`,
            return: status,
          });
        }
      }

      const cite_base = t.file ? buildCiteBase(t.file, resolved, comp.slug) : undefined;

      const handler: HandlerDef = {
        id: slug,
        on: t.id,
        summary: meta?.summary ?? `Handles ${t.label}.`,
        ...(cite_base ? { cite_base } : {}),
        ...(t.lines ? { cites: [`#L${t.lines[0]}`] } : {}),
        steps,
        ...(failures && failures.length > 0 ? { failures } : {}),
      };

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
      const targetFile = path.join(handlersDir, `${group}.yaml`);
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

      const existingOns = new Set((existingDoc.handlers ?? []).map((h) => h.on));
      const toAppend = newHandlers.filter((h) => !existingOns.has(h.on));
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

    return {
      component_id: comp.id,
      written: Boolean(opts.write),
      promoted_contracts: promotedContractsCount,
      promoted_screens: promotedScreensCount,
      created_count: files.reduce((n, f) => n + f.handlers_added.length, 0),
      files,
    };
  }
  return null;
}
