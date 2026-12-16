import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  applyPlan,
  buildIndex,
  buildOrientBrief,
  checkPlanDrift,
  computeBaseLock,
  computeCompleteness,
  discoverWorkspaces,
  evaluateComponentHandlers,
  evaluateComponentOrientation,
  evaluatePlanGates,
  IncrementalFileCache,
  loadSpace,
  matchesTriagePattern,
  moveId,
  reconcilePlanAgainstSpace,
  resolveComponentEvidence,
  resolveSpaceDir,
  scaffoldComponentHandlers,
  syncSpaceFromEvidence,
} from "../src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

describe("packages/core", () => {
  it("discovers single-space and multi-project workspaces and resolves their projects", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gw-workspaces-"));
    vi.stubEnv("GROUNDWORK_WORKSPACES", "");
    try {
      const singleDir = path.join(root, "examples", "single");
      const multiDir = path.join(root, "workspaces", "multi");
      const projectDir = path.join(multiDir, "projects", "first");
      fs.mkdirSync(singleDir, { recursive: true });
      fs.mkdirSync(projectDir, { recursive: true });
      fs.writeFileSync(path.join(singleDir, "workspace.yaml"), "schema_version: 1\nid: workspace:single\nname: Single\n");
      fs.writeFileSync(path.join(multiDir, "workspace.yaml"), "schema_version: 1\nid: workspace:multi\nname: Multi\nprojects: [project:first, project:second]\n");
      fs.writeFileSync(path.join(projectDir, "project.yaml"), "schema_version: 1\n");

      const workspaces = discoverWorkspaces(root, new IncrementalFileCache());
      const single = workspaces.find((w) => w.id === "workspace:single")!;
      const multi = workspaces.find((w) => w.id === "workspace:multi")!;
      expect(single.mode).toBe("single-space");
      expect(resolveSpaceDir(single)).toBe(singleDir);
      expect(multi.mode).toBe("multi-project");
      expect(multi.projects).toEqual(["project:first", "project:second"]);
      expect(resolveSpaceDir(multi, "project:first")).toBe(projectDir);
      expect(() => resolveSpaceDir(multi)).toThrow("pass --project");
      expect(() => resolveSpaceDir(multi, "project:second")).toThrow("not found");
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("loads acme-org cleanly, derives edges & explicit gaps, and applies surgical plan ops copy-on-write", () => {
    const acmeDir = path.join(REPO_ROOT, "packages/core/test/fixtures/acme-org");
    const cache = new IncrementalFileCache();
    const space = loadSpace(acmeDir, cache);
    expect(space.problems).toEqual([]);

    const idx = buildIndex(space);
    expect(idx.get("service:orders-api")).toBeDefined();
    expect(idx.get("endpoint:orders-api/create-order")).toBeDefined();
    expect(idx.get("procedure:orders-api/validate-cart")).toBeDefined();
    expect(idx.get("endpoint:stripe/create-payment-intent")).toBeDefined();
    expect(idx.get("endpoint:inventory/reserve-stock")).toBeDefined();

    // Derived edges include call to stub system:inventory, external:stripe, write to store:orders-db, publish to topic:order-events
    const ordersCalls = idx.callsOf("service:orders-api");
    expect(ordersCalls.some((e) => e.to === "system:inventory" && e.kind === "call")).toBe(true);
    expect(ordersCalls.some((e) => e.to === "external:stripe" && e.kind === "call")).toBe(true);
    expect(ordersCalls.some((e) => e.to === "store:orders-db" && e.kind === "write")).toBe(true);
    expect(ordersCalls.some((e) => e.to === "topic:order-events" && e.kind === "publish")).toBe(true);

    // Explicit gaps: unmapped system:inventory and unowned store:legacy-analytics-db
    expect(idx.gaps.some((g) => g.kind === "unmapped_system" && g.entity_id === "system:inventory")).toBe(true);
    expect(idx.gaps.some((g) => g.kind === "unowned_resource" && g.entity_id === "store:legacy-analytics-db")).toBe(true);

    // Surgical plan apply (copy-on-write: untouched system:inventory keeps exact object reference!)
    const applied = applyPlan(space, "plan:stock-reservation");
    expect(applied.errors).toEqual([]);
    expect(applied.diff).toHaveLength(3);
    expect(applied.diff.some((d) => d.entity_id === "handler:orders-api/create-order#save-hold-expiry")).toBe(true);

    const beforeInv = applied.before.systems.find((s) => s.id === "system:inventory");
    const afterInv = applied.after.systems.find((s) => s.id === "system:inventory");
    expect(afterInv).toBe(beforeInv); // Copy-on-write proven!

    // Incremental cache hit on second load
    const missesBefore = cache.misses;
    loadSpace(acmeDir, cache);
    expect(cache.misses).toBe(missesBefore);
    expect(cache.hits).toBeGreaterThan(0);
  });

  it("evaluates all 6 maturity gates, 3-tier drift lock, reconciliation, and triage globs", () => {
    const space = loadSpace(path.join(REPO_ROOT, "packages/core/test/fixtures/acme-org"));
    const plan = space.plans.find((p) => p.id === "plan:stock-reservation")!;

    // Passes --gate ready cleanly
    const gateReport = evaluatePlanGates(space, plan, "ready");
    expect(gateReport.passed).toBe(true);
    expect(gateReport.violations).toEqual([]);

    // Fails --gate ready if signoffs are stripped
    const unsignedPlan = { ...plan, manifest: { ...plan.manifest, signoffs: undefined } };
    const unsignedReport = evaluatePlanGates(space, unsignedPlan, "ready");
    expect(unsignedReport.passed).toBe(false);
    expect(unsignedReport.violations.some((v) => v.gate === "human_signoff")).toBe(true);

    // Base lock & 3-tier drift check
    const applied = applyPlan(space, plan.id);
    const lock = computeBaseLock(plan, applied.before);
    expect(Object.keys(lock.targets)).toContain("handler:orders-api/create-order#has-stock");
    expect(Object.keys(lock.relies_on)).toContain("endpoint:inventory/reserve-stock");

    const cleanDrift = checkPlanDrift({ ...plan, base_lock: lock }, applied.before);
    expect(cleanDrift.status).toBe("clean_apply");

    // Mutate a locked hash -> semantic_drift
    const driftedLock = {
      ...lock,
      relies_on: { "endpoint:inventory/reserve-stock": "sha256:0000000000000000" },
    };
    const semDrift = checkPlanDrift({ ...plan, base_lock: driftedLock }, applied.before);
    expect(semDrift.status).toBe("semantic_drift");

    // Reconciliation before code is scanned -> not_found (all planned fields & steps are absent)
    const recon = reconcilePlanAgainstSpace(space, plan);
    expect(recon.changes[0]?.status).toBe("not_found");

    // Pattern-rule triage matching
    expect(matchesTriagePattern("route:GET:/healthz", "route:GET:/health*")).toBe(true);
    expect(matchesTriagePattern("route:POST:/actuator/env/refresh", "route:*:/actuator/**")).toBe(true);
    expect(matchesTriagePattern("route:POST:/v1/orders", "route:GET:/health*")).toBe(false);

    // Completeness report
    const comp = computeCompleteness(space);
    expect(comp.unclaimed_repos).toEqual([]);
    expect(comp.summary.stub_systems).toBe(1);
  });

  it("atomically rewrites IDs across YAML and HTML prototypes with moveId", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-move-id-"));
    try {
      fs.cpSync(path.join(REPO_ROOT, "packages/core/test/fixtures/acme-org"), tmp, { recursive: true });
      const dry = moveId(tmp, "endpoint:orders-api/create-order", "endpoint:orders-api/submit-order", { dryRun: true });
      expect(dry.total_replacements).toBeGreaterThanOrEqual(3);
      expect(dry.files_changed.some((f) => f.file.endsWith("checkout-summary.html"))).toBe(true);

      const live = moveId(tmp, "endpoint:orders-api/create-order", "endpoint:orders-api/submit-order");
      expect(live.total_replacements).toBe(dry.total_replacements);
      const html = fs.readFileSync(
        path.join(tmp, "plans/stock-reservation/design/prototypes/checkout-summary.html"),
        "utf8",
      );
      expect(html).toContain('data-gw-endpoint="endpoint:orders-api/submit-order"');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("resolves evidence, evaluates orientation.yaml, and builds orient briefs for both submodules and monorepo crates", () => {
    const personalWs = discoverWorkspaces(REPO_ROOT).find((w) => w.id === "workspace:personal");
    if (!personalWs) return; // Private local workspace not mounted in this environment

    // 1. Nested submodule service (wordloop-core)
    const wlSpace = loadSpace(resolveSpaceDir(personalWs, "project:wordloop-platform"));
    const wlIndex = buildIndex(wlSpace);
    const coreSys = wlSpace.systems.find((s) => s.components.some((c) => c.id === "service:wordloop-core"))!;
    const coreComp = coreSys.components.find((c) => c.id === "service:wordloop-core")!;

    const coreEvidence = resolveComponentEvidence(wlSpace, coreSys, coreComp);
    expect(coreEvidence.web_url).toBe("https://github.com/ryannel/wordloop-core");
    expect(coreEvidence.package_structure?.entrypoints.some((e) => e.path === "cmd/api/main.go")).toBe(true);
    expect(coreEvidence.surfaces.length).toBeGreaterThan(50);

    const coreCheck = evaluateComponentOrientation(wlSpace, coreSys, coreComp);
    expect(coreCheck.has_orientation).toBe(true);
    expect(coreCheck.broken_paths).toEqual([]);
    expect(coreCheck.coverage_pct).toBeGreaterThanOrEqual(80);

    const coreBrief = buildOrientBrief(wlSpace, wlIndex, "service:wordloop-core");
    expect(coreBrief?.component_id).toBe("service:wordloop-core");
    expect(coreBrief?.modules.length).toBeGreaterThan(0);

    // 2. Monorepo Rust crate (thrum-render)
    const thrumSpace = loadSpace(resolveSpaceDir(personalWs, "project:thrum"));
    const thrumIndex = buildIndex(thrumSpace);
    const renderSys = thrumSpace.systems.find((s) => s.components.some((c) => c.id === "module:thrum-render"))!;
    const renderComp = renderSys.components.find((c) => c.id === "module:thrum-render")!;

    const renderEvidence = resolveComponentEvidence(thrumSpace, renderSys, renderComp);
    expect(renderEvidence.web_url).toBe("https://github.com/ryannel/Thrum");
    expect(renderEvidence.repo_subpath).toBe("crates/thrum-render");
    expect(renderEvidence.workspace_harnesses.length).toBeGreaterThan(0);

    const renderCheck = evaluateComponentOrientation(thrumSpace, renderSys, renderComp);
    expect(renderCheck.has_orientation).toBe(true);
    expect(renderCheck.broken_paths).toEqual([]);
    expect(renderCheck.coverage_pct).toBeGreaterThanOrEqual(80);
    expect(renderCheck.mechanical_does).toBe(false);

    const renderBrief = buildOrientBrief(thrumSpace, thrumIndex, "module:thrum-render");
    expect(renderBrief?.workspace_harnesses.length).toBeGreaterThan(0);
  });

  it("errors on unmodeled outbound calls instead of emitting observed edges, and clears via call step or non-deferred triage", () => {
    const baseSpace = loadSpace(path.join(REPO_ROOT, "packages/core/test/fixtures/acme-org"));
    const ordersSys = baseSpace.systems.find((s) => s.id === "system:orders")!;
    const ordersComp = ordersSys.components.find((c) => c.id === "service:orders-api")!;
    const makeSpace = (opts: { modelCall?: boolean; triageDisposition?: "dead_code" | "deferred" }) => {
      const targetComp = {
        ...ordersComp,
        id: "service:billing-api",
        slug: "billing-api",
        component: { ...ordersComp.component, id: "service:billing-api", name: "Billing API", home: "billing", depth: "contract-only" as const },
        contracts: {
          interfaces: [
            {
              kind: "rest" as const,
              id: "billing-rest",
              known_from: "implementation" as const,
              base_path: "/v1",
              entries: [{ id: "endpoint:billing-api/charge", method: "POST", path: "/charge", summary: "Charge" }],
            },
          ],
        },
        handlers: { handlers: [] },
      };
      const callerComp = {
        ...ordersComp,
        component: {
          ...ordersComp.component,
          home: "orders",
          depth: "contract-only" as const,
          triage: opts.triageDisposition
            ? [{ surface: "outbound:POST:/v1/charge", disposition: opts.triageDisposition, reason: "Approved test exemption" }]
            : [],
        },
        handlers: {
          handlers: opts.modelCall
            ? [
                {
                  id: "handler:orders-api/bill",
                  on: "endpoint:orders-api/create-order",
                  summary: "Bill customer on order creation",
                  steps: [{ id: "charge-step", call: "endpoint:billing-api/charge" }],
                },
              ]
            : [],
        },
      };
      return {
        ...baseSpace,
        systems: [
          {
            ...ordersSys,
            system: {
              ...ordersSys.system,
              homes: {
                orders: { repo: "orders-repo", path: "." },
                billing: { repo: "billing-repo", path: "." },
              },
            },
            components: [callerComp, targetComp],
          },
        ],
        evidence: {
          "orders-repo": {
            repo_key: "orders-repo",
            repository: {
              schema_version: 1 as const,
              repo_name: "orders-repo",
              commit: "abc",
              branch: "main",
              dirty: false,
              scanned_at: "2026-01-01T00:00:00Z",
              scanner_version: "test",
              package_roots: [{
                path: ".",
                name: "orders",
                language: "typescript" as const,
                manifest: "package.json",
                frameworks: [],
                capabilities: {
                  interfaces: "supported" as const,
                  stores: "supported" as const,
                  messages_published: "supported" as const,
                  messages_consumed: "supported" as const,
                  jobs: "supported" as const,
                  screens: "supported" as const,
                  outbound_calls: "supported" as const,
                },
                key_dependencies: [],
              }],
            },
            inventory: {
              schema_version: 1 as const,
              repo_name: "orders-repo",
              scanned_at: "2026-01-01T00:00:00Z",
              commit: "abc",
              surfaces: [
                {
                  surface_id: "outbound:POST:/v1/charge@src/client.ts#L10",
                  kind: "outbound_call" as const,
                  facet: "outbound_calls" as const,
                  package_root: ".",
                  denominator: "source_heuristic" as const,
                  extractor: "test",
                  file: "src/client.ts",
                  lines: [10, 10] as const,
                  details: { method: "POST", path: "/v1/charge" },
                },
              ],
              cross_checks: [],
              summary: { total_surfaces: 1, by_kind: { outbound_call: 1 }, by_denominator: { declarative_spec: 0, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 1 } },
            },
          },
        },
      };
    };

    // 1. Unmodeled: emits error, no observed edge
    const unmodeledIdx = buildIndex(makeSpace({}));
    expect(unmodeledIdx.edges.filter((e) => e.from === "service:orders-api" && e.to === "service:billing-api")).toHaveLength(0);
    expect(unmodeledIdx.problems.some((p) => p.severity === "error" && p.code === "unmodeled_connection")).toBe(true);

    // 2. Modeled via handlers.yaml call step: 0 errors, 1 call edge, bound in completeness
    const modeledSpace = makeSpace({ modelCall: true });
    const modeledIdx = buildIndex(modeledSpace);
    expect(modeledIdx.problems.filter((p) => p.severity === "error")).toEqual([]);
    expect(modeledIdx.edges.some((e) => e.kind === "call" && e.to === "service:billing-api")).toBe(true);
    const modeledComp = computeCompleteness(modeledSpace).components.find((c) => c.component_id === "service:orders-api")!;
    const outboundFacet = modeledComp.facets.find((f) => f.facet === "outbound_calls")!;
    expect(outboundFacet.bound).toBe(1);
    expect(outboundFacet.unaccounted).toEqual([]);

    // 3. Deferred triage still errors; non-deferred triage exempts
    expect(buildIndex(makeSpace({ triageDisposition: "deferred" })).problems.filter((p) => p.severity === "error")).toHaveLength(1);
    expect(buildIndex(makeSpace({ triageDisposition: "dead_code" })).problems.filter((p) => p.severity === "error")).toEqual([]);
  });

  it("enforces scanned trigger closure (unmodeled_trigger), screen missing_handler, WS dedupe, and promotes via scaffold --write", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-trigger-closure-"));
    const compDir = path.join(tmpDir, "systems/core/components/api");
    fs.mkdirSync(path.join(compDir, "handlers"), { recursive: true });

    // Write minimal workspace on disk so we can test scaffold --write + reload end-to-end
    fs.writeFileSync(
      path.join(tmpDir, "workspace.yaml"),
      `schema_version: 1\nid: workspace:test-triggers\nname: Test Triggers\nrepos:\n  app: { path: "." }\n`,
    );
    fs.mkdirSync(path.join(tmpDir, "systems/core"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "systems/core/system.yaml"),
      `id: core\nname: Core\npurpose: Test\nmapped: true\nhomes:\n  main: { repo: app }\n`,
    );
    fs.writeFileSync(
      path.join(compDir, "component.yaml"),
      `id: api\nname: API\nkind: service\nhome: main\ndepth: full\ndoes: Test API\n`,
    );
    fs.writeFileSync(
      path.join(compDir, "contracts.yaml"),
      `interfaces:
  - id: rest-v1
    kind: rest
    known_from: declared-spec
    entries:
      - id: list-items
        method: GET
        path: /items
  - id: ws
    kind: websocket
    known_from: implementation
    entries:
      - id: ws-hub
        method: ANY
        path: /ws
`,
    );
    fs.writeFileSync(
      path.join(compDir, "screens.yaml"),
      `screens:
  - id: dashboard
    name: Dashboard
    kind: page
    route: /dashboard
    surface: screen:/dashboard
`,
    );
    fs.writeFileSync(
      path.join(compDir, "handlers.yaml"),
      `handlers:
  - id: list-items
    on: endpoint:api/list-items
    summary: Lists items
    steps:
      - { id: ret, say: Return 200, return: 200 }
  - id: ws-hub
    on: endpoint:api/ws-hub
    summary: Handles WS connections
    steps:
      - { id: exec, say: Handle frames }
`,
    );

    // Evidence with:
    // - 1 declared route (GET /items)
    // - 1 undeclared route present in both OpenAPI + source heuristic (GET /me)
    // - 3 WS surfaces for already-modeled /ws (ws:/ws, ws:ws, heuristic ws:src/ws.go#L12) -> must NOT error!
    // - 1 outbound client OpenAPI spec under provider/ -> must be ignored!
    // - 1 undeclared screen (screen:/settings)
    const evDir = path.join(tmpDir, "evidence/app");
    fs.mkdirSync(evDir, { recursive: true });
    fs.writeFileSync(
      path.join(evDir, "repository.json"),
      JSON.stringify({
        schema_version: 1,
        repo_key: "app",
        root: ".",
        commit: "abc123",
        scanned_at: "2026-01-01T00:00:00Z",
        package_roots: [{ path: ".", name: "api", language: "go", frameworks: [] }],
        submodules: [],
      }),
    );
    fs.writeFileSync(
      path.join(evDir, "inventory.json"),
      JSON.stringify({
        schema_version: 1,
        repo_key: "app",
        scanned_at: "2026-01-01T00:00:00Z",
        surfaces: [
          {
            surface_id: "route:GET:/items",
            kind: "route",
            facet: "interfaces",
            denominator: "declarative_spec",
            extractor: "openapi",
            package_root: ".",
            file: "openapi.json",
            details: { method: "GET", path: "/items" },
          },
          {
            surface_id: "route:GET:/me",
            kind: "route",
            facet: "interfaces",
            denominator: "declarative_spec",
            extractor: "openapi",
            package_root: ".",
            file: "openapi.json",
            details: { method: "GET", path: "/me", summary: "Current user profile" },
          },
          {
            surface_id: "route:GET:/me",
            kind: "route",
            facet: "interfaces",
            denominator: "source_heuristic",
            extractor: "go-router",
            package_root: ".",
            file: "src/user.go",
            lines: [42, 42],
            symbol: "getMe",
            details: { method: "GET", path: "/me" },
          },
          {
            surface_id: "ws:/ws",
            kind: "ws_channel",
            facet: "interfaces",
            denominator: "declarative_spec",
            extractor: "asyncapi",
            package_root: ".",
            file: "asyncapi.yaml",
          },
          {
            surface_id: "ws:ws",
            kind: "ws_channel",
            facet: "interfaces",
            denominator: "declarative_spec",
            extractor: "asyncapi",
            package_root: ".",
            file: "asyncapi-v1.yaml",
          },
          {
            surface_id: "ws:src/ws.go#L12",
            kind: "ws_channel",
            facet: "interfaces",
            denominator: "source_heuristic",
            extractor: "go-ws",
            package_root: ".",
            file: "src/ws.go",
            lines: [12, 12],
          },
          {
            surface_id: "route:POST:/internal/ml",
            kind: "route",
            facet: "interfaces",
            denominator: "declarative_spec",
            extractor: "openapi",
            package_root: ".",
            file: "internal/provider/ml/openapi.json",
            details: { method: "POST", path: "/internal/ml" },
          },
          {
            surface_id: "screen:/settings",
            kind: "screen",
            facet: "screens",
            denominator: "source_heuristic",
            extractor: "nextjs",
            package_root: ".",
            file: "app/settings/page.tsx",
            lines: [1, 1],
            details: { route: "/settings" },
          },
        ],
        cross_checks: [],
        summary: { total_surfaces: 8, by_kind: {}, by_facet: {} },
      }),
    );

    const before = loadSpace(tmpDir);
    const beforeIdx = buildIndex(before);
    const errors = beforeIdx.problems.filter((p) => p.severity === "error");

    // Expect: 1 missing_handler (screen:api/dashboard) + 2 unmodeled_trigger (GET /me deduped once + screen:/settings)
    // Must NOT flag ws:/ws, ws:ws, ws:src/ws.go#L12, or internal/provider/ml/openapi.json
    expect(errors.filter((e) => e.code === "missing_handler").map((e) => e.entity_id)).toEqual(["screen:api/dashboard"]);
    expect(errors.filter((e) => e.code === "unmodeled_trigger")).toHaveLength(2);

    const checkBefore = evaluateComponentHandlers(before, before.systems[0]!, before.systems[0]!.components[0]!);
    expect(checkBefore.handled_triggers).toBe(2);
    expect(checkBefore.total_triggers).toBe(5);
    expect(checkBefore.missing_triggers).toBe(3);
    expect(checkBefore.coverage_pct).toBe(40);

    // Completeness ignores provider/ml/openapi.json and binds /ws
    const compBefore = computeCompleteness(before).components[0]!;
    const ifaceFacet = compBefore.facets.find((f) => f.facet === "interfaces")!;
    expect(ifaceFacet.found).toBe(3); // GET /items, GET /me, ws:/ws
    expect(ifaceFacet.bound).toBe(2); // GET /items, ws:/ws
    expect(ifaceFacet.unaccounted).toEqual(["route:GET:/me"]);

    // Now run deterministic scaffold --write -> promotes GET /me & /settings, and refuses to write empty stub handlers without a call-graph!
    const scaffolded = scaffoldComponentHandlers(before, "service:api", { write: true })!;
    expect(scaffolded.promoted_contracts).toBe(1);
    expect(scaffolded.promoted_screens).toBe(1);
    expect(scaffolded.created_count).toBe(0);
    expect(scaffolded.skipped_untraced).toHaveLength(3);
    expect(scaffolded.skipped_untraced.every((s) => s.reason === "no_call_graph")).toBe(true);

    // Reload and verify unmodeled_trigger is cleared while missing_handler errors remain explicit (no silent stubs)
    const after = loadSpace(tmpDir);
    const afterIdx = buildIndex(after);
    const afterErrors = afterIdx.problems.filter((p) => p.severity === "error");
    expect(afterErrors.every((p) => p.code === "missing_handler")).toBe(true);
    expect(afterErrors).toHaveLength(3);
    const checkAfter = evaluateComponentHandlers(after, after.systems[0]!, after.systems[0]!.components[0]!);
    expect(checkAfter.handled_triggers).toBe(2);
    expect(checkAfter.total_triggers).toBe(5);
    expect(checkAfter.missing_triggers).toBe(3);
    expect(checkAfter.coverage_pct).toBe(40);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces full 7-facet closure (stores, topics, subscription refs, external HTTP & WS outbound calls) and clears deterministic gaps via syncSpaceFromEvidence", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-7facet-"));
    const compDir = path.join(tmpDir, "systems/core/components/orders");
    fs.mkdirSync(compDir, { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, "workspace.yaml"),
      `schema_version: 1\nid: workspace:test-7facet\nname: Test 7-Facet\nrepos:\n  orders: { path: "." }\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, "systems/core/system.yaml"),
      `id: core\nname: Core\npurpose: Orders\nmapped: true\nhomes:\n  main: { repo: orders }\n`,
    );
    fs.writeFileSync(
      path.join(compDir, "component.yaml"),
      `id: orders\nname: Orders Service\nkind: service\nhome: main\ndepth: full\ndoes: Manages orders\n`,
    );

    const evDir = path.join(tmpDir, "evidence/orders");
    fs.mkdirSync(evDir, { recursive: true });
    fs.writeFileSync(
      path.join(evDir, "repository.json"),
      JSON.stringify({
        schema_version: 1,
        repo_key: "orders",
        root: ".",
        commit: "abc123",
        scanned_at: "2026-01-01T00:00:00Z",
        package_roots: [{ path: ".", name: "orders", language: "go", frameworks: [] }],
        submodules: [],
      }),
    );
    fs.writeFileSync(
      path.join(evDir, "inventory.json"),
      JSON.stringify({
        schema_version: 1,
        repo_key: "orders",
        scanned_at: "2026-01-01T00:00:00Z",
        surfaces: [
          {
            surface_id: "route:POST:/orders",
            kind: "route",
            facet: "interfaces",
            denominator: "source_heuristic",
            extractor: "go-router",
            package_root: ".",
            file: "src/router.go",
            details: { method: "POST", path: "/orders" },
          },
          {
            surface_id: "table:orders",
            kind: "table",
            facet: "stores",
            denominator: "declarative_spec",
            extractor: "sql-ddl",
            package_root: ".",
            file: "db/schema.sql",
            details: {
              table: "orders",
              column_defs: [{ name: "id", type: "UUID", required: true, primary_key: true }],
            },
          },
          {
            surface_id: "topic:orders.created.v1",
            kind: "topic",
            facet: "messages_published",
            denominator: "source_heuristic",
            extractor: "go-pubsub",
            package_root: ".",
            file: "src/events.go",
            details: { channel: "orders.created.v1" },
          },
          {
            surface_id: "subscription:orders.created.v1",
            kind: "subscription",
            facet: "messages_consumed",
            denominator: "source_heuristic",
            extractor: "go-pubsub",
            package_root: ".",
            file: "src/events.go",
            details: { channel: "orders.created.v1" },
          },
          {
            surface_id: "outbound:POST:/v1/metrics@src/otel.go#L12",
            kind: "outbound_call",
            facet: "outbound_calls",
            denominator: "source_heuristic",
            extractor: "go-http",
            package_root: ".",
            file: "src/otel.go",
            lines: [12, 12],
            details: { method: "POST", path: "/v1/metrics" },
          },
          {
            surface_id: "outbound:ws:src/live.go#L20",
            kind: "outbound_call",
            facet: "outbound_calls",
            denominator: "source_heuristic",
            extractor: "go-ws",
            package_root: ".",
            file: "src/live.go",
            lines: [20, 20],
            details: {},
          },
        ],
        cross_checks: [],
        summary: { total_surfaces: 6, by_kind: {}, by_facet: {} },
      }),
    );

    // 1. Before sync: every single facet fires a hard error!
    const before = loadSpace(tmpDir);
    const beforeErrors = buildIndex(before).problems.filter((p) => p.severity === "error");
    const beforeCodes = new Set(beforeErrors.map((e) => e.code));
    expect(beforeCodes.has("unmodeled_trigger")).toBe(true);
    expect(beforeCodes.has("unmodeled_store_table")).toBe(true);
    expect(beforeCodes.has("unmodeled_topic_message")).toBe(true);
    expect(beforeCodes.has("unmodeled_connection")).toBe(true);
    expect(beforeErrors.filter((e) => e.code === "unmodeled_connection")).toHaveLength(2); // external HTTP + WS

    // 2. Deterministic sync clears tables, topics, triggers, and subscription links without writing fake stub handlers!
    const syncRes = syncSpaceFromEvidence(before, { write: true });
    expect(syncRes).toHaveLength(1);
    expect(syncRes[0]!.tables_added).toEqual(["orders"]);
    expect(syncRes[0]!.topic_messages_added).toEqual(["orders-created-v1"]);
    expect(syncRes[0]!.promoted_contracts).toBe(2); // route + subscription
    expect(syncRes[0]!.subscriptions_linked).toBe(1);
    expect(syncRes[0]!.handlers_created).toBe(0);
    expect(syncRes[0]!.handlers_skipped_untraced).toHaveLength(2);

    // 3. After deterministic sync: the 2 outbound_call connections AND 2 missing_handler errors remain explicit!
    const mid = loadSpace(tmpDir);
    const midErrors = buildIndex(mid).problems.filter((p) => p.severity === "error");
    expect(midErrors.map((e) => e.code).sort()).toEqual([
      "missing_handler",
      "missing_handler",
      "unmodeled_connection",
      "unmodeled_connection",
    ]);

    // 4. Wire the external OTLP API + real traced handlers & triage the WS client -> 0 errors!
    fs.mkdirSync(path.join(tmpDir, "externals/otel"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "externals/otel/external.yaml"),
      `id: otel\nname: OTLP\nsummary: Telemetry collector\n`,
    );
    fs.writeFileSync(
      path.join(tmpDir, "externals/otel/contracts.yaml"),
      `interfaces:\n  - id: otlp\n    kind: rest\n    known_from: vendor-doc\n    entries:\n      - { id: ingest-metrics, method: POST, path: /v1/metrics }\n`,
    );
    fs.mkdirSync(path.join(compDir, "handlers"), { recursive: true });
    fs.writeFileSync(
      path.join(compDir, "handlers/orders.yaml"),
      `handlers:\n  - id: post-orders\n    on: endpoint:orders/post-orders\n    summary: Creates order\n    steps:\n      - { id: write-orders, say: Insert order, write: schema:orders-db/orders, to: store:orders-db }\n      - { id: emit-metric, say: Emit OTLP metric, call: endpoint:otel/ingest-metrics }\n      - { id: respond, say: Return 201, return: 201 }\n  - id: on-orders-created\n    on: subscription:orders/orders-created-v1\n    summary: Processes created order event\n    steps:\n      - { id: read-order, say: Load order record, read: schema:orders-db/orders, from: store:orders-db }\n`,
    );
    fs.writeFileSync(
      path.join(compDir, "component.yaml"),
      `id: orders\nname: Orders Service\nkind: service\nhome: main\ndepth: full\ndoes: Manages orders\ntriage:\n  - { surface: "outbound:ws:*", disposition: operational, reason: "Dev live-reload socket" }\n`,
    );

    const after = loadSpace(tmpDir);
    expect(buildIndex(after).problems.filter((p) => p.severity === "error")).toEqual([]);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("aggregates multi-project repo-root surfaces and does not misattribute self-calls when two components share a route", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-multipkg-selfcall-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "systems/s/components/price/handlers"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "systems/s/components/pretax/handlers"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "systems/s/components/app-a/handlers"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "systems/s/components/app-b/handlers"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/price-repo"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/pretax-repo"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/ui-repo"), { recursive: true });

      fs.writeFileSync(
        path.join(tmpDir, "workspace.yaml"),
        `schema_version: 1\nid: workspace:test-multi\nname: Test Multi\nrepos:\n  price-repo: { path: "." }\n  pretax-repo: { path: "." }\n  ui-repo: { path: "." }\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/s/system.yaml"),
        `id: s\nname: S\npurpose: Test\nmapped: true\nhomes:\n  price: { repo: price-repo }\n  pretax: { repo: pretax-repo }\n  app-a: { repo: ui-repo, path: apps/a }\n  app-b: { repo: ui-repo, path: apps/b }\n`,
      );
      fs.writeFileSync(path.join(tmpDir, "systems/s/components/price/component.yaml"), `id: price\nname: Price\nkind: service\nhome: price\ndepth: full\ndoes: Price API\n`);
      fs.writeFileSync(path.join(tmpDir, "systems/s/components/pretax/component.yaml"), `id: pretax\nname: Pretax\nkind: service\nhome: pretax\ndepth: full\ndoes: Pretax API\n`);
      fs.writeFileSync(
        path.join(tmpDir, "systems/s/components/pretax/contracts.yaml"),
        `interfaces:\n  - id: http\n    kind: rest\n    known_from: declared-spec\n    entries:\n      - { id: calc, method: POST, path: /api/v6/pretax }\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/s/components/pretax/handlers/calc.yaml"),
        `handlers:\n  - id: calc\n    on: endpoint:pretax/calc\n    summary: Calc\n    steps:\n      - { id: ok, say: ok, return: 200 }\n`,
      );
      for (const app of ["app-a", "app-b"]) {
        fs.writeFileSync(path.join(tmpDir, `systems/s/components/${app}/component.yaml`), `id: ${app}\nname: ${app}\nkind: app\nhome: ${app}\ndepth: full\ndoes: UI\n`);
        fs.writeFileSync(
          path.join(tmpDir, `systems/s/components/${app}/contracts.yaml`),
          `interfaces:\n  - id: http\n    kind: rest\n    known_from: declared-spec\n    entries:\n      - { id: cfg, method: GET, path: /api/config }\n`,
        );
        fs.writeFileSync(
          path.join(tmpDir, `systems/s/components/${app}/handlers/cfg.yaml`),
          `handlers:\n  - id: cfg\n    on: endpoint:${app}/cfg\n    summary: Cfg\n    steps:\n      - { id: ok, say: ok, return: 200 }\n`,
        );
      }

      // Multi-project .NET repo where outbound call lives in Providers/ package_root (not Api/)
      fs.writeFileSync(
        path.join(tmpDir, "evidence/price-repo/repository.json"),
        JSON.stringify({
          schema_version: 1,
          repo_key: "price-repo",
          root: ".",
          commit: "abc",
          scanned_at: "2026-01-01T00:00:00Z",
          package_roots: [
            { path: "Api", name: "Api", language: "csharp", frameworks: [] },
            { path: "Providers", name: "Providers", language: "csharp", frameworks: [] },
            { path: "Api.Tests", name: "Api.Tests", language: "csharp", frameworks: [] },
          ],
          submodules: [],
        }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/price-repo/inventory.json"),
        JSON.stringify({
          schema_version: 1,
          repo_key: "price-repo",
          scanned_at: "2026-01-01T00:00:00Z",
          surfaces: [
            {
              surface_id: "outbound:POST:/api/v6/pretax@Providers/Pretax.json",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "declarative_spec",
              extractor: "openapi-3.0.1",
              package_root: "Providers",
              file: "Providers/Pretax.json",
              details: { method: "POST", path: "/api/v6/pretax", client_kind: "openapi-client-spec", usage_count: 1 },
            },
            {
              surface_id: "outbound:GET:/unused-vendor@Providers/Vendor.json",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "declarative_spec",
              extractor: "openapi-3.0.1",
              package_root: "Providers",
              file: "Providers/Vendor.json",
              details: { method: "GET", path: "/unused-vendor", client_kind: "openapi-client-spec" },
            },
            {
              surface_id: "outbound:GET:/from-test@Api.Tests/Test.cs#L1",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "source_heuristic",
              extractor: "csharp-httpclient",
              package_root: "Api.Tests",
              file: "Api.Tests/Test.cs",
              details: { method: "GET", path: "/from-test" },
            },
          ],
          cross_checks: [],
          summary: { total_surfaces: 3, by_kind: {}, by_facet: {} },
        }),
      );

      // UI monorepo: app-b calls GET /api/config (its own route, also served by app-a)
      fs.writeFileSync(
        path.join(tmpDir, "evidence/ui-repo/repository.json"),
        JSON.stringify({
          schema_version: 1,
          repo_key: "ui-repo",
          root: ".",
          commit: "abc",
          scanned_at: "2026-01-01T00:00:00Z",
          package_roots: [
            { path: "apps/a", name: "a", language: "typescript", frameworks: [] },
            { path: "apps/b", name: "b", language: "typescript", frameworks: [] },
          ],
          submodules: [],
        }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/ui-repo/inventory.json"),
        JSON.stringify({
          schema_version: 1,
          repo_key: "ui-repo",
          scanned_at: "2026-01-01T00:00:00Z",
          surfaces: [
            {
              surface_id: "outbound:GET:/api/config@apps/b/src/cfg.ts#L5",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "source_heuristic",
              extractor: "ts-fetch",
              package_root: "apps/b",
              file: "apps/b/src/cfg.ts",
              details: { method: "GET", path: "/api/config" },
            },
          ],
          cross_checks: [],
          summary: { total_surfaces: 1, by_kind: {}, by_facet: {} },
        }),
      );

      const space = loadSpace(tmpDir);
      const errors = buildIndex(space).problems.filter((p) => p.severity === "error");
      // Only price -> pretax should be flagged; unused vendor openapi-client-spec, Api.Tests, and app-b self-call /api/config must NOT error
      expect(errors).toHaveLength(1);
      expect(errors[0]!.code).toBe("unmodeled_connection");
      expect(errors[0]!.entity_id).toBe("service:price");
      expect(errors[0]!.message).toContain("service:pretax");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("matches outbound calls through a single non-version APIM/gateway prefix segment to a unique target route", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-apim-prefix-"));
    try {
      const write = (rel: string, text: string) => {
        const full = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
      };
      write("workspace.yaml", "schema_version: 1\nid: ws\nname: WS\nrepos:\n  orders:\n    path: ./orders\n  leads:\n    path: ./leads\n");
      write("systems/ecom/system.yaml", "id: ecom\nname: Ecom\npurpose: Ecom\nmapped: true\nhomes:\n  orders:\n    repo: orders\n");
      write("systems/ecom/components/orders/component.yaml", "id: orders\nname: Orders\nkind: service\ndoes: Orders\nhome: orders\n");
      write("systems/ecom/components/orders/contracts.yaml", "interfaces: []\n");
      write("systems/ecom/components/orders/handlers.yaml", "handlers: []\n");
      write("systems/leads/system.yaml", "id: leads\nname: Leads\npurpose: Leads\nmapped: true\nhomes:\n  leads:\n    repo: leads\n");
      write("systems/leads/components/leads-api/component.yaml", "id: leads-api\nname: Leads API\nkind: service\ndoes: Leads\nhome: leads\n");
      write(
        "systems/leads/components/leads-api/contracts.yaml",
        "interfaces:\n  - id: rest\n    kind: rest\n    known_from: implementation\n    entries:\n      - id: post-createlead\n        method: POST\n        path: /createlead\n        summary: Create lead\n",
      );
      write("systems/leads/components/leads-api/handlers.yaml", "handlers: []\n");
      write(
        "evidence/orders/repository.json",
        JSON.stringify({ schema_version: 1, repo_name: "orders", commit: "a", branch: "main", dirty: false, scanned_at: "2026-01-01T00:00:00Z", package_roots: [{ path: ".", language: "java", frameworks: [] }] }),
      );
      write(
        "evidence/orders/inventory.json",
        JSON.stringify({
          schema_version: 1,
          repo_name: "orders",
          commit: "a",
          scanned_at: "2026-01-01T00:00:00Z",
          surfaces: [
            {
              surface_id: "outbound:POST:/wffm/createlead@src/LeadsApiClient.java#L40",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "source_heuristic",
              extractor: "spring-webclient",
              package_root: ".",
              file: "src/LeadsApiClient.java",
              details: { method: "POST", path: "/wffm/createlead" },
            },
          ],
          cross_checks: [],
          summary: { total_surfaces: 1, by_kind: { outbound_call: 1 }, by_denominator: { declarative_spec: 0, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 1 } },
        }),
      );

      const space = loadSpace(tmpDir);
      const errors = buildIndex(space).problems.filter((p) => p.code === "unmodeled_connection");
      expect(errors).toHaveLength(1);
      expect(errors[0]!.entity_id).toBe("service:orders");
      expect(errors[0]!.message).toContain("service:leads-api");
      expect(errors[0]!.message).toContain("POST /createlead");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("matches decimal API versions (v64.0) and parameterized SObject template routes across services", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-sf-version-match-"));
    try {
      const write = (rel: string, text: string) => {
        const full = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
      };
      write("workspace.yaml", "schema_version: 1\nid: ws\nname: WS\nrepos:\n  leads:\n    path: ./leads\n  sf:\n    path: ./sf\n");
      write("systems/crm/system.yaml", "id: crm\nname: CRM\npurpose: CRM\nmapped: true\nhomes:\n  leads:\n    repo: leads\n  sf:\n    repo: sf\n");
      write("systems/crm/components/leads/component.yaml", "id: leads\nname: Leads\nkind: service\ndoes: Leads\nhome: leads\n");
      write("systems/crm/components/leads/contracts.yaml", "interfaces: []\n");
      write("systems/crm/components/sf/component.yaml", "id: sf\nname: SF\nkind: service\ndoes: SF\nhome: sf\n");
      write(
        "systems/crm/components/sf/contracts.yaml",
        [
          "interfaces:",
          "  - id: rest",
          "    kind: rest",
          "    known_from: implementation",
          "    entries:",
          "      - id: post-composite",
          "        method: POST",
          "        path: /services/data/v{version}/composite",
          "      - id: post-sobject",
          "        method: POST",
          "        path: /services/data/v{version}/sobjects/{sobject}",
        ].join("\n") + "\n",
      );
      write(
        "evidence/leads/repository.json",
        JSON.stringify({ schema_version: 1, repo_name: "leads", commit: "a", scanned_at: "2026-01-01T00:00:00Z", package_roots: [{ path: ".", language: "csharp" }] }),
      );
      write(
        "evidence/leads/inventory.json",
        JSON.stringify({
          schema_version: 1,
          repo_name: "leads",
          commit: "a",
          scanned_at: "2026-01-01T00:00:00Z",
          surfaces: [
            {
              surface_id: "outbound:POST:/services/data/v64.0/composite@SalesforceClient.cs#L10",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "source_heuristic",
              extractor: "csharp-httpclient",
              package_root: ".",
              file: "SalesforceClient.cs",
              details: { method: "POST", path: "/services/data/v64.0/composite" },
            },
            {
              surface_id: "outbound:POST:/services/data/v48.0/sobjects/Lead@ApacClient.cs#L20",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "source_heuristic",
              extractor: "csharp-httpclient",
              package_root: ".",
              file: "ApacClient.cs",
              details: { method: "POST", path: "/services/data/v48.0/sobjects/Lead" },
            },
          ],
          cross_checks: [],
          summary: { total_surfaces: 2, by_kind: { outbound_call: 2 }, by_denominator: { declarative_spec: 0, source_heuristic: 2, infra_manifest: 0 }, by_package: { ".": 2 } },
        }),
      );

      const space = loadSpace(tmpDir);
      const errors = buildIndex(space).problems.filter((p) => p.code === "unmodeled_connection");
      expect(errors).toHaveLength(2);
      expect(errors.some((e) => e.message.includes("service:sf") && e.message.includes("post-composite"))).toBe(true);
      expect(errors.some((e) => e.message.includes("service:sf") && e.message.includes("post-sobject"))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("only emits missing_schema gaps for dangling declared schema refs, not endpoints without authored schemas", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-missing-schema-"));
    try {
      const write = (rel: string, text: string) => {
        const full = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
      };
      write("workspace.yaml", "schema_version: 1\nid: ws\nname: WS\nrepos:\n  api:\n    path: ./api\n");
      write("systems/core/system.yaml", "id: core\nname: Core\npurpose: Core\nmapped: true\nhomes:\n  api:\n    repo: api\n");
      write("systems/core/components/api/component.yaml", "id: api\nname: API\nkind: service\ndoes: API\nhome: api\n");
      write(
        "systems/core/components/api/contracts.yaml",
        [
          "schemas:",
          "  - id: schema:api/ok",
          "    name: Ok",
          "    fields: [{ name: id, type: string }]",
          "interfaces:",
          "  - id: rest",
          "    kind: rest",
          "    known_from: implementation",
          "    entries:",
          "      - id: get-no-schema",
          "        method: GET",
          "        path: /health",
          "      - id: get-valid-schema",
          "        method: GET",
          "        path: /ok",
          "        response: schema:api/ok",
          "      - id: post-dangling-schema",
          "        method: POST",
          "        path: /broken",
          "        request: schema:api/does-not-exist",
        ].join("\n") + "\n",
      );
      write("systems/core/components/api/handlers.yaml", "handlers: []\n");

      const gaps = buildIndex(loadSpace(tmpDir)).gaps.filter((g) => g.kind === "missing_schema");
      expect(gaps).toHaveLength(1);
      expect(gaps[0]!.entity_id).toBe("endpoint:api/post-dangling-schema");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("does not false-match bare POST /graphql outbound calls against operation-specific /graphql#op endpoints", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-graphql-match-"));
    try {
      const write = (rel: string, text: string) => {
        const full = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
      };
      write("workspace.yaml", "schema_version: 1\nid: ws\nname: WS\nrepos:\n  web:\n    path: ./web\n  pricing:\n    path: ./pricing\n");
      write("systems/ecom/system.yaml", "id: ecom\nname: Ecom\npurpose: Ecom\nmapped: true\nhomes:\n  web:\n    repo: web\n  pricing:\n    repo: pricing\n");
      write("systems/ecom/components/web/component.yaml", "id: web\nname: Web\nkind: app\ndepth: full\ndoes: Web\nhome: web\n");
      write("systems/ecom/components/web/contracts.yaml", "interfaces: []\n");
      write("systems/ecom/components/web/handlers.yaml", "handlers: []\n");
      write("systems/ecom/components/pricing/component.yaml", "id: pricing\nname: Pricing\nkind: service\ndepth: full\ndoes: Pricing\nhome: pricing\n");
      write(
        "systems/ecom/components/pricing/contracts.yaml",
        "interfaces:\n  - id: gql\n    kind: graphql\n    known_from: implementation\n    entries:\n      - id: part-price\n        method: POST\n        path: /graphql#partPrice\n",
      );
      write("systems/ecom/components/pricing/handlers.yaml", "handlers:\n  - id: part-price\n    on: endpoint:pricing/part-price\n    summary: Part price\n    steps:\n      - { id: ok, say: ok, return: 200 }\n");
      write(
        "evidence/web/repository.json",
        JSON.stringify({ schema_version: 1, repo_name: "web", commit: "a", branch: "main", dirty: false, scanned_at: "2026-01-01T00:00:00Z", package_roots: [{ path: ".", language: "typescript", frameworks: [] }] }),
      );
      write(
        "evidence/web/inventory.json",
        JSON.stringify({
          schema_version: 1,
          repo_name: "web",
          commit: "a",
          scanned_at: "2026-01-01T00:00:00Z",
          surfaces: [
            {
              surface_id: "outbound:POST:/graphql@src/gql.ts#L10",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "source_heuristic",
              extractor: "ts-fetch",
              package_root: ".",
              file: "src/gql.ts",
              details: { method: "POST", path: "/graphql" },
            },
            {
              surface_id: "outbound:POST:/graphql#partPrice@src/price.ts#L20",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "source_heuristic",
              extractor: "ts-fetch",
              package_root: ".",
              file: "src/price.ts",
              details: { method: "POST", path: "/graphql#partPrice" },
            },
          ],
          cross_checks: [],
          summary: { total_surfaces: 2, by_kind: { outbound_call: 2 }, by_denominator: { declarative_spec: 0, source_heuristic: 2, infra_manifest: 0 }, by_package: { ".": 2 } },
        }),
      );

      const space = loadSpace(tmpDir);
      const errors = buildIndex(space).problems.filter((p) => p.code === "unmodeled_connection");
      // Only the operation-specific /graphql#partPrice call should match service:pricing — bare /graphql must NOT false-match it
      const pricingMatches = errors.filter((e) => e.message.includes("service:pricing"));
      expect(pricingMatches).toHaveLength(1);
      expect(pricingMatches[0]!.message).toContain("src/price.ts");
      const bareGql = errors.find((e) => e.message.includes("src/gql.ts"));
      expect(bareGql?.message).toContain("external/unmapped");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("emits scanned call edges + warnings (not errors) for module-boundary internal HTTP calls and ignores generic config tokens", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-mb-edges-"));
    try {
      const write = (rel: string, text: string) => {
        const full = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
      };
      write("workspace.yaml", "schema_version: 1\nid: ws\nname: WS\nrepos:\n  ui:\n    path: ./ui\n  orders:\n    path: ./orders\n");
      write("systems/ecom/system.yaml", "id: ecom\nname: Ecom\npurpose: Ecom\nmapped: true\nhomes:\n  ui:\n    repo: ui\n  orders:\n    repo: orders\n");
      write("systems/ecom/components/ui/component.yaml", "id: ui\nname: UI\nkind: app\ndepth: module-boundary\ndoes: UI\nhome: ui\n");
      write("systems/ecom/components/ui/contracts.yaml", "interfaces: []\n");
      write("systems/ecom/components/ui/handlers.yaml", "handlers: []\n");
      write("systems/ecom/components/orders/component.yaml", "id: svc:volvo-orders-api\nname: Orders\nkind: service\ndepth: module-boundary\ndoes: Orders\nhome: orders\n");
      write(
        "systems/ecom/components/orders/contracts.yaml",
        "interfaces:\n  - id: rest\n    kind: rest\n    known_from: implementation\n    entries:\n      - id: get-orders\n        method: GET\n        path: /v1/orders\n",
      );
      write("systems/ecom/components/orders/handlers.yaml", "handlers: []\n");
      write(
        "evidence/ui/repository.json",
        JSON.stringify({ schema_version: 1, repo_name: "ui", commit: "a", branch: "main", dirty: false, scanned_at: "2026-01-01T00:00:00Z", package_roots: [{ path: ".", language: "typescript", frameworks: [] }] }),
      );
      write(
        "evidence/ui/inventory.json",
        JSON.stringify({
          schema_version: 1,
          repo_name: "ui",
          commit: "a",
          scanned_at: "2026-01-01T00:00:00Z",
          surfaces: [
            {
              surface_id: "outbound:GET:/v1/orders@src/api.ts#L5",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "source_heuristic",
              extractor: "ts-fetch",
              package_root: ".",
              file: "src/api.ts",
              details: { method: "GET", path: "/v1/orders" },
            },
            {
              surface_id: "outbound:HTTP:config:volvo",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "infra_manifest",
              extractor: "config-service-url",
              package_root: ".",
              file: ".env.prod",
              details: { method: "HTTP", path: "/", target_service: "volvo", host: "volvo.example.com" },
            },
          ],
          cross_checks: [],
          summary: { total_surfaces: 2, by_kind: { outbound_call: 2 }, by_denominator: { declarative_spec: 0, source_heuristic: 1, infra_manifest: 1 }, by_package: { ".": 2 } },
        }),
      );

      const idx = buildIndex(loadSpace(tmpDir));
      // No blocking errors at module-boundary depth
      expect(idx.problems.filter((p) => p.severity === "error")).toEqual([]);
      // Concrete HTTP call surfaces a scanned call edge to svc:volvo-orders-api
      const callEdges = idx.edges.filter((e) => e.from === "app:ui" && e.kind === "call");
      expect(callEdges).toHaveLength(1);
      expect(callEdges[0]!.to).toBe("svc:volvo-orders-api");
      expect(callEdges[0]!.label).toContain("GET /v1/orders (scanned)");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("normalizes env/cloud config hosts to workspace components & externals, derives evidence-backed store edges, and reports unmatched hosts at module-boundary", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-config-host-norm-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "systems/grip/components/grip-metrics-fn"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "systems/grip/components/grip-management-logic"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "systems/grip/stores"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "externals/azure-cosmos-db"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/grip-metrics-fn"), { recursive: true });

      fs.writeFileSync(
        path.join(tmpDir, "workspace.yaml"),
        `schema_version: 1\nid: test\nname: Test\nrepos:\n  grip-metrics-fn:\n    path: ./grip-metrics-fn\n`,
      );
      fs.writeFileSync(path.join(tmpDir, "domains.yaml"), `domains:\n  - id: domain:ops\n    name: Ops\n`);
      fs.writeFileSync(
        path.join(tmpDir, "systems/grip/system.yaml"),
        `id: grip\nname: GRIP\npurpose: Ops\ndomain: domain:ops\nmapped: true\nhomes:\n  grip-metrics-fn:\n    repo: grip-metrics-fn\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "externals/azure-cosmos-db/external.yaml"),
        `id: azure-cosmos-db\nname: Azure Cosmos DB\nsummary: Managed NoSQL database\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/grip/components/grip-metrics-fn/component.yaml"),
        `id: grip-metrics-fn\nname: Metrics Fn\nkind: service\ndepth: module-boundary\ndoes: Collects metrics\nhome: grip-metrics-fn\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/grip/components/grip-management-logic/component.yaml"),
        `id: grip-management-logic\nname: Management Logic\nkind: service\ndepth: module-boundary\ndoes: Manages GRIP state\nhome: grip-management-logic\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/grip/stores/metrics-db.yaml"),
        `id: metrics-db\nname: Metrics DB\nform: database\nowner: service:grip-metrics-fn\nrecords:\n  - id: schema:metrics-db/api_metrics\n    kind: record\n    table: api_metrics\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/grip-metrics-fn/repository.json"),
        JSON.stringify({ schema_version: 1, repo_name: "grip-metrics-fn", scanned_at: "2026-01-01T00:00:00Z", package_roots: [] }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/grip-metrics-fn/inventory.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "grip-metrics-fn",
          scanned_at: "2026-01-01T00:00:00Z",
          surfaces: [
            {
              surface_id: "outbound:HTTP:config:logic-management-prod",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "declarative_spec",
              extractor: "config-service-url",
              package_root: ".",
              file: "appsettings.prod.json",
              details: {
                method: "HTTP",
                path: "/",
                host: "logic-management-prod.azurewebsites.net",
                config_key: "management.apiendpoint",
                target_service: "logic-management-prod",
                client_kind: "config-service-url",
              },
            },
            {
              surface_id: "outbound:HTTP:config:cosmos-metrics-prod",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "declarative_spec",
              extractor: "config-service-url",
              package_root: ".",
              file: "appsettings.prod.json",
              details: {
                method: "HTTP",
                path: "/",
                host: "cosmos-metrics-prod.documents.azure.com",
                config_key: "cosmos.accountendpoint",
                target_service: "cosmos-metrics-prod",
                client_kind: "config-service-url",
              },
            },
            {
              surface_id: "outbound:HTTP:config:mystery-gw",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "declarative_spec",
              extractor: "config-service-url",
              package_root: ".",
              file: "appsettings.prod.json",
              details: {
                method: "HTTP",
                path: "/",
                host: "mystery-gw.example.net",
                config_key: "mystery.endpoint",
                target_service: "mystery-gw",
                client_kind: "config-service-url",
              },
            },
            {
              surface_id: "table:api_metrics",
              kind: "table",
              facet: "stores",
              denominator: "source_heuristic",
              extractor: "cosmos-dotnet",
              package_root: ".",
              file: "MetricsRepo.cs",
              details: { table: "api_metrics" },
            },
          ],
          cross_checks: [],
          summary: { total_surfaces: 4, by_kind: { outbound_call: 3, table: 1 }, by_denominator: { declarative_spec: 3, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 4 } },
        }),
      );

      const idx = buildIndex(loadSpace(tmpDir));
      expect(idx.problems.filter((p) => p.severity === "error")).toEqual([]);
      // 1. Env-stripped + role-swapped host matches workspace component
      expect(idx.edges).toContainEqual(
        expect.objectContaining({ from: "service:grip-metrics-fn", to: "service:grip-management-logic", kind: "observed" }),
      );
      // 2. Azure Cosmos host matches declared external
      expect(idx.edges).toContainEqual(
        expect.objectContaining({ from: "service:grip-metrics-fn", to: "external:azure-cosmos-db", kind: "observed" }),
      );
      // 3. Evidence-backed table matches owned store
      expect(idx.edges).toContainEqual(
        expect.objectContaining({ from: "service:grip-metrics-fn", to: "store:metrics-db", kind: "write" }),
      );
      // 4. Unmatched configured host is surfaced as an unmodeled_connection gap
      expect(idx.gaps).toContainEqual(
        expect.objectContaining({
          kind: "unmodeled_connection",
          entity_id: "service:grip-metrics-fn",
          detail: expect.stringContaining("mystery-gw.example.net"),
        }),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("prevents inverted scanned publish edges on subscribed channels and warns when an operational triage rule suppresses a newly mapped target", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-stale-triage-and-sub-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "systems/checkout/components/checkout-api"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "systems/cle/components/cle-api"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "systems/vcep/components/inbound-fn"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "systems/vcep/topics"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/checkout-api"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/inbound-fn"), { recursive: true });

      fs.writeFileSync(
        path.join(tmpDir, "workspace.yaml"),
        `schema_version: 1\nid: test\nname: Test\nrepos:\n  checkout-api:\n    path: ./checkout-api\n  inbound-fn:\n    path: ./inbound-fn\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/checkout/system.yaml"),
        `id: checkout\nname: Checkout\npurpose: Checkout\nhomes:\n  checkout-api:\n    repo: checkout-api\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/checkout/components/checkout-api/component.yaml"),
        `id: checkout-api\nname: Checkout API\nkind: service\ndepth: full\nhome: checkout-api\ndoes: Calls CLE reservations.\ntriage:\n  - surface: "outbound:PUT:/reservations/{}"\n    disposition: operational\n    reason: CLE was not onboarded yet.\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/cle/system.yaml"),
        `id: cle\nname: CLE\npurpose: Stock car reservations\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/cle/components/cle-api/component.yaml"),
        `id: cle-api\nname: CLE API\nkind: service\ndepth: contract-only\ndoes: Manages reservations.\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/cle/components/cle-api/contracts.yaml"),
        `interfaces:\n  - id: rest-v1\n    kind: rest\n    entries:\n      - id: reserve\n        method: PUT\n        path: /reservations/{id}\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/vcep/system.yaml"),
        `id: vcep\nname: VCEP\npurpose: CRM integration\nhomes:\n  inbound-fn:\n    repo: inbound-fn\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/vcep/components/inbound-fn/component.yaml"),
        `id: inbound-fn\nname: Inbound Fn\nkind: service\ndepth: module-boundary\nhome: inbound-fn\ndoes: Consumes FAE topic.\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/vcep/topics/fae-external.yaml"),
        `id: fae-external\nname: FAE External\ntransport: kafka\n`,
      );

      fs.writeFileSync(
        path.join(tmpDir, "evidence/checkout-api/repository.json"),
        JSON.stringify({ schema_version: 1, repo_name: "checkout-api", scanned_at: "2026-01-01T00:00:00Z", package_roots: [] }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/checkout-api/inventory.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "checkout-api",
          scanned_at: "2026-01-01T00:00:00Z",
          surfaces: [
            {
              surface_id: "outbound:PUT:/reservations/{}",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "source_heuristic",
              extractor: "ts-fetch",
              package_root: ".",
              file: "src/cle.ts",
              details: { method: "PUT", path: "/reservations/{id}" },
            },
          ],
          cross_checks: [],
          summary: { total_surfaces: 1, by_kind: { outbound_call: 1 }, by_denominator: { declarative_spec: 0, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 1 } },
        }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/inbound-fn/repository.json"),
        JSON.stringify({ schema_version: 1, repo_name: "inbound-fn", scanned_at: "2026-01-01T00:00:00Z", package_roots: [] }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/inbound-fn/inventory.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "inbound-fn",
          scanned_at: "2026-01-01T00:00:00Z",
          surfaces: [
            {
              surface_id: "subscription:fae-external",
              kind: "subscription",
              facet: "messages_consumed",
              denominator: "source_heuristic",
              extractor: "azure-functions-kafka",
              package_root: ".",
              file: "Trigger.cs",
              details: { channel: "fae-external" },
            },
            {
              surface_id: "topic:fae-external",
              kind: "topic",
              facet: "messages_published",
              denominator: "declarative_spec",
              extractor: "dotnet-appsettings-kafka",
              package_root: ".",
              file: "appsettings.prod.json",
              details: { channel: "fae-external" },
            },
          ],
          cross_checks: [],
          summary: { total_surfaces: 2, by_kind: { subscription: 1, topic: 1 }, by_denominator: { declarative_spec: 1, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 2 } },
        }),
      );

      const idx = buildIndex(loadSpace(tmpDir));
      // 1. Stale operational triage rule matching mapped service:cle-api emits warning (not error)
      expect(
        idx.problems.some(
          (p) =>
            p.severity === "warning" &&
            p.code === "stale_triage_matches_mapped_target" &&
            p.entity_id === "service:checkout-api" &&
            p.message.includes("service:cle-api"),
        ),
      ).toBe(true);
      expect(idx.problems.filter((p) => p.severity === "error")).toHaveLength(0);

      // 2. Ambiguous dotnet-appsettings-kafka topic does NOT invert subscribed channel into a publish edge
      expect(idx.edges.some((e) => e.kind === "consume" && e.from === "topic:fae-external" && e.to === "service:inbound-fn")).toBe(true);
      expect(idx.edges.some((e) => e.kind === "publish" && e.from === "service:inbound-fn" && e.to === "topic:fae-external")).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("matches APIM/gateway-rewritten versioned outbound routes against modeled controller call steps", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-apim-version-tail-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "systems/vcep/components/interest-outbound/handlers"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "systems/vcep/components/interest-api/handlers"), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, "evidence/interest-outbound"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "workspace.yaml"),
        `schema_version: 1\nid: workspace:test-apim\nname: Test APIM\nrepos:\n  interest-outbound: { path: "." }\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/vcep/system.yaml"),
        `id: vcep\nname: VCEP\npurpose: VCEP\nmapped: true\nhomes:\n  out: { repo: interest-outbound }\n  api: { repo: interest-outbound }\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/vcep/components/interest-api/component.yaml"),
        `id: interest-api\nname: Interest API\nkind: service\nhome: api\ndepth: contract-only\ndoes: Interest API\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/vcep/components/interest-api/contracts.yaml"),
        `interfaces:\n  - id: http\n    kind: rest\n    known_from: implementation\n    entries:\n      - { id: put-monitoring, method: PUT, path: "/api/interest/v{version:apiVersion}/opportunities/{externalOpportunityId}/monitoring" }\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/vcep/components/interest-outbound/component.yaml"),
        `id: interest-outbound\nname: Interest Outbound\nkind: service\nhome: out\ndepth: full\ndoes: Interest Outbound\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/vcep/components/interest-outbound/contracts.yaml"),
        `interfaces:\n  - id: http\n    kind: rest\n    known_from: implementation\n    entries:\n      - { id: sync, method: POST, path: /sync }\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "systems/vcep/components/interest-outbound/handlers/sync.yaml"),
        `handlers:\n  - id: sync\n    on: endpoint:interest-outbound/sync\n    summary: Syncs monitoring\n    steps:\n      - { id: call-api, say: Update monitoring, call: endpoint:interest-api/put-monitoring }\n`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/interest-outbound/repository.json"),
        JSON.stringify({ schema_version: 1, repo_name: "interest-outbound", scanned_at: "2026-01-01T00:00:00Z", package_roots: [] }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "evidence/interest-outbound/inventory.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "interest-outbound",
          scanned_at: "2026-01-01T00:00:00Z",
          surfaces: [
            {
              surface_id: "outbound:PUT:/vcep/interest/v2/opportunities/{Id}/monitoring@Client.cs#L10",
              kind: "outbound_call",
              facet: "outbound_calls",
              denominator: "source_heuristic",
              extractor: "csharp-http",
              package_root: ".",
              file: "Client.cs",
              lines: [10, 10],
              details: { method: "PUT", path: "/vcep/interest/v2/opportunities/{Id}/monitoring" },
            },
          ],
          cross_checks: [],
          summary: { total_surfaces: 1, by_kind: { outbound_call: 1 }, by_denominator: { declarative_spec: 0, source_heuristic: 1, infra_manifest: 0 }, by_package: { ".": 1 } },
        }),
      );

      const idx = buildIndex(loadSpace(tmpDir));
      expect(idx.problems.filter((p) => p.severity === "error")).toEqual([]);
      expect(idx.edges.some((e) => e.from === "service:interest-outbound" && e.to === "service:interest-api")).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
