import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { serializeSpace } from "../../cli/src/server.js";
import { GapsView } from "../src/components/GapsView.js";
import type { SpacePayload } from "../src/types.js";

it("renders the same layer totals for a live workspace and its static export", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const live = serializeSpace(root, "acme-studios", undefined, false);
  const snapshot = serializeSpace(root, "acme-studios");
  expect(live.quality.counts).toEqual(snapshot.quality.counts);
  expect(live.quality.findings).toBeUndefined();
  expect(snapshot.quality.findings?.length).toBe(Object.values(snapshot.quality.counts).reduce((n, c) => n + c.total, 0));
  for (const payload of [snapshot, live]) {
    const html = renderToStaticMarkup(createElement(GapsView, { space: payload as unknown as SpacePayload, onOpenEntity: () => {} }));
    expect(html).toContain("Missing semantic data");
    expect(html).toContain("Red flags and warnings");
    expect(html).toContain("Scan errors");
  }
});
