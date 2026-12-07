import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Box,
  ChevronDown,
  ChevronUp,
  Code2,
  Database,
  GitBranch,
  Globe,
  Layers,
  ListChecks,
  Lock,
  Map as MapIcon,
  MessageSquare,
  Radio,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type {
  BusinessRuleSpec,
  CacheAndEphemeralSpec,
  CapabilityChangeKind,
  CapabilitySemanticDiff,
  ComponentWorkSlice,
  ConceptLifecycle,
  DataAtRestSpec,
  DataSchemaChangeColumn,
  DesignInterfaceSpec,
  DomainConceptSpec,
  FieldDiffSpec,
  InMotionProjectionSpec,
  InterfaceDef,
  LoadedCapabilityPayload,
  LoadedComponent,
  LoadedExternal,
  LoadedSystem,
  ProjectionBoundaryCheckResult,
  SpacePayload,
  StoreFile,
  TopologyComponentSpec,
  WorkSliceApiChange,
  WorkSliceDataChange,
  WorkSliceEventChange,
} from "../../types";
import { getComponentRichEndpoints, getComponentScannedSurfaces, getStoreTables } from "../../utils/spaceLookup";
import { SystemMapCanvas } from "../SystemMapCanvas";
import { ApiReferenceView } from "../shared/ApiReferenceView";
import { DatabaseSchemaView, type DbColumnSpec, type DbTableSpec } from "../shared/DatabaseSchemaView";
import { StepTreeView, type ResolvedTarget } from "../shared/StepTreeView";
import {
  cleanFieldRef,
  humanizeId,
  humanizeProseIds,
  renderInlineText,
  resolveEntityMeta,
  type ResolvedEntityMeta,
} from "./humanize";
import { RevDeltaPill, RevTabSummaryStrip, RevWasNow } from "./RevisionDiffChrome";
import "./systems-data.css";

export interface SystemsAndDataViewProps {
  readonly space: SpacePayload;
  readonly capability: LoadedCapabilityPayload;
  readonly revDiff?: CapabilitySemanticDiff;
  readonly revAgainstLabel?: string;
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
  readonly onNavigateTab: (tab: string) => void;
}

const DOMAIN_MODELS_ID = "__domain_models__";

type ServiceSubTab = "work" | "api" | "data" | "events" | "logic";
type RailCategory = "service" | "store" | "cache" | "topic" | "domain";

interface RailItem {
  readonly id: string;
  readonly category: RailCategory;
  readonly name: string;
  readonly subtitle: string;
  readonly changeCount?: number;
  readonly changeKind?: CapabilityChangeKind;
  readonly meta?: ResolvedEntityMeta;
  readonly topoSpec?: TopologyComponentSpec;
  readonly slices?: readonly ComponentWorkSlice[];
  readonly atRestSpec?: DataAtRestSpec;
  readonly cacheSpec?: CacheAndEphemeralSpec;
  readonly topicProjections?: readonly InMotionProjectionSpec[];
}

function stripBackticks(raw: string | undefined | null): string {
  if (!raw) return "";
  return raw.replace(/`([^`]+)`/g, "$1").replace(/`/g, "").trim();
}

interface MergedApiDiffEntry {
  readonly key: string;
  readonly method: string;
  readonly path: string;
  readonly changeKind: CapabilityChangeKind;
  readonly summary?: string;
  readonly sliceNumber?: string;
  readonly requestFields: readonly FieldDiffSpec[];
  readonly responseFields: readonly FieldDiffSpec[];
  readonly requestExample?: string;
  readonly responseExample?: string;
  readonly idempotencyKey?: string;
  readonly errors?: readonly { readonly code: string | number; readonly meaning: string }[];
}

function normalizeChangeKind(kind?: CapabilityChangeKind): "added" | "modified" | "removed" | undefined {
  if (kind === "added" || kind === "modified" || kind === "removed") return kind;
  return undefined;
}

function formatDiffLabel(kind?: CapabilityChangeKind, longForm = false): string {
  if (kind === "added") return longForm ? "+ Added" : "+ Added";
  if (kind === "modified") return longForm ? "~ Updated" : "~ Updated";
  if (kind === "removed") return longForm ? "- Removed" : "- Removed";
  return "Touched";
}

function normalizeApiMethod(method?: string): string {
  const upper = (method ?? "API").trim().toUpperCase();
  if (upper === "RPC") return "GRPC";
  return upper;
}

function isGrpcPath(path: string, method?: string): boolean {
  const m = normalizeApiMethod(method);
  if (m === "GRPC") return true;
  return /^\/?[a-z0-9_.]+\.[A-Za-z0-9_]+\/[A-Za-z0-9_]+$/.test(path.trim());
}

function normalizeApiPathKey(path: string, method?: string): string {
  const clean = stripBackticks(path).trim();
  if (isGrpcPath(clean, method)) {
    return clean.replace(/^\/+/, "").toLowerCase();
  }
  return clean.replace(/\/+$/, "").toLowerCase() || "/";
}

function apiOpDedupeKey(method: string | undefined, path: string): string {
  const m = isGrpcPath(path, method) ? "GRPC" : normalizeApiMethod(method);
  return `${m} ${normalizeApiPathKey(path, m)}`;
}

function formatIsoDurations(text: string | undefined | null): string {
  if (!text) return "";
  return text.replace(
    /\bP(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?\b/g,
    (match, y?: string, mo?: string, w?: string, d?: string, h?: string, mi?: string, s?: string) => {
      const parts: string[] = [];
      if (y) parts.push(`${y} ${Number(y) === 1 ? "year" : "years"}`);
      if (mo) parts.push(`${mo} ${Number(mo) === 1 ? "month" : "months"}`);
      if (w) parts.push(`${w} ${Number(w) === 1 ? "week" : "weeks"}`);
      if (d) parts.push(`${d} ${Number(d) === 1 ? "day" : "days"}`);
      if (h) parts.push(`${h} ${Number(h) === 1 ? "hour" : "hours"}`);
      if (mi) parts.push(`${mi} ${Number(mi) === 1 ? "minute" : "minutes"}`);
      if (s) parts.push(`${s} ${Number(s) === 1 ? "second" : "seconds"}`);
      return parts.length > 0 ? parts.join(" ") : match;
    },
  );
}

function isPseudoTableName(name: string): boolean {
  const leaf = normalizeTableName(name);
  if (/entitytypeconfiguration$/i.test(leaf)) return true;
  if (/^(?:postgres|postgresql|sql|mysql|mariadb|sqlite|mongo|mongodb|redis|valkey|db)[-_]?db$/i.test(leaf)) return true;
  if (leaf === "__efmigrationshistory") return true;
  return false;
}

function parseFkTargetTable(ref?: string): string | undefined {
  if (!ref) return undefined;
  const trimmed = ref.trim();
  const beforeParen = trimmed.split("(")[0]!.trim();
  const parts = beforeParen
    .split(".")
    .map((p) => p.replace(/^["`\[]|["`\]]$/g, "").trim())
    .filter(Boolean);
  if (parts.length === 0) return undefined;
  if (trimmed.includes("(")) return parts[parts.length - 1]?.toLowerCase();
  return (parts.length >= 2 ? parts[parts.length - 2] : parts[0])?.toLowerCase();
}

/**
 * Filter a store's tables to those changed in this capability PLUS direct FK neighbor tables
 * so the ER Diagram shows a crystal-clear focused graph with full relationship context.
 */
function selectChangedTablesWithFkContext(tables: readonly DbTableSpec[]): {
  readonly changedCount: number;
  readonly focusedTables: readonly DbTableSpec[];
  readonly neighborCount: number;
} {
  const changedNorms = new Set<string>();
  for (const t of tables) {
    if (t.hasPlanChange || Boolean(t.diffKind)) {
      changedNorms.add(normalizeTableName(t.name));
    }
  }
  const changedCount = changedNorms.size;
  if (changedCount === 0 || changedCount >= tables.length) {
    return { changedCount, focusedTables: tables, neighborCount: 0 };
  }

  const neighborNorms = new Set<string>();
  for (const t of tables) {
    const tNorm = normalizeTableName(t.name);
    const isChanged = changedNorms.has(tNorm);
    for (const col of t.columns) {
      const target = col.refTable ? normalizeTableName(col.refTable) : parseFkTargetTable(col.references);
      if (!target || target === tNorm) continue;
      if (isChanged && !changedNorms.has(target)) {
        neighborNorms.add(target);
      } else if (!isChanged && changedNorms.has(target)) {
        neighborNorms.add(tNorm);
      }
    }
  }

  const focusedTables = tables.filter((t) => {
    const norm = normalizeTableName(t.name);
    return changedNorms.has(norm) || neighborNorms.has(norm);
  });
  return {
    changedCount,
    focusedTables,
    neighborCount: Math.max(0, focusedTables.length - changedCount),
  };
}

function normalizeTableName(raw: string): string {
  const cleaned = raw.trim().replace(/^table:/i, "").replace(/^["`\[]|["`\]]$/g, "");
  const dot = cleaned.lastIndexOf(".");
  return (dot >= 0 ? cleaned.slice(dot + 1) : cleaned).toLowerCase();
}

function parseMethodAndPath(raw: string): { method: string; path: string } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|GRPC|RPC)\s+(.+)$/i);
  if (match) {
    const rawMethod = match[1]!.toUpperCase();
    const path = match[2]!.trim();
    const method = isGrpcPath(path, rawMethod) ? "GRPC" : rawMethod;
    return { method, path };
  }
  return { method: "API", path: trimmed.startsWith("/") ? trimmed : humanizeId(trimmed) };
}

/** Detect whether an `in_motion` transport string describes an API, cache, or table read model rather than an async event stream. */
function isApiPayloadTransport(transport: string): boolean {
  const trimmed = transport.trim();
  if (trimmed.startsWith("topic:")) return false;
  if (trimmed.startsWith("endpoint:") || trimmed.startsWith("interface:") || trimmed.startsWith("cache:") || trimmed.startsWith("table:")) {
    return true;
  }
  if (/^(https?|rest|grpc|rpc|graphql|api|webhook|get|post|put|patch|delete|valkey|redis)\b/i.test(trimmed)) return true;
  if (/\b(json response|json body|http\s|rest\s|response payload|request payload|served via|table:|readchanges)\b/i.test(trimmed)) {
    return true;
  }
  if (/\s\/[a-z0-9_-]/i.test(trimmed)) return true;
  // Only classify prose transports as Event Streams when they actually mention a stream/topic/queue/broker
  if (!/\b(kafka|rabbitmq|pubsub|sqs|sns|nats|eventbridge|topic|stream|queue|event bus|broker)\b/i.test(trimmed)) {
    return true;
  }
  return false;
}

/** Match an `in_motion` transport string (e.g. `Kafka Topic 'orders'`) to a canonical modeled `topic:*` entity ID when one exists. */
function resolveCanonicalTopicId(
  transport: string,
  knownTopics: readonly { readonly id: string; readonly name: string }[],
): string {
  const trimmed = transport.trim();
  if (knownTopics.some((t) => t.id === trimmed)) return trimmed;

  const lower = trimmed.toLowerCase();
  // Check for quoted topic name like `Kafka Topic 'orders'` or `"orders"`
  const quotedMatch = trimmed.match(/['"`]([^'"`]+)['"`]/);
  const quotedSlug = quotedMatch?.[1]?.trim().toLowerCase();

  for (const t of knownTopics) {
    const slug = t.id.replace(/^topic:/, "").toLowerCase();
    const normName = t.name.toLowerCase();
    if (quotedSlug && (slug === quotedSlug || normName === quotedSlug || normName.includes(quotedSlug))) {
      return t.id;
    }
    if (lower === normName || lower === slug) return t.id;
    // Word-boundary match for topic slug inside transport prose (e.g. "kafka topic orders")
    if (slug.length >= 3 && new RegExp(`\\b${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(lower)) {
      return t.id;
    }
  }
  return trimmed;
}

function buildDiffMap(capability: LoadedCapabilityPayload): Map<string, "added" | "modified" | "removed"> {
  const map = new Map<string, "added" | "modified" | "removed">();
  for (const d of capability.diff ?? []) {
    map.set(d.entity_id, d.kind);
  }
  for (const tc of capability.topology?.components ?? []) {
    const k = normalizeChangeKind(tc.change_kind);
    if (k) map.set(tc.target, k);
  }
  for (const ar of capability.data?.at_rest ?? []) {
    const k = normalizeChangeKind(ar.change_kind);
    if (k && !map.has(ar.store)) map.set(ar.store, k);
  }
  for (const c of capability.data?.caches_and_ephemeral ?? []) {
    const k = normalizeChangeKind(c.change_kind);
    if (k && !map.has(c.id)) map.set(c.id, k);
  }
  for (const im of capability.data?.in_motion ?? []) {
    const k = normalizeChangeKind(im.change_kind);
    if (k && im.transport.startsWith("topic:") && !map.has(im.transport)) {
      map.set(im.transport, k);
    }
  }
  return map;
}

function findComponentOwnerStores(
  serviceId: string,
  afterSystems: readonly LoadedSystem[],
  capability: LoadedCapabilityPayload,
  topoSpec?: TopologyComponentSpec,
): readonly { storeId: string; store?: StoreFile; atRest?: DataAtRestSpec }[] {
  const result = new Map<string, { storeId: string; store?: StoreFile; atRest?: DataAtRestSpec }>();
  const atRestByStore = new Map<string, DataAtRestSpec>();
  for (const ar of capability.data?.at_rest ?? []) {
    atRestByStore.set(ar.store, ar);
    if (ar.owner === serviceId) {
      result.set(ar.store, { storeId: ar.store, atRest: ar });
    }
  }
  for (const sys of afterSystems) {
    for (const st of sys.stores) {
      if (st.owner === serviceId || result.has(st.id)) {
        const existing = result.get(st.id);
        result.set(st.id, {
          storeId: st.id,
          store: st,
          atRest: existing?.atRest ?? atRestByStore.get(st.id),
        });
      }
    }
  }
  for (const edge of capability.after_edges ?? []) {
    if (edge.from === serviceId && (edge.kind === "read" || edge.kind === "write") && edge.to.startsWith("store:")) {
      if (!result.has(edge.to)) {
        const store = afterSystems.flatMap((s) => s.stores).find((st) => st.id === edge.to);
        result.set(edge.to, { storeId: edge.to, store, atRest: atRestByStore.get(edge.to) });
      }
    }
  }
  for (const slice of topoSpec?.work_items ?? []) {
    for (const dc of slice.data_changes ?? []) {
      if (!result.has(dc.store)) {
        const store = afterSystems.flatMap((s) => s.stores).find((st) => st.id === dc.store);
        result.set(dc.store, { storeId: dc.store, store, atRest: atRestByStore.get(dc.store) });
      }
    }
  }
  return [...result.values()];
}

function findComponentCaches(
  serviceId: string,
  capability: LoadedCapabilityPayload,
): readonly CacheAndEphemeralSpec[] {
  const slug = serviceId.includes(":") ? serviceId.slice(serviceId.indexOf(":") + 1) : serviceId;
  return (capability.data?.caches_and_ephemeral ?? []).filter(
    (c) => c.where === serviceId || c.where.toLowerCase().includes(slug.toLowerCase()) || c.source_of_truth === serviceId,
  );
}

function findComponentInterfaces(
  serviceId: string,
  comp: LoadedComponent | undefined,
  capability: LoadedCapabilityPayload,
): readonly DesignInterfaceSpec[] {
  const compInterfaceIds = new Set((comp?.contracts.interfaces ?? []).map((i) => i.id));
  const compEndpointIds = new Set((comp?.contracts.interfaces ?? []).flatMap((i) => i.entries.map((e) => e.id)));
  const slug = serviceId.includes(":") ? serviceId.slice(serviceId.indexOf(":") + 1) : serviceId;
  return (capability.design?.interfaces ?? []).filter((iface) => {
    if (iface.owner === serviceId) return true;
    if (compInterfaceIds.has(iface.surface) || compEndpointIds.has(iface.surface)) return true;
    if (iface.surface.includes(slug)) return true;
    return false;
  });
}

function synthesizeWorkSlices(
  serviceId: string,
  meta: ResolvedEntityMeta,
  topoSpec: TopologyComponentSpec | undefined,
  capability: LoadedCapabilityPayload,
  afterSystems: readonly LoadedSystem[],
): readonly ComponentWorkSlice[] {
  if (topoSpec?.work_items && topoSpec.work_items.length > 0) {
    return topoSpec.work_items;
  }

  const slices: ComponentWorkSlice[] = [];
  let idx = 1;
  const nextNum = () => `1.${idx++}`;

  const designIfaces = findComponentInterfaces(serviceId, meta.component, capability);
  const matchingRules = (capability.topology?.business_rules ?? []).filter((r) => r.where === serviceId);
  const ownedStores = findComponentOwnerStores(serviceId, afterSystems, capability, topoSpec);
  const caches = findComponentCaches(serviceId, capability);

  // 1. API / Surface additions & modifications
  const apiChanges: WorkSliceApiChange[] = [];
  const seenApi = new Set<string>();

  for (const iface of designIfaces) {
    for (const op of iface.operations ?? []) {
      const rawMethod = (op.method ?? (op.rpc ? "GRPC" : "API")).toUpperCase();
      const path = op.path ?? op.rpc ?? humanizeId(iface.surface);
      const method = isGrpcPath(path, rawMethod) ? "GRPC" : rawMethod;
      const key = apiOpDedupeKey(method, path);
      if (seenApi.has(key)) continue;
      seenApi.add(key);
      apiChanges.push({
        surface: iface.surface,
        method,
        path,
        change_kind: op.change_kind ?? (topoSpec?.change_kind === "added" ? "added" : "modified"),
        summary: op.summary,
        request_fields: op.request_fields,
        response_fields: op.response_fields,
      });
    }
  }

  for (const rawSurf of topoSpec?.adds_surfaces ?? []) {
    const parsed = parseMethodAndPath(rawSurf);
    const key = apiOpDedupeKey(parsed.method, parsed.path);
    if (seenApi.has(key)) continue;
    seenApi.add(key);
    apiChanges.push({
      surface: rawSurf,
      method: parsed.method,
      path: parsed.path,
      change_kind: "added",
    });
  }

  for (const mod of topoSpec?.modifies_surfaces ?? []) {
    const parsed = parseMethodAndPath(mod.surface);
    const key = apiOpDedupeKey(parsed.method, parsed.path);
    if (seenApi.has(key)) continue;
    seenApi.add(key);
    apiChanges.push({
      surface: mod.surface,
      method: parsed.method,
      path: parsed.path,
      change_kind: "modified",
      summary: mod.summary,
    });
  }

  if (apiChanges.length > 0) {
    slices.push({
      number: nextNum(),
      title:
        apiChanges.length === 1
          ? `${apiChanges[0]!.change_kind === "added" ? "Add" : "Update"} ${apiChanges[0]!.method} ${apiChanges[0]!.path}`
          : `${topoSpec?.change_kind === "added" ? "Expose" : "Update"} ${apiChanges.length} API ${apiChanges.length === 1 ? "endpoint" : "endpoints"}`,
      summary:
        topoSpec?.summary ??
        `Implement the ${apiChanges.length} API surface ${apiChanges.length === 1 ? "change" : "changes"} owned by ${meta.name}.`,
      api_changes: apiChanges,
      logic_changes: matchingRules.length > 0 ? matchingRules.map((r) => r.logic) : undefined,
    });
  }

  // 2. Database & schema changes
  const dataChanges: WorkSliceDataChange[] = [];
  for (const entry of ownedStores) {
    const ar = entry.atRest;
    if (!ar) continue;
    for (const sc of ar.schema_changes ?? []) {
      const cols: FieldDiffSpec[] = [];
      for (const col of sc.add_columns ?? []) {
        cols.push({
          name: col.name,
          type: col.nullable ? `${col.type}?` : col.type,
          diff: "added",
          note: col.default !== undefined ? `default ${String(col.default)}` : undefined,
        });
      }
      for (const col of sc.columns ?? []) {
        if (typeof col === "string") {
          cols.push({ name: col, diff: ar.change_kind === "added" ? "added" : "modified" });
        } else {
          cols.push({
            name: col.name,
            type: col.nullable ? `${col.type}?` : col.type,
            diff: ar.change_kind === "added" ? "added" : "modified",
          });
        }
      }
      dataChanges.push({
        store: ar.store,
        table: sc.table,
        change_kind: sc.op === "create" || ar.change_kind === "added" ? "added" : "modified",
        summary: sc.realises ? `Persists ${humanizeId(sc.realises)}` : undefined,
        columns: cols.length > 0 ? cols : undefined,
      });
    }
    if ((ar.schema_changes?.length ?? 0) === 0 && (ar.tables?.length ?? 0) > 0) {
      for (const t of ar.tables ?? []) {
        dataChanges.push({
          store: ar.store,
          table: t.table,
          change_kind: ar.change_kind ?? "modified",
          summary: t.physical_notes ?? (t.realises ? `Persists ${humanizeId(t.realises)}` : undefined),
        });
      }
    }
  }

  if (dataChanges.length > 0 || caches.length > 0) {
    const logicNotes = caches.map(
      (c) => `Cache ${humanizeId(c.id)}: holds ${c.holds} (${c.ttl_and_invalidation}).`,
    );
    slices.push({
      number: nextNum(),
      title:
        dataChanges.length > 0 && caches.length > 0
          ? "Update persistence schema and caching"
          : dataChanges.length > 0
            ? `Update ${humanizeId(dataChanges[0]!.store)} schema`
            : `Configure ${humanizeId(caches[0]!.id)} cache`,
      summary:
        dataChanges.length > 0
          ? `Apply additive database schema updates across ${dataChanges.length} ${dataChanges.length === 1 ? "table" : "tables"} owned by ${meta.name}.`
          : `Introduce ephemeral cache state with clear invalidation and cold-start recovery.`,
      data_changes: dataChanges.length > 0 ? dataChanges : undefined,
      logic_changes: logicNotes.length > 0 ? logicNotes : undefined,
    });
  }

  // 3. Events & Projections
  const eventChanges: WorkSliceEventChange[] = [];
  const publishedTopics = new Set(
    (capability.after_edges ?? [])
      .filter((e) => e.from === serviceId && e.kind === "publish")
      .map((e) => e.to),
  );
  const consumedTopics = new Set(
    (capability.after_edges ?? [])
      .filter((e) => e.to === serviceId && e.kind === "consume")
      .map((e) => e.from),
  );

  for (const proj of capability.data?.in_motion ?? []) {
    const isPublisher = publishedTopics.has(proj.transport);
    const isConsumer = consumedTopics.has(proj.transport) || (proj.audience ?? []).includes(serviceId);
    if (!isPublisher && !isConsumer) continue;
    const fields: FieldDiffSpec[] = [
      ...(proj.fields ?? []).map((f) => ({
        name: f.name,
        type: f.type,
        diff: (proj.change_kind ?? "added") as CapabilityChangeKind,
        note: f.note,
      })),
      ...(proj.projects ?? []).flatMap((p) =>
        (p.omits ?? []).map((o) => ({
          name: o,
          diff: "removed" as CapabilityChangeKind,
          sensitivity: "secret" as const,
          note: "Stripped before publishing",
        })),
      ),
    ];
    eventChanges.push({
      topic: proj.transport,
      event: humanizeId(proj.id),
      direction: isPublisher ? "publishes" : "consumes",
      change_kind: proj.change_kind ?? "modified",
      summary: proj.compatibility ? `Compatibility: ${proj.compatibility}` : undefined,
      fields: fields.length > 0 ? fields : undefined,
    });
  }

  if (eventChanges.length > 0) {
    slices.push({
      number: nextNum(),
      title: `Update event stream ${eventChanges.length === 1 ? `(${eventChanges[0]!.event})` : "contracts"}`,
      summary: `Publish and consume updated event payloads while keeping sensitive fields off the wire.`,
      event_changes: eventChanges,
    });
  }

  // 4. Standalone business rules if no API slice attached them
  if (apiChanges.length === 0 && matchingRules.length > 0) {
    slices.push({
      number: nextNum(),
      title: "Enforce domain logic and validation rules",
      summary: `Apply ${matchingRules.length} business ${matchingRules.length === 1 ? "rule" : "rules"} within ${meta.name}.`,
      logic_changes: matchingRules.map((r) => r.logic),
    });
  }

  // 5. Fallback summary slice
  if (slices.length === 0 && (topoSpec?.summary || meta.summary)) {
    slices.push({
      number: nextNum(),
      title: `${topoSpec?.change_kind === "added" ? "Create" : "Update"} ${meta.name}`,
      summary: topoSpec?.summary ?? meta.summary ?? `Implement changes in ${meta.name}.`,
    });
  }

  return slices;
}

function buildMergedDbTables(
  afterSpace: SpacePayload,
  store: StoreFile | undefined,
  atRest: DataAtRestSpec | undefined,
  workDataChanges: readonly WorkSliceDataChange[],
  diffMap: ReadonlyMap<string, "added" | "modified" | "removed">,
): DbTableSpec[] {
  const baseTables: DbTableSpec[] = store ? getStoreTables(afterSpace, store, diffMap) : [];
  const byNorm = new Map<string, DbTableSpec>();
  for (const t of baseTables) {
    if (isPseudoTableName(t.name)) continue;
    byNorm.set(normalizeTableName(t.name), t);
  }

  const upsertColumns = (
    tableName: string,
    incomingCols: readonly DbColumnSpec[],
    defaultDiff?: "added" | "modified" | "removed",
  ) => {
    if (isPseudoTableName(tableName)) return;
    const norm = normalizeTableName(tableName);
    const existing = byNorm.get(norm);
    if (!existing) {
      byNorm.set(norm, {
        name: tableName,
        source: "authored",
        columns: incomingCols,
        hasPlanChange: incomingCols.some((c) => Boolean(c.diffKind)) || Boolean(defaultDiff),
        diffKind: defaultDiff,
      });
      return;
    }
    const mergedCols = [...existing.columns];
    const colIndexByName = new Map(mergedCols.map((c, i) => [c.name.toLowerCase(), i]));
    for (const col of incomingCols) {
      const idx = colIndexByName.get(col.name.toLowerCase());
      if (idx !== undefined) {
        mergedCols[idx] = {
          ...mergedCols[idx]!,
          type: col.type || mergedCols[idx]!.type,
          required: col.required ?? mergedCols[idx]!.required,
          notes: col.notes ?? mergedCols[idx]!.notes,
          diffKind: col.diffKind ?? mergedCols[idx]!.diffKind,
        };
      } else {
        colIndexByName.set(col.name.toLowerCase(), mergedCols.length);
        mergedCols.push(col);
      }
    }
    byNorm.set(norm, {
      ...existing,
      columns: mergedCols,
      hasPlanChange: existing.hasPlanChange || mergedCols.some((c) => Boolean(c.diffKind)) || Boolean(defaultDiff),
      diffKind: existing.diffKind ?? defaultDiff,
    });
  };

  if (atRest) {
    for (const sc of atRest.schema_changes ?? []) {
      const cols: DbColumnSpec[] = [];
      for (const c of sc.add_columns ?? []) {
        cols.push(schemaColToDbCol(c, "added"));
      }
      for (const c of sc.columns ?? []) {
        if (typeof c === "string") {
          cols.push({
            id: c,
            name: c,
            type: "column",
            diffKind: atRest.change_kind === "added" || sc.op === "create" ? "added" : "modified",
          });
        } else {
          cols.push(schemaColToDbCol(c, atRest.change_kind === "added" || sc.op === "create" ? "added" : "modified"));
        }
      }
      upsertColumns(sc.table, cols, atRest.change_kind === "added" || sc.op === "create" ? "added" : "modified");
    }
    for (const tbl of atRest.tables ?? []) {
      const norm = normalizeTableName(tbl.table);
      if (!byNorm.has(norm)) {
        upsertColumns(tbl.table, [], normalizeChangeKind(atRest.change_kind));
      }
    }
  }

  for (const dc of workDataChanges) {
    const cols: DbColumnSpec[] = (dc.columns ?? []).map((f) => ({
      id: f.name,
      name: f.name,
      type: f.type ?? "field",
      required: f.type ? !f.type.endsWith("?") : undefined,
      notes: f.note ? formatIsoDurations(f.note) : undefined,
      diffKind: normalizeChangeKind(f.diff),
    }));
    upsertColumns(dc.table, cols, normalizeChangeKind(dc.change_kind));
  }

  // Filter out ORM `*Entity` duplicate classes when the real SQL table (without `Entity` suffix) already exists
  const allNorms = new Set(byNorm.keys());
  return [...byNorm.values()]
    .filter((t) => {
      const norm = normalizeTableName(t.name);
      if (!t.hasPlanChange && !t.diffKind && norm.endsWith("entity") && norm.length > 6) {
        const base = norm.slice(0, -6);
        if (allNorms.has(base) || allNorms.has(`${base}s`)) return false;
      }
      return true;
    })
    .map((t) => ({
      ...t,
      schemaId: undefined,
      file: undefined,
    }))
    .sort((a, b) => Number(b.hasPlanChange) - Number(a.hasPlanChange) || a.name.localeCompare(b.name));
}

function schemaColToDbCol(c: DataSchemaChangeColumn, diffKind: "added" | "modified" | "removed"): DbColumnSpec {
  return {
    id: c.name,
    name: c.name,
    type: c.type,
    required: c.nullable === undefined ? undefined : !c.nullable,
    notes: c.default !== undefined ? `default ${String(c.default)}` : undefined,
    diffKind,
  };
}

function buildMergedApiDiffs(
  serviceId: string,
  meta: ResolvedEntityMeta,
  slices: readonly ComponentWorkSlice[],
  capability: LoadedCapabilityPayload,
): readonly MergedApiDiffEntry[] {
  const byKey = new Map<string, MergedApiDiffEntry>();

  for (const slice of slices) {
    for (const ac of slice.api_changes ?? []) {
      const rawMethod = (ac.method ?? "API").toUpperCase();
      const method = isGrpcPath(ac.path, rawMethod) ? "GRPC" : rawMethod;
      const key = apiOpDedupeKey(method, ac.path);
      const existing = byKey.get(key);
      if (existing) {
        byKey.set(key, {
          ...existing,
          summary: existing.summary ?? ac.summary,
          requestFields: existing.requestFields.length > 0 ? existing.requestFields : (ac.request_fields ?? []),
          responseFields: existing.responseFields.length > 0 ? existing.responseFields : (ac.response_fields ?? []),
        });
      } else {
        byKey.set(key, {
          key,
          method,
          path: ac.path,
          changeKind: ac.change_kind,
          summary: ac.summary,
          sliceNumber: slice.number,
          requestFields: ac.request_fields ?? [],
          responseFields: ac.response_fields ?? [],
        });
      }
    }
  }

  const designIfaces = findComponentInterfaces(serviceId, meta.component, capability);
  for (const iface of designIfaces) {
    for (const op of iface.operations ?? []) {
      const rawMethod = (op.method ?? (op.rpc ? "GRPC" : "API")).toUpperCase();
      const path = op.path ?? op.rpc ?? humanizeId(iface.surface);
      const method = isGrpcPath(path, rawMethod) ? "GRPC" : rawMethod;
      const key = apiOpDedupeKey(method, path);
      const existing = byKey.get(key);
      if (existing) {
        byKey.set(key, {
          ...existing,
          summary: existing.summary ?? op.summary,
          requestFields: existing.requestFields.length > 0 ? existing.requestFields : (op.request_fields ?? []),
          responseFields: existing.responseFields.length > 0 ? existing.responseFields : (op.response_fields ?? []),
          requestExample: op.request_example,
          responseExample: op.response_example,
          idempotencyKey: op.idempotency_key,
          errors: op.errors,
        });
      } else {
        byKey.set(key, {
          key,
          method,
          path,
          changeKind: op.change_kind ?? "modified",
          summary: op.summary,
          requestFields: op.request_fields ?? [],
          responseFields: op.response_fields ?? [],
          requestExample: op.request_example,
          responseExample: op.response_example,
          idempotencyKey: op.idempotency_key,
          errors: op.errors,
        });
      }
    }
  }

  return [...byKey.values()];
}

function buildSynthesizedInterfaces(
  comp: LoadedComponent | undefined,
  changedOps: readonly MergedApiDiffEntry[],
  diffMap: ReadonlyMap<string, "added" | "modified" | "removed">,
): { interfaces: readonly InterfaceDef[]; enhancedDiffMap: Map<string, "added" | "modified" | "removed"> } {
  const enhancedDiffMap = new Map(diffMap);
  const baseInterfaces = comp?.contracts.interfaces ?? [];
  const existingKeys = new Set<string>();

  for (const iface of baseInterfaces) {
    for (const ep of iface.entries) {
      const k = apiOpDedupeKey(ep.method ?? (iface.kind === "grpc" ? "GRPC" : "API"), `${iface.base_path ?? ""}${ep.path ?? ""}`);
      existingKeys.add(k);
      const matched = changedOps.find((o) => o.key === k);
      if (matched) {
        const dk = normalizeChangeKind(matched.changeKind);
        if (dk) enhancedDiffMap.set(ep.id, dk);
      }
    }
  }

  const extraEntries = changedOps
    .filter((op) => !existingKeys.has(op.key))
    .map((op, i) => {
      const id = `endpoint:proposed-${i}-${op.method.toLowerCase()}`;
      const dk = normalizeChangeKind(op.changeKind) ?? "added";
      enhancedDiffMap.set(id, dk);
      return {
        id,
        method: op.method,
        path: op.path,
        summary: op.summary,
      };
    });

  if (extraEntries.length === 0) {
    return { interfaces: baseInterfaces, enhancedDiffMap };
  }

  const proposedIface: InterfaceDef = {
    id: "interface:capability-proposed",
    kind: extraEntries.every((e) => e.method === "GRPC") ? "grpc" : "http",
    known_from: "capability",
    entries: extraEntries,
  };

  return {
    interfaces: [...baseInterfaces, proposedIface],
    enhancedDiffMap,
  };
}

// ── Reusable Visual Sub-Components ──────────────────────────────────────────

function DiffBadge({ kind, longLabel }: { kind?: CapabilityChangeKind; longLabel?: string }) {
  const cls = kind === "added" || kind === "modified" || kind === "removed" ? kind : "unchanged";
  return <span className={`sd-diff-badge ${cls}`}>{longLabel ?? formatDiffLabel(kind)}</span>;
}

function FieldDiffList({ fields, label }: { fields: readonly FieldDiffSpec[]; label?: string }) {
  if (fields.length === 0) return null;
  return (
    <div className="sd-diff-section">
      {label && <div className="sd-field-group-label">{label}</div>}
      <div className="sd-diff-table">
        {fields.map((f, idx) => {
          const cls = f.diff === "added" || f.diff === "modified" || f.diff === "removed" ? f.diff : "unchanged";
          const sign = f.diff === "added" ? "+" : f.diff === "modified" ? "~" : f.diff === "removed" ? "-" : "·";
          return (
            <div key={`${f.name}-${idx}`} className={`sd-diff-row ${cls}`}>
              <span className="sd-field-sign" aria-hidden="true">{sign}</span>
              <div className="sd-diff-field-main">
                <span className="sd-field-name">{stripBackticks(f.name)}</span>
                {f.type && <span className="sd-field-type-pill">{stripBackticks(f.type)}</span>}
                {f.sensitivity && (f.sensitivity === "secret" || f.sensitivity === "pii" || f.sensitivity === "internal") && (
                  <span className={`sd-sensitivity-pill ${f.sensitivity}`}>
                    {(f.sensitivity === "secret" || f.sensitivity === "pii") && <Lock size={9} />}
                    {f.sensitivity}
                  </span>
                )}
              </div>
              {f.note && <span className="sd-field-note">{renderInlineText(f.note)}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CacheSpecCard({
  cache,
  space,
  capability,
  onSelectTarget,
}: {
  cache: CacheAndEphemeralSpec;
  space: SpacePayload;
  capability: LoadedCapabilityPayload;
  onSelectTarget?: (id: string) => void;
}) {
  const whereMeta = resolveEntityMeta(space, capability, cache.where);
  const sotMeta = resolveEntityMeta(space, capability, cache.source_of_truth);
  return (
    <div className="sd-cache-card">
      <div className="sd-section-title">
        <span className="sd-section-title-left">
          <Zap size={15} style={{ color: "var(--amber)" }} />
          <span>{humanizeId(cache.id)}</span>
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {cache.key_pattern && <span className="sd-meta-pill mono">{cache.key_pattern}</span>}
          <DiffBadge kind={cache.change_kind ?? "added"} />
        </div>
      </div>

      <div className="sd-cache-grid">
        <div className="sd-cache-q">
          <span className="sd-cache-q-label">Where It Lives</span>
          <span className="sd-cache-q-value">
            {onSelectTarget ? (
              <button
                type="button"
                className="sd-meta-pill clickable"
                onClick={() => onSelectTarget(cache.where)}
              >
                {whereMeta.name}
              </button>
            ) : (
              whereMeta.name
            )}
          </span>
        </div>
        <div className="sd-cache-q">
          <span className="sd-cache-q-label">What It Holds</span>
          <span className="sd-cache-q-value">{renderInlineText(cache.holds)}</span>
        </div>
        <div className="sd-cache-q">
          <span className="sd-cache-q-label">Source of Truth</span>
          <span className="sd-cache-q-value">{sotMeta.name}</span>
        </div>
        <div className="sd-cache-q">
          <span className="sd-cache-q-label">TTL & Invalidation</span>
          <span className="sd-cache-q-value">{renderInlineText(cache.ttl_and_invalidation)}</span>
        </div>
        {cache.cold_start_recovery && (
          <div className="sd-cache-q">
            <span className="sd-cache-q-label">Cold-Start Recovery</span>
            <span className="sd-cache-q-value">{renderInlineText(cache.cold_start_recovery)}</span>
          </div>
        )}
        {cache.interaction && (
          <div className="sd-cache-q">
            <span className="sd-cache-q-label">Read / Write Pattern</span>
            <span className="sd-cache-q-value">{renderInlineText(cache.interaction)}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function formatCardinalityText(raw: string | readonly string[]): string {
  const joined: string = typeof raw === "string" ? raw : raw.join(" · ");
  return humanizeProseIds(joined)
    .replace(/\b([A-Z][a-z0-9]+)([A-Z][a-zA-Z0-9]+)\b/g, (_m, a: string, b: string) => `${a} ${b.replace(/([a-z0-9])([A-Z])/g, "$1 $2")}`);
}

function formatMutabilityLabel(raw: string): string {
  const clean = stripBackticks(raw).toLowerCase();
  if (clean === "mutable") return "Read / Write";
  if (clean === "append-only" || clean === "append_only") return "Append-only log";
  if (clean === "immutable") return "Immutable";
  return stripBackticks(raw);
}

function ProjectionCard({
  projection,
  check,
  space,
  capability,
  onSelectService,
}: {
  projection: InMotionProjectionSpec;
  check?: ProjectionBoundaryCheckResult;
  space: SpacePayload;
  capability: LoadedCapabilityPayload;
  onSelectService?: (serviceId: string) => void;
}) {
  const isApiPayload = isApiPayloadTransport(projection.transport);
  const knownTopics = [
    ...capability.after_systems.flatMap((s) => s.topics.map((t) => ({ id: t.id, name: t.name }))),
    ...space.unassigned_topics.map((t) => ({ id: t.id, name: t.name })),
  ];
  const canonicalTopicId = isApiPayload ? projection.transport : resolveCanonicalTopicId(projection.transport, knownTopics);
  const transportMeta = resolveEntityMeta(space, capability, canonicalTopicId);
  const transportDisplay = isApiPayload
    ? stripBackticks(humanizeProseIds(projection.transport))
    : stripBackticks(transportMeta.name);
  const rawFormatHint = !isApiPayload && projection.transport !== canonicalTopicId && projection.transport.includes("(")
    ? projection.transport.slice(projection.transport.indexOf("(")).replace(/[()]/g, "").trim()
    : undefined;

  // Resolve source Domain Concepts so we can enrich field types, sensitivities, and plain-English descriptions
  const conceptsById = new Map<string, DomainConceptSpec>();
  for (const c of capability.data?.domain_concepts ?? []) {
    conceptsById.set(c.id, c);
  }

  // Match any service work-slice `event_changes` touching this same stream/event
  const matchingEventChanges = !isApiPayload
    ? (capability.topology?.components ?? []).flatMap((comp) =>
        (comp.work_items ?? []).flatMap((sl) =>
          (sl.event_changes ?? [])
            .filter((ec) => resolveCanonicalTopicId(ec.topic, knownTopics) === canonicalTopicId)
            .map((ec) => ({
              ...ec,
              serviceId: comp.target,
              serviceName: stripBackticks(resolveEntityMeta(space, capability, comp.target).name),
              sliceNumber: sl.number,
            })),
        ),
      )
    : [];

  const edgePublishers = !isApiPayload
    ? (capability.after_edges ?? [])
        .filter((e) => e.to === canonicalTopicId && e.kind === "publish")
        .map((e) => [e.from, stripBackticks(resolveEntityMeta(space, capability, e.from).name)] as const)
    : [];
  const edgeConsumers = !isApiPayload
    ? (capability.after_edges ?? [])
        .filter(
          (e) =>
            (e.from === canonicalTopicId && e.kind === "consume") ||
            (e.to === canonicalTopicId && (e.kind === "consume" || e.kind === "subscribe")),
        )
        .map((e) => {
          const svcId = e.from === canonicalTopicId ? e.to : e.from;
          return [svcId, stripBackticks(resolveEntityMeta(space, capability, svcId).name)] as const;
        })
    : [];

  const publishers = Array.from(
    new Map([
      ...matchingEventChanges
        .filter((e) => e.direction === "publishes")
        .map((e) => [e.serviceId, e.serviceName] as const),
      ...edgePublishers,
    ]).entries(),
  );
  const consumers = Array.from(
    new Map([
      ...matchingEventChanges
        .filter((e) => e.direction === "consumes")
        .map((e) => [e.serviceId, e.serviceName] as const),
      ...edgeConsumers,
      ...(projection.audience ?? []).map((a) => {
        const m = resolveEntityMeta(space, capability, a);
        return [m.id, stripBackticks(m.name)] as const;
      }),
    ]).entries(),
  );

  const effectiveChangeKind: CapabilityChangeKind =
    projection.change_kind ??
    matchingEventChanges.find((e) => e.direction === "publishes")?.change_kind ??
    matchingEventChanges[0]?.change_kind ??
    "modified";

  // Build deduplicated, enriched payload field rows with types and diff markers
  const fieldRows: FieldDiffSpec[] = [];
  const seenFields = new Set<string>();
  const matchedEventFieldDiff = new Map<string, FieldDiffSpec>();
  for (const ec of matchingEventChanges) {
    for (const ef of ec.fields ?? []) {
      matchedEventFieldDiff.set(ef.name.toLowerCase(), ef);
      matchedEventFieldDiff.set(ef.name.replace(/_/g, "").toLowerCase(), ef);
    }
  }

  const pushField = (f: FieldDiffSpec) => {
    const cleanName = cleanFieldRef(f.name).field;
    const key = cleanName.toLowerCase();
    if (seenFields.has(key)) return;
    seenFields.add(key);
    fieldRows.push({ ...f, name: cleanName });
  };

  for (const f of projection.fields ?? []) {
    const matched = matchedEventFieldDiff.get(f.name.toLowerCase()) ?? matchedEventFieldDiff.get(f.name.replace(/_/g, "").toLowerCase());
    pushField({
      name: f.name,
      type: f.type ?? matched?.type,
      diff: matched?.diff ?? (effectiveChangeKind === "added" ? "added" : "modified"),
      note: f.note ?? matched?.note,
    });
  }

  const sourceModelNames: string[] = [];
  for (const src of projection.projects ?? []) {
    const concept = conceptsById.get(src.from);
    const modelName = concept?.name ?? humanizeId(src.from);
    if (modelName && !sourceModelNames.includes(modelName)) sourceModelNames.push(modelName);
    const attrMap = new Map<string, { type: string; sensitivity?: string; note?: string; isAdded?: boolean }>();
    for (const attr of concept?.attributes ?? []) {
      attrMap.set(attr.name.toLowerCase(), {
        type: attr.type,
        sensitivity: attr.sensitivity,
        note: attr.note,
        isAdded: concept?.change_kind === "added",
      });
    }
    for (const attr of concept?.added_attributes ?? []) {
      attrMap.set(attr.name.toLowerCase(), {
        type: attr.type,
        sensitivity: attr.sensitivity,
        note: attr.note,
        isAdded: true,
      });
    }

    for (const pick of src.picks ?? []) {
      const cleanPick = cleanFieldRef(pick).field;
      const attr = attrMap.get(cleanPick.toLowerCase());
      const matched =
        matchedEventFieldDiff.get(cleanPick.toLowerCase()) ??
        matchedEventFieldDiff.get(cleanPick.replace(/_/g, "").toLowerCase());
      const isExistingPayloadKey =
        projection.partition_key?.toLowerCase() === cleanPick.toLowerCase() ||
        cleanPick.toLowerCase() === "order_id" ||
        cleanPick.toLowerCase() === "store";
      const inferredDiff: CapabilityChangeKind =
        matched?.diff ??
        (effectiveChangeKind === "added" || attr?.isAdded
          ? "added"
          : !isExistingPayloadKey && effectiveChangeKind === "modified"
            ? "added"
            : "unchanged");
      pushField({
        name: cleanPick,
        type: matched?.type ?? attr?.type,
        diff: inferredDiff,
        note:
          matched?.note ??
          attr?.note ??
          (inferredDiff === "added" && effectiveChangeKind === "modified"
            ? `Added to payload from ${modelName}`
            : undefined),
      });
    }

    for (const compExpr of src.computed ?? []) {
      const eqIdx = compExpr.indexOf("=");
      const namePart = eqIdx > 0 ? compExpr.slice(0, eqIdx).trim() : compExpr.trim();
      const exprNote = eqIdx > 0 ? `Computed as \`${compExpr.slice(eqIdx + 1).trim()}\`` : "Computed field";
      pushField({
        name: namePart,
        type: "computed",
        diff: effectiveChangeKind === "added" ? "added" : "modified",
        note: exprNote,
      });
    }
  }

  // Deduplicate omitted / stripped fields cleanly (no raw `concept:foo.bar` IDs, no duplicates!)
  const omittedMap = new Map<string, { field: string; sensitivity?: "pii" | "secret" }>();
  const recordOmission = (rawRef: string) => {
    const { field } = cleanFieldRef(rawRef);
    const key = field.toLowerCase();
    if (!field || omittedMap.has(key)) return;
    let sens: "pii" | "secret" | undefined;
    for (const c of conceptsById.values()) {
      const hit = [...(c.attributes ?? []), ...(c.added_attributes ?? [])].find(
        (a) => a.name.toLowerCase() === key,
      );
      if (hit?.sensitivity === "pii" || hit?.sensitivity === "secret") {
        sens = hit.sensitivity;
        break;
      }
    }
    omittedMap.set(key, { field, sensitivity: sens });
  };
  for (const v of check?.verified_omissions ?? []) recordOmission(v);
  for (const p of projection.projects ?? []) {
    for (const o of p.omits ?? []) recordOmission(o);
  }
  const cleanOmissions = [...omittedMap.values()];

  // Synthesize a crystal-clear plain-English explanation of WHAT changes in this payload
  const publisherSummary = matchingEventChanges.find((e) => e.direction === "publishes" && e.summary)?.summary
    ?? matchingEventChanges.find((e) => Boolean(e.summary))?.summary;
  const plainChangeSummary = publisherSummary
    ? publisherSummary
    : effectiveChangeKind === "added"
      ? `Introduces the ${humanizeId(projection.id)} ${isApiPayload ? "response payload" : "event message"} on ${transportDisplay}${
          fieldRows.length > 0
            ? `, carrying ${fieldRows.slice(0, 4).map((f) => `\`${f.name}\``).join(", ")}${fieldRows.length > 4 ? ` (+${fieldRows.length - 4} more)` : ""}`
            : ""
        }.`
      : `Updates the ${isApiPayload ? "payload returned by" : "message sent on"} ${transportDisplay}${
          sourceModelNames.length > 0 ? ` with ${sourceModelNames.join(" & ")} data` : ""
        }${
          fieldRows.filter((f) => f.diff === "added").length > 0
            ? ` (adding ${fieldRows.filter((f) => f.diff === "added").map((f) => `\`${f.name}\``).join(", ")})`
            : fieldRows.length > 0
              ? ` (${fieldRows.map((f) => `\`${f.name}\``).join(", ")})`
              : ""
        }.`;

  return (
    <div className="sd-section-card">
      <div className="sd-section-title">
        <span className="sd-section-title-left">
          {isApiPayload ? (
            <Code2 size={15} style={{ color: "var(--accent)" }} />
          ) : (
            <Radio size={15} style={{ color: "var(--violet)" }} />
          )}
          <span>{humanizeId(projection.id)}</span>
          <span className="sd-meta-pill">
            {isApiPayload ? `API Payload · ${transportDisplay}` : `Stream · ${transportDisplay}`}
          </span>
          {rawFormatHint && <span className="sd-meta-pill">{stripBackticks(rawFormatHint)}</span>}
        </span>
        <DiffBadge kind={effectiveChangeKind} />
      </div>

      {/* Plain-English "What Changes" explanation */}
      <p className="sd-entity-summary" style={{ margin: 0 }}>
        {renderInlineText(plainChangeSummary)}
      </p>

      {/* Plain-English Flow & Delivery Guarantees */}
      {(publishers.length > 0 ||
        consumers.length > 0 ||
        projection.partition_key ||
        projection.ordering_key ||
        projection.idempotency_key ||
        projection.compatibility) && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {publishers.map(([svcId, svcName]) =>
            onSelectService ? (
              <button
                key={`pub-${svcId}`}
                type="button"
                className="sd-meta-pill clickable"
                onClick={() => onSelectService(svcId)}
              >
                Sent by {svcName}
              </button>
            ) : (
              <span key={`pub-${svcId}`} className="sd-meta-pill">
                Sent by {svcName}
              </span>
            ),
          )}
          {consumers.length > 0 && (
            <span className="sd-meta-pill">
              {isApiPayload ? "Read by" : "Consumed by"}: {consumers.map(([, name]) => name).join(", ")}
            </span>
          )}
          {(projection.partition_key ?? projection.ordering_key) && (
            <span className="sd-meta-pill">
              Ordered per <code style={{ fontFamily: "var(--mono)", fontSize: 11 }}>{projection.partition_key ?? projection.ordering_key}</code>
            </span>
          )}
          {projection.idempotency_key && (
            <span className="sd-meta-pill">
              Deduplicated by <code style={{ fontFamily: "var(--mono)", fontSize: 11 }}>{projection.idempotency_key}</code>
            </span>
          )}
          {projection.compatibility && (
            <span className="sd-meta-pill">{renderInlineText(projection.compatibility)}</span>
          )}
        </div>
      )}

      {/* Structured Payload Fields Diff Table */}
      {fieldRows.length > 0 && (
        <FieldDiffList
          fields={fieldRows}
          label={
            sourceModelNames.length > 0
              ? `Fields Sent in Payload (from ${sourceModelNames.join(" & ")})`
              : "Fields Sent in Payload"
          }
        />
      )}

      {/* Plain-English Privacy & Secret Guarantee */}
      {check && check.status === "fail" ? (
        <div className="sd-privacy-banner fail">
          <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>Sensitive data warning:</strong>{" "}
            {renderInlineText(check.issues.map((iss) => iss.message).join(" · "))}
          </div>
        </div>
      ) : cleanOmissions.length > 0 || projection.boundary_check ? (
        <div className="sd-privacy-banner pass">
          <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>Kept private (never sent in this payload):</strong>{" "}
            {cleanOmissions.length > 0 ? (
              <>
                {cleanOmissions.map((item, idx) => (
                  <span key={item.field}>
                    {idx > 0 && (idx === cleanOmissions.length - 1 ? (cleanOmissions.length > 2 ? ", and " : " and ") : ", ")}
                    <code
                      style={{
                        fontFamily: "var(--mono)",
                        fontSize: "0.88em",
                        padding: "1px 5px",
                        borderRadius: 4,
                        background: "rgba(16, 185, 129, 0.14)",
                      }}
                    >
                      {item.field}
                    </code>
                    {item.sensitivity && (
                      <span style={{ opacity: 0.82 }}>
                        {" "}({item.sensitivity === "pii" ? "PII" : "secret"})
                      </span>
                    )}
                  </span>
                ))}{" "}
                {cleanOmissions.length === 1 ? "is" : "are"} stripped before sending.
              </>
            ) : (
              renderInlineText(projection.boundary_check)
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function DomainConceptCard({
  concept,
  space,
  capability,
  onSelectOwner,
}: {
  concept: DomainConceptSpec;
  space: SpacePayload;
  capability: LoadedCapabilityPayload;
  onSelectOwner?: (id: string) => void;
}) {
  const ownerMeta = concept.owner ? resolveEntityMeta(space, capability, concept.owner) : null;
  const lifecycleObj: ConceptLifecycle | null =
    concept.lifecycle && typeof concept.lifecycle === "object" && !Array.isArray(concept.lifecycle)
      ? (concept.lifecycle as ConceptLifecycle)
      : null;
  const lifecycleStates: readonly string[] = lifecycleObj
    ? (lifecycleObj.states ?? [])
    : Array.isArray(concept.lifecycle)
      ? concept.lifecycle
      : typeof concept.lifecycle === "string"
        ? [concept.lifecycle]
        : [];
  const allAttributes = [
    ...(concept.attributes ?? []).map((a) => ({ ...a, isNew: concept.change_kind === "added" })),
    ...(concept.added_attributes ?? []).map((a) => ({ ...a, isNew: true })),
  ];

  return (
    <div className="sd-section-card">
      <div className="sd-section-title">
        <span className="sd-section-title-left">
          <BookOpen size={15} style={{ color: "var(--sky)" }} />
          <span>{concept.name ?? humanizeId(concept.id)}</span>
          {ownerMeta && (
            <button
              type="button"
              className="sd-meta-pill clickable"
              onClick={() => concept.owner && onSelectOwner?.(concept.owner)}
            >
              Owned by {ownerMeta.name}
            </button>
          )}
        </span>
        <DiffBadge kind={concept.change_kind ?? "modified"} />
      </div>

      {concept.summary && <p className="sd-entity-summary">{renderInlineText(concept.summary)}</p>}

      {(concept.identity || concept.cardinality) && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {concept.identity && (
            <span className="sd-meta-pill">
              Identified by: <code style={{ fontFamily: "var(--mono)", fontSize: 11 }}>{concept.identity}</code>
            </span>
          )}
          {concept.cardinality && (
            <span className="sd-meta-pill">
              Relationship: {formatCardinalityText(concept.cardinality)}
            </span>
          )}
        </div>
      )}

      {/* Lifecycle State Machine */}
      {(lifecycleStates.length > 0 || (lifecycleObj?.transitions?.length ?? 0) > 0) && (() => {
        const transitions = lifecycleObj?.transitions ?? [];
        const fromSet = new Set(transitions.map((tr) => tr.from.toUpperCase()));
        const terminalPattern = /^(CAPTURED|VOIDED|EXPIRED|DELIVERED|DEAD_LETTER|COMPLETED|CANCELLED|CANCELED|FAILED|REVOKED|DELETED|ARCHIVED|SIGNED|REJECTED|RELEASED|COMMITTED)$/i;
        const isTerminalState = (st: string) => {
          if (st === lifecycleObj?.initial) return false;
          if (transitions.length > 0) return !fromSet.has(st.toUpperCase());
          return terminalPattern.test(st);
        };
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="sd-field-group-label">Lifecycle States</div>
            {lifecycleStates.length > 0 && (
              <div className="sd-lifecycle-strip">
                {lifecycleStates.map((st) => {
                  const isInit = st === lifecycleObj?.initial;
                  const isTerm = isTerminalState(st);
                  return (
                    <span
                      key={st}
                      className={`sd-state-pill ${isInit ? "initial" : isTerm ? "terminal" : ""}`}
                      title={isInit ? "Initial state" : isTerm ? "Terminal state" : "Intermediate state"}
                    >
                      {st}
                      {isInit && <span className="sd-state-role">start</span>}
                      {isTerm && <span className="sd-state-role">end</span>}
                    </span>
                  );
                })}
              </div>
            )}
            {transitions.length > 0 && (
              <div className="sd-transition-list">
                {transitions.map((tr, i) => (
                  <div key={i} className="sd-transition-row">
                    <span className="sd-state-pill">{tr.from}</span>
                    <ArrowRight size={12} />
                    <span className="sd-state-pill">{tr.to}</span>
                    <span>on <strong>{renderInlineText(tr.on)}</strong></span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Attributes */}
      {allAttributes.length > 0 && (
        <div>
          <div className="sd-field-group-label">Domain Attributes</div>
          <div className="sd-field-diff-list">
            {allAttributes.map((attr, idx) => (
              <div
                key={`${attr.name}-${idx}`}
                className={`sd-field-diff-row ${attr.isNew ? "added" : ""}`}
              >
                {attr.isNew && <span className="sd-field-sign">+</span>}
                <span className="sd-field-name">{attr.name}</span>
                <span className="sd-field-type">{attr.type}</span>
                {attr.sensitivity && (
                  <span className={`sd-sensitivity-pill ${attr.sensitivity}`}>
                    {(attr.sensitivity === "secret" || attr.sensitivity === "pii") && <Lock size={9} />}
                    {attr.sensitivity}
                  </span>
                )}
                {attr.note && <span className="sd-field-note">{renderInlineText(attr.note)}</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Audience Split & Privacy Boundary */}
      {concept.audience_split && (
        <div className="sd-audience-grid">
          {(concept.audience_split.shareable_when_published?.length ?? 0) > 0 && (
            <div className="sd-audience-box">
              <div className="sd-field-group-label" style={{ margin: 0 }}>
                Shareable When Published
              </div>
              <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                {(concept.audience_split.shareable_when_published ?? []).map((f) => (
                  <span key={f} className="sd-meta-pill mono">{f}</span>
                ))}
              </div>
            </div>
          )}
          {(concept.audience_split.owner_private_always?.length ?? 0) > 0 && (
            <div className="sd-audience-box private">
              <div className="sd-field-group-label" style={{ margin: 0, color: "var(--rose-ink)" }}>
                Owner-Private Always (Never Leaked)
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                {(concept.audience_split.owner_private_always ?? []).map((pf) => (
                  <div key={pf.field} style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 12 }}>
                    <Lock size={11} style={{ color: "var(--rose-ink)" }} />
                    <span className="sd-field-name">{pf.field}</span>
                    <span className={`sd-sensitivity-pill ${pf.sensitivity}`}>{pf.sensitivity}</span>
                    {pf.note && <span style={{ color: "var(--text-muted)" }}>— {renderInlineText(pf.note)}</span>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Main Surface Component ──────────────────────────────────────────────────

export function SystemsAndDataView({
  space,
  capability,
  revDiff,
  revAgainstLabel,
  onOpenEntity,
  onNavigateTab,
}: SystemsAndDataViewProps) {
  const [mapOpen, setMapOpen] = useState(false);
  const [mapMode, setMapMode] = useState<"before" | "diff" | "after">("diff");
  const [topoScope, setTopoScope] = useState<"changed" | "all">("changed");
  const [railQuery, setRailQuery] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string>("");

  const sysDiff = revDiff?.system;
  const compDeltaById = useMemo(
    () => new Map((sysDiff?.components ?? []).map((c) => [c.id, c])),
    [sysDiff],
  );
  const storeDeltaById = useMemo(
    () => new Map((sysDiff?.at_rest ?? []).map((s) => [s.id, s])),
    [sysDiff],
  );
  const cacheDeltaById = useMemo(
    () => new Map((sysDiff?.caches ?? []).map((c) => [c.id, c])),
    [sysDiff],
  );
  const inMotionDeltaById = useMemo(
    () => new Map((sysDiff?.in_motion ?? []).map((p) => [p.id, p])),
    [sysDiff],
  );
  const ruleDeltas = sysDiff?.rules ?? [];
  const hasDomainModelDeltas = Boolean(
    sysDiff && (sysDiff.domain_concepts.length > 0 || sysDiff.in_motion.length > 0 || sysDiff.rules.length > 0),
  );
  const [subTab, setSubTab] = useState<ServiceSubTab>("work");
  const [apiFilterMode, setApiFilterMode] = useState<"changed" | "full">("changed");
  const [apiSearch, setApiSearch] = useState("");
  const [dbViewMode, setDbViewMode] = useState<"tables" | "er">("tables");
  const [dbTableScope, setDbTableScope] = useState<"changed" | "all">("changed");
  const [selectedTableName, setSelectedTableName] = useState<string | undefined>(undefined);

  const afterSpace = useMemo<SpacePayload>(
    () => ({
      ...space,
      systems: capability.after_systems,
      edges: capability.after_edges,
    }),
    [space, capability.after_systems, capability.after_edges],
  );

  const diffMap = useMemo(() => buildDiffMap(capability), [capability]);

  const projectionCheckById = useMemo(() => {
    const m = new Map<string, ProjectionBoundaryCheckResult>();
    for (const pc of capability.projection_checks ?? []) {
      m.set(pc.projection_id, pc);
    }
    return m;
  }, [capability.projection_checks]);

  // Build unified Left Rail items: Services -> Databases & Caches -> Event Streams -> Domain & Info Models
  const { serviceItems, storeAndCacheItems, topicItems, allRailItems, overviewStats } = useMemo(() => {
    const services: RailItem[] = [];
    const seenServiceIds = new Set<string>();

    // 1. Services, apps, modules from topology.components
    for (const tc of capability.topology?.components ?? []) {
      if (tc.target.startsWith("store:") || tc.target.startsWith("topic:") || tc.target.startsWith("cache:")) {
        continue;
      }
      if (seenServiceIds.has(tc.target)) continue;
      seenServiceIds.add(tc.target);
      const meta = resolveEntityMeta(space, capability, tc.target);
      const slices = synthesizeWorkSlices(tc.target, meta, tc, capability, capability.after_systems);
      const totalChanges = slices.reduce(
        (sum, sl) =>
          sum +
          (sl.api_changes?.length ?? 0) +
          (sl.data_changes?.length ?? 0) +
          (sl.event_changes?.length ?? 0) +
          (sl.logic_changes?.length ?? 0),
        0,
      );
      services.push({
        id: tc.target,
        category: "service",
        name: stripBackticks(meta.name),
        subtitle: stripBackticks(meta.subtitle),
        changeCount: totalChanges > 0 ? totalChanges : slices.length,
        changeKind: tc.change_kind,
        meta,
        topoSpec: tc,
        slices,
      });
    }

    // 2. Databases / Stores
    const infra: RailItem[] = [];
    const seenStoreIds = new Set<string>();
    const atRestByStore = new Map<string, DataAtRestSpec>();
    for (const ar of capability.data?.at_rest ?? []) {
      atRestByStore.set(ar.store, ar);
    }

    const addStore = (storeId: string, changeKind?: CapabilityChangeKind) => {
      if (seenStoreIds.has(storeId)) return;
      seenStoreIds.add(storeId);
      const meta = resolveEntityMeta(space, capability, storeId);
      const ar = atRestByStore.get(storeId);
      const schemaChangeCount =
        (ar?.schema_changes?.length ?? 0) + (ar?.tables?.length ?? 0) + (ar?.expand_changes?.length ?? 0);
      infra.push({
        id: storeId,
        category: "store",
        name: stripBackticks(meta.name),
        subtitle: stripBackticks(ar?.tech ?? meta.subtitle),
        changeCount: schemaChangeCount > 0 ? schemaChangeCount : undefined,
        changeKind: changeKind ?? ar?.change_kind ?? meta.changeKind,
        meta,
        atRestSpec: ar,
      });
    };

    for (const ar of capability.data?.at_rest ?? []) {
      addStore(ar.store, ar.change_kind);
    }
    for (const tc of capability.topology?.components ?? []) {
      if (tc.target.startsWith("store:")) addStore(tc.target, tc.change_kind);
      for (const sl of tc.work_items ?? []) {
        for (const dc of sl.data_changes ?? []) addStore(dc.store, dc.change_kind);
      }
    }

    // 3. Caches
    for (const cache of capability.data?.caches_and_ephemeral ?? []) {
      const meta = resolveEntityMeta(space, capability, cache.id);
      infra.push({
        id: cache.id,
        category: "cache",
        name: stripBackticks(meta.name),
        subtitle: stripBackticks(`Cache · ${resolveEntityMeta(space, capability, cache.where).name}`),
        changeCount: 1,
        changeKind: cache.change_kind ?? "added",
        meta,
        cacheSpec: cache,
      });
    }

    // 4. Event Streams / Topics (deduplicated against modeled topics; HTTP/REST API payloads excluded from Event Streams rail)
    const knownTopics: Array<{ id: string; name: string }> = [
      ...capability.after_systems.flatMap((s) => s.topics.map((t) => ({ id: t.id, name: t.name }))),
      ...space.unassigned_topics.map((t) => ({ id: t.id, name: t.name })),
    ];
    for (const tc of capability.topology?.components ?? []) {
      if (tc.target.startsWith("topic:") && !knownTopics.some((t) => t.id === tc.target)) {
        knownTopics.push({ id: tc.target, name: tc.title ?? humanizeId(tc.target) });
      }
      for (const sl of tc.work_items ?? []) {
        for (const ec of sl.event_changes ?? []) {
          if (ec.topic.startsWith("topic:") && !knownTopics.some((t) => t.id === ec.topic)) {
            knownTopics.push({ id: ec.topic, name: humanizeId(ec.topic) });
          }
        }
      }
    }

    const projectionsByTopic = new Map<string, InMotionProjectionSpec[]>();
    for (const proj of capability.data?.in_motion ?? []) {
      if (isApiPayloadTransport(proj.transport)) continue;
      const canonicalId = resolveCanonicalTopicId(proj.transport, knownTopics);
      const arr = projectionsByTopic.get(canonicalId) ?? [];
      arr.push(proj);
      projectionsByTopic.set(canonicalId, arr);
    }

    const seenTopicIds = new Set<string>();
    const addTopic = (rawTopicId: string, changeKind?: CapabilityChangeKind) => {
      if (isApiPayloadTransport(rawTopicId)) return;
      const topicId = resolveCanonicalTopicId(rawTopicId, knownTopics);
      if (seenTopicIds.has(topicId)) return;
      seenTopicIds.add(topicId);
      const meta = resolveEntityMeta(space, capability, topicId);
      const projs = projectionsByTopic.get(topicId) ?? [];
      infra.push({
        id: topicId,
        category: "topic",
        name: stripBackticks(meta.name),
        subtitle: stripBackticks(meta.subtitle),
        changeCount: projs.length > 0 ? projs.length : undefined,
        changeKind: changeKind ?? projs[0]?.change_kind ?? meta.changeKind,
        meta,
        topicProjections: projs,
      });
    };

    for (const tc of capability.topology?.components ?? []) {
      if (tc.target.startsWith("topic:")) addTopic(tc.target, tc.change_kind);
      for (const sl of tc.work_items ?? []) {
        for (const ec of sl.event_changes ?? []) addTopic(ec.topic, ec.change_kind);
      }
    }
    for (const topicId of projectionsByTopic.keys()) {
      addTopic(topicId);
    }

    const countByDiff = (items: readonly RailItem[]) => ({
      total: items.length,
      added: items.filter((i) => i.changeKind === "added").length,
      modified: items.filter((i) => i.changeKind === "modified").length,
      removed: items.filter((i) => i.changeKind === "removed").length,
    });

    const storesAndCaches = infra.filter((i) => i.category === "store" || i.category === "cache");
    const topics = infra.filter((i) => i.category === "topic");

    return {
      serviceItems: services,
      storeAndCacheItems: storesAndCaches,
      topicItems: topics,
      allRailItems: [...services, ...storesAndCaches, ...topics],
      overviewStats: {
        services: countByDiff(services),
        storesAndCaches: countByDiff(storesAndCaches),
        topics: countByDiff(topics),
        concepts: capability.data?.domain_concepts?.length ?? 0,
      },
    };
  }, [space, capability]);

  // Listen for cross-tab service/slice jump targets (e.g. clicking "Slice 1.1" in 5. Delivery & Rollout)
  useEffect(() => {
    const applyTarget = (raw: unknown) => {
      if (!raw) return;
      let targetId: string | undefined;
      if (typeof raw === "string") {
        try {
          const parsed = JSON.parse(raw) as { targetId?: string };
          targetId = parsed?.targetId ?? raw;
        } catch {
          targetId = raw;
        }
      } else if (typeof raw === "object" && "targetId" in raw) {
        targetId = String((raw as { targetId?: unknown }).targetId ?? "");
      }
      if (targetId && allRailItems.some((item) => item.id === targetId)) {
        setSelectedId(targetId);
        setSubTab("work");
        setDbTableScope("changed");
        try {
          sessionStorage.removeItem("gw-cap-systems-target");
        } catch {
          // ignore
        }
      }
    };

    try {
      const pending = sessionStorage.getItem("gw-cap-systems-target");
      if (pending) applyTarget(pending);
    } catch {
      // ignore
    }

    const onTargetEvent = (ev: Event) => {
      applyTarget((ev as CustomEvent).detail);
    };
    window.addEventListener("gw-cap-systems-target", onTargetEvent);
    return () => window.removeEventListener("gw-cap-systems-target", onTargetEvent);
  }, [allRailItems]);

  // Default selection to first service, or first infra item, or domain models
  useEffect(() => {
    const valid =
      selectedId === DOMAIN_MODELS_ID || allRailItems.some((item) => item.id === selectedId);
    if (!valid) {
      setSelectedId(serviceItems[0]?.id ?? storeAndCacheItems[0]?.id ?? topicItems[0]?.id ?? DOMAIN_MODELS_ID);
      setSubTab("work");
      setDbTableScope("changed");
    }
  }, [capability.id, allRailItems, serviceItems, storeAndCacheItems, topicItems, selectedId]);

  // Auto-expand systems containing touched components in Topology Map
  const initialExpandedSystems = useMemo(() => {
    const set = new Set<string>();
    const touchedIds = new Set(allRailItems.map((i) => i.id));
    for (const sys of capability.after_systems) {
      if (
        sys.components.some((c) => touchedIds.has(c.id)) ||
        sys.stores.some((st) => touchedIds.has(st.id)) ||
        sys.topics.some((tp) => touchedIds.has(tp.id))
      ) {
        set.add(sys.id);
      }
    }
    return set;
  }, [capability.after_systems, allRailItems]);

  const [expandedSystems, setExpandedSystems] = useState<ReadonlySet<string>>(initialExpandedSystems);
  useEffect(() => {
    setExpandedSystems(initialExpandedSystems);
  }, [initialExpandedSystems]);

  // Synthesize humanized external entries for any `external:*` referenced in edges/topology that is missing from `space.externals`
  const mergedExternals = useMemo<readonly LoadedExternal[]>(() => {
    const byId = new Map<string, LoadedExternal>(space.externals.map((e) => [e.id, e]));
    const maybeAdd = (id: string) => {
      if (!id.startsWith("external:") || byId.has(id)) return;
      const slug = id.slice("external:".length);
      byId.set(id, {
        id,
        slug,
        external: {
          id,
          name: humanizeId(id),
          summary: "External system referenced by this capability.",
        },
        contracts: {},
      });
    };
    for (const e of capability.after_edges ?? []) {
      maybeAdd(e.from);
      maybeAdd(e.to);
    }
    for (const e of space.edges ?? []) {
      maybeAdd(e.from);
      maybeAdd(e.to);
    }
    for (const tc of capability.topology?.components ?? []) {
      maybeAdd(tc.target);
    }
    return [...byId.values()];
  }, [space.externals, space.edges, capability.after_edges, capability.topology]);

  const rawTopoSystems = mapMode === "before" ? space.systems : capability.after_systems;
  const hasUntouchedSystems = initialExpandedSystems.size > 0 && rawTopoSystems.length > initialExpandedSystems.size;
  const visibleTopoSystems = useMemo(() => {
    if (topoScope === "changed" && hasUntouchedSystems) {
      return rawTopoSystems.filter((s) => initialExpandedSystems.has(s.id));
    }
    return rawTopoSystems;
  }, [topoScope, hasUntouchedSystems, rawTopoSystems, initialExpandedSystems]);

  const visibleTopoEdges = useMemo(() => {
    const allEdges = mapMode === "before" ? space.edges : capability.after_edges;
    if (topoScope !== "changed" || !hasUntouchedSystems) return allEdges;
    const allowedEntityIds = new Set<string>();
    for (const sys of visibleTopoSystems) {
      allowedEntityIds.add(sys.id);
      for (const c of sys.components) allowedEntityIds.add(c.id);
      for (const st of sys.stores) allowedEntityIds.add(st.id);
      for (const tp of sys.topics) allowedEntityIds.add(tp.id);
    }
    for (const ext of mergedExternals) allowedEntityIds.add(ext.id);
    for (const st of space.unassigned_stores) allowedEntityIds.add(st.id);
    for (const tp of space.unassigned_topics) allowedEntityIds.add(tp.id);
    return allEdges.filter((e) => allowedEntityIds.has(e.from) && allowedEntityIds.has(e.to));
  }, [mapMode, space.edges, capability.after_edges, topoScope, hasUntouchedSystems, visibleTopoSystems, mergedExternals, space.unassigned_stores, space.unassigned_topics]);

  const activeItem = useMemo(
    () => allRailItems.find((i) => i.id === selectedId) ?? null,
    [allRailItems, selectedId],
  );

  const filteredServices = useMemo(() => {
    const q = railQuery.trim().toLowerCase();
    return serviceItems.filter((i) => {
      if (changedOnly && sysDiff && !compDeltaById.has(i.id)) return false;
      if (!q) return true;
      return i.name.toLowerCase().includes(q) || i.subtitle.toLowerCase().includes(q);
    });
  }, [serviceItems, railQuery, changedOnly, sysDiff, compDeltaById]);

  const filteredStoresAndCaches = useMemo(() => {
    const q = railQuery.trim().toLowerCase();
    return storeAndCacheItems.filter((i) => {
      if (changedOnly && sysDiff && !storeDeltaById.has(i.id) && !cacheDeltaById.has(i.id)) return false;
      if (!q) return true;
      return i.name.toLowerCase().includes(q) || i.subtitle.toLowerCase().includes(q);
    });
  }, [storeAndCacheItems, railQuery, changedOnly, sysDiff, storeDeltaById, cacheDeltaById]);

  const filteredTopics = useMemo(() => {
    const q = railQuery.trim().toLowerCase();
    return topicItems.filter((i) => {
      if (
        changedOnly &&
        sysDiff &&
        !(i.topicProjections ?? []).some((p) => inMotionDeltaById.has(p.id))
      ) {
        return false;
      }
      if (!q) return true;
      return i.name.toLowerCase().includes(q) || i.subtitle.toLowerCase().includes(q);
    });
  }, [topicItems, railQuery, changedOnly, sysDiff, inMotionDeltaById]);

  const selectItem = (id: string) => {
    setSelectedId(id);
    setSubTab("work");
    setApiFilterMode("changed");
    setApiSearch("");
    setDbTableScope("changed");
    setSelectedTableName(undefined);
  };

  // Handle clicking a node on the embedded SystemMapCanvas
  const handleMapSelect = (nodeId: string) => {
    if (allRailItems.some((item) => item.id === nodeId)) {
      selectItem(nodeId);
    }
  };

  // Derived data for the currently selected Service
  const serviceDetail = useMemo(() => {
    if (!activeItem || activeItem.category !== "service" || !activeItem.meta) return null;
    const meta = activeItem.meta;
    const slices = activeItem.slices ?? [];
    const changedApiOps = buildMergedApiDiffs(activeItem.id, meta, slices, capability);

    const richEndpoints =
      meta.system && meta.component
        ? getComponentRichEndpoints(afterSpace, meta.system, meta.component, diffMap)
        : null;
    const scannedSurfaces =
      meta.system && meta.component
        ? getComponentScannedSurfaces(afterSpace, meta.system, meta.component)
        : [];
    const { interfaces: mergedInterfaces, enhancedDiffMap } = buildSynthesizedInterfaces(
      meta.component,
      changedApiOps,
      diffMap,
    );

    // Deduplicate baseline endpoints + changedApiOps so fullApiCount reflects unique endpoints
    const uniqueFullKeys = new Set<string>();
    for (const op of changedApiOps) uniqueFullKeys.add(op.key);
    for (const iface of mergedInterfaces) {
      for (const ep of iface.entries) {
        const rawPath = `${iface.base_path ?? ""}${ep.path ?? ""}` || ep.id;
        uniqueFullKeys.add(apiOpDedupeKey(ep.method ?? (iface.kind === "grpc" ? "GRPC" : "API"), rawPath));
      }
    }
    const fullApiCount = Math.max(uniqueFullKeys.size, changedApiOps.length, richEndpoints?.displayCount ? Math.min(richEndpoints.displayCount, uniqueFullKeys.size || richEndpoints.displayCount) : 0);

    const ownedStores = findComponentOwnerStores(
      activeItem.id,
      capability.after_systems,
      capability,
      activeItem.topoSpec,
    );
    const workDataChanges = slices.flatMap((s) => s.data_changes ?? []);
    const mergedTablesByStore = ownedStores.map((entry) => ({
      ...entry,
      meta: resolveEntityMeta(space, capability, entry.storeId),
      tables: buildMergedDbTables(
        afterSpace,
        entry.store,
        entry.atRest,
        workDataChanges.filter((dc) => dc.store === entry.storeId),
        diffMap,
      ),
    }));

    const caches = findComponentCaches(activeItem.id, capability);

    const workEventChanges = slices.flatMap((s) =>
      (s.event_changes ?? []).map((ec) => ({ ...ec, sliceNumber: s.number })),
    );
    const serviceTopicIds = new Set<string>(workEventChanges.map((ec) => ec.topic));
    for (const edge of capability.after_edges ?? []) {
      if (edge.from === activeItem.id && edge.kind === "publish") serviceTopicIds.add(edge.to);
      if (edge.to === activeItem.id && edge.kind === "consume") serviceTopicIds.add(edge.from);
    }
    const knownTopics = [
      ...capability.after_systems.flatMap((s) => s.topics.map((t) => ({ id: t.id, name: t.name }))),
      ...space.unassigned_topics.map((t) => ({ id: t.id, name: t.name })),
    ];
    const relatedProjections = (capability.data?.in_motion ?? []).filter((p) => {
      if (isApiPayloadTransport(p.transport)) return false;
      const canonical = resolveCanonicalTopicId(p.transport, knownTopics);
      const normalizedAudienceIds = (p.audience ?? []).map((a) => resolveEntityMeta(space, capability, a).id);
      return (
        serviceTopicIds.has(p.transport) ||
        serviceTopicIds.has(canonical) ||
        normalizedAudienceIds.includes(activeItem.id)
      );
    });
    const coveredProjectionTopics = new Set<string>(
      relatedProjections.map((p) => resolveCanonicalTopicId(p.transport, knownTopics)),
    );
    const standaloneWorkEventChanges = workEventChanges.filter(
      (ec) => !coveredProjectionTopics.has(resolveCanonicalTopicId(ec.topic, knownTopics)),
    );

    const rules: readonly BusinessRuleSpec[] = (capability.topology?.business_rules ?? []).filter(
      (r) => r.where === activeItem.id,
    );
    const handlers = meta.component?.handlers.handlers ?? [];

    // Synthesize Capability Logic & Business Rules from business_rules, work_items[].logic_changes, and API/event changes
    const capabilityLogicItems: Array<{ id: string; badge: string; title?: string; body: string }> = [];
    const seenLogic = new Set<string>();
    for (const r of rules) {
      const key = r.logic.trim().toLowerCase();
      if (seenLogic.has(key)) continue;
      seenLogic.add(key);
      capabilityLogicItems.push({ id: `rule-${r.id}`, badge: "Business Rule", body: r.logic });
    }
    for (const sl of slices) {
      for (const [idx, line] of (sl.logic_changes ?? []).entries()) {
        const key = line.trim().toLowerCase();
        if (seenLogic.has(key)) continue;
        seenLogic.add(key);
        capabilityLogicItems.push({
          id: `slice-${sl.number}-logic-${idx}`,
          badge: `Slice ${sl.number}`,
          title: sl.title,
          body: line,
        });
      }
    }
    if (capabilityLogicItems.length === 0) {
      for (const op of changedApiOps) {
        if (op.summary) {
          capabilityLogicItems.push({
            id: `api-${op.key}`,
            badge: `${op.method} ${op.path}`,
            body: op.summary,
          });
        }
      }
      for (const ec of workEventChanges) {
        if (ec.summary) {
          capabilityLogicItems.push({
            id: `ev-${ec.topic}-${ec.event}`,
            badge: `${ec.direction === "publishes" ? "Publishes" : "Consumes"} ${ec.event}`,
            body: ec.summary,
          });
        }
      }
    }

    return {
      meta,
      slices,
      changedApiOps,
      richEndpoints,
      scannedSurfaces,
      mergedInterfaces,
      enhancedDiffMap,
      fullApiCount,
      mergedTablesByStore,
      caches,
      workEventChanges: standaloneWorkEventChanges,
      relatedProjections,
      rules,
      capabilityLogicItems,
      handlers,
    };
  }, [activeItem, afterSpace, capability, diffMap, space]);

  // Derived tables when a Store is selected directly in the left rail
  const selectedStoreDetail = useMemo(() => {
    if (!activeItem || activeItem.category !== "store" || !activeItem.meta) return null;
    const allWorkDataChanges = (capability.topology?.components ?? [])
      .flatMap((c) => c.work_items ?? [])
      .flatMap((s) => s.data_changes ?? [])
      .filter((dc) => dc.store === activeItem.id);
    const tables = buildMergedDbTables(
      afterSpace,
      activeItem.meta.store,
      activeItem.atRestSpec,
      allWorkDataChanges,
      diffMap,
    );
    const ownerId = activeItem.atRestSpec?.owner ?? activeItem.meta.store?.owner;
    const ownerMeta = ownerId && ownerId !== "unknown" ? resolveEntityMeta(space, capability, ownerId) : null;
    return { tables, ownerId, ownerMeta };
  }, [activeItem, afterSpace, capability, diffMap, space]);

  // Derived events when a Topic is selected directly in the left rail
  const selectedTopicDetail = useMemo(() => {
    if (!activeItem || activeItem.category !== "topic" || !activeItem.meta) return null;
    const workEvents = (capability.topology?.components ?? []).flatMap((c) =>
      (c.work_items ?? []).flatMap((sl) =>
        (sl.event_changes ?? [])
          .filter((ec) => ec.topic === activeItem.id)
          .map((ec) => ({
            ...ec,
            serviceId: c.target,
            serviceName: resolveEntityMeta(space, capability, c.target).name,
            sliceNumber: sl.number,
          })),
      ),
    );
    return {
      projections: activeItem.topicProjections ?? [],
      workEvents,
      modeledMessages: activeItem.meta.topic?.messages ?? [],
    };
  }, [activeItem, capability, space]);

  const resolveStepTarget = (id: string, kind: ResolvedTarget["kind"]): ResolvedTarget => {
    const m = resolveEntityMeta(space, capability, id);
    const rawLabel = m.name;
    const label =
      rawLabel.includes("-") && !rawLabel.includes(" ") && !rawLabel.startsWith("/")
        ? humanizeId(rawLabel)
        : rawLabel;
    const rawOwner = m.system?.system.name ?? m.subtitle;
    const owner =
      rawOwner && rawOwner.includes("-") && !rawOwner.includes(" ")
        ? humanizeId(rawOwner)
        : rawOwner;
    return {
      id,
      owner,
      label,
      kind,
    };
  };

  return (
    <div className="sd-root">
      {/* ── 1. Top Topology & Diff Overview Strip ─────────────────────────── */}
      <div className="sd-overview-strip">
        <div className="sd-overview-metrics">
          <div className="sd-metric-pill">
            <Server size={13} style={{ color: "var(--accent)" }} />
            <strong>{overviewStats.services.total}</strong>
            <span>Services & Apps</span>
            <span className="sd-metric-counts">
              {overviewStats.services.added > 0 && (
                <span className="sd-count-chip added">+{overviewStats.services.added} Added</span>
              )}
              {overviewStats.services.modified > 0 && (
                <span className="sd-count-chip modified">~{overviewStats.services.modified} Updated</span>
              )}
              {overviewStats.services.removed > 0 && (
                <span className="sd-count-chip removed">-{overviewStats.services.removed} Removed</span>
              )}
            </span>
          </div>

          <div className="sd-metric-pill">
            <Database size={13} style={{ color: "var(--teal)" }} />
            <strong>{overviewStats.storesAndCaches.total}</strong>
            <span>Databases & Caches</span>
            <span className="sd-metric-counts">
              {overviewStats.storesAndCaches.added > 0 && (
                <span className="sd-count-chip added">+{overviewStats.storesAndCaches.added} Added</span>
              )}
              {overviewStats.storesAndCaches.modified > 0 && (
                <span className="sd-count-chip modified">~{overviewStats.storesAndCaches.modified} Updated</span>
              )}
            </span>
          </div>

          <div className="sd-metric-pill">
            <Radio size={13} style={{ color: "var(--violet)" }} />
            <strong>{overviewStats.topics.total}</strong>
            <span>Event Streams</span>
            <span className="sd-metric-counts">
              {overviewStats.topics.added > 0 && (
                <span className="sd-count-chip added">+{overviewStats.topics.added} Added</span>
              )}
              {overviewStats.topics.modified > 0 && (
                <span className="sd-count-chip modified">~{overviewStats.topics.modified} Updated</span>
              )}
            </span>
          </div>
        </div>

        <div className="sd-overview-actions">
          <button
            type="button"
            className={`sd-map-toggle-btn ${mapOpen ? "active" : ""}`}
            onClick={() => setMapOpen((v) => !v)}
          >
            <MapIcon size={14} />
            <span>{mapOpen ? "Hide Topology Map" : "Topology Map: Before | Diff | After"}</span>
            {mapOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      </div>

      {/* ── Collapsible Interactive Topology Map (Before | Diff | After) ──── */}
      {mapOpen && (
        <div className="sd-map-drawer">
          <div className="sd-map-drawer-bar">
            <span>
              Click any highlighted service, database, or stream on the map to inspect its work breakdown below.
            </span>
          </div>
          <div className="sd-map-drawer-canvas">
            <SystemMapCanvas
              domains={space.domains}
              systems={visibleTopoSystems}
              externals={mergedExternals}
              unassignedStores={space.unassigned_stores}
              unassignedTopics={space.unassigned_topics}
              edges={visibleTopoEdges}
              evidence={space.evidence}
              componentCodeInfo={space.component_code_info}
              selectedId={selectedId !== DOMAIN_MODELS_ID ? selectedId : null}
              onSelect={handleMapSelect}
              onOpenFullView={(id) =>
                onOpenEntity(id, id.startsWith("store:") ? { dbview: "tables" } : { tab: "entrypoints" })
              }
              expandedSystems={expandedSystems}
              onToggleExpand={(sysId) =>
                setExpandedSystems((prev) => {
                  const next = new Set(prev);
                  if (next.has(sysId)) next.delete(sysId);
                  else next.add(sysId);
                  return next;
                })
              }
              diffByEntity={mapMode === "diff" ? diffMap : undefined}
              toolbarExtra={
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div className="sd-mode-pills">
                    {(["before", "diff", "after"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={`sd-mode-pill ${mapMode === mode ? "active" : ""}`}
                        onClick={() => setMapMode(mode)}
                      >
                        {mode === "before" ? "Before" : mode === "diff" ? "Diff" : "After"}
                      </button>
                    ))}
                  </div>
                  {hasUntouchedSystems && (
                    <div className="sd-mode-pills">
                      <button
                        type="button"
                        className={`sd-mode-pill ${topoScope === "changed" ? "active" : ""}`}
                        onClick={() => setTopoScope("changed")}
                      >
                        Changed Systems ({initialExpandedSystems.size})
                      </button>
                      <button
                        type="button"
                        className={`sd-mode-pill ${topoScope === "all" ? "active" : ""}`}
                        onClick={() => setTopoScope("all")}
                      >
                        All Systems ({rawTopoSystems.length})
                      </button>
                    </div>
                  )}
                </div>
              }
            />
          </div>
        </div>
      )}

      {/* ── 2. Main Master-Detail Workspace ───────────────────────────────── */}
      <div className="sd-workspace">
        {/* Left Component & Data Rail (280px) */}
        <aside className="sd-rail">
          {(allRailItems.length > 5 || Boolean(sysDiff)) && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "8px 10px 0" }}>
              {allRailItems.length > 5 && (
                <div className="sd-rail-search" style={{ margin: 0 }}>
                  <Search size={13} />
                  <input
                    type="text"
                    value={railQuery}
                    onChange={(e) => setRailQuery(e.target.value)}
                    placeholder="Filter services & data..."
                    aria-label="Filter services and data"
                  />
                </div>
              )}
              {sysDiff && (
                <button
                  type="button"
                  className={`rev-changed-only-btn ${changedOnly ? "active" : ""}`}
                  onClick={() => setChangedOnly((v) => !v)}
                >
                  {changedOnly ? "Showing Rev Δ only" : "Changed only (Rev Δ)"}
                </button>
              )}
            </div>
          )}

          <div className="sd-rail-scroll">
            {/* Services */}
            <div>
              <div className="sd-rail-group-label">
                <span>Services</span>
                <span className="sd-rail-group-count">{filteredServices.length}</span>
              </div>
              <div className="sd-rail-list">
                {filteredServices.map((item) => {
                  const Icon =
                    item.meta?.kind === "app"
                      ? Smartphone
                      : item.meta?.kind === "module"
                        ? Box
                        : item.meta?.kind === "external"
                          ? Globe
                          : Server;
                  const diffCls =
                    item.changeKind === "added" || item.changeKind === "modified" || item.changeKind === "removed"
                      ? item.changeKind
                      : undefined;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`sd-rail-item ${selectedId === item.id ? "active" : ""}`}
                      onClick={() => selectItem(item.id)}
                    >
                      <span className={`sd-rail-icon ${item.meta?.kind ?? "service"}`}>
                        <Icon size={14} />
                      </span>
                      <span className="sd-rail-body">
                        <span className="sd-rail-title-row">
                          <span className="sd-rail-title">{item.name}</span>
                          {compDeltaById.get(item.id) && (
                            <span className="rev-tab-badge">Δ</span>
                          )}
                          {diffCls && (
                            <span
                              className={`sd-rail-dot ${diffCls}`}
                              title={formatDiffLabel(item.changeKind)}
                              aria-label={formatDiffLabel(item.changeKind)}
                            />
                          )}
                        </span>
                        <span className="sd-rail-meta-row">
                          <span className="sd-rail-sub">{item.subtitle}</span>
                          {item.changeCount !== undefined && item.changeCount > 0 && (
                            <span className={`sd-rail-count-pill ${diffCls ?? ""}`}>
                              {item.changeCount} {item.changeCount === 1 ? "change" : "changes"}
                            </span>
                          )}
                        </span>
                      </span>
                    </button>
                  );
                })}
                {filteredServices.length === 0 && (
                  <div style={{ padding: "6px 10px", fontSize: 12, color: "var(--text-faint)" }}>
                    No matching services.
                  </div>
                )}
              </div>
            </div>

            {/* Databases & Caches */}
            {filteredStoresAndCaches.length > 0 && (
              <div>
                <div className="sd-rail-group-label">
                  <span>Databases & Caches</span>
                  <span className="sd-rail-group-count">{filteredStoresAndCaches.length}</span>
                </div>
                <div className="sd-rail-list">
                  {filteredStoresAndCaches.map((item) => {
                    const Icon = item.category === "cache" ? Zap : Database;
                    const diffCls =
                      item.changeKind === "added" || item.changeKind === "modified" || item.changeKind === "removed"
                        ? item.changeKind
                        : undefined;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`sd-rail-item ${selectedId === item.id ? "active" : ""}`}
                        onClick={() => selectItem(item.id)}
                      >
                        <span className={`sd-rail-icon ${item.category}`}>
                          <Icon size={14} />
                        </span>
                        <span className="sd-rail-body">
                          <span className="sd-rail-title-row">
                            <span className="sd-rail-title">{item.name}</span>
                            {(storeDeltaById.has(item.id) || cacheDeltaById.has(item.id)) && (
                              <span className="rev-tab-badge">Δ</span>
                            )}
                            {diffCls && (
                              <span
                                className={`sd-rail-dot ${diffCls}`}
                                title={formatDiffLabel(item.changeKind)}
                                aria-label={formatDiffLabel(item.changeKind)}
                              />
                            )}
                          </span>
                          <span className="sd-rail-meta-row">
                            <span className="sd-rail-sub">{item.subtitle}</span>
                            {item.changeCount !== undefined && item.changeCount > 0 && (
                              <span className={`sd-rail-count-pill ${diffCls ?? ""}`}>
                                {item.changeCount} {item.changeCount === 1 ? "change" : "changes"}
                              </span>
                            )}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Event Streams */}
            {filteredTopics.length > 0 && (
              <div>
                <div className="sd-rail-group-label">
                  <span>Event Streams</span>
                  <span className="sd-rail-group-count">{filteredTopics.length}</span>
                </div>
                <div className="sd-rail-list">
                  {filteredTopics.map((item) => {
                    const diffCls =
                      item.changeKind === "added" || item.changeKind === "modified" || item.changeKind === "removed"
                        ? item.changeKind
                        : undefined;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`sd-rail-item ${selectedId === item.id ? "active" : ""}`}
                        onClick={() => selectItem(item.id)}
                      >
                        <span className="sd-rail-icon topic">
                          <Radio size={14} />
                        </span>
                        <span className="sd-rail-body">
                          <span className="sd-rail-title-row">
                            <span className="sd-rail-title">{item.name}</span>
                            {(item.topicProjections ?? []).some((p) => inMotionDeltaById.has(p.id)) && (
                              <span className="rev-tab-badge">Δ</span>
                            )}
                            {diffCls && (
                              <span
                                className={`sd-rail-dot ${diffCls}`}
                                title={formatDiffLabel(item.changeKind)}
                                aria-label={formatDiffLabel(item.changeKind)}
                              />
                            )}
                          </span>
                          <span className="sd-rail-meta-row">
                            <span className="sd-rail-sub">{item.subtitle}</span>
                            {item.changeCount !== undefined && item.changeCount > 0 && (
                              <span className={`sd-rail-count-pill ${diffCls ?? ""}`}>
                                {item.changeCount} {item.changeCount === 1 ? "change" : "changes"}
                              </span>
                            )}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* All Domain & Information Models */}
            <div>
              <div className="sd-rail-group-label">
                <span>Shared Data</span>
              </div>
              <div className="sd-rail-list">
                <button
                  type="button"
                  className={`sd-rail-item ${selectedId === DOMAIN_MODELS_ID ? "active" : ""}`}
                  onClick={() => selectItem(DOMAIN_MODELS_ID)}
                >
                  <span className="sd-rail-icon domain">
                    <BookOpen size={14} />
                  </span>
                  <span className="sd-rail-body">
                    <span className="sd-rail-title-row">
                      <span className="sd-rail-title">Data Models & Payloads</span>
                      {hasDomainModelDeltas && <span className="rev-tab-badge">Δ</span>}
                    </span>
                    <span className="sd-rail-sub">
                      {overviewStats.concepts} {overviewStats.concepts === 1 ? "model" : "models"} ·{" "}
                      {capability.data?.in_motion?.length ?? 0}{" "}
                      {(capability.data?.in_motion?.length ?? 0) === 1 ? "payload" : "payloads"}
                    </span>
                  </span>
                </button>
              </div>
            </div>
          </div>
        </aside>

        {/* Right Detail Stage */}
        <main className="sd-stage">
          {revDiff && (
            <div style={{ padding: "12px 20px 0" }}>
              <RevTabSummaryStrip tab="system" diff={revDiff} againstLabel={revAgainstLabel} />
              {activeItem?.category === "service" && compDeltaById.get(activeItem.id) && (() => {
                const cd = compDeltaById.get(activeItem.id)!;
                const matchingRules = ruleDeltas.filter((r) => r.where === activeItem.id);
                return (
                  <div className="rev-summary-strip" style={{ marginBottom: 10 }}>
                    <div className="rev-summary-strip-left">
                      <RevDeltaPill kind={cd.kind} />
                      <strong>{activeItem.name}</strong>
                      {cd.change_kind_from && cd.change_kind_to && (
                        <RevWasNow label="Change kind" from={cd.change_kind_from} to={cd.change_kind_to} />
                      )}
                      {cd.work_items.length > 0 && (
                        <span>
                          {cd.work_items.length} work {cd.work_items.length === 1 ? "slice" : "slices"} updated
                        </span>
                      )}
                      {matchingRules.length > 0 && (
                        <span>· {matchingRules.length} business {matchingRules.length === 1 ? "rule" : "rules"} Δ</span>
                      )}
                    </div>
                  </div>
                );
              })()}
              {activeItem?.category === "store" && storeDeltaById.get(activeItem.id) && (() => {
                const sd = storeDeltaById.get(activeItem.id)!;
                return (
                  <div className="rev-summary-strip" style={{ marginBottom: 10 }}>
                    <div className="rev-summary-strip-left">
                      <RevDeltaPill kind={sd.kind} />
                      <strong>{activeItem.name}</strong>
                      {sd.tables_added && sd.tables_added.length > 0 && (
                        <span>+{sd.tables_added.join(", ")}</span>
                      )}
                      {sd.tables_removed && sd.tables_removed.length > 0 && (
                        <span style={{ textDecoration: "line-through" }}>-{sd.tables_removed.join(", ")}</span>
                      )}
                    </div>
                  </div>
                );
              })()}
              {activeItem?.category === "cache" && cacheDeltaById.get(activeItem.id) && (() => {
                const cd = cacheDeltaById.get(activeItem.id)!;
                return (
                  <div className="rev-summary-strip" style={{ marginBottom: 10 }}>
                    <div className="rev-summary-strip-left">
                      <RevDeltaPill kind={cd.kind} />
                      <strong>{activeItem.name}</strong>
                      {cd.changed_fields && cd.changed_fields.length > 0 && (
                        <span>Updated: {cd.changed_fields.join(", ")}</span>
                      )}
                    </div>
                  </div>
                );
              })()}
              {selectedId === DOMAIN_MODELS_ID && sysDiff && hasDomainModelDeltas && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 10 }}>
                  {sysDiff.domain_concepts.map((dc) => (
                    <div key={`dc-${dc.id}`} className={`rev-summary-strip ${dc.kind === "removed" ? "rev-delta-ghost" : ""}`}>
                      <div className="rev-summary-strip-left">
                        <RevDeltaPill kind={dc.kind} />
                        <strong>Concept: {dc.name ?? humanizeId(dc.id)}</strong>
                        {dc.attributes_added && dc.attributes_added.length > 0 && (
                          <span>+{dc.attributes_added.join(", ")}</span>
                        )}
                        {dc.attributes_removed && dc.attributes_removed.length > 0 && (
                          <span style={{ textDecoration: "line-through" }}>-{dc.attributes_removed.join(", ")}</span>
                        )}
                      </div>
                    </div>
                  ))}
                  {sysDiff.in_motion.map((im) => (
                    <div
                      key={`im-${im.id}`}
                      className={im.omits_removed && im.omits_removed.length > 0 ? "rev-security-alert" : "rev-summary-strip"}
                    >
                      <div className="rev-summary-strip-left">
                        <RevDeltaPill kind={im.kind} />
                        <strong>Projection: {humanizeId(im.id)}</strong>
                        {im.omits_removed && im.omits_removed.length > 0 && (
                          <strong>Removed from omits[]: {im.omits_removed.join(", ")}</strong>
                        )}
                        {im.picks_added && im.picks_added.length > 0 && (
                          <span>+picks: {im.picks_added.join(", ")}</span>
                        )}
                      </div>
                    </div>
                  ))}
                  {sysDiff.rules.map((r) => (
                    <div key={`rule-${r.id}`} className="rev-summary-strip">
                      <div className="rev-summary-strip-left">
                        <RevDeltaPill kind={r.kind} />
                        <strong>Rule: {humanizeId(r.id)}</strong>
                        {r.where && <span>in {humanizeId(r.where)}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── CASE A: Selected Service / App / Module ─────────────────── */}
          {activeItem?.category === "service" && serviceDetail && (() => {
            const systemSummary = serviceDetail.meta.component?.component.does;
            const planSummary = activeItem.topoSpec?.role_summary ?? activeItem.topoSpec?.summary ?? serviceDetail.meta.summary;
            const distinctPlanSummary =
              planSummary && systemSummary && planSummary.trim() !== systemSummary.trim()
                ? planSummary
                : !systemSummary
                  ? planSummary
                  : undefined;

            return (
            <>
              <header className="sd-entity-header">
                <div className="sd-entity-header-top">
                  <div className="sd-entity-title-wrap">
                    <div className="sd-entity-title-row">
                      <h2 className="sd-entity-title">{stripBackticks(serviceDetail.meta.name)}</h2>
                      <DiffBadge
                        kind={activeItem.changeKind}
                        longLabel={
                          activeItem.changeKind === "added"
                            ? "+ Added Service"
                            : activeItem.changeKind === "modified"
                              ? "~ Updated Service"
                              : activeItem.changeKind === "removed"
                                ? "- Removed Service"
                                : "Existing Service"
                        }
                      />
                      {serviceDetail.meta.system && (
                        <span className="sd-meta-pill">
                          <Layers size={11} />
                          {serviceDetail.meta.system.system.name}
                        </span>
                      )}
                      {serviceDetail.meta.subtitle && (
                        <span className="sd-meta-pill">{stripBackticks(serviceDetail.meta.subtitle)}</span>
                      )}
                    </div>
                  </div>

                  <div className="sd-entity-actions">
                    <button
                      type="button"
                      className="sd-action-btn primary"
                      onClick={() => onOpenEntity(activeItem.id, { tab: "entrypoints" })}
                    >
                      <span>View Full Service</span>
                      <ArrowUpRight size={14} />
                    </button>
                    <button
                      type="button"
                      className="sd-action-btn"
                      onClick={() => {
                        try {
                          sessionStorage.setItem("gw-cap-delivery-target", activeItem.id);
                        } catch {
                          // ignore
                        }
                        window.dispatchEvent(new CustomEvent("gw-cap-delivery-target", { detail: activeItem.id }));
                        onNavigateTab("delivery");
                      }}
                    >
                      <span>Delivery Plan</span>
                      <ArrowRight size={13} />
                    </button>
                  </div>
                </div>
                {(systemSummary || distinctPlanSummary) && (
                  <div className="sd-entity-purpose">
                    {systemSummary && (
                      <p className="sd-entity-summary">{renderInlineText(systemSummary)}</p>
                    )}
                    {distinctPlanSummary && (
                      <p className="sd-entity-plan-note">
                        <span className="sd-plan-note-label">In this capability:</span>{" "}
                        {renderInlineText(distinctPlanSummary)}
                      </p>
                    )}
                  </div>
                )}
              </header>

              {/* Service Sub-Tabs */}
              <nav className="sd-subtabs" aria-label="Service exploration tabs">
                <button
                  type="button"
                  className={`sd-subtab ${subTab === "work" ? "active" : ""}`}
                  onClick={() => setSubTab("work")}
                >
                  <ListChecks size={14} />
                  <span>Work Summary</span>
                  <span className="sd-subtab-count">{serviceDetail.slices.length}</span>
                </button>

                <button
                  type="button"
                  className={`sd-subtab ${subTab === "api" ? "active" : ""}`}
                  onClick={() => setSubTab("api")}
                >
                  <Code2 size={14} />
                  <span>API Surface</span>
                  <span className="sd-subtab-count">
                    {serviceDetail.changedApiOps.length > 0
                      ? `${serviceDetail.changedApiOps.length} / ${serviceDetail.fullApiCount}`
                      : serviceDetail.fullApiCount}
                  </span>
                </button>

                <button
                  type="button"
                  className={`sd-subtab ${subTab === "data" ? "active" : ""}`}
                  onClick={() => setSubTab("data")}
                >
                  <Database size={14} />
                  <span>Databases & Caches</span>
                  <span className="sd-subtab-count">
                    {serviceDetail.mergedTablesByStore.length + serviceDetail.caches.length}
                  </span>
                </button>

                <button
                  type="button"
                  className={`sd-subtab ${subTab === "events" ? "active" : ""}`}
                  onClick={() => setSubTab("events")}
                >
                  <MessageSquare size={14} />
                  <span>Events & Payloads</span>
                  <span className="sd-subtab-count">
                    {serviceDetail.workEventChanges.length + serviceDetail.relatedProjections.length}
                  </span>
                </button>

                {(serviceDetail.capabilityLogicItems.length > 0 || serviceDetail.handlers.length > 0) && (
                  <button
                    type="button"
                    className={`sd-subtab ${subTab === "logic" ? "active" : ""}`}
                    onClick={() => setSubTab("logic")}
                  >
                    <GitBranch size={14} />
                    <span>Logic</span>
                    <span className="sd-subtab-count">
                      {serviceDetail.capabilityLogicItems.length > 0
                        ? serviceDetail.capabilityLogicItems.length
                        : serviceDetail.handlers.length}
                    </span>
                  </button>
                )}
              </nav>

              {/* Sub-Tab 1: Summary of Work (1.1, 1.2, 1.3…) */}
              {subTab === "work" && (
                <div className="sd-stage-body">
                  {serviceDetail.slices.length > 0 ? (
                    <div className="sd-slice-list">
                      {serviceDetail.slices.map((slice) => {
                        const hasBlocks =
                          (slice.api_changes?.length ?? 0) > 0 ||
                          (slice.logic_changes?.length ?? 0) > 0 ||
                          (slice.data_changes?.length ?? 0) > 0 ||
                          (slice.event_changes?.length ?? 0) > 0;
                        return (
                          <article key={`${slice.number}-${slice.title}`} className="sd-slice-card">
                            <div className="sd-slice-header">
                              <span className="sd-slice-num">{slice.number}</span>
                              <div className="sd-slice-head-text">
                                <h3 className="sd-slice-title">{renderInlineText(slice.title)}</h3>
                                {slice.summary && <p className="sd-slice-summary">{renderInlineText(slice.summary)}</p>}
                              </div>
                            </div>

                            {hasBlocks && (
                              <div className="sd-slice-sections">
                                {/* API Diff Section */}
                                {(slice.api_changes?.length ?? 0) > 0 && (
                                  <div className="sd-slice-section">
                                    <div className="sd-slice-section-head">
                                      <span className="sd-slice-section-title">
                                        <Code2 size={13} style={{ color: "var(--accent)" }} />
                                        <span>API Surface & Changes</span>
                                      </span>
                                      <button
                                        type="button"
                                        className="sd-inline-jump"
                                        onClick={() => setSubTab("api")}
                                      >
                                        Inspect Full API →
                                      </button>
                                    </div>
                                    <div className="sd-spec-stack">
                                      {(slice.api_changes ?? []).map((ac, i) => (
                                        <div key={`${ac.path}-${i}`} className="sd-spec-card">
                                          <div className="sd-spec-card-head">
                                            <span className="sd-change-entry-title">
                                              {ac.method && (
                                                <span className={`sd-method-badge ${ac.method.toUpperCase()}`}>
                                                  {ac.method.toUpperCase()}
                                                </span>
                                              )}
                                              <span className="mono sd-spec-path">{stripBackticks(ac.path)}</span>
                                            </span>
                                            <DiffBadge kind={ac.change_kind} />
                                          </div>
                                          {ac.summary && (
                                            <div className="sd-spec-card-summary">{renderInlineText(ac.summary)}</div>
                                          )}
                                          <FieldDiffList fields={ac.request_fields ?? []} label="Request Fields" />
                                          <FieldDiffList fields={ac.response_fields ?? []} label="Response Fields" />
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {/* Database / Cache Diff Section */}
                                {(slice.data_changes?.length ?? 0) > 0 && (
                                  <div className="sd-slice-section">
                                    <div className="sd-slice-section-head">
                                      <span className="sd-slice-section-title">
                                        <Database size={13} style={{ color: "var(--teal)" }} />
                                        <span>Database Schema & Changes</span>
                                      </span>
                                      <button
                                        type="button"
                                        className="sd-inline-jump"
                                        onClick={() => setSubTab("data")}
                                      >
                                        Inspect Full Schema →
                                      </button>
                                    </div>
                                    <div className="sd-spec-stack">
                                      {(slice.data_changes ?? []).map((dc, i) => (
                                        <div key={`${dc.store}-${dc.table}-${i}`} className="sd-spec-card">
                                          <div className="sd-spec-card-head">
                                            <span className="sd-change-entry-title">
                                              <span className="sd-spec-kind-tag">Table</span>
                                              <span className="mono sd-spec-path">{stripBackticks(dc.table)}</span>
                                              <span className="sd-spec-store-ref">
                                                in {stripBackticks(resolveEntityMeta(space, capability, dc.store).name)}
                                              </span>
                                            </span>
                                            <DiffBadge kind={dc.change_kind} />
                                          </div>
                                          {dc.summary && (
                                            <div className="sd-spec-card-summary">{renderInlineText(dc.summary)}</div>
                                          )}
                                          <FieldDiffList fields={dc.columns ?? []} label="Columns" />
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {/* Event Diff Section */}
                                {(slice.event_changes?.length ?? 0) > 0 && (
                                  <div className="sd-slice-section">
                                    <div className="sd-slice-section-head">
                                      <span className="sd-slice-section-title">
                                        <Radio size={13} style={{ color: "var(--violet)" }} />
                                        <span>Event & Stream Changes</span>
                                      </span>
                                      <button
                                        type="button"
                                        className="sd-inline-jump"
                                        onClick={() => setSubTab("events")}
                                      >
                                        Inspect Events →
                                      </button>
                                    </div>
                                    <div className="sd-spec-stack">
                                      {(slice.event_changes ?? []).map((ec, i) => (
                                        <div key={`${ec.topic}-${ec.event}-${i}`} className="sd-spec-card">
                                          <div className="sd-spec-card-head">
                                            <span className="sd-change-entry-title">
                                              <span className={`sd-direction-badge ${ec.direction}`}>
                                                {ec.direction === "publishes" ? "Publishes" : "Consumes"}
                                              </span>
                                              <span className="mono sd-spec-path">{stripBackticks(ec.event)}</span>
                                              <span className="sd-spec-store-ref">
                                                on {stripBackticks(resolveEntityMeta(space, capability, ec.topic).name)}
                                              </span>
                                            </span>
                                            <DiffBadge kind={ec.change_kind} />
                                          </div>
                                          {ec.summary && (
                                            <div className="sd-spec-card-summary">{renderInlineText(ec.summary)}</div>
                                          )}
                                          <FieldDiffList fields={ec.fields ?? []} label="Event Payload Diff" />
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {/* Logic & Rules Section */}
                                {(slice.logic_changes?.length ?? 0) > 0 && (
                                  <div className="sd-slice-section">
                                    <div className="sd-slice-section-head">
                                      <span className="sd-slice-section-title">
                                        <Sparkles size={13} style={{ color: "var(--amber)" }} />
                                        <span>Logic & Rules</span>
                                      </span>
                                    </div>
                                    <ul className="sd-logic-list">
                                      {(slice.logic_changes ?? []).map((line, i) => (
                                        <li key={i}>{renderInlineText(line)}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="sd-empty">
                      No discrete work slices modeled for {serviceDetail.meta.name} yet.
                    </div>
                  )}

                  {/* Service Business Rules & Invariants */}
                  {(serviceDetail.rules.length > 0 || (serviceDetail.meta.component?.component.invariants?.length ?? 0) > 0) && (
                    <section className="sd-section-card">
                      <h3 className="sd-section-title">
                        <span className="sd-section-title-left">
                          <ShieldCheck size={15} style={{ color: "var(--emerald)" }} />
                          <span>Business Rules & Invariants</span>
                        </span>
                      </h3>
                      <ul className="sd-logic-list">
                        {serviceDetail.rules.map((r) => (
                          <li key={r.id}>{renderInlineText(r.logic)}</li>
                        ))}
                        {(serviceDetail.meta.component?.component.invariants ?? []).map((inv, idx) => (
                          <li key={`inv-${idx}`} style={{ color: "var(--text-muted)" }}>
                            {renderInlineText(inv)}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {/* Tiny Optional Collapsed Code & File Anchors at Very Bottom */}
                  {((activeItem.topoSpec?.file_changes?.length ?? 0) > 0 ||
                    (activeItem.topoSpec?.cites?.length ?? 0) > 0) && (
                    <details className="sd-tech-disclosure">
                      <summary>
                        Code & File Anchors (
                        {(activeItem.topoSpec?.file_changes?.length ?? 0) +
                          (activeItem.topoSpec?.cites?.length ?? 0)}
                        )
                      </summary>
                      <ul className="sd-tech-disclosure-list">
                        {(activeItem.topoSpec?.file_changes ?? []).map((fc, i) => (
                          <li key={`fc-${i}`}>
                            {fc.file} — {fc.summary}
                          </li>
                        ))}
                        {(activeItem.topoSpec?.cites ?? []).map((c, i) => (
                          <li key={`cite-${i}`}>{c}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              )}

              {/* Sub-Tab 2: API Surface (Changed Only vs Full API Surface) */}
              {subTab === "api" && (
                <div className="sd-stage-body wide">
                  <div className="sd-filter-bar">
                    <div className="sd-mode-pills">
                      <button
                        type="button"
                        className={`sd-mode-pill ${apiFilterMode === "changed" ? "active" : ""}`}
                        onClick={() => setApiFilterMode("changed")}
                      >
                        Changed Only ({serviceDetail.changedApiOps.length})
                      </button>
                      <button
                        type="button"
                        className={`sd-mode-pill ${apiFilterMode === "full" ? "active" : ""}`}
                        onClick={() => setApiFilterMode("full")}
                      >
                        Full API Surface ({serviceDetail.fullApiCount})
                      </button>
                    </div>

                    {apiFilterMode === "changed" && serviceDetail.changedApiOps.length > 2 && (
                      <div className="sd-search-box">
                        <Search size={13} />
                        <input
                          type="text"
                          value={apiSearch}
                          onChange={(e) => setApiSearch(e.target.value)}
                          placeholder="Filter changed endpoints..."
                        />
                      </div>
                    )}
                  </div>

                  {apiFilterMode === "changed" ? (
                    serviceDetail.changedApiOps.length > 0 ? (
                      <div className="sd-slice-list">
                        {serviceDetail.changedApiOps
                          .filter((op) => {
                            const q = apiSearch.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              op.path.toLowerCase().includes(q) ||
                              op.method.toLowerCase().includes(q) ||
                              (op.summary ?? "").toLowerCase().includes(q)
                            );
                          })
                          .map((op) => (
                            <div key={op.key} className="sd-section-card">
                              <div className="sd-change-entry-top">
                                <span className="sd-change-entry-title">
                                  <span className={`sd-method-badge ${op.method}`}>{op.method}</span>
                                  <span className="mono" style={{ fontSize: 14 }}>
                                    {op.path}
                                  </span>
                                  {op.sliceNumber && (
                                    <span className="sd-slice-num" style={{ height: 22, fontSize: 11 }}>
                                      {op.sliceNumber}
                                    </span>
                                  )}
                                </span>
                                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                                  {op.idempotencyKey && (
                                    <span className="sd-meta-pill">Idempotency: {op.idempotencyKey}</span>
                                  )}
                                  <DiffBadge kind={op.changeKind} />
                                </div>
                              </div>

                              {op.summary && <p className="sd-entity-summary">{renderInlineText(op.summary)}</p>}

                              <FieldDiffList fields={op.requestFields} label="Request Fields" />
                              <FieldDiffList fields={op.responseFields} label="Response Fields" />

                              {(op.errors?.length ?? 0) > 0 && (
                                <div>
                                  <div className="sd-field-group-label">Error Semantics</div>
                                  <div className="sd-field-diff-list">
                                    {(op.errors ?? []).map((err, i) => (
                                      <div key={i} className="sd-field-diff-row">
                                        <span className="sd-field-name">{String(err.code)}</span>
                                        <span style={{ color: "var(--text-muted)" }}>{renderInlineText(err.meaning)}</span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {(op.requestExample || op.responseExample) && (
                                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 10 }}>
                                  {op.requestExample && (
                                    <div>
                                      <div className="sd-field-group-label">Example Request</div>
                                      <pre className="sd-code-block">{op.requestExample}</pre>
                                    </div>
                                  )}
                                  {op.responseExample && (
                                    <div>
                                      <div className="sd-field-group-label">Example Response</div>
                                      <pre className="sd-code-block">{op.responseExample}</pre>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          ))}
                      </div>
                    ) : (
                      <div className="sd-empty">
                        <span>No API endpoint changes specified for {serviceDetail.meta.name}.</span>
                        {serviceDetail.fullApiCount > 0 && (
                          <button
                            type="button"
                            className="sd-action-btn"
                            onClick={() => setApiFilterMode("full")}
                          >
                            View Full API Surface ({serviceDetail.fullApiCount})
                          </button>
                        )}
                      </div>
                    )
                  ) : serviceDetail.mergedInterfaces.length > 0 || serviceDetail.scannedSurfaces.length > 0 ? (
                    <div className="sd-explorer-frame api-mode">
                      <ApiReferenceView
                        interfaces={serviceDetail.mergedInterfaces}
                        schemas={serviceDetail.meta.component?.contracts.schemas ?? []}
                        scannedRoutes={serviceDetail.scannedSurfaces}
                        triageRules={serviceDetail.meta.component?.component.triage ?? []}
                        handlers={serviceDetail.handlers}
                        diffByEntity={serviceDetail.enhancedDiffMap}
                        stakeholderMode
                      />
                    </div>
                  ) : (
                    <div className="sd-empty">
                      No API endpoints modeled or scanned for {serviceDetail.meta.name} yet.
                    </div>
                  )}
                </div>
              )}

              {/* Sub-Tab 3: Database & Caches */}
              {subTab === "data" && (
                <div className="sd-stage-body wide">
                  {serviceDetail.mergedTablesByStore.map((storeEntry) => {
                    const { changedCount, focusedTables, neighborCount } = selectChangedTablesWithFkContext(storeEntry.tables);
                    const hasBaselineUntouched = changedCount > 0 && storeEntry.tables.length > changedCount;
                    const visibleTables =
                      hasBaselineUntouched && dbTableScope === "changed" ? focusedTables : storeEntry.tables;
                    return (
                    <div key={storeEntry.storeId} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      <div className="sd-section-title" style={{ flexWrap: "wrap" }}>
                        <span className="sd-section-title-left" style={{ flexWrap: "wrap" }}>
                          <Database size={15} style={{ color: "var(--teal)" }} />
                          <span>{storeEntry.meta.name}</span>
                          {storeEntry.meta.subtitle && (
                            <span className="sd-meta-pill">{stripBackticks(storeEntry.meta.subtitle)}</span>
                          )}
                          {storeEntry.atRest?.retention && (
                            <span className="sd-meta-pill">
                              Retention: {formatIsoDurations(stripBackticks(storeEntry.atRest.retention))}
                            </span>
                          )}
                        </span>
                        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                          <DiffBadge kind={storeEntry.atRest?.change_kind ?? storeEntry.meta.changeKind} />
                          <button
                            type="button"
                            className="sd-meta-pill clickable"
                            onClick={() => onOpenEntity(storeEntry.storeId, { dbview: "tables" })}
                          >
                            View Full Database ↗
                          </button>
                        </div>
                      </div>

                      {hasBaselineUntouched && (
                        <div className="sd-filter-bar">
                          <div className="sd-mode-pills">
                            <button
                              type="button"
                              className={`sd-mode-pill ${dbTableScope === "changed" ? "active" : ""}`}
                              onClick={() => setDbTableScope("changed")}
                            >
                              Changed in Capability ({changedCount})
                            </button>
                            <button
                              type="button"
                              className={`sd-mode-pill ${dbTableScope === "all" ? "active" : ""}`}
                              onClick={() => setDbTableScope("all")}
                            >
                              All Tables ({storeEntry.tables.length})
                            </button>
                          </div>
                          {dbTableScope === "changed" && neighborCount > 0 && (
                            <span style={{ fontSize: 11.5, color: "var(--text-faint)" }}>
                              Showing {changedCount} changed {changedCount === 1 ? "table" : "tables"} + {neighborCount} related {neighborCount === 1 ? "table" : "tables"} for ER context
                            </span>
                          )}
                        </div>
                      )}

                      {visibleTables.length > 0 ? (
                        <div className={`sd-explorer-frame ${dbViewMode === "er" ? "er-mode" : ""}`}>
                          <DatabaseSchemaView
                            tables={visibleTables}
                            viewMode={dbViewMode}
                            onChangeViewMode={setDbViewMode}
                            selectedTableName={selectedTableName}
                            onSelectTable={setSelectedTableName}
                          />
                        </div>
                      ) : (
                        <div className="sd-empty">No tables extracted for {storeEntry.meta.name} yet.</div>
                      )}

                      {/* Added Indexes & Migration Notes */}
                      {storeEntry.atRest &&
                        ((storeEntry.atRest.schema_changes ?? []).some((sc) => (sc.add_indexes?.length ?? 0) > 0) ||
                          (storeEntry.atRest.expand_changes?.length ?? 0) > 0) && (
                          <div className="sd-section-card">
                            <h4 className="sd-section-title">Indexes & Schema Expansion Notes</h4>
                            <ul className="sd-logic-list">
                              {(storeEntry.atRest.schema_changes ?? []).flatMap((sc) =>
                                (sc.add_indexes ?? []).map((idx) => (
                                  <li key={`${sc.table}-${idx.name}`}>
                                    <strong>Add index</strong> <span className="mono">{idx.name}</span> on{" "}
                                    <span className="mono">
                                      {sc.table}({idx.columns.join(", ")})
                                    </span>
                                    {idx.purpose ? ` — ${formatIsoDurations(idx.purpose)}` : ""}
                                  </li>
                                )),
                              )}
                              {(storeEntry.atRest.expand_changes ?? []).map((note, i) => (
                                <li key={`exp-${i}`}>{renderInlineText(formatIsoDurations(note))}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                    </div>
                    );
                  })}

                  {/* 4-Question Cache Cards */}
                  {serviceDetail.caches.map((cache) => (
                    <CacheSpecCard
                      key={cache.id}
                      cache={cache}
                      space={space}
                      capability={capability}
                      onSelectTarget={(id) => {
                        if (allRailItems.some((r) => r.id === id)) selectItem(id);
                      }}
                    />
                  ))}

                  {serviceDetail.mergedTablesByStore.length === 0 && serviceDetail.caches.length === 0 && (
                    <div className="sd-empty">
                      No databases or caches owned or updated by {serviceDetail.meta.name}.
                    </div>
                  )}
                </div>
              )}

              {/* Sub-Tab 4: Events & Information Flow */}
              {subTab === "events" && (
                <div className="sd-stage-body">
                  {serviceDetail.workEventChanges.length > 0 && (
                    <section className="sd-section-card">
                      <h3 className="sd-section-title">
                        <span className="sd-section-title-left">
                          <Radio size={15} style={{ color: "var(--violet)" }} />
                          <span>Service Event Changes</span>
                        </span>
                      </h3>
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        {serviceDetail.workEventChanges.map((ec, i) => (
                          <div key={`${ec.topic}-${ec.event}-${i}`} className="sd-change-entry">
                            <div className="sd-change-entry-top">
                              <span className="sd-change-entry-title">
                                <span className={`sd-direction-badge ${ec.direction}`}>
                                  {ec.direction === "publishes" ? "Publishes" : "Consumes"}
                                </span>
                                <span>{ec.event}</span>
                                <span style={{ color: "var(--text-faint)" }}>on</span>
                                <span>{resolveEntityMeta(space, capability, ec.topic).name}</span>
                                <span className="sd-slice-num" style={{ height: 20, fontSize: 10.5 }}>
                                  {ec.sliceNumber}
                                </span>
                              </span>
                              <DiffBadge kind={ec.change_kind} />
                            </div>
                            {ec.summary && <div className="sd-change-entry-summary">{renderInlineText(ec.summary)}</div>}
                            <FieldDiffList fields={ec.fields ?? []} label="Payload Fields" />
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {serviceDetail.relatedProjections.map((proj) => (
                    <ProjectionCard
                      key={proj.id}
                      projection={proj}
                      check={projectionCheckById.get(proj.id)}
                      space={space}
                      capability={capability}
                      onSelectService={(svcId) => {
                        if (allRailItems.some((r) => r.id === svcId)) selectItem(svcId);
                      }}
                    />
                  ))}

                  {serviceDetail.workEventChanges.length === 0 && serviceDetail.relatedProjections.length === 0 && (
                    <div className="sd-empty">
                      No published or consumed event streams modeled for {serviceDetail.meta.name}.
                    </div>
                  )}
                </div>
              )}

              {/* Sub-Tab 5: Handler Logic */}
              {subTab === "logic" && (() => {
                const changedHandlers = serviceDetail.handlers.filter(
                  (h) => diffMap.has(h.id) || (h.on && diffMap.has(h.on)),
                );
                const baselineHandlers = serviceDetail.handlers.filter(
                  (h) => !diffMap.has(h.id) && !(h.on && diffMap.has(h.on)),
                );
                const renderHandlerCard = (h: (typeof serviceDetail.handlers)[number]) => (
                  <section key={h.id} className="sd-section-card">
                    <div className="sd-section-title">
                      <span className="sd-section-title-left">
                        <GitBranch size={15} style={{ color: "var(--accent)" }} />
                        <span>{humanizeId(h.id)}</span>
                        {h.on && (
                          <span className="sd-meta-pill">
                            {resolveEntityMeta(space, capability, h.on).name}
                          </span>
                        )}
                      </span>
                      <span className="sd-meta-pill">{h.steps.length} steps</span>
                    </div>
                    {h.summary && <p className="sd-entity-summary">{renderInlineText(h.summary)}</p>}
                    <StepTreeView
                      steps={h.steps}
                      diffByStepId={diffMap}
                      resolveTarget={resolveStepTarget}
                      onNavigate={(id) => {
                        if (allRailItems.some((r) => r.id === id)) selectItem(id);
                        else onOpenEntity(id, id.startsWith("store:") ? { dbview: "tables" } : { tab: "entrypoints" });
                      }}
                    />
                  </section>
                );
                return (
                <div className="sd-stage-body">
                  {serviceDetail.capabilityLogicItems.length > 0 && (
                    <section className="sd-section-card">
                      <h3 className="sd-section-title">
                        <span className="sd-section-title-left">
                          <Sparkles size={15} style={{ color: "var(--amber)" }} />
                          <span>Capability Logic &amp; Business Rules</span>
                        </span>
                        <span className="sd-meta-pill">{serviceDetail.capabilityLogicItems.length}</span>
                      </h3>
                      <div className="sd-logic-rule-list">
                        {serviceDetail.capabilityLogicItems.map((item) => (
                          <div key={item.id} className="sd-logic-rule-item">
                            <span className="sd-meta-pill" style={{ flexShrink: 0 }}>{item.badge}</span>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              {item.title && (
                                <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)", marginBottom: 2 }}>
                                  {renderInlineText(item.title)}
                                </div>
                              )}
                              <div style={{ fontSize: 13, lineHeight: 1.5, color: "var(--text-muted)" }}>
                                {renderInlineText(formatIsoDurations(item.body))}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {changedHandlers.map(renderHandlerCard)}

                  {baselineHandlers.length > 0 && (
                    <details className="sd-baseline-handlers" open={serviceDetail.capabilityLogicItems.length === 0 && changedHandlers.length === 0}>
                      <summary className="sd-baseline-handlers-summary">
                        <GitBranch size={14} style={{ color: "var(--text-faint)" }} />
                        <span>Existing Baseline Handlers ({baselineHandlers.length})</span>
                        <span style={{ fontSize: 11.5, color: "var(--text-faint)", fontWeight: 400, marginLeft: 4 }}>
                          — untouched routes already in {serviceDetail.meta.name}
                        </span>
                      </summary>
                      <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
                        {baselineHandlers.map(renderHandlerCard)}
                      </div>
                    </details>
                  )}
                </div>
                );
              })()}
            </>
            );
          })()}

          {/* ── CASE B: Selected Database / Store Directly ──────────────── */}
          {activeItem?.category === "store" && activeItem.meta && selectedStoreDetail && (() => {
            const { changedCount, focusedTables, neighborCount } = selectChangedTablesWithFkContext(selectedStoreDetail.tables);
            const hasBaselineUntouched = changedCount > 0 && selectedStoreDetail.tables.length > changedCount;
            const visibleTables =
              hasBaselineUntouched && dbTableScope === "changed" ? focusedTables : selectedStoreDetail.tables;
            return (
            <>
              <header className="sd-entity-header">
                <div className="sd-entity-header-top">
                  <div className="sd-entity-title-wrap">
                    <div className="sd-entity-title-row">
                      <h2 className="sd-entity-title">{stripBackticks(activeItem.meta.name)}</h2>
                      <DiffBadge kind={activeItem.changeKind} />
                      {activeItem.subtitle && <span className="sd-meta-pill">{stripBackticks(activeItem.subtitle)}</span>}
                      {selectedStoreDetail.ownerMeta && (
                        <button
                          type="button"
                          className="sd-meta-pill clickable"
                          onClick={() => {
                            if (
                              selectedStoreDetail.ownerId &&
                              allRailItems.some((r) => r.id === selectedStoreDetail.ownerId)
                            ) {
                              selectItem(selectedStoreDetail.ownerId);
                            }
                          }}
                        >
                          Owned by {stripBackticks(selectedStoreDetail.ownerMeta.name)}
                        </button>
                      )}
                      {activeItem.atRestSpec?.retention && (
                        <span className="sd-meta-pill">
                          Retention: {formatIsoDurations(stripBackticks(activeItem.atRestSpec.retention))}
                        </span>
                      )}
                      {activeItem.atRestSpec?.mutability && (
                        <span className="sd-meta-pill">{formatMutabilityLabel(activeItem.atRestSpec.mutability)}</span>
                      )}
                    </div>
                  </div>

                  <div className="sd-entity-actions">
                    <button
                      type="button"
                      className="sd-action-btn primary"
                      onClick={() => onOpenEntity(activeItem.id, { dbview: "tables" })}
                    >
                      <span>View Full Database</span>
                      <ArrowUpRight size={14} />
                    </button>
                  </div>
                </div>
                {(activeItem.atRestSpec?.notes ?? activeItem.meta.summary) && (
                  <p className="sd-entity-summary">
                    {renderInlineText(formatIsoDurations(activeItem.atRestSpec?.notes ?? activeItem.meta.summary))}
                  </p>
                )}
              </header>

              <div className="sd-stage-body wide">
                {hasBaselineUntouched && (
                  <div className="sd-filter-bar">
                    <div className="sd-mode-pills">
                      <button
                        type="button"
                        className={`sd-mode-pill ${dbTableScope === "changed" ? "active" : ""}`}
                        onClick={() => setDbTableScope("changed")}
                      >
                        Changed in Capability ({changedCount})
                      </button>
                      <button
                        type="button"
                        className={`sd-mode-pill ${dbTableScope === "all" ? "active" : ""}`}
                        onClick={() => setDbTableScope("all")}
                      >
                        All Tables ({selectedStoreDetail.tables.length})
                      </button>
                    </div>
                    {dbTableScope === "changed" && neighborCount > 0 && (
                      <span style={{ fontSize: 11.5, color: "var(--text-faint)" }}>
                        Showing {changedCount} changed {changedCount === 1 ? "table" : "tables"} + {neighborCount} related {neighborCount === 1 ? "table" : "tables"} for ER context
                      </span>
                    )}
                  </div>
                )}

                {visibleTables.length > 0 ? (
                  <div className={`sd-explorer-frame ${dbViewMode === "er" ? "er-mode" : ""}`}>
                    <DatabaseSchemaView
                      tables={visibleTables}
                      viewMode={dbViewMode}
                      onChangeViewMode={setDbViewMode}
                      selectedTableName={selectedTableName}
                      onSelectTable={setSelectedTableName}
                    />
                  </div>
                ) : (
                  <div className="sd-empty">No table schemas extracted for {activeItem.meta.name} yet.</div>
                )}

                {activeItem.atRestSpec &&
                  ((activeItem.atRestSpec.schema_changes ?? []).some((sc) => (sc.add_indexes?.length ?? 0) > 0) ||
                    (activeItem.atRestSpec.expand_changes?.length ?? 0) > 0 ||
                    (activeItem.atRestSpec.migrations?.length ?? 0) > 0) && (
                    <section className="sd-section-card">
                      <h3 className="sd-section-title">Indexes, Expansion & Migration Notes</h3>
                      <ul className="sd-logic-list">
                        {(activeItem.atRestSpec.schema_changes ?? []).flatMap((sc) =>
                          (sc.add_indexes ?? []).map((idx) => (
                            <li key={`${sc.table}-${idx.name}`}>
                              <strong>Add index</strong> <span className="mono">{idx.name}</span> on{" "}
                              <span className="mono">
                                {sc.table}({idx.columns.join(", ")})
                              </span>
                              {idx.purpose ? ` — ${formatIsoDurations(idx.purpose)}` : ""}
                            </li>
                          )),
                        )}
                        {(activeItem.atRestSpec.expand_changes ?? []).map((note, i) => (
                          <li key={`exp-${i}`}>{renderInlineText(formatIsoDurations(note))}</li>
                        ))}
                        {(activeItem.atRestSpec.migrations ?? []).map((m, i) => (
                          <li key={`mig-${i}`}>{renderInlineText(formatIsoDurations(m))}</li>
                        ))}
                      </ul>
                    </section>
                  )}
              </div>
            </>
            );
          })()}

          {/* ── CASE C: Selected Cache Directly ─────────────────────────── */}
          {activeItem?.category === "cache" && activeItem.cacheSpec && (
            <>
              <header className="sd-entity-header">
                <div className="sd-entity-header-top">
                  <div className="sd-entity-title-wrap">
                    <div className="sd-entity-title-row">
                      <h2 className="sd-entity-title">{activeItem.name}</h2>
                      <DiffBadge kind={activeItem.changeKind ?? "added"} />
                      <span className="sd-meta-pill">Ephemeral Cache</span>
                    </div>
                  </div>
                </div>
              </header>
              <div className="sd-stage-body">
                <CacheSpecCard
                  cache={activeItem.cacheSpec}
                  space={space}
                  capability={capability}
                  onSelectTarget={(id) => {
                    if (allRailItems.some((r) => r.id === id)) selectItem(id);
                  }}
                />
              </div>
            </>
          )}

          {/* ── CASE D: Selected Event Stream / Topic Directly ──────────── */}
          {activeItem?.category === "topic" && activeItem.meta && selectedTopicDetail && (
            <>
              <header className="sd-entity-header">
                <div className="sd-entity-header-top">
                  <div className="sd-entity-title-wrap">
                    <div className="sd-entity-title-row">
                      <h2 className="sd-entity-title">{stripBackticks(activeItem.meta.name)}</h2>
                      <DiffBadge kind={activeItem.changeKind} />
                      <span className="sd-meta-pill">{stripBackticks(activeItem.meta.subtitle)}</span>
                    </div>
                  </div>
                  {activeItem.meta.existsInSpace && (
                    <div className="sd-entity-actions">
                      <button
                        type="button"
                        className="sd-action-btn primary"
                        onClick={() => onOpenEntity(activeItem.id)}
                      >
                        <span>View Full Stream (With Plan)</span>
                        <ArrowUpRight size={14} />
                      </button>
                    </div>
                  )}
                </div>
              </header>

              <div className="sd-stage-body">
                {selectedTopicDetail.projections.map((proj) => (
                  <ProjectionCard
                    key={proj.id}
                    projection={proj}
                    check={projectionCheckById.get(proj.id)}
                    space={space}
                    capability={capability}
                    onSelectService={(svcId) => {
                      if (allRailItems.some((r) => r.id === svcId)) selectItem(svcId);
                    }}
                  />
                ))}

                {selectedTopicDetail.projections.length === 0 && selectedTopicDetail.workEvents.length > 0 && (
                  <section className="sd-section-card">
                    <h3 className="sd-section-title">Service Producer & Consumer Changes</h3>
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      {selectedTopicDetail.workEvents.map((ev, i) => (
                        <div key={`${ev.serviceId}-${ev.event}-${i}`} className="sd-change-entry">
                          <div className="sd-change-entry-top">
                            <span className="sd-change-entry-title">
                              <button
                                type="button"
                                className="sd-meta-pill clickable"
                                onClick={() => selectItem(ev.serviceId)}
                              >
                                {ev.serviceName}
                              </button>
                              <span className={`sd-direction-badge ${ev.direction}`}>
                                {ev.direction === "publishes" ? "Publishes" : "Consumes"}
                              </span>
                              <span>{ev.event}</span>
                            </span>
                            <DiffBadge kind={ev.change_kind} />
                          </div>
                          {ev.summary && <div className="sd-change-entry-summary">{renderInlineText(ev.summary)}</div>}
                          <FieldDiffList fields={ev.fields ?? []} label="Event Payload Diff" />
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {selectedTopicDetail.modeledMessages.length > 0 && (
                  <section className="sd-section-card">
                    <h3 className="sd-section-title">Existing Stream Messages</h3>
                    <div className="sd-field-diff-list">
                      {selectedTopicDetail.modeledMessages.map((msg) => (
                        <div key={msg.id} className="sd-field-diff-row">
                          <span className="sd-field-name">{humanizeId(msg.id)}</span>
                          <span className="sd-meta-pill">{msg.semantics}</span>
                          {msg.summary && <span className="sd-field-note">{renderInlineText(msg.summary)}</span>}
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            </>
          )}

          {/* ── CASE E: Shared Data Models & Wire Payloads ─────────────────── */}
          {selectedId === DOMAIN_MODELS_ID && (
            <>
              <header className="sd-entity-header">
                <div className="sd-entity-header-top">
                  <div className="sd-entity-title-wrap">
                    <div className="sd-entity-title-row">
                      <h2 className="sd-entity-title">Data Models & Wire Payloads</h2>
                      <span className="sd-meta-pill">
                        {capability.data?.domain_concepts?.length ?? 0}{" "}
                        {(capability.data?.domain_concepts?.length ?? 0) === 1 ? "data model" : "data models"}
                      </span>
                      <span className="sd-meta-pill">
                        {capability.data?.in_motion?.length ?? 0}{" "}
                        {(capability.data?.in_motion?.length ?? 0) === 1 ? "payload" : "payloads"}
                      </span>
                    </div>
                    <p className="sd-entity-summary">
                      Core business objects, their state transitions, who owns each field, and what data is sent vs. kept private across APIs and event streams.
                    </p>
                  </div>
                </div>
              </header>

              <div className="sd-stage-body">
                {(capability.data?.domain_concepts?.length ?? 0) > 0 ? (
                  (capability.data?.domain_concepts ?? []).map((concept) => (
                    <DomainConceptCard
                      key={concept.id}
                      concept={concept}
                      space={space}
                      capability={capability}
                      onSelectOwner={(ownerId) => {
                        if (allRailItems.some((r) => r.id === ownerId)) selectItem(ownerId);
                      }}
                    />
                  ))
                ) : (
                  <div className="sd-empty">No shared data models defined for this capability yet.</div>
                )}

                {(capability.data?.in_motion?.length ?? 0) > 0 && (
                  <>
                    <h3 className="sd-section-title" style={{ marginTop: 6 }}>
                      <span className="sd-section-title-left">
                        <ShieldCheck size={15} style={{ color: "var(--violet)" }} />
                        <span>Event & API Payloads — What Travels & What Stays Private</span>
                      </span>
                    </h3>
                    {(capability.data?.in_motion ?? []).map((proj) => (
                      <ProjectionCard
                        key={proj.id}
                        projection={proj}
                        check={projectionCheckById.get(proj.id)}
                        space={space}
                        capability={capability}
                        onSelectService={(svcId) => {
                          if (allRailItems.some((r) => r.id === svcId)) selectItem(svcId);
                        }}
                      />
                    ))}
                  </>
                )}
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
