import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  GapEntry,
  GapLedger,
  ScreenBlueprint,
  SurfaceKey,
} from "@groundwork/schema";
import { deriveSurfaceKeyFromRecord } from "@groundwork/schema";
import { buildSpaceBindings, type SpaceBindingIndex } from "../binding.js";
import { computeCompleteness } from "../completeness.js";
import { buildGapLedger, buildSpaceGapLedger } from "../gap-ledger.js";
import { buildIndex, type SpaceIndex } from "../index-builder.js";
import { loadSpace } from "../loader.js";
import type { SpaceModel } from "../model.js";
import { buildStepGraph, type StepGraph } from "../step-graph.js";

export const SQLITE_SCHEMA_VERSION = "1";

export type SliceName =
  | "graph"
  | "gaps"
  | "flows"
  | "screens"
  | "entities"
  | "glossary";

export interface SyncDelta {
  readonly revision: number;
  readonly changed: boolean;
  readonly changed_files: readonly string[];
  readonly changed_slices: readonly SliceName[];
  readonly rebuilt_from_scratch: boolean;
  readonly sync_ms: number;
}

export interface StoredEntityRow {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly system_id: string | null;
  readonly component_id: string | null;
  readonly summary: string | null;
  readonly surface_key: string | null;
  readonly file_path: string;
  readonly line: number | null;
  readonly payload_json: string;
}

export interface StoredEdgeRow {
  readonly id: number;
  readonly kind: string;
  readonly from_id: string;
  readonly to_id: string;
  readonly from_system_id: string | null;
  readonly to_system_id: string | null;
  readonly via_entity_id: string | null;
  readonly via_step_id: string | null;
  readonly label: string | null;
  readonly metadata_json: string | null;
}

export interface StoredStepRow {
  readonly id: string;
  readonly container_id: string;
  readonly container_kind: string;
  readonly component_id: string;
  readonly system_id: string;
  readonly seq: number;
  readonly parent_step_id: string | null;
  readonly branch_label: string | null;
  readonly effect_kind: string;
  readonly target_id: string | null;
  readonly payload_json: string;
}

export interface StoredGapRow {
  readonly id: string;
  readonly axis: string;
  readonly code: string;
  readonly severity: string;
  readonly blocking: number;
  readonly subject_kind: string;
  readonly subject_id: string;
  readonly system_id: string | null;
  readonly component_id: string | null;
  readonly surface_key: string | null;
  readonly message: string;
  readonly file_path: string | null;
  readonly line: number | null;
  readonly remediation_json: string | null;
}

export interface StoredScreenBlueprintRow {
  readonly id: string;
  readonly component_id: string;
  readonly system_id: string;
  readonly repo: string;
  readonly route: string | null;
  readonly surface_key: string | null;
  readonly file: string;
  readonly package_root: string | null;
  readonly framework: string | null;
  readonly rendering: string | null;
  readonly title: string | null;
  readonly payload_json: string;
}

export interface SearchHit {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly system_id: string | null;
  readonly component_id: string | null;
  readonly surface_key: string | null;
  readonly snippet: string;
  readonly rank: number;
}

export interface SpaceStoreStats {
  readonly revision: number;
  readonly schema_version: string;
  readonly space_dir: string;
  readonly db_path: string;
  readonly counts: {
    readonly entities: number;
    readonly edges: number;
    readonly steps: number;
    readonly surfaces: number;
    readonly screen_blueprints: number;
    readonly gaps: number;
    readonly blocking_gaps: number;
  };
}

const DDL_SQL = `
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS file_hashes (
  rel_path TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  mtime_ms INTEGER NOT NULL,
  size_bytes INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  system_id TEXT,
  component_id TEXT,
  summary TEXT,
  surface_key TEXT,
  file_path TEXT NOT NULL,
  line INTEGER,
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entities_kind ON entities(kind);
CREATE INDEX IF NOT EXISTS idx_entities_system ON entities(system_id);
CREATE INDEX IF NOT EXISTS idx_entities_component ON entities(component_id);
CREATE INDEX IF NOT EXISTS idx_entities_surface_key ON entities(surface_key);

CREATE TABLE IF NOT EXISTS edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  from_system_id TEXT,
  to_system_id TEXT,
  via_entity_id TEXT,
  via_step_id TEXT,
  label TEXT,
  metadata_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id, kind);
CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id, kind);
CREATE INDEX IF NOT EXISTS idx_edges_systems ON edges(from_system_id, to_system_id);

CREATE TABLE IF NOT EXISTS steps (
  id TEXT PRIMARY KEY,
  container_id TEXT NOT NULL,
  container_kind TEXT NOT NULL,
  component_id TEXT NOT NULL,
  system_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  parent_step_id TEXT,
  branch_label TEXT,
  effect_kind TEXT NOT NULL,
  target_id TEXT,
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_steps_container ON steps(container_id, seq);
CREATE INDEX IF NOT EXISTS idx_steps_target ON steps(target_id);
CREATE INDEX IF NOT EXISTS idx_steps_component ON steps(component_id);

CREATE TABLE IF NOT EXISTS surfaces (
  surface_key TEXT NOT NULL,
  component_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  facet TEXT NOT NULL,
  kind TEXT NOT NULL,
  denominator TEXT NOT NULL,
  file TEXT NOT NULL,
  line INTEGER,
  label TEXT NOT NULL,
  status TEXT NOT NULL,
  triage_disposition TEXT,
  triage_reason TEXT,
  bound_entity_ids_json TEXT NOT NULL,
  details_json TEXT,
  PRIMARY KEY (surface_key, component_id)
);

CREATE INDEX IF NOT EXISTS idx_surfaces_comp_facet ON surfaces(component_id, facet);
CREATE INDEX IF NOT EXISTS idx_surfaces_status ON surfaces(component_id, status);

CREATE TABLE IF NOT EXISTS screen_blueprints (
  id TEXT PRIMARY KEY,
  component_id TEXT NOT NULL,
  system_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  route TEXT,
  surface_key TEXT,
  file TEXT NOT NULL,
  package_root TEXT,
  framework TEXT,
  rendering TEXT,
  title TEXT,
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_screens_comp ON screen_blueprints(component_id);
CREATE INDEX IF NOT EXISTS idx_screens_route ON screen_blueprints(route);

CREATE TABLE IF NOT EXISTS gaps (
  id TEXT PRIMARY KEY,
  axis TEXT NOT NULL,
  code TEXT NOT NULL,
  severity TEXT NOT NULL,
  blocking INTEGER NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  system_id TEXT,
  component_id TEXT,
  surface_key TEXT,
  message TEXT NOT NULL,
  file_path TEXT,
  line INTEGER,
  remediation_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_gaps_axis_sev ON gaps(axis, severity, blocking);
CREATE INDEX IF NOT EXISTS idx_gaps_comp ON gaps(component_id);
CREATE INDEX IF NOT EXISTS idx_gaps_sys ON gaps(system_id);

CREATE TABLE IF NOT EXISTS glossary (
  term TEXT PRIMARY KEY,
  system_id TEXT,
  definition TEXT NOT NULL,
  aliases_json TEXT
);

CREATE TABLE IF NOT EXISTS component_metrics (
  component_id TEXT PRIMARY KEY,
  system_id TEXT NOT NULL,
  total_surfaces INTEGER NOT NULL,
  bound_surfaces INTEGER NOT NULL,
  triaged_surfaces INTEGER NOT NULL,
  deferred_surfaces INTEGER NOT NULL,
  unaccounted_surfaces INTEGER NOT NULL,
  handler_count INTEGER NOT NULL,
  screen_blueprint_count INTEGER NOT NULL,
  blocking_gap_count INTEGER NOT NULL,
  warning_gap_count INTEGER NOT NULL,
  metrics_json TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS fts_entities USING fts5(
  entity_id UNINDEXED,
  kind UNINDEXED,
  system_id UNINDEXED,
  component_id UNINDEXED,
  name,
  summary,
  surface_key,
  body,
  tokenize = "unicode61 tokenchars ':-_/.'"
);
`;

const IGNORED_DIRS = new Set([
  ".git",
  ".groundwork",
  "node_modules",
  "plans",
  "dist",
  "build",
]);

interface FileStatEntry {
  readonly relPath: string;
  readonly absPath: string;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
}

function collectSpaceInputFiles(spaceDir: string): FileStatEntry[] {
  const results: FileStatEntry[] = [];
  const walk = (dir: string, relPrefix: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".") && ent.name !== ".") continue;
      if (IGNORED_DIRS.has(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(abs, rel);
      } else if (ent.isFile()) {
        const lower = ent.name.toLowerCase();
        if (lower.endsWith(".yaml") || lower.endsWith(".yml") || lower.endsWith(".json")) {
          try {
            const st = fs.statSync(abs);
            results.push({
              relPath: rel,
              absPath: abs,
              mtimeMs: Math.trunc(st.mtimeMs),
              sizeBytes: st.size,
            });
          } catch {
            // ignore vanished file
          }
        }
      }
    }
  };
  walk(spaceDir, "");
  results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return results;
}

function sha256File(absPath: string): string {
  const buf = fs.readFileSync(absPath);
  return createHash("sha256").update(buf).digest("hex");
}

function classifyChangedSlices(changedFiles: readonly string[]): SliceName[] {
  const slices = new Set<SliceName>();
  for (const f of changedFiles) {
    if (f.startsWith("flows/")) {
      slices.add("flows");
      slices.add("entities");
    } else if (f.endsWith("screens.json") || f.endsWith("screens.yaml")) {
      slices.add("screens");
      slices.add("gaps");
      slices.add("entities");
    } else if (f.startsWith("evidence/")) {
      slices.add("gaps");
      slices.add("screens");
      slices.add("entities");
    } else if (f.endsWith("glossary.yaml") || f === "space.yaml") {
      slices.add("glossary");
      slices.add("graph");
      slices.add("entities");
    } else {
      slices.add("graph");
      slices.add("gaps");
      slices.add("entities");
      slices.add("flows");
    }
  }
  return [...slices];
}

export class SpaceStore {
  readonly spaceDir: string;
  readonly dbPath: string;
  private db: DatabaseSync;
  private cachedModel?: SpaceModel;
  private cachedIndex?: SpaceIndex;
  private cachedStepGraph?: StepGraph;
  private cachedBindings?: SpaceBindingIndex;
  private cachedGapLedger?: GapLedger;

  constructor(spaceDir: string, options?: { readonly dbPath?: string }) {
    this.spaceDir = path.resolve(spaceDir);
    const gwDir = path.join(this.spaceDir, ".groundwork");
    if (!options?.dbPath) {
      fs.mkdirSync(gwDir, { recursive: true });
    }
    this.dbPath = options?.dbPath ?? path.join(gwDir, "index.db");
    this.db = this.openDatabase(this.dbPath);
  }

  private openDatabase(dbPath: string): DatabaseSync {
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 3000;");
    db.exec("PRAGMA temp_store = MEMORY;");
    db.exec(DDL_SQL);
    return db;
  }

  close(): void {
    this.db.close();
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM schema_meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  getRevision(): number {
    return Number(this.getMeta("revision") ?? "0");
  }

  /**
   * Synchronizes the SQLite database with the YAML + evidence files on disk.
   * Fast-paths in <5ms when no tracked file mtime/size/hash has changed.
   */
  sync(options?: { readonly force?: boolean }): SyncDelta {
    const t0 = performance.now();
    const currentSchemaVer = this.getMeta("db_schema_version");
    const force = options?.force === true || currentSchemaVer !== SQLITE_SCHEMA_VERSION;

    const diskFiles = collectSpaceInputFiles(this.spaceDir);
    const existingRows = this.db
      .prepare("SELECT rel_path, sha256, mtime_ms, size_bytes FROM file_hashes")
      .all() as Array<{
      rel_path: string;
      sha256: string;
      mtime_ms: number;
      size_bytes: number;
    }>;

    const existingMap = new Map(existingRows.map((r) => [r.rel_path, r]));
    const changedFiles: string[] = [];
    const nextHashes = new Map<string, { sha256: string; mtimeMs: number; sizeBytes: number }>();

    for (const f of diskFiles) {
      const prev = existingMap.get(f.relPath);
      if (!force && prev && prev.mtime_ms === f.mtimeMs && prev.size_bytes === f.sizeBytes) {
        nextHashes.set(f.relPath, { sha256: prev.sha256, mtimeMs: prev.mtime_ms, sizeBytes: prev.size_bytes });
        continue;
      }
      const hash = sha256File(f.absPath);
      nextHashes.set(f.relPath, { sha256: hash, mtimeMs: f.mtimeMs, sizeBytes: f.sizeBytes });
      if (force || !prev || prev.sha256 !== hash) {
        changedFiles.push(f.relPath);
      }
    }

    for (const prevPath of existingMap.keys()) {
      if (!nextHashes.has(prevPath)) {
        changedFiles.push(prevPath);
      }
    }

    if (!force && changedFiles.length === 0) {
      return {
        revision: this.getRevision(),
        changed: false,
        changed_files: [],
        changed_slices: [],
        rebuilt_from_scratch: false,
        sync_ms: Math.round((performance.now() - t0) * 100) / 100,
      };
    }

    // Load SpaceModel and compute derived structures once
    const model = loadSpace(this.spaceDir);
    const index = buildIndex(model);
    const stepGraph = buildStepGraph(model);
    const bindings = buildSpaceBindings(model, stepGraph);
    const completeness = computeCompleteness(model);
    const gapLedger = buildSpaceGapLedger({
      model,
      index,
      completeness,
      stepGraph,
    });

    this.cachedModel = model;
    this.cachedIndex = index;
    this.cachedStepGraph = stepGraph;
    this.cachedBindings = bindings;
    this.cachedGapLedger = gapLedger;

    const nextRevision = this.getRevision() + 1;
    this.writeSnapshot(model, index, stepGraph, bindings, gapLedger, nextHashes, nextRevision);

    return {
      revision: nextRevision,
      changed: true,
      changed_files: changedFiles,
      changed_slices: force ? ["graph", "gaps", "flows", "screens", "entities", "glossary"] : classifyChangedSlices(changedFiles),
      rebuilt_from_scratch: force,
      sync_ms: Math.round((performance.now() - t0) * 100) / 100,
    };
  }

  private writeSnapshot(
    model: SpaceModel,
    index: SpaceIndex,
    stepGraph: StepGraph,
    bindings: SpaceBindingIndex,
    gapLedger: GapLedger,
    fileHashes: Map<string, { sha256: string; mtimeMs: number; sizeBytes: number }>,
    revision: number,
  ): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(`
        DELETE FROM file_hashes;
        DELETE FROM entities;
        DELETE FROM edges;
        DELETE FROM steps;
        DELETE FROM surfaces;
        DELETE FROM screen_blueprints;
        DELETE FROM gaps;
        DELETE FROM glossary;
        DELETE FROM component_metrics;
        DELETE FROM fts_entities;
      `);

      const insertHash = this.db.prepare(
        "INSERT INTO file_hashes (rel_path, sha256, mtime_ms, size_bytes) VALUES (?, ?, ?, ?)",
      );
      for (const [relPath, h] of fileHashes.entries()) {
        insertHash.run(relPath, h.sha256, h.mtimeMs, h.sizeBytes);
      }

      const insertEntity = this.db.prepare(`
        INSERT OR REPLACE INTO entities
          (id, kind, name, system_id, component_id, summary, surface_key, file_path, line, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertFts = this.db.prepare(`
        INSERT INTO fts_entities (entity_id, kind, system_id, component_id, name, summary, surface_key, body)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const recordEntity = (row: {
        id: string;
        kind: string;
        name: string;
        system_id: string | null;
        component_id: string | null;
        summary: string | null;
        surface_key: string | null;
        file_path: string;
        line: number | null;
        payload: unknown;
        body?: string;
      }) => {
        insertEntity.run(
          row.id,
          row.kind,
          row.name,
          row.system_id,
          row.component_id,
          row.summary,
          row.surface_key,
          row.file_path,
          row.line,
          JSON.stringify(row.payload),
        );
        insertFts.run(
          row.id,
          row.kind,
          row.system_id ?? "",
          row.component_id ?? "",
          row.name,
          row.summary ?? "",
          row.surface_key ?? "",
          row.body ?? "",
        );
      };

      // Systems, components, stores, records, topics, messages, endpoints, handlers, procedures, screens, subscriptions, jobs
      for (const sys of model.systems) {
        recordEntity({
          id: sys.id,
          kind: "system",
          name: sys.system.name,
          system_id: sys.id,
          component_id: null,
          summary: sys.system.purpose ?? null,
          surface_key: null,
          file_path: `systems/${sys.slug}/system.yaml`,
          line: null,
          payload: {
            id: sys.id,
            slug: sys.slug,
            name: sys.system.name,
            mapped: sys.system.mapped,
            domain: sys.system.domain,
            team: sys.system.team,
            purpose: sys.system.purpose,
            component_count: sys.components.length,
          },
          body: [sys.system.team, sys.system.domain, ...(sys.system.runs_on ?? [])].filter(Boolean).join(" "),
        });

        for (const st of sys.stores) {
          recordEntity({
            id: st.id,
            kind: "store",
            name: st.name,
            system_id: sys.id,
            component_id: st.owner ?? null,
            summary: st.notes ?? null,
            surface_key: null,
            file_path: `systems/${sys.slug}/stores.yaml`,
            line: null,
            payload: st,
            body: [st.tech, st.form, st.owner].filter(Boolean).join(" "),
          });
          for (const rec of st.records ?? []) {
            const tbl = rec.table ?? rec.id.split("/").pop() ?? rec.id;
            const sKey = `table:${tbl.toLowerCase()}`;
            recordEntity({
              id: rec.id,
              kind: "record",
              name: tbl,
              system_id: sys.id,
              component_id: st.owner ?? null,
              summary: rec.table ? `Table ${rec.table} (${rec.fields.length} fields)` : null,
              surface_key: sKey,
              file_path: `systems/${sys.slug}/stores.yaml`,
              line: null,
              payload: rec,
              body: [rec.table, ...(rec.fields ?? []).map((f) => `${f.name} ${typeof f.type === "string" ? f.type : ""} ${f.note ?? ""}`)].filter(Boolean).join(" "),
            });
          }
        }

        for (const top of sys.topics) {
          recordEntity({
            id: top.id,
            kind: "topic",
            name: top.name,
            system_id: sys.id,
            component_id: top.owner ?? null,
            summary: null,
            surface_key: null,
            file_path: `systems/${sys.slug}/topics.yaml`,
            line: null,
            payload: top,
            body: [top.tech, top.form, top.owner].filter(Boolean).join(" "),
          });
          for (const msg of top.messages ?? []) {
            const msgSlug = msg.id.split("/").pop() ?? msg.id;
            recordEntity({
              id: msg.id,
              kind: "message",
              name: msgSlug,
              system_id: sys.id,
              component_id: top.owner ?? null,
              summary: msg.summary ?? null,
              surface_key: `topic:${msgSlug.toLowerCase()}`,
              file_path: `systems/${sys.slug}/topics.yaml`,
              line: null,
              payload: msg,
              body: [msg.surface, msg.semantics, ...(msg.schema?.fields ?? []).map((f) => `${f.name} ${typeof f.type === "string" ? f.type : ""}`)].filter(Boolean).join(" "),
            });
          }
        }

        for (const comp of sys.components) {
          const compPath = `systems/${sys.slug}/components/${comp.slug}`;
          const orientation = comp.orientation;
          recordEntity({
            id: comp.id,
            kind: "component",
            name: comp.component.name,
            system_id: sys.id,
            component_id: comp.id,
            summary: comp.component.does ?? null,
            surface_key: null,
            file_path: `${compPath}/component.yaml`,
            line: null,
            payload: {
              ...comp.component,
              id: comp.id,
              slug: comp.slug,
              system_id: sys.id,
              orientation,
            },
            body: [
              comp.component.kind,
              comp.component.form,
              comp.component.tech,
              ...(comp.component.invariants ?? []),
              ...(orientation?.zones ?? []).map((z) => `${z.name} ${z.summary}`),
              ...(orientation?.start_here ?? []).map((s) => `${s.path} ${s.why}`),
              ...(orientation?.traps ?? []).map((t) => `${t.title} ${t.detail}`),
            ]
              .filter(Boolean)
              .join(" "),
          });

          for (const iface of comp.contracts.interfaces ?? []) {
            for (const ep of iface.entries) {
              const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
              const sKey =
                ep.surface ??
                (ep.method && fullPath ? `route:${ep.method.toUpperCase()}:${fullPath}` : ep.field ? `route:GQL:${ep.field}` : ep.rpc ? `route:RPC:${ep.rpc}` : null);
              recordEntity({
                id: ep.id,
                kind: "endpoint",
                name: ep.method && fullPath ? `${ep.method} ${fullPath}` : ep.field ?? ep.rpc ?? ep.id,
                system_id: sys.id,
                component_id: comp.id,
                summary: ep.summary ?? null,
                surface_key: sKey,
                file_path: `${compPath}/contracts.yaml`,
                line: null,
                payload: { ...ep, interface_kind: iface.kind, base_path: iface.base_path },
                body: [ep.method, fullPath, ep.field, ep.rpc, ep.auth].filter(Boolean).join(" "),
              });
            }
          }

          for (const sub of comp.contracts.subscriptions ?? []) {
            recordEntity({
              id: sub.id,
              kind: "subscription",
              name: sub.id.split("/").pop() ?? sub.id,
              system_id: sys.id,
              component_id: comp.id,
              summary: sub.when ?? null,
              surface_key: sub.surface ?? null,
              file_path: `${compPath}/contracts.yaml`,
              line: null,
              payload: sub,
              body: [sub.message, sub.surface, sub.group].filter(Boolean).join(" "),
            });
          }

          for (const job of comp.contracts.jobs ?? []) {
            recordEntity({
              id: job.id,
              kind: "job",
              name: job.id.split("/").pop() ?? job.id,
              system_id: sys.id,
              component_id: comp.id,
              summary: job.when ?? null,
              surface_key: job.surface ?? null,
              file_path: `${compPath}/contracts.yaml`,
              line: null,
              payload: job,
              body: [job.cron, job.every, job.trigger, job.surface].filter(Boolean).join(" "),
            });
          }

          for (const scr of comp.screens.screens ?? []) {
            recordEntity({
              id: scr.id,
              kind: "screen",
              name: scr.name ?? scr.id.split("/").pop() ?? scr.id,
              system_id: sys.id,
              component_id: comp.id,
              summary: scr.route ? `${scr.kind} at ${scr.route}` : scr.kind,
              surface_key: scr.route ? `screen:${scr.route}` : scr.surface ?? null,
              file_path: `${compPath}/screens.yaml`,
              line: null,
              payload: scr,
              body: [scr.route, scr.kind, scr.device, ...(scr.regions ?? []).map((r) => r.name)].filter(Boolean).join(" "),
            });
          }

          for (const h of comp.handlers.handlers ?? []) {
            recordEntity({
              id: h.id,
              kind: "handler",
              name: h.id.split("/").pop() ?? h.id,
              system_id: sys.id,
              component_id: comp.id,
              summary: h.summary ?? null,
              surface_key: null,
              file_path: h.source_file ?? `${compPath}/handlers.yaml`,
              line: null,
              payload: h,
              body: [h.on, h.cite_base].filter(Boolean).join(" "),
            });
          }

          for (const p of comp.handlers.procedures ?? []) {
            recordEntity({
              id: p.id,
              kind: "procedure",
              name: p.id.split("/").pop() ?? p.id,
              system_id: sys.id,
              component_id: comp.id,
              summary: p.summary ?? null,
              surface_key: null,
              file_path: p.source_file ?? `${compPath}/handlers.yaml`,
              line: null,
              payload: p,
              body: [p.cite_base].filter(Boolean).join(" "),
            });
          }
        }
      }

      // Externals
      for (const ext of model.externals) {
        recordEntity({
          id: ext.id,
          kind: "external",
          name: ext.external.name,
          system_id: ext.id,
          component_id: null,
          summary: ext.external.summary ?? null,
          surface_key: null,
          file_path: `externals/${ext.slug}/external.yaml`,
          line: null,
          payload: ext.external,
          body: [ext.external.organisation, ext.external.doc_root].filter(Boolean).join(" "),
        });
        for (const iface of ext.contracts.interfaces ?? []) {
          for (const ep of iface.entries) {
            const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
            recordEntity({
              id: ep.id,
              kind: "endpoint",
              name: ep.method && fullPath ? `${ep.method} ${fullPath}` : ep.id,
              system_id: ext.id,
              component_id: ext.id,
              summary: ep.summary ?? null,
              surface_key: ep.method && fullPath ? `route:${ep.method.toUpperCase()}:${fullPath}` : null,
              file_path: `externals/${ext.slug}/contracts.yaml`,
              line: null,
              payload: { ...ep, interface_kind: iface.kind, external: true },
              body: [ep.method, fullPath].filter(Boolean).join(" "),
            });
          }
        }
      }

      // Flows
      for (const flow of model.flows) {
        recordEntity({
          id: flow.id,
          kind: "flow",
          name: flow.name,
          system_id: null,
          component_id: null,
          summary: flow.summary ?? null,
          surface_key: null,
          file_path: `flows/${flow.id.replace(/^flow:/, "")}.yaml`,
          line: null,
          payload: flow,
          body: [flow.actor, ...flow.steps.map((s) => `${s.label} ${s.ref}`)].filter(Boolean).join(" "),
        });
      }

      // Edges from SpaceIndex
      const insertEdge = this.db.prepare(`
        INSERT INTO edges
          (kind, from_id, to_id, from_system_id, to_system_id, via_entity_id, via_step_id, label, metadata_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const e of index.edges) {
        insertEdge.run(
          e.kind,
          e.from,
          e.to,
          e.from_system ?? null,
          e.to_system ?? null,
          e.via ?? null,
          e.source_step ?? null,
          e.label ?? null,
          null,
        );
      }

      // Steps from StepGraph
      const insertStep = this.db.prepare(`
        INSERT OR REPLACE INTO steps
          (id, container_id, container_kind, component_id, system_id, seq, parent_step_id, branch_label, effect_kind, target_id, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const st of stepGraph.byId.values()) {
        let targetId: string | null = null;
        if (st.effect.kind === "call") targetId = st.effect.endpoint_id;
        else if (st.effect.kind === "read" || st.effect.kind === "write") targetId = st.effect.schema_id;
        else if (st.effect.kind === "publish") targetId = st.effect.message_id;
        else if (st.effect.kind === "run") targetId = st.effect.procedure_id;

        insertStep.run(
          st.id,
          st.owner_id,
          st.owner_kind,
          st.component_id,
          st.system_id,
          st.order,
          st.parent_id ?? null,
          st.branch_label ?? null,
          st.effect.kind,
          targetId,
          JSON.stringify(st),
        );
      }

      // Surfaces & ScreenBlueprints & ComponentMetrics
      const insertSurface = this.db.prepare(`
        INSERT OR REPLACE INTO surfaces
          (surface_key, component_id, repo, facet, kind, denominator, file, line, label, status, triage_disposition, triage_reason, bound_entity_ids_json, details_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertScreen = this.db.prepare(`
        INSERT OR REPLACE INTO screen_blueprints
          (id, component_id, system_id, repo, route, surface_key, file, package_root, framework, rendering, title, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertMetrics = this.db.prepare(`
        INSERT OR REPLACE INTO component_metrics
          (component_id, system_id, total_surfaces, bound_surfaces, triaged_surfaces, deferred_surfaces, unaccounted_surfaces, handler_count, screen_blueprint_count, blocking_gap_count, warning_gap_count, metrics_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const sys of model.systems) {
        for (const comp of sys.components) {
          const table = bindings.byComponent.get(comp.id);
          let total = 0;
          let bound = 0;
          let triaged = 0;
          let deferred = 0;
          let unaccounted = 0;

          if (table) {
            for (const entry of table.entries) {
              total++;
              if (entry.status === "bound") bound++;
              else if (entry.status === "triaged") triaged++;
              else if (entry.status === "deferred") deferred++;
              else unaccounted++;

              const p = entry.primary_occurrence;
              insertSurface.run(
                entry.surface_key,
                comp.id,
                table.evidence.evidence?.repo_key ?? "",
                entry.facet,
                entry.kind,
                p.denominator,
                p.file,
                p.lines?.[0] ?? null,
                p.surface_id,
                entry.status,
                entry.triage_rule?.disposition ?? null,
                entry.triage_rule?.reason ?? null,
                JSON.stringify(entry.bound_entity_ids),
                p.details ? JSON.stringify(p.details) : null,
              );
            }

            for (const sb of table.screens) {
              const sbId = `${comp.id}::screen_bp::${sb.surface_id}`;
              const sKey = sb.route ? `screen:${sb.route}` : null;
              insertScreen.run(
                sbId,
                comp.id,
                sys.id,
                table.evidence.evidence?.repo_key ?? "",
                sb.route ?? null,
                sKey,
                sb.file,
                sb.package_root ?? null,
                sb.framework ?? null,
                sb.rendering ?? null,
                sb.title ?? null,
                JSON.stringify(sb),
              );
              // Also index screen blueprint in FTS for UI discovery
              const blockSummary = [
                sb.title,
                sb.route,
                ...(sb.blocks ?? []).map((b) => b.label),
                ...(sb.child_components ?? []).map((c) => c.name),
              ]
                .filter(Boolean)
                .join(" ");
              insertFts.run(
                sbId,
                "screen_blueprint",
                sys.id,
                comp.id,
                sb.title ?? sb.route ?? sb.file,
                `UI screen blueprint (${sb.framework ?? "ui"}) at ${sb.route ?? sb.file}`,
                sKey ?? "",
                blockSummary,
              );
            }
          }

          const compGaps = gapLedger.by_component[comp.id];
          const blockingGapCount = compGaps?.blocking ?? 0;
          const warningGapCount = compGaps?.by_severity.warning ?? 0;
          insertMetrics.run(
            comp.id,
            sys.id,
            total,
            bound,
            triaged,
            deferred,
            unaccounted,
            comp.handlers.handlers.length,
            table?.screens.length ?? 0,
            blockingGapCount,
            warningGapCount,
            JSON.stringify({
              total_surfaces: total,
              bound_surfaces: bound,
              triaged_surfaces: triaged,
              deferred_surfaces: deferred,
              unaccounted_surfaces: unaccounted,
              handler_count: comp.handlers.handlers.length,
              screen_blueprint_count: table?.screens.length ?? 0,
              blocking_gap_count: blockingGapCount,
              warning_gap_count: warningGapCount,
            }),
          );
        }
      }

      // Gaps from GapLedger
      const insertGap = this.db.prepare(`
        INSERT OR REPLACE INTO gaps
          (id, axis, code, severity, blocking, subject_kind, subject_id, system_id, component_id, surface_key, message, file_path, line, remediation_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const g of gapLedger.entries) {
        const subjectId =
          g.subject.entity_id ??
          g.subject.component_id ??
          g.subject.system_id ??
          g.subject.repo_key ??
          g.id;
        const subjectKind = g.subject.entity_id
          ? "entity"
          : g.subject.component_id
            ? "component"
            : g.subject.system_id
              ? "system"
              : g.subject.repo_key
                ? "repo"
                : "space";
        insertGap.run(
          g.id,
          g.axis,
          g.code,
          g.severity,
          g.blocking ? 1 : 0,
          subjectKind,
          subjectId,
          g.subject.system_id ?? null,
          g.subject.component_id ?? null,
          g.subject.surface_key ?? null,
          g.message,
          g.location?.model_file ?? g.location?.code_file ?? null,
          g.location?.lines?.[0] ?? null,
          g.remediation ? JSON.stringify(g.remediation) : null,
        );
      }

      // Glossary (placeholder for future workspace glossary terms)
      this.setMeta("db_schema_version", SQLITE_SCHEMA_VERSION);
      this.setMeta("revision", String(revision));
      this.setMeta("synced_at", new Date().toISOString());

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Returns basic store statistics & revision. */
  getStats(): SpaceStoreStats {
    const count = (sql: string): number =>
      Number((this.db.prepare(sql).get() as { c: number } | undefined)?.c ?? 0);

    return {
      revision: this.getRevision(),
      schema_version: this.getMeta("db_schema_version") ?? SQLITE_SCHEMA_VERSION,
      space_dir: this.spaceDir,
      db_path: this.dbPath,
      counts: {
        entities: count("SELECT COUNT(*) AS c FROM entities"),
        edges: count("SELECT COUNT(*) AS c FROM edges"),
        steps: count("SELECT COUNT(*) AS c FROM steps"),
        surfaces: count("SELECT COUNT(*) AS c FROM surfaces"),
        screen_blueprints: count("SELECT COUNT(*) AS c FROM screen_blueprints"),
        gaps: count("SELECT COUNT(*) AS c FROM gaps"),
        blocking_gaps: count("SELECT COUNT(*) AS c FROM gaps WHERE blocking = 1"),
      },
    };
  }

  /** FTS5 ranked full-text search across all modeled entities and screen blueprints. */
  search(
    query: string,
    options?: {
      readonly kind?: string;
      readonly system_id?: string;
      readonly component_id?: string;
      readonly limit?: number;
    },
  ): SearchHit[] {
    const trimmed = query.trim();
    if (!trimmed) return [];

    // Escape FTS5 special operators by quoting each whitespace-separated token with prefix match
    const ftsQuery = trimmed
      .split(/\s+/)
      .filter(Boolean)
      .map((tok) => `"${tok.replace(/"/g, '""')}"*`)
      .join(" ");

    const clauses: string[] = ["fts_entities MATCH ?"];
    const params: (string | number)[] = [ftsQuery];

    if (options?.kind) {
      clauses.push("kind = ?");
      params.push(options.kind);
    }
    if (options?.system_id) {
      clauses.push("system_id = ?");
      params.push(options.system_id);
    }
    if (options?.component_id) {
      clauses.push("component_id = ?");
      params.push(options.component_id);
    }

    const limit = Math.max(1, Math.min(options?.limit ?? 20, 200));
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT
          entity_id AS id,
          kind,
          name,
          NULLIF(system_id, '') AS system_id,
          NULLIF(component_id, '') AS component_id,
          NULLIF(surface_key, '') AS surface_key,
          snippet(fts_entities, 5, '[', ']', '...', 18) AS snippet,
          bm25(fts_entities, 10.0, 5.0, 8.0, 1.0) AS rank
        FROM fts_entities
        WHERE ${clauses.join(" AND ")}
        ORDER BY rank ASC
        LIMIT ?`,
      )
      .all(...params) as unknown as SearchHit[];

    return rows;
  }

  getEntity(id: string): StoredEntityRow | undefined {
    return this.db.prepare("SELECT * FROM entities WHERE id = ?").get(id) as StoredEntityRow | undefined;
  }

  listEntities(filter?: {
    readonly kind?: string;
    readonly system_id?: string;
    readonly component_id?: string;
  }): StoredEntityRow[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.kind) {
      clauses.push("kind = ?");
      params.push(filter.kind);
    }
    if (filter?.system_id) {
      clauses.push("system_id = ?");
      params.push(filter.system_id);
    }
    if (filter?.component_id) {
      clauses.push("component_id = ?");
      params.push(filter.component_id);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.prepare(`SELECT * FROM entities ${where} ORDER BY kind, id`).all(...params) as unknown as StoredEntityRow[];
  }

  getEdgesForEntity(entityId: string): { readonly outgoing: StoredEdgeRow[]; readonly incoming: StoredEdgeRow[] } {
    const outgoing = this.db
      .prepare("SELECT * FROM edges WHERE from_id = ? ORDER BY kind, to_id")
      .all(entityId) as unknown as StoredEdgeRow[];
    const incoming = this.db
      .prepare("SELECT * FROM edges WHERE to_id = ? ORDER BY kind, from_id")
      .all(entityId) as unknown as StoredEdgeRow[];
    return { outgoing, incoming };
  }

  getAllEdges(): StoredEdgeRow[] {
    return this.db.prepare("SELECT * FROM edges ORDER BY id").all() as unknown as StoredEdgeRow[];
  }

  getStepsForContainer(containerId: string): StoredStepRow[] {
    return this.db
      .prepare("SELECT * FROM steps WHERE container_id = ? ORDER BY seq ASC")
      .all(containerId) as unknown as StoredStepRow[];
  }

  getStepsTargeting(targetId: string): StoredStepRow[] {
    return this.db
      .prepare("SELECT * FROM steps WHERE target_id = ? ORDER BY container_id, seq")
      .all(targetId) as unknown as StoredStepRow[];
  }

  getSurfacesForComponent(
    componentId: string,
    filter?: { readonly facet?: string; readonly status?: string },
  ): Array<{
    surface_key: string;
    component_id: string;
    repo: string;
    facet: string;
    kind: string;
    denominator: string;
    file: string;
    line: number | null;
    label: string;
    status: string;
    triage_disposition: string | null;
    triage_reason: string | null;
    bound_entity_ids_json: string;
    details_json: string | null;
  }> {
    const clauses = ["component_id = ?"];
    const params: string[] = [componentId];
    if (filter?.facet) {
      clauses.push("facet = ?");
      params.push(filter.facet);
    }
    if (filter?.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    return this.db
      .prepare(`SELECT * FROM surfaces WHERE ${clauses.join(" AND ")} ORDER BY facet, surface_key`)
      .all(...params) as any;
  }

  getScreenBlueprintsForComponent(componentId: string): StoredScreenBlueprintRow[] {
    return this.db
      .prepare("SELECT * FROM screen_blueprints WHERE component_id = ? ORDER BY route, file")
      .all(componentId) as unknown as StoredScreenBlueprintRow[];
  }

  queryGaps(filter?: {
    readonly axis?: string;
    readonly severity?: string;
    readonly blocking?: boolean;
    readonly system_id?: string;
    readonly component_id?: string;
    readonly limit?: number;
  }): StoredGapRow[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filter?.axis) {
      clauses.push("axis = ?");
      params.push(filter.axis);
    }
    if (filter?.severity) {
      clauses.push("severity = ?");
      params.push(filter.severity);
    }
    if (filter?.blocking !== undefined) {
      clauses.push("blocking = ?");
      params.push(filter.blocking ? 1 : 0);
    }
    if (filter?.system_id) {
      clauses.push("system_id = ?");
      params.push(filter.system_id);
    }
    if (filter?.component_id) {
      clauses.push("component_id = ?");
      params.push(filter.component_id);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limitSql = filter?.limit ? `LIMIT ${Math.max(1, Math.min(filter.limit, 2000))}` : "";
    return this.db
      .prepare(`SELECT * FROM gaps ${where} ORDER BY blocking DESC, severity ASC, axis ASC, id ASC ${limitSql}`)
      .all(...params) as unknown as StoredGapRow[];
  }

  getComponentMetrics(): Array<{
    component_id: string;
    system_id: string;
    total_surfaces: number;
    bound_surfaces: number;
    triaged_surfaces: number;
    deferred_surfaces: number;
    unaccounted_surfaces: number;
    handler_count: number;
    screen_blueprint_count: number;
    blocking_gap_count: number;
    warning_gap_count: number;
  }> {
    return this.db.prepare("SELECT * FROM component_metrics ORDER BY system_id, component_id").all() as any;
  }

  /**
   * Recursive CTE impact traversal (upstream, downstream, or both) bounded by depth.
   */
  traverseImpact(
    startId: string,
    options?: {
      readonly direction?: "upstream" | "downstream" | "both";
      readonly depth?: number;
      readonly edgeKinds?: readonly string[];
    },
  ): Array<{
    readonly entity_id: string;
    readonly depth: number;
    readonly via_edge_kind: string;
    readonly from_id: string;
    readonly entity_kind: string | null;
    readonly entity_name: string | null;
    readonly system_id: string | null;
    readonly component_id: string | null;
  }> {
    const dir = options?.direction ?? "both";
    const maxDepth = Math.max(1, Math.min(options?.depth ?? 4, 10));
    const kindFilter =
      options?.edgeKinds && options.edgeKinds.length > 0
        ? `AND e.kind IN (${options.edgeKinds.map(() => "?").join(", ")})`
        : "";
    const kindParams = options?.edgeKinds ? [...options.edgeKinds] : [];

    const stepClause =
      dir === "downstream"
        ? `e.from_id = t.entity_id`
        : dir === "upstream"
          ? `e.to_id = t.entity_id`
          : `(e.from_id = t.entity_id OR e.to_id = t.entity_id)`;

    const nextNodeExpr =
      dir === "downstream"
        ? `e.to_id`
        : dir === "upstream"
          ? `e.from_id`
          : `CASE WHEN e.from_id = t.entity_id THEN e.to_id ELSE e.from_id END`;

    const sql = `
      WITH RECURSIVE walk(entity_id, depth, via_edge_kind, from_id, path) AS (
        SELECT ?, 0, 'root', ?, ',' || ? || ','
        UNION ALL
        SELECT
          ${nextNodeExpr} AS next_id,
          t.depth + 1,
          e.kind,
          t.entity_id,
          t.path || ${nextNodeExpr} || ','
        FROM walk t
        JOIN edges e ON ${stepClause} ${kindFilter}
        WHERE t.depth < ?
          AND instr(t.path, ',' || ${nextNodeExpr} || ',') = 0
      )
      SELECT
        w.entity_id,
        MIN(w.depth) AS depth,
        w.via_edge_kind,
        w.from_id,
        ent.kind AS entity_kind,
        ent.name AS entity_name,
        ent.system_id,
        ent.component_id
      FROM walk w
      LEFT JOIN entities ent ON ent.id = w.entity_id
      WHERE w.depth > 0
      GROUP BY w.entity_id
      ORDER BY depth ASC, w.entity_id ASC
    `;

    return this.db.prepare(sql).all(startId, startId, startId, ...kindParams, maxDepth) as any;
  }

  /**
   * Shortest-path BFS between two entity IDs via recursive CTE.
   */
  findPath(
    fromId: string,
    toId: string,
    options?: { readonly maxDepth?: number },
  ): readonly string[] | null {
    const maxDepth = Math.max(1, Math.min(options?.maxDepth ?? 8, 12));
    const row = this.db
      .prepare(
        `WITH RECURSIVE bfs(node_id, depth, path) AS (
          SELECT ?, 0, ?
          UNION ALL
          SELECT
            e.to_id,
            b.depth + 1,
            b.path || '|' || e.to_id
          FROM bfs b
          JOIN edges e ON e.from_id = b.node_id
          WHERE b.depth < ?
            AND instr('|' || b.path || '|', '|' || e.to_id || '|') = 0
        )
        SELECT path FROM bfs WHERE node_id = ? ORDER BY depth ASC LIMIT 1`,
      )
      .get(fromId, fromId, maxDepth, toId) as { path: string } | undefined;

    return row ? row.path.split("|") : null;
  }

  getCachedModel(): SpaceModel | undefined {
    return this.cachedModel;
  }

  getCachedGapLedger(): GapLedger | undefined {
    return this.cachedGapLedger;
  }
}

export function openSpaceStore(spaceDir: string, options?: { readonly sync?: boolean }): SpaceStore {
  const store = new SpaceStore(spaceDir);
  if (options?.sync !== false) {
    store.sync();
  }
  return store;
}
