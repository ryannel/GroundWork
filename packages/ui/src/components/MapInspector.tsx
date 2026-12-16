import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Database,
  ExternalLink,
  Focus,
  GitBranch,
  GitFork,
  Globe,
  Layers,
  Maximize2,
  MessageSquare,
  Minimize2,
  Package,
  Radio,
  Search,
  Server,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Table2,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MapComponent, MapEdge, MapGraph, MapStore, MapSystem, MapTopic } from "@groundwork/schema";
import {
  fetchMapEntity,
  type MapEntityDetail,
  type MapEntityEndpointSummary,
} from "../api";
import type { EntityNavOptions } from "../router";
import { computeSystemGrouping, systemChildCount } from "../utils/mapGrouping";
import { cleanPathParamConstraints, methodColor } from "./shared/ApiReferenceView";

export interface MapInspectorProps {
  workspace: string;
  project?: string;
  selection: string;
  graph: MapGraph;
  revision: number | null;
  canGoBack: boolean;
  isFocusedSystem?: boolean;
  isExpandedSystem?: boolean;
  onGoBack: () => void;
  onClose: () => void;
  onSelect: (id: string) => void;
  onOpen: (id: string, opts?: EntityNavOptions) => void;
  onToggleFocusSystem?: (id: string) => void;
  onToggleExpandSystem?: (id: string) => void;
  isExpandedEdgePair?: boolean;
  onToggleExpandEdgePair?: (from: string, to: string) => void;
}

type TabId = "overview" | "surfaces" | "connections" | "findings";

function owningSystem(graph: MapGraph, id: string): MapSystem | undefined {
  return graph.systems.find(
    (s) =>
      s.components.some((c) => c.id === id) ||
      s.stores.some((st) => st.id === id) ||
      s.topics.some((t) => t.id === id),
  );
}

function edgeKindTone(kind: string): string {
  switch (kind) {
    case "call":
      return "indigo";
    case "read":
      return "sky";
    case "write":
      return "teal";
    case "publish":
    case "subscribe":
    case "consume":
      return "violet";
    case "observed":
    case "unresolved_call":
      return "amber";
    case "depends_on":
    case "depends":
    case "groups":
      return "";
    default:
      return "";
  }
}

function edgeSummaryBadge(edge: MapEdge): string {
  return edge.count && edge.count > 1 ? `${edge.kind} ×${edge.count}` : edge.kind;
}

function meaningfulEdgeNote(edge: MapEdge): string | null {
  const label = edge.label?.trim();
  if (!label) return null;
  const normLabel = label.toLowerCase().replace(/[_-]+/g, " ");
  const normKind = edge.kind.toLowerCase().replace(/[_-]+/g, " ");
  if (normLabel === normKind || normLabel === `${normKind}s`) return null;
  return label;
}

function kindMeta(
  selection: string,
  component?: MapComponent,
  store?: MapStore,
  topic?: MapTopic,
  external?: MapGraph["externals"][number],
  directSys?: MapGraph["systems"][number],
  isOtherOrg?: boolean,
): { label: string; tone: string; icon: typeof Server } {
  if (selection.startsWith("domain:")) {
    return isOtherOrg
      ? { label: "Other Org Domain", tone: "sky", icon: Layers }
      : { label: "Domain", tone: "indigo", icon: Layers };
  }
  if (selection.startsWith("edge:")) return { label: "Connection", tone: "indigo", icon: ArrowRight };
  if (selection.startsWith("unit:")) return { label: "Service Group", tone: "indigo", icon: Package };
  if (directSys || selection.startsWith("system:")) {
    if (isOtherOrg) return { label: "Other Org System", tone: "sky", icon: Layers };
    if (directSys && !directSys.system.mapped) return { label: "Unscanned System", tone: "amber", icon: Layers };
    return { label: "System", tone: "indigo", icon: Layers };
  }
  if (store || selection.startsWith("store:")) return { label: store?.form ?? "Database", tone: "teal", icon: Database };
  if (topic || selection.startsWith("topic:")) return { label: topic?.form ?? "Queue", tone: "violet", icon: MessageSquare };
  if (external || selection.startsWith("external:")) {
    const boundary = external?.external.boundary;
    if (boundary === "third_party") return { label: "3rd Party External", tone: "plum", icon: Globe };
    if (boundary === "internal_unmapped") return { label: "Internal Edge", tone: "orange", icon: Globe };
    return { label: "Unclassified External", tone: "slate", icon: Globe };
  }
  if (component?.component.kind === "app" || selection.startsWith("app:")) return { label: "App", tone: "sky", icon: Smartphone };
  if (component?.component.kind === "module" || selection.startsWith("module:")) return { label: "Module", tone: "neutral", icon: Box };
  return { label: "Service", tone: "indigo", icon: Server };
}

function SmallKindIcon({ id, kind, size = 13 }: { id: string; kind?: string; size?: number }) {
  if (kind === "store" || id.startsWith("store:")) return <Database size={size} />;
  if (kind === "topic" || id.startsWith("topic:") || id.startsWith("message:")) return <MessageSquare size={size} />;
  if (kind === "external" || id.startsWith("external:")) return <Globe size={size} />;
  if (kind === "system" || id.startsWith("system:") || id.startsWith("domain:")) return <Layers size={size} />;
  if (kind === "app" || id.startsWith("app:") || id.startsWith("screen:")) return <Smartphone size={size} />;
  if (kind === "module" || id.startsWith("module:")) return <Box size={size} />;
  return <Server size={size} />;
}

function deriveEndpointGroup(ep: MapEntityEndpointSummary): string {
  const cleaned = cleanPathParamConstraints(ep.path);
  const segs = cleaned.split("/").filter(Boolean);
  const skip = new Set(["api", "v1", "v2", "v3", "v4", "rest", "public", "internal", "admin"]);
  for (const s of segs) {
    if (s.startsWith("{") || s.startsWith(":")) continue;
    if (skip.has(s.toLowerCase())) continue;
    return s;
  }
  return segs[0] ?? "General";
}

function RouteTokens({ path }: { path: string }) {
  const cleaned = cleanPathParamConstraints(path);
  const parts = cleaned.split(/(\{[^}]+\}|:[a-zA-Z0-9_]+)/g).filter(Boolean);
  return (
    <span className="mi-route-path mono">
      {parts.map((part, i) => {
        const isParam = (part.startsWith("{") && part.endsWith("}")) || part.startsWith(":");
        return isParam ? (
          <span key={i} className="mi-route-param">{part}</span>
        ) : (
          <span key={i}>{part}</span>
        );
      })}
    </span>
  );
}

const METHOD_ORDER = ["GET", "POST", "PUT", "PATCH", "DELETE", "WS", "GQL", "RPC", "API"];

export function MapInspector({
  workspace,
  project,
  selection,
  graph,
  revision,
  canGoBack,
  isFocusedSystem,
  isExpandedSystem,
  onGoBack,
  onClose,
  onSelect,
  onOpen,
  onToggleFocusSystem,
  onToggleExpandSystem,
  isExpandedEdgePair,
  onToggleExpandEdgePair,
}: MapInspectorProps) {
  const [detail, setDetail] = useState<MapEntityDetail>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<TabId>("overview");
  const [copied, setCopied] = useState(false);

  // Surfaces / Entrypoints filter state
  const [surfaceQuery, setSurfaceQuery] = useState("");
  const [surfaceFilter, setSurfaceFilter] = useState<string>("ALL");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());

  // Connections filter state
  const [connQuery, setConnQuery] = useState("");
  const [connDir, setConnDir] = useState<"all" | "in" | "out">("all");

  const searchRef = useRef<HTMLInputElement | null>(null);

  const isDomain = selection.startsWith("domain:");
  const isConnection = selection.startsWith("edge:");
  const isUnit = selection.startsWith("unit:");
  const indexedEntity = !isDomain && !isConnection && !isUnit;

  // Reset local tab/filters when selection changes
  useEffect(() => {
    setTab("overview");
    setSurfaceQuery("");
    setSurfaceFilter("ALL");
    setCollapsedGroups(new Set());
    setConnQuery("");
    setConnDir("all");
    setDetail(undefined);
    setError(undefined);
  }, [selection]);

  // Escape key closes inspector (unless clearing an active search input)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement && active.value) {
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!indexedEntity || revision === null) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    fetchMapEntity(workspace, project, selection, controller.signal).then(
      (res) => {
        if (!controller.signal.aborted) {
          setDetail(res);
          setLoading(false);
        }
      },
      (err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      },
    );
    return () => controller.abort();
  }, [workspace, project, selection, indexedEntity, revision]);

  // Resolve graph entities immediately (zero wait!)
  const ownerSys = useMemo(() => owningSystem(graph, selection), [graph, selection]);
  const directSys = useMemo(() => graph.systems.find((s) => s.id === selection), [graph, selection]);
  const component = useMemo(
    () => ownerSys?.components.find((c) => c.id === selection),
    [ownerSys, selection],
  );
  const store = useMemo(
    () => ownerSys?.stores.find((s) => s.id === selection) ?? graph.unassigned_stores.find((s) => s.id === selection),
    [ownerSys, graph.unassigned_stores, selection],
  );
  const topic = useMemo(
    () => ownerSys?.topics.find((t) => t.id === selection) ?? graph.unassigned_topics.find((t) => t.id === selection),
    [ownerSys, graph.unassigned_topics, selection],
  );
  const external = useMemo(() => graph.externals.find((e) => e.id === selection), [graph.externals, selection]);
  const domainInfo = useMemo(
    () => (isDomain ? graph.domains?.find((d) => d.id === selection) : undefined),
    [isDomain, graph.domains, selection],
  );

  const unitInfo = useMemo(() => {
    if (!isUnit) return null;
    for (const sys of graph.systems) {
      if (!selection.startsWith(`unit:${sys.id}:`)) continue;
      const group = computeSystemGrouping(sys, graph.edges).units.find((u) => u.id === selection);
      if (group) {
        const members = sys.components.filter((c) => group.componentIds.includes(c.id));
        return { system: sys, group, members };
      }
    }
    return null;
  }, [isUnit, graph, selection]);

  const domainDescendants = useMemo(() => {
    const fn = (rootId: string): Set<string> => {
      const ids = new Set<string>([rootId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const d of graph.domains ?? []) {
          if (d.parent && ids.has(d.parent) && !ids.has(d.id)) {
            ids.add(d.id);
            grew = true;
          }
        }
      }
      return ids;
    };
    return fn;
  }, [graph.domains]);

  const selectedDomainIds = useMemo(
    () => (isDomain ? domainDescendants(selection) : new Set<string>()),
    [isDomain, domainDescendants, selection],
  );

  const childDomains = useMemo(
    () => (isDomain ? (graph.domains ?? []).filter((d) => d.parent === selection) : []),
    [isDomain, graph.domains, selection],
  );
  const domainSystems = useMemo(
    () => (isDomain ? graph.systems.filter((s) => selectedDomainIds.has(s.system.domain ?? "domain:general")) : []),
    [isDomain, graph.systems, selectedDomainIds],
  );

  // Breadcrumbs (Domain › System)
  const breadcrumbs = useMemo(() => {
    const crumbs: Array<{ id: string; label: string }> = [];
    if (isDomain && domainInfo?.parent) {
      const parentDom = graph.domains?.find((d) => d.id === domainInfo.parent);
      crumbs.push({ id: domainInfo.parent, label: parentDom?.name ?? domainInfo.parent.replace(/^domain:/, "") });
    } else if (directSys?.system.domain) {
      const dom = graph.domains?.find((d) => d.id === directSys.system.domain);
      crumbs.push({ id: directSys.system.domain, label: dom?.name ?? directSys.system.domain.replace(/^domain:/, "") });
    } else if (ownerSys) {
      if (ownerSys.system.domain) {
        const dom = graph.domains?.find((d) => d.id === ownerSys.system.domain);
        crumbs.push({ id: ownerSys.system.domain, label: dom?.name ?? ownerSys.system.domain.replace(/^domain:/, "") });
      }
      crumbs.push({ id: ownerSys.id, label: ownerSys.system.name });
    } else if (unitInfo) {
      crumbs.push({ id: unitInfo.system.id, label: unitInfo.system.system.name });
    }
    return crumbs;
  }, [isDomain, domainInfo, directSys, ownerSys, unitInfo, graph.domains]);

  // Label lookup map for all visible graph nodes
  const labels = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of graph.domains ?? []) map.set(d.id, d.name);
    for (const s of graph.systems) {
      map.set(s.id, s.system.name);
      for (const c of s.components) map.set(c.id, c.component.name);
      for (const st of s.stores) map.set(st.id, st.name);
      for (const t of s.topics) map.set(t.id, t.name);
    }
    for (const e of graph.externals) map.set(e.id, e.external.name);
    for (const st of graph.unassigned_stores) map.set(st.id, st.name);
    for (const t of graph.unassigned_topics) map.set(t.id, t.name);
    return map;
  }, [graph]);

  const [edgeFrom, edgeTo, edgeKind] = isConnection ? selection.slice(5).split("|") : [];
  const isBundledEdge = isConnection && edgeKind === "bundle";

  const matchesTarget = (id: string | undefined, system: string | undefined, target: string | undefined) => {
    if (!target) return false;
    if (id === target || system === target) return true;
    if (!target.startsWith("domain:")) return false;
    const desc = domainDescendants(target);
    return graph.systems.some((s) => s.id === system && desc.has(s.system.domain ?? "domain:general"));
  };

  const links = useMemo(() => {
    if (isConnection) {
      if (isBundledEdge) {
        return graph.edges.filter(
          (e) =>
            e.kind !== "observed" &&
            ((matchesTarget(e.from, e.from_system, edgeFrom) && matchesTarget(e.to, e.to_system, edgeTo)) ||
              (matchesTarget(e.from, e.from_system, edgeTo) && matchesTarget(e.to, e.to_system, edgeFrom))),
        );
      }
      return graph.edges.filter(
        (e) =>
          e.kind !== "observed" &&
          e.kind === edgeKind &&
          matchesTarget(e.from, e.from_system, edgeFrom) &&
          matchesTarget(e.to, e.to_system, edgeTo),
      );
    }
    if (isDomain) {
      return graph.edges.filter((e) => {
        if (e.kind === "observed") return false;
        const fromIn = matchesTarget(e.from, e.from_system, selection);
        const toIn = matchesTarget(e.to, e.to_system, selection);
        return fromIn !== toIn;
      });
    }
    if (unitInfo) {
      const memberSet = new Set(unitInfo.members.map((m) => m.id));
      return graph.edges.filter((e) => {
        if (e.kind === "observed") return false;
        const fromIn = memberSet.has(e.from);
        const toIn = memberSet.has(e.to);
        return fromIn !== toIn;
      });
    }
    if (directSys) {
      return graph.edges.filter((e) => {
        if (e.kind === "observed") return false;
        const fromIn = e.from === selection || e.from_system === selection;
        const toIn = e.to === selection || e.to_system === selection;
        return fromIn !== toIn;
      });
    }
    if (detail?.connections) {
      return detail.connections.map(
        (c): MapEdge => ({
          kind: c.kind,
          from: c.direction === "in" ? c.peer_id : selection,
          to: c.direction === "in" ? selection : c.peer_id,
          from_system: "",
          count: c.count,
          ...(c.label ? { label: c.label } : {}),
        }),
      );
    }
    return graph.edges.filter((e) => e.from === selection || e.to === selection);
  }, [isConnection, isDomain, unitInfo, directSys, detail?.connections, graph.edges, edgeKind, edgeFrom, edgeTo, selection]);

  const { incomingLinks, outgoingLinks } = useMemo(() => {
    const incoming: Array<{ peerId: string; peerName: string; edge: MapEdge }> = [];
    const outgoing: Array<{ peerId: string; peerName: string; edge: MapEdge }> = [];
    const memberSet = unitInfo ? new Set(unitInfo.members.map((m) => m.id)) : null;
    const peerNamesFromDetail = new Map<string, string>();
    for (const c of detail?.connections ?? []) {
      peerNamesFromDetail.set(c.peer_id, c.peer_name);
    }

    for (const edge of links) {
      let isIn = false;
      if (isDomain) {
        isIn = matchesTarget(edge.to, edge.to_system, selection);
      } else if (memberSet) {
        isIn = memberSet.has(edge.to);
      } else if (directSys) {
        isIn = edge.to === selection || edge.to_system === selection;
      } else {
        isIn = edge.to === selection;
      }
      const peerId = isIn ? edge.from : edge.to;
      const peerName = peerNamesFromDetail.get(peerId) ?? labels.get(peerId) ?? peerId;
      if (isIn) incoming.push({ peerId, peerName, edge });
      else outgoing.push({ peerId, peerName, edge });
    }
    return { incomingLinks: incoming, outgoingLinks: outgoing };
  }, [links, isDomain, unitInfo, directSys, detail?.connections, selection, labels]);

  const title = isDomain
    ? domainInfo?.name ?? selection.slice("domain:".length).replaceAll("-", " ")
    : isUnit
      ? unitInfo?.group.name ?? selection.split(":").at(-1)?.replaceAll("-", " ") ?? selection
      : isConnection
        ? "Connection"
        : detail?.name ??
          component?.component.name ??
          store?.name ??
          topic?.name ??
          external?.external.name ??
          directSys?.system.name ??
          selection;

  const summary =
    domainInfo?.purpose ??
    detail?.summary ??
    component?.component.does ??
    store?.notes ??
    external?.external.summary ??
    directSys?.system.purpose ??
    undefined;

  const isOtherOrgSelection = useMemo(() => {
    const startDomId = isDomain ? selection : directSys?.system.domain;
    if (!startDomId || !graph.domains) return false;
    const byId = new Map(graph.domains.map((d) => [d.id, d]));
    const seen = new Set<string>();
    let curr: string | undefined = startDomId;
    while (curr && !seen.has(curr)) {
      seen.add(curr);
      const dom = byId.get(curr);
      if (dom?.org_scope === "other_org") return true;
      curr = dom?.parent;
    }
    return false;
  }, [isDomain, selection, directSys, graph.domains]);

  const meta = kindMeta(selection, component, store, topic, external, directSys, isOtherOrgSelection);
  const KindIcon = meta.icon;

  const fullViewLabel = store
    ? "Open Database View"
    : topic
      ? "Open Queue View"
      : component
        ? component.component.kind === "module"
          ? "Open Module View"
          : component.component.kind === "app"
            ? "Open App View"
            : "Open Service View"
        : external
          ? "Open Provider View"
          : "Open System View";

  // Endpoints grouping & counts
  const endpoints = detail?.endpoints ?? [];
  const jobs = detail?.jobs ?? [];
  const subscriptions = detail?.subscriptions ?? [];
  const screens = detail?.screens ?? [];
  const records = detail?.records ?? [];
  const messages = detail?.messages ?? [];
  const sysChildren = detail?.children ?? [];
  const findings = detail?.findings ?? [];

  const totalApiCount = Math.max(endpoints.length, component?.api_count ?? 0);
  const totalHandlerCount = Math.max(detail?.metrics?.handler_count ?? 0, component?.handler_count ?? 0);
  const totalSurfaceCount =
    totalApiCount +
    Math.max(jobs.length, component?.job_count ?? 0) +
    Math.max(subscriptions.length, component?.subscription_count ?? 0) +
    screens.length;
  const totalTableCount = Math.max(records.length, store?.table_count ?? 0);
  const totalMessageCount = Math.max(messages.length, topic?.message_count ?? 0);
  const totalSystemChildren = directSys ? Math.max(sysChildren.length, systemChildCount(directSys)) : 0;
  const gapCount = detail?.gaps ?? 0;

  const endpointGroups = useMemo(() => {
    const map = new Map<string, MapEntityEndpointSummary[]>();
    for (const ep of endpoints) {
      const g = deriveEndpointGroup(ep);
      const list = map.get(g);
      if (list) list.push(ep);
      else map.set(g, [ep]);
    }
    return [...map.entries()]
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .map(([name, items]) => ({ name, items }));
  }, [endpoints]);

  const methodCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ep of endpoints) {
      counts.set(ep.method, (counts.get(ep.method) ?? 0) + 1);
    }
    return [...counts.entries()].sort(
      (a, b) =>
        (METHOD_ORDER.indexOf(a[0]) === -1 ? 99 : METHOD_ORDER.indexOf(a[0])) -
        (METHOD_ORDER.indexOf(b[0]) === -1 ? 99 : METHOD_ORDER.indexOf(b[0])),
    );
  }, [endpoints]);

  // Determine available tabs cleanly
  const surfacesTabLabel = component || (external && endpoints.length > 0)
    ? "Entrypoints"
    : store
      ? "Tables"
      : topic
        ? "Messages"
        : directSys
          ? "Contents"
          : null;

  const surfacesTabCount =
    component || external
      ? totalSurfaceCount
      : store
        ? totalTableCount
        : topic
          ? totalMessageCount
          : directSys
            ? totalSystemChildren
            : 0;

  const showSurfacesTab = Boolean(surfacesTabLabel && surfacesTabCount > 0);
  const showConnectionsTab = !isConnection && links.length > 0;
  const showFindingsTab = gapCount > 0 || findings.length > 0;

  const handleCopyId = () => {
    void navigator.clipboard?.writeText(selection).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  };

  const jumpToGroup = (groupName: string) => {
    setSurfaceQuery(groupName);
    setSurfaceFilter("ALL");
    setTab("surfaces");
  };

  // Filtered endpoints / tables / messages
  const qLower = surfaceQuery.trim().toLowerCase();
  const filteredEndpointGroups = useMemo(() => {
    if (surfaceFilter === "JOBS" || surfaceFilter === "SUBS" || surfaceFilter === "SCREENS") return [];
    const result: Array<{ name: string; items: MapEntityEndpointSummary[] }> = [];
    for (const g of endpointGroups) {
      const items = g.items.filter((ep) => {
        if (surfaceFilter !== "ALL" && ep.method !== surfaceFilter) return false;
        if (!qLower) return true;
        return (
          ep.path.toLowerCase().includes(qLower) ||
          ep.name.toLowerCase().includes(qLower) ||
          g.name.toLowerCase().includes(qLower) ||
          (ep.summary?.toLowerCase().includes(qLower) ?? false)
        );
      });
      if (items.length > 0) result.push({ name: g.name, items });
    }
    return result;
  }, [endpointGroups, surfaceFilter, qLower]);

  const filteredRecords = useMemo(() => {
    if (!qLower) return records;
    return records.filter(
      (r) =>
        r.table.toLowerCase().includes(qLower) ||
        r.name.toLowerCase().includes(qLower) ||
        (r.summary?.toLowerCase().includes(qLower) ?? false),
    );
  }, [records, qLower]);

  const filteredMessages = useMemo(() => {
    if (!qLower) return messages;
    return messages.filter(
      (m) =>
        m.name.toLowerCase().includes(qLower) ||
        (m.surface?.toLowerCase().includes(qLower) ?? false) ||
        (m.summary?.toLowerCase().includes(qLower) ?? false),
    );
  }, [messages, qLower]);

  // Filtered connections
  const cqLower = connQuery.trim().toLowerCase();
  const filteredIncoming = useMemo(() => {
    if (connDir === "out") return [];
    if (!cqLower) return incomingLinks;
    return incomingLinks.filter(
      (item) =>
        item.peerName.toLowerCase().includes(cqLower) ||
        item.peerId.toLowerCase().includes(cqLower) ||
        item.edge.kind.toLowerCase().includes(cqLower) ||
        (item.edge.label?.toLowerCase().includes(cqLower) ?? false),
    );
  }, [incomingLinks, connDir, cqLower]);

  const filteredOutgoing = useMemo(() => {
    if (connDir === "in") return [];
    if (!cqLower) return outgoingLinks;
    return outgoingLinks.filter(
      (item) =>
        item.peerName.toLowerCase().includes(cqLower) ||
        item.peerId.toLowerCase().includes(cqLower) ||
        item.edge.kind.toLowerCase().includes(cqLower) ||
        (item.edge.label?.toLowerCase().includes(cqLower) ?? false),
    );
  }, [outgoingLinks, connDir, cqLower]);

  const renderConnectionRow = (
    item: { peerId: string; peerName: string; edge: MapEdge },
    key: string,
  ) => {
    const note = meaningfulEdgeNote(item.edge);
    const tone = edgeKindTone(item.edge.kind);
    return (
      <button
        key={key}
        type="button"
        className="mi-conn-row"
        onClick={() => onSelect(item.peerId)}
      >
        <div className="mi-conn-main">
          <span className="mi-conn-icon">
            <SmallKindIcon id={item.peerId} size={13} />
          </span>
          <span className="mi-conn-name">{item.peerName}</span>
          <span className={`badge ${tone}`}>{edgeSummaryBadge(item.edge)}</span>
          <ChevronRight size={13} className="mi-conn-chevron" />
        </div>
        {note && <div className="mi-conn-note">{note}</div>}
      </button>
    );
  };

  return (
    <aside className="inspector mi-drawer" aria-label="Map inspector">
      {/* ── Top Navigation & Identity Header ── */}
      <div className="mi-header">
        <div className="mi-header-top">
          <div className="mi-crumbs">
            {canGoBack && (
              <button
                type="button"
                className="mi-back-btn"
                onClick={onGoBack}
                title="Back to previous item"
                aria-label="Back to previous item"
              >
                <ArrowLeft size={13} />
              </button>
            )}
            {breadcrumbs.map((c, idx) => (
              <span key={c.id} className="mi-crumb-item">
                {idx > 0 && <ChevronRight size={11} className="mi-crumb-sep" />}
                <button type="button" className="mi-crumb-btn" onClick={() => onSelect(c.id)}>
                  {c.label}
                </button>
              </span>
            ))}
            {breadcrumbs.length === 0 && (
              <span className="mi-kind-eyebrow">{meta.label}</span>
            )}
          </div>
          <button
            type="button"
            className="mi-close-btn"
            onClick={onClose}
            title="Close inspector (Esc)"
            aria-label="Close inspector"
          >
            <X size={15} />
          </button>
        </div>

        <div className="mi-title-row">
          <div className={`mi-kind-tile ${meta.tone}`}>
            <KindIcon size={17} />
          </div>
          <div className="mi-title-text">
            <h2 className="mi-title">{title}</h2>
          </div>
        </div>

        {/* Primary & Contextual Actions */}
        {(indexedEntity || ((isDomain || isUnit) && onToggleFocusSystem)) && (
          <div className="mi-action-bar">
            {indexedEntity && (
              <button
                type="button"
                className="primary-btn mi-primary-cta"
                onClick={() => onOpen(selection)}
              >
                {fullViewLabel} <ArrowUpRight size={14} />
              </button>
            )}
            {store && (
              <button
                type="button"
                className="secondary-btn mi-secondary-cta"
                onClick={() => onOpen(store.id, { dbview: "er" })}
                title="Open Entity Relationship Diagram"
              >
                <GitFork size={13} /> ER
              </button>
            )}
            {component && (
              <button
                type="button"
                className="secondary-btn mi-secondary-cta"
                onClick={() => onOpen(selection, { tab: "entrypoints" })}
                title="Open full Entrypoints explorer"
              >
                <GitBranch size={13} /> Entrypoints
              </button>
            )}
            {(directSys || isDomain || isUnit) && onToggleFocusSystem && (
              <button
                type="button"
                className={`secondary-btn mi-secondary-cta ${isFocusedSystem ? "active" : ""}`}
                onClick={() => onToggleFocusSystem(selection)}
                title={
                  isFocusedSystem
                    ? "Exit focus mode"
                    : isDomain
                      ? "Focus this domain on map"
                      : isUnit
                        ? "Focus this service group on map"
                        : "Focus this system on map"
                }
              >
                <Focus size={13} /> {isFocusedSystem ? "Focused" : "Focus"}
              </button>
            )}
            {directSys && totalSystemChildren > 0 && onToggleExpandSystem && (
              <button
                type="button"
                className="secondary-btn mi-secondary-cta"
                onClick={() => onToggleExpandSystem(directSys.id)}
                title={isExpandedSystem ? "Collapse system on map" : "Expand system on map"}
              >
                {isExpandedSystem ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
            )}
            {external?.id && detail?.doc_root && (
              <a
                href={detail.doc_root}
                target="_blank"
                rel="noreferrer"
                className="secondary-btn mi-secondary-cta"
                style={{ textDecoration: "none" }}
                title="Open external documentation"
              >
                Docs <ExternalLink size={12} />
              </a>
            )}
          </div>
        )}

        {/* Segmented Pill Tabs */}
        {(showSurfacesTab || showConnectionsTab || showFindingsTab) && (
          <div className="mi-tabs" role="tablist" aria-label="Inspector sections">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "overview"}
              className={`mi-tab ${tab === "overview" ? "active" : ""}`}
              onClick={() => setTab("overview")}
            >
              Overview
            </button>
            {showSurfacesTab && surfacesTabLabel && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === "surfaces"}
                className={`mi-tab ${tab === "surfaces" ? "active" : ""}`}
                onClick={() => setTab("surfaces")}
              >
                {surfacesTabLabel}
                <span className="mi-tab-count">{surfacesTabCount}</span>
              </button>
            )}
            {showConnectionsTab && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === "connections"}
                className={`mi-tab ${tab === "connections" ? "active" : ""}`}
                onClick={() => setTab("connections")}
              >
                Links
                <span className="mi-tab-count">{links.length}</span>
              </button>
            )}
            {showFindingsTab && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === "findings"}
                className={`mi-tab ${tab === "findings" ? "active" : ""}`}
                onClick={() => setTab("findings")}
              >
                Findings
                <span className={`mi-tab-count ${detail?.metrics?.blocking_gaps ? "rose" : "amber"}`}>
                  {gapCount || findings.length}
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* ── Scrollable Body ── */}
      <div className="inspector-body mi-body">
        {/* DEDICATED EDGE / CONNECTION VIEW */}
        {isConnection && (() => {
          const hasForward = links.some(
            (e) => matchesTarget(e.from, e.from_system, edgeFrom) && matchesTarget(e.to, e.to_system, edgeTo),
          );
          const hasReverse = links.some(
            (e) => matchesTarget(e.from, e.from_system, edgeTo) && matchesTarget(e.to, e.to_system, edgeFrom),
          );
          const isBidirectional = hasForward && hasReverse;
          const kindTotals = new Map<string, number>();
          for (const e of links) {
            kindTotals.set(e.kind, (kindTotals.get(e.kind) ?? 0) + (e.count ?? 1));
          }
          const distinctKinds = [...kindTotals.entries()];
          const canTogglePair = Boolean(onToggleExpandEdgePair && edgeFrom && edgeTo && (isBundledEdge || isExpandedEdgePair));

          return (
            <>
              <div className="mi-edge-banner">
                <button type="button" className="mi-edge-node" onClick={() => edgeFrom && onSelect(edgeFrom)}>
                  <SmallKindIcon id={edgeFrom ?? ""} size={13} />
                  <span>{labels.get(edgeFrom ?? "") ?? edgeFrom}</span>
                </button>
                <div className="mi-edge-arrow">
                  {isBidirectional ? <ArrowLeftRight size={14} /> : <ArrowRight size={14} />}
                  <span className={`badge ${isBundledEdge ? "indigo" : edgeKindTone(edgeKind ?? "")}`}>
                    {isBundledEdge ? `${distinctKinds.length} ${distinctKinds.length === 1 ? "type" : "types"}` : edgeKind}
                  </span>
                </div>
                <button type="button" className="mi-edge-node" onClick={() => edgeTo && onSelect(edgeTo)}>
                  <SmallKindIcon id={edgeTo ?? ""} size={13} />
                  <span>{labels.get(edgeTo ?? "") ?? edgeTo}</span>
                </button>
              </div>

              {isBundledEdge && distinctKinds.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                  {distinctKinds.map(([k, total]) => (
                    <span key={k} className={`badge ${edgeKindTone(k)}`}>
                      {k} ×{total}
                    </span>
                  ))}
                </div>
              )}

              {canTogglePair && (
                <div style={{ marginBottom: 12 }}>
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ width: "100%", justifyContent: "center", gap: 6 }}
                    onClick={() => onToggleExpandEdgePair?.(edgeFrom!, edgeTo!)}
                  >
                    {isBundledEdge ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
                    {isBundledEdge ? "Expand methods on map" : "Group back to 1 line"}
                  </button>
                </div>
              )}

              <div className="mi-section">
                <div className="mi-section-head">
                  <span className="mi-section-label">Modeled Connections ({links.length})</span>
                </div>
                <div className="mi-stack">
                  {links.map((e, i) => (
                    <div key={i} className="mi-edge-card">
                      <div className="mi-edge-card-top">
                        <button type="button" className="mi-inline-link" onClick={() => onSelect(e.from)}>
                          {labels.get(e.from) ?? e.from}
                        </button>
                        <ArrowRight size={12} className="mi-muted-icon" />
                        <button type="button" className="mi-inline-link" onClick={() => onSelect(e.to)}>
                          {labels.get(e.to) ?? e.to}
                        </button>
                      </div>
                      <div className="mi-edge-card-meta">
                        <span className={`badge ${edgeKindTone(e.kind)}`}>{edgeSummaryBadge(e)}</span>
                        {meaningfulEdgeNote(e) && <span className="mi-edge-card-label">{meaningfulEdgeNote(e)}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          );
        })()}

        {/* OVERVIEW TAB */}
        {!isConnection && tab === "overview" && (
          <>
            {/* Interactive KPI Metric Strip */}
            {component && (
              <div className="mi-kpi-grid">
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showSurfacesTab && setTab("surfaces")}
                  disabled={!showSurfacesTab}
                >
                  <span className="mi-kpi-value">{totalApiCount}</span>
                  <span className="mi-kpi-label">APIs</span>
                </button>
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showConnectionsTab && setTab("connections")}
                  disabled={!showConnectionsTab}
                >
                  <span className="mi-kpi-value">{incomingLinks.length}</span>
                  <span className="mi-kpi-label">Callers</span>
                </button>
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showConnectionsTab && setTab("connections")}
                  disabled={!showConnectionsTab}
                >
                  <span className="mi-kpi-value">{outgoingLinks.length}</span>
                  <span className="mi-kpi-label">Depends On</span>
                </button>
                {gapCount > 0 && (
                  <button
                    type="button"
                    className="mi-kpi-tile warn"
                    onClick={() => showFindingsTab && setTab("findings")}
                    disabled={!showFindingsTab}
                  >
                    <span className="mi-kpi-value amber">{gapCount}</span>
                    <span className="mi-kpi-label">Gaps</span>
                  </button>
                )}
              </div>
            )}

            {store && (
              <div className="mi-kpi-grid">
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showSurfacesTab && setTab("surfaces")}
                  disabled={!showSurfacesTab}
                >
                  <span className="mi-kpi-value">{totalTableCount}</span>
                  <span className="mi-kpi-label">Tables</span>
                </button>
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showConnectionsTab && setTab("connections")}
                  disabled={!showConnectionsTab}
                >
                  <span className="mi-kpi-value">{incomingLinks.length}</span>
                  <span className="mi-kpi-label">Inbound</span>
                </button>
                <button
                  type="button"
                  className={`mi-kpi-tile ${gapCount > 0 ? "warn" : ""}`}
                  onClick={() => showFindingsTab && setTab("findings")}
                  disabled={!showFindingsTab}
                >
                  <span className={`mi-kpi-value ${gapCount > 0 ? "amber" : ""}`}>{gapCount}</span>
                  <span className="mi-kpi-label">Findings</span>
                </button>
              </div>
            )}

            {topic && (
              <div className="mi-kpi-grid">
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showSurfacesTab && setTab("surfaces")}
                  disabled={!showSurfacesTab}
                >
                  <span className="mi-kpi-value">{totalMessageCount}</span>
                  <span className="mi-kpi-label">Messages</span>
                </button>
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showConnectionsTab && setTab("connections")}
                  disabled={!showConnectionsTab}
                >
                  <span className="mi-kpi-value">{incomingLinks.length}</span>
                  <span className="mi-kpi-label">Publishers</span>
                </button>
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showConnectionsTab && setTab("connections")}
                  disabled={!showConnectionsTab}
                >
                  <span className="mi-kpi-value">{outgoingLinks.length}</span>
                  <span className="mi-kpi-label">Consumers</span>
                </button>
              </div>
            )}

            {directSys && (
              <div className="mi-kpi-grid">
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showSurfacesTab && setTab("surfaces")}
                  disabled={!showSurfacesTab}
                >
                  <span className="mi-kpi-value">{directSys.component_count}</span>
                  <span className="mi-kpi-label">Components</span>
                </button>
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showSurfacesTab && setTab("surfaces")}
                  disabled={!showSurfacesTab}
                >
                  <span className="mi-kpi-value">{directSys.store_count + directSys.topic_count}</span>
                  <span className="mi-kpi-label">Data</span>
                </button>
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showConnectionsTab && setTab("connections")}
                  disabled={!showConnectionsTab}
                >
                  <span className="mi-kpi-value">{links.length}</span>
                  <span className="mi-kpi-label">Links</span>
                </button>
                <button
                  type="button"
                  className={`mi-kpi-tile ${gapCount > 0 ? "warn" : ""}`}
                  onClick={() => showFindingsTab && setTab("findings")}
                  disabled={!showFindingsTab}
                >
                  <span className={`mi-kpi-value ${gapCount > 0 ? "amber" : ""}`}>{gapCount}</span>
                  <span className="mi-kpi-label">Findings</span>
                </button>
              </div>
            )}

            {isDomain && (
              <div className="mi-kpi-grid">
                <div className="mi-kpi-tile static">
                  <span className="mi-kpi-value">{domainSystems.length}</span>
                  <span className="mi-kpi-label">Systems</span>
                </div>
                {childDomains.length > 0 && (
                  <div className="mi-kpi-tile static">
                    <span className="mi-kpi-value">{childDomains.length}</span>
                    <span className="mi-kpi-label">Sub-domains</span>
                  </div>
                )}
                <button
                  type="button"
                  className="mi-kpi-tile"
                  onClick={() => showConnectionsTab && setTab("connections")}
                  disabled={!showConnectionsTab}
                >
                  <span className="mi-kpi-value">{links.length}</span>
                  <span className="mi-kpi-label">Boundary Links</span>
                </button>
              </div>
            )}

            {/* Summary & Metadata Pills */}
            {(summary || detail?.tech || detail?.team || detail?.owner || detail?.depth || detail?.data_classes) && (
              <div className="mi-section">
                {summary && <p className="mi-summary">{summary}</p>}
                <div className="mi-pill-row">
                  {(detail?.tech ?? component?.component.tech ?? store?.tech ?? topic?.tech) && (
                    <span className="badge">{detail?.tech ?? component?.component.tech ?? store?.tech ?? topic?.tech}</span>
                  )}
                  {detail?.team && <span className="badge">{detail.team}</span>}
                  {directSys && isOtherOrgSelection && <span className="badge sky">Other org</span>}
                  {directSys && !directSys.system.mapped && (
                    <span className={`badge ${isOtherOrgSelection ? "sky" : "amber"}`}>Unscanned system</span>
                  )}
                  {external?.external.boundary === "third_party" && (
                    <span className="badge plum">{external.external.vendor || "3rd party"}</span>
                  )}
                  {external?.external.boundary === "internal_unmapped" && (
                    <span className="badge orange">Internal edge (unmapped)</span>
                  )}
                  {external && (!external.external.boundary || external.external.boundary === "unclassified") && (
                    <span className="badge slate">Unclassified external</span>
                  )}
                  {(detail?.owner ?? store?.owner ?? topic?.owner) && (
                    (detail?.owner ?? store?.owner ?? topic?.owner) === "unknown" ? (
                      <span className="badge amber">owner: unknown</span>
                    ) : (
                      <button
                        type="button"
                        className="mi-meta-link"
                        onClick={() => onSelect((detail?.owner ?? store?.owner ?? topic?.owner)!)}
                      >
                        owner: {labels.get((detail?.owner ?? store?.owner ?? topic?.owner)!) ?? (detail?.owner ?? store?.owner ?? topic?.owner)}
                      </button>
                    )
                  )}
                  {detail?.retention && <span className="badge teal">retention: {detail.retention}</span>}
                  {detail?.data_classes?.map((dc) => (
                    <span key={dc} className="badge violet">{dc}</span>
                  ))}
                </div>
              </div>
            )}

            {error && !summary && <p className="map-status" role="status">{error}</p>}

            {/* Loading shimmer for async detail enrichment */}
            {loading && !detail && (
              <div className="mi-skeleton-block" aria-hidden="true">
                <div className="mi-skeleton-line w-40" />
                <div className="mi-skeleton-line w-100" />
                <div className="mi-skeleton-line w-75" />
              </div>
            )}

            {/* API Surfaces Quick Chips (Component / External) */}
            {endpointGroups.length > 0 && (
              <div className="mi-section">
                <div className="mi-section-head">
                  <span className="mi-section-label">APIs ({endpoints.length})</span>
                  <button type="button" className="mi-section-action" onClick={() => setTab("surfaces")}>
                    Explore all <ArrowRight size={11} />
                  </button>
                </div>
                <div className="mi-chip-grid">
                  {endpointGroups.slice(0, 10).map((g) => (
                    <button
                      key={g.name}
                      type="button"
                      className="mi-surface-chip"
                      onClick={() => jumpToGroup(g.name)}
                      title={`Filter endpoints in ${g.name}`}
                    >
                      <span>{g.name}</span>
                      <span className="mi-surface-chip-count">{g.items.length}</span>
                    </button>
                  ))}
                  {endpointGroups.length > 10 && (
                    <button type="button" className="mi-surface-chip accent" onClick={() => setTab("surfaces")}>
                      +{endpointGroups.length - 10} more
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Tables Quick Preview (Store) */}
            {store && records.length > 0 && (
              <div className="mi-section">
                <div className="mi-section-head">
                  <span className="mi-section-label">Tables ({records.length})</span>
                  <button type="button" className="mi-section-action" onClick={() => setTab("surfaces")}>
                    Browse all <ArrowRight size={11} />
                  </button>
                </div>
                <div className="mi-chip-grid">
                  {records.slice(0, 12).map((r) => (
                    <button
                      key={r.id || r.table}
                      type="button"
                      className="mi-surface-chip mono"
                      onClick={() => onOpen(store.id, { table: r.table })}
                      title={`${r.table} (${r.field_count} fields)`}
                    >
                      <Table2 size={11} />
                      <span>{r.table}</span>
                    </button>
                  ))}
                  {records.length > 12 && (
                    <button type="button" className="mi-surface-chip accent" onClick={() => setTab("surfaces")}>
                      +{records.length - 12} more
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Architectural Invariants */}
            {detail?.invariants && detail.invariants.length > 0 && (
              <div className="mi-section mi-callout">
                <div className="mi-section-head">
                  <span className="mi-section-label">
                    <Sparkles size={11} /> Invariants
                  </span>
                </div>
                <ul className="mi-invariants-list">
                  {detail.invariants.map((inv, idx) => (
                    <li key={idx}>{inv}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Architecture Zones */}
            {detail?.zones && detail.zones.length > 0 && (
              <div className="mi-section">
                <div className="mi-section-head">
                  <span className="mi-section-label">Architecture Zones ({detail.zones.length})</span>
                </div>
                <div className="mi-chip-grid">
                  {detail.zones.map((z) => (
                    <button
                      key={z.id}
                      type="button"
                      className="mi-surface-chip"
                      onClick={() => onOpen(selection, { tab: "code" })}
                      title={z.summary}
                    >
                      {z.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Domain Sub-domains & Systems */}
            {childDomains.length > 0 && (
              <div className="mi-section">
                <div className="mi-section-head">
                  <span className="mi-section-label">Sub-domains ({childDomains.length})</span>
                </div>
                <div className="mi-stack">
                  {childDomains.map((d) => (
                    <button key={d.id} type="button" className="mi-conn-row" onClick={() => onSelect(d.id)}>
                      <div className="mi-conn-main">
                        <span className="mi-conn-icon"><Layers size={13} /></span>
                        <span className="mi-conn-name">{d.name}</span>
                        <ChevronRight size={13} className="mi-conn-chevron" />
                      </div>
                      {d.purpose && <div className="mi-conn-note">{d.purpose}</div>}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {domainSystems.length > 0 && (
              <div className="mi-section">
                <div className="mi-section-head">
                  <span className="mi-section-label">Systems ({domainSystems.length})</span>
                </div>
                <div className="mi-stack">
                  {domainSystems.map((s) => (
                    <button key={s.id} type="button" className="mi-conn-row" onClick={() => onSelect(s.id)}>
                      <div className="mi-conn-main">
                        <span className="mi-conn-icon"><Layers size={13} /></span>
                        <span className="mi-conn-name">{s.system.name}</span>
                        <span className="badge">{s.component_count} comp</span>
                        <ChevronRight size={13} className="mi-conn-chevron" />
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Unit Members */}
            {unitInfo && unitInfo.members.length > 0 && (
              <div className="mi-section">
                <div className="mi-section-head">
                  <span className="mi-section-label">Group Members ({unitInfo.members.length})</span>
                </div>
                <p className="mi-hint">
                  {unitInfo.group.reason === "shared_store"
                    ? "Grouped automatically via shared captive data store."
                    : "Explicitly grouped components."}
                </p>
                <div className="mi-stack">
                  {unitInfo.members.map((m) => (
                    <button key={m.id} type="button" className="mi-conn-row" onClick={() => onSelect(m.id)}>
                      <div className="mi-conn-main">
                        <span className="mi-conn-icon"><SmallKindIcon id={m.id} kind={m.component.kind} size={13} /></span>
                        <span className="mi-conn-name">{m.component.name}</span>
                        <span className="badge">{m.component.kind}</span>
                        <ChevronRight size={13} className="mi-conn-chevron" />
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* System Contents Snapshot */}
            {directSys && sysChildren.length > 0 && (
              <div className="mi-section">
                <div className="mi-section-head">
                  <span className="mi-section-label">Inside {directSys.system.name} ({sysChildren.length})</span>
                  {sysChildren.length > 6 && (
                    <button type="button" className="mi-section-action" onClick={() => setTab("surfaces")}>
                      View all <ArrowRight size={11} />
                    </button>
                  )}
                </div>
                <div className="mi-stack">
                  {sysChildren.slice(0, 6).map((c) => (
                    <button key={c.id} type="button" className="mi-conn-row" onClick={() => onSelect(c.id)}>
                      <div className="mi-conn-main">
                        <span className="mi-conn-icon">
                          <SmallKindIcon id={c.id} kind={c.component_kind ?? c.kind} size={13} />
                        </span>
                        <span className="mi-conn-name">{c.name}</span>
                        <span className={`badge ${c.kind === "store" ? "teal" : c.kind === "topic" ? "violet" : ""}`}>
                          {c.component_kind ?? c.kind}
                        </span>
                        <ChevronRight size={13} className="mi-conn-chevron" />
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Connections Snapshot (compact preview, full explorer in Links tab) */}
            {links.length > 0 && (
              <div className="mi-section">
                <div className="mi-section-head">
                  <span className="mi-section-label">Connections ({links.length})</span>
                  {links.length > 6 && (
                    <button type="button" className="mi-section-action" onClick={() => setTab("connections")}>
                      View all {links.length} <ArrowRight size={11} />
                    </button>
                  )}
                </div>

                {incomingLinks.length > 0 && (
                  <div className="mi-dir-group">
                    <div className="mi-dir-label">
                      <ArrowDownLeft size={12} /> Incoming ({incomingLinks.length})
                    </div>
                    <div className="mi-stack">
                      {incomingLinks.slice(0, 4).map((item, i) => renderConnectionRow(item, `ov-in-${i}`))}
                    </div>
                  </div>
                )}

                {outgoingLinks.length > 0 && (
                  <div className="mi-dir-group">
                    <div className="mi-dir-label">
                      <ArrowUpRight size={12} /> Outgoing ({outgoingLinks.length})
                    </div>
                    <div className="mi-stack">
                      {outgoingLinks.slice(0, 4).map((item, i) => renderConnectionRow(item, `ov-out-${i}`))}
                    </div>
                  </div>
                )}

                {(incomingLinks.length > 4 || outgoingLinks.length > 4) && (
                  <button
                    type="button"
                    className="secondary-btn mi-full-width-btn"
                    onClick={() => setTab("connections")}
                  >
                    Explore all {links.length} connections <ArrowRight size={13} />
                  </button>
                )}
              </div>
            )}
          </>
        )}

        {/* SURFACES / ENTRYPOINTS / TABLES / MESSAGES / CONTENTS TAB */}
        {!isConnection && tab === "surfaces" && (
          <>
            {(component || external) && (
              <>
                <div className="mi-search-wrap">
                  <Search size={13} className="mi-search-icon" />
                  <input
                    ref={searchRef}
                    type="text"
                    className="mi-search-input"
                    placeholder={`Filter ${endpoints.length} endpoints, jobs, screens…`}
                    value={surfaceQuery}
                    onChange={(e) => setSurfaceQuery(e.target.value)}
                  />
                  {surfaceQuery && (
                    <button type="button" className="mi-search-clear" onClick={() => setSurfaceQuery("")} aria-label="Clear filter">
                      <X size={12} />
                    </button>
                  )}
                </div>

                <div className="mi-filter-pills">
                  <button
                    type="button"
                    className={`mi-pill-btn ${surfaceFilter === "ALL" ? "active" : ""}`}
                    onClick={() => setSurfaceFilter("ALL")}
                  >
                    All <span>{endpoints.length + jobs.length + subscriptions.length + screens.length}</span>
                  </button>
                  {methodCounts.map(([m, count]) => (
                    <button
                      key={m}
                      type="button"
                      className={`mi-pill-btn ${surfaceFilter === m ? "active" : ""}`}
                      onClick={() => setSurfaceFilter(m)}
                    >
                      <span className="mi-method-dot" style={{ background: methodColor(m).fg }} />
                      {m} <span>{count}</span>
                    </button>
                  ))}
                  {jobs.length > 0 && (
                    <button
                      type="button"
                      className={`mi-pill-btn ${surfaceFilter === "JOBS" ? "active" : ""}`}
                      onClick={() => setSurfaceFilter("JOBS")}
                    >
                      Jobs <span>{jobs.length}</span>
                    </button>
                  )}
                  {subscriptions.length > 0 && (
                    <button
                      type="button"
                      className={`mi-pill-btn ${surfaceFilter === "SUBS" ? "active" : ""}`}
                      onClick={() => setSurfaceFilter("SUBS")}
                    >
                      Subs <span>{subscriptions.length}</span>
                    </button>
                  )}
                  {screens.length > 0 && (
                    <button
                      type="button"
                      className={`mi-pill-btn ${surfaceFilter === "SCREENS" ? "active" : ""}`}
                      onClick={() => setSurfaceFilter("SCREENS")}
                    >
                      Screens <span>{screens.length}</span>
                    </button>
                  )}
                </div>

                {filteredEndpointGroups.map((group) => {
                  const isCollapsed = collapsedGroups.has(group.name) && !qLower;
                  return (
                    <div key={group.name} className="mi-group-card">
                      <button
                        type="button"
                        className="mi-group-header"
                        onClick={() =>
                          setCollapsedGroups((prev) => {
                            const next = new Set(prev);
                            if (next.has(group.name)) next.delete(group.name);
                            else next.add(group.name);
                            return next;
                          })
                        }
                      >
                        {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                        <span className="mi-group-name">{group.name}</span>
                        <span className="badge">{group.items.length}</span>
                      </button>
                      {!isCollapsed && (
                        <div className="mi-group-list">
                          {group.items.slice(0, 30).map((ep) => (
                            <button
                              key={ep.id}
                              type="button"
                              className="mi-ep-row"
                              onClick={() =>
                                onOpen(
                                  selection,
                                  component ? { tab: "entrypoints", endpoint: ep.id } : { endpoint: ep.id },
                                )
                              }
                              title={ep.summary ?? ep.path}
                            >
                              <span
                                className="mi-method-tag mono"
                                style={{ color: methodColor(ep.method).fg }}
                              >
                                {ep.method}
                              </span>
                              <div className="mi-ep-body">
                                <RouteTokens path={ep.path} />
                                {ep.summary && <div className="mi-ep-summary">{ep.summary}</div>}
                              </div>
                              <ArrowUpRight size={12} className="mi-conn-chevron" />
                            </button>
                          ))}
                          {group.items.length > 30 && (
                            <button
                              type="button"
                              className="mi-more-row"
                              onClick={() => onOpen(selection, { tab: "entrypoints" })}
                            >
                              +{group.items.length - 30} more in Full API View ↗
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                {(surfaceFilter === "ALL" || surfaceFilter === "JOBS") && jobs.length > 0 && (
                  <div className="mi-section">
                    <div className="mi-section-head">
                      <span className="mi-section-label"><Clock size={11} /> Scheduled Jobs ({jobs.length})</span>
                    </div>
                    <div className="mi-stack">
                      {jobs
                        .filter((j) => !qLower || j.name.toLowerCase().includes(qLower) || (j.summary?.toLowerCase().includes(qLower) ?? false))
                        .map((j) => (
                          <button key={j.id} type="button" className="mi-conn-row" onClick={() => onOpen(selection, { tab: "entrypoints", endpoint: j.id })}>
                            <div className="mi-conn-main">
                              <span className="mi-conn-icon"><Clock size={13} /></span>
                              <span className="mi-conn-name">{j.name}</span>
                              {j.schedule && <span className="badge amber mono">{j.schedule}</span>}
                              <ArrowUpRight size={12} className="mi-conn-chevron" />
                            </div>
                            {j.summary && <div className="mi-conn-note">{j.summary}</div>}
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                {(surfaceFilter === "ALL" || surfaceFilter === "SUBS") && subscriptions.length > 0 && (
                  <div className="mi-section">
                    <div className="mi-section-head">
                      <span className="mi-section-label"><Radio size={11} /> Subscriptions ({subscriptions.length})</span>
                    </div>
                    <div className="mi-stack">
                      {subscriptions
                        .filter((s) => !qLower || s.name.toLowerCase().includes(qLower) || (s.surface?.toLowerCase().includes(qLower) ?? false))
                        .map((s) => (
                          <button key={s.id} type="button" className="mi-conn-row" onClick={() => onOpen(selection, { tab: "entrypoints", endpoint: s.id })}>
                            <div className="mi-conn-main">
                              <span className="mi-conn-icon"><Radio size={13} /></span>
                              <span className="mi-conn-name">{s.name}</span>
                              <ArrowUpRight size={12} className="mi-conn-chevron" />
                            </div>
                            {(s.surface || s.summary) && <div className="mi-conn-note">{s.surface ?? s.summary}</div>}
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                {(surfaceFilter === "ALL" || surfaceFilter === "SCREENS") && screens.length > 0 && (
                  <div className="mi-section">
                    <div className="mi-section-head">
                      <span className="mi-section-label"><Smartphone size={11} /> Screens ({screens.length})</span>
                    </div>
                    <div className="mi-stack">
                      {screens
                        .filter((s) => !qLower || s.name.toLowerCase().includes(qLower) || (s.route?.toLowerCase().includes(qLower) ?? false))
                        .map((s) => (
                          <button key={s.id} type="button" className="mi-conn-row" onClick={() => onOpen(selection, { tab: "screens" })}>
                            <div className="mi-conn-main">
                              <span className="mi-conn-icon"><Smartphone size={13} /></span>
                              <span className="mi-conn-name">{s.name}</span>
                              {s.route && <span className="badge mono">{s.route}</span>}
                              <ArrowUpRight size={12} className="mi-conn-chevron" />
                            </div>
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                {!loading && filteredEndpointGroups.length === 0 && surfaceFilter !== "JOBS" && surfaceFilter !== "SUBS" && surfaceFilter !== "SCREENS" && (
                  <div className="mi-empty">No matching entrypoints found.</div>
                )}
              </>
            )}

            {store && (
              <>
                <div className="mi-search-wrap">
                  <Search size={13} className="mi-search-icon" />
                  <input
                    type="text"
                    className="mi-search-input"
                    placeholder={`Filter ${records.length} tables…`}
                    value={surfaceQuery}
                    onChange={(e) => setSurfaceQuery(e.target.value)}
                  />
                  {surfaceQuery && (
                    <button type="button" className="mi-search-clear" onClick={() => setSurfaceQuery("")} aria-label="Clear filter">
                      <X size={12} />
                    </button>
                  )}
                </div>
                <div className="mi-stack">
                  {filteredRecords.map((r) => (
                    <button
                      key={r.id || r.table}
                      type="button"
                      className="mi-conn-row"
                      onClick={() => onOpen(store.id, { table: r.table })}
                    >
                      <div className="mi-conn-main">
                        <span className="mi-conn-icon"><Table2 size={13} /></span>
                        <span className="mi-conn-name mono">{r.table}</span>
                        <span className="badge teal">{r.field_count} cols</span>
                        <ArrowUpRight size={12} className="mi-conn-chevron" />
                      </div>
                      {r.summary && <div className="mi-conn-note">{r.summary}</div>}
                    </button>
                  ))}
                  {filteredRecords.length === 0 && <div className="mi-empty">No matching tables.</div>}
                </div>
              </>
            )}

            {topic && (
              <>
                <div className="mi-search-wrap">
                  <Search size={13} className="mi-search-icon" />
                  <input
                    type="text"
                    className="mi-search-input"
                    placeholder={`Filter ${messages.length} messages…`}
                    value={surfaceQuery}
                    onChange={(e) => setSurfaceQuery(e.target.value)}
                  />
                </div>
                <div className="mi-stack">
                  {filteredMessages.map((m) => (
                    <button
                      key={m.id || m.name}
                      type="button"
                      className="mi-conn-row"
                      onClick={() => onOpen(topic.id)}
                    >
                      <div className="mi-conn-main">
                        <span className="mi-conn-icon"><Zap size={13} /></span>
                        <span className="mi-conn-name">{m.name}</span>
                        {m.field_count > 0 && <span className="badge violet">{m.field_count} fields</span>}
                        <ArrowUpRight size={12} className="mi-conn-chevron" />
                      </div>
                      {(m.summary || m.surface) && <div className="mi-conn-note">{m.summary ?? m.surface}</div>}
                    </button>
                  ))}
                  {filteredMessages.length === 0 && <div className="mi-empty">No matching messages.</div>}
                </div>
              </>
            )}

            {directSys && (
              <div className="mi-stack">
                {sysChildren.map((c) => (
                  <button key={c.id} type="button" className="mi-conn-row" onClick={() => onSelect(c.id)}>
                    <div className="mi-conn-main">
                      <span className="mi-conn-icon">
                        <SmallKindIcon id={c.id} kind={c.component_kind ?? c.kind} size={13} />
                      </span>
                      <span className="mi-conn-name">{c.name}</span>
                      <span className={`badge ${c.kind === "store" ? "teal" : c.kind === "topic" ? "violet" : ""}`}>
                        {c.component_kind ?? c.kind}
                      </span>
                      <ChevronRight size={13} className="mi-conn-chevron" />
                    </div>
                    {c.summary && <div className="mi-conn-note">{c.summary}</div>}
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {/* CONNECTIONS TAB */}
        {!isConnection && tab === "connections" && (
          <>
            {links.length > 6 && (
              <div className="mi-search-wrap">
                <Search size={13} className="mi-search-icon" />
                <input
                  type="text"
                  className="mi-search-input"
                  placeholder={`Filter ${links.length} connections…`}
                  value={connQuery}
                  onChange={(e) => setConnQuery(e.target.value)}
                />
                {connQuery && (
                  <button type="button" className="mi-search-clear" onClick={() => setConnQuery("")} aria-label="Clear filter">
                    <X size={12} />
                  </button>
                )}
              </div>
            )}

            <div className="mi-filter-pills">
              <button
                type="button"
                className={`mi-pill-btn ${connDir === "all" ? "active" : ""}`}
                onClick={() => setConnDir("all")}
              >
                All <span>{links.length}</span>
              </button>
              <button
                type="button"
                className={`mi-pill-btn ${connDir === "in" ? "active" : ""}`}
                onClick={() => setConnDir("in")}
              >
                <ArrowDownLeft size={11} /> Incoming <span>{incomingLinks.length}</span>
              </button>
              <button
                type="button"
                className={`mi-pill-btn ${connDir === "out" ? "active" : ""}`}
                onClick={() => setConnDir("out")}
              >
                <ArrowUpRight size={11} /> Outgoing <span>{outgoingLinks.length}</span>
              </button>
            </div>

            {filteredIncoming.length > 0 && (
              <div className="mi-dir-group">
                <div className="mi-dir-label">
                  <ArrowDownLeft size={12} /> Incoming ({filteredIncoming.length})
                </div>
                <div className="mi-stack">
                  {filteredIncoming.map((item, i) => renderConnectionRow(item, `in-${i}`))}
                </div>
              </div>
            )}

            {filteredOutgoing.length > 0 && (
              <div className="mi-dir-group">
                <div className="mi-dir-label">
                  <ArrowUpRight size={12} /> Outgoing ({filteredOutgoing.length})
                </div>
                <div className="mi-stack">
                  {filteredOutgoing.map((item, i) => renderConnectionRow(item, `out-${i}`))}
                </div>
              </div>
            )}

            {filteredIncoming.length === 0 && filteredOutgoing.length === 0 && (
              <div className="mi-empty">No matching connections.</div>
            )}
          </>
        )}

        {/* FINDINGS TAB */}
        {!isConnection && tab === "findings" && (
          <div className="mi-stack">
            {findings.map((f) => {
              const isError = f.severity === "error" || f.blocking;
              return (
                <div key={f.id} className={`mi-finding-card ${isError ? "blocking" : "warning"}`}>
                  <div className="mi-finding-head">
                    <span className={`badge ${isError ? "rose" : "amber"}`}>
                      {isError ? <ShieldAlert size={11} /> : <AlertTriangle size={11} />}
                      {isError ? "error" : f.severity}
                    </span>
                    <span className="mi-finding-code mono">{f.code}</span>
                  </div>
                  <div className="mi-finding-msg">{f.message}</div>
                </div>
              );
            })}
            {findings.length === 0 && !loading && (
              <div className="mi-empty">No findings recorded for this entity.</div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
