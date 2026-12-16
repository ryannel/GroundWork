import type { ReactNode } from "react";
import type { MapDomain, MapEdge, MapExternal } from "@groundwork/schema";
import type { SpacePayload } from "../../types";
import type {
  CanvasStore,
  CanvasSystem,
  CanvasTopic,
  DockedInfraItem,
} from "../../utils/mapGrouping";
import type { ConnectionMode, EdgeKindCount, EdgeLayer } from "../../utils/mapEdges";
import type { LabelObstacle } from "../../utils/mapEdgeLabels";
import type { MapFocusScope } from "../../utils/mapFocus";

export type NodeKind =
  | "domain"
  | "system"
  | "unit"
  | "service"
  | "app"
  | "module"
  | "store"
  | "topic"
  | "external"
  | "unassigned";

export interface HierarchyCrumb {
  readonly id: string;
  readonly title: string;
  readonly tier: "domain" | "sub-domain" | "system";
}

export interface GraphNodeMeta {
  readonly id: string;
  readonly kind: NodeKind;
  readonly title: string;
  readonly subtitle: string;
  readonly mapped?: boolean;
  readonly externalBoundary?: "third_party" | "internal_unmapped" | "unclassified";
  readonly badge?: string;
  readonly countText?: string;
  readonly expandable?: boolean;
  readonly expanded?: boolean;
  readonly focusable?: boolean;
  readonly isUnit?: boolean;
  readonly isDomain?: boolean;
  readonly isOtherOrg?: boolean;
  readonly domainDepth?: number;
  readonly parentId?: string;
  readonly parentTitle?: string;
  readonly lineage?: readonly HierarchyCrumb[];
  readonly docked?: readonly DockedInfraItem[];
  readonly diffKind?: "added" | "modified" | "removed";
}

export interface PositionedNode {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly meta: GraphNodeMeta;
  readonly isContainer?: boolean;
}

export interface PositionedLabel extends LabelObstacle {
  readonly text: string;
}

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface PositionedEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly label?: string;
  readonly count?: number;
  readonly pairKey: string;
  readonly isBundle: boolean;
  readonly bidirectional: boolean;
  readonly kinds: readonly string[];
  readonly kindCounts?: readonly EdgeKindCount[];
  readonly subEdgeCount: number;
  readonly canExpand: boolean;
  readonly canCollapse: boolean;
  readonly points: readonly Point2D[];
}

export interface EdgeVisualStyle {
  readonly stroke: string;
  readonly hoverStroke: string;
  readonly dash?: readonly number[];
}

export interface PreparedEdge {
  readonly edge: PositionedEdge;
  readonly edgeSelId: string;
  readonly style: EdgeVisualStyle;
  readonly dotColors?: readonly string[];
  readonly countLabel?: PositionedLabel;
  readonly inspectLabel?: PositionedLabel;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface ContentBounds {
  readonly minX: number;
  readonly minY: number;
  readonly width: number;
  readonly height: number;
}

export interface ElkNodeInput {
  id: string;
  width?: number;
  height?: number;
  layoutOptions?: Record<string, string>;
  children?: ElkNodeInput[];
}

export interface ElkEdgeInput {
  id: string;
  sources: [string];
  targets: [string];
  kind: string;
  label?: string;
  count?: number;
  pairKey: string;
  isBundle: boolean;
  bidirectional: boolean;
  kinds: readonly string[];
  kindCounts?: readonly EdgeKindCount[];
  subEdgeCount: number;
  canExpand: boolean;
  canCollapse: boolean;
}

export interface VisibleGraphModel {
  readonly metaById: ReadonlyMap<string, GraphNodeMeta>;
  readonly compToVisible: ReadonlyMap<string, string>;
  readonly dockedOwnerById: ReadonlyMap<string, string>;
  readonly elkChildren: ElkNodeInput[];
  readonly elkEdges: ElkEdgeInput[];
  readonly hiddenSupportCount: number;
  readonly useDomainContainers: boolean;
  readonly layerCounts: Readonly<Record<EdgeLayer, number>>;
  readonly bundledPairCount: number;
  readonly selectivelyExpandedPairCount: number;
}

export interface MapLayoutResult {
  readonly nodes: readonly PositionedNode[];
  readonly edges: readonly PositionedEdge[];
  readonly bounds: ContentBounds;
  readonly fromCache: boolean;
}

export interface CameraState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface CameraFocusTarget {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly onlyIfOffscreen?: boolean;
  readonly anchor?: {
    readonly oldX: number;
    readonly oldY: number;
    readonly newX: number;
    readonly newY: number;
    readonly ensureVisible?: boolean;
  };
  readonly animate?: boolean;
  readonly startedAt?: number;
  readonly durationMs?: number;
  readonly seq: number;
}

export type ActionButtonKind = "focus" | "exit-focus" | "expand" | "collapse";

export type HitTarget =
  | { readonly kind: "action-btn"; readonly nodeId: string; readonly action: ActionButtonKind; readonly tooltip: string }
  | { readonly kind: "dock-pill"; readonly nodeId: string; readonly itemId: string; readonly tooltip: string }
  | { readonly kind: "container-header"; readonly nodeId: string; readonly tooltip: string }
  | { readonly kind: "node"; readonly nodeId: string; readonly tooltip: string }
  | { readonly kind: "edge"; readonly edgeSelId: string; readonly edge: PositionedEdge; readonly tooltip: string }
  | { readonly kind: "background" };

export interface MapThemeTokens {
  readonly isDark: boolean;
  readonly bg: string;
  readonly surface: string;
  readonly surfaceMuted: string;
  readonly text: string;
  readonly textMuted: string;
  readonly textFaint: string;
  readonly border: string;
  readonly borderStrong: string;
  readonly accent: string;
  readonly accentSoft: string;
  readonly canvasBg: string;
  readonly canvasDot: string;
  readonly canvasContainer: string;
  readonly canvasDomainBg: string;
  readonly canvasSubdomainBg: string;
  readonly canvasOtherOrgBg: string;
  readonly canvasOtherOrgSubdomainBg: string;
  readonly canvasSystemBg: string;
  readonly canvasSystemHeaderBg: string;
  readonly canvasUnitBg: string;
  readonly cardElevatedBg: string;
  readonly cardExternalBg: string;
  readonly cardOtherOrgBg: string;
  readonly cardInternalEdgeBg: string;
  readonly cardUnclassifiedBg: string;
  readonly cardStubBg: string;
  readonly cardStoreBg: string;
  readonly cardTopicBg: string;
  readonly violet: string;
  readonly violetBorder: string;
  readonly violetSoft: string;
  readonly plum: string;
  readonly plumBorder: string;
  readonly plumSoft: string;
  readonly amber: string;
  readonly amberBorder: string;
  readonly amberSoft: string;
  readonly rose: string;
  readonly roseBorder: string;
  readonly roseSoft: string;
  readonly sky: string;
  readonly skyBorder: string;
  readonly skySoft: string;
  readonly orange: string;
  readonly orangeBorder: string;
  readonly orangeSoft: string;
  readonly slate: string;
  readonly slateBorder: string;
  readonly slateSoft: string;
  readonly teal: string;
  readonly tealBorder: string;
  readonly tealSoft: string;
  readonly emerald: string;
  readonly emeraldSoft: string;
  readonly fontSans: string;
  readonly fontMono: string;
}

export interface SystemMapCanvasProps {
  domains?: readonly MapDomain[];
  systems: readonly CanvasSystem[];
  externals: readonly MapExternal[];
  unassignedStores: readonly CanvasStore[];
  unassignedTopics: readonly CanvasTopic[];
  edges: readonly MapEdge[];
  evidence?: SpacePayload["evidence"];
  componentCodeInfo?: SpacePayload["component_code_info"];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClearSelection?: () => void;
  focusedSystemId?: string | null;
  onFocusSystem?: (systemId: string | null) => void;
  onOpenFullView?: (id: string) => void;
  expandedSystems: ReadonlySet<string>;
  onToggleExpand: (systemId: string) => void;
  onExpandAll?: (systemIds?: readonly string[]) => void;
  onCollapseAll?: () => void;
  expandedEdgePairs?: ReadonlySet<string>;
  onToggleExpandEdgePair?: (pairKey: string) => void;
  onSetExpandedEdgePairs?: (pairs: ReadonlySet<string>) => void;
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">;
  toolbarExtra?: ReactNode;
  fullscreenSide?: ReactNode;
}

export interface ExclusiveExternalsInfo {
  readonly ownerDomainByExternal: ReadonlyMap<string, string>;
  readonly ownerSystemByExternal: ReadonlyMap<string, string>;
}

export interface OrderedDomainOption {
  readonly id: string;
  readonly label: string;
  readonly depth: number;
}

export interface FocusTrail {
  readonly parents: readonly { readonly id: string; readonly label: string }[];
  readonly current: string;
}

export interface MapHudProps {
  domains?: readonly MapDomain[];
  systems: readonly CanvasSystem[];
  externals: readonly MapExternal[];
  edges: readonly MapEdge[];
  selectedId: string | null;
  effectiveSelectedId: string | null;
  focusedSystemId: string | null;
  focusScope: MapFocusScope | null;
  focusTrail: FocusTrail | null;
  orderedDomainOptions: readonly OrderedDomainOption[];
  focusedSubDomainIds: readonly string[];
  expandedDomains: ReadonlySet<string>;
  expandedSystems: ReadonlySet<string>;
  expandedUnits: ReadonlySet<string>;
  inScopeUnitIds: readonly string[];
  allDomainIds: readonly string[];
  routedEdges: readonly PositionedEdge[];
  visibleModel: VisibleGraphModel;
  hideLibraries: boolean;
  compactInfra: boolean;
  hideSupportModules: boolean;
  isolateEgo: boolean;
  directDepsOnly: boolean;
  connectionMode: ConnectionMode;
  showBusinessExternals: boolean;
  showInfraExternals: boolean;
  showInternalEdges: boolean;
  hiddenEdgeLayers: ReadonlySet<EdgeLayer>;
  hasLibraries: boolean;
  hasDependsEdges: boolean;
  hasUnresolvedEdges: boolean;
  hasCollapsibleDomains: boolean;
  isLayoutLoading: boolean;
  toolbarExtra?: ReactNode;
  getDomainParent: (domId: string) => string | undefined;
  getDomainLabel: (domId: string) => string;
  onSelect: (id: string) => void;
  onClearSelection?: () => void;
  onFocusSystem: (id: string | null) => void;
  onExpandDomains: (next: ReadonlySet<string>) => void;
  onExpandUnits: (next: ReadonlySet<string>) => void;
  onRequestExpandAllUnits: (pending: boolean) => void;
  onExpandAllSystems?: (ids?: readonly string[]) => void;
  onCollapseAllSystems?: () => void;
  onToggleExpandEdgePair: (pairKey: string) => void;
  onClearExpandedEdgePairs: () => void;
  onSetHideLibraries: (v: boolean) => void;
  onSetCompactInfra: (v: boolean) => void;
  onSetHideSupportModules: (v: boolean) => void;
  onSetIsolateEgo: (v: boolean | ((prev: boolean) => boolean)) => void;
  onSetDirectDepsOnly: (v: boolean) => void;
  onSetConnectionMode: (mode: ConnectionMode) => void;
  onSetShowBusinessExternals: (v: boolean) => void;
  onSetShowInfraExternals: (v: boolean) => void;
  onSetShowInternalEdges: (v: boolean) => void;
  onToggleEdgeLayer: (layer: EdgeLayer) => void;
  onResetView: () => void;
  onRequestAutoFit: () => void;
}
