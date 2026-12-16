import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ArchivedRepositoryError, checkCiteAnchors, normalizeRouteKey, parseGitHubRepoSlug, scanRepository } from "../src/index.js";

describe("packages/scanner", () => {
  it("normalizes path parameters across OpenAPI, Express/Chi, and Flask styles", async () => {
    expect(normalizeRouteKey("get", "/v1/orders/{orderId}/")).toBe("GET /v1/orders/{}");
    expect(normalizeRouteKey("GET", "/v1/orders/:id")).toBe("GET /v1/orders/{}");
    expect(normalizeRouteKey("post", "/v1/orders/<int:id>")).toBe("POST /v1/orders/{}");
  });

  it("parses GitHub repo slugs and refuses to scan archived repositories", async () => {
    expect(parseGitHubRepoSlug("volvo-cars/gpe-price")).toBe("volvo-cars/gpe-price");
    expect(parseGitHubRepoSlug("https://github.com/volvo-cars/gpe-price.git")).toBe("volvo-cars/gpe-price");
    expect(parseGitHubRepoSlug("git@github.com:volvo-cars/gpe-price.git")).toBe("volvo-cars/gpe-price");
    expect(parseGitHubRepoSlug("ssh://git@github.com/volvo-cars/gpe-price")).toBe("volvo-cars/gpe-price");
    expect(parseGitHubRepoSlug("https://gitlab.example.com/org/repo.git")).toBeUndefined();
    expect(parseGitHubRepoSlug("../local-repo")).toBeUndefined();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-archived-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: tmp, stdio: "ignore" });
      execFileSync("git", ["remote", "add", "origin", "https://github.com/volvo-cars/old-archived-svc.git"], {
        cwd: tmp,
        stdio: "ignore",
      });
      fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "old-archived-svc" }));

      await expect(
        scanRepository(tmp, { checkArchived: (remote) => remote.includes("old-archived-svc") }),
      ).rejects.toThrow(ArchivedRepositoryError);

      const allowed = await scanRepository(tmp, { checkArchived: () => false });
      expect(allowed.repository.repo_name).toBe(path.basename(tmp));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("resolves Python HTTP calls using same-scope literal URLs without guessing reassigned values", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-python-url-"));
    try {
      fs.writeFileSync(path.join(tmp, "pyproject.toml"), '[project]\nname = "client"\n');
      fs.writeFileSync(path.join(tmp, "client.py"), [
        "import requests",
        "def images(token):",
        '    url = "https://www.example.com/api/graphql"',
        "    response = requests.post(url, json={'token': token})",
        "    url = get_url()",
        "    requests.get(url)",
        "def conditional(flag):",
        '    url = "https://www.example.com/first"',
        "    if flag:",
        '        url = "https://www.example.com/other"',
        "    requests.post(url)",
        "def separate():",
        "    requests.get(url)",
        "def annotated():",
        "    endpoint: str = '/orders'",
        "    requests.get(endpoint)",
        "def different_blocks(first, second):",
        "    if first:",
        "        url = '/first'",
        "    if second:",
        "        requests.get(url)",
      ].join("\n"));

      const outbounds = (await scanRepository(tmp)).inventory.surfaces.filter((s) => s.extractor === "python-http-client");
      expect(outbounds.find((s) => s.lines?.[0] === 4)?.details).toEqual({
        method: "POST",
        path: "/api/graphql",
        host: "www.example.com",
      });
      for (const line of [6, 11, 13]) {
        expect(outbounds.find((s) => s.lines?.[0] === line)?.details).toEqual({
          method: line === 11 ? "POST" : "GET",
          dynamic: true,
        });
      }
      expect(outbounds.find((s) => s.lines?.[0] === 16)?.details).toEqual({ method: "GET", path: "/orders" });
      expect(outbounds.find((s) => s.lines?.[0] === 21)?.details).toEqual({ method: "GET", dynamic: true });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("scans a synthetic polyglot repo, cross-checks OpenAPI vs code, and detects moved/changed cite anchors", async () => {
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

      const result = await scanRepository(tmp);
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

  it("extracts routes and outbound calls across Rust, Go, Java, C#, TypeScript (Orval + dynamic), and Python", async () => {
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

      const res = await scanRepository(tmp);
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

  it("extracts client OpenAPI specs in provider/proxy dirs, @hey-api/openapi-ts sdk.gen.ts, and mappersmith resources", async () => {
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

      const res = await scanRepository(tmp);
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

  it("extracts .NET EF Core tables, appsettings Kafka topics, MassTransit/ServiceBus/RabbitMQ/Hangfire surfaces", async () => {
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

      const res = await scanRepository(tmp);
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

  it("extracts appsettings.json HTTP clients, .nswag clients, and Apollo router.yaml subgraphs", async () => {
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

      const res = await scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));
      expect(ids.has("outbound:HTTP:gpe-price.weu-qa.example.com/")).toBe(true);
      expect(ids.has("outbound:HTTP:disco.weu-qa.example.com/query/")).toBe(true);
      expect(ids.has("outbound:HTTP:nswag:GripVehicleClient")).toBe(true);
      expect(ids.has("outbound:GRAPHQL:subgraph:pricing")).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles JSONC appsettings, Directory.Packages.props, SignalR, MapGroup, Mongo/Cosmos, Azure Functions, and mixed EF Core DbSets", async () => {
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

      const res = await scanRepository(tmp);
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

  it("extracts Java/Spring, Go Watermill/multiline HTTP, and Python multiline routes & Kafka", async () => {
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

      const res = await scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));

      // Java
      expect(ids.has("route:GET:/v1/cart/{id}")).toBe(true);
      expect(ids.has("route:GQL_QUERY:/graphql#Query.cartById")).toBe(true);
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

  it("extracts multi-line Spring RestClient/WebClient fluent calls, uriBuilder lambdas, HttpMethod.DELETE, and string constants", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-java-restclient-"));
    try {
      fs.mkdirSync(path.join(tmp, "src/main/java/com/example"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "pom.xml"), "<project><artifactId>orders</artifactId></project>");
      fs.writeFileSync(
        path.join(tmp, "src/main/java/com/example/Clients.java"),
        [
          "package com.example;",
          "class Clients {",
          '  private static final String CHECK_PATH = "/v1/check";',
          "  void run() {",
          "    leadsClient",
          "        .post()",
          '        .uri("/wffm/createlead")',
          "        .retrieve();",
          "    fleetClient",
          "        .get()",
          "        .uri(",
          '            "/v1/fleet/{id}", id)',
          "        .retrieve();",
          "    cmsClient",
          "        .get()",
          "        .uri(",
          "            uriBuilder ->",
          "                uriBuilder",
          '                    .path("/content-delivery/v1/dict")',
          "                    .build())",
          "        .retrieve();",
          "    cleClient",
          "        .method(HttpMethod.DELETE)",
          '        .uri("/reservations/{id}", id)',
          "        .retrieve();",
          "    bastionClient",
          "        .post()",
          "        .uri(CHECK_PATH)",
          "        .retrieve();",
          "  }",
          "}",
        ].join("\n"),
      );

      const outbounds = (await scanRepository(tmp)).inventory.surfaces.filter((s) => s.extractor === "spring-webclient");
      const pairs = outbounds.map((s) => `${s.details?.method} ${s.details?.path}`);
      expect(pairs).toEqual(
        expect.arrayContaining([
          "POST /wffm/createlead",
          "GET /v1/fleet/{id}",
          "GET /content-delivery/v1/dict",
          "DELETE /reservations/{id}",
          "POST /v1/check",
        ]),
      );
      expect(outbounds).toHaveLength(5);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts Java positional @Document & application.properties, C# WolverineFx/Cosmos/repo-filter, TS GraphQLClient, and Go stores/retryablehttp", async () => {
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

      const res = await scanRepository(tmp);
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

  it("extracts Next.js Pages/App Router export-const routes, generic fetch with local URL resolution, multiline GraphQL/Apollo, Hono use(), and skips non-runtime files", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-nextjs-ts-"));
    try {
      // App 1: Next.js App Router + generic fetch + multiline GraphQL + Apollo + Hono + non-runtime files
      fs.mkdirSync(path.join(tmp, "apps/web/app/api/profile"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "apps/web/app/docs"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "apps/web/src/services"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "apps/web/src/components/pages"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "apps/web/e2e"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "apps/web/public"), { recursive: true });

      fs.writeFileSync(
        path.join(tmp, "apps/web/package.json"),
        JSON.stringify({ name: "web", dependencies: { next: "15.0.0", hono: "4.0.0", "@apollo/client": "3.9.0" } }),
      );
      fs.writeFileSync(path.join(tmp, "apps/web/tsconfig.json"), "{}");

      // export const POST = ... and export { GET }
      fs.writeFileSync(
        path.join(tmp, "apps/web/app/api/profile/route.ts"),
        `const getHandler = () => Response.json({});\nexport const POST = withAuth(async () => Response.json({}));\nexport { getHandler as GET };\n`,
      );
      // non-/api/ route.ts
      fs.writeFileSync(
        path.join(tmp, "apps/web/app/docs/route.ts"),
        `export const GET = async () => new Response("ok");\n`,
      );
      // generic fetch<T> with local URL var + method def false positive
      fs.writeFileSync(
        path.join(tmp, "apps/web/src/services/cart.ts"),
        [
          `export async function savePartners(base: string, cartId: string) {`,
          `  const url = \`\${base}/v2/carts/\${cartId}/partners\`;`,
          `  return fetch<SaveResponse>(url, {`,
          `    method: 'PUT',`,
          `  });`,
          `}`,
          `export const adapter = {`,
          `  fetch(input: string, options?: RequestInit) {`,
          `    return options;`,
          `  },`,
          `};`,
        ].join("\n"),
      );
      // multiline GraphQLClient + Apollo createHttpLink
      fs.writeFileSync(
        path.join(tmp, "apps/web/src/services/gql.ts"),
        [
          `const FEDERATED_GRAPH_URL = "https://federated-graph.example.com/graphql";`,
          `export const gql = new GraphQLClient(`,
          `  FEDERATED_GRAPH_URL,`,
          `  { headers: {} },`,
          `);`,
          `export const link = createHttpLink({`,
          `  uri: "https://apollo.example.com/v1/graphql",`,
          `});`,
        ].join("\n"),
      );
      // Hono app.use('/rpc/*', ...)
      fs.writeFileSync(
        path.join(tmp, "apps/web/src/services/server.ts"),
        `app.use('/rpc/*', trpcServer());\napp.use(prettyJSON());\n`,
      );
      // Must NOT match components/pages/ as Next.js Pages Router
      fs.writeFileSync(path.join(tmp, "apps/web/src/components/pages/Hero.tsx"), `export const Hero = () => null;\n`);
      // Non-runtime files that must be skipped
      fs.writeFileSync(path.join(tmp, "apps/web/e2e/checkout.ts"), `fetch("https://ignored.example.com/e2e");\n`);
      fs.writeFileSync(path.join(tmp, "apps/web/src/services/Button.stories.tsx"), `fetch("https://ignored.example.com/story");\n`);
      fs.writeFileSync(path.join(tmp, "apps/web/public/mockServiceWorker.js"), `fetch("https://ignored.example.com/msw");\n`);

      // App 2: Next.js Pages Router
      fs.mkdirSync(path.join(tmp, "apps/legacy/pages/api/v1"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "apps/legacy/pages/cars"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "apps/legacy/package.json"), JSON.stringify({ name: "legacy", dependencies: { next: "14.0.0" } }));
      fs.writeFileSync(path.join(tmp, "apps/legacy/pages/_app.tsx"), `export default function App() { return null; }\n`);
      fs.writeFileSync(path.join(tmp, "apps/legacy/pages/index.tsx"), `export default function Home() { return null; }\n`);
      fs.writeFileSync(path.join(tmp, "apps/legacy/pages/cars/[slug].tsx"), `export default function Car() { return null; }\n`);
      fs.writeFileSync(path.join(tmp, "apps/legacy/pages/api/v1/health.ts"), `export default function handler() {}\n`);

      const res = await scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));

      // tsconfig.json marks hoisted-TS monorepo package as typescript
      const webPkg = res.repository.package_roots.find((p) => p.path === "apps/web");
      expect(webPkg?.language).toBe("typescript");

      // Next.js App Router export const + alias + non-/api/
      expect(ids.has("route:POST:/api/profile")).toBe(true);
      expect(ids.has("route:GET:/api/profile")).toBe(true);
      expect(ids.has("route:GET:/docs")).toBe(true);

      // Generic fetch<T> resolved local URL + PUT method; method definition NOT emitted
      expect(ids.has("outbound:PUT:/v2/carts/{cartId}/partners@apps/web/src/services/cart.ts#L3")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.file === "apps/web/src/services/cart.ts" && s.lines?.[0] === 8)).toBe(false);

      // Multiline GraphQLClient + Apollo createHttpLink
      const gqlOut = res.inventory.surfaces.find((s) => s.file === "apps/web/src/services/gql.ts" && s.lines?.[0] === 2);
      expect(gqlOut?.details?.host).toBe("federated-graph.example.com");
      expect(gqlOut?.details?.path).toBe("/graphql");
      const apolloOut = res.inventory.surfaces.find((s) => s.file === "apps/web/src/services/gql.ts" && s.lines?.[0] === 6);
      expect(apolloOut?.details?.host).toBe("apollo.example.com");
      expect(apolloOut?.details?.path).toBe("/v1/graphql");

      // Hono app.use('/rpc/*', ...)
      expect(ids.has("route:ANY:/rpc/*")).toBe(true);

      // Next.js Pages Router
      expect(ids.has("screen:/")).toBe(true);
      expect(ids.has("screen:/cars/{slug}")).toBe(true);
      expect(ids.has("route:ANY:/api/v1/health")).toBe(true);
      expect(ids.has("screen:/_app")).toBe(false);
      expect(ids.has("screen:/Hero")).toBe(false);

      // Non-runtime files excluded
      expect(res.inventory.surfaces.some((s) => s.file.includes("e2e/") || s.file.includes(".stories.") || s.file.includes("mockServiceWorker"))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts dynamic-URL GraphQL clients, graphql-request request(), gql.tada, wrappers, and long-header POST fetch", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-fedgraph-"));
    try {
      fs.mkdirSync(path.join(tmp, "app/src"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "app/package.json"), JSON.stringify({ name: "app" }));
      fs.writeFileSync(
        path.join(tmp, "app/src/gql.ts"),
        [
          `import { request, GraphQLClient } from 'graphql-request';`,
          `import { initGraphQLTada } from 'gql.tada';`,
          `export const c = new GraphQLClient(process.env.FED_GRAPH_URL!);`,
          `export const r = () => request(envUrl, QUERY);`,
          `export const q = createGqlQuery({ query: QUERY });`,
          `export const g = initGraphQLTada<{`,
          `  introspection: unknown;`,
          `}>();`,
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "app/src/proxy.ts"),
        [
          `export async function proxy(body: string) {`,
          `  return fetch('https://www.volvocars.com/api/graphql', {`,
          `    headers: {`,
          `      'a': '1',`,
          `      'b': '2',`,
          `      'c': '3',`,
          `      'd': '4',`,
          `      'e': '5',`,
          `      'f': '6',`,
          `      'g': '7',`,
          `    },`,
          `    method: 'POST',`,
          `    body,`,
          `  });`,
          `}`,
        ].join("\n"),
      );

      const res = await scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));
      expect(ids.has("outbound:POST:/graphql@app/src/gql.ts#L3")).toBe(true);
      expect(ids.has("outbound:POST:/graphql@app/src/gql.ts#L4")).toBe(true);
      expect(ids.has("outbound:POST:/graphql@app/src/gql.ts#L5")).toBe(true);
      expect(ids.has("outbound:POST:/graphql@app/src/gql.ts#L6")).toBe(true);
      expect(ids.has("outbound:POST:/api/graphql@app/src/proxy.ts#L2")).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts Salesforce SFDX package roots, Named Credentials, Remote Sites, Apex REST/callouts/Platform Events/jobs, and skips @isTest", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-sfdc-"));
    try {
      const base = path.join(tmp, "unpackaged/main/default");
      fs.mkdirSync(path.join(base, "classes"), { recursive: true });
      fs.mkdirSync(path.join(base, "triggers"), { recursive: true });
      fs.mkdirSync(path.join(base, "namedCredentials"), { recursive: true });
      fs.mkdirSync(path.join(base, "remoteSiteSettings"), { recursive: true });

      // Root sfdx-project.json alongside a dev-tooling package.json (sfdx-project.json must win)
      fs.writeFileSync(
        path.join(tmp, "sfdx-project.json"),
        JSON.stringify({
          packageDirectories: [{ path: "unpackaged", default: true }],
          sourceApiVersion: "65.0",
        }),
      );
      fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "sfdx-tooling" }));

      // Modern Named Credential (namedCredentialParameters)
      fs.writeFileSync(
        path.join(base, "namedCredentials/VolvoIdUserAccountAPIAdmin.namedCredential-meta.xml"),
        [
          `<NamedCredential xmlns="http://soap.sforce.com/2006/04/metadata">`,
          `  <calloutStatus>Enabled</calloutStatus>`,
          `  <label>Volvo ID Admin</label>`,
          `  <namedCredentialParameters>`,
          `    <parameterName>Url</parameterName>`,
          `    <parameterType>Url</parameterType>`,
          `    <parameterValue>https://volvoid.volvocars.biz/api</parameterValue>`,
          `  </namedCredentialParameters>`,
          `</NamedCredential>`,
        ].join("\n"),
      );
      // Legacy Named Credential (<endpoint>)
      fs.writeFileSync(
        path.join(base, "namedCredentials/Snowflake_Integration.namedCredential-meta.xml"),
        [
          `<NamedCredential xmlns="http://soap.sforce.com/2006/04/metadata">`,
          `  <calloutStatus>Enabled</calloutStatus>`,
          `  <endpoint>https://snowflake.volvocars.biz/v1/ingest</endpoint>`,
          `  <label>Snowflake</label>`,
          `</NamedCredential>`,
        ].join("\n"),
      );
      // Active + Inactive Remote Site Settings
      fs.writeFileSync(
        path.join(base, "remoteSiteSettings/AdobeSign.remoteSite-meta.xml"),
        `<RemoteSiteSetting><isActive>true</isActive><url>https://api.eu1.echosign.com</url></RemoteSiteSetting>`,
      );
      fs.writeFileSync(
        path.join(base, "remoteSiteSettings/OldDisabled.remoteSite-meta.xml"),
        `<RemoteSiteSetting><isActive>false</isActive><url>https://old.disabled.biz</url></RemoteSiteSetting>`,
      );

      // Production @RestResource class starting with `testdrive` (must NOT be treated as a test!)
      fs.writeFileSync(
        path.join(base, "classes/testdriveAccountREST.cls"),
        [
          `@RestResource(urlMapping='/TestDrive/Account/*')`,
          `global with sharing class testdriveAccountREST {`,
          `  @HttpPost`,
          `  global static void createAccount() {}`,
          `}`,
        ].join("\n"),
      );
      // Apex class with constant-based callout, dynamic setEndpoint + callout constant, Platform Event publish, and Schedulable job
      fs.writeFileSync(
        path.join(base, "classes/LeadSyncService.cls"),
        [
          `/**`,
          ` * A class that implements Schedulable for syncing leads.`,
          ` * // class BogusLineComment implements Database.Batchable`,
          ` */`,
          `public class LeadSyncService implements Schedulable {`,
          `  private static final String USER_NC = 'callout:VolvoIdUserAccountAPIAdmin';`,
          `  private static final String USER_PATH = '/v1/users/';`,
          `  private static final String SNOWFLAKE_NC = 'callout:Snowflake_Integration';`,
          `  public void execute(SchedulableContext sc) {`,
          `    HttpRequest req = new HttpRequest();`,
          `    req.setMethod('GET');`,
          `    req.setEndpoint(USER_NC + USER_PATH + 'abc');`,
          `    HttpRequest req2 = new HttpRequest();`,
          `    req2.setEndpoint(buildDynamicUrl());`,
          `    List<Lead_Update__e> evts = new List<Lead_Update__e>();`,
          `    EventBus.publish(evts);`,
          `  }`,
          `}`,
        ].join("\n"),
      );
      // @isTest class must be skipped even without Test suffix
      fs.writeFileSync(
        path.join(base, "classes/MockHelper.cls"),
        [
          `@isTest`,
          `private class MockHelper {`,
          `  static void run() {`,
          `    HttpRequest r = new HttpRequest();`,
          `    r.setEndpoint('https://should-not-appear.biz/test');`,
          `  }`,
          `}`,
        ].join("\n"),
      );
      // Platform Event trigger
      fs.writeFileSync(
        path.join(base, "triggers/LeadUpdatePlatformEvent.trigger"),
        `trigger LeadUpdatePlatformEvent on Lead_Update__e (after insert) {}`,
      );

      const res = await scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));

      // Package root is apex (sfdx-project.json won over package.json)
      expect(res.repository.package_roots).toHaveLength(1);
      expect(res.repository.package_roots[0]!.language).toBe("apex");
      expect(res.structure.packages[0]!.source_files).toBeGreaterThanOrEqual(3);

      // Named Credentials + Remote Site Settings
      expect(ids.has("outbound:HTTP:volvoid.volvocars.biz/api")).toBe(true);
      expect(ids.has("outbound:HTTP:snowflake.volvocars.biz/v1/ingest")).toBe(true);
      expect(ids.has("outbound:HTTP:api.eu1.echosign.com/")).toBe(true);
      expect(ids.has("outbound:HTTP:old.disabled.biz/")).toBe(false);

      // Inbound @RestResource (including testdrive* production class)
      expect(ids.has("route:POST:/services/apexrest/TestDrive/Account/*")).toBe(true);

      // Outbound Apex callouts resolved against Named Credentials
      expect(
        res.inventory.surfaces.some(
          (s) =>
            s.extractor === "apex-http-callout" &&
            s.details?.host === "volvoid.volvocars.biz" &&
            s.details?.method === "GET" &&
            s.details?.named_credential === "VolvoIdUserAccountAPIAdmin",
        ),
      ).toBe(true);
      expect(
        res.inventory.surfaces.some(
          (s) =>
            s.extractor === "apex-http-callout" &&
            s.details?.host === "snowflake.volvocars.biz" &&
            s.details?.named_credential === "Snowflake_Integration",
        ),
      ).toBe(true);

      // Platform Event publish + trigger subscription + Schedulable job (comments must not create bogus jobs)
      expect(ids.has("topic:Lead_Update__e")).toBe(true);
      expect(ids.has("subscription:Lead_Update__e")).toBe(true);
      expect(ids.has("job:LeadSyncService")).toBe(true);
      expect(ids.has("job:that")).toBe(false);
      expect(ids.has("job:BogusLineComment")).toBe(false);

      // Standard Salesforce Platform Data API routes emitted from sfdx-project.json
      expect(ids.has("route:POST:/services/data/v{version}/composite")).toBe(true);
      expect(ids.has("route:POST:/services/data/v{version}/sobjects/{sobject}")).toBe(true);
      expect(ids.has("route:POST:/services/oauth2/token")).toBe(true);

      // @isTest class ignored
      expect(res.inventory.surfaces.some((s) => s.details?.host === "should-not-appear.biz")).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts appsettings.Prod.json OAuth2/ServiceBus configs and C# HttpRequestMessage(new Uri(baseUri, const))", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-dotnet-sf-"));
    try {
      const write = (rel: string, content: string) => {
        const full = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
      };
      write("LeadsApi/LeadsApi.csproj", `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`);
      write("LeadsApi/appsettings.json", JSON.stringify({ Salesforce: { OAuth2Url: "" }, ServiceBus: { LeadCreatedTopic: "" } }));
      write(
        "LeadsApi/appsettings.Prod.json",
        JSON.stringify({
          Salesforce: { OAuth2Url: "https://volvocars.lightning.force.com/services/oauth2/token" },
          ServiceBus: { LeadCreatedTopic: "leads-prod-lead-created" },
        }),
      );
      write(
        "LeadsApi/SalesforceClient.cs",
        [
          `using System.Net.Http;`,
          `internal class SalesforceClient {`,
          `  const string SFVersion = "v64.0";`,
          `  const string BaseCompositeUrl = $"/services/data/{SFVersion}/composite";`,
          `  HttpRequestMessage BuildComposite(Uri baseUri) => new HttpRequestMessage(HttpMethod.Post, new Uri(baseUri, BaseCompositeUrl));`,
          `  HttpRequestMessage BuildApac(string url) => new HttpRequestMessage(HttpMethod.Post, $"{url}/services/data/v48.0/sobjects/Lead");`,
          `}`,
        ].join("\n"),
      );

      const res = await scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));
      expect(ids.has("outbound:HTTP:volvocars.lightning.force.com/services/oauth2/token")).toBe(true);
      expect(ids.has("topic:leads-prod-lead-created")).toBe(true);
      expect(
        res.inventory.surfaces.some(
          (s) => s.kind === "outbound_call" && s.details?.method === "POST" && s.details?.path === "/services/data/v64.0/composite",
        ),
      ).toBe(true);
      expect(
        res.inventory.surfaces.some(
          (s) => s.kind === "outbound_call" && s.details?.method === "POST" && s.details?.path === "/services/data/v48.0/sobjects/Lead",
        ),
      ).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts hardened multi-line HTTP calls, router prefixes, and declarative specs across all languages", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-hardened-all-"));
    try {
      const write = (rel: string, content: string) => {
        const full = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
      };

      // TS/JS (.mjs, multi-line fetch, axios config object, Express app.use prefix)
      write("js-svc/package.json", JSON.stringify({ name: "js-svc", dependencies: { express: "4.18.0", axios: "1.6.0" } }));
      write(
        "js-svc/src/routes.mjs",
        [
          `import express from 'express';`,
          `const app = express();`,
          `const router = express.Router();`,
          `router.post('/submit', handler);`,
          `app.use('/api/v1/leads', router);`,
          `const BASE = 'https://crm.example.com';`,
          `await fetch(`,
          `  \`\${BASE}/leads/create\`,`,
          `  { method: 'POST', body: '{}' }`,
          `);`,
          `await axios({`,
          `  method: 'PUT',`,
          `  url: '/v2/customers/update',`,
          `});`,
        ].join("\n"),
      );

      // Python (per-router APIRouter prefixes, multi-line httpx, urllib.request, Django path)
      write("py-svc/pyproject.toml", `[project]\nname = "py-svc"\ndependencies = ["fastapi", "httpx"]\n`);
      write(
        "py-svc/app.py",
        [
          `from fastapi import APIRouter`,
          `import httpx, urllib.request`,
          `orders_router = APIRouter(prefix="/orders")`,
          `users_router = APIRouter(prefix="/users")`,
          `@orders_router.post("/create")`,
          `async def create_order(): pass`,
          `@users_router.get("/me")`,
          `async def get_me(): pass`,
          `await client.post(`,
          `    "https://billing.example.com/v1/charge",`,
          `    json=payload,`,
          `)`,
          `urllib.request.urlopen("https://legacy.example.com/v1/ping")`,
        ].join("\n"),
      );
      write("py-svc/urls.py", `urlpatterns = [\n  path("api/v1/invoices/<int:id>/", views.invoice),\n]\n`);

      // Java & Kotlin (multi-line RestTemplate.exchange, HttpRequest.newBuilder, OkHttp, JAX-RS, Kotlin uri lambda)
      write("jvm-svc/pom.xml", `<project><artifactId>jvm-svc</artifactId></project>`);
      write(
        "jvm-svc/src/main/java/Client.java",
        [
          `@Path("/v1/quotes")`,
          `public class Client {`,
          `  @POST`,
          `  @Path("/calc")`,
          `  public void calc() {`,
          `    restTemplate.exchange(`,
          `      "https://pricing.example.com/v1/rate",`,
          `      HttpMethod.POST,`,
          `      entity,`,
          `      String.class`,
          `    );`,
          `    HttpRequest.newBuilder()`,
          `      .uri(URI.create("https://inventory.example.com/v2/stock"))`,
          `      .POST(body)`,
          `      .build();`,
          `    new Request.Builder().url("https://audit.example.com/events").post(body).build();`,
          `  }`,
          `}`,
        ].join("\n"),
      );
      write(
        "jvm-svc/src/main/kotlin/KtClient.kt",
        [
          `class KtClient(val webClient: WebClient) {`,
          `  fun send() = webClient.post()`,
          `    .uri { it.path("/v1/kt-leads").build() }`,
          `    .retrieve()`,
          `}`,
        ].join("\n"),
      );

      // C# (multi-line [HttpPost], leading / override, HttpRequestMessage, RestSharp, chained MapGroup)
      write("cs-svc/CsSvc.csproj", `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`);
      write(
        "cs-svc/Controller.cs",
        [
          `[Route("api/orders")]`,
          `public class OrdersController : ControllerBase {`,
          `  [HttpPost(`,
          `    "submit"`,
          `  )]`,
          `  public void Submit() {}`,
          `  [HttpGet("/health-override")]`,
          `  public void Health() {}`,
          `  public async Task Call() {`,
          `    var req = new HttpRequestMessage(`,
          `      HttpMethod.Put,`,
          `      "https://erp.example.com/v1/sync"`,
          `    );`,
          `    var rs = new RestRequest("/v1/restsharp", Method.Post);`,
          `  }`,
          `}`,
        ].join("\n"),
      );
      write(
        "cs-svc/Endpoints.cs",
        [
          `var v1 = app.MapGroup("/api/v1");`,
          `var admin = v1.MapGroup("/admin");`,
          `admin.MapDelete("/cache", () => "ok");`,
        ].join("\n"),
      );

      // Go (Gin Group, Gorilla Methods, multi-line http.NewRequestWithContext + fmt.Sprintf)
      write("go-svc/go.mod", `module example.com/go-svc\ngo 1.22\n`);
      write(
        "go-svc/main.go",
        [
          `package main`,
          `func setup() {`,
          `  v2 := r.Group("/api/v2")`,
          `  v2.POST("/bookings", createBooking)`,
          `  mx.HandleFunc("/v1/webhook", handleHook).Methods("POST")`,
          `  req, _ := http.NewRequestWithContext(`,
          `    ctx,`,
          `    http.MethodPatch,`,
          `    fmt.Sprintf("https://crm.example.com/v1/deals/%s", id),`,
          `    body,`,
          `  )`,
          `}`,
        ].join("\n"),
      );

      // Rust (multi-line Axum chained verbs, multi-line reqwest with format!)
      write("rs-svc/Cargo.toml", `[package]\nname = "rs-svc"\nversion = "0.1.0"\n`);
      write(
        "rs-svc/src/main.rs",
        [
          `fn app() {`,
          `  Router::new().route(`,
          `    "/v1/items",`,
          `    get(list_items).post(create_item),`,
          `  );`,
          `  client`,
          `    .post(format!("https://search.example.com/v1/index/{}", idx))`,
          `    .send();`,
          `}`,
        ].join("\n"),
      );

      // AsyncAPI v3 operations + Java properties continuation
      write(
        "jvm-svc/asyncapi.yaml",
        [
          `asyncapi: '3.0.0'`,
          `info: { title: Events, version: '1.0.0' }`,
          `channels:`,
          `  orderCreated: { address: orders.created.v1 }`,
          `  paymentDone: { address: payments.completed.v1 }`,
          `operations:`,
          `  publishOrder: { action: send, channel: { $ref: '#/channels/orderCreated' } }`,
          `  consumePayment: { action: receive, channel: { $ref: '#/channels/paymentDone' } }`,
        ].join("\n"),
      );

      const res = await scanRepository(tmp);
      const ids = new Set(res.inventory.surfaces.map((s) => s.surface_id));

      // JS/TS
      expect(ids.has("route:POST:/api/v1/leads/submit")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "POST" && s.details?.path === "/leads/create" && s.details?.host === "crm.example.com")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "PUT" && s.details?.path === "/v2/customers/update")).toBe(true);

      // Python
      expect(ids.has("route:POST:/orders/create")).toBe(true);
      expect(ids.has("route:GET:/users/me")).toBe(true);
      expect(ids.has("route:ANY:/api/v1/invoices/{id}")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "POST" && s.details?.path === "/v1/charge" && s.details?.host === "billing.example.com")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.path === "/v1/ping" && s.details?.host === "legacy.example.com")).toBe(true);

      // Java & Kotlin
      expect(ids.has("route:POST:/v1/quotes/calc")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "POST" && s.details?.path === "/v1/rate")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "POST" && s.details?.path === "/v2/stock")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "POST" && s.details?.path === "/events")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "POST" && s.details?.path === "/v1/kt-leads")).toBe(true);

      // C#
      expect(ids.has("route:POST:/api/orders/submit")).toBe(true);
      expect(ids.has("route:GET:/health-override")).toBe(true);
      expect(ids.has("route:DELETE:/api/v1/admin/cache")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "PUT" && s.details?.path === "/v1/sync")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "POST" && s.details?.path === "/v1/restsharp")).toBe(true);

      // Go
      expect(ids.has("route:POST:/api/v2/bookings")).toBe(true);
      expect(ids.has("route:POST:/v1/webhook")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "PATCH" && s.details?.path === "/v1/deals/{param}")).toBe(true);

      // Rust
      expect(ids.has("route:GET:/v1/items")).toBe(true);
      expect(ids.has("route:POST:/v1/items")).toBe(true);
      expect(res.inventory.surfaces.some((s) => s.details?.method === "POST" && s.details?.path === "/v1/index/{param}")).toBe(true);

      // AsyncAPI v3
      expect(ids.has("topic:orders.created.v1")).toBe(true);
      expect(ids.has("subscription:payments.completed.v1")).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts Protobuf/gRPC, GraphQL schemas, Salesforce Flows/Platform Events/Custom Metadata, Terraform resources, and config-resolved schedules", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-gaps-1-5-"));
    try {
      const write = (rel: string, content: string) => {
        const full = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
      };

      // 1. Protobuf / gRPC
      write(
        "proto/orders.proto",
        [
          `syntax = "proto3";`,
          `package acme.orders.v1;`,
          `service OrderService {`,
          `  rpc CreateOrder (CreateOrderRequest) returns (CreateOrderResponse);`,
          `  rpc StreamUpdates (StreamRequest) returns (stream UpdateEvent);`,
          `}`,
        ].join("\n"),
      );

      // 2. GraphQL SDL
      write(
        "schema/lead.graphql",
        [
          `type Query {`,
          `  leadById(id: ID!): Lead`,
          `}`,
          `type Mutation {`,
          `  anonymizeLead(id: ID!): Boolean!`,
          `}`,
          `type Subscription {`,
          `  leadUpdated: Lead!`,
          `}`,
        ].join("\n"),
      );

      // 3. Salesforce: Platform Event, Scheduled Flow, Record-Triggered Flow, and grouped Custom Metadata
      write(
        "sfdc/sfdx-project.json",
        JSON.stringify({ packageDirectories: [{ path: "force-app", default: true }] }),
      );
      write(
        "sfdc/force-app/main/default/objects/Lead_Event__e/Lead_Event__e.object-meta.xml",
        `<CustomObject><label>Lead Event</label><description>Lead lifecycle platform event</description></CustomObject>`,
      );
      write(
        "sfdc/force-app/main/default/flows/Nightly_Lead_Retention.flow-meta.xml",
        [
          `<Flow>`,
          `  <label>Nightly Lead Retention</label>`,
          `  <status>Active</status>`,
          `  <processType>AutoLaunchedFlow</processType>`,
          `  <start>`,
          `    <triggerType>Scheduled</triggerType>`,
          `    <object>Lead</object>`,
          `    <schedule><frequency>Daily</frequency><startTime>02:00:00.000Z</startTime></schedule>`,
          `  </start>`,
          `  <recordLookups><object>Lead</object></recordLookups>`,
          `  <recordUpdates><object>Lead</object></recordUpdates>`,
          `</Flow>`,
        ].join("\n"),
      );
      write(
        "sfdc/force-app/main/default/flows/On_Lead_Created.flow-meta.xml",
        [
          `<Flow>`,
          `  <label>On Lead Created</label>`,
          `  <status>Active</status>`,
          `  <start>`,
          `    <triggerType>RecordAfterSave</triggerType>`,
          `    <recordTriggerType>Create</recordTriggerType>`,
          `    <object>Lead</object>`,
          `  </start>`,
          `  <recordCreates><object>Task</object></recordCreates>`,
          `</Flow>`,
        ].join("\n"),
      );
      write(
        "sfdc/force-app/main/default/customMetadata/CC_Document_Retention_Rule.SE_Lead.md-meta.xml",
        [
          `<CustomMetadata>`,
          `  <label>SE Lead</label>`,
          `  <values><field>Market__c</field><value>SE</value></values>`,
          `  <values><field>Retention_Period__c</field><value>90</value></values>`,
          `</CustomMetadata>`,
        ].join("\n"),
      );
      write(
        "sfdc/force-app/main/default/customMetadata/CC_Document_Retention_Rule.DE_Lead.md-meta.xml",
        [
          `<CustomMetadata>`,
          `  <label>DE Lead</label>`,
          `  <values><field>Market__c</field><value>DE</value></values>`,
          `  <values><field>Retention_Period__c</field><value>180</value></values>`,
          `</CustomMetadata>`,
        ].join("\n"),
      );

      // 4. Terraform
      write(
        "infra/main.tf",
        [
          `resource "azurerm_cosmosdb_sql_container" "leads" {`,
          `  name = "leads-container"`,
          `}`,
          `resource "azurerm_servicebus_topic" "lead_events" {`,
          `  name = "lead-events-topic"`,
          `}`,
          `resource "aws_cloudwatch_event_rule" "nightly_cleanup" {`,
          `  name                = "nightly-cleanup"`,
          `  schedule_expression = "cron(0 3 * * ? *)"`,
          `}`,
        ].join("\n"),
      );

      // 5. Config-backed schedule placeholder resolution (Spring + Azure Functions)
      write("svc/pom.xml", `<project><artifactId>retention-svc</artifactId></project>`);
      write(
        "svc/src/main/resources/application.yml",
        `jobs:\n  retention:\n    cron: "0 0 2 * * *"\n`,
      );
      write(
        "svc/src/main/java/com/acme/RetentionJob.java",
        [
          `public class RetentionJob {`,
          `  @Scheduled(cron = "\${jobs.retention.cron}")`,
          `  public void runRetention() {}`,
          `}`,
        ].join("\n"),
      );
      write("azfunc/Func.csproj", `<Project Sdk="Microsoft.NET.Sdk"></Project>`);
      write(
        "azfunc/local.settings.json",
        JSON.stringify({ Values: { CleanupCron: "0 0 4 * * *" } }),
      );
      write(
        "azfunc/CleanupFn.cs",
        [
          `public class CleanupFn {`,
          `  [Function("Cleanup")]`,
          `  public void Run([TimerTrigger("%CleanupCron%")] TimerInfo timer) {}`,
          `}`,
        ].join("\n"),
      );

      const res = await scanRepository(tmp);
      const surfaces = res.inventory.surfaces;
      const ids = new Set(surfaces.map((s) => s.surface_id));

      // 1. Protobuf / gRPC
      expect(ids.has("route:gRPC:/acme.orders.v1.OrderService/CreateOrder")).toBe(true);
      expect(ids.has("route:gRPC:/acme.orders.v1.OrderService/StreamUpdates")).toBe(true);

      // 2. GraphQL
      expect(ids.has("route:GQL_QUERY:/graphql#Query.leadById")).toBe(true);
      expect(ids.has("route:GQL_MUTATION:/graphql#Mutation.anonymizeLead")).toBe(true);
      expect(ids.has("subscription:gql:leadUpdated")).toBe(true);

      // 3. Salesforce
      expect(ids.has("topic:Lead_Event__e")).toBe(true);
      const schedFlow = surfaces.find((s) => s.surface_id === "job:flow:Nightly_Lead_Retention");
      expect(schedFlow?.details?.every).toBe("Daily");
      expect(schedFlow?.details?.reads).toEqual(["Lead"]);
      expect(schedFlow?.details?.writes).toEqual(["Lead"]);
      const recFlow = surfaces.find((s) => s.surface_id === "subscription:flow:On_Lead_Created");
      expect(recFlow?.details?.object).toBe("Lead");
      expect(recFlow?.details?.writes).toEqual(["Task"]);
      const mdt = surfaces.find((s) => s.surface_id === "table:mdt:CC_Document_Retention_Rule");
      expect(mdt?.details?.record_count).toBe(2);
      expect((mdt?.details?.config_values as Record<string, string[]>)?.Retention_Period__c).toEqual(["180", "90"]);

      // 4. Terraform
      expect(ids.has("table:leads-container")).toBe(true);
      expect(ids.has("topic:lead-events-topic")).toBe(true);
      const tfJob = surfaces.find((s) => s.surface_id === "job:nightly-cleanup");
      expect(tfJob?.details?.cron).toBe("cron(0 3 * * ? *)");

      // 5. Config-resolved schedules
      const springJob = surfaces.find((s) => s.symbol === "runRetention" && s.kind === "job");
      expect(springJob?.details?.cron).toBe("0 0 2 * * *");
      expect(springJob?.details?.cron_placeholder).toBe("${jobs.retention.cron}");
      const azJob = surfaces.find((s) => s.kind === "job" && s.file.endsWith("CleanupFn.cs"));
      expect(azJob?.details?.cron).toBe("0 0 4 * * *");
      expect(azJob?.details?.every_placeholder).toBe("%CleanupCron%");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts OpenFeign @RequestLine, SQL DDL CREATE TABLE, Ocelot gateway routes, and Avro .avsc schemas", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-gaps-extra-"));
    try {
      const write = (rel: string, content: string) => {
        const full = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
      };

      // OpenFeign @RequestLine
      write("java-client/pom.xml", `<project><artifactId>finance-adapter</artifactId></project>`);
      write(
        "java-client/src/main/java/com/acme/QuotesApi.java",
        [
          `import feign.RequestLine;`,
          `public interface QuotesApi {`,
          `  @RequestLine("POST /v1/quotes?market={market}")`,
          `  String getQuotes();`,
          `}`,
        ].join("\n"),
      );

      // SQL DDL migrations (ignoring temp table)
      write(
        "db/migrations/V1__init.sql",
        [
          `-- Lead retention tables`,
          `CREATE TABLE IF NOT EXISTS public.lead_records (id uuid primary key);`,
          `CREATE TABLE [dbo].[audit_events] (id int);`,
          `CREATE TEMPORARY TABLE scratch_tmp (id int);`,
        ].join("\n"),
      );

      // Ocelot API Gateway (with UTF-8 BOM)
      write(
        "gateway/ocelot.json",
        `\uFEFF` +
          JSON.stringify({
            Routes: [
              {
                UpstreamPathTemplate: "/public/prices/{everything}",
                UpstreamHttpMethod: ["GET", "POST"],
                DownstreamPathTemplate: "/api/v1/prices/{everything}",
                DownstreamScheme: "https",
                DownstreamHostAndPorts: [{ Host: "gpe-price.internal", Port: 443 }],
              },
            ],
          }),
      );

      // Avro schema
      write(
        "events/CustomerMessages.avsc",
        JSON.stringify({
          type: "record",
          name: "CustomerAssigned",
          namespace: "com.acme.disco.events",
          doc: "Customer assigned to discount plan",
          fields: [
            { name: "Id", type: "string" },
            { name: "Market", type: "string" },
          ],
        }),
      );

      const res = await scanRepository(tmp);
      const surfaces = res.inventory.surfaces;
      const ids = new Set(surfaces.map((s) => s.surface_id));

      // OpenFeign @RequestLine
      expect(
        surfaces.some(
          (s) =>
            s.extractor === "java-feign" &&
            s.details?.client_kind === "openfeign-requestline" &&
            s.details?.method === "POST" &&
            s.details?.path === "/v1/quotes",
        ),
      ).toBe(true);

      // SQL DDL
      expect(ids.has("table:lead_records")).toBe(true);
      expect(ids.has("table:audit_events")).toBe(true);
      expect(ids.has("table:scratch_tmp")).toBe(false);

      // Ocelot
      expect(ids.has("route:GET:/public/prices/{everything}")).toBe(true);
      expect(ids.has("route:POST:/public/prices/{everything}")).toBe(true);
      expect(ids.has("outbound:GET:gpe-price.internal:443/api/v1/prices/{everything}")).toBe(true);

      // Avro
      const avro = surfaces.find((s) => s.surface_id === "topic:avro:com.acme.disco.events.CustomerAssigned");
      expect(avro).toBeDefined();
      expect(avro?.details?.fields).toEqual(["Id", "Market"]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts C# custom Kafka consumers, GraphQLHttpClient calls, client OpenAPI specs via NSwag/csproj, and .code-workspace members", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-dotnet-ws-"));
    try {
      // 1. Custom Kafka consumers (generic MessageConsumerBase + non-generic DynamicMessageConsumerBase)
      fs.mkdirSync(path.join(tmp, "MessageListener"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "MessageListener/MessageListener.csproj"),
        `<Project Sdk="Microsoft.NET.Sdk"></Project>`,
      );
      fs.writeFileSync(
        path.join(tmp, "MessageListener/CarConfigConsumer.cs"),
        `public class CarConfigConsumer : MessageConsumerBase<string, CarConfigMessage> {}\n`,
      );
      fs.writeFileSync(
        path.join(tmp, "MessageListener/CommercialItemConsumer.cs"),
        `public class CommercialItemConsumer : DynamicMessageConsumerBase {}\n`,
      );

      // 2. C# GraphQLHttpClient vs unrelated SendQueryAsync
      fs.mkdirSync(path.join(tmp, "Service"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "Service/Service.csproj"), `<Project Sdk="Microsoft.NET.Sdk"></Project>`);
      fs.writeFileSync(
        path.join(tmp, "Service/FederatedGraphService.cs"),
        [
          `using GraphQL.Client.Http;`,
          `public class FederatedGraphService {`,
          `  private readonly GraphQLHttpClient _client;`,
          `  public Task Run() => _client.SendQueryAsync<FederatedGraphResponse>(req);`,
          `}`,
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "Service/UnrelatedRepo.cs"),
        `public class UnrelatedRepo { public Task Run() => _db.SendQueryAsync<Row>(sql); }\n`,
      );

      // 3. Non-Web library with NSwag.ApiDescription.Client -> OpenAPI spec must be outbound client spec, NOT inbound route
      fs.mkdirSync(path.join(tmp, "ManageAndSegment"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "ManageAndSegment/ManageAndSegment.csproj"),
        `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="NSwag.ApiDescription.Client" Version="13.0.5" /></ItemGroup></Project>`,
      );
      fs.writeFileSync(
        path.join(tmp, "ManageAndSegment/ManageAndSegmentAPI.openapi.json"),
        JSON.stringify({ openapi: "3.0.1", info: { title: "ManageAndSegment" }, paths: { "/v1/segments": { get: {} } } }),
      );

      // 4. Web SDK project with its own OpenAPI spec -> must REMAIN an inbound route
      fs.mkdirSync(path.join(tmp, "Api"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, "Api/Api.csproj"),
        `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`,
      );
      fs.writeFileSync(
        path.join(tmp, "Api/openapi.json"),
        JSON.stringify({ openapi: "3.0.1", info: { title: "Own API" }, paths: { "/v1/prices": { get: {} } } }),
      );

      // 5. .code-workspace JSONC with comments, trailing commas, self ".", sibling repo, and nested subpath
      fs.writeFileSync(
        path.join(tmp, "price-core.code-workspace"),
        [
          `{`,
          `  // workspace members`,
          `  "folders": [`,
          `    { "name": "self", "path": "." },`,
          `    { "name": "price-data-management", "path": "../price-data-management" },`,
          `    { "name": "nested-sub", "path": "../other-repo/sub" },`,
          `  ],`,
          `  "settings": { "url": "https://example.com//keep-slashes" },`,
          `}`,
        ].join("\n"),
      );

      const res = await scanRepository(tmp);
      const surfaces = res.inventory.surfaces;

      // Custom Kafka consumers: both detected, channel NOT fabricated
      const carConsumer = surfaces.find((s) => s.surface_id === "subscription:consumer:CarConfigConsumer");
      const dynConsumer = surfaces.find((s) => s.surface_id === "subscription:consumer:CommercialItemConsumer");
      expect(carConsumer?.extractor).toBe("csharp-kafka-consumer");
      expect(carConsumer?.details?.message_type).toBe("CarConfigMessage");
      expect(carConsumer?.details?.channel).toBeUndefined();
      expect(carConsumer?.details?.dynamic).toBe(true);
      expect(dynConsumer?.extractor).toBe("csharp-kafka-consumer");
      expect(dynConsumer?.details?.base_class).toBe("DynamicMessageConsumerBase");

      // C# GraphQLHttpClient detected, unrelated SendQueryAsync ignored
      const gql = surfaces.find((s) => s.extractor === "csharp-graphql-client");
      expect(gql?.surface_id).toBe("outbound:GRAPHQL:query:FederatedGraphResponse");
      expect(gql?.details?.dynamic).toBe(true);
      expect(surfaces.some((s) => s.file.endsWith("UnrelatedRepo.cs"))).toBe(false);

      // OpenAPI classification: ManageAndSegment is outbound client spec, Api is inbound route
      expect(surfaces.some((s) => s.kind === "route" && s.details?.path === "/v1/segments")).toBe(false);
      expect(
        surfaces.some(
          (s) => s.kind === "outbound_call" && s.details?.client_kind === "openapi-client-spec" && s.details?.path === "/v1/segments",
        ),
      ).toBe(true);
      expect(surfaces.some((s) => s.kind === "route" && s.details?.path === "/v1/prices")).toBe(true);

      // .code-workspace members extracted safely
      expect(res.repository.workspace_members).toEqual([
        { name: "price-data-management", path: "../price-data-management", repo_name: "price-data-management", source: "price-core.code-workspace" },
        { name: "nested-sub", path: "../other-repo/sub", source: "price-core.code-workspace" },
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts multiline Azure Functions triggers/outputs with %Config:Key% resolution, nested CosmosDB stores, and csproj declared_dependencies", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-azfn-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "DataServices.Contract.Function.csproj"),
        [
          `<Project Sdk="Microsoft.NET.Sdk">`,
          `  <ItemGroup>`,
          `    <PackageReference Include="Microsoft.Azure.Functions.Worker" Version="1.21.0" />`,
          `    <PackageReference Include="DataServices.Azure.Blob" Version="2.0.0" />`,
          `    <PackageReference Include="DataServices.Azure.CosmosDB" Version="2.1.0" />`,
          `  </ItemGroup>`,
          `</Project>`,
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tmp, "appsettings.Production.json"),
        JSON.stringify(
          {
            ServiceBus: {
              ContractEventsTopic: "sbt-contract-events-prod",
              OutboundQueue: "sbq-contract-outbound",
            },
            Cosmos: {
              Contract: {
                AccountEndpoint: "https://emea-vista-logic-cosmosdb.documents.azure.com:443/",
                DatabaseId: "ContractDb",
                ContainerId: "Contracts",
              },
            },
          },
          null,
          2,
        ),
      );
      fs.writeFileSync(
        path.join(tmp, "ContractFunction.cs"),
        [
          `using Microsoft.Azure.Functions.Worker;`,
          `public class ContractFunction {`,
          `  [Function("ProcessContract")]`,
          `  [ServiceBusOutput(`,
          `    "%ServiceBus:OutboundQueue%",`,
          `    Connection = "ServiceBusConnection")]`,
          `  public string Run(`,
          `    [ServiceBusTrigger(`,
          `      "%ServiceBus:ContractEventsTopic%",`,
          `      "contract-sub",`,
          `      Connection = "ServiceBusConnection")] string body) {`,
          `    return body;`,
          `  }`,
          `}`,
        ].join("\n"),
      );

      const res = await scanRepository(tmp);
      const surfaces = res.inventory.surfaces;

      // Multiline ServiceBusTrigger with %ServiceBus:ContractEventsTopic% resolved
      const sub = surfaces.find((s) => s.kind === "subscription" && s.surface_id.includes("sbt-contract-events-prod"));
      expect(sub).toBeDefined();

      // Multiline ServiceBusOutput with %ServiceBus:OutboundQueue% resolved
      const pub = surfaces.find((s) => s.kind === "topic" && s.surface_id.includes("sbq-contract-outbound"));
      expect(pub).toBeDefined();

      // Nested CosmosDB container + database + account_host extracted
      const cosmosTable = surfaces.find(
        (s) => s.kind === "table" && s.extractor === "dotnet-appsettings-store" && s.details?.container === "Contracts",
      );
      expect(cosmosTable).toBeDefined();
      expect(cosmosTable?.details?.database).toBe("ContractDb");
      expect(cosmosTable?.details?.account_host).toBe("emea-vista-logic-cosmosdb.documents.azure.com");

      // declared_dependencies captures internal NuGet packages (filtering Microsoft.*)
      const pkg = res.repository.package_roots[0];
      expect(pkg?.declared_dependencies).toContain("DataServices.Azure.Blob");
      expect(pkg?.declared_dependencies).toContain("DataServices.Azure.CosmosDB");
      expect(pkg?.declared_dependencies).not.toContain("Microsoft.Azure.Functions.Worker");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("extracts project artifactId past Maven <parent>, multiline/pathless @RequestLine, and suppresses multi-module sibling no_observed_outbound_api", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gw-maven-feign-"));
    try {
      fs.mkdirSync(path.join(tmp, "bnpp-adapter/src/main/java/com/acme/bnpp"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "starter-api/src/main/java/com/acme/starter"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "starter-api/src/main/resources"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "starter-api-client/src/main/java/com/acme/client"), { recursive: true });

      fs.writeFileSync(
        path.join(tmp, "pom.xml"),
        [
          `<project>`,
          `  <parent>`,
          `    <groupId>org.springframework.boot</groupId>`,
          `    <artifactId>spring-boot-starter-parent</artifactId>`,
          `    <version>3.3.0</version>`,
          `  </parent>`,
          `  <!-- <artifactId>commented-out</artifactId> -->`,
          `  <groupId>com.acme</groupId>`,
          `  <artifactId>bnpp-client-parent</artifactId>`,
          `  <dependencyManagement>`,
          `    <dependencies>`,
          `      <dependency>`,
          `        <groupId>com.acme</groupId>`,
          `        <artifactId>unused-bom-dep</artifactId>`,
          `      </dependency>`,
          `    </dependencies>`,
          `  </dependencyManagement>`,
          `</project>`,
        ].join("\n"),
      );

      fs.writeFileSync(
        path.join(tmp, "bnpp-adapter/pom.xml"),
        [
          `<project>`,
          `  <parent>`,
          `    <groupId>com.acme</groupId>`,
          `    <artifactId>bnpp-client-parent</artifactId>`,
          `  </parent>`,
          `  <artifactId>bnpp-adapter</artifactId>`,
          `  <dependencies>`,
          `    <dependency>`,
          `      <artifactId>feign-core</artifactId>`,
          `      <groupId>io.github.openfeign</groupId>`,
          `    </dependency>`,
          `  </dependencies>`,
          `</project>`,
        ].join("\n"),
      );

      fs.writeFileSync(
        path.join(tmp, "bnpp-adapter/src/main/java/com/acme/bnpp/ProductApi.java"),
        [
          `import feign.RequestLine;`,
          `public interface ProductApi {`,
          `  String BASE_PATH = "v2/products";`,
          `  @RequestLine(`,
          `      "POST /v2/{country}/financial-products/search")`,
          `  String searchProducts();`,
          `  @RequestLine(value = "GET " + BASE_PATH + "/{id}")`,
          `  String getProduct();`,
          `  @RequestLine("POST")`,
          `  String fetchToken();`,
          `}`,
        ].join("\n"),
      );

      fs.writeFileSync(
        path.join(tmp, "starter-api/pom.xml"),
        [
          `<project>`,
          `  <parent>`,
          `    <groupId>com.acme</groupId>`,
          `    <artifactId>bnpp-client-parent</artifactId>`,
          `  </parent>`,
          `  <artifactId>starter-api</artifactId>`,
          `  <dependencies>`,
          `    <dependency>`,
          `      <groupId>org.springframework.boot</groupId>`,
          `      <artifactId>spring-boot-starter-web</artifactId>`,
          `    </dependency>`,
          `    <dependency>`,
          `      <groupId>com.acme</groupId>`,
          `      <!-- comment inside dependency -->`,
          `      <artifactId>bnpp-adapter</artifactId>`,
          `    </dependency>`,
          `  </dependencies>`,
          `</project>`,
        ].join("\n"),
      );

      fs.writeFileSync(
        path.join(tmp, "starter-api/src/main/java/com/acme/starter/StarterController.java"),
        [
          `import org.springframework.web.bind.annotation.PostMapping;`,
          `public class StarterController {`,
          `  @PostMapping("/v1/bnpp/products")`,
          `  public String products() { return "ok"; }`,
          `}`,
        ].join("\n"),
      );

      fs.writeFileSync(
        path.join(tmp, "starter-api/src/main/resources/application.yml"),
        `bnpp:\n  base-url: https://apis.staging.bnpparibas-pf.com/gl\n`,
      );

      // Published self-client SDK submodule (not depended on by starter-api)
      fs.writeFileSync(
        path.join(tmp, "starter-api-client/pom.xml"),
        `<project><parent><groupId>com.acme</groupId><artifactId>bnpp-client-parent</artifactId></parent><artifactId>starter-api-client</artifactId></project>`,
      );
      fs.writeFileSync(
        path.join(tmp, "starter-api-client/src/main/java/com/acme/client/StarterClientApi.java"),
        `import feign.RequestLine;\npublic interface StarterClientApi {\n  @RequestLine("POST /v1/bnpp/products")\n  String callSelf();\n}\n`,
      );

      const res = await scanRepository(tmp);
      const pkgNames = new Map(res.repository.package_roots.map((p) => [p.path, p.name]));
      expect(pkgNames.get(".")).toBe("bnpp-client-parent");
      expect(pkgNames.get("bnpp-adapter")).toBe("bnpp-adapter");
      expect(pkgNames.get("starter-api")).toBe("starter-api");

      const rootPkg = res.repository.package_roots.find((p) => p.path === ".");
      expect(rootPkg?.declared_dependencies ?? []).not.toContain("unused-bom-dep");

      const adapterPkg = res.repository.package_roots.find((p) => p.path === "bnpp-adapter");
      expect(adapterPkg?.declared_dependencies).toContain("feign-core");

      const starterPkg = res.repository.package_roots.find((p) => p.path === "starter-api");
      expect(starterPkg?.declared_dependencies).toContain("bnpp-adapter");

      const feignCalls = res.inventory.surfaces.filter(
        (s) => s.kind === "outbound_call" && s.extractor === "java-feign",
      );
      expect(feignCalls.some((s) => s.details?.method === "POST" && s.details?.path === "/v2/{country}/financial-products/search")).toBe(true);
      expect(feignCalls.some((s) => s.details?.method === "GET" && s.details?.path === "/v2/products/{id}")).toBe(true);
      expect(feignCalls.some((s) => s.details?.method === "POST" && s.details?.dynamic === true)).toBe(true);
      // Published self-client SDK submodule is not treated as an outbound call made by this repo
      expect(feignCalls.some((s) => s.package_root === "starter-api-client")).toBe(false);

      // starter-api depends on sibling bnpp-adapter which has outbound calls, so no false-positive no_observed_outbound_api
      expect((res.repository.warnings ?? []).filter((w) => w.includes("no_observed_outbound_api"))).toHaveLength(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
