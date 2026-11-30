import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkCiteAnchors, normalizeRouteKey, scanRepository } from "../src/index.js";

describe("packages/scanner", () => {
  it("normalizes path parameters across OpenAPI, Express/Chi, and Flask styles", () => {
    expect(normalizeRouteKey("get", "/v1/orders/{orderId}/")).toBe("GET /v1/orders/{}");
    expect(normalizeRouteKey("GET", "/v1/orders/:id")).toBe("GET /v1/orders/{}");
    expect(normalizeRouteKey("post", "/v1/orders/<int:id>")).toBe("POST /v1/orders/{}");
  });

  it("scans a synthetic polyglot repo, cross-checks OpenAPI vs code, and detects moved/changed cite anchors", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-scan-test-"));
    try {
      fs.mkdirSync(path.join(tmp, "services/api"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "services/api/go.mod"),
        "module example.com/api\n\ngo 1.24\n\nrequire github.com/go-chi/chi/v5 v5.1.0\n",
      );
      fs.writeFileSync(
        path.join(tmp, "services/api/routes.go"),
        [
          "package main",
          "func register(r Router) {",
          '  r.Get("/v1/orders/{id}", getOrder)',
          '  r.Post("/v1/internal/debug", debugOp)',
          "}",
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "services/api/schema.sql"),
        "CREATE TABLE orders (\n  id uuid PRIMARY KEY,\n  status text NOT NULL\n);\n",
      );
      fs.writeFileSync(
        path.join(tmp, "services/api/openapi.json"),
        JSON.stringify({
          openapi: "3.0.3",
          paths: {
            "/v1/orders/{orderId}": { get: { operationId: "getOrder" } },
            "/v1/orders": { post: { operationId: "createOrder" } },
          },
        }),
      );

      const result = scanRepository(tmp);
      expect(result.repository.package_roots).toHaveLength(1);
      expect(result.repository.package_roots[0]!.language).toBe("go");
      expect(result.repository.package_roots[0]!.capabilities.interfaces).toBe("supported");

      // Cross-check: 1 matched (GET /v1/orders/{}), 1 spec_only (POST /v1/orders), 1 code_only (POST /v1/internal/debug)
      expect(result.inventory.cross_checks).toHaveLength(1);
      const cc = result.inventory.cross_checks[0]!;
      expect(cc.matched).toBe(1);
      expect(cc.spec_only.map((x) => x.normalized_key)).toEqual(["POST /v1/orders"]);
      expect(cc.code_only.map((x) => x.normalized_key)).toEqual(["POST /v1/internal/debug"]);

      // Cite anchor rot detection: insert 2 blank lines at top of routes.go -> moved!
      const routesPath = path.join(tmp, "services/api/routes.go");
      fs.writeFileSync(routesPath, "\n\n" + fs.readFileSync(routesPath, "utf8"));
      const drift = checkCiteAnchors(tmp, result.anchors);
      const routeAnchor = drift.find((d) => d.cite_key.startsWith("services/api/routes.go#L3-3"));
      expect(routeAnchor?.status).toBe("moved");
      expect(routeAnchor?.new_lines).toEqual([5, 5]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts routes and outbound calls across Rust, Go, Java, C#, TypeScript (Orval + dynamic), and Python", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-polyglot-"));
    try {
      // 1. Rust (axum + reqwest)
      fs.mkdirSync(path.join(tmp, "rust-svc/src"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "rust-svc/Cargo.toml"),
        '[package]\nname = "rust-svc"\nversion = "0.1.0"\n[dependencies]\naxum = "0.7"\nreqwest = "0.12"\n',
      );
      fs.writeFileSync(
        path.join(tmp, "rust-svc/src/main.rs"),
        'fn app() { Router::new().route("/rust/items", get(list)); client.post("https://api/v1/orders").send(); }\n',
      );

      // 2. Java (Spring + Feign)
      fs.mkdirSync(path.join(tmp, "java-svc/src/main/java"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "java-svc/pom.xml"),
        "<project><artifactId>java-svc</artifactId><dependencies><dependency><artifactId>spring-boot-starter-web</artifactId></dependency><dependency><artifactId>spring-cloud-starter-openfeign</artifactId></dependency></dependencies></project>",
      );
      fs.writeFileSync(
        path.join(tmp, "java-svc/src/main/java/OrdersController.java"),
        '@RequestMapping("/v1/orders")\nclass OrdersController {\n  @GetMapping("/{id}") String get() { return ""; }\n}\n',
      );
      fs.writeFileSync(
        path.join(tmp, "java-svc/src/main/java/BillingClient.java"),
        '@FeignClient(name="billing")\ninterface BillingClient {\n  @PostMapping("/v1/charges") void charge();\n}\n',
      );

      // 3. C# (ASP.NET Core + HttpClient)
      fs.mkdirSync(path.join(tmp, "dotnet-svc"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "dotnet-svc/DotnetSvc.csproj"),
        '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Refit" Version="7.0.0" /></ItemGroup></Project>',
      );
      fs.writeFileSync(
        path.join(tmp, "dotnet-svc/UsersController.cs"),
        '[Route("api/[controller]")]\nclass UsersController {\n  [HttpGet("{id}")] public void Get() { _http.PostAsJsonAsync("/v1/audit", body); }\n}\n',
      );

      // 4. TypeScript (Orval generated client + actual usage + dynamic fetch)
      fs.mkdirSync(path.join(tmp, "web-app/lib/api"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "web-app/package.json"),
        JSON.stringify({ name: "web-app", dependencies: { react: "19.0.0", typescript: "5.8.0", orval: "8.5.0" } }),
      );
      fs.writeFileSync(
        path.join(tmp, "web-app/lib/api/generated.ts"),
        [
          "// Generated by orval v8.5.3",
          "export const getListTasksUrl = () => {\n  return `/tasks`\n}",
          "export const listTasks = async () => {\n  return customFetch(getListTasksUrl(), { method: 'GET' });\n}",
          "export const getUnusedOpUrl = () => {\n  return `/unused`\n}",
          "export const unusedOp = async () => {\n  return customFetch(getUnusedOpUrl(), { method: 'DELETE' });\n}",
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "web-app/lib/useTasks.ts"),
        "import { listTasks } from './api/generated';\nexport function load(url: string) { listTasks(); return fetch(url); }\n",
      );

      // 5. Python (FastAPI + httpx)
      fs.mkdirSync(path.join(tmp, "py-svc"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "py-svc/pyproject.toml"),
        '[project]\nname = "py-svc"\ndependencies = ["fastapi>=0.115", "httpx>=0.27"]\n',
      );
      fs.writeFileSync(
        path.join(tmp, "py-svc/main.py"),
        '@app.post("/ml/infer")\ndef infer():\n    httpx.post("https://core/v1/callbacks")\n',
      );

      const res = scanRepository(tmp);
      const langs = new Set(res.repository.package_roots.map((p) => p.language));
      expect(langs).toEqual(new Set(["rust", "java", "csharp", "typescript", "python"]));

      const byId = new Map(res.inventory.surfaces.map((s) => [s.surface_id, s]));
      expect(byId.has("route:GET:/rust/items")).toBe(true);
      expect(byId.has("route:GET:/v1/orders/{id}")).toBe(true);
      expect(byId.has("route:GET:/api/users/{id}")).toBe(true);
      expect(byId.has("route:POST:/ml/infer")).toBe(true);

      // Outbound calls across languages
      const outbounds = res.inventory.surfaces.filter((s) => s.kind === "outbound_call");
      expect(outbounds.some((s) => s.extractor === "rust-reqwest" && s.details?.path === "/v1/orders")).toBe(true);
      expect(outbounds.some((s) => s.extractor === "java-feign" && s.details?.path === "/v1/charges")).toBe(true);
      expect(outbounds.some((s) => s.extractor === "csharp-httpclient" && s.details?.path === "/v1/audit")).toBe(true);
      expect(outbounds.some((s) => s.extractor === "python-http-client" && s.details?.path === "/v1/callbacks")).toBe(true);

      // Orval client traces actual usage vs unused + flags dynamic fetch!
      const listTasksOut = outbounds.find((s) => s.extractor === "ts-openapi-client" && s.details?.path === "/tasks");
      const unusedOut = outbounds.find((s) => s.extractor === "ts-openapi-client" && s.details?.path === "/unused");
      const dynOut = outbounds.find((s) => s.extractor === "ts-fetch" && s.details?.dynamic === true);
      expect(listTasksOut?.details?.usage_count).toBe(1);
      expect(unusedOut?.details?.usage_count).toBe(0);
      expect(dynOut).toBeDefined();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts client OpenAPI specs in provider/proxy dirs, @hey-api/openapi-ts sdk.gen.ts, and mappersmith resources", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-clients-"));
    try {
      // 1. Client OpenAPI spec without 'openapi'/'swagger' in filename under Providers/
      fs.mkdirSync(path.join(tmp, "Providers/Pretax/Proxy"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "Providers/Pretax/Proxy/PretaxV6.json"),
        JSON.stringify({
          openapi: "3.0.1",
          info: { title: "Pretax API" },
          paths: { "/api/v6/pretax": { post: { operationId: "CalculatePretax" } } },
        }),
      );

      // 2. @hey-api/openapi-ts sdk.gen.ts + usage
      fs.mkdirSync(path.join(tmp, "web/src/api-client"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "web/package.json"), JSON.stringify({ name: "web", dependencies: { "@hey-api/client-fetch": "^0.1.0" } }));
      fs.writeFileSync(
        path.join(tmp, "web/src/api-client/sdk.gen.ts"),
        [
          "// This file is auto-generated by @hey-api/openapi-ts",
          "export const getPriceLists = <ThrowOnError extends boolean = false>(options?: Options<GetPriceListsData, ThrowOnError>) => {",
          "  return (options?.client ?? client).get({ url: '/api/v1/price-lists', ...options });",
          "};",
          "export const unusedEndpoint = <ThrowOnError extends boolean = false>(options?: Options) => {",
          "  return (options?.client ?? client).delete({ url: '/api/v1/unused', ...options });",
          "};",
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "web/src/page.ts"),
        "import { getPriceLists } from './api-client/sdk.gen';\nexport const load = () => getPriceLists();\n",
      );

      // 3. Mappersmith resource definitions
      fs.mkdirSync(path.join(tmp, "dgs/services"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "dgs/package.json"), JSON.stringify({ name: "dgs", dependencies: { mappersmith: "^2.0.0" } }));
      fs.writeFileSync(
        path.join(tmp, "dgs/services/gpe.ts"),
        [
          "import { createService } from 'mappersmith';",
          "export const gpe = createService({",
          "  resources: { Market: { getSettings: { path: `api/v1/market-settings/{market}`, method: 'GET' } } },",
          "});",
        ].join("\n"),
      );

      const res = scanRepository(tmp);
      const outbounds = res.inventory.surfaces.filter((s) => s.kind === "outbound_call");

      // Provider OpenAPI spec emitted as outbound_call (not served route)
      expect(res.inventory.surfaces.some((s) => s.kind === "route" && s.details?.path === "/api/v6/pretax")).toBe(false);
      expect(
        outbounds.some(
          (s) => s.details?.client_kind === "openapi-client-spec" && s.details?.method === "POST" && s.details?.path === "/api/v6/pretax",
        ),
      ).toBe(true);

      // Hey API sdk.gen.ts tracks used vs unused operations
      const usedHey = outbounds.find((s) => s.extractor === "ts-openapi-client" && s.details?.path === "/api/v1/price-lists");
      const unusedHey = outbounds.find((s) => s.extractor === "ts-openapi-client" && s.details?.path === "/api/v1/unused");
      expect(usedHey?.details?.usage_count).toBe(1);
      expect(unusedHey?.details?.usage_count).toBe(0);

      // Mappersmith resource extracted
      expect(
        outbounds.some(
          (s) => s.extractor === "ts-mappersmith" && s.details?.method === "GET" && s.details?.path === "/api/v1/market-settings/{market}",
        ),
      ).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts .NET EF Core tables, appsettings Kafka topics, MassTransit/ServiceBus/RabbitMQ/Hangfire surfaces", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-dotnet-"));
    try {
      fs.mkdirSync(path.join(tmp, "Persistence/Migrations"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "Snowflake"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "Service"), { recursive: true });

      fs.writeFileSync(
        path.join(tmp, "Persistence/Persistence.csproj"),
        `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup>
          <PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" />
          <PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" Version="8.0.0" />
          <PackageReference Include="StackExchange.Redis" Version="2.7.0" />
        </ItemGroup></Project>`,
      );
      fs.writeFileSync(
        path.join(tmp, "Persistence/AppDbContext.cs"),
        `public class AppDbContext : DbContext {\n  public DbSet<Order> Orders { get; set; }\n}\n`,
      );
      // Historical migration table should be ignored
      fs.writeFileSync(
        path.join(tmp, "Persistence/Migrations/20200101_Old.Designer.cs"),
        `modelBuilder.Entity("Old", b => {\n  b.ToTable("dropped_legacy_table");\n});\n`,
      );
      // Authoritative ModelSnapshot should be extracted (and suppress PascalCase DbSet duplicate)
      fs.writeFileSync(
        path.join(tmp, "Persistence/Migrations/AppDbContextModelSnapshot.cs"),
        [
          `modelBuilder.Entity("App.Order", b =>`,
          `{`,
          `    b.Property<Guid>("Id").HasColumnName("id").IsRequired();`,
          `    b.ToTable("orders", (string)null);`,
          `});`,
        ].join("\n"),
      );

      // Read-only DbContext without ModelSnapshot should extract DbSet<T>
      fs.writeFileSync(
        path.join(tmp, "Snowflake/Snowflake.csproj"),
        `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Snowflake.Data" Version="4.0.0" /></ItemGroup></Project>`,
      );
      fs.writeFileSync(
        path.join(tmp, "Snowflake/SnowflakeContext.cs"),
        `public class SnowflakeContext : DbContext {\n  public DbSet<SalesRow> SalesVolumes => Set<SalesRow>();\n}\n`,
      );

      // Service with appsettings.json Kafka + MassTransit + Azure Service Bus + Hangfire
      fs.writeFileSync(
        path.join(tmp, "Service/Service.csproj"),
        `<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup>
          <PackageReference Include="Confluent.Kafka" Version="2.3.0" />
          <PackageReference Include="MassTransit" Version="8.1.0" />
          <PackageReference Include="Hangfire.Core" Version="1.8.0" />
        </ItemGroup></Project>`,
      );
      fs.writeFileSync(
        path.join(tmp, "Service/appsettings.json"),
        JSON.stringify({
          KafkaConfig: {
            Consumers: {
              PriceListener: { TopicName: "test.private.price.document-v4", Enabled: true },
            },
            Producer: {
              PriceUpdatedTopicNameV2: "test.private.price.updated",
            },
          },
          CacheInvalidationNotificationService: {
            NotificationDestination: "test.public.price.updated",
          },
        }),
      );
      fs.writeFileSync(
        path.join(tmp, "Service/Workers.cs"),
        [
          `using MassTransit;`,
          `public class PriceConsumer : IConsumer<PriceRecalculated> {}`,
          `public class Publisher { void Run(IPublishEndpoint bus, ServiceBusClient sb) { bus.Publish(new PriceApproved()); sb.CreateSender("audit-queue"); RecurringJob.AddOrUpdate("nightly-sync", () => Sync(), Cron.Daily); } }`,
        ].join("\n"),
      );

      const res = scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));

      // EF Core: snapshot table kept, historical dropped table skipped, PascalCase DbSet suppressed in Persistence, DbSet kept in Snowflake
      expect(ids.has("table:orders")).toBe(true);
      expect(ids.has("table:dropped_legacy_table")).toBe(false);
      expect(ids.has("table:Orders")).toBe(false);
      expect(ids.has("table:SalesVolumes")).toBe(true);

      // appsettings.json Kafka consumers & producers (env prefix stripped)
      expect(ids.has("subscription:private.price.document-v4")).toBe(true);
      expect(ids.has("topic:private.price.updated")).toBe(true);
      expect(ids.has("topic:public.price.updated")).toBe(true);

      // MassTransit, ServiceBus, Hangfire
      expect(ids.has("subscription:PriceRecalculated")).toBe(true);
      expect(ids.has("topic:PriceApproved")).toBe(true);
      expect(ids.has("topic:audit-queue")).toBe(true);
      expect(ids.has("job:nightly-sync")).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts appsettings.json HTTP clients, .nswag clients, and Apollo router.yaml subgraphs", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-clients-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "appsettings.json"),
        JSON.stringify({
          Serilog: { RepositoryUrl: "https://github.com/org/repo" },
          PriceEngine: { BaseUrl: "https://gpe-price.weu-qa.example.com/" },
          Discount: { BaseUrl: "https://disco.weu-qa.example.com/query/" },
        }),
      );
      fs.writeFileSync(
        path.join(tmp, "grip-vehicle.nswag"),
        JSON.stringify({
          documentGenerator: { fromDocument: { url: "https://grip.example.com/swagger.json" } },
          codeGenerators: { openApiToCSharpClient: { className: "GripVehicleClient" } },
        }),
      );
      fs.writeFileSync(
        path.join(tmp, "router.yaml"),
        `override_subgraph_url:\n  pricing: http://pricing-dgs:4000/graphql\n`,
      );

      const res = scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));
      expect(ids.has("outbound:HTTP:gpe-price.weu-qa.example.com/")).toBe(true);
      expect(ids.has("outbound:HTTP:disco.weu-qa.example.com/query/")).toBe(true);
      expect(ids.has("outbound:HTTP:nswag:GripVehicleClient")).toBe(true);
      expect(ids.has("outbound:GRAPHQL:subgraph:pricing")).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles JSONC appsettings, Directory.Packages.props, SignalR, MapGroup, Mongo/Cosmos, Azure Functions, and mixed EF Core DbSets", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-dotnet-adv-"));
    try {
      fs.mkdirSync(path.join(tmp, "Api"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "Directory.Packages.props"),
        `<Project><ItemGroup><PackageVersion Include="Confluent.Kafka" Version="2.5.0" /></ItemGroup></Project>`,
      );
      fs.writeFileSync(
        path.join(tmp, "Api/Api.csproj"),
        `<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include='Confluent.Kafka' /></ItemGroup></Project>`,
      );
      // JSONC appsettings with BOM, // comments, and trailing comma
      fs.writeFileSync(
        path.join(tmp, "Api/appsettings.json"),
        `\uFEFF{\n  // Env specific\n  "PriceEngine": { "BaseUrl": "https://gpe-price.example.com/", },\n}\n`,
      );
      fs.writeFileSync(
        path.join(tmp, "Api/Program.cs"),
        [
          `var api = app.MapGroup("/api/v2");`,
          `api.MapGet("/quotes", () => "ok");`,
          `app.MapHub<PriceHub>("/hubs/prices");`,
          `var col = db.GetCollection<Quote>("quotes_mongo");`,
          `var ctr = cosmos.GetContainer("pricing", "quotes_cosmos");`,
          `[Function("NightlySweep")] public void Run([TimerTrigger("0 0 * * *")] TimerInfo t, [QueueTrigger("price-jobs")] string q) {}`,
        ].join("\n"),
      );
      // Mixed EF Core DbContext: one explicit ToTable, one convention DbSet (must NOT be dropped!)
      fs.writeFileSync(
        path.join(tmp, "Api/MixedContext.cs"),
        [
          `public class MixedContext : DbContext {`,
          `  public DbSet<Order> Orders { get; set; }`,
          `  public DbSet<AuditEntry> AuditEntries { get; set; }`,
          `  protected override void OnModelCreating(ModelBuilder mb) { mb.Entity<Order>().ToTable("orders"); }`,
          `}`,
        ].join("\n"),
      );

      const res = scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));
      const apiPkg = res.repository.package_roots.find((p) => p.path === "Api");

      // Central Package Management version resolved
      expect(apiPkg?.key_dependencies).toContain("Confluent.Kafka@2.5.0");
      // JSONC parsed
      expect(ids.has("outbound:HTTP:gpe-price.example.com/")).toBe(true);
      // MapGroup, SignalR, MongoDB, Cosmos, Azure Functions
      expect(ids.has("route:GET:/api/v2/quotes")).toBe(true);
      expect(ids.has("ws:/hubs/prices")).toBe(true);
      expect(ids.has("table:quotes_mongo")).toBe(true);
      expect(ids.has("table:quotes_cosmos")).toBe(true);
      expect(ids.has("job:NightlySweep")).toBe(true);
      expect(ids.has("subscription:price-jobs")).toBe(true);
      // Mixed EF Core: `orders` kept, `Orders` deduped, unrelated `AuditEntries` NOT dropped!
      expect(ids.has("table:orders")).toBe(true);
      expect(ids.has("table:Orders")).toBe(false);
      expect(ids.has("table:AuditEntries")).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts Java/Spring, Go Watermill/multiline HTTP, and Python multiline routes & Kafka", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-polyglot-"));
    try {
      // Java / Spring Boot
      fs.mkdirSync(path.join(tmp, "java-svc/src/main/java/com/acme"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "java-svc/src/main/resources"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "java-svc/src/test/java/com/acme"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "java-svc/pom.xml"),
        `<project><artifactId>cart-svc</artifactId><dependencies>
          <dependency><artifactId>spring-boot-starter-web</artifactId></dependency>
          <dependency><artifactId>spring-boot-starter-graphql</artifactId></dependency>
          <dependency><artifactId>spring-kafka</artifactId></dependency>
          <dependency><artifactId>spring-data-mongodb</artifactId></dependency>
        </dependencies></project>`,
      );
      fs.writeFileSync(
        path.join(tmp, "java-svc/src/main/resources/application.yaml"),
        [
          `clients:`,
          `  pricing:`,
          `    base-url: https://pricing.volvocars.internal/api`,
          `kafka:`,
          `  consumer:`,
          `    topic: cart.orders.v1`,
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "java-svc/src/main/java/com/acme/CartController.java"),
        [
          `@RequestMapping("/v1/cart")`,
          `public class CartController {`,
          `  @GetMapping(`,
          `    value = "/{id}"`,
          `  )`,
          `  public Cart getCart() { return null; }`,
          `  @QueryMapping`,
          `  public Cart cartById() { return null; }`,
          `  @KafkaListener(topics = "order-events")`,
          `  public void onOrder() { kafkaTemplate.send("cart-updated", "ok"); }`,
          `  @Scheduled(fixedRate = 60000)`,
          `  public void sweepExpiredCarts() {}`,
          `}`,
          `@Table(name = "shopping_carts")`,
          `class CartEntity {}`,
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "java-svc/src/test/java/com/acme/CartControllerIT.java"),
        `@GetMapping("/should-be-ignored") class CartControllerIT {}`,
      );

      // Go service (Watermill + multiline http.NewRequestWithContext + go-httpserver)
      fs.mkdirSync(path.join(tmp, "go-svc"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "go-svc/go.mod"),
        [
          `module github.com/volvo-cars/go-svc`,
          `require (`,
          `  github.com/volvo-cars/go-httpserver v1.2.0`,
          `  github.com/ThreeDotsLabs/watermill v1.3.5`,
          `  github.com/redis/go-redis/v9 v9.5.0`,
          `)`,
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "go-svc/main.go"),
        [
          `package main`,
          `func run() {`,
          `  publisher.Publish("config.generated", msg)`,
          `  router.AddHandler("h1", "prins.ingested", sub, "out", pub, fn)`,
          `  req, _ := http.NewRequestWithContext(`,
          `    ctx,`,
          `    http.MethodPost,`,
          `    "https://solver.internal/v1/optimize",`,
          `    body,`,
          `  )`,
          `}`,
        ].join("\n"),
      );

      // Python service (multiline FastAPI + confluent-kafka)
      fs.mkdirSync(path.join(tmp, "py-svc"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "py-svc/pyproject.toml"),
        `[project]\nname = "py-svc"\ndependencies = ["fastapi>=0.110", "confluent-kafka>=2.3", "azure-storage-blob>=12.0"]\n`,
      );
      fs.writeFileSync(
        path.join(tmp, "py-svc/api.py"),
        [
          `@router.post(`,
          `    "/solve",`,
          `    status_code=200,`,
          `)`,
          `async def solve_model():`,
          `    return {}`,
        ].join("\n"),
      );

      const res = scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));

      // Java
      expect(ids.has("route:GET:/v1/cart/{id}")).toBe(true);
      expect(ids.has("route:GRAPHQL:cartById")).toBe(true);
      expect(ids.has("subscription:order-events")).toBe(true);
      expect(ids.has("topic:cart-updated")).toBe(true);
      expect(ids.has("job:sweepExpiredCarts")).toBe(true);
      expect(ids.has("table:shopping_carts")).toBe(true);
      expect(ids.has("outbound:HTTP:pricing.volvocars.internal/api")).toBe(true);
      expect(ids.has("subscription:cart.orders.v1")).toBe(true);
      expect(ids.has("route:GET:/should-be-ignored")).toBe(false);

      // Go
      expect(ids.has("topic:config.generated")).toBe(true);
      expect(ids.has("subscription:prins.ingested")).toBe(true);
      expect(ids.has("outbound:POST:/v1/optimize@go-svc/main.go#L5")).toBe(true);
      const goPkg = res.repository.package_roots.find((p) => p.path === "go-svc");
      expect(goPkg?.frameworks.some((f) => f.name === "go-httpserver")).toBe(true);
      expect(goPkg?.frameworks.some((f) => f.name === "watermill")).toBe(true);

      // Python
      expect(ids.has("route:POST:/solve")).toBe(true);
      const pyPkg = res.repository.package_roots.find((p) => p.path === "py-svc");
      expect(pyPkg?.frameworks.some((f) => f.name === "kafka")).toBe(true);
      expect(pyPkg?.frameworks.some((f) => f.name === "google-cloud-pubsub")).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts Java positional @Document & application.properties, C# WolverineFx/Cosmos/repo-filter, TS GraphQLClient, and Go stores/retryablehttp", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-audit-fixes-"));
    try {
      // Java positional @Document + application.properties
      fs.mkdirSync(path.join(tmp, "java-mongo/src/main/java/com/acme"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "java-mongo/src/main/resources"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "java-mongo/pom.xml"), `<project><artifactId>quote-svc</artifactId></project>`);
      fs.writeFileSync(
        path.join(tmp, "java-mongo/src/main/java/com/acme/Formula.java"),
        `@Document("quote_service_formulas")\npublic class Formula {}\n`,
      );
      fs.writeFileSync(
        path.join(tmp, "java-mongo/src/main/resources/application.properties"),
        [
          `spring.data.mongodb.uri=mongodb://mongo.internal:27017/finance_assessment`,
          `santander.client.base-url=https://api.santander.example/v2/credit`,
        ].join("\n"),
      );

      // C# WolverineFx Kafka + config-driven CosmosDB + DB repo DeleteAsync false-positive guard
      fs.mkdirSync(path.join(tmp, "cs-svc"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "cs-svc/App.csproj"), `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`);
      fs.writeFileSync(
        path.join(tmp, "cs-svc/appsettings.json"),
        JSON.stringify({ CosmosDb: { DatabaseName: "stock-db", ContainerName: "stock_items" } }),
      );
      fs.writeFileSync(
        path.join(tmp, "cs-svc/Program.cs"),
        [
          `options.ListenToKafkaTopic("offer-scheduled");`,
          `options.PublishMessage<OfferStarted>().ToKafkaTopic(OutboundEvents.Topic);`,
          `var container = cosmosClient.GetContainer(settings.DatabaseName, settings.ContainerName);`,
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "cs-svc/BaseRepository.cs"),
        `public class BaseRepository { public Task Remove(string id) => _repository.DeleteAsync(id); }\n`,
      );

      // TypeScript GraphQLClient with same-file const URL
      fs.mkdirSync(path.join(tmp, "ts-app/src"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "ts-app/package.json"), `{"name":"explorer"}`);
      fs.writeFileSync(
        path.join(tmp, "ts-app/src/client.ts"),
        `const PROD_URL = 'https://qagraph.volvocars.com/graphql';\nexport const client = new GraphQLClient(url, {});\n`,
      );

      // Go retryablehttp + reverse proxy + redis + azblob
      fs.mkdirSync(path.join(tmp, "go-wltp"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "go-wltp/go.mod"), `module github.com/volvo-cars/wltp-facade\n`);
      fs.writeFileSync(
        path.join(tmp, "go-wltp/setup.go"),
        [
          `package main`,
          `func initAll() {`,
          `  _ = redis.NewClient(&redis.Options{})`,
          `  _, _ = azblob.NewClient(url, cred, nil)`,
          `  _ = httputil.NewSingleHostReverseProxy(target)`,
          `  _, _ = retryablehttp.NewRequestWithContext(ctx, http.MethodGet, "https://upstream.internal/v1/wltp", nil)`,
          `}`,
        ].join("\n"),
      );

      const res = scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));

      // Java
      expect(ids.has("table:quote_service_formulas")).toBe(true);
      expect(ids.has("table:finance_assessment")).toBe(true);
      expect(ids.has("outbound:HTTP:api.santander.example/v2/credit")).toBe(true);

      // C#
      expect(ids.has("subscription:offer-scheduled")).toBe(true);
      expect(ids.has("topic:OutboundEvents.Topic")).toBe(true);
      expect(ids.has("table:stock_items")).toBe(true);
      expect(ids.has("table:ContainerName")).toBe(true);
      // DB repository DeleteAsync must NOT emit a false-positive HTTP outbound call
      expect(res.inventory.surfaces.some((s) => s.file.endsWith("BaseRepository.cs") && s.extractor === "csharp-httpclient")).toBe(false);

      // TS GraphQLClient
      expect(ids.has("outbound:POST:/graphql@ts-app/src/client.ts#L2")).toBe(true);

      // Go stores + retryablehttp + reverse proxy
      expect(ids.has("table:redis")).toBe(true);
      expect(ids.has("table:azure-blob-storage")).toBe(true);
      expect(ids.has("outbound:go-reverse-proxy:go-wltp/setup.go#L5")).toBe(true);
      expect(ids.has("outbound:GET:/v1/wltp@go-wltp/setup.go#L6")).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
