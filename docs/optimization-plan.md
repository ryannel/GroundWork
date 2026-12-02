# Groundwork — Data-Structure Optimization & Non-Plan Skills Plan

> **Scope:** Core Data Model, Evidence-to-Model Binding, Unified `GapLedger`, Derived SQLite + FTS5 Read Store, Sliced UI API + Targeted SSE, AI-Native Query Primitives, and the 6 Non-Plan Agent Skills. *(Plans, `plans/`, `plan-*`, and planning skills are intentionally excluded for a separate effort.)*

---

## 1. Architectural Shift: Separate Authored Source from Derived Query Store

Keep human-readable, Git-tracked YAML (`workspace.yaml`, `domains.yaml`, `systems/**`, `externals/**`, `unassigned/**`, `flows/**`) and `evidence/<repo>/*.json` (`repository.json`, `inventory.json`, `structure.json`, `cite-anchors.json`, `call-graph.json`, and `screens.json` UI screen blueprints) as the **sole source of truth**. Introduce a **100% disposable, content-hash-synced SQLite + FTS5 derived read store** (`<spaceDir>/.groundwork/index.db`) using Node 24+ built-in `node:sqlite` (`DatabaseSync`, WAL mode, FTS5 + `bm25()`, zero native deps).

---

## 2. Phase 1 — Schema, Canonical `SurfaceKey`, Normalized `StepGraph`, Unified `GapLedger`, & YAML Hygiene

### 2.1 Canonical `SurfaceKey` (`@groundwork/schema` + `@groundwork/scanner` + `@groundwork/core`)
- Add `packages/schema/src/surface-key.ts` with a single `canonicalizePath()` and `computeSurfaceKey()` across all 7 facets + module surfaces:
  - `route:<METHOD>:<canonical_path>` (+ version-agnostic match key)
  - `ws:<canonical_path|unscoped>`
  - `table:<norm_table>`
  - `topic:<canonical_channel>` / `subscription:<canonical_channel>`
  - `job:<norm_name>` / `screen:<canonical_path>`
  - `outbound:http:<METHOD>:<canonical_path>` / `outbound:client:<kind>:<target>` / `outbound:ws:<path>` / `outbound:dynamic:<extractor>`
  - `module_export:<pkg>::<name>` / `module_dep:<from>-><to>`
- Emit `surface_key` and `resolution` (`concrete | unscoped | dynamic`) on `SurfaceRecord` in `@groundwork/scanner`, with deterministic backfill for legacy `inventory.json` files.
- Bind `evidence/<repo>/screens.json` (`ScreenBlueprintEvidence`) via the same canonical `SurfaceKey` (`screen:<canonical_path>` for routes & `nav_links`, `outbound:http:<METHOD>:<canonical_path>` for `api_calls`) so scanned UI wireframes, child components, navigation edges, and screen-to-API calls join O(1) with `screens.yaml`, `contracts.yaml`, and `handlers/`.
- Add `packages/core/src/binding.ts` computing a single memoized `ComponentBindingTable` (`bound | triaged | deferred | unaccounted`), replacing duplicated matching/triage loops in `completeness.ts`, `index-builder.ts`, `handlers-brief.ts`, and `sync-evidence.ts`.

### 2.2 Flattened `StepGraph` (`packages/core/src/step-graph.ts`)
- Keep nested `handlers.yaml` / `handlers/*.yaml` readable on disk, flatten once on load into `NormalizedStep` (`id`, `owner_id`, `parent_id`, `branch_role`, `control`, `effect`, `cites`).
- Fixes `dispatch.cases[].run` reachability, replaces dead `record:` prefix checks with `schema:` store lookup, validates "at most one effect/control", and removes all duplicate `walkSteps`/`collectStepIds` copies.

### 2.3 Unified `GapLedger`, Provenance & Freshness (`packages/schema/src/gap-ledger.ts`, `packages/core/src/cites.ts`)
- Unify `SpaceModel.problems`, `SpaceIndex.gaps`, `SpaceIndex.problems`, `SpaceCompletenessReport` gaps, `orientation.problems`, and citation rot into one typed `GapLedger`:
  - `GapEntry`: `{ id, code, axis, severity, blocking, message, subject, location?, remediation, meta? }`
  - `GapAxis`: `"integrity" | "coverage" | "depth" | "freshness" | "orientation" | "scanner"`
- Wire `checkCiteAnchors()` (`packages/scanner/src/cite-anchors.ts`) before overwriting `cite-anchors.json` during `refreshWorkspaceRepos()`, emitting `cite_moved` (autofixable via `groundwork cites reanchor --write`), `cite_changed`, and `cite_missing_file`.
- Attach derived `provenance` (`authored | scanned | observed | spec | vendor_doc`) and `freshness` (`fresh | moved | stale | unverified`) to indexed entities and derived edges.

### 2.4 Human YAML Hygiene
- Stop auto-stamping redundant `surface:` strings when natural domain fields (`method`+`path`, `route`, `table`, `channel`) already match.
- Make `SchemaField.id` optional (default from `name`), `HandlerStep.from`/`to` optional when `read`/`write` uses canonical `schema:<store>/<record>`, default `InterfaceDef.known_from` by location, and fix `sync-evidence.ts` writing `notes` → `note`.
- Tighten `model-schemas.ts` validation where fields were underspecified.

---

## 3. Phase 2 — Derived SQLite + FTS5 Store (`.groundwork/index.db`)

- Implemented in `packages/core/src/store/` using `node:sqlite` (`DatabaseSync`) with `WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 3000`.
- **Tables:** `schema_meta`, `file_hashes` (including `evidence_screens` for `evidence/<repo>/screens.json`), `entities`, `edges`, `steps`, `surfaces`, `surface_bindings`, `screen_blueprints` (route, framework, rendering, title, block/nav/api/component counts + JSON payload for lazy hydration), `gaps`, `citations`, `glossary`, `component_metrics`, and `fts_entities` (`FTS5` with `unicode61 tokenchars ':-_/.'` + BM25 column weights, also indexing screen titles, block labels, and UI child component names).
- **Content-hash incremental sync:** Fast `(mtime_ms, size_bytes)` stat check → `sha256` verification → 4-tier scoped invalidation inside a single transaction (Tier 3 handles `screens.json` independently per `repo_key` without touching other repos or full space).
- **100% disposable:** Missing, corrupt, or schema-mismatched DB rebuilds atomically via temp file + rename.

---

## 4. Phase 3 — Sliced UI HTTP API & Targeted SSE (`@groundwork/cli` + `@groundwork/ui`)

- Replace monolithic `/api/space` reliance with fast SQLite-backed slice endpoints (keeping `/api/space` backward-compatible during migration if needed):
  - `GET /api/workspaces` (fast SQL counts, no `loadSpace()`)
  - `GET /api/graph` (lightweight node stubs, edges, `nav_counts` — zero handlers/steps/raw surfaces)
  - `GET /api/entity/:id?view=summary|full` (on-demand Inspector/Detail hydration; store tables strictly scoped via `surface_bindings`)
  - `GET /api/edge?from=&to=&kind=`
  - `GET /api/component/:id/code` (lazy Codebase Guide tab)
  - `GET /api/component/:id/screens` (lazy UI screen blueprints, wireframe blocks, nav links, and child components from `screen_blueprints` — keeping `/api/graph` tiny for UI apps)
  - `GET /api/gaps` (server-side filter/sort/pagination)
  - `GET /api/search?q=` (server-side FTS5 for `CommandPalette`)
  - `GET /api/flows` & `GET /api/resolve/:id`
- **Targeted SSE (`space.delta` / `space.reset`):** Watch resolved external pointer workspace paths (ignoring `.groundwork/` and `.git/`) and emit `{ changed_slices, entity_ids, system_ids, nav_counts }` so local edits don't trigger full-space reloads or ELK relayouts.

---

## 5. Phase 4 — AI-Native Query & Discovery Primitives (`@groundwork/core` + `@groundwork/cli`)

Pure query functions backed by `.groundwork/index.db` (<15ms warm), exposed via CLI `--json` (and ready for MCP):
1. `groundwork map find "<query>" [--kind ...] [--system ...] [--limit N] [--json]` — BM25 FTS5 + glossary expansion + exact ID/route boosting.
2. `groundwork map impact <id> [--depth N] [--direction both|upstream|downstream] [--json]` — recursive CTE blast radius with affected systems/teams/flows + inline `trust_warnings`.
3. `groundwork map trace <from> <to> [--max-hops N] [--max-paths N] [--json]` — bounded shortest paths hydrated with `handler#step`, `say`, and code `cites`.
4. `groundwork map context <id> [--depth 1] [--budget 2000] [--focus overview|api|logic|data|ui|code|gaps] [--json]` — token-budgeted Entity Dossier (including `--focus ui` for screen routes, wireframe blocks, child UI components, nav links, and screen-to-API calls from `screens.json`) with explicit `omitted` drill-down commands.
5. `groundwork map gaps [--axis ...] [--severity ...] [--kind ...] [--component ...] [--system ...] [--limit N] [--json]` — filtered, remediation-annotated `GapLedger`.
6. `groundwork cites reanchor --workspace <ws> [--write] [--json]` — deterministic line-range autofix for `cite_moved` anchors.
7. Auto-detect workspace from `process.cwd()` (walking up to `workspace.yaml`/`project.yaml`) when `--workspace` is omitted.

---

## 6. Phase 5 — Non-Plan Agent Skills Suite & Distribution

Retire `groundwork-map-codebase` and ship **6 non-overlapping skills** under `skills/` with `skills/manifest.json`:
1. `groundwork-workspace-setup` — workspace init, repo onboarding, Level 1–2 closure.
2. `groundwork-refresh-sync` — repo status/pull, rescan + citation rot diff, auto-reanchor `moved` cites, deterministic `sync`.
3. `groundwork-map-close-gaps` — 7-facet closure, handlers/procedures, promoting `observed_edges`, resolving `unowned_resource`/`unresolved_call`/`scanner_gap`.
4. `groundwork-orient-component` — parallel single-component `orientation.yaml` + clean `does`/`invariants` authoring.
5. `groundwork-explore-system` — strictly read-only Q&A, architecture discovery, impact/trace analysis, citing code + explicit `GapLedger` blind spots.
6. `groundwork-curate-flows` — cross-system `flows/*.yaml`, `system.yaml` `connections[].backs`, `language.yaml`, and atomic `id move`.

**Distribution & Parity:**
- `groundwork workspace init` runs `git init`, copies skills into `.agents/skills/` (plus optional `--targets`), and writes `.groundwork/skills-lock.json`.
- `groundwork skills sync [--check] [--force]` updates unmodified skills without clobbering local edits; `workspace check` warns on outdated skills.
- Vitest CI parity guard (`packages/cli/test/skills-parity.test.ts`) verifies every `groundwork <cmd>` in every `SKILL.md` exists in the CLI.
