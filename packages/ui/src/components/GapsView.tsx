import { spaceQuery } from "../api";
import { AlertTriangle, ArrowDown, ArrowRight, ArrowUp, CheckCircle2, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { QUALITY_LAYERS, type QualityLayer } from "@groundwork/schema/gap-ledger";
import type { SpacePayload } from "../types";
import { EntityLink } from "./shared/EntityLink";

type QualityView = Pick<SpacePayload, "completeness" | "gaps" | "quality" | "project_id"> & {
  workspace: Pick<SpacePayload["workspace"], "id">;
};

interface Props {
  space: QualityView;
  onOpenEntity: (entityId: string, tab?: string) => void;
}

type ActiveSection = "quality" | "gaps" | "ledger";
type LedgerSortKey = "accounted_pct" | "unpromoted_observed_edges" | "component_id" | "depth";

function pctTone(pct: number): "emerald" | "amber" | "rose" {
  if (pct >= 90) return "emerald";
  if (pct >= 50) return "amber";
  return "rose";
}

function pctColor(pct: number): string {
  if (pct >= 90) return "var(--emerald)";
  if (pct >= 50) return "var(--amber)";
  return "var(--rose)";
}

/**
 * 2026 Completeness Scorecard & Gaps Triage Queue (Backstage Scorecard / Linear Triage pattern):
 * Visualizes 3-axis completeness (Accounted Coverage, Modeling Depth, Explicit Gaps)
 * with filterable gap categories, worst-first sortable component ledger, and direct deep-links.
 */
export function GapsView({ space, onOpenEntity }: Props) {
  const [section, setSection] = useState<ActiveSection>(space.quality ? "quality" : space.gaps.length > 0 ? "gaps" : "ledger");
  const [layer, setLayer] = useState<QualityLayer>("scanner_error");
  const [page, setPage] = useState(0);
  const pageSize = 25;
  const [remotePage, setRemotePage] = useState<{ key: string; rows: { id: string; blocking: boolean; message: string; action: string }[]; error?: string }>();
  const params = new URLSearchParams({ workspace: space.workspace.id, layer, limit: String(pageSize), offset: String(page * pageSize) });
  if (space.project_id) params.set("project", space.project_id);
  const pageKey = params.toString();
  useEffect(() => {
    if (section !== "quality" || !space.quality || space.quality.findings) return;
    const controller = new AbortController();
    fetch(`/api/gaps?${pageKey}`, { signal: controller.signal }).then(async res => {
      if (!res.ok) throw new Error(`Could not load findings (HTTP ${res.status}).`);
      const result = await res.json() as { gaps: { id: string; blocking: number; message: string; remediation_json: string }[] };
      if (!controller.signal.aborted) setRemotePage({ key: pageKey, rows: result.gaps.map(g => ({
        id: g.id, blocking: Boolean(g.blocking), message: g.message, action: (JSON.parse(g.remediation_json ?? "null") as { summary?: string } | null)?.summary ?? "",
      })) });
    }).catch(err => {
      if (!controller.signal.aborted) setRemotePage({ key: pageKey, rows: [], error: String(err) });
    });
    return () => controller.abort();
  }, [pageKey, section, space.quality]);
  const resultPage = remotePage?.key === pageKey ? remotePage : undefined;
  const findings = space.quality?.findings?.filter(f => f.layer === layer).slice(page * pageSize, (page + 1) * pageSize) ?? resultPage?.rows;
  const [kindFilter, setKindFilter] = useState("ALL");
  const [query, setQuery] = useState("");
  const [ledgerQuery, setLedgerQuery] = useState("");
  const [depthFilter, setDepthFilter] = useState("ALL");
  const [ledgerExpanded, setLedgerExpanded] = useState(false);
  const [sortKey, setSortKey] = useState<LedgerSortKey>("accounted_pct");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const depthCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of space.completeness.components) {
      counts.set(c.depth, (counts.get(c.depth) ?? 0) + 1);
    }
    return counts;
  }, [space.completeness.components]);

  const coverageBuckets = useMemo(() => {
    let high = 0;
    let mid = 0;
    let low = 0;
    for (const c of space.completeness.components) {
      if (c.accounted_pct >= 90) high++;
      else if (c.accounted_pct >= 50) mid++;
      else low++;
    }
    return { high, mid, low, total: space.completeness.components.length };
  }, [space.completeness.components]);

  const filteredComponents = useMemo(() => {
    const q = ledgerQuery.trim().toLowerCase();
    const list = space.completeness.components.filter((c) => {
      if (depthFilter !== "ALL" && c.depth !== depthFilter) return false;
      if (!q) return true;
      return c.component_id.toLowerCase().includes(q) || c.depth.toLowerCase().includes(q);
    });
    const dir = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortKey === "accounted_pct") {
        if (a.accounted_pct !== b.accounted_pct) return (a.accounted_pct - b.accounted_pct) * dir;
        if (a.unpromoted_observed_edges !== b.unpromoted_observed_edges) {
          return b.unpromoted_observed_edges - a.unpromoted_observed_edges;
        }
        return a.component_id.localeCompare(b.component_id);
      }
      if (sortKey === "unpromoted_observed_edges") {
        if (a.unpromoted_observed_edges !== b.unpromoted_observed_edges) {
          return (a.unpromoted_observed_edges - b.unpromoted_observed_edges) * dir;
        }
        return a.accounted_pct - b.accounted_pct;
      }
      if (sortKey === "depth") {
        const cmp = a.depth.localeCompare(b.depth);
        return cmp !== 0 ? cmp * dir : a.accounted_pct - b.accounted_pct;
      }
      return a.component_id.localeCompare(b.component_id) * dir;
    });
  }, [space.completeness.components, ledgerQuery, depthFilter, sortKey, sortDir]);

  const DEFAULT_LEDGER_LIMIT = 20;
  const visibleComponents =
    ledgerExpanded || ledgerQuery.trim().length > 0 || depthFilter !== "ALL"
      ? filteredComponents
      : filteredComponents.slice(0, DEFAULT_LEDGER_LIMIT);

  const kinds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of space.gaps) {
      counts.set(g.kind, (counts.get(g.kind) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [space.gaps]);

  const filteredGaps = useMemo(() => {
    const q = query.trim().toLowerCase();
    return space.gaps.filter((g) => {
      if (kindFilter !== "ALL" && g.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        g.entity_id.toLowerCase().includes(q) ||
        g.detail.toLowerCase().includes(q) ||
        g.kind.toLowerCase().includes(q)
      );
    });
  }, [space.gaps, kindFilter, query]);

  const avgAccounted = useMemo(() => {
    const comps = space.completeness.components;
    if (comps.length === 0) return 100;
    const sum = comps.reduce((a, c) => a + c.accounted_pct, 0);
    return Math.round(sum / comps.length);
  }, [space.completeness.components]);

  const toggleSort = (key: LedgerSortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "unpromoted_observed_edges" ? "desc" : "asc");
    }
  };

  const renderSortIcon = (key: LedgerSortKey) => {
    if (sortKey !== key) return null;
    return sortDir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />;
  };

  const totalComps = space.completeness.components.length;
  const fullCount = depthCounts.get("full") ?? 0;
  const contractCount = depthCounts.get("contract-only") ?? 0;
  const moduleCount = depthCounts.get("module-boundary") ?? 0;

  return (
    <div className="studio-content" style={{ flex: 1 }}>
      <div style={{ maxWidth: 1220, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
          <div>
            <h2 style={{ margin: "0 0 4px 0", fontSize: 20, fontWeight: 700, letterSpacing: "-0.02em" }}>
              Completeness &amp; Gaps
            </h2>
            <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
              Provable accounting across repositories, package roots, and code/spec surfaces. Every unknown is tracked explicitly.
            </p>
          </div>
          <div className="pill-group">
            {space.quality && <button className={`icon-btn ${section === "quality" ? "active" : ""}`} onClick={() => setSection("quality")}>Quality findings</button>}
            <button
              type="button"
              className={`icon-btn ${section === "gaps" ? "active" : ""}`}
              onClick={() => setSection("gaps")}
            >
              Explicit Gaps ({space.gaps.length})
            </button>
            <button
              type="button"
              className={`icon-btn ${section === "ledger" ? "active" : ""}`}
              onClick={() => setSection("ledger")}
            >
              Component Ledger ({totalComps})
            </button>
          </div>
        </div>

        {/* Symmetric 4-up Scorecard Strip */}
        <div className="stat-strip-4">
          <div className="stat-card">
            <div className="stat-label">Accounted Coverage</div>
            <div className="stat-value" style={{ color: pctColor(avgAccounted) }}>
              {avgAccounted}%
            </div>
            <div
              style={{
                marginTop: 8,
                height: 6,
                borderRadius: 99,
                background: "var(--surface-muted)",
                overflow: "hidden",
                display: "flex",
                gap: 1,
              }}
              title={`${coverageBuckets.high} ≥90% · ${coverageBuckets.mid} 50–89% · ${coverageBuckets.low} <50%`}
            >
              {coverageBuckets.total > 0 && (
                <>
                  {coverageBuckets.high > 0 && (
                    <div style={{ width: `${(coverageBuckets.high / coverageBuckets.total) * 100}%`, background: "var(--emerald)" }} />
                  )}
                  {coverageBuckets.mid > 0 && (
                    <div style={{ width: `${(coverageBuckets.mid / coverageBuckets.total) * 100}%`, background: "var(--amber)" }} />
                  )}
                  {coverageBuckets.low > 0 && (
                    <div style={{ width: `${(coverageBuckets.low / coverageBuckets.total) * 100}%`, background: "var(--rose)" }} />
                  )}
                </>
              )}
            </div>
            <div style={{ marginTop: 6, fontSize: 11, color: "var(--text-faint)", fontVariantNumeric: "tabular-nums" }}>
              {coverageBuckets.high} high · {coverageBuckets.mid} partial · {coverageBuckets.low} low
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-label">Component Depth</div>
            <div className="stat-value" style={{ color: "var(--text)" }}>
              {totalComps}
            </div>
            <div
              style={{
                marginTop: 8,
                height: 6,
                borderRadius: 99,
                background: "var(--surface-muted)",
                overflow: "hidden",
                display: "flex",
                gap: 1,
              }}
              title={`Full: ${fullCount} · Contract: ${contractCount} · Module: ${moduleCount}`}
            >
              {totalComps > 0 && (
                <>
                  {fullCount > 0 && <div style={{ width: `${(fullCount / totalComps) * 100}%`, background: "var(--emerald)" }} />}
                  {contractCount > 0 && <div style={{ width: `${(contractCount / totalComps) * 100}%`, background: "var(--accent)" }} />}
                  {moduleCount > 0 && <div style={{ width: `${(moduleCount / totalComps) * 100}%`, background: "var(--teal)" }} />}
                </>
              )}
            </div>
            <div style={{ marginTop: 6, fontSize: 11, color: "var(--text-faint)", fontVariantNumeric: "tabular-nums" }}>
              {fullCount} full · {contractCount} contract{moduleCount > 0 ? ` · ${moduleCount} module` : ""}
              {space.completeness.summary.stub_systems > 0 && ` · ${space.completeness.summary.stub_systems} stub sys`}
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-label">Unaccounted Surfaces</div>
            <div
              className="stat-value"
              style={{ color: space.completeness.summary.total_unaccounted_surfaces === 0 ? "var(--emerald)" : "var(--amber)" }}
            >
              {space.completeness.summary.total_unaccounted_surfaces}
            </div>
            <div style={{ marginTop: 6, fontSize: 11, color: "var(--text-faint)" }}>
              {space.completeness.summary.total_unaccounted_surfaces === 0
                ? "All scanned surfaces modeled"
                : "Routes, jobs, or handlers pending review"}
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-label">Open Model Gaps</div>
            <div
              className="stat-value"
              style={{ color: space.gaps.length === 0 ? "var(--emerald)" : "var(--amber)" }}
            >
              {space.gaps.length}
            </div>
            <div style={{ marginTop: 6, fontSize: 11, color: "var(--text-faint)" }}>
              {kinds.length > 0 ? `Top: ${kinds[0]![0]} (${kinds[0]![1]})` : "Zero open gaps"}
            </div>
          </div>
        </div>

        {section === "quality" && space.quality && (
          <section className="section-card">
            <div className="pill-group" style={{ flexWrap: "wrap" }}>
              {(Object.keys(QUALITY_LAYERS) as QualityLayer[]).map(key => (
                <button key={key} aria-pressed={key === layer} className={`icon-btn ${key === layer ? "active" : ""}`}
                  onClick={() => { setLayer(key); setPage(0); }}>
                  {QUALITY_LAYERS[key]} ({space.quality!.counts[key].total})
                </button>
              ))}
            </div>
            <p>{space.quality.counts[layer].blocking} blocking · {space.quality.counts[layer].total} total</p>
            {resultPage?.error && <p role="alert">{resultPage.error}</p>}
            {!findings && <p role="status">Loading findings…</p>}
            {findings?.map(f => (
              <details key={f.id} style={{ padding: "8px 0", borderTop: "1px solid var(--border)" }}>
                <summary style={{ cursor: "pointer" }}>{f.blocking && <strong>Blocking · </strong>}{f.message}</summary>
                <p>{f.action}</p>
              </details>
            ))}
            {page > 0 && <button className="icon-btn" onClick={() => setPage(page - 1)}>Previous 25</button>}
            {(page + 1) * pageSize < space.quality.counts[layer].total && <button className="icon-btn" onClick={() => setPage(page + 1)}>Next 25</button>}
          </section>
        )}

        {/* Active Tab: Explicit Gaps Triage Queue */}
        {section === "gaps" && (
          <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
            <div
              style={{
                padding: "10px 14px",
                background: "var(--surface-elevated)",
                borderBottom: "1px solid var(--border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="section-title" style={{ margin: 0 }}>Explicit Gaps ({filteredGaps.length})</span>
                {kinds.length > 0 && (
                  <div className="pill-group" style={{ boxShadow: "none" }}>
                    <button className={`icon-btn ${kindFilter === "ALL" ? "active" : ""}`} onClick={() => setKindFilter("ALL")}>
                      All ({space.gaps.length})
                    </button>
                    {kinds.map(([k, cnt]) => (
                      <button
                        key={k}
                        className={`icon-btn ${kindFilter === k ? "active" : ""}`}
                        onClick={() => setKindFilter(k)}
                      >
                        {k} ({cnt})
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {space.gaps.length > 0 && (
                <div style={{ position: "relative", minWidth: 210 }}>
                  <Search size={13} style={{ position: "absolute", left: 9, top: 8.5, color: "var(--text-faint)" }} />
                  <input
                    className="search-input"
                    style={{ width: "100%", paddingLeft: 28, height: 30 }}
                    placeholder="Filter gaps…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
              )}
            </div>

            {filteredGaps.length === 0 ? (
              <div style={{ padding: 18, display: "flex", alignItems: "center", gap: 8, color: "var(--emerald)", fontSize: 13, fontWeight: 600 }}>
                <CheckCircle2 size={16} />
                {space.gaps.length === 0
                  ? "Zero open model gaps — 100% of scanned surfaces and owners are accounted for."
                  : "No gaps match the current filter."}
              </div>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table className="gw-table">
                  <thead>
                    <tr>
                      <th>Kind</th>
                      <th>Entity</th>
                      <th>Detail</th>
                      <th style={{ textAlign: "right" }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredGaps.map((g, i) => (
                      <tr key={i}>
                        <td>
                          <span className="badge amber">
                            <AlertTriangle size={11} /> {g.kind}
                          </span>
                        </td>
                        <td>
                          <EntityLink id={g.entity_id} variant="neutral" onOpen={(id) => onOpenEntity(id)} />
                        </td>
                        <td style={{ color: "var(--text-muted)" }}>{g.detail}</td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            className="secondary-btn"
                            style={{ padding: "4px 9px", fontSize: 11.5 }}
                            onClick={() => onOpenEntity(g.entity_id, g.kind.includes("surface") ? "code" : undefined)}
                          >
                            Inspect <ArrowRight size={12} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Active Tab: Worst-First Sortable Component Ledger */}
        {section === "ledger" && (
          <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
            <div
              style={{
                padding: "10px 14px",
                background: "var(--surface-elevated)",
                borderBottom: "1px solid var(--border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="section-title" style={{ margin: 0 }}>
                  Component Ledger ({filteredComponents.length}
                  {filteredComponents.length !== totalComps ? ` of ${totalComps}` : ""})
                </span>
                {depthCounts.size > 1 && (
                  <div className="pill-group" style={{ boxShadow: "none" }}>
                    <button
                      className={`icon-btn ${depthFilter === "ALL" ? "active" : ""}`}
                      onClick={() => setDepthFilter("ALL")}
                    >
                      All ({totalComps})
                    </button>
                    {[...depthCounts.entries()].map(([depth, cnt]) => (
                      <button
                        key={depth}
                        className={`icon-btn ${depthFilter === depth ? "active" : ""}`}
                        onClick={() => setDepthFilter(depth)}
                      >
                        {depth} ({cnt})
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {totalComps > 0 && (
                <div style={{ position: "relative", minWidth: 210 }}>
                  <Search size={13} style={{ position: "absolute", left: 9, top: 8.5, color: "var(--text-faint)" }} />
                  <input
                    className="search-input"
                    style={{ width: "100%", paddingLeft: 28, height: 30 }}
                    placeholder="Filter components…"
                    value={ledgerQuery}
                    onChange={(e) => setLedgerQuery(e.target.value)}
                  />
                </div>
              )}
            </div>

            {visibleComponents.length === 0 ? (
              <div style={{ padding: 18, fontSize: 13, color: "var(--text-faint)" }}>
                {totalComps === 0
                  ? "No components registered in this space yet."
                  : "No components match the current filter."}
              </div>
            ) : (
              <>
                <div style={{ overflowX: "auto" }}>
                  <table className="gw-table">
                    <thead>
                      <tr>
                        <th>
                          <button
                            type="button"
                            onClick={() => toggleSort("component_id")}
                            style={{ all: "unset", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}
                          >
                            Component {renderSortIcon("component_id")}
                          </button>
                        </th>
                        <th>
                          <button
                            type="button"
                            onClick={() => toggleSort("depth")}
                            style={{ all: "unset", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}
                          >
                            Depth {renderSortIcon("depth")}
                          </button>
                        </th>
                        <th style={{ width: 200 }}>
                          <button
                            type="button"
                            onClick={() => toggleSort("accounted_pct")}
                            style={{ all: "unset", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}
                          >
                            Accounted {renderSortIcon("accounted_pct")}
                          </button>
                        </th>
                        <th style={{ textAlign: "right" }}>
                          <button
                            type="button"
                            onClick={() => toggleSort("unpromoted_observed_edges")}
                            style={{ all: "unset", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}
                          >
                            Unpromoted {renderSortIcon("unpromoted_observed_edges")}
                          </button>
                        </th>
                        <th style={{ textAlign: "right" }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleComponents.map((c) => (
                        <tr key={c.component_id}>
                          <td>
                            <EntityLink id={c.component_id} onOpen={(id) => onOpenEntity(id)} />
                          </td>
                          <td>
                            <span className={`badge ${c.depth === "full" ? "emerald" : c.depth === "module-boundary" ? "teal" : "indigo"}`}>
                              {c.depth}
                            </span>
                          </td>
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              <div style={{ flex: 1, height: 5, borderRadius: 99, background: "var(--surface-muted)", overflow: "hidden" }}>
                                <div
                                  style={{
                                    width: `${c.accounted_pct}%`,
                                    height: "100%",
                                    background: pctColor(c.accounted_pct),
                                    borderRadius: 99,
                                  }}
                                />
                              </div>
                              <span
                                className={`badge ${pctTone(c.accounted_pct)}`}
                                style={{ minWidth: 42, justifyContent: "center", fontVariantNumeric: "tabular-nums" }}
                              >
                                {c.accounted_pct}%
                              </span>
                            </div>
                          </td>
                          <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: c.unpromoted_observed_edges > 0 ? "var(--amber)" : "var(--text-faint)", fontWeight: c.unpromoted_observed_edges > 0 ? 600 : 400 }}>
                            {c.unpromoted_observed_edges}
                          </td>
                          <td style={{ textAlign: "right" }}>
                            <button
                              className="secondary-btn"
                              style={{ padding: "4px 9px", fontSize: 11.5 }}
                              onClick={() => onOpenEntity(c.component_id, c.accounted_pct < 100 ? "code" : undefined)}
                            >
                              Inspect <ArrowRight size={12} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {filteredComponents.length > DEFAULT_LEDGER_LIMIT && !ledgerQuery.trim() && depthFilter === "ALL" && (
                  <div style={{ padding: 10, borderTop: "1px solid var(--border)", display: "flex", justifyContent: "center" }}>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setLedgerExpanded((v) => !v)}
                    >
                      {ledgerExpanded
                        ? `Show top ${DEFAULT_LEDGER_LIMIT} (lowest coverage)`
                        : `Show all ${filteredComponents.length} components`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface IndexedGapsProps extends Pick<Props, "onOpenEntity"> {
  workspace: string;
  project?: string;
}

export function IndexedGapsView({ workspace, project, onOpenEntity }: IndexedGapsProps) {
  const [view, setView] = useState<QualityView>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let flight: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      clearTimeout(retry);
      flight?.abort();
      const request = new AbortController();
      flight = request;
      void fetch(`/api/quality?${spaceQuery(workspace, project)}`, { signal: request.signal }).then(async response => {
        if (request.signal.aborted) return;
        if (response.status === 503) {
          retry = setTimeout(load, 1500);
          return;
        }
        if (!response.ok) throw new Error("Could not load workspace quality");
        const data = (await response.json()) as QualityView;
        if (!request.signal.aborted) {
          setView(data);
          setError(undefined);
        }
      }).catch(e => {
        if (!request.signal.aborted) setError(e.message);
      });
    };
    const events = new EventSource("/api/events");
    events.onmessage = event => {
      try {
        const message = JSON.parse(event.data) as { type: string; workspace?: string; project?: string; status?: string };
        if (message.type !== "map.index" ||
            message.workspace?.replace(/^workspace:/, "") !== workspace.replace(/^workspace:/, "") ||
            (project && message.project?.replace(/^project:/, "") !== project.replace(/^project:/, ""))) return;
        load();
      } catch {
        // Ignore malformed live-reload events.
      }
    };
    load();
    return () => {
      flight?.abort();
      clearTimeout(retry);
      events.close();
    };
  }, [workspace, project]);
  return view
    ? <GapsView space={view} onOpenEntity={onOpenEntity} />
    : <div className="map-working" role="status">{error ?? "Loading quality findings…"}</div>;
}
