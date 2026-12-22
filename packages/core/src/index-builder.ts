import type { SurfaceRecord } from "@groundwork/schema";
import { canonicalizePath, isConfiguredApiClient, isDeclarationOnlyOutbound } from "@groundwork/schema";
import {
  buildSpaceBindings,
  isServedSurface,
  type SpaceBindingIndex,
} from "./binding.js";
import {
  buildCallGraphLookup,
  computeTriggerReachability,
  findTriggerSymbol,
  normalizeRoutePath,
} from "./call-graph-synthesis.js";
import { isStubOrEmptyHandler } from "./handlers-brief.js";
/**
 * Unified triage matcher across index-builder and gap-ledger.
 * Matches exact or glob patterns against both surface_id and canonical lowercase surface_key,
 * supporting `**` anywhere and a trailing `*` crossing `/`.
 */
export function matchesTriageSurfacePattern(candidate: string, pattern: string): boolean {
  if (!candidate || !pattern) return false;
  if (candidate === pattern) return true;
  const lcCand = candidate.toLowerCase();
  const lcPat = pattern.toLowerCase();
  if (lcCand === lcPat) return true;
  if (!lcPat.includes("*")) return false;
  const normalizedPat =
    lcPat.endsWith("*") && !lcPat.endsWith("**") ? `${lcPat.slice(0, -1)}**` : lcPat;
  const escaped = normalizedPat
    .replace(/\*\*/g, "__GLOBSTAR__")
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/__GLOBSTAR__/g, ".*");
  return new RegExp(`^${escaped}$`).test(lcCand);
}
import { evaluateComponentHandlers } from "./handlers-brief.js";
import type { LoadedComponent, LoadedSystem, SpaceModel, SpaceProblem } from "./model.js";
import { buildStepGraph, type NormalizedStep, type StepGraph } from "./step-graph.js";

export type EdgeKind = "call" | "observed" | "unresolved_call" | "publish" | "consume" | "read" | "write" | "causes" | "depends" | "groups";

export interface DerivedEdge {
  readonly from: string; // component ID
  readonly from_system: string;
  readonly to: string; // component, store, topic, external, or stub system ID
  readonly to_system?: string;
  readonly kind: EdgeKind;
  readonly via: string; // endpoint, message, schema, or handler#step
  readonly label?: string;
  /** Handler or procedure ID that produced this edge (e.g. "handler:wordloop-core/ws-recording") */
  readonly source_handler?: string;
  /** Exact step anchor that produced this edge (e.g. "handler:wordloop-core/ws-recording#stream-audio") */
  readonly source_step?: string;
}

export interface ModelGap {
  readonly kind:
    | "unmapped_system"
    | "unresolved_call"
    | "unowned_resource"
    | "observed_edge_unpromoted"
    | "unmodeled_connection"
    | "unmodeled_trigger"
    | "unmodeled_store_table"
    | "unmodeled_topic_message"
    | "missing_handler"
    | "scaffold_handler"
    | "unclassified_store"
    | "external_shadows_internal"
    | "missing_schema"
    | "scanner_gap";
  readonly entity_id: string;
  readonly detail: string;
}

export interface IndexedEntity {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly system_id?: string;
  readonly component_id?: string;
  readonly data: unknown;
}

export interface SpaceIndex {
  readonly model: SpaceModel;
  readonly byId: ReadonlyMap<string, IndexedEntity>;
  readonly handlerByTrigger: ReadonlyMap<string, IndexedEntity>;
  readonly edges: readonly DerivedEdge[];
  readonly gaps: readonly ModelGap[];
  readonly problems: readonly SpaceProblem[];
  readonly rolesByComponent: ReadonlyMap<string, readonly string[]>;
  get(id: string): IndexedEntity | undefined;
  callsOf(id: string): readonly DerivedEdge[];
  callersOf(id: string): readonly DerivedEdge[];
  find(query: string): readonly IndexedEntity[];
}

export interface BuildIndexOptions {
  readonly stepGraph?: StepGraph;
  readonly bindings?: SpaceBindingIndex;
}

export function buildIndex(model: SpaceModel, opts?: BuildIndexOptions): SpaceIndex {
  const stepGraph = opts?.stepGraph ?? buildStepGraph(model);
  const bindings = opts?.bindings ?? buildSpaceBindings(model, stepGraph);
  const callGraphLookups = new Map<NonNullable<SpaceModel["evidence"][string]["call_graph"]>, ReturnType<typeof buildCallGraphLookup>>();
  const byId = new Map<string, IndexedEntity>();
  const handlerByTrigger = new Map<string, IndexedEntity>();
  const ownerOfEndpoint = new Map<string, { componentId: string; systemId?: string }>();
  const topicOfMessage = new Map<string, { topicId: string; systemId?: string }>();
  const systemOfComponent = new Map<string, string>();
  const rolesByComponent = new Map<string, string[]>();
  const edges: DerivedEdge[] = [];
  const gaps: ModelGap[] = [];
  const problems: SpaceProblem[] = [];

  for (const d of model.domains) {
    byId.set(d.id, { id: d.id, kind: "domain", name: d.name, data: d });
  }
  for (const t of model.config.teams ?? []) {
    byId.set(t.id, { id: t.id, kind: "team", name: t.name, data: t });
  }
  for (const a of model.config.actors ?? []) {
    byId.set(a.id, { id: a.id, kind: "actor", name: a.name, data: a });
  }
  for (const o of model.config.organisations ?? []) {
    byId.set(o.id, { id: o.id, kind: "organisation", name: o.name, data: o });
  }

  // Externals
  for (const ext of model.externals) {
    byId.set(ext.id, { id: ext.id, kind: "external", name: ext.external.name, data: ext });
    for (const iface of ext.contracts.interfaces ?? []) {
      byId.set(iface.id, { id: iface.id, kind: "interface", name: iface.id, component_id: ext.id, data: iface });
      for (const ep of iface.entries) {
        const label =
          ep.method && ep.path
            ? `${ep.method} ${iface.base_path ?? ""}${ep.path}`
            : ep.command ?? ep.signature ?? ep.rpc ?? ep.field ?? ep.name ?? ep.id;
        byId.set(ep.id, { id: ep.id, kind: "endpoint", name: label, component_id: ext.id, data: ep });
        ownerOfEndpoint.set(ep.id, { componentId: ext.id });
      }
    }
    for (const sch of ext.contracts.schemas ?? []) {
      byId.set(sch.id, { id: sch.id, kind: "schema", name: sch.id, component_id: ext.id, data: sch });
    }
  }

  // Unassigned resources
  for (const st of model.unassigned_stores) {
    byId.set(st.id, { id: st.id, kind: "store", name: st.name, data: st });
    if (st.owner === "unknown") {
      gaps.push({ kind: "unowned_resource", entity_id: st.id, detail: `Store ${st.id} has owner: unknown` });
    }
    for (const rec of st.records ?? []) {
      byId.set(rec.id, { id: rec.id, kind: "schema", name: rec.table ?? rec.id, component_id: st.id, data: rec });
    }
  }
  for (const top of model.unassigned_topics) {
    byId.set(top.id, { id: top.id, kind: "topic", name: top.name, data: top });
    if (top.owner === "unknown") {
      gaps.push({ kind: "unowned_resource", entity_id: top.id, detail: `Topic ${top.id} has owner: unknown` });
    }
    for (const msg of top.messages ?? []) {
      byId.set(msg.id, { id: msg.id, kind: "message", name: msg.id, component_id: top.id, data: msg });
      topicOfMessage.set(msg.id, { topicId: top.id });
    }
  }

  // Systems, components, stores, topics (Pass 1: index all declarations)
  for (const sys of model.systems) {
    byId.set(sys.id, { id: sys.id, kind: "system", name: sys.system.name, system_id: sys.id, data: sys });
    if (!sys.system.mapped) {
      gaps.push({ kind: "unmapped_system", entity_id: sys.id, detail: `System ${sys.id} is marked mapped: false` });
    }

    if (sys.stub_contracts) {
      for (const iface of sys.stub_contracts.interfaces ?? []) {
        byId.set(iface.id, { id: iface.id, kind: "interface", name: iface.id, system_id: sys.id, data: iface });
        for (const ep of iface.entries) {
          const label =
            ep.method && ep.path
              ? `${ep.method} ${iface.base_path ?? ""}${ep.path}`
              : ep.command ?? ep.signature ?? ep.rpc ?? ep.field ?? ep.name ?? ep.id;
          byId.set(ep.id, { id: ep.id, kind: "endpoint", name: label, system_id: sys.id, data: ep });
          ownerOfEndpoint.set(ep.id, { componentId: sys.id, systemId: sys.id });
        }
      }
      for (const sch of sys.stub_contracts.schemas ?? []) {
        byId.set(sch.id, { id: sch.id, kind: "schema", name: sch.id, system_id: sys.id, data: sch });
      }
    }

    for (const st of sys.stores) {
      byId.set(st.id, { id: st.id, kind: "store", name: st.name, system_id: sys.id, data: st });
      systemOfComponent.set(st.id, sys.id);
      if (st.owner === "unknown") {
        gaps.push({ kind: "unowned_resource", entity_id: st.id, detail: `Store ${st.id} has owner: unknown` });
      }
      for (const rec of st.records ?? []) {
        byId.set(rec.id, { id: rec.id, kind: "schema", name: rec.table ?? rec.id, system_id: sys.id, component_id: st.id, data: rec });
      }
    }

    for (const top of sys.topics) {
      byId.set(top.id, { id: top.id, kind: "topic", name: top.name, system_id: sys.id, data: top });
      systemOfComponent.set(top.id, sys.id);
      if (top.owner === "unknown") {
        gaps.push({ kind: "unowned_resource", entity_id: top.id, detail: `Topic ${top.id} has owner: unknown` });
      }
      for (const msg of top.messages ?? []) {
        byId.set(msg.id, { id: msg.id, kind: "message", name: msg.id, system_id: sys.id, component_id: top.id, data: msg });
        topicOfMessage.set(msg.id, { topicId: top.id, systemId: sys.id });
      }
    }

    for (const comp of sys.components) {
      byId.set(comp.id, { id: comp.id, kind: comp.component.kind, name: comp.component.name, system_id: sys.id, component_id: comp.id, data: comp });
      systemOfComponent.set(comp.id, sys.id);

      const roles = new Set<string>();
      const ifaceKinds = new Set((comp.contracts.interfaces ?? []).map((i) => i.kind));
      if (ifaceKinds.has("rest") || ifaceKinds.has("graphql") || ifaceKinds.has("grpc") || ifaceKinds.has("websocket")) roles.add("api");
      if (ifaceKinds.has("mcp") || comp.component.form === "tool") roles.add("mcp");
      if (ifaceKinds.has("sdk") || comp.component.form === "library") roles.add("sdk");
      if (ifaceKinds.has("cli") || comp.component.form === "cli") roles.add("cli");
      if ((comp.contracts.subscriptions?.length ?? 0) > 0) roles.add("worker");
      if ((comp.contracts.jobs?.length ?? 0) > 0) roles.add("scheduler");
      if (comp.component.kind === "app" && comp.component.form !== "cli" && comp.component.form !== "tool") roles.add("ui");
      rolesByComponent.set(comp.id, [...roles]);

      for (const iface of comp.contracts.interfaces ?? []) {
        byId.set(iface.id, { id: iface.id, kind: "interface", name: iface.id, system_id: sys.id, component_id: comp.id, data: iface });
        for (const ep of iface.entries) {
          const label =
            ep.method && ep.path
              ? `${ep.method} ${iface.base_path ?? ""}${ep.path}`
              : ep.command ?? ep.signature ?? ep.rpc ?? ep.field ?? ep.name ?? ep.id;
          byId.set(ep.id, { id: ep.id, kind: "endpoint", name: label, system_id: sys.id, component_id: comp.id, data: ep });
          ownerOfEndpoint.set(ep.id, { componentId: comp.id, systemId: sys.id });
        }
      }
      for (const sub of comp.contracts.subscriptions ?? []) {
        byId.set(sub.id, { id: sub.id, kind: "subscription", name: sub.id, system_id: sys.id, component_id: comp.id, data: sub });
      }
      for (const job of comp.contracts.jobs ?? []) {
        byId.set(job.id, { id: job.id, kind: "job", name: job.id, system_id: sys.id, component_id: comp.id, data: job });
      }
      for (const inter of comp.contracts.interactions ?? []) {
        byId.set(inter.id, { id: inter.id, kind: "interaction", name: inter.id, system_id: sys.id, component_id: comp.id, data: inter });
      }
      for (const sch of comp.contracts.schemas ?? []) {
        byId.set(sch.id, { id: sch.id, kind: "schema", name: sch.id, system_id: sys.id, component_id: comp.id, data: sch });
      }
      for (const scr of comp.screens.screens ?? []) {
        byId.set(scr.id, { id: scr.id, kind: "screen", name: scr.name ?? scr.id, system_id: sys.id, component_id: comp.id, data: scr });
      }
      for (const proc of comp.handlers.procedures ?? []) {
        byId.set(proc.id, { id: proc.id, kind: "procedure", name: proc.summary, system_id: sys.id, component_id: comp.id, data: proc });
        for (const step of stepGraph.byOwner.get(proc.id) ?? []) {
          byId.set(step.id, { id: step.id, kind: "step", name: step.label, system_id: sys.id, component_id: comp.id, data: step.raw });
        }
      }
      for (const h of comp.handlers.handlers) {
        const ent: IndexedEntity = { id: h.id, kind: "handler", name: h.summary, system_id: sys.id, component_id: comp.id, data: h };
        byId.set(h.id, ent);
        handlerByTrigger.set(h.on, ent);
        for (const step of stepGraph.byOwner.get(h.id) ?? []) {
          byId.set(step.id, { id: step.id, kind: "step", name: step.label, system_id: sys.id, component_id: comp.id, data: step.raw });
        }
      }
    }
  }

  for (const flow of model.flows) {
    byId.set(flow.id, { id: flow.id, kind: "flow", name: flow.name, data: flow });
  }

  // Pass 2: derive edges, referential integrity & Trigger Ledger
  const checkRef = (
    ownerId: string,
    field: string,
    targetId: string | undefined,
    allowUnknown = false,
  ) => {
    if (!targetId) return;
    if (allowUnknown && targetId === "unknown") return;
    if (!byId.has(targetId)) {
      problems.push({
        severity: "warning",
        code: "unresolved_ref",
        entity_id: ownerId,
        message: `${ownerId} references unknown ${field} '${targetId}'`,
      });
    }
  };

  for (const d of model.domains) {
    checkRef(d.id, "parent domain", d.parent);
  }
  for (const t of model.config.teams ?? []) {
    const tid = t.id.startsWith("team:") ? t.id : `team:${t.id}`;
    checkRef(tid, "organisation", t.organisation);
  }
  for (const a of model.config.actors ?? []) {
    const aid = a.id.startsWith("actor:") ? a.id : `actor:${a.id}`;
    for (const u of a.uses ?? []) {
      checkRef(aid, "uses target", u);
    }
  }
  for (const ext of model.externals) {
    if (ext.external.same_as) {
      checkRef(ext.id, "same_as", ext.external.same_as);
      gaps.push({
        kind: "external_shadows_internal",
        entity_id: ext.id,
        detail: `External ${ext.id} shadows internal entity ${ext.external.same_as}`,
      });
      problems.push({
        severity: "warning",
        code: "external_shadows_internal",
        entity_id: ext.id,
        message: `External '${ext.id}' declares same_as '${ext.external.same_as}' — consider consolidating callers onto the internal component.`,
      });
    }
  }

  // Detect stale `mapped: false` stub systems that are shadowed by an already-mapped component.
  const SERVICE_HOST_SUFFIXES = new Set([
    "api",
    "apiapp",
    "service",
    "graphql",
    "graphql-api",
    "graphql-api-v2",
    "function",
    "backend",
    "server",
  ]);
  const mappedComponents: Array<{ id: string; slug: string; systemId: string }> = [];
  for (const s of model.systems) {
    if (s.system.mapped === false) continue;
    for (const c of s.components) {
      mappedComponents.push({ id: c.id, slug: c.slug.toLowerCase(), systemId: s.id });
    }
  }
  for (const sys of model.systems) {
    if (sys.system.mapped !== false) continue;
    const stubSlug = sys.slug.toLowerCase();
    const matches = mappedComponents.filter((mc) => {
      if (mc.slug === stubSlug) return true;
      if (mc.slug.startsWith(`${stubSlug}-`)) {
        const suffix = mc.slug.slice(stubSlug.length + 1);
        if (SERVICE_HOST_SUFFIXES.has(suffix)) return true;
      }
      if (stubSlug.includes("-") && mc.slug.endsWith(`-${stubSlug}`)) return true;
      return false;
    });
    if (matches.length > 0) {
      const targetList = matches.map((m) => `${m.id} (in ${m.systemId})`).join(", ");
      problems.push({
        severity: "warning",
        code: "unmapped_system_shadows_mapped",
        entity_id: sys.id,
        message: `Unmapped stub '${sys.id}' appears to be shadowed by already-mapped component(s): ${targetList}. Rewire callers to the mapped component/endpoints and remove systems/${sys.slug}/.`,
      });
    }
  }

  for (const sys of model.systems) {
    checkRef(sys.id, "domain", sys.system.domain);
    checkRef(sys.id, "team", sys.system.team);

    for (const st of sys.stores) {
      checkRef(st.id, "store owner", st.owner, true);
      checkRef(st.id, "retention.job", st.retention?.job);
      const hasClasses =
        (st.data_classes && st.data_classes.length > 0) ||
        (st.records ?? []).some((r) => r.data_classes && r.data_classes.length > 0);
      if (sys.system.mapped !== false && !hasClasses) {
        gaps.push({
          kind: "unclassified_store",
          entity_id: st.id,
          detail: `Store ${st.id} has no data_classes classification`,
        });
        problems.push({
          severity: "warning",
          code: "unclassified_store",
          entity_id: st.id,
          message: `Store '${st.id}' has no data_classes metadata (e.g. [pii], [financial], [public]).`,
        });
      }
      for (const rec of st.records ?? []) {
        checkRef(rec.id, "retention.job", rec.retention?.job);
      }
    }
    for (const tp of sys.topics) {
      checkRef(tp.id, "topic owner", tp.owner, true);
      checkRef(tp.id, "retention.job", tp.retention?.job);
      for (const msg of tp.messages ?? []) {
        checkRef(msg.id, "retention.job", msg.retention?.job);
      }
    }

    for (const comp of sys.components) {
      const handledEntries = new Set(comp.handlers.handlers.map((h) => h.on));
      const depth = comp.component.depth ?? "full";
      const triageRules = comp.component.triage ?? [];
      const isTriggerTriaged = (candidates: readonly (string | undefined)[]): boolean =>
        triageRules.some(
          (r) =>
            r.disposition !== "deferred" &&
            candidates.some((c) => Boolean(c) && matchesTriageSurfacePattern(c!, r.surface)),
        );

      // Check declared schema references on endpoints (only flag dangling refs, not endpoints without authored schemas)
      for (const iface of comp.contracts.interfaces ?? []) {
        for (const ep of iface.entries) {
          if (ep.request && ep.request !== "none" && !byId.has(ep.request)) {
            gaps.push({ kind: "missing_schema", entity_id: ep.id, detail: `Endpoint ${ep.id} references unknown request schema '${ep.request}'` });
          }
          if (ep.response && ep.response !== "none" && !byId.has(ep.response)) {
            gaps.push({ kind: "missing_schema", entity_id: ep.id, detail: `Endpoint ${ep.id} references unknown response schema '${ep.response}'` });
          }
        }
      }

      // Trigger Ledger: every non-triaged declared trigger on a runtime component in a mapped system should have a handler
      // (blocking error at depth: full; warning at shallower depths so missing logic is never silently invisible)
      if (comp.component.kind !== "module" && sys.system.mapped !== false) {
        const missingSeverity: "error" | "warning" = depth === "full" ? "error" : "warning";
        for (const iface of comp.contracts.interfaces ?? []) {
          if (iface.known_from !== "implementation" && iface.known_from !== "declared-spec") continue;
          for (const ep of iface.entries) {
            if (handledEntries.has(ep.id)) continue;
            const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
            const synthRoute = ep.method && fullPath ? `route:${ep.method.toUpperCase()}:${fullPath}` : undefined;
            if (isTriggerTriaged([ep.surface, synthRoute, ep.id])) continue;
            const isOperationalProbe =
              Boolean(fullPath) &&
              /(?:^|\/)(?:health|healthz|healthcheck|live|livez|liveness|ready|readyz|readiness|startup|probes?|metrics)(?:\/|$)/i.test(fullPath!);
            gaps.push({ kind: "missing_handler", entity_id: ep.id, detail: `Endpoint ${ep.id} has no handler (depth: ${depth})` });
            problems.push({
              severity: isOperationalProbe ? "warning" : missingSeverity,
              code: "missing_handler",
              entity_id: ep.id,
              message: `Trigger ${ep.id} (${ep.method ?? iface.kind} ${fullPath ?? ""}) on ${comp.id} has no handler (depth: ${depth}). Add a handler in handlers.yaml or handlers/<resource>.yaml (or get user approval for a triage exemption).`,
            });
          }
        }
        for (const sub of comp.contracts.subscriptions ?? []) {
          if (handledEntries.has(sub.id)) continue;
          if (isTriggerTriaged([sub.surface, sub.id])) continue;
          gaps.push({ kind: "missing_handler", entity_id: sub.id, detail: `Subscription ${sub.id} has no handler (depth: ${depth})` });
          problems.push({
            severity: missingSeverity,
            code: "missing_handler",
            entity_id: sub.id,
            message: `Subscription trigger ${sub.id} (${sub.message}) on ${comp.id} has no handler (depth: ${depth}). Add a handler in handlers.yaml or handlers/<resource>.yaml.`,
          });
        }
        for (const job of comp.contracts.jobs ?? []) {
          if (handledEntries.has(job.id)) continue;
          if (isTriggerTriaged([job.surface, job.id])) continue;
          gaps.push({ kind: "missing_handler", entity_id: job.id, detail: `Job ${job.id} has no handler (depth: ${depth})` });
          problems.push({
            severity: missingSeverity,
            code: "missing_handler",
            entity_id: job.id,
            message: `Job trigger ${job.id} on ${comp.id} has no handler (depth: ${depth}). Add a handler in handlers.yaml or handlers/<resource>.yaml.`,
          });
        }
        for (const inter of comp.contracts.interactions ?? []) {
          if (handledEntries.has(inter.id)) continue;
          if (isTriggerTriaged([inter.id])) continue;
          gaps.push({ kind: "missing_handler", entity_id: inter.id, detail: `Interaction ${inter.id} has no handler (depth: ${depth})` });
          problems.push({
            severity: missingSeverity,
            code: "missing_handler",
            entity_id: inter.id,
            message: `Interaction trigger ${inter.id} on ${comp.id} has no handler (depth: ${depth}). Add a handler in handlers.yaml or handlers/<resource>.yaml.`,
          });
        }
        for (const scr of comp.screens.screens ?? []) {
          if (handledEntries.has(scr.id)) continue;
          if (isTriggerTriaged([scr.surface, scr.route ? `screen:${scr.route}` : undefined, scr.id])) continue;
          gaps.push({ kind: "missing_handler", entity_id: scr.id, detail: `Screen ${scr.id} has no handler (depth: ${depth})` });
          problems.push({
            severity: missingSeverity,
            code: "missing_handler",
            entity_id: scr.id,
            message: `Screen trigger ${scr.id} (${scr.route ?? scr.name ?? scr.id}) on ${comp.id} has no handler (depth: ${depth}). Add a handler in handlers.yaml or handlers/<resource>.yaml.`,
          });
        }
      }

      const compBinding = bindings.byComponent.get(comp.id);

      // Scanned Trigger Closure: every non-triaged scanned trigger surface (route, ws_channel, subscription, job, screen)
      // must be declared in contracts.yaml / screens.yaml (error on depth: full, warning on depth: contract-only).
      if (comp.component.kind !== "module" && sys.system.mapped !== false && (depth === "full" || depth === "contract-only")) {
        const handlerCheck = evaluateComponentHandlers(model, sys, comp, compBinding);
        for (const u of handlerCheck.unmodeled_scanned_triggers) {
          const detail = `Scanned ${u.kind} trigger ${u.surface_id} (${u.file}) on ${comp.id} is not declared in contracts.yaml/screens.yaml`;
          gaps.push({ kind: "unmodeled_trigger", entity_id: comp.id, detail });
          problems.push({
            severity: depth === "full" ? "error" : "warning",
            code: "unmodeled_trigger",
            entity_id: comp.id,
            file: u.file,
            message: `${detail}. Run \`handlers scaffold ${comp.id} --write\` to promote and scaffold it, or get explicit user approval to add a triage exemption in component.yaml.`,
          });
        }
      }

      // Scanned Store Table Closure & Published Topic Closure — driven by ComponentBindingTable
      if (comp.component.kind !== "module" && sys.system.mapped !== false && (depth === "full" || depth === "contract-only")) {
        const CONFIG_STORE_EXTRACTORS = new Set([
          "terraform",
          "dotnet-appsettings-store",
          "spring-config-store",
          "config-store-connection",
          "k8s-store-connection",
        ]);
        const missingTables = (compBinding?.byFacet.get("stores") ?? [])
          .filter((e) => e.status === "unaccounted" && e.kind === "table" && !CONFIG_STORE_EXTRACTORS.has(e.primary_occurrence.extractor))
          .map((e) => e.surface_key.replace(/^table:/, ""));
        if (missingTables.length > 0) {
          const detail = `${missingTables.length} scanned SQL table(s) on ${comp.id} are not declared in an owned store's records (${missingTables.slice(0, 8).join(", ")}${missingTables.length > 8 ? ", …" : ""})`;
          gaps.push({ kind: "unmodeled_store_table", entity_id: comp.id, detail });
          problems.push({
            severity: depth === "full" ? "error" : "warning",
            code: "unmodeled_store_table",
            entity_id: comp.id,
            message: `${detail}. Run \`groundwork sync ${comp.id} --write\` to populate stores/*.yaml from scanned DDL, or get explicit user approval to triage.`,
          });
        }

        const missingTopics = (compBinding?.byFacet.get("messages_published") ?? []).filter(
          (e) => e.status === "unaccounted",
        );
        for (const entry of missingTopics) {
          const s = entry.primary_occurrence;
          const detail = `Scanned published topic ${s.surface_id} (${s.file}) on ${comp.id} is not declared in an owned topic's messages`;
          gaps.push({ kind: "unmodeled_topic_message", entity_id: comp.id, detail });
          problems.push({
            severity: depth === "full" ? "error" : "warning",
            code: "unmodeled_topic_message",
            entity_id: comp.id,
            file: s.file,
            message: `${detail}. Run \`groundwork sync ${comp.id} --write\` to populate topics/*.yaml, or get explicit user approval to triage.`,
          });
        }
      }

      // Subscription consume edges + referential integrity
      for (const sub of comp.contracts.subscriptions ?? []) {
        const topicInfo = topicOfMessage.get(sub.message);
        if (!byId.has(sub.message)) {
          problems.push({
            severity: "error",
            code: "unresolved_subscription_message",
            entity_id: sub.id,
            message: `Subscription '${sub.id}' on ${comp.id} references unknown message '${sub.message}'. Run \`groundwork sync ${comp.id} --write\` or use a canonical message:<topic>/<id> ID.`,
          });
        }
        edges.push({
          from: topicInfo?.topicId ?? sub.message,
          from_system: topicInfo?.systemId ?? sys.id,
          to: comp.id,
          to_system: sys.id,
          kind: "consume",
          via: sub.id,
          label: sub.message,
        });
      }

      // Module / crate in-process dependencies (depends_on)
      for (const depId of comp.component.depends_on ?? []) {
        edges.push({
          from: comp.id,
          from_system: sys.id,
          to: depId,
          to_system: systemOfComponent.get(depId),
          kind: "depends",
          via: `${comp.id}->${depId}`,
          label: "depends on",
        });
      }

      // Umbrella .code-workspace repo membership (groups)
      const compHomeKey = comp.component.home ?? Object.keys(sys.system.homes ?? {})[0];
      const homeEv = compHomeKey ? model.evidence[compHomeKey] : undefined;
      const wsMembers = homeEv?.repository.workspace_members ?? [];
      if (wsMembers.length > 0) {
        const seenGrouped = new Set<string>();
        for (const member of wsMembers) {
          if (!member.repo_name) continue;
          const targetRepoLower = member.repo_name.toLowerCase();
          for (const targetSys of model.systems) {
            const defaultTargetHome = Object.keys(targetSys.system.homes ?? {})[0];
            for (const targetComp of targetSys.components) {
              if (targetComp.id === comp.id || seenGrouped.has(targetComp.id)) continue;
              const targetHome = targetComp.component.home ?? defaultTargetHome;
              const targetRepoName = targetHome ? model.evidence[targetHome]?.repository.repo_name : undefined;
              if (
                (targetHome && targetHome.toLowerCase() === targetRepoLower) ||
                (targetRepoName && targetRepoName.toLowerCase() === targetRepoLower)
              ) {
                seenGrouped.add(targetComp.id);
                edges.push({
                  from: comp.id,
                  from_system: sys.id,
                  to: targetComp.id,
                  to_system: targetSys.id,
                  kind: "groups",
                  via: `${comp.id}->${targetComp.id}`,
                  label: `groups (${member.source})`,
                });
              }
            }
          }
        }
      }

      // Observed edges (unpromoted ones are errors until promoted to a handler or removed/exempted)
      for (const obs of comp.component.observed_edges ?? []) {
        if (obs.status !== "unused_registration") {
          gaps.push({
            kind: "observed_edge_unpromoted",
            entity_id: comp.id,
            detail: `Observed edge ${obs.id} -> ${obs.to} (${obs.reason}) is not promoted to a handler`,
          });
          problems.push({
            severity: "error",
            code: "unmodeled_connection",
            entity_id: comp.id,
            message: `Unpromoted observed edge ${obs.id} -> ${obs.to} (${obs.reason}). Model it as a call step in handlers.yaml or handlers/<resource>.yaml, or get explicit user approval to remove/exempt it.`,
          });
        }
      }

      // Referential integrity on handlers + procedures using StepGraph
      for (const iface of comp.contracts.interfaces ?? []) {
        for (const pid of iface.pipeline ?? []) {
          if (!byId.has(pid)) {
            problems.push({
              severity: "error",
              code: "unresolved_procedure_ref",
              entity_id: iface.id,
              message: `Interface pipeline references unknown procedure '${pid}' on ${comp.id}`,
            });
          }
        }
      }

      const checkStepProcRefs = (steps: readonly NormalizedStep[]) => {
        for (const step of steps) {
          for (const eff of step.effects) {
            if (eff.kind === "run" && !byId.has(eff.procedure_id)) {
              problems.push({
                severity: "error",
                code: "unresolved_procedure_ref",
                entity_id: step.id,
                file: step.source_file,
                message: `Step '${step.id}' references unknown procedure '${eff.procedure_id}'`,
              });
            } else if (eff.kind === "dispatch") {
              for (const c of eff.cases) {
                if (!byId.has(c.procedure_id)) {
                  problems.push({
                    severity: "error",
                    code: "unresolved_procedure_ref",
                    entity_id: step.id,
                    file: step.source_file,
                    message: `Step '${step.id}' references unknown procedure '${c.procedure_id}'`,
                  });
                }
              }
            }
          }
        }
      };

      const nonImplementedEndpointIds = new Set<string>();
      for (const iface of comp.contracts.interfaces ?? []) {
        if (iface.known_from !== "implementation" && iface.known_from !== "declared-spec") {
          for (const ep of iface.entries ?? []) nonImplementedEndpointIds.add(ep.id);
        }
      }

      for (const h of comp.handlers.handlers) {
        if (!byId.has(h.on)) {
          problems.push({
            severity: "error",
            code: "unresolved_handler_trigger",
            entity_id: h.id,
            file: h.source_file,
            message: `Handler '${h.id}' references unknown trigger '${h.on}' (${h.source_file ?? "handlers.yaml"}). Use a canonical endpoint:, subscription:, job:, interaction:, or screen: ID.`,
          });
        }
        const isProbeHandler =
          /(?:^|\/)(?:get-|head-|any-)?(?:api-)?(?:health(?:check(?:-[a-z0-9-]+)?|z|-?live(?:ness)?|-?ready|-?readiness)?|livez?|readyz?|probes?(?:-(?:live|ready|startup))?|metrics|ping|status|(?:admin-app-)?version)$/i.test(
            h.id,
          );
        const isConsumerObserved = nonImplementedEndpointIds.has(h.on);
        if (isStubOrEmptyHandler(h) && !isProbeHandler && !isConsumerObserved) {
          gaps.push({
            kind: "scaffold_handler",
            entity_id: h.id,
            detail:
              h.status === "scaffold"
                ? `Handler ${h.id} on ${comp.id} is an untraced scaffold placeholder`
                : `Handler ${h.id} on ${comp.id} has empty or placeholder stub steps`,
          });
          problems.push({
            severity: "error",
            code: "scaffold_handler",
            entity_id: h.id,
            file: h.source_file,
            message:
              h.status === "scaffold"
                ? `Handler '${h.id}' on ${comp.id} has status: scaffold (steps not yet traced from code).`
                : `Handler '${h.id}' on ${comp.id} has empty or placeholder stub steps (no traced execution flow).`,
          });
        }
        checkStepProcRefs(stepGraph.byOwner.get(h.id) ?? []);
      }

      // Handler + reachable Procedure step edges — generated directly from StepGraph.effects
      const emitFlowEdges = (ownerFlowId: string) => {
        for (const step of stepGraph.byOwner.get(ownerFlowId) ?? []) {
          for (const eff of step.effects) {
            if (eff.kind === "call") {
              const target = ownerOfEndpoint.get(eff.endpoint_id);
              edges.push({
                from: comp.id,
                from_system: sys.id,
                to: target?.componentId ?? eff.endpoint_id,
                to_system: target?.systemId,
                kind: "call",
                via: eff.endpoint_id,
                label: step.raw.say ?? eff.endpoint_id,
                source_handler: ownerFlowId,
                source_step: step.id,
              });
            } else if (eff.kind === "unresolved_call") {
              gaps.push({
                kind: "unresolved_call",
                entity_id: step.id,
                detail: `Unresolved call (${eff.gap_id}): ${eff.target_hint}`,
              });
              edges.push({
                from: comp.id,
                from_system: sys.id,
                to: `unknown:${eff.gap_id}`,
                kind: "unresolved_call",
                via: step.id,
                label: eff.target_hint,
                source_handler: ownerFlowId,
                source_step: step.id,
              });
            } else if (eff.kind === "publish") {
              const topicInfo = topicOfMessage.get(eff.message_id);
              edges.push({
                from: comp.id,
                from_system: sys.id,
                to: topicInfo?.topicId ?? eff.message_id,
                to_system: topicInfo?.systemId,
                kind: "publish",
                via: eff.message_id,
                label: step.raw.say ?? eff.message_id,
                source_handler: ownerFlowId,
                source_step: step.id,
              });
            } else if (eff.kind === "read" && eff.store_id) {
              edges.push({
                from: comp.id,
                from_system: sys.id,
                to: eff.store_id,
                to_system: systemOfComponent.get(eff.store_id),
                kind: "read",
                via: eff.schema_id,
                label: step.raw.say ?? eff.schema_id,
                source_handler: ownerFlowId,
                source_step: step.id,
              });
            } else if (eff.kind === "write" && eff.store_id) {
              edges.push({
                from: comp.id,
                from_system: sys.id,
                to: eff.store_id,
                to_system: systemOfComponent.get(eff.store_id),
                kind: "write",
                via: eff.schema_id,
                label: step.raw.say ?? eff.schema_id,
                source_handler: ownerFlowId,
                source_step: step.id,
              });
            }
          }
        }
      };

      for (const proc of comp.handlers.procedures ?? []) {
        if (stepGraph.reachableProcedures.has(proc.id)) {
          checkStepProcRefs(stepGraph.byOwner.get(proc.id) ?? []);
          emitFlowEdges(proc.id);
        } else {
          problems.push({
            severity: "warning",
            code: "unreferenced_procedure",
            entity_id: proc.id,
            file: proc.source_file,
            message: `Procedure '${proc.id}' is not called by any handler or interface pipeline (${proc.source_file ?? "handlers.yaml"}). Attach it to a real trigger handler via 'run:'.`,
          });
        }
      }
      for (const h of comp.handlers.handlers) {
        emitFlowEdges(h.id);
      }

      // At module-boundary / stub depth, derive store edges ONLY when backed by scanned `table` evidence
      // so components with real DB scans connect to their stores without fabricating edges for unused stores.
      if (comp.component.kind !== "module" && depth !== "full" && depth !== "contract-only") {
        const resolvedEv = bindings.byComponent.get(comp.id)?.evidence;
        const scannedTableNames = new Set(
          (resolvedEv?.surfaces ?? [])
            .filter((s) => s.kind === "table")
            .map((s) =>
              String(s.details?.table ?? s.surface_id.replace(/^table:/, ""))
                .split(".")
                .pop()!
                .toLowerCase(),
            )
            .filter(Boolean),
        );
        if (scannedTableNames.size > 0) {
          const linkedStoreIds = new Set(
            edges
              .filter((e) => e.from === comp.id && (e.kind === "read" || e.kind === "write"))
              .map((e) => e.to),
          );
          for (const st of sys.stores) {
            if (linkedStoreIds.has(st.id)) continue;
            const matchedRec = (st.records ?? []).find((r) => {
              const tbl = String(r.table ?? r.id.split("/").pop() ?? "").split(".").pop()!.toLowerCase();
              return tbl.length > 0 && scannedTableNames.has(tbl);
            });
            if (matchedRec) {
              linkedStoreIds.add(st.id);
              edges.push({
                from: comp.id,
                from_system: sys.id,
                to: st.id,
                to_system: sys.id,
                kind: st.owner === comp.id ? "write" : "read",
                via: matchedRec.id,
                label: `table:${matchedRec.table ?? matchedRec.id} (scanned)`,
              });
            } else if (st.owner === comp.id) {
              linkedStoreIds.add(st.id);
              edges.push({
                from: comp.id,
                from_system: sys.id,
                to: st.id,
                to_system: sys.id,
                kind: "write",
                via: st.id,
                label: `${[...scannedTableNames].slice(0, 2).join(", ")} (scanned)`,
              });
            }
          }
        }
      }
    }
  }

  // Pass 3: Match scanned outbound_call surfaces against served component routes -> emit `observed` edges,
  // and emit explicit `scanner_gap` warnings whenever a scan is incomplete or hits dynamic/unresolvable URLs.
  const normalizePathForMatch = (p: string): string => canonicalizePath(p, { stripVersion: true });
  const isServedRoute = (s: SurfaceRecord): boolean => s.kind === "route" && isServedSurface(s);

  interface TargetRouteEntry {
    readonly componentId: string;
    readonly systemId: string;
    readonly surfaceId: string;
    readonly method: string;
    readonly path: string;
  }

  const routeIndex = new Map<string, TargetRouteEntry[]>();
  const addRouteIndex = (key: string, entry: TargetRouteEntry) => {
    // Never index Next.js/framework catch-all wildcard routes (e.g. /api/auth/{...nextauth}) as cross-service targets
    if (entry.path.includes("{...")) return;
    const arr = routeIndex.get(key) ?? [];
    if (!arr.some((e) => e.componentId === entry.componentId)) {
      arr.push(entry);
      routeIndex.set(key, arr);
    }
  };
  for (const sys of model.systems) {
    for (const comp of sys.components) {
      const resolved = bindings.byComponent.get(comp.id)?.evidence;
      if (!resolved) continue;
      if (comp.component.kind === "module") continue;

      // Register authored endpoints first
      for (const iface of comp.contracts.interfaces ?? []) {
        for (const ep of iface.entries) {
          if (!ep.method || !ep.path) continue;
          const fullPath = `${iface.base_path ?? ""}${ep.path}`;
          const key = `${ep.method.toUpperCase()} ${normalizePathForMatch(fullPath)}`;
          addRouteIndex(key, {
            componentId: comp.id,
            systemId: sys.id,
            surfaceId: ep.id,
            method: ep.method.toUpperCase(),
            path: fullPath,
          });
        }
      }

      // Register scanned served routes (prefer declarative_spec)
      const served = resolved.surfaces
        .filter(isServedRoute)
        .sort((a, b) => (a.denominator === "declarative_spec" ? 0 : 1) - (b.denominator === "declarative_spec" ? 0 : 1));
      for (const s of served) {
        const method = String(s.details?.method ?? "ANY").toUpperCase();
        const rPath = String(s.details?.path ?? "");
        if (!rPath) continue;
        const key = `${method} ${normalizePathForMatch(rPath)}`;
        addRouteIndex(key, {
          componentId: comp.id,
          systemId: sys.id,
          surfaceId: s.surface_id,
          method,
          path: rPath,
        });
      }
      // Register stub system contracts in routeIndex
      for (const iface of sys.stub_contracts?.interfaces ?? []) {
        for (const ep of iface.entries) {
          if (!ep.method || !ep.path) continue;
          const fullPath = `${iface.base_path ?? ""}${ep.path}`;
          const key = `${ep.method.toUpperCase()} ${normalizePathForMatch(fullPath)}`;
          addRouteIndex(key, {
            componentId: sys.id,
            systemId: sys.id,
            surfaceId: ep.id,
            method: ep.method.toUpperCase(),
            path: fullPath,
          });
        }
      }
    }
  }

  // Register external 3rd-party API contracts in routeIndex
  for (const ext of model.externals) {
    for (const iface of ext.contracts.interfaces ?? []) {
      for (const ep of iface.entries) {
        if (!ep.method || !ep.path) continue;
        const fullPath = `${iface.base_path ?? ""}${ep.path}`;
        const key = `${ep.method.toUpperCase()} ${normalizePathForMatch(fullPath)}`;
        addRouteIndex(key, {
          componentId: ext.id,
          systemId: ext.id,
          surfaceId: ep.id,
          method: ep.method.toUpperCase(),
          path: fullPath,
        });
      }
    }
  }

  // Track already-modeled (from -> via) and per-component modeled call routes / WS targets
  const modeledCallKeys = new Set<string>();
  const modeledCallTargets = new Set<string>();
  const modeledCallRoutesByComp = new Map<string, Set<string>>();
  const modeledWsByComp = new Set<string>();
  for (const e of edges) {
    if (e.kind === "call") {
      modeledCallKeys.add(`${e.from}|${e.to}|${e.via}`);
      modeledCallTargets.add(`${e.from}|${e.to}`);
      const ent = byId.get(e.via);
      if (ent && ent.kind === "endpoint") {
        const ep = ent.data as { method?: string; path?: string };
        if (ep.method && ep.path) {
          const norm = `${ep.method.toUpperCase()} ${normalizePathForMatch(ep.path)}`;
          modeledCallKeys.add(`${e.from}|${e.to}|${norm}`);
          const set = modeledCallRoutesByComp.get(e.from) ?? new Set<string>();
          set.add(norm);
          modeledCallRoutesByComp.set(e.from, set);
        }
        if (ep.path === "/ws" || e.via.includes("ws")) modeledWsByComp.add(e.from);
      }
    }
  }
  // Also count handlers bound to a websocket trigger (e.g. app WS client handler bound to core's ws endpoint)
  for (const sys of model.systems) {
    for (const comp of sys.components) {
      for (const h of comp.handlers.handlers) {
        if (h.on?.includes("ws")) modeledWsByComp.add(comp.id);
      }
    }
  }

  // Build lookup of workspace components by their scanned manifest package names (NuGet, npm, Go, Maven).
  // For monorepos (multiple components sharing one repo), restrict each component to its own bound package_root
  // so sibling monorepo apps do not cross-register each other's package names.
  const repoComponentCount = new Map<string, number>();
  for (const sys of model.systems) {
    for (const comp of sys.components) {
      const home = comp.component.home;
      if (home) repoComponentCount.set(home, (repoComponentCount.get(home) ?? 0) + 1);
    }
  }
  const getOwnedPackageRoots = (comp: LoadedComponent) => {
    const ev = bindings.byComponent.get(comp.id)?.evidence;
    if (!ev) return [];
    const home = comp.component.home;
    const isMonorepo = Boolean(home && (repoComponentCount.get(home) ?? 0) > 1);
    if (isMonorepo) {
      return ev.package_root ? [ev.package_root] : [];
    }
    return ev.evidence?.repository?.package_roots ?? (ev.package_root ? [ev.package_root] : []);
  };
  const GENERIC_PKG_NAMES = new Set([
    "app", "api", "web", "src", "client", "server", "common", "shared", "core", "domain", "models",
    "tests", "test", "example", "examples", "spring-boot-starter-parent", "root", "service",
  ]);
  const compByPackageName = new Map<string, Array<{ readonly comp: LoadedComponent; readonly sys: LoadedSystem }>>();
  for (const sys of model.systems) {
    for (const comp of sys.components) {
      for (const pr of getOwnedPackageRoots(comp)) {
        if (!pr.name || /(?:^|\.)(?:tests?|spec|example|sample|benchmark)$/i.test(pr.name)) continue;
        const cleanPkg = pr.name
          .replace(/^github\.com\/[^/]+\//i, "")
          .replace(/\/v\d+$/i, "")
          .replace(/^@[^/]+\//, "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "");
        if (cleanPkg.length < 4 || GENERIC_PKG_NAMES.has(cleanPkg)) continue;
        const list = compByPackageName.get(cleanPkg) ?? [];
        if (!list.some((x) => x.comp.id === comp.id)) list.push({ comp, sys });
        compByPackageName.set(cleanPkg, list);
      }
    }
  }
  // Drop ambiguous package names shared by >2 components (e.g. monorepo root package.json names)
  for (const [pkgKey, list] of compByPackageName.entries()) {
    if (list.length > 2) compByPackageName.delete(pkgKey);
  }

  for (const sys of model.systems) {
    for (const comp of sys.components) {
      const resolved = bindings.byComponent.get(comp.id)?.evidence;
      if (!resolved) continue;

      // Trust check 1: unsupported language or unsupported frameworks
      if (resolved.package_root?.language === "unknown") {
        gaps.push({
          kind: "scanner_gap",
          entity_id: comp.id,
          detail: `Package root ${resolved.package_root.path} has unknown language — scanner cannot verify routes or outbound calls`,
        });
      }
      const unsupportedFws = (resolved.package_root?.frameworks ?? []).filter((fw) => fw.support === "unsupported");
      for (const fw of unsupportedFws) {
        gaps.push({
          kind: "scanner_gap",
          entity_id: comp.id,
          detail: `Detected framework "${fw.name}" (${fw.facet}) is unsupported by the scanner — coverage may be incomplete`,
        });
      }

      // Derive `depends` edges from scanned internal manifest `module_dep` surfaces
      const existingDepends = new Set<string>(comp.component.depends_on ?? []);
      const modDeps = resolved.surfaces.filter((s) => s.kind === "module_dep");
      for (const md of modDeps) {
        const rawTo = String((md.details as Record<string, unknown> | undefined)?.to ?? "").trim();
        if (!rawTo) continue;
        const cleanRaw = rawTo
          .replace(/^github\.com\/[^/]+\//i, "")
          .replace(/\/v\d+$/i, "")
          .replace(/^@[^/]+\//, "");
        const normTo = cleanRaw
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "");
        const strippedOrg = normTo.replace(/^(?:volvocars|volvo-cars|vcc|com-volvocars|dataservices|grip)-/, "");
        if (normTo.length < 3) continue;
        const pkgTargets = compByPackageName.get(normTo) ?? [];
        const matchedComps: Array<{ readonly comp: LoadedComponent; readonly sys: LoadedSystem }> = [];
        const seenTarget = new Set<string>();
        for (const t of pkgTargets) {
          if (t.comp.id !== comp.id && !seenTarget.has(t.comp.id)) {
            seenTarget.add(t.comp.id);
            matchedComps.push(t);
          }
        }
        if (matchedComps.length === 0) {
          for (const targetSys of model.systems) {
            for (const targetComp of targetSys.components) {
              if (targetComp.id === comp.id || seenTarget.has(targetComp.id)) continue;
              const slug = targetComp.slug.toLowerCase();
              const matched =
                slug === normTo ||
                (strippedOrg.length >= 4 && slug === strippedOrg);
              if (matched) {
                seenTarget.add(targetComp.id);
                matchedComps.push({ comp: targetComp, sys: targetSys });
              }
            }
          }
        }
        for (const target of matchedComps) {
          if (!existingDepends.has(target.comp.id)) {
            existingDepends.add(target.comp.id);
            edges.push({
              from: comp.id,
              from_system: sys.id,
              to: target.comp.id,
              to_system: target.sys.id,
              kind: "depends",
              via: md.surface_id,
              label: `manifest dependency (${md.extractor})`,
            });
          }
        }
      }

      // Also derive `depends` edges from repository.json package_roots[].declared_dependencies
      // matching any workspace component's published package name (NuGet, npm, Go, Maven).
      const ownPkgRoots = getOwnedPackageRoots(comp);
      for (const pr of ownPkgRoots) {
        for (const rawDep of pr.declared_dependencies ?? []) {
          const cleanDep = rawDep
            .replace(/^github\.com\/[^/]+\//i, "")
            .replace(/\/v\d+$/i, "")
            .replace(/^@[^/]+\//, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "");
          if (cleanDep.length < 4 || GENERIC_PKG_NAMES.has(cleanDep)) continue;
          const pkgTargets = compByPackageName.get(cleanDep) ?? [];
          if (pkgTargets.length === 0 || pkgTargets.length > 2) continue;
          for (const target of pkgTargets) {
            if (target.comp.id === comp.id || existingDepends.has(target.comp.id)) continue;
            existingDepends.add(target.comp.id);
            edges.push({
              from: comp.id,
              from_system: sys.id,
              to: target.comp.id,
              to_system: target.sys.id,
              kind: "depends",
              via: `${pr.manifest}:${rawDep}`,
              label: `package dependency (${rawDep})`,
            });
          }
        }
      }

      if (comp.component.kind === "module") continue;
      const outbound = resolved.surfaces.filter((s) => s.kind === "outbound_call");
      const dynamicFiles = new Set<string>();
      const seenObserved = new Set<string>();
      const compDepth = comp.component.depth ?? "full";
      const triageRules = comp.component.triage ?? [];
      const findMatchingTriage = (candidates: readonly (string | undefined)[]) =>
        triageRules.find(
          (r) =>
            r.disposition !== "deferred" &&
            candidates.some((c) => Boolean(c) && matchesTriageSurfacePattern(c!, r.surface)),
        );
      const isOutboundTriaged = (candidates: readonly (string | undefined)[]): boolean =>
        Boolean(findMatchingTriage(candidates));

      for (const s of outbound) {
        if (isDeclarationOnlyOutbound(s)) continue;
        const d = (s.details ?? {}) as Record<string, unknown>;
        if (d.dynamic === true) {
          if (
            !isOutboundTriaged([
              s.surface_id,
              s.surface_key,
              ...(s.match_keys ?? []),
              `outbound:dynamic:${s.file}`,
            ])
          ) {
            dynamicFiles.add(s.file);
          }
          continue;
        }
        // Case 1: Outbound WebSocket client connection (e.g. outbound:ws:...)
        if (s.surface_id.startsWith("outbound:ws:")) {
          if (compDepth !== "full" || sys.system.mapped === false) continue;
          if (modeledWsByComp.has(comp.id)) continue;
          if (isOutboundTriaged([s.surface_id, s.surface_key, ...(s.match_keys ?? []), "outbound:ws:*"])) continue;
          const wsKey = `${comp.id}|ws`;
          if (seenObserved.has(wsKey)) continue;
          seenObserved.add(wsKey);
          gaps.push({
            kind: "unmodeled_connection",
            entity_id: comp.id,
            detail: `Unmodeled outbound WebSocket connection from ${comp.id} (${s.file})`,
          });
          problems.push({
            severity: "error",
            code: "unmodeled_connection",
            entity_id: comp.id,
            file: s.file,
            message: `Unmodeled outbound WebSocket connection from ${comp.id} (surface ${s.surface_id}, file ${s.file}). Model a handler/call targeting the WebSocket endpoint, or get explicit user approval to add a triage exemption in component.yaml.`,
          });
          continue;
        }

        const method = String(d.method ?? "ANY").toUpperCase();
        const rawPath = typeof d.path === "string" ? d.path : undefined;
        if (!rawPath) continue;

        // A configured destination is discoverable in the ledger. Runtime edges need call evidence.
        if (isConfiguredApiClient(s)) continue;

        const normPath = normalizePathForMatch(rawPath);
        // Never match pure-wildcard paths with zero literal segments (e.g. `/{}` or `/`) across unrelated services
        const hasLiteralSegment = normPath
          .split("/")
          .some((seg) => seg.length > 0 && seg !== "{}");
        const normKey = `${method} ${normPath}`;
        // Also try stripping a single gateway/APIM prefix before /api/ (e.g. /price/api/v5/... -> /api/v5/...)
        // or a single /api prefix before /graphql (e.g. /api/graphql -> /graphql)
        const strippedPath = normPath
          .replace(/^\/[^/]+(?=\/api\/)/, "")
          .replace(/^\/api(?=\/graphql(?:\/|$))/, "");
        const strippedKey = strippedPath !== normPath ? `${method} ${strippedPath}` : undefined;
        // Fallback: strip a single non-version APIM/gateway prefix segment (e.g. /wffm/createlead -> /createlead)
        // when the remaining path is specific (not a generic health/CRUD verb) and matches a unique authored endpoint.
        const GENERIC_SINGLE_SEGMENTS = new Set([
          "live", "ready", "health", "status", "ping", "metrics", "version",
          "delete", "search", "find", "get", "list", "create", "update", "save", "check",
          "login", "logout", "auth", "token", "refresh",
        ]);
        const gwStrippedPath = /^\/(?!v\{\}\/)(?!\{\}\/)(?!api\/)(?!health\/)(?!auth\/)[^/]+\/.+/.test(normPath)
          ? normPath.replace(/^\/[^/]+/, "")
          : undefined;
        const gwSegs = gwStrippedPath ? gwStrippedPath.split("/").filter(Boolean) : [];
        const gwIsSpecific =
          gwSegs.some((seg) => seg !== "{}" && seg !== "v{}" && !/^v\d+\{\}$/.test(seg)) &&
          !(gwSegs.length === 1 && GENERIC_SINGLE_SEGMENTS.has(gwSegs[0]!));
        const gwKey = gwStrippedPath && gwIsSpecific ? `${method} ${gwStrippedPath}` : undefined;
        const gwMatches = gwKey ? routeIndex.get(gwKey)?.filter((c) => !c.surfaceId.startsWith("route:")) : undefined;
        const uniqueGwCandidates = gwMatches && gwMatches.length === 1 ? gwMatches : undefined;
        const matchTemplateRoute = (m: string, p: string): { key: string; entries: TargetRouteEntry[] } | undefined => {
          const callSegs = p.split("/").filter(Boolean);
          if (callSegs.length < 2) return undefined;
          for (const [rKey, entries] of routeIndex.entries()) {
            if (!rKey.startsWith(`${m} `)) continue;
            const rPath = rKey.slice(m.length + 1);
            if (!rPath.includes("{}")) continue;
            const rSegs = rPath.split("/").filter(Boolean);
            if (rSegs.length !== callSegs.length) continue;
            let literalMatches = 0;
            let ok = true;
            for (let idx = 0; idx < rSegs.length; idx++) {
              if (rSegs[idx] === "{}") continue;
              if (rSegs[idx] !== callSegs[idx]) {
                ok = false;
                break;
              }
              if (rSegs[idx] !== "v{}") literalMatches++;
            }
            if (ok && literalMatches >= 2) {
              return { key: rKey, entries };
            }
          }
          return undefined;
        };
        const templateMatch =
          hasLiteralSegment && !routeIndex.has(normKey) && !(strippedKey && routeIndex.has(strippedKey)) && !uniqueGwCandidates
            ? matchTemplateRoute(method, normPath)
            : undefined;
        const rawCandidates = hasLiteralSegment
          ? (routeIndex.get(normKey) ?? (strippedKey ? routeIndex.get(strippedKey) : undefined) ?? uniqueGwCandidates ?? templateMatch?.entries)
          : undefined;
        // Prevent bare `/graphql` outbound calls (without `#operation`) from false-matching operation-specific
        // `/graphql#<op>` endpoints on unrelated services, or arbitrarily picking one of many `/graphql` hosts.
        const rawHashIdx = rawPath.indexOf("#");
        const outboundOp = rawHashIdx >= 0 ? rawPath.slice(rawHashIdx + 1).toLowerCase() : undefined;
        const isGraphqlRoute = normPath === "/graphql" || strippedPath === "/graphql";
        const candidates = rawCandidates?.filter((c) => {
          if (!isGraphqlRoute) return true;
          const cHashIdx = c.path.indexOf("#");
          const cOp = cHashIdx >= 0 ? c.path.slice(cHashIdx + 1).toLowerCase() : undefined;
          if (outboundOp) return cOp === outboundOp;
          // Bare `/graphql` call must not match an operation-specific `/graphql#<op>` endpoint
          return !cOp;
        });
        // If bare `/graphql` matches multiple distinct services with no operation or host disambiguation, skip ambiguous pick
        const uniqueGraphqlTargets =
          isGraphqlRoute && !outboundOp && candidates
            ? new Set(candidates.map((c) => c.componentId))
            : undefined;
        if (uniqueGraphqlTargets && uniqueGraphqlTargets.size > 1) continue;
        // If this component itself serves the route (e.g. Next.js app calling its own /api/config),
        // treat it as a self-call rather than misattributing to another component with the same path.
        if (candidates?.some((c) => c.componentId === comp.id)) continue;
        const target = candidates?.[0];

        if (target && candidates) {
          const isClientSpec = d.client_kind === "openapi-client-spec";
          const matchedKey = routeIndex.has(normKey)
            ? normKey
            : (strippedKey && routeIndex.has(strippedKey) ? strippedKey : (templateMatch?.key ?? gwKey ?? normKey));
          if (
            candidates.some(
              (c) =>
                modeledCallKeys.has(`${comp.id}|${c.componentId}|${c.surfaceId}`) ||
                modeledCallKeys.has(`${comp.id}|${c.componentId}|${matchedKey}`) ||
                (isClientSpec && modeledCallTargets.has(`${comp.id}|${c.componentId}`)),
            )
          ) {
            continue;
          }

          const obsKey = isClientSpec ? `${comp.id}|${target.componentId}|client-spec` : `${comp.id}|${target.componentId}|${target.surfaceId}`;
          if (seenObserved.has(obsKey)) continue;
          seenObserved.add(obsKey);

          const canonicalOutbound = `outbound:${target.method}:${target.path}`;
          const matchedTriage = findMatchingTriage([
            s.surface_id,
            s.surface_key,
            ...(s.match_keys ?? []),
            canonicalOutbound,
          ]);
          if (matchedTriage) {
            // If an operational triage rule now matches a live mapped workspace target, emit a warning
            // so newly onboarded downstream systems don't stay silently disconnected behind old triage rules.
            const targetSysId = systemOfComponent.get(target.componentId);
            const targetSys = targetSysId ? model.systems.find((ms) => ms.id === targetSysId) : undefined;
            if (matchedTriage.disposition === "operational" && targetSys?.system.mapped !== false) {
              problems.push({
                severity: "warning",
                code: "stale_triage_matches_mapped_target",
                entity_id: comp.id,
                file: s.file,
                message: `Operational triage rule "${matchedTriage.surface}" on ${comp.id} suppresses outbound call ${target.method} ${target.path}, which now matches mapped target ${target.componentId} (${target.surfaceId}). Replace the triage exemption with a modeled call step in handlers.yaml.`,
              });
            }
            continue;
          }

          // At module-boundary / stub depth, surface unambiguous scanned internal HTTP calls as graph edges
          // (depth: full and contract-only enforce explicit handler call steps and emit no observed edges).
          if (compDepth !== "full" && compDepth !== "contract-only") {
            edges.push({
              from: comp.id,
              from_system: sys.id,
              to: target.componentId,
              to_system: systemOfComponent.get(target.componentId),
              kind: "call",
              via: target.surfaceId,
              label: `${target.method} ${target.path} (scanned)`,
            });
          }

          const usageCount = typeof d.usage_count === "number" ? d.usage_count : undefined;
          const usageSuffix = usageCount && usageCount > 0 ? ` (called in ${usageCount} ${usageCount === 1 ? "file" : "files"})` : "";
          gaps.push({
            kind: "unmodeled_connection",
            entity_id: comp.id,
            detail: `Unmodeled outbound call ${comp.id} -> ${target.componentId}: ${target.method} ${target.path}${usageSuffix} (target ${target.surfaceId}, file ${s.file})`,
          });
          problems.push({
            severity: compDepth === "full" || compDepth === "contract-only" ? "error" : "warning",
            code: "unmodeled_connection",
            entity_id: comp.id,
            file: s.file,
            message: `Unmodeled outbound call from ${comp.id} to ${target.componentId}: ${target.method} ${target.path}${usageSuffix} (target ${target.surfaceId}, surface ${s.surface_id}). Model as a call step in handlers.yaml, or get explicit user approval to add a triage exemption in component.yaml.`,
          });
        } else if (
          sys.system.mapped !== false &&
          d.client_kind !== "openapi-client-spec"
        ) {
          // Case 2: Concrete outbound HTTP call to an external/unmapped API (not yet in routeIndex)
          const modeledRoutes = modeledCallRoutesByComp.get(comp.id);
          const versionTail = (p: string): string | undefined => {
            const m = p.match(/\/v(?:\d+|\{\})(\/.+)$/);
            return m && m[1].split("/").filter(Boolean).length >= 2 ? m[1] : undefined;
          };
          const normVersionTail = versionTail(normPath);
          const hasModeledRoute =
            modeledRoutes?.has(normKey) ||
            (hasLiteralSegment &&
              modeledRoutes !== undefined &&
              Array.from(modeledRoutes).some((r) => {
                if (!r.startsWith(`${method} `)) return false;
                const rPath = r.slice(method.length + 1);
                if (rPath.endsWith(normPath)) return true;
                if (normVersionTail) {
                  const rTail = versionTail(rPath);
                  if (rTail && rTail === normVersionTail) return true;
                }
                return false;
              }));
          if (hasModeledRoute) continue;
          const obsKey = `${comp.id}|external|${normKey}`;
          if (seenObserved.has(obsKey)) continue;
          seenObserved.add(obsKey);

          const canonicalOutbound = `outbound:${method}:${rawPath}`;
          if (isOutboundTriaged([s.surface_id, s.surface_key, ...(s.match_keys ?? []), canonicalOutbound])) continue;

          gaps.push({
            kind: "unmodeled_connection",
            entity_id: comp.id,
            detail: `Unmodeled external/unmapped outbound call ${comp.id}: ${method} ${rawPath} (file ${s.file})`,
          });
          problems.push({
            severity: compDepth === "full" ? "error" : "warning",
            code: "unmodeled_connection",
            entity_id: comp.id,
            file: s.file,
            message: `Unmodeled outbound call from ${comp.id} to external/unmapped target: ${method} ${rawPath} (surface ${s.surface_id}, file ${s.file}). Declare the target in externals/ (or systems/) and model as a call step in handlers/, or get explicit user approval to add a triage exemption in component.yaml.`,
          });
        }
      }

      // Pass 4: Structural Reachability Verification against call-graph.json (LLM wiring verifier)
      const callGraph = resolved.evidence?.call_graph;
      if (callGraph && callGraph.symbols.length > 0 && comp.handlers.handlers.length > 0) {
        let lookup = callGraphLookups.get(callGraph);
        if (!lookup) {
          lookup = buildCallGraphLookup(callGraph);
          callGraphLookups.set(callGraph, lookup);
        }
        const surfaceById = new Map<string, SurfaceRecord>();
        const surfaceByRouteKey = new Map<string, SurfaceRecord>();
        for (const entry of bindings.byComponent.get(comp.id)?.entries ?? []) {
          const s = entry.primary_occurrence;
          if (!surfaceById.has(s.surface_id)) surfaceById.set(s.surface_id, s);
          if (s.kind === "route" && typeof s.details?.path === "string") {
            const rk = `${String(s.details.method ?? "ANY").toUpperCase()} ${normalizeRoutePath(s.details.path)}`;
            if (!surfaceByRouteKey.has(rk)) surfaceByRouteKey.set(rk, s);
          }
        }
        const triggerSurfaceById = new Map<string, SurfaceRecord>();
        for (const iface of comp.contracts.interfaces ?? []) {
          for (const ep of iface.entries) {
            const hit =
              (ep.surface ? surfaceById.get(ep.surface) : undefined) ??
              (ep.method && ep.path
                ? surfaceByRouteKey.get(`${ep.method.toUpperCase()} ${normalizeRoutePath(`${iface.base_path ?? ""}${ep.path}`)}`)
                : undefined);
            if (hit) triggerSurfaceById.set(ep.id, hit);
          }
        }
        for (const sub of comp.contracts.subscriptions ?? []) {
          if (sub.surface && surfaceById.has(sub.surface)) triggerSurfaceById.set(sub.id, surfaceById.get(sub.surface)!);
        }
        for (const job of comp.contracts.jobs ?? []) {
          if (job.surface && surfaceById.has(job.surface)) triggerSurfaceById.set(job.id, surfaceById.get(job.surface)!);
        }
        for (const scr of comp.screens.screens ?? []) {
          const hit = (scr.surface ? surfaceById.get(scr.surface) : undefined) ?? (scr.route ? surfaceById.get(`screen:${scr.route}`) : undefined);
          if (hit) triggerSurfaceById.set(scr.id, hit);
        }

        const scannedCallGraphHttpKeys = new Set<string>();
        const scannedCallGraphPublishChannels = new Set<string>();
        const collectCgEffects = (nodes: readonly { kind: string; target?: string; then?: unknown[]; else?: unknown[]; finally?: unknown[]; lanes?: unknown[][] }[]) => {
          for (const n of nodes) {
            if (n.kind === "http_call" && typeof n.target === "string") {
              const m = n.target.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY)\s+(\S+)$/i);
              if (m) {
                const method = m[1]!.toUpperCase();
                const np = normalizeRoutePath(m[2]!);
                scannedCallGraphHttpKeys.add(`${method} ${np}`);
                scannedCallGraphHttpKeys.add(`ANY ${np}`);
                const stripped = np.replace(/^\/[^/]+(?=\/api\/)/, "");
                if (stripped !== np) {
                  scannedCallGraphHttpKeys.add(`${method} ${stripped}`);
                  scannedCallGraphHttpKeys.add(`ANY ${stripped}`);
                }
              }
            } else if (n.kind === "publish" && typeof n.target === "string") {
              const raw = n.target.replace(/^topic:/, "").trim().toLowerCase();
              if (raw) {
                scannedCallGraphPublishChannels.add(raw);
                scannedCallGraphPublishChannels.add(raw.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""));
              }
            }
            if (Array.isArray(n.then)) collectCgEffects(n.then as typeof nodes);
            if (Array.isArray(n.else)) collectCgEffects(n.else as typeof nodes);
            if (Array.isArray(n.finally)) collectCgEffects(n.finally as typeof nodes);
            if (Array.isArray(n.lanes)) {
              for (const lane of n.lanes) if (Array.isArray(lane)) collectCgEffects(lane as typeof nodes);
            }
          }
        };
        for (const nodes of Object.values(callGraph.logic_by_symbol ?? {})) {
          if (Array.isArray(nodes)) collectCgEffects(nodes as Parameters<typeof collectCgEffects>[0]);
        }

        for (const h of comp.handlers.handlers) {
          if (h.id.endsWith("/primary-flow")) continue;
          const trigSurface = triggerSurfaceById.get(h.on);
          if (!trigSurface) continue;
          const trigSym = findTriggerSymbol(callGraph, trigSurface.file, trigSurface.lines, trigSurface.symbol, lookup);
          if (!trigSym) continue;

          const reach = computeTriggerReachability(callGraph, trigSym.id, 8, lookup);
          const visitedOwners = new Set<string>();
          const checkOwnerSteps = (ownerId: string) => {
            if (visitedOwners.has(ownerId)) return;
            visitedOwners.add(ownerId);
            for (const stepNode of stepGraph.byOwner.get(ownerId) ?? []) {
              const step = stepNode.raw;
              for (const eff of stepNode.effects) {
                if (eff.kind === "run") {
                  checkOwnerSteps(eff.procedure_id);
                }
              }
              if (step.call && !reach.hasDynamicHttpCall && reach.reachableHttpKeys.size > 0 && scannedCallGraphHttpKeys.size > 0) {
                const targetEnt = byId.get(step.call);
                if (targetEnt?.kind === "endpoint") {
                  const ep = targetEnt.data as { method?: string; path?: string };
                  if (ep.method && ep.path) {
                    const normPath = normalizeRoutePath(ep.path);
                    // Pure catch-all proxy routes like `/{path}` (`/:param`) have no static path literal to match in call-graph.json
                    if (/^\/(?::[^/]+|\{[^}]+\})$/.test(normPath)) continue;
                    const norm = `${ep.method.toUpperCase()} ${normPath}`;
                    const anyNorm = `ANY ${normPath}`;
                    const inCallGraph = scannedCallGraphHttpKeys.has(norm) || scannedCallGraphHttpKeys.has(anyNorm);
                    if (inCallGraph && !reach.reachableHttpKeys.has(norm) && !reach.reachableHttpKeys.has(anyNorm)) {
                      problems.push({
                        severity: "warning",
                        code: "unreachable_step_effect",
                        entity_id: `${h.id}#${step.id}`,
                        file: h.source_file,
                        message: `Handler '${h.id}' models call '${step.call}' (${ep.method.toUpperCase()} ${ep.path}), which is not reachable from trigger symbol '${trigSym.id}' in call-graph.json. Verify this call belongs in '${h.id}'.`,
                      });
                    }
                  }
                }
              }
              if (step.publish && scannedCallGraphPublishChannels.size > 0) {
                const msgEnt = byId.get(step.publish);
                const msgData = msgEnt?.data as { surface?: string } | undefined;
                const ch = (msgData?.surface?.replace(/^topic:/, "") ?? step.publish.split("/").pop() ?? "").toLowerCase();
                if (ch && scannedCallGraphPublishChannels.has(ch) && !reach.reachablePublishChannels.has(ch)) {
                  problems.push({
                    severity: "warning",
                    code: "unreachable_step_effect",
                    entity_id: `${h.id}#${step.id}`,
                    file: h.source_file,
                    message: `Handler '${h.id}' models publish '${step.publish}', which is not reachable from trigger symbol '${trigSym.id}' in call-graph.json. Verify this publish belongs in '${h.id}'.`,
                  });
                }
              }
            }
          };
          checkOwnerSteps(h.id);
        }
      }
    }
  }

  // Pass 3b: Corroborated Runtime-Configured & GitOps Cross-Service Edge Resolution
  // Resolves service-level `observed` edges when a component has runtime outbound HTTP call
  // evidence AND a same-repo or GitOps config URL unambiguously targets another workspace service.
  {
    const CONFIG_EDGE_EXTRACTORS = new Set([
      "k8s-config-url",
      "k8s-env-url",
      "helm-release-url",
      "config-service-url",
      "appsettings-http-client",
      "dotnet-appsettings-http-client",
      "spring-config-http-client",
    ]);
    const GENERIC_PATH_DIRS = new Set([
      "azure", "aws", "gcp", "k8s", "kubernetes", "helm", "helm-releases", "helm-envs", "helm-base",
      "releases", "overlays", "base", "environments", "envs", "charts", "templates", "config", "configs",
      "deployments", "services", "apps", "manifests", "clusters", "namespaces", "shared", "common",
      "weu-prod", "weu-production", "weu-dev", "weu-development", "weu-qa", "weu-staging", "weu-stage",
      "prod", "production", "staging", "stage", "dev", "development", "qa", "test", "local", "ecp",
    ]);
    const GENERIC_HOST_PREFIXES = new Set([
      "www", "api", "gateway", "gw", "gpe", "dev", "staging", "stage", "qa", "test", "prod",
      "internal", "external", "federated-graph", "cce", "apim", "ingress", "proxy", "edge",
      "portal", "app", "web", "cdn", "static", "auth", "login", "id", "sso",
    ]);

    type CompRef = { readonly comp: LoadedComponent; readonly sys: LoadedSystem };
    const exactSlugMap = new Map<string, CompRef[]>();
    const suffixSlugMap = new Map<string, CompRef[]>();
    const addKey = (map: Map<string, CompRef[]>, key: string, ref: CompRef): void => {
      const norm = key.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
      if (norm.length < 3 || GENERIC_PATH_DIRS.has(norm) || GENERIC_HOST_PREFIXES.has(norm)) return;
      const list = map.get(norm) ?? [];
      if (!list.some((x) => x.comp.id === ref.comp.id)) list.push(ref);
      map.set(norm, list);
    };

    const compsWithRuntimeOutbound = new Set<string>();
    for (const e of edges) {
      if (e.kind === "call") compsWithRuntimeOutbound.add(e.from);
    }

    for (const sys of model.systems) {
      for (const comp of sys.components) {
        if (comp.component.kind === "module") continue;
        const ref: CompRef = { comp, sys };
        addKey(exactSlugMap, comp.slug, ref);
        if (comp.component.home) addKey(exactSlugMap, comp.component.home, ref);

        // Suffix aliases: e.g. `cce-car-spec-adapter` -> `car-spec-adapter`
        const dashIdx = comp.slug.indexOf("-");
        if (dashIdx > 0 && dashIdx <= 6) {
          const stripped = comp.slug.slice(dashIdx + 1);
          if (stripped.length >= 4) addKey(suffixSlugMap, stripped, ref);
        }

        const resolved = bindings.byComponent.get(comp.id)?.evidence;
        const hasRuntimeCall = (resolved?.surfaces ?? []).some(
          (s) =>
            s.kind === "outbound_call" &&
            s.denominator === "source_heuristic" &&
            !isDeclarationOnlyOutbound(s),
        );
        if (hasRuntimeCall) compsWithRuntimeOutbound.add(comp.id);

        // Monorepo package roots (e.g. `dgs/environmental` -> `environmental-dgs` and `environmental`)
        const pkgRoots = resolved?.evidence?.repository?.package_roots ?? [];
        for (const pr of pkgRoots) {
          const p = pr.path.replace(/\\/g, "/").replace(/^\.\//, "");
          if (!p || p === ".") continue;
          const segs = p.split("/").filter(Boolean);
          const leaf = segs[segs.length - 1]!;
          if (segs.length === 2 && segs[0]!.length <= 6 && leaf.length >= 3) {
            addKey(suffixSlugMap, `${leaf}-${segs[0]!}`, ref);
            addKey(suffixSlugMap, `${segs[0]!}-${leaf}`, ref);
          }
          if (leaf.length >= 4) addKey(suffixSlugMap, leaf, ref);
        }
      }
    }

    const ENV_SUFFIX_RX = /-(?:prod|production|qa|test|tst|dev|development|staging|stage|stg|uat|sit|preprod|sandbox|weu|neu|eus|wus|eu|us|emea|apac|cn)$/i;
    const CLOUD_PREFIX_RX = /^(?:func|fn|logic|app|api|svc|service|web|ui|gw|emea|weu|neu)-/i;
    const expandNormalizedCandidates = (raw: string): string[] => {
      const base = raw.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
      if (base.length < 3) return [];
      const out = new Set<string>([base]);
      let strippedEnv = base;
      while (ENV_SUFFIX_RX.test(strippedEnv)) {
        const next = strippedEnv.replace(ENV_SUFFIX_RX, "");
        if (next.length < 3 || next === strippedEnv) break;
        strippedEnv = next;
        out.add(strippedEnv);
      }
      for (const cand of [...out]) {
        const m = cand.match(CLOUD_PREFIX_RX);
        if (m) {
          const prefix = m[0].slice(0, -1);
          const rest = cand.slice(m[0].length);
          if (rest.length >= 3) {
            // Only add bare prefix-stripped remainder if it is multi-segment (avoids generic single-word collisions like `management`)
            if (rest.includes("-")) out.add(rest);
            // Role-swapped form: e.g. `logic-management` -> `management-logic`, `func-health-check` -> `health-check-function`
            if (prefix === "logic" || prefix === "api" || prefix === "web" || prefix === "ui" || prefix === "app") {
              out.add(`${rest}-${prefix}`);
            } else if (prefix === "func" || prefix === "fn") {
              out.add(`${rest}-function`);
            }
          }
        }
      }
      return [...out];
    };

    const resolveCompRef = (rawSlug: string | undefined, preferSystemId?: string): CompRef | undefined => {
      if (!rawSlug) return undefined;
      const pick = (list: CompRef[] | undefined): CompRef | undefined => {
        if (!list || list.length === 0) return undefined;
        if (list.length === 1) return list[0];
        if (preferSystemId) {
          const inSys = list.filter((x) => x.sys.id === preferSystemId);
          if (inSys.length === 1) return inSys[0];
        }
        return undefined;
      };
      for (const norm of expandNormalizedCandidates(rawSlug)) {
        if (norm.length < 3 || GENERIC_PATH_DIRS.has(norm) || GENERIC_HOST_PREFIXES.has(norm)) continue;
        const hit = pick(exactSlugMap.get(norm)) ?? pick(suffixSlugMap.get(norm));
        if (hit) return hit;
      }
      return undefined;
    };

    // Index declared externals by slug, name slug, and well-known cloud/SaaS host families
    const externalSlugMap = new Map<string, string>();
    for (const ext of model.externals) {
      const slug = ext.id.replace(/^external:/, "").toLowerCase();
      externalSlugMap.set(slug, ext.id);
      const nameSlug = ext.external.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      if (nameSlug.length >= 3 && !externalSlugMap.has(nameSlug)) {
        externalSlugMap.set(nameSlug, ext.id);
      }
    }
    const CLOUD_HOST_FAMILIES: ReadonlyArray<{ readonly rx: RegExp; readonly hints: readonly string[] }> = [
      { rx: /\.(?:documents\.azure\.com|(?:mongo|mongocluster|cassandra|gremlin|table)\.cosmos\.azure\.com)$/i, hints: ["azure-cosmos-db", "azure-cosmos", "cosmos-db", "cosmosdb"] },
      { rx: /\.mongodb\.net$/i, hints: ["mongodb-atlas", "mongo-atlas", "atlas", "mongodb"] },
      { rx: /\.vault\.azure\.net$/i, hints: ["azure-key-vault", "azure-keyvault", "key-vault", "keyvault"] },
      { rx: /\.(?:blob|table|queue|file|dfs)\.core\.windows\.net$/i, hints: ["azure-storage", "azure-blob-storage", "azure-table-storage"] },
      { rx: /\.servicebus\.windows\.net$/i, hints: ["azure-service-bus", "azure-servicebus", "service-bus"] },
      { rx: /\.azure-api\.net$/i, hints: ["azure-api-management", "azure-apim", "apim"] },
      { rx: /\.openai\.azure\.com$/i, hints: ["azure-openai"] },
      { rx: /\.cognitiveservices\.azure\.com$/i, hints: ["azure-language", "azure-translator", "azure-cognitive-services"] },
      { rx: /(?:^|\.)dev\.azure\.com$|\.visualstudio\.com$/i, hints: ["azure-devops", "ado"] },
      { rx: /(?:^|\.)github\.com$/i, hints: ["github", "github-api"] },
      { rx: /\.grafana\.net$/i, hints: ["grafana", "grafana-cloud"] },
    ];
    const resolveExternalId = (host: string, targetService?: unknown): string | undefined => {
      const cleanHost = host.split(":")[0]!.toLowerCase();
      if (cleanHost) {
        for (const fam of CLOUD_HOST_FAMILIES) {
          if (!fam.rx.test(cleanHost)) continue;
          for (const hint of fam.hints) {
            const hit = externalSlugMap.get(hint);
            if (hit) return hit;
          }
          // Prefix/substring fallback across declared externals for the same family
          for (const [slug, id] of externalSlugMap.entries()) {
            if (fam.hints.some((h) => slug.includes(h))) return id;
          }
        }
        const hostLabels = cleanHost.split(".").slice(0, -1); // exclude TLD
        for (const label of hostLabels) {
          for (const cand of expandNormalizedCandidates(label)) {
            if (GENERIC_HOST_PREFIXES.has(cand)) continue;
            const hit = externalSlugMap.get(cand);
            if (hit) return hit;
          }
          // Compact alphanumeric fallback (e.g. "bnpparibas-pf" -> "bnpparibas" matches "bnp-paribas-personal-finance")
          // Require an unambiguous single external match so org-wide domains (e.g. "volvocars") never collide.
          const compactParts = label.split("-").filter((p) => p.length >= 6 && !GENERIC_HOST_PREFIXES.has(p));
          for (const part of compactParts) {
            const compact = part.replace(/[^a-z0-9]/g, "");
            if (compact.length < 6 || compact === "volvocars" || compact === "volvo") continue;
            const matches: string[] = [];
            for (const [slug, id] of externalSlugMap.entries()) {
              const compactSlug = slug.replace(/[^a-z0-9]/g, "");
              if (compactSlug === compact || compactSlug.startsWith(compact)) matches.push(id);
            }
            if (matches.length === 1) return matches[0];
          }
          // Short unambiguous host-label prefix match (e.g. "cdb-prod" -> "cdb" matches single external "cdb-consumer-hub-soap")
          const firstTok = expandNormalizedCandidates(label)[0];
          if (firstTok && firstTok.length >= 3 && !GENERIC_HOST_PREFIXES.has(firstTok) && firstTok !== "volvocars" && firstTok !== "volvo") {
            const prefixMatches: string[] = [];
            for (const [slug, id] of externalSlugMap.entries()) {
              if (slug === firstTok || slug.startsWith(`${firstTok}-`)) prefixMatches.push(id);
            }
            if (prefixMatches.length === 1) return prefixMatches[0];
          }
        }
      }
      if (typeof targetService === "string") {
        for (const cand of expandNormalizedCandidates(targetService)) {
          if (GENERIC_HOST_PREFIXES.has(cand)) continue;
          const hit = externalSlugMap.get(cand);
          if (hit) return hit;
        }
      }
      return undefined;
    };

    const inferSourceFromFilePath = (relFile: string): string | undefined => {
      const parts = relFile.replace(/\\/g, "/").split("/");
      for (let i = parts.length - 2; i >= 0; i--) {
        const seg = parts[i]!.toLowerCase();
        if (GENERIC_PATH_DIRS.has(seg) || /^(?:weu|neu|eus|wus|ap|cn)-[a-z0-9-]+$/.test(seg)) continue;
        if (seg.length >= 3) return seg;
      }
      return undefined;
    };

    const extractTargetCandidates = (
      d: Record<string, unknown>,
      callerSlug?: string,
      isApimHost?: boolean,
    ): string[] => {
      const out: string[] = [];
      const seen = new Set<string>();
      const push = (v: unknown) => {
        if (typeof v !== "string") return;
        const norm = v.trim().toLowerCase();
        if (norm.length >= 3 && !seen.has(norm)) {
          seen.add(norm);
          out.push(norm);
        }
      };
      const callerPrefix =
        callerSlug && callerSlug.includes("-") && callerSlug.indexOf("-") <= 6
          ? callerSlug.slice(0, callerSlug.indexOf("-"))
          : undefined;
      const host = typeof d.host === "string" ? d.host.split(":")[0]!.toLowerCase() : "";
      const hostLabels = host ? host.split(".") : [];
      const isBareOrSvc = hostLabels.length === 1 || host.endsWith(".svc.cluster.local") || host.endsWith(".svc");
      if (isBareOrSvc && hostLabels[0]) push(hostLabels[0]);
      if (!isApimHost) push(d.target_service);
      if (typeof d.path === "string") {
        const segs = d.path.split("/").filter(Boolean);
        for (const seg of segs) {
          if (/^(?:api|v\d+|graphql|rest|public|private|internal|health|metrics|service|services)$/i.test(seg)) continue;
          push(seg);
          if (callerPrefix) {
            push(`${callerPrefix}-${seg}`);
            push(`${callerPrefix}-${seg}-api`);
          }
          push(`${seg}-api`);
          break;
        }
      }
      if (typeof d.config_key === "string") {
        const keyParts = d.config_key
          .toLowerCase()
          .split(/[.:/]+/)
          .filter(Boolean)
          .filter(
            (p) =>
              !/^(?:endpoint|apiendpoint|baseurl|base_url|baseuri|url|uri|host|hostname|connection|options|settings|config|credentials|auth|api|client|service)$/i.test(
                p,
              ),
          );
        for (const rawPart of keyParts) {
          const stem = rawPart
            .replace(/(?:apicredentials|credentials|client|options|settings|config|baseurl|base_url|endpoint|url|uri)$/i, "")
            .replace(/[_-]+$/g, "");
          if (stem.length < 3 || GENERIC_HOST_PREFIXES.has(stem)) continue;
          push(stem);
          if (callerPrefix && !stem.startsWith(`${callerPrefix}-`)) {
            push(`${callerPrefix}-${stem}`);
            if (!stem.endsWith("api") && !stem.endsWith("-api")) {
              push(`${callerPrefix}-${stem}-api`);
            }
          }
          if (!stem.endsWith("api") && !stem.endsWith("-api")) push(`${stem}-api`);
        }
      }
      if (!isBareOrSvc && !isApimHost && hostLabels[0] && !GENERIC_HOST_PREFIXES.has(hostLabels[0])) {
        push(hostLabels[0]);
      }
      return out;
    };

    const NON_SERVICE_CFG_KEY_RX =
      /(?:keyvault|vault|telemetry|appinsights|applicationinsights|logging|serilog|azuread|identity|oidc|oauth|swagger|cors|blob|table|cosmos|storage|redis|mongo|sql|database|connectionstring)/i;
    const SERVICE_CLIENT_CFG_KEY_RX =
      /(?:client|api|service|endpoint|baseurl|base_url|baseuri|url|uri|host|gateway|graphql|proxy|cdb|dms|vista|sap|salesforce)/i;

    const seenConfigEdges = new Set<string>();
    for (const sys of model.systems) {
      for (const comp of sys.components) {
        const resolved = bindings.byComponent.get(comp.id)?.evidence;
        const configOutbounds = (resolved?.surfaces ?? []).filter(
          (s) => s.kind === "outbound_call" && CONFIG_EDGE_EXTRACTORS.has(s.extractor),
        );
        if (configOutbounds.length === 0) continue;

        const isModule = comp.component.kind === "module";
        for (const s of configOutbounds) {
          const d = (s.details ?? {}) as Record<string, unknown>;
          let callerRef: CompRef | undefined;
          if (!isModule) {
            callerRef = { comp, sys };
          } else {
            const srcSlug =
              (typeof d.source_service === "string" && d.source_service) ||
              inferSourceFromFilePath(s.file);
            callerRef = resolveCompRef(srcSlug, sys.id);
          }
          if (!callerRef) continue;
          const callerDepth = callerRef.comp.component.depth ?? "full";
          const isSameRepoModuleBoundary = !isModule && callerDepth !== "full" && callerDepth !== "contract-only";
          const isExplicitClientConfig =
            !isModule &&
            (s.extractor === "spring-config-http-client" ||
              s.extractor === "dotnet-appsettings-http-client" ||
              s.extractor === "appsettings-http-client");
          const cfgKeyStr = typeof d.config_key === "string" ? d.config_key : "";
          const isServiceClientConfigUrl =
            !isModule &&
            s.extractor === "config-service-url" &&
            cfgKeyStr.length > 0 &&
            SERVICE_CLIENT_CFG_KEY_RX.test(cfgKeyStr) &&
            !NON_SERVICE_CFG_KEY_RX.test(cfgKeyStr);
          const wasOriginallyEligible =
            isSameRepoModuleBoundary || isExplicitClientConfig || compsWithRuntimeOutbound.has(callerRef.comp.id);
          if (!wasOriginallyEligible && !isServiceClientConfigUrl) continue;

          const rawConfigHost = typeof d.host === "string" ? d.host.split(":")[0]!.toLowerCase() : "";
          const isApimHost = /\.azure-api\.net$/i.test(rawConfigHost);
          const isCloudInfraHost =
            rawConfigHost.length > 0 && !isApimHost && CLOUD_HOST_FAMILIES.some((f) => f.rx.test(rawConfigHost));

          let targetRef: CompRef | undefined;
          if (!isCloudInfraHost) {
            for (const cand of extractTargetCandidates(d, callerRef.comp.slug, isApimHost)) {
              const hit = resolveCompRef(cand, callerRef.sys.id);
              if (hit && hit.comp.id !== callerRef.comp.id) {
                targetRef = hit;
                break;
              }
            }
          }
          const matchedExternalId = !targetRef
            ? resolveExternalId(rawConfigHost, d.target_service)
            : undefined;
          const resolvedTargetId = targetRef?.comp.id ?? matchedExternalId;
          const resolvedTargetSys = targetRef?.sys.id;
          const resolvedTargetSlug = targetRef?.comp.slug ?? matchedExternalId?.replace(/^external:/, "");
          if (!resolvedTargetId || !resolvedTargetSlug) {
            const rawHost = typeof d.host === "string" ? d.host.split(":")[0]!.toLowerCase() : "";
            if (wasOriginallyEligible && !isModule && rawHost && callerRef.sys.system.mapped !== false) {
              const hostKey = `${callerRef.comp.id}|unmatched-host|${rawHost}`;
              const callerTriage = callerRef.comp.component.triage ?? [];
              const hostTriaged = callerTriage.some(
                (r) =>
                  r.disposition !== "deferred" &&
                  (matchesTriageSurfacePattern(s.surface_id, r.surface) ||
                    (Boolean(s.surface_key) && matchesTriageSurfacePattern(s.surface_key!, r.surface)) ||
                    matchesTriageSurfacePattern(`host:${rawHost}`, r.surface)),
              );
              if (!seenConfigEdges.has(hostKey) && !hostTriaged) {
                seenConfigEdges.add(hostKey);
                gaps.push({
                  kind: "unmodeled_connection",
                  entity_id: callerRef.comp.id,
                  detail: `Unmatched configured host '${rawHost}' on ${callerRef.comp.id} (${String(d.config_key ?? s.surface_id)}, file ${s.file})`,
                });
              }
            }
            continue;
          }

          const pairKey = `${callerRef.comp.id}|${resolvedTargetId}`;
          if (modeledCallTargets.has(pairKey) || seenConfigEdges.has(pairKey)) continue;

          const callerTriage = callerRef.comp.component.triage ?? [];
          const isTriaged = callerTriage.some(
            (r) =>
              r.disposition !== "deferred" &&
              (matchesTriageSurfacePattern(s.surface_id, r.surface) ||
                (Boolean(s.surface_key) && matchesTriageSurfacePattern(s.surface_key!, r.surface)) ||
                matchesTriageSurfacePattern(`observed:${resolvedTargetSlug}`, r.surface)),
          );
          if (isTriaged) continue;

          seenConfigEdges.add(pairKey);
          const cfgKey = String(d.config_key ?? s.symbol ?? "config");
          const srcRepo = comp.component.home ?? comp.slug;
          edges.push({
            from: callerRef.comp.id,
            from_system: callerRef.sys.id,
            to: resolvedTargetId,
            ...(resolvedTargetSys ? { to_system: resolvedTargetSys } : {}),
            kind: "observed",
            via: s.surface_id,
            label: `${cfgKey} (${srcRepo}:${s.file})`,
          });
        }
      }
    }

    // Pass 3c: Shared Cloud Data Store Linking (CosmosDB & Azure Storage accounts)
    // Connects services sharing the same normalized CosmosDB or Azure Storage account
    // (either via an existing owned store or reader-API -> ingestion-function data-flow edge),
    // and links cloud-store users to declared Azure Cosmos DB / Azure Storage externals.
    const normalizeCloudStoreHost = (host: string): { kind: "cosmos" | "storage" | "atlas"; account: string } | undefined => {
      const h = host.split(":")[0]!.toLowerCase();
      let kind: "cosmos" | "storage" | "atlas" | undefined;
      let prefix = "";
      if (h.endsWith(".documents.azure.com")) {
        kind = "cosmos";
        prefix = h.slice(0, -".documents.azure.com".length);
      } else if (/\.(?:mongo|mongocluster|cassandra|gremlin|table)\.cosmos\.azure\.com$/i.test(h)) {
        kind = "cosmos";
        prefix = h.replace(/\.(?:mongo|mongocluster|cassandra|gremlin|table)\.cosmos\.azure\.com$/i, "");
      } else if (/\.(?:blob|table|queue|dfs)\.core\.windows\.net$/i.test(h)) {
        kind = "storage";
        prefix = h.replace(/\.(?:blob|table|queue|dfs)\.core\.windows\.net$/i, "");
      } else if (h.endsWith(".mongodb.net")) {
        kind = "atlas";
        prefix = h.slice(0, -".mongodb.net".length).replace(/\.[a-z0-9]{4,8}$/, "");
      }
      if (!kind || prefix.length < 3) return undefined;
      const norm = prefix
        .replace(/-(?:prod|production|qa|test|tst|dev|development|staging|stage|stg|uat|sit|preprod|sandbox)\b/g, "")
        .replace(/\b(?:prod|production|qa|test|tst|dev|development|staging|stage|stg|uat|sit|preprod|sandbox)-/g, "")
        .replace(/(?:qa|dev|test|prod)(?=(?:storage|cosmosdb|cosmos)$)/g, "")
        .replace(/-+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (norm.length < 3) return undefined;
      return { kind, account: norm };
    };

    const WRITER_SLUG_RX = /(?:function|worker|ingestor|sync|processor|consumer|loader|importer|updater)$/i;
    const sharedStoreClusters = new Map<string, { kind: "cosmos" | "storage" | "atlas"; account: string; members: Map<string, CompRef> }>();
    const cosmosExternalId = resolveExternalId("x.documents.azure.com");
    const storageExternalId = resolveExternalId("x.blob.core.windows.net");
    const atlasExternalId = resolveExternalId("x.mongodb.net");

    for (const sys of model.systems) {
      if (sys.system.mapped === false) continue;
      for (const comp of sys.components) {
        if (comp.component.kind === "module") continue;
        const resolved = bindings.byComponent.get(comp.id)?.evidence;
        if (!resolved) continue;
        const compStoreHosts = new Map<string, { kind: "cosmos" | "storage" | "atlas"; account: string; container?: string; file: string; surfaceId: string }>();
        // First collect container-qualified CosmosDB surfaces from dotnet-appsettings-store
        for (const s of resolved.surfaces) {
          if (s.kind !== "table") continue;
          const d = (s.details ?? {}) as Record<string, unknown>;
          const rawHost = typeof d.account_host === "string" ? d.account_host : undefined;
          if (!rawHost) continue;
          const norm = normalizeCloudStoreHost(rawHost);
          if (!norm) continue;
          const container =
            typeof d.container === "string" && d.container.trim()
              ? d.container.trim().toLowerCase()
              : typeof d.database === "string" && d.database.trim()
                ? d.database.trim().toLowerCase()
                : undefined;
          const clusterKey = container ? `${norm.kind}:${norm.account}/${container}` : `${norm.kind}:${norm.account}`;
          if (!compStoreHosts.has(clusterKey)) {
            compStoreHosts.set(clusterKey, { ...norm, ...(container ? { container } : {}), file: s.file, surfaceId: s.surface_id });
          }
        }
        // Fallback to config-service-url host when no container-qualified table surface was found for that account
        const accountsWithContainer = new Set([...compStoreHosts.values()].map((v) => `${v.kind}:${v.account}`));
        for (const s of resolved.surfaces) {
          if (s.kind !== "outbound_call") continue;
          const d = (s.details ?? {}) as Record<string, unknown>;
          const rawHost = typeof d.host === "string" ? d.host : undefined;
          if (!rawHost) continue;
          const norm = normalizeCloudStoreHost(rawHost);
          if (!norm) continue;
          const baseKey = `${norm.kind}:${norm.account}`;
          if (accountsWithContainer.has(baseKey) || compStoreHosts.has(baseKey)) continue;
          compStoreHosts.set(baseKey, { ...norm, file: s.file, surfaceId: s.surface_id });
        }
        for (const [clusterKey, info] of compStoreHosts) {
          let cluster = sharedStoreClusters.get(clusterKey);
          if (!cluster) {
            cluster = { kind: info.kind, account: info.account, members: new Map() };
            sharedStoreClusters.set(clusterKey, cluster);
          }
          cluster.members.set(comp.id, { comp, sys });

          const extId =
            info.kind === "cosmos"
              ? cosmosExternalId
              : info.kind === "atlas"
                ? atlasExternalId
                : storageExternalId;
          if (extId) {
            const extSlug = extId.replace(/^[a-z]+:/, "");
            const isTriaged = (comp.component.triage ?? []).some(
              (r) =>
                r.disposition !== "deferred" &&
                matchesTriageSurfacePattern(`observed:${extSlug}`, r.surface),
            );
            const extPairKey = `${comp.id}|${extId}`;
            if (!isTriaged && !modeledCallTargets.has(extPairKey) && !seenConfigEdges.has(extPairKey)) {
              seenConfigEdges.add(extPairKey);
              edges.push({
                from: comp.id,
                from_system: sys.id,
                to: extId,
                kind: "observed",
                via: info.surfaceId,
                label: `${info.kind === "cosmos" ? "CosmosDB" : info.kind === "atlas" ? "MongoDB Atlas" : "Azure Storage"}: ${info.account}`,
              });
            }
          }
        }
      }
    }

    for (const [clusterKey, cluster] of sharedStoreClusters) {
      if (cluster.members.size < 2) continue;
      const members = [...cluster.members.values()];
      // Skip oversized shared org-wide storage accounts (>12 unrelated components) to avoid hairball hubs
      if (members.length > 12) continue;

      const labelKind =
        cluster.kind === "cosmos"
          ? "shared CosmosDB"
          : cluster.kind === "atlas"
            ? "shared MongoDB Atlas"
            : "shared Azure Storage";
      // 1. Prefer linking to an existing database store owned by a member (writer first)
      const ordered = [...members].sort((a, b) => Number(WRITER_SLUG_RX.test(b.comp.slug)) - Number(WRITER_SLUG_RX.test(a.comp.slug)));
      let ownerStore: { storeId: string; sysId: string; ownerCompId: string } | undefined;
      for (const m of ordered) {
        const st = m.sys.stores.find((s) => s.owner === m.comp.id && s.form === "database");
        if (st) {
          ownerStore = { storeId: st.id, sysId: m.sys.id, ownerCompId: m.comp.id };
          break;
        }
      }
      if (ownerStore) {
        const ownerStoreSlug = ownerStore.storeId.replace(/^[a-z]+:/, "");
        for (const m of members) {
          if (m.comp.id === ownerStore.ownerCompId) continue;
          const isTriaged = (m.comp.component.triage ?? []).some(
            (r) =>
              r.disposition !== "deferred" &&
              matchesTriageSurfacePattern(`observed:${ownerStoreSlug}`, r.surface),
          );
          const pairKey = `${m.comp.id}|${ownerStore.storeId}`;
          if (isTriaged || modeledCallTargets.has(pairKey) || seenConfigEdges.has(pairKey)) continue;
          seenConfigEdges.add(pairKey);
          edges.push({
            from: m.comp.id,
            from_system: m.sys.id,
            to: ownerStore.storeId,
            to_system: ownerStore.sysId,
            kind: "observed",
            via: `shared-store:${clusterKey}`,
            label: `${labelKind}: ${cluster.account}`,
          });
        }
        continue;
      }

      // 2. Otherwise link reader/API services to writer/ingestion functions sharing this account
      const writers = members.filter((m) => WRITER_SLUG_RX.test(m.comp.slug));
      const readers = members.filter((m) => !WRITER_SLUG_RX.test(m.comp.slug));
      if (writers.length > 0 && readers.length > 0) {
        for (const r of readers) {
          for (const w of writers) {
            if (r.comp.id === w.comp.id) continue;
            const wSlug = w.comp.id.replace(/^[a-z]+:/, "");
            const isTriaged = (r.comp.component.triage ?? []).some(
              (tr) =>
                tr.disposition !== "deferred" &&
                matchesTriageSurfacePattern(`observed:${wSlug}`, tr.surface),
            );
            const pairKey = `${r.comp.id}|${w.comp.id}`;
            if (isTriaged || modeledCallTargets.has(pairKey) || seenConfigEdges.has(pairKey)) continue;
            seenConfigEdges.add(pairKey);
            edges.push({
              from: r.comp.id,
              from_system: r.sys.id,
              to: w.comp.id,
              to_system: w.sys.id,
              kind: "observed",
              via: `shared-store:${clusterKey}`,
              label: `${labelKind}: ${cluster.account}`,
            });
          }
        }
      }
    }

    // Pass 3d: Scanned topic/subscription channel wiring.
    // Connects scanned `topic` (publish) and `subscription` (consume) surfaces to matching modeled
    // `topic:<slug>` entities and to each other when two components share the same normalized channel name.
    const normChannel = (raw: string): string =>
      raw
        .toLowerCase()
        .replace(/^%|%$/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    const modeledTopicBySlug = new Map<string, { readonly id: string; readonly sysId: string }>();
    for (const sys of model.systems) {
      for (const topic of sys.topics) {
        const tSlug = topic.id.replace(/^topic:/, "");
        modeledTopicBySlug.set(normChannel(tSlug), { id: topic.id, sysId: sys.id });
        if (topic.name) modeledTopicBySlug.set(normChannel(topic.name), { id: topic.id, sysId: sys.id });
      }
    }
    const existingTopicEdges = new Set<string>();
    for (const e of edges) {
      if (e.kind === "publish" || e.kind === "consume") {
        existingTopicEdges.add(`${e.kind}|${e.from}|${e.to}`);
      }
    }
    const scannedPubsByChan = new Map<string, Map<string, { readonly comp: LoadedComponent; readonly sys: LoadedSystem }>>();
    const scannedSubsByChan = new Map<string, Map<string, { readonly comp: LoadedComponent; readonly sys: LoadedSystem }>>();
    for (const sys of model.systems) {
      for (const comp of sys.components) {
        const resolved = bindings.byComponent.get(comp.id)?.evidence;
        if (!resolved) continue;
        // Pre-collect channels this component explicitly subscribes to so ambiguous
        // appsettings-derived topic surfaces cannot invert a consumer into a publisher.
        const subscribedChans = new Set<string>();
        for (const s of resolved.surfaces) {
          if (s.kind !== "subscription") continue;
          const d = (s.details ?? {}) as Record<string, unknown>;
          const rawCh =
            (typeof d.topic === "string" && d.topic) ||
            (typeof d.queue === "string" && d.queue) ||
            (typeof d.channel === "string" && d.channel) ||
            s.surface_id.replace(/^subscription:/, "");
          const ch = normChannel(rawCh);
          if (ch.length >= 4) subscribedChans.add(ch);
        }
        for (const s of resolved.surfaces) {
          if (s.kind !== "topic" && s.kind !== "subscription") continue;
          const d = (s.details ?? {}) as Record<string, unknown>;
          const rawCh =
            (typeof d.topic === "string" && d.topic) ||
            (typeof d.queue === "string" && d.queue) ||
            (typeof d.channel === "string" && d.channel) ||
            s.surface_id.replace(/^(?:topic|subscription):/, "");
          const ch = normChannel(rawCh);
          if (ch.length < 4) continue;
          if (
            s.kind === "topic" &&
            subscribedChans.has(ch) &&
            s.extractor.startsWith("dotnet-appsettings-")
          ) {
            continue;
          }
          const modeledTopic = modeledTopicBySlug.get(ch);
          if (modeledTopic) {
            if (s.kind === "topic") {
              const k = `publish|${comp.id}|${modeledTopic.id}`;
              if (!existingTopicEdges.has(k)) {
                existingTopicEdges.add(k);
                edges.push({
                  from: comp.id,
                  from_system: sys.id,
                  to: modeledTopic.id,
                  to_system: modeledTopic.sysId,
                  kind: "publish",
                  via: s.surface_id,
                  label: `scanned publish (${ch})`,
                });
              }
            } else {
              const k = `consume|${modeledTopic.id}|${comp.id}`;
              if (!existingTopicEdges.has(k)) {
                existingTopicEdges.add(k);
                edges.push({
                  from: modeledTopic.id,
                  from_system: modeledTopic.sysId,
                  to: comp.id,
                  to_system: sys.id,
                  kind: "consume",
                  via: s.surface_id,
                  label: `scanned subscription (${ch})`,
                });
              }
            }
          }
          const bucketMap = s.kind === "topic" ? scannedPubsByChan : scannedSubsByChan;
          let map = bucketMap.get(ch);
          if (!map) {
            map = new Map();
            bucketMap.set(ch, map);
          }
          map.set(comp.id, { comp, sys });
        }
      }
    }
    for (const [ch, pubMap] of scannedPubsByChan) {
      const subMap = scannedSubsByChan.get(ch);
      if (!subMap || modeledTopicBySlug.has(ch)) continue;
      for (const pub of pubMap.values()) {
        for (const sub of subMap.values()) {
          if (pub.comp.id === sub.comp.id) continue;
          const subSlug = sub.comp.id.replace(/^[a-z]+:/, "");
          const isTriaged = (pub.comp.component.triage ?? []).some(
            (r) =>
              r.disposition !== "deferred" &&
              matchesTriageSurfacePattern(`observed:${subSlug}`, r.surface),
          );
          const pairKey = `${pub.comp.id}|${sub.comp.id}`;
          if (isTriaged || modeledCallTargets.has(pairKey) || seenConfigEdges.has(pairKey)) continue;
          seenConfigEdges.add(pairKey);
          edges.push({
            from: pub.comp.id,
            from_system: pub.sys.id,
            to: sub.comp.id,
            to_system: sub.sys.id,
            kind: "observed",
            via: `shared-channel:${ch}`,
            label: `shared channel: ${ch}`,
          });
        }
      }
    }
  }

  return {
    model,
    byId,
    handlerByTrigger,
    edges,
    gaps,
    problems,
    rolesByComponent,
    get(id: string) {
      return byId.get(id);
    },
    callsOf(id: string) {
      return edges.filter((e) => e.kind !== "groups" && (e.from === id || e.from_system === id));
    },
    callersOf(id: string) {
      return edges.filter((e) => e.kind !== "groups" && (e.to === id || e.to_system === id || e.via === id));
    },
    find(query: string) {
      const q = query.trim().toLowerCase();
      if (!q) return [...byId.values()];
      return [...byId.values()].filter(
        (ent) =>
          ent.id.toLowerCase().includes(q) ||
          ent.name.toLowerCase().includes(q) ||
          ent.kind.toLowerCase().includes(q),
      );
    },
  };
}
