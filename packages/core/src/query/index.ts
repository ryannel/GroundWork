import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  openSpaceStore,
  type SearchHit,
  type SpaceStore,
  type StoredCodeEdgeRow,
  type StoredCodeSymbolRow,
  type StoredEdgeRow,
  type StoredEntityRow,
  type StoredGapRow,
  type StoredScreenBlueprintRow,
  type StoredStepRow,
} from "../store/sqlite-store.js";

/**
 * Walks up from `startDir` (default `process.cwd()`) looking for a GroundWork workspace
 * (`space.yaml`, `workspace.yaml`, or `project.yaml`).
 */
export function findNearestWorkspaceDir(startDir = process.cwd()): string | undefined {
  let current = path.resolve(startDir);
  for (let i = 0; i < 12; i++) {
    if (
      fs.existsSync(path.join(current, "space.yaml")) ||
      fs.existsSync(path.join(current, "workspace.yaml")) ||
      fs.existsSync(path.join(current, "project.yaml"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

export interface FindQueryOptions {
  readonly kind?: string;
  readonly system_id?: string;
  readonly component_id?: string;
  readonly limit?: number;
}

export interface FindQueryResult {
  readonly query: string;
  readonly total: number;
  readonly hits: readonly SearchHit[];
}

export function queryFind(store: SpaceStore, query: string, options?: FindQueryOptions): FindQueryResult {
  const hits = store.search(query, options);
  return {
    query,
    total: hits.length,
    hits,
  };
}

export interface ImpactQueryOptions {
  readonly direction?: "upstream" | "downstream" | "both";
  readonly depth?: number;
  readonly edgeKinds?: readonly string[];
}

export interface ImpactQueryResult {
  readonly root: StoredEntityRow | { readonly id: string; readonly missing: true };
  readonly direction: "upstream" | "downstream" | "both";
  readonly depth: number;
  readonly impacted: ReturnType<SpaceStore["traverseImpact"]>;
  readonly impacted_systems: readonly string[];
  readonly impacted_components: readonly string[];
}

export function queryImpact(store: SpaceStore, entityId: string, options?: ImpactQueryOptions): ImpactQueryResult {
  const direction = options?.direction ?? "both";
  const depth = options?.depth ?? 4;
  const root = store.getEntity(entityId) ?? { id: entityId, missing: true as const };
  const impacted = store.traverseImpact(entityId, {
    direction,
    depth,
    edgeKinds: options?.edgeKinds,
  });

  const systems = new Set<string>();
  const components = new Set<string>();
  for (const row of impacted) {
    if (row.system_id) systems.add(row.system_id);
    if (row.component_id) components.add(row.component_id);
  }

  return {
    root,
    direction,
    depth,
    impacted,
    impacted_systems: [...systems].sort(),
    impacted_components: [...components].sort(),
  };
}

export interface TraceHop {
  readonly entity_id: string;
  readonly kind: string | null;
  readonly name: string | null;
  readonly system_id: string | null;
  readonly component_id: string | null;
  readonly summary: string | null;
  readonly steps?: readonly StoredStepRow[];
}

export interface TraceQueryResult {
  readonly from: string;
  readonly to?: string;
  readonly found: boolean;
  readonly hops: readonly TraceHop[];
}

export function queryTrace(
  store: SpaceStore,
  fromId: string,
  options?: { readonly to?: string; readonly maxDepth?: number },
): TraceQueryResult {
  if (options?.to) {
    const pathIds = store.findPath(fromId, options.to, { maxDepth: options.maxDepth });
    if (!pathIds) {
      return { from: fromId, to: options.to, found: false, hops: [] };
    }
    const hops: TraceHop[] = pathIds.map((id) => {
      const ent = store.getEntity(id);
      const steps = ent && (ent.kind === "handler" || ent.kind === "procedure") ? store.getStepsForContainer(id) : undefined;
      return {
        entity_id: id,
        kind: ent?.kind ?? null,
        name: ent?.name ?? null,
        system_id: ent?.system_id ?? null,
        component_id: ent?.component_id ?? null,
        summary: ent?.summary ?? null,
        ...(steps && steps.length > 0 ? { steps } : {}),
      };
    });
    return { from: fromId, to: options.to, found: true, hops };
  }

  // Forward downstream trace from a single starting entity
  const root = store.getEntity(fromId);
  const downstream = store.traverseImpact(fromId, {
    direction: "downstream",
    depth: options?.maxDepth ?? 6,
  });
  const hops: TraceHop[] = [];
  if (root) {
    const rootSteps =
      root.kind === "handler" || root.kind === "procedure" ? store.getStepsForContainer(root.id) : undefined;
    hops.push({
      entity_id: root.id,
      kind: root.kind,
      name: root.name,
      system_id: root.system_id,
      component_id: root.component_id,
      summary: root.summary,
      ...(rootSteps && rootSteps.length > 0 ? { steps: rootSteps } : {}),
    });
  }
  for (const row of downstream) {
    const ent = store.getEntity(row.entity_id);
    const steps =
      ent && (ent.kind === "handler" || ent.kind === "procedure") ? store.getStepsForContainer(ent.id) : undefined;
    hops.push({
      entity_id: row.entity_id,
      kind: ent?.kind ?? row.entity_kind,
      name: ent?.name ?? row.entity_name,
      system_id: ent?.system_id ?? row.system_id,
      component_id: ent?.component_id ?? row.component_id,
      summary: ent?.summary ?? null,
      ...(steps && steps.length > 0 ? { steps } : {}),
    });
  }
  return { from: fromId, found: hops.length > 0, hops };
}

export type ContextFocus = "all" | "behavior" | "contracts" | "data" | "gaps" | "ui";

export interface ContextPacket {
  readonly entity: StoredEntityRow;
  readonly focus: ContextFocus;
  readonly budget_tokens: number;
  readonly estimated_tokens: number;
  readonly truncated: boolean;
  readonly edges: {
    readonly outgoing: readonly StoredEdgeRow[];
    readonly incoming: readonly StoredEdgeRow[];
  };
  readonly steps?: readonly StoredStepRow[];
  readonly screens?: readonly StoredScreenBlueprintRow[];
  readonly gaps?: readonly StoredGapRow[];
  readonly related_entities?: readonly StoredEntityRow[];
}

function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4);
}

/**
 * Builds a token-budgeted context packet around any entity ID (system, component, endpoint,
 * handler, record, screen, etc.) tailored for LLM Q&A and discovery.
 */
export function queryContext(
  store: SpaceStore,
  entityId: string,
  options?: { readonly budget?: number; readonly focus?: ContextFocus },
): ContextPacket | null {
  const entity = store.getEntity(entityId);
  if (!entity) return null;

  const budget = Math.max(400, options?.budget ?? 4000);
  const focus = options?.focus ?? "all";
  const rawEdges = store.getEdgesForEntity(entityId);
  let outgoingEdges = rawEdges.outgoing;
  let incomingEdges = rawEdges.incoming;

  let steps: StoredStepRow[] | undefined;
  if (focus === "all" || focus === "behavior") {
    if (entity.kind === "handler" || entity.kind === "procedure") {
      steps = store.getStepsForContainer(entityId);
    } else if (entity.kind === "endpoint" || entity.kind === "record" || entity.kind === "message") {
      steps = store.getStepsTargeting(entityId);
    }
  }

  let screens: StoredScreenBlueprintRow[] | undefined;
  if (focus === "all" || focus === "ui") {
    const compId = entity.kind === "component" ? entity.id : entity.component_id;
    if (compId) {
      screens = store.getScreenBlueprintsForComponent(compId);
    }
  }

  let gaps: StoredGapRow[] | undefined;
  if (focus === "all" || focus === "gaps") {
    if (entity.kind === "component") {
      gaps = store.queryGaps({ component_id: entity.id, limit: 50 });
    } else if (entity.kind === "system") {
      gaps = store.queryGaps({ system_id: entity.id, limit: 50 });
    } else if (entity.component_id) {
      gaps = store.queryGaps({ component_id: entity.component_id, limit: 25 });
    }
  }

  let relatedEntities: StoredEntityRow[] | undefined;
  if (entity.kind === "component" && (focus === "all" || focus === "contracts" || focus === "data")) {
    relatedEntities = store.listEntities({ component_id: entity.id }).filter((e) => e.id !== entity.id);
    if (focus === "contracts") {
      relatedEntities = relatedEntities.filter((e) =>
        ["endpoint", "subscription", "job", "screen"].includes(e.kind),
      );
    } else if (focus === "data") {
      relatedEntities = relatedEntities.filter((e) => ["store", "record", "topic", "message"].includes(e.kind));
    }
  }

  // Enforce token budget by trimming lowest-priority lists first, including edges
  let truncated = false;
  const trimToBudget = () => {
    const packet = {
      entity,
      focus,
      budget_tokens: budget,
      edges: { outgoing: outgoingEdges, incoming: incomingEdges },
      steps,
      screens,
      gaps,
      related_entities: relatedEntities,
    };
    return estimateTokens(packet);
  };

  while (trimToBudget() > budget) {
    truncated = true;
    if (relatedEntities && relatedEntities.length > 5) {
      relatedEntities = relatedEntities.slice(0, Math.max(5, Math.floor(relatedEntities.length / 2)));
    } else if (gaps && gaps.length > 5) {
      gaps = gaps.slice(0, Math.max(5, Math.floor(gaps.length / 2)));
    } else if (screens && screens.length > 3) {
      screens = screens.slice(0, Math.max(3, Math.floor(screens.length / 2)));
    } else if (steps && steps.length > 10) {
      steps = steps.slice(0, Math.max(10, Math.floor(steps.length / 2)));
    } else if (outgoingEdges.length > 10) {
      outgoingEdges = outgoingEdges.slice(0, Math.max(10, Math.floor(outgoingEdges.length / 2)));
    } else if (incomingEdges.length > 10) {
      incomingEdges = incomingEdges.slice(0, Math.max(10, Math.floor(incomingEdges.length / 2)));
    } else if (relatedEntities && relatedEntities.length > 0) {
      relatedEntities = relatedEntities.slice(0, Math.floor(relatedEntities.length / 2));
    } else if (screens && screens.length > 0) {
      screens = screens.slice(0, Math.floor(screens.length / 2));
    } else if (steps && steps.length > 0) {
      steps = steps.slice(0, Math.floor(steps.length / 2));
    } else if (outgoingEdges.length > 0) {
      outgoingEdges = outgoingEdges.slice(0, Math.floor(outgoingEdges.length / 2));
    } else if (incomingEdges.length > 0) {
      incomingEdges = incomingEdges.slice(0, Math.floor(incomingEdges.length / 2));
    } else if (gaps && gaps.length > 0) {
      gaps = gaps.slice(0, Math.floor(gaps.length / 2));
    } else {
      break;
    }
  }

  const estimated = trimToBudget();
  return {
    entity,
    focus,
    budget_tokens: budget,
    estimated_tokens: estimated,
    truncated,
    edges: { outgoing: outgoingEdges, incoming: incomingEdges },
    ...(steps ? { steps } : {}),
    ...(screens ? { screens } : {}),
    ...(gaps ? { gaps } : {}),
    ...(relatedEntities ? { related_entities: relatedEntities } : {}),
  };
}

export interface OverviewSystemEntry {
  readonly id: string;
  readonly name: string;
  readonly domain_id: string | null;
  readonly summary: string | null;
  readonly components: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: string | null;
    readonly summary: string | null;
  }[];
  readonly stores: readonly { readonly id: string; readonly name: string }[];
  readonly topics: readonly { readonly id: string; readonly name: string }[];
}

export interface OverviewQueryResult {
  readonly counts: {
    readonly systems: number;
    readonly components: number;
    readonly endpoints: number;
    readonly stores: number;
    readonly topics: number;
    readonly flows: number;
    readonly capabilities: number;
    readonly initiatives: number;
    readonly code_symbols: number;
    readonly code_edges: number;
  };
  readonly systems: readonly OverviewSystemEntry[];
  readonly externals: readonly { readonly id: string; readonly name: string; readonly summary: string | null }[];
  readonly flows: readonly { readonly id: string; readonly name: string; readonly summary: string | null }[];
  readonly initiatives: readonly { readonly id: string; readonly name: string; readonly status: string | null; readonly summary: string | null }[];
  readonly capabilities: readonly { readonly id: string; readonly name: string; readonly status: string | null; readonly summary: string | null }[];
  readonly system_connections: readonly {
    readonly from: string;
    readonly to: string;
    readonly kinds: readonly string[];
    readonly count: number;
  }[];
}

/**
 * Produces a compact bird's-eye topology of the entire Space so humans and agents
 * can orient in a single call before drilling into specific entities or symbols.
 */
export function queryOverview(store: SpaceStore): OverviewQueryResult {
  const allSystems = store.listEntities({ kind: "system" });
  const allComponents = store.listEntities({ kind: "component" });
  const allEndpoints = store.listEntities({ kind: "endpoint" });
  const allStores = store.listEntities({ kind: "store" });
  const allTopics = store.listEntities({ kind: "topic" });
  const allExternals = store.listEntities({ kind: "external" });
  const allFlows = store.listEntities({ kind: "flow" });
  const allInitiatives = store.listEntities({ kind: "initiative" });
  const allCapabilities = store.listEntities({ kind: "capability" });
  const codeStats = store.getCodeSymbolStats();

  const compsBySystem = new Map<string, StoredEntityRow[]>();
  for (const c of allComponents) {
    const key = c.system_id ?? "_unassigned";
    const list = compsBySystem.get(key) ?? [];
    list.push(c);
    compsBySystem.set(key, list);
  }
  const storesBySystem = new Map<string, StoredEntityRow[]>();
  for (const s of allStores) {
    const key = s.system_id ?? "_unassigned";
    const list = storesBySystem.get(key) ?? [];
    list.push(s);
    storesBySystem.set(key, list);
  }
  const topicsBySystem = new Map<string, StoredEntityRow[]>();
  for (const t of allTopics) {
    const key = t.system_id ?? "_unassigned";
    const list = topicsBySystem.get(key) ?? [];
    list.push(t);
    topicsBySystem.set(key, list);
  }

  const systems: OverviewSystemEntry[] = allSystems.map((sys) => ({
    id: sys.id,
    name: sys.name,
    domain_id: sys.domain_id,
    summary: sys.summary,
    components: (compsBySystem.get(sys.id) ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.component_kind,
      summary: c.summary,
    })),
    stores: (storesBySystem.get(sys.id) ?? []).map((s) => ({ id: s.id, name: s.name })),
    topics: (topicsBySystem.get(sys.id) ?? []).map((t) => ({ id: t.id, name: t.name })),
  }));

  // Aggregate inter-system edges
  const connMap = new Map<string, { from: string; to: string; kinds: Set<string>; count: number }>();
  for (const edge of store.getAllEdges()) {
    if (!edge.from_system_id || !edge.to_system_id || edge.from_system_id === edge.to_system_id) continue;
    const key = `${edge.from_system_id}=>${edge.to_system_id}`;
    const bucket = connMap.get(key) ?? {
      from: edge.from_system_id,
      to: edge.to_system_id,
      kinds: new Set<string>(),
      count: 0,
    };
    bucket.kinds.add(edge.kind);
    bucket.count++;
    connMap.set(key, bucket);
  }
  const system_connections = [...connMap.values()]
    .sort((a, b) => b.count - a.count || a.from.localeCompare(b.from))
    .slice(0, 40)
    .map((c) => ({ from: c.from, to: c.to, kinds: [...c.kinds].sort(), count: c.count }));

  const shortSummary = (s: string | null | undefined, max = 120): string | null => {
    if (!s) return null;
    const clean = s.replace(/\s+/g, " ").trim();
    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
  };

  return {
    counts: {
      systems: allSystems.length,
      components: allComponents.length,
      endpoints: allEndpoints.length,
      stores: allStores.length,
      topics: allTopics.length,
      flows: allFlows.length,
      capabilities: allCapabilities.length,
      initiatives: allInitiatives.length,
      code_symbols: codeStats.symbols,
      code_edges: codeStats.edges,
    },
    systems: systems.map((sys) => ({
      ...sys,
      summary: shortSummary(sys.summary),
      components: sys.components.map((c) => ({ ...c, summary: shortSummary(c.summary, 90) })),
    })),
    externals: allExternals.slice(0, 30).map((e) => ({ id: e.id, name: e.name, summary: shortSummary(e.summary, 90) })),
    flows: allFlows.slice(0, 25).map((f) => ({ id: f.id, name: f.name, summary: shortSummary(f.summary, 90) })),
    initiatives: allInitiatives.map((i) => ({ id: i.id, name: i.name, status: i.status, summary: shortSummary(i.summary, 90) })),
    capabilities: allCapabilities.map((c) => ({ id: c.id, name: c.name, status: c.status, summary: shortSummary(c.summary, 90) })),
    system_connections,
  };
}

export interface SymbolQueryResult {
  readonly symbol: StoredCodeSymbolRow;
  readonly callers: readonly (StoredCodeEdgeRow & {
    readonly caller_name?: string | null;
    readonly caller_kind?: string | null;
    readonly caller_signature?: string | null;
  })[];
  readonly callees: readonly (StoredCodeEdgeRow & {
    readonly target_name?: string | null;
    readonly target_kind?: string | null;
    readonly target_file?: string | null;
    readonly target_line?: number | null;
    readonly target_signature?: string | null;
  })[];
  readonly alternate_matches?: readonly {
    readonly id: string;
    readonly repo_key: string;
    readonly name: string;
    readonly kind: string;
    readonly file: string;
    readonly start_line: number;
  }[];
}

/**
 * Resolves a scanned code symbol by exact ID, repo::symbol_id, or free-text search,
 * returning its signature, location, callers, and callees from .groundwork/index.db.
 */
export function querySymbol(
  store: SpaceStore,
  queryOrId: string,
  options?: { readonly repo_key?: string; readonly limit?: number },
): SymbolQueryResult | null {
  const direct = store.getCodeSymbol(queryOrId, options?.repo_key);
  let target = direct;
  let alternates: StoredCodeSymbolRow[] = [];

  if (!target) {
    const hits = store.searchSymbols(queryOrId, { repo_key: options?.repo_key, limit: 6 });
    if (hits.length === 0) return null;
    target = hits[0]!;
    alternates = hits.slice(1);
  }

  const edges = store.getCodeSymbolEdges(target.repo_key, target.symbol_id, options?.limit ?? 30);
  return {
    symbol: target,
    callers: edges.callers,
    callees: edges.callees,
    ...(alternates.length > 0
      ? {
          alternate_matches: alternates.map((a) => ({
            id: a.id,
            repo_key: a.repo_key,
            name: a.name,
            kind: a.kind,
            file: a.file,
            start_line: a.start_line,
          })),
        }
      : {}),
  };
}

export function withSpaceStore<T>(spaceDir: string, fn: (store: SpaceStore) => T): T {
  const store = openSpaceStore(spaceDir);
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

export interface SqlQueryResult {
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
  readonly row_count: number;
  readonly limit: number;
  readonly truncated: boolean;
}

export interface SqlTableSchema {
  readonly name: string;
  readonly row_count: number;
  readonly columns: readonly {
    readonly name: string;
    readonly type: string;
    readonly notnull: boolean;
    readonly pk: boolean;
  }[];
}

const DEFAULT_SQL_LIMIT = 200;
const MAX_SQL_LIMIT = 2000;

/**
 * Strips SQL comments and string literals to verify there is only a single statement
 * and that it begins with a read-only keyword.
 */
function validateReadOnlySql(rawSql: string): string {
  const trimmed = rawSql.trim();
  if (!trimmed) {
    throw new Error("SQL query is empty.");
  }

  let normalized = "";
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i]!;
    const next = trimmed[i + 1];

    // Single-line comment
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < trimmed.length && trimmed[i] !== "\n") i++;
      normalized += " ";
      continue;
    }
    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < trimmed.length && !(trimmed[i] === "*" && trimmed[i + 1] === "/")) i++;
      i += 2;
      normalized += " ";
      continue;
    }
    // Single-quoted or double-quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      while (i < trimmed.length) {
        if (trimmed[i] === quote) {
          if (trimmed[i + 1] === quote) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      normalized += " '' ";
      continue;
    }

    normalized += ch;
    i++;
  }

  // Allow at most a single trailing semicolon
  const stripped = normalized.trim().replace(/;+\s*$/, "");
  if (stripped.includes(";")) {
    throw new Error("Only a single read-only SQL statement is allowed.");
  }

  const head = stripped.match(/^([A-Za-z_]+)/)?.[1]?.toUpperCase();
  if (head === "PRAGMA") {
    const pragmaName = stripped.match(/^PRAGMA\s+(?:[A-Za-z_]+\.)?([A-Za-z_]+)/i)?.[1]?.toLowerCase();
    const allowedPragmas = new Set(["table_info", "table_list", "index_list", "index_info", "foreign_key_list"]);
    if (!pragmaName || !allowedPragmas.has(pragmaName)) {
      throw new Error(`PRAGMA '${pragmaName ?? ""}' is not allowed in read-only mode.`);
    }
  } else if (head !== "SELECT" && head !== "WITH" && head !== "EXPLAIN") {
    throw new Error(`Only read-only SELECT, WITH, EXPLAIN, or schema PRAGMA queries are allowed (got '${head ?? "unknown"}').`);
  }

  return trimmed.replace(/;+\s*$/, "");
}

/**
 * Executes a single read-only SQL query against the workspace's SQLite index (`index.db`).
 * Opens a dedicated read-only connection with `PRAGMA query_only = ON` and streams up to `limit` rows.
 */
export function querySql(
  store: SpaceStore,
  rawSql: string,
  options?: { readonly limit?: number },
): SqlQueryResult {
  const sql = validateReadOnlySql(rawSql);
  const rawLimit = options?.limit ?? DEFAULT_SQL_LIMIT;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), MAX_SQL_LIMIT) : DEFAULT_SQL_LIMIT;

  if (store.dbPath === ":memory:") {
    throw new Error("querySql requires a file-backed SpaceStore (index.db).");
  }

  const roDb = new DatabaseSync(store.dbPath, { readOnly: true });
  try {
    roDb.exec("PRAGMA query_only = ON;");
    roDb.exec("PRAGMA busy_timeout = 3000;");
    const stmt = roDb.prepare(sql);
    const rows: Record<string, unknown>[] = [];
    let truncated = false;

    for (const row of stmt.iterate()) {
      if (rows.length >= limit) {
        truncated = true;
        break;
      }
      rows.push({ ...(row as Record<string, unknown>) });
    }

    const columns = rows.length > 0 ? Object.keys(rows[0]!) : [];
    return {
      columns,
      rows,
      row_count: rows.length,
      limit,
      truncated,
    };
  } finally {
    roDb.close();
  }
}

/**
 * Returns user-facing table schemas and row counts for the workspace's SQLite index.
 */
export function querySchema(store: SpaceStore): readonly SqlTableSchema[] {
  if (store.dbPath === ":memory:") {
    throw new Error("querySchema requires a file-backed SpaceStore (index.db).");
  }

  const roDb = new DatabaseSync(store.dbPath, { readOnly: true });
  try {
    roDb.exec("PRAGMA query_only = ON;");
    const tableRows = roDb
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type IN ('table', 'view')
           AND name NOT LIKE 'sqlite_%'
           AND name NOT LIKE 'fts_entities_%'
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>;

    return tableRows.map(({ name }) => {
      const safeName = name.replace(/"/g, '""');
      const cols = roDb.prepare(`PRAGMA table_info("${safeName}")`).all() as Array<{
        name: string;
        type: string;
        notnull: number;
        pk: number;
      }>;
      let rowCount = 0;
      try {
        const cnt = roDb.prepare(`SELECT COUNT(*) AS c FROM "${safeName}"`).get() as { c: number } | undefined;
        rowCount = cnt?.c ?? 0;
      } catch {
        rowCount = 0;
      }
      return {
        name,
        row_count: rowCount,
        columns: cols.map((c) => ({
          name: c.name,
          type: c.type || "TEXT",
          notnull: c.notnull === 1,
          pk: c.pk > 0,
        })),
      };
    });
  } finally {
    roDb.close();
  }
}
