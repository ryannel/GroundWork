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
});
