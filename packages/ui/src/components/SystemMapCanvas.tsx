import ELK from "elkjs/lib/elk.bundled.js";
import {
  Box,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  Database,
  Eye,
  FolderGit2,
  Globe,
  Layers,
  MessageSquare,
  Package,
  Search,
  Server,
  Smartphone,
  Wrench,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DerivedEdge, LoadedExternal, LoadedSystem, SpacePayload, StoreFile, TopicFile } from "../types";
import { computeSystemGrouping, getComponentPartition, type DockedInfraItem } from "../utils/mapGrouping";
import { isServedApiSurface } from "../utils/spaceLookup";
import { buildRichEndpoints } from "./shared/ApiReferenceView";
import { InteractiveViewport, type ContentBounds, type MinimapItem, type ViewportFocusTarget } from "./shared/InteractiveViewport";

const elk = new ELK();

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
  systems: readonly LoadedSystem[];
  externals: readonly LoadedExternal[];
  unassignedStores: readonly StoreFile[];
  unassignedTopics: readonly TopicFile[];
  edges: readonly DerivedEdge[];
  evidence?: SpacePayload["evidence"];
  componentCodeInfo?: SpacePayload["component_code_info"];
  selectedId: string | null;
  onSelect: (id: string) => void;
  focusedSystemId?: string | null;
  onFocusSystem?: (systemId: string | null) => void;
  onOpenFullView?: (id: string) => void;
  expandedSystems: ReadonlySet<string>;
  onToggleExpand: (systemId: string) => void;
  onExpandAll?: () => void;
  onCollapseAll?: () => void;
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">;
  toolbarExtra?: React.ReactNode;
}

function plural(n: number, singular: string, pluralWord = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

function edgeColor(kind: string): { stroke: string; dash?: string } {
  switch (kind) {
    case "call":
      return { stroke: "#4f46e5" };
    case "depends":
      return { stroke: "#0284c7" };
    case "publish":
    case "consume":
      return { stroke: "#7c3aed", dash: "6 4" };
    case "read":
    case "write":
      return { stroke: "#0d9488" };
    case "unresolved_call":
      return { stroke: "#d97706", dash: "3 4" };
    default:
      return { stroke: "#64748b" };
  }
}

function NodeIcon({ kind }: { kind: GraphNodeMeta["kind"] }) {
  switch (kind) {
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

type EdgeLayer = "sync" | "async" | "data" | "depends";

function edgeLayerOf(kind: string): EdgeLayer | null {
  switch (kind) {
    case "call":
    case "unresolved_call":
      return "sync";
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
  systems,
  externals,
  unassignedStores,
  unassignedTopics,
  edges,
  evidence,
  componentCodeInfo,
  selectedId,
  onSelect,
  focusedSystemId: controlledFocusedSystemId,
  onFocusSystem,
  onOpenFullView,
  expandedSystems,
  onToggleExpand,
  onExpandAll,
  onCollapseAll,
  diffByEntity,
  toolbarExtra,
}: Props) {
  const [nodes, setNodes] = useState<PositionedNode[]>([]);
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
  const [expandedUnits, setExpandedUnits] = useState<ReadonlySet<string>>(() => new Set());
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [focusTarget, setFocusTarget] = useState<ViewportFocusTarget | null>(null);
  const [layoutSeq, setLayoutSeq] = useState(0);

  // Reset focusedSystemId if workspace changes and no longer contains it
  useEffect(() => {
    if (focusedSystemId && !systems.some((s) => s.id === focusedSystemId)) {
      setFocusedSystemId(null);
    }
  }, [systems, focusedSystemId]);

  // Esc exits Focus System mode (when not typing in an input)
  useEffect(() => {
    if (!focusedSystemId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (document.activeElement?.tagName ?? "") !== "INPUT") {
        setFocusedSystemId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusedSystemId]);

  const toggleEdgeLayer = (layer: EdgeLayer) => {
    setHiddenEdgeLayers((prev) => {
      const next = new Set(prev);
      if (next.has(layer)) next.delete(layer);
      else next.add(layer);
      return next;
    });
  };

  const toggleUnit = (unitId: string) => {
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

  const scannedTableNames = useMemo(() => {
    const set = new Set<string>();
    for (const ev of Object.values(evidence ?? {})) {
      for (const s of ev.inventory?.surfaces ?? []) {
        if (s.kind === "table") set.add(s.symbol ?? s.surface_id);
      }
    }
    return set;
  }, [evidence]);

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
    const elkChildren: Array<Record<string, unknown>> = [];
    let hiddenSupportCount = 0;

    const scopedSystems = focusedNeighborIds
      ? systems.filter((s) => focusedNeighborIds.has(s.id))
      : systems;

    const anyExpanded = focusedSystemId !== null || scopedSystems.some((s) => expandedSystems.has(s.id));
    const distinctDomains = new Set(scopedSystems.map((s) => s.system.domain ?? "domain:general"));
    const useDomainContainers = !focusedSystemId && !anyExpanded && distinctDomains.size > 1;
    const domainChildrenMap = new Map<string, Array<Record<string, unknown>>>();

    for (const sys of scopedSystems) {
      const hasChildren = sys.components.length + sys.stores.length + sys.topics.length > 0;
      const isExpanded = hasChildren && (focusedSystemId === sys.id || (!focusedSystemId && expandedSystems.has(sys.id)));
      const dataCount = sys.stores.length + sys.topics.length;
      const sysDiff = diffByEntity?.get(sys.id);

      metaById.set(sys.id, {
        id: sys.id,
        kind: "system",
        title: sys.system.name,
        subtitle: sys.system.purpose,
        mapped: sys.system.mapped,
        badge: sys.system.mapped ? sys.system.domain?.replace(/^domain:/, "") : "unmapped stub",
        countText: sys.system.mapped
          ? `${plural(sys.components.length, "component")}${dataCount > 0 ? ` · ${dataCount} data` : ""}`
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
          c: LoadedSystem["components"][number],
          docked: readonly DockedInfraItem[],
        ): { meta: GraphNodeMeta; width: number; height: number } => {
          const cDiff = diffByEntity?.get(c.id);
          const matchedSurfaces = componentCodeInfo?.[c.id]?.matched_surfaces ?? [];
          const scannedRoutes = matchedSurfaces.filter(isServedApiSurface);
          const richEps = buildRichEndpoints(
            c.contracts.interfaces ?? [],
            c.contracts.schemas ?? [],
            scannedRoutes,
            c.component.triage ?? [],
          );
          const businessEps = richEps.filter((e) => !e.triageDisposition);
          const apiCount = businessEps.length > 0 ? businessEps.length : richEps.length;
          const pkgStruct = componentCodeInfo?.[c.id]?.package_structure;
          const zoneCount = c.orientation?.zones?.length ?? 0;
          const usedByCount = incomingCountByComp.get(c.id)?.size ?? 0;

          const badge = usedByCount >= 3 ? `used by ${usedByCount}` : c.component.tech;
          const footprintText =
            c.component.kind === "module"
              ? zoneCount > 0 && pkgStruct
                ? `${plural(zoneCount, "zone")} · ${plural(pkgStruct.source_files, "file")}`
                : pkgStruct
                  ? `${plural(pkgStruct.source_files, "file")} · ${plural(c.component.depends_on?.length ?? 0, "dep")}`
                  : `${plural(c.component.public_modules?.length ?? 0, "export")} · ${plural(c.component.depends_on?.length ?? 0, "dep")}`
              : apiCount > 0 || c.handlers.handlers.length > 0
                ? `${plural(apiCount, "API")} · ${plural(c.handlers.handlers.length, "handler")}`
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
          const mergedTables = new Set<string>([
            ...(s.records ?? []).map((r) => r.table ?? r.id),
            ...(s.form === "database" ? [...scannedTableNames] : []),
          ]);
          metaById.set(s.id, {
            id: s.id,
            kind: "store",
            title: s.name,
            subtitle: `${s.form}${s.tech ? ` · ${s.tech}` : ""}`,
            badge: plural(mergedTables.size, "table"),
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
            badge: plural(t.messages?.length ?? 0, "msg"),
            diffKind: diffByEntity?.get(t.id),
          });
          innerChildren.push({
            id: t.id,
            width: 224,
            height: 108,
            layoutOptions: { "elk.partitioning.partition": "3" },
          });
        }
        elkChildren.push({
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
            "elk.nodeSize.constraints": "MINIMUM_SIZE",
            "elk.nodeSize.minimum": "(320,160)",
          },
          children: innerChildren,
        });
      }
    }

    if (useDomainContainers) {
      for (const [domId, domChildren] of domainChildrenMap.entries()) {
        metaById.set(domId, {
          id: domId,
          kind: "domain",
          title: formatDomainLabel(domId),
          subtitle: plural(domChildren.length, "system"),
          isDomain: true,
        });
        elkChildren.push({
          id: domId,
          layoutOptions: {
            "elk.algorithm": "layered",
            "elk.direction": "RIGHT",
            "elk.aspectRatio": "1.75",
            "elk.separateConnectedComponents": "true",
            "elk.spacing.componentComponent": "26",
            "elk.padding": "[top=44,left=20,bottom=20,right=20]",
            "elk.spacing.nodeNode": "24",
            "elk.layered.spacing.nodeNodeBetweenLayers": "52",
            "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
          },
          children: domChildren,
        });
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
        existing.count += 1;
      } else {
        edgeByKey.set(key, { src, dst, kind: e.kind, label: e.label ?? e.kind, count: 1 });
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

    return { metaById, elkChildren, elkEdges, hiddenSupportCount, useDomainContainers };
  }, [systems, externals, unassignedStores, unassignedTopics, edges, expandedSystems, expandedUnits, focusedSystemId, focusedNeighborIds, showExternals, hideSupportModules, connectedEntityIds, compactInfra, hideLibraries, hiddenEdgeLayers, diffByEntity, scannedTableNames, componentCodeInfo, incomingCountByComp, directDepsOnly]);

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

      setNodes(positioned);
      setRoutedEdges(routed);
      setLayoutSeq((s) => s + 1);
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

  const egoSet = useMemo(() => {
    if (!isolateEgo || !selectedId) return null;
    const set = new Set<string>([selectedId]);
    for (const e of routedEdges) {
      if (e.from === selectedId || e.to === selectedId) {
        set.add(e.from);
        set.add(e.to);
      }
    }
    return set;
  }, [isolateEgo, selectedId, routedEdges]);

  // Hover spotlight: keep the hovered node + its 1-hop neighbors crisp while softly receding unrelated nodes
  const hoverSpotlightSet = useMemo(() => {
    if (!hoveredId) return null;
    const set = new Set<string>([hoveredId]);
    for (const e of routedEdges) {
      if (e.from === hoveredId || e.to === hoveredId) {
        set.add(e.from);
        set.add(e.to);
      }
    }
    return set;
  }, [hoveredId, routedEdges]);

  // Quick search filter across visible cards
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const searchMatchIds = useMemo(() => {
    if (!normalizedQuery) return null;
    const matches = new Set<string>();
    for (const n of nodes) {
      if (n.isContainer) continue;
      if (
        n.meta.title.toLowerCase().includes(normalizedQuery) ||
        n.id.toLowerCase().includes(normalizedQuery) ||
        (n.meta.subtitle && n.meta.subtitle.toLowerCase().includes(normalizedQuery)) ||
        n.meta.docked?.some((d) => d.title.toLowerCase().includes(normalizedQuery))
      ) {
        matches.add(n.id);
      }
    }
    return matches;
  }, [normalizedQuery, nodes]);

  const jumpToFirstMatch = () => {
    if (!searchMatchIds || searchMatchIds.size === 0) return;
    const first = nodes.find((n) => searchMatchIds.has(n.id));
    if (!first) return;
    onSelect(first.id);
    setFocusTarget({ x: first.x, y: first.y, width: first.width, height: first.height, seq: Date.now() });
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

  const expandableSystemsCount = systems.filter((s) => s.components.length + s.stores.length + s.topics.length > 0).length;
  const allExpanded = expandableSystemsCount > 0 && expandedSystems.size >= expandableSystemsCount;
  const anyExpandedNow = focusedSystemId !== null || expandedSystems.size > 0;
  const hasLibraries = systems.some((s) => s.components.some((c) => c.component.kind === "module"));
  const hasDependsEdges = edges.some((e) => e.kind === "depends");
  const focusedSystem = focusedSystemId ? systems.find((s) => s.id === focusedSystemId) : null;

  return (
    <InteractiveViewport
      bounds={bounds}
      fitKey={layoutSeq}
      minZoom={0.12}
      maxFitZoom={1.04}
      focusTarget={focusTarget}
      minimapItems={minimapItems}
      hint="Two-finger pan · Pinch to zoom · Click Focus to isolate a system · Esc to return · Double-click any card for full view"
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
                      {s.system.name} ({s.components.length})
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
                if (e.key === "Enter") jumpToFirstMatch();
                if (e.key === "Escape") setSearchQuery("");
              }}
              placeholder="Find node…"
              aria-label="Find node on canvas"
            />
            {searchQuery && (
              <>
                <span className="canvas-search-count">{searchMatchIds?.size ?? 0}</span>
                <button type="button" className="canvas-search-clear" onClick={() => setSearchQuery("")} title="Clear filter">
                  <X size={11} />
                </button>
              </>
            )}
          </div>

          {!focusedSystemId && expandableSystemsCount > 0 && onExpandAll && onCollapseAll && (
            <div className="pill-group">
              <button
                className="icon-btn"
                onClick={allExpanded ? onCollapseAll : onExpandAll}
                title={allExpanded ? "Collapse all systems" : "Expand all systems"}
              >
                {allExpanded ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />}
                {allExpanded ? "Collapse All" : "Expand All"}
              </button>
            </div>
          )}

          {!focusedSystemId && externals.length > 0 && (
            <div className="pill-group">
              <button
                className={`icon-btn ${showExternals ? "active" : ""}`}
                onClick={() => setShowExternals((v) => !v)}
                title={showExternals ? "Hide 3rd-party external systems in Landscape view" : "Show 3rd-party external systems in Landscape view"}
              >
                <Globe size={13} /> Externals ({externals.length})
              </button>
            </div>
          )}

          {anyExpandedNow && (visibleModel.hiddenSupportCount > 0 || !hideSupportModules) && (
            <div className="pill-group">
              <button
                className={`icon-btn ${!hideSupportModules ? "active" : ""}`}
                onClick={() => setHideSupportModules((v) => !v)}
                title={hideSupportModules ? "Show zero-edge supporting repos (GitOps, docs, templates, observability)" : "Hide zero-edge supporting repos"}
              >
                <FolderGit2 size={13} /> {hideSupportModules ? `+${visibleModel.hiddenSupportCount} Support` : "Hide Support"}
              </button>
            </div>
          )}

          {anyExpandedNow && (
            <div className="pill-group">
              <button
                className={`icon-btn ${compactInfra ? "active" : ""}`}
                onClick={() => setCompactInfra((v) => !v)}
                title={compactInfra ? "Dock captive stores, single-publisher topics, and shared-store service groups" : "Show every store, topic, and component separately"}
              >
                <Package size={13} /> {compactInfra ? "Grouped" : "Raw"}
              </button>
              {compactInfra && hasLibraries && (
                <button
                  className={`icon-btn ${hideLibraries ? "active" : ""}`}
                  onClick={() => setHideLibraries((v) => !v)}
                  title={hideLibraries ? "Shared libraries docked as chips (click to expand)" : "Showing standalone library nodes"}
                >
                  <Box size={13} /> {hideLibraries ? "Libs Docked" : "Libs"}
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

          {anyExpandedNow && (hasDependsEdges || directDepsOnly) && (
            <div className="pill-group">
              <button
                className={`icon-btn ${directDepsOnly ? "active" : ""}`}
                onClick={() => setDirectDepsOnly((v) => !v)}
                title="Hide transitive module dependency shortcuts"
              >
                {directDepsOnly ? "Direct Deps" : "All Deps"}
              </button>
            </div>
          )}

          {toolbarExtra}
        </>
      }
      svgDefs={
        <defs>
          <marker id="arrow-call" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#4f46e5" />
          </marker>
          <marker id="arrow-depends" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#0284c7" />
          </marker>
          <marker id="arrow-event" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#7c3aed" />
          </marker>
          <marker id="arrow-data" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#0d9488" />
          </marker>
          <marker id="arrow-warn" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9.5 5 L 0 8.5 z" fill="#d97706" />
          </marker>
        </defs>
      }
      legend={
        <>
          <button
            type="button"
            className={`legend-item legend-btn ${hiddenEdgeLayers.has("sync") ? "off" : ""}`}
            onClick={() => toggleEdgeLayer("sync")}
            title="Click to toggle synchronous call edges"
          >
            <span className="legend-line" style={{ background: "#4f46e5" }} /> Sync Call
          </button>
          {hasDependsEdges && (
            <button
              type="button"
              className={`legend-item legend-btn ${hiddenEdgeLayers.has("depends") ? "off" : ""}`}
              onClick={() => toggleEdgeLayer("depends")}
              title="Click to toggle module dependency edges"
            >
              <span className="legend-line" style={{ background: "#0284c7" }} /> Module Dep
            </button>
          )}
          <button
            type="button"
            className={`legend-item legend-btn ${hiddenEdgeLayers.has("async") ? "off" : ""}`}
            onClick={() => toggleEdgeLayer("async")}
            title="Click to toggle async pub/sub event edges"
          >
            <span className="legend-line" style={{ borderTop: "2px dashed #7c3aed" }} /> Async Event
          </button>
          <button
            type="button"
            className={`legend-item legend-btn ${hiddenEdgeLayers.has("data") ? "off" : ""}`}
            onClick={() => toggleEdgeLayer("data")}
            title="Click to toggle store read/write edges"
          >
            <span className="legend-line" style={{ background: "#0d9488" }} /> Data Access
          </button>
          <span className="legend-item"><span className="legend-line" style={{ borderTop: "2px dotted #d97706" }} /> Unresolved</span>
        </>
      }
    >
      {({ zoom }) => {
        const isCompactLod = zoom < 0.44;
        return (
          <>
            {/* Domain, System & Conceptual Unit Containers first */}
            {nodes
              .filter((n) => n.isContainer)
              .map((n) => {
                const isDomain = Boolean(n.meta.isDomain);
                const isUnit = Boolean(n.meta.isUnit);
                const headerH = isDomain ? 38 : isUnit && n.meta.docked?.length ? 64 : 46;
                return (
                  <g key={n.id}>
                    <rect
                      x={n.x}
                      y={n.y}
                      width={n.width}
                      height={n.height}
                      rx={isDomain ? 18 : isUnit ? 12 : 14}
                      fill={isDomain ? "var(--canvas-domain-bg, rgba(99, 102, 241, 0.035))" : isUnit ? "var(--surface)" : "var(--canvas-container)"}
                      fillOpacity={isUnit ? 0.55 : 1}
                      stroke={
                        selectedId === n.id
                          ? "var(--accent)"
                          : isDomain
                            ? "var(--border-strong)"
                            : isUnit
                              ? "var(--accent)"
                              : "var(--border-strong)"
                      }
                      strokeOpacity={isDomain ? 0.6 : isUnit && selectedId !== n.id ? 0.5 : 1}
                      strokeWidth={selectedId === n.id ? 2 : isDomain ? 1.25 : 1.5}
                      strokeDasharray={isDomain ? "none" : isUnit ? "4 3" : "6 4"}
                    />
                    <foreignObject x={n.x} y={n.y} width={n.width} height={headerH}>
                      {isDomain ? (
                        <div className="domain-container-header">
                          <span className="domain-container-title">{n.meta.title}</span>
                          {n.meta.subtitle && <span className="domain-container-sub">{n.meta.subtitle}</span>}
                        </div>
                      ) : (
                        <div
                          data-no-pan
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            justifyContent: "center",
                            gap: 4,
                            padding: "8px 14px",
                            cursor: isUnit ? "default" : "pointer",
                            width: "100%",
                            height: "100%",
                          }}
                          onClick={() => {
                            if (!isUnit) onSelect(n.id);
                          }}
                          onDoubleClick={() => {
                            if (!isUnit) onOpenFullView?.(n.id);
                          }}
                          title={isUnit ? `${n.meta.title} — conceptual service group` : `${n.meta.title} (${n.id}) — Click to inspect · Double-click for full view`}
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
                                  else onToggleExpand(n.id);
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

            {/* Edges — rounded corners, calm ambient opacity, crisp hover/selection spotlight */}
            {routedEdges.map((edge) => {
              const edgeSelId = `edge:${edge.from}|${edge.to}|${edge.kind}`;
              const isEdgeSelected = selectedId === edgeSelId;
              const style = edgeColor(edge.kind);
              const focusId = hoveredId ?? (selectedId && !selectedId.startsWith("edge:") ? selectedId : null);
              const isIncident = isEdgeSelected || Boolean(focusId && (edge.from === focusId || edge.to === focusId));
              const passiveDimmed = Boolean((focusId || selectedId?.startsWith("edge:")) && !isIncident);
              const egoDimmed = egoSet !== null && !(egoSet.has(edge.from) && egoSet.has(edge.to));
              const searchDimmed = searchMatchIds !== null && !(searchMatchIds.has(edge.from) || searchMatchIds.has(edge.to));
              const dimmed = egoDimmed || passiveDimmed || searchDimmed;
              const marker =
                edge.kind === "depends"
                  ? "url(#arrow-depends)"
                  : edge.kind === "publish" || edge.kind === "consume"
                    ? "url(#arrow-event)"
                    : edge.kind === "read" || edge.kind === "write"
                      ? "url(#arrow-data)"
                      : edge.kind === "unresolved_call"
                        ? "url(#arrow-warn)"
                        : "url(#arrow-call)";
              const d = roundedPolylinePath(edge.points, 12);
              const showCountBadge = (edge.count ?? 1) > 1 && edge.points.length >= 2 && (!isCompactLod || isIncident);
              const badgePos = edgeBadgePositions.get(edge.id);
              const midIdx = Math.floor(edge.points.length / 2);
              const pA = edge.points[midIdx - 1] ?? edge.points[0]!;
              const pB = edge.points[midIdx] ?? edge.points[edge.points.length - 1]!;
              const midX = badgePos?.x ?? (pA.x + pB.x) / 2;
              const midY = badgePos?.y ?? (pA.y + pB.y) / 2;
              return (
                <g
                  key={edge.id}
                  data-no-pan
                  style={{ cursor: "pointer", transition: "opacity 140ms ease" }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(edgeSelId);
                  }}
                >
                  <title>{`${edge.count ?? 1} ${edge.kind}${(edge.count ?? 1) === 1 ? "" : "s"}: ${edge.from} → ${edge.to} — click to inspect`}</title>
                  <path d={d} fill="none" stroke="transparent" strokeWidth={14} />
                  <path
                    d={d}
                    fill="none"
                    stroke={style.stroke}
                    strokeWidth={isEdgeSelected ? 3.2 : isIncident ? 2.5 : 1.5}
                    strokeDasharray={style.dash}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={dimmed ? 0.09 : isIncident ? 1 : 0.42}
                    markerEnd={marker}
                  />
                  {showCountBadge && !dimmed && (() => {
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
                          fill={isEdgeSelected ? style.stroke : "var(--surface)"}
                          stroke={style.stroke}
                          strokeWidth={isEdgeSelected ? 2 : 1.25}
                        />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize={10}
                          fontWeight={700}
                          fill={isEdgeSelected ? "#ffffff" : style.stroke}
                        >
                          {edge.count}
                        </text>
                      </g>
                    );
                  })()}
                </g>
              );
            })}

            {/* Leaf Node Cards */}
            {nodes
              .filter((n) => !n.isContainer)
              .map((n) => {
                const egoDimmed = egoSet !== null && !egoSet.has(n.id);
                const hoverDimmed = hoverSpotlightSet !== null && !hoverSpotlightSet.has(n.id);
                const searchDimmed = searchMatchIds !== null && !searchMatchIds.has(n.id);
                const isSearchMatch = searchMatchIds !== null && searchMatchIds.has(n.id);
                const dimmed = egoDimmed || hoverDimmed || searchDimmed;
                const hasSelectedDocked = Boolean(n.meta.docked?.some((d) => d.id === selectedId));
                const classes = [
                  "node-card",
                  isCompactLod ? "lod-compact" : "",
                  selectedId === n.id || hasSelectedDocked ? "selected" : "",
                  isSearchMatch ? "search-match" : "",
                  dimmed ? "dimmed" : "",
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
                  <foreignObject key={n.id} x={n.x} y={n.y} width={n.width} height={n.height}>
                    <div
                      className={classes}
                      onClick={() => {
                        if (n.meta.isUnit) toggleUnit(n.id);
                        else onSelect(n.id);
                      }}
                      onDoubleClick={() => {
                        if (n.meta.kind === "system" && n.meta.expandable) {
                          setFocusedSystemId(n.id);
                        } else if (!n.meta.isUnit) {
                          onOpenFullView?.(n.id);
                        }
                      }}
                      onMouseEnter={() => setHoveredId(n.id)}
                      onMouseLeave={() => setHoveredId((prev) => (prev === n.id ? null : prev))}
                      title={
                        n.meta.kind === "system" && n.meta.expandable
                          ? "Click to inspect · Double-click to focus this system"
                          : n.meta.isUnit
                            ? "Click to expand grouped repos"
                            : "Click to inspect · Double-click for full view"
                      }
                    >
                      <div>
                        <div className="node-header">
                          <span className="node-kind">
                            <NodeIcon kind={n.meta.kind} /> {n.meta.kind === "unit" ? "service group" : n.meta.kind}
                          </span>
                          {n.meta.badge && (
                            <span className={`badge ${n.meta.mapped === false || n.meta.kind === "unassigned" ? "amber" : ""}`}>
                              {n.meta.badge}
                            </span>
                          )}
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
                                onSelect(item.id);
                              }}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                onOpenFullView?.(item.id);
                              }}
                              title={`${item.title} (${item.subtitle}) — Click to inspect · Double-click for full view`}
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
                                if (n.meta.isUnit) toggleUnit(n.id);
                                else onToggleExpand(n.id);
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
        );
      }}
    </InteractiveViewport>
  );
}
