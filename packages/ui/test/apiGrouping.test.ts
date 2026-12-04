import { describe, expect, it } from "vitest";
import {
  buildRichEndpoints,
  cleanPathParamConstraints,
  extractRouteGroup,
  stripGroupPrefix,
} from "../src/components/shared/ApiReferenceView";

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
});
