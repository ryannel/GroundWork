import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanRepository } from "../src/index.js";

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cg-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("zero-build AST call graph, wrapper propagation, and DI resolution", () => {
  it("builds TS cross-file call graph, propagates HTTP wrapper literal paths, and captures control flow", () => {
    const repo = makeTmpDir();
    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "orders-web", dependencies: { next: "15.0.0" } }),
    );
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.mkdirSync(path.join(repo, "app/api/orders"), { recursive: true });

    fs.writeFileSync(
      path.join(repo, "src/httpClient.ts"),
      `
export async function apiGet(path: string) {
  return fetch(process.env.API_BASE + path);
}
`,
    );

    fs.writeFileSync(
      path.join(repo, "src/priceService.ts"),
      `
import { apiGet } from "./httpClient";

export async function fetchPrice(sku: string) {
  return apiGet(\`/v1/prices/\${sku}\`);
}
`,
    );

    fs.writeFileSync(
      path.join(repo, "app/api/orders/route.ts"),
      `
import { NextResponse } from "next/server";
import { fetchPrice } from "../../../src/priceService";

export async function POST(req: Request) {
  try {
    const price = await fetchPrice("abc");
    if (!price) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    return NextResponse.json({ price }, { status: 201 });
  } catch (err) {
    throw new Error("Order failed");
  }
}
`,
    );

    const outDir = path.join(repo, ".out");
    const res = scanRepository(repo, { outDir });

    expect(fs.existsSync(path.join(outDir, "call-graph.json"))).toBe(true);

    // Wrapper detected on src/httpClient.ts::apiGet
    expect(res.callGraph.wrappers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          symbol_id: "src/httpClient.ts::apiGet",
          url_param_index: 0,
          method_hint: "GET",
        }),
      ]),
    );

    // Propagated concrete outbound_call emitted at src/priceService.ts, dynamic wrapper surface dropped
    const outbounds = res.inventory.surfaces.filter((s) => s.kind === "outbound_call");
    expect(outbounds.some((s) => s.extractor === "ast-wrapper-propagation" && s.details?.path === "/v1/prices/{param}")).toBe(true);
    expect(outbounds.some((s) => s.file === "src/httpClient.ts" && s.details?.dynamic === true)).toBe(false);

    // Cross-file edges: POST -> fetchPrice -> apiGet
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from_symbol: "app/api/orders/route.ts::POST",
          to_symbol: "src/priceService.ts::fetchPrice",
          resolved_via: "import",
        }),
        expect.objectContaining({
          from_symbol: "src/priceService.ts::fetchPrice",
          to_symbol: "src/httpClient.ts::apiGet",
          resolved_via: "import",
        }),
      ]),
    );

    // Control flow captured under POST
    const postLogic = res.callGraph.logic_by_symbol["app/api/orders/route.ts::POST"];
    expect(postLogic).toBeDefined();
    expect(postLogic?.[0]?.kind).toBe("try");
    const tryBody = postLogic?.[0]?.then ?? [];
    expect(tryBody.some((n) => n.kind === "call" && n.target === "src/priceService.ts::fetchPrice")).toBe(true);
    expect(tryBody.some((n) => n.kind === "if")).toBe(true);
  });

  it("resolves C# DI interface -> implementation edges and control flow without dotnet build", () => {
    const repo = makeTmpDir();
    fs.writeFileSync(path.join(repo, "Orders.csproj"), `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>`);
    fs.mkdirSync(path.join(repo, "Clients"), { recursive: true });
    fs.mkdirSync(path.join(repo, "Controllers"), { recursive: true });

    fs.writeFileSync(
      path.join(repo, "Clients/IPriceClient.cs"),
      `
public interface IPriceClient {
    Task<string> GetPriceAsync(string id);
}
`,
    );

    fs.writeFileSync(
      path.join(repo, "Clients/PriceClient.cs"),
      `
public class PriceClient : IPriceClient {
    private readonly HttpClient _httpClient;
    public async Task<string> GetPriceAsync(string id) {
        return await _httpClient.GetStringAsync($"/v1/prices/{id}");
    }
}
`,
    );

    fs.writeFileSync(
      path.join(repo, "Controllers/OrdersController.cs"),
      `
[ApiController]
[Route("api/orders")]
public class OrdersController : ControllerBase {
    private readonly IPriceClient _priceClient;

    [HttpPost]
    public async Task<IActionResult> CreateOrder(string id) {
        var price = await _priceClient.GetPriceAsync(id);
        if (price == null) {
            return NotFound();
        }
        return Ok(price);
    }
}
`,
    );

    const res = scanRepository(repo);

    // DI interface edge resolved: OrdersController.CreateOrder -> PriceClient.GetPriceAsync
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from_symbol: "Controllers/OrdersController.cs::OrdersController.CreateOrder",
          to_symbol: "Clients/PriceClient.cs::PriceClient.GetPriceAsync",
          resolved_via: "di_interface",
        }),
      ]),
    );

    const ctrlLogic = res.callGraph.logic_by_symbol["Controllers/OrdersController.cs::OrdersController.CreateOrder"];
    expect(ctrlLogic).toBeDefined();
    expect(ctrlLogic?.some((n) => n.kind === "call" && n.target === "Clients/PriceClient.cs::PriceClient.GetPriceAsync")).toBe(true);
    expect(ctrlLogic?.some((n) => n.kind === "if")).toBe(true);
  });
});
