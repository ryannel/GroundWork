import { describe, expect, it } from "vitest";
import { fitContentToViewport } from "../src/components/shared/InteractiveViewport";

describe("fitContentToViewport", () => {
  it("fits very large bounds without a zoom floor or rounding to zero", () => {
    const bounds = { minX: 1_000, minY: 2_000, width: 200_000, height: 80_000 };
    const view = fitContentToViewport(bounds, 1_000, 600, 1.05, false);

    expect(view.zoom).toBeCloseTo(920 / bounds.width, 10);
    expect(view.x + bounds.minX * view.zoom).toBeCloseTo(40, 0);
    expect(view.x + (bounds.minX + bounds.width) * view.zoom).toBeCloseTo(960, 0);
    expect(view.y + bounds.minY * view.zoom).toBeGreaterThanOrEqual(64);
    expect(view.y + (bounds.minY + bounds.height) * view.zoom).toBeLessThanOrEqual(564);

    const enormous = fitContentToViewport({ ...bounds, width: 100_000_000 }, 1_000, 600, 1.05, false);
    expect(enormous.zoom).toBeGreaterThan(0);
    expect(enormous.zoom).toBeLessThan(0.001);
  });

  it("caps the zoom for small diagrams and reserves space for the legend", () => {
    const bounds = { minX: 0, minY: 0, width: 100, height: 100 };
    const view = fitContentToViewport(bounds, 1_000, 600, 1.05, true);

    expect(view.zoom).toBe(1.05);
    expect(view.x).toBe(448);
    expect(view.y).toBe(252);
  });
});
