import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  validateCapabilityDataFile,
  validateCapabilityFile,
  validateInitiativeFile,
} from "@groundwork/schema";
import {
  buildIndex,
  buildOrientBrief,
  evaluateCapability,
  evaluateInitiative,
  humanizeMessageName,
  humanizeScreenName,
  initCapability,
  loadSpace,
  synthesizeCapabilityDiff,
  synthesizeEndpointSummary,
  synthesizeJobSummary,
  synthesizeSubscriptionSummary,
  type LoadedCapability,
  type LoadedInitiative,
  type SpaceModel,
} from "../src/index.js";

function makeMinimalSpace(rootDir: string): void {
  fs.mkdirSync(path.join(rootDir, "systems", "commerce", "components", "checkout"), { recursive: true });
  fs.mkdirSync(path.join(rootDir, "systems", "commerce", "stores"), { recursive: true });
  fs.writeFileSync(
    path.join(rootDir, "workspace.yaml"),
    `schema_version: 1\nid: workspace:test-shop\nname: Test Shop\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(rootDir, "systems", "commerce", "system.yaml"),
    `id: commerce\nname: Commerce Platform\npurpose: Handles storefront browsing, checkout, and payment processing.\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(rootDir, "systems", "commerce", "components", "checkout", "component.yaml"),
    `id: checkout\nname: Checkout Service\nkind: service\ndoes: Coordinates cart pricing, payment authorization, and order creation.\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(rootDir, "systems", "commerce", "stores", "orders-db.yaml"),
    `id: orders-db\nname: Orders Database\nform: database\nowner: service:checkout\nrecords:\n  - id: tuple\n    kind: record\n    table: tuple\n    fields:\n      - id: store\n        name: store\n        type: text\n      - id: ulid\n        name: ulid\n        type: text\n`,
    "utf8",
  );
}

describe("Schema enhancements, plain-English synthesis, diff fixes, linter, and capability init", () => {
  it("validates system_context on Initiative & CapabilityBrief and summary on DataAtRestSpec & InMotionProjectionSpec", () => {
    expect(
      validateInitiativeFile({
        schema_version: 2,
        id: "initiative:checkout-safety",
        title: "Checkout Safety",
        summary: "Prevent fraudulent high-value captures.",
        system_context: "Test Shop is an online storefront that processes customer orders.",
        outcomes: ["Reduce fraud chargebacks by 80%."],
        capabilities: [{ capability: "capability:fraud-hold", role: "Core hold workflow" }],
      }).valid,
    ).toBe(true);

    expect(
      validateCapabilityFile({
        schema_version: 2,
        id: "capability:fraud-hold",
        title: "Fraud Hold",
        posture: "shaping",
        approach: { disposition: "build", rationale: "Core business rule." },
        brief: {
          system_context: "Test Shop processes customer orders via Checkout Service.",
          problem: "High-value orders are captured before fraud checks complete.",
        },
      }).valid,
    ).toBe(true);

    expect(
      validateCapabilityDataFile({
        schema_version: 2,
        at_rest: [
          {
            store: "store:orders-db",
            change_kind: "modified",
            summary: "Adds an expires_at timestamp column so expired tuples can be compacted.",
          },
        ],
        in_motion: [
          {
            id: "projection:order-placed",
            change_kind: "modified",
            summary: "Carries the payment hold identifier for downstream fraud scoring.",
            transport: "Kafka orders topic",
          },
        ],
      }).valid,
    ).toBe(true);
  });

  it("synthesizes readable plain-English endpoint, subscription, job, screen, and message descriptions", () => {
    expect(
      synthesizeEndpointSummary({ method: "POST", path: "/api/catalog/reservations" }),
    ).toBe("Creates a catalog reservation.");
    expect(
      synthesizeEndpointSummary({ method: "GET", path: "/api/orders/{id}" }),
    ).toBe("Retrieves an order by ID.");
    expect(
      synthesizeEndpointSummary({
        scannedSummary: "Reserves stock for 15 minutes during checkout.",
        method: "POST",
        path: "/api/catalog/reservations",
      }),
    ).toBe("Reserves stock for 15 minutes during checkout.");
    expect(synthesizeSubscriptionSummary("OrderStartedIntegrationEvent")).toBe(
      "Processes OrderStarted events.",
    );
    expect(synthesizeJobSummary("tuple-reaper")).toBe("Runs the Tuple Reaper background job.");
    expect(humanizeMessageName("order-started")).toBe("Order Started");
    expect(humanizeScreenName("/_authenticated/sign/:token")).toBe("Sign — By Token");
  });

  it("strips SPDX/Copyright license headers in buildOrientBrief doc_summary", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-orient-lic-"));
    try {
      makeMinimalSpace(dir);
      const model = loadSpace(dir);
      const patchedModel: SpaceModel = {
        ...model,
        evidence: {
          checkout: {
            repo_key: "checkout",
            repository: {
              schema_version: 1,
              repo_name: "checkout",
              commit: "abc123",
              branch: "main",
              dirty: false,
              scanned_at: "2026-01-01T00:00:00Z",
              scanner_version: "1.0.0",
              package_roots: [
                {
                  path: ".",
                  name: "checkout",
                  language: "go",
                  manifest: "go.mod",
                  frameworks: [],
                  capabilities: {
                    interfaces: "supported",
                    stores: "supported",
                    messages_published: "supported",
                    messages_consumed: "supported",
                    jobs: "supported",
                    outbound_calls: "supported",
                    screens: "supported",
                  },
                  key_dependencies: [],
                  repo_name: "checkout",
                },
              ],
            },
            structure: {
              schema_version: 1,
              repo_name: "checkout",
              commit: "abc123",
              scanned_at: "2026-01-01T00:00:00Z",
              packages: [
                {
                  package_root: ".",
                  name: "checkout",
                  repo_name: "checkout",
                  language: "go",
                  tier: "standard",
                  total_files: 10,
                  source_files: 8,
                  total_loc: 400,
                  doc_summary: "Copyright The OpenTelemetry Authors SPDX-License-Identifier: Apache-2.0",
                  entrypoints: [],
                  flags: [],
                  tech_stack: [],
                  modules: [
                    {
                      name: "main",
                      path: "main.go",
                      kind: "file",
                      file_count: 1,
                      source_files: 1,
                      loc: 100,
                      visibility: "public",
                      doc_summary: "Licensed under the Apache License, Version 2.0",
                    },
                  ],
                },
              ],
            },
          },
        },
        systems: model.systems.map((s) => ({
          ...s,
          system: { ...s.system, homes: { checkout: { repo: "checkout", path: "." } } },
        })),
      };
      const idx = buildIndex(patchedModel);
      const brief = buildOrientBrief(patchedModel, idx, "service:checkout");
      expect(brief?.doc_summary).toBeUndefined();
      expect(brief?.modules[0]?.doc_summary).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("deduplicates GRPC/RPC endpoints and marks altered baseline tables as modified without touching unchanged columns", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-diff-fix-"));
    try {
      makeMinimalSpace(dir);
      const space = loadSpace(dir);
      const cap: LoadedCapability = {
        id: "capability:test-diff",
        slug: "test-diff",
        dir: path.join(dir, "capabilities", "test-diff"),
        manifest: {
          schema_version: 2,
          id: "capability:test-diff",
          title: "Test Diff",
          posture: "shaping",
          approach: { disposition: "build", rationale: "Test" },
          brief: { problem: "Test problem." },
        },
        topology: {
          schema_version: 2,
          components: [
            {
              target: "service:checkout",
              change_kind: "modified",
              summary: "Adds payment authorization hold RPC.",
              adds_surfaces: ["RPC oteldemo.PaymentService/AuthorizeHold"],
              work_items: [
                {
                  number: "1.1",
                  title: "Authorize Hold RPC",
                  summary: "Expose AuthorizeHold gRPC method.",
                  api_changes: [
                    {
                      method: "GRPC",
                      path: "/oteldemo.PaymentService/AuthorizeHold",
                      change_kind: "added",
                      summary: "Places a payment authorization hold.",
                    },
                  ],
                },
              ],
            },
          ],
        },
        data: {
          schema_version: 2,
          at_rest: [
            {
              store: "store:orders-db",
              schema_changes: [
                {
                  table: "tuple",
                  add_columns: [{ name: "expires_at", type: "TIMESTAMPTZ", nullable: true }],
                },
              ],
            },
          ],
        },
        reviews: [],
        tree_sha256: "",
        revisions: [],
      };

      const res = synthesizeCapabilityDiff(space, cap);
      const checkout = res.after_systems[0]!.components.find((c) => c.id === "service:checkout")!;
      const allEntries = (checkout.contracts.interfaces ?? []).flatMap((i) => i.entries);
      // Only ONE AuthorizeHold RPC synthesized (not both GRPC and RPC)
      expect(allEntries.filter((e) => e.path?.includes("AuthorizeHold"))).toHaveLength(1);
      expect(allEntries[0]?.method).toBe("GRPC");
      expect(allEntries[0]?.path).toBe("/oteldemo.PaymentService/AuthorizeHold");

      // Existing `tuple` table is marked `modified` (NOT `added`), only `expires_at` has a diff entry
      const tupleDiff = res.diff.find((d) => d.entity_id === "schema:orders-db/tuple");
      expect(tupleDiff?.kind).toBe("modified");
      expect(res.diff.some((d) => d.entity_id === "schema:orders-db/tuple#expires_at" && d.kind === "added")).toBe(true);
      expect(res.diff.some((d) => d.entity_id === "schema:orders-db/tuple#store")).toBe(false);
      expect(res.diff.some((d) => d.entity_id === "schema:orders-db/tuple#ulid")).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lints YAML # truncation, raw IDs in prose, missing change summaries, and bare walkthrough actors", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-lint-cap-"));
    try {
      makeMinimalSpace(dir);
      const space = loadSpace(dir);
      const cap: LoadedCapability = {
        id: "capability:lint-test",
        slug: "lint-test",
        dir: path.join(dir, "capabilities", "lint-test"),
        manifest: {
          schema_version: 2,
          id: "capability:lint-test",
          title: "Update service:checkout for Step",
          posture: "shaping",
          approach: { disposition: "build", rationale: "Test" },
          brief: {
            problem: "Calls store:orders-db directly without checks.",
            outcomes: ["Keep topic:orders consistent."],
          },
        },
        walkthroughs: {
          schema_version: 2,
          walkthroughs: [
            {
              id: "walkthrough:lint-test/main",
              title: "Delegation for Recipient",
              summary: "Runs through service:checkout.",
              steps: [
                {
                  step: 1,
                  from: "Shopper",
                  to: "service:checkout",
                  kind: "call",
                },
              ],
            },
          ],
        },
        topology: {
          schema_version: 2,
          components: [
            {
              target: "service:checkout",
              change_kind: "modified",
              work_items: [
                {
                  number: "1.1",
                  title: "Update API",
                  summary: "Modifies checkout endpoint.",
                  api_changes: [{ method: "POST", path: "/orders", change_kind: "modified" }],
                  data_changes: [{ store: "store:orders-db", table: "tuple", change_kind: "modified" }],
                },
              ],
            },
          ],
        },
        proof: {
          schema_version: 2,
          service_tests: [
            {
              id: "test:lint-test/delegation",
              change: "change:lint-test/core",
              component: "service:checkout",
              given: "A 2-step sequential envelope where Recipient",
              when: "Recipient",
              then: ["Original Recipient"],
              statement: "Verifies delegation.",
            },
          ],
        },
        reviews: [],
        tree_sha256: "",
        revisions: [],
      };

      const report = evaluateCapability(space, cap);
      const codes = report.warnings.map((w) => w.code);
      expect(codes).toContain("yaml_comment_truncation");
      expect(codes).toContain("raw_id_in_prose");
      expect(codes).toContain("missing_change_summary");
      expect(codes).toContain("unknown_walkthrough_participant");

      const init: LoadedInitiative = {
        id: "initiative:lint-init",
        slug: "lint-init",
        dir: path.join(dir, "initiatives", "lint-init"),
        manifest: {
          schema_version: 2,
          id: "initiative:lint-init",
          title: "Phase",
          summary: "Updates service:checkout for safety.",
          outcomes: ["Protect store:orders-db."],
          capabilities: [],
        },
      };
      const initReport = evaluateInitiative(space, init);
      expect(initReport.warnings.map((w) => w.code)).toContain("yaml_comment_truncation");
      expect(initReport.warnings.map((w) => w.code)).toContain("raw_id_in_prose");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("scaffolds a valid v2 capability with synthesized system_context via initCapability", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cap-init-"));
    try {
      makeMinimalSpace(dir);
      const buildRes = initCapability(dir, "pre-capture-hold", {
        title: "Pre-Capture Hold",
        disposition: "build",
      });
      expect(buildRes.capability_id).toBe("capability:pre-capture-hold");
      expect(buildRes.system_context).toContain("Test Shop");
      expect(buildRes.system_context).toContain("Checkout Service");
      expect(buildRes.files_written).toEqual([
        "capability.yaml",
        "walkthroughs.yaml",
        "design/design.yaml",
        "system/topology.yaml",
        "system/data.yaml",
        "delivery/delivery.yaml",
        "proof/proof.yaml",
      ]);

      // Reload and verify the scaffolded capability passes capability check with 0 errors and 0 warnings
      const reloaded = loadSpace(dir);
      const cap = reloaded.capabilities.find((c) => c.id === "capability:pre-capture-hold");
      expect(cap).toBeDefined();
      const report = evaluateCapability(reloaded, cap!);
      expect(report.passed).toBe(true);
      expect(report.errors).toEqual([]);
      expect(report.warnings).toEqual([]);

      // Defer disposition only writes capability.yaml + walkthroughs.yaml
      const deferRes = initCapability(dir, "later-idea", { disposition: "defer" });
      expect(deferRes.files_written).toEqual(["capability.yaml", "walkthroughs.yaml"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
