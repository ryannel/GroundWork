# GroundWork Agent Instructions

## First-Time Setup

After cloning GroundWork, bootstrap the repository (installs dependencies, syncs `.agents/skills/` + agent symlinks, and builds the UI):

```bash
npm run init
```

Once installed, you can also re-run `npm run groundwork -- init` (with `--skip-install` / `--skip-build` as needed).

## What a Workspace Is in GroundWork

A GroundWork **workspace** is a directory (typically its own Git repository) with a `workspace.yaml` at its root (`systems/`, `externals/`, `flows/`, `plans/`, `evidence/`, `.groundwork/`).

GroundWork discovers workspaces from:

- `workspaces/<slug>/` — cloned workspace repositories (gitignored by GroundWork)
- `workspaces/<slug>.yaml` — pointer files referencing a local workspace directory outside this repo (gitignored by GroundWork)
- `examples/*` — bundled example workspaces

Because `workspaces/*` is gitignored, workspace repos live cleanly inside `workspaces/` without dirtying the GroundWork repository.

## Adding / Connecting an Existing Workspace Repo

When a user asks to **create, add, clone, or connect a workspace using an existing workspace repository** (a repo that already contains `workspace.yaml`, e.g. `owner/repo`, `https://github.com/owner/repo`, or a local directory):

```bash
npm run groundwork -- workspace add <owner/repo | git-url | local-dir> [--name <dir-slug>] [--branch <branch>]
```

What this does automatically:

1. Clones the repo into `workspaces/<slug>/` (or writes a `workspaces/<slug>.yaml` pointer for a local path).
2. Validates `workspace.yaml` and preserves its `id` and display `name`.
3. Builds/warms `.groundwork/index.db` and syncs bundled GroundWork skills into the workspace.
4. Makes the workspace immediately available to `npm run serve` and all `groundwork map ...` commands.

Important rules:

- **Do not** run `workspace init` over an existing workspace repo, and **do not** manually `git clone` it outside `workspaces/` without registering it.
- `--name <dir-slug>` on `workspace add` only overrides the local folder/pointer slug under `workspaces/`; it does **not** overwrite `name:` in `workspace.yaml`. If the user specifies a name (e.g. "create a workspace called Commercial Digital using `volvo-cars/groundwork`"), pass `--name commercial-digital` if needed, keep the repo's `workspace.yaml` intact, and only edit `workspace.yaml` if the user explicitly asks to rename the workspace inside that repo.
- After adding, verify with:
  ```bash
  npm run groundwork -- workspace list
  npm run groundwork -- workspace check <workspace-id>
  ```
- Tell the user they can explore it in the UI with `npm run serve` (`http://localhost:3456`).

## Creating a Brand-New Workspace from Scratch

Only use `workspace init` when there is **no** existing GroundWork workspace repository yet (you are starting a new workspace to map source repos into):

```bash
npm run groundwork -- workspace init workspaces/<slug> --name "<Display Name>" [--id <id>] [--mode org|projects]
```

This scaffolds `workspace.yaml`, `systems/`, `externals/`, `flows/`, `plans/`, `evidence/`, registers the pointer in `workspaces/<slug>.yaml`, and syncs skills into `.agents/skills/`. From there, register source codebases under `repos:` in `workspace.yaml` and scan them (`npm run groundwork -- workspace refresh <ws>` or `npm run groundwork -- scan <repo-path> --out <ws-dir>/evidence/<repo-key>`).

## Scanning & Service Map Rules

- **Never scan or map archived repositories.** Archived repositories are not live and must not be registered in `workspace.yaml`, scanned into `evidence/`, or modeled in the service map. If a previously mapped repository is archived on GitHub, remove it from `workspace.yaml`, delete its `evidence/<repo-key>/` directory, and remove its components and exclusive stores/topics from the service map. The scanner (`scanRepository`), `workspace refresh`, and `project add` enforce this by checking GitHub's `archived` status and refusing/skipping archived repos.

## Agent Skills Layout

GroundWork follows the `.agents/skills/` standard as the canonical location for bundled skills, with relative symlinks for agent-specific discovery:

- `.agents/skills` — canonical directory (native for OpenAI Codex, GitHub Copilot, Gemini CLI)
- `.claude/skills` -> `../.agents/skills` (Claude Code)
- `.github/skills` -> `../.agents/skills` (GitHub Copilot)
- `.gemini/skills` -> `../.agents/skills` (Google Gemini CLI)
- `.agent/skills` -> `../.agents/skills` (Google Antigravity)

Running `npm run groundwork -- skills sync <dir>` (and automatically during `workspace add` and `workspace init`) syncs the skills into `.agents/skills/` and ensures all four symlinks exist without overwriting existing user-managed skill directories.

## Domain language

`GLOSSARY.md` holds this project's agreed terms. Use them in code, docs and conversation, never the words under `Avoid`, and fix any drift you find. An entry marked `Proposed:` isn't agreed yet. Add new terms there, marked `Proposed:`, and tell the user.

## Useful Commands

- List workspaces: `npm run groundwork -- workspace list`
- Validate workspace: `npm run groundwork -- workspace check <ws>`
- Search the architecture map: `npm run groundwork -- map find <query> --workspace <ws>`
- Get entity context (edges, orientation, steps, gaps): `npm run groundwork -- map context <id> --workspace <ws>`
- Trace dependencies: `npm run groundwork -- map calls <id> --workspace <ws>` / `map callers <id>` / `map trace <from> --to <to>`
- Query `.groundwork/index.db` directly (read-only SQL): `npm run groundwork -- map sql --schema --workspace <ws>` and `npm run groundwork -- map sql "<SELECT ...>" --workspace <ws>`
- Refresh scans for configured repos: `npm run groundwork -- workspace refresh <ws>`
- Sync bundled skills into `.agents/skills/`: `npm run groundwork -- skills sync .`
- Launch the local UI: `npm run serve`
