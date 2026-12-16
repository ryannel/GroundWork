export type {
  BusinessRuleSpec,
  CacheAndEphemeralSpec,
  CapabilityAmendment,
  CapabilityApproach,
  CapabilityAssumption,
  CapabilityBrief,
  CapabilityChangeKind,
  CapabilityChangeSpec,
  CapabilityConsumerKind,
  CapabilityDataFile,
  CapabilityDecision,
  CapabilityDecisionAlternative,
  CapabilityDeliveryFile,
  CapabilityDesignFile,
  CapabilityDesignMode,
  CapabilityDesignScreenSpec,
  CapabilityDisposition,
  CapabilityFile,
  CapabilityInvariant,
  CapabilityInvariantObject,
  CapabilityMilestone,
  CapabilityPosture,
  CapabilityProofFile,
  CapabilityQuestion,
  CapabilityRevisionFile,
  CapabilityRevisionStatus,
  CapabilityRevisionSummary,
  CapabilityRisk,
  CapabilityRolloutPhase,
  CapabilityRootRevisionMeta,
  CapabilitySloSpec,
  CapabilitySuccessMetric,
  CapabilityTopologyFile,
  ChangeMigrationKind,
  ChangeMigrationSpec,
  ChangeRequestFile,
  ChangeRolloutSpec,
  ComponentWorkSlice,
  ConceptAttribute,
  ConceptAudienceSplit,
  ConceptLifecycle,
  ConceptLifecycleTransition,
  ConceptOwnerPrivateField,
  ContractTestSpec,
  DataAtRestSpec,
  DataAtRestTable,
  DataSchemaChange,
  DataSchemaChangeColumn,
  DataSchemaChangeIndex,
  DesignInterfaceExample,
  DesignInterfaceOperation,
  DesignInterfaceOperationError,
  DesignInterfaceSpec,
  DesignScreenRegion,
  DesignScreenState,
  DesignScreenStateObject,
  DeveloperExperienceSpec,
  DomainConceptSpec,
  EndToEndTestBudget,
  EndToEndTestSpec,
  FieldDiffSpec,
  FieldSensitivity,
  InitiativeCapabilityRef,
  InitiativeFile,
  InitiativeJourney,
  InitiativeSuccessMetric,
  InMotionField,
  InMotionProjectionSpec,
  ProductionRolloutStep,
  ProjectionSourceSpec,
  ProofTestCategory,
  ScreenHotspot,
  ScreenMediumKind,
  ScreenMediumSpec,
  ServiceTestSpec,
  TopologyComponentSpec,
  TopologyFileChange,
  TopologyModifiedSurface,
  WalkthroughActor,
  WalkthroughApiDiff,
  WalkthroughConsumerLens,
  WalkthroughDataDelta,
  WalkthroughDef,
  WalkthroughScreenState,
  WalkthroughsFile,
  WalkthroughStep,
  WalkthroughStepBranch,
  WalkthroughStepKind,
  WalkthroughStoreDiff,
  WalkthroughSystemLens,
  WorkSliceApiChange,
  WorkSliceDataChange,
  WorkSliceEventChange,
} from "@groundwork/schema";

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly systems_count: number;
  readonly components_count: number;
  readonly plans_count: number;
  readonly initiatives_count?: number;
  readonly capabilities_count?: number;
  readonly repos_count: number;
}

export interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly root_dir: string;
  readonly source: "cloned" | "pointer" | "example" | "env";
  readonly mode: "single-space" | "multi-project";
  readonly projects: readonly string[];
  readonly description?: string;
  readonly systems_count?: number;
  readonly components_count?: number;
  readonly plans_count?: number;
  readonly initiatives_count?: number;
  readonly capabilities_count?: number;
  readonly repos_count?: number;
  readonly project_summaries?: readonly ProjectSummary[];
}

export interface DerivedEdge {
  readonly from: string;
  readonly from_system: string;
  readonly to: string;
  readonly to_system?: string;
  readonly kind: string;
  readonly via: string;
  readonly label?: string;
  readonly source_handler?: string;
  readonly source_step?: string;
}

export interface ModelGap {
  readonly kind: string;
  readonly entity_id: string;
  readonly detail: string;
}

export interface HandlerStep {
  readonly id: string;
  readonly say?: string;
  readonly does?: string;
  readonly read?: string;
  readonly from?: string;
  readonly write?: string;
  readonly to?: string;
  readonly call?: string;
  readonly unresolved_call?: { readonly target_hint: string; readonly gap_id: string };
  readonly publish?: string;
  readonly run?: string;
  readonly wait?: string;
  readonly return?: string | number;
  readonly if?: string;
  readonly then?: readonly HandlerStep[];
  readonly else?: readonly HandlerStep[];
  readonly each?: string;
  readonly steps?: readonly HandlerStep[];
  readonly try?: readonly HandlerStep[];
  readonly catch?: readonly HandlerStep[];
  readonly finally?: readonly HandlerStep[];
  readonly parallel?: readonly { readonly lane?: string; readonly steps: readonly HandlerStep[] }[];
  readonly retry?: { readonly until?: string; readonly description?: string; readonly times?: number; readonly exhausted?: readonly HandlerStep[] };
  readonly cites?: readonly unknown[];
}

export interface HandlerDef {
  readonly id: string;
  readonly on?: string;
  readonly summary: string;
  readonly cite_base?: string;
  readonly cites?: readonly unknown[];
  readonly source_file?: string;
  readonly steps: readonly HandlerStep[];
  readonly failures?: readonly { readonly id: string; readonly when: string; readonly return?: string | number }[];
}

export interface EndpointDef {
  readonly id: string;
  readonly method?: string;
  readonly path?: string;
  readonly summary?: string;
  readonly auth?: string;
  readonly request?: string;
  readonly response?: string;
  readonly cites?: readonly unknown[];
}

export interface InterfaceDef {
  readonly id: string;
  readonly kind: string;
  readonly known_from: string;
  readonly base_path?: string;
  readonly auth?: string;
  readonly entries: readonly EndpointDef[];
}

export interface SchemaDef {
  readonly id: string;
  readonly kind: string;
  readonly table?: string;
  readonly fields: readonly { readonly id: string; readonly name: string; readonly type: unknown; readonly required?: boolean }[];
}

export interface LoadedComponent {
  readonly id: string;
  readonly slug: string;
  readonly system_id: string;
  readonly component: {
    readonly id: string;
    readonly name: string;
    readonly kind: "service" | "app" | "module";
    readonly form?: string;
    readonly tech?: string;
    readonly home?: string;
    readonly depth?: string;
    readonly does?: string;
    readonly group?: string;
    readonly cites?: readonly unknown[];
    readonly depends_on?: readonly string[];
    readonly public_modules?: readonly { readonly name: string; readonly summary?: string; readonly cites?: readonly unknown[] }[];
    readonly invariants?: readonly string[];
    readonly triage?: readonly { readonly surface: string; readonly disposition: string; readonly reason: string }[];
  };
  readonly contracts: {
    readonly interfaces?: readonly InterfaceDef[];
    readonly subscriptions?: readonly { readonly id: string; readonly message: string; readonly group?: string }[];
    readonly jobs?: readonly { readonly id: string; readonly every?: string; readonly cron?: string; readonly trigger?: string }[];
    readonly schemas?: readonly SchemaDef[];
  };
  readonly screens: {
    readonly screens: readonly {
      readonly id: string;
      readonly name?: string;
      readonly kind: string;
      readonly route?: string;
      readonly regions?: readonly { readonly id: string; readonly name: string }[];
    }[];
  };
  readonly handlers: {
    readonly procedures?: readonly HandlerDef[];
    readonly handlers: readonly HandlerDef[];
  };
  readonly orientation?: OrientationFilePayload;
}

export type OrientationZoneRole = "core" | "contract" | "feature" | "adapter" | "infra" | "diagnostic";

export interface OrientationZonePayload {
  readonly id: string;
  readonly name: string;
  readonly role: OrientationZoneRole;
  readonly summary: string;
  readonly paths: readonly string[];
}

export interface OrientationStartHerePayload {
  readonly path: string;
  readonly symbol?: string;
  readonly why: string;
}

export interface OrientationTrapPayload {
  readonly title: string;
  readonly detail: string;
  readonly cite: unknown;
}

export interface OrientationTaskPayload {
  readonly label: string;
  readonly path?: string;
  readonly command?: string;
  readonly note?: string;
}

export interface OrientationFilePayload {
  readonly lifecycle?: string;
  readonly zones?: readonly OrientationZonePayload[];
  readonly start_here?: readonly OrientationStartHerePayload[];
  readonly traps?: readonly OrientationTrapPayload[];
  readonly tasks?: readonly OrientationTaskPayload[];
}

export interface StructureModulePayload {
  readonly path: string;
  readonly name: string;
  readonly kind: "dir" | "file";
  readonly visibility: "public" | "hidden" | "internal" | "test" | "asset";
  readonly file_count: number;
  readonly source_files: number;
  readonly loc: number;
  readonly asset_counts?: Readonly<Record<string, number>>;
  readonly doc_summary?: string;
}

export interface StructureEntrypointPayload {
  readonly path: string;
  readonly name: string;
  readonly kind: "binary" | "library" | "script" | "container" | "harness";
  readonly command?: string;
  readonly summary?: string;
}

export interface PackageStructurePayload {
  readonly package_root: string;
  readonly name: string;
  readonly language: string;
  readonly repo_name?: string;
  readonly web_url?: string;
  readonly git_ref?: string;
  readonly repo_subpath?: string;
  readonly doc_summary?: string;
  readonly total_files: number;
  readonly source_files: number;
  readonly total_loc: number;
  readonly tier: "compact" | "standard" | "deep";
  readonly entrypoints: readonly StructureEntrypointPayload[];
  readonly modules: readonly StructureModulePayload[];
  readonly flags?: readonly string[];
  readonly tech_stack: readonly { readonly category: string; readonly items: readonly string[] }[];
}

export interface ModuleSurfaceCountsPayload {
  readonly routes: number;
  readonly tables: number;
  readonly topics: number;
  readonly other: number;
}

export interface CallGraphSummaryPayload {
  readonly symbols_count: number;
  readonly edges_count: number;
  readonly di_edges_count: number;
  readonly wrappers_count: number;
  readonly logic_symbols_count: number;
}

export interface CallGraphSymbolPayload {
  readonly id: string;
  readonly name: string;
  readonly kind: "function" | "method" | "arrow" | "class" | "interface";
  readonly file: string;
  readonly package_root: string;
  readonly lines: readonly [number, number];
  readonly parent_class?: string;
  readonly implements?: readonly string[];
  readonly di_fields?: Readonly<Record<string, string>>;
  readonly exported?: boolean;
}

export interface CallGraphEdgePayload {
  readonly from_symbol: string;
  readonly to_name: string;
  readonly to_symbol?: string;
  readonly resolved_via?: "direct" | "import" | "di_interface" | "member";
  readonly file: string;
  readonly line: number;
  readonly arg_literals?: readonly (string | null)[];
}

export interface CallGraphLogicNodePayload {
  readonly kind: "if" | "try" | "each" | "parallel" | "transaction" | "http_call" | "publish" | "db_read" | "db_write" | "call" | "throw" | "return";
  readonly line: number;
  readonly end_line?: number;
  readonly condition?: string;
  readonly target?: string;
  readonly surface_id?: string;
  readonly then?: readonly CallGraphLogicNodePayload[];
  readonly else?: readonly CallGraphLogicNodePayload[];
  readonly finally?: readonly CallGraphLogicNodePayload[];
  readonly lanes?: readonly (readonly CallGraphLogicNodePayload[])[];
}

export interface CallGraphWrapperPayload {
  readonly symbol_id: string;
  readonly name: string;
  readonly file: string;
  readonly url_param_index: number;
  readonly method_hint?: string;
}

export interface CallGraphCatalogItem {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly file: string;
  readonly lines: readonly [number, number];
  readonly exported: boolean;
  readonly out_degree: number;
  readonly in_degree: number;
  readonly has_logic: boolean;
  readonly is_wrapper: boolean;
}

export interface CallGraphApiResponse {
  readonly available: boolean;
  readonly repo_key?: string;
  readonly commit?: string;
  readonly reason?: string;
  readonly stats?: CallGraphSummaryPayload;
  readonly wrappers?: readonly CallGraphWrapperPayload[];
  readonly di_bindings?: readonly {
    readonly interface_name: string;
    readonly class_name: string;
    readonly file: string;
    readonly edges_count: number;
  }[];
  readonly symbol_catalog?: readonly CallGraphCatalogItem[];
  readonly subgraph?: {
    readonly root_symbol_id: string;
    readonly nodes: readonly CallGraphSymbolPayload[];
    readonly edges: readonly CallGraphEdgePayload[];
    readonly depth_by_symbol: Readonly<Record<string, number>>;
    readonly callers_of_root: readonly CallGraphSymbolPayload[];
    readonly logic_by_symbol: Readonly<Record<string, readonly CallGraphLogicNodePayload[]>>;
    readonly reachable_http_keys: readonly string[];
    readonly reachable_publish_channels: readonly string[];
    readonly has_dynamic_http_call: boolean;
    readonly truncated: boolean;
  };
}

export interface ScreensSummaryPayload {
  readonly screens_count: number;
  readonly nav_links_count: number;
  readonly overlays_count: number;
  readonly api_calls_count: number;
}

export type ScreenBlockKindPayload =
  | "header"
  | "tabs"
  | "nav"
  | "section"
  | "table"
  | "form"
  | "list"
  | "cards"
  | "drawer"
  | "modal"
  | "action_bar"
  | "cta"
  | "component";

export interface ScreenBlueprintBlockPayload {
  readonly kind: ScreenBlockKindPayload;
  readonly label: string;
  readonly component: string;
  readonly line: number;
  readonly source_file?: string;
  readonly handler_prop?: string;
  readonly conditional?: string;
  readonly overlay?: boolean;
}

export interface ScreenNavLinkPayload {
  readonly target_route: string;
  readonly target_surface_id?: string;
  readonly via: "link" | "router_push" | "router_replace" | "redirect";
  readonly label?: string;
  readonly file: string;
  readonly line: number;
}

export interface ScreenApiCallPayload {
  readonly method?: string;
  readonly path: string;
  readonly target?: string;
  readonly via: "direct" | "hook" | "call_graph";
  readonly file: string;
  readonly line?: number;
}

export interface ScreenBlueprintPayload {
  readonly surface_id: string;
  readonly route: string;
  readonly file: string;
  readonly package_root: string;
  readonly framework: "nextjs-app" | "nextjs-pages" | "react-router" | "other";
  readonly rendering: "client" | "server" | "unknown";
  readonly layout_group?: string;
  readonly layout_files?: readonly string[];
  readonly title: string;
  readonly breadcrumbs?: readonly string[];
  readonly tabs?: readonly { readonly label: string; readonly value?: string }[];
  readonly blocks: readonly ScreenBlueprintBlockPayload[];
  readonly nav_links: readonly ScreenNavLinkPayload[];
  readonly api_calls: readonly ScreenApiCallPayload[];
  readonly child_components: readonly {
    readonly name: string;
    readonly file?: string;
    readonly dynamic?: boolean;
    readonly overlay?: boolean;
  }[];
}

export interface ScreensApiResponse {
  readonly available: boolean;
  readonly repo_key?: string;
  readonly commit?: string;
  readonly reason?: string;
  readonly screens: readonly ScreenBlueprintPayload[];
}

export interface ComponentCodeInfoPayload {
  readonly home_repo?: string;
  readonly home_path?: string;
  readonly web_url?: string;
  readonly git_ref?: string;
  readonly repo_subpath?: string;
  readonly package_root?: {
    readonly path: string;
    readonly name: string;
    readonly language: string;
    readonly manifest: string;
    readonly repo_name?: string;
    readonly submodule_path?: string;
    readonly capabilities: Readonly<Record<string, string>>;
    readonly key_dependencies: readonly string[];
  };
  readonly submodule?: {
    readonly path: string;
    readonly name: string;
    readonly remote?: string;
    readonly commit: string;
    readonly branch: string;
    readonly dirty: boolean;
  };
  readonly package_structure?: PackageStructurePayload;
  readonly workspace_harnesses: readonly StructureEntrypointPayload[];
  readonly surface_counts_by_module: Readonly<Record<string, ModuleSurfaceCountsPayload>>;
  readonly matched_surfaces: readonly ScannedSurface[];
  readonly call_graph_summary?: CallGraphSummaryPayload;
  readonly screens_summary?: ScreensSummaryPayload;
}

export interface StoreFile {
  readonly id: string;
  readonly name: string;
  readonly form: string;
  readonly tech?: string;
  readonly owner: string;
  readonly notes?: string;
  readonly records?: readonly SchemaDef[];
}

export interface TopicFile {
  readonly id: string;
  readonly name: string;
  readonly form: string;
  readonly tech?: string;
  readonly owner: string;
  readonly messages?: readonly { readonly id: string; readonly semantics: string; readonly summary?: string }[];
}

export interface LoadedSystem {
  readonly id: string;
  readonly slug: string;
  readonly system: {
    readonly id: string;
    readonly name: string;
    readonly purpose: string;
    readonly domain?: string;
    readonly team?: string;
    readonly mapped: boolean;
    readonly homes?: Readonly<Record<string, { readonly repo: string; readonly path?: string }>>;
  };
  readonly stub_contracts?: { readonly interfaces?: readonly InterfaceDef[] };
  readonly components: readonly LoadedComponent[];
  readonly stores: readonly StoreFile[];
  readonly topics: readonly TopicFile[];
}

export interface LoadedExternal {
  readonly id: string;
  readonly slug: string;
  readonly external: { readonly id: string; readonly name: string; readonly summary: string; readonly doc_root?: string };
  readonly contracts: { readonly interfaces?: readonly InterfaceDef[] };
}

export interface FlowFile {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly actor?: string;
  readonly steps: readonly { readonly id: string; readonly label: string; readonly ref: string; readonly note?: string }[];
}

export interface DiffEntry {
  readonly entity_id: string;
  readonly change_id: string;
  readonly kind: "added" | "modified" | "removed";
  readonly detail?: string;
}

export interface CompiledTokenPayload {
  readonly path: string;
  readonly cssVar: string;
  readonly type: string;
  readonly light: string;
  readonly dark?: string;
  readonly description?: string;
}

export interface LoadedPlanPayload {
  readonly id: string;
  readonly slug: string;
  readonly manifest: {
    readonly id: string;
    readonly title: string;
    readonly status: string;
    readonly date?: string;
    readonly problem: {
      readonly summary: string;
      readonly why?: string;
      readonly outcomes?: readonly string[];
      readonly non_goals?: readonly string[];
      readonly must_not_change?: readonly string[];
    };
    readonly pillars: {
      readonly design: { readonly applicable: boolean; readonly reason?: string; readonly file?: string };
    };
    readonly signoffs?: Readonly<Record<string, { readonly by: string; readonly at: string }>>;
    readonly questions?: readonly {
      readonly id: string;
      readonly text: string;
      readonly status: string;
      readonly answer?: string;
      readonly blocks?: readonly string[];
      readonly blocks_milestone?: readonly string[];
    }[];
    readonly decisions?: readonly {
      readonly id: string;
      readonly title: string;
      readonly status: string;
      readonly reversibility?: string;
      readonly choice?: string;
      readonly rationale?: string;
      readonly rejected?: readonly { readonly option: string; readonly why_not: string }[];
      readonly affects?: readonly string[];
    }[];
    readonly assumptions?: readonly {
      readonly id: string;
      readonly statement: string;
      readonly if_wrong?: string;
      readonly owner?: string;
    }[];
  };
  readonly changes: {
    readonly relies_on?: readonly string[];
    readonly changes: readonly {
      readonly id: string;
      readonly title: string;
      readonly adds?: readonly string[];
      readonly requires?: readonly { readonly id: string; readonly text: string }[];
      readonly ops?: readonly unknown[];
    }[];
  };
  readonly design?: {
    readonly design_system: string;
    readonly tokens_patch?: string;
    readonly locked_direction?: string;
    readonly explorations?: readonly {
      readonly id: string;
      readonly label: string;
      readonly preview: string;
      readonly tokens_candidate?: string;
      readonly rationale?: string;
    }[];
    readonly flows?: readonly {
      readonly id: string;
      readonly name: string;
      readonly entry: string;
      readonly transitions: readonly { readonly from: string; readonly on: string; readonly to: string }[];
    }[];
    readonly screens?: readonly {
      readonly screen: string;
      readonly prototype: string;
      readonly baseline?: string;
      readonly baseline_source?: string;
      readonly fidelity: string;
      readonly viewports?: readonly string[];
      readonly states: readonly { readonly id: string; readonly label: string }[];
      readonly a11y?: { readonly live_regions?: readonly string[]; readonly keyboard_order?: readonly string[] };
      readonly bindings?: readonly { readonly selector: string; readonly region?: string; readonly reads?: readonly string[]; readonly calls?: string }[];
    }[];
    readonly artifacts?: readonly {
      readonly id: string;
      readonly kind: string;
      readonly path: string;
      readonly label?: string;
      readonly captures_requirements?: readonly string[];
    }[];
  };
  readonly compiled_tokens?: readonly CompiledTokenPayload[];
  readonly execution: {
    readonly milestones: readonly { readonly id: string; readonly name: string; readonly due?: string; readonly after?: readonly string[] }[];
    readonly work_items: readonly {
      readonly id: string;
      readonly title: string;
      readonly summary?: string;
      readonly milestone: string;
      readonly team?: string;
      readonly target: { readonly repo?: string; readonly new_repo?: string; readonly external?: string };
      readonly external_ref?: string;
      readonly owns?: readonly string[];
      readonly needs?: readonly string[];
      readonly rollout_phase?: string;
      readonly implements?: readonly string[];
      readonly verified_by?: readonly string[];
      readonly depends_on?: readonly string[];
      readonly blocked_by?: readonly string[];
    }[];
  };
  readonly progress?: { readonly events: readonly { readonly work_item: string; readonly status: string; readonly at: string; readonly by: string; readonly note?: string }[] };
  readonly proof: {
    readonly tests: readonly {
      readonly id: string;
      readonly level: string;
      readonly kind?: string;
      readonly name: string;
      readonly env: string;
      readonly proves: readonly string[];
      readonly command?: string;
      readonly budgets?: readonly { readonly metric: string; readonly target: number | string; readonly unit?: string; readonly percentile?: string }[];
      readonly given?: string;
      readonly when?: string;
      readonly then?: string | readonly string[];
    }[];
  };
  readonly reviews: readonly {
    readonly id: string;
    readonly target_id: string;
    readonly author: string;
    readonly created_at: string;
    readonly status: string;
    readonly body: string;
  }[];
  readonly diff: readonly DiffEntry[];
  readonly after_systems: readonly LoadedSystem[];
  readonly after_edges: readonly DerivedEdge[];
  readonly drift: { readonly status: string; readonly items: readonly { readonly target_id: string; readonly status: string; readonly detail: string }[] };
  readonly gate_ready: { readonly passed: boolean; readonly violations: readonly { readonly gate: string; readonly severity: string; readonly message: string }[] };
  readonly reconciliation: { readonly changes: readonly { readonly change_id: string; readonly status: string; readonly details: readonly string[] }[] };
}

export interface ScannedSurface {
  readonly surface_id: string;
  readonly kind: string;
  readonly facet: string;
  readonly package_root: string;
  readonly repo_name?: string;
  readonly denominator: string;
  readonly extractor: string;
  readonly file: string;
  readonly lines?: readonly [number, number];
  readonly symbol?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface RepoEvidencePayload {
  readonly repo_key: string;
  readonly repository: {
    readonly repo_name: string;
    readonly remote?: string;
    readonly commit: string;
    readonly branch: string;
    readonly dirty: boolean;
    readonly scanned_at: string;
    readonly submodules?: readonly {
      readonly path: string;
      readonly name: string;
      readonly remote?: string;
      readonly commit: string;
      readonly branch: string;
      readonly dirty: boolean;
    }[];
    readonly package_roots: readonly {
      readonly path: string;
      readonly name: string;
      readonly language: string;
      readonly manifest: string;
      readonly repo_name?: string;
      readonly submodule_path?: string;
      readonly capabilities: Readonly<Record<string, string>>;
      readonly key_dependencies: readonly string[];
    }[];
  };
  readonly inventory?: {
    readonly summary: {
      readonly total_surfaces: number;
      readonly by_kind: Readonly<Record<string, number>>;
      readonly by_package: Readonly<Record<string, number>>;
    };
    readonly surfaces: readonly ScannedSurface[];
    readonly cross_checks: readonly {
      readonly facet: string;
      readonly spec_count: number;
      readonly code_count: number;
      readonly matched: number;
      readonly spec_only: readonly { readonly normalized_key: string }[];
      readonly code_only: readonly { readonly normalized_key: string }[];
    }[];
  };
}

export interface CapabilityFindingPayload {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly entity_id?: string;
  readonly message: string;
}

export interface ProjectionBoundaryIssuePayload {
  readonly concept: string;
  readonly field: string;
  readonly kind: "leaked_in_picks" | "not_explicitly_omitted";
  readonly message: string;
}

export interface ProjectionBoundaryCheckResult {
  readonly projection_id: string;
  readonly status: "pass" | "fail";
  readonly audience: readonly string[];
  readonly verified_omissions: readonly string[];
  readonly issues: readonly ProjectionBoundaryIssuePayload[];
}

export interface ChangeBlockerPayload {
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

export interface ChangeReadinessItem {
  readonly change_id: string;
  readonly title: string;
  readonly target: string;
  readonly repo?: string;
  readonly milestone?: string;
  readonly status: "ready" | "blocked" | "draft";
  readonly blockers: readonly ChangeBlockerPayload[];
}

export interface AmendmentSummaryPayload {
  readonly latest_rev: number;
  readonly count: number;
  readonly latest_at?: string;
  readonly latest_summary?: string;
  readonly affects_index: Readonly<Record<string, readonly number[]>>;
}

export interface CapabilityValidationPayload {
  readonly capability_id: string;
  readonly slug: string;
  readonly disposition: import("@groundwork/schema").CapabilityDisposition;
  readonly posture: import("@groundwork/schema").CapabilityPosture;
  readonly passed: boolean;
  readonly errors: readonly CapabilityFindingPayload[];
  readonly warnings: readonly CapabilityFindingPayload[];
  readonly projections: readonly ProjectionBoundaryCheckResult[];
  readonly change_readiness: readonly ChangeReadinessItem[];
  readonly amendment_summary: AmendmentSummaryPayload;
}

export interface InitiativeRollupPayload {
  readonly total_capabilities: number;
  readonly by_disposition: Readonly<Record<string, number>>;
  readonly by_posture: Readonly<Record<string, number>>;
  readonly ready_changes: number;
  readonly blocked_changes: number;
  readonly draft_changes: number;
}

export interface InitiativeValidationPayload {
  readonly initiative_id: string;
  readonly slug: string;
  readonly passed: boolean;
  readonly errors: readonly CapabilityFindingPayload[];
  readonly warnings: readonly CapabilityFindingPayload[];
  readonly rollup: InitiativeRollupPayload;
}

export interface InReviewRevisionPreview {
  readonly id: string;
  readonly summary: string;
  readonly author: string;
  readonly is_stale: boolean;
  readonly issue?: string;
}

export interface InitiativeCapabilitySummary {
  readonly capability_id: string;
  readonly slug?: string;
  readonly title?: string;
  readonly role: string;
  readonly summary?: string;
  readonly disposition?: import("@groundwork/schema").CapabilityDisposition;
  readonly posture?: import("@groundwork/schema").CapabilityPosture;
  readonly passed: boolean;
  readonly ready_changes: number;
  readonly blocked_changes: number;
  readonly draft_changes: number;
  readonly in_review_count?: number;
  readonly in_review_revisions?: readonly InReviewRevisionPreview[];
}

export interface LoadedInitiativePayload {
  readonly id: string;
  readonly slug: string;
  readonly manifest: import("@groundwork/schema").InitiativeFile;
  readonly validation: InitiativeValidationPayload;
  readonly capability_summaries: readonly InitiativeCapabilitySummary[];
}

export interface ComponentCoverageItem {
  readonly entity_id: string;
  readonly change_kind: import("@groundwork/schema").CapabilityChangeKind;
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

export interface ParentInitiativeRef {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
}

export interface LoadedCapabilityPayload {
  readonly id: string;
  readonly slug: string;
  readonly manifest: import("@groundwork/schema").CapabilityFile;
  readonly revision?: import("@groundwork/schema").CapabilityRootRevisionMeta;
  readonly revisions?: readonly import("@groundwork/schema").CapabilityRevisionSummary[];
  readonly parent_initiative?: ParentInitiativeRef;
  readonly inherited_decisions: readonly import("@groundwork/schema").CapabilityDecision[];
  readonly walkthroughs?: import("@groundwork/schema").WalkthroughsFile;
  readonly design?: import("@groundwork/schema").CapabilityDesignFile;
  readonly data?: import("@groundwork/schema").CapabilityDataFile;
  readonly topology?: import("@groundwork/schema").CapabilityTopologyFile;
  readonly delivery?: import("@groundwork/schema").CapabilityDeliveryFile;
  readonly proof?: import("@groundwork/schema").CapabilityProofFile;
  readonly reviews: readonly import("@groundwork/schema").ChangeRequestFile[];
  readonly validation: CapabilityValidationPayload;
  readonly readiness: readonly ChangeReadinessItem[];
  readonly projection_checks: readonly ProjectionBoundaryCheckResult[];
  readonly amendment_summary: AmendmentSummaryPayload;
  readonly coverage: CapabilityCoveragePayload;
  readonly after_systems: readonly LoadedSystem[];
  readonly after_edges: readonly DerivedEdge[];
  readonly diff: readonly DiffEntry[];
  readonly compiled_tokens?: readonly CompiledTokenPayload[];
}

export interface SpaceGitHubMeta {
  readonly repo?: string;
  readonly issues_url?: string;
  readonly ui_url?: string;
}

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
  readonly disposition_changed?: {
    readonly from: import("@groundwork/schema").CapabilityDisposition;
    readonly to: import("@groundwork/schema").CapabilityDisposition;
  };
  readonly posture_changed?: {
    readonly from: import("@groundwork/schema").CapabilityPosture;
    readonly to: import("@groundwork/schema").CapabilityPosture;
  };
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

export interface CapabilityRevisionPayload {
  readonly revision: import("@groundwork/schema").CapabilityRevisionSummary;
  readonly capability: LoadedCapabilityPayload;
  readonly against_rev_id: string;
  readonly against_label: string;
  readonly diff: CapabilitySemanticDiff;
}

export interface SpacePayload {
  readonly workspace: WorkspaceSummary;
  readonly project_id: string | null;
  readonly github?: SpaceGitHubMeta;
  readonly config: {
    readonly id: string;
    readonly name: string;
    readonly description?: string;
    readonly repos?: Readonly<Record<string, { readonly path?: string; readonly remote?: string; readonly default_branch?: string }>>;
    readonly teams?: readonly { readonly id: string; readonly name: string; readonly channel?: string }[];
    readonly actors?: readonly { readonly id: string; readonly name: string; readonly summary: string }[];
    readonly organisations?: readonly { readonly id: string; readonly name: string; readonly categories?: readonly string[] }[];
  };
  readonly domains: readonly { readonly id: string; readonly name: string; readonly parent?: string; readonly purpose: string }[];
  readonly glossary?: readonly { readonly term: string; readonly definition: string; readonly refers_to?: string }[];
  readonly design_system?: {
    readonly direction?: {
      readonly name?: string;
      readonly summary?: string;
      readonly principles?: readonly string[];
      readonly density?: string;
      readonly typography_rules?: readonly string[];
      readonly anti_patterns?: readonly string[];
      readonly external_refs?: { readonly figma_url?: string; readonly code_connect_map?: string; readonly registry_url?: string };
    };
    readonly components?: readonly {
      readonly id: string;
      readonly name: string;
      readonly variants?: readonly string[];
      readonly required_states?: readonly string[];
      readonly code_ref?: string;
    }[];
    readonly tokens?: readonly CompiledTokenPayload[];
  };
  readonly systems: readonly LoadedSystem[];
  readonly externals: readonly LoadedExternal[];
  readonly unassigned_stores: readonly StoreFile[];
  readonly unassigned_topics: readonly TopicFile[];
  readonly flows: readonly FlowFile[];
  readonly edges: readonly DerivedEdge[];
  readonly quality?: {
    readonly counts: import("@groundwork/schema").QualityCounts;
    readonly by_class?: import("@groundwork/schema").GapClassCounts;
    readonly findings?: readonly { id: string; code?: string; axis?: string; layer: import("@groundwork/schema").QualityLayer; blocking: boolean; message: string; action: string }[];
  };
  readonly gaps: readonly ModelGap[];
  readonly roles: Readonly<Record<string, readonly string[]>>;
  readonly evidence?: Readonly<Record<string, RepoEvidencePayload>>;
  readonly component_code_info?: Readonly<Record<string, ComponentCodeInfoPayload>>;
  /** Optional pre-resolved display names for neighbor entities in sliced entity-detail responses. */
  readonly entity_names?: Readonly<Record<string, string>>;
  /** Canonical owning entity target when `/api/entity-detail` was queried with a child entity ID. */
  readonly resolved_target?: {
    readonly entity_id: string;
    readonly tab?: string;
    readonly endpoint?: string;
    readonly handler?: string;
    readonly table?: string;
  };
  readonly completeness: {
    readonly unclaimed_repos: readonly string[];
    readonly unclaimed_package_roots: readonly string[];
    readonly components: readonly {
      readonly component_id: string;
      readonly system_id: string;
      readonly depth: string;
      readonly accounted_pct: number;
      readonly has_deferred: boolean;
      readonly unpromoted_observed_edges: number;
      readonly orientation?: {
        readonly tier: "compact" | "standard" | "deep";
        readonly orientation_required: boolean;
        readonly has_orientation: boolean;
        readonly zone_count: number;
        readonly significant_modules: number;
        readonly covered_modules: number;
        readonly uncovered_modules: readonly string[];
        readonly coverage_pct: number;
        readonly broken_paths: readonly string[];
      };
    }[];
    readonly summary: {
      readonly total_components: number;
      readonly full_depth: number;
      readonly contract_only_depth: number;
      readonly stub_systems: number;
      readonly total_unaccounted_surfaces: number;
    };
  };
  readonly plans: readonly LoadedPlanPayload[];
  readonly initiatives?: readonly LoadedInitiativePayload[];
  readonly capabilities?: readonly LoadedCapabilityPayload[];
}
