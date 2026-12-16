import { describe, expect, it } from "vitest";
import {
  buildCurlExample,
  buildGraphqlOperationSnippet,
  buildRichEndpoints,
  cleanPathParamConstraints,
  extractRouteGroup,
  stripGroupPrefix,
} from "../src/components/shared/ApiReferenceView";
import {
  buildGraphqlSchemaIndex,
  buildInteractiveGraphqlDocument,
  generateGraphqlSdl,
  unwrapGraphqlTypeName,
} from "../src/components/shared/graphqlSchemaModel";

describe("API route resource grouping & path display helpers", () => {
  it("uses a spec to enrich a registered route and omits unconfirmed operations", () => {
    const route = {
      kind: "route", facet: "interfaces", package_root: ".", denominator: "declarative_spec",
      file: "openapi.json", extractor: "openapi", surface_id: "route:GET:/orders",
      details: { method: "GET", path: "/orders", summary: "List orders" },
    };
    const endpoints = buildRichEndpoints([], [], [
      route,
      { ...route, surface_id: "route:GET:/retired", details: { ...route.details, path: "/retired" } },
      { ...route, file: "server.ts", denominator: "source_heuristic", extractor: "ts-router" },
    ]);
    expect(endpoints).toMatchObject([{ title: "List orders", knownFrom: "openapi", id: "route:GET:/orders" }]);
  });

  it("strips /api and version prefixes instead of collapsing all routes into /api", () => {
    expect(extractRouteGroup("/api/bcm/{id:guid}")).toBe("/bcm");
    expect(extractRouteGroup("/api/pricedraft/123")).toBe("/pricedraft");
    expect(extractRouteGroup("/api/v{version:apiVersion}/financialdata/Fees")).toBe("/financialdata");
    expect(extractRouteGroup("/api/v1/orders/{id}")).toBe("/orders");
    expect(extractRouteGroup("/v2/public/catalog/items")).toBe("/catalog");
    expect(extractRouteGroup("/api/{tenantId}/invoices")).toBe("/invoices");
  });

  it("prefers meaningful OpenAPI tags but ignores generic boilerplate tags", () => {
    expect(extractRouteGroup("/api/bcm/{id}", ["BusinessCase"])).toBe("BusinessCase");
    expect(extractRouteGroup("/api/bcm/{id}", ["api"])).toBe("/bcm");
    expect(extractRouteGroup("/api/bcm/{id}", ["default"])).toBe("/bcm");
  });

  it("strips group prefix and cleans framework type constraints for readable drawer paths", () => {
    expect(stripGroupPrefix("/api/bcm/{id:guid}/exchange-rates", "/bcm")).toBe("/{id:guid}/exchange-rates");
    expect(stripGroupPrefix("/api/bcm/", "/bcm")).toBe("/");
    expect(
      cleanPathParamConstraints(
        stripGroupPrefix("/api/bcm/{id:guid}/pno12-mappings/{mappingId:guid}", "/bcm"),
      ),
    ).toBe("/{id}/pno12-mappings/{mappingId}");
  });

  it("groups GraphQL operations and builds GraphQL query & curl snippets", () => {
    const endpoints = buildRichEndpoints([], [], [
      {
        kind: "route",
        facet: "interfaces",
        package_root: ".",
        denominator: "source_heuristic",
        file: "DiscountPlanQueries.cs",
        extractor: "hotchocolate",
        surface_id: "route:GQL_QUERY:/graphql#Query.discountPlan",
        details: {
          method: "GQL_QUERY",
          path: "/graphql#Query.discountPlan",
          protocol: "graphql",
          operation_type: "query",
          operation: "discountPlan",
          return_type: "DiscountPlan",
          parameters: [{ name: "id", in: "argument", type: "String", required: true }],
          responses: [
            {
              status: "200",
              description: "GraphQL response",
              content_type: "application/json",
              schema_name: "DiscountPlan",
              fields: [
                { name: "id", type: "string", required: true },
                { name: "name", type: "string", required: true },
              ],
            },
          ],
        },
      },
      {
        kind: "route",
        facet: "interfaces",
        package_root: ".",
        denominator: "source_heuristic",
        file: "PublicQueries.cs",
        extractor: "hotchocolate",
        surface_id: "route:GQL_QUERY:/public/graphql#Query.publicPlans",
        details: {
          method: "GQL_QUERY",
          path: "/public/graphql#Query.publicPlans",
          protocol: "graphql",
          operation_type: "query",
          operation: "publicPlans",
          schema_name: "public",
        },
      },
    ]);

    const dp = endpoints.find((e) => e.id === "route:GQL_QUERY:/graphql#Query.discountPlan")!;
    expect(dp.group).toBe("Queries");
    expect(dp.graphql).toMatchObject({
      operationType: "query",
      operation: "discountPlan",
      endpointPath: "/graphql",
      returnType: "DiscountPlan",
    });

    const snippet = buildGraphqlOperationSnippet(dp)!;
    expect(snippet).toContain("query DiscountPlan($id: String!)");
    expect(snippet).toContain("discountPlan(id: $id)");
    expect(snippet).toContain("name");

    const curl = buildCurlExample(dp);
    expect(curl).toContain('curl -X POST "https://api.example.com/graphql"');
    expect(curl).toContain('"variables"');

    const pub = endpoints.find((e) => e.id === "route:GQL_QUERY:/public/graphql#Query.publicPlans")!;
    expect(pub.group).toBe("public · Queries");

    const schema = buildGraphqlSchemaIndex(endpoints);
    expect(schema.mounts.map((m) => m.endpointPath)).toEqual(["/graphql", "/public/graphql"]);
    expect(schema.types.get("DiscountPlan")?.fields.map((f) => f.name)).toEqual(["id", "name"]);
    expect(schema.types.get("DiscountPlan")?.usedBy[0]).toMatchObject({
      operationName: "discountPlan",
      role: "return",
    });
    expect(unwrapGraphqlTypeName("[DiscountPlan!]!")).toBe("DiscountPlan");

    const sdl = generateGraphqlSdl(schema, "/graphql");
    expect(sdl).toContain("type Query {");
    expect(sdl).toContain("discountPlan(id: String!): DiscountPlan");
    expect(sdl).toContain("type DiscountPlan {");

    const op = schema.operations.find((o) => o.name === "discountPlan")!;
    const customDoc = buildInteractiveGraphqlDocument(op, new Set(["name"]));
    expect(customDoc).toContain("name");
    expect(customDoc).not.toContain("\n    id\n");
  });
});
