import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeCompleteness } from "../src/completeness.js";
import { buildSpaceGapLedger } from "../src/gap-ledger.js";
import { buildIndex } from "../src/index-builder.js";
import { loadSpace } from "../src/loader.js";
import { buildStepGraph } from "../src/step-graph.js";
import { SpaceStore } from "../src/store/sqlite-store.js";

const tmpDirs: string[] = [];

function writeFiles(baseDir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(baseDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

function evaluateWorkspace(wsDir: string) {
  const model = loadSpace(wsDir);
  const stepGraph = buildStepGraph(model);
  const index = buildIndex(model, { stepGraph });
  const completeness = computeCompleteness(model, { stepGraph, edges: index.edges });
  const ledger = buildSpaceGapLedger({ model, index, completeness, stepGraph });
  return { model, stepGraph, index, completeness, ledger };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("3-Tier Structural Quality Gates & Adversarial Coverage", () => {
  it("catches all Tier 1 (scanner_error) and Tier 2 (agent_populate) impossible/incomplete states as blocking errors", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-tier12-"));
    tmpDirs.push(ws);

    writeFiles(ws, {
      "workspace.yaml": `schema_version: 1
id: adversarial-t12
name: Adversarial T12
repos:
  api-repo:
    path: ./repos/api
  empty-repo:
    path: ./repos/empty
`,
      "domains.yaml": `domains:\n  - id: domain:core\n    name: Core\n`,
      "systems/core/system.yaml": `id: core
name: Core
purpose: Core system
domain: domain:core
mapped: true
homes:
  api-repo:
    repo: api-repo
  empty-repo:
    repo: empty-repo
`,
      "systems/core/components/api-svc/component.yaml": `id: api-svc
name: API Service
kind: service
depth: full
does: Serves core APIs.
home: api-repo
`,
      "systems/core/components/api-svc/contracts.yaml": `interfaces:
  - id: interface:api-svc/empty
    kind: rest
    known_from: implementation
    entries: []
  - id: interface:api-svc/http
    kind: rest
    known_from: implementation
    entries:
      - id: endpoint:api-svc/get-item
        method: GET
        path: /items/{id}
schemas:
  - id: schema:api-svc/empty-dto
    kind: dto
    fields: []
`,
      "systems/core/components/api-svc/handlers.yaml": `procedures:
  - id: procedure:api-svc/empty-proc
    summary: Empty procedure
    steps: []
handlers:
  - id: handler:api-svc/get-item
    trigger: endpoint:api-svc/get-item
    summary: Empty handler with no steps
    steps: []
`,
      "systems/core/stores/empty-db.yaml": `id: empty-db
name: Empty DB
form: database
owner: service:empty-svc
records: []
`,
      "systems/core/stores/bad-tables-db.yaml": `id: bad-tables-db
name: Bad Tables DB
form: database
owner: service:api-svc
records:
  - id: schema:bad-tables-db/t1
    kind: record
    table: t1
    fields: []
`,
      "systems/core/topics/empty-topic.yaml": `id: empty-topic
name: Empty Topic
form: stream
owner: service:api-svc
messages: []
`,
      "flows/empty-flow.yaml": `id: flow:empty-journey
name: Empty Journey
summary: A flow with 0 steps
trigger: user opens page
steps: []
`,
      // Tier 1: empty-repo with 0 package_roots & 0 surfaces
      "evidence/empty-repo/repository.json": JSON.stringify({
        schema_version: 1,
        repo_name: "empty-repo",
        commit: "aaa1111",
        branch: "main",
        dirty: false,
        scanned_at: "2026-12-03T00:00:00.000Z",
        scanner_version: "0.4.0-screens",
        package_roots: [],
      }),
      "evidence/empty-repo/inventory.json": JSON.stringify({
        schema_version: 1,
        repo_name: "empty-repo",
        commit: "aaa1111",
        scanned_at: "2026-12-03T00:00:00.000Z",
        summary: { total_surfaces: 0, by_kind: {}, by_denominator: { declarative_spec: 0, source_heuristic: 0, infra_manifest: 0 }, by_package: {} },
        surfaces: [],
        cross_checks: [],
      }),
      // Tier 1: api-repo with a column-less scanned SQL table AND a code route missing from call-graph.json
      "evidence/api-repo/repository.json": JSON.stringify({
        schema_version: 1,
        repo_name: "api-repo",
        commit: "bbb2222",
        branch: "main",
        dirty: false,
        scanned_at: "2026-12-03T00:00:00.000Z",
        scanner_version: "0.4.0-screens",
        package_roots: [{ path: ".", name: "api", language: "csharp", manifest: "api.csproj", frameworks: [], capabilities: { interfaces: "supported", stores: "supported", messages_published: "unsupported", messages_consumed: "unsupported", jobs: "unsupported", screens: "unsupported", outbound_calls: "supported" }, key_dependencies: [] }],
      }),
      "evidence/api-repo/inventory.json": JSON.stringify({
        schema_version: 1,
        repo_name: "api-repo",
        commit: "bbb2222",
        scanned_at: "2026-12-03T00:00:00.000Z",
        summary: { total_surfaces: 2, by_kind: { table: 1, route: 1 }, by_denominator: { declarative_spec: 1, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 2 } },
        surfaces: [
          {
            surface_id: "table:broken_tbl",
            kind: "table",
            facet: "stores",
            package_root: ".",
            denominator: "declarative_spec",
            extractor: "sql-ddl",
            file: "migrations/001.sql",
            details: { table: "broken_tbl", source_declares_columns: true },
          },
          {
            surface_id: "route:GET:/items/{id}",
            kind: "route",
            facet: "interfaces",
            package_root: ".",
            denominator: "source_heuristic",
            extractor: "aspnetcore",
            file: "Controllers/ItemsController.cs",
            details: { method: "GET", path: "/items/{id}" },
          },
        ],
        cross_checks: [],
      }),
      "evidence/api-repo/call-graph.json": JSON.stringify({
        schema_version: 1,
        repo_name: "api-repo",
        commit: "bbb2222",
        scanned_at: "2026-12-03T00:00:00.000Z",
        symbols: [],
        edges: [],
        wrappers: [],
      }),
    });

    const { ledger } = evaluateWorkspace(ws);
    const blockingByCode = new Map(ledger.entries.filter((e) => e.blocking).map((e) => [e.code, e]));

    // Tier 1 (scanner_error) — all blocking
    expect(blockingByCode.get("zero_surface_repo")?.tier).toBe("scanner_error");
    expect(blockingByCode.get("route_without_call_graph")?.tier).toBe("scanner_error");
    const scannedEmptyTbl = ledger.entries.find((e) => e.code === "empty_table_schema" && e.axis === "scanner");
    expect(scannedEmptyTbl?.blocking).toBe(true);
    expect(scannedEmptyTbl?.tier).toBe("scanner_error");

    // Tier 2 (agent_populate) — all blocking
    expect(blockingByCode.get("empty_database_store")?.tier).toBe("agent_populate");
    expect(blockingByCode.get("empty_handler_logic")?.tier).toBe("agent_populate");
    expect(blockingByCode.get("empty_interface")?.tier).toBe("agent_populate");
    expect(blockingByCode.get("empty_dto_schema")?.tier).toBe("agent_populate");
    expect(blockingByCode.get("empty_topic_schema")?.tier).toBe("agent_populate");
    expect(blockingByCode.get("empty_flow")?.tier).toBe("agent_populate");
    const authoredEmptyTbl = ledger.entries.find((e) => e.code === "empty_table_schema" && e.axis === "integrity");
    expect(authoredEmptyTbl?.blocking).toBe(true);
    expect(authoredEmptyTbl?.tier).toBe("agent_populate");
  });

  it("flags all Tier 3 anomalies as reviewable warnings until cleared by fix or cited verified_exception attestation", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-tier3-"));
    tmpDirs.push(ws);

    const baseFiles: Record<string, string> = {
      "workspace.yaml": `schema_version: 1
id: adversarial-t3
name: Adversarial T3
repos:
  web-app:
    path: ./repos/web-app
`,
      "domains.yaml": `domains:\n  - id: domain:core\n    name: Core\n`,
      "systems/core/system.yaml": `id: core
name: Core
purpose: Core system
domain: domain:core
mapped: true
homes:
  web-app:
    repo: web-app
`,
      // Isolated component + dead-end service
      "systems/core/components/stateless-calc/component.yaml": `id: stateless-calc
name: Stateless Calc
kind: service
depth: module-boundary
does: Computes tax rates.
`,
      "systems/core/components/stateless-calc/contracts.yaml": `interfaces:
  - id: interface:stateless-calc/http
    kind: rest
    known_from: implementation
    entries:
      - id: endpoint:stateless-calc/calc
        method: POST
        path: /calc
`,
      // Web app with a screen that has 0 API calls and 0 nav links
      "systems/core/components/web-app/component.yaml": `id: web-app
name: Web App
kind: app
form: web
depth: module-boundary
does: Web frontend.
home: web-app
`,
      "evidence/web-app/repository.json": JSON.stringify({
        schema_version: 1,
        repo_name: "web-app",
        commit: "ccc3333",
        branch: "main",
        dirty: false,
        scanned_at: "2026-12-03T00:00:00.000Z",
        scanner_version: "0.4.0-screens",
        package_roots: [{ path: ".", name: "web-app", language: "typescript", manifest: "package.json", frameworks: [], capabilities: { interfaces: "unsupported", stores: "unsupported", messages_published: "unsupported", messages_consumed: "unsupported", jobs: "unsupported", screens: "supported", outbound_calls: "supported" }, key_dependencies: [] }],
      }),
      "evidence/web-app/inventory.json": JSON.stringify({
        schema_version: 1,
        repo_name: "web-app",
        commit: "ccc3333",
        scanned_at: "2026-12-03T00:00:00.000Z",
        summary: { total_surfaces: 1, by_kind: { screen: 1 }, by_denominator: { declarative_spec: 0, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 1 } },
        surfaces: [{ surface_id: "screen:/legal", kind: "screen", facet: "screens", package_root: ".", denominator: "source_heuristic", extractor: "next-app", file: "app/legal/page.tsx", details: { route: "/legal" } }],
        cross_checks: [],
      }),
      "evidence/web-app/screens.json": JSON.stringify({
        schema_version: 1,
        repo_name: "web-app",
        commit: "ccc3333",
        scanned_at: "2026-12-03T00:00:00.000Z",
        screens: [{ surface_id: "screen:/legal", title: "Legal", package_root: ".", route: "/legal", file: "app/legal/page.tsx", framework: "nextjs-app", rendering: "server", blocks: [], nav_links: [], api_calls: [], child_components: [] }],
      }),
      // Disconnected ERD + unused store
      "systems/core/stores/audit-db.yaml": `id: audit-db
name: Audit DB
form: database
owner: service:stateless-calc
records:
  - id: schema:audit-db/t1
    kind: record
    table: t1
    fields: [{ id: id, name: id, type: uuid }]
  - id: schema:audit-db/t2
    kind: record
    table: t2
    fields: [{ id: id, name: id, type: uuid }]
  - id: schema:audit-db/t3
    kind: record
    table: t3
    fields: [{ id: id, name: id, type: uuid }]
`,
      // Connected ERD with 1 orphan table + 1 ignored __EFMigrationsHistory table
      "systems/core/stores/orders-db.yaml": `id: orders-db
name: Orders DB
form: database
owner: service:stateless-calc
records:
  - id: schema:orders-db/customers
    kind: record
    table: customers
    fields: [{ id: id, name: id, type: uuid }]
  - id: schema:orders-db/orders
    kind: record
    table: orders
    fields:
      - { id: id, name: id, type: uuid }
      - { id: customer_id, name: customer_id, type: uuid, references: customers.id }
  - id: schema:orders-db/mystery_table
    kind: record
    table: mystery_table
    fields: [{ id: id, name: id, type: uuid }]
  - id: schema:orders-db/__EFMigrationsHistory
    kind: record
    table: __EFMigrationsHistory
    fields: [{ id: MigrationId, name: MigrationId, type: text }]
`,
      // Orphan topic (0 pub, 0 sub)
      "systems/core/topics/dead-events.yaml": `id: dead-events
name: Dead Events
form: stream
owner: service:stateless-calc
messages:
  - id: message:dead-events/ping
    semantics: event
`,
    };

    writeFiles(ws, baseFiles);
    const before = evaluateWorkspace(ws);
    const tier3Entries = before.ledger.entries.filter((e) => e.tier === "red_flag_clearance");
    const tier3Codes = new Set(tier3Entries.map((e) => e.code));
    // All anomalies are uniformly reviewable warnings (non-blocking), never an arbitrary severity split
    expect(tier3Entries.every((e) => e.severity === "warning" && !e.blocking)).toBe(true);

    expect(tier3Codes.has("isolated_component")).toBe(true);
    expect(tier3Codes.has("dead_end_service")).toBe(true);
    expect(tier3Codes.has("disconnected_erd")).toBe(true);
    expect(tier3Codes.has("orphan_table")).toBe(true);
    expect(tier3Codes.has("unused_store")).toBe(true);
    expect(tier3Codes.has("orphan_topic")).toBe(true);
    expect(tier3Codes.has("screen_without_api_or_nav")).toBe(true);

    // __EFMigrationsHistory must NOT be flagged as an orphan_table
    const orphanTables = before.ledger.entries.filter((e) => e.code === "orphan_table").map((e) => e.message);
    expect(orphanTables.some((m) => m.includes("mystery_table"))).toBe(true);
    expect(orphanTables.some((m) => m.includes("__EFMigrationsHistory"))).toBe(false);

    // Now clear every Tier 3 red flag with explicit, code-checked verified_exception attestations
    writeFiles(ws, {
      "systems/core/components/stateless-calc/component.yaml": `id: stateless-calc
name: Stateless Calc
kind: service
depth: module-boundary
does: Computes tax rates.
red_flag_attestations:
  - code: isolated_component
    state: verified_exception
    checked: ["src/TaxController.cs#L1-L40"]
    reason: Invoked directly by external partners outside this workspace.
  - code: dead_end_service
    state: verified_exception
    checked: ["src/TaxController.cs#L1-L40"]
    reason: Pure stateless tax formula calculator with no DB or downstream calls.
`,
      "systems/core/components/web-app/component.yaml": `id: web-app
name: Web App
kind: app
form: web
depth: module-boundary
does: Web frontend.
home: web-app
red_flag_attestations:
  - code: isolated_component
    state: verified_exception
    checked: ["app/legal/page.tsx#L1-L20"]
    reason: Static marketing microsite.
  - code: screen_without_api_or_nav
    target: /legal
    state: verified_exception
    checked: ["app/legal/page.tsx#L1-L20"]
    reason: Static legal disclosure page.
`,
      "systems/core/stores/audit-db.yaml": `id: audit-db
name: Audit DB
form: database
owner: service:stateless-calc
red_flag_attestations:
  - code: unused_store
    state: verified_exception
    checked: ["infra/audit.tf#L1-L25"]
    reason: Written externally by log forwarder.
  - code: disconnected_erd
    state: verified_exception
    checked: ["migrations/001.sql#L1-L40"]
    reason: Append-only independent audit log tables.
records:
  - id: schema:audit-db/t1
    kind: record
    table: t1
    fields: [{ id: id, name: id, type: uuid }]
  - id: schema:audit-db/t2
    kind: record
    table: t2
    fields: [{ id: id, name: id, type: uuid }]
  - id: schema:audit-db/t3
    kind: record
    table: t3
    fields: [{ id: id, name: id, type: uuid }]
`,
      "systems/core/stores/orders-db.yaml": `id: orders-db
name: Orders DB
form: database
owner: service:stateless-calc
red_flag_attestations:
  - code: unused_store
    state: verified_exception
    checked: ["infra/orders.tf#L1-L20"]
    reason: Read-only replica for BI.
  - code: orphan_table
    target: mystery_table
    state: verified_exception
    checked: ["migrations/002.sql#L1-L15"]
    reason: Deprecated table retained for 90-day compliance window.
records:
  - id: schema:orders-db/customers
    kind: record
    table: customers
    fields: [{ id: id, name: id, type: uuid }]
  - id: schema:orders-db/orders
    kind: record
    table: orders
    fields:
      - { id: id, name: id, type: uuid }
      - { id: customer_id, name: customer_id, type: uuid, references: customers.id }
  - id: schema:orders-db/mystery_table
    kind: record
    table: mystery_table
    fields: [{ id: id, name: id, type: uuid }]
`,
      "systems/core/topics/dead-events.yaml": `id: dead-events
name: Dead Events
form: stream
owner: service:stateless-calc
red_flag_attestations:
  - code: orphan_topic
    state: verified_exception
    checked: ["infra/kafka.tf#L1-L20"]
    reason: Consumed only by external data lake outside this workspace.
messages:
  - id: message:dead-events/ping
    semantics: event
`,
    });

    const after = evaluateWorkspace(ws);
    const remainingTier3 = after.ledger.entries.filter((e) => e.tier === "red_flag_clearance");
    expect(remainingTier3.map((e) => e.id)).toEqual([]);
  });

  it("keeps NSwag configuration available for review without inventing calls or clearing isolation", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-nswag-edge-"));
    tmpDirs.push(ws);

    writeFiles(ws, {
      "workspace.yaml": `schema_version: 1\nid: demo\nname: Demo\nrepos:\n  price-data-management:\n    path: ./repos/pdm\n  product-configuration-facade:\n    path: ./repos/pcf\n`,
      "domains.yaml": `domains:\n  - id: domain:commerce\n    name: Commerce\n`,
      "systems/price/system.yaml": `id: price\nname: Price\npurpose: Pricing\ndomain: domain:commerce\nmapped: true\nhomes:\n  price-data-management:\n    repo: price-data-management\n  product-configuration-facade:\n    repo: product-configuration-facade\n`,
      "systems/price/components/price-data-management/component.yaml": `id: price-data-management\nname: PDM\nkind: service\ndepth: module-boundary\ndoes: Manages price data.\nhome: price-data-management\n`,
      "systems/price/components/product-configuration-facade/component.yaml": `id: product-configuration-facade\nname: PCF\nkind: service\ndepth: module-boundary\ndoes: Exposes product configuration.\nhome: product-configuration-facade\n`,
      "evidence/price-data-management/repository.json": JSON.stringify({
        schema_version: 1,
        repo_name: "price-data-management",
        commit: "abc1234",
        branch: "main",
        dirty: false,
        scanned_at: "2026-12-03T00:00:00.000Z",
        scanner_version: "0.4.0-screens",
        package_roots: [{ path: ".", name: "pdm", language: "csharp", manifest: "pdm.csproj", frameworks: [], capabilities: { interfaces: "supported", stores: "supported", messages_published: "unsupported", messages_consumed: "unsupported", jobs: "unsupported", screens: "unsupported", outbound_calls: "supported" }, key_dependencies: [] }],
      }),
      "evidence/price-data-management/inventory.json": JSON.stringify({
        schema_version: 1,
        repo_name: "price-data-management",
        commit: "abc1234",
        scanned_at: "2026-12-03T00:00:00.000Z",
        summary: { total_surfaces: 1, by_kind: { outbound_call: 1 }, by_denominator: { declarative_spec: 1, source_heuristic: 0, infra_manifest: 0 }, by_package: { ".": 1 } },
        surfaces: [
          {
            surface_id: "outbound:HTTP:nswag:AssortmentAPIProxy",
            kind: "outbound_call",
            facet: "outbound_calls",
            package_root: ".",
            denominator: "declarative_spec",
            extractor: "nswag-client",
            file: "Assortment/AssortmentAPI.nswag",
            details: {
              method: "HTTP",
              path: "/",
              url: "https://gpe.volvocars.biz/product-configuration-facade/swagger/v1/swagger.json",
              host: "gpe.volvocars.biz",
              client_class: "AssortmentAPIProxy",
              client_kind: "nswag-client",
            },
          },
        ],
        cross_checks: [],
      }),
    });

    const { index, ledger } = evaluateWorkspace(ws);
    expect(
      index.edges.some(
        (e) =>
          e.from === "service:price-data-management" &&
          e.to === "service:product-configuration-facade" &&
          e.kind === "call",
      ),
    ).toBe(false);

    expect(ledger.entries).toContainEqual(expect.objectContaining({ code: "configured_api_client", blocking: false }));
    const isolatedIds = ledger.entries
      .filter((e) => e.code === "isolated_component")
      .map((e) => e.subject.component_id);
    expect(isolatedIds).toContain("service:price-data-management");
    expect(isolatedIds).toContain("service:product-configuration-facade");
  });

  it("resolves corroborated GitOps config wiring into observed caller edges and enforces blocking gates for uncalled services and unresolved dynamic calls", async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-gitops-wiring-"));
    tmpDirs.push(ws);

    writeFiles(ws, {
      "workspace.yaml": `schema_version: 1
id: gitops-demo
name: GitOps Demo
repos:
  cpam-facade:
    path: ./repos/cpam-facade
  car-spec-adapter:
    path: ./repos/car-spec-adapter
  orphan-api:
    path: ./repos/orphan-api
  cce-gitops:
    path: ./repos/cce-gitops
`,
      "domains.yaml": `domains:\n  - id: domain:commerce\n    name: Commerce\n`,
      "systems/cce/system.yaml": `id: cce
name: CCE
purpose: Car Configurator
domain: domain:commerce
mapped: true
homes:
  cpam-facade:
    repo: cpam-facade
  car-spec-adapter:
    repo: car-spec-adapter
  orphan-api:
    repo: orphan-api
  cce-gitops:
    repo: cce-gitops
`,
      "systems/cce/components/cpam-facade/component.yaml": `id: cpam-facade\nname: CPAM Facade\nkind: service\ndepth: module-boundary\ndoes: Facade over CPAM.\nhome: cpam-facade\n`,
      "systems/cce/components/cce-car-spec-adapter/component.yaml": `id: cce-car-spec-adapter\nname: Car Spec Adapter\nkind: service\ndepth: module-boundary\ndoes: Adapts car specs.\nhome: car-spec-adapter\n`,
      "systems/cce/components/orphan-api/component.yaml": `id: orphan-api\nname: Orphan API\nkind: service\ndepth: module-boundary\ndoes: Uncalled service with dynamic calls.\nhome: orphan-api\n`,
      "systems/cce/components/cce-gitops/component.yaml": `id: cce-gitops\nname: CCE GitOps\nkind: module\ndepth: module-boundary\ndoes: GitOps deployment manifests.\nhome: cce-gitops\n`,
      // Source repos
      "repos/cpam-facade/package.json": '{"name":"cpam-facade","dependencies":{"express":"4"}}',
      "repos/cpam-facade/index.js": 'import express from "express"; const app = express(); app.get("/cpam/v1/specs", (req, res) => res.json({}));',
      "repos/car-spec-adapter/package.json": '{"name":"car-spec-adapter","dependencies":{"express":"4"}}',
      "repos/car-spec-adapter/index.js": 'export async function load(baseUrl) { return fetch(baseUrl); }',
      "repos/orphan-api/package.json": '{"name":"orphan-api","dependencies":{"express":"4"}}',
      "repos/orphan-api/index.js": 'import express from "express";\nconst app = express();\napp.get("/orphan/health", (req, res) => res.json({}));\nexport async function call(targetUrl) {\n  return fetch(targetUrl);\n}\n',
      "repos/cce-gitops/azure/car-spec-adapter/base/config.yaml": `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: car-spec-adapter-config\ndata:\n  CPAM_API: http://cpam-facade/cpam\n`,
    });

    const { scanRepository } = await import("@groundwork/scanner");
    for (const repo of ["cpam-facade", "car-spec-adapter", "orphan-api", "cce-gitops"]) {
      await scanRepository(path.join(ws, "repos", repo), { outDir: path.join(ws, "evidence", repo) });
    }

    const { index, completeness, ledger } = evaluateWorkspace(ws);

    // 1. GitOps wiring resolves service:cce-car-spec-adapter -> service:cpam-facade as an observed edge
    const cpamCallers = index.callersOf("service:cpam-facade");
    expect(cpamCallers).toContainEqual(
      expect.objectContaining({
        from: "service:cce-car-spec-adapter",
        to: "service:cpam-facade",
        kind: "observed",
      }),
    );

    // 1b. Scanner-inferred observed edge surfaces on the Gaps page (both Depth Backlog finding and component completeness count)
    // and in the service's entity detail connections, without becoming a blocking error.
    const adapterCompleteness = completeness.components.find((c) => c.component_id === "service:cce-car-spec-adapter");
    expect(adapterCompleteness?.unpromoted_observed_edges).toBe(1);

    const observedFinding = ledger.entries.find(
      (e) => e.code === "observed_edge_unpromoted" && e.subject.component_id === "service:cce-car-spec-adapter",
    );
    expect(observedFinding).toMatchObject({
      axis: "depth",
      severity: "warning",
      blocking: false,
      tier: "advisory",
    });
    expect(observedFinding?.message).toContain("service:cpam-facade");

    const store = new SpaceStore(ws);
    try {
      store.sync();
      const detail = store.getMapEntityDetail("service:cce-car-spec-adapter");
      expect(detail?.connections).toContainEqual(
        expect.objectContaining({
          direction: "out",
          peer_id: "service:cpam-facade",
          peer_name: "CPAM Facade",
          kind: "observed",
        }),
      );
    } finally {
      store.close();
    }

    // 2. cpam-facade has no `no_observed_callers` gap now that its caller is observed
    expect(ledger.entries.some((e) => e.code === "no_observed_callers" && e.subject.component_id === "service:cpam-facade")).toBe(false);

    // 3. car-spec-adapter's `only_dynamic_api_calls` is cleared once GitOps resolves its target
    const adapterDyn = ledger.entries.find((e) => e.code === "only_dynamic_api_calls" && e.subject.repo_key === "car-spec-adapter");
    expect(adapterDyn).toBeUndefined();

    // 4. orphan-api (runtime route, 0 callers) gets a Tier 3 `no_observed_callers` anomaly warning
    const orphanNoCallers = ledger.entries.find((e) => e.code === "no_observed_callers" && e.subject.component_id === "service:orphan-api");
    expect(orphanNoCallers).toMatchObject({ blocking: false, severity: "warning", tier: "red_flag_clearance" });

    // 5. orphan-api (only dynamic calls, 0 resolved edges) gets a BLOCKING Tier 1 `only_dynamic_api_calls` scanner error
    const orphanDyn = ledger.entries.find((e) => e.code === "only_dynamic_api_calls" && e.subject.repo_key === "orphan-api");
    expect(orphanDyn).toMatchObject({ blocking: true, severity: "error", tier: "scanner_error" });
  });

  it("flags prefixed /execute stub handlers and non-ASP.NET Core routes missing contract schemas", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-stub-schema-"));
    tmpDirs.push(ws);
    writeFiles(ws, {
      "workspace.yaml": `schema_version: 1\nid: stub-schema-demo\nname: Stub Schema Demo\nrepos:\n  bank-api:\n    path: ./repos/bank-api\n`,
      "domains.yaml": `domains:\n  - id: domain:finance\n    name: Finance\n`,
      "systems/fin/system.yaml": `id: fin\nname: Finance\npurpose: Bank calculations\ndomain: domain:finance\nmapped: true\nhomes:\n  bank-api:\n    repo: bank-api\n`,
      "systems/fin/components/bank-api/component.yaml": `id: bank-api\nname: Bank API\nkind: service\ndepth: full\ndoes: Runs bank calculations.\nhome: bank-api\n`,
      "systems/fin/components/bank-api/contracts.yaml": `interfaces:\n  - id: interface:bank-api/http\n    kind: rest\n    known_from: implementation\n    entries:\n      - id: endpoint:bank-api/post-v1-calculations\n        method: POST\n        path: /v1/calculations/\n        summary: Creates a calculation.\n      - id: endpoint:bank-api/get-health\n        method: GET\n        path: /health\n        summary: Health probe.\n`,
      "systems/fin/components/bank-api/handlers/handlers.yaml": `handlers:\n  - id: handler:bank-api/post-v1-calculations\n    trigger: endpoint:bank-api/post-v1-calculations\n    summary: Creates a calculation.\n    steps:\n      - id: step:bank-api/post-v1-calculations/execute\n        does: Creates a calculation.\n  - id: handler:bank-api/get-health\n    trigger: endpoint:bank-api/get-health\n    summary: Returns 200 OK.\n    steps:\n      - id: return-200\n        return: 200\n        cites: ["bank-api:HealthController.java#L12"]\n`,
      "evidence/bank-api/repository.json": JSON.stringify({
        schema_version: 1,
        repo_name: "bank-api",
        commit: "abc1234",
        branch: "main",
        dirty: false,
        scanned_at: "2026-12-05T00:00:00.000Z",
        scanner_version: "0.7.0",
        package_roots: [{ path: ".", name: "bank-api", language: "java", manifest: "pom.xml", frameworks: [{ name: "spring-web", facet: "interfaces", support: "supported", source: "manifest" }], capabilities: { interfaces: "supported", stores: "unsupported", messages_published: "unsupported", messages_consumed: "unsupported", jobs: "unsupported", screens: "unsupported", outbound_calls: "unsupported" }, key_dependencies: [] }],
      }),
      "evidence/bank-api/inventory.json": JSON.stringify({
        schema_version: 1,
        repo_name: "bank-api",
        commit: "abc1234",
        scanned_at: "2026-12-05T00:00:00.000Z",
        summary: { total_surfaces: 1, by_kind: { route: 1 }, by_denominator: { declarative_spec: 0, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 1 } },
        surfaces: [
          {
            surface_id: "route:POST:/v1/calculations/",
            kind: "route",
            facet: "interfaces",
            package_root: ".",
            denominator: "source_heuristic",
            extractor: "spring-web",
            file: "src/main/java/PricingController.java",
            lines: [31, 31],
            details: { method: "POST", path: "/v1/calculations/", api_role: "implementation" },
          },
        ],
        cross_checks: [],
      }),
    });

    const { ledger } = evaluateWorkspace(ws);
    const emptyLogic = ledger.entries.filter((e) => e.code === "empty_handler_logic");
    expect(emptyLogic.map((e) => e.subject.entity_id)).toEqual(["handler:bank-api/post-v1-calculations"]);
    const missingSchema = ledger.entries.find((e) => e.code === "route_missing_contract_schema");
    expect(missingSchema).toMatchObject({
      tier: "scanner_error",
      severity: "error",
      subject: { repo_key: "bank-api" },
    });
  });

  it("flags stale mapped: false stubs shadowed by already-mapped components without false positives", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-shadow-stub-"));
    tmpDirs.push(ws);
    writeFiles(ws, {
      "workspace.yaml": `schema_version: 1\nid: shadow-demo\nname: Shadow Demo\nrepos: {}\n`,
      "domains.yaml": `domains:\n  - id: domain:commerce\n    name: Commerce\n`,
      "systems/commerce-core/system.yaml": `id: commerce-core\nname: Commerce Core\npurpose: Core commerce services\ndomain: domain:commerce\nmapped: true\n`,
      "systems/commerce-core/components/disco/component.yaml": `id: disco\nname: Disco\nkind: service\ndepth: module-boundary\ndoes: Manages discounts.\n`,
      "systems/commerce-core/components/product-catalog-api/component.yaml": `id: product-catalog-api\nname: Product Catalog API\nkind: service\ndepth: module-boundary\ndoes: Serves product catalog.\n`,
      "systems/commerce-core/components/cds-om-order-manager/component.yaml": `id: cds-om-order-manager\nname: Order Manager\nkind: service\ndepth: module-boundary\ndoes: Manages orders.\n`,
      "systems/commerce-core/components/order-fulfillment-resources/component.yaml": `id: order-fulfillment-resources\nname: Order Fulfillment Resources\nkind: module\ndepth: module-boundary\ndoes: Deployment manifests.\n`,
      // Stale stubs that should be flagged:
      "systems/disco/system.yaml": `id: disco\nname: Disco\npurpose: Stub\ndomain: domain:commerce\nmapped: false\n`,
      "systems/product-catalog/system.yaml": `id: product-catalog\nname: Product Catalog\npurpose: Stub\ndomain: domain:commerce\nmapped: false\n`,
      "systems/order-manager/system.yaml": `id: order-manager\nname: Order Manager\npurpose: Stub\ndomain: domain:commerce\nmapped: false\n`,
      // Distinct unmapped systems that should NOT be flagged:
      "systems/order-fulfillment/system.yaml": `id: order-fulfillment\nname: Order Fulfillment\npurpose: Upstream API\ndomain: domain:commerce\nmapped: false\n`,
      "systems/payments-gateway/system.yaml": `id: payments-gateway\nname: Payments Gateway\npurpose: Upstream API\ndomain: domain:commerce\nmapped: false\n`,
    });

    const { ledger } = evaluateWorkspace(ws);
    const shadowed = ledger.entries
      .filter((e) => e.code === "unmapped_system_shadows_mapped")
      .map((e) => e.subject.entity_id)
      .sort();
    expect(shadowed).toEqual([
      "system:disco",
      "system:order-manager",
      "system:product-catalog",
    ]);
  });
});

it("distinguishes a disconnected service, a scheduled worker and an unreadable or mixed scan", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-coverage-"));
  tmpDirs.push(ws);
  writeFiles(ws, {
    "workspace.yaml": "schema_version: 1\nid: coverage\nname: Coverage\nrepos:\n  api:\n    path: ./repo\n",
    "repo/package.json": '{"name":"api","scripts":{"start":"node index.js"},"dependencies":{"express":"4"}}',
    "repo/index.js": 'export const start = () => true;',
    "systems/test/system.yaml": "id: test\nname: Test\nmapped: true\nhomes:\n  api:\n    repo: api\n",
    "systems/test/components/svc/component.yaml": "id: svc\nname: Service\nkind: service\ncomplexity: standard\nhome: api\ndepth: full\n",
  });
  const dir = path.join(ws, "evidence/api");
  const { scanRepository } = await import("@groundwork/scanner");
  await scanRepository(path.join(ws, "repo"), { outDir: dir });
  expect(evaluateWorkspace(ws).ledger.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: "no_observed_api_connections", blocking: false }),
    expect.objectContaining({ code: "no_observed_inbound_api", layer: "warning", blocking: false }),
  ]));
  writeFiles(ws, { "systems/test/components/svc/contracts.yaml":
    "jobs:\n  - id: cleanup\n    schedule: daily\n" });
  expect(evaluateWorkspace(ws).ledger.entries.some(e => e.code === "no_observed_api_connections")).toBe(false);
  fs.writeFileSync(path.join(ws, "repo/index.js"), 'import express from "express"; const app = express(); app.get("/orders", list);');
  await scanRepository(path.join(ws, "repo"), { outDir: dir });
  const serving = evaluateWorkspace(ws).ledger;
  expect(serving.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: "no_observed_callers", layer: "warning" }),
    expect.objectContaining({ code: "missing_component_purpose", layer: "semantic" }),
    expect.objectContaining({ code: "unassessed_invariants", layer: "semantic", blocking: false }),
  ]));
  expect(serving.entries.some(e => e.code === "no_observed_api_connections")).toBe(false);
  expect(Object.values(serving.summary.by_layer).reduce((n, bucket) => n + bucket.total, 0)).toBe(serving.entries.length);
  writeFiles(ws, {
    "systems/test/components/svc/contracts.yaml":
      "interfaces:\n  - id: api\n    kind: rest\n    entries:\n      - id: list\n        method: GET\n        path: /orders\n",
    "systems/test/components/caller/component.yaml": "id: caller\nname: Client\nkind: app\n",
    "systems/test/components/caller/handlers.yaml":
      "handlers:\n  - id: fetch-orders\n    trigger: screen:caller/orders\n    steps:\n      - id: fetch\n        call: endpoint:svc/list\n",
  });
  expect(evaluateWorkspace(ws).ledger.entries.some(e => e.code === "no_observed_callers" && e.subject.component_id === "service:svc")).toBe(false);
  const structureFile = path.join(dir, "structure.json");
  const structure = JSON.parse(fs.readFileSync(structureFile, "utf8"));
  fs.writeFileSync(structureFile, JSON.stringify({ ...structure, commit: "mismatched" }));
  fs.writeFileSync(path.join(dir, "inventory.json"), "42");
  const { model, ledger } = evaluateWorkspace(ws);
  expect(model.evidence.api?.structure).toBeUndefined();
  expect(model.problems.map(p => p.code)).toEqual(expect.arrayContaining(["invalid_evidence_json", "mixed_scan_generation"]));
  expect(ledger.entries.filter(e => e.blocking).map(e => e.code)).toEqual(expect.arrayContaining(["missing_scan_inventory", "missing_scan_artifact"]));
  expect(ledger.entries.some(e => e.code === "no_observed_api_connections")).toBe(false);
});

describe("Dogfooding root-cause fixes (binding, screen widgets, non-prod filtering, diagnostics)", () => {
  it("clears outbound:dynamic:* unmodeled_connection once concrete outbound call steps are modeled on the component", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-dyn-bind-"));
    tmpDirs.push(ws);

    writeFiles(ws, {
      "workspace.yaml": `schema_version: 1\nid: dyn-demo\nname: Dyn Demo\nrepos:\n  shipping:\n    path: ./repos/shipping\n`,
      "domains.yaml": `domains:\n  - id: domain:core\n    name: Core\n`,
      "systems/core/system.yaml": `id: core\nname: Core\npurpose: Core\ndomain: domain:core\nmapped: true\nhomes:\n  shipping:\n    repo: shipping\n`,
      "systems/core/components/quote/component.yaml": `id: quote\nname: Quote\nkind: service\ndepth: contract-only\ndoes: Calculates quotes.\n`,
      "systems/core/components/quote/contracts.yaml": `interfaces:\n  - id: interface:quote/http\n    kind: rest\n    known_from: implementation\n    entries:\n      - id: endpoint:quote/get-quote\n        method: POST\n        path: /getquote\n`,
      "systems/core/components/shipping/component.yaml": `id: shipping\nname: Shipping\nkind: service\ndepth: full\ndoes: Ships orders.\nhome: shipping\n`,
      "systems/core/components/shipping/contracts.yaml": `interfaces:\n  - id: interface:shipping/http\n    kind: rest\n    known_from: implementation\n    entries:\n      - id: endpoint:shipping/get-quote\n        method: POST\n        path: /get-quote\n`,
      "evidence/shipping/repository.json": JSON.stringify({
        schema_version: 1,
        repo_name: "shipping",
        commit: "111aaaa",
        branch: "main",
        dirty: false,
        scanned_at: "2026-12-05T00:00:00.000Z",
        scanner_version: "0.6.1-gitops-wiring",
        package_roots: [{ path: ".", name: "shipping", language: "rust", manifest: "Cargo.toml", frameworks: [], capabilities: { interfaces: "supported", stores: "unsupported", messages_published: "unsupported", messages_consumed: "unsupported", jobs: "unsupported", screens: "unsupported", outbound_calls: "supported" }, key_dependencies: [] }],
      }),
      "evidence/shipping/inventory.json": JSON.stringify({
        schema_version: 1,
        repo_name: "shipping",
        commit: "111aaaa",
        scanned_at: "2026-12-05T00:00:00.000Z",
        summary: { total_surfaces: 1, by_kind: { outbound_call: 1 }, by_denominator: { declarative_spec: 0, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 1 } },
        surfaces: [
          {
            surface_id: "outbound:reqwest:src/quote.rs#L68",
            surface_key: "outbound:dynamic:rust-reqwest:src/quote.rs#L68",
            kind: "outbound_call",
            facet: "outbound_calls",
            package_root: ".",
            denominator: "source_heuristic",
            extractor: "rust-reqwest",
            file: "src/quote.rs",
            lines: [68, 68],
            details: { method: "POST", dynamic: true },
          },
        ],
        cross_checks: [],
      }),
    });

    // Before modeling a concrete call step, outbound:dynamic:* is still unaccounted
    const before = evaluateWorkspace(ws);
    expect(before.ledger.entries.some((e) => e.code === "unmodeled_connection" && e.subject.component_id === "service:shipping")).toBe(true);

    // After modeling a concrete call step in handlers.yaml, outbound:dynamic:* binds cleanly
    writeFiles(ws, {
      "systems/core/components/shipping/handlers.yaml": `handlers:\n  - id: handler:shipping/get-quote\n    trigger: endpoint:shipping/get-quote\n    summary: Calls quote service\n    steps:\n      - id: call-quote\n        call: endpoint:quote/get-quote\n`,
    });
    const after = evaluateWorkspace(ws);
    expect(after.ledger.entries.some((e) => e.code === "unmodeled_connection" && e.subject.component_id === "service:shipping")).toBe(false);
  });

  it("avoids false screen_without_api_or_nav for embedded auth/docs widgets and child nav blocks", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-screen-widgets-"));
    tmpDirs.push(ws);

    writeFiles(ws, {
      "workspace.yaml": `schema_version: 1\nid: widget-demo\nname: Widget Demo\nrepos:\n  web:\n    path: ./repos/web\n`,
      "domains.yaml": `domains:\n  - id: domain:core\n    name: Core\n`,
      "systems/core/system.yaml": `id: core\nname: Core\npurpose: Core\ndomain: domain:core\nmapped: true\nhomes:\n  web:\n    repo: web\n`,
      "systems/core/components/web/component.yaml": `id: web\nname: Web\nkind: app\nform: web\ndepth: module-boundary\ndoes: Web app.\nhome: web\n`,
      "evidence/web/repository.json": JSON.stringify({
        schema_version: 1,
        repo_name: "web",
        commit: "222bbbb",
        branch: "main",
        dirty: false,
        scanned_at: "2026-12-05T00:00:00.000Z",
        scanner_version: "0.6.1-gitops-wiring",
        package_roots: [{ path: ".", name: "web", language: "typescript", manifest: "package.json", frameworks: [], capabilities: { interfaces: "unsupported", stores: "unsupported", messages_published: "unsupported", messages_consumed: "unsupported", jobs: "unsupported", screens: "supported", outbound_calls: "supported" }, key_dependencies: [] }],
      }),
      "evidence/web/inventory.json": JSON.stringify({
        schema_version: 1,
        repo_name: "web",
        commit: "222bbbb",
        scanned_at: "2026-12-05T00:00:00.000Z",
        summary: { total_surfaces: 0, by_kind: {}, by_denominator: { declarative_spec: 0, source_heuristic: 0, infra_manifest: 0 }, by_package: {} },
        surfaces: [],
        cross_checks: [],
      }),
      "evidence/web/screens.json": JSON.stringify({
        schema_version: 1,
        repo_name: "web",
        commit: "222bbbb",
        scanned_at: "2026-12-05T00:00:00.000Z",
        screens: [
          {
            surface_id: "screen:/sign-in/{...sign-in}",
            route: "/sign-in/{...sign-in}",
            file: "app/(auth)/sign-in/[[...sign-in]]/page.tsx",
            package_root: ".",
            framework: "nextjs-app",
            rendering: "client",
            title: "Sign In",
            blocks: [{ kind: "component", label: "SignIn", component: "SignIn", line: 5 }],
            nav_links: [],
            api_calls: [],
            child_components: [{ name: "SignIn" }],
          },
          {
            surface_id: "screen:/docs/{...slug}",
            route: "/docs/{...slug}",
            file: "app/docs/[[...slug]]/page.tsx",
            package_root: ".",
            framework: "nextjs-app",
            rendering: "server",
            title: "Docs",
            blocks: [{ kind: "component", label: "DocsPage", component: "DocsPage", line: 10 }, { kind: "component", label: "MDX", component: "MDX", line: 12 }],
            nav_links: [],
            api_calls: [],
            child_components: [],
          },
          {
            surface_id: "screen:/blank",
            route: "/blank",
            file: "app/blank/page.tsx",
            package_root: ".",
            framework: "nextjs-app",
            rendering: "server",
            title: "Blank",
            blocks: [{ kind: "header", label: "Hello", component: "h1", line: 3 }],
            nav_links: [],
            api_calls: [],
            child_components: [],
          },
        ],
      }),
    });

    const { ledger } = evaluateWorkspace(ws);
    const screenGaps = ledger.entries.filter((e) => e.code === "screen_without_api_or_nav").map((e) => e.id);
    expect(screenGaps).toEqual(["gap:screen_without_api_or_nav:app:web:/blank"]);
  });

  it("filters non-production paths and suppresses false no_observed_inbound_api / only_dynamic_api_calls diagnostics", async () => {
    const { scanRepository } = await import("@groundwork/scanner");
    const { connectionDiagnostics } = await import("../../scanner/src/connection-diagnostics.js");

    // 1. Non-production paths (load-generator, testutils, examples, preview, generated OpenAPI SDK) emit no outbound_call or only_dynamic_api_calls
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-nonprod-scan-"));
    tmpDirs.push(repoDir);
    writeFiles(repoDir, {
      "package.json": JSON.stringify({ name: "demo-app", scripts: { start: "node src/index.js" } }),
      "src/index.js": 'export async function loadConfig() { return fetch("config.json"); }\n',
      "load-generator/locustfile.py": 'import requests\ndef run(u): requests.get(u)\n',
      "pkg/testutils/helper.go": 'package testutils\nimport "net/http"\nfunc ping(u string) { http.Get(u) }\n',
      "examples/demo.ts": 'export function demo(url: string) { return fetch(url); }\n',
      "preview/playground.tsx": 'export function play(url: string) { return fetch(url); }\n',
      "providers/core/client/api/list.py": 'import httpx\ndef call(u): return httpx.get(u)\n',
    });

    const scanRes = await scanRepository(repoDir);
    const nonProdOutbounds = scanRes.inventory.surfaces.filter(
      (s) => s.kind === "outbound_call" && /(?:load-generator|testutils|examples|preview|providers\/core\/client\/api)/.test(s.file),
    );
    expect(nonProdOutbounds).toEqual([]);
    const diagCodes = (scanRes.repository.diagnostics?.issues ?? []).map((i) => i.code);
    expect(diagCodes).not.toContain("only_dynamic_api_calls");

    // 2. UI client/host (Blazor screens > 0, MAUI, Expo) & background worker suppress no_observed_inbound_api
    const diagIssues = connectionDiagnostics(
      [
        {
          path: "src/WebApp",
          name: "WebApp",
          language: "csharp",
          manifest: "src/WebApp/WebApp.csproj",
          frameworks: [{ name: "aspnetcore", facet: "interfaces", support: "supported", source: "manifest" }],
          capabilities: { interfaces: "supported", stores: "unsupported", messages_published: "unsupported", messages_consumed: "unsupported", jobs: "unsupported", screens: "supported", outbound_calls: "supported" },
          key_dependencies: [],
        },
        {
          path: "src/PaymentProcessor",
          name: "PaymentProcessor",
          language: "csharp",
          manifest: "src/PaymentProcessor/PaymentProcessor.csproj",
          frameworks: [{ name: "aspnetcore", facet: "interfaces", support: "supported", source: "manifest" }],
          capabilities: { interfaces: "supported", stores: "unsupported", messages_published: "unsupported", messages_consumed: "supported", jobs: "unsupported", screens: "unsupported", outbound_calls: "unsupported" },
          key_dependencies: [],
        },
        {
          path: "src/MobileApp",
          name: "MobileApp",
          language: "typescript",
          manifest: "src/MobileApp/package.json",
          frameworks: [{ name: "express", facet: "interfaces", support: "supported", source: "manifest" }, { name: "expo", facet: "screens", support: "supported", source: "manifest" }],
          capabilities: { interfaces: "supported", stores: "unsupported", messages_published: "unsupported", messages_consumed: "unsupported", jobs: "unsupported", screens: "supported", outbound_calls: "supported" },
          key_dependencies: ["expo-router"],
        },
      ],
      [
        {
          surface_id: "screen:/",
          kind: "screen",
          facet: "screens",
          package_root: "src/WebApp",
          denominator: "source_heuristic",
          extractor: "blazor-razor",
          file: "src/WebApp/Components/Pages/Catalog.razor",
          details: { route: "/" },
        },
        {
          surface_id: "sub:orders",
          kind: "subscription",
          facet: "messages_consumed",
          package_root: "src/PaymentProcessor",
          denominator: "source_heuristic",
          extractor: "eventbus",
          file: "src/PaymentProcessor/Program.cs",
          details: { channel: "orders" },
        },
        {
          surface_id: "outbound:dynamic:1",
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: "src/MobileApp",
          denominator: "source_heuristic",
          extractor: "ts-fetch",
          file: "src/MobileApp/api.ts",
          details: { dynamic: true, path: "/v1/segments" },
        },
      ],
      [
        { package_root: "src/WebApp", name: "WebApp", language: "csharp", total_files: 12, source_files: 10, total_loc: 200, tier: "compact", tech_stack: [], entrypoints: [{ kind: "binary", name: "WebApp", path: "src/WebApp/Program.cs" }], modules: [] },
        { package_root: "src/PaymentProcessor", name: "PaymentProcessor", language: "csharp", total_files: 6, source_files: 5, total_loc: 100, tier: "compact", tech_stack: [], entrypoints: [{ kind: "binary", name: "PaymentProcessor", path: "src/PaymentProcessor/Program.cs" }], modules: [] },
        { package_root: "src/MobileApp", name: "MobileApp", language: "typescript", total_files: 10, source_files: 8, total_loc: 150, tier: "compact", tech_stack: [], entrypoints: [{ kind: "script", name: "start", path: "src/MobileApp/package.json" }], modules: [] },
      ],
    );
    expect(diagIssues).toEqual([]);
  });

  it("flags placeholder 2-step stub handlers, missing ASP.NET route schemas, and route-level empty call-graph logic", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-fault-detect-"));
    tmpDirs.push(ws);

    writeFiles(ws, {
      "workspace.yaml": `schema_version: 1\nid: fault-demo\nname: Fault Demo\nrepos:\n  pricing:\n    path: ./repos/pricing\n`,
      "domains.yaml": `domains:\n  - id: domain:core\n    name: Core\n`,
      "systems/core/system.yaml": `id: core\nname: Core\npurpose: Core\ndomain: domain:core\nmapped: true\nhomes:\n  pricing:\n    repo: pricing\n`,
      "systems/core/components/pricing/component.yaml": `id: pricing\nname: Pricing\nkind: service\ndepth: full\ndoes: Calculates prices.\nhome: pricing\n`,
      "systems/core/components/pricing/contracts.yaml": `interfaces:\n  - id: interface:pricing/http\n    kind: rest\n    known_from: implementation\n    entries:\n      - id: endpoint:pricing/calc\n        method: POST\n        path: /api/v1/calc\n`,
      "systems/core/components/pricing/handlers.yaml": `handlers:\n  - id: handler:pricing/calc\n    on: endpoint:pricing/calc\n    summary: Handles POST /api/v1/calc\n    steps:\n      - id: execute\n        say: Handles POST /api/v1/calc\n      - id: respond\n        say: Return HTTP 201 response\n        return: 201\n`,
      "evidence/pricing/repository.json": JSON.stringify({
        schema_version: 1,
        repo_name: "pricing",
        commit: "333cccc",
        branch: "main",
        dirty: false,
        scanned_at: "2026-12-05T00:00:00.000Z",
        scanner_version: "0.7.0",
        package_roots: [{ path: ".", name: "pricing", language: "csharp", manifest: "Pricing.csproj", frameworks: [{ name: "aspnetcore", facet: "interfaces", support: "supported", source: "manifest" }], capabilities: { interfaces: "supported", stores: "unsupported", messages_published: "unsupported", messages_consumed: "unsupported", jobs: "unsupported", screens: "unsupported", outbound_calls: "unsupported" }, key_dependencies: [] }],
      }),
      "evidence/pricing/inventory.json": JSON.stringify({
        schema_version: 1,
        repo_name: "pricing",
        commit: "333cccc",
        scanned_at: "2026-12-05T00:00:00.000Z",
        summary: { total_surfaces: 1, by_kind: { route: 1 }, by_denominator: { declarative_spec: 0, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 1 } },
        surfaces: [
          {
            surface_id: "route:POST:/api/v1/calc",
            kind: "route",
            facet: "interfaces",
            package_root: ".",
            denominator: "source_heuristic",
            extractor: "aspnetcore",
            file: "Controllers/CalcController.cs",
            lines: [10, 10],
            details: { method: "POST", path: "/api/v1/calc", api_role: "implementation" },
          },
        ],
        cross_checks: [],
      }),
      "evidence/pricing/call-graph.json": JSON.stringify({
        schema_version: 1,
        repo_name: "pricing",
        commit: "333cccc",
        scanned_at: "2026-12-05T00:00:00.000Z",
        symbols: [
          { id: "Controllers/CalcController.cs::CalcController.Calc", name: "Calc", kind: "method", parent_class: "CalcController", file: "Controllers/CalcController.cs", package_root: ".", lines: [10, 15], exported: true },
          { id: "Utils/Helper.cs::Helper.Run", name: "Run", kind: "method", parent_class: "Helper", file: "Utils/Helper.cs", package_root: ".", lines: [1, 5], exported: false },
        ],
        edges: [{ from_symbol: "Utils/Helper.cs::Helper.Run", to_name: "Foo", file: "Utils/Helper.cs", line: 3 }],
        wrappers: [],
        logic_by_symbol: { "Utils/Helper.cs::Helper.Run": [{ kind: "call", line: 3, target: "Foo" }] },
      }),
    });

    const { ledger } = evaluateWorkspace(ws);
    const blockingCodes = new Set(ledger.entries.filter((e) => e.blocking).map((e) => e.code));
    expect(blockingCodes.has("empty_handler_logic")).toBe(true);
    expect(blockingCodes.has("route_missing_contract_schema")).toBe(true);
    expect(blockingCodes.has("call_graph_empty_logic")).toBe(true);
  });

  it("supports attesting no_observed_outbound_api, no_observed_inbound_api, and no_observed_api_connections", async () => {
    const { scanRepository } = await import("@groundwork/scanner");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-attest-api-"));
    tmpDirs.push(ws);
    writeFiles(ws, {
      "workspace.yaml": "schema_version: 1\nid: attest-api\nname: Attest API\nrepos:\n  svc:\n    path: ./repo\n",
      "domains.yaml": "domains:\n  - id: domain:core\n    name: Core\n",
      "systems/core/system.yaml": "id: core\nname: Core\npurpose: Core\ndomain: domain:core\nmapped: true\nhomes:\n  svc:\n    repo: svc\n",
      "systems/core/components/svc/component.yaml": "id: svc\nname: Svc\nkind: service\ndepth: full\ndoes: Worker.\nhome: svc\ninvariants: []\n",
      "repo/package.json": '{"name":"svc","scripts":{"start":"node index.js"},"dependencies":{"express":"4.0.0","axios":"1.0.0"}}',
      "repo/index.js": 'export const run = () => true;\n',
    });
    await scanRepository(path.join(ws, "repo"), { outDir: path.join(ws, "evidence/svc") });
    const repoJsonPath = path.join(ws, "evidence/svc/repository.json");
    const repoJson = JSON.parse(fs.readFileSync(repoJsonPath, "utf8"));
    repoJson.diagnostics = repoJson.diagnostics ?? { issues: [] };
    repoJson.diagnostics.issues = [
      ...(repoJson.diagnostics.issues ?? []),
      { code: "no_observed_outbound_api", package_root: ".", file: "package.json", message: "No outbound API calls observed." },
    ];
    fs.writeFileSync(repoJsonPath, JSON.stringify(repoJson, null, 2));
    const beforeCodes = new Set(evaluateWorkspace(ws).ledger.entries.map((e) => e.code));
    expect(beforeCodes.has("no_observed_api_connections")).toBe(true);
    expect(beforeCodes.has("no_observed_inbound_api")).toBe(true);
    expect(beforeCodes.has("no_observed_outbound_api")).toBe(true);

    writeFiles(ws, {
      "systems/core/components/svc/component.yaml": `id: svc
name: Svc
kind: service
depth: full
does: Worker.
home: svc
invariants: []
red_flag_attestations:
  - code: no_observed_api_connections
    state: verified_exception
    checked: ["repo/index.js"]
    reason: Pure batch worker without HTTP APIs.
  - code: no_observed_inbound_api
    state: verified_exception
    checked: ["repo/index.js"]
    reason: Express is used only for static dev preview.
  - code: no_observed_outbound_api
    state: verified_exception
    checked: ["repo/index.js"]
    reason: Does not perform outbound REST calls.
`,
    });
    const afterCodes = new Set(evaluateWorkspace(ws).ledger.entries.map((e) => e.code));
    expect(afterCodes.has("no_observed_api_connections")).toBe(false);
    expect(afterCodes.has("no_observed_inbound_api")).toBe(false);
    expect(afterCodes.has("no_observed_outbound_api")).toBe(false);
  });

  it("logs dynamic_graphql_query as a non-blocking scanner warning and clears it once modeled or triaged", async () => {
    const { scanRepository } = await import("@groundwork/scanner");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "gw-dyn-gql-gap-"));
    tmpDirs.push(ws);
    writeFiles(ws, {
      "workspace.yaml": "schema_version: 1\nid: dyn-gql-gap\nname: Dyn GQL Gap\nrepos:\n  bff:\n    path: ./repo\n",
      "domains.yaml": "domains:\n  - id: domain:core\n    name: Core\n",
      "systems/core/system.yaml": "id: core\nname: Core\npurpose: Core\ndomain: domain:core\nmapped: true\nhomes:\n  bff:\n    repo: bff\n",
      "systems/core/components/bff/component.yaml": "id: bff\nname: BFF\nkind: service\ndepth: full\ndoes: Aggregates catalog data.\nhome: bff\ninvariants: []\n",
      "repo/package.json": JSON.stringify({
        name: "bff",
        scripts: { start: "node src/index.ts" },
        dependencies: { "gql-query-builder": "^3.9.0" },
      }),
      "repo/src/index.ts": `
        import * as gqlBuilder from "gql-query-builder";
        export function getCatalog(fields: string[]) {
          return gqlBuilder.query({ operation: "catalog", fields });
        }
      `,
    });

    await scanRepository(path.join(ws, "repo"), { outDir: path.join(ws, "evidence/bff") });

    const before = evaluateWorkspace(ws).ledger.entries.find((e) => e.code === "dynamic_graphql_query");
    expect(before).toBeDefined();
    expect(before).toMatchObject({
      code: "dynamic_graphql_query",
      axis: "scanner",
      severity: "warning",
      blocking: false,
      tier: "advisory",
    });

    // Triage clears the gap
    writeFiles(ws, {
      "systems/core/components/bff/component.yaml": `id: bff
name: BFF
kind: service
depth: full
does: Aggregates catalog data.
home: bff
invariants: []
triage:
  - surface: "outbound:dynamic-graphql:src/index.ts"
    disposition: not_applicable
    reason: Dynamic field projection verified against catalog subgraph.
`,
    });

    const after = evaluateWorkspace(ws).ledger.entries.find((e) => e.code === "dynamic_graphql_query");
    expect(after).toBeUndefined();
  });

  it("resolves interface->Impl, receiver-qualified Go handlers, inline Hono arrows, and consumer Process methods in findTriggerSymbol", async () => {
    const { buildCallGraphLookup, findTriggerSymbol } = await import("../src/call-graph-synthesis.js");
    const callGraph: any = {
      schema_version: 1,
      repo_name: "demo",
      commit: "abc",
      scanned_at: "2026-12-05T00:00:00.000Z",
      symbols: [
        { id: "v1/PricingController.java::PricingController.calculate", name: "calculate", parent_class: "PricingController", kind: "method", file: "v1/PricingController.java", package_root: ".", lines: [30, 34] },
        { id: "v1/impl/PricingControllerImpl.java::PricingControllerImpl.calculate", name: "calculate", parent_class: "PricingControllerImpl", kind: "method", file: "v1/impl/PricingControllerImpl.java", package_root: ".", lines: [20, 40] },
        { id: "v2/impl/PricingControllerImpl.java::PricingControllerImpl.calculate", name: "calculate", parent_class: "PricingControllerImpl", kind: "method", file: "v2/impl/PricingControllerImpl.java", package_root: ".", lines: [20, 40] },
        { id: "http/carts.go::handler.removeCartLine", name: "removeCartLine", parent_class: "handler", kind: "method", file: "http/carts.go", package_root: ".", lines: [10, 25] },
        { id: "routes/apps.ts::arrow#331", name: "<arrow>", kind: "arrow", file: "routes/apps.ts", package_root: ".", lines: [331, 350] },
        { id: "Consumers/TaxConsumer.cs::TaxConsumer.Process", name: "Process", parent_class: "TaxConsumer", kind: "method", file: "Consumers/TaxConsumer.cs", package_root: ".", lines: [15, 30] },
      ],
      edges: [
        { from_symbol: "v1/impl/PricingControllerImpl.java::PricingControllerImpl.calculate", to_symbol: "svc.calc", callee_raw: "svc.calc", line: 25 },
        { from_symbol: "v2/impl/PricingControllerImpl.java::PricingControllerImpl.calculate", to_symbol: "svc.calcV2", callee_raw: "svc.calcV2", line: 25 },
        { from_symbol: "Consumers/TaxConsumer.cs::TaxConsumer.Process", to_symbol: "notifier.Notify", callee_raw: "notifier.Notify", line: 20 },
      ],
      wrappers: [],
    };
    const lookup = buildCallGraphLookup(callGraph);

    expect(findTriggerSymbol(callGraph, "v1/PricingController.java", [31, 31], "calculate", lookup)?.id)
      .toBe("v1/impl/PricingControllerImpl.java::PricingControllerImpl.calculate");
    expect(findTriggerSymbol(callGraph, "http/router.go", [42, 42], "h.removeCartLine", lookup)?.id)
      .toBe("http/carts.go::handler.removeCartLine");
    expect(findTriggerSymbol(callGraph, "routes/apps.ts", [331, 331], "updateRoute", lookup)?.id)
      .toBe("routes/apps.ts::arrow#331");
    expect(findTriggerSymbol(callGraph, "Consumers/TaxConsumer.cs", [10, 10], "TaxConsumer", lookup)?.id)
      .toBe("Consumers/TaxConsumer.cs::TaxConsumer.Process");
  });
});
