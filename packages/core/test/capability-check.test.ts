import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkProjectionBoundaries,
  computeChangeReadiness,
  evaluateCapability,
  evaluateInitiative,
  getSupersededPlanSlugs,
  isPlanSupersededByCapability,
  loadSpace,
  matchesTriageSurfacePattern,
  summarizeAmendments,
} from "../src/index.js";

const tmpDirs: string[] = [];

function makeTempSpace(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cap-test-"));
  tmpDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("Capabilities & Initiatives v2 loader and evaluator", () => {
  it("detects secret leaks in picks and missing omits in broader-audience projections", () => {
    const dir = makeTempSpace({
      "workspace.yaml": "schema_version: 1\nid: workspace:test\nname: Test\n",
      "capabilities/secret-leak/capability.yaml": `
schema_version: 2
id: capability:secret-leak
title: Secret Leak Test
posture: shaping
approach:
  disposition: build
  rationale: Test projection boundary verification
brief:
  problem: Ensure secrets never leak to players.
`,
      "capabilities/secret-leak/system/data.yaml": `
schema_version: 2
domain_concepts:
  - id: concept:npc
    attributes:
      - { name: name, type: string, audience: [player, gm] }
      - { name: gm_secret_notes, type: string, sensitivity: secret, audience: [gm] }
    audience_split:
      owner_private_always:
        - { field: private_plot_hook, sensitivity: secret, audience: [gm] }
in_motion:
  - id: projection:bad-pick
    transport: "GET /npcs"
    audience: [player]
    projects:
      - from: concept:npc
        picks: [name, gm_secret_notes]
        omits: [private_plot_hook]
  - id: projection:missing-omit
    transport: "GET /npcs/summary"
    audience: [player]
    projects:
      - from: concept:npc
        picks: [name]
        omits: [private_plot_hook]
  - id: projection:clean-view
    transport: "GET /npcs/public"
    audience: [player]
    projects:
      - from: concept:npc
        picks: [name]
        omits: [gm_secret_notes, private_plot_hook]
`,
    });

    const model = loadSpace(dir);
    expect(model.problems).toHaveLength(0);
    expect(model.capabilities).toHaveLength(1);

    const cap = model.capabilities[0]!;
    const projections = checkProjectionBoundaries(cap);
    expect(projections).toHaveLength(3);

    const badPick = projections.find((p) => p.projection_id === "projection:bad-pick")!;
    expect(badPick.status).toBe("fail");
    expect(badPick.issues.some((i) => i.kind === "leaked_in_picks" && i.field === "gm_secret_notes")).toBe(true);

    const missingOmit = projections.find((p) => p.projection_id === "projection:missing-omit")!;
    expect(missingOmit.status).toBe("fail");
    expect(missingOmit.issues.some((i) => i.kind === "not_explicitly_omitted" && i.field === "gm_secret_notes")).toBe(true);

    const clean = projections.find((p) => p.projection_id === "projection:clean-view")!;
    expect(clean.status).toBe("pass");
    expect(clean.verified_omissions).toContain("concept:npc.gm_secret_notes");
    expect(clean.verified_omissions).toContain("concept:npc.private_plot_hook");

    const report = evaluateCapability(model, cap);
    expect(report.passed).toBe(false);
    expect(report.errors.some((e) => e.code === "projection_secret_leak")).toBe(true);
    expect(report.errors.some((e) => e.code === "projection_missing_omit")).toBe(true);
  });

  it("computes per-change readiness and blocks changes referenced by open questions or cycles", () => {
    const dir = makeTempSpace({
      "workspace.yaml": "schema_version: 1\nid: workspace:test\nname: Test\n",
      "capabilities/readiness-cap/capability.yaml": `
schema_version: 2
id: capability:readiness-cap
title: Readiness Test
posture: shaping
approach:
  disposition: build
  rationale: Test change readiness
brief:
  problem: Test change blocking
questions:
  - id: question:retention-days
    text: How long should logs be retained?
    status: open
    blocks_changes: [change:log-writer]
  - id: question:resolved-q
    text: Which DB?
    status: answered
    answer: Postgres
    blocks_changes: [change:schema-expand]
`,
      "capabilities/readiness-cap/delivery/delivery.yaml": `
schema_version: 2
milestones:
  - { id: milestone:m1, name: Expand }
changes:
  - id: change:schema-expand
    title: Expand DB schema
    target: service:api
    milestone: milestone:m1
    service_tests: [service-test:schema]
  - id: change:log-writer
    title: Write session logs
    target: service:api
    milestone: milestone:m1
    depends_on: [change:schema-expand]
    service_tests: [service-test:logs]
`,
      "capabilities/readiness-cap/proof/proof.yaml": `
schema_version: 2
service_tests:
  - { id: service-test:schema, change: change:schema-expand, statement: Schema migrates cleanly }
  - { id: service-test:logs, change: change:log-writer, statement: Logs persist cleanly }
`,
    });

    const model = loadSpace(dir);
    const cap = model.capabilities[0]!;
    const readiness = computeChangeReadiness(model, cap);

    const schemaCh = readiness.find((c) => c.change_id === "change:schema-expand")!;
    expect(schemaCh.status).toBe("ready");
    expect(schemaCh.blockers).toHaveLength(0);

    const logCh = readiness.find((c) => c.change_id === "change:log-writer")!;
    expect(logCh.status).toBe("blocked");
    expect(logCh.blockers).toHaveLength(1);
    expect(logCh.blockers[0]!.kind).toBe("open_question");
    expect(logCh.blockers[0]!.ref).toBe("question:retention-days");
  });

  it("loads manual capabilities with optional subfolders omitted and inline walkthroughs fallback", () => {
    const dir = makeTempSpace({
      "workspace.yaml": "schema_version: 1\nid: workspace:test\nname: Test\n",
      "initiatives/ops-init/initiative.yaml": `
schema_version: 2
id: initiative:ops-init
title: Ops Initiative
summary: Manual-first ops initiative
outcomes:
  - Handle rare orders without custom software
journeys:
  - id: journey:manual-desk
    name: Manual Desk Flow
    actor: Ops Specialist
    touches: [capability:manual-desk]
capabilities:
  - capability: capability:manual-desk
    role: Zero-code manual handling
    disposition: manual
`,
      "capabilities/manual-desk/capability.yaml": `
schema_version: 2
id: capability:manual-desk
initiative: initiative:ops-init
title: Manual Ops Desk
posture: shaping
approach:
  disposition: manual
  rationale: Only 10 orders per month.
  revisit_when:
    - Volume exceeds 80 orders/month
brief:
  problem: Rare high-value orders need manual review.
walkthroughs:
  - id: walkthrough:phone-approval
    title: Phone approval workflow
    summary: Ops specialist confirms order by phone.
    steps:
      - step: 1
        actor: Ops Specialist
        action: Call customer and log approval in ERP.
`,
    });

    const model = loadSpace(dir);
    expect(model.problems).toHaveLength(0);
    expect(model.initiatives).toHaveLength(1);
    expect(model.capabilities).toHaveLength(1);

    const cap = model.capabilities[0]!;
    expect(cap.design).toBeUndefined();
    expect(cap.data).toBeUndefined();
    expect(cap.delivery).toBeUndefined();
    expect(cap.proof).toBeUndefined();
    expect(cap.walkthroughs?.walkthroughs).toHaveLength(1);
    expect(cap.walkthroughs?.walkthroughs[0]!.id).toBe("walkthrough:phone-approval");

    const capReport = evaluateCapability(model, cap);
    expect(capReport.passed).toBe(true);
    expect(capReport.errors).toHaveLength(0);
    expect(capReport.warnings).toHaveLength(0);

    const initReport = evaluateInitiative(model, model.initiatives[0]!);
    expect(initReport.passed).toBe(true);
    expect(initReport.rollup.total_capabilities).toBe(1);
    expect(initReport.rollup.by_disposition["manual"]).toBe(1);
  });

  it("summarizes amendments and detects superseded legacy plans", () => {
    const dir = makeTempSpace({
      "workspace.yaml": "schema_version: 1\nid: workspace:test\nname: Test\n",
      "capabilities/checkout/capability.yaml": `
schema_version: 2
id: capability:checkout
title: Checkout v2
posture: building
approach:
  disposition: build
  rationale: Migrated from v1 plan
brief:
  problem: Improve checkout
amendments:
  - rev: 1
    at: "2026-04-01"
    summary: Initial spec
    affects: [walkthrough:happy-path]
  - rev: 2
    at: "2026-04-10"
    summary: Added retry token
    affects: [walkthrough:happy-path, change:api-retry]
`,
      "plans/checkout/plan.yaml": `
schema_version: 1
id: plan:checkout
title: Legacy Checkout Plan
status: draft
problem:
  summary: Old plan
pillars:
  architecture: { file: architecture/changes.yaml }
  design: { applicable: false, reason: backend }
  execution: { file: execution/execution.yaml }
  proof: { file: proof/proof.yaml }
`,
      "plans/checkout/architecture/changes.yaml": "schema_version: 1\nchanges: []\n",
      "plans/checkout/execution/execution.yaml": "schema_version: 1\nmilestones: []\nwork_items: []\n",
      "plans/checkout/proof/proof.yaml": "schema_version: 1\ntests: []\n",
    });

    const model = loadSpace(dir);
    const summary = summarizeAmendments(model.capabilities[0]!);
    expect(summary.latest_rev).toBe(2);
    expect(summary.count).toBe(2);
    expect(summary.latest_summary).toBe("Added retry token");
    expect(summary.affects_index["walkthrough:happy-path"]).toEqual([1, 2]);
    expect(summary.affects_index["change:api-retry"]).toEqual([2]);

    expect(getSupersededPlanSlugs(model).has("checkout")).toBe(true);
    expect(isPlanSupersededByCapability(model, "checkout")).toBe("capability:checkout");
    expect(isPlanSupersededByCapability(model, "other-plan")).toBeUndefined();
  });

  it("unifies triage pattern matching for surface_id, lowercase surface_key, and trailing wildcard across /", () => {
    expect(matchesTriageSurfacePattern("outbound:dynamic:crates/thrum-app/web/scene.js#L32", "outbound:dynamic:*")).toBe(true);
    expect(matchesTriageSurfacePattern("route:GET:/Actuator/Health", "route:get:/actuator/**")).toBe(true);
    expect(matchesTriageSurfacePattern("outbound:http:GET:/api/v1/health", "outbound:http:get:/api/*/health")).toBe(true);
    expect(matchesTriageSurfacePattern("outbound:http:GET:/api/v1/sub/health", "outbound:http:get:/api/*/health")).toBe(false);
  });

  it("flags nonexistent modified topology targets as errors and unknown prefixed walkthrough participants as warnings in modeled workspaces", () => {
    const dir = makeTempSpace({
      "workspace.yaml": "schema_version: 1\nid: workspace:test\nname: Test\n",
      "systems/orders/system.yaml": "id: orders\nname: Orders\npurpose: Order management.\n",
      "systems/orders/components/order-api/component.yaml":
        "id: order-api\nname: Order API\nkind: service\ndoes: Handles order requests.\n",
      "capabilities/expand/capability.yaml": `
schema_version: 2
id: capability:expand
title: Expand Orders
posture: shaping
approach:
  disposition: build
  rationale: Adds new service and modifies existing API.
brief:
  system_context: Orders manages customer orders.
  problem: Need expanded order routing.
`,
      "capabilities/expand/system/topology.yaml": `
schema_version: 2
components:
  - target: service:order-api
    change_kind: modified
    summary: Updates routing logic.
  - target: service:new-worker
    change_kind: added
    summary: Processes background updates.
  - target: service:ghost-service
    change_kind: modified
    summary: References a service that does not exist.
`,
      "capabilities/expand/walkthroughs.yaml": `
schema_version: 2
walkthroughs:
  - id: walkthrough:expand/main
    title: Main flow
    summary: Customer places an order.
    steps:
      - step: 1
        from: actor:customer
        to: service:order-api
        title: Submit order
      - step: 2
        from: service:order-api
        to: service:new-worker
        title: Enqueue background work
      - step: 3
        from: service:new-worker
        to: service:unmodeled-comms
        title: Send notification
`,
    });

    const model = loadSpace(dir);
    const report = evaluateCapability(model, model.capabilities[0]!);
    expect(report.passed).toBe(false);
    expect(report.errors.map((e) => [e.code, e.entity_id])).toContainEqual([
      "modified_target_not_found",
      "service:ghost-service",
    ]);
    // actor:customer, service:order-api (modeled), and service:new-worker (added) are accepted;
    // service:unmodeled-comms is flagged as unknown_walkthrough_participant!
    const unknownParts = report.warnings.filter((w) => w.code === "unknown_walkthrough_participant");
    expect(unknownParts).toHaveLength(1);
    expect(unknownParts[0]!.message).toContain("service:unmodeled-comms");
  });
});
