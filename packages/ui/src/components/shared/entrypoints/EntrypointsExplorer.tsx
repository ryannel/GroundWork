import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  ExternalLink,
  GitBranch,
  GitCompare,
  Layers,
  ListTree,
  Lock,
  Network,
  Search,
  Send,
  Workflow,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { EntityNavOptions } from "../../../router";
import type { InterfaceDef, LoadedComponent, SchemaDef, SpacePayload } from "../../../types";
import { buildCurlExample, cleanPathParamConstraints, stripGroupPrefix } from "../ApiReferenceView";
import { CallGraphView } from "../CallGraphView";
import { RequestSignatureCard, ResponsesSection } from "./ContractSections";
import {
  EntrypointEffectIcons,
  EntrypointFilterBar,
  type EntrypointEffectFilter,
  type EntrypointTypeFilter,
  matchesEffectFilter,
  matchesTypeFilter,
} from "./EffectBadges";
import { ExecutionSpine } from "./ExecutionSpine";
import {
  buildExternalEntrypoints,
  buildUnifiedEntrypoints,
  hasModeledLogic,
  type EntrypointItem,
  verbClass,
} from "./model";
import { SequenceDiagram } from "./SequenceDiagram";
import { WireRail } from "./WireRail";

interface Props {
  /** Component mode (Services, Apps) */
  comp?: LoadedComponent;
  space?: SpacePayload;
  /** External / Stub mode (interfaces only, no handlers) */
  interfaces?: readonly InterfaceDef[];
  schemas?: readonly SchemaDef[];
  selectedEntryKey?: string;
  onSelectEntry?: (key: string) => void;
  onNavigate: (id: string, opts?: EntityNavOptions) => void;
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">;
}

/** Find longest common path-segment prefix across ≥2 HTTP paths (e.g. "/api/v{version:apiVersion}"). */
function commonPathPrefix(paths: readonly string[]): string {
  if (paths.length < 2) return "";
  const segLists = paths.map((p) => p.split("/").filter(Boolean));
  const minLen = Math.min(...segLists.map((s) => s.length));
  const shared: string[] = [];
  for (let i = 0; i < minLen - 1; i++) {
    const seg = segLists[0]![i]!;
    if (segLists.every((s) => s[i] === seg)) shared.push(seg);
    else break;
  }
  return shared.length >= 2 ? `/${shared.join("/")}` : "";
}

function PathTokens({ path }: { path: string }) {
  const parts = path.split(/(\{[^}]+\}|:[a-zA-Z0-9_]+)/g);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith("{") || part.startsWith(":") ? (
          <span
            key={i}
            style={{
              color: "var(--accent)",
              background: "var(--accent-soft)",
              padding: "0 3px",
              borderRadius: 3,
              fontWeight: 600,
            }}
          >
            {part}
          </span>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

function renderInlineBackticks(text: string) {
  if (!text.includes("`")) return text;
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={idx} className="inline-code">
        {part.slice(1, -1)}
      </code>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

function endpointDiffMeta(kind?: "added" | "modified" | "removed"): {
  label: string;
  shortLabel: string;
  badgeClass: string;
  accentColor: string;
} | null {
  if (kind === "added") {
    return { label: "+ Added", shortLabel: "+ Added", badgeClass: "emerald", accentColor: "var(--emerald)" };
  }
  if (kind === "modified") {
    return { label: "~ Updated", shortLabel: "~ Updated", badgeClass: "amber", accentColor: "var(--amber)" };
  }
  if (kind === "removed") {
    return { label: "- Removed", shortLabel: "- Removed", badgeClass: "rose", accentColor: "var(--rose)" };
  }
  return null;
}

export function EntrypointsExplorer({
  comp,
  space,
  interfaces = [],
  schemas = [],
  selectedEntryKey,
  onSelectEntry,
  onNavigate,
  diffByEntity,
}: Props) {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<EntrypointTypeFilter>("all");
  const [effectFilter, setEffectFilter] = useState<EntrypointEffectFilter>("all");
  const [onlyChangedInPlan, setOnlyChangedInPlan] = useState(false);
  const [showTriaged, setShowTriaged] = useState(false);
  const [showProcedures, setShowProcedures] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(selectedEntryKey ?? null);
  const [viewMode, setViewMode] = useState<"timeline" | "sequence" | "callgraph">("timeline");
  const [highlightOwner, setHighlightOwner] = useState<string | null>(null);
  const [pinnedOwner, setPinnedOwner] = useState<string | null>(null);
  const [activeStatus, setActiveStatus] = useState<string>("");
  const [highlightStatus, setHighlightStatus] = useState<string | null>(null);
  const [copiedSig, setCopiedSig] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const railScrollRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());

  const data = useMemo(
    () =>
      comp
        ? buildUnifiedEntrypoints(comp, space, diffByEntity)
        : buildExternalEntrypoints(interfaces, schemas, diffByEntity),
    [comp, space, interfaces, schemas, diffByEntity],
  );

  // Sync deep-linked entry key (supports endpoint ID, handler ID, procedure ID, or route key)
  useEffect(() => {
    if (!selectedEntryKey) return;
    const hit = data.items.find(
      (i) =>
        i.key === selectedEntryKey ||
        i.triggerId === selectedEntryKey ||
        i.handler?.id === selectedEntryKey ||
        i.richEndpoint?.key === selectedEntryKey,
    );
    if (hit) {
      setActiveKey(hit.key);
      if (hit.triageDisposition) setShowTriaged(true);
      if (hit.isProcedure) setShowProcedures(true);
    }
  }, [selectedEntryKey, data.items]);

  // Split main entrypoints vs callable procedures
  const mainItems = useMemo(() => data.items.filter((i) => !i.isProcedure), [data.items]);
  const procItems = useMemo(() => data.items.filter((i) => i.isProcedure), [data.items]);

  const visibleMain = useMemo(
    () => mainItems.filter((it) => showTriaged || !it.triageDisposition || data.triggerCount === 0),
    [mainItems, showTriaged, data.triggerCount],
  );

  const changedInPlanCount = useMemo(
    () => visibleMain.filter((it) => Boolean(it.diffKind)).length,
    [visibleMain],
  );

  const planAutoInitRef = useRef<string>("");

  useEffect(() => {
    if (changedInPlanCount === 0) {
      if (onlyChangedInPlan) setOnlyChangedInPlan(false);
      planAutoInitRef.current = `${comp?.id ?? "ext"}:0`;
      return;
    }
    const initKey = `${comp?.id ?? "ext"}:1`;
    if (planAutoInitRef.current === initKey) return;
    planAutoInitRef.current = initKey;

    // Auto-activate "Changed in Plan" unless an explicit selectedEntryKey points to an unchanged item
    const requestedHit = selectedEntryKey
      ? data.items.find(
          (i) =>
            i.key === selectedEntryKey ||
            i.triggerId === selectedEntryKey ||
            i.handler?.id === selectedEntryKey ||
            i.richEndpoint?.key === selectedEntryKey,
        )
      : undefined;
    if (!requestedHit || Boolean(requestedHit.diffKind)) {
      setOnlyChangedInPlan(true);
      if (!requestedHit) {
        const firstChanged = visibleMain.find((it) => Boolean(it.diffKind));
        if (firstChanged) setActiveKey(firstChanged.key);
      }
    }
  }, [changedInPlanCount, comp?.id, selectedEntryKey, data.items, visibleMain, onlyChangedInPlan]);

  const filteredMain = useMemo(() => {
    const q = query.trim().toLowerCase();
    return visibleMain.filter((it) => {
      if (onlyChangedInPlan && !it.diffKind) return false;
      if (!matchesTypeFilter(it, typeFilter)) return false;
      if (!matchesEffectFilter(it, effectFilter)) return false;
      if (!q) return true;
      return (
        it.signature.toLowerCase().includes(q) ||
        it.title.toLowerCase().includes(q) ||
        it.group.toLowerCase().includes(q) ||
        (it.summary?.toLowerCase().includes(q) ?? false) ||
        (it.handler?.id.toLowerCase().includes(q) ?? false) ||
        it.touches.some((t) => t.owner.toLowerCase().includes(q))
      );
    });
  }, [visibleMain, query, typeFilter, effectFilter, onlyChangedInPlan]);

  const filteredProcs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return procItems;
    return procItems.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        (p.summary?.toLowerCase().includes(q) ?? false) ||
        p.touches.some((t) => t.owner.toLowerCase().includes(q)),
    );
  }, [procItems, query]);

  // Group main items in fixed kind order: realtime -> events -> jobs -> screens -> http (by resource)
  const groupedSections = useMemo(() => {
    const order: Record<string, number> = { realtime: 0, events: 1, jobs: 2, screens: 3, http: 4 };
    const byGroup = new Map<string, { section: string; items: EntrypointItem[] }>();
    for (const it of filteredMain) {
      const gKey = `${it.section}:${it.group}`;
      const existing = byGroup.get(gKey);
      if (existing) existing.items.push(it);
      else byGroup.set(gKey, { section: it.section, items: [it] });
    }
    return [...byGroup.entries()]
      .sort(([, a], [, b]) => {
        const diff = (order[a.section] ?? 9) - (order[b.section] ?? 9);
        if (diff !== 0) return diff;
        return (a.items[0]?.group ?? "").localeCompare(b.items[0]?.group ?? "");
      })
      .map(([, val]) => ({ group: val.items[0]!.group, section: val.section, items: val.items }));
  }, [filteredMain]);

  const flatSelectable = useMemo(
    () => [...groupedSections.flatMap((g) => g.items), ...(showProcedures ? filteredProcs : [])],
    [groupedSections, showProcedures, filteredProcs],
  );

  const activeItem = onlyChangedInPlan
    ? (flatSelectable.find((i) => i.key === activeKey) ?? flatSelectable[0] ?? data.items[0] ?? null)
    : (data.items.find((i) => i.key === activeKey) ?? flatSelectable[0] ?? data.items[0] ?? null);

  // Reset per-item ephemeral state on switch
  useEffect(() => {
    setHighlightOwner(null);
    setPinnedOwner(null);
    setHighlightStatus(null);
    setActiveStatus(activeItem?.richEndpoint?.responses[0]?.status ?? "");
  }, [activeItem?.key]);

  const selectEntry = (key: string) => {
    const target = data.items.find((i) => i.key === key || i.handler?.id === key || i.triggerId === key);
    if (!target) return;
    setActiveKey(target.key);
    if (target.isProcedure) setShowProcedures(true);
    onSelectEntry?.(target.key);
    const el = itemRefs.current.get(target.key);
    const container = railScrollRef.current;
    if (el && container) {
      const elTop = el.offsetTop;
      const elBottom = elTop + el.offsetHeight;
      if (elTop < container.scrollTop) container.scrollTop = Math.max(0, elTop - 12);
      else if (elBottom > container.scrollTop + container.clientHeight) {
        container.scrollTop = elBottom - container.clientHeight + 12;
      }
    }
  };

  // Keyboard shortcuts: j/k or ↑/↓ navigate triggers, / focuses search, Esc clears, s toggles sequence, c copies cURL
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "Escape") {
        if (inInput) {
          (e.target as HTMLElement).blur();
        } else if (pinnedOwner) {
          setPinnedOwner(null);
          setHighlightOwner(null);
        } else if (highlightStatus) {
          setHighlightStatus(null);
        } else if (query) {
          setQuery("");
        }
        return;
      }
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (e.key === "s" && activeItem?.handler) {
        e.preventDefault();
        setViewMode((m) => (m === "timeline" ? "sequence" : "timeline"));
        return;
      }
      if (e.key === "c" && activeItem?.richEndpoint) {
        e.preventDefault();
        navigator.clipboard?.writeText(buildCurlExample(activeItem.richEndpoint)).catch(() => {});
        return;
      }
      if (e.key === "j" || e.key === "ArrowDown" || e.key === "k" || e.key === "ArrowUp") {
        if (flatSelectable.length === 0) return;
        e.preventDefault();
        const idx = flatSelectable.findIndex((i) => i.key === activeItem?.key);
        const delta = e.key === "j" || e.key === "ArrowDown" ? 1 : -1;
        const nextIdx = idx === -1 ? 0 : (idx + delta + flatSelectable.length) % flatSelectable.length;
        selectEntry(flatSelectable[nextIdx]!.key);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flatSelectable, activeItem, pinnedOwner, highlightStatus, query]);

  const activeStepDiff = useMemo(() => {
    const map = new Map<string, "added" | "modified" | "removed">();
    if (!diffByEntity || !activeItem?.handler) return map;
    for (const [k, v] of diffByEntity.entries()) {
      if (k.startsWith(`${activeItem.handler.id}#`)) map.set(k.split("#")[1]!, v);
    }
    return map;
  }, [diffByEntity, activeItem]);

  if (data.items.length === 0) {
    return (
      <div className="ep-card">
        <div className="section-title">Entrypoints</div>
        <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
          No HTTP endpoints, WebSocket channels, subscriptions, jobs, or screens declared yet.
        </p>
      </div>
    );
  }

  const effectiveHighlightOwner = pinnedOwner ?? highlightOwner;

  const isSequenceWide = viewMode === "sequence" && hasModeledLogic(activeItem);
  const gridClass = `ep-grid ${data.items.length === 1 ? "single-item" : ""} ${isSequenceWide ? "two-pane" : ""}`;

  return (
    <div className="ep-explorer">
      <div className={gridClass}>
        {/* Pane 1: Unified Trigger Sidebar */}
        {data.items.length > 1 && (
          <aside className="ep-rail">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text)", fontVariantNumeric: "tabular-nums" }}>
                Entrypoints ({data.triggerCount})
                {procItems.length > 0 && (
                  <span style={{ fontWeight: 500, color: "var(--text-faint)" }}> · {procItems.length} proc</span>
                )}
              </span>
              {comp && (
                <span className={`badge ${data.modeledTriggerCount === data.triggerCount ? "emerald" : "indigo"}`} style={{ fontSize: 10, fontVariantNumeric: "tabular-nums" }}>
                  {data.modeledTriggerCount}/{data.triggerCount} traced
                </span>
              )}
            </div>

            <div style={{ position: "relative" }}>
              <Search size={13} style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)", color: "var(--text-faint)" }} />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter… (press /)"
                className="search-input"
                style={{ width: "100%", height: 30, paddingLeft: 28, fontSize: 12 }}
              />
            </div>

            {changedInPlanCount > 0 && (
              <button
                type="button"
                className={`ep-plan-filter-chip ${onlyChangedInPlan ? "active" : ""}`}
                onClick={() => setOnlyChangedInPlan((v) => !v)}
                title="Show only endpoints added, updated, or removed in this capability"
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <GitCompare size={12} />
                  <span>Changed in Capability</span>
                </span>
                <span className="ep-plan-filter-count">{changedInPlanCount}</span>
              </button>
            )}

            <EntrypointFilterBar
              items={visibleMain}
              filteredCount={filteredMain.length}
              typeFilter={typeFilter}
              effectFilter={effectFilter}
              onTypeChange={setTypeFilter}
              onEffectChange={setEffectFilter}
              hasSearchQuery={query.trim().length > 0}
              onlyChangedInPlan={onlyChangedInPlan}
              onResetAll={() => {
                setTypeFilter("all");
                setEffectFilter("all");
                setOnlyChangedInPlan(false);
                setQuery("");
              }}
              showEffects={Boolean(comp)}
            />

            {data.triagedCount > 0 && (
              <button
                type="button"
                className="icon-btn"
                style={{ fontSize: 10.5, padding: "2px 6px", justifyContent: "space-between", color: "var(--text-faint)" }}
                onClick={() => setShowTriaged((v) => !v)}
              >
                <span>{showTriaged ? "Hide internal/health routes" : `Show ${data.triagedCount} internal/health routes`}</span>
              </button>
            )}

            <div ref={railScrollRef} className="ep-rail-scroll">
              {groupedSections.length === 0 && (
                <div style={{ fontSize: 12, color: "var(--text-faint)", padding: "8px 4px" }}>
                  No matching entrypoints.
                </div>
              )}
              {groupedSections.map((g) => {
                const httpPaths = g.items.filter((i) => i.kind === "http").map((i) => i.pathOrName);
                const sharedPrefix = httpPaths.length === g.items.length ? commonPathPrefix(httpPaths) : "";
                return (
                  <div key={`${g.section}:${g.group}`} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <div className="ep-rail-group-hdr" title={sharedPrefix || g.group}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {sharedPrefix ? (
                          <span className="mono" style={{ textTransform: "none", fontWeight: 600 }}>
                            {sharedPrefix}
                          </span>
                        ) : (
                          g.group
                        )}
                      </span>
                      <span>{g.items.length}</span>
                    </div>
                    {g.items.map((it) => {
                      const isActive = activeItem?.key === it.key;
                      const diffMeta = endpointDiffMeta(it.diffKind);
                      const isRemoved = it.diffKind === "removed";
                      const rawDisplay =
                        sharedPrefix && it.pathOrName.startsWith(sharedPrefix)
                          ? it.pathOrName.slice(sharedPrefix.length) || "/"
                          : it.kind === "http"
                            ? stripGroupPrefix(it.pathOrName, g.group)
                            : it.pathOrName;
                      const displayPath = cleanPathParamConstraints(rawDisplay);
                      return (
                        <button
                          key={it.key}
                          ref={(el) => {
                            if (el) itemRefs.current.set(it.key, el);
                            else itemRefs.current.delete(it.key);
                          }}
                          type="button"
                          className={`ep-rail-item ${isActive ? "active" : ""}`}
                          style={{
                            alignItems: "flex-start",
                            borderLeft: diffMeta ? `3px solid ${diffMeta.accentColor}` : undefined,
                          }}
                          onClick={() => selectEntry(it.key)}
                          title={it.signature}
                        >
                          <div style={{ display: "flex", alignItems: "flex-start", gap: 7, minWidth: 0, flex: 1 }}>
                            <span
                              className={`ep-verb ${verbClass(it.verb, it.kind)}`}
                              style={{ marginTop: 1, opacity: isRemoved ? 0.65 : 1 }}
                            >
                              {it.verb}
                            </span>
                            <span
                              className="mono"
                              style={{
                                fontSize: 11.5,
                                fontWeight: isActive ? 700 : 500,
                                color: isRemoved ? "var(--rose-ink)" : isActive ? "var(--text)" : "var(--text-muted)",
                                textDecoration: isRemoved ? "line-through" : undefined,
                                opacity: isRemoved ? 0.8 : 1,
                                lineHeight: 1.35,
                                wordBreak: "break-word",
                                overflowWrap: "anywhere",
                                textAlign: "left",
                              }}
                            >
                              <PathTokens path={displayPath} />
                            </span>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0, marginTop: 1 }}>
                            {diffMeta && (
                              <span
                                className={`badge ${diffMeta.badgeClass}`}
                                style={{ fontSize: 9.5, padding: "1px 5px", lineHeight: 1.2 }}
                              >
                                {diffMeta.shortLabel}
                              </span>
                            )}
                            <EntrypointEffectIcons item={it} showUnmodeled={Boolean(comp)} showDiff={false} />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                );
              })}

              {/* Collapsed Callable Procedures Footer */}
              {filteredProcs.length > 0 && (
                <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8, marginTop: 4 }}>
                  <button
                    type="button"
                    onClick={() => setShowProcedures((v) => !v)}
                    style={{
                      width: "100%",
                      background: "none",
                      border: "none",
                      padding: "2px 4px",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: 10.5,
                      fontWeight: 700,
                      textTransform: "uppercase",
                      letterSpacing: "0.05em",
                      color: "var(--text-faint)",
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      {showProcedures ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      Procedures (callable)
                    </span>
                    <span>{filteredProcs.length}</span>
                  </button>
                  {showProcedures && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 4 }}>
                      {filteredProcs.map((p) => {
                        const isActive = activeItem?.key === p.key;
                        return (
                          <button
                            key={p.key}
                            type="button"
                            className={`ep-rail-item ${isActive ? "active" : ""}`}
                            onClick={() => selectEntry(p.key)}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                              <span className="ep-verb verb-proc">PROC</span>
                              <span className="mono" style={{ fontSize: 11.5, color: isActive ? "var(--text)" : "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {p.pathOrName}
                              </span>
                            </div>
                            <span style={{ fontSize: 10, color: "var(--text-faint)" }}>{p.calledBy.length}×</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}

        {/* Pane 2: Center Cause-and-Effect Canvas (Header -> Request -> Execution -> Responses) */}
        {activeItem && (
          <div className="ep-center">
            {/* Unified Header Card */}
            <div className="ep-card">
              {(() => {
                const activeDiffMeta = endpointDiffMeta(activeItem.diffKind);
                return (
              <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap", marginBottom: 8 }}>
                {activeDiffMeta && (
                  <span className={`badge ${activeDiffMeta.badgeClass}`} style={{ fontWeight: 700 }}>
                    {activeDiffMeta.label}
                  </span>
                )}
                <span className="badge">{activeItem.group}</span>
                {activeItem.richEndpoint?.auth && (
                  <span className="badge indigo"><Lock size={10} /> {activeItem.richEndpoint.auth}</span>
                )}
                {activeItem.triageDisposition && (
                  <span className="badge amber">{activeItem.triageDisposition}</span>
                )}
                {activeItem.richEndpoint?.docUrl && (
                  <a href={activeItem.richEndpoint.docUrl} target="_blank" rel="noreferrer" className="entity-link neutral" style={{ fontSize: 11 }}>
                    Docs <ExternalLink size={10} />
                  </a>
                )}
                {(hasModeledLogic(activeItem) || (comp && space?.component_code_info?.[comp.id]?.call_graph_summary)) && (
                  <div className="pill-group" style={{ marginLeft: "auto", display: "inline-flex" }}>
                    {hasModeledLogic(activeItem) && (
                      <>
                        <button
                          type="button"
                          className={`icon-btn ${viewMode === "timeline" ? "active" : ""}`}
                          style={{ fontSize: 11, padding: "3px 9px" }}
                          onClick={() => setViewMode("timeline")}
                          title="Execution Spine (press s)"
                        >
                          <ListTree size={12} /> Timeline
                        </button>
                        <button
                          type="button"
                          className={`icon-btn ${viewMode === "sequence" ? "active" : ""}`}
                          style={{ fontSize: 11, padding: "3px 9px" }}
                          onClick={() => setViewMode("sequence")}
                          title="Swimlane Sequence Diagram (press s)"
                        >
                          <Workflow size={12} /> Sequence
                        </button>
                      </>
                    )}
                    {comp && space?.component_code_info?.[comp.id]?.call_graph_summary && (
                      <button
                        type="button"
                        className={`icon-btn ${viewMode === "callgraph" ? "active" : ""}`}
                        style={{ fontSize: 11, padding: "3px 9px" }}
                        onClick={() => setViewMode("callgraph")}
                        title="AST Call Graph (zero-build)"
                      >
                        <Network size={12} /> Call Graph
                      </button>
                    )}
                  </div>
                )}
              </div>
                );
              })()}

              {activeItem.title &&
                activeItem.title.trim().replace(/\.$/, "").toLowerCase() !==
                  `handles ${activeItem.signature}`.toLowerCase() && (
                  <h2 style={{ margin: "0 0 8px 0", fontSize: 16, fontWeight: 600, letterSpacing: "-0.015em", color: "var(--text)" }}>
                    {renderInlineBackticks(activeItem.title)}
                  </h2>
                )}

              {/* Copyable Signature Bar */}
              <div
                className="ep-header-bar"
                style={
                  activeItem.diffKind === "removed"
                    ? { borderColor: "var(--rose-border)", background: "var(--rose-soft)" }
                    : activeItem.diffKind === "added"
                      ? { borderColor: "var(--emerald-border)" }
                      : activeItem.diffKind === "modified"
                        ? { borderColor: "var(--amber-border)" }
                        : undefined
                }
              >
                <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: 1 }}>
                  <span
                    className={`ep-verb ${verbClass(activeItem.verb, activeItem.kind)}`}
                    style={{ opacity: activeItem.diffKind === "removed" ? 0.7 : 1 }}
                  >
                    {activeItem.verb}
                  </span>
                  <span
                    className="mono"
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: activeItem.diffKind === "removed" ? "var(--rose-ink)" : "var(--text)",
                      textDecoration: activeItem.diffKind === "removed" ? "line-through" : undefined,
                      opacity: activeItem.diffKind === "removed" ? 0.85 : 1,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    <PathTokens path={activeItem.pathOrName} />
                  </span>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ fontSize: 11, padding: "2px 7px", flexShrink: 0 }}
                  onClick={() => {
                    navigator.clipboard?.writeText(activeItem.signature).catch(() => {});
                    setCopiedSig(true);
                    setTimeout(() => setCopiedSig(false), 1200);
                  }}
                >
                  {copiedSig ? <Check size={11} color="var(--emerald)" /> : <Copy size={11} />}
                  {copiedSig ? "Copied" : "Copy"}
                </button>
              </div>

              {activeItem.summary && (
                <p style={{ margin: "10px 0 0 0", fontSize: 13, lineHeight: 1.55, color: "var(--text-muted)" }}>
                  {renderInlineBackticks(activeItem.summary)}
                </p>
              )}

              {/* Interactive "Touches" Blast-Radius Strip */}
              {activeItem.touches.length > 0 && (
                <div className="ep-touches">
                  <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-faint)" }}>
                    Touches
                  </span>
                  {activeItem.touches.map((t) => {
                    const isPinned = pinnedOwner === t.owner;
                    const countText =
                      t.kind === "data"
                        ? `${t.reads ? `R${t.reads}` : ""}${t.reads && t.writes ? " " : ""}${t.writes ? `W${t.writes}` : ""}`
                        : String(t.count);
                    return (
                      <span
                        key={`${t.kind}:${t.owner}`}
                        className={`ep-touch-pill kind-${t.kind} ${isPinned ? "active" : ""}`}
                        style={{ padding: 0, overflow: "hidden" }}
                      >
                        <button
                          type="button"
                          style={{
                            border: "none",
                            background: "transparent",
                            color: "inherit",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            padding: "3px 7px 3px 8px",
                            cursor: "pointer",
                            fontSize: "inherit",
                            fontWeight: "inherit",
                          }}
                          onMouseEnter={() => !pinnedOwner && setHighlightOwner(t.owner)}
                          onMouseLeave={() => !pinnedOwner && setHighlightOwner(null)}
                          onClick={() => {
                            setPinnedOwner((cur) => {
                              const next = cur === t.owner ? null : t.owner;
                              setHighlightOwner(next);
                              return next;
                            });
                          }}
                          title={`Click to pin ${t.owner} steps in spine`}
                        >
                          {t.kind === "call" ? (
                            <Zap size={10} color="var(--step-call)" />
                          ) : t.kind === "data" ? (
                            <Database size={10} color="var(--step-write)" />
                          ) : (
                            <Send size={10} color="var(--step-publish)" />
                          )}
                          <span>{t.owner}</span>
                          <span style={{ color: "var(--text-faint)", fontWeight: 500, fontVariantNumeric: "tabular-nums" }}>{countText}</span>
                        </button>
                        <button
                          type="button"
                          style={{
                            border: "none",
                            borderLeft: "1px solid var(--border)",
                            background: "transparent",
                            color: "var(--text-faint)",
                            display: "inline-flex",
                            alignItems: "center",
                            padding: "3px 6px",
                            cursor: "pointer",
                          }}
                          onClick={() => onNavigate(t.targetId)}
                          title={`Open ${t.owner}`}
                          aria-label={`Open ${t.owner}`}
                        >
                          <ArrowUpRight size={11} />
                        </button>
                      </span>
                    );
                  })}
                  {pinnedOwner && (
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ fontSize: 10.5, padding: "2px 6px", color: "var(--text-faint)" }}
                      onClick={() => {
                        setPinnedOwner(null);
                        setHighlightOwner(null);
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}

              {activeItem.handler?.cite_base && (
                <div
                  className="mono"
                  style={{
                    marginTop: 8,
                    fontSize: 11,
                    color: "var(--text-faint)",
                    overflowWrap: "anywhere",
                    wordBreak: "break-word",
                    minWidth: 0,
                  }}
                >
                  {activeItem.handler.cite_base}
                  {activeItem.handler.cites?.[0] && typeof activeItem.handler.cites[0] === "string"
                    ? activeItem.handler.cites[0]
                    : ""}
                  {activeItem.handler.source_file ? ` · ${activeItem.handler.source_file}` : ""}
                </div>
              )}
            </div>

            {/* 1. Request Signature (expands in place) */}
            {activeItem.richEndpoint && <RequestSignatureCard ep={activeItem.richEndpoint} />}

            {/* 2. Execution Logic (Hero Content — Timeline Spine, Sequence Diagram, or AST Call Graph) */}
            {comp && (
              viewMode === "callgraph" && space ? (
                <div className="ep-card">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
                    <div className="section-title" style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Network size={12} />
                      Call Graph
                    </div>
                    <span style={{ fontSize: 11, color: "var(--text-faint)" }}>
                      Click any function to inspect dependencies &amp; execution flow
                    </span>
                  </div>
                  {(() => {
                    const codeInfo = space.component_code_info?.[comp.id];
                    const parseCite = (raw: unknown, citeBase?: string): { file?: string; line?: number } => {
                      if (typeof raw === "string") {
                        const m = raw.match(/^(?:([^:#]+):)?([^#]+?)(?:#L(\d+))?$/);
                        if (m) {
                          const f = m[2]?.startsWith("#") ? citeBase?.split(":")[1] : m[2];
                          return { file: f, line: m[3] ? Number.parseInt(m[3], 10) : undefined };
                        }
                      } else if (raw && typeof raw === "object") {
                        const obj = raw as { path?: string; lines?: [number, number] };
                        if (obj.path) return { file: obj.path, line: obj.lines?.[0] };
                      }
                      return {};
                    };
                    let tFile: string | undefined;
                    let tLine: number | undefined;
                    let tSym: string | undefined;
                    // 1. Try handler cites / cite_base
                    if (activeItem.handler?.cites?.[0]) {
                      const c = parseCite(activeItem.handler.cites[0], activeItem.handler.cite_base);
                      tFile = c.file;
                      tLine = c.line;
                    }
                    if (!tFile && activeItem.handler?.cite_base) {
                      const parts = activeItem.handler.cite_base.split(":");
                      tFile = parts.length > 1 ? parts.slice(1).join(":") : parts[0];
                    }
                    // 2. Try richEndpoint cites
                    const richCites = (activeItem.richEndpoint as { readonly cites?: readonly unknown[] } | undefined)?.cites;
                    if (!tFile && richCites?.[0]) {
                      const c = parseCite(richCites[0]);
                      tFile = c.file;
                      tLine = c.line;
                    }
                    // 3. Fallback: match scanned surface by verb + path
                    if (!tFile && codeInfo?.matched_surfaces) {
                      const normP = activeItem.pathOrName.replace(/\/+$/, "").toLowerCase();
                      const matchSurf = codeInfo.matched_surfaces.find(
                        (s) =>
                          s.kind === "route" &&
                          String(s.details?.method ?? "").toUpperCase() === activeItem.verb.toUpperCase() &&
                          String(s.details?.path ?? "").replace(/\/+$/, "").toLowerCase() === normP,
                      );
                      if (matchSurf) {
                        tFile = matchSurf.file;
                        tLine = matchSurf.lines?.[0];
                        tSym = matchSurf.symbol;
                      }
                    }
                    return (
                      <CallGraphView
                        space={space}
                        codeInfo={codeInfo}
                        mode="trigger"
                        triggerFile={tFile}
                        triggerLine={tLine}
                        triggerSymbol={tSym}
                        handlerId={activeItem.handler?.id}
                      />
                    );
                  })()}
                </div>
              ) : activeItem.handler && activeItem.handler.steps.length > 0 ? (
                <div className="ep-card">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
                    <div className="section-title" style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <GitBranch size={12} />
                      {viewMode === "sequence" ? "Sequence Flow" : "Execution Flow"}
                    </div>
                    <span style={{ fontSize: 11, color: "var(--text-faint)" }}>
                      {viewMode === "sequence" ? "Click any arrow to jump to target" : "Hover a step to copy #id"}
                    </span>
                  </div>

                  {viewMode === "sequence" ? (
                    <SequenceDiagram
                      compName={comp.slug}
                      triggerLabel={activeItem.signature}
                      triggerKind={activeItem.kind}
                      steps={activeItem.handler.steps}
                      proceduresById={data.proceduresById}
                      resolveTarget={data.resolveTarget}
                      onNavigate={(id) => onNavigate(id)}
                    />
                  ) : (
                    <ExecutionSpine
                      steps={activeItem.handler.steps}
                      citeBase={activeItem.handler.cite_base}
                      onNavigate={(id) => onNavigate(id)}
                      diffByStepId={activeStepDiff}
                      resolveTarget={data.resolveTarget}
                      proceduresById={data.proceduresById}
                      highlightTargetOwner={effectiveHighlightOwner}
                      highlightStatus={highlightStatus}
                      onSelectStatus={(st) => {
                        setActiveStatus(st);
                        setHighlightStatus((cur) => (cur === st ? null : st));
                      }}
                    />
                  )}
                </div>
              ) : (
                <div
                  className="ep-card"
                  style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                >
                  <div style={{ fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
                    {activeItem.diffKind === "added"
                      ? "Planned new endpoint — internal handler steps will be added when this capability is built."
                      : "Endpoint contract detected from source code."}
                  </div>
                </div>
              )
            )}

            {/* 3. Responses & Failure Modes (synced with WireRail & Spine) */}
            <ResponsesSection
              item={activeItem}
              activeStatus={activeStatus}
              onSelectStatus={(st) => {
                setActiveStatus(st);
                setHighlightStatus((cur) => (cur === st ? null : st));
              }}
            />
          </div>
        )}

        {/* Pane 3: Contextual Right Wire Rail (hidden when Sequence widens to 2-pane) */}
        {activeItem && !isSequenceWide && (
          <WireRail
            item={activeItem}
            space={space}
            activeStatus={activeStatus}
            onNavigate={(id) => onNavigate(id)}
            onSelectEntryKey={(k) => selectEntry(k)}
          />
        )}
      </div>
    </div>
  );
}
