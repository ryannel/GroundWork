import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { serializeSpace, startServer } from "../src/server.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const CLI_ENTRY = path.join(REPO_ROOT, "packages/cli/src/index.ts");
const TSX_BIN = path.join(REPO_ROOT, "node_modules/.bin/tsx");

function runCli(args: string[], cwd: string): { status: number; stdout: string; stderr: string } {
  const res = spawnSync(TSX_BIN, [CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env },
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function makeRevisionFixture(): { root: string; wsDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cap-rev-cli-"));
  const wsDir = path.join(root, "workspaces", "acme");
  fs.mkdirSync(path.join(wsDir, "initiatives", "growth"), { recursive: true });
  fs.mkdirSync(path.join(wsDir, "capabilities", "checkout", "design", "prototypes"), { recursive: true });
  fs.mkdirSync(path.join(wsDir, "capabilities", "checkout", "assets"), { recursive: true });
  fs.mkdirSync(path.join(wsDir, "capabilities", "checkout", "delivery"), { recursive: true });

  fs.writeFileSync(
    path.join(wsDir, "workspace.yaml"),
    `schema_version: 1
id: workspace:acme
name: Acme Workspace
github:
  repo: acme/groundwork-ws
ui_url: https://studio.acme.dev
repos: {}
`,
  );

  fs.writeFileSync(
    path.join(wsDir, "initiatives", "growth", "initiative.yaml"),
    `schema_version: 2
id: initiative:growth
title: Growth Initiative
summary: Improve checkout conversion
outcomes:
  - Higher conversion
capabilities:
  - capability: capability:checkout
    role: Core checkout
`,
  );

  fs.writeFileSync(
    path.join(wsDir, "capabilities", "checkout", "capability.yaml"),
    `schema_version: 2
id: capability:checkout
initiative: initiative:growth
title: Express Checkout
posture: shaping
approach:
  disposition: build
  rationale: Core revenue flow
brief:
  problem: Checkout has too many steps
decisions:
  - id: dec:pay-1
    title: Use Stripe Checkout
    status: accepted
    choice: Stripe Elements
`,
  );

  fs.writeFileSync(
    path.join(wsDir, "capabilities", "checkout", "design", "design.yaml"),
    `schema_version: 2
mode: ui
screens:
  - screen: screen:checkout
    change_kind: modified
    medium:
      kind: html-mockup
      path: prototypes/checkout.html
    summary: Express checkout screen
    states:
      - default
`,
  );

  fs.writeFileSync(
    path.join(wsDir, "capabilities", "checkout", "design", "prototypes", "checkout.html"),
    `<!doctype html><html><head><title>Checkout v1</title></head><body><h1>Accepted Checkout</h1></body></html>`,
  );

  fs.writeFileSync(
    path.join(wsDir, "capabilities", "checkout", "assets", "shared-logo.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );

  fs.writeFileSync(
    path.join(wsDir, "capabilities", "checkout", "delivery", "delivery.yaml"),
    `schema_version: 2
milestones:
  - id: m1
    name: M1
changes:
  - id: change:checkout-api
    title: Checkout API
    target: service:checkout
    milestone: m1
`,
  );

  return { root, wsDir };
}

async function fetchJson(
  port: number,
  urlPath: string,
  init?: RequestInit,
): Promise<{ status: number; headers: Headers; body: unknown; text: string }> {
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, init);
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: res.status, headers: res.headers, body, text };
}

describe("capability revision CLI & server API", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it("runs propose -> revisions -> list -> diff -> check -> reject and accept lifecycle via CLI", () => {
    const { root, wsDir } = makeRevisionFixture();
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));

    // 1. Propose revision (offline)
    const prop = runCli(
      [
        "capability",
        "propose",
        "checkout",
        "add-apple-pay",
        "--summary",
        "Add Apple Pay express button",
        "--issue",
        "42",
        "--author",
        "Alice",
        "--workspace",
        "workspace:acme",
      ],
      root,
    );
    expect(prop.status).toBe(0);
    expect(prop.stdout).toContain("Edit ONLY files under capabilities/checkout/revisions/add-apple-pay/");

    // Edit revision's capability.yaml & HTML mockup
    const revCapPath = path.join(wsDir, "capabilities", "checkout", "revisions", "add-apple-pay", "capability.yaml");
    const revYaml = fs.readFileSync(revCapPath, "utf8");
    fs.writeFileSync(
      revCapPath,
      revYaml.replace("Checkout has too many steps", "Checkout needs one-tap Apple Pay"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(wsDir, "capabilities", "checkout", "revisions", "add-apple-pay", "design", "prototypes", "checkout.html"),
      `<!doctype html><html><head><title>Checkout v2</title></head><body><h1>Apple Pay Checkout</h1></body></html>`,
      "utf8",
    );

    // 2. capability list shows "· 1 in_review"
    const listRes = runCli(["capability", "list", "--workspace", "workspace:acme"], root);
    expect(listRes.status).toBe(0);
    expect(listRes.stdout).toContain("· 1 in_review");

    // 3. capability revisions lists accepted + in_review with up-to-date and issue
    const revsRes = runCli(["capability", "revisions", "checkout", "--workspace", "workspace:acme"], root);
    expect(revsRes.status).toBe(0);
    expect(revsRes.stdout).toContain("initial [accepted]");
    expect(revsRes.stdout).toContain("add-apple-pay [in_review] up-to-date");
    expect(revsRes.stdout).toContain("42");

    // 4. capability diff --format markdown emits Refs #42 and changed tabs
    const diffMd = runCli(
      ["capability", "diff", "checkout", "--rev", "add-apple-pay", "--format", "markdown", "--workspace", "workspace:acme"],
      root,
    );
    expect(diffMd.status).toBe(0);
    expect(diffMd.stdout).toContain("Refs #42");
    expect(diffMd.stdout).toContain("studio.acme.dev/capabilities/checkout?rev=add-apple-pay");
    expect(diffMd.stdout).toContain("### Brief");
    expect(diffMd.stdout).toContain("HTML mockup changed");

    // 5. capability diff --json
    const diffJson = runCli(
      ["capability", "diff", "checkout", "--rev", "add-apple-pay", "--json", "--workspace", "workspace:acme"],
      root,
    );
    expect(diffJson.status).toBe(0);
    const parsedDiff = JSON.parse(diffJson.stdout) as {
      revision_id: string;
      diff: { summary: { changed_tabs: string[]; total_changes: number } };
    };
    expect(parsedDiff.revision_id).toBe("add-apple-pay");
    expect(parsedDiff.diff.summary.changed_tabs).toContain("brief");
    expect(parsedDiff.diff.summary.changed_tabs).toContain("design");

    // 6. capability check --rev add-apple-pay passes
    const checkRev = runCli(
      ["capability", "check", "checkout", "--rev", "add-apple-pay", "--workspace", "workspace:acme", "--json"],
      root,
    );
    expect(checkRev.status).toBe(0);
    const parsedCheckRev = JSON.parse(checkRev.stdout) as { passed: boolean; revisions: Array<{ revision_id: string }> };
    expect(parsedCheckRev.passed).toBe(true);
    expect(parsedCheckRev.revisions[0]?.revision_id).toBe("add-apple-pay");

    // 7. Propose a second revision and reject it
    const prop2 = runCli(
      [
        "capability",
        "propose",
        "checkout",
        "crypto-pay",
        "--summary",
        "Add crypto checkout",
        "--author",
        "Bob",
        "--workspace",
        "workspace:acme",
      ],
      root,
    );
    expect(prop2.status).toBe(0);

    const rejectDry = runCli(
      [
        "capability",
        "reject",
        "checkout",
        "crypto-pay",
        "--note",
        "Out of scope for Q2",
        "--dry-run",
        "--workspace",
        "workspace:acme",
        "--json",
      ],
      root,
    );
    expect(rejectDry.status).toBe(0);
    expect((JSON.parse(rejectDry.stdout) as { dry_run: boolean }).dry_run).toBe(true);

    const rejectRes = runCli(
      [
        "capability",
        "reject",
        "checkout",
        "crypto-pay",
        "--note",
        "Out of scope for Q2",
        "--workspace",
        "workspace:acme",
        "--json",
      ],
      root,
    );
    expect(rejectRes.status).toBe(0);
    expect((JSON.parse(rejectRes.stdout) as { status: string }).status).toBe("rejected");

    // 8. Accept add-apple-pay (dry-run then real)
    const acceptDry = runCli(
      [
        "capability",
        "accept",
        "checkout",
        "add-apple-pay",
        "--note",
        "LGTM",
        "--dry-run",
        "--workspace",
        "workspace:acme",
        "--json",
      ],
      root,
    );
    expect(acceptDry.status).toBe(0);
    expect((JSON.parse(acceptDry.stdout) as { dry_run: boolean; seq: number }).dry_run).toBe(true);

    const acceptRes = runCli(
      [
        "capability",
        "accept",
        "checkout",
        "add-apple-pay",
        "--note",
        "LGTM",
        "--workspace",
        "workspace:acme",
        "--json",
      ],
      root,
    );
    expect(acceptRes.status).toBe(0);
    const acceptParsed = JSON.parse(acceptRes.stdout) as { seq: number; archived_root_rev_id: string };
    expect(acceptParsed.seq).toBe(1);
    expect(acceptParsed.archived_root_rev_id).toBe("initial");

    // Verify accepted root updated and old root archived
    const revsAfter = runCli(["capability", "revisions", "checkout", "--workspace", "workspace:acme", "--json"], root);
    expect(revsAfter.status).toBe(0);
    const revsAfterParsed = JSON.parse(revsAfter.stdout) as {
      accepted: { id: string; seq: number };
      revisions: Array<{ id: string; status: string }>;
    };
    expect(revsAfterParsed.accepted.id).toBe("add-apple-pay");
    expect(revsAfterParsed.accepted.seq).toBe(1);
    expect(revsAfterParsed.revisions.some((r) => r.id === "initial" && r.status === "superseded")).toBe(true);
    expect(revsAfterParsed.revisions.some((r) => r.id === "crypto-pay" && r.status === "rejected")).toBe(true);
  }, 30_000);

  it("detects unintended root edits during proposal in capability check and supports rebase", () => {
    const { root, wsDir } = makeRevisionFixture();
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));

    // Initialize git repo inside wsDir so git status detects changed files
    execFileSync("git", ["init"], { cwd: wsDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@acme.dev"], { cwd: wsDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: wsDir, stdio: "ignore" });
    execFileSync("git", ["add", "."], { cwd: wsDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: wsDir, stdio: "ignore" });

    // Propose a revision
    expect(
      runCli(
        ["capability", "propose", "checkout", "rev-a", "--summary", "Proposal A", "--workspace", "workspace:acme"],
        root,
      ).status,
    ).toBe(0);

    // Edit BOTH the revision AND the accepted root -> capability check should fail with unintended_root_edit_during_proposal
    const rootCapPath = path.join(wsDir, "capabilities", "checkout", "capability.yaml");
    const origRootYaml = fs.readFileSync(rootCapPath, "utf8");
    fs.writeFileSync(rootCapPath, origRootYaml + "\n# accidental root edit\n", "utf8");

    const checkFail = runCli(["capability", "check", "checkout", "--workspace", "workspace:acme", "--json"], root);
    expect(checkFail.status).toBe(1);
    const checkFailJson = JSON.parse(checkFail.stdout) as {
      passed: boolean;
      root_edit_findings: Array<{ code: string }>;
    };
    expect(checkFailJson.passed).toBe(false);
    expect(checkFailJson.root_edit_findings.some((f) => f.code === "unintended_root_edit_during_proposal")).toBe(true);

    // Restore root, commit rev-a, then test rebase when already up-to-date
    fs.writeFileSync(rootCapPath, origRootYaml, "utf8");
    const rebaseUpToDate = runCli(
      ["capability", "rebase", "checkout", "rev-a", "--workspace", "workspace:acme", "--json"],
      root,
    );
    expect(rebaseUpToDate.status).toBe(0);
    expect((JSON.parse(rebaseUpToDate.stdout) as { already_up_to_date: boolean }).already_up_to_date).toBe(true);
  });

  it("evaluates in_review revisions in workspace check without failing accepted root on revision errors", () => {
    const { root, wsDir } = makeRevisionFixture();
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));

    // Propose a revision and corrupt its base_rev_id so the in_review revision fails while accepted root remains valid
    expect(
      runCli(
        ["capability", "propose", "checkout", "broken-rev", "--summary", "Broken revision", "--workspace", "workspace:acme"],
        root,
      ).status,
    ).toBe(0);
    const revMetaPath = path.join(wsDir, "capabilities", "checkout", "revisions", "broken-rev", "revision.yaml");
    fs.writeFileSync(
      revMetaPath,
      fs.readFileSync(revMetaPath, "utf8").replace("base_rev_id: initial", "base_rev_id: unknown-rev-id"),
      "utf8",
    );

    const wsCheck = runCli(["workspace", "check", "workspace:acme", "--json"], root);
    expect(wsCheck.status).toBe(1);
    const parsed = JSON.parse(wsCheck.stdout) as {
      complete: boolean;
      capabilities: Array<{ slug: string; passed: boolean }>;
      capability_revisions: Array<{ revision_id: string; status: string; passed: boolean }>;
    };
    expect(parsed.complete).toBe(false);
    expect(parsed.capabilities.find((c) => c.slug === "checkout")?.passed).toBe(true);
    expect(parsed.capability_revisions.find((r) => r.revision_id === "broken-rev")?.passed).toBe(false);
  });

  it("serves lightweight revisions + github in /api/capabilities, lazy /api/capability-revision, and rev-scoped /api/prototype + /api/capability-asset", async () => {
    const { root, wsDir } = makeRevisionFixture();

    // Propose a revision and modify its HTML prototype + brief
    expect(
      runCli(
        [
          "capability",
          "propose",
          "checkout",
          "rev-ui",
          "--summary",
          "Redesign checkout button",
          "--issue",
          "99",
          "--author",
          "Dana",
          "--workspace",
          "workspace:acme",
        ],
        root,
      ).status,
    ).toBe(0);

    fs.writeFileSync(
      path.join(wsDir, "capabilities", "checkout", "revisions", "rev-ui", "design", "prototypes", "checkout.html"),
      `<!doctype html><html><head><title>Checkout Rev</title></head><body><h1>Revision Checkout</h1></body></html>`,
      "utf8",
    );

    // 1. Check serializeSpace payload shape
    const spacePayload = serializeSpace(root, "workspace:acme");
    expect(spacePayload.github).toEqual({
      repo: "acme/groundwork-ws",
      issues_url: "https://github.com/acme/groundwork-ws/issues",
      ui_url: "https://studio.acme.dev",
    });

    const cap = spacePayload.capabilities.find((c) => c.slug === "checkout")!;
    expect(cap.revisions).toHaveLength(1);
    expect(cap.revisions[0]?.id).toBe("rev-ui");
    expect(cap.revisions[0]?.changed_tabs).toContain("design");
    expect(cap.revisions[0]?.changed_count).toBeGreaterThan(0);
    // Ensure lightweight summary (no hydrated snapshot attached)
    expect("snapshot" in (cap.revisions[0] as unknown as Record<string, unknown>)).toBe(false);

    const initSummary = spacePayload.initiatives[0]?.capability_summaries[0];
    expect(initSummary?.in_review_count).toBe(1);
    expect(initSummary?.in_review_revisions).toEqual([
      {
        id: "rev-ui",
        summary: "Redesign checkout button",
        author: "Dana",
        is_stale: false,
        issue: "99",
      },
    ]);
    // Initiative KPIs stay strictly on accepted root
    expect(initSummary?.ready_changes).toBe(1);

    // Start HTTP server
    const server: http.Server = startServer({ groundworkRoot: root, port: 0 });
    cleanups.push(() => {
      server.close();
      fs.rmSync(root, { recursive: true, force: true });
    });
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once("listening", () => resolve());
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    // 1b. GET /api/capabilities returns lightweight capabilities payload without heavy evidence
    const capsApi = await fetchJson(port, `/api/capabilities?workspace=workspace:acme`);
    expect(capsApi.status).toBe(200);
    const capsData = capsApi.body as {
      github?: { repo?: string; issues_url?: string; ui_url?: string };
      capabilities: Array<{ slug: string; revisions: Array<{ id: string }> }>;
      initiatives: Array<{ capability_summaries: Array<{ in_review_count: number }> }>;
      evidence: Record<string, unknown>;
      component_code_info: Record<string, unknown>;
    };
    expect(capsData.github?.repo).toBe("acme/groundwork-ws");
    expect(capsData.capabilities.find((c) => c.slug === "checkout")?.revisions[0]?.id).toBe("rev-ui");
    expect(capsData.initiatives[0]?.capability_summaries[0]?.in_review_count).toBe(1);
    expect(Object.keys(capsData.evidence)).toHaveLength(0);
    expect(Object.keys(capsData.component_code_info)).toHaveLength(0);

    // 2. GET /api/capability-revision
    const revApi = await fetchJson(
      port,
      `/api/capability-revision?workspace=workspace:acme&capability=checkout&rev=rev-ui&against=base`,
    );
    expect(revApi.status).toBe(200);
    const revData = revApi.body as {
      revision: { id: string; status: string };
      capability: { slug: string; after_systems: unknown[]; after_edges: unknown[] };
      against_rev_id: string;
      against_label: string;
      diff: { summary: { changed_tabs: string[]; total_changes: number } };
    };
    expect(revData.revision.id).toBe("rev-ui");
    expect(revData.capability.slug).toBe("checkout");
    expect(Array.isArray(revData.capability.after_systems)).toBe(true);
    expect(revData.against_rev_id).toBe("initial");
    expect(revData.diff.summary.changed_tabs).toContain("design");

    // 3. /api/prototype?rev=rev-ui serves revision HTML while without rev serves accepted root HTML
    const rootProto = await fetchJson(
      port,
      `/api/prototype?workspace=workspace:acme&capability=checkout&file=prototypes/checkout.html`,
    );
    expect(rootProto.status).toBe(200);
    expect(rootProto.text).toContain("Accepted Checkout");

    const revProto = await fetchJson(
      port,
      `/api/prototype?workspace=workspace:acme&capability=checkout&rev=rev-ui&file=prototypes/checkout.html`,
    );
    expect(revProto.status).toBe(200);
    expect(revProto.text).toContain("Revision Checkout");

    // 4. /api/capability-asset?rev=rev-ui falls back to shared capabilities/<slug>/assets/
    const revAsset = await fetchJson(
      port,
      `/api/capability-asset?workspace=workspace:acme&capability=checkout&rev=rev-ui&file=shared-logo.png`,
    );
    expect(revAsset.status).toBe(200);
    expect(revAsset.headers.get("content-type")).toBe("image/png");

    // 5. Reject path traversal in rev param with 400
    const badRevProto = await fetchJson(
      port,
      `/api/prototype?workspace=workspace:acme&capability=checkout&rev=../evil&file=prototypes/checkout.html`,
    );
    expect(badRevProto.status).toBe(400);

    const badRevAsset = await fetchJson(
      port,
      `/api/capability-asset?workspace=workspace:acme&capability=checkout&rev=../../etc&file=shared-logo.png`,
    );
    expect(badRevAsset.status).toBe(400);

    // 6. Accept rev-ui and verify ?rev=rev-ui STILL resolves on both /api/capability-revision and /api/prototype!
    expect(
      runCli(
        ["capability", "accept", "checkout", "rev-ui", "--note", "Ship it", "--workspace", "workspace:acme"],
        root,
      ).status,
    ).toBe(0);

    const postAcceptRevApi = await fetchJson(
      port,
      `/api/capability-revision?workspace=workspace:acme&capability=checkout&rev=rev-ui&against=base`,
    );
    expect(postAcceptRevApi.status).toBe(200);
    const postAcceptData = postAcceptRevApi.body as {
      revision: { id: string; status: string };
      against_rev_id: string;
      diff: { summary: { changed_tabs: string[] } };
    };
    expect(postAcceptData.revision.id).toBe("rev-ui");
    expect(postAcceptData.revision.status).toBe("accepted");
    expect(postAcceptData.against_rev_id).toBe("initial");
    expect(postAcceptData.diff.summary.changed_tabs).toContain("design");

    const postAcceptProto = await fetchJson(
      port,
      `/api/prototype?workspace=workspace:acme&capability=checkout&rev=rev-ui&file=prototypes/checkout.html`,
    );
    expect(postAcceptProto.status).toBe(200);
    expect(postAcceptProto.text).toContain("Revision Checkout");
  });
});
