import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createMcpHandler,
  MAX_MCP_OUTPUT_CHARS,
  MCP_TOOLS,
  truncateToolOutput,
  type JsonRpcResponse,
} from "../src/mcp.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const CLI_ENTRY = path.join(REPO_ROOT, "packages/cli/src/index.ts");
const EXAMPLE_ACME_DIR = path.join(REPO_ROOT, "examples/acme-studios");
const TSX_LOADER = createRequire(import.meta.url).resolve("tsx");

function parseToolText(res: JsonRpcResponse | null): { text: string; isError?: boolean; json?: Record<string, unknown> } {
  expect(res).not.toBeNull();
  expect(res!.error).toBeUndefined();
  const result = res!.result as { content: Array<{ type: string; text: string }>; isError?: boolean };
  expect(result.content).toHaveLength(1);
  const text = result.content[0]!.text;
  let json: Record<string, unknown> | undefined;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Non-JSON error or truncated text
  }
  return { text, isError: result.isError, json };
}

describe("groundwork mcp server", () => {
  const handle = createMcpHandler({
    groundworkRoot: REPO_ROOT,
    defaultWorkspace: EXAMPLE_ACME_DIR,
    version: "0.1.0-test",
  });

  afterAll(() => {
    handle.dispose();
  });

  it("handles MCP handshake, ping, notifications, and tools/list", () => {
    const init = handle({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(init?.result).toMatchObject({
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "groundwork", version: "0.1.0-test" },
    });

    expect(handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect(handle({ jsonrpc: "2.0", id: 2, method: "ping" })?.result).toEqual({});

    const list = handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    const tools = (list?.result as { tools: typeof MCP_TOOLS }).tools;
    expect(tools.map((t) => t.name)).toEqual([
      "groundwork_list_workspaces",
      "groundwork_overview",
      "groundwork_find",
      "groundwork_explore",
      "groundwork_symbol",
      "groundwork_impact",
      "groundwork_trace",
      "groundwork_gaps",
      "groundwork_sql",
    ]);

    const unknownMethod = handle({ jsonrpc: "2.0", id: 4, method: "resources/list" });
    expect(unknownMethod?.error?.code).toBe(-32601);
  });

  it("lists discovered workspaces in Markdown by default and JSON when requested", () => {
    const mdRes = handle({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "groundwork_list_workspaces", arguments: {} },
    });
    const mdParsed = parseToolText(mdRes);
    expect(mdParsed.isError).toBeUndefined();
    expect(mdParsed.text).toContain("# GroundWork Workspaces");
    expect(mdParsed.text).toContain("workspace:acme-studios");

    const jsonRes = handle({
      jsonrpc: "2.0",
      id: 101,
      method: "tools/call",
      params: { name: "groundwork_list_workspaces", arguments: { format: "json" } },
    });
    const jsonParsed = parseToolText(jsonRes);
    expect(jsonParsed.isError).toBeUndefined();
    const workspaces = jsonParsed.json?.workspaces as Array<{ id: string }>;
    expect(workspaces.some((w) => w.id === "workspace:acme-studios")).toBe(true);
  });

  it("returns a compact 1-call bird's-eye overview for acme-studios", () => {
    const mdRes = handle({
      jsonrpc: "2.0",
      id: 105,
      method: "tools/call",
      params: { name: "groundwork_overview", arguments: {} },
    });
    const mdParsed = parseToolText(mdRes);
    expect(mdParsed.isError).toBeUndefined();
    expect(mdParsed.text).toContain("# Workspace Overview");
    expect(mdParsed.text).toContain("## Systems");
    expect(mdParsed.text.length).toBeLessThanOrEqual(MAX_MCP_OUTPUT_CHARS);

    const jsonRes = handle({
      jsonrpc: "2.0",
      id: 106,
      method: "tools/call",
      params: { name: "groundwork_overview", arguments: { format: "json" } },
    });
    const jsonParsed = parseToolText(jsonRes);
    expect(jsonParsed.isError).toBeUndefined();
    expect((jsonParsed.json?.systems as unknown[]).length).toBeGreaterThan(0);
  });

  it("supports find, explore (id, batch ids, query), impact (single & batch), trace, gaps, and sql against acme-studios", () => {
    // 1. Find (JSON + Markdown)
    const findRes = handle({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "groundwork_find", arguments: { query: "checkout", limit: 10, format: "json" } },
    });
    const findParsed = parseToolText(findRes);
    expect(findParsed.isError).toBeUndefined();
    const hits = findParsed.json?.hits as Array<{ id: string; kind: string }>;
    expect(hits.length).toBeGreaterThan(0);
    const targetId = hits[0]!.id;
    const secondId = hits[1]?.id ?? targetId;

    const findMd = parseToolText(
      handle({
        jsonrpc: "2.0",
        id: 110,
        method: "tools/call",
        params: { name: "groundwork_find", arguments: { query: "checkout", limit: 5 } },
      }),
    );
    expect(findMd.text).toContain('# Search: "checkout"');
    expect(findMd.text).toContain(targetId);

    // 2. Explore by exact ID (Markdown default + JSON)
    const exploreMd = parseToolText(
      handle({
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "groundwork_explore", arguments: { id: targetId, focus: "all", budget: 2000 } },
      }),
    );
    expect(exploreMd.isError).toBeUndefined();
    expect(exploreMd.text).toContain(targetId);
    expect(exploreMd.text.length).toBeLessThanOrEqual(MAX_MCP_OUTPUT_CHARS);

    const exploreJson = parseToolText(
      handle({
        jsonrpc: "2.0",
        id: 121,
        method: "tools/call",
        params: { name: "groundwork_explore", arguments: { id: targetId, format: "json", budget: 2000 } },
      }),
    );
    expect((exploreJson.json?.entity as { id: string }).id).toBe(targetId);
    // Markdown should be noticeably more compact than full JSON
    expect(exploreMd.text.length).toBeLessThan(exploreJson.text.length);

    // 2b. Batch explore via ids[]
    const batchExplore = parseToolText(
      handle({
        jsonrpc: "2.0",
        id: 122,
        method: "tools/call",
        params: { name: "groundwork_explore", arguments: { ids: [targetId, secondId], include_source: false } },
      }),
    );
    expect(batchExplore.isError).toBeUndefined();
    expect(batchExplore.text).toContain(targetId);
    expect(batchExplore.text).toContain(secondId);

    // 3. Explore by free-text query
    const exploreByQuery = handle({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: { name: "groundwork_explore", arguments: { query: "checkout", include_source: false, format: "json" } },
    });
    const queryParsed = parseToolText(exploreByQuery);
    expect(queryParsed.isError).toBeUndefined();
    expect(queryParsed.json?.resolved_from_query).toBe("checkout");

    // 4. Impact (single + batch)
    const impactRes = handle({
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: { name: "groundwork_impact", arguments: { id: targetId, direction: "both", depth: 3, format: "json" } },
    });
    const impactParsed = parseToolText(impactRes);
    expect(impactParsed.isError).toBeUndefined();
    expect(Array.isArray(impactParsed.json?.impacted)).toBe(true);

    const batchImpact = parseToolText(
      handle({
        jsonrpc: "2.0",
        id: 141,
        method: "tools/call",
        params: { name: "groundwork_impact", arguments: { ids: [targetId, secondId], depth: 2 } },
      }),
    );
    expect(batchImpact.isError).toBeUndefined();
    expect(batchImpact.text).toContain("# Blast Radius:");

    // 5. Trace
    const traceRes = handle({
      jsonrpc: "2.0",
      id: 15,
      method: "tools/call",
      params: { name: "groundwork_trace", arguments: { from: targetId, max_depth: 4, format: "json" } },
    });
    const traceParsed = parseToolText(traceRes);
    expect(traceParsed.isError).toBeUndefined();
    expect(Array.isArray(traceParsed.json?.hops)).toBe(true);

    // 6. Gaps
    const gapsRes = handle({
      jsonrpc: "2.0",
      id: 16,
      method: "tools/call",
      params: { name: "groundwork_gaps", arguments: { limit: 10, format: "json" } },
    });
    const gapsParsed = parseToolText(gapsRes);
    expect(gapsParsed.isError).toBeUndefined();
    expect(gapsParsed.json?.summary).toBeDefined();

    // 7. SQL schema + SELECT (Markdown table + JSON)
    const schemaRes = handle({
      jsonrpc: "2.0",
      id: 17,
      method: "tools/call",
      params: { name: "groundwork_sql", arguments: { schema: true, format: "json" } },
    });
    const schemaParsed = parseToolText(schemaRes);
    expect(schemaParsed.isError).toBeUndefined();
    const tableNames = (schemaParsed.json?.tables as Array<{ name: string }>).map((t) => t.name);
    expect(tableNames).toContain("entities");
    expect(tableNames).toContain("code_symbols");
    expect(tableNames).toContain("code_edges");

    const sqlRes = handle({
      jsonrpc: "2.0",
      id: 18,
      method: "tools/call",
      params: { name: "groundwork_sql", arguments: { sql: "SELECT id, kind FROM entities LIMIT 3", format: "json" } },
    });
    const sqlParsed = parseToolText(sqlRes);
    expect(sqlParsed.isError).toBeUndefined();
    expect((sqlParsed.json?.rows as unknown[]).length).toBe(3);

    const sqlMd = parseToolText(
      handle({
        jsonrpc: "2.0",
        id: 181,
        method: "tools/call",
        params: { name: "groundwork_sql", arguments: { sql: "SELECT id, kind FROM entities LIMIT 2" } },
      }),
    );
    expect(sqlMd.text).toContain("| id | kind |");

    // 8. Unknown tool returns structured tool error (not crash)
    const badTool = handle({
      jsonrpc: "2.0",
      id: 19,
      method: "tools/call",
      params: { name: "groundwork_nope", arguments: {} },
    });
    const badParsed = parseToolText(badTool);
    expect(badParsed.isError).toBe(true);
    expect(badParsed.text).toContain("Unknown tool");
  });

  it("caps oversized tool output at the configured max character budget", () => {
    const big = "x".repeat(30_000);
    const capped = truncateToolOutput(big, 24_000);
    expect(capped.length).toBeLessThanOrEqual(24_000);
    expect(capped).toContain("Output truncated at 24000 chars");
  });

  describe("source slicing with local repo checkout", () => {
    let tmpDir: string;

    beforeAll(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-mcp-slice-"));
      const repoDir = path.join(tmpDir, "repo-a");
      fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(repoDir, "src", "orders.ts"),
        [
          "export function createOrder(id: string) {",
          "  if (!id) throw new Error('missing id');",
          "  return { id, status: 'created' };",
          "}",
        ].join("\n"),
        "utf8",
      );

      const wsDir = path.join(tmpDir, "ws");
      fs.mkdirSync(path.join(wsDir, "systems", "orders", "components", "api"), { recursive: true });
      fs.writeFileSync(
        path.join(wsDir, "workspace.yaml"),
        [
          "schema_version: 1",
          "id: workspace:slice-test",
          "name: Slice Test",
          "repos:",
          "  orders-repo:",
          `    path: ${JSON.stringify(repoDir)}`,
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(wsDir, "systems", "orders", "system.yaml"),
        [
          "schema_version: 1",
          "id: system:orders",
          "name: Orders",
          "domain: domain:commerce",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(wsDir, "systems", "orders", "components", "api", "component.yaml"),
        [
          "schema_version: 1",
          "id: component:orders/api",
          "name: Orders API",
          "kind: service",
          "system: system:orders",
          "does: Handles order creation.",
          "cites:",
          "  - orders-repo:src/orders.ts#L1-4 [createOrder]",
        ].join("\n"),
        "utf8",
      );
      fs.mkdirSync(path.join(wsDir, "evidence", "orders-repo"), { recursive: true });
      fs.writeFileSync(
        path.join(wsDir, "evidence", "orders-repo", "repository.json"),
        JSON.stringify({
          schema_version: 1,
          repo_name: "orders-repo",
          commit: "abcdef1234567",
          scanned_at: new Date().toISOString(),
          scanner_version: "0.1.0",
          package_roots: ["."],
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(wsDir, "evidence", "orders-repo", "call-graph.json"),
        JSON.stringify(
          {
            schema_version: 1,
            repo_name: "orders-repo",
            commit: "abcdef1234567",
            scanned_at: new Date().toISOString(),
            symbols: [
              {
                id: "src/orders.ts::createOrder",
                name: "createOrder",
                kind: "function",
                signature: "export function createOrder(id: string)",
                file: "src/orders.ts",
                package_root: ".",
                lines: [1, 4],
                exported: true,
              },
              {
                id: "src/routes.ts::postOrder",
                name: "postOrder",
                kind: "function",
                signature: "export function postOrder()",
                file: "src/routes.ts",
                package_root: ".",
                lines: [1, 3],
                exported: true,
              },
            ],
            edges: [
              {
                from_symbol: "src/routes.ts::postOrder",
                to_name: "createOrder",
                to_symbol: "src/orders.ts::createOrder",
                file: "src/routes.ts",
                line: 2,
                resolved_via: "import",
              },
            ],
            wrappers: [],
            logic_by_symbol: {},
          },
          null,
          2,
        ),
        "utf8",
      );
    });

    afterAll(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("attaches line-numbered source slices for cited local files and supports groundwork_symbol", () => {
      const wsDir = path.join(tmpDir, "ws");
      const localHandle = createMcpHandler({
        groundworkRoot: REPO_ROOT,
        defaultWorkspace: wsDir,
        version: "0.1.0-test",
      });

      try {
        const res = localHandle({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "groundwork_explore",
            arguments: { id: "component:orders/api", include_source: true, format: "json" },
          },
        });
        const parsed = parseToolText(res);
        expect(parsed.isError).toBeUndefined();
        const slices = parsed.json?.source_slices as Array<{ citation: string; content: string }>;
        expect(slices).toHaveLength(1);
        expect(slices[0]!.citation).toBe("orders-repo:src/orders.ts#L1-4");
        expect(slices[0]!.content).toContain("1\texport function createOrder");
        expect(slices[0]!.content).toContain("3\t  return { id, status: 'created' };");

        // Unified find returns both architecture hits AND code symbols
        const findUnified = parseToolText(
          localHandle({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "groundwork_find", arguments: { query: "createOrder" } },
          }),
        );
        expect(findUnified.isError).toBeUndefined();
        expect(findUnified.text).toContain("## Code Symbol Matches");
        expect(findUnified.text).toContain("createOrder");

        // groundwork_symbol returns signature, Called By, and cat -n source slice
        const symMd = parseToolText(
          localHandle({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "groundwork_symbol", arguments: { query: "createOrder" } },
          }),
        );
        expect(symMd.isError).toBeUndefined();
        expect(symMd.text).toContain("export function createOrder(id: string)");
        expect(symMd.text).toContain("## Called By");
        expect(symMd.text).toContain("postOrder");
        expect(symMd.text).toContain("1\texport function createOrder");
      } finally {
        localHandle.dispose();
      }
    });
  });

  it("speaks newline-delimited JSON-RPC over stdio when launched via CLI", async () => {
    const child = spawn(
      process.execPath,
      ["--import", TSX_LOADER, CLI_ENTRY, "mcp", "--workspace", EXAMPLE_ACME_DIR],
      { cwd: REPO_ROOT, stdio: ["pipe", "pipe", "pipe"] },
    );

    const responses: JsonRpcResponse[] = [];
    const done = new Promise<void>((resolve, reject) => {
      let buf = "";
      child.stdout.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          responses.push(JSON.parse(line) as JsonRpcResponse);
          if (responses.length === 2) resolve();
        }
      });
      child.on("error", reject);
      setTimeout(() => reject(new Error("Timed out waiting for MCP stdio responses")), 10_000);
    });

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);

    try {
      await done;
      expect(responses[0]?.id).toBe(1);
      expect((responses[0]?.result as { serverInfo: { name: string } }).serverInfo.name).toBe("groundwork");
      expect(responses[1]?.id).toBe(2);
      expect((responses[1]?.result as { tools: unknown[] }).tools).toHaveLength(MCP_TOOLS.length);
    } finally {
      child.stdin.end();
      child.kill();
    }
  }, 15_000);
});
