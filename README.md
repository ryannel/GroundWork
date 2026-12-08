# Groundwork

**[Website](https://ryannel.github.io/GroundWork/)** · **[Live Demo](https://ryannel.github.io/GroundWork/demo/)**

**Groundwork** is a local-first framework for building software at scale with AI agents and humans working together.

Scan large collections of existing codebases to map their systems, contracts, data schemas, and relationships — or start greenfield — then use an interactive web UI to explore the architecture, vet AI-generated change plans, steer decisions, and execute them into production.

## How It Works

1. **Scan & Map** — Pin Git commits and scan repositories (Go, Python, TypeScript, Rust, OpenAPI, AsyncAPI, SQL DDL) into a canonical, code-cited System Map with mechanical completeness tracking across coverage, freshness, and depth.
2. **Explore** — Navigate interactive system maps, service/module/database/queue views, 3-pane API references, ER diagrams, and cross-system flows.
3. **Plan (4 Pillars)** — Author and review structured plans for brownfield changes or greenfield additions across **Architecture** (diffs & walkable flows), **Design** (sandboxed prototypes with Architecture X-Ray), **Execution** (dependency DAGs), and **Proof** (Given/When/Then verification).
4. **Vet & Ship** — Humans inspect blast radius, leave file-backed review annotations for agents, sign off on maturity gates, and reconcile landed changes against fresh scans.

Execution timelines summarize recognized LINQ chains and let you expand the captured expression. C# scans can link supported Entity Framework queries to a table when the typed `DbSet` has an unambiguous snapshot mapping. Older captures may omit the final call's arguments.

## Quick Start

```bash
npm run init
npm run serve
```

`npm run init` (or `npm run groundwork -- init` after install) bootstraps the repository in one idempotent command:
- installs npm workspace dependencies (`--skip-install` to skip),
- syncs bundled GroundWork skills into `.agents/skills/` and links them for **Claude Code** (`.claude/skills`), **GitHub Copilot** (`.github/skills`), **Google Gemini CLI** (`.gemini/skills`), and **Google Antigravity** (`.agent/skills`) — **OpenAI Codex** reads `.agents/skills` natively,
- builds the `@groundwork/ui` bundle (`--skip-build` to skip), and
- lists discovered workspaces with next steps.

Then open **http://localhost:3456** (plain `http://`) to explore the bundled **Acme Studios** enterprise workspace (`examples/acme-studios`, with 7 domains, 12 systems, and a full 4-pillar plan).

### Connect an Existing Workspace Repo

To add a shared GroundWork workspace hosted in GitHub (or locally on disk):

```bash
npm run groundwork -- workspace add owner/repo
# or a full Git URL / local path:
npm run groundwork -- workspace add https://github.com/owner/repo
```

This clones the workspace into `workspaces/<id>/` (or registers a local directory with a pointer in `workspaces/`), validates `workspace.yaml`, builds the local SQLite index, syncs skills + agent symlinks, and makes it immediately browsable in the UI and queryable via `groundwork map`.

Everything under `workspaces/` except `.gitkeep` is local and ignored by GroundWork's Git repository. Pushing GroundWork does not share your workspace registrations, and pulling GroundWork leaves them in place. A fresh clone includes only the bundled Acme Studios example; a workspace that is itself a Git repository is managed and shared separately.

### CLI Help & Built-in Guides

Every command includes man-page-style help with concepts and examples:

```bash
npm run groundwork -- help
npm run groundwork -- help concepts
npm run groundwork -- help workflow
npm run groundwork -- help workspace
npm run groundwork -- map --help
```

For hot-reloading UI development alongside the local API server:

```bash
npm run dev
```

## Monorepo Layout

| Package / Path | Purpose |
| --- | --- |
| `packages/schema` | Canonical TypeScript types, Draft 2020-12 JSON Schemas, and Ajv validators (`schema_version: 1`) for Spaces, Systems, Components, Contracts, Handlers, Stores, Topics, Evidence, Orientation, and 4-Pillar Plans. |
| `packages/scanner` | Two-stage repository scanner: pins Git commits & `.gitmodules`, detects Go / Python / TypeScript / Rust Cargo roots, extracts declarative & heuristic surfaces, cross-checks specs vs. code, and generates citation anchors. |
| `packages/core` | Incremental file-cached space loader, derived `SpaceIndex`, 3-axis completeness engine, orientation synthesis, copy-on-write plan overlay engine, cross-pillar maturity gates, and atomic ID rename (`moveId`). |
| `packages/cli` | `groundwork` CLI (`workspace`, `scan`, `map`, `plan`, `id`, `serve`) and local HTTP/SSE server powering the UI, sandboxed `/api/prototype` with Architecture X-Ray, and `/api/reviews`. |
| `packages/ui` | React 19 + Vite 6 + TypeScript web app: Workspace Library, Interactive System Map (`elkjs`), 4-Pillar Plan Studio, Service/Database/Queue views, ER diagrams, and Light/Dark/System themes. |
| `examples/` | Bundled validated enterprise showcase workspace (`acme-studios`). |
| `docs/architecture.md` | Full architecture and schema specification. |

## Useful Commands

```bash
# Typecheck and run all unit & performance tests
npm run typecheck
npm test

# Scan a repository into evidence artifacts
npm run groundwork -- scan /path/to/repo --out <space>/evidence/<repo-name>

# Inspect workspaces, completeness, and plans
npm run groundwork -- workspace list
npm run groundwork -- map completeness --workspace workspace:acme-studios
npm run groundwork -- plan check mixed-cart-split-fulfillment --workspace workspace:acme-studios --gate ready
```
