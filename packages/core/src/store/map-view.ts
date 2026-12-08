import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DomainsFile, MapComponent, MapDomain, MapEdge, MapGraph, MapStore, MapSystem, MapTopic, SystemFile } from "@groundwork/schema";
import { defaultFileCache } from "../file-cache.js";
import { SQLITE_SCHEMA_VERSION } from "./sqlite-store.js";

export interface MapScope {
  readonly expanded: readonly string[];
  readonly selected?: string;
}

export const MAX_EXPANDED_SYSTEMS = 100;

interface SystemRow {
  id: string;
  name: string;
  purpose: string | null;
  domain: string | null;
  mapped: number;
  component_count: number;
  store_count: number;
  topic_count: number;
}

interface AssetRow {
  system_id: string | null;
  id: string;
  name: string;
  form: string | null;
  tech: string | null;
  owner: string | null;
  notes: string | null;
  item_count: number;
}

interface ComponentRow {
  system_id: string;
  id: string;
  name: string;
  component_kind: MapComponent["component"]["kind"];
  does: string | null;
  tech: string | null;
  group_name: string | null;
  api_count: number;
  job_count: number;
  subscription_count: number;
  handler_count: number;
  zone_count: number;
  export_count: number;
  dependency_count: number;
}

function bucket<T>(rows: readonly T[], key: (row: T) => string | null): Map<string | null, T[]> {
  const result = new Map<string | null, T[]>();
  for (const row of rows) {
    const id = key(row);
    const list = result.get(id);
    if (list) list.push(row);
    else result.set(id, [row]);
  }
  return result;
}

function store(row: AssetRow): MapStore {
  return {
    id: row.id, name: row.name, form: row.form ?? "database", tech: row.tech ?? undefined,
    owner: row.owner ?? undefined, notes: row.notes ?? undefined, table_count: row.item_count,
  };
}

function topic(row: AssetRow): MapTopic {
  return {
    id: row.id, name: row.name, form: row.form ?? "topic", tech: row.tech ?? undefined,
    owner: row.owner ?? undefined, message_count: row.item_count,
  };
}

function component(row: ComponentRow): MapComponent {
  return {
    id: row.id,
    component: {
      name: row.name, kind: row.component_kind, does: row.does ?? undefined,
      tech: row.tech ?? undefined, group: row.group_name ?? undefined,
    },
    api_count: row.api_count, handler_count: row.handler_count, job_count: row.job_count,
    subscription_count: row.subscription_count, zone_count: row.zone_count,
    export_count: row.export_count, dependency_count: row.dependency_count,
  };
}

function listAssets(db: DatabaseSync, kind: "store" | "topic", scope: string) {
  const items = kind === "store" ? "$.records" : "$.messages";
  const rows = db.prepare(`
    SELECT system_id, id, name, component_id AS owner, payload_json ->> '$.form' AS form,
           payload_json ->> '$.tech' AS tech, payload_json ->> '$.notes' AS notes,
           COALESCE(json_array_length(payload_json, '${items}'), 0) AS item_count
      FROM entities
     WHERE kind = ? AND (system_id IS NULL OR system_id IN (SELECT value FROM json_each(?)))
     ORDER BY id
  `).all(kind, scope) as unknown as AssetRow[];
  return bucket(rows, row => row.system_id);
}

function listComponents(db: DatabaseSync, scope: string) {
  const rows = db.prepare(`
    WITH expanded AS (SELECT value AS id FROM json_each(?)), totals AS (
      SELECT component_id,
             SUM(kind = 'endpoint') AS api_count,
             SUM(kind = 'handler') AS handler_count,
             SUM(kind = 'job') AS job_count,
             SUM(kind = 'subscription') AS subscription_count
        FROM entities
       WHERE kind IN ('endpoint', 'handler', 'job', 'subscription') AND system_id IN (SELECT id FROM expanded)
       GROUP BY component_id
    )
    SELECT e.system_id, e.id, e.name, e.component_kind, e.payload_json ->> '$.does' AS does,
           e.payload_json ->> '$.tech' AS tech, e.payload_json ->> '$.group' AS group_name,
           COALESCE(t.api_count, 0) AS api_count, COALESCE(t.handler_count, 0) AS handler_count,
           COALESCE(t.job_count, 0) AS job_count, COALESCE(t.subscription_count, 0) AS subscription_count,
           COALESCE(json_array_length(e.payload_json, '$.orientation.zones'), 0) AS zone_count,
           COALESCE(json_array_length(e.payload_json, '$.public_modules'), 0) AS export_count,
           COALESCE(json_array_length(e.payload_json, '$.depends_on'), 0) AS dependency_count
      FROM entities e LEFT JOIN totals t ON e.id = t.component_id
     WHERE e.kind = 'component' AND e.system_id IN (SELECT id FROM expanded)
     ORDER BY e.id
  `).all(scope) as unknown as ComponentRow[];
  return bucket(rows, row => row.system_id);
}

function listEdges(db: DatabaseSync, scope: string): MapEdge[] {
  // Retain original endpoints inside expanded systems and keep always-visible assets. Edges between
  // collapsed systems only need one row per direction and kind, with the original multiplicity.
  const rows = db.prepare(`
    WITH expanded AS (SELECT value AS id FROM json_each(?)),
    assets AS (SELECT id FROM entities WHERE kind IN ('store', 'topic', 'external') AND system_id IS NULL),
    visible AS (
      SELECT
        CASE WHEN from_system_id IN (SELECT id FROM expanded) OR from_id IN (SELECT id FROM assets)
             THEN from_id ELSE COALESCE(from_system_id, from_id) END AS src,
        CASE WHEN to_system_id IN (SELECT id FROM expanded) OR to_id IN (SELECT id FROM assets)
             THEN to_id ELSE COALESCE(to_system_id, to_id) END AS dst,
        from_system_id, to_system_id, kind, label
      FROM edges
    )
    SELECT src AS "from", dst AS "to", COALESCE(from_system_id, src) AS from_system,
           to_system_id AS to_system, kind, COUNT(*) AS count,
           CASE WHEN COUNT(*) = 1 AND (src <> from_system_id OR dst <> to_system_id) THEN MIN(label) END AS label
      FROM visible
     WHERE src <> dst
     GROUP BY src, dst, from_system_id, to_system_id, kind
     ORDER BY src, dst, kind, from_system_id, to_system_id
  `).all(scope) as unknown as Array<Omit<MapEdge, "label" | "to_system"> & { label: string | null; to_system: string | null }>;
  return rows.map(({ label, to_system, ...row }) => ({
    ...row, ...(to_system ? { to_system } : {}), ...(label ? { label } : {}),
  }));
}

export function mapGraphVersion(graph: MapGraph): string {
  return createHash("sha256").update(JSON.stringify(graph)).digest("base64url");
}

export function readIndexedMap(spaceDir: string, scope: MapScope): {
  revision: number;
  graph: MapGraph;
  selected_system?: string;
} | null {
  const dbPath = path.join(spaceDir, ".groundwork", "index.db");
  if (!fs.existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 50 });
  try {
    db.exec("BEGIN");
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'schema_meta'").get()) return null;
    const metadata = db.prepare("SELECT key, value FROM schema_meta WHERE key IN ('revision', 'db_schema_version')").all();
    const meta = new Map(metadata.map(row => [row.key, row.value]));
    const revision = Number(meta.get("revision") ?? 0);
    if (meta.get("db_schema_version") !== SQLITE_SCHEMA_VERSION || revision <= 0) return null;

    const selected = scope.selected
      ? db.prepare("SELECT kind, system_id FROM entities WHERE id = ?").get(scope.selected)
      : undefined;
    const selectedSystem = selected?.kind !== "system" && typeof selected?.system_id === "string"
      ? selected.system_id
      : undefined;
    const expanded = [...new Set([...(selectedSystem ? [selectedSystem] : []), ...scope.expanded])];
    const filter = JSON.stringify(expanded.slice(0, MAX_EXPANDED_SYSTEMS + 1));
    const systems = db.prepare(`
      WITH counts AS (
        SELECT system_id, SUM(kind = 'component') AS component_count,
               SUM(kind = 'store') AS store_count, SUM(kind = 'topic') AS topic_count
          FROM entities
         WHERE kind IN ('component', 'store', 'topic') AND system_id IS NOT NULL
         GROUP BY system_id
      )
      SELECT e.id, e.name, e.domain_id AS domain, e.payload_json ->> '$.purpose' AS purpose,
             COALESCE(e.payload_json ->> '$.mapped', 0) AS mapped,
             COALESCE(c.component_count, 0) AS component_count, COALESCE(c.store_count, 0) AS store_count,
             COALESCE(c.topic_count, 0) AS topic_count
        FROM entities e LEFT JOIN counts c ON e.id = c.system_id
       WHERE e.kind = 'system' ORDER BY e.id
    `).all() as unknown as SystemRow[];
    const components = expanded.length ? listComponents(db, filter) : new Map<string, ComponentRow[]>();
    const stores = listAssets(db, "store", filter);
    const topics = listAssets(db, "topic", filter);
    const domains = db.prepare(`
      SELECT id, name, domain_id AS parent,
             COALESCE(payload_json ->> '$.purpose', summary) AS purpose,
             payload_json ->> '$.org_scope' AS org_scope
        FROM entities
       WHERE kind = 'domain'
       ORDER BY id
    `).all().map((row): MapDomain => ({
      id: String(row.id),
      name: String(row.name),
      ...(typeof row.parent === "string" && row.parent ? { parent: row.parent } : {}),
      ...(typeof row.purpose === "string" && row.purpose ? { purpose: row.purpose } : {}),
      ...(row.org_scope === "in_org" || row.org_scope === "other_org" ? { org_scope: row.org_scope } : {}),
    }));
    const externals = db.prepare(`
      SELECT id, name, summary,
             payload_json ->> '$.boundary' AS boundary,
             payload_json ->> '$.vendor' AS vendor,
             payload_json ->> '$.role' AS role,
             payload_json ->> '$.access' AS access,
             payload_json ->> '$.access_note' AS access_note
        FROM entities
       WHERE kind = 'external'
       ORDER BY id
    `).all().map((row): MapExternal => ({
      id: String(row.id),
      external: {
        name: String(row.name),
        summary: String(row.summary ?? ""),
        ...(typeof row.boundary === "string" && row.boundary ? { boundary: row.boundary as MapExternal["external"]["boundary"] } : {}),
        ...(typeof row.vendor === "string" && row.vendor ? { vendor: row.vendor } : {}),
        ...(row.role === "business" || row.role === "infrastructure" ? { role: row.role } : {}),
        ...(typeof row.access === "string" && row.access ? { access: row.access as MapExternal["external"]["access"] } : {}),
        ...(typeof row.access_note === "string" && row.access_note ? { access_note: row.access_note } : {}),
      },
    }));
    return {
      revision,
      selected_system: selectedSystem,
      graph: {
        domains,
        systems: systems.map((row): MapSystem => ({
          id: row.id,
          system: { name: row.name, purpose: row.purpose ?? "", domain: row.domain ?? undefined, mapped: Boolean(row.mapped) },
          component_count: row.component_count, store_count: row.store_count, topic_count: row.topic_count,
          components: (components.get(row.id) ?? []).map(component),
          stores: (stores.get(row.id) ?? []).map(store),
          topics: (topics.get(row.id) ?? []).map(topic),
        })),
        externals,
        unassigned_stores: (stores.get(null) ?? []).map(store),
        unassigned_topics: (topics.get(null) ?? []).map(topic),
        edges: listEdges(db, filter),
      },
    };
  } finally {
    db.close();
  }
}

/** Read labels from the authored manifests while an index is being built, never from evidence. */
export function readMapCatalogue(spaceDir: string): MapGraph {
  const domains: MapDomain[] = [];
  const domainsPath = path.join(spaceDir, "domains.yaml");
  if (fs.existsSync(domainsPath)) {
    try {
      const file = defaultFileCache.readYaml<DomainsFile>(domainsPath);
      for (const dom of file?.domains ?? []) {
        if (!dom || typeof dom.id !== "string" || typeof dom.name !== "string") continue;
        const id = dom.id.startsWith("domain:") ? dom.id : `domain:${dom.id}`;
        const parent = typeof dom.parent === "string" && dom.parent
          ? (dom.parent.startsWith("domain:") ? dom.parent : `domain:${dom.parent}`)
          : undefined;
        domains.push({
          id,
          name: dom.name,
          ...(parent ? { parent } : {}),
          ...(typeof dom.purpose === "string" && dom.purpose ? { purpose: dom.purpose } : {}),
          ...(dom.org_scope === "in_org" || dom.org_scope === "other_org" ? { org_scope: dom.org_scope } : {}),
        });
      }
    } catch {
      // A manifest may be mid-write. The next revision will replace the catalogue.
    }
  }
  const systemsDir = path.join(spaceDir, "systems");
  const systems: MapSystem[] = [];
  if (fs.existsSync(systemsDir)) {
    for (const entry of fs.readdirSync(systemsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      try {
        const system = defaultFileCache.readYaml<SystemFile>(path.join(systemsDir, entry.name, "system.yaml"));
        if (!system || typeof system.name !== "string" || typeof system.id !== "string") continue;
        systems.push({
          id: system.id.startsWith("system:") ? system.id : `system:${system.id}`,
          system: { name: system.name, purpose: system.purpose ?? "", mapped: system.mapped, domain: system.domain },
          component_count: 0, store_count: 0, topic_count: 0, components: [], stores: [], topics: [],
        });
      } catch {
        // A manifest may be mid-write. The next revision will replace the catalogue.
      }
    }
  }
  return { domains, systems, externals: [], unassigned_stores: [], unassigned_topics: [], edges: [] };
}
