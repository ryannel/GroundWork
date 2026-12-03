import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  GitFork,
  KeyRound,
  Link2,
  Search,
  Table2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ComponentEndpointSummary } from "../../utils/spaceLookup";
import {
  cleanPathParamConstraints,
  EndpointSpecCard,
  methodColor,
  stripGroupPrefix,
  type RichEndpointSpec,
} from "./ApiReferenceView";
import type { DbTableSpec } from "./DatabaseSchemaView";

interface EndpointExplorerProps {
  summary: ComponentEndpointSummary;
  onOpenEndpoint: (endpointKey: string) => void;
  onOpenAllApis?: () => void;
}

const METHOD_ORDER = ["GET", "POST", "PUT", "PATCH", "DELETE", "WS", "RPC", "ANY"];
const GROUP_PREVIEW_LIMIT = 12;

function RoutePathTokens({ path }: { path: string }) {
  const cleaned = cleanPathParamConstraints(path);
  const parts = cleaned.split(/(\{[^}]+\}|:[a-zA-Z0-9_]+)/g).filter(Boolean);
  return (
    <span
      className="mono"
      style={{
        fontSize: 11.5,
        fontWeight: 500,
        color: "var(--text)",
        lineHeight: 1.35,
        wordBreak: "break-word",
        overflowWrap: "anywhere",
      }}
    >
      {parts.map((part, i) => {
        const isParam = (part.startsWith("{") && part.endsWith("}")) || part.startsWith(":");
        if (!isParam) {
          return <span key={i}>{part}</span>;
        }
        return (
          <span
            key={i}
            style={{
              display: "inline-block",
              padding: "0 4px",
              margin: "0 1px",
              borderRadius: 4,
              background: "var(--bg-elevated, rgba(148,163,184,0.14))",
              border: "1px solid var(--border)",
              color: "var(--text-muted)",
              fontSize: 10.5,
              fontWeight: 600,
              lineHeight: 1.3,
            }}
          >
            {part}
          </span>
        );
      })}
    </span>
  );
}

function deriveSharedPrefix(eps: readonly RichEndpointSpec[], groupName: string): string | null {
  const groupSeg = groupName.replace(/^\/+/, "").toLowerCase();
  if (!groupSeg || eps.length === 0) return null;
  const prefixes = new Set<string>();
  for (const ep of eps) {
    const segs = ep.path.split("/").filter(Boolean);
    const idx = segs.findIndex((s) => s.toLowerCase() === groupSeg);
    if (idx === -1) return null;
    prefixes.add(`/${segs.slice(0, idx + 1).join("/")}`);
    if (prefixes.size > 1) return null;
  }
  const only = [...prefixes][0];
  if (!only || only.toLowerCase() === groupName.toLowerCase()) return null;
  return cleanPathParamConstraints(only);
}

function isDistinctSummary(ep: RichEndpointSpec): boolean {
  const t = ep.title?.trim();
  if (!t) return false;
  const lower = t.toLowerCase();
  const pathLower = ep.path.toLowerCase();
  if (lower === pathLower || lower === `${ep.method.toLowerCase()} ${pathLower}`) return false;
  if (lower.startsWith("/") && lower.includes("/")) return false;
  return true;
}

/**
 * Reusable compact API explorer for both InspectorDrawer (System Map) and QuickPeekDrawer (Flows / Plan Walkthrough).
 * Follows modern API-reference UX (Scalar / Mintlify / Stripe):
 * - HTTP method filter pills with counts
 * - Resource-grouped collapsible sections (never collapsed into a single /api bucket)
 * - Group-relative paths with cleaned `{param}` chips so meaningful tails never truncate
 * - Inline schema peek & 1-click jump to full 3-pane API Reference
 */
export function DrawerEndpointExplorer({ summary, onOpenEndpoint, onOpenAllApis }: EndpointExplorerProps) {
  const [query, setQuery] = useState("");
  const [methodFilter, setMethodFilter] = useState<string>("ALL");
  const [showTriaged, setShowTriaged] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [expandedFullGroups, setExpandedFullGroups] = useState<Set<string>>(() => new Set());
  const [peekedEndpointKey, setPeekedEndpointKey] = useState<string | null>(null);

  const baseEndpoints = useMemo(
    () => (showTriaged || summary.business.length === 0 ? summary.all : summary.business),
    [summary, showTriaged],
  );

  const methodCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ep of baseEndpoints) {
      counts.set(ep.method, (counts.get(ep.method) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => {
      const ia = METHOD_ORDER.indexOf(a[0]);
      const ib = METHOD_ORDER.indexOf(b[0]);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  }, [baseEndpoints]);

  const visibleEndpoints = useMemo(() => {
    let list = methodFilter === "ALL" ? baseEndpoints : baseEndpoints.filter((e) => e.method === methodFilter);
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (e) =>
        e.path.toLowerCase().includes(q) ||
        e.group.toLowerCase().includes(q) ||
        e.title.toLowerCase().includes(q) ||
        e.method.toLowerCase().includes(q),
    );
  }, [baseEndpoints, methodFilter, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, RichEndpointSpec[]>();
    for (const ep of visibleEndpoints) {
      const arr = map.get(ep.group) ?? [];
      arr.push(ep);
      map.set(ep.group, arr);
    }
    return [...map.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  }, [visibleEndpoints]);

  // Smart default expansion: expand all when compact (<= 10 endpoints), collapse all when many groups (> 5 groups
  // and > 25 endpoints) so the resource TOC is immediately scannable, otherwise expand just the top group.
  useEffect(() => {
    setMethodFilter("ALL");
    setExpandedFullGroups(new Set());
    if (summary.displayCount <= 10) {
      setExpandedGroups(new Set(summary.groups.map((g) => g.name)));
      if (summary.displayCount <= 2 && summary.groups[0]?.endpoints[0]) {
        setPeekedEndpointKey(summary.groups[0].endpoints[0].key);
      } else {
        setPeekedEndpointKey(null);
      }
    } else if (summary.groups.length > 5 && summary.displayCount > 25) {
      setExpandedGroups(new Set());
      setPeekedEndpointKey(null);
    } else {
      const first = summary.groups[0]?.name;
      setExpandedGroups(first ? new Set([first]) : new Set());
      setPeekedEndpointKey(null);
    }
  }, [summary]);

  if (summary.all.length === 0) {
    return (
      <div className="section-card" style={{ fontSize: 12.5, color: "var(--text-faint)" }}>
        No API endpoints recorded for this entity yet.
      </div>
    );
  }

  const isFiltering = query.trim().length > 0 || methodFilter !== "ALL";
  const allExpanded = grouped.length > 0 && grouped.every(([name]) => expandedGroups.has(name));

  const toggleGroup = (name: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* Search + HTTP Method Filter Pills + Controls */}
      {summary.all.length > 3 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
          <div style={{ position: "relative" }}>
            <Search size={13} style={{ position: "absolute", left: 9, top: 10, color: "var(--text-faint)" }} />
            <input
              className="search-input"
              style={{ width: "100%", paddingLeft: 28, height: 32, fontSize: 12 }}
              placeholder={`Filter ${baseEndpoints.length} endpoints by path, method, or resource…`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {methodCounts.length > 1 && (
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center" }}>
              <button
                type="button"
                onClick={() => setMethodFilter("ALL")}
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  padding: "2px 8px",
                  borderRadius: 999,
                  border: `1px solid ${methodFilter === "ALL" ? "var(--accent)" : "var(--border)"}`,
                  background: methodFilter === "ALL" ? "var(--accent-soft)" : "transparent",
                  color: methodFilter === "ALL" ? "var(--accent)" : "var(--text-muted)",
                  cursor: "pointer",
                }}
              >
                All {baseEndpoints.length}
              </button>
              {methodCounts.map(([m, count]) => {
                const mc = methodColor(m);
                const active = methodFilter === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMethodFilter(active ? "ALL" : m)}
                    className="mono"
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      padding: "2px 7px",
                      borderRadius: 999,
                      border: `1px solid ${active ? mc.fg : "var(--border)"}`,
                      background: active ? mc.bg : "transparent",
                      color: active ? mc.fg : "var(--text-muted)",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <span>{m}</span>
                    <span style={{ opacity: 0.75, fontWeight: 500 }}>{count}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
            <span style={{ fontSize: 11, color: "var(--text-faint)" }}>
              {visibleEndpoints.length} {visibleEndpoints.length === 1 ? "route" : "routes"} across {grouped.length}{" "}
              {grouped.length === 1 ? "resource" : "resources"}
            </span>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {grouped.length > 1 && !isFiltering && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ fontSize: 11, padding: "2px 7px", border: "1px solid var(--border)" }}
                  onClick={() =>
                    setExpandedGroups(allExpanded ? new Set() : new Set(grouped.map(([name]) => name)))
                  }
                >
                  {allExpanded ? "Collapse all" : "Expand all"}
                </button>
              )}
              {summary.triagedCount > 0 && summary.business.length > 0 && (
                <button
                  type="button"
                  className={`icon-btn ${showTriaged ? "active" : ""}`}
                  style={{ fontSize: 11, padding: "2px 7px", border: "1px solid var(--border)" }}
                  onClick={() => setShowTriaged((v) => !v)}
                  title="Toggle triaged/internal/health routes"
                >
                  {showTriaged ? <EyeOff size={11} /> : <Eye size={11} />}
                  {showTriaged ? "Hide" : `+${summary.triagedCount} triaged`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {grouped.length === 0 ? (
        <div className="section-card" style={{ fontSize: 12.5, color: "var(--text-faint)" }}>
          No endpoints match {query ? `“${query}”` : methodFilter}.
        </div>
      ) : (
        grouped.map(([groupName, eps]) => {
          const isOpen = isFiltering || expandedGroups.has(groupName);
          const firstEp = eps[0]!;
          const sharedPrefix = deriveSharedPrefix(eps, groupName);
          const distinctMethods = [...new Set(eps.map((e) => e.method))].sort((a, b) => {
            const ia = METHOD_ORDER.indexOf(a);
            const ib = METHOD_ORDER.indexOf(b);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
          });
          const showAllInGroup = isFiltering || expandedFullGroups.has(groupName) || eps.length <= GROUP_PREVIEW_LIMIT;
          const renderedEps = showAllInGroup ? eps : eps.slice(0, GROUP_PREVIEW_LIMIT);
          const hiddenCount = eps.length - renderedEps.length;

          return (
            <div key={groupName} className="section-card" style={{ padding: 0, overflow: "hidden" }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  padding: "8px 10px",
                  background: "var(--bg)",
                  borderBottom: isOpen ? "1px solid var(--border)" : "none",
                }}
              >
                <button
                  type="button"
                  onClick={() => toggleGroup(groupName)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    cursor: "pointer",
                    color: "var(--text)",
                    textAlign: "left",
                  }}
                >
                  {isOpen ? (
                    <ChevronDown size={13} color="var(--text-faint)" style={{ flexShrink: 0 }} />
                  ) : (
                    <ChevronRight size={13} color="var(--text-faint)" style={{ flexShrink: 0 }} />
                  )}
                  <span
                    className="mono"
                    style={{
                      fontWeight: 700,
                      fontSize: 12,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {groupName}
                  </span>
                  <span className="badge" style={{ fontSize: 10, padding: "1px 6px", flexShrink: 0 }}>
                    {eps.length}
                  </span>
                  {isOpen && sharedPrefix && (
                    <span
                      className="mono"
                      style={{
                        fontSize: 10,
                        color: "var(--text-faint)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={`Base path: ${sharedPrefix}`}
                    >
                      {sharedPrefix}
                    </span>
                  )}
                  {!isOpen && (
                    <span style={{ display: "flex", gap: 3, marginLeft: "auto", flexShrink: 0 }}>
                      {distinctMethods.slice(0, 4).map((m) => {
                        const mc = methodColor(m);
                        return (
                          <span
                            key={m}
                            className="mono"
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              padding: "0px 4px",
                              borderRadius: 3,
                              background: mc.bg,
                              color: mc.fg,
                            }}
                          >
                            {m}
                          </span>
                        );
                      })}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  className="icon-btn"
                  style={{ padding: "3px 6px", fontSize: 11, flexShrink: 0 }}
                  onClick={() => onOpenEndpoint(firstEp.key)}
                  title={`Open ${groupName} endpoints in full API Reference`}
                >
                  <ArrowUpRight size={12} />
                </button>
              </div>

              {isOpen && (
                <div style={{ display: "flex", flexDirection: "column" }}>
                  {renderedEps.map((ep, idx) => {
                    const mc = methodColor(ep.method);
                    const isPeeked = peekedEndpointKey === ep.key;
                    const displayPath = stripGroupPrefix(ep.path, groupName);
                    const hasSummary = isDistinctSummary(ep);
                    return (
                      <div
                        key={ep.key}
                        style={{
                          borderBottom:
                            idx < renderedEps.length - 1 || hiddenCount > 0 ? "1px solid var(--border)" : "none",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "flex-start",
                            gap: 6,
                            padding: "7px 8px",
                            background: isPeeked ? "var(--accent-soft)" : "transparent",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => setPeekedEndpointKey(isPeeked ? null : ep.key)}
                            className="icon-btn"
                            style={{ padding: 3, marginTop: 1, flexShrink: 0 }}
                            title={isPeeked ? "Hide inline schema" : "Peek parameters & response inline"}
                          >
                            {isPeeked ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                          </button>

                          <button
                            type="button"
                            onClick={() => onOpenEndpoint(ep.key)}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              display: "flex",
                              alignItems: "flex-start",
                              gap: 8,
                              background: "transparent",
                              border: "none",
                              padding: "1px 0",
                              cursor: "pointer",
                              textAlign: "left",
                            }}
                            title={`${ep.method} ${ep.path} — click for full API spec`}
                          >
                            <span
                              className="mono"
                              style={{
                                fontSize: 9.5,
                                fontWeight: 800,
                                padding: "2px 5px",
                                borderRadius: 4,
                                minWidth: 42,
                                textAlign: "center",
                                background: mc.bg,
                                color: mc.fg,
                                flexShrink: 0,
                                marginTop: 1,
                              }}
                            >
                              {ep.method}
                            </span>
                            <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                              <RoutePathTokens path={displayPath} />
                              {hasSummary && (
                                <span
                                  style={{
                                    fontSize: 11,
                                    color: "var(--text-faint)",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {ep.title}
                                </span>
                              )}
                            </span>
                            {ep.hasPlanChange && (
                              <span
                                style={{
                                  width: 7,
                                  height: 7,
                                  borderRadius: "50%",
                                  background: "var(--emerald)",
                                  flexShrink: 0,
                                  marginTop: 5,
                                }}
                                title="Modified in Plan"
                              />
                            )}
                            <ArrowUpRight size={12} color="var(--text-faint)" style={{ flexShrink: 0, marginTop: 3 }} />
                          </button>
                        </div>

                        {isPeeked && (
                          <div style={{ padding: "8px 10px 10px 10px", background: "var(--bg)", borderTop: "1px solid var(--border)" }}>
                            <EndpointSpecCard
                              endpoint={ep}
                              onOpenFullEndpoint={() => onOpenEndpoint(ep.key)}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {hiddenCount > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedFullGroups((prev) => {
                          const next = new Set(prev);
                          next.add(groupName);
                          return next;
                        })
                      }
                      style={{
                        width: "100%",
                        padding: "7px 10px",
                        background: "var(--bg)",
                        border: "none",
                        color: "var(--accent)",
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: "pointer",
                        textAlign: "center",
                      }}
                    >
                      Show {hiddenCount} more {hiddenCount === 1 ? "route" : "routes"} in {groupName}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })
      )}

      {onOpenAllApis && (
        <button
          type="button"
          className="secondary-btn"
          style={{ width: "100%", justifyContent: "center", fontSize: 12 }}
          onClick={onOpenAllApis}
        >
          Open Full 3-Pane API Reference ({summary.displayCount}) <ArrowUpRight size={13} />
        </button>
      )}
    </div>
  );
}

interface TableExplorerProps {
  tables: readonly DbTableSpec[];
  onOpenTable: (tableName: string) => void;
  onOpenErDiagram: () => void;
}

/**
 * Reusable compact Database Table explorer for InspectorDrawer & QuickPeekDrawer.
 * Shows ALL tables (authored + scanned SQL DDL), inline column peek, 1-click jump to any table,
 * and 1-click jump to the interactive ER Diagram.
 */
export function DrawerTableExplorer({ tables, onOpenTable, onOpenErDiagram }: TableExplorerProps) {
  const [query, setQuery] = useState("");
  const [peekedTable, setPeekedTable] = useState<string | null>(() => (tables.length <= 3 ? tables[0]?.name ?? null : null));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tables;
    return tables.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.columns.some((c) => c.name.toLowerCase().includes(q)),
    );
  }, [tables, query]);

  if (tables.length === 0) {
    return (
      <div className="section-card" style={{ fontSize: 12.5, color: "var(--text-faint)" }}>
        No tables documented or scanned for this database yet.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        {tables.length > 3 && (
          <div style={{ position: "relative", flex: 1 }}>
            <Search size={13} style={{ position: "absolute", left: 9, top: 10, color: "var(--text-faint)" }} />
            <input
              className="search-input"
              style={{ width: "100%", paddingLeft: 28, height: 32, fontSize: 12 }}
              placeholder={`Filter ${tables.length} tables or columns…`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
        <button
          type="button"
          className="secondary-btn"
          style={{ padding: "5px 10px", fontSize: 11.5, flexShrink: 0 }}
          onClick={onOpenErDiagram}
          title="Open interactive Entity Relationship Diagram"
        >
          <GitFork size={12} /> ER Diagram <ArrowUpRight size={11} />
        </button>
      </div>

      <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
        {filtered.length === 0 ? (
          <div style={{ padding: 12, fontSize: 12.5, color: "var(--text-faint)" }}>No tables match “{query}”.</div>
        ) : (
          filtered.map((tbl, idx) => {
            const isPeeked = peekedTable === tbl.name;
            const fkCount = tbl.columns.filter((c) => Boolean(c.references)).length;
            return (
              <div
                key={tbl.name}
                style={{ borderBottom: idx < filtered.length - 1 ? "1px solid var(--border)" : "none" }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "7px 8px",
                    background: isPeeked ? "var(--accent-soft)" : "transparent",
                  }}
                >
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ padding: 3, flexShrink: 0 }}
                    onClick={() => setPeekedTable(isPeeked ? null : tbl.name)}
                    title={isPeeked ? "Hide columns" : "Peek columns inline"}
                  >
                    {isPeeked ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenTable(tbl.name)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      background: "transparent",
                      border: "none",
                      padding: "2px 0",
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                    title={`Open table "${tbl.name}" in Full Database View`}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <Table2 size={12} color="var(--teal)" style={{ flexShrink: 0 }} />
                      <span
                        className="mono"
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          color: "var(--text)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {tbl.name}
                      </span>
                      {tbl.hasPlanChange && (
                        <span className="badge emerald" style={{ fontSize: 9.5, padding: "0px 5px" }}>
                          + Plan
                        </span>
                      )}
                    </span>

                    <span style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                      {fkCount > 0 && (
                        <span className="badge indigo" style={{ fontSize: 9.5, padding: "0px 5px" }}>
                          {fkCount} FK
                        </span>
                      )}
                      <span style={{ fontSize: 11, color: "var(--text-faint)" }}>{tbl.columns.length} cols</span>
                      <ArrowUpRight size={12} color="var(--text-faint)" />
                    </span>
                  </button>
                </div>

                {isPeeked && (
                  <div style={{ padding: "6px 12px 10px 28px", background: "var(--bg)", borderTop: "1px solid var(--border)" }}>
                    {tbl.columns.slice(0, 12).map((col) => (
                      <div
                        key={col.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                          padding: "3px 0",
                          fontSize: 11.5,
                          borderBottom: "1px solid var(--border)",
                        }}
                      >
                        <span style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
                          {col.primaryKey && <KeyRound size={10} color="var(--amber)" />}
                          {col.references && <Link2 size={10} color="var(--accent)" />}
                          <span className="mono" style={{ fontWeight: 600, color: "var(--text)" }}>
                            {col.name}
                          </span>
                          {col.diffKind && (
                            <span className="badge emerald" style={{ fontSize: 9, padding: "0 4px" }}>
                              +{col.diffKind}
                            </span>
                          )}
                        </span>
                        <span className="mono" style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
                          {col.type}
                        </span>
                      </div>
                    ))}
                    {tbl.columns.length > 12 && (
                      <button
                        type="button"
                        className="entity-link"
                        style={{ marginTop: 6, fontSize: 11 }}
                        onClick={() => onOpenTable(tbl.name)}
                      >
                        +{tbl.columns.length - 12} more columns · Open table <ArrowUpRight size={11} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
