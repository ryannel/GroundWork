import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ExecutionSpine } from "../src/components/shared/entrypoints/ExecutionSpine";
import { parseLinqExpression } from "../src/components/shared/entrypoints/linqExpression";

describe("LINQ expression presentation", () => {
  it("summarizes and formats chained query operations without splitting lambda calls", () => {
    const text = `Call _db.ContractingPartiesConfigs
      .AsNoTracking()
      .Include(x => x.ContractingParties).ThenInclude(x => x.Items)
      .Include(x => x.ContractingParties).ThenInclude(x => x.Tags)
      .Where(p => p.MarketCode == country && p.Code == salesModel.AsSalesModelCode())
      .OrderByDescending(c => c.ValidFrom).ToListAsync`;
    const query = parseLinqExpression(text);
    expect(query).toMatchObject({
      source: "_db.ContractingPartiesConfigs",
      summary: "filtered · 2 includes · sorted",
      hasFinalArguments: false,
    });
    expect(query?.formatted).toContain("\n    .ThenInclude(x => x.Items)");
    expect(query?.formatted).toContain("salesModel.AsSalesModelCode()");
    expect(query?.formatted).toContain("\n  .ToListAsync");
  });

  it("does not split dots or escaped quotes within string arguments", () => {
    const query = parseLinqExpression('Call items.Where(x => x.Name == "a.\\"b\\"").Select(x => x.Name).ToList');
    expect(query?.formatted).toContain('.Where(x => x.Name == "a.\\"b\\"")');
    expect(query?.formatted).toContain("\n  .Select(x => x.Name)");
    expect(parseLinqExpression("Call items.Where(x => x.Active).ToListAsync(token)")?.hasFinalArguments).toBe(true);
  });

  it("keeps relative predicate indentation without changing verbatim string contents", () => {
    const query = parseLinqExpression("Call ctx.Orders\n            .Where(x => x.Price < max &&\n                x.Price > min)\n            .ToListAsync");
    expect(query?.formatted).toContain(".Where(x => x.Price < max &&\n      x.Price > min)");
    const verbatim = parseLinqExpression('Call ctx.Orders.Where(x => x.Name == @"first\n    second").ToList');
    expect(verbatim?.formatted).toContain('@"first\n    second"');
  });

  it("leaves ordinary calls and uncertain expressions unchanged", () => {
    expect(parseLinqExpression("Call Service.GetAsync")).toBeNull();
    expect(parseLinqExpression('Call items.Where(x => x.Name == $"value.{x}").ToList')).toBeNull();
    expect(parseLinqExpression('Call items.Where(x => x.Name == $@"value.{x}").ToList')).toBeNull();
    expect(parseLinqExpression("Call items.Where(x => (x.Id == 1).ToList")).toBeNull();
  });

  it("renders existing and table-bound queries without putting the expression in the title", () => {
    const query = "ctx.Orders.Where(x => x.Active).ToListAsync";
    const resolveTarget = (id: string, kind: "call" | "read" | "write" | "publish" | "procedure" | "other") =>
      ({ id, owner: "shop", label: "orders", kind });
    const html = renderToStaticMarkup(createElement(ExecutionSpine, {
      steps: [
        { id: "legacy", say: `Call ${query}`, cites: ["Shop:Reader.cs#L1"] },
        { id: "bound", say: `Read order_rows (${query})`, read: "schema:shop/orders", from: "store:shop" },
      ],
      resolveTarget,
    }));
    expect(html).toContain("LINQ query · ctx.Orders");
    expect(html).toContain("Read order_rows");
    expect(html).toContain("View captured LINQ");
    expect(html).toContain("Final call arguments were not captured.");
    expect(html).toContain("Shop:Reader.cs#L1");
    expect(html).not.toContain(`Call ${query}`);
  });
});
