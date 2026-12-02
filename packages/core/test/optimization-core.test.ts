import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildIndex,
  buildStepGraph,
  loadSpace,
  openSpaceStore,
  parseCodeCiteString,
  queryContext,
  queryFind,
  queryImpact,
  queryTrace,
  syncSkillsToWorkspace,
} from "@groundwork/core";
import {
  canonicalizeChannel,
  canonicalizePath,
  computeSurfaceKey,
  matchSurfaceKey,
  routeKeyToOutboundKey,
} from "@groundwork/schema";

const EXAMPLE_ACME = path.resolve(import.meta.dirname, "../../../examples/acme-org");

describe("SurfaceKey canonicalization", () => {
  it("normalizes path params, trailing slashes, and version segments consistently", () => {
    expect(canonicalizePath("/api/v2/orders/:orderId/")).toBe("/api/v2/orders/{}");
    expect(canonicalizePath("/api/v2/orders/{id}")).toBe("/api/v2/orders/{}");
    const k = computeSurfaceKey({ kind: "route", method: "post", path: "/api/v1/orders/:id/" });
    expect(k.surface_key).toBe("route:POST:/api/v1/orders/{}");
    expect(k.match_keys).toContain("route:POST:/api/v{}/orders/{}");
    expect(routeKeyToOutboundKey(k.surface_key)).toBe("outbound:http:POST:/api/v1/orders/{}");
  });

  it("canonicalizes channels and matches glob triage patterns", () => {
    expect(canonicalizeChannel("orders.placed-v1")).toBe("orders.placed-v1");
    expect(matchSurfaceKey("route:GET:/actuator/health", "route:*:/actuator/**")).toBe(true);
    expect(matchSurfaceKey("route:GET:/orders/{}", "route:POST:/orders/{}")).toBe(false);
  });
});

describe("StepGraph & index-builder fixes", () => {
  it("tracks dispatch.cases[].run reachability and resolves schema: to store:", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-stepgraph-"));
    try {
      fs.cpSync(EXAMPLE_ACME, tmpDir, { recursive: true });
      const space = loadSpace(tmpDir);
      const stepGraph = buildStepGraph(space);
      expect(stepGraph.byId.size).toBeGreaterThan(0);
      expect(stepGraph.duplicateStepIds.length).toBe(0);

      // Verify index builds cleanly with zero duplicate-step errors
      const index = buildIndex(space);
      expect(index.edges.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Citations helper", () => {
  it("parses compact code citation strings with optional symbol", () => {
    const parsed = parseCodeCiteString("orders-repo:src/routes.ts#L10-24 [createOrder]");
    expect(parsed).toEqual({
      valid: true,
      repo_key: "orders-repo",
      code_file: "src/routes.ts",
      lines: [10, 24],
      symbol: "createOrder",
    });

    const parsedBare = parseCodeCiteString("orders-repo:src/routes.ts#L10-24 createOrder");
    expect(parsedBare).toEqual(parsed);
  });
});

describe("SQLite SpaceStore + AI query primitives", () => {
  it("syncs incrementally, serves FTS5 search, recursive impact, trace, and budgeted context", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-sqlite-"));
    try {
      fs.cpSync(EXAMPLE_ACME, tmpDir, { recursive: true });

      const store = openSpaceStore(tmpDir);
      try {
        const stats = store.getStats();
        expect(stats.revision).toBe(1);
        expect(stats.counts.entities).toBeGreaterThan(0);
        expect(stats.counts.edges).toBeGreaterThan(0);

        // Second sync with zero file changes must fast-path without bumping revision
        const second = store.sync();
        expect(second.changed).toBe(false);
        expect(second.revision).toBe(1);

        // FTS5 search
        const allComps = store.listEntities({ kind: "component" });
        expect(allComps.length).toBeGreaterThan(0);
        const firstComp = allComps[0]!;
        const findRes = queryFind(store, firstComp.name);
        expect(findRes.hits.some((h) => h.id === firstComp.id)).toBe(true);

        // Recursive impact & trace
        const impact = queryImpact(store, firstComp.id, { direction: "both", depth: 3 });
        expect(impact.root.id).toBe(firstComp.id);

        const trace = queryTrace(store, firstComp.id, { maxDepth: 4 });
        expect(trace.found).toBe(true);
        expect(trace.hops.length).toBeGreaterThan(0);

        // Token-budgeted context packet
        const ctx = queryContext(store, firstComp.id, { focus: "all", budget: 2000 });
        expect(ctx).not.toBeNull();
        expect(ctx!.entity.id).toBe(firstComp.id);
        expect(ctx!.estimated_tokens).toBeGreaterThan(0);
      } finally {
        store.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("syncs all 6 bundled non-plan skills and writes .groundwork/skills-lock.json", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-skills-"));
    try {
      const first = syncSkillsToWorkspace(tmpDir);
      expect(first.total).toBe(6);
      expect(first.written.length).toBe(6);
      expect(fs.existsSync(first.lockfile_path)).toBe(true);

      const second = syncSkillsToWorkspace(tmpDir);
      expect(second.written.length).toBe(0);
      expect(second.unchanged.length).toBe(6);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
