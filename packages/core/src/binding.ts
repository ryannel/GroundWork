import type {
  FacetName,
  ScreenBlueprint,
  SurfaceKey,
  SurfaceKind,
  SurfaceRecord,
  TriageRule,
} from "@groundwork/schema";
import {
  apiObservationRole,
  isDeclarationOnlyOutbound,
  computeSurfaceKey,
  deriveSurfaceKeyFromRecord,
  matchSurfaceKey,
  routeKeyToOutboundKey,
} from "@groundwork/schema";
import type { LoadedComponent, LoadedSystem, SpaceModel } from "./model.js";
import { resolveComponentEvidence, type ResolvedComponentEvidence } from "./orientation.js";
import type { StepGraph } from "./step-graph.js";

export type SurfaceBindingStatus = "bound" | "triaged" | "deferred" | "unaccounted";

export interface BoundSurfaceEntry {
  readonly surface_key: SurfaceKey;
  readonly facet: FacetName;
  readonly kind: SurfaceKind;
  readonly status: SurfaceBindingStatus;
  readonly occurrences: readonly SurfaceRecord[];
  readonly primary_occurrence: SurfaceRecord;
  readonly bound_entity_ids: readonly string[];
  readonly triage_rule?: TriageRule;
  readonly matched_via?:
    | "natural_key"
    | "explicit_surface"
    | "version_agnostic"
    | "gateway_prefix"
    | "client_target"
    | "modeled_call";
}

export interface ComponentBindingTable {
  readonly component_id: string;
  readonly system_id: string;
  readonly evidence: ResolvedComponentEvidence;
  readonly entries: readonly BoundSurfaceEntry[];
  readonly byKey: ReadonlyMap<SurfaceKey, BoundSurfaceEntry>;
  readonly byFacet: ReadonlyMap<FacetName, readonly BoundSurfaceEntry[]>;
  readonly screens: readonly ScreenBlueprint[];
}

export interface SpaceBindingIndex {
  readonly byComponent: ReadonlyMap<string, ComponentBindingTable>;
  /** All canonical route keys across all mapped systems, stub systems, and externals -> endpoint IDs */
  readonly endpointIdsByRouteKey: ReadonlyMap<SurfaceKey, readonly string[]>;
  /** All canonical route keys -> outbound HTTP key for O(1) outbound call binding */
  readonly outboundKeyByEndpointId: ReadonlyMap<string, readonly SurfaceKey[]>;
}

/** Whether this observation can independently establish an inbound trigger. */
export function isServedSurface(s: SurfaceRecord): boolean {
  const role = apiObservationRole(s);
  return role === undefined || role === "implementation";
}

function pickPrimaryOccurrence(occurrences: readonly SurfaceRecord[]): SurfaceRecord {
  // Prefer source_heuristic for real code file/line anchors; fall back to first occurrence
  return occurrences.find((o) => o.denominator === "source_heuristic") ?? occurrences[0]!;
}

function findMatchingTriage(
  candidates: readonly (string | undefined)[],
  rules: readonly TriageRule[],
): TriageRule | undefined {
  for (const rule of rules) {
    for (const c of candidates) {
      if (c && matchSurfaceKey(c, rule.surface)) return rule;
    }
  }
  return undefined;
}

function addMulti(map: Map<string, string[]>, key: string, value: string): void {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  if (!list.includes(value)) list.push(value);
}

/**
 * Computes memoized evidence-to-model bindings across the entire Space using canonical SurfaceKeys.
 * Replaces duplicated route/table/topic/triage matching in completeness.ts, index-builder.ts,
 * handlers-brief.ts, and sync-evidence.ts.
 */
export function buildSpaceBindings(model: SpaceModel, stepGraph: StepGraph): SpaceBindingIndex {
  const endpointIdsByRouteKey = new Map<SurfaceKey, string[]>();
  const outboundKeyByEndpointId = new Map<string, SurfaceKey[]>();

  const registerInterface = (
    interfaces: readonly {
      readonly kind: string;
      readonly base_path?: string;
      readonly entries: readonly {
        readonly id: string;
        readonly method?: string;
        readonly path?: string;
        readonly field?: string;
        readonly rpc?: string;
      }[];
    }[] = [],
    ownerId?: string,
  ) => {
    for (const iface of interfaces) {
      for (const ep of iface.entries) {
        const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
        const computed =
          iface.kind === "websocket" || ep.method?.toUpperCase() === "WS"
            ? computeSurfaceKey({ kind: "ws_channel", path: fullPath })
            : ep.field
              ? computeSurfaceKey({ kind: "route", field: ep.field })
              : ep.rpc
                ? computeSurfaceKey({ kind: "route", rpc: ep.rpc })
                : ep.method && fullPath
                  ? computeSurfaceKey({ kind: "route", method: ep.method, path: fullPath })
                  : undefined;

        if (!computed) continue;
        const allKeys = [computed.surface_key, ...computed.match_keys];
        for (const k of allKeys) {
          addMulti(endpointIdsByRouteKey, k, ep.id);
          const outKey = routeKeyToOutboundKey(k);
          if (outKey) {
            addMulti(outboundKeyByEndpointId, ep.id, outKey);
            if (ownerId) addMulti(outboundKeyByEndpointId, ownerId, outKey);
          }
        }
      }
    }
  };

  for (const sys of model.systems) {
    registerInterface(sys.stub_contracts?.interfaces, sys.id);
    for (const comp of sys.components) {
      registerInterface(comp.contracts.interfaces, comp.id);
    }
  }
  for (const ext of model.externals) {
    registerInterface(ext.contracts.interfaces, ext.id);
  }

  const byComponent = new Map<string, ComponentBindingTable>();

  for (const sys of model.systems) {
    for (const comp of sys.components) {
      const table = buildComponentBindings(model, sys, comp, stepGraph, outboundKeyByEndpointId);
      byComponent.set(comp.id, table);
    }
  }

  return {
    byComponent,
    endpointIdsByRouteKey,
    outboundKeyByEndpointId,
  };
}

export function buildComponentBindings(
  model: SpaceModel,
  sys: LoadedSystem,
  comp: LoadedComponent,
  stepGraph: StepGraph,
  outboundKeyByEndpointId: ReadonlyMap<string, readonly SurfaceKey[]>,
): ComponentBindingTable {
  const evidence = resolveComponentEvidence(model, sys, comp);
  const triageRules = comp.component.triage ?? [];

  // Map natural SurfaceKey -> authored entity IDs
  const authoredNatural = new Map<SurfaceKey, string[]>();
  const authoredExplicit = new Map<string, string[]>();
  const authoredMatchKeys = new Map<SurfaceKey, string[]>();
  let hasWsInterface = false;

  for (const iface of comp.contracts.interfaces ?? []) {
    if (iface.kind === "websocket") hasWsInterface = true;
    for (const ep of iface.entries) {
      if (ep.surface) addMulti(authoredExplicit, ep.surface, ep.id);
      const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
      if (iface.kind === "websocket" || ep.method?.toUpperCase() === "WS") {
        const k = computeSurfaceKey({ kind: "ws_channel", path: fullPath });
        addMulti(authoredNatural, k.surface_key, ep.id);
      } else if (ep.field) {
        const k = computeSurfaceKey({ kind: "route", field: ep.field });
        addMulti(authoredNatural, k.surface_key, ep.id);
      } else if (ep.rpc) {
        const k = computeSurfaceKey({ kind: "route", rpc: ep.rpc });
        addMulti(authoredNatural, k.surface_key, ep.id);
      } else if (ep.method && fullPath) {
        const k = computeSurfaceKey({ kind: "route", method: ep.method, path: fullPath });
        addMulti(authoredNatural, k.surface_key, ep.id);
        for (const mk of k.match_keys) addMulti(authoredMatchKeys, mk, ep.id);
      }
    }
  }

  for (const sub of comp.contracts.subscriptions ?? []) {
    if (sub.surface) addMulti(authoredExplicit, sub.surface, sub.id);
    const msgSlug = typeof sub.message === "string" ? sub.message.split("/").pop() : undefined;
    if (msgSlug) {
      const k = computeSurfaceKey({ kind: "subscription", channel: msgSlug });
      addMulti(authoredNatural, k.surface_key, sub.id);
      for (const mk of k.match_keys) addMulti(authoredMatchKeys, mk, sub.id);
    }
  }

  for (const job of comp.contracts.jobs ?? []) {
    if (job.surface) addMulti(authoredExplicit, job.surface, job.id);
    const slug = job.id.split("/").pop();
    const k = computeSurfaceKey({ kind: "job", job_name: slug, cron: job.cron });
    addMulti(authoredNatural, k.surface_key, job.id);
    for (const mk of k.match_keys) addMulti(authoredMatchKeys, mk, job.id);
  }

  for (const scr of comp.screens.screens ?? []) {
    if (scr.surface) addMulti(authoredExplicit, scr.surface, scr.id);
    if (scr.route) {
      const k = computeSurfaceKey({ kind: "screen", path: scr.route });
      addMulti(authoredNatural, k.surface_key, scr.id);
    }
  }

  for (const dep of comp.component.depends_on ?? []) {
    const depSlug = dep.replace(/^(?:module|service|app):/, "");
    const k = computeSurfaceKey({ kind: "module_dep", from_pkg: comp.slug, to_pkg: depSlug });
    addMulti(authoredNatural, k.surface_key, dep);
  }

  for (const mod of comp.component.public_modules ?? []) {
    const k = computeSurfaceKey({ kind: "module_export", package_slug: comp.slug, export_name: mod.name });
    addMulti(authoredNatural, k.surface_key, `${comp.id}::${mod.name}`);
  }

  for (const st of sys.stores) {
    if (st.owner !== comp.id) continue;
    for (const rec of st.records ?? []) {
      const tbl = rec.table ?? rec.id.split("/").pop();
      if (tbl) {
        const k = computeSurfaceKey({ kind: "table", table: tbl });
        addMulti(authoredNatural, k.surface_key, rec.id);
        for (const mk of k.match_keys) addMulti(authoredMatchKeys, mk, rec.id);
      }
    }
  }

  for (const top of sys.topics) {
    if (top.owner !== comp.id) continue;
    for (const msg of top.messages ?? []) {
      if (msg.surface) addMulti(authoredExplicit, msg.surface, msg.id);
      const slug = msg.id.split("/").pop();
      if (slug) {
        const k = computeSurfaceKey({ kind: "topic", channel: slug });
        addMulti(authoredNatural, k.surface_key, msg.id);
        for (const mk of k.match_keys) addMulti(authoredMatchKeys, mk, msg.id);
      }
    }
  }

  // Outbound HTTP keys modeled in this component's handlers/procedures
  const modeledOutboundKeys = new Map<SurfaceKey, string[]>();
  const allModeledCallStepIds: string[] = [];
  for (const step of stepGraph.byComponent.get(comp.id) ?? []) {
    if (step.effect.kind === "call") {
      if (!allModeledCallStepIds.includes(step.id)) allModeledCallStepIds.push(step.id);
      for (const outKey of outboundKeyByEndpointId.get(step.effect.endpoint_id) ?? []) {
        addMulti(modeledOutboundKeys, outKey, step.id);
      }
    }
  }

  // Group scanned surfaces by canonical SurfaceKey (deduplicating declarative + heuristic hits once)
  const grouped = new Map<
    SurfaceKey,
    {
      computed: ReturnType<typeof deriveSurfaceKeyFromRecord>;
      records: SurfaceRecord[];
    }
  >();
  for (const s of evidence.surfaces) {
    const role = apiObservationRole(s);
    if (role === "fixture" || role === "conditional" || role === "router_fragment" || (role === "client_contract" && s.kind !== "outbound_call")) continue;
    if (isDeclarationOnlyOutbound(s)) continue;
    const precomputedKey = (s as SurfaceRecord & { readonly surface_key?: SurfaceKey }).surface_key;
    const precomputedMatchKeys = (s as SurfaceRecord & { readonly match_keys?: readonly SurfaceKey[] }).match_keys;
    const computed = precomputedKey
      ? {
          surface_key: precomputedKey,
          match_keys: precomputedMatchKeys ?? [],
          resolution: "concrete" as const,
        }
      : deriveSurfaceKeyFromRecord(s);
    if (computed.surface_key === "ws:unscoped" && hasWsInterface) continue;
    let bucket = grouped.get(computed.surface_key);
    if (!bucket) {
      bucket = { computed, records: [] };
      grouped.set(computed.surface_key, bucket);
    }
    bucket.records.push(s);
  }

  const entries: BoundSurfaceEntry[] = [];
  const byKey = new Map<SurfaceKey, BoundSurfaceEntry>();
  const byFacet = new Map<FacetName, BoundSurfaceEntry[]>();

  for (const [surfaceKey, { computed, records }] of grouped.entries()) {
    const primary = pickPrimaryOccurrence(records);
    let boundIds: readonly string[] = [];
    let matchedVia: BoundSurfaceEntry["matched_via"];

    const nat = authoredNatural.get(surfaceKey);
    if (nat && nat.length > 0) {
      boundIds = nat;
      matchedVia = "natural_key";
    } else {
      for (const r of records) {
        const exp = authoredExplicit.get(r.surface_id) ?? authoredExplicit.get(surfaceKey);
        if (exp && exp.length > 0) {
          boundIds = exp;
          matchedVia = "explicit_surface";
          break;
        }
      }
    }

    if (boundIds.length === 0) {
      for (const mk of computed.match_keys) {
        const m = authoredMatchKeys.get(mk) ?? authoredNatural.get(mk);
        if (m && m.length > 0) {
          boundIds = m;
          matchedVia = "version_agnostic";
          break;
        }
      }
    }

    // Retain spec metadata for implemented or reviewed surfaces, but a declaration
    // alone does not establish a new trigger.
    if (!boundIds.length && records.every((record) => apiObservationRole(record) === "spec_only")) continue;

    if (boundIds.length === 0 && primary.facet === "outbound_calls") {
      let m =
        modeledOutboundKeys.get(surfaceKey) ??
        computed.match_keys.map((mk) => modeledOutboundKeys.get(mk)).find((x) => x && x.length > 0);
      // Match concrete outbound path segments (e.g. /admin/variant/vcc/{}) against parameterized modeled endpoints (/admin/variant/{}/{}),
      // and allow leading base-path / API gateway prefix mismatches (e.g. /vehicle/fyon/{} vs /api/vehicle/fyon/{} or /parameters/resolve vs /resolve).
      if ((!m || m.length === 0) && surfaceKey.startsWith("outbound:http:")) {
        const parts = surfaceKey.split(":");
        const method = parts[2];
        const segs = (parts.slice(3).join(":") || "").replace(/\/+$/, "").split("/").filter(Boolean);
        for (const [mk, stepIds] of modeledOutboundKeys.entries()) {
          if (!mk.startsWith(`outbound:http:${method}:`)) continue;
          const mSegs = mk.slice(`outbound:http:${method}:`.length).replace(/\/+$/, "").split("/").filter(Boolean);
          if (mSegs.length === segs.length) {
            if (mSegs.every((ms, i) => ms === segs[i] || ms === "{}" || segs[i] === "{}")) {
              m = stepIds;
              break;
            }
          } else {
            const shorter = mSegs.length < segs.length ? mSegs : segs;
            const longer = mSegs.length < segs.length ? segs : mSegs;
            if (shorter.length > 0 && !(shorter.length === 1 && shorter[0] === "{}")) {
              const offset = longer.length - shorter.length;
              if (shorter.every((s, i) => s === longer[offset + i] || s === "{}" || longer[offset + i] === "{}")) {
                m = stepIds;
                break;
              }
            }
          }
        }
      }
      if (m && m.length > 0) {
        boundIds = m;
        matchedVia = "modeled_call";
      } else {
        const isDynamicOutbound =
          surfaceKey.startsWith("outbound:dynamic:") ||
          records.every((r) => (r.details as Record<string, unknown> | undefined)?.dynamic === true);
        if (isDynamicOutbound && allModeledCallStepIds.length > 0) {
          boundIds = allModeledCallStepIds;
          matchedVia = "modeled_call";
        }
      }
    }

    let status: SurfaceBindingStatus;
    let triageRule: TriageRule | undefined;

    if (boundIds.length > 0) {
      status = "bound";
    } else {
      const legacyOutboundCandidates: string[] = [];
      if (primary.facet === "outbound_calls") {
        for (const r of records) {
          const d = (r.details ?? {}) as Record<string, unknown>;
          const m = typeof d.method === "string" ? d.method.toUpperCase() : undefined;
          const p = typeof d.path === "string" ? d.path : undefined;
          if (m && p) legacyOutboundCandidates.push(`outbound:${m}:${p}`);
        }
      }
      const triageCandidates = [
        surfaceKey,
        ...computed.match_keys,
        ...records.map((r) => r.surface_id),
        ...legacyOutboundCandidates,
      ];
      triageRule = findMatchingTriage(triageCandidates, triageRules);
      if (triageRule) {
        status = triageRule.disposition === "deferred" ? "deferred" : "triaged";
      } else {
        status = "unaccounted";
      }
    }

    const entry: BoundSurfaceEntry = {
      surface_key: surfaceKey,
      facet: primary.facet,
      kind: primary.kind,
      status,
      occurrences: records,
      primary_occurrence: primary,
      bound_entity_ids: boundIds,
      ...(triageRule ? { triage_rule: triageRule } : {}),
      ...(matchedVia ? { matched_via: matchedVia } : {}),
    };

    entries.push(entry);
    byKey.set(surfaceKey, entry);
    let flist = byFacet.get(entry.facet);
    if (!flist) {
      flist = [];
      byFacet.set(entry.facet, flist);
    }
    flist.push(entry);
  }

  // Match scanned screen blueprints (`evidence/<repo>/screens.json`) to this component's package root
  const matchedScreens: ScreenBlueprint[] = [];
  const evScreens = (evidence.evidence as { readonly screens?: { readonly screens?: readonly ScreenBlueprint[] } } | undefined)?.screens?.screens;
  if (evScreens && evScreens.length > 0) {
    const pkgPath = evidence.package_root?.path ?? evidence.home_path ?? ".";
    for (const sb of evScreens) {
      if (pkgPath === "." || sb.package_root === pkgPath || sb.file.startsWith(`${pkgPath}/`)) {
        matchedScreens.push(sb);
      }
    }
  }

  return {
    component_id: comp.id,
    system_id: sys.id,
    evidence,
    entries,
    byKey,
    byFacet,
    screens: matchedScreens,
  };
}
