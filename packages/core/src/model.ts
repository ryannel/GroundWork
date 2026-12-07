import type {
  CallGraphEvidence,
  CapabilityDataFile,
  CapabilityDeliveryFile,
  CapabilityDesignFile,
  CapabilityFile,
  CapabilityProofFile,
  CapabilityRevisionFile,
  CapabilityTopologyFile,
  ChangeRequestFile,
  CiteAnchorsFile,
  ComponentFile,
  ContractsFile,
  DesignSystemComponent,
  DesignSystemDirection,
  DomainDef,
  ExternalFile,
  FlowFile,
  GlossaryEntry,
  HandlersFile,
  InitiativeFile,
  OrientationFile,
  PlanBaseLockFile,
  PlanChangesFile,
  PlanDesignFile,
  PlanExecutionFile,
  PlanManifestFile,
  PlanProgressFile,
  PlanProofFile,
  RepositoryPin,
  ReviewNoteFile,
  ScreenBlueprintEvidence,
  ScreensFile,
  SpaceConfig,
  StoreFile,
  StructureEvidence,
  SurfaceInventory,
  SystemFile,
  TopicFile,
  WalkthroughsFile,
} from "@groundwork/schema";

export interface SpaceProblem {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly file?: string;
  readonly entity_id?: string;
  readonly message: string;
}

export interface LoadedComponent {
  readonly id: string; // canonical: service:<slug> or app:<slug>
  readonly slug: string;
  readonly system_id: string;
  readonly dir: string;
  readonly component: ComponentFile;
  readonly contracts: ContractsFile;
  readonly screens: ScreensFile;
  readonly handlers: HandlersFile;
  readonly orientation?: OrientationFile;
}

export interface LoadedSystem {
  readonly id: string; // canonical: system:<slug>
  readonly slug: string;
  readonly dir: string;
  readonly system: SystemFile;
  /** Present for mapped: false stub systems */
  readonly stub_contracts?: ContractsFile;
  readonly components: readonly LoadedComponent[];
  readonly stores: readonly StoreFile[];
  readonly topics: readonly TopicFile[];
}

export interface LoadedExternal {
  readonly id: string; // canonical: external:<slug>
  readonly slug: string;
  readonly external: ExternalFile;
  readonly contracts: ContractsFile;
}

export interface LoadedPlan {
  readonly id: string; // canonical: plan:<slug>
  readonly slug: string;
  readonly dir: string;
  readonly manifest: PlanManifestFile;
  readonly changes: PlanChangesFile;
  readonly additions_systems: readonly LoadedSystem[];
  readonly additions_flows: readonly FlowFile[];
  readonly additions_externals: readonly LoadedExternal[];
  readonly additions_domains: readonly DomainDef[];
  readonly additions_glossary: readonly GlossaryEntry[];
  readonly base_lock?: PlanBaseLockFile;
  readonly design?: PlanDesignFile;
  readonly execution: PlanExecutionFile;
  readonly progress?: PlanProgressFile;
  readonly proof: PlanProofFile;
  readonly reviews: readonly ReviewNoteFile[];
}

export interface RepoEvidence {
  readonly repo_key: string;
  readonly repository: RepositoryPin;
  readonly inventory?: SurfaceInventory;
  readonly anchors?: CiteAnchorsFile;
  readonly structure?: StructureEvidence;
  readonly call_graph?: CallGraphEvidence;
  readonly screens?: ScreenBlueprintEvidence;
}

export interface LoadedDesignSystem {
  readonly dir: string;
  readonly tokens?: Readonly<Record<string, unknown>>;
  readonly direction?: DesignSystemDirection;
  readonly components?: readonly DesignSystemComponent[];
}

export interface LoadedInitiative {
  readonly id: string; // canonical: initiative:<slug>
  readonly slug: string;
  readonly dir: string;
  readonly manifest: InitiativeFile;
}

export interface LoadedCapabilitySnapshot {
  readonly id: string; // canonical: capability:<slug>
  readonly slug: string;
  readonly dir: string;
  readonly manifest: CapabilityFile;
  readonly walkthroughs?: WalkthroughsFile;
  readonly design?: CapabilityDesignFile;
  readonly data?: CapabilityDataFile;
  readonly topology?: CapabilityTopologyFile;
  readonly delivery?: CapabilityDeliveryFile;
  readonly proof?: CapabilityProofFile;
}

export interface LoadedCapabilityRevision {
  readonly meta: CapabilityRevisionFile;
  readonly snapshot: LoadedCapabilitySnapshot;
  readonly dir: string;
  readonly tree_sha256: string;
  readonly is_stale: boolean;
}

export interface LoadedCapability extends LoadedCapabilitySnapshot {
  readonly reviews: readonly ChangeRequestFile[];
  readonly tree_sha256: string;
  readonly revisions: readonly LoadedCapabilityRevision[];
}

export interface SpaceModel {
  readonly root_dir: string;
  readonly config: SpaceConfig;
  readonly domains: readonly DomainDef[];
  readonly glossary: readonly GlossaryEntry[];
  readonly design_system?: LoadedDesignSystem;
  readonly systems: readonly LoadedSystem[];
  readonly externals: readonly LoadedExternal[];
  readonly unassigned_stores: readonly StoreFile[];
  readonly unassigned_topics: readonly TopicFile[];
  readonly flows: readonly FlowFile[];
  readonly evidence: Readonly<Record<string, RepoEvidence>>;
  readonly plans: readonly LoadedPlan[];
  readonly initiatives: readonly LoadedInitiative[];
  readonly capabilities: readonly LoadedCapability[];
  readonly problems: readonly SpaceProblem[];
}
