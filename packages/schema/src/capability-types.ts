import type { ReviewNoteFile } from "./plan-types.js";

// ── Shared Capability / Initiative Enums ────────────────────────────────────

export type CapabilityPosture =
  | "exploring"
  | "shaping"
  | "building"
  | "rolling-out"
  | "landed";

export type CapabilityDisposition = "build" | "manual" | "buy" | "defer";

export type CapabilityChangeKind = "added" | "modified" | "unchanged" | "removed";

export type CapabilityDesignMode = "ui" | "interface" | "mixed";

export type ScreenMediumKind =
  | "ast-blueprint"
  | "image"
  | "figma"
  | "html-mockup"
  | "real-ui";

export type CapabilityRolloutPhase = "expand" | "migrate" | "contract" | "flag";

export type FieldSensitivity = "public" | "internal" | "pii" | "secret";

export type WalkthroughStepKind =
  | "ui"
  | "call"
  | "read"
  | "write"
  | "cache"
  | "publish"
  | "consume"
  | "return"
  | "manual";

export type CapabilityConsumerKind = "ui" | "developer-api" | "mixed" | "none";

export type ChangeMigrationKind =
  | "expand"
  | "backfill"
  | "dual-write"
  | "cutover"
  | "contract"
  | "none";

export type ProofTestCategory =
  | "happy-path"
  | "edge-case"
  | "failure-recovery"
  | "security-invariant"
  | "compatibility";

export interface FieldDiffSpec {
  readonly name: string;
  readonly type?: string;
  readonly diff: CapabilityChangeKind;
  readonly sensitivity?: FieldSensitivity;
  readonly note?: string;
}

// ── Initiative (initiatives/<slug>/initiative.yaml) ─────────────────────────

export interface InitiativeJourney {
  readonly id: string;
  readonly name: string;
  readonly actor: string;
  readonly goal?: string;
  readonly summary?: string;
  readonly touches: readonly string[];
}

export interface InitiativeSuccessMetric {
  readonly metric: string;
  readonly target: string;
  readonly how_measured?: string;
}

export interface InitiativeCapabilityRef {
  readonly capability: string;
  readonly role: string;
  readonly disposition?: CapabilityDisposition;
  readonly summary?: string;
}

export interface InitiativeFile {
  readonly schema_version: 2;
  readonly id: string;
  readonly title: string;
  readonly posture?: CapabilityPosture;
  readonly summary: string;
  readonly system_context?: string;
  readonly business_context?: string;
  readonly outcomes: readonly string[];
  readonly success_metrics?: readonly InitiativeSuccessMetric[];
  readonly journeys?: readonly InitiativeJourney[];
  readonly capabilities: readonly InitiativeCapabilityRef[];
  readonly decisions?: readonly CapabilityDecision[];
  readonly questions?: readonly CapabilityQuestion[];
}

// ── Capability Manifest (capabilities/<slug>/capability.yaml) ───────────────

export interface CapabilityApproach {
  readonly disposition: CapabilityDisposition;
  readonly rationale: string;
  readonly volume_context?: string;
  readonly revisit_when?: readonly string[];
}

export interface CapabilityInvariantObject {
  readonly id: string;
  readonly rule: string;
}

export type CapabilityInvariant = string | CapabilityInvariantObject;

export interface CapabilitySuccessMetric {
  readonly metric: string;
  readonly target: string;
}

export interface CapabilityAssumption {
  readonly id?: string;
  readonly statement: string;
  readonly impact_if_wrong?: string;
}

export interface CapabilityBrief {
  readonly problem: string;
  readonly system_context?: string;
  readonly context?: string;
  readonly value_and_volume?: string;
  readonly outcomes?: readonly string[];
  readonly success_metrics?: readonly CapabilitySuccessMetric[];
  readonly in_scope?: readonly string[];
  readonly non_goals?: readonly string[];
  readonly must_not_change?: readonly string[];
  readonly invariants?: readonly CapabilityInvariant[];
}

export interface CapabilityDecisionAlternative {
  readonly option: string;
  readonly why_not: string;
}

export interface CapabilityDecision {
  readonly id: string;
  readonly title: string;
  readonly status: "proposed" | "accepted" | "superseded";
  readonly reversibility?: "one-way" | "two-way";
  readonly choice?: string;
  readonly rationale?: string;
  readonly rejected?: readonly (string | CapabilityDecisionAlternative)[];
  readonly affects?: readonly string[];
  readonly applies_to?: readonly string[];
}

export interface CapabilityQuestion {
  readonly id: string;
  readonly text: string;
  readonly owner?: string;
  readonly status: "open" | "answered";
  readonly answer?: string;
  readonly blocks_changes?: readonly string[];
}

export interface CapabilityRisk {
  readonly id: string;
  readonly description: string;
  readonly severity?: "low" | "medium" | "high";
  readonly mitigation?: string;
}

export interface CapabilityAmendment {
  readonly rev: number;
  readonly at?: string;
  readonly summary: string;
  readonly commit?: string;
  readonly affects: readonly string[];
}

// ── Walkthroughs (walkthroughs.yaml or inline on capability.yaml) ───────────

export interface WalkthroughConsumerLens {
  readonly kind: "ui" | "interface" | "manual";
  readonly screen?: string;
  readonly state?: string;
  readonly highlight?: string;
  readonly region?: string;
  readonly box?: readonly [number, number, number, number];
  readonly medium?: ScreenMediumKind;
  readonly prototype?: string;
  readonly surface?: string;
  readonly example?: string;
  readonly actor?: string;
  readonly action?: string;
  readonly cites?: readonly string[];
}

export interface WalkthroughSystemLens {
  readonly from?: string;
  readonly to?: string;
  readonly edge?: string;
  readonly reads?: string;
  readonly writes?: string;
  readonly calls_downstream?: string;
  readonly busts_cache?: string;
  readonly rule?: string;
  readonly cites?: readonly string[];
}

export interface WalkthroughDataDelta {
  readonly concept?: string;
  readonly projection?: string;
  readonly cache?: string;
  readonly fixture?: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface WalkthroughActor {
  readonly id?: string;
  readonly name: string;
  readonly kind?: "user" | "developer" | "operator" | "system";
}

export interface WalkthroughStepBranch {
  readonly condition: string;
  readonly outcome?: string;
}

export interface WalkthroughScreenState {
  readonly screen: string;
  readonly state?: string;
  readonly highlight?: string;
  readonly user_sees?: string;
  readonly changes_summary?: string;
}

export interface WalkthroughApiDiff {
  readonly surface?: string;
  readonly method?: string;
  readonly path?: string;
  readonly summary?: string;
  readonly request_fields?: readonly FieldDiffSpec[];
  readonly response_fields?: readonly FieldDiffSpec[];
  readonly logic_summary?: string;
  readonly logic_steps?: readonly string[];
}

export interface WalkthroughStoreDiff {
  readonly store: string;
  readonly table?: string;
  readonly op?: string;
  readonly summary?: string;
  readonly columns?: readonly FieldDiffSpec[];
}

export interface WalkthroughStep {
  readonly step: number;
  readonly number_label?: string;
  readonly title?: string;
  readonly label?: string;
  readonly actor?: string;
  readonly action?: string;
  readonly from?: string;
  readonly to?: string;
  readonly kind?: WalkthroughStepKind;
  readonly diff?: CapabilityChangeKind;
  readonly branch?: WalkthroughStepBranch;
  readonly screen_state?: WalkthroughScreenState;
  readonly api_diff?: WalkthroughApiDiff;
  readonly store_diff?: WalkthroughStoreDiff;
  readonly consumer?: WalkthroughConsumerLens;
  readonly system?: WalkthroughSystemLens;
  readonly data_delta?: WalkthroughDataDelta;
  readonly rule?: string;
}

export interface WalkthroughDef {
  readonly id: string;
  readonly title: string;
  readonly updated_in_rev?: number;
  readonly summary: string;
  readonly actor?: WalkthroughActor;
  readonly verified_by?: readonly string[];
  readonly steps: readonly WalkthroughStep[];
}

export interface WalkthroughsFile {
  readonly schema_version: 2;
  readonly capability?: string;
  readonly walkthroughs: readonly WalkthroughDef[];
}

export type CapabilityRevisionStatus = "in_review" | "accepted" | "superseded" | "rejected";

export interface CapabilityRootRevisionMeta {
  readonly id: string;
  readonly seq: number;
  readonly accepted_at?: string;
  readonly tree_sha256?: string;
  readonly issue?: string;
  readonly pr?: string;
  readonly summary?: string;
}

export interface CapabilityRevisionFile {
  readonly schema_version: 2;
  readonly id: string;
  readonly capability: string;
  readonly status: CapabilityRevisionStatus;
  readonly seq?: number;
  readonly base_rev_id: string;
  readonly base_tree_sha256: string;
  readonly summary: string;
  readonly author: string;
  readonly created_at: string;
  readonly issue?: string;
  readonly propose_pr?: string;
  readonly decided_at?: string;
  readonly decided_by?: string;
  readonly decision_note?: string;
  readonly superseded_by?: string;
}

export interface CapabilityRevisionSummary {
  readonly id: string;
  readonly status: CapabilityRevisionStatus;
  readonly seq?: number;
  readonly base_rev_id: string;
  readonly base_tree_sha256: string;
  readonly is_stale: boolean;
  readonly summary: string;
  readonly author: string;
  readonly created_at: string;
  readonly issue?: string;
  readonly propose_pr?: string;
  readonly decided_at?: string;
  readonly decided_by?: string;
  readonly decision_note?: string;
  readonly superseded_by?: string;
  readonly changed_tabs?: readonly string[];
  readonly changed_count?: number;
}

export interface CapabilityFile {
  readonly schema_version: 2;
  readonly id: string;
  readonly initiative?: string;
  readonly builds_on?: readonly string[];
  readonly title: string;
  readonly posture: CapabilityPosture;
  readonly approach: CapabilityApproach;
  readonly brief: CapabilityBrief;
  readonly revision?: CapabilityRootRevisionMeta;
  readonly decisions?: readonly CapabilityDecision[];
  readonly questions?: readonly CapabilityQuestion[];
  readonly assumptions?: readonly CapabilityAssumption[];
  readonly risks?: readonly CapabilityRisk[];
  readonly amendments?: readonly CapabilityAmendment[];
  readonly walkthroughs?: readonly WalkthroughDef[];
}

// ── 1. Consumer Design (design/design.yaml) ─────────────────────────────────

export interface ScreenHotspot {
  readonly id: string;
  readonly label: string;
  readonly box: readonly [number, number, number, number];
  readonly region?: string;
}

export interface ScreenMediumSpec {
  readonly kind: ScreenMediumKind;
  readonly path?: string;
  readonly url?: string;
  readonly surface?: string;
  readonly block_target?: string;
  readonly note?: string;
  readonly hotspots?: readonly ScreenHotspot[];
}

export interface DesignScreenStateObject {
  readonly id: string;
  readonly label?: string;
}

export type DesignScreenState = string | DesignScreenStateObject;

export interface DesignScreenRegion {
  readonly id: string;
  readonly diff: CapabilityChangeKind;
  readonly selector?: string;
  readonly reads_projection?: string;
  readonly binds_to?: string;
  readonly calls?: string;
  readonly states?: readonly string[];
  readonly box?: readonly [number, number, number, number];
}

export interface CapabilityDesignScreenSpec {
  readonly screen: string;
  readonly title?: string;
  readonly change_kind: CapabilityChangeKind;
  readonly route?: string;
  readonly file?: string;
  readonly cites?: readonly string[];
  readonly medium: ScreenMediumSpec;
  readonly summary: string;
  readonly what_changed?: readonly string[];
  readonly feeds_from?: readonly string[];
  readonly triggers?: readonly string[];
  readonly states?: readonly DesignScreenState[];
  readonly regions?: readonly DesignScreenRegion[];
}

export interface DesignInterfaceExample {
  readonly name: string;
  readonly call: string;
  readonly returns: string;
}

export interface DesignInterfaceOperationError {
  readonly code: string | number;
  readonly meaning: string;
}

export interface DesignInterfaceOperation {
  readonly method?: string;
  readonly path?: string;
  readonly rpc?: string;
  readonly change_kind?: CapabilityChangeKind;
  readonly summary?: string;
  readonly idempotency_key?: string;
  readonly headers?: readonly string[];
  readonly request_fields?: readonly FieldDiffSpec[];
  readonly response_fields?: readonly FieldDiffSpec[];
  readonly request_example?: string;
  readonly response_example?: string;
  readonly response_headers?: Readonly<Record<string, string>>;
  readonly errors?: readonly DesignInterfaceOperationError[];
}

export interface DesignInterfaceSpec {
  readonly surface: string;
  readonly kind?: string;
  readonly protocol?: string;
  readonly owner?: string;
  readonly caller?: string;
  readonly summary?: string;
  readonly compatibility?: string;
  readonly topic?: string;
  readonly partition_key?: string;
  readonly cites?: readonly string[];
  readonly principles?: readonly string[];
  readonly examples?: readonly DesignInterfaceExample[];
  readonly operations?: readonly DesignInterfaceOperation[];
  readonly envelope_example?: string;
  readonly example_request?: string;
  readonly example_response?: string;
}

export interface DeveloperExperienceSpec {
  readonly persona?: string;
  readonly onboarding_summary?: string;
  readonly auth_and_ergonomics?: readonly string[];
  readonly pagination_and_idempotency?: readonly string[];
}

export interface CapabilityDesignFile {
  readonly schema_version: 2;
  readonly capability?: string;
  readonly applicable?: boolean;
  readonly reason?: string;
  readonly mode?: CapabilityDesignMode;
  readonly consumer_kind?: CapabilityConsumerKind;
  readonly journey_summary?: string;
  readonly developer_experience?: DeveloperExperienceSpec;
  readonly screens?: readonly CapabilityDesignScreenSpec[];
  readonly interfaces?: readonly DesignInterfaceSpec[];
}

// ── 2A. Data Spine (system/data.yaml) ───────────────────────────────────────

export interface ConceptAttribute {
  readonly name: string;
  readonly type: string;
  readonly sensitivity?: FieldSensitivity;
  readonly audience?: readonly string[];
  readonly note?: string;
}

export interface ConceptLifecycleTransition {
  readonly from: string;
  readonly to: string;
  readonly on: string;
}

export interface ConceptLifecycle {
  readonly initial?: string;
  readonly states?: readonly string[];
  readonly transitions?: readonly ConceptLifecycleTransition[];
}

export interface ConceptOwnerPrivateField {
  readonly field: string;
  readonly sensitivity: FieldSensitivity;
  readonly audience?: readonly string[];
  readonly note?: string;
}

export interface ConceptAudienceSplit {
  readonly shareable_when_published?: readonly string[];
  readonly owner_private_always?: readonly ConceptOwnerPrivateField[];
}

export interface DomainConceptSpec {
  readonly id: string;
  readonly name?: string;
  readonly change_kind?: CapabilityChangeKind;
  readonly owner?: string;
  readonly cites?: readonly string[];
  readonly summary?: string;
  readonly identity?: string;
  readonly cardinality?: string | readonly string[];
  readonly lifecycle?: ConceptLifecycle | string | readonly string[];
  readonly attributes?: readonly ConceptAttribute[];
  readonly added_attributes?: readonly ConceptAttribute[];
  readonly audience_split?: ConceptAudienceSplit;
  readonly notes?: string;
}

export interface DataAtRestTable {
  readonly table: string;
  readonly realises?: string;
  readonly mutability?: string;
  readonly keys_and_indexes?: readonly string[];
  readonly physical_notes?: string;
}

export interface DataSchemaChangeColumn {
  readonly name: string;
  readonly type: string;
  readonly nullable?: boolean;
  readonly default?: unknown;
}

export interface DataSchemaChangeIndex {
  readonly name: string;
  readonly columns: readonly string[];
  readonly where?: string;
  readonly purpose?: string;
}

export interface DataSchemaChange {
  readonly table: string;
  readonly op?: string;
  readonly realises?: string;
  readonly keys_and_indexes?: readonly string[];
  readonly columns?: readonly (string | DataSchemaChangeColumn)[];
  readonly add_columns?: readonly DataSchemaChangeColumn[];
  readonly add_indexes?: readonly DataSchemaChangeIndex[];
}

export interface DataAtRestSpec {
  readonly store: string;
  readonly change_kind?: CapabilityChangeKind;
  readonly summary?: string;
  readonly tech?: string;
  readonly owner?: string;
  readonly realises?: string;
  readonly mutability?: string;
  readonly retention?: string;
  readonly cites?: readonly string[];
  readonly notes?: string;
  readonly tables?: readonly DataAtRestTable[];
  readonly schema_changes?: readonly DataSchemaChange[];
  readonly expand_changes?: readonly string[];
  readonly indexes?: readonly (string | DataSchemaChangeIndex)[];
  readonly primary_key?: readonly string[];
  readonly migrations?: readonly string[];
  readonly rollout?: string | { readonly strategy?: string; readonly expand?: string };
}

export interface CacheAndEphemeralSpec {
  readonly id: string;
  readonly change_kind?: CapabilityChangeKind;
  readonly where: string;
  readonly holds: string;
  readonly source_of_truth: string;
  readonly ttl_and_invalidation: string;
  readonly cold_start_recovery?: string;
  readonly key_pattern?: string;
  readonly interaction?: string;
  readonly cites?: readonly string[];
}

export interface ProjectionSourceSpec {
  readonly from: string;
  readonly picks?: readonly string[];
  readonly omits?: readonly string[];
  readonly computed?: readonly string[];
  readonly filter?: string;
}

export interface InMotionField {
  readonly name: string;
  readonly type: string;
  readonly note?: string;
}

export interface InMotionProjectionSpec {
  readonly id: string;
  readonly change_kind?: CapabilityChangeKind;
  readonly summary?: string;
  readonly transport: string;
  readonly audience?: readonly string[];
  readonly compatibility?: string;
  readonly idempotency_key?: string;
  readonly ordering_key?: string;
  readonly partition_key?: string;
  readonly boundary_check?: string;
  readonly projects?: readonly ProjectionSourceSpec[];
  readonly fields?: readonly InMotionField[];
}

export interface CapabilityDataFile {
  readonly schema_version: 2;
  readonly capability?: string;
  readonly domain_concepts?: readonly DomainConceptSpec[];
  readonly at_rest?: readonly DataAtRestSpec[];
  readonly caches_and_ephemeral?: readonly CacheAndEphemeralSpec[];
  readonly in_motion?: readonly InMotionProjectionSpec[];
}

// ── 2B. Topology & Business Rules (system/topology.yaml) ────────────────────

export interface TopologyModifiedSurface {
  readonly surface: string;
  readonly summary: string;
}

export interface TopologyFileChange {
  readonly file: string;
  readonly summary: string;
}

export interface WorkSliceApiChange {
  readonly surface?: string;
  readonly method?: string;
  readonly path: string;
  readonly change_kind: CapabilityChangeKind;
  readonly summary?: string;
  readonly request_fields?: readonly FieldDiffSpec[];
  readonly response_fields?: readonly FieldDiffSpec[];
}

export interface WorkSliceDataChange {
  readonly store: string;
  readonly table: string;
  readonly change_kind: CapabilityChangeKind;
  readonly summary?: string;
  readonly columns?: readonly FieldDiffSpec[];
}

export interface WorkSliceEventChange {
  readonly topic: string;
  readonly event: string;
  readonly direction: "publishes" | "consumes";
  readonly change_kind: CapabilityChangeKind;
  readonly summary?: string;
  readonly fields?: readonly FieldDiffSpec[];
}

export interface ComponentWorkSlice {
  readonly number: string;
  readonly title: string;
  readonly summary: string;
  readonly api_changes?: readonly WorkSliceApiChange[];
  readonly data_changes?: readonly WorkSliceDataChange[];
  readonly event_changes?: readonly WorkSliceEventChange[];
  readonly logic_changes?: readonly string[];
}

export interface TopologyComponentSpec {
  readonly target: string;
  readonly title?: string;
  readonly role_summary?: string;
  readonly change_kind: CapabilityChangeKind;
  readonly kind?: string;
  readonly system?: string;
  readonly repo?: string;
  readonly tech?: string;
  readonly owner?: string;
  readonly cites?: readonly string[];
  readonly summary?: string;
  readonly adds_surfaces?: readonly string[];
  readonly modifies_surfaces?: readonly TopologyModifiedSurface[];
  readonly file_changes?: readonly TopologyFileChange[];
  readonly work_items?: readonly ComponentWorkSlice[];
}

export interface BusinessRuleSpec {
  readonly id: string;
  readonly where: string;
  readonly enforces?: readonly string[];
  readonly logic: string;
}

export interface CapabilityTopologyFile {
  readonly schema_version: 2;
  readonly capability?: string;
  readonly components: readonly TopologyComponentSpec[];
  readonly business_rules?: readonly BusinessRuleSpec[];
}

// ── 3. Delivery Plan (delivery/delivery.yaml) ───────────────────────────────

export interface CapabilityMilestone {
  readonly id: string;
  readonly name: string;
  readonly after?: readonly string[];
  readonly changes?: readonly string[];
}

export interface ChangeRolloutSpec {
  readonly phase: CapabilityRolloutPhase;
  readonly feature_flag?: string;
  readonly compatibility?: string;
  readonly rollback_plan?: string;
}

export interface ChangeMigrationSpec {
  readonly kind: ChangeMigrationKind;
  readonly summary: string;
}

export interface ProductionRolloutStep {
  readonly step: number;
  readonly title: string;
  readonly detail: string;
  readonly verification_signal?: string;
  readonly rollback?: string;
}

export interface CapabilityChangeSpec {
  readonly id: string;
  readonly title: string;
  readonly target: string;
  readonly repo?: string;
  readonly milestone?: string;
  readonly wave?: number;
  readonly team?: string;
  readonly plain_summary?: string;
  readonly implements_slices?: readonly string[];
  readonly unblocks?: readonly string[];
  readonly migration?: ChangeMigrationSpec;
  readonly backwards_compatibility?: string;
  readonly updated_in_rev?: number;
  readonly depends_on?: readonly string[];
  readonly needs?: readonly string[];
  readonly owns?: readonly string[];
  readonly rollout?: ChangeRolloutSpec;
  readonly service_tests?: readonly string[];
  readonly contract_tests?: readonly string[];
  readonly end_to_end_tests?: readonly string[];
}

export interface CapabilityDeliveryFile {
  readonly schema_version: 2;
  readonly capability?: string;
  readonly strategy_summary?: string;
  readonly milestones: readonly CapabilityMilestone[];
  readonly changes: readonly CapabilityChangeSpec[];
  readonly production_rollout?: readonly ProductionRolloutStep[];
}

// ── 4. Honeycomb Proof (proof/proof.yaml) ───────────────────────────────────

export interface ServiceTestSpec {
  readonly id: string;
  readonly title?: string;
  readonly change?: string;
  readonly component?: string;
  readonly category?: ProofTestCategory;
  readonly given?: string;
  readonly when?: string;
  readonly then?: string | readonly string[];
  readonly proves_outcomes?: readonly string[];
  readonly enforces?: readonly string[];
  readonly kind?: string;
  readonly command?: string;
  readonly statement: string;
}

export interface ContractTestSpec {
  readonly id: string;
  readonly title?: string;
  readonly from: string;
  readonly to: string;
  readonly surface: string;
  readonly change?: string;
  readonly category?: ProofTestCategory;
  readonly given?: string;
  readonly when?: string;
  readonly then?: string | readonly string[];
  readonly proves_outcomes?: readonly string[];
  readonly enforces?: readonly string[];
  readonly kind?: string;
  readonly command?: string;
  readonly statement: string;
}

export interface EndToEndTestBudget {
  readonly metric: string;
  readonly target: number;
  readonly unit: string;
}

export interface EndToEndTestSpec {
  readonly id: string;
  readonly title?: string;
  readonly walkthrough?: string;
  readonly walkthroughs?: readonly string[];
  readonly category?: ProofTestCategory;
  readonly given?: string;
  readonly when?: string;
  readonly then?: string | readonly string[];
  readonly proves_outcomes?: readonly string[];
  readonly enforces?: readonly string[];
  readonly kind: "check" | "inspect" | "ask";
  readonly env?: string;
  readonly command?: string;
  readonly reference?: string;
  readonly budgets?: readonly EndToEndTestBudget[];
  readonly statement: string;
}

export interface CapabilitySloSpec {
  readonly metric: string;
  readonly budget: string;
}

export interface CapabilityProofFile {
  readonly schema_version: 2;
  readonly capability?: string;
  readonly service_tests?: readonly ServiceTestSpec[];
  readonly contract_tests?: readonly ContractTestSpec[];
  readonly end_to_end_tests?: readonly EndToEndTestSpec[];
  readonly slos?: readonly CapabilitySloSpec[];
}

// ── Change Request (reviews/cr-*.yaml) ──────────────────────────────────────

export interface ChangeRequestFile extends ReviewNoteFile {
  readonly kind?: "note" | "change_request";
  readonly affects?: readonly string[];
  readonly proposed_amendment?: string;
}
