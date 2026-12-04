import { ArrowUpRight, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MapComponent, MapEdge, MapGraph, MapView } from "@groundwork/schema";
import { fetchMap, fetchMapEntity } from "../api";
import type { AppRoute, EntityNavOptions } from "../router";
import { computeSystemGrouping, systemChildCount } from "../utils/mapGrouping";
import { SystemMapCanvas } from "./SystemMapCanvas";

type MapRoute = Extract<AppRoute, { kind: "map" }>;
const MAX_EXPANDED = 12;
const EMPTY_EXPANDED = new Set<string>();

function addExpansion(current: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const others = [...current].filter(item => item !== id);
  return new Set([...others.slice(-(MAX_EXPANDED - 1)), id]);
}

function sameId(left: string, right: string, prefix: string): boolean {
  const unqualify = (value: string) => value.startsWith(prefix) ? value.slice(prefix.length) : value;
  return unqualify(left) === unqualify(right);
}

function owningSystem(graph: MapGraph | undefined, id: string): string | undefined {
  return graph?.systems.find(s =>
    s.components.some(c => c.id === id) || s.stores.some(store => store.id === id) || s.topics.some(t => t.id === id),
  )?.id;
}

function isOverviewItem(graph: MapGraph | undefined, id: string): boolean {
  return id.startsWith("edge:") || id.startsWith("domain:") || id.startsWith("unit:") ||
    Boolean(graph?.systems.some(s => s.id === id) || graph?.externals.some(e => e.id === id) ||
      graph?.unassigned_stores.some(s => s.id === id) || graph?.unassigned_topics.some(t => t.id === id));
}

interface Props {
  route: MapRoute;
  project?: string;
  onNavigate: (route: MapRoute, replace?: boolean) => void;
  onOpenEntity: (id: string, opts?: EntityNavOptions) => void;
}

export function MapWorkspace({ route, project, onNavigate, onOpenEntity }: Props) {
  const { ws, select, focus } = route;
  const [view, setView] = useState<MapView>();
  const [loadError, setLoadError] = useState<string>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(EMPTY_EXPANDED);
  const [lookup, setLookup] = useState(() => select && !isOverviewItem(undefined, select) ? select : undefined);
  const viewRef = useRef<MapView | undefined>(undefined);
  const selectRef = useRef(select);
  selectRef.current = select;

  const expand = useMemo(() => focus ? [focus] : [...expanded], [expanded, focus]);
  const scope = useMemo(() => ({ expand, lookup }), [expand, lookup]);

  useEffect(() => {
    if (!select || isOverviewItem(view?.graph, select)) {
      setLookup(undefined);
      return;
    }
    const owner = owningSystem(view?.graph, select);
    if (owner && (expanded.has(owner) || owner === focus)) {
      setLookup(undefined);
      return;
    }
    // Keep an unresolved direct link until the background index can resolve its owner.
    setLookup(select);
  }, [select, view?.graph, focus, expanded]);

  useEffect(() => {
    let flight: AbortController | undefined;
    let closed = false;
    let connected = false;
    const load = () => {
      flight?.abort();
      const request = new AbortController();
      flight = request;
      void fetchMap(ws, project, scope.expand, scope.lookup, request.signal).then(result => {
        if (closed || request.signal.aborted) return;
        const previous = viewRef.current;
        const next = previous?.graph_version === result.graph_version ? { ...result, graph: previous.graph } : result;
        viewRef.current = next;
        setView(next);
        setLoadError(undefined);
        if (result.selected_system && selectRef.current === scope.lookup && !scope.expand.includes(result.selected_system)) {
          const owner = result.selected_system;
          setExpanded(current => addExpansion(current, owner));
        }
      }).catch(error => {
        if (!closed && !request.signal.aborted) setLoadError(error instanceof Error ? error.message : String(error));
      });
    };
    const events = new EventSource("/api/events");
    events.onmessage = event => {
      try {
        const message = JSON.parse(event.data) as {
          type: string; workspace?: string; project?: string | null; revision?: number | null;
          overview_version?: string; status?: string;
        };
        if (message.type !== "map.index" || !message.workspace || !sameId(message.workspace, ws, "workspace:")) return;
        if (!sameId(message.project ?? "", project ?? "", "project:")) return;
        if (viewRef.current?.status === "ready" && message.status === "ready" &&
            viewRef.current.graph_version === message.overview_version && !scope.expand.length && !scope.lookup) return;
        load();
      } catch {
        // Ignore malformed live-reload events.
      }
    };
    events.onopen = () => {
      // If the connection was interrupted, the latest committed revision may have changed.
      if (connected) load();
      connected = true;
    };
    const poll = window.setInterval(() => {
      if (!viewRef.current || viewRef.current.status === "indexing") load();
    }, 2_000);
    load();
    return () => {
      closed = true;
      flight?.abort();
      events.close();
      window.clearInterval(poll);
    };
  }, [ws, project, scope]);

  if (!view) return <div className="map-working" role="status">{loadError ?? "Loading system map…"}</div>;
  const graph = view.graph;
  const clearSelection = () => onNavigate({ ...route, select: undefined }, true);
  const selectItem = (id: string) => onNavigate({ ...route, select: id });
  const inspector = select ? (
    <MapInspector
      key={select}
      workspace={ws}
      project={project}
      selection={select}
      graph={graph}
      revision={view.revision}
      onClose={clearSelection}
      onSelect={selectItem}
      onOpen={onOpenEntity}
    />
  ) : null;
  const expandAll = graph.systems.filter(s => systemChildCount(s) > 0);
  const scopeNotice = expanded.size >= MAX_EXPANDED;

  return (
    <>
      <SystemMapCanvas
        domains={graph.domains}
        systems={graph.systems}
        externals={graph.externals}
        unassignedStores={graph.unassigned_stores}
        unassignedTopics={graph.unassigned_topics}
        edges={graph.edges}
        selectedId={select ?? null}
        onSelect={selectItem}
        onClearSelection={clearSelection}
        focusedSystemId={focus ?? null}
        onFocusSystem={id => onNavigate({ ...route, focus: id ?? undefined })}
        onOpenFullView={onOpenEntity}
        expandedSystems={expanded}
        onToggleExpand={id => setExpanded(current => {
          if (!current.has(id)) return addExpansion(current, id);
          const next = new Set(current);
          next.delete(id);
          return next;
        })}
        onExpandAll={expandAll.length <= MAX_EXPANDED ? () => setExpanded(new Set(expandAll.map(s => s.id))) : undefined}
        onCollapseAll={() => setExpanded(EMPTY_EXPANDED)}
        fullscreenSide={inspector}
        toolbarExtra={
          view.status === "ready" && !loadError
            ? scopeNotice && <span className="map-status" title="Older systems collapse as you expand others.">Showing up to {MAX_EXPANDED} expanded systems</span>
            : <span className="map-status" role="status" title={view.message ?? loadError}>
                {view.status === "indexing" ? "Indexing workspace…" : view.revision ? "Index update failed · showing last map" : "Workspace index unavailable"}
              </span>
        }
      />
      {inspector}
    </>
  );
}

interface InspectorProps {
  workspace: string;
  project?: string;
  selection: string;
  graph: MapGraph;
  revision: number | null;
  onClose: () => void;
  onSelect: (id: string) => void;
  onOpen: (id: string, opts?: EntityNavOptions) => void;
}

function edgeSummary(edge: MapEdge) {
  return edge.count && edge.count > 1 ? `${edge.kind} × ${edge.count}` : edge.label ?? edge.kind;
}

function MapInspector({ workspace, project, selection, graph, revision, onClose, onSelect, onOpen }: InspectorProps) {
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof fetchMapEntity>>>();
  const [error, setError] = useState<string>();
  const domain = selection.startsWith("domain:");
  const connection = selection.startsWith("edge:");
  const unit = selection.startsWith("unit:");
  const indexedEntity = !domain && !connection && !unit;
  useEffect(() => {
    if (!indexedEntity || revision === null) return;
    const controller = new AbortController();
    fetchMapEntity(workspace, project, selection, controller.signal).then(setDetail, err => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [workspace, project, selection, indexedEntity, revision]);

  const parentId = owningSystem(graph, selection) ?? selection;
  const parent = graph.systems.find(s => s.id === parentId);
  const component: MapComponent | undefined = parent?.components.find(c => c.id === selection);
  const store = parent?.stores.find(s => s.id === selection) ?? graph.unassigned_stores.find(s => s.id === selection);
  const topic = parent?.topics.find(t => t.id === selection) ?? graph.unassigned_topics.find(t => t.id === selection);
  const unitMembers = unit ? graph.systems.flatMap(system => {
    if (!selection.startsWith(`unit:${system.id}:`)) return [];
    const group = computeSystemGrouping(system, graph.edges).units.find(item => item.id === selection);
    return system.components.filter(c => group?.componentIds.includes(c.id));
  }) : [];
  const external = graph.externals.find(e => e.id === selection);
  const domainInfo = domain ? graph.domains?.find(d => d.id === selection) : undefined;
  const domainDescendants = (rootId: string): Set<string> => {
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
  const selectedDomainIds = domain ? domainDescendants(selection) : new Set<string>();
  const childDomains = domain ? (graph.domains ?? []).filter(d => d.parent === selection) : [];
  const parentDomain = domainInfo?.parent ? graph.domains?.find(d => d.id === domainInfo.parent) : undefined;
  const [from, to, kind] = connection ? selection.slice(5).split("|") : [];
  const title = domain ? (domainInfo?.name ?? selection.slice("domain:".length).replaceAll("-", " "))
    : unit ? selection.split(":").at(-1)?.replaceAll("-", " ")
    : connection ? "Connection details"
    : detail?.name ?? component?.component.name ?? store?.name ?? topic?.name ?? external?.external.name
      ?? (parent?.id === selection ? parent.system.name : selection);
  const domainSystems = domain ? graph.systems.filter(s => selectedDomainIds.has(s.system.domain ?? "domain:general")) : [];
  const matches = (id: string | undefined, system: string | undefined, target: string | undefined) => {
    if (!target) return false;
    if (id === target || system === target) return true;
    if (!target.startsWith("domain:")) return false;
    const desc = domainDescendants(target);
    return graph.systems.some(s => s.id === system && desc.has(s.system.domain ?? "domain:general"));
  };
  const links = connection
    ? graph.edges.filter(e => e.kind === kind && matches(e.from, e.from_system, from) && matches(e.to, e.to_system, to))
    : domain
      ? graph.edges.filter(e => {
          const fromIn = matches(e.from, e.from_system, selection);
          const toIn = matches(e.to, e.to_system, selection);
          return fromIn !== toIn;
        })
      : graph.edges.filter(e => e.from === selection || e.to === selection);
  const summary = domainInfo?.purpose ?? detail?.summary ?? component?.component.does ?? store?.notes ?? external?.external.summary
    ?? (parent?.id === selection ? parent.system.purpose : undefined);
  const labels = new Map([
    ...(graph.domains ?? []).map(d => [d.id, d.name] as const),
    ...graph.systems.flatMap(s => [
      [s.id, s.system.name] as const,
      ...s.components.map(c => [c.id, c.component.name] as const),
      ...s.stores.map(s => [s.id, s.name] as const),
      ...s.topics.map(t => [t.id, t.name] as const),
    ]),
    ...graph.externals.map(e => [e.id, e.external.name] as const),
  ]);

  return (
    <aside className="inspector" aria-label="Map inspector">
      <div className="inspector-header">
        <div><div className="mono">{selection}</div><strong>{title}</strong></div>
        <button className="icon-btn" onClick={onClose} title="Close inspector"><X size={16} /></button>
      </div>
      <div className="inspector-body">
        {summary && <p>{summary}</p>}
        {indexedEntity && (
          <div className="map-inspector-actions">
            <button type="button" className="secondary-btn" onClick={() => onOpen(selection)}>
              Open full view <ArrowUpRight size={14} />
            </button>
            {component && (
              <button type="button" className="secondary-btn" onClick={() => onOpen(selection, { tab: "entrypoints" })}>
                Entrypoints
              </button>
            )}
          </div>
        )}
        {error && !summary && <p className="map-status" role="status">{error}</p>}
        {(component || store || topic || Boolean(detail?.gaps)) && (
          <div className="map-inspector-metrics">
            {component && <span>{component.api_count} APIs · {component.handler_count} handlers</span>}
            {store && <span>{store.table_count} modelled tables</span>}
            {topic && <span>{topic.message_count} messages</span>}
            {Boolean(detail?.gaps) && <span>{detail?.gaps} quality findings</span>}
          </div>
        )}
        {unitMembers.length > 0 && (
          <div className="section-card">
            <div className="section-title">Components</div>
            {unitMembers.map(c => <button key={c.id} className="icon-btn" onClick={() => onSelect(c.id)}>{c.component.name}</button>)}
          </div>
        )}
        {parentDomain && (
          <div className="section-card">
            <div className="section-title">Parent Domain</div>
            <button className="icon-btn" onClick={() => onSelect(parentDomain.id)}>{parentDomain.name}</button>
          </div>
        )}
        {childDomains.length > 0 && (
          <div className="section-card">
            <div className="section-title">Sub-domains</div>
            {childDomains.map(d => <button key={d.id} className="icon-btn" onClick={() => onSelect(d.id)}>{d.name}</button>)}
          </div>
        )}
        {domainSystems.length > 0 && (
          <div className="section-card">
            <div className="section-title">Systems</div>
            {domainSystems.map(s => <button key={s.id} className="icon-btn" onClick={() => onSelect(s.id)}>{s.system.name}</button>)}
          </div>
        )}
        {links.length > 0 && (
          <div className="section-card">
            <div className="section-title">Relationships</div>
            {links.slice(0, 40).map((edge, i) => {
              const isIncoming = domain ? matches(edge.to, edge.to_system, selection) : edge.to === selection;
              const direction = isIncoming ? "From" : "To";
              const other = isIncoming ? edge.from : edge.to;
              return <div key={i} className="map-inspector-edge">
                <div>
                  {connection && <><button className="icon-btn" onClick={() => onSelect(edge.from)}>{labels.get(edge.from) ?? edge.from}</button> → </>}
                  {!connection && <span className="map-status">{direction} </span>}
                  <button className="icon-btn" onClick={() => onSelect(other)}>{labels.get(other) ?? other}</button>
                </div>
                <span className="map-status">{edgeSummary(edge)}</span>
              </div>;
            })}
            {links.length > 40 && <p className="map-status">Showing 40 of {links.length} relationships</p>}
          </div>
        )}
      </div>
    </aside>
  );
}
