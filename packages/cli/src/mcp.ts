import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import yaml from "js-yaml";
import {
  discoverWorkspaces,
  findNearestWorkspaceDir,
  formatExploreMarkdown,
  formatFindMarkdown,
  formatGapsMarkdown,
  formatImpactMarkdown,
  formatOverviewMarkdown,
  formatSqlMarkdown,
  formatSymbolMarkdown,
  formatTraceMarkdown,
  openSpaceStore,
  queryContext,
  queryFind,
  queryImpact,
  queryOverview,
  querySchema,
  querySql,
  querySymbol,
  queryTrace,
  resolveSpaceDir,
  type ContextFocus,
  type DiscoveredWorkspace,
  type FormattedSourceSlice,
  type SpaceStore,
} from "@groundwork/core";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const MAX_MCP_OUTPUT_CHARS = 24_000;
const MAX_LINES_PER_SLICE = 60;
const DEFAULT_MAX_SOURCE_SLICES = 3;
const DEFAULT_STORE_SYNC_TTL_MS = 5_000;

export interface McpServerOptions {
  readonly groundworkRoot: string;
  readonly defaultWorkspace?: string;
  readonly defaultProject?: string;
  readonly version: string;
  readonly maxOutputChars?: number;
  /** Minimum interval before re-checking workspace file hashes on a warm SpaceStore (default 5000ms). */
  readonly storeSyncTtlMs?: number;
}

export interface JsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

export interface McpHandler {
  (req: JsonRpcRequest): JsonRpcResponse | null;
  readonly dispose: () => void;
}

interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Record<string, unknown>;
    readonly required?: readonly string[];
  };
}

const COMMON_PROPS = {
  workspace: {
    type: "string",
    description:
      "Workspace ID (e.g. 'acme-studios' or 'workspace:acme-studios') or path. Optional if a default workspace is configured or auto-detected.",
  },
  project: {
    type: "string",
    description: "Project ID inside a multi-project workspace (optional for single-space workspaces).",
  },
  format: {
    type: "string",
    enum: ["markdown", "json"],
    description: "Output format: compact human-readable 'markdown' (default, ~70% fewer tokens) or structured 'json'.",
  },
};

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "groundwork_list_workspaces",
    description:
      "List all discovered GroundWork workspaces (IDs, names, modes, projects, and SQLite index status). Call this first if you don't know which workspace to query.",
    inputSchema: {
      type: "object",
      properties: {
        format: COMMON_PROPS.format,
      },
    },
  },
  {
    name: "groundwork_overview",
    description:
      "Get a compact bird's-eye map of an entire workspace in one call: systems, components, stores, topics, cross-system connections, flows, initiatives, capabilities, and indexed symbol counts. Ideal first call when orienting in an unfamiliar codebase.",
    inputSchema: {
      type: "object",
      properties: {
        ...COMMON_PROPS,
      },
    },
  },
  {
    name: "groundwork_find",
    description:
      "Unified full-text search across BOTH the architecture System Map (systems, components, endpoints, handlers, stores, topics, flows, capabilities, initiatives, domain concepts) AND scanned code symbols (functions, classes, methods).",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search keywords (e.g. 'checkout', 'POST /orders', 'createOrder', 'split fulfillment').",
        },
        kind: {
          type: "string",
          description:
            "Optional architecture kind filter (system, component, endpoint, handler, procedure, store, record, topic, message, screen, flow, capability, initiative, domain_concept, external).",
        },
        system_id: { type: "string", description: "Optional system ID filter." },
        component_id: { type: "string", description: "Optional component ID filter." },
        include_symbols: {
          type: "boolean",
          description: "Also include matching scanned code symbols (default true when 'kind' is omitted).",
        },
        limit: { type: "integer", description: "Max architecture hits to return (default 15, max 100)." },
        ...COMMON_PROPS,
      },
      required: ["query"],
    },
  },
  {
    name: "groundwork_explore",
    description:
      "Single-call deep exploration of one or more entities in the System Map. Pass 'id', 'ids' (batch up to 6), or a free-text 'query'. Returns human-readable architecture context (connections, execution spine, screens, gaps, citations) plus line-numbered source slices when local checkouts exist.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Exact entity ID (e.g. 'component:checkout/cart-service').",
        },
        ids: {
          type: "array",
          items: { type: "string" },
          description: "Batch of up to 6 entity IDs to explore in a single call.",
        },
        query: {
          type: "string",
          description: "Natural keywords to resolve the target entity when you don't know its exact ID.",
        },
        focus: {
          type: "string",
          enum: ["all", "behavior", "contracts", "data", "gaps", "ui"],
          description: "Context focus lens (default 'all').",
        },
        budget: {
          type: "integer",
          description: "Approximate token budget per entity (default 3500, min 400).",
        },
        include_source: {
          type: "boolean",
          description: "Attach line-numbered source slices for cited code locations when local checkouts exist (default true).",
        },
        max_source_slices: {
          type: "integer",
          description: "Maximum source slices per entity (default 3, max 6).",
        },
        ...COMMON_PROPS,
      },
    },
  },
  {
    name: "groundwork_symbol",
    description:
      "Inspect a code-level function, method, or class directly from the indexed call graph: returns its signature, file:line location, callers ('Called By'), callees ('Calls'), and a line-numbered source slice when the local checkout exists. Replaces grep + full-file reads.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Symbol name, 'file::Symbol', or full symbol ID (e.g. 'createOrder' or 'OrderService.create').",
        },
        repo_key: {
          type: "string",
          description: "Optional repository key to disambiguate symbols with the same name across repos.",
        },
        include_source: {
          type: "boolean",
          description: "Include line-numbered source code for the symbol body when the local repo checkout exists (default true).",
        },
        limit: {
          type: "integer",
          description: "Max callers/callees to return (default 25, max 100).",
        },
        ...COMMON_PROPS,
      },
      required: ["query"],
    },
  },
  {
    name: "groundwork_impact",
    description:
      "Multi-hop blast-radius analysis from one entity ('id') or a batch ('ids', up to 6). Shows upstream callers, downstream dependencies, or both, grouped by hop distance and impacted systems/components.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Entity ID to analyze blast radius from." },
        ids: {
          type: "array",
          items: { type: "string" },
          description: "Batch of up to 6 entity IDs to analyze in one call.",
        },
        direction: {
          type: "string",
          enum: ["upstream", "downstream", "both"],
          description: "Traversal direction (default 'both').",
        },
        depth: { type: "integer", description: "Max traversal hops (default 4, max 10)." },
        edge_kinds: {
          type: "array",
          items: { type: "string" },
          description: "Optional edge kind filter (e.g. ['calls', 'writes', 'publishes']).",
        },
        ...COMMON_PROPS,
      },
    },
  },
  {
    name: "groundwork_trace",
    description:
      "Trace end-to-end execution and data flow across the System Map: either the shortest path between two entities ('from' -> 'to') or a forward downstream trace from 'from', including handler execution steps.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Starting entity ID." },
        to: { type: "string", description: "Optional destination entity ID for shortest-path tracing." },
        max_depth: { type: "integer", description: "Max hops to traverse (default 6, max 12)." },
        ...COMMON_PROPS,
      },
      required: ["from"],
    },
  },
  {
    name: "groundwork_gaps",
    description:
      "Inspect completeness and modeling gaps in a workspace (coverage, freshness, depth), with counts by gap class and optional filters.",
    inputSchema: {
      type: "object",
      properties: {
        system_id: { type: "string", description: "Optional system ID filter." },
        component_id: { type: "string", description: "Optional component ID filter." },
        gap_class: {
          type: "string",
          enum: ["expected", "possible_pattern", "unexpected_scanner"],
          description: "Optional gap class filter.",
        },
        blocking_only: { type: "boolean", description: "Return only blocking gaps (default false)." },
        limit: { type: "integer", description: "Max gap rows to return (default 50, max 200)." },
        ...COMMON_PROPS,
      },
    },
  },
  {
    name: "groundwork_sql",
    description:
      "Run a read-only SQL SELECT query (or inspect table schemas with schema=true) directly against the workspace's .groundwork/index.db SQLite database.",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "Read-only SQL SELECT or WITH query." },
        schema: {
          type: "boolean",
          description: "When true, returns table names, row counts, and column definitions instead of running SQL.",
        },
        limit: { type: "integer", description: "Max rows to return (default 100, max 500)." },
        ...COMMON_PROPS,
      },
    },
  },
];

function asOptionalString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function asOptionalInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(v)));
}

function asOptionalBool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function asOptionalStringArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return out.length > 0 ? out : undefined;
}

function parseFormat(v: unknown): "markdown" | "json" {
  return v === "json" ? "json" : "markdown";
}

/**
 * Caps tool output to keep responses within agent harness inline budgets (<= 24K chars by default)
 * so harnesses don't spill responses to temporary files and burn extra turns reading them back.
 */
export function truncateToolOutput(text: string, maxChars = MAX_MCP_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text;
  const notice = `\n\n[Output truncated at ${maxChars} chars (original ${text.length} chars). Narrow the query, lower 'budget'/'limit', or pass a specific 'focus'.]`;
  const keep = Math.max(0, maxChars - notice.length);
  return `${text.slice(0, keep)}${notice}`;
}

function loadRepoDirsForSpace(spaceDir: string): Map<string, string> {
  const repoDirs = new Map<string, string>();
  const configFile = ["workspace.yaml", "space.yaml", "project.yaml"]
    .map((f) => path.join(spaceDir, f))
    .find((p) => fs.existsSync(p));
  if (!configFile) return repoDirs;

  try {
    const raw = yaml.load(fs.readFileSync(configFile, "utf8")) as
      | { repos?: Record<string, { path?: string }> }
      | undefined;
    for (const [repoKey, cfg] of Object.entries(raw?.repos ?? {})) {
      if (!cfg?.path || typeof cfg.path !== "string") continue;
      const abs = path.isAbsolute(cfg.path) ? cfg.path : path.resolve(spaceDir, cfg.path);
      if (fs.existsSync(abs)) {
        repoDirs.set(repoKey, abs);
      }
    }
  } catch {
    // Ignore malformed config here; SQLite queries still succeed without local source slices.
  }
  return repoDirs;
}

function readSourceSlice(
  repoDir: string,
  repoKey: string,
  relFile: string,
  startLine: number | null,
  endLine: number | null,
  symbol: string | null,
): FormattedSourceSlice | undefined {
  const resolvedRoot = path.resolve(repoDir);
  const absFile = path.resolve(resolvedRoot, relFile);
  const relCheck = path.relative(resolvedRoot, absFile);
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
    return undefined;
  }
  if (!fs.existsSync(absFile)) return undefined;

  let stat: fs.Stats;
  try {
    stat = fs.statSync(absFile);
  } catch {
    return undefined;
  }
  if (!stat.isFile() || stat.size > 512 * 1024) return undefined;

  const lines = fs.readFileSync(absFile, "utf8").split(/\r?\n/);
  const totalLines = lines.length;
  const start = Math.max(1, Math.min(totalLines, startLine ?? 1));
  const requestedEnd = endLine && endLine >= start ? Math.min(totalLines, endLine) : Math.min(totalLines, start + 24);
  const clampedEnd = Math.min(requestedEnd, start + MAX_LINES_PER_SLICE - 1);
  const truncated = clampedEnd < requestedEnd;

  const width = String(clampedEnd).length;
  const formatted = lines
    .slice(start - 1, clampedEnd)
    .map((line, idx) => `${String(start + idx).padStart(width, " ")}\t${line}`)
    .join("\n");

  return {
    citation: `${repoKey}:${relFile}#L${start}-${clampedEnd}`,
    repo_key: repoKey,
    file: relFile,
    start_line: start,
    end_line: clampedEnd,
    symbol,
    truncated,
    content: formatted,
  };
}

function resolveMcpSpaceDir(
  options: McpServerOptions,
  args: Record<string, unknown>,
): { readonly spaceDir: string; readonly workspaceId: string } {
  const wsArg = asOptionalString(args.workspace) ?? options.defaultWorkspace;
  const projectArg = asOptionalString(args.project) ?? options.defaultProject;
  const discovered = discoverWorkspaces(options.groundworkRoot);

  if (wsArg) {
    const maybeDir = path.resolve(wsArg);
    if (
      fs.existsSync(path.join(maybeDir, "workspace.yaml")) ||
      fs.existsSync(path.join(maybeDir, "space.yaml")) ||
      fs.existsSync(path.join(maybeDir, "project.yaml"))
    ) {
      return { spaceDir: maybeDir, workspaceId: wsArg };
    }

    const found = discovered.find((w) => w.id === wsArg || w.id === `workspace:${wsArg}`);
    if (!found) {
      const available = discovered.map((w) => w.id).join(", ");
      throw new Error(`Workspace '${wsArg}' not found. Available: ${available || "(none)"}`);
    }
    return { spaceDir: resolveSpaceDir(found, projectArg), workspaceId: found.id };
  }

  const nearest = findNearestWorkspaceDir(process.cwd());
  if (nearest) {
    const match = discovered.find((w) => w.root_dir === path.resolve(nearest));
    return { spaceDir: nearest, workspaceId: match?.id ?? path.basename(nearest) };
  }

  // If there is exactly one non-example workspace, prefer it automatically; otherwise fall back if only 1 total.
  const nonExamples = discovered.filter((w) => w.source !== "example");
  const candidate: DiscoveredWorkspace | undefined =
    nonExamples.length === 1 ? nonExamples[0] : discovered.length === 1 ? discovered[0] : undefined;
  if (candidate) {
    return { spaceDir: resolveSpaceDir(candidate, projectArg), workspaceId: candidate.id };
  }

  const available = discovered.map((w) => `${w.id} (${w.name})`).join(", ");
  throw new Error(
    `Multiple or no workspaces available; pass 'workspace'. Available: ${available || "(none)"}. Call groundwork_list_workspaces to inspect them.`,
  );
}

export function createMcpHandler(options: McpServerOptions): McpHandler {
  const maxChars = options.maxOutputChars ?? MAX_MCP_OUTPUT_CHARS;
  const syncTtlMs = options.storeSyncTtlMs ?? DEFAULT_STORE_SYNC_TTL_MS;

  // Warm SpaceStore cache keyed by resolved spaceDir for <5ms repeat queries
  const storeCache = new Map<string, { store: SpaceStore; lastSyncMs: number; repoDirs: Map<string, string> }>();

  const getWarmStore = (spaceDir: string): { store: SpaceStore; repoDirs: Map<string, string> } => {
    const key = path.resolve(spaceDir);
    const now = Date.now();
    const cached = storeCache.get(key);
    if (cached) {
      if (now - cached.lastSyncMs >= syncTtlMs) {
        cached.store.sync();
        cached.lastSyncMs = now;
        cached.repoDirs = loadRepoDirsForSpace(key);
      }
      return { store: cached.store, repoDirs: cached.repoDirs };
    }
    const store = openSpaceStore(key, { sync: true });
    const repoDirs = loadRepoDirsForSpace(key);
    storeCache.set(key, { store, lastSyncMs: now, repoDirs });
    return { store, repoDirs };
  };

  const dispose = () => {
    for (const entry of storeCache.values()) {
      try {
        entry.store.close();
      } catch {
        // ignore close errors during shutdown
      }
    }
    storeCache.clear();
  };

  const callTool = (
    name: string,
    rawArgs: Record<string, unknown> | undefined,
  ): { content: Array<{ type: "text"; text: string }>; isError?: boolean } => {
    const args = rawArgs ?? {};
    const format = parseFormat(args.format);

    try {
      let textOutput: string;

      if (name === "groundwork_list_workspaces") {
        const discovered = discoverWorkspaces(options.groundworkRoot);
        const rows = discovered.map((ws) => {
          const dbPath = path.join(ws.root_dir, ".groundwork", "index.db");
          return {
            id: ws.id,
            name: ws.name,
            mode: ws.mode,
            source: ws.source,
            projects: ws.projects,
            indexed: fs.existsSync(dbPath),
          };
        });
        if (format === "json") {
          textOutput = JSON.stringify({ default_workspace: options.defaultWorkspace ?? null, workspaces: rows });
        } else {
          const lines = [
            `# GroundWork Workspaces (${rows.length})`,
            ...(options.defaultWorkspace ? [`_Default workspace:_ \`${options.defaultWorkspace}\``] : []),
            "",
            ...rows.map(
              (w) =>
                `- **${w.name}** (\`${w.id}\`) · ${w.mode} · ${w.indexed ? "indexed" : "not indexed yet"}${w.projects.length > 0 ? ` · projects: ${w.projects.join(", ")}` : ""}`,
            ),
          ];
          textOutput = lines.join("\n");
        }
      } else if (name === "groundwork_overview") {
        const { spaceDir, workspaceId } = resolveMcpSpaceDir(options, args);
        const { store } = getWarmStore(spaceDir);
        const overview = queryOverview(store);
        textOutput =
          format === "json"
            ? JSON.stringify({ workspace: workspaceId, ...overview })
            : formatOverviewMarkdown(overview, workspaceId);
      } else if (name === "groundwork_find") {
        const query = asOptionalString(args.query);
        if (!query) throw new Error("Missing required argument 'query'.");
        const { spaceDir, workspaceId } = resolveMcpSpaceDir(options, args);
        const { store } = getWarmStore(spaceDir);
        const kind = asOptionalString(args.kind);
        const limit = asOptionalInt(args.limit, 1, 100, 15);
        const includeSymbols = asOptionalBool(args.include_symbols, !kind);

        const result = queryFind(store, query, {
          kind,
          system_id: asOptionalString(args.system_id),
          component_id: asOptionalString(args.component_id),
          limit,
        });
        const symbolHits = includeSymbols ? store.searchSymbols(query, { limit: Math.min(10, limit) }) : [];

        textOutput =
          format === "json"
            ? JSON.stringify({ workspace: workspaceId, ...result, symbol_hits: symbolHits })
            : formatFindMarkdown(result, workspaceId, symbolHits);
      } else if (name === "groundwork_explore") {
        const rawId = asOptionalString(args.id);
        const rawIds = asOptionalStringArray(args.ids)?.slice(0, 6);
        const rawQuery = asOptionalString(args.query);
        if (!rawId && !rawIds && !rawQuery) {
          throw new Error("Provide 'id', 'ids' (array of up to 6), or 'query' (search keywords).");
        }
        const focusArg = asOptionalString(args.focus) ?? "all";
        const allowedFocus: readonly ContextFocus[] = ["all", "behavior", "contracts", "data", "gaps", "ui"];
        if (!allowedFocus.includes(focusArg as ContextFocus)) {
          throw new Error(`Invalid focus '${focusArg}'. Expected one of: ${allowedFocus.join(", ")}.`);
        }
        const targetInputs = rawIds ?? [rawId ?? rawQuery!];
        const perEntityBudget = asOptionalInt(
          args.budget,
          400,
          12_000,
          targetInputs.length > 1 ? Math.max(1200, Math.floor(4500 / targetInputs.length)) : 3500,
        );
        const includeSource = asOptionalBool(args.include_source, true);
        const maxSlices = asOptionalInt(args.max_source_slices, 0, 6, DEFAULT_MAX_SOURCE_SLICES);
        const { spaceDir, workspaceId } = resolveMcpSpaceDir(options, args);
        const { store, repoDirs } = getWarmStore(spaceDir);

        const exploredItems = targetInputs.map((input, idx) => {
          const isExplicitQuery = !rawIds && !rawId && idx === 0;
          let resolvedId = isExplicitQuery ? undefined : input;
          let resolvedFromQuery: string | undefined;
          let alternateHits: Array<{ id: string; kind: string; name: string }> | undefined;

          if (resolvedId && !store.getEntity(resolvedId)) {
            const fallback = queryFind(store, resolvedId, { limit: 5 });
            if (fallback.hits.length > 0) {
              resolvedFromQuery = resolvedId;
              resolvedId = fallback.hits[0]!.id;
              alternateHits = fallback.hits.slice(1).map((h) => ({ id: h.id, kind: h.kind, name: h.name }));
            }
          } else if (!resolvedId) {
            const found = queryFind(store, input, { limit: 5 });
            if (found.hits.length === 0) {
              throw new Error(`No entity found matching query '${input}' in ${workspaceId}.`);
            }
            resolvedFromQuery = input;
            resolvedId = found.hits[0]!.id;
            alternateHits = found.hits.slice(1).map((h) => ({ id: h.id, kind: h.kind, name: h.name }));
          }

          const packet = queryContext(store, resolvedId!, {
            budget: perEntityBudget,
            focus: focusArg as ContextFocus,
          });
          if (!packet) {
            throw new Error(`Entity '${resolvedId}' not found in ${workspaceId}.`);
          }

          const citations = store.getCitationsForEntity(packet.entity.id);
          const sourceSlices: FormattedSourceSlice[] = [];
          if (includeSource && maxSlices > 0 && citations.length > 0) {
            const seenKeys = new Set<string>();
            for (const cite of citations) {
              if (sourceSlices.length >= maxSlices) break;
              if (!cite.repo_key || !cite.code_file) continue;
              const repoDir = repoDirs.get(cite.repo_key);
              if (!repoDir) continue;
              const dedupKey = `${cite.repo_key}:${cite.code_file}:${cite.start_line ?? 1}:${cite.end_line ?? ""}`;
              if (seenKeys.has(dedupKey)) continue;
              seenKeys.add(dedupKey);
              const slice = readSourceSlice(
                repoDir,
                cite.repo_key,
                cite.code_file,
                cite.start_line,
                cite.end_line,
                cite.symbol,
              );
              if (slice) sourceSlices.push(slice);
            }
          }

          return { packet, resolvedFromQuery, alternateHits, citations, sourceSlices };
        });

        if (format === "json") {
          const serialize = (item: (typeof exploredItems)[number]) => ({
            workspace: workspaceId,
            ...(item.resolvedFromQuery ? { resolved_from_query: item.resolvedFromQuery } : {}),
            ...(item.alternateHits && item.alternateHits.length > 0 ? { alternate_matches: item.alternateHits } : {}),
            ...item.packet,
            citations: item.citations.slice(0, 15).map((c) => ({
              kind: c.kind,
              repo_key: c.repo_key,
              code_file: c.code_file,
              start_line: c.start_line,
              end_line: c.end_line,
              symbol: c.symbol,
              status: c.status,
            })),
            ...(item.sourceSlices.length > 0 ? { source_slices: item.sourceSlices } : {}),
          });
          textOutput = JSON.stringify(
            exploredItems.length === 1
              ? serialize(exploredItems[0]!)
              : { workspace: workspaceId, items: exploredItems.map(serialize) },
          );
        } else {
          textOutput = exploredItems
            .map((item) =>
              formatExploreMarkdown(item.packet, {
                workspaceId,
                resolvedFromQuery: item.resolvedFromQuery,
                alternateMatches: item.alternateHits,
                citations: item.citations,
                sourceSlices: item.sourceSlices,
              }),
            )
            .join("\n\n---\n\n");
        }
      } else if (name === "groundwork_symbol") {
        const query = asOptionalString(args.query);
        if (!query) throw new Error("Missing required argument 'query'.");
        const repoKey = asOptionalString(args.repo_key);
        const includeSource = asOptionalBool(args.include_source, true);
        const limit = asOptionalInt(args.limit, 1, 100, 25);
        const { spaceDir, workspaceId } = resolveMcpSpaceDir(options, args);
        const { store, repoDirs } = getWarmStore(spaceDir);

        const symRes = querySymbol(store, query, { repo_key: repoKey, limit });
        if (!symRes) {
          throw new Error(`No code symbol matching '${query}' found in ${workspaceId}.`);
        }

        let sourceSlice: FormattedSourceSlice | undefined;
        if (includeSource) {
          const repoDir = repoDirs.get(symRes.symbol.repo_key);
          if (repoDir) {
            sourceSlice = readSourceSlice(
              repoDir,
              symRes.symbol.repo_key,
              symRes.symbol.file,
              symRes.symbol.start_line,
              symRes.symbol.end_line,
              symRes.symbol.name,
            );
          }
        }

        textOutput =
          format === "json"
            ? JSON.stringify({ workspace: workspaceId, ...symRes, ...(sourceSlice ? { source_slice: sourceSlice } : {}) })
            : formatSymbolMarkdown(symRes, workspaceId, sourceSlice);
      } else if (name === "groundwork_impact") {
        const rawId = asOptionalString(args.id);
        const rawIds = asOptionalStringArray(args.ids)?.slice(0, 6);
        if (!rawId && !rawIds) throw new Error("Provide 'id' or 'ids' (array of up to 6).");
        const direction = (asOptionalString(args.direction) ?? "both") as "upstream" | "downstream" | "both";
        if (!["upstream", "downstream", "both"].includes(direction)) {
          throw new Error(`Invalid direction '${direction}'. Expected upstream, downstream, or both.`);
        }
        const depth = asOptionalInt(args.depth, 1, 10, 4);
        const edgeKinds = asOptionalStringArray(args.edge_kinds);
        const { spaceDir, workspaceId } = resolveMcpSpaceDir(options, args);
        const { store } = getWarmStore(spaceDir);

        const targets = rawIds ?? [rawId!];
        const results = targets.map((id) => queryImpact(store, id, { direction, depth, edgeKinds }));
        if (format === "json") {
          textOutput = JSON.stringify(
            results.length === 1
              ? { workspace: workspaceId, ...results[0]! }
              : { workspace: workspaceId, items: results },
          );
        } else {
          textOutput = results.map((r) => formatImpactMarkdown(r, workspaceId)).join("\n\n---\n\n");
        }
      } else if (name === "groundwork_trace") {
        const from = asOptionalString(args.from);
        if (!from) throw new Error("Missing required argument 'from'.");
        const to = asOptionalString(args.to);
        const maxDepth = asOptionalInt(args.max_depth, 1, 12, 6);
        const { spaceDir, workspaceId } = resolveMcpSpaceDir(options, args);
        const { store } = getWarmStore(spaceDir);
        const trace = queryTrace(store, from, { to, maxDepth });
        textOutput =
          format === "json"
            ? JSON.stringify({ workspace: workspaceId, ...trace })
            : formatTraceMarkdown(trace, workspaceId);
      } else if (name === "groundwork_gaps") {
        const { spaceDir, workspaceId } = resolveMcpSpaceDir(options, args);
        const { store } = getWarmStore(spaceDir);
        const systemId = asOptionalString(args.system_id);
        const componentId = asOptionalString(args.component_id);
        const gapClass = asOptionalString(args.gap_class);
        const blockingOnly = asOptionalBool(args.blocking_only, false);
        const limit = asOptionalInt(args.limit, 1, 200, 50);
        const filter = {
          ...(systemId ? { system_id: systemId } : {}),
          ...(componentId ? { component_id: componentId } : {}),
          ...(gapClass ? { gap_class: gapClass as "expected" | "possible_pattern" | "unexpected_scanner" } : {}),
          ...(blockingOnly ? { blocking: true } : {}),
        };
        const summary = store.getGapSummary(filter);
        const gaps = store.queryGaps({ ...filter, limit });
        textOutput =
          format === "json"
            ? JSON.stringify({ workspace: workspaceId, summary, returned: gaps.length, gaps })
            : formatGapsMarkdown(summary, gaps, workspaceId);
      } else if (name === "groundwork_sql") {
        const { spaceDir, workspaceId } = resolveMcpSpaceDir(options, args);
        const { store } = getWarmStore(spaceDir);
        const showSchema = asOptionalBool(args.schema, false);
        if (showSchema) {
          const tables = querySchema(store);
          textOutput =
            format === "json"
              ? JSON.stringify({ workspace: workspaceId, tables })
              : formatSqlMarkdown({ tables }, workspaceId);
        } else {
          const sql = asOptionalString(args.sql);
          if (!sql) throw new Error("Provide 'sql' (SELECT query) or set 'schema: true'.");
          const limit = asOptionalInt(args.limit, 1, 500, 100);
          const result = querySql(store, sql, { limit });
          textOutput =
            format === "json"
              ? JSON.stringify({ workspace: workspaceId, ...result })
              : formatSqlMarkdown(result, workspaceId);
        }
      } else {
        throw new Error(`Unknown tool '${name}'.`);
      }

      return { content: [{ type: "text", text: truncateToolOutput(textOutput, maxChars) }] };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text", text: `Error: ${message}` }],
        isError: true,
      };
    }
  };

  const handler = ((req: JsonRpcRequest): JsonRpcResponse | null => {
    const id = req.id ?? null;
    const isNotification = req.id === undefined;

    if (req.method === "notifications/initialized" || req.method === "notifications/cancelled") {
      return null;
    }

    if (req.method === "initialize") {
      const clientVersion =
        typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : MCP_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: clientVersion,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: "groundwork",
            version: options.version,
          },
        },
      };
    }

    if (req.method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (req.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: MCP_TOOLS },
      };
    }

    if (req.method === "tools/call") {
      const toolName = asOptionalString(req.params?.name);
      if (!toolName) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Missing required params.name for tools/call." },
        };
      }
      const toolArgs =
        req.params?.arguments && typeof req.params.arguments === "object" && !Array.isArray(req.params.arguments)
          ? (req.params.arguments as Record<string, unknown>)
          : {};
      return {
        jsonrpc: "2.0",
        id,
        result: callTool(toolName, toolArgs),
      };
    }

    if (isNotification) {
      return null;
    }

    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: `Method not found: ${req.method}`,
      },
    };
  }) as McpHandler;

  return Object.assign(handler, { dispose });
}

export function startMcpServer(options: McpServerOptions): void {
  const handle = createMcpHandler(options);
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  const shutdown = () => {
    handle.dispose();
  };
  rl.on("close", shutdown);
  process.on("SIGINT", () => {
    shutdown();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    shutdown();
    process.exit(0);
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch (err) {
      const res: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
      process.stdout.write(`${JSON.stringify(res)}\n`);
      return;
    }

    const res = handle(parsed);
    if (res) {
      process.stdout.write(`${JSON.stringify(res)}\n`);
    }
  });
}
