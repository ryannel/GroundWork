import { describe, expect, it } from "vitest";
import type { MapDomain, MapEdge, MapSystem } from "@groundwork/schema";
import { computeFocusScope, getMapFetchExpandIds, parseUnitOwnerSystem } from "../src/utils/mapFocus";

const DOMAINS: MapDomain[] = [
  { id: "domain:retail", name: "Learn, Shop & Retail" },
  { id: "domain:shopping", name: "Car Exploration & Shopping", parent: "domain:retail" },
  { id: "domain:checkout", name: "Retail Digital", parent: "domain:retail" },
  { id: "domain:platform", name: "Core Platform" },
];

function makeSystem(
  id: string,
  domain: string,
  opts?: Partial<MapSystem>,
): MapSystem {
  return {
    id,
    system: { name: id.replace(/^system:/, ""), purpose: "", domain, mapped: true },
    component_count: opts?.components?.length ?? 1,
    store_count: opts?.stores?.length ?? 0,
    topic_count: opts?.topics?.length ?? 0,
    components: opts?.components ?? [],
    stores: opts?.stores ?? [],
    topics: opts?.topics ?? [],
  };
}

describe("parseUnitOwnerSystem", () => {
  it("extracts owning system ID from qualified and unqualified unit IDs", () => {
    expect(parseUnitOwnerSystem("unit:system:checkout:order-service")).toBe("system:checkout");
    expect(parseUnitOwnerSystem("unit:checkout:order-service")).toBe("checkout");
    expect(parseUnitOwnerSystem("system:checkout")).toBeNull();
    expect(parseUnitOwnerSystem("unit:broken")).toBeNull();
  });
});

describe("getMapFetchExpandIds", () => {
  it("resolves fetch expansion list for domain, system, unit, and empty focus", () => {
    const expanded = new Set(["system:a", "system:b"]);
    expect(getMapFetchExpandIds(undefined, expanded)).toEqual(["system:a", "system:b"]);
    expect(getMapFetchExpandIds("domain:retail", expanded)).toEqual(["system:a", "system:b"]);
    expect(getMapFetchExpandIds("system:c", expanded)).toEqual(["system:c"]);
    expect(getMapFetchExpandIds("unit:system:c:orders", expanded)).toEqual(["system:c"]);
  });
});

describe("computeFocusScope", () => {
  const systems: MapSystem[] = [
    makeSystem("system:catalog", "domain:shopping"),
    makeSystem("system:cart", "domain:checkout"),
    makeSystem("system:identity", "domain:platform"),
    makeSystem("system:billing", "domain:platform"),
  ];

  const edges: MapEdge[] = [
    { from: "system:catalog", to: "system:cart", from_system: "system:catalog", to_system: "system:cart", kind: "call", count: 1 },
    { from: "system:cart", to: "system:identity", from_system: "system:cart", to_system: "system:identity", kind: "call", count: 1 },
    { from: "system:catalog", to: "external:stripe", from_system: "system:catalog", kind: "call", count: 1 },
    { from: "system:billing", to: "external:other", from_system: "system:billing", kind: "call", count: 1 },
  ];

  it("focuses a top-level domain with all descendant sub-domains and collapsed neighbor domains", () => {
    const scope = computeFocusScope("domain:retail", DOMAINS, systems, edges);
    expect(scope).not.toBeNull();
    expect(scope?.kind).toBe("domain");
    expect([...scope!.focusedDomainIds].sort()).toEqual(["domain:checkout", "domain:retail", "domain:shopping"]);
    expect([...scope!.ownedSystemIds].sort()).toEqual(["system:cart", "system:catalog"]);
    expect([...scope!.visibleSystemIds].sort()).toEqual(["system:cart", "system:catalog", "system:identity"]);
    expect([...scope!.neighborDomainIds!]).toEqual(["domain:platform"]);
    expect(scope!.neighborDomainBySystem?.get("system:identity")).toBe("domain:platform");
    expect([...scope!.visibleExternalIds]).toEqual(["external:stripe"]);
  });

  it("focuses a sub-domain and rolls connected sibling sub-domain systems into collapsed sibling sub-domain cards", () => {
    const scope = computeFocusScope("domain:shopping", DOMAINS, systems, edges);
    expect(scope).not.toBeNull();
    expect(scope?.kind).toBe("domain");
    expect([...scope!.focusedDomainIds]).toEqual(["domain:shopping"]);
    expect([...scope!.ownedSystemIds]).toEqual(["system:catalog"]);
    expect([...scope!.visibleSystemIds].sort()).toEqual(["system:cart", "system:catalog"]);
    expect([...scope!.neighborDomainIds!]).toEqual(["domain:checkout"]);
    expect(scope!.neighborDomainBySystem?.get("system:cart")).toBe("domain:checkout");
    expect([...scope!.visibleExternalIds]).toEqual(["external:stripe"]);
  });

  it("focuses a service unit with its internal and cross-system neighbors", () => {
    const loadedCart = makeSystem("system:cart", "domain:checkout", {
      components: [
        { id: "comp:cart-api", component: { name: "Cart API", kind: "service", group: "Orders" }, api_count: 1, handler_count: 1, subscription_count: 0, job_count: 0, zone_count: 0, export_count: 0, dependency_count: 0 },
        { id: "comp:cart-worker", component: { name: "Cart Worker", kind: "service", group: "Orders" }, api_count: 0, handler_count: 1, subscription_count: 1, job_count: 0, zone_count: 0, export_count: 0, dependency_count: 0 },
        { id: "comp:cart-bff", component: { name: "Cart BFF", kind: "service" }, api_count: 1, handler_count: 1, subscription_count: 0, job_count: 0, zone_count: 0, export_count: 0, dependency_count: 0 },
        { id: "comp:unrelated", component: { name: "Unrelated", kind: "service" }, api_count: 0, handler_count: 0, subscription_count: 0, job_count: 0, zone_count: 0, export_count: 0, dependency_count: 0 },
      ],
    });
    const unitEdges: MapEdge[] = [
      { from: "comp:cart-bff", to: "comp:cart-api", from_system: "system:cart", to_system: "system:cart", kind: "call", count: 1 },
      { from: "comp:cart-worker", to: "system:identity", from_system: "system:cart", to_system: "system:identity", kind: "call", count: 1 },
      { from: "comp:cart-api", to: "external:stripe", from_system: "system:cart", kind: "call", count: 1 },
    ];
    const allSys = [systems[0]!, loadedCart, systems[2]!, systems[3]!];
    const scope = computeFocusScope("unit:system:cart:orders", DOMAINS, allSys, unitEdges);
    expect(scope).not.toBeNull();
    expect(scope?.kind).toBe("unit");
    expect(scope?.unitOwnerSystemId).toBe("system:cart");
    expect([...scope!.visibleSystemIds].sort()).toEqual(["system:cart", "system:identity"]);
    expect([...scope!.visibleExternalIds]).toEqual(["external:stripe"]);
    expect(scope!.unitVisibleInternalIds?.has("unit:system:cart:orders")).toBe(true);
    expect(scope!.unitVisibleInternalIds?.has("comp:cart-bff")).toBe(true);
    expect(scope!.unitVisibleInternalIds?.has("comp:unrelated")).toBe(false);
  });

  it("returns pending scope for a unit while its owning system has not loaded components", () => {
    const scope = computeFocusScope("unit:system:cart:orders", DOMAINS, systems, edges);
    expect(scope?.kind).toBe("unit");
    expect(scope?.pending).toBe(true);
  });

  it("returns null for unknown focus IDs", () => {
    expect(computeFocusScope("domain:missing", DOMAINS, systems, edges)).toBeNull();
    expect(computeFocusScope("system:missing", DOMAINS, systems, edges)).toBeNull();
    expect(computeFocusScope("unit:system:missing:foo", DOMAINS, systems, edges)).toBeNull();
  });
});
