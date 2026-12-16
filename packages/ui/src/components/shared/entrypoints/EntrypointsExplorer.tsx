import {
  ArrowUpRight,
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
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
import { buildCurlExample, type RichEndpointSpec } from "../ApiReferenceView";
import { CallGraphView } from "../CallGraphView";
import {
  GraphqlSdlView,
  GraphqlTypeInspectorView,
  type UnifiedSchemaBreadcrumb,
} from "../GraphqlSchemaExplorer";
import { buildGraphqlSchemaIndex, unwrapGraphqlTypeName } from "../graphqlSchemaModel";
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
  type EntrypointItem,
  verbClass,
} from "./model";
import { SequenceDiagram } from "./SequenceDiagram";
import {
  buildSidebarSections,
  buildSidebarTree,
  flattenSidebarTree,
  formatSidebarItemPath,
  type SidebarGroup,
  type SidebarSubGroup,
} from "./sidebarTree";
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
  const [logicExpanded, setLogicExpanded] = useState(false);
  const [branchControl, setBranchControl] = useState<{ expanded: boolean; version: number }>({
    expanded: true,
    version: 0,
  });
  const [groupOpenMap, setGroupOpenMap] = useState<Record<string, boolean>>({});
  const [highlightOwner, setHighlightOwner] = useState<string | null>(null);
  const [pinnedOwner, setPinnedOwner] = useState<string | null>(null);
  const [activeStatus, setActiveStatus] = useState<string>("");
  const [highlightStatus, setHighlightStatus] = useState<string | null>(null);
  const [copiedSig, setCopiedSig] = useState(false);
  const [schemaView, setSchemaView] = useState<
    | null
    | { kind: "type"; typeName: string; trail: UnifiedSchemaBreadcrumb[] }
    | { kind: "sdl" }
  >(null);
  const [schemaTypesOpen, setSchemaTypesOpen] = useState<boolean | null>(null);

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

  const graphqlEndpoints = useMemo(
    () =>
      data.items
        .map((i) => i.richEndpoint)
        .filter((e): e is RichEndpointSpec => Boolean(e?.graphql)),
    [data.items],
  );
  const graphqlSchema = useMemo(
    () => (graphqlEndpoints.length > 0 ? buildGraphqlSchemaIndex(graphqlEndpoints) : null),
    [graphqlEndpoints],
  );
  const knownGraphqlTypes = useMemo(
    () => new Set(graphqlSchema ? graphqlSchema.types.keys() : []),
    [graphqlSchema],
  );
  const filteredGraphqlTypes = useMemo(() => {
    if (!graphqlSchema) return [];
    const q = query.trim().toLowerCase();
    if (!q) return graphqlSchema.typeList;
    return graphqlSchema.typeList.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.fields.some((f) => f.name.toLowerCase().includes(q) || f.type.toLowerCase().includes(q)),
    );
  }, [graphqlSchema, query]);

  useEffect(() => {
    setSchemaView(null);
    setSchemaTypesOpen(null);
  }, [comp?.id]);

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

  // Hierarchical sidebar tree: collapses 1-item HTTP groups into flat Endpoints, nests large groups (>6) into sub-resources
  const sidebarTree = useMemo(() => buildSidebarTree(filteredMain), [filteredMain]);
  const sidebarSections = useMemo(() => buildSidebarSections(sidebarTree), [sidebarTree]);

  const flatSelectable = useMemo(
    () => [...flattenSidebarTree(sidebarTree), ...(showProcedures ? filteredProcs : [])],
    [sidebarTree, showProcedures, filteredProcs],
  );

  const activeItem = onlyChangedInPlan
    ? (flatSelectable.find((i) => i.key === activeKey) ?? flatSelectable[0] ?? data.items[0] ?? null)
    : (data.items.find((i) => i.key === activeKey) ?? flatSelectable[0] ?? data.items[0] ?? null);

  const isSearchOrEffectFiltered =
    query.trim().length > 0 || onlyChangedInPlan || effectFilter !== "all";
  const hasCollapsibleGroups = sidebarTree.some((g) => !g.isFlatSingletons || g.subGroups.length > 0);

  // When search query changes, reset manual collapse overrides so matching groups auto-reveal
  useEffect(() => {
    if (query.trim().length > 0) setGroupOpenMap({});
  }, [query]);

  const groupContainsActive = (g: SidebarGroup): boolean =>
    Boolean(activeItem) &&
    (g.directItems.some((i) => i.key === activeItem!.key) ||
      g.subGroups.some((sg) => sg.items.some((i) => i.key === activeItem!.key)));

  const subGroupContainsActive = (sg: SidebarSubGroup): boolean =>
    Boolean(activeItem) && sg.items.some((i) => i.key === activeItem!.key);

  const isGroupExpanded = (g: SidebarGroup): boolean => {
    if (g.id in groupOpenMap) return Boolean(groupOpenMap[g.id]);
    if (isSearchOrEffectFiltered) return true;
    if (g.isFlatSingletons) return true;
    if (groupContainsActive(g)) return true;
    return sidebarTree.length <= 4 && filteredMain.length <= 20;
  };

  const isSubGroupExpanded = (sg: SidebarSubGroup): boolean => {
    if (sg.id in groupOpenMap) return Boolean(groupOpenMap[sg.id]);
    if (isSearchOrEffectFiltered) return true;
    return subGroupContainsActive(sg);
  };

  const toggleGroupNode = (id: string, currentlyOpen: boolean) => {
    setGroupOpenMap((prev) => ({ ...prev, [id]: !currentlyOpen }));
  };

  const allCollapsibleExpanded =
    hasCollapsibleGroups &&
    sidebarTree.every(
      (g) =>
        (g.isFlatSingletons || isGroupExpanded(g)) &&
        g.subGroups.every((sg) => isSubGroupExpanded(sg)),
    );

  const toggleAllGroups = () => {
    const nextOpen = !allCollapsibleExpanded;
    const next: Record<string, boolean> = {};
    for (const g of sidebarTree) {
      if (!g.isFlatSingletons) next[g.id] = nextOpen;
      for (const sg of g.subGroups) next[sg.id] = nextOpen;
    }
    setGroupOpenMap(next);
    setSchemaTypesOpen(nextOpen);
  };

  // Reset per-item ephemeral state on switch
  useEffect(() => {
    setHighlightOwner(null);
    setPinnedOwner(null);
    setHighlightStatus(null);
    setBranchControl((cur) => ({ expanded: true, version: cur.version + 1 }));
    setActiveStatus(activeItem?.richEndpoint?.responses[0]?.status ?? "");
  }, [activeItem?.key]);

  const selectEntry = (key: string) => {
    const target = data.items.find((i) => i.key === key || i.handler?.id === key || i.triggerId === key);
    if (!target) return;
    setSchemaView(null);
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

  const openGraphqlType = (typeName: string, fromOperation?: EntrypointItem | null) => {
    const clean = unwrapGraphqlTypeName(typeName);
    if (!clean) return;
    setSchemaView((prev) => {
      if (prev?.kind === "type") {
        if (prev.typeName === clean) return prev;
        return { kind: "type", typeName: clean, trail: [...prev.trail.slice(-6), { kind: "type", typeName: clean }] };
      }
      const trail: UnifiedSchemaBreadcrumb[] = [];
      if (fromOperation) {
        trail.push({ kind: "op", key: fromOperation.key, label: fromOperation.pathOrName });
      }
      trail.push({ kind: "type", typeName: clean });
      return { kind: "type", typeName: clean, trail };
    });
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
        setLogicExpanded(true);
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

  const gridClass = `ep-grid ${data.items.length === 1 ? "single-item" : ""}`;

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
              {sidebarSections.length === 0 && (
                <div style={{ fontSize: 12, color: "var(--text-faint)", padding: "8px 4px" }}>
                  No matching entrypoints.
                </div>
              )}
              {sidebarSections.map((sec, secIdx) => {
                const isMultiSection = sidebarSections.length > 1;
                const isSingleDefaultNonHttp =
                  sec.section !== "http" && sec.groups.length === 1 && sec.groups[0]!.subGroups.length === 0;
                const secHasCollapsible = sec.groups.some((g) => !g.isFlatSingletons);

                const renderItemRow = (it: EntrypointItem, g: SidebarGroup, subGroup?: SidebarSubGroup) => {
                  const isActive = activeItem?.key === it.key;
                  const diffMeta = endpointDiffMeta(it.diffKind);
                  const isRemoved = it.diffKind === "removed";
                  const displayPath = formatSidebarItemPath(it, g, subGroup);
                  const shortVerb = it.verb === "DELETE" ? "DEL" : it.verb;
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
                        borderLeft: diffMeta ? `3px solid ${diffMeta.accentColor}` : undefined,
                      }}
                      onClick={() => selectEntry(it.key)}
                      title={it.signature}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                        <span
                          className={`ep-verb ep-verb-compact ${verbClass(it.verb, it.kind)}`}
                          style={{ opacity: isRemoved ? 0.65 : 1 }}
                        >
                          {shortVerb}
                        </span>
                        <span
                          className="mono ep-rail-path"
                          style={{
                            fontWeight: isActive ? 700 : 500,
                            color: isRemoved ? "var(--rose-ink)" : isActive ? "var(--text)" : "var(--text-muted)",
                            textDecoration: isRemoved ? "line-through" : undefined,
                            opacity: isRemoved ? 0.8 : 1,
                          }}
                        >
                          <PathTokens path={displayPath} />
                        </span>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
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
                };

                if (isSingleDefaultNonHttp) {
                  const g = sec.groups[0]!;
                  const open = isGroupExpanded(g);
                  const hasActive = groupContainsActive(g);
                  return (
                    <div
                      key={sec.section}
                      className={`ep-sidebar-section ${secIdx > 0 ? "has-divider" : ""}`}
                    >
                      <button
                        type="button"
                        className={`ep-sidebar-section-toggle ${hasActive && !open ? "has-active" : ""}`}
                        onClick={() => toggleGroupNode(g.id, open)}
                        aria-expanded={open}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                          <span>{sec.label}</span>
                        </span>
                        <span className="ep-tree-count">{sec.totalCount}</span>
                      </button>
                      {open && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 1, marginTop: 2 }}>
                          {g.directItems.map((it) => renderItemRow(it, g))}
                        </div>
                      )}
                    </div>
                  );
                }

                const sectionNodeId = `__section__:${sec.section}`;
                const sectionOpen =
                  sectionNodeId in groupOpenMap ? Boolean(groupOpenMap[sectionNodeId]) : true;
                const sectionHasActive = sec.groups.some((g) => groupContainsActive(g));

                return (
                  <div
                    key={sec.section}
                    className={`ep-sidebar-section ${secIdx > 0 ? "has-divider" : ""}`}
                  >
                    {(isMultiSection || secHasCollapsible) && (
                      <div className="ep-sidebar-section-hdr" style={{ padding: 0 }}>
                        <button
                          type="button"
                          className={`ep-sidebar-section-toggle ${sectionHasActive && !sectionOpen ? "has-active" : ""}`}
                          style={{ flex: 1 }}
                          onClick={() => toggleGroupNode(sectionNodeId, sectionOpen)}
                          aria-expanded={sectionOpen}
                        >
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                            {sectionOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            <span>{sec.label}</span>
                          </span>
                          <span className="ep-tree-count">{sec.totalCount}</span>
                        </button>
                        {sectionOpen && sec.section === "graphql" && graphqlSchema && (
                          <button
                            type="button"
                            className={`ep-tree-expand-all ${schemaView?.kind === "sdl" ? "active" : ""}`}
                            style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
                            onClick={() => setSchemaView((v) => (v?.kind === "sdl" ? null : { kind: "sdl" }))}
                            title="View full GraphQL Schema SDL"
                          >
                            <Code2 size={11} /> SDL
                          </button>
                        )}
                        {sectionOpen && sec.section === "http" && hasCollapsibleGroups && (
                          <button
                            type="button"
                            className="ep-tree-expand-all"
                            onClick={toggleAllGroups}
                          >
                            {allCollapsibleExpanded ? "Collapse all" : "Expand all"}
                          </button>
                        )}
                      </div>
                    )}

                    {sectionOpen && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      {sec.groups.map((g) => {
                        const open = isGroupExpanded(g);
                        const hasActive = groupContainsActive(g);

                        if (g.isFlatSingletons) {
                          return (
                            <div key={g.id} className="ep-tree-group">
                              {(!isMultiSection || sec.groups.length > 1) && (
                                <div className="ep-rail-group-hdr">
                                  <span>{g.label}</span>
                                  <span>{g.totalCount}</span>
                                </div>
                              )}
                              <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                                {g.directItems.map((it) => renderItemRow(it, g))}
                              </div>
                            </div>
                          );
                        }

                        return (
                          <div key={g.id} className="ep-tree-group">
                            <button
                              type="button"
                              className={`ep-tree-folder ${open ? "is-open" : ""} ${hasActive && !open ? "has-active" : ""}`}
                              onClick={() => toggleGroupNode(g.id, open)}
                              aria-expanded={open}
                              title={g.label}
                            >
                              <span className="ep-tree-folder-left">
                                {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                <span className="ep-tree-folder-label">{g.label}</span>
                              </span>
                              <span className="ep-tree-count">{g.totalCount}</span>
                            </button>

                            {open && (
                              <div className="ep-tree-children">
                                {g.directItems.map((it) => renderItemRow(it, g))}
                                {g.subGroups.map((sg) => {
                                  const subOpen = isSubGroupExpanded(sg);
                                  const subActive = subGroupContainsActive(sg);
                                  return (
                                    <div key={sg.id} className="ep-tree-subgroup">
                                      <button
                                        type="button"
                                        className={`ep-tree-subfolder ${subOpen ? "is-open" : ""} ${subActive && !subOpen ? "has-active" : ""}`}
                                        onClick={() => toggleGroupNode(sg.id, subOpen)}
                                        aria-expanded={subOpen}
                                        title={`${g.label}/${sg.label}`}
                                      >
                                        <span className="ep-tree-folder-left">
                                          {subOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                          <span className="ep-tree-folder-label mono">{sg.label}</span>
                                        </span>
                                        <span className="ep-tree-count">{sg.items.length}</span>
                                      </button>
                                      {subOpen && (
                                        <div className="ep-tree-subchildren">
                                          {sg.items.map((it) => renderItemRow(it, g, sg))}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {/* Integrated GraphQL Schema Types folder inside GraphQL API section */}
                      {sec.section === "graphql" && filteredGraphqlTypes.length > 0 && (() => {
                        const typesOpen = schemaTypesOpen !== null ? schemaTypesOpen : query.trim().length > 0;
                        return (
                          <div className="ep-tree-group" style={{ marginTop: 2 }}>
                            <button
                              type="button"
                              className={`ep-tree-folder ${typesOpen ? "is-open" : ""} ${schemaView?.kind === "type" && !typesOpen ? "has-active" : ""}`}
                              onClick={() => setSchemaTypesOpen(!typesOpen)}
                              aria-expanded={typesOpen}
                              title="GraphQL Schema Types"
                            >
                              <span className="ep-tree-folder-left">
                                {typesOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                <Braces size={12} color="var(--accent)" />
                                <span className="ep-tree-folder-label">Schema Types</span>
                              </span>
                              <span className="ep-tree-count">{filteredGraphqlTypes.length}</span>
                            </button>
                            {typesOpen && (
                              <div className="ep-tree-children">
                                {filteredGraphqlTypes.map((t) => {
                                  const isTypeActive = schemaView?.kind === "type" && schemaView.typeName === t.name;
                                  const kindTag = t.kind === "input" ? "IN" : t.kind === "enum" ? "ENUM" : "TYPE";
                                  return (
                                    <button
                                      key={t.name}
                                      type="button"
                                      className={`ep-rail-item ${isTypeActive ? "active" : ""}`}
                                      onClick={() =>
                                        setSchemaView({
                                          kind: "type",
                                          typeName: t.name,
                                          trail: [{ kind: "type", typeName: t.name }],
                                        })
                                      }
                                      title={`${t.kind} ${t.name} (${t.fields.length} fields)`}
                                    >
                                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                                        <span
                                          className={`ep-verb ep-verb-compact ${
                                            t.kind === "input" ? "verb-gql-mutation" : "verb-gql-query"
                                          }`}
                                          style={{ opacity: 0.85 }}
                                        >
                                          {kindTag}
                                        </span>
                                        <span
                                          className="mono ep-rail-path"
                                          style={{
                                            fontWeight: isTypeActive ? 700 : 500,
                                            color: isTypeActive ? "var(--text)" : "var(--text-muted)",
                                          }}
                                        >
                                          {t.name}
                                        </span>
                                      </div>
                                      <span style={{ fontSize: 10, color: "var(--text-faint)", flexShrink: 0 }}>
                                        {t.fields.length}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                    )}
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

        {/* Pane 2: Center Cause-and-Effect Canvas (Unified Operations, Types & SDL) */}
        {schemaView?.kind === "sdl" && graphqlSchema ? (
          <div className="ep-center">
            <GraphqlSdlView index={graphqlSchema} onBack={() => setSchemaView(null)} />
          </div>
        ) : schemaView?.kind === "type" && graphqlSchema ? (
          <div className="ep-center">
            <GraphqlTypeInspectorView
              index={graphqlSchema}
              typeName={schemaView.typeName}
              trail={schemaView.trail}
              onSelectType={(nextType) => openGraphqlType(nextType, activeItem)}
              onSelectOperation={(opKey) => selectEntry(opKey)}
              onSelectBreadcrumb={(idx) => {
                const crumb = schemaView.trail[idx];
                if (!crumb) return;
                if (crumb.kind === "op") {
                  selectEntry(crumb.key);
                } else {
                  setSchemaView({
                    kind: "type",
                    typeName: crumb.typeName,
                    trail: schemaView.trail.slice(0, idx + 1),
                  });
                }
              }}
              onBack={() => {
                if (schemaView.trail.length <= 1) {
                  setSchemaView(null);
                  return;
                }
                const prev = schemaView.trail[schemaView.trail.length - 2]!;
                if (prev.kind === "op") {
                  selectEntry(prev.key);
                } else {
                  setSchemaView({
                    kind: "type",
                    typeName: prev.typeName,
                    trail: schemaView.trail.slice(0, -1),
                  });
                }
              }}
            />
          </div>
        ) : activeItem && (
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
                  {activeItem.richEndpoint?.graphql?.operation && (
                    <>
                      {activeItem.richEndpoint.graphql.returnType && (
                        <button
                          type="button"
                          className="badge mono"
                          style={{
                            fontSize: 10.5,
                            flexShrink: 0,
                            cursor: "pointer",
                            border: "1px solid color-mix(in oklab, var(--accent) 30%, transparent)",
                            background: "var(--accent-soft)",
                            color: "var(--accent)",
                          }}
                          title={`Inspect ${unwrapGraphqlTypeName(activeItem.richEndpoint.graphql.returnType)} type definition`}
                          onClick={() => {
                            const base = unwrapGraphqlTypeName(activeItem.richEndpoint?.graphql?.returnType);
                            if (base) openGraphqlType(base, activeItem);
                          }}
                        >
                          → {activeItem.richEndpoint.graphql.returnType}
                        </button>
                      )}
                      <span className="badge mono" style={{ fontSize: 10.5, flexShrink: 0 }} title="GraphQL HTTP endpoint">
                        {activeItem.richEndpoint.graphql.endpointPath}
                      </span>
                    </>
                  )}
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
                              if (next) setLogicExpanded(true);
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

            {/* 1. Request Contract (open by default, collapsible) */}
            {activeItem.richEndpoint && (
              <RequestSignatureCard
                ep={activeItem.richEndpoint}
                knownGraphqlTypes={knownGraphqlTypes}
                onSelectGraphqlType={(t) => openGraphqlType(t, activeItem)}
              />
            )}

            {/* 2. Responses & Failure Modes / Return Type (contract-first, synced with WireRail) */}
            <ResponsesSection
              item={activeItem}
              activeStatus={activeStatus}
              onSelectStatus={(st) => {
                setActiveStatus(st);
                setHighlightStatus((cur) => (cur === st ? null : st));
              }}
              knownGraphqlTypes={knownGraphqlTypes}
              onSelectGraphqlType={(t) => openGraphqlType(t, activeItem)}
            />

            {/* 3. Execution Logic (collapsed by default — Timeline Spine, Sequence Diagram, or AST Call Graph) */}
            {comp && (
              (() => {
                const hasSteps = Boolean(activeItem.handler && activeItem.handler.steps.length > 0);
                const hasCallGraph = Boolean(space?.component_code_info?.[comp.id]?.call_graph_summary);
                if (!hasSteps && !hasCallGraph) {
                  return (
                    <div
                      className="ep-card"
                      style={{ background: "var(--bg)", borderColor: "var(--border)", padding: "12px 16px" }}
                    >
                      <div style={{ fontSize: 12, color: "var(--text-faint)", lineHeight: 1.5 }}>
                        {activeItem.diffKind === "added"
                          ? "Planned new endpoint — internal handler steps will be added when this capability is built."
                          : "Endpoint contract detected from source code. No modeled execution steps yet."}
                      </div>
                    </div>
                  );
                }
                const stepCount = activeItem.handler?.steps.length ?? 0;
                const hasBranches = Boolean(
                  activeItem.handler?.steps.some(
                    (s) =>
                      (s.then && s.then.length > 0) ||
                      (s.else && s.else.length > 0) ||
                      (s.steps && s.steps.length > 0) ||
                      (s.try && s.try.length > 0) ||
                      (s.catch && s.catch.length > 0) ||
                      (s.finally && s.finally.length > 0) ||
                      (s.parallel && s.parallel.length > 0) ||
                      (s.retry?.exhausted && s.retry.exhausted.length > 0),
                  ),
                );
                return (
                  <div className="ep-card" style={{ padding: logicExpanded ? "14px 18px 16px" : "12px 16px" }}>
                    <div className="ep-logic-hdr">
                      <button
                        type="button"
                        className="ep-collapse-hdr"
                        style={{ flex: 1 }}
                        onClick={() => setLogicExpanded((v) => !v)}
                        aria-expanded={logicExpanded}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flexWrap: "wrap" }}>
                          {logicExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          <GitBranch size={12} color="var(--text-muted)" />
                          <span className="section-title" style={{ margin: 0 }}>
                            Execution Logic
                          </span>
                          {stepCount > 0 && (
                            <span className="badge" style={{ fontSize: 10.5, fontVariantNumeric: "tabular-nums" }}>
                              {stepCount} {stepCount === 1 ? "step" : "steps"}
                            </span>
                          )}
                          {!logicExpanded && activeItem.touches.length > 0 && (
                            <span style={{ fontSize: 11.5, color: "var(--text-faint)" }}>
                              · touches {activeItem.touches.map((t) => t.owner).slice(0, 3).join(", ")}
                              {activeItem.touches.length > 3 ? ` +${activeItem.touches.length - 3}` : ""}
                            </span>
                          )}
                        </div>
                      </button>

                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                        {logicExpanded && viewMode === "timeline" && hasBranches && (
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ fontSize: 11, padding: "3px 8px", color: "var(--text-muted)" }}
                            onClick={() =>
                              setBranchControl((cur) => ({
                                expanded: !cur.expanded,
                                version: cur.version + 1,
                              }))
                            }
                            title={branchControl.expanded ? "Collapse all branches" : "Expand all branches"}
                          >
                            {branchControl.expanded ? "Collapse branches" : "Expand branches"}
                          </button>
                        )}
                        <div className="pill-group" style={{ display: "inline-flex", flexShrink: 0 }}>
                          {hasSteps && (
                            <>
                              <button
                                type="button"
                                className={`icon-btn ${logicExpanded && viewMode === "timeline" ? "active" : ""}`}
                                style={{ fontSize: 11, padding: "3px 8px" }}
                                onClick={() => {
                                  setViewMode("timeline");
                                  setLogicExpanded(true);
                                }}
                                title="Execution Spine (press s)"
                              >
                                <ListTree size={12} /> Timeline
                              </button>
                              <button
                                type="button"
                                className={`icon-btn ${logicExpanded && viewMode === "sequence" ? "active" : ""}`}
                                style={{ fontSize: 11, padding: "3px 8px" }}
                                onClick={() => {
                                  setViewMode("sequence");
                                  setLogicExpanded(true);
                                }}
                                title="Swimlane Sequence Diagram (press s)"
                              >
                                <Workflow size={12} /> Sequence
                              </button>
                            </>
                          )}
                          {hasCallGraph && (
                            <button
                              type="button"
                              className={`icon-btn ${logicExpanded && viewMode === "callgraph" ? "active" : ""}`}
                              style={{ fontSize: 11, padding: "3px 8px" }}
                              onClick={() => {
                                setViewMode("callgraph");
                                setLogicExpanded(true);
                              }}
                              title="AST Call Graph (zero-build)"
                            >
                              <Network size={12} /> Call Graph
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {logicExpanded && (
                      <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
                        {viewMode === "callgraph" && space ? (
                          (() => {
                            const codeInfo = space.component_code_info?.[comp.id];
                            const parseCite = (raw: unknown, citeBase?: string): { file?: string; line?: number } => {
                              if (typeof raw === "string") {
                                const trimmed = raw.trim();
                                if (trimmed.startsWith("#")) {
                                  const lm = trimmed.match(/^#L(\d+)(?:-L?\d+)?$/);
                                  const baseParts = citeBase?.split(":");
                                  const baseFile = baseParts
                                    ? baseParts.length > 1
                                      ? baseParts.slice(1).join(":")
                                      : baseParts[0]
                                    : undefined;
                                  return { file: baseFile, line: lm?.[1] ? Number.parseInt(lm[1], 10) : undefined };
                                }
                                const m = trimmed.match(/^(?:([^:#]+):)?([^#]+?)(?:#L(\d+)(?:-L?\d+)?)?$/);
                                if (m) {
                                  return { file: m[2], line: m[3] ? Number.parseInt(m[3], 10) : undefined };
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
                            if (activeItem.handler?.cites?.[0]) {
                              const c = parseCite(activeItem.handler.cites[0], activeItem.handler.cite_base);
                              tFile = c.file;
                              tLine = c.line;
                            }
                            if (!tFile && activeItem.handler?.cite_base) {
                              const parts = activeItem.handler.cite_base.split(":");
                              tFile = parts.length > 1 ? parts.slice(1).join(":") : parts[0];
                            }
                            const richCites = (activeItem.richEndpoint as { readonly cites?: readonly unknown[] } | undefined)?.cites;
                            if ((!tFile || !tLine) && richCites?.[0]) {
                              const c = parseCite(richCites[0]);
                              tFile = tFile ?? c.file;
                              tLine = tLine ?? c.line;
                            }
                            if ((!tFile || !tLine || !tSym) && codeInfo?.matched_surfaces) {
                              const normP = activeItem.pathOrName.replace(/\/+$/, "").toLowerCase();
                              const matchSurf = codeInfo.matched_surfaces.find(
                                (s) =>
                                  s.kind === "route" &&
                                  String(s.details?.method ?? "").toUpperCase() === activeItem.verb.toUpperCase() &&
                                  String(s.details?.path ?? "").replace(/\/+$/, "").toLowerCase() === normP,
                              );
                              if (matchSurf) {
                                tFile = tFile ?? matchSurf.file;
                                tLine = tLine ?? matchSurf.lines?.[0];
                                tSym = tSym ?? matchSurf.symbol;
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
                          })()
                        ) : activeItem.handler && viewMode === "sequence" ? (
                          <SequenceDiagram
                            compName={comp.slug}
                            triggerLabel={activeItem.signature}
                            triggerKind={activeItem.kind}
                            steps={activeItem.handler.steps}
                            proceduresById={data.proceduresById}
                            resolveTarget={data.resolveTarget}
                            onNavigate={(id) => onNavigate(id)}
                          />
                        ) : activeItem.handler ? (
                          <ExecutionSpine
                            steps={activeItem.handler.steps}
                            citeBase={activeItem.handler.cite_base}
                            onNavigate={(id) => onNavigate(id)}
                            diffByStepId={activeStepDiff}
                            resolveTarget={data.resolveTarget}
                            proceduresById={data.proceduresById}
                            highlightTargetOwner={effectiveHighlightOwner}
                            highlightStatus={highlightStatus}
                            branchControl={branchControl}
                            onSelectStatus={(st) => {
                              setActiveStatus(st);
                              setHighlightStatus((cur) => (cur === st ? null : st));
                            }}
                          />
                        ) : null}
                      </div>
                    )}
                  </div>
                );
              })()
            )}

            {/* 4. Wire Examples & Contextual Metadata (moved below Execution Logic for full-width reading) */}
            <WireRail
              item={activeItem}
              space={space}
              activeStatus={activeStatus}
              onSelectStatus={(st) => {
                setActiveStatus(st);
                setHighlightStatus(null);
              }}
              onNavigate={(id) => onNavigate(id)}
              onSelectEntryKey={(k) => selectEntry(k)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
