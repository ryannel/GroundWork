import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildIndex,
  buildSpaceBindings,
  buildSpaceGapLedger,
  buildStepGraph,
  collectSpaceCitations,
  computeCompleteness,
  loadSpace,
  openSpaceStore,
  parseCodeCiteString,
  queryContext,
  queryFind,
  queryImpact,
  querySchema,
  querySql,
  queryTrace,
  reanchorMovedCitesInSpace,
  scaffoldComponentHandlers,
  syncSkillsToWorkspace,
} from "@groundwork/core";
import {
  canonicalizeChannel,
  canonicalizePath,
  computeSurfaceKey,
  matchSurfaceKey,
  routeKeyToOutboundKey,
} from "@groundwork/schema";

const EXAMPLE_ACME = path.resolve(import.meta.dirname, "./fixtures/acme-org");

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

  it("syncs all 7 bundled GroundWork skills and writes .groundwork/skills-lock.json", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-skills-"));
    try {
      const first = syncSkillsToWorkspace(tmpDir);
      expect(first.total).toBe(7);
      expect(first.written.length).toBe(7);
      expect(fs.existsSync(first.lockfile_path)).toBe(true);
      expect(first.symlinks.map((s) => s.link_path)).toEqual([
        ".claude/skills",
        ".github/skills",
        ".gemini/skills",
        ".agent/skills",
      ]);
      expect(first.symlinks.every((s) => s.status === "created")).toBe(true);
      for (const s of first.symlinks) {
        const linkAbs = path.join(tmpDir, s.link_path);
        expect(fs.lstatSync(linkAbs).isSymbolicLink()).toBe(true);
        expect(fs.readlinkSync(linkAbs)).toBe(path.join("..", ".agents", "skills"));
        expect(fs.existsSync(path.join(linkAbs, "groundwork-workspace-setup", "SKILL.md"))).toBe(true);
      }

      const second = syncSkillsToWorkspace(tmpDir);
      expect(second.written.length).toBe(0);
      expect(second.unchanged.length).toBe(7);
      expect(second.symlinks.every((s) => s.status === "unchanged")).toBe(true);

      // Existing real directory is preserved via per-skill symlinks
      const claudeSkills = path.join(tmpDir, ".claude", "skills");
      fs.unlinkSync(claudeSkills);
      fs.mkdirSync(path.join(claudeSkills, "custom-user-skill"), { recursive: true });
      const third = syncSkillsToWorkspace(tmpDir);
      const claudeStatus = third.symlinks.find((s) => s.link_path === ".claude/skills");
      expect(claudeStatus?.status).toBe("per_skill");
      expect(fs.existsSync(path.join(claudeSkills, "custom-user-skill"))).toBe(true);
      expect(fs.lstatSync(path.join(claudeSkills, "groundwork-workspace-setup")).isSymbolicLink()).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Consolidation golden invariants (B1-B7, N1-N4)", () => {
  it("enforces exact count agreement across SpaceBindingIndex, Completeness, and GapLedger", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-invariants-"));
    try {
      fs.cpSync(EXAMPLE_ACME, tmpDir, { recursive: true });
      const model = loadSpace(tmpDir);
      const stepGraph = buildStepGraph(model);
      const bindings = buildSpaceBindings(model, stepGraph);
      const completeness = computeCompleteness(model, { stepGraph, bindings });
      const index = buildIndex(model, { stepGraph, bindings });
      const citations = collectSpaceCitations(model, stepGraph);
      const ledger1 = buildSpaceGapLedger({ model, index, completeness, stepGraph, bindings, citations });
      const ledger2 = buildSpaceGapLedger({ model, index, completeness, stepGraph, bindings, citations });

      // 1. Exact unaccounted count agreement across all three engines
      let bindingUnaccounted = 0;
      for (const table of bindings.byComponent.values()) {
        bindingUnaccounted += table.entries.filter((e) => e.status === "unaccounted").length;
      }
      const completenessUnaccounted = completeness.components.reduce(
        (sum, c) =>
          sum +
          Object.values(c.facets).reduce((fSum, f) => fSum + (f?.unaccounted.length ?? 0), 0),
        0,
      );
      const ledgerUnaccounted = ledger1.entries.filter(
        (e) => e.axis === "coverage" && e.subject.surface_key && e.code !== "deferred_surface",
      ).length;
      expect(completenessUnaccounted).toBe(bindingUnaccounted);
      expect(ledgerUnaccounted).toBe(bindingUnaccounted);

      // 2. Stable deterministic gap IDs across repeated builds
      expect(ledger1.entries.map((e) => e.id)).toEqual(ledger2.entries.map((e) => e.id));

      // 3. No warning is ever escalated to blocking
      for (const entry of ledger1.entries) {
        if (entry.severity === "warning" || entry.severity === "info") {
          expect(entry.blocking).toBe(false);
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reanchors moved citations in a single pass without #L12/#L12-20 prefix corruption or A->B->C chaining", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-reanchor-"));
    try {
      const yamlFile = path.join(tmpDir, "handlers.yaml");
      fs.writeFileSync(
        yamlFile,
        [
          "cite_base: orders-repo:src/order.ts",
          "cites:",
          "  - orders-repo:src/order.ts#L12",
          "  - orders-repo:src/order.ts#L12-20",
          "  - orders-repo:src/order.ts#L20-30",
          "  - '#L12-20'",
          "",
        ].join("\n"),
        "utf8",
      );

      const rewrites = reanchorMovedCitesInSpace(
        tmpDir,
        [
          {
            repo_key: "orders-repo",
            code_file: "src/order.ts",
            old_lines: [12, 12],
            new_lines: [20, 20],
          },
          {
            repo_key: "orders-repo",
            code_file: "src/order.ts",
            old_lines: [12, 20],
            new_lines: [20, 30],
          },
          {
            repo_key: "orders-repo",
            code_file: "src/order.ts",
            old_lines: [20, 30],
            new_lines: [40, 50],
          },
        ],
        true,
      );

      expect(rewrites.length).toBe(4);
      const updated = fs.readFileSync(yamlFile, "utf8");
      // #L12 -> #L20 (and did NOT corrupt #L12-20)
      expect(updated).toContain("  - orders-repo:src/order.ts#L20\n");
      // #L12-20 -> #L20-30 (and did NOT chain to #L40-50)
      expect(updated).toContain("  - orders-repo:src/order.ts#L20-30\n");
      // Original #L20-30 -> #L40-50
      expect(updated).toContain("  - orders-repo:src/order.ts#L40-50\n");
      // Shorthand '#L12-20' -> '#L20-30'
      expect(updated).toContain("  - '#L20-30'\n");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rebuilds cleanly when SQLite DB is corrupt and enforces FTS5 word tokenization + budget trimming", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-rebuild-"));
    try {
      fs.cpSync(EXAMPLE_ACME, tmpDir, { recursive: true });
      const dbDir = path.join(tmpDir, ".groundwork");
      fs.mkdirSync(dbDir, { recursive: true });
      // Write corrupt bytes to index.db
      fs.writeFileSync(path.join(dbDir, "index.db"), "NOT_A_SQLITE_DATABASE_HEADER", "utf8");

      const store = openSpaceStore(tmpDir);
      try {
        expect(store.getStats().schema_version).toBe("4");
        expect(store.getStats().counts.entities).toBeGreaterThan(0);

        // Word-level FTS5 search matches tokens inside path/ID segments
        const hits = store.search("orders");
        expect(hits.length).toBeGreaterThan(0);
        // No duplicate entity IDs in FTS results
        const uniqueIds = new Set(hits.map((h) => h.id));
        expect(uniqueIds.size).toBe(hits.length);

        // Tight budget enforces trimming cleanly
        const comp = store.listEntities({ kind: "component" })[0]!;
        const tightCtx = queryContext(store, comp.id, { focus: "all", budget: 400 });
        expect(tightCtx).not.toBeNull();
        expect(tightCtx!.truncated).toBe(true);
      } finally {
        store.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports read-only querySql and querySchema while rejecting writes and multi-statements", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-sql-"));
    try {
      fs.cpSync(EXAMPLE_ACME, tmpDir, { recursive: true });
      const store = openSpaceStore(tmpDir);
      try {
        const schema = querySchema(store);
        const tableNames = schema.map((t) => t.name);
        expect(tableNames).toContain("entities");
        expect(tableNames).toContain("edges");
        expect(tableNames).not.toContain("sqlite_sequence");

        // CTE + string literal containing semicolon + trailing semicolon
        const cte = querySql(
          store,
          "/* comment */ WITH e AS (SELECT id, kind FROM entities WHERE id != 'a;b') SELECT id, kind FROM e ORDER BY id;",
          { limit: 2 },
        );
        expect(cte.columns).toEqual(["id", "kind"]);
        expect(cte.rows.length).toBe(2);
        expect(cte.truncated).toBe(true);

        // Rejects writes, multi-statement, and disallowed pragmas
        expect(() => querySql(store, "DELETE FROM entities")).toThrow(/read-only/i);
        expect(() => querySql(store, "SELECT 1; DROP TABLE entities")).toThrow(/single/i);
        expect(() => querySql(store, "PRAGMA journal_mode = DELETE")).toThrow(/not allowed/i);
      } finally {
        store.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Schema v2 readability, explicitness & governance", () => {
  it("indexes glossary, aka aliases, data_classes, retention, and promoted columns in SQLite v3", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-v2-acme-"));
    try {
      fs.cpSync(EXAMPLE_ACME, tmpDir, { recursive: true });
      const store = openSpaceStore(tmpDir);
      try {
        // Glossary + aka searchability
        const omsHits = store.search("OMS");
        expect(omsHits.some((h) => h.id === "domain:checkout")).toBe(true);
        const holdHits = store.search("Stock Hold");
        expect(holdHits.some((h) => h.kind === "glossary")).toBe(true);
        // Data classification & retention searchability
        const piiHits = store.search("P7Y");
        expect(piiHits.some((h) => h.id === "store:orders-db")).toBe(true);
        // Promoted columns on entities
        const ordersDb = store.getEntity("store:orders-db");
        expect(ordersDb?.data_classes_json).toContain("pii");
        expect(ordersDb?.retention_json).toContain("P7Y");
        const createHandler = store.getEntity("handler:orders-api/create-order");
        expect(createHandler?.status).toBe("verified");
      } finally {
        store.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces mutually exclusive HandlerStep effects, scaffold_handler gaps, and flat externals warning", async () => {
    const { validateHandlersFile } = await import("@groundwork/schema");
    const bad = validateHandlersFile({
      handlers: [
        {
          id: "bad-step",
          trigger: "endpoint:api/foo",
          summary: "Has two effects on one step",
          steps: [
            { id: "s1", read: "schema:db/a", write: "schema:db/b" },
          ],
        },
      ],
    });
    expect(bad.valid).toBe(false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-v2-gaps-"));
    try {
      fs.cpSync(EXAMPLE_ACME, tmpDir, { recursive: true });
      // Add flat externals file (should trigger unrecognized_model_file warning)
      fs.writeFileSync(path.join(tmpDir, "externals", "orphan.yaml"), "id: orphan\nname: Orphan\nsummary: Flat file\n", "utf8");
      // Add a scaffold handler
      fs.writeFileSync(
        path.join(tmpDir, "systems/orders/components/orders-api/handlers.yaml"),
        `handlers:\n  - id: create-order\n    trigger: endpoint:orders-api/create-order\n    status: scaffold\n    summary: Untraced scaffold\n    steps: []\n`,
        "utf8",
      );
      const model = loadSpace(tmpDir);
      expect(model.problems.some((p) => p.code === "unrecognized_model_file")).toBe(true);
      const idx = buildIndex(model);
      expect(idx.gaps.some((g) => g.kind === "scaffold_handler" && g.entity_id === "handler:orders-api/create-order")).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("synthesizes traced Apex job handlers with SOQL, DML, and batch dispatch steps from call-graph", async () => {
    const { scaffoldComponentHandlers } = await import("../src/handlers-brief.js");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-apex-synth-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "systems/crm/components/sf-org"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/SF-ORG"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "space.yaml"), "name: test-crm\n", "utf8");
      fs.writeFileSync(path.join(tmpDir, "domains.yaml"), "domains:\n  - id: crm\n    name: CRM\n    summary: CRM\n", "utf8");
      fs.writeFileSync(
        path.join(tmpDir, "systems/crm/system.yaml"),
        "id: crm\nname: CRM\ndomain: domain:crm\npurpose: CRM\nhomes:\n  SF-ORG:\n    repo: SF-ORG\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/crm/components/sf-org/component.yaml"),
        "id: sf-org\nname: Salesforce Org\nkind: service\ndepth: full\ndoes: CRM runtime\nhome: SF-ORG\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/SF-ORG/repository.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "SF-ORG",
          commit: "abc",
          branch: "main",
          scanned_at: "2026-12-02T00:00:00.000Z",
          package_roots: [{ path: ".", kind: "sfdx", name: "SF-ORG" }],
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/SF-ORG/inventory.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "SF-ORG",
          commit: "abc",
          scanned_at: "2026-12-02T00:00:00.000Z",
          summary: { total_surfaces: 1, by_kind: { job: 1 }, by_denominator: { source_heuristic: 1 }, by_package: { ".": 1 } },
          surfaces: [
            {
              surface_id: "job:RetentionDateCalculator",
              kind: "job",
              facet: "jobs",
              package_root: ".",
              denominator: "source_heuristic",
              extractor: "apex-job",
              file: "classes/RetentionDateCalculator.cls",
              lines: [1, 1],
              symbol: "RetentionDateCalculator",
              details: { name: "RetentionDateCalculator", job_kind: "Schedulable" },
            },
          ],
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/SF-ORG/call-graph.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "SF-ORG",
          commit: "abc",
          scanned_at: "2026-12-02T00:00:00.000Z",
          symbols: [
            { id: "classes/RetentionDateCalculator.cls::RetentionDateCalculator.execute", name: "execute", kind: "method", file: "classes/RetentionDateCalculator.cls", package_root: ".", lines: [2, 10], parent_class: "RetentionDateCalculator", exported: true },
            { id: "classes/BatchableRetentionDateUpdate.cls::BatchableRetentionDateUpdate.start", name: "start", kind: "method", file: "classes/BatchableRetentionDateUpdate.cls", package_root: ".", lines: [2, 6], parent_class: "BatchableRetentionDateUpdate", exported: true },
            { id: "classes/BatchableRetentionDateUpdate.cls::BatchableRetentionDateUpdate.execute", name: "execute", kind: "method", file: "classes/BatchableRetentionDateUpdate.cls", package_root: ".", lines: [8, 15], parent_class: "BatchableRetentionDateUpdate", exported: true },
          ],
          edges: [],
          wrappers: [],
          logic_by_symbol: {
            "classes/RetentionDateCalculator.cls::RetentionDateCalculator.execute": [
              { kind: "db_read", line: 3, target: "SOQL:Data_Retention_Rule__c" },
              { kind: "call", line: 6, target: "classes/BatchableRetentionDateUpdate.cls::BatchableRetentionDateUpdate.start" },
              { kind: "call", line: 6, target: "classes/BatchableRetentionDateUpdate.cls::BatchableRetentionDateUpdate.execute" },
            ],
            "classes/BatchableRetentionDateUpdate.cls::BatchableRetentionDateUpdate.start": [
              { kind: "db_read", line: 4, target: "SOQL:dynamic(objectsToUpdate.get(currentObject))" },
            ],
            "classes/BatchableRetentionDateUpdate.cls::BatchableRetentionDateUpdate.execute": [
              { kind: "db_write", line: 12, target: "DML:update:sObject" },
              { kind: "db_write", line: 13, target: "DML:update:Lead" },
            ],
          },
        }),
        "utf8",
      );

      fs.mkdirSync(path.join(tmpDir, "systems/crm/stores"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "systems/crm/stores/crm.yaml"),
        "id: crm\nname: CRM\nowner: service:sf-org\nform: database\nrecords:\n  - { id: lead, table: Lead, kind: record }\n");
      const model = loadSpace(tmpDir);
      const res = scaffoldComponentHandlers(model, "service:sf-org", { write: true });
      expect(res?.created_count).toBe(1);
      const jobsYaml = fs.readFileSync(path.join(tmpDir, "systems/crm/components/sf-org/handlers/jobs.yaml"), "utf8");
      expect(jobsYaml).toContain("status: traced");
      expect(jobsYaml).toContain("Query Data_Retention_Rule__c records (SOQL)");
      expect(jobsYaml).toContain("Execute batch job BatchableRetentionDateUpdate");
      expect(jobsYaml).toContain("Query target sObject dynamically");
      expect(jobsYaml).toContain("Update sObject records (DML:update)");
      expect(jobsYaml).toContain("write: schema:crm/lead");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("propagates job cron schedules and emits unresolved_call / narrative steps instead of silently dropping", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-synth-fallbacks-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "systems/billing/components/worker"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/billing-worker"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "space.yaml"), "name: test\n", "utf8");
      fs.writeFileSync(path.join(tmpDir, "domains.yaml"), "domains:\n  - id: billing\n    name: Billing\n    summary: Billing\n", "utf8");
      fs.writeFileSync(
        path.join(tmpDir, "systems/billing/system.yaml"),
        `id: billing\nname: Billing\ndomain: domain:billing\npurpose: Billing\nhomes:\n  billing-worker:\n    repo: billing-worker\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/billing/components/worker/component.yaml"),
        `id: worker\nkind: service\nname: Worker\ndepth: full\ndoes: Billing worker\nhome: billing-worker\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/billing/components/worker/contracts.yaml"),
        "schema_version: 2\ncomponent: service:worker\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/billing-worker/repository.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "billing-worker",
          commit: "abc",
          branch: "main",
          scanned_at: "2026-12-02T00:00:00.000Z",
          package_roots: [{ path: ".", kind: "maven", name: "billing-worker" }],
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/billing-worker/inventory.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "billing-worker",
          commit: "abc",
          scanned_at: "2026-12-02T00:00:00.000Z",
          summary: { total_surfaces: 1, by_kind: { job: 1 }, by_denominator: { source_heuristic: 1 }, by_package: { ".": 1 } },
          surfaces: [
            {
              surface_id: "job:cleanupExpired",
              kind: "job",
              facet: "jobs",
              package_root: ".",
              denominator: "source_heuristic",
              extractor: "spring-scheduled",
              file: "src/OrderController.java",
              lines: [5, 5],
              symbol: "cleanupExpired",
              details: { name: "cleanupExpired", cron: "0 0 2 * * *" },
            },
          ],
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/billing-worker/call-graph.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "billing-worker",
          commit: "abc",
          scanned_at: "2026-12-02T00:00:00.000Z",
          symbols: [
            {
              id: "src/OrderController.java::OrderController.cleanupExpired",
              name: "cleanupExpired",
              kind: "method",
              file: "src/OrderController.java",
              package_root: ".",
              lines: [5, 12],
              parent_class: "OrderController",
              exported: true,
            },
          ],
          edges: [],
          wrappers: [],
          logic_by_symbol: {
            "src/OrderController.java::OrderController.cleanupExpired": [
              { kind: "db_write", line: 6, target: "result.Remove" },
              { kind: "db_write", line: 6, target: "orderCache.Save" },
              { kind: "db_read", line: 7, target: "OrderRepository.findExpired" },
              { kind: "http_call", line: 8, target: "POST /external/notify" },
              { kind: "publish", line: 9, target: "orders.purged" },
            ],
          },
        }),
        "utf8",
      );

      fs.mkdirSync(path.join(tmpDir, "systems/billing/stores"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "systems/billing/stores/orders.yaml"),
        "id: orders\nname: Orders\nowner: service:worker\nform: database\nrecords:\n  - { id: order, table: orders, kind: record }\n");
      const model = loadSpace(tmpDir);
      const res = scaffoldComponentHandlers(model, "service:worker", { write: true });
      expect(res?.created_count).toBe(1);

      const contractsYaml = fs.readFileSync(path.join(tmpDir, "systems/billing/components/worker/contracts.yaml"), "utf8");
      expect(contractsYaml).toContain("cron: 0 0 2 * * *");

      const jobsYaml = fs.readFileSync(path.join(tmpDir, "systems/billing/components/worker/handlers/jobs.yaml"), "utf8");
      expect(jobsYaml).toContain("status: traced");
      expect(jobsYaml).toContain("Call OrderRepository.findExpired");
      expect(jobsYaml).toContain("Call result.Remove");
      expect(jobsYaml).toContain("src/OrderController.java#L6");
      expect(jobsYaml).toContain("Call orderCache.Save");
      expect(jobsYaml).not.toMatch(/(?:write|read): schema:/);
      expect(jobsYaml).toContain("unresolved_call:");
      expect(jobsYaml).toContain("target_hint: POST /external/notify");
      expect(jobsYaml).toContain("Publish event to orders.purged");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("emits groups edges for .code-workspace umbrellas without polluting callsOf/impact/findPath, and filters unverified openapi-client-spec from briefs", async () => {
    const { buildIndex, buildHandlersBrief } = await import("../src/index.js");
    const { validateRepositoryPin } = await import("@groundwork/schema");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-groups-client-spec-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "systems/price/components/umbrella"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "systems/price/components/engine"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/price-engine"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/gpe-price"), { recursive: true });

      fs.writeFileSync(path.join(tmpDir, "space.yaml"), "name: test\n", "utf8");
      fs.writeFileSync(path.join(tmpDir, "domains.yaml"), "domains:\n  - id: commercial\n    name: Commercial\n    summary: Commercial\n", "utf8");
      fs.writeFileSync(
        path.join(tmpDir, "systems/price/system.yaml"),
        `id: price\nname: Price\ndomain: domain:commercial\npurpose: Pricing\nhomes:\n  price-engine:\n    repo: price-engine\n  gpe-price:\n    repo: gpe-price\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/price/components/umbrella/component.yaml"),
        `id: price-engine\nkind: module\nname: Price Engine Workspace\ndepth: boundary\ndoes: Umbrella workspace\nhome: price-engine\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/price/components/engine/component.yaml"),
        `id: gpe-price\nkind: service\nname: GPE Price\ndepth: full\ndoes: Pricing service\nhome: gpe-price\n`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/price/components/engine/contracts.yaml"),
        "schema_version: 2\ncomponent: service:gpe-price\n",
        "utf8",
      );

      // Both new pin (with workspace_members) and legacy pin (without workspace_members) must validate
      const umbrellaPin = {
        schema_version: 1,
        repo_name: "price-engine",
        commit: "1234567",
        branch: "main",
        dirty: false,
        scanned_at: "2026-12-03T00:00:00.000Z",
        scanner_version: "0.4.0-screens",
        workspace_members: [
          { name: "gpe-price", path: "../gpe-price", repo_name: "gpe-price", source: "price-engine.code-workspace" },
        ],
        package_roots: [],
      };
      const enginePin = {
        schema_version: 1,
        repo_name: "gpe-price",
        commit: "7654321",
        branch: "main",
        dirty: false,
        scanned_at: "2026-12-03T00:00:00.000Z",
        scanner_version: "0.4.0-screens",
        package_roots: [],
      };
      expect(validateRepositoryPin(umbrellaPin).valid).toBe(true);
      expect(validateRepositoryPin(enginePin).valid).toBe(true);

      fs.writeFileSync(path.join(tmpDir, "evidence/price-engine/repository.json"), JSON.stringify(umbrellaPin), "utf8");
      fs.writeFileSync(path.join(tmpDir, "evidence/gpe-price/repository.json"), JSON.stringify(enginePin), "utf8");
      fs.writeFileSync(
        path.join(tmpDir, "evidence/gpe-price/inventory.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "gpe-price",
          commit: "7654321",
          scanned_at: "2026-12-03T00:00:00.000Z",
          summary: { total_surfaces: 2, by_kind: { outbound_call: 2 }, by_denominator: { declarative_spec: 2, source_heuristic: 0, infra_manifest: 0 }, by_package: { ".": 2 } },
          surfaces: [
            {
              surface_id: "outbound:DELETE:/api/v1/admin/cache@Providers/Assortment.json",
              kind: "outbound_call",
              facet: "outbound_calls",
              package_root: ".",
              denominator: "declarative_spec",
              extractor: "openapi-3.0.4",
              file: "Providers/Assortment.json",
              details: { method: "DELETE", path: "/api/v1/admin/cache", client_kind: "openapi-client-spec" },
            },
            {
              surface_id: "outbound:GET:/api/v1/variants@Providers/Assortment.json",
              kind: "outbound_call",
              facet: "outbound_calls",
              package_root: ".",
              denominator: "declarative_spec",
              extractor: "openapi-3.0.4",
              file: "Providers/Assortment.json",
              details: { method: "GET", path: "/api/v1/variants", client_kind: "openapi-client-spec", usage_count: 2 },
            },
          ],
        }),
        "utf8",
      );

      const model = loadSpace(tmpDir);
      const index = buildIndex(model);

      // groups edge exists in index.edges, but is excluded from callsOf/callersOf
      expect(index.edges.some((e) => e.kind === "groups" && e.from === "module:price-engine" && e.to === "service:gpe-price")).toBe(true);
      expect(index.callsOf("module:price-engine")).toHaveLength(0);
      expect(index.callersOf("service:gpe-price")).toHaveLength(0);

      // handlers brief excludes unverified openapi-client-spec, keeps verified usage_count > 0
      const brief = buildHandlersBrief(model, index, "service:gpe-price");
      expect(brief?.scanned_outbound_calls.map((c) => c.path)).toEqual(["/api/v1/variants"]);

      // SQLite store: context includes groups; default impact & findPath exclude groups; explicit edgeKinds includes groups
      const store = openSpaceStore(tmpDir);
      try {
        const ctx = queryContext(store, "module:price-engine");
        expect(ctx?.edges.outgoing.some((e) => e.kind === "groups" && e.to_id === "service:gpe-price")).toBe(true);
        expect(store.traverseImpact("module:price-engine")).toHaveLength(0);
        expect(store.traverseImpact("module:price-engine", { edgeKinds: ["groups"] }).map((r) => r.entity_id)).toEqual(["service:gpe-price"]);
        expect(store.findPath("module:price-engine", "service:gpe-price")).toBeNull();
      } finally {
        store.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
