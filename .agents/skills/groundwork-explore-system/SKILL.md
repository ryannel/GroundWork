---
name: groundwork-explore-system
description: Answers questions about systems, data lifecycle, dependencies, blast radius, and UI flows across a modeled GroundWork workspace and its linked repositories. Use when someone asks how a named workspace, domain, system, or feature works, where data is stored or retained, what calls or depends on a service, or which screens use an endpoint — even if they don't mention GroundWork. Not for scanning, editing, or fixing workspace models.
---

# GroundWork Explore System

Help the user get an accurate, well-grounded answer to a question about a modeled organization or workspace (such as Commercial Digital or Acme Org). Use the GroundWork model to orient and traverse systems, check how up to date the extract is, and combine the model with targeted reads of the linked source repositories when code-level detail is needed.

## Freshness and speed trade-off

A GroundWork extract can lag behind the linked git repositories, or a component's handlers may be only partially modeled. Check whether the relevant repositories and model are fresh before relying on them:

```bash
groundwork workspace status <ws> [--fetch] [--repo <key>] --json
groundwork map gaps --workspace <ws> [--component <id>] [--axis freshness] --json
```

If the relevant data is stale or incomplete, talk to the user about the speed-versus-accuracy trade-off before doing heavy work: they may prefer a fast answer from the current model as-is, or they may want you to pull the latest code, re-scan the relevant repos, and verify details in source. Get approval before pulling git changes or running `workspace refresh`:

```bash
groundwork workspace refresh <ws> [--fetch] [--pull] [--sync] [--repo <key>] --json
```

## How GroundWork is structured

Run GroundWork commands from the GroundWork repository root with `npx tsx packages/cli/src/index.ts <command>` (or `groundwork <command>` when linked on `PATH`).

Conversation names such as "Commercial Digital" map to workspace IDs such as `commercial-digital`. Discover registered workspaces and their root directories with:

```bash
groundwork workspace list --json
```

Inside a workspace directory:

- `workspace.yaml` (or `space.yaml`) maps each `<REPO_KEY>` under `repos:` to a local checkout path relative to the workspace directory.
- `systems/<system>/components/<component>/` holds modeled YAML (`component.yaml`, `contracts.yaml`, `handlers/`, `stores/`, `topics/`, `screens.yaml`, `orientation.yaml`). Citations use `<REPO_KEY>:<path>#L<line>`, and components carry `home: <REPO_KEY>`.
- `evidence/<repo>/` holds deterministic scanner output (`repository.json`, `inventory.json`, `cite-anchors.json`, `structure.json`, `call-graph.json`), and `.groundwork/index.db` is the SQLite FTS5/graph index queried by `map` commands.

## Querying the model

Pass `--workspace <id>` to all `map` commands:

```bash
groundwork map find "<query>" --workspace <ws> [--kind <k>] [--system <id>] [--component <id>] [--limit <n>] [--json]
groundwork map show <entity-id> --workspace <ws>
groundwork map context <entity-id> --workspace <ws> [--focus all|behavior|contracts|data|gaps|ui] [--budget 4000] [--json]
groundwork map calls <entity-id> --workspace <ws> [--json]
groundwork map callers <entity-id> --workspace <ws> [--json]
groundwork map impact <entity-id> --workspace <ws> [--direction upstream|downstream|both] [--depth 4] [--json]
groundwork map trace <from-id> [--to <to-id>] [--depth 6] --workspace <ws> [--json]
groundwork map gaps --workspace <ws> [--component <id>] [--blocking] [--json]
groundwork map sql --schema --workspace <ws>
groundwork map sql "<read-only-sql>" --workspace <ws> [--limit 200] [--json]
```

Useful quirks of these commands:

- `map find` runs FTS5 over entity IDs, names, summaries, and surface keys (`--kind` accepts `domain`, `system`, `component`, `endpoint`, `record`, `store`, `topic`, `message`, `job`, `handler`, `procedure`, `screen`, `screen_blueprint`, `external`, `flow`). It requires a non-empty query string and does not search full source code or every YAML field—a concept like `"pii"` can return zero hits even when retention or anonymization jobs exist.
- `map context <entity-id>` prints a readable token-budgeted summary by default (orientation, outgoing/incoming edges, steps, related entities, and gaps), or structured JSON with `--json`. If the output says `TRUNCATED`, increase `--budget` or narrow `--focus`.
- `map show <component-id>` returns the full modeled component (including `component.home` and all modeled contracts, jobs, handlers, stores, and orientation) when you want to see everything on a component without guessing a search term.
- `map calls` and `map callers` show direct cross-component dependencies (and accept `system:<slug>` IDs to aggregate across a whole system) so you can follow data into downstream systems and stores, not just the first service you find.
- `map sql` runs a single read-only SQL query directly against `.groundwork/index.db` (`SELECT`, `WITH`, `EXPLAIN`, or schema `PRAGMA`). Run `map sql --schema --workspace <ws>` first to inspect table and column names. Keep two graph conventions in mind when querying `edges`:
  - `consume` edges run **from the topic to the consuming component** (`from_id = 'topic:...'`, `to_id = 'service:...'`), so finding what a component subscribes to checks `to_id = <component_id> AND kind = 'consume'`.
  - `from_system_id` and `to_system_id` are `NULL` for `external:` entities and other non-system nodes, so do not assume `to_system_id != from_system_id` catches external calls without `COALESCE` or `IS NULL`.

## What a good answer looks like

- Lead with the direct answer in the user's terms.
- Cite exact GroundWork entity IDs (`service:...`, `job:...`, `store:...`, `endpoint:...`) and verified source locations (`repo:path:line`) where code was inspected.
- Be clear about how fresh the extract is, what came from the model versus source code, and what is runtime-configured, unmodeled, or missing a local checkout—including any relevant `map gaps`.

## Boundaries

Get approval before pulling git updates or running `workspace refresh`. Do not edit workspace YAML or linked repositories unless the user asks for changes.
