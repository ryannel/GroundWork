import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MapDomain } from "@groundwork/schema";
import {
  computeSystemGrouping,
  getFullDetailProgress,
  systemChildCount,
  systemChildrenLoaded,
} from "../../utils/mapGrouping";
import { computeFocusScope } from "../../utils/mapFocus";
import type { ConnectionMode, EdgeLayer } from "../../utils/mapEdges";
import {
  buildVisibleGraphModel,
  computeExclusiveExternals,
  formatDomainLabel,
  prepareEdges,
} from "./mapGraphBuilder";
import {
  computeLayoutCacheKey,
  computeMapLayout,
  getCachedLayout,
} from "./mapLayoutEngine";
import { MapContextBar, MapTopBar } from "./MapHud";
import { MapViewportCanvas } from "./MapViewportCanvas";
import type {
  ActionButtonKind,
  CameraFocusTarget,
  ContentBounds,
  FocusTrail,
  OrderedDomainOption,
  PositionedEdge,
  PositionedNode,
  SystemMapCanvasProps,
} from "./types";

const DEFAULT_BOUNDS: ContentBounds = { minX: 0, minY: 0, width: 800, height: 500 };

export function SystemMapCanvas({
  domains,
  systems,
  externals,
  unassignedStores,
  unassignedTopics,
  edges: rawEdges,
  evidence,
  componentCodeInfo,
  selectedId,
  onSelect,
  onClearSelection,
  focusedSystemId: controlledFocusedSystemId,
  onFocusSystem,
  onOpenFullView,
  expandedSystems,
  onToggleExpand,
  onExpandAll,
  onCollapseAll,
  expandedEdgePairs: controlledExpandedEdgePairs,
  onToggleExpandEdgePair,
  onSetExpandedEdgePairs,
  diffByEntity,
  toolbarExtra,
  fullscreenSide,
}: SystemMapCanvasProps) {
  const [nodes, setNodes] = useState<readonly PositionedNode[]>([]);
  const [routedEdges, setRoutedEdges] = useState<readonly PositionedEdge[]>([]);
  const [bounds, setBounds] = useState<ContentBounds>(DEFAULT_BOUNDS);
  const edges = useMemo(() => rawEdges.filter((e) => e.kind !== "observed"), [rawEdges]);
  const [isLayoutComputing, setIsLayoutComputing] = useState(false);

  const [recentToggledId, setRecentToggledId] = useState<string | null>(null);
  const recentToggleTimerRef = useRef<number | null>(null);
  const pendingAnchorRef = useRef<{ id: string; mode: "expand" | "collapse" } | null>(null);
  const [layoutAnchor, setLayoutAnchor] = useState<{
    readonly id: string;
    readonly mode: "expand" | "collapse";
    readonly seq: number;
  } | null>(null);

  const [localFocusedSystemId, setLocalFocusedSystemId] = useState<string | null>(null);
  const focusedSystemId = onFocusSystem ? (controlledFocusedSystemId ?? null) : localFocusedSystemId;
  const setFocusedSystemId = useCallback(
    (next: string | null) => {
      if (onFocusSystem) onFocusSystem(next);
      else setLocalFocusedSystemId(next);
    },
    [onFocusSystem],
  );

  // Display / filter state
  const [showInfraExternals, setShowInfraExternals] = useState(false);
  const [showBusinessExternals, setShowBusinessExternals] = useState(true);
  const [showInternalEdges, setShowInternalEdges] = useState(
    () => externals.filter((e) => e.external.boundary !== "third_party").length <= 6,
  );
  const [hideSupportModules, setHideSupportModules] = useState(true);
  const [isolateEgo, setIsolateEgo] = useState(false);
  const [directDepsOnly, setDirectDepsOnly] = useState(false);
  const [compactInfra, setCompactInfra] = useState(true);
  const [hideLibraries, setHideLibraries] = useState(true);
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>("grouped");
  const [localExpandedEdgePairs, setLocalExpandedEdgePairs] = useState<ReadonlySet<string>>(() => new Set());
  const expandedEdgePairs = controlledExpandedEdgePairs ?? localExpandedEdgePairs;

  const setExpandedEdgePairs = useCallback(
    (updater: (prev: ReadonlySet<string>) => ReadonlySet<string>) => {
      if (onSetExpandedEdgePairs) onSetExpandedEdgePairs(updater(expandedEdgePairs));
      else setLocalExpandedEdgePairs(updater);
    },
    [expandedEdgePairs, onSetExpandedEdgePairs],
  );

  const toggleExpandEdgePair = useCallback(
    (pairKey: string) => {
      if (onToggleExpandEdgePair) {
        onToggleExpandEdgePair(pairKey);
      } else {
        setLocalExpandedEdgePairs((prev) => {
          const next = new Set(prev);
          if (next.has(pairKey)) next.delete(pairKey);
          else next.add(pairKey);
          return next;
        });
      }
    },
    [onToggleExpandEdgePair],
  );

  const [hiddenEdgeLayers, setHiddenEdgeLayers] = useState<ReadonlySet<EdgeLayer>>(() => new Set());
  const [expandedDomains, setExpandedDomains] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedUnits, setExpandedUnits] = useState<ReadonlySet<string>>(() => new Set());
  const pendingExpandAllUnitsRef = useRef(false);
  const hudMenuOpenRef = useRef(false);

  const [focusTarget, setFocusTarget] = useState<CameraFocusTarget | null>(null);
  const [fitSeq, setFitSeq] = useState(0);
  const nextFocusSeqRef = useRef(0);
  const nextFocusSeq = useCallback(() => {
    nextFocusSeqRef.current += 1;
    return nextFocusSeqRef.current;
  }, []);
  const pendingFocusIdRef = useRef<string | null>(null);
  const lastCanvasClickIdRef = useRef<string | null>(null);
  const needsAutoFitRef = useRef(true);

  useEffect(() => {
    return () => {
      if (recentToggleTimerRef.current !== null) window.clearTimeout(recentToggleTimerRef.current);
    };
  }, []);

  // Domain hierarchy helpers
  const domainMetaById = useMemo(() => {
    const map = new Map<string, MapDomain>();
    for (const d of domains ?? []) map.set(d.id, d);
    return map;
  }, [domains]);

  const getDomainParent = useCallback(
    (domId: string): string | undefined => {
      const parent = domainMetaById.get(domId)?.parent;
      return parent && parent !== domId ? parent : undefined;
    },
    [domainMetaById],
  );

  const getDomainAncestors = useCallback(
    (domId: string): string[] => {
      const chain: string[] = [];
      const seen = new Set<string>();
      let curr: string | undefined = domId;
      while (curr && !seen.has(curr)) {
        seen.add(curr);
        chain.push(curr);
        curr = getDomainParent(curr);
      }
      return chain;
    },
    [getDomainParent],
  );

  const getDomainLabel = useCallback(
    (domId: string): string => domainMetaById.get(domId)?.name ?? formatDomainLabel(domId),
    [domainMetaById],
  );

  const isOtherOrgDomain = useCallback(
    (domId: string): boolean => {
      for (const anc of getDomainAncestors(domId)) {
        if (domainMetaById.get(anc)?.org_scope === "other_org") return true;
      }
      return false;
    },
    [domainMetaById, getDomainAncestors],
  );

  const allDomainIds = useMemo(() => {
    const set = new Set<string>();
    for (const sys of systems) {
      for (const anc of getDomainAncestors(sys.system.domain ?? "domain:general")) {
        set.add(anc);
      }
    }
    return [...set];
  }, [systems, getDomainAncestors]);

  const focusScope = useMemo(
    () => computeFocusScope(focusedSystemId, domains, systems, edges, { hideLibraries }),
    [focusedSystemId, domains, systems, edges, hideLibraries],
  );

  useEffect(() => {
    if (focusedSystemId && !focusScope) {
      setFocusedSystemId(null);
    }
  }, [focusedSystemId, focusScope, setFocusedSystemId]);

  const triggerHighlight = useCallback((id: string) => {
    setRecentToggledId(id);
    if (recentToggleTimerRef.current !== null) window.clearTimeout(recentToggleTimerRef.current);
    recentToggleTimerRef.current = window.setTimeout(() => {
      recentToggleTimerRef.current = null;
      setRecentToggledId(null);
    }, 700);
  }, []);

  // Auto-fit when switching workspace or entering/exiting focus scope
  const systemSetKey = useMemo(() => systems.map((s) => s.id).join("|"), [systems]);
  useEffect(() => {
    needsAutoFitRef.current = true;
  }, [systemSetKey, focusedSystemId]);

  useEffect(() => {
    if (!selectedId) setIsolateEgo(false);
  }, [selectedId]);

  // Esc clears selection first, then exits Focus scope
  useEffect(() => {
    if (!selectedId && !focusedSystemId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const tag = document.activeElement?.tagName ?? "";
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (hudMenuOpenRef.current) return;
      if (selectedId && onClearSelection) {
        onClearSelection();
      } else if (focusedSystemId) {
        setFocusedSystemId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, focusedSystemId, onClearSelection, setFocusedSystemId]);

  const toggleEdgeLayer = useCallback((layer: EdgeLayer) => {
    setHiddenEdgeLayers((prev) => {
      const next = new Set(prev);
      if (next.has(layer)) next.delete(layer);
      else next.add(layer);
      return next;
    });
  }, []);

  const toggleDomain = useCallback(
    (domId: string) => {
      pendingAnchorRef.current = {
        id: domId,
        mode: expandedDomains.has(domId) ? "collapse" : "expand",
      };
      setExpandedDomains((prev) => {
        const next = new Set(prev);
        if (next.has(domId)) next.delete(domId);
        else next.add(domId);
        return next;
      });
    },
    [expandedDomains],
  );

  const handleToggleExpand = useCallback(
    (sysId: string) => {
      pendingAnchorRef.current = {
        id: sysId,
        mode: expandedSystems.has(sysId) ? "collapse" : "expand",
      };
      onToggleExpand(sysId);
    },
    [expandedSystems, onToggleExpand],
  );

  const toggleUnit = useCallback(
    (unitId: string) => {
      pendingAnchorRef.current = {
        id: unitId,
        mode: expandedUnits.has(unitId) ? "collapse" : "expand",
      };
      setExpandedUnits((prev) => {
        const next = new Set(prev);
        if (next.has(unitId)) next.delete(unitId);
        else next.add(unitId);
        return next;
      });
    },
    [expandedUnits],
  );

  // Prune stale domain IDs on workspace switch
  useEffect(() => {
    const validDomains = new Set(allDomainIds);
    setExpandedDomains((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const d of prev) {
        if (validDomains.has(d)) next.add(d);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [allDomainIds]);

  // Expand ancestor domains when a system is expanded externally
  const prevExpandedSystemsRef = useRef<ReadonlySet<string>>(expandedSystems);
  useEffect(() => {
    const prev = prevExpandedSystemsRef.current;
    prevExpandedSystemsRef.current = expandedSystems;
    const addedSystems: string[] = [];
    const removedSystems: string[] = [];
    const newlyExpandedDomains: string[] = [];
    for (const sysId of expandedSystems) {
      if (!prev.has(sysId)) {
        addedSystems.push(sysId);
        const sys = systems.find((s) => s.id === sysId);
        if (sys) {
          for (const anc of getDomainAncestors(sys.system.domain ?? "domain:general")) {
            newlyExpandedDomains.push(anc);
          }
        }
      }
    }
    for (const sysId of prev) {
      if (!expandedSystems.has(sysId)) removedSystems.push(sysId);
    }
    if (!pendingAnchorRef.current && !pendingFocusIdRef.current) {
      if (addedSystems.length === 1 && removedSystems.length === 0) {
        pendingAnchorRef.current = { id: addedSystems[0]!, mode: "expand" };
      } else if (removedSystems.length === 1 && addedSystems.length === 0) {
        pendingAnchorRef.current = { id: removedSystems[0]!, mode: "collapse" };
      }
    }
    if (newlyExpandedDomains.length > 0) {
      setExpandedDomains((curr) => {
        if (newlyExpandedDomains.every((d) => curr.has(d))) return curr;
        return new Set([...curr, ...newlyExpandedDomains]);
      });
    }
  }, [expandedSystems, systems, getDomainAncestors]);

  const hasPendingSystemLoads = useMemo(() => {
    for (const s of systems) {
      const wantsExpanded =
        expandedSystems.has(s.id) ||
        focusScope?.id === s.id ||
        (focusScope?.kind === "unit" && focusScope.unitOwnerSystemId === s.id);
      if (wantsExpanded && systemChildCount(s) > 0 && !systemChildrenLoaded(s)) {
        return true;
      }
    }
    return false;
  }, [systems, expandedSystems, focusScope]);

  const [pendingLoadTimedOut, setPendingLoadTimedOut] = useState(false);
  useEffect(() => {
    if (!hasPendingSystemLoads) {
      setPendingLoadTimedOut(false);
      return;
    }
    const t = window.setTimeout(() => setPendingLoadTimedOut(true), 2500);
    return () => window.clearTimeout(t);
  }, [hasPendingSystemLoads]);

  const fullDetailProgress = useMemo(() => {
    if (!pendingExpandAllUnitsRef.current) return null;
    return getFullDetailProgress({
      systems,
      expandedSystems,
      expandedUnits,
      focusedSystemId,
      edges,
      hideLibraries,
    });
  }, [systems, expandedSystems, expandedUnits, focusedSystemId, edges, hideLibraries]);

  const hasPendingUnitExpansions = Boolean(fullDetailProgress && fullDetailProgress.unitsToExpand.length > 0);

  useEffect(() => {
    if (!pendingExpandAllUnitsRef.current || !fullDetailProgress) return;
    if (fullDetailProgress.unitsToExpand.length > 0) {
      setExpandedUnits((prev) => new Set([...prev, ...fullDetailProgress.unitsToExpand]));
    }
    pendingExpandAllUnitsRef.current = fullDetailProgress.pending;
  }, [fullDetailProgress]);

  const exclusiveExternals = useMemo(
    () => computeExclusiveExternals(externals, systems, edges, getDomainAncestors),
    [externals, systems, edges, getDomainAncestors],
  );

  const visibleModel = useMemo(
    () =>
      buildVisibleGraphModel({
        domains,
        systems,
        externals,
        unassignedStores,
        unassignedTopics,
        edges,
        evidence,
        componentCodeInfo,
        expandedDomains,
        expandedSystems,
        expandedUnits,
        focusScope,
        showInfraExternals,
        showBusinessExternals,
        showInternalEdges,
        hideSupportModules,
        compactInfra,
        hideLibraries,
        hiddenEdgeLayers,
        connectionMode,
        expandedEdgePairs,
        diffByEntity,
        directDepsOnly,
        getDomainAncestors,
        getDomainParent,
        getDomainLabel,
        exclusiveExternals,
        isOtherOrgDomain,
      }),
    [
      domains,
      systems,
      externals,
      unassignedStores,
      unassignedTopics,
      edges,
      evidence,
      componentCodeInfo,
      expandedDomains,
      expandedSystems,
      expandedUnits,
      focusScope,
      showInfraExternals,
      showBusinessExternals,
      showInternalEdges,
      hideSupportModules,
      compactInfra,
      hideLibraries,
      hiddenEdgeLayers,
      connectionMode,
      expandedEdgePairs,
      diffByEntity,
      directDepsOnly,
      getDomainAncestors,
      getDomainParent,
      getDomainLabel,
      exclusiveExternals,
      isOtherOrgDomain,
    ],
  );

  const latestNodesRef = useRef<readonly PositionedNode[]>([]);
  latestNodesRef.current = nodes;

  // Run cached hierarchical layout whenever visibleModel settles
  useEffect(() => {
    if ((hasPendingSystemLoads && !pendingLoadTimedOut) || hasPendingUnitExpansions) {
      return;
    }

    const controller = new AbortController();
    const cacheKey = computeLayoutCacheKey(visibleModel);
    const cached = getCachedLayout(cacheKey);
    if (!cached) {
      setIsLayoutComputing(true);
    }

    computeMapLayout(visibleModel, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setIsLayoutComputing(false);

        const positioned = result.nodes;
        const routed = result.edges;
        const prevById = new Map(latestNodesRef.current.map((n) => [n.id, n]));
        const anchorReq = pendingAnchorRef.current;
        const awaitingSystemFetch =
          anchorReq?.mode === "expand" &&
          expandedSystems.has(anchorReq.id) &&
          (() => {
            const s = systems.find((sys) => sys.id === anchorReq.id);
            return Boolean(s && !systemChildrenLoaded(s));
          })();
        if (!awaitingSystemFetch) {
          pendingAnchorRef.current = null;
        }

        const isInitialOrAutoFit = needsAutoFitRef.current;
        const durationMs = 220;
        const startedAt = performance.now();

        setNodes(positioned);
        setRoutedEdges(routed);
        setBounds(result.bounds);

        if (anchorReq && !awaitingSystemFetch) {
          setLayoutAnchor({ id: anchorReq.id, mode: anchorReq.mode, seq: nextFocusSeq() });
        }

        if (pendingFocusIdRef.current) {
          const wantId = pendingFocusIdRef.current;
          const resolvedId =
            visibleModel.dockedOwnerById.get(wantId) ?? visibleModel.compToVisible.get(wantId) ?? wantId;
          if (resolvedId.startsWith("unit:") && !expandedUnits.has(resolvedId)) {
            setExpandedUnits((curr) => (curr.has(resolvedId) ? curr : new Set([...curr, resolvedId])));
          } else {
            const matchNode = positioned.find((n) => n.id === resolvedId);
            const isExactOrDocked =
              Boolean(matchNode) &&
              (matchNode!.id === wantId || visibleModel.dockedOwnerById.get(wantId) === matchNode!.id);
            if (matchNode && isExactOrDocked) {
              pendingFocusIdRef.current = null;
              needsAutoFitRef.current = false;
              setFocusTarget({
                x: matchNode.x,
                y: matchNode.y,
                width: matchNode.width,
                height: matchNode.height,
                animate: !isInitialOrAutoFit,
                startedAt,
                durationMs,
                seq: nextFocusSeq(),
              });
              triggerHighlight(matchNode.id);
            } else if (isInitialOrAutoFit && positioned.length > 0 && !matchNode) {
              pendingFocusIdRef.current = null;
              needsAutoFitRef.current = false;
              setFitSeq((s) => s + 1);
            }
          }
        } else if (isInitialOrAutoFit && positioned.length > 0) {
          if (!pendingExpandAllUnitsRef.current) needsAutoFitRef.current = false;
          setFitSeq((s) => s + 1);
        } else if (anchorReq && !awaitingSystemFetch) {
          const oldNode = prevById.get(anchorReq.id);
          const newNode = positioned.find((n) => n.id === anchorReq.id);
          if (oldNode && newNode) {
            const oldAnchorX = anchorReq.mode === "expand" ? oldNode.x + oldNode.width / 2 : oldNode.x;
            const oldAnchorY = anchorReq.mode === "expand" ? oldNode.y + oldNode.height / 2 : oldNode.y;
            const newAnchorX = anchorReq.mode === "expand" ? newNode.x + newNode.width / 2 : newNode.x;
            const newAnchorY = anchorReq.mode === "expand" ? newNode.y + newNode.height / 2 : newNode.y;
            setFocusTarget({
              x: newNode.x,
              y: newNode.y,
              width: newNode.width,
              height: newNode.height,
              anchor: {
                oldX: oldAnchorX,
                oldY: oldAnchorY,
                newX: newAnchorX,
                newY: newAnchorY,
                ensureVisible: true,
              },
              animate: true,
              startedAt,
              durationMs,
              seq: nextFocusSeq(),
            });
            triggerHighlight(anchorReq.id);
          }
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        setIsLayoutComputing(false);
        console.error("SystemMapCanvas layout failed:", err);
      });

    return () => {
      controller.abort();
    };
  }, [visibleModel, hasPendingSystemLoads, pendingLoadTimedOut, hasPendingUnitExpansions]);

  const preparedEdges = useMemo(() => prepareEdges(nodes, routedEdges), [nodes, routedEdges]);

  const effectiveSelectedId = useMemo(() => {
    if (!selectedId) return null;
    if (selectedId.startsWith("edge:")) return selectedId;
    return visibleModel.dockedOwnerById.get(selectedId) ?? selectedId;
  }, [selectedId, visibleModel.dockedOwnerById]);

  const egoSet = useMemo(() => {
    if (!isolateEgo || !effectiveSelectedId || effectiveSelectedId.startsWith("edge:")) return null;
    const set = new Set<string>([effectiveSelectedId]);
    for (const e of routedEdges) {
      if (e.from === effectiveSelectedId || e.to === effectiveSelectedId) {
        set.add(e.from);
        set.add(e.to);
      }
    }
    return set;
  }, [isolateEgo, effectiveSelectedId, routedEdges]);

  // Refs for external selection reveal
  const latestExpandedDomainsRef = useRef(expandedDomains);
  latestExpandedDomainsRef.current = expandedDomains;
  const latestExpandedSystemsRef = useRef(expandedSystems);
  latestExpandedSystemsRef.current = expandedSystems;
  const latestExpandedUnitsRef = useRef(expandedUnits);
  latestExpandedUnitsRef.current = expandedUnits;
  const latestShowInfraExternalsRef = useRef(showInfraExternals);
  latestShowInfraExternalsRef.current = showInfraExternals;
  const latestShowBusinessExternalsRef = useRef(showBusinessExternals);
  latestShowBusinessExternalsRef.current = showBusinessExternals;
  const latestShowInternalEdgesRef = useRef(showInternalEdges);
  latestShowInternalEdgesRef.current = showInternalEdges;
  const latestHideSupportRef = useRef(hideSupportModules);
  latestHideSupportRef.current = hideSupportModules;

  const lastProcessedSelectedIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedId || selectedId.startsWith("edge:")) {
      lastProcessedSelectedIdRef.current = selectedId;
      return;
    }
    if (lastProcessedSelectedIdRef.current === selectedId) return;
    lastProcessedSelectedIdRef.current = selectedId;

    if (lastCanvasClickIdRef.current === selectedId) {
      lastCanvasClickIdRef.current = null;
      if (pendingAnchorRef.current || pendingFocusIdRef.current) return;
      const resolvedId = visibleModel.dockedOwnerById.get(selectedId) ?? selectedId;
      const node = latestNodesRef.current.find((n) => n.id === resolvedId);
      if (node) {
        setFocusTarget({
          x: node.x,
          y: node.y,
          width: node.width,
          height: node.height,
          onlyIfOffscreen: true,
          animate: true,
          seq: nextFocusSeq(),
        });
      }
      return;
    }

    pendingAnchorRef.current = null;
    let needsReveal = false;

    const ownerSys = systems.find(
      (s) =>
        s.id === selectedId ||
        s.components.some((c) => c.id === selectedId) ||
        s.stores.some((st) => st.id === selectedId) ||
        s.topics.some((t) => t.id === selectedId),
    );
    if (ownerSys) {
      const domId = ownerSys.system.domain ?? "domain:general";
      const ancestors = getDomainAncestors(domId);
      const toExpand = ancestors.filter((d) => !latestExpandedDomainsRef.current.has(d));
      if (toExpand.length > 0) {
        needsReveal = true;
        setExpandedDomains((curr) => new Set([...curr, ...toExpand]));
      }
      const isChildOfSystem = ownerSys.id !== selectedId;
      if (isChildOfSystem && !latestExpandedSystemsRef.current.has(ownerSys.id) && focusedSystemId !== ownerSys.id) {
        needsReveal = true;
        onToggleExpand(ownerSys.id);
      }
      if (latestHideSupportRef.current) {
        const comp = ownerSys.components.find((c) => c.id === selectedId);
        if (comp && comp.component.kind === "module") {
          needsReveal = true;
          setHideSupportModules(false);
        }
      }
    } else if (selectedId.startsWith("external:")) {
      const ext = externals.find((e) => e.id === selectedId);
      if (ext) {
        if (ext.external.boundary === "third_party") {
          if (ext.external.role === "infrastructure" && !latestShowInfraExternalsRef.current) {
            needsReveal = true;
            setShowInfraExternals(true);
          } else if (ext.external.role !== "infrastructure" && !latestShowBusinessExternalsRef.current) {
            needsReveal = true;
            setShowBusinessExternals(true);
          }
        } else if (!latestShowInternalEdgesRef.current) {
          needsReveal = true;
          setShowInternalEdges(true);
        }
        const ownerSysId = exclusiveExternals.ownerSystemByExternal.get(selectedId);
        if (ownerSysId) {
          const extOwnerSys = systems.find((s) => s.id === ownerSysId);
          if (extOwnerSys) {
            const ancestors = getDomainAncestors(extOwnerSys.system.domain ?? "domain:general");
            const missingDomains = ancestors.filter((d) => !latestExpandedDomainsRef.current.has(d));
            if (missingDomains.length > 0) {
              needsReveal = true;
              setExpandedDomains((curr) => new Set([...curr, ...missingDomains]));
            }
            if (!latestExpandedSystemsRef.current.has(ownerSysId) && focusedSystemId !== ownerSysId) {
              needsReveal = true;
              onToggleExpand(ownerSysId);
            }
          }
        } else {
          const ownerDomId = exclusiveExternals.ownerDomainByExternal.get(selectedId);
          if (ownerDomId) {
            const ancestors = getDomainAncestors(ownerDomId);
            const missingDomains = ancestors.filter((d) => !latestExpandedDomainsRef.current.has(d));
            if (missingDomains.length > 0) {
              needsReveal = true;
              setExpandedDomains((curr) => new Set([...curr, ...missingDomains]));
            }
          }
        }
      }
    }

    const resolvedId =
      visibleModel.dockedOwnerById.get(selectedId) ?? visibleModel.compToVisible.get(selectedId) ?? selectedId;
    if (resolvedId.startsWith("unit:") && !latestExpandedUnitsRef.current.has(resolvedId)) {
      needsReveal = true;
      setExpandedUnits((curr) => (curr.has(resolvedId) ? curr : new Set([...curr, resolvedId])));
    }

    const existing = latestNodesRef.current.find((n) => n.id === resolvedId);
    const isExactOrDocked =
      Boolean(existing) &&
      (existing!.id === selectedId || visibleModel.dockedOwnerById.get(selectedId) === existing!.id);

    if (!needsReveal && !needsAutoFitRef.current && isExactOrDocked && existing) {
      pendingFocusIdRef.current = null;
      setFocusTarget({
        x: existing.x,
        y: existing.y,
        width: existing.width,
        height: existing.height,
        animate: true,
        seq: nextFocusSeq(),
      });
      triggerHighlight(existing.id);
    } else {
      pendingFocusIdRef.current = selectedId;
    }
  }, [
    selectedId,
    systems,
    externals,
    focusedSystemId,
    nextFocusSeq,
    onToggleExpand,
    triggerHighlight,
    getDomainAncestors,
    exclusiveExternals,
    visibleModel.dockedOwnerById,
    visibleModel.compToVisible,
  ]);

  // HUD derived helpers
  const focusedSubDomainIds = useMemo(() => {
    if (focusScope?.kind !== "domain") return [];
    return [...focusScope.focusedDomainIds].filter((id) => id !== focusScope.id);
  }, [focusScope]);

  const orderedDomainOptions = useMemo<OrderedDomainOption[]>(() => {
    const hasExplicit = systems.some((s) => Boolean(s.system.domain)) || allDomainIds.length > 1;
    if (!hasExplicit) return [];
    const activeSet = new Set(allDomainIds);
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const d of domains ?? []) {
      if (activeSet.has(d.id) && !seen.has(d.id)) {
        seen.add(d.id);
        ordered.push(d.id);
      }
    }
    for (const id of allDomainIds) {
      if (!seen.has(id)) {
        seen.add(id);
        ordered.push(id);
      }
    }
    const childrenByParent = new Map<string, string[]>();
    const roots: string[] = [];
    for (const id of ordered) {
      const parent = getDomainParent(id);
      if (parent && activeSet.has(parent)) {
        const list = childrenByParent.get(parent) ?? [];
        list.push(id);
        childrenByParent.set(parent, list);
      } else {
        roots.push(id);
      }
    }
    const flat: OrderedDomainOption[] = [];
    const visit = (id: string, depth: number) => {
      flat.push({ id, label: getDomainLabel(id), depth });
      for (const child of childrenByParent.get(id) ?? []) visit(child, depth + 1);
    };
    for (const r of roots) visit(r, 0);
    return flat;
  }, [allDomainIds, domains, systems, getDomainParent, getDomainLabel]);

  const focusTrail = useMemo<FocusTrail | null>(() => {
    if (!focusScope) return null;
    const parents: Array<{ id: string; label: string }> = [];
    const hasDomainCrumbs = orderedDomainOptions.length > 0;

    if (focusScope.kind === "domain") {
      const ancestors = getDomainAncestors(focusScope.id).slice(1).reverse();
      for (const anc of ancestors) parents.push({ id: anc, label: getDomainLabel(anc) });
      return { parents, current: getDomainLabel(focusScope.id) };
    }

    if (focusScope.kind === "system") {
      const sys = systems.find((s) => s.id === focusScope.id);
      if (sys && hasDomainCrumbs) {
        const ancestors = getDomainAncestors(sys.system.domain ?? "domain:general").reverse();
        for (const anc of ancestors) parents.push({ id: anc, label: getDomainLabel(anc) });
      }
      return { parents, current: sys?.system.name ?? focusScope.id };
    }

    const ownerSys = focusScope.unitOwnerSystemId
      ? systems.find((s) => s.id === focusScope.unitOwnerSystemId)
      : undefined;
    if (ownerSys) {
      if (hasDomainCrumbs) {
        const ancestors = getDomainAncestors(ownerSys.system.domain ?? "domain:general").reverse();
        for (const anc of ancestors) parents.push({ id: anc, label: getDomainLabel(anc) });
      }
      parents.push({ id: ownerSys.id, label: ownerSys.system.name });
      const g = computeSystemGrouping(ownerSys, edges, { hideLibraries });
      const unit = g.units.find((u) => u.id === focusScope.id);
      return { parents, current: unit?.name ?? focusScope.id };
    }
    return { parents, current: focusScope.id };
  }, [focusScope, orderedDomainOptions.length, systems, edges, hideLibraries, getDomainAncestors, getDomainLabel]);

  const inScopeUnitIds = useMemo(() => {
    const ids: string[] = [];
    for (const s of systems) {
      const inScope =
        focusScope?.kind === "system"
          ? s.id === focusScope.id
          : focusScope?.kind === "domain"
            ? focusScope.ownedSystemIds.has(s.id) && expandedSystems.has(s.id)
            : !focusScope && expandedSystems.has(s.id);
      if (inScope && s.components.length > 0) {
        const g = computeSystemGrouping(s, edges, { hideLibraries });
        for (const u of g.units) ids.push(u.id);
      }
    }
    return ids;
  }, [systems, focusScope, expandedSystems, edges, hideLibraries]);

  const hasLibraries = useMemo(
    () => systems.some((s) => s.components.some((c) => c.component.kind === "module")),
    [systems],
  );
  const hasDependsEdges = useMemo(() => edges.some((e) => e.kind === "depends"), [edges]);
  const hasUnresolvedEdges = useMemo(() => edges.some((e) => e.kind === "unresolved_call"), [edges]);
  const hasCollapsibleDomains =
    (!focusScope && (allDomainIds.length > 1 || systems.some((s) => Boolean(s.system.domain)))) ||
    (focusScope?.kind === "domain" && focusedSubDomainIds.length > 0);

  // Canvas interaction callbacks
  const selectOrToggle = useCallback(
    (id: string) => {
      if (selectedId === id && onClearSelection) {
        lastCanvasClickIdRef.current = null;
        onClearSelection();
      } else {
        lastCanvasClickIdRef.current = id;
        onSelect(id);
      }
    },
    [selectedId, onSelect, onClearSelection],
  );

  const handleDoubleClickNode = useCallback(
    (nodeId: string) => {
      const node = latestNodesRef.current.find((n) => n.id === nodeId);
      const meta = node?.meta ?? visibleModel.metaById.get(nodeId);
      if (!meta) {
        onOpenFullView?.(nodeId);
        return;
      }
      if (node?.isContainer) {
        if (meta.isDomain) {
          if (meta.expandable) toggleDomain(nodeId);
        } else if (meta.isUnit) {
          toggleUnit(nodeId);
        } else {
          onOpenFullView?.(nodeId);
        }
        return;
      }
      if (meta.isDomain) {
        toggleDomain(nodeId);
      } else if (meta.isUnit) {
        toggleUnit(nodeId);
      } else if (meta.kind === "system" && meta.expandable) {
        handleToggleExpand(nodeId);
      } else {
        onOpenFullView?.(nodeId);
      }
    },
    [visibleModel.metaById, toggleDomain, toggleUnit, handleToggleExpand, onOpenFullView],
  );

  const handleActionButton = useCallback(
    (nodeId: string, action: ActionButtonKind) => {
      if (action === "focus") {
        setFocusedSystemId(nodeId);
        return;
      }
      if (action === "exit-focus") {
        setFocusedSystemId(null);
        return;
      }
      const meta = visibleModel.metaById.get(nodeId);
      if (meta?.isDomain) toggleDomain(nodeId);
      else if (meta?.isUnit) toggleUnit(nodeId);
      else handleToggleExpand(nodeId);
    },
    [visibleModel.metaById, setFocusedSystemId, toggleDomain, toggleUnit, handleToggleExpand],
  );

  const handleSelectEdge = useCallback(
    (edgeSelId: string) => {
      selectOrToggle(edgeSelId);
    },
    [selectOrToggle],
  );

  const handleDoubleClickEdge = useCallback(
    (edge: PositionedEdge) => {
      if (edge.canExpand || edge.canCollapse) {
        toggleExpandEdgePair(edge.pairKey);
        onClearSelection?.();
      }
    },
    [toggleExpandEdgePair, onClearSelection],
  );

  const handleSelectDockedItem = useCallback(
    (itemId: string) => {
      selectOrToggle(itemId);
    },
    [selectOrToggle],
  );

  const handleDoubleClickDockedItem = useCallback(
    (itemId: string) => {
      onOpenFullView?.(itemId);
    },
    [onOpenFullView],
  );

  const handleBackgroundClick = useCallback(() => {
    if (selectedId) onClearSelection?.();
  }, [selectedId, onClearSelection]);

  const handlePanOrZoom = useCallback(() => {
    needsAutoFitRef.current = false;
  }, []);

  const handleResetView = useCallback(() => {
    setHideLibraries(true);
    setCompactInfra(true);
    setHideSupportModules(true);
    setIsolateEgo(false);
    setDirectDepsOnly(false);
    setConnectionMode("grouped");
    setExpandedEdgePairs(() => new Set());
    setShowBusinessExternals(true);
    setShowInfraExternals(false);
    setShowInternalEdges(externals.filter((e) => e.external.boundary !== "third_party").length <= 6);
    setHiddenEdgeLayers(new Set());
  }, [externals, setExpandedEdgePairs]);

  const handleRequestExpandAllUnits = useCallback((pending: boolean) => {
    pendingExpandAllUnitsRef.current = pending;
  }, []);

  const handleRequestAutoFit = useCallback(() => {
    needsAutoFitRef.current = true;
  }, []);

  const handleClearExpandedEdgePairs = useCallback(() => {
    setExpandedEdgePairs(() => new Set());
  }, [setExpandedEdgePairs]);

  const handleAnyMenuOpenChange = useCallback((open: boolean) => {
    hudMenuOpenRef.current = open;
  }, []);

  const isLayoutLoading = isLayoutComputing || (hasPendingSystemLoads && !pendingLoadTimedOut) || hasPendingUnitExpansions;

  const hudProps = {
    domains,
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
    routedEdges,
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
    onClearSelection,
    onFocusSystem: setFocusedSystemId,
    onExpandDomains: setExpandedDomains,
    onExpandUnits: setExpandedUnits,
    onRequestExpandAllUnits: handleRequestExpandAllUnits,
    onExpandAllSystems: onExpandAll,
    onCollapseAllSystems: onCollapseAll,
    onToggleExpandEdgePair: toggleExpandEdgePair,
    onClearExpandedEdgePairs: handleClearExpandedEdgePairs,
    onSetHideLibraries: setHideLibraries,
    onSetCompactInfra: setCompactInfra,
    onSetHideSupportModules: setHideSupportModules,
    onSetIsolateEgo: setIsolateEgo,
    onSetDirectDepsOnly: setDirectDepsOnly,
    onSetConnectionMode: setConnectionMode,
    onSetShowBusinessExternals: setShowBusinessExternals,
    onSetShowInfraExternals: setShowInfraExternals,
    onSetShowInternalEdges: setShowInternalEdges,
    onToggleEdgeLayer: toggleEdgeLayer,
    onResetView: handleResetView,
    onRequestAutoFit: handleRequestAutoFit,
  };

  return (
    <MapViewportCanvas
      nodes={nodes}
      edges={preparedEdges}
      bounds={bounds}
      selectedId={selectedId}
      effectiveSelectedId={effectiveSelectedId}
      focusedSystemId={focusedSystemId}
      recentToggledId={recentToggledId}
      egoSet={egoSet}
      fitKey={fitSeq}
      focusTarget={focusTarget}
      layoutAnchor={layoutAnchor}
      fullscreenSide={fullscreenSide}
      hint="Drag or scroll to pan · Pinch / Cmd+scroll to zoom · Hover to spotlight · Click to inspect · Double-click to expand · Esc to clear"
      topOverlay={<MapTopBar {...hudProps} onAnyMenuOpenChange={handleAnyMenuOpenChange} />}
      bottomCenter={<MapContextBar {...hudProps} />}
      onSelectNode={selectOrToggle}
      onDoubleClickNode={handleDoubleClickNode}
      onSelectDockedItem={handleSelectDockedItem}
      onDoubleClickDockedItem={handleDoubleClickDockedItem}
      onSelectEdge={handleSelectEdge}
      onDoubleClickEdge={handleDoubleClickEdge}
      onActionButton={handleActionButton}
      onBackgroundClick={handleBackgroundClick}
      onPanOrZoom={handlePanOrZoom}
    />
  );
}
