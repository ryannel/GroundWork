import { createHash } from "node:crypto";
import type {
  GapAxis,
  GapBucketSummary,
  GapCode,
  GapEntry,
  GapLedger,
  GapSeverity,
  ModelingDepth,
  SurfaceKind,
} from "@groundwork/schema";
import { buildSpaceBindings, type SpaceBindingIndex } from "./binding.js";
import { collectSpaceCitations, type IndexedCitation } from "./cites.js";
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

function shortHash(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex").slice(0, 10);
}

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
    case "unrecognized_model_file":
    case "external_shadows_internal":
    case "redundant_surface":
    case "scaffold_handler":
    case "unclassified_store":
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

function surfaceKindToCoverageGapCode(kind: SurfaceKind): GapCode {
  switch (kind) {
    case "table":
      return "unmodeled_store_table";
    case "topic":
      return "unmodeled_topic_message";
    case "outbound_call":
    case "module_dep":
      return "unmodeled_connection";
    case "route":
    case "ws_channel":
    case "subscription":
    case "job":
    case "screen":
    case "module_export":
      return "unmodeled_trigger";
  }
}

function mapOrientationCode(code: string): GapCode {
  switch (code) {
    case "missing_orientation":
      return "missing_orientation";
    case "orientation_missing_path":
      return "orientation_missing_path";
    case "orientation_non_relative_path":
      return "orientation_non_relative_path";
    case "orientation_catchall_path":
      return "orientation_catchall_path";
    case "mechanical_component_does":
      return "mechanical_component_does";
    default:
      return "orientation_low_coverage";
  }
}

function mapIndexProblemCode(code: string): { readonly code: GapCode; readonly axis: GapAxis } | null {
  // Coverage gaps are emitted directly from SpaceBindingIndex with canonical surface_key
  if (
    code === "unmodeled_trigger" ||
    code === "unmodeled_store_table" ||
    code === "unmodeled_topic_message" ||
    code === "unmodeled_connection"
  ) {
    return null;
  }
  switch (code) {
    case "missing_required_file":
      return { code: "missing_required_file", axis: "integrity" };
    case "unrecognized_model_file":
      return { code: "unrecognized_model_file", axis: "integrity" };
    case "invalid_schema":
      return { code: "invalid_schema", axis: "integrity" };
    case "duplicate_id":
      return { code: "duplicate_id", axis: "integrity" };
    case "duplicate_handler_trigger":
      return { code: "duplicate_handler_trigger", axis: "integrity" };
    case "external_shadows_internal":
      return { code: "external_shadows_internal", axis: "integrity" };
    case "missing_handler":
      return { code: "missing_handler", axis: "depth" };
    case "scaffold_handler":
      return { code: "scaffold_handler", axis: "depth" };
    case "unclassified_store":
      return { code: "unclassified_store", axis: "depth" };
    case "unreferenced_procedure":
      return { code: "unreferenced_procedure", axis: "depth" };
    case "unresolved_subscription_message":
    case "unresolved_procedure_ref":
    case "unresolved_handler_trigger":
    case "unresolved_ref":
      return { code: "unresolved_ref", axis: "integrity" };
    default:
      return { code: "scanner_gap", axis: "scanner" };
  }
}

/**
 * Builds the unified, lossless GapLedger directly from:
 * - model.problems (loader/schema errors)
 * - SpaceBindingIndex (single source of truth for unaccounted & deferred surfaces, with canonical surface_key)
 * - SpaceCompletenessReport (unclaimed repos, unclaimed package roots, orientation problems)
 * - SpaceIndex (referential integrity, missing handlers, unmapped systems, unowned resources, unresolved calls, scanner gaps)
 * - StepGraph (duplicate step IDs, multi-effect steps)
 * - Resolved YAML citations (moved, stale, missing-file, invalid cites)
 */
export function buildSpaceGapLedger(args: {
  readonly model: SpaceModel;
  readonly index: SpaceIndex;
  readonly completeness: SpaceCompletenessReport;
  readonly stepGraph: StepGraph;
  readonly bindings?: SpaceBindingIndex;
  readonly citations?: readonly IndexedCitation[];
}): GapLedger {
  const { model, index, completeness, stepGraph } = args;
  const bindings = args.bindings ?? buildSpaceBindings(model, stepGraph);
  const citations = args.citations ?? collectSpaceCitations(model, stepGraph);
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

  // 1. Loader / schema validation problems (model.problems)
  for (const p of model.problems) {
    const mapped = mapIndexProblemCode(p.code) ?? { code: "invalid_schema" as const, axis: "integrity" as const };
    const severity: GapSeverity = p.severity === "error" ? "error" : "warning";
    const stableKey = `${p.file ?? p.entity_id ?? "space"}:${shortHash(p.message)}`;
    entries.push({
      id: `gap:${mapped.code}:${stableKey}`,
      code: mapped.code,
      axis: mapped.axis,
      severity,
      blocking: severity === "error",
      message: p.message,
      subject: {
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

  // 2. Coverage & deferred surface gaps directly from SpaceBindingIndex (guarantees binding == completeness == ledger)
  for (const [compId, table] of bindings.byComponent.entries()) {
    const sysId = table.system_id;
    const depth = compDepth.get(compId);
    const mappedSys = sysMapped.get(sysId);

    for (const b of table.entries) {
      if (b.status === "unaccounted") {
        const code = surfaceKindToCoverageGapCode(b.kind);
        const gate = classifyGapBlocking(code, { depth, systemMapped: mappedSys });
        const prim = b.primary_occurrence;
        entries.push({
          id: `gap:${code}:${compId}:${b.surface_key}`,
          code,
          axis: "coverage",
          severity: gate.severity,
          blocking: gate.blocking,
          message: `Unaccounted ${b.kind} surface '${b.surface_key}' on ${compId} (${prim.file})`,
          subject: {
            system_id: sysId,
            component_id: compId,
            surface_key: b.surface_key,
          },
          location: {
            code_file: prim.file,
            ...(prim.lines ? { code_lines: prim.lines } : {}),
          },
          remediation: {
            kind: "triage_with_approval",
            summary: `Model '${b.surface_key}' in ${compId} or triage with user approval`,
            autofixable: false,
          },
        });
      } else if (b.status === "deferred") {
        const prim = b.primary_occurrence;
        entries.push({
          id: `gap:deferred_surface:${compId}:${b.surface_key}`,
          code: "deferred_surface",
          axis: "coverage",
          severity: "info",
          blocking: false,
          message: `Deferred ${b.kind} surface '${b.surface_key}' on ${compId}${b.triage_rule?.reason ? `: ${b.triage_rule.reason}` : ""}`,
          subject: {
            system_id: sysId,
            component_id: compId,
            surface_key: b.surface_key,
          },
          location: {
            code_file: prim.file,
            ...(prim.lines ? { code_lines: prim.lines } : {}),
          },
          remediation: {
            kind: "author_yaml",
            summary: `Promote deferred surface '${b.surface_key}' when ready`,
            autofixable: false,
          },
        });
      }
    }
  }

  // 3. Completeness Level 1 & 2 (unclaimed repos & unclaimed package roots) + Orientation problems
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

  for (const pkgKey of completeness.unclaimed_package_roots) {
    const repoKey = pkgKey.split(":")[0];
    entries.push({
      id: `gap:unclaimed_package_root:${pkgKey}`,
      code: "unclaimed_package_root",
      axis: "coverage",
      severity: "warning",
      blocking: false,
      message: `Scanned package root '${pkgKey}' is not claimed by any component home`,
      subject: { ...(repoKey ? { repo_key: repoKey } : {}), entity_id: pkgKey },
      remediation: {
        kind: "author_yaml",
        summary: `Claim package root '${pkgKey}' as a component or module`,
        autofixable: false,
      },
    });
  }

  for (const cc of completeness.components) {
    for (const op of cc.orientation?.problems ?? []) {
      const code = mapOrientationCode(op.code);
      const gate = classifyGapBlocking(code, {
        depth: cc.depth,
        systemMapped: sysMapped.get(cc.system_id),
      });
      const severity: GapSeverity = op.severity === "error" ? "error" : gate.severity;
      entries.push({
        id: `gap:${code}:${cc.component_id}:${shortHash(op.message)}`,
        code,
        axis: "orientation",
        severity,
        blocking: severity === "error" || gate.blocking,
        message: op.message,
        subject: {
          system_id: cc.system_id,
          component_id: cc.component_id,
        },
        ...(op.file ? { location: { model_file: op.file } } : {}),
        remediation: {
          kind: "author_yaml",
          summary: `Fix orientation issue '${op.code}' in ${cc.component_id}`,
          ...(op.file ? { target_file: op.file } : {}),
          autofixable: false,
        },
      });
    }
  }

  // 4. Referential integrity & behavioral problems from SpaceIndex (preserving severity, no collisions)
  for (const p of index.problems) {
    const mapped = mapIndexProblemCode(p.code);
    if (!mapped) continue;
    const ref = p.entity_id ? index.byId.get(p.entity_id) : undefined;
    const compId = ref?.component_id;
    const sysId = ref?.system_id ?? (compId ? compToSys.get(compId) : undefined);
    const severity: GapSeverity = p.severity === "error" ? "error" : "warning";
    const stableId = `gap:${mapped.code}:${p.entity_id ?? p.file ?? "space"}:${shortHash(`${p.code}:${p.message}`)}`;
    entries.push({
      id: stableId,
      code: mapped.code,
      axis: mapped.axis,
      severity,
      blocking: severity === "error",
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

  // 5. Depth & scanner gaps from SpaceIndex (excluding coverage gaps already emitted from SpaceBindingIndex)
  for (const g of index.gaps) {
    if (
      g.kind === "unmodeled_trigger" ||
      g.kind === "unmodeled_store_table" ||
      g.kind === "unmodeled_topic_message" ||
      g.kind === "unmodeled_connection" ||
      g.kind === "missing_handler"
    ) {
      continue;
    }
    let code: GapCode;
    let axis: GapAxis;
    switch (g.kind) {
      case "unmapped_system":
        code = "unmapped_system";
        axis = "depth";
        break;
      case "unresolved_call":
        code = "unresolved_call";
        axis = "depth";
        break;
      case "unowned_resource":
        code = "unowned_resource";
        axis = "depth";
        break;
      case "observed_edge_unpromoted":
        code = "observed_edge_unpromoted";
        axis = "depth";
        break;
      case "missing_schema":
        code = "unresolved_ref";
        axis = "integrity";
        break;
      case "scanner_gap":
      default:
        code = "scanner_gap";
        axis = "scanner";
        break;
    }
    const ref = index.byId.get(g.entity_id);
    const compId = ref?.component_id ?? (compToSys.has(g.entity_id) ? g.entity_id : undefined);
    const sysId =
      ref?.system_id ??
      (compId ? compToSys.get(compId) : g.entity_id.startsWith("system:") ? g.entity_id : undefined);
    const gate = classifyGapBlocking(code, {
      depth: compId ? compDepth.get(compId) : undefined,
      systemMapped: sysId ? sysMapped.get(sysId) : undefined,
    });
    entries.push({
      id: `gap:${code}:${g.entity_id}:${shortHash(g.detail)}`,
      code,
      axis,
      severity: gate.severity,
      blocking: gate.blocking,
      message: g.detail,
      subject: {
        ...(sysId ? { system_id: sysId } : {}),
        ...(compId ? { component_id: compId } : {}),
        entity_id: g.entity_id,
      },
      remediation: {
        kind: "author_yaml",
        summary: `Resolve ${g.kind} for ${g.entity_id}`,
        autofixable: false,
      },
    });
  }

  // 6. StepGraph structural diagnostics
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

  // 7. Citation freshness gaps (moved, stale, missing file, invalid format)
  for (const c of citations) {
    const r = c.resolved;
    if (r.status === "fresh" || r.status === "unverified") continue;

    let code: GapCode;
    let autofixable = false;
    let command: string | undefined;
    if (r.status === "moved") {
      code = "cite_moved";
      autofixable = true;
      command = "groundwork cites reanchor --write";
    } else if (r.kind === "doc" || r.kind === "catalog") {
      code = "doc_cite_stale";
    } else if (r.reason?.includes("Invalid")) {
      code = "cite_invalid";
    } else if (r.reason?.includes("does not exist")) {
      code = "cite_missing_file";
    } else {
      code = "cite_changed";
    }

    const citeKey = r.code_file
      ? `${r.repo_key ?? ""}:${r.code_file}${r.lines ? `#L${r.lines[0]}-${r.lines[1]}` : ""}`
      : r.url_or_ref ?? String(r.raw);

    entries.push({
      id: `gap:${code}:${c.entity_id}:${shortHash(citeKey)}`,
      code,
      axis: "freshness",
      severity: "warning",
      blocking: false,
      message: r.reason ?? `Citation '${citeKey}' on ${c.entity_id} is ${r.status}`,
      subject: {
        ...(c.system_id ? { system_id: c.system_id } : {}),
        ...(c.component_id ? { component_id: c.component_id } : {}),
        ...(r.repo_key ? { repo_key: r.repo_key } : {}),
        entity_id: c.entity_id,
      },
      location: {
        model_file: c.model_file,
        ...(r.code_file ? { code_file: r.code_file } : {}),
        ...(r.lines ? { code_lines: r.lines } : {}),
      },
      remediation: {
        kind: autofixable ? "cli_command" : "author_yaml",
        summary: autofixable
          ? `Run 'groundwork cites reanchor --write' to update moved line range`
          : `Update stale or invalid citation in ${c.model_file}`,
        target_file: c.model_file,
        ...(command ? { command } : {}),
        autofixable,
      },
    });
  }

  return buildGapLedger(model.config.id, entries);
}
