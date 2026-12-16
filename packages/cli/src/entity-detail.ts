import fs from "node:fs";
import path from "node:path";
import {
  buildSpaceBindings,
  buildStepGraph,
  defaultFileCache,
  deriveSurfaceCountsByModule,
  detectWorkspaceGitHubMeta,
  evaluateComponentHandlers,
  loadSingleExternal,
  loadSingleRepoEvidence,
  loadSingleSystem,
  readSpaceConfig,
  resolveComponentEvidence,
  type DiscoveredWorkspace,
  type LoadedExternal,
  type LoadedSystem,
  type RepoEvidence,
  type SpaceModel,
  type SpaceStore,
  type StoredEdgeRow,
} from "@groundwork/core";
import type {
  CallGraphEvidence,
  DomainsFile,
  ScreenBlueprintEvidence,
  StoreFile,
  TopicFile,
} from "@groundwork/schema";

type ReadCachedEvidenceJson = <T>(filePath: string) => T;

function mapStoredEdgeToDerived(edge: StoredEdgeRow): {
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly via?: string;
  readonly label?: string;
  readonly from_system?: string;
  readonly to_system?: string;
} {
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

function readSingleYamlEntity<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  return defaultFileCache.readYaml<T>(filePath) ?? null;
}

function computeCallGraphSummary(
  spaceDir: string,
  repoKey: string,
  pkgRoot: string | undefined,
  readCachedEvidenceJson: ReadCachedEvidenceJson,
) {
  const cgPlain = path.join(spaceDir, "evidence", repoKey, "call-graph.json");
  const cgGz = `${cgPlain}.gz`;
  const cgPath = fs.existsSync(cgPlain) ? cgPlain : fs.existsSync(cgGz) ? cgGz : null;
  if (!cgPath) return undefined;
  try {
    const repoCg = readCachedEvidenceJson<CallGraphEvidence>(cgPath);
    const compSyms =
      pkgRoot && pkgRoot !== "."
        ? repoCg.symbols.filter((s) => s.package_root === pkgRoot || s.file.startsWith(`${pkgRoot}/`))
        : repoCg.symbols;
    const compSymIds = new Set(compSyms.map((s) => s.id));
    const compEdges = repoCg.edges.filter((e) => compSymIds.has(e.from_symbol));
    const compWrappers = repoCg.wrappers.filter((w) => compSymIds.has(w.symbol_id));
    const logicCount = compSyms.filter((s) => (repoCg.logic_by_symbol[s.id]?.length ?? 0) > 0).length;
    return {
      symbols_count: compSyms.length,
      edges_count: compEdges.length,
      di_edges_count: compEdges.filter((e) => e.resolved_via === "di_interface").length,
      wrappers_count: compWrappers.length,
      logic_symbols_count: logicCount,
    };
  } catch {
    return undefined;
  }
}

function computeScreensSummary(
  spaceDir: string,
  repoKey: string,
  pkgRoot: string | undefined,
  readCachedEvidenceJson: ReadCachedEvidenceJson,
) {
  const screensPath = path.join(spaceDir, "evidence", repoKey, "screens.json");
  if (!fs.existsSync(screensPath)) return undefined;
  try {
    const repoScreens = readCachedEvidenceJson<ScreenBlueprintEvidence>(screensPath);
    if (!repoScreens.screens.length) return undefined;
    const compScreens =
      pkgRoot && pkgRoot !== "."
        ? repoScreens.screens.filter((s) => s.package_root === pkgRoot || s.file.startsWith(`${pkgRoot}/`))
        : repoScreens.screens;
    if (!compScreens.length) return undefined;
    return {
      screens_count: compScreens.length,
      nav_links_count: compScreens.reduce((acc, s) => acc + s.nav_links.length, 0),
      overlays_count: compScreens.reduce((acc, s) => acc + s.blocks.filter((b) => b.overlay).length, 0),
      api_calls_count: compScreens.reduce((acc, s) => acc + s.api_calls.length, 0),
    };
  } catch {
    return undefined;
  }
}

export interface ResolvedEntityTarget {
  readonly entity_id: string;
  readonly tab?: string;
  readonly endpoint?: string;
  readonly handler?: string;
  readonly table?: string;
}

const TOP_LEVEL_KINDS = new Set(["system", "component", "store", "topic", "external"]);

function parseRecordTable(payloadJson: string | null | undefined, fallbackName?: string): string | undefined {
  if (payloadJson) {
    try {
      const parsed = JSON.parse(payloadJson) as { table?: string };
      if (typeof parsed.table === "string" && parsed.table.trim()) return parsed.table;
    } catch {
      // Ignore malformed payload JSON.
    }
  }
  return fallbackName?.trim() || undefined;
}

function findFirstTopLevelEntity(store: SpaceStore, candidates: readonly string[]) {
  for (const id of candidates) {
    if (!id) continue;
    const row = store.getEntity(id);
    if (row && TOP_LEVEL_KINDS.has(row.kind)) return row;
  }
  return null;
}

/**
 * Resolves any entity ID (top-level or child such as endpoint:, handler:, procedure:,
 * subscription:, job:, screen:, schema:/record, message:, interface:) to its canonical
 * owning top-level entity row and UI deep-link target.
 */
export function resolveCanonicalEntityTarget(
  rawEntityId: string,
  store: SpaceStore,
): { readonly targetRow: NonNullable<ReturnType<SpaceStore["getEntity"]>>; readonly resolvedTarget: ResolvedEntityTarget } | null {
  const baseId = rawEntityId.split("#")[0] ?? rawEntityId;
  const entityRow = store.getEntity(baseId);

  if (entityRow) {
    if (TOP_LEVEL_KINDS.has(entityRow.kind)) {
      return { targetRow: entityRow, resolvedTarget: { entity_id: entityRow.id } };
    }

    if (entityRow.kind === "record") {
      const m = /^schema:([^/]+)\/(.+)$/.exec(entityRow.id);
      const slug = m?.[1];
      const storeRow = slug
        ? findFirstTopLevelEntity(store, [`store:${slug}`, `cache:${slug}`, slug])
        : null;
      const fallbackRow = storeRow ?? findFirstTopLevelEntity(store, [entityRow.component_id ?? "", entityRow.system_id ?? ""]);
      if (!fallbackRow) return null;
      const table = parseRecordTable(entityRow.payload_json, entityRow.name);
      return {
        targetRow: fallbackRow,
        resolvedTarget: {
          entity_id: fallbackRow.id,
          ...(fallbackRow.kind === "store" && table ? { table } : {}),
        },
      };
    }

    if (entityRow.kind === "message") {
      const m = /^message:([^/]+)\/(.+)$/.exec(entityRow.id);
      const slug = m?.[1];
      const topicRow = slug
        ? findFirstTopLevelEntity(store, [`topic:${slug}`, slug])
        : null;
      const fallbackRow = topicRow ?? findFirstTopLevelEntity(store, [entityRow.component_id ?? "", entityRow.system_id ?? ""]);
      if (!fallbackRow) return null;
      return {
        targetRow: fallbackRow,
        resolvedTarget: { entity_id: fallbackRow.id },
      };
    }

    const ownerRow = findFirstTopLevelEntity(store, [entityRow.component_id ?? "", entityRow.system_id ?? ""]);
    if (!ownerRow) return null;

    if (entityRow.kind === "endpoint") {
      return {
        targetRow: ownerRow,
        resolvedTarget: {
          entity_id: ownerRow.id,
          ...(ownerRow.kind === "component" ? { tab: "entrypoints" } : {}),
          endpoint: entityRow.id,
        },
      };
    }

    if (entityRow.kind === "handler" || entityRow.kind === "procedure") {
      return {
        targetRow: ownerRow,
        resolvedTarget: {
          entity_id: ownerRow.id,
          ...(ownerRow.kind === "component" ? { tab: "entrypoints" } : {}),
          handler: entityRow.id,
        },
      };
    }

    if (entityRow.kind === "subscription" || entityRow.kind === "job") {
      return {
        targetRow: ownerRow,
        resolvedTarget: {
          entity_id: ownerRow.id,
          ...(ownerRow.kind === "component" ? { tab: "entrypoints" } : {}),
          endpoint: entityRow.id,
        },
      };
    }

    if (entityRow.kind === "screen" || entityRow.kind === "screen_blueprint") {
      return {
        targetRow: ownerRow,
        resolvedTarget: {
          entity_id: ownerRow.id,
          ...(ownerRow.kind === "component" ? { tab: "screens" } : {}),
        },
      };
    }

    return { targetRow: ownerRow, resolvedTarget: { entity_id: ownerRow.id } };
  }

  // Fallback for child IDs not stored as rows in `entities` (e.g. interface:, component schema:, unindexed screen:)
  const m = /^(endpoint|handler|procedure|subscription|job|screen|interface|schema|message):([^/]+)\/(.+)$/.exec(baseId);
  if (!m) return null;
  const prefix = m[1]!;
  const ownerSlug = m[2]!;
  const childSlug = m[3]!;
  const candidates =
    prefix === "message"
      ? [`topic:${ownerSlug}`, ownerSlug]
      : prefix === "schema"
        ? [
            `store:${ownerSlug}`,
            `cache:${ownerSlug}`,
            ownerSlug,
            `service:${ownerSlug}`,
            `svc:${ownerSlug}`,
            `app:${ownerSlug}`,
            `module:${ownerSlug}`,
            `comp:${ownerSlug}`,
            `external:${ownerSlug}`,
            `system:${ownerSlug}`,
          ]
        : [
            ownerSlug,
            `service:${ownerSlug}`,
            `svc:${ownerSlug}`,
            `app:${ownerSlug}`,
            `module:${ownerSlug}`,
            `comp:${ownerSlug}`,
            `external:${ownerSlug}`,
            `system:${ownerSlug}`,
          ];

  const ownerRow = findFirstTopLevelEntity(store, candidates);
  if (!ownerRow) return null;

  if (prefix === "message") {
    return { targetRow: ownerRow, resolvedTarget: { entity_id: ownerRow.id } };
  }
  if (prefix === "schema") {
    if (ownerRow.kind === "store") {
      return { targetRow: ownerRow, resolvedTarget: { entity_id: ownerRow.id, table: childSlug } };
    }
    return {
      targetRow: ownerRow,
      resolvedTarget: {
        entity_id: ownerRow.id,
        ...(ownerRow.kind === "component" ? { tab: "entrypoints" } : {}),
      },
    };
  }
  if (prefix === "screen") {
    return {
      targetRow: ownerRow,
      resolvedTarget: {
        entity_id: ownerRow.id,
        ...(ownerRow.kind === "component" ? { tab: "screens" } : {}),
      },
    };
  }
  if (prefix === "handler" || prefix === "procedure") {
    return {
      targetRow: ownerRow,
      resolvedTarget: {
        entity_id: ownerRow.id,
        ...(ownerRow.kind === "component" ? { tab: "entrypoints" } : {}),
        handler: baseId,
      },
    };
  }
  if (prefix === "interface") {
    return {
      targetRow: ownerRow,
      resolvedTarget: {
        entity_id: ownerRow.id,
        ...(ownerRow.kind === "component" ? { tab: "entrypoints" } : {}),
      },
    };
  }
  return {
    targetRow: ownerRow,
    resolvedTarget: {
      entity_id: ownerRow.id,
      ...(ownerRow.kind === "component" ? { tab: "entrypoints" } : {}),
      endpoint: baseId,
    },
  };
}

/**
 * Builds a minimal SpacePayload slice for a single entity detail view
 * (system, component, store, topic, or external) using SQLite + targeted
 * single-system/single-repo disk reads instead of loading the entire workspace.
 */
export function serializeEntityDetail(args: {
  readonly spaceDir: string;
  readonly workspace: DiscoveredWorkspace;
  readonly effectiveProject?: string;
  readonly entityId: string;
  readonly store: SpaceStore;
  readonly readCachedEvidenceJson: ReadCachedEvidenceJson;
}): Record<string, unknown> | null {
  const { spaceDir, workspace, effectiveProject, entityId, store, readCachedEvidenceJson } = args;
  const resolvedEntity = resolveCanonicalEntityTarget(entityId, store);
  if (!resolvedEntity) return null;
  const { targetRow: entityRow, resolvedTarget } = resolvedEntity;
  const canonicalEntityId = entityRow.id;

  const { config } = readSpaceConfig(spaceDir, defaultFileCache);
  const rawDomains = defaultFileCache.readYaml<DomainsFile>(path.join(spaceDir, "domains.yaml"));
  const domains = rawDomains?.domains ?? [];
  const glossary = rawDomains?.glossary ?? [];

  const systems: LoadedSystem[] = [];
  const externals: LoadedExternal[] = [];
  const unassigned_stores: StoreFile[] = [];
  const unassigned_topics: TopicFile[] = [];
  const repoKeys = new Set<string>();

  let scopeSystemId: string | undefined;
  const scopeEntityIds = new Set<string>([canonicalEntityId]);

  if (entityRow.kind === "external") {
    const extSlug = entityRow.file_path
      ? path.basename(path.dirname(entityRow.file_path))
      : entityRow.id.replace(/^external:/, "");
    const { external } = loadSingleExternal(spaceDir, extSlug, defaultFileCache);
    if (external) externals.push(external);
  } else if (entityRow.kind === "system" || entityRow.system_id) {
    const sysRow = entityRow.kind === "system" ? entityRow : store.getEntity(entityRow.system_id!);
    if (sysRow) {
      scopeSystemId = sysRow.id;
      const sysSlug = sysRow.file_path
        ? path.basename(path.dirname(sysRow.file_path))
        : sysRow.id.replace(/^system:/, "");
      const { system: loadedSys } = loadSingleSystem(spaceDir, sysSlug, defaultFileCache);
      if (loadedSys) {
        systems.push(loadedSys);
        scopeEntityIds.add(loadedSys.id);
        for (const c of loadedSys.components) scopeEntityIds.add(c.id);
        for (const st of loadedSys.stores) scopeEntityIds.add(st.id);
        for (const tp of loadedSys.topics) scopeEntityIds.add(tp.id);
        for (const home of Object.values(loadedSys.system.homes ?? {})) {
          if (home?.repo) repoKeys.add(home.repo);
        }
      }
    }
  } else if (entityRow.kind === "store") {
    const rawStore = readSingleYamlEntity<StoreFile>(path.resolve(spaceDir, entityRow.file_path));
    if (rawStore) unassigned_stores.push({ ...rawStore, id: entityRow.id });
  } else if (entityRow.kind === "topic") {
    const rawTopic = readSingleYamlEntity<TopicFile>(path.resolve(spaceDir, entityRow.file_path));
    if (rawTopic) unassigned_topics.push({ ...rawTopic, id: entityRow.id });
  }

  // Load ONLY the evidence for repos linked to this system
  const evidence: Record<string, RepoEvidence> = {};
  for (const repoKey of repoKeys) {
    const ev = loadSingleRepoEvidence(spaceDir, repoKey, defaultFileCache, { includeHeavyEvidence: false });
    if (ev) evidence[repoKey] = ev;
  }

  // Build a minimal SpaceModel for component evidence & handler coverage resolution
  const miniSpace: SpaceModel = {
    root_dir: spaceDir,
    config,
    domains,
    glossary,
    systems,
    externals,
    unassigned_stores,
    unassigned_topics,
    flows: [],
    plans: [],
    initiatives: [],
    capabilities: [],
    evidence,
    problems: [],
  };

  const stepGraph = buildStepGraph(miniSpace);
  const bindings = buildSpaceBindings(miniSpace, stepGraph);
  const component_code_info: Record<string, unknown> = {};

  // For component detail views, only resolve that single component (and store owner if viewing a store).
  // For system detail views, resolve all components in that single system.
  for (const sys of systems) {
    for (const comp of sys.components) {
      if (entityRow.kind === "component" && comp.id !== canonicalEntityId) continue;
      if (entityRow.kind === "store") {
        const st = sys.stores.find((s) => s.id === canonicalEntityId);
        if (st && st.owner && st.owner !== comp.id) continue;
      }
      const resolved = resolveComponentEvidence(miniSpace, sys, comp);
      const surfaceCounts = deriveSurfaceCountsByModule(resolved.surfaces, resolved.package_root?.path);
      const pkgRoot = resolved.package_root?.path;
      const includeHeavySummaries = entityRow.kind === "component";
      const call_graph_summary =
        includeHeavySummaries && resolved.home_repo
          ? computeCallGraphSummary(spaceDir, resolved.home_repo, pkgRoot, readCachedEvidenceJson)
          : undefined;
      const screens_summary =
        includeHeavySummaries && resolved.home_repo
          ? computeScreensSummary(spaceDir, resolved.home_repo, pkgRoot, readCachedEvidenceJson)
          : undefined;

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
          miniSpace,
          sys,
          comp,
          bindings.byComponent.get(comp.id),
        ),
        ...(call_graph_summary ? { call_graph_summary } : {}),
        ...(screens_summary ? { screens_summary } : {}),
      };
    }
  }

  // Keep evidence minimal on the wire: only table/schema surfaces are needed as fallback for store views.
  const lightEvidence: Record<string, unknown> = {};
  for (const [repoKey, ev] of Object.entries(evidence)) {
    const tableSurfaces =
      entityRow.kind === "store" || entityRow.kind === "system"
        ? (ev.inventory?.surfaces ?? []).filter(
            (s) => s.kind === "table" || s.surface_id.startsWith("table:"),
          )
        : [];
    lightEvidence[repoKey] = {
      repo_key: ev.repo_key,
      repository: ev.repository,
      ...(tableSurfaces.length > 0 && ev.inventory
        ? { inventory: { ...ev.inventory, surfaces: tableSurfaces } }
        : {}),
    };
  }

  // Query only edges touching this entity / system from SQLite
  const rawEdges = store.getEdgesForScope([...scopeEntityIds], entityRow.kind === "system" ? scopeSystemId : undefined);
  const edges = rawEdges.map(mapStoredEdgeToDerived);

  // Resolve display names for all connected neighbor entities in a single SQL query
  const neighborIds: string[] = [];
  for (const e of rawEdges) {
    neighborIds.push(e.from_id, e.to_id);
    if (e.from_system_id) neighborIds.push(e.from_system_id);
    if (e.to_system_id) neighborIds.push(e.to_system_id);
    if (e.via_entity_id) neighborIds.push(e.via_entity_id);
  }
  for (const s of systems) {
    for (const c of s.components) {
      for (const obs of c.component.observed_edges ?? []) {
        if (obs.to) neighborIds.push(obs.to);
      }
    }
  }
  const entity_names = store.getEntityNames(neighborIds);

  // Pull component completeness for this slice from the precomputed SQLite quality overview
  const qualityOverview = store.getQualityOverview();
  const scopedCompleteness = (qualityOverview?.completeness.components ?? []).filter((c) =>
    scopeEntityIds.has(c.component_id),
  );

  const githubMeta = detectWorkspaceGitHubMeta(spaceDir, config);
  const hasGithubMeta = Boolean(githubMeta.repo || githubMeta.issues_url || githubMeta.ui_url);

  return {
    workspace,
    project_id: effectiveProject ?? null,
    config,
    ...(hasGithubMeta ? { github: githubMeta } : {}),
    domains,
    glossary,
    systems,
    externals,
    unassigned_stores,
    unassigned_topics,
    flows: [],
    edges,
    gaps: [],
    roles: {},
    completeness: {
      unclaimed_repos: [],
      unclaimed_package_roots: [],
      components: scopedCompleteness,
    },
    evidence: lightEvidence,
    component_code_info,
    entity_names,
    resolved_target: resolvedTarget,
    problems: [],
    plans: [],
    initiatives: [],
    capabilities: [],
  };
}
