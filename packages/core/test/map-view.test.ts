import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { mapGraphVersion, openSpaceStore, readIndexedMap, readMapCatalogue } from "../src/index.js";

const roots: string[] = [];
function newWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gw-map-"));
  roots.push(root);
  fs.writeFileSync(path.join(root, "workspace.yaml"), "schema_version: 1\nid: workspace:map-test\nname: Map Test\nrepos: {}\n");
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function seedTopology(root: string, systems: number, componentsPerSystem: number) {
  openSpaceStore(root).close();
  const db = new DatabaseSync(path.join(root, ".groundwork", "index.db"));
  try {
    const entity = db.prepare(`INSERT INTO entities
      (id,kind,name,system_id,component_id,component_kind,domain_id,file_path,payload_json)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    const edge = db.prepare(`INSERT INTO edges
      (kind,from_id,to_id,from_system_id,to_system_id,label) VALUES (?,?,?,?,?,?)`);
    const payload = JSON.stringify({ mapped: true, purpose: "A distinct system in the large map fixture." });
    db.exec("BEGIN");
    for (let i = 0; i < systems; i++) {
      const sys = `system:system-${i}`;
      entity.run(sys, "system", `System ${i}`, sys, null, null, `domain:domain-${i % 10}`, "system.yaml", payload);
      for (let j = 0; j < componentsPerSystem; j++) {
        const id = `service:component-${i}-${j}`;
        entity.run(id, "component", `Component ${i}-${j}`, sys, id, "service", null, "component.yaml",
          JSON.stringify({ does: "Processes requests", orientation: { zones: [{ name: "Large detail", contents: "OFF_ROUTE_EVIDENCE".repeat(200) }] } }));
        for (const target of new Set([(i + 1) % systems, (i + 2 + j) % systems, 0])) {
          const label = `Call from ${i}-${j} to ${target}`;
          edge.run("call", id, `service:component-${target}-0`, sys, `system:system-${target}`, label);
          edge.run("call", id, `service:component-${target}-0`, sys, `system:system-${target}`, label);
        }
      }
    }
    entity.run("store:unowned", "store", "Unowned store", null, null, null, null, "unowned.yaml",
      JSON.stringify({ form: "database", records: [{ id: "schema:unowned/example" }] }));
    edge.run("write", "service:component-0-0", "store:unowned", "system:system-0", null, "Write to unowned data");
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

describe("workspace map read model", () => {
  it("uses only authored labels for an unindexed workspace", () => {
    const root = newWorkspace();
    fs.mkdirSync(path.join(root, "systems/payments"), { recursive: true });
    fs.writeFileSync(path.join(root, "systems/payments/system.yaml"),
      "id: payments\nname: Payments\npurpose: Take payment\nmapped: true\n");
    expect(readIndexedMap(root, { expanded: [] })).toBeNull();
    expect(readMapCatalogue(root).systems).toMatchObject([{ id: "system:payments", system: { name: "Payments" } }]);
    expect(fs.existsSync(path.join(root, ".groundwork"))).toBe(false);
  });

  it.each([34, 68])("keeps the %i-system overview within the payload budget", systems => {
    const root = newWorkspace();
    seedTopology(root, systems, 15);
    const { graph } = readIndexedMap(root, { expanded: [] })!;
    const json = JSON.stringify(graph);
    expect(graph.systems).toHaveLength(systems);
    expect(graph.systems.reduce((sum, s) => sum + s.component_count, 0)).toBe(systems * 15);
    expect(graph.systems.every(s => s.components.length === 0)).toBe(true);
    expect(graph.edges.length).toBeGreaterThan(systems * 10);
    expect(graph.edges.some(e => e.count && e.count > 2)).toBe(true);
    expect(graph.edges).toContainEqual(expect.objectContaining({ from: "system:system-0", to: "store:unowned" }));
    expect(json).not.toContain("OFF_ROUTE_EVIDENCE");
    expect(gzipSync(json, { level: 1 }).byteLength).toBeLessThan(100 * 1024);
    expect(mapGraphVersion(readIndexedMap(root, { expanded: [] })!.graph)).toBe(mapGraphVersion(graph));
  });

  it("does not change the topology version when quality data changes", () => {
    const root = newWorkspace();
    seedTopology(root, 3, 2);
    const before = readIndexedMap(root, { expanded: [] })!;
    const db = new DatabaseSync(path.join(root, ".groundwork", "index.db"));
    try {
      db.prepare("UPDATE schema_meta SET value = ? WHERE key = 'quality_overview'").run('{"changed":true}');
      db.prepare("UPDATE schema_meta SET value = '2' WHERE key = 'revision'").run();
    } finally {
      db.close();
    }
    const after = readIndexedMap(root, { expanded: [] })!;
    expect(after.revision).toBe(2);
    expect(mapGraphVersion(after.graph)).toBe(mapGraphVersion(before.graph));
  });

  it("tracks compressed scanner evidence as an indexed input", () => {
    const root = newWorkspace();
    const evidence = path.join(root, "evidence", "example");
    fs.mkdirSync(evidence, { recursive: true });
    const file = path.join(evidence, "call-graph.json.gz");
    fs.writeFileSync(file, gzipSync('{"commit":"first"}'));
    const store = openSpaceStore(root);
    try {
      fs.writeFileSync(file, gzipSync('{"commit":"second"}'));
      expect(store.sync().changed_files).toContain("evidence/example/call-graph.json.gz");
      expect(store.getQualityOverview()?.quality.counts.scanner_error.total).toBeGreaterThan(0);
    } finally {
      store.close();
    }
  });

  it("opens only the selected component's system and preserves crossing edge multiplicity", () => {
    const root = newWorkspace();
    seedTopology(root, 3, 2);
    const result = readIndexedMap(root, { expanded: [], selected: "service:component-1-0" })!;
    expect(result.selected_system).toBe("system:system-1");
    expect(result.graph.systems.map(s => s.components.length)).toEqual([0, 2, 0]);
    expect(result.graph.edges).toContainEqual(expect.objectContaining({
      from: "service:component-1-0", to: "system:system-0", kind: "call", count: 2,
    }));
    expect(result.graph.edges).toContainEqual(expect.objectContaining({
      from: "system:system-0", to: "service:component-1-0", kind: "call",
    }));
  });

  it("includes nested domain hierarchy in both catalogue and indexed map graphs", () => {
    const root = newWorkspace();
    fs.writeFileSync(path.join(root, "domains.yaml"), [
      "domains:",
      "  - id: domain:backbone",
      "    name: Commercial Backbone",
      "    purpose: Core commercial systems",
      "  - id: domain:price",
      "    name: Price",
      "    parent: domain:backbone",
      "    purpose: Pricing and tax",
      "",
    ].join("\n"));
    fs.mkdirSync(path.join(root, "systems/tax"), { recursive: true });
    fs.writeFileSync(path.join(root, "systems/tax/system.yaml"),
      "id: tax\nname: Tax\ndomain: domain:price\npurpose: Tax calculations\nmapped: true\n");

    const catalogue = readMapCatalogue(root);
    expect(catalogue.domains).toEqual([
      { id: "domain:backbone", name: "Commercial Backbone", purpose: "Core commercial systems" },
      { id: "domain:price", name: "Price", parent: "domain:backbone", purpose: "Pricing and tax" },
    ]);

    const store = openSpaceStore(root);
    try {
      store.sync();
    } finally {
      store.close();
    }
    const indexed = readIndexedMap(root, { expanded: [] })!;
    expect(indexed.graph.domains).toEqual([
      { id: "domain:backbone", name: "Commercial Backbone", purpose: "Core commercial systems" },
      { id: "domain:price", name: "Price", parent: "domain:backbone", purpose: "Pricing and tax" },
    ]);
  });

  it("returns rich indexed entity details for components, stores, and systems", () => {
    const root = newWorkspace();
    seedTopology(root, 2, 2);
    const db = new DatabaseSync(path.join(root, ".groundwork", "index.db"));
    try {
      db.prepare(`INSERT INTO entities
        (id,kind,name,system_id,component_id,summary,file_path,payload_json)
        VALUES (?,?,?,?,?,?,?,?)`).run(
        "endpoint:component-0-0/get-prices",
        "endpoint",
        "GET /api/v1/prices/{id}",
        "system:system-0",
        "service:component-0-0",
        "Fetch price by ID",
        "contracts.yaml",
        JSON.stringify({ method: "GET", path: "/prices/{id}", base_path: "/api/v1", interface_kind: "http" }),
      );
      db.prepare(`INSERT INTO gaps
        (layer,id,axis,code,severity,blocking,subject_kind,subject_id,system_id,component_id,message)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        "model_quality",
        "gap:1",
        "coverage",
        "unmodeled_connection",
        "warning",
        0,
        "component",
        "service:component-0-0",
        "system:system-0",
        "service:component-0-0",
        "Unmodeled HTTP call to Tax Calculator",
      );
    } finally {
      db.close();
    }

    const store = openSpaceStore(root);
    try {
      const compDetail = store.getMapEntityDetail("service:component-0-0");
      expect(compDetail).toMatchObject({
        id: "service:component-0-0",
        kind: "component",
        component_kind: "service",
        gaps: 1,
        endpoints: [
          expect.objectContaining({ method: "GET", path: "/api/v1/prices/{id}", summary: "Fetch price by ID" }),
        ],
        findings: [
          expect.objectContaining({ code: "unmodeled_connection", severity: "warning", blocking: false }),
        ],
      });

      const storeDetail = store.getMapEntityDetail("store:unowned");
      expect(storeDetail).toMatchObject({
        id: "store:unowned",
        kind: "store",
        records: [expect.objectContaining({ id: "schema:unowned/example", table: "example" })],
      });

      const sysDetail = store.getMapEntityDetail("system:system-0");
      expect(sysDetail?.children).toHaveLength(2);
    } finally {
      store.close();
    }
  });
});
