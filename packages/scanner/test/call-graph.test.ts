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
  it("builds TS cross-file call graph, propagates HTTP wrapper literal paths, and captures control flow", async () => {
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
    const res = await scanRepository(repo, { outDir });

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

  it("resolves C# DI interface -> implementation edges and control flow without dotnet build", async () => {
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

    const res = await scanRepository(repo);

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

  it("extracts Salesforce Apex SOQL, DML, SObjectType describe, and Schedulable -> Batchable chains", async () => {
    const repo = makeTmpDir();
    fs.writeFileSync(path.join(repo, "sfdx-project.json"), JSON.stringify({ sourceApiVersion: "60.0" }));
    fs.mkdirSync(path.join(repo, "force-app/main/default/classes"), { recursive: true });

    fs.writeFileSync(
      path.join(repo, "force-app/main/default/classes/RetentionDateCalculator.cls"),
      `
global with sharing class RetentionDateCalculator implements Schedulable {
    global void execute(SchedulableContext ctx) {
        List<Data_Retention_Rule__c> rules = [
            SELECT Id, Object__c, (SELECT Id, Field__c FROM Data_Retention_Filter_Criteria__r)
            FROM Data_Retention_Rule__c
            WHERE Active__c = true
        ];
        BatchableRetentionDateUpdate batch = new BatchableRetentionDateUpdate();
        Database.executeBatch(batch);
    }
}
`,
    );

    fs.writeFileSync(
      path.join(repo, "force-app/main/default/classes/BatchableRetentionDateUpdate.cls"),
      `
global class BatchableRetentionDateUpdate implements Database.Batchable<sObject>, Schedulable {
    global Database.QueryLocator start(Database.BatchableContext bc) {
        List<Data_Retention_Rule__c> rules = [SELECT Id, Retention_Period__c FROM Data_Retention_Rule__c WHERE Active__c = true];
        return Database.getQueryLocator(queryStr);
    }
    global void execute(SchedulableContext sc) {
        Database.executeBatch(this);
    }
    global void execute(Database.BatchableContext bc, List<sObject> records) {
        Map<Id, sObject> recordsToUpdate = new Map<Id, sObject>();
        Database.update(recordsToUpdate.values(), false);
    }
}
`,
    );

    fs.writeFileSync(
      path.join(repo, "force-app/main/default/classes/RetentionDateCalculatorTest.cls"),
      `@isTest private class RetentionDateCalculatorTest { @isTest static void testIt() { List<Lead> l = [SELECT Id FROM Lead]; } }`,
    );

    const res = await scanRepository(repo);

    // @isTest class is skipped
    expect(res.callGraph.symbols.some((s) => s.name === "RetentionDateCalculatorTest")).toBe(false);

    // Schedulable -> Batchable start & execute edges resolved
    const calcExec = "force-app/main/default/classes/RetentionDateCalculator.cls::RetentionDateCalculator.execute";
    const batchStart = "force-app/main/default/classes/BatchableRetentionDateUpdate.cls::BatchableRetentionDateUpdate.start";
    const batchExec = "force-app/main/default/classes/BatchableRetentionDateUpdate.cls::BatchableRetentionDateUpdate.execute";
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from_symbol: calcExec, to_symbol: batchStart }),
        expect.objectContaining({ from_symbol: calcExec, to_symbol: batchExec }),
      ]),
    );

    // Static SOQL, dynamic SOQL, and DML captured
    expect(res.callGraph.logic_by_symbol[calcExec]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "db_read", target: "SOQL:Data_Retention_Rule__c" }),
        expect.objectContaining({ kind: "call", target: batchStart }),
        expect.objectContaining({ kind: "call", target: batchExec }),
      ]),
    );
    expect(res.callGraph.logic_by_symbol[batchStart]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "db_read", target: "SOQL:Data_Retention_Rule__c" }),
        expect.objectContaining({ kind: "db_read", target: "SOQL:dynamic(queryStr)" }),
      ]),
    );
    expect(res.callGraph.logic_by_symbol[batchExec]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "db_write", target: "DML:update:sObject" }),
      ]),
    );
  });

  it("extracts Java/Spring DI call graphs, @Scheduled cron, Go, Python, Rust, Salesforce metadata, and K8s CronJobs", async () => {
    const repo = makeTmpDir();
    fs.mkdirSync(path.join(repo, "src/main/java/com/acme"), { recursive: true });
    fs.mkdirSync(path.join(repo, "cmd/worker"), { recursive: true });
    fs.mkdirSync(path.join(repo, "pyapp"), { recursive: true });
    fs.mkdirSync(path.join(repo, "rustapp/src"), { recursive: true });
    fs.mkdirSync(path.join(repo, "force-app/main/default/objects/Lead"), { recursive: true });
    fs.mkdirSync(path.join(repo, "force-app/main/default/globalValueSets"), { recursive: true });
    fs.mkdirSync(path.join(repo, "deploy"), { recursive: true });

    // Java Spring controller + service + @Scheduled job with cron
    fs.writeFileSync(
      path.join(repo, "src/main/java/com/acme/OrderController.java"),
      `
package com.acme;
@RestController
public class OrderController {
    private final OrderService orderService;
    @Scheduled(cron = "0 0 2 * * *")
    public void cleanupExpired() {
        orderService.purgeOldOrders();
    }
}
`,
    );
    fs.writeFileSync(
      path.join(repo, "src/main/java/com/acme/OrderService.java"),
      `
package com.acme;
@Service
public class OrderService {
    private final OrderRepository orderRepo;
    private final KafkaTemplate kafkaTemplate;
    @Transactional
    public void purgeOldOrders() {
        orderRepo.findByExpiredTrue();
        orderRepo.deleteAll();
        kafkaTemplate.send("orders.purged", "done");
    }
}
`,
    );

    // Go struct receiver + DI field call + DB + HTTP
    fs.writeFileSync(
      path.join(repo, "cmd/worker/handler.go"),
      `
package worker
type Worker struct {
    repo *LeadRepo
}
func (w *Worker) RunSync() {
    w.repo.FetchLeads()
    http.Get("https://crm.internal/api/v1/leads")
}
type LeadRepo struct{}
func (r *LeadRepo) FetchLeads() {
    db.QueryContext(ctx, "SELECT * FROM leads")
}
`,
    );

    // Python cross-file import + SQLAlchemy + requests
    fs.writeFileSync(
      path.join(repo, "pyapp/repo.py"),
      `
def save_lead(session, lead):
    session.add(lead)
    session.commit()
`,
    );
    fs.writeFileSync(
      path.join(repo, "pyapp/worker.py"),
      `
from .repo import save_lead

def process_lead(session, lead):
    save_lead(session, lead)
    requests.post("https://notify.internal/v1/send")
`,
    );

    // Rust impl + sqlx + Diesel table
    fs.writeFileSync(
      path.join(repo, "rustapp/src/lib.rs"),
      `
#[diesel(table_name = audit_events)]
struct AuditEvent {}

impl AuditStore {
    pub async fn fetch_recent(&self) {
        sqlx::query("SELECT * FROM audit_events");
    }
}
`,
    );

    // Salesforce SObject + GlobalValueSet
    fs.writeFileSync(
      path.join(repo, "force-app/main/default/objects/Lead/Lead.object-meta.xml"),
      `<CustomObject><label>Lead</label><description>Commercial prospect lead</description></CustomObject>`,
    );
    fs.writeFileSync(
      path.join(repo, "force-app/main/default/globalValueSets/Retention_Objects.globalValueSet-meta.xml"),
      `<GlobalValueSet><masterLabel>Retention Objects</masterLabel><customValue><fullName>Lead</fullName></customValue><customValue><fullName>Contact</fullName></customValue></GlobalValueSet>`,
    );

    // K8s CronJob + Deployment env URL
    fs.writeFileSync(
      path.join(repo, "deploy/cronjob.yaml"),
      `apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly-retention-purge
spec:
  schedule: "0 3 * * *"
  jobTemplate:
    spec:
      template:
        spec:
          containers:
            - name: worker
              env:
                - name: BILLING_API_URL
                  value: "https://billing.internal/v1/invoices"
`,
    );

    const res = await scanRepository(repo);
    const allSurfaces = res.inventory.surfaces;

    // 1. Java DI edge + @Transactional + JPA + Kafka + @Scheduled cron
    const javaCtrl = "src/main/java/com/acme/OrderController.java::OrderController.cleanupExpired";
    const javaSvc = "src/main/java/com/acme/OrderService.java::OrderService.purgeOldOrders";
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([expect.objectContaining({ from_symbol: javaCtrl, to_symbol: javaSvc })]),
    );
    expect(res.callGraph.logic_by_symbol[javaSvc]?.[0]?.kind).toBe("transaction");
    const scheduledJob = allSurfaces.find((s) => s.kind === "job" && s.symbol === "cleanupExpired");
    expect(scheduledJob?.details?.cron).toBe("0 0 2 * * *");

    // 2. Go struct field DI resolution + HTTP + DB
    const goSync = "cmd/worker/handler.go::Worker.RunSync";
    const goFetch = "cmd/worker/handler.go::LeadRepo.FetchLeads";
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([expect.objectContaining({ from_symbol: goSync, to_symbol: goFetch })]),
    );
    expect(res.callGraph.logic_by_symbol[goSync]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "http_call", target: "GET /api/v1/leads" })]),
    );
    expect(res.callGraph.logic_by_symbol[goFetch]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "db_read", target: "leads" })]),
    );

    // 3. Python relative import resolution + DB + HTTP
    const pyProc = "pyapp/worker.py::process_lead";
    const pySave = "pyapp/repo.py::save_lead";
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([expect.objectContaining({ from_symbol: pyProc, to_symbol: pySave })]),
    );
    expect(res.callGraph.logic_by_symbol[pySave]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "db_write", target: "session.add" })]),
    );

    // 4. Rust impl + sqlx + Diesel table
    expect(res.callGraph.logic_by_symbol["rustapp/src/lib.rs::AuditStore.fetch_recent"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "db_read" })]),
    );
    expect(allSurfaces.some((s) => s.kind === "table" && s.surface_id === "table:audit_events")).toBe(true);

    // 5. Salesforce SObject + GlobalValueSet
    expect(allSurfaces.some((s) => s.kind === "table" && s.surface_id === "table:Lead")).toBe(true);
    const vs = allSurfaces.find((s) => s.surface_id === "table:valueset:Retention_Objects");
    expect(vs?.details?.values).toEqual(["Lead", "Contact"]);

    // 6. K8s CronJob + env URL
    const k8sJob = allSurfaces.find((s) => s.kind === "job" && s.surface_id === "job:nightly-retention-purge");
    expect(k8sJob?.details?.cron).toBe("0 3 * * *");
    expect(allSurfaces.some((s) => s.kind === "outbound_call" && s.details?.host === "billing.internal")).toBe(true);
  });

  it("handles Tree-sitter AST edge cases: multi-line Java, Kotlin expr-bodies, Python multi-line imports, Rust SQL macros, and C# DI disambiguation", async () => {
    const repo = makeTmpDir();
    const writeFile = (root: string, rel: string, content: string): void => {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    };

    // 1. Multi-line Java signature + catch type + raw SQL literal
    writeFile(
      repo,
      "src/main/java/com/acme/BillingRepo.java",
      `
package com.acme;
public class BillingRepo {
  private final JdbcTemplate jdbc;
  public void archiveInvoices(
    String tenantId,
    int retentionDays
  ) {
    try {
      jdbc.execute("DELETE FROM archived_invoices WHERE tenant_id = ?");
    } catch (SQLException ex) {
      throw new IllegalStateException(ex);
    }
  }
}
`,
    );

    // 2. Kotlin expression-bodied function + primary constructor DI
    writeFile(
      repo,
      "src/main/kotlin/com/acme/LeadService.kt",
      `
package com.acme
class LeadRepo {
  fun saveLead(id: String) = db.execute("INSERT INTO leads VALUES (1)")
}
class LeadService(private val repo: LeadRepo) {
  fun create(id: String) = repo.saveLead(id)
}
`,
    );

    // 3. Python multi-line from-import + except type + SQL literal
    writeFile(
      repo,
      "pyapp/store.py",
      `
def purge_records(cur):
    try:
        cur.execute("UPDATE customer_pii SET email = NULL")
    except ValueError as e:
        raise RuntimeError(e)
`,
    );
    writeFile(
      repo,
      "pyapp/runner.py",
      `
from pyapp.store import (
    purge_records,
)

def run_cleanup(cur):
    purge_records(cur)
`,
    );

    // 4. Rust sqlx::query! macro SQL extraction
    writeFile(
      repo,
      "rustapp/src/purge.rs",
      `
pub struct PurgeJob;
impl PurgeJob {
    pub async fn run(&self) {
        sqlx::query!("DELETE FROM session_tokens WHERE expired = true");
    }
}
`,
    );

    // 5. C# DI container disambiguation (AddScoped<IPaymentGateway, StripeGateway>) + expression-bodied method
    writeFile(
      repo,
      "dotnet/Program.cs",
      `
public class Startup {
  public void Configure(IServiceCollection services) {
    services.AddScoped<IPaymentGateway, StripeGateway>();
  }
}
public interface IPaymentGateway { void Charge(string id); }
public class MockGateway : IPaymentGateway {
  public void Charge(string id) { }
}
public class StripeGateway : IPaymentGateway {
  public void Charge(string id) {
    _db.Execute("INSERT INTO payment_ledger VALUES (1)");
  }
}
public class CheckoutController {
  private readonly IPaymentGateway _gateway;
  public void Pay(string id) => _gateway.Charge(id);
}
`,
    );

    const res = await scanRepository(repo);

    // Java multi-line signature + catch(SQLException) + SQL table ref
    const javaArch = "src/main/java/com/acme/BillingRepo.java::BillingRepo.archiveInvoices";
    expect(res.callGraph.symbols.some((s) => s.id === javaArch)).toBe(true);
    const javaTry = res.callGraph.logic_by_symbol[javaArch]?.find((n) => n.kind === "try");
    expect(javaTry?.condition).toBe("catch(SQLException)");
    expect(javaTry?.then).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "db_write", target: "archived_invoices" })]),
    );

    // Kotlin expression-bodied function + DI edge + SQL table ref
    const ktCreate = "src/main/kotlin/com/acme/LeadService.kt::LeadService.create";
    const ktSave = "src/main/kotlin/com/acme/LeadService.kt::LeadRepo.saveLead";
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([expect.objectContaining({ from_symbol: ktCreate, to_symbol: ktSave })]),
    );
    expect(res.callGraph.logic_by_symbol[ktSave]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "db_write", target: "leads" })]),
    );

    // Python multi-line import edge + except(ValueError) + SQL table ref
    const pyRun = "pyapp/runner.py::run_cleanup";
    const pyPurge = "pyapp/store.py::purge_records";
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([expect.objectContaining({ from_symbol: pyRun, to_symbol: pyPurge })]),
    );
    const pyTry = res.callGraph.logic_by_symbol[pyPurge]?.find((n) => n.kind === "try");
    expect(pyTry?.condition).toBe("except(ValueError)");
    expect(pyTry?.then).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "db_write", target: "customer_pii" })]),
    );

    // Rust sqlx::query! macro -> concrete table ref
    expect(res.callGraph.logic_by_symbol["rustapp/src/purge.rs::PurgeJob.run"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "db_write", target: "session_tokens" })]),
    );

    // C# DI container disambiguation: CheckoutController.Pay -> StripeGateway.Charge (NOT MockGateway)
    const csPay = "dotnet/Program.cs::CheckoutController.Pay";
    const csStripe = "dotnet/Program.cs::StripeGateway.Charge";
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([expect.objectContaining({ from_symbol: csPay, to_symbol: csStripe })]),
    );
    expect(res.callGraph.logic_by_symbol[csStripe]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "db_write", target: "payment_ledger" })]),
    );
  });

  it("emits TS call-graph symbols for destructured route handler exports and top-level Hono/Express route registrations", async () => {
    const repo = makeTmpDir();
    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "documenso-like", dependencies: { next: "15.0.0", hono: "4.0.0" } }),
    );
    fs.mkdirSync(path.join(repo, "apps/docs/src/app/api/search"), { recursive: true });
    fs.mkdirSync(path.join(repo, "packages/api"), { recursive: true });

    fs.writeFileSync(
      path.join(repo, "apps/docs/src/app/api/search/route.ts"),
      [
        'import { createFromSource } from "fumadocs-core/search/server";',
        'import { source } from "@/lib/source";',
        "",
        "export const { GET, POST } = createFromSource(source);",
      ].join("\n"),
    );

    fs.writeFileSync(
      path.join(repo, "packages/api/hono.ts"),
      [
        'import { Hono } from "hono";',
        "",
        "const app = new Hono();",
        "",
        'app.get("/v1/health", (c) => c.json({ ok: true }));',
        'app.post("/v1/documents", async (c) => {',
        '  await fetch("https://storage.internal/upload");',
        "  return c.json({ created: true }, 201);",
        "});",
        'app.all("/api/trpc/*", async (c) => handleTrpc(c));',
        "",
        "export const chainedApp = new Hono()",
        '  .put("/v1/documents/:id", (c) => c.json({ updated: true }))',
        '  .delete("/v1/documents/:id", (c) => c.json({ deleted: true }));',
      ].join("\n"),
    );

    const res = await scanRepository(repo);

    // Destructured route handler exports bind to GET and POST symbols covering line 4
    const searchSyms = res.callGraph.symbols.filter((s) => s.file === "apps/docs/src/app/api/search/route.ts");
    expect(searchSyms.map((s) => s.name).sort()).toEqual(["GET", "POST"]);
    for (const sym of searchSyms) {
      expect(sym.exported).toBe(true);
      expect(sym.lines[0]).toBeLessThanOrEqual(4);
      expect(sym.lines[1]).toBeGreaterThanOrEqual(4);
    }

    // Top-level & chained Hono route registration callbacks emit call-graph symbols and trace handler bodies
    const honoSyms = res.callGraph.symbols.filter((s) => s.file === "packages/api/hono.ts");
    expect(honoSyms.map((s) => s.name)).toEqual(
      expect.arrayContaining([
        "GET /v1/health",
        "POST /v1/documents",
        "ANY /api/trpc/*",
        "PUT /v1/documents/:id",
        "DELETE /v1/documents/:id",
      ]),
    );
    const postSym = honoSyms.find((s) => s.name === "POST /v1/documents");
    expect(postSym?.lines[0]).toBe(6);
    expect(res.callGraph.logic_by_symbol[postSym!.id]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "http_call" })]),
    );
  });

  it("extracts ASP.NET Core DTO request/response schemas, C# 12 primary constructor DI edges, and Redis cache reads", async () => {
    const repo = makeTmpDir();
    const writeFile = (rel: string, content: string) => {
      const full = path.join(repo, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    };

    writeFile("Api/Api.csproj", `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`);
    writeFile(
      "Api/Models/CartModels.cs",
      `namespace Api.Models;
public record CalculateCartRequest
{
    /// <summary>The market prices should be fetched from</summary>
    public required string Market { get; init; }
    /// <summary>Optional cart identifier</summary>
    public string? Id { get; init; }
}
public record CalculateCartResponse
{
    /// <summary>Currency code</summary>
    public required string Currency { get; init; }
}
`,
    );
    writeFile(
      "Api/Controllers/CalculateCartController.cs",
      `using Microsoft.AspNetCore.Mvc;
using Api.Models;
namespace Api.Controllers;
[ApiController]
[Route("api/v{version:apiVersion}/calculatecart")]
public class CalculateCartController(ICartService cartService) : ControllerBase
{
    [HttpPost]
    [SwaggerResponse(200, "Success", typeof(CalculateCartResponse))]
    [SwaggerResponse(400, "BadRequest", typeof(ProblemDetails))]
    public async Task<CalculateCartResponse> CalculateCart([FromBody] CalculateCartRequest request, CancellationToken ct)
    {
        return await cartService.Calculate(request, ct);
    }
}
`,
    );
    writeFile(
      "Api/Services/CartService.cs",
      `namespace Api.Services;
public interface ICartService { Task<CalculateCartResponse> Calculate(CalculateCartRequest req, CancellationToken ct); }
public interface IPriceProvider { Task<string?> GetPriceAsync(string market); }
public class CartService(
    IPriceProvider priceProvider
) : ICartService
{
    public async Task<CalculateCartResponse> Calculate(CalculateCartRequest req, CancellationToken ct)
    {
        var doc = await priceProvider.GetPriceAsync(req.Market);
        if (doc == null) throw new KeyNotFoundException("Missing price");
        return new CalculateCartResponse { Currency = doc };
    }
}
public class RedisPriceProvider(IConnectionMultiplexer redis) : IPriceProvider
{
    public async Task<string?> GetPriceAsync(string market)
    {
        return await redis.GetDatabase().StringGetAsync(market);
    }
}
`,
    );

    const res = await scanRepository(repo);

    // 1. ASP.NET Core route has request_body + responses DTO schemas
    const route = res.inventory.surfaces.find((s) => s.kind === "route" && s.extractor === "aspnetcore");
    expect(route).toBeDefined();
    expect(route?.symbol).toBe("CalculateCart");
    const rb = route?.details?.request_body as { schema_name?: string; fields?: Array<{ name: string; required?: boolean }> };
    expect(rb?.schema_name).toBe("CalculateCartRequest");
    expect(rb?.fields?.map((f) => f.name)).toEqual(["Market", "Id"]);
    expect(rb?.fields?.find((f) => f.name === "Market")?.required).toBe(true);
    const resps = route?.details?.responses as Array<{ status: string; schema_name?: string; fields?: Array<{ name: string }> }>;
    expect(resps?.find((r) => r.status === "200")?.schema_name).toBe("CalculateCartResponse");
    expect(resps?.find((r) => r.status === "200")?.fields?.map((f) => f.name)).toEqual(["Currency"]);
    expect(resps?.find((r) => r.status === "400")?.schema_name).toBe("ProblemDetails");

    // 2. C# 12 primary constructor DI resolves Controller -> CartService -> RedisPriceProvider + Redis db_read
    const ctrlSym = "Api/Controllers/CalculateCartController.cs::CalculateCartController.CalculateCart";
    const svcSym = "Api/Services/CartService.cs::CartService.Calculate";
    const redisSym = "Api/Services/CartService.cs::RedisPriceProvider.GetPriceAsync";
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from_symbol: ctrlSym, to_symbol: svcSym }),
        expect.objectContaining({ from_symbol: svcSym, to_symbol: redisSym }),
      ]),
    );
    expect(res.callGraph.logic_by_symbol[redisSym]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "db_read" })]),
    );
  });

  it("extracts curried HOC Next.js route callbacks and parses UTF-8 BOM C# files cleanly", async () => {
    const repo = makeTmpDir();
    const writeFile = (rel: string, content: string) => {
      const full = path.join(repo, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    };

    writeFile("package.json", JSON.stringify({ name: "admin-ui", dependencies: { next: "15.0.0" } }));
    writeFile(
      "src/services/policy.ts",
      `export async function getPolicy(id: string) { return fetch("https://policy.internal/v1/" + id); }\n`,
    );
    writeFile(
      "src/app/api/policies/[id]/route.ts",
      [
        'import { getPolicy } from "@/services/policy";',
        "declare function createOpenApiHandler(spec: unknown): (cfg: { service: (id: string) => Promise<unknown> }) => unknown;",
        "export const GET = createOpenApiHandler({})({",
        "  service: async (id: string) => {",
        "    return await getPolicy(id);",
        "  },",
        "});",
      ].join("\n"),
    );

    // UTF-8 BOM prefixed C# service should parse without partial_ast_coverage error
    writeFile(
      "Worker/BomService.cs",
      "\uFEFFnamespace Worker;\npublic class BomService {\n  public string Ping() { return \"ok\"; }\n}\n",
    );

    const res = await scanRepository(repo);
    const getSym = "src/app/api/policies/[id]/route.ts::GET";
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([expect.objectContaining({ from_symbol: getSym, to_name: "getPolicy" })]),
    );
    const astIssues = (res.repository.diagnostics?.issues ?? []).filter(
      (i) => i.code === "partial_ast_coverage" && i.file === "Worker/BomService.cs",
    );
    expect(astIssues).toHaveLength(0);
  });

  it("resolves Python monorepo submodule imports, Go package imports, TS .bind()/NextResponse.json, C# Minimal API + SwaggerResponse, and Java JAX-RS Response.ok", async () => {
    const repo = makeTmpDir();
    const writeFile = (rel: string, content: string) => {
      const full = path.join(repo, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    };

    // Python monorepo submodule import (`from mypkg import svc` -> `services/api/src/mypkg/svc.py`)
    writeFile("services/api/src/mypkg/__init__.py", "");
    writeFile("services/api/src/mypkg/svc.py", `def fetch_health():\n    return {"ok": True}\n`);
    writeFile(
      "services/api/src/mypkg/routes.py",
      `from fastapi import APIRouter\nfrom mypkg import svc\nrouter = APIRouter()\n@router.get("/health")\ndef health():\n    return svc.fetch_health()\n`,
    );

    // Go package directory import (`config.GetDb`)
    writeFile("go.mod", "module example.com/acme\n\ngo 1.22\n");
    writeFile("config/db.go", `package config\nfunc GetDb() string { return "pg" }\n`);
    writeFile(
      "routes/health.go",
      `package routes\nimport "example.com/acme/config"\nfunc HealthHandler() string { return config.GetDb() }\n`,
    );

    // TS Express `.bind()` + container.resolve + NextResponse.json + export type skip
    writeFile("package.json", JSON.stringify({ name: "ts-app", dependencies: { express: "4.19.0", next: "15.0.0" } }));
    writeFile("src/types.ts", `export interface Foo { id: string }\n`);
    writeFile("src/reexport.ts", `export type { Foo } from "./types";\n`);
    writeFile("src/ctrl.ts", `export class OfferCtrl {\n  async list() { return []; }\n}\n`);
    writeFile(
      "src/router.ts",
      `import express from "express";\nimport { OfferCtrl } from "./ctrl";\nconst router = express.Router();\nconst ctrl = container.resolve(OfferCtrl);\nrouter.get("/offers", ctrl.list.bind(ctrl));\n`,
    );
    writeFile(
      "src/app/api/ping/route.ts",
      `import { NextResponse } from "next/server";\nexport async function GET() {\n  return NextResponse.json({ status: "ok" });\n}\n`,
    );

    // C# Minimal API Program.cs + multi-line [SwaggerOperation] + [SwaggerResponse(HttpStatusCode.OK, typeof(...))] + expression-bodied => Ok(...)
    writeFile("Api/Api.csproj", `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`);
    writeFile("Api/Program.cs", `var app = WebApplication.CreateBuilder(args).Build();\napp.MapGet("/health", () => "ok");\napp.Run();\n`);
    writeFile(
      "Api/Controllers/ProductController.cs",
      `using System.Net;
using Microsoft.AspNetCore.Mvc;
using Swashbuckle.AspNetCore.Annotations;

namespace Api.Controllers;
[ApiController]
[Route("api/products")]
public class ProductController : ControllerBase
{
    [HttpPost]
    [SwaggerOperation(
        Summary = "Create product",
        Description = "Creates a product")]
    [SwaggerResponse(HttpStatusCode.OK, typeof(bool), Description = "Success")]
    public IActionResult Create(CreateProductRequest request) => Ok(true);
}
`,
    );

    // Java JAX-RS Response.ok()
    writeFile(
      "src/main/java/com/acme/HealthResource.java",
      `package com.acme;
import javax.ws.rs.GET;
import javax.ws.rs.Path;
import javax.ws.rs.core.Response;
@Path("/health")
public class HealthResource {
    @GET
    public Response check() {
        return Response.ok("ok").build();
    }
}
`,
    );

    const res = await scanRepository(repo);

    // Python monorepo submodule import resolved
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from_symbol: "services/api/src/mypkg/routes.py::health",
          to_symbol: "services/api/src/mypkg/svc.py::fetch_health",
        }),
      ]),
    );

    // Go package directory import resolved
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from_symbol: "routes/health.go::HealthHandler",
          to_symbol: "config/db.go::GetDb",
        }),
      ]),
    );

    // TS .bind() + container.resolve + NextResponse.json + export type skipped
    expect(res.callGraph.symbols.some((s) => s.file === "src/reexport.ts" && s.name === "Foo")).toBe(false);
    const tsRouteSym = res.callGraph.symbols.find((s) => s.file === "src/router.ts" && s.name === "GET /offers");
    expect(tsRouteSym).toBeDefined();
    expect(res.callGraph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from_symbol: tsRouteSym!.id,
          to_symbol: "src/ctrl.ts::OfferCtrl.list",
        }),
      ]),
    );
    expect(res.callGraph.logic_by_symbol["src/app/api/ping/route.ts::GET"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "return", target: "200" })]),
    );

    // C# Program.cs MapGet + expression-bodied Ok + multi-line SwaggerOperation/SwaggerResponse
    expect(res.callGraph.logic_by_symbol["Api/Program.cs::Program.Main"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "return", target: "200" })]),
    );
    expect(res.callGraph.logic_by_symbol["Api/Controllers/ProductController.cs::ProductController.Create"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "return", target: "200" })]),
    );
    const prodRoute = res.inventory.surfaces.find((s) => s.kind === "route" && s.extractor === "aspnetcore" && s.file === "Api/Controllers/ProductController.cs");
    expect((prodRoute?.details?.request_body as { schema_name?: string })?.schema_name).toBe("CreateProductRequest");
    expect((prodRoute?.details?.responses as Array<{ status: string; schema_name?: string }>)?.[0]).toEqual(
      expect.objectContaining({ status: "200", schema_name: "boolean" }),
    );

    // Java JAX-RS Response.ok()
    expect(res.callGraph.logic_by_symbol["src/main/java/com/acme/HealthResource.java::HealthResource.check"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "return", target: "200" })]),
    );
  });

  it("extracts @hono/zod-openapi createRoute + .openapi() routes and marks 0-param untyped ASP.NET Core actions", async () => {
    const repo = makeTmpDir();
    const writeFile = (rel: string, content: string) => {
      const full = path.join(repo, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    };

    writeFile("package.json", JSON.stringify({ name: "bastion", dependencies: { "@hono/zod-openapi": "0.18.0" } }));
    writeFile(
      "src/routes.ts",
      [
        'import { OpenAPIHono, createRoute } from "@hono/zod-openapi";',
        'const listOrdersRoute = createRoute({ method: "get", path: "/v1/orders", responses: { 200: { description: "ok" } } });',
        "export const app = new OpenAPIHono();",
        "app.openapi(listOrdersRoute, async (c) => {",
        '  await fetch("https://orders.internal/v1/list");',
        "  return c.json({ items: [] }, 200);",
        "});",
      ].join("\n"),
    );

    writeFile("Api/Api.csproj", `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`);
    writeFile(
      "Api/Controllers/SeedController.cs",
      `using Microsoft.AspNetCore.Mvc;
namespace Api.Controllers;
[ApiController]
[Route("api/seed")]
public class SeedController : ControllerBase
{
    [HttpPost]
    public async Task<IActionResult> Create() => Ok();
}
`,
    );

    const res = await scanRepository(repo);
    const honoRoute = res.inventory.surfaces.find((s) => s.kind === "route" && s.surface_id === "route:GET:/v1/orders");
    expect(honoRoute).toBeDefined();
    const honoSym = res.callGraph.symbols.find((s) => s.file === "src/routes.ts" && s.name === "GET /v1/orders");
    expect(honoSym).toBeDefined();
    expect(res.callGraph.logic_by_symbol[honoSym!.id]).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "http_call" })]),
    );

    const csRoute = res.inventory.surfaces.find((s) => s.kind === "route" && s.extractor === "aspnetcore");
    expect(csRoute?.details?.no_schema_in_signature).toBe(true);
  });

  it("discovers Angular Router and Streamlit multi-page screens", async () => {
    const ngRepo = makeTmpDir();
    fs.writeFileSync(path.join(ngRepo, "angular.json"), "{}");
    fs.mkdirSync(path.join(ngRepo, "src/app/features"), { recursive: true });
    fs.writeFileSync(
      path.join(ngRepo, "src/app/features/home.component.ts"),
      `export class HomeComponent {}\n`,
    );
    fs.writeFileSync(
      path.join(ngRepo, "src/app/app-routing.module.ts"),
      `import { Routes } from "@angular/router";
import { HomeComponent } from "./features/home.component";
const routes: Routes = [{ path: "dashboard", component: HomeComponent }];
`,
    );
    const ngRes = await scanRepository(ngRepo);
    expect(ngRes.inventory.surfaces.some((s) => s.kind === "screen" && s.surface_id === "screen:/dashboard")).toBe(true);

    const stRepo = makeTmpDir();
    fs.mkdirSync(path.join(stRepo, ".streamlit"), { recursive: true });
    fs.mkdirSync(path.join(stRepo, "pages"), { recursive: true });
    fs.writeFileSync(path.join(stRepo, "Home.py"), `import streamlit as st\nst.title("Pricing Tool")\n`);
    fs.writeFileSync(path.join(stRepo, "pages/1_Price_Ladders.py"), `import streamlit as st\nst.header("Ladders")\nst.plotly_chart(fig)\n`);
    const stRes = await scanRepository(stRepo);
    expect(stRes.inventory.surfaces.some((s) => s.kind === "screen" && s.surface_id === "screen:/")).toBe(true);
    expect(stRes.inventory.surfaces.some((s) => s.kind === "screen" && s.surface_id === "screen:/price_ladders")).toBe(true);
  });

  it("propagates caller HTTP method through fetch wrappers and strips trailing query-string template expressions", async () => {
    const repo = makeTmpDir();
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "cle-explorer-like" }));
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "src/client.ts"),
      `
export async function cleFetch(url: string, options?: RequestInit) {
  return fetch(\`https://cle.internal.acme.com\${url}\`, options);
}

export async function searchCars(query: string, paginatedQuery: string) {
  await cleFetch(\`/base-store-cars\${query}\`);
  await cleFetch(\`/graph-cars\${paginatedQuery}\`, { method: "POST", body: "{}" });
}
`,
    );

    const res = await scanRepository(repo);
    const searchSym = res.callGraph.symbols.find((s) => s.file === "src/client.ts" && s.name === "searchCars");
    expect(searchSym).toBeDefined();
    const httpCalls = (res.callGraph.logic_by_symbol[searchSym!.id] ?? []).filter((n) => n.kind === "http_call");
    expect(httpCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: "ANY /base-store-cars" }),
        expect.objectContaining({ target: "POST /graph-cars" }),
      ]),
    );
    expect(httpCalls.some((n) => String(n.target).includes("{query}") || String(n.target).includes("{paginatedQuery}"))).toBe(false);
  });

  it("skips bare C# re-throws and recognizes batch/EventGrid publish calls in C# call-graph extraction", async () => {
    const repo = makeTmpDir();
    fs.writeFileSync(
      path.join(repo, "Worker.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`,
    );
    fs.writeFileSync(
      path.join(repo, "EventPublisher.cs"),
      `using System;
using System.Threading.Tasks;
using Microsoft.Azure.EventGrid;
namespace Worker;
public class EventPublisher(
    IKafkaProducer kafkaProducer,
    IEventGridClient eventGridClient,
    IServiceBusMessageSender messageSender
)
{
    private const string ReservationTopic = "cle-reservation-events";
    public async Task DispatchAsync(object evt)
    {
        try
        {
            await kafkaProducer.ProduceBatchAsync(ReservationTopic, new[] { evt });
            await eventGridClient.PublishEventsAsync("vcep.eventgrid.azure.net", new[] { evt });
            await messageSender.SendMessageBatch(new[] { evt });
        }
        catch (Exception)
        {
            throw;
        }
    }
}
`,
    );

    const res = await scanRepository(repo);
    const symId = "EventPublisher.cs::EventPublisher.DispatchAsync";
    const nodes = res.callGraph.logic_by_symbol[symId] ?? [];
    const tryNode = nodes.find((n) => n.kind === "try");
    expect(tryNode).toBeDefined();
    // Bare `throw;` inside catch block must NOT emit a noisy `throw` logic node
    expect(tryNode?.else ?? []).toHaveLength(0);
    // All three publish verbs emit publish logic nodes
    const publishNodes = (tryNode?.then ?? []).filter((n) => n.kind === "publish");
    expect(publishNodes.length).toBeGreaterThanOrEqual(3);
    // Azure EventGrid client publish also emits a topic surface
    expect(res.inventory.surfaces.some((s) => s.kind === "topic" && s.extractor === "azure-eventgrid")).toBe(true);
  });

  it("extracts compact declaration signatures and supports incremental call-graph reuse for unchanged files", async () => {
    const repo = makeTmpDir();
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "inc-test" }));
    fs.writeFileSync(
      path.join(repo, "src/math.ts"),
      `export function computeTotal(price: number, qty: number): number {\n  return price * qty;\n}\n`,
    );
    fs.writeFileSync(
      path.join(repo, "src/checkout.ts"),
      `import { computeTotal } from "./math";\nexport function checkout(price: number): number {\n  return computeTotal(price, 2);\n}\n`,
    );

    const first = await scanRepository(repo);
    const mathSym = first.callGraph.symbols.find((s) => s.name === "computeTotal");
    expect(mathSym?.signature).toContain("export function computeTotal(price: number, qty: number): number");

    // Modify only src/checkout.ts and run incremental scan passing previousCallGraph + changedFiles
    fs.writeFileSync(
      path.join(repo, "src/checkout.ts"),
      `import { computeTotal } from "./math";\nexport function checkout(price: number, qty: number): number {\n  return computeTotal(price, qty);\n}\n`,
    );
    const second = await scanRepository(repo, {
      incrementalCallGraph: {
        previousCallGraph: first.callGraph,
        changedFiles: new Set(["src/checkout.ts"]),
      },
    });

    // Unchanged file symbol & signature preserved
    const preservedMath = second.callGraph.symbols.find((s) => s.name === "computeTotal");
    expect(preservedMath?.signature).toBe(mathSym?.signature);

    // Changed file signature updated and cross-file edge still resolved
    const updatedCheckout = second.callGraph.symbols.find((s) => s.name === "checkout");
    expect(updatedCheckout?.signature).toContain("qty: number");
    expect(second.callGraph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from_symbol: "src/checkout.ts::checkout",
          to_symbol: "src/math.ts::computeTotal",
        }),
      ]),
    );
  });
});
