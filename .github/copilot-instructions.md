# GroundWork Agent Instructions

## Connecting an Existing Workspace Repository

When a user asks to create, add, clone, or connect a workspace from a repository (for example, `owner/repo`, `https://github.com/owner/repo`, or a local workspace path), run:

```bash
npm run groundwork -- workspace add <owner/repo | git-url | local-dir>
```

This clones the repository into `workspaces/<workspace-id>/` (which is gitignored in GroundWork) — or writes a pointer in `workspaces/<id>.yaml` for a local directory — validates `workspace.yaml`, warms `.groundwork/index.db`, and makes the workspace immediately available to `npm run serve` and all `groundwork map ...` commands.

## Useful Commands

- List workspaces: `npm run groundwork -- workspace list`
- Validate workspace: `npm run groundwork -- workspace check <ws>`
- Query the architecture map: `npm run groundwork -- map find <query> --workspace <ws>`
- Refresh scans for configured repos: `npm run groundwork -- workspace refresh <ws>`
- Launch the local UI: `npm run serve`
