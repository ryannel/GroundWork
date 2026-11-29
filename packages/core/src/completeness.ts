import type { FacetName, HandlerStep, ModelingDepth, SurfaceRecord, TriageRule } from "@groundwork/schema";
import type { LoadedComponent, SpaceModel } from "./model.js";
import {
  evaluateComponentOrientation,
  resolveComponentEvidence,
  type ComponentOrientationCheck,
} from "./orientation.js";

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

/** Matches exact surface_id or simple glob patterns like "route:GET:/docs*" or "route:*:/actuator/**" */
export function matchesTriagePattern(surfaceId: string, pattern: string): boolean {
  if (surfaceId === pattern) return true;
  if (!pattern.includes("*")) return false;
  const escaped = pattern
    .replace(/\*\*/g, "__GLOBSTAR__")
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/__GLOBSTAR__/g, ".*");
  return new RegExp(`^${escaped}$`).test(surfaceId);
}

function findMatchingTriage(surfaceId: string, rules: readonly TriageRule[]): TriageRule | undefined {
  return rules.find((r) => matchesTriagePattern(surfaceId, r.surface));
}

function walkSteps(steps: readonly HandlerStep[], visit: (step: HandlerStep) => void): void {
  for (const step of steps) {
    visit(step);
    if (step.then) walkSteps(step.then, visit);
    if (step.else) walkSteps(step.else, visit);
    if (step.steps) walkSteps(step.steps, visit);
    if (step.try) walkSteps(step.try, visit);
    if (step.catch) walkSteps(step.catch, visit);
    if (step.finally) walkSteps(step.finally, visit);
    if (step.retry?.exhausted) walkSteps(step.retry.exhausted, visit);
    if (step.parallel) {
      for (const lane of step.parallel) {
        walkSteps(lane.steps, visit);
      }
    }
  }
}

export function normalizePathForMatch(p: string): string {
  return (
    p
      .replace(/\/+$/, "")
      .replace(/\{[^}]+\}/g, "{}")
      .replace(/:[a-zA-Z0-9_]+/g, "{}")
      .toLowerCase() || "/"
  );
}

/**
 * True when a scanned route / ws_channel represents an API served by this component
 * (excludes outbound client codegen OpenAPI specs under provider/providers/clients/sdk
 * and static site build outputs under out/dist/build).
 */
export function isServedApiSurface(s: SurfaceRecord): boolean {
  if (s.kind !== "route" && s.kind !== "ws_channel") return false;
  if (s.denominator === "declarative_spec") {
    const f = s.file.toLowerCase();
    if (/(^|\/)(provider|providers|clients?|sdk|out|dist|build)\//.test(f)) return false;
  }
  return true;
}

/**
 * Extracts a normalized WebSocket channel path (e.g. "ws:/ws" -> "/ws", "ws:ws" -> "/ws").
 * Returns undefined for heuristic file-anchor IDs like "ws:services/.../ws.go#L43".
 */
export function normalizeWsChannelPath(surfaceId: string): string | undefined {
  if (!surfaceId.startsWith("ws:")) return undefined;
  const raw = surfaceId.slice(3).trim();
  if (!raw || raw.includes("#L") || /\.[a-z0-9]+$/i.test(raw)) return undefined;
  const withSlash = raw.startsWith("/") ? raw : `/${raw}`;
  return normalizePathForMatch(withSlash);
}

function collectModeledCallRoutes(comp: LoadedComponent, endpointRouteById: ReadonlyMap<string, string>): Set<string> {
  const routes = new Set<string>();
  const collect = (steps: readonly HandlerStep[]) => {
    walkSteps(steps, (step) => {
      if (!step.call) return;
      const routeKey = endpointRouteById.get(step.call);
      if (routeKey) routes.add(routeKey);
    });
  };
  for (const proc of comp.handlers.procedures ?? []) collect(proc.steps);
  for (const h of comp.handlers.handlers) collect(h.steps);
  return routes;
}

function collectBoundSurfaces(comp: LoadedComponent): {
  exact: Set<string>;
  routes: Set<string>;
  wsPaths: Set<string>;
  hasWsInterface: boolean;
} {
  const exact = new Set<string>();
  const routes = new Set<string>();
  const wsPaths = new Set<string>();
  let hasWsInterface = false;
  for (const iface of comp.contracts.interfaces ?? []) {
    if (iface.kind === "websocket") hasWsInterface = true;
    for (const ep of iface.entries) {
      if (ep.surface) exact.add(ep.surface);
      const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
      if (ep.method && fullPath) {
        exact.add(`route:${ep.method.toUpperCase()}:${fullPath}`);
        routes.add(`${ep.method.toUpperCase()} ${normalizePathForMatch(fullPath)}`);
      }
      if ((iface.kind === "websocket" || ep.method?.toUpperCase() === "WS") && fullPath) {
        wsPaths.add(normalizePathForMatch(fullPath));
      }
    }
  }
  for (const sub of comp.contracts.subscriptions ?? []) {
    if (sub.surface) exact.add(sub.surface);
  }
  for (const job of comp.contracts.jobs ?? []) {
    if (job.surface) exact.add(job.surface);
  }
  for (const scr of comp.screens.screens ?? []) {
    if (scr.surface) exact.add(scr.surface);
    if (scr.route) exact.add(`screen:${scr.route}`);
  }
  for (const dep of comp.component.depends_on ?? []) {
    const depSlug = dep.replace(/^(?:module|service|app):/, "");
    exact.add(`module_dep:${comp.slug}->${depSlug}`);
  }
  for (const mod of comp.component.public_modules ?? []) {
    exact.add(`module_export:${comp.slug}::${mod.name}`);
  }
  return { exact, routes, wsPaths, hasWsInterface };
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

export function computeCompleteness(model: SpaceModel): SpaceCompletenessReport {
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
      const resolved = resolveComponentEvidence(model, sys, comp);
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
  const unclaimed_package_roots: string[] = [];
  for (const [repoKey, ev] of Object.entries(model.evidence)) {
    for (const pkg of ev.repository.package_roots) {
      if (pkg.path === ".") continue;
      const key = `${repoKey}:${pkg.path}`;
      if (!claimedPackageRoots.has(key)) {
        unclaimed_package_roots.push(key);
      }
    }
  }
  unclaimed_package_roots.sort();

  // Index authored endpoint IDs -> normalized METHOD path so modeled call: steps bind outbound_calls surfaces
  const endpointRouteById = new Map<string, string>();
  for (const sys of model.systems) {
    for (const comp of sys.components) {
      for (const iface of comp.contracts.interfaces ?? []) {
        for (const ep of iface.entries) {
          if (ep.method && ep.path) {
            const fullPath = `${iface.base_path ?? ""}${ep.path}`;
            endpointRouteById.set(ep.id, `${ep.method.toUpperCase()} ${normalizePathForMatch(fullPath)}`);
          }
        }
      }
    }
    for (const iface of sys.stub_contracts?.interfaces ?? []) {
      for (const ep of iface.entries) {
        if (ep.method && ep.path) {
          const fullPath = `${iface.base_path ?? ""}${ep.path}`;
          endpointRouteById.set(ep.id, `${ep.method.toUpperCase()} ${normalizePathForMatch(fullPath)}`);
        }
      }
    }
  }
  for (const ext of model.externals) {
    for (const iface of ext.contracts.interfaces ?? []) {
      for (const ep of iface.entries) {
        if (ep.method && ep.path) {
          const fullPath = `${iface.base_path ?? ""}${ep.path}`;
          endpointRouteById.set(ep.id, `${ep.method.toUpperCase()} ${normalizePathForMatch(fullPath)}`);
        }
      }
    }
  }

  // Level 3: per-component surface accounting
  const components: ComponentCompleteness[] = [];
  let totalUnaccounted = 0;

  for (const sys of model.systems) {
    for (const comp of sys.components) {
      const resolved = resolveComponentEvidence(model, sys, comp);
      const pkgPath = resolved.package_root?.path ?? resolved.home_path ?? ".";

      const bound = collectBoundSurfaces(comp);
      const modeledCallRoutes = collectModeledCallRoutes(comp, endpointRouteById);
      // Also include store tables & topic messages owned by this component
      for (const st of sys.stores) {
        if (st.owner === comp.id) {
          for (const rec of st.records ?? []) {
            if (rec.table) bound.exact.add(`table:${rec.table}`);
          }
        }
      }
      for (const top of sys.topics) {
        if (top.owner === comp.id) {
          for (const msg of top.messages ?? []) {
            if (msg.surface) bound.exact.add(msg.surface);
          }
        }
      }

      const triageRules = comp.component.triage ?? [];
      const attestations = new Set((comp.component.attestations ?? []).map((a) => a.facet));
      const matchingSurfaces = resolved.surfaces;

      let totalFound = 0;
      let totalAccounted = 0;
      let hasDeferred = false;
      const facets: FacetLedger[] = [];

      for (const facet of ALL_FACETS) {
        const facetSurfaces = matchingSurfaces.filter((s) => {
          if (s.facet !== facet) return false;
          if (facet === "interfaces" && (s.kind === "route" || s.kind === "ws_channel") && !isServedApiSurface(s)) {
            return false;
          }
          if (facet === "outbound_calls") {
            const d = (s.details ?? {}) as Record<string, unknown>;
            if (d.client_kind === "openapi-codegen" && typeof d.usage_count === "number" && d.usage_count === 0) {
              return false;
            }
          }
          return true;
        });
        // Deduplicate by normalized route/ws key or surface_id so declarative + heuristic hits on the same surface count once
        const surfaceByKey = new Map<string, (typeof facetSurfaces)[number]>();
        for (const s of facetSurfaces) {
          let dedupeKey = s.surface_id;
          if (s.kind === "route") {
            const method = String(s.details?.method ?? "ANY").toUpperCase();
            const rawPath = typeof s.details?.path === "string" ? s.details.path : undefined;
            if (rawPath) dedupeKey = `route:${method}:${normalizePathForMatch(rawPath)}`;
          } else if (s.kind === "ws_channel") {
            const wsPath = normalizeWsChannelPath(s.surface_id);
            if (wsPath) dedupeKey = `ws:${wsPath}`;
            else if (bound.hasWsInterface) continue;
          }
          if (!surfaceByKey.has(dedupeKey)) surfaceByKey.set(dedupeKey, s);
        }
        let boundCount = 0;
        let triagedCount = 0;
        let deferredCount = 0;
        const unaccounted: string[] = [];

        for (const [, surf] of surfaceByKey.entries()) {
          const sid = surf.surface_id;
          totalFound++;
          let isBound = bound.exact.has(sid);
          if (!isBound && surf.kind === "route") {
            const method = String(surf.details?.method ?? "ANY").toUpperCase();
            const rawPath = typeof surf.details?.path === "string" ? surf.details.path : undefined;
            if (rawPath && bound.routes.has(`${method} ${normalizePathForMatch(rawPath)}`)) {
              isBound = true;
            }
          }
          if (!isBound && surf.kind === "ws_channel") {
            const wsPath = normalizeWsChannelPath(sid);
            if (wsPath && bound.wsPaths.has(wsPath)) {
              isBound = true;
            }
          }
          let canonicalOutbound: string | undefined;
          if (facet === "outbound_calls") {
            const d = (surf.details ?? {}) as Record<string, unknown>;
            const method = String(d.method ?? "ANY").toUpperCase();
            const rawPath = typeof d.path === "string" ? d.path : undefined;
            if (rawPath) {
              canonicalOutbound = `outbound:${method}:${rawPath}`;
              if (!isBound && modeledCallRoutes.has(`${method} ${normalizePathForMatch(rawPath)}`)) {
                isBound = true;
              }
            }
          }

          if (isBound) {
            boundCount++;
            totalAccounted++;
          } else {
            const tri =
              findMatchingTriage(sid, triageRules) ??
              (canonicalOutbound ? findMatchingTriage(canonicalOutbound, triageRules) : undefined);
            if (tri) {
              if (tri.disposition === "deferred") {
                deferredCount++;
                hasDeferred = true;
              } else {
                triagedCount++;
                totalAccounted++;
              }
            } else {
              unaccounted.push(sid);
              totalUnaccounted++;
            }
          }
        }

        facets.push({
          facet,
          found: surfaceByKey.size,
          bound: boundCount,
          triaged: triagedCount,
          deferred: deferredCount,
          unaccounted,
          attested_none: attestations.has(facet),
        });
      }

      const unpromoted = (comp.component.observed_edges ?? []).filter(
        (e) => e.status !== "unused_registration",
      ).length;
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
