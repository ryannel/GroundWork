import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scanRepository } from "../src/scan-repo.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

describe("code-first GraphQL and endpoint scanning across languages", () => {
  it("extracts C# HotChocolate queries, mutations, subscriptions, mounts, GraphQL.NET, and FastEndpoints", async () => {
    const repo = makeTempDir("gw-cs-gql-");
    const out = makeTempDir("gw-cs-gql-out-");
    try {
      writeFiles(repo, {
        "Disco.csproj": `<Project Sdk="Microsoft.NET.Sdk.Web">
          <ItemGroup>
            <PackageReference Include="HotChocolate.AspNetCore" Version="15.0.0" />
            <PackageReference Include="FastEndpoints" Version="5.30.0" />
          </ItemGroup>
        </Project>`,
        "Program.cs": `
          var app = builder.Build();
          app.MapGraphQL();
          app.MapGraphQL("/public/graphql", "public");
        `,
        "Dtos/DiscountPlan.cs": `
          public record DiscountPlan(string Id, string Name);
          public record AddDiscountPlanInput(string Name, decimal Amount);
        `,
        "InternalGraph/DiscountPlanQueries.cs": `
          using HotChocolate;
          using HotChocolate.Types;

          [QueryType]
          public class DiscountPlanQueries
          {
              [GraphQLDescription("Gets a single discount plan")]
              public async Task<DiscountPlan?> GetDiscountPlan(
                  [Service] IMediator mediator,
                  string id,
                  CancellationToken cancellationToken) => null;

              [GraphQLIgnore]
              public string InternalHelper() => "";
          }
        `,
        "InternalGraph/DiscountPlanMutations.cs": `
          using HotChocolate.Types;

          [MutationType]
          public class DiscountPlanMutations
          {
              public async Task<DiscountPlan> AddDiscountPlan(
                  [Service] IMediator mediator,
                  AddDiscountPlanInput input,
                  CancellationToken ct) => new("", "");
          }
        `,
        "InternalGraph/DiscountPlanSubscriptions.cs": `
          using HotChocolate.Types;

          [SubscriptionType]
          public class DiscountPlanSubscriptions
          {
              [Subscribe]
              [Topic]
              public DiscountPlan OnDiscountPlanAdded([EventMessage] DiscountPlan plan) => plan;
          }
        `,
        "PublicGraph/PublicQueries.cs": `
          using HotChocolate.Types;

          namespace Disco.PublicGraph;

          [QueryType]
          public class PublicQueries
          {
              [GraphQLName("publicDiscountPlan")]
              public Task<DiscountPlan?> GetDiscountPlan(string id) => Task.FromResult<DiscountPlan?>(null);
          }
        `,
        "Legacy/LegacyQuery.cs": `
          public class LegacyQuery : ObjectGraphType
          {
              public LegacyQuery()
              {
                  Field<StringGraphType>("legacyHealth");
              }
          }
        `,
        "Endpoints/CreateOrderEndpoint.cs": `
          using FastEndpoints;
          public class CreateOrderEndpoint : Endpoint<OrderReq, OrderRes>
          {
              public override void Configure()
              {
                  Post("/api/orders");
              }
          }
        `,
      });

      const { inventory: inv, repository } = await scanRepository(repo, { outDir: out });
      const ids = new Set(inv.surfaces.map((s) => s.surface_id));

      // HotChocolate mounts
      expect(ids.has("route:POST:/graphql")).toBe(true);
      expect(ids.has("route:POST:/public/graphql")).toBe(true);

      // HotChocolate operations
      const q = inv.surfaces.find((s) => s.surface_id === "route:GQL_QUERY:/graphql#Query.discountPlan");
      expect(q).toBeDefined();
      expect(q?.details?.summary).toBe("Gets a single discount plan");
      expect((q?.details?.parameters as Array<{ name: string }>)?.map((p) => p.name)).toEqual(["id"]);
      expect(q?.details?.protocol).toBe("graphql");
      expect(ids.has("route:GQL_QUERY:/graphql#Query.internalHelper")).toBe(false);

      const m = inv.surfaces.find((s) => s.surface_id === "route:GQL_MUTATION:/graphql#Mutation.addDiscountPlan");
      expect(m).toBeDefined();
      expect((m?.details?.request_body as { schema_name?: string })?.schema_name).toBe("AddDiscountPlanInput");

      expect(ids.has("subscription:gql:onDiscountPlanAdded")).toBe(true);
      expect(ids.has("route:GQL_QUERY:/public/graphql#Query.publicDiscountPlan")).toBe(true);

      // GraphQL.NET + FastEndpoints
      expect(ids.has("route:GQL_QUERY:/graphql#Query.legacyHealth")).toBe(true);
      expect(ids.has("route:POST:/api/orders")).toBe(true);

      // Framework detection in csproj
      const fwNames = repository.package_roots.flatMap((p) => p.frameworks.map((f) => f.name));
      expect(fwNames).toContain("hotchocolate");
      expect(fwNames).toContain("fastendpoints");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  it("extracts GraphQL and code-first endpoints across TS, Python, Go, Rust, Java, and .graphqls while filtering client schemas", async () => {
    const repo = makeTempDir("gw-poly-gql-");
    const out = makeTempDir("gw-poly-gql-out-");
    try {
      writeFiles(repo, {
        // TS: NestJS GraphQL + Pothos + inline SDL + Fastify .route()
        "ts-app/package.json": JSON.stringify({
          name: "ts-app",
          dependencies: { "@nestjs/graphql": "^12.0.0", "@pothos/core": "^4.0.0", fastify: "^4.0.0" },
        }),
        "ts-app/src/orders.resolver.ts": `
          import { Resolver, Query, Mutation, Subscription } from "@nestjs/graphql";
          @Resolver()
          export class OrdersResolver {
            @Query(() => Order)
            async orderById(id: string) {}
            @Mutation(() => Order, { name: "placeOrder" })
            async createOrder() {}
            @Subscription(() => Order)
            orderUpdated() {}
          }
        `,
        "ts-app/src/pothos.ts": `
          import SchemaBuilder from "@pothos/core";
          builder.queryField("viewer", (t) => t.string({ resolve: () => "me" }));
          builder.mutationField("updateViewer", (t) => t.boolean({ resolve: () => true }));
        `,
        "ts-app/src/apollo.ts": `
          const typeDefs = \`
            type Query {
              catalogItems(limit: Int): [Item!]!
            }
          \`;
        `,
        "ts-app/src/fastify.ts": `
          fastify.route({ method: "GET", url: "/healthz", handler: async () => "ok" });
        `,
        // Python: Strawberry + Graphene + Ariadne + Litestar
        "py-app/pyproject.toml": `[project]\nname = "py-app"\ndependencies = ["strawberry-graphql>=0.230", "litestar>=2.0"]\n`,
        "py-app/schema.py": `
          import strawberry
          @strawberry.type
          class Query:
              @strawberry.field
              def user(self, id: str) -> str:
                  return id
          @strawberry.type
          class Mutation:
              @strawberry.mutation
              def create_user(self, name: str) -> str:
                  return name
        `,
        "py-app/routes.py": `
          from litestar import get, post
          @get("/v1/ping")
          async def ping() -> str:
              return "pong"
        `,
        // Go: graphql-go + Connect-RPC
        "go-app/go.mod": `module example.com/go-app\nrequire (\n  github.com/graphql-go/graphql v0.8.1\n  connectrpc.com/connect v1.16.0\n)\n`,
        "go-app/main.go": `
          package main
          import (
            "github.com/graphql-go/graphql"
            "connectrpc.com/connect"
          )
          var rootQuery = graphql.NewObject(graphql.ObjectConfig{
            Name: "Query",
            Fields: graphql.Fields{
              "product": &graphql.Field{ Type: graphql.String },
            },
          })
          func setup() {
            _, _ = greetv1connect.NewGreetServiceHandler(nil)
          }
        `,
        // Rust: async-graphql + Tonic
        "rust-app/Cargo.toml": `[package]\nname = "rust-app"\n[dependencies]\nasync-graphql = "7.0"\ntonic = "0.12"\n`,
        "rust-app/src/main.rs": `
          #[Object]
          impl QueryRoot {
              async fn inventory(&self, sku: String) -> String { sku }
          }
          #[tonic::async_trait]
          impl Greeter for MyGreeter {
              async fn say_hello(&self) {}
          }
        `,
        // Java: Quarkus SmallRye GraphQL + .graphqls schema
        "java-app/pom.xml": `<project><artifactId>java-app</artifactId><dependencies><dependency><groupId>io.quarkus</groupId><artifactId>quarkus-smallrye-graphql</artifactId></dependency></dependencies></project>`,
        "java-app/src/main/java/FilmResource.java": `
          @GraphQLApi
          public class FilmResource {
              @Query("allFilms")
              public List<Film> getAllFilms() { return List.of(); }
              @Mutation
              public Film createFilm(Film f) { return f; }
          }
        `,
        "java-app/src/main/resources/graphql/schema.graphqls": `
          type Query {
            filmById(id: ID!): Film
          }
        `,
        // Downloaded client schema should NOT become a server route
        "ts-app/tools/GenerateQueryRequests/RemoteApi/schema.graphql": `
          type Query {
            remoteOnlyQuery(id: ID!): String
          }
        `,
      });

      const { inventory: inv } = await scanRepository(repo, { outDir: out });
      const ids = new Set(inv.surfaces.map((s) => s.surface_id));

      // TS
      expect(ids.has("route:GQL_QUERY:/graphql#Query.orderById")).toBe(true);
      expect(ids.has("route:GQL_MUTATION:/graphql#Mutation.placeOrder")).toBe(true);
      expect(ids.has("subscription:gql:orderUpdated")).toBe(true);
      expect(ids.has("route:GQL_QUERY:/graphql#Query.viewer")).toBe(true);
      expect(ids.has("route:GQL_MUTATION:/graphql#Mutation.updateViewer")).toBe(true);
      expect(ids.has("route:GQL_QUERY:/graphql#Query.catalogItems")).toBe(true);
      expect(ids.has("route:GET:/healthz")).toBe(true);

      // Python
      expect(ids.has("route:GQL_QUERY:/graphql#Query.user")).toBe(true);
      expect(ids.has("route:GQL_MUTATION:/graphql#Mutation.create_user")).toBe(true);
      expect(ids.has("route:GET:/v1/ping")).toBe(true);

      // Go
      expect(ids.has("route:GQL_QUERY:/graphql#Query.product")).toBe(true);
      expect(ids.has("route:gRPC:/GreetService")).toBe(true);

      // Rust
      expect(ids.has("route:GQL_QUERY:/graphql#Query.inventory")).toBe(true);
      expect(ids.has("route:gRPC:/Greeter/say_hello")).toBe(true);

      // Java + .graphqls with argument extraction
      expect(ids.has("route:GQL_QUERY:/graphql#Query.allFilms")).toBe(true);
      expect(ids.has("route:GQL_MUTATION:/graphql#Mutation.createFilm")).toBe(true);
      const filmById = inv.surfaces.find((s) => s.surface_id === "route:GQL_QUERY:/graphql#Query.filmById");
      expect(filmById).toBeDefined();
      expect((filmById?.details?.parameters as Array<{ name: string; required?: boolean }>)?.[0]).toMatchObject({
        name: "id",
        required: true,
      });

      // Downloaded client schema is an outbound_call, NOT a server route
      expect(ids.has("route:GQL_QUERY:/graphql#Query.remoteOnlyQuery")).toBe(false);
      expect(
        inv.surfaces.some(
          (s) => s.kind === "outbound_call" && s.details?.client_kind === "graphql-client-spec" && s.details?.operation === "remoteOnlyQuery",
        ),
      ).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  it("extracts static GraphQL client operations and flags dynamically compiled/constructed queries as dynamic_graphql_query diagnostics", async () => {
    const repo = makeTempDir("gw-dyn-gql-");
    const out = makeTempDir("gw-dyn-gql-out-");
    try {
      writeFiles(repo, {
        // TS app with BOTH static REST/GraphQL calls AND dynamic GraphQL builders/templates
        "ts-client/package.json": JSON.stringify({
          name: "ts-client",
          scripts: { start: "node src/index.js" },
          dependencies: { "gql-query-builder": "^3.9.0", "json-to-graphql-query": "^2.2.0", "graphql-request": "^6.0.0" },
        }),
        "ts-client/src/queries/orders.graphql": `
          query GetOrder($id: ID!) {
            order(id: $id) {
              id
              total
            }
            myItem: itemById(id: $id) {
              sku
            }
          }
          mutation CreateOrder($input: OrderInput!) {
            createOrder(input: $input) {
              id
            }
          }
        `,
        "ts-client/src/static-ops.ts": `
          import { gql } from "graphql-request";
          const FRAG = gql\`fragment ViewerFields on Viewer { id }\`;
          export const VIEWER_QUERY = gql\`
            query GetViewer {
              viewer {
                ...ViewerFields
              }
            }
            \${FRAG}
          \`;
          export async function pingRest() {
            return fetch("https://api.example.com/v1/health");
          }
        `,
        "ts-client/src/builder-ops.ts": `
          import * as gqlBuilder from "gql-query-builder";
          import { jsonToGraphQLQuery } from "json-to-graphql-query";
          export function buildOrderQuery(fields: string[]) {
            return gqlBuilder.query({ operation: "orders", fields });
          }
          export function compileDynamic(tree: Record<string, unknown>) {
            return jsonToGraphQLQuery({ query: tree });
          }
        `,
        "ts-client/src/interpolated-ops.ts": `
          import { gql } from "graphql-request";
          export function makeDynamic(fieldName: string) {
            return gql\`query { \${fieldName} { id } }\`;
          }
          export async function postDynamic(opts: unknown) {
            return fetch("/graphql", {
              method: "POST",
              body: JSON.stringify({ query: buildQuery(opts) }),
            });
          }
        `,
        // Python client: static gql + dynamic sgqlc & f-string gql
        "py-client/pyproject.toml": `[project]\nname = "py-client"\ndependencies = ["sgqlc>=16.0", "gql>=3.5"]\n`,
        "py-client/client.py": `
          from gql import gql
          from sgqlc.operation import Operation
          STATIC_Q = gql("""query { health }""")
          def build_dyn(field: str):
              op = Operation(schema.Query)
              return gql(f"query {{ {field} }}")
        `,
        // Go client: shurcooL/graphql struct-compiled query + machinebox/graphql fmt.Sprintf
        "go-client/go.mod": `module example.com/go-client\nrequire github.com/shurcooL/graphql v0.0.0\n`,
        "go-client/client.go": `
          package main
          import (
            "context"
            "fmt"
            "github.com/shurcooL/graphql"
            mbgql "github.com/machinebox/graphql"
          )
          func run(ctx context.Context, c *graphql.Client, field string) {
            var q struct{}
            _ = c.Query(ctx, &q, nil)
            _ = mbgql.NewRequest(fmt.Sprintf("query { %s }", field))
          }
        `,
        // Java client: Spring HttpGraphQlClient static + dynamic, and DGS GraphQLQueryRequest
        "java-client/pom.xml": `<project><artifactId>java-client</artifactId></project>`,
        "java-client/src/main/java/OrderClient.java": `
          public class OrderClient {
            void run(HttpGraphQlClient client, String dynField) {
              client.document("query { ping }").retrieve("ping");
              client.document("query { " + dynField + " }").retrieve(dynField);
              var req = new GraphQLQueryRequest(query, projection);
            }
          }
        `,
        // C# client: GraphQL.Query.Builder + GraphQLHttpClient
        "cs-client/CsClient.csproj": `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup></Project>`,
        "cs-client/Client.cs": `
          using GraphQL.Query.Builder;
          using GraphQL.Client.Http;
          public class Client {
            public void Run(GraphQLHttpClient client, string field) {
              var q = new Query<Order>("orders");
              _ = client.SendQueryAsync<Order>(new GraphQLRequest { Query = $"query {{ {field} }}" });
            }
          }
        `,
        // Rust client: cynic QueryBuilder + format!
        "rust-client/Cargo.toml": `[package]\nname = "rust-client"\n[dependencies]\ncynic = "3.0"\n`,
        "rust-client/src/main.rs": `
          use cynic::QueryBuilder;
          fn build_graphql(field: &str) -> String {
              let _op = OrderQuery::build(());
              format!("query {{ {} }}", field)
          }
        `,
      });

      const { inventory: inv, repository } = await scanRepository(repo, { outDir: out });
      const outbounds = inv.surfaces.filter((s) => s.kind === "outbound_call");

      // Static GraphQL operations extracted cleanly from .graphql, TS gql``, Python gql(), Java .document()
      expect(outbounds.some((s) => s.details?.path === "/graphql#Query.order" && s.file.endsWith("orders.graphql"))).toBe(true);
      expect(outbounds.some((s) => s.details?.path === "/graphql#Query.itemById" && s.file.endsWith("orders.graphql"))).toBe(true);
      expect(outbounds.some((s) => s.details?.path === "/graphql#Mutation.createOrder" && s.file.endsWith("orders.graphql"))).toBe(true);
      expect(outbounds.some((s) => s.details?.path === "/graphql#Query.viewer" && s.file.endsWith("static-ops.ts"))).toBe(true);
      expect(outbounds.some((s) => s.details?.path === "/graphql#Query.health" && s.file.endsWith("client.py"))).toBe(true);
      expect(outbounds.some((s) => s.details?.path === "/graphql#Query.ping" && s.file.endsWith("OrderClient.java"))).toBe(true);

      // Static files do NOT produce dynamic_graphql_query diagnostics
      const dynIssues = (repository.diagnostics?.issues ?? []).filter((i) => i.code === "dynamic_graphql_query");
      expect(dynIssues.some((i) => i.file.endsWith("static-ops.ts"))).toBe(false);
      expect(dynIssues.some((i) => i.file.endsWith("orders.graphql"))).toBe(false);

      // Dynamic query builders & interpolated/assembled queries emit dynamic_graphql_query across all 6 languages
      expect(dynIssues.some((i) => i.file.endsWith("builder-ops.ts") && i.message.includes("gql-query-builder"))).toBe(true);
      expect(dynIssues.some((i) => i.file.endsWith("interpolated-ops.ts"))).toBe(true);
      expect(dynIssues.some((i) => i.file.endsWith("client.py") && i.message.includes("sgqlc"))).toBe(true);
      expect(dynIssues.some((i) => i.file.endsWith("client.go") && i.message.includes("go-graphql-client"))).toBe(true);
      expect(dynIssues.some((i) => i.file.endsWith("OrderClient.java") && i.message.includes("dgs-graphql-client"))).toBe(true);
      expect(dynIssues.some((i) => i.file.endsWith("Client.cs"))).toBe(true);
      expect(dynIssues.some((i) => i.file.endsWith("main.rs") && i.message.includes("cynic"))).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});
