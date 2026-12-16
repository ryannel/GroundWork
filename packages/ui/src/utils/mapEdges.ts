import type { MapEdge } from "@groundwork/schema";

export type EdgeLayer = "sync" | "async" | "data" | "depends" | "unresolved";
export type ConnectionMode = "grouped" | "detailed";

export function edgeLayerOf(kind: string): EdgeLayer | null {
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

export function canonicalPairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export interface EdgeKindCount {
  readonly kind: string;
  readonly count: number;
}

export interface VisibleEdge {
  readonly id: string;
  readonly src: string;
  readonly dst: string;
  readonly kind: string;
  readonly label?: string;
  readonly count: number;
  readonly pairKey: string;
  readonly isBundle: boolean;
  readonly bidirectional: boolean;
  readonly kinds: readonly string[];
  readonly kindCounts: readonly EdgeKindCount[];
  readonly subEdgeCount: number;
  readonly canExpand: boolean;
  readonly canCollapse: boolean;
}

export interface BuildVisibleEdgesOptions {
  readonly edges: readonly MapEdge[];
  readonly compToVisible: ReadonlyMap<string, string>;
  readonly hiddenEdgeLayers: ReadonlySet<EdgeLayer>;
  readonly directDepsOnly: boolean;
  readonly connectionMode: ConnectionMode;
  readonly expandedEdgePairs: ReadonlySet<string>;
}

export interface BuildVisibleEdgesResult {
  readonly visibleEdges: readonly VisibleEdge[];
  readonly layerCounts: Readonly<Record<EdgeLayer, number>>;
  readonly bundledPairCount: number;
  readonly selectivelyExpandedPairCount: number;
}

const KIND_ORDER: Record<string, number> = {
  call: 0,
  publish: 1,
  consume: 2,
  read: 3,
  write: 4,
  depends: 5,
  unresolved_call: 6,
};

function sortKinds(kinds: Iterable<string>): string[] {
  return [...new Set(kinds)].sort((a, b) => (KIND_ORDER[a] ?? 99) - (KIND_ORDER[b] ?? 99) || a.localeCompare(b));
}

export function formatEdgeKindCount(kind: string, count: number): string {
  switch (kind) {
    case "call":
      return count === 1 ? "1 call" : `${count} calls`;
    case "unresolved_call":
      return `${count} unresolved`;
    case "publish":
      return `${count} publish`;
    case "consume":
      return `${count} consume`;
    case "read":
      return count === 1 ? "1 read" : `${count} reads`;
    case "write":
      return count === 1 ? "1 write" : `${count} writes`;
    case "depends":
      return `${count} depends`;
    default:
      return `${count} ${kind}`;
  }
}

export function formatEdgeHoverLabel(edge: {
  readonly isBundle: boolean;
  readonly kind: string;
  readonly count?: number;
  readonly kinds: readonly string[];
  readonly kindCounts?: readonly EdgeKindCount[];
}): string {
  const count = edge.count ?? 1;
  if (edge.isBundle) {
    if (edge.kindCounts && edge.kindCounts.length > 0) {
      const maxParts = 3;
      const shown = edge.kindCounts.slice(0, maxParts).map((kc) => formatEdgeKindCount(kc.kind, kc.count));
      const remaining = edge.kindCounts.length - shown.length;
      return remaining > 0 ? `${shown.join(" · ")} · +${remaining} more` : shown.join(" · ");
    }
    return edge.kinds.length > 1
      ? `${count} · ${edge.kinds.join(", ")}`
      : formatEdgeKindCount(edge.kinds[0] ?? edge.kind, count);
  }
  return formatEdgeKindCount(edge.kind, count);
}

export function buildVisibleEdges({
  edges,
  compToVisible,
  hiddenEdgeLayers,
  directDepsOnly,
  connectionMode,
  expandedEdgePairs,
}: BuildVisibleEdgesOptions): BuildVisibleEdgesResult {
  const layerCounts: Record<EdgeLayer, number> = {
    sync: 0,
    async: 0,
    data: 0,
    depends: 0,
    unresolved: 0,
  };

  // Deduplicate visible edges by (src, dst, kind) and track rolled-up counts
  const edgeByKey = new Map<string, { src: string; dst: string; kind: string; label?: string; count: number }>();
  const countedByLayerKey = new Set<string>();

  for (const e of edges) {
    // Partial scanner-inferred `observed` connections belong on the Gaps page and service dependency views, not map lines/pills
    if (e.kind === "observed") continue;
    // When a module is docked as a library chip, don't fallback to system-level self-loops or dangling edges
    if (e.kind === "depends" && !compToVisible.has(e.to)) continue;
    const src = compToVisible.get(e.from) ?? compToVisible.get(e.from_system);
    const dst = compToVisible.get(e.to) ?? (e.to_system ? compToVisible.get(e.to_system) : undefined);
    if (!src || !dst || src === dst) continue;

    const layer = edgeLayerOf(e.kind);
    if (layer) {
      const layerCountKey = `${src}|${dst}|${e.kind}`;
      if (!countedByLayerKey.has(layerCountKey)) {
        countedByLayerKey.add(layerCountKey);
        layerCounts[layer] += 1;
      }
      if (hiddenEdgeLayers.has(layer)) continue;
    }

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

  // Group typed directed edges by canonical undirected node pair
  const pairGroups = new Map<string, typeof mergedEdges>();
  for (const e of mergedEdges) {
    const pKey = canonicalPairKey(e.src, e.dst);
    let group = pairGroups.get(pKey);
    if (!group) {
      group = [];
      pairGroups.set(pKey, group);
    }
    group.push(e);
  }

  const visibleEdges: VisibleEdge[] = [];
  let bundledPairCount = 0;
  let selectivelyExpandedPairCount = 0;
  let idx = 0;

  for (const [pairKey, items] of pairGroups) {
    const isMulti = items.length > 1;
    const isSelectivelyExpanded = connectionMode === "grouped" && isMulti && expandedEdgePairs.has(pairKey);
    const shouldExpand = connectionMode === "detailed" || !isMulti || isSelectivelyExpanded;

    if (shouldExpand) {
      if (isSelectivelyExpanded) selectivelyExpandedPairCount += 1;
      for (const item of items) {
        visibleEdges.push({
          id: `e_${idx++}`,
          src: item.src,
          dst: item.dst,
          kind: item.kind,
          label: item.label,
          count: item.count,
          pairKey,
          isBundle: false,
          bidirectional: false,
          kinds: [item.kind],
          kindCounts: [{ kind: item.kind, count: item.count }],
          subEdgeCount: 1,
          canExpand: false,
          canCollapse: isSelectivelyExpanded,
        });
      }
    } else {
      bundledPairCount += 1;
      const first = items[0]!;
      const hasForward = items.some((e) => e.src === first.src && e.dst === first.dst);
      const hasReverse = items.some((e) => e.src === first.dst && e.dst === first.src);
      const bidirectional = hasForward && hasReverse;
      const kinds = sortKinds(items.map((e) => e.kind));
      const countByKind = new Map<string, number>();
      for (const item of items) {
        countByKind.set(item.kind, (countByKind.get(item.kind) ?? 0) + item.count);
      }
      const kindCounts: EdgeKindCount[] = kinds.map((kind) => ({
        kind,
        count: countByKind.get(kind) ?? 0,
      }));
      const totalCount = items.reduce((sum, e) => sum + e.count, 0);

      visibleEdges.push({
        id: `e_${idx++}`,
        src: first.src,
        dst: first.dst,
        kind: "bundle",
        label: kinds.length > 1 ? `${kinds.length} types` : first.kind,
        count: totalCount,
        pairKey,
        isBundle: true,
        bidirectional,
        kinds,
        kindCounts,
        subEdgeCount: items.length,
        canExpand: true,
        canCollapse: false,
      });
    }
  }

  return { visibleEdges, layerCounts, bundledPairCount, selectivelyExpandedPairCount };
}
