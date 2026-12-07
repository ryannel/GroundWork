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
  | "screen_without_api_or_nav";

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
    readonly by_tier?: Readonly<Record<GapResolutionTier, number>>;
  };
  readonly by_system: Readonly<Record<string, GapBucketSummary>>;
  readonly by_component: Readonly<Record<string, GapBucketSummary>>;
}
