import fs from "node:fs";
import path from "node:path";
import type {
  CapabilityChangeKind,
  CapabilityChangeSpec,
  CapabilityDataFile,
  CapabilityRevisionStatus,
  DomainConceptSpec,
  InMotionProjectionSpec,
} from "@groundwork/schema";
import type {
  LoadedCapability,
  LoadedCapabilityRevision,
  LoadedCapabilitySnapshot,
  LoadedInitiative,
  SpaceModel,
} from "./model.js";

// ── Types ───────────────────────────────────────────────────────────────────

export interface CapabilityFinding {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly entity_id?: string;
  readonly message: string;
}

export interface ProjectionBoundaryIssue {
  readonly concept: string;
  readonly field: string;
  readonly kind: "leaked_in_picks" | "not_explicitly_omitted";
  readonly message: string;
}

export interface ProjectionBoundaryResult {
  readonly projection_id: string;
  readonly status: "pass" | "fail";
  readonly audience: readonly string[];
  readonly verified_omissions: readonly string[];
  readonly issues: readonly ProjectionBoundaryIssue[];
}

export interface ChangeBlocker {
  readonly kind:
    | "open_question"
    | "unresolved_dependency"
    | "dependency_cycle"
    | "missing_service_test"
    | "missing_contract_test"
    | "missing_e2e_test"
    | "projection_boundary_leak"
    | "missing_medium_file";
  readonly ref: string;
  readonly message: string;
}

export interface ChangeReadiness {
  readonly change_id: string;
  readonly title: string;
  readonly target: string;
  readonly repo?: string;
  readonly milestone?: string;
  readonly status: "ready" | "blocked" | "draft";
  readonly blockers: readonly ChangeBlocker[];
}

export interface AmendmentSummary {
  readonly latest_rev: number;
  readonly count: number;
  readonly latest_at?: string;
  readonly latest_summary?: string;
  /** Maps entity/item ID (e.g. walkthrough:*, change:*, decision:*) to amendment revs that touched it */
  readonly affects_index: Readonly<Record<string, readonly number[]>>;
}

export interface CapabilityEvaluationReport {
  readonly capability_id: string;
  readonly slug: string;
  readonly disposition: LoadedCapabilitySnapshot["manifest"]["approach"]["disposition"];
  readonly posture: LoadedCapabilitySnapshot["manifest"]["posture"];
  readonly passed: boolean;
  readonly errors: readonly CapabilityFinding[];
  readonly warnings: readonly CapabilityFinding[];
  readonly projections: readonly ProjectionBoundaryResult[];
  readonly change_readiness: readonly ChangeReadiness[];
  readonly amendment_summary: AmendmentSummary;
}

export interface CapabilityRevisionEvaluationReport extends CapabilityEvaluationReport {
  readonly revision_id: string;
  readonly status: CapabilityRevisionStatus;
  readonly base_rev_id: string;
  readonly is_stale: boolean;
  readonly validation_tier: "full" | "metadata_only";
}

export interface InReviewRevisionRef {
  readonly capability_id: string;
  readonly capability_slug: string;
  readonly revision_id: string;
  readonly summary: string;
  readonly author: string;
  readonly is_stale: boolean;
  readonly issue?: string;
  readonly propose_pr?: string;
}

export interface InReviewRevisionsSummary {
  readonly in_review_count: number;
  readonly in_review_revisions: readonly InReviewRevisionRef[];
}

export interface InitiativeEvaluationReport {
  readonly initiative_id: string;
  readonly slug: string;
  readonly passed: boolean;
  readonly errors: readonly CapabilityFinding[];
  readonly warnings: readonly CapabilityFinding[];
  readonly rollup: {
    readonly total_capabilities: number;
    readonly by_disposition: Readonly<Record<string, number>>;
    readonly by_posture: Readonly<Record<string, number>>;
    readonly ready_changes: number;
    readonly blocked_changes: number;
    readonly draft_changes: number;
  };
}

// ── Legacy Plan Superseding ─────────────────────────────────────────────────

/**
 * Returns the set of plan slugs superseded by a v2 capability with the same slug.
 */
export function getSupersededPlanSlugs(model: SpaceModel): ReadonlySet<string> {
  const capSlugs = new Set(model.capabilities.map((c) => c.slug));
  const superseded = new Set<string>();
  for (const plan of model.plans) {
    if (capSlugs.has(plan.slug)) superseded.add(plan.slug);
  }
  return superseded;
}

/**
 * If `capabilities/<planSlug>` exists in the space, returns the canonical capability ID
 * that supersedes `plans/<planSlug>`; otherwise returns undefined.
 */
export function isPlanSupersededByCapability(model: SpaceModel, planSlug: string): string | undefined {
  const cap = model.capabilities.find((c) => c.slug === planSlug);
  return cap?.id;
}

// ── Static Secret / Audience Boundary Check ─────────────────────────────────

interface RestrictedField {
  readonly field: string;
  readonly sensitivity?: string;
  readonly audience?: readonly string[];
  readonly requiresExplicitOmit: boolean;
}

function normalizeConceptKey(id: string): string {
  return id.replace(/^concept:/, "").toLowerCase();
}

function collectRestrictedFields(concepts: readonly DomainConceptSpec[]): Map<string, RestrictedField[]> {
  const map = new Map<string, RestrictedField[]>();
  const add = (conceptId: string, rf: RestrictedField) => {
    const key = normalizeConceptKey(conceptId);
    const list = map.get(key) ?? [];
    if (!list.some((x) => x.field === rf.field)) {
      list.push(rf);
    }
    map.set(key, list);
  };

  for (const c of concepts) {
    for (const attr of [...(c.attributes ?? []), ...(c.added_attributes ?? [])]) {
      const isSecret = attr.sensitivity === "secret";
      const hasRestrictedAudience =
        Array.isArray(attr.audience) &&
        attr.audience.length > 0 &&
        !attr.audience.some((a) => a === "public" || a === "all" || a === "*");
      if (isSecret || hasRestrictedAudience) {
        add(c.id, {
          field: attr.name,
          ...(attr.sensitivity ? { sensitivity: attr.sensitivity } : {}),
          ...(attr.audience ? { audience: attr.audience } : {}),
          requiresExplicitOmit: isSecret,
        });
      }
    }
    for (const priv of c.audience_split?.owner_private_always ?? []) {
      add(c.id, {
        field: priv.field,
        sensitivity: priv.sensitivity,
        audience: priv.audience ?? ["owner"],
        requiresExplicitOmit: true,
      });
    }
  }
  return map;
}

function isProjectionBroaderThanField(
  proj: InMotionProjectionSpec,
  rf: RestrictedField,
): boolean {
  const projAudience = proj.audience ?? [];
  const allowedAudience = rf.audience ?? [];

  // If the field is marked secret and has no explicit allowed audience, ANY projection is broader
  if (rf.sensitivity === "secret" && allowedAudience.length === 0) {
    return true;
  }

  // If the projection has no explicit audience restriction, it is broader than a restricted field
  if (projAudience.length === 0) {
    return rf.sensitivity === "secret" || allowedAudience.length > 0;
  }

  // Projection is broader if any projection audience member is NOT in allowedAudience
  const allowedSet = new Set(allowedAudience.map((a) => a.toLowerCase()));
  return projAudience.some((a) => !allowedSet.has(a.toLowerCase()));
}

export function checkProjectionBoundaries(
  capability: LoadedCapabilitySnapshot,
): readonly ProjectionBoundaryResult[] {
  const data: CapabilityDataFile | undefined = capability.data;
  if (!data?.in_motion || data.in_motion.length === 0) return [];

  const restrictedByConcept = collectRestrictedFields(data.domain_concepts ?? []);
  const results: ProjectionBoundaryResult[] = [];

  for (const proj of data.in_motion) {
    const issues: ProjectionBoundaryIssue[] = [];
    const verifiedOmissions: string[] = [];

    for (const src of proj.projects ?? []) {
      const restricted = restrictedByConcept.get(normalizeConceptKey(src.from)) ?? [];
      if (restricted.length === 0) continue;

      const picks = new Set((src.picks ?? []).map((f) => f.trim()));
      const omits = new Set((src.omits ?? []).map((f) => f.trim()));

      for (const rf of restricted) {
        if (!isProjectionBroaderThanField(proj, rf)) continue;

        if (picks.has(rf.field)) {
          issues.push({
            concept: src.from,
            field: rf.field,
            kind: "leaked_in_picks",
            message: `Projection '${proj.id}' picks restricted field '${rf.field}' from '${src.from}' (${rf.sensitivity ?? "restricted"}) into broader audience [${(proj.audience ?? ["unspecified"]).join(", ")}].`,
          });
        } else if (!omits.has(rf.field)) {
          if (rf.requiresExplicitOmit || picks.size === 0) {
            issues.push({
              concept: src.from,
              field: rf.field,
              kind: "not_explicitly_omitted",
              message: `Projection '${proj.id}' projects '${src.from}' into broader audience [${(proj.audience ?? ["unspecified"]).join(", ")}] without explicitly listing restricted field '${rf.field}' in omits.`,
            });
          } else {
            verifiedOmissions.push(`${src.from}.${rf.field}`);
          }
        } else {
          verifiedOmissions.push(`${src.from}.${rf.field}`);
        }
      }
    }

    results.push({
      projection_id: proj.id,
      status: issues.length === 0 ? "pass" : "fail",
      audience: proj.audience ?? [],
      verified_omissions: verifiedOmissions,
      issues,
    });
  }

  return results;
}

// ── Amendments Summary ──────────────────────────────────────────────────────

export function summarizeAmendments(capability: LoadedCapabilitySnapshot): AmendmentSummary {
  const amendments = capability.manifest.amendments ?? [];
  if (amendments.length === 0) {
    return { latest_rev: 0, count: 0, affects_index: {} };
  }

  const sorted = [...amendments].sort((a, b) => a.rev - b.rev);
  const latest = sorted[sorted.length - 1]!;
  const affectsIndex: Record<string, number[]> = {};

  for (const am of sorted) {
    for (const target of am.affects) {
      const list = affectsIndex[target] ?? [];
      if (!list.includes(am.rev)) list.push(am.rev);
      affectsIndex[target] = list;
    }
  }

  return {
    latest_rev: latest.rev,
    count: sorted.length,
    ...(latest.at ? { latest_at: latest.at } : {}),
    latest_summary: latest.summary,
    affects_index: affectsIndex,
  };
}

// ── Dependency Cycle Detection ──────────────────────────────────────────────

function detectChangeCycles(changes: readonly CapabilityChangeSpec[]): Set<string> {
  const adj = new Map<string, readonly string[]>();
  for (const c of changes) {
    adj.set(c.id, c.depends_on ?? []);
  }
  const inCycle = new Set<string>();
  const visiting = new Set<string>();
  const visited = new Set<string>();

  function dfs(id: string, stack: string[]): void {
    visiting.add(id);
    stack.push(id);
    for (const dep of adj.get(id) ?? []) {
      if (!adj.has(dep)) continue;
      if (visiting.has(dep)) {
        const idx = stack.indexOf(dep);
        for (let i = Math.max(0, idx); i < stack.length; i++) {
          inCycle.add(stack[i]!);
        }
      } else if (!visited.has(dep)) {
        dfs(dep, stack);
      }
    }
    stack.pop();
    visiting.delete(id);
    visited.add(id);
  }

  for (const c of changes) {
    if (!visited.has(c.id)) dfs(c.id, []);
  }
  return inCycle;
}

// ── Per-Change Readiness ────────────────────────────────────────────────────

export function computeChangeReadiness(
  _model: SpaceModel,
  capability: LoadedCapabilitySnapshot,
): readonly ChangeReadiness[] {
  const changes = capability.delivery?.changes ?? [];
  if (changes.length === 0) return [];

  const changeIds = new Set(changes.map((c) => c.id));
  const cyclicIds = detectChangeCycles(changes);
  const serviceTestIds = new Set((capability.proof?.service_tests ?? []).map((t) => t.id));
  const contractTestIds = new Set((capability.proof?.contract_tests ?? []).map((t) => t.id));
  const e2eTestIds = new Set((capability.proof?.end_to_end_tests ?? []).map((t) => t.id));
  const openQuestions = (capability.manifest.questions ?? []).filter((q) => q.status === "open");

  return changes.map((ch) => {
    const blockers: ChangeBlocker[] = [];

    // 1. Open questions blocking this change
    for (const q of openQuestions) {
      if ((q.blocks_changes ?? []).includes(ch.id)) {
        blockers.push({
          kind: "open_question",
          ref: q.id,
          message: `Blocked by open question '${q.id}': ${q.text}`,
        });
      }
    }

    // 2. depends_on resolution & cycles
    for (const dep of ch.depends_on ?? []) {
      if (!changeIds.has(dep)) {
        blockers.push({
          kind: "unresolved_dependency",
          ref: dep,
          message: `Change '${ch.id}' depends_on unknown change '${dep}'.`,
        });
      }
    }
    if (cyclicIds.has(ch.id)) {
      blockers.push({
        kind: "dependency_cycle",
        ref: ch.id,
        message: `Change '${ch.id}' is part of a depends_on cycle.`,
      });
    }

    // 3. Proof test references
    for (const st of ch.service_tests ?? []) {
      if (!serviceTestIds.has(st)) {
        blockers.push({
          kind: "missing_service_test",
          ref: st,
          message: `Change '${ch.id}' references unknown service_test '${st}'.`,
        });
      }
    }
    for (const ct of ch.contract_tests ?? []) {
      if (!contractTestIds.has(ct)) {
        blockers.push({
          kind: "missing_contract_test",
          ref: ct,
          message: `Change '${ch.id}' references unknown contract_test '${ct}'.`,
        });
      }
    }
    for (const et of ch.end_to_end_tests ?? []) {
      if (!e2eTestIds.has(et)) {
        blockers.push({
          kind: "missing_e2e_test",
          ref: et,
          message: `Change '${ch.id}' references unknown end_to_end_test '${et}'.`,
        });
      }
    }

    const hasTests =
      (ch.service_tests?.length ?? 0) > 0 ||
      (ch.contract_tests?.length ?? 0) > 0 ||
      (capability.proof?.service_tests ?? []).some((t) => t.change === ch.id);

    const status: ChangeReadiness["status"] =
      blockers.length > 0
        ? "blocked"
        : capability.manifest.posture === "exploring" && !hasTests
          ? "draft"
          : "ready";

    return {
      change_id: ch.id,
      title: ch.title,
      target: ch.target,
      ...(ch.repo ? { repo: ch.repo } : {}),
      ...(ch.milestone ? { milestone: ch.milestone } : {}),
      status,
      blockers,
    };
  });
}

// ── Plain-English & Accessibility Linter ────────────────────────────────────

const YAML_TRUNCATION_RE = /\b(?:Recipient|Signer|Step|Phase|Wave|Rule)\s*$/;

const RAW_PROSE_ID_RE =
  /\b(?:service|app|store|topic|concept|projection|schema|table|endpoint|rule|invariant):[a-z0-9][a-z0-9_./-]*/i;

const KNOWN_WALKTHROUGH_PREFIXES = [
  "actor:",
  "screen:",
  "service:",
  "app:",
  "module:",
  "store:",
  "cache:",
  "topic:",
  "external:",
] as const;

function collectWorkspaceEntityIds(model: SpaceModel): Set<string> {
  const ids = new Set<string>();
  for (const sys of model.systems) {
    ids.add(sys.id);
    for (const c of sys.components) {
      ids.add(c.id);
      for (const scr of c.screens.screens ?? []) ids.add(scr.id);
    }
    for (const st of sys.stores) ids.add(st.id);
    for (const t of sys.topics) ids.add(t.id);
  }
  for (const ext of model.externals) ids.add(ext.id);
  return ids;
}

function collectAddedCapabilityEntityIds(
  model: SpaceModel,
  capability?: LoadedCapabilitySnapshot,
): Set<string> {
  const ids = new Set<string>();
  const addFromSnapshot = (snap?: LoadedCapabilitySnapshot) => {
    for (const comp of snap?.topology?.components ?? []) {
      if (comp.change_kind === "added") ids.add(comp.target);
    }
    for (const scr of snap?.design?.screens ?? []) {
      if (!scr.change_kind || scr.change_kind === "added") ids.add(scr.screen);
    }
    for (const st of snap?.data?.at_rest ?? []) {
      if (st.change_kind === "added") ids.add(st.store);
    }
    for (const c of snap?.data?.caches_and_ephemeral ?? []) {
      if (c.change_kind === "added") ids.add(c.where);
    }
  };
  addFromSnapshot(capability);
  const initId = capability?.manifest.initiative;
  if (initId) {
    for (const sibling of model.capabilities) {
      if (sibling.id !== capability.id && sibling.manifest.initiative === initId) {
        addFromSnapshot(sibling);
      }
    }
  }
  return ids;
}

function checkPlainEnglishString(
  warnings: CapabilityFinding[],
  value: string | undefined,
  opts: {
    readonly entityId: string;
    readonly field: string;
    readonly checkTruncation?: boolean;
    readonly checkRawId?: boolean;
  },
): void {
  if (!value || typeof value !== "string") return;
  const trimmed = value.trim();
  if (!trimmed) return;

  if (opts.checkTruncation && YAML_TRUNCATION_RE.test(trimmed)) {
    const ending = trimmed.match(YAML_TRUNCATION_RE)?.[0]?.trim() ?? "";
    warnings.push({
      severity: "warning",
      code: "yaml_comment_truncation",
      entity_id: opts.entityId,
      message: `${opts.field} ends abruptly in "${ending}" — likely truncated by an unquoted YAML "#1" / "#2" comment. Wrap the string in quotes.`,
    });
  }

  if (opts.checkRawId) {
    const rawMatch = trimmed.match(RAW_PROSE_ID_RE);
    if (rawMatch) {
      warnings.push({
        severity: "warning",
        code: "raw_id_in_prose",
        entity_id: opts.entityId,
        message: `${opts.field} contains raw GroundWork ID "${rawMatch[0]}" in human prose. Replace with a plain-English name for first-time readers.`,
      });
    }
  }
}

function checkPlainEnglishThen(
  warnings: CapabilityFinding[],
  thenVal: string | readonly string[] | undefined,
  entityId: string,
  fieldPrefix: string,
): void {
  if (!thenVal) return;
  if (typeof thenVal === "string") {
    checkPlainEnglishString(warnings, thenVal, {
      entityId,
      field: `${fieldPrefix}.then`,
      checkTruncation: true,
      checkRawId: true,
    });
  } else {
    thenVal.forEach((item, i) => {
      checkPlainEnglishString(warnings, item, {
        entityId,
        field: `${fieldPrefix}.then[${i}]`,
        checkTruncation: true,
        checkRawId: true,
      });
    });
  }
}

// ── Full Capability Evaluation ──────────────────────────────────────────────

export function evaluateCapability(
  model: SpaceModel,
  capability: LoadedCapabilitySnapshot,
): CapabilityEvaluationReport {
  const errors: CapabilityFinding[] = [];
  const warnings: CapabilityFinding[] = [];
  const disposition = capability.manifest.approach.disposition;
  const posture = capability.manifest.posture;

  // 0. Schema / load problems belonging to this capability directory (excluding nested revisions/)
  const capRoot = path.resolve(capability.dir);
  const revisionsPrefix = path.join(capRoot, "revisions") + path.sep;
  for (const prob of model.problems) {
    if (!prob.file) continue;
    const resolvedProbFile = path.resolve(model.root_dir, prob.file);
    if (resolvedProbFile.startsWith(revisionsPrefix) || resolvedProbFile === path.join(capRoot, "revisions")) {
      continue;
    }
    if (resolvedProbFile === capRoot || resolvedProbFile.startsWith(capRoot + path.sep)) {
      const finding: CapabilityFinding = {
        severity: prob.severity,
        code: prob.code,
        entity_id: prob.entity_id ?? capability.id,
        message: `${prob.file}: ${prob.message}`,
      };
      if (prob.severity === "error") errors.push(finding);
      else warnings.push(finding);
    }
  }

  // 1. Initiative reference check
  if (capability.manifest.initiative) {
    const exists = model.initiatives.some((i) => i.id === capability.manifest.initiative);
    if (!exists) {
      warnings.push({
        severity: "warning",
        code: "unknown_initiative_ref",
        entity_id: capability.id,
        message: `Capability '${capability.id}' references initiative '${capability.manifest.initiative}' which was not found in initiatives/.`,
      });
    }
  }

  // 2. Projection secret / audience boundary verification
  const projections = checkProjectionBoundaries(capability);
  for (const p of projections) {
    for (const issue of p.issues) {
      errors.push({
        severity: "error",
        code: issue.kind === "leaked_in_picks" ? "projection_secret_leak" : "projection_missing_omit",
        entity_id: p.projection_id,
        message: issue.message,
      });
    }
  }

  // 3. Delivery DAG & per-change readiness
  const changeReadiness = computeChangeReadiness(model, capability);
  for (const cr of changeReadiness) {
    for (const b of cr.blockers) {
      if (b.kind === "dependency_cycle" || b.kind === "unresolved_dependency") {
        errors.push({
          severity: "error",
          code: b.kind,
          entity_id: cr.change_id,
          message: b.message,
        });
      } else if (
        b.kind === "missing_service_test" ||
        b.kind === "missing_contract_test" ||
        b.kind === "missing_e2e_test"
      ) {
        errors.push({
          severity: "error",
          code: b.kind,
          entity_id: cr.change_id,
          message: b.message,
        });
      }
    }
  }

  // 4. Walkthroughs verified_by -> proof.end_to_end_tests & trigger continuity
  const e2eIds = new Set((capability.proof?.end_to_end_tests ?? []).map((t) => t.id));
  const allWalkthroughs =
    capability.walkthroughs?.walkthroughs ?? capability.manifest.walkthroughs ?? [];
  for (const wt of allWalkthroughs) {
    if (capability.proof) {
      for (const ref of wt.verified_by ?? []) {
        if (!e2eIds.has(ref)) {
          errors.push({
            severity: "error",
            code: "unknown_walkthrough_e2e_ref",
            entity_id: wt.id,
            message: `Walkthrough '${wt.id}' verified_by references unknown end_to_end_test '${ref}'.`,
          });
        }
      }
    }

    const reached = new Set<string>();
    wt.steps.forEach((st, idx) => {
      const from = st.from ?? st.system?.from;
      const to =
        st.to ??
        st.system?.to ??
        st.store_diff?.store ??
        st.system?.writes ??
        st.system?.reads ??
        st.system?.busts_cache;
      if (idx === 0 && from) reached.add(from);
      if (
        idx > 0 &&
        from &&
        from.includes(":") &&
        !from.startsWith("actor:") &&
        !from.startsWith("screen:") &&
        !reached.has(from)
      ) {
        warnings.push({
          severity: "warning",
          code: "walkthrough_untriggered_step",
          entity_id: wt.id,
          message: `Walkthrough '${wt.id}' step ${st.number_label ?? st.step} originates from '${from}' without a prior incoming trigger step (e.g. a consume or call arrow into '${from}').`,
        });
        reached.add(from);
      }
      if (to) reached.add(to);
    });
  }

  // 5. Design screen medium file existence & path safety within spaceDir
  const spaceRoot = path.resolve(model.root_dir);
  const designDir = path.join(capability.dir, "design");
  for (const scr of capability.design?.screens ?? []) {
    const medium = scr.medium;
    if (
      (medium.kind === "html-mockup" || medium.kind === "image" || medium.kind === "figma") &&
      medium.path
    ) {
      // Resolve relative to capability/design/ first, fallback to capability dir
      const candidateFromDesign = path.resolve(designDir, medium.path);
      const candidateFromCap = path.resolve(capability.dir, medium.path);
      const resolved = fs.existsSync(candidateFromDesign)
        ? candidateFromDesign
        : candidateFromCap;

      if (!resolved.startsWith(spaceRoot + path.sep) && resolved !== spaceRoot) {
        errors.push({
          severity: "error",
          code: "medium_path_escapes_space",
          entity_id: scr.screen,
          message: `Screen '${scr.screen}' medium path '${medium.path}' escapes the space directory.`,
        });
      } else if (!fs.existsSync(resolved)) {
        warnings.push({
          severity: "warning",
          code: "missing_medium_file",
          entity_id: scr.screen,
          message: `Screen '${scr.screen}' medium file '${medium.path}' does not exist on disk.`,
        });
      }
    }
  }

  // 6. Disposition-aware completeness warnings for build capabilities
  if (disposition === "build" && posture !== "landed" && posture !== "exploring") {
    if (!capability.delivery) {
      warnings.push({
        severity: "warning",
        code: "missing_capability_delivery",
        entity_id: capability.id,
        message: `Build capability '${capability.id}' is missing delivery/delivery.yaml.`,
      });
    }
    if (!capability.proof) {
      warnings.push({
        severity: "warning",
        code: "missing_capability_proof",
        entity_id: capability.id,
        message: `Build capability '${capability.id}' is missing proof/proof.yaml.`,
      });
    }
  }

  // 7. Plain-English & First-Time-Viewer Accessibility Checks
  checkPlainEnglishString(warnings, capability.manifest.title, {
    entityId: capability.id,
    field: "capability.title",
    checkTruncation: true,
    checkRawId: true,
  });
  checkPlainEnglishString(warnings, capability.manifest.brief.problem, {
    entityId: capability.id,
    field: "brief.problem",
    checkRawId: true,
  });
  checkPlainEnglishString(warnings, capability.manifest.brief.context, {
    entityId: capability.id,
    field: "brief.context",
    checkRawId: true,
  });
  checkPlainEnglishString(warnings, capability.manifest.brief.system_context, {
    entityId: capability.id,
    field: "brief.system_context",
    checkRawId: true,
  });
  (capability.manifest.brief.outcomes ?? []).forEach((outcome, i) => {
    checkPlainEnglishString(warnings, outcome, {
      entityId: capability.id,
      field: `brief.outcomes[${i}]`,
      checkRawId: true,
    });
  });

  // Walkthroughs: truncation, raw IDs, and unknown bare/prefixed participant IDs
  const hasModeledSpace = model.systems.length > 0;
  const workspaceEntityIds = collectWorkspaceEntityIds(model);
  const addedEntityIds = collectAddedCapabilityEntityIds(model, capability);
  const knownEntityIds = new Set<string>([...workspaceEntityIds, ...addedEntityIds]);
  for (const wt of allWalkthroughs) {
    checkPlainEnglishString(warnings, wt.title, {
      entityId: wt.id,
      field: `walkthrough(${wt.id}).title`,
      checkTruncation: true,
      checkRawId: true,
    });
    checkPlainEnglishString(warnings, wt.summary, {
      entityId: wt.id,
      field: `walkthrough(${wt.id}).summary`,
      checkTruncation: true,
      checkRawId: true,
    });
    for (const st of wt.steps) {
      const stepTag = `walkthrough(${wt.id}).step[${st.number_label ?? st.step}]`;
      checkPlainEnglishString(warnings, st.title, {
        entityId: wt.id,
        field: `${stepTag}.title`,
        checkTruncation: true,
        checkRawId: true,
      });
      checkPlainEnglishString(warnings, st.api_diff?.summary, {
        entityId: wt.id,
        field: `${stepTag}.api_diff.summary`,
        checkTruncation: true,
        checkRawId: true,
      });
      checkPlainEnglishString(warnings, st.store_diff?.summary, {
        entityId: wt.id,
        field: `${stepTag}.store_diff.summary`,
        checkTruncation: true,
        checkRawId: true,
      });

      const participants: Array<{ role: "from" | "to"; id?: string }> = [
        { role: "from", id: st.from ?? st.system?.from },
        { role: "to", id: st.to ?? st.system?.to },
      ];
      for (const p of participants) {
        if (!p.id) continue;
        const val = p.id.trim();
        if (!val) continue;
        if (val.startsWith("actor:")) continue;
        const hasKnownPrefix = KNOWN_WALKTHROUGH_PREFIXES.some((prefix) => val.startsWith(prefix));
        if (!hasKnownPrefix && !knownEntityIds.has(val)) {
          warnings.push({
            severity: "warning",
            code: "unknown_walkthrough_participant",
            entity_id: wt.id,
            message: `${stepTag}.${p.role} uses bare identifier "${val}" which does not start with actor:/screen:/service:/app:/module:/store:/cache:/topic:/external: and does not match any modeled entity. Prefix human actors with "actor:" so they are not rendered as added services.`,
          });
        } else if (hasModeledSpace && hasKnownPrefix && !knownEntityIds.has(val)) {
          warnings.push({
            severity: "warning",
            code: "unknown_walkthrough_participant",
            entity_id: wt.id,
            message: `${stepTag}.${p.role} references "${val}", which does not match any modeled workspace entity and is not declared with change_kind: added in this capability.`,
          });
        }
      }
    }
  }

  // Topology: target existence for modified/unchanged + missing plain-English change summaries + raw IDs / truncation
  for (const comp of capability.topology?.components ?? []) {
    if (
      hasModeledSpace &&
      (comp.change_kind === "modified" || comp.change_kind === "unchanged") &&
      !knownEntityIds.has(comp.target)
    ) {
      errors.push({
        severity: "error",
        code: "modified_target_not_found",
        entity_id: comp.target,
        message: `Topology component '${comp.target}' is marked '${comp.change_kind}' but does not exist in the workspace model. Use an existing modeled entity ID, scan/model the missing service, or mark it 'added' if this capability introduces it.`,
      });
    }
    const isChanged = comp.change_kind === "added" || comp.change_kind === "modified";
    if (isChanged && !comp.summary?.trim() && !comp.role_summary?.trim()) {
      warnings.push({
        severity: "warning",
        code: "missing_change_summary",
        entity_id: comp.target,
        message: `Topology component '${comp.target}' (${comp.change_kind}) is missing a plain-English summary.`,
      });
    }
    checkPlainEnglishString(warnings, comp.title, {
      entityId: comp.target,
      field: `topology(${comp.target}).title`,
      checkTruncation: true,
      checkRawId: true,
    });
    checkPlainEnglishString(warnings, comp.summary, {
      entityId: comp.target,
      field: `topology(${comp.target}).summary`,
      checkTruncation: true,
      checkRawId: true,
    });
    for (const wi of comp.work_items ?? []) {
      checkPlainEnglishString(warnings, wi.title, {
        entityId: comp.target,
        field: `topology(${comp.target}).work_items[${wi.number}].title`,
        checkTruncation: true,
        checkRawId: true,
      });
      checkPlainEnglishString(warnings, wi.summary, {
        entityId: comp.target,
        field: `topology(${comp.target}).work_items[${wi.number}].summary`,
        checkTruncation: true,
        checkRawId: true,
      });
      for (const api of wi.api_changes ?? []) {
        if ((api.change_kind === "added" || api.change_kind === "modified") && !api.summary?.trim()) {
          warnings.push({
            severity: "warning",
            code: "missing_change_summary",
            entity_id: api.surface ?? api.path,
            message: `API change '${api.method ? `${api.method} ` : ""}${api.path}' (${api.change_kind}) in '${comp.target}' is missing a plain-English summary.`,
          });
        }
        checkPlainEnglishString(warnings, api.summary, {
          entityId: api.surface ?? api.path,
          field: `api_changes(${api.path}).summary`,
          checkTruncation: true,
          checkRawId: true,
        });
      }
      for (const dc of wi.data_changes ?? []) {
        if ((dc.change_kind === "added" || dc.change_kind === "modified") && !dc.summary?.trim()) {
          warnings.push({
            severity: "warning",
            code: "missing_change_summary",
            entity_id: `${dc.store}/${dc.table}`,
            message: `Data change '${dc.store}/${dc.table}' (${dc.change_kind}) in '${comp.target}' is missing a plain-English summary.`,
          });
        }
        checkPlainEnglishString(warnings, dc.summary, {
          entityId: `${dc.store}/${dc.table}`,
          field: `data_changes(${dc.table}).summary`,
          checkTruncation: true,
          checkRawId: true,
        });
      }
    }
  }

  // Proof: check given / when / then / title for truncation and raw IDs
  for (const st of capability.proof?.service_tests ?? []) {
    checkPlainEnglishString(warnings, st.title, { entityId: st.id, field: `service_test(${st.id}).title`, checkTruncation: true, checkRawId: true });
    checkPlainEnglishString(warnings, st.given, { entityId: st.id, field: `service_test(${st.id}).given`, checkTruncation: true, checkRawId: true });
    checkPlainEnglishString(warnings, st.when, { entityId: st.id, field: `service_test(${st.id}).when`, checkTruncation: true, checkRawId: true });
    checkPlainEnglishThen(warnings, st.then, st.id, `service_test(${st.id})`);
  }
  for (const ct of capability.proof?.contract_tests ?? []) {
    checkPlainEnglishString(warnings, ct.title, { entityId: ct.id, field: `contract_test(${ct.id}).title`, checkTruncation: true, checkRawId: true });
    checkPlainEnglishString(warnings, ct.given, { entityId: ct.id, field: `contract_test(${ct.id}).given`, checkTruncation: true, checkRawId: true });
    checkPlainEnglishString(warnings, ct.when, { entityId: ct.id, field: `contract_test(${ct.id}).when`, checkTruncation: true, checkRawId: true });
    checkPlainEnglishThen(warnings, ct.then, ct.id, `contract_test(${ct.id})`);
  }
  for (const et of capability.proof?.end_to_end_tests ?? []) {
    checkPlainEnglishString(warnings, et.title, { entityId: et.id, field: `end_to_end_test(${et.id}).title`, checkTruncation: true, checkRawId: true });
    checkPlainEnglishString(warnings, et.given, { entityId: et.id, field: `end_to_end_test(${et.id}).given`, checkTruncation: true, checkRawId: true });
    checkPlainEnglishString(warnings, et.when, { entityId: et.id, field: `end_to_end_test(${et.id}).when`, checkTruncation: true, checkRawId: true });
    checkPlainEnglishThen(warnings, et.then, et.id, `end_to_end_test(${et.id})`);
  }

  const amendmentSummary = summarizeAmendments(capability);

  return {
    capability_id: capability.id,
    slug: capability.slug,
    disposition,
    posture,
    passed: errors.length === 0,
    errors,
    warnings,
    projections,
    change_readiness: changeReadiness,
    amendment_summary: amendmentSummary,
  };
}

// ── Tiered Capability Revision Evaluation ───────────────────────────────────

/**
 * Evaluates a single capability revision using tiered validation:
 * - `in_review`: full `evaluateCapability()` on the revision snapshot + revision metadata & staleness checks.
 * - `rejected` / `superseded` / `accepted`: validates `revision.yaml` metadata & required fields only
 *   (does NOT run live Space entity checks against historical snapshots).
 */
export function evaluateCapabilityRevision(
  model: SpaceModel,
  capability: LoadedCapability,
  revision: LoadedCapabilityRevision,
): CapabilityRevisionEvaluationReport {
  const revDir = path.resolve(revision.dir);
  const revMetaPath = path.join(revDir, "revision.yaml");
  const isStale = revision.meta.status === "in_review" && revision.meta.base_tree_sha256 !== capability.tree_sha256;

  if (revision.meta.status !== "in_review") {
    const errors: CapabilityFinding[] = [];
    const warnings: CapabilityFinding[] = [];

    for (const prob of model.problems) {
      if (!prob.file) continue;
      const resolvedProbFile = path.resolve(model.root_dir, prob.file);
      if (resolvedProbFile === revMetaPath) {
        const finding: CapabilityFinding = {
          severity: prob.severity,
          code: prob.code,
          entity_id: prob.entity_id ?? capability.id,
          message: `${prob.file}: ${prob.message}`,
        };
        if (prob.severity === "error") errors.push(finding);
        else warnings.push(finding);
      }
    }

    if (revision.meta.status === "rejected" && !revision.meta.decision_note?.trim()) {
      errors.push({
        severity: "error",
        code: "missing_rejection_note",
        entity_id: revision.meta.id,
        message: `Rejected revision '${revision.meta.id}' on '${capability.id}' must include a non-empty decision_note.`,
      });
    }

    return {
      capability_id: capability.id,
      slug: capability.slug,
      disposition: revision.snapshot.manifest.approach.disposition,
      posture: revision.snapshot.manifest.posture,
      revision_id: revision.meta.id,
      status: revision.meta.status,
      base_rev_id: revision.meta.base_rev_id,
      is_stale: false,
      validation_tier: "metadata_only",
      passed: errors.length === 0,
      errors,
      warnings,
      projections: [],
      change_readiness: [],
      amendment_summary: summarizeAmendments(revision.snapshot),
    };
  }

  // Full evaluation for in_review revisions
  const baseReport = evaluateCapability(model, revision.snapshot);
  const errors = [...baseReport.errors];
  const warnings = [...baseReport.warnings];

  // Validate base_rev_id references a known revision or "initial"
  const knownBaseIds = new Set<string>(["initial"]);
  if (capability.manifest.revision?.id) {
    knownBaseIds.add(capability.manifest.revision.id);
  }
  for (const r of capability.revisions) {
    if (r.meta.id !== revision.meta.id) {
      knownBaseIds.add(r.meta.id);
    }
  }
  if (!revision.meta.base_rev_id?.trim() || !knownBaseIds.has(revision.meta.base_rev_id)) {
    errors.push({
      severity: "error",
      code: "invalid_base_rev_id",
      entity_id: revision.meta.id,
      message: `Revision '${revision.meta.id}' references unknown base_rev_id '${revision.meta.base_rev_id}'. Expected 'initial', current root revision, or an archived revision ID.`,
    });
  }

  if (isStale) {
    warnings.push({
      severity: "warning",
      code: "stale_revision_base",
      entity_id: revision.meta.id,
      message: `Revision '${revision.meta.id}' is stale: base_tree_sha256 (${revision.meta.base_tree_sha256.slice(0, 12)}) does not match current accepted root (${capability.tree_sha256.slice(0, 12)}). Rebase before accepting.`,
    });
  }

  return {
    ...baseReport,
    revision_id: revision.meta.id,
    status: revision.meta.status,
    base_rev_id: revision.meta.base_rev_id,
    is_stale: isStale,
    validation_tier: "full",
    passed: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * Checks a list of changed workspace-relative file paths (e.g. from a PR diff) for
 * unintended edits to an accepted capability root while proposing an `in_review` revision
 * of that same capability.
 */
export function checkUnintendedRootEditsDuringProposal(
  changedFiles: readonly string[],
): readonly CapabilityFinding[] {
  const revEditedSlugs = new Map<string, Set<string>>();
  const rootEditedFiles = new Map<string, string[]>();

  for (const rawFile of changedFiles) {
    const norm = rawFile.split(path.sep).join("/").replace(/^\.\//, "");
    const revMatch = norm.match(/(?:^|\/)capabilities\/([^/]+)\/revisions\/([^/]+)\//);
    if (revMatch) {
      const slug = revMatch[1]!;
      const revSlug = revMatch[2]!;
      const set = revEditedSlugs.get(slug) ?? new Set<string>();
      set.add(revSlug);
      revEditedSlugs.set(slug, set);
      continue;
    }
    const rootMatch = norm.match(/(?:^|\/)capabilities\/([^/]+)\/(.+)$/);
    if (rootMatch) {
      const slug = rootMatch[1]!;
      const rel = rootMatch[2]!;
      if (rel.startsWith("revisions/") || rel.startsWith("reviews/")) continue;
      const list = rootEditedFiles.get(slug) ?? [];
      list.push(norm);
      rootEditedFiles.set(slug, list);
    }
  }

  const findings: CapabilityFinding[] = [];
  for (const [slug, revSlugs] of revEditedSlugs.entries()) {
    const rootFiles = rootEditedFiles.get(slug);
    if (rootFiles && rootFiles.length > 0) {
      findings.push({
        severity: "error",
        code: "unintended_root_edit_during_proposal",
        entity_id: `capability:${slug}`,
        message: `Capability '${slug}' has both revision edits (${[...revSlugs].join(", ")}) and accepted root edits (${rootFiles.join(", ")}). Proposing a revision must not modify the accepted root directly.`,
      });
    }
  }
  return findings;
}

/**
 * Summarizes all `in_review` capability revisions across a Space (or for a single capability).
 */
export function summarizeInReviewRevisions(
  model: SpaceModel,
  capabilitySlug?: string,
): InReviewRevisionsSummary {
  const refs: InReviewRevisionRef[] = [];
  for (const cap of model.capabilities) {
    if (capabilitySlug && cap.slug !== capabilitySlug) continue;
    for (const rev of cap.revisions) {
      if (rev.meta.status !== "in_review") continue;
      refs.push({
        capability_id: cap.id,
        capability_slug: cap.slug,
        revision_id: rev.meta.id,
        summary: rev.meta.summary,
        author: rev.meta.author,
        is_stale: rev.is_stale,
        ...(rev.meta.issue ? { issue: rev.meta.issue } : {}),
        ...(rev.meta.propose_pr ? { propose_pr: rev.meta.propose_pr } : {}),
      });
    }
  }
  return {
    in_review_count: refs.length,
    in_review_revisions: refs,
  };
}

// ── Initiative Evaluation ───────────────────────────────────────────────────

export function evaluateInitiative(
  model: SpaceModel,
  initiative: LoadedInitiative,
): InitiativeEvaluationReport {
  const errors: CapabilityFinding[] = [];
  const warnings: CapabilityFinding[] = [];
  const capById = new Map(model.capabilities.map((c) => [c.id, c]));

  const byDisposition: Record<string, number> = {};
  const byPosture: Record<string, number> = {};
  let readyChanges = 0;
  let blockedChanges = 0;
  let draftChanges = 0;

  for (const ref of initiative.manifest.capabilities) {
    const cap = capById.get(ref.capability);
    if (!cap) {
      errors.push({
        severity: "error",
        code: "missing_initiative_capability",
        entity_id: initiative.id,
        message: `Initiative '${initiative.id}' references capability '${ref.capability}' which does not exist in capabilities/.`,
      });
      continue;
    }
    const disp = cap.manifest.approach.disposition;
    const post = cap.manifest.posture;
    byDisposition[disp] = (byDisposition[disp] ?? 0) + 1;
    byPosture[post] = (byPosture[post] ?? 0) + 1;

    const readiness = computeChangeReadiness(model, cap);
    for (const cr of readiness) {
      if (cr.status === "ready") readyChanges++;
      else if (cr.status === "blocked") blockedChanges++;
      else draftChanges++;
    }
  }

  for (const journey of initiative.manifest.journeys ?? []) {
    for (const touch of journey.touches) {
      if (touch.startsWith("capability:") && !capById.has(touch)) {
        errors.push({
          severity: "error",
          code: "missing_journey_capability",
          entity_id: journey.id,
          message: `Journey '${journey.id}' in initiative '${initiative.id}' touches unknown capability '${touch}'.`,
        });
      }
    }
  }

  // Plain-English checks on initiative prose
  checkPlainEnglishString(warnings, initiative.manifest.title, {
    entityId: initiative.id,
    field: "initiative.title",
    checkTruncation: true,
    checkRawId: true,
  });
  checkPlainEnglishString(warnings, initiative.manifest.summary, {
    entityId: initiative.id,
    field: "initiative.summary",
    checkTruncation: true,
    checkRawId: true,
  });
  checkPlainEnglishString(warnings, initiative.manifest.system_context, {
    entityId: initiative.id,
    field: "initiative.system_context",
    checkRawId: true,
  });
  (initiative.manifest.outcomes ?? []).forEach((outcome, i) => {
    checkPlainEnglishString(warnings, outcome, {
      entityId: initiative.id,
      field: `initiative.outcomes[${i}]`,
      checkRawId: true,
    });
  });
  for (const journey of initiative.manifest.journeys ?? []) {
    checkPlainEnglishString(warnings, journey.summary, {
      entityId: journey.id,
      field: `journey(${journey.id}).summary`,
      checkTruncation: true,
      checkRawId: true,
    });
  }

  return {
    initiative_id: initiative.id,
    slug: initiative.slug,
    passed: errors.length === 0,
    errors,
    warnings,
    rollup: {
      total_capabilities: initiative.manifest.capabilities.length,
      by_disposition: byDisposition,
      by_posture: byPosture,
      ready_changes: readyChanges,
      blocked_changes: blockedChanges,
      draft_changes: draftChanges,
    },
  };
}

// ── Visual Proof Coverage Computation ───────────────────────────────────────

export interface ComponentCoverageItem {
  readonly entity_id: string;
  readonly change_kind: CapabilityChangeKind;
  readonly covered: boolean;
  readonly test_ids: readonly string[];
}

export interface ConnectionCoverageItem {
  readonly from: string;
  readonly to: string;
  readonly surface?: string;
  readonly covered: boolean;
  readonly test_ids: readonly string[];
}

export interface JourneyCoverageItem {
  readonly walkthrough_id: string;
  readonly title: string;
  readonly covered: boolean;
  readonly test_ids: readonly string[];
}

export interface CoverageGapItem {
  readonly kind: "component" | "connection" | "journey";
  readonly label: string;
  readonly entity_id?: string;
  readonly from?: string;
  readonly to?: string;
}

export interface CapabilityCoveragePayload {
  readonly components: readonly ComponentCoverageItem[];
  readonly connections: readonly ConnectionCoverageItem[];
  readonly journeys: readonly JourneyCoverageItem[];
  readonly uncovered_gaps: readonly CoverageGapItem[];
}

function isRunnableComponentId(entityId: string): boolean {
  return (
    entityId.startsWith("service:") ||
    entityId.startsWith("app:") ||
    entityId.startsWith("module:")
  );
}

function isNonContractSeamEndpoint(entityId: string): boolean {
  return (
    entityId.startsWith("actor:") ||
    entityId.startsWith("screen:") ||
    entityId.startsWith("store:") ||
    entityId.startsWith("cache:")
  );
}

function contractTestReferencesTopic(
  ct: {
    readonly id: string;
    readonly title?: string;
    readonly surface?: string;
    readonly given?: string;
    readonly statement?: string;
  },
  topicId: string,
  topicMessages: ReadonlySet<string>,
): boolean {
  const topicSlug = topicId.replace(/^topic:/, "").toLowerCase();
  const topicIdLower = topicId.toLowerCase();
  const haystack = [ct.surface, ct.id, ct.title, ct.given, ct.statement]
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .join(" ")
    .toLowerCase();
  if (haystack.includes(topicIdLower) || (topicSlug.length > 0 && haystack.includes(topicSlug))) {
    return true;
  }
  for (const msg of topicMessages) {
    if (msg.length > 0 && haystack.includes(msg.toLowerCase())) {
      return true;
    }
  }
  return false;
}

export function computeCapabilityCoverage(
  capability: LoadedCapabilitySnapshot,
): CapabilityCoveragePayload {
  const serviceTests = capability.proof?.service_tests ?? [];
  const contractTests = capability.proof?.contract_tests ?? [];
  const e2eTests = capability.proof?.end_to_end_tests ?? [];
  const changes = capability.delivery?.changes ?? [];
  const walkthroughs =
    capability.walkthroughs?.walkthroughs ?? capability.manifest.walkthroughs ?? [];

  const uncoveredGaps: CoverageGapItem[] = [];

  // 1. Component coverage (runnable components only: service:*, app:*, module:*)
  const changeTargetById = new Map<string, string>();
  const serviceTestIdsByTargetFromDelivery = new Map<string, Set<string>>();
  for (const ch of changes) {
    changeTargetById.set(ch.id, ch.target);
    const set = serviceTestIdsByTargetFromDelivery.get(ch.target) ?? new Set<string>();
    for (const stId of ch.service_tests ?? []) {
      set.add(stId);
    }
    serviceTestIdsByTargetFromDelivery.set(ch.target, set);
  }

  const touchedComponents = new Map<string, CapabilityChangeKind>();
  for (const comp of capability.topology?.components ?? []) {
    if (comp.change_kind !== "unchanged" && isRunnableComponentId(comp.target)) {
      touchedComponents.set(comp.target, comp.change_kind);
    }
  }
  for (const ch of changes) {
    if (isRunnableComponentId(ch.target) && !touchedComponents.has(ch.target)) {
      touchedComponents.set(ch.target, "modified");
    }
  }

  const components: ComponentCoverageItem[] = [];
  for (const [entityId, changeKind] of touchedComponents.entries()) {
    const matchedIds = new Set<string>();
    const fromDelivery = serviceTestIdsByTargetFromDelivery.get(entityId);
    for (const st of serviceTests) {
      if (
        st.component === entityId ||
        (st.change && changeTargetById.get(st.change) === entityId) ||
        (fromDelivery && fromDelivery.has(st.id))
      ) {
        matchedIds.add(st.id);
      }
    }
    const testIds = [...matchedIds];
    const covered = testIds.length > 0;
    components.push({
      entity_id: entityId,
      change_kind: changeKind,
      covered,
      test_ids: testIds,
    });
    if (!covered) {
      uncoveredGaps.push({
        kind: "component",
        label: `${entityId} has no isolated service tests`,
        entity_id: entityId,
      });
    }
  }

  // Build topic producer/consumer/message indexes from topology & walkthroughs
  const topicProducers = new Map<string, Set<string>>();
  const topicConsumers = new Map<string, Set<string>>();
  const topicMessages = new Map<string, Set<string>>();
  const addToMapSet = (map: Map<string, Set<string>>, key: string, val: string) => {
    const set = map.get(key) ?? new Set<string>();
    set.add(val);
    map.set(key, set);
  };

  for (const comp of capability.topology?.components ?? []) {
    for (const wi of comp.work_items ?? []) {
      for (const ec of wi.event_changes ?? []) {
        if (!ec.topic) continue;
        if (ec.direction === "publishes") {
          addToMapSet(topicProducers, ec.topic, comp.target);
        } else if (ec.direction === "consumes") {
          addToMapSet(topicConsumers, ec.topic, comp.target);
        }
        if (ec.event) {
          addToMapSet(topicMessages, ec.topic, ec.event);
        }
      }
    }
  }

  // 2. Connection / contract seam coverage
  const seamMap = new Map<string, { from: string; to: string; surface?: string }>();
  const registerSeam = (from: string, to: string, surface?: string) => {
    const key = `${from}->${to}`;
    const existing = seamMap.get(key);
    if (!existing) {
      seamMap.set(key, { from, to, ...(surface ? { surface } : {}) });
    } else if (!existing.surface && surface) {
      seamMap.set(key, { from, to, surface });
    }
  };

  for (const wt of walkthroughs) {
    for (const step of wt.steps) {
      if (step.kind === "return") continue;
      const from = step.from ?? step.system?.from;
      const to = step.to ?? step.system?.to;
      if (!from || !to || from === to) continue;
      if (isNonContractSeamEndpoint(from) || isNonContractSeamEndpoint(to)) continue;
      if (to.startsWith("topic:")) addToMapSet(topicProducers, to, from);
      if (from.startsWith("topic:")) addToMapSet(topicConsumers, from, to);
      const surface =
        step.api_diff?.surface ??
        step.system?.edge ??
        (step.api_diff?.method && step.api_diff?.path
          ? `${step.api_diff.method} ${step.api_diff.path}`
          : undefined);
      registerSeam(from, to, surface);
    }
  }
  for (const ct of contractTests) {
    registerSeam(ct.from, ct.to, ct.surface);
  }

  const connections: ConnectionCoverageItem[] = [];
  for (const seam of seamMap.values()) {
    const testIds = contractTests
      .filter((ct) => {
        if (ct.from === seam.from && ct.to === seam.to) return true;
        // Producer -> topic seam matched by producer -> consumer contract test on this topic/message
        if (seam.to.startsWith("topic:") && !seam.from.startsWith("topic:")) {
          const topicId = seam.to;
          const msgs = topicMessages.get(topicId) ?? new Set<string>();
          const consumers = topicConsumers.get(topicId);
          if (ct.from === seam.from) {
            if (contractTestReferencesTopic(ct, topicId, msgs)) return true;
            if (consumers?.has(ct.to) && seam.surface && ct.surface?.toLowerCase().includes(topicId.replace(/^topic:/, "").toLowerCase())) {
              return true;
            }
          }
        }
        // Topic -> consumer seam matched by producer -> consumer contract test on this topic/message
        if (seam.from.startsWith("topic:") && !seam.to.startsWith("topic:")) {
          const topicId = seam.from;
          const msgs = topicMessages.get(topicId) ?? new Set<string>();
          const producers = topicProducers.get(topicId);
          if (ct.to === seam.to) {
            if (contractTestReferencesTopic(ct, topicId, msgs)) return true;
            if (producers?.has(ct.from) && seam.surface && ct.surface?.toLowerCase().includes(topicId.replace(/^topic:/, "").toLowerCase())) {
              return true;
            }
          }
        }
        return false;
      })
      .map((ct) => ct.id);
    const covered = testIds.length > 0;
    connections.push({
      from: seam.from,
      to: seam.to,
      ...(seam.surface ? { surface: seam.surface } : {}),
      covered,
      test_ids: testIds,
    });
    if (!covered) {
      uncoveredGaps.push({
        kind: "connection",
        label: `${seam.from} → ${seam.to}${seam.surface ? ` (${seam.surface})` : ""} has no contract test`,
        from: seam.from,
        to: seam.to,
      });
    }
  }

  // 3. End-to-end journey coverage
  const journeys: JourneyCoverageItem[] = [];
  for (const wt of walkthroughs) {
    const verifiedSet = new Set(wt.verified_by ?? []);
    const testIds = e2eTests
      .filter(
        (et) =>
          verifiedSet.has(et.id) ||
          et.walkthrough === wt.id ||
          (et.walkthroughs ?? []).includes(wt.id),
      )
      .map((et) => et.id);
    const covered = testIds.length > 0;
    journeys.push({
      walkthrough_id: wt.id,
      title: wt.title,
      covered,
      test_ids: testIds,
    });
    if (!covered) {
      uncoveredGaps.push({
        kind: "journey",
        label: `Walkthrough "${wt.title}" has no end-to-end test`,
        entity_id: wt.id,
      });
    }
  }

  return {
    components,
    connections,
    journeys,
    uncovered_gaps: uncoveredGaps,
  };
}
