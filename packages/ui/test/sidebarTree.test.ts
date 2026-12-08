import { describe, expect, it } from "vitest";
import { hasModeledLogic, type EntrypointItem } from "../src/components/shared/entrypoints/model";
import {
  buildSidebarSections,
  buildSidebarTree,
  compactRoutePath,
  flattenSidebarTree,
  formatSidebarItemPath,
} from "../src/components/shared/entrypoints/sidebarTree";

function makeHttpItem(verb: string, path: string, group: string): EntrypointItem {
  return {
    key: `${verb.toLowerCase()}-${path}`,
    kind: "http",
    section: "http",
    group,
    verb,
    pathOrName: path,
    signature: `${verb} ${path}`,
    calledBy: [],
    touches: [],
    hasData: false,
    hasCalls: false,
    hasEvents: false,
    isUnmodeled: false,
  };
}

describe("sidebarTree hierarchical grouping", () => {
  it("flattens single-item HTTP groups into one Endpoints group with compact paths", () => {
    const items = [
      makeHttpItem("POST", "/api/v{version:apiVersion}/carPrice/", "/carprice"),
      makeHttpItem("POST", "/api/v{version:apiVersion}/optionPrice/", "/optionprice"),
      makeHttpItem("POST", "/api/v{version:apiVersion}/prices/", "/prices"),
    ];
    const tree = buildSidebarTree(items);
    expect(tree).toHaveLength(1);
    expect(tree[0]!.isFlatSingletons).toBe(true);
    expect(tree[0]!.label).toBe("Endpoints");
    expect(tree[0]!.directItems).toHaveLength(3);
    expect(formatSidebarItemPath(tree[0]!.directItems[0]!, tree[0]!)).toBe("/carPrice");
    expect(compactRoutePath("/api/v{version:apiVersion}/carPrice/")).toBe("/carPrice");
  });

  it("nests large HTTP groups (>6) into collapsible sub-resource folders and keeps root CRUD direct", () => {
    const items = [
      makeHttpItem("GET", "/api/bcm/", "/bcm"),
      makeHttpItem("POST", "/api/bcm/", "/bcm"),
      makeHttpItem("GET", "/api/bcm/{id:guid}", "/bcm"),
      makeHttpItem("PUT", "/api/bcm/{id:guid}", "/bcm"),
      makeHttpItem("GET", "/api/bcm/{id:guid}/item-values", "/bcm"),
      makeHttpItem("PUT", "/api/bcm/{id:guid}/item-values/bulk", "/bcm"),
      makeHttpItem("GET", "/api/bcm/{id:guid}/charts/waterfall", "/bcm"),
      makeHttpItem("GET", "/api/bcm/{id:guid}/charts/summary", "/bcm"),
    ];
    const tree = buildSidebarTree(items);
    expect(tree).toHaveLength(1);
    const bcm = tree[0]!;
    expect(bcm.isFlatSingletons).toBeFalsy();
    expect(bcm.directItems.map((i) => formatSidebarItemPath(i, bcm))).toEqual(["/", "/", "/{id}", "/{id}"]);
    expect(bcm.subGroups.map((s) => s.label)).toEqual(["charts", "item-values"]);

    const chartsSub = bcm.subGroups.find((s) => s.label === "charts")!;
    expect(chartsSub.items.map((i) => formatSidebarItemPath(i, bcm, chartsSub))).toEqual([
      "/{id}/waterfall",
      "/{id}/summary",
    ]);

    const itemValuesSub = bcm.subGroups.find((s) => s.label === "item-values")!;
    expect(itemValuesSub.items.map((i) => formatSidebarItemPath(i, bcm, itemValuesSub))).toEqual([
      "/{id}",
      "/{id}/bulk",
    ]);

    expect(flattenSidebarTree(tree)).toHaveLength(items.length);
  });

  it("keeps small multi-item groups flat without unnecessary sub-folders", () => {
    const items = [
      makeHttpItem("GET", "/api/orders/", "/orders"),
      makeHttpItem("POST", "/api/orders/", "/orders"),
      makeHttpItem("GET", "/api/orders/{id:guid}/items", "/orders"),
      makeHttpItem("POST", "/api/orders/{id:guid}/items", "/orders"),
    ];
    const tree = buildSidebarTree(items);
    expect(tree).toHaveLength(1);
    expect(tree[0]!.subGroups).toHaveLength(0);
    expect(tree[0]!.directItems).toHaveLength(4);
  });

  it("separates HTTP API, Event Subscriptions, and Background Jobs into distinct top-level sections", () => {
    const items: EntrypointItem[] = [
      {
        ...makeHttpItem("SUB", "consumer-a", "events"),
        kind: "subscription",
        section: "events",
      },
      {
        ...makeHttpItem("JOB", "nightly-sync", "jobs"),
        kind: "job",
        section: "jobs",
      },
      makeHttpItem("GET", "/api/bcm/", "/bcm"),
      makeHttpItem("POST", "/api/bcm/", "/bcm"),
    ];
    const sections = buildSidebarSections(buildSidebarTree(items));
    expect(sections.map((s) => s.label)).toEqual(["HTTP API", "Event Subscriptions", "Background Jobs"]);
    expect(sections[0]!.groups.map((g) => g.label)).toEqual(["/bcm"]);
    expect(sections[1]!.totalCount).toBe(1);
    expect(sections[2]!.totalCount).toBe(1);
  });

  it("does not count scaffold or execute/respond placeholder stub handlers as traced", () => {
    const stubHandler = {
      id: "handler:pdm/get-contractingparty",
      on: "endpoint:pdm/get-contractingparty",
      steps: [
        { id: "execute", say: "Handles GET /api/contractingparty/." },
        { id: "respond", say: "Return HTTP 200 response", return: 200 },
      ],
    } as unknown as EntrypointItem["handler"];
    const scaffoldHandler = {
      id: "handler:pdm/get-empty",
      on: "endpoint:pdm/get-empty",
      status: "scaffold" as const,
      steps: [],
    } as unknown as EntrypointItem["handler"];
    const realHandler = {
      id: "handler:pdm/get-real",
      on: "endpoint:pdm/get-real",
      steps: [
        { id: "load", say: "Load contracting party", read: "schema:pdm/contracting_party" },
        { id: "respond", say: "Return HTTP 200 response", return: 200 },
      ],
    } as unknown as EntrypointItem["handler"];

    const prefixedExecStub = {
      id: "handler:bank/post-v1-calculations",
      on: "endpoint:bank/post-v1-calculations",
      steps: [{ id: "step:bank/post-v1-calculations/execute", does: "Creates a calculation." }],
    } as unknown as EntrypointItem["handler"];
    const citedReturnHandler = {
      id: "handler:bank/get-health",
      on: "endpoint:bank/get-health",
      steps: [{ id: "return-200", return: 200, cites: ["bank:HealthController.java#L10"] }],
    } as unknown as EntrypointItem["handler"];

    expect(hasModeledLogic({ handler: stubHandler })).toBe(false);
    expect(hasModeledLogic({ handler: scaffoldHandler })).toBe(false);
    expect(hasModeledLogic({ handler: prefixedExecStub })).toBe(false);
    expect(hasModeledLogic({ handler: realHandler })).toBe(true);
    expect(hasModeledLogic({ handler: citedReturnHandler })).toBe(true);
  });
});
