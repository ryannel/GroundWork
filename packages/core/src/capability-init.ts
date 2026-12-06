import fs from "node:fs";
import path from "node:path";
import type { CapabilityDisposition } from "@groundwork/schema";
import { loadSpace } from "./loader.js";
import { humanizeIdentifier, synthesizeSpaceSystemContext } from "./plain-english.js";

export interface InitCapabilityOptions {
  readonly title?: string;
  readonly disposition?: CapabilityDisposition;
  readonly initiative?: string;
}

export interface InitCapabilityResult {
  readonly capability_id: string;
  readonly slug: string;
  readonly dir: string;
  readonly disposition: CapabilityDisposition;
  readonly system_context: string;
  readonly files_written: readonly string[];
}

function yamlQuote(text: string): string {
  return JSON.stringify(text);
}

/**
 * Deterministically scaffolds a v2 capability directory under `<spaceDir>/capabilities/<slug>/`,
 * pre-populated with plain-English `system_context` synthesized from the Space's systems & components.
 */
export function initCapability(
  spaceDir: string,
  rawSlug: string,
  options?: InitCapabilityOptions,
): InitCapabilityResult {
  const slug = rawSlug
    .replace(/^capability:/, "")
    .replace(/[^a-z0-9-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  if (!slug) {
    throw new Error("Capability slug must contain at least one alphanumeric character.");
  }

  const capabilityId = `capability:${slug}`;
  const disposition: CapabilityDisposition = options?.disposition ?? "build";
  const title = options?.title?.trim() || humanizeIdentifier(slug);
  const capDir = path.join(spaceDir, "capabilities", slug);

  if (fs.existsSync(capDir)) {
    throw new Error(`Capability directory already exists: ${capDir}`);
  }

  // Load SpaceModel to synthesize plain-English system_context from systems & components
  const space = loadSpace(spaceDir);
  const systemContext = synthesizeSpaceSystemContext(space);
  const firstComp = space.systems
    .flatMap((s) => s.components)
    .find((c) => c.component.kind !== "module");
  const sampleTarget = firstComp?.id ?? "service:core";
  const sampleTargetName = firstComp?.component.name ?? "Core Service";

  const written: string[] = [];
  const write = (rel: string, content: string) => {
    const full = path.join(capDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
    written.push(rel);
  };

  const initiativeLine = options?.initiative
    ? `initiative: ${options.initiative.startsWith("initiative:") ? options.initiative : `initiative:${options.initiative}`}\n`
    : "";

  // 1. capability.yaml
  write(
    "capability.yaml",
    `schema_version: 2
id: ${capabilityId}
${initiativeLine}title: ${yamlQuote(title)}
posture: exploring
approach:
  disposition: ${disposition}
  rationale: "Explain in plain English why we are choosing to ${disposition} this capability."
brief:
  system_context: ${yamlQuote(systemContext)}
  problem: "Explain the user or business problem in plain English for a reader seeing this system for the first time."
  context: "Describe what happens today and what changes when this capability ships."
  outcomes:
    - "Concrete, measurable user or business outcome in plain English."
  in_scope:
    - "Primary workflow or behavior included in this capability."
  non_goals:
    - "Explicitly out-of-scope item deferred for later."
  must_not_change:
    - "Existing user guarantees or compatibility contracts that must remain intact."
decisions: []
questions: []
risks: []
`,
  );

  // 2. walkthroughs.yaml
  write(
    "walkthroughs.yaml",
    `schema_version: 2
capability: ${capabilityId}
walkthroughs:
  - id: walkthrough:${slug}/happy-path
    title: ${yamlQuote(`Happy Path: ${title}`)}
    summary: "Walk a first-time reader step-by-step through the main user journey in plain English."
    actor:
      id: actor:end-user
      name: "End User"
      kind: user
    steps:
      - step: 1
        title: "User initiates the action"
        from: actor:end-user
        to: ${sampleTarget}
        kind: call
        diff: added
        action: ${yamlQuote(`End User triggers ${title} on ${sampleTargetName}.`)}
`,
  );

  // 3. Full build-capability pillars when disposition === "build"
  if (disposition === "build") {
    write(
      "design/design.yaml",
      `schema_version: 2
capability: ${capabilityId}
applicable: true
consumer_kind: mixed
journey_summary: "Describe what the user or API consumer sees before and after this change in plain English."
screens: []
interfaces: []
`,
    );

    write(
      "system/topology.yaml",
      `schema_version: 2
capability: ${capabilityId}
components:
  - target: ${sampleTarget}
    change_kind: modified
    role_summary: ${yamlQuote(firstComp?.component.does ?? `Handles core logic for ${sampleTargetName}.`)}
    summary: ${yamlQuote(`Updates ${sampleTargetName} to support ${title}.`)}
    work_items:
      - number: "1.1"
        title: ${yamlQuote(`Implement ${title}`)}
        summary: ${yamlQuote(`Add the core behavior for ${title} in ${sampleTargetName}.`)}
business_rules: []
`,
    );

    write(
      "system/data.yaml",
      `schema_version: 2
capability: ${capabilityId}
domain_concepts: []
at_rest: []
caches_and_ephemeral: []
in_motion: []
`,
    );

    write(
      "delivery/delivery.yaml",
      `schema_version: 2
capability: ${capabilityId}
strategy_summary: "Roll out behind a feature flag using safe, backwards-compatible changes."
milestones:
  - id: milestone:phase-1
    name: "Phase 1 — Foundation"
    changes:
      - change:${slug}/core
changes:
  - id: change:${slug}/core
    title: ${yamlQuote(`Implement ${title} in ${sampleTargetName}`)}
    target: ${sampleTarget}
    milestone: milestone:phase-1
    wave: 0
    plain_summary: ${yamlQuote(`Adds the core logic for ${title} in ${sampleTargetName}.`)}
    implements_slices:
      - "1.1"
    migration:
      kind: none
      summary: "No database schema migration required for this step."
    rollout:
      phase: flag
      compatibility: "Backwards-compatible with existing clients."
      rollback_plan: "Disable the feature flag to restore previous behavior immediately."
    service_tests:
      - test:${slug}/core-happy-path
production_rollout:
  - step: 1
    title: "Deploy behind feature flag"
    detail: "Deploy the updated service with the feature flag disabled and verify baseline health."
    verification_signal: "Error rate and p95 latency remain within baseline."
    rollback: "Keep the feature flag off and revert the deployment if needed."
`,
    );

    write(
      "proof/proof.yaml",
      `schema_version: 2
capability: ${capabilityId}
service_tests:
  - id: test:${slug}/core-happy-path
    title: ${yamlQuote(`${sampleTargetName} handles ${title}`)}
    change: change:${slug}/core
    component: ${sampleTarget}
    category: happy-path
    given: "A valid request with baseline system state."
    when: "The new capability path is invoked."
    then:
      - "The expected outcome is returned without regressing existing behavior."
    statement: ${yamlQuote(`Verifies that ${sampleTargetName} executes ${title} correctly.`)}
contract_tests: []
end_to_end_tests:
  - id: e2e:${slug}/happy-path
    title: ${yamlQuote(`End-to-end: ${title}`)}
    walkthrough: walkthrough:${slug}/happy-path
    category: happy-path
    kind: check
    given: "A running environment with the feature flag enabled."
    when: "An end user completes the primary journey."
    then:
      - "The user observes the expected result end-to-end."
    statement: ${yamlQuote(`Verifies the full user journey for ${title}.`)}
slos: []
`,
    );
  }

  return {
    capability_id: capabilityId,
    slug,
    dir: capDir,
    disposition,
    system_context: systemContext,
    files_written: written,
  };
}
