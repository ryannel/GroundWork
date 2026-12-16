import { describe, expect, it } from "vitest";
import type { MapEdge } from "@groundwork/schema";
import { buildVisibleEdges, canonicalPairKey, formatEdgeHoverLabel } from "../src/utils/mapEdges";

function makeEdge(from: string, to: string, kind: MapEdge["kind"], count = 1): MapEdge {
  return {
    from,
    to,
    from_system: from,
    to_system: to,
    kind,
    count,
  };
}

const compToVisible = new Map<string, string>([
  ["system:orders", "system:orders"],
  ["system:payments", "system:payments"],
  ["system:billing", "system:billing"],
  ["system:shipping", "system:shipping"],
]);

describe("buildVisibleEdges", () => {
  it("groups multi-type and bidirectional connections into one bundled line by default", () => {
    const edges: MapEdge[] = [
      makeEdge("system:orders", "system:payments", "call", 3),
      makeEdge("system:orders", "system:payments", "publish", 2),
      makeEdge("system:payments", "system:orders", "consume", 1),
      makeEdge("system:orders", "system:shipping", "call", 2),
    ];

    const res = buildVisibleEdges({
      edges,
      compToVisible,
      hiddenEdgeLayers: new Set(),
      directDepsOnly: false,
      connectionMode: "grouped",
      expandedEdgePairs: new Set(),
    });

    expect(res.visibleEdges).toHaveLength(2);
    expect(res.bundledPairCount).toBe(1);
    expect(res.selectivelyExpandedPairCount).toBe(0);

    const bundled = res.visibleEdges.find((e) => e.isBundle);
    expect(bundled).toBeDefined();
    expect(bundled!.kind).toBe("bundle");
    expect(bundled!.bidirectional).toBe(true);
    expect(bundled!.count).toBe(6);
    expect(bundled!.subEdgeCount).toBe(3);
    expect(bundled!.kinds).toEqual(["call", "publish", "consume"]);
    expect(bundled!.kindCounts).toEqual([
      { kind: "call", count: 3 },
      { kind: "publish", count: 2 },
      { kind: "consume", count: 1 },
    ]);
    expect(bundled!.canExpand).toBe(true);

    const single = res.visibleEdges.find((e) => !e.isBundle);
    expect(single).toBeDefined();
    expect(single!.kind).toBe("call");
    expect(single!.count).toBe(2);
    expect(single!.bidirectional).toBe(false);
    expect(single!.canExpand).toBe(false);
  });

  it("allows selective per-pair expansion while keeping other pairs grouped", () => {
    const edges: MapEdge[] = [
      makeEdge("system:orders", "system:payments", "call", 2),
      makeEdge("system:orders", "system:payments", "publish", 1),
      makeEdge("system:orders", "system:billing", "call", 1),
      makeEdge("system:orders", "system:billing", "read", 1),
    ];

    const expandedPair = canonicalPairKey("system:orders", "system:payments");
    const res = buildVisibleEdges({
      edges,
      compToVisible,
      hiddenEdgeLayers: new Set(),
      directDepsOnly: false,
      connectionMode: "grouped",
      expandedEdgePairs: new Set([expandedPair]),
    });

    // Orders-Payments expanded into 2 typed lines; Orders-Billing stays 1 bundled line
    expect(res.visibleEdges).toHaveLength(3);
    expect(res.bundledPairCount).toBe(1);
    expect(res.selectivelyExpandedPairCount).toBe(1);

    const expandedEdges = res.visibleEdges.filter((e) => e.pairKey === expandedPair);
    expect(expandedEdges).toHaveLength(2);
    expect(expandedEdges.every((e) => !e.isBundle && e.canCollapse)).toBe(true);
  });

  it("shows all typed directed edges in detailed mode", () => {
    const edges: MapEdge[] = [
      makeEdge("system:orders", "system:payments", "call", 2),
      makeEdge("system:orders", "system:payments", "publish", 1),
      makeEdge("system:payments", "system:orders", "call", 1),
    ];

    const res = buildVisibleEdges({
      edges,
      compToVisible,
      hiddenEdgeLayers: new Set(),
      directDepsOnly: false,
      connectionMode: "detailed",
      expandedEdgePairs: new Set(),
    });

    expect(res.visibleEdges).toHaveLength(3);
    expect(res.bundledPairCount).toBe(0);
    expect(res.visibleEdges.every((e) => !e.isBundle && !e.canCollapse)).toBe(true);
  });

  it("respects hiddenEdgeLayers while preserving raw layerCounts for the legend", () => {
    const edges: MapEdge[] = [
      makeEdge("system:orders", "system:payments", "call", 2),
      makeEdge("system:orders", "system:payments", "publish", 1),
    ];

    const res = buildVisibleEdges({
      edges,
      compToVisible,
      hiddenEdgeLayers: new Set(["async"]),
      directDepsOnly: false,
      connectionMode: "grouped",
      expandedEdgePairs: new Set(),
    });

    expect(res.layerCounts.sync).toBe(1);
    expect(res.layerCounts.async).toBe(1);
    // With async hidden, only 1 call edge remains so it doesn't even need bundling
    expect(res.visibleEdges).toHaveLength(1);
    expect(res.visibleEdges[0]!.kind).toBe("call");
    expect(res.visibleEdges[0]!.isBundle).toBe(false);
  });

  it("aggregates kindCounts across bidirectional edges of the same kind", () => {
    const edges: MapEdge[] = [
      makeEdge("system:orders", "system:payments", "call", 3),
      makeEdge("system:payments", "system:orders", "call", 2),
      makeEdge("system:orders", "system:payments", "read", 1),
    ];

    const res = buildVisibleEdges({
      edges,
      compToVisible,
      hiddenEdgeLayers: new Set(),
      directDepsOnly: false,
      connectionMode: "grouped",
      expandedEdgePairs: new Set(),
    });

    expect(res.visibleEdges).toHaveLength(1);
    expect(res.visibleEdges[0]!.kindCounts).toEqual([
      { kind: "call", count: 5 },
      { kind: "read", count: 1 },
    ]);
  });

  it("excludes partial scanner-inferred observed edges from map lines and bundled edge pills", () => {
    const edges: MapEdge[] = [
      makeEdge("system:orders", "system:payments", "call", 85),
      makeEdge("system:orders", "system:payments", "depends", 13),
      makeEdge("system:orders", "system:payments", "observed", 1),
      makeEdge("system:orders", "system:shipping", "observed", 2),
    ];

    const res = buildVisibleEdges({
      edges,
      compToVisible,
      hiddenEdgeLayers: new Set(),
      directDepsOnly: false,
      connectionMode: "grouped",
      expandedEdgePairs: new Set(),
    });

    // system:orders -> system:shipping had only observed edges, so no canvas line is drawn
    expect(res.visibleEdges).toHaveLength(1);
    const bundled = res.visibleEdges[0]!;
    expect(bundled.isBundle).toBe(true);
    expect(bundled.kinds).toEqual(["call", "depends"]);
    expect(bundled.kindCounts).toEqual([
      { kind: "call", count: 85 },
      { kind: "depends", count: 13 },
    ]);
    expect(formatEdgeHoverLabel(bundled)).toBe("85 calls · 13 depends");
  });
});

describe("formatEdgeHoverLabel", () => {
  it("formats per-type breakdown for bundled edges and caps at 3 kinds", () => {
    expect(
      formatEdgeHoverLabel({
        isBundle: true,
        kind: "bundle",
        count: 23,
        kinds: ["call", "read", "write"],
        kindCounts: [
          { kind: "call", count: 12 },
          { kind: "read", count: 8 },
          { kind: "write", count: 3 },
        ],
      }),
    ).toBe("12 calls · 8 reads · 3 writes");

    expect(
      formatEdgeHoverLabel({
        isBundle: true,
        kind: "bundle",
        count: 10,
        kinds: ["call", "publish", "read", "write"],
        kindCounts: [
          { kind: "call", count: 4 },
          { kind: "publish", count: 3 },
          { kind: "read", count: 2 },
          { kind: "write", count: 1 },
        ],
      }),
    ).toBe("4 calls · 3 publish · 2 reads · +1 more");
  });

  it("formats single-type edges with singular/plural kind counts", () => {
    expect(formatEdgeHoverLabel({ isBundle: false, kind: "call", count: 1, kinds: ["call"] })).toBe("1 call");
    expect(formatEdgeHoverLabel({ isBundle: false, kind: "call", count: 4, kinds: ["call"] })).toBe("4 calls");
    expect(formatEdgeHoverLabel({ isBundle: false, kind: "read", count: 2, kinds: ["read"] })).toBe("2 reads");
  });
});
