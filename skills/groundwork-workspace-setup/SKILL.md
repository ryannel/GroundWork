---
name: groundwork-workspace-setup
description: Bootstrap a new GroundWork workspace, register systems and repositories, run the initial deterministic scan, and verify the workspace passes validation.
---

# GroundWork Workspace Setup

Use this skill when onboarding a new repository or multi-repo workspace into GroundWork.

## Workflow

1. **Initialize the workspace** (or confirm an existing `space.yaml`):
   ```bash
   groundwork workspace init <space-dir> --name "<Space Name>"
   ```
   This creates `space.yaml`, `systems/`, `externals/`, `flows/`, `evidence/`, `.groundwork/`, and syncs the GroundWork skills into `.agents/skills/`.

2. **Register repositories** in `space.yaml` (or via `groundwork workspace add-repo`):
   - Prefer relative or clean local paths in `repos:` with explicit `id`, `path`, and `default_branch`.
   - Never copy source code into the workspace; only scan metadata goes into `evidence/<repo>/`.

3. **Run the initial deterministic scan**:
   ```bash
   groundwork scan <space-dir>
   ```
   This populates `evidence/<repo>/{inventory.json,cite-anchors.json,screens.json}` and updates `.groundwork/index.db`.

4. **Scaffold systems and components** from scanned package roots:
   - Run `groundwork sync --all --workspace <ws>` (or `groundwork workspace check <ws> --json`) to discover unmapped package roots and surfaces.
   - Author `systems/<sys>/system.yaml` and `systems/<sys>/components/<comp>/component.yaml` for each service, app, or module.

5. **Verify the workspace**:
   ```bash
   groundwork workspace check <space-dir>
   groundwork map gaps <space-dir> --blocking
   ```
   Hand off to `groundwork-orient-component` (for orientation) and `groundwork-map-close-gaps` (for closing unaccounted surfaces and handlers).

## Rules

- Do not hand-edit anything inside `evidence/` or `.groundwork/index.db` — both are derived artifacts.
- Keep `component.yaml` concise and explicit (`does`, `invariants`, `kind`, `language`, `framework`, `triage`).
- Stop and confirm with the user before registering external repositories outside the expected root.
