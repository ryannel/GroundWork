import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  openSpaceStore,
  type SearchHit,
  type SpaceStore,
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
