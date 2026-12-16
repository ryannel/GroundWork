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
});
