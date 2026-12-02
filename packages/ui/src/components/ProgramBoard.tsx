import { AlertTriangle, ExternalLink, Filter, GitBranch, Layers, UserCheck } from "lucide-react";
import { useMemo, useState } from "react";
import type { LoadedPlanPayload } from "../types";

type ColumnMode = "waves" | "milestones";
type LaneMode = "target" | "team" | "owns";
type FilterMode = "all" | "ready" | "critical" | "human";

interface Props {
  plan: LoadedPlanPayload;
  selectedWiId: string | null;
  onSelectWi: (id: string) => void;
  onJumpToChange: (changeId: string) => void;
  onJumpToTest: (testId: string) => void;
}

export function ProgramBoard({ plan, selectedWiId, onSelectWi, onJumpToChange, onJumpToTest }: Props) {
  const [columnMode, setColumnMode] = useState<ColumnMode>("waves");
  const [laneMode, setLaneMode] = useState<LaneMode>("target");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [hoveredWiId, setHoveredWiId] = useState<string | null>(null);

  const items = plan.execution.work_items;

  const statusByWi = useMemo(() => {
    const m = new Map<string, string>();
    for (const ev of plan.progress?.events ?? []) m.set(ev.work_item, ev.status);
    return m;
  }, [plan.progress]);

  // Compute DAG waves, upstream/downstream adjacency, critical path, and same-wave ownership conflicts
  const graph = useMemo(() => {
    const idSet = new Set(items.map((w) => w.id));
    const depsOf = new Map<string, string[]>();
    const blocksOf = new Map<string, string[]>();
    for (const wi of items) {
      const localDeps = (wi.depends_on ?? []).filter((d) => idSet.has(d));
      depsOf.set(wi.id, localDeps);
      for (const d of localDeps) {
        const arr = blocksOf.get(d) ?? [];
        arr.push(wi.id);
        blocksOf.set(d, arr);
      }
    }

    const waveById = new Map<string, number>();
    const visiting = new Set<string>();
    const getWave = (id: string): number => {
      const cached = waveById.get(id);
      if (cached !== undefined) return cached;
      if (visiting.has(id)) return 0;
      visiting.add(id);
      const deps = depsOf.get(id) ?? [];
      const w = deps.length === 0 ? 0 : Math.max(...deps.map(getWave)) + 1;
      visiting.delete(id);
      waveById.set(id, w);
      return w;
    };
    for (const wi of items) getWave(wi.id);

    // Longest path length from each node to any sink -> critical path
    const longestFrom = new Map<string, number>();
    const getLongest = (id: string): number => {
      const cached = longestFrom.get(id);
      if (cached !== undefined) return cached;
      const children = blocksOf.get(id) ?? [];
      const len = children.length === 0 ? 1 : 1 + Math.max(...children.map(getLongest));
      longestFrom.set(id, len);
      return len;
    };
    let maxTotal = 0;
    for (const wi of items) {
      const l = (waveById.get(wi.id) ?? 0) + getLongest(wi.id);
      if (l > maxTotal) maxTotal = l;
    }
    const criticalIds = new Set<string>();
    for (const wi of items) {
      if ((waveById.get(wi.id) ?? 0) + getLongest(wi.id) === maxTotal && maxTotal > 1) {
        criticalIds.add(wi.id);
      }
    }

    // Same-wave ownership overlap detection
    const conflictIds = new Map<string, string[]>();
    const byWave = new Map<number, typeof items[number][]>();
    for (const wi of items) {
      const w = waveById.get(wi.id) ?? 0;
      const arr = byWave.get(w) ?? [];
      arr.push(wi);
      byWave.set(w, arr);
    }
    for (const waveItems of byWave.values()) {
      for (let i = 0; i < waveItems.length; i++) {
        for (let j = i + 1; j < waveItems.length; j++) {
          const a = waveItems[i]!;
          const b = waveItems[j]!;
          if (!a.owns?.length || !b.owns?.length) continue;
          const overlap = a.owns.filter((o) => b.owns!.includes(o));
          if (overlap.length > 0) {
            conflictIds.set(a.id, [...(conflictIds.get(a.id) ?? []), ...overlap]);
            conflictIds.set(b.id, [...(conflictIds.get(b.id) ?? []), ...overlap]);
          }
        }
      }
    }

    return { depsOf, blocksOf, waveById, criticalIds, conflictIds };
  }, [items]);

  const activeWi = hoveredWiId ?? selectedWiId;
  const activeUpstream = useMemo(() => new Set(activeWi ? graph.depsOf.get(activeWi) ?? [] : []), [activeWi, graph]);
  const activeDownstream = useMemo(() => new Set(activeWi ? graph.blocksOf.get(activeWi) ?? [] : []), [activeWi, graph]);

  const isReadyNow = (wi: typeof items[number]) => {
    const st = statusByWi.get(wi.id) ?? "todo";
    if (st === "done" || st === "in_progress") return false;
    if ((wi.needs?.length ?? 0) > 0) return false;
    const deps = graph.depsOf.get(wi.id) ?? [];
    return deps.every((d) => statusByWi.get(d) === "done");
  };

  const filteredItems = useMemo(() => {
    return items.filter((wi) => {
      if (filterMode === "ready") return isReadyNow(wi);
      if (filterMode === "critical") return graph.criticalIds.has(wi.id);
      if (filterMode === "human") return (wi.needs?.length ?? 0) > 0 || Boolean(wi.target.external);
      return true;
    });
  }, [items, filterMode, graph, statusByWi]);

  const columns = useMemo(() => {
    if (columnMode === "milestones") {
      return plan.execution.milestones.map((m) => ({
        id: m.id,
        label: m.name,
        sub: m.due ? `Due ${m.due}` : m.id,
      }));
    }
    const maxWave = Math.max(0, ...items.map((w) => graph.waveById.get(w.id) ?? 0));
    return Array.from({ length: maxWave + 1 }, (_, idx) => {
      const count = filteredItems.filter((w) => (graph.waveById.get(w.id) ?? 0) === idx).length;
      return {
        id: `wave-${idx}`,
        label: idx === 0 ? "Wave 0 · Contracts & Foundations" : `Wave ${idx} · Parallel Execution`,
        sub: `${count} ${count === 1 ? "item" : "items"}`,
      };
    });
  }, [columnMode, plan.execution.milestones, items, filteredItems, graph]);

  const laneKeyFor = (wi: typeof items[number]): string => {
    if (wi.target.external || (wi.needs?.length ?? 0) > 0) {
      if (laneMode === "target") return wi.target.external ? `External · ${wi.target.external}` : `Human · ${wi.target.repo ?? wi.target.new_repo ?? "Gate"}`;
    }
    if (laneMode === "team") return wi.team ?? "Unassigned Team";
    if (laneMode === "owns") return wi.owns?.[0] ?? wi.target.repo ?? wi.target.new_repo ?? wi.target.external ?? "Shared";
    return wi.target.repo ? `repo: ${wi.target.repo}` : wi.target.new_repo ? `new repo: ${wi.target.new_repo}` : `external: ${wi.target.external}`;
  };

  const lanes = useMemo(() => {
    const set = new Set<string>();
    for (const wi of filteredItems) set.add(laneKeyFor(wi));
    return [...set].sort((a, b) => {
      const aExt = a.startsWith("External") || a.startsWith("Human") ? 1 : 0;
      const bExt = b.startsWith("External") || b.startsWith("Human") ? 1 : 0;
      return aExt - bExt || a.localeCompare(b);
    });
  }, [filteredItems, laneMode]);

  return (
    <div className="section-card" style={{ padding: 0, overflow: "hidden", marginBottom: 16 }}>
      {/* Program Board Controls */}
      <div
        style={{
          padding: "10px 14px",
          borderBottom: "1px solid var(--border)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className="section-title" style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Layers size={14} /> Program Board
          </span>
          <div style={{ display: "inline-flex", gap: 4, marginLeft: 6 }}>
            <button className={`icon-btn ${columnMode === "waves" ? "active" : ""}`} onClick={() => setColumnMode("waves")}>
              <GitBranch size={12} /> DAG Waves
            </button>
            <button className={`icon-btn ${columnMode === "milestones" ? "active" : ""}`} onClick={() => setColumnMode("milestones")}>
              Milestones
            </button>
          </div>
          <select
            className="select"
            style={{ height: 28, fontSize: 12 }}
            value={laneMode}
            onChange={(e) => setLaneMode(e.target.value as LaneMode)}
            title="Group swimlanes by"
          >
            <option value="target">Swimlanes: Repo / Target</option>
            <option value="team">Swimlanes: Team</option>
            <option value="owns">Swimlanes: Owned Surface</option>
          </select>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
          <Filter size={12} color="var(--text-faint)" />
          {(["all", "ready", "critical", "human"] as const).map((f) => (
            <button
              key={f}
              className={`icon-btn ${filterMode === f ? "active" : ""}`}
              style={{ fontSize: 11.5 }}
              onClick={() => setFilterMode(f)}
            >
              {f === "all" ? "All" : f === "ready" ? "Ready Now" : f === "critical" ? "Critical Path" : "Waiting on Human"}
            </button>
          ))}
        </div>
      </div>

      {/* Board Grid */}
      <div style={{ overflowX: "auto", padding: 12 }}>
        {lanes.length === 0 ? (
          <div style={{ padding: 24, textAlign: "center", fontSize: 13, color: "var(--text-muted)" }}>
            No work items match the current filter.
          </div>
        ) : (
          <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 8, minWidth: Math.max(680, columns.length * 240) }}>
            <thead>
              <tr>
                <th style={{ width: 170, textAlign: "left", fontSize: 11, color: "var(--text-faint)", textTransform: "uppercase", padding: "4px 6px" }}>
                  Swimlane
                </th>
                {columns.map((col) => (
                  <th
                    key={col.id}
                    style={{
                      textAlign: "left",
                      padding: "8px 10px",
                      background: "var(--surface-muted)",
                      borderRadius: 8,
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>{col.label}</div>
                    <div className="mono" style={{ fontSize: 10.5, color: "var(--text-faint)", fontWeight: 400 }}>{col.sub}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lanes.map((lane) => (
                <tr key={lane}>
                  <td
                    style={{
                      verticalAlign: "top",
                      padding: "10px 8px",
                      background: "var(--surface-muted)",
                      borderRadius: 8,
                      border: "1px solid var(--border)",
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    <div className="mono" style={{ fontSize: 11.5, wordBreak: "break-word" }}>{lane}</div>
                  </td>
                  {columns.map((col) => {
                    const cellItems = filteredItems.filter((wi) => {
                      if (laneKeyFor(wi) !== lane) return false;
                      if (columnMode === "milestones") return wi.milestone === col.id;
                      return `wave-${graph.waveById.get(wi.id) ?? 0}` === col.id;
                    });
                    return (
                      <td
                        key={col.id}
                        style={{
                          verticalAlign: "top",
                          padding: 6,
                          background: "var(--surface)",
                          borderRadius: 8,
                          border: "1px dashed var(--border)",
                          minWidth: 220,
                        }}
                      >
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          {cellItems.map((wi) => {
                            const status = statusByWi.get(wi.id) ?? "todo";
                            const depsCount = (graph.depsOf.get(wi.id) ?? []).length;
                            const blocksCount = (graph.blocksOf.get(wi.id) ?? []).length;
                            const isSelected = selectedWiId === wi.id;
                            const isCritical = graph.criticalIds.has(wi.id);
                            const isUp = activeUpstream.has(wi.id);
                            const isDown = activeDownstream.has(wi.id);
                            const isDimmed = Boolean(activeWi && activeWi !== wi.id && !isUp && !isDown);
                            const conflicts = graph.conflictIds.get(wi.id);

                            const borderColor = isSelected
                              ? "var(--accent)"
                              : isUp
                                ? "var(--rose)"
                                : isDown
                                  ? "var(--indigo, var(--accent))"
                                  : isCritical
                                    ? "var(--amber)"
                                    : "var(--border)";

                            return (
                              <div
                                key={wi.id}
                                onClick={() => onSelectWi(wi.id)}
                                onMouseEnter={() => setHoveredWiId(wi.id)}
                                onMouseLeave={() => setHoveredWiId(null)}
                                style={{
                                  padding: "9px 10px",
                                  borderRadius: 8,
                                  border: `1.5px solid ${borderColor}`,
                                  background: isSelected ? "var(--accent-soft)" : "var(--surface-muted)",
                                  opacity: isDimmed ? 0.35 : 1,
                                  cursor: "pointer",
                                  transition: "opacity 0.14s ease, border-color 0.14s ease",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 6,
                                }}
                              >
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                                  <span className={`badge ${status === "done" ? "emerald" : status === "in_progress" ? "amber" : "indigo"}`} style={{ fontSize: 10 }}>
                                    {status}
                                  </span>
                                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                                    {wi.rollout_phase && (
                                      <span className="badge teal" style={{ fontSize: 10 }}>{wi.rollout_phase}</span>
                                    )}
                                    {isCritical && <span className="badge amber" style={{ fontSize: 10 }}>critical</span>}
                                    {isUp && <span className="badge rose" style={{ fontSize: 10 }}>blocks selected</span>}
                                    {isDown && <span className="badge indigo" style={{ fontSize: 10 }}>depends on selected</span>}
                                    {(wi.needs?.length ?? 0) > 0 && (
                                      <span className="badge amber" style={{ fontSize: 10, display: "inline-flex", alignItems: "center", gap: 3 }}>
                                        <UserCheck size={10} /> {wi.needs!.join(", ")}
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div style={{ fontSize: 12.5, fontWeight: 700, lineHeight: 1.3 }}>{wi.title}</div>
                                {wi.summary && (
                                  <div style={{ fontSize: 11.5, color: "var(--text-muted)", lineHeight: 1.35 }}>{wi.summary}</div>
                                )}

                                {conflicts && conflicts.length > 0 && (
                                  <div style={{ fontSize: 10.5, color: "var(--amber)", display: "flex", alignItems: "center", gap: 4 }}>
                                    <AlertTriangle size={11} /> Same-wave owns overlap: {conflicts.join(", ")}
                                  </div>
                                )}

                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 10.5, color: "var(--text-faint)" }}>
                                  <span className="mono">
                                    {depsCount > 0 ? `← ${depsCount}` : "root"}
                                    {blocksCount > 0 ? ` · → ${blocksCount}` : ""}
                                  </span>
                                  {wi.external_ref && (
                                    <a
                                      href={wi.external_ref}
                                      target="_blank"
                                      rel="noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      style={{ color: "var(--accent)", display: "inline-flex", alignItems: "center", gap: 3 }}
                                    >
                                      issue <ExternalLink size={10} />
                                    </a>
                                  )}
                                </div>

                                {((wi.implements?.length ?? 0) > 0 || (wi.verified_by?.length ?? 0) > 0) && (
                                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap", paddingTop: 4, borderTop: "1px solid var(--border)" }}>
                                    {(wi.implements ?? []).slice(0, 2).map((chg) => (
                                      <button
                                        key={chg}
                                        className="entity-link"
                                        style={{ padding: "1px 5px", fontSize: 10 }}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onJumpToChange(chg);
                                        }}
                                      >
                                        {chg.replace(/^change:[^/]+\//, "")}
                                      </button>
                                    ))}
                                    {(wi.verified_by ?? []).slice(0, 2).map((tst) => (
                                      <button
                                        key={tst}
                                        className="entity-link neutral"
                                        style={{ padding: "1px 5px", fontSize: 10 }}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onJumpToTest(tst);
                                        }}
                                      >
                                        ✓ {tst.replace(/^test:[^/]+\//, "")}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
