import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scanRepository } from "../src/scan-repo.js";
import { extractLeadingDocSummary, isLicenseBoilerplate } from "../src/doc-extract.js";

function makeTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-scan-plain-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

describe("Scanner hygiene, license filtering, and leading docstrings", () => {
  it("excludes EF Core EntityTypeConfiguration classes, generic DB handles, and *Entity duplicates", async () => {
    const repo = makeTempRepo({
      "Api/Api.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`,
      "Api/CatalogItemEntityTypeConfiguration.cs": `
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
public class CatalogItemEntityTypeConfiguration : IEntityTypeConfiguration<CatalogItem>
{
    public void Configure(EntityTypeBuilder<CatalogItem> builder)
    {
        builder.ToTable("Catalog");
        builder.Property(ci => ci.Name).IsRequired();
    }
}
`,
      "Api/Migrations/001_init.sql": `
CREATE TABLE "order" (
  id SERIAL PRIMARY KEY,
  total NUMERIC NOT NULL
);
`,
      "Api/OrderEntity.cs": `
using System.ComponentModel.DataAnnotations.Schema;
[Table("OrderEntity")]
public class OrderEntity
{
    public int Id { get; set; }
}
`,
      "go-svc/go.mod": "module example.com/openfga\n\ngo 1.23\n",
      "go-svc/db.go": `
package main
import (
  "database/sql"
  "github.com/jackc/pgx/v5/pgxpool"
)
func open() {
  _, _ = pgxpool.New(nil, "")
  _, _ = sql.Open("postgres", "")
}
`,
    });

    try {
      const res = await scanRepository(repo);
      const tables = res.inventory.surfaces.filter((s) => s.kind === "table");
      const tableNames = tables.map((t) => String(t.details?.table ?? t.surface_id));
      const symbols = tables.map((t) => t.symbol).filter(Boolean);

      // No *EntityTypeConfiguration as table or symbol
      expect(tableNames.some((n) => /EntityTypeConfiguration/i.test(n))).toBe(false);
      expect(symbols.some((s) => /EntityTypeConfiguration/i.test(s!))).toBe(false);

      // No generic postgres-db or sql-db handles as tables
      expect(tableNames).not.toContain("postgres-db");
      expect(tableNames).not.toContain("sql-db");

      // SQL table `order` present, duplicate `OrderEntity` deduplicated away
      expect(tableNames).toContain("order");
      expect(tableNames).not.toContain("OrderEntity");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("does not emit Go Sarama bare struct field Topic as topic:Topic", async () => {
    const repo = makeTempRepo({
      "go.mod": "module example.com/checkout\n\ngo 1.23\n",
      "main.go": `
package main
import "github.com/IBM/sarama"
func send(kafka struct{ Topic string }) {
  msg := sarama.ProducerMessage{
    Topic: kafka.Topic,
  }
  _ = msg
}
`,
    });

    try {
      const res = await scanRepository(repo);
      const topics = res.inventory.surfaces.filter((s) => s.kind === "topic");
      expect(topics.some((t) => t.surface_id === "topic:Topic")).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("skips SPDX and copyright license headers when extracting repo/module doc_summary", async () => {
    const repo = makeTempRepo({
      "go.mod": "module example.com/checkout\n\ngo 1.23\n",
      "main.go": `// Copyright The OpenTelemetry Authors
// SPDX-License-Identifier: Apache-2.0
package main

func main() {}
`,
      "README.md": `# Checkout Service

Orchestrates cart validation, payment authorization, and order placement.
`,
    });

    try {
      const res = await scanRepository(repo);
      const pkg = res.structure.packages[0];
      expect(pkg?.doc_summary).toBe("Orchestrates cart validation, payment authorization, and order placement.");
      expect(isLicenseBoilerplate("Copyright The OpenTelemetry Authors SPDX-License-Identifier: Apache-2.0")).toBe(true);
      expect(isLicenseBoilerplate("Licensed under the Apache License, Version 2.0")).toBe(true);
      expect(isLicenseBoilerplate("MIT License")).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("extracts leading doc comments onto scanned routes across languages", async () => {
    const repo = makeTempRepo({
      "package.json": JSON.stringify({ name: "orders-api", dependencies: { express: "^4.18.0" } }),
      "src/routes.ts": `
import express from "express";
const router = express.Router();

/**
 * Reserves catalog inventory for an active shopping cart.
 * @param req Express request
 */
router.post("/api/catalog/reservations", (req, res) => res.json({ ok: true }));
`,
      "py-svc/pyproject.toml": `[project]\nname = "py-svc"\nversion = "0.1.0"\n`,
      "py-svc/app.py": `
from fastapi import APIRouter
router = APIRouter()

@router.get("/api/orders/{order_id}")
async def get_order(order_id: str):
    """Fetches a single customer order with line items."""
    return {"id": order_id}
`,
    });

    try {
      const res = await scanRepository(repo);
      const tsRoute = res.inventory.surfaces.find(
        (s) => s.kind === "route" && s.details?.path === "/api/catalog/reservations",
      );
      expect(tsRoute?.details?.summary).toBe("Reserves catalog inventory for an active shopping cart.");

      const pyRoute = res.inventory.surfaces.find(
        (s) => s.kind === "route" && s.details?.path === "/api/orders/{order_id}",
      );
      expect(pyRoute?.details?.summary).toBe("Fetches a single customer order with line items.");

      // Also verify C# XML <summary> extraction directly
      const csCode = [
        "/// <summary>",
        "/// Authorizes a payment hold before fraud review completes.",
        "/// </summary>",
        '[HttpPost("/payments/hold")]',
        "public IActionResult AuthorizeHold() => Ok();",
      ].join("\n");
      expect(extractLeadingDocSummary(csCode, 4, "PaymentsController.cs")).toBe(
        "Authorizes a payment hold before fraud review completes.",
      );
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
