import type { MapDomain, MapEdge, MapExternal } from "@groundwork/schema";
import type { SpacePayload } from "../../types";
import {
  computeSystemGrouping,
  getComponentPartition,
  systemCounts,
  type CanvasComponent,
  type CanvasStore,
  type CanvasSystem,
  type CanvasTopic,
  type DockedInfraItem,
} from "../../utils/mapGrouping";
import type { MapFocusScope } from "../../utils/mapFocus";
import { edgeSelectionId } from "../../utils/mapSpotlight";
import {
  buildVisibleEdges,
  formatEdgeHoverLabel,
  type ConnectionMode,
  type EdgeLayer,
} from "../../utils/mapEdges";
import { placeEdgeLabel, type LabelObstacle } from "../../utils/mapEdgeLabels";
import { getStoreTables } from "../../utils/spaceLookup";
import { buildRichEndpoints } from "../shared/ApiReferenceView";
import type {
  EdgeVisualStyle,
  ElkEdgeInput,
  ElkNodeInput,
  ExclusiveExternalsInfo,
  GraphNodeMeta,
  HierarchyCrumb,
  PositionedEdge,
  PositionedLabel,
  PositionedNode,
  PreparedEdge,
  VisibleGraphModel,
} from "./types";

export interface BuildVisibleGraphParams {
  readonly domains?: readonly MapDomain[];
  readonly systems: readonly CanvasSystem[];
  readonly externals: readonly MapExternal[];
  readonly unassignedStores: readonly CanvasStore[];
  readonly unassignedTopics: readonly CanvasTopic[];
  readonly edges: readonly MapEdge[];
  readonly evidence?: SpacePayload["evidence"];
  readonly componentCodeInfo?: SpacePayload["component_code_info"];
  readonly expandedDomains: ReadonlySet<string>;
  readonly expandedSystems: ReadonlySet<string>;
  readonly expandedUnits: ReadonlySet<string>;
  readonly focusScope: MapFocusScope | null;
  readonly showInfraExternals: boolean;
  readonly showBusinessExternals: boolean;
  readonly showInternalEdges: boolean;
  readonly hideSupportModules: boolean;
  readonly compactInfra: boolean;
  readonly hideLibraries: boolean;
  readonly hiddenEdgeLayers: ReadonlySet<EdgeLayer>;
  readonly connectionMode: ConnectionMode;
  readonly expandedEdgePairs: ReadonlySet<string>;
  readonly diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">;
  readonly directDepsOnly: boolean;
  readonly getDomainAncestors: (domId: string) => readonly string[];
  readonly getDomainParent: (domId: string) => string | undefined;
  readonly getDomainLabel: (domId: string) => string;
  readonly exclusiveExternals: ExclusiveExternalsInfo;
  readonly isOtherOrgDomain: (domId: string) => boolean;
}

export function formatDomainLabel(domainId: string): string {
  return domainId
    .replace(/^domain:/, "")
    .split(/[-_]+/)
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : ""))
    .join(" ");
}

export function containerHeaderHeight(n: Pick<PositionedNode, "meta">): number {
  if (n.meta.isDomain) return (n.meta.domainDepth ?? 0) > 0 ? 36 : 40;
  return n.meta.isUnit && n.meta.docked?.length ? 64 : 46;
}

export function plural(n: number, singular: string, pluralWord = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralWord}`;
}

export function compactTechBadge(tech?: string): string | undefined {
  if (!tech) return undefined;
  const trimmed = tech.trim();
  if (!trimmed) return undefined;
  // Turn verbose "TypeScript (Next.js)" into concise "Next.js · TS" so badges never chop mid-parenthesis
  const parenMatch = /^([^()]+?)\s*\(([^()]+)\)$/.exec(trimmed);
  if (parenMatch) {
    const langRaw = parenMatch[1]!.trim();
    const framework = parenMatch[2]!.trim();
    const shortLang =
      langRaw === "TypeScript"
        ? "TS"
        : langRaw === "JavaScript"
          ? "JS"
          : langRaw === "Python"
            ? "Py"
            : langRaw === "Kotlin"
              ? "Kt"
              : langRaw;
    return framework.length <= 16 ? `${framework} · ${shortLang}` : framework;
  }
  return trimmed;
}

export function edgeColor(kind: string, kinds?: readonly string[]): EdgeVisualStyle {
  const effectiveKind = kind === "bundle" && kinds && kinds.length === 1 ? kinds[0]! : kind;
  switch (effectiveKind) {
    case "bundle":
      return { stroke: "#64748b", hoverStroke: "#4f46e5" };
    case "call":
      return { stroke: "#4f46e5", hoverStroke: "#2563eb" };
    case "depends":
      return { stroke: "#0284c7", hoverStroke: "#06b6d4" };
    case "publish":
    case "consume":
      return { stroke: "#7c3aed", hoverStroke: "#c026d3", dash: [6, 4] };
    case "read":
    case "write":
      return { stroke: "#0d9488", hoverStroke: "#10b981" };
    case "unresolved_call":
      return { stroke: "#d97706", hoverStroke: "#f59e0b", dash: [3, 4] };
    default:
      return { stroke: "#64748b", hoverStroke: "#3b82f6" };
  }
}

export function uniqueKindDotColors(kinds: readonly string[]): string[] {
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

/**
 * Single-system third-party externals belong inside their owning system (e.g. banks under Finance, tax providers under Tax).
 * Multi-system third-party externals whose callers all live within one domain (or sub-domain) belong inside that lowest common ancestor domain.
 * Truly cross-domain externals stay at the top-level external layer.
 */
export function computeExclusiveExternals(
  externals: readonly MapExternal[],
  systems: readonly CanvasSystem[],
  edges: readonly MapEdge[],
  getDomainAncestors: (domId: string) => readonly string[],
): ExclusiveExternalsInfo {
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
    if (e.kind === "observed") continue;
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
  const ownerSystemByExternal = new Map<string, string>();
  const ownerDomainByExternal = new Map<string, string>();
  for (const ext of externals) {
    if (ext.external.boundary !== "third_party") continue;
    const callers = callersByExt.get(ext.id);
    if (!callers || callers.size === 0) continue;
    if (callers.size === 1) {
      const [ownerSysId] = callers;
      if (ownerSysId) {
        ownerSystemByExternal.set(ext.id, ownerSysId);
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
        }
      }
    }
  }
  return { ownerDomainByExternal, ownerSystemByExternal };
}

export function buildVisibleGraphModel(params: BuildVisibleGraphParams): VisibleGraphModel {
  const {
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
  } = params;

  const spaceLikeForStores = { systems, evidence } as SpacePayload;

  const incomingCountByComp = new Map<string, Set<string>>();
  const connectedEntityIds = new Set<string>();
  for (const e of edges) {
    if (e.kind === "observed") continue;
    let s = incomingCountByComp.get(e.to);
    if (!s) {
      s = new Set();
      incomingCountByComp.set(e.to, s);
    }
    s.add(e.from);
    connectedEntityIds.add(e.from);
    connectedEntityIds.add(e.to);
  }

  const exclusiveBySystem = new Map<string, MapExternal[]>();
  const exclusiveByDomain = new Map<string, MapExternal[]>();
  for (const ext of externals) {
    const ownerSysId = exclusiveExternals.ownerSystemByExternal.get(ext.id);
    if (ownerSysId) {
      let list = exclusiveBySystem.get(ownerSysId);
      if (!list) {
        list = [];
        exclusiveBySystem.set(ownerSysId, list);
      }
      list.push(ext);
    }
    const ownerDomId = exclusiveExternals.ownerDomainByExternal.get(ext.id);
    if (ownerDomId) {
      let list = exclusiveByDomain.get(ownerDomId);
      if (!list) {
        list = [];
        exclusiveByDomain.set(ownerDomId, list);
      }
      list.push(ext);
    }
  }

  const metaById = new Map<string, GraphNodeMeta>();
  const compToVisible = new Map<string, string>();
  const dockedOwnerById = new Map<string, string>();
  const elkChildren: ElkNodeInput[] = [];
  let hiddenSupportCount = 0;

  const domainFocus = focusScope?.kind === "domain" ? focusScope : null;
  const systemFocus = focusScope?.kind === "system" ? focusScope : null;
  const unitFocus = focusScope?.kind === "unit" ? focusScope : null;

  const scopedSystems = focusScope
    ? systems.filter((s) => focusScope.visibleSystemIds.has(s.id))
    : systems;

  const domainContainerSystems = domainFocus
    ? scopedSystems.filter((s) => domainFocus.ownedSystemIds.has(s.id))
    : scopedSystems;

  const hasExplicitDomain = domainContainerSystems.some((s) => Boolean(s.system.domain));
  const distinctDirectDomains = new Set(domainContainerSystems.map((s) => s.system.domain ?? "domain:general"));
  const activeDomainIds = new Set<string>();
  if (domainFocus) {
    activeDomainIds.add(domainFocus.id);
    for (const domId of distinctDirectDomains) {
      for (const anc of getDomainAncestors(domId)) {
        if (domainFocus.focusedDomainIds.has(anc)) activeDomainIds.add(anc);
      }
    }
    // Also include declared sub-domains under the focused domain even if empty
    for (const d of domains ?? []) {
      if (domainFocus.focusedDomainIds.has(d.id) && d.parent && domainFocus.focusedDomainIds.has(d.parent)) {
        activeDomainIds.add(d.id);
      }
    }
  } else if (!focusScope) {
    for (const domId of distinctDirectDomains) {
      for (const anc of getDomainAncestors(domId)) activeDomainIds.add(anc);
    }
  }
  const useDomainContainers = Boolean(domainFocus) || (!focusScope && (activeDomainIds.size > 1 || (activeDomainIds.size === 1 && hasExplicitDomain)));
  const canCollapseDomains = useDomainContainers && activeDomainIds.size > 1;
  const domainChildrenMap = new Map<string, ElkNodeInput[]>();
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
      if (parent && activeDomainIds.has(parent) && (!domainFocus || domId !== domainFocus.id)) {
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
      if (domainFocus && !activeDomainIds.has(anc)) continue;
      if (domainFocus && anc === domainFocus.id) continue;
      if (!expandedDomains.has(anc)) return anc;
    }
    return null;
  };

  const domainChainCrumbsCache = new Map<string, readonly HierarchyCrumb[]>();
  const getDomainChainCrumbs = (domId: string): readonly HierarchyCrumb[] => {
    const cached = domainChainCrumbsCache.get(domId);
    if (cached) return cached;
    const ordered = [...getDomainAncestors(domId)].reverse();
    const crumbs: HierarchyCrumb[] = ordered.map((id, idx) => ({
      id,
      title: getDomainLabel(id),
      tier: idx === 0 ? "domain" : "sub-domain",
    }));
    domainChainCrumbsCache.set(domId, crumbs);
    return crumbs;
  };

  const isExtVisible = (ext: MapExternal) => {
    if (ext.external.boundary !== "third_party") return showInternalEdges;
    return ext.external.role === "infrastructure" ? showInfraExternals : showBusinessExternals;
  };

  for (const sys of scopedSystems) {
    const isOwnedInDomainFocus = Boolean(domainFocus && domainFocus.ownedSystemIds.has(sys.id));
    const isNeighborInFocus = Boolean(focusScope && !focusScope.ownedSystemIds.has(sys.id));
    const domId = sys.system.domain ?? "domain:general";

    const sysExclusiveExts = (exclusiveBySystem.get(sys.id) ?? []).filter(isExtVisible);

    // In domain focus, keep neighbor domains collapsed instead of exploding them into individual systems
    if (domainFocus && isNeighborInFocus) {
      const rolledNeighborDom = domainFocus.neighborDomainBySystem?.get(sys.id);
      if (rolledNeighborDom) {
        compToVisible.set(sys.id, rolledNeighborDom);
        for (const c of sys.components) compToVisible.set(c.id, rolledNeighborDom);
        for (const s of sys.stores) compToVisible.set(s.id, rolledNeighborDom);
        for (const t of sys.topics) compToVisible.set(t.id, rolledNeighborDom);
        for (const ex of sysExclusiveExts) compToVisible.set(ex.id, rolledNeighborDom);
        continue;
      }
    }

    const inDomainContainer = useDomainContainers && (!domainFocus || isOwnedInDomainFocus);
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
    const isFocusedUnitOwner = Boolean(unitFocus && unitFocus.unitOwnerSystemId === sys.id);
    const isExpanded =
      hasLoadedChildren &&
      (isFocusedUnitOwner ||
        (Boolean(systemFocus) && systemFocus!.id === sys.id) ||
        ((!focusScope || isOwnedInDomainFocus) && expandedSystems.has(sys.id)));
    const dataCount = storeCount + topicCount;
    const sysDiff = diffByEntity?.get(sys.id);
    const otherOrgSys = isOtherOrgDomain(domId);
    const sysLineage = sys.system.domain ? getDomainChainCrumbs(domId) : undefined;
    const innerLineage: readonly HierarchyCrumb[] = [
      ...(sysLineage ?? []),
      { id: sys.id, title: sys.system.name, tier: "system" },
    ];

    metaById.set(sys.id, {
      id: sys.id,
      kind: "system",
      title: sys.system.name,
      subtitle: sys.system.purpose,
      mapped: sys.system.mapped,
      isOtherOrg: otherOrgSys,
      parentId: inDomainContainer ? domId : undefined,
      parentTitle: sys.system.domain ? getDomainLabel(domId) : undefined,
      lineage: sysLineage,
      badge: sys.system.mapped
        ? otherOrgSys
          ? "other org"
          : !inDomainContainer && sys.system.domain
            ? getDomainLabel(sys.system.domain)
            : undefined
        : "unscanned",
      countText: sys.system.mapped
        ? [
            componentCount > 0 ? plural(componentCount, "component") : "0 components",
            dataCount > 0 ? `${dataCount} data` : "",
            sysExclusiveExts.length > 0 ? `${sysExclusiveExts.length} ext` : "",
          ]
            .filter(Boolean)
            .join(" · ")
        : otherOrgSys
          ? "other org system"
          : "org system",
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
      const sysNode: ElkNodeInput = {
        id: sys.id,
        width: 272,
        height: 124,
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
      const innerChildren: ElkNodeInput[] = [];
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
        ownerId: string = sys.id,
        ownerTitle: string = sys.system.name,
      ): { meta: GraphNodeMeta; width: number; height: number } => {
        const cDiff = diffByEntity?.get(c.id);
        const projected = "api_count" in c;
        let apiCount = projected ? c.api_count : 0;
        if (!projected) {
          const richEps = buildRichEndpoints(
            c.contracts.interfaces ?? [],
            c.contracts.schemas ?? [],
            componentCodeInfo?.[c.id]?.matched_surfaces ?? [],
            c.component.triage ?? [],
          );
          apiCount = richEps.filter((e) => !e.triageDisposition).length || richEps.length;
        }
        const handlerCount = projected ? c.handler_count : c.handlers.handlers.length;
        const pkgStruct = componentCodeInfo?.[c.id]?.package_structure;
        const zoneCount = projected ? c.zone_count : c.orientation?.zones?.length ?? 0;
        const exportCount = projected ? c.export_count : c.component.public_modules?.length ?? 0;
        const dependencyCount = projected ? c.dependency_count : c.component.depends_on?.length ?? 0;
        const usedByCount = incomingCountByComp.get(c.id)?.size ?? 0;

        const shortTech = compactTechBadge(c.component.tech);
        const badge = usedByCount >= 3 ? `used by ${usedByCount}` : shortTech;

        const footprintParts: string[] = [];
        if (c.component.kind === "module") {
          if (zoneCount > 0) footprintParts.push(plural(zoneCount, "zone"));
          if (pkgStruct && pkgStruct.source_files > 0) footprintParts.push(plural(pkgStruct.source_files, "file"));
          if (footprintParts.length === 0 && exportCount > 0) footprintParts.push(plural(exportCount, "export"));
          if (dependencyCount > 0 && footprintParts.length < 2) footprintParts.push(plural(dependencyCount, "dep"));
        } else if (apiCount > 0 || handlerCount > 0) {
          if (apiCount > 0) footprintParts.push(plural(apiCount, "API"));
          if (handlerCount > 0) footprintParts.push(plural(handlerCount, "handler"));
        } else if (pkgStruct && pkgStruct.source_files > 0) {
          footprintParts.push(plural(pkgStruct.source_files, "file"));
        } else if (badge !== shortTech && shortTech) {
          footprintParts.push(shortTech);
        }
        const footprintText = footprintParts.join(" · ");

        const subtitle =
          c.component.does?.trim() ||
          (badge !== shortTech && c.component.tech ? c.component.tech : "");

        const meta: GraphNodeMeta = {
          id: c.id,
          kind: c.component.kind,
          title: c.component.name,
          subtitle,
          badge,
          countText: footprintText,
          parentId: ownerId,
          parentTitle: ownerTitle,
          lineage: innerLineage,
          docked: docked.length > 0 ? docked : undefined,
          diffKind: cDiff,
        };
        const height = 112 + (docked.length > 0 ? 10 + docked.length * 24 : 0);
        return { meta, width: docked.length > 0 ? 268 : 252, height };
      };

      const unitFilter = isFocusedUnitOwner ? unitFocus?.unitVisibleInternalIds : undefined;
      const grouping = (compactInfra || isFocusedUnitOwner) ? computeSystemGrouping(sys, edges, { hideLibraries }) : null;
      const compById = new Map(sys.components.map((c) => [c.id, c]));

      if (grouping) {
        // 1. Conceptual service units (explicit `group` or deterministic listener+DB+reader)
        for (const unit of grouping.units) {
          if (unitFilter && !unitFilter.has(unit.id)) continue;
          const isThisUnitFocused = isFocusedUnitOwner && unitFocus?.id === unit.id;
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
              parentId: sys.id,
              parentTitle: sys.system.name,
              lineage: innerLineage,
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
            const unitChildren: ElkNodeInput[] = [];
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
              const built = buildComponentMeta(m, mDocked, unit.id, unit.name);
              metaById.set(m.id, built.meta);
              unitChildren.push({ id: m.id, width: built.width, height: built.height });
            }
            metaById.set(unit.id, {
              id: unit.id,
              kind: "unit",
              title: unit.name,
              subtitle: memberNames,
              badge: plural(members.length, "repo"),
              parentId: sys.id,
              parentTitle: sys.system.name,
              lineage: innerLineage,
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
          parentId: sys.id,
          parentTitle: sys.system.name,
          lineage: innerLineage,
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
        const msgCount = "message_count" in t ? t.message_count : t.messages?.length ?? 0;
        metaById.set(t.id, {
          id: t.id,
          kind: "topic",
          title: t.name,
          subtitle: `${t.form}${t.tech ? ` · ${t.tech}` : ""}`,
          badge: msgCount > 0 ? plural(msgCount, "msg") : undefined,
          parentId: sys.id,
          parentTitle: sys.system.name,
          lineage: innerLineage,
          diffKind: diffByEntity?.get(t.id),
        });
        innerChildren.push({
          id: t.id,
          width: 236,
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
      const expandedSysNode: ElkNodeInput = {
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
        ...(exclusiveByDomain.get(domId) ?? []).filter(isExtVisible),
      ];
      for (const childDomId of childDomainsByParent.get(domId) ?? []) {
        result.push(...getDescendantDomainExts(childDomId));
      }
      descDomainExtsCache.set(domId, result);
      return result;
    };

    const buildDomainNode = (domId: string, depth: number): ElkNodeInput => {
      const childDomIds = childDomainsByParent.get(domId) ?? [];
      const directSysNodes = domainChildrenMap.get(domId) ?? [];
      const descSystems = getDescendantSystems(domId);
      const domExclusiveExts = (exclusiveByDomain.get(domId) ?? []).filter(
        (ex) => isExtVisible(ex) && (!domainFocus || domainFocus.visibleExternalIds.has(ex.id)),
      );
      const isDomFocused = Boolean(domainFocus && domId === domainFocus.id);
      const isDomExpanded = isDomFocused || !canCollapseDomains || expandedDomains.has(domId);

      if (!isDomExpanded) {
        compToVisible.set(domId, domId);
        for (const childDomId of childDomIds) compToVisible.set(childDomId, domId);
        for (const ex of getDescendantDomainExts(domId)) compToVisible.set(ex.id, domId);
        const domTitle = getDomainLabel(domId);
        const totalComps = descSystems.reduce((sum, s) => sum + systemCounts(s).components, 0);
        const previewItems = childDomIds.length > 0
          ? childDomIds.map((cid) => getDomainLabel(cid))
          : descSystems.map((s) => s.system.name);
        const previewNames = previewItems.slice(0, 3);
        const more = previewItems.length > 3 ? ` +${previewItems.length - 3}` : "";
        const rawPreviewSubtitle = `${previewNames.join(" · ")}${more}`;
        const domSubtitle =
          childDomIds.length === 0 &&
          descSystems.length === 1 &&
          descSystems[0]!.system.name.trim().toLowerCase() === domTitle.trim().toLowerCase()
            ? (descSystems[0]!.system.purpose ?? "")
            : rawPreviewSubtitle;
        // Keep domain footer to at most 2 crisp metrics so it never clips next to Focus/Expand
        const countParts: string[] = [];
        if (childDomIds.length > 0) {
          countParts.push(plural(childDomIds.length, "sub-domain"));
          countParts.push(plural(descSystems.length, "system"));
        } else {
          countParts.push(plural(descSystems.length, "system"));
          if (totalComps > 0) countParts.push(plural(totalComps, "component"));
        }

        const otherOrg = isOtherOrgDomain(domId);
        const domChain = getDomainChainCrumbs(domId);
        const domParentCrumb = domChain.length > 1 ? domChain[domChain.length - 2] : undefined;
        metaById.set(domId, {
          id: domId,
          kind: "domain",
          title: domTitle,
          subtitle: domSubtitle,
          countText: countParts.join(" · "),
          badge: depth > 0 ? "sub-domain" : undefined,
          parentId: domParentCrumb?.id,
          parentTitle: domParentCrumb?.title,
          lineage: domChain.length > 1 ? domChain.slice(0, -1) : undefined,
          expandable: true,
          expanded: false,
          focusable: true,
          isDomain: true,
          isOtherOrg: otherOrg,
          domainDepth: depth,
        });
        return {
          id: domId,
          width: depth === 0 && childDomIds.length > 0 ? 304 : 284,
          height: 132,
        };
      }

      compToVisible.set(domId, domId);
      const domExtNodes: ElkNodeInput[] = [];
      for (const ex of domExclusiveExts) {
        compToVisible.set(ex.id, ex.id);
        metaById.set(ex.id, {
          id: ex.id,
          kind: "external",
          externalBoundary: "third_party",
          title: ex.external.name,
          subtitle: ex.external.summary,
          badge: ex.external.vendor || "3rd party",
          parentId: domId,
          parentTitle: getDomainLabel(domId),
          lineage: getDomainChainCrumbs(domId),
        });
        domExtNodes.push({
          id: ex.id,
          width: 220,
          height: 104,
        });
      }
      const nestedChildren: ElkNodeInput[] = [
        ...childDomIds.map((cid) => buildDomainNode(cid, depth + 1)),
        ...directSysNodes,
        ...domExtNodes,
      ];
      const totalDescComps = descSystems.reduce((sum, s) => sum + systemCounts(s).components, 0);
      const subParts: string[] = [];
      if (childDomIds.length > 0) subParts.push(plural(childDomIds.length, "sub-domain"));
      subParts.push(plural(descSystems.length, "system"));
      if (childDomIds.length === 0 && totalDescComps > 0) {
        subParts.push(plural(totalDescComps, "component"));
      }

      const otherOrg = isOtherOrgDomain(domId);
      const domChain = getDomainChainCrumbs(domId);
      const domParentCrumb = domChain.length > 1 ? domChain[domChain.length - 2] : undefined;
      metaById.set(domId, {
        id: domId,
        kind: "domain",
        title: getDomainLabel(domId),
        subtitle: subParts.join(" · "),
        badge: otherOrg ? "other org" : undefined,
        parentId: domParentCrumb?.id,
        parentTitle: domParentCrumb?.title,
        lineage: domChain.length > 1 ? domChain.slice(0, -1) : undefined,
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
    if (domainFocus && domainFocus.neighborDomainIds && domainFocus.neighborDomainIds.size > 0) {
      const orderedNeighbors: string[] = [];
      const seenNbr = new Set<string>();
      for (const d of domains ?? []) {
        if (domainFocus.neighborDomainIds.has(d.id) && !seenNbr.has(d.id)) {
          seenNbr.add(d.id);
          orderedNeighbors.push(d.id);
        }
      }
      for (const id of domainFocus.neighborDomainIds) {
        if (!seenNbr.has(id)) {
          seenNbr.add(id);
          orderedNeighbors.push(id);
        }
      }

      for (const nbrDomId of orderedNeighbors) {
        compToVisible.set(nbrDomId, nbrDomId);
        for (const [extDomId, exts] of exclusiveByDomain.entries()) {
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
        const nbrDomTitle = getDomainLabel(nbrDomId);
        const totalComps = nbrSystems.reduce((sum, s) => sum + systemCounts(s).components, 0);
        const previewItems = nbrChildDoms.length > 0
          ? nbrChildDoms.map((cid) => getDomainLabel(cid))
          : nbrSystems.map((s) => s.system.name);
        const previewNames = previewItems.slice(0, 3);
        const more = previewItems.length > 3 ? ` +${previewItems.length - 3}` : "";
        const rawNbrSubtitle = `${previewNames.join(" · ")}${more}`;
        const nbrSubtitle =
          nbrChildDoms.length === 0 &&
          nbrSystems.length === 1 &&
          nbrSystems[0]!.system.name.trim().toLowerCase() === nbrDomTitle.trim().toLowerCase()
            ? (nbrSystems[0]!.system.purpose ?? "")
            : rawNbrSubtitle;
        const countParts: string[] = [];
        if (nbrChildDoms.length > 0) {
          countParts.push(plural(nbrChildDoms.length, "sub-domain"));
          countParts.push(plural(nbrSystems.length, "system"));
        } else {
          countParts.push(plural(nbrSystems.length, "system"));
          if (totalComps > 0) countParts.push(plural(totalComps, "component"));
        }
        const isSubDom = Boolean(getDomainParent(nbrDomId));
        const otherOrg = isOtherOrgDomain(nbrDomId);
        const nbrChain = getDomainChainCrumbs(nbrDomId);
        const nbrParentCrumb = nbrChain.length > 1 ? nbrChain[nbrChain.length - 2] : undefined;

        metaById.set(nbrDomId, {
          id: nbrDomId,
          kind: "domain",
          title: nbrDomTitle,
          subtitle: nbrSubtitle,
          countText: countParts.join(" · "),
          badge: isSubDom ? "sub-domain" : undefined,
          parentId: nbrParentCrumb?.id,
          parentTitle: nbrParentCrumb?.title,
          lineage: nbrChain.length > 1 ? nbrChain.slice(0, -1) : undefined,
          expandable: false,
          expanded: false,
          focusable: true,
          isDomain: true,
          isOtherOrg: otherOrg,
          domainDepth: isSubDom ? 1 : 0,
        });
        elkChildren.push({
          id: nbrDomId,
          width: !isSubDom && nbrChildDoms.length > 0 ? 304 : 284,
          height: 132,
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
  const visibleExternals = focusScope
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

  const elkEdges: ElkEdgeInput[] = visibleEdges.map((e) => ({
    id: e.id,
    sources: [e.src] as [string],
    targets: [e.dst] as [string],
    kind: e.kind,
    label: e.label,
    count: e.count,
    pairKey: e.pairKey,
    isBundle: e.isBundle,
    bidirectional: e.bidirectional,
    kinds: e.kinds,
    kindCounts: e.kindCounts,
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
}

const EDGE_BOUNDS_MARGIN = 16;
const LABEL_GRID_CELL = 256;

export function prepareEdges(
  nodes: readonly PositionedNode[],
  routedEdges: readonly PositionedEdge[],
): PreparedEdge[] {
  const nodeCount = nodes.length;
  const allObstacles: LabelObstacle[] = new Array(nodeCount);
  const grid = new Map<number, number[]>();

  const insertObstacle = (idx: number, rect: LabelObstacle) => {
    const x0 = Math.floor(rect.x / LABEL_GRID_CELL);
    const x1 = Math.floor((rect.x + rect.width) / LABEL_GRID_CELL);
    const y0 = Math.floor(rect.y / LABEL_GRID_CELL);
    const y1 = Math.floor((rect.y + rect.height) / LABEL_GRID_CELL);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const key = (cx << 16) ^ (cy & 0xffff);
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [idx];
          grid.set(key, bucket);
        } else {
          bucket.push(idx);
        }
      }
    }
  };

  for (let i = 0; i < nodeCount; i++) {
    const node = nodes[i]!;
    const rect: LabelObstacle = {
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.isContainer ? containerHeaderHeight(node) : node.height,
    };
    allObstacles[i] = rect;
    insertObstacle(i, rect);
  }

  let seenStamp = new Int32Array(Math.max(64, nodeCount + routedEdges.length + 8));
  let stamp = 0;
  const localCountObs: LabelObstacle[] = [];
  const localNodeObs: LabelObstacle[] = [];

  return routedEdges.map((edge) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < edge.points.length; i++) {
      const pt = edge.points[i]!;
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }

    const count = edge.count ?? 1;
    const dotColors = edge.isBundle && edge.kinds.length > 1 ? uniqueKindDotColors(edge.kinds) : undefined;
    const dotsExtraW = dotColors ? Math.min(4, dotColors.length) * 7 + 6 : 0;
    const countText = String(count);
    const countSize = { width: Math.max(28, countText.length * 7 + 12 + dotsExtraW), height: 18 };
    const needCountLabel = count > 1 || edge.isBundle;

    const inspectText = formatEdgeHoverLabel(edge);
    const inspectSize = { width: Math.max(62, Math.ceil(inspectText.length * 6.3 + 18)), height: 20 };

    // Collect only obstacles near the actual polyline segments (not the giant bounding box!)
    localCountObs.length = 0;
    localNodeObs.length = 0;
    if (edge.points.length >= 2 && Number.isFinite(minX)) {
      if (allObstacles.length >= seenStamp.length) {
        seenStamp = new Int32Array(allObstacles.length * 2);
        stamp = 0;
      }
      stamp += 1;
      const padX = Math.max(countSize.width, inspectSize.width) * 0.5 + 8;
      const padY = 20;
      for (let s = 0; s < edge.points.length - 1; s++) {
        const a = edge.points[s]!;
        const b = edge.points[s + 1]!;
        const sMinX = (a.x < b.x ? a.x : b.x) - padX;
        const sMaxX = (a.x > b.x ? a.x : b.x) + padX;
        const sMinY = (a.y < b.y ? a.y : b.y) - padY;
        const sMaxY = (a.y > b.y ? a.y : b.y) + padY;
        const gx0 = Math.floor(sMinX / LABEL_GRID_CELL);
        const gx1 = Math.floor(sMaxX / LABEL_GRID_CELL);
        const gy0 = Math.floor(sMinY / LABEL_GRID_CELL);
        const gy1 = Math.floor(sMaxY / LABEL_GRID_CELL);
        for (let cx = gx0; cx <= gx1; cx++) {
          for (let cy = gy0; cy <= gy1; cy++) {
            const bucket = grid.get((cx << 16) ^ (cy & 0xffff));
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k++) {
              const idx = bucket[k]!;
              if (seenStamp[idx] === stamp) continue;
              seenStamp[idx] = stamp;
              const obs = allObstacles[idx]!;
              localCountObs.push(obs);
              if (idx < nodeCount) localNodeObs.push(obs);
            }
          }
        }
      }
    }

    const countPoint = needCountLabel ? placeEdgeLabel(edge.points, countSize, localCountObs) : undefined;
    const countLabel: PositionedLabel | undefined = countPoint && { ...countPoint, ...countSize, text: countText };
    if (countLabel) {
      const labelRect: LabelObstacle = {
        x: countLabel.x - countLabel.width / 2,
        y: countLabel.y - countLabel.height / 2,
        width: countLabel.width,
        height: countLabel.height,
      };
      const newIdx = allObstacles.length;
      allObstacles.push(labelRect);
      insertObstacle(newIdx, labelRect);
    }

    // Hover spotlights a single edge, so its wider label only needs to avoid the nodes.
    const inspectPoint = placeEdgeLabel(edge.points, inspectSize, localNodeObs);
    const inspectLabel: PositionedLabel | undefined = inspectPoint && { ...inspectPoint, ...inspectSize, text: inspectText };

    if (countLabel) {
      const halfW = countLabel.width / 2;
      const halfH = countLabel.height / 2;
      if (countLabel.x - halfW < minX) minX = countLabel.x - halfW;
      if (countLabel.y - halfH < minY) minY = countLabel.y - halfH;
      if (countLabel.x + halfW > maxX) maxX = countLabel.x + halfW;
      if (countLabel.y + halfH > maxY) maxY = countLabel.y + halfH;
    }

    if (inspectLabel) {
      const halfW = inspectLabel.width / 2;
      const halfH = inspectLabel.height / 2;
      if (inspectLabel.x - halfW < minX) minX = inspectLabel.x - halfW;
      if (inspectLabel.y - halfH < minY) minY = inspectLabel.y - halfH;
      if (inspectLabel.x + halfW > maxX) maxX = inspectLabel.x + halfW;
      if (inspectLabel.y + halfH > maxY) maxY = inspectLabel.y + halfH;
    }

    if (minX === Infinity) {
      minX = 0;
      minY = 0;
      maxX = 0;
      maxY = 0;
    } else {
      minX -= EDGE_BOUNDS_MARGIN;
      minY -= EDGE_BOUNDS_MARGIN;
      maxX += EDGE_BOUNDS_MARGIN;
      maxY += EDGE_BOUNDS_MARGIN;
    }

    return {
      edge,
      edgeSelId: edgeSelectionId(edge),
      style: edgeColor(edge.kind, edge.kinds),
      dotColors,
      countLabel,
      inspectLabel,
      minX,
      minY,
      maxX,
      maxY,
    };
  });
}
