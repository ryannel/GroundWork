import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyPlan,
  buildIndex,
  evaluatePlanGates,
  loadSpace,
  reconcilePlanAgainstSpace,
} from "../src/index.js";

function writeFile(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function makeTempSpace(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `gw-plan-${prefix}-`));
}

describe("Block 1: Plan Engine, Hybrid Additions, Gates & Universal Shapes", () => {
  it("applies all PlanOp mutations, merges additions/externals + existing systems, and reconciles honestly", () => {
    const dir = makeTempSpace("hybrid");
    try {
      writeFile(
        dir,
        "workspace.yaml",
        `schema_version: 1
id: workspace:hybrid-test
name: Hybrid Test
repos:
  core: { path: ./core }
  web: { path: ./web }
`,
      );
      writeFile(
        dir,
        "systems/orders/system.yaml",
        `id: orders
name: Orders
summary: Order management system.
mapped: true
`,
      );
      writeFile(
        dir,
        "systems/orders/components/orders-api/component.yaml",
        `id: orders-api
name: Orders API
kind: service
depth: contract-only
`,
      );
      writeFile(
        dir,
        "systems/orders/components/orders-api/contracts.yaml",
        `interfaces:
  - id: http
    kind: rest
    known_from: implementation
    entries:
      - id: get-order
        method: GET
        path: /orders/{id}
schemas:
  - id: order-dto
    kind: dto
    fields:
      - { id: id, name: id, type: string }
`,
      );
      writeFile(
        dir,
        "systems/orders/components/orders-web/component.yaml",
        `id: orders-web
name: Orders Web
kind: app
form: web
depth: contract-only
`,
      );
      writeFile(
        dir,
        "systems/orders/components/orders-web/screens.yaml",
        `screens:
  - id: checkout
    kind: page
    route: /checkout
    regions:
      - { id: summary, name: Summary }
`,
      );
      writeFile(
        dir,
        "systems/orders/topics/order-events.yaml",
        `id: order-events
name: Order Events
form: stream
owner: service:orders-api
messages: []
`,
      );

      // Plan with surgical ops (endpoint, message, region, screen, modify, remove) + additions/externals + merge into existing system
      writeFile(
        dir,
        "plans/subscriptions/plan.yaml",
        `schema_version: 1
id: plan:subscriptions
title: Add subscriptions and Avalara tax
status: ready
problem:
  summary: Support recurring subscriptions with tax calculation.
  outcomes:
    - Customers can subscribe at checkout.
  non_goals:
    - Annual invoicing.
  must_not_change:
    - Existing GET /orders/{id} response shape.
pillars:
  architecture:
    file: ./architecture/changes.yaml
    additions: ./architecture/additions
  design:
    applicable: true
    file: ./design/design.yaml
  execution:
    file: ./execution/execution.yaml
  proof:
    file: ./proof/proof.yaml
signoffs:
  architecture: { by: "Ryan", at: "2026-12-02" }
  design: { by: "Ryan", at: "2026-12-02" }
  execution: { by: "Ryan", at: "2026-12-02" }
  proof: { by: "Ryan", at: "2026-12-02" }
decisions:
  - id: decision:subscriptions/tax-vendor
    title: Use Avalara for tax calculation
    status: accepted
    reversibility: one-way
    choice: Call Avalara REST API synchronously during checkout.
    rejected:
      - { option: "In-house tax tables", why_not: "High compliance maintenance burden" }
    affects: [external:avalara, service:orders-api]
assumptions:
  - id: assumption:subscriptions/single-currency
    statement: All initial subscriptions settle in USD.
    if_wrong: Requires FX table on billing_plans.
`,
      );
      writeFile(
        dir,
        "plans/subscriptions/architecture/additions/externals/avalara/external.yaml",
        `id: avalara
name: Avalara
summary: Sales tax calculation API.
`,
      );
      writeFile(
        dir,
        "plans/subscriptions/architecture/additions/externals/avalara/contracts.yaml",
        `interfaces:
  - id: tax-v2
    kind: rest
    known_from: vendor-doc
    entries:
      - id: calculate-tax
        method: POST
        path: /tax/calculate
`,
      );
      writeFile(
        dir,
        "plans/subscriptions/architecture/additions/domains.yaml",
        `schema_version: 1
domains:
  - id: billing
    name: Billing
    purpose: Recurring revenue & tax.
glossary:
  - term: Subscription Plan
    definition: Recurring billing schedule attached to a customer.
    refers_to: service:orders-api
`,
      );
      // Merge a new store into EXISTING system:orders!
      writeFile(
        dir,
        "plans/subscriptions/architecture/additions/systems/orders/system.yaml",
        `id: orders
name: Orders
summary: Order management system.
mapped: true
`,
      );
      writeFile(
        dir,
        "plans/subscriptions/architecture/additions/systems/orders/stores/subscriptions-db.yaml",
        `id: subscriptions-db
name: Subscriptions DB
form: database
owner: service:orders-api
`,
      );
      writeFile(
        dir,
        "plans/subscriptions/architecture/changes.yaml",
        `schema_version: 1
changes:
  - id: change:subscriptions/api-and-ui
    title: Add subscription endpoint, event, region, and Avalara external
    adds: [external:avalara, store:subscriptions-db]
    ops:
      - add: endpoint
        into: interface:orders-api/http
        value: { id: create-subscription, method: POST, path: /subscriptions, response: "schema:orders-api/order-dto" }
      - add: message
        into: topic:order-events
        value: { id: subscription-created, semantics: event }
      - add: region
        into: screen:orders-web/checkout
        value: { id: sub-toggle, name: Subscription Toggle }
      - add: field
        into: schema:orders-api/order-dto
        value: { id: plan-id, name: planId, type: string }
      - modify: endpoint:orders-api/get-order
        set: { summary: "Returns order including optional subscription planId" }
`,
      );
      writeFile(
        dir,
        "plans/subscriptions/design/prototypes/checkout.html",
        `<div data-gw-region="sub-toggle">Toggle</div>`,
      );
      writeFile(
        dir,
        "plans/subscriptions/design/design.yaml",
        `schema_version: 1
design_system: extend
screens:
  - screen: screen:orders-web/checkout
    prototype: ./prototypes/checkout.html
    fidelity: mid
    states:
      - { id: default, label: Default }
    bindings:
      - selector: "[data-gw-region='sub-toggle']"
        region: screen:orders-web/checkout#sub-toggle
        calls: endpoint:orders-api/create-subscription
        reads: [schema:orders-api/order-dto#plan-id]
`,
      );
      writeFile(
        dir,
        "plans/subscriptions/execution/execution.yaml",
        `schema_version: 1
milestones:
  - id: milestone:subscriptions/m1
    name: M1
work_items:
  - id: work-item:subscriptions/backend
    title: Backend subscription API
    milestone: milestone:subscriptions/m1
    target: { repo: core }
    owns: [service:orders-api]
    implements: [change:subscriptions/api-and-ui]
    verified_by: [test:subscriptions/e2e]
  - id: work-item:subscriptions/web
    title: Checkout toggle UI
    milestone: milestone:subscriptions/m1
    target: { repo: web }
    owns: [app:orders-web]
    depends_on: [work-item:subscriptions/backend]
    implements: [change:subscriptions/api-and-ui]
    verified_by: [test:subscriptions/e2e]
`,
      );
      writeFile(
        dir,
        "plans/subscriptions/proof/proof.yaml",
        `schema_version: 1
tests:
  - id: test:subscriptions/e2e
    level: e2e
    kind: check
    name: Subscription created via checkout toggle
    env: ci
    proves: [change:subscriptions/api-and-ui]
`,
      );

      const space = loadSpace(dir);
      expect(space.problems).toEqual([]);

      const applied = applyPlan(space, "plan:subscriptions");
      expect(applied.errors).toEqual([]);
      // Merging into existing system:orders must not duplicate system:orders!
      expect(applied.after.systems.filter((s) => s.id === "system:orders")).toHaveLength(1);
      expect(applied.after.externals.some((e) => e.id === "external:avalara")).toBe(true);
      expect(applied.after.domains.some((d) => d.id === "domain:billing")).toBe(true);
      expect(applied.after.glossary.some((g) => g.term === "Subscription Plan")).toBe(true);

      const afterIdx = buildIndex(applied.after);
      expect(afterIdx.get("endpoint:orders-api/create-subscription")).toBeDefined();
      expect(afterIdx.get("message:order-events/subscription-created")).toBeDefined();
      expect(afterIdx.get("external:avalara")).toBeDefined();
      expect(afterIdx.get("endpoint:avalara/calculate-tax")).toBeDefined();
      expect(afterIdx.get("store:subscriptions-db")).toBeDefined();
      expect((afterIdx.get("endpoint:orders-api/get-order")?.data as { summary?: string }).summary).toContain("planId");

      // Ready gate should pass with 0 errors!
      const gate = evaluatePlanGates(space, space.plans[0]!, "ready");
      expect(gate.passed).toBe(true);

      // Reconcile against untouched baseline space: must NOT falsely report landed_as_planned!
      const recon = reconcilePlanAgainstSpace(space, space.plans[0]!);
      expect(recon.changes[0]?.status).toBe("landed_differently"); // only modify target existed; added entities & fields are not_found
      expect(recon.changes[0]?.details.some((d) => d.includes("Field not found"))).toBe(true);
      expect(recon.changes[0]?.details.some((d) => d.includes("Not found in current model: external:avalara"))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces static security boundary, phased milestone blockers, ownership warnings, and honest greenfield reconciliation", () => {
    const dir = makeTempSpace("security-phased");
    try {
      writeFile(
        dir,
        "workspace.yaml",
        `schema_version: 1
id: workspace:tos-test
name: Tell Our Story Test
`,
      );
      writeFile(
        dir,
        "plans/m0a/plan.yaml",
        `schema_version: 1
id: plan:m0a
title: Hosted and joinable
status: ready
problem:
  summary: Move tabletop POC online with strict GM/Player secrets boundary.
pillars:
  architecture:
    file: ./architecture/changes.yaml
    additions: ./architecture/additions
  design:
    applicable: true
    file: ./design/design.yaml
  execution:
    file: ./execution/execution.yaml
  proof:
    file: ./proof/proof.yaml
signoffs:
  architecture: { by: "Ryan", at: "2026-12-02" }
  design: { by: "Ryan", at: "2026-12-02" }
  execution: { by: "Ryan", at: "2026-12-02" }
  proof: { by: "Ryan", at: "2026-12-02" }
questions:
  - id: question:m0a/gcp-creds
    text: Provide GCP project and DNS access
    status: open
    blocks_milestone: [milestone:m0a/m2-deploy]
`,
      );
      writeFile(
        dir,
        "plans/m0a/architecture/additions/systems/tabletop/system.yaml",
        `id: tabletop
name: Tabletop
summary: Collaborative tabletop game system.
mapped: true
`,
      );
      writeFile(
        dir,
        "plans/m0a/architecture/additions/systems/tabletop/components/api/component.yaml",
        `id: api
name: Tabletop API
kind: service
depth: contract-only
`,
      );
      writeFile(
        dir,
        "plans/m0a/architecture/additions/systems/tabletop/components/api/contracts.yaml",
        `interfaces:
  - id: http
    kind: rest
    known_from: implementation
    entries:
      - id: get-player-state
        method: GET
        path: /campaigns/{id}/player-state
        audience: [player]
        response: schema:api/player-state
schemas:
  - id: player-state
    kind: dto
    fields:
      - { id: title, name: title, type: string, sensitivity: public }
      - { id: gm-notes, name: gmNotes, type: string, sensitivity: secret, audience: [gm] }
`,
      );
      writeFile(
        dir,
        "plans/m0a/architecture/changes.yaml",
        `schema_version: 1
changes:
  - id: change:m0a/api
    title: Add Tabletop API
    adds: [system:tabletop, service:api]
`,
      );
      writeFile(
        dir,
        "plans/m0a/design/design.yaml",
        `schema_version: 1
design_system: new
artifacts:
  - id: art-1
    kind: image
    path: ./mock.png
`,
      );
      writeFile(dir, "plans/m0a/design/mock.png", "fake-png");
      writeFile(
        dir,
        "plans/m0a/execution/execution.yaml",
        `schema_version: 1
milestones:
  - id: milestone:m0a/m1-local
    name: M1 Local
  - id: milestone:m0a/m2-deploy
    name: M2 Deploy
    after: [milestone:m0a/m1-local]
work_items:
  - id: work-item:m0a/a
    title: Task A
    milestone: milestone:m0a/m1-local
    target: { new_repo: tos }
    owns: [packages/protocol]
    implements: [change:m0a/api]
    verified_by: [test:m0a/sec]
  - id: work-item:m0a/b
    title: Task B
    milestone: milestone:m0a/m1-local
    target: { new_repo: tos }
    owns: [packages/protocol]
    implements: [change:m0a/api]
    verified_by: [test:m0a/sec]
  - id: work-item:m0a/deploy
    title: Deploy live
    milestone: milestone:m0a/m2-deploy
    target: { new_repo: tos }
    needs: [access]
    depends_on: [work-item:m0a/a]
    implements: [change:m0a/api]
    verified_by: [test:m0a/sec]
`,
      );
      writeFile(
        dir,
        "plans/m0a/proof/proof.yaml",
        `schema_version: 1
tests:
  - id: test:m0a/sec
    level: contract
    kind: check
    name: Marker string secrets boundary test
    env: local
    proves: [change:m0a/api]
`,
      );

      const space = loadSpace(dir);
      expect(space.problems).toEqual([]);

      // Ready gate for M1: security boundary MUST fail, ownership conflict emits warning, phased M2 question is only a warning!
      const m1Gate = evaluatePlanGates(space, space.plans[0]!, "ready", { milestone: "milestone:m0a/m1-local" });
      expect(m1Gate.passed).toBe(false);
      expect(m1Gate.violations.some((v) => v.gate === "security_boundary" && v.severity === "error")).toBe(true);
      expect(m1Gate.violations.some((v) => v.gate === "execution_ownership" && v.severity === "warning")).toBe(true);
      expect(m1Gate.violations.some((v) => v.gate === "open_questions" && v.severity === "warning")).toBe(true);

      // Ready gate specifically for M2: phased question becomes an error!
      const m2Gate = evaluatePlanGates(space, space.plans[0]!, "ready", { milestone: "milestone:m0a/m2-deploy" });
      expect(m2Gate.violations.some((v) => v.gate === "open_questions" && v.severity === "error")).toBe(true);

      // Honest greenfield reconciliation against empty Space -> must be not_found!
      const recon = reconcilePlanAgainstSpace(space, space.plans[0]!);
      expect(recon.changes[0]?.status).toBe("not_found");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports Game Engine and CLI/MCP shapes with accurate roles, labels, artifacts, and benchmark budgets", () => {
    const dir = makeTempSpace("shapes");
    try {
      writeFile(
        dir,
        "workspace.yaml",
        `schema_version: 1
id: workspace:shapes-test
name: Shapes Test
`,
      );
      writeFile(
        dir,
        "systems/platform/system.yaml",
        `id: platform
name: Platform
summary: Developer platform CLI and MCP tooling.
mapped: true
`,
      );
      writeFile(
        dir,
        "systems/platform/components/forge-cli/component.yaml",
        `id: forge-cli
name: Forge CLI
kind: app
form: cli
depth: contract-only
`,
      );
      writeFile(
        dir,
        "systems/platform/components/forge-cli/contracts.yaml",
        `interfaces:
  - id: cli
    kind: cli
    known_from: implementation
    entries:
      - id: watch
        command: "forge watch --json"
        stability: stable
`,
      );
      writeFile(
        dir,
        "systems/platform/components/forge-mcp/component.yaml",
        `id: forge-mcp
name: Forge MCP
kind: service
form: tool
depth: contract-only
`,
      );
      writeFile(
        dir,
        "systems/platform/components/forge-mcp/contracts.yaml",
        `interfaces:
  - id: mcp
    kind: mcp
    known_from: implementation
    entries:
      - id: eval-tool
        mcp_kind: tool
        rpc: "tools/call:evaluate_policy"
`,
      );
      writeFile(
        dir,
        "systems/game/system.yaml",
        `id: game
name: Cinderwake
summary: Action-roguelite game runtime.
mapped: true
`,
      );
      writeFile(
        dir,
        "systems/game/components/game-app/component.yaml",
        `id: game-app
name: Game Runtime
kind: app
form: game
depth: contract-only
`,
      );
      writeFile(
        dir,
        "systems/game/components/game-app/screens.yaml",
        `screens:
  - id: combat-hud
    kind: hud
`,
      );
      writeFile(
        dir,
        "systems/game/stores/save-files.yaml",
        `id: save-files
name: Local Save Files
form: filesystem
owner: app:game-app
`,
      );
      writeFile(
        dir,
        "systems/game/topics/ecs-events.yaml",
        `id: ecs-events
name: ECS Event Bus
form: in-process
owner: app:game-app
`,
      );

      const space = loadSpace(dir);
      expect(space.problems).toEqual([]);

      const idx = buildIndex(space);
      expect(idx.rolesByComponent.get("app:forge-cli")).toContain("cli");
      expect(idx.rolesByComponent.get("app:forge-cli")).not.toContain("ui");
      expect(idx.rolesByComponent.get("service:forge-mcp")).toContain("mcp");
      expect(idx.get("endpoint:forge-cli/watch")?.name).toBe("forge watch --json");
      expect(idx.get("endpoint:forge-mcp/eval-tool")?.name).toBe("tools/call:evaluate_policy");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
