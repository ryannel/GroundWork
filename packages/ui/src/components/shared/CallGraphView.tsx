import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Database,
  ExternalLink,
  FileCode2,
  GitBranch,
  Globe,
  Layers,
  Network,
  Search,
  Send,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  CallGraphApiResponse,
  CallGraphEdgePayload,
  CallGraphLogicNodePayload,
  CallGraphSymbolPayload,
  ComponentCodeInfoPayload,
  SpacePayload,
} from "../../types";
import { buildGitHubUrl } from "./CodebaseGuideView";
import { InteractiveViewport } from "./InteractiveViewport";

interface Props {
  space: SpacePayload;
  codeInfo?: ComponentCodeInfoPayload;
  /** Component-level explorer vs single-trigger inline view inside EntrypointsExplorer */
  mode: "trigger" | "component";
  /** Trigger coordinates when mode === "trigger" */
  triggerFile?: string;
  triggerLine?: number;
  triggerSymbol?: string;
  /** Handler ID for surfacing `unreachable_step_effect` warnings from workspace check */
  handlerId?: string;
}

interface EffectLeafNode {
  readonly id: string;
  readonly kind: "http" | "publish" | "db_read" | "db_write";
  readonly label: string;
  readonly parentSymbolId: string;
  readonly line: number;
}

function isGeneratedStubSymbol(item: { name: string; file: string }): boolean {
  const file = item.file.toLowerCase();
  if (
    file.endsWith(".pb.go") ||
    file.includes("/genproto/") ||
    file.startsWith("genproto/") ||
    file.endsWith("_pb2.py") ||
    file.endsWith("_pb2_grpc.py") ||
    file.endsWith(".pb.ts") ||
    file.endsWith(".pb.js")
  ) {
    return true;
  }
  return /^_[A-Za-z0-9]+Service_.*_Handler$/.test(item.name);
}

function collectLeafEffects(
  symId: string,
  nodes: readonly CallGraphLogicNodePayload[] | undefined,
): EffectLeafNode[] {
  if (!nodes) return [];
  const out: EffectLeafNode[] = [];
  const seen = new Set<string>();
  const walk = (arr: readonly CallGraphLogicNodePayload[]) => {
    for (const n of arr) {
      if (n.kind === "http_call" && n.target) {
        const key = `http|${n.target}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ id: `${symId}::${key}`, kind: "http", label: n.target, parentSymbolId: symId, line: n.line });
        }
      } else if (n.kind === "publish" && n.target) {
        const key = `pub|${n.target}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ id: `${symId}::${key}`, kind: "publish", label: n.target, parentSymbolId: symId, line: n.line });
        }
      } else if (n.kind === "db_read" && n.target) {
        const key = `dbr|${n.target}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ id: `${symId}::${key}`, kind: "db_read", label: n.target, parentSymbolId: symId, line: n.line });
        }
      } else if (n.kind === "db_write" && n.target) {
        const key = `dbw|${n.target}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ id: `${symId}::${key}`, kind: "db_write", label: n.target, parentSymbolId: symId, line: n.line });
        }
      }
      if (n.then) walk(n.then);
      if (n.else) walk(n.else);
      if (n.finally) walk(n.finally);
      if (n.lanes) for (const l of n.lanes) walk(l);
    }
  };
  walk(nodes);
  return out;
}

function LogicTreePreview({
  nodes,
  depth = 0,
  onSelectSymbol,
  availableIds,
}: {
  nodes: readonly CallGraphLogicNodePayload[];
  depth?: number;
  onSelectSymbol?: (id: string) => void;
  availableIds?: ReadonlySet<string>;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingLeft: depth > 0 ? 14 : 0 }}>
      {nodes.map((n, idx) => {
        const badgeStyle: Record<string, { bg: string; fg: string; label: string }> = {
          if: { bg: "var(--surface-muted)", fg: "var(--text-muted)", label: "IF" },
          try: { bg: "var(--surface-muted)", fg: "var(--text-muted)", label: "TRY" },
          each: { bg: "var(--surface-muted)", fg: "var(--text-muted)", label: "EACH" },
          parallel: { bg: "var(--violet-soft)", fg: "var(--violet)", label: "PAR" },
          transaction: { bg: "var(--amber-soft)", fg: "var(--amber)", label: "TX" },
          http_call: { bg: "var(--accent-soft)", fg: "var(--accent)", label: "HTTP" },
          publish: { bg: "var(--violet-soft)", fg: "var(--violet)", label: "PUB" },
          db_read: { bg: "var(--teal-soft)", fg: "var(--teal)", label: "READ" },
          db_write: { bg: "var(--emerald-soft)", fg: "var(--emerald)", label: "WRITE" },
          call: { bg: "var(--surface-muted)", fg: "var(--text)", label: "CALL" },
          throw: { bg: "var(--rose-soft)", fg: "var(--rose)", label: "THROW" },
          return: { bg: "var(--amber-soft)", fg: "var(--amber)", label: "RET" },
        };
        const st = badgeStyle[n.kind] ?? { bg: "var(--surface-muted)", fg: "var(--text-muted)", label: n.kind.toUpperCase() };
        const canJump = n.kind === "call" && n.target && availableIds?.has(n.target) && onSelectSymbol;
        const shortTarget = n.target?.includes("::") ? n.target.split("::")[1] : n.target;

        return (
          <div key={`${n.kind}-${n.line}-${idx}`} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, lineHeight: 1.4 }}>
              <span
                className="mono"
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  padding: "1px 5px",
                  borderRadius: 4,
                  background: st.bg,
                  color: st.fg,
                  flexShrink: 0,
                }}
              >
                {st.label}
              </span>
              {canJump ? (
                <button
                  type="button"
                  onClick={() => onSelectSymbol(n.target!)}
                  className="mono"
                  style={{
                    border: "none",
                    background: "none",
                    padding: 0,
                    cursor: "pointer",
                    color: "var(--accent)",
                    fontSize: 12,
                    fontWeight: 600,
                    textDecoration: "underline",
                  }}
                  title={n.target}
                >
                  {shortTarget}
                </button>
              ) : (
                <span className="mono" style={{ color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {n.condition ?? shortTarget ?? ""}
                </span>
              )}
              <span className="mono" style={{ fontSize: 10.5, color: "var(--text-faint)", marginLeft: "auto", flexShrink: 0 }}>
                L{n.line}
              </span>
            </div>
            {n.then && n.then.length > 0 && (
              <LogicTreePreview nodes={n.then} depth={depth + 1} onSelectSymbol={onSelectSymbol} availableIds={availableIds} />
            )}
            {n.else && n.else.length > 0 && (
              <div style={{ paddingLeft: 14, borderLeft: "1px dashed var(--border-strong)" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", marginBottom: 2 }}>
                  {n.kind === "try" ? "CATCH" : "ELSE"}
                </div>
                <LogicTreePreview nodes={n.else} depth={0} onSelectSymbol={onSelectSymbol} availableIds={availableIds} />
              </div>
            )}
            {n.finally && n.finally.length > 0 && (
              <div style={{ paddingLeft: 14, borderLeft: "1px dashed var(--border-strong)" }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", marginBottom: 2 }}>FINALLY</div>
                <LogicTreePreview nodes={n.finally} depth={0} onSelectSymbol={onSelectSymbol} availableIds={availableIds} />
              </div>
            )}
            {n.lanes &&
              n.lanes.map((lane, li) => (
                <div key={li} style={{ paddingLeft: 14, borderLeft: "1px dashed var(--violet-border)" }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: "var(--violet)", marginBottom: 2 }}>LANE {li + 1}</div>
                  <LogicTreePreview nodes={lane} depth={0} onSelectSymbol={onSelectSymbol} availableIds={availableIds} />
                </div>
              ))}
          </div>
        );
      })}
    </div>
  );
}

function LayeredCallGraphSvg({
  subgraph,
  wrappersBySymbol,
  selectedId,
  onSelect,
}: {
  subgraph: NonNullable<CallGraphApiResponse["subgraph"]>;
  wrappersBySymbol: ReadonlyMap<string, { url_param_index: number; method_hint?: string }>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const layout = useMemo(() => {
    const NODE_W = 220;
    const NODE_H = 56;
    const LEAF_W = 210;
    const LEAF_H = 38;
    const COL_GAP = 86;
    const ROW_GAP = 18;
    const PAD = 32;

    const byDepth = new Map<number, CallGraphSymbolPayload[]>();
    let maxDepth = 0;
    for (const n of subgraph.nodes) {
      const d = subgraph.depth_by_symbol[n.id] ?? 0;
      if (d > maxDepth) maxDepth = d;
      const arr = byDepth.get(d) ?? [];
      arr.push(n);
      byDepth.set(d, arr);
    }

    // Collect effect leaf nodes attached to included symbols
    const leaves: EffectLeafNode[] = [];
    for (const n of subgraph.nodes) {
      leaves.push(...collectLeafEffects(n.id, subgraph.logic_by_symbol[n.id]));
    }

    const pos = new Map<string, { x: number; y: number; w: number; h: number }>();
    let maxY = PAD;

    for (let d = 0; d <= maxDepth; d++) {
      const col = byDepth.get(d) ?? [];
      const x = PAD + d * (NODE_W + COL_GAP);
      col.forEach((n, idx) => {
        const y = PAD + idx * (NODE_H + ROW_GAP);
        pos.set(n.id, { x, y, w: NODE_W, h: NODE_H });
        if (y + NODE_H > maxY) maxY = y + NODE_H;
      });
    }

    if (leaves.length > 0) {
      const leafX = PAD + (maxDepth + 1) * (NODE_W + COL_GAP);
      leaves.forEach((lf, idx) => {
        const y = PAD + idx * (LEAF_H + 12);
        pos.set(lf.id, { x: leafX, y, w: LEAF_W, h: LEAF_H });
        if (y + LEAF_H > maxY) maxY = y + LEAF_H;
      });
    }

    const totalCols = maxDepth + 1 + (leaves.length > 0 ? 1 : 0);
    const width = Math.max(560, PAD * 2 + totalCols * NODE_W + Math.max(0, totalCols - 1) * COL_GAP);
    const height = Math.max(260, maxY + PAD);

    return { pos, leaves, width, height };
  }, [subgraph]);

  const edgeColor = (via?: CallGraphEdgePayload["resolved_via"]) => {
    if (via === "di_interface") return "var(--amber)";
    if (via === "import") return "var(--accent)";
    return "var(--border-strong)";
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        minHeight: 460,
        height: Math.min(540, Math.max(460, layout.height + 40)),
        border: "1px solid var(--border)",
        borderRadius: 10,
        background: "var(--surface)",
        overflow: "hidden",
      }}
    >
      <InteractiveViewport
        bounds={{ minX: 0, minY: 0, width: layout.width, height: layout.height }}
        fitKey={`${subgraph.root_symbol_id}:${subgraph.nodes.length}`}
        maxFitZoom={1.05}
        style={{ flex: 1, height: "100%", minHeight: 460, border: "none", borderRadius: 0 }}
        svgDefs={
          <defs>
            <marker id="cg-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--text-faint)" />
            </marker>
            <marker id="cg-arrow-di" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--amber)" />
            </marker>
            <marker id="cg-arrow-imp" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--accent)" />
            </marker>
          </defs>
        }
      >
        <g>

          {/* Symbol -> Symbol edges */}
          {subgraph.edges.map((e, idx) => {
            if (!e.to_symbol) return null;
            const from = layout.pos.get(e.from_symbol);
            const to = layout.pos.get(e.to_symbol);
            if (!from || !to) return null;
            const x1 = from.x + from.w;
            const y1 = from.y + from.h / 2;
            const x2 = to.x;
            const y2 = to.y + to.h / 2;
            const dx = Math.max(36, Math.abs(x2 - x1) * 0.45);
            const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
            const isHighlighted = selectedId === e.from_symbol || selectedId === e.to_symbol;
            const stroke = edgeColor(e.resolved_via);
            const marker =
              e.resolved_via === "di_interface"
                ? "url(#cg-arrow-di)"
                : e.resolved_via === "import"
                  ? "url(#cg-arrow-imp)"
                  : "url(#cg-arrow)";
            const midX = (x1 + x2) / 2;
            const midY = (y1 + y2) / 2;

            return (
              <g key={`${e.from_symbol}-${e.to_symbol}-${e.line}-${idx}`}>
                <path
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isHighlighted ? 2.2 : 1.4}
                  strokeDasharray={e.resolved_via === "di_interface" ? "5 3" : undefined}
                  opacity={selectedId && !isHighlighted ? 0.35 : 0.9}
                  markerEnd={marker}
                />
                {e.resolved_via === "di_interface" && (
                  <g transform={`translate(${midX - 11}, ${midY - 8})`}>
                    <rect width={22} height={14} rx={4} fill="var(--amber-soft)" stroke="var(--amber)" strokeWidth={0.8} />
                    <text x={11} y={10} textAnchor="middle" fontSize={8.5} fontWeight={700} fill="var(--amber)">
                      DI
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Symbol -> Effect Leaf edges */}
          {layout.leaves.map((lf) => {
            const from = layout.pos.get(lf.parentSymbolId);
            const to = layout.pos.get(lf.id);
            if (!from || !to) return null;
            const x1 = from.x + from.w;
            const y1 = from.y + from.h / 2;
            const x2 = to.x;
            const y2 = to.y + to.h / 2;
            const dx = Math.max(30, Math.abs(x2 - x1) * 0.45);
            const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
            const isHighlighted = selectedId === lf.parentSymbolId;
            return (
              <path
                key={`e-${lf.id}`}
                d={d}
                fill="none"
                stroke={lf.kind === "http" ? "var(--accent)" : lf.kind === "publish" ? "var(--violet)" : "var(--teal)"}
                strokeWidth={isHighlighted ? 2 : 1.2}
                strokeDasharray="3 3"
                opacity={selectedId && !isHighlighted ? 0.35 : 0.85}
                markerEnd="url(#cg-arrow)"
              />
            );
          })}

          {/* Symbol Nodes */}
          {subgraph.nodes.map((n) => {
            const box = layout.pos.get(n.id);
            if (!box) return null;
            const isRoot = n.id === subgraph.root_symbol_id;
            const isSelected = n.id === selectedId;
            const isWrapper = wrappersBySymbol.has(n.id);
            const shortFile = n.file.split("/").slice(-2).join("/");
            const title = n.parent_class ? `${n.parent_class}.${n.name}` : n.name;

            return (
              <g
                key={n.id}
                transform={`translate(${box.x}, ${box.y})`}
                onClick={() => onSelect(n.id)}
                style={{ cursor: "pointer" }}
              >
                <rect
                  width={box.w}
                  height={box.h}
                  rx={8}
                  fill={isRoot ? "var(--accent-soft)" : isWrapper ? "var(--amber-soft)" : "var(--surface-elevated, var(--surface))"}
                  stroke={isSelected ? "var(--accent)" : isRoot ? "var(--accent)" : isWrapper ? "var(--amber)" : "var(--border-strong)"}
                  strokeWidth={isSelected ? 2.2 : isRoot ? 1.8 : 1.1}
                />
                <text
                  x={10}
                  y={21}
                  fontSize={12}
                  fontWeight={650}
                  fill="var(--text)"
                  style={{ fontFamily: "var(--font-mono, monospace)" }}
                >
                  {title.length > 26 ? `${title.slice(0, 25)}…` : title}
                </text>
                <text x={10} y={39} fontSize={10} fill="var(--text-faint)">
                  {shortFile.length > 28 ? `…${shortFile.slice(-27)}` : shortFile}:L{n.lines[0]}
                </text>
                {isRoot && (
                  <g transform={`translate(${box.w - 48}, 6)`}>
                    <rect width={40} height={14} rx={4} fill="var(--accent)" />
                    <text x={20} y={10} textAnchor="middle" fontSize={8} fontWeight={700} fill="#fff">
                      ENTRY
                    </text>
                  </g>
                )}
                {!isRoot && isWrapper && (
                  <g transform={`translate(${box.w - 58}, 6)`}>
                    <rect width={50} height={14} rx={4} fill="var(--amber)" />
                    <text x={25} y={10} textAnchor="middle" fontSize={8} fontWeight={700} fill="#fff">
                      WRAPPER
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Effect Leaf Nodes */}
          {layout.leaves.map((lf) => {
            const box = layout.pos.get(lf.id);
            if (!box) return null;
            const color =
              lf.kind === "http"
                ? { bg: "var(--accent-soft)", fg: "var(--accent)", tag: "HTTP" }
                : lf.kind === "publish"
                  ? { bg: "var(--violet-soft)", fg: "var(--violet)", tag: "PUB" }
                  : lf.kind === "db_write"
                    ? { bg: "var(--emerald-soft)", fg: "var(--emerald)", tag: "WRITE" }
                    : { bg: "var(--teal-soft)", fg: "var(--teal)", tag: "READ" };

            return (
              <g
                key={lf.id}
                transform={`translate(${box.x}, ${box.y})`}
                onClick={() => onSelect(lf.parentSymbolId)}
                style={{ cursor: "pointer" }}
              >
                <rect width={box.w} height={box.h} rx={19} fill={color.bg} stroke={color.fg} strokeWidth={1.1} />
                <text x={12} y={16} fontSize={8.5} fontWeight={800} fill={color.fg}>
                  {color.tag}
                </text>
                <text
                  x={12}
                  y={30}
                  fontSize={10.5}
                  fontWeight={600}
                  fill="var(--text)"
                  style={{ fontFamily: "var(--font-mono, monospace)" }}
                >
                  {lf.label.length > 26 ? `${lf.label.slice(0, 25)}…` : lf.label}
                </text>
              </g>
            );
          })}
        </g>
      </InteractiveViewport>
    </div>
  );
}

export function CallGraphView({
  space,
  codeInfo,
  mode,
  triggerFile,
  triggerLine,
  triggerSymbol,
  handlerId,
}: Props) {
  const [data, setData] = useState<CallGraphApiResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeRootSymbolId, setActiveRootSymbolId] = useState<string | undefined>(undefined);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [catalogFilter, setCatalogFilter] = useState<"all" | "logic" | "wrappers" | "di">("logic");

  const repoKey = codeInfo?.home_repo ?? "";
  const pkgRoot = codeInfo?.package_root?.path ?? "";

  // Reset root symbol override when switching entrypoints in trigger mode
  useEffect(() => {
    setActiveRootSymbolId(undefined);
    setSelectedNodeId(null);
  }, [triggerFile, triggerLine, triggerSymbol, repoKey]);

  useEffect(() => {
    if (!repoKey) {
      setData({ available: false, reason: "No source repository linked to this component." });
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);

    const params = new URLSearchParams({
      workspace: space.workspace.id,
      repo: repoKey,
      depth: "6",
    });
    if (space.project_id) params.set("project", space.project_id);
    if (pkgRoot) params.set("pkgRoot", pkgRoot);
    if (activeRootSymbolId) {
      params.set("symbolId", activeRootSymbolId);
    } else if (mode === "trigger" && triggerFile) {
      params.set("file", triggerFile);
      if (triggerLine) params.set("line", String(triggerLine));
      if (triggerSymbol) params.set("symbol", triggerSymbol);
    }

    fetch(`/api/call-graph?${params.toString()}`)
      .then((r) => r.json())
      .then((json: CallGraphApiResponse) => {
        if (cancelled) return;
        setData(json);
        if (json.subgraph?.root_symbol_id) {
          setSelectedNodeId(json.subgraph.root_symbol_id);
        } else if (mode === "component" && !activeRootSymbolId && json.symbol_catalog?.length) {
          // Auto-select top non-generated business handler/symbol in component explorer
          const preferred =
            json.symbol_catalog.find((s) => !isGeneratedStubSymbol(s) && s.has_logic) ??
            json.symbol_catalog.find((s) => !isGeneratedStubSymbol(s)) ??
            json.symbol_catalog[0]!;
          setActiveRootSymbolId(preferred.id);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [space.workspace.id, space.project_id, repoKey, pkgRoot, mode, triggerFile, triggerLine, triggerSymbol, activeRootSymbolId]);

  const wrappersBySymbol = useMemo(() => {
    const m = new Map<string, { url_param_index: number; method_hint?: string }>();
    for (const w of data?.wrappers ?? []) {
      m.set(w.symbol_id, { url_param_index: w.url_param_index, method_hint: w.method_hint });
    }
    return m;
  }, [data?.wrappers]);

  const unreachableProblems = useMemo(() => {
    if (!handlerId) return [];
    const problems = (space as { readonly problems?: readonly { readonly code: string; readonly entity_id?: string; readonly message: string }[] }).problems ?? [];
    return problems.filter(
      (p) => p.code === "unreachable_step_effect" && (p.entity_id === handlerId || p.entity_id?.startsWith(`${handlerId}#`)),
    );
  }, [space, handlerId]);

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.symbol_catalog ?? []).filter((item) => {
      if (!q && catalogFilter !== "all" && isGeneratedStubSymbol(item)) return false;
      if (catalogFilter === "logic" && !item.has_logic) return false;
      if (catalogFilter === "wrappers" && !item.is_wrapper) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.file.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data?.symbol_catalog, search, catalogFilter]);

  if (loading && !data) {
    return (
      <div className="section-card" style={{ padding: 20, color: "var(--text-faint)", fontSize: 13 }}>
        Loading call graph…
      </div>
    );
  }

  if (error) {
    return (
      <div className="section-card" style={{ padding: 16, color: "var(--rose)", fontSize: 13 }}>
        Failed to load call graph: {error}
      </div>
    );
  }

  if (!data?.available) {
    return (
      <div className="section-card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, fontSize: 13.5 }}>
          <Network size={15} color="var(--text-faint)" />
          Call Graph Not Available Yet
        </div>
        <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
          {data?.reason ?? "Internal function call data has not been indexed for this service yet."}
        </div>
      </div>
    );
  }

  const subgraph = data.subgraph;
  const selectedSym = subgraph?.nodes.find((n) => n.id === selectedNodeId) ?? subgraph?.nodes[0];
  const availableSubgraphIds = new Set(subgraph?.nodes.map((n) => n.id) ?? []);
  const selectedLogic = selectedSym ? subgraph?.logic_by_symbol[selectedSym.id] : undefined;
  const selectedGhUrl = selectedSym ? buildGitHubUrl(codeInfo, selectedSym.file, "blob") : null;

  const renderGraphAndInspector = () => (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Reachability Audit Banner (if any unreachable_step_effect warnings exist on this handler) */}
      {unreachableProblems.length > 0 && (
        <div
          style={{
            padding: "10px 12px",
            borderRadius: 8,
            background: "var(--amber-soft)",
            border: "1px solid var(--amber-border, var(--amber))",
            display: "flex",
            flexDirection: "column",
            gap: 5,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 650, color: "var(--amber)" }}>
            <AlertTriangle size={14} />
            {unreachableProblems.length} modeled step{unreachableProblems.length === 1 ? "" : "s"} not reachable from this trigger in AST call graph
          </div>
          {unreachableProblems.map((p, i) => (
            <div key={i} style={{ fontSize: 12, color: "var(--text-muted)", paddingLeft: 20 }}>
              • {p.message}
            </div>
          ))}
        </div>
      )}

      {!subgraph ? (
        <div className="section-card" style={{ padding: 16, fontSize: 12.5, color: "var(--text-faint)" }}>
          {mode === "trigger"
            ? `No function matched ${triggerFile ?? "this entrypoint"}${triggerLine ? `:L${triggerLine}` : ""}.`
            : "Select a function from the left rail to trace its internal calls."}
        </div>
      ) : (
        <>
          {/* Reachable Effects Summary Bar */}
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11.5 }}>
            <span className="badge indigo">
              <Network size={11} /> {subgraph.nodes.length} function{subgraph.nodes.length === 1 ? "" : "s"} · {subgraph.edges.length} call{subgraph.edges.length === 1 ? "" : "s"}
            </span>
            {subgraph.reachable_http_keys.length > 0 && (
              <span className="badge teal">
                <Globe size={11} /> {subgraph.reachable_http_keys.length} reachable HTTP
              </span>
            )}
            {subgraph.reachable_publish_channels.length > 0 && (
              <span className="badge" style={{ background: "var(--violet-soft)", color: "var(--violet)" }}>
                <Send size={11} /> {subgraph.reachable_publish_channels.length} publish
              </span>
            )}
            {unreachableProblems.length === 0 && mode === "trigger" && handlerId && (
              <span className="badge emerald">
                <CheckCircle2 size={11} /> Modeled calls verified reachable
              </span>
            )}
            {subgraph.truncated && <span className="badge amber">Truncated at 80 symbols</span>}
            {activeRootSymbolId && mode === "trigger" && (
              <button
                type="button"
                className="secondary-btn"
                style={{ marginLeft: "auto", padding: "2px 8px", fontSize: 11 }}
                onClick={() => setActiveRootSymbolId(undefined)}
              >
                Reset to Entrypoint
              </button>
            )}
          </div>

          {/* Interactive Layered DAG */}
          <LayeredCallGraphSvg
            subgraph={subgraph}
            wrappersBySymbol={wrappersBySymbol}
            selectedId={selectedSym?.id ?? null}
            onSelect={(id) => setSelectedNodeId(id)}
          />

          {/* Selected Symbol Inspector */}
          {selectedSym && (
            <div className="section-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <FileCode2 size={14} color="var(--accent)" />
                  <span className="mono" style={{ fontSize: 13, fontWeight: 700 }}>
                    {selectedSym.parent_class ? `${selectedSym.parent_class}.${selectedSym.name}` : selectedSym.name}
                  </span>
                  <span className="badge">{selectedSym.kind}</span>
                  {wrappersBySymbol.has(selectedSym.id) && (
                    <span className="badge amber">
                      HTTP Wrapper · arg[{wrappersBySymbol.get(selectedSym.id)!.url_param_index}]
                    </span>
                  )}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {selectedSym.id !== subgraph.root_symbol_id && (
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: "2px 8px", fontSize: 11 }}
                      onClick={() => setActiveRootSymbolId(selectedSym.id)}
                    >
                      Trace from here <ArrowRight size={11} />
                    </button>
                  )}
                  {selectedGhUrl ? (
                    <a
                      href={`${selectedGhUrl}#L${selectedSym.lines[0]}`}
                      target="_blank"
                      rel="noreferrer"
                      className="entity-link neutral mono"
                      style={{ fontSize: 11.5 }}
                    >
                      {selectedSym.file}:L{selectedSym.lines[0]}-{selectedSym.lines[1]} <ExternalLink size={10} />
                    </a>
                  ) : (
                    <span className="mono" style={{ fontSize: 11.5, color: "var(--text-faint)" }}>
                      {selectedSym.file}:L{selectedSym.lines[0]}-{selectedSym.lines[1]}
                    </span>
                  )}
                </div>
              </div>

              {/* DI Fields */}
              {selectedSym.di_fields && Object.keys(selectedSym.di_fields).length > 0 && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 11.5 }}>
                  <span style={{ color: "var(--text-faint)", fontWeight: 600 }}>DI Dependencies:</span>
                  {Object.entries(selectedSym.di_fields).map(([field, typeName]) => (
                    <span key={field} className="badge amber mono" style={{ fontSize: 11 }}>
                      {field}: {typeName}
                    </span>
                  ))}
                </div>
              )}

              {/* Callers of root */}
              {selectedSym.id === subgraph.root_symbol_id && subgraph.callers_of_root.length > 0 && (
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 11.5 }}>
                  <span style={{ color: "var(--text-faint)", fontWeight: 600 }}>Called by:</span>
                  {subgraph.callers_of_root.slice(0, 8).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className="badge mono"
                      style={{ cursor: "pointer", border: "1px solid var(--border)" }}
                      onClick={() => setActiveRootSymbolId(c.id)}
                    >
                      {c.parent_class ? `${c.parent_class}.${c.name}` : c.name}
                    </button>
                  ))}
                </div>
              )}

              {/* Extracted Control Flow */}
              {selectedLogic && selectedLogic.length > 0 ? (
                <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-faint)", marginBottom: 6 }}>
                    Execution Steps &amp; Side Effects
                  </div>
                  <LogicTreePreview
                    nodes={selectedLogic}
                    onSelectSymbol={(id) => setSelectedNodeId(id)}
                    availableIds={availableSubgraphIds}
                  />
                </div>
              ) : (
                <div style={{ fontSize: 12, color: "var(--text-faint)" }}>
                  No outbound calls, database operations, or control-flow branches detected in this function.
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );

  // Trigger inline mode (embedded in EntrypointsExplorer)
  if (mode === "trigger") {
    return renderGraphAndInspector();
  }

  // Component-level Call Graph Explorer mode (EntityDetailPage tab)
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)", lineHeight: 1.5 }}>
        Shows how incoming requests call internal functions and helper modules inside this service.
      </p>

      {/* Stats KPI Strip */}
      {data.stats && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10 }}>
          <div className="stat-card">
            <div className="stat-label"><Cpu size={12} /> Functions &amp; Methods</div>
            <div className="stat-value">{data.stats.symbols_count.toLocaleString()}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label"><GitBranch size={12} /> Internal Calls</div>
            <div className="stat-value">{data.stats.edges_count.toLocaleString()}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label"><Layers size={12} /> Interface Bindings</div>
            <div className="stat-value">{data.stats.di_edges_count.toLocaleString()}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label"><Globe size={12} /> HTTP Clients</div>
            <div className="stat-value">{data.stats.wrappers_count.toLocaleString()}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label"><Zap size={12} /> Traced Request Flows</div>
            <div className="stat-value">{data.stats.logic_symbols_count.toLocaleString()}</div>
          </div>
        </div>
      )}

      {/* Split Explorer: Left Symbol/Wrapper/DI Rail + Right Live Call Graph */}
      <div style={{ display: "grid", gridTemplateColumns: "310px minmax(0, 1fr)", gap: 16, alignItems: "start" }}>
        <div className="section-card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10, maxHeight: 680 }}>
          <div style={{ position: "relative" }}>
            <Search size={13} style={{ position: "absolute", left: 9, top: 9, color: "var(--text-faint)" }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter functions or files…"
              style={{
                width: "100%",
                padding: "6px 8px 6px 28px",
                fontSize: 12,
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--surface)",
                color: "var(--text)",
              }}
            />
          </div>

          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            {(
              [
                ["logic", "Traced Flows"],
                ["wrappers", `HTTP Clients (${data.wrappers?.length ?? 0})`],
                ["di", `Interfaces (${data.di_bindings?.length ?? 0})`],
                ["all", "All"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`icon-btn ${catalogFilter === k ? "active" : ""}`}
                style={{ fontSize: 11, padding: "3px 7px" }}
                onClick={() => setCatalogFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>

          <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 3, paddingRight: 2 }}>
            {catalogFilter === "di" ? (
              (data.di_bindings ?? []).length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-faint)", padding: 8 }}>No DI interface bindings detected.</div>
              ) : (
                (data.di_bindings ?? [])
                  .filter(
                    (b) =>
                      !search.trim() ||
                      b.interface_name.toLowerCase().includes(search.toLowerCase()) ||
                      b.class_name.toLowerCase().includes(search.toLowerCase()),
                  )
                  .map((b, idx) => (
                    <div
                      key={`${b.interface_name}-${b.class_name}-${idx}`}
                      style={{
                        padding: "7px 8px",
                        borderRadius: 6,
                        border: "1px solid var(--border)",
                        fontSize: 11.5,
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span className="mono" style={{ fontWeight: 600, color: "var(--amber)" }}>
                          {b.interface_name}
                        </span>
                        <span className="badge" style={{ fontSize: 10 }}>{b.edges_count} calls</span>
                      </div>
                      <div className="mono" style={{ color: "var(--text)", fontSize: 11 }}>
                        → {b.class_name}
                      </div>
                      <div className="mono" style={{ color: "var(--text-faint)", fontSize: 10 }}>
                        {b.file}
                      </div>
                    </div>
                  ))
              )
            ) : filteredCatalog.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-faint)", padding: 8 }}>No matching symbols.</div>
            ) : (
              filteredCatalog.map((item) => {
                const isActive = subgraph?.root_symbol_id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`ep-rail-item ${isActive ? "active" : ""}`}
                    onClick={() => setActiveRootSymbolId(item.id)}
                    style={{ textAlign: "left", padding: "6px 8px" }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        className="mono"
                        style={{
                          fontSize: 11.5,
                          fontWeight: isActive ? 700 : 500,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.name}
                      </div>
                      <div className="mono" style={{ fontSize: 10, color: "var(--text-faint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {item.file.split("/").slice(-2).join("/")}:L{item.lines[0]}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                      {item.is_wrapper && <span className="badge amber" style={{ fontSize: 9.5, padding: "1px 4px" }}>HTTP</span>}
                      <span style={{ fontSize: 10, color: "var(--text-faint)", fontVariantNumeric: "tabular-nums" }}>
                        {item.out_degree}→
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div style={{ minWidth: 0 }}>{renderGraphAndInspector()}</div>
      </div>
    </div>
  );
}
