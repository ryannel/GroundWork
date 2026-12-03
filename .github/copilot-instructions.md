# GroundWork Agent Instructions

See `AGENTS.md` for full workspace setup and CLI conventions.

## Connecting an Existing Workspace Repository

After `npm install`, when a user asks to create, add, clone, or connect a workspace from an existing GroundWork workspace repository (a repo containing `workspace.yaml`, e.g., `owner/repo`, `https://github.com/owner/repo`, or a local workspace path), run:

```bash
npm run groundwork -- workspace add <owner/repo | git-url | local-dir> [--name <dir-slug>] [--branch <branch>]
```

This clones the repository into `workspaces/<slug>/` (gitignored in GroundWork) — or writes a pointer in `workspaces/<slug>.yaml` for a local directory — validates `workspace.yaml` (preserving its `id` and display `name`), warms `.groundwork/index.db`, syncs skills, and makes the workspace immediately available to `npm run serve` and all `groundwork map ...` commands.

- Do not run `workspace init` over an existing workspace repo; `workspace init` is only for bootstrapping a brand-new workspace from scratch.
- `--name <dir-slug>` on `workspace add` only sets the local folder/pointer slug under `workspaces/`; do not overwrite `workspace.yaml` unless explicitly asked.
- Verify with `npm run groundwork -- workspace list` and `npm run groundwork -- workspace check <ws>`.

## Useful Commands

- List workspaces: `npm run groundwork -- workspace list`
- Validate workspace: `npm run groundwork -- workspace check <ws>`
- Search the architecture map: `npm run groundwork -- map find <query> --workspace <ws>`
- Get entity context (edges, orientation, steps, gaps): `npm run groundwork -- map context <id> --workspace <ws>`
- Trace dependencies: `npm run groundwork -- map calls <id> --workspace <ws>` / `map callers <id>` / `map trace <from> --to <to>`
- Query `.groundwork/index.db` directly (read-only SQL): `npm run groundwork -- map sql --schema --workspace <ws>` and `npm run groundwork -- map sql "<SELECT ...>" --workspace <ws>`
- Refresh scans for configured repos: `npm run groundwork -- workspace refresh <ws>`
- Sync bundled skills & agent symlinks into `.agents/skills/` (`.claude/skills`, `.github/skills`, `.gemini/skills`, `.agent/skills`): `npm run groundwork -- skills sync .`
- Launch the local UI: `npm run serve`
