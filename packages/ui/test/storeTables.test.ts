import { describe, expect, it } from "vitest";
import type { SpacePayload, StoreFile } from "../src/types";
import { getStoreTables } from "../src/utils/spaceLookup";

describe("getStoreTables scoping and ERD merge", () => {
  it("scopes scanned tables to the store owner and preserves FK references on merge", () => {
    const store: StoreFile = {
      id: "store:orders-db",
      name: "Orders DB",
      form: "database",
      owner: "service:orders",
      records: [
        {
          id: "schema:orders",
          kind: "record",
          table: "orders",
          fields: [
            { id: "id", name: "id", type: "uuid", required: true },
            { id: "customer_id", name: "customer_id", type: "uuid", references: "customers.id" } as never,
          ],
        },
      ],
    };

    const space = {
      systems: [
        {
          id: "system:commerce",
          slug: "commerce",
          system: {
            id: "commerce",
            name: "Commerce",
            purpose: "Commerce",
            mapped: true,
            homes: { orders: { repo: "orders-repo" }, other: { repo: "other-repo" } },
          },
          stores: [store],
          topics: [],
          components: [
            {
              id: "service:orders",
              slug: "orders",
              component: { id: "orders", name: "Orders", kind: "service", home: "orders" },
              contracts: {},
              screens: {},
              handlers: { handlers: [] },
            },
          ],
        },
      ],
      evidence: {
        "orders-repo": {
          inventory: {
            surfaces: [
              {
                surface_id: "table:orders",
                kind: "table",
                facet: "stores",
                package_root: ".",
                repo_name: "orders-repo",
                extractor: "sql-ddl",
                file: "001.sql",
                details: {
                  table: "orders",
                  column_defs: [
                    { name: "id", type: "uuid", primary_key: true, required: true },
                    { name: "customer_id", type: "uuid", required: true },
                    { name: "total", type: "numeric", required: true },
                  ],
                },
              },
              {
                surface_id: "table:redis-cache",
                kind: "table",
                facet: "stores",
                package_root: ".",
                repo_name: "orders-repo",
                extractor: "terraform",
                file: "main.tf",
                details: { table: "redis-cache" },
              },
            ],
          },
        },
        "other-repo": {
          inventory: {
            surfaces: [
              {
                surface_id: "table:unrelated_table",
                kind: "table",
                facet: "stores",
                package_root: ".",
                repo_name: "other-repo",
                extractor: "sql-ddl",
                file: "other.sql",
                details: { table: "unrelated_table" },
              },
            ],
          },
        },
      },
    } as unknown as SpacePayload;

    const tables = getStoreTables(space, store);
    // Only `orders` should be present — NOT `unrelated_table` from other-repo and NOT `redis-cache` from terraform!
    expect(tables.map((t) => t.name)).toEqual(["orders"]);
    const orders = tables[0]!;
    expect(orders.source).toBe("merged");
    expect(orders.columns.find((c) => c.name === "total")).toBeDefined();
    // Authored FK reference preserved even when scanned column didn't specify one
    expect(orders.columns.find((c) => c.name === "customer_id")?.references).toBe("customers.id");
  });
});
