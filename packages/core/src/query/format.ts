import type {
  StoredCitationRow,
  StoredCodeSymbolRow,
  StoredEdgeRow,
  StoredEntityRow,
  StoredGapRow,
  StoredStepRow,
} from "../store/sqlite-store.js";
import type {
  ContextPacket,
  FindQueryResult,
  ImpactQueryResult,
  OverviewQueryResult,
  SqlQueryResult,
  SqlTableSchema,
  SymbolQueryResult,
  TraceQueryResult,
} from "./index.js";

export interface FormattedSourceSlice {
  readonly citation: string;
  readonly repo_key: string;
  readonly file: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly symbol: string | null;
  readonly truncated: boolean;
  readonly content: string;
}

function cleanOneLine(text: string | null | undefined, maxLen = 160): string | undefined {
  if (!text) return undefined;
  const compact = text.replace(/\s+/g, " ").trim();
  if (!compact) return undefined;
  return compact.length > maxLen ? `${compact.slice(0, maxLen - 3)}...` : compact;
}

function parseEntityExtras(entity: StoredEntityRow): { does?: string; invariants?: string[]; tech?: string } {
  try {
    const raw = JSON.parse(entity.payload_json) as Record<string, unknown>;
    const does = typeof raw.does === "string" ? cleanOneLine(raw.does, 240) : undefined;
    const tech = typeof raw.tech === "string" ? raw.tech : undefined;
    const invariants = Array.isArray(raw.invariants)
      ? raw.invariants.filter((v): v is string => typeof v === "string").slice(0, 6)
      : undefined;
    return { does, invariants, tech };
  } catch {
    return {};
  }
}

function formatEdgeLine(e: StoredEdgeRow, dir: "out" | "in"): string {
  const peer = dir === "out" ? e.to_id : e.from_id;
  const arrow = dir === "out" ? "→" : "←";
  const via = e.via_entity_id ? ` via \`${e.via_entity_id}\`` : "";
  const label = e.label ? ` — ${cleanOneLine(e.label, 90)}` : "";
  return `- ${arrow} **${e.kind}** \`${peer}\`${via}${label}`;
}

function formatStepLine(st: StoredStepRow): string {
  const indent = st.parent_step_id ? "  " : "";
  const branch = st.branch_label ? `[${st.branch_label}] ` : "";
  const target = st.target_id ? ` → \`${st.target_id}\`` : "";
  let summary = "";
  try {
    const payload = JSON.parse(st.payload_json) as Record<string, unknown>;
    const desc =
      typeof payload.summary === "string"
        ? payload.summary
        : typeof payload.description === "string"
          ? payload.description
          : typeof payload.condition === "string"
            ? payload.condition
            : "";
    if (desc) summary = ` — ${cleanOneLine(desc, 100)}`;
  } catch {
    // ignore
  }
  return `${indent}- ${st.seq}. ${branch}**${st.effect_kind}**${target}${summary}`;
}

export function formatOverviewMarkdown(overview: OverviewQueryResult, workspaceId: string): string {
  const c = overview.counts;
  const lines: string[] = [];
  lines.push(`# Workspace Overview: \`${workspaceId}\``);
  lines.push(
    `**${c.systems}** systems · **${c.components}** components · **${c.endpoints}** endpoints · **${c.stores}** stores · **${c.topics}** topics · **${c.flows}** flows · **${c.capabilities}** capabilities · **${c.code_symbols}** code symbols (${c.code_edges} call edges)`,
  );

  if (overview.systems.length > 0) {
    lines.push("", "## Systems & Components");
    for (const sys of overview.systems) {
      const domain = sys.domain_id ? ` · ${sys.domain_id}` : "";
      const summary = cleanOneLine(sys.summary, 120);
      lines.push(`### ${sys.name} (\`${sys.id}\`${domain})`);
      if (summary) lines.push(summary);
      for (const comp of sys.components) {
        const kindTag = comp.kind ? ` [${comp.kind}]` : "";
        const compSum = cleanOneLine(comp.summary, 110);
        lines.push(`- **${comp.name}** (\`${comp.id}\`)${kindTag}${compSum ? ` — ${compSum}` : ""}`);
      }
      if (sys.stores.length > 0) {
        lines.push(`- _Stores:_ ${sys.stores.map((s) => `\`${s.id}\``).join(", ")}`);
      }
      if (sys.topics.length > 0) {
        lines.push(`- _Topics:_ ${sys.topics.map((t) => `\`${t.id}\``).join(", ")}`);
      }
    }
  }

  if (overview.system_connections.length > 0) {
    lines.push("", "## Key Cross-System Connections");
    for (const conn of overview.system_connections.slice(0, 20)) {
      lines.push(`- \`${conn.from}\` → \`${conn.to}\` (${conn.kinds.join(", ")} ×${conn.count})`);
    }
  }

  if (overview.initiatives.length > 0 || overview.capabilities.length > 0) {
    lines.push("", "## Initiatives & Capabilities");
    for (const init of overview.initiatives) {
      lines.push(`- **[Initiative]** ${init.name} (\`${init.id}\`)${init.status ? ` [${init.status}]` : ""}`);
    }
    for (const cap of overview.capabilities) {
      const sum = cleanOneLine(cap.summary, 100);
      lines.push(
        `- **[Capability]** ${cap.name} (\`${cap.id}\`)${cap.status ? ` [${cap.status}]` : ""}${sum ? ` — ${sum}` : ""}`,
      );
    }
  }

  if (overview.flows.length > 0) {
    lines.push("", "## Flows");
    for (const flow of overview.flows.slice(0, 15)) {
      const sum = cleanOneLine(flow.summary, 100);
      lines.push(`- **${flow.name}** (\`${flow.id}\`)${sum ? ` — ${sum}` : ""}`);
    }
  }

  if (overview.externals.length > 0) {
    lines.push("", "## External Systems");
    lines.push(overview.externals.slice(0, 20).map((e) => `\`${e.id}\``).join(", "));
  }

  return lines.join("\n");
}

export function formatFindMarkdown(
  result: FindQueryResult,
  workspaceId: string,
  symbolHits?: readonly StoredCodeSymbolRow[],
): string {
  const lines: string[] = [];
  lines.push(`# Search: "${result.query}" in \`${workspaceId}\``);
  if (result.hits.length === 0 && (!symbolHits || symbolHits.length === 0)) {
    lines.push("_No matching architecture entities or code symbols found._");
    return lines.join("\n");
  }

  if (result.hits.length > 0) {
    lines.push("", `## Architecture Matches (${result.hits.length})`);
    for (const hit of result.hits) {
      const scope = hit.component_id ?? hit.system_id;
      const scopeStr = scope ? ` · ${scope}` : "";
      const sum = cleanOneLine(hit.snippet, 110);
      lines.push(`- **[${hit.kind}]** ${hit.name} (\`${hit.id}\`${scopeStr})${sum ? ` — ${sum}` : ""}`);
    }
  }

  if (symbolHits && symbolHits.length > 0) {
    lines.push("", `## Code Symbol Matches (${symbolHits.length})`);
    for (const sym of symbolHits) {
      const sig = sym.signature ? ` — \`${cleanOneLine(sym.signature, 100)}\`` : "";
      lines.push(`- **[${sym.kind}]** \`${sym.name}\` (\`${sym.repo_key}:${sym.file}#L${sym.start_line}\`)${sig}`);
    }
  }

  return lines.join("\n");
}

export function formatExploreMarkdown(
  packet: ContextPacket,
  opts: {
    readonly workspaceId: string;
    readonly resolvedFromQuery?: string;
    readonly alternateMatches?: readonly { readonly id: string; readonly kind: string; readonly name: string }[];
    readonly citations?: readonly StoredCitationRow[];
    readonly sourceSlices?: readonly FormattedSourceSlice[];
  },
): string {
  const e = packet.entity;
  const extras = parseEntityExtras(e);
  const lines: string[] = [];

  lines.push(`# ${e.name} (\`${e.id}\`)`);
  const meta: string[] = [`kind: **${e.kind}**`];
  if (e.component_kind) meta.push(`type: ${e.component_kind}`);
  if (extras.tech) meta.push(`tech: ${extras.tech}`);
  if (e.system_id) meta.push(`system: \`${e.system_id}\``);
  if (e.component_id && e.component_id !== e.id) meta.push(`component: \`${e.component_id}\``);
  if (e.status) meta.push(`status: ${e.status}`);
  if (e.depth) meta.push(`depth: ${e.depth}`);
  lines.push(meta.join(" · "));

  if (opts.resolvedFromQuery) {
    lines.push(`_Resolved from query:_ "${opts.resolvedFromQuery}"`);
  }

  const summary = cleanOneLine(e.summary, 280);
  if (summary) lines.push("", summary);
  if (extras.does && extras.does !== summary) lines.push("", `**Does:** ${extras.does}`);
  if (extras.invariants && extras.invariants.length > 0) {
    lines.push("", "**Invariants:**", ...extras.invariants.map((inv) => `- ${cleanOneLine(inv, 180)}`));
  }

  const { outgoing, incoming } = packet.edges;
  if (outgoing.length > 0 || incoming.length > 0) {
    lines.push("", `## Connections (${outgoing.length} out, ${incoming.length} in)`);
    for (const edge of outgoing) lines.push(formatEdgeLine(edge, "out"));
    for (const edge of incoming) lines.push(formatEdgeLine(edge, "in"));
  }

  if (packet.steps && packet.steps.length > 0) {
    lines.push("", `## Execution Spine (${packet.steps.length} steps)`);
    for (const st of packet.steps) lines.push(formatStepLine(st));
  }

  if (packet.related_entities && packet.related_entities.length > 0) {
    lines.push("", `## Child / Related Entities (${packet.related_entities.length})`);
    for (const rel of packet.related_entities) {
      const relSum = cleanOneLine(rel.summary, 90);
      lines.push(`- **[${rel.kind}]** ${rel.name} (\`${rel.id}\`)${relSum ? ` — ${relSum}` : ""}`);
    }
  }

  if (packet.screens && packet.screens.length > 0) {
    lines.push("", `## UI Screens (${packet.screens.length})`);
    for (const sc of packet.screens) {
      lines.push(`- **${sc.title ?? sc.route ?? sc.file}** (${sc.framework ?? "ui"} · \`${sc.file}\`)`);
    }
  }

  if (packet.gaps && packet.gaps.length > 0) {
    lines.push("", `## Open Gaps (${packet.gaps.length})`);
    for (const g of packet.gaps.slice(0, 12)) {
      lines.push(`- [${g.blocking ? "BLOCKING" : g.severity}] \`${g.code}\`: ${cleanOneLine(g.message, 140)}`);
    }
  }

  if (opts.citations && opts.citations.length > 0) {
    lines.push("", `## Citations (${opts.citations.length})`);
    for (const c of opts.citations.slice(0, 12)) {
      const loc = c.code_file
        ? `${c.repo_key ?? ""}:${c.code_file}${c.start_line ? `#L${c.start_line}${c.end_line && c.end_line !== c.start_line ? `-${c.end_line}` : ""}` : ""}`
        : c.url_or_ref ?? c.model_file;
      const sym = c.symbol ? ` [${c.symbol}]` : "";
      const stale = c.status !== "fresh" ? ` (${c.status})` : "";
      lines.push(`- \`${loc}\`${sym}${stale}`);
    }
  }

  if (opts.sourceSlices && opts.sourceSlices.length > 0) {
    lines.push("", "## Source Slices");
    for (const slice of opts.sourceSlices) {
      const symTag = slice.symbol ? ` — \`${slice.symbol}\`` : "";
      const truncTag = slice.truncated ? " _(clamped)_" : "";
      lines.push(`### \`${slice.citation}\`${symTag}${truncTag}`, "```", slice.content, "```");
    }
  }

  if (opts.alternateMatches && opts.alternateMatches.length > 0) {
    lines.push(
      "",
      `_Other matches:_ ${opts.alternateMatches.map((m) => `\`${m.id}\` (${m.kind})`).join(", ")}`,
    );
  }

  if (packet.truncated) {
    lines.push("", `_Context trimmed to ~${packet.budget_tokens} token budget; pass a higher \`budget\` or narrower \`focus\` for more._`);
  }

  return lines.join("\n");
}

export function formatImpactMarkdown(result: ImpactQueryResult, workspaceId: string): string {
  const lines: string[] = [];
  const rootName = "missing" in result.root ? result.root.id : `${result.root.name} (\`${result.root.id}\`)`;
  lines.push(`# Blast Radius: ${rootName}`);
  lines.push(
    `workspace: \`${workspaceId}\` · direction: **${result.direction}** · max depth: ${result.depth} · **${result.impacted.length}** impacted entities across **${result.impacted_systems.length}** systems / **${result.impacted_components.length}** components`,
  );

  if (result.impacted_systems.length > 0) {
    lines.push("", `**Impacted systems:** ${result.impacted_systems.map((s) => `\`${s}\``).join(", ")}`);
  }
  if (result.impacted_components.length > 0) {
    lines.push(`**Impacted components:** ${result.impacted_components.slice(0, 25).map((c) => `\`${c}\``).join(", ")}`);
  }

  if (result.impacted.length === 0) {
    lines.push("", "_No upstream or downstream dependencies found._");
    return lines.join("\n");
  }

  const byDepth = new Map<number, (typeof result.impacted)[number][]>();
  for (const row of result.impacted) {
    const list = byDepth.get(row.depth) ?? [];
    list.push(row);
    byDepth.set(row.depth, list);
  }
  for (const hop of [...byDepth.keys()].sort((a, b) => a - b)) {
    const rows = byDepth.get(hop)!;
    lines.push("", `## Hop ${hop} (${rows.length})`);
    for (const r of rows.slice(0, 30)) {
      lines.push(
        `- **[${r.entity_kind ?? "entity"}]** ${r.entity_name ?? r.entity_id} (\`${r.entity_id}\`) via **${r.via_edge_kind}** from \`${r.from_id}\``,
      );
    }
    if (rows.length > 30) lines.push(`- _...and ${rows.length - 30} more at hop ${hop}_`);
  }

  return lines.join("\n");
}

export function formatTraceMarkdown(result: TraceQueryResult, workspaceId: string): string {
  const lines: string[] = [];
  const heading = result.to ? `\`${result.from}\` → \`${result.to}\`` : `Downstream from \`${result.from}\``;
  lines.push(`# Trace: ${heading} (\`${workspaceId}\`)`);

  if (!result.found || result.hops.length === 0) {
    lines.push("_No path found._");
    return lines.join("\n");
  }

  lines.push("", result.hops.map((h) => `\`${h.entity_id}\``).join(" → "));
  lines.push("");
  for (let i = 0; i < result.hops.length; i++) {
    const h = result.hops[i]!;
    const sum = cleanOneLine(h.summary, 110);
    lines.push(`${i + 1}. **[${h.kind ?? "entity"}]** ${h.name ?? h.entity_id} (\`${h.entity_id}\`)${sum ? ` — ${sum}` : ""}`);
    if (h.steps && h.steps.length > 0) {
      for (const st of h.steps.slice(0, 10)) {
        lines.push(`   ${formatStepLine(st)}`);
      }
    }
  }
  return lines.join("\n");
}

export function formatSymbolMarkdown(
  result: SymbolQueryResult,
  workspaceId: string,
  sourceSlice?: FormattedSourceSlice,
): string {
  const s = result.symbol;
  const lines: string[] = [];
  lines.push(`# Symbol: \`${s.name}\` (${s.kind})`);
  const meta = [
    `workspace: \`${workspaceId}\``,
    `location: \`${s.repo_key}:${s.file}#L${s.start_line}-${s.end_line}\``,
    `id: \`${s.id}\``,
  ];
  if (s.parent_class) meta.push(`class: \`${s.parent_class}\``);
  if (s.exported) meta.push("exported");
  lines.push(meta.join(" · "));

  if (s.signature) {
    lines.push("", `**Signature:** \`${s.signature}\``);
  }

  if (result.callers.length > 0) {
    lines.push("", `## Called By (${result.callers.length})`);
    for (const c of result.callers) {
      const name = c.caller_name ?? c.from_symbol;
      const via = c.resolved_via ? ` [${c.resolved_via}]` : "";
      lines.push(`- ← \`${name}\` at \`${c.repo_key}:${c.file}#L${c.line}\`${via}`);
    }
  }

  if (result.callees.length > 0) {
    lines.push("", `## Calls (${result.callees.length})`);
    for (const c of result.callees) {
      const target = c.target_name
        ? `\`${c.target_name}\` (\`${c.repo_key}:${c.target_file ?? c.file}#L${c.target_line ?? c.line}\`)`
        : `\`${c.to_name}\``;
      const via = c.resolved_via ? ` [${c.resolved_via}]` : "";
      lines.push(`- → ${target} (line ${c.line})${via}`);
    }
  }

  if (sourceSlice) {
    lines.push("", `## Source (\`${sourceSlice.citation}\`)`, "```", sourceSlice.content, "```");
  }

  if (result.alternate_matches && result.alternate_matches.length > 0) {
    lines.push(
      "",
      `_Other symbol matches:_ ${result.alternate_matches.map((m) => `\`${m.id}\` (${m.file}:${m.start_line})`).join(", ")}`,
    );
  }

  return lines.join("\n");
}

export function formatGapsMarkdown(
  summary: unknown,
  gaps: readonly StoredGapRow[],
  workspaceId: string,
): string {
  const lines: string[] = [];
  lines.push(`# Completeness Gaps in \`${workspaceId}\``);
  lines.push(`_Summary:_ \`${JSON.stringify(summary)}\``);
  if (gaps.length === 0) {
    lines.push("", "_No gaps matched the filter._");
    return lines.join("\n");
  }
  lines.push("", `## Gaps (${gaps.length} shown)`);
  for (const g of gaps) {
    const scope = g.component_id ?? g.system_id ?? g.subject_id;
    lines.push(
      `- [${g.blocking ? "BLOCKING" : g.severity}] **${g.code}** (${g.axis} · \`${scope}\`): ${cleanOneLine(g.message, 150)}`,
    );
  }
  return lines.join("\n");
}

export function formatSqlMarkdown(
  result: SqlQueryResult | { readonly tables: readonly SqlTableSchema[] },
  workspaceId: string,
): string {
  const lines: string[] = [];
  if ("tables" in result) {
    lines.push(`# SQLite Schema for \`${workspaceId}\``);
    for (const t of result.tables) {
      const cols = t.columns.map((c) => `${c.name}${c.pk ? " (PK)" : ""}`).join(", ");
      lines.push(`- **${t.name}** (${t.row_count} rows): ${cols}`);
    }
    return lines.join("\n");
  }

  lines.push(`# SQL Result (${result.row_count} rows${result.truncated ? ", truncated" : ""}) in \`${workspaceId}\``);
  if (result.rows.length === 0) {
    lines.push("_0 rows returned._");
    return lines.join("\n");
  }
  const cols = result.columns;
  lines.push("", `| ${cols.join(" | ")} |`, `| ${cols.map(() => "---").join(" | ")} |`);
  for (const row of result.rows) {
    const cells = cols.map((c) => {
      const val = row[c];
      if (val === null || val === undefined) return "";
      const str = typeof val === "string" ? val : JSON.stringify(val);
      return str.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 120);
    });
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}
