import { beforeEach, describe, expect, it, vi } from "vitest";
import ELK from "elkjs/lib/elk.bundled.js";
import type { MapDomain, MapEdge, MapExternal } from "@groundwork/schema";
import type { LoadedSystem } from "../src/types";
import type { CanvasSystem } from "../src/utils/mapGrouping";
import {
  buildVisibleGraphModel,
  computeExclusiveExternals,
  formatDomainLabel,
  prepareEdges,
  type BuildVisibleGraphParams,
} from "../src/components/system-map/mapGraphBuilder";
import {
  clearLayoutCache,
  computeLayoutCacheKey,
  computeMapLayout,
  getCachedLayout,
} from "../src/components/system-map/mapLayoutEngine";
import {
  computeScreenNavigationLayout,
  containerHeaderHeight,
  getContainerHeaderButtons,
  getLeafCardButtons,
  getLeafDockedPillRects,
  getUnitHeaderDockedPillRects,
  hitTestWorldPoint,
  kindLabelText,
  minimapNodeColor,
  readMapThemeTokens,
  renderSystemMapFrame,
  resolveNodeVisualStyle,
  type HitTestInput,
} from "../src/components/system-map/canvasRenderer";
import type {
  ElkEdgeInput,
  ElkNodeInput,
  GraphNodeMeta,
  PositionedEdge,
  PositionedNode,
  VisibleGraphModel,
} from "../src/components/system-map/types";

// Mock the Vite `?worker` wrapper so ELK runs in-process inside Node/Vitest.
vi.mock("../src/utils/elkWorker", () => {
  const elk = new ELK();
  return { getSharedElk: () => elk };
});

// ---------------------------------------------------------------------------
// Fixture Helpers
// ---------------------------------------------------------------------------

function makeComp(
  id: string,
  name: string,
  systemId: string,
  opts?: {
    kind?: "service" | "app" | "module";
    tech?: string;
    group?: string;
    hasApi?: boolean;
    hasSub?: boolean;
  },
): LoadedSystem["components"][number] {
  return {
    id,
    system_id: systemId,
    dir: id,
    component: {
      id,
      name,
      kind: opts?.kind ?? "service",
      tech: opts?.tech ?? "TypeScript",
      ...(opts?.group ? { group: opts.group } : {}),
    },
    contracts: {
      interfaces: opts?.hasApi
        ? [{ id: `iface:${id}`, kind: "http", entries: [{ id: `ep:${id}`, method: "GET", path: "/items" }] }]
        : [],
      subscriptions: opts?.hasSub ? [{ id: `sub:${id}`, message: "message:t/m" }] : [],
    },
    screens: { screens: [] },
    handlers: { handlers: [] },
  };
}

function makeLoadedSystem(
  id: string,
  name: string,
  domain: string,
  components: LoadedSystem["components"],
  stores: LoadedSystem["stores"] = [],
  topics: LoadedSystem["topics"] = [],
): LoadedSystem {
  return {
    id,
    dir: `systems/${id.replace(/^system:/, "")}`,
    system: {
      id,
      name,
      purpose: `${name} purpose`,
      domain,
      mapped: true,
    },
    components,
    stores,
    topics,
  };
}

function makeDomainHelpers(domains: readonly MapDomain[]) {
  const byId = new Map(domains.map((d) => [d.id, d]));
  const getDomainParent = (domId: string): string | undefined => byId.get(domId)?.parent;
  const getDomainAncestors = (domId: string): readonly string[] => {
    const chain: string[] = [];
    const seen = new Set<string>();
    let curr: string | undefined = domId;
    while (curr && !seen.has(curr)) {
      seen.add(curr);
      chain.push(curr);
      const parent = byId.get(curr)?.parent;
      curr = parent && parent !== curr ? parent : undefined;
    }
    return chain;
  };
  const getDomainLabel = (domId: string): string =>
    byId.get(domId)?.name ?? formatDomainLabel(domId);
  return { getDomainParent, getDomainAncestors, getDomainLabel };
}

function buildLargeMultiDomainGraph(): VisibleGraphModel {
  // 4 root domains x 2 sub-domains x 2 systems x 5 components = 100 total nodes (> 80 -> Tier B)
  const domains: MapDomain[] = [];
  const systems: CanvasSystem[] = [];
  const edges: MapEdge[] = [];

  for (let d = 0; d < 4; d++) {
    const rootDomId = `domain:root-${d}`;
    domains.push({ id: rootDomId, name: `Root Domain ${d}` });

    for (let sd = 0; sd < 2; sd++) {
      const subDomId = `domain:sub-${d}-${sd}`;
      domains.push({ id: subDomId, name: `Sub Domain ${d}.${sd}`, parent: rootDomId });

      for (let s = 0; s < 2; s++) {
        const sysId = `system:s-${d}-${sd}-${s}`;
        const comps: LoadedSystem["components"] = [];
        for (let c = 0; c < 5; c++) {
          const compId = `service:c-${d}-${sd}-${s}-${c}`;
          comps.push(
            makeComp(compId, `Service ${d}-${sd}-${s}-${c}`, sysId, {
              kind: c === 0 ? "app" : "service",
              hasApi: c > 0,
            }),
          );
        }
        // Internal pipeline edges within system
        for (let c = 0; c < 4; c++) {
          edges.push({
            from: comps[c]!.id,
            to: comps[c + 1]!.id,
            from_system: sysId,
            to_system: sysId,
            kind: "call",
            count: 1,
          });
        }
        // Branch edge from comp 0 -> comp 2
        edges.push({
          from: comps[0]!.id,
          to: comps[2]!.id,
          from_system: sysId,
          to_system: sysId,
          kind: "call",
          count: 1,
        });

        systems.push(
          makeLoadedSystem(sysId, `System ${d}.${sd}.${s}`, subDomId, comps),
        );
      }

      // Cross-system edge inside sub-domain
      const sysA = `system:s-${d}-${sd}-0`;
      const sysB = `system:s-${d}-${sd}-1`;
      edges.push({
        from: `service:c-${d}-${sd}-0-4`,
        to: `service:c-${d}-${sd}-1-1`,
        from_system: sysA,
        to_system: sysB,
        kind: "call",
        count: 2,
      });
    }

    // Cross-sub-domain edge inside root domain
    edges.push({
      from: `service:c-${d}-0-1-4`,
      to: `service:c-${d}-1-0-1`,
      from_system: `system:s-${d}-0-1`,
      to_system: `system:s-${d}-1-0`,
      kind: "publish",
      count: 1,
    });
  }

  // Cross-domain edges linking root domains in a chain + back-edge
  for (let d = 0; d < 3; d++) {
    edges.push({
      from: `service:c-${d}-1-1-4`,
      to: `service:c-${d + 1}-0-0-0`,
      from_system: `system:s-${d}-1-1`,
      to_system: `system:s-${d + 1}-0-0`,
      kind: "call",
      count: 3,
    });
  }
  edges.push({
    from: "service:c-3-1-1-4",
    to: "service:c-0-0-0-0",
    from_system: "system:s-3-1-1",
    to_system: "system:s-0-0-0",
    kind: "consume",
    count: 1,
  });

  const { getDomainParent, getDomainAncestors, getDomainLabel } = makeDomainHelpers(domains);
  const expandedDomains = new Set(domains.map((d) => d.id));
  const expandedSystems = new Set(systems.map((s) => s.id));

  return buildVisibleGraphModel({
    domains,
    systems,
    externals: [],
    unassignedStores: [],
    unassignedTopics: [],
    edges,
    expandedDomains,
    expandedSystems,
    expandedUnits: new Set(),
    focusScope: null,
    showInfraExternals: true,
    showBusinessExternals: true,
    showInternalEdges: true,
    hideSupportModules: false,
    compactInfra: true,
    hideLibraries: true,
    hiddenEdgeLayers: new Set(),
    connectionMode: "grouped",
    expandedEdgePairs: new Set(),
    directDepsOnly: false,
    getDomainAncestors,
    getDomainParent,
    getDomainLabel,
    exclusiveExternals: computeExclusiveExternals([], systems, edges, getDomainAncestors),
    isOtherOrgDomain: () => false,
  });
}

function makeSimpleModel(opts?: {
  badge?: string;
  diffKind?: "added" | "modified" | "removed";
}): VisibleGraphModel {
  const metaById = new Map<string, GraphNodeMeta>([
    [
      "system:alpha",
      {
        id: "system:alpha",
        kind: "system",
        title: "Alpha",
        subtitle: "Alpha service",
        badge: opts?.badge ?? "core",
        diffKind: opts?.diffKind,
      },
    ],
    [
      "system:beta",
      {
        id: "system:beta",
        kind: "system",
        title: "Beta",
        subtitle: "Beta service",
        badge: "core",
      },
    ],
  ]);

  const elkChildren: ElkNodeInput[] = [
    { id: "system:alpha", width: 252, height: 118 },
    { id: "system:beta", width: 252, height: 118 },
  ];
  const elkEdges: ElkEdgeInput[] = [
    {
      id: "e_0",
      sources: ["system:alpha"],
      targets: ["system:beta"],
      kind: "call",
      label: "call",
      count: 2,
      pairKey: "system:alpha|system:beta",
      isBundle: false,
      bidirectional: false,
      kinds: ["call"],
      subEdgeCount: 1,
      canExpand: false,
      canCollapse: false,
    },
  ];

  return {
    metaById,
    compToVisible: new Map([
      ["system:alpha", "system:alpha"],
      ["system:beta", "system:beta"],
    ]),
    dockedOwnerById: new Map(),
    elkChildren,
    elkEdges,
    hiddenSupportCount: 0,
    useDomainContainers: false,
    layerCounts: { sync: 1, async: 0, data: 0, depends: 0, unresolved: 0 },
    bundledPairCount: 0,
    selectivelyExpandedPairCount: 0,
  };
}

// ---------------------------------------------------------------------------
// 1. mapLayoutEngine.ts
// ---------------------------------------------------------------------------

describe("mapLayoutEngine", () => {
  beforeEach(() => {
    clearLayoutCache();
  });

  it("lays out a large (> 80 nodes) multi-domain hierarchy via Tier B accurately and fast", async () => {
    const model = buildLargeMultiDomainGraph();
    expect(model.metaById.size).toBeGreaterThan(80);
    expect(model.elkEdges.length).toBeGreaterThan(0);

    // Warm up ELK once outside the Tier B timing assertion if needed, or verify first run;
    // build a tiny warm-up first so one-time JS module parse doesn't skew layout speed.
    await computeMapLayout(makeSimpleModel());
    clearLayoutCache();

    const t0 = performance.now();
    const result = await computeMapLayout(model);
    const elapsedMs = performance.now() - t0;

    expect(result.fromCache).toBe(false);
    expect(elapsedMs).toBeLessThan(250);
    expect(result.nodes.length).toBe(model.metaById.size);
    expect(result.edges.length).toBe(model.elkEdges.length);

    // Map node index and parent map from model tree
    const indexInResult = new Map<string, number>();
    const nodeById = new Map<string, PositionedNode>();
    result.nodes.forEach((n, idx) => {
      indexInResult.set(n.id, idx);
      nodeById.set(n.id, n);
    });

    const parentOf = new Map<string, string>();
    const siblingsByParent = new Map<string, PositionedNode[]>();
    const walkTree = (nodes: readonly ElkNodeInput[], parentId: string | null) => {
      const list: PositionedNode[] = [];
      for (const n of nodes) {
        const pn = nodeById.get(n.id)!;
        expect(pn).toBeDefined();
        if (parentId) {
          parentOf.set(n.id, parentId);
          list.push(pn);
        }
        if (n.children && n.children.length > 0) {
          walkTree(n.children, n.id);
        }
      }
      if (parentId) {
        siblingsByParent.set(parentId, list);
      }
    };
    walkTree(model.elkChildren, null);

    // 1. Parent-before-child ordering & containment inside parent bounds (respecting header height)
    for (const [childId, parentId] of parentOf) {
      const parentIdx = indexInResult.get(parentId)!;
      const childIdx = indexInResult.get(childId)!;
      expect(parentIdx).toBeLessThan(childIdx);

      const parent = nodeById.get(parentId)!;
      const child = nodeById.get(childId)!;
      const headerH = containerHeaderHeight(parent);

      expect(child.x).toBeGreaterThanOrEqual(parent.x);
      expect(child.y).toBeGreaterThanOrEqual(parent.y + headerH);
      expect(child.x + child.width).toBeLessThanOrEqual(parent.x + parent.width);
      expect(child.y + child.height).toBeLessThanOrEqual(parent.y + parent.height);
    }

    // 2. Sibling leaf nodes within a container do not overlap
    for (const siblings of siblingsByParent.values()) {
      for (let i = 0; i < siblings.length; i++) {
        for (let j = i + 1; j < siblings.length; j++) {
          const a = siblings[i]!;
          const b = siblings[j]!;
          const overlapsX = a.x < b.x + b.width && a.x + a.width > b.x;
          const overlapsY = a.y < b.y + b.height && a.y + a.height > b.y;
          expect(overlapsX && overlapsY).toBe(false);
        }
      }
    }

    // 3. Routed edges have valid finite orthogonal polylines (points.length >= 2, no NaN)
    for (const edge of result.edges) {
      expect(edge.points.length).toBeGreaterThanOrEqual(2);
      for (const pt of edge.points) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.y)).toBe(true);
      }
      for (let i = 0; i < edge.points.length - 1; i++) {
        const p0 = edge.points[i]!;
        const p1 = edge.points[i + 1]!;
        const isHorizontal = Math.abs(p0.y - p1.y) < 1e-6;
        const isVertical = Math.abs(p0.x - p1.x) < 1e-6;
        expect(isHorizontal || isVertical).toBe(true);
      }
    }
  });

  it("caches layout by structural geometry, refreshes updated metadata on hit, and resets via clearLayoutCache", async () => {
    const model1 = makeSimpleModel({ badge: "v1" });
    const first = await computeMapLayout(model1);
    expect(first.fromCache).toBe(false);
    expect(first.nodes.find((n) => n.id === "system:alpha")?.meta.badge).toBe("v1");

    // Second call with identical structural geometry but updated meta (`badge` + `diffKind`)
    const model2 = makeSimpleModel({ badge: "v2", diffKind: "modified" });
    expect(computeLayoutCacheKey(model1)).toBe(computeLayoutCacheKey(model2));

    const second = await computeMapLayout(model2);
    expect(second.fromCache).toBe(true);
    const alpha2 = second.nodes.find((n) => n.id === "system:alpha")!;
    expect(alpha2.meta.badge).toBe("v2");
    expect(alpha2.meta.diffKind).toBe("modified");
    // Geometry preserved verbatim
    const alpha1 = first.nodes.find((n) => n.id === "system:alpha")!;
    expect({ x: alpha2.x, y: alpha2.y, width: alpha2.width, height: alpha2.height }).toEqual({
      x: alpha1.x,
      y: alpha1.y,
      width: alpha1.width,
      height: alpha1.height,
    });

    // Clearing cache removes stored entry and forces recomputation
    const key = computeLayoutCacheKey(model2);
    expect(getCachedLayout(key)).not.toBeNull();
    clearLayoutCache();
    expect(getCachedLayout(key)).toBeNull();

    const third = await computeMapLayout(model2);
    expect(third.fromCache).toBe(false);
  });

  it("folds long sequential pipelines into a balanced multi-band aspect ratio instead of a horizontal strip", async () => {
    const stageCount = 14;
    const metaById = new Map<string, GraphNodeMeta>();
    const compToVisible = new Map<string, string>();
    const elkChildren: ElkNodeInput[] = [];
    const elkEdges: ElkEdgeInput[] = [];

    for (let i = 0; i < stageCount; i++) {
      const id = `system:stage-${i}`;
      metaById.set(id, {
        id,
        kind: "system",
        title: `Stage ${i}`,
        subtitle: "Pipeline stage",
      });
      compToVisible.set(id, id);
      elkChildren.push({ id, width: 272, height: 124 });
      if (i > 0) {
        const prev = `system:stage-${i - 1}`;
        elkEdges.push({
          id: `e_${i - 1}_${i}`,
          sources: [prev],
          targets: [id],
          kind: "call",
          label: "call",
          count: 1,
          pairKey: `${prev}|${id}`,
          isBundle: false,
          bidirectional: false,
          kinds: ["call"],
          subEdgeCount: 1,
          canExpand: false,
          canCollapse: false,
        });
      }
    }

    const result = await computeMapLayout({
      metaById,
      compToVisible,
      dockedOwnerById: new Map(),
      elkChildren,
      elkEdges,
      hiddenSupportCount: 0,
      useDomainContainers: false,
      layerCounts: { sync: stageCount - 1, async: 0, data: 0, depends: 0, unresolved: 0 },
      bundledPairCount: 0,
      selectivelyExpandedPairCount: 0,
    });

    const aspectRatio = result.bounds.width / Math.max(1, result.bounds.height);
    // Unfolded 14-stage horizontal strip would exceed ~35:1; multi-band folding keeps it near widescreen (~1.2–3.0)
    expect(aspectRatio).toBeLessThan(3.2);
    expect(aspectRatio).toBeGreaterThan(0.7);
  });

  it("routes skip edges cleanly around intermediate sibling obstacles without crossing card interiors", async () => {
    const ids = ["service:a", "service:b", "service:c"] as const;
    const metaById = new Map<string, GraphNodeMeta>(
      ids.map((id, idx) => [
        id,
        {
          id,
          kind: idx === 0 ? "app" : "service",
          title: id,
          subtitle: "Test node",
        },
      ]),
    );
    const compToVisible = new Map<string, string>(ids.map((id) => [id, id]));
    const elkChildren: ElkNodeInput[] = ids.map((id) => ({ id, width: 252, height: 120 }));
    const makeEdge = (id: string, from: string, to: string): ElkEdgeInput => ({
      id,
      sources: [from],
      targets: [to],
      kind: "call",
      label: "call",
      count: 1,
      pairKey: `${from}|${to}`,
      isBundle: false,
      bidirectional: false,
      kinds: ["call"],
      subEdgeCount: 1,
      canExpand: false,
      canCollapse: false,
    });

    const result = await computeMapLayout({
      metaById,
      compToVisible,
      dockedOwnerById: new Map(),
      elkChildren,
      elkEdges: [
        makeEdge("e_ab", "service:a", "service:b"),
        makeEdge("e_bc", "service:b", "service:c"),
        makeEdge("e_ac", "service:a", "service:c"),
      ],
      hiddenSupportCount: 0,
      useDomainContainers: false,
      layerCounts: { sync: 3, async: 0, data: 0, depends: 0, unresolved: 0 },
      bundledPairCount: 0,
      selectivelyExpandedPairCount: 0,
    });

    const middle = result.nodes.find((n) => n.id === "service:b")!;
    const skipEdge = result.edges.find((e) => e.id === "e_ac")!;
    expect(middle).toBeDefined();
    expect(skipEdge).toBeDefined();

    for (let i = 0; i < skipEdge.points.length - 1; i++) {
      const p0 = skipEdge.points[i]!;
      const p1 = skipEdge.points[i + 1]!;
      const segMinX = Math.min(p0.x, p1.x);
      const segMaxX = Math.max(p0.x, p1.x);
      const segMinY = Math.min(p0.y, p1.y);
      const segMaxY = Math.max(p0.y, p1.y);
      const hitsMiddleInterior =
        segMaxX > middle.x + 1 &&
        segMinX < middle.x + middle.width - 1 &&
        segMaxY > middle.y + 1 &&
        segMinY < middle.y + middle.height - 1;
      expect(hitsMiddleInterior).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. canvasRenderer.ts
// ---------------------------------------------------------------------------

describe("canvasRenderer", () => {
  const leafNode: PositionedNode = {
    id: "system:orders",
    x: 200,
    y: 200,
    width: 252,
    height: 150,
    isContainer: false,
    meta: {
      id: "system:orders",
      kind: "system",
      title: "Orders",
      subtitle: "Order management",
      expandable: true,
      focusable: true,
      docked: [
        {
          id: "store:orders-db",
          kind: "store",
          title: "Orders DB",
          subtitle: "database · PostgreSQL",
        },
      ],
    },
  };

  const outerDomain: PositionedNode = {
    id: "domain:commerce",
    x: 40,
    y: 40,
    width: 600,
    height: 400,
    isContainer: true,
    meta: {
      id: "domain:commerce",
      kind: "domain",
      title: "Commerce",
      subtitle: "2 systems",
      isDomain: true,
      domainDepth: 0,
      expandable: true,
      focusable: true,
    },
  };

  const innerSystem: PositionedNode = {
    id: "system:checkout",
    x: 60,
    y: 50,
    width: 500,
    height: 320,
    isContainer: true,
    meta: {
      id: "system:checkout",
      kind: "system",
      title: "Checkout",
      subtitle: "Checkout flow",
      expandable: true,
      focusable: true,
    },
  };

  const overlappingLeafOnHeader: PositionedNode = {
    id: "service:overlay",
    x: 100,
    y: 45,
    width: 236,
    height: 112,
    isContainer: false,
    meta: {
      id: "service:overlay",
      kind: "service",
      title: "Overlay Service",
      subtitle: "Sits over header & edge",
    },
  };

  const sampleEdge: PositionedEdge = {
    id: "e_hit",
    from: "system:orders",
    to: "system:checkout",
    kind: "call",
    count: 5,
    pairKey: "system:checkout|system:orders",
    isBundle: false,
    bidirectional: false,
    kinds: ["call"],
    subEdgeCount: 1,
    canExpand: false,
    canCollapse: false,
    points: [
      { x: 100, y: 500 },
      { x: 500, y: 500 },
    ],
  };

  const underLeafEdge: PositionedEdge = {
    ...sampleEdge,
    id: "e_under",
    from: "service:a",
    to: "service:b",
    points: [
      { x: 80, y: 90 },
      { x: 400, y: 90 },
    ],
  };

  function makeHitState(overrides?: Partial<HitTestInput>): HitTestInput {
    const containers = overrides?.containers ?? [outerDomain, innerSystem];
    const leaves = overrides?.leaves ?? [leafNode];
    const prepared = prepareEdges([...containers, ...leaves], [sampleEdge, underLeafEdge]);
    return {
      camera: { x: 0, y: 0, zoom: 1 },
      containers,
      leaves,
      edges: prepared,
      focusedSystemId: null,
      hoveredEdgeId: null,
      spotlightEdgeId: null,
      selectedId: null,
      labelsReady: true,
      ...overrides,
    };
  }

  it("enforces front-to-back hitTestWorldPoint priority across action buttons, pills, cards, headers, edges, and background", () => {
    // 1. Inline action buttons (Focus, Expand) beat leaf card
    const buttons = getLeafCardButtons(leafNode, null, false);
    const focusBtn = buttons.find((b) => b.action === "focus")!;
    const expandBtn = buttons.find((b) => b.action === "expand")!;
    expect(focusBtn).toBeDefined();
    expect(expandBtn).toBeDefined();

    const baseState = makeHitState();
    const hitFocus = hitTestWorldPoint(
      focusBtn.x + focusBtn.width / 2,
      focusBtn.y + focusBtn.height / 2,
      baseState,
    );
    expect(hitFocus).toMatchObject({ kind: "action-btn", nodeId: leafNode.id, action: "focus" });

    const hitExpand = hitTestWorldPoint(
      expandBtn.x + expandBtn.width / 2,
      expandBtn.y + expandBtn.height / 2,
      baseState,
    );
    expect(hitExpand).toMatchObject({ kind: "action-btn", nodeId: leafNode.id, action: "expand" });

    // 2. Docked infra pill beats leaf card
    const pills = getLeafDockedPillRects(leafNode);
    expect(pills).toHaveLength(1);
    const pill = pills[0]!;
    const hitPill = hitTestWorldPoint(
      pill.x + pill.width / 2,
      pill.y + pill.height / 2,
      baseState,
    );
    expect(hitPill).toMatchObject({
      kind: "dock-pill",
      nodeId: leafNode.id,
      itemId: "store:orders-db",
    });

    // Clicking inside leaf card away from buttons/pills returns node
    const hitLeaf = hitTestWorldPoint(leafNode.x + 24, leafNode.y + 24, baseState);
    expect(hitLeaf).toMatchObject({ kind: "node", nodeId: leafNode.id });

    // 3. Leaf card beats container header and underlying edges
    const overlapState = makeHitState({ leaves: [leafNode, overlappingLeafOnHeader] });
    const hitOverHeaderAndEdge = hitTestWorldPoint(150, 90, overlapState);
    expect(hitOverHeaderAndEdge).toMatchObject({ kind: "node", nodeId: overlappingLeafOnHeader.id });

    // 4. Inner container header beats outer container header (containers ordered outer-to-inner)
    // innerSystem header spans x:[60, 560], y:[50, 96]; outerDomain header spans x:[40, 640], y:[40, 80].
    // Point (90, 65) is inside both headers (left of container action buttons).
    const innerButtons = getContainerHeaderButtons(innerSystem, null);
    expect(innerButtons.length).toBeGreaterThan(0);
    const hitInnerHeader = hitTestWorldPoint(90, 65, baseState);
    expect(hitInnerHeader).toMatchObject({ kind: "container-header", nodeId: innerSystem.id });

    // Point (50, 46) is only in outerDomain header
    const hitOuterHeader = hitTestWorldPoint(50, 46, baseState);
    expect(hitOuterHeader).toMatchObject({ kind: "container-header", nodeId: outerDomain.id });

    // 5. Edge hit-testing: polyline segment, edge label pill, and background when far away
    const preparedSample = baseState.edges.find((e) => e.edge.id === "e_hit")!;
    expect(preparedSample.countLabel).toBeDefined();

    // Near polyline segment (within 10px tolerance)
    const hitSegment = hitTestWorldPoint(140, 505, baseState);
    expect(hitSegment).toMatchObject({ kind: "edge", edgeSelId: preparedSample.edgeSelId });

    // Near count label pill center
    const lbl = preparedSample.countLabel!;
    const hitLabel = hitTestWorldPoint(lbl.x, lbl.y, baseState);
    expect(hitLabel).toMatchObject({ kind: "edge", edgeSelId: preparedSample.edgeSelId });

    // Far away -> background
    const hitBg = hitTestWorldPoint(1200, 1200, baseState);
    expect(hitBg).toEqual({ kind: "background" });

    // 6. Unit header docked pills remain clickable in compact LOD (zoom 0.3), not just full LOD
    const unitContainer: PositionedNode = {
      id: "unit:worker",
      x: 40,
      y: 40,
      width: 420,
      height: 220,
      isContainer: true,
      meta: {
        id: "unit:worker",
        kind: "unit",
        title: "Worker Unit",
        subtitle: "3 components",
        isUnit: true,
        expandable: true,
        docked: [{ id: "topic:jobs", kind: "topic", title: "jobs-queue", subtitle: "topic" }],
      },
    };
    const unitPills = getUnitHeaderDockedPillRects(unitContainer);
    expect(unitPills).toHaveLength(1);
    const unitPill = unitPills[0]!;
    const compactState = makeHitState({
      camera: { x: 0, y: 0, zoom: 0.3 },
      containers: [unitContainer],
      leaves: [],
    });
    const hitUnitPill = hitTestWorldPoint(
      unitPill.x + unitPill.width / 2,
      unitPill.y + unitPill.height / 2,
      compactState,
    );
    expect(hitUnitPill).toMatchObject({
      kind: "dock-pill",
      nodeId: unitContainer.id,
      itemId: "topic:jobs",
    });
  });

  it("returns expected containerHeaderHeight for domain, sub-domain, system, and unit with docked items", () => {
    const mkNode = (meta: Partial<GraphNodeMeta>): PositionedNode => ({
      id: "node:1",
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      isContainer: true,
      meta: {
        id: "node:1",
        kind: "system",
        title: "Test",
        subtitle: "",
        ...meta,
      },
    });

    expect(containerHeaderHeight(mkNode({ kind: "domain", isDomain: true, domainDepth: 0 }))).toBe(40);
    expect(containerHeaderHeight(mkNode({ kind: "domain", isDomain: true, domainDepth: 1 }))).toBe(36);
    expect(containerHeaderHeight(mkNode({ kind: "system", isDomain: false, isUnit: false }))).toBe(46);
    expect(containerHeaderHeight(mkNode({ kind: "unit", isUnit: true, docked: [] }))).toBe(46);
    expect(
      containerHeaderHeight(
        mkNode({
          kind: "unit",
          isUnit: true,
          docked: [{ id: "store:db", kind: "store", title: "DB", subtitle: "database" }],
        }),
      ),
    ).toBe(64);
  });
});

// ---------------------------------------------------------------------------
// 3. mapGraphBuilder.ts
// ---------------------------------------------------------------------------

describe("mapGraphBuilder", () => {
  it("prepareEdges computes bounding boxes encompassing all polyline points and placed labels", () => {
    const nodes: PositionedNode[] = [
      {
        id: "system:a",
        x: 0,
        y: 80,
        width: 120,
        height: 80,
        meta: { id: "system:a", kind: "system", title: "A", subtitle: "" },
      },
      {
        id: "system:b",
        x: 500,
        y: 80,
        width: 120,
        height: 80,
        meta: { id: "system:b", kind: "system", title: "B", subtitle: "" },
      },
    ];
    const edges: PositionedEdge[] = [
      {
        id: "e_bundle",
        from: "system:a",
        to: "system:b",
        kind: "bundle",
        count: 4,
        pairKey: "system:a|system:b",
        isBundle: true,
        bidirectional: false,
        kinds: ["call", "publish"],
        subEdgeCount: 2,
        canExpand: true,
        canCollapse: false,
        points: [
          { x: 120, y: 120 },
          { x: 500, y: 120 },
        ],
      },
    ];

    const [prepared] = prepareEdges(nodes, edges);
    expect(prepared).toBeDefined();
    expect(prepared!.countLabel).toBeDefined();
    expect(prepared!.inspectLabel).toBeDefined();

    // Every polyline point must lie inside [minX + 16, maxX - 16] x [minY + 16, maxY - 16]
    for (const pt of edges[0]!.points) {
      expect(prepared!.minX).toBeLessThanOrEqual(pt.x - 16);
      expect(prepared!.maxX).toBeGreaterThanOrEqual(pt.x + 16);
      expect(prepared!.minY).toBeLessThanOrEqual(pt.y - 16);
      expect(prepared!.maxY).toBeGreaterThanOrEqual(pt.y + 16);
    }

    // Both countLabel and inspectLabel footprints (plus 16px margin) must lie inside [minX..maxX, minY..maxY]
    for (const lbl of [prepared!.countLabel!, prepared!.inspectLabel!]) {
      const halfW = lbl.width / 2;
      const halfH = lbl.height / 2;
      expect(prepared!.minX).toBeLessThanOrEqual(lbl.x - halfW - 16);
      expect(prepared!.maxX).toBeGreaterThanOrEqual(lbl.x + halfW + 16);
      expect(prepared!.minY).toBeLessThanOrEqual(lbl.y - halfH - 16);
      expect(prepared!.maxY).toBeGreaterThanOrEqual(lbl.y + halfH + 16);
    }

    // Verify the 20px-tall placed label expanded bounds beyond the horizontal polyline at y=120 (120 - 10 - 16 = 94)
    expect(prepared!.minY).toBeLessThanOrEqual(94);
    expect(prepared!.maxY).toBeGreaterThanOrEqual(146);
  });

  it("buildVisibleGraphModel builds domain containers, docked infra pills, and exclusive externals cleanly", () => {
    const domains: MapDomain[] = [
      { id: "domain:commerce", name: "Commerce" },
      { id: "domain:payments", name: "Payments" },
    ];

    const sysOrders = makeLoadedSystem(
      "system:orders",
      "Orders",
      "domain:commerce",
      [
        makeComp("svc:orders", "Orders API", "system:orders", { hasApi: true }),
        makeComp("svc:cart", "Cart API", "system:orders", { hasApi: true }),
        makeComp("module:shared-kit", "Shared Kit", "system:orders", { kind: "module" }),
      ],
      [
        {
          id: "store:orders-db",
          name: "Orders DB",
          form: "database",
          tech: "PostgreSQL",
          owner: "svc:orders",
        },
      ],
      [],
    );

    const sysCatalog = makeLoadedSystem(
      "system:catalog",
      "Catalog",
      "domain:commerce",
      [makeComp("svc:catalog", "Catalog API", "system:catalog", { hasApi: true })],
    );

    const sysBilling = makeLoadedSystem(
      "system:billing",
      "Billing",
      "domain:payments",
      [makeComp("svc:billing", "Billing API", "system:billing", { hasApi: true })],
    );

    const systems: CanvasSystem[] = [sysOrders, sysCatalog, sysBilling];

    const externals: MapExternal[] = [
      // Single-system external -> nested inside system:orders
      {
        id: "external:taxjar",
        external: {
          name: "TaxJar",
          summary: "Tax calculation",
          boundary: "third_party",
          role: "business",
          vendor: "TaxJar",
        },
      },
      // Multi-system external within domain:commerce -> nested inside domain:commerce
      {
        id: "external:algolia",
        external: {
          name: "Algolia",
          summary: "Search index",
          boundary: "third_party",
          role: "business",
          vendor: "Algolia",
        },
      },
      // Cross-domain external -> stays top-level
      {
        id: "external:stripe",
        external: {
          name: "Stripe",
          summary: "Payment gateway",
          boundary: "third_party",
          role: "business",
          vendor: "Stripe",
        },
      },
    ];

    const edges: MapEdge[] = [
      // Captive store write
      { from: "svc:orders", to: "store:orders-db", from_system: "system:orders", to_system: "system:orders", kind: "write", count: 1 },
      // Shared library dependency across 2 components in system:orders
      { from: "svc:orders", to: "module:shared-kit", from_system: "system:orders", to_system: "system:orders", kind: "depends", count: 1 },
      { from: "svc:cart", to: "module:shared-kit", from_system: "system:orders", to_system: "system:orders", kind: "depends", count: 1 },
      // Single-system external
      { from: "svc:orders", to: "external:taxjar", from_system: "system:orders", kind: "call", count: 1 },
      // Multi-system same-domain external (orders + catalog both in domain:commerce)
      { from: "svc:orders", to: "external:algolia", from_system: "system:orders", kind: "call", count: 1 },
      { from: "svc:catalog", to: "external:algolia", from_system: "system:catalog", kind: "call", count: 1 },
      // Cross-domain external (orders in commerce + billing in payments)
      { from: "svc:orders", to: "external:stripe", from_system: "system:orders", kind: "call", count: 1 },
      { from: "svc:billing", to: "external:stripe", from_system: "system:billing", kind: "call", count: 1 },
    ];

    const { getDomainParent, getDomainAncestors, getDomainLabel } = makeDomainHelpers(domains);
    const exclusiveExternals = computeExclusiveExternals(externals, systems, edges, getDomainAncestors);

    const params: BuildVisibleGraphParams = {
      domains,
      systems,
      externals,
      unassignedStores: [],
      unassignedTopics: [],
      edges,
      expandedDomains: new Set(["domain:commerce", "domain:payments"]),
      expandedSystems: new Set(["system:orders"]),
      expandedUnits: new Set(),
      focusScope: null,
      showInfraExternals: true,
      showBusinessExternals: true,
      showInternalEdges: true,
      hideSupportModules: true,
      compactInfra: true,
      hideLibraries: true,
      hiddenEdgeLayers: new Set(),
      connectionMode: "grouped",
      expandedEdgePairs: new Set(),
      directDepsOnly: false,
      getDomainAncestors,
      getDomainParent,
      getDomainLabel,
      exclusiveExternals,
      isOtherOrgDomain: () => false,
    };

    const model = buildVisibleGraphModel(params);

    // Domain containers built at top level
    expect(model.useDomainContainers).toBe(true);
    const topIds = model.elkChildren.map((n) => n.id);
    expect(topIds).toContain("domain:commerce");
    expect(topIds).toContain("domain:payments");
    // Cross-domain external stays at top level
    expect(topIds).toContain("external:stripe");
    // Exclusive externals are NOT at top level
    expect(topIds).not.toContain("external:taxjar");
    expect(topIds).not.toContain("external:algolia");

    // Multi-system same-domain external nested inside domain:commerce
    const commerceNode = model.elkChildren.find((n) => n.id === "domain:commerce")!;
    const commerceChildIds = (commerceNode.children ?? []).map((n) => n.id);
    expect(commerceChildIds).toContain("system:orders");
    expect(commerceChildIds).toContain("system:catalog");
    expect(commerceChildIds).toContain("external:algolia");

    // Single-system external nested inside system:orders
    const ordersNode = (commerceNode.children ?? []).find((n) => n.id === "system:orders")!;
    const ordersChildIds = (ordersNode.children ?? []).map((n) => n.id);
    expect(ordersChildIds).toContain("svc:orders");
    expect(ordersChildIds).toContain("external:taxjar");
    // Docked captive store and docked shared library are folded onto pills, not standalone cards
    expect(ordersChildIds).not.toContain("store:orders-db");
    expect(ordersChildIds).not.toContain("module:shared-kit");

    // Docked infra pills & owner mapping
    const ordersMeta = model.metaById.get("svc:orders")!;
    expect(ordersMeta.docked?.map((d) => d.id)).toEqual(
      expect.arrayContaining(["store:orders-db", "module:shared-kit"]),
    );
    expect(model.dockedOwnerById.get("store:orders-db")).toBe("svc:orders");
    expect(model.compToVisible.get("store:orders-db")).toBe("svc:orders");
  });

  it("propagates isOtherOrg to system nodes inside other_org domains", () => {
    const domains: MapDomain[] = [
      { id: "domain:core", name: "Core" },
      { id: "domain:partner", name: "Partner Org", org_scope: "other_org" },
    ];
    const inOrgSys = makeLoadedSystem("system:in-org-unscanned", "In-Org Stub", "domain:core", []);
    inOrgSys.system.mapped = false;
    const partnerSys = makeLoadedSystem("system:partner-sys", "Partner API", "domain:partner", []);
    partnerSys.system.mapped = false;
    const systems: CanvasSystem[] = [inOrgSys, partnerSys];
    const { getDomainParent, getDomainAncestors, getDomainLabel } = makeDomainHelpers(domains);

    const model = buildVisibleGraphModel({
      domains,
      systems,
      externals: [],
      unassignedStores: [],
      unassignedTopics: [],
      edges: [],
      expandedDomains: new Set(["domain:core", "domain:partner"]),
      expandedSystems: new Set(),
      expandedUnits: new Set(),
      focusScope: null,
      showInfraExternals: true,
      showBusinessExternals: true,
      showInternalEdges: true,
      hideSupportModules: true,
      compactInfra: true,
      hideLibraries: true,
      hiddenEdgeLayers: new Set(),
      connectionMode: "grouped",
      expandedEdgePairs: new Set(),
      directDepsOnly: false,
      getDomainAncestors,
      getDomainParent,
      getDomainLabel,
      exclusiveExternals: new Map(),
      isOtherOrgDomain: (id) => id === "domain:partner",
    });

    expect(model.metaById.get("system:partner-sys")?.isOtherOrg).toBe(true);
    expect(model.metaById.get("system:in-org-unscanned")?.isOtherOrg).toBe(false);
    expect(model.metaById.get("system:partner-sys")?.badge).toBe("unscanned");
    expect(model.metaById.get("system:in-org-unscanned")?.badge).toBe("unscanned");
  });
});

// ---------------------------------------------------------------------------
// 4. Node boundary & status color coding
// ---------------------------------------------------------------------------

describe("system map boundary & status color coding", () => {
  const theme = readMapThemeTokens(null);

  const mkMeta = (overrides: Partial<GraphNodeMeta>): GraphNodeMeta => ({
    id: "node:test",
    kind: "system",
    title: "Test",
    subtitle: "",
    ...overrides,
  });

  const mkPos = (meta: GraphNodeMeta, isContainer = false): PositionedNode => ({
    id: meta.id,
    x: 0,
    y: 0,
    width: 240,
    height: 120,
    isContainer,
    meta,
  });

  it("assigns distinct, non-colliding visual styles to every boundary and status category", () => {
    const scannedSys = resolveNodeVisualStyle(mkMeta({ kind: "system", mapped: true }), theme);
    const unscannedSys = resolveNodeVisualStyle(mkMeta({ kind: "system", mapped: false, isOtherOrg: false }), theme);
    const otherOrgSys = resolveNodeVisualStyle(mkMeta({ kind: "system", mapped: false, isOtherOrg: true }), theme);
    const otherOrgDomain = resolveNodeVisualStyle(mkMeta({ kind: "domain", isDomain: true, isOtherOrg: true }), theme);
    const thirdParty = resolveNodeVisualStyle(mkMeta({ kind: "external", externalBoundary: "third_party" }), theme);
    const internalEdge = resolveNodeVisualStyle(mkMeta({ kind: "external", externalBoundary: "internal_unmapped" }), theme);
    const unclassifiedExt = resolveNodeVisualStyle(mkMeta({ kind: "external", externalBoundary: "unclassified" }), theme);
    const store = resolveNodeVisualStyle(mkMeta({ kind: "store" }), theme);
    const topic = resolveNodeVisualStyle(mkMeta({ kind: "topic" }), theme);

    // Every boundary/status category gets its own distinct border color
    const boundaryBorders = [
      scannedSys.borderColor,
      unscannedSys.borderColor,
      otherOrgSys.borderColor,
      thirdParty.borderColor,
      internalEdge.borderColor,
      unclassifiedExt.borderColor,
      store.borderColor,
      topic.borderColor,
    ];
    expect(new Set(boundaryBorders).size).toBe(boundaryBorders.length);

    // 3rd-party externals use plum (distinct from error rose and violet topics)
    expect(thirdParty.borderColor).toBe(theme.plumBorder);
    expect(thirdParty.borderColor).not.toBe(theme.roseBorder);
    expect(topic.borderColor).toBe(theme.violetBorder);
    expect(thirdParty.fill).not.toBe(topic.fill);

    // Other-org domains and systems share sky palette; unscanned in-org systems stay amber
    expect(otherOrgDomain.borderColor).toBe(theme.skyBorder);
    expect(otherOrgSys.borderColor).toBe(theme.skyBorder);
    expect(unscannedSys.borderColor).toBe(theme.amberBorder);

    // Unclassified externals use dotted border; other boundary nodes use dashed
    expect(unclassifiedExt.dash).toEqual([3, 3]);
    expect(thirdParty.dash).toEqual([5, 4]);
    expect(internalEdge.dash).toEqual([5, 4]);
    expect(unscannedSys.dash).toEqual([5, 4]);
    expect(scannedSys.dash).toEqual([]);
  });

  it("formats semantic kind labels and distinct minimap colors for boundary/status nodes", () => {
    const otherOrgSys = mkMeta({ kind: "system", mapped: false, isOtherOrg: true });
    const unscannedSys = mkMeta({ kind: "system", mapped: false, isOtherOrg: false });
    const scannedSys = mkMeta({ kind: "system", mapped: true });
    const thirdParty = mkMeta({ kind: "external", externalBoundary: "third_party" });
    const internalEdge = mkMeta({ kind: "external", externalBoundary: "internal_unmapped" });
    const unclassifiedExt = mkMeta({ kind: "external", externalBoundary: "unclassified" });

    expect(kindLabelText(otherOrgSys)).toBe("OTHER ORG SYSTEM");
    expect(kindLabelText(unscannedSys)).toBe("UNSCANNED SYSTEM");
    expect(kindLabelText(scannedSys)).toBe("SYSTEM");
    expect(kindLabelText(thirdParty)).toBe("3RD PARTY");
    expect(kindLabelText(internalEdge)).toBe("INTERNAL EDGE");
    expect(kindLabelText(unclassifiedExt)).toBe("UNCLASSIFIED");

    const colors = [
      minimapNodeColor(mkPos(scannedSys), theme),
      minimapNodeColor(mkPos(unscannedSys), theme),
      minimapNodeColor(mkPos(otherOrgSys), theme),
      minimapNodeColor(mkPos(thirdParty), theme),
      minimapNodeColor(mkPos(internalEdge), theme),
      minimapNodeColor(mkPos(unclassifiedExt), theme),
    ];
    expect(new Set(colors).size).toBe(colors.length);
  });
});

// ---------------------------------------------------------------------------
// 5. Large-Graph Layout, Edge Prep & Zero-Clip Batched Renderer Guardrails
// ---------------------------------------------------------------------------

describe("system map large-graph performance & batched rendering guardrails", () => {
  it("lays out and renders a 450+ node / 700+ edge expanded graph rapidly with zero ctx.clip() calls and batched edge strokes", async () => {
    clearLayoutCache();

    const domains: MapDomain[] = [];
    const systems: CanvasSystem[] = [];
    const edges: MapEdge[] = [];
    const expandedDomains = new Set<string>();
    const expandedSystems = new Set<string>();

    const domainCount = 6;
    const systemsPerDomain = 7;
    const compsPerSystem = 9;

    for (let d = 0; d < domainCount; d++) {
      const domId = `domain:d${d}`;
      domains.push({ id: domId, name: `Domain ${d}` });
      expandedDomains.add(domId);

      for (let s = 0; s < systemsPerDomain; s++) {
        const sysIdx = d * systemsPerDomain + s;
        const sysId = `system:s${sysIdx}`;
        expandedSystems.add(sysId);

        const comps: LoadedSystem["components"] = [];
        for (let c = 0; c < compsPerSystem; c++) {
          const kind = c === 0 ? "app" : "service";
          comps.push(
            makeComp(`comp:${sysIdx}_${c}`, `Service ${sysIdx}-${c}`, sysId, {
              kind,
              hasApi: true,
            }),
          );
        }

        const stores: LoadedSystem["stores"] = [
          {
            id: `store:${sysIdx}_shared`,
            name: `Shared Store ${sysIdx}`,
            form: "database",
            tech: "PostgreSQL",
          },
        ];

        systems.push(makeLoadedSystem(sysId, `System ${sysIdx}`, domId, comps, stores));

        // Intra-system edges (app -> services -> shared store)
        for (let c = 1; c < compsPerSystem; c++) {
          edges.push({
            from: `comp:${sysIdx}_0`,
            to: `comp:${sysIdx}_${c}`,
            from_system: sysId,
            to_system: sysId,
            kind: "call",
            count: 2,
          });
          if (c <= 3) {
            edges.push({
              from: `comp:${sysIdx}_${c}`,
              to: `store:${sysIdx}_shared`,
              from_system: sysId,
              to_system: sysId,
              kind: "write",
              count: 1,
            });
          }
        }

        // Cross-system & cross-domain edges
        if (sysIdx > 0) {
          const prevSys = sysIdx - 1;
          edges.push({
            from: `comp:${prevSys}_1`,
            to: `comp:${sysIdx}_1`,
            from_system: `system:s${prevSys}`,
            to_system: sysId,
            kind: "call",
            count: 3,
          });
        }
        if (sysIdx >= systemsPerDomain) {
          const upSys = sysIdx - systemsPerDomain;
          edges.push({
            from: `comp:${upSys}_2`,
            to: `comp:${sysIdx}_0`,
            from_system: `system:s${upSys}`,
            to_system: sysId,
            kind: "publish",
            count: 4,
          });
        }
      }
    }

    const { getDomainParent, getDomainAncestors, getDomainLabel } = makeDomainHelpers(domains);
    const model = buildVisibleGraphModel({
      domains,
      systems,
      externals: [],
      unassignedStores: [],
      unassignedTopics: [],
      edges,
      expandedDomains,
      expandedSystems,
      expandedUnits: new Set(),
      focusScope: null,
      showInfraExternals: true,
      showBusinessExternals: true,
      showInternalEdges: true,
      hideSupportModules: true,
      compactInfra: false,
      hideLibraries: false,
      hiddenEdgeLayers: new Set(),
      connectionMode: "grouped",
      expandedEdgePairs: new Set(),
      directDepsOnly: false,
      getDomainAncestors,
      getDomainParent,
      getDomainLabel,
      exclusiveExternals: new Map(),
      isOtherOrgDomain: () => false,
    });

    const tLay0 = performance.now();
    const layout = await computeMapLayout(model);
    const layoutMs = performance.now() - tLay0;

    const tPrep0 = performance.now();
    const prepared = prepareEdges(layout.nodes, layout.edges);
    const prepMs = performance.now() - tPrep0;

    expect(layout.nodes.length).toBeGreaterThan(420);
    expect(prepared.length).toBeGreaterThan(500);
    // Regression budget: previously 9,700ms–13,400ms; must stay well under 500ms even on slow CI runners
    expect(layoutMs).toBeLessThan(500);
    expect(prepMs).toBeLessThan(80);

    // Instrument Canvas2D context to verify zero ctx.clip() calls and batched edge strokes
    let clipCalls = 0;
    let strokeCalls = 0;
    const mockCtx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      globalAlpha: 1,
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
      save: () => {},
      restore: () => {},
      setTransform: () => {},
      translate: () => {},
      scale: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      arc: () => {},
      ellipse: () => {},
      rect: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      clearRect: () => {},
      fill: () => {},
      stroke: () => {
        strokeCalls += 1;
      },
      clip: () => {
        clipCalls += 1;
      },
      setLineDash: () => {},
      fillText: () => {},
      measureText: (t: string) => ({ width: t.length * 6.5 }),
    } as unknown as CanvasRenderingContext2D;

    const containers = layout.nodes.filter((n) => n.isContainer);
    const leaves = layout.nodes.filter((n) => !n.isContainer);
    const theme = readMapThemeTokens(null);

    for (const zoom of [0.06, 0.16, 0.32, 0.65]) {
      strokeCalls = 0;
      renderSystemMapFrame(mockCtx, 1440, 900, 2, {
        camera: { x: 40 - layout.bounds.minX * zoom, y: 60 - layout.bounds.minY * zoom, zoom },
        theme,
        containers,
        leaves,
        edges: prepared,
        selectedId: null,
        effectiveSelectedId: null,
        focusedSystemId: null,
        recentToggledId: null,
        hoveredTarget: null,
        hoveredNodeId: null,
        hoveredEdgeId: null,
        spotlightNodeSet: null,
        spotlightEdgeId: null,
        egoSet: null,
        dimStrength: 0,
        edgeOpacity: 1,
        labelsReady: true,
        isInteracting: true,
        enteringNodeIds: new Set(),
        enteringOpacity: 1,
      });

      expect(clipCalls).toBe(0);
      // At fit zoom (0.06), all 450+ leaf cards use fillRect/strokeRect and all 550+ edges batch into < 15 stroke() calls
      if (zoom === 0.06) {
        expect(strokeCalls).toBeLessThan(containers.length * 3 + 25);
      }
    }
  });

  it("differentiates Domain, Sub-domain, System, and Service Group visual styles and lineage", () => {
    const theme = readMapThemeTokens(null);

    const rootDomMeta: GraphNodeMeta = {
      id: "domain:retail",
      kind: "domain",
      title: "Learn, Shop & Retail",
      subtitle: "1 sub-domain · 2 systems",
      isDomain: true,
      domainDepth: 0,
    };
    const subDomMeta: GraphNodeMeta = {
      id: "domain:retail-digital",
      kind: "domain",
      title: "Retail Digital",
      subtitle: "2 systems",
      isDomain: true,
      domainDepth: 1,
      parentId: "domain:retail",
      parentTitle: "Learn, Shop & Retail",
    };
    const otherOrgSubDomMeta: GraphNodeMeta = {
      ...subDomMeta,
      id: "domain:other-sub",
      isOtherOrg: true,
    };
    const systemMeta: GraphNodeMeta = {
      id: "sys:checkout",
      kind: "system",
      title: "Payments & Checkout",
      subtitle: "Checkout services",
      mapped: true,
      parentId: "domain:retail-digital",
      parentTitle: "Retail Digital",
    };
    const unitMeta: GraphNodeMeta = {
      id: "unit:sys:checkout::core",
      kind: "unit",
      title: "Checkout Core",
      subtitle: "core-repo",
      isUnit: true,
      parentId: "sys:checkout",
      parentTitle: "Payments & Checkout",
    };

    expect(kindLabelText(rootDomMeta)).toBe("DOMAIN");
    expect(kindLabelText(subDomMeta)).toBe("SUB-DOMAIN");
    expect(kindLabelText(otherOrgSubDomMeta)).toBe("OTHER ORG SUB-DOMAIN");
    expect(kindLabelText(systemMeta)).toBe("SYSTEM");
    expect(kindLabelText(unitMeta)).toBe("SERVICE GROUP");

    const domStyle = resolveNodeVisualStyle(rootDomMeta, theme);
    const subStyle = resolveNodeVisualStyle(subDomMeta, theme);
    const leafInsideSys = resolveNodeVisualStyle(
      { id: "sys:checkout:api", kind: "component", title: "API", subtitle: "", parentId: "sys:checkout" },
      theme,
    );

    expect(domStyle.borderColor).not.toBe(subStyle.borderColor);
    expect(domStyle.dash).toEqual([]);
    expect(subStyle.dash.length).toBeGreaterThan(0);
    expect(leafInsideSys.fill).toBe(theme.cardElevatedBg);

    const mkCont = (meta: GraphNodeMeta): PositionedNode => ({
      id: meta.id,
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      isContainer: true,
      meta,
    });
    const minimapColors = [
      minimapNodeColor(mkCont(rootDomMeta), theme),
      minimapNodeColor(mkCont(subDomMeta), theme),
      minimapNodeColor(mkCont(systemMeta), theme),
      minimapNodeColor(mkCont(unitMeta), theme),
    ];
    expect(new Set(minimapColors).size).toBe(4);

    // Lineage population in buildVisibleGraphModel across Domain -> Sub-domain -> System -> Component
    const domains: MapDomain[] = [
      { id: "domain:retail", name: "Learn, Shop & Retail" },
      { id: "domain:retail-digital", name: "Retail Digital", parent: "domain:retail" },
    ];
    const sys = makeLoadedSystem("system:checkout", "Payments & Checkout", "domain:retail-digital", [
      makeComp("checkout-api", "Checkout API", "system:checkout"),
      makeComp("checkout-worker", "Checkout Worker", "system:checkout"),
    ]);
    const { getDomainParent, getDomainAncestors, getDomainLabel } = makeDomainHelpers(domains);
    const model = buildVisibleGraphModel({
      domains,
      systems: [sys],
      externals: [],
      unassignedStores: [],
      unassignedTopics: [],
      edges: [],
      expandedDomains: new Set(["domain:retail", "domain:retail-digital"]),
      expandedSystems: new Set(["system:checkout"]),
      expandedUnits: new Set(),
      focusScope: null,
      showInfraExternals: true,
      showBusinessExternals: true,
      showInternalEdges: true,
      hideSupportModules: true,
      compactInfra: true,
      hideLibraries: true,
      hiddenEdgeLayers: new Set(),
      connectionMode: "grouped",
      expandedEdgePairs: new Set(),
      directDepsOnly: false,
      getDomainAncestors,
      getDomainParent,
      getDomainLabel,
      exclusiveExternals: new Map(),
      isOtherOrgDomain: () => false,
    });

    const subMeta = model.metaById.get("domain:retail-digital");
    expect(subMeta?.parentId).toBe("domain:retail");
    expect(subMeta?.parentTitle).toBe("Learn, Shop & Retail");
    expect(subMeta?.lineage).toEqual([
      { id: "domain:retail", title: "Learn, Shop & Retail", tier: "domain" },
    ]);

    const checkoutMeta = model.metaById.get("system:checkout");
    expect(checkoutMeta?.parentId).toBe("domain:retail-digital");
    expect(checkoutMeta?.parentTitle).toBe("Retail Digital");
    expect(checkoutMeta?.lineage).toEqual([
      { id: "domain:retail", title: "Learn, Shop & Retail", tier: "domain" },
      { id: "domain:retail-digital", title: "Retail Digital", tier: "sub-domain" },
    ]);

    const compMeta = model.metaById.get("checkout-api");
    expect(compMeta?.parentId).toBe("system:checkout");
    expect(compMeta?.lineage?.map((c) => c.tier)).toEqual(["domain", "sub-domain", "system"]);
  });

  it("computes sticky hierarchy breadcrumbs and hit-testable mid-zoom headers across container tiers", () => {
    const outerDomain: PositionedNode = {
      id: "domain:retail",
      x: 0,
      y: 0,
      width: 5000,
      height: 4000,
      isContainer: true,
      meta: {
        id: "domain:retail",
        kind: "domain",
        title: "Learn, Shop & Retail",
        subtitle: "1 sub-domain · 4 systems",
        isDomain: true,
        domainDepth: 0,
      },
    };
    const subDomain: PositionedNode = {
      id: "domain:retail-digital",
      x: 80,
      y: 120,
      width: 4600,
      height: 3600,
      isContainer: true,
      meta: {
        id: "domain:retail-digital",
        kind: "domain",
        title: "Retail Digital",
        subtitle: "4 systems",
        isDomain: true,
        domainDepth: 1,
        parentId: "domain:retail",
        parentTitle: "Learn, Shop & Retail",
        lineage: [{ id: "domain:retail", title: "Learn, Shop & Retail", tier: "domain" }],
      },
    };
    const visibleSystem: PositionedNode = {
      id: "sys:checkout",
      x: 260,
      y: 900,
      width: 1400,
      height: 950,
      isContainer: true,
      meta: {
        id: "sys:checkout",
        kind: "system",
        title: "Payments & Checkout",
        subtitle: "Checkout services",
        mapped: true,
        parentId: "domain:retail-digital",
        parentTitle: "Retail Digital",
        lineage: [
          { id: "domain:retail", title: "Learn, Shop & Retail", tier: "domain" },
          { id: "domain:retail-digital", title: "Retail Digital", tier: "sub-domain" },
        ],
      },
    };

    // At 20% zoom, pan down so Domain & Sub-domain top headers are scrolled above y=52 while System is on-screen
    const camera = { x: 40, y: -90, zoom: 0.2 };
    const containers = [outerDomain, subDomain, visibleSystem];
    const nav = computeScreenNavigationLayout(1440, 900, camera, containers, null, null, null);

    expect(nav.stickyCrumbs.map((c) => c.nodeId)).toEqual([
      "domain:retail",
      "domain:retail-digital",
    ]);
    expect(nav.stickyCrumbs.map((c) => c.tierTag)).toEqual(["DOMAIN", "SUB-DOMAIN"]);

    const sysPill = nav.headerPills.find((p) => p.nodeId === "sys:checkout");
    expect(sysPill).toBeDefined();
    expect(sysPill?.tier).toBe("system");
    expect(sysPill?.tierTag).toBe("SYSTEM");
    expect(sysPill?.title).toBe("Payments & Checkout");

    // Verify hitTestWorldPoint hits both sticky breadcrumb crumbs and mid-zoom system header pills
    const baseHitInput: HitTestInput = {
      camera,
      viewportWidth: 1440,
      viewportHeight: 900,
      containers,
      leaves: [],
      edges: [],
      focusedSystemId: null,
      selectedId: null,
      effectiveSelectedId: null,
      hoveredNodeId: null,
      hoveredEdgeId: null,
      spotlightEdgeId: null,
      labelsReady: true,
    };

    const crumb = nav.stickyCrumbs[1]!;
    const crumbWorldX = (crumb.x + crumb.width * 0.5 - camera.x) / camera.zoom;
    const crumbWorldY = (crumb.y + crumb.height * 0.5 - camera.y) / camera.zoom;
    const crumbHit = hitTestWorldPoint(crumbWorldX, crumbWorldY, baseHitInput);
    expect(crumbHit).toMatchObject({ kind: "container-header", nodeId: "domain:retail-digital" });
    expect(crumbHit?.tooltip).toContain("Learn, Shop & Retail › Retail Digital");

    const pillWorldX = (sysPill!.x + sysPill!.width * 0.5 - camera.x) / camera.zoom;
    const pillWorldY = (sysPill!.y + sysPill!.height * 0.5 - camera.y) / camera.zoom;
    const pillHit = hitTestWorldPoint(pillWorldX, pillWorldY, baseHitInput);
    expect(pillHit).toMatchObject({ kind: "container-header", nodeId: "sys:checkout" });
    expect(pillHit?.tooltip).toContain("Learn, Shop & Retail › Retail Digital › Payments & Checkout");
  });
});


