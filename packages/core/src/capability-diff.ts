import type {
  CapabilityChangeKind,
  ComponentKind,
  EndpointDef,
  FieldDiffSpec,
  InterfaceDef,
  MessageDef,
  SchemaDef,
  SchemaField,
  ScreenDef,
  StoreFile,
  TopicFile,
} from "@groundwork/schema";
import { buildIndex, type DerivedEdge, type EdgeKind } from "./index-builder.js";
import type { LoadedCapabilitySnapshot, LoadedComponent, LoadedSystem, SpaceModel } from "./model.js";
import type { DiffEntry } from "./plan-apply.js";

export interface CapabilityDiffResult {
  readonly after_systems: readonly LoadedSystem[];
  readonly after_edges: readonly DerivedEdge[];
  readonly diff: readonly DiffEntry[];
}

type Mutable<T> = { -readonly [P in keyof T]: T[P] };

interface MutableComponent {
  id: string;
  slug: string;
  system_id: string;
  dir: string;
  component: Mutable<LoadedComponent["component"]>;
  contracts: {
    interfaces?: MutableInterface[];
    subscriptions?: Mutable<NonNullable<LoadedComponent["contracts"]["subscriptions"]>[number]>[];
    jobs?: Mutable<NonNullable<LoadedComponent["contracts"]["jobs"]>[number]>[];
    interactions?: Mutable<NonNullable<LoadedComponent["contracts"]["interactions"]>[number]>[];
    schemas?: MutableSchema[];
  };
  screens: {
    screens: Mutable<ScreenDef>[];
  };
  handlers: LoadedComponent["handlers"];
  orientation?: LoadedComponent["orientation"];
}

interface MutableInterface {
  id: string;
  kind: InterfaceDef["kind"];
  known_from: InterfaceDef["known_from"];
  version?: string;
  base_path?: string;
  auth?: string;
  pipeline?: readonly string[];
  entries: Mutable<EndpointDef>[];
}

interface MutableSchema {
  id: string;
  name?: string;
  kind: SchemaDef["kind"];
  table?: string;
  summary?: string;
  data_classes?: readonly string[];
  retention?: SchemaDef["retention"];
  fields: SchemaField[];
  cites?: SchemaDef["cites"];
}

interface MutableStore extends Omit<StoreFile, "records"> {
  records?: MutableSchema[];
}

interface MutableTopic extends Omit<TopicFile, "messages"> {
  messages?: MessageDef[];
}

interface MutableSystem {
  id: string;
  slug: string;
  dir: string;
  system: LoadedSystem["system"];
  stub_contracts?: LoadedSystem["stub_contracts"];
  components: MutableComponent[];
  stores: MutableStore[];
  topics: MutableTopic[];
}

function stripPrefix(id: string): string {
  const idx = id.indexOf(":");
  return idx === -1 ? id : id.slice(idx + 1);
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "item";
}

function humanizeId(id: string): string {
  return stripPrefix(id)
    .split(/[-_/]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function normalizeMethod(method?: string): string | undefined {
  if (!method) return undefined;
  const upper = method.trim().toUpperCase();
  if (upper === "RPC" || upper === "GRPC") return "GRPC";
  return upper;
}

function normalizeGrpcPath(method: string | undefined, rawPath: string): string {
  const clean = rawPath.trim();
  if (!clean) return clean;
  if (method === "GRPC" && !clean.startsWith("/")) {
    return `/${clean}`;
  }
  return clean;
}

function parseMethodPath(surface: string): { method?: string; path?: string } {
  const match = surface.trim().match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|GRPC|RPC|WS)\s+(.+)$/i);
  if (match) {
    const method = normalizeMethod(match[1]!);
    const rawPath = match[2]!.replace(/\s*\([^)]*\)\s*$/, "").trim();
    return { method, path: normalizeGrpcPath(method, rawPath) };
  }
  return {};
}

function normalizeRoutePath(p: string): string {
  const norm = p
    .trim()
    .replace(/^\/+/, "/")
    .replace(/\/+$/, "")
    .replace(/\{[^}]+\}/g, "{}")
    .replace(/:[a-zA-Z0-9_]+/g, "{}")
    .toLowerCase();
  if (!norm) return "/";
  return norm.startsWith("/") ? norm : `/${norm}`;
}

function normTableName(name: string): string {
  return name.trim().toLowerCase().replace(/^[^.]+\./, "");
}

function mapSensitivity(s?: FieldDiffSpec["sensitivity"]): SchemaField["sensitivity"] {
  if (!s) return undefined;
  if (s === "pii") return "internal";
  return s;
}

function parseColumnString(col: string): { name: string; type: string } {
  const parts = col.trim().split(/\s+/);
  return {
    name: parts[0] || col,
    type: parts.slice(1).join(" ") || "string",
  };
}

function toDiffKind(kind?: CapabilityChangeKind): DiffEntry["kind"] | undefined {
  if (kind === "added" || kind === "modified" || kind === "removed") return kind;
  return undefined;
}

/**
 * Synthesizes an "After" space snapshot (systems, edges) and a flat `DiffEntry[]`
 * from a v2 Capability's topology, data, design, and walkthrough specifications.
 *
 * This lets GroundWork's existing SystemMapCanvas (Before | Diff | After),
 * QuickPeekDrawer, ApiReferenceView, and DatabaseSchemaView render capability
 * changes directly without mutating the baseline SpaceModel.
 */
export function synthesizeCapabilityDiff(
  space: SpaceModel,
  capability: LoadedCapabilitySnapshot,
): CapabilityDiffResult {
  const afterSystems: MutableSystem[] = structuredClone(space.systems) as unknown as MutableSystem[];
  const diff: DiffEntry[] = [];
  const diffEntityIds = new Set<string>();
  const extraEdges: DerivedEdge[] = [];

  // Index baseline scanned SQL/ORM tables from space.evidence so altering an existing
  // scanned table marks it `modified` (not `added`) and preserves untouched baseline columns.
  const baselineEvidenceTables = new Map<string, readonly SchemaField[]>();
  for (const ev of Object.values(space.evidence ?? {})) {
    for (const s of ev.inventory?.surfaces ?? []) {
      if (s.kind !== "table") continue;
      const tbl = String(s.details?.table ?? s.surface_id.replace(/^table:/, "")).trim();
      const key = normTableName(tbl);
      if (!key) continue;
      const rawDefs = Array.isArray(s.details?.column_defs)
        ? (s.details.column_defs as Array<{ name: string; type?: string; required?: boolean; references?: string; notes?: string }>)
        : [];
      const existingCols = baselineEvidenceTables.get(key);
      if (!existingCols || rawDefs.length > existingCols.length) {
        baselineEvidenceTables.set(
          key,
          rawDefs.map((c) => ({
            id: c.name,
            name: c.name,
            type: String(c.type ?? "text"),
            ...(c.required ? { required: true } : {}),
            ...(c.references ? { references: c.references } : {}),
            ...(c.notes ? { note: c.notes } : {}),
          })),
        );
      }
    }
  }

  // Track which tables already existed in baseline store.records before this capability diff
  const baselineStoreTableKeys = new Set<string>();
  for (const sys of space.systems) {
    for (const st of sys.stores) {
      for (const r of st.records ?? []) {
        const key = normTableName(r.table ?? r.name ?? r.id.split("/").pop() ?? "");
        if (key) baselineStoreTableKeys.add(`${st.id}|${key}`);
      }
    }
  }

  const pushDiff = (entry: DiffEntry) => {
    if (diffEntityIds.has(entry.entity_id)) return;
    diffEntityIds.add(entry.entity_id);
    diff.push(entry);
  };

  // Map target entity -> first matching delivery change ID (fallback to capability.id)
  const changeIdByTarget = new Map<string, string>();
  for (const ch of capability.delivery?.changes ?? []) {
    if (!changeIdByTarget.has(ch.target)) {
      changeIdByTarget.set(ch.target, ch.id);
    }
  }
  const changeIdFor = (target: string): string => changeIdByTarget.get(target) ?? capability.id;

  const findSystem = (idOrSlug?: string): MutableSystem | undefined => {
    if (!idOrSlug) return undefined;
    return afterSystems.find(
      (s) => s.id === idOrSlug || s.slug === idOrSlug || s.id === `system:${idOrSlug}`,
    );
  };

  const getOrCreateProposedSystem = (): MutableSystem => {
    let sys = findSystem("system:proposed-additions");
    if (!sys) {
      sys = {
        id: "system:proposed-additions",
        slug: "proposed-additions",
        dir: "",
        system: {
          id: "system:proposed-additions",
          name: "Proposed Additions",
          purpose: `Components, stores, and topics proposed by ${capability.manifest.title}.`,
          mapped: true,
        },
        components: [],
        stores: [],
        topics: [],
      };
      afterSystems.push(sys);
    }
    return sys;
  };

  const findComponent = (id: string): { sys: MutableSystem; comp: MutableComponent } | undefined => {
    for (const sys of afterSystems) {
      const comp = sys.components.find((c) => c.id === id);
      if (comp) return { sys, comp };
    }
    return undefined;
  };

  const findStore = (id: string): { sys: MutableSystem; store: MutableStore } | undefined => {
    for (const sys of afterSystems) {
      const store = sys.stores.find((s) => s.id === id);
      if (store) return { sys, store };
    }
    return undefined;
  };

  const findTopic = (id: string): { sys: MutableSystem; topic: MutableTopic } | undefined => {
    for (const sys of afterSystems) {
      const topic = sys.topics.find((t) => t.id === id);
      if (topic) return { sys, topic };
    }
    return undefined;
  };

  const systemOfOwner = (ownerId?: string, systemHint?: string): MutableSystem => {
    const hinted = findSystem(systemHint);
    if (hinted) return hinted;
    if (ownerId) {
      const compHit = findComponent(ownerId);
      if (compHit) return compHit.sys;
    }
    return getOrCreateProposedSystem();
  };

  const ensureStore = (
    storeId: string,
    opts?: {
      name?: string;
      form?: StoreFile["form"];
      tech?: string;
      owner?: string;
      system?: string;
      summary?: string;
    },
  ): { sys: MutableSystem; store: MutableStore } => {
    const existing = findStore(storeId);
    if (existing) return existing;
    const sys = systemOfOwner(opts?.owner, opts?.system);
    const store: MutableStore = {
      id: storeId,
      name: opts?.name ?? humanizeId(storeId),
      form: opts?.form ?? (storeId.startsWith("cache:") ? "cache" : "database"),
      ...(opts?.tech ? { tech: opts.tech } : {}),
      owner: opts?.owner ?? "unknown",
      ...(opts?.summary ? { summary: opts.summary } : {}),
      records: [],
    };
    sys.stores.push(store);
    return { sys, store };
  };

  const ensureTopic = (
    topicId: string,
    opts?: {
      name?: string;
      form?: TopicFile["form"];
      tech?: string;
      owner?: string;
      system?: string;
      summary?: string;
    },
  ): { sys: MutableSystem; topic: MutableTopic } => {
    const existing = findTopic(topicId);
    if (existing) return existing;
    const sys = systemOfOwner(opts?.owner, opts?.system);
    const topic: MutableTopic = {
      id: topicId,
      name: opts?.name ?? humanizeId(topicId),
      form: opts?.form ?? "stream",
      ...(opts?.tech ? { tech: opts.tech } : {}),
      owner: opts?.owner ?? "unknown",
      ...(opts?.summary ? { summary: opts.summary } : {}),
      messages: [],
    };
    sys.topics.push(topic);
    return { sys, topic };
  };

  const ensureEndpointOnComponent = (
    comp: MutableComponent,
    ep: Mutable<EndpointDef>,
  ): Mutable<EndpointDef> => {
    if (!comp.contracts.interfaces) comp.contracts.interfaces = [];
    const targetMethod = normalizeMethod(ep.method);
    if (targetMethod) ep.method = targetMethod;
    if (ep.path) ep.path = normalizeGrpcPath(targetMethod, ep.path);
    const targetNormPath = ep.path ? normalizeRoutePath(ep.path) : undefined;
    for (const iface of comp.contracts.interfaces) {
      for (const existing of iface.entries) {
        const existingMethod = normalizeMethod(existing.method ?? (iface.kind === "websocket" ? "WS" : undefined));
        const existingFullPath = existing.path ? `${iface.base_path ?? ""}${existing.path}` : undefined;
        const matchesId = existing.id === ep.id;
        const matchesMethodPath =
          Boolean(targetMethod && targetNormPath && existingMethod && existingFullPath) &&
          existingMethod === targetMethod &&
          normalizeRoutePath(existingFullPath!) === targetNormPath;
        if (matchesId || matchesMethodPath) {
          if (ep.summary && !existing.summary) existing.summary = ep.summary;
          return existing;
        }
      }
    }
    let iface = comp.contracts.interfaces[0];
    if (!iface) {
      iface = {
        id: `interface:${comp.slug}/proposed`,
        kind: targetMethod === "GRPC" ? "grpc" : targetMethod === "WS" ? "websocket" : "rest",
        known_from: "declared-spec",
        entries: [],
      };
      comp.contracts.interfaces.push(iface);
    }
    iface.entries.push(ep);
    return ep;
  };

  const ensureComponentSchema = (
    comp: MutableComponent,
    schemaId: string,
    kind: SchemaDef["kind"],
    summary?: string,
  ): MutableSchema => {
    if (!comp.contracts.schemas) comp.contracts.schemas = [];
    const existing = comp.contracts.schemas.find((s) => s.id === schemaId);
    if (existing) return existing;
    const created: MutableSchema = {
      id: schemaId,
      kind,
      ...(summary ? { summary } : {}),
      fields: [],
    };
    comp.contracts.schemas.push(created);
    return created;
  };

  const ensureTableOnStore = (
    store: MutableStore,
    tableName: string,
    summary?: string,
  ): MutableSchema => {
    if (!store.records) store.records = [];
    const targetNorm = normTableName(tableName);
    const existing = store.records.find(
      (r) =>
        r.table === tableName ||
        r.name === tableName ||
        r.id === `schema:${stripPrefix(store.id)}/${tableName}` ||
        r.id.endsWith(`/${tableName}`) ||
        (targetNorm.length > 0 && normTableName(r.table ?? r.name ?? r.id.split("/").pop() ?? "") === targetNorm),
    );
    if (existing) return existing;
    const baselineFields = baselineEvidenceTables.get(targetNorm);
    const rec: MutableSchema = {
      id: `schema:${stripPrefix(store.id)}/${slugify(tableName)}`,
      name: tableName,
      kind: "record",
      table: tableName,
      ...(summary ? { summary } : {}),
      fields: baselineFields ? baselineFields.map((f) => ({ ...f })) : [],
    };
    store.records.push(rec);
    return rec;
  };

  const mergeFieldDiffsIntoRecord = (
    record: MutableSchema,
    columns: readonly FieldDiffSpec[],
    changeId: string,
  ): void => {
    for (const col of columns) {
      const existingIdx = record.fields.findIndex((f) => f.name === col.name || f.id === col.name);
      const existing = existingIdx >= 0 ? record.fields[existingIdx] : undefined;
      const dk = toDiffKind(col.diff);
      if (dk) {
        pushDiff({
          entity_id: `${record.id}#${col.name}`,
          change_id: changeId,
          kind: dk,
          ...(col.note ? { detail: col.note } : {}),
        });
        if (existing && existing.id !== col.name) {
          pushDiff({
            entity_id: `${record.id}#${existing.id}`,
            change_id: changeId,
            kind: dk,
            ...(col.note ? { detail: col.note } : {}),
          });
        }
      }
      const nextField: SchemaField = {
        id: existing?.id ?? col.name,
        name: col.name,
        type: col.type ?? (typeof existing?.type === "string" ? existing.type : "string"),
        ...(col.note ? { note: col.note } : {}),
        ...(mapSensitivity(col.sensitivity) ? { sensitivity: mapSensitivity(col.sensitivity) } : {}),
      };
      if (existingIdx === -1) {
        // Keep removed fields too so UI views can display `- Removed` rows cleanly in plan context
        record.fields.push(nextField);
      } else if (col.diff === "modified") {
        record.fields[existingIdx] = { ...record.fields[existingIdx]!, ...nextField };
      }
    }
  };

  const applyApiChangeToComponent = (
    comp: MutableComponent,
    opts: {
      changeId: string;
      surface?: string;
      method?: string;
      path?: string;
      changeKind?: CapabilityChangeKind;
      summary?: string;
      requestFields?: readonly FieldDiffSpec[];
      responseFields?: readonly FieldDiffSpec[];
    },
  ): void => {
    const parsedSurface = opts.surface ? parseMethodPath(opts.surface) : {};
    const resolvedMethod = normalizeMethod(opts.method ?? parsedSurface.method);
    const rawResolvedPath = opts.path?.trim() || parsedSurface.path;
    const resolvedPath = rawResolvedPath ? normalizeGrpcPath(resolvedMethod, rawResolvedPath) : undefined;
    const isEndpointSurface = Boolean(
      opts.surface &&
        (opts.surface.startsWith("endpoint:") ||
          opts.surface.startsWith("route:") ||
          Boolean(parsedSurface.path)),
    );
    if (!resolvedPath && !isEndpointSurface) return;

    const epId =
      opts.surface && opts.surface.startsWith("endpoint:")
        ? opts.surface
        : `endpoint:${comp.slug}/${slugify(`${resolvedMethod ?? "op"}-${resolvedPath ?? opts.surface ?? "op"}`)}`;

    const ep = ensureEndpointOnComponent(comp, {
      id: epId,
      ...(resolvedMethod ? { method: resolvedMethod } : {}),
      ...(resolvedPath ? { path: resolvedPath } : {}),
      ...(opts.summary ? { summary: opts.summary } : {}),
    });

    const hasFieldDiffs =
      Boolean(opts.requestFields?.some((f) => Boolean(toDiffKind(f.diff)))) ||
      Boolean(opts.responseFields?.some((f) => Boolean(toDiffKind(f.diff))));
    const apiDk = toDiffKind(opts.changeKind) ?? (hasFieldDiffs ? "modified" : undefined);

    if (apiDk) {
      pushDiff({
        entity_id: ep.id,
        change_id: opts.changeId,
        kind: apiDk,
        ...(opts.summary ? { detail: opts.summary } : {}),
      });
      if (isEndpointSurface && opts.surface && opts.surface !== ep.id) {
        pushDiff({
          entity_id: opts.surface,
          change_id: opts.changeId,
          kind: apiDk,
          ...(opts.summary ? { detail: opts.summary } : {}),
        });
      }
      if (resolvedMethod && resolvedPath) {
        pushDiff({
          entity_id: `${resolvedMethod} ${resolvedPath}`,
          change_id: opts.changeId,
          kind: apiDk,
          ...(opts.summary ? { detail: opts.summary } : {}),
        });
      }
    }

    if (opts.requestFields && opts.requestFields.length > 0) {
      const reqSchemaId =
        ep.request && ep.request !== "none"
          ? ep.request
          : `schema:${comp.slug}/${slugify(stripPrefix(ep.id))}-request`;
      ep.request = reqSchemaId;
      const reqSchema = ensureComponentSchema(comp, reqSchemaId, "payload");
      pushDiff({
        entity_id: reqSchemaId,
        change_id: opts.changeId,
        kind: apiDk ?? "modified",
      });
      mergeFieldDiffsIntoRecord(reqSchema, opts.requestFields, opts.changeId);
    }

    if (opts.responseFields && opts.responseFields.length > 0) {
      const resSchemaId =
        ep.response && ep.response !== "none"
          ? ep.response
          : `schema:${comp.slug}/${slugify(stripPrefix(ep.id))}-response`;
      ep.response = resSchemaId;
      const resSchema = ensureComponentSchema(comp, resSchemaId, "payload");
      pushDiff({
        entity_id: resSchemaId,
        change_id: opts.changeId,
        kind: apiDk ?? "modified",
      });
      mergeFieldDiffsIntoRecord(resSchema, opts.responseFields, opts.changeId);
    }
  };

  // ── 1. Apply capability.topology ──────────────────────────────────────────
  for (const spec of capability.topology?.components ?? []) {
    const chId = changeIdFor(spec.target);
    const dk = toDiffKind(spec.change_kind);
    if (dk) {
      pushDiff({
        entity_id: spec.target,
        change_id: chId,
        kind: dk,
        ...(spec.summary ?? spec.role_summary ? { detail: spec.summary ?? spec.role_summary } : {}),
      });
    }

    const isStore =
      spec.target.startsWith("store:") ||
      spec.target.startsWith("cache:") ||
      spec.kind === "store" ||
      spec.kind === "database" ||
      spec.kind === "cache";
    const isTopic =
      spec.target.startsWith("topic:") ||
      spec.kind === "topic" ||
      spec.kind === "queue" ||
      spec.kind === "stream";

    if (isStore) {
      if (spec.change_kind === "added") {
        ensureStore(spec.target, {
          name: spec.title,
          form: spec.kind === "cache" || spec.target.startsWith("cache:") ? "cache" : "database",
          tech: spec.tech,
          owner: spec.owner,
          system: spec.system,
          summary: spec.summary ?? spec.role_summary,
        });
      }
      continue;
    }

    if (isTopic) {
      if (spec.change_kind === "added") {
        ensureTopic(spec.target, {
          name: spec.title,
          form: spec.kind === "queue" ? "queue" : "stream",
          tech: spec.tech,
          owner: spec.owner,
          system: spec.system,
          summary: spec.summary ?? spec.role_summary,
        });
      }
      continue;
    }

    // Component (service / app / module)
    let compEntry = findComponent(spec.target);
    if (!compEntry && spec.change_kind === "added") {
      const targetSys = findSystem(spec.system) ?? getOrCreateProposedSystem();
      const compKind: ComponentKind =
        spec.target.startsWith("app:") || spec.kind === "app"
          ? "app"
          : spec.target.startsWith("module:") || spec.kind === "module"
            ? "module"
            : "service";
      const slug = stripPrefix(spec.target);
      const comp: MutableComponent = {
        id: spec.target,
        slug,
        system_id: targetSys.id,
        dir: "",
        component: {
          id: spec.target,
          name: spec.title ?? humanizeId(spec.target),
          kind: compKind,
          ...(spec.tech ? { tech: spec.tech } : {}),
          ...(spec.summary ?? spec.role_summary ? { does: spec.summary ?? spec.role_summary } : {}),
        },
        contracts: { interfaces: [], schemas: [], subscriptions: [], jobs: [] },
        screens: { screens: [] },
        handlers: { handlers: [] },
      };
      targetSys.components.push(comp);
      compEntry = { sys: targetSys, comp };
    }

    // Apply surfaces & work_items onto component
    for (const surface of spec.adds_surfaces ?? []) {
      pushDiff({ entity_id: surface, change_id: chId, kind: "added" });
      if (!compEntry) continue;
      if (surface.startsWith("screen:")) {
        if (!compEntry.comp.screens.screens.some((s) => s.id === surface)) {
          compEntry.comp.screens.screens.push({
            id: surface,
            name: humanizeId(surface),
            kind: "page",
          });
        }
      } else {
        const parsed = parseMethodPath(surface);
        const epId = surface.startsWith("endpoint:")
          ? surface
          : `endpoint:${compEntry.comp.slug}/${slugify(surface)}`;
        const ep = ensureEndpointOnComponent(compEntry.comp, {
          id: epId,
          ...(parsed.method ? { method: parsed.method } : {}),
          ...(parsed.path ? { path: parsed.path } : {}),
          summary: surface,
        });
        pushDiff({ entity_id: ep.id, change_id: chId, kind: "added" });
        if (parsed.method && parsed.path) {
          pushDiff({ entity_id: `${parsed.method} ${parsed.path}`, change_id: chId, kind: "added" });
        }
      }
    }

    for (const mod of spec.modifies_surfaces ?? []) {
      pushDiff({
        entity_id: mod.surface,
        change_id: chId,
        kind: "modified",
        detail: mod.summary,
      });
      if (compEntry && !mod.surface.startsWith("screen:")) {
        applyApiChangeToComponent(compEntry.comp, {
          changeId: chId,
          surface: mod.surface,
          changeKind: "modified",
          summary: mod.summary,
        });
      }
    }

    for (const slice of spec.work_items ?? []) {
      for (const api of slice.api_changes ?? []) {
        if (compEntry) {
          applyApiChangeToComponent(compEntry.comp, {
            changeId: chId,
            surface: api.surface,
            method: api.method,
            path: api.path,
            changeKind: api.change_kind,
            summary: api.summary,
            requestFields: api.request_fields,
            responseFields: api.response_fields,
          });
        } else {
          const epId =
            api.surface && api.surface.startsWith("endpoint:")
              ? api.surface
              : `endpoint:${stripPrefix(spec.target)}/${slugify(`${api.method ?? "op"}-${api.path}`)}`;
          const apiDk = toDiffKind(api.change_kind);
          if (apiDk) {
            pushDiff({
              entity_id: api.surface ?? epId,
              change_id: chId,
              kind: apiDk,
              ...(api.summary ? { detail: api.summary } : {}),
            });
            if (api.method && api.path) {
              pushDiff({
                entity_id: `${api.method.toUpperCase()} ${api.path}`,
                change_id: chId,
                kind: apiDk,
                ...(api.summary ? { detail: api.summary } : {}),
              });
            }
          }
        }
      }

      for (const dc of slice.data_changes ?? []) {
        const { sys: storeSys, store } = ensureStore(dc.store, {
          owner: spec.target,
          system: compEntry?.sys.id ?? spec.system,
        });
        const rec = ensureTableOnStore(store, dc.table, dc.summary);
        const dcDk = toDiffKind(dc.change_kind);
        if (dcDk) {
          pushDiff({
            entity_id: rec.id,
            change_id: chId,
            kind: dcDk,
            ...(dc.summary ? { detail: dc.summary } : {}),
          });
        }
        if (dc.columns && dc.columns.length > 0) {
          mergeFieldDiffsIntoRecord(rec, dc.columns, chId);
        }
        if (compEntry) {
          extraEdges.push({
            from: compEntry.comp.id,
            from_system: compEntry.sys.id,
            to: store.id,
            to_system: storeSys.id,
            kind: "write",
            via: rec.id,
            label: dc.table,
          });
        }
      }

      for (const ev of slice.event_changes ?? []) {
        const { sys: topicSys, topic } = ensureTopic(ev.topic, {
          owner: ev.direction === "publishes" ? spec.target : undefined,
          system: compEntry?.sys.id ?? spec.system,
        });
        const msgId = ev.event.startsWith("message:")
          ? ev.event
          : `message:${stripPrefix(ev.topic)}/${slugify(ev.event)}`;
        const evDk = toDiffKind(ev.change_kind);
        if (evDk) {
          pushDiff({
            entity_id: msgId,
            change_id: chId,
            kind: evDk,
            ...(ev.summary ? { detail: ev.summary } : {}),
          });
        }
        if (ev.change_kind === "added") {
          if (!topic.messages) topic.messages = [];
          if (!topic.messages.some((m) => m.id === msgId || m.name === ev.event)) {
            topic.messages.push({
              id: msgId,
              name: ev.event,
              semantics: "event",
              ...(ev.summary ? { summary: ev.summary } : {}),
            });
          }
        }
        if (compEntry) {
          extraEdges.push({
            from: compEntry.comp.id,
            from_system: compEntry.sys.id,
            to: topic.id,
            to_system: topicSys.id,
            kind: ev.direction === "publishes" ? "publish" : "consume",
            via: msgId,
            label: ev.event,
          });
        }
      }
    }
  }

  // ── 2. Apply capability.data.at_rest & caches_and_ephemeral ───────────────
  for (const storeSpec of capability.data?.at_rest ?? []) {
    const chId = changeIdFor(storeSpec.store);
    const dk = toDiffKind(storeSpec.change_kind);
    if (dk) {
      pushDiff({
        entity_id: storeSpec.store,
        change_id: chId,
        kind: dk,
        ...(storeSpec.notes ? { detail: storeSpec.notes } : {}),
      });
    }
    if (storeSpec.change_kind === "removed") continue;

    const { store } = ensureStore(storeSpec.store, {
      tech: storeSpec.tech,
      owner: storeSpec.owner,
      summary: storeSpec.notes,
    });

    for (const tbl of storeSpec.tables ?? []) {
      const targetNorm = normTableName(tbl.table);
      const existedInBaseline =
        baselineStoreTableKeys.has(`${store.id}|${targetNorm}`) ||
        baselineEvidenceTables.has(targetNorm) ||
        (store.records ?? []).some(
          (r) => normTableName(r.table ?? r.name ?? r.id.split("/").pop() ?? "") === targetNorm,
        );
      const rec = ensureTableOnStore(store, tbl.table, tbl.physical_notes);
      if (!existedInBaseline) {
        pushDiff({
          entity_id: rec.id,
          change_id: chId,
          kind: "added",
          ...(tbl.physical_notes ? { detail: tbl.physical_notes } : {}),
        });
      }
    }

    for (const sc of storeSpec.schema_changes ?? []) {
      const targetNorm = normTableName(sc.table);
      const existedInBaseline =
        baselineStoreTableKeys.has(`${store.id}|${targetNorm}`) ||
        baselineEvidenceTables.has(targetNorm) ||
        (store.records ?? []).some(
          (r) => normTableName(r.table ?? r.name ?? r.id.split("/").pop() ?? "") === targetNorm,
        );
      const rec = ensureTableOnStore(store, sc.table);
      const opLower = (sc.op ?? "").toLowerCase();
      const isDrop = opLower === "drop" || opLower === "drop_table" || opLower === "remove";
      const isExplicitCreate = opLower === "create" || opLower === "create_table";
      const isExplicitAlter =
        opLower === "alter" ||
        opLower === "alter_table" ||
        opLower === "modify" ||
        opLower === "add_column" ||
        (!isExplicitCreate && (sc.add_columns?.length ?? 0) > 0);
      const isCreate = !isDrop && !isExplicitAlter && (isExplicitCreate || !existedInBaseline);
      pushDiff({
        entity_id: rec.id,
        change_id: chId,
        kind: isDrop ? "removed" : isCreate ? "added" : "modified",
      });

      for (const rawCol of sc.columns ?? []) {
        const col = typeof rawCol === "string" ? parseColumnString(rawCol) : rawCol;
        if (!rec.fields.some((f) => f.name.toLowerCase() === col.name.toLowerCase())) {
          rec.fields.push({
            id: col.name,
            name: col.name,
            type: col.type,
            ...("nullable" in col && col.nullable === false ? { required: true } : {}),
          });
          pushDiff({
            entity_id: `${rec.id}#${col.name}`,
            change_id: chId,
            kind: "added",
          });
        }
      }
      for (const col of sc.add_columns ?? []) {
        if (!rec.fields.some((f) => f.name.toLowerCase() === col.name.toLowerCase())) {
          rec.fields.push({
            id: col.name,
            name: col.name,
            type: col.type,
            ...(col.nullable === false ? { required: true } : {}),
          });
          pushDiff({
            entity_id: `${rec.id}#${col.name}`,
            change_id: chId,
            kind: "added",
          });
        }
      }
    }
  }

  for (const cache of capability.data?.caches_and_ephemeral ?? []) {
    const dk = toDiffKind(cache.change_kind);
    if (dk) {
      pushDiff({
        entity_id: cache.where.startsWith("store:") || cache.where.startsWith("cache:") ? cache.where : cache.id,
        change_id: capability.id,
        kind: dk,
        detail: cache.holds,
      });
    }
    if (cache.change_kind === "added" && (cache.where.startsWith("store:") || cache.where.startsWith("cache:"))) {
      ensureStore(cache.where, {
        form: "cache",
        summary: cache.holds,
      });
    }
  }

  // ── 3. Apply capability.design.screens ────────────────────────────────────
  for (const scr of capability.design?.screens ?? []) {
    const dk = toDiffKind(scr.change_kind);
    if (dk) {
      pushDiff({
        entity_id: scr.screen,
        change_id: changeIdFor(scr.screen),
        kind: dk,
        detail: scr.summary,
      });
    }
    if (scr.change_kind === "added") {
      const alreadyExists = afterSystems.some((sys) =>
        sys.components.some((c) => c.screens.screens.some((s) => s.id === scr.screen)),
      );
      if (!alreadyExists) {
        // Attach to first touched app component, or first app component in space
        const touchedAppId = (capability.topology?.components ?? []).find(
          (c) => c.target.startsWith("app:") || c.kind === "app",
        )?.target;
        const targetComp =
          (touchedAppId ? findComponent(touchedAppId)?.comp : undefined) ??
          afterSystems.flatMap((s) => s.components).find((c) => c.component.kind === "app");
        if (targetComp) {
          targetComp.screens.screens.push({
            id: scr.screen,
            name: scr.title ?? humanizeId(scr.screen),
            kind: "page",
            ...(scr.route ? { route: scr.route } : {}),
          });
        }
      }
    }
  }

  // ── 3b. Apply capability.design.interfaces[].operations ───────────────────
  for (const ifaceSpec of capability.design?.interfaces ?? []) {
    let ownerComp = ifaceSpec.owner ? findComponent(ifaceSpec.owner)?.comp : undefined;
    if (!ownerComp && ifaceSpec.surface) {
      const parsedSurf = parseMethodPath(ifaceSpec.surface);
      for (const sys of afterSystems) {
        for (const comp of sys.components) {
          const hit = (comp.contracts.interfaces ?? []).some((iface) =>
            iface.entries.some(
              (e) =>
                e.id === ifaceSpec.surface ||
                (parsedSurf.method &&
                  parsedSurf.path &&
                  (e.method ?? "").toUpperCase() === parsedSurf.method &&
                  e.path &&
                  normalizeRoutePath(`${iface.base_path ?? ""}${e.path}`) === normalizeRoutePath(parsedSurf.path)),
            ),
          );
          if (hit) {
            ownerComp = comp;
            break;
          }
        }
        if (ownerComp) break;
      }
    }
    if (!ownerComp) continue;
    const chId = changeIdFor(ownerComp.id);
    for (const op of ifaceSpec.operations ?? []) {
      const opPath = op.path ?? (op.rpc ? (op.rpc.startsWith("/") ? op.rpc : `/${op.rpc}`) : undefined);
      const opMethod =
        op.method ??
        (op.rpc ? "GRPC" : ifaceSpec.protocol?.toUpperCase() === "GRPC" ? "GRPC" : undefined);
      applyApiChangeToComponent(ownerComp, {
        changeId: chId,
        surface: ifaceSpec.surface,
        method: opMethod,
        path: opPath,
        changeKind: op.change_kind,
        summary: op.summary ?? ifaceSpec.summary,
        requestFields: op.request_fields,
        responseFields: op.response_fields,
      });
    }
  }

  // ── 3c. Apply capability.walkthroughs[].steps[].api_diff & store_diff ─────
  const allWalkthroughs =
    capability.walkthroughs?.walkthroughs ?? capability.manifest.walkthroughs ?? [];
  for (const wt of allWalkthroughs) {
    for (const step of wt.steps) {
      if (step.api_diff) {
        const rawTo = step.to ?? step.system?.to;
        const targetComp = rawTo ? findComponent(rawTo)?.comp : undefined;
        if (targetComp) {
          applyApiChangeToComponent(targetComp, {
            changeId: changeIdFor(targetComp.id),
            surface: step.api_diff.surface,
            method: step.api_diff.method,
            path: step.api_diff.path,
            changeKind: step.diff,
            summary: step.api_diff.summary ?? step.label ?? step.title,
            requestFields: step.api_diff.request_fields,
            responseFields: step.api_diff.response_fields,
          });
        }
      }
      if (step.store_diff && step.store_diff.table && step.store_diff.columns && step.store_diff.columns.length > 0) {
        const storeHit = findStore(step.store_diff.store);
        if (storeHit) {
          const rec = ensureTableOnStore(storeHit.store, step.store_diff.table, step.store_diff.summary);
          const sdDk = toDiffKind(step.diff);
          if (sdDk) {
            pushDiff({
              entity_id: rec.id,
              change_id: changeIdFor(storeHit.store.id),
              kind: sdDk,
              ...(step.store_diff.summary ? { detail: step.store_diff.summary } : {}),
            });
          }
          mergeFieldDiffsIntoRecord(rec, step.store_diff.columns, changeIdFor(storeHit.store.id));
        }
      }
    }
  }

  // ── 4. Derive after_edges via buildIndex + walkthrough/work_item edges ───
  const afterModel: SpaceModel = {
    ...space,
    systems: afterSystems as unknown as readonly LoadedSystem[],
  };
  const afterIndex = buildIndex(afterModel);

  // Build lookup of known entities -> { entityId, systemId }
  const entitySystemMap = new Map<string, string>();
  const screenOwnerMap = new Map<string, { compId: string; sysId: string }>();
  for (const sys of afterSystems) {
    entitySystemMap.set(sys.id, sys.id);
    for (const comp of sys.components) {
      entitySystemMap.set(comp.id, sys.id);
      for (const scr of comp.screens.screens) {
        screenOwnerMap.set(scr.id, { compId: comp.id, sysId: sys.id });
      }
    }
    for (const st of sys.stores) entitySystemMap.set(st.id, sys.id);
    for (const tp of sys.topics) entitySystemMap.set(tp.id, sys.id);
  }
  const externalIds = new Set(space.externals.map((e) => e.id));

  // Extract proposed edges from walkthrough steps
  for (const wt of allWalkthroughs) {
    for (const step of wt.steps) {
      if (step.kind === "return") continue;
      const rawFrom = step.from ?? step.system?.from;
      const rawTo = step.to ?? step.system?.to;
      if (!rawFrom || !rawTo) continue;
      if (rawFrom.startsWith("actor:") || rawTo.startsWith("actor:")) continue;

      const resolvedFrom = rawFrom.startsWith("screen:")
        ? screenOwnerMap.get(rawFrom)?.compId
        : rawFrom;
      const resolvedTo = rawTo.startsWith("screen:")
        ? screenOwnerMap.get(rawTo)?.compId
        : rawTo;
      if (!resolvedFrom || !resolvedTo || resolvedFrom === resolvedTo) continue;

      const fromSys = entitySystemMap.get(resolvedFrom);
      const toSys = entitySystemMap.get(resolvedTo);
      const toIsExternal = externalIds.has(resolvedTo);
      if (!fromSys || (!toSys && !toIsExternal)) continue;

      let edgeKind: EdgeKind = "call";
      if (step.kind === "read" || step.kind === "cache") edgeKind = "read";
      else if (step.kind === "write") edgeKind = "write";
      else if (step.kind === "publish") edgeKind = "publish";
      else if (step.kind === "consume") edgeKind = "consume";
      else if (resolvedTo.startsWith("store:") || resolvedTo.startsWith("cache:")) edgeKind = "read";
      else if (resolvedTo.startsWith("topic:")) edgeKind = "publish";

      const via =
        step.api_diff?.surface ??
        step.system?.edge ??
        (step.api_diff?.method && step.api_diff?.path
          ? `${step.api_diff.method} ${step.api_diff.path}`
          : `${wt.id}#step-${step.step}`);

      extraEdges.push({
        from: resolvedFrom,
        from_system: fromSys,
        to: resolvedTo,
        ...(toSys ? { to_system: toSys } : {}),
        kind: edgeKind,
        via,
        ...(step.label ?? step.title ? { label: step.label ?? step.title } : {}),
      });
    }
  }

  // Merge and deduplicate edges
  const mergedEdges: DerivedEdge[] = [...afterIndex.edges];
  const edgeKeys = new Set(
    mergedEdges.map((e) => `${e.from}|${e.to}|${e.kind}`),
  );
  for (const edge of extraEdges) {
    const key = `${edge.from}|${edge.to}|${edge.kind}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    mergedEdges.push(edge);
  }

  return {
    after_systems: afterSystems as unknown as readonly LoadedSystem[],
    after_edges: mergedEdges,
    diff,
  };
}
