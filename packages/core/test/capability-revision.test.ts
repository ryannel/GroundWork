import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import {
  acceptCapabilityRevision,
  checkUnintendedRootEditsDuringProposal,
  computeCapabilityTreeSha256,
  detectWorkspaceGitHubMeta,
  diffCapabilitySnapshots,
  evaluateCapability,
  evaluateCapabilityRevision,
  formatCapabilityRevisionDiffMarkdown,
  IncrementalFileCache,
  listCapabilityRevisions,
  loadSpace,
  moveId,
  proposeCapabilityRevision,
  reanchorMovedCitesInSpace,
  rebaseCapabilityRevision,
  rejectCapabilityRevision,
  summarizeInReviewRevisions,
} from "../src/index.js";

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function makeCapabilitySpace(rootDir: string, capSlug = "checkout-holds"): string {
  writeFile(
    path.join(rootDir, "workspace.yaml"),
    `schema_version: 1
id: test-space
name: Test Space
github:
  repo: acme/groundwork-space
ui_url: http://localhost:3456
`,
  );

  const capDir = path.join(rootDir, "capabilities", capSlug);
  writeFile(
    path.join(capDir, "capability.yaml"),
    `schema_version: 2
id: capability:${capSlug}
title: Checkout Payment Holds
posture: shaping
approach:
  disposition: build
  rationale: Need deterministic hold management across checkout and payments.
brief:
  problem: Payments are captured immediately instead of placing an authorization hold.
  context: Shoppers can cancel within 15 minutes of ordering.
  outcomes:
    - Hold funds at checkout before capture
  in_scope:
    - Authorization hold lifecycle
  non_goals:
    - Partial refunds
  must_not_change:
    - Existing order ID format
  invariants:
    - id: inv-1
      rule: Never expose raw card tokens in public payloads
decisions:
  - id: dec-hold-ttl
    title: Hold expiration TTL
    status: proposed
    choice: 15 minutes
questions:
  - id: q-capture-retry
    text: How many capture retries?
    status: open
`,
  );

  writeFile(
    path.join(capDir, "walkthroughs.yaml"),
    `schema_version: 2
capability: capability:${capSlug}
walkthroughs:
  - id: wt-place-hold
    title: Place authorization hold
    summary: Shopper submits checkout and payment hold is placed.
    verified_by:
      - e2e-hold-happy
    steps:
      - step: 1
        title: Submit checkout
        from: actor:shopper
        to: service:checkout
        kind: call
`,
  );

  writeFile(
    path.join(capDir, "design", "design.yaml"),
    `schema_version: 2
capability: capability:${capSlug}
mode: mixed
screens:
  - screen: screen:checkout/review
    title: Checkout Review
    change_kind: modified
    summary: Shows authorization hold notice.
    medium:
      kind: html-mockup
      path: prototypes/checkout.html
    states:
      - default
      - holding
interfaces:
  - surface: endpoint:checkout/post-holds
    kind: rest
    operations:
      - method: POST
        path: /v1/holds
        change_kind: added
        summary: Creates an authorization hold.
        response_fields:
          - name: hold_id
            type: string
            diff: added
            sensitivity: public
        errors:
          - code: 409
            meaning: Hold already exists
`,
  );

  writeFile(
    path.join(capDir, "design", "prototypes", "checkout.html"),
    `<!doctype html><html><body><h1>Checkout Hold v1</h1></body></html>\n`,
  );

  writeFile(
    path.join(capDir, "system", "data.yaml"),
    `schema_version: 2
capability: capability:${capSlug}
domain_concepts:
  - id: concept:payment-hold
    name: Payment Hold
    change_kind: added
    attributes:
      - name: hold_id
        type: string
        sensitivity: public
      - name: card_token
        type: string
        sensitivity: secret
        audience:
          - owner
      - name: customer_email
        type: string
        sensitivity: pii
        audience:
          - owner
at_rest:
  - store: store:payments-db
    change_kind: modified
    tables:
      - table: payment_holds
caches_and_ephemeral:
  - id: cache:hold-status
    where: store:redis
    holds: Active hold status
    source_of_truth: store:payments-db
    ttl_and_invalidation: 15m TTL
in_motion:
  - id: projection:public-hold-view
    transport: rest
    audience:
      - shopper
    projects:
      - from: concept:payment-hold
        picks:
          - hold_id
        omits:
          - card_token
          - customer_email
`,
  );

  writeFile(
    path.join(capDir, "system", "topology.yaml"),
    `schema_version: 2
capability: capability:${capSlug}
components:
  - target: service:checkout
    title: Checkout Service
    change_kind: modified
    summary: Places payment holds during checkout.
    cites:
      - checkout:src/holds.ts#L10-L20
    work_items:
      - number: "1.1"
        title: Hold creation
        summary: Add hold endpoint.
        logic_changes:
          - Validate hold amount before calling payment provider
business_rules:
  - id: rule-hold-positive
    where: service:checkout
    logic: Hold amount must be positive.
`,
  );

  writeFile(
    path.join(capDir, "delivery", "delivery.yaml"),
    `schema_version: 2
capability: capability:${capSlug}
milestones:
  - id: ms-1
    name: Hold MVP
changes:
  - id: chg-checkout-hold
    title: Implement hold endpoint
    target: service:checkout
    milestone: ms-1
    wave: 1
    service_tests:
      - st-hold-create
production_rollout:
  - step: 1
    title: Enable dark launch
    detail: Roll out behind feature flag.
`,
  );

  writeFile(
    path.join(capDir, "proof", "proof.yaml"),
    `schema_version: 2
capability: capability:${capSlug}
service_tests:
  - id: st-hold-create
    title: Creates hold
    component: service:checkout
    statement: Valid request creates a hold record.
contract_tests:
  - id: ct-checkout-payments
    from: service:checkout
    to: service:payments
    surface: POST /v1/holds
    statement: Contract matches payments API.
end_to_end_tests:
  - id: e2e-hold-happy
    walkthrough: wt-place-hold
    kind: check
    statement: Shopper places hold end-to-end.
slos:
  - metric: hold_create_p99
    budget: 250ms
`,
  );

  // Legacy review note + assets (should NOT be copied into revisions)
  writeFile(
    path.join(capDir, "reviews", "cr-legacy.yaml"),
    `schema_version: 2
id: cr-legacy
target:
  kind: general
  id: capability:${capSlug}
author: alice
created_at: "2026-01-01T00:00:00Z"
status: open
body: Legacy review note.
`,
  );
  writeFile(path.join(capDir, "assets", "diagram.png"), "PNGDATA");

  return capDir;
}

describe("Capability Revisions lifecycle, validation, diff, and GitHub detection", () => {
  it("proposes a revision, excludes reviews/assets, and rejects reserved & duplicate slugs", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-rev-propose-"));
    try {
      const capDir = makeCapabilitySpace(dir);
      const rootSha = computeCapabilityTreeSha256(capDir);

      // Reserved slugs rejected
      for (const reserved of ["accepted", "current", "root", "latest", "initial"]) {
        expect(() =>
          proposeCapabilityRevision({
            spaceDir: dir,
            capSlug: "checkout-holds",
            revSlug: reserved,
            summary: "Bad slug",
            author: "alice",
          }),
        ).toThrow(/reserved/i);
      }

      const res = proposeCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "add-retry-policy",
        summary: "Add capture retry policy and extend TTL",
        author: "alice",
        issue: "42",
      });

      expect(res.revision_id).toBe("add-retry-policy");
      expect(res.meta.status).toBe("in_review");
      expect(res.meta.base_rev_id).toBe("initial");
      expect(res.meta.base_tree_sha256).toBe(rootSha);
      expect(res.meta.issue).toBe("42");

      // Copied snapshot YAML + HTML prototype, excluded reviews/ and assets/
      expect(fs.existsSync(path.join(res.dir, "capability.yaml"))).toBe(true);
      expect(fs.existsSync(path.join(res.dir, "design", "prototypes", "checkout.html"))).toBe(true);
      expect(fs.existsSync(path.join(res.dir, "reviews"))).toBe(false);
      expect(fs.existsSync(path.join(res.dir, "assets"))).toBe(false);

      // Duplicate slug rejected
      expect(() =>
        proposeCapabilityRevision({
          spaceDir: dir,
          capSlug: "checkout-holds",
          revSlug: "add-retry-policy",
          summary: "Duplicate",
          author: "bob",
        }),
      ).toThrow(/already exists/i);

      // Loader picks up revision cleanly and computes matching tree_sha256
      const space = loadSpace(dir, new IncrementalFileCache());
      const cap = space.capabilities[0]!;
      expect(cap.tree_sha256).toBe(rootSha);
      expect(cap.revisions).toHaveLength(1);
      expect(cap.revisions[0]!.meta.id).toBe("add-retry-policy");
      expect(cap.revisions[0]!.is_stale).toBe(false);
      expect(cap.revisions[0]!.tree_sha256).toBe(rootSha);

      const inReviewSummary = summarizeInReviewRevisions(space);
      expect(inReviewSummary.in_review_count).toBe(1);
      expect(inReviewSummary.in_review_revisions[0]!.revision_id).toBe("add-retry-policy");

      const list = listCapabilityRevisions(cap);
      expect(list.accepted.status).toBe("accepted");
      expect(list.revisions).toHaveLength(1);
      expect(list.revisions[0]!.changed_count).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("isolates accepted root validation from broken in_review and rejected revisions", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-rev-isolate-"));
    try {
      makeCapabilitySpace(dir);
      const rev = proposeCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "broken-draft",
        summary: "Introduce bad projection and mismatched id",
        author: "alice",
      });

      // Break revision capability.yaml id AND add a projection secret leak
      const revManifestPath = path.join(rev.dir, "capability.yaml");
      const rawManifest = yaml.load(fs.readFileSync(revManifestPath, "utf8")) as Record<string, unknown>;
      rawManifest.id = "capability:wrong-id";
      fs.writeFileSync(revManifestPath, yaml.dump(rawManifest), "utf8");

      const revDataPath = path.join(rev.dir, "system", "data.yaml");
      const rawData = fs.readFileSync(revDataPath, "utf8").replace("picks:\n          - hold_id", "picks:\n          - hold_id\n          - card_token");
      fs.writeFileSync(revDataPath, rawData, "utf8");

      const space = loadSpace(dir, new IncrementalFileCache());
      const cap = space.capabilities[0]!;
      const loadedRev = cap.revisions[0]!;

      // Accepted root MUST still pass with 0 errors!
      const rootReport = evaluateCapability(space, cap);
      expect(rootReport.passed).toBe(true);
      expect(rootReport.errors).toHaveLength(0);

      // Revision evaluation MUST fail with mismatch_revision_capability_id & projection_secret_leak
      const revReport = evaluateCapabilityRevision(space, cap, loadedRev);
      expect(revReport.passed).toBe(false);
      expect(revReport.validation_tier).toBe("full");
      const errCodes = revReport.errors.map((e) => e.code);
      expect(errCodes).toContain("mismatch_revision_capability_id");
      expect(errCodes).toContain("projection_secret_leak");

      // Accepting a failing revision MUST hard-block
      expect(() =>
        acceptCapabilityRevision({
          spaceDir: dir,
          capSlug: "checkout-holds",
          revSlug: "broken-draft",
        }),
      ).toThrow(/validation failed/i);

      // Rejecting it with a note switches it to metadata_only validation (no live projection errors)
      rejectCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "broken-draft",
        decidedBy: "bob",
        note: "Superseded by another design.",
      });

      const spaceAfterReject = loadSpace(dir, new IncrementalFileCache());
      const capAfter = spaceAfterReject.capabilities[0]!;
      const rejectedRev = capAfter.revisions[0]!;
      const rejectedReport = evaluateCapabilityRevision(spaceAfterReject, capAfter, rejectedRev);
      expect(rejectedReport.validation_tier).toBe("metadata_only");
      expect(rejectedReport.passed).toBe(true);
      expect(rejectedReport.errors).toHaveLength(0);

      // Missing decision_note on rejected revision fails with missing_rejection_note
      const revMetaPath = path.join(rejectedRev.dir, "revision.yaml");
      const metaObj = yaml.load(fs.readFileSync(revMetaPath, "utf8")) as Record<string, unknown>;
      delete metaObj.decision_note;
      fs.writeFileSync(revMetaPath, yaml.dump(metaObj), "utf8");

      const spaceMissingNote = loadSpace(dir, new IncrementalFileCache());
      const missingNoteReport = evaluateCapabilityRevision(
        spaceMissingNote,
        spaceMissingNote.capabilities[0]!,
        spaceMissingNote.capabilities[0]!.revisions[0]!,
      );
      expect(missingNoteReport.passed).toBe(false);
      expect(missingNoteReport.errors.map((e) => e.code)).toContain("missing_rejection_note");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles accept lifecycle: archives old root, monotonic seq, auto-appends amendments[], and resolves stale rebase", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-rev-lifecycle-"));
    try {
      const capDir = makeCapabilitySpace(dir);

      // Propose rev A and rev B from initial root
      const revA = proposeCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "rev-a",
        summary: "Accept hold TTL decision",
        author: "alice",
        issue: "101",
      });
      const revB = proposeCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "rev-b",
        summary: "Update SLO budget",
        author: "bob",
        issue: "102",
      });

      // Edit rev A (capability.yaml: mark decision accepted)
      const revAManifestPath = path.join(revA.dir, "capability.yaml");
      const revAManifest = fs.readFileSync(revAManifestPath, "utf8").replace("status: proposed", "status: accepted");
      fs.writeFileSync(revAManifestPath, revAManifest, "utf8");

      // Edit rev B (proof/proof.yaml: tighten SLO budget)
      const revBProofPath = path.join(revB.dir, "proof", "proof.yaml");
      const revBProof = fs.readFileSync(revBProofPath, "utf8").replace("budget: 250ms", "budget: 150ms");
      fs.writeFileSync(revBProofPath, revBProof, "utf8");

      // Accept rev A -> seq 1
      const acceptA = acceptCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "rev-a",
        decidedBy: "lead",
        pr: "https://github.com/acme/groundwork-space/pull/55",
      });

      expect(acceptA.seq).toBe(1);
      expect(acceptA.archived_root_rev_id).toBe("initial");
      expect(acceptA.amendment.rev).toBe(1);
      expect(acceptA.amendment.affects).toContain("decision:dec-hold-ttl");
      expect(fs.existsSync(revA.dir)).toBe(false);
      expect(fs.existsSync(path.join(capDir, "revisions", "initial", "revision.yaml"))).toBe(true);

      // Reload space: root has revision.id === "rev-a", seq === 1, and rev-b is now STALE!
      const spaceAfterA = loadSpace(dir, new IncrementalFileCache());
      const capAfterA = spaceAfterA.capabilities[0]!;
      expect(capAfterA.manifest.revision?.id).toBe("rev-a");
      expect(capAfterA.manifest.revision?.seq).toBe(1);
      expect(capAfterA.manifest.amendments).toHaveLength(1);
      expect(capAfterA.manifest.amendments?.[0]?.rev).toBe(1);

      const archivedInitial = capAfterA.revisions.find((r) => r.meta.id === "initial")!;
      expect(archivedInitial.meta.status).toBe("superseded");
      expect(archivedInitial.meta.superseded_by).toBe("rev-a");

      const staleRevB = capAfterA.revisions.find((r) => r.meta.id === "rev-b")!;
      expect(staleRevB.is_stale).toBe(true);

      const staleReport = evaluateCapabilityRevision(spaceAfterA, capAfterA, staleRevB);
      expect(staleReport.warnings.map((w) => w.code)).toContain("stale_revision_base");

      // Accepting stale rev-b MUST hard-block
      expect(() =>
        acceptCapabilityRevision({
          spaceDir: dir,
          capSlug: "checkout-holds",
          revSlug: "rev-b",
        }),
      ).toThrow(/stale/i);

      // Rebase rev-b cleanly onto rev-a using preserved revisions/initial/
      const rebaseRes = rebaseCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "rev-b",
      });
      expect(rebaseRes.rebased).toBe(true);
      expect(rebaseRes.conflicts).toHaveLength(0);
      expect(rebaseRes.new_base_rev_id).toBe("rev-a");
      expect(rebaseRes.updated_files).toContain("capability.yaml");

      // Verify rev-b now has BOTH rev-a's accepted decision AND rev-b's 150ms SLO!
      const spaceAfterRebase = loadSpace(dir, new IncrementalFileCache());
      const rebasedRevB = spaceAfterRebase.capabilities[0]!.revisions.find((r) => r.meta.id === "rev-b")!;
      expect(rebasedRevB.is_stale).toBe(false);
      expect(rebasedRevB.snapshot.manifest.decisions?.[0]?.status).toBe("accepted");
      expect(rebasedRevB.snapshot.proof?.slos?.[0]?.budget).toBe("150ms");

      // Accept rev-b -> seq 2, archives rev-a
      const acceptB = acceptCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "rev-b",
        decidedBy: "lead",
      });
      expect(acceptB.seq).toBe(2);
      expect(acceptB.archived_root_rev_id).toBe("rev-a");

      const finalSpace = loadSpace(dir, new IncrementalFileCache());
      const finalCap = finalSpace.capabilities[0]!;
      expect(finalCap.manifest.revision?.id).toBe("rev-b");
      expect(finalCap.manifest.revision?.seq).toBe(2);
      expect(finalCap.manifest.amendments).toHaveLength(2);
      expect(finalCap.manifest.amendments?.[1]?.rev).toBe(2);
      expect(finalCap.revisions.find((r) => r.meta.id === "rev-a")?.meta.superseded_by).toBe("rev-b");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires non-empty note on reject and protects archived revisions from moveId & cite reanchor", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-rev-protect-"));
    try {
      makeCapabilitySpace(dir);

      const rev1 = proposeCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "will-reject",
        summary: "Draft to reject",
        author: "alice",
      });
      const rev2 = proposeCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "active-draft",
        summary: "Active in_review draft",
        author: "bob",
      });

      expect(() =>
        rejectCapabilityRevision({
          spaceDir: dir,
          capSlug: "checkout-holds",
          revSlug: "will-reject",
          note: "   ",
        }),
      ).toThrow(/non-empty 'note'/i);

      const rej = rejectCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "will-reject",
        decidedBy: "carol",
        note: "Out of scope for Q3.",
      });
      expect(rej.status).toBe("rejected");
      expect(rej.meta.decision_note).toBe("Out of scope for Q3.");

      // moveId should rewrite root + in_review revision, but NOT rejected revision
      const moveRes = moveId(dir, "service:checkout", "service:checkout-v2");
      const changedFiles = moveRes.files_changed.map((f) => f.file.split(path.sep).join("/"));
      expect(changedFiles.some((f) => f.startsWith("capabilities/checkout-holds/system/"))).toBe(true);
      expect(changedFiles.some((f) => f.includes("revisions/active-draft/"))).toBe(true);
      expect(changedFiles.some((f) => f.includes("revisions/will-reject/"))).toBe(false);

      // Verify rejected revision still has original service:checkout
      expect(fs.readFileSync(path.join(rev1.dir, "system", "topology.yaml"), "utf8")).toContain("service:checkout");
      expect(fs.readFileSync(path.join(rev2.dir, "system", "topology.yaml"), "utf8")).toContain("service:checkout-v2");

      // reanchorMovedCitesInSpace should rewrite root + in_review, but NOT rejected revision
      const citeRewrites = reanchorMovedCitesInSpace(
        dir,
        [{ code_file: "src/holds.ts", old_lines: [10, 20], new_lines: [15, 25] }],
        true,
      );
      const citeFiles = citeRewrites.map((r) => r.yaml_file);
      expect(citeFiles).toContain("capabilities/checkout-holds/system/topology.yaml");
      expect(citeFiles).toContain("capabilities/checkout-holds/revisions/active-draft/system/topology.yaml");
      expect(citeFiles).not.toContain("capabilities/checkout-holds/revisions/will-reject/system/topology.yaml");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("computes 6-tab semantic diff with security alerts and formats PR-ready Markdown with Refs #", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-rev-diff-"));
    try {
      makeCapabilitySpace(dir);
      const rev = proposeCapabilityRevision({
        spaceDir: dir,
        capSlug: "checkout-holds",
        revSlug: "big-change",
        summary: "Modify all 6 tabs and test security alerts",
        author: "alice",
        issue: "77",
      });

      // 1. Brief: change posture + answer question
      const manPath = path.join(rev.dir, "capability.yaml");
      fs.writeFileSync(
        manPath,
        fs.readFileSync(manPath, "utf8").replace("posture: shaping", "posture: building").replace("status: open", "status: answered\n    answer: \"3 retries\""),
        "utf8",
      );
      // 2. Walkthroughs: add step 2
      const wtPath = path.join(rev.dir, "walkthroughs.yaml");
      fs.writeFileSync(
        wtPath,
        fs.readFileSync(wtPath, "utf8") +
          `      - step: 2\n        title: Confirm hold\n        from: service:checkout\n        to: actor:shopper\n        kind: return\n`,
        "utf8",
      );
      // 3. Design: edit HTML prototype mockup
      writeFile(
        path.join(rev.dir, "design", "prototypes", "checkout.html"),
        `<!doctype html><html><body><h1>Checkout Hold v2</h1></body></html>\n`,
      );
      // 4. System: remove customer_email from omits[] AND add card_token to picks[] (triggers 2 security alerts!)
      const dataPath = path.join(rev.dir, "system", "data.yaml");
      fs.writeFileSync(
        dataPath,
        fs
          .readFileSync(dataPath, "utf8")
          .replace("picks:\n          - hold_id", "picks:\n          - hold_id\n          - card_token")
          .replace("          - customer_email\n", ""),
        "utf8",
      );
      // 5. Delivery: bump wave 1 -> 2
      const delPath = path.join(rev.dir, "delivery", "delivery.yaml");
      fs.writeFileSync(delPath, fs.readFileSync(delPath, "utf8").replace("wave: 1", "wave: 2"), "utf8");
      // 6. Proof: tighten SLO
      const proofPath = path.join(rev.dir, "proof", "proof.yaml");
      fs.writeFileSync(proofPath, fs.readFileSync(proofPath, "utf8").replace("budget: 250ms", "budget: 100ms"), "utf8");

      const space = loadSpace(dir, new IncrementalFileCache());
      const cap = space.capabilities[0]!;
      const loadedRev = cap.revisions[0]!;

      const diff = diffCapabilitySnapshots(cap, loadedRev.snapshot, {
        baseDir: cap.dir,
        targetDir: loadedRev.dir,
      });

      expect(diff.summary.changed_tabs).toEqual([
        "brief",
        "walkthroughs",
        "design",
        "system",
        "delivery",
        "proof",
      ]);
      expect(diff.summary.posture_changed).toEqual({ from: "shaping", to: "building" });
      expect(diff.design.screens[0]?.mockup_file_changed).toBe(true);
      expect(diff.system.in_motion[0]?.omits_removed).toContain("concept:payment-hold.customer_email");
      expect(diff.system.in_motion[0]?.picks_added).toContain("concept:payment-hold.card_token");
      expect(diff.summary.security_alerts.length).toBeGreaterThanOrEqual(2);
      expect(diff.summary.security_alerts.some((a) => a.includes("omits[]"))).toBe(true);
      expect(diff.summary.security_alerts.some((a) => a.includes("secret"))).toBe(true);

      const md = formatCapabilityRevisionDiffMarkdown(diff, {
        capability_id: cap.id,
        capability_title: cap.manifest.title,
        revision_id: loadedRev.meta.id,
        base_rev_id: loadedRev.meta.base_rev_id,
        status: loadedRev.meta.status,
        summary: loadedRev.meta.summary,
        author: loadedRev.meta.author,
        is_stale: true,
        issue: loadedRev.meta.issue,
        studio_url: "http://localhost:3456/capabilities/checkout-holds?rev=big-change",
      });

      expect(md).toContain("Refs #77");
      expect(md).not.toContain("Closes #77");
      expect(md).toContain("[!WARNING]");
      expect(md).toContain("[!CAUTION]");
      expect(md).toContain("### Brief");
      expect(md).toContain("### Walkthroughs");
      expect(md).toContain("### Consumer Experience (Design)");
      expect(md).toContain("### Systems & Data");
      expect(md).toContain("### Delivery & Rollout");
      expect(md).toContain("### Proof");

      // Check unintended root edits helper
      const unintended = checkUnintendedRootEditsDuringProposal([
        "capabilities/checkout-holds/revisions/big-change/capability.yaml",
        "capabilities/checkout-holds/capability.yaml",
      ]);
      expect(unintended).toHaveLength(1);
      expect(unintended[0]!.code).toBe("unintended_root_edit_during_proposal");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("detects GitHub remote from config, .git/config (SSH & HTTPS), worktree pointer, and env var", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gw-rev-gh-"));
    try {
      // 1. Explicit config wins
      const explicit = detectWorkspaceGitHubMeta(dir, {
        github: { repo: "org/explicit-repo" },
        ui_url: "https://studio.example.com",
      });
      expect(explicit).toEqual({
        repo: "org/explicit-repo",
        issues_url: "https://github.com/org/explicit-repo/issues",
        ui_url: "https://studio.example.com",
      });

      // 2. .git/config SSH remote
      const repoDir = path.join(dir, "repo-ssh");
      writeFile(
        path.join(repoDir, ".git", "config"),
        `[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = git@github.com:acme/space-repo.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
      );
      const nestedSpace = path.join(repoDir, "projects", "payments");
      fs.mkdirSync(nestedSpace, { recursive: true });
      const fromSsh = detectWorkspaceGitHubMeta(nestedSpace);
      expect(fromSsh.repo).toBe("acme/space-repo");
      expect(fromSsh.issues_url).toBe("https://github.com/acme/space-repo/issues");

      // 3. Worktree .git pointer file -> commondir/config HTTPS remote
      const commonGit = path.join(dir, "bare-git");
      const wtGitDir = path.join(commonGit, "worktrees", "wt1");
      const wtDir = path.join(dir, "wt-checkout");
      writeFile(
        path.join(commonGit, "config"),
        `[remote "origin"]\n\turl = https://github.com/acme/worktree-repo.git\n`,
      );
      writeFile(path.join(wtGitDir, "commondir"), "../..\n");
      writeFile(path.join(wtDir, ".git"), `gitdir: ${wtGitDir}\n`);
      const fromWorktree = detectWorkspaceGitHubMeta(wtDir);
      expect(fromWorktree.repo).toBe("acme/worktree-repo");
      expect(fromWorktree.issues_url).toBe("https://github.com/acme/worktree-repo/issues");

      // 4. Fallback to GITHUB_REPOSITORY env var when no .git exists
      const noGitDir = path.join(dir, "no-git");
      fs.mkdirSync(noGitDir, { recursive: true });
      const prevEnv = process.env.GITHUB_REPOSITORY;
      process.env.GITHUB_REPOSITORY = "env-org/env-repo";
      try {
        const fromEnv = detectWorkspaceGitHubMeta(noGitDir);
        expect(fromEnv.repo).toBe("env-org/env-repo");
        expect(fromEnv.issues_url).toBe("https://github.com/env-org/env-repo/issues");
      } finally {
        if (prevEnv === undefined) delete process.env.GITHUB_REPOSITORY;
        else process.env.GITHUB_REPOSITORY = prevEnv;
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
