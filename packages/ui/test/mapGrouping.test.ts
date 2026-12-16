import { describe, expect, it } from "vitest";
import type { MapComponent, MapSystem } from "@groundwork/schema";
import type { DerivedEdge, LoadedSystem } from "../src/types";
import { computeSystemGrouping, getComponentPartition, getFullDetailProgress } from "../src/utils/mapGrouping";

function makeComp(
  id: string,
  name: string,
  opts?: { group?: string; hasApi?: boolean; hasSub?: boolean },
): LoadedSystem["components"][number] {
  return {
    id,
    system_id: "sys:price",
    dir: id,
    component: {
      id,
      name,
      kind: "service",
      ...(opts?.group ? { group: opts.group } : {}),
    },
    contracts: {
      interfaces: opts?.hasApi ? [{ id: "ep:get", kind: "http" }] : [],
      subscriptions: opts?.hasSub ? [{ id: "sub:1", message: "message:t/m" }] : [],
    },
    screens: { screens: [] },
    handlers: { handlers: [] },
  };
}

describe("full detail expansion", () => {
  it("waits for requested system details and their service groups before completing", () => {
    const component = (id: string): MapComponent => ({
      id,
      component: { name: id, kind: "service", group: "Orders" },
      api_count: 0, handler_count: 0, job_count: 0, subscription_count: 0,
      zone_count: 0, export_count: 0, dependency_count: 0,
    });
    const system: MapSystem = {
      id: "system:orders",
      system: { name: "Orders", purpose: "", mapped: true },
      component_count: 2, store_count: 0, topic_count: 0,
      components: [component("service:a"), component("service:b")],
      stores: [], topics: [],
    };
    const dataOnly: MapSystem = {
      id: "system:data",
      system: { name: "Data", purpose: "", mapped: true },
      component_count: 0, store_count: 1, topic_count: 0,
      components: [], stores: [{ id: "store:orders", name: "Orders", form: "database", table_count: 1 }], topics: [],
    };
    const unrequested: MapSystem = { ...system, id: "system:other", components: [] };
    const expandedSystems = new Set([system.id, dataOnly.id]);
    const progress = (systems: MapSystem[], expandedUnits = new Set<string>()) =>
      getFullDetailProgress({ systems, expandedSystems, expandedUnits, focusedSystemId: null, edges: [], hideLibraries: true });

    expect(progress([{ ...system, components: [] }, { ...dataOnly, stores: [] }, unrequested]))
      .toEqual({ pending: true, unitsToExpand: [] });
    expect(progress([system, { ...dataOnly, stores: [] }, unrequested]))
      .toEqual({ pending: true, unitsToExpand: ["unit:system:orders:orders"] });
    expect(progress([system, dataOnly, unrequested]))
      .toEqual({ pending: true, unitsToExpand: ["unit:system:orders:orders"] });
    expect(progress([system, dataOnly, unrequested], new Set(["unit:system:orders:orders"])))
      .toEqual({ pending: false, unitsToExpand: [] });
  });
});

describe("computeSystemGrouping", () => {
  it("docks captive stores & single-publisher topics, keeps shared infra standalone, and groups CQRS triads", () => {
    const sys: LoadedSystem = {
      id: "sys:price",
      dir: "systems/price",
      system: { id: "sys:price", name: "Price", purpose: "Pricing", mapped: true },
      components: [
        makeComp("svc:pdm", "Price Data Management", { hasApi: true }),
        makeComp("svc:ingestor", "Price Ingestor", { hasSub: true }),
        makeComp("svc:catalog-api", "Catalog API", { hasApi: true }),
        makeComp("svc:calc", "Calculator", { hasApi: true }),
      ],
      stores: [
        { id: "store:pdm-db", name: "PDM DB", form: "database", tech: "PostgreSQL", owner: "svc:pdm" },
        { id: "store:catalog-db", name: "Catalog DB", form: "database", tech: "PostgreSQL" },
        { id: "store:shared-redis", name: "Shared Redis", form: "cache", tech: "Redis" },
      ],
      topics: [
        { id: "topic:pdm-events", name: "PDM Events", form: "stream", tech: "Kafka", owner: "svc:pdm" },
        { id: "topic:upstream-events", name: "Upstream Events", form: "stream", tech: "Kafka" },
      ],
    };

    const edges: DerivedEdge[] = [
      { from: "svc:pdm", from_system: "sys:price", to: "store:pdm-db", to_system: "sys:price", kind: "write" },
      { from: "svc:ingestor", from_system: "sys:price", to: "store:catalog-db", to_system: "sys:price", kind: "write" },
      { from: "svc:catalog-api", from_system: "sys:price", to: "store:catalog-db", to_system: "sys:price", kind: "read" },
      { from: "svc:pdm", from_system: "sys:price", to: "store:shared-redis", to_system: "sys:price", kind: "read" },
      { from: "svc:calc", from_system: "sys:price", to: "store:shared-redis", to_system: "sys:price", kind: "read" },
      { from: "svc:pdm", from_system: "sys:price", to: "topic:pdm-events", to_system: "sys:price", kind: "publish" },
      { from: "topic:pdm-events", from_system: "sys:price", to: "svc:ingestor", to_system: "sys:price", kind: "consume" },
      { from: "topic:upstream-events", from_system: "sys:price", to: "svc:ingestor", to_system: "sys:price", kind: "consume" },
    ];

    const res = computeSystemGrouping(sys, edges);

    expect(res.dockedStoreOwner.get("store:pdm-db")).toBe("svc:pdm");
    expect(res.dockedTopicOwner.get("topic:pdm-events")).toBe("svc:pdm");
    expect(res.dockedByComponent.get("svc:pdm")?.map((d) => d.id)).toEqual(["store:pdm-db", "topic:pdm-events"]);

    expect(res.standaloneStores.map((s) => s.id)).toEqual(["store:shared-redis"]);
    expect(res.standaloneTopics.map((t) => t.id)).toEqual(["topic:upstream-events"]);

    expect(res.units).toHaveLength(1);
    expect(res.units[0]!.reason).toBe("shared_store");
    expect(res.units[0]!.name).toBe("Catalog");
    expect(new Set(res.units[0]!.componentIds)).toEqual(new Set(["svc:ingestor", "svc:catalog-api"]));
    expect(res.units[0]!.docked.map((d) => d.id)).toEqual(["store:catalog-db"]);
  });

  it("supports explicit component.group and docks stores shared exclusively by that group", () => {
    const sys: LoadedSystem = {
      id: "sys:price",
      dir: "systems/price",
      system: { id: "sys:price", name: "Price", purpose: "Pricing", mapped: true },
      components: [
        makeComp("svc:a", "Service A", { group: "Pricing Core", hasApi: true }),
        makeComp("svc:b", "Service B", { group: "Pricing Core", hasApi: true }),
      ],
      stores: [{ id: "store:core-db", name: "Core DB", form: "database", tech: "PostgreSQL" }],
      topics: [],
    };
    const edges: DerivedEdge[] = [
      { from: "svc:a", from_system: "sys:price", to: "store:core-db", to_system: "sys:price", kind: "write" },
      { from: "svc:b", from_system: "sys:price", to: "store:core-db", to_system: "sys:price", kind: "read" },
    ];

    const res = computeSystemGrouping(sys, edges);
    expect(res.units).toHaveLength(1);
    expect(res.units[0]!.reason).toBe("explicit");
    expect(res.units[0]!.name).toBe("Pricing Core");
    expect(res.units[0]!.docked.map((d) => d.id)).toEqual(["store:core-db"]);
    expect(res.standaloneStores).toHaveLength(0);
  });

  it("folds shared library modules into consumer chips when hideLibraries=true and assigns tier partitions", () => {
    const appComp = { ...makeComp("app:ui", "Price UI"), component: { id: "app:ui", name: "Price UI", kind: "app" as const } };
    const routerComp = makeComp("svc:router", "GraphQL Router", { hasApi: true });
    const svcComp = makeComp("svc:price", "Price Service", { hasApi: true });
    const libComp = { ...makeComp("module:common", "GPE Common"), component: { id: "module:common", name: "GPE Common", kind: "module" as const } };

    const sys: LoadedSystem = {
      id: "sys:price",
      dir: "systems/price",
      system: { id: "sys:price", name: "Price", purpose: "Pricing", mapped: true },
      components: [appComp, routerComp, svcComp, libComp],
      stores: [],
      topics: [],
    };
    const edges: DerivedEdge[] = [
      { from: "svc:price", from_system: "sys:price", to: "module:common", to_system: "sys:price", kind: "depends" },
      { from: "svc:router", from_system: "sys:price", to: "module:common", to_system: "sys:price", kind: "depends" },
    ];

    const res = computeSystemGrouping(sys, edges, { hideLibraries: true });
    expect(res.dockedLibraryIds.has("module:common")).toBe(true);
    expect(res.dockedByComponent.get("svc:price")?.[0]?.id).toBe("module:common");
    expect(res.dockedByComponent.get("svc:router")?.[0]?.id).toBe("module:common");

    // Tier partitions: App=0, Router=1, Service=2, Module=4
    expect(getComponentPartition(appComp, new Set())).toBe(0);
    expect(getComponentPartition(routerComp, new Set())).toBe(1);
    expect(getComponentPartition(svcComp, new Set())).toBe(2);
    expect(getComponentPartition(libComp, new Set())).toBe(4);
  });
});
