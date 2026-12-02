import type { HandlerStep } from "@groundwork/schema";
import type { SpaceModel } from "./model.js";

export type StepBranchRole =
  | "root"
  | "then"
  | "else"
  | "loop_body"
  | "parallel_lane"
  | "try"
  | "catch"
  | "finally"
  | "transaction_body"
  | "retry_exhausted";

export type StepControlKind =
  | "action"
  | "if"
  | "dispatch"
  | "each"
  | "parallel"
  | "try"
  | "transaction"
  | "retry";

export type StepEffect =
  | { readonly kind: "read"; readonly schema_id: string; readonly store_id?: string }
  | { readonly kind: "write"; readonly schema_id: string; readonly store_id?: string }
  | { readonly kind: "call"; readonly endpoint_id: string; readonly instance?: string; readonly async?: boolean }
  | { readonly kind: "unresolved_call"; readonly target_hint: string; readonly gap_id: string }
  | { readonly kind: "publish"; readonly message_id: string; readonly async?: boolean }
  | { readonly kind: "run"; readonly procedure_id: string; readonly async?: boolean }
  | {
      readonly kind: "dispatch";
      readonly on: string;
      readonly cases: readonly { readonly match: string; readonly procedure_id: string }[];
    }
  | { readonly kind: "wait"; readonly condition: string }
  | { readonly kind: "return"; readonly value: string | number }
  | { readonly kind: "noop" };

export interface NormalizedStep {
  readonly id: string;
  readonly local_id: string;
  readonly owner_id: string;
  readonly owner_kind: "handler" | "procedure";
  readonly component_id: string;
  readonly system_id: string;
  readonly source_file: string;
  readonly cite_base?: string;
  readonly parent_id: string | null;
  readonly branch_role: StepBranchRole;
  readonly branch_label?: string;
  readonly depth: number;
  readonly order: number;
  readonly child_ids: readonly string[];
  readonly control: StepControlKind;
  /** Primary effect (first declared effect, or noop). */
  readonly effect: StepEffect;
  /** All declared effects on this step (empty only for noop steps). */
  readonly effects: readonly StepEffect[];
  readonly label: string;
  readonly when?: string;
  readonly causes?: string;
  readonly raw: HandlerStep;
}

export interface DuplicateStepId {
  readonly owner_id: string;
  readonly local_id: string;
  readonly source_file: string;
}

export interface MalformedStep {
  readonly step_id: string;
  readonly owner_id: string;
  readonly component_id: string;
  readonly source_file: string;
  readonly reason: string;
}

export interface StepGraph {
  readonly byId: ReadonlyMap<string, NormalizedStep>;
  readonly byOwner: ReadonlyMap<string, readonly NormalizedStep[]>;
  readonly byComponent: ReadonlyMap<string, readonly NormalizedStep[]>;
  readonly byEffectKind: ReadonlyMap<StepEffect["kind"], readonly NormalizedStep[]>;
  /** Inverted index: procedure_id -> calling step_ids (includes BOTH run: and dispatch.cases[].run) + pipeline interface IDs */
  readonly procedureCallers: ReadonlyMap<string, readonly string[]>;
  /** Procedures transitively reachable from real handlers or interface pipelines */
  readonly reachableProcedures: ReadonlySet<string>;
  readonly duplicateStepIds: readonly DuplicateStepId[];
  readonly malformedSteps: readonly MalformedStep[];
}

function resolveStoreId(
  explicitStore: string | undefined,
  schemaId: string,
  storeOfSchema: ReadonlyMap<string, string>,
  knownStores: ReadonlySet<string>,
): string | undefined {
  if (explicitStore) return explicitStore;
  const fromMap = storeOfSchema.get(schemaId);
  if (fromMap) return fromMap;
  if (schemaId.startsWith("store:")) return schemaId;
  if (schemaId.startsWith("schema:") || schemaId.startsWith("record:")) {
    const prefix = schemaId.startsWith("schema:") ? "schema:" : "record:";
    const slug = schemaId.slice(prefix.length).split("/")[0];
    if (slug) {
      const candidate = `store:${slug}`;
      if (knownStores.has(candidate)) return candidate;
    }
  }
  return undefined;
}

function classifyStep(
  step: HandlerStep,
  storeOfSchema: ReadonlyMap<string, string>,
  knownStores: ReadonlySet<string>,
): { control: StepControlKind; effect: StepEffect; effects: readonly StepEffect[]; issues: string[] } {
  const issues: string[] = [];

  const controls: StepControlKind[] = [];
  if (step.if !== undefined || step.then || step.else) controls.push("if");
  if (step.dispatch) controls.push("dispatch");
  if (step.each !== undefined) controls.push("each");
  if (step.parallel) controls.push("parallel");
  if (step.try || step.catch || step.finally) controls.push("try");
  if (step.transaction) controls.push("transaction");
  if (step.retry) controls.push("retry");
  if (controls.length > 1) {
    issues.push(`Multiple control structures on step '${step.id}': ${controls.join(", ")}`);
  }
  const control: StepControlKind = controls[0] ?? "action";

  const effects: StepEffect[] = [];
  if (step.read) {
    effects.push({
      kind: "read",
      schema_id: step.read,
      store_id: resolveStoreId(step.from, step.read, storeOfSchema, knownStores),
    });
  }
  if (step.write) {
    effects.push({
      kind: "write",
      schema_id: step.write,
      store_id: resolveStoreId(step.to, step.write, storeOfSchema, knownStores),
    });
  }
  if (step.call) {
    effects.push({
      kind: "call",
      endpoint_id: step.call,
      ...(step.instance ? { instance: step.instance } : {}),
      ...(step.async ? { async: true } : {}),
    });
  }
  if (step.unresolved_call) {
    effects.push({
      kind: "unresolved_call",
      target_hint: step.unresolved_call.target_hint,
      gap_id: step.unresolved_call.gap_id,
    });
  }
  if (step.publish) {
    effects.push({ kind: "publish", message_id: step.publish, ...(step.async ? { async: true } : {}) });
  }
  if (step.run) {
    effects.push({ kind: "run", procedure_id: step.run, ...(step.async ? { async: true } : {}) });
  }
  if (step.dispatch) {
    effects.push({
      kind: "dispatch",
      on: step.dispatch.on,
      cases: step.dispatch.cases.map((c) => ({ match: c.match, procedure_id: c.run })),
    });
  }
  if (step.wait) {
    effects.push({ kind: "wait", condition: step.wait });
  }
  if (step.return !== undefined) {
    effects.push({ kind: "return", value: step.return });
  }

  if (effects.length > 1) {
    issues.push(`Multiple effects on step '${step.id}': ${effects.map((e) => e.kind).join(", ")}`);
  }

  return {
    control,
    effect: effects[0] ?? { kind: "noop" },
    effects,
    issues,
  };
}

/**
 * Single-pass flattener for all handlers and procedures in a SpaceModel.
 * Replaces all duplicated `walkSteps` / `collectStepIds` functions across `@groundwork/core`,
 * fixes `dispatch.cases[].run` procedure reachability, and resolves `schema:` -> `store:`.
 */
export function buildStepGraph(model: SpaceModel): StepGraph {
  const storeOfSchema = new Map<string, string>();
  const knownStores = new Set<string>();
  for (const st of model.unassigned_stores) {
    knownStores.add(st.id);
    for (const rec of st.records ?? []) {
      storeOfSchema.set(rec.id, st.id);
    }
  }
  for (const sys of model.systems) {
    for (const st of sys.stores) {
      knownStores.add(st.id);
      for (const rec of st.records ?? []) {
        storeOfSchema.set(rec.id, st.id);
      }
    }
  }

  const byId = new Map<string, NormalizedStep>();
  const byOwner = new Map<string, NormalizedStep[]>();
  const byComponent = new Map<string, NormalizedStep[]>();
  const byEffectKind = new Map<StepEffect["kind"], NormalizedStep[]>();
  const procedureCallers = new Map<string, string[]>();
  const duplicateStepIds: DuplicateStepId[] = [];
  const malformedSteps: MalformedStep[] = [];

  const addCaller = (procId: string, callerId: string) => {
    let list = procedureCallers.get(procId);
    if (!list) {
      list = [];
      procedureCallers.set(procId, list);
    }
    list.push(callerId);
  };

  // Seed procedureCallers from interface middleware pipelines
  const pipelineSeedProcs = new Set<string>();
  for (const sys of model.systems) {
    for (const comp of sys.components) {
      for (const iface of comp.contracts.interfaces ?? []) {
        for (const procId of iface.pipeline ?? []) {
          addCaller(procId, iface.id);
          pipelineSeedProcs.add(procId);
        }
      }
    }
  }

  const indexOwner = (
    ownerKind: "handler" | "procedure",
    ownerId: string,
    componentId: string,
    systemId: string,
    sourceFile: string,
    citeBase: string | undefined,
    rootSteps: readonly HandlerStep[],
  ) => {
    const ownerList: NormalizedStep[] = [];
    byOwner.set(ownerId, ownerList);
    let compList = byComponent.get(componentId);
    if (!compList) {
      compList = [];
      byComponent.set(componentId, compList);
    }

    const seenLocalIds = new Set<string>();
    const reportedDups = new Set<string>();
    let order = 0;

    const visit = (
      steps: readonly HandlerStep[],
      parentId: string | null,
      branchRole: StepBranchRole,
      branchLabel: string | undefined,
      depth: number,
    ): string[] => {
      const siblingIds: string[] = [];
      for (const raw of steps) {
        if (seenLocalIds.has(raw.id) && !reportedDups.has(raw.id)) {
          reportedDups.add(raw.id);
          duplicateStepIds.push({ owner_id: ownerId, local_id: raw.id, source_file: sourceFile });
        }
        seenLocalIds.add(raw.id);

        const stepId = `${ownerId}#${raw.id}`;
        siblingIds.push(stepId);
        const myOrder = order++;

        const { control, effect, effects, issues } = classifyStep(raw, storeOfSchema, knownStores);
        for (const reason of issues) {
          malformedSteps.push({
            step_id: stepId,
            owner_id: ownerId,
            component_id: componentId,
            source_file: sourceFile,
            reason,
          });
        }

        const childIds: string[] = [];
        const placeholderIndex = ownerList.length;

        // Reserve slot so preorder DFS order matches array order
        ownerList.push(undefined as unknown as NormalizedStep);

        if (raw.then) childIds.push(...visit(raw.then, stepId, "then", raw.if, depth + 1));
        if (raw.else) childIds.push(...visit(raw.else, stepId, "else", raw.if, depth + 1));
        if (raw.steps) {
          const role: StepBranchRole = raw.transaction ? "transaction_body" : "loop_body";
          childIds.push(...visit(raw.steps, stepId, role, raw.each, depth + 1));
        }
        if (raw.try) childIds.push(...visit(raw.try, stepId, "try", undefined, depth + 1));
        if (raw.catch) childIds.push(...visit(raw.catch, stepId, "catch", undefined, depth + 1));
        if (raw.finally) childIds.push(...visit(raw.finally, stepId, "finally", undefined, depth + 1));
        if (raw.retry?.exhausted) {
          childIds.push(...visit(raw.retry.exhausted, stepId, "retry_exhausted", raw.retry.until, depth + 1));
        }
        if (raw.parallel) {
          for (const lane of raw.parallel) {
            childIds.push(...visit(lane.steps, stepId, "parallel_lane", lane.lane, depth + 1));
          }
        }

        const normalized: NormalizedStep = {
          id: stepId,
          local_id: raw.id,
          owner_id: ownerId,
          owner_kind: ownerKind,
          component_id: componentId,
          system_id: systemId,
          source_file: sourceFile,
          ...(citeBase ? { cite_base: citeBase } : {}),
          parent_id: parentId,
          branch_role: branchRole,
          ...(branchLabel ? { branch_label: branchLabel } : {}),
          depth,
          order: myOrder,
          child_ids: childIds,
          control,
          effect,
          effects,
          label: raw.say ?? raw.does ?? raw.id,
          ...(raw.when ? { when: raw.when } : {}),
          ...(raw.causes ? { causes: raw.causes } : {}),
          raw,
        };

        ownerList[placeholderIndex] = normalized;
        if (!byId.has(stepId)) byId.set(stepId, normalized);
        compList!.push(normalized);

        const indexedEffects = effects.length > 0 ? effects : [effect];
        for (const eff of indexedEffects) {
          let effList = byEffectKind.get(eff.kind);
          if (!effList) {
            effList = [];
            byEffectKind.set(eff.kind, effList);
          }
          if (!effList.includes(normalized)) effList.push(normalized);

          if (eff.kind === "run") {
            addCaller(eff.procedure_id, stepId);
          } else if (eff.kind === "dispatch") {
            for (const c of eff.cases) {
              addCaller(c.procedure_id, stepId);
            }
          }
        }
      }
      return siblingIds;
    };

    visit(rootSteps, null, "root", undefined, 0);
  };

  for (const sys of model.systems) {
    for (const comp of sys.components) {
      for (const proc of comp.handlers.procedures ?? []) {
        indexOwner(
          "procedure",
          proc.id,
          comp.id,
          sys.id,
          proc.source_file ?? `systems/${sys.slug}/components/${comp.slug}/handlers.yaml`,
          proc.cite_base,
          proc.steps,
        );
      }
      for (const h of comp.handlers.handlers) {
        indexOwner(
          "handler",
          h.id,
          comp.id,
          sys.id,
          h.source_file ?? `systems/${sys.slug}/components/${comp.slug}/handlers.yaml`,
          h.cite_base,
          h.steps,
        );
      }
    }
  }

  // Compute transitive procedure reachability from real handlers + interface pipelines
  const reachableProcedures = new Set<string>();
  const queue: string[] = [];

  for (const procId of pipelineSeedProcs) {
    if (!reachableProcedures.has(procId)) {
      reachableProcedures.add(procId);
      queue.push(procId);
    }
  }

  const enqueueStepProcs = (step: NormalizedStep) => {
    for (const eff of step.effects) {
      if (eff.kind === "run") {
        if (!reachableProcedures.has(eff.procedure_id)) {
          reachableProcedures.add(eff.procedure_id);
          queue.push(eff.procedure_id);
        }
      } else if (eff.kind === "dispatch") {
        for (const c of eff.cases) {
          if (!reachableProcedures.has(c.procedure_id)) {
            reachableProcedures.add(c.procedure_id);
            queue.push(c.procedure_id);
          }
        }
      }
    }
  };

  for (const [ownerId, steps] of byOwner.entries()) {
    if (!ownerId.startsWith("handler:")) continue;
    for (const step of steps) {
      enqueueStepProcs(step);
    }
  }

  while (queue.length > 0) {
    const procId = queue.shift()!;
    const steps = byOwner.get(procId) ?? [];
    for (const step of steps) {
      enqueueStepProcs(step);
    }
  }

  return {
    byId,
    byOwner,
    byComponent,
    byEffectKind,
    procedureCallers,
    reachableProcedures,
    duplicateStepIds,
    malformedSteps,
  };
}
