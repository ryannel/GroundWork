import type { HandlerStep, SurfaceRecord } from "@groundwork/schema";
import {
  computeTriggerReachability,
  findTriggerSymbol,
  normalizeRoutePath,
} from "./call-graph-synthesis.js";
import { matchesTriagePattern } from "./completeness.js";
import { evaluateComponentHandlers } from "./handlers-brief.js";
import type { SpaceModel, SpaceProblem } from "./model.js";
import { resolveComponentEvidence } from "./orientation.js";

export type EdgeKind = "call" | "unresolved_call" | "publish" | "consume" | "read" | "write" | "causes" | "depends";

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

export function buildIndex(model: SpaceModel): SpaceIndex {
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
        const label = ep.method && ep.path ? `${ep.method} ${iface.base_path ?? ""}${ep.path}` : ep.id;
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
          const label = ep.method && ep.path ? `${ep.method} ${iface.base_path ?? ""}${ep.path}` : ep.id;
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
      if ((comp.contracts.interfaces?.length ?? 0) > 0) roles.add("api");
      if ((comp.contracts.subscriptions?.length ?? 0) > 0) roles.add("worker");
      if ((comp.contracts.jobs?.length ?? 0) > 0) roles.add("scheduler");
      if (comp.component.kind === "app") roles.add("ui");
      rolesByComponent.set(comp.id, [...roles]);

      for (const iface of comp.contracts.interfaces ?? []) {
        byId.set(iface.id, { id: iface.id, kind: "interface", name: iface.id, system_id: sys.id, component_id: comp.id, data: iface });
        for (const ep of iface.entries) {
          const label = ep.method && ep.path ? `${ep.method} ${iface.base_path ?? ""}${ep.path}` : ep.id;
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
        walkSteps(proc.steps, (step) => {
          const stepId = `${proc.id}#${step.id}`;
          byId.set(stepId, { id: stepId, kind: "step", name: step.say ?? step.id, system_id: sys.id, component_id: comp.id, data: step });
        });
      }
      for (const h of comp.handlers.handlers) {
        const ent: IndexedEntity = { id: h.id, kind: "handler", name: h.summary, system_id: sys.id, component_id: comp.id, data: h };
        byId.set(h.id, ent);
        handlerByTrigger.set(h.on, ent);
        walkSteps(h.steps, (step) => {
          const stepId = `${h.id}#${step.id}`;
          byId.set(stepId, { id: stepId, kind: "step", name: step.say ?? step.id, system_id: sys.id, component_id: comp.id, data: step });
        });
      }
    }
  }

  for (const flow of model.flows) {
    byId.set(flow.id, { id: flow.id, kind: "flow", name: flow.name, data: flow });
  }

  // Pass 2: derive edges, referential integrity & Trigger Ledger
  for (const sys of model.systems) {
    for (const comp of sys.components) {
      const handledEntries = new Set(comp.handlers.handlers.map((h) => h.on));
      const depth = comp.component.depth ?? "full";
      const triageRules = comp.component.triage ?? [];
      const isTriggerTriaged = (candidates: readonly (string | undefined)[]): boolean =>
        triageRules.some(
          (r) =>
            r.disposition !== "deferred" &&
            candidates.some((c) => Boolean(c) && matchesTriagePattern(c!, r.surface)),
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

      // Trigger Ledger: when depth === "full" on a runtime component (service/app), every non-triaged declared trigger must have a handler
      if (depth === "full" && comp.component.kind !== "module" && sys.system.mapped !== false) {
        for (const iface of comp.contracts.interfaces ?? []) {
          if (iface.known_from !== "implementation" && iface.known_from !== "declared-spec") continue;
          for (const ep of iface.entries) {
            if (handledEntries.has(ep.id)) continue;
            const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : undefined;
            const synthRoute = ep.method && fullPath ? `route:${ep.method.toUpperCase()}:${fullPath}` : undefined;
            if (isTriggerTriaged([ep.surface, synthRoute, ep.id])) continue;
            gaps.push({ kind: "missing_handler", entity_id: ep.id, detail: `Endpoint ${ep.id} has no handler (depth: full)` });
            problems.push({
              severity: "error",
              code: "missing_handler",
              entity_id: ep.id,
              message: `Trigger ${ep.id} (${ep.method ?? iface.kind} ${fullPath ?? ""}) on ${comp.id} has no handler. Add a handler in handlers.yaml or handlers/<resource>.yaml (or get user approval for a triage exemption).`,
            });
          }
        }
        for (const sub of comp.contracts.subscriptions ?? []) {
          if (handledEntries.has(sub.id)) continue;
          if (isTriggerTriaged([sub.surface, sub.id])) continue;
          gaps.push({ kind: "missing_handler", entity_id: sub.id, detail: `Subscription ${sub.id} has no handler (depth: full)` });
          problems.push({
            severity: "error",
            code: "missing_handler",
            entity_id: sub.id,
            message: `Subscription trigger ${sub.id} (${sub.message}) on ${comp.id} has no handler. Add a handler in handlers.yaml or handlers/<resource>.yaml.`,
          });
        }
        for (const job of comp.contracts.jobs ?? []) {
          if (handledEntries.has(job.id)) continue;
          if (isTriggerTriaged([job.surface, job.id])) continue;
          gaps.push({ kind: "missing_handler", entity_id: job.id, detail: `Job ${job.id} has no handler (depth: full)` });
          problems.push({
            severity: "error",
            code: "missing_handler",
            entity_id: job.id,
            message: `Job trigger ${job.id} on ${comp.id} has no handler. Add a handler in handlers.yaml or handlers/<resource>.yaml.`,
          });
        }
        for (const inter of comp.contracts.interactions ?? []) {
          if (handledEntries.has(inter.id)) continue;
          if (isTriggerTriaged([inter.id])) continue;
          gaps.push({ kind: "missing_handler", entity_id: inter.id, detail: `Interaction ${inter.id} has no handler (depth: full)` });
          problems.push({
            severity: "error",
            code: "missing_handler",
            entity_id: inter.id,
            message: `Interaction trigger ${inter.id} on ${comp.id} has no handler. Add a handler in handlers.yaml or handlers/<resource>.yaml.`,
          });
        }
        for (const scr of comp.screens.screens ?? []) {
          if (handledEntries.has(scr.id)) continue;
          if (isTriggerTriaged([scr.surface, scr.route ? `screen:${scr.route}` : undefined, scr.id])) continue;
          gaps.push({ kind: "missing_handler", entity_id: scr.id, detail: `Screen ${scr.id} has no handler (depth: full)` });
          problems.push({
            severity: "error",
            code: "missing_handler",
            entity_id: scr.id,
            message: `Screen trigger ${scr.id} (${scr.route ?? scr.name ?? scr.id}) on ${comp.id} has no handler. Add a handler in handlers.yaml or handlers/<resource>.yaml.`,
          });
        }
      }

      // Scanned Trigger Closure: every non-triaged scanned trigger surface (route, ws_channel, subscription, job, screen)
      // must be declared in contracts.yaml / screens.yaml (error on depth: full, warning on depth: contract-only).
      if (comp.component.kind !== "module" && sys.system.mapped !== false && (depth === "full" || depth === "contract-only")) {
        const handlerCheck = evaluateComponentHandlers(model, sys, comp);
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

      // Scanned Store Table Closure (error on depth: full, warning on depth: contract-only)
      if (comp.component.kind !== "module" && sys.system.mapped !== false && (depth === "full" || depth === "contract-only")) {
        const resolvedEv = resolveComponentEvidence(model, sys, comp);
        const ownedTables = new Set<string>();
        for (const st of sys.stores) {
          if (st.owner !== comp.id) continue;
          for (const rec of st.records ?? []) {
            if (rec.table) ownedTables.add(rec.table.toLowerCase());
            const recSlug = rec.id.split("/").pop()?.toLowerCase();
            if (recSlug) ownedTables.add(recSlug);
          }
        }
        const seenTables = new Set<string>();
        const missingTables: string[] = [];
        for (const s of resolvedEv.surfaces) {
          if (s.kind !== "table") continue;
          const tbl = (typeof s.details?.table === "string" ? s.details.table : s.surface_id.replace(/^table:/, "")).toLowerCase();
          if (!tbl || seenTables.has(tbl)) continue;
          seenTables.add(tbl);
          if (ownedTables.has(tbl)) continue;
          if (isTriggerTriaged([s.surface_id, `table:${tbl}`])) continue;
          missingTables.push(tbl);
        }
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

        // Scanned Published Topic / Message Closure (error on depth: full, warning on depth: contract-only)
        const ownedTopicSurfaces = new Set<string>();
        const ownedTopicSlugs = new Set<string>();
        for (const top of sys.topics) {
          if (top.owner !== comp.id) continue;
          for (const m of top.messages ?? []) {
            if (m.surface) ownedTopicSurfaces.add(m.surface);
            const mSlug = m.id.split("/").pop()?.toLowerCase();
            if (mSlug) ownedTopicSlugs.add(mSlug);
          }
        }
        const seenTopics = new Set<string>();
        for (const s of resolvedEv.surfaces) {
          if (s.kind !== "topic" && s.facet !== "messages_published") continue;
          const channel = (typeof s.details?.channel === "string" ? s.details.channel : s.surface_id.replace(/^topic:/, "")).trim();
          const slug = channel.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase();
          if (!channel || seenTopics.has(slug)) continue;
          seenTopics.add(slug);
          if (ownedTopicSurfaces.has(s.surface_id) || ownedTopicSlugs.has(slug)) continue;
          if (isTriggerTriaged([s.surface_id, `topic:${channel}`])) continue;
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

      // Referential integrity on handlers + reachability of procedures from real triggers / pipelines
      const procById = new Map((comp.handlers.procedures ?? []).map((p) => [p.id, p]));
      const reachableProcs = new Set<string>();
      const queueProcs: string[] = [];
      const enqueueProc = (pid: string) => {
        if (!reachableProcs.has(pid)) {
          reachableProcs.add(pid);
          queueProcs.push(pid);
        }
      };

      for (const iface of comp.contracts.interfaces ?? []) {
        for (const pid of iface.pipeline ?? []) {
          if (!byId.has(pid)) {
            problems.push({
              severity: "error",
              code: "unresolved_procedure_ref",
              entity_id: iface.id,
              message: `Interface pipeline references unknown procedure '${pid}' on ${comp.id}`,
            });
          } else {
            enqueueProc(pid);
          }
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
        walkSteps(h.steps, (step) => {
          const procRefs: string[] = [];
          if (step.run) procRefs.push(step.run);
          if (step.dispatch) {
            for (const c of step.dispatch.cases) procRefs.push(c.run);
          }
          for (const pidRef of procRefs) {
            if (!byId.has(pidRef)) {
              problems.push({
                severity: "error",
                code: "unresolved_procedure_ref",
                entity_id: `${h.id}#${step.id}`,
                file: h.source_file,
                message: `Step '${h.id}#${step.id}' references unknown procedure '${pidRef}'`,
              });
            } else {
              enqueueProc(pidRef);
            }
          }
        });
      }

      while (queueProcs.length > 0) {
        const pid = queueProcs.shift()!;
        const proc = procById.get(pid);
        if (!proc) continue;
        walkSteps(proc.steps, (step) => {
          const procRefs: string[] = [];
          if (step.run) procRefs.push(step.run);
          if (step.dispatch) {
            for (const c of step.dispatch.cases) procRefs.push(c.run);
          }
          for (const pidRef of procRefs) {
            if (!byId.has(pidRef)) {
              problems.push({
                severity: "error",
                code: "unresolved_procedure_ref",
                entity_id: `${proc.id}#${step.id}`,
                file: proc.source_file,
                message: `Step '${proc.id}#${step.id}' references unknown procedure '${pidRef}'`,
              });
            } else {
              enqueueProc(pidRef);
            }
          }
        });
      }

      // Handler + reachable Procedure step edges (floating unreferenced procedures do NOT emit edges or satisfy the gate)
      const visitFlow = (ownerFlowId: string, steps: readonly HandlerStep[]) => {
        walkSteps(steps, (step) => {
          const stepRef = `${ownerFlowId}#${step.id}`;
          if (step.call) {
            const target = ownerOfEndpoint.get(step.call);
            edges.push({
              from: comp.id,
              from_system: sys.id,
              to: target?.componentId ?? step.call,
              to_system: target?.systemId,
              kind: "call",
              via: step.call,
              label: step.say ?? step.call,
              source_handler: ownerFlowId,
              source_step: stepRef,
            });
          }
          if (step.unresolved_call) {
            gaps.push({
              kind: "unresolved_call",
              entity_id: stepRef,
              detail: `Unresolved call (${step.unresolved_call.gap_id}): ${step.unresolved_call.target_hint}`,
            });
            edges.push({
              from: comp.id,
              from_system: sys.id,
              to: `unknown:${step.unresolved_call.gap_id}`,
              kind: "unresolved_call",
              via: stepRef,
              label: step.unresolved_call.target_hint,
              source_handler: ownerFlowId,
              source_step: stepRef,
            });
          }
          if (step.publish) {
            const topicInfo = topicOfMessage.get(step.publish);
            edges.push({
              from: comp.id,
              from_system: sys.id,
              to: topicInfo?.topicId ?? step.publish,
              to_system: topicInfo?.systemId,
              kind: "publish",
              via: step.publish,
              label: step.say ?? step.publish,
              source_handler: ownerFlowId,
              source_step: stepRef,
            });
          }
          const readStoreTarget =
            step.from ??
            (step.read && step.read.startsWith("schema:")
              ? `store:${step.read.slice("schema:".length).split("/")[0]}`
              : step.read && step.read.startsWith("record:")
                ? `store:${step.read.slice("record:".length).split("/")[0]}`
                : undefined);
          if (step.read && readStoreTarget) {
            edges.push({
              from: comp.id,
              from_system: sys.id,
              to: readStoreTarget,
              to_system: systemOfComponent.get(readStoreTarget),
              kind: "read",
              via: step.read,
              label: step.say ?? step.read,
              source_handler: ownerFlowId,
              source_step: stepRef,
            });
          }
          const writeStoreTarget =
            step.to ??
            (step.write && step.write.startsWith("schema:")
              ? `store:${step.write.slice("schema:".length).split("/")[0]}`
              : step.write && step.write.startsWith("record:")
                ? `store:${step.write.slice("record:".length).split("/")[0]}`
                : undefined);
          if (step.write && writeStoreTarget) {
            edges.push({
              from: comp.id,
              from_system: sys.id,
              to: writeStoreTarget,
              to_system: systemOfComponent.get(writeStoreTarget),
              kind: "write",
              via: step.write,
              label: step.say ?? step.write,
              source_handler: ownerFlowId,
              source_step: stepRef,
            });
          }
        });
      };

      for (const proc of comp.handlers.procedures ?? []) {
        if (reachableProcs.has(proc.id)) {
          visitFlow(proc.id, proc.steps);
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
        visitFlow(h.id, h.steps);
      }
    }
  }

  // Pass 3: Match scanned outbound_call surfaces against served component routes -> emit `observed` edges,
  // and emit explicit `scanner_gap` warnings whenever a scan is incomplete or hits dynamic/unresolvable URLs.
  const normalizePathForMatch = (p: string): string =>
    p
      .replace(/\/+$/, "")
      .replace(/\/v(?:\d+(?:\.\d+)?|\{[^}]+\})(?=\/|$)/gi, "/v{}")
      .replace(/\{[^}]+\}/g, "{}")
      .replace(/:[a-zA-Z0-9_]+/g, "{}")
      .toLowerCase() || "/";

  const isServedRoute = (s: SurfaceRecord): boolean => {
    if (s.kind !== "route") return false;
    if (s.denominator === "declarative_spec") {
      const f = s.file.toLowerCase();
      if (/(^|\/)(provider|providers|clients?|sdk|out|dist|build)\//.test(f)) return false;
    }
    return true;
  };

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
  const resolvedByComp = new Map<string, ReturnType<typeof resolveComponentEvidence>>();

  for (const sys of model.systems) {
    for (const comp of sys.components) {
      const resolved = resolveComponentEvidence(model, sys, comp);
      resolvedByComp.set(comp.id, resolved);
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

  for (const sys of model.systems) {
    for (const comp of sys.components) {
      const resolved = resolvedByComp.get(comp.id);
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

      if (comp.component.kind === "module") continue;
      const outbound = resolved.surfaces.filter((s) => s.kind === "outbound_call");
      const dynamicFiles = new Set<string>();
      const seenObserved = new Set<string>();
      const compDepth = comp.component.depth ?? "full";
      const triageRules = comp.component.triage ?? [];
      const isOutboundTriaged = (candidates: readonly (string | undefined)[]): boolean =>
        triageRules.some(
          (r) =>
            r.disposition !== "deferred" &&
            candidates.some((c) => Boolean(c) && matchesTriagePattern(c!, r.surface)),
        );

      for (const s of outbound) {
        const d = (s.details ?? {}) as Record<string, unknown>;
        if (d.dynamic === true) {
          dynamicFiles.add(s.file);
          continue;
        }
        // For OpenAPI codegen clients, only emit edges for endpoints actually invoked in app code
        if (d.client_kind === "openapi-codegen" && typeof d.usage_count === "number" && d.usage_count === 0) {
          continue;
        }

        // Case 1: Outbound WebSocket client connection (e.g. outbound:ws:...)
        if (s.surface_id.startsWith("outbound:ws:")) {
          if (compDepth !== "full" || sys.system.mapped === false) continue;
          if (modeledWsByComp.has(comp.id)) continue;
          if (isOutboundTriaged([s.surface_id, "outbound:ws:*"])) continue;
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

        // Case 1b: Service-level config clients (appsettings.json BaseUrl, Spring application config, Apollo Router subgraphs, NSwag)
        if (
          d.client_kind === "appsettings-http-client" ||
          d.client_kind === "spring-config-http-client" ||
          d.client_kind === "apollo-router-subgraph" ||
          d.client_kind === "nswag-client"
        ) {
          const hintTokens = [
            typeof d.host === "string" ? (d.host.split(".")[0] ?? "") : "",
            typeof d.section === "string" ? d.section : "",
            typeof d.subgraph === "string" ? d.subgraph : "",
            typeof d.client_class === "string" ? d.client_class : "",
            rawPath.replace(/^\/+|\/+$/g, "").split("/")[0] ?? "",
          ]
            .map((t) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""))
            .filter((t) => t.length >= 3);

          const matchesSlug = (slug: string, tok: string) =>
            slug === tok || (tok.length >= 5 && (slug.startsWith(`${tok}-`) || tok.startsWith(`${slug}-`)));
          const matchedServices: string[] = [];
          const matchedApps: string[] = [];
          for (const targetSys of model.systems) {
            for (const targetComp of targetSys.components) {
              if (targetComp.id === comp.id || targetComp.component.kind === "module") continue;
              const slug = targetComp.slug.toLowerCase();
              if (hintTokens.some((tok) => matchesSlug(slug, tok))) {
                if (targetComp.component.kind === "service") {
                  matchedServices.push(targetComp.id);
                } else {
                  matchedApps.push(targetComp.id);
                }
              }
            }
          }
          const matchedExternals: string[] = [];
          for (const ext of model.externals) {
            const slug = ext.id.replace(/^external:/, "").toLowerCase();
            if (hintTokens.some((tok) => matchesSlug(slug, tok))) {
              matchedExternals.push(ext.id);
            }
          }
          const matchedTargets = matchedServices.length > 0
            ? [...matchedServices, ...matchedExternals]
            : [...matchedExternals, ...matchedApps];

          if (matchedTargets.length > 0) {
            if (matchedTargets.some((tid) => modeledCallTargets.has(`${comp.id}|${tid}`))) continue;
            const targetId = matchedTargets[0]!;
            const obsKey = `${comp.id}|${targetId}|config-client`;
            if (seenObserved.has(obsKey)) continue;
            seenObserved.add(obsKey);
            if (isOutboundTriaged([s.surface_id, `outbound:HTTP:${targetId}`])) continue;
            gaps.push({
              kind: "unmodeled_connection",
              entity_id: comp.id,
              detail: `Unmodeled configured client ${comp.id} -> ${targetId} (${s.extractor}, file ${s.file})`,
            });
            problems.push({
              severity: "error",
              code: "unmodeled_connection",
              entity_id: comp.id,
              file: s.file,
              message: `Unmodeled configured client from ${comp.id} to ${targetId} (surface ${s.surface_id}, file ${s.file}). Model as a call step in handlers/, or get explicit user approval to add a triage exemption in component.yaml.`,
            });
          }
          continue;
        }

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
          gwSegs.some((seg) => seg !== "{}" && seg !== "v{}") &&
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
        const candidates = hasLiteralSegment
          ? (routeIndex.get(normKey) ?? (strippedKey ? routeIndex.get(strippedKey) : undefined) ?? uniqueGwCandidates ?? templateMatch?.entries)
          : undefined;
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
          if (isOutboundTriaged([s.surface_id, canonicalOutbound])) continue;

          const usageCount = typeof d.usage_count === "number" ? d.usage_count : undefined;
          const usageSuffix = usageCount && usageCount > 0 ? ` (called in ${usageCount} ${usageCount === 1 ? "file" : "files"})` : "";
          gaps.push({
            kind: "unmodeled_connection",
            entity_id: comp.id,
            detail: `Unmodeled outbound call ${comp.id} -> ${target.componentId}: ${target.method} ${target.path}${usageSuffix} (target ${target.surfaceId}, file ${s.file})`,
          });
          problems.push({
            severity: "error",
            code: "unmodeled_connection",
            entity_id: comp.id,
            file: s.file,
            message: `Unmodeled outbound call from ${comp.id} to ${target.componentId}: ${target.method} ${target.path}${usageSuffix} (target ${target.surfaceId}, surface ${s.surface_id}). Model as a call step in handlers.yaml, or get explicit user approval to add a triage exemption in component.yaml.`,
          });
        } else if (
          compDepth === "full" &&
          sys.system.mapped !== false &&
          d.client_kind !== "openapi-client-spec"
        ) {
          // Case 2: Concrete outbound HTTP call to an external/unmapped API (not yet in routeIndex)
          if (modeledCallRoutesByComp.get(comp.id)?.has(normKey)) continue;
          const obsKey = `${comp.id}|external|${normKey}`;
          if (seenObserved.has(obsKey)) continue;
          seenObserved.add(obsKey);

          const canonicalOutbound = `outbound:${method}:${rawPath}`;
          if (isOutboundTriaged([s.surface_id, canonicalOutbound])) continue;

          gaps.push({
            kind: "unmodeled_connection",
            entity_id: comp.id,
            detail: `Unmodeled external/unmapped outbound call ${comp.id}: ${method} ${rawPath} (file ${s.file})`,
          });
          problems.push({
            severity: "error",
            code: "unmodeled_connection",
            entity_id: comp.id,
            file: s.file,
            message: `Unmodeled outbound call from ${comp.id} to external/unmapped target: ${method} ${rawPath} (surface ${s.surface_id}, file ${s.file}). Declare the target in externals/ (or systems/) and model as a call step in handlers/, or get explicit user approval to add a triage exemption in component.yaml.`,
          });
        }
      }

      if (dynamicFiles.size > 0) {
        const sample = [...dynamicFiles].slice(0, 3).join(", ");
        gaps.push({
          kind: "scanner_gap",
          entity_id: comp.id,
          detail: `${dynamicFiles.size} ${dynamicFiles.size === 1 ? "file has" : "files have"} dynamic outbound HTTP URLs that static scanning could not resolve (${sample})`,
        });
      }

      // Pass 4: Structural Reachability Verification against call-graph.json (LLM wiring verifier)
      const callGraph = resolved.evidence?.call_graph;
      if (callGraph && callGraph.symbols.length > 0 && comp.handlers.handlers.length > 0) {
        const surfaceById = new Map<string, SurfaceRecord>();
        const surfaceByRouteKey = new Map<string, SurfaceRecord>();
        for (const s of resolved.surfaces) {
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

        const procById = new Map((comp.handlers.procedures ?? []).map((p) => [p.id, p]));
        const scannedTopicChannels = new Set(
          resolved.surfaces
            .filter((s) => s.kind === "topic" || s.facet === "messages_published")
            .map((s) => (typeof s.details?.channel === "string" ? s.details.channel : s.surface_id.replace(/^topic:/, "")).toLowerCase()),
        );

        for (const h of comp.handlers.handlers) {
          const trigSurface = triggerSurfaceById.get(h.on);
          if (!trigSurface) continue;
          const trigSym = findTriggerSymbol(callGraph, trigSurface.file, trigSurface.lines, trigSurface.symbol);
          if (!trigSym) continue;

          const reach = computeTriggerReachability(callGraph, trigSym.id);
          const visitedProcs = new Set<string>();
          const checkSteps = (steps: readonly HandlerStep[]) => {
            walkSteps(steps, (step) => {
              if (step.run && !visitedProcs.has(step.run)) {
                visitedProcs.add(step.run);
                const proc = procById.get(step.run);
                if (proc) checkSteps(proc.steps);
              }
              if (step.call && !reach.hasDynamicHttpCall) {
                const targetEnt = byId.get(step.call);
                if (targetEnt?.kind === "endpoint") {
                  const ep = targetEnt.data as { method?: string; path?: string };
                  if (ep.method && ep.path) {
                    const norm = `${ep.method.toUpperCase()} ${normalizeRoutePath(ep.path)}`;
                    const anyNorm = `ANY ${normalizeRoutePath(ep.path)}`;
                    if (!reach.reachableHttpKeys.has(norm) && !reach.reachableHttpKeys.has(anyNorm)) {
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
              if (step.publish && scannedTopicChannels.size > 0) {
                const msgEnt = byId.get(step.publish);
                const msgData = msgEnt?.data as { surface?: string } | undefined;
                const ch = (msgData?.surface?.replace(/^topic:/, "") ?? step.publish.split("/").pop() ?? "").toLowerCase();
                if (ch && scannedTopicChannels.has(ch) && !reach.reachablePublishChannels.has(ch)) {
                  problems.push({
                    severity: "warning",
                    code: "unreachable_step_effect",
                    entity_id: `${h.id}#${step.id}`,
                    file: h.source_file,
                    message: `Handler '${h.id}' models publish '${step.publish}', which is not reachable from trigger symbol '${trigSym.id}' in call-graph.json. Verify this publish belongs in '${h.id}'.`,
                  });
                }
              }
            });
          };
          checkSteps(h.steps);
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
      return edges.filter((e) => e.from === id || e.from_system === id);
    },
    callersOf(id: string) {
      return edges.filter((e) => e.to === id || e.to_system === id || e.via === id);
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
