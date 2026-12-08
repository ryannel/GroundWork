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
        await ctx.Orders.Where(x => x.Price < max && x.Price > min).Include(x => x.Items).OrderByDescending(x => x.Id).ToListAsync(token);
        await ctx.Orders.Where(x => x.Active).ExecuteDeleteAsync();
        await cache.Orders.ToListAsync();
        await cache.Orders.Where(x => x.Active).ToListAsync();
        await ctx.Orders.Custom().ToListAsync();
        await ctx.SaveChangesAsync();
        Helper<int>();
      }
      private void Helper<T>() {}
    }`,
  });
  const result = await scanRepository(dir);
  const logic = Object.values(result.callGraph.logic_by_symbol).flat();
  expect(logic.filter(n => n.surface_id === "table:order_rows")).toMatchObject([
    { target: "ctx.Orders.ToListAsync", kind: "db_read" },
    { target: "ctx.Orders.Where(x => x.Price < max && x.Price > min).Include(x => x.Items).OrderByDescending(x => x.Id).ToListAsync(token)", kind: "db_read" },
    { target: "ctx.Orders.Where(x => x.Active).ExecuteDeleteAsync()", kind: "db_write" },
  ]);
  expect(logic).toEqual(expect.arrayContaining([
    expect.objectContaining({ target: "cache.Orders.Where(x => x.Active).ToListAsync()", kind: "db_read" }),
    expect.objectContaining({ target: "ctx.Orders.Custom().ToListAsync", kind: "db_read" }),
  ]));
  expect(logic.find(n => n.target === "cache.Orders.Where(x => x.Active).ToListAsync()")?.surface_id).toBeUndefined();
  expect(logic.find(n => n.target === "ctx.Orders.Custom().ToListAsync")?.surface_id).toBeUndefined();
  expect(result.callGraph.edges).toEqual(expect.arrayContaining([
    expect.objectContaining({ to_name: "Helper", to_symbol: "Reader.cs::Reader.Helper" }),
  ]));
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

it("normalizes modern C# 12, Rust 2024, Go 1.24, and Python 3.14 syntax without partial_ast_coverage", async () => {
  const dir = repo({
    "svc-cs/Shop.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"/>',
    "svc-cs/Service.cs": [
      "public sealed class BasketService(IBasketRepo repo) : BaseService(repo) {",
      "  public string[] Empty() => [];",
      "  public string[] Tags() => [\"a\", \"b\"];",
      "}",
      "public record CancelOrderCommand(int OrderNumber) : IRequest<bool>;",
    ].join("\n"),
    "svc-rs/Cargo.toml": '[package]\nname = "engine"\nversion = "0.1.0"\nedition = "2024"\n',
    "svc-rs/src/lib.rs": [
      '#![expect(',
      '    unsafe_code,',
      '    reason = "ffi exports"',
      ')]',
      'unsafe extern "C" { fn ext_fn(); }',
      'pub fn iter_items(xs: &[u8]) -> impl Iterator<Item = &u8> + use<\'_> { xs.iter() }',
      'pub fn run() {',
      '  let f = async || { 42 };',
      '  let x = 1u32;',
      '  let _p = &raw const x;',
      '  let _c = c"MTLFXTemporalScalerDescriptor";',
      '  let _ = f;',
      '}',
      '#[expect(',
      '    unsafe_code,',
      '    reason = "outer lint attr"',
      ')]',
      'pub fn outer_expect() {}',
    ].join("\n"),
    "svc-go/go.mod": "module example.com/pipeline\n\ngo 1.24\n",
    "svc-go/pipeline.go": [
      "package pipeline",
      "type Receiver[T any] = chan T",
      "func Run() {}",
    ].join("\n"),
    "svc-py/pyproject.toml": '[project]\nname = "ml"\nversion = "0.1.0"\n',
    "svc-py/service.py": [
      "def parse(raw: str) -> str:",
      "    try:",
      '        return t"value={raw}"',
      "    except TypeError, ValueError, KeyError:",
      '        return ""',
    ].join("\n"),
  });

  const result = await scanRepository(dir);
  const partialIssues = (result.repository.diagnostics?.issues ?? []).filter(i => i.code === "partial_ast_coverage");
  expect(partialIssues).toEqual([]);
});

it("extracts Hono, tRPC, ts-rest, Next.js destructured routes and filters non-HTTP .fetch() false positives", async () => {
  const dir = repo({
    "package.json": JSON.stringify({ name: "web", dependencies: { hono: "4", next: "15", "@trpc/server": "11", "@ts-rest/core": "3" } }),
    "src/hono.ts": [
      'import { Hono } from "hono";',
      'const app = new Hono().basePath("/api");',
      'app.get("/health", (c) => c.text("ok"));',
      'app.post("/files/upload", uploadHandler);',
      'app.route("/auth", authRouter);',
      'export function dispatch(c: any) { return app.fetch(c.req.raw); }',
    ].join("\n"),
    "src/trpc.ts": [
      'export const createDocument = authenticatedProcedure',
      '  .meta({ openapi: { method: "POST", path: "/v2/documents" } })',
      '  .mutation(async () => ({ ok: true }));',
      'export const getDocument = publicProcedure.query(async () => ({ id: 1 }));',
    ].join("\n"),
    "src/contract.ts": [
      'import { initContract } from "@ts-rest/core";',
      'const c = initContract();',
      'export const contract = c.router({',
      '  listDocs: { method: "GET", path: "/api/v1/documents" },',
      '});',
    ].join("\n"),
    "src/app/api/search/route.ts": 'export const { GET, POST } = createFromSource(source);\n',
    "src/client.ts": [
      'export async function load(utils: any, base: string) {',
      '  await utils.admin.organisation.find.fetch();',
      '  await fetch(formatPath("/api/locale"));',
      '  await fetch(new URL("/resolve", base), { method: "POST" });',
      '  await fetch(`${getBaseUrl()}/share/${slug}/opengraph`);',
      '}',
    ].join("\n"),
  });

  const result = await scanRepository(dir);
  const routes = result.inventory.surfaces.filter(s => s.kind === "route");
  expect(routes.map(r => `${r.extractor}:${r.details?.method}:${r.details?.path}`)).toEqual(expect.arrayContaining([
    "hono:GET:/api/health",
    "hono:POST:/api/files/upload",
    "hono:ANY:/api/auth",
    "trpc-openapi:POST:/v2/documents",
    "trpc-server:POST:/trpc/createDocument",
    "trpc-server:GET:/trpc/getDocument",
    "ts-rest:GET:/api/v1/documents",
    "nextjs-app-router:GET:/api/search",
    "nextjs-app-router:POST:/api/search",
  ]));

  const fetches = result.inventory.surfaces.filter(s => s.extractor === "ts-fetch");
  expect(fetches).toHaveLength(3);
  expect(fetches.every(f => !f.details?.dynamic)).toBe(true);
  expect(fetches.map(f => `${f.details?.method}:${f.details?.path}`).sort()).toEqual([
    "GET:/api/locale",
    "GET:/share/{slug}/opengraph",
    "POST:/resolve",
  ]);
});

it("extracts gRPC server implementations and clients across Go, Node, Java, and C#", async () => {
  const dir = repo({
    "go-svc/go.mod": "module example.com/checkout\n\ngo 1.24\n",
    "go-svc/main.go": [
      "package main",
      "func main() {",
      "  pb.RegisterCheckoutServiceServer(grpcServer, srv)",
      "  cartClient := pb.NewCartServiceClient(conn)",
      "  cartClient.GetCart(ctx, req)",
      "}",
      "func (s *checkout) PlaceOrder(ctx context.Context, req *pb.PlaceOrderRequest) (*pb.PlaceOrderResponse, error) {",
      "  return nil, nil",
      "}",
    ].join("\n"),
    "node-svc/package.json": JSON.stringify({ name: "payment", dependencies: { "@grpc/grpc-js": "1" } }),
    "node-svc/index.js": [
      'const grpc = require("@grpc/grpc-js");',
      'server.addService(otelDemo.PaymentService.service, { charge });',
      'const client = new AdServiceClient(AD_ADDR, creds);',
    ].join("\n"),
    "java-svc/pom.xml": "<project><artifactId>ad</artifactId></project>",
    "java-svc/src/main/java/AdService.java": [
      "@ImportGrpcClients(target = \"catalog\", types = ProductCatalogServiceBlockingStub.class)",
      "class AdServiceImpl extends AdServiceGrpc.AdServiceImplBase {",
      "  public void getAds(AdRequest req, StreamObserver<AdResponse> responseObserver) {}",
      "}",
    ].join("\n"),
    "cs-svc/Basket.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"/>',
    "cs-svc/Program.cs": [
      "app.MapGrpcService<BasketService>();",
      'builder.Services.AddGrpcClient<Basket.BasketClient>(o => o.Address = new("http://basket-api"));',
    ].join("\n"),
    "cs-svc/BasketService.cs": [
      "public class BasketService : Basket.BasketBase {",
      "  public override Task<CustomerBasket> GetBasket(GetBasketRequest req, ServerCallContext context) => null!;",
      "}",
      "public class Caller(Basket.BasketClient basketClient) {",
      "  public Task Run() => basketClient.UpdateBasketAsync(new());",
      "}",
    ].join("\n"),
  });

  const result = await scanRepository(dir);
  const grpcRoutes = result.inventory.surfaces.filter(s => s.kind === "route" && s.details?.method === "gRPC");
  expect(grpcRoutes.map(r => `${r.extractor}:${r.details?.path}`)).toEqual(expect.arrayContaining([
    "go-grpc-server:/CheckoutService",
    "go-grpc-server:/CheckoutService/PlaceOrder",
    "ts-grpc-server:/PaymentService/charge",
    "java-grpc-server:/AdService/getAds",
    "csharp-grpc-server:/BasketService",
    "csharp-grpc-server:/Basket/GetBasket",
  ]));

  const grpcCalls = result.inventory.surfaces.filter(s => s.kind === "outbound_call" && s.details?.method === "gRPC");
  expect(grpcCalls.map(c => `${c.extractor}:${c.details?.path}`)).toEqual(expect.arrayContaining([
    "go-grpc-client:/CartService",
    "go-grpc-client:/CartService/GetCart",
    "ts-grpc-client:/AdService",
    "java-grpc-client:/ProductCatalogService",
    "csharp-grpc-client:/Basket",
    "csharp-grpc-client:/Basket/UpdateBasket",
  ]));
});

it("extracts C# generic HttpClient, RabbitMQ/Kafka, MapForwarder/Health, EF Table reconciliation, Python self._httpx & Rust awc", async () => {
  const dir = repo({
    "cs-app/Shop.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"/>',
    "cs-app/Program.cs": [
      'app.MapForwarder("/product-images/{id}", "https+http://catalog-api", "/api/catalog/items/{id}/pic");',
      'app.MapHealthChecks("/health");',
      'builder.AddSubscription<OrderStartedIntegrationEvent, OrderStartedHandler>();',
    ].join("\n"),
    "cs-app/CatalogClient.cs": [
      "public class CatalogClient(HttpClient httpClient) {",
      '  private readonly string remoteServiceBaseUrl = "api/catalog/";',
      '  public Task<Item?> GetItem(int id) => httpClient.GetFromJsonAsync<Item>($"{remoteServiceBaseUrl}items/{id}");',
      '  public Task Create(Item item) => httpClient.PostAsJsonAsync<Item>("/api/catalog/items", item);',
      "}",
    ].join("\n"),
    "cs-app/Entities.cs": [
      '[Table("order")]',
      "public class OrderEntity { public int Id { get; set; } }",
      "public class AccountingContext : DbContext {",
      "  public DbSet<OrderEntity> Orders { get; set; }",
      "}",
    ].join("\n"),
    "cs-app/Consumer.cs": [
      "using Confluent.Kafka;",
      "public class Consumer {",
      '  private static readonly string TopicName = Environment.GetEnvironmentVariable("KAFKA_TOPIC") ?? "orders";',
      "  public void Run(IConsumer<string, byte[]> c) { c.Subscribe(TopicName); }",
      "}",
    ].join("\n"),
    "go-kafka/go.mod": "module example.com/checkout\n\ngo 1.24\n",
    "go-kafka/producer.go": [
      "package main",
      'const Topic = "orders"',
      "func send() {",
      "  msg := sarama.ProducerMessage{",
      "    Topic: Topic,",
      "  }",
      "  _ = msg",
      "}",
    ].join("\n"),
    "kt-kafka/build.gradle.kts": 'dependencies { implementation("org.apache.kafka:kafka-clients:3.7.0") }\n',
    "kt-kafka/src/main/kotlin/Main.kt": [
      "fun main() {",
      '  val topic = System.getenv("KAFKA_TOPIC") ?: "orders"',
      "  consumer.subscribe(listOf(topic))",
      "}",
    ].join("\n"),
    "py-ml/pyproject.toml": '[project]\nname = "ml"\nversion = "0.1.0"\n',
    "py-ml/api.py": [
      "@router.post(",
      '    "/transcriptions/start",',
      "    response_model=StartResponse,",
      "    status_code=201,",
      "    summary='Start transcription',",
      "    tags=['streaming'],",
      ")",
      "async def start_transcription():",
      '    url = f"{self._base_url}/transcriptions/{tid}/segments"',
      "    await self._httpx.post(url, json={})",
    ].join("\n"),
    "rs-ship/Cargo.toml": '[package]\nname = "shipping"\nversion = "0.1.0"\n',
    "rs-ship/src/quote.rs": [
      "use awc::Client;",
      "pub async fn fetch_quote() {",
      '  let quote_addr = format!("{}{}", "http://quote:8090", "/getquote");',
      "  let client = Client::new();",
      "  let _ = client.post(&quote_addr).send().await;",
      "}",
    ].join("\n"),
  });

  const result = await scanRepository(dir);
  const s = result.inventory.surfaces;

  // C# generic HttpClient calls resolved with paths
  const csHttp = s.filter(x => x.extractor === "csharp-httpclient");
  expect(csHttp.map(x => `${x.details?.method}:${x.details?.path}`)).toEqual([
    "GET:/api/catalog/items/{id}",
    "POST:/api/catalog/items",
  ]);

  // C# MapForwarder & MapHealthChecks
  expect(s.some(x => x.extractor === "yarp-forwarder" && x.kind === "route" && x.details?.path === "/product-images/{id}")).toBe(true);
  expect(s.some(x => x.extractor === "yarp-forwarder" && x.kind === "outbound_call" && x.details?.path === "/api/catalog/items/{id}/pic")).toBe(true);
  expect(s.some(x => x.extractor === "aspnetcore-health" && x.details?.path === "/health")).toBe(true);

  // EF Core [Table("order")] reconciles away duplicate DbSet<OrderEntity> Orders
  const csTables = s.filter(x => x.package_root === "cs-app" && x.kind === "table");
  expect(csTables.map(t => t.details?.table)).toEqual(["order"]);

  // RabbitMQ AddSubscription + Confluent.Kafka + Go Sarama + Kotlin kafka-clients
  expect(s.some(x => x.extractor === "rabbitmq-eventbus" && x.kind === "subscription" && x.details?.channel === "OrderStartedIntegrationEvent")).toBe(true);
  expect(s.some(x => x.extractor === "confluent-kafka" && x.kind === "subscription" && x.details?.channel === "orders")).toBe(true);
  expect(s.some(x => x.extractor === "go-sarama" && x.kind === "topic" && x.details?.channel === "orders")).toBe(true);
  expect(s.some(x => x.extractor === "kafka-clients" && x.kind === "subscription" && x.details?.channel === "orders")).toBe(true);

  // Python multiline FastAPI symbol + self._httpx.* with resolved local f-string URL
  const pyRoute = s.find(x => x.extractor === "fastapi" && x.details?.path === "/transcriptions/start");
  expect(pyRoute?.symbol).toBe("start_transcription");
  const pyHttp = s.find(x => x.extractor === "python-http-client");
  expect(pyHttp?.details).toMatchObject({ method: "POST", path: "/transcriptions/{tid}/segments" });

  // Rust awc::Client (not mislabeled reqwest) with resolved /getquote path
  const rsHttp = s.find(x => x.extractor === "rust-awc");
  expect(rsHttp?.details).toMatchObject({ method: "POST", path: "/getquote" });
});

it("extracts Python FastMCP tools and Gradio inbound UI/routes", async () => {
  const dir = repo({
    "mcp/requirements.txt": "fastmcp>=2.0\n",
    "mcp/server.py": [
      "from fastmcp import FastMCP",
      'mcp = FastMCP("shop")',
      "@mcp.tool",
      "def list_products(): return []",
      "class Server:",
      "  def register(self):",
      '    self.mcp.tool("add_to_cart")(tools.add_to_cart)',
    ].join("\n"),
    "chatbot/requirements.txt": "gradio>=5.0\n",
    "chatbot/ui.py": [
      "import gradio as gr",
      'with gr.Blocks(title="Shop Assistant") as demo:',
      "  pass",
    ].join("\n"),
  });

  const result = await scanRepository(dir);
  const s = result.inventory.surfaces;
  expect(s.filter(x => x.extractor === "fastmcp").map(x => `${x.details?.path}:${x.symbol}`)).toEqual(expect.arrayContaining([
    "/mcp/tools/list_products:list_products",
    "/mcp/tools/add_to_cart:add_to_cart",
  ]));
  expect(s.some(x => x.extractor === "gradio" && x.kind === "route" && x.details?.path === "/")).toBe(true);
  expect(s.some(x => x.extractor === "gradio" && x.kind === "screen" && x.details?.route === "/")).toBe(true);
});

it("avoids ts-grpc-client and go-grpc false positives on QueryClient, generated *.pb.go stubs, and non-gRPC Go helpers", async () => {
  const dir = repo({
    "packages/trpc/package.json": JSON.stringify({ name: "@app/trpc", dependencies: { "@tanstack/react-query": "5" } }),
    "packages/trpc/react/index.tsx": [
      'import { QueryClient } from "@tanstack/react-query";',
      "export function makeClients() {",
      "  const q = new QueryClient();",
      "  const h = new HttpClient();",
      "  const p = new PrismaClient();",
      "  return { q, h, p };",
      "}",
    ].join("\n"),
    "go-app/go.mod": "module example.com/app\n\ngo 1.24\n",
    "go-app/genproto/demo_grpc.pb.go": [
      "package genproto",
      'import "google.golang.org/grpc"',
      "func NewCartServiceClient(cc grpc.ClientConnInterface) CartServiceClient { return &cartServiceClient{cc} }",
      "func RegisterCartServiceServer(s grpc.ServiceRegistrar, srv CartServiceServer) {}",
    ].join("\n"),
    "go-app/genproto/demo.pb.go": [
      "package genproto",
      'import "google.golang.org/grpc"',
      "func helper() { _ = NewLegacyServiceClient(nil) }",
    ].join("\n"),
    "go-app/internal/flags.go": [
      "package internal",
      "func initFlags() {",
      "  client := featureflags.NewDefaultClient()",
      "  client.BooleanValue(ctx, \"flag\")",
      "}",
    ].join("\n"),
    "go-app/pkg/commands/check_command.go": [
      "package commands",
      'import "context"',
      "func (c *CheckCommand) Execute(ctx context.Context, req *openfgav1.CheckRequest) (*openfgav1.CheckResponse, error) {",
      "  return nil, nil",
      "}",
    ].join("\n"),
    "go-app/pkg/storage/datastore.go": [
      "package storage",
      'import "context"',
      "func (d *Datastore) CreateStore(ctx context.Context, store *openfgav1.Store) (*openfgav1.Store, error) {",
      "  return nil, nil",
      "}",
    ].join("\n"),
    "go-app/cmd/checkout/main.go": [
      "package main",
      'import "google.golang.org/grpc"',
      "func run(conn *grpc.ClientConn) {",
      "  ff := featureflags.NewDefaultClient()",
      "  ff.BooleanValue(ctx, \"enabled\")",
      "  cart := pb.NewCartServiceClient(conn)",
      "  cart.GetCart(ctx, req)",
      "}",
    ].join("\n"),
  });

  const result = await scanRepository(dir);
  const grpcOutbounds = result.inventory.surfaces.filter((s) => s.kind === "outbound_call" && s.details?.method === "gRPC");
  const grpcRoutes = result.inventory.surfaces.filter((s) => s.kind === "route" && s.details?.method === "gRPC");

  // No TS false positives on QueryClient / HttpClient / PrismaClient even under packages/trpc/
  expect(grpcOutbounds.some((s) => s.extractor === "ts-grpc-client")).toBe(false);

  // Generated *.pb.go / *_grpc.pb.go files produce 0 gRPC client/server surfaces
  expect(grpcOutbounds.some((s) => s.file.endsWith(".pb.go"))).toBe(false);
  expect(grpcRoutes.some((s) => s.file.endsWith(".pb.go"))).toBe(false);

  // Local non-gRPC Go helpers are NOT misclassified
  expect(grpcOutbounds.some((s) => s.details?.service === "Default")).toBe(false);
  expect(grpcRoutes.some((s) => s.symbol?.includes("CheckCommand") || s.symbol?.includes("Datastore"))).toBe(false);

  // Real Go gRPC client call in cmd/checkout/main.go IS still detected
  expect(grpcOutbounds.map((s) => `${s.extractor}:${s.details?.path}`)).toEqual(
    expect.arrayContaining(["go-grpc-client:/CartService", "go-grpc-client:/CartService/GetCart"]),
  );
});

it("resolves Spring multi-doc YAML channels, Spring interface controllers, Go chi nested routes, Express factories/aliases, EF IEntityTypeConfiguration, and C# 12 AST", async () => {
  const dir = repo({
    // 1. Spring multi-doc YAML + SpEL + interface controller implemented by @RestController
    "spring-svc/pom.xml": "<project><artifactId>spring-svc</artifactId><dependencies><dependency><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>",
    "spring-svc/src/main/resources/application.yaml": [
      "spring:",
      "  application:",
      "    name: demo",
      "---",
      "spring:",
      "  config:",
      "    activate:",
      "      on-profile: prod",
      "queues:",
      "  orders: orders.inbound",
    ].join("\n"),
    "spring-svc/src/main/java/OrdersListener.java": [
      "class OrdersListener {",
      '  @JmsListener(destination = "#{\'${queues.orders}\'}")',
      "  void onOrder(String payload) {}",
      "}",
    ].join("\n"),
    "spring-svc/src/main/java/OrdersApi.java": [
      '@RequestMapping(path = "/orders")',
      "public interface OrdersApi {",
      '  @GetMapping(path = "/{id}")',
      "  String getOrder(String id);",
      "}",
    ].join("\n"),
    "spring-svc/src/main/java/OrdersApiImpl.java": [
      "@RestController",
      '@RequestMapping(path = "/v1")',
      "public class OrdersApiImpl implements OrdersApi {",
      "  public String getOrder(String id) { return id; }",
      "}",
    ].join("\n"),
    // 2. Go chi nested .Route() + struct field `router chi.Router`
    "go-chi-svc/go.mod": "module example.com/chi\n\ngo 1.24\nrequire github.com/go-chi/chi/v5 v5.0.0\n",
    "go-chi-svc/routes.go": [
      "package main",
      'import "github.com/go-chi/chi/v5"',
      "type Router struct { router chi.Router }",
      "func (r Router) AddRoutes() {",
      '  r.router.Route("/v2", func(v2 chi.Router) {',
      '    v2.Route("/policies/{id}", func(p chi.Router) {',
      '      p.Delete("/", handleDelete)',
      "    })",
      "  })",
      "}",
    ].join("\n"),
    // 3. Express router alias, array mount, factory return, and helper parameter injection
    "ts-svc/package.json": JSON.stringify({ name: "ts-svc", dependencies: { express: "4" } }),
    "ts-svc/src/feature.ts": [
      'import type { Router } from "express";',
      "export function registerFeature(router: Router) {",
      '  router.get("/items/:id", handler);',
      "}",
    ].join("\n"),
    "ts-svc/src/routes.ts": [
      'import { Router } from "express";',
      'import { registerFeature } from "./feature";',
      "export function buildRouter() {",
      "  const router = Router();",
      "  registerFeature(router);",
      "  return router;",
      "}",
    ].join("\n"),
    "ts-svc/src/app.ts": [
      'import express from "express";',
      'import { buildRouter } from "./routes";',
      "export const app = express();",
      'app.use("/api/v1", buildRouter());',
    ].join("\n"),
    // 4. EF Core IEntityTypeConfiguration<T> + C# 12 semicolon-terminated class + verbatim string
    "cs-svc/App.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"/>',
    "cs-svc/OrderConfig.cs": [
      "using Microsoft.EntityFrameworkCore;",
      "using Microsoft.EntityFrameworkCore.Metadata.Builders;",
      "public class EmptyEvent : BaseEvent;",
      "public class OrderConfig : IEntityTypeConfiguration<Order> {",
      "  public void Configure(EntityTypeBuilder<Order> builder) {",
      '    builder.ToTable("orders");',
      "    builder.HasKey(x => x.Id);",
      "    builder.Property(x => x.Status);",
      "  }",
      "}",
    ].join("\n"),
  });

  const result = await scanRepository(dir);
  const s = result.inventory.surfaces;

  const issues = result.repository.diagnostics?.issues ?? [];

  // Multi-doc YAML + SpEL resolved to orders.inbound with 0 unresolved_message_channel
  expect(s.some((x) => x.kind === "subscription" && x.details?.channel === "orders.inbound")).toBe(true);
  expect(issues.some((i) => i.code === "unresolved_message_channel")).toBe(false);

  // Spring interface controller implemented by @RestController resolved with impl prefix
  const springRoute = s.find((x) => x.extractor === "spring-web" && x.details?.path === "/v1/orders/{id}");
  expect(springRoute).toBeDefined();
  expect(springRoute?.details?.unresolved_mount).toBeUndefined();

  // Go chi nested .Route() resolved full path with no unresolved_mount
  const chiRoute = s.find((x) => x.extractor === "go-router" && x.details?.method === "DELETE");
  expect(chiRoute?.details?.path).toBe("/v2/policies/{id}/");
  expect(chiRoute?.details?.unresolved_mount).toBeUndefined();

  // Express factory + helper injection resolved full mounted path
  const expressRoute = s.find((x) => x.package_root === "ts-svc" && x.kind === "route");
  expect(expressRoute?.details?.path).toBe("/api/v1/items/:id");
  expect(expressRoute?.details?.unresolved_mount).toBeUndefined();

  // EF Core IEntityTypeConfiguration<Order> extracts table + columns under symbol Order, and C# 12 parses cleanly
  const efTable = s.find((x) => x.package_root === "cs-svc" && x.kind === "table" && x.details?.table === "orders");
  expect(efTable?.symbol).toBe("Order");
  expect(efTable?.details?.columns).toEqual(expect.arrayContaining(["id", "Status"]));
  expect(issues.some((i) => i.code === "partial_ast_coverage" && i.package_root === "cs-svc")).toBe(false);
});

it("strips UTF-8 BOM in Tree-sitter and does not misclassify C# bus/cache/service Async methods as http_call", async () => {
  const dir = repo({
    "cs-calls/App.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"/>',
    "cs-calls/Worker.cs": "\uFEFF" + [
      "using System.Net.Http;",
      "using System.Threading.Tasks;",
      "public class Worker {",
      "  private readonly IMessageBus _bus;",
      "  private readonly IRedisCache _redisCache;",
      "  private readonly IPolicyService _policyService;",
      "  private readonly HttpClient _httpClient;",
      "  public async Task HandleAsync(string id) {",
      "    await _bus.SendAsync(new object());",
      "    await _redisCache.DeleteAsync(id);",
      "    await _policyService.DeleteAsync(id);",
      '    await _httpClient.PostAsync("/api/v1/notify", null);',
      "  }",
      "}",
    ].join("\n"),
  });

  const result = await scanRepository(dir);
  const issues = result.repository.diagnostics?.issues ?? [];
  expect(issues.some((i) => i.code === "partial_ast_coverage")).toBe(false);

  const logic = Object.values(result.callGraph.logic_by_symbol).flat();
  const httpTargets = logic.filter((n) => n.kind === "http_call").map((n) => n.target);
  const pubTargets = logic.filter((n) => n.kind === "publish").map((n) => n.target);
  const dbWriteTargets = logic.filter((n) => n.kind === "db_write").map((n) => n.target);

  expect(httpTargets).toEqual(["POST /api/v1/notify"]);
  expect(pubTargets).toContain("_bus.SendAsync");
  expect(dbWriteTargets).toContain("_redisCache.DeleteAsync");
  expect(httpTargets.some((t) => t?.includes("_policyService") || t?.includes("_bus") || t?.includes("_redisCache"))).toBe(false);
});

