import { describe, expect, it } from "vitest";
import { buildWalkthroughMermaid } from "../src/components/capabilities/WalkthroughsView";
import type { LoadedCapabilityPayload, SpacePayload, WalkthroughDef } from "../src/types";

const minimalSpace = {
  space: { id: "project:demo", name: "Demo", kind: "project" },
  systems: [],
  components: [
    {
      component: { id: "app:frontend", name: "Storefront Web App", kind: "app" },
      screens: [
        { id: "screen:frontend/cart", name: "Cart Screen" },
        { id: "screen:frontend/checkout-confirmation", name: "Order Confirmation" },
      ],
      stores: [],
      topics: [],
    },
    { component: { id: "service:checkout", name: "Checkout Service", kind: "service" }, screens: [], stores: [], topics: [] },
    { component: { id: "service:payment", name: "Payment Service", kind: "service" }, screens: [], stores: [], topics: [] },
    {
      component: { id: "service:accounting", name: "Accounting Service", kind: "service" },
      screens: [],
      stores: [{ id: "store:accounting-db", name: "Accounting DB", kind: "database" }],
      topics: [],
    },
    { component: { id: "service:fraud-detection", name: "Fraud Detection", kind: "service" }, screens: [], stores: [], topics: [] },
  ],
  externals: [],
  unassigned_stores: [],
  unassigned_topics: [{ id: "topic:orders", name: "Orders Stream", kind: "topic" }],
  flows: [],
} as unknown as SpacePayload;

const minimalCapability = {
  id: "capability:async-fraud-hold-before-capture",
  slug: "async-fraud-hold-before-capture",
  manifest: { id: "capability:async-fraud-hold-before-capture", title: "Async Fraud Hold" },
} as unknown as LoadedCapabilityPayload;

describe("buildWalkthroughMermaid", () => {
  it("emits nested synchronous request/response arrows and async publish/consume arrows", () => {
    const wt: WalkthroughDef = {
      id: "walkthrough:test-sync-async",
      title: "Nested Sync + Async Fan-out",
      summary: "Tests request/response nesting and async queue triggers",
      actor: { name: "Shopper", kind: "user" },
      steps: [
        {
          step: 1,
          title: "Submit checkout",
          from: "screen:frontend/cart",
          to: "app:frontend",
          kind: "ui",
        },
        {
          step: 2,
          title: "Place order",
          from: "app:frontend",
          to: "service:checkout",
          kind: "call",
          api_diff: {
            method: "POST",
            path: "/api/checkout",
            response_fields: [
              { name: "orderId", type: "string" },
              { name: "paymentStatus", type: "enum(PENDING_FRAUD)" },
            ],
          },
        },
        {
          step: 3,
          title: "Authorize hold",
          from: "service:checkout",
          to: "service:payment",
          kind: "call",
          api_diff: {
            method: "gRPC",
            path: "/PaymentService/AuthorizeHold",
            response_fields: [
              { name: "authorizationId", type: "string" },
              { name: "status", type: "enum(AUTHORIZED)" },
            ],
          },
        },
        {
          step: 4,
          title: "Publish held order",
          from: "service:checkout",
          to: "topic:orders",
          kind: "publish",
        },
        {
          step: 5,
          title: "Render verification card",
          from: "app:frontend",
          to: "screen:frontend/checkout-confirmation",
          kind: "return",
        },
        {
          step: 6,
          title: "Consume held order",
          from: "topic:orders",
          to: "service:accounting",
          kind: "consume",
        },
        {
          step: 7,
          title: "Record auth hold",
          from: "service:accounting",
          to: "store:accounting-db",
          kind: "write",
          store_diff: {
            store: "store:accounting-db",
            table: "payment_authorizations",
            op: "INSERT",
          },
        },
      ],
    };

    const mmd = buildWalkthroughMermaid(wt, minimalSpace, minimalCapability);

    // Nested sync call: Checkout calls Payment -> Payment returns to Checkout BEFORE Checkout publishes to Orders
    const authReqIdx = mmd.indexOf("Checkout->>Payment: 3. Authorize hold");
    const authRespIdx = mmd.indexOf("Payment-->>Checkout: Response (authorizationId, status)");
    const pubIdx = mmd.indexOf("Checkout-)Orders_Stream: 4. Publish held order");
    const placeOrderRespIdx = mmd.indexOf("Checkout-->>Frontend: Response (orderId, paymentStatus)");
    const renderConfirmIdx = mmd.indexOf("Frontend-->>Checkout_Confirmation: 5. Render verification card");
    const consumeIdx = mmd.indexOf("Orders_Stream-)Accounting: 6. Consume held order");

    expect(authReqIdx, mmd).toBeGreaterThan(-1);
    expect(authRespIdx, mmd).toBeGreaterThan(authReqIdx);
    expect(pubIdx, mmd).toBeGreaterThan(authRespIdx);
    expect(placeOrderRespIdx, mmd).toBeGreaterThan(pubIdx);
    expect(renderConfirmIdx, mmd).toBeGreaterThan(placeOrderRespIdx);
    expect(consumeIdx, mmd).toBeGreaterThan(renderConfirmIdx);

    // Async publish/consume must NOT generate synthetic synchronous responses
    expect(mmd).not.toContain("Orders_Stream-->>Checkout");
    expect(mmd).not.toContain("Accounting-->>Orders_Stream");

    // DB write should activate Accounting DB, emit INSERT OK response, and deactivate
    expect(mmd).toContain("Accounting->>Accounting_DB: 7. Record auth hold");
    expect(mmd).toContain("activate Accounting_DB");
    expect(mmd).toContain("Accounting_DB-->>Accounting: INSERT OK (payment_authorizations)");
    expect(mmd).toContain("deactivate Accounting_DB");

    // Async consumer handler (Accounting) and UI handler (Frontend) get balanced activation boxes
    expect(mmd).toContain("activate Frontend");
    expect(mmd).toContain("deactivate Frontend");
    expect(mmd).toContain("activate Accounting");
    expect(mmd).toContain("deactivate Accounting");

    // Every activate must have an exact matching deactivate
    const activates = (mmd.match(/^\s+activate /gm) ?? []).length;
    const deactivates = (mmd.match(/^\s+deactivate /gm) ?? []).length;
    expect(activates, mmd).toBe(deactivates);
  });

  it("does not duplicate response arrows when an explicit return step closes a call", () => {
    const wt: WalkthroughDef = {
      id: "walkthrough:explicit-return",
      title: "Explicit Return",
      summary: "Call followed by explicit return step",
      steps: [
        {
          step: 1,
          title: "Void card hold",
          from: "service:checkout",
          to: "service:payment",
          kind: "call",
          api_diff: { response_fields: [{ name: "status", type: "enum(VOIDED)" }] },
        },
        {
          step: 2,
          title: "Confirm void complete",
          from: "service:payment",
          to: "service:checkout",
          kind: "return",
        },
      ],
    };

    const mmd = buildWalkthroughMermaid(wt, minimalSpace, minimalCapability);
    const returnMatches = mmd.match(/Payment-->>Checkout/g) ?? [];
    expect(returnMatches, mmd).toHaveLength(1);
    expect(mmd).toContain("Payment-->>Checkout: 2. Confirm void complete");
    expect(mmd).toContain("deactivate Payment");
  });
});
