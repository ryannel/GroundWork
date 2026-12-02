import type {
  GapAxis,
  GapBucketSummary,
  GapCode,
  GapEntry,
  GapLedger,
  GapSeverity,
  ModelingDepth,
} from "@groundwork/schema";
import type { SpaceCompletenessReport } from "./completeness.js";
import type { SpaceIndex } from "./index-builder.js";
import type { SpaceModel } from "./model.js";
import type { StepGraph } from "./step-graph.js";

const SEVERITY_ORDER: Readonly<Record<GapSeverity, number>> = {
  error: 0,
  warning: 1,
  info: 2,
};

const AXIS_ORDER: Readonly<Record<GapAxis, number>> = {
  integrity: 0,
  coverage: 1,
  depth: 2,
  freshness: 3,
  orientation: 4,
  scanner: 5,
};

/** Single gate policy: determines whether a gap code blocks `workspace check`. */
export function classifyGapBlocking(
  code: GapCode,
  opts: { readonly depth?: ModelingDepth; readonly systemMapped?: boolean } = {},
): { readonly severity: GapSeverity; readonly blocking: boolean } {
  const isFull = (opts.depth ?? "full") === "full" && opts.systemMapped !== false;

  switch (code) {
    case "missing_required_file":
    case "invalid_schema":
    case "duplicate_id":
    case "duplicate_handler_trigger":
    case "duplicate_step_id":
    case "unresolved_ref":
    case "orientation_missing_path":
    case "orientation_non_relative_path":
    case "orientation_catchall_path":
      return { severity: "error", blocking: true };

    case "missing_handler":
    case "unmodeled_trigger":
    case "unmodeled_store_table":
    case "unmodeled_topic_message":
    case "unmodeled_connection":
    case "observed_edge_unpromoted":
      return isFull
        ? { severity: "error", blocking: true }
        : { severity: "warning", blocking: false };

    case "unreachable_step_effect":
    case "unreferenced_procedure":
    case "unclaimed_repo":
    case "unclaimed_package_root":
    case "spec_code_discrepancy":
    case "unresolved_call":
    case "unowned_resource":
    case "repo_unscanned":
    case "repo_stale":
    case "repo_remote_ahead":
    case "scanner_outdated":
    case "repo_missing_path":
    case "cite_moved":
    case "cite_changed":
    case "cite_missing_file":
    case "cite_invalid":
    case "doc_cite_stale":
    case "missing_orientation":
    case "orientation_low_coverage":
    case "mechanical_component_does":
    case "unknown_language":
    case "unsupported_framework":
    case "dynamic_outbound_urls":
    case "sparse_checkout_suspected":
    case "zero_surface_package":
    case "scanner_gap":
      return { severity: "warning", blocking: false };

    case "unmapped_system":
    case "contract_only_component":
    case "deferred_surface":
      return { severity: "info", blocking: false };
  }
}

function emptyBucket(): {
  total: number;
  blocking: number;
  by_severity: Record<GapSeverity, number>;
  by_axis: Record<GapAxis, number>;
} {
  return {
    total: 0,
    blocking: 0,
    by_severity: { error: 0, warning: 0, info: 0 },
    by_axis: {
      integrity: 0,
      coverage: 0,
      depth: 0,
      freshness: 0,
      orientation: 0,
      scanner: 0,
    },
  };
}

function addToBucket(
  bucket: ReturnType<typeof emptyBucket>,
  entry: GapEntry,
): void {
  bucket.total++;
  if (entry.blocking) bucket.blocking++;
  bucket.by_severity[entry.severity]++;
  bucket.by_axis[entry.axis]++;
}

/** Build a deterministically sorted, deduplicated GapLedger from raw GapEntries. */
export function buildGapLedger(spaceId: string, rawEntries: readonly GapEntry[]): GapLedger {
  const deduped = new Map<string, GapEntry>();
  for (const e of rawEntries) {
    const existing = deduped.get(e.id);
    if (!existing || SEVERITY_ORDER[e.severity] < SEVERITY_ORDER[existing.severity]) {
      deduped.set(e.id, e);
    }
  }

  const entries = [...deduped.values()].sort((a, b) => {
    const sev = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sev !== 0) return sev;
    const ax = AXIS_ORDER[a.axis] - AXIS_ORDER[b.axis];
    if (ax !== 0) return ax;
    const sys = (a.subject.system_id ?? "").localeCompare(b.subject.system_id ?? "");
    if (sys !== 0) return sys;
    const comp = (a.subject.component_id ?? "").localeCompare(b.subject.component_id ?? "");
    if (comp !== 0) return comp;
    const code = a.code.localeCompare(b.code);
    if (code !== 0) return code;
    return a.id.localeCompare(b.id);
  });

  const root = emptyBucket();
  let autofixable = 0;
  const byCode: Record<string, number> = {};
  const bySystem = new Map<string, ReturnType<typeof emptyBucket>>();
  const byComponent = new Map<string, ReturnType<typeof emptyBucket>>();

  for (const e of entries) {
    addToBucket(root, e);
    if (e.remediation.autofixable) autofixable++;
    byCode[e.code] = (byCode[e.code] ?? 0) + 1;

    if (e.subject.system_id) {
      let b = bySystem.get(e.subject.system_id);
      if (!b) {
        b = emptyBucket();
        bySystem.set(e.subject.system_id, b);
      }
      addToBucket(b, e);
    }
    if (e.subject.component_id) {
      let b = byComponent.get(e.subject.component_id);
      if (!b) {
        b = emptyBucket();
        byComponent.set(e.subject.component_id, b);
      }
      addToBucket(b, e);
    }
  }

  const by_system: Record<string, GapBucketSummary> = {};
  for (const [k, v] of bySystem.entries()) by_system[k] = v;
  const by_component: Record<string, GapBucketSummary> = {};
  for (const [k, v] of byComponent.entries()) by_component[k] = v;

  return {
    space_id: spaceId,
    entries,
    summary: {
      ...root,
      autofixable,
      by_code: byCode,
    },
    by_system,
    by_component,
  };
}

function mapProblemCodeToGap(code: string): { readonly code: GapCode; readonly axis: GapAxis } {
  if (code.startsWith("orientation_")) {
    return { code: "orientation_low_coverage", axis: "orientation" };
  }
  switch (code) {
    case "missing_required_file":
      return { code: "missing_required_file", axis: "integrity" };
    case "invalid_schema":
      return { code: "invalid_schema", axis: "integrity" };
    case "duplicate_id":
      return { code: "duplicate_id", axis: "integrity" };
    case "duplicate_handler_trigger":
      return { code: "duplicate_handler_trigger", axis: "integrity" };
    case "unreferenced_procedure":
      return { code: "unreferenced_procedure", axis: "depth" };
    default:
      return { code: "unresolved_ref", axis: "integrity" };
  }
}

function mapModelGapKind(kind: string): { readonly code: GapCode; readonly axis: GapAxis } {
  switch (kind) {
    case "unmapped_system":
      return { code: "unmapped_system", axis: "depth" };
    case "unresolved_call":
      return { code: "unresolved_call", axis: "depth" };
    case "unowned_resource":
      return { code: "unowned_resource", axis: "depth" };
    case "observed_edge_unpromoted":
      return { code: "observed_edge_unpromoted", axis: "depth" };
    case "unmodeled_connection":
      return { code: "unmodeled_connection", axis: "coverage" };
    case "unmodeled_trigger":
      return { code: "unmodeled_trigger", axis: "coverage" };
    case "unmodeled_store_table":
      return { code: "unmodeled_store_table", axis: "coverage" };
    case "unmodeled_topic_message":
      return { code: "unmodeled_topic_message", axis: "coverage" };
    case "missing_handler":
      return { code: "missing_handler", axis: "depth" };
    case "scanner_gap":
      return { code: "scanner_gap", axis: "scanner" };
    default:
      return { code: "unresolved_ref", axis: "integrity" };
  }
}

/**
 * Unifies SpaceIndex problems, ModelGaps, Completeness findings, and StepGraph diagnostics
 * into a single deduplicated, deterministically sorted GapLedger.
 */
export function buildSpaceGapLedger(args: {
  readonly model: SpaceModel;
  readonly index: SpaceIndex;
  readonly completeness: SpaceCompletenessReport;
  readonly stepGraph: StepGraph;
}): GapLedger {
  const { model, index, completeness, stepGraph } = args;
  const entries: GapEntry[] = [];

  const compToSys = new Map<string, string>();
  const compDepth = new Map<string, ModelingDepth | undefined>();
  const sysMapped = new Map<string, boolean>();
  for (const sys of model.systems) {
    sysMapped.set(sys.id, sys.system.mapped);
    for (const comp of sys.components) {
      compToSys.set(comp.id, sys.id);
      compDepth.set(comp.id, comp.component.depth);
    }
  }

  for (let i = 0; i < index.problems.length; i++) {
    const p = index.problems[i]!;
    const mapped = mapProblemCodeToGap(p.code);
    const ref = p.entity_id ? index.byId.get(p.entity_id) : undefined;
    const compId = ref?.component_id;
    const sysId = ref?.system_id ?? (compId ? compToSys.get(compId) : undefined);
    const gate = classifyGapBlocking(mapped.code, {
      depth: compId ? compDepth.get(compId) : undefined,
      systemMapped: sysId ? sysMapped.get(sysId) : undefined,
    });
    const severity: GapSeverity = p.severity === "error" ? "error" : gate.severity;
    entries.push({
      id: `gap:${mapped.code}:${p.entity_id ?? p.file ?? i}`,
      code: mapped.code,
      axis: mapped.axis,
      severity,
      blocking: severity === "error" || gate.blocking,
      message: p.message,
      subject: {
        ...(sysId ? { system_id: sysId } : {}),
        ...(compId ? { component_id: compId } : {}),
        ...(p.entity_id ? { entity_id: p.entity_id } : {}),
      },
      ...(p.file ? { location: { model_file: p.file } } : {}),
      remediation: {
        kind: "author_yaml",
        summary: `Fix ${p.code} in ${p.file ?? "workspace model"}`,
        ...(p.file ? { target_file: p.file } : {}),
        autofixable: false,
      },
    });
  }

  for (let i = 0; i < index.gaps.length; i++) {
    const g = index.gaps[i]!;
    const mapped = mapModelGapKind(g.kind);
    const ref = index.byId.get(g.entity_id);
    const compId = ref?.component_id ?? (compToSys.has(g.entity_id) ? g.entity_id : undefined);
    const sysId = ref?.system_id ?? (compId ? compToSys.get(compId) : g.entity_id.startsWith("system:") ? g.entity_id : undefined);
    const gate = classifyGapBlocking(mapped.code, {
      depth: compId ? compDepth.get(compId) : undefined,
      systemMapped: sysId ? sysMapped.get(sysId) : undefined,
    });
    entries.push({
      id: `gap:${mapped.code}:${g.entity_id}:${i}`,
      code: mapped.code,
      axis: mapped.axis,
      severity: gate.severity,
      blocking: gate.blocking,
      message: g.detail,
      subject: {
        ...(sysId ? { system_id: sysId } : {}),
        ...(compId ? { component_id: compId } : {}),
        entity_id: g.entity_id,
      },
      remediation: {
        kind: mapped.axis === "coverage" ? "triage_with_approval" : "author_yaml",
        summary: `Resolve ${g.kind} for ${g.entity_id}`,
        autofixable: false,
      },
    });
  }

  for (const dup of stepGraph.duplicateStepIds) {
    entries.push({
      id: `gap:duplicate_step_id:${dup.owner_id}#${dup.local_id}`,
      code: "duplicate_step_id",
      axis: "integrity",
      severity: "error",
      blocking: true,
      message: `Duplicate step id '${dup.local_id}' inside '${dup.owner_id}'`,
      subject: { entity_id: dup.owner_id },
      location: { model_file: dup.source_file },
      remediation: {
        kind: "author_yaml",
        summary: `Rename duplicate step '${dup.local_id}' in ${dup.source_file}`,
        target_file: dup.source_file,
        autofixable: false,
      },
    });
  }

  for (const mal of stepGraph.malformedSteps) {
    entries.push({
      id: `gap:unreachable_step_effect:${mal.step_id}`,
      code: "unreachable_step_effect",
      axis: "integrity",
      severity: "warning",
      blocking: false,
      message: `${mal.reason} (${mal.step_id})`,
      subject: {
        component_id: mal.component_id,
        system_id: compToSys.get(mal.component_id),
        entity_id: mal.owner_id,
      },
      location: { model_file: mal.source_file },
      remediation: {
        kind: "author_yaml",
        summary: `Split multi-effect step '${mal.step_id}' into separate sequential steps`,
        target_file: mal.source_file,
        autofixable: false,
      },
    });
  }

  for (const repoKey of completeness.unclaimed_repos) {
    entries.push({
      id: `gap:unclaimed_repo:${repoKey}`,
      code: "unclaimed_repo",
      axis: "coverage",
      severity: "warning",
      blocking: false,
      message: `Scanned repository '${repoKey}' is not claimed by any system home`,
      subject: { repo_key: repoKey },
      remediation: {
        kind: "author_yaml",
        summary: `Claim repo '${repoKey}' under a system's homes: map`,
        autofixable: false,
      },
    });
  }

  return buildGapLedger(model.config.id, entries);
}
