---
name: groundwork-map-codebase
description: Maps, scans, or refreshes a repository in Groundwork using a deterministic-first pipeline (scan -> orient list -> parallel component orientation -> model all connections -> workspace check with 0 errors). Use when onboarding a new repo, scanning or re-scanning a repo, refreshing evidence after code changes, or filling missing codebase orientation across a multi-service or multi-crate workspace.
---

# Groundwork — Map, Scan & Orient Codebase

Follow a strict **deterministic-first** workflow. Never browse hundreds of files manually when `groundwork scan` and `groundwork orient brief` already extract the exact structure.

> **Hard Completion Rule:** A scan or mapping run is **NOT complete** until `npm run groundwork -- workspace check <ws> [--project <id>]` exits with code **0** (0 errors). Never stop after `groundwork scan` alone and never report completion while `unmodeled_connection` or any other errors remain. The only valid reason to pause before 0 errors is to ask the user for explicit approval on a rare `triage` exemption — and you must clearly state the workspace check is still failing until approved and re-verified.

## Workflow

### 1. Run deterministic scan (zero LLM)
> **Never scan or map archived repositories.** Archived repos are not live and must not be registered in `workspace.yaml`, scanned into `evidence/`, or modeled in the service map. `groundwork scan` and `workspace refresh` refuse/skip GitHub repos marked `archived`.

Scan each target repository to refresh `repository.json`, `inventory.json`, `cite-anchors.json`, and `structure.json`:
```bash
npm run groundwork -- scan <repo-path> --out <space-dir>/evidence/<repo-key>
```

### 2. Audit gaps & missing orientations
Run both commands to get exact, machine-verified work items:
```bash
npm run groundwork -- map completeness --workspace <ws> [--project <id>] --json
npm run groundwork -- orient list --workspace <ws> [--project <id>] --missing --json
```
- Claim any `unclaimed_repos` or `unclaimed_package_roots` into Systems (`system.yaml` + `component.yaml`) before orienting them.
- **Retire superseded `mapped: false` stubs:** Whenever a newly scanned repo/component corresponds to an existing `mapped: false` placeholder system (flagged by `unmapped_system_shadows_mapped` or matching an earlier consumer-observed stub), rewire all callers (`call:` steps, `depends_on`, and `flows/*.yaml`) from the stub `endpoint:<stub>/*` / `system:<stub>` to the real mapped `endpoint:<comp>/*` / `service:<comp>` / `system:<sys>`, then delete the stale `systems/<stub>/` directory.
- Skip `compact` tier components (≤ 5 source files and < 3 modules) — they do **not** need `orientation.yaml`; only ensure their `component.yaml` has a concrete 1-sentence `does`.

### 3. Orient `standard` and `deep` components (parallelizable)
For each component listed by `orient list --missing`:
- Spawn parallel workers (or process one by one) using the **`groundwork-orient-component`** skill.
- Each worker runs `groundwork orient brief <component-id> --workspace <ws> [--project <id>] --json`, reads the top 3–5 highest-LOC/entry source files, writes `<component-dir>/orientation.yaml`, and fixes any mechanical `does` in `component.yaml`.

### 4. Post-parallel coherence & plain-English pass
After all workers finish, review the generated `system.purpose`, `component.does`, `invariants`, `store.notes`, `topic.messages[].summary`, and `orientation.yaml` summaries side by side across the workspace:
- Write every `system.purpose` and `component.does` in **plain English for a first-time viewer** who has never opened the codebase. Never leave mechanical crate boilerplate (e.g. `Rust crate (...) — N engine deps`) or scraped SPDX/Copyright license headers in any description.
- Ensure `store.notes` explains what domain data the database/cache holds in plain English, and every `topic.messages[]` entry has a human-readable `name` and plain-English `summary` (never raw `message:...` IDs or `Subscribed channel ...` stubs).
- Ensure consistent domain terminology across sibling components (e.g., where `*-model` pure CPU crates end and GPU/runtime crates begin).
- Ensure traps are distinct, non-obvious, and cited — never generic advice.

### 5. Deterministic sync & closure (Zero-LLM first, then LLM enrichment)
Run the deterministic sync command first (zero LLM) to promote every scanned SQL table, published topic, route, WS channel, subscription, job, and screen into YAML and scaffold handlers with matched DB steps:
```bash
npm run groundwork -- sync --all --workspace <ws> [--project <id>] --write
npm run groundwork -- handlers list --workspace <ws> [--project <id>] --missing --json
```
- **Deterministic sync first:** `groundwork sync --all --write` deterministically (merge-only, never overwriting existing entries):
  1. Populates owned `stores/*.yaml` records + columns from scanned SQL/ORM DDL (`unmodeled_store_table`),
  2. Populates owned `topics/*.yaml` messages from scanned AsyncAPI/PubSub channels (`unmodeled_topic_message`),
  3. Promotes unmodeled scanned routes, WS channels, subscriptions, jobs, and screens into `contracts.yaml` / `screens.yaml` (`unmodeled_trigger`),
  4. Links `subscription.message` to canonical `message:<topic>/<id>` IDs (`unresolved_subscription_message`),
  5. Scaffolds missing `handlers/<group>.yaml` entries with `cite_base`/`cites` and matched DB `read`/`write` + HTTP `return` steps (`missing_handler`).
- **Targeted LLM enrichment:** Inspect the real handler/service source files to resolve remaining `unmodeled_connection` errors (wiring internal and external/3rd-party `call:` steps inside real trigger handlers, declaring external targets in `externals/`) and refine scaffolded steps with `publish:` steps, multi-table DB ops, and key business branches (`if`/`try`).
- **Audit `scanner_gap` dynamic outbound calls:** Check `map completeness --json` / Gaps for `scanner_gap` entries (files where outbound HTTP URLs are built dynamically via wrappers, DI config, or env vars). Inspect those cited files directly so real cross-service calls hidden behind dynamic URLs are still modeled as `call:` steps.
- **Fix scanner bugs at the root:** If a scan emits false-positive surfaces (e.g., from test/script directories, vendored bundles, or misattributed routes), fix the scanner/matcher rather than papering over it with `triage` exemptions.
- **7-Facet Hard Closure (`depth: full`):** Every `depth: full` runtime component must satisfy **all** closure gates: `unmodeled_trigger`, `missing_handler`, `unmodeled_store_table`, `unmodeled_topic_message`, `unresolved_subscription_message`, and `unmodeled_connection` (both internal and external HTTP/WS calls). Floating unreferenced `procedures` do **not** satisfy the gate.
- **Exemptions require user approval:** Only exempt a surface via `triage` in `component.yaml` (`dead_code`, `test_only`, or `operational` with a clear `reason`) for rare, well-justified edge cases — and **always ask the user for approval first**.
- Exposed endpoints with no known consumers are completely fine and never error.

### 6. Hard completion gate (must exit 0)
Loop on `workspace check` and resolve **every** error (`unmodeled_trigger`, `missing_handler`, `unmodeled_store_table`, `unmodeled_topic_message`, `unresolved_subscription_message`, `unmodeled_connection`, `unresolved_handler_trigger`, `duplicate_handler_id`, `duplicate_step_id`, broken `orientation.yaml` paths, schema violations) until it exits **0** with **0 errors**:
```bash
npm run groundwork -- workspace check <ws> [--project <id>]
npm run groundwork -- orient list --workspace <ws> [--project <id>]
npm run groundwork -- handlers list --workspace <ws> [--project <id>]
```
Do **not** report the scan/map as complete until `workspace check` passes with 0 errors.
