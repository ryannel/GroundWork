import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { apiObservationRole } from "@groundwork/schema";
import { scanRepository } from "../src/scan-repo.js";

const scratch: string[] = [];
function repo(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-quality-"));
  scratch.push(dir);
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  return dir;
}
afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it("resolves imported routers per mount, retaining guards and source files", async () => {
  const dir = repo({
    "package.json": JSON.stringify({ name: "shop", dependencies: { express: "4" } }),
    "src/index.ts": `import express from "express";
import orders from "./orders";
import { unused } from "./unused";
const app = express();
app.use("/api", auth, orders);
if (flags.preview) app.use("/preview", orders);
else app.use("/stable", orders);
`,
    "src/orders/index.ts": `import { Router as makeRouter } from "express";
const orders = makeRouter();
orders.get("/:id", load);
export default orders;`,
    "src/unused.ts": `import { Router } from "express";
export const unused = Router();
unused.get("/hidden", load);`,
  });
  const result = await scanRepository(dir);
  const routes = result.inventory.surfaces.filter(s => s.extractor === "ts-router");
  expect(routes.filter(s => apiObservationRole(s) === "implementation").map(s => s.details?.path)).toEqual(["/api/:id"]);
  expect(routes.find(s => s.details?.path === "/api/:id")).toMatchObject({
    file: "src/orders/index.ts", lines: [3, 3], details: { mounts: [{ file: "src/index.ts", line: 5 }] },
  });
  expect(routes.find(s => s.details?.path === "/stable/:id")?.details?.guards).toMatchObject([{ expression: "!(flags.preview)" }]);
  expect(routes.filter(s => apiObservationRole(s) === "conditional")).toHaveLength(2);
  expect(routes.filter(s => apiObservationRole(s) === "router_fragment")).toHaveLength(1);
});

it("distinguishes an empty API host, a client configuration and a library in neighbouring packages", async () => {
  const pkg = JSON.stringify({ name: "host", scripts: { start: "node server.js" }, dependencies: { express: "4" } });
  const files = {
    "api/package.json": pkg,
    "api/server.js": "export const x = 1;",
    "api/openapi.json": '{"openapi":"3.0.0","paths":{"/items":{"get":{}}}}',
    "api/client/openapi.json": '{"openapi":"3.0.0","paths":{"/orders":{"get":{}}}}',
    "lib/package.json": JSON.stringify({ name: "lib", devDependencies: { express: "4" } }),
    "lib/helper.js": 'app.get("/items", load);',
    "invalid/openapi.json": "{ broken",
  };
  const dir = repo(files);
  const result = await scanRepository(dir);
  expect(result.repository.diagnostics?.issues).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: "no_observed_inbound_api", package_root: "api" }),
    expect.objectContaining({ code: "no_observed_outbound_api", package_root: "api" }),
    expect.objectContaining({ code: "invalid_api_spec", file: "invalid/openapi.json" }),
  ]));
  expect(result.inventory.cross_checks.find(c => c.scope === "package:api")).toMatchObject({ matched: 0, code_count: 0, spec_count: 1 });
  fs.writeFileSync(path.join(dir, "api/server.js"), 'import express from "express";\nconst app = express();\napp.get("/items", handler);\nfetch("/orders");');
  const fixed = await scanRepository(dir);
  expect(fixed.repository.diagnostics?.issues?.filter(i => i.package_root === "api")).toEqual([]);
});

it("resolves a typed DbSet through its context snapshot, while cache and commit calls stay unbound", async () => {
  const dir = repo({
    "Shop.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"/>',
    "ShopContext.cs": `class ShopContext : DbContext {
      public DbSet<Order> Orders { get; set; }
    }`,
    "ShopModelSnapshot.cs": `[DbContext(typeof(ShopContext))]
class ShopModelSnapshot : ModelSnapshot {
void Build(ModelBuilder modelBuilder) {
modelBuilder.Entity("Shop.Order", b => {
  b.ToTable("order_rows");
});
}}`,
    "Reader.cs": `class Reader {
      private ShopContext ctx;
      public async Task Run(Cache cache) {
        await ctx.Orders.ToListAsync();
        await cache.Orders.ToListAsync();
        await ctx.SaveChangesAsync();
      }
    }`,
  });
  const result = await scanRepository(dir);
  const logic = Object.values(result.callGraph.logic_by_symbol).flat();
  expect(logic.filter(n => n.surface_id === "table:order_rows")).toMatchObject([
    { target: "ctx.Orders.ToListAsync", kind: "db_read" },
  ]);
});

it("resolves package-local listener settings and retains conflicting or missing values as warnings", async () => {
  const dir = repo({
    "pom.xml": "<project><artifactId>orders</artifactId></project>",
    "src/main/resources/application.properties": "orders.topic=orders-created\nreturns.topic=returns\n",
    "src/main/resources/application-dev.properties": "returns.topic=dev-returns\n",
    "src/main/java/Consumer.java": [
      'class Consumer {',
      '  @KafkaListener(topics = "${orders.topic}")',
      '  void orders() {}',
      '  @KafkaListener(topics = {"a", "b"})',
      '  void audits() {}',
      '  @KafkaListener(topics = "${returns.topic}")',
      '  void returns() {}',
      '  @KafkaListener(topics = "#{\'${missing}\'.split(\',\')}")',
      '  void missing() {}',
      '}',
    ].join("\n"),
    "openapi.yaml": "# pending implementation\n",
    "pages/report.tsx": "export default function Report() { return <div/>; }",
  });
  const result = await scanRepository(dir);
  const channels = result.inventory.surfaces.filter(s => s.kind === "subscription").map(s => s.details?.channel);
  expect(channels.sort()).toEqual(["a", "b", "orders-created"]);
  expect(result.inventory.surfaces.some(s => s.kind === "screen")).toBe(false);
  const issues = result.repository.diagnostics?.issues ?? [];
  expect(issues.filter(i => i.code === "unresolved_message_channel").map(i => i.line)).toEqual([6, 8]);
  expect(issues.some(i => i.code === "empty_api_spec")).toBe(true);
});
