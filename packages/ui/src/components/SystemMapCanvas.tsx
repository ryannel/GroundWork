import ELK from "elkjs/lib/elk-api.js";
import ElkWorker from "elkjs/lib/elk-worker.min.js?worker";
import {
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  Database,
  Eye,
  FolderGit2,
  Globe,
  Info,
  Layers,
  LayoutGrid,
  MessageSquare,
  Package,
  Search,
  Server,
  SlidersHorizontal,
  Smartphone,
  Wrench,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MapDomain, MapEdge, MapExternal } from "@groundwork/schema";
import type { SpacePayload } from "../types";
import {
  computeSystemGrouping, getComponentPartition, systemChildCount, systemCounts,
  type CanvasComponent, type CanvasStore, type CanvasSystem, type CanvasTopic, type DockedInfraItem,
} from "../utils/mapGrouping";
import { computeMapSpotlight, edgeSelectionId } from "../utils/mapSpotlight";
import { getStoreTables } from "../utils/spaceLookup";
import { buildRichEndpoints } from "./shared/ApiReferenceView";
import { InteractiveViewport, type ContentBounds, type MinimapItem, type ViewportFocusTarget } from "./shared/InteractiveViewport";

const elk = new ELK({ workerFactory: () => new ElkWorker() });

/** Convert an orthogonal ELK polyline into a smooth rounded-corner SVG path. */
function roundedPolylinePath(points: readonly { x: number; y: number }[], radius = 12): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0]!.x} ${points[0]!.y}`;
  if (points.length === 2) return `M ${points[0]!.x} ${points[0]!.y} L ${points[1]!.x} ${points[1]!.y}`;

  const parts: string[] = [`M ${points[0]!.x} ${points[0]!.y}`];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const next = points[i + 1]!;
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 0.5 || len2 < 0.5) {
      parts.push(`L ${curr.x} ${curr.y}`);
      continue;
    }
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const startX = curr.x - (v1x / len1) * r;
    const startY = curr.y - (v1y / len1) * r;
    const endX = curr.x + (v2x / len2) * r;
    const endY = curr.y + (v2y / len2) * r;
    parts.push(`L ${startX.toFixed(1)} ${startY.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${endX.toFixed(1)} ${endY.toFixed(1)}`);
  }
  const last = points[points.length - 1]!;
  parts.push(`L ${last.x} ${last.y}`);
  return parts.join(" ");
}

function formatDomainLabel(domainId: string): string {
  return domainId
    .replace(/^domain:/, "")
    .split(/[-_]+/)
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : ""))
    .join(" ");
}

interface GraphNodeMeta {
  readonly id: string;
  readonly kind: "domain" | "system" | "unit" | "service" | "app" | "module" | "store" | "topic" | "external" | "unassigned";
  readonly title: string;
  readonly subtitle: string;
  readonly mapped?: boolean;
  readonly badge?: string;
  readonly countText?: string;
  readonly expandable?: boolean;
  readonly expanded?: boolean;
  readonly isUnit?: boolean;
  readonly isDomain?: boolean;
  readonly domainDepth?: number;
  readonly docked?: readonly DockedInfraItem[];
  readonly diffKind?: "added" | "modified" | "removed";
}

interface PositionedNode {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly meta: GraphNodeMeta;
  readonly isContainer?: boolean;
}

interface PositionedEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly label?: string;
  readonly count?: number;
  readonly points: readonly { x: number; y: number }[];
}

interface Props {
  domains?: readonly MapDomain[];
  systems: readonly CanvasSystem[];
  externals: readonly MapExternal[];
  unassignedStores: readonly CanvasStore[];
  unassignedTopics: readonly CanvasTopic[];
  edges: readonly MapEdge[];
  evidence?: SpacePayload["evidence"];
  componentCodeInfo?: SpacePayload["component_code_info"];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClearSelection?: () => void;
  focusedSystemId?: string | null;
  onFocusSystem?: (systemId: string | null) => void;
  onOpenFullView?: (id: string) => void;
  expandedSystems: ReadonlySet<string>;
  onToggleExpand: (systemId: string) => void;
  onExpandAll?: () => void;
  onCollapseAll?: () => void;
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">;
  toolbarExtra?: React.ReactNode;
  fullscreenSide?: React.ReactNode;
}

function plural(n: number, singular: string, pluralWord = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

function edgeColor(kind: string): {
  stroke: string;
  hoverStroke: string;
  dash?: string;
  marker: string;
  hoverMarker: string;
} {
  switch (kind) {
    case "call":
      return { stroke: "#4f46e5", hoverStroke: "#2563eb", marker: "url(#arrow-call)", hoverMarker: "url(#arrow-call-hover)" };
    case "depends":
      return { stroke: "#0284c7", hoverStroke: "#06b6d4", marker: "url(#arrow-depends)", hoverMarker: "url(#arrow-depends-hover)" };
    case "publish":
    case "consume":
      return { stroke: "#7c3aed", hoverStroke: "#c026d3", dash: "6 4", marker: "url(#arrow-event)", hoverMarker: "url(#arrow-event-hover)" };
    case "read":
    case "write":
      return { stroke: "#0d9488", hoverStroke: "#10b981", marker: "url(#arrow-data)", hoverMarker: "url(#arrow-data-hover)" };
    case "unresolved_call":
      return { stroke: "#d97706", hoverStroke: "#f59e0b", dash: "3 4", marker: "url(#arrow-warn)", hoverMarker: "url(#arrow-warn-hover)" };
    default:
      return { stroke: "#64748b", hoverStroke: "#3b82f6", marker: "url(#arrow-call)", hoverMarker: "url(#arrow-call-hover)" };
  }
}

function NodeIcon({ kind }: { kind: GraphNodeMeta["kind"] }) {
  switch (kind) {
    case "domain":
      return <LayoutGrid size={12} />;
    case "system":
      return <Layers size={12} />;
    case "unit":
      return <Package size={12} />;
    case "service":
      return <Server size={12} />;
    case "app":
      return <Smartphone size={12} />;
    case "store":
    case "unassigned":
      return <Database size={12} />;
    case "topic":
      return <MessageSquare size={12} />;
    case "external":
      return <Globe size={12} />;
    default:
      return <Box size={12} />;
  }
}

type EdgeLayer = "sync" | "async" | "data" | "depends" | "unresolved";

function edgeLayerOf(kind: string): EdgeLayer | null {
  switch (kind) {
    case "call":
      return "sync";
    case "unresolved_call":
      return "unresolved";
    case "publish":
    case "consume":
      return "async";
    case "read":
    case "write":
      return "data";
    case "depends":
      return "depends";
    default:
      return null;
  }
}

export function SystemMapCanvas({
  domains,
  systems,
  externals,
  unassignedStores,
  unassignedTopics,
  edges,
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
  diffByEntity,
  toolbarExtra,
  fullscreenSide,
}: Props) {
  const [nodes, setNodes] = useState<PositionedNode[]>([]);
  const [displayNodes, setDisplayNodes] = useState<PositionedNode[]>([]);
  const displayNodesRef = useRef<PositionedNode[]>([]);
  const [enteringNodeIds, setEnteringNodeIds] = useState<ReadonlySet<string>>(() => new Set());
  const [enteringNodeOpacity, setEnteringNodeOpacity] = useState(1);
  const [edgeTransitionOpacity, setEdgeTransitionOpacity] = useState(1);
  const [recentToggledId, setRecentToggledId] = useState<string | null>(null);
  const layoutAnimRafRef = useRef<number | null>(null);
  const recentToggleTimerRef = useRef<number | null>(null);
  const pendingAnchorRef = useRef<{ id: string; mode: "expand" | "collapse" } | null>(null);
  const [routedEdges, setRoutedEdges] = useState<PositionedEdge[]>([]);
  const [localFocusedSystemId, setLocalFocusedSystemId] = useState<string | null>(null);
  const focusedSystemId = onFocusSystem ? (controlledFocusedSystemId ?? null) : localFocusedSystemId;
  const setFocusedSystemId = useCallback(
    (next: string | null) => {
      if (onFocusSystem) onFocusSystem(next);
      else setLocalFocusedSystemId(next);
    },
    [onFocusSystem],
  );
  const [showExternals, setShowExternals] = useState<boolean>(() => externals.length <= 4);
  const [hideSupportModules, setHideSupportModules] = useState(true);
  const [isolateEgo, setIsolateEgo] = useState(false);
  const [directDepsOnly, setDirectDepsOnly] = useState(false);
  const [compactInfra, setCompactInfra] = useState(true);
  const [hideLibraries, setHideLibraries] = useState(true);
  const [hiddenEdgeLayers, setHiddenEdgeLayers] = useState<ReadonlySet<EdgeLayer>>(() => new Set());
  const [expandedDomains, setExpandedDomains] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedUnits, setExpandedUnits] = useState<ReadonlySet<string>>(() => new Set());
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [isCompactLod, setIsCompactLod] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatchIdx, setSearchMatchIdx] = useState(-1);
  const [focusTarget, setFocusTarget] = useState<ViewportFocusTarget | null>(null);
  const [fitSeq, setFitSeq] = useState(0);
  const nextFocusSeqRef = useRef(0);
  const nextFocusSeq = useCallback(() => {
    nextFocusSeqRef.current += 1;
    return nextFocusSeqRef.current;
  }, []);
  const pendingFocusIdRef = useRef<string | null>(null);
  const lastCanvasClickIdRef = useRef<string | null>(null);
  const needsAutoFitRef = useRef(true);
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  const [legendMenuOpen, setLegendMenuOpen] = useState(false);
  const displayMenuRef = useRef<HTMLDivElement>(null);
  const legendMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!displayMenuOpen && !legendMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (displayMenuOpen && displayMenuRef.current && !displayMenuRef.current.contains(e.target as Node)) {
        setDisplayMenuOpen(false);
      }
      if (legendMenuOpen && legendMenuRef.current && !legendMenuRef.current.contains(e.target as Node)) {
        setLegendMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDisplayMenuOpen(false);
        setLegendMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [displayMenuOpen, legendMenuOpen]);

  // Reset focusedSystemId if workspace changes and no longer contains it
  useEffect(() => {
    if (focusedSystemId && !systems.some((s) => s.id === focusedSystemId)) {
      setFocusedSystemId(null);
    }
  }, [systems, focusedSystemId]);

  const triggerHighlight = useCallback((id: string) => {
    setRecentToggledId(id);
    if (recentToggleTimerRef.current !== null) window.clearTimeout(recentToggleTimerRef.current);
    recentToggleTimerRef.current = window.setTimeout(() => {
      recentToggleTimerRef.current = null;
      setRecentToggledId(null);
    }, 700);
  }, []);

  // Auto-fit viewport on workspace switch or entering/exiting Focus mode,
  // but preserve pan & zoom when expanding/collapsing individual nodes or toggling display options.
  useEffect(() => {
    needsAutoFitRef.current = true;
  }, [systems, focusedSystemId]);

  // Reset hover and 1-hop state when selection is cleared
  useEffect(() => {
    if (!selectedId) {
      setHoveredId(null);
      setHoveredEdgeId(null);
      setIsolateEgo(false);
    }
  }, [selectedId]);

  // Clear stale hoveredEdgeId if routedEdges no longer contains it
  useEffect(() => {
    if (hoveredEdgeId && !routedEdges.some((e) => edgeSelectionId(e) === hoveredEdgeId)) {
      setHoveredEdgeId(null);
    }
  }, [hoveredEdgeId, routedEdges]);

  // Esc clears selection first, then exits Focus System mode (when menus are closed and not typing in an input)
  useEffect(() => {
    if (!selectedId && !focusedSystemId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const tag = document.activeElement?.tagName ?? "";
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (displayMenuOpen || legendMenuOpen) return;
      if (selectedId && onClearSelection) {
        setHoveredId(null);
        setHoveredEdgeId(null);
        onClearSelection();
      } else if (focusedSystemId) {
        setFocusedSystemId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, focusedSystemId, displayMenuOpen, legendMenuOpen, onClearSelection, setFocusedSystemId]);

  const toggleEdgeLayer = (layer: EdgeLayer) => {
    setHiddenEdgeLayers((prev) => {
      const next = new Set(prev);
      if (next.has(layer)) next.delete(layer);
      else next.add(layer);
      return next;
    });
  };

  useEffect(() => {
    return () => {
      if (layoutAnimRafRef.current !== null) cancelAnimationFrame(layoutAnimRafRef.current);
      if (recentToggleTimerRef.current !== null) window.clearTimeout(recentToggleTimerRef.current);
    };
  }, []);

  const toggleDomain = (domId: string) => {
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
  };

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

  // Domain hierarchy helpers (supports arbitrary parent -> sub-domain nesting)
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

  const allDomainIds = useMemo(() => {
    const set = new Set<string>();
    for (const sys of systems) {
      for (const anc of getDomainAncestors(sys.system.domain ?? "domain:general")) {
        set.add(anc);
      }
    }
    return [...set];
  }, [systems, getDomainAncestors]);

  // Prune stale domain IDs on workspace change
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

  // If a system is expanded externally (e.g., via InspectorDrawer selection), ensure its domain & ancestor domains are expanded
  // and anchor the layout transition to that system if no anchor is already pending.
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
      if (!expandedSystems.has(sysId)) {
        removedSystems.push(sysId);
      }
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

  const toggleUnit = (unitId: string) => {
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
  };

  const bounds = useMemo<ContentBounds>(() => {
    if (nodes.length === 0) return { minX: 0, minY: 0, width: 800, height: 500 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    }
    return {
      minX,
      minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }, [nodes]);

  const spaceLikeForStores = useMemo(
    () => ({ systems, evidence } as SpacePayload),
    [systems, evidence],
  );

  const incomingCountByComp = useMemo(() => {
    const counts = new Map<string, Set<string>>();
    for (const e of edges) {
      let s = counts.get(e.to);
      if (!s) {
        s = new Set();
        counts.set(e.to, s);
      }
      s.add(e.from);
    }
    return counts;
  }, [edges]);

  // Precompute which entities have at least one runtime/dependency edge so zero-edge supporting modules can be tucked away
  const connectedEntityIds = useMemo(() => {
    const set = new Set<string>();
    for (const e of edges) {
      set.add(e.from);
      set.add(e.to);
    }
    return set;
  }, [edges]);

  // When a single system is focused, determine its direct cross-system & external neighbors
  const focusedNeighborIds = useMemo(() => {
    if (!focusedSystemId) return null;
    const neighbors = new Set<string>([focusedSystemId]);
    for (const e of edges) {
      if (e.from_system === focusedSystemId) {
        if (e.to_system) neighbors.add(e.to_system);
        if (e.to.startsWith("external:")) neighbors.add(e.to);
      }
      if (e.to_system === focusedSystemId) {
        if (e.from_system) neighbors.add(e.from_system);
        if (e.from.startsWith("external:")) neighbors.add(e.from);
      }
    }
    return neighbors;
  }, [focusedSystemId, edges]);

  const visibleModel = useMemo(() => {
    const metaById = new Map<string, GraphNodeMeta>();
    const compToVisible = new Map<string, string>();
    const dockedOwnerById = new Map<string, string>();
    const elkChildren: Array<Record<string, unknown>> = [];
    let hiddenSupportCount = 0;

    const scopedSystems = focusedNeighborIds
      ? systems.filter((s) => focusedNeighborIds.has(s.id))
      : systems;

    const hasExplicitDomain = scopedSystems.some((s) => Boolean(s.system.domain));
    const distinctDirectDomains = new Set(scopedSystems.map((s) => s.system.domain ?? "domain:general"));
    const activeDomainIds = new Set<string>();
    for (const domId of distinctDirectDomains) {
      for (const anc of getDomainAncestors(domId)) activeDomainIds.add(anc);
    }
    const useDomainContainers = !focusedSystemId && (activeDomainIds.size > 1 || (activeDomainIds.size === 1 && hasExplicitDomain));
    const canCollapseDomains = useDomainContainers && activeDomainIds.size > 1;
    const domainChildrenMap = new Map<string, Array<Record<string, unknown>>>();
    const systemsByDomain = new Map<string, CanvasSystem[]>();
    const childDomainsByParent = new Map<string, string[]>();
    const rootDomainIds: string[] = [];

    if (useDomainContainers) {
      // Preserve authored domains.yaml order first, then any inferred domains from systems
      const orderedActiveDomains: string[] = [];
      const seenActive = new Set<string>();
      for (const d of domains ?? []) {
        if (activeDomainIds.has(d.id) && !seenActive.has(d.id)) {
          seenActive.add(d.id);
          orderedActiveDomains.push(d.id);
        }
      }
      for (const id of activeDomainIds) {
        if (!seenActive.has(id)) {
          seenActive.add(id);
          orderedActiveDomains.push(id);
        }
      }
      for (const domId of orderedActiveDomains) {
        const parent = getDomainParent(domId);
        if (parent && activeDomainIds.has(parent)) {
          let list = childDomainsByParent.get(parent);
          if (!list) {
            list = [];
            childDomainsByParent.set(parent, list);
          }
          list.push(domId);
        } else {
          rootDomainIds.push(domId);
        }
      }
      for (const sys of scopedSystems) {
        const domId = sys.system.domain ?? "domain:general";
        let list = systemsByDomain.get(domId);
        if (!list) {
          list = [];
          systemsByDomain.set(domId, list);
        }
        list.push(sys);
      }
    }

    const collapsedAncestorOf = (domId: string): string | null => {
      if (!canCollapseDomains) return null;
      const chain = getDomainAncestors(domId);
      // Walk outermost -> innermost so the highest collapsed ancestor captures all descendants
      for (let i = chain.length - 1; i >= 0; i--) {
        const anc = chain[i]!;
        if (!expandedDomains.has(anc)) return anc;
      }
      return null;
    };

    for (const sys of scopedSystems) {
      const domId = sys.system.domain ?? "domain:general";
      const collapsedDomId = collapsedAncestorOf(domId);
      if (collapsedDomId) {
        // Domain (or an ancestor cluster domain) is collapsed: roll all systems & their internals up to it
        compToVisible.set(sys.id, collapsedDomId);
        for (const c of sys.components) compToVisible.set(c.id, collapsedDomId);
        for (const s of sys.stores) compToVisible.set(s.id, collapsedDomId);
        for (const t of sys.topics) compToVisible.set(t.id, collapsedDomId);
        continue;
      }

      const { components: componentCount, stores: storeCount, topics: topicCount } = systemCounts(sys);
      const hasChildren = componentCount + storeCount + topicCount > 0;
      const hasLoadedChildren = sys.components.length + sys.stores.length + sys.topics.length > 0;
      const isExpanded = hasLoadedChildren && (focusedSystemId === sys.id || (!focusedSystemId && expandedSystems.has(sys.id)));
      const dataCount = storeCount + topicCount;
      const sysDiff = diffByEntity?.get(sys.id);

      metaById.set(sys.id, {
        id: sys.id,
        kind: "system",
        title: sys.system.name,
        subtitle: sys.system.purpose,
        mapped: sys.system.mapped,
        badge: sys.system.mapped ? sys.system.domain?.replace(/^domain:/, "") : "unmapped stub",
        countText: sys.system.mapped
          ? `${plural(componentCount, "component")}${dataCount > 0 ? ` · ${dataCount} data` : ""}`
          : "consumer-observed",
        expandable: hasChildren,
        expanded: isExpanded,
        diffKind: sysDiff,
      });

      if (!isExpanded) {
        compToVisible.set(sys.id, sys.id);
        for (const c of sys.components) compToVisible.set(c.id, sys.id);
        for (const s of sys.stores) compToVisible.set(s.id, sys.id);
        for (const t of sys.topics) compToVisible.set(t.id, sys.id);
        const sysNode = {
          id: sys.id,
          width: 252,
          height: 118,
          layoutOptions: useDomainContainers ? undefined : { "elk.partitioning.partition": focusedSystemId ? "1" : "0" },
        };
        if (useDomainContainers) {
          const domId = sys.system.domain ?? "domain:general";
          let list = domainChildrenMap.get(domId);
          if (!list) {
            list = [];
            domainChildrenMap.set(domId, list);
          }
          list.push(sysNode);
        } else {
          elkChildren.push(sysNode);
        }
      } else {
        const innerChildren: Array<Record<string, unknown>> = [];
        compToVisible.set(sys.id, sys.id);

        // Identify targets called directly by `app` components so gateways/BFFs sort into tier 1
        const appIds = new Set(sys.components.filter((c) => c.component.kind === "app").map((c) => c.id));
        const appCalledTargets = new Set<string>();
        for (const e of edges) {
          if (e.kind === "call" && appIds.has(e.from)) appCalledTargets.add(e.to);
        }

        const buildComponentMeta = (
          c: CanvasComponent,
          docked: readonly DockedInfraItem[],
        ): { meta: GraphNodeMeta; width: number; height: number } => {
          const cDiff = diffByEntity?.get(c.id);
          const projected = "api_count" in c;
          let apiCount = projected ? c.api_count : 0;
          if (!projected) {
            const richEps = buildRichEndpoints(
              c.contracts.interfaces ?? [], c.contracts.schemas ?? [],
              componentCodeInfo?.[c.id]?.matched_surfaces ?? [], c.component.triage ?? [],
            );
            apiCount = richEps.filter(e => !e.triageDisposition).length || richEps.length;
          }
          const handlerCount = projected ? c.handler_count : c.handlers.handlers.length;
          const pkgStruct = componentCodeInfo?.[c.id]?.package_structure;
          const zoneCount = projected ? c.zone_count : c.orientation?.zones?.length ?? 0;
          const exportCount = projected ? c.export_count : c.component.public_modules?.length ?? 0;
          const dependencyCount = projected ? c.dependency_count : c.component.depends_on?.length ?? 0;
          const usedByCount = incomingCountByComp.get(c.id)?.size ?? 0;

          const badge = usedByCount >= 3 ? `used by ${usedByCount}` : c.component.tech;
          const footprintText =
            c.component.kind === "module"
              ? zoneCount > 0 && pkgStruct
                ? `${plural(zoneCount, "zone")} · ${plural(pkgStruct.source_files, "file")}`
                : pkgStruct
                  ? `${plural(pkgStruct.source_files, "file")} · ${plural(dependencyCount, "dep")}`
                  : `${plural(exportCount, "export")} · ${plural(dependencyCount, "dep")}`
              : apiCount > 0 || handlerCount > 0
                ? `${plural(apiCount, "API")} · ${plural(handlerCount, "handler")}`
                : pkgStruct
                  ? `${plural(pkgStruct.source_files, "file")}`
                  : badge === c.component.tech
                    ? ""
                    : (c.component.tech ?? "");

          const meta: GraphNodeMeta = {
            id: c.id,
            kind: c.component.kind,
            title: c.component.name,
            subtitle: c.component.does ?? c.component.tech ?? "",
            badge,
            countText: footprintText,
            docked: docked.length > 0 ? docked : undefined,
            diffKind: cDiff,
          };
          const height = 112 + (docked.length > 0 ? 10 + docked.length * 25 : 0);
          return { meta, width: docked.length > 0 ? 252 : 236, height };
        };

        const grouping = compactInfra ? computeSystemGrouping(sys, edges, { hideLibraries }) : null;
        const compById = new Map(sys.components.map((c) => [c.id, c]));

        if (grouping) {
          // 1. Conceptual service units (explicit `group` or deterministic listener+DB+reader)
          for (const unit of grouping.units) {
            const isUnitExpanded = expandedUnits.has(unit.id);
            const members = unit.componentIds
              .map((cid) => compById.get(cid))
              .filter((c): c is NonNullable<typeof c> => Boolean(c));
            const memberNames = members.map((m) => m.component.name).join(" + ");

            if (!isUnitExpanded) {
              const seenDocked = new Set<string>();
              const allDocked: DockedInfraItem[] = [];
              for (const d of unit.docked) {
                if (!seenDocked.has(d.id)) {
                  seenDocked.add(d.id);
                  allDocked.push(d);
                }
              }
              for (const m of members) {
                for (const d of grouping.dockedByComponent.get(m.id) ?? []) {
                  if (!seenDocked.has(d.id)) {
                    seenDocked.add(d.id);
                    allDocked.push(d);
                  }
                }
              }
              compToVisible.set(unit.id, unit.id);
              for (const m of members) compToVisible.set(m.id, unit.id);
              for (const d of allDocked) {
                if (d.kind !== "module") compToVisible.set(d.id, unit.id);
              }

              metaById.set(unit.id, {
                id: unit.id,
                kind: "unit",
                title: unit.name,
                subtitle: memberNames,
                badge: plural(members.length, "repo"),
                countText:
                  unit.reason === "shared_store"
                    ? "grouped via shared store"
                    : "service group",
                expandable: true,
                expanded: false,
                isUnit: true,
                docked: allDocked.length > 0 ? allDocked : undefined,
              });
              const height = 116 + (allDocked.length > 0 ? 10 + allDocked.length * 25 : 0);
              innerChildren.push({
                id: unit.id,
                width: 264,
                height,
                layoutOptions: { "elk.partitioning.partition": "2" },
              });
            } else {
              const unitChildren: Array<Record<string, unknown>> = [];
              compToVisible.set(unit.id, unit.id);
              for (const d of unit.docked) {
                if (d.kind !== "module") compToVisible.set(d.id, unit.id);
              }
              for (const m of members) {
                const mDocked = grouping.dockedByComponent.get(m.id) ?? [];
                compToVisible.set(m.id, m.id);
                for (const d of mDocked) {
                  if (d.kind !== "module") compToVisible.set(d.id, m.id);
                }
                const built = buildComponentMeta(m, mDocked);
                metaById.set(m.id, built.meta);
                unitChildren.push({ id: m.id, width: built.width, height: built.height });
              }
              metaById.set(unit.id, {
                id: unit.id,
                kind: "unit",
                title: unit.name,
                subtitle: memberNames,
                badge: plural(members.length, "repo"),
                expandable: true,
                expanded: true,
                isUnit: true,
                docked: unit.docked.length > 0 ? unit.docked : undefined,
              });
              innerChildren.push({
                id: unit.id,
                layoutOptions: {
                  "elk.partitioning.partition": "2",
                  "elk.padding": unit.docked.length > 0 ? "[top=68,left=16,bottom=16,right=16]" : "[top=46,left=16,bottom=16,right=16]",
                  "elk.spacing.nodeNode": "18",
                  "elk.layered.spacing.nodeNodeBetweenLayers": "36",
                  "elk.nodeSize.constraints": "MINIMUM_SIZE",
                  "elk.nodeSize.minimum": "(280,140)",
                },
                children: unitChildren,
              });
            }
          }

          // 2. Ungrouped components with their captive stores, single-publisher topics, & docked libraries
          for (const c of sys.components) {
            if (grouping.unitByComponent.has(c.id)) continue;
            if (grouping.dockedLibraryIds.has(c.id)) continue;
            const docked = grouping.dockedByComponent.get(c.id) ?? [];
            // Tuck away zero-edge supporting modules (GitOps, docs, templates, observability, SDKs) unless toggled on
            if (hideSupportModules && c.component.kind === "module" && docked.length === 0 && !connectedEntityIds.has(c.id)) {
              hiddenSupportCount += 1;
              continue;
            }
            compToVisible.set(c.id, c.id);
            for (const d of docked) {
              if (d.kind !== "module") compToVisible.set(d.id, c.id);
            }
            const built = buildComponentMeta(c, docked);
            metaById.set(c.id, built.meta);
            innerChildren.push({
              id: c.id,
              width: built.width,
              height: built.height,
              layoutOptions: {
                "elk.partitioning.partition": String(getComponentPartition(c, appCalledTargets)),
              },
            });
          }
        } else {
          for (const c of sys.components) {
            if (hideSupportModules && c.component.kind === "module" && !connectedEntityIds.has(c.id)) {
              hiddenSupportCount += 1;
              continue;
            }
            compToVisible.set(c.id, c.id);
            const built = buildComponentMeta(c, []);
            metaById.set(c.id, built.meta);
            innerChildren.push({
              id: c.id,
              width: built.width,
              height: built.height,
              layoutOptions: {
                "elk.partitioning.partition": String(getComponentPartition(c, appCalledTargets)),
              },
            });
          }
        }

        const visibleStores = grouping ? grouping.standaloneStores : sys.stores;
        for (const s of visibleStores) {
          compToVisible.set(s.id, s.id);
          const storeTableCount = "table_count" in s ? s.table_count : getStoreTables(spaceLikeForStores, s).length;
          metaById.set(s.id, {
            id: s.id,
            kind: "store",
            title: s.name,
            subtitle: `${s.form}${s.tech ? ` · ${s.tech}` : ""}`,
            badge: storeTableCount > 0 ? plural(storeTableCount, "table") : undefined,
            diffKind: diffByEntity?.get(s.id),
          });
          innerChildren.push({
            id: s.id,
            width: 224,
            height: 108,
            layoutOptions: { "elk.partitioning.partition": "3" },
          });
        }

        const visibleTopics = grouping ? grouping.standaloneTopics : sys.topics;
        for (const t of visibleTopics) {
          compToVisible.set(t.id, t.id);
          metaById.set(t.id, {
            id: t.id,
            kind: "topic",
            title: t.name,
            subtitle: `${t.form}${t.tech ? ` · ${t.tech}` : ""}`,
            badge: plural("message_count" in t ? t.message_count : t.messages?.length ?? 0, "msg"),
            diffKind: diffByEntity?.get(t.id),
          });
          innerChildren.push({
            id: t.id,
            width: 224,
            height: 108,
            layoutOptions: { "elk.partitioning.partition": "3" },
          });
        }
        const expandedSysNode = {
          id: sys.id,
          layoutOptions: {
            "elk.algorithm": "layered",
            "elk.direction": "RIGHT",
            "elk.aspectRatio": "1.6",
            "elk.separateConnectedComponents": "true",
            "elk.spacing.componentComponent": "28",
            "elk.partitioning.activate": "true",
            "elk.partitioning.partition": "0",
            "elk.padding": "[top=52,left=22,bottom=22,right=22]",
            "elk.spacing.nodeNode": "22",
            "elk.layered.spacing.nodeNodeBetweenLayers": "48",
            "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
            "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
            "elk.nodeSize.constraints": "MINIMUM_SIZE",
            "elk.nodeSize.minimum": "(320,160)",
          },
          children: innerChildren,
        };
        if (useDomainContainers) {
          let list = domainChildrenMap.get(domId);
          if (!list) {
            list = [];
            domainChildrenMap.set(domId, list);
          }
          list.push(expandedSysNode);
        } else {
          elkChildren.push(expandedSysNode);
        }
      }
    }

    if (useDomainContainers) {
      const descSystemsCache = new Map<string, CanvasSystem[]>();
      const getDescendantSystems = (domId: string): CanvasSystem[] => {
        const cached = descSystemsCache.get(domId);
        if (cached) return cached;
        const result: CanvasSystem[] = [...(systemsByDomain.get(domId) ?? [])];
        for (const childDomId of childDomainsByParent.get(domId) ?? []) {
          result.push(...getDescendantSystems(childDomId));
        }
        descSystemsCache.set(domId, result);
        return result;
      };

      const buildDomainNode = (domId: string, depth: number): Record<string, unknown> => {
        const childDomIds = childDomainsByParent.get(domId) ?? [];
        const directSysNodes = domainChildrenMap.get(domId) ?? [];
        const descSystems = getDescendantSystems(domId);
        const isDomExpanded = !canCollapseDomains || expandedDomains.has(domId);

        if (!isDomExpanded) {
          compToVisible.set(domId, domId);
          for (const childDomId of childDomIds) compToVisible.set(childDomId, domId);
          const totalComps = descSystems.reduce((sum, s) => sum + systemCounts(s).components, 0);
          const previewItems = childDomIds.length > 0
            ? childDomIds.map((cid) => getDomainLabel(cid))
            : descSystems.map((s) => s.system.name);
          const previewNames = previewItems.slice(0, 3);
          const more = previewItems.length > 3 ? ` +${previewItems.length - 3}` : "";
          const countParts: string[] = [];
          if (childDomIds.length > 0) countParts.push(plural(childDomIds.length, "sub-domain"));
          countParts.push(plural(descSystems.length, "system"));
          if (totalComps > 0) countParts.push(plural(totalComps, "component"));

          metaById.set(domId, {
            id: domId,
            kind: "domain",
            title: getDomainLabel(domId),
            subtitle: `${previewNames.join(" · ")}${more}`,
            countText: countParts.join(" · "),
            badge: depth === 0 && childDomIds.length > 0 ? "domain" : depth > 0 ? "sub-domain" : undefined,
            expandable: true,
            expanded: false,
            isDomain: true,
            domainDepth: depth,
          });
          return {
            id: domId,
            width: depth === 0 && childDomIds.length > 0 ? 292 : 268,
            height: 126,
          };
        }

        compToVisible.set(domId, domId);
        const nestedChildren: Array<Record<string, unknown>> = [
          ...childDomIds.map((cid) => buildDomainNode(cid, depth + 1)),
          ...directSysNodes,
        ];
        const subParts: string[] = [];
        if (childDomIds.length > 0) subParts.push(plural(childDomIds.length, "sub-domain"));
        subParts.push(plural(descSystems.length, "system"));

        metaById.set(domId, {
          id: domId,
          kind: "domain",
          title: getDomainLabel(domId),
          subtitle: subParts.join(" · "),
          expandable: canCollapseDomains,
          expanded: true,
          isDomain: true,
          domainDepth: depth,
        });
        return {
          id: domId,
          layoutOptions: {
            "elk.algorithm": "layered",
            "elk.direction": "RIGHT",
            "elk.aspectRatio": depth === 0 ? "1.8" : "1.65",
            "elk.separateConnectedComponents": "true",
            "elk.spacing.componentComponent": depth === 0 ? "28" : "22",
            "elk.padding": depth === 0 ? "[top=46,left=22,bottom=22,right=22]" : "[top=42,left=16,bottom=16,right=16]",
            "elk.spacing.nodeNode": depth === 0 ? "24" : "20",
            "elk.layered.spacing.nodeNodeBetweenLayers": depth === 0 ? "52" : "44",
            "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
            "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
          },
          children: nestedChildren,
        };
      };

      for (const rootDomId of rootDomainIds) {
        elkChildren.push(buildDomainNode(rootDomId, 0));
      }
    }

    // Externals: in Focus mode show only directly connected externals; in Landscape show only when toggled on
    const visibleExternals = focusedNeighborIds
      ? externals.filter((ext) => focusedNeighborIds.has(ext.id))
      : showExternals
        ? externals
        : [];

    for (const ext of visibleExternals) {
      compToVisible.set(ext.id, ext.id);
      metaById.set(ext.id, {
        id: ext.id,
        kind: "external",
        title: ext.external.name,
        subtitle: ext.external.summary,
        badge: "3rd party",
      });
      elkChildren.push({
        id: ext.id,
        width: 226,
        height: 108,
        layoutOptions: { "elk.partitioning.partition": "2" },
      });
    }

    for (const st of unassignedStores) {
      compToVisible.set(st.id, st.id);
      metaById.set(st.id, {
        id: st.id,
        kind: "unassigned",
        title: st.name,
        subtitle: st.notes ?? `${st.form} · ${st.tech ?? ""}`,
        badge: "owner: unknown",
      });
      elkChildren.push({
        id: st.id,
        width: 226,
        height: 112,
        layoutOptions: { "elk.partitioning.partition": "1" },
      });
    }

    for (const top of unassignedTopics) {
      compToVisible.set(top.id, top.id);
      metaById.set(top.id, {
        id: top.id,
        kind: "unassigned",
        title: top.name,
        subtitle: `${top.form} · ${top.tech ?? ""}`,
        badge: "owner: unknown",
      });
      elkChildren.push({
        id: top.id,
        width: 226,
        height: 112,
        layoutOptions: { "elk.partitioning.partition": "1" },
      });
    }

    // Deduplicate visible edges and track rolled-up counts (for collapsed system edges)
    const edgeByKey = new Map<string, { src: string; dst: string; kind: string; label?: string; count: number }>();
    for (const e of edges) {
      const layer = edgeLayerOf(e.kind);
      if (layer && hiddenEdgeLayers.has(layer)) continue;
      // When a module is docked as a library chip, don't fallback to system-level self-loops or dangling edges
      if (e.kind === "depends" && !compToVisible.has(e.to)) continue;
      const src = compToVisible.get(e.from) ?? compToVisible.get(e.from_system);
      const dst = compToVisible.get(e.to) ?? (e.to_system ? compToVisible.get(e.to_system) : undefined);
      if (!src || !dst || src === dst) continue;
      const key = `${src}|${dst}|${e.kind}`;
      const existing = edgeByKey.get(key);
      if (existing) {
        existing.count += e.count ?? 1;
      } else {
        edgeByKey.set(key, { src, dst, kind: e.kind, label: e.label ?? e.kind, count: e.count ?? 1 });
      }
    }

    // Optional transitive reduction for `depends` edges to cut dependency spaghetti
    let mergedEdges = [...edgeByKey.values()];
    if (directDepsOnly) {
      const depAdj = new Map<string, Set<string>>();
      for (const e of mergedEdges) {
        if (e.kind !== "depends") continue;
        let s = depAdj.get(e.src);
        if (!s) {
          s = new Set();
          depAdj.set(e.src, s);
        }
        s.add(e.dst);
      }
      const isReachableViaOther = (start: string, target: string): boolean => {
        const direct = depAdj.get(start);
        if (!direct) return false;
        const queue: string[] = [];
        const visited = new Set<string>([start]);
        for (const next of direct) {
          if (next === target) continue;
          visited.add(next);
          queue.push(next);
        }
        while (queue.length > 0) {
          const cur = queue.shift()!;
          const nbrs = depAdj.get(cur);
          if (!nbrs) continue;
          for (const n of nbrs) {
            if (n === target) return true;
            if (!visited.has(n)) {
              visited.add(n);
              queue.push(n);
            }
          }
        }
        return false;
      };
      mergedEdges = mergedEdges.filter((e) => e.kind !== "depends" || !isReachableViaOther(e.src, e.dst));
    }

    const elkEdges = mergedEdges.map((e, i) => ({
      id: `e_${i}`,
      sources: [e.src],
      targets: [e.dst],
      kind: e.kind,
      label: e.label,
      count: e.count,
    }));

    for (const [nodeId, meta] of metaById) {
      if (meta.docked) {
        for (const d of meta.docked) {
          if (!dockedOwnerById.has(d.id)) {
            dockedOwnerById.set(d.id, nodeId);
          }
        }
      }
    }

    return { metaById, compToVisible, dockedOwnerById, elkChildren, elkEdges, hiddenSupportCount, useDomainContainers };
  }, [domains, systems, externals, unassignedStores, unassignedTopics, edges, expandedDomains, expandedSystems, expandedUnits, focusedSystemId, focusedNeighborIds, showExternals, hideSupportModules, connectedEntityIds, compactInfra, hideLibraries, hiddenEdgeLayers, diffByEntity, spaceLikeForStores, componentCodeInfo, incomingCountByComp, directDepsOnly, getDomainAncestors, getDomainParent, getDomainLabel]);

  useEffect(() => {
    let cancelled = false;
    const graph = {
      id: "root",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "RIGHT",
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.hierarchyHandling": "INCLUDE_CHILDREN",
        "elk.aspectRatio": "1.65",
        "elk.separateConnectedComponents": "true",
        "elk.spacing.componentComponent": "34",
        "elk.partitioning.activate": visibleModel.useDomainContainers ? "false" : "true",
        "elk.spacing.nodeNode": "32",
        "elk.layered.spacing.nodeNodeBetweenLayers": "64",
        "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
        "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
        "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      },
      children: visibleModel.elkChildren,
      edges: visibleModel.elkEdges.map((e) => ({ id: e.id, sources: e.sources, targets: e.targets })),
    };

    elk.layout(graph as never).then((laidOut) => {
      if (cancelled) return;
      const positioned: PositionedNode[] = [];
      const offsets = new Map<string, { x: number; y: number }>();

      const collect = (node: { id: string; x?: number; y?: number; width?: number; height?: number; children?: unknown[] }, ox = 0, oy = 0) => {
        const x = (node.x ?? 0) + ox;
        const y = (node.y ?? 0) + oy;
        offsets.set(node.id, { x, y });
        const meta = visibleModel.metaById.get(node.id);
        if (meta) {
          positioned.push({
            id: node.id,
            x,
            y,
            width: node.width ?? 220,
            height: node.height ?? 96,
            meta,
            isContainer: Boolean(node.children && node.children.length > 0),
          });
        }
        for (const ch of (node.children ?? []) as typeof node[]) {
          collect(ch, x, y);
        }
      };

      for (const ch of (laidOut.children ?? []) as never[]) {
        collect(ch, 0, 0);
      }

      const edgeMetaById = new Map(visibleModel.elkEdges.map((e) => [e.id, e]));
      const routed: PositionedEdge[] = [];
      const collectEdges = (container: { id?: string; edges?: unknown[]; children?: unknown[] }, ox = 0, oy = 0) => {
        for (const rawEdge of (container.edges ?? []) as Array<{
          id: string;
          container?: string;
          sections?: Array<{ startPoint: { x: number; y: number }; bendPoints?: Array<{ x: number; y: number }>; endPoint: { x: number; y: number } }>;
        }>) {
          const em = edgeMetaById.get(rawEdge.id);
          const sec = rawEdge.sections?.[0];
          if (!em || !sec) continue;
          // With elk.hierarchyHandling=INCLUDE_CHILDREN, ELK stores container-local coordinates
          // on root edges and sets rawEdge.container to the owning container node ID.
          const refOffset =
            rawEdge.container && rawEdge.container !== "root"
              ? offsets.get(rawEdge.container) ?? { x: ox, y: oy }
              : { x: ox, y: oy };
          const pts = [sec.startPoint, ...(sec.bendPoints ?? []), sec.endPoint].map((p) => ({
            x: p.x + refOffset.x,
            y: p.y + refOffset.y,
          }));
          routed.push({
            id: rawEdge.id,
            from: em.sources[0]!,
            to: em.targets[0]!,
            kind: em.kind,
            label: em.label,
            count: em.count,
            points: pts,
          });
        }
        for (const ch of (container.children ?? []) as Array<{ id: string; x?: number; y?: number; edges?: unknown[]; children?: unknown[] }>) {
          collectEdges(ch, ox + (ch.x ?? 0), oy + (ch.y ?? 0));
        }
      };
      collectEdges(laidOut as never, 0, 0);

      const prevNodes = displayNodesRef.current;
      const prevById = new Map(prevNodes.map((n) => [n.id, n]));
      const anchorReq = pendingAnchorRef.current;
      pendingAnchorRef.current = null;

      const prefersReduced =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const isInitialOrAutoFit = needsAutoFitRef.current;
      const shouldAnimate = !prefersReduced && !isInitialOrAutoFit && prevNodes.length > 0 && positioned.length > 0;
      const durationMs = 280;
      const startedAt = performance.now();

      setNodes(positioned);
      setRoutedEdges(routed);

      if (layoutAnimRafRef.current !== null) {
        cancelAnimationFrame(layoutAnimRafRef.current);
        layoutAnimRafRef.current = null;
      }

      if (pendingFocusIdRef.current) {
        const wantId = pendingFocusIdRef.current;
        const resolvedId = visibleModel.dockedOwnerById.get(wantId) ?? visibleModel.compToVisible.get(wantId) ?? wantId;
        if (resolvedId.startsWith("unit:") && !expandedUnits.has(resolvedId)) {
          // Entity is inside a collapsed service group — expand the service group and focus on the next layout pass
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
              animate: !isInitialOrAutoFit && !prefersReduced,
              startedAt,
              durationMs,
              seq: nextFocusSeq(),
            });
            triggerHighlight(matchNode.id);
          } else if (isInitialOrAutoFit && positioned.length > 0 && !matchNode) {
            // Fallback if wantId isn't in this workspace at all
            pendingFocusIdRef.current = null;
            needsAutoFitRef.current = false;
            setFitSeq((s) => s + 1);
          }
        }
      } else if (isInitialOrAutoFit && positioned.length > 0) {
        needsAutoFitRef.current = false;
        setFitSeq((s) => s + 1);
      } else if (anchorReq) {
        const oldNode = prevById.get(anchorReq.id);
        const newNode = positioned.find((n) => n.id === anchorReq.id);
        if (oldNode && newNode) {
          // On expand, anchor center so siblings radiate symmetrically outward and frame the opened box.
          // On collapse, anchor top-left so the card shrinks right back under the header/Collapse button.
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
            animate: shouldAnimate,
            startedAt,
            durationMs,
            seq: nextFocusSeq(),
          });
          triggerHighlight(anchorReq.id);
        }
      }

      if (!shouldAnimate) {
        displayNodesRef.current = positioned;
        setDisplayNodes(positioned);
        setEnteringNodeIds(new Set());
        setEnteringNodeOpacity(1);
        setEdgeTransitionOpacity(1);
        return;
      }

      const newIds = new Set<string>();
      for (const n of positioned) {
        if (!prevById.has(n.id)) newIds.add(n.id);
      }
      const anchorOldNode = anchorReq ? prevById.get(anchorReq.id) : undefined;
      const anchorOrigin = anchorOldNode
        ? { x: anchorOldNode.x + anchorOldNode.width / 2, y: anchorOldNode.y + anchorOldNode.height / 2 }
        : null;

      // Compute frame-0 interpolated start state so there is zero 1-frame jump
      const computeFrame = (rawT: number): PositionedNode[] => {
        const e = 1 - Math.pow(1 - rawT, 3); // easeOutCubic
        return positioned.map((target) => {
          const prev = prevById.get(target.id);
          if (prev) {
            return {
              ...target,
              x: prev.x + (target.x - prev.x) * e,
              y: prev.y + (target.y - prev.y) * e,
              width: prev.width + (target.width - prev.width) * e,
              height: prev.height + (target.height - prev.height) * e,
            };
          }
          if (anchorOrigin) {
            const startX = target.x + (anchorOrigin.x - (target.x + target.width / 2)) * 0.22;
            const startY = target.y + (anchorOrigin.y - (target.y + target.height / 2)) * 0.22;
            return {
              ...target,
              x: startX + (target.x - startX) * e,
              y: startY + (target.y - startY) * e,
            };
          }
          return target;
        });
      };

      setEnteringNodeIds(newIds);
      const initialFrame = computeFrame(0);
      displayNodesRef.current = initialFrame;
      setDisplayNodes(initialFrame);
      setEnteringNodeOpacity(0);
      setEdgeTransitionOpacity(0.18);

      const tick = (now: number) => {
        if (cancelled) return;
        const rawT = Math.max(0, Math.min(1, (now - startedAt) / durationMs));
        if (rawT >= 1) {
          layoutAnimRafRef.current = null;
          displayNodesRef.current = positioned;
          setDisplayNodes(positioned);
          setEnteringNodeIds(new Set());
          setEnteringNodeOpacity(1);
          setEdgeTransitionOpacity(1);
          return;
        }
        const frame = computeFrame(rawT);
        displayNodesRef.current = frame;
        setDisplayNodes(frame);
        setEnteringNodeOpacity(Math.max(0, Math.min(1, (rawT - 0.18) / 0.82)));
        setEdgeTransitionOpacity(rawT < 0.55 ? 0.18 : 0.18 + 0.82 * ((rawT - 0.55) / 0.45));
        layoutAnimRafRef.current = requestAnimationFrame(tick);
      };
      layoutAnimRafRef.current = requestAnimationFrame(tick);
    });

    return () => {
      cancelled = true;
    };
  }, [visibleModel]);

  const edgeBadgePositions = useMemo(() => {
    const placed: Array<{ x: number; y: number; w: number }> = [];
    const posById = new Map<string, { x: number; y: number }>();

    for (const edge of routedEdges) {
      if ((edge.count ?? 1) <= 1 || edge.points.length < 2) continue;
      // Pick the longest segment of the polyline so the pill sits on a clean straight run
      let bestA = edge.points[0]!;
      let bestB = edge.points[1]!;
      let bestLen = -1;
      for (let i = 0; i < edge.points.length - 1; i++) {
        const a = edge.points[i]!;
        const b = edge.points[i + 1]!;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len > bestLen) {
          bestLen = len;
          bestA = a;
          bestB = b;
        }
      }
      const dx = bestB.x - bestA.x;
      const dy = bestB.y - bestA.y;
      const segLen = Math.max(1, Math.hypot(dx, dy));
      const ux = dx / segLen;
      const uy = dy / segLen;
      const px = -uy;
      const py = ux;

      const baseX = (bestA.x + bestB.x) / 2;
      const baseY = (bestA.y + bestB.y) / 2;
      const w = Math.max(28, String(edge.count).length * 7 + 12);

      const collides = (cx: number, cy: number) =>
        placed.some((p) => Math.abs(cx - p.x) < (w + p.w) / 2 + 4 && Math.abs(cy - p.y) < 22);

      let x = baseX;
      let y = baseY;
      if (collides(x, y)) {
        const offsets = [
          [26, 0],
          [-26, 0],
          [52, 0],
          [-52, 0],
          [0, 22],
          [0, -22],
          [26, 22],
          [-26, -22],
        ];
        for (const [along, perp] of offsets) {
          const cx = baseX + ux * along! + px * perp!;
          const cy = baseY + uy * along! + py * perp!;
          if (!collides(cx, cy)) {
            x = cx;
            y = cy;
            break;
          }
        }
      }

      placed.push({ x, y, w });
      posById.set(edge.id, { x, y });
    }
    return posById;
  }, [routedEdges]);

  // Resolve docked stores/topics/libraries to their owning visible node so 1-Hop and Spotlight work on docked chips
  const effectiveSelectedId = useMemo(() => {
    if (!selectedId) return null;
    if (selectedId.startsWith("edge:")) return selectedId;
    return visibleModel.dockedOwnerById.get(selectedId) ?? selectedId;
  }, [selectedId, visibleModel.dockedOwnerById]);

  // Keep refs of latest layout/expansion state for unified selection handling
  const latestNodesRef = useRef<PositionedNode[]>([]);
  latestNodesRef.current = nodes;
  const latestExpandedDomainsRef = useRef(expandedDomains);
  latestExpandedDomainsRef.current = expandedDomains;
  const latestExpandedSystemsRef = useRef(expandedSystems);
  latestExpandedSystemsRef.current = expandedSystems;
  const latestExpandedUnitsRef = useRef(expandedUnits);
  latestExpandedUnitsRef.current = expandedUnits;
  const latestShowExternalsRef = useRef(showExternals);
  latestShowExternalsRef.current = showExternals;
  const latestHideSupportRef = useRef(hideSupportModules);
  latestHideSupportRef.current = hideSupportModules;

  // Handle selection changes cleanly:
  // - Direct canvas clicks: gentle onlyIfOffscreen nudge (if covered by Inspector Drawer) without hijacking zoom.
  // - External selections (URL ?select=, Inspector Drawer "Used by"/"Calls", Command Palette, Back/Forward):
  //   auto-expand containing domain/system/unit (and reveal hidden externals/support modules) and smoothly frame the entity.
  useEffect(() => {
    if (!selectedId || selectedId.startsWith("edge:")) return;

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

    // External selection (URL deep link, sidebar "Used by" / "Calls", Command Palette, browser history)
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
      if (!latestExpandedDomainsRef.current.has(domId)) {
        needsReveal = true;
        setExpandedDomains((curr) => (curr.has(domId) ? curr : new Set([...curr, domId])));
      }
      const isChildOfSystem = ownerSys.id !== selectedId;
      if (isChildOfSystem && !latestExpandedSystemsRef.current.has(ownerSys.id) && focusedSystemId !== ownerSys.id) {
        needsReveal = true;
        onToggleExpand(ownerSys.id);
      }
      if (isChildOfSystem && latestHideSupportRef.current) {
        const comp = ownerSys.components.find((c) => c.id === selectedId);
        if (comp && comp.component.kind === "module") {
          needsReveal = true;
          setHideSupportModules(false);
        }
      }
    } else if (externals.some((e) => e.id === selectedId) && !latestShowExternalsRef.current) {
      needsReveal = true;
      setShowExternals(true);
    }

    const resolvedId = visibleModel.dockedOwnerById.get(selectedId) ?? visibleModel.compToVisible.get(selectedId) ?? selectedId;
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
  }, [selectedId, systems, externals, focusedSystemId, nextFocusSeq, onToggleExpand, triggerHighlight]);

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

  // Unified spotlight: keeps nodes and edges consistent across hover and selection
  const spotlight = useMemo(
    () => computeMapSpotlight(hoveredId, hoveredEdgeId, effectiveSelectedId, routedEdges),
    [hoveredId, hoveredEdgeId, effectiveSelectedId, routedEdges],
  );
  const hoverSpotlightSet = spotlight.nodeSpotlightSet;

  // Precompute geometry & styling per edge once per layout (never during pan/zoom/hover)
  const preparedEdges = useMemo(
    () =>
      routedEdges.map((edge) => {
        const edgeSelId = edgeSelectionId(edge);
        const style = edgeColor(edge.kind);
        const d = roundedPolylinePath(edge.points, 12);
        const badgePos = edgeBadgePositions.get(edge.id);
        const midIdx = Math.floor(edge.points.length / 2);
        const pA = edge.points[midIdx - 1] ?? edge.points[0]!;
        const pB = edge.points[midIdx] ?? edge.points[edge.points.length - 1]!;
        const midX = badgePos?.x ?? (pA.x + pB.x) / 2;
        const midY = badgePos?.y ?? (pA.y + pB.y) / 2;
        return { edge, edgeSelId, style, d, midX, midY };
      }),
    [routedEdges, edgeBadgePositions],
  );

  const containerNodes = useMemo(() => displayNodes.filter((n) => n.isContainer), [displayNodes]);
  const leafNodes = useMemo(() => displayNodes.filter((n) => !n.isContainer), [displayNodes]);

  const handleZoomChange = useCallback((z: number) => {
    const compact = z < 0.44;
    setIsCompactLod((prev) => (prev === compact ? prev : compact));
  }, []);

  const handleCanvasMouseOver = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element | null;
    const hit = target?.closest?.("[data-node-id], [data-edge-id]");
    const nextNode = hit?.getAttribute("data-node-id") ?? null;
    const nextEdge = nextNode ? null : (hit?.getAttribute("data-edge-id") ?? null);
    setHoveredId((prev) => (prev === nextNode ? prev : nextNode));
    setHoveredEdgeId((prev) => (prev === nextEdge ? prev : nextEdge));
  }, []);

  const handleCanvasMouseLeave = useCallback(() => {
    setHoveredId(null);
    setHoveredEdgeId(null);
  }, []);

  const handleBackgroundClick = useCallback(() => {
    setHoveredId(null);
    setHoveredEdgeId(null);
    if (selectedId) onClearSelection?.();
  }, [selectedId, onClearSelection]);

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

  // Quick search across ALL entities (including inside collapsed domains & systems)
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const allSearchMatches = useMemo(() => {
    if (!normalizedQuery) return null;
    const hits: Array<{ id: string; visibleId: string; domainId?: string; systemId?: string }> = [];
    const seen = new Set<string>();
    const matchesText = (...vals: Array<string | undefined>) =>
      vals.some((v) => v && v.toLowerCase().includes(normalizedQuery));

    const pushHit = (id: string, domainId?: string, systemId?: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const visibleId = visibleModel.dockedOwnerById.get(id) ?? visibleModel.compToVisible.get(id) ?? id;
      hits.push({ id, visibleId, domainId, systemId });
    };

    for (const domId of allDomainIds) {
      const domMeta = domainMetaById.get(domId);
      if (matchesText(getDomainLabel(domId), domId, domMeta?.purpose)) {
        pushHit(domId, domMeta?.parent);
      }
    }
    for (const sys of systems) {
      const domId = sys.system.domain ?? "domain:general";
      if (matchesText(sys.system.name, sys.id, sys.system.purpose)) {
        pushHit(sys.id, domId);
      }
      for (const c of sys.components) {
        if (matchesText(c.component.name, c.id, c.component.does, c.component.tech)) {
          pushHit(c.id, domId, sys.id);
        }
      }
      for (const s of sys.stores) {
        if (matchesText(s.name, s.id, s.tech, s.notes)) {
          pushHit(s.id, domId, sys.id);
        }
      }
      for (const t of sys.topics) {
        if (matchesText(t.name, t.id, t.tech)) {
          pushHit(t.id, domId, sys.id);
        }
      }
    }
    for (const ext of externals) {
      if (matchesText(ext.external.name, ext.id, ext.external.summary)) {
        pushHit(ext.id);
      }
    }
    for (const st of unassignedStores) {
      if (matchesText(st.name, st.id, st.notes)) pushHit(st.id);
    }
    for (const top of unassignedTopics) {
      if (matchesText(top.name, top.id, top.tech)) pushHit(top.id);
    }
    return hits;
  }, [normalizedQuery, allDomainIds, domainMetaById, getDomainLabel, systems, externals, unassignedStores, unassignedTopics, visibleModel.compToVisible, visibleModel.dockedOwnerById]);

  useEffect(() => {
    setSearchMatchIdx(-1);
  }, [normalizedQuery]);

  const searchMatchIds = useMemo(() => {
    if (!allSearchMatches) return null;
    const visibleMatches = new Set<string>();
    for (const h of allSearchMatches) {
      visibleMatches.add(h.visibleId);
    }
    return visibleMatches;
  }, [allSearchMatches]);

  const jumpToSearchMatch = (delta = 1) => {
    if (!allSearchMatches || allSearchMatches.length === 0) return;
    const base = searchMatchIdx < 0 ? (delta >= 0 ? -1 : 0) : searchMatchIdx;
    const idx = (base + delta + allSearchMatches.length) % allSearchMatches.length;
    setSearchMatchIdx(idx);
    const hit = allSearchMatches[idx]!;
    if (hit.domainId) {
      const toExpand = getDomainAncestors(hit.domainId);
      if (toExpand.some((d) => !expandedDomains.has(d))) {
        setExpandedDomains((prev) => new Set([...prev, ...toExpand]));
      }
    }
    if (hit.systemId && !expandedSystems.has(hit.systemId) && focusedSystemId !== hit.systemId) {
      onToggleExpand(hit.systemId);
    }
    onSelect(hit.id);
    const existing = nodes.find((n) => n.id === hit.visibleId && (!hit.systemId || n.id === hit.id || visibleModel.dockedOwnerById.get(hit.id) === n.id));
    if (existing) {
      setFocusTarget({ x: existing.x, y: existing.y, width: existing.width, height: existing.height, animate: true, seq: nextFocusSeq() });
      triggerHighlight(existing.id);
    } else {
      pendingFocusIdRef.current = hit.id;
    }
  };

  const minimapItems = useMemo<MinimapItem[]>(
    () =>
      nodes.map((n) => ({
        id: n.id,
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
        isContainer: n.isContainer,
        color: n.meta.isDomain
          ? "rgba(148, 163, 184, 0.25)"
          : n.isContainer
            ? "rgba(99, 102, 241, 0.2)"
            : n.meta.kind === "store"
              ? "#0d9488"
              : n.meta.kind === "topic"
                ? "#7c3aed"
                : n.meta.kind === "external"
                  ? "#a855f7"
                  : n.meta.kind === "system"
                    ? "#4f46e5"
                    : "#64748b",
      })),
    [nodes],
  );

  const hasCollapsibleDomains = !focusedSystemId && allDomainIds.length > 1;
  const allDomainsExpanded = !hasCollapsibleDomains || expandedDomains.size >= allDomainIds.length;
  const anyDomainExpanded = hasCollapsibleDomains && expandedDomains.size > 0;
  const expandableSystemsCount = systems.filter(s => systemChildCount(s) > 0).length;
  const allExpanded = allDomainsExpanded && expandableSystemsCount > 0 && expandedSystems.size >= expandableSystemsCount;
  const anyExpandedNow = focusedSystemId !== null || expandedSystems.size > 0;
  const hasLibraries = systems.some((s) => s.components.some((c) => c.component.kind === "module"));
  const hasDependsEdges = edges.some((e) => e.kind === "depends");
  const hasUnresolvedEdges = edges.some((e) => e.kind === "unresolved_call");
  const focusedSystem = focusedSystemId ? systems.find((s) => s.id === focusedSystemId) : null;

  return (
    <InteractiveViewport
      bounds={bounds}
      fitKey={fitSeq}
      minZoom={0.12}
      maxFitZoom={1.04}
      focusTarget={focusTarget}
      minimapItems={minimapItems}
      fullscreenSide={fullscreenSide}
      onBackgroundClick={handleBackgroundClick}
      onMouseOver={handleCanvasMouseOver}
      onMouseLeave={handleCanvasMouseLeave}
      onPanOrZoom={handleCanvasMouseLeave}
      onZoomChange={handleZoomChange}
      hint="Click any card to select & highlight relationships · Double-click containers to expand, leaves for full view · Two-finger pan · Pinch to zoom · Esc to deselect"
      breadcrumb={
        <div className="canvas-breadcrumb">
          <button
            type="button"
            className={`crumb-btn ${!focusedSystem ? "current" : ""}`}
            onClick={() => setFocusedSystemId(null)}
            title="Show all systems"
          >
            <Layers size={12} /> All Systems ({systems.length})
          </button>
          {focusedSystem ? (
            <>
              <ChevronRight size={13} className="crumb-sep" />
              <span className="crumb-current">{focusedSystem.system.name}</span>
              <button
                type="button"
                className="crumb-exit"
                onClick={() => setFocusedSystemId(null)}
                title="Exit focus mode (Esc)"
              >
                <X size={11} /> Esc
              </button>
            </>
          ) : (
            systems.length > 1 && (
              <>
                <ChevronRight size={13} className="crumb-sep" />
                <select
                  className="crumb-select"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) setFocusedSystemId(e.target.value);
                  }}
                  aria-label="Focus a system"
                >
                  <option value="">Focus a system…</option>
                  {systems.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.system.name} ({systemCounts(s).components})
                    </option>
                  ))}
                </select>
              </>
            )
          )}
        </div>
      }
      toolbarExtra={
        <>
          <div className="canvas-search" data-no-pan>
            <Search size={12} className="canvas-search-icon" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") jumpToSearchMatch(e.shiftKey ? -1 : 1);
                if (e.key === "Escape") setSearchQuery("");
              }}
              placeholder="Find node…"
              aria-label="Find node on canvas"
            />
            {searchQuery && (
              <>
                <span className="canvas-search-count" title="Press Enter for next match, Shift+Enter for previous">
                  {allSearchMatches?.length ?? 0}
                </span>
                <button type="button" className="canvas-search-clear" onClick={() => setSearchQuery("")} title="Clear filter">
                  <X size={11} />
                </button>
              </>
            )}
          </div>

          {!focusedSystemId && (hasCollapsibleDomains || (expandableSystemsCount > 0 && (onExpandAll || anyExpandedNow) && onCollapseAll)) && (
            <div className="pill-group">
              {hasCollapsibleDomains && !allDomainsExpanded ? (
                <button
                  className="icon-btn"
                  onClick={() => {
                    pendingAnchorRef.current = null;
                    needsAutoFitRef.current = true;
                    setExpandedDomains(new Set(allDomainIds));
                  }}
                  title="Expand all domains to show systems"
                >
                  <ChevronsUpDown size={13} />
                  Expand Domains
                </button>
              ) : expandableSystemsCount > 0 && onExpandAll && !allExpanded ? (
                <button
                  className="icon-btn"
                  onClick={() => {
                    pendingAnchorRef.current = null;
                    needsAutoFitRef.current = true;
                    if (hasCollapsibleDomains) setExpandedDomains(new Set(allDomainIds));
                    onExpandAll();
                  }}
                  title="Expand all systems to show components"
                >
                  <ChevronsUpDown size={13} />
                  Expand Systems
                </button>
              ) : null}
              {(anyDomainExpanded || expandedSystems.size > 0) && (
                <button
                  className="icon-btn"
                  onClick={() => {
                    pendingAnchorRef.current = null;
                    needsAutoFitRef.current = true;
                    setExpandedDomains(new Set());
                    onCollapseAll?.();
                  }}
                  title={hasCollapsibleDomains ? "Collapse all domains and systems" : "Collapse all systems"}
                >
                  <ChevronsDownUp size={13} />
                  Collapse All
                </button>
              )}
            </div>
          )}

          {selectedId && (
            <div className="pill-group">
              <button
                className={`icon-btn ${isolateEgo ? "active" : ""}`}
                onClick={() => setIsolateEgo((v) => !v)}
                title="Show only 1-hop neighbors of selected node"
              >
                <Eye size={13} /> {isolateEgo ? "1-Hop On" : "1-Hop"}
              </button>
            </div>
          )}

          {((!focusedSystemId && externals.length > 0) || anyExpandedNow) && (() => {
            const nonDefaultCount =
              (!focusedSystemId && externals.length > 0 && showExternals !== (externals.length <= 4) ? 1 : 0) +
              (anyExpandedNow && !hideSupportModules ? 1 : 0) +
              (anyExpandedNow && !compactInfra ? 1 : 0) +
              (anyExpandedNow && compactInfra && hasLibraries && !hideLibraries ? 1 : 0) +
              (anyExpandedNow && directDepsOnly ? 1 : 0);
            return (
              <div ref={displayMenuRef} className="pill-group" style={{ position: "relative" }} data-no-pan>
                <button
                  type="button"
                  className={`icon-btn ${displayMenuOpen || nonDefaultCount > 0 ? "active" : ""}`}
                  aria-haspopup="menu"
                  aria-expanded={displayMenuOpen}
                  onClick={() => setDisplayMenuOpen((o) => !o)}
                  title="Canvas display options"
                >
                  <SlidersHorizontal size={12} />
                  Display
                  {nonDefaultCount > 0 && (
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        padding: "0 4px",
                        borderRadius: 99,
                        background: "var(--accent)",
                        color: "#fff",
                        lineHeight: "14px",
                      }}
                    >
                      {nonDefaultCount}
                    </span>
                  )}
                  <ChevronDown size={11} />
                </button>
                {displayMenuOpen && (
                  <div className="gw-popover" role="menu" style={{ right: 0, left: "auto", minWidth: 230 }}>
                    {!focusedSystemId && externals.length > 0 && (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={showExternals}
                        className={`gw-popover-item ${showExternals ? "active" : ""}`}
                        onClick={() => setShowExternals((v) => !v)}
                      >
                        <Globe size={13} />
                        <span>Externals ({externals.length})</span>
                        {showExternals && <Check size={12} className="gw-popover-check" />}
                      </button>
                    )}
                    {anyExpandedNow && (visibleModel.hiddenSupportCount > 0 || !hideSupportModules) && (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={!hideSupportModules}
                        className={`gw-popover-item ${!hideSupportModules ? "active" : ""}`}
                        onClick={() => setHideSupportModules((v) => !v)}
                      >
                        <FolderGit2 size={13} />
                        <span>Support modules ({visibleModel.hiddenSupportCount})</span>
                        {!hideSupportModules && <Check size={12} className="gw-popover-check" />}
                      </button>
                    )}
                    {anyExpandedNow && (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={compactInfra}
                        className={`gw-popover-item ${compactInfra ? "active" : ""}`}
                        onClick={() => setCompactInfra((v) => !v)}
                      >
                        <Package size={13} />
                        <span>Group captive infra</span>
                        {compactInfra && <Check size={12} className="gw-popover-check" />}
                      </button>
                    )}
                    {anyExpandedNow && compactInfra && hasLibraries && (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={hideLibraries}
                        className={`gw-popover-item ${hideLibraries ? "active" : ""}`}
                        onClick={() => setHideLibraries((v) => !v)}
                      >
                        <Box size={13} />
                        <span>Dock shared libraries</span>
                        {hideLibraries && <Check size={12} className="gw-popover-check" />}
                      </button>
                    )}
                    {anyExpandedNow && (hasDependsEdges || directDepsOnly) && (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={directDepsOnly}
                        className={`gw-popover-item ${directDepsOnly ? "active" : ""}`}
                        onClick={() => setDirectDepsOnly((v) => !v)}
                      >
                        <Layers size={13} />
                        <span>Direct deps only</span>
                        {directDepsOnly && <Check size={12} className="gw-popover-check" />}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {toolbarExtra}
        </>
      }
      svgDefs={
        <defs>
          <marker id="arrow-call" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#4f46e5" />
          </marker>
          <marker id="arrow-call-hover" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#2563eb" />
          </marker>
          <marker id="arrow-depends" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#0284c7" />
          </marker>
          <marker id="arrow-depends-hover" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#06b6d4" />
          </marker>
          <marker id="arrow-event" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#7c3aed" />
          </marker>
          <marker id="arrow-event-hover" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#c026d3" />
          </marker>
          <marker id="arrow-data" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#0d9488" />
          </marker>
          <marker id="arrow-data-hover" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#10b981" />
          </marker>
          <marker id="arrow-warn" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#d97706" />
          </marker>
          <marker id="arrow-warn-hover" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#f59e0b" />
          </marker>
        </defs>
      }
      legend={
        <div ref={legendMenuRef} style={{ position: "relative", display: "inline-flex" }} data-no-pan>
          <button
            type="button"
            className={`icon-btn ${legendMenuOpen || hiddenEdgeLayers.size > 0 ? "active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={legendMenuOpen}
            onClick={() => setLegendMenuOpen((o) => !o)}
            title="Edge legend & layer filter"
          >
            <Info size={12} />
            Legend
            {hiddenEdgeLayers.size > 0 && (
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: "0 4px",
                  borderRadius: 99,
                  background: "var(--amber)",
                  color: "#fff",
                  lineHeight: "14px",
                }}
              >
                {hiddenEdgeLayers.size} off
              </span>
            )}
            <ChevronDown size={11} />
          </button>
          {legendMenuOpen && (
            <div
              className="gw-popover"
              role="menu"
              style={{
                top: "auto",
                bottom: "calc(100% + 8px)",
                left: 0,
                right: "auto",
                minWidth: 204,
              }}
            >
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={!hiddenEdgeLayers.has("sync")}
                className={`gw-popover-item ${!hiddenEdgeLayers.has("sync") ? "active" : ""}`}
                onClick={() => toggleEdgeLayer("sync")}
              >
                <span className="legend-line" style={{ background: "#4f46e5" }} />
                <span>Sync Call</span>
                {!hiddenEdgeLayers.has("sync") && <Check size={12} className="gw-popover-check" />}
              </button>
              {hasDependsEdges && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={!hiddenEdgeLayers.has("depends")}
                  className={`gw-popover-item ${!hiddenEdgeLayers.has("depends") ? "active" : ""}`}
                  onClick={() => toggleEdgeLayer("depends")}
                >
                  <span className="legend-line" style={{ background: "#0284c7" }} />
                  <span>Module Dep</span>
                  {!hiddenEdgeLayers.has("depends") && <Check size={12} className="gw-popover-check" />}
                </button>
              )}
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={!hiddenEdgeLayers.has("async")}
                className={`gw-popover-item ${!hiddenEdgeLayers.has("async") ? "active" : ""}`}
                onClick={() => toggleEdgeLayer("async")}
              >
                <span className="legend-line" style={{ borderTop: "2px dashed #7c3aed" }} />
                <span>Async Event</span>
                {!hiddenEdgeLayers.has("async") && <Check size={12} className="gw-popover-check" />}
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={!hiddenEdgeLayers.has("data")}
                className={`gw-popover-item ${!hiddenEdgeLayers.has("data") ? "active" : ""}`}
                onClick={() => toggleEdgeLayer("data")}
              >
                <span className="legend-line" style={{ background: "#0d9488" }} />
                <span>Data Access</span>
                {!hiddenEdgeLayers.has("data") && <Check size={12} className="gw-popover-check" />}
              </button>
              {hasUnresolvedEdges && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={!hiddenEdgeLayers.has("unresolved")}
                  className={`gw-popover-item ${!hiddenEdgeLayers.has("unresolved") ? "active" : ""}`}
                  onClick={() => toggleEdgeLayer("unresolved")}
                >
                  <span className="legend-line" style={{ borderTop: "2px dotted #d97706" }} />
                  <span>Unresolved</span>
                  {!hiddenEdgeLayers.has("unresolved") && <Check size={12} className="gw-popover-check" />}
                </button>
              )}
            </div>
          )}
        </div>
      }
    >
      {
          <>
            {/* Domain, System & Conceptual Unit Containers first */}
            {containerNodes.map((n) => {
                const isDomain = Boolean(n.meta.isDomain);
                const isSubDomain = isDomain && (n.meta.domainDepth ?? 0) > 0;
                const isUnit = Boolean(n.meta.isUnit);
                const isRecentToggle = recentToggledId === n.id;
                const isEntering = enteringNodeIds.has(n.id);
                const headerH = isSubDomain ? 36 : isDomain ? 40 : isUnit && n.meta.docked?.length ? 64 : 46;
                return (
                  <g key={n.id} opacity={isEntering ? enteringNodeOpacity : 1}>
                    <rect
                      x={n.x}
                      y={n.y}
                      width={n.width}
                      height={n.height}
                      rx={isSubDomain ? 14 : isDomain ? 20 : isUnit ? 12 : 14}
                      fill={
                        isSubDomain
                          ? "var(--canvas-subdomain-bg, rgba(99, 102, 241, 0.055))"
                          : isDomain
                            ? "var(--canvas-domain-bg, rgba(99, 102, 241, 0.032))"
                            : isUnit
                              ? "var(--surface)"
                              : "var(--canvas-container)"
                      }
                      fillOpacity={isUnit ? 0.55 : 1}
                      stroke={
                        selectedId === n.id || isRecentToggle
                          ? "var(--accent)"
                          : isSubDomain
                            ? "var(--accent)"
                            : isDomain
                              ? "var(--border-strong)"
                              : isUnit
                                ? "var(--accent)"
                                : "var(--border-strong)"
                      }
                      strokeOpacity={isRecentToggle ? 0.95 : isSubDomain ? 0.32 : isDomain ? 0.65 : isUnit && selectedId !== n.id ? 0.5 : 1}
                      strokeWidth={selectedId === n.id || isRecentToggle ? 2.25 : isSubDomain ? 1.15 : isDomain ? 1.35 : 1.5}
                      strokeDasharray={isDomain ? "none" : isUnit ? "4 3" : "6 4"}
                      style={isRecentToggle ? { filter: "drop-shadow(0 0 10px rgba(99, 102, 241, 0.28))" } : undefined}
                    />
                    <foreignObject x={n.x} y={n.y} width={n.width} height={headerH}>
                      {isDomain ? (
                        <div
                          className={`domain-container-header${isSubDomain ? " is-subdomain" : ""}`}
                          data-no-pan
                          data-node-id={n.id}
                          style={{ cursor: "pointer" }}
                          onClick={() => selectOrToggle(n.id)}
                          onDoubleClick={() => {
                            if (n.meta.expandable) toggleDomain(n.id);
                          }}
                          title={`${n.meta.title} — Click to select & highlight relationships${n.meta.expandable ? " · Double-click to collapse" : ""}`}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                            <LayoutGrid size={12} color="var(--accent)" style={{ flexShrink: 0 }} />
                            <span className="domain-container-title">{n.meta.title}</span>
                            {n.meta.subtitle && <span className="domain-container-sub">{n.meta.subtitle}</span>}
                          </div>
                          {n.meta.expandable && (
                            <button
                              className="expand-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleDomain(n.id);
                              }}
                              title="Collapse domain"
                            >
                              Collapse
                            </button>
                          )}
                        </div>
                      ) : (
                        <div
                          data-no-pan
                          data-node-id={n.id}
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            justifyContent: "center",
                            gap: 4,
                            padding: "8px 14px",
                            cursor: "pointer",
                            width: "100%",
                            height: "100%",
                          }}
                          onClick={() => selectOrToggle(n.id)}
                          onDoubleClick={() => {
                            if (isUnit) toggleUnit(n.id);
                            else onOpenFullView?.(n.id);
                          }}
                          title={
                            isUnit
                              ? `${n.meta.title} — Click to select · Double-click to collapse`
                              : `${n.meta.title} (${n.id}) — Click to select · Double-click for full view`
                          }
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, width: "100%" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                              {isUnit ? (
                                <Package size={13} color="#4f46e5" style={{ flexShrink: 0 }} />
                              ) : (
                                <Layers size={14} color="#4f46e5" style={{ flexShrink: 0 }} />
                              )}
                              <strong style={{ fontSize: isUnit ? 12.5 : 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                                {n.meta.title}
                              </strong>
                              {!isUnit && n.width >= 400 && (
                                <span
                                  className="mono"
                                  style={{ color: "var(--text-faint)", fontSize: 11, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                                >
                                  {n.id}
                                </span>
                              )}
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                              {!isUnit && focusedSystemId !== n.id && (
                                <button
                                  className="expand-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setFocusedSystemId(n.id);
                                  }}
                                  title="Focus only this system and its direct neighbors"
                                >
                                  <Crosshair size={11} /> Focus
                                </button>
                              )}
                              <button
                                className="expand-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isUnit) toggleUnit(n.id);
                                  else if (focusedSystemId === n.id) setFocusedSystemId(null);
                                  else handleToggleExpand(n.id);
                                }}
                              >
                                {focusedSystemId === n.id ? "Exit Focus" : "Collapse"}
                              </button>
                            </div>
                          </div>
                          {isUnit && n.meta.docked && n.meta.docked.length > 0 && (
                            <div style={{ display: "flex", gap: 6, flexWrap: "nowrap", overflow: "hidden" }}>
                              {n.meta.docked.map((item) => (
                                <button
                                  key={item.id}
                                  type="button"
                                  className={`dock-pill kind-${item.kind} ${selectedId === item.id ? "selected" : ""}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    lastCanvasClickIdRef.current = item.id;
                                    onSelect(item.id);
                                  }}
                                  onDoubleClick={(e) => {
                                    e.stopPropagation();
                                    onOpenFullView?.(item.id);
                                  }}
                                  title={`${item.title} (${item.subtitle}) — Click to inspect`}
                                >
                                  {item.kind === "store" ? <Database size={10} /> : <MessageSquare size={10} />}
                                  <span className="dock-pill-title">{item.title}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </foreignObject>
                  </g>
                );
              })}

            {/* Edges — stable DOM & delegated hover so mouseleave can never drop; active edges also draw in foreground overlay */}
            {(() => {
              const overlayEdges: Array<{
                edge: PositionedEdge;
                edgeSelId: string;
                isEdgeSelected: boolean;
                isEdgeHovered: boolean;
                style: ReturnType<typeof edgeColor>;
                d: string;
                midX: number;
                midY: number;
                showCountBadge: boolean;
                showInspectPill: boolean;
              }> = [];

              const baseLayer = preparedEdges.map(({ edge, edgeSelId, style, d, midX, midY }) => {
                const isEdgeSelected = selectedId === edgeSelId;
                const isEdgeHovered = hoveredEdgeId === edgeSelId;
                const isSpotlightEdge = spotlight.focusEdgeId === edgeSelId;
                const isIncident =
                  isSpotlightEdge ||
                  Boolean(spotlight.focusNodeId && (edge.from === spotlight.focusNodeId || edge.to === spotlight.focusNodeId));
                const passiveDimmed = Boolean((spotlight.focusNodeId || spotlight.focusEdgeId) && !isIncident);
                const egoDimmed = egoSet !== null && !(egoSet.has(edge.from) && egoSet.has(edge.to));
                const searchDimmed = searchMatchIds !== null && !(searchMatchIds.has(edge.from) || searchMatchIds.has(edge.to));
                const dimmed = egoDimmed || passiveDimmed || searchDimmed;
                const isActiveEdge = isSpotlightEdge && !dimmed;
                const showCountBadge = (edge.count ?? 1) > 1 && edge.points.length >= 2 && (!isCompactLod || isIncident);
                const showInspectPill = isEdgeHovered && isSpotlightEdge && edge.points.length >= 2 && !dimmed;

                if (isActiveEdge) {
                  overlayEdges.push({
                    edge,
                    edgeSelId,
                    isEdgeSelected,
                    isEdgeHovered,
                    style,
                    d,
                    midX,
                    midY,
                    showCountBadge,
                    showInspectPill,
                  });
                }

                return (
                  <g
                    key={edge.id}
                    data-no-pan
                    data-edge-id={edgeSelId}
                    style={{ cursor: "pointer" }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelect(edgeSelId);
                    }}
                  >
                    <title>{`${edge.count ?? 1} ${edge.kind}${(edge.count ?? 1) === 1 ? "" : "s"}: ${edge.from} → ${edge.to} — click to inspect`}</title>
                    <path d={d} fill="none" stroke="transparent" strokeWidth={16} />
                    <path
                      d={d}
                      fill="none"
                      stroke={style.stroke}
                      strokeWidth={isIncident ? 2.4 : 1.5}
                      strokeDasharray={style.dash}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={isActiveEdge ? 0 : dimmed ? 0.09 : isIncident ? 1 : 0.42}
                      markerEnd={style.marker}
                    />
                    {showCountBadge && !dimmed && !isActiveEdge && (() => {
                      const countStr = String(edge.count);
                      const badgeW = Math.max(28, countStr.length * 7 + 12);
                      return (
                        <g transform={`translate(${midX}, ${midY})`}>
                          <rect
                            x={-badgeW / 2}
                            y={-9}
                            width={badgeW}
                            height={18}
                            rx={9}
                            fill="var(--surface)"
                            stroke={style.stroke}
                            strokeWidth={1.25}
                          />
                          <text
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={10}
                            fontWeight={700}
                            fill={style.stroke}
                          >
                            {edge.count}
                          </text>
                        </g>
                      );
                    })()}
                  </g>
                );
              });

              return (
                <g opacity={edgeTransitionOpacity}>
                  {baseLayer}
                  {overlayEdges.length > 0 && (
                    <g style={{ pointerEvents: "none" }}>
                      {overlayEdges.map(({ edge, isEdgeSelected, isEdgeHovered, style, d, midX, midY, showCountBadge, showInspectPill }) => (
                        <g key={`overlay-${edge.id}`}>
                          <path
                            d={d}
                            fill="none"
                            stroke={style.hoverStroke}
                            strokeWidth={isEdgeSelected ? 9 : 8}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            opacity={isEdgeSelected ? 0.24 : 0.18}
                          />
                          <path
                            d={d}
                            fill="none"
                            stroke={style.hoverStroke}
                            strokeWidth={isEdgeSelected ? 3.4 : isEdgeHovered ? 3 : 2.4}
                            strokeDasharray={style.dash}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            opacity={1}
                            markerEnd={style.hoverMarker}
                          />
                          {showInspectPill ? (() => {
                            const label = (edge.count ?? 1) > 1 ? `${edge.count} · Inspect` : "Inspect";
                            const pillW = Math.max(58, label.length * 6.5 + 16);
                            return (
                              <g transform={`translate(${midX}, ${midY})`}>
                                <rect
                                  x={-pillW / 2}
                                  y={-10}
                                  width={pillW}
                                  height={20}
                                  rx={10}
                                  fill={style.hoverStroke}
                                  stroke="var(--surface)"
                                  strokeWidth={1.5}
                                />
                                <text
                                  textAnchor="middle"
                                  dominantBaseline="central"
                                  fontSize={10}
                                  fontWeight={700}
                                  fill="#ffffff"
                                >
                                  {label}
                                </text>
                              </g>
                            );
                          })() : showCountBadge && (() => {
                            const countStr = String(edge.count);
                            const badgeW = Math.max(28, countStr.length * 7 + 12);
                            return (
                              <g transform={`translate(${midX}, ${midY})`}>
                                <rect
                                  x={-badgeW / 2}
                                  y={-9}
                                  width={badgeW}
                                  height={18}
                                  rx={9}
                                  fill={isEdgeSelected ? style.hoverStroke : "var(--surface)"}
                                  stroke={style.hoverStroke}
                                  strokeWidth={isEdgeSelected ? 2 : 1.25}
                                />
                                <text
                                  textAnchor="middle"
                                  dominantBaseline="central"
                                  fontSize={10}
                                  fontWeight={700}
                                  fill={isEdgeSelected ? "#ffffff" : style.hoverStroke}
                                >
                                  {edge.count}
                                </text>
                              </g>
                            );
                          })()}
                        </g>
                      ))}
                    </g>
                  )}
                </g>
              );
            })()}

            {/* Leaf Node Cards */}
            {leafNodes.map((n) => {
                const egoDimmed = egoSet !== null && !egoSet.has(n.id);
                const hoverDimmed = hoverSpotlightSet !== null && !hoverSpotlightSet.has(n.id);
                const searchDimmed = searchMatchIds !== null && !searchMatchIds.has(n.id);
                const isSearchMatch = searchMatchIds !== null && searchMatchIds.has(n.id);
                const dimmed = egoDimmed || hoverDimmed || searchDimmed;
                const hasSelectedDocked = Boolean(n.meta.docked?.some((d) => d.id === selectedId));
                const isEntering = enteringNodeIds.has(n.id);
                const isRecentToggle = recentToggledId === n.id;
                const classes = [
                  "node-card",
                  isCompactLod ? "lod-compact" : "",
                  selectedId === n.id || hasSelectedDocked ? "selected" : "",
                  isRecentToggle ? "just-toggled" : "",
                  isSearchMatch ? "search-match" : "",
                  dimmed ? "dimmed" : "",
                  n.meta.kind === "domain" ? "kind-domain" : "",
                  n.meta.kind === "external" ? "kind-external" : "",
                  n.meta.kind === "unit" ? "kind-unit" : "",
                  n.meta.kind === "system" && n.meta.mapped === false ? "kind-stub" : "",
                  n.meta.kind === "store" || n.meta.kind === "unassigned" ? "kind-store" : "",
                  n.meta.kind === "topic" ? "kind-topic" : "",
                  n.meta.diffKind ? `diff-${n.meta.diffKind}` : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                return (
                  <foreignObject
                    key={n.id}
                    x={n.x}
                    y={n.y}
                    width={n.width}
                    height={n.height}
                    style={isEntering ? { opacity: enteringNodeOpacity } : undefined}
                  >
                    <div
                      className={classes}
                      data-node-id={n.id}
                      onClick={() => selectOrToggle(n.id)}
                      onDoubleClick={() => {
                        if (n.meta.isDomain) {
                          toggleDomain(n.id);
                        } else if (n.meta.isUnit) {
                          toggleUnit(n.id);
                        } else if (n.meta.kind === "system" && n.meta.expandable) {
                          handleToggleExpand(n.id);
                        } else {
                          onOpenFullView?.(n.id);
                        }
                      }}
                      title={
                        n.meta.isDomain
                          ? "Click to select & highlight relationships · Double-click to expand domain"
                          : n.meta.isUnit
                            ? "Click to select & highlight relationships · Double-click to expand service group"
                            : n.meta.kind === "system" && n.meta.expandable
                              ? "Click to select & highlight relationships · Double-click to expand system"
                              : "Click to select & highlight relationships · Double-click for full view"
                      }
                    >
                      <div>
                        <div className="node-header">
                          <span className="node-kind">
                            <NodeIcon kind={n.meta.kind} /> {n.meta.kind === "unit" ? "service group" : n.meta.kind}
                          </span>
                          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                            {n.meta.badge && (
                              <span className={`badge ${n.meta.mapped === false || n.meta.kind === "unassigned" ? "amber" : ""}`}>
                                {n.meta.badge}
                              </span>
                            )}
                            {isCompactLod && n.meta.expandable && (
                              <button
                                type="button"
                                className="expand-btn"
                                style={{ padding: "2px 5px" }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (n.meta.isDomain) toggleDomain(n.id);
                                  else if (n.meta.isUnit) toggleUnit(n.id);
                                  else handleToggleExpand(n.id);
                                }}
                                title="Expand"
                              >
                                <ChevronRight size={11} />
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="node-title">{n.meta.title}</div>
                        {n.meta.subtitle && <div className="node-sub">{n.meta.subtitle}</div>}
                      </div>
                      {n.meta.docked && n.meta.docked.length > 0 && (
                        <div className="node-dock" data-no-pan>
                          {n.meta.docked.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              className={`dock-pill kind-${item.kind} ${selectedId === item.id ? "selected" : ""}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                selectOrToggle(item.id);
                              }}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                onOpenFullView?.(item.id);
                              }}
                              title={`${item.title} (${item.subtitle}) — Click to select · Double-click for full view`}
                            >
                              {item.kind === "store" ? (
                                <Database size={10} style={{ flexShrink: 0 }} />
                              ) : item.kind === "topic" ? (
                                <MessageSquare size={10} style={{ flexShrink: 0 }} />
                              ) : (
                                <Box size={10} style={{ flexShrink: 0 }} />
                              )}
                              <span className="dock-pill-title">{item.title}</span>
                              {item.badge && <span className="dock-pill-badge">{item.badge}</span>}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="node-footer">
                        <span>{n.meta.countText ?? n.id}</span>
                        {n.meta.expandable && (
                          <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                            {n.meta.kind === "system" && (
                              <button
                                className="expand-btn focus-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFocusedSystemId(n.id);
                                }}
                                title="Focus only this system and its direct neighbors"
                              >
                                Focus
                              </button>
                            )}
                            <button
                              className="expand-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (n.meta.isDomain) toggleDomain(n.id);
                                else if (n.meta.isUnit) toggleUnit(n.id);
                                else handleToggleExpand(n.id);
                              }}
                            >
                              Expand
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </foreignObject>
                );
              })}
          </>
      }
    </InteractiveViewport>
  );
}
