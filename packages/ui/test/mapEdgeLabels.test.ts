import { describe, expect, it } from "vitest";
import { placeEdgeLabel } from "../src/utils/mapEdgeLabels";

const count = { width: 28, height: 18 };

describe("placeEdgeLabel", () => {
  it("uses the midpoint of the longest straight run when it is clear", () => {
    const points = [{ x: 0, y: 0 }, { x: 0, y: 40 }, { x: 120, y: 40 }];
    expect(placeEdgeLabel(points, count, [])).toEqual({ x: 66, y: 40 });
  });

  it("keeps the count on the Commercial Interfaces route and off its destination card", () => {
    const points = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 31 }, { x: 60, y: 31 }];
    const source = { x: -180, y: -50, width: 180, height: 126 };
    const target = { x: 60, y: -11, width: 268, height: 126 };
    const neighbouringLabel = { x: 12, y: -6, ...count };
    expect(placeEdgeLabel(points, count, [source, target, neighbouringLabel])).toEqual({ x: 37, y: 31 });
    expect(placeEdgeLabel(points, { width: 88, height: 20 }, [source, target])).toBeUndefined();
  });

  it("uses another straight segment when an existing badge blocks the longest one", () => {
    const points = [{ x: 140, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 80 }];
    const earlierLabels = [
      { x: 25, y: -9, ...count },
      { x: 65, y: -9, ...count },
      { x: 105, y: -9, ...count },
    ];
    expect(placeEdgeLabel(points, count, earlierLabels)).toEqual({ x: 0, y: 46 });
  });

  it("omits a badge when it cannot fit, without moving it off the edge", () => {
    const points = [{ x: 30, y: 50 }, { x: 0, y: 50 }];
    const cards = [{ x: -100, y: 0, width: 100, height: 100 }, { x: 30, y: 0, width: 100, height: 100 }];
    expect(placeEdgeLabel(points, count, cards)).toBeUndefined();
  });
});
