import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import {
  applyPlan,
  buildSpaceBindings,
  buildSpaceGapLedger,
  buildIndex,
  buildStepGraph,
  checkPlanDrift,
  checkProjectionBoundaries,
  compileDtcgTokens,
  computeCapabilityCoverage,
  computeChangeReadiness,
  computeCompleteness,
  computeTriggerReachability,
  defaultFileCache,
  deriveSurfaceCountsByModule,
  detectWorkspaceGitHubMeta,
  diffCapabilitySnapshots,
  discoverWorkspaces,
  evaluateCapability,
  evaluateCapabilityRevision,
  evaluateComponentHandlers,
  evaluateInitiative,
  evaluatePlanGates,
  findTriggerSymbol,
  getSupersededPlanSlugs,
  isPlanSupersededByCapability,
  listCapabilityRevisions,
  loadJsonObjectSafe,
  loadSpace,
  MAX_EXPANDED_SYSTEMS,
  mapGraphVersion,
  openSpaceStore,
  queryContext,
  queryFind,
  queryImpact,
  queryTrace,
  readIndexedMap,
  readMapCatalogue,
  readSpaceConfig,
  reconcilePlanAgainstSpace,
  resolveComponentEvidence,
  resolveSpaceDir,
  summarizeAmendments,
  synthesizeCapabilityDiff,
  type CapabilitySemanticDiff,
  type ContextFocus,
  type LoadedCapability,
  type LoadedCapabilityRevision,
  type LoadedCapabilitySnapshot,
  type SpaceModel,
  type SpaceStore,
} from "@groundwork/core";
import type {
  CallGraphEdge,
  CallGraphEvidence,
  CallGraphLogicNode,
  CallGraphSymbol,
  CapabilityRevisionSummary,
  MapView,
  ScreenBlueprintEvidence,
  WalkthroughsFile,
} from "@groundwork/schema";
import yaml from "js-yaml";
import { serializeEntityDetail } from "./entity-detail.js";
import { LegacySpaceCache } from "./legacy-space-cache.js";
import {
  MIME_TYPES,
  countSubdirs,
  isPathInside,
  listSubdirNames,
  readCachedEvidenceJson,
  readCodeTree,
  recordRequestStart,
  sendJson,
  serverTimingHeader,
} from "./server-utils.js";
import { isIndexInput, WorkspaceIndexer, workspaceIncludesFile, type IndexedSpace } from "./workspace-indexer.js";

export interface ServeOptions {
  readonly groundworkRoot: string;
  readonly port: number;
  readonly uiDistDir?: string;
}

class IndexNotReadyError extends Error {}

function summarizeSpaceFast(spaceDir: string): {
  name?: string;
  description: string;
  systems_count: number;
  components_count: number;
  plans_count: number;
  initiatives_count: number;
  capabilities_count: number;
  repos_count: number;
} {
  let config: { name?: string; description?: string; repos?: Record<string, unknown> } | undefined;
  for (const candidate of ["space.yaml", "workspace.yaml", "project.yaml"]) {
    const p = path.join(spaceDir, candidate);
    if (fs.existsSync(p)) {
      config = defaultFileCache.readYaml<{ name?: string; description?: string; repos?: Record<string, unknown> }>(p);
      if (config) break;
    }
  }
  const systemsDir = path.join(spaceDir, "systems");
  let systems_count = 0;
  let components_count = 0;
  if (fs.existsSync(systemsDir)) {
    for (const entry of fs.readdirSync(systemsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      systems_count += 1;
      components_count += countSubdirs(path.join(systemsDir, entry.name, "components"));
    }
  }
  const initiatives_count = countSubdirs(path.join(spaceDir, "initiatives"));
  const capabilitySlugs = new Set(listSubdirNames(path.join(spaceDir, "capabilities")));
  const capabilities_count = capabilitySlugs.size;
  const planSlugs = listSubdirNames(path.join(spaceDir, "plans"));
  const plans_count = planSlugs.filter((slug) => !capabilitySlugs.has(slug)).length;
  const repos_count = Object.keys(config?.repos ?? {}).length;
  return {
    name: config?.name,
    description: config?.description ?? "",
    systems_count,
    components_count,
    plans_count,
    initiatives_count,
    capabilities_count,
    repos_count,
  };
}

function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

function isSafeSlug(slug: string): boolean {
  return Boolean(slug) && !slug.includes("..") && !slug.includes("/") && !slug.includes("\\") && SAFE_SLUG_RE.test(slug);
}

function readRootCapabilityRevisionId(capDir: string): string | undefined {
  const manifestPath = path.join(capDir, "capability.yaml");
  if (!fs.existsSync(manifestPath)) return undefined;
  try {
    const raw = yaml.load(fs.readFileSync(manifestPath, "utf8")) as { revision?: { id?: string } } | undefined;
    return typeof raw?.revision?.id === "string" && raw.revision.id.trim() ? raw.revision.id.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves a capability design/asset file path, optionally scoped to a revision (`&rev=<revId>`).
 * Resolution order when `revId` is present:
 *   1. If `capabilities/<slug>/revisions/<revId>` exists:
 *      - `revisions/<revId>/design/<relFile>`
 *      - `revisions/<revId>/<relFile>`
 *      - fallback to shared `capabilities/<slug>/assets/<relFile>` (or `capabilities/<slug>/<relFile>` when `relFile` starts with `assets/`)
 *   2. Else if `revId === root.manifest.revision?.id`:
 *      - root `capabilities/<slug>/design/<relFile>`
 *      - root `capabilities/<slug>/<relFile>`
 */
function resolveCapabilityFileForRev(
  spaceDir: string,
  capabilitySlug: string,
  relFile: string,
  revId?: string,
): { designRoot: string; targetPath: string } | undefined {
  const capDir = path.resolve(spaceDir, "capabilities", capabilitySlug);
  const rootDesignDir = path.join(capDir, "design");

  if (revId) {
    const revDir = path.join(capDir, "revisions", revId);
    const revDesignDir = path.join(revDir, "design");
    if (fs.existsSync(revDir) && fs.statSync(revDir).isDirectory()) {
      const candidates = [
        path.resolve(revDesignDir, relFile),
        path.resolve(revDir, relFile),
        path.resolve(capDir, "assets", relFile),
        ...(relFile.replace(/\\/g, "/").startsWith("assets/") ? [path.resolve(capDir, relFile)] : []),
      ];
      for (const cand of candidates) {
        if (isPathInside(spaceDir, cand) && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          return { designRoot: revDesignDir, targetPath: cand };
        }
      }
      return undefined;
    }

    // If the revision was promoted & its directory removed, check if revId matches root.manifest.revision.id
    const rootRevId = readRootCapabilityRevisionId(capDir);
    if (rootRevId !== revId) {
      return undefined;
    }
  }

  const candidateFromDesign = path.resolve(rootDesignDir, relFile);
  const candidateFromCap = path.resolve(capDir, relFile);
  const targetPath = fs.existsSync(candidateFromDesign) ? candidateFromDesign : candidateFromCap;
  if (isPathInside(spaceDir, targetPath) && fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
    return { designRoot: rootDesignDir, targetPath };
  }
  return undefined;
}

function serializeCapabilitySnapshot(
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

export interface SerializedCapabilityRevisionPayload {
  readonly revision: CapabilityRevisionSummary;
  readonly capability: ReturnType<typeof serializeCapabilitySnapshot>;
  readonly against_rev_id: string;
  readonly against_label: string;
  readonly diff: CapabilitySemanticDiff;
}

export function serializeCapabilityRevision(
  groundworkRoot: string,
  wsId: string,
  capabilitySlug: string,
  revSlug: string,
  opts: { projectId?: string; against?: string } = {},
): SerializedCapabilityRevisionPayload {
  const workspaces = discoverWorkspaces(groundworkRoot);
  const ws = workspaces.find((w) => w.id === wsId || w.id === `workspace:${wsId}`);
  if (!ws) throw new Error(`Workspace not found: ${wsId}`);
  const effectiveProject = opts.projectId ?? (ws.mode === "multi-project" ? ws.projects[0] : undefined);
  const spaceDir = resolveSpaceDir(ws, effectiveProject);
  const space = loadSpace(spaceDir);
  const cap = space.capabilities.find(
    (c) => c.slug === capabilitySlug || c.id === capabilitySlug || c.id === `capability:${capabilitySlug}`,
  );
  if (!cap) throw new Error(`Capability not found: ${capabilitySlug}`);

  const revList = listCapabilityRevisions(cap);
  const baseCompiledTokens = space.design_system?.tokens
    ? compileDtcgTokens(space.design_system.tokens as Record<string, unknown>).tokens
    : undefined;

  const matchedRev = cap.revisions.find((r) => r.meta.id === revSlug);
  const isAcceptedRootRev = !matchedRev && cap.manifest.revision?.id === revSlug;

  if (!matchedRev && !isAcceptedRootRev) {
    throw new Error(`Revision '${revSlug}' not found on capability '${cap.slug}'`);
  }

  const targetSnapshot: LoadedCapabilitySnapshot = matchedRev ? matchedRev.snapshot : cap;
  const targetDir = matchedRev ? matchedRev.dir : cap.dir;
  const revisionSummary: CapabilityRevisionSummary = matchedRev
    ? revList.revisions.find((r) => r.id === matchedRev.meta.id)!
    : revList.accepted;

  const against = opts.against?.trim() || "base";
  let baseSnapshot: LoadedCapabilitySnapshot;
  let baseDir: string;
  let against_rev_id: string;
  let against_label: string;

  if (against === "accepted") {
    baseSnapshot = cap;
    baseDir = cap.dir;
    against_rev_id = cap.manifest.revision?.id ?? "initial";
    against_label = "Accepted";
  } else if (against === "base") {
    if (matchedRev) {
      const archived = cap.revisions.find((r) => r.meta.id === matchedRev.meta.base_rev_id);
      if (archived) {
        baseSnapshot = archived.snapshot;
        baseDir = archived.dir;
        against_rev_id = archived.meta.id;
        against_label = archived.meta.id;
      } else {
        baseSnapshot = cap;
        baseDir = cap.dir;
        against_rev_id = cap.manifest.revision?.id ?? "initial";
        against_label = "Accepted";
      }
    } else {
      const prev = cap.revisions.find((r) => r.meta.superseded_by === revSlug);
      if (prev) {
        baseSnapshot = prev.snapshot;
        baseDir = prev.dir;
        against_rev_id = prev.meta.id;
        against_label = prev.meta.id;
      } else {
        baseSnapshot = cap;
        baseDir = cap.dir;
        against_rev_id = revSlug;
        against_label = "Accepted";
      }
    }
  } else if (cap.manifest.revision?.id === against) {
    baseSnapshot = cap;
    baseDir = cap.dir;
    against_rev_id = against;
    against_label = "Accepted";
  } else {
    const other = cap.revisions.find((r) => r.meta.id === against);
    if (!other) {
      throw new Error(`Comparison revision '${against}' not found on capability '${cap.slug}'`);
    }
    baseSnapshot = other.snapshot;
    baseDir = other.dir;
    against_rev_id = other.meta.id;
    against_label = other.meta.id;
  }

  const capability = serializeCapabilitySnapshot(
    space,
    cap,
    targetSnapshot,
    baseCompiledTokens,
    revList.revisions,
    matchedRev,
  );
  const diff = diffCapabilitySnapshots(baseSnapshot, targetSnapshot, { baseDir, targetDir });

  return {
    revision: revisionSummary,
    capability,
    against_rev_id,
    against_label,
    diff,
  };
}

export function serializeSpace(groundworkRoot: string, wsId: string, projectId?: string, includeFindings = true) {
  const workspaces = discoverWorkspaces(groundworkRoot);
  const ws = workspaces.find((w) => w.id === wsId || w.id === `workspace:${wsId}`);
  if (!ws) throw new Error(`Workspace not found: ${wsId}`);
  const effectiveProject = projectId ?? (ws.mode === "multi-project" ? ws.projects[0] : undefined);
  const spaceDir = resolveSpaceDir(ws, effectiveProject);
  const space = loadSpace(spaceDir, undefined, { includeHeavyEvidence: includeFindings });
  const stepGraph = buildStepGraph(space);
  const bindings = buildSpaceBindings(space, stepGraph);
  const index = buildIndex(space, { stepGraph, bindings });
  const completeness = computeCompleteness(space, { stepGraph, bindings });
  const ledger = includeFindings
    ? buildSpaceGapLedger({ model: space, index, completeness, stepGraph, bindings })
    : undefined;

  const supersededPlanSlugs = getSupersededPlanSlugs(space);
  const plans = space.plans
    .filter((p) => !supersededPlanSlugs.has(p.slug) && !isPlanSupersededByCapability(space, p.slug))
    .map((p) => {
    const applied = applyPlan(space, p.id);
    const afterIndex = buildIndex(applied.after);
    const drift = checkPlanDrift(p, applied.before);
    const gateReady = evaluatePlanGates(space, p, "ready");
    const gateDraft = evaluatePlanGates(space, p, "draft");
    const reconciliation = reconcilePlanAgainstSpace(space, p);
    const patchTokens =
      p.manifest.pillars.design.applicable && p.design?.tokens_patch
        ? loadJsonObjectSafe(path.resolve(path.dirname(path.resolve(p.dir, p.manifest.pillars.design.file)), p.design.tokens_patch))
        : undefined;
    const compiledTokens =
      space.design_system?.tokens || patchTokens
        ? compileDtcgTokens(space.design_system?.tokens as Record<string, unknown> | undefined, patchTokens)
        : undefined;
    return {
      id: p.id,
      slug: p.slug,
      manifest: p.manifest,
      changes: p.changes,
      design: p.design,
      ...(compiledTokens ? { compiled_tokens: compiledTokens.tokens } : {}),
      execution: p.execution,
      progress: p.progress,
      proof: p.proof,
      reviews: p.reviews,
      diff: applied.diff,
      apply_errors: applied.errors,
      after_systems: applied.after.systems,
      after_edges: afterIndex.edges,
      drift,
      gate_ready: gateReady,
      gate_draft: gateDraft,
      reconciliation,
    };
  });

  const component_code_info: Record<string, unknown> = {};

  for (const sys of space.systems) {
    for (const comp of sys.components) {
      const resolved = resolveComponentEvidence(space, sys, comp);
      const surfaceCounts = deriveSurfaceCountsByModule(resolved.surfaces, resolved.package_root?.path);
      const repoCg = resolved.home_repo ? space.evidence[resolved.home_repo]?.call_graph : undefined;
      const pkgRoot = resolved.package_root?.path;
      let call_graph_summary:
        | {
            readonly symbols_count: number;
            readonly edges_count: number;
            readonly di_edges_count: number;
            readonly wrappers_count: number;
            readonly logic_symbols_count: number;
          }
        | undefined;
      if (repoCg) {
        const compSyms =
          pkgRoot && pkgRoot !== "."
            ? repoCg.symbols.filter((s) => s.package_root === pkgRoot || s.file.startsWith(`${pkgRoot}/`))
            : repoCg.symbols;
        const compSymIds = new Set(compSyms.map((s) => s.id));
        const compEdges = repoCg.edges.filter((e) => compSymIds.has(e.from_symbol));
        const compWrappers = repoCg.wrappers.filter((w) => compSymIds.has(w.symbol_id));
        const logicCount = compSyms.filter((s) => (repoCg.logic_by_symbol[s.id]?.length ?? 0) > 0).length;
        call_graph_summary = {
          symbols_count: compSyms.length,
          edges_count: compEdges.length,
          di_edges_count: compEdges.filter((e) => e.resolved_via === "di_interface").length,
          wrappers_count: compWrappers.length,
          logic_symbols_count: logicCount,
        };
      }
      const repoScreens = resolved.home_repo ? space.evidence[resolved.home_repo]?.screens : undefined;
      let screens_summary:
        | {
            readonly screens_count: number;
            readonly nav_links_count: number;
            readonly overlays_count: number;
            readonly api_calls_count: number;
          }
        | undefined;
      if (repoScreens && repoScreens.screens.length > 0) {
        const compScreens =
          pkgRoot && pkgRoot !== "."
            ? repoScreens.screens.filter((s) => s.package_root === pkgRoot || s.file.startsWith(`${pkgRoot}/`))
            : repoScreens.screens;
        if (compScreens.length > 0) {
          screens_summary = {
            screens_count: compScreens.length,
            nav_links_count: compScreens.reduce((acc, s) => acc + s.nav_links.length, 0),
            overlays_count: compScreens.reduce((acc, s) => acc + s.blocks.filter((b) => b.overlay).length, 0),
            api_calls_count: compScreens.reduce((acc, s) => acc + s.api_calls.length, 0),
          };
        }
      }
      component_code_info[comp.id] = {
        home_repo: resolved.home_repo,
        home_path: resolved.home_path,
        web_url: resolved.web_url,
        git_ref: resolved.git_ref,
        repo_subpath: resolved.repo_subpath,
        package_root: resolved.package_root,
        submodule: resolved.submodule,
        package_structure: resolved.package_structure,
        workspace_harnesses: resolved.workspace_harnesses,
        surface_counts_by_module: Object.fromEntries(surfaceCounts.entries()),
        matched_surfaces: resolved.surfaces,
        handlers_coverage: evaluateComponentHandlers(
          space,
          sys,
          comp,
          bindings.byComponent.get(comp.id),
        ),
        ...(call_graph_summary ? { call_graph_summary } : {}),
        ...(screens_summary ? { screens_summary } : {}),
      };
    }
  }

  // Strip heavy call_graph & screens payloads from /api/space (served on-demand via /api/call-graph & /api/screens)
  const lightEvidence: Record<string, unknown> = {};
  for (const [k, ev] of Object.entries(space.evidence)) {
    const { call_graph, screens, ...rest } = ev;
    lightEvidence[k] = {
      ...rest,
      ...(call_graph
        ? {
            call_graph_summary: {
              symbols_count: call_graph.symbols.length,
              edges_count: call_graph.edges.length,
              wrappers_count: call_graph.wrappers.length,
              logic_symbols_count: Object.keys(call_graph.logic_by_symbol).length,
            },
          }
        : {}),
      ...(screens
        ? {
            screens_summary: {
              screens_count: screens.screens.length,
            },
          }
        : {}),
    };
  }

  const baseCompiledTokens = space.design_system?.tokens
    ? compileDtcgTokens(space.design_system.tokens as Record<string, unknown>).tokens
    : undefined;

  const capabilities = space.capabilities.map((cap) => {
    const revList = listCapabilityRevisions(cap);
    return serializeCapabilitySnapshot(space, cap, cap, baseCompiledTokens, revList.revisions);
  });

  const capPayloadById = new Map(capabilities.map((c) => [c.id, c]));
  const initiatives = space.initiatives.map((init) => {
    const validation = evaluateInitiative(space, init);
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

  const githubMeta = detectWorkspaceGitHubMeta(spaceDir, space.config);
  const hasGithubMeta = Boolean(githubMeta.repo || githubMeta.issues_url || githubMeta.ui_url);

  return {
    workspace: ws,
    project_id: effectiveProject ?? null,
    config: space.config,
    ...(hasGithubMeta ? { github: githubMeta } : {}),
    domains: space.domains,
    glossary: space.glossary,
    ...(space.design_system
      ? {
          design_system: {
            direction: space.design_system.direction,
            components: space.design_system.components,
            tokens: baseCompiledTokens ?? [],
          },
        }
      : {}),
    systems: space.systems,
    externals: space.externals,
    unassigned_stores: space.unassigned_stores,
    unassigned_topics: space.unassigned_topics,
    flows: space.flows,
    edges: index.edges,
    gaps: index.gaps,
    ...(ledger
      ? {
          quality: {
            counts: ledger.summary.by_layer,
            findings: ledger.entries.map(({ id, code, axis, layer, blocking, message, remediation }) => ({
              id, code, axis, layer, blocking, message, action: remediation.summary,
            })),
          },
        }
      : {}),
    roles: Object.fromEntries(index.rolesByComponent.entries()),
    completeness,
    evidence: lightEvidence,
    component_code_info,
    problems: [
      ...space.problems,
      ...index.problems,
      ...completeness.components.flatMap((c) => c.orientation?.problems ?? []),
    ],
    plans,
    initiatives,
    capabilities,
  };
}

function buildCallGraphApiPayload(
  callGraph: CallGraphEvidence,
  repoKey: string,
  opts: {
    pkgRoot?: string;
    symbolId?: string;
    file?: string;
    line?: number;
    symbol?: string;
    maxDepth: number;
  },
) {
  const pkgRoot = opts.pkgRoot && opts.pkgRoot !== "." ? opts.pkgRoot : undefined;
  const scopedSymbols = pkgRoot
    ? callGraph.symbols.filter((s) => s.package_root === pkgRoot || s.file.startsWith(`${pkgRoot}/`))
    : callGraph.symbols;
  const scopedSymSet = new Set(scopedSymbols.map((s) => s.id));
  const symById = new Map(callGraph.symbols.map((s) => [s.id, s]));

  const outDegree = new Map<string, number>();
  const inDegree = new Map<string, number>();
  const edgesByFrom = new Map<string, CallGraphEdge[]>();
  const edgesByTo = new Map<string, CallGraphEdge[]>();

  for (const e of callGraph.edges) {
    if (!e.to_symbol) continue;
    outDegree.set(e.from_symbol, (outDegree.get(e.from_symbol) ?? 0) + 1);
    inDegree.set(e.to_symbol, (inDegree.get(e.to_symbol) ?? 0) + 1);
    const outArr = edgesByFrom.get(e.from_symbol) ?? [];
    outArr.push(e);
    edgesByFrom.set(e.from_symbol, outArr);
    const inArr = edgesByTo.get(e.to_symbol) ?? [];
    inArr.push(e);
    edgesByTo.set(e.to_symbol, inArr);
  }

  const scopedEdges = callGraph.edges.filter((e) => scopedSymSet.has(e.from_symbol));
  const wrapperSet = new Set(callGraph.wrappers.map((w) => w.symbol_id));
  const scopedWrappers = callGraph.wrappers.filter((w) => scopedSymSet.has(w.symbol_id));

  // DI interface -> class bindings
  const diEdgeCountByClass = new Map<string, number>();
  for (const e of scopedEdges) {
    if (e.resolved_via === "di_interface" && e.to_symbol) {
      const target = symById.get(e.to_symbol);
      if (target?.parent_class) {
        diEdgeCountByClass.set(target.parent_class, (diEdgeCountByClass.get(target.parent_class) ?? 0) + 1);
      }
    }
  }
  const diBindings: { interface_name: string; class_name: string; file: string; edges_count: number }[] = [];
  for (const s of scopedSymbols) {
    if (s.kind === "class" && s.implements) {
      for (const iface of s.implements) {
        if (/^I[A-Z]/.test(iface)) {
          diBindings.push({
            interface_name: iface,
            class_name: s.name,
            file: s.file,
            edges_count: diEdgeCountByClass.get(s.name) ?? 0,
          });
        }
      }
    }
  }
  diBindings.sort((a, b) => b.edges_count - a.edges_count || a.interface_name.localeCompare(b.interface_name));

  // Resolve requested root symbol (either explicit symbolId or file/line/symbol lookup)
  let rootSym: CallGraphSymbol | undefined;
  if (opts.symbolId) {
    rootSym = symById.get(opts.symbolId);
  } else if (opts.file) {
    rootSym = findTriggerSymbol(
      callGraph,
      opts.file,
      opts.line ? [opts.line, opts.line] : undefined,
      opts.symbol,
    );
  }

  // Build BFS subgraph from rootSym (bounded to 80 nodes for crisp UI rendering)
  let subgraph:
    | {
        readonly root_symbol_id: string;
        readonly nodes: readonly CallGraphSymbol[];
        readonly edges: readonly CallGraphEdge[];
        readonly depth_by_symbol: Readonly<Record<string, number>>;
        readonly callers_of_root: readonly CallGraphSymbol[];
        readonly logic_by_symbol: Readonly<Record<string, readonly CallGraphLogicNode[]>>;
        readonly reachable_http_keys: readonly string[];
        readonly reachable_publish_channels: readonly string[];
        readonly has_dynamic_http_call: boolean;
        readonly truncated: boolean;
      }
    | undefined;

  if (rootSym) {
    const MAX_NODES = 80;
    const depthBySym: Record<string, number> = {};
    const visitedNodes: CallGraphSymbol[] = [];
    const subEdges: CallGraphEdge[] = [];
    const seenEdge = new Set<string>();
    const queue: Array<{ id: string; depth: number }> = [{ id: rootSym.id, depth: 0 }];
    let truncated = false;

    while (queue.length > 0) {
      const { id, depth } = queue.shift()!;
      if (depthBySym[id] !== undefined) continue;
      if (visitedNodes.length >= MAX_NODES) {
        truncated = true;
        break;
      }
      const sym = symById.get(id);
      if (!sym) continue;
      depthBySym[id] = depth;
      visitedNodes.push(sym);

      if (depth < opts.maxDepth) {
        for (const e of edgesByFrom.get(id) ?? []) {
          if (!e.to_symbol) continue;
          const ek = `${e.from_symbol}|${e.to_symbol}|${e.line}`;
          if (!seenEdge.has(ek)) {
            seenEdge.add(ek);
            subEdges.push(e);
          }
          if (depthBySym[e.to_symbol] === undefined) {
            queue.push({ id: e.to_symbol, depth: depth + 1 });
          }
        }
      }
    }

    const includedSet = new Set(visitedNodes.map((n) => n.id));
    const filteredEdges = subEdges.filter((e) => e.to_symbol && includedSet.has(e.to_symbol));
    const callersOfRoot = (edgesByTo.get(rootSym.id) ?? [])
      .map((e) => symById.get(e.from_symbol))
      .filter((s): s is CallGraphSymbol => Boolean(s))
      .filter((s, i, arr) => arr.findIndex((x) => x.id === s.id) === i)
      .slice(0, 20);

    const subLogic: Record<string, readonly CallGraphLogicNode[]> = {};
    for (const n of visitedNodes) {
      const l = callGraph.logic_by_symbol[n.id];
      if (l && l.length > 0) subLogic[n.id] = l;
    }

    const reach = computeTriggerReachability(callGraph, rootSym.id, opts.maxDepth);
    subgraph = {
      root_symbol_id: rootSym.id,
      nodes: visitedNodes,
      edges: filteredEdges,
      depth_by_symbol: depthBySym,
      callers_of_root: callersOfRoot,
      logic_by_symbol: subLogic,
      reachable_http_keys: [...reach.reachableHttpKeys].sort(),
      reachable_publish_channels: [...reach.reachablePublishChannels].sort(),
      has_dynamic_http_call: reach.hasDynamicHttpCall,
      truncated,
    };
  }

  // Compact symbol catalog for component-level explorer (functions/methods/arrows sorted by connectivity)
  const symbolCatalog = scopedSymbols
    .filter((s) => s.kind === "function" || s.kind === "method" || s.kind === "arrow")
    .map((s) => ({
      id: s.id,
      name: s.parent_class ? `${s.parent_class}.${s.name}` : s.name,
      kind: s.kind,
      file: s.file,
      lines: s.lines,
      exported: Boolean(s.exported),
      out_degree: outDegree.get(s.id) ?? 0,
      in_degree: inDegree.get(s.id) ?? 0,
      has_logic: (callGraph.logic_by_symbol[s.id]?.length ?? 0) > 0,
      is_wrapper: wrapperSet.has(s.id),
    }))
    .sort((a, b) => Number(b.has_logic) - Number(a.has_logic) || b.out_degree - a.out_degree || a.name.localeCompare(b.name))
    .slice(0, 400);

  return {
    available: true,
    repo_key: repoKey,
    commit: callGraph.commit,
    stats: {
      symbols_count: scopedSymbols.length,
      edges_count: scopedEdges.length,
      di_edges_count: scopedEdges.filter((e) => e.resolved_via === "di_interface").length,
      wrappers_count: scopedWrappers.length,
      logic_symbols_count: scopedSymbols.filter((s) => (callGraph.logic_by_symbol[s.id]?.length ?? 0) > 0).length,
    },
    wrappers: scopedWrappers,
    di_bindings: diBindings.slice(0, 100),
    symbol_catalog: symbolCatalog,
    ...(subgraph ? { subgraph } : {}),
  };
}

export function startServer(options: ServeOptions): http.Server {
  const { groundworkRoot, port, uiDistDir } = options;
  const sseClients = new Set<http.ServerResponse>();
  const storePool = new Map<string, { store: SpaceStore; inode: number }>();
  const spaceResponseCache = new LegacySpaceCache();
  const emit = (event: unknown) => {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of sseClients) client.write(data);
  };
  const indexer = new WorkspaceIndexer((space, state, result) => {
    emit({
      type: "map.index", workspace: space.workspace, project: space.project ?? null,
      revision: result.ok ? result.delta.revision : null, status: state.status,
      overview_version: result.ok ? result.overviewVersion : undefined,
    });
  });

  const getStoreForSpaceDir = (space: IndexedSpace): SpaceStore => {
    indexer.observe(space);
    const stats = fs.statSync(path.join(space.spaceDir, ".groundwork", "index.db"), { throwIfNoEntry: false });
    if (!stats?.isFile()) throw new IndexNotReadyError("Workspace index is being built");
    const entry = storePool.get(space.spaceDir);
    if (entry?.inode === stats.ino) return entry.store;
    if (entry) {
      entry.store.close();
      storePool.delete(space.spaceDir);
    }
    const store = openSpaceStore(space.spaceDir, { readOnly: true });
    if (!store.getRevision()) {
      store.close();
      throw new IndexNotReadyError("Workspace index is being built");
    }
    storePool.set(space.spaceDir, { store, inode: stats.ino });
    return store;
  };

  let cachedWorkspaces: { at: number; list: ReturnType<typeof discoverWorkspaces> } | undefined;
  const getWorkspaces = () => {
    const now = Date.now();
    if (cachedWorkspaces && now - cachedWorkspaces.at < 2000) return cachedWorkspaces.list;
    const list = discoverWorkspaces(groundworkRoot);
    cachedWorkspaces = { at: now, list };
    return list;
  };

  const resolveRequestSpaceDir = (reqUrl: URL): IndexedSpace | null => {
    const wsId = reqUrl.searchParams.get("workspace");
    const projectId = reqUrl.searchParams.get("project") ?? undefined;
    const workspaces = getWorkspaces();
    const ws = wsId
      ? workspaces.find((w) => w.id === wsId || w.id === `workspace:${wsId}`)
      : workspaces[0];
    if (!ws) return null;
    const effectiveProject = projectId ?? (ws.mode === "multi-project" ? ws.projects[0] : undefined);
    return { spaceDir: resolveSpaceDir(ws, effectiveProject), workspace: ws.id, project: effectiveProject };
  };

  // Watch bundled and registered workspace roots, including external pointers.
  const watchers: fs.FSWatcher[] = [];
  const watchedDirs = new Set<string>();
  const legacySpaces = new Map<string, IndexedSpace>();
  const reloadTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const broadcastReload = (file: string) => {
    for (const [spaceDir, space] of legacySpaces) {
      if (!workspaceIncludesFile(space, file)) continue;
      spaceResponseCache.invalidate(space.workspace, space.project);
      clearTimeout(reloadTimers.get(spaceDir));
      reloadTimers.set(spaceDir, setTimeout(() => {
        reloadTimers.delete(spaceDir);
        emit({ type: "reload", workspace: space.workspace, project: space.project ?? null });
      }, 150));
    }
  };

  const addWatchDir = (dir: string) => {
    const abs = path.resolve(dir);
    if (watchedDirs.has(abs) || !fs.existsSync(abs)) return;
    try {
      watchers.push(
        fs.watch(abs, { recursive: true }, (_event, filename) => {
          if (!filename || filename.split(path.sep).some(part => part === ".groundwork" || part === ".git")) return;
          cachedWorkspaces = undefined;
          const file = path.join(abs, filename);
          if (isIndexInput(file)) indexer.changed(file);
          broadcastReload(file);
        }),
      );
      watchedDirs.add(abs);
    } catch {
      // Ignore watch errors on unsupported platforms
    }
  };

  for (const dirName of ["examples", "workspaces"]) {
    addWatchDir(path.join(groundworkRoot, dirName));
  }
  for (const ws of discoverWorkspaces(groundworkRoot)) {
    addWatchDir(ws.root_dir);
  }

  const server = http.createServer(async (req, res) => {
    recordRequestStart(res);
    const reqUrl = new URL(req.url ?? "/", `http://localhost:${port}`);
    const pathname = reqUrl.pathname;

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    try {
      // SSE live reload stream
      if (pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "Access-Control-Allow-Origin": "*",
        });
        res.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`);
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (pathname === "/api/workspaces") {
        const workspaces = discoverWorkspaces(groundworkRoot);
        const enriched = workspaces.map((ws) => {
          if (ws.mode === "single-space") {
            try {
              const summary = summarizeSpaceFast(ws.root_dir);
              return {
                ...ws,
                description: summary.description,
                systems_count: summary.systems_count,
                components_count: summary.components_count,
                plans_count: summary.plans_count,
                initiatives_count: summary.initiatives_count,
                capabilities_count: summary.capabilities_count,
                repos_count: summary.repos_count,
                project_summaries: [],
              };
            } catch {
              return {
                ...ws,
                description: "",
                systems_count: 0,
                components_count: 0,
                plans_count: 0,
                initiatives_count: 0,
                capabilities_count: 0,
                repos_count: 0,
                project_summaries: [],
              };
            }
          }
          const project_summaries = ws.projects.map((pid) => {
            try {
              const pDir = resolveSpaceDir(ws, pid);
              const summary = summarizeSpaceFast(pDir);
              return {
                id: pid,
                name: summary.name ?? pid.replace(/^project:/, ""),
                description: summary.description,
                systems_count: summary.systems_count,
                components_count: summary.components_count,
                plans_count: summary.plans_count,
                initiatives_count: summary.initiatives_count,
                capabilities_count: summary.capabilities_count,
                repos_count: summary.repos_count,
              };
            } catch {
              return {
                id: pid,
                name: pid.replace(/^project:/, ""),
                description: "",
                systems_count: 0,
                components_count: 0,
                plans_count: 0,
                initiatives_count: 0,
                capabilities_count: 0,
                repos_count: 0,
              };
            }
          });
          return {
            ...ws,
            description: `${project_summaries.length} independent projects`,
            systems_count: project_summaries.reduce((a, p) => a + p.systems_count, 0),
            components_count: project_summaries.reduce((a, p) => a + p.components_count, 0),
            plans_count: project_summaries.reduce((a, p) => a + p.plans_count, 0),
            initiatives_count: project_summaries.reduce((a, p) => a + p.initiatives_count, 0),
            capabilities_count: project_summaries.reduce((a, p) => a + p.capabilities_count, 0),
            repos_count: project_summaries.reduce((a, p) => a + p.repos_count, 0),
            project_summaries,
          };
        });
        sendJson(res, 200, { workspaces: enriched });
        return;
      }

      if (pathname === "/api/space") {
        const space = resolveRequestSpaceDir(reqUrl);
        if (!space) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        addWatchDir(space.spaceDir);
        legacySpaces.set(space.spaceDir, space);
        const cached = await spaceResponseCache.get({ groundworkRoot, workspace: space.workspace, project: space.project });
        if (res.destroyed) return;
        const acceptsGzip = typeof req.headers["accept-encoding"] === "string" && req.headers["accept-encoding"].includes("gzip");
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
          ...serverTimingHeader(res),
          ...(acceptsGzip ? { "Content-Encoding": "gzip" } : {}),
        });
        res.end(acceptsGzip ? cached.gzip : cached.json);
        return;
      }

      if (pathname === "/api/map") {
        const space = resolveRequestSpaceDir(reqUrl);
        if (!space) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        addWatchDir(space.spaceDir);
        const state = indexer.observe(space);
        const scope = {
          expanded: reqUrl.searchParams.getAll("expand").slice(0, MAX_EXPANDED_SYSTEMS),
          selected: reqUrl.searchParams.get("select") ?? undefined,
        };
        let indexed: ReturnType<typeof readIndexedMap> = null;
        try {
          indexed = readIndexedMap(space.spaceDir, scope);
        } catch (error) {
          // A missing or unreadable DB must not block the authored catalogue.
          if (!(error as { code?: string }).code?.startsWith("ERR_SQLITE")) throw error;
        }
        const graph = indexed?.graph ?? readMapCatalogue(space.spaceDir);
        const payload: MapView = {
          status: state.status === "error" ? "error" : indexed ? "ready" : "indexing",
          message: state.message,
          revision: indexed?.revision ?? null,
          graph_version: mapGraphVersion(graph),
          graph,
          selected_system: indexed?.selected_system,
        };
        const etag = `"${payload.graph_version}:${payload.status}:${payload.revision ?? "none"}"`;
        res.setHeader("ETag", etag);
        res.setHeader("Vary", "Accept-Encoding");
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, { "Cache-Control": "private, no-cache" });
          res.end();
          return;
        }
        const body = Buffer.from(JSON.stringify(payload));
        const gzip = req.headers["accept-encoding"]?.split(",").some(entry => /^\s*gzip\s*(?:;\s*q=(?!0(?:\.0*)?\s*$)[\d.]+\s*)?$/i.test(entry));
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "private, no-cache",
          "Access-Control-Allow-Origin": "*",
          ...(gzip ? { "Content-Encoding": "gzip" } : {}),
        });
        res.end(gzip ? zlib.gzipSync(body, { level: 1 }) : body);
        return;
      }

      if (pathname === "/api/quality") {
        const space = resolveRequestSpaceDir(reqUrl);
        if (!space) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const state = indexer.observe(space);
        let quality: ReturnType<SpaceStore["getQualityOverview"]>;
        let byClass: ReturnType<SpaceStore["getGapClassCounts"]> | undefined;
        try {
          const store = getStoreForSpaceDir(space);
          quality = store.getQualityOverview();
          if (quality) byClass = store.getGapClassCounts();
        } catch (error) {
          if (state.status === "error") throw new Error(state.message ?? "Workspace index update failed");
          throw error;
        }
        if (!quality) {
          if (state.status === "error") throw new Error(state.message ?? "Workspace index update failed");
          throw new IndexNotReadyError("Workspace quality is being indexed");
        }
        sendJson(res, 200, {
          ...quality,
          quality: { ...quality.quality, ...(byClass ? { by_class: byClass } : {}) },
          workspace: { id: space.workspace },
          project_id: space.project ?? null,
        });
        return;
      }

      if (pathname === "/api/map/entity") {
        const space = resolveRequestSpaceDir(reqUrl);
        const id = reqUrl.searchParams.get("id");
        if (!space || !id) {
          sendJson(res, 400, { error: "Missing workspace or entity ID" });
          return;
        }
        const detail = getStoreForSpaceDir(space).getMapEntityDetail(id);
        sendJson(res, detail ? 200 : 404, detail ?? { error: "Entity not found" });
        return;
      }

      if (pathname === "/api/entity-detail") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        const id = reqUrl.searchParams.get("id") ?? "";
        if (!resolved || !id) {
          sendJson(res, 400, { error: "Missing workspace or entity ID" });
          return;
        }
        addWatchDir(resolved.spaceDir);
        const workspaces = getWorkspaces();
        const ws = workspaces.find((w) => w.id === resolved.workspace);
        if (!ws) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        const detail = serializeEntityDetail({
          spaceDir: resolved.spaceDir,
          workspace: ws,
          effectiveProject: resolved.project,
          entityId: id,
          store,
          readCachedEvidenceJson,
        });
        if (!detail) {
          sendJson(res, 404, { error: `Entity not found: ${id}` });
          return;
        }
        const body = Buffer.from(JSON.stringify(detail));
        const acceptsGzip = typeof req.headers["accept-encoding"] === "string" && req.headers["accept-encoding"].includes("gzip");
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
          ...serverTimingHeader(res),
          ...(acceptsGzip ? { "Content-Encoding": "gzip" } : {}),
        });
        res.end(acceptsGzip ? zlib.gzipSync(body, { level: 1 }) : body);
        return;
      }

      // ── Sliced SQLite-backed read endpoints (fast UI & AI queries) ──────────
      if (pathname === "/api/store/stats") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        if (!resolved) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        sendJson(res, 200, store.getStats());
        return;
      }

      if (pathname === "/api/graph") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        if (!resolved) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        sendJson(res, 200, {
          revision: store.getRevision(),
          systems: store.listEntities({ kind: "system" }).map((r) => JSON.parse(r.payload_json)),
          components: store.listEntities({ kind: "component" }).map((r) => JSON.parse(r.payload_json)),
          externals: store.listEntities({ kind: "external" }).map((r) => JSON.parse(r.payload_json)),
          stores: store.listEntities({ kind: "store" }).map((r) => JSON.parse(r.payload_json)),
          topics: store.listEntities({ kind: "topic" }).map((r) => JSON.parse(r.payload_json)),
          edges: store.getAllEdges(),
          metrics: store.getComponentMetrics(),
        });
        return;
      }

      if (pathname === "/api/entity") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        const id = reqUrl.searchParams.get("id") ?? "";
        if (!resolved || !id) {
          sendJson(res, 400, { error: "Missing workspace or entity id" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        const entity = store.getEntity(id);
        if (!entity) {
          sendJson(res, 404, { error: `Entity not found: ${id}` });
          return;
        }
        const edges = store.getEdgesForEntity(id);
        const steps =
          entity.kind === "handler" || entity.kind === "procedure"
            ? store.getStepsForContainer(id)
            : store.getStepsTargeting(id);
        const gaps =
          entity.kind === "component"
            ? store.queryGaps({ component_id: id, limit: 100 })
            : entity.kind === "system"
              ? store.queryGaps({ system_id: id, limit: 100 })
              : [];
        sendJson(res, 200, {
          revision: store.getRevision(),
          entity: { ...entity, payload: JSON.parse(entity.payload_json) },
          edges,
          steps,
          gaps,
        });
        return;
      }

      if (pathname === "/api/component/surfaces") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        const id = reqUrl.searchParams.get("id") ?? "";
        if (!resolved || !id) {
          sendJson(res, 400, { error: "Missing workspace or component id" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        const facet = reqUrl.searchParams.get("facet") ?? undefined;
        const status = reqUrl.searchParams.get("status") ?? undefined;
        sendJson(res, 200, {
          revision: store.getRevision(),
          component_id: id,
          surfaces: store.getSurfacesForComponent(id, { facet, status }),
        });
        return;
      }

      if (pathname === "/api/component/screens") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        const id = reqUrl.searchParams.get("id") ?? "";
        if (!resolved || !id) {
          sendJson(res, 400, { error: "Missing workspace or component id" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        sendJson(res, 200, {
          revision: store.getRevision(),
          component_id: id,
          screens: store.getScreenBlueprintsForComponent(id).map((r) => ({
            ...r,
            blueprint: JSON.parse(r.payload_json),
          })),
        });
        return;
      }

      if (pathname === "/api/gaps") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        if (!resolved) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        const layer = reqUrl.searchParams.get("layer") ?? undefined;
        const gapClassParam = reqUrl.searchParams.get("gap_class") ?? undefined;
        const gap_class: "expected" | "unexpected_scanner" | "unexpected_llm" | "possible_pattern" | undefined =
          gapClassParam === "expected" ||
          gapClassParam === "unexpected_scanner" ||
          gapClassParam === "unexpected_llm" ||
          gapClassParam === "possible_pattern"
            ? gapClassParam
            : undefined;
        const axis = reqUrl.searchParams.get("axis") ?? undefined;
        const severity = reqUrl.searchParams.get("severity") ?? undefined;
        const code = reqUrl.searchParams.get("code") ?? undefined;
        const q = reqUrl.searchParams.get("q") ?? undefined;
        const blockingParam = reqUrl.searchParams.get("blocking");
        const blocking = blockingParam === "true" || blockingParam === "1" ? true : blockingParam === "false" ? false : undefined;
        const component_id = reqUrl.searchParams.get("component") ?? undefined;
        const system_id = reqUrl.searchParams.get("system") ?? undefined;
        const limitParam = reqUrl.searchParams.get("limit");
        const limit = limitParam ? Number.parseInt(limitParam, 10) || undefined : undefined;
        const offset = Number(reqUrl.searchParams.get("offset") ?? 0);
        if (!Number.isSafeInteger(offset) || offset < 0) {
          sendJson(res, 400, { error: "offset must be a non-negative integer" });
          return;
        }
        const filter = { layer, gap_class, axis, severity, code, q, blocking, component_id, system_id };
        const gaps = store.queryGaps({ ...filter, limit, offset });
        const summary = store.getGapSummary(filter);
        sendJson(res, 200, {
          revision: store.getRevision(),
          total: gaps.length,
          total_matching: summary.total_matching,
          by_code: summary.by_code,
          gaps,
        });
        return;
      }

      if (pathname === "/api/search") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        if (!resolved) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        const q = reqUrl.searchParams.get("q") ?? "";
        const kind = reqUrl.searchParams.get("kind") ?? undefined;
        const system_id = reqUrl.searchParams.get("system") ?? undefined;
        const component_id = reqUrl.searchParams.get("component") ?? undefined;
        const limitParam = reqUrl.searchParams.get("limit");
        const limit = limitParam ? Number.parseInt(limitParam, 10) || undefined : undefined;
        sendJson(res, 200, queryFind(store, q, { kind, system_id, component_id, limit }));
        return;
      }

      if (pathname === "/api/impact") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        const id = reqUrl.searchParams.get("id") ?? "";
        if (!resolved || !id) {
          sendJson(res, 400, { error: "Missing workspace or entity id" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        const direction = (reqUrl.searchParams.get("direction") ?? "both") as "upstream" | "downstream" | "both";
        const depth = Number.parseInt(reqUrl.searchParams.get("depth") ?? "4", 10) || 4;
        sendJson(res, 200, queryImpact(store, id, { direction, depth }));
        return;
      }

      if (pathname === "/api/trace") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        const fromId = reqUrl.searchParams.get("from") ?? "";
        if (!resolved || !fromId) {
          sendJson(res, 400, { error: "Missing workspace or from id" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        const to = reqUrl.searchParams.get("to") ?? undefined;
        const maxDepth = Number.parseInt(reqUrl.searchParams.get("depth") ?? "6", 10) || 6;
        sendJson(res, 200, queryTrace(store, fromId, { to, maxDepth }));
        return;
      }

      if (pathname === "/api/context") {
        const resolved = resolveRequestSpaceDir(reqUrl);
        const id = reqUrl.searchParams.get("id") ?? "";
        if (!resolved || !id) {
          sendJson(res, 400, { error: "Missing workspace or entity id" });
          return;
        }
        const store = getStoreForSpaceDir(resolved);
        const focus = (reqUrl.searchParams.get("focus") ?? "all") as ContextFocus;
        const budget = Number.parseInt(reqUrl.searchParams.get("budget") ?? "4000", 10) || 4000;
        const packet = queryContext(store, id, { focus, budget });
        if (!packet) {
          sendJson(res, 404, { error: `Entity not found: ${id}` });
          return;
        }
        sendJson(res, 200, packet);
        return;
      }

      if (pathname === "/api/call-graph") {
        const wsId = reqUrl.searchParams.get("workspace") ?? "";
        const projectId = reqUrl.searchParams.get("project") ?? undefined;
        const repoKey = reqUrl.searchParams.get("repo") ?? "";
        const pkgRoot = reqUrl.searchParams.get("pkgRoot") ?? undefined;
        const symbolId = reqUrl.searchParams.get("symbolId") ?? undefined;
        const file = reqUrl.searchParams.get("file") ?? undefined;
        const lineParam = reqUrl.searchParams.get("line");
        const line = lineParam ? Number.parseInt(lineParam, 10) || undefined : undefined;
        const symbol = reqUrl.searchParams.get("symbol") ?? undefined;
        const maxDepth = Math.min(10, Math.max(1, Number.parseInt(reqUrl.searchParams.get("depth") ?? "6", 10) || 6));

        const workspaces = discoverWorkspaces(groundworkRoot);
        const ws = workspaces.find((w) => w.id === wsId || w.id === `workspace:${wsId}`);
        if (!ws) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const effectiveProject = projectId ?? (ws.mode === "multi-project" ? ws.projects[0] : undefined);
        const spaceDir = resolveSpaceDir(ws, effectiveProject);
        if (!repoKey || repoKey.includes("..") || repoKey.includes("/")) {
          sendJson(res, 200, { available: false, reason: "No repository linked to this component." });
          return;
        }
        const cgPlainPath = path.join(spaceDir, "evidence", repoKey, "call-graph.json");
        const cgGzPath = `${cgPlainPath}.gz`;
        const cgPath = fs.existsSync(cgPlainPath) ? cgPlainPath : fs.existsSync(cgGzPath) ? cgGzPath : null;
        if (!cgPath) {
          sendJson(res, 200, {
            available: false,
            repo_key: repoKey,
            reason: `No evidence/${repoKey}/call-graph.json yet. Run \`groundwork workspace refresh ${ws.id} --repo ${repoKey}\`.`,
          });
          return;
        }
        const callGraph = readCachedEvidenceJson<CallGraphEvidence>(cgPath);
        const payload = buildCallGraphApiPayload(callGraph, repoKey, {
          pkgRoot,
          symbolId,
          file,
          line,
          symbol,
          maxDepth,
        });
        sendJson(res, 200, payload);
        return;
      }

      if (pathname === "/api/screens") {
        const wsId = reqUrl.searchParams.get("workspace") ?? "";
        const projectId = reqUrl.searchParams.get("project") ?? undefined;
        const repoKey = reqUrl.searchParams.get("repo") ?? "";
        const pkgRoot = reqUrl.searchParams.get("pkgRoot") ?? undefined;

        const workspaces = getWorkspaces();
        const ws = workspaces.find((w) => w.id === wsId || w.id === `workspace:${wsId}`);
        if (!ws) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const effectiveProject = projectId ?? (ws.mode === "multi-project" ? ws.projects[0] : undefined);
        const spaceDir = resolveSpaceDir(ws, effectiveProject);
        if (!repoKey || repoKey.includes("..") || repoKey.includes("/")) {
          sendJson(res, 200, { available: false, screens: [], reason: "No repository linked to this component." });
          return;
        }
        const screensPath = path.join(spaceDir, "evidence", repoKey, "screens.json");
        if (!fs.existsSync(screensPath)) {
          sendJson(res, 200, {
            available: false,
            repo_key: repoKey,
            screens: [],
            reason: `No evidence/${repoKey}/screens.json yet. Run \`groundwork workspace refresh ${ws.id} --repo ${repoKey}\`.`,
          });
          return;
        }
        const parsed = readCachedEvidenceJson<ScreenBlueprintEvidence>(screensPath);
        const scoped =
          pkgRoot && pkgRoot !== "."
            ? parsed.screens.filter((s) => s.package_root === pkgRoot || s.file.startsWith(`${pkgRoot}/`))
            : parsed.screens;
        sendJson(res, 200, {
          available: true,
          repo_key: repoKey,
          commit: parsed.commit,
          screens: scoped,
        });
        return;
      }

      if (pathname === "/api/code-tree") {
        const wsId = reqUrl.searchParams.get("workspace") ?? "";
        const projectId = reqUrl.searchParams.get("project") ?? undefined;
        const repoKey = reqUrl.searchParams.get("repo") ?? "";
        const subPath = reqUrl.searchParams.get("subpath") ?? "";
        const workspaces = getWorkspaces();
        const ws = workspaces.find((w) => w.id === wsId || w.id === `workspace:${wsId}`);
        if (!ws) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const effectiveProject = projectId ?? (ws.mode === "multi-project" ? ws.projects[0] : undefined);
        const spaceDir = resolveSpaceDir(ws, effectiveProject);
        const { config } = readSpaceConfig(spaceDir);
        const repoCfg = config.repos?.[repoKey];
        if (!repoCfg?.path) {
          sendJson(res, 200, { available: false, root: null, tree: [] });
          return;
        }
        const absRepo = path.isAbsolute(repoCfg.path)
          ? repoCfg.path
          : path.resolve(spaceDir, repoCfg.path);
        const targetDir = subPath ? path.resolve(absRepo, subPath) : absRepo;
        if (!targetDir.startsWith(absRepo) || !fs.existsSync(targetDir)) {
          sendJson(res, 200, { available: false, root: targetDir, tree: [] });
          return;
        }
        sendJson(res, 200, {
          available: true,
          repo: repoKey,
          root: targetDir,
          tree: readCodeTree(targetDir, 2),
        });
        return;
      }

      // Lazy-hydrated single capability revision + semantic diff endpoint
      if (pathname === "/api/capability-revision" && req.method === "GET") {
        const wsId = reqUrl.searchParams.get("workspace") ?? "";
        const projectId = reqUrl.searchParams.get("project") ?? undefined;
        const capabilitySlug = reqUrl.searchParams.get("capability") ?? "";
        const revSlug = reqUrl.searchParams.get("rev") ?? "";
        const against = reqUrl.searchParams.get("against") ?? "base";

        if (!wsId || !capabilitySlug || !revSlug) {
          sendJson(res, 400, { error: "Missing required query parameters: workspace, capability, rev" });
          return;
        }
        if (!isSafeSlug(capabilitySlug)) {
          sendJson(res, 400, { error: "Invalid capability slug" });
          return;
        }
        if (!isSafeSlug(revSlug)) {
          sendJson(res, 400, { error: "Invalid revision slug" });
          return;
        }
        if (against !== "base" && against !== "accepted" && !isSafeSlug(against)) {
          sendJson(res, 400, { error: "Invalid against parameter" });
          return;
        }
        try {
          const payload = serializeCapabilityRevision(groundworkRoot, wsId, capabilitySlug, revSlug, {
            ...(projectId ? { projectId } : {}),
            against,
          });
          sendJson(res, 200, payload);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = msg.includes("not found") ? 404 : 400;
          sendJson(res, status, { error: msg });
        }
        return;
      }

      // Sandboxed prototype HTML endpoint with strict no-network CSP + DTCG tokens + X-Ray + Highlight script
      if (pathname === "/api/prototype") {
        const wsId = reqUrl.searchParams.get("workspace") ?? "";
        const projectId = reqUrl.searchParams.get("project") ?? undefined;
        const planSlug = reqUrl.searchParams.get("plan") ?? "";
        const capabilitySlug = reqUrl.searchParams.get("capability") ?? "";
        const revId = reqUrl.searchParams.get("rev") ?? undefined;
        const relFile = reqUrl.searchParams.get("file") ?? "";
        const xray = reqUrl.searchParams.get("xray") === "1";
        const state = reqUrl.searchParams.get("state") ?? "default";
        const theme = reqUrl.searchParams.get("theme") === "dark" ? "dark" : "light";
        const tokensFile = reqUrl.searchParams.get("tokens") ?? undefined;
        const highlight = reqUrl.searchParams.get("highlight") ?? "";

        if (capabilitySlug && !isSafeSlug(capabilitySlug)) {
          res.writeHead(400);
          res.end("Invalid capability slug");
          return;
        }
        if (revId !== undefined && revId !== "" && !isSafeSlug(revId)) {
          res.writeHead(400);
          res.end("Invalid revision slug");
          return;
        }

        const workspaces = discoverWorkspaces(groundworkRoot);
        const ws = workspaces.find((w) => w.id === wsId || w.id === `workspace:${wsId}`);
        if (!ws) {
          res.writeHead(404);
          res.end("Workspace not found");
          return;
        }
        const effectiveProject = projectId ?? (ws.mode === "multi-project" ? ws.projects[0] : undefined);
        const spaceDir = resolveSpaceDir(ws, effectiveProject);
        let designRoot: string;
        let targetPath: string;
        if (capabilitySlug) {
          const resolved = relFile
            ? resolveCapabilityFileForRev(spaceDir, capabilitySlug, relFile, revId || undefined)
            : undefined;
          if (!resolved) {
            res.writeHead(404);
            res.end("Prototype file not found");
            return;
          }
          designRoot = resolved.designRoot;
          targetPath = resolved.targetPath;
        } else {
          designRoot = path.resolve(spaceDir, "plans", planSlug, "design");
          targetPath = path.resolve(designRoot, relFile);
          if (
            !relFile ||
            !isPathInside(spaceDir, targetPath) ||
            !fs.existsSync(targetPath) ||
            !fs.statSync(targetPath).isFile()
          ) {
            res.writeHead(404);
            res.end("Prototype file not found");
            return;
          }
        }

        // Compile Space design-system/tokens.json + plan/capability tokens_patch (or candidate tokens) into CSS vars
        const baseTokens = loadJsonObjectSafe(path.join(spaceDir, "design-system", "tokens.json"));
        let patchTokens: Record<string, unknown> | undefined;
        if (tokensFile) {
          const candPath = path.resolve(designRoot, tokensFile);
          if (isPathInside(spaceDir, candPath)) patchTokens = loadJsonObjectSafe(candPath);
        } else {
          const designYamlPath = path.join(designRoot, "design.yaml");
          if (fs.existsSync(designYamlPath)) {
            try {
              const rawD = yaml.load(fs.readFileSync(designYamlPath, "utf8")) as { tokens_patch?: string } | undefined;
              if (rawD?.tokens_patch) {
                const pPath = path.resolve(designRoot, rawD.tokens_patch);
                if (isPathInside(spaceDir, pPath)) patchTokens = loadJsonObjectSafe(pPath);
              }
            } catch {
              // ignore malformed design.yaml during prototype preview
            }
          }
        }
        const compiledCss = baseTokens || patchTokens ? compileDtcgTokens(baseTokens, patchTokens).css : "";

        let html = fs.readFileSync(targetPath, "utf8");
        const stateJson = JSON.stringify(state);
        const themeJson = JSON.stringify(theme);
        const tokenStyle = compiledCss ? `<style data-gw-tokens>\n${compiledCss}\n</style>` : "";
        const stateInjection = `${tokenStyle}<style data-gw-state-style>
          :not(html):not(body)[data-gw-state][data-gw-state-hidden="true"] { display: none !important; }
          :not(html):not(body)[data-gw-state][data-gw-state-active="true"] { display: block !important; }
          button[data-gw-state][data-gw-state-active="true"], span[data-gw-state][data-gw-state-active="true"], a[data-gw-state][data-gw-state-active="true"] { display: inline-flex !important; }
          .gw-state-fallback-pill {
            position: fixed;
            top: 10px;
            right: 12px;
            background: #1e293b;
            color: #e2e8f0;
            font: 600 11px/1.4 ui-monospace, monospace;
            padding: 3px 8px;
            border-radius: 999px;
            border: 1px solid #475569;
            z-index: 9999;
          }
        </style>
        <script>
          (function() {
            var state = ${stateJson};
            var theme = ${themeJson};
            document.documentElement.dataset.gwState = state;
            document.documentElement.dataset.gwRequestedState = state;
            document.documentElement.dataset.gwTheme = theme;
            function applyState() {
              if (document.body) {
                document.body.setAttribute('data-gw-active-state', state);
              }
              var nodes = Array.from(document.querySelectorAll('[data-gw-state]')).filter(function(el) {
                return el.tagName !== 'HTML' && el.tagName !== 'BODY';
              });
              var matchedNodes = [];
              for (var i = 0; i < nodes.length; i++) {
                var allowed = (nodes[i].getAttribute('data-gw-state') || '').trim().split(/\\s+/);
                if (allowed.indexOf(state) !== -1) {
                  matchedNodes.push(nodes[i]);
                }
              }
              if (matchedNodes.length > 0) {
                for (var j = 0; j < nodes.length; j++) {
                  if (matchedNodes.indexOf(nodes[j]) !== -1) {
                    nodes[j].setAttribute('data-gw-state-active', 'true');
                    nodes[j].removeAttribute('data-gw-state-hidden');
                  } else {
                    nodes[j].removeAttribute('data-gw-state-active');
                    nodes[j].setAttribute('data-gw-state-hidden', 'true');
                  }
                }
              } else {
                for (var k = 0; k < nodes.length; k++) {
                  nodes[k].removeAttribute('data-gw-state-active');
                  nodes[k].removeAttribute('data-gw-state-hidden');
                }
              }
              var bodyMatches = document.body && (document.body.getAttribute('data-gw-state') || '').trim().split(/\\s+/).indexOf(state) !== -1;
              if (state !== 'default' && matchedNodes.length === 0 && !bodyMatches && !document.querySelector('.gw-state-fallback-pill') && document.body) {
                var pill = document.createElement('div');
                pill.className = 'gw-state-fallback-pill';
                pill.textContent = 'state: ' + state;
                document.body.appendChild(pill);
              }
              window.dispatchEvent(new CustomEvent('gw:state', { detail: { state: state, theme: theme } }));
            }
            if (document.readyState === 'loading') {
              document.addEventListener('DOMContentLoaded', applyState);
            } else {
              applyState();
            }
          })();
        </script>`;
        html = html.includes("</head>") ? html.replace("</head>", `${stateInjection}</head>`) : html + stateInjection;

        if (xray) {
          const xrayInjection = `<style data-gw-xray-style>
            [data-gw-region], [data-gw-endpoint], [data-gw-schema] {
              outline: 2px dashed #6366f1 !important;
              outline-offset: 3px;
              position: relative;
              cursor: pointer;
            }
            [data-gw-region]::after, [data-gw-endpoint]::after, [data-gw-schema]::after {
              position: absolute;
              top: -22px;
              left: 0;
              background: #312e81;
              color: #e0e7ff;
              font: 600 10px/1.4 ui-monospace, monospace;
              padding: 2px 6px;
              border-radius: 4px;
              white-space: nowrap;
              pointer-events: none;
              z-index: 9999;
            }
            [data-gw-region]::after {
              content: attr(data-gw-region);
            }
            [data-gw-schema]::after {
              content: attr(data-gw-schema);
            }
            [data-gw-endpoint]::after {
              content: attr(data-gw-endpoint);
            }
            [data-gw-region][data-gw-schema]::after {
              content: attr(data-gw-region) " · " attr(data-gw-schema);
            }
            [data-gw-region][data-gw-endpoint]::after {
              content: attr(data-gw-region) " · " attr(data-gw-endpoint);
            }
            [data-gw-endpoint][data-gw-schema]::after {
              content: attr(data-gw-endpoint) " · " attr(data-gw-schema);
            }
            [data-gw-region][data-gw-endpoint][data-gw-schema]::after {
              content: attr(data-gw-region) " · " attr(data-gw-endpoint) " · " attr(data-gw-schema);
            }
          </style>
          <script>
            document.addEventListener('click', function(ev) {
              var el = ev.target && ev.target.closest ? ev.target.closest('[data-gw-endpoint],[data-gw-schema],[data-gw-region]') : null;
              if (!el) return;
              var target = el.getAttribute('data-gw-endpoint') || el.getAttribute('data-gw-schema') || el.getAttribute('data-gw-region');
              if (target && window.parent) {
                ev.preventDefault();
                window.parent.postMessage({ type: 'gw:xray-click', target: target }, '*');
              }
            }, true);
          </script>`;
          html = html.includes("</head>") ? html.replace("</head>", `${xrayInjection}</head>`) : html + xrayInjection;
        }

        if (highlight) {
          const highlightJson = JSON.stringify(highlight);
          const xrayHighlightCoexist = xray
            ? `
            [data-gw-region].gw-highlight-target,
            [data-gw-endpoint].gw-highlight-target,
            [data-gw-schema].gw-highlight-target {
              outline: 2px dashed #6366f1 !important;
              outline-offset: 3px !important;
            }
            [data-gw-region].gw-highlight-target::after,
            [data-gw-endpoint].gw-highlight-target::after,
            [data-gw-schema].gw-highlight-target::after {
              border: 1px solid #f59e0b;
              z-index: 10000;
            }`
            : "";
          const highlightInjection = `<style data-gw-highlight>
            @keyframes gw-highlight-pulse {
              0%, 100% { box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.55); }
              50% { box-shadow: 0 0 0 7px rgba(245, 158, 11, 0.25); }
            }
            .gw-highlight-target {
              outline: 2px solid #f59e0b !important;
              outline-offset: 3px !important;
              border-radius: 4px;
              animation: gw-highlight-pulse 1.8s ease-in-out infinite;
              position: relative;
              z-index: 50;
            }${xrayHighlightCoexist}
          </style>
          <script>
            (function() {
              var raw = ${highlightJson};
              function applyHighlight() {
                var matches = [];
                try {
                  matches = Array.prototype.slice.call(document.querySelectorAll(raw));
                } catch (_e) {
                  matches = [];
                }
                if (matches.length === 0) {
                  var escaped = raw.replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"');
                  try {
                    matches = Array.prototype.slice.call(
                      document.querySelectorAll('[data-gw-region="' + escaped + '"], [data-gw-id="' + escaped + '"]')
                    );
                  } catch (_e2) {
                    matches = [];
                  }
                }
                for (var i = 0; i < matches.length; i++) {
                  matches[i].classList.add('gw-highlight-target');
                }
                if (matches.length > 0 && typeof matches[0].scrollIntoView === 'function') {
                  matches[0].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
              }
              if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', applyHighlight);
              } else {
                applyHighlight();
              }
            })();
          </script>`;
          html = html.includes("</head>") ? html.replace("</head>", `${highlightInjection}</head>`) : html + highlightInjection;
        }

        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:;",
          "Cache-Control": "no-store",
        });
        res.end(html);
        return;
      }

      // Serve static design assets (baselines, visual artifacts) safely from plans/<plan>/design/
      if (pathname === "/api/plan-asset" && req.method === "GET") {
        const wsId = reqUrl.searchParams.get("workspace") ?? "";
        const projectId = reqUrl.searchParams.get("project") ?? undefined;
        const planSlug = reqUrl.searchParams.get("plan") ?? "";
        const relFile = reqUrl.searchParams.get("file") ?? "";
        const workspaces = discoverWorkspaces(groundworkRoot);
        const ws = workspaces.find((w) => w.id === wsId || w.id === `workspace:${wsId}`);
        if (!ws) {
          res.writeHead(404);
          res.end("Workspace not found");
          return;
        }
        const spaceDir = resolveSpaceDir(ws, projectId);
        const designRoot = path.resolve(spaceDir, "plans", planSlug, "design");
        const targetPath = path.resolve(designRoot, relFile);
        if (!targetPath.startsWith(designRoot) || !fs.existsSync(targetPath)) {
          res.writeHead(404);
          res.end("Asset not found");
          return;
        }
        const ext = path.extname(targetPath).toLowerCase();
        const mime =
          ext === ".png"
            ? "image/png"
            : ext === ".webp"
              ? "image/webp"
              : ext === ".jpg" || ext === ".jpeg"
                ? "image/jpeg"
                : ext === ".svg"
                  ? "image/svg+xml"
                  : ext === ".mp4"
                    ? "video/mp4"
                    : "application/octet-stream";
        res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
        res.end(fs.readFileSync(targetPath));
        return;
      }

      // Upload pasted/dropped baseline screenshot -> plans/<plan>/design/assets/<screen>-baseline.png
      if (pathname === "/api/plan-asset" && req.method === "POST") {
        const body = JSON.parse(await readRequestBody(req)) as {
          workspace: string;
          project?: string;
          plan_slug: string;
          screen_id: string;
          data_url: string;
        };
        const workspaces = discoverWorkspaces(groundworkRoot);
        const ws = workspaces.find((w) => w.id === body.workspace || w.id === `workspace:${body.workspace}`);
        if (!ws) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const spaceDir = resolveSpaceDir(ws, body.project);
        const designRoot = path.resolve(spaceDir, "plans", body.plan_slug, "design");
        const match = body.data_url.match(/^data:image\/(png|webp|jpeg);base64,(.+)$/);
        if (!match) {
          sendJson(res, 400, { error: "Expected base64 PNG/WebP/JPEG data URL" });
          return;
        }
        const ext = match[1] === "jpeg" ? "jpg" : match[1]!;
        const safeSlug = body.screen_id.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-|-$/g, "");
        const relAsset = `./assets/${safeSlug}-baseline.${ext}`;
        const outPath = path.resolve(designRoot, relAsset);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, Buffer.from(match[2]!, "base64"));

        // Wire baseline into design.yaml if the screen exists
        const designYamlPath = path.join(designRoot, "design.yaml");
        if (fs.existsSync(designYamlPath)) {
          const parsed = yaml.load(fs.readFileSync(designYamlPath, "utf8")) as {
            screens?: Array<{ screen: string; baseline?: string; baseline_source?: string }>;
          };
          const scr = parsed?.screens?.find((s) => s.screen === body.screen_id);
          if (scr) {
            scr.baseline = relAsset;
            scr.baseline_source = "screenshot";
            fs.writeFileSync(designYamlPath, yaml.dump(parsed, { lineWidth: 120, noRefs: true }), "utf8");
          }
        }
        sendJson(res, 201, { baseline: relAsset });
        return;
      }

      // Serve static capability design/prototype assets safely bounded inside spaceDir
      if (pathname === "/api/capability-asset" && req.method === "GET") {
        const wsId = reqUrl.searchParams.get("workspace") ?? "";
        const projectId = reqUrl.searchParams.get("project") ?? undefined;
        const capabilitySlug = reqUrl.searchParams.get("capability") ?? "";
        const revId = reqUrl.searchParams.get("rev") ?? undefined;
        const relFile = reqUrl.searchParams.get("file") ?? "";
        const workspaces = discoverWorkspaces(groundworkRoot);
        const ws = workspaces.find((w) => w.id === wsId || w.id === `workspace:${wsId}`);
        if (!ws) {
          res.writeHead(404);
          res.end("Workspace not found");
          return;
        }
        if (!isSafeSlug(capabilitySlug)) {
          res.writeHead(400);
          res.end("Invalid capability slug");
          return;
        }
        if (revId !== undefined && revId !== "" && !isSafeSlug(revId)) {
          res.writeHead(400);
          res.end("Invalid revision slug");
          return;
        }
        const effectiveProject = projectId ?? (ws.mode === "multi-project" ? ws.projects[0] : undefined);
        const spaceDir = resolveSpaceDir(ws, effectiveProject);
        const resolved = relFile
          ? resolveCapabilityFileForRev(spaceDir, capabilitySlug, relFile, revId || undefined)
          : undefined;
        if (!resolved) {
          res.writeHead(404);
          res.end("Capability asset not found");
          return;
        }
        const targetPath = resolved.targetPath;
        const ext = path.extname(targetPath).toLowerCase();
        const CAPABILITY_ASSET_MIMES: Record<string, string> = {
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".webp": "image/webp",
          ".svg": "image/svg+xml",
          ".gif": "image/gif",
          ".mp4": "video/mp4",
          ".html": "text/html; charset=utf-8",
        };
        const mime = CAPABILITY_ASSET_MIMES[ext];
        if (!mime) {
          res.writeHead(400);
          res.end(`Unsupported capability asset extension: ${ext}`);
          return;
        }
        res.writeHead(200, {
          "Content-Type": mime,
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
        });
        res.end(fs.readFileSync(targetPath));
        return;
      }

      // Pin inline review note -> plans/<plan>/reviews/<id>.yaml or capabilities/<cap>/reviews/<id>.yaml
      if (pathname === "/api/reviews" && req.method === "POST") {
        const body = JSON.parse(await readRequestBody(req)) as {
          workspace: string;
          project?: string;
          plan_slug?: string;
          capability_slug?: string;
          target_id: string;
          author: string;
          body: string;
          kind?: "note" | "change_request";
          affects?: string[];
          proposed_amendment?: string;
        };
        const workspaces = discoverWorkspaces(groundworkRoot);
        const ws = workspaces.find((w) => w.id === body.workspace || w.id === `workspace:${body.workspace}`);
        if (!ws) {
          sendJson(res, 404, { error: "Workspace not found" });
          return;
        }
        const effectiveProject = body.project ?? (ws.mode === "multi-project" ? ws.projects[0] : undefined);
        const spaceDir = resolveSpaceDir(ws, effectiveProject);
        const stamp = Date.now().toString(36);

        if (body.capability_slug) {
          sendJson(res, 410, {
            error:
              'Inline capability reviews have been retired. Use GitHub Issues for feedback and `groundwork capability propose <cap> <rev-slug> --summary "..."` to propose capability revisions.',
            code: "capability_reviews_retired",
          });
          return;
        }

        if (!body.plan_slug || body.plan_slug.includes("..") || body.plan_slug.includes("/") || body.plan_slug.includes("\\")) {
          sendJson(res, 400, { error: "Missing plan_slug or capability_slug" });
          return;
        }
        const reviewsDir = path.join(spaceDir, "plans", body.plan_slug, "reviews");
        fs.mkdirSync(reviewsDir, { recursive: true });
        const noteSlug = `note-${stamp}`;
        const note = {
          schema_version: 1,
          id: `review:${body.plan_slug}/${noteSlug}`,
          target_id: body.target_id,
          author: body.author || "Human Reviewer",
          created_at: new Date().toISOString(),
          status: "open",
          body: body.body,
        };
        const reviewPath = path.join(reviewsDir, `${noteSlug}.yaml`);
        fs.writeFileSync(reviewPath, yaml.dump(note), "utf8");
        broadcastReload(reviewPath);
        sendJson(res, 201, { note });
        return;
      }

      // Static UI bundle fallback (for `groundwork serve`)
      if (uiDistDir && fs.existsSync(uiDistDir)) {
        const safePath = pathname === "/" ? "/index.html" : pathname;
        const candidate = path.resolve(uiDistDir, "." + safePath);
        const fileToServe =
          candidate.startsWith(uiDistDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
            ? candidate
            : path.join(uiDistDir, "index.html");
        const ext = path.extname(fileToServe).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
        fs.createReadStream(fileToServe).pipe(res);
        return;
      }

      sendJson(res, 404, { error: `Not found: ${pathname}` });
    } catch (err) {
      if (res.destroyed) return;
      sendJson(res, err instanceof IndexNotReadyError ? 503 : 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  server.on("close", () => {
    for (const timer of reloadTimers.values()) clearTimeout(timer);
    reloadTimers.clear();
    for (const w of watchers) w.close();
    indexer.close();
    spaceResponseCache.close();
    for (const { store } of storePool.values()) {
      try {
        store.close();
      } catch {
        // ignore
      }
    }
    storePool.clear();
    for (const client of sseClients) client.end();
    sseClients.clear();
  });

  const shutdown = () => {
    for (const client of sseClients) client.end();
    sseClients.clear();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  server.listen(port, () => {
    console.log(`Groundwork server listening on http://localhost:${port}`);
  });

  return server;
}
