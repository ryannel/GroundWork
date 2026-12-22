export const TOP_LEVEL_COMMANDS = [
  "init",
  "serve",
  "mcp",
  "workspace",
  "project",
  "scan",
  "sync",
  "map",
  "orient",
  "handlers",
  "cites",
  "skills",
  "capability",
  "initiative",
  "plan",
  "design",
  "schema",
  "external",
  "id",
  "help",
] as const;

export type HelpTopic = (typeof TOP_LEVEL_COMMANDS)[number] | "concepts" | "workflow";

const OVERVIEW = `GROUNDWORK(1)                   GroundWork CLI                   GROUNDWORK(1)

NAME
    groundwork — local-first architecture map, evidence scanner, and 4-pillar
                 planning framework for humans and AI agents

SYNOPSIS
    groundwork <command> [subcommand] [arguments] [options]
    groundwork help [command | concepts | workflow]
    groundwork <command> --help

HOW GROUNDWORK WORKS
    GroundWork separates truth into three layers so humans and AI agents share
    one verified picture of a software system:

      1. Workspaces & Evidence  — Pin Git commits and scan repos into evidence/
      2. System Map & Depth     — Model systems, components, contracts, stores,
                                  handlers, and orientation in YAML + SQLite
      3. 4-Pillar Plans         — Propose and gate changes across Architecture,
                                  Design, Execution (DAG), and Proof (GWT)

    Everything is file-backed, Git-friendly, and browsable in the local Web UI.

GETTING STARTED
    init        Set up this repo: install dependencies, sync .agents/skills/
                and agent symlinks (Claude, Codex, Gemini/Antigravity, Copilot),
                and build the local Web UI.
    serve       Launch the interactive Web UI (default: http://localhost:3456).
    mcp         Start the stdio MCP server so AI coding agents can query the
                SQLite System Map directly (find, explore, impact, trace, sql).
    workspace   List, add (clone/connect), init, check, status, and refresh
                GroundWork workspaces.
    project     Register a new project inside a multi-project workspace.

SCANNING & MAPPING
    scan        Deterministically scan a source repository into evidence JSON.
    sync        Promote scanned evidence into component YAML (dry-run default).
    map         Query the SQLite System Map: find, show, calls, callers, impact,
                trace, context, gaps, completeness, and read-only sql.
    orient      Inspect and brief component orientation (start_here & zones).
    handlers    Inspect, brief, and scaffold handler behavior coverage.
    cites       Reanchor code citations after source lines move.

PLANNING & MAINTENANCE
    capability  List, validate, and inspect change readiness for v2 capabilities.
    initiative  List v2 initiatives and rolled-up capability status.
    plan        Create, check gates, diff, wave-schedule, export, lock, and land
                4-pillar change plans.
    design      Build a design brief for a plan's Design pillar.
    skills      Sync GroundWork skills into .agents/skills/ + agent symlinks.
    schema      Export JSON Schemas or generate Markdown schema documentation.
    id          Atomically rename canonical IDs across a workspace.

LEARN MORE
    groundwork help concepts    Core concepts: workspaces, evidence, map, plans
    groundwork help workflow    End-to-end onboarding & brownfield workflows
    groundwork help <command>   Detailed man page & examples for any command
    groundwork --version        Print CLI version
`;

const PAGES: Record<HelpTopic, string> = {
  help: OVERVIEW,

  concepts: `GROUNDWORK-CONCEPTS(7)          GroundWork Guide          GROUNDWORK-CONCEPTS(7)

CORE CONCEPTS

  1. WORKSPACE
     A workspace is a directory (usually its own Git repository) with a
     workspace.yaml at its root. GroundWork discovers workspaces from:
       • workspaces/<slug>/       Cloned workspace repos (gitignored here)
       • workspaces/<slug>.yaml   Pointers to local workspace dirs (gitignored)
       • examples/*               Bundled showcase workspaces (e.g. acme-studios)

     Use 'workspace add' to connect an EXISTING workspace repo.
     Use 'workspace init' only to bootstrap a BRAND-NEW workspace from scratch.

  2. EVIDENCE (DERIVED — NEVER HAND-EDIT)
     Running 'scan' or 'workspace refresh' pins a repo's Git commit and writes:
       evidence/<repo>/{repository,inventory,cite-anchors,structure,call-graph}.json
     These artifacts provide ground-truth routes, topics, tables, symbols, and
     line-anchored citations.

  3. SYSTEM MAP & SQLITE INDEX (.groundwork/index.db)
     Systems, components, contracts, stores, topics, handlers, and orientation
     live in readable YAML files under systems/, externals/, and flows/.
     GroundWork compiles them into .groundwork/index.db for fast queries via
     'groundwork map ...'.

  4. 3-AXIS COMPLETENESS & GAP LEDGER
     GroundWork mechanically tracks what is modeled vs. what exists in code:
       • Coverage    — Are all repos, packages, routes, and tables accounted for?
       • Freshness   — Have cited files or Git commits drifted since last scan?
       • Depth       — Do components have orientation, handlers, and contracts?
     Inspect gaps anytime with 'groundwork map gaps --class unexpected_scanner'.

  5. 4-PILLAR PLANS
     Change plans live under plans/<slug>/ and combine four gated pillars:
       • Architecture — Copy-on-write overlay diffs & walkable flows
       • Design       — Design system tokens, screens, and sandboxed prototypes
       • Execution    — Dependency DAG & parallel work-item waves
       • Proof        — Given/When/Then verification criteria

  6. AGENT SKILLS (.agents/skills/)
     GroundWork stores skills in .agents/skills/ and symlinks them to:
       • .claude/skills  (Claude Code)
       • .github/skills  (GitHub Copilot)
       • .gemini/skills  (Google Gemini CLI)
       • .agent/skills   (Google Antigravity)
       • .agents/skills  (native for OpenAI Codex, Copilot, Gemini CLI)

SEE ALSO
    groundwork help workflow
    groundwork help workspace
    groundwork help map
    groundwork help plan
`,

  workflow: `GROUNDWORK-WORKFLOW(7)          GroundWork Guide          GROUNDWORK-WORKFLOW(7)

COMMON WORKFLOWS

  A. FIRST-TIME REPO SETUP
     git clone https://github.com/ryannel/GroundWork && cd GroundWork
     npm run init                  # installs deps, syncs skills + symlinks, builds UI
     npm run serve                 # browse http://localhost:3456

  B. CONNECT AN EXISTING TEAM WORKSPACE REPO
     npm run groundwork -- workspace add owner/workspace-repo
     npm run groundwork -- workspace list
     npm run groundwork -- workspace check <workspace-id>
     npm run serve

  C. CREATE A BRAND-NEW WORKSPACE & MAP A CODEBASE
     npm run groundwork -- workspace init workspaces/my-org --name "My Org"
     # Add repos under repos: in workspaces/my-org/workspace.yaml, then:
     npm run groundwork -- workspace refresh workspace:my-org --sync
     npm run groundwork -- map gaps --workspace workspace:my-org --severity error
     npm run groundwork -- orient list --workspace workspace:my-org --missing

  D. EXPLORE AN ARCHITECTURE (HUMANS & AGENTS)
     npm run groundwork -- map find "checkout" --workspace <ws>
     npm run groundwork -- map context service:orders-api --workspace <ws>
     npm run groundwork -- map impact service:orders-api --direction downstream --workspace <ws>
     npm run groundwork -- map trace screen:cart --to store:orders-db --workspace <ws>

  E. PLAN & SHIP A CHANGE (4-PILLAR PLAN)
     npm run groundwork -- plan init my-feature --workspace <ws> --title "My Feature"
     npm run groundwork -- plan check my-feature --workspace <ws> --gate draft
     npm run groundwork -- plan next my-feature --workspace <ws>
     npm run groundwork -- plan export my-feature --format github --workspace <ws>

SEE ALSO
    groundwork help concepts
    groundwork help init
`,

  init: `GROUNDWORK-INIT(1)              GroundWork CLI              GROUNDWORK-INIT(1)

NAME
    groundwork init — bootstrap a GroundWork checkout for local development
                      and multi-agent use

SYNOPSIS
    npm run init [--skip-install] [--skip-build] [--json]
    groundwork init [--skip-install] [--skip-build] [--json]

DESCRIPTION
    Prepares this GroundWork repository in one idempotent step:
      1. Verifies the Node.js runtime (recommends Node >= 24).
      2. Installs npm workspace dependencies (unless --skip-install).
      3. Ensures workspaces/ exists for connected workspaces.
      4. Syncs bundled GroundWork skills into .agents/skills/ and creates
         relative symlinks for:
           • .claude/skills  -> ../.agents/skills  (Claude Code)
           • .github/skills  -> ../.agents/skills  (GitHub Copilot)
           • .gemini/skills  -> ../.agents/skills  (Google Gemini CLI)
           • .agent/skills   -> ../.agents/skills  (Google Antigravity)
         (OpenAI Codex reads .agents/skills natively.)
      5. Builds the @groundwork/ui bundle so 'npm run serve' starts cleanly
         (unless --skip-build).

    Tip: On a fresh clone before node_modules exists, run 'npm run init'
    (which uses a zero-dependency bootstrap script).

OPTIONS
    --skip-install   Skip running 'npm install'
    --skip-build     Skip building @groundwork/ui
    --json           Emit machine-readable JSON summary

EXAMPLES
    npm run init
    npm run groundwork -- init --skip-build
    npm run groundwork -- init --skip-install --skip-build --json

SEE ALSO
    groundwork help workspace
    groundwork help skills
    groundwork help serve
`,

  mcp: `GROUNDWORK-MCP(1)               GroundWork CLI               GROUNDWORK-MCP(1)

NAME
    groundwork mcp — start a stdio Model Context Protocol (MCP) server for AI
                     coding agents to query the GroundWork System Map

SYNOPSIS
    groundwork mcp [--workspace <id|path>] [--project <id>]

DESCRIPTION
    Exposes GroundWork's local SQLite System Map (.groundwork/index.db) over
    MCP stdio JSON-RPC 2.0 so coding agents (GitHub Copilot, Claude Code,
    OpenAI Codex, Cursor, Gemini CLI, Antigravity) can explore architecture,
    blast radius, execution traces, gaps, and cited source slices in single
    token-budgeted tool calls instead of multi-turn file scanning.

TOOLS
    groundwork_list_workspaces   List all discovered workspaces and index status.
    groundwork_overview          1-call bird's-eye topology (systems, components,
                                 stores, topics, flows, capabilities, connections).
    groundwork_find              Unified FTS5 search across architecture entities
                                 AND scanned code symbols.
    groundwork_explore           Single-call entity exploration (id, batch ids,
                                 or query) with connections, execution spine,
                                 citations, and line-numbered source slices.
    groundwork_symbol            Code-level symbol lookup: signature, file:line,
                                 callers, callees, and source slice.
    groundwork_impact            Multi-hop blast radius (single id or batch ids).
    groundwork_trace             Shortest-path or downstream execution trace.
    groundwork_gaps              Inspect coverage, freshness, and depth gaps.
    groundwork_sql               Read-only SQL SELECT or schema inspection.

OPTIONS
    --workspace <id|path>   Optional default workspace when callers omit one.
    --project <id>          Optional default project for multi-project spaces.

EXAMPLE MCP CONFIG
    {
      "mcpServers": {
        "groundwork": {
          "command": "npm",
          "args": ["run", "--silent", "groundwork", "--", "mcp"]
        }
      }
    }
`,

  serve: `GROUNDWORK-SERVE(1)             GroundWork CLI             GROUNDWORK-SERVE(1)

NAME
    groundwork serve — start the local GroundWork Web UI and API server

SYNOPSIS
    groundwork serve [--port <number>]
    npm run serve

DESCRIPTION
    Starts the local HTTP/SSE server serving the Workspace Library, interactive
    System Map, 4-Pillar Plan Studio, sandboxed prototypes with Architecture
    X-Ray, and file-backed review annotations.

    Use 'npm run serve' to rebuild the UI bundle first, or 'npm run dev' for
    hot-reloading UI development alongside the API server.

OPTIONS
    --port <number>  Port to listen on (default: 3456)

EXAMPLES
    npm run serve
    npm run groundwork -- serve --port 4000
`,

  workspace: `GROUNDWORK-WORKSPACE(1)         GroundWork CLI         GROUNDWORK-WORKSPACE(1)

NAME
    groundwork workspace — manage GroundWork workspaces

SYNOPSIS
    groundwork workspace list [--json]
    groundwork workspace add <owner/repo | git-url | local-dir> [--name <dir>] [--branch <branch>] [--json]
    groundwork workspace init <dir> [--id <id>] [--name <name>] [--mode org|projects]
    groundwork workspace project-add <repo-path-or-url> --workspace <ws> [--id <id>] [--name <name>] [--repo-key <key>] [--branch <branch>] [--skip-scan] [--json]
    groundwork workspace check <ws> [--project <id>] [--limit <n>] [--all] [--json]
    groundwork workspace status <ws> [--project <id>] [--fetch] [--repo <key>] [--json]
    groundwork workspace refresh <ws> [--project <id>] [--fetch] [--pull] [--sync] [--force] [--repo <key>] [--json]

DESCRIPTION
    Workspaces are directories (or Git repos) containing a workspace.yaml at
    their root. Connected workspaces live in workspaces/ (gitignored here).

SUBCOMMANDS
    list         Show all discovered workspaces (workspaces/* and examples/*).
    add          Connect an EXISTING workspace repo (GitHub shorthand, Git URL, or
                 local path). Clones into workspaces/<slug>/ or writes a pointer
                 file, validates workspace.yaml, warms .groundwork/index.db, and
                 syncs skills + agent symlinks. Does NOT overwrite workspace.yaml.
    init         Bootstrap a BRAND-NEW workspace directory from scratch and
                 register a pointer in workspaces/<slug>.yaml.
    project-add  Register a project inside a multi-project workspace (alias for
                 'groundwork project add'): scaffolds projects/<slug>/project.yaml,
                 updates workspace.yaml, runs initial scan, and warms index.db.
    check        Validate schemas, index integrity, orientation, and plan gates.
                 Exits non-zero if errors or failing plan gates are found.
    status       Check whether configured source repos are clean, stale, or behind,
                 reporting local branch, detached HEAD, origin/<default_branch>
                 ahead/behind counts, and detached submodules.
    refresh      Re-scan stale source repos into evidence/ and optionally --sync.

OPTIONS
    --name <val>     For 'add': local folder/pointer slug under workspaces/.
                     For 'init': human display name in workspace.yaml.
    --branch <name>  Branch to clone for 'workspace add'.
    --id <id>        Explicit workspace ID for 'workspace init'.
    --mode <mode>    'org' (single space, default) or 'projects' (multi-project).
    --project <id>   Target project inside a multi-project workspace.
    --repo <keys>    Comma-separated repo keys to filter status/refresh.
    --fetch / --pull Fetch or fast-forward pull repos before checking/scanning.
    --sync / --force Auto-sync evidence into YAML / force rescan even if clean.
    --limit <n>      Max findings printed by 'workspace check' (default: 25).
    --all            Print all findings in 'workspace check' without truncation.
    --json           Machine-readable JSON output.

EXAMPLES
    groundwork workspace list
    groundwork workspace add owner/my-workspace
    groundwork workspace add https://github.com/org/ws.git --name my-ws
    groundwork workspace init workspaces/my-org --name "My Org"
    groundwork workspace check workspace:acme-studios
    groundwork workspace refresh workspace:acme-studios --fetch --sync
`,

  project: `GROUNDWORK-PROJECT(1)           GroundWork CLI           GROUNDWORK-PROJECT(1)

NAME
    groundwork project — register projects inside a multi-project workspace

SYNOPSIS
    groundwork project add <repo-path-or-url> --workspace <ws> [--id <id>] [--name <name>] [--repo-key <key>] [--branch <branch>] [--skip-scan] [--json]

DESCRIPTION
    Scaffolds a new project inside a multi-project workspace (--mode projects):
      1. Creates projects/<slug>/project.yaml and standard subdirectories
         (systems/, externals/, flows/, plans/, evidence/, unassigned/).
      2. Registers project:<slug> in workspace.yaml.
      3. Clones remote repos into .groundwork/repos/<repo-key> (if Git URL or
         GitHub shorthand) or links local directories directly.
      4. Runs the initial deterministic repository scan (unless --skip-scan)
         and warms .groundwork/index.db.

OPTIONS
    --workspace <ws>   Target multi-project workspace ID or directory (required)
    --id <id>          Explicit project ID (default: project:<repo-slug>)
    --name <name>      Human display name for project.yaml
    --repo-key <key>   Key under repos: in project.yaml (default: repo basename)
    --branch <name>    Branch to clone for remote repositories
    --skip-scan        Scaffold and register without running initial scan
    --json             Emit machine-readable JSON result

EXAMPLES
    groundwork project add ../my-app --workspace workspace:personal
    groundwork project add owner/my-app --workspace workspace:personal --id project:my-app --name "My App"
    groundwork workspace project-add ../my-app --workspace workspace:personal
`,

  scan: `GROUNDWORK-SCAN(1)              GroundWork CLI              GROUNDWORK-SCAN(1)

NAME
    groundwork scan — deterministically scan a source repository into evidence

SYNOPSIS
    groundwork scan <repo-path> [--out <dir>] [--json]

DESCRIPTION
    Runs GroundWork's two-stage repository scanner:
      • Pins the exact Git commit, branch, dirty state, and submodules.
      • Detects Go, Python, TypeScript, and Rust package roots.
      • Extracts declarative specs (OpenAPI, AsyncAPI, SQL DDL, ORM models)
        and code-level heuristic surfaces (routes, topics, outbound calls).
      • Cross-checks specs vs. code and builds line-level citation anchors.

    When --out <dir> is provided, writes:
      repository.json, inventory.json, cite-anchors.json, structure.json,
      call-graph.json

    Never hand-edit files in evidence/ — always re-run scan or workspace refresh.

OPTIONS
    --out <dir>   Directory to write evidence JSON artifacts
    --json        Print full scan result as JSON

EXAMPLES
    groundwork scan ../orders-service --out workspaces/my-org/evidence/orders
    groundwork scan . --json
`,

  sync: `GROUNDWORK-SYNC(1)              GroundWork CLI              GROUNDWORK-SYNC(1)

NAME
    groundwork sync — promote scanned evidence into component YAML (merge-only)

SYNOPSIS
    groundwork sync [<component-id> | --all] --workspace <ws> [--project <id>] [--write] [--json]

DESCRIPTION
    Compares scanned evidence against modeled YAML and deterministically
    promotes missing tables, topic messages, contracts, screens, subscriptions,
    and handler stubs. Existing hand-authored entries are never overwritten.

    Runs in dry-run preview mode by default; pass --write to apply changes.

OPTIONS
    --all              Sync all components in the workspace (default if no ID)
    --workspace <ws>   Target workspace ID or path
    --project <id>     Target project in a multi-project workspace
    --write            Write changes to disk (default is dry-run)
    --json             Machine-readable JSON output

EXAMPLES
    groundwork sync --all --workspace workspace:acme-studios
    groundwork sync service:orders-api --workspace workspace:acme-studios --write
`,

  map: `GROUNDWORK-MAP(1)               GroundWork CLI               GROUNDWORK-MAP(1)

NAME
    groundwork map — query the compiled System Map and SQLite index

SYNOPSIS
    groundwork map find <query> [--workspace <ws>] [--kind <k>] [--system <id>] [--component <id>] [--limit <n>] [--json]
    groundwork map show <id> [--workspace <ws>] [--json]
    groundwork map calls <id> [--workspace <ws>] [--json]
    groundwork map callers <id> [--workspace <ws>] [--json]
    groundwork map impact <id> [--workspace <ws>] [--direction upstream|downstream|both] [--depth <n>] [--json]
    groundwork map trace <from-id> [--to <to-id>] [--depth <n>] [--workspace <ws>] [--json]
    groundwork map context <id> [--focus all|behavior|contracts|data|gaps|ui] [--budget <tokens>] [--workspace <ws>] [--json]
    groundwork map gaps [--workspace <ws>] [--class unexpected_scanner|unexpected_llm|possible_pattern|expected] [--severity error|warning|info] [--axis <axis>] [--component <id>] [--system <id>] [--limit <n>] [--json]
    groundwork map completeness [--workspace <ws>] [--json]
    groundwork map sql [<query>] [--schema] [--limit <n>] [--workspace <ws>] [--json]

DESCRIPTION
    Query entities, dependency edges, blast radius, token-budgeted context
    packets, and completeness gaps from .groundwork/index.db.

    If --workspace is omitted, GroundWork auto-detects the nearest workspace
    directory from the current working directory.

SUBCOMMANDS
    find          Full-text search across entities, routes, topics, and tables.
    show          Print the full indexed record for one canonical entity ID.
    calls         List direct outgoing dependencies of an entity.
    callers       List direct incoming callers/dependents of an entity.
    impact        Multi-hop blast-radius traversal (upstream/downstream/both).
    trace         Find a path from one entity to another (or explore outward).
    context       Build a focused, token-budgeted context packet for an entity.
    gaps          Query the unified GapLedger (coverage, freshness, depth).
    completeness  Summarize unclaimed repos/packages and component depth.
    sql           Run read-only SQL against .groundwork/index.db (or --schema).

EXAMPLES
    groundwork map find "orders" --workspace workspace:acme-studios
    groundwork map context service:orders-api --focus behavior --workspace workspace:acme-studios
    groundwork map impact service:orders-api --direction upstream --depth 3 --workspace workspace:acme-studios
    groundwork map gaps --class unexpected_scanner --workspace workspace:acme-studios
    groundwork map sql --schema --workspace workspace:acme-studios
`,

  orient: `GROUNDWORK-ORIENT(1)            GroundWork CLI            GROUNDWORK-ORIENT(1)

NAME
    groundwork orient — inspect and brief component codebase orientation

SYNOPSIS
    groundwork orient list --workspace <ws> [--project <id>] [--missing] [--json]
    groundwork orient brief <component-id> --workspace <ws> [--project <id>] [--json]

DESCRIPTION
    Orientation files (orientation.yaml) give humans and AI agents a high-signal
    map of where to start reading a component's code (start_here, zones,
    lifecycle). Use 'orient list --missing' to find components needing
    orientation and 'orient brief' to inspect their module structure.

EXAMPLES
    groundwork orient list --workspace workspace:acme-studios --missing
    groundwork orient brief service:orders-api --workspace workspace:acme-studios
`,

  handlers: `GROUNDWORK-HANDLERS(1)          GroundWork CLI          GROUNDWORK-HANDLERS(1)

NAME
    groundwork handlers — inspect, brief, and scaffold behavioral handlers

SYNOPSIS
    groundwork handlers list --workspace <ws> [--project <id>] [--missing] [--json]
    groundwork handlers brief <component-id> --workspace <ws> [--project <id>] [--json]
    groundwork handlers scaffold <component-id> --workspace <ws> [--project <id>] [--write] [--json]

DESCRIPTION
    Handlers model what happens step-by-step when an HTTP route, topic message,
    job, or UI screen triggers a component. Use 'list' and 'brief' to see
    uncovered triggers, and 'scaffold' (dry-run by default; pass --write) to
    generate merge-only starter handler files.

EXAMPLES
    groundwork handlers list --workspace workspace:acme-studios --missing
    groundwork handlers brief service:orders-api --workspace workspace:acme-studios
    groundwork handlers scaffold service:orders-api --workspace workspace:acme-studios --write
`,

  cites: `GROUNDWORK-CITES(1)             GroundWork CLI             GROUNDWORK-CITES(1)

NAME
    groundwork cites — maintain line-level code citations

SYNOPSIS
    groundwork cites reanchor [--workspace <ws>] [--dry-run] [--json]

DESCRIPTION
    Checks cite-anchors against current source files and rewrites YAML citation
    line ranges when functions or blocks have moved without changing semantics.

OPTIONS
    --workspace <ws>  Target workspace ID or path
    --dry-run         Preview moved citations without editing YAML files
    --json            Machine-readable JSON output

EXAMPLES
    groundwork cites reanchor --workspace workspace:acme-studios --dry-run
    groundwork cites reanchor --workspace workspace:acme-studios
`,

  skills: `GROUNDWORK-SKILLS(1)            GroundWork CLI            GROUNDWORK-SKILLS(1)

NAME
    groundwork skills — sync bundled GroundWork skills and agent symlinks

SYNOPSIS
    groundwork skills sync [<dir>] [--dry-run] [--json]

DESCRIPTION
    Copies the canonical GroundWork skills into <dir>/.agents/skills/, writes
    <dir>/.groundwork/skills-lock.json, and creates relative symlinks for:
      • .claude/skills  -> ../.agents/skills  (Claude Code)
      • .github/skills  -> ../.agents/skills  (GitHub Copilot)
      • .gemini/skills  -> ../.agents/skills  (Google Gemini CLI)
      • .agent/skills   -> ../.agents/skills  (Google Antigravity)
    (OpenAI Codex reads .agents/skills natively.)

    If a target directory already exists as a real folder (e.g., custom user
    skills), GroundWork preserves it and symlinks individual GroundWork skills
    inside it.

OPTIONS
    --dry-run   Show what would be written or linked without touching disk
    --json      Machine-readable JSON output

EXAMPLES
    groundwork skills sync .
    groundwork skills sync workspaces/my-org --dry-run
`,

  capability: `GROUNDWORK-CAPABILITY(1)        GroundWork CLI        GROUNDWORK-CAPABILITY(1)

NAME
    groundwork capability — scaffold, list, validate, and revise v2 capabilities

SYNOPSIS
    groundwork capability init <slug> [--title <title>] [--disposition build|manual|buy|defer] [--initiative <id>] [--workspace <ws>] [--project <id>] [--json]
    groundwork capability list [--workspace <ws>] [--project <id>] [--json]
    groundwork capability check [<id-or-slug>] [--rev <rev-slug>] [--workspace <ws>] [--project <id>] [--json]
    groundwork capability next <id-or-slug> [--workspace <ws>] [--project <id>] [--json]
    groundwork capability propose <cap> <rev-slug> --summary "<why>" [--issue <num|url>] [--open-issue] [--author "<name>"] [--workspace <ws>] [--project <id>] [--json]
    groundwork capability revisions <cap> [--workspace <ws>] [--project <id>] [--json]
    groundwork capability diff <cap> [--rev <rev-slug>] [--against base|accepted|<rev>] [--format text|markdown|json] [--workspace <ws>] [--project <id>] [--json]
    groundwork capability rebase <cap> <rev-slug> [--dry-run] [--workspace <ws>] [--project <id>] [--json]
    groundwork capability accept <cap> <rev-slug> [--note "<decision-note>"] [--dry-run] [--workspace <ws>] [--project <id>] [--json]
    groundwork capability reject <cap> <rev-slug> --note "<rationale>" [--dry-run] [--workspace <ws>] [--project <id>] [--json]

DESCRIPTION
    Scaffolds, inspects, validates, and manages Git-native proposed revisions for
    v2 Capability specs under capabilities/<slug>/.
    \`init\` scaffolds plain-English v2 capability YAML files pre-populated with
    \`system_context\` synthesized from the Space's systems and components.
    \`check\` validates accepted roots, all \`in_review\` revisions (or a single
    revision with \`--rev\`), unintended root edits during proposals, static
    projection secret/audience boundaries, walkthrough -> proof references,
    design medium files, plain-English lints, and per-change readiness.
    \`propose\` snapshots the accepted root into capabilities/<cap>/revisions/<rev-slug>/
    so amendments can be reviewed and diffed without mutating the accepted root.

SUBCOMMANDS
    init       Scaffold a new v2 capability directory with synthesized system_context.
    list       List all capabilities with posture, disposition, change counts, and in_review revision counts.
    check      Evaluate accepted roots + in_review revisions (or one revision with --rev).
    next       Show ready, blocked, and draft Changes for a capability.
    propose    Snapshot the accepted capability root into revisions/<rev-slug>/ (offline by default; pass --open-issue to open a GitHub Issue).
    revisions  List the accepted root and all proposed/archived revisions with staleness and Issue links.
    diff       Compute a 6-tab semantic diff for a revision (text, PR-ready markdown, or json).
    rebase     3-way rebase a stale in_review revision onto the latest accepted root.
    accept     Promote a validated, up-to-date in_review revision to the accepted root and archive the previous root.
    reject     Mark an in_review revision as rejected with a required --note rationale.

EXAMPLES
    groundwork capability init fraud-hold --title "Pre-Capture Fraud Hold" --workspace workspace:oss-dogfood --project project:astronomy-shop
    groundwork capability list --workspace workspace:personal
    groundwork capability check --workspace workspace:personal
    groundwork capability propose fraud-hold add-sms-challenge --summary "Add SMS challenge fallback" --issue 42 --workspace workspace:oss-dogfood
    groundwork capability revisions fraud-hold --workspace workspace:oss-dogfood
    groundwork capability diff fraud-hold --rev add-sms-challenge --format markdown --workspace workspace:oss-dogfood
    groundwork capability rebase fraud-hold add-sms-challenge --dry-run --workspace workspace:oss-dogfood
    groundwork capability accept fraud-hold add-sms-challenge --note "Approved in arch review" --workspace workspace:oss-dogfood
    groundwork capability reject fraud-hold add-sms-challenge --note "Deferring to Q3" --workspace workspace:oss-dogfood
`,

  initiative: `GROUNDWORK-INITIATIVE(1)        GroundWork CLI        GROUNDWORK-INITIATIVE(1)

NAME
    groundwork initiative — list v2 initiatives and rolled-up capability status

SYNOPSIS
    groundwork initiative list [--workspace <ws>] [--project <id>] [--json]

DESCRIPTION
    Lists v2 Initiatives under initiatives/<slug>/ with their capabilities,
    posture/disposition rollup, and validation status.

EXAMPLES
    groundwork initiative list --workspace workspace:personal
    groundwork initiative list --workspace workspace:oss-dogfood --project project:documenso
`,

  plan: `GROUNDWORK-PLAN(1)              GroundWork CLI              GROUNDWORK-PLAN(1)

NAME
    groundwork plan — author, gate, schedule, export, and land 4-pillar plans

SYNOPSIS
    groundwork plan init <slug> --workspace <ws> [--project <id>] [--template simple|distributed|game|cli] [--title <title>] [--json]
    groundwork plan check <plan-id> --workspace <ws> [--project <id>] [--gate draft|ready] [--milestone <id>] [--json]
    groundwork plan diff <plan-id> --workspace <ws> [--project <id>] [--json]
    groundwork plan next <plan-id> --workspace <ws> [--project <id>] [--json]
    groundwork plan export <plan-id> --format markdown|github|orchestrate [--out <dir>] [--apply] --workspace <ws> [--project <id>] [--json]
    groundwork plan lock-base <plan-id> --workspace <ws> [--project <id>]
    groundwork plan land <plan-id> --workspace <ws> [--project <id>] [--json]

DESCRIPTION
    Manages 4-pillar change plans (Architecture, Design, Execution, Proof)
    inside a workspace's plans/ directory.

SUBCOMMANDS
    init       Scaffold a new plan from a template (simple, distributed, game, cli).
    check      Evaluate cross-pillar maturity gates (draft or ready).
    diff       Compute copy-on-write architecture diff and detect base drift.
    next       Compute parallel execution waves (ready, waiting, blocked, done).
    export     Export to Markdown, GitHub Issues (dry-run unless --apply), or
               an Orchestrate bundle.
    lock-base  Snapshot current workspace state into .base-lock.json.
    land       Reconcile landed code/evidence against the plan's changes.

EXAMPLES
    groundwork plan init split-checkout --workspace workspace:acme-studios --template distributed
    groundwork plan check mixed-cart-split-fulfillment --workspace workspace:acme-studios --gate ready
    groundwork plan next mixed-cart-split-fulfillment --workspace workspace:acme-studios
`,

  design: `GROUNDWORK-DESIGN(1)            GroundWork CLI            GROUNDWORK-DESIGN(1)

NAME
    groundwork design — inspect a plan's Design pillar

SYNOPSIS
    groundwork design brief <plan-id> --workspace <ws> [--project <id>] [--json]

DESCRIPTION
    Summarizes a plan's design system tokens, screens, fidelity, states,
    artifacts, and anti-patterns so engineers and agents have clear UI context.

EXAMPLES
    groundwork design brief mixed-cart-split-fulfillment --workspace workspace:acme-studios
`,

  schema: `GROUNDWORK-SCHEMA(1)            GroundWork CLI            GROUNDWORK-SCHEMA(1)

NAME
    groundwork schema — export Draft 2020-12 JSON Schemas or Markdown reference

SYNOPSIS
    groundwork schema export [--out <dir>] [--json]
    groundwork schema docs [--out <file>]

DESCRIPTION
    Exports GroundWork's canonical YAML schemas for editor validation or
    generates human-readable Markdown schema documentation.

EXAMPLES
    groundwork schema export --out ./schemas
    groundwork schema docs --out ./docs/SCHEMA.md
`,

  external: `GROUNDWORK-EXTERNAL(1)          GroundWork CLI          GROUNDWORK-EXTERNAL(1)

NAME
    groundwork external — classify third-party vendors vs unscanned internal systems

SYNOPSIS
    groundwork external classify --workspace <ws> [--apply] [--force] [--json]
    groundwork external set <id> --boundary third_party|internal_unmapped|unclassified [--vendor <name>] [--access scan_gap|no_access|out_of_scope] [--note <text>] --workspace <ws>
    groundwork external promote <id> --domain <domain-id> [--slug <new-slug>] [--dry-run] --workspace <ws>

DESCRIPTION
    Separates true third-party vendors (Microsoft, LaunchDarkly, Santander, etc.)
    from company-owned unscanned edge systems and in-org systems:

      classify  Runs the deterministic vendor catalog to tag well-known third-party
                vendors and lists remaining externals for LLM/org-chart triage.
      set       Explicitly sets boundary, vendor, and access disposition on an
                external system in externals/<slug>/external.yaml.
      promote   Promotes an in-org external into systems/<slug>/system.yaml with
                mapped: false and its org-chart domain, migrating contracts.yaml
                and rewriting all external:<slug> references to system:<slug>.
`,

  id: `GROUNDWORK-ID(1)                GroundWork CLI                GROUNDWORK-ID(1)

NAME
    groundwork id — refactor canonical entity IDs safely across a workspace

SYNOPSIS
    groundwork id move <old-id> <new-id> --workspace <ws> [--project <id>] [--dry-run] [--json]

DESCRIPTION
    Atomically renames a canonical GroundWork ID (such as service:old ->
    service:new) across all YAML files, flows, handlers, and plans in a
    workspace. Always preview with --dry-run first.

EXAMPLES
    groundwork id move service:legacy-api service:orders-api --workspace workspace:acme-studios --dry-run
    groundwork id move service:legacy-api service:orders-api --workspace workspace:acme-studios
`,
};

export function getHelpText(topic?: string): string | undefined {
  if (!topic) return OVERVIEW;
  const key = topic.toLowerCase() as HelpTopic;
  return PAGES[key];
}

export function printHelp(topic?: string): void {
  const text = getHelpText(topic);
  if (text) {
    console.log(text.trimEnd());
    return;
  }
  console.error(`Unknown help topic '${topic}'.`);
  const suggestion = suggestCommand(topic ?? "", Object.keys(PAGES));
  if (suggestion) {
    console.error(`Did you mean 'groundwork help ${suggestion}'?`);
  }
  console.error(`Available topics: ${Object.keys(PAGES).join(", ")}`);
  process.exit(1);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i]![0] = i;
  for (let j = 0; j <= n; j++) dp[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
    }
  }
  return dp[m]![n]!;
}

export function suggestCommand(input: string, candidates: readonly string[] = TOP_LEVEL_COMMANDS): string | undefined {
  const normalized = input.toLowerCase().trim();
  if (!normalized) return undefined;
  let best: string | undefined;
  let bestDist = Infinity;
  for (const c of candidates) {
    if (c.startsWith(normalized) || normalized.startsWith(c)) {
      return c;
    }
    const dist = levenshtein(normalized, c);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return bestDist <= 2 ? best : undefined;
}
