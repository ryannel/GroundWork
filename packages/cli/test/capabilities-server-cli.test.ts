import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { serializeSpace, startServer } from "../src/server.js";

function makeFixtureRoot(): { root: string; wsDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gw-cap-server-"));
  const wsDir = path.join(root, "workspaces", "demo");
  fs.mkdirSync(path.join(wsDir, "initiatives", "launch"), { recursive: true });
  fs.mkdirSync(path.join(wsDir, "capabilities", "story", "design"), { recursive: true });
  fs.mkdirSync(path.join(wsDir, "capabilities", "manual-ops"), { recursive: true });
  fs.mkdirSync(path.join(wsDir, "plans", "story", "design", "prototypes"), { recursive: true });
  fs.mkdirSync(path.join(wsDir, "plans", "story", "architecture"), { recursive: true });
  fs.mkdirSync(path.join(wsDir, "plans", "story", "execution"), { recursive: true });
  fs.mkdirSync(path.join(wsDir, "plans", "story", "proof"), { recursive: true });

  fs.writeFileSync(
    path.join(wsDir, "workspace.yaml"),
    `schema_version: 1\nid: workspace:demo\nname: Demo\nrepos: {}\n`,
  );

  // Legacy plan with same slug as capability:story (should be superseded)
  fs.writeFileSync(
    path.join(wsDir, "plans", "story", "plan.yaml"),
    `schema_version: 1
id: plan:story
title: Legacy Story Plan
status: draft
problem:
  summary: Legacy plan
pillars:
  architecture:
    file: architecture/changes.yaml
  design:
    applicable: false
  execution:
    file: execution/execution.yaml
  proof:
    file: proof/proof.yaml
`,
  );
  fs.writeFileSync(
    path.join(wsDir, "plans", "story", "architecture", "changes.yaml"),
    `schema_version: 1\nchanges: []\n`,
  );
  fs.writeFileSync(
    path.join(wsDir, "plans", "story", "execution", "execution.yaml"),
    `schema_version: 1\nmilestones: []\nwork_items: []\n`,
  );
  fs.writeFileSync(
    path.join(wsDir, "plans", "story", "proof", "proof.yaml"),
    `schema_version: 1\ntests: []\n`,
  );
  fs.writeFileSync(
    path.join(wsDir, "plans", "story", "design", "prototypes", "stage.html"),
    `<!doctype html><html><head><title>Stage</title></head><body><div data-gw-region="hero">Hello</div></body></html>`,
  );

  // Initiative
  fs.writeFileSync(
    path.join(wsDir, "initiatives", "launch", "initiative.yaml"),
    `schema_version: 2
id: initiative:launch
title: Launch Initiative
summary: Ship story and manual ops
outcomes:
  - Ship cleanly
capabilities:
  - capability: capability:story
    role: Primary UX
  - capability: capability:manual-ops
    role: Manual runbook
`,
  );

  // Build capability referencing prototype in ../../plans/story/design/prototypes/stage.html
  fs.writeFileSync(
    path.join(wsDir, "capabilities", "story", "capability.yaml"),
    `schema_version: 2
id: capability:story
initiative: initiative:launch
title: Story Capability
posture: shaping
approach:
  disposition: build
  rationale: Core product surface
brief:
  problem: Needs a visual story
questions:
  - id: q:open-1
    text: Which color?
    status: open
    blocks_changes:
      - change:ui
amendments:
  - rev: 1
    at: "2026-12-01"
    summary: Initial revision
    affects:
      - change:ui
`,
  );
  fs.writeFileSync(
    path.join(wsDir, "capabilities", "story", "design", "design.yaml"),
    `schema_version: 2
mode: ui
screens:
  - screen: screen:stage
    change_kind: added
    medium:
      kind: html-mockup
      path: ../../../plans/story/design/prototypes/stage.html
    summary: Stage mockup
    states:
      - default
`,
  );
  fs.writeFileSync(
    path.join(wsDir, "capabilities", "story", "design", "mock.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  );
  fs.mkdirSync(path.join(wsDir, "capabilities", "story", "delivery"), { recursive: true });
  fs.writeFileSync(
    path.join(wsDir, "capabilities", "story", "delivery", "delivery.yaml"),
    `schema_version: 2
milestones:
  - id: m1
    name: M1
changes:
  - id: change:api
    title: API change
    target: service:api
    milestone: m1
  - id: change:ui
    title: UI change
    target: app:web
    milestone: m1
    depends_on:
      - change:api
`,
  );

  // Manual capability with inline walkthroughs
  fs.writeFileSync(
    path.join(wsDir, "capabilities", "manual-ops", "capability.yaml"),
    `schema_version: 2
id: capability:manual-ops
initiative: initiative:launch
title: Manual Ops
posture: landed
approach:
  disposition: manual
  rationale: Low volume runbook
brief:
  problem: Run manually
walkthroughs:
  - id: walkthrough:manual-1
    title: Run manually
    summary: Operator runs script
    steps:
      - step: 1
        actor: Operator
        action: Run command
`,
  );

  return { root, wsDir };
}

async function fetchText(port: number, urlPath: string, init?: RequestInit): Promise<{ status: number; headers: Headers; text: string }> {
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, init);
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

describe("v2 capabilities server & serialization", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it("serializes initiatives & capabilities, normalizes inline walkthroughs, and hides superseded legacy plans", () => {
    const { root } = makeFixtureRoot();
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));

    const payload = serializeSpace(root, "workspace:demo");
    // Legacy plan:story is superseded by capability:story
    expect(payload.plans).toHaveLength(0);
    expect(payload.initiatives).toHaveLength(1);
    expect(payload.initiatives[0]?.validation.passed).toBe(true);
    expect(payload.initiatives[0]?.capability_summaries).toHaveLength(2);

    expect(payload.capabilities).toHaveLength(2);
    const story = payload.capabilities.find((c) => c.slug === "story")!;
    expect(story.validation.passed).toBe(true);
    expect(story.readiness.find((r) => r.change_id === "change:api")?.status).toBe("ready");
    expect(story.readiness.find((r) => r.change_id === "change:ui")?.status).toBe("blocked");
    expect(story.amendment_summary.latest_rev).toBe(1);

    const manual = payload.capabilities.find((c) => c.slug === "manual-ops")!;
    expect(manual.walkthroughs?.walkthroughs).toHaveLength(1);
    expect(manual.walkthroughs?.walkthroughs[0]?.id).toBe("walkthrough:manual-1");
  });

  it("serves /api/workspaces counts, /api/prototype highlight, /api/capability-asset, and POST /api/reviews", async () => {
    const { root, wsDir } = makeFixtureRoot();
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
    expect(port).toBeGreaterThan(0);

    // 1. /api/workspaces counts
    const wsRes = await fetchText(port, "/api/workspaces");
    expect(wsRes.status).toBe(200);
    const wsJson = JSON.parse(wsRes.text) as { workspaces: Array<{ id: string; plans_count: number; initiatives_count: number; capabilities_count: number }> };
    const demo = wsJson.workspaces.find((w) => w.id === "workspace:demo")!;
    expect(demo.initiatives_count).toBe(1);
    expect(demo.capabilities_count).toBe(2);
    expect(demo.plans_count).toBe(0);

    // 2. /api/prototype with capability + relative path inside spaceDir + highlight
    const protoRes = await fetchText(
      port,
      `/api/prototype?workspace=workspace:demo&capability=story&file=${encodeURIComponent("../../../plans/story/design/prototypes/stage.html")}&highlight=hero`,
    );
    expect(protoRes.status).toBe(200);
    expect(protoRes.text).toContain("gw-highlight-target");
    expect(protoRes.text).toContain('"hero"');

    // Path traversal outside spaceDir is rejected
    const badProto = await fetchText(
      port,
      `/api/prototype?workspace=workspace:demo&capability=story&file=${encodeURIComponent("../../../../../../../etc/hosts")}`,
    );
    expect(badProto.status).toBe(404);

    // 3. /api/capability-asset serves PNG and rejects traversal
    const assetRes = await fetchText(
      port,
      `/api/capability-asset?workspace=workspace:demo&capability=story&file=mock.png`,
    );
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toBe("image/png");

    const badAsset = await fetchText(
      port,
      `/api/capability-asset?workspace=workspace:demo&capability=story&file=${encodeURIComponent("../../../../../../../etc/hosts")}`,
    );
    expect(badAsset.status).toBe(404);

    // 4. POST /api/reviews with capability_slug returns 410 (retired in favor of GitHub Issues + capability propose)
    const revRes = await fetchText(port, "/api/reviews", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspace: "workspace:demo",
        capability_slug: "story",
        target_id: "change:ui",
        author: "Reviewer",
        body: "Looks good, clarify color",
        kind: "change_request",
        affects: ["change:ui"],
      }),
    });
    expect(revRes.status).toBe(410);
    const revBody = JSON.parse(revRes.text) as { error: string; code: string };
    expect(revBody.code).toBe("capability_reviews_retired");
    expect(revBody.error).toContain("GitHub Issues");
    expect(revBody.error).toContain("groundwork capability propose");
    expect(fs.existsSync(path.join(wsDir, "capabilities", "story", "reviews"))).toBe(false);
  });

  it("never hides <body data-gw-state> on ?state=default and labels [data-gw-region] in ?xray=1 mode", async () => {
    const { root, wsDir } = makeFixtureRoot();
    fs.writeFileSync(
      path.join(wsDir, "plans", "story", "design", "prototypes", "fraud-hold.html"),
      `<!doctype html><html><head><title>Fraud Hold</title></head><body data-gw-state="hold-notice-visible"><div data-gw-region="fraud-banner">Hold Notice</div></body></html>`,
    );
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
    expect(port).toBeGreaterThan(0);

    // 1. <body data-gw-state="hold-notice-visible"> with ?state=default must never blindly hide body
    const stateRes = await fetchText(
      port,
      `/api/prototype?workspace=workspace:demo&capability=story&file=${encodeURIComponent("../../../plans/story/design/prototypes/fraud-hold.html")}&state=default`,
    );
    expect(stateRes.status).toBe(200);
    expect(stateRes.text).toContain('<body data-gw-state="hold-notice-visible">');
    expect(stateRes.text).not.toMatch(/^\s*\[data-gw-state\]\s*\{\s*display:\s*none/m);
    expect(stateRes.text).toContain(':not(html):not(body)[data-gw-state][data-gw-state-hidden="true"] { display: none !important; }');
    expect(stateRes.text).toContain("document.documentElement.dataset.gwRequestedState = state;");
    expect(stateRes.text).toContain("document.body.setAttribute('data-gw-active-state', state);");
    expect(stateRes.text).toContain("el.tagName !== 'HTML' && el.tagName !== 'BODY'");
    expect(stateRes.text).toContain("if (matchedNodes.length > 0)");

    // 2. ?xray=1 labels [data-gw-region="fraud-banner"] with attr(data-gw-region)
    const xrayRes = await fetchText(
      port,
      `/api/prototype?workspace=workspace:demo&capability=story&file=${encodeURIComponent("../../../plans/story/design/prototypes/fraud-hold.html")}&state=default&xray=1`,
    );
    expect(xrayRes.status).toBe(200);
    expect(xrayRes.text).toContain('data-gw-region="fraud-banner"');
    expect(xrayRes.text).toContain("[data-gw-region]::after {\n              content: attr(data-gw-region);");
    expect(xrayRes.text).toContain("[data-gw-region], [data-gw-endpoint], [data-gw-schema]");

    // 3. ?xray=1&highlight=fraud-banner coexists cleanly (preserves X-Ray outline & label + spotlight pulse)
    const bothRes = await fetchText(
      port,
      `/api/prototype?workspace=workspace:demo&capability=story&file=${encodeURIComponent("../../../plans/story/design/prototypes/fraud-hold.html")}&state=default&xray=1&highlight=fraud-banner`,
    );
    expect(bothRes.status).toBe(200);
    expect(bothRes.text).toContain("[data-gw-region].gw-highlight-target");
    expect(bothRes.text).toContain("outline: 2px dashed #6366f1 !important;");
    expect(bothRes.text).toContain("[data-gw-region].gw-highlight-target::after");
  });

  it("populates parent_initiative, inherited_decisions, coverage, and synthesized diff on capability payloads", () => {
    const { root, wsDir } = makeFixtureRoot();
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));

    // Upgrade initiative with decisions (one global, one scoped to capability:story, one scoped to manual-ops)
    fs.writeFileSync(
      path.join(wsDir, "initiatives", "launch", "initiative.yaml"),
      `schema_version: 2
id: initiative:launch
title: Launch Initiative
summary: Ship story and manual ops
business_context: Strategic launch context
outcomes:
  - Ship cleanly
success_metrics:
  - metric: Adoption
    target: "60%"
capabilities:
  - capability: capability:story
    role: Primary UX
    summary: Core visual story flow
  - capability: capability:manual-ops
    role: Manual runbook
decisions:
  - id: dec:global
    title: Use JSON over HTTP
    status: accepted
    choice: REST JSON
  - id: dec:story-only
    title: Render stage in SVG
    status: accepted
    applies_to:
      - capability:story
  - id: dec:ops-only
    title: Runbook lives in Notion
    status: accepted
    applies_to:
      - capability:manual-ops
`,
    );

    const payload = serializeSpace(root, "workspace:demo");
    const story = payload.capabilities.find((c) => c.id === "capability:story")!;
    const manual = payload.capabilities.find((c) => c.id === "capability:manual-ops")!;

    expect(story.parent_initiative).toEqual({
      id: "initiative:launch",
      slug: "launch",
      title: "Launch Initiative",
    });
    expect(story.inherited_decisions.map((d) => d.id)).toEqual(["dec:global", "dec:story-only"]);

    expect(manual.parent_initiative).toEqual({
      id: "initiative:launch",
      slug: "launch",
      title: "Launch Initiative",
    });
    expect(manual.inherited_decisions.map((d) => d.id)).toEqual(["dec:global", "dec:ops-only"]);

    expect(story.coverage).toBeDefined();
    expect(Array.isArray(story.after_systems)).toBe(true);
    expect(Array.isArray(story.after_edges)).toBe(true);
    expect(Array.isArray(story.diff)).toBe(true);
    expect(story.diff.some((d) => d.entity_id === "screen:stage" && d.kind === "added")).toBe(true);

    const initSummary = payload.initiatives[0]!.capability_summaries.find(
      (s) => s.capability_id === "capability:story",
    );
    expect(initSummary?.summary).toBe("Core visual story flow");
  });
});
