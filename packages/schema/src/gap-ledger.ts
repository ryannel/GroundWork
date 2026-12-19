import type { Cite } from "./model-types.js";
import type { SurfaceKey } from "./surface-key.js";
import type { FacetName } from "./types.js";

// ── Provenance & Freshness ──────────────────────────────────────────────────

export type ProvenanceKind = "authored" | "scanned" | "observed" | "spec" | "vendor_doc";
export type FreshnessStatus = "fresh" | "moved" | "stale" | "unverified";

export interface ResolvedCite {
  readonly raw: Cite;
  readonly kind: "code" | "evidence" | "doc" | "catalog";
  readonly repo_key?: string;
  readonly code_file?: string;
  readonly lines?: readonly [number, number];
  readonly symbol?: string;
  readonly url_or_ref?: string;
  readonly retrieved_at?: string;
  readonly status: FreshnessStatus;
  readonly moved_to_lines?: readonly [number, number];
  readonly reason?: string;
}

export interface Provenance {
  readonly primary: ProvenanceKind;
  readonly corroborating: readonly ProvenanceKind[];
  readonly cites: readonly ResolvedCite[];
  readonly surface_keys: readonly SurfaceKey[];
  readonly source_file?: string;
  readonly repo_key?: string;
  readonly scanned_commit?: string;
  readonly extractor?: string;
}

export interface Freshness {
  readonly status: FreshnessStatus;
  readonly checked_at_commit?: string;
  readonly head_commit?: string;
  readonly moved_cites: number;
  readonly stale_cites: number;
  readonly unverified_cites: number;
  readonly reason?: string;
}

const FRESHNESS_RANK: Readonly<Record<FreshnessStatus, number>> = {
  fresh: 0,
  unverified: 1,
  moved: 2,
  stale: 3,
};

/** Worst-of freshness lattice: stale > moved > unverified > fresh */
export function combineFreshnessStatus(statuses: readonly FreshnessStatus[]): FreshnessStatus {
  if (statuses.length === 0) return "unverified";
  let worst: FreshnessStatus = "fresh";
  for (const s of statuses) {
    if (FRESHNESS_RANK[s] > FRESHNESS_RANK[worst]) worst = s;
  }
  return worst;
}

// ── Unified GapLedger ───────────────────────────────────────────────────────

export type GapSeverity = "error" | "warning" | "info";

export type GapAxis =
  | "integrity"
  | "coverage"
  | "depth"
  | "freshness"
  | "orientation"
  | "scanner";

export const QUALITY_LAYERS = {
  scanner_error: "Scan errors",
  warning: "Red flags and warnings",
  semantic: "Missing semantic data",
  maintenance: "Other model and workspace tasks",
} as const;
export type QualityLayer = keyof typeof QUALITY_LAYERS;
export type QualityCounts = Record<QualityLayer, { total: number; blocking: number }>;

export const GAP_CLASSES = {
  expected: "Depth Backlog",
  unexpected_scanner: "Scanner Improvements",
  unexpected_llm: "Needs AI Investigation",
  possible_pattern: "Anomalies to Review",
} as const;
export type GapClass = keyof typeof GAP_CLASSES;
export type GapClassCounts = Record<GapClass, { total: number; blocking: number }>;

export const EXPECTED_GAP_CODES: readonly string[] = [
  "unmodeled_module_dependency",
  "unmodeled_connection",
  "configured_api_client",
  "unmodeled_trigger",
  "unmodeled_store_table",
  "unmodeled_topic_message",
  "missing_handler",
  "scaffold_handler",
  "unreferenced_procedure",
  "unowned_resource",
  "observed_edge_unpromoted",
  "unclaimed_repo",
  "unclaimed_package_root",
  "unmapped_system",
  "unscanned_internal_edge",
  "contract_only_component",
  "deferred_surface",
  "repo_unscanned",
  "repo_stale",
  "repo_remote_ahead",
  "scanner_outdated",
  "cite_moved",
  "cite_changed",
  "doc_cite_stale",
  "redundant_surface",
];

export const UNEXPECTED_SCANNER_GAP_CODES: readonly string[] = [
  "route_missing_contract_schema",
  "scanner_gap",
  "partial_ast_coverage",
  "endpoint_cites_router_mount",
  "unresolved_router_mount",
  "unresolved_message_channel",
  "collapsed_api_surface",
  "unknown_table_fields",
  "spec_parse_error",
  "invalid_api_spec",
  "unparsed_config_urls",
  "missing_scan_artifact",
  "missing_scan_inventory",
  "incomplete_file_walk",
  "tree_sitter_load_failed",
  "skipped_large_source_file",
  "sparse_checkout_suspected",
  "route_without_call_graph",
  "call_graph_empty_logic",
  "empty_screen_blueprint",
  "zero_surface_repo",
  "zero_surface_package",
  "unknown_language",
  "unsupported_framework",
  "dynamic_outbound_urls",
  "only_dynamic_api_calls",
  "dynamic_graphql_query",
];

export const POSSIBLE_PATTERN_GAP_CODES: readonly string[] = [
  "orphan_table",
  "no_observed_callers",
  "one_way_topic",
  "isolated_component",
  "dead_end_service",
  "disconnected_erd",
  "orphan_topic",
  "unused_store",
  "unused_external",
  "screen_without_api_or_nav",
  "no_observed_outbound_api",
  "no_observed_inbound_api",
  "no_observed_api_connections",
  "empty_api_spec",
];

const EXPECTED_SET = new Set(EXPECTED_GAP_CODES);
const UNEXPECTED_SCANNER_SET = new Set(UNEXPECTED_SCANNER_GAP_CODES);
const POSSIBLE_PATTERN_SET = new Set(POSSIBLE_PATTERN_GAP_CODES);

/**
 * Classifies any gap code independent of scan depth into:
 * - A (`expected`): filled by deeper scanning / modeling
 * - B1 (`unexpected_scanner`): unexpected gap fixable by improving the deterministic scanner
 * - B2 (`unexpected_llm`): unexpected gap requiring LLM investigation & resolution
 * - C (`possible_pattern`): unlikely pattern/structure to investigate & close off individually
 */
export function classifyGapClass(code: string, axis?: string): GapClass {
  if (code === "empty_table_schema") {
    return axis === "scanner" ? "unexpected_scanner" : "unexpected_llm";
  }
  if (EXPECTED_SET.has(code)) return "expected";
  if (UNEXPECTED_SCANNER_SET.has(code)) return "unexpected_scanner";
  if (POSSIBLE_PATTERN_SET.has(code)) return "possible_pattern";
  return "unexpected_llm";
}

export type GapResolutionTier =
  | "scanner_error"
  | "agent_populate"
  | "red_flag_clearance"
  | "advisory";

export type AttestableRedFlagCode =
  | "no_observed_callers"
  | "isolated_component"
  | "disconnected_erd"
  | "orphan_table"
  | "dead_end_service"
  | "unused_store"
  | "unused_external"
  | "one_way_topic"
  | "orphan_topic"
  | "screen_without_api_or_nav"
  | "no_observed_outbound_api"
  | "no_observed_inbound_api"
  | "no_observed_api_connections"
  | "empty_api_spec"
  | "invalid_api_spec";

export const ATTESTABLE_RED_FLAG_CODES: ReadonlySet<AttestableRedFlagCode> = new Set<AttestableRedFlagCode>([
  "no_observed_callers",
  "isolated_component",
  "disconnected_erd",
  "orphan_table",
  "dead_end_service",
  "unused_store",
  "unused_external",
  "one_way_topic",
  "orphan_topic",
  "screen_without_api_or_nav",
  "no_observed_outbound_api",
  "no_observed_inbound_api",
  "no_observed_api_connections",
  "empty_api_spec",
  "invalid_api_spec",
]);

export type GapCode =
  | import("./types.js").ScanIssue["code"]
  | "unknown_table_fields"
  | "configured_api_client"
  | "unmodeled_module_dependency"
  | "no_observed_callers"
  | "unassessed_invariants"
  | "missing_component_purpose"
  | "no_observed_api_connections"
  | "missing_scan_inventory"
  | "missing_scan_artifact"
  | "endpoint_cites_router_mount"
  // integrity (impossible / broken)
  | "missing_required_file"
  | "unrecognized_model_file"
  | "invalid_schema"
  | "duplicate_id"
  | "duplicate_handler_trigger"
  | "duplicate_step_id"
  | "unresolved_ref"
  | "unreachable_step_effect"
  | "external_shadows_internal"
  | "unmapped_system_shadows_mapped"
  | "empty_table_schema"
  | "empty_database_store"
  | "empty_handler_logic"
  | "empty_interface"
  | "empty_dto_schema"
  | "route_missing_contract_schema"
  | "empty_topic_schema"
  | "empty_flow"
  | "empty_mapped_system"
  | "disconnected_erd"
  | "orphan_table"
  | "unused_store"
  | "unused_external"
  | "orphan_topic"
  | "one_way_topic"
  // coverage
  | "unclaimed_repo"
  | "unclaimed_package_root"
  | "unmodeled_trigger"
  | "unmodeled_store_table"
  | "unmodeled_topic_message"
  | "unmodeled_connection"
  | "deferred_surface"
  | "spec_code_discrepancy"
  | "redundant_surface"
  // depth
  | "unmapped_system"
  | "unscanned_internal_edge"
  | "unclassified_external"
  | "contract_only_component"
  | "missing_handler"
  | "scaffold_handler"
  | "unclassified_store"
  | "unresolved_call"
  | "observed_edge_unpromoted"
  | "unowned_resource"
  | "unreferenced_procedure"
  | "isolated_component"
  | "dead_end_service"
  | "screen_without_api_or_nav"
  // freshness
  | "repo_unscanned"
  | "repo_stale"
  | "repo_remote_ahead"
  | "scanner_outdated"
  | "repo_missing_path"
  | "cite_moved"
  | "cite_changed"
  | "cite_missing_file"
  | "cite_invalid"
  | "doc_cite_stale"
  // orientation
  | "missing_orientation"
  | "orientation_missing_path"
  | "orientation_non_relative_path"
  | "orientation_catchall_path"
  | "orientation_low_coverage"
  | "mechanical_component_does"
  // scanner
  | "unknown_language"
  | "unsupported_framework"
  | "dynamic_outbound_urls"
  | "sparse_checkout_suspected"
  | "zero_surface_package"
  | "zero_surface_repo"
  | "route_without_call_graph"
  | "call_graph_empty_logic"
  | "collapsed_api_surface"
  | "empty_screen_blueprint"
  | "tree_sitter_load_failed"
  | "skipped_large_source_file"
  | "spec_parse_error"
  | "scanner_gap";

export interface GapSubject {
  readonly system_id?: string;
  readonly component_id?: string;
  readonly team_id?: string;
  readonly repo_key?: string;
  readonly entity_id?: string;
  readonly surface_key?: SurfaceKey;
  readonly facet?: FacetName;
}

export interface GapLocation {
  readonly model_file?: string;
  readonly code_file?: string;
  readonly lines?: readonly [number, number];
}

export interface GapRemediation {
  readonly kind: "cli_command" | "author_yaml" | "triage_with_approval" | "rescan" | "manual_review";
  readonly summary: string;
  readonly command?: string;
  readonly target_file?: string;
  readonly autofixable: boolean;
}

export interface GapEntry {
  /** Deterministic stable ID, e.g. "gap:missing_handler:endpoint:orders-api/create-order" */
  readonly id: string;
  readonly code: GapCode;
  readonly axis: GapAxis;
  readonly severity: GapSeverity;
  readonly blocking: boolean;
  /** Categorizes whether this gap is a scanner bug, requires agent population, awaits red-flag clearance, or is advisory. */
  readonly tier?: GapResolutionTier;
  readonly message: string;
  readonly subject: GapSubject;
  readonly location?: GapLocation;
  readonly remediation: GapRemediation;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface GapBucketSummary {
  readonly total: number;
  readonly blocking: number;
  readonly by_severity: Readonly<Record<GapSeverity, number>>;
  readonly by_axis: Readonly<Record<GapAxis, number>>;
}

export interface GapLedger {
  readonly space_id: string;
  readonly entries: readonly (GapEntry & { readonly layer: QualityLayer })[];
  readonly summary: GapBucketSummary & {
    readonly autofixable: number;
    readonly by_code: Readonly<Record<string, number>>;
    readonly by_layer: QualityCounts;
    readonly by_class: GapClassCounts;
    readonly by_tier?: Readonly<Record<GapResolutionTier, number>>;
  };
  readonly by_system: Readonly<Record<string, GapBucketSummary>>;
  readonly by_component: Readonly<Record<string, GapBucketSummary>>;
}
