import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  GapClass,
  GapClassCounts,
  GapLedger,
  SurfaceKey,
} from "@groundwork/schema";
import {
  classifyGapClass,
  computeSurfaceKey,
  EXPECTED_GAP_CODES,
  POSSIBLE_PATTERN_GAP_CODES,
  UNEXPECTED_SCANNER_GAP_CODES,
} from "@groundwork/schema";
import { buildSpaceBindings, type SpaceBindingIndex } from "../binding.js";
import { collectSpaceCitations, type IndexedCitation } from "../cites.js";
import { computeCompleteness } from "../completeness.js";
import { buildSpaceGapLedger } from "../gap-ledger.js";
import { isStubOrEmptyHandler } from "../handlers-brief.js";
import { buildIndex, type SpaceIndex } from "../index-builder.js";
import { loadSpace } from "../loader.js";
import type { SpaceModel } from "../model.js";
import { buildStepGraph, type StepGraph } from "../step-graph.js";

export const SQLITE_SCHEMA_VERSION = "5";

export interface StoredCodeSymbolRow {
  readonly id: string;
  readonly repo_key: string;
  readonly symbol_id: string;
  readonly name: string;
  readonly kind: string;
  readonly file: string;
  readonly package_root: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly parent_class: string | null;
  readonly exported: number;
  readonly signature: string | null;
  readonly implements_json: string | null;
}

export interface StoredCodeEdgeRow {
  readonly id: number;
  readonly repo_key: string;
  readonly from_symbol: string;
  readonly to_name: string;
  readonly to_symbol: string | null;
  readonly file: string;
  readonly line: number;
  readonly method_hint: string | null;
  readonly resolved_via: string | null;
  readonly arg_literals_json: string | null;
}

export class StaleIndexInputsError extends Error {}

export interface IndexedQualityOverview {
  readonly completeness: ReturnType<typeof computeCompleteness>;
  readonly gaps: SpaceIndex["gaps"];
  readonly quality: { readonly counts: GapLedger["summary"]["by_layer"] };
}

export interface MapEntityEndpointSummary {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly name: string;
  readonly summary: string | null;
  readonly interface_kind?: string;
  readonly auth?: string;
}

export interface MapEntityJobSummary {
  readonly id: string;
  readonly name: string;
  readonly schedule: string | null;
  readonly summary: string | null;
}

export interface MapEntitySubscriptionSummary {
  readonly id: string;
  readonly name: string;
  readonly surface: string | null;
  readonly message: string | null;
  readonly summary: string | null;
}

export interface MapEntityScreenSummary {
  readonly id: string;
  readonly name: string;
  readonly route: string | null;
  readonly kind: string | null;
}

export interface MapEntityRecordSummary {
  readonly id: string;
  readonly name: string;
  readonly table: string;
  readonly field_count: number;
  readonly summary: string | null;
}

export interface MapEntityMessageSummary {
  readonly id: string;
  readonly name: string;
  readonly surface: string | null;
  readonly field_count: number;
  readonly summary: string | null;
}

export interface MapEntityChildSummary {
  readonly id: string;
  readonly kind: "component" | "store" | "topic";
  readonly component_kind?: string;
  readonly name: string;
  readonly summary: string | null;
  readonly tech?: string;
}

export interface MapEntityFinding {
  readonly id: string;
  readonly severity: string;
  readonly blocking: boolean;
  readonly code: string;
  readonly axis: string;
  readonly message: string;
}

export interface MapEntityConnectionSummary {
  readonly direction: "in" | "out";
  readonly peer_id: string;
  readonly peer_name: string;
  readonly kind: string;
  readonly count: number;
  readonly label?: string;
}

export interface MapEntityDetail {
  readonly id: string;
  readonly kind: string;
  readonly component_kind?: string;
  readonly name: string;
  readonly summary: string | null;
  readonly system_id: string | null;
  readonly domain_id: string | null;
  readonly tech?: string;
  readonly team?: string;
  readonly depth?: string;
  readonly mapped?: boolean;
  readonly owner?: string;
  readonly form?: string;
  readonly doc_root?: string;
  readonly organisation?: string;
  readonly data_classes?: readonly string[];
  readonly retention?: string;
  readonly invariants?: readonly string[];
  readonly zones?: readonly { readonly id: string; readonly name: string; readonly summary: string }[];
  readonly metrics?: {
    readonly accounted_pct: number;
    readonly total_surfaces: number;
    readonly bound_surfaces: number;
    readonly handler_count: number;
    readonly blocking_gaps: number;
    readonly warning_gaps: number;
  };
  readonly endpoints?: readonly MapEntityEndpointSummary[];
  readonly jobs?: readonly MapEntityJobSummary[];
  readonly subscriptions?: readonly MapEntitySubscriptionSummary[];
  readonly screens?: readonly MapEntityScreenSummary[];
  readonly records?: readonly MapEntityRecordSummary[];
  readonly messages?: readonly MapEntityMessageSummary[];
  readonly children?: readonly MapEntityChildSummary[];
  readonly connections?: readonly MapEntityConnectionSummary[];
  readonly gaps: number;
  readonly findings: readonly MapEntityFinding[];
}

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
  readonly depth: string | null;
  readonly component_kind: string | null;
  readonly team_id: string | null;
  readonly domain_id: string | null;
  readonly status: string | null;
  readonly data_classes_json: string | null;
  readonly retention_json: string | null;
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
  readonly layer: string;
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
  readonly screen_entity_id: string | null;
  readonly file: string;
  readonly package_root: string | null;
  readonly framework: string | null;
  readonly rendering: string | null;
  readonly title: string | null;
  readonly payload_json: string;
}

export interface StoredCitationRow {
  readonly id: number;
  readonly entity_id: string;
  readonly system_id: string | null;
  readonly component_id: string | null;
  readonly model_file: string;
  readonly kind: string;
  readonly repo_key: string | null;
  readonly code_file: string | null;
  readonly start_line: number | null;
  readonly end_line: number | null;
  readonly symbol: string | null;
  readonly url_or_ref: string | null;
  readonly status: string;
  readonly reason: string | null;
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
  depth TEXT,
  component_kind TEXT,
  team_id TEXT,
  domain_id TEXT,
  status TEXT,
  data_classes_json TEXT,
  retention_json TEXT,
  file_path TEXT NOT NULL,
  line INTEGER,
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entities_kind ON entities(kind);
CREATE INDEX IF NOT EXISTS idx_entities_system ON entities(system_id);
CREATE INDEX IF NOT EXISTS idx_entities_component ON entities(component_id);
CREATE INDEX IF NOT EXISTS idx_entities_surface_key ON entities(surface_key);
CREATE INDEX IF NOT EXISTS idx_entities_depth ON entities(depth);
CREATE INDEX IF NOT EXISTS idx_entities_team ON entities(team_id);
CREATE INDEX IF NOT EXISTS idx_entities_domain ON entities(domain_id);
CREATE INDEX IF NOT EXISTS idx_entities_status ON entities(status);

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
  screen_entity_id TEXT,
  file TEXT NOT NULL,
  package_root TEXT,
  framework TEXT,
  rendering TEXT,
  title TEXT,
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_screens_comp ON screen_blueprints(component_id);
CREATE INDEX IF NOT EXISTS idx_screens_route ON screen_blueprints(route);
CREATE INDEX IF NOT EXISTS idx_screens_skey ON screen_blueprints(surface_key);

CREATE TABLE IF NOT EXISTS match_keys (
  entity_id TEXT NOT NULL,
  surface_key TEXT NOT NULL,
  match_key TEXT NOT NULL,
  PRIMARY KEY (entity_id, match_key)
);

CREATE INDEX IF NOT EXISTS idx_match_keys_mk ON match_keys(match_key);

CREATE TABLE IF NOT EXISTS citations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id TEXT NOT NULL,
  system_id TEXT,
  component_id TEXT,
  model_file TEXT NOT NULL,
  kind TEXT NOT NULL,
  repo_key TEXT,
  code_file TEXT,
  start_line INTEGER,
  end_line INTEGER,
  symbol TEXT,
  url_or_ref TEXT,
  status TEXT NOT NULL,
  reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_citations_entity ON citations(entity_id);
CREATE INDEX IF NOT EXISTS idx_citations_status ON citations(status);

CREATE TABLE IF NOT EXISTS gaps (
  layer TEXT NOT NULL,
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
  refers_to TEXT,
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
  tokenize = "unicode61"
);

CREATE TABLE IF NOT EXISTS code_symbols (
  id TEXT PRIMARY KEY,
  repo_key TEXT NOT NULL,
  symbol_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  file TEXT NOT NULL,
  package_root TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  parent_class TEXT,
  exported INTEGER NOT NULL,
  signature TEXT,
  implements_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_code_symbols_repo_sym ON code_symbols(repo_key, symbol_id);
CREATE INDEX IF NOT EXISTS idx_code_symbols_name ON code_symbols(name);
CREATE INDEX IF NOT EXISTS idx_code_symbols_file ON code_symbols(repo_key, file);

CREATE TABLE IF NOT EXISTS code_edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_key TEXT NOT NULL,
  from_symbol TEXT NOT NULL,
  to_name TEXT NOT NULL,
  to_symbol TEXT,
  file TEXT NOT NULL,
  line INTEGER NOT NULL,
  method_hint TEXT,
  resolved_via TEXT,
  arg_literals_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_code_edges_from ON code_edges(repo_key, from_symbol);
CREATE INDEX IF NOT EXISTS idx_code_edges_to ON code_edges(repo_key, to_symbol);
CREATE INDEX IF NOT EXISTS idx_code_edges_to_name ON code_edges(to_name);

CREATE VIRTUAL TABLE IF NOT EXISTS fts_symbols USING fts5(
  id UNINDEXED,
  repo_key UNINDEXED,
  kind UNINDEXED,
  name,
  file,
  parent_class,
  signature,
  tokenize = "unicode61"
);
`;

const TOP_LEVEL_IGNORED_DIRS = new Set([
  ".git",
  ".groundwork",
  "node_modules",
  "plans",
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
      if (!relPrefix && TOP_LEVEL_IGNORED_DIRS.has(ent.name)) continue;
      if (ent.name === "node_modules" || ent.name === ".git") continue;
      const abs = path.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(abs, rel);
      } else if (ent.isFile()) {
        const lower = ent.name.toLowerCase();
        if (lower.endsWith(".yaml") || lower.endsWith(".yml") || lower.endsWith(".json") || lower.endsWith(".json.gz")) {
          try {
            const st = fs.statSync(abs);
            results.push({
              relPath: rel,
              absPath: abs,
              mtimeMs: st.mtimeMs,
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
  if (path.basename(path.dirname(spaceDir)) === "projects") {
    walk(path.resolve(spaceDir, "..", "..", "shared", "externals"), "../../shared/externals");
  }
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
    } else if (
      f.endsWith("glossary.yaml") ||
      f === "domains.yaml" ||
      f === "space.yaml" ||
      f === "workspace.yaml" ||
      f === "project.yaml"
    ) {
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

function unlinkIfExists(p: string): void {
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch {
    // best-effort cleanup
  }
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

  constructor(spaceDir: string, options?: { readonly dbPath?: string; readonly readOnly?: boolean }) {
    this.spaceDir = path.resolve(spaceDir);
    const gwDir = path.join(this.spaceDir, ".groundwork");
    if (!options?.dbPath && !options?.readOnly) {
      fs.mkdirSync(gwDir, { recursive: true });
    }
    this.dbPath = options?.dbPath ?? path.join(gwDir, "index.db");
    this.db = options?.readOnly
      ? new DatabaseSync(this.dbPath, { readOnly: true, timeout: 50 })
      : this.openDatabase(this.dbPath);
  }

  private openDatabase(dbPath: string): DatabaseSync {
    const isMemory = dbPath === ":memory:";
    try {
      const db = new DatabaseSync(dbPath);
      if (!isMemory) {
        db.exec("PRAGMA journal_mode = WAL;");
      }
      db.exec("PRAGMA synchronous = NORMAL;");
      db.exec("PRAGMA foreign_keys = ON;");
      db.exec("PRAGMA busy_timeout = 3000;");
      db.exec("PRAGMA temp_store = MEMORY;");
      // Detect schema mismatch on an existing DB and rebuild cleanly instead of drifting
      const metaExists = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
        .get() as { name: string } | undefined;
      if (metaExists) {
        const verRow = db
          .prepare("SELECT value FROM schema_meta WHERE key = 'db_schema_version'")
          .get() as { value: string } | undefined;
        if (verRow?.value && verRow.value !== SQLITE_SCHEMA_VERSION && !isMemory) {
          db.close();
          return this.recreateEmptyDatabase(dbPath);
        }
      }
      db.exec(DDL_SQL);
      return db;
    } catch {
      if (isMemory) throw new Error("Failed to open in-memory SQLite database");
      return this.recreateEmptyDatabase(dbPath);
    }
  }

  /** Atomically replaces a corrupt or schema-mismatched DB via temp file + rename. */
  private recreateEmptyDatabase(dbPath: string): DatabaseSync {
    const tmpPath = `${dbPath}.tmp.${process.pid}.${Date.now()}`;
    unlinkIfExists(tmpPath);
    unlinkIfExists(`${tmpPath}-wal`);
    unlinkIfExists(`${tmpPath}-shm`);
    const fresh = new DatabaseSync(tmpPath);
    fresh.exec("PRAGMA journal_mode = WAL;");
    fresh.exec("PRAGMA synchronous = NORMAL;");
    fresh.exec("PRAGMA foreign_keys = ON;");
    fresh.exec(DDL_SQL);
    fresh.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    fresh.close();
    unlinkIfExists(`${tmpPath}-wal`);
    unlinkIfExists(`${tmpPath}-shm`);
    unlinkIfExists(`${dbPath}-wal`);
    unlinkIfExists(`${dbPath}-shm`);
    fs.renameSync(tmpPath, dbPath);

    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 3000;");
    db.exec("PRAGMA temp_store = MEMORY;");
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
  sync(options?: {
    readonly force?: boolean;
    readonly verifyPaths?: ReadonlySet<string>;
    readonly deferUnstableInputs?: boolean;
  }): SyncDelta {
    const t0 = performance.now();
    const currentSchemaVer = this.getMeta("db_schema_version");
    const force = options?.force === true || currentSchemaVer !== SQLITE_SCHEMA_VERSION;
    const baseRevision = this.getRevision();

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
      if (!force && !options?.verifyPaths?.has(f.relPath) && prev && prev.mtime_ms === f.mtimeMs && prev.size_bytes === f.sizeBytes) {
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
      const update = this.db.prepare("UPDATE file_hashes SET mtime_ms = ?, size_bytes = ? WHERE rel_path = ? AND sha256 = ?");
      for (const [file, next] of nextHashes) {
        const prev = existingMap.get(file);
        if (prev && (prev.mtime_ms !== next.mtimeMs || prev.size_bytes !== next.sizeBytes)) {
          update.run(next.mtimeMs, next.sizeBytes, file, next.sha256);
        }
      }
      return {
        revision: this.getRevision(),
        changed: false,
        changed_files: [],
        changed_slices: [],
        rebuilt_from_scratch: false,
        sync_ms: Math.round((performance.now() - t0) * 100) / 100,
      };
    }

    // Single canonical pipeline: loadSpace -> StepGraph -> SpaceBindingIndex -> Completeness -> Index -> Citations -> GapLedger
    const model = loadSpace(this.spaceDir);
    if (options?.deferUnstableInputs && model.problems.some(p => p.code === "mixed_scan_generation")) {
      throw new StaleIndexInputsError("Scanner evidence contains mixed generations");
    }
    const stepGraph = buildStepGraph(model);
    const bindings = buildSpaceBindings(model, stepGraph);
    const index = buildIndex(model, { stepGraph, bindings });
    const completeness = computeCompleteness(model, { stepGraph, bindings, edges: index.edges });
    const citations = collectSpaceCitations(model, stepGraph);
    const gapLedger = buildSpaceGapLedger({
      model,
      index,
      completeness,
      stepGraph,
      bindings,
      citations,
    });

    this.cachedModel = model;
    this.cachedIndex = index;
    this.cachedStepGraph = stepGraph;
    this.cachedBindings = bindings;
    this.cachedGapLedger = gapLedger;

    if (options?.deferUnstableInputs) {
      const after = collectSpaceInputFiles(this.spaceDir);
      if (after.length !== diskFiles.length || after.some((file, i) => {
        const before = diskFiles[i];
        return file.relPath !== before?.relPath || file.mtimeMs !== before.mtimeMs || file.sizeBytes !== before.sizeBytes;
      })) {
        throw new StaleIndexInputsError("Workspace changed while the index was being built");
      }
    }
    const nextRevision = baseRevision + 1;
    this.writeSnapshot(model, index, stepGraph, bindings, citations, gapLedger, completeness, nextHashes, nextRevision, baseRevision);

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
    citations: readonly IndexedCitation[],
    gapLedger: GapLedger,
    completeness: ReturnType<typeof computeCompleteness>,
    fileHashes: Map<string, { sha256: string; mtimeMs: number; sizeBytes: number }>,
    revision: number,
    baseRevision: number,
  ): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.getRevision() !== baseRevision) {
        throw new StaleIndexInputsError("Another process published a workspace revision");
      }
      this.db.exec(`
        DELETE FROM file_hashes;
        DELETE FROM entities;
        DELETE FROM edges;
        DELETE FROM steps;
        DELETE FROM surfaces;
        DELETE FROM screen_blueprints;
        DELETE FROM match_keys;
        DELETE FROM citations;
        DELETE FROM gaps;
        DELETE FROM glossary;
        DELETE FROM component_metrics;
        DELETE FROM fts_entities;
        DELETE FROM code_symbols;
        DELETE FROM code_edges;
        DELETE FROM fts_symbols;
      `);

      const insertHash = this.db.prepare(
        "INSERT INTO file_hashes (rel_path, sha256, mtime_ms, size_bytes) VALUES (?, ?, ?, ?)",
      );
      for (const [relPath, h] of fileHashes.entries()) {
        insertHash.run(relPath, h.sha256, h.mtimeMs, h.sizeBytes);
      }

      const insertEntity = this.db.prepare(`
        INSERT OR REPLACE INTO entities
          (id, kind, name, system_id, component_id, summary, surface_key, depth, component_kind, team_id, domain_id, status, data_classes_json, retention_json, file_path, line, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertFts = this.db.prepare(`
        INSERT INTO fts_entities (entity_id, kind, system_id, component_id, name, summary, surface_key, body)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertMatchKey = this.db.prepare(`
        INSERT OR IGNORE INTO match_keys (entity_id, surface_key, match_key)
        VALUES (?, ?, ?)
      `);

      const insertedFtsIds = new Set<string>();

      const formatRetentionText = (ret: import("@groundwork/schema").DataRetention | undefined): string =>
        ret
          ? [ret.period, ret.basis, ret.mechanism, ret.job, ret.summary].filter(Boolean).join(" ")
          : "";

      const recordEntity = (row: {
        id: string;
        kind: string;
        name: string;
        system_id: string | null;
        component_id: string | null;
        summary: string | null;
        surface_key: string | null;
        depth?: string | null;
        component_kind?: string | null;
        team_id?: string | null;
        domain_id?: string | null;
        status?: string | null;
        data_classes?: readonly string[] | null;
        retention?: import("@groundwork/schema").DataRetention | null;
        match_keys?: readonly string[];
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
          row.depth ?? null,
          row.component_kind ?? null,
          row.team_id ?? null,
          row.domain_id ?? null,
          row.status ?? null,
          row.data_classes && row.data_classes.length > 0 ? JSON.stringify(row.data_classes) : null,
          row.retention ? JSON.stringify(row.retention) : null,
          row.file_path,
          row.line,
          JSON.stringify(row.payload),
        );
        if (row.surface_key && row.match_keys) {
          for (const mk of row.match_keys) {
            insertMatchKey.run(row.id, row.surface_key, mk);
          }
        }
        // Prevent duplicate FTS rows if an entity ID is overwritten via INSERT OR REPLACE
        if (insertedFtsIds.has(row.id)) {
          this.db.prepare("DELETE FROM fts_entities WHERE entity_id = ?").run(row.id);
        }
        insertedFtsIds.add(row.id);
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

      // Domains & Glossary
      for (const dom of model.domains) {
        recordEntity({
          id: dom.id,
          kind: "domain",
          name: dom.name,
          system_id: null,
          component_id: null,
          summary: dom.summary ?? dom.purpose ?? null,
          surface_key: null,
          domain_id: dom.parent ?? null,
          file_path: "domains.yaml",
          line: null,
          payload: dom,
          body: [...(dom.aka ?? []), dom.parent].filter(Boolean).join(" "),
        });
      }

      const insertGlossary = this.db.prepare(`
        INSERT OR REPLACE INTO glossary (term, system_id, refers_to, definition, aliases_json)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const g of model.glossary) {
        insertGlossary.run(
          g.term,
          g.system_id ?? null,
          g.refers_to ?? null,
          g.definition,
          g.aka && g.aka.length > 0 ? JSON.stringify(g.aka) : null,
        );
        const gId = `glossary:${g.term.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
        if (insertedFtsIds.has(gId)) {
          this.db.prepare("DELETE FROM fts_entities WHERE entity_id = ?").run(gId);
        }
        insertedFtsIds.add(gId);
        insertFts.run(
          gId,
          "glossary",
          g.system_id ?? "",
          g.refers_to ?? "",
          g.term,
          g.definition,
          "",
          [...(g.aka ?? []), g.refers_to].filter(Boolean).join(" "),
        );
      }

      // Systems, components, stores, records, topics, messages, endpoints, handlers, procedures, screens, subscriptions, jobs
      for (const sys of model.systems) {
        recordEntity({
          id: sys.id,
          kind: "system",
          name: sys.system.name,
          system_id: sys.id,
          component_id: null,
          summary: sys.system.summary ?? sys.system.purpose ?? null,
          surface_key: null,
          team_id: sys.system.team ?? null,
          domain_id: sys.system.domain ?? null,
          file_path: `systems/${sys.slug}/system.yaml`,
          line: null,
          payload: {
            id: sys.id,
            slug: sys.slug,
            name: sys.system.name,
            aka: sys.system.aka,
            mapped: sys.system.mapped,
            domain: sys.system.domain,
            team: sys.system.team,
            summary: sys.system.summary ?? sys.system.purpose,
            purpose: sys.system.purpose,
            component_count: sys.components.length,
          },
          body: [...(sys.system.aka ?? []), sys.system.team, sys.system.domain, ...(sys.system.runs_on ?? [])].filter(Boolean).join(" "),
        });

        for (const st of sys.stores) {
          recordEntity({
            id: st.id,
            kind: "store",
            name: st.name,
            system_id: sys.id,
            component_id: st.owner ?? null,
            summary: st.summary ?? st.notes ?? null,
            surface_key: null,
            data_classes: st.data_classes ?? null,
            retention: st.retention ?? null,
            file_path: `systems/${sys.slug}/stores.yaml`,
            line: null,
            payload: st,
            body: [
              ...(st.aka ?? []),
              st.tech,
              st.form,
              st.owner,
              ...(st.data_classes ?? []),
              formatRetentionText(st.retention),
            ]
              .filter(Boolean)
              .join(" "),
          });
          for (const rec of st.records ?? []) {
            const tbl = rec.table ?? rec.id.split("/").pop() ?? rec.id;
            const sk = computeSurfaceKey({ kind: "table", table: tbl });
            recordEntity({
              id: rec.id,
              kind: "record",
              name: rec.name ?? tbl,
              system_id: sys.id,
              component_id: st.owner ?? null,
              summary: rec.summary ?? (rec.table ? `Table ${rec.table} (${rec.fields.length} fields)` : null),
              surface_key: sk.surface_key,
              data_classes: rec.data_classes ?? st.data_classes ?? null,
              retention: rec.retention ?? st.retention ?? null,
              match_keys: sk.match_keys,
              file_path: `systems/${sys.slug}/stores.yaml`,
              line: null,
              payload: rec,
              body: [
                rec.table,
                rec.name,
                ...(rec.data_classes ?? []),
                formatRetentionText(rec.retention),
                ...(rec.fields ?? []).map((f) => `${f.name} ${typeof f.type === "string" ? f.type : ""} ${f.db_type ?? ""} ${f.summary ?? f.note ?? ""}`),
              ]
                .filter(Boolean)
                .join(" "),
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
            summary: top.summary ?? null,
            surface_key: null,
            data_classes: top.data_classes ?? null,
            retention: top.retention ?? null,
            file_path: `systems/${sys.slug}/topics.yaml`,
            line: null,
            payload: top,
            body: [
              ...(top.aka ?? []),
              top.tech,
              top.form,
              top.owner,
              ...(top.data_classes ?? []),
              formatRetentionText(top.retention),
            ]
              .filter(Boolean)
              .join(" "),
          });
          for (const msg of top.messages ?? []) {
            const msgSlug = msg.id.split("/").pop() ?? msg.id;
            const sk = computeSurfaceKey({ kind: "topic", channel: msg.surface ?? msgSlug });
            recordEntity({
              id: msg.id,
              kind: "message",
              name: msg.name ?? msgSlug,
              system_id: sys.id,
              component_id: top.owner ?? null,
              summary: msg.summary ?? null,
              surface_key: sk.surface_key,
              data_classes: msg.data_classes ?? top.data_classes ?? null,
              retention: msg.retention ?? top.retention ?? null,
              match_keys: sk.match_keys,
              file_path: `systems/${sys.slug}/topics.yaml`,
              line: null,
              payload: msg,
              body: [
                msg.name,
                msg.surface,
                msg.semantics,
                ...(msg.data_classes ?? []),
                formatRetentionText(msg.retention),
                ...(msg.schema?.fields ?? []).map((f) => `${f.name} ${typeof f.type === "string" ? f.type : ""}`),
              ]
                .filter(Boolean)
                .join(" "),
            });
          }
        }

        // Stub contracts for mapped: false systems
        for (const iface of sys.stub_contracts?.interfaces ?? []) {
          for (const ep of iface.entries) {
            const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
            const sk =
              ep.method && fullPath
                ? computeSurfaceKey({ kind: "route", method: ep.method, path: fullPath })
                : undefined;
            recordEntity({
              id: ep.id,
              kind: "endpoint",
              name: ep.method && fullPath ? `${ep.method} ${fullPath}` : ep.id,
              system_id: sys.id,
              component_id: sys.id,
              summary: ep.summary ?? null,
              surface_key: sk?.surface_key ?? null,
              match_keys: sk?.match_keys,
              file_path: `systems/${sys.slug}/contracts.yaml`,
              line: null,
              payload: { ...ep, interface_kind: iface.kind, stub: true },
              body: [ep.method, fullPath].filter(Boolean).join(" "),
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
            summary: comp.component.summary ?? comp.component.does ?? null,
            surface_key: null,
            depth: comp.component.depth ?? "full",
            component_kind: comp.component.kind,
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
              ...(comp.component.aka ?? []),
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
              let sKey: string | null = null;
              let matchKeys: readonly string[] | undefined;
              if (ep.method && fullPath) {
                const sk = computeSurfaceKey({ kind: "route", method: ep.method, path: fullPath });
                sKey = sk.surface_key;
                matchKeys = sk.match_keys;
              } else if (ep.field) {
                const sk = computeSurfaceKey({ kind: "route", method: "GRAPHQL", field: ep.field });
                sKey = sk.surface_key;
                matchKeys = sk.match_keys;
              } else if (ep.rpc) {
                const sk = computeSurfaceKey({ kind: "route", method: "GRPC", rpc: ep.rpc });
                sKey = sk.surface_key;
                matchKeys = sk.match_keys;
              } else if (ep.surface) {
                sKey = ep.surface;
              }
              recordEntity({
                id: ep.id,
                kind: "endpoint",
                name: ep.method && fullPath ? `${ep.method} ${fullPath}` : ep.field ?? ep.rpc ?? ep.name ?? ep.id,
                system_id: sys.id,
                component_id: comp.id,
                summary: ep.summary ?? null,
                surface_key: sKey,
                match_keys: matchKeys,
                file_path: `${compPath}/contracts.yaml`,
                line: null,
                payload: { ...ep, interface_kind: iface.kind, base_path: iface.base_path },
                body: [ep.name, ep.method, fullPath, ep.field, ep.rpc, ep.auth].filter(Boolean).join(" "),
              });
            }
          }

          for (const sub of comp.contracts.subscriptions ?? []) {
            const sk = sub.surface
              ? computeSurfaceKey({ kind: "subscription", channel: sub.surface })
              : undefined;
            recordEntity({
              id: sub.id,
              kind: "subscription",
              name: sub.name ?? sub.id.split("/").pop() ?? sub.id,
              system_id: sys.id,
              component_id: comp.id,
              summary: sub.when ?? null,
              surface_key: sk?.surface_key ?? null,
              match_keys: sk?.match_keys,
              file_path: `${compPath}/contracts.yaml`,
              line: null,
              payload: sub,
              body: [sub.name, sub.message, sub.surface, sub.group].filter(Boolean).join(" "),
            });
          }

          for (const job of comp.contracts.jobs ?? []) {
            const sk = job.surface
              ? computeSurfaceKey({ kind: "job", job_name: job.surface })
              : undefined;
            recordEntity({
              id: job.id,
              kind: "job",
              name: job.name ?? job.id.split("/").pop() ?? job.id,
              system_id: sys.id,
              component_id: comp.id,
              summary: job.summary ?? job.when ?? null,
              surface_key: sk?.surface_key ?? null,
              match_keys: sk?.match_keys,
              file_path: `${compPath}/contracts.yaml`,
              line: null,
              payload: job,
              body: [job.name, job.cron, job.every, job.trigger, job.surface].filter(Boolean).join(" "),
            });
          }

          for (const scr of comp.screens.screens ?? []) {
            const sk = scr.route
              ? computeSurfaceKey({ kind: "screen", path: scr.route })
              : undefined;
            recordEntity({
              id: scr.id,
              kind: "screen",
              name: scr.name ?? scr.id.split("/").pop() ?? scr.id,
              system_id: sys.id,
              component_id: comp.id,
              summary: scr.route ? `${scr.kind} at ${scr.route}` : scr.kind,
              surface_key: sk?.surface_key ?? scr.surface ?? null,
              match_keys: sk?.match_keys,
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
              status: isStubOrEmptyHandler(h) ? "scaffold" : (h.status ?? "traced"),
              file_path: h.source_file ?? `${compPath}/handlers.yaml`,
              line: null,
              payload: h,
              body: [h.trigger ?? h.on, h.status, h.cite_base].filter(Boolean).join(" "),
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
          body: [
            ...(ext.external.aka ?? []),
            ext.external.organisation,
            ext.external.boundary,
            ext.external.vendor,
            ext.external.access,
            ext.external.access_note,
            ext.external.doc_root,
            ext.external.same_as,
          ].filter(Boolean).join(" "),
        });
        for (const iface of ext.contracts.interfaces ?? []) {
          for (const ep of iface.entries) {
            const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
            const sk =
              ep.method && fullPath
                ? computeSurfaceKey({ kind: "route", method: ep.method, path: fullPath })
                : undefined;
            recordEntity({
              id: ep.id,
              kind: "endpoint",
              name: ep.method && fullPath ? `${ep.method} ${fullPath}` : ep.id,
              system_id: ext.id,
              component_id: ext.id,
              summary: ep.summary ?? null,
              surface_key: sk?.surface_key ?? null,
              match_keys: sk?.match_keys,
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

      // Initiatives, Capabilities, and Domain Concepts (v2 planning & domain model)
      for (const init of model.initiatives) {
        recordEntity({
          id: init.id,
          kind: "initiative",
          name: init.manifest.title,
          system_id: null,
          component_id: null,
          summary: init.manifest.summary ?? null,
          surface_key: null,
          status: init.manifest.posture ?? null,
          file_path: `initiatives/${init.slug}/initiative.yaml`,
          line: null,
          payload: init.manifest,
          body: [
            init.manifest.system_context,
            init.manifest.business_context,
            ...(init.manifest.outcomes ?? []),
            ...(init.manifest.journeys ?? []).map((j) => `${j.name ?? ""} ${j.actor ?? ""} ${j.goal ?? ""} ${j.summary ?? ""}`),
          ]
            .filter(Boolean)
            .join(" "),
        });
      }

      for (const cap of model.capabilities) {
        const m = cap.manifest;
        const capSummary = m.brief?.problem ?? m.approach?.rationale ?? null;
        recordEntity({
          id: cap.id,
          kind: "capability",
          name: m.title,
          system_id: null,
          component_id: null,
          summary: typeof capSummary === "string" ? capSummary : null,
          surface_key: null,
          status: m.posture ?? null,
          file_path: `capabilities/${cap.slug}/capability.yaml`,
          line: null,
          payload: {
            id: cap.id,
            slug: cap.slug,
            title: m.title,
            posture: m.posture,
            initiative: m.initiative,
            approach: m.approach,
            brief: m.brief,
            revisions_count: cap.revisions.length,
          },
          body: [
            m.initiative,
            m.approach?.disposition,
            m.brief?.problem,
            ...(m.brief?.outcomes ?? []),
            ...(cap.topology?.components ?? []).map((c) => `${c.target} ${c.role_summary ?? ""}`),
            ...(cap.topology?.business_rules ?? []).map((r) => `${r.id ?? ""} ${r.where ?? ""} ${r.logic ?? ""}`),
          ]
            .filter(Boolean)
            .join(" "),
        });

        for (const concept of cap.data?.domain_concepts ?? []) {
          const conceptId = concept.id.includes(":") ? concept.id : `concept:${concept.id}`;
          recordEntity({
            id: conceptId,
            kind: "domain_concept",
            name: concept.name ?? concept.id,
            system_id: null,
            component_id: concept.owner ?? null,
            summary: concept.summary ?? null,
            surface_key: null,
            file_path: `capabilities/${cap.slug}/data/data.yaml`,
            line: null,
            payload: concept,
            body: [
              concept.identity,
              concept.owner,
              ...(concept.attributes ?? []).map((a) => `${a.name} ${a.note ?? ""}`),
            ]
              .filter(Boolean)
              .join(" "),
          });
        }
      }

      // Edges from SpaceIndex
      for (const [kind, assets] of [
        ["store", model.unassigned_stores],
        ["topic", model.unassigned_topics],
      ] as const) {
        for (const asset of assets) {
          recordEntity({
            id: asset.id, kind, name: asset.name, system_id: null, component_id: null,
            summary: asset.summary ?? null, surface_key: null,
            file_path: `unassigned/${kind}s/${asset.id.replace(/^[^:]+:/, "")}.yaml`,
            line: null, payload: asset,
            body: [asset.form, asset.tech].filter(Boolean).join(" "),
          });
        }
      }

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

      // Edges linking Initiatives, Capabilities, touched Components, and Domain Concepts
      for (const cap of model.capabilities) {
        if (cap.manifest.initiative) {
          insertEdge.run("contains", cap.manifest.initiative, cap.id, null, null, null, null, cap.manifest.posture, null);
        }
        for (const comp of cap.topology?.components ?? []) {
          insertEdge.run(
            "modifies",
            cap.id,
            comp.target,
            null,
            comp.system ?? null,
            null,
            null,
            comp.change_kind,
            null,
          );
        }
        for (const concept of cap.data?.domain_concepts ?? []) {
          const conceptId = concept.id.includes(":") ? concept.id : `concept:${concept.id}`;
          insertEdge.run("defines", cap.id, conceptId, null, null, null, null, concept.change_kind ?? null, null);
        }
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
          (id, component_id, system_id, repo, route, surface_key, screen_entity_id, file, package_root, framework, rendering, title, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertMetrics = this.db.prepare(`
        INSERT OR REPLACE INTO component_metrics
          (component_id, system_id, total_surfaces, bound_surfaces, triaged_surfaces, deferred_surfaces, unaccounted_surfaces, handler_count, screen_blueprint_count, blocking_gap_count, warning_gap_count, metrics_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const sys of model.systems) {
        for (const comp of sys.components) {
          const table = bindings.byComponent.get(comp.id);
          // Build screen_key -> ScreenDef ID map for N4 blueprint-to-model linking
          const screenEntityByKey = new Map<string, string>();
          for (const scr of comp.screens.screens ?? []) {
            if (scr.route) {
              const sk = computeSurfaceKey({ kind: "screen", path: scr.route });
              screenEntityByKey.set(sk.surface_key, scr.id);
              for (const mk of sk.match_keys) screenEntityByKey.set(mk, scr.id);
            }
            if (scr.surface) {
              screenEntityByKey.set(scr.surface, scr.id);
            }
          }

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
              const sk = sb.route
                ? computeSurfaceKey({ kind: "screen", path: sb.route })
                : undefined;
              const sKey = sk?.surface_key ?? null;
              const linkedScreenId =
                (sKey ? screenEntityByKey.get(sKey) : undefined) ??
                screenEntityByKey.get(sb.surface_id) ??
                null;
              insertScreen.run(
                sbId,
                comp.id,
                sys.id,
                table.evidence.evidence?.repo_key ?? "",
                sb.route ?? null,
                sKey,
                linkedScreenId,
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
              if (insertedFtsIds.has(sbId)) {
                this.db.prepare("DELETE FROM fts_entities WHERE entity_id = ?").run(sbId);
              }
              insertedFtsIds.add(sbId);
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
          const modeledHandlerCount = comp.handlers.handlers.filter((h) => !isStubOrEmptyHandler(h)).length;
          const scaffoldHandlerCount = comp.handlers.handlers.length - modeledHandlerCount;
          insertMetrics.run(
            comp.id,
            sys.id,
            total,
            bound,
            triaged,
            deferred,
            unaccounted,
            modeledHandlerCount,
            table?.screens.length ?? 0,
            blockingGapCount,
            warningGapCount,
            JSON.stringify({
              total_surfaces: total,
              bound_surfaces: bound,
              triaged_surfaces: triaged,
              deferred_surfaces: deferred,
              unaccounted_surfaces: unaccounted,
              handler_count: modeledHandlerCount,
              scaffold_handler_count: scaffoldHandlerCount,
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
          (id, layer, axis, code, severity, blocking, subject_kind, subject_id, system_id, component_id, surface_key, message, file_path, line, remediation_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          g.layer,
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

      // Citations from collectSpaceCitations
      const insertCitation = this.db.prepare(`
        INSERT INTO citations
          (entity_id, system_id, component_id, model_file, kind, repo_key, code_file, start_line, end_line, symbol, url_or_ref, status, reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const c of citations) {
        const res = c.resolved;
        insertCitation.run(
          c.entity_id,
          c.system_id ?? null,
          c.component_id ?? null,
          c.model_file,
          res.kind,
          res.repo_key ?? null,
          res.code_file ?? null,
          res.lines?.[0] ?? null,
          res.lines?.[1] ?? null,
          res.symbol ?? null,
          res.url_or_ref ?? null,
          res.status,
          res.reason ?? null,
        );
      }

      // Code-level call-graph symbols & edges from scanned evidence/<repo>/call-graph.json
      const insertCodeSymbol = this.db.prepare(`
        INSERT OR REPLACE INTO code_symbols
          (id, repo_key, symbol_id, name, kind, file, package_root, start_line, end_line, parent_class, exported, signature, implements_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertFtsSymbol = this.db.prepare(`
        INSERT INTO fts_symbols (id, repo_key, kind, name, file, parent_class, signature)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const insertCodeEdge = this.db.prepare(`
        INSERT INTO code_edges
          (repo_key, from_symbol, to_name, to_symbol, file, line, method_hint, resolved_via, arg_literals_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertedSymbolFtsIds = new Set<string>();
      for (const [repoKey, ev] of Object.entries(model.evidence)) {
        const cg = ev.call_graph;
        if (!cg) continue;
        for (const sym of cg.symbols) {
          const compositeId = `${repoKey}::${sym.id}`;
          insertCodeSymbol.run(
            compositeId,
            repoKey,
            sym.id,
            sym.name,
            sym.kind,
            sym.file,
            sym.package_root,
            sym.lines[0],
            sym.lines[1],
            sym.parent_class ?? null,
            sym.exported ? 1 : 0,
            sym.signature ?? null,
            sym.implements && sym.implements.length > 0 ? JSON.stringify(sym.implements) : null,
          );
          if (!insertedSymbolFtsIds.has(compositeId)) {
            insertedSymbolFtsIds.add(compositeId);
            insertFtsSymbol.run(
              compositeId,
              repoKey,
              sym.kind,
              sym.name,
              sym.file,
              sym.parent_class ?? "",
              sym.signature ?? "",
            );
          }
        }
        for (const edge of cg.edges) {
          insertCodeEdge.run(
            repoKey,
            edge.from_symbol,
            edge.to_name,
            edge.to_symbol ?? null,
            edge.file,
            edge.line,
            edge.method_hint ?? null,
            edge.resolved_via ?? null,
            edge.arg_literals && edge.arg_literals.length > 0 ? JSON.stringify(edge.arg_literals) : null,
          );
        }
      }

      this.setMeta("quality_overview", JSON.stringify({
        completeness, gaps: index.gaps, quality: { counts: gapLedger.summary.by_layer },
      } satisfies IndexedQualityOverview));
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
          bm25(fts_entities, 0.0, 0.0, 0.0, 0.0, 10.0, 5.0, 8.0, 1.0) AS rank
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

  getQualityOverview(): IndexedQualityOverview | undefined {
    const json = this.getMeta("quality_overview");
    return json ? JSON.parse(json) as IndexedQualityOverview : undefined;
  }

  getEntitySummary(id: string): { name: string; summary: string | null; gaps: number } | undefined {
    return this.db.prepare(`
      SELECT e.name, e.summary, (
        SELECT COUNT(*) FROM gaps g
         WHERE g.subject_id = e.id
            OR (e.kind = 'system' AND g.system_id = e.id)
            OR (e.kind = 'component' AND g.component_id = e.id)
      ) AS gaps
        FROM entities e WHERE e.id = ?
    `).get(id) as { name: string; summary: string | null; gaps: number } | undefined;
  }

  getMapEntityDetail(id: string): MapEntityDetail | undefined {
    const row = this.getEntity(id);
    if (!row) return undefined;

    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    } catch {
      payload = {};
    }

    const gapRows = this.db.prepare(`
      SELECT id, severity, blocking, code, axis, message
        FROM gaps
       WHERE subject_id = ?
          OR (? = 'system' AND system_id = ?)
          OR (? = 'component' AND component_id = ?)
       ORDER BY blocking DESC,
                CASE severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
                id
       LIMIT 50
    `).all(id, row.kind, id, row.kind, id) as unknown as Array<{
      id: string;
      severity: string;
      blocking: number;
      code: string;
      axis: string;
      message: string;
    }>;

    const totalGaps = (this.db.prepare(`
      SELECT COUNT(*) AS c FROM gaps
       WHERE subject_id = ?
          OR (? = 'system' AND system_id = ?)
          OR (? = 'component' AND component_id = ?)
    `).get(id, row.kind, id, row.kind, id) as { c: number } | undefined)?.c ?? gapRows.length;

    const findings: MapEntityFinding[] = gapRows.map((g) => ({
      id: g.id,
      severity: g.severity,
      blocking: Boolean(g.blocking),
      code: g.code,
      axis: g.axis,
      message: g.message,
    }));

    let dataClasses: string[] | undefined;
    if (row.data_classes_json) {
      try {
        const parsed = JSON.parse(row.data_classes_json) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          dataClasses = parsed.filter((v): v is string => typeof v === "string");
        }
      } catch {
        // ignore malformed JSON
      }
    }

    let retention: string | undefined;
    if (row.retention_json) {
      try {
        const parsed = JSON.parse(row.retention_json) as Record<string, unknown>;
        const parts = [parsed.period, parsed.basis, parsed.mechanism, parsed.summary]
          .filter((v): v is string => typeof v === "string" && v.length > 0);
        if (parts.length > 0) retention = parts.join(" · ");
      } catch {
        // ignore malformed JSON
      }
    }

    const str = (val: unknown): string | undefined => (typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined);

    let metrics: MapEntityDetail["metrics"];
    let endpoints: MapEntityEndpointSummary[] | undefined;
    let jobs: MapEntityJobSummary[] | undefined;
    let subscriptions: MapEntitySubscriptionSummary[] | undefined;
    let screens: MapEntityScreenSummary[] | undefined;
    let records: MapEntityRecordSummary[] | undefined;
    let messages: MapEntityMessageSummary[] | undefined;
    let children: MapEntityChildSummary[] | undefined;
    let connections: MapEntityConnectionSummary[] | undefined;
    let invariants: string[] | undefined;
    let zones: { id: string; name: string; summary: string }[] | undefined;

    if (row.kind === "component" || row.kind === "external" || row.kind === "store" || row.kind === "topic") {
      const connRows = this.db.prepare(`
        SELECT
          CASE WHEN ed.from_id = ? THEN 'out' ELSE 'in' END AS direction,
          CASE WHEN ed.from_id = ? THEN ed.to_id ELSE ed.from_id END AS peer_id,
          COALESCE(en.name, CASE WHEN ed.from_id = ? THEN ed.to_id ELSE ed.from_id END) AS peer_name,
          ed.kind,
          COUNT(*) AS count,
          GROUP_CONCAT(DISTINCT ed.label) AS labels
        FROM edges ed
        LEFT JOIN entities en ON en.id = (CASE WHEN ed.from_id = ? THEN ed.to_id ELSE ed.from_id END)
        WHERE (ed.from_id = ? OR ed.to_id = ?) AND ed.from_id <> ed.to_id
        GROUP BY direction, peer_id, ed.kind
        ORDER BY CASE WHEN ed.kind IN ('observed', 'unresolved_call') THEN 1 ELSE 0 END, ed.kind, peer_name
      `).all(id, id, id, id, id, id) as unknown as Array<{
        direction: "in" | "out";
        peer_id: string;
        peer_name: string;
        kind: string;
        count: number;
        labels: string | null;
      }>;

      const connList: MapEntityConnectionSummary[] = connRows.map((c) => {
        const label = c.labels?.trim();
        return {
          direction: c.direction,
          peer_id: c.peer_id,
          peer_name: c.peer_name,
          kind: c.kind,
          count: c.count,
          ...(label ? { label } : {}),
        };
      });

      if (row.kind === "component" && Array.isArray(payload.observed_edges)) {
        const existingOutPeers = new Set(
          connList.filter((c) => c.direction === "out").map((c) => `${c.peer_id}|${c.kind}`),
        );
        for (const rawObs of payload.observed_edges as Array<Record<string, unknown>>) {
          if (rawObs?.status === "unused_registration") continue;
          const peerId = str(rawObs?.to);
          if (!peerId || peerId === id || existingOutPeers.has(`${peerId}|observed`)) continue;
          existingOutPeers.add(`${peerId}|observed`);
          const peerRow = this.db.prepare(`SELECT name FROM entities WHERE id = ?`).get(peerId) as { name: string } | undefined;
          const label = str(rawObs?.notes) ?? str(rawObs?.source);
          connList.push({
            direction: "out",
            peer_id: peerId,
            peer_name: peerRow?.name ?? peerId,
            kind: "observed",
            count: 1,
            ...(label ? { label } : {}),
          });
        }
      }

      if (connList.length > 0) connections = connList;
    }

    if (row.kind === "component" || row.kind === "external") {
      if (row.kind === "component") {
        const mRow = this.db.prepare(`
          SELECT total_surfaces, bound_surfaces, triaged_surfaces, deferred_surfaces, handler_count, blocking_gap_count, warning_gap_count
            FROM component_metrics WHERE component_id = ?
        `).get(id) as
          | {
              total_surfaces: number;
              bound_surfaces: number;
              triaged_surfaces: number;
              deferred_surfaces: number;
              handler_count: number;
              blocking_gap_count: number;
              warning_gap_count: number;
            }
          | undefined;
        if (mRow) {
          const accounted = mRow.bound_surfaces + mRow.triaged_surfaces + mRow.deferred_surfaces;
          const pct = mRow.total_surfaces > 0 ? Math.round((accounted / mRow.total_surfaces) * 100) : 100;
          metrics = {
            accounted_pct: pct,
            total_surfaces: mRow.total_surfaces,
            bound_surfaces: mRow.bound_surfaces,
            handler_count: mRow.handler_count,
            blocking_gaps: mRow.blocking_gap_count,
            warning_gaps: mRow.warning_gap_count,
          };
        }

        if (Array.isArray(payload.invariants)) {
          const list = payload.invariants.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
          if (list.length > 0) invariants = list;
        }
        const orientation = payload.orientation as { zones?: Array<{ id?: string; name?: string; summary?: string }> } | undefined;
        if (Array.isArray(orientation?.zones) && orientation.zones.length > 0) {
          zones = orientation.zones
            .filter((z) => typeof z?.name === "string")
            .map((z, idx) => ({
              id: typeof z.id === "string" ? z.id : `zone-${idx}`,
              name: String(z.name),
              summary: typeof z.summary === "string" ? z.summary : "",
            }));
        }
      }

      const childEntities = this.db.prepare(`
        SELECT id, kind, name, summary, payload_json
          FROM entities
         WHERE component_id = ? AND kind IN ('endpoint', 'job', 'subscription', 'screen')
         ORDER BY kind, name
      `).all(id) as unknown as Array<{ id: string; kind: string; name: string; summary: string | null; payload_json: string }>;

      const epList: MapEntityEndpointSummary[] = [];
      const jobList: MapEntityJobSummary[] = [];
      const subList: MapEntitySubscriptionSummary[] = [];
      const scrList: MapEntityScreenSummary[] = [];

      for (const ce of childEntities) {
        let p: Record<string, unknown> = {};
        try {
          p = JSON.parse(ce.payload_json) as Record<string, unknown>;
        } catch {
          p = {};
        }
        if (ce.kind === "endpoint") {
          const basePath = str(p.base_path) ?? "";
          const rawPath = str(p.path);
          const fullPath = rawPath ? `${basePath}${rawPath}` : str(p.field) ?? str(p.rpc) ?? ce.name;
          const ifaceKind = str(p.interface_kind);
          const method = (
            str(p.method) ??
            (str(p.field) ? "GQL" : str(p.rpc) ? "RPC" : ifaceKind === "ws" ? "WS" : "API")
          ).toUpperCase();
          epList.push({
            id: ce.id,
            method,
            path: fullPath,
            name: str(p.name) ?? ce.name,
            summary: ce.summary,
            ...(ifaceKind ? { interface_kind: ifaceKind } : {}),
            ...(str(p.auth) ? { auth: str(p.auth) } : {}),
          });
        } else if (ce.kind === "job") {
          jobList.push({
            id: ce.id,
            name: ce.name,
            schedule: str(p.cron) ?? str(p.every) ?? str(p.trigger) ?? null,
            summary: ce.summary,
          });
        } else if (ce.kind === "subscription") {
          subList.push({
            id: ce.id,
            name: ce.name,
            surface: str(p.surface) ?? null,
            message: str(p.message) ?? null,
            summary: ce.summary,
          });
        } else if (ce.kind === "screen") {
          scrList.push({
            id: ce.id,
            name: ce.name,
            route: str(p.route) ?? null,
            kind: str(p.kind) ?? null,
          });
        }
      }
      if (epList.length > 0) endpoints = epList;
      if (jobList.length > 0) jobs = jobList;
      if (subList.length > 0) subscriptions = subList;
      if (scrList.length > 0) screens = scrList;
    } else if (row.kind === "store") {
      const rawRecords = Array.isArray(payload.records) ? (payload.records as Array<Record<string, unknown>>) : [];
      if (rawRecords.length > 0) {
        records = rawRecords.map((rec) => {
          const recId = str(rec.id) ?? "";
          const table = str(rec.table) ?? recId.split("/").pop() ?? recId;
          const fields = Array.isArray(rec.fields) ? rec.fields.length : 0;
          return {
            id: recId,
            name: str(rec.name) ?? table,
            table,
            field_count: fields,
            summary: str(rec.summary) ?? null,
          };
        });
      }
    } else if (row.kind === "topic") {
      const rawMessages = Array.isArray(payload.messages) ? (payload.messages as Array<Record<string, unknown>>) : [];
      if (rawMessages.length > 0) {
        messages = rawMessages.map((msg) => {
          const msgId = str(msg.id) ?? "";
          const slug = msgId.split("/").pop() ?? msgId;
          const schema = msg.schema as { fields?: unknown[] } | undefined;
          return {
            id: msgId,
            name: str(msg.name) ?? slug,
            surface: str(msg.surface) ?? null,
            field_count: Array.isArray(schema?.fields) ? schema.fields.length : 0,
            summary: str(msg.summary) ?? null,
          };
        });
      }
    } else if (row.kind === "system") {
      const sysChildren = this.db.prepare(`
        SELECT id, kind, component_kind, name, summary, payload_json ->> '$.tech' AS tech
          FROM entities
         WHERE system_id = ? AND kind IN ('component', 'store', 'topic')
         ORDER BY CASE kind WHEN 'component' THEN 0 WHEN 'store' THEN 1 ELSE 2 END, name
      `).all(id) as unknown as Array<{
        id: string;
        kind: "component" | "store" | "topic";
        component_kind: string | null;
        name: string;
        summary: string | null;
        tech: string | null;
      }>;
      if (sysChildren.length > 0) {
        children = sysChildren.map((c) => ({
          id: c.id,
          kind: c.kind,
          ...(c.component_kind ? { component_kind: c.component_kind } : {}),
          name: c.name,
          summary: c.summary,
          ...(c.tech ? { tech: c.tech } : {}),
        }));
      }
    }

    return {
      id: row.id,
      kind: row.kind,
      ...(row.component_kind ? { component_kind: row.component_kind } : {}),
      name: row.name,
      summary: row.summary,
      system_id: row.system_id,
      domain_id: row.domain_id,
      ...(str(payload.tech) ? { tech: str(payload.tech) } : {}),
      ...(row.team_id ? { team: row.team_id } : {}),
      ...(row.depth ? { depth: row.depth } : {}),
      ...(typeof payload.mapped === "boolean" ? { mapped: payload.mapped } : {}),
      ...(row.kind === "store" || row.kind === "topic" ? { owner: str(payload.owner) ?? row.component_id ?? undefined } : {}),
      ...(str(payload.form) ? { form: str(payload.form) } : {}),
      ...(str(payload.doc_root) ? { doc_root: str(payload.doc_root) } : {}),
      ...(str(payload.organisation) ? { organisation: str(payload.organisation) } : {}),
      ...(dataClasses ? { data_classes: dataClasses } : {}),
      ...(retention ? { retention } : {}),
      ...(invariants ? { invariants } : {}),
      ...(zones ? { zones } : {}),
      ...(metrics ? { metrics } : {}),
      ...(endpoints ? { endpoints } : {}),
      ...(jobs ? { jobs } : {}),
      ...(subscriptions ? { subscriptions } : {}),
      ...(screens ? { screens } : {}),
      ...(records ? { records } : {}),
      ...(messages ? { messages } : {}),
      ...(children ? { children } : {}),
      ...(connections ? { connections } : {}),
      gaps: totalGaps,
      findings,
    };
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

  getEdgesForScope(entityIds: readonly string[], systemId?: string): StoredEdgeRow[] {
    if (entityIds.length === 0 && !systemId) return [];
    const clauses: string[] = [];
    const params: string[] = [];
    if (entityIds.length > 0) {
      const ph = entityIds.map(() => "?").join(", ");
      clauses.push(`from_id IN (${ph})`, `to_id IN (${ph})`);
      params.push(...entityIds, ...entityIds);
    }
    if (systemId) {
      clauses.push("from_system_id = ?", "to_system_id = ?");
      params.push(systemId, systemId);
    }
    return this.db
      .prepare(`SELECT * FROM edges WHERE ${clauses.join(" OR ")} ORDER BY id`)
      .all(...params) as unknown as StoredEdgeRow[];
  }

  getEntityNames(ids: readonly string[]): Record<string, string> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return {};
    const ph = unique.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT id, name FROM entities WHERE id IN (${ph})`)
      .all(...unique) as unknown as Array<{ id: string; name: string }>;
    const out: Record<string, string> = {};
    for (const r of rows) out[r.id] = r.name;
    return out;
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

  private buildGapClassFilter(gapClass: GapClass): { clause: string; params: string[] } {
    const ph = (arr: readonly string[]) => arr.map(() => "?").join(", ");
    if (gapClass === "expected") {
      return { clause: `code IN (${ph(EXPECTED_GAP_CODES)})`, params: [...EXPECTED_GAP_CODES] };
    }
    if (gapClass === "unexpected_scanner") {
      return {
        clause: `(code IN (${ph(UNEXPECTED_SCANNER_GAP_CODES)}) OR (code = 'empty_table_schema' AND axis = 'scanner'))`,
        params: [...UNEXPECTED_SCANNER_GAP_CODES],
      };
    }
    if (gapClass === "possible_pattern") {
      return { clause: `code IN (${ph(POSSIBLE_PATTERN_GAP_CODES)})`, params: [...POSSIBLE_PATTERN_GAP_CODES] };
    }
    // unexpected_llm: everything not in expected, unexpected_scanner, or possible_pattern
    const excluded = [...EXPECTED_GAP_CODES, ...UNEXPECTED_SCANNER_GAP_CODES, ...POSSIBLE_PATTERN_GAP_CODES];
    return {
      clause: `(code NOT IN (${ph(excluded)}) AND NOT (code = 'empty_table_schema' AND axis = 'scanner'))`,
      params: excluded,
    };
  }

  getGapClassCounts(): GapClassCounts {
    const counts: GapClassCounts = {
      expected: { total: 0, blocking: 0 },
      unexpected_scanner: { total: 0, blocking: 0 },
      unexpected_llm: { total: 0, blocking: 0 },
      possible_pattern: { total: 0, blocking: 0 },
    };
    const rows = this.db
      .prepare("SELECT code, axis, blocking, COUNT(*) AS cnt FROM gaps GROUP BY code, axis, blocking")
      .all() as unknown as Array<{ code: string; axis: string; blocking: number; cnt: number }>;
    for (const r of rows) {
      const cls = classifyGapClass(r.code, r.axis);
      counts[cls].total += r.cnt;
      if (r.blocking) counts[cls].blocking += r.cnt;
    }
    return counts;
  }

  queryGaps(filter?: {
    readonly offset?: number;
    readonly layer?: string;
    readonly gap_class?: GapClass;
    readonly axis?: string;
    readonly severity?: string;
    readonly code?: string;
    readonly q?: string;
    readonly blocking?: boolean;
    readonly system_id?: string;
    readonly component_id?: string;
    readonly limit?: number;
  }): StoredGapRow[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filter?.layer) {
      clauses.push("layer = ?");
      params.push(filter.layer);
    }
    if (filter?.gap_class) {
      const gf = this.buildGapClassFilter(filter.gap_class);
      clauses.push(gf.clause);
      params.push(...gf.params);
    }
    if (filter?.axis) {
      clauses.push("axis = ?");
      params.push(filter.axis);
    }
    if (filter?.severity) {
      clauses.push("severity = ?");
      params.push(filter.severity);
    }
    if (filter?.code) {
      clauses.push("code = ?");
      params.push(filter.code);
    }
    if (filter?.q?.trim()) {
      const like = `%${filter.q.trim().toLowerCase()}%`;
      clauses.push("(LOWER(message) LIKE ? OR LOWER(subject_id) LIKE ? OR LOWER(code) LIKE ? OR LOWER(COALESCE(component_id, '')) LIKE ?)");
      params.push(like, like, like, like);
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
    const limit = filter?.limit ? Math.max(1, Math.min(filter.limit, 2000)) : -1;
    return this.db
      .prepare(`SELECT * FROM gaps ${where} ORDER BY blocking DESC, severity ASC, axis ASC, id ASC LIMIT ? OFFSET ?`)
      .all(...params, limit, filter?.offset ?? 0) as unknown as StoredGapRow[];
  }

  getGapSummary(filter?: {
    readonly layer?: string;
    readonly gap_class?: GapClass;
    readonly axis?: string;
    readonly severity?: string;
    readonly code?: string;
    readonly q?: string;
    readonly blocking?: boolean;
    readonly system_id?: string;
    readonly component_id?: string;
  }): { total_matching: number; by_code: Array<{ code: string; total: number; blocking: number }> } {
    const buildWhere = (includeCode: boolean): { where: string; params: (string | number)[] } => {
      const clauses: string[] = [];
      const params: (string | number)[] = [];
      if (filter?.layer) { clauses.push("layer = ?"); params.push(filter.layer); }
      if (filter?.gap_class) {
        const gf = this.buildGapClassFilter(filter.gap_class);
        clauses.push(gf.clause);
        params.push(...gf.params);
      }
      if (filter?.axis) { clauses.push("axis = ?"); params.push(filter.axis); }
      if (filter?.severity) { clauses.push("severity = ?"); params.push(filter.severity); }
      if (includeCode && filter?.code) { clauses.push("code = ?"); params.push(filter.code); }
      if (filter?.q?.trim()) {
        const like = `%${filter.q.trim().toLowerCase()}%`;
        clauses.push("(LOWER(message) LIKE ? OR LOWER(subject_id) LIKE ? OR LOWER(code) LIKE ? OR LOWER(COALESCE(component_id, '')) LIKE ?)");
        params.push(like, like, like, like);
      }
      if (filter?.blocking !== undefined) { clauses.push("blocking = ?"); params.push(filter.blocking ? 1 : 0); }
      if (filter?.system_id) { clauses.push("system_id = ?"); params.push(filter.system_id); }
      if (filter?.component_id) { clauses.push("component_id = ?"); params.push(filter.component_id); }
      return { where: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "", params };
    };
    const exact = buildWhere(true);
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS c FROM gaps ${exact.where}`)
      .get(...exact.params) as { c: number } | undefined;
    const grouped = buildWhere(false);
    const byCode = this.db
      .prepare(`SELECT code, COUNT(*) AS total, SUM(CASE WHEN blocking = 1 THEN 1 ELSE 0 END) AS blocking FROM gaps ${grouped.where} GROUP BY code ORDER BY blocking DESC, total DESC, code ASC`)
      .all(...grouped.params) as unknown as Array<{ code: string; total: number; blocking: number }>;
    return {
      total_matching: totalRow?.c ?? 0,
      by_code: byCode,
    };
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

  getCitationsForEntity(entityId: string): StoredCitationRow[] {
    return this.db
      .prepare("SELECT * FROM citations WHERE entity_id = ? ORDER BY id ASC")
      .all(entityId) as unknown as StoredCitationRow[];
  }

  queryCitations(filter?: {
    readonly status?: string;
    readonly component_id?: string;
    readonly system_id?: string;
    readonly limit?: number;
  }): StoredCitationRow[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filter?.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter?.component_id) {
      clauses.push("component_id = ?");
      params.push(filter.component_id);
    }
    if (filter?.system_id) {
      clauses.push("system_id = ?");
      params.push(filter.system_id);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limitSql = filter?.limit ? `LIMIT ${Math.max(1, Math.min(filter.limit, 2000))}` : "";
    return this.db
      .prepare(`SELECT * FROM citations ${where} ORDER BY id ASC ${limitSql}`)
      .all(...params) as unknown as StoredCitationRow[];
  }

  /**
   * Bounded O(V + E) BFS impact traversal (upstream, downstream, or both).
   * Matches both direct endpoints (`from_id`/`to_id`) and `via_entity_id`
   * so querying a record, endpoint, or message discovers its callers/readers/writers.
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
    const allowedKinds =
      options?.edgeKinds && options.edgeKinds.length > 0 ? new Set(options.edgeKinds) : undefined;

    const allEdges = this.getAllEdges();
    const outAdj = new Map<string, StoredEdgeRow[]>();
    const inAdj = new Map<string, StoredEdgeRow[]>();
    const viaAdj = new Map<string, StoredEdgeRow[]>();

    for (const e of allEdges) {
      if (allowedKinds ? !allowedKinds.has(e.kind) : e.kind === "groups") continue;
      let o = outAdj.get(e.from_id);
      if (!o) {
        o = [];
        outAdj.set(e.from_id, o);
      }
      o.push(e);

      let i = inAdj.get(e.to_id);
      if (!i) {
        i = [];
        inAdj.set(e.to_id, i);
      }
      i.push(e);

      if (e.via_entity_id) {
        let v = viaAdj.get(e.via_entity_id);
        if (!v) {
          v = [];
          viaAdj.set(e.via_entity_id, v);
        }
        v.push(e);
      }
    }

    const visited = new Map<string, { depth: number; via_edge_kind: string; from_id: string }>();
    visited.set(startId, { depth: 0, via_edge_kind: "root", from_id: startId });
    const queue: Array<{ id: string; depth: number }> = [{ id: startId, depth: 0 }];

    const enqueue = (nextId: string, depth: number, edgeKind: string, fromId: string) => {
      if (visited.has(nextId)) return;
      visited.set(nextId, { depth, via_edge_kind: edgeKind, from_id: fromId });
      if (depth < maxDepth) {
        queue.push({ id: nextId, depth });
      }
    };

    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      if (cur.depth >= maxDepth) continue;
      const nextDepth = cur.depth + 1;

      if (dir === "downstream" || dir === "both") {
        for (const e of outAdj.get(cur.id) ?? []) {
          enqueue(e.to_id, nextDepth, e.kind, cur.id);
        }
        for (const e of viaAdj.get(cur.id) ?? []) {
          enqueue(e.to_id, nextDepth, e.kind, cur.id);
        }
      }
      if (dir === "upstream" || dir === "both") {
        for (const e of inAdj.get(cur.id) ?? []) {
          enqueue(e.from_id, nextDepth, e.kind, cur.id);
        }
        for (const e of viaAdj.get(cur.id) ?? []) {
          enqueue(e.from_id, nextDepth, e.kind, cur.id);
        }
      }
    }

    const getEnt = this.db.prepare("SELECT kind, name, system_id, component_id FROM entities WHERE id = ?");
    const results: Array<{
      readonly entity_id: string;
      readonly depth: number;
      readonly via_edge_kind: string;
      readonly from_id: string;
      readonly entity_kind: string | null;
      readonly entity_name: string | null;
      readonly system_id: string | null;
      readonly component_id: string | null;
    }> = [];

    for (const [entityId, meta] of visited.entries()) {
      if (meta.depth === 0) continue;
      const ent = getEnt.get(entityId) as
        | { kind: string; name: string; system_id: string | null; component_id: string | null }
        | undefined;
      results.push({
        entity_id: entityId,
        depth: meta.depth,
        via_edge_kind: meta.via_edge_kind,
        from_id: meta.from_id,
        entity_kind: ent?.kind ?? null,
        entity_name: ent?.name ?? null,
        system_id: ent?.system_id ?? null,
        component_id: ent?.component_id ?? null,
      });
    }

    results.sort((a, b) => a.depth - b.depth || a.entity_id.localeCompare(b.entity_id));
    return results;
  }

  /**
   * Shortest-path O(V + E) BFS between two entity IDs.
   */
  findPath(
    fromId: string,
    toId: string,
    options?: { readonly maxDepth?: number; readonly bidirectional?: boolean },
  ): readonly string[] | null {
    if (fromId === toId) return [fromId];
    const maxDepth = Math.max(1, Math.min(options?.maxDepth ?? 8, 12));
    const bidir = options?.bidirectional === true;

    const allEdges = this.getAllEdges();
    const adj = new Map<string, string[]>();
    const addAdj = (u: string, v: string) => {
      let list = adj.get(u);
      if (!list) {
        list = [];
        adj.set(u, list);
      }
      list.push(v);
    };
    for (const e of allEdges) {
      if (e.kind === "groups") continue;
      addAdj(e.from_id, e.to_id);
      if (bidir) addAdj(e.to_id, e.from_id);
    }

    const parent = new Map<string, string | null>([[fromId, null]]);
    const queue: Array<{ id: string; depth: number }> = [{ id: fromId, depth: 0 }];
    let head = 0;

    while (head < queue.length) {
      const cur = queue[head++]!;
      if (cur.depth >= maxDepth) continue;
      for (const nxt of adj.get(cur.id) ?? []) {
        if (parent.has(nxt)) continue;
        parent.set(nxt, cur.id);
        if (nxt === toId) {
          const pathOut: string[] = [];
          let curr: string | null | undefined = toId;
          while (curr) {
            pathOut.push(curr);
            curr = parent.get(curr);
          }
          pathOut.reverse();
          return pathOut;
        }
        queue.push({ id: nxt, depth: cur.depth + 1 });
      }
    }
    return null;
  }

  getCachedModel(): SpaceModel | undefined {
    return this.cachedModel;
  }

  getCodeSymbolStats(): { readonly symbols: number; readonly edges: number } {
    const sym = this.db.prepare("SELECT COUNT(*) AS n FROM code_symbols").get() as { n: number } | undefined;
    const edg = this.db.prepare("SELECT COUNT(*) AS n FROM code_edges").get() as { n: number } | undefined;
    return { symbols: sym?.n ?? 0, edges: edg?.n ?? 0 };
  }

  searchSymbols(
    query: string,
    filter?: { readonly repo_key?: string; readonly kind?: string; readonly file?: string; readonly limit?: number },
  ): StoredCodeSymbolRow[] {
    const limit = Math.max(1, Math.min(200, filter?.limit ?? 20));
    const trimmed = query.trim();
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter?.repo_key) {
      where.push("s.repo_key = ?");
      params.push(filter.repo_key);
    }
    if (filter?.kind) {
      where.push("s.kind = ?");
      params.push(filter.kind);
    }
    if (filter?.file) {
      where.push("s.file LIKE ?");
      params.push(`%${filter.file}%`);
    }

    if (!trimmed) {
      const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
      return this.db
        .prepare(`SELECT s.* FROM code_symbols s ${clause} ORDER BY s.exported DESC, s.name ASC LIMIT ?`)
        .all(...params, limit) as unknown as StoredCodeSymbolRow[];
    }

    // Try exact name match first, then FTS5 prefix search, then LIKE fallback
    const tokens = trimmed
      .split(/\s+/)
      .map((t) => t.replace(/["'()*^:]/g, ""))
      .filter(Boolean);
    if (tokens.length > 0) {
      const ftsQuery = tokens.map((t) => `"${t}"*`).join(" ");
      try {
        const clause = where.length > 0 ? `AND ${where.join(" AND ")}` : "";
        const rows = this.db
          .prepare(
            `SELECT s.* FROM fts_symbols f
             JOIN code_symbols s ON s.id = f.id
             WHERE fts_symbols MATCH ? ${clause}
             ORDER BY (CASE WHEN lower(s.name) = lower(?) THEN 0 ELSE 1 END), bm25(fts_symbols)
             LIMIT ?`,
          )
          .all(ftsQuery, ...params, trimmed, limit) as unknown as StoredCodeSymbolRow[];
        if (rows.length > 0) return rows;
      } catch {
        // Fall through to LIKE fallback
      }
    }

    const like = `%${trimmed}%`;
    const clause = where.length > 0 ? `AND ${where.join(" AND ")}` : "";
    return this.db
      .prepare(
        `SELECT s.* FROM code_symbols s
         WHERE (s.name LIKE ? OR s.symbol_id LIKE ? OR s.file LIKE ? OR COALESCE(s.signature, '') LIKE ?) ${clause}
         ORDER BY (CASE WHEN lower(s.name) = lower(?) THEN 0 ELSE 1 END), s.name ASC
         LIMIT ?`,
      )
      .all(like, like, like, like, ...params, trimmed, limit) as unknown as StoredCodeSymbolRow[];
  }

  getCodeSymbol(idOrSymbolId: string, repoKey?: string): StoredCodeSymbolRow | undefined {
    const exact = this.db
      .prepare("SELECT * FROM code_symbols WHERE id = ?")
      .get(idOrSymbolId) as StoredCodeSymbolRow | undefined;
    if (exact) return exact;

    if (repoKey) {
      const byRepo = this.db
        .prepare("SELECT * FROM code_symbols WHERE repo_key = ? AND (symbol_id = ? OR name = ?) LIMIT 1")
        .get(repoKey, idOrSymbolId, idOrSymbolId) as StoredCodeSymbolRow | undefined;
      if (byRepo) return byRepo;
    }

    return this.db
      .prepare(
        "SELECT * FROM code_symbols WHERE symbol_id = ? OR lower(name) = lower(?) ORDER BY exported DESC LIMIT 1",
      )
      .get(idOrSymbolId, idOrSymbolId) as StoredCodeSymbolRow | undefined;
  }

  getCodeSymbolEdges(
    repoKey: string,
    symbolId: string,
    limit = 30,
  ): {
    readonly callers: readonly (StoredCodeEdgeRow & { readonly caller_name?: string | null; readonly caller_kind?: string | null; readonly caller_signature?: string | null })[];
    readonly callees: readonly (StoredCodeEdgeRow & { readonly target_name?: string | null; readonly target_kind?: string | null; readonly target_file?: string | null; readonly target_line?: number | null; readonly target_signature?: string | null })[];
  } {
    const callers = this.db
      .prepare(
        `SELECT e.*, s.name AS caller_name, s.kind AS caller_kind, s.signature AS caller_signature
         FROM code_edges e
         LEFT JOIN code_symbols s ON s.repo_key = e.repo_key AND s.symbol_id = e.from_symbol
         WHERE e.repo_key = ? AND e.to_symbol = ?
         ORDER BY e.file ASC, e.line ASC
         LIMIT ?`,
      )
      .all(repoKey, symbolId, limit) as unknown as Array<
        StoredCodeEdgeRow & { readonly caller_name?: string | null; readonly caller_kind?: string | null; readonly caller_signature?: string | null }
      >;

    const callees = this.db
      .prepare(
        `SELECT e.*, s.name AS target_name, s.kind AS target_kind, s.file AS target_file, s.start_line AS target_line, s.signature AS target_signature
         FROM code_edges e
         LEFT JOIN code_symbols s ON s.repo_key = e.repo_key AND s.symbol_id = e.to_symbol
         WHERE e.repo_key = ? AND e.from_symbol = ?
         ORDER BY e.line ASC
         LIMIT ?`,
      )
      .all(repoKey, symbolId, limit) as unknown as Array<
        StoredCodeEdgeRow & {
          readonly target_name?: string | null;
          readonly target_kind?: string | null;
          readonly target_file?: string | null;
          readonly target_line?: number | null;
          readonly target_signature?: string | null;
        }
      >;

    return { callers, callees };
  }

  getCachedGapLedger(): GapLedger | undefined {
    return this.cachedGapLedger;
  }
}

export function openSpaceStore(spaceDir: string, options?: { readonly sync?: boolean; readonly readOnly?: boolean }): SpaceStore {
  const store = new SpaceStore(spaceDir, options);
  if (!options?.readOnly && options?.sync !== false) {
    store.sync();
  }
  return store;
}
