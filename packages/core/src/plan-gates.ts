import fs from "node:fs";
import path from "node:path";
import type { EndpointDef, PlanGate, SchemaDef, ScreenDef } from "@groundwork/schema";
import { buildIndex } from "./index-builder.js";
import type { LoadedPlan, SpaceModel } from "./model.js";
import { applyPlan, checkPlanDrift } from "./plan-apply.js";

export interface GateViolation {
  readonly gate: string;
  readonly severity: "error" | "warning";
  readonly entity_id?: string;
  readonly message: string;
}

export interface PlanGateReport {
  readonly plan_id: string;
  readonly target_gate: PlanGate;
  readonly passed: boolean;
  readonly violations: readonly GateViolation[];
}

export type ReconcileStatus = "landed_as_planned" | "landed_differently" | "not_found";

export interface ChangeReconciliation {
  readonly change_id: string;
  readonly status: ReconcileStatus;
  readonly details: readonly string[];
}

export interface PlanReconciliationReport {
  readonly plan_id: string;
  readonly changes: readonly ChangeReconciliation[];
}

function detectCycles(nodes: readonly string[], edges: ReadonlyMap<string, readonly string[]>): string[] {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const cycles: string[] = [];

  const dfs = (n: string, trail: string[]) => {
    if (visited.has(n)) return;
    if (visiting.has(n)) {
      cycles.push([...trail, n].join(" -> "));
      return;
    }
    visiting.add(n);
    for (const next of edges.get(n) ?? []) {
      dfs(next, [...trail, n]);
    }
    visiting.delete(n);
    visited.add(n);
  };

  for (const n of nodes) dfs(n, []);
  return cycles;
}

export function evaluatePlanGates(
  space: SpaceModel,
  plan: LoadedPlan,
  targetGate: PlanGate = "ready",
  options?: { readonly milestone?: string },
): PlanGateReport {
  const violations: GateViolation[] = [];
  const applied = applyPlan(space, plan.id);
  for (const err of applied.errors) {
    violations.push({ gate: "architecture_apply", severity: "error", message: err });
  }

  const beforeIndex = buildIndex(applied.before);
  const beforeProblemKeys = new Set(
    beforeIndex.problems.map((p) => `${p.code}|${p.entity_id ?? ""}|${p.message}`),
  );
  const afterIndex = buildIndex(applied.after);

  // Surface critical afterModel referential/integrity problems introduced by this plan
  for (const prob of afterIndex.problems) {
    if (prob.severity !== "error") continue;
    const key = `${prob.code}|${prob.entity_id ?? ""}|${prob.message}`;
    if (beforeProblemKeys.has(key)) continue;
    // Allow hud/overlay/viewport screens or non-web desktop/game apps to omit screen-load handlers
    if (prob.code === "missing_handler" && prob.entity_id?.startsWith("screen:")) {
      const scrEnt = afterIndex.get(prob.entity_id);
      const scr = scrEnt?.data as ScreenDef | undefined;
      if (scr && (scr.kind === "hud" || scr.kind === "overlay" || scr.kind === "viewport")) continue;
    }
    violations.push({
      gate: "after_model_integrity",
      severity: targetGate === "ready" || targetGate === "executing" ? "error" : "warning",
      ...(prob.entity_id ? { entity_id: prob.entity_id } : {}),
      message: `${prob.code}: ${prob.message}`,
    });
  }

  // Static security boundary check on endpoints with explicit audience
  for (const sys of applied.after.systems) {
    for (const comp of sys.components) {
      for (const iface of comp.contracts.interfaces ?? []) {
        for (const ep of iface.entries) {
          if (!ep.audience || ep.audience.length === 0 || !ep.response || ep.response === "none") continue;
          const respEnt = afterIndex.get(ep.response);
          const respSchema = respEnt?.data as SchemaDef | undefined;
          if (!respSchema?.fields) continue;
          for (const field of respSchema.fields) {
            const fieldAudience = field.audience;
            const restrictedAudience =
              fieldAudience && fieldAudience.length > 0 && !ep.audience.every((a) => fieldAudience.includes(a));
            const secretOnPublicOrRestricted = field.sensitivity === "secret" && (!fieldAudience || restrictedAudience);
            if (secretOnPublicOrRestricted || restrictedAudience) {
              violations.push({
                gate: "security_boundary",
                severity: "error",
                entity_id: `${ep.response}#${field.id ?? field.name}`,
                message: `Endpoint ${ep.id} (audience: ${ep.audience.join(", ")}) returns restricted field '${field.name}' on ${ep.response}`,
              });
            }
          }
        }
      }
    }
  }

  const drift = checkPlanDrift(plan, applied.before);
  if (drift.status === "hard_conflict") {
    for (const item of drift.items.filter((i) => i.status === "hard_conflict")) {
      violations.push({ gate: "drift", severity: "error", entity_id: item.target_id, message: item.detail });
    }
  } else if (drift.status === "semantic_drift") {
    for (const item of drift.items.filter((i) => i.status === "semantic_drift")) {
      violations.push({
        gate: "drift",
        severity: targetGate === "ready" ? "error" : "warning",
        entity_id: item.target_id,
        message: item.detail,
      });
    }
  }

  // Gate 1: Design applicability vs touched screens
  const touchedScreens = new Set<string>();
  for (const d of applied.diff) {
    if (d.entity_id.startsWith("screen:")) touchedScreens.add(d.entity_id.split("#")[0]!);
  }
  for (const addedSys of plan.additions_systems) {
    for (const c of addedSys.components) {
      for (const s of c.screens.screens) touchedScreens.add(s.id);
    }
  }
  if (!plan.manifest.pillars.design.applicable && touchedScreens.size > 0) {
    violations.push({
      gate: "design_pillar",
      severity: "error",
      message: `Design pillar is marked applicable: false, but plan adds/modifies screens: ${[...touchedScreens].join(", ")}`,
    });
  }

  // Gate 2: Design prototype, artifacts & architecture bindings check
  if (plan.manifest.pillars.design.applicable && plan.design) {
    const designScreens = plan.design.screens ?? [];
    const designArtifacts = plan.design.artifacts ?? [];
    const coveredScreens = new Set(designScreens.map((s) => s.screen));
    for (const scrId of touchedScreens) {
      const scrEnt = afterIndex.get(scrId);
      const scr = scrEnt?.data as ScreenDef | undefined;
      // Non-HTML HUD/overlay/viewport screens may be covered by visual artifacts instead of HTML prototypes
      if (scr && (scr.kind === "hud" || scr.kind === "overlay" || scr.kind === "viewport") && designArtifacts.length > 0) {
        continue;
      }
      if (!coveredScreens.has(scrId)) {
        violations.push({
          gate: "design_binding",
          severity: targetGate === "ready" ? "error" : "warning",
          entity_id: scrId,
          message: `Touched screen ${scrId} has no prototype spec in design/design.yaml`,
        });
      }
    }
    const designDir = path.dirname(path.resolve(plan.dir, plan.manifest.pillars.design.file));

    // Validate design-system tokens_patch, code-cited source, and explorations lock-in
    if (plan.design.design_system === "code-cited" && !plan.design.design_system_source) {
      violations.push({
        gate: "design_binding",
        severity: targetGate === "ready" ? "error" : "warning",
        message: "design_system is 'code-cited' but design_system_source citation is missing",
      });
    }
    if (plan.design.tokens_patch) {
      const patchPath = path.resolve(designDir, plan.design.tokens_patch);
      if (!fs.existsSync(patchPath)) {
        violations.push({
          gate: "design_binding",
          severity: "error",
          message: `Design tokens_patch file does not exist: ${plan.design.tokens_patch}`,
        });
      } else {
        try {
          JSON.parse(fs.readFileSync(patchPath, "utf8"));
        } catch {
          violations.push({
            gate: "design_binding",
            severity: "error",
            message: `Design tokens_patch is not valid JSON: ${plan.design.tokens_patch}`,
          });
        }
      }
    }
    if ((plan.design.explorations?.length ?? 0) > 0) {
      for (const exp of plan.design.explorations ?? []) {
        const prevPath = path.resolve(designDir, exp.preview);
        if (!fs.existsSync(prevPath)) {
          violations.push({
            gate: "design_binding",
            severity: "error",
            entity_id: exp.id,
            message: `Design exploration preview file does not exist: ${exp.preview}`,
          });
        }
      }
      if (targetGate === "ready" && !plan.design.locked_direction) {
        violations.push({
          gate: "design_binding",
          severity: "error",
          message: "Plan has design explorations[] but locked_direction is not set (required for gate: ready)",
        });
      }
    }

    for (const art of designArtifacts) {
      const artPath = path.resolve(designDir, art.path);
      if (!fs.existsSync(artPath)) {
        violations.push({
          gate: "design_binding",
          severity: "error",
          entity_id: art.id,
          message: `Design artifact file does not exist: ${art.path}`,
        });
      }
    }
    for (const scrSpec of designScreens) {
      const protoPath = path.resolve(designDir, scrSpec.prototype);
      if (!fs.existsSync(protoPath)) {
        violations.push({
          gate: "design_binding",
          severity: "error",
          entity_id: scrSpec.screen,
          message: `Prototype file does not exist: ${scrSpec.prototype}`,
        });
      }
      if (scrSpec.baseline) {
        const basePath = path.resolve(designDir, scrSpec.baseline);
        if (!fs.existsSync(basePath)) {
          violations.push({
            gate: "design_binding",
            severity: "error",
            entity_id: scrSpec.screen,
            message: `Baseline file does not exist: ${scrSpec.baseline}`,
          });
        }
      }
      const stateIds = new Set(scrSpec.states.map((st) => st.id));
      if (!stateIds.has("default")) {
        violations.push({
          gate: "design_binding",
          severity: targetGate === "ready" ? "error" : "warning",
          entity_id: scrSpec.screen,
          message: `Screen ${scrSpec.screen} prototype is missing a 'default' state`,
        });
      }
      // Async state-matrix advisory check: screens calling endpoints or reading data should cover loading + error (or waive)
      const hasAsyncBindings = (scrSpec.bindings ?? []).some((b) => Boolean(b.calls) || (b.reads?.length ?? 0) > 0);
      if (hasAsyncBindings && !scrSpec.states_waived_reason) {
        const hasLoading = [...stateIds].some((id) => id.includes("loading") || id.includes("pending") || id.includes("stream"));
        const hasError = [...stateIds].some((id) => id.includes("error") || id.includes("fail") || id.includes("409") || id.includes("offline"));
        if (!hasLoading || !hasError) {
          violations.push({
            gate: "design_binding",
            severity: "warning",
            entity_id: scrSpec.screen,
            message: `Screen ${scrSpec.screen} has async bindings but is missing ${[!hasLoading ? "loading" : "", !hasError ? "error" : ""].filter(Boolean).join(" and ")} state(s) (or set states_waived_reason)`,
          });
        }
      }
      const scrEnt = afterIndex.get(scrSpec.screen);
      const scrDef = scrEnt?.data as ScreenDef | undefined;
      for (const b of scrSpec.bindings ?? []) {
        if (b.region && b.region.includes("#")) {
          const [regScreenId, regId] = b.region.split("#");
          const regScrEnt = afterIndex.get(regScreenId!);
          const regScr = regScrEnt?.data as ScreenDef | undefined;
          if (!regScr || !(regScr.regions ?? []).some((r) => r.id === regId)) {
            violations.push({
              gate: "design_binding",
              severity: "error",
              entity_id: b.region,
              message: `Design binding references unknown screen region in afterModel: ${b.region}`,
            });
          }
        }
        if (b.calls) {
          const epEnt = afterIndex.get(b.calls);
          if (!epEnt) {
            violations.push({
              gate: "design_binding",
              severity: "error",
              entity_id: b.calls,
              message: `Design binding calls unknown endpoint in afterModel: ${b.calls}`,
            });
          } else if (scrDef?.audience && scrDef.audience.length > 0) {
            const ep = epEnt.data as EndpointDef | undefined;
            if (ep?.audience && ep.audience.length > 0 && !scrDef.audience.every((a) => ep.audience!.includes(a))) {
              violations.push({
                gate: "security_boundary",
                severity: "error",
                entity_id: b.calls,
                message: `Screen ${scrSpec.screen} (audience: ${scrDef.audience.join(", ")}) calls endpoint ${b.calls} restricted to audience: ${ep.audience.join(", ")}`,
              });
            }
          }
        }
        for (const r of b.reads ?? []) {
          const [baseSchema, fieldKey] = r.split("#");
          const schEnt = afterIndex.get(baseSchema!);
          if (!schEnt) {
            violations.push({
              gate: "design_binding",
              severity: "error",
              entity_id: r,
              message: `Design binding reads unknown schema in afterModel: ${r}`,
            });
            continue;
          }
          const sch = schEnt.data as SchemaDef | undefined;
          if (fieldKey && sch?.fields) {
            const matchedField = sch.fields.find((f) => (f.id ?? f.name) === fieldKey || f.name === fieldKey);
            if (!matchedField) {
              violations.push({
                gate: "design_binding",
                severity: "error",
                entity_id: r,
                message: `Design binding reads unknown field '${fieldKey}' on schema ${baseSchema}`,
              });
            } else if (scrDef?.audience && scrDef.audience.length > 0) {
              const fAud = matchedField.audience;
              const restricted = fAud && fAud.length > 0 && !scrDef.audience.every((a) => fAud.includes(a));
              if ((matchedField.sensitivity === "secret" && (!fAud || restricted)) || restricted) {
                violations.push({
                  gate: "security_boundary",
                  severity: "error",
                  entity_id: r,
                  message: `Screen ${scrSpec.screen} (audience: ${scrDef.audience.join(", ")}) reads restricted field ${r}`,
                });
              }
            }
          }
        }
      }
    }
  }

  // Gate 3: Execution coverage + DAG acyclicity + valid targets
  const changeIds = new Set(plan.changes.changes.map((c) => c.id));
  const implementedChanges = new Set<string>();
  const wiIds = plan.execution.work_items.map((w) => w.id);
  const wiIdSet = new Set(wiIds);
  const wiEdges = new Map<string, string[]>();
  const milestoneIds = new Set(plan.execution.milestones.map((m) => m.id));
  const declaredRepos = new Set(Object.keys(space.config.repos ?? {}));
  const declaredOrgs = new Set((space.config.organisations ?? []).map((o) => o.id));

  for (const wi of plan.execution.work_items) {
    if (!milestoneIds.has(wi.milestone)) {
      violations.push({
        gate: "execution_coverage",
        severity: "error",
        entity_id: wi.id,
        message: `Work item ${wi.id} references unknown milestone ${wi.milestone}`,
      });
    }
    if ((wi.implements?.length ?? 0) === 0) {
      violations.push({
        gate: "execution_coverage",
        severity: targetGate === "ready" ? "error" : "warning",
        entity_id: wi.id,
        message: `Orphan work item ${wi.id} does not implement any change`,
      });
    }
    for (const chgId of wi.implements ?? []) {
      implementedChanges.add(chgId);
      if (!changeIds.has(chgId)) {
        violations.push({
          gate: "execution_coverage",
          severity: "error",
          entity_id: wi.id,
          message: `Work item ${wi.id} implements unknown change ${chgId}`,
        });
      }
    }
    if ("repo" in wi.target && declaredRepos.size > 0 && !declaredRepos.has(wi.target.repo)) {
      violations.push({
        gate: "execution_coverage",
        severity: "error",
        entity_id: wi.id,
        message: `Work item ${wi.id} targets undeclared repo '${wi.target.repo}'`,
      });
    }
    if ("external" in wi.target && declaredOrgs.size > 0 && !declaredOrgs.has(wi.target.external)) {
      violations.push({
        gate: "execution_coverage",
        severity: "warning",
        entity_id: wi.id,
        message: `Work item ${wi.id} targets undeclared external organisation '${wi.target.external}'`,
      });
    }
    const localDeps: string[] = [];
    for (const dep of wi.depends_on ?? []) {
      if (wiIdSet.has(dep)) {
        localDeps.push(dep);
      } else {
        violations.push({
          gate: "execution_dag",
          severity: "error",
          entity_id: wi.id,
          message: `Work item ${wi.id} depends_on unknown work item ${dep}`,
        });
      }
    }
    wiEdges.set(wi.id, localDeps);
  }

  // Validate milestone.after references and cycles
  const msIds = plan.execution.milestones.map((m) => m.id);
  const msEdges = new Map<string, string[]>();
  for (const ms of plan.execution.milestones) {
    const validAfter: string[] = [];
    for (const dep of ms.after ?? []) {
      if (milestoneIds.has(dep)) {
        validAfter.push(dep);
      } else {
        violations.push({
          gate: "execution_dag",
          severity: "error",
          entity_id: ms.id,
          message: `Milestone ${ms.id} references unknown 'after' milestone ${dep}`,
        });
      }
    }
    msEdges.set(ms.id, validAfter);
  }
  for (const cycle of detectCycles(msIds, msEdges)) {
    violations.push({
      gate: "execution_dag",
      severity: "error",
      message: `Circular milestone dependency detected: ${cycle}`,
    });
  }

  for (const chg of plan.changes.changes) {
    if (!implementedChanges.has(chg.id)) {
      violations.push({
        gate: "execution_coverage",
        severity: targetGate === "ready" ? "error" : "warning",
        entity_id: chg.id,
        message: `Change ${chg.id} is not implemented by any work item`,
      });
    }
  }

  const wiCycles = detectCycles(wiIds, wiEdges);
  for (const cycle of wiCycles) {
    violations.push({
      gate: "execution_dag",
      severity: "error",
      message: `Circular work_item dependency detected: ${cycle}`,
    });
  }

  // Parallel ownership conflict check across same-wave work items (when DAG is acyclic)
  if (wiCycles.length === 0) {
    const waveCache = new Map<string, number>();
    const computeWave = (id: string): number => {
      const cached = waveCache.get(id);
      if (cached !== undefined) return cached;
      const deps = wiEdges.get(id) ?? [];
      const w = deps.length === 0 ? 0 : Math.max(...deps.map(computeWave)) + 1;
      waveCache.set(id, w);
      return w;
    };
    const byWave = new Map<number, typeof plan.execution.work_items[number][]>();
    for (const wi of plan.execution.work_items) {
      const w = computeWave(wi.id);
      const list = byWave.get(w) ?? [];
      list.push(wi);
      byWave.set(w, list);
    }
    for (const [wave, items] of byWave.entries()) {
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i]!;
          const b = items[j]!;
          if (!a.owns?.length || !b.owns?.length) continue;
          const overlap = a.owns.filter((o) => b.owns!.includes(o));
          if (overlap.length > 0) {
            violations.push({
              gate: "execution_ownership",
              severity: "warning",
              entity_id: a.id,
              message: `Parallel work items ${a.id} and ${b.id} in Wave ${wave} share overlapping ownership: ${overlap.join(", ")}`,
            });
          }
        }
      }
    }
  }

  // Gate 4: Proof coverage (every change & requirement proven by >=1 test)
  const provenTargets = new Set<string>();
  const testById = new Map(plan.proof.tests.map((t) => [t.id, t]));
  for (const t of plan.proof.tests) {
    for (const target of t.proves) provenTargets.add(target);
  }

  for (const chg of plan.changes.changes) {
    if (!provenTargets.has(chg.id)) {
      violations.push({
        gate: "proof_coverage",
        severity: targetGate === "ready" ? "error" : "warning",
        entity_id: chg.id,
        message: `Change ${chg.id} has no proving test in proof/proof.yaml`,
      });
    }
    for (const req of chg.requires ?? []) {
      if (!provenTargets.has(req.id)) {
        violations.push({
          gate: "proof_coverage",
          severity: targetGate === "ready" ? "error" : "warning",
          entity_id: req.id,
          message: `Requirement ${req.id} has no proving test in proof/proof.yaml`,
        });
      }
    }
  }

  for (const wi of plan.execution.work_items) {
    if ((wi.verified_by?.length ?? 0) === 0 && !wi.verification_none_reason) {
      violations.push({
        gate: "proof_coverage",
        severity: targetGate === "ready" ? "error" : "warning",
        entity_id: wi.id,
        message: `Work item ${wi.id} has no verified_by test (and no verification_none_reason)`,
      });
    }
    for (const tid of wi.verified_by ?? []) {
      if (!testById.has(tid)) {
        violations.push({
          gate: "proof_coverage",
          severity: "error",
          entity_id: wi.id,
          message: `Work item ${wi.id} references unknown test ${tid}`,
        });
      }
    }
  }

  // Gate 5: Open blocking questions at ready gate (supports phased milestone blockers)
  if (targetGate === "ready" || targetGate === "executing") {
    for (const q of plan.manifest.questions ?? []) {
      if (q.status !== "open") continue;
      if ((q.blocks?.length ?? 0) > 0) {
        violations.push({
          gate: "open_questions",
          severity: "error",
          entity_id: q.id,
          message: `Open blocking question ${q.id} blocks: ${q.blocks!.join(", ")}`,
        });
      } else if ((q.blocks_milestone?.length ?? 0) > 0) {
        const blocksTargetMs = Boolean(options?.milestone && q.blocks_milestone!.includes(options.milestone));
        violations.push({
          gate: "open_questions",
          severity: blocksTargetMs ? "error" : "warning",
          entity_id: q.id,
          message: `Open phased question ${q.id} blocks milestone(s): ${q.blocks_milestone!.join(", ")}`,
        });
      }
    }
  }

  // Gate 6: Named human sign-off per pillar required for ready/executing
  if (targetGate === "ready" || targetGate === "executing") {
    const signoffs = plan.manifest.signoffs ?? {};
    const requiredPillars: Array<keyof NonNullable<typeof plan.manifest.signoffs>> = [
      "architecture",
      "execution",
      "proof",
    ];
    if (plan.manifest.pillars.design.applicable) {
      requiredPillars.push("design");
    }
    for (const pillar of requiredPillars) {
      if (!signoffs[pillar]?.by) {
        violations.push({
          gate: "human_signoff",
          severity: "error",
          message: `Missing named human sign-off for '${pillar}' pillar (required for gate: ${targetGate})`,
        });
      }
    }
  }

  const hasError = violations.some((v) => v.severity === "error");
  return {
    plan_id: plan.id,
    target_gate: targetGate,
    passed: !hasError,
    violations,
  };
}

/**
 * Reconciliation-based landing: compares each planned change against the CURRENT SpaceModel
 * (populated by a fresh scan) rather than blindly overwriting the System Map with uncited ops.
 */
export function reconcilePlanAgainstSpace(
  currentSpace: SpaceModel,
  plan: LoadedPlan,
): PlanReconciliationReport {
  const currentIdx = buildIndex(currentSpace);
  const changes: ChangeReconciliation[] = [];
  const checkedAdditions = new Set<string>();

  for (const chg of plan.changes.changes) {
    const details: string[] = [];
    let foundCount = 0;
    let totalChecks = 0;

    // 1. Verify net-new entities attributed to this change via adds:
    for (const addedId of chg.adds ?? []) {
      totalChecks++;
      checkedAdditions.add(addedId);
      if (currentIdx.get(addedId)) {
        foundCount++;
        details.push(`Found added entity ${addedId} in current model`);
      } else {
        details.push(`Not found in current model: ${addedId}`);
      }
    }

    // 2. Verify structural ops
    for (const op of chg.ops ?? []) {
      if ("add" in op) {
        totalChecks++;
        if (op.add === "field") {
          const fieldKey = String(op.value.id ?? op.value.name ?? "");
          const schEnt = currentIdx.get(op.into);
          const sch = schEnt?.data as SchemaDef | undefined;
          const hasField = Boolean(
            sch?.fields?.some((f) => (f.id ?? f.name) === fieldKey || f.name === fieldKey),
          );
          if (hasField) {
            foundCount++;
            details.push(`Found field ${op.into}#${fieldKey} in current model`);
          } else {
            details.push(`Field not found in current model: ${op.into}#${fieldKey}`);
          }
        } else if (op.add === "region") {
          const regId = String(op.value.id ?? "");
          const scrEnt = currentIdx.get(op.into);
          const scr = scrEnt?.data as ScreenDef | undefined;
          const hasRegion = Boolean(scr?.regions?.some((r) => r.id === regId));
          if (hasRegion) {
            foundCount++;
            details.push(`Found region ${op.into}#${regId} in current model`);
          } else {
            details.push(`Region not found in current model: ${op.into}#${regId}`);
          }
        } else {
          const expectedId = String(op.value.id ?? "");
          if (expectedId && currentIdx.get(expectedId)) {
            foundCount++;
            details.push(`Found ${expectedId} in current model`);
          } else {
            details.push(`Not found in current model: ${expectedId || op.into}`);
          }
        }
      } else if ("insert_step" in op) {
        totalChecks++;
        const flowId = op.insert_step.into.split("#")[0]!;
        const flow = currentIdx.get(flowId);
        if (flow && JSON.stringify(flow.data).includes(`"id":"${op.insert_step.value.id}"`)) {
          foundCount++;
          details.push(`Found step ${flowId}#${op.insert_step.value.id} in current model`);
        } else {
          details.push(`Step ${flowId}#${op.insert_step.value.id} not yet present in current model`);
        }
      } else if ("modify" in op) {
        totalChecks++;
        const baseId = op.modify.split("#")[0]!;
        if (currentIdx.get(baseId)) {
          foundCount++;
          details.push(`Target ${op.modify} exists in current model (verify field diff against fresh scan)`);
        } else {
          details.push(`Target ${op.modify} missing in current model`);
        }
      } else if ("remove" in op) {
        totalChecks++;
        const baseId = op.remove.split("#")[0]!;
        if (!currentIdx.get(baseId)) {
          foundCount++;
          details.push(`Confirmed ${op.remove} removed from current model`);
        } else {
          details.push(`Target ${op.remove} still present in current model`);
        }
      }
    }

    let status: ReconcileStatus = "not_found";
    if (totalChecks === 0) {
      // If the plan has unattributed additions, do not falsely claim landed_as_planned on an empty space
      const hasAdditions =
        plan.additions_systems.length > 0 ||
        plan.additions_flows.length > 0 ||
        plan.additions_externals.length > 0;
      if (hasAdditions) {
        status = "not_found";
        details.push("No ops or adds declared on this change; link additions via adds: for accurate reconciliation.");
      } else {
        status = "landed_as_planned";
        details.push("No structural ops; verify via proof tests.");
      }
    } else if (foundCount === totalChecks) {
      status = "landed_as_planned";
    } else if (foundCount > 0) {
      status = "landed_differently";
    }

    changes.push({ change_id: chg.id, status, details });
  }

  // 3. Reconcile any unattributed additions_systems / additions_flows / additions_externals
  const unattributedExpected: string[] = [];
  for (const sys of plan.additions_systems) {
    if (!checkedAdditions.has(sys.id)) unattributedExpected.push(sys.id);
    for (const c of sys.components) {
      if (!checkedAdditions.has(c.id)) unattributedExpected.push(c.id);
    }
    for (const st of sys.stores) {
      if (!checkedAdditions.has(st.id)) unattributedExpected.push(st.id);
    }
    for (const top of sys.topics) {
      if (!checkedAdditions.has(top.id)) unattributedExpected.push(top.id);
    }
  }
  for (const fl of plan.additions_flows) {
    if (!checkedAdditions.has(fl.id)) unattributedExpected.push(fl.id);
  }
  for (const ext of plan.additions_externals) {
    if (!checkedAdditions.has(ext.id)) unattributedExpected.push(ext.id);
  }

  if (unattributedExpected.length > 0) {
    const details: string[] = [];
    let found = 0;
    for (const id of unattributedExpected) {
      if (currentIdx.get(id)) {
        found++;
        details.push(`Found addition ${id} in current model`);
      } else {
        details.push(`Addition not found in current model: ${id}`);
      }
    }
    const status: ReconcileStatus =
      found === unattributedExpected.length
        ? "landed_as_planned"
        : found > 0
          ? "landed_differently"
          : "not_found";
    changes.push({ change_id: "additions", status, details });
  }

  return { plan_id: plan.id, changes };
}
