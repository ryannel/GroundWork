import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanRepository } from "../src/scan-repo.js";
import { classifyStorageConnection } from "../src/storage-classifier.js";

const tmpDirs: string[] = [];

function makeTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-storage-tf-"));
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
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("exact storage classification", () => {
  it("distinguishes Cosmos DB SQL, Cosmos DB MongoDB RU/vCore, MongoDB Atlas, AWS DocumentDB, and self-hosted MongoDB", () => {
    const cosmosSql = classifyStorageConnection(
      "AccountEndpoint=https://orders-prod.documents.azure.com:443/;AccountKey=secret;",
      "CosmosDb",
    );
    expect(cosmosSql?.store_kind).toBe("cosmosdb-sql");
    expect(cosmosSql?.storage_provider).toBe("azure-cosmosdb");
    expect(cosmosSql?.storage_api).toBe("nosql");
    expect(cosmosSql?.account_host).toBe("orders-prod.documents.azure.com");

    const cosmosMongoRu = classifyStorageConnection(
      "mongodb://orders-mongo:pass@orders-mongo.mongo.cosmos.azure.com:10255/orders_ru?ssl=true",
      "MongoConnection",
    );
    expect(cosmosMongoRu?.store_kind).toBe("cosmosdb-mongodb");
    expect(cosmosMongoRu?.storage_provider).toBe("azure-cosmosdb");
    expect(cosmosMongoRu?.storage_engine).toBe("mongodb");
    expect(cosmosMongoRu?.storage_api).toBe("mongodb");
    expect(cosmosMongoRu?.database).toBe("orders_ru");

    const cosmosMongoVcore = classifyStorageConnection(
      "mongodb+srv://admin:pass@orders-vcore.mongocluster.cosmos.azure.com/orders_vcore?tls=true",
      "MongoConnection",
    );
    expect(cosmosMongoVcore?.store_kind).toBe("cosmosdb-mongodb-vcore");
    expect(cosmosMongoVcore?.storage_provider).toBe("azure-cosmosdb");
    expect(cosmosMongoVcore?.storage_api).toBe("mongodb-vcore");
    expect(cosmosMongoVcore?.database).toBe("orders_vcore");

    const atlas = classifyStorageConnection(
      "mongodb+srv://app:secret@cluster0.ab12c.mongodb.net/catalog_atlas?retryWrites=true&w=majority",
      "MONGODB_URI",
    );
    expect(atlas?.store_kind).toBe("mongodb-atlas");
    expect(atlas?.storage_provider).toBe("mongodb-atlas");
    expect(atlas?.storage_engine).toBe("mongodb");
    expect(atlas?.database).toBe("catalog_atlas");
    expect(atlas?.account_host).toBe("cluster0.ab12c.mongodb.net");

    const docDb = classifyStorageConnection(
      "mongodb://admin:pass@orders.cluster-xyz123.eu-west-1.docdb.amazonaws.com:27017/docdb_orders?tls=true",
      "DOCDB_URI",
    );
    expect(docDb?.store_kind).toBe("aws-documentdb");
    expect(docDb?.storage_provider).toBe("aws-documentdb");
    expect(docDb?.storage_engine).toBe("mongodb");
    expect(docDb?.database).toBe("docdb_orders");

    const selfHosted = classifyStorageConnection(
      "mongodb://mongo.internal:27017/local_orders",
      "MONGODB_URI",
    );
    expect(selfHosted?.store_kind).toBe("mongodb");
    expect(selfHosted?.storage_engine).toBe("mongodb");
    expect(selfHosted?.storage_provider).toBeUndefined();
  });

  it("extracts exact store kinds from .NET appsettings, Spring application.yml, .env, K8s/Helm/Compose, and Prisma without bogus HTTP outbounds", async () => {
    const repo = makeTempRepo({
      // 1. .NET service with Cosmos SQL, Cosmos Mongo, MongoDB Atlas, Azure SQL, Azure Redis, Azure Blob
      "dotnet-svc/OrderApi.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web">
        <ItemGroup>
          <PackageReference Include="Microsoft.Azure.Cosmos" Version="3.40.0" />
          <PackageReference Include="MongoDB.Driver" Version="2.28.0" />
        </ItemGroup>
      </Project>`,
      "dotnet-svc/appsettings.Production.json": JSON.stringify({
        CosmosDb: {
          AccountEndpoint: "https://orders-sql-prod.documents.azure.com:443/",
          DatabaseName: "OrdersSql",
          ContainerName: "order-items",
        },
        MongoSettings: {
          ConnectionString: "mongodb+srv://svc:pwd@orders-atlas.ab12c.mongodb.net/orders_atlas?retryWrites=true",
          DatabaseName: "orders_atlas",
        },
        ConnectionStrings: {
          CosmosMongo: "mongodb://acct:pwd@orders-mongo.mongo.cosmos.azure.com:10255/orders_cosmos_mongo?ssl=true",
          SqlDb: "Server=tcp:orders-sqlsrv.database.windows.net,1433;Initial Catalog=OrdersRelational;",
          Cache: "orders-cache.redis.cache.windows.net:6380,ssl=True",
          BlobStore: "DefaultEndpointsProtocol=https;AccountName=ordersblobprod;EndpointSuffix=core.windows.net",
        },
      }),

      // 2. Spring Boot service with Atlas Mongo, Azure Cosmos SQL, and AWS RDS Postgres
      "java-svc/pom.xml": `<project><artifactId>billing-svc</artifactId></project>`,
      "java-svc/src/main/resources/application.yml": [
        "spring:",
        "  data:",
        "    mongodb:",
        "      uri: mongodb+srv://user:pw@billing.xy12z.mongodb.net/billing_atlas",
        "  cloud:",
        "    azure:",
        "      cosmos:",
        "        endpoint: https://billing-cosmos.documents.azure.com:443/",
        "        database: billing_cosmos_db",
        "  datasource:",
        "    url: jdbc:postgresql://billing-pg.abc123.eu-west-1.rds.amazonaws.com:5432/billing_rds",
      ].join("\n"),

      // 3. Node service with .env (Neon, Upstash, Atlas, Cosmos) + Prisma MongoDB schema
      "node-svc/package.json": JSON.stringify({
        name: "node-svc",
        dependencies: { "@azure/cosmos": "^4.0.0", mongodb: "^6.0.0", prisma: "^5.0.0" },
      }),
      "node-svc/.env.production": [
        "DATABASE_URL=postgres://user:pass@ep-cool-123.eu-central-1.aws.neon.tech/neondb",
        "UPSTASH_REDIS_URL=rediss://default:pass@us1-merry.upstash.io:6379",
        "ATLAS_URI=mongodb+srv://u:p@node-cluster.cd34e.mongodb.net/node_atlas",
        "COSMOS_URI=https://node-cosmos.documents.azure.com:443/",
      ].join("\n"),
      "node-svc/prisma/schema.prisma": [
        `datasource db {`,
        `  provider = "mongodb"`,
        `  url      = env("ATLAS_URI")`,
        `}`,
        `model Invoice {`,
        `  id String @id @map("_id")`,
        `}`,
      ].join("\n"),

      // 4. K8s Deployment + Docker Compose with exact storage URIs
      "deploy/deployment.yaml": [
        "apiVersion: apps/v1",
        "kind: Deployment",
        "metadata:",
        "  name: checkout-api",
        "spec:",
        "  template:",
        "    spec:",
        "      containers:",
        "        - name: checkout-api",
        "          env:",
        "            - name: MONGO_URI",
        "              value: mongodb+srv://u:p@checkout.fg56h.mongodb.net/checkout_atlas",
        "            - name: COSMOS_MONGO_URI",
        "              value: mongodb://acct:p@checkout-ru.mongo.cosmos.azure.com:10255/checkout_cosmos",
        "            - name: RDS_MYSQL_URL",
        "              value: mysql://u:p@checkout.cluster-abc.us-east-1.rds.amazonaws.com:3306/checkout_mysql",
      ].join("\n"),
    });

    const res = await scanRepository(repo);
    const tables = res.inventory.surfaces.filter((s) => s.kind === "table");
    const outbounds = res.inventory.surfaces.filter((s) => s.kind === "outbound_call");

    const findTable = (name: string, extractor?: string) =>
      tables.find(
        (t) =>
          (t.surface_id === `table:${name}` || t.details?.table === name) &&
          (!extractor || t.extractor === extractor),
      );

    // .NET assertions
    expect(findTable("order-items", "dotnet-appsettings-store")?.details).toMatchObject({
      store_kind: "cosmosdb-sql",
      storage_provider: "azure-cosmosdb",
      storage_api: "nosql",
      account_host: "orders-sql-prod.documents.azure.com",
    });
    expect(findTable("orders_atlas", "dotnet-appsettings-store")?.details).toMatchObject({
      store_kind: "mongodb-atlas",
      storage_provider: "mongodb-atlas",
      storage_engine: "mongodb",
      account_host: "orders-atlas.ab12c.mongodb.net",
    });
    expect(findTable("orders_cosmos_mongo", "dotnet-appsettings-store")?.details).toMatchObject({
      store_kind: "cosmosdb-mongodb",
      storage_provider: "azure-cosmosdb",
      storage_api: "mongodb",
      account_host: "orders-mongo.mongo.cosmos.azure.com",
    });
    expect(findTable("OrdersRelational", "dotnet-appsettings-store")?.details?.store_kind).toBe("azure-sql");
    expect(findTable("Cache", "dotnet-appsettings-store")?.details?.store_kind).toBe("azure-redis");
    expect(findTable("ordersblobprod", "dotnet-appsettings-store")?.details?.store_kind).toBe("azure-blob");

    // Spring assertions
    expect(findTable("billing_atlas", "spring-config-store")?.details).toMatchObject({
      store_kind: "mongodb-atlas",
      storage_provider: "mongodb-atlas",
    });
    expect(findTable("billing_cosmos_db", "spring-config-store")?.details).toMatchObject({
      store_kind: "cosmosdb-sql",
      storage_provider: "azure-cosmosdb",
    });
    expect(findTable("billing_rds", "spring-config-store")?.details).toMatchObject({
      store_kind: "aws-rds-postgres",
      storage_provider: "aws-rds",
      storage_engine: "postgresql",
    });

    // .env assertions
    expect(findTable("neondb", "config-store-connection")?.details).toMatchObject({
      store_kind: "neon",
      storage_provider: "neon",
      storage_engine: "postgresql",
    });
    expect(findTable("us1-merry", "config-store-connection")?.details?.store_kind).toBe("upstash-redis");
    expect(findTable("node_atlas", "config-store-connection")?.details?.store_kind).toBe("mongodb-atlas");
    expect(findTable("node-cosmos", "config-store-connection")?.details?.store_kind).toBe("cosmosdb-sql");

    // Prisma assertion
    expect(findTable("Invoice", "prisma-schema")?.details).toMatchObject({
      store_kind: "mongodb",
      storage_engine: "mongodb",
    });

    // K8s assertions
    expect(findTable("checkout_atlas", "k8s-store-connection")?.details).toMatchObject({
      store_kind: "mongodb-atlas",
      storage_provider: "mongodb-atlas",
    });
    expect(findTable("checkout_cosmos", "k8s-store-connection")?.details).toMatchObject({
      store_kind: "cosmosdb-mongodb",
      storage_provider: "azure-cosmosdb",
    });
    expect(findTable("checkout_mysql", "k8s-store-connection")?.details).toMatchObject({
      store_kind: "aws-aurora-mysql",
      storage_provider: "aws-aurora",
      storage_engine: "mysql",
    });

    // Cloud storage hosts must not be emitted as HTTP outbound_call surfaces
    expect(
      outbounds.some((o) => /documents\.azure\.com|mongodb\.net|cosmos\.azure\.com|rds\.amazonaws\.com/i.test(String(o.details?.host ?? ""))),
    ).toBe(false);
  });
});

describe("comprehensive Terraform and Terragrunt scanning", () => {
  it("recognizes a pure Terraform repository as a terraform package root and extracts exact storage types across .tf, .tfvars, .tf.json, modules, and terragrunt.hcl", async () => {
    const repo = makeTempRepo({
      "versions.tf": [
        "terraform {",
        "  required_providers {",
        "    azurerm      = { source = \"hashicorp/azurerm\", version = \"~> 3.100\" }",
        "    mongodbatlas = { source = \"mongodb/mongodbatlas\", version = \"~> 1.18\" }",
        "    aws          = { source = \"hashicorp/aws\", version = \"~> 5.50\" }",
        "    google       = { source = \"hashicorp/google\", version = \"~> 5.30\" }",
        "  }",
        "}",
      ].join("\n"),
      "variables.tf": [
        `variable "env" { default = "dev" }`,
        `variable "project" { default = "shop" }`,
      ].join("\n"),
      "terraform.tfvars": [
        `env = "prod"`,
      ].join("\n"),
      "locals.tf": [
        `locals {`,
        `  prefix = "\${var.project}-\${var.env}"`,
        `}`,
      ].join("\n"),
      "main.tf": [
        `# Commented out resource must be ignored:`,
        `# resource "azurerm_cosmosdb_account" "ignored_comment" { name = "should-not-appear" }`,
        `/* resource "aws_s3_bucket" "ignored_block" { bucket = "also-ignored" } */`,
        ``,
        `resource "azurerm_cosmosdb_account" "orders_sql" {`,
        `  name = "\${local.prefix}-cosmos-sql"`,
        `  kind = "GlobalDocumentDB"`,
        `}`,
        ``,
        `resource "azurerm_cosmosdb_sql_container" "orders_items" {`,
        `  name                = "orders-items"`,
        `  account_name        = azurerm_cosmosdb_account.orders_sql.name`,
        `  database_name       = "orders-db"`,
        `}`,
        ``,
        `resource "azurerm_cosmosdb_account" "catalog_mongo" {`,
        `  name = "\${local.prefix}-cosmos-mongo"`,
        `  kind = "MongoDB"`,
        `}`,
        ``,
        `resource "azurerm_cosmosdb_mongo_collection" "products" {`,
        `  name          = "products-col"`,
        `  account_name  = azurerm_cosmosdb_account.catalog_mongo.name`,
        `  database_name = "catalog-db"`,
        `}`,
        ``,
        `resource "azurerm_cosmosdb_account" "graph_acct" {`,
        `  name = "\${local.prefix}-cosmos-graph"`,
        `  kind = "GlobalDocumentDB"`,
        `  capabilities {`,
        `    name = "EnableGremlin"`,
        `  }`,
        `}`,
        ``,
        `resource "azurerm_cosmosdb_mongo_cluster" "vcore_cluster" {`,
        `  name = "\${local.prefix}-cosmos-vcore"`,
        `}`,
        ``,
        `resource "mongodbatlas_advanced_cluster" "atlas_main" {`,
        `  name         = "\${local.prefix}-atlas-cluster"`,
        `  cluster_type = "REPLICASET"`,
        `}`,
        ``,
        `data "mongodbatlas_cluster" "shared_atlas" {`,
        `  name = "shared-analytics-atlas"`,
        `}`,
        ``,
        `resource "aws_docdb_cluster" "legacy_docdb" {`,
        `  cluster_identifier = "\${local.prefix}-docdb"`,
        `}`,
        ``,
        `resource "aws_db_instance" "billing_pg" {`,
        `  identifier = "\${local.prefix}-rds-pg"`,
        `  engine     = "postgres"`,
        `  db_name    = "billing"`,
        `}`,
        ``,
        `resource "aws_rds_cluster" "aurora_orders" {`,
        `  cluster_identifier = "\${local.prefix}-aurora"`,
        `  engine             = "aurora-postgresql"`,
        `  database_name      = "aurora_orders"`,
        `}`,
        ``,
        `resource "aws_elasticache_cluster" "sessions_valkey" {`,
        `  cluster_id = "\${local.prefix}-valkey"`,
        `  engine     = "valkey"`,
        `}`,
        ``,
        `resource "google_sql_database_instance" "gcp_pg_inst" {`,
        `  name             = "\${local.prefix}-cloudsql"`,
        `  database_version = "POSTGRES_15"`,
        `}`,
        ``,
        `resource "google_sql_database" "gcp_pg_db" {`,
        `  name     = "ledger_db"`,
        `  instance = google_sql_database_instance.gcp_pg_inst.name`,
        `}`,
        ``,
        `resource "azurerm_linux_web_app" "checkout_app" {`,
        `  name = "\${local.prefix}-webapp"`,
        `  app_settings = {`,
        `    ATLAS_CONN = "mongodb+srv://u:p@webapp-atlas.zz99a.mongodb.net/webapp_atlas"`,
        `    NOTE       = <<EOF`,
        `resource "aws_s3_bucket" "inside_heredoc" { bucket = "heredoc-ignored" }`,
        `EOF`,
        `  }`,
        `}`,
        ``,
        `module "payments_aurora" {`,
        `  source = "terraform-aws-modules/rds-aurora/aws"`,
        `  name   = "\${local.prefix}-payments-aurora"`,
        `}`,
      ].join("\n"),
      "extra.tf.json": JSON.stringify({
        resource: {
          aws_dynamodb_table: {
            cart_state: {
              name: "shop-prod-cart-state",
            },
          },
        },
      }),
      "live/eu/terragrunt.hcl": [
        `terraform {`,
        `  source = "registry.terraform.io/mongodb/atlas-cluster/mongodbatlas"`,
        `}`,
        `inputs = {`,
        `  name = "eu-live-atlas"`,
        `}`,
      ].join("\n"),
    });

    const res = await scanRepository(repo);

    // Package root & structure checks
    expect(res.repository.package_roots.length).toBeGreaterThanOrEqual(1);
    const rootPkg = res.repository.package_roots.find((p) => p.path === ".");
    expect(rootPkg?.language).toBe("terraform");
    expect(rootPkg?.capabilities.stores).toBe("supported");
    const fwNames = new Set(rootPkg?.frameworks.map((f) => f.name));
    expect(fwNames.has("terraform")).toBe(true);
    expect(fwNames.has("terraform-provider-azurerm")).toBe(true);
    expect(fwNames.has("terraform-provider-mongodbatlas")).toBe(true);
    expect(fwNames.has("terraform-provider-aws")).toBe(true);
    expect(fwNames.has("terraform-provider-google")).toBe(true);
    expect(res.warnings.some((w) => /layout or framework may not be recognized/i.test(w))).toBe(false);

    const tables = res.inventory.surfaces.filter((s) => s.kind === "table" && s.extractor === "terraform");
    const byId = new Map(tables.map((t) => [t.surface_id, t]));

    // Comments and heredocs must not produce false resources
    expect(byId.has("table:should-not-appear")).toBe(false);
    expect(byId.has("table:also-ignored")).toBe(false);
    expect(byId.has("table:heredoc-ignored")).toBe(false);

    // Variable + locals + tfvars interpolation ("prod" overrides default "dev")
    expect(byId.get("table:shop-prod-cosmos-sql")?.details).toMatchObject({
      store_kind: "cosmosdb-sql",
      storage_provider: "azure-cosmosdb",
      storage_api: "nosql",
    });
    expect(byId.get("table:orders-items")?.details).toMatchObject({
      store_kind: "cosmosdb-sql",
      storage_provider: "azure-cosmosdb",
      database: "orders-db",
      account: "shop-prod-cosmos-sql",
    });
    expect(byId.get("table:shop-prod-cosmos-mongo")?.details).toMatchObject({
      store_kind: "cosmosdb-mongodb",
      storage_provider: "azure-cosmosdb",
      storage_engine: "mongodb",
      storage_api: "mongodb",
    });
    expect(byId.get("table:products-col")?.details).toMatchObject({
      store_kind: "cosmosdb-mongodb",
      storage_provider: "azure-cosmosdb",
      database: "catalog-db",
      account: "shop-prod-cosmos-mongo",
    });
    expect(byId.get("table:shop-prod-cosmos-graph")?.details).toMatchObject({
      store_kind: "cosmosdb-gremlin",
      storage_provider: "azure-cosmosdb",
      storage_api: "gremlin",
    });
    expect(byId.get("table:shop-prod-cosmos-vcore")?.details).toMatchObject({
      store_kind: "cosmosdb-mongodb-vcore",
      storage_provider: "azure-cosmosdb",
      storage_api: "mongodb-vcore",
    });

    // MongoDB Atlas resource & data source
    expect(byId.get("table:shop-prod-atlas-cluster")?.details).toMatchObject({
      store_kind: "mongodb-atlas",
      storage_provider: "mongodb-atlas",
      storage_engine: "mongodb",
    });
    expect(byId.get("table:shared-analytics-atlas")?.details).toMatchObject({
      store_kind: "mongodb-atlas",
      storage_provider: "mongodb-atlas",
      terraform_block: "data",
    });

    // AWS DocumentDB, RDS Postgres, Aurora Postgres, ElastiCache Valkey, DynamoDB (.tf.json)
    expect(byId.get("table:shop-prod-docdb")?.details?.store_kind).toBe("aws-documentdb");
    expect(byId.get("table:billing")?.details).toMatchObject({
      store_kind: "aws-rds-postgres",
      storage_provider: "aws-rds",
      storage_engine: "postgresql",
    });
    expect(byId.get("table:aurora_orders")?.details).toMatchObject({
      store_kind: "aws-aurora-postgres",
      storage_provider: "aws-aurora",
      storage_engine: "postgresql",
    });
    expect(byId.get("table:shop-prod-valkey")?.details).toMatchObject({
      store_kind: "aws-elasticache-valkey",
      storage_provider: "aws-elasticache",
      storage_engine: "valkey",
    });
    expect(byId.get("table:shop-prod-cart-state")?.details).toMatchObject({
      store_kind: "aws-dynamodb",
      storage_provider: "aws-dynamodb",
    });

    // GCP Cloud SQL parent engine inheritance
    expect(byId.get("table:shop-prod-cloudsql")?.details?.store_kind).toBe("gcp-cloud-sql-postgres");
    expect(byId.get("table:ledger_db")?.details).toMatchObject({
      store_kind: "gcp-cloud-sql-postgres",
      storage_provider: "gcp-cloud-sql",
      storage_engine: "postgresql",
    });

    // Embedded app_settings connection string inside azurerm_linux_web_app
    expect(byId.get("table:webapp_atlas")?.details).toMatchObject({
      store_kind: "mongodb-atlas",
      storage_provider: "mongodb-atlas",
      account_host: "webapp-atlas.zz99a.mongodb.net",
    });

    // External Terraform registry module & Terragrunt
    expect(byId.get("table:shop-prod-payments-aurora")?.details).toMatchObject({
      store_kind: "aws-aurora",
      storage_provider: "aws-aurora",
    });
    expect(byId.get("table:eu-live-atlas")?.details).toMatchObject({
      store_kind: "mongodb-atlas",
      storage_provider: "mongodb-atlas",
    });
  });
});
