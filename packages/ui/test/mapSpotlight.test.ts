import { describe, expect, it } from "vitest";
import { computeMapSpotlight, edgeSelectionId } from "../src/utils/mapSpotlight";

const edges = [
  { from: "system:offer", to: "system:configurator", kind: "call" },
  { from: "system:ecommerce", to: "system:price", kind: "call" },
  { from: "system:ecommerce", to: "system:payments", kind: "call" },
];

describe("computeMapSpotlight", () => {
  it("returns empty spotlight in default view with no hover or selection", () => {
    const res = computeMapSpotlight(null, null, null, edges);
    expect(res).toEqual({ focusNodeId: null, focusEdgeId: null, nodeSpotlightSet: null });
  });

  it("exclusively spotlights hovered edge and its endpoints even when another system is selected", () => {
    const hoveredEdge = edgeSelectionId(edges[0]!);
    const res = computeMapSpotlight(null, hoveredEdge, "system:ecommerce", edges);
    expect(res.focusNodeId).toBeNull();
    expect(res.focusEdgeId).toBe(hoveredEdge);
    expect(res.nodeSpotlightSet).toEqual(new Set(["system:offer", "system:configurator"]));
  });

  it("spotlights selected system's incident edges and direct neighbors when nothing is hovered", () => {
    const res = computeMapSpotlight(null, null, "system:ecommerce", edges);
    expect(res.focusNodeId).toBe("system:ecommerce");
    expect(res.focusEdgeId).toBeNull();
    expect(res.nodeSpotlightSet).toEqual(new Set(["system:ecommerce", "system:price", "system:payments"]));
  });

  it("dims unrelated nodes when a selected node has no incident edges", () => {
    const res = computeMapSpotlight(null, null, "system:isolated", edges);
    expect(res.focusNodeId).toBe("system:isolated");
    expect(res.focusEdgeId).toBeNull();
    expect(res.nodeSpotlightSet).toEqual(new Set(["system:isolated"]));
  });

  it("spotlights selected edge and its endpoints when nothing is hovered", () => {
    const selectedEdge = edgeSelectionId(edges[1]!);
    const res = computeMapSpotlight(null, null, selectedEdge, edges);
    expect(res.focusNodeId).toBeNull();
    expect(res.focusEdgeId).toBe(selectedEdge);
    expect(res.nodeSpotlightSet).toEqual(new Set(["system:ecommerce", "system:price"]));
  });

  it("prioritizes hovered node over selected node or hovered edge", () => {
    const res = computeMapSpotlight("system:ecommerce", edgeSelectionId(edges[0]!), "system:offer", edges);
    expect(res.focusNodeId).toBe("system:ecommerce");
    expect(res.focusEdgeId).toBeNull();
    expect(res.nodeSpotlightSet).toEqual(new Set(["system:ecommerce", "system:price", "system:payments"]));
  });
});
