import { useEffect, useMemo, useRef, useState } from "react";
import type { MapGraph, MapView } from "@groundwork/schema";
import { fetchMap } from "../api";
import type { AppRoute, EntityNavOptions } from "../router";
import { getMapFetchExpandIds } from "../utils/mapFocus";
import { canonicalPairKey } from "../utils/mapEdges";
import { systemChildCount } from "../utils/mapGrouping";
import { MapInspector } from "./MapInspector";
import { SystemMapCanvas } from "./SystemMapCanvas";

type MapRoute = Extract<AppRoute, { kind: "map" }>;
const MAX_EXPANDED = 100;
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
  const [expandedEdgePairs, setExpandedEdgePairs] = useState<ReadonlySet<string>>(EMPTY_EXPANDED);
  const [lookup, setLookup] = useState(() => select && !isOverviewItem(undefined, select) ? select : undefined);
  const [inspectorHistory, setInspectorHistory] = useState<readonly string[]>([]);
  const viewRef = useRef<MapView | undefined>(undefined);
  const selectRef = useRef(select);
  selectRef.current = select;

  const expand = useMemo(() => getMapFetchExpandIds(focus, expanded), [expanded, focus]);
  const scope = useMemo(() => ({ expand, lookup }), [expand, lookup]);

  useEffect(() => {
    if (!select || isOverviewItem(view?.graph, select)) {
      setLookup(undefined);
      return;
    }
    const owner = owningSystem(view?.graph, select);
    if (owner && expand.includes(owner)) {
      setLookup(undefined);
      return;
    }
    // Keep an unresolved direct link until the background index can resolve its owner.
    setLookup(select);
  }, [select, view?.graph, expand]);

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
  const clearSelection = () => {
    setInspectorHistory([]);
    onNavigate({ ...route, select: undefined }, true);
  };
  const selectItemFromCanvas = (id: string) => {
    setInspectorHistory([]);
    onNavigate({ ...route, select: id });
  };
  const selectItemFromInspector = (id: string) => {
    if (select && id !== select) {
      setInspectorHistory((prev) => [...prev.slice(-19), select]);
    }
    onNavigate({ ...route, select: id });
  };
  const goBackInspector = () => {
    const prev = inspectorHistory.at(-1);
    if (!prev) return;
    setInspectorHistory((stack) => stack.slice(0, -1));
    onNavigate({ ...route, select: prev });
  };
  const toggleExpand = (id: string) =>
    setExpanded((current) => {
      if (!current.has(id)) return addExpansion(current, id);
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  const toggleFocus = (id: string) =>
    onNavigate({ ...route, focus: focus === id ? undefined : id });
  const toggleExpandEdgePair = (pairKey: string) =>
    setExpandedEdgePairs((current) => {
      const next = new Set(current);
      if (next.has(pairKey)) next.delete(pairKey);
      else next.add(pairKey);
      return next;
    });

  const selectedEdgePairKey = (() => {
    if (!select?.startsWith("edge:")) return null;
    const [from, to] = select.slice(5).split("|");
    return from && to ? canonicalPairKey(from, to) : null;
  })();

  const inspector = select ? (
    <MapInspector
      workspace={ws}
      project={project}
      selection={select}
      graph={graph}
      revision={view.revision}
      canGoBack={inspectorHistory.length > 0}
      isFocusedSystem={focus === select}
      isExpandedSystem={expanded.has(select)}
      isExpandedEdgePair={Boolean(selectedEdgePairKey && expandedEdgePairs.has(selectedEdgePairKey))}
      onGoBack={goBackInspector}
      onClose={clearSelection}
      onSelect={selectItemFromInspector}
      onOpen={onOpenEntity}
      onToggleFocusSystem={toggleFocus}
      onToggleExpandSystem={toggleExpand}
      onToggleExpandEdgePair={(from, to) => {
        toggleExpandEdgePair(canonicalPairKey(from, to));
        clearSelection();
      }}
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
        onSelect={selectItemFromCanvas}
        onClearSelection={clearSelection}
        focusedSystemId={focus ?? null}
        onFocusSystem={id => onNavigate({ ...route, focus: id ?? undefined })}
        onOpenFullView={onOpenEntity}
        expandedSystems={expanded}
        onToggleExpand={toggleExpand}
        onExpandAll={expandAll.length > 0 ? (ids) => setExpanded(new Set((ids ?? expandAll.map(s => s.id)).slice(0, MAX_EXPANDED))) : undefined}
        onCollapseAll={() => setExpanded(EMPTY_EXPANDED)}
        expandedEdgePairs={expandedEdgePairs}
        onToggleExpandEdgePair={toggleExpandEdgePair}
        onSetExpandedEdgePairs={setExpandedEdgePairs}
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
