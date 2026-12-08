import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildIndex,
  buildSpaceGapLedger,
  buildStepGraph,
  classifyExternalDeterministically,
  classifySpaceExternals,
  computeCompleteness,
  loadSpace,
  promoteExternalToSystem,
  updateExternalClassification,
} from "../src/index.js";

const tmpDirs: string[] = [];

function makeTempSpace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-ext-classify-"));
  tmpDirs.push(dir);
  fs.writeFileSync(
    path.join(dir, "workspace.yaml"),
    `schema_version: 1\nid: test-ws\nname: Test WS\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "domains.yaml"),
    `schema_version: 1\ndomains:\n  - id: domain:workshop-experience\n    name: Workshop Experience\n    purpose: Workshop diagnostics and repair\n`,
    "utf8",
  );
  // A mapped system that calls an external we will promote
  const compDir = path.join(dir, "systems", "demo-app", "components", "api");
  fs.mkdirSync(path.join(compDir, "handlers"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "systems", "demo-app", "system.yaml"),
    `id: demo-app\nname: Demo App\npurpose: Calls externals\ndomain: domain:workshop-experience\nmapped: true\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(compDir, "component.yaml"),
    `id: api\nname: API\nkind: service\ndoes: Calls VIDA and Santander\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(compDir, "contracts.yaml"),
    `interfaces:\n  - id: interface:api.http\n    kind: rest\n    known_from: implementation\n    entries:\n      - id: endpoint:api.health\n        method: GET\n        path: /health\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(compDir, "handlers", "health.yaml"),
    `handlers:\n  - id: handler:api.health\n    trigger: endpoint:api.health\n    status: verified\n    summary: Checks VIDA and Santander\n    steps:\n      - id: s1\n        call: endpoint:vida-oracle.lookup\n      - id: s2\n        call: external:santander-finance\n`,
    "utf8",
  );

  // Externals: well-known 3rd party, internal org system, sister-org edge
  const writeExt = (slug: string, yaml: string, contracts?: string) => {
    const extDir = path.join(dir, "externals", slug);
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(path.join(extDir, "external.yaml"), yaml, "utf8");
    if (contracts) fs.writeFileSync(path.join(extDir, "contracts.yaml"), contracts, "utf8");
  };

  writeExt(
    "santander-finance",
    `id: santander-finance\nname: Santander Consumer Finance\nsummary: Financing partner bank\n`,
  );
  writeExt(
    "microsoft-entra-id",
    `id: microsoft-entra-id\nname: Microsoft Entra ID\nsummary: OAuth2 identity provider\n`,
  );
  writeExt(
    "launchdarkly",
    `id: launchdarkly\nname: LaunchDarkly\nsummary: Feature flagging SaaS\n`,
  );
  writeExt(
    "vida-oracle",
    `id: vida-oracle\nname: VIDA Diagnostic Oracle\nsummary: Internal workshop diagnostic system\n`,
    `interfaces:\n  - id: interface:vida-oracle.http\n    kind: rest\n    known_from: consumer-observed\n    entries:\n      - id: endpoint:vida-oracle.lookup\n        method: GET\n        path: /lookup\n`,
  );
  writeExt(
    "c3-digital-twin",
    `id: c3-digital-twin\nname: C3 Digital Twin\nsummary: Sister-org connected vehicle twin\n`,
  );
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("external-classifier", () => {
  it("deterministically matches well-known third-party vendors and leaves internal systems for LLM", () => {
    const santander = classifyExternalDeterministically("santander-consumer-finance", { id: "santander-consumer-finance", name: "Santander" });
    expect(santander?.vendor).toBe("Santander");
    expect(santander?.role).toBe("business");

    const entra = classifyExternalDeterministically("microsoft-entra-id", { id: "microsoft-entra-id", name: "Microsoft Entra ID" });
    expect(entra?.vendor).toBe("Microsoft");
    expect(entra?.role).toBe("infrastructure");

    const ld = classifyExternalDeterministically("launchdarkly", { id: "launchdarkly", name: "LaunchDarkly" });
    expect(ld?.vendor).toBe("LaunchDarkly");
    expect(ld?.role).toBe("infrastructure");

    expect(classifyExternalDeterministically("vida-diagnostic-oracle", { id: "vida-diagnostic-oracle", name: "VIDA Diagnostic Oracle" })).toBeNull();
    expect(classifyExternalDeterministically("grip-order", { id: "grip-order", name: "GRIP Order API" })).toBeNull();
  });

  it("classifies vendors, promotes in-org externals to mapped:false systems, and reports gaps accurately", () => {
    const dir = makeTempSpace();

    // 1. Classify known third-party vendors
    const res = classifySpaceExternals(dir, { apply: true });
    expect(res.matched.map((m) => m.slug).sort()).toEqual(["launchdarkly", "microsoft-entra-id", "santander-finance"]);
    expect(res.needs_llm.map((n) => n.slug).sort()).toEqual(["c3-digital-twin", "vida-oracle"]);

    // 2. Mark sister-org edge as internal_unmapped (no_access)
    updateExternalClassification(dir, "c3-digital-twin", {
      boundary: "internal_unmapped",
      access: "no_access",
      access_note: "Owned by Connected Vehicle org; no repo access",
    });

    // 3. Promote VIDA to mapped: false system inside domain:workshop-experience
    const promoted = promoteExternalToSystem(dir, "vida-oracle", {
      domain: "domain:workshop-experience",
    });
    expect(promoted.from_id).toBe("external:vida-oracle");
    expect(promoted.to_id).toBe("system:vida-oracle");
    expect(promoted.contracts_migrated).toBe(true);
    expect(fs.existsSync(path.join(dir, "externals", "vida-oracle"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "systems", "vida-oracle", "system.yaml"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "systems", "vida-oracle", "contracts.yaml"))).toBe(true);

    // 4. Reload space & verify gap ledger
    const model = loadSpace(dir);
    expect(model.problems).toEqual([]);
    const index = buildIndex(model);
    const stepGraph = buildStepGraph(model);
    const completeness = computeCompleteness(model, index);
    const ledger = buildSpaceGapLedger({ model, index, completeness, stepGraph });
    const codes = ledger.entries.map((e) => `${e.code}:${e.subject.entity_id ?? ""}:${e.severity}`);

    // Third-party vendors produce zero classification or edge gaps
    expect(codes.some((c) => c.includes("santander-finance") && (c.startsWith("unclassified_external") || c.startsWith("unscanned_internal_edge")))).toBe(false);
    expect(codes.some((c) => c.includes("microsoft-entra-id") && (c.startsWith("unclassified_external") || c.startsWith("unscanned_internal_edge")))).toBe(false);

    // Sister-org internal edge is tracked as info (no_access)
    expect(codes).toContain("unscanned_internal_edge:external:c3-digital-twin:info");

    // Promoted org-chart system is tracked as unmapped_system and keeps its endpoint valid
    expect(codes).toContain("unmapped_system:system:vida-oracle:info");
    expect(ledger.entries.filter((e) => e.code === "unresolved_ref")).toEqual([]);
  });

  it("distinguishes unplaced unscanned systems (warning) from domain-placed in-org and other-org systems (info)", () => {
    const dir = makeTempSpace();
    fs.writeFileSync(
      path.join(dir, "domains.yaml"),
      `schema_version: 1\ndomains:\n  - id: domain:workshop-experience\n    name: Workshop Experience\n    purpose: In-org workshop domain\n  - id: domain:outbound-logistics\n    name: Outbound Logistics\n    org_scope: other_org\n    purpose: Sister-org logistics domain\n`,
    );
    fs.mkdirSync(path.join(dir, "systems", "orphan-unscanned"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "systems", "orphan-unscanned", "system.yaml"),
      `id: orphan-unscanned\nname: Orphan Unscanned\npurpose: Not placed in a domain yet\nmapped: false\n`,
    );
    promoteExternalToSystem(dir, "vida-oracle", { domain: "domain:workshop-experience" });
    promoteExternalToSystem(dir, "c3-digital-twin", { domain: "domain:outbound-logistics" });

    const model = loadSpace(dir);
    const index = buildIndex(model);
    const stepGraph = buildStepGraph(model);
    const completeness = computeCompleteness(model, index);
    const ledger = buildSpaceGapLedger({ model, index, completeness, stepGraph });

    const orphanGap = ledger.entries.find((e) => e.code === "unmapped_system" && e.subject.entity_id === "system:orphan-unscanned");
    const inOrgGap = ledger.entries.find((e) => e.code === "unmapped_system" && e.subject.entity_id === "system:vida-oracle");
    const otherOrgGap = ledger.entries.find((e) => e.code === "unmapped_system" && e.subject.entity_id === "system:c3-digital-twin");

    expect(orphanGap?.severity).toBe("warning");
    expect(orphanGap?.message).toContain("not placed in a domain");
    expect(inOrgGap?.severity).toBe("info");
    expect(inOrgGap?.message).toContain("Catalogued unscanned in-org system");
    expect(otherOrgGap?.severity).toBe("info");
    expect(otherOrgGap?.message).toContain("Catalogued unscanned other-org system");
  });
});
