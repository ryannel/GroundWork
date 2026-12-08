/** The display data needed to lay out the map. This contract does not carry evidence or model documents. */
export interface MapComponent {
  readonly id: string;
  readonly component: {
    readonly name: string;
    readonly kind: "app" | "module" | "service";
    readonly does?: string;
    readonly tech?: string;
    readonly group?: string;
  };
  readonly api_count: number;
  readonly handler_count: number;
  readonly job_count: number;
  readonly subscription_count: number;
  readonly zone_count: number;
  readonly export_count: number;
  readonly dependency_count: number;
}

export interface MapStore {
  readonly id: string;
  readonly name: string;
  readonly form: string;
  readonly tech?: string;
  readonly owner?: string;
  readonly notes?: string;
  readonly table_count: number;
}

export interface MapTopic {
  readonly id: string;
  readonly name: string;
  readonly form: string;
  readonly tech?: string;
  readonly owner?: string;
  readonly message_count: number;
}

export interface MapSystem {
  readonly id: string;
  readonly system: {
    readonly name: string;
    readonly purpose: string;
    readonly domain?: string;
    readonly mapped: boolean;
  };
  readonly component_count: number;
  readonly store_count: number;
  readonly topic_count: number;
  readonly components: readonly MapComponent[];
  readonly stores: readonly MapStore[];
  readonly topics: readonly MapTopic[];
}

export interface MapExternal {
  readonly id: string;
  readonly external: {
    readonly name: string;
    readonly summary: string;
    readonly boundary?: import("./model-types.js").ExternalBoundary;
    readonly vendor?: string;
    readonly role?: import("./model-types.js").ExternalRole;
    readonly access?: import("./model-types.js").ExternalAccessStatus;
    readonly access_note?: string;
  };
}

export interface MapDomain {
  readonly id: string;
  readonly name: string;
  readonly parent?: string;
  readonly purpose?: string;
  readonly org_scope?: "in_org" | "other_org";
}

export interface MapEdge {
  readonly from: string;
  readonly from_system: string;
  readonly to: string;
  readonly to_system?: string;
  readonly kind: string;
  readonly label?: string;
  readonly count?: number;
}

export interface MapGraph {
  readonly domains?: readonly MapDomain[];
  readonly systems: readonly MapSystem[];
  readonly externals: readonly MapExternal[];
  readonly unassigned_stores: readonly MapStore[];
  readonly unassigned_topics: readonly MapTopic[];
  readonly edges: readonly MapEdge[];
}

export interface MapView {
  readonly status: "ready" | "indexing" | "error";
  readonly message?: string;
  readonly revision: number | null;
  /** Version of the requested graph, unchanged when a new index contains the same topology. */
  readonly graph_version: string;
  readonly graph: MapGraph;
  readonly selected_system?: string;
}
