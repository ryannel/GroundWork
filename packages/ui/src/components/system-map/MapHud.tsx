import {
  ArrowLeftRight,
  Box,
  Boxes,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Database,
  Eye,
  FolderGit2,
  GitMerge,
  Globe,
  Layers,
  LayoutGrid,
  MessageSquare,
  Package,
  RotateCcw,
  Server,
  SlidersHorizontal,
  Split,
  Wrench,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConnectionMode, EdgeLayer } from "../../utils/mapEdges";
import {
  computeSystemGrouping,
  systemChildCount,
  systemCounts,
  type CanvasSystem,
} from "../../utils/mapGrouping";
import { edgeSelectionId } from "../../utils/mapSpotlight";
import type { MapHudProps } from "./types";

export interface MapTopBarProps extends MapHudProps {
  readonly onAnyMenuOpenChange?: (open: boolean) => void;
}

type ScopeRow = {
  readonly id: string;
  readonly kind: "domain" | "system" | "unit" | "component";
  readonly label: string;
  readonly depth: number;
  readonly subtitle?: string;
  readonly count?: number;
  readonly kindTag?: string;
  readonly hasChildren?: boolean;
  readonly isExpanded?: boolean;
  readonly ownerSystemId?: string;
};

type EdgeLayerRow = {
  readonly layer: EdgeLayer;
  readonly label: string;
  readonly color: string;
  readonly dash?: string;
  readonly show: boolean;
};

function plural(n: number, singular: string, pluralWord = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

function getDomainAncestors(
  domId: string,
  getDomainParent: (id: string) => string | undefined,
): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let curr: string | undefined = domId;
  while (curr && !seen.has(curr)) {
    seen.add(curr);
    chain.push(curr);
    curr = getDomainParent(curr);
  }
  return chain;
}

export const MapTopBar = memo(function MapTopBar({
  systems,
  externals,
  edges,
  selectedId,
  effectiveSelectedId,
  focusedSystemId,
  focusScope,
  focusTrail,
  orderedDomainOptions,
  focusedSubDomainIds,
  expandedDomains,
  expandedSystems,
  expandedUnits,
  inScopeUnitIds,
  allDomainIds,
  visibleModel,
  hideLibraries,
  compactInfra,
  hideSupportModules,
  isolateEgo,
  directDepsOnly,
  connectionMode,
  showBusinessExternals,
  showInfraExternals,
  showInternalEdges,
  hiddenEdgeLayers,
  hasLibraries,
  hasDependsEdges,
  hasUnresolvedEdges,
  hasCollapsibleDomains,
  isLayoutLoading,
  toolbarExtra,
  getDomainParent,
  getDomainLabel,
  onSelect,
  onFocusSystem,
  onExpandDomains,
  onExpandUnits,
  onRequestExpandAllUnits,
  onExpandAllSystems,
  onCollapseAllSystems,
  onSetHideLibraries,
  onSetCompactInfra,
  onSetHideSupportModules,
  onSetIsolateEgo,
  onSetDirectDepsOnly,
  onSetConnectionMode,
  onSetShowBusinessExternals,
  onSetShowInfraExternals,
  onSetShowInternalEdges,
  onToggleEdgeLayer,
  onResetView,
  onRequestAutoFit,
  onAnyMenuOpenChange,
}: MapTopBarProps) {
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  const [legendMenuOpen, setLegendMenuOpen] = useState(false);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [scopeQuery, setScopeQuery] = useState("");
  const [scopeActiveIdx, setScopeActiveIdx] = useState(0);
  const [scopeCollapsedIds, setScopeCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [scopeExpandedSystemIds, setScopeExpandedSystemIds] = useState<ReadonlySet<string>>(() => new Set());

  const displayMenuRef = useRef<HTMLDivElement>(null);
  const legendMenuRef = useRef<HTMLDivElement>(null);
  const scopeMenuRef = useRef<HTMLDivElement>(null);
  const scopeInputRef = useRef<HTMLInputElement>(null);
  const scopeListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDisplayMenuOpen(false);
    setLegendMenuOpen(false);
    setScopeMenuOpen(false);
  }, [selectedId]);

  useEffect(() => {
    onAnyMenuOpenChange?.(displayMenuOpen || legendMenuOpen || scopeMenuOpen);
  }, [displayMenuOpen, legendMenuOpen, scopeMenuOpen, onAnyMenuOpenChange]);

  useEffect(() => {
    if (!scopeMenuOpen) return;
    setScopeQuery("");
    setScopeActiveIdx(0);
    const t = window.setTimeout(() => {
      scopeInputRef.current?.focus();
      const cur = scopeListRef.current?.querySelector(".canvas-scope-row.current") as HTMLElement | null;
      cur?.scrollIntoView({ block: "center" });
    }, 10);
    return () => window.clearTimeout(t);
  }, [scopeMenuOpen]);

  useEffect(() => {
    if (!displayMenuOpen && !legendMenuOpen && !scopeMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (displayMenuOpen && displayMenuRef.current && !displayMenuRef.current.contains(e.target as Node)) {
        setDisplayMenuOpen(false);
      }
      if (legendMenuOpen && legendMenuRef.current && !legendMenuRef.current.contains(e.target as Node)) {
        setLegendMenuOpen(false);
      }
      if (scopeMenuOpen && scopeMenuRef.current && !scopeMenuRef.current.contains(e.target as Node)) {
        setScopeMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDisplayMenuOpen(false);
        setLegendMenuOpen(false);
        setScopeMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [displayMenuOpen, legendMenuOpen, scopeMenuOpen]);

  const canSwitchScope = systems.length > 1 || orderedDomainOptions.length > 0;
  const q = scopeQuery.trim().toLowerCase();

  const toggleDomainBranch = useCallback((domId: string) => {
    setScopeCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(domId)) next.delete(domId);
      else next.add(domId);
      return next;
    });
  }, []);

  const toggleSystemBranch = useCallback((sysId: string) => {
    setScopeExpandedSystemIds((prev) => {
      const next = new Set(prev);
      if (next.has(sysId)) next.delete(sysId);
      else next.add(sysId);
      return next;
    });
  }, []);

  // Only build the hierarchical/filtered scope picker rows when the scope menu is actually open.
  const flatScopeItems = useMemo<readonly ScopeRow[]>(() => {
    if (!scopeMenuOpen || !canSwitchScope) return [];

    const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const domainIdsInOrder = new Set(orderedDomainOptions.map((d) => d.id));
    const systemsByDomain = new Map<string, CanvasSystem[]>();
    const unassignedSystems: CanvasSystem[] = [];
    for (const s of systems) {
      const domId = s.system.domain ?? "domain:general";
      if (domainIdsInOrder.has(domId)) {
        const list = systemsByDomain.get(domId) ?? [];
        list.push(s);
        systemsByDomain.set(domId, list);
      } else {
        unassignedSystems.push(s);
      }
    }
    for (const list of systemsByDomain.values()) {
      list.sort((a, b) => a.system.name.localeCompare(b.system.name));
    }
    unassignedSystems.sort((a, b) => a.system.name.localeCompare(b.system.name));

    const childDomainsByParent = new Map<string, string[]>();
    const rootDomainIds: string[] = [];
    for (const d of orderedDomainOptions) {
      const parent = getDomainParent(d.id);
      if (parent && domainIdsInOrder.has(parent)) {
        const list = childDomainsByParent.get(parent) ?? [];
        list.push(d.id);
        childDomainsByParent.set(parent, list);
      } else {
        rootDomainIds.push(d.id);
      }
    }

    const domainSystemCount = (domId: string): number => {
      let total = systemsByDomain.get(domId)?.length ?? 0;
      for (const child of childDomainsByParent.get(domId) ?? []) {
        total += domainSystemCount(child);
      }
      return total;
    };

    const domainPathLabel = (domId: string): string =>
      getDomainAncestors(domId, getDomainParent)
        .reverse()
        .map((id) => getDomainLabel(id))
        .join(" › ");

    const getSystemChildren = (s: CanvasSystem, depth: number, pathPrefix: string): ScopeRow[] => {
      if (s.components.length === 0) return [];
      const grouping = computeSystemGrouping(s, edges, { hideLibraries });
      const rows: ScopeRow[] = [];
      const unitMemberIds = new Set<string>();
      for (const u of grouping.units) {
        for (const cid of u.componentIds) unitMemberIds.add(cid);
        rows.push({
          id: u.id,
          kind: "unit",
          label: u.name,
          depth,
          subtitle: pathPrefix,
          count: u.componentIds.length,
          ownerSystemId: s.id,
        });
      }
      const standalone = s.components
        .filter((c) => !unitMemberIds.has(c.id))
        .slice()
        .sort((a, b) => a.component.name.localeCompare(b.component.name));
      for (const c of standalone) {
        rows.push({
          id: c.id,
          kind: "component",
          label: c.component.name,
          depth,
          subtitle: pathPrefix,
          kindTag: c.component.kind,
          ownerSystemId: s.id,
        });
      }
      return rows;
    };

    const isSystemExpandedInScope = (sysId: string): boolean => {
      const defaultOpen = focusedSystemId === sysId || focusScope?.unitOwnerSystemId === sysId;
      return scopeExpandedSystemIds.has(sysId) ? !defaultOpen : defaultOpen;
    };

    const rows: ScopeRow[] = [];

    if (!q) {
      const visitDomain = (domId: string, depth: number) => {
        const subDomains = childDomainsByParent.get(domId) ?? [];
        const domSystems = systemsByDomain.get(domId) ?? [];
        const hasChildren = subDomains.length > 0 || domSystems.length > 0;
        const isExpanded = !scopeCollapsedIds.has(domId);
        rows.push({
          id: domId,
          kind: "domain",
          kindTag: depth > 0 ? "sub-domain" : "domain",
          label: getDomainLabel(domId),
          depth,
          count: domainSystemCount(domId),
          hasChildren,
          isExpanded,
        });
        if (!isExpanded) return;
        for (const subId of subDomains) visitDomain(subId, depth + 1);
        for (const s of domSystems) {
          const hasLoadedChildren = s.components.length > 0;
          const sysExpanded = hasLoadedChildren && isSystemExpandedInScope(s.id);
          rows.push({
            id: s.id,
            kind: "system",
            kindTag: "system",
            label: s.system.name,
            depth: depth + 1,
            count: systemCounts(s).components,
            hasChildren: hasLoadedChildren,
            isExpanded: sysExpanded,
          });
          if (sysExpanded) {
            const prefix = `${domainPathLabel(domId)} › ${s.system.name}`;
            rows.push(...getSystemChildren(s, depth + 2, prefix));
          }
        }
      };

      for (const rootId of rootDomainIds) visitDomain(rootId, 0);
      for (const s of unassignedSystems) {
        const hasLoadedChildren = s.components.length > 0;
        const sysExpanded = hasLoadedChildren && isSystemExpandedInScope(s.id);
        rows.push({
          id: s.id,
          kind: "system",
          label: s.system.name,
          depth: 0,
          count: systemCounts(s).components,
          hasChildren: hasLoadedChildren,
          isExpanded: sysExpanded,
        });
        if (sysExpanded) {
          rows.push(...getSystemChildren(s, 1, s.system.name));
        }
      }
    } else {
      const matchesQuery = (text: string) => {
        const lower = text.toLowerCase();
        return qTokens.every((t) => lower.includes(t));
      };
      for (const d of orderedDomainOptions) {
        const parent = getDomainParent(d.id);
        const sub = parent ? domainPathLabel(parent) : undefined;
        if (matchesQuery(`${d.label} ${d.id} ${sub ?? ""}`)) {
          rows.push({
            id: d.id,
            kind: "domain",
            kindTag: parent ? "sub-domain" : "domain",
            label: d.label,
            depth: 0,
            subtitle: sub,
            count: domainSystemCount(d.id),
          });
        }
      }
      for (const s of systems) {
        const domPath = s.system.domain && domainIdsInOrder.has(s.system.domain)
          ? domainPathLabel(s.system.domain)
          : undefined;
        if (matchesQuery(`${s.system.name} ${s.id} ${domPath ?? ""}`)) {
          rows.push({
            id: s.id,
            kind: "system",
            kindTag: "system",
            label: s.system.name,
            depth: 0,
            subtitle: domPath,
            count: systemCounts(s).components,
          });
        }
        if (s.components.length > 0) {
          const prefix = domPath ? `${domPath} › ${s.system.name}` : s.system.name;
          for (const child of getSystemChildren(s, 0, prefix)) {
            if (matchesQuery(`${child.label} ${child.id} ${prefix}`)) {
              rows.push(child);
            }
          }
        }
      }
    }

    return rows;
  }, [
    scopeMenuOpen,
    canSwitchScope,
    q,
    orderedDomainOptions,
    systems,
    edges,
    hideLibraries,
    scopeCollapsedIds,
    scopeExpandedSystemIds,
    focusedSystemId,
    focusScope,
    getDomainParent,
    getDomainLabel,
  ]);

  const safeActiveIdx = flatScopeItems.length > 0 ? Math.min(scopeActiveIdx, flatScopeItems.length - 1) : 0;

  const pickScope = useCallback(
    (id: string | null) => {
      onFocusSystem(id);
      setScopeMenuOpen(false);
    },
    [onFocusSystem],
  );

  const pickRow = useCallback(
    (row: ScopeRow) => {
      if (row.kind === "component") {
        if (row.ownerSystemId && focusedSystemId !== row.ownerSystemId) {
          onFocusSystem(row.ownerSystemId);
        }
        onSelect(row.id);
        setScopeMenuOpen(false);
        return;
      }
      pickScope(row.id);
    },
    [focusedSystemId, onFocusSystem, onSelect, pickScope],
  );

  // Detail-level & display computations
  const rootDomainIds = useMemo(
    () => orderedDomainOptions.filter((d) => d.depth === 0).map((d) => d.id),
    [orderedDomainOptions],
  );
  const subDomainIds = useMemo(
    () => orderedDomainOptions.filter((d) => d.depth > 0).map((d) => d.id),
    [orderedDomainOptions],
  );
  const hasNestedSubDomains = !focusScope && subDomainIds.length > 0;

  const collapsibleDomainIds = !focusScope ? allDomainIds : focusedSubDomainIds;
  const allDomainsExpanded = !hasCollapsibleDomains || collapsibleDomainIds.every((id) => expandedDomains.has(id));
  const anyExpandedNow = focusScope?.kind === "system" || focusScope?.kind === "unit" || expandedSystems.size > 0;

  const inScopeExpandableIds = useMemo(() => {
    if (focusScope?.kind === "domain") {
      return systems
        .filter((s) => focusScope.ownedSystemIds.has(s.id) && systemChildCount(s) > 0)
        .map((s) => s.id);
    }
    if (!focusScope) {
      return systems.filter((s) => systemChildCount(s) > 0).map((s) => s.id);
    }
    return [];
  }, [focusScope, systems]);

  const isSystemUnitControls = focusScope?.kind === "system" && inScopeUnitIds.length > 0;
  const showHierarchyControls =
    isSystemUnitControls ||
    ((!focusScope || focusScope.kind === "domain") &&
      (hasCollapsibleDomains ||
        (inScopeExpandableIds.length > 0 &&
          Boolean(onExpandAllSystems || anyExpandedNow) &&
          Boolean(onCollapseAllSystems))));

  const scopedAllExternals = useMemo(
    () => (focusScope ? externals.filter((ext) => focusScope.visibleExternalIds.has(ext.id)) : externals),
    [focusScope, externals],
  );
  const infraExternalCount = useMemo(
    () => scopedAllExternals.filter((e) => e.external.boundary === "third_party" && e.external.role === "infrastructure").length,
    [scopedAllExternals],
  );
  const businessExternalCount = useMemo(
    () => scopedAllExternals.filter((e) => e.external.boundary === "third_party" && e.external.role !== "infrastructure").length,
    [scopedAllExternals],
  );
  const internalEdgeCount = useMemo(
    () => scopedAllExternals.filter((e) => e.external.boundary !== "third_party").length,
    [scopedAllExternals],
  );
  const defaultShowInternalEdges = useMemo(
    () => externals.filter((e) => e.external.boundary !== "third_party").length <= 6,
    [externals],
  );

  const hasSelectedNode = Boolean(effectiveSelectedId && !effectiveSelectedId.startsWith("edge:"));
  const showDisplayControls = scopedAllExternals.length > 0 || anyExpandedNow || hasSelectedNode;

  const nonDefaultCount =
    (infraExternalCount > 0 && showInfraExternals ? 1 : 0) +
    (businessExternalCount > 0 && !showBusinessExternals ? 1 : 0) +
    (internalEdgeCount > 0 && showInternalEdges !== defaultShowInternalEdges ? 1 : 0) +
    (anyExpandedNow && !hideSupportModules ? 1 : 0) +
    (anyExpandedNow && !compactInfra ? 1 : 0) +
    (anyExpandedNow && compactInfra && hasLibraries && !hideLibraries ? 1 : 0) +
    (anyExpandedNow && directDepsOnly ? 1 : 0) +
    (isolateEgo ? 1 : 0) +
    (connectionMode !== "grouped" ? 1 : 0) +
    (hiddenEdgeLayers.size > 0 ? 1 : 0);

  const allInScopeSystemsExpanded =
    inScopeExpandableIds.length > 0 && inScopeExpandableIds.every((id) => expandedSystems.has(id));
  const allInScopeUnitsExpanded =
    inScopeUnitIds.length > 0 && inScopeUnitIds.every((id) => expandedUnits.has(id));
  const onlyRootsExpanded =
    hasNestedSubDomains &&
    rootDomainIds.every((id) => expandedDomains.has(id)) &&
    subDomainIds.every((id) => !expandedDomains.has(id)) &&
    expandedSystems.size === 0;

  const hierarchyLevel: "domains" | "subdomains" | "systems" | "detailed" | "full" =
    allInScopeSystemsExpanded
      ? inScopeUnitIds.length > 0 && !allInScopeUnitsExpanded
        ? "detailed"
        : "full"
      : !hasCollapsibleDomains
        ? expandedSystems.size > 0
          ? "detailed"
          : "systems"
        : allDomainsExpanded
          ? "systems"
          : onlyRootsExpanded
            ? "subdomains"
            : "domains";

  const setHierarchyLevel = (level: "domains" | "subdomains" | "systems" | "detailed" | "full") => {
    onRequestAutoFit();
    if (level === "domains") {
      onRequestExpandAllUnits(false);
      onExpandUnits(new Set());
      if (focusScope?.kind === "domain") {
        const next = new Set(expandedDomains);
        for (const id of collapsibleDomainIds) next.delete(id);
        onExpandDomains(next);
      } else {
        onExpandDomains(new Set());
      }
      onCollapseAllSystems?.();
    } else if (level === "subdomains") {
      onRequestExpandAllUnits(false);
      onExpandUnits(new Set());
      onExpandDomains(new Set(rootDomainIds));
      onCollapseAllSystems?.();
    } else if (level === "systems") {
      onRequestExpandAllUnits(false);
      onExpandUnits(new Set());
      if (hasCollapsibleDomains) {
        onExpandDomains(new Set([...expandedDomains, ...collapsibleDomainIds]));
      }
      onCollapseAllSystems?.();
    } else if (level === "detailed") {
      onRequestExpandAllUnits(false);
      onExpandUnits(new Set());
      if (hasCollapsibleDomains) {
        onExpandDomains(new Set([...expandedDomains, ...collapsibleDomainIds]));
      }
      if (inScopeExpandableIds.length > 0) {
        onExpandAllSystems?.(inScopeExpandableIds);
      }
    } else {
      onRequestExpandAllUnits(true);
      if (hasCollapsibleDomains) {
        onExpandDomains(new Set([...expandedDomains, ...collapsibleDomainIds]));
      }
      if (inScopeExpandableIds.length > 0) {
        onExpandAllSystems?.(inScopeExpandableIds);
      }
      if (inScopeUnitIds.length > 0) {
        onExpandUnits(new Set([...expandedUnits, ...inScopeUnitIds]));
      }
    }
  };

  const edgeLayerRows: readonly EdgeLayerRow[] = (
    [
      { layer: "sync" as EdgeLayer, label: "Sync Call", color: "#4f46e5", dash: undefined, show: true },
      { layer: "depends" as EdgeLayer, label: "Module Dep", color: "#0284c7", dash: undefined, show: hasDependsEdges },
      { layer: "async" as EdgeLayer, label: "Async Event", color: "#7c3aed", dash: "4 2.5", show: true },
      { layer: "data" as EdgeLayer, label: "Data Access", color: "#0d9488", dash: undefined, show: true },
      { layer: "unresolved" as EdgeLayer, label: "Unresolved", color: "#d97706", dash: "2 2.5", show: hasUnresolvedEdges },
    ] satisfies EdgeLayerRow[]
  ).filter((row) => row.show);

  const resetHiddenLayers = () => {
    for (const layer of hiddenEdgeLayers) {
      onToggleEdgeLayer(layer);
    }
  };

  return (
    <div className="canvas-toolbar" data-no-pan>
      <div className="canvas-toolbar-left">
        <div ref={scopeMenuRef} style={{ position: "relative" }} data-no-pan>
          <div className="canvas-breadcrumb">
            {focusTrail ? (
              <>
                <button
                  type="button"
                  className="crumb-btn"
                  onClick={() => pickScope(null)}
                  title="Reset to all systems"
                >
                  <Layers size={12} /> All
                </button>
                {focusTrail.parents.map((p) => (
                  <span key={p.id} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <ChevronRight size={12} className="crumb-sep" />
                    <button
                      type="button"
                      className="crumb-btn"
                      onClick={() => pickScope(p.id)}
                      title={`Focus ${p.label}`}
                    >
                      {p.label}
                    </button>
                  </span>
                ))}
                <ChevronRight size={12} className="crumb-sep" />
                <button
                  type="button"
                  className={`crumb-btn current ${scopeMenuOpen ? "active" : ""}`}
                  aria-haspopup="listbox"
                  aria-expanded={scopeMenuOpen}
                  onClick={() => {
                    setDisplayMenuOpen(false);
                    setLegendMenuOpen(false);
                    setScopeMenuOpen((o) => !o);
                  }}
                  title="Switch focused domain, system, or component"
                >
                  <span className="crumb-current">{focusTrail.current}</span>
                  {canSwitchScope && <ChevronDown size={11} style={{ opacity: 0.7 }} />}
                </button>
                <button
                  type="button"
                  className="crumb-exit"
                  onClick={() => pickScope(null)}
                  title="Exit focus mode (Esc)"
                  aria-label="Exit focus mode"
                >
                  <X size={11} />
                </button>
              </>
            ) : (
              <button
                type="button"
                className={`crumb-btn current ${scopeMenuOpen ? "active" : ""}`}
                aria-haspopup="listbox"
                aria-expanded={scopeMenuOpen}
                disabled={!canSwitchScope}
                onClick={() => {
                  if (!canSwitchScope) return;
                  setDisplayMenuOpen(false);
                  setLegendMenuOpen(false);
                  setScopeMenuOpen((o) => !o);
                }}
                title={canSwitchScope ? "Browse or focus a domain, system, or component" : undefined}
              >
                <Layers size={12} />
                <span>All Systems</span>
                <span className="canvas-row-count">{systems.length}</span>
                {canSwitchScope && <ChevronDown size={11} style={{ opacity: 0.7 }} />}
              </button>
            )}
          </div>

          {scopeMenuOpen && canSwitchScope && (
            <div className="gw-popover canvas-control-panel canvas-scope-panel" role="dialog" aria-label="Focus scope">
              <div className="canvas-scope-search">
                <Crosshair size={12} style={{ color: "var(--text-faint)", flexShrink: 0 }} />
                <input
                  ref={scopeInputRef}
                  type="text"
                  value={scopeQuery}
                  onChange={(e) => {
                    setScopeQuery(e.target.value);
                    setScopeActiveIdx(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setScopeMenuOpen(false);
                    } else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      if (flatScopeItems.length) {
                        const next = (safeActiveIdx + 1) % flatScopeItems.length;
                        setScopeActiveIdx(next);
                        const el = scopeListRef.current?.querySelector(`[data-scope-idx="${next}"]`) as HTMLElement | null;
                        el?.scrollIntoView({ block: "nearest" });
                      }
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      if (flatScopeItems.length) {
                        const next = (safeActiveIdx - 1 + flatScopeItems.length) % flatScopeItems.length;
                        setScopeActiveIdx(next);
                        const el = scopeListRef.current?.querySelector(`[data-scope-idx="${next}"]`) as HTMLElement | null;
                        el?.scrollIntoView({ block: "nearest" });
                      }
                    } else if (e.key === "Enter" && flatScopeItems[safeActiveIdx]) {
                      e.preventDefault();
                      pickRow(flatScopeItems[safeActiveIdx]!);
                    }
                  }}
                  placeholder="Filter domains, systems, components…"
                  aria-label="Filter domains, systems, and components"
                />
                {scopeQuery && (
                  <button
                    type="button"
                    className="canvas-search-clear"
                    onClick={() => {
                      setScopeQuery("");
                      scopeInputRef.current?.focus();
                    }}
                    aria-label="Clear filter"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
              <div ref={scopeListRef} className="canvas-scope-list" role="listbox">
                {focusTrail && !q && (
                  <button
                    type="button"
                    className="canvas-scope-item reset"
                    onClick={() => pickScope(null)}
                  >
                    <span className="canvas-scope-item-main">
                      <Layers size={12} />
                      <span>All Systems</span>
                    </span>
                    <span className="canvas-row-count">{systems.length}</span>
                  </button>
                )}
                {flatScopeItems.map((item, idx) => {
                  const isActive = idx === safeActiveIdx;
                  const isCurrent =
                    focusedSystemId === item.id ||
                    (item.kind === "component" && selectedId === item.id);
                  return (
                    <div
                      key={`${item.kind}:${item.id}`}
                      data-scope-idx={idx}
                      className={`canvas-scope-row ${isActive ? "active" : ""} ${isCurrent ? "current" : ""}`}
                      style={{ paddingLeft: q ? 4 : 4 + Math.min(item.depth, 4) * 14 }}
                      onMouseEnter={() => setScopeActiveIdx(idx)}
                    >
                      {!q &&
                        (item.hasChildren ? (
                          <button
                            type="button"
                            className="canvas-scope-toggle"
                            aria-label={item.isExpanded ? `Collapse ${item.label}` : `Expand ${item.label}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (item.kind === "domain") toggleDomainBranch(item.id);
                              else if (item.kind === "system") toggleSystemBranch(item.id);
                            }}
                          >
                            {item.isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                          </button>
                        ) : (
                          <span className="canvas-scope-spacer" aria-hidden="true" />
                        ))}
                      <button
                        type="button"
                        role="option"
                        aria-selected={isCurrent}
                        className={`canvas-scope-item ${isCurrent ? "current" : ""}`}
                        title={item.subtitle ? `${item.label} — ${item.subtitle}` : item.label}
                        onClick={() => pickRow(item)}
                      >
                        <span className="canvas-scope-item-main">
                          {item.kind === "domain" && (
                            <LayoutGrid
                              size={12}
                              style={{
                                color: item.kindTag === "sub-domain" ? "var(--teal)" : "var(--accent)",
                                flexShrink: 0,
                              }}
                            />
                          )}
                          {item.kind === "system" && (
                            <Layers size={12} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
                          )}
                          {item.kind === "unit" && (
                            <Box size={12} style={{ color: "var(--violet)", flexShrink: 0 }} />
                          )}
                          {item.kind === "component" && (
                            <Server size={11} style={{ color: "var(--text-faint)", flexShrink: 0 }} />
                          )}
                          <span className="canvas-scope-item-text">
                            <span
                              className={`canvas-scope-item-name ${
                                item.kind === "domain"
                                  ? "is-domain"
                                  : item.kind === "component"
                                    ? "is-component"
                                    : ""
                              }`}
                            >
                              {item.label}
                            </span>
                            {q && item.subtitle && (
                              <span className="canvas-scope-item-sub">{item.subtitle}</span>
                            )}
                          </span>
                        </span>
                        {typeof item.count === "number" && (
                          <span className="canvas-row-count">{item.count}</span>
                        )}
                        {item.kindTag && (
                          <span className="canvas-scope-kind-tag">{item.kindTag}</span>
                        )}
                      </button>
                    </div>
                  );
                })}
                {flatScopeItems.length === 0 && (
                  <div className="canvas-scope-empty">No matching domains, systems, or components</div>
                )}
              </div>
            </div>
          )}
        </div>

        {isLayoutLoading && (
          <span
            className="pill-group"
            role="status"
            aria-live="polite"
            title="Updating map layout…"
            style={{ padding: "4px 9px", fontSize: 11.5, color: "var(--text-muted)", gap: 6 }}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 1 1-6.219-8.56">
                <animateTransform
                  attributeName="transform"
                  type="rotate"
                  from="0 12 12"
                  to="360 12 12"
                  dur="0.85s"
                  repeatCount="indefinite"
                />
              </path>
            </svg>
            <span>Updating…</span>
          </span>
        )}
      </div>

      <div className="canvas-toolbar-right">
        {showHierarchyControls && (
          <div className="pill-group" data-no-pan>
            {isSystemUnitControls ? (
              <div className="canvas-segmented compact" role="group" aria-label="System detail level">
                <button
                  type="button"
                  className={`canvas-seg-btn ${!allInScopeUnitsExpanded ? "active" : ""}`}
                  onClick={() => {
                    onRequestExpandAllUnits(false);
                    const next = new Set(expandedUnits);
                    for (const id of inScopeUnitIds) next.delete(id);
                    onExpandUnits(next);
                    onRequestAutoFit();
                  }}
                >
                  Grouped
                </button>
                <button
                  type="button"
                  className={`canvas-seg-btn ${allInScopeUnitsExpanded ? "active" : ""}`}
                  onClick={() => {
                    onRequestExpandAllUnits(false);
                    onExpandUnits(new Set([...expandedUnits, ...inScopeUnitIds]));
                    onRequestAutoFit();
                  }}
                >
                  Detailed
                </button>
              </div>
            ) : (
              <div className="canvas-segmented compact" role="group" aria-label="Hierarchy detail level">
                {hasCollapsibleDomains && (
                  <button
                    type="button"
                    className={`canvas-seg-btn ${hierarchyLevel === "domains" ? "active" : ""}`}
                    onClick={() => setHierarchyLevel("domains")}
                  >
                    {focusScope?.kind === "domain" ? "Sub-domains" : "Domains"}
                  </button>
                )}
                {hasNestedSubDomains && (
                  <button
                    type="button"
                    className={`canvas-seg-btn ${hierarchyLevel === "subdomains" ? "active" : ""}`}
                    onClick={() => setHierarchyLevel("subdomains")}
                  >
                    Sub-domains
                  </button>
                )}
                <button
                  type="button"
                  className={`canvas-seg-btn ${hierarchyLevel === "systems" ? "active" : ""}`}
                  onClick={() => setHierarchyLevel("systems")}
                >
                  Systems
                </button>
                {inScopeExpandableIds.length > 0 && onExpandAllSystems && (
                  <>
                    <button
                      type="button"
                      className={`canvas-seg-btn ${hierarchyLevel === "detailed" ? "active" : ""}`}
                      title={`Expand all ${inScopeExpandableIds.length} systems (grouped units)`}
                      onClick={() => setHierarchyLevel("detailed")}
                    >
                      Detailed
                    </button>
                    <button
                      type="button"
                      className={`canvas-seg-btn ${hierarchyLevel === "full" ? "active" : ""}`}
                      title={`Expand all ${inScopeExpandableIds.length} systems and service groups in view`}
                      onClick={() => setHierarchyLevel("full")}
                    >
                      Full
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {(showDisplayControls || showHierarchyControls) && (
          <div ref={displayMenuRef} className="pill-group" style={{ position: "relative" }} data-no-pan>
            <button
              type="button"
              className={`icon-btn ${displayMenuOpen || nonDefaultCount > 0 ? "active" : ""}`}
              aria-haspopup="menu"
              aria-expanded={displayMenuOpen}
              onClick={() => {
                setLegendMenuOpen(false);
                setScopeMenuOpen(false);
                setDisplayMenuOpen((o) => !o);
              }}
              title="Canvas view & filter controls"
            >
              <SlidersHorizontal size={12} />
              View
              {nonDefaultCount > 0 && (
                <>
                  <span
                    className="canvas-dot"
                    style={{ background: "var(--accent)" }}
                    aria-hidden="true"
                  />
                  <span className="canvas-badge-count">{nonDefaultCount}</span>
                </>
              )}
              <ChevronDown size={11} />
            </button>

            {displayMenuOpen && (
              <div className="gw-popover canvas-control-panel top-right" role="menu" style={{ width: 316 }}>
                <div className="canvas-panel-section">
                  <div className="canvas-panel-heading">
                    <span>Connections</span>
                    {nonDefaultCount > 0 && (
                      <button type="button" className="canvas-panel-link" onClick={onResetView}>
                        <RotateCcw size={10} /> Reset view
                      </button>
                    )}
                  </div>
                  <div className="canvas-segmented full" role="group" aria-label="Connection grouping mode">
                    <button
                      type="button"
                      className={`canvas-seg-btn ${connectionMode === "grouped" ? "active" : ""}`}
                      onClick={() => onSetConnectionMode("grouped" as ConnectionMode)}
                      title="Group multi-type & bidirectional links into one line per pair"
                    >
                      <GitMerge size={11} /> Grouped
                    </button>
                    <button
                      type="button"
                      className={`canvas-seg-btn ${connectionMode === "detailed" ? "active" : ""}`}
                      onClick={() => onSetConnectionMode("detailed" as ConnectionMode)}
                      title="Expand all connections into one line per type and direction"
                    >
                      <Split size={11} /> Individual
                    </button>
                  </div>
                  {(hasSelectedNode || (anyExpandedNow && (hasDependsEdges || directDepsOnly))) && (
                    <div className="canvas-switch-list">
                      {hasSelectedNode && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isolateEgo}
                          className="canvas-switch-row"
                          onClick={() => onSetIsolateEgo((v) => !v)}
                        >
                          <span className="canvas-switch-label">
                            <Eye size={13} />
                            <span>1-hop only</span>
                          </span>
                          <span className={`canvas-switch ${isolateEgo ? "on" : ""}`} aria-hidden="true" />
                        </button>
                      )}
                      {anyExpandedNow && (hasDependsEdges || directDepsOnly) && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={directDepsOnly}
                          className="canvas-switch-row"
                          onClick={() => onSetDirectDepsOnly(!directDepsOnly)}
                        >
                          <span className="canvas-switch-label">
                            <Layers size={13} />
                            <span>Direct links only</span>
                          </span>
                          <span className={`canvas-switch ${directDepsOnly ? "on" : ""}`} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {anyExpandedNow && (
                  <div className="canvas-panel-section">
                    <div className="canvas-panel-heading">
                      <span>Grouping &amp; Modules</span>
                    </div>
                    <div className="canvas-switch-list">
                      {compactInfra && hasLibraries && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={hideLibraries}
                          className="canvas-switch-row"
                          onClick={() => onSetHideLibraries(!hideLibraries)}
                        >
                          <span className="canvas-switch-label">
                            <Box size={13} />
                            <span>Hide libraries</span>
                          </span>
                          <span className={`canvas-switch ${hideLibraries ? "on" : ""}`} aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={compactInfra}
                        className="canvas-switch-row"
                        onClick={() => onSetCompactInfra(!compactInfra)}
                      >
                        <span className="canvas-switch-label">
                          <Package size={13} />
                          <span>Compact stores &amp; topics</span>
                        </span>
                        <span className={`canvas-switch ${compactInfra ? "on" : ""}`} aria-hidden="true" />
                      </button>
                      {(visibleModel.hiddenSupportCount > 0 || !hideSupportModules) && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={hideSupportModules}
                          className="canvas-switch-row"
                          onClick={() => onSetHideSupportModules(!hideSupportModules)}
                        >
                          <span className="canvas-switch-label">
                            <FolderGit2 size={13} />
                            <span>Hide support modules</span>
                            {visibleModel.hiddenSupportCount > 0 && (
                              <span className="canvas-row-count">{visibleModel.hiddenSupportCount}</span>
                            )}
                          </span>
                          <span className={`canvas-switch ${hideSupportModules ? "on" : ""}`} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {scopedAllExternals.length > 0 && (
                  <div className="canvas-panel-section">
                    <div className="canvas-panel-heading">
                      <span>Externals &amp; Boundaries</span>
                    </div>
                    <div className="canvas-switch-list">
                      {businessExternalCount > 0 && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={showBusinessExternals}
                          className="canvas-switch-row"
                          onClick={() => onSetShowBusinessExternals(!showBusinessExternals)}
                        >
                          <span className="canvas-switch-label">
                            <Globe size={13} style={{ color: "var(--plum)" }} />
                            <span>Business externals</span>
                            <span className="canvas-row-count">{businessExternalCount}</span>
                          </span>
                          <span className={`canvas-switch ${showBusinessExternals ? "on" : ""}`} aria-hidden="true" />
                        </button>
                      )}
                      {infraExternalCount > 0 && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={showInfraExternals}
                          className="canvas-switch-row"
                          onClick={() => onSetShowInfraExternals(!showInfraExternals)}
                        >
                          <span className="canvas-switch-label">
                            <Wrench size={13} style={{ color: "var(--plum)" }} />
                            <span>Infrastructure externals</span>
                            <span className="canvas-row-count">{infraExternalCount}</span>
                          </span>
                          <span className={`canvas-switch ${showInfraExternals ? "on" : ""}`} aria-hidden="true" />
                        </button>
                      )}
                      {internalEdgeCount > 0 && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={showInternalEdges}
                          className="canvas-switch-row"
                          onClick={() => onSetShowInternalEdges(!showInternalEdges)}
                        >
                          <span className="canvas-switch-label">
                            <Boxes size={13} style={{ color: "var(--orange)" }} />
                            <span>Internal edges</span>
                            <span className="canvas-row-count">{internalEdgeCount}</span>
                          </span>
                          <span className={`canvas-switch ${showInternalEdges ? "on" : ""}`} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="canvas-panel-section">
                  <div className="canvas-panel-heading">
                    <span>Edge Layers</span>
                    {hiddenEdgeLayers.size > 0 && (
                      <button type="button" className="canvas-panel-link" onClick={resetHiddenLayers}>
                        Show all
                      </button>
                    )}
                  </div>
                  <div className="canvas-switch-list">
                    {edgeLayerRows.map((row) => {
                      const checked = !hiddenEdgeLayers.has(row.layer);
                      const count = visibleModel.layerCounts[row.layer];
                      return (
                        <button
                          key={row.layer}
                          type="button"
                          role="switch"
                          aria-checked={checked}
                          className={`canvas-switch-row ${checked ? "" : "muted"}`}
                          onClick={() => onToggleEdgeLayer(row.layer)}
                        >
                          <span className="canvas-switch-label">
                            <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" className="canvas-legend-swatch">
                              <line
                                x1="1"
                                y1="5"
                                x2="18"
                                y2="5"
                                stroke={row.color}
                                strokeWidth="2"
                                strokeDasharray={row.dash}
                                strokeLinecap="round"
                              />
                              <path d="M 16 2 L 22 5 L 16 8 Z" fill={row.color} />
                            </svg>
                            <span>{row.label}</span>
                            {count > 0 && <span className="canvas-row-count">{count}</span>}
                          </span>
                          <span className={`canvas-switch ${checked ? "on" : ""}`} aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <div ref={legendMenuRef} className="pill-group" style={{ position: "relative" }} data-no-pan>
          <button
            type="button"
            className={`icon-btn ${legendMenuOpen || hiddenEdgeLayers.size > 0 ? "active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={legendMenuOpen}
            onClick={() => {
              setDisplayMenuOpen(false);
              setScopeMenuOpen(false);
              setLegendMenuOpen((o) => !o);
            }}
            title="Connection legend & node types"
          >
            <span className="canvas-dot-cluster" aria-hidden="true">
              <span style={{ background: "#4f46e5", opacity: hiddenEdgeLayers.has("sync") ? 0.25 : 1 }} />
              <span style={{ background: "#7c3aed", opacity: hiddenEdgeLayers.has("async") ? 0.25 : 1 }} />
              <span style={{ background: "#0d9488", opacity: hiddenEdgeLayers.has("data") ? 0.25 : 1 }} />
            </span>
            Legend
            {hiddenEdgeLayers.size > 0 && (
              <span className="canvas-badge-count warn">{hiddenEdgeLayers.size} off</span>
            )}
            <ChevronDown size={11} />
          </button>

          {legendMenuOpen && (
            <div className="gw-popover canvas-control-panel top-right" role="menu" style={{ width: 280 }}>
              <div className="canvas-panel-section">
                <div className="canvas-panel-heading">
                  <span>Connection Types</span>
                  {hiddenEdgeLayers.size > 0 && (
                    <button type="button" className="canvas-panel-link" onClick={resetHiddenLayers}>
                      Show all
                    </button>
                  )}
                </div>
                <div className="canvas-switch-list">
                  {edgeLayerRows.map((row) => {
                    const checked = !hiddenEdgeLayers.has(row.layer);
                    const count = visibleModel.layerCounts[row.layer];
                    return (
                      <button
                        key={row.layer}
                        type="button"
                        role="switch"
                        aria-checked={checked}
                        className={`canvas-switch-row ${checked ? "" : "muted"}`}
                        onClick={() => onToggleEdgeLayer(row.layer)}
                      >
                        <span className="canvas-switch-label">
                          <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" className="canvas-legend-swatch">
                            <line
                              x1="1"
                              y1="5"
                              x2="18"
                              y2="5"
                              stroke={row.color}
                              strokeWidth="2"
                              strokeDasharray={row.dash}
                              strokeLinecap="round"
                            />
                            <path d="M 16 2 L 22 5 L 16 8 Z" fill={row.color} />
                          </svg>
                          <span>{row.label}</span>
                          {count > 0 && <span className="canvas-row-count">{count}</span>}
                        </span>
                        <span className={`canvas-switch ${checked ? "on" : ""}`} aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="canvas-panel-section">
                <div className="canvas-panel-heading">
                  <span>Container Hierarchy</span>
                </div>
                <div className="canvas-switch-list" style={{ gap: 5 }}>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--accent-soft)",
                        borderColor: "var(--accent)",
                        borderStyle: "solid",
                        borderWidth: 2,
                      }}
                      aria-hidden="true"
                    />
                    <span>Domain (outer territory)</span>
                  </div>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "rgba(13, 148, 136, 0.12)",
                        borderColor: "var(--teal)",
                        borderStyle: "dashed",
                        borderWidth: 2,
                      }}
                      aria-hidden="true"
                    />
                    <span>Sub-domain (nested zone)</span>
                  </div>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--surface)",
                        borderColor: "var(--border-strong)",
                        borderStyle: "solid",
                        borderWidth: 1.5,
                      }}
                      aria-hidden="true"
                    />
                    <span>System (expanded board)</span>
                  </div>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--violet-soft)",
                        borderColor: "var(--violet-border)",
                        borderStyle: "dashed",
                      }}
                      aria-hidden="true"
                    />
                    <span>Service Group (cluster)</span>
                  </div>
                </div>
              </div>

              <div className="canvas-panel-section">
                <div className="canvas-panel-heading">
                  <span>Boundaries &amp; Status</span>
                </div>
                <div className="canvas-switch-list" style={{ gap: 5 }}>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--card-other-org-bg)",
                        borderColor: "var(--sky-border)",
                        borderStyle: "dashed",
                      }}
                      aria-hidden="true"
                    />
                    <LayoutGrid size={12} style={{ color: "var(--sky)", flexShrink: 0 }} />
                    <span>Other Org (domain / system)</span>
                  </div>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--card-stub-bg)",
                        borderColor: "var(--amber-border)",
                        borderStyle: "dashed",
                      }}
                      aria-hidden="true"
                    />
                    <Layers size={12} style={{ color: "var(--amber)", flexShrink: 0 }} />
                    <span>Unscanned System (in-org)</span>
                  </div>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--card-external-bg)",
                        borderColor: "var(--plum-border)",
                        borderStyle: "dashed",
                      }}
                      aria-hidden="true"
                    />
                    <Globe size={12} style={{ color: "var(--plum)", flexShrink: 0 }} />
                    <span>3rd Party External</span>
                  </div>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--card-internal-edge-bg)",
                        borderColor: "var(--orange-border)",
                        borderStyle: "dashed",
                      }}
                      aria-hidden="true"
                    />
                    <Boxes size={12} style={{ color: "var(--orange)", flexShrink: 0 }} />
                    <span>Internal Edge (unmapped)</span>
                  </div>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--card-unclassified-bg)",
                        borderColor: "var(--slate-border)",
                        borderStyle: "dotted",
                      }}
                      aria-hidden="true"
                    />
                    <Globe size={12} style={{ color: "var(--slate)", flexShrink: 0 }} />
                    <span>Unclassified External</span>
                  </div>
                </div>
              </div>

              <div className="canvas-panel-section">
                <div className="canvas-panel-heading">
                  <span>Scanned Nodes</span>
                </div>
                <div className="canvas-switch-list" style={{ gap: 5 }}>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--accent-soft)",
                        borderColor: "var(--accent)",
                        borderStyle: "solid",
                      }}
                      aria-hidden="true"
                    />
                    <LayoutGrid size={12} style={{ color: "var(--accent)", flexShrink: 0 }} />
                    <span>Domain / Sub-domain</span>
                  </div>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--surface)",
                        borderColor: "var(--border-strong)",
                        borderStyle: "solid",
                      }}
                      aria-hidden="true"
                    />
                    <Layers size={12} style={{ color: "var(--accent)", flexShrink: 0 }} />
                    <span>System / Service / App</span>
                  </div>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--card-store-bg)",
                        borderColor: "var(--teal-border)",
                        borderStyle: "solid",
                      }}
                      aria-hidden="true"
                    />
                    <Database size={12} style={{ color: "var(--teal)", flexShrink: 0 }} />
                    <span>Data Store</span>
                  </div>
                  <div className="canvas-switch-label" style={{ padding: "2px 6px" }}>
                    <span
                      className="canvas-node-swatch"
                      style={{
                        background: "var(--card-topic-bg)",
                        borderColor: "var(--violet-border)",
                        borderStyle: "solid",
                      }}
                      aria-hidden="true"
                    />
                    <MessageSquare size={12} style={{ color: "var(--violet)", flexShrink: 0 }} />
                    <span>Topic / Queue</span>
                  </div>
                </div>
              </div>

              {connectionMode === "grouped" && (
                <div className="canvas-panel-footer">
                  <span className="canvas-panel-tip">
                    <ArrowLeftRight size={11} style={{ flexShrink: 0 }} />
                    <span>Grouped lines combine types &amp; directions. Double-click any line to expand.</span>
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {toolbarExtra}
      </div>
    </div>
  );
});

export const MapContextBar = memo(function MapContextBar({
  selectedId,
  effectiveSelectedId,
  focusedSystemId,
  routedEdges,
  visibleModel,
  isolateEgo,
  connectionMode,
  onClearSelection,
  onFocusSystem,
  onToggleExpandEdgePair,
  onClearExpandedEdgePairs,
  onSetIsolateEgo,
}: MapHudProps) {
  if (selectedId?.startsWith("edge:")) {
    const matchedEdge = routedEdges.find((e) => edgeSelectionId(e) === selectedId);
    if (!matchedEdge || (!matchedEdge.canExpand && !matchedEdge.canCollapse)) return null;
    const fromTitle = visibleModel.metaById.get(matchedEdge.from)?.title ?? matchedEdge.from;
    const toTitle = visibleModel.metaById.get(matchedEdge.to)?.title ?? matchedEdge.to;
    return (
      <div className="canvas-context-bar">
        <span className="canvas-context-label">
          {fromTitle} {matchedEdge.bidirectional ? "↔" : "→"} {toTitle}
        </span>
        <span className="dock-sep" aria-hidden="true" />
        {matchedEdge.canExpand ? (
          <button
            type="button"
            className="icon-btn active"
            onClick={() => {
              onToggleExpandEdgePair(matchedEdge.pairKey);
              onClearSelection?.();
            }}
          >
            <Split size={12} /> Expand {matchedEdge.subEdgeCount} {matchedEdge.subEdgeCount === 1 ? "line" : "lines"}
          </button>
        ) : (
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              onToggleExpandEdgePair(matchedEdge.pairKey);
              onClearSelection?.();
            }}
          >
            <GitMerge size={12} /> Group to 1 line
          </button>
        )}
      </div>
    );
  }

  if (effectiveSelectedId && !effectiveSelectedId.startsWith("edge:")) {
    const nodeMeta = visibleModel.metaById.get(effectiveSelectedId);
    const incidentBundledPairs =
      connectionMode === "grouped"
        ? [
            ...new Set(
              routedEdges
                .filter((e) => e.canExpand && (e.from === effectiveSelectedId || e.to === effectiveSelectedId))
                .map((e) => e.pairKey),
            ),
          ]
        : [];
    const incidentExpandedPairs =
      connectionMode === "grouped"
        ? [
            ...new Set(
              routedEdges
                .filter((e) => e.canCollapse && (e.from === effectiveSelectedId || e.to === effectiveSelectedId))
                .map((e) => e.pairKey),
            ),
          ]
        : [];
    return (
      <div className="canvas-context-bar">
        <button
          type="button"
          className={`icon-btn ${isolateEgo ? "active" : ""}`}
          onClick={() => onSetIsolateEgo((v) => !v)}
          title="Isolate 1-hop neighbors of selected node"
        >
          <Eye size={12} /> {isolateEgo ? "1-Hop On" : "1-Hop"}
        </button>
        {incidentBundledPairs.length > 0 && (
          <>
            <span className="dock-sep" aria-hidden="true" />
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                for (const pairKey of incidentBundledPairs) onToggleExpandEdgePair(pairKey);
              }}
              title="Expand bundled connections touching this node"
            >
              <Split size={12} /> Expand links ({incidentBundledPairs.length})
            </button>
          </>
        )}
        {incidentBundledPairs.length === 0 && incidentExpandedPairs.length > 0 && (
          <>
            <span className="dock-sep" aria-hidden="true" />
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                for (const pairKey of incidentExpandedPairs) onToggleExpandEdgePair(pairKey);
              }}
              title="Group expanded connections touching this node back to 1 line"
            >
              <GitMerge size={12} /> Group links
            </button>
          </>
        )}
        {nodeMeta?.focusable && focusedSystemId !== effectiveSelectedId && (
          <>
            <span className="dock-sep" aria-hidden="true" />
            <button
              type="button"
              className="icon-btn"
              onClick={() => onFocusSystem(effectiveSelectedId)}
              title="Focus this node and its direct neighbors"
            >
              <Crosshair size={12} /> Focus
            </button>
          </>
        )}
      </div>
    );
  }

  if (connectionMode === "grouped" && visibleModel.selectivelyExpandedPairCount > 0) {
    return (
      <div className="canvas-context-bar">
        <span className="canvas-context-label">
          {plural(visibleModel.selectivelyExpandedPairCount, "connection")} expanded
        </span>
        <span className="dock-sep" aria-hidden="true" />
        <button
          type="button"
          className="icon-btn"
          onClick={onClearExpandedEdgePairs}
          title="Collapse all selectively expanded connections back to grouped"
        >
          <GitMerge size={12} /> Group all
        </button>
      </div>
    );
  }

  return null;
});

export const MapHud = memo(function MapHud(props: MapTopBarProps) {
  return (
    <>
      <MapTopBar {...props} />
      <MapContextBar {...props} />
    </>
  );
});
