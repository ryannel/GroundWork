import { describe, expect, it } from "vitest";
import type { MapEdge } from "@groundwork/schema";
import { buildVisibleEdges, canonicalPairKey } from "../src/utils/mapEdges";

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
});
