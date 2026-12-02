import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanRepository } from "@groundwork/scanner";
import {
  buildIndex,
  checkWorkspaceRepos,
  loadSpace,
  refreshWorkspaceRepos,
  syncSpaceFromEvidence,
} from "../src/index.js";

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-core-cg-"));
  tmpDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("call-graph handler synthesis, reachability verification, and repo refresh", () => {
  it("synthesizes cross-file handler logic + shared procedures and verifies step reachability", async () => {
    const root = makeTmpDir();
    const repoDir = path.join(root, "orders-repo");
    const wsDir = path.join(root, "ws");

    // 1. Create a Next.js repo with a shared service calling a wrapper HTTP client
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "app/api/orders"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "app/api/quotes"), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, "package.json"),
      JSON.stringify({ name: "orders-api", dependencies: { next: "15.0.0" } }),
    );
    fs.writeFileSync(
      path.join(repoDir, "src/client.ts"),
      `export async function apiGet(path: string) { return fetch(process.env.BASE + path); }\n`,
    );
    fs.writeFileSync(
      path.join(repoDir, "src/pricing.ts"),
      `import { apiGet } from "./client";\nexport async function lookupPrice(sku: string) { return apiGet(\`/v1/prices/\${sku}\`); }\n`,
    );
    fs.writeFileSync(
      path.join(repoDir, "app/api/orders/route.ts"),
      `import { NextResponse } from "next/server";
import { lookupPrice } from "../../../src/pricing";
export async function POST() {
  const p = await lookupPrice("x");
  if (!p) {
    return NextResponse.json({ error: "missing" }, { status: 404 });
  }
  return NextResponse.json(p, { status: 201 });
}\n`,
    );
    fs.writeFileSync(
      path.join(repoDir, "app/api/quotes/route.ts"),
      `import { NextResponse } from "next/server";
import { lookupPrice } from "../../../src/pricing";
export async function GET() {
  const p = await lookupPrice("y");
  return NextResponse.json(p, { status: 200 });
}\n`,
    );

    // 2. Create workspace with pricing-api target + orders-api caller
    fs.mkdirSync(path.join(wsDir, "systems/commerce/components/orders-api"), { recursive: true });
    fs.mkdirSync(path.join(wsDir, "systems/commerce/components/pricing-api"), { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, "workspace.yaml"),
      `schema_version: 1\nid: workspace:demo\nname: Demo\nrepos:\n  orders-repo:\n    path: ../orders-repo\n    default_branch: main\n`,
    );
    fs.writeFileSync(
      path.join(wsDir, "systems/commerce/system.yaml"),
      `id: commerce\nname: Commerce\nhomes:\n  orders-repo:\n    repo: orders-repo\n`,
    );
    fs.writeFileSync(
      path.join(wsDir, "systems/commerce/components/orders-api/component.yaml"),
      `id: orders-api\nname: Orders API\nkind: service\ndepth: full\nhome: orders-repo\ndoes: Manages orders and quotes.\n`,
    );
    fs.writeFileSync(
      path.join(wsDir, "systems/commerce/components/pricing-api/component.yaml"),
      `id: pricing-api\nname: Pricing API\nkind: service\ndepth: contract-only\ndoes: Serves product prices.\n`,
    );
    fs.writeFileSync(
      path.join(wsDir, "systems/commerce/components/pricing-api/contracts.yaml"),
      `interfaces:
  - id: rest-v1
    kind: rest
    entries:
      - id: get-price
        method: GET
        path: /v1/prices/{sku}
      - id: delete-price
        method: DELETE
        path: /v1/prices/{sku}
`,
    );

    // Scan orders-repo into evidence/orders-repo
    await scanRepository(repoDir, { outDir: path.join(wsDir, "evidence/orders-repo") });

    // 3. Deterministic sync should promote triggers, lift lookupPrice into procedures.yaml, and wire call + failures
    const spaceBefore = loadSpace(wsDir);
    const syncRes = syncSpaceFromEvidence(spaceBefore, { write: true });
    expect(syncRes.find((r) => r.component_id === "service:orders-api")?.handlers_created).toBe(2);

    const procPath = path.join(wsDir, "systems/commerce/components/orders-api/handlers/procedures.yaml");
    expect(fs.existsSync(procPath)).toBe(true);
    const procYaml = fs.readFileSync(procPath, "utf8");
    expect(procYaml).toContain("endpoint:pricing-api/get-price");

    const spaceAfter = loadSpace(wsDir);
    const idxClean = buildIndex(spaceAfter);
    // Zero unmodeled_connection errors AND zero unreachable_step_effect warnings!
    expect(idxClean.problems.filter((p) => p.code === "unmodeled_connection")).toHaveLength(0);
    expect(idxClean.problems.filter((p) => p.code === "unreachable_step_effect")).toHaveLength(0);

    // 4. Inject an unreachable call into one handler -> reachability verifier must flag it
    const ordersHandlerPath = path.join(wsDir, "systems/commerce/components/orders-api/handlers/orders.yaml");
    const rawHandler = fs.readFileSync(ordersHandlerPath, "utf8");
    fs.writeFileSync(
      ordersHandlerPath,
      rawHandler.replace(
        "steps:",
        "steps:\n      - id: bogus-delete\n        say: Bogus call\n        call: endpoint:pricing-api/delete-price",
      ),
    );
    const spaceTampered = loadSpace(wsDir);
    const idxTampered = buildIndex(spaceTampered);
    expect(idxTampered.problems.some((p) => p.code === "unreachable_step_effect")).toBe(true);
  });

  it("checks imported repo HEAD on default branch and selectively refreshes stale repos", async () => {
    const root = makeTmpDir();
    const repoDir = path.join(root, "svc-a");
    const wsDir = path.join(root, "ws");

    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(wsDir, { recursive: true });
    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.email", "test@example.com"]);
    git(repoDir, ["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(repoDir, "package.json"), JSON.stringify({ name: "svc-a" }));
    fs.writeFileSync(path.join(repoDir, "index.ts"), "export function hello() { return 1; }\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "initial"]);

    fs.writeFileSync(
      path.join(wsDir, "workspace.yaml"),
      `schema_version: 1\nid: workspace:fresh\nname: Fresh\nrepos:\n  svc-a:\n    path: ../svc-a\n    default_branch: main\n`,
    );

    // Unscanned initially
    const s0 = loadSpace(wsDir);
    const st0 = checkWorkspaceRepos(s0);
    expect(st0).toHaveLength(1);
    expect(st0[0]?.status).toBe("unscanned");

    // Refresh scans it
    const r1 = await refreshWorkspaceRepos(s0);
    expect(r1.rescanned).toBe(1);
    expect(fs.existsSync(path.join(wsDir, "evidence/svc-a/call-graph.json"))).toBe(true);

    // Up to date right after refresh
    const s1 = loadSpace(wsDir);
    const st1 = checkWorkspaceRepos(s1);
    expect(st1[0]?.status).toBe("up_to_date");

    // Subsequent refresh skips it
    const rSkip = await refreshWorkspaceRepos(s1);
    expect(rSkip.rescanned).toBe(0);
    expect(rSkip.skipped).toBe(1);

    // New commit on main makes it stale
    fs.writeFileSync(path.join(repoDir, "index.ts"), "export function hello() { return 2; }\n");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "bump"]);

    const st2 = checkWorkspaceRepos(s1);
    expect(st2[0]?.status).toBe("stale");
    expect(st2[0]?.commits_behind_local).toBe(1);
    expect(st2[0]?.changed_files_count).toBe(1);

    // Refresh updates evidence to the new HEAD
    const r2 = await refreshWorkspaceRepos(s1);
    expect(r2.rescanned).toBe(1);
    const s2 = loadSpace(wsDir);
    const st3 = checkWorkspaceRepos(s2);
    expect(st3[0]?.status).toBe("up_to_date");
  });
});
