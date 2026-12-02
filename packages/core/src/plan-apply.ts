import crypto from "node:crypto";
import type {
  EndpointDef,
  HandlerDef,
  HandlerStep,
  InteractionDef,
  JobDef,
  MessageDef,
  PlanBaseLockFile,
  PlanOp,
  ProcedureDef,
  SchemaField,
  ScreenDef,
  ScreenRegion,
  StepBranch,
  SubscriptionDef,
} from "@groundwork/schema";
import { qualifyId } from "@groundwork/schema";
import { buildIndex, type SpaceIndex } from "./index-builder.js";
import type { LoadedComponent, LoadedPlan, LoadedSystem, SpaceModel } from "./model.js";

export interface DiffEntry {
  readonly entity_id: string;
  readonly change_id: string;
  readonly kind: "added" | "modified" | "removed";
  readonly detail?: string;
}

export interface PlanApplyResult {
  readonly before: SpaceModel;
  readonly after: SpaceModel;
  readonly diff: readonly DiffEntry[];
  readonly errors: readonly string[];
}

export type DriftSeverity = "clean_apply" | "semantic_drift" | "hard_conflict";

export interface DriftItem {
  readonly target_id: string;
  readonly role: "modified_target" | "relies_on";
  readonly status: DriftSeverity;
  readonly detail: string;
}

export interface PlanDriftReport {
  readonly plan_id: string;
  readonly status: DriftSeverity;
  readonly items: readonly DriftItem[];
}

function stableHash(value: unknown): string {
  return "sha256:" + crypto.createHash("sha256").update(JSON.stringify(value) ?? "").digest("hex").slice(0, 16);
}

function findStepById(steps: readonly HandlerStep[], stepId: string): HandlerStep | undefined {
  for (const s of steps) {
    if (s.id === stepId) return s;
    const subArrays = [s.then, s.else, s.steps, s.try, s.catch, s.finally, s.retry?.exhausted];
    for (const arr of subArrays) {
      if (arr) {
        const found = findStepById(arr, stepId);
        if (found) return found;
      }
    }
    if (s.parallel) {
      for (const lane of s.parallel) {
        const found = findStepById(lane.steps, stepId);
        if (found) return found;
      }
    }
  }
  return undefined;
}

function insertIntoStepList(
  list: readonly HandlerStep[],
  newStep: HandlerStep,
  beforeId?: string,
  afterId?: string,
): HandlerStep[] {
  const copy = [...list];
  if (beforeId) {
    const idx = copy.findIndex((s) => s.id === beforeId);
    if (idx !== -1) {
      copy.splice(idx, 0, newStep);
      return copy;
    }
  }
  if (afterId) {
    const idx = copy.findIndex((s) => s.id === afterId);
    if (idx !== -1) {
      copy.splice(idx + 1, 0, newStep);
      return copy;
    }
  }
  copy.push(newStep);
  return copy;
}

function mapStepTree(
  steps: readonly HandlerStep[],
  transform: (step: HandlerStep) => HandlerStep | null,
): HandlerStep[] {
  const out: HandlerStep[] = [];
  for (const step of steps) {
    const updated: HandlerStep = {
      ...step,
      ...(step.then ? { then: mapStepTree(step.then, transform) } : {}),
      ...(step.else ? { else: mapStepTree(step.else, transform) } : {}),
      ...(step.steps ? { steps: mapStepTree(step.steps, transform) } : {}),
      ...(step.try ? { try: mapStepTree(step.try, transform) } : {}),
      ...(step.catch ? { catch: mapStepTree(step.catch, transform) } : {}),
      ...(step.finally ? { finally: mapStepTree(step.finally, transform) } : {}),
      ...(step.retry?.exhausted
        ? { retry: { ...step.retry, exhausted: mapStepTree(step.retry.exhausted, transform) } }
        : {}),
      ...(step.parallel
        ? { parallel: step.parallel.map((l) => ({ ...l, steps: mapStepTree(l.steps, transform) })) }
        : {}),
    };
    const res = transform(updated);
    if (res !== null) out.push(res);
  }
  return out;
}

function updateHandlerOrProcedure(
  systems: readonly LoadedSystem[],
  flowId: string,
  updater: (flow: HandlerDef | ProcedureDef) => HandlerDef | ProcedureDef,
): { systems: LoadedSystem[]; found: boolean } {
  let found = false;
  const nextSystems = systems.map((sys) => {
    let sysChanged = false;
    const nextComponents = sys.components.map((comp) => {
      const hIdx = comp.handlers.handlers.findIndex((h) => h.id === flowId);
      if (hIdx !== -1) {
        found = true;
        sysChanged = true;
        const nextHandlers = [...comp.handlers.handlers];
        nextHandlers[hIdx] = updater(nextHandlers[hIdx]!) as HandlerDef;
        return { ...comp, handlers: { ...comp.handlers, handlers: nextHandlers } };
      }
      const pIdx = (comp.handlers.procedures ?? []).findIndex((p) => p.id === flowId);
      if (pIdx !== -1) {
        found = true;
        sysChanged = true;
        const nextProcs = [...(comp.handlers.procedures ?? [])];
        nextProcs[pIdx] = updater(nextProcs[pIdx]!) as ProcedureDef;
        return { ...comp, handlers: { ...comp.handlers, procedures: nextProcs } };
      }
      return comp;
    });
    return sysChanged ? { ...sys, components: nextComponents } : sys;
  });
  return { systems: nextSystems, found };
}

function applySingleOp(
  systems: readonly LoadedSystem[],
  op: PlanOp,
  changeId: string,
  diff: DiffEntry[],
  errors: string[],
): LoadedSystem[] {
  // 1. insert_step (tree-aware surgical step insertion)
  if ("insert_step" in op) {
    const spec = op.insert_step;
    const [flowId, parentStepId] = spec.into.split("#");
    const branch: StepBranch = spec.branch ?? "steps";
    const beforeSlug = spec.before?.includes("#") ? spec.before.split("#")[1] : spec.before;
    const afterSlug = spec.after?.includes("#") ? spec.after.split("#")[1] : spec.after;

    const { systems: nextSystems, found } = updateHandlerOrProcedure(systems, flowId!, (flow) => {
      if (!parentStepId) {
        return { ...flow, steps: insertIntoStepList(flow.steps, spec.value, beforeSlug, afterSlug) };
      }
      let inserted = false;
      const nextSteps = mapStepTree(flow.steps, (s) => {
        if (s.id !== parentStepId) return s;
        inserted = true;
        if (branch === "exhausted" && s.retry) {
          return { ...s, retry: { ...s.retry, exhausted: insertIntoStepList(s.retry.exhausted ?? [], spec.value, beforeSlug, afterSlug) } };
        }
        const existing = (s[branch as keyof HandlerStep] as readonly HandlerStep[] | undefined) ?? [];
        return { ...s, [branch]: insertIntoStepList(existing, spec.value, beforeSlug, afterSlug) };
      });
      if (!inserted) {
        errors.push(`insert_step target step not found: ${spec.into}`);
      }
      return { ...flow, steps: nextSteps };
    });

    if (!found) {
      errors.push(`insert_step target handler/procedure not found: ${flowId}`);
      return [...systems];
    }
    diff.push({ entity_id: `${flowId}#${spec.value.id}`, change_id: changeId, kind: "added", detail: `Inserted step into ${spec.into} (${branch})` });
    return nextSystems;
  }

  // 2. wrap_step
  if ("wrap_step" in op) {
    const [flowId, stepId] = op.wrap_step.target.split("#");
    if (!flowId || !stepId) {
      errors.push(`wrap_step requires handler:...#step target: ${op.wrap_step.target}`);
      return [...systems];
    }
    const { branch = "steps", ...wrapperFields } = op.wrap_step.wrapper;
    const { systems: nextSystems, found } = updateHandlerOrProcedure(systems, flowId, (flow) => ({
      ...flow,
      steps: mapStepTree(flow.steps, (s) => {
        if (s.id !== stepId) return s;
        return { ...(wrapperFields as HandlerStep), [branch]: [s] };
      }),
    }));
    if (!found) errors.push(`wrap_step target not found: ${op.wrap_step.target}`);
    else diff.push({ entity_id: op.wrap_step.target, change_id: changeId, kind: "modified", detail: `Wrapped step in ${wrapperFields.id}` });
    return nextSystems;
  }

  // 3. modify
  if ("modify" in op) {
    const target = op.modify;
    if (target.startsWith("handler:") || target.startsWith("procedure:")) {
      const [flowId, stepId] = target.split("#");
      if (!stepId && "steps" in op.set && !op.replace_all) {
        errors.push(`Full-array set.steps on ${target} is banned; use surgical insert_step/modify on #step or set replace_all: true with reason`);
        return [...systems];
      }
      const { systems: nextSystems, found } = updateHandlerOrProcedure(systems, flowId!, (flow) => {
        if (!stepId) return { ...flow, ...op.set } as HandlerDef;
        return {
          ...flow,
          steps: mapStepTree(flow.steps, (s) => (s.id === stepId ? ({ ...s, ...op.set } as HandlerStep) : s)),
        };
      });
      if (!found) errors.push(`modify target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "modified" });
      return nextSystems;
    }

    if (target.startsWith("endpoint:")) {
      let found = false;
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextComps = sys.components.map((comp) => {
          let compChanged = false;
          const nextIfaces = (comp.contracts.interfaces ?? []).map((iface) => {
            const eIdx = iface.entries.findIndex((e) => e.id === target);
            if (eIdx === -1) return iface;
            found = true;
            compChanged = true;
            sysChanged = true;
            const nextEntries = [...iface.entries];
            nextEntries[eIdx] = { ...nextEntries[eIdx]!, ...op.set } as EndpointDef;
            return { ...iface, entries: nextEntries };
          });
          return compChanged ? { ...comp, contracts: { ...comp.contracts, interfaces: nextIfaces } } : comp;
        });
        return sysChanged ? { ...sys, components: nextComps } : sys;
      });
      if (!found) errors.push(`modify target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "modified" });
      return nextSystems;
    }

    if (target.startsWith("schema:")) {
      const [schemaId, fieldKey] = target.split("#");
      let found = false;
      const patchSchema = (sch: import("@groundwork/schema").SchemaDef) => {
        if (!fieldKey) return { ...sch, ...op.set } as import("@groundwork/schema").SchemaDef;
        let fieldFound = false;
        const nextFields = sch.fields.map((f) => {
          if ((f.id ?? f.name) !== fieldKey && f.name !== fieldKey) return f;
          fieldFound = true;
          return { ...f, ...op.set } as SchemaField;
        });
        if (!fieldFound) return sch;
        return { ...sch, fields: nextFields };
      };
      const nextSystems = systems.map((sys) => {
        let changed = false;
        const nextStores = sys.stores.map((st) => {
          const recIdx = (st.records ?? []).findIndex((r) => r.id === schemaId);
          if (recIdx === -1) return st;
          const orig = st.records![recIdx]!;
          const updated = patchSchema(orig);
          if (updated === orig) return st;
          found = true;
          changed = true;
          const nextRecords = [...(st.records ?? [])];
          nextRecords[recIdx] = updated;
          return { ...st, records: nextRecords };
        });
        const nextComps = sys.components.map((comp) => {
          const sIdx = (comp.contracts.schemas ?? []).findIndex((s) => s.id === schemaId);
          if (sIdx === -1) return comp;
          const orig = comp.contracts.schemas![sIdx]!;
          const updated = patchSchema(orig);
          if (updated === orig) return comp;
          found = true;
          changed = true;
          const nextSchemas = [...(comp.contracts.schemas ?? [])];
          nextSchemas[sIdx] = updated;
          return { ...comp, contracts: { ...comp.contracts, schemas: nextSchemas } };
        });
        return changed ? { ...sys, stores: nextStores, components: nextComps } : sys;
      });
      if (!found) errors.push(`modify target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "modified" });
      return nextSystems;
    }

    if (target.startsWith("screen:")) {
      const [screenId, regionId] = target.split("#");
      let found = false;
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextComps = sys.components.map((comp) => {
          const sIdx = comp.screens.screens.findIndex((s) => s.id === screenId);
          if (sIdx === -1) return comp;
          const scr = comp.screens.screens[sIdx]!;
          let updated: ScreenDef = scr;
          if (!regionId) {
            found = true;
            updated = { ...scr, ...op.set } as ScreenDef;
          } else {
            const regions = scr.regions ?? [];
            const rIdx = regions.findIndex((r) => r.id === regionId);
            if (rIdx === -1) return comp;
            found = true;
            const nextRegions = [...regions];
            nextRegions[rIdx] = { ...nextRegions[rIdx]!, ...op.set } as ScreenRegion;
            updated = { ...scr, regions: nextRegions };
          }
          sysChanged = true;
          const nextScreens = [...comp.screens.screens];
          nextScreens[sIdx] = updated;
          return { ...comp, screens: { ...comp.screens, screens: nextScreens } };
        });
        return sysChanged ? { ...sys, components: nextComps } : sys;
      });
      if (!found) errors.push(`modify target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "modified" });
      return nextSystems;
    }

    if (target.startsWith("message:")) {
      let found = false;
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextTopics = sys.topics.map((top) => {
          const mIdx = (top.messages ?? []).findIndex((m) => m.id === target);
          if (mIdx === -1) return top;
          found = true;
          sysChanged = true;
          const nextMsgs = [...(top.messages ?? [])];
          nextMsgs[mIdx] = { ...nextMsgs[mIdx]!, ...op.set } as MessageDef;
          return { ...top, messages: nextMsgs };
        });
        return sysChanged ? { ...sys, topics: nextTopics } : sys;
      });
      if (!found) errors.push(`modify target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "modified" });
      return nextSystems;
    }

    if (target.startsWith("subscription:") || target.startsWith("job:") || target.startsWith("interaction:")) {
      let found = false;
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextComps = sys.components.map((comp) => {
          if (target.startsWith("subscription:")) {
            const idx = (comp.contracts.subscriptions ?? []).findIndex((x) => x.id === target);
            if (idx === -1) return comp;
            found = true;
            sysChanged = true;
            const next = [...(comp.contracts.subscriptions ?? [])];
            next[idx] = { ...next[idx]!, ...op.set } as SubscriptionDef;
            return { ...comp, contracts: { ...comp.contracts, subscriptions: next } };
          }
          if (target.startsWith("job:")) {
            const idx = (comp.contracts.jobs ?? []).findIndex((x) => x.id === target);
            if (idx === -1) return comp;
            found = true;
            sysChanged = true;
            const next = [...(comp.contracts.jobs ?? [])];
            next[idx] = { ...next[idx]!, ...op.set } as JobDef;
            return { ...comp, contracts: { ...comp.contracts, jobs: next } };
          }
          const idx = (comp.contracts.interactions ?? []).findIndex((x) => x.id === target);
          if (idx === -1) return comp;
          found = true;
          sysChanged = true;
          const next = [...(comp.contracts.interactions ?? [])];
          next[idx] = { ...next[idx]!, ...op.set } as InteractionDef;
          return { ...comp, contracts: { ...comp.contracts, interactions: next } };
        });
        return sysChanged ? { ...sys, components: nextComps } : sys;
      });
      if (!found) errors.push(`modify target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "modified" });
      return nextSystems;
    }

    diff.push({ entity_id: target, change_id: changeId, kind: "modified" });
    return [...systems];
  }

  // 4. remove
  if ("remove" in op) {
    const target = op.remove;
    if ((target.startsWith("handler:") || target.startsWith("procedure:")) && target.includes("#")) {
      const [flowId, stepId] = target.split("#");
      const { systems: nextSystems, found } = updateHandlerOrProcedure(systems, flowId!, (flow) => ({
        ...flow,
        steps: mapStepTree(flow.steps, (s) => (s.id === stepId ? null : s)),
      }));
      if (!found) errors.push(`remove target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "removed" });
      return nextSystems;
    }
    if (target.startsWith("handler:") || target.startsWith("procedure:")) {
      let found = false;
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextComps = sys.components.map((comp) => {
          if (target.startsWith("handler:")) {
            const exists = comp.handlers.handlers.some((h) => h.id === target);
            if (!exists) return comp;
            found = true;
            sysChanged = true;
            return {
              ...comp,
              handlers: {
                ...comp.handlers,
                handlers: comp.handlers.handlers.filter((h) => h.id !== target),
              },
            };
          }
          const exists = (comp.handlers.procedures ?? []).some((p) => p.id === target);
          if (!exists) return comp;
          found = true;
          sysChanged = true;
          return {
            ...comp,
            handlers: {
              ...comp.handlers,
              procedures: (comp.handlers.procedures ?? []).filter((p) => p.id !== target),
            },
          };
        });
        return sysChanged ? { ...sys, components: nextComps } : sys;
      });
      if (!found) errors.push(`remove target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "removed" });
      return nextSystems;
    }

    if (target.startsWith("endpoint:")) {
      let found = false;
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextComps = sys.components.map((comp) => {
          let compChanged = false;
          const nextIfaces = (comp.contracts.interfaces ?? []).map((iface) => {
            if (!iface.entries.some((e) => e.id === target)) return iface;
            found = true;
            compChanged = true;
            sysChanged = true;
            return { ...iface, entries: iface.entries.filter((e) => e.id !== target) };
          });
          return compChanged ? { ...comp, contracts: { ...comp.contracts, interfaces: nextIfaces } } : comp;
        });
        return sysChanged ? { ...sys, components: nextComps } : sys;
      });
      if (!found) errors.push(`remove target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "removed" });
      return nextSystems;
    }

    if (target.startsWith("schema:")) {
      const [schemaId, fieldKey] = target.split("#");
      let found = false;
      const nextSystems = systems.map((sys) => {
        let changed = false;
        const nextStores = sys.stores.map((st) => {
          if (!fieldKey) {
            if (!(st.records ?? []).some((r) => r.id === schemaId)) return st;
            found = true;
            changed = true;
            return { ...st, records: (st.records ?? []).filter((r) => r.id !== schemaId) };
          }
          const recIdx = (st.records ?? []).findIndex((r) => r.id === schemaId);
          if (recIdx === -1) return st;
          const rec = st.records![recIdx]!;
          const nextFields = rec.fields.filter((f) => (f.id ?? f.name) !== fieldKey && f.name !== fieldKey);
          if (nextFields.length === rec.fields.length) return st;
          found = true;
          changed = true;
          const nextRecords = [...(st.records ?? [])];
          nextRecords[recIdx] = { ...rec, fields: nextFields };
          return { ...st, records: nextRecords };
        });
        const nextComps = sys.components.map((comp) => {
          if (!fieldKey) {
            if (!(comp.contracts.schemas ?? []).some((s) => s.id === schemaId)) return comp;
            found = true;
            changed = true;
            return { ...comp, contracts: { ...comp.contracts, schemas: (comp.contracts.schemas ?? []).filter((s) => s.id !== schemaId) } };
          }
          const sIdx = (comp.contracts.schemas ?? []).findIndex((s) => s.id === schemaId);
          if (sIdx === -1) return comp;
          const sch = comp.contracts.schemas![sIdx]!;
          const nextFields = sch.fields.filter((f) => (f.id ?? f.name) !== fieldKey && f.name !== fieldKey);
          if (nextFields.length === sch.fields.length) return comp;
          found = true;
          changed = true;
          const nextSchemas = [...(comp.contracts.schemas ?? [])];
          nextSchemas[sIdx] = { ...sch, fields: nextFields };
          return { ...comp, contracts: { ...comp.contracts, schemas: nextSchemas } };
        });
        return changed ? { ...sys, stores: nextStores, components: nextComps } : sys;
      });
      if (!found) errors.push(`remove target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "removed" });
      return nextSystems;
    }

    if (target.startsWith("screen:")) {
      const [screenId, regionId] = target.split("#");
      let found = false;
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextComps = sys.components.map((comp) => {
          if (!regionId) {
            if (!comp.screens.screens.some((s) => s.id === screenId)) return comp;
            found = true;
            sysChanged = true;
            return { ...comp, screens: { ...comp.screens, screens: comp.screens.screens.filter((s) => s.id !== screenId) } };
          }
          const sIdx = comp.screens.screens.findIndex((s) => s.id === screenId);
          if (sIdx === -1) return comp;
          const scr = comp.screens.screens[sIdx]!;
          const nextRegions = (scr.regions ?? []).filter((r) => r.id !== regionId);
          if (nextRegions.length === (scr.regions ?? []).length) return comp;
          found = true;
          sysChanged = true;
          const nextScreens = [...comp.screens.screens];
          nextScreens[sIdx] = { ...scr, regions: nextRegions };
          return { ...comp, screens: { ...comp.screens, screens: nextScreens } };
        });
        return sysChanged ? { ...sys, components: nextComps } : sys;
      });
      if (!found) errors.push(`remove target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "removed" });
      return nextSystems;
    }

    if (target.startsWith("message:")) {
      let found = false;
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextTopics = sys.topics.map((top) => {
          if (!(top.messages ?? []).some((m) => m.id === target)) return top;
          found = true;
          sysChanged = true;
          return { ...top, messages: (top.messages ?? []).filter((m) => m.id !== target) };
        });
        return sysChanged ? { ...sys, topics: nextTopics } : sys;
      });
      if (!found) errors.push(`remove target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "removed" });
      return nextSystems;
    }

    if (target.startsWith("subscription:") || target.startsWith("job:") || target.startsWith("interaction:")) {
      let found = false;
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextComps = sys.components.map((comp) => {
          if (target.startsWith("subscription:")) {
            if (!(comp.contracts.subscriptions ?? []).some((x) => x.id === target)) return comp;
            found = true;
            sysChanged = true;
            return { ...comp, contracts: { ...comp.contracts, subscriptions: (comp.contracts.subscriptions ?? []).filter((x) => x.id !== target) } };
          }
          if (target.startsWith("job:")) {
            if (!(comp.contracts.jobs ?? []).some((x) => x.id === target)) return comp;
            found = true;
            sysChanged = true;
            return { ...comp, contracts: { ...comp.contracts, jobs: (comp.contracts.jobs ?? []).filter((x) => x.id !== target) } };
          }
          if (!(comp.contracts.interactions ?? []).some((x) => x.id === target)) return comp;
          found = true;
          sysChanged = true;
          return { ...comp, contracts: { ...comp.contracts, interactions: (comp.contracts.interactions ?? []).filter((x) => x.id !== target) } };
        });
        return sysChanged ? { ...sys, components: nextComps } : sys;
      });
      if (!found) errors.push(`remove target not found: ${target}`);
      else diff.push({ entity_id: target, change_id: changeId, kind: "removed" });
      return nextSystems;
    }

    diff.push({ entity_id: target, change_id: changeId, kind: "removed" });
    return [...systems];
  }

  // 5. add
  if ("add" in op) {
    if (op.add === "field") {
      const schemaId = op.into;
      const field = op.value as unknown as SchemaField;
      const fieldKey = field.id ?? field.name;
      let found = false;
      const nextSystems = systems.map((sys) => {
        let changed = false;
        const nextStores = sys.stores.map((st) => {
          const recIdx = (st.records ?? []).findIndex((r) => r.id === schemaId);
          if (recIdx === -1) return st;
          found = true;
          changed = true;
          const nextRecords = [...(st.records ?? [])];
          const rec = nextRecords[recIdx]!;
          nextRecords[recIdx] = { ...rec, fields: [...rec.fields, field] };
          return { ...st, records: nextRecords };
        });
        const nextComps = sys.components.map((comp) => {
          const sIdx = (comp.contracts.schemas ?? []).findIndex((s) => s.id === schemaId);
          if (sIdx === -1) return comp;
          found = true;
          changed = true;
          const nextSchemas = [...(comp.contracts.schemas ?? [])];
          const sch = nextSchemas[sIdx]!;
          nextSchemas[sIdx] = { ...sch, fields: [...sch.fields, field] };
          return { ...comp, contracts: { ...comp.contracts, schemas: nextSchemas } };
        });
        return changed ? { ...sys, stores: nextStores, components: nextComps } : sys;
      });
      if (!found) errors.push(`add field target schema not found: ${schemaId}`);
      else diff.push({ entity_id: `${schemaId}#${fieldKey}`, change_id: changeId, kind: "added" });
      return nextSystems;
    }

    if (op.add === "endpoint") {
      const intoId = op.into;
      let found = false;
      let addedId = String(op.value.id ?? "");
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextComps = sys.components.map((comp) => {
          const compSlug = comp.id.replace(/^(?:service|app|module):/, "");
          const ifaces = comp.contracts.interfaces ?? [];
          if (intoId.startsWith("interface:")) {
            const iIdx = ifaces.findIndex((i) => i.id === intoId);
            if (iIdx === -1) return comp;
            found = true;
            sysChanged = true;
            const epRaw = op.value as unknown as EndpointDef;
            const ep: EndpointDef = { ...epRaw, id: qualifyId("endpoint", epRaw.id, compSlug) };
            addedId = ep.id;
            const nextIfaces = [...ifaces];
            nextIfaces[iIdx] = { ...nextIfaces[iIdx]!, entries: [...nextIfaces[iIdx]!.entries, ep] };
            return { ...comp, contracts: { ...comp.contracts, interfaces: nextIfaces } };
          }
          if (comp.id === intoId) {
            found = true;
            sysChanged = true;
            const epRaw = op.value as unknown as EndpointDef;
            const ep: EndpointDef = { ...epRaw, id: qualifyId("endpoint", epRaw.id, compSlug) };
            addedId = ep.id;
            if (ifaces.length > 0) {
              const nextIfaces = [...ifaces];
              nextIfaces[0] = { ...nextIfaces[0]!, entries: [...nextIfaces[0]!.entries, ep] };
              return { ...comp, contracts: { ...comp.contracts, interfaces: nextIfaces } };
            }
            return {
              ...comp,
              contracts: {
                ...comp.contracts,
                interfaces: [
                  {
                    id: qualifyId("interface", "default", compSlug),
                    kind: "rest" as const,
                    known_from: "implementation" as const,
                    entries: [ep],
                  },
                ],
              },
            };
          }
          return comp;
        });
        return sysChanged ? { ...sys, components: nextComps } : sys;
      });
      if (!found) errors.push(`add endpoint target not found: ${intoId}`);
      else diff.push({ entity_id: addedId || intoId, change_id: changeId, kind: "added" });
      return nextSystems;
    }

    if (op.add === "message") {
      const topicId = op.into;
      const topicSlug = topicId.replace(/^topic:/, "");
      const msgRaw = op.value as unknown as MessageDef;
      const msg: MessageDef = { ...msgRaw, id: qualifyId("message", msgRaw.id, topicSlug) };
      let found = false;
      const nextSystems = systems.map((sys) => {
        const tIdx = sys.topics.findIndex((t) => t.id === topicId);
        if (tIdx === -1) return sys;
        found = true;
        const nextTopics = [...sys.topics];
        const top = nextTopics[tIdx]!;
        nextTopics[tIdx] = { ...top, messages: [...(top.messages ?? []), msg] };
        return { ...sys, topics: nextTopics };
      });
      if (!found) errors.push(`add message target topic not found: ${topicId}`);
      else diff.push({ entity_id: msg.id, change_id: changeId, kind: "added" });
      return nextSystems;
    }

    if (op.add === "region") {
      const screenId = op.into;
      const region = op.value as unknown as ScreenRegion;
      let found = false;
      const nextSystems = systems.map((sys) => {
        let sysChanged = false;
        const nextComps = sys.components.map((comp) => {
          const sIdx = comp.screens.screens.findIndex((s) => s.id === screenId);
          if (sIdx === -1) return comp;
          found = true;
          sysChanged = true;
          const nextScreens = [...comp.screens.screens];
          const scr = nextScreens[sIdx]!;
          nextScreens[sIdx] = { ...scr, regions: [...(scr.regions ?? []), region] };
          return { ...comp, screens: { ...comp.screens, screens: nextScreens } };
        });
        return sysChanged ? { ...sys, components: nextComps } : sys;
      });
      if (!found) errors.push(`add region target screen not found: ${screenId}`);
      else diff.push({ entity_id: `${screenId}#${region.id}`, change_id: changeId, kind: "added" });
      return nextSystems;
    }

    if (
      op.add === "handler" ||
      op.add === "procedure" ||
      op.add === "subscription" ||
      op.add === "job" ||
      op.add === "interaction" ||
      op.add === "screen"
    ) {
      const compId = op.into;
      let found = false;
      let addedId = String(op.value.id ?? op.into);
      const nextSystems = systems.map((sys) => {
        const cIdx = sys.components.findIndex((c) => c.id === compId);
        if (cIdx === -1) return sys;
        found = true;
        const nextComps = [...sys.components];
        const comp: LoadedComponent = nextComps[cIdx]!;
        const compSlug = comp.id.replace(/^(?:service|app|module):/, "");
        if (op.add === "handler") {
          const raw = op.value as unknown as HandlerDef & { trigger?: string };
          const val: HandlerDef = {
            ...raw,
            id: qualifyId("handler", raw.id, compSlug),
            on: raw.on ?? raw.trigger ?? "",
          };
          addedId = val.id;
          nextComps[cIdx] = { ...comp, handlers: { ...comp.handlers, handlers: [...comp.handlers.handlers, val] } };
        } else if (op.add === "procedure") {
          const raw = op.value as unknown as ProcedureDef;
          const val: ProcedureDef = { ...raw, id: qualifyId("procedure", raw.id, compSlug) };
          addedId = val.id;
          nextComps[cIdx] = { ...comp, handlers: { ...comp.handlers, procedures: [...(comp.handlers.procedures ?? []), val] } };
        } else if (op.add === "subscription") {
          const raw = op.value as unknown as SubscriptionDef;
          const val: SubscriptionDef = { ...raw, id: qualifyId("subscription", raw.id, compSlug) };
          addedId = val.id;
          nextComps[cIdx] = { ...comp, contracts: { ...comp.contracts, subscriptions: [...(comp.contracts.subscriptions ?? []), val] } };
        } else if (op.add === "job") {
          const raw = op.value as unknown as JobDef;
          const val: JobDef = { ...raw, id: qualifyId("job", raw.id, compSlug) };
          addedId = val.id;
          nextComps[cIdx] = { ...comp, contracts: { ...comp.contracts, jobs: [...(comp.contracts.jobs ?? []), val] } };
        } else if (op.add === "interaction") {
          const raw = op.value as unknown as InteractionDef;
          const val: InteractionDef = { ...raw, id: qualifyId("interaction", raw.id, compSlug) };
          addedId = val.id;
          nextComps[cIdx] = { ...comp, contracts: { ...comp.contracts, interactions: [...(comp.contracts.interactions ?? []), val] } };
        } else {
          const raw = op.value as unknown as ScreenDef;
          const val: ScreenDef = { ...raw, id: qualifyId("screen", raw.id, compSlug) };
          addedId = val.id;
          nextComps[cIdx] = { ...comp, screens: { ...comp.screens, screens: [...comp.screens.screens, val] } };
        }
        return { ...sys, components: nextComps };
      });
      if (!found) errors.push(`add ${op.add} target component not found: ${compId}`);
      else diff.push({ entity_id: addedId, change_id: changeId, kind: "added" });
      return nextSystems;
    }

    diff.push({ entity_id: String(op.value.id ?? op.into), change_id: changeId, kind: "added" });
    return [...systems];
  }

  return [...systems];
}

/**
 * Copy-on-write plan overlay application:
 * - Resolves builds_on ancestors in topological order (skipping already-landed plans).
 * - Merges architecture/additions/ (new systems & flows for greenfield or hybrid builds).
 * - Applies surgical tree-aware ops from architecture/changes.yaml without deep-cloning untouched systems.
 */
export function applyPlan(space: SpaceModel, planId: string): PlanApplyResult {
  const planById = new Map(space.plans.map((p) => [p.id, p]));
  const targetPlan = planById.get(planId);
  if (!targetPlan) {
    return { before: space, after: space, diff: [], errors: [`Plan not found: ${planId}`] };
  }

  // Topological sort of builds_on ancestors (ignore landed ancestors!)
  const ordered: LoadedPlan[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const errors: string[] = [];

  const visit = (p: LoadedPlan) => {
    if (visited.has(p.id)) return;
    if (visiting.has(p.id)) {
      errors.push(`Circular builds_on dependency involving ${p.id}`);
      return;
    }
    visiting.add(p.id);
    for (const parentId of p.manifest.builds_on ?? []) {
      const parent = planById.get(parentId);
      if (!parent) {
        errors.push(`Plan ${p.id} builds_on missing plan ${parentId}`);
        continue;
      }
      if (parent.manifest.status === "landed") continue; // Ignore landed parents at apply time
      visit(parent);
    }
    visiting.delete(p.id);
    visited.add(p.id);
    ordered.push(p);
  };

  visit(targetPlan);

  let currentSystems = [...space.systems];
  let currentFlows = [...space.flows];
  let currentExternals = [...space.externals];
  let currentDomains = [...space.domains];
  let currentGlossary = [...space.glossary];
  let beforeModel: SpaceModel = space;
  const diff: DiffEntry[] = [];

  for (const p of ordered) {
    const isTarget = p.id === targetPlan.id;
    if (isTarget) {
      beforeModel = {
        ...space,
        systems: currentSystems,
        flows: currentFlows,
        externals: currentExternals,
        domains: currentDomains,
        glossary: currentGlossary,
      };
    }

    // Build entity -> change_id attribution map from PlanChange.adds
    const changeByAddedEntity = new Map<string, string>();
    for (const chg of p.changes.changes) {
      for (const addedId of chg.adds ?? []) {
        changeByAddedEntity.set(addedId, chg.id);
      }
    }
    const attrFor = (entityId: string) => changeByAddedEntity.get(entityId) ?? "additions";

    // Merge additions/systems (merging into existing system if sys.id already exists)
    for (const addedSys of p.additions_systems) {
      const existingIdx = currentSystems.findIndex((s) => s.id === addedSys.id);
      if (existingIdx !== -1) {
        const existing = currentSystems[existingIdx]!;
        const mergedSys: LoadedSystem = {
          ...existing,
          system: {
            ...existing.system,
            homes: { ...(existing.system.homes ?? {}), ...(addedSys.system.homes ?? {}) },
          },
          components: [...existing.components, ...addedSys.components],
          stores: [...existing.stores, ...addedSys.stores],
          topics: [...existing.topics, ...addedSys.topics],
        };
        currentSystems = [...currentSystems];
        currentSystems[existingIdx] = mergedSys;
        if (isTarget) {
          for (const c of addedSys.components) {
            diff.push({ entity_id: c.id, change_id: attrFor(c.id), kind: "added", detail: `New component ${c.id} in ${addedSys.id}` });
          }
          for (const st of addedSys.stores) {
            diff.push({ entity_id: st.id, change_id: attrFor(st.id), kind: "added", detail: `New store ${st.id} in ${addedSys.id}` });
          }
          for (const top of addedSys.topics) {
            diff.push({ entity_id: top.id, change_id: attrFor(top.id), kind: "added", detail: `New topic ${top.id} in ${addedSys.id}` });
          }
        }
      } else {
        currentSystems = [...currentSystems, addedSys];
        if (isTarget) {
          diff.push({ entity_id: addedSys.id, change_id: attrFor(addedSys.id), kind: "added", detail: `New system ${addedSys.id}` });
          for (const c of addedSys.components) {
            diff.push({ entity_id: c.id, change_id: attrFor(c.id), kind: "added", detail: `New component ${c.id}` });
          }
          for (const st of addedSys.stores) {
            diff.push({ entity_id: st.id, change_id: attrFor(st.id), kind: "added", detail: `New store ${st.id}` });
          }
          for (const top of addedSys.topics) {
            diff.push({ entity_id: top.id, change_id: attrFor(top.id), kind: "added", detail: `New topic ${top.id}` });
          }
        }
      }
    }
    for (const addedFlow of p.additions_flows) {
      currentFlows = [...currentFlows, addedFlow];
      if (isTarget) {
        diff.push({ entity_id: addedFlow.id, change_id: attrFor(addedFlow.id), kind: "added", detail: `New flow ${addedFlow.id}` });
      }
    }
    for (const addedExt of p.additions_externals) {
      const existingExtIdx = currentExternals.findIndex((e) => e.id === addedExt.id);
      if (existingExtIdx !== -1) {
        const existingExt = currentExternals[existingExtIdx]!;
        currentExternals = [...currentExternals];
        currentExternals[existingExtIdx] = {
          ...existingExt,
          contracts: {
            ...existingExt.contracts,
            interfaces: [...(existingExt.contracts.interfaces ?? []), ...(addedExt.contracts.interfaces ?? [])],
            schemas: [...(existingExt.contracts.schemas ?? []), ...(addedExt.contracts.schemas ?? [])],
          },
        };
      } else {
        currentExternals = [...currentExternals, addedExt];
      }
      if (isTarget) {
        diff.push({ entity_id: addedExt.id, change_id: attrFor(addedExt.id), kind: "added", detail: `New external ${addedExt.id}` });
      }
    }
    for (const addedDom of p.additions_domains) {
      if (!currentDomains.some((d) => d.id === addedDom.id)) {
        currentDomains = [...currentDomains, addedDom];
        if (isTarget) {
          diff.push({ entity_id: addedDom.id, change_id: attrFor(addedDom.id), kind: "added", detail: `New domain ${addedDom.id}` });
        }
      }
    }
    if (p.additions_glossary.length > 0) {
      currentGlossary = [...currentGlossary, ...p.additions_glossary];
    }

    // Apply surgical ops
    for (const chg of p.changes.changes) {
      for (const op of chg.ops ?? []) {
        currentSystems = applySingleOp(
          currentSystems,
          op,
          chg.id,
          isTarget ? diff : [],
          errors,
        );
      }
    }
  }

  const afterModel: SpaceModel = {
    ...space,
    systems: currentSystems,
    flows: currentFlows,
    externals: currentExternals,
    domains: currentDomains,
    glossary: currentGlossary,
  };

  return { before: beforeModel, after: afterModel, diff, errors };
}

const VOLATILE_LOCK_KEYS = new Set(["cites", "cite_base", "source_file"]);

function stripVolatileMeta(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripVolatileMeta);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (VOLATILE_LOCK_KEYS.has(k)) continue;
      out[k] = stripVolatileMeta(v);
    }
    return out;
  }
  return value;
}

function resolveTargetSnapshot(index: SpaceIndex, targetId: string): unknown | undefined {
  let raw: unknown | undefined;
  if (targetId.includes("#")) {
    const [baseId, childId] = targetId.split("#");
    const base = index.get(baseId!);
    if (!base) return undefined;
    if (base.kind === "handler" || base.kind === "procedure") {
      const flow = base.data as HandlerDef | ProcedureDef;
      raw = findStepById(flow.steps, childId!);
    } else {
      raw = base.data;
    }
  } else {
    raw = index.get(targetId)?.data;
  }
  return raw === undefined ? undefined : stripVolatileMeta(raw);
}

export function computeBaseLock(plan: LoadedPlan, beforeModel: SpaceModel): PlanBaseLockFile {
  const idx = buildIndex(beforeModel);
  const targets: Record<string, string> = {};
  const relies_on: Record<string, string> = {};

  for (const chg of plan.changes.changes) {
    for (const op of chg.ops ?? []) {
      const targetId =
        "modify" in op
          ? op.modify
          : "remove" in op
            ? op.remove
            : "insert_step" in op
              ? op.insert_step.into
              : "wrap_step" in op
                ? op.wrap_step.target
                : op.into;
      const snap = resolveTargetSnapshot(idx, targetId);
      if (snap !== undefined) {
        targets[targetId] = stableHash(snap);
      }
    }
  }

  for (const relId of plan.changes.relies_on ?? []) {
    const snap = resolveTargetSnapshot(idx, relId);
    if (snap !== undefined) {
      relies_on[relId] = stableHash(snap);
    }
  }

  return {
    schema_version: 1,
    locked_at: new Date().toISOString(),
    targets,
    relies_on,
  };
}

export function checkPlanDrift(plan: LoadedPlan, beforeModel: SpaceModel): PlanDriftReport {
  if (!plan.base_lock) {
    return { plan_id: plan.id, status: "clean_apply", items: [] };
  }

  const idx = buildIndex(beforeModel);
  const items: DriftItem[] = [];
  let worst: DriftSeverity = "clean_apply";
  const elevate = (next: DriftSeverity) => {
    const rank: Record<DriftSeverity, number> = { clean_apply: 0, semantic_drift: 1, hard_conflict: 2 };
    if (rank[next] > rank[worst]) worst = next;
  };

  const checkGroup = (group: Readonly<Record<string, string>>, role: DriftItem["role"]) => {
    for (const [id, lockedHash] of Object.entries(group)) {
      const snap = resolveTargetSnapshot(idx, id);
      if (snap === undefined) {
        elevate("hard_conflict");
        items.push({ target_id: id, role, status: "hard_conflict", detail: `Target ${id} was deleted or moved since base lock` });
      } else {
        const currentHash = stableHash(snap);
        if (currentHash !== lockedHash) {
          elevate("semantic_drift");
          items.push({ target_id: id, role, status: "semantic_drift", detail: `Target ${id} changed since base lock (${lockedHash} -> ${currentHash})` });
        }
      }
    }
  };

  checkGroup(plan.base_lock.targets, "modified_target");
  checkGroup(plan.base_lock.relies_on ?? {}, "relies_on");

  return { plan_id: plan.id, status: worst, items };
}
