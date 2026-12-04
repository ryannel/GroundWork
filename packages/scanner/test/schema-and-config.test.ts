import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanRepository } from "../src/scan-repo.js";

const tmpDirs: string[] = [];

function makeTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-scan-schema-"));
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

describe("SQL DDL, Tree-sitter ORM, NSwag, Config URL, and Manifest scanners", () => {
  it("extracts SQL DDL columns, PKs, inline FKs, table-level FKs, and cross-file ALTER TABLE FKs", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({ name: "sql-service", dependencies: {} }),
      "migrations/001_init.sql": `
        CREATE TABLE customers (
          id UUID PRIMARY KEY,
          email VARCHAR(255) NOT NULL,
          created_at TIMESTAMP WITH TIME ZONE
        );
        CREATE TABLE orders (
          id UUID NOT NULL,
          customer_id UUID NOT NULL REFERENCES customers(id),
          total DECIMAL(18, 2) NOT NULL,
          PRIMARY KEY (id)
        );
        CREATE TABLE order_items (
          id UUID PRIMARY KEY,
          order_id UUID NOT NULL,
          sku TEXT NOT NULL,
          CONSTRAINT fk_order FOREIGN KEY (order_id) REFERENCES orders(id)
        );
        CREATE TABLE invoices (
          id UUID PRIMARY KEY,
          order_id UUID NOT NULL
        );
      `,
      "migrations/002_fks.sql": `
        ALTER TABLE invoices ADD CONSTRAINT fk_inv_order FOREIGN KEY (order_id) REFERENCES orders(id);
      `,
    });

    const res = await scanRepository(repo);
    const tables = res.inventory.surfaces.filter((s) => s.kind === "table" && s.extractor === "sql-ddl");
    expect(tables).toHaveLength(4);

    const byName = new Map(tables.map((t) => [String(t.details?.table), t]));
    const ordersCols = byName.get("orders")?.details?.column_defs as Array<Record<string, unknown>>;
    expect(ordersCols).toHaveLength(3);
    expect(ordersCols.find((c) => c.name === "id")).toMatchObject({ primary_key: true, required: true });
    expect(ordersCols.find((c) => c.name === "customer_id")).toMatchObject({ references: "customers.id", required: true });

    const itemCols = byName.get("order_items")?.details?.column_defs as Array<Record<string, unknown>>;
    expect(itemCols.find((c) => c.name === "order_id")).toMatchObject({ references: "orders.id" });

    const invCols = byName.get("invoices")?.details?.column_defs as Array<Record<string, unknown>>;
    expect(invCols.find((c) => c.name === "order_id")).toMatchObject({ references: "orders.id" });

    // No empty-table or disconnected-ERD warnings when columns and FKs are present
    expect(res.warnings.some((w) => w.includes("0 columns"))).toBe(false);
    expect(res.warnings.some((w) => w.includes("disconnected ERD"))).toBe(false);
  });

  it("extracts EF Core ModelSnapshot PKs & FKs, Tree-sitter C# [Table] entities, NSwag target service, config URLs, and csproj deps", async () => {
    const repo = makeTempRepo({
      "Api/Api.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web">
        <ItemGroup>
          <ProjectReference Include="..\\Shared\\VolvoCars.Shared.csproj" />
          <PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" />
        </ItemGroup>
      </Project>`,
      "Api/Migrations/AppDbContextModelSnapshot.cs": `
        partial class AppDbContextModelSnapshot : ModelSnapshot
        {
          protected override void BuildModel(ModelBuilder modelBuilder)
          {
            modelBuilder.Entity("App.Parent", b =>
            {
              b.Property<Guid>("Id").HasColumnType("uuid");
              b.Property<string>("Name").IsRequired().HasColumnType("text");
              b.HasKey("Id");
              b.ToTable("parents");
            });

            modelBuilder.Entity("App.Child", b =>
            {
              b.Property<Guid>("Id").HasColumnType("uuid");
              b.Property<Guid>("ParentId").HasColumnType("uuid");
              b.HasKey("Id");
              b.ToTable("children");
            });

            modelBuilder.Entity("App.Child", b =>
            {
              b.HasOne("App.Parent", "Parent")
                .WithMany("Children")
                .HasForeignKey("ParentId")
                .OnDelete(DeleteBehavior.Cascade);
            });
          }
        }
      `,
      "Api/Models/LineItem.cs": `
        using System;
        using System.ComponentModel.DataAnnotations;
        using System.ComponentModel.DataAnnotations.Schema;

        [Table("line_items")]
        public class LineItem
        {
          [Key]
          public Guid Id { get; set; }
          [Required]
          public string Code { get; set; }
          [ForeignKey("Order")]
          public Guid OrderId { get; set; }
          public Order Order { get; set; }
        }
      `,
      "Api/AssortmentAPI.nswag": JSON.stringify({
        documentGenerator: {
          fromDocument: {
            url: "https://gpe.volvocars.biz/product-configuration-facade/swagger/v1/swagger.json",
          },
        },
        codeGenerators: {
          openApiToCSharpClient: {
            className: "AssortmentAPIProxy",
          },
        },
      }),
      "Api/appsettings.json": JSON.stringify({
        Services: {
          PricingCatalogApi: {
            BaseUrl: "https://gpe.volvocars.biz/pricing-catalog-api/v1",
          },
        },
      }),
    });

    const res = await scanRepository(repo);

    // EF Core ModelSnapshot PK + FK
    const children = res.inventory.surfaces.find((s) => s.extractor === "efcore-snapshot" && s.details?.table === "children");
    expect(children).toBeDefined();
    const childCols = children?.details?.column_defs as Array<Record<string, unknown>>;
    expect(childCols.find((c) => c.name === "Id")).toMatchObject({ primary_key: true });
    expect(childCols.find((c) => c.name === "ParentId")).toMatchObject({ references: "parents.Id" });

    // Tree-sitter C# [Table] entity columns + FK
    const lineItems = res.inventory.surfaces.find((s) => s.extractor === "efcore-entity" && s.details?.table === "line_items");
    expect(lineItems).toBeDefined();
    const lineCols = lineItems?.details?.column_defs as Array<Record<string, unknown>>;
    expect(lineCols.find((c) => c.name === "Id")).toMatchObject({ primary_key: true });
    expect(lineCols.find((c) => c.name === "OrderId")).toMatchObject({ references: "Order.id" });

    // NSwag preserves target_service and base path
    const nswag = res.inventory.surfaces.find((s) => s.extractor === "nswag-client");
    expect(nswag?.details).toMatchObject({
      target_service: "product-configuration-facade",
      path: "/product-configuration-facade",
    });

    // Structured config-service-url extraction
    const cfgUrl = res.inventory.surfaces.find((s) => s.extractor === "config-service-url");
    expect(cfgUrl?.details).toMatchObject({
      target_service: "pricing-catalog-api",
      host: "gpe.volvocars.biz",
    });

    // Internal csproj ProjectReference -> module_dep
    const modDep = res.inventory.surfaces.find((s) => s.kind === "module_dep" && s.extractor === "csproj-ref");
    expect(modDep?.details).toMatchObject({ from: "Api", to: "VolvoCars.Shared" });
  });

  it("extracts Java JPA @Entity columns and @ManyToOne/@JoinColumn FKs via Tree-sitter AST", async () => {
    const repo = makeTempRepo({
      "pom.xml": `<project><artifactId>orders-java</artifactId></project>`,
      "src/main/java/com/acme/OrderItem.java": `
        package com.acme;
        import jakarta.persistence.*;
        import java.util.UUID;

        @Entity
        @Table(name = "order_items")
        public class OrderItem {
          @Id
          private UUID id;

          @Column(name = "sku_code", nullable = false)
          private String sku;

          @ManyToOne
          @JoinColumn(name = "order_id", referencedColumnName = "id", nullable = false)
          private Order order;
        }
      `,
    });

    const res = await scanRepository(repo);
    const tbl = res.inventory.surfaces.find((s) => s.extractor === "spring-data-entity" && s.details?.table === "order_items");
    expect(tbl).toBeDefined();
    const cols = tbl?.details?.column_defs as Array<Record<string, unknown>>;
    expect(cols.find((c) => c.name === "id")).toMatchObject({ primary_key: true, required: true });
    expect(cols.find((c) => c.name === "sku_code")).toMatchObject({ required: true });
    expect(cols.find((c) => c.name === "order_id")).toMatchObject({ references: "Order.id", required: true });
  });

  it("filters non-screen helper files under pages/, indexes .env* URLs, and extracts Backstage catalog-info.yaml deps", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({ name: "connect-ui", dependencies: { next: "14" } }),
      ".env.production": `
        ORDERS_API_URL=https://orders.volvocars.biz/orders-api/v1
        ANALYTICS_KEY=abc123
      `,
      "catalog-info.yaml": `
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: connect-ui
spec:
  system: connect
  owner: cld-connect-sg
  dependsOn:
    - component:default/orders-api
  consumesApis:
    - api:rdm-api
`,
      "src/pages/orders/index.tsx": `export default function OrdersPage() { return <main>Orders</main>; }`,
      "src/pages/orders/[id].tsx": `export default function OrderDetailPage() { return <main>Detail</main>; }`,
      "src/pages/orders/components/OrderCard.tsx": `export function OrderCard() { return <div>Card</div>; }`,
      "src/pages/orders/hooks/useOrders.ts": `export function useOrders() { return []; }`,
      "src/pages/orders/cells/StatusCell.tsx": `export function StatusCell() { return <span>ok</span>; }`,
      "src/pages/orders/ChangeStatusDialog.tsx": `export function ChangeStatusDialog() { return <div>Dialog</div>; }`,
      "src/pages/orders/editorUtils.ts": `export const formatOrder = (x: string) => x.trim();`,
      "src/api/client.ts": "export const load = () => fetch(`${process.env.ORDERS_API_URL}/orders`);",
    });

    const res = await scanRepository(repo);

    // Only real pages become screens — subcomponents, hooks, cells, dialogs, and plain utils are excluded
    const screens = res.inventory.surfaces.filter((s) => s.kind === "screen").map((s) => s.surface_id).sort();
    expect(screens).toEqual(["screen:/orders", "screen:/orders/{id}"]);

    // .env.production service URL is extracted as a config-service-url surface
    const envCfg = res.inventory.surfaces.find((s) => s.extractor === "config-service-url" && s.details?.host === "orders.volvocars.biz");
    expect(envCfg?.details).toMatchObject({ target_service: "orders-api", host: "orders.volvocars.biz" });

    // ${process.env.ORDERS_API_URL} in fetch() is resolved to concrete host
    const resolvedFetch = res.inventory.surfaces.find((s) => s.extractor === "ts-fetch" && s.details?.host === "orders.volvocars.biz");
    expect(resolvedFetch).toBeDefined();
    expect(resolvedFetch?.details?.dynamic).toBeUndefined();

    // Backstage catalog-info.yaml dependsOn & consumesApis emit module_dep surfaces
    const bsDeps = res.inventory.surfaces
      .filter((s) => s.kind === "module_dep" && s.extractor === "backstage-catalog")
      .map((s) => s.details?.to)
      .sort();
    expect(bsDeps).toEqual(["orders-api", "rdm-api"]);
  });
});

it("distinguishes an explicitly empty table, a reference, and a declared field", async () => {
  const root = makeTempRepo({
    "schema.sql": 'CREATE TABLE empty_table ();\nCREATE TABLE inherited (LIKE other_table);\nCREATE TABLE quoted ("invoice-id" uuid);',
    "package.json": '{"name":"sample"}',
    ".pnp.cjs": 'app.get("/generated",handler);',
  });
  const result = await scanRepository(root);
  const tables = result.inventory.surfaces.filter(s => s.kind === "table");
  expect(tables.find(s => s.details?.table === "empty_table")?.details?.explicitly_empty).toBe(true);
  expect(tables.find(s => s.details?.table === "inherited")?.details?.source_declares_columns).toBeUndefined();
  expect(tables.find(s => s.details?.table === "quoted")?.details).toMatchObject({ source_declares_columns: true, columns: ["invoice-id"] });
  expect(result.inventory.surfaces.some(s => s.file === ".pnp.cjs")).toBe(false);
});

it("extracts Helm release and K8s ConfigMap URLs with source/target services, filters telemetry noise, and flags unparsed YAML URLs", async () => {
  const root = makeTempRepo({
    "helm-releases/environmental-dgs/weu-production.yaml": `
image:
  repository: ghcr.io/volvo-cars/graphql-federation/environmental-dgs
config:
  CPAM_API: https://federated-graph.weu-prod.ecpaz.volvocars.biz/cpam-facade/cpam
  OTEL_EXPORTER_OTLP_ENDPOINT: https://otel.internal.volvocars.biz
  SENTRY_DSN: https://sentry.io/12345
`,
    "azure/car-spec-adapter/base/config.yaml": `
apiVersion: v1
kind: ConfigMap
metadata:
  name: car-spec-adapter-config
data:
  CPAM_API: http://cpam-facade/cpam
  ELASTIC_APM_SERVER_URL: https://apm.internal.volvocars.biz
`,
    "deploy/overlay/dev/env.yaml": `
- op: add
  path: /spec/template/spec/containers/0/env/-
  value:
    name: ORDER_STATUS_TRACKING_API_BASE_PATH
    value: https://cds-om-ost-service-api.weu-dev.ecpaz.volvocars.biz
- op: add
  path: /spec/template/spec/containers/0/env/-
  value:
    name: OTEL_EXPORTER_OTLP_ENDPOINT
    value: http://observability-receiver.observability.svc.cluster.local:4318
`,
    "deployments/broken-service/config.yaml": `
config:
  BROKEN_API_URL: https://target-svc.weu-prod.volvocars.biz/api
  bad_indent: [unclosed
`,
  });

  const result = await scanRepository(root);
  const outbounds = result.inventory.surfaces.filter((s) => s.kind === "outbound_call");

  // Helm release URL extracted with source_service and gateway-path target_service
  const helmHit = outbounds.find((s) => s.file === "helm-releases/environmental-dgs/weu-production.yaml");
  expect(helmHit).toBeDefined();
  expect(helmHit?.extractor).toBe("helm-release-url");
  expect(helmHit?.details).toMatchObject({
    source_service: "environmental-dgs",
    target_service: "cpam-facade",
    config_key: "CPAM_API",
  });

  // K8s ConfigMap bare hostname (`http://cpam-facade/cpam`) resolves target_service to `cpam-facade`, NOT `cpam`
  const k8sHit = outbounds.find((s) => s.file === "azure/car-spec-adapter/base/config.yaml");
  expect(k8sHit).toBeDefined();
  expect(k8sHit?.details).toMatchObject({
    source_service: "car-spec-adapter",
    target_service: "cpam-facade",
    config_key: "CPAM_API",
  });

  // Kustomize JSON-6902 patch array extracts env service URLs and ignores observability-receiver
  const patchHit = outbounds.find((s) => s.file === "deploy/overlay/dev/env.yaml");
  expect(patchHit).toBeDefined();
  expect(patchHit?.details).toMatchObject({
    target_service: "cds-om-ost-service-api",
    config_key: "ORDER_STATUS_TRACKING_API_BASE_PATH",
  });

  // Telemetry / APM noise keys are filtered out
  expect(outbounds.some((s) => /OTEL|SENTRY|ELASTIC_APM/i.test(String(s.details?.config_key ?? "")))).toBe(false);

  // Malformed YAML with service URLs triggers scanner self-check issue `unparsed_config_urls`
  const issues = result.repository.diagnostics?.issues ?? [];
  expect(issues).toContainEqual(
    expect.objectContaining({
      code: "unparsed_config_urls",
      file: "deployments/broken-service/config.yaml",
    }),
  );
});
