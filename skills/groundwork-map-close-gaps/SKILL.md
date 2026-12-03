---
name: groundwork-map-close-gaps
description: Systematically inspect and close blocking and warning gaps in GroundWork's unified GapLedger across coverage, behavior, integrity, freshness, orientation, and UI screens.
---

# GroundWork Map & Close Gaps

Use this skill to close information gaps surfaced by GroundWork's unified `GapLedger`.

## Workflow

1. **List blocking gaps by tier first**:
   ```bash
   groundwork workspace check <ws>
   groundwork map gaps --workspace <ws> --blocking --json
   ```
   GroundWork enforces **3 blocking tiers** — a scan/mapping pass is **incomplete** until all 3 reach **0 blocking gates**:
   - **Tier 1 (`scanner_error`)**: Impossible scanner output (`empty_table_schema`, `route_without_call_graph`, `zero_surface_repo`, `empty_screen_blueprint`, `skipped_large_source_file`). Fix the scanner and rescan — never attest away Tier 1.
   - **Tier 2 (`agent_populate`)**: Incomplete model population (`empty_handler_logic`, `unmodeled_connection`, `unmodeled_trigger`, `unmodeled_store_table`, `unmodeled_topic_message`). **Never stop after `handlers scaffold --write` with `status: scaffold` and `steps: []`** — even on `depth: module-boundary` components, `empty_handler_logic` blocks until concrete, evidence-grounded `steps:` are populated.
   - **Tier 3 (`red_flag_clearance`)**: Possible-but-rare architectural red flags (`isolated_component`, `dead_end_service`, `disconnected_erd`, `orphan_table`, `screen_without_api_or_nav`, `one_way_topic`, `unused_store`, `orphan_topic`). Wire real missing relationships/FKs first; only add a cited `red_flag_attestations` (`state: verified_exception`, with explicit `target:` for `orphan_table` and `screen_without_api_or_nav`) when the architecture is genuinely standalone or external.

2. **Work one component at a time**:
   ```bash
   groundwork map gaps --workspace <ws> --component <component-id> --json
   groundwork map context <component-id> --workspace <ws> --focus gaps --budget 3000
   ```
   For each gap, follow its `remediation` hint:
   - **Unaccounted route / table / topic / job / screen (`coverage`)**:
     - If it is real product behavior, add it to `contracts.yaml`, `stores.yaml`, `topics.yaml`, or `screens.yaml`.
     - If it is noise (healthcheck, generated asset, internal debug route), add a concise `triage:` rule in `component.yaml` with `surface: "<surface_key>"`, `disposition: "ignored" | "deferred"`, and `reason`.
   - **Unmodeled handler or incomplete step (`behavior`)**:
     - Read the cited source file directly, then author the handler in `handlers.yaml` with explicit `cite`, `triggers`, and `steps` (`read`, `write`, `call`, `publish`, `run`, `dispatch`, `branch`).
   - **Broken reference or duplicate step ID (`integrity`)**:
     - Fix the target ID in YAML (`store:`, `ep:`, `msg:`, `proc:`, `screen:`) so `StepGraph` and `SpaceIndex` resolve cleanly.
   - **Missing UI screen blueprint binding (`ui` / `screens`)**:
     - Check `map context <component-id> --workspace <ws> --focus ui` to inspect scanned `screens.json` blueprints and align `screens.yaml`.

3. **Verify zero blocking gaps**:
   ```bash
   groundwork workspace check <ws>
   groundwork map gaps --workspace <ws> --blocking
   ```

## Rules

- Always use canonical `SurfaceKey` patterns in `triage:` rules (e.g., `route:GET:/healthz`, `table:schema_migrations`).
- Never invent behavior; every handler step and contract must be backed by real source code and a valid `cite`.
- Keep commits/edits focused on the workspace YAML; never edit `evidence/` or `.groundwork/index.db`.
