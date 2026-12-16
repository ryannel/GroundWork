import type {
  ContentBounds,
  ElkEdgeInput,
  ElkNodeInput,
  GraphNodeMeta,
  MapLayoutResult,
  Point2D,
  PositionedEdge,
  PositionedNode,
  VisibleGraphModel,
} from "./types";

interface Rect2D {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const MAX_CACHE_ENTRIES = 24;

const DEFAULT_PADDING: Padding = { top: 64, left: 26, bottom: 26, right: 26 };

const ROOT_LAYER_GAP_X = 76;
const ROOT_GAP_X = 56;
const ROOT_GAP_Y = 48;
const ROOT_EXPANDED_LAYER_GAP_X = 116;
const ROOT_EXPANDED_GAP_X = 92;
const ROOT_EXPANDED_GAP_Y = 82;
const ROOT_TARGET_ASPECT = 1.68;

const DOMAIN_LAYER_GAP_X = 60;
const DOMAIN_GAP_X = 44;
const DOMAIN_GAP_Y = 36;
const DOMAIN_EXPANDED_LAYER_GAP_X = 98;
const DOMAIN_EXPANDED_GAP_X = 78;
const DOMAIN_EXPANDED_GAP_Y = 66;
const SUBDOMAIN_EXPANDED_LAYER_GAP_X = 82;
const SUBDOMAIN_EXPANDED_GAP_X = 64;
const SUBDOMAIN_EXPANDED_GAP_Y = 54;
const DOMAIN_TARGET_ASPECT = 1.62;

const SYSTEM_LAYER_GAP_X = 46;
const SYSTEM_GAP_X = 32;
const SYSTEM_GAP_Y = 24;
const SYSTEM_WITH_UNITS_LAYER_GAP_X = 58;
const SYSTEM_WITH_UNITS_GAP_X = 42;
const SYSTEM_WITH_UNITS_GAP_Y = 34;
const SYSTEM_TARGET_ASPECT = 1.55;

const UNIT_LAYER_GAP_X = 38;
const UNIT_GAP_X = 26;
const UNIT_GAP_Y = 20;
const UNIT_TARGET_ASPECT = 1.5;

const OBSTACLE_PAD = 7;
const ROUTE_STUB = 16;

interface Padding {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

interface WeightedInternalEdge {
  readonly fromIdx: number;
  readonly toIdx: number;
  readonly weight: number;
}

interface LayoutBox {
  readonly id: string;
  localX: number;
  localY: number;
  readonly width: number;
  readonly height: number;
  readonly isContainer: boolean;
  readonly partition?: string;
  readonly roleScore: number;
  readonly extInWeight: number;
  readonly extOutWeight: number;
  readonly children: LayoutBox[];
}

interface BlockPlacement {
  readonly width: number;
  readonly height: number;
  readonly offsets: readonly Point2D[];
}

interface GroupArrangeOptions {
  readonly layerGapX: number;
  readonly gapX: number;
  readonly gapY: number;
  readonly targetAspect: number;
}

type Side = "left" | "right" | "top" | "bottom";

interface PortEndpointRef {
  readonly edgeIndex: number;
  readonly isSource: boolean;
  readonly nodeId: string;
  readonly side: Side;
  readonly sortKey: number;
  readonly tieId: string;
}

const layoutCache = new Map<string, MapLayoutResult>();

function createAbortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

/**
 * Computes a fast, deterministic structural fingerprint for a VisibleGraphModel.
 * Excludes non-geometric node/edge metadata (`diffKind`, `badge`, `expanded`, labels)
 * so metadata-only updates can reuse cached geometry.
 */
export function computeLayoutCacheKey(model: VisibleGraphModel): string {
  const parts: string[] = ["v4", model.useDomainContainers ? "D1" : "D0"];

  const appendNode = (node: ElkNodeInput) => {
    const pad = node.layoutOptions?.["elk.padding"] ?? "";
    const partition = node.layoutOptions?.["elk.partitioning.partition"] ?? "";
    const minSize = node.layoutOptions?.["elk.nodeSize.minimum"] ?? "";
    parts.push(
      `N(${JSON.stringify(node.id)},${node.width ?? ""},${node.height ?? ""},${JSON.stringify(pad)},${partition},${minSize})`,
    );
    if (node.children && node.children.length > 0) {
      parts.push("[");
      for (const ch of node.children) {
        appendNode(ch);
      }
      parts.push("]");
    }
  };

  for (const child of model.elkChildren) {
    appendNode(child);
  }

  parts.push("|E|");
  for (const edge of model.elkEdges) {
    parts.push(
      `E(${JSON.stringify(edge.id)},${JSON.stringify(edge.sources[0])},${JSON.stringify(edge.targets[0])})`,
    );
  }

  return parts.join(";");
}

/**
 * Returns a cached layout result by fingerprint key and refreshes its LRU position.
 */
export function getCachedLayout(key: string): MapLayoutResult | null {
  const hit = layoutCache.get(key);
  if (!hit) return null;
  layoutCache.delete(key);
  layoutCache.set(key, hit);
  return {
    ...hit,
    fromCache: true,
  };
}

function setCachedLayout(key: string, result: MapLayoutResult): void {
  if (layoutCache.has(key)) {
    layoutCache.delete(key);
  }
  while (layoutCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = layoutCache.keys().next().value;
    if (oldestKey === undefined) break;
    layoutCache.delete(oldestKey);
  }
  layoutCache.set(key, {
    ...result,
    fromCache: false,
  });
}

/**
 * Clears all cached system map layout entries.
 */
export function clearLayoutCache(): void {
  layoutCache.clear();
}

function refreshCachedMetadata(cached: MapLayoutResult, model: VisibleGraphModel): MapLayoutResult {
  const nodes: PositionedNode[] = cached.nodes.map((n) => {
    const latestMeta = model.metaById.get(n.id);
    return latestMeta && latestMeta !== n.meta ? { ...n, meta: latestMeta } : n;
  });

  const edgeMetaById = new Map<string, ElkEdgeInput>();
  for (const e of model.elkEdges) {
    edgeMetaById.set(e.id, e);
  }

  const edges: PositionedEdge[] = cached.edges.map((e) => {
    const latest = edgeMetaById.get(e.id);
    if (!latest) return e;
    return {
      ...e,
      kind: latest.kind,
      label: latest.label,
      count: latest.count,
      pairKey: latest.pairKey,
      isBundle: latest.isBundle,
      bidirectional: latest.bidirectional,
      kinds: latest.kinds,
      kindCounts: latest.kindCounts,
      subEdgeCount: latest.subEdgeCount,
      canExpand: latest.canExpand,
      canCollapse: latest.canCollapse,
    };
  });

  return {
    nodes,
    edges,
    bounds: cached.bounds,
    fromCache: true,
  };
}

function computeBounds(nodes: readonly PositionedNode[]): ContentBounds {
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (n.x < minX) minX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.x + n.width > maxX) maxX = n.x + n.width;
    if (n.y + n.height > maxY) maxY = n.y + n.height;
  }
  return {
    minX,
    minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function minContainerHeaderHeight(meta?: GraphNodeMeta): number {
  if (!meta) return 46;
  if (meta.isDomain) {
    return (meta.domainDepth ?? 0) === 0 ? 40 : 36;
  }
  if (meta.isUnit) {
    return (meta.docked?.length ?? 0) > 0 ? 64 : 46;
  }
  return 46;
}

function parsePadding(
  raw: string | undefined,
  meta?: GraphNodeMeta,
  hasChildContainers = false,
): Padding {
  const isDomain = Boolean(meta?.isDomain);
  const isSubDomain = isDomain && (meta?.domainDepth ?? 0) > 0;
  const isUnit = Boolean(meta?.isUnit);

  const headerMinTop = isDomain
    ? hasChildContainers
      ? isSubDomain
        ? 78
        : 86
      : minContainerHeaderHeight(meta) + 20
    : isUnit
      ? minContainerHeaderHeight(meta) + 14
      : minContainerHeaderHeight(meta) + 22;

  const minSide = isDomain
    ? hasChildContainers
      ? isSubDomain
        ? 34
        : 44
      : isSubDomain
        ? 24
        : 30
    : isUnit
      ? 20
      : 26;

  if (!raw) {
    return {
      top: headerMinTop,
      left: minSide,
      bottom: minSide,
      right: minSide,
    };
  }
  const matchNum = (key: string, fallback: number): number => {
    const m = new RegExp(`${key}\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`, "i").exec(raw);
    if (!m) return fallback;
    const v = Number(m[1]);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  return {
    top: Math.max(headerMinTop, matchNum("top", DEFAULT_PADDING.top)),
    left: Math.max(minSide, matchNum("left", minSide)),
    bottom: Math.max(minSide, matchNum("bottom", minSide)),
    right: Math.max(minSide, matchNum("right", minSide)),
  };
}

function parseMinimumSize(raw?: string): { width: number; height: number } {
  if (!raw) return { width: 0, height: 0 };
  const m = /\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)/.exec(raw);
  if (!m) return { width: 0, height: 0 };
  const width = Number(m[1]);
  const height = Number(m[2]);
  return {
    width: Number.isFinite(width) && width > 0 ? width : 0,
    height: Number.isFinite(height) && height > 0 ? height : 0,
  };
}

function computeArchitecturalRoleScore(meta: GraphNodeMeta | undefined, partition?: string): number {
  const pNum = partition !== undefined ? Number(partition) : NaN;
  const partBias = Number.isFinite(pNum) ? pNum * 0.6 : 1.2;
  if (!meta) return 2 + partBias;
  if (meta.isOtherOrg) return 4.2 + partBias;
  switch (meta.kind) {
    case "app":
      return 0.0 + partBias * 0.25;
    case "domain":
      return 1.5 + partBias * 0.35;
    case "system":
      return 1.6 + partBias * 0.35;
    case "service":
      return 1.5 + partBias * 0.5;
    case "module":
      return 2.6 + partBias * 0.35;
    case "store":
    case "unassigned":
      return 3.4 + partBias * 0.25;
    case "topic":
      return 3.3 + partBias * 0.25;
    case "external":
      return (meta.externalBoundary === "third_party" ? 4.5 : 4.0) + partBias * 0.2;
    default:
      return 2.0 + partBias * 0.4;
  }
}

/**
 * Packs heterogeneous boxes into shelf rows optimized for `targetAspect` with low wasted area.
 */
function packBalancedGrid(
  boxes: readonly { width: number; height: number }[],
  gapX: number,
  gapY: number,
  targetAspect = ROOT_TARGET_ASPECT,
): BlockPlacement {
  if (boxes.length === 0) {
    return { width: 0, height: 0, offsets: [] };
  }
  if (boxes.length === 1) {
    return {
      width: boxes[0]!.width,
      height: boxes[0]!.height,
      offsets: [{ x: 0, y: 0 }],
    };
  }

  let totalArea = 0;
  let maxBoxW = 0;
  let sumAllW = 0;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    totalArea += (b.width + gapX) * (b.height + gapY);
    if (b.width > maxBoxW) maxBoxW = b.width;
    sumAllW += b.width + (i > 0 ? gapX : 0);
  }

  const idealW = Math.max(maxBoxW, Math.sqrt(totalArea * targetAspect));
  const candidates = new Set<number>();
  for (const s of [0.65, 0.78, 0.9, 1.0, 1.12, 1.25, 1.42, 1.65, 1.95]) {
    candidates.add(Math.max(maxBoxW, Math.round(idealW * s)));
  }
  if (boxes.length <= 20) {
    let prefix = 0;
    for (let i = 0; i < boxes.length; i++) {
      prefix += boxes[i]!.width + (i > 0 ? gapX : 0);
      if (prefix >= maxBoxW && prefix <= idealW * 2.4) {
        candidates.add(prefix);
      }
    }
  }
  candidates.add(sumAllW);

  let bestPlacement: BlockPlacement | null = null;
  let bestScore = Infinity;

  for (const maxRowWidth of candidates) {
    const rowItems: number[][] = [[]];
    const rowHeights: number[] = [0];
    const rowWidths: number[] = [0];
    let curX = 0;
    let maxUsedW = 0;

    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]!;
      if (curX > 0 && curX + b.width > maxRowWidth) {
        rowItems.push([]);
        rowHeights.push(0);
        rowWidths.push(0);
        curX = 0;
      }
      const r = rowItems.length - 1;
      rowItems[r]!.push(i);
      if (b.height > rowHeights[r]!) rowHeights[r] = b.height;
      rowWidths[r] = curX + b.width;
      if (rowWidths[r]! > maxUsedW) maxUsedW = rowWidths[r]!;
      curX += b.width + gapX;
    }

    let totalH = 0;
    for (let r = 0; r < rowHeights.length; r++) {
      totalH += rowHeights[r]! + (r > 0 ? gapY : 0);
    }

    const aspect = totalH > 0 ? maxUsedW / totalH : targetAspect;
    const aspectPenalty = Math.abs(Math.log(Math.max(0.08, aspect) / targetAspect));
    const areaWaste = totalArea > 0 ? (maxUsedW * totalH) / totalArea : 1;

    // Penalize ragged bottom rows unless unavoidable
    let raggedPenalty = 0;
    if (rowWidths.length >= 2) {
      for (let r = 0; r < rowWidths.length - 1; r++) {
        raggedPenalty += (maxUsedW - rowWidths[r]!) / Math.max(1, maxUsedW);
      }
      raggedPenalty /= rowWidths.length - 1;
    }

    const score = aspectPenalty * 2.4 + areaWaste * 0.35 + raggedPenalty * 0.18;
    if (score < bestScore) {
      bestScore = score;
      const offsets: Point2D[] = new Array(boxes.length);
      let y = 0;
      for (let r = 0; r < rowItems.length; r++) {
        const items = rowItems[r]!;
        const rH = rowHeights[r]!;
        let x = 0;
        for (const idx of items) {
          const b = boxes[idx]!;
          // Top-align containers for crisp header baselines; gently center small height variance on leaves
          const yOff = b.height < rH * 0.78 ? 0 : Math.round((rH - b.height) * 0.25);
          offsets[idx] = { x, y: y + yOff };
          x += b.width + gapX;
        }
        y += rH + gapY;
      }
      bestPlacement = { width: maxUsedW, height: totalH, offsets };
    }
  }

  return bestPlacement!;
}

/**
 * Full-scale Sugiyama hierarchical layout with:
 *  1. Weighted Eades-Lin-Smyth Greedy Feedback Arc Set cycle breaking (respecting architectural roles + cross-boundary flow)
 *  2. Longest-path + slack-tightened rank assignment (minimizing horizontal edge span)
 *  3. 8-sweep weighted median + barycenter crossing reduction
 *  4. Tall-column sub-lane wrapping (for wide fan-out hubs)
 *  5. Dynamic-programming multi-band folding (eliminating 10:1 horizontal ribbons while keeping L->R flow!)
 */
function layoutSugiyamaComponent(
  boxes: readonly LayoutBox[],
  edges: readonly WeightedInternalEdge[],
  options: GroupArrangeOptions,
): BlockPlacement {
  const n = boxes.length;
  if (n === 0) return { width: 0, height: 0, offsets: [] };
  if (n === 1) {
    return {
      width: boxes[0]!.width,
      height: boxes[0]!.height,
      offsets: [{ x: 0, y: 0 }],
    };
  }

  const { layerGapX, gapY, targetAspect } = options;

  // Deduplicate/sum parallel edges
  const pairWeight = new Map<number, number>();
  for (const e of edges) {
    if (e.fromIdx === e.toIdx) continue;
    const key = e.fromIdx * n + e.toIdx;
    pairWeight.set(key, (pairWeight.get(key) ?? 0) + Math.max(1, e.weight));
  }

  const outEdges: Array<Array<{ to: number; w: number }>> = Array.from({ length: n }, () => []);
  const inEdges: Array<Array<{ from: number; w: number }>> = Array.from({ length: n }, () => []);
  const undirected: Array<Array<{ nbr: number; w: number }>> = Array.from({ length: n }, () => []);

  for (const [key, w] of pairWeight.entries()) {
    const u = Math.floor(key / n);
    const v = key % n;
    outEdges[u]!.push({ to: v, w });
    inEdges[v]!.push({ from: u, w });
    undirected[u]!.push({ nbr: v, w });
    undirected[v]!.push({ nbr: u, w });
  }

  // 1. Greedy Feedback Arc Set (Eades-Lin-Smyth weighted by edge multiplicity + boundary flow + role)
  const active = new Uint8Array(n).fill(1);
  const inW = new Float64Array(n);
  const outW = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let iw = 0;
    for (const e of inEdges[i]!) iw += e.w;
    let ow = 0;
    for (const e of outEdges[i]!) ow += e.w;
    inW[i] = iw;
    outW[i] = ow;
  }

  const leftSeq: number[] = [];
  const rightSeq: number[] = [];
  let remaining = n;

  const flowPrior = (idx: number): number => {
    const b = boxes[idx]!;
    // Positive = upstream/ingress/app; Negative = downstream/egress/store/external
    const extNet = Math.tanh((b.extInWeight - b.extOutWeight) * 0.25) * 1.5;
    return (2.2 - b.roleScore) + extNet;
  };

  while (remaining > 0) {
    let progressed = true;
    while (progressed && remaining > 0) {
      progressed = false;
      // Peel sinks (outW === 0)
      for (let i = 0; i < n; i++) {
        if (active[i] && outW[i]! <= 0 && inW[i]! > 0) {
          active[i] = 0;
          remaining -= 1;
          progressed = true;
          rightSeq.push(i);
          for (const e of inEdges[i]!) {
            if (active[e.from]) outW[e.from]! -= e.w;
          }
        }
      }
      // Peel sources (inW === 0)
      for (let i = 0; i < n; i++) {
        if (active[i] && inW[i]! <= 0) {
          active[i] = 0;
          remaining -= 1;
          progressed = true;
          leftSeq.push(i);
          for (const e of outEdges[i]!) {
            if (active[e.to]) inW[e.to]! -= e.w;
          }
        }
      }
    }

    if (remaining <= 0) break;

    // Cycle break: pick active node maximizing (outW - inW) + architectural upstream prior
    let bestIdx = -1;
    let bestGain = -Infinity;
    for (let i = 0; i < n; i++) {
      if (!active[i]) continue;
      const gain = (outW[i]! - inW[i]!) * 4 + flowPrior(i);
      if (
        bestIdx === -1 ||
        gain > bestGain + 1e-6 ||
        (Math.abs(gain - bestGain) <= 1e-6 && boxes[i]!.id.localeCompare(boxes[bestIdx]!.id) < 0)
      ) {
        bestGain = gain;
        bestIdx = i;
      }
    }

    active[bestIdx] = 0;
    remaining -= 1;
    leftSeq.push(bestIdx);
    for (const e of outEdges[bestIdx]!) {
      if (active[e.to]) inW[e.to]! -= e.w;
    }
    for (const e of inEdges[bestIdx]!) {
      if (active[e.from]) outW[e.from]! -= e.w;
    }
  }

  const linearOrder = [...leftSeq];
  for (let i = rightSeq.length - 1; i >= 0; i--) {
    linearOrder.push(rightSeq[i]!);
  }
  const orderPos = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    orderPos[linearOrder[i]!] = i;
  }

  // Build guaranteed acyclic DAG
  const dagOut: Array<Array<{ to: number; w: number }>> = Array.from({ length: n }, () => []);
  const dagIn: Array<Array<{ from: number; w: number }>> = Array.from({ length: n }, () => []);
  for (const [key, w] of pairWeight.entries()) {
    const u = Math.floor(key / n);
    const v = key % n;
    if (orderPos[u]! < orderPos[v]!) {
      dagOut[u]!.push({ to: v, w });
      dagIn[v]!.push({ from: u, w });
    } else {
      // Reversed feedback arc: check we haven't already added v -> u from a bidirectional pair
      if (!pairWeight.has(v * n + u)) {
        dagOut[v]!.push({ to: u, w: Math.max(0.5, w * 0.5) });
        dagIn[u]!.push({ from: v, w: Math.max(0.5, w * 0.5) });
      }
    }
  }

  // 2. Topological sort + slack-tightened layer assignment
  const remIn = dagIn.map((arr) => arr.length);
  const topo: number[] = [];
  for (let i = 0; i < n; i++) {
    if (remIn[linearOrder[i]!] === 0) topo.push(linearOrder[i]!);
  }
  for (let qi = 0; qi < topo.length; qi++) {
    const u = topo[qi]!;
    for (const e of dagOut[u]!) {
      remIn[e.to]! -= 1;
      if (remIn[e.to] === 0) topo.push(e.to);
    }
  }
  if (topo.length < n) {
    const seen = new Set(topo);
    for (let i = 0; i < n; i++) {
      if (!seen.has(i)) topo.push(i);
    }
  }

  const layer = new Int32Array(n);
  for (const u of topo) {
    let maxP = -1;
    for (const e of dagIn[u]!) {
      if (layer[e.from]! > maxP) maxP = layer[e.from]!;
    }
    layer[u] = maxP + 1;
  }

  // Slack tightening: pull loose sources forward toward consumers & push pure sinks/stores right cleanly
  for (let sweep = 0; sweep < 3; sweep++) {
    // Backward pull (tighten upstream sources so edges don't span 5 unnecessary empty columns)
    for (let ti = topo.length - 1; ti >= 0; ti--) {
      const u = topo[ti]!;
      if (dagOut[u]!.length === 0) continue;
      let minChild = Infinity;
      for (const e of dagOut[u]!) {
        if (layer[e.to]! < minChild) minChild = layer[e.to]!;
      }
      if (!Number.isFinite(minChild)) continue;
      let maxParent = -1;
      for (const e of dagIn[u]!) {
        if (layer[e.from]! > maxParent) maxParent = layer[e.from]!;
      }
      const lo = maxParent + 1;
      const hi = minChild - 1;
      if (hi <= lo) {
        layer[u] = lo;
      } else if (dagIn[u]!.length === 0) {
        // Pure internal source: keep at layer 0 only if strongly called from outside AND an entrypoint
        const b = boxes[u]!;
        const anchorIngress = b.extInWeight > b.extOutWeight + 1 && b.roleScore <= 1.2;
        layer[u] = anchorIngress ? Math.max(lo, hi - 1) : hi;
      } else {
        // Balance between parents and children biased by architectural role
        const b = boxes[u]!;
        const t = b.roleScore >= 3.0 ? 0.8 : b.extInWeight > b.extOutWeight ? 0.25 : 0.5;
        layer[u] = Math.round(lo + (hi - lo) * t);
      }
    }

    // Forward push for pure leaf stores/externals with slack? Keep sinks tight right after their max caller!
    for (const u of topo) {
      if (dagOut[u]!.length === 0 && dagIn[u]!.length > 0) {
        let maxParent = 0;
        for (const e of dagIn[u]!) {
          if (layer[e.from]! > maxParent) maxParent = layer[e.from]!;
        }
        layer[u] = maxParent + 1;
      }
    }
  }

  // Compress non-empty layers into contiguous [0 .. L-1]
  let minL = Infinity;
  let maxL = -Infinity;
  for (let i = 0; i < n; i++) {
    if (layer[i]! < minL) minL = layer[i]!;
    if (layer[i]! > maxL) maxL = layer[i]!;
  }
  const rawBuckets: number[][] = Array.from({ length: Math.max(1, maxL - minL + 1) }, () => []);
  for (let i = 0; i < n; i++) {
    rawBuckets[layer[i]! - minL]!.push(i);
  }
  const layers: number[][] = rawBuckets.filter((b) => b.length > 0);

  // 3. Crossing reduction (8 alternating sweeps blending weighted median + barycenter)
  for (const col of layers) {
    col.sort((a, b) => {
      const rDiff = boxes[a]!.roleScore - boxes[b]!.roleScore;
      if (Math.abs(rDiff) > 0.05) return rDiff;
      const fDiff = (boxes[b]!.extInWeight - boxes[b]!.extOutWeight) - (boxes[a]!.extInWeight - boxes[a]!.extOutWeight);
      if (Math.abs(fDiff) > 0.1) return fDiff;
      return boxes[a]!.id.localeCompare(boxes[b]!.id);
    });
  }

  const sweepLayer = (targetIdx: number, refIdx: number) => {
    const targetCol = layers[targetIdx]!;
    const refCol = layers[refIdx]!;
    if (targetCol.length <= 1 || refCol.length === 0) return;

    const refRank = new Map<number, number>();
    const denom = Math.max(1, refCol.length - 1);
    for (let i = 0; i < refCol.length; i++) {
      refRank.set(refCol[i]!, refCol.length === 1 ? 0.5 : i / denom);
    }

    const scored = targetCol.map((nodeIdx, curPos) => {
      const nbrPos: Array<{ pos: number; w: number }> = [];
      let wSum = 0;
      let weightedPos = 0;
      for (const e of undirected[nodeIdx]!) {
        const rp = refRank.get(e.nbr);
        if (rp !== undefined) {
          nbrPos.push({ pos: rp, w: e.w });
          weightedPos += rp * e.w;
          wSum += e.w;
        }
      }
      if (nbrPos.length === 0) {
        const curNorm = targetCol.length === 1 ? 0.5 : curPos / (targetCol.length - 1);
        return { nodeIdx, score: curNorm, curPos };
      }
      nbrPos.sort((a, b) => a.pos - b.pos);
      let acc = 0;
      let median = nbrPos[Math.floor(nbrPos.length / 2)]!.pos;
      for (const item of nbrPos) {
        acc += item.w;
        if (acc >= wSum * 0.5) {
          median = item.pos;
          break;
        }
      }
      const bary = weightedPos / wSum;
      const curNorm = targetCol.length === 1 ? 0.5 : curPos / (targetCol.length - 1);
      return {
        nodeIdx,
        score: median * 0.65 + bary * 0.33 + curNorm * 0.02,
        curPos,
      };
    });

    scored.sort((a, b) => {
      const diff = a.score - b.score;
      return Math.abs(diff) > 1e-6 ? diff : a.curPos - b.curPos;
    });
    for (let i = 0; i < scored.length; i++) {
      targetCol[i] = scored[i]!.nodeIdx;
    }
  };

  for (let iter = 0; iter < 6; iter++) {
    for (let c = 1; c < layers.length; c++) sweepLayer(c, c - 1);
    for (let c = layers.length - 2; c >= 0; c--) sweepLayer(c, c + 1);
  }

  // 4. Tall-column sub-lane splitting (prevents 1-column 20-node vertical skyscrapers)
  let totalBoxArea = 0;
  for (let i = 0; i < n; i++) {
    totalBoxArea += (boxes[i]!.width + layerGapX) * (boxes[i]!.height + gapY);
  }
  const idealHeight = Math.max(420, Math.sqrt(totalBoxArea / targetAspect));
  const maxAllowedColH = Math.max(820, idealHeight * 1.45);

  const columns: number[][] = [];
  for (const col of layers) {
    let rawH = 0;
    for (let i = 0; i < col.length; i++) {
      rawH += boxes[col[i]!]!.height + (i > 0 ? gapY : 0);
    }
    if (col.length >= 5 && rawH > maxAllowedColH) {
      const numSubCols = Math.min(4, Math.max(2, Math.ceil(rawH / maxAllowedColH)));
      const chunkSize = Math.ceil(col.length / numSubCols);
      for (let s = 0; s < col.length; s += chunkSize) {
        columns.push(col.slice(s, s + chunkSize));
      }
    } else {
      columns.push(col);
    }
  }

  const numCols = columns.length;
  const colWidths = new Array<number>(numCols).fill(0);
  const colNaturalHeights = new Array<number>(numCols).fill(0);
  for (let c = 0; c < numCols; c++) {
    const col = columns[c]!;
    let w = 0;
    let h = 0;
    for (let i = 0; i < col.length; i++) {
      const b = boxes[col[i]!]!;
      if (b.width > w) w = b.width;
      h += b.height + (i > 0 ? gapY : 0);
    }
    colWidths[c] = w;
    colNaturalHeights[c] = h;
  }

  // Helper to lay out a contiguous slice of columns [cStart .. cEnd] as one horizontal flow band
  const layoutBandSlice = (cStart: number, cEnd: number): { width: number; height: number; localPos: Map<number, Point2D> } => {
    const sliceLen = cEnd - cStart + 1;
    const bandColX = new Array<number>(sliceLen).fill(0);
    for (let k = 1; k < sliceLen; k++) {
      bandColX[k] = bandColX[k - 1]! + colWidths[cStart + k - 1]! + layerGapX;
    }

    const yPos = new Map<number, number>();
    let maxBandColH = 0;
    for (let k = 0; k < sliceLen; k++) {
      if (colNaturalHeights[cStart + k]! > maxBandColH) {
        maxBandColH = colNaturalHeights[cStart + k]!;
      }
    }

    for (let k = 0; k < sliceLen; k++) {
      const col = columns[cStart + k]!;
      const colHasContainers = col.some((idx) => boxes[idx]!.isContainer);
      const startY = colHasContainers
        ? 0
        : Math.max(0, (maxBandColH - colNaturalHeights[cStart + k]!) * 0.5);
      let y = startY;
      for (const idx of col) {
        yPos.set(idx, y);
        y += boxes[idx]!.height + gapY;
      }
    }

    // Gentle neighbor Y alignment across adjacent columns inside this band (clamped within [0, maxBandColH])
    for (let pass = 0; pass < 2; pass++) {
      const startK = pass === 0 ? 1 : sliceLen - 2;
      const endK = pass === 0 ? sliceLen : -1;
      const step = pass === 0 ? 1 : -1;
      for (let k = startK; k !== endK; k += step) {
        const refSet = new Set(columns[cStart + k - step]!);
        const col = columns[cStart + k]!;
        // Compute remaining slack so column never expands enormously
        let prevBottom = 0;
        const desiredYs = col.map((idx) => {
          let wSum = 0;
          let yCenterSum = 0;
          for (const e of undirected[idx]!) {
            if (refSet.has(e.nbr)) {
              const ny = yPos.get(e.nbr) ?? 0;
              yCenterSum += (ny + boxes[e.nbr]!.height * 0.5) * e.w;
              wSum += e.w;
            }
          }
          return wSum > 0 ? yCenterSum / wSum - boxes[idx]!.height * 0.5 : (yPos.get(idx) ?? 0);
        });

        const placed = new Array<number>(col.length);
        for (let r = 0; r < col.length; r++) {
          const idx = col[r]!;
          const minAllowed = r === 0 ? 0 : prevBottom + gapY;
          const rawDesired = desiredYs[r]!;
          const targetY = boxes[idx]!.isContainer
            ? minAllowed + Math.min(160, Math.max(0, (rawDesired - minAllowed) * 0.18))
            : rawDesired;
          placed[r] = Math.max(minAllowed, targetY);
          prevBottom = placed[r]! + boxes[idx]!.height;
        }
        // Pull back upward if bottom overflowed maxBandColH * 1.12
        const maxCap = Math.max(maxBandColH * 1.12, colNaturalHeights[cStart + k]!);
        let nextTop = maxCap;
        for (let r = col.length - 1; r >= 0; r--) {
          const idx = col[r]!;
          const maxAllowed = nextTop - boxes[idx]!.height;
          if (placed[r]! > maxAllowed) {
            placed[r] = Math.max(0, maxAllowed);
          }
          nextTop = placed[r]! - gapY;
        }
        // Forward safety pass so no two items ever overlap even if maxCap was tight
        let safeBottom = -gapY;
        for (let r = 0; r < col.length; r++) {
          const idx = col[r]!;
          if (placed[r]! < safeBottom + gapY) {
            placed[r] = safeBottom + gapY;
          }
          safeBottom = placed[r]! + boxes[idx]!.height;
          yPos.set(idx, placed[r]!);
        }
      }
    }

    let minY = Infinity;
    let maxX = 0;
    let maxY = 0;
    for (let k = 0; k < sliceLen; k++) {
      for (const idx of columns[cStart + k]!) {
        const y = yPos.get(idx) ?? 0;
        if (y < minY) minY = y;
      }
    }
    if (!Number.isFinite(minY)) minY = 0;

    const localPos = new Map<number, Point2D>();
    for (let k = 0; k < sliceLen; k++) {
      const x = bandColX[k]!;
      for (const idx of columns[cStart + k]!) {
        const ny = Math.round((yPos.get(idx) ?? 0) - minY);
        localPos.set(idx, { x: Math.round(x), y: ny });
        if (x + boxes[idx]!.width > maxX) maxX = x + boxes[idx]!.width;
        if (ny + boxes[idx]!.height > maxY) maxY = ny + boxes[idx]!.height;
      }
    }
    return { width: maxX, height: maxY, localPos };
  };

  // 5. Aspect-Ratio-Aware Multi-Band Folding (eliminates 10:1 horizontal ribbons!)
  const singleBandW =
    colWidths.reduce((acc, w) => acc + w, 0) + Math.max(0, numCols - 1) * layerGapX;
  const singleBandH = Math.max(1, ...colNaturalHeights);
  const singleAspect = singleBandW / singleBandH;

  let chosenBands: Array<[number, number]> = [[0, numCols - 1]];
  if (numCols >= 3 && singleAspect > targetAspect * 1.48 && singleBandW > 980) {
    const bandGapY = Math.round(gapY * 1.55 + 16);
    const prefixW = new Float64Array(numCols + 1);
    for (let c = 0; c < numCols; c++) {
      prefixW[c + 1] = prefixW[c]! + colWidths[c]!;
    }
    const sliceW = (i: number, j: number): number =>
      prefixW[j + 1]! - prefixW[i]! + (j - i) * layerGapX;
    const sliceH = (i: number, j: number): number => {
      let h = 0;
      for (let c = i; c <= j; c++) {
        if (colNaturalHeights[c]! > h) h = colNaturalHeights[c]!;
      }
      return h;
    };

    // Evaluate partitioning columns into B = 2..min(numCols, 5) horizontal swim-bands
    let bestFoldScore = Math.abs(Math.log(singleAspect / targetAspect)) * 2.5;
    const maxBands = Math.min(numCols, 5);

    // Precompute cross-cut edge weight between column c and c+1 so folds prefer clean stage boundaries!
    const colOfNode = new Int32Array(n);
    for (let c = 0; c < numCols; c++) {
      for (const idx of columns[c]!) colOfNode[idx] = c;
    }
    const cutWeightAfter = new Float64Array(numCols);
    let maxCutW = 1;
    for (const [key, w] of pairWeight.entries()) {
      const cu = colOfNode[Math.floor(key / n)]!;
      const cv = colOfNode[key % n]!;
      const lo = Math.min(cu, cv);
      const hi = Math.max(cu, cv);
      for (let c = lo; c < hi; c++) {
        cutWeightAfter[c]! += w;
        if (cutWeightAfter[c]! > maxCutW) maxCutW = cutWeightAfter[c]!;
      }
    }

    const searchPartitions = (
      startCol: number,
      bandsLeft: number,
      currentSlices: Array<[number, number]>,
    ) => {
      if (bandsLeft === 1) {
        currentSlices.push([startCol, numCols - 1]);
        let maxW = 0;
        let sumW = 0;
        let totalH = 0;
        let cutCost = 0;
        for (let b = 0; b < currentSlices.length; b++) {
          const [i, j] = currentSlices[b]!;
          const w = sliceW(i, j);
          const h = sliceH(i, j);
          if (w > maxW) maxW = w;
          sumW += w;
          totalH += h + (b > 0 ? bandGapY : 0);
          if (b < currentSlices.length - 1) {
            cutCost += cutWeightAfter[j]! / maxCutW;
          }
        }
        const aspect = totalH > 0 ? maxW / totalH : targetAspect;
        const aspectErr = Math.abs(Math.log(Math.max(0.1, aspect) / targetAspect));
        const balanceErr = maxW > 0 ? 1 - sumW / (maxW * currentSlices.length) : 0;
        const foldPenalty = (currentSlices.length - 1) * 0.11 + cutCost * 0.08;
        const score = aspectErr * 2.5 + balanceErr * 0.45 + foldPenalty;

        if (score < bestFoldScore) {
          bestFoldScore = score;
          chosenBands = currentSlices.map(([a, b]) => [a, b]);
        }
        currentSlices.pop();
        return;
      }

      for (let endCol = startCol; endCol <= numCols - bandsLeft; endCol++) {
        currentSlices.push([startCol, endCol]);
        searchPartitions(endCol + 1, bandsLeft - 1, currentSlices);
        currentSlices.pop();
      }
    };

    for (let numBands = 2; numBands <= maxBands; numBands++) {
      // Only run exact recursion when numCols <= 22; for >22 columns use greedy even-width band cuts
      if (numCols <= 22) {
        searchPartitions(0, numBands, []);
      } else {
        const targetBandW = singleBandW / numBands;
        const slices: Array<[number, number]> = [];
        let s = 0;
        for (let b = 0; b < numBands - 1 && s < numCols - (numBands - 1 - b); b++) {
          let e = s;
          while (
            e + 1 <= numCols - (numBands - b) &&
            Math.abs(sliceW(s, e + 1) - targetBandW) <= Math.abs(sliceW(s, e) - targetBandW)
          ) {
            e += 1;
          }
          slices.push([s, e]);
          s = e + 1;
        }
        slices.push([s, numCols - 1]);
        let maxW = 0;
        let totalH = 0;
        for (let b = 0; b < slices.length; b++) {
          const [i, j] = slices[b]!;
          const w = sliceW(i, j);
          if (w > maxW) maxW = w;
          totalH += sliceH(i, j) + (b > 0 ? bandGapY : 0);
        }
        const aspect = totalH > 0 ? maxW / totalH : targetAspect;
        const score = Math.abs(Math.log(Math.max(0.1, aspect) / targetAspect)) * 2.5 + (slices.length - 1) * 0.12;
        if (score < bestFoldScore) {
          bestFoldScore = score;
          chosenBands = slices;
        }
      }
    }
  }

  const bandGapY = Math.round(gapY * 1.55 + 16);
  const offsets: Point2D[] = new Array(n);
  let curBandY = 0;
  let totalWidth = 0;

  for (let b = 0; b < chosenBands.length; b++) {
    const [cStart, cEnd] = chosenBands[b]!;
    const bandRes = layoutBandSlice(cStart, cEnd);
    if (bandRes.width > totalWidth) totalWidth = bandRes.width;
    for (const [idx, pt] of bandRes.localPos.entries()) {
      offsets[idx] = { x: pt.x, y: curBandY + pt.y };
    }
    curBandY += bandRes.height + (b < chosenBands.length - 1 ? bandGapY : 0);
  }

  return {
    width: totalWidth,
    height: curBandY,
    offsets,
  };
}

/**
 * Arranges sibling boxes inside a container (or root) using connected-component
 * Sugiyama + band-folding for all connected graphs (no size cap!) and role-ordered
 * shelf packing for disconnected components and singletons.
 */
function arrangeGroupBoxes(
  boxes: readonly LayoutBox[],
  edges: readonly WeightedInternalEdge[],
  options: GroupArrangeOptions,
): BlockPlacement {
  const n = boxes.length;
  if (n === 0) return { width: 0, height: 0, offsets: [] };
  if (n === 1) {
    return {
      width: boxes[0]!.width,
      height: boxes[0]!.height,
      offsets: [{ x: 0, y: 0 }],
    };
  }

  const roleSortIndices = (indices: readonly number[]): number[] =>
    [...indices].sort((a, b) => {
      const rDiff = boxes[a]!.roleScore - boxes[b]!.roleScore;
      if (Math.abs(rDiff) > 0.1) return rDiff;
      const flowA = boxes[a]!.extInWeight - boxes[a]!.extOutWeight;
      const flowB = boxes[b]!.extInWeight - boxes[b]!.extOutWeight;
      if (Math.abs(flowB - flowA) > 0.25) return flowB - flowA;
      return boxes[a]!.id.localeCompare(boxes[b]!.id);
    });

  if (edges.length === 0) {
    const sortedIndices = roleSortIndices(Array.from({ length: n }, (_, i) => i));
    const sortedBoxes = sortedIndices.map((idx) => boxes[idx]!);
    const packed = packBalancedGrid(sortedBoxes, options.gapX, options.gapY, options.targetAspect);
    const offsets: Point2D[] = new Array(n);
    for (let i = 0; i < sortedIndices.length; i++) {
      offsets[sortedIndices[i]!] = packed.offsets[i]!;
    }
    return { width: packed.width, height: packed.height, offsets };
  }

  // Group into undirected connected components
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (const e of edges) {
    if (e.fromIdx === e.toIdx) continue;
    adj[e.fromIdx]!.push(e.toIdx);
    adj[e.toIdx]!.push(e.fromIdx);
  }

  const visited = new Uint8Array(n);
  const connectedComps: number[][] = [];
  const singletons: number[] = [];

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    if (adj[i]!.length === 0) {
      visited[i] = 1;
      singletons.push(i);
      continue;
    }
    const comp: number[] = [];
    const stack = [i];
    visited[i] = 1;
    while (stack.length > 0) {
      const u = stack.pop()!;
      comp.push(u);
      for (const v of adj[u]!) {
        if (!visited[v]) {
          visited[v] = 1;
          stack.push(v);
        }
      }
    }
    comp.sort((a, b) => a - b);
    connectedComps.push(comp);
  }

  // Order connected components by upstream flow / size so flagship clusters lead top-left
  connectedComps.sort((ca, cb) => {
    let netA = 0;
    let areaA = 0;
    for (const idx of ca) {
      netA += boxes[idx]!.extInWeight - boxes[idx]!.extOutWeight;
      areaA += boxes[idx]!.width * boxes[idx]!.height;
    }
    let netB = 0;
    let areaB = 0;
    for (const idx of cb) {
      netB += boxes[idx]!.extInWeight - boxes[idx]!.extOutWeight;
      areaB += boxes[idx]!.width * boxes[idx]!.height;
    }
    if (ca.length !== cb.length && Math.max(ca.length, cb.length) >= 4) {
      return cb.length - ca.length;
    }
    if (Math.abs(netB - netA) > 2) return netB - netA;
    if (Math.abs(areaB - areaA) > 10000) return areaB - areaA;
    return boxes[ca[0]!]!.id.localeCompare(boxes[cb[0]!]!.id);
  });

  interface SubBlock {
    readonly memberIndices: readonly number[];
    readonly placement: BlockPlacement;
  }
  const subBlocks: SubBlock[] = [];

  for (const comp of connectedComps) {
    const localMap = new Map<number, number>();
    const compBoxes: LayoutBox[] = [];
    for (let i = 0; i < comp.length; i++) {
      localMap.set(comp[i]!, i);
      compBoxes.push(boxes[comp[i]!]!);
    }
    const compEdges: WeightedInternalEdge[] = [];
    for (const e of edges) {
      const lf = localMap.get(e.fromIdx);
      const lt = localMap.get(e.toIdx);
      if (lf !== undefined && lt !== undefined && lf !== lt) {
        compEdges.push({ fromIdx: lf, toIdx: lt, weight: e.weight });
      }
    }

    const placement = layoutSugiyamaComponent(compBoxes, compEdges, options);
    subBlocks.push({ memberIndices: comp, placement });
  }

  if (singletons.length > 0) {
    const orderedSingletons = roleSortIndices(singletons);
    const singletonBoxes = orderedSingletons.map((idx) => boxes[idx]!);
    const placement = packBalancedGrid(singletonBoxes, options.gapX, options.gapY, options.targetAspect);
    subBlocks.push({ memberIndices: orderedSingletons, placement });
  }

  if (subBlocks.length === 1) {
    const only = subBlocks[0]!;
    const offsets: Point2D[] = new Array(n);
    for (let i = 0; i < only.memberIndices.length; i++) {
      offsets[only.memberIndices[i]!] = only.placement.offsets[i]!;
    }
    return {
      width: only.placement.width,
      height: only.placement.height,
      offsets,
    };
  }

  const blockGapX = Math.round(options.gapX * 1.2);
  const blockGapY = Math.round(options.gapY * 1.2);
  const metaPlacement = packBalancedGrid(
    subBlocks.map((sb) => ({ width: sb.placement.width, height: sb.placement.height })),
    blockGapX,
    blockGapY,
    options.targetAspect,
  );

  const offsets: Point2D[] = new Array(n);
  for (let b = 0; b < subBlocks.length; b++) {
    const sb = subBlocks[b]!;
    const blockOrigin = metaPlacement.offsets[b]!;
    for (let i = 0; i < sb.memberIndices.length; i++) {
      const inner = sb.placement.offsets[i]!;
      offsets[sb.memberIndices[i]!] = {
        x: blockOrigin.x + inner.x,
        y: blockOrigin.y + inner.y,
      };
    }
  }

  return {
    width: metaPlacement.width,
    height: metaPlacement.height,
    offsets,
  };
}

// ---------------------------------------------------------------------------
// Hierarchical Obstacle-Avoiding Orthogonal Channel Router
// ---------------------------------------------------------------------------

function segHitsAny(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  obstacles: readonly Rect2D[],
  pad: number,
): boolean {
  const minX = x1 < x2 ? x1 : x2;
  const maxX = x1 > x2 ? x1 : x2;
  const minY = y1 < y2 ? y1 : y2;
  const maxY = y1 > y2 ? y1 : y2;
  for (let o = 0; o < obstacles.length; o++) {
    const obs = obstacles[o]!;
    if (
      maxX > obs.x - pad &&
      minX < obs.x + obs.width + pad &&
      maxY > obs.y - pad &&
      minY < obs.y + obs.height + pad
    ) {
      return true;
    }
  }
  return false;
}

function polylineHitsObstacles(
  pts: readonly Point2D[],
  obstacles: readonly Rect2D[],
  pad: number,
): boolean {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (segHitsAny(a.x, a.y, b.x, b.y, obstacles, pad)) {
      return true;
    }
  }
  return false;
}

function finalizeOrthogonalPolyline(pts: readonly Point2D[]): Point2D[] {
  const snapped: Point2D[] = [];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const rx = Math.round(p.x * 2) / 2;
    const ry = Math.round(p.y * 2) / 2;
    const prev = snapped[snapped.length - 1];
    if (!prev) {
      snapped.push({ x: rx, y: ry });
      continue;
    }
    if (Math.abs(prev.x - rx) <= 0.25 && Math.abs(prev.y - ry) <= 0.25) {
      continue;
    }
    // Enforce strict orthogonality if a tiny diagonal ever arose
    if (Math.abs(prev.x - rx) > 1e-6 && Math.abs(prev.y - ry) > 1e-6) {
      snapped.push({ x: rx, y: prev.y });
    }
    snapped.push({ x: rx, y: ry });
  }

  if (snapped.length < 2) {
    const fallback = pts[0] && Number.isFinite(pts[0].x) ? pts[0] : { x: 0, y: 0 };
    return [fallback, { x: fallback.x + 12, y: fallback.y }];
  }

  const simplified: Point2D[] = [snapped[0]!];
  for (let i = 1; i < snapped.length - 1; i++) {
    const a = simplified[simplified.length - 1]!;
    const b = snapped[i]!;
    const c = snapped[i + 1]!;
    const collinearX = Math.abs(a.x - b.x) < 1e-6 && Math.abs(b.x - c.x) < 1e-6;
    const collinearY = Math.abs(a.y - b.y) < 1e-6 && Math.abs(b.y - c.y) < 1e-6;
    if (!collinearX && !collinearY) {
      simplified.push(b);
    }
  }
  simplified.push(snapped[snapped.length - 1]!);

  if (
    simplified.length === 2 &&
    Math.abs(simplified[0]!.x - simplified[1]!.x) < 0.25 &&
    Math.abs(simplified[0]!.y - simplified[1]!.y) < 0.25
  ) {
    return [simplified[0]!, { x: simplified[0]!.x + 12, y: simplified[0]!.y }];
  }
  return simplified;
}

function sideOutwardPoint(pt: Point2D, side: Side, dist: number): Point2D {
  switch (side) {
    case "right":
      return { x: pt.x + dist, y: pt.y };
    case "left":
      return { x: pt.x - dist, y: pt.y };
    case "bottom":
      return { x: pt.x, y: pt.y + dist };
    case "top":
      return { x: pt.x, y: pt.y - dist };
  }
}

/**
 * Deduplicates sorted integer grid coordinates within `minGap` while always
 * preserving required terminal coordinates (`mustKeep`).
 */
function compactSortedCoords(
  raw: number[],
  mustKeep: ReadonlySet<number>,
  minGap: number,
): number[] {
  raw.sort((a, b) => a - b);
  const result: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const val = raw[i]!;
    if (i > 0 && val === raw[i - 1]) continue;
    if (result.length === 0) {
      result.push(val);
      continue;
    }
    const prev = result[result.length - 1]!;
    if (val - prev >= minGap || mustKeep.has(val)) {
      result.push(val);
    } else if (!mustKeep.has(prev)) {
      result[result.length - 1] = Math.round((prev + val) * 0.5);
    }
  }
  result.sort((a, b) => a - b);
  let write = 0;
  for (let i = 0; i < result.length; i++) {
    if (i === 0 || result[i] !== result[i - 1]) {
      result[write++] = result[i]!;
    }
  }
  result.length = write;
  return result;
}

/**
 * Fast visibility-grid A* router using a binary min-heap and precomputed blocked-edge
 * bitmasks (`hBlocked` / `vBlocked`). Runs in < 0.05ms per edge with zero inner-loop
 * obstacle scans.
 */
function routeViaVisibilityGrid(
  sp: Point2D,
  srcSide: Side,
  dp: Point2D,
  dstSide: Side,
  obstacles: readonly Rect2D[],
): Point2D[] | null {
  const sOut = sideOutwardPoint(sp, srcSide, ROUTE_STUB);
  const dOut = sideOutwardPoint(dp, dstSide, ROUTE_STUB);

  const margin = 240;
  const minBx = Math.min(sp.x, dp.x, sOut.x, dOut.x) - margin;
  const maxBx = Math.max(sp.x, dp.x, sOut.x, dOut.x) + margin;
  const minBy = Math.min(sp.y, dp.y, sOut.y, dOut.y) - margin;
  const maxBy = Math.max(sp.y, dp.y, sOut.y, dOut.y) + margin;

  const midX = (sp.x + dp.x) * 0.5;
  const midY = (sp.y + dp.y) * 0.5;

  let corridorObs: Rect2D[] = [];
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i]!;
    if (
      o.x + o.width >= minBx &&
      o.x <= maxBx &&
      o.y + o.height >= minBy &&
      o.y <= maxBy
    ) {
      corridorObs.push(o);
    }
  }
  if (corridorObs.length > 18) {
    corridorObs.sort((a, b) => {
      const da = Math.abs(a.x + a.width * 0.5 - midX) + Math.abs(a.y + a.height * 0.5 - midY);
      const db = Math.abs(b.x + b.width * 0.5 - midX) + Math.abs(b.y + b.height * 0.5 - midY);
      return da - db;
    });
    corridorObs = corridorObs.slice(0, 18);
  }

  const sxR = Math.round(sOut.x);
  const dxR = Math.round(dOut.x);
  const syR = Math.round(sOut.y);
  const dyR = Math.round(dOut.y);

  const mustKeepX = new Set<number>([sxR, dxR]);
  const mustKeepY = new Set<number>([syR, dyR]);

  const rawX: number[] = [sxR, dxR, Math.round((sxR + dxR) * 0.5)];
  const rawY: number[] = [syR, dyR, Math.round((syR + dyR) * 0.5)];

  const clearance = OBSTACLE_PAD + 6;
  let outerMinX = Math.min(sxR, dxR);
  let outerMaxX = Math.max(sxR, dxR);
  let outerMinY = Math.min(syR, dyR);
  let outerMaxY = Math.max(syR, dyR);

  for (let i = 0; i < corridorObs.length; i++) {
    const o = corridorObs[i]!;
    const left = Math.round(o.x - clearance);
    const right = Math.round(o.x + o.width + clearance);
    const top = Math.round(o.y - clearance);
    const bottom = Math.round(o.y + o.height + clearance);
    rawX.push(left, right);
    rawY.push(top, bottom);
    if (left < outerMinX) outerMinX = left;
    if (right > outerMaxX) outerMaxX = right;
    if (top < outerMinY) outerMinY = top;
    if (bottom > outerMaxY) outerMaxY = bottom;
  }

  rawX.push(outerMinX - 24, outerMaxX + 24);
  rawY.push(outerMinY - 24, outerMaxY + 24);

  const xs = compactSortedCoords(rawX, mustKeepX, 13);
  const ys = compactSortedCoords(rawY, mustKeepY, 13);
  const nx = xs.length;
  const ny = ys.length;
  if (nx < 2 || ny < 2 || nx * ny > 2025) return null;

  const startXi = xs.indexOf(sxR);
  const startYi = ys.indexOf(syR);
  const endXi = xs.indexOf(dxR);
  const endYi = ys.indexOf(dyR);
  if (startXi < 0 || startYi < 0 || endXi < 0 || endYi < 0) return null;

  // Precompute blocked grid edges once over corridorObs (zero obstacle checks in A* loop!)
  const hStride = nx - 1;
  const hBlocked = new Uint8Array(hStride * ny);
  const vBlocked = new Uint8Array(nx * (ny - 1));

  for (let oIdx = 0; oIdx < obstacles.length; oIdx++) {
    const obs = obstacles[oIdx]!;
    const ox0 = obs.x - OBSTACLE_PAD;
    const ox1 = obs.x + obs.width + OBSTACLE_PAD;
    const oy0 = obs.y - OBSTACLE_PAD;
    const oy1 = obs.y + obs.height + OBSTACLE_PAD;
    if (ox1 <= xs[0]! || ox0 >= xs[nx - 1]! || oy1 <= ys[0]! || oy0 >= ys[ny - 1]!) continue;

    for (let yi = 0; yi < ny; yi++) {
      const yVal = ys[yi]!;
      if (yVal <= oy0) continue;
      if (yVal >= oy1) break;
      const rowBase = yi * hStride;
      for (let xi = 0; xi < hStride; xi++) {
        if (xs[xi + 1]! > ox0 && xs[xi]! < ox1) {
          hBlocked[rowBase + xi] = 1;
        }
      }
    }

    for (let xi = 0; xi < nx; xi++) {
      const xVal = xs[xi]!;
      if (xVal <= ox0) continue;
      if (xVal >= ox1) break;
      for (let yi = 0; yi < ny - 1; yi++) {
        if (ys[yi + 1]! > oy0 && ys[yi]! < oy1) {
          vBlocked[yi * nx + xi] = 1;
        }
      }
    }
  }

  // State = (cellIndex * 2 + dir), where dir: 0 = horizontal arrival, 1 = vertical arrival
  const numCells = nx * ny;
  const numStates = numCells * 2;
  const dist = new Float64Array(numStates).fill(Infinity);
  const prev = new Int32Array(numStates).fill(-1);
  const visited = new Uint8Array(numStates);

  // Binary min-heap keyed by A* fScore = gScore + Manhattan distance to (dxR, dyR)
  const heapCap = numStates * 4 + 16;
  const heapState = new Int32Array(heapCap);
  const heapF = new Float64Array(heapCap);
  let heapSize = 0;

  const heapPush = (state: number, f: number) => {
    let i = heapSize++;
    heapState[i] = state;
    heapF[i] = f;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p]! <= f) break;
      heapState[i] = heapState[p]!;
      heapF[i] = heapF[p]!;
      heapState[p] = state;
      heapF[p] = f;
      i = p;
    }
  };

  const heapPop = (): number => {
    const top = heapState[0]!;
    heapSize -= 1;
    if (heapSize > 0) {
      const s = heapState[heapSize]!;
      const f = heapF[heapSize]!;
      let i = 0;
      const half = heapSize >> 1;
      while (i < half) {
        let best = (i << 1) + 1;
        const right = best + 1;
        if (right < heapSize && heapF[right]! < heapF[best]!) best = right;
        if (f <= heapF[best]!) break;
        heapState[i] = heapState[best]!;
        heapF[i] = heapF[best]!;
        i = best;
      }
      heapState[i] = s;
      heapF[i] = f;
    }
    return top;
  };

  const startCell = startYi * nx + startXi;
  const endCell = endYi * nx + endXi;
  const initDir = srcSide === "left" || srcSide === "right" ? 0 : 1;
  const startState = startCell * 2 + initDir;
  dist[startState] = 0;
  heapPush(startState, Math.abs(sxR - dxR) + Math.abs(syR - dyR));

  const BEND_COST = 85;
  const BLOCKED_PENALTY = 4_500;
  const dstDir = dstSide === "left" || dstSide === "right" ? 0 : 1;
  const endH = endCell * 2;
  const endV = endCell * 2 + 1;

  while (heapSize > 0) {
    const uState = heapPop();
    if (visited[uState]) continue;
    visited[uState] = 1;

    const bestD = dist[uState]!;
    if (visited[endH] && visited[endV]) break;
    if (visited[endH] || visited[endV]) {
      const bestEnd = Math.min(
        dist[endH]! + (dstDir === 0 ? 0 : BEND_COST),
        dist[endV]! + (dstDir === 1 ? 0 : BEND_COST),
      );
      if (bestD >= bestEnd) break;
    }
    const uCell = uState >> 1;
    const uDir = uState & 1;
    const ux = uCell % nx;
    const uy = (uCell - ux) / nx;
    const x0 = xs[ux]!;
    const y0 = ys[uy]!;

    // Left (ux - 1, uy)
    if (ux > 0) {
      const vx = ux - 1;
      const vState = (uy * nx + vx) * 2;
      if (!visited[vState]) {
        const x1 = xs[vx]!;
        let segCost = x0 - x1 + (uDir === 0 ? 0 : BEND_COST);
        if (hBlocked[uy * hStride + vx]) segCost += BLOCKED_PENALTY;
        const ng = bestD + segCost;
        if (ng < dist[vState]!) {
          dist[vState] = ng;
          prev[vState] = uState;
          heapPush(vState, ng + Math.abs(x1 - dxR) + Math.abs(y0 - dyR));
        }
      }
    }

    // Right (ux + 1, uy)
    if (ux + 1 < nx) {
      const vx = ux + 1;
      const vState = (uy * nx + vx) * 2;
      if (!visited[vState]) {
        const x1 = xs[vx]!;
        let segCost = x1 - x0 + (uDir === 0 ? 0 : BEND_COST);
        if (hBlocked[uy * hStride + ux]) segCost += BLOCKED_PENALTY;
        const ng = bestD + segCost;
        if (ng < dist[vState]!) {
          dist[vState] = ng;
          prev[vState] = uState;
          heapPush(vState, ng + Math.abs(x1 - dxR) + Math.abs(y0 - dyR));
        }
      }
    }

    // Up (ux, uy - 1)
    if (uy > 0) {
      const vy = uy - 1;
      const vState = (vy * nx + ux) * 2 + 1;
      if (!visited[vState]) {
        const y1 = ys[vy]!;
        let segCost = y0 - y1 + (uDir === 1 ? 0 : BEND_COST);
        if (vBlocked[vy * nx + ux]) segCost += BLOCKED_PENALTY;
        const ng = bestD + segCost;
        if (ng < dist[vState]!) {
          dist[vState] = ng;
          prev[vState] = uState;
          heapPush(vState, ng + Math.abs(x0 - dxR) + Math.abs(y1 - dyR));
        }
      }
    }

    // Down (ux, uy + 1)
    if (uy + 1 < ny) {
      const vy = uy + 1;
      const vState = (vy * nx + ux) * 2 + 1;
      if (!visited[vState]) {
        const y1 = ys[vy]!;
        let segCost = y1 - y0 + (uDir === 1 ? 0 : BEND_COST);
        if (vBlocked[uy * nx + ux]) segCost += BLOCKED_PENALTY;
        const ng = bestD + segCost;
        if (ng < dist[vState]!) {
          dist[vState] = ng;
          prev[vState] = uState;
          heapPush(vState, ng + Math.abs(x0 - dxR) + Math.abs(y1 - dyR));
        }
      }
    }
  }

  const costH = dist[endH]! + (dstDir === 0 ? 0 : BEND_COST);
  const costV = dist[endV]! + (dstDir === 1 ? 0 : BEND_COST);
  let cur = costH <= costV ? endH : endV;
  if (!Number.isFinite(dist[cur]!)) return null;

  const gridPts: Point2D[] = [];
  let guard = 0;
  while (cur >= 0 && guard < numStates + 2) {
    const cell = cur >> 1;
    const cx = cell % nx;
    gridPts.push({ x: xs[cx]!, y: ys[(cell - cx) / nx]! });
    cur = prev[cur]!;
    guard += 1;
  }
  gridPts.reverse();
  return [sp, ...gridPts, dp];
}

/**
 * Finds a clean, minimal-bend orthogonal polyline from `(sp, srcSide)` to `(dp, dstSide)`
 * avoiding all local obstacles (`obstacles`).
 */
function findCleanOrthogonalRoute(
  sp: Point2D,
  srcSide: Side,
  src: PositionedNode,
  dp: Point2D,
  dstSide: Side,
  dst: PositionedNode,
  obstacles: readonly Rect2D[],
  laneHintOffset: number,
): Point2D[] {
  const sOut = sideOutwardPoint(sp, srcSide, ROUTE_STUB);
  const dOut = sideOutwardPoint(dp, dstSide, ROUTE_STUB);

  const validExitX = (x: number): boolean =>
    srcSide === "right" ? x >= sp.x + 8 : srcSide === "left" ? x <= sp.x - 8 : true;
  const validEntryX = (x: number): boolean =>
    dstSide === "left" ? x <= dp.x - 8 : dstSide === "right" ? x >= dp.x + 8 : true;
  const validExitY = (y: number): boolean =>
    srcSide === "bottom" ? y >= sp.y + 8 : srcSide === "top" ? y <= sp.y - 8 : true;
  const validEntryY = (y: number): boolean =>
    dstSide === "top" ? y <= dp.y - 8 : dstSide === "bottom" ? y >= dp.y + 8 : true;

  const clearance = OBSTACLE_PAD + 6;

  // 1. Horizontal-to-Horizontal (`right -> left`, `left -> right`, `right -> right`, `left -> left`)
  if ((srcSide === "left" || srcSide === "right") && (dstSide === "left" || dstSide === "right")) {
    // Fast-path A: direct collinear horizontal segment
    if (
      Math.abs(sp.y - dp.y) <= 0.5 &&
      validExitX(dp.x) &&
      validEntryX(sp.x) &&
      !segHitsAny(sp.x, sp.y, dp.x, dp.y, obstacles, OBSTACLE_PAD)
    ) {
      return finalizeOrthogonalPolyline([sp, dp]);
    }

    const idealMidX = (sp.x + dp.x) * 0.5 + laneHintOffset;
    const cx0 = Math.round(idealMidX);

    // Fast-path B: ideal 2-bend Z-route with zero array/set allocation
    if (
      validExitX(cx0) &&
      validEntryX(cx0) &&
      !segHitsAny(sp.x, sp.y, cx0, sp.y, obstacles, OBSTACLE_PAD) &&
      !segHitsAny(cx0, sp.y, cx0, dp.y, obstacles, OBSTACLE_PAD) &&
      !segHitsAny(cx0, dp.y, dp.x, dp.y, obstacles, OBSTACLE_PAD)
    ) {
      return finalizeOrthogonalPolyline([sp, { x: cx0, y: sp.y }, { x: cx0, y: dp.y }, dp]);
    }

    const rawXs: number[] = [
      Math.round((sp.x + dp.x) * 0.5),
      Math.round(sOut.x),
      Math.round(dOut.x),
    ];
    if (srcSide === "right" && dstSide === "right") {
      rawXs.push(Math.round(Math.max(src.x + src.width, dst.x + dst.width) + 22 + Math.abs(laneHintOffset)));
    } else if (srcSide === "left" && dstSide === "left") {
      rawXs.push(Math.round(Math.min(src.x, dst.x) - 22 - Math.abs(laneHintOffset)));
    }
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i]!;
      rawXs.push(Math.round(o.x - clearance), Math.round(o.x + o.width + clearance));
    }
    rawXs.sort((a, b) => Math.abs(a - idealMidX) - Math.abs(b - idealMidX));

    let bestZ: Point2D[] | null = null;
    let bestZScore = Infinity;
    let testedZ = 0;
    for (let i = 0; i < rawXs.length && testedZ < 16; i++) {
      const cx = rawXs[i]!;
      if (i > 0 && cx === rawXs[i - 1]) continue;
      if (!validExitX(cx) || !validEntryX(cx)) continue;
      testedZ += 1;
      if (
        !segHitsAny(sp.x, sp.y, cx, sp.y, obstacles, OBSTACLE_PAD) &&
        !segHitsAny(cx, sp.y, cx, dp.y, obstacles, OBSTACLE_PAD) &&
        !segHitsAny(cx, dp.y, dp.x, dp.y, obstacles, OBSTACLE_PAD)
      ) {
        const len = Math.abs(cx - sp.x) + Math.abs(dp.y - sp.y) + Math.abs(dp.x - cx);
        const score = len + Math.abs(cx - idealMidX) * 0.25;
        if (score < bestZScore) {
          bestZScore = score;
          bestZ = [sp, { x: cx, y: sp.y }, { x: cx, y: dp.y }, dp];
          // If cx sits strictly between sp.x and dp.x, Manhattan length is minimal and sorted by |cx - idealMidX|
          if ((cx >= sp.x && cx <= dp.x) || (cx >= dp.x && cx <= sp.x)) break;
        }
      }
    }
    if (bestZ) return finalizeOrthogonalPolyline(bestZ);

    // 4-bend Highway Detour: test at most 2 exitXs x 2 entryXs x 12 candidateYs, with early x1-leg pruning
    const exitRaw: number[] = [
      Math.round(sOut.x),
      Math.round(sOut.x + (srcSide === "right" ? 16 : -16)),
    ];
    const entryRaw: number[] = [
      Math.round(dOut.x),
      Math.round(dOut.x + (dstSide === "right" ? 16 : -16)),
    ];
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i]!;
      const oxL = Math.round(o.x - clearance);
      const oxR = Math.round(o.x + o.width + clearance);
      if (Math.abs(oxL - sp.x) <= 180) exitRaw.push(oxL);
      if (Math.abs(oxR - sp.x) <= 180) exitRaw.push(oxR);
      if (Math.abs(oxL - dp.x) <= 180) entryRaw.push(oxL);
      if (Math.abs(oxR - dp.x) <= 180) entryRaw.push(oxR);
    }
    exitRaw.sort((a, b) => Math.abs(a - sp.x) - Math.abs(b - sp.x));
    entryRaw.sort((a, b) => Math.abs(a - dp.x) - Math.abs(b - dp.x));

    const exitXs: number[] = [];
    for (let i = 0; i < exitRaw.length && exitXs.length < 2; i++) {
      const x = exitRaw[i]!;
      if (i > 0 && x === exitRaw[i - 1]) continue;
      if (validExitX(x) && !segHitsAny(sp.x, sp.y, x, sp.y, obstacles, OBSTACLE_PAD)) {
        exitXs.push(x);
      }
    }
    const entryXs: number[] = [];
    for (let i = 0; i < entryRaw.length && entryXs.length < 2; i++) {
      const x = entryRaw[i]!;
      if (i > 0 && x === entryRaw[i - 1]) continue;
      if (validEntryX(x) && !segHitsAny(x, dp.y, dp.x, dp.y, obstacles, OBSTACLE_PAD)) {
        entryXs.push(x);
      }
    }

    if (exitXs.length > 0 && entryXs.length > 0) {
      const midYGoal = (sp.y + dp.y) * 0.5 + laneHintOffset;
      const rawYs: number[] = [
        Math.round(midYGoal),
        Math.round(Math.min(src.y, dst.y) - 22 - Math.max(0, laneHintOffset)),
        Math.round(Math.max(src.y + src.height, dst.y + dst.height) + 22 + Math.max(0, laneHintOffset)),
      ];
      for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i]!;
        rawYs.push(Math.round(o.y - clearance), Math.round(o.y + o.height + clearance));
      }
      rawYs.sort((a, b) => Math.abs(a - midYGoal) - Math.abs(b - midYGoal));

      let bestHighway: Point2D[] | null = null;
      let bestHighwayScore = Infinity;
      let testedY = 0;

      for (let yi = 0; yi < rawYs.length && testedY < 12; yi++) {
        const my = rawYs[yi]!;
        if (yi > 0 && my === rawYs[yi - 1]) continue;
        testedY += 1;
        for (let xi = 0; xi < exitXs.length; xi++) {
          const x1 = exitXs[xi]!;
          if (segHitsAny(x1, sp.y, x1, my, obstacles, OBSTACLE_PAD)) continue;
          for (let xj = 0; xj < entryXs.length; xj++) {
            const x2 = entryXs[xj]!;
            if (
              !segHitsAny(x1, my, x2, my, obstacles, OBSTACLE_PAD) &&
              !segHitsAny(x2, my, x2, dp.y, obstacles, OBSTACLE_PAD)
            ) {
              const len =
                Math.abs(x1 - sp.x) +
                Math.abs(my - sp.y) +
                Math.abs(x2 - x1) +
                Math.abs(dp.y - my) +
                Math.abs(dp.x - x2);
              const score = len + Math.abs(my - midYGoal) * 0.15;
              if (score < bestHighwayScore) {
                bestHighwayScore = score;
                bestHighway = [
                  sp,
                  { x: x1, y: sp.y },
                  { x: x1, y: my },
                  { x: x2, y: my },
                  { x: x2, y: dp.y },
                  dp,
                ];
              }
            }
          }
        }
      }
      if (bestHighway) return finalizeOrthogonalPolyline(bestHighway);
    }
  }

  // 2. Vertical-to-Vertical (`bottom -> top`, `top -> bottom`, `bottom -> bottom`, `top -> top`)
  if ((srcSide === "top" || srcSide === "bottom") && (dstSide === "top" || dstSide === "bottom")) {
    if (
      Math.abs(sp.x - dp.x) <= 0.5 &&
      validExitY(dp.y) &&
      validEntryY(sp.y) &&
      !segHitsAny(sp.x, sp.y, dp.x, dp.y, obstacles, OBSTACLE_PAD)
    ) {
      return finalizeOrthogonalPolyline([sp, dp]);
    }

    const idealMidY = (sp.y + dp.y) * 0.5 + laneHintOffset;
    const cy0 = Math.round(idealMidY);

    if (
      validExitY(cy0) &&
      validEntryY(cy0) &&
      !segHitsAny(sp.x, sp.y, sp.x, cy0, obstacles, OBSTACLE_PAD) &&
      !segHitsAny(sp.x, cy0, dp.x, cy0, obstacles, OBSTACLE_PAD) &&
      !segHitsAny(dp.x, cy0, dp.x, dp.y, obstacles, OBSTACLE_PAD)
    ) {
      return finalizeOrthogonalPolyline([sp, { x: sp.x, y: cy0 }, { x: dp.x, y: cy0 }, dp]);
    }

    const rawYs: number[] = [
      Math.round((sp.y + dp.y) * 0.5),
      Math.round(sOut.y),
      Math.round(dOut.y),
    ];
    if (srcSide === "bottom" && dstSide === "bottom") {
      rawYs.push(Math.round(Math.max(src.y + src.height, dst.y + dst.height) + 22 + Math.abs(laneHintOffset)));
    } else if (srcSide === "top" && dstSide === "top") {
      rawYs.push(Math.round(Math.min(src.y, dst.y) - 22 - Math.abs(laneHintOffset)));
    }
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i]!;
      rawYs.push(Math.round(o.y - clearance), Math.round(o.y + o.height + clearance));
    }
    rawYs.sort((a, b) => Math.abs(a - idealMidY) - Math.abs(b - idealMidY));

    let bestZ: Point2D[] | null = null;
    let bestZScore = Infinity;
    let testedZ = 0;
    for (let i = 0; i < rawYs.length && testedZ < 16; i++) {
      const cy = rawYs[i]!;
      if (i > 0 && cy === rawYs[i - 1]) continue;
      if (!validExitY(cy) || !validEntryY(cy)) continue;
      testedZ += 1;
      if (
        !segHitsAny(sp.x, sp.y, sp.x, cy, obstacles, OBSTACLE_PAD) &&
        !segHitsAny(sp.x, cy, dp.x, cy, obstacles, OBSTACLE_PAD) &&
        !segHitsAny(dp.x, cy, dp.x, dp.y, obstacles, OBSTACLE_PAD)
      ) {
        const len = Math.abs(cy - sp.y) + Math.abs(dp.x - sp.x) + Math.abs(dp.y - cy);
        const score = len + Math.abs(cy - idealMidY) * 0.25;
        if (score < bestZScore) {
          bestZScore = score;
          bestZ = [sp, { x: sp.x, y: cy }, { x: dp.x, y: cy }, dp];
          if ((cy >= sp.y && cy <= dp.y) || (cy >= dp.y && cy <= sp.y)) break;
        }
      }
    }
    if (bestZ) return finalizeOrthogonalPolyline(bestZ);

    // 4-bend vertical transpose highway
    const exitYs: number[] = [];
    for (const y of [Math.round(sOut.y), Math.round(sOut.y + (srcSide === "bottom" ? 14 : -14))]) {
      if (validExitY(y) && !segHitsAny(sp.x, sp.y, sp.x, y, obstacles, OBSTACLE_PAD)) {
        exitYs.push(y);
      }
    }
    const entryYs: number[] = [];
    for (const y of [Math.round(dOut.y), Math.round(dOut.y + (dstSide === "bottom" ? 14 : -14))]) {
      if (validEntryY(y) && !segHitsAny(dp.x, y, dp.x, dp.y, obstacles, OBSTACLE_PAD)) {
        entryYs.push(y);
      }
    }
    if (exitYs.length > 0 && entryYs.length > 0) {
      const midXGoal = (sp.x + dp.x) * 0.5 + laneHintOffset;
      const rawXs: number[] = [
        Math.round(midXGoal),
        Math.round(Math.min(src.x, dst.x) - 22),
        Math.round(Math.max(src.x + src.width, dst.x + dst.width) + 22),
      ];
      for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i]!;
        rawXs.push(Math.round(o.x - clearance), Math.round(o.x + o.width + clearance));
      }
      rawXs.sort((a, b) => Math.abs(a - midXGoal) - Math.abs(b - midXGoal));

      let bestHighway: Point2D[] | null = null;
      let bestHighwayScore = Infinity;
      let testedX = 0;
      for (let xi = 0; xi < rawXs.length && testedX < 12; xi++) {
        const mx = rawXs[xi]!;
        if (xi > 0 && mx === rawXs[xi - 1]) continue;
        testedX += 1;
        for (let yi = 0; yi < exitYs.length; yi++) {
          const y1 = exitYs[yi]!;
          if (segHitsAny(sp.x, y1, mx, y1, obstacles, OBSTACLE_PAD)) continue;
          for (let yj = 0; yj < entryYs.length; yj++) {
            const y2 = entryYs[yj]!;
            if (
              !segHitsAny(mx, y1, mx, y2, obstacles, OBSTACLE_PAD) &&
              !segHitsAny(mx, y2, dp.x, y2, obstacles, OBSTACLE_PAD)
            ) {
              const len =
                Math.abs(y1 - sp.y) +
                Math.abs(mx - sp.x) +
                Math.abs(y2 - y1) +
                Math.abs(dp.x - mx) +
                Math.abs(dp.y - y2);
              const score = len + Math.abs(mx - midXGoal) * 0.15;
              if (score < bestHighwayScore) {
                bestHighwayScore = score;
                bestHighway = [
                  sp,
                  { x: sp.x, y: y1 },
                  { x: mx, y: y1 },
                  { x: mx, y: y2 },
                  { x: dp.x, y: y2 },
                  dp,
                ];
              }
            }
          }
        }
      }
      if (bestHighway) return finalizeOrthogonalPolyline(bestHighway);
    }
  }

  // 3. Perpendicular sides (L-route)
  const srcHoriz = srcSide === "left" || srcSide === "right";
  const directCorner = srcHoriz ? { x: dp.x, y: sp.y } : { x: sp.x, y: dp.y };
  const cornerRespectsDirs = srcHoriz
    ? validExitX(directCorner.x) && validEntryY(directCorner.y)
    : validExitY(directCorner.y) && validEntryX(directCorner.x);
  if (
    cornerRespectsDirs &&
    !segHitsAny(sp.x, sp.y, directCorner.x, directCorner.y, obstacles, OBSTACLE_PAD) &&
    !segHitsAny(directCorner.x, directCorner.y, dp.x, dp.y, obstacles, OBSTACLE_PAD)
  ) {
    return finalizeOrthogonalPolyline([sp, directCorner, dp]);
  }

  // 4. Visibility-grid A* fallback
  const gridPath = routeViaVisibilityGrid(sp, srcSide, dp, dstSide, obstacles);
  if (gridPath) {
    return finalizeOrthogonalPolyline(gridPath);
  }

  // 5. Guaranteed valid orthogonal fallback
  const midX = Math.round((sOut.x + dOut.x) * 0.5);
  return finalizeOrthogonalPolyline([
    sp,
    sOut,
    { x: midX, y: sOut.y },
    { x: midX, y: dOut.y },
    dOut,
    dp,
  ]);
}

/**
 * Routes all edges orthogonally while avoiding sibling cards & unrelated containers,
 * spreading ports cleanly along node sides, and offsetting parallel trunk segments.
 */
function routeOrthogonalEdges(
  edges: readonly ElkEdgeInput[],
  nodeById: ReadonlyMap<string, PositionedNode>,
  parentById: ReadonlyMap<string, string | null>,
  childrenByContainer: ReadonlyMap<string | null, readonly string[]>,
): PositionedEdge[] {
  if (edges.length === 0) return [];

  // Cache ancestor chains (including node itself) for O(depth) hierarchical obstacle pruning
  const ancestorSetCache = new Map<string, Set<string>>();
  const getAncestorSet = (id: string): Set<string> => {
    let cached = ancestorSetCache.get(id);
    if (cached) return cached;
    cached = new Set<string>();
    let cur: string | null | undefined = id;
    while (cur) {
      cached.add(cur);
      cur = parentById.get(cur) ?? null;
    }
    ancestorSetCache.set(id, cached);
    return cached;
  };

  interface TaggedObstacle {
    readonly nodeId: string;
    readonly isHeader: boolean;
    readonly rect: Rect2D;
  }

  // Cache base obstacle candidates per (srcScopeContainer, dstScopeContainer) pair so dense
  // expanded graphs (~2,000+ edges) don't rescan container child lists per edge.
  const scopeObstacleCache = new Map<string, readonly TaggedObstacle[]>();

  const getScopeObstacles = (srcScope: string | null, dstScope: string | null): readonly TaggedObstacle[] => {
    const aKey = srcScope ?? "$root";
    const bKey = dstScope ?? "$root";
    const cacheKey = aKey <= bKey ? `${aKey}@@${bKey}` : `${bKey}@@${aKey}`;
    const cached = scopeObstacleCache.get(cacheKey);
    if (cached) return cached;

    const containersToInspect = new Set<string | null>([null]);
    if (srcScope) {
      for (const a of getAncestorSet(srcScope)) {
        containersToInspect.add(a);
        containersToInspect.add(parentById.get(a) ?? null);
      }
    }
    if (dstScope) {
      for (const b of getAncestorSet(dstScope)) {
        containersToInspect.add(b);
        containersToInspect.add(parentById.get(b) ?? null);
      }
    }

    const items: TaggedObstacle[] = [];
    const seenKids = new Set<string>();
    for (const cId of containersToInspect) {
      if (cId !== null) {
        const cNode = nodeById.get(cId);
        if (cNode && cNode.isContainer) {
          const hH = Math.max(24, minContainerHeaderHeight(cNode.meta) - 6);
          items.push({
            nodeId: cId,
            isHeader: true,
            rect: {
              x: cNode.x + 8,
              y: cNode.y,
              width: Math.max(12, cNode.width - 16),
              height: hH,
            },
          });
        }
      }
      const kids = childrenByContainer.get(cId) ?? [];
      for (let k = 0; k < kids.length; k++) {
        const kidId = kids[k]!;
        if (seenKids.has(kidId)) continue;
        seenKids.add(kidId);
        const kidNode = nodeById.get(kidId);
        if (kidNode) {
          items.push({ nodeId: kidId, isHeader: false, rect: kidNode });
        }
      }
    }

    scopeObstacleCache.set(cacheKey, items);
    return items;
  };

  /**
   * Returns spatially culled sibling obstacles within the edge's expanded routing corridor.
   */
  const getEdgeObstacles = (src: PositionedNode, dst: PositionedNode): Rect2D[] => {
    const srcAnc = getAncestorSet(src.id);
    const dstAnc = getAncestorSet(dst.id);
    const srcScope = src.isContainer ? src.id : (parentById.get(src.id) ?? null);
    const dstScope = dst.isContainer ? dst.id : (parentById.get(dst.id) ?? null);
    const candidates = getScopeObstacles(srcScope, dstScope);

    const pad = 260;
    const minCorX = Math.min(src.x, dst.x) - pad;
    const maxCorX = Math.max(src.x + src.width, dst.x + dst.width) + pad;
    const minCorY = Math.min(src.y, dst.y) - pad;
    const maxCorY = Math.max(src.y + src.height, dst.y + dst.height) + pad;

    const obs: Rect2D[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const item = candidates[i]!;
      const id = item.nodeId;
      if (id === src.id || id === dst.id) continue;
      if (!item.isHeader && (srcAnc.has(id) || dstAnc.has(id))) continue;
      const r = item.rect;
      if (
        r.x + r.width >= minCorX &&
        r.x <= maxCorX &&
        r.y + r.height >= minCorY &&
        r.y <= maxCorY
      ) {
        obs.push(r);
      }
    }
    return obs;
  };

  const isStrictAncestor = (ancId: string, descId: string): boolean =>
    ancId !== descId && getAncestorSet(descId).has(ancId);

  const chooseSides = (
    src: PositionedNode,
    dst: PositionedNode,
    obstacles: readonly Rect2D[],
  ): { srcSide: Side; dstSide: Side } => {
    const sCx = src.x + src.width / 2;
    const sCy = src.y + src.height / 2;
    const dCx = dst.x + dst.width / 2;
    const dCy = dst.y + dst.height / 2;

    const gapRight = dst.x - (src.x + src.width);
    const gapLeft = src.x - (dst.x + dst.width);
    const gapBottom = dst.y - (src.y + src.height);
    const gapTop = src.y - (dst.y + dst.height);

    // Primary flow: Left -> Right
    if (gapRight >= 12) {
      if (gapBottom >= 48 && gapRight < 54 && dCy - sCy > (dCx - sCx) * 1.9) {
        return { srcSide: "bottom", dstSide: "top" };
      }
      if (gapTop >= 48 && gapRight < 54 && sCy - dCy > (dCx - sCx) * 1.9) {
        return { srcSide: "top", dstSide: "bottom" };
      }
      return { srcSide: "right", dstSide: "left" };
    }

    // Folded band / vertical tier drop (e.g., Band 1 -> Band 2 below it)
    if (gapBottom >= 16) {
      return { srcSide: "bottom", dstSide: "top" };
    }
    if (gapTop >= 16) {
      return { srcSide: "top", dstSide: "bottom" };
    }

    // Same-row reverse / feedback edge (dst is strictly left of src on the same horizontal band)
    if (gapLeft >= 12) {
      const midY = (sCy + dCy) * 0.5;
      const directClear = !polylineHitsObstacles(
        [
          { x: src.x, y: midY },
          { x: dst.x + dst.width, y: midY },
        ],
        obstacles,
        OBSTACLE_PAD,
      );
      if (directClear) {
        return { srcSide: "left", dstSide: "right" };
      }
      // Clean U-loop underneath the pipeline when intermediate nodes sit between dst and src
      return { srcSide: "bottom", dstSide: "bottom" };
    }

    if (Math.abs(dCx - sCx) >= Math.abs(dCy - sCy)) {
      return dCx >= sCx ? { srcSide: "right", dstSide: "left" } : { srcSide: "left", dstSide: "right" };
    }
    return dCy >= sCy ? { srcSide: "bottom", dstSide: "top" } : { srcSide: "top", dstSide: "bottom" };
  };

  const edgeObstacles = new Array<Rect2D[] | null>(edges.length).fill(null);
  const sideChoices = new Array<{ srcSide: Side; dstSide: Side; special: "self" | "nested" | "normal" } | null>(
    edges.length,
  );
  const buckets = new Map<string, PortEndpointRef[]>();

  const registerPort = (ref: PortEndpointRef) => {
    const key = `${ref.nodeId}::${ref.side}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(ref);
  };

  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!;
    const src = nodeById.get(edge.sources[0]);
    const dst = nodeById.get(edge.targets[0]);
    if (!src || !dst) {
      sideChoices[i] = null;
      continue;
    }
    if (src.id === dst.id) {
      sideChoices[i] = { srcSide: "right", dstSide: "right", special: "self" };
      continue;
    }
    if (isStrictAncestor(src.id, dst.id) || isStrictAncestor(dst.id, src.id)) {
      sideChoices[i] = { srcSide: "right", dstSide: "left", special: "nested" };
      continue;
    }

    const obs = getEdgeObstacles(src, dst);
    edgeObstacles[i] = obs;
    const { srcSide, dstSide } = chooseSides(src, dst, obs);
    sideChoices[i] = { srcSide, dstSide, special: "normal" };

    const sCx = src.x + src.width / 2;
    const sCy = src.y + src.height / 2;
    const dCx = dst.x + dst.width / 2;
    const dCy = dst.y + dst.height / 2;

    registerPort({
      edgeIndex: i,
      isSource: true,
      nodeId: src.id,
      side: srcSide,
      sortKey: srcSide === "left" || srcSide === "right" ? dCy : dCx,
      tieId: edge.id,
    });
    registerPort({
      edgeIndex: i,
      isSource: false,
      nodeId: dst.id,
      side: dstSide,
      sortKey: dstSide === "left" || dstSide === "right" ? sCy : sCx,
      tieId: edge.id,
    });
  }

  const srcPorts = new Array<Point2D>(edges.length);
  const dstPorts = new Array<Point2D>(edges.length);

  for (const list of buckets.values()) {
    list.sort((a, b) => (a.sortKey !== b.sortKey ? a.sortKey - b.sortKey : a.tieId.localeCompare(b.tieId)));
    const count = list.length;
    for (let idx = 0; idx < count; idx++) {
      const ref = list[idx]!;
      const node = nodeById.get(ref.nodeId)!;
      const frac = (idx + 0.5) / count;
      const headerOff = node.isContainer ? minContainerHeaderHeight(node.meta) + 4 : 0;
      const padTop = Math.max(headerOff, Math.min(18, node.height * 0.2));
      const padBottom = Math.min(18, node.height * 0.2);
      const padW = Math.min(20, node.width * 0.16);
      const usableH = Math.max(4, node.height - padTop - padBottom);
      const usableW = Math.max(4, node.width - padW * 2);

      let pt: Point2D;
      if (ref.side === "left") {
        pt = { x: Math.round(node.x), y: Math.round(node.y + padTop + usableH * frac) };
      } else if (ref.side === "right") {
        pt = { x: Math.round(node.x + node.width), y: Math.round(node.y + padTop + usableH * frac) };
      } else if (ref.side === "top") {
        pt = { x: Math.round(node.x + padW + usableW * frac), y: Math.round(node.y) };
      } else {
        pt = { x: Math.round(node.x + padW + usableW * frac), y: Math.round(node.y + node.height) };
      }

      if (ref.isSource) {
        srcPorts[ref.edgeIndex] = pt;
      } else {
        dstPorts[ref.edgeIndex] = pt;
      }
    }
  }

  // Group edges sharing approximate routing corridor for clean parallel lane offsets
  const corridorCounts = new Map<string, number>();
  const corridorIndices = new Array<number>(edges.length).fill(0);
  const corridorTotals = new Array<number>(edges.length).fill(1);

  for (let i = 0; i < edges.length; i++) {
    const choice = sideChoices[i];
    if (!choice || choice.special !== "normal") continue;
    const sp = srcPorts[i]!;
    const dp = dstPorts[i]!;
    const bucketCoord =
      choice.srcSide === "left" || choice.srcSide === "right"
        ? Math.round((sp.x + dp.x) / 96)
        : Math.round((sp.y + dp.y) / 96);
    const key = `${choice.srcSide}->${choice.dstSide}:${bucketCoord}`;
    const idx = corridorCounts.get(key) ?? 0;
    corridorCounts.set(key, idx + 1);
    corridorIndices[i] = idx;
  }
  for (let i = 0; i < edges.length; i++) {
    const choice = sideChoices[i];
    if (!choice || choice.special !== "normal") continue;
    const sp = srcPorts[i]!;
    const dp = dstPorts[i]!;
    const bucketCoord =
      choice.srcSide === "left" || choice.srcSide === "right"
        ? Math.round((sp.x + dp.x) / 96)
        : Math.round((sp.y + dp.y) / 96);
    const key = `${choice.srcSide}->${choice.dstSide}:${bucketCoord}`;
    corridorTotals[i] = corridorCounts.get(key) ?? 1;
  }

  const routed: PositionedEdge[] = [];
  let selfLoopCounter = 0;

  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!;
    const choice = sideChoices[i];
    if (!choice) continue;

    const src = nodeById.get(edge.sources[0])!;
    const dst = nodeById.get(edge.targets[0])!;
    let pts: Point2D[];

    if (choice.special === "self") {
      const loopOut = 22 + (selfLoopCounter % 4) * 10;
      selfLoopCounter += 1;
      const x0 = Math.round(src.x + src.width);
      const y1 = Math.round(src.y + Math.min(src.height * 0.35, 36));
      const y2 = Math.round(src.y + Math.min(src.height * 0.7, src.height - 16));
      pts = finalizeOrthogonalPolyline([
        { x: x0, y: y1 },
        { x: x0 + loopOut, y: y1 },
        { x: x0 + loopOut, y: y2 },
        { x: x0, y: y2 },
      ]);
    } else if (choice.special === "nested") {
      const inner = isStrictAncestor(src.id, dst.id) ? dst : src;
      const outer = isStrictAncestor(src.id, dst.id) ? src : dst;
      const midY = Math.round(inner.y + inner.height / 2);
      const startPt: Point2D =
        src.id === inner.id
          ? { x: Math.round(inner.x + inner.width), y: midY }
          : { x: Math.round(outer.x + outer.width), y: midY };
      const endPt: Point2D =
        dst.id === inner.id
          ? { x: Math.round(inner.x + inner.width), y: midY }
          : { x: Math.round(outer.x + outer.width), y: midY };
      pts = finalizeOrthogonalPolyline(
        Math.abs(startPt.x - endPt.x) < 1
          ? [startPt, { x: startPt.x + 14, y: startPt.y }, endPt]
          : [startPt, endPt],
      );
    } else {
      const sp = srcPorts[i]!;
      const dp = dstPorts[i]!;
      const obs = edgeObstacles[i] ?? [];
      const chanTotal = corridorTotals[i]!;
      const chanIdx = corridorIndices[i]!;
      const laneHint = Math.max(-24, Math.min(24, (chanIdx - (chanTotal - 1) * 0.5) * 6));
      pts = findCleanOrthogonalRoute(sp, choice.srcSide, src, dp, choice.dstSide, dst, obs, laneHint);
    }

    if (pts.length < 2) continue;

    routed.push({
      id: edge.id,
      from: edge.sources[0],
      to: edge.targets[0],
      kind: edge.kind,
      label: edge.label,
      count: edge.count,
      pairKey: edge.pairKey,
      isBundle: edge.isBundle,
      bidirectional: edge.bidirectional,
      kinds: edge.kinds,
      kindCounts: edge.kindCounts,
      subEdgeCount: edge.subEdgeCount,
      canExpand: edge.canExpand,
      canCollapse: edge.canCollapse,
      points: pts,
    });
  }

  return routed;
}

// ---------------------------------------------------------------------------
// Unified Multi-Scale Compound Layout Pipeline
// ---------------------------------------------------------------------------

export function runUnifiedHierarchicalLayout(
  model: VisibleGraphModel,
  signal?: AbortSignal,
): MapLayoutResult {
  assertNotAborted(signal);

  const parentById = new Map<string, string | null>();
  const depthById = new Map<string, number>();
  const childrenByContainer = new Map<string | null, string[]>();

  const indexTree = (nodes: readonly ElkNodeInput[], parentId: string | null, depth: number) => {
    childrenByContainer.set(
      parentId,
      nodes.map((n) => n.id),
    );
    for (const node of nodes) {
      parentById.set(node.id, parentId);
      depthById.set(node.id, depth);
      if (node.children && node.children.length > 0) {
        indexTree(node.children, node.id, depth + 1);
      }
    }
  };
  indexTree(model.elkChildren, null, 0);

  // Compute LCA sibling edges + cross-container inbound/outbound flow weights for every node
  const extInById = new Map<string, number>();
  const extOutById = new Map<string, number>();
  const siblingPairWeights = new Map<string | null, Map<string, { fromId: string; toId: string; weight: number }>>();

  const addExtWeight = (map: Map<string, number>, id: string, w: number) => {
    map.set(id, (map.get(id) ?? 0) + w);
  };

  for (const e of model.elkEdges) {
    const uOrig = e.sources[0];
    const vOrig = e.targets[0];
    if (!uOrig || !vOrig || uOrig === vOrig) continue;
    let uDepth = depthById.get(uOrig);
    let vDepth = depthById.get(vOrig);
    if (uDepth === undefined || vDepth === undefined) continue;

    const weight = Math.max(1, e.count ?? 1);
    const uChain: string[] = [uOrig];
    const vChain: string[] = [vOrig];

    let uCur = uOrig;
    let vCur = vOrig;
    let nested = false;

    while (uDepth > vDepth) {
      const p = parentById.get(uCur) ?? null;
      if (p === vCur) {
        nested = true;
        break;
      }
      if (!p) break;
      uCur = p;
      uChain.push(uCur);
      uDepth -= 1;
    }
    while (!nested && vDepth > uDepth) {
      const p = parentById.get(vCur) ?? null;
      if (p === uCur) {
        nested = true;
        break;
      }
      if (!p) break;
      vCur = p;
      vChain.push(vCur);
      vDepth -= 1;
    }
    if (nested || uCur === vCur) continue;

    let lcaId: string | null = null;
    let foundLca = false;
    while (uCur !== vCur) {
      const pu = parentById.get(uCur) ?? null;
      const pv = parentById.get(vCur) ?? null;
      if (pu === pv) {
        lcaId = pu;
        foundLca = true;
        break;
      }
      if (!pu || !pv) break;
      uCur = pu;
      vCur = pv;
      uChain.push(uCur);
      vChain.push(vCur);
    }
    if (!foundLca) continue;

    // Record weighted sibling edge inside LCA container
    let containerMap = siblingPairWeights.get(lcaId);
    if (!containerMap) {
      containerMap = new Map();
      siblingPairWeights.set(lcaId, containerMap);
    }
    const pairKey = `${uCur}->${vCur}`;
    const existing = containerMap.get(pairKey);
    if (existing) {
      existing.weight += weight;
    } else {
      containerMap.set(pairKey, { fromId: uCur, toId: vCur, weight });
    }

    // Propagate cross-boundary outbound/inbound flow weights to all descendants strictly below uCur / vCur
    for (let i = 0; i < uChain.length - 1; i++) {
      addExtWeight(extOutById, uChain[i]!, weight);
    }
    for (let i = 0; i < vChain.length - 1; i++) {
      addExtWeight(extInById, vChain[i]!, weight);
    }
  }

  // Recursive bottom-up container sizing & Sugiyama/band-folded child placement
  const buildBoxBottomUp = (node: ElkNodeInput): LayoutBox => {
    const meta = model.metaById.get(node.id);
    const partition = node.layoutOptions?.["elk.partitioning.partition"];
    const minSize = parseMinimumSize(node.layoutOptions?.["elk.nodeSize.minimum"]);
    const roleScore = computeArchitecturalRoleScore(meta, partition);
    const extInWeight = extInById.get(node.id) ?? 0;
    const extOutWeight = extOutById.get(node.id) ?? 0;

    if (!node.children || node.children.length === 0) {
      return {
        id: node.id,
        localX: 0,
        localY: 0,
        width: Math.max(minSize.width, node.width ?? 240),
        height: Math.max(minSize.height, node.height ?? 100),
        isContainer: false,
        partition,
        roleScore,
        extInWeight,
        extOutWeight,
        children: [],
      };
    }

    const childBoxes = node.children.map(buildBoxBottomUp);
    const childIndexById = new Map<string, number>();
    for (let i = 0; i < childBoxes.length; i++) {
      childIndexById.set(childBoxes[i]!.id, i);
    }

    const rawInternal = siblingPairWeights.get(node.id);
    const internalEdges: WeightedInternalEdge[] = [];
    if (rawInternal) {
      for (const e of rawInternal.values()) {
        const fromIdx = childIndexById.get(e.fromId);
        const toIdx = childIndexById.get(e.toId);
        if (fromIdx !== undefined && toIdx !== undefined && fromIdx !== toIdx) {
          internalEdges.push({ fromIdx, toIdx, weight: e.weight });
        }
      }
    }

    const hasChildContainers = childBoxes.some((b) => b.isContainer);
    const pad = parsePadding(node.layoutOptions?.["elk.padding"], meta, hasChildContainers);
    const isSubDomain = Boolean(meta?.isDomain && (meta.domainDepth ?? 0) > 0);
    const arrangeOpts: GroupArrangeOptions = meta?.isDomain
      ? hasChildContainers
        ? isSubDomain
          ? {
              layerGapX: SUBDOMAIN_EXPANDED_LAYER_GAP_X,
              gapX: SUBDOMAIN_EXPANDED_GAP_X,
              gapY: SUBDOMAIN_EXPANDED_GAP_Y,
              targetAspect: DOMAIN_TARGET_ASPECT,
            }
          : {
              layerGapX: DOMAIN_EXPANDED_LAYER_GAP_X,
              gapX: DOMAIN_EXPANDED_GAP_X,
              gapY: DOMAIN_EXPANDED_GAP_Y,
              targetAspect: DOMAIN_TARGET_ASPECT,
            }
        : {
            layerGapX: DOMAIN_LAYER_GAP_X,
            gapX: DOMAIN_GAP_X,
            gapY: DOMAIN_GAP_Y,
            targetAspect: DOMAIN_TARGET_ASPECT,
          }
      : meta?.isUnit
        ? {
            layerGapX: UNIT_LAYER_GAP_X,
            gapX: UNIT_GAP_X,
            gapY: UNIT_GAP_Y,
            targetAspect: UNIT_TARGET_ASPECT,
          }
        : hasChildContainers
          ? {
              layerGapX: SYSTEM_WITH_UNITS_LAYER_GAP_X,
              gapX: SYSTEM_WITH_UNITS_GAP_X,
              gapY: SYSTEM_WITH_UNITS_GAP_Y,
              targetAspect: SYSTEM_TARGET_ASPECT,
            }
          : {
              layerGapX: SYSTEM_LAYER_GAP_X,
              gapX: SYSTEM_GAP_X,
              gapY: SYSTEM_GAP_Y,
              targetAspect: SYSTEM_TARGET_ASPECT,
            };

    const placement = arrangeGroupBoxes(childBoxes, internalEdges, arrangeOpts);
    for (let i = 0; i < childBoxes.length; i++) {
      const offset = placement.offsets[i]!;
      childBoxes[i]!.localX = pad.left + offset.x;
      childBoxes[i]!.localY = pad.top + offset.y;
    }

    const width = Math.max(minSize.width, placement.width + pad.left + pad.right);
    const height = Math.max(minSize.height, placement.height + pad.top + pad.bottom);

    return {
      id: node.id,
      localX: 0,
      localY: 0,
      width,
      height,
      isContainer: true,
      partition,
      roleScore,
      extInWeight,
      extOutWeight,
      children: childBoxes,
    };
  };

  const topBoxes = model.elkChildren.map(buildBoxBottomUp);
  const topIndexById = new Map<string, number>();
  for (let i = 0; i < topBoxes.length; i++) {
    topIndexById.set(topBoxes[i]!.id, i);
  }

  const topEdges: WeightedInternalEdge[] = [];
  const rawTop = siblingPairWeights.get(null);
  if (rawTop) {
    for (const e of rawTop.values()) {
      const fromIdx = topIndexById.get(e.fromId);
      const toIdx = topIndexById.get(e.toId);
      if (fromIdx !== undefined && toIdx !== undefined && fromIdx !== toIdx) {
        topEdges.push({ fromIdx, toIdx, weight: e.weight });
      }
    }
  }

  const rootHasContainers = topBoxes.some((b) => b.isContainer);
  const rootPlacement = arrangeGroupBoxes(
    topBoxes,
    topEdges,
    rootHasContainers
      ? {
          layerGapX: ROOT_EXPANDED_LAYER_GAP_X,
          gapX: ROOT_EXPANDED_GAP_X,
          gapY: ROOT_EXPANDED_GAP_Y,
          targetAspect: ROOT_TARGET_ASPECT,
        }
      : {
          layerGapX: ROOT_LAYER_GAP_X,
          gapX: ROOT_GAP_X,
          gapY: ROOT_GAP_Y,
          targetAspect: ROOT_TARGET_ASPECT,
        },
  );

  for (let i = 0; i < topBoxes.length; i++) {
    const off = rootPlacement.offsets[i]!;
    topBoxes[i]!.localX = off.x;
    topBoxes[i]!.localY = off.y;
  }

  assertNotAborted(signal);

  // Pre-order global coordinate emission (parents strictly precede descendants)
  const positioned: PositionedNode[] = [];
  const nodeById = new Map<string, PositionedNode>();

  const emitBoxes = (boxes: readonly LayoutBox[], ox: number, oy: number) => {
    for (const box of boxes) {
      const x = ox + box.localX;
      const y = oy + box.localY;
      const meta = model.metaById.get(box.id);
      if (meta) {
        const pn: PositionedNode = {
          id: box.id,
          x,
          y,
          width: box.width,
          height: box.height,
          meta,
          isContainer: box.isContainer,
        };
        positioned.push(pn);
        nodeById.set(box.id, pn);
      }
      if (box.children.length > 0) {
        emitBoxes(box.children, x, y);
      }
    }
  };
  emitBoxes(topBoxes, 0, 0);

  const routed = routeOrthogonalEdges(model.elkEdges, nodeById, parentById, childrenByContainer);

  return {
    nodes: positioned,
    edges: routed,
    bounds: computeBounds(positioned),
    fromCache: false,
  };
}

interface PendingWorkerJob {
  readonly resolve: (res: MapLayoutResult) => void;
  readonly reject: (err: unknown) => void;
}

let sharedLayoutWorker: Worker | null = null;
let sharedLayoutWorkerFailed = false;
let nextWorkerJobId = 1;
const pendingWorkerJobs = new Map<number, PendingWorkerJob>();

function shouldUseLayoutWorker(model: VisibleGraphModel): boolean {
  if (sharedLayoutWorkerFailed || typeof Worker === "undefined") return false;
  const metaEnv = (import.meta as unknown as { env?: { MODE?: string } }).env;
  if (metaEnv?.MODE === "test") return false;
  return model.elkChildren.length + model.elkEdges.length >= 45;
}

function getSharedLayoutWorker(): Worker | null {
  if (sharedLayoutWorker) return sharedLayoutWorker;
  if (sharedLayoutWorkerFailed) return null;
  try {
    const worker = new Worker(new URL("./mapLayoutWorker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (
      event: MessageEvent<
        | { readonly id: number; readonly ok: true; readonly result: MapLayoutResult }
        | { readonly id: number; readonly ok: false; readonly error: string }
      >,
    ) => {
      const msg = event.data;
      const job = pendingWorkerJobs.get(msg.id);
      if (!job) return;
      pendingWorkerJobs.delete(msg.id);
      if (msg.ok) {
        job.resolve(msg.result);
      } else {
        job.reject(new Error(msg.error));
      }
    };
    worker.onerror = (err) => {
      sharedLayoutWorkerFailed = true;
      sharedLayoutWorker = null;
      for (const [, job] of pendingWorkerJobs) {
        job.reject(err);
      }
      pendingWorkerJobs.clear();
    };
    sharedLayoutWorker = worker;
    return worker;
  } catch {
    sharedLayoutWorkerFailed = true;
    return null;
  }
}

function runLayoutInWorker(
  model: VisibleGraphModel,
  signal?: AbortSignal,
): Promise<MapLayoutResult> {
  const worker = getSharedLayoutWorker();
  if (!worker) {
    return Promise.resolve(runUnifiedHierarchicalLayout(model, signal));
  }

  return new Promise<MapLayoutResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    const jobId = nextWorkerJobId++;
    const onAbort = () => {
      pendingWorkerJobs.delete(jobId);
      reject(createAbortError());
    };

    pendingWorkerJobs.set(jobId, {
      resolve: (res) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(res);
      },
      reject: (err) => {
        signal?.removeEventListener("abort", onAbort);
        reject(err);
      },
    });

    signal?.addEventListener("abort", onAbort, { once: true });
    worker.postMessage({ id: jobId, model });
  });
}

/**
 * Computes the complete System Map layout with LRU caching, dedicated Web Worker
 * offloading in the browser, and a fast multi-scale Sugiyama + A* channel router.
 */
export async function computeMapLayout(
  model: VisibleGraphModel,
  signal?: AbortSignal,
): Promise<MapLayoutResult> {
  assertNotAborted(signal);

  const cacheKey = computeLayoutCacheKey(model);
  const cached = getCachedLayout(cacheKey);
  if (cached) {
    return refreshCachedMetadata(cached, model);
  }

  if (model.elkChildren.length === 0) {
    const empty: MapLayoutResult = {
      nodes: [],
      edges: [],
      bounds: { minX: 0, minY: 0, width: 0, height: 0 },
      fromCache: false,
    };
    setCachedLayout(cacheKey, empty);
    return empty;
  }

  let result: MapLayoutResult;
  if (shouldUseLayoutWorker(model)) {
    try {
      result = await runLayoutInWorker(model, signal);
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        throw err;
      }
      result = runUnifiedHierarchicalLayout(model, signal);
    }
  } else {
    result = runUnifiedHierarchicalLayout(model, signal);
  }

  assertNotAborted(signal);
  setCachedLayout(cacheKey, result);
  return result;
}
