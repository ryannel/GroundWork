import { createHash } from "node:crypto";
import type {
  AttestableRedFlagCode,
  GapAxis,
  GapBucketSummary,
  GapClassCounts,
  GapCode,
  GapEntry,
  QualityLayer,
  QualityCounts,
  GapLedger,
  GapResolutionTier,
  GapSeverity,
  ModelingDepth,
  RedFlagAttestation,
  SurfaceKind,
} from "@groundwork/schema";
import { apiObservationRole, canonicalizePath, classifyGapClass, isConfiguredApiClient, isDeclarationOnlyOutbound } from "@groundwork/schema";
import { buildSpaceBindings, type SpaceBindingIndex } from "./binding.js";
import { collectSpaceCitations, parseCodeCiteString, type IndexedCitation } from "./cites.js";
import type { SpaceCompletenessReport } from "./completeness.js";
import { isPlaceholderStubSteps } from "./handlers-brief.js";
import { matchesTriageSurfacePattern, type SpaceIndex } from "./index-builder.js";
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

/** Classifies a gap into one of the 3 actionable completion tiers (or advisory). */
export function classifyGapTier(code: GapCode, axis: GapAxis): GapResolutionTier {
  switch (code) {
    // Tier 1: Scanner errors / impossible scan outputs (fix scanner)
    case "zero_surface_repo":
    case "zero_surface_package":
    case "route_without_call_graph":
    case "call_graph_empty_logic":
    case "route_missing_contract_schema":
    case "empty_screen_blueprint":
    case "tree_sitter_load_failed":
    case "skipped_large_source_file":
    case "incomplete_file_walk":
    case "invalid_api_spec":
    case "unparsed_config_urls":
    case "missing_scan_artifact":
    case "missing_scan_inventory":
    case "spec_parse_error":
    case "dynamic_outbound_urls":
    case "sparse_checkout_suspected":
    case "unknown_language":
    case "unsupported_framework":
    case "scanner_gap":
      return "scanner_error";

    case "empty_table_schema":
      return axis === "scanner" ? "scanner_error" : "agent_populate";

    // Tier 2: Incomplete model / impossible authored state (agent must populate before check clears)
    case "missing_required_file":
    case "invalid_schema":
    case "duplicate_id":
    case "duplicate_handler_trigger":
    case "duplicate_step_id":
    case "unresolved_ref":
    case "orientation_missing_path":
    case "orientation_non_relative_path":
    case "orientation_catchall_path":
    case "empty_database_store":
    case "empty_handler_logic":
    case "empty_interface":
    case "empty_dto_schema":
    case "empty_topic_schema":
    case "empty_flow":
    case "empty_mapped_system":
    case "missing_handler":
    case "scaffold_handler":
    case "unmodeled_trigger":
    case "unmodeled_store_table":
    case "unmodeled_topic_message":
    case "unmodeled_connection":
    case "observed_edge_unpromoted":
    case "unowned_resource":
      return "agent_populate";

    // Tier 3: Possible-but-rare red flags (agent must fix OR clear with verified_exception attestation)
    case "no_observed_callers":
    case "isolated_component":
    case "disconnected_erd":
    case "orphan_table":
    case "dead_end_service":
    case "unused_store":
    case "unused_external":
    case "orphan_topic":
    case "one_way_topic":
    case "screen_without_api_or_nav":
    case "no_observed_outbound_api":
    case "no_observed_inbound_api":
    case "no_observed_api_connections":
      return "red_flag_clearance";

    default:
      return "advisory";
  }
}

/** Single gate policy: determines whether a gap code blocks `workspace check`. */
export function classifyGapBlocking(
  code: GapCode,
  opts: { readonly depth?: ModelingDepth; readonly systemMapped?: boolean } = {},
): { readonly severity: GapSeverity; readonly blocking: boolean } {
  const isFull = (opts.depth ?? "full") === "full" && opts.systemMapped !== false;

  switch (code) {
    // Hard structural & impossible-state errors (always blocking, cannot be attested away)
    case "missing_required_file":
    case "invalid_schema":
    case "duplicate_id":
    case "duplicate_handler_trigger":
    case "duplicate_step_id":
    case "unresolved_ref":
    case "orientation_missing_path":
    case "orientation_non_relative_path":
    case "orientation_catchall_path":
    case "empty_table_schema":
    case "empty_database_store":
    case "empty_handler_logic":
    case "empty_interface":
    case "empty_dto_schema":
    case "empty_topic_schema":
    case "empty_flow":
    case "empty_mapped_system":
    case "zero_surface_repo":
    case "zero_surface_package":
    case "route_without_call_graph":
    case "call_graph_empty_logic":
    case "empty_screen_blueprint":
    case "tree_sitter_load_failed":
    case "skipped_large_source_file":
    case "incomplete_file_walk":
    case "invalid_api_spec":
    case "unparsed_config_urls":
    case "missing_scan_artifact":
    case "missing_scan_inventory":
    case "spec_parse_error":
    case "sparse_checkout_suspected":
      return { severity: "error", blocking: true };

    // Depth-sensitive agent population requirements
    case "missing_handler":
    case "scaffold_handler":
    case "unmodeled_trigger":
    case "unmodeled_store_table":
    case "unmodeled_topic_message":
    case "unmodeled_connection":
    case "observed_edge_unpromoted":
      return isFull
        ? { severity: "error", blocking: true }
        : { severity: "warning", blocking: false };

    // Possible-but-rare anomalies — uniformly reviewable warnings (fix or attest as verified_exception)
    case "no_observed_callers":
    case "isolated_component":
    case "disconnected_erd":
    case "orphan_table":
    case "dead_end_service":
    case "unused_store":
    case "unused_external":
    case "orphan_topic":
    case "one_way_topic":
    case "screen_without_api_or_nav":
      return { severity: "warning", blocking: false };

    case "unreachable_step_effect":
    case "unrecognized_model_file":
    case "external_shadows_internal":
    case "unmapped_system_shadows_mapped":
    case "redundant_surface":
    case "unclassified_store":
    case "unreferenced_procedure":
    case "unclaimed_repo":
    case "unclaimed_package_root":
    case "configured_api_client":
    case "unmodeled_module_dependency":
    case "partial_ast_coverage":
    case "no_observed_api_connections":
    case "no_observed_inbound_api":
    case "no_observed_outbound_api":
    case "only_dynamic_api_calls":
    case "dynamic_graphql_query":
    case "unassessed_invariants":
    case "missing_component_purpose":
    case "endpoint_cites_router_mount":
    case "unknown_table_fields":
    case "empty_api_spec":
    case "unresolved_message_channel":
    case "unresolved_router_mount":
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
    case "collapsed_api_surface":
    case "route_missing_contract_schema":
    case "scanner_gap":
    case "unclassified_external":
    case "unscanned_internal_edge":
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

/** The work needed to resolve a finding is independent of whether it blocks a check. */
export function qualityLayer(entry: GapEntry): QualityLayer {
  switch (entry.code) {
    case "spec_parse_error": case "invalid_api_spec": case "unparsed_config_urls":
    case "missing_scan_artifact":
    case "missing_scan_inventory": case "incomplete_file_walk": case "tree_sitter_load_failed":
    case "skipped_large_source_file": case "sparse_checkout_suspected":
    case "route_without_call_graph": case "call_graph_empty_logic": case "route_missing_contract_schema":
      return "scanner_error";
    case "only_dynamic_api_calls":
      return entry.blocking ? "scanner_error" : "warning";
    case "empty_table_schema":
      return entry.axis === "scanner" ? "scanner_error" : "maintenance";
    case "unassessed_invariants": case "missing_component_purpose": case "mechanical_component_does":
    case "empty_handler_logic": case "scaffold_handler": case "empty_flow":
    case "unclassified_store": case "missing_orientation": case "orientation_low_coverage":
      return "semantic";
    case "unreachable_step_effect": case "unresolved_call": case "spec_code_discrepancy":
    case "no_observed_callers":
      return "warning";
    default:
      return entry.axis === "scanner" || entry.tier === "red_flag_clearance" ? "warning" : "maintenance";
  }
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

  const entries = [...deduped.values()]
    .map(e => {
      const finding = { ...e, tier: e.tier ?? classifyGapTier(e.code, e.axis) };
      return { ...finding, layer: qualityLayer(finding) };
    })
    .sort((a, b) => {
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
  const byLayer: QualityCounts = {
    scanner_error: { total: 0, blocking: 0 }, warning: { total: 0, blocking: 0 },
    semantic: { total: 0, blocking: 0 }, maintenance: { total: 0, blocking: 0 },
  };
  const byClass: GapClassCounts = {
    expected: { total: 0, blocking: 0 },
    unexpected_scanner: { total: 0, blocking: 0 },
    unexpected_llm: { total: 0, blocking: 0 },
    possible_pattern: { total: 0, blocking: 0 },
  };
  const byTier: Record<GapResolutionTier, number> = {
    scanner_error: 0,
    agent_populate: 0,
    red_flag_clearance: 0,
    advisory: 0,
  };
  const bySystem = new Map<string, ReturnType<typeof emptyBucket>>();
  const byComponent = new Map<string, ReturnType<typeof emptyBucket>>();

  for (const e of entries) {
    addToBucket(root, e);
    byLayer[e.layer].total++;
    if (e.blocking) byLayer[e.layer].blocking++;
    const gapClass = classifyGapClass(e.code, e.axis);
    byClass[gapClass].total++;
    if (e.blocking) byClass[gapClass].blocking++;
    if (e.remediation.autofixable) autofixable++;
    byCode[e.code] = (byCode[e.code] ?? 0) + 1;
    byTier[e.tier ?? "advisory"]++;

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
      by_tier: byTier,
      by_layer: byLayer,
      by_class: byClass,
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
    case "missing_system_yaml":
    case "missing_component_yaml":
      return { code: "missing_required_file", axis: "integrity" };
    case "unrecognized_model_file":
      return { code: "unrecognized_model_file", axis: "integrity" };
    case "invalid_schema":
      return { code: "invalid_schema", axis: "integrity" };
    case "invalid_evidence_json":
    case "mixed_scan_generation":
    case "invalid_repository_json":
    case "invalid_inventory_json":
    case "invalid_cite_anchors":
    case "invalid_structure_json":
    case "invalid_call_graph_json":
    case "invalid_screens_json":
      return { code: "spec_parse_error", axis: "scanner" };
    case "duplicate_id":
    case "duplicate_handler_id":
    case "duplicate_procedure_id":
      return { code: "duplicate_id", axis: "integrity" };
    case "duplicate_step_id":
      return null; // Emitted once from stepGraph.duplicateStepIds
    case "duplicate_handler_trigger":
      return { code: "duplicate_handler_trigger", axis: "integrity" };
    case "unreachable_step_effect":
      return { code: "unreachable_step_effect", axis: "integrity" };
    case "external_shadows_internal":
      return { code: "external_shadows_internal", axis: "integrity" };
    case "unmapped_system_shadows_mapped":
      return { code: "unmapped_system_shadows_mapped", axis: "integrity" };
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
      return null;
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
  const CONFIG_STORE_TABLE_EXTRACTORS = new Set([
    "terraform",
    "dotnet-appsettings-store",
    "spring-config-store",
    "config-store-connection",
    "k8s-store-connection",
  ]);
  const PROBE_ROUTE_KEY_RX =
    /^route:(?:GET|HEAD|ANY):\/(?:health|healthz|ready|readyz|live|livez|readiness|liveness|startup|ping|metrics|actuator|swagger|openapi)(?:\/|$)/i;
  const ENV_EXAMPLE_FILE_RX = /(?:^|\/)\.env\.(?:example|sample|template)$/i;
  for (const [compId, table] of bindings.byComponent.entries()) {
    const sysId = table.system_id;
    const depth = compDepth.get(compId);
    const mappedSys = sysMapped.get(sysId);

    for (const b of table.entries) {
      if (b.status === "unaccounted") {
        // Config connection-string extractors emit database names (not relational SQL table schemas).
        if (b.kind === "table" && b.occurrences.every((o) => CONFIG_STORE_TABLE_EXTRACTORS.has(o.extractor))) {
          continue;
        }
        // Operational health/readiness/liveness/metrics/docs probes are not business triggers.
        if (b.kind === "route" && PROBE_ROUTE_KEY_RX.test(b.surface_key)) {
          continue;
        }
        // Template .env.example/.env.sample/.env.template files are not runtime outbound connections.
        if (b.kind === "outbound_call" && b.occurrences.every((o) => ENV_EXAMPLE_FILE_RX.test(o.file))) {
          continue;
        }
        const configured = b.occurrences.every(isConfiguredApiClient);
        const code = configured ? "configured_api_client" : b.kind === "module_dep" ? "unmodeled_module_dependency" : surfaceKindToCoverageGapCode(b.kind);
        const gate = classifyGapBlocking(code, { depth, systemMapped: mappedSys });
        const prim = b.primary_occurrence;
        entries.push({
          id: `gap:${code}:${compId}:${b.surface_key}`,
          code,
          axis: "coverage",
          severity: gate.severity,
          blocking: gate.blocking,
          message: configured ? `Configured API destination '${b.surface_key}' in ${prim.file}. Runtime usage has not been established.` : `Unaccounted ${b.kind} surface '${b.surface_key}' on ${compId} (${prim.file})`,
          subject: {
            system_id: sysId,
            component_id: compId,
            surface_key: b.surface_key,
          },
          location: {
            code_file: prim.file,
            ...(prim.lines ? { lines: prim.lines } : {}),
          },
          remediation: {
            kind: configured ? "manual_review" : "triage_with_approval",
            summary: configured ? "Inspect the client registration and its callers to establish runtime usage." : `Model '${b.surface_key}' in ${compId} or triage with user approval`,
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
            ...(prim.lines ? { lines: prim.lines } : {}),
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

    let severity = gate.severity;
    let message = g.detail;
    let remediationSummary = `Resolve ${g.kind} for ${g.entity_id}`;
    if (code === "unmapped_system" && sysId) {
      const sysObj = model.systems.find((s) => s.id === sysId);
      const domId = sysObj?.system.domain;
      if (!domId) {
        severity = "warning";
        message = `Unscanned system '${sysId}' (${sysObj?.system.name ?? sysId}) is not placed in a domain yet`;
        remediationSummary = `Assign 'domain: domain:<slug>' in systems/${sysObj?.slug ?? sysId.replace(/^system:/, "")}/system.yaml to place this unscanned system into its org domain`;
      } else {
        const domainById = new Map((model.domains ?? []).map((d) => [d.id, d]));
        const dom = domainById.get(domId);
        let isOtherOrg = dom?.org_scope === "other_org";
        let cur = dom?.parent ? domainById.get(dom.parent) : undefined;
        while (cur && !isOtherOrg) {
          if (cur.org_scope === "other_org") isOtherOrg = true;
          cur = cur.parent ? domainById.get(cur.parent) : undefined;
        }
        const domLabel = dom?.name ?? domId;
        const orgLabel = isOtherOrg ? "other-org" : "in-org";
        severity = "info";
        message = `Catalogued unscanned ${orgLabel} system '${sysId}' (${sysObj?.system.name ?? sysId}) in ${domLabel}`;
        remediationSummary = isOtherOrg
          ? `Tracked as unscanned in sister-org domain '${domLabel}'. Scan when repository access becomes available.`
          : `Tracked as unscanned in '${domLabel}'. Add repository and scan when ready to deepen coverage.`;
      }
    }

    entries.push({
      id: `gap:${code}:${g.entity_id}:${shortHash(g.detail)}`,
      code,
      axis,
      severity,
      blocking: gate.blocking,
      message,
      subject: {
        ...(sysId ? { system_id: sysId } : {}),
        ...(compId ? { component_id: compId } : {}),
        entity_id: g.entity_id,
      },
      remediation: {
        kind: "author_yaml",
        summary: remediationSummary,
        autofixable: false,
      },
    });
  }

  // 5b. Scanner-inferred partial `observed` edges (config URLs, shared cloud accounts, shared channels)
  // Surfaced on the Gaps page as non-blocking depth backlog items rather than System Map lines.
  const authoredObservedPairs = new Set<string>();
  for (const sys of model.systems) {
    for (const comp of sys.components) {
      for (const obs of comp.component.observed_edges ?? []) {
        if (obs.status !== "unused_registration") {
          authoredObservedPairs.add(`${comp.id}|${obs.to}`);
        }
      }
    }
  }
  const seenScannerObservedPairs = new Set<string>();
  for (const edge of index.edges) {
    if (edge.kind !== "observed" || edge.from === edge.to) continue;
    const pairKey = `${edge.from}|${edge.to}`;
    if (seenScannerObservedPairs.has(pairKey) || authoredObservedPairs.has(pairKey)) continue;
    seenScannerObservedPairs.add(pairKey);

    const compId = compToSys.has(edge.from) ? edge.from : undefined;
    const sysId = edge.from_system ?? (compId ? compToSys.get(compId) : undefined);
    const detail = edge.label ? ` (${edge.label})` : "";
    entries.push({
      id: `gap:observed_edge_unpromoted:${edge.from}:${shortHash(`${edge.to}:${edge.label ?? ""}`)}`,
      code: "observed_edge_unpromoted",
      axis: "depth",
      severity: "warning",
      blocking: false,
      tier: "advisory",
      message: `Observed dependency ${edge.from} -> ${edge.to}${detail} is inferred from scan evidence and not yet modeled in handlers or contracts`,
      subject: {
        ...(sysId ? { system_id: sysId } : {}),
        ...(compId ? { component_id: compId } : {}),
        entity_id: edge.from,
      },
      remediation: {
        kind: "author_yaml",
        summary: `Verify runtime usage of ${edge.to} in ${edge.from} and model it in handlers/contracts, or triage if unused`,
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

  // 8. Comprehensive 3-tier structural quality gates across the full data model
  const NON_TABLE_EXTRACTORS = new Set([
    "terraform",
    "dotnet-appsettings-store",
    "spring-config-store",
    "cosmos-dotnet",
    "go-redis",
    "go-azblob",
    "go-postgres",
    "go-sql",
  ]);
  const IGNORED_MIGRATION_TABLES = new Set([
    "__efmigrationshistory",
    "flyway_schema_history",
    "schema_migrations",
    "alembic_version",
    "knex_migrations",
    "knex_migrations_lock",
    "_prisma_migrations",
    "databasechangelog",
    "databasechangeloglock",
    "sql-db",
    "postgres-db",
    "mysql-db",
    "oracle-db",
    "mongo-db",
    "cosmos-db",
  ]);
  const SYSTEM_CATALOG_TABLE_RX = /^(?:all_|user_|dba_|pg_|v\$|information_schema|sys\.)/i;
  const CALL_GRAPH_CODE_EXTS = new Set([
    ".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs",
    ".cs", ".java", ".kt", ".go", ".py", ".rs", ".cls", ".trigger",
  ]);

  const isRedFlagAttested = (
    attestations: readonly RedFlagAttestation[] | undefined,
    code: AttestableRedFlagCode,
    target?: string,
  ): boolean => {
    if (!attestations || attestations.length === 0) return false;
    return attestations.some(
      (a) =>
        a.code === code &&
        a.state === "verified_exception" &&
        a.checked.length > 0 &&
        a.reason.trim().length > 0 &&
        (target
          ? Boolean(a.target) && a.target!.toLowerCase() === target.toLowerCase()
          : !a.target),
    );
  };

  const hasEmptyNestedBranch = (steps: readonly import("@groundwork/schema").HandlerStep[]): boolean => {
    for (const s of steps) {
      if (s.if && (!s.then || s.then.length === 0)) return true;
      if (s.each && (!s.steps || s.steps.length === 0)) return true;
      if (s.try && s.try.length === 0) return true;
      if (s.parallel && s.parallel.some((l) => !l.steps || l.steps.length === 0)) return true;
      if (s.then && hasEmptyNestedBranch(s.then)) return true;
      if (s.else && hasEmptyNestedBranch(s.else)) return true;
      if (s.steps && hasEmptyNestedBranch(s.steps)) return true;
      if (s.try && hasEmptyNestedBranch(s.try)) return true;
      if (s.catch && hasEmptyNestedBranch(s.catch)) return true;
      if (s.finally && hasEmptyNestedBranch(s.finally)) return true;
      if (s.parallel && s.parallel.some((l) => hasEmptyNestedBranch(l.steps))) return true;
    }
    return false;
  };

  // Precompute graph degree & read/write/publish/consume sets
  const connectedIds = new Set<string>();
  const servicesWithCallers = new Set<string>();
  const outboundApiCallCount = new Map<string, number>();
  const modeledCallFilesByComp = new Map<string, Set<string>>();
  const outboundRuntimeByComp = new Set<string>();
  const storeReaders = new Set<string>();
  const storeWriters = new Set<string>();
  const topicPublishers = new Set<string>();
  const topicConsumers = new Set<string>();
  const touchedSchemas = new Set<string>();

  for (const edge of index.edges) {
    if ((edge.kind === "call" || edge.kind === "observed") && edge.from !== edge.to) {
      servicesWithCallers.add(edge.to);
      outboundApiCallCount.set(edge.from, (outboundApiCallCount.get(edge.from) ?? 0) + 1);
    }
    connectedIds.add(edge.from);
    connectedIds.add(edge.to);
    if (
      edge.kind === "call" ||
      edge.kind === "observed" ||
      edge.kind === "read" ||
      edge.kind === "write" ||
      edge.kind === "publish"
    ) {
      outboundRuntimeByComp.add(edge.from);
    }
    if (edge.kind === "read") {
      storeReaders.add(edge.to);
      if (edge.via) touchedSchemas.add(edge.via.toLowerCase());
    }
    if (edge.kind === "write") {
      storeWriters.add(edge.to);
      if (edge.via) touchedSchemas.add(edge.via.toLowerCase());
    }
    if (edge.kind === "publish") topicPublishers.add(edge.to);
    if (edge.kind === "consume") topicConsumers.add(edge.from);
  }

  // 8a. Database & Store checks (including unassigned stores + empty mapped systems)
  const allStoresToCheck: Array<{ store: (typeof model.systems)[number]["stores"][number]; sysId?: string }> = [];
  for (const sys of model.systems) {
    if (!sys.system.mapped) continue;
    if (sys.components.length === 0 && sys.stores.length === 0 && sys.topics.length === 0) {
      entries.push({
        id: `gap:empty_mapped_system:${sys.id}`,
        code: "empty_mapped_system",
        axis: "integrity",
        severity: "error",
        blocking: true,
        tier: "agent_populate",
        message: `Mapped system '${sys.id}' declares 0 components, 0 stores, and 0 topics`,
        subject: { system_id: sys.id, entity_id: sys.id },
        remediation: { kind: "author_yaml", summary: `Add components to '${sys.id}' or set mapped: false`, autofixable: false },
      });
    }
    for (const store of sys.stores) allStoresToCheck.push({ store, sysId: sys.id });
  }
  for (const store of model.unassigned_stores ?? []) {
    allStoresToCheck.push({ store });
  }

  for (const { store, sysId } of allStoresToCheck) {
    const storeId = store.id.startsWith("store:") ? store.id : `store:${store.id}`;
    const storeAtts = store.red_flag_attestations;

    if (!storeReaders.has(storeId) && !storeWriters.has(storeId) && !isRedFlagAttested(storeAtts, "unused_store")) {
      entries.push({
        id: `gap:unused_store:${storeId}`,
        code: "unused_store",
        axis: "integrity",
        severity: "warning",
        blocking: false,
        tier: "red_flag_clearance",
        message: `Store '${storeId}' has 0 readers and 0 writers across all handlers`,
        subject: {
          ...(sysId ? { system_id: sysId } : {}),
          ...(store.owner && store.owner !== "unknown" ? { component_id: store.owner } : {}),
          entity_id: storeId,
        },
        remediation: {
          kind: "author_yaml",
          summary: `Add read/write steps targeting '${storeId}' in owning component handlers, or add a verified_exception attestation if legacy/archive`,
          autofixable: false,
        },
      });
    }

    const records = store.records ?? [];
    const emptyRecords = records.filter((r) => !Array.isArray(r.fields) || r.fields.length === 0);
    if (emptyRecords.length > 0) {
      const sample = emptyRecords.slice(0, 6).map((r) => r.table ?? r.id).join(", ");
      entries.push({
        id: `gap:empty_table_schema:${storeId}`,
        code: "empty_table_schema",
        axis: "integrity",
        severity: "error",
        blocking: true,
        tier: "agent_populate",
        message: `Store '${storeId}' has ${emptyRecords.length}/${records.length} table record(s) with 0 columns (${sample}${emptyRecords.length > 6 ? ", …" : ""})`,
        subject: {
          ...(sysId ? { system_id: sysId } : {}),
          ...(store.owner && store.owner !== "unknown" ? { component_id: store.owner } : {}),
          entity_id: storeId,
        },
        remediation: {
          kind: "author_yaml",
          summary: `Populate 'fields' for every table in '${storeId}' (empty tables are invalid)`,
          autofixable: false,
        },
        meta: { empty_count: emptyRecords.length, total_records: records.length },
      });
    }

    if (store.form !== "database") continue;

    const ownerTableSurfaces =
      store.owner && store.owner !== "unknown"
        ? (bindings.byComponent.get(store.owner)?.evidence?.surfaces ?? []).filter(
            (s) => s.kind === "table" && !NON_TABLE_EXTRACTORS.has(s.extractor),
          )
        : [];
    if (records.length === 0 && ownerTableSurfaces.length === 0) {
      entries.push({
        id: `gap:empty_database_store:${storeId}`,
        code: "empty_database_store",
        axis: "integrity",
        severity: "error",
        blocking: true,
        tier: "agent_populate",
        message: `Database store '${storeId}' has 0 declared records and 0 scanned relational tables`,
        subject: {
          ...(sysId ? { system_id: sysId } : {}),
          ...(store.owner && store.owner !== "unknown" ? { component_id: store.owner } : {}),
          entity_id: storeId,
        },
        remediation: {
          kind: "author_yaml",
          summary: `Scan SQL DDL/ORM schemas or populate 'records' on database store '${storeId}'`,
          autofixable: false,
        },
      });
      continue;
    }

    // Merge authored records + scoped scanned tables for ERD checks
    const mergedTables = new Map<string, { displayName: string; schemaId?: string; refs: string[] }>();
    for (const r of records) {
      const displayName = r.table ?? r.id.replace(/^schema:/, "");
      const norm = displayName.split(".").pop()!.toLowerCase();
      const refs = (r.fields ?? [])
        .map((f) => (f as { references?: string }).references)
        .filter((x): x is string => Boolean(x));
      mergedTables.set(norm, { displayName, schemaId: r.id, refs });
    }
    for (const s of ownerTableSurfaces) {
      const displayName = String(s.details?.table ?? s.symbol ?? s.surface_id.replace(/^table:/, ""));
      const norm = displayName.split(".").pop()!.toLowerCase();
      const colDefs = Array.isArray(s.details?.column_defs)
        ? (s.details.column_defs as Array<{ references?: string }>)
        : [];
      const scannedRefs = colDefs.map((c) => c.references).filter((x): x is string => Boolean(x));
      const existing = mergedTables.get(norm);
      if (existing) existing.refs.push(...scannedRefs);
      else mergedTables.set(norm, { displayName, refs: scannedRefs });
    }

    if (mergedTables.size >= 3) {
      const linkedTables = new Set<string>();
      let relCount = 0;
      for (const [normTbl, info] of mergedTables.entries()) {
        for (const ref of info.refs) {
          relCount++;
          linkedTables.add(normTbl);
          const targetNorm = ref.split("(")[0]!.split(".")[0]!.trim().toLowerCase();
          linkedTables.add(targetNorm);
        }
      }
      if (relCount === 0 && !isRedFlagAttested(storeAtts, "disconnected_erd")) {
        entries.push({
          id: `gap:disconnected_erd:${storeId}`,
          code: "disconnected_erd",
          axis: "integrity",
          severity: "warning",
          blocking: false,
          tier: "red_flag_clearance",
          message: `Database store '${storeId}' has ${mergedTables.size} tables with 0 foreign-key relationships in the ERD`,
          subject: {
            ...(sysId ? { system_id: sysId } : {}),
            ...(store.owner && store.owner !== "unknown" ? { component_id: store.owner } : {}),
            entity_id: storeId,
          },
          remediation: {
            kind: "author_yaml",
            summary: `Populate foreign-key 'references' between tables in '${storeId}', or add a verified_exception attestation`,
            autofixable: false,
          },
          meta: { table_count: mergedTables.size, relationship_count: 0 },
        });
      } else if (relCount > 0) {
        for (const [normTbl, info] of mergedTables.entries()) {
          if (IGNORED_MIGRATION_TABLES.has(normTbl) || SYSTEM_CATALOG_TABLE_RX.test(normTbl)) continue;
          const isLinked = linkedTables.has(normTbl);
          const isTouched =
            (info.schemaId && touchedSchemas.has(info.schemaId.toLowerCase())) ||
            touchedSchemas.has(`schema:${store.id.replace(/^store:/, "")}/${normTbl}`);
          if (!isLinked && !isTouched && !isRedFlagAttested(storeAtts, "orphan_table", info.displayName)) {
            entries.push({
              id: `gap:orphan_table:${storeId}:${normTbl}`,
              code: "orphan_table",
              axis: "integrity",
              severity: "warning",
              blocking: false,
              tier: "red_flag_clearance",
              message: `Table '${info.displayName}' in '${storeId}' has 0 foreign-key relationships and 0 handler reads/writes`,
              subject: {
                ...(sysId ? { system_id: sysId } : {}),
                ...(store.owner && store.owner !== "unknown" ? { component_id: store.owner } : {}),
                entity_id: info.schemaId ?? `${storeId}:${info.displayName}`,
              },
              remediation: {
                kind: "author_yaml",
                summary: `Link '${info.displayName}' via FK references or handler read/write steps, or attest with verified_exception (target: ${info.displayName})`,
                autofixable: false,
              },
            });
          }
        }
      }
    }
  }

  // 8b. Topic checks (including unassigned topics)
  const allTopicsToCheck: Array<{ topic: (typeof model.systems)[number]["topics"][number]; sysId?: string }> = [];
  for (const sys of model.systems) {
    if (!sys.system.mapped) continue;
    for (const topic of sys.topics) allTopicsToCheck.push({ topic, sysId: sys.id });
  }
  for (const topic of model.unassigned_topics ?? []) {
    allTopicsToCheck.push({ topic });
  }

  for (const { topic, sysId } of allTopicsToCheck) {
    const topicId = topic.id.startsWith("topic:") ? topic.id : `topic:${topic.id}`;
    const topicAtts = topic.red_flag_attestations;
    const msgs = topic.messages ?? [];

    if (msgs.length === 0) {
      entries.push({
        id: `gap:empty_topic_schema:${topicId}`,
        code: "empty_topic_schema",
        axis: "integrity",
        severity: "error",
        blocking: true,
        tier: "agent_populate",
        message: `Topic '${topicId}' declares 0 messages`,
        subject: {
          ...(sysId ? { system_id: sysId } : {}),
          ...(topic.owner && topic.owner !== "unknown" ? { component_id: topic.owner } : {}),
          entity_id: topicId,
        },
        remediation: {
          kind: "author_yaml",
          summary: `Declare message contracts in 'messages:' for topic '${topicId}'`,
          autofixable: false,
        },
      });
    }

    const hasPub = topicPublishers.has(topicId);
    const hasSub = topicConsumers.has(topicId);
    if (!hasPub && !hasSub && !isRedFlagAttested(topicAtts, "orphan_topic")) {
      entries.push({
        id: `gap:orphan_topic:${topicId}`,
        code: "orphan_topic",
        axis: "integrity",
        severity: "warning",
        blocking: false,
        tier: "red_flag_clearance",
        message: `Topic '${topicId}' has 0 publishers and 0 consumers`,
        subject: {
          ...(sysId ? { system_id: sysId } : {}),
          ...(topic.owner && topic.owner !== "unknown" ? { component_id: topic.owner } : {}),
          entity_id: topicId,
        },
        remediation: {
          kind: "author_yaml",
          summary: `Model publishers/subscribers for '${topicId}', or add a verified_exception attestation`,
          autofixable: false,
        },
      });
    } else if (hasPub !== hasSub && !isRedFlagAttested(topicAtts, "one_way_topic")) {
      entries.push({
        id: `gap:one_way_topic:${topicId}`,
        code: "one_way_topic",
        axis: "integrity",
        severity: "warning",
        blocking: false,
        tier: "red_flag_clearance",
        message: hasPub
          ? `Topic '${topicId}' has publisher(s) but 0 consumers in this workspace`
          : `Topic '${topicId}' has consumer(s) but 0 publishers in this workspace`,
        subject: {
          ...(sysId ? { system_id: sysId } : {}),
          ...(topic.owner && topic.owner !== "unknown" ? { component_id: topic.owner } : {}),
          entity_id: topicId,
        },
        remediation: {
          kind: "author_yaml",
          summary: `Model the missing ${hasPub ? "consumer" : "publisher"} (or external system), or add a verified_exception attestation`,
          autofixable: false,
        },
      });
    }
  }

  // 8c. Component, Contract, Handler, and Screen checks (per mapped system)
  for (const sys of model.systems) {
    if (!sys.system.mapped) continue;
    for (const iface of sys.stub_contracts?.interfaces ?? []) {
      if ((iface.entries ?? []).length === 0) {
        entries.push({
          id: `gap:empty_interface:${iface.id}`,
          code: "empty_interface",
          axis: "integrity",
          severity: "error",
          blocking: true,
          tier: "agent_populate",
          message: `Stub interface '${iface.id}' on ${sys.id} has 0 endpoint entries`,
          subject: { system_id: sys.id, entity_id: iface.id },
          remediation: { kind: "author_yaml", summary: `Populate endpoint entries for '${iface.id}'`, autofixable: false },
        });
      }
    }
    for (const sch of sys.stub_contracts?.schemas ?? []) {
      if ((sch.fields ?? []).length === 0) {
        entries.push({
          id: `gap:empty_dto_schema:${sch.id}`,
          code: "empty_dto_schema",
          axis: "integrity",
          severity: "error",
          blocking: true,
          tier: "agent_populate",
          message: `Stub schema '${sch.id}' on ${sys.id} declares 0 fields`,
          subject: { system_id: sys.id, entity_id: sch.id },
          remediation: { kind: "author_yaml", summary: `Populate fields on schema '${sch.id}'`, autofixable: false },
        });
      }
    }
    for (const comp of sys.components) {
      const compAtts = comp.component.red_flag_attestations;
      const kind = comp.component.kind ?? "component";
      const depth = comp.component.depth ?? "full";
      const isSupporting = Boolean(comp.component.role || comp.component.supports);

      // Tier 2: empty_interface & empty_dto_schema
      for (const iface of comp.contracts.interfaces ?? []) {
        if ((iface.entries ?? []).length === 0) {
          entries.push({
            id: `gap:empty_interface:${iface.id}`,
            code: "empty_interface",
            axis: "integrity",
            severity: "error",
            blocking: true,
            tier: "agent_populate",
            message: `Interface '${iface.id}' on ${comp.id} has 0 endpoint entries`,
            subject: { system_id: sys.id, component_id: comp.id, entity_id: iface.id },
            remediation: {
              kind: "author_yaml",
              summary: `Populate endpoint entries for '${iface.id}' or remove the empty interface`,
              autofixable: false,
            },
          });
        }
      }
      for (const sch of comp.contracts.schemas ?? []) {
        if ((sch.fields ?? []).length === 0) {
          entries.push({
            id: `gap:empty_dto_schema:${sch.id}`,
            code: "empty_dto_schema",
            axis: "integrity",
            severity: "error",
            blocking: true,
            tier: "agent_populate",
            message: `Schema '${sch.id}' on ${comp.id} declares 0 fields`,
            subject: { system_id: sys.id, component_id: comp.id, entity_id: sch.id },
            remediation: {
              kind: "author_yaml",
              summary: `Populate fields on schema '${sch.id}'`,
              autofixable: false,
            },
          });
        }
      }

      // Tier 2: empty_handler_logic (handlers or procedures with 0 steps, placeholder stubs, or empty control-flow branches)
      const nonImplementedEndpointIds = new Set<string>();
      for (const iface of comp.contracts.interfaces ?? []) {
        if (iface.known_from !== "implementation" && iface.known_from !== "declared-spec") {
          for (const ep of iface.entries ?? []) nonImplementedEndpointIds.add(ep.id);
        }
      }
      for (const h of comp.handlers.handlers) {
        if (
          /(?:^|\/)(?:get-|head-|any-)?(?:api-)?(?:health(?:check(?:-[a-z0-9-]+)?|z|-?live(?:ness)?|-?ready|-?readiness)?|livez?|readyz?|probes?(?:-(?:live|ready|startup))?|metrics|ping|status|(?:admin-app-)?version)$/i.test(
            h.id,
          )
        ) {
          continue;
        }
        if (nonImplementedEndpointIds.has(h.on)) continue;
        const hasZeroSteps = !Array.isArray(h.steps) || h.steps.length === 0;
        const isStub = !hasZeroSteps && isPlaceholderStubSteps(h.steps);
        const hasEmptyBranch = !hasZeroSteps && hasEmptyNestedBranch(h.steps);
        if (hasZeroSteps || isStub || hasEmptyBranch) {
          entries.push({
            id: `gap:empty_handler_logic:${h.id}`,
            code: "empty_handler_logic",
            axis: "integrity",
            severity: "error",
            blocking: true,
            tier: "agent_populate",
            message: hasZeroSteps
              ? `Handler '${h.id}' on ${comp.id} has 0 steps (blank logic in UI)`
              : isStub
                ? `Handler '${h.id}' on ${comp.id} only has placeholder execute/respond stub steps (no traced execution flow)`
                : `Handler '${h.id}' on ${comp.id} contains an empty control-flow branch (if/each/try/parallel)`,
            subject: { system_id: sys.id, component_id: comp.id, entity_id: h.id },
            location: h.source_file ? { model_file: h.source_file } : undefined,
            remediation: {
              kind: "author_yaml",
              summary: isStub
                ? `Refresh handler '${h.id}' via call-graph synthesis ('groundwork handlers scaffold') or trace its execution steps from source code`
                : `Trace and populate handler steps for '${h.id}' from source code`,
              ...(h.source_file ? { target_file: h.source_file } : {}),
              autofixable: false,
            },
          });
        }
      }
      for (const p of comp.handlers.procedures ?? []) {
        const hasZeroSteps = !Array.isArray(p.steps) || p.steps.length === 0;
        const isStub = !hasZeroSteps && isPlaceholderStubSteps(p.steps);
        const hasEmptyBranch = !hasZeroSteps && hasEmptyNestedBranch(p.steps);
        if (hasZeroSteps || isStub || hasEmptyBranch) {
          entries.push({
            id: `gap:empty_handler_logic:${p.id}`,
            code: "empty_handler_logic",
            axis: "integrity",
            severity: "error",
            blocking: true,
            tier: "agent_populate",
            message: isStub
              ? `Procedure '${p.id}' on ${comp.id} only has placeholder execute/respond stub steps`
              : `Procedure '${p.id}' on ${comp.id} has 0 steps or an empty control-flow branch`,
            subject: { system_id: sys.id, component_id: comp.id, entity_id: p.id },
            location: p.source_file ? { model_file: p.source_file } : undefined,
            remediation: {
              kind: "author_yaml",
              summary: `Populate steps for procedure '${p.id}'`,
              ...(p.source_file ? { target_file: p.source_file } : {}),
              autofixable: false,
            },
          });
        }
      }

      // Tier 3: isolated_component (skip supporting repos & contract-only depths)
      if (
        !isSupporting &&
        depth !== "contract-only" &&
        !connectedIds.has(comp.id) &&
        !isRedFlagAttested(compAtts, "isolated_component")
      ) {
        entries.push({
          id: `gap:isolated_component:${comp.id}`,
          code: "isolated_component",
          axis: "depth",
          severity: "warning",
          blocking: false,
          tier: "red_flag_clearance",
          message: `${kind === "service" || kind === "app" ? "Runtime " : ""}${kind} '${comp.id}' has 0 inbound and 0 outbound relationships in the architecture graph`,
          subject: { system_id: sys.id, component_id: comp.id, entity_id: comp.id },
          remediation: {
            kind: "author_yaml",
            summary:
              kind === "module"
                ? `Link '${comp.id}' via manifest dependencies/callers, or add a verified_exception attestation`
                : `Model inbound/outbound calls, store access, or topic edges for '${comp.id}', or add a verified_exception attestation`,
            autofixable: false,
          },
          meta: { component_kind: kind, depth },
        });
      }

      // Tier 3: dead_end_service (skip contract-only services)
      const hasInboundTriggers =
        (comp.contracts.interfaces ?? []).some((i) => i.entries.length > 0) ||
        (comp.contracts.subscriptions ?? []).length > 0;
      if (
        kind === "service" &&
        depth !== "contract-only" &&
        hasInboundTriggers &&
        !outboundRuntimeByComp.has(comp.id) &&
        !isRedFlagAttested(compAtts, "dead_end_service")
      ) {
        entries.push({
          id: `gap:dead_end_service:${comp.id}`,
          code: "dead_end_service",
          axis: "depth",
          severity: "warning",
          blocking: false,
          tier: "red_flag_clearance",
          message: `Service '${comp.id}' exposes inbound endpoints/subscriptions but has 0 outbound calls, store reads/writes, or published events`,
          subject: { system_id: sys.id, component_id: comp.id, entity_id: comp.id },
          remediation: {
            kind: "author_yaml",
            summary: `Populate handler calls/store/topic effects for '${comp.id}', or add a verified_exception attestation if pure stateless compute`,
            autofixable: false,
          },
        });
      }

      // Tier 3: screen_without_api_or_nav (also cleared by an authored screen handler with steps!)
      const authoredScreenTriggers = new Set(
        comp.handlers.handlers
          .filter((h) => (h.on ?? "").startsWith("screen:") && h.steps.length > 0)
          .map((h) => (h.on ?? "").toLowerCase()),
      );
      const modeledHandledRoutes = new Set<string>();
      const modeledHandledFiles = new Set<string>();
      for (const mScr of comp.screens.screens) {
        if (!authoredScreenTriggers.has(mScr.id.toLowerCase())) continue;
        if (mScr.route) modeledHandledRoutes.add(canonicalizePath(mScr.route));
        for (const cite of mScr.cites ?? []) {
          const raw = typeof cite === "string" ? cite : "code" in cite ? cite.code : undefined;
          if (!raw) continue;
          const parsed = parseCodeCiteString(raw, {
            homes: sys.system.homes,
            default_home_key: comp.component.home,
          });
          if (parsed.code_file) {
            modeledHandledFiles.add(parsed.code_file.replace(/\\/g, "/").toLowerCase());
          }
        }
      }
      const compEvidence = bindings.byComponent.get(comp.id)?.evidence;
      if (depth === "full" && !isSupporting && comp.component.invariants === undefined) {
        entries.push({
          id: `gap:unassessed_invariants:${comp.id}`, code: "unassessed_invariants",
          axis: "depth", severity: "warning", blocking: false, tier: "agent_populate",
          message: `Full-depth component '${comp.id}' has no recorded assessment of its invariants.`,
          subject: { system_id: sys.id, component_id: comp.id, entity_id: comp.id },
          remediation: { kind: "author_yaml", summary: "Review the implementation and tests for rules the component must preserve. Record supported invariants and citations in component.yaml. An explicit empty invariants list records a review that found none.", autofixable: false },
        });
      }
      if (depth === "full" && !comp.component.does?.trim() && !isSupporting) {
        entries.push({
          id: `gap:missing_component_purpose:${comp.id}`, code: "missing_component_purpose",
          axis: "orientation", severity: "warning", blocking: false, tier: "agent_populate",
          message: `Full-depth component '${comp.id}' has no description of its business responsibility.`,
          subject: { system_id: sys.id, component_id: comp.id, entity_id: comp.id },
          remediation: { kind: "author_yaml", summary: "Read the implementation and tests, then describe the responsibility in component.yaml under does and cite the supporting source.", autofixable: false },
        });
      }
      if (compEvidence?.evidence_key) {
        const mounts = new Set<string>();
        for (const observation of compEvidence.surfaces) {
          if (!Array.isArray(observation.details?.mounts)) continue;
          for (const site of observation.details.mounts) {
            if (site && typeof site.file === "string" && Number.isInteger(site.line)) mounts.add(`${site.file}#L${site.line}`);
          }
        }
        for (const iface of comp.contracts.interfaces ?? []) for (const ep of iface.entries) {
          if (!mounts.size || ep.method?.toUpperCase() !== "ANY") continue;
          for (const cite of ep.cites ?? []) {
            const raw = typeof cite === "string" ? cite : "code" in cite ? cite.code : undefined;
            if (!raw) continue;
            const source = parseCodeCiteString(raw, { homes: sys.system.homes, default_home_key: comp.component.home });
            if (source.repo_key !== compEvidence.evidence_key || !source.lines || source.lines[0] !== source.lines[1] ||
                !mounts.has(`${source.code_file}#L${source.lines[0]}`)) continue;
            entries.push({
              id: `gap:endpoint_cites_router_mount:${ep.id}`, code: "endpoint_cites_router_mount",
              axis: "scanner", severity: "warning", blocking: false, tier: "advisory",
              message: `Endpoint ${ep.id} cites a router mount at ${raw}. Verify whether an independent terminal handler also serves this path.`,
              subject: { system_id: sys.id, component_id: comp.id, entity_id: ep.id, repo_key: compEvidence.evidence_key },
              remediation: { kind: "manual_review", summary: "Review the mounted endpoints and any references before retiring the alias.", autofixable: false },
            });
            break;
          }
        }
      }
      if (kind === "service" && !isSupporting && compEvidence?.evidence?.inventory &&
          compEvidence.package_structure?.source_files && depth !== "contract-only") {
        const records = compEvidence.surfaces;
        const hasBackground = !!comp.contracts.jobs?.length || !!comp.contracts.subscriptions?.length ||
          records.some(s => s.kind === "job" || (s.kind === "subscription" && s.denominator === "source_heuristic"));
        const hasApi = records.some(s => {
          if (s.kind === "outbound_call") return s.denominator === "source_heuristic" && !isDeclarationOnlyOutbound(s);
          const role = apiObservationRole(s);
          return (s.kind === "route" || s.kind === "ws_channel") && (role === "implementation" || role === "conditional");
        });
        const routes = records.filter(s => s.kind === "route" && apiObservationRole(s) === "implementation");
        const pkg = compEvidence.package_structure.package_root;
        const issues = compEvidence.evidence.repository.diagnostics?.issues ?? [];
        const limitations = [...new Set(issues.filter(i => i.package_root === pkg || i.code === "incomplete_file_walk").map(i => i.code))];
        const startup = compEvidence.package_structure.entrypoints.map(ep => ep.name);
        const coverage = `Scanned ${compEvidence.evidence_key} (${pkg}), ${compEvidence.package_structure.source_files} source files. Entrypoints: ${startup.slice(0, 3).join(", ") || "none detected"}.${limitations.length ? " Scan findings: " + limitations.join(", ") + "." : ""}`;
        if (routes.length && !servicesWithCallers.has(comp.id) && !isRedFlagAttested(compAtts, "no_observed_callers")) {
          entries.push({
            id: `gap:no_observed_callers:${comp.id}`, code: "no_observed_callers",
            axis: "coverage", severity: "warning", blocking: false, tier: "red_flag_clearance",
            message: `Service '${comp.id}' has ${routes.length} runtime route observation(s) and no incoming API call from another component in the workspace graph. ${coverage}`,
            subject: { system_id: sys.id, component_id: comp.id, entity_id: comp.id, repo_key: compEvidence.evidence_key },
            remediation: { kind: "manual_review", summary: "Inspect client call sites, GitOps/config wiring, gateway routing, external consumers and caller scan coverage. Record a source-backed caller or document a verified exception with the evidence checked.", autofixable: false },
          });
        }
        if (!hasApi && !hasBackground && !isRedFlagAttested(compAtts, "no_observed_api_connections")) {
          entries.push({
            id: `gap:no_observed_api_connections:${comp.id}`, code: "no_observed_api_connections",
            axis: "scanner", severity: "warning", blocking: false, tier: "red_flag_clearance",
            message: `No runtime API registrations or outbound API calls were observed in the scanned code for service '${comp.id}'. Check its code home, startup and integration code, or confirm that it operates without an API. ${coverage}`,
            subject: { system_id: sys.id, component_id: comp.id, entity_id: comp.id, repo_key: compEvidence.evidence_key },
            remediation: { kind: "rescan", summary: "Verify the service role and its source coverage before adding model relationships.", autofixable: false },
          });
        }
      }
      const allRepoScreens =
        kind === "app" && compEvidence?.evidence_key
          ? model.evidence[compEvidence.evidence_key]?.screens?.screens ?? []
          : [];
      const pkgPrefix = (compEvidence?.package_root?.path ?? compEvidence?.home_path ?? ".").replace(/^\.\/|\/+$/g, "");
      const scannedScreens =
        pkgPrefix && pkgPrefix !== "."
          ? allRepoScreens.filter((scr) => {
              const f = scr.file.replace(/\\/g, "/");
              return f === pkgPrefix || f.startsWith(`${pkgPrefix}/`);
            })
          : allRepoScreens;
      const EMBEDDED_AUTH_OR_DOCS_WIDGET_RX =
        /^(?:SignIn|SignUp|UserProfile|OrganizationProfile|CreateOrganization|OrganizationList|Waitlist|ClerkProvider|RedirectToSignIn|DocsPage|DocsBody|DocsLayout|DocsTitle|DocsDescription|MDX|MDXContent|SwaggerUI|RedocStandalone|ApiReference|ScalarApiReference|Fumadocs|Nextra)$/i;
      for (const scr of scannedScreens) {
        const scrExt = scr as typeof scr & {
          readonly screen_id?: string;
          readonly child_api_calls?: readonly unknown[];
          readonly child_nav_links?: readonly unknown[];
        };
        const hasApis = (scr.api_calls?.length ?? 0) > 0 || (scrExt.child_api_calls?.length ?? 0) > 0;
        const hasNav = (scr.nav_links?.length ?? 0) > 0 || (scrExt.child_nav_links?.length ?? 0) > 0;
        const hasEmbeddedAuthOrDocsWidget =
          (scr.blocks ?? []).some((b) => EMBEDDED_AUTH_OR_DOCS_WIDGET_RX.test(b.component)) ||
          (scr.child_components ?? []).some((c) => EMBEDDED_AUTH_OR_DOCS_WIDGET_RX.test(c.name));
        const hasChildNavBlock = (scr.blocks ?? []).some((b) => b.kind === "nav" && Boolean(b.source_file));
        const scrId = scrExt.screen_id ?? scr.route ?? scr.file;
        const scrTarget = scr.route ?? scrId;
        const scrNormRoute = scr.route ? canonicalizePath(scr.route) : undefined;
        const scrNormFile = scr.file.replace(/\\/g, "/").toLowerCase();
        const hasAuthoredHandler =
          authoredScreenTriggers.has(scrId.toLowerCase()) ||
          authoredScreenTriggers.has(`screen:${scrTarget.toLowerCase()}`) ||
          (scrNormRoute !== undefined && modeledHandledRoutes.has(scrNormRoute)) ||
          modeledHandledFiles.has(scrNormFile);
        if (
          !hasApis &&
          !hasNav &&
          !hasEmbeddedAuthOrDocsWidget &&
          !hasChildNavBlock &&
          !hasAuthoredHandler &&
          !isRedFlagAttested(compAtts, "screen_without_api_or_nav", scrTarget)
        ) {
          entries.push({
            id: `gap:screen_without_api_or_nav:${comp.id}:${scrTarget}`,
            code: "screen_without_api_or_nav",
            axis: "depth",
            severity: "warning",
            blocking: false,
            tier: "red_flag_clearance",
            message: `Screen '${scrTarget}' in ${comp.id} has 0 API calls and 0 navigation links`,
            subject: { system_id: sys.id, component_id: comp.id, entity_id: scrId },
            location: { code_file: scr.file },
            remediation: {
              kind: "author_yaml",
              summary: `Model a screen handler or add a verified_exception attestation (target: ${scrTarget}) if static page`,
              autofixable: false,
            },
          });
        }
      }
    }
  }

  // 8d. Externals (Tier 2 empty contracts + Tier 3 unused_external) & Flows (Tier 2 empty_flow + unresolved_ref)
  for (const ext of model.externals) {
    const extAtts = ext.external.red_flag_attestations;
    for (const iface of ext.contracts.interfaces ?? []) {
      if ((iface.entries ?? []).length === 0) {
        entries.push({
          id: `gap:empty_interface:${iface.id}`,
          code: "empty_interface",
          axis: "integrity",
          severity: "error",
          blocking: true,
          tier: "agent_populate",
          message: `External interface '${iface.id}' on ${ext.id} has 0 endpoint entries`,
          subject: { entity_id: iface.id },
          remediation: { kind: "author_yaml", summary: `Populate endpoint entries for '${iface.id}'`, autofixable: false },
        });
      }
    }
    if (!connectedIds.has(ext.id) && !isRedFlagAttested(extAtts, "unused_external")) {
      entries.push({
        id: `gap:unused_external:${ext.id}`,
        code: "unused_external",
        axis: "depth",
        severity: "warning",
        blocking: false,
        tier: "red_flag_clearance",
        message: `External '${ext.id}' has 0 callers or references in the architecture graph`,
        subject: { entity_id: ext.id },
        remediation: {
          kind: "author_yaml",
          summary: `Link callers to '${ext.id}', remove it if obsolete, or add a verified_exception attestation`,
          autofixable: false,
        },
      });
    }

    const boundary = ext.external.boundary;
    if (!boundary || boundary === "unclassified") {
      entries.push({
        id: `gap:unclassified_external:${ext.id}`,
        code: "unclassified_external",
        axis: "depth",
        severity: "warning",
        blocking: false,
        tier: "advisory",
        message: `External '${ext.id}' (${ext.external.name}) is not classified as third_party vs internal_unmapped`,
        subject: { entity_id: ext.id },
        remediation: {
          kind: "run_cli",
          summary: `Run 'groundwork external classify --apply' for known vendors, then classify remaining externals or promote in-org systems to mapped: false`,
          command: `npm run groundwork -- external classify --apply`,
          autofixable: true,
        },
      });
    } else if (boundary === "internal_unmapped") {
      const access = ext.external.access ?? "scan_gap";
      const isAcceptedEdge = access === "no_access" || access === "out_of_scope";
      const note = ext.external.access_note ? ` — ${ext.external.access_note}` : "";
      entries.push({
        id: `gap:unscanned_internal_edge:${ext.id}`,
        code: "unscanned_internal_edge",
        axis: "depth",
        severity: isAcceptedEdge ? "info" : "warning",
        blocking: false,
        tier: "advisory",
        message: isAcceptedEdge
          ? `Internal edge system '${ext.id}' (${ext.external.name}) is unscanned [${access.replace("_", " ")}]${note}`
          : `Internal edge system '${ext.id}' (${ext.external.name}) is company-owned but not scanned [scan gap]${note}`,
        subject: { entity_id: ext.id },
        remediation: {
          kind: "author_yaml",
          summary: isAcceptedEdge
            ? `Accepted boundary (${access.replace("_", " ")}). Scan and promote to systems/ when repository access becomes available.`
            : `Either add its repo and scan it, promote it to a mapped: false system in its domain, or set access: no_access / out_of_scope in externals/${ext.slug}/external.yaml`,
          autofixable: false,
        },
      });
    }
  }

  for (const flow of model.flows) {
    if (!Array.isArray(flow.steps) || flow.steps.length === 0) {
      entries.push({
        id: `gap:empty_flow:${flow.id}`,
        code: "empty_flow",
        axis: "integrity",
        severity: "error",
        blocking: true,
        tier: "agent_populate",
        message: `Flow '${flow.id}' declares 0 steps`,
        subject: { entity_id: flow.id },
        remediation: {
          kind: "author_yaml",
          summary: `Populate steps for flow '${flow.id}' or remove the empty flow`,
          autofixable: false,
        },
      });
    } else {
      for (const fStep of flow.steps) {
        if (fStep.ref && !index.byId.has(fStep.ref)) {
          entries.push({
            id: `gap:unresolved_ref:${flow.id}:${fStep.id}:${fStep.ref}`,
            code: "unresolved_ref",
            axis: "integrity",
            severity: "error",
            blocking: true,
            tier: "agent_populate",
            message: `Flow '${flow.id}' step '${fStep.id}' references unknown entity '${fStep.ref}'`,
            subject: { entity_id: flow.id },
            remediation: {
              kind: "author_yaml",
              summary: `Fix broken ref '${fStep.ref}' in flow '${flow.id}'`,
              autofixable: false,
            },
          });
        }
      }
    }
  }

  // Map (repoKey, pkgRoot) -> component IDs so scanner issues can check whether config/GitOps wiring or triage resolved dynamic calls
  const compsByRepoPkg = new Map<string, string[]>();
  const compById = new Map<string, (typeof model.systems)[number]["components"][number]>();
  for (const sys of model.systems) {
    for (const comp of sys.components) {
      compById.set(comp.id, comp);
      const citedFiles = new Set<string>();
      for (const h of comp.handlers.handlers) {
        for (const st of h.steps) {
          if (!st.call) continue;
          for (const cite of [...(st.cites ?? []), ...(h.cites ?? [])]) {
            const rawCite = typeof cite === "string" ? cite : "code" in cite ? cite.code : undefined;
            if (!rawCite) continue;
            const rel = rawCite.replace(/^[^:]+:/, "").replace(/#L\d+(?:-\d+)?$/, "");
            if (rel) citedFiles.add(rel);
          }
        }
      }
      if (citedFiles.size > 0) modeledCallFilesByComp.set(comp.id, citedFiles);
      const ev = bindings.byComponent.get(comp.id)?.evidence;
      const rk = ev?.evidence_key ?? comp.component.home;
      if (!rk) continue;
      const pkg = ev?.package_structure?.package_root ?? ev?.package_root?.path ?? ".";
      for (const key of [`${rk}|${pkg}`, `${rk}|*`]) {
        const list = compsByRepoPkg.get(key) ?? [];
        if (!list.includes(comp.id)) list.push(comp.id);
        compsByRepoPkg.set(key, list);
      }
    }
  }

  // 8e. Evidence-level Scanner Error checks (Tier 1)
  for (const [repoKey, ev] of Object.entries(model.evidence)) {
    const surfaces = ev.inventory?.surfaces ?? [];
    const pkgRoots = ev.repository.package_roots ?? [];
    const diag = ev.repository.diagnostics;

    const dynamicIssuesByPkg = new Map<string, number>();
    for (const issue of diag?.issues ?? []) {
      if (issue.code === "only_dynamic_api_calls") {
        dynamicIssuesByPkg.set(issue.package_root, (dynamicIssuesByPkg.get(issue.package_root) ?? 0) + 1);
      }
    }

    for (const issue of diag?.issues ?? []) {
      const matchedComps =
        compsByRepoPkg.get(`${repoKey}|${issue.package_root}`) ??
        compsByRepoPkg.get(`${repoKey}|*`) ??
        [];
      const isDynamicIssue =
        issue.code === "only_dynamic_api_calls" || issue.code === "dynamic_graphql_query";
      const dynamicCandidates =
        isDynamicIssue
          ? [
              `outbound:dynamic:${issue.file}`,
              `outbound:fetch-dynamic:${issue.file}`,
              `outbound:dynamic-graphql:${issue.file}`,
              ...surfaces
                .filter((s) => s.kind === "outbound_call" && s.file === issue.file)
                .flatMap((s) => [s.surface_id, s.surface_key, ...(s.match_keys ?? [])].filter(Boolean) as string[]),
            ]
          : [];
      const triagedDynamic =
        isDynamicIssue &&
        matchedComps.some((cid) =>
          (compById.get(cid)?.component.triage ?? []).some(
            (r) =>
              r.disposition !== "deferred" &&
              dynamicCandidates.some((cand) => matchesTriageSurfacePattern(cand, r.surface)),
          ),
        );
      if (triagedDynamic) continue;
      const pkgDynamicCount = dynamicIssuesByPkg.get(issue.package_root) ?? 1;
      const resolvedDynamicViaGraph =
        issue.code === "only_dynamic_api_calls"
          ? matchedComps.some(
              (cid) =>
                modeledCallFilesByComp.get(cid)?.has(issue.file) ||
                (outboundApiCallCount.get(cid) ?? 0) >= pkgDynamicCount,
            )
          : issue.code === "dynamic_graphql_query" &&
            matchedComps.some((cid) => modeledCallFilesByComp.get(cid)?.has(issue.file));
      const allMatchedAreModules =
        matchedComps.length > 0 &&
        matchedComps.every((cid) => compById.get(cid)?.component.kind === "module");
      if (isDynamicIssue && (resolvedDynamicViaGraph || allMatchedAreModules)) {
        continue;
      }
      if (
        issue.code === "no_observed_outbound_api" &&
        matchedComps.some(
          (cid) =>
            (outboundApiCallCount.get(cid) ?? 0) > 0 ||
            isRedFlagAttested(compById.get(cid)?.component.red_flag_attestations, "no_observed_outbound_api"),
        )
      ) {
        continue;
      }
      if (
        issue.code === "no_observed_inbound_api" &&
        matchedComps.some(
          (cid) =>
            (compById.get(cid)?.contracts.interfaces ?? []).some((i) => i.entries.length > 0) ||
            isRedFlagAttested(compById.get(cid)?.component.red_flag_attestations, "no_observed_inbound_api"),
        )
      ) {
        continue;
      }
      if (issue.code === "empty_api_spec" || issue.code === "invalid_api_spec") {
        const attestCode = issue.code;
        if (
          matchedComps.some(
            (cid) =>
              isRedFlagAttested(compById.get(cid)?.component.red_flag_attestations, attestCode, issue.file) ||
              isRedFlagAttested(compById.get(cid)?.component.red_flag_attestations, attestCode),
          )
        ) {
          continue;
        }
      }
      const isScannerError =
        issue.code === "incomplete_file_walk" ||
        issue.code === "invalid_api_spec" ||
        issue.code === "unparsed_config_urls" ||
        issue.code === "only_dynamic_api_calls";
      entries.push({
        id: `gap:${issue.code}:${repoKey}:${issue.package_root}:${issue.file}${issue.line ? "#L" + issue.line : ""}`,
        code: issue.code, axis: "scanner", severity: isScannerError ? "error" : "warning",
        blocking: isScannerError, tier: isScannerError ? "scanner_error" : "advisory",
        message: `${issue.message} (${repoKey}:${issue.file})`,
        subject: {
          repo_key: repoKey,
          ...(matchedComps.length === 1 ? { component_id: matchedComps[0] } : {}),
          entity_id: `repo:${repoKey}:${issue.package_root}`,
        },
        remediation:
          issue.code === "dynamic_graphql_query"
            ? {
                kind: "author_yaml",
                summary: `Inspect ${issue.file}${issue.line ? `:${issue.line}` : ""} to determine which GraphQL operations are built at runtime, then model the target calls or triage the surface.`,
                autofixable: false,
              }
            : {
                kind: "rescan",
                summary: `Inspect ${issue.file} and rerun the scanner after correcting the source or extractor.`,
                autofixable: false,
              },
      });
    }
    if (ev.repository.scanner_version && /^(?:[1-9]\d*\.|0\.(?:[5-9]|[1-9]\d+)\.)/.test(ev.repository.scanner_version)) {
      for (const [file, artifact] of [["structure.json", ev.structure], ["call-graph.json", ev.call_graph], ["cite-anchors.json", ev.anchors]] as const) {
        if (artifact) continue;
        entries.push({
          id: `gap:missing_scan_artifact:${repoKey}:${file}`, code: "missing_scan_artifact", axis: "scanner",
          severity: "error", blocking: true, tier: "scanner_error",
          message: `Scan of '${repoKey}' is missing readable, matching ${file} evidence.`,
          subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
          remediation: { kind: "rescan", summary: "Refresh the repository and verify all evidence files were published together.", autofixable: false },
        });
      }
    }
    if (!ev.inventory) {
      entries.push({
        id: `gap:missing_scan_inventory:${repoKey}`, code: "missing_scan_inventory", axis: "scanner",
        severity: "error", blocking: true, tier: "scanner_error",
        message: `No readable surface inventory for '${repoKey}'. API coverage is unknown.`,
        subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
        remediation: { kind: "rescan", summary: "Regenerate inventory.json and verify that it loads.", autofixable: false },
      });
    }
    if (diag?.sparse_checkout) {
      entries.push({
        id: `gap:sparse_checkout_suspected:${repoKey}`,
        code: "sparse_checkout_suspected",
        axis: "scanner",
        severity: "error",
        blocking: true,
        tier: "scanner_error",
        message: `Repository '${repoKey}' has git sparse-checkout enabled — scan coverage is incomplete`,
        subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
        remediation: { kind: "rescan", summary: `Disable git sparse-checkout on '${repoKey}' and rescan`, autofixable: false },
      });
    }
    if (diag?.tree_sitter_errors && diag.tree_sitter_errors.length > 0) {
      entries.push({
        id: `gap:tree_sitter_load_failed:${repoKey}`,
        code: "tree_sitter_load_failed",
        axis: "scanner",
        severity: "error",
        blocking: true,
        tier: "scanner_error",
        message: `Tree-sitter AST parser failed while scanning '${repoKey}': ${diag.tree_sitter_errors[0]}`,
        subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
        remediation: { kind: "rescan", summary: `Fix Tree-sitter WASM/grammar loading and rescan '${repoKey}'`, autofixable: false },
      });
    }
    if (diag?.skipped_large_files && diag.skipped_large_files.length > 0) {
      const sample = diag.skipped_large_files.slice(0, 5).join(", ");
      entries.push({
        id: `gap:skipped_large_source_file:${repoKey}`,
        code: "skipped_large_source_file",
        axis: "scanner",
        severity: "error",
        blocking: true,
        tier: "scanner_error",
        message: `Repository '${repoKey}' skipped ${diag.skipped_large_files.length} source/spec file(s) exceeding the scanner file-size limit (${sample}${diag.skipped_large_files.length > 5 ? ", …" : ""})`,
        subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
        remediation: { kind: "rescan", summary: `Inspect or raise size cap for large source/spec files in '${repoKey}'`, autofixable: false },
      });
    }

    // zero_surface_repo: structurally classify non-runtime repositories using structure.json
    // (docs sites, .github/CI scripts, pure library/SDK/contract packages with no web/server framework,
    // or <= 2 source files) so only genuine runtime repos with unparsed code block Tier 1.
    if (ev.inventory && surfaces.length === 0) {
      const hasStructure = Boolean(ev.structure);
      const structPkgs = ev.structure?.packages ?? [];
      const totalSourceFiles = structPkgs.reduce((sum, p) => sum + (p.source_files ?? 0), 0);
      const substantialPkgs = structPkgs.filter((p) => (p.source_files ?? 0) >= 3);
      const pkgsToClassify = substantialPkgs.length > 0 ? substantialPkgs : structPkgs.filter((p) => (p.source_files ?? 0) > 0);
      const isNonRuntimePkgPath = (p: string) =>
        /(?:^|\/)(?:docs?|documentation|\.github|scripts?|tools?|tests?|__tests__|e2e|examples?|benchmarks?|fixtures?)(?:\/|$)/i.test(p) ||
        /(?:^|[./_-])(?:lib|libs|library|libraries|sdk|contracts?|pb-contracts|types|common|shared|domain|models?|abstractions|dto|renderer|components|ui-kit|design-system)(?:$|\/|\.)/i.test(p);
      const isLibraryPackageRoot = (pr: typeof pkgRoots[number] | undefined): boolean => {
        if (!pr) return false;
        const hasRuntimeFw = (pr.frameworks ?? []).some((fw) =>
          /next|express|fastify|hono|nest|spring-web|aspnetcore|gin|echo|fiber|fastapi|django|flask|actix|axum|angular|streamlit|remix|expo|blazor|phoenix|azure-functions|dotnet-worker|dotnet-maui/i.test(fw.name),
        );
        if (hasRuntimeFw) return false;
        if (
          pr.manifest.endsWith(".csproj") ||
          /(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?|package\.json|go\.mod|pyproject\.toml|Cargo\.toml)$/.test(pr.manifest)
        ) {
          return true;
        }
        return isNonRuntimePkgPath(pr.path);
      };
      const allPkgsStructurallyNonRuntime =
        hasStructure &&
        pkgsToClassify.length > 0 &&
        pkgsToClassify.every((p) => {
          const pr = pkgRoots.find((r) => r.path === p.package_root);
          return isLibraryPackageRoot(pr) || (!pr && isNonRuntimePkgPath(p.package_root));
        });
      const nonRuntimeRepoRx =
        /(?:^|[-_])(?:gitops|devops|docs?|documentation|github-pages|observability|workflows?|config|configserver|sdk|librar(?:y|ies)|libs?|test-libs|e2e-tests|tests?|test-tools|examples?|cli|tools?|contracts?|pb-contracts|workspace|workspaces|agent-ops|prompt-engineering|awesome-copilot|ci|para|github-config|ado-to-notion|package-generator|validator|logging|client-registry|domain|models?|common|shared|renderer)(?:$|[-_])/i;
      const isNonRuntime =
        nonRuntimeRepoRx.test(repoKey) ||
        allPkgsStructurallyNonRuntime ||
        (hasStructure && totalSourceFiles <= 3);
      if (!isNonRuntime) {
        entries.push({
          id: `gap:zero_surface_repo:${repoKey}`,
          code: "zero_surface_repo",
          axis: "scanner",
          severity: "error",
          blocking: true,
          tier: "scanner_error",
          message:
            pkgRoots.length === 0
              ? `Scanned repository '${repoKey}' detected 0 package roots and 0 surfaces — layout or language may not be recognized`
              : `Scanned repository '${repoKey}' emitted 0 surfaces across ${pkgRoots.length} package root(s)`,
          subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
          remediation: {
            kind: "rescan",
            summary: `Fix scanner layout/framework detection for '${repoKey}' and rescan`,
            autofixable: false,
          },
          meta: { package_roots: pkgRoots.length, total_surfaces: 0, source_files: totalSourceFiles, non_runtime: false },
        });
      }
    }

    // zero_surface_package: web/API app packages with >=20 source files and 0 surfaces (skip shared library sub-projects like Core/Common/Abstractions/VersionHandling)
    const byPkg = ev.inventory?.summary.by_package ?? {};
    const pkgByPath = new Map(pkgRoots.map((p) => [p.path, p]));
    const webFws = new Set(["next", "express", "fastify", "hono", "@nestjs/core", "react-router-dom", "aspnetcore", "spring-web"]);
    const libraryPkgRx = /(?:^|[./_-])(?:core|common|shared|abstractions|domain|models|contracts|dto|adapter|connector|client|libraries|libs|versionhandling|enrich|apis?)(?:$|[./_-])/i;
    for (const sp of ev.structure?.packages ?? []) {
      if (sp.source_files < 20) continue;
      if ((byPkg[sp.package_root] ?? 0) > 0) continue;
      if (libraryPkgRx.test(sp.package_root) || /(?:^|-)libs?$|libraries$/i.test(repoKey)) continue;
      const pr = pkgByPath.get(sp.package_root);
      if (!pr || !pr.frameworks.some((f) => webFws.has(f.name))) continue;
      entries.push({
        id: `gap:zero_surface_package:${repoKey}:${sp.package_root}`,
        code: "zero_surface_package",
        axis: "scanner",
        severity: "error",
        blocking: true,
        tier: "scanner_error",
        message: `Web/API package '${sp.package_root}' in '${repoKey}' has ${sp.source_files} source files but emitted 0 surfaces`,
        subject: { repo_key: repoKey, entity_id: `repo:${repoKey}:${sp.package_root}` },
        remediation: { kind: "rescan", summary: `Fix framework route/screen extraction for '${sp.package_root}' in '${repoKey}'`, autofixable: false },
      });
    }

    const relTables = surfaces.filter(
      (s) => s.kind === "table" && !NON_TABLE_EXTRACTORS.has(s.extractor),
    );
    const tablesWithoutFields = relTables.filter((s) => {
      if (s.details?.external_entity === true) return false;
      const colDefs = s.details?.column_defs;
      const cols = s.details?.columns;
      return (!Array.isArray(colDefs) || colDefs.length === 0) && (!Array.isArray(cols) || cols.length === 0);
    });
    const emptyScannedTables = tablesWithoutFields.filter(s => s.details?.source_declares_columns === true);
    for (const table of tablesWithoutFields) {
      if (table.details?.source_declares_columns === true || table.details?.explicitly_empty === true) continue;
      entries.push({
        id: `gap:unknown_table_fields:${repoKey}:${table.file}:${table.surface_id}`, code: "unknown_table_fields",
        axis: "scanner", severity: "warning", blocking: false, tier: "advisory",
        message: `Table observation ${table.surface_id} at ${repoKey}:${table.file} has no field definitions. The observation alone cannot establish its schema.`,
        subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
        location: { code_file: table.file, lines: table.lines },
        remediation: { kind: "manual_review", summary: "Check the migration or entity mapping for field definitions and compare it with the scanned evidence.", autofixable: false },
      });
    }
    if (emptyScannedTables.length > 0) {
      const sample = emptyScannedTables
        .slice(0, 6)
        .map((s) => String(s.details?.table ?? s.symbol ?? s.surface_id))
        .join(", ");
      entries.push({
        id: `gap:empty_table_schema:repo:${repoKey}`,
        code: "empty_table_schema",
        axis: "scanner",
        severity: "error",
        blocking: true,
        tier: "scanner_error",
        message: `Repository '${repoKey}' scanned ${emptyScannedTables.length}/${relTables.length} table(s) with 0 columns (${sample}${emptyScannedTables.length > 6 ? ", …" : ""})`,
        subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
        remediation: {
          kind: "rescan",
          summary: `Rescan '${repoKey}' with full SQL DDL / Tree-sitter ORM column extraction`,
          autofixable: false,
        },
        meta: { empty_tables: emptyScannedTables.length, total_tables: relTables.length },
      });
    }

    // Tier 1: route_without_call_graph & call_graph_empty_logic
    const codeRoutes = surfaces.filter((s) => {
      if (s.kind !== "route" || !["implementation", "conditional", "router_fragment"].includes(apiObservationRole(s) ?? "")) return false;
      if ((s.details as Record<string, unknown> | undefined)?.mount_target) return false;
      const dotIdx = s.file.lastIndexOf(".");
      const ext = dotIdx >= 0 ? s.file.slice(dotIdx).toLowerCase() : "";
      return CALL_GRAPH_CODE_EXTS.has(ext);
    });
    if (codeRoutes.length > 0) {
      if (!ev.call_graph) {
        entries.push({
          id: `gap:route_without_call_graph:repo:${repoKey}`,
          code: "route_without_call_graph",
          axis: "scanner",
          severity: "error",
          blocking: true,
          tier: "scanner_error",
          message: `Repository '${repoKey}' has ${codeRoutes.length} code route(s) but call-graph.json is missing`,
          subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
          remediation: { kind: "rescan", summary: `Rescan '${repoKey}' to generate call-graph.json`, autofixable: false },
        });
      } else {
        const cgSymbols = ev.call_graph.symbols ?? [];
        const cgFiles = new Set(cgSymbols.map((sym) => sym.file.replace(/\\/g, "/")));
        const unindexedRoutes = codeRoutes.filter((r) => !cgFiles.has(r.file.replace(/\\/g, "/")));
        if (unindexedRoutes.length > 0) {
          const sample = [...new Set(unindexedRoutes.map((r) => r.file))].slice(0, 5).join(", ");
          entries.push({
            id: `gap:route_without_call_graph:repo:${repoKey}`,
            code: "route_without_call_graph",
            axis: "scanner",
            severity: "error",
            blocking: true,
            tier: "scanner_error",
            message: `Repository '${repoKey}' has ${unindexedRoutes.length}/${codeRoutes.length} code route(s) with 0 call-graph symbols (${sample}${unindexedRoutes.length > 5 ? ", …" : ""}) — handler logic cannot be traced`,
            subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
            remediation: {
              kind: "rescan",
              summary: `Fix call-graph AST extraction for '${repoKey}' so endpoint logic is indexed`,
              autofixable: false,
            },
            meta: { unindexed_routes: unindexedRoutes.length, total_code_routes: codeRoutes.length },
          });
        } else {
          const cgEdges = ev.call_graph.edges ?? [];
          const cgLogic = ev.call_graph.logic_by_symbol ?? {};
          const routeFileSet = new Set(codeRoutes.map((r) => r.file.replace(/\\/g, "/")));
          const interfaceNamesByFile = new Map<string, Set<string>>();
          const routeInterfaceNames = new Set<string>();
          for (const sym of cgSymbols) {
            if (sym.kind === "interface") {
              const f = sym.file.replace(/\\/g, "/");
              const set = interfaceNamesByFile.get(f) ?? new Set<string>();
              set.add(sym.name);
              interfaceNamesByFile.set(f, set);
              if (routeFileSet.has(f)) routeInterfaceNames.add(sym.name);
            }
          }
          // When routes are declared on interfaces (e.g. JAX-RS `*Api` interfaces), include
          // symbols from classes that implement those interfaces so their real handler logic is checked.
          const implClassNames = new Set<string>();
          if (routeInterfaceNames.size > 0) {
            for (const sym of cgSymbols) {
              if (sym.kind === "class" && sym.implements?.some((iface) => routeInterfaceNames.has(iface))) {
                implClassNames.add(sym.name);
              }
            }
          }
          const routeSymIds = new Set(
            cgSymbols
              .filter((sym) => {
                const f = sym.file.replace(/\\/g, "/");
                if (sym.parent_class && implClassNames.has(sym.parent_class)) return true;
                if (!routeFileSet.has(f)) return false;
                if (sym.kind === "interface") return false;
                if (sym.parent_class && interfaceNamesByFile.get(f)?.has(sym.parent_class)) return false;
                return true;
              })
              .map((sym) => sym.id),
          );
          const hasRouteLogic =
            cgEdges.some((e) => routeSymIds.has(e.from_symbol)) ||
            [...routeSymIds].some((id) => (cgLogic[id]?.length ?? 0) > 0);
          const isProbeOrExampleRoute = (r: (typeof codeRoutes)[number]): boolean => {
            const p = String((r.details as Record<string, unknown> | undefined)?.path ?? "").toLowerCase();
            const f = r.file.replace(/\\/g, "/").toLowerCase();
            return (
              /(?:^|\/)(?:health|healthz|healthcheck|live|livez|liveness|ready|readyz|readiness|probes?|metrics|ping|status|version|about\/version|swagger-config)(?:\/|$)/.test(p) ||
              /(?:^|\/)(?:examples?|templates?)\//.test(f) ||
              /(?:^|\/)(?:metrics|probes?|health|readiness|liveness)\.(?:router|routes|controller)\.[a-z]+$/.test(f)
            );
          };
          const onlyProbesOrExamples = codeRoutes.every(isProbeOrExampleRoute);
          if (
            !onlyProbesOrExamples &&
            ((cgEdges.length === 0 && Object.keys(cgLogic).length === 0 && routeSymIds.size > 0) ||
              (routeSymIds.size > 0 && !hasRouteLogic))
          ) {
            entries.push({
              id: `gap:call_graph_empty_logic:repo:${repoKey}`,
              code: "call_graph_empty_logic",
              axis: "scanner",
              severity: "error",
              blocking: true,
              tier: "scanner_error",
              message: `Repository '${repoKey}' indexed ${cgSymbols.length} symbols for ${codeRoutes.length} route(s) but produced 0 call edges and 0 logic statements in route handlers`,
              subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
              remediation: { kind: "rescan", summary: `Fix AST call/logic extraction for '${repoKey}'`, autofixable: false },
            });
          }
        }
      }
    }

    // Tier 1: route_missing_contract_schema (scanned HTTP routes with 0 extracted request/response schemas)
    const allImplRoutes = surfaces.filter(
      (s) => s.kind === "route" && ["implementation", "conditional"].includes(apiObservationRole(s) ?? ""),
    );
    const mutatingRoutes = allImplRoutes.filter((r) => {
      const d = (r.details ?? {}) as Record<string, unknown>;
      if (d.no_schema_in_signature === true || d.graphql_endpoint === true) return false;
      const m = String(d.method ?? "").toUpperCase();
      return m === "POST" || m === "PUT" || m === "PATCH";
    });
    const hasAnyOpenApiRoute = surfaces.some(
      (s) => s.kind === "route" && s.denominator === "declarative_spec" && /^(?:openapi|swagger)/i.test(s.extractor),
    );
    if (mutatingRoutes.length > 0 && !hasAnyOpenApiRoute) {
      const routesWithSchemas = allImplRoutes.filter((r) => {
        const d = (r.details ?? {}) as Record<string, unknown>;
        const rb = d.request_body as { fields?: unknown[]; schema_name?: string } | undefined;
        const resps = Array.isArray(d.responses) ? (d.responses as Array<{ fields?: unknown[]; schema_name?: string }>) : [];
        return Boolean(rb) || resps.some((resp) => (Array.isArray(resp.fields) && resp.fields.length > 0) || Boolean(resp.schema_name));
      });
      if (routesWithSchemas.length === 0) {
        const extractors = [...new Set(mutatingRoutes.map((r) => r.extractor))];
        entries.push({
          id: `gap:route_missing_contract_schema:repo:${repoKey}`,
          code: "route_missing_contract_schema",
          axis: "scanner",
          severity: "error",
          blocking: true,
          tier: "scanner_error",
          message: `Repository '${repoKey}' scanned ${allImplRoutes.length} route(s) (${mutatingRoutes.length} POST/PUT/PATCH via ${extractors.join(", ")}) with 0 request/response schemas extracted`,
          subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
          remediation: {
            kind: "rescan",
            summary: `Rescan '${repoKey}' or fix DTO/contract schema extraction in the ${extractors.join(", ")} scanner`,
            autofixable: false,
          },
          meta: {
            total_routes: allImplRoutes.length,
            mutating_routes: mutatingRoutes.length,
            extractors: extractors.join(","),
          },
        });
      }
    }

    // Scanner quality flag: collapsed_api_surface (too many implementation routes sharing the exact same method+path
    // within one package — e.g. unexpanded [action] or missing method-level route suffixes).
    // Excludes declarative spec twins (swagger.json + swagger.yaml) and groups by (package_root, method, path)
    // so multi-package monorepos and standard CRUD verbs (GET/POST/PUT/DELETE on one resource) do not false-positive.
    const allImplRepoRoutes = surfaces.filter(
      (s) =>
        s.kind === "route" &&
        s.denominator === "source_heuristic" &&
        !(s.details as Record<string, unknown> | undefined)?.mount_target,
    );
    if (allImplRepoRoutes.length >= 8) {
      const byPkgMethodPath = new Map<string, { path: string; method: string; count: number }>();
      for (const r of allImplRepoRoutes) {
        const d = r.details as Record<string, unknown> | undefined;
        const rawPath = String(d?.path ?? r.surface_id).trim().replace(/\/+$/, "") || "/";
        const method = String(d?.method ?? "ANY").toUpperCase();
        const key = `${r.package_root}::${method}::${rawPath}`;
        const prev = byPkgMethodPath.get(key);
        if (prev) prev.count += 1;
        else byPkgMethodPath.set(key, { path: rawPath, method, count: 1 });
      }
      const hotspots = [...byPkgMethodPath.values()]
        .filter((h) => h.count >= 8)
        .sort((a, b) => b.count - a.count);
      if (hotspots.length > 0) {
        const summary = hotspots.slice(0, 3).map((h) => `'${h.method} ${h.path}' (${h.count})`).join(", ");
        entries.push({
          id: `gap:collapsed_api_surface:repo:${repoKey}`,
          code: "collapsed_api_surface",
          axis: "scanner",
          severity: "warning",
          blocking: false,
          tier: "advisory",
          message: `Repository '${repoKey}' has ${hotspots.length} route path(s) with >=8 endpoints collapsed onto one path (${summary}) — check for unexpanded route tokens (e.g. [action]) or missing method-level route suffixes`,
          subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
          remediation: {
            kind: "rescan",
            summary: `Inspect route extractor for '${repoKey}' to ensure method-level route paths and action tokens are resolved`,
            autofixable: false,
          },
          meta: { hotspots: hotspots.slice(0, 5).map(({ path, count }) => ({ path, count })) },
        });
      }
    }

    // Tier 1: empty_screen_blueprint (scanned screens with 0 wireframe blocks)
    const emptyScreens = (ev.screens?.screens ?? []).filter((s) => !Array.isArray(s.blocks) || s.blocks.length === 0);
    if (emptyScreens.length > 0) {
      const sample = emptyScreens.slice(0, 5).map((s) => s.route ?? s.file).join(", ");
      entries.push({
        id: `gap:empty_screen_blueprint:repo:${repoKey}`,
        code: "empty_screen_blueprint",
        axis: "scanner",
        severity: "error",
        blocking: true,
        tier: "scanner_error",
        message: `Repository '${repoKey}' scanned ${emptyScreens.length}/${ev.screens!.screens.length} screen(s) with 0 wireframe blocks (${sample}${emptyScreens.length > 5 ? ", …" : ""})`,
        subject: { repo_key: repoKey, entity_id: `repo:${repoKey}` },
        remediation: { kind: "rescan", summary: `Inspect screen extractor for '${repoKey}' (possible TSX/framework parse miss or >512KB file)`, autofixable: false },
      });
    }
  }

  return buildGapLedger(model.config.id, entries);
}
