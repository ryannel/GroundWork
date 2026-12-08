---
name: groundwork-workspace-setup
description: Bootstrap a new GroundWork workspace, register systems and repositories, run the initial deterministic scan, and verify the workspace passes validation.
---

# GroundWork Workspace Setup

Use this skill when onboarding a new repository or multi-repo workspace into GroundWork.

## Connecting an Existing Workspace Repo

When the user asks to create, add, or connect a workspace from an existing GroundWork workspace repository (e.g., `owner/repo`, a GitHub URL, or a local workspace path):

```bash
groundwork workspace add <owner/repo | git-url | local-dir> [--name <dir>] [--branch <branch>] [--json]
```

This clones the repo into `workspaces/<workspace-id>/` (which is gitignored in GroundWork) — or registers a pointer for a local path — validates `workspace.yaml`, warms `.groundwork/index.db`, syncs GroundWork skills into `.agents/skills/` with agent symlinks (`.claude/skills`, `.github/skills`, `.gemini/skills`, `.agent/skills`), and makes the workspace immediately available in the UI (`groundwork serve`) and CLI (`groundwork map ...`). Verify with:

```bash
groundwork workspace list
groundwork workspace check <ws>
```

## Bootstrapping a Brand-New Workspace

1. **Initialize the workspace** (or confirm an existing `workspace.yaml` / `space.yaml`):
   ```bash
   groundwork workspace init <space-dir> --name "<Space Name>"
   ```
   This creates `workspace.yaml`, `systems/`, `externals/`, `flows/`, `plans/`, `evidence/`, `.groundwork/`, and syncs the GroundWork skills into `.agents/skills/` with symlinks for Claude Code (`.claude/skills`), GitHub Copilot (`.github/skills`), Gemini CLI (`.gemini/skills`), and Antigravity (`.agent/skills`).

2. **Register repositories** in `workspace.yaml` under `repos:`:
   - Prefer relative or clean local paths in `repos:` with explicit `path` and optional `remote` / `default_branch`.
   - Never copy source code into the workspace; only scan metadata goes into `evidence/<repo>/`.

3. **Run the initial deterministic scan**:
   ```bash
   groundwork scan <repo-path> --out <space-dir>/evidence/<repo-key>
   ```
   Or refresh all configured repositories in a workspace at once:
   ```bash
   groundwork workspace refresh <ws>
   ```
   This populates `evidence/<repo>/{repository.json,inventory.json,cite-anchors.json,structure.json,call-graph.json}` and updates `.groundwork/index.db`.

4. **Scaffold systems and components** from scanned package roots:
   - Run `groundwork sync --all --workspace <ws>` (or `groundwork workspace check <ws> --json`) to discover unmapped package roots and surfaces.
   - Author `systems/<sys>/system.yaml` and `systems/<sys>/components/<comp>/component.yaml` for each service, app, or module.

5. **Verify the workspace reaches 0 blocking gates**:
   ```bash
   groundwork workspace check <ws>
   groundwork map gaps --workspace <ws> --blocking
   ```
   A mapping pass is **not complete** after `sync --write` or `handlers scaffold --write` alone: scaffolded handlers with `steps: []` fail the blocking `empty_handler_logic` gate (even when `depth: module-boundary`). Hand off to `groundwork-orient-component` (for orientation) and `groundwork-map-close-gaps` (for populating handler `steps:`, wiring connections, and clearing all Tier 1 / Tier 2 / Tier 3 blocking gates to 0).

## Rules

- **Never register, scan, or map archived repositories.** Archived repositories are not live and must not be part of `workspace.yaml`, `evidence/`, or the service map. Remove any repo that becomes archived on GitHub.
- Do not hand-edit anything inside `evidence/` or `.groundwork/index.db` — both are derived artifacts.
- Keep `component.yaml` concise and explicit (`does`, `invariants`, `kind`, `language`, `framework`, `triage`).
- Stop and confirm with the user before registering external repositories outside the expected root.
