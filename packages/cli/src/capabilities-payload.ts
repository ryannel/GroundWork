import fs from "node:fs";
import path from "node:path";
import {
  buildIndex,
  checkProjectionBoundaries,
  compileDtcgTokens,
  computeCapabilityCoverage,
  computeChangeReadiness,
  defaultFileCache,
  detectWorkspaceGitHubMeta,
  evaluateCapability,
  evaluateCapabilityRevision,
  evaluateInitiative,
  listCapabilityRevisions,
  loadCapabilitiesDir,
  loadDesignSystemDir,
  loadInitiativesDir,
  loadSingleExternal,
  loadSingleRepoEvidence,
  loadSingleSystem,
  loadSpace,
  readSpaceConfig,
  summarizeAmendments,
  synthesizeCapabilityDiff,
  type DiscoveredWorkspace,
  type LoadedCapability,
  type LoadedCapabilityRevision,
  type LoadedCapabilitySnapshot,
  type LoadedExternal,
  type LoadedSystem,
  type RepoEvidence,
  type SpaceModel,
  type SpaceProblem,
  type SpaceStore,
  type StoredEdgeRow,
} from "@groundwork/core";
import type {
  CapabilityRevisionSummary,
  DomainsFile,
  WalkthroughsFile,
} from "@groundwork/schema";

const SMALL_WORKSPACE_SYSTEM_LIMIT = 15;

export function serializeCapabilitySnapshot(
  space: SpaceModel,
  cap: LoadedCapability,
  snapshot: LoadedCapabilitySnapshot,
  baseCompiledTokens: ReturnType<typeof compileDtcgTokens>["tokens"] | undefined,
  revisions: readonly CapabilityRevisionSummary[],
  rev?: LoadedCapabilityRevision,
) {
  const validation = rev ? evaluateCapabilityRevision(space, cap, rev) : evaluateCapability(space, snapshot);
  const readiness = computeChangeReadiness(space, snapshot);
  const projection_checks = checkProjectionBoundaries(snapshot);
  const amendment_summary = summarizeAmendments(snapshot);
  const coverage = computeCapabilityCoverage(snapshot);
  const synthesized = synthesizeCapabilityDiff(space, snapshot);
  const parentInit =
    (snapshot.manifest.initiative
      ? space.initiatives.find((i) => i.id === snapshot.manifest.initiative)
      : undefined) ??
    space.initiatives.find((i) => i.manifest.capabilities.some((ref) => ref.capability === snapshot.id));
  const parent_initiative = parentInit
    ? { id: parentInit.id, slug: parentInit.slug, title: parentInit.manifest.title }
    : undefined;
  const inherited_decisions = parentInit
    ? (parentInit.manifest.decisions ?? []).filter(
        (d) =>
          !d.applies_to ||
          d.applies_to.length === 0 ||
          d.applies_to.includes(snapshot.id) ||
          d.applies_to.includes(snapshot.slug),
      )
    : [];
  const walkthroughs: WalkthroughsFile | undefined =
    snapshot.walkthroughs ??
    (snapshot.manifest.walkthroughs && snapshot.manifest.walkthroughs.length > 0
      ? {
          schema_version: 2,
          capability: snapshot.id,
          walkthroughs: snapshot.manifest.walkthroughs,
        }
      : undefined);

  return {
    id: snapshot.id,
    slug: snapshot.slug,
    manifest: snapshot.manifest,
    ...(cap.manifest.revision ? { revision: cap.manifest.revision } : {}),
    revisions,
    ...(parent_initiative ? { parent_initiative } : {}),
    inherited_decisions,
    ...(walkthroughs ? { walkthroughs } : {}),
    ...(snapshot.design ? { design: snapshot.design } : {}),
    ...(snapshot.data ? { data: snapshot.data } : {}),
    ...(snapshot.topology ? { topology: snapshot.topology } : {}),
    ...(snapshot.delivery ? { delivery: snapshot.delivery } : {}),
    ...(snapshot.proof ? { proof: snapshot.proof } : {}),
    reviews: cap.reviews,
    validation,
    readiness,
    projection_checks,
    amendment_summary,
    coverage,
    after_systems: synthesized.after_systems,
    after_edges: synthesized.after_edges,
    diff: synthesized.diff,
    ...(baseCompiledTokens ? { compiled_tokens: baseCompiledTokens } : {}),
  };
}

function collectEntityRefsFromValue(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    if (/^(system|component|store|topic|external|endpoint|schema|handler|procedure|message|screen):/.test(value)) {
      out.add(value.split("#")[0]!);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectEntityRefsFromValue(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectEntityRefsFromValue(v, out);
    }
  }
}

function mapStoredEdgeToDerived(edge: StoredEdgeRow) {
  let meta: Record<string, unknown> | undefined;
  if (edge.metadata_json) {
    try {
      meta = JSON.parse(edge.metadata_json) as Record<string, unknown>;
    } catch {
      meta = undefined;
    }
  }
  return {
    from: edge.from_id,
    to: edge.to_id,
    kind: edge.kind,
    ...(edge.via_entity_id ? { via: edge.via_entity_id } : {}),
    ...(edge.label ? { label: edge.label } : {}),
    ...(edge.from_system_id ? { from_system: edge.from_system_id } : {}),
    ...(edge.to_system_id ? { to_system: edge.to_system_id } : {}),
    ...(meta ?? {}),
  };
}

function countSystemDirs(spaceDir: string): number {
  const systemsDir = path.join(spaceDir, "systems");
  if (!fs.existsSync(systemsDir)) return 0;
  try {
    return fs.readdirSync(systemsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
  } catch {
    return 0;
  }
}

/**
 * Builds a fast, lightweight SpacePayload slice for Capabilities Studio (and
 * capability-context map/entity views).
 *
 * - When a workspace has 0 capabilities and 0 initiatives, returns immediately
 *   without loading any systems, externals, evidence, or edges.
 * - When capabilities exist in a large workspace, uses SQLite to resolve and
 *   load only the systems/externals/edges referenced by those capabilities.
 * - Never includes heavy `evidence`, `component_code_info`, `completeness`,
 *   `gaps`, `flows`, or legacy `plans` on the wire.
 */
export function serializeCapabilitiesPayload(args: {
  readonly spaceDir: string;
  readonly workspace: DiscoveredWorkspace;
  readonly effectiveProject?: string;
  readonly store?: SpaceStore | null;
}) {
  const { spaceDir, workspace, effectiveProject, store } = args;
  const problems: SpaceProblem[] = [];

  const { config } = readSpaceConfig(spaceDir, defaultFileCache);
  const rawDomains = defaultFileCache.readYaml<DomainsFile>(path.join(spaceDir, "domains.yaml"));
  const domains = rawDomains?.domains ?? [];
  const glossary = rawDomains?.glossary ?? [];
  const design_system = loadDesignSystemDir(spaceDir, defaultFileCache);
  const baseCompiledTokens = design_system?.tokens
    ? compileDtcgTokens(design_system.tokens as Record<string, unknown>).tokens
    : undefined;

  const initiatives = loadInitiativesDir(path.join(spaceDir, "initiatives"), defaultFileCache, problems);
  const capabilities = loadCapabilitiesDir(path.join(spaceDir, "capabilities"), defaultFileCache, problems);

  const githubMeta = detectWorkspaceGitHubMeta(spaceDir, config);
  const hasGithubMeta = Boolean(githubMeta.repo || githubMeta.issues_url || githubMeta.ui_url);

  // Fast path: no capabilities and no initiatives -> skip all system/evidence loading
  if (capabilities.length === 0 && initiatives.length === 0) {
    return {
      workspace,
      project_id: effectiveProject ?? null,
      config,
      ...(hasGithubMeta ? { github: githubMeta } : {}),
      domains,
      glossary,
      ...(design_system
        ? {
            design_system: {
              direction: design_system.direction,
              components: design_system.components,
              tokens: baseCompiledTokens ?? [],
            },
          }
        : {}),
      systems: [],
      externals: [],
      unassigned_stores: [],
      unassigned_topics: [],
      flows: [],
      edges: [],
      gaps: [],
      roles: {},
      evidence: {},
      component_code_info: {},
      problems,
      plans: [],
      initiatives: [],
      capabilities: [],
    };
  }

  let spaceModel: SpaceModel;
  let edges: readonly unknown[];

  const totalSystems = countSystemDirs(spaceDir);
  const useScopedLoad = Boolean(store) && totalSystems > SMALL_WORKSPACE_SYSTEM_LIMIT;

  if (useScopedLoad && store) {
    const referencedIds = new Set<string>();
    for (const cap of capabilities) {
      collectEntityRefsFromValue(cap.manifest, referencedIds);
      if (cap.topology) collectEntityRefsFromValue(cap.topology, referencedIds);
      if (cap.data) collectEntityRefsFromValue(cap.data, referencedIds);
      if (cap.delivery) collectEntityRefsFromValue(cap.delivery, referencedIds);
      if (cap.walkthroughs) collectEntityRefsFromValue(cap.walkthroughs, referencedIds);
      if (cap.design) collectEntityRefsFromValue(cap.design, referencedIds);
    }

    const systemSlugs = new Set<string>();
    const externalSlugs = new Set<string>();
    const scopeEntityIds = new Set<string>();

    for (const refId of referencedIds) {
      scopeEntityIds.add(refId);
      const row = store.getEntity(refId);
      if (!row) {
        if (refId.startsWith("system:")) systemSlugs.add(refId.slice("system:".length));
        else if (refId.startsWith("external:")) externalSlugs.add(refId.slice("external:".length));
        continue;
      }
      if (row.kind === "system") {
        const slug = row.file_path ? path.basename(path.dirname(row.file_path)) : row.id.replace(/^system:/, "");
        systemSlugs.add(slug);
      } else if (row.system_id) {
        const sysRow = store.getEntity(row.system_id);
        const slug = sysRow?.file_path
          ? path.basename(path.dirname(sysRow.file_path))
          : row.system_id.replace(/^system:/, "");
        systemSlugs.add(slug);
      } else if (row.kind === "external") {
        const slug = row.file_path ? path.basename(path.dirname(row.file_path)) : row.id.replace(/^external:/, "");
        externalSlugs.add(slug);
      }
    }

    const systems: LoadedSystem[] = [];
    const externals: LoadedExternal[] = [];
    const repoKeys = new Set<string>();

    for (const slug of systemSlugs) {
      const { system } = loadSingleSystem(spaceDir, slug, defaultFileCache);
      if (system) {
        systems.push(system);
        scopeEntityIds.add(system.id);
        for (const c of system.components) scopeEntityIds.add(c.id);
        for (const st of system.stores) scopeEntityIds.add(st.id);
        for (const tp of system.topics) scopeEntityIds.add(tp.id);
        for (const home of Object.values(system.system.homes ?? {})) {
          if (home?.repo) repoKeys.add(home.repo);
        }
      }
    }

    for (const slug of externalSlugs) {
      const { external } = loadSingleExternal(spaceDir, slug, defaultFileCache);
      if (external) {
        externals.push(external);
        scopeEntityIds.add(external.id);
      }
    }

    // Only load lightweight repo evidence if any capability has data changes (for SQL/ORM baseline tables)
    const needsTableEvidence = capabilities.some((c) => Boolean(c.data));
    const evidence: Record<string, RepoEvidence> = {};
    if (needsTableEvidence) {
      for (const repoKey of repoKeys) {
        const ev = loadSingleRepoEvidence(spaceDir, repoKey, defaultFileCache, { includeHeavyEvidence: false });
        if (ev) evidence[repoKey] = ev;
      }
    }

    spaceModel = {
      root_dir: spaceDir,
      config,
      domains,
      glossary,
      ...(design_system ? { design_system } : {}),
      systems,
      externals,
      unassigned_stores: [],
      unassigned_topics: [],
      flows: [],
      plans: [],
      initiatives,
      capabilities,
      evidence,
      problems,
    };

    const rawEdges = scopeEntityIds.size > 0 ? store.getEdgesForScope([...scopeEntityIds]) : [];
    edges = rawEdges.map(mapStoredEdgeToDerived);
  } else {
    // Small workspace: load full space without heavy evidence (call-graph / screens)
    spaceModel = loadSpace(spaceDir, defaultFileCache, { includeHeavyEvidence: false });
    const index = buildIndex(spaceModel);
    edges = index.edges;
  }

  const serializedCapabilities = spaceModel.capabilities.map((cap) => {
    const revList = listCapabilityRevisions(cap);
    return serializeCapabilitySnapshot(spaceModel, cap, cap, baseCompiledTokens, revList.revisions);
  });

  const capPayloadById = new Map(serializedCapabilities.map((c) => [c.id, c]));
  const serializedInitiatives = spaceModel.initiatives.map((init) => {
    const validation = evaluateInitiative(spaceModel, init);
    const capability_summaries = init.manifest.capabilities.map((ref) => {
      const cap = capPayloadById.get(ref.capability);
      const readiness = cap?.readiness ?? [];
      const in_review_revisions = (cap?.revisions ?? [])
        .filter((r) => r.status === "in_review")
        .map((r) => ({
          id: r.id,
          summary: r.summary,
          author: r.author,
          is_stale: r.is_stale,
          ...(r.issue ? { issue: r.issue } : {}),
        }));
      return {
        capability_id: ref.capability,
        ...(cap ? { slug: cap.slug, title: cap.manifest.title } : {}),
        role: ref.role,
        ...(ref.summary ? { summary: ref.summary } : {}),
        disposition: cap?.manifest.approach.disposition ?? ref.disposition,
        ...(cap ? { posture: cap.manifest.posture } : {}),
        passed: cap ? cap.validation.passed : false,
        ready_changes: readiness.filter((r) => r.status === "ready").length,
        blocked_changes: readiness.filter((r) => r.status === "blocked").length,
        draft_changes: readiness.filter((r) => r.status === "draft").length,
        in_review_count: in_review_revisions.length,
        in_review_revisions,
      };
    });
    return {
      id: init.id,
      slug: init.slug,
      manifest: init.manifest,
      validation,
      capability_summaries,
    };
  });

  return {
    workspace,
    project_id: effectiveProject ?? null,
    config: spaceModel.config,
    ...(hasGithubMeta ? { github: githubMeta } : {}),
    domains: spaceModel.domains,
    glossary: spaceModel.glossary,
    ...(design_system
      ? {
          design_system: {
            direction: design_system.direction,
            components: design_system.components,
            tokens: baseCompiledTokens ?? [],
          },
        }
      : {}),
    systems: spaceModel.systems,
    externals: spaceModel.externals,
    unassigned_stores: spaceModel.unassigned_stores,
    unassigned_topics: spaceModel.unassigned_topics,
    flows: [],
    edges,
    gaps: [],
    roles: {},
    evidence: {},
    component_code_info: {},
    problems: spaceModel.problems,
    plans: [],
    initiatives: serializedInitiatives,
    capabilities: serializedCapabilities,
  };
}
