import type { FacetName, ModelingDepth, SurfaceRecord } from "@groundwork/schema";
import { canonicalizePath, matchSurfaceKey } from "@groundwork/schema";
import {
  buildSpaceBindings,
  isServedSurface,
  type SpaceBindingIndex,
} from "./binding.js";
import type { SpaceModel } from "./model.js";
import {
  evaluateComponentOrientation,
  resolveComponentEvidence,
  type ComponentOrientationCheck,
} from "./orientation.js";
import { buildStepGraph, type StepGraph } from "./step-graph.js";

export interface FacetLedger {
  readonly facet: FacetName;
  readonly found: number;
  readonly bound: number;
  readonly triaged: number;
  readonly deferred: number;
  readonly unaccounted: readonly string[];
  readonly attested_none: boolean;
}

export interface ComponentCompleteness {
  readonly component_id: string;
  readonly system_id: string;
  readonly depth: ModelingDepth;
  readonly repo_key?: string;
  readonly package_path?: string;
  readonly accounted_pct: number;
  readonly has_deferred: boolean;
  readonly unpromoted_observed_edges: number;
  readonly facets: readonly FacetLedger[];
  readonly orientation?: ComponentOrientationCheck;
}

export interface SpaceCompletenessReport {
  readonly space_id: string;
  /** Level 1 closure: Space repos declared vs claimed by a system home */
  readonly unclaimed_repos: readonly string[];
  /** Level 2 closure: Package roots in evidence vs claimed by a component home */
  readonly unclaimed_package_roots: readonly string[];
  /** Level 3 closure: Per-component 3-axis ledgers */
  readonly components: readonly ComponentCompleteness[];
  readonly summary: {
    readonly total_components: number;
    readonly full_depth: number;
    readonly contract_only_depth: number;
    readonly stub_systems: number;
    readonly total_unaccounted_surfaces: number;
  };
}

/** Matches exact surface_key / surface_id or glob patterns like "route:GET:/docs*" or "route:*:/actuator/**" */
export function matchesTriagePattern(surfaceId: string, pattern: string): boolean {
  return matchSurfaceKey(surfaceId, pattern);
}

export function normalizePathForMatch(p: string): string {
  return canonicalizePath(p);
}

/**
 * True when a scanned route / ws_channel represents an API served by this component.
 */
export function isServedApiSurface(s: SurfaceRecord): boolean {
  if (s.kind !== "route" && s.kind !== "ws_channel") return false;
  return isServedSurface(s);
}

/**
 * Extracts a normalized WebSocket channel path (e.g. "ws:/ws" -> "/ws", "ws:ws" -> "/ws").
 * Returns undefined for heuristic file-anchor IDs like "ws:services/.../ws.go#L43".
 */
export function normalizeWsChannelPath(surfaceId: string): string | undefined {
  if (!surfaceId.startsWith("ws:")) return undefined;
  const raw = surfaceId.slice(3).trim();
  if (!raw || raw.includes("#L") || /\.[a-z0-9]+$/i.test(raw)) return undefined;
  return canonicalizePath(raw);
}

const ALL_FACETS: readonly FacetName[] = [
  "interfaces",
  "stores",
  "messages_published",
  "messages_consumed",
  "jobs",
  "screens",
  "outbound_calls",
];

export function computeCompleteness(
  model: SpaceModel,
  opts?: {
    readonly stepGraph?: StepGraph;
    readonly bindings?: SpaceBindingIndex;
    readonly edges?: readonly { readonly from: string; readonly to: string; readonly kind: string }[];
  },
): SpaceCompletenessReport {
  const stepGraph = opts?.stepGraph ?? buildStepGraph(model);
  const bindings = opts?.bindings ?? buildSpaceBindings(model, stepGraph);

  const observedTargetsByComp = new Map<string, Set<string>>();
  for (const edge of opts?.edges ?? []) {
    if (edge.kind !== "observed" || edge.from === edge.to) continue;
    let targets = observedTargetsByComp.get(edge.from);
    if (!targets) {
      targets = new Set<string>();
      observedTargetsByComp.set(edge.from, targets);
    }
    targets.add(edge.to);
  }

  // Level 1: declared repos vs claimed by systems
  const declaredRepos = new Set(Object.keys(model.config.repos ?? {}));
  const claimedRepos = new Set<string>();
  const claimedPackageRoots = new Set<string>();

  for (const sys of model.systems) {
    for (const home of Object.values(sys.system.homes ?? {})) {
      claimedRepos.add(home.repo);
      claimedPackageRoots.add(`${home.repo}:${home.path ?? "."}`);
    }
    for (const comp of sys.components) {
      const resolved = bindings.byComponent.get(comp.id)?.evidence ?? resolveComponentEvidence(model, sys, comp);
      if (resolved.evidence_key) {
        claimedRepos.add(resolved.evidence_key);
        if (resolved.package_root?.path) {
          claimedPackageRoots.add(`${resolved.evidence_key}:${resolved.package_root.path}`);
        }
      }
    }
  }

  const unclaimed_repos = [...declaredRepos].filter((r) => !claimedRepos.has(r)).sort();

  // Level 2: package roots present in evidence vs claimed
  const nonProdPkgRx =
    /(?:^|\/)(?:tests?|__tests__|e2e|specs?|mocks?|fixtures?|examples?|samples?|benchmarks?|standins?)(?:\/|$)|(?:^|[./_-])(?:[a-z0-9]*tests?|testing|specs?|mocks?|standins?)$/i;
  const isPackageClaimed = (repoKey: string, pkgPath: string): boolean => {
    if (claimedPackageRoots.has(`${repoKey}:.`)) return true;
    if (claimedPackageRoots.has(`${repoKey}:${pkgPath}`)) return true;
    for (const claimed of claimedPackageRoots) {
      if (!claimed.startsWith(`${repoKey}:`)) continue;
      const parent = claimed.slice(repoKey.length + 1);
      if (parent && parent !== "." && pkgPath.startsWith(`${parent}/`)) return true;
    }
    return false;
  };
  const unclaimed_package_roots: string[] = [];
  for (const [repoKey, ev] of Object.entries(model.evidence)) {
    for (const pkg of ev.repository.package_roots) {
      if (pkg.path === ".") continue;
      if (nonProdPkgRx.test(pkg.path)) continue;
      if (!isPackageClaimed(repoKey, pkg.path)) {
        unclaimed_package_roots.push(`${repoKey}:${pkg.path}`);
      }
    }
  }
  unclaimed_package_roots.sort();

  // Level 3: per-component surface accounting — pure view over SpaceBindingIndex
  const components: ComponentCompleteness[] = [];
  let totalUnaccounted = 0;

  for (const sys of model.systems) {
    for (const comp of sys.components) {
      const table = bindings.byComponent.get(comp.id);
      const resolved = table?.evidence ?? resolveComponentEvidence(model, sys, comp);
      const pkgPath = resolved.package_root?.path ?? resolved.home_path ?? ".";
      const attestations = new Set((comp.component.attestations ?? []).map((a) => a.facet));

      let totalFound = 0;
      let totalAccounted = 0;
      let hasDeferred = false;
      const facets: FacetLedger[] = [];

      for (const facet of ALL_FACETS) {
        const facetEntries = table?.byFacet.get(facet) ?? [];
        let boundCount = 0;
        let triagedCount = 0;
        let deferredCount = 0;
        const unaccounted: string[] = [];

        for (const entry of facetEntries) {
          totalFound++;
          if (entry.status === "bound") {
            boundCount++;
            totalAccounted++;
          } else if (entry.status === "triaged") {
            triagedCount++;
            totalAccounted++;
          } else if (entry.status === "deferred") {
            deferredCount++;
            hasDeferred = true;
          } else {
            unaccounted.push(entry.surface_key);
            totalUnaccounted++;
          }
        }

        facets.push({
          facet,
          found: facetEntries.length,
          bound: boundCount,
          triaged: triagedCount,
          deferred: deferredCount,
          unaccounted,
          attested_none: attestations.has(facet),
        });
      }

      const unpromotedTargets = new Set<string>();
      for (const e of comp.component.observed_edges ?? []) {
        if (e.status !== "unused_registration") unpromotedTargets.add(e.to);
      }
      for (const target of observedTargetsByComp.get(comp.id) ?? []) {
        unpromotedTargets.add(target);
      }
      const unpromoted = unpromotedTargets.size;
      const orientation = evaluateComponentOrientation(model, sys, comp);

      components.push({
        component_id: comp.id,
        system_id: sys.id,
        depth: comp.component.depth ?? "full",
        ...(resolved.home_repo ? { repo_key: resolved.home_repo, package_path: pkgPath } : {}),
        accounted_pct: totalFound === 0 ? 100 : Math.round((totalAccounted / totalFound) * 100),
        has_deferred: hasDeferred,
        unpromoted_observed_edges: unpromoted,
        facets,
        orientation,
      });
    }
  }

  return {
    space_id: model.config.id,
    unclaimed_repos,
    unclaimed_package_roots,
    components,
    summary: {
      total_components: components.length,
      full_depth: components.filter((c) => c.depth === "full").length,
      contract_only_depth: components.filter((c) => c.depth === "contract-only").length,
      stub_systems: model.systems.filter((s) => !s.system.mapped).length,
      total_unaccounted_surfaces: totalUnaccounted,
    },
  };
}
