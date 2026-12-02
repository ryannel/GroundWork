---
name: groundwork-map-close-gaps
description: Systematically inspect and close blocking and warning gaps in GroundWork's unified GapLedger across coverage, behavior, integrity, freshness, orientation, and UI screens.
---

# GroundWork Map & Close Gaps

Use this skill to close information gaps surfaced by GroundWork's unified `GapLedger`.

## Workflow

1. **List blocking gaps first**:
   ```bash
   groundwork map gaps --workspace <ws> --blocking --json
   ```
   Prioritize in order: `integrity` -> `freshness` -> `coverage` -> `behavior` -> `orientation`.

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
