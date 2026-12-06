import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  validateCapabilityDeliveryFile,
  validateCapabilityDesignFile,
  validateCapabilityFile,
  validateCapabilityProofFile,
  validateCapabilityTopologyFile,
  validateInitiativeFile,
  validateWalkthroughsFile,
} from "@groundwork/schema";
import {
  computeCapabilityCoverage,
  evaluateCapability,
  loadSpace,
  synthesizeCapabilityDiff,
} from "../src/index.js";

const tmpDirs: string[] = [];

function makeTempSpace(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cap-diff-test-"));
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

describe("synthesizeCapabilityDiff", () => {
  it("synthesizes after_systems, after_edges, and diff without mutating baseline", () => {
    const dir = makeTempSpace({
      "workspace.yaml": "schema_version: 1\nid: workspace:shop\nname: Shop\n",
      "systems/commerce/system.yaml": `
id: system:commerce
name: Commerce
purpose: Handles storefront checkout and orders
mapped: true
`,
      "systems/commerce/components/checkout/component.yaml": `
id: service:checkout
name: Checkout Service
kind: service
does: Orchestrates cart checkout
`,
      "systems/commerce/components/checkout/contracts.yaml": `
interfaces:
  - id: interface:checkout/rest
    kind: rest
    known_from: implementation
    entries:
      - id: endpoint:checkout/create
        method: POST
        path: /checkout
        summary: Create checkout
`,
      "systems/commerce/stores/orders-db.yaml": `
id: store:orders-db
name: Orders DB
form: database
tech: postgres
owner: service:checkout
records:
  - id: schema:orders-db/orders
    name: orders
    kind: record
    table: orders
    fields:
      - id: id
        name: id
        type: uuid
        required: true
`,
      "capabilities/tax-exemption/capability.yaml": `
schema_version: 2
id: capability:tax-exemption
title: Tax-Exempt Checkout
posture: shaping
approach:
  disposition: build
  rationale: Core B2B checkout capability
brief:
  problem: B2B buyers need tax exemption at checkout.
  context: Enterprise buyers currently contact support for manual refunds.
  in_scope:
    - Apply verified tax exemption certificates during checkout
  success_metrics:
    - metric: Support refund tickets
      target: "-80%"
assumptions:
  - id: a1
    statement: Tax certificate provider SLA stays above 99.9%
    impact_if_wrong: Fall back to manual review queue
`,
      "capabilities/tax-exemption/walkthroughs.yaml": `
schema_version: 2
walkthroughs:
  - id: wt:checkout-exempt
    title: Buyer checks out with valid tax certificate
    summary: End-to-end tax exemption check
    actor:
      id: actor:buyer
      name: B2B Buyer
      kind: user
    steps:
      - step: 1
        number_label: "1"
        label: Verify Certificate
        from: service:checkout
        to: service:tax-verifier
        kind: call
        diff: added
        api_diff:
          method: POST
          path: /verify
          summary: Validate certificate ID
          request_fields:
            - { name: tax_exemption_id, type: string, diff: added }
          response_fields:
            - { name: valid, type: boolean, diff: added }
      - step: 2
        number_label: "2"
        label: Persist Exemption
        from: service:checkout
        to: store:orders-db
        kind: write
        diff: modified
        store_diff:
          store: store:orders-db
          table: orders
          op: update
          columns:
            - { name: exemption_ref, type: string, diff: added }
`,
      "capabilities/tax-exemption/system/topology.yaml": `
schema_version: 2
components:
  - target: service:checkout
    title: Checkout Service
    role_summary: Validates exemption and persists reference on orders
    change_kind: modified
    work_items:
      - number: "1.1"
        title: Accept tax_exemption_id on checkout
        summary: Validate certificate via Tax Verifier and save exemption_ref
        api_changes:
          - method: POST
            path: /checkout/exemption-preview
            change_kind: added
            summary: Preview tax exemption before committing order
        data_changes:
          - store: store:orders-db
            table: orders
            change_kind: modified
            columns:
              - { name: exemption_ref, type: text, diff: added }
        event_changes:
          - topic: topic:orders-events
            event: OrderPlaced
            direction: publishes
            change_kind: added
            summary: Emit tax_exempt flag on OrderPlaced
  - target: service:tax-verifier
    title: Tax Verifier
    change_kind: added
    kind: service
    tech: Go
    summary: Validates tax exemption certificates against registry
    adds_surfaces:
      - POST /verify
`,
      "capabilities/tax-exemption/system/data.yaml": `
schema_version: 2
at_rest:
  - store: store:orders-db
    change_kind: modified
    schema_changes:
      - table: orders
        op: alter
        add_columns:
          - { name: tax_exempt_amount, type: integer, nullable: true }
      - table: tax_certificates
        op: create
        columns:
          - { name: id, type: uuid, nullable: false }
          - { name: org_id, type: uuid, nullable: false }
`,
    });

    const space = loadSpace(dir);
    expect(space.problems).toHaveLength(0);
    const cap = space.capabilities[0]!;

    const baselineOrdersCols = space.systems[0]!.stores[0]!.records![0]!.fields.map((f) => f.name);
    expect(baselineOrdersCols).toEqual(["id"]);

    const res = synthesizeCapabilityDiff(space, cap);

    // Baseline was NOT mutated
    expect(space.systems).toHaveLength(1);
    expect(space.systems[0]!.stores[0]!.records![0]!.fields.map((f) => f.name)).toEqual(["id"]);

    // New service synthesized into Proposed Additions
    const proposedSys = res.after_systems.find((s) => s.id === "system:proposed-additions");
    expect(proposedSys).toBeDefined();
    const verifier = proposedSys!.components.find((c) => c.id === "service:tax-verifier");
    expect(verifier).toBeDefined();
    expect(verifier!.contracts.interfaces?.[0]?.entries.some((e) => e.path === "/verify")).toBe(true);

    // New endpoint added to existing checkout service
    const commerceAfter = res.after_systems.find((s) => s.id === "system:commerce")!;
    const checkoutAfter = commerceAfter.components.find((c) => c.id === "service:checkout")!;
    expect(
      checkoutAfter.contracts.interfaces?.some((i) =>
        i.entries.some((e) => e.path === "/checkout/exemption-preview"),
      ),
    ).toBe(true);

    // New columns & new table merged into orders-db
    const ordersDbAfter = commerceAfter.stores.find((s) => s.id === "store:orders-db")!;
    const ordersRec = ordersDbAfter.records!.find((r) => r.table === "orders")!;
    expect(ordersRec.fields.map((f) => f.name)).toContain("exemption_ref");
    expect(ordersRec.fields.map((f) => f.name)).toContain("tax_exempt_amount");
    const certRec = ordersDbAfter.records!.find((r) => r.table === "tax_certificates");
    expect(certRec).toBeDefined();
    expect(certRec!.fields.map((f) => f.name)).toEqual(["id", "org_id"]);

    // Topic synthesized and publish edge derived
    const topic = commerceAfter.topics.find((t) => t.id === "topic:orders-events");
    expect(topic).toBeDefined();
    expect(topic!.messages?.some((m) => m.name === "OrderPlaced")).toBe(true);

    // Edges include walkthrough call + publish + write
    expect(
      res.after_edges.some(
        (e) => e.from === "service:checkout" && e.to === "service:tax-verifier" && e.kind === "call",
      ),
    ).toBe(true);
    expect(
      res.after_edges.some(
        (e) => e.from === "service:checkout" && e.to === "topic:orders-events" && e.kind === "publish",
      ),
    ).toBe(true);

    // Diff entries recorded
    expect(res.diff.some((d) => d.entity_id === "service:checkout" && d.kind === "modified")).toBe(true);
    expect(res.diff.some((d) => d.entity_id === "service:tax-verifier" && d.kind === "added")).toBe(true);
    expect(res.diff.some((d) => d.entity_id === "schema:orders-db/orders#exemption_ref" && d.kind === "added")).toBe(true);
  });

  it("synthesizes added, modified, and removed API endpoints, request/response field schemas, and DB column/table diffs", () => {
    const dir = makeTempSpace({
      "workspace.yaml": "schema_version: 1\nid: workspace:shop\nname: Shop\n",
      "systems/commerce/system.yaml": `
id: system:commerce
name: Commerce
purpose: Checkout and orders
mapped: true
`,
      "systems/commerce/components/checkout/component.yaml": `
id: service:checkout
name: Checkout Service
kind: service
does: Handles checkout requests
`,
      "systems/commerce/components/checkout/contracts.yaml": `
interfaces:
  - id: interface:checkout/rest
    kind: rest
    known_from: implementation
    entries:
      - id: endpoint:checkout/place-order
        method: POST
        path: /api/checkout
        summary: Place an order
        request: schema:checkout/place-order-req
        response: schema:checkout/place-order-res
      - id: endpoint:checkout/legacy-quote
        method: GET
        path: /api/legacy-quote
        summary: Legacy quote endpoint
schemas:
  - id: schema:checkout/place-order-req
    kind: payload
    fields:
      - id: cart_id
        name: cart_id
        type: string
        required: true
      - id: legacy_coupon
        name: legacy_coupon
        type: string
  - id: schema:checkout/place-order-res
    kind: payload
    fields:
      - id: order_id
        name: order_id
        type: string
        required: true
`,
      "systems/commerce/stores/orders-db.yaml": `
id: store:orders-db
name: Orders DB
form: database
tech: postgres
owner: service:checkout
records:
  - id: schema:orders-db/orders
    name: orders
    kind: record
    table: orders
    fields:
      - id: id
        name: id
        type: uuid
        required: true
      - id: legacy_tax_code
        name: legacy_tax_code
        type: text
  - id: schema:orders-db/legacy_quotes
    name: legacy_quotes
    kind: record
    table: legacy_quotes
    fields:
      - id: id
        name: id
        type: uuid
        required: true
`,
      "capabilities/checkout-v2/capability.yaml": `
schema_version: 2
id: capability:checkout-v2
title: Checkout v2 Contracts
posture: shaping
approach:
  disposition: build
  rationale: Modernize checkout contract
brief:
  problem: Replace legacy quote API and add fraud hold fields.
`,
      "capabilities/checkout-v2/system/topology.yaml": `
schema_version: 2
components:
  - target: service:checkout
    title: Checkout Service
    change_kind: modified
    work_items:
      - number: "1.1"
        title: Update checkout API & retire legacy quote
        summary: Modify POST /api/checkout, add POST /api/checkout/hold, remove GET /api/legacy-quote
        api_changes:
          - method: POST
            path: /api/checkout
            change_kind: modified
            summary: Add hold_token and remove legacy_coupon
            request_fields:
              - { name: hold_token, type: string, diff: added }
              - { name: legacy_coupon, type: string, diff: removed }
              - { name: cart_id, type: uuid, diff: modified }
            response_fields:
              - { name: hold_status, type: string, diff: added }
          - method: POST
            path: /api/checkout/hold
            change_kind: added
            summary: Create an explicit checkout hold
            request_fields:
              - { name: order_id, type: string, diff: added }
          - method: GET
            path: /api/legacy-quote
            change_kind: removed
            summary: Replaced by /api/checkout/hold
        data_changes:
          - store: store:orders-db
            table: orders
            change_kind: modified
            columns:
              - { name: hold_status, type: text, diff: added }
              - { name: legacy_tax_code, type: text, diff: removed }
          - store: store:orders-db
            table: legacy_quotes
            change_kind: removed
`,
      "capabilities/checkout-v2/design/design.yaml": `
schema_version: 2
interfaces:
  - surface: CheckoutService
    protocol: grpc
    owner: service:checkout
    operations:
      - rpc: oteldemo.CheckoutService/PlaceOrder
        change_kind: modified
        summary: Add fraud_score to gRPC PlaceOrder response
        response_fields:
          - { name: fraud_score, type: number, diff: added }
`,
      "capabilities/checkout-v2/walkthroughs.yaml": `
schema_version: 2
walkthroughs:
  - id: wt:place-order
    title: Place Order with Hold
    summary: Walkthrough with api_diff
    steps:
      - step: 1
        from: actor:buyer
        to: service:checkout
        kind: call
        diff: modified
        api_diff:
          method: POST
          path: /api/checkout
          response_fields:
            - { name: review_eta_ms, type: integer, diff: added }
`,
    });

    const space = loadSpace(dir);
    expect(space.problems).toHaveLength(0);
    const cap = space.capabilities[0]!;
    const res = synthesizeCapabilityDiff(space, cap);

    const commerceAfter = res.after_systems.find((s) => s.id === "system:commerce")!;
    const checkoutAfter = commerceAfter.components.find((c) => c.id === "service:checkout")!;
    const allEndpoints = (checkoutAfter.contracts.interfaces ?? []).flatMap((i) => i.entries);

    // 1. Modified endpoint matched existing endpoint:checkout/place-order and merged request & response fields
    const placeOrderEp = allEndpoints.find((e) => e.id === "endpoint:checkout/place-order");
    expect(placeOrderEp).toBeDefined();
    expect(placeOrderEp!.request).toBe("schema:checkout/place-order-req");
    expect(placeOrderEp!.response).toBe("schema:checkout/place-order-res");

    const reqSchema = checkoutAfter.contracts.schemas!.find((s) => s.id === "schema:checkout/place-order-req")!;
    expect(reqSchema.fields.map((f) => f.name)).toEqual(["cart_id", "legacy_coupon", "hold_token"]);
    expect(reqSchema.fields.find((f) => f.name === "cart_id")!.type).toBe("uuid");

    const resSchema = checkoutAfter.contracts.schemas!.find((s) => s.id === "schema:checkout/place-order-res")!;
    expect(resSchema.fields.map((f) => f.name)).toContain("hold_status");
    expect(resSchema.fields.map((f) => f.name)).toContain("review_eta_ms");

    // 2. Added endpoint synthesized with its own request schema
    const holdEp = allEndpoints.find((e) => e.method === "POST" && e.path === "/api/checkout/hold");
    expect(holdEp).toBeDefined();
    expect(holdEp!.request).toBeDefined();
    const holdReqSchema = checkoutAfter.contracts.schemas!.find((s) => s.id === holdEp!.request);
    expect(holdReqSchema?.fields.map((f) => f.name)).toEqual(["order_id"]);

    // 3. Removed endpoint kept on after_systems so UI can render it struck-through with `- Removed`
    const legacyEp = allEndpoints.find((e) => e.id === "endpoint:checkout/legacy-quote");
    expect(legacyEp).toBeDefined();

    // 4. gRPC operation from design.interfaces synthesized with GRPC signature
    const grpcEp = allEndpoints.find((e) => e.method === "GRPC" && e.path === "/oteldemo.CheckoutService/PlaceOrder");
    expect(grpcEp).toBeDefined();
    expect(grpcEp!.response).toBeDefined();
    const grpcResSchema = checkoutAfter.contracts.schemas!.find((s) => s.id === grpcEp!.response);
    expect(grpcResSchema?.fields.map((f) => f.name)).toEqual(["fraud_score"]);

    // 5. Diff entries include endpoint IDs, normalized signatures, and schema field keys
    const diffLookup = new Map(res.diff.map((d) => [d.entity_id, d.kind]));
    expect(diffLookup.get("endpoint:checkout/place-order")).toBe("modified");
    expect(diffLookup.get("POST /api/checkout")).toBe("modified");
    expect(diffLookup.get("schema:checkout/place-order-req#hold_token")).toBe("added");
    expect(diffLookup.get("schema:checkout/place-order-req#legacy_coupon")).toBe("removed");
    expect(diffLookup.get("schema:checkout/place-order-req#cart_id")).toBe("modified");
    expect(diffLookup.get("schema:checkout/place-order-res#hold_status")).toBe("added");
    expect(diffLookup.get("schema:checkout/place-order-res#review_eta_ms")).toBe("added");
    expect(diffLookup.get("POST /api/checkout/hold")).toBe("added");
    expect(diffLookup.get("endpoint:checkout/legacy-quote")).toBe("removed");
    expect(diffLookup.get("GET /api/legacy-quote")).toBe("removed");
    expect(diffLookup.get("GRPC /oteldemo.CheckoutService/PlaceOrder")).toBe("modified");
    expect(diffLookup.get(`${grpcEp!.response}#fraud_score`)).toBe("added");

    // 6. DB columns & tables keep removed rows on after_systems with removed diff keys
    const ordersDbAfter = commerceAfter.stores.find((s) => s.id === "store:orders-db")!;
    const ordersRec = ordersDbAfter.records!.find((r) => r.table === "orders")!;
    expect(ordersRec.fields.map((f) => f.name)).toEqual(["id", "legacy_tax_code", "hold_status"]);
    expect(diffLookup.get("schema:orders-db/orders#hold_status")).toBe("added");
    expect(diffLookup.get("schema:orders-db/orders#legacy_tax_code")).toBe("removed");

    const legacyQuotesRec = ordersDbAfter.records!.find((r) => r.table === "legacy_quotes");
    expect(legacyQuotesRec).toBeDefined();
    expect(diffLookup.get("schema:orders-db/legacy_quotes")).toBe("removed");
  });
});

describe("computeCapabilityCoverage", () => {
  it("maps component, connection, and journey coverage and identifies uncovered gaps", () => {
    const dir = makeTempSpace({
      "workspace.yaml": "schema_version: 1\nid: workspace:cov\nname: Cov\n",
      "capabilities/cov-cap/capability.yaml": `
schema_version: 2
id: capability:cov-cap
title: Coverage Test
posture: shaping
approach:
  disposition: build
  rationale: Test coverage
brief:
  problem: Ensure coverage highlights gaps accurately.
`,
      "capabilities/cov-cap/walkthroughs.yaml": `
schema_version: 2
walkthroughs:
  - id: wt:happy
    title: Happy Path
    summary: Full happy flow
    verified_by:
      - e2e:happy
    steps:
      - step: 1
        from: actor:user
        to: app:web
        kind: ui
      - step: 2
        from: app:web
        to: service:api
        kind: call
        api_diff:
          method: POST
          path: /orders
      - step: 3
        from: service:api
        to: service:billing
        kind: call
        api_diff:
          method: POST
          path: /charge
  - id: wt:refund
    title: Refund Edge Case
    summary: Uncovered refund flow
    steps:
      - step: 1
        from: service:api
        to: service:billing
        kind: call
`,
      "capabilities/cov-cap/system/topology.yaml": `
schema_version: 2
components:
  - target: app:web
    change_kind: modified
  - target: service:api
    change_kind: modified
  - target: service:billing
    change_kind: added
`,
      "capabilities/cov-cap/delivery/delivery.yaml": `
schema_version: 2
milestones:
  - id: m1
    name: Wave 1
changes:
  - id: change:api
    title: API change
    target: service:api
    wave: 1
`,
      "capabilities/cov-cap/proof/proof.yaml": `
schema_version: 2
service_tests:
  - id: st:api-1
    title: Rejects invalid payload
    change: change:api
    category: edge-case
    given: An order with negative quantity
    when: POST /orders is called
    then: Returns 400 validation error
    statement: API rejects negative quantity
  - id: st:billing-1
    title: Charges idempotently
    component: service:billing
    category: happy-path
    given: A valid charge request
    when: Charge is invoked twice with same key
    then:
      - Charges card once
      - Returns cached receipt
    statement: Billing is idempotent
contract_tests:
  - id: ct:web-api
    title: Web to API contract
    from: app:web
    to: service:api
    surface: POST /orders
    category: compatibility
    statement: Web client matches POST /orders schema
end_to_end_tests:
  - id: e2e:happy
    title: Complete order journey
    walkthrough: wt:happy
    kind: check
    category: happy-path
    statement: User completes order end to end
`,
    });

    const space = loadSpace(dir);
    expect(space.problems).toHaveLength(0);
    const cap = space.capabilities[0]!;
    const cov = computeCapabilityCoverage(cap);

    // Components: service:api (via change) and service:billing (via component) covered; app:web uncovered
    expect(cov.components).toHaveLength(3);
    expect(cov.components.find((c) => c.entity_id === "service:api")).toMatchObject({
      covered: true,
      test_ids: ["st:api-1"],
    });
    expect(cov.components.find((c) => c.entity_id === "service:billing")).toMatchObject({
      covered: true,
      test_ids: ["st:billing-1"],
    });
    expect(cov.components.find((c) => c.entity_id === "app:web")).toMatchObject({
      covered: false,
      test_ids: [],
    });

    // Connections: app:web -> service:api covered; service:api -> service:billing uncovered
    expect(cov.connections).toHaveLength(2);
    expect(
      cov.connections.find((c) => c.from === "app:web" && c.to === "service:api"),
    ).toMatchObject({ covered: true, test_ids: ["ct:web-api"] });
    expect(
      cov.connections.find((c) => c.from === "service:api" && c.to === "service:billing"),
    ).toMatchObject({ covered: false, test_ids: [] });

    // Journeys: wt:happy covered; wt:refund uncovered
    expect(cov.journeys).toHaveLength(2);
    expect(cov.journeys.find((j) => j.walkthrough_id === "wt:happy")).toMatchObject({
      covered: true,
      test_ids: ["e2e:happy"],
    });
    expect(cov.journeys.find((j) => j.walkthrough_id === "wt:refund")).toMatchObject({
      covered: false,
      test_ids: [],
    });

    // Uncovered gaps: 1 component + 1 connection + 1 journey = 3
    expect(cov.uncovered_gaps).toHaveLength(3);
    expect(cov.uncovered_gaps.map((g) => g.kind).sort()).toEqual([
      "component",
      "connection",
      "journey",
    ]);
  });

  it("excludes non-runnable entities and non-contract seams, and matches producer-consumer topic contract tests", () => {
    const dir = makeTempSpace({
      "workspace.yaml": "schema_version: 1\nid: workspace:honeycomb\nname: Honeycomb\n",
      "capabilities/fraud-hold/capability.yaml": `
schema_version: 2
id: capability:fraud-hold
title: Fraud Hold
posture: shaping
approach:
  disposition: build
  rationale: Async fraud hold
brief:
  problem: Prevent chargebacks on high-value orders.
`,
      "capabilities/fraud-hold/walkthroughs.yaml": `
schema_version: 2
walkthroughs:
  - id: wt:hold
    title: High-Value Hold
    summary: Full hold flow
    verified_by:
      - e2e:hold
    steps:
      - step: 1
        from: screen:frontend/checkout
        to: app:frontend
        kind: ui
      - step: 2
        from: app:frontend
        to: service:checkout
        kind: call
        api_diff:
          method: POST
          path: /api/checkout
      - step: 3
        from: service:checkout
        to: store:accounting-db
        kind: write
      - step: 4
        from: service:checkout
        to: cache:rates
        kind: cache
      - step: 5
        from: service:fraud-detection
        to: topic:fraud-verdicts
        kind: publish
        api_diff:
          surface: Kafka topic fraud-verdicts (FraudVerdict)
      - step: 6
        from: topic:fraud-verdicts
        to: service:accounting
        kind: consume
`,
      "capabilities/fraud-hold/system/topology.yaml": `
schema_version: 2
components:
  - target: app:frontend
    change_kind: modified
  - target: service:checkout
    change_kind: modified
  - target: service:fraud-detection
    change_kind: modified
    work_items:
      - number: "1.1"
        title: Publish verdict
        summary: Emit FraudVerdict
        event_changes:
          - topic: topic:fraud-verdicts
            event: FraudVerdict
            direction: publishes
            change_kind: added
  - target: service:accounting
    change_kind: modified
    work_items:
      - number: "2.1"
        title: Consume verdict
        summary: Update ledger
        event_changes:
          - topic: topic:fraud-verdicts
            event: FraudVerdict
            direction: consumes
            change_kind: added
  - target: topic:fraud-verdicts
    change_kind: added
    kind: topic
  - target: store:accounting-db
    change_kind: modified
    kind: store
  - target: external:payment-gateway
    change_kind: modified
    kind: external
`,
      "capabilities/fraud-hold/proof/proof.yaml": `
schema_version: 2
service_tests:
  - id: st:frontend
    title: Frontend renders hold banner
    component: app:frontend
    statement: Renders banner
  - id: st:checkout
    title: Checkout branches on threshold
    component: service:checkout
    statement: Branches cleanly
  - id: st:fraud
    title: Fraud detection emits verdict
    component: service:fraud-detection
    statement: Emits verdict
  - id: st:accounting
    title: Accounting persists auth state
    component: service:accounting
    statement: Persists auth state
contract_tests:
  - id: ct:fe-checkout
    title: Frontend to checkout
    from: app:frontend
    to: service:checkout
    surface: POST /api/checkout
    statement: Contract holds
  - id: ct:kafka-verdicts-accounting
    title: Fraud Detection to Accounting over fraud-verdicts
    from: service:fraud-detection
    to: service:accounting
    surface: topic:fraud-verdicts -> service:accounting
    statement: Accounting consumes FraudVerdict envelopes
end_to_end_tests:
  - id: e2e:hold
    title: High-value hold e2e
    walkthrough: wt:hold
    kind: check
    statement: End-to-end hold works
`,
    });

    const space = loadSpace(dir);
    expect(space.problems).toHaveLength(0);
    const cap = space.capabilities[0]!;
    const cov = computeCapabilityCoverage(cap);

    // Only runnable components (app:*, service:*) appear — NOT topic:*, store:*, external:*
    expect(cov.components.map((c) => c.entity_id).sort()).toEqual([
      "app:frontend",
      "service:accounting",
      "service:checkout",
      "service:fraud-detection",
    ]);
    expect(cov.components.every((c) => c.covered)).toBe(true);

    // screen -> app, service -> store, service -> cache are excluded from cross-service seams
    expect(cov.connections.some((c) => c.from.startsWith("screen:"))).toBe(false);
    expect(cov.connections.some((c) => c.to.startsWith("store:"))).toBe(false);
    expect(cov.connections.some((c) => c.to.startsWith("cache:"))).toBe(false);

    // Both producer -> topic and topic -> consumer seams are covered by the producer -> consumer topic contract test
    expect(
      cov.connections.find(
        (c) => c.from === "service:fraud-detection" && c.to === "topic:fraud-verdicts",
      ),
    ).toMatchObject({ covered: true, test_ids: ["ct:kafka-verdicts-accounting"] });
    expect(
      cov.connections.find(
        (c) => c.from === "topic:fraud-verdicts" && c.to === "service:accounting",
      ),
    ).toMatchObject({ covered: true, test_ids: ["ct:kafka-verdicts-accounting"] });

    // Zero false-positive uncovered gaps!
    expect(cov.uncovered_gaps).toHaveLength(0);
  });

  it("evaluateCapability surfaces schema errors from unquoted colon YAML items in string arrays", () => {
    const dir = makeTempSpace({
      "workspace.yaml": "schema_version: 1\nid: workspace:bad-yaml\nname: BadYaml\n",
      "capabilities/bad-cap/capability.yaml": `
schema_version: 2
id: capability:bad-cap
title: Bad YAML
posture: shaping
approach:
  disposition: build
  rationale: Test
brief:
  problem: Test unquoted colon
`,
      "capabilities/bad-cap/design/design.yaml": `
schema_version: 2
developer_experience:
  pagination_and_idempotency:
    - Uses unquoted on_duplicate: ignore which YAML parses as an object
`,
    });

    const space = loadSpace(dir);
    const cap = space.capabilities[0]!;
    const report = evaluateCapability(space, cap);
    expect(report.passed).toBe(false);
    expect(report.errors.some((e) => e.code === "invalid_capability_design")).toBe(true);
  });
});

describe("v2 Blueprint Schema Validation", () => {
  it("validates all new optional fields across all 7 capability/initiative schemas", () => {
    expect(
      validateInitiativeFile({
        schema_version: 2,
        id: "initiative:b2b",
        title: "B2B Self-Serve",
        summary: "Enable B2B checkout",
        business_context: "Enterprise buyers need self-serve purchasing.",
        outcomes: ["Self-serve tax exemption live"],
        success_metrics: [{ metric: "Support tickets", target: "-80%", how_measured: "Zendesk tag" }],
        capabilities: [
          { capability: "capability:tax", role: "Core", summary: "Automated tax exemption." },
        ],
        decisions: [
          {
            id: "dec:provider",
            title: "Use Avalara for tax validation",
            status: "accepted",
            applies_to: ["capability:tax"],
          },
        ],
        questions: [{ id: "q:1", text: "Need EU VAT too?", status: "open" }],
      }).valid,
    ).toBe(true);

    expect(
      validateCapabilityFile({
        schema_version: 2,
        id: "capability:tax",
        title: "Tax",
        posture: "shaping",
        approach: { disposition: "build", rationale: "Core" },
        brief: {
          problem: "Manual tax refunds",
          context: "High volume",
          in_scope: ["US certificates"],
          success_metrics: [{ metric: "Latency", target: "<200ms" }],
        },
        assumptions: [{ id: "a1", statement: "Cert IDs are unique", impact_if_wrong: "Dedupe needed" }],
      }).valid,
    ).toBe(true);

    expect(
      validateWalkthroughsFile({
        schema_version: 2,
        walkthroughs: [
          {
            id: "wt:1",
            title: "Flow",
            summary: "Summary",
            actor: { name: "Shopper", kind: "user" },
            steps: [
              {
                step: 1,
                number_label: "1a",
                label: "Check Cache",
                from: "service:checkout",
                to: "cache:prices",
                kind: "cache",
                branch: { condition: "cache miss", outcome: "compute fresh price" },
                screen_state: { screen: "screen:checkout", user_sees: "Spinner" },
                api_diff: {
                  method: "GET",
                  path: "/price",
                  request_fields: [{ name: "sku", diff: "unchanged" }],
                  logic_steps: ["Check cache", "Fallback to DB"],
                },
                store_diff: {
                  store: "store:prices",
                  table: "prices",
                  columns: [{ name: "promo_cents", diff: "added" }],
                },
              },
            ],
          },
        ],
      }).valid,
    ).toBe(true);

    expect(
      validateCapabilityDesignFile({
        schema_version: 2,
        consumer_kind: "mixed",
        journey_summary: "Shopper enters certificate, partner API submits via header.",
        developer_experience: {
          persona: "Partner Engineer",
          onboarding_summary: "Use existing API key.",
          auth_and_ergonomics: ["Bearer token"],
          pagination_and_idempotency: ["Idempotency-Key header"],
        },
        screens: [
          {
            screen: "screen:checkout",
            title: "Checkout",
            change_kind: "modified",
            medium: { kind: "ast-blueprint" },
            summary: "Adds certificate input",
            what_changed: ["Added Tax Exemption field"],
            feeds_from: ["GET /cart"],
            triggers: ["POST /checkout"],
          },
        ],
        interfaces: [
          {
            surface: "POST /checkout",
            operations: [
              {
                method: "POST",
                path: "/checkout",
                change_kind: "modified",
                request_fields: [{ name: "tax_exemption_id", type: "string", diff: "added" }],
                response_fields: [{ name: "tax_exempt_amount", type: "number", diff: "added" }],
              },
            ],
          },
        ],
      }).valid,
    ).toBe(true);

    expect(
      validateCapabilityTopologyFile({
        schema_version: 2,
        components: [
          {
            target: "service:checkout",
            title: "Checkout",
            role_summary: "Owns checkout flow",
            change_kind: "modified",
            work_items: [
              {
                number: "1.1",
                title: "Validate certificate",
                summary: "Call verifier",
                logic_changes: ["Skip tax calculation when certificate valid"],
              },
            ],
          },
        ],
      }).valid,
    ).toBe(true);

    expect(
      validateCapabilityDeliveryFile({
        schema_version: 2,
        strategy_summary: "Lock contracts in Wave 0 to unblock parallel builds.",
        milestones: [{ id: "m0", name: "Wave 0" }],
        changes: [
          {
            id: "ch:1",
            title: "Expand orders table",
            target: "store:orders",
            wave: 0,
            team: "Commerce",
            plain_summary: "Add nullable exemption column",
            implements_slices: ["1.1"],
            unblocks: ["ch:2"],
            migration: { kind: "expand", summary: "Add nullable column" },
            backwards_compatibility: "Old services ignore nullable column",
            rollout: { phase: "expand", rollback_plan: "Drop unused column" },
          },
        ],
        production_rollout: [
          {
            step: 1,
            title: "Run additive migration",
            detail: "Deploy expand migration",
            verification_signal: "Zero lock timeouts",
            rollback: "No-op; column unused",
          },
        ],
      }).valid,
    ).toBe(true);

    expect(
      validateCapabilityProofFile({
        schema_version: 2,
        service_tests: [
          {
            id: "st:1",
            title: "Rejects expired cert",
            component: "service:checkout",
            category: "edge-case",
            given: "Expired cert",
            when: "Submitted",
            then: "422 error",
            proves_outcomes: ["Self-serve tax exemption live"],
            statement: "Expired certs rejected",
          },
        ],
      }).valid,
    ).toBe(true);
  });
});
