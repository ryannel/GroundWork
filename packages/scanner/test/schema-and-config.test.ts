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

describe("Declarative schema, config, spec ownership, and package-root regressions", () => {
  it("extracts Prisma schema.prisma models, @map/@@map, and @relation FKs while suppressing historical migrations/*.sql", async () => {
    const repo = makeTempRepo({
      "packages/prisma/package.json": JSON.stringify({
        name: "@acme/prisma",
        dependencies: { prisma: "5.0.0", kysely: "0.27.0" },
      }),
      "packages/prisma/schema.prisma": `
        datasource db {
          provider = "postgresql"
          url      = env("DATABASE_URL")
        }

        model User {
          id        Int        @id @default(autoincrement())
          email     String     @unique @map("email_address")
          envelopes Envelope[]
          @@map("users")
        }

        model Envelope {
          id        String   @id @default(cuid())
          title     String
          userId    Int      @map("user_id")
          user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
        }
      `,
      "packages/prisma/migrations/20230101_init/migration.sql": `
        CREATE TABLE "Document" (
          "id" SERIAL PRIMARY KEY,
          "title" TEXT NOT NULL
        );
        CREATE TABLE "Template" (
          "id" SERIAL PRIMARY KEY
        );
      `,
    });

    const res = await scanRepository(repo);
    const tables = res.inventory.surfaces.filter((s) => s.kind === "table");
    const tableNames = tables.map((t) => String(t.details?.table)).sort();
    expect(tableNames).toEqual(["Envelope", "users"]);
    expect(tables.every((t) => t.extractor === "prisma-schema")).toBe(true);

    // Historical dropped tables from migrations/*.sql are not emitted
    expect(tableNames).not.toContain("Document");
    expect(tableNames).not.toContain("Template");

    const userTable = tables.find((t) => t.details?.table === "users");
    const userCols = userTable?.details?.column_defs as Array<Record<string, unknown>>;
    expect(userCols.map((c) => c.name)).toEqual(["id", "email_address"]);
    expect(userCols.find((c) => c.name === "id")).toMatchObject({ primary_key: true, required: true });

    const envTable = tables.find((t) => t.details?.table === "Envelope");
    const envCols = envTable?.details?.column_defs as Array<Record<string, unknown>>;
    // Navigation field `user` is not emitted as a column; FK attaches to mapped `user_id`
    expect(envCols.map((c) => c.name)).toEqual(["id", "title", "user_id"]);
    expect(envCols.find((c) => c.name === "user_id")).toMatchObject({ references: "users.id", required: true });
  });

  it("deduplicates multi-dialect SQL migrations preferring postgres types and applies ALTER TABLE ADD COLUMN", async () => {
    const repo = makeTempRepo({
      "go.mod": "module github.com/acme/openfga\n\ngo 1.23\n",
      "assets/migrations/postgres/001_init.sql": `
        CREATE TABLE tuple (
          store TEXT NOT NULL,
          object_id TEXT NOT NULL,
          PRIMARY KEY (store, object_id)
        );
      `,
      "assets/migrations/postgres/005_conditions.sql": `
        ALTER TABLE tuple ADD COLUMN condition_name TEXT, ADD COLUMN condition_context BYTEA;
      `,
      "assets/migrations/mysql/001_init.sql": `
        CREATE TABLE tuple (
          store VARCHAR(26) NOT NULL,
          object_id VARCHAR(256) NOT NULL,
          PRIMARY KEY (store, object_id)
        );
      `,
      "assets/migrations/sqlite/005_init.sql": `
        CREATE TABLE tuple (
          store TEXT NOT NULL,
          object_id TEXT NOT NULL,
          condition_name TEXT,
          condition_context BLOB,
          PRIMARY KEY (store, object_id)
        );
      `,
    });

    const res = await scanRepository(repo);
    const tupleTables = res.inventory.surfaces.filter((s) => s.kind === "table" && s.details?.table === "tuple");
    expect(tupleTables).toHaveLength(1);
    expect(tupleTables[0]?.file).toContain("postgres");
    expect(tupleTables[0]?.details?.dialects).toEqual(["mysql", "postgres", "sqlite"]);

    const colDefs = tupleTables[0]?.details?.column_defs as Array<Record<string, unknown>>;
    expect(colDefs.map((c) => c.name)).toEqual(["store", "object_id", "condition_name", "condition_context"]);
    // Postgres type BYTEA preferred over SQLite BLOB
    expect(colDefs.find((c) => c.name === "condition_context")?.type).toBe("BYTEA");
  });

  it("keeps .NET Redis/Valkey ConnectionStrings while filtering message brokers, merges appsettings.Development.json, and treats GrpcServices=Client .proto as outbound", async () => {
    const repo = makeTempRepo({
      "src/OrderProcessor/OrderProcessor.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`,
      "src/OrderProcessor/appsettings.json": JSON.stringify({
        ConnectionStrings: {
          EventBus: "amqp://localhost",
          RabbitMQ: "amqp://guest:guest@localhost",
          Kafka: "kafka://broker:9092",
          ServiceBus: "sb://orders.servicebus.windows.net/",
          Redis: "localhost:6379",
          Cache: "valkey:6379,abortConnect=false",
        },
      }),
      "src/OrderProcessor/appsettings.Development.json": JSON.stringify({
        ConnectionStrings: {
          postgres: "Host=localhost;Database=OrderingDB;Username=postgres",
        },
      }),
      "src/ClientApp/ClientApp.csproj": `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><UseMaui>true</UseMaui></PropertyGroup>
        <ItemGroup>
          <Protobuf Include="Services\\Basket\\Protos\\basket.proto" GrpcServices="Client" />
        </ItemGroup>
      </Project>`,
      "src/ClientApp/Services/Basket/Protos/basket.proto": `
        syntax = "proto3";
        package BasketApi;
        service Basket {
          rpc GetBasket (GetBasketRequest) returns (CustomerBasketResponse);
        }
      `,
    });

    const res = await scanRepository(repo);
    const appSettingsTables = res.inventory.surfaces.filter((s) => s.extractor === "dotnet-appsettings-store");
    expect(appSettingsTables.map((t) => `${t.details?.table}:${t.details?.store_kind}`).sort()).toEqual([
      "Cache:valkey",
      "OrderingDB:postgres",
      "Redis:redis",
    ]);
    expect(
      appSettingsTables.some((t) =>
        ["EventBus", "RabbitMQ", "Kafka", "ServiceBus"].includes(String(t.details?.table)),
      ),
    ).toBe(false);

    // ClientApp .proto with GrpcServices="Client" must NOT emit inbound route surfaces
    const clientRoutes = res.inventory.surfaces.filter((s) => s.package_root === "src/ClientApp" && s.kind === "route");
    expect(clientRoutes).toHaveLength(0);
    const clientOutbounds = res.inventory.surfaces.filter(
      (s) => s.package_root === "src/ClientApp" && s.kind === "outbound_call" && s.extractor === "protobuf-grpc",
    );
    expect(clientOutbounds).toHaveLength(1);
    expect(clientOutbounds[0]?.details).toMatchObject({ path: "/BasketApi.Basket/GetBasket", client_kind: "protobuf-client-spec" });
  });

  it("ignores static public/api and unmounted root specs, and normalizes AsyncAPI 2.6 vs 3.0 direction & WebSocket channels", async () => {
    const repo = makeTempRepo({
      "specs/core-openapi.json": JSON.stringify({
        openapi: "3.1.0",
        paths: { "/v1/meetings": { get: { operationId: "listMeetings" } } },
      }),
      "services/docs/package.json": JSON.stringify({ name: "wordloop-docs", dependencies: { next: "15.0.0" } }),
      "services/docs/public/api/core-openapi.json": JSON.stringify({
        openapi: "3.1.0",
        paths: { "/v1/meetings": { get: { operationId: "listMeetings" } } },
      }),
      "services/core/go.mod": "module github.com/acme/wordloop-core\n\ngo 1.23\n",
      "services/core/asyncapi-pubsub.yaml": `
asyncapi: "3.0.0"
info:
  title: PubSub
  version: "1.0.0"
channels:
  transcriptionJobs:
    address: transcription-jobs
operations:
  publishTranscription:
    action: send
    channel:
      $ref: "#/channels/transcriptionJobs"
`,
      "services/core/asyncapi-pubsub-v2.yaml": `
asyncapi: "2.6.0"
info:
  title: PubSub V2
  version: "1.0.0"
channels:
  transcription-jobs:
    subscribe:
      summary: Clients subscribe to transcription jobs published by core
  inbound-commands:
    publish:
      summary: Clients publish commands consumed by core
`,
      "services/core/asyncapi-ws.yaml": `
asyncapi: "3.0.0"
info:
  title: WS
  version: "1.0.0"
servers:
  prod:
    host: api.example.com
    protocol: wss
channels:
  ws:
    address: /ws
operations:
  onEntityChanged:
    action: send
    channel:
      $ref: "#/channels/ws"
  sendStartRecording:
    action: receive
    channel:
      $ref: "#/channels/ws"
`,
    });

    const res = await scanRepository(repo);
    // Neither root specs/ nor docs/public/api/ should emit owned inbound routes
    expect(res.inventory.surfaces.filter((s) => s.kind === "route")).toHaveLength(0);

    // Core AsyncAPI: transcription-jobs is ONLY a topic (not duplicated as subscription),
    // inbound-commands (2.6 publish) is a subscription, and /ws is a ws_channel (not topic+subscription)
    const coreSurfaces = res.inventory.surfaces.filter((s) => s.package_root === "services/core");
    expect(coreSurfaces.filter((s) => s.kind === "topic").map((s) => s.details?.channel)).toEqual(["transcription-jobs"]);
    expect(coreSurfaces.filter((s) => s.kind === "subscription").map((s) => s.details?.channel)).toEqual(["inbound-commands"]);
    expect(coreSurfaces.filter((s) => s.kind === "ws_channel").map((s) => s.details?.channel)).toEqual(["/ws"]);
  });

  it("detects polyglot package roots, Go versioned modules & grpc, framework additions, compose.yaml, and OTel Collector YAML", async () => {
    const repo = makeTempRepo({
      "src/agent/requirements.txt": "fastapi==0.115.0\nhttpx>=0.27.0\nfastmcp==1.0.0\n",
      "src/currency/CMakeLists.txt": "project(currency)\nfind_package(gRPC REQUIRED)\n",
      "src/email/Gemfile": "source 'https://rubygems.org'\ngem 'sinatra'\n",
      "src/quote/composer.json": JSON.stringify({ name: "otel/quote", require: { "slim/slim": "^4.0" } }),
      "src/flagd-ui/mix.exs": "defmodule FlagdUi.MixProject do\n  def project, do: [app: :flagd_ui]\n  defp deps, do: [{:phoenix, \"~> 1.7\"}, {:phoenix_live_view, \"~> 0.20\"}]\nend\n",
      "src/checkout/go.mod": [
        "module github.com/acme/checkout",
        "require (",
        "  github.com/jackc/pgx/v5 v5.7.0",
        "  cloud.google.com/go/pubsub/v2 v2.0.0",
        "  go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc v0.63.0",
        "  google.golang.org/grpc v1.79.2",
        ")",
      ].join("\n"),
      "src/payment/package.json": JSON.stringify({ name: "payment", dependencies: { "@grpc/grpc-js": "^1.12.0", kysely: "^0.27.0" } }),
      "src/recommendation/build.gradle": "dependencies { implementation 'org.springframework.grpc:spring-boot-starter-grpc-server' }\n",
      "src/worker/Worker.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`,
      "src/worker/GracePeriodService.cs": "public class GracePeriodService : BackgroundService {}\n",
      "src/hybrid/Hybrid.csproj": `<Project Sdk="Microsoft.NET.Sdk.Razor"><PropertyGroup><UseMaui>true</UseMaui></PropertyGroup></Project>`,
      "compose.yaml": `
services:
  frontend:
    depends_on:
      - checkout
    environment:
      - CHECKOUT_API_URL=http://checkout:50050
`,
      "src/otel-collector/otelcol-config-observability.yml": `
exporters:
  otlp_grpc/jaeger:
    endpoint: "jaeger:4317"
  otlp_http/prometheus:
    endpoint: "http://prometheus:9090/api/v1/otlp"
  opensearch:
    logs_index: otel-logs
    http:
      endpoint: "http://opensearch:9200"
extensions:
  opamp:
    server:
      ws:
        endpoint: wss://opamp-server:4320/v1/opamp
service:
  pipelines:
    traces:
      exporters: [otlp_grpc/jaeger]
`,
    });

    const res = await scanRepository(repo);
    const rootsByPath = new Map(res.repository.package_roots.map((r) => [r.path, r]));

    expect(rootsByPath.get("src/agent")?.language).toBe("python");
    expect(rootsByPath.get("src/agent")?.frameworks.map((f) => f.name)).toContain("fastapi");
    expect(rootsByPath.get("src/currency")?.name).toBe("currency");
    expect(rootsByPath.get("src/currency")?.frameworks.map((f) => f.name)).toContain("grpc-cpp");
    expect(rootsByPath.get("src/email")?.frameworks.map((f) => f.name)).toContain("sinatra");
    expect(rootsByPath.get("src/quote")?.frameworks.map((f) => f.name)).toContain("slim");
    expect(rootsByPath.get("src/flagd-ui")?.frameworks.map((f) => f.name)).toEqual(
      expect.arrayContaining(["phoenix", "phoenix-liveview"]),
    );

    // Go module naming & grpc version
    const checkoutFws = rootsByPath.get("src/checkout")?.frameworks ?? [];
    expect(checkoutFws.some((f) => f.name === "pgx")).toBe(true);
    expect(checkoutFws.some((f) => f.name === "pubsub")).toBe(true);
    expect(checkoutFws.some((f) => f.name === "v5" || f.name === "v2")).toBe(false);
    expect(checkoutFws.find((f) => f.name === "go-grpc")?.version).toBe("v1.79.2");

    // Node @grpc/grpc-js & kysely, Java spring-boot-starter-grpc-server, .NET MAUI & BackgroundService
    expect(rootsByPath.get("src/payment")?.frameworks.map((f) => f.name)).toEqual(
      expect.arrayContaining(["@grpc/grpc-js", "kysely"]),
    );
    expect(rootsByPath.get("src/recommendation")?.capabilities.interfaces).toBe("partial");
    expect(rootsByPath.get("src/worker")?.frameworks.map((f) => f.name)).toContain("dotnet-hosted-service");
    expect(rootsByPath.get("src/hybrid")?.frameworks.map((f) => f.name)).toContain("dotnet-maui");
    expect(rootsByPath.get("src/hybrid")?.frameworks.some((f) => f.name === "aspnetcore")).toBe(false);

    // Compose + OTel Collector surfaces & zero unparsed_config_urls
    expect(res.inventory.surfaces.some((s) => s.extractor === "docker-compose" && s.details?.to === "checkout")).toBe(true);
    expect(res.inventory.surfaces.some((s) => s.extractor === "docker-compose-env" && s.details?.target_service === "checkout")).toBe(true);
    expect(res.inventory.surfaces.some((s) => s.extractor === "otel-collector-exporter" && s.details?.target_service === "prometheus")).toBe(true);
    expect(res.inventory.surfaces.some((s) => s.extractor === "otel-collector-exporter" && s.details?.target_service === "jaeger")).toBe(true);
    expect(res.inventory.surfaces.some((s) => s.extractor === "otel-collector-exporter" && s.details?.table === "otel-logs")).toBe(true);
    expect(res.inventory.surfaces.some((s) => s.extractor === "otel-collector-extension" && s.details?.target_service === "opamp-server")).toBe(true);

    const issues = res.repository.diagnostics?.issues ?? [];
    expect(issues.some((i) => i.code === "unparsed_config_urls")).toBe(false);
    // Non-relational OpenSearch store (otel-logs) must NOT trigger relational 0-column warnings
    const warnings = res.repository.diagnostics?.warnings ?? [];
    expect(warnings.some((w) => w.includes("0 columns") || w.includes("otel-logs"))).toBe(false);
  });

  it("handles observability cluster hosts, ConfigMap embedded JSON, config/*.yaml, non-Web .csproj, and Spring Kafka ${prop:default}", async () => {
    const repo = makeTempRepo({
      "deploy/base/deployment.yaml": `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: voc-api
spec:
  template:
    spec:
      containers:
        - name: app
          env:
            - name: JAEGER_ENDPOINT
              value: http://jaeger-collector.monitoring.svc.cluster.local:14250
            - name: ALLOY_ENDPOINT
              value: http://observability-grafana-k8s-monitoring-alloy-receiver.observability.svc.cluster.local:4317
`,
      "argocd/csv-helper/configmap.yaml": `
apiVersion: v1
kind: ConfigMap
metadata:
  name: csv-helper-config
data:
  application.yaml: '{ "vista.base.url": "http://prod-api.nvista-prod.svc.cluster.local:8080/api" }'
`,
      "config/discovery.yaml": `
services:
  - name: gateway
    apiUrl: "https://gw1.api.volvocars.biz/v1/orders"
`,
      "src/Domain/Domain.csproj": `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Microsoft.AspNetCore.Http.Abstractions" Version="2.2.0" /></ItemGroup></Project>`,
      "src/main/java/com/acme/Consumer.java": `
package com.acme;
public class Consumer {
  @KafkaListener(topics = "\${censhare-ingest-topic:aftersales-product-catalog.censhare}")
  public void onEvent(String payload) {}
}
`,
    });

    const res = await scanRepository(repo);

    // Zero unparsed_config_urls: telemetry cluster hosts ignored, ConfigMap embedded JSON and config/discovery.yaml extracted
    const issues = res.repository.diagnostics?.issues ?? [];
    expect(issues.some((i) => i.code === "unparsed_config_urls")).toBe(false);
    const outbounds = res.inventory.surfaces.filter((s) => s.kind === "outbound_call");
    expect(outbounds.some((s) => s.file === "argocd/csv-helper/configmap.yaml")).toBe(true);
    expect(outbounds.some((s) => s.file === "config/discovery.yaml")).toBe(true);

    // Non-Web .csproj class library must NOT be tagged aspnetcore
    const domainRoot = res.repository.package_roots.find((r) => r.path === "src/Domain");
    expect(domainRoot?.frameworks.some((f) => f.name === "aspnetcore")).toBe(false);

    // Spring @KafkaListener ${prop:default} resolves to the default topic name
    const sub = res.inventory.surfaces.find((s) => s.kind === "subscription" && s.extractor === "spring-kafka");
    expect(sub?.details?.channel).toBe("aftersales-product-catalog.censhare");
  });

  it("extracts Azure Functions function.json bindings, C# output bindings, and enriches relative HTTP calls with config hosts", async () => {
    const repo = makeTempRepo({
      "appsettings.json": JSON.stringify({
        PricingApi: { BaseUrl: "https://pricing.internal.acme.com" },
      }),
      "SyncOrder/function.json": JSON.stringify({
        bindings: [
          { type: "httpTrigger", direction: "in", route: "orders/sync", methods: ["post"] },
          { type: "serviceBus", direction: "out", topicName: "orders.synced" },
          { type: "cosmosDB", direction: "out", databaseName: "ordersdb", containerName: "order_snapshots" },
        ],
      }),
      "NightlyCleanup/function.json": JSON.stringify({
        bindings: [
          { type: "timerTrigger", direction: "in", schedule: "0 0 2 * * *" },
        ],
      }),
      "src/App.csproj": `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Microsoft.Azure.Functions.Worker" Version="1.21.0" /></ItemGroup></Project>`,
      "src/PricingClient.cs": `
using System.Net.Http;
public class PricingClient {
  private readonly HttpClient _http;
  [ServiceBusOutput("prices.updated")]
  [CosmosDBOutput("pricingdb", "price_records")]
  public async Task<string> FetchAsync() {
    return await _http.GetStringAsync("/v1/prices/latest");
  }
}
`,
    });

    const res = await scanRepository(repo);
    const surfaces = res.inventory.surfaces;

    // function.json triggers & outputs
    expect(surfaces.some((s) => s.kind === "route" && s.extractor === "azure-functions-json" && s.details?.path === "/api/orders/sync" && s.details?.method === "POST")).toBe(true);
    expect(surfaces.some((s) => s.kind === "topic" && s.extractor === "azure-functions-json" && s.details?.channel === "orders.synced")).toBe(true);
    expect(surfaces.some((s) => s.kind === "table" && s.extractor === "azure-functions-json" && s.details?.table === "order_snapshots")).toBe(true);
    expect(surfaces.some((s) => s.kind === "job" && s.extractor === "azure-functions-json" && s.details?.name === "NightlyCleanup" && s.details?.cron === "0 0 2 * * *")).toBe(true);

    // C# Azure Functions output bindings
    expect(surfaces.some((s) => s.kind === "topic" && s.extractor === "azure-functions" && s.details?.channel === "prices.updated")).toBe(true);
    expect(surfaces.some((s) => s.kind === "table" && s.extractor === "azure-functions" && s.details?.table === "price_records")).toBe(true);

    // Relative HTTP call in PricingClient.cs enriched with configured host from appsettings.json
    const priceCall = surfaces.find(
      (s) => s.kind === "outbound_call" && s.denominator === "source_heuristic" && s.details?.path === "/v1/prices/latest",
    );
    expect(priceCall?.details?.host).toBe("pricing.internal.acme.com");
    expect(priceCall?.details?.resolved_via_config).toBe(true);
  });

  it("ignores local datastore container hostnames in docker-compose env URLs while keeping real service URLs", async () => {
    const repo = makeTempRepo({
      "docker-compose.yml": `
services:
  api:
    image: acme/search-api:latest
    environment:
      - OPENSEARCH_URL=http://opensearch:9200
      - REDIS_URL=http://redis:6379
      - MONGO_URL=http://mongodb:27017
      - PARTNER_API_URL=https://partner.internal.acme.com/v1/vehicles
`,
    });

    const res = await scanRepository(repo);
    const composeOutbounds = res.inventory.surfaces.filter((s) => s.extractor === "docker-compose-env");
    expect(composeOutbounds.map((s) => s.details?.host)).toEqual(["partner.internal.acme.com"]);
  });

  it("extracts .NET appsettings Kafka consumers (via ConsumerGroup), Elasticsearch/MongoDB collections, GrpcEndpoint, Azure KafkaTrigger, C# IEventHandler, ProduceBatchAsync, target-typed HttpRequestMessage, and fluent HTTP builders", async () => {
    const repo = makeTempRepo({
      "App.csproj": `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`,
      "Environments/appsettings.prod.json": JSON.stringify({
        FinanceApplicationBridgeKafkaOptions: {
          ConsumerGroup: "app1922-cg-1",
          KafkaTopic: "app5981.fae-external",
          KafkaEndpoint: "broker.internal:9092",
        },
        ElasticSearch: {
          IndexName: "cars-write",
        },
        MongoDb: {
          DatabaseName: "cle",
          ReservationCollection: "reservations",
          CarsCollection: "cars",
        },
        GrpcClientOptions: {
          GrpcEndpoint: "api.deu.pubsub.salesforce.com:443",
        },
      }),
      "Triggers/FinanceApplicationEventTrigger.cs": `
using Microsoft.Azure.Functions.Worker;
public class FinanceApplicationEventTrigger
{
    [Function("FinanceApplicationEventTrigger")]
    public async Task Run(
        [KafkaTrigger("FinanceApplicationBridgeKafkaOptions:KafkaEndpoint", "FinanceApplicationBridgeKafkaOptions:KafkaTopic", ConsumerGroup = "app1922-cg-1")]
        string kafkaEvent)
    {
    }
}
`,
      "Handlers/UpdateReservationTtlEventHandler.cs": `
public class UpdateReservationTtlEventHandler(
    IKafkaProducer kafkaProducer
) : IEventHandler<UpdateReservationTtlEvent>
{
    private const string StockCarReservationEventTopic = "app4687-cle-stock-car-reservation-events";
    public async Task HandleAsync(UpdateReservationTtlEvent evt)
    {
        await kafkaProducer.ProduceBatchAsync(
            StockCarReservationEventTopic,
            new[] { evt });
    }
}
`,
      "Services/InterestApiService.cs": `
using System.Net.Http;
public class InterestApiService
{
    private readonly IHttpRequestBuilder _httpRequestBuilder;
    private readonly string _baseUrl = "https://interest.internal.acme.com";
    public async Task UpdateMonitoring(string id)
    {
        var uri = $"{_baseUrl}/vcep/interest/v2/opportunities/{opportunityMonitoring?.Id}/monitoring";
        await _httpRequestBuilder.New()
            .WithMethod(HttpMethod.Put)
            .WithContent(null)
            .WithUri(uri)
            .ExecuteRequestAsync();
    }
    public async Task QueryRcxp(HttpClient client)
    {
        var query = "/services/data/v64.0/composite";
        HttpRequestMessage req = new(HttpMethod.Get, new Uri(query));
        await client.SendAsync(req);
    }
}
`,
    });

    const res = await scanRepository(repo);
    const surfaces = res.inventory.surfaces;

    // 1. appsettings Kafka section with ConsumerGroup emits subscription (NOT inverted topic!)
    expect(surfaces.some((s) => s.kind === "subscription" && s.surface_id === "subscription:app5981.fae-external")).toBe(true);
    expect(surfaces.some((s) => s.kind === "topic" && s.surface_id === "topic:app5981.fae-external")).toBe(false);

    // 2. Azure Functions [KafkaTrigger("Section:Endpoint", "Section:Topic")] resolves via appsettings.prod.json
    expect(
      surfaces.some(
        (s) =>
          s.kind === "subscription" &&
          s.extractor === "azure-functions-kafka" &&
          s.details?.channel === "app5981.fae-external",
      ),
    ).toBe(true);

    // 3. Elasticsearch index + MongoDB named collections + gRPC endpoint
    expect(surfaces.some((s) => s.kind === "table" && s.details?.table === "cars-write" && s.details?.store_kind === "elasticsearch")).toBe(true);
    expect(surfaces.some((s) => s.kind === "table" && s.details?.table === "reservations" && s.details?.store_kind === "mongodb")).toBe(true);
    expect(surfaces.some((s) => s.kind === "table" && s.details?.table === "cars" && s.details?.store_kind === "mongodb")).toBe(true);
    expect(surfaces.some((s) => s.kind === "outbound_call" && s.details?.method === "gRPC" && s.details?.host === "api.deu.pubsub.salesforce.com")).toBe(true);

    // 4. C# 12 primary-ctor IEventHandler<T> + multi-line ProduceBatchAsync with const topic
    expect(surfaces.some((s) => s.kind === "subscription" && s.surface_id === "subscription:UpdateReservationTtlEvent")).toBe(true);
    expect(surfaces.some((s) => s.kind === "topic" && s.surface_id === "topic:app4687-cle-stock-car-reservation-events")).toBe(true);

    // 5. Fluent HTTP builder (.WithMethod/.WithUri) with C# null-conditional {obj?.Prop} + target-typed HttpRequestMessage = new(...)
    expect(
      surfaces.some(
        (s) =>
          s.kind === "outbound_call" &&
          s.details?.method === "PUT" &&
          s.details?.path === "/vcep/interest/v2/opportunities/{Id}/monitoring",
      ),
    ).toBe(true);
    expect(
      surfaces.some(
        (s) =>
          s.kind === "outbound_call" &&
          s.details?.method === "GET" &&
          s.details?.path === "/services/data/v64.0/composite",
      ),
    ).toBe(true);
  });
});
