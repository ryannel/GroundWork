import { getSharedElk } from "../utils/elkWorker";
import {
  ArrowLeftRight,
  Box,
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
  Smartphone,
  Split,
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
import { computeFocusScope } from "../utils/mapFocus";
import { computeMapSpotlight, edgeSelectionId } from "../utils/mapSpotlight";
import {
  buildVisibleEdges,
  type ConnectionMode,
  type EdgeLayer,
} from "../utils/mapEdges";
import { placeEdgeLabel, roundedCornerRadius, type LabelObstacle } from "../utils/mapEdgeLabels";
import { getStoreTables } from "../utils/spaceLookup";
import { buildRichEndpoints } from "./shared/ApiReferenceView";
import { InteractiveViewport, type ContentBounds, type MinimapItem, type ViewportFocusTarget } from "./shared/InteractiveViewport";

/** Convert an orthogonal ELK polyline into a smooth rounded-corner SVG path. */
function roundedPolylinePath(points: readonly { x: number; y: number }[]): string {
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
    const r = roundedCornerRadius(len1, len2);
    if (r === 0) {
      parts.push(`L ${curr.x} ${curr.y}`);
      continue;
    }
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
  readonly externalBoundary?: "third_party" | "internal_unmapped" | "unclassified";
  readonly badge?: string;
  readonly countText?: string;
  readonly expandable?: boolean;
  readonly expanded?: boolean;
  readonly focusable?: boolean;
  readonly isUnit?: boolean;
  readonly isDomain?: boolean;
  readonly isOtherOrg?: boolean;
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

function containerHeaderHeight(n: PositionedNode): number {
  if (n.meta.isDomain) return (n.meta.domainDepth ?? 0) > 0 ? 36 : 40;
  return n.meta.isUnit && n.meta.docked?.length ? 64 : 46;
}

interface PositionedLabel extends LabelObstacle {
  readonly text: string;
}

function EdgePill({ label, fill, stroke, strokeWidth, textColor, dotColors }: {
  label: PositionedLabel;
  fill: string;
  stroke: string;
  strokeWidth: number;
  textColor: string;
  dotColors?: readonly string[];
}) {
  const { x, y, width, height, text } = label;
  const dots = dotColors && dotColors.length > 0 ? dotColors.slice(0, 4) : [];
  const dotsWidth = dots.length > 0 ? dots.length * 7 + 4 : 0;
  const textOffsetX = dots.length > 0 ? dotsWidth / 2 : 0;
  const dotsStartX = -width / 2 + 8;

  return (
    <g transform={`translate(${x}, ${y})`}>
      <rect x={-width / 2} y={-height / 2} width={width} height={height} rx={height / 2}
        fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
      {dots.map((color, i) => (
        <circle
          key={`${color}-${i}`}
          cx={dotsStartX + i * 7}
          cy={0}
          r={2.5}
          fill={color}
        />
      ))}
      <text x={textOffsetX} textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={700} fill={textColor}>
        {text}
      </text>
    </g>
  );
}

interface PositionedEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly label?: string;
  readonly count?: number;
  readonly pairKey: string;
  readonly isBundle: boolean;
  readonly bidirectional: boolean;
  readonly kinds: readonly string[];
  readonly subEdgeCount: number;
  readonly canExpand: boolean;
  readonly canCollapse: boolean;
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
  onExpandAll?: (systemIds?: readonly string[]) => void;
  onCollapseAll?: () => void;
  expandedEdgePairs?: ReadonlySet<string>;
  onToggleExpandEdgePair?: (pairKey: string) => void;
  onSetExpandedEdgePairs?: (pairs: ReadonlySet<string>) => void;
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">;
  toolbarExtra?: React.ReactNode;
  fullscreenSide?: React.ReactNode;
}

function plural(n: number, singular: string, pluralWord = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

function edgeColor(kind: string, kinds?: readonly string[]): {
  stroke: string;
  hoverStroke: string;
  dash?: string;
  marker: string;
  hoverMarker: string;
} {
  const effectiveKind = kind === "bundle" && kinds && kinds.length === 1 ? kinds[0]! : kind;
  switch (effectiveKind) {
    case "bundle":
      return { stroke: "#64748b", hoverStroke: "#4f46e5", marker: "url(#arrow-bundle)", hoverMarker: "url(#arrow-bundle-hover)" };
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

function uniqueKindDotColors(kinds: readonly string[]): string[] {
  const colors: string[] = [];
  const seen = new Set<string>();
  for (const k of kinds) {
    const c = edgeColor(k).stroke;
    if (!seen.has(c)) {
      seen.add(c);
      colors.push(c);
    }
  }
  return colors;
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
  expandedEdgePairs: controlledExpandedEdgePairs,
  onToggleExpandEdgePair,
  onSetExpandedEdgePairs,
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
  // Infrastructure externals (feature flags, token/auth providers, observability, cloud plumbing) are hidden by default.
  // Business-logic externals (banks, tax providers, PSPs, transport, CMS, etc.) are shown by default.
  const [showInfraExternals, setShowInfraExternals] = useState<boolean>(false);
  const [showBusinessExternals, setShowBusinessExternals] = useState<boolean>(true);
  const [showInternalEdges, setShowInternalEdges] = useState<boolean>(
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
      if (onSetExpandedEdgePairs) {
        onSetExpandedEdgePairs(updater(expandedEdgePairs));
      } else {
        setLocalExpandedEdgePairs(updater);
      }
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
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [isCompactLod, setIsCompactLod] = useState(false);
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
    if (scopeMenuOpen) {
      setScopeQuery("");
      setScopeActiveIdx(0);
      const t = window.setTimeout(() => {
        scopeInputRef.current?.focus();
        const cur = scopeListRef.current?.querySelector(".canvas-scope-row.current") as HTMLElement | null;
        cur?.scrollIntoView({ block: "center" });
      }, 10);
      return () => window.clearTimeout(t);
    }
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
        setDisplayMenuOpen(false);
        setLegendMenuOpen(false);
        setScopeMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [displayMenuOpen, legendMenuOpen, scopeMenuOpen]);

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

  const focusScope = useMemo(
    () => computeFocusScope(focusedSystemId, domains, systems, edges, { hideLibraries }),
    [focusedSystemId, domains, systems, edges, hideLibraries],
  );

  // Reset focusedSystemId if workspace changes and no longer contains the focused domain/system/unit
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

  // Auto-fit viewport on workspace switch (system ID set changes) or entering/exiting Focus mode,
  // but preserve pan & zoom when expanding/collapsing individual systems (which refreshes `systems` with loaded children).
  const systemSetKey = useMemo(() => systems.map((s) => s.id).join("|"), [systems]);
  useEffect(() => {
    needsAutoFitRef.current = true;
  }, [systemSetKey, focusedSystemId]);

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

  // When user chooses "Full" detail level, expand all service groups as soon as system components finish loading
  useEffect(() => {
    if (!pendingExpandAllUnitsRef.current) return;
    const loadedUnitIds: string[] = [];
    let anyPending = false;
    for (const s of systems) {
      if (!expandedSystems.has(s.id) && focusedSystemId !== s.id) continue;
      if (s.components.length === 0 && systemChildCount(s) > 0) {
        anyPending = true;
        continue;
      }
      if (s.components.length > 0) {
        const g = computeSystemGrouping(s, edges, { hideLibraries });
        for (const u of g.units) loadedUnitIds.push(u.id);
      }
    }
    if (loadedUnitIds.length > 0) {
      setExpandedUnits((prev) => {
        if (loadedUnitIds.every((id) => prev.has(id))) return prev;
        return new Set([...prev, ...loadedUnitIds]);
      });
    }
    if (!anyPending) {
      pendingExpandAllUnitsRef.current = false;
    }
  }, [systems, expandedSystems, focusedSystemId, edges, hideLibraries]);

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

  // Helper: check whether a domain (or any ancestor) is marked as a sister/other-org domain
  const isOtherOrgDomain = useCallback(
    (domId: string): boolean => {
      const domById = new Map((domains ?? []).map((d) => [d.id, d]));
      for (const anc of getDomainAncestors(domId)) {
        if (domById.get(anc)?.org_scope === "other_org") return true;
      }
      return false;
    },
    [domains, getDomainAncestors],
  );

  // Single-system third-party externals belong inside their owning system (e.g. banks under Finance, tax providers under Tax).
  // Multi-system third-party externals whose callers all live within one domain (or sub-domain) belong inside that lowest common ancestor domain (e.g. Google Places under Learn, Shop & Retail).
  // Truly cross-domain externals stay at the top-level external layer.
  const exclusiveExternals = useMemo(() => {
    const entityToSys = new Map<string, string>();
    const sysDomainById = new Map<string, string>();
    for (const sys of systems) {
      entityToSys.set(sys.id, sys.id);
      if (sys.system.domain) sysDomainById.set(sys.id, sys.system.domain);
      for (const c of sys.components) entityToSys.set(c.id, sys.id);
      for (const s of sys.stores) entityToSys.set(s.id, sys.id);
      for (const t of sys.topics) entityToSys.set(t.id, sys.id);
    }
    const callersByExt = new Map<string, Set<string>>();
    for (const e of edges) {
      if (e.to.startsWith("external:")) {
        const sysId = entityToSys.get(e.from);
        if (sysId) {
          let set = callersByExt.get(e.to);
          if (!set) {
            set = new Set();
            callersByExt.set(e.to, set);
          }
          set.add(sysId);
        }
      }
      if (e.from.startsWith("external:")) {
        const sysId = entityToSys.get(e.to);
        if (sysId) {
          let set = callersByExt.get(e.from);
          if (!set) {
            set = new Set();
            callersByExt.set(e.from, set);
          }
          set.add(sysId);
        }
      }
    }
    const ownerByExternal = new Map<string, string>();
    const bySystem = new Map<string, MapExternal[]>();
    const ownerDomainByExternal = new Map<string, string>();
    const byDomain = new Map<string, MapExternal[]>();
    for (const ext of externals) {
      if (ext.external.boundary !== "third_party") continue;
      const callers = callersByExt.get(ext.id);
      if (!callers || callers.size === 0) continue;
      if (callers.size === 1) {
        const [ownerSysId] = callers;
        if (ownerSysId) {
          ownerByExternal.set(ext.id, ownerSysId);
          let list = bySystem.get(ownerSysId);
          if (!list) {
            list = [];
            bySystem.set(ownerSysId, list);
          }
          list.push(ext);
        }
      } else {
        const callerList = [...callers];
        const chains: string[][] = [];
        let allHaveExplicitDomain = true;
        for (const sysId of callerList) {
          const domId = sysDomainById.get(sysId);
          if (!domId || domId === "domain:general") {
            allHaveExplicitDomain = false;
            break;
          }
          chains.push([...getDomainAncestors(domId)].reverse());
        }
        if (allHaveExplicitDomain && chains.length > 0) {
          let lca: string | null = null;
          for (let i = 0; ; i++) {
            const candidate = chains[0]![i];
            if (!candidate || !chains.every((c) => c[i] === candidate)) break;
            lca = candidate;
          }
          if (lca) {
            ownerDomainByExternal.set(ext.id, lca);
            let list = byDomain.get(lca);
            if (!list) {
              list = [];
              byDomain.set(lca, list);
            }
            list.push(ext);
          }
        }
      }
    }
    return { ownerByExternal, bySystem, ownerDomainByExternal, byDomain };
  }, [systems, externals, edges, getDomainAncestors]);

  const visibleModel = useMemo(() => {
    const metaById = new Map<string, GraphNodeMeta>();
    const compToVisible = new Map<string, string>();
    const dockedOwnerById = new Map<string, string>();
    const elkChildren: Array<Record<string, unknown>> = [];
    let hiddenSupportCount = 0;

    const isDomainFocus = focusScope?.kind === "domain";
    const isSystemFocus = focusScope?.kind === "system";
    const isUnitFocus = focusScope?.kind === "unit";

    const scopedSystems = focusScope
      ? systems.filter((s) => focusScope.visibleSystemIds.has(s.id))
      : systems;

    const domainContainerSystems = isDomainFocus
      ? scopedSystems.filter((s) => focusScope.ownedSystemIds.has(s.id))
      : scopedSystems;

    const hasExplicitDomain = domainContainerSystems.some((s) => Boolean(s.system.domain));
    const distinctDirectDomains = new Set(domainContainerSystems.map((s) => s.system.domain ?? "domain:general"));
    const activeDomainIds = new Set<string>();
    if (isDomainFocus) {
      activeDomainIds.add(focusScope.id);
      for (const domId of distinctDirectDomains) {
        for (const anc of getDomainAncestors(domId)) {
          if (focusScope.focusedDomainIds.has(anc)) activeDomainIds.add(anc);
        }
      }
      // Also include declared sub-domains under the focused domain even if empty
      for (const d of domains ?? []) {
        if (focusScope.focusedDomainIds.has(d.id) && d.parent && focusScope.focusedDomainIds.has(d.parent)) {
          activeDomainIds.add(d.id);
        }
      }
    } else if (!focusScope) {
      for (const domId of distinctDirectDomains) {
        for (const anc of getDomainAncestors(domId)) activeDomainIds.add(anc);
      }
    }
    const useDomainContainers = isDomainFocus || (!focusScope && (activeDomainIds.size > 1 || (activeDomainIds.size === 1 && hasExplicitDomain)));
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
        if (parent && activeDomainIds.has(parent) && (!isDomainFocus || domId !== focusScope.id)) {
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
      for (const sys of domainContainerSystems) {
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
      // Walk outermost -> innermost so the highest collapsed ancestor captures all descendants.
      // When focusing a domain, never collapse the focused domain itself (or anything above it).
      for (let i = chain.length - 1; i >= 0; i--) {
        const anc = chain[i]!;
        if (isDomainFocus && !activeDomainIds.has(anc)) continue;
        if (isDomainFocus && anc === focusScope.id) continue;
        if (!expandedDomains.has(anc)) return anc;
      }
      return null;
    };

    const isExtVisible = (ext: MapExternal) => {
      if (ext.external.boundary !== "third_party") return showInternalEdges;
      return ext.external.role === "infrastructure" ? showInfraExternals : showBusinessExternals;
    };

    for (const sys of scopedSystems) {
      const isOwnedInDomainFocus = isDomainFocus && focusScope.ownedSystemIds.has(sys.id);
      const isNeighborInFocus = Boolean(focusScope && !focusScope.ownedSystemIds.has(sys.id));
      const domId = sys.system.domain ?? "domain:general";

      const sysExclusiveExts = (exclusiveExternals.bySystem.get(sys.id) ?? []).filter(isExtVisible);

      // In domain focus, keep neighbor domains collapsed instead of exploding them into individual systems
      if (isDomainFocus && isNeighborInFocus) {
        const rolledNeighborDom = focusScope.neighborDomainBySystem?.get(sys.id);
        if (rolledNeighborDom) {
          compToVisible.set(sys.id, rolledNeighborDom);
          for (const c of sys.components) compToVisible.set(c.id, rolledNeighborDom);
          for (const s of sys.stores) compToVisible.set(s.id, rolledNeighborDom);
          for (const t of sys.topics) compToVisible.set(t.id, rolledNeighborDom);
          for (const ex of sysExclusiveExts) compToVisible.set(ex.id, rolledNeighborDom);
          continue;
        }
      }

      const inDomainContainer = useDomainContainers && (!isDomainFocus || isOwnedInDomainFocus);
      const collapsedDomId = inDomainContainer ? collapsedAncestorOf(domId) : null;
      if (collapsedDomId) {
        // Domain (or an ancestor cluster domain) is collapsed: roll all systems & their internals up to it
        compToVisible.set(sys.id, collapsedDomId);
        for (const c of sys.components) compToVisible.set(c.id, collapsedDomId);
        for (const s of sys.stores) compToVisible.set(s.id, collapsedDomId);
        for (const t of sys.topics) compToVisible.set(t.id, collapsedDomId);
        for (const ex of sysExclusiveExts) compToVisible.set(ex.id, collapsedDomId);
        continue;
      }

      const { components: componentCount, stores: storeCount, topics: topicCount } = systemCounts(sys);
      const hasChildren = componentCount + storeCount + topicCount + sysExclusiveExts.length > 0;
      const hasLoadedChildren = sys.components.length + sys.stores.length + sys.topics.length + sysExclusiveExts.length > 0;
      const isFocusedUnitOwner = isUnitFocus && focusScope.unitOwnerSystemId === sys.id;
      const isExpanded =
        hasLoadedChildren &&
        (isFocusedUnitOwner ||
          (isSystemFocus && focusScope.id === sys.id) ||
          ((!focusScope || isOwnedInDomainFocus) && expandedSystems.has(sys.id)));
      const dataCount = storeCount + topicCount;
      const sysDiff = diffByEntity?.get(sys.id);
      const otherOrgSys = isOtherOrgDomain(domId);

      metaById.set(sys.id, {
        id: sys.id,
        kind: "system",
        title: sys.system.name,
        subtitle: sys.system.purpose,
        mapped: sys.system.mapped,
        badge: sys.system.mapped ? sys.system.domain?.replace(/^domain:/, "") : "unscanned",
        countText: sys.system.mapped
          ? `${plural(componentCount, "component")}${dataCount > 0 ? ` · ${dataCount} data` : ""}${sysExclusiveExts.length > 0 ? ` · ${sysExclusiveExts.length} ext` : ""}`
          : otherOrgSys
            ? "unscanned · other org"
            : "unscanned · org system",
        expandable: hasChildren && !isNeighborInFocus && !isFocusedUnitOwner,
        expanded: isExpanded,
        focusable: hasChildren || isNeighborInFocus,
        diffKind: sysDiff,
      });

      if (!isExpanded) {
        compToVisible.set(sys.id, sys.id);
        for (const c of sys.components) compToVisible.set(c.id, sys.id);
        for (const s of sys.stores) compToVisible.set(s.id, sys.id);
        for (const t of sys.topics) compToVisible.set(t.id, sys.id);
        for (const ex of sysExclusiveExts) compToVisible.set(ex.id, sys.id);
        const sysNode = {
          id: sys.id,
          width: 252,
          height: 118,
          layoutOptions: useDomainContainers ? undefined : { "elk.partitioning.partition": focusScope ? "1" : "0" },
        };
        if (inDomainContainer) {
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

        const unitFilter = isFocusedUnitOwner ? focusScope.unitVisibleInternalIds : undefined;
        const grouping = (compactInfra || isFocusedUnitOwner) ? computeSystemGrouping(sys, edges, { hideLibraries }) : null;
        const compById = new Map(sys.components.map((c) => [c.id, c]));

        if (grouping) {
          // 1. Conceptual service units (explicit `group` or deterministic listener+DB+reader)
          for (const unit of grouping.units) {
            if (unitFilter && !unitFilter.has(unit.id)) continue;
            const isThisUnitFocused = isFocusedUnitOwner && focusScope.id === unit.id;
            const isNeighborUnit = Boolean(unitFilter && !isThisUnitFocused);
            const isUnitExpanded = isThisUnitFocused || (!isNeighborUnit && expandedUnits.has(unit.id));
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
                expandable: !isNeighborUnit,
                expanded: false,
                focusable: true,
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
                expandable: !isThisUnitFocused,
                expanded: true,
                focusable: true,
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
            if (unitFilter && !unitFilter.has(c.id)) continue;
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
          if (unitFilter && !unitFilter.has(s.id)) continue;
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
          if (unitFilter && !unitFilter.has(t.id)) continue;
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

        // Nest single-system third-party externals inside their owning system (e.g. banks under Finance, tax providers under Tax)
        for (const ex of sysExclusiveExts) {
          if (unitFilter && !focusScope?.visibleExternalIds.has(ex.id)) continue;
          compToVisible.set(ex.id, ex.id);
          metaById.set(ex.id, {
            id: ex.id,
            kind: "external",
            externalBoundary: "third_party",
            title: ex.external.name,
            subtitle: ex.external.summary,
            badge: ex.external.vendor || "3rd party",
          });
          innerChildren.push({
            id: ex.id,
            width: 220,
            height: 104,
            layoutOptions: { "elk.partitioning.partition": "4" },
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
            // Omit elk.layered.considerModelOrder.strategy on nested compound containers:
            // ELKjs crashes with INCLUDE_CHILDREN when a cross-hierarchy edge crosses a child container with model-order enabled.
            "elk.nodeSize.constraints": "MINIMUM_SIZE",
            "elk.nodeSize.minimum": "(320,160)",
          },
          children: innerChildren,
        };
        if (inDomainContainer) {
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

      const descDomainExtsCache = new Map<string, MapExternal[]>();
      const getDescendantDomainExts = (domId: string): MapExternal[] => {
        const cached = descDomainExtsCache.get(domId);
        if (cached) return cached;
        const result: MapExternal[] = [
          ...(exclusiveExternals.byDomain.get(domId) ?? []).filter(isExtVisible),
        ];
        for (const childDomId of childDomainsByParent.get(domId) ?? []) {
          result.push(...getDescendantDomainExts(childDomId));
        }
        descDomainExtsCache.set(domId, result);
        return result;
      };

      const buildDomainNode = (domId: string, depth: number): Record<string, unknown> => {
        const childDomIds = childDomainsByParent.get(domId) ?? [];
        const directSysNodes = domainChildrenMap.get(domId) ?? [];
        const descSystems = getDescendantSystems(domId);
        const domExclusiveExts = (exclusiveExternals.byDomain.get(domId) ?? []).filter(
          (ex) => isExtVisible(ex) && (!isDomainFocus || focusScope.visibleExternalIds.has(ex.id)),
        );
        const isDomFocused = isDomainFocus && domId === focusScope.id;
        const isDomExpanded = isDomFocused || !canCollapseDomains || expandedDomains.has(domId);

        if (!isDomExpanded) {
          compToVisible.set(domId, domId);
          for (const childDomId of childDomIds) compToVisible.set(childDomId, domId);
          for (const ex of getDescendantDomainExts(domId)) compToVisible.set(ex.id, domId);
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

          const otherOrg = isOtherOrgDomain(domId);
          metaById.set(domId, {
            id: domId,
            kind: "domain",
            title: getDomainLabel(domId),
            subtitle: `${previewNames.join(" · ")}${more}`,
            countText: countParts.join(" · "),
            badge: otherOrg
              ? depth > 0
                ? "other org · sub-domain"
                : "other org"
              : depth === 0 && childDomIds.length > 0
                ? "domain"
                : depth > 0
                  ? "sub-domain"
                  : undefined,
            expandable: true,
            expanded: false,
            focusable: true,
            isDomain: true,
            isOtherOrg: otherOrg,
            domainDepth: depth,
          });
          return {
            id: domId,
            width: depth === 0 && childDomIds.length > 0 ? 292 : 268,
            height: 126,
          };
        }

        compToVisible.set(domId, domId);
        const domExtNodes: Array<Record<string, unknown>> = [];
        for (const ex of domExclusiveExts) {
          compToVisible.set(ex.id, ex.id);
          metaById.set(ex.id, {
            id: ex.id,
            kind: "external",
            externalBoundary: "third_party",
            title: ex.external.name,
            subtitle: ex.external.summary,
            badge: ex.external.vendor || "3rd party",
          });
          domExtNodes.push({
            id: ex.id,
            width: 220,
            height: 104,
          });
        }
        const nestedChildren: Array<Record<string, unknown>> = [
          ...childDomIds.map((cid) => buildDomainNode(cid, depth + 1)),
          ...directSysNodes,
          ...domExtNodes,
        ];
        const subParts: string[] = [];
        if (childDomIds.length > 0) subParts.push(plural(childDomIds.length, "sub-domain"));
        subParts.push(plural(descSystems.length, "system"));

        const otherOrg = isOtherOrgDomain(domId);
        metaById.set(domId, {
          id: domId,
          kind: "domain",
          title: getDomainLabel(domId),
          subtitle: subParts.join(" · "),
          badge: otherOrg ? "other org" : undefined,
          expandable: canCollapseDomains && !isDomFocused,
          expanded: true,
          focusable: true,
          isDomain: true,
          isOtherOrg: otherOrg,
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
            // Omit elk.layered.considerModelOrder.strategy on nested compound containers (see expandedSysNode above).
          },
          children: nestedChildren,
        };
      };

      for (const rootDomId of rootDomainIds) {
        elkChildren.push(buildDomainNode(rootDomId, 0));
      }

      // In domain focus, render connected neighbor domains as collapsed domain cards
      if (isDomainFocus && focusScope.neighborDomainIds && focusScope.neighborDomainIds.size > 0) {
        const orderedNeighbors: string[] = [];
        const seenNbr = new Set<string>();
        for (const d of domains ?? []) {
          if (focusScope.neighborDomainIds.has(d.id) && !seenNbr.has(d.id)) {
            seenNbr.add(d.id);
            orderedNeighbors.push(d.id);
          }
        }
        for (const id of focusScope.neighborDomainIds) {
          if (!seenNbr.has(id)) {
            seenNbr.add(id);
            orderedNeighbors.push(id);
          }
        }

        for (const nbrDomId of orderedNeighbors) {
          compToVisible.set(nbrDomId, nbrDomId);
          for (const [extDomId, exts] of exclusiveExternals.byDomain.entries()) {
            if (getDomainAncestors(extDomId).includes(nbrDomId)) {
              for (const ex of exts) {
                if (isExtVisible(ex)) compToVisible.set(ex.id, nbrDomId);
              }
            }
          }
          const nbrChildDoms = (domains ?? []).filter((d) => d.parent === nbrDomId).map((d) => d.id);
          const nbrSystems = systems.filter((s) => {
            const chain = getDomainAncestors(s.system.domain ?? "domain:general");
            return chain.includes(nbrDomId);
          });
          const totalComps = nbrSystems.reduce((sum, s) => sum + systemCounts(s).components, 0);
          const previewItems = nbrChildDoms.length > 0
            ? nbrChildDoms.map((cid) => getDomainLabel(cid))
            : nbrSystems.map((s) => s.system.name);
          const previewNames = previewItems.slice(0, 3);
          const more = previewItems.length > 3 ? ` +${previewItems.length - 3}` : "";
          const countParts: string[] = [];
          if (nbrChildDoms.length > 0) countParts.push(plural(nbrChildDoms.length, "sub-domain"));
          countParts.push(plural(nbrSystems.length, "system"));
          if (totalComps > 0) countParts.push(plural(totalComps, "component"));
          const isSubDom = Boolean(getDomainParent(nbrDomId));
          const otherOrg = isOtherOrgDomain(nbrDomId);

          metaById.set(nbrDomId, {
            id: nbrDomId,
            kind: "domain",
            title: getDomainLabel(nbrDomId),
            subtitle: `${previewNames.join(" · ")}${more}`,
            countText: countParts.join(" · "),
            badge: otherOrg
              ? isSubDom
                ? "other org · sub-domain"
                : "other org"
              : isSubDom
                ? "sub-domain"
                : nbrChildDoms.length > 0
                  ? "domain"
                  : undefined,
            expandable: false,
            expanded: false,
            focusable: true,
            isDomain: true,
            isOtherOrg: otherOrg,
            domainDepth: isSubDom ? 1 : 0,
          });
          elkChildren.push({
            id: nbrDomId,
            width: !isSubDom && nbrChildDoms.length > 0 ? 292 : 268,
            height: 126,
          });
        }
      }
    }

    // Top-level externals: exclude single-system externals already nested inside or rolled into their owning system.
    // Infrastructure externals (feature flags, token providers, observability, cloud plumbing) are hidden unless showInfraExternals is on.
    const isExtAllowed = (ext: MapExternal) => {
      if (ext.external.boundary !== "third_party") return showInternalEdges;
      return ext.external.role === "infrastructure" ? showInfraExternals : showBusinessExternals;
    };
    const topLevelExternals = externals.filter((ext) => !compToVisible.has(ext.id));
    const visibleExternals = isDomainFocus
      ? topLevelExternals.filter((ext) => focusScope.visibleExternalIds.has(ext.id) && isExtAllowed(ext))
      : focusScope
        ? topLevelExternals.filter((ext) => focusScope.visibleExternalIds.has(ext.id) && isExtAllowed(ext))
        : topLevelExternals.filter(isExtAllowed);

    for (const ext of visibleExternals) {
      const boundary = ext.external.boundary ?? "unclassified";
      const badge =
        boundary === "third_party"
          ? ext.external.vendor || "3rd party"
          : boundary === "internal_unmapped"
            ? ext.external.access === "no_access"
              ? "no access"
              : ext.external.access === "out_of_scope"
                ? "out of scope"
                : "unscanned"
            : "unclassified";
      compToVisible.set(ext.id, ext.id);
      metaById.set(ext.id, {
        id: ext.id,
        kind: "external",
        externalBoundary: boundary,
        title: ext.external.name,
        subtitle: ext.external.summary,
        badge,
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

    const { visibleEdges, layerCounts, bundledPairCount, selectivelyExpandedPairCount } = buildVisibleEdges({
      edges,
      compToVisible,
      hiddenEdgeLayers,
      directDepsOnly,
      connectionMode,
      expandedEdgePairs,
    });

    const elkEdges = visibleEdges.map((e) => ({
      id: e.id,
      sources: [e.src],
      targets: [e.dst],
      kind: e.kind,
      label: e.label,
      count: e.count,
      pairKey: e.pairKey,
      isBundle: e.isBundle,
      bidirectional: e.bidirectional,
      kinds: e.kinds,
      subEdgeCount: e.subEdgeCount,
      canExpand: e.canExpand,
      canCollapse: e.canCollapse,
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

    return {
      metaById,
      compToVisible,
      dockedOwnerById,
      elkChildren,
      elkEdges,
      hiddenSupportCount,
      useDomainContainers,
      layerCounts,
      bundledPairCount,
      selectivelyExpandedPairCount,
    };
  }, [domains, systems, externals, unassignedStores, unassignedTopics, edges, expandedDomains, expandedSystems, expandedUnits, focusScope, showInfraExternals, showBusinessExternals, showInternalEdges, hideSupportModules, connectedEntityIds, compactInfra, hideLibraries, hiddenEdgeLayers, connectionMode, expandedEdgePairs, diffByEntity, spaceLikeForStores, componentCodeInfo, incomingCountByComp, directDepsOnly, getDomainAncestors, getDomainParent, getDomainLabel, exclusiveExternals, isOtherOrgDomain]);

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

    getSharedElk().layout(graph as never).then((laidOut) => {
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
            pairKey: em.pairKey,
            isBundle: em.isBundle,
            bidirectional: em.bidirectional,
            kinds: em.kinds,
            subEdgeCount: em.subEdgeCount,
            canExpand: em.canExpand,
            canCollapse: em.canCollapse,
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
      const awaitingSystemFetch =
        anchorReq?.mode === "expand" &&
        expandedSystems.has(anchorReq.id) &&
        (() => {
          const s = systems.find((sys) => sys.id === anchorReq.id);
          return Boolean(
            s &&
              systemChildCount(s) > 0 &&
              s.components.length === 0 &&
              s.stores.length === 0 &&
              s.topics.length === 0,
          );
        })();
      if (!awaitingSystemFetch) {
        pendingAnchorRef.current = null;
      }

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
      } else if (anchorReq && !awaitingSystemFetch) {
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
    }).catch((err) => {
      if (!cancelled) console.error("SystemMapCanvas ELK layout failed:", err);
    });

    return () => {
      cancelled = true;
    };
  }, [visibleModel]);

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
  const latestShowInfraExternalsRef = useRef(showInfraExternals);
  latestShowInfraExternalsRef.current = showInfraExternals;
  const latestShowBusinessExternalsRef = useRef(showBusinessExternals);
  latestShowBusinessExternalsRef.current = showBusinessExternals;
  const latestShowInternalEdgesRef = useRef(showInternalEdges);
  latestShowInternalEdgesRef.current = showInternalEdges;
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
      if (isChildOfSystem && latestHideSupportRef.current) {
        const comp = ownerSys.components.find((c) => c.id === selectedId);
        if (comp && comp.component.kind === "module") {
          needsReveal = true;
          setHideSupportModules(false);
        }
      }
    } else if (selectedId.startsWith("domain:")) {
      const parentAncestors = getDomainAncestors(selectedId).filter((d) => d !== selectedId);
      const toExpand = parentAncestors.filter((d) => !latestExpandedDomainsRef.current.has(d));
      if (toExpand.length > 0) {
        needsReveal = true;
        setExpandedDomains((curr) => new Set([...curr, ...toExpand]));
      }
    } else {
      const matchedExt = externals.find((e) => e.id === selectedId);
      if (matchedExt) {
        if (matchedExt.external.boundary === "third_party") {
          if (matchedExt.external.role === "infrastructure" && !latestShowInfraExternalsRef.current) {
            needsReveal = true;
            setShowInfraExternals(true);
          } else if (matchedExt.external.role !== "infrastructure" && !latestShowBusinessExternalsRef.current) {
            needsReveal = true;
            setShowBusinessExternals(true);
          }
        } else if (!latestShowInternalEdgesRef.current) {
          needsReveal = true;
          setShowInternalEdges(true);
        }
        const ownerSysId = exclusiveExternals.ownerByExternal.get(selectedId);
        if (ownerSysId) {
          const ownerSys = systems.find((s) => s.id === ownerSysId);
          if (ownerSys) {
            const ancestors = getDomainAncestors(ownerSys.system.domain ?? "domain:general");
            const missingDomains = ancestors.filter((d) => !latestExpandedDomainsRef.current.has(d));
            if (missingDomains.length > 0) {
              needsReveal = true;
              setExpandedDomains((curr) => new Set([...curr, ...missingDomains]));
            }
            if (!latestExpandedSystemsRef.current.has(ownerSysId) && onToggleExpand) {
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
  }, [selectedId, systems, externals, focusedSystemId, nextFocusSeq, onToggleExpand, triggerHighlight, getDomainAncestors]);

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

  // Compute labels against the settled layout, not on every animation, pan or hover frame.
  const preparedEdges = useMemo(() => {
    const nodeObstacles = nodes.map((node) => ({
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.isContainer ? containerHeaderHeight(node) : node.height,
    }));
    const countObstacles = [...nodeObstacles];
    return routedEdges.map((edge) => {
      const count = edge.count ?? 1;
      const dotColors = edge.isBundle && edge.kinds.length > 1 ? uniqueKindDotColors(edge.kinds) : undefined;
      const dotsExtraW = dotColors ? Math.min(4, dotColors.length) * 7 + 6 : 0;
      const countText = String(count);
      const countSize = { width: Math.max(28, countText.length * 7 + 12 + dotsExtraW), height: 18 };
      const countPoint = count > 1 || edge.isBundle ? placeEdgeLabel(edge.points, countSize, countObstacles) : undefined;
      const countLabel = countPoint && { ...countPoint, ...countSize, text: countText };
      if (countLabel) {
        countObstacles.push({
          x: countLabel.x - countLabel.width / 2,
          y: countLabel.y - countLabel.height / 2,
          width: countLabel.width,
          height: countLabel.height,
        });
      }

      // Hover spotlights a single edge, so its wider label only needs to avoid the nodes.
      const inspectText = edge.isBundle
        ? `${edge.kinds.length > 1 ? `${edge.kinds.length} types` : `${count}×`} · 2× expand`
        : count > 1
          ? `${count} · Inspect`
          : "Inspect";
      const inspectSize = { width: Math.max(62, inspectText.length * 6.3 + 16), height: 20 };
      const inspectPoint = placeEdgeLabel(edge.points, inspectSize, nodeObstacles);
      const inspectLabel = inspectPoint && { ...inspectPoint, ...inspectSize, text: inspectText };
      return {
        edge,
        edgeSelId: edgeSelectionId(edge),
        style: edgeColor(edge.kind, edge.kinds),
        dotColors,
        d: roundedPolylinePath(edge.points),
        countLabel,
        inspectLabel,
      };
    });
  }, [nodes, routedEdges]);

  const labelsReady = displayNodes === nodes;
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

  const focusedSubDomainIds = useMemo(() => {
    if (focusScope?.kind !== "domain") return [];
    return [...focusScope.focusedDomainIds].filter((id) => id !== focusScope.id);
  }, [focusScope]);

  const orderedDomainOptions = useMemo(() => {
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
    const flat: Array<{ id: string; label: string; depth: number }> = [];
    const visit = (id: string, depth: number) => {
      flat.push({ id, label: getDomainLabel(id), depth });
      for (const child of childrenByParent.get(id) ?? []) visit(child, depth + 1);
    };
    for (const r of roots) visit(r, 0);
    return flat;
  }, [allDomainIds, domains, systems, getDomainParent, getDomainLabel]);

  const focusTrail = useMemo(() => {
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

    // unit focus
    const ownerSys = systems.find((s) => s.id === focusScope.unitOwnerSystemId);
    if (ownerSys) {
      if (hasDomainCrumbs) {
        const ancestors = getDomainAncestors(ownerSys.system.domain ?? "domain:general").reverse();
        for (const anc of ancestors) parents.push({ id: anc, label: getDomainLabel(anc) });
      }
      parents.push({ id: ownerSys.id, label: ownerSys.system.name });
    }
    const unitTitle = visibleModel.metaById.get(focusScope.id)?.title ?? focusScope.id.split(":").at(-1) ?? focusScope.id;
    return { parents, current: unitTitle };
  }, [focusScope, orderedDomainOptions, systems, getDomainAncestors, getDomainLabel, visibleModel.metaById]);

  const hasCollapsibleDomains = !focusScope
    ? allDomainIds.length > 1
    : focusScope.kind === "domain" && focusedSubDomainIds.length > 0;
  const collapsibleDomainIds = !focusScope ? allDomainIds : focusedSubDomainIds;
  const allDomainsExpanded = !hasCollapsibleDomains || collapsibleDomainIds.every((id) => expandedDomains.has(id));
  const anyDomainExpanded = hasCollapsibleDomains && collapsibleDomainIds.some((id) => expandedDomains.has(id));
  const expandableSystemsCount = systems.filter(s => systemChildCount(s) > 0).length;
  const allExpanded = allDomainsExpanded && expandableSystemsCount > 0 && expandedSystems.size >= expandableSystemsCount;
  const anyExpandedNow = focusScope?.kind === "system" || focusScope?.kind === "unit" || expandedSystems.size > 0;
  const hasLibraries = systems.some((s) => s.components.some((c) => c.component.kind === "module"));
  const hasDependsEdges = edges.some((e) => e.kind === "depends");
  const hasUnresolvedEdges = edges.some((e) => e.kind === "unresolved_call");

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
      hint="Click any card or line to inspect · Double-click containers or bundled lines to expand · Two-finger pan · Pinch to zoom · Esc to deselect"
      breadcrumb={(() => {
        const canSwitchScope = systems.length > 1 || orderedDomainOptions.length > 0;
        const q = scopeQuery.trim().toLowerCase();
        const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];

        type ScopeRow = {
          id: string;
          kind: "domain" | "system" | "unit" | "component";
          label: string;
          depth: number;
          subtitle?: string;
          count?: number;
          kindTag?: string;
          hasChildren?: boolean;
          isExpanded?: boolean;
          ownerSystemId?: string;
        };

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
          getDomainAncestors(domId)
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

        const toggleDomainBranch = (domId: string) => {
          setScopeCollapsedIds((prev) => {
            const next = new Set(prev);
            if (next.has(domId)) next.delete(domId);
            else next.add(domId);
            return next;
          });
        };

        const toggleSystemBranch = (sysId: string) => {
          setScopeExpandedSystemIds((prev) => {
            const next = new Set(prev);
            if (next.has(sysId)) next.delete(sysId);
            else next.add(sysId);
            return next;
          });
        };

        const flatScopeItems: ScopeRow[] = [];

        if (!q) {
          const visitDomain = (domId: string, depth: number) => {
            const subDomains = childDomainsByParent.get(domId) ?? [];
            const domSystems = systemsByDomain.get(domId) ?? [];
            const hasChildren = subDomains.length > 0 || domSystems.length > 0;
            const isExpanded = !scopeCollapsedIds.has(domId);
            flatScopeItems.push({
              id: domId,
              kind: "domain",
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
              flatScopeItems.push({
                id: s.id,
                kind: "system",
                label: s.system.name,
                depth: depth + 1,
                count: systemCounts(s).components,
                hasChildren: hasLoadedChildren,
                isExpanded: sysExpanded,
              });
              if (sysExpanded) {
                const prefix = `${domainPathLabel(domId)} › ${s.system.name}`;
                flatScopeItems.push(...getSystemChildren(s, depth + 2, prefix));
              }
            }
          };

          for (const rootId of rootDomainIds) visitDomain(rootId, 0);
          for (const s of unassignedSystems) {
            const hasLoadedChildren = s.components.length > 0;
            const sysExpanded = hasLoadedChildren && isSystemExpandedInScope(s.id);
            flatScopeItems.push({
              id: s.id,
              kind: "system",
              label: s.system.name,
              depth: 0,
              count: systemCounts(s).components,
              hasChildren: hasLoadedChildren,
              isExpanded: sysExpanded,
            });
            if (sysExpanded) {
              flatScopeItems.push(...getSystemChildren(s, 1, s.system.name));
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
              flatScopeItems.push({
                id: d.id,
                kind: "domain",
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
              flatScopeItems.push({
                id: s.id,
                kind: "system",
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
                  flatScopeItems.push(child);
                }
              }
            }
          }
        }

        const safeActiveIdx = flatScopeItems.length > 0 ? Math.min(scopeActiveIdx, flatScopeItems.length - 1) : 0;

        const pickScope = (id: string | null) => {
          setFocusedSystemId(id);
          setScopeMenuOpen(false);
        };

        const pickRow = (row: ScopeRow) => {
          if (row.kind === "component") {
            if (row.ownerSystemId && focusedSystemId !== row.ownerSystemId) {
              setFocusedSystemId(row.ownerSystemId);
            }
            onSelect(row.id);
            setScopeMenuOpen(false);
            return;
          }
          pickScope(row.id);
        };

        return (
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
                        {!q && (
                          item.hasChildren ? (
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
                          )
                        )}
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
                              <LayoutGrid size={12} style={{ color: "var(--accent)", flexShrink: 0 }} />
                            )}
                            {item.kind === "system" && (
                              <Layers size={12} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
                            )}
                            {item.kind === "unit" && (
                              <Box size={12} style={{ color: "var(--accent)", flexShrink: 0 }} />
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
        );
      })()}
      toolbarExtra={
        <>
          {(() => {
            const rootDomainIds = orderedDomainOptions.filter((d) => d.depth === 0).map((d) => d.id);
            const subDomainIds = orderedDomainOptions.filter((d) => d.depth > 0).map((d) => d.id);
            const hasNestedSubDomains = !focusScope && subDomainIds.length > 0;
            const inScopeExpandableIds =
              focusScope?.kind === "domain"
                ? systems
                    .filter((s) => focusScope.ownedSystemIds.has(s.id) && systemChildCount(s) > 0)
                    .map((s) => s.id)
                : !focusScope
                  ? systems.filter((s) => systemChildCount(s) > 0).map((s) => s.id)
                  : [];

            const inScopeUnitIds: string[] = [];
            for (const s of systems) {
              const inScope =
                focusScope?.kind === "system"
                  ? s.id === focusScope.id
                  : focusScope?.kind === "domain"
                    ? focusScope.ownedSystemIds.has(s.id) && expandedSystems.has(s.id)
                    : !focusScope && expandedSystems.has(s.id);
              if (inScope && s.components.length > 0) {
                const g = computeSystemGrouping(s, edges, { hideLibraries });
                for (const u of g.units) inScopeUnitIds.push(u.id);
              }
            }

            const isSystemUnitControls = focusScope?.kind === "system" && inScopeUnitIds.length > 0;
            const showHierarchyControls =
              isSystemUnitControls ||
              ((!focusScope || focusScope.kind === "domain") &&
                (hasCollapsibleDomains || (inScopeExpandableIds.length > 0 && Boolean(onExpandAll || anyExpandedNow) && Boolean(onCollapseAll))));
            const scopedAllExternals = focusScope
              ? externals.filter((ext) => focusScope.visibleExternalIds.has(ext.id))
              : externals;
            const infraExternalCount = scopedAllExternals.filter(
              (e) => e.external.boundary === "third_party" && e.external.role === "infrastructure",
            ).length;
            const businessExternalCount = scopedAllExternals.filter(
              (e) => e.external.boundary === "third_party" && e.external.role !== "infrastructure",
            ).length;
            const internalEdgeCount = scopedAllExternals.filter((e) => e.external.boundary !== "third_party").length;
            const showDisplayControls = scopedAllExternals.length > 0 || anyExpandedNow;
            if (!showHierarchyControls && !showDisplayControls) return null;

            const defaultShowInternalEdges = externals.filter((e) => e.external.boundary !== "third_party").length <= 6;
            const nonDefaultCount =
              (infraExternalCount > 0 && showInfraExternals ? 1 : 0) +
              (businessExternalCount > 0 && !showBusinessExternals ? 1 : 0) +
              (internalEdgeCount > 0 && showInternalEdges !== defaultShowInternalEdges ? 1 : 0) +
              (anyExpandedNow && !hideSupportModules ? 1 : 0) +
              (anyExpandedNow && !compactInfra ? 1 : 0) +
              (anyExpandedNow && compactInfra && hasLibraries && !hideLibraries ? 1 : 0) +
              (anyExpandedNow && directDepsOnly ? 1 : 0);

            const allInScopeSystemsExpanded =
              inScopeExpandableIds.length > 0 && inScopeExpandableIds.every((id) => expandedSystems.has(id));
            const allInScopeUnitsExpanded =
              inScopeUnitIds.length > 0 && inScopeUnitIds.every((id) => expandedUnits.has(id));
            const onlyRootsExpanded =
              hasNestedSubDomains &&
              rootDomainIds.every((id) => expandedDomains.has(id)) &&
              subDomainIds.every((id) => !expandedDomains.has(id)) &&
              expandedSystems.size === 0;

            // Derive active hierarchy level for the segmented control
            const hierarchyLevel: "domains" | "subdomains" | "systems" | "full" =
              allInScopeSystemsExpanded
                ? "full"
                : !hasCollapsibleDomains
                  ? (expandedSystems.size > 0 ? "full" : "systems")
                  : allDomainsExpanded
                    ? "systems"
                    : onlyRootsExpanded
                      ? "subdomains"
                      : "domains";

            const setHierarchyLevel = (level: "domains" | "subdomains" | "systems" | "full") => {
              pendingAnchorRef.current = null;
              needsAutoFitRef.current = true;
              if (level === "domains") {
                pendingExpandAllUnitsRef.current = false;
                setExpandedUnits(new Set());
                if (focusScope?.kind === "domain") {
                  setExpandedDomains((prev) => {
                    const next = new Set(prev);
                    for (const id of collapsibleDomainIds) next.delete(id);
                    return next;
                  });
                } else {
                  setExpandedDomains(new Set());
                }
                onCollapseAll?.();
              } else if (level === "subdomains") {
                pendingExpandAllUnitsRef.current = false;
                setExpandedUnits(new Set());
                setExpandedDomains(new Set(rootDomainIds));
                onCollapseAll?.();
              } else if (level === "systems") {
                pendingExpandAllUnitsRef.current = false;
                setExpandedUnits(new Set());
                if (hasCollapsibleDomains) {
                  setExpandedDomains((prev) => new Set([...prev, ...collapsibleDomainIds]));
                }
                onCollapseAll?.();
              } else {
                pendingExpandAllUnitsRef.current = true;
                if (hasCollapsibleDomains) {
                  setExpandedDomains((prev) => new Set([...prev, ...collapsibleDomainIds]));
                }
                if (inScopeExpandableIds.length > 0) {
                  onExpandAll?.(inScopeExpandableIds);
                }
                if (inScopeUnitIds.length > 0) {
                  setExpandedUnits((prev) => new Set([...prev, ...inScopeUnitIds]));
                }
              }
            };

            const resetDisplayDefaults = () => {
              setShowInfraExternals(false);
              setShowBusinessExternals(true);
              setShowInternalEdges(defaultShowInternalEdges);
              setHideSupportModules(true);
              setCompactInfra(true);
              setHideLibraries(true);
              setDirectDepsOnly(false);
            };

            return (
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
                  title="Canvas view & detail controls"
                >
                  <SlidersHorizontal size={12} />
                  View
                  {nonDefaultCount > 0 && <span className="canvas-badge-count">{nonDefaultCount}</span>}
                  <ChevronDown size={11} />
                </button>
                {displayMenuOpen && (
                  <div className="gw-popover canvas-control-panel" role="menu" style={{ right: 0, left: "auto", width: 316 }}>
                    {showHierarchyControls && (
                      <div className="canvas-panel-section">
                        <div className="canvas-panel-heading">
                          <span>Detail Level</span>
                          {!isSystemUnitControls && (anyDomainExpanded || expandedSystems.size > 0) && (
                            <button
                              type="button"
                              className="canvas-panel-link"
                              onClick={() => setHierarchyLevel(hasCollapsibleDomains ? "domains" : "systems")}
                            >
                              Collapse all
                            </button>
                          )}
                        </div>
                        {isSystemUnitControls ? (
                          <div className="canvas-segmented" role="group" aria-label="System detail level">
                            <button
                              type="button"
                              className={`canvas-seg-btn ${!allInScopeUnitsExpanded ? "active" : ""}`}
                              onClick={() => {
                                pendingAnchorRef.current = null;
                                setExpandedUnits((prev) => {
                                  const next = new Set(prev);
                                  for (const id of inScopeUnitIds) next.delete(id);
                                  return next;
                                });
                              }}
                            >
                              Groups
                            </button>
                            <button
                              type="button"
                              className={`canvas-seg-btn ${allInScopeUnitsExpanded ? "active" : ""}`}
                              onClick={() => {
                                pendingAnchorRef.current = null;
                                setExpandedUnits((prev) => new Set([...prev, ...inScopeUnitIds]));
                              }}
                            >
                              Full
                            </button>
                          </div>
                        ) : (
                          <div className="canvas-segmented" role="group" aria-label="Hierarchy detail level">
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
                            {inScopeExpandableIds.length > 0 && onExpandAll && (
                              <button
                                type="button"
                                className={`canvas-seg-btn ${hierarchyLevel === "full" ? "active" : ""}`}
                                title={`Expand all ${inScopeExpandableIds.length} systems and service groups in view`}
                                onClick={() => setHierarchyLevel("full")}
                              >
                                Full
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {showDisplayControls && (
                      <div className="canvas-panel-section">
                        <div className="canvas-panel-heading">
                          <span>Canvas Elements</span>
                          {nonDefaultCount > 0 && (
                            <button type="button" className="canvas-panel-link" onClick={resetDisplayDefaults}>
                              <RotateCcw size={10} /> Reset
                            </button>
                          )}
                        </div>
                        <div className="canvas-switch-list">
                          {internalEdgeCount > 0 && (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={showInternalEdges}
                              className="canvas-switch-row"
                              onClick={() => setShowInternalEdges((v) => !v)}
                            >
                              <span className="canvas-switch-label">
                                <Boxes size={13} />
                                <span>Internal unscanned edges</span>
                                <span className="canvas-row-count">{internalEdgeCount}</span>
                              </span>
                              <span className={`canvas-switch ${showInternalEdges ? "on" : ""}`} aria-hidden="true" />
                            </button>
                          )}
                          {businessExternalCount > 0 && (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={showBusinessExternals}
                              className="canvas-switch-row"
                              onClick={() => setShowBusinessExternals((v) => !v)}
                            >
                              <span className="canvas-switch-label">
                                <Globe size={13} />
                                <span>External partners</span>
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
                              onClick={() => setShowInfraExternals((v) => !v)}
                            >
                              <span className="canvas-switch-label">
                                <Wrench size={13} />
                                <span>Infrastructure &amp; tooling</span>
                                <span className="canvas-row-count">{infraExternalCount}</span>
                              </span>
                              <span className={`canvas-switch ${showInfraExternals ? "on" : ""}`} aria-hidden="true" />
                            </button>
                          )}
                          {anyExpandedNow && (visibleModel.hiddenSupportCount > 0 || !hideSupportModules) && (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={!hideSupportModules}
                              className="canvas-switch-row"
                              onClick={() => setHideSupportModules((v) => !v)}
                            >
                              <span className="canvas-switch-label">
                                <FolderGit2 size={13} />
                                <span>Support modules</span>
                                {visibleModel.hiddenSupportCount > 0 && (
                                  <span className="canvas-row-count">{visibleModel.hiddenSupportCount}</span>
                                )}
                              </span>
                              <span className={`canvas-switch ${!hideSupportModules ? "on" : ""}`} aria-hidden="true" />
                            </button>
                          )}
                          {anyExpandedNow && (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={compactInfra}
                              className="canvas-switch-row"
                              onClick={() => setCompactInfra((v) => !v)}
                            >
                              <span className="canvas-switch-label">
                                <Package size={13} />
                                <span>Group captive infra</span>
                              </span>
                              <span className={`canvas-switch ${compactInfra ? "on" : ""}`} aria-hidden="true" />
                            </button>
                          )}
                          {anyExpandedNow && compactInfra && hasLibraries && (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={hideLibraries}
                              className="canvas-switch-row"
                              onClick={() => setHideLibraries((v) => !v)}
                            >
                              <span className="canvas-switch-label">
                                <Box size={13} />
                                <span>Dock shared libraries</span>
                              </span>
                              <span className={`canvas-switch ${hideLibraries ? "on" : ""}`} aria-hidden="true" />
                            </button>
                          )}
                          {anyExpandedNow && (hasDependsEdges || directDepsOnly) && (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={directDepsOnly}
                              className="canvas-switch-row"
                              onClick={() => setDirectDepsOnly((v) => !v)}
                            >
                              <span className="canvas-switch-label">
                                <Layers size={13} />
                                <span>Direct deps only</span>
                              </span>
                              <span className={`canvas-switch ${directDepsOnly ? "on" : ""}`} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>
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
          <marker id="arrow-bundle" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#64748b" />
          </marker>
          <marker id="arrow-bundle-hover" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#4f46e5" />
          </marker>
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
        <div ref={legendMenuRef} className="pill-group canvas-conn-dock" style={{ position: "relative" }} data-no-pan>
          <div className="canvas-segmented compact" role="group" aria-label="Connection grouping mode">
            <button
              type="button"
              className={`canvas-seg-btn ${connectionMode === "grouped" ? "active" : ""}`}
              onClick={() => setConnectionMode("grouped")}
              title="Group multi-type & bidirectional links into one line per pair"
            >
              <GitMerge size={11} /> Grouped
            </button>
            <button
              type="button"
              className={`canvas-seg-btn ${connectionMode === "detailed" ? "active" : ""}`}
              onClick={() => setConnectionMode("detailed")}
              title="Expand all connections into one line per type and direction"
            >
              <Split size={11} /> By Type
            </button>
          </div>
          <span className="dock-sep" aria-hidden="true" />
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
            title="Connection legend & type filters"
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
            <div
              className="gw-popover canvas-control-panel"
              role="menu"
              style={{
                top: "auto",
                bottom: "calc(100% + 8px)",
                left: 0,
                right: "auto",
                width: 268,
              }}
            >
              <div className="canvas-panel-section">
                <div className="canvas-panel-heading">
                  <span>Connection Types</span>
                  {hiddenEdgeLayers.size > 0 && (
                    <button
                      type="button"
                      className="canvas-panel-link"
                      onClick={() => setHiddenEdgeLayers(new Set())}
                    >
                      Show all
                    </button>
                  )}
                </div>
                <div className="canvas-switch-list">
                  {([
                    { layer: "sync" as EdgeLayer, label: "Sync Call", color: "#4f46e5", dash: undefined, show: true },
                    { layer: "depends" as EdgeLayer, label: "Module Dep", color: "#0284c7", dash: undefined, show: hasDependsEdges },
                    { layer: "async" as EdgeLayer, label: "Async Event", color: "#7c3aed", dash: "4 2.5", show: true },
                    { layer: "data" as EdgeLayer, label: "Data Access", color: "#0d9488", dash: undefined, show: true },
                    { layer: "unresolved" as EdgeLayer, label: "Unresolved", color: "#d97706", dash: "2 2.5", show: hasUnresolvedEdges },
                  ]).filter((row) => row.show).map((row) => {
                    const checked = !hiddenEdgeLayers.has(row.layer);
                    const count = visibleModel.layerCounts[row.layer];
                    return (
                      <button
                        key={row.layer}
                        type="button"
                        role="switch"
                        aria-checked={checked}
                        className={`canvas-switch-row ${checked ? "" : "muted"}`}
                        onClick={() => toggleEdgeLayer(row.layer)}
                      >
                        <span className="canvas-switch-label">
                          <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" style={{ flexShrink: 0 }}>
                            <line
                              x1="1" y1="5" x2="18" y2="5"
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
      }
      bottomCenter={(() => {
        // Contextual floating action bar (Figma UI3 style)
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
                    toggleExpandEdgePair(matchedEdge.pairKey);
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
                    toggleExpandEdgePair(matchedEdge.pairKey);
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
          const incidentBundledPairs = connectionMode === "grouped"
            ? [...new Set(routedEdges.filter((e) => e.canExpand && (e.from === effectiveSelectedId || e.to === effectiveSelectedId)).map((e) => e.pairKey))]
            : [];
          const incidentExpandedPairs = connectionMode === "grouped"
            ? [...new Set(routedEdges.filter((e) => e.canCollapse && (e.from === effectiveSelectedId || e.to === effectiveSelectedId)).map((e) => e.pairKey))]
            : [];
          return (
            <div className="canvas-context-bar">
              <button
                type="button"
                className={`icon-btn ${isolateEgo ? "active" : ""}`}
                onClick={() => setIsolateEgo((v) => !v)}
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
                      setExpandedEdgePairs((prev) => new Set([...prev, ...incidentBundledPairs]));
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
                      setExpandedEdgePairs((prev) => {
                        const next = new Set(prev);
                        for (const p of incidentExpandedPairs) next.delete(p);
                        return next;
                      });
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
                    onClick={() => setFocusedSystemId(effectiveSelectedId)}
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
                onClick={() => setExpandedEdgePairs(() => new Set())}
                title="Collapse all selectively expanded connections back to grouped"
              >
                <GitMerge size={12} /> Group all
              </button>
            </div>
          );
        }

        return null;
      })()}
    >
      {
          <>
            {/* Domain, System & Conceptual Unit Containers first */}
            {containerNodes.map((n) => {
                const isDomain = Boolean(n.meta.isDomain);
                const isOtherOrg = Boolean(n.meta.isOtherOrg);
                const isSubDomain = isDomain && (n.meta.domainDepth ?? 0) > 0;
                const isUnit = Boolean(n.meta.isUnit);
                const isRecentToggle = recentToggledId === n.id;
                const isEntering = enteringNodeIds.has(n.id);
                const headerH = containerHeaderHeight(n);
                return (
                  <g key={n.id} opacity={isEntering ? enteringNodeOpacity : 1}>
                    <rect
                      x={n.x}
                      y={n.y}
                      width={n.width}
                      height={n.height}
                      rx={isSubDomain ? 14 : isDomain ? 20 : isUnit ? 12 : 14}
                      fill={
                        isOtherOrg
                          ? isSubDomain
                            ? "rgba(217, 119, 6, 0.05)"
                            : "rgba(217, 119, 6, 0.028)"
                          : isSubDomain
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
                          : isOtherOrg
                            ? "var(--amber)"
                            : isSubDomain
                              ? "var(--accent)"
                              : isDomain
                                ? "var(--border-strong)"
                                : isUnit
                                  ? "var(--accent)"
                                  : "var(--border-strong)"
                      }
                      strokeOpacity={isRecentToggle ? 0.95 : isOtherOrg ? 0.45 : isSubDomain ? 0.32 : isDomain ? 0.65 : isUnit && selectedId !== n.id ? 0.5 : 1}
                      strokeWidth={selectedId === n.id || isRecentToggle ? 2.25 : isSubDomain ? 1.15 : isDomain ? 1.35 : 1.5}
                      strokeDasharray={isOtherOrg ? "6 4" : isDomain ? "none" : isUnit ? "4 3" : "6 4"}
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
                            <LayoutGrid size={12} color={isOtherOrg ? "var(--amber)" : "var(--accent)"} style={{ flexShrink: 0 }} />
                            <span className="domain-container-title">{n.meta.title}</span>
                            {isOtherOrg && <span className="domain-other-org-pill">other org</span>}
                            {n.meta.subtitle && <span className="domain-container-sub">{n.meta.subtitle}</span>}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                            {focusedSystemId !== n.id && n.meta.focusable && (
                              <button
                                className="expand-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFocusedSystemId(n.id);
                                }}
                                title={isSubDomain ? "Focus only this sub-domain and its direct neighbors" : "Focus only this domain and its direct neighbors"}
                              >
                                <Crosshair size={11} /> Focus
                              </button>
                            )}
                            {focusedSystemId === n.id ? (
                              <button
                                className="expand-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFocusedSystemId(null);
                                }}
                                title="Exit focus mode (Esc)"
                              >
                                Exit Focus
                              </button>
                            ) : n.meta.expandable ? (
                              <button
                                className="expand-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleDomain(n.id);
                                }}
                                title={isSubDomain ? "Collapse sub-domain" : "Collapse domain"}
                              >
                                Collapse
                              </button>
                            ) : null}
                          </div>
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
                              {focusedSystemId !== n.id && n.meta.focusable && (
                                <button
                                  className="expand-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setFocusedSystemId(n.id);
                                  }}
                                  title={isUnit ? "Focus only this service group and its direct neighbors" : "Focus only this system and its direct neighbors"}
                                >
                                  <Crosshair size={11} /> Focus
                                </button>
                              )}
                              {focusedSystemId === n.id ? (
                                <button
                                  className="expand-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setFocusedSystemId(null);
                                  }}
                                  title="Exit focus mode (Esc)"
                                >
                                  Exit Focus
                                </button>
                              ) : n.meta.expandable ? (
                                <button
                                  className="expand-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isUnit) toggleUnit(n.id);
                                    else handleToggleExpand(n.id);
                                  }}
                                >
                                  Collapse
                                </button>
                              ) : null}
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
                isEdgeSelected: boolean;
                isEdgeHovered: boolean;
                style: ReturnType<typeof edgeColor>;
                dotColors?: readonly string[];
                d: string;
                countLabel?: PositionedLabel;
                inspectLabel?: PositionedLabel;
              }> = [];

              const baseLayer = preparedEdges.map(({ edge, edgeSelId, style, dotColors, d, countLabel, inspectLabel }) => {
                const isEdgeSelected = selectedId === edgeSelId;
                const isEdgeHovered = hoveredEdgeId === edgeSelId;
                const isSpotlightEdge = spotlight.focusEdgeId === edgeSelId;
                const isIncident =
                  isSpotlightEdge ||
                  Boolean(spotlight.focusNodeId && (edge.from === spotlight.focusNodeId || edge.to === spotlight.focusNodeId));
                const passiveDimmed = Boolean((spotlight.focusNodeId || spotlight.focusEdgeId) && !isIncident);
                const egoDimmed = egoSet !== null && !(egoSet.has(edge.from) && egoSet.has(edge.to));
                const dimmed = egoDimmed || passiveDimmed;
                const isActiveEdge = isSpotlightEdge && !dimmed;
                const visibleCountLabel = labelsReady && (!isCompactLod || isIncident) ? countLabel : undefined;

                if (isActiveEdge) {
                  overlayEdges.push({
                    edge,
                    isEdgeSelected,
                    isEdgeHovered,
                    style,
                    dotColors,
                    d,
                    countLabel: visibleCountLabel,
                    inspectLabel: labelsReady && isEdgeHovered ? inspectLabel : undefined,
                  });
                }

                const arrowSym = edge.bidirectional ? "↔" : "→";
                const tooltipText = edge.isBundle
                  ? `${edge.count ?? 1} connections (${edge.kinds.join(", ")}): ${edge.from} ${arrowSym} ${edge.to} — click to inspect · double-click to expand`
                  : `${edge.count ?? 1} ${edge.kind}${(edge.count ?? 1) === 1 ? "" : "s"}: ${edge.from} → ${edge.to} — click to inspect${edge.canCollapse ? " · double-click to group" : ""}`;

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
                    onDoubleClick={(e) => {
                      if (!edge.canExpand && !edge.canCollapse) return;
                      e.stopPropagation();
                      toggleExpandEdgePair(edge.pairKey);
                      if (selectedId === edgeSelId) onClearSelection?.();
                    }}
                  >
                    <title>{tooltipText}</title>
                    <path d={d} fill="none" stroke="transparent" strokeWidth={16} />
                    <path
                      d={d}
                      fill="none"
                      stroke={style.stroke}
                      strokeWidth={isIncident ? 2.4 : edge.isBundle ? 1.85 : 1.5}
                      strokeDasharray={style.dash}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={isActiveEdge ? 0 : dimmed ? 0.09 : isIncident ? 1 : edge.isBundle ? 0.56 : 0.42}
                      markerStart={edge.bidirectional ? style.marker : undefined}
                      markerEnd={style.marker}
                    />
                    {visibleCountLabel && !dimmed && !isActiveEdge && (
                      <EdgePill label={visibleCountLabel} fill="var(--surface)" stroke={style.stroke}
                        strokeWidth={1.25} textColor={style.stroke} dotColors={dotColors} />
                    )}
                  </g>
                );
              });

              return (
                <g opacity={edgeTransitionOpacity}>
                  {baseLayer}
                  {overlayEdges.length > 0 && (
                    <g style={{ pointerEvents: "none" }}>
                      {overlayEdges.map(({ edge, isEdgeSelected, isEdgeHovered, style, dotColors, d, countLabel, inspectLabel }) => (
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
                            markerStart={edge.bidirectional ? style.hoverMarker : undefined}
                            markerEnd={style.hoverMarker}
                          />
                          {inspectLabel ? (
                            <EdgePill label={inspectLabel} fill={style.hoverStroke} stroke="var(--surface)"
                              strokeWidth={1.5} textColor="#ffffff" />
                          ) : countLabel && (
                            <EdgePill label={countLabel} fill={isEdgeSelected ? style.hoverStroke : "var(--surface)"}
                              stroke={style.hoverStroke} strokeWidth={isEdgeSelected ? 2 : 1.25}
                              textColor={isEdgeSelected ? "#ffffff" : style.hoverStroke}
                              dotColors={isEdgeSelected ? undefined : dotColors} />
                          )}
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
                const dimmed = egoDimmed || hoverDimmed;
                const hasSelectedDocked = Boolean(n.meta.docked?.some((d) => d.id === selectedId));
                const isEntering = enteringNodeIds.has(n.id);
                const isRecentToggle = recentToggledId === n.id;
                const classes = [
                  "node-card",
                  isCompactLod ? "lod-compact" : "",
                  selectedId === n.id || hasSelectedDocked ? "selected" : "",
                  isRecentToggle ? "just-toggled" : "",
                  dimmed ? "dimmed" : "",
                  n.meta.kind === "domain" ? "kind-domain" : "",
                  n.meta.kind === "domain" && n.meta.isOtherOrg ? "kind-domain-other-org" : "",
                  n.meta.kind === "external"
                    ? n.meta.externalBoundary === "third_party"
                      ? "kind-external"
                      : "kind-external-internal"
                    : "",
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
                            <NodeIcon kind={n.meta.kind} />{" "}
                            {n.meta.kind === "unit"
                              ? "service group"
                              : n.meta.kind === "external"
                                ? n.meta.externalBoundary === "third_party"
                                  ? "3rd party"
                                  : n.meta.externalBoundary === "internal_unmapped"
                                    ? "internal edge"
                                    : "external"
                                : n.meta.kind}
                          </span>
                          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                            {n.meta.badge && (
                              <span
                                className={`badge ${
                                  n.meta.mapped === false ||
                                  n.meta.kind === "unassigned" ||
                                  (n.meta.kind === "external" && n.meta.externalBoundary !== "third_party")
                                    ? "amber"
                                    : ""
                                }`}
                              >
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
                        {(n.meta.expandable || n.meta.focusable) && (
                          <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                            {n.meta.focusable && focusedSystemId !== n.id && (
                              <button
                                className="expand-btn focus-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFocusedSystemId(n.id);
                                }}
                                title={
                                  n.meta.isDomain
                                    ? n.meta.domainDepth && n.meta.domainDepth > 0
                                      ? "Focus only this sub-domain and its direct neighbors"
                                      : "Focus only this domain and its direct neighbors"
                                    : n.meta.isUnit
                                      ? "Focus only this service group and its direct neighbors"
                                      : "Focus only this system and its direct neighbors"
                                }
                              >
                                Focus
                              </button>
                            )}
                            {n.meta.expandable && (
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
                            )}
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
