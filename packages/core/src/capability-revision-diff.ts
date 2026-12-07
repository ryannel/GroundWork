import fs from "node:fs";
import path from "node:path";
import type {
  CapabilityDisposition,
  CapabilityInvariant,
  CapabilityPosture,
  CapabilityRevisionStatus,
  DesignInterfaceOperation,
  DesignScreenState,
  DomainConceptSpec,
  FieldDiffSpec,
  InMotionProjectionSpec,
  WalkthroughStep,
} from "@groundwork/schema";
import type { LoadedCapabilitySnapshot } from "./model.js";

// ── Types ───────────────────────────────────────────────────────────────────

export type CapabilityTabId = "brief" | "walkthroughs" | "design" | "system" | "delivery" | "proof";
export type SemanticDeltaKind = "added" | "modified" | "removed";

export interface ScalarFieldDelta {
  readonly field: string;
  readonly from?: string;
  readonly to?: string;
}

export interface StringListDelta {
  readonly list: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export interface DecisionDelta {
  readonly id: string;
  readonly title: string;
  readonly kind: SemanticDeltaKind;
  readonly status_from?: string;
  readonly status_to?: string;
  readonly choice_from?: string;
  readonly choice_to?: string;
  readonly changed_fields?: readonly string[];
}

export interface QuestionDelta {
  readonly id: string;
  readonly text: string;
  readonly kind: SemanticDeltaKind;
  readonly status_from?: string;
  readonly status_to?: string;
  readonly answer_from?: string;
  readonly answer_to?: string;
  readonly changed_fields?: readonly string[];
}

export interface BriefTabDiff {
  readonly field_deltas: readonly ScalarFieldDelta[];
  readonly list_deltas: readonly StringListDelta[];
  readonly decisions: readonly DecisionDelta[];
  readonly questions: readonly QuestionDelta[];
}

export interface WalkthroughStepDelta {
  readonly step: number;
  readonly label: string;
  readonly kind: SemanticDeltaKind;
  readonly changed_fields?: readonly string[];
}

export interface WalkthroughDelta {
  readonly id: string;
  readonly title: string;
  readonly kind: SemanticDeltaKind;
  readonly summary_changed?: boolean;
  readonly steps: readonly WalkthroughStepDelta[];
}

export interface WalkthroughsTabDiff {
  readonly walkthroughs: readonly WalkthroughDelta[];
}

export interface ScreenDelta {
  readonly id: string;
  readonly title?: string;
  readonly kind: SemanticDeltaKind;
  readonly states_added?: readonly string[];
  readonly states_removed?: readonly string[];
  readonly medium_changed?: { readonly from?: string; readonly to?: string };
  readonly mockup_file_changed?: boolean;
  readonly changed_fields?: readonly string[];
}

export interface InterfaceOperationDelta {
  readonly key: string;
  readonly kind: SemanticDeltaKind;
  readonly fields_added?: readonly string[];
  readonly fields_removed?: readonly string[];
  readonly errors_added?: readonly string[];
  readonly errors_removed?: readonly string[];
  readonly changed_fields?: readonly string[];
}

export interface InterfaceDelta {
  readonly id: string;
  readonly kind: SemanticDeltaKind;
  readonly operations: readonly InterfaceOperationDelta[];
  readonly changed_fields?: readonly string[];
}

export interface DesignTabDiff {
  readonly screens: readonly ScreenDelta[];
  readonly interfaces: readonly InterfaceDelta[];
}

export interface WorkItemDelta {
  readonly number: string;
  readonly title: string;
  readonly kind: SemanticDeltaKind;
  readonly api_deltas: number;
  readonly data_deltas: number;
  readonly event_deltas: number;
  readonly logic_deltas: number;
}

export interface ComponentDelta {
  readonly id: string;
  readonly title?: string;
  readonly kind: SemanticDeltaKind;
  readonly change_kind_from?: string;
  readonly change_kind_to?: string;
  readonly work_items: readonly WorkItemDelta[];
  readonly changed_fields?: readonly string[];
}

export interface DomainConceptDelta {
  readonly id: string;
  readonly name?: string;
  readonly kind: SemanticDeltaKind;
  readonly attributes_added?: readonly string[];
  readonly attributes_removed?: readonly string[];
  readonly changed_fields?: readonly string[];
}

export interface AtRestDelta {
  readonly id: string;
  readonly kind: SemanticDeltaKind;
  readonly tables_added?: readonly string[];
  readonly tables_removed?: readonly string[];
  readonly changed_fields?: readonly string[];
}

export interface CacheDelta {
  readonly id: string;
  readonly kind: SemanticDeltaKind;
  readonly changed_fields?: readonly string[];
}

export interface InMotionDelta {
  readonly id: string;
  readonly kind: SemanticDeltaKind;
  readonly picks_added?: readonly string[];
  readonly picks_removed?: readonly string[];
  readonly omits_added?: readonly string[];
  readonly omits_removed?: readonly string[];
  readonly changed_fields?: readonly string[];
}

export interface BusinessRuleDelta {
  readonly id: string;
  readonly where?: string;
  readonly kind: SemanticDeltaKind;
  readonly changed_fields?: readonly string[];
}

export interface SystemTabDiff {
  readonly components: readonly ComponentDelta[];
  readonly domain_concepts: readonly DomainConceptDelta[];
  readonly at_rest: readonly AtRestDelta[];
  readonly caches: readonly CacheDelta[];
  readonly in_motion: readonly InMotionDelta[];
  readonly rules: readonly BusinessRuleDelta[];
}

export interface DeliveryChangeDelta {
  readonly id: string;
  readonly title: string;
  readonly kind: SemanticDeltaKind;
  readonly wave_from?: number;
  readonly wave_to?: number;
  readonly depends_on_added?: readonly string[];
  readonly depends_on_removed?: readonly string[];
  readonly migration_changed?: boolean;
  readonly rollout_changed?: boolean;
  readonly changed_fields?: readonly string[];
}

export interface MilestoneDelta {
  readonly id: string;
  readonly name: string;
  readonly kind: SemanticDeltaKind;
  readonly changed_fields?: readonly string[];
}

export interface ProductionRolloutDelta {
  readonly step: number;
  readonly title: string;
  readonly kind: SemanticDeltaKind;
  readonly changed_fields?: readonly string[];
}

export interface DeliveryTabDiff {
  readonly changes: readonly DeliveryChangeDelta[];
  readonly milestones: readonly MilestoneDelta[];
  readonly production_rollout: readonly ProductionRolloutDelta[];
}

export interface ProofTestDelta {
  readonly id: string;
  readonly title?: string;
  readonly kind: SemanticDeltaKind;
  readonly changed_fields?: readonly string[];
}

export interface SloDelta {
  readonly metric: string;
  readonly kind: SemanticDeltaKind;
  readonly budget_from?: string;
  readonly budget_to?: string;
}

export interface ProofTabDiff {
  readonly service_tests: readonly ProofTestDelta[];
  readonly contract_tests: readonly ProofTestDelta[];
  readonly end_to_end_tests: readonly ProofTestDelta[];
  readonly slos: readonly SloDelta[];
}

export interface CapabilitySemanticDiffSummary {
  readonly total_changes: number;
  readonly changed_tabs: readonly CapabilityTabId[];
  readonly disposition_changed?: { readonly from: CapabilityDisposition; readonly to: CapabilityDisposition };
  readonly posture_changed?: { readonly from: CapabilityPosture; readonly to: CapabilityPosture };
  readonly security_alerts: readonly string[];
}

export interface CapabilitySemanticDiff {
  readonly summary: CapabilitySemanticDiffSummary;
  readonly brief: BriefTabDiff;
  readonly walkthroughs: WalkthroughsTabDiff;
  readonly design: DesignTabDiff;
  readonly system: SystemTabDiff;
  readonly delivery: DeliveryTabDiff;
  readonly proof: ProofTabDiff;
}

export interface DiffCapabilitySnapshotsOptions {
  /** Optional base snapshot directory for comparing HTML prototype files */
  readonly baseDir?: string;
  /** Optional target snapshot directory for comparing HTML prototype files */
  readonly targetDir?: string;
}

export interface RevisionDiffMarkdownMeta {
  readonly capability_id: string;
  readonly capability_title?: string;
  readonly revision_id: string;
  readonly base_rev_id: string;
  readonly status?: CapabilityRevisionStatus;
  readonly summary: string;
  readonly author?: string;
  readonly is_stale?: boolean;
  readonly issue?: string;
  readonly studio_url?: string;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function canonicalJson(val: unknown): string {
  if (val === null || val === undefined) return "null";
  if (typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(val as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function diffStringList(baseList: readonly string[] | undefined, targetList: readonly string[] | undefined): {
  added: string[];
  removed: string[];
} {
  const bSet = new Set((baseList ?? []).map((s) => s.trim()).filter(Boolean));
  const tSet = new Set((targetList ?? []).map((s) => s.trim()).filter(Boolean));
  const added = [...tSet].filter((x) => !bSet.has(x));
  const removed = [...bSet].filter((x) => !tSet.has(x));
  return { added, removed };
}

function changedObjectKeys(a: Record<string, unknown>, b: Record<string, unknown>, ignore: ReadonlySet<string> = new Set()): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const changed: string[] = [];
  for (const k of keys) {
    if (ignore.has(k)) continue;
    if (!deepEqual(a[k], b[k])) changed.push(k);
  }
  return changed.sort();
}

function normalizeInvariant(inv: CapabilityInvariant): string {
  return typeof inv === "string" ? inv : `${inv.id}: ${inv.rule}`;
}

function normalizeScreenState(st: DesignScreenState): string {
  return typeof st === "string" ? st : st.id;
}

function operationKey(op: DesignInterfaceOperation): string {
  if (op.rpc) return `RPC ${op.rpc}`;
  const method = op.method?.toUpperCase() ?? "";
  const p = op.path ?? "";
  return `${method} ${p}`.trim() || "operation";
}

function normalizeConceptKey(id: string): string {
  return id.replace(/^concept:/, "").toLowerCase();
}

function readOptionalFile(dir: string | undefined, relPath: string | undefined): string | undefined {
  if (!dir || !relPath) return undefined;
  const fromDesign = path.resolve(dir, "design", relPath);
  if (fs.existsSync(fromDesign) && fs.statSync(fromDesign).isFile()) {
    return fs.readFileSync(fromDesign, "utf8");
  }
  const fromRoot = path.resolve(dir, relPath);
  if (fs.existsSync(fromRoot) && fs.statSync(fromRoot).isFile()) {
    return fs.readFileSync(fromRoot, "utf8");
  }
  return undefined;
}

function collectSensitiveConceptFields(
  concepts: readonly DomainConceptSpec[],
): Map<string, Map<string, "pii" | "secret">> {
  const map = new Map<string, Map<string, "pii" | "secret">>();
  const record = (conceptId: string, field: string, sens: "pii" | "secret") => {
    const key = normalizeConceptKey(conceptId);
    const inner = map.get(key) ?? new Map<string, "pii" | "secret">();
    // secret takes precedence over pii
    if (inner.get(field) !== "secret") {
      inner.set(field, sens);
    }
    map.set(key, inner);
  };

  for (const c of concepts) {
    for (const attr of [...(c.attributes ?? []), ...(c.added_attributes ?? [])]) {
      if (attr.sensitivity === "pii" || attr.sensitivity === "secret") {
        record(c.id, attr.name, attr.sensitivity);
      }
    }
    for (const priv of c.audience_split?.owner_private_always ?? []) {
      const sens = priv.sensitivity === "secret" ? "secret" : "pii";
      record(c.id, priv.field, sens);
    }
  }
  return map;
}

function collectFieldListSensitivityAlerts(
  location: string,
  baseFields: readonly FieldDiffSpec[] | undefined,
  targetFields: readonly FieldDiffSpec[] | undefined,
  alerts: string[],
): void {
  const baseByName = new Map((baseFields ?? []).map((f) => [f.name, f]));
  for (const tf of targetFields ?? []) {
    if (tf.diff === "removed") continue;
    if (tf.sensitivity !== "pii" && tf.sensitivity !== "secret") continue;
    const bf = baseByName.get(tf.name);
    if (!bf || bf.sensitivity !== tf.sensitivity) {
      alerts.push(
        `Newly exposed ${tf.sensitivity} field '${tf.name}' in ${location}.`,
      );
    }
  }
}

// ── Main Diff Engine ────────────────────────────────────────────────────────

export function diffCapabilitySnapshots(
  base: LoadedCapabilitySnapshot,
  target: LoadedCapabilitySnapshot,
  opts: DiffCapabilitySnapshotsOptions = {},
): CapabilitySemanticDiff {
  const securityAlerts: string[] = [];

  // ── 1. Brief ──────────────────────────────────────────────────────────────
  const fieldDeltas: ScalarFieldDelta[] = [];
  const checkScalar = (field: string, from: string | undefined, to: string | undefined) => {
    const normFrom = from?.trim() || undefined;
    const normTo = to?.trim() || undefined;
    if (normFrom !== normTo) {
      fieldDeltas.push({
        field,
        ...(normFrom !== undefined ? { from: normFrom } : {}),
        ...(normTo !== undefined ? { to: normTo } : {}),
      });
    }
  };

  checkScalar("title", base.manifest.title, target.manifest.title);
  checkScalar("posture", base.manifest.posture, target.manifest.posture);
  checkScalar("approach.disposition", base.manifest.approach.disposition, target.manifest.approach.disposition);
  checkScalar("approach.rationale", base.manifest.approach.rationale, target.manifest.approach.rationale);
  checkScalar("approach.volume_context", base.manifest.approach.volume_context, target.manifest.approach.volume_context);
  checkScalar("brief.problem", base.manifest.brief.problem, target.manifest.brief.problem);
  checkScalar("brief.context", base.manifest.brief.context, target.manifest.brief.context);
  checkScalar("brief.system_context", base.manifest.brief.system_context, target.manifest.brief.system_context);
  checkScalar("brief.value_and_volume", base.manifest.brief.value_and_volume, target.manifest.brief.value_and_volume);

  const listDeltas: StringListDelta[] = [];
  const checkList = (list: string, b: readonly string[] | undefined, t: readonly string[] | undefined) => {
    const d = diffStringList(b, t);
    if (d.added.length > 0 || d.removed.length > 0) {
      listDeltas.push({ list, added: d.added, removed: d.removed });
    }
  };

  checkList("outcomes", base.manifest.brief.outcomes, target.manifest.brief.outcomes);
  checkList("in_scope", base.manifest.brief.in_scope, target.manifest.brief.in_scope);
  checkList("non_goals", base.manifest.brief.non_goals, target.manifest.brief.non_goals);
  checkList("must_not_change", base.manifest.brief.must_not_change, target.manifest.brief.must_not_change);
  checkList(
    "invariants",
    (base.manifest.brief.invariants ?? []).map(normalizeInvariant),
    (target.manifest.brief.invariants ?? []).map(normalizeInvariant),
  );
  checkList(
    "risks",
    (base.manifest.risks ?? []).map((r) => `${r.id}: ${r.description}${r.severity ? ` (${r.severity})` : ""}`),
    (target.manifest.risks ?? []).map((r) => `${r.id}: ${r.description}${r.severity ? ` (${r.severity})` : ""}`),
  );
  checkList(
    "assumptions",
    (base.manifest.assumptions ?? []).map((a) => (a.id ? `${a.id}: ${a.statement}` : a.statement)),
    (target.manifest.assumptions ?? []).map((a) => (a.id ? `${a.id}: ${a.statement}` : a.statement)),
  );

  // Decisions (id-matched)
  const decisionDeltas: DecisionDelta[] = [];
  const baseDecs = new Map((base.manifest.decisions ?? []).map((d) => [d.id, d]));
  const targetDecs = new Map((target.manifest.decisions ?? []).map((d) => [d.id, d]));
  for (const [id, td] of targetDecs) {
    const bd = baseDecs.get(id);
    if (!bd) {
      decisionDeltas.push({
        id,
        title: td.title,
        kind: "added",
        status_to: td.status,
        ...(td.choice ? { choice_to: td.choice } : {}),
      });
    } else if (!deepEqual(bd, td)) {
      const changed = changedObjectKeys(bd as unknown as Record<string, unknown>, td as unknown as Record<string, unknown>);
      decisionDeltas.push({
        id,
        title: td.title,
        kind: "modified",
        ...(bd.status !== td.status ? { status_from: bd.status, status_to: td.status } : {}),
        ...(bd.choice !== td.choice ? { ...(bd.choice ? { choice_from: bd.choice } : {}), ...(td.choice ? { choice_to: td.choice } : {}) } : {}),
        changed_fields: changed,
      });
    }
  }
  for (const [id, bd] of baseDecs) {
    if (!targetDecs.has(id)) {
      decisionDeltas.push({
        id,
        title: bd.title,
        kind: "removed",
        status_from: bd.status,
        ...(bd.choice ? { choice_from: bd.choice } : {}),
      });
    }
  }

  // Questions (id-matched)
  const questionDeltas: QuestionDelta[] = [];
  const baseQs = new Map((base.manifest.questions ?? []).map((q) => [q.id, q]));
  const targetQs = new Map((target.manifest.questions ?? []).map((q) => [q.id, q]));
  for (const [id, tq] of targetQs) {
    const bq = baseQs.get(id);
    if (!bq) {
      questionDeltas.push({
        id,
        text: tq.text,
        kind: "added",
        status_to: tq.status,
        ...(tq.answer ? { answer_to: tq.answer } : {}),
      });
    } else if (!deepEqual(bq, tq)) {
      const changed = changedObjectKeys(bq as unknown as Record<string, unknown>, tq as unknown as Record<string, unknown>);
      questionDeltas.push({
        id,
        text: tq.text,
        kind: "modified",
        ...(bq.status !== tq.status ? { status_from: bq.status, status_to: tq.status } : {}),
        ...(bq.answer !== tq.answer ? { ...(bq.answer ? { answer_from: bq.answer } : {}), ...(tq.answer ? { answer_to: tq.answer } : {}) } : {}),
        changed_fields: changed,
      });
    }
  }
  for (const [id, bq] of baseQs) {
    if (!targetQs.has(id)) {
      questionDeltas.push({
        id,
        text: bq.text,
        kind: "removed",
        status_from: bq.status,
        ...(bq.answer ? { answer_from: bq.answer } : {}),
      });
    }
  }

  const briefDiff: BriefTabDiff = {
    field_deltas: fieldDeltas,
    list_deltas: listDeltas,
    decisions: decisionDeltas,
    questions: questionDeltas,
  };

  // ── 2. Walkthroughs ───────────────────────────────────────────────────────
  const baseWts = new Map(
    (base.walkthroughs?.walkthroughs ?? base.manifest.walkthroughs ?? []).map((w) => [w.id, w]),
  );
  const targetWts = new Map(
    (target.walkthroughs?.walkthroughs ?? target.manifest.walkthroughs ?? []).map((w) => [w.id, w]),
  );
  const walkthroughDeltas: WalkthroughDelta[] = [];

  const stepLabel = (s: WalkthroughStep): string =>
    s.title ?? s.label ?? s.action ?? `Step ${s.number_label ?? s.step}`;

  for (const [id, tw] of targetWts) {
    const bw = baseWts.get(id);
    if (!bw) {
      walkthroughDeltas.push({
        id,
        title: tw.title,
        kind: "added",
        steps: tw.steps.map((s) => ({ step: s.step, label: stepLabel(s), kind: "added" })),
      });
    } else if (!deepEqual(bw, tw)) {
      const bSteps = new Map(bw.steps.map((s) => [s.step, s]));
      const tSteps = new Map(tw.steps.map((s) => [s.step, s]));
      const stepDeltas: WalkthroughStepDelta[] = [];
      for (const [sn, ts] of tSteps) {
        const bs = bSteps.get(sn);
        if (!bs) {
          stepDeltas.push({ step: sn, label: stepLabel(ts), kind: "added" });
        } else if (!deepEqual(bs, ts)) {
          stepDeltas.push({
            step: sn,
            label: stepLabel(ts),
            kind: "modified",
            changed_fields: changedObjectKeys(bs as unknown as Record<string, unknown>, ts as unknown as Record<string, unknown>),
          });
        }
      }
      for (const [sn, bs] of bSteps) {
        if (!tSteps.has(sn)) {
          stepDeltas.push({ step: sn, label: stepLabel(bs), kind: "removed" });
        }
      }
      stepDeltas.sort((a, b) => a.step - b.step);
      walkthroughDeltas.push({
        id,
        title: tw.title,
        kind: "modified",
        ...(bw.summary !== tw.summary ? { summary_changed: true } : {}),
        steps: stepDeltas,
      });
    }
  }
  for (const [id, bw] of baseWts) {
    if (!targetWts.has(id)) {
      walkthroughDeltas.push({
        id,
        title: bw.title,
        kind: "removed",
        steps: bw.steps.map((s) => ({ step: s.step, label: stepLabel(s), kind: "removed" })),
      });
    }
  }

  // ── 3. Design (Screens & Interfaces) ──────────────────────────────────────
  const baseScreens = new Map((base.design?.screens ?? []).map((s) => [s.screen, s]));
  const targetScreens = new Map((target.design?.screens ?? []).map((s) => [s.screen, s]));
  const screenDeltas: ScreenDelta[] = [];

  const baseDir = opts.baseDir ?? base.dir;
  const targetDir = opts.targetDir ?? target.dir;

  for (const [id, ts] of targetScreens) {
    const bs = baseScreens.get(id);
    if (!bs) {
      screenDeltas.push({
        id,
        ...(ts.title ? { title: ts.title } : {}),
        kind: "added",
        ...(ts.states?.length ? { states_added: ts.states.map(normalizeScreenState) } : {}),
      });
    } else {
      const stateDiff = diffStringList(
        (bs.states ?? []).map(normalizeScreenState),
        (ts.states ?? []).map(normalizeScreenState),
      );
      const bMedium = `${bs.medium.kind}${bs.medium.path ? `:${bs.medium.path}` : ""}`;
      const tMedium = `${ts.medium.kind}${ts.medium.path ? `:${ts.medium.path}` : ""}`;
      const mediumChanged = bMedium !== tMedium;
      let mockupFileChanged = false;
      if (ts.medium.kind === "html-mockup" && ts.medium.path) {
        const bHtml = readOptionalFile(baseDir, bs.medium.path);
        const tHtml = readOptionalFile(targetDir, ts.medium.path);
        if (bHtml !== undefined && tHtml !== undefined && bHtml !== tHtml) {
          mockupFileChanged = true;
        }
      }
      if (!deepEqual(bs, ts) || mockupFileChanged) {
        const changed = changedObjectKeys(bs as unknown as Record<string, unknown>, ts as unknown as Record<string, unknown>);
        screenDeltas.push({
          id,
          ...(ts.title ? { title: ts.title } : {}),
          kind: "modified",
          ...(stateDiff.added.length ? { states_added: stateDiff.added } : {}),
          ...(stateDiff.removed.length ? { states_removed: stateDiff.removed } : {}),
          ...(mediumChanged ? { medium_changed: { from: bMedium, to: tMedium } } : {}),
          ...(mockupFileChanged ? { mockup_file_changed: true } : {}),
          ...(changed.length ? { changed_fields: changed } : {}),
        });
      }
    }
  }
  for (const [id, bs] of baseScreens) {
    if (!targetScreens.has(id)) {
      screenDeltas.push({
        id,
        ...(bs.title ? { title: bs.title } : {}),
        kind: "removed",
      });
    }
  }

  const baseIfaces = new Map((base.design?.interfaces ?? []).map((i) => [i.surface, i]));
  const targetIfaces = new Map((target.design?.interfaces ?? []).map((i) => [i.surface, i]));
  const interfaceDeltas: InterfaceDelta[] = [];

  for (const [id, ti] of targetIfaces) {
    const bi = baseIfaces.get(id);
    if (!bi) {
      for (const op of ti.operations ?? []) {
        collectFieldListSensitivityAlerts(`interface '${id}' (${operationKey(op)})`, undefined, op.request_fields, securityAlerts);
        collectFieldListSensitivityAlerts(`interface '${id}' (${operationKey(op)})`, undefined, op.response_fields, securityAlerts);
      }
      interfaceDeltas.push({
        id,
        kind: "added",
        operations: (ti.operations ?? []).map((op) => ({ key: operationKey(op), kind: "added" })),
      });
    } else if (!deepEqual(bi, ti)) {
      const bOps = new Map((bi.operations ?? []).map((op) => [operationKey(op), op]));
      const tOps = new Map((ti.operations ?? []).map((op) => [operationKey(op), op]));
      const opDeltas: InterfaceOperationDelta[] = [];
      for (const [key, top] of tOps) {
        const bop = bOps.get(key);
        collectFieldListSensitivityAlerts(`interface '${id}' (${key})`, bop?.request_fields, top.request_fields, securityAlerts);
        collectFieldListSensitivityAlerts(`interface '${id}' (${key})`, bop?.response_fields, top.response_fields, securityAlerts);
        if (!bop) {
          opDeltas.push({ key, kind: "added" });
        } else if (!deepEqual(bop, top)) {
          const bFieldNames = [
            ...(bop.request_fields ?? []).map((f) => `req:${f.name}`),
            ...(bop.response_fields ?? []).map((f) => `res:${f.name}`),
          ];
          const tFieldNames = [
            ...(top.request_fields ?? []).map((f) => `req:${f.name}`),
            ...(top.response_fields ?? []).map((f) => `res:${f.name}`),
          ];
          const fDiff = diffStringList(bFieldNames, tFieldNames);
          const eDiff = diffStringList(
            (bop.errors ?? []).map((e) => String(e.code)),
            (top.errors ?? []).map((e) => String(e.code)),
          );
          opDeltas.push({
            key,
            kind: "modified",
            ...(fDiff.added.length ? { fields_added: fDiff.added } : {}),
            ...(fDiff.removed.length ? { fields_removed: fDiff.removed } : {}),
            ...(eDiff.added.length ? { errors_added: eDiff.added } : {}),
            ...(eDiff.removed.length ? { errors_removed: eDiff.removed } : {}),
            changed_fields: changedObjectKeys(bop as unknown as Record<string, unknown>, top as unknown as Record<string, unknown>),
          });
        }
      }
      for (const [key] of bOps) {
        if (!tOps.has(key)) {
          opDeltas.push({ key, kind: "removed" });
        }
      }
      interfaceDeltas.push({
        id,
        kind: "modified",
        operations: opDeltas,
        changed_fields: changedObjectKeys(bi as unknown as Record<string, unknown>, ti as unknown as Record<string, unknown>),
      });
    }
  }
  for (const [id, bi] of baseIfaces) {
    if (!targetIfaces.has(id)) {
      interfaceDeltas.push({
        id,
        kind: "removed",
        operations: (bi.operations ?? []).map((op) => ({ key: operationKey(op), kind: "removed" })),
      });
    }
  }

  // ── 4. System (Components, Concepts, Stores, Caches, Projections, Rules) ──
  const baseComps = new Map((base.topology?.components ?? []).map((c) => [c.target, c]));
  const targetComps = new Map((target.topology?.components ?? []).map((c) => [c.target, c]));
  const componentDeltas: ComponentDelta[] = [];

  for (const [id, tc] of targetComps) {
    const bc = baseComps.get(id);
    if (!bc) {
      for (const wi of tc.work_items ?? []) {
        for (const api of wi.api_changes ?? []) {
          collectFieldListSensitivityAlerts(`component '${id}' API ${api.path}`, undefined, api.response_fields, securityAlerts);
        }
        for (const ev of wi.event_changes ?? []) {
          collectFieldListSensitivityAlerts(`component '${id}' event ${ev.event}`, undefined, ev.fields, securityAlerts);
        }
      }
      componentDeltas.push({
        id,
        ...(tc.title ? { title: tc.title } : {}),
        kind: "added",
        change_kind_to: tc.change_kind,
        work_items: (tc.work_items ?? []).map((wi) => ({
          number: wi.number,
          title: wi.title,
          kind: "added",
          api_deltas: wi.api_changes?.length ?? 0,
          data_deltas: wi.data_changes?.length ?? 0,
          event_deltas: wi.event_changes?.length ?? 0,
          logic_deltas: wi.logic_changes?.length ?? 0,
        })),
      });
    } else if (!deepEqual(bc, tc)) {
      const bWis = new Map((bc.work_items ?? []).map((w) => [w.number, w]));
      const tWis = new Map((tc.work_items ?? []).map((w) => [w.number, w]));
      const wiDeltas: WorkItemDelta[] = [];
      for (const [num, twi] of tWis) {
        const bwi = bWis.get(num);
        if (!bwi) {
          wiDeltas.push({
            number: num,
            title: twi.title,
            kind: "added",
            api_deltas: twi.api_changes?.length ?? 0,
            data_deltas: twi.data_changes?.length ?? 0,
            event_deltas: twi.event_changes?.length ?? 0,
            logic_deltas: twi.logic_changes?.length ?? 0,
          });
        } else if (!deepEqual(bwi, twi)) {
          wiDeltas.push({
            number: num,
            title: twi.title,
            kind: "modified",
            api_deltas: deepEqual(bwi.api_changes, twi.api_changes) ? 0 : Math.max(1, (twi.api_changes?.length ?? 0) + (bwi.api_changes?.length ?? 0)),
            data_deltas: deepEqual(bwi.data_changes, twi.data_changes) ? 0 : Math.max(1, (twi.data_changes?.length ?? 0) + (bwi.data_changes?.length ?? 0)),
            event_deltas: deepEqual(bwi.event_changes, twi.event_changes) ? 0 : Math.max(1, (twi.event_changes?.length ?? 0) + (bwi.event_changes?.length ?? 0)),
            logic_deltas: deepEqual(bwi.logic_changes, twi.logic_changes) ? 0 : Math.max(1, (twi.logic_changes?.length ?? 0) + (bwi.logic_changes?.length ?? 0)),
          });
        }
        // Check newly exposed sensitive fields on work items
        const bApiByPath = new Map((bwi?.api_changes ?? []).map((a) => [`${a.method ?? ""} ${a.path}`, a]));
        for (const api of twi.api_changes ?? []) {
          const prevApi = bApiByPath.get(`${api.method ?? ""} ${api.path}`);
          collectFieldListSensitivityAlerts(`component '${id}' API ${api.path}`, prevApi?.response_fields, api.response_fields, securityAlerts);
        }
        const bEvByName = new Map((bwi?.event_changes ?? []).map((e) => [`${e.topic}:${e.event}`, e]));
        for (const ev of twi.event_changes ?? []) {
          const prevEv = bEvByName.get(`${ev.topic}:${ev.event}`);
          collectFieldListSensitivityAlerts(`component '${id}' event ${ev.event}`, prevEv?.fields, ev.fields, securityAlerts);
        }
      }
      for (const [num, bwi] of bWis) {
        if (!tWis.has(num)) {
          wiDeltas.push({
            number: num,
            title: bwi.title,
            kind: "removed",
            api_deltas: bwi.api_changes?.length ?? 0,
            data_deltas: bwi.data_changes?.length ?? 0,
            event_deltas: bwi.event_changes?.length ?? 0,
            logic_deltas: bwi.logic_changes?.length ?? 0,
          });
        }
      }
      componentDeltas.push({
        id,
        ...(tc.title ? { title: tc.title } : {}),
        kind: "modified",
        ...(bc.change_kind !== tc.change_kind ? { change_kind_from: bc.change_kind, change_kind_to: tc.change_kind } : {}),
        work_items: wiDeltas,
        changed_fields: changedObjectKeys(bc as unknown as Record<string, unknown>, tc as unknown as Record<string, unknown>),
      });
    }
  }
  for (const [id, bc] of baseComps) {
    if (!targetComps.has(id)) {
      componentDeltas.push({
        id,
        ...(bc.title ? { title: bc.title } : {}),
        kind: "removed",
        change_kind_from: bc.change_kind,
        work_items: [],
      });
    }
  }

  // Domain concepts
  const baseConcepts = new Map((base.data?.domain_concepts ?? []).map((c) => [c.id, c]));
  const targetConcepts = new Map((target.data?.domain_concepts ?? []).map((c) => [c.id, c]));
  const conceptDeltas: DomainConceptDelta[] = [];

  for (const [id, tc] of targetConcepts) {
    const bc = baseConcepts.get(id);
    if (!bc) {
      const attrs = [...(tc.attributes ?? []), ...(tc.added_attributes ?? [])].map((a) => a.name);
      conceptDeltas.push({
        id,
        ...(tc.name ? { name: tc.name } : {}),
        kind: "added",
        ...(attrs.length ? { attributes_added: attrs } : {}),
      });
    } else if (!deepEqual(bc, tc)) {
      const bAttrs = [...(bc.attributes ?? []), ...(bc.added_attributes ?? [])].map((a) => a.name);
      const tAttrs = [...(tc.attributes ?? []), ...(tc.added_attributes ?? [])].map((a) => a.name);
      const aDiff = diffStringList(bAttrs, tAttrs);
      conceptDeltas.push({
        id,
        ...(tc.name ? { name: tc.name } : {}),
        kind: "modified",
        ...(aDiff.added.length ? { attributes_added: aDiff.added } : {}),
        ...(aDiff.removed.length ? { attributes_removed: aDiff.removed } : {}),
        changed_fields: changedObjectKeys(bc as unknown as Record<string, unknown>, tc as unknown as Record<string, unknown>),
      });

      // Security alert if owner_private_always field was removed
      const tPriv = new Set((tc.audience_split?.owner_private_always ?? []).map((p) => p.field));
      for (const bp of bc.audience_split?.owner_private_always ?? []) {
        if (!tPriv.has(bp.field)) {
          securityAlerts.push(
            `Concept '${id}' removed '${bp.field}' (${bp.sensitivity}) from owner_private_always.`,
          );
        }
      }
    }
  }
  for (const [id, bc] of baseConcepts) {
    if (!targetConcepts.has(id)) {
      conceptDeltas.push({
        id,
        ...(bc.name ? { name: bc.name } : {}),
        kind: "removed",
      });
    }
  }

  // At rest
  const baseStores = new Map((base.data?.at_rest ?? []).map((s) => [s.store, s]));
  const targetStores = new Map((target.data?.at_rest ?? []).map((s) => [s.store, s]));
  const atRestDeltas: AtRestDelta[] = [];

  for (const [id, ts] of targetStores) {
    const bs = baseStores.get(id);
    if (!bs) {
      const tables = [
        ...(ts.tables ?? []).map((t) => t.table),
        ...(ts.schema_changes ?? []).map((t) => t.table),
      ];
      atRestDeltas.push({
        id,
        kind: "added",
        ...(tables.length ? { tables_added: [...new Set(tables)] } : {}),
      });
    } else if (!deepEqual(bs, ts)) {
      const bTables = [...(bs.tables ?? []).map((t) => t.table), ...(bs.schema_changes ?? []).map((t) => t.table)];
      const tTables = [...(ts.tables ?? []).map((t) => t.table), ...(ts.schema_changes ?? []).map((t) => t.table)];
      const tDiff = diffStringList(bTables, tTables);
      atRestDeltas.push({
        id,
        kind: "modified",
        ...(tDiff.added.length ? { tables_added: tDiff.added } : {}),
        ...(tDiff.removed.length ? { tables_removed: tDiff.removed } : {}),
        changed_fields: changedObjectKeys(bs as unknown as Record<string, unknown>, ts as unknown as Record<string, unknown>),
      });
    }
  }
  for (const [id] of baseStores) {
    if (!targetStores.has(id)) {
      atRestDeltas.push({ id, kind: "removed" });
    }
  }

  // Caches
  const baseCaches = new Map((base.data?.caches_and_ephemeral ?? []).map((c) => [c.id, c]));
  const targetCaches = new Map((target.data?.caches_and_ephemeral ?? []).map((c) => [c.id, c]));
  const cacheDeltas: CacheDelta[] = [];
  for (const [id, tc] of targetCaches) {
    const bc = baseCaches.get(id);
    if (!bc) cacheDeltas.push({ id, kind: "added" });
    else if (!deepEqual(bc, tc)) {
      cacheDeltas.push({
        id,
        kind: "modified",
        changed_fields: changedObjectKeys(bc as unknown as Record<string, unknown>, tc as unknown as Record<string, unknown>),
      });
    }
  }
  for (const [id] of baseCaches) {
    if (!targetCaches.has(id)) cacheDeltas.push({ id, kind: "removed" });
  }

  // In-motion projections + security alerts for picks/omits
  const sensitiveFieldsByConcept = collectSensitiveConceptFields([
    ...(base.data?.domain_concepts ?? []),
    ...(target.data?.domain_concepts ?? []),
  ]);

  const flattenProjPicks = (p: InMotionProjectionSpec): string[] =>
    (p.projects ?? []).flatMap((src) => (src.picks ?? []).map((f) => `${src.from}.${f}`));
  const flattenProjOmits = (p: InMotionProjectionSpec): string[] =>
    (p.projects ?? []).flatMap((src) => (src.omits ?? []).map((f) => `${src.from}.${f}`));

  const baseProjs = new Map((base.data?.in_motion ?? []).map((p) => [p.id, p]));
  const targetProjs = new Map((target.data?.in_motion ?? []).map((p) => [p.id, p]));
  const inMotionDeltas: InMotionDelta[] = [];

  for (const [id, tp] of targetProjs) {
    const bp = baseProjs.get(id);
    const bPicks = bp ? flattenProjPicks(bp) : [];
    const tPicks = flattenProjPicks(tp);
    const bOmits = bp ? flattenProjOmits(bp) : [];
    const tOmits = flattenProjOmits(tp);
    const pDiff = diffStringList(bPicks, tPicks);
    const oDiff = diffStringList(bOmits, tOmits);

    // Security alert: removed omits[] in a projection
    for (const removedOmit of oDiff.removed) {
      securityAlerts.push(
        `Projection '${id}' removed '${removedOmit}' from omits[].`,
      );
    }
    // Security alert: newly picked pii/secret field
    for (const addedPick of pDiff.added) {
      const dotIdx = addedPick.lastIndexOf(".");
      if (dotIdx > 0) {
        const conceptRef = addedPick.slice(0, dotIdx);
        const fieldName = addedPick.slice(dotIdx + 1);
        const sens = sensitiveFieldsByConcept.get(normalizeConceptKey(conceptRef))?.get(fieldName);
        if (sens) {
          securityAlerts.push(
            `Projection '${id}' newly picks ${sens} field '${fieldName}' from '${conceptRef}'.`,
          );
        }
      }
    }

    if (!bp) {
      inMotionDeltas.push({
        id,
        kind: "added",
        ...(tPicks.length ? { picks_added: tPicks } : {}),
        ...(tOmits.length ? { omits_added: tOmits } : {}),
      });
    } else if (!deepEqual(bp, tp)) {
      inMotionDeltas.push({
        id,
        kind: "modified",
        ...(pDiff.added.length ? { picks_added: pDiff.added } : {}),
        ...(pDiff.removed.length ? { picks_removed: pDiff.removed } : {}),
        ...(oDiff.added.length ? { omits_added: oDiff.added } : {}),
        ...(oDiff.removed.length ? { omits_removed: oDiff.removed } : {}),
        changed_fields: changedObjectKeys(bp as unknown as Record<string, unknown>, tp as unknown as Record<string, unknown>),
      });
    }
  }
  for (const [id] of baseProjs) {
    if (!targetProjs.has(id)) {
      inMotionDeltas.push({ id, kind: "removed" });
    }
  }

  // Business rules
  const baseRules = new Map((base.topology?.business_rules ?? []).map((r) => [r.id, r]));
  const targetRules = new Map((target.topology?.business_rules ?? []).map((r) => [r.id, r]));
  const ruleDeltas: BusinessRuleDelta[] = [];
  for (const [id, tr] of targetRules) {
    const br = baseRules.get(id);
    if (!br) ruleDeltas.push({ id, where: tr.where, kind: "added" });
    else if (!deepEqual(br, tr)) {
      ruleDeltas.push({
        id,
        where: tr.where,
        kind: "modified",
        changed_fields: changedObjectKeys(br as unknown as Record<string, unknown>, tr as unknown as Record<string, unknown>),
      });
    }
  }
  for (const [id, br] of baseRules) {
    if (!targetRules.has(id)) ruleDeltas.push({ id, where: br.where, kind: "removed" });
  }

  // ── 5. Delivery ───────────────────────────────────────────────────────────
  const baseChanges = new Map((base.delivery?.changes ?? []).map((c) => [c.id, c]));
  const targetChanges = new Map((target.delivery?.changes ?? []).map((c) => [c.id, c]));
  const changeDeltas: DeliveryChangeDelta[] = [];
  for (const [id, tc] of targetChanges) {
    const bc = baseChanges.get(id);
    if (!bc) {
      changeDeltas.push({
        id,
        title: tc.title,
        kind: "added",
        ...(tc.wave !== undefined ? { wave_to: tc.wave } : {}),
      });
    } else if (!deepEqual(bc, tc)) {
      const depDiff = diffStringList(bc.depends_on, tc.depends_on);
      changeDeltas.push({
        id,
        title: tc.title,
        kind: "modified",
        ...(bc.wave !== tc.wave ? { ...(bc.wave !== undefined ? { wave_from: bc.wave } : {}), ...(tc.wave !== undefined ? { wave_to: tc.wave } : {}) } : {}),
        ...(depDiff.added.length ? { depends_on_added: depDiff.added } : {}),
        ...(depDiff.removed.length ? { depends_on_removed: depDiff.removed } : {}),
        ...(!deepEqual(bc.migration, tc.migration) ? { migration_changed: true } : {}),
        ...(!deepEqual(bc.rollout, tc.rollout) ? { rollout_changed: true } : {}),
        changed_fields: changedObjectKeys(bc as unknown as Record<string, unknown>, tc as unknown as Record<string, unknown>),
      });
    }
  }
  for (const [id, bc] of baseChanges) {
    if (!targetChanges.has(id)) {
      changeDeltas.push({
        id,
        title: bc.title,
        kind: "removed",
        ...(bc.wave !== undefined ? { wave_from: bc.wave } : {}),
      });
    }
  }

  const baseMilestones = new Map((base.delivery?.milestones ?? []).map((m) => [m.id, m]));
  const targetMilestones = new Map((target.delivery?.milestones ?? []).map((m) => [m.id, m]));
  const milestoneDeltas: MilestoneDelta[] = [];
  for (const [id, tm] of targetMilestones) {
    const bm = baseMilestones.get(id);
    if (!bm) milestoneDeltas.push({ id, name: tm.name, kind: "added" });
    else if (!deepEqual(bm, tm)) {
      milestoneDeltas.push({
        id,
        name: tm.name,
        kind: "modified",
        changed_fields: changedObjectKeys(bm as unknown as Record<string, unknown>, tm as unknown as Record<string, unknown>),
      });
    }
  }
  for (const [id, bm] of baseMilestones) {
    if (!targetMilestones.has(id)) milestoneDeltas.push({ id, name: bm.name, kind: "removed" });
  }

  const baseRollout = new Map((base.delivery?.production_rollout ?? []).map((r) => [r.step, r]));
  const targetRollout = new Map((target.delivery?.production_rollout ?? []).map((r) => [r.step, r]));
  const rolloutDeltas: ProductionRolloutDelta[] = [];
  for (const [step, tr] of targetRollout) {
    const br = baseRollout.get(step);
    if (!br) rolloutDeltas.push({ step, title: tr.title, kind: "added" });
    else if (!deepEqual(br, tr)) {
      rolloutDeltas.push({
        step,
        title: tr.title,
        kind: "modified",
        changed_fields: changedObjectKeys(br as unknown as Record<string, unknown>, tr as unknown as Record<string, unknown>),
      });
    }
  }
  for (const [step, br] of baseRollout) {
    if (!targetRollout.has(step)) rolloutDeltas.push({ step, title: br.title, kind: "removed" });
  }
  rolloutDeltas.sort((a, b) => a.step - b.step);

  // ── 6. Proof ──────────────────────────────────────────────────────────────
  const diffTestList = <T extends { readonly id: string; readonly title?: string }>(
    bList: readonly T[] | undefined,
    tList: readonly T[] | undefined,
  ): ProofTestDelta[] => {
    const bMap = new Map((bList ?? []).map((x) => [x.id, x]));
    const tMap = new Map((tList ?? []).map((x) => [x.id, x]));
    const out: ProofTestDelta[] = [];
    for (const [id, tx] of tMap) {
      const bx = bMap.get(id);
      if (!bx) out.push({ id, ...(tx.title ? { title: tx.title } : {}), kind: "added" });
      else if (!deepEqual(bx, tx)) {
        out.push({
          id,
          ...(tx.title ? { title: tx.title } : {}),
          kind: "modified",
          changed_fields: changedObjectKeys(bx as unknown as Record<string, unknown>, tx as unknown as Record<string, unknown>),
        });
      }
    }
    for (const [id, bx] of bMap) {
      if (!tMap.has(id)) out.push({ id, ...(bx.title ? { title: bx.title } : {}), kind: "removed" });
    }
    return out;
  };

  const serviceTestDeltas = diffTestList(base.proof?.service_tests, target.proof?.service_tests);
  const contractTestDeltas = diffTestList(base.proof?.contract_tests, target.proof?.contract_tests);
  const e2eTestDeltas = diffTestList(base.proof?.end_to_end_tests, target.proof?.end_to_end_tests);

  const baseSlos = new Map((base.proof?.slos ?? []).map((s) => [s.metric, s]));
  const targetSlos = new Map((target.proof?.slos ?? []).map((s) => [s.metric, s]));
  const sloDeltas: SloDelta[] = [];
  for (const [metric, ts] of targetSlos) {
    const bs = baseSlos.get(metric);
    if (!bs) sloDeltas.push({ metric, kind: "added", budget_to: ts.budget });
    else if (bs.budget !== ts.budget) {
      sloDeltas.push({ metric, kind: "modified", budget_from: bs.budget, budget_to: ts.budget });
    }
  }
  for (const [metric, bs] of baseSlos) {
    if (!targetSlos.has(metric)) sloDeltas.push({ metric, kind: "removed", budget_from: bs.budget });
  }

  // ── Summary rollup ────────────────────────────────────────────────────────
  const briefCount =
    briefDiff.field_deltas.length +
    briefDiff.list_deltas.length +
    briefDiff.decisions.length +
    briefDiff.questions.length;
  const walkthroughCount = walkthroughDeltas.length;
  const designCount = screenDeltas.length + interfaceDeltas.length;
  const systemCount =
    componentDeltas.length +
    conceptDeltas.length +
    atRestDeltas.length +
    cacheDeltas.length +
    inMotionDeltas.length +
    ruleDeltas.length;
  const deliveryCount = changeDeltas.length + milestoneDeltas.length + rolloutDeltas.length;
  const proofCount =
    serviceTestDeltas.length + contractTestDeltas.length + e2eTestDeltas.length + sloDeltas.length;

  const changedTabs: CapabilityTabId[] = [];
  if (briefCount > 0) changedTabs.push("brief");
  if (walkthroughCount > 0) changedTabs.push("walkthroughs");
  if (designCount > 0) changedTabs.push("design");
  if (systemCount > 0) changedTabs.push("system");
  if (deliveryCount > 0) changedTabs.push("delivery");
  if (proofCount > 0) changedTabs.push("proof");

  const totalChanges =
    briefCount + walkthroughCount + designCount + systemCount + deliveryCount + proofCount;

  const dispositionChanged =
    base.manifest.approach.disposition !== target.manifest.approach.disposition
      ? { from: base.manifest.approach.disposition, to: target.manifest.approach.disposition }
      : undefined;
  const postureChanged =
    base.manifest.posture !== target.manifest.posture
      ? { from: base.manifest.posture, to: target.manifest.posture }
      : undefined;

  return {
    summary: {
      total_changes: totalChanges,
      changed_tabs: changedTabs,
      ...(dispositionChanged ? { disposition_changed: dispositionChanged } : {}),
      ...(postureChanged ? { posture_changed: postureChanged } : {}),
      security_alerts: [...new Set(securityAlerts)],
    },
    brief: briefDiff,
    walkthroughs: { walkthroughs: walkthroughDeltas },
    design: { screens: screenDeltas, interfaces: interfaceDeltas },
    system: {
      components: componentDeltas,
      domain_concepts: conceptDeltas,
      at_rest: atRestDeltas,
      caches: cacheDeltas,
      in_motion: inMotionDeltas,
      rules: ruleDeltas,
    },
    delivery: {
      changes: changeDeltas,
      milestones: milestoneDeltas,
      production_rollout: rolloutDeltas,
    },
    proof: {
      service_tests: serviceTestDeltas,
      contract_tests: contractTestDeltas,
      end_to_end_tests: e2eTestDeltas,
      slos: sloDeltas,
    },
  };
}

/**
 * Computes canonical `amendments[].affects` entries from a semantic diff.
 */
export function computeAmendmentAffectsFromDiff(diff: CapabilitySemanticDiff): string[] {
  const affects = new Set<string>();
  for (const d of diff.brief.decisions) affects.add(d.id.includes(":") ? d.id : `decision:${d.id}`);
  for (const q of diff.brief.questions) affects.add(q.id.includes(":") ? q.id : `question:${q.id}`);
  for (const w of diff.walkthroughs.walkthroughs) affects.add(w.id.includes(":") ? w.id : `walkthrough:${w.id}`);
  for (const s of diff.design.screens) affects.add(s.id.includes(":") ? s.id : `screen:${s.id}`);
  for (const i of diff.design.interfaces) affects.add(i.id);
  for (const c of diff.system.components) affects.add(c.id);
  for (const dc of diff.system.domain_concepts) affects.add(dc.id.includes(":") ? dc.id : `concept:${dc.id}`);
  for (const st of diff.system.at_rest) affects.add(st.id);
  for (const ca of diff.system.caches) affects.add(ca.id.includes(":") ? ca.id : `cache:${ca.id}`);
  for (const pr of diff.system.in_motion) affects.add(pr.id.includes(":") ? pr.id : `projection:${pr.id}`);
  for (const r of diff.system.rules) affects.add(r.id.includes(":") ? r.id : `rule:${r.id}`);
  for (const ch of diff.delivery.changes) affects.add(ch.id.includes(":") ? ch.id : `change:${ch.id}`);
  for (const t of diff.proof.service_tests) affects.add(t.id);
  for (const t of diff.proof.contract_tests) affects.add(t.id);
  for (const t of diff.proof.end_to_end_tests) affects.add(t.id);

  if (affects.size === 0 && diff.summary.changed_tabs.length > 0) {
    for (const tab of diff.summary.changed_tabs) affects.add(tab);
  }
  return [...affects].sort();
}

// ── PR-Ready Markdown Formatter ─────────────────────────────────────────────

function formatIssueRef(issue: string): string {
  const trimmed = issue.trim();
  if (/^\d+$/.test(trimmed)) return `Refs #${trimmed}`;
  if (/^#\d+$/.test(trimmed)) return `Refs ${trimmed}`;
  const ghMatch = trimmed.match(/\/issues\/(\d+)(?:$|[/?#])/);
  if (ghMatch) return `Refs #${ghMatch[1]} (${trimmed})`;
  return `Refs ${trimmed}`;
}

export function formatCapabilityRevisionDiffMarkdown(
  diff: CapabilitySemanticDiff,
  meta: RevisionDiffMarkdownMeta,
): string {
  const lines: string[] = [];
  const heading = meta.capability_title
    ? `## Capability Revision: \`${meta.revision_id}\` — ${meta.capability_title}`
    : `## Capability Revision: \`${meta.revision_id}\` (\`${meta.capability_id}\`)`;
  lines.push(heading);
  lines.push("");
  lines.push(`- **Capability:** \`${meta.capability_id}\``);
  lines.push(`- **Base revision:** \`${meta.base_rev_id}\``);
  if (meta.status) lines.push(`- **Status:** \`${meta.status}\``);
  if (meta.author) lines.push(`- **Author:** ${meta.author}`);
  lines.push(`- **Summary:** ${meta.summary}`);
  lines.push(
    `- **Changed tabs (${diff.summary.changed_tabs.length}):** ${diff.summary.changed_tabs.length > 0 ? diff.summary.changed_tabs.map((t) => `\`${t}\``).join(", ") : "none"} (${diff.summary.total_changes} change${diff.summary.total_changes === 1 ? "" : "s"})`,
  );
  if (meta.studio_url) {
    lines.push(`- **Review in Studio:** [Open revision diff](${meta.studio_url})`);
  }
  if (meta.issue) {
    lines.push(`- **Issue:** ${formatIssueRef(meta.issue)}`);
  }
  lines.push("");

  if (meta.is_stale) {
    lines.push("> [!WARNING]");
    lines.push("> **Stale base:** The accepted capability root has changed since this revision was proposed. Run `groundwork capability revision rebase` before accepting.");
    lines.push("");
  }

  if (diff.summary.security_alerts.length > 0) {
    lines.push("> [!CAUTION]");
    lines.push("> **Security & Projection Boundary Alerts:**");
    for (const alert of diff.summary.security_alerts) {
      lines.push(`> - ${alert}`);
    }
    lines.push("");
  }

  if (diff.summary.disposition_changed) {
    lines.push(`> **Disposition changed:** \`${diff.summary.disposition_changed.from}\` → \`${diff.summary.disposition_changed.to}\``);
    lines.push("");
  }
  if (diff.summary.posture_changed) {
    lines.push(`> **Posture changed:** \`${diff.summary.posture_changed.from}\` → \`${diff.summary.posture_changed.to}\``);
    lines.push("");
  }

  if (diff.summary.total_changes === 0) {
    lines.push("_No semantic differences detected between base and target snapshots._");
    return lines.join("\n").trimEnd() + "\n";
  }

  // Brief
  if (diff.summary.changed_tabs.includes("brief")) {
    lines.push("### Brief");
    for (const fd of diff.brief.field_deltas) {
      lines.push(`- **${fd.field}**: \`${fd.from ?? "(empty)"}\` → \`${fd.to ?? "(empty)"}\``);
    }
    for (const ld of diff.brief.list_deltas) {
      for (const a of ld.added) lines.push(`- **${ld.list}** (+): ${a}`);
      for (const r of ld.removed) lines.push(`- **${ld.list}** (−): ${r}`);
    }
    for (const d of diff.brief.decisions) {
      const statusPart = d.status_from || d.status_to ? ` (${d.status_from ?? "—"} → ${d.status_to ?? "—"})` : "";
      lines.push(`- Decision \`${d.id}\` [${d.kind}]: ${d.title}${statusPart}`);
    }
    for (const q of diff.brief.questions) {
      const statusPart = q.status_from || q.status_to ? ` (${q.status_from ?? "—"} → ${q.status_to ?? "—"})` : "";
      lines.push(`- Question \`${q.id}\` [${q.kind}]: ${q.text}${statusPart}`);
    }
    lines.push("");
  }

  // Walkthroughs
  if (diff.summary.changed_tabs.includes("walkthroughs")) {
    lines.push("### Walkthroughs");
    for (const w of diff.walkthroughs.walkthroughs) {
      lines.push(`- \`${w.id}\` [${w.kind}]: ${w.title} (${w.steps.length} step delta${w.steps.length === 1 ? "" : "s"})`);
      for (const s of w.steps) {
        lines.push(`  - Step ${s.step} [${s.kind}]: ${s.label}`);
      }
    }
    lines.push("");
  }

  // Design
  if (diff.summary.changed_tabs.includes("design")) {
    lines.push("### Consumer Experience (Design)");
    for (const sc of diff.design.screens) {
      const extras: string[] = [];
      if (sc.states_added?.length) extras.push(`+states: ${sc.states_added.join(", ")}`);
      if (sc.states_removed?.length) extras.push(`-states: ${sc.states_removed.join(", ")}`);
      if (sc.medium_changed) extras.push(`medium: ${sc.medium_changed.from} → ${sc.medium_changed.to}`);
      if (sc.mockup_file_changed) extras.push("HTML mockup changed");
      lines.push(`- Screen \`${sc.id}\` [${sc.kind}]${extras.length ? ` (${extras.join("; ")})` : ""}`);
    }
    for (const iface of diff.design.interfaces) {
      lines.push(`- Interface \`${iface.id}\` [${iface.kind}] (${iface.operations.length} operation delta${iface.operations.length === 1 ? "" : "s"})`);
      for (const op of iface.operations) {
        lines.push(`  - \`${op.key}\` [${op.kind}]`);
      }
    }
    lines.push("");
  }

  // System
  if (diff.summary.changed_tabs.includes("system")) {
    lines.push("### Systems & Data");
    for (const c of diff.system.components) {
      lines.push(`- Component \`${c.id}\` [${c.kind}] (${c.work_items.length} work-item delta${c.work_items.length === 1 ? "" : "s"})`);
    }
    for (const dc of diff.system.domain_concepts) {
      lines.push(`- Concept \`${dc.id}\` [${dc.kind}]`);
    }
    for (const st of diff.system.at_rest) {
      lines.push(`- Store \`${st.id}\` [${st.kind}]`);
    }
    for (const ca of diff.system.caches) {
      lines.push(`- Cache \`${ca.id}\` [${ca.kind}]`);
    }
    for (const pr of diff.system.in_motion) {
      const parts: string[] = [];
      if (pr.picks_added?.length) parts.push(`+picks: ${pr.picks_added.join(", ")}`);
      if (pr.picks_removed?.length) parts.push(`-picks: ${pr.picks_removed.join(", ")}`);
      if (pr.omits_added?.length) parts.push(`+omits: ${pr.omits_added.join(", ")}`);
      if (pr.omits_removed?.length) parts.push(`-omits: ${pr.omits_removed.join(", ")}`);
      lines.push(`- Projection \`${pr.id}\` [${pr.kind}]${parts.length ? ` (${parts.join("; ")})` : ""}`);
    }
    for (const r of diff.system.rules) {
      lines.push(`- Rule \`${r.id}\` [${r.kind}]`);
    }
    lines.push("");
  }

  // Delivery
  if (diff.summary.changed_tabs.includes("delivery")) {
    lines.push("### Delivery & Rollout");
    for (const ch of diff.delivery.changes) {
      const wavePart = ch.wave_from !== undefined || ch.wave_to !== undefined ? ` (wave ${ch.wave_from ?? "—"} → ${ch.wave_to ?? "—"})` : "";
      lines.push(`- Change \`${ch.id}\` [${ch.kind}]: ${ch.title}${wavePart}`);
    }
    for (const ms of diff.delivery.milestones) {
      lines.push(`- Milestone \`${ms.id}\` [${ms.kind}]: ${ms.name}`);
    }
    for (const ro of diff.delivery.production_rollout) {
      lines.push(`- Rollout step ${ro.step} [${ro.kind}]: ${ro.title}`);
    }
    lines.push("");
  }

  // Proof
  if (diff.summary.changed_tabs.includes("proof")) {
    lines.push("### Proof");
    for (const t of diff.proof.service_tests) lines.push(`- Service test \`${t.id}\` [${t.kind}]`);
    for (const t of diff.proof.contract_tests) lines.push(`- Contract test \`${t.id}\` [${t.kind}]`);
    for (const t of diff.proof.end_to_end_tests) lines.push(`- E2E test \`${t.id}\` [${t.kind}]`);
    for (const s of diff.proof.slos) {
      lines.push(`- SLO \`${s.metric}\` [${s.kind}]: ${s.budget_from ?? "—"} → ${s.budget_to ?? "—"}`);
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}
