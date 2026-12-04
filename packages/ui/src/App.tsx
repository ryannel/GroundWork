import { AlertTriangle, FileCode2, GitBranch, Map as MapIcon, Search } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { SearchHit } from "./components/CommandPalette";
import { IndexedCommandPalette } from "./components/IndexedCommandPalette";
import { MapWorkspace } from "./components/MapWorkspace";
import { SystemMapCanvas } from "./components/SystemMapCanvas";
import { ThemeToggle } from "./components/shared/ThemeToggle";
import { WorkspaceLanding } from "./components/WorkspaceLanding";
import { fetchSpace, fetchWorkspaces, IS_STATIC_DEMO } from "./api";
import { LinkContext } from "./LinkContext";
import {
  buildHref,
  getCurrentHref,
  getCurrentRoute,
  isModifiedClick,
  parseRoute,
  pushRawHref,
  pushRoute,
  type AppRoute,
  type EntityNavOptions,
} from "./router";
import type { SpacePayload, WorkspaceSummary } from "./types";

const CommandPalette = lazy(() => import("./components/CommandPalette").then(module => ({ default: module.CommandPalette })));
const EntityDetailPage = lazy(() => import("./components/EntityDetailPage").then(module => ({ default: module.EntityDetailPage })));
const FlowsView = lazy(() => import("./components/FlowsView").then(module => ({ default: module.FlowsView })));
const IndexedGapsView = lazy(() => import("./components/GapsView").then(module => ({ default: module.IndexedGapsView })));
const GapsView = lazy(() => import("./components/GapsView").then(module => ({ default: module.GapsView })));
const InspectorDrawer = lazy(() => import("./components/InspectorDrawer").then(module => ({ default: module.InspectorDrawer })));
const PlanStudio = lazy(() => import("./components/PlanStudio").then(module => ({ default: module.PlanStudio })));

export function App() {
  const [route, setRoute] = useState<AppRoute>(() => getCurrentRoute());
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [loadedSpace, setLoadedSpace] = useState<{ key: string; payload: SpacePayload } | null>(null);
  const [spaceError, setSpaceError] = useState<string>();
  const liveMap = !IS_STATIC_DEMO && route.kind === "map";
  const liveGaps = !IS_STATIC_DEMO && route.kind === "gaps";
  const useLegacySpace = !liveMap && !liveGaps;
  const [expandedSystems, setExpandedSystems] = useState<Set<string>>(new Set());
  const [cmdOpen, setCmdOpen] = useState(false);

  const activeWs = route.kind === "landing" ? null : route.ws;
  const activeProject = route.kind === "landing" ? undefined : route.project;
  const selectedMapId = route.kind === "map" ? route.select ?? null : null;
  const spaceKey = JSON.stringify([activeWs, activeProject]);
  const space = useLegacySpace && loadedSpace?.key === spaceKey ? loadedSpace.payload : null;

  // Listen to native Browser Back / Forward (and hashchange in static demo mode)
  useEffect(() => {
    const onNav = () => setRoute(getCurrentRoute());
    window.addEventListener("popstate", onNav);
    if (IS_STATIC_DEMO) window.addEventListener("hashchange", onNav);
    return () => {
      window.removeEventListener("popstate", onNav);
      if (IS_STATIC_DEMO) window.removeEventListener("hashchange", onNav);
    };
  }, []);

  const navigate = useCallback((next: AppRoute, replace = false) => {
    pushRoute(next, replace);
    setRoute(next);
  }, []);

  const navigateRaw = useCallback((href: string, replace = false) => {
    pushRawHref(href, replace);
    const raw = href.replace(/^#/, "");
    const u = new URL(raw, window.location.origin);
    setRoute(parseRoute(u.pathname, u.search));
  }, []);

  const loadWorkspaces = useCallback(async () => {
    const data = await fetchWorkspaces();
    setWorkspaces(data.workspaces);
  }, []);

  const loadActiveSpace = useCallback(async (wsId: string, projectId?: string, resetExpand = false, signal?: AbortSignal) => {
    try {
      const data = await fetchSpace(wsId, projectId, signal);
      if (signal?.aborted) return;
      setLoadedSpace({ key: JSON.stringify([wsId, projectId]), payload: data });
      setSpaceError(undefined);
      if (resetExpand && IS_STATIC_DEMO) {
        const mapped = data.systems.filter(s => s.system.mapped);
        const totalChildren = mapped.reduce((n, s) => n + s.components.length + s.stores.length + s.topics.length, 0);
        setExpandedSystems(mapped.length > 3 || totalChildren > 10 ? new Set() : new Set(mapped.map(s => s.id)));
      }
    } catch (error) {
      if (!signal?.aborted) setSpaceError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  useEffect(() => {
    if (!activeWs || !useLegacySpace) return;
    const controller = new AbortController();
    setSpaceError(undefined);
    void loadActiveSpace(activeWs, activeProject, true, controller.signal);
    if (IS_STATIC_DEMO) return () => controller.abort();

    const events = new EventSource("/api/events");
    events.onmessage = event => {
      try {
        const message = JSON.parse(event.data) as { type: string; workspace?: string; project?: string | null };
        if (message.type !== "reload" || message.workspace?.replace(/^workspace:/, "") !== activeWs.replace(/^workspace:/, "")) return;
        if (activeProject && message.project?.replace(/^project:/, "") !== activeProject.replace(/^project:/, "")) return;
        void loadActiveSpace(activeWs, activeProject, false, controller.signal);
      } catch {
        // Ignore malformed live-reload events.
      }
    };
    return () => {
      controller.abort();
      events.close();
    };
  }, [activeWs, activeProject, useLegacySpace, loadActiveSpace]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const resolveNavTarget = useCallback(
    (rawId: string): { entityId: string; tab?: string; endpoint?: string; table?: string; handler?: string } => {
      const base = rawId.split("#")[0]!;
      if (!space) return { entityId: base };

      for (const sys of space.systems) {
        if (sys.id === base) return { entityId: sys.id };
        for (const st of sys.stores) {
          if (st.id === base) return { entityId: st.id };
          const rec = (st.records ?? []).find((r) => r.id === base);
          if (rec) {
            return { entityId: st.id, table: rec.table ?? rec.id.replace(/^schema:/, "") };
          }
        }
        for (const top of sys.topics) {
          if (top.id === base || (top.messages ?? []).some((m) => m.id === base)) {
            return { entityId: top.id };
          }
        }
        for (const comp of sys.components) {
          if (comp.id === base) return { entityId: comp.id };
          if (base.startsWith(`screen:${comp.slug}/`)) return { entityId: comp.id };
          for (const iface of comp.contracts.interfaces ?? []) {
            if (iface.id === base) return { entityId: comp.id, tab: "entrypoints" };
            const ep = iface.entries.find((e) => e.id === base);
            if (ep) return { entityId: comp.id, tab: "entrypoints", endpoint: ep.id };
          }
          if ((comp.contracts.schemas ?? []).some((s) => s.id === base)) {
            const refEp = (comp.contracts.interfaces ?? [])
              .flatMap((i) => i.entries)
              .find((e) => e.request === base || e.response === base);
            return { entityId: comp.id, tab: "entrypoints", ...(refEp ? { endpoint: refEp.id } : {}) };
          }
          if (comp.handlers.handlers.some((h) => h.id === base) || (comp.handlers.procedures ?? []).some((p) => p.id === base)) {
            return { entityId: comp.id, tab: "entrypoints", handler: base };
          }
          // Match scanned route / ws_channel surface IDs
          if (base.startsWith("route:") || base.startsWith("ws:")) {
            const matchedSurfaces = space.component_code_info?.[comp.id]?.matched_surfaces ?? [];
            if (matchedSurfaces.some((s) => s.surface_id === base)) {
              return { entityId: comp.id, tab: "entrypoints", endpoint: base };
            }
          }
        }
        for (const iface of sys.stub_contracts?.interfaces ?? []) {
          if (iface.id === base) return { entityId: sys.id };
          const ep = iface.entries.find((e) => e.id === base);
          if (ep) return { entityId: sys.id, endpoint: ep.id };
        }
      }
      for (const ext of space.externals) {
        if (ext.id === base) return { entityId: ext.id };
        for (const iface of ext.contracts.interfaces ?? []) {
          if (iface.id === base) return { entityId: ext.id };
          const ep = iface.entries.find((e) => e.id === base);
          if (ep) return { entityId: ext.id, endpoint: ep.id };
        }
      }
      return { entityId: base };
    },
    [space],
  );

  const openEntity = useCallback(
    (rawId: string, preferred?: string | EntityNavOptions, originPlanIdOrSlug?: string) => {
      if (!activeWs) return;
      const opts: EntityNavOptions = typeof preferred === "string" ? { tab: preferred } : (preferred ?? {});
      const resolved = resolveNavTarget(rawId);
      const explicitPlan = opts.plan ?? originPlanIdOrSlug;
      const currentPlan =
        explicitPlan?.replace(/^plan:/, "") ??
        (route.kind === "entity" ? route.plan : undefined);
      const currentReturnTo =
        explicitPlan && route.kind === "plans"
          ? getCurrentHref()
          : route.kind === "entity"
            ? route.returnTo
            : undefined;
      const currentState = route.kind === "entity" ? route.state : undefined;

      const finalTab = opts.tab ?? resolved.tab;
      const finalEndpoint = opts.endpoint ?? resolved.endpoint;
      const finalTable = opts.table ?? resolved.table;

      navigate({
        kind: "entity",
        ws: activeWs,
        ...(activeProject ? { project: activeProject } : {}),
        entityId: resolved.entityId,
        ...(finalTab ? { tab: finalTab } : {}),
        ...(finalEndpoint ? { endpoint: finalEndpoint } : {}),
        ...(finalTable ? { table: finalTable } : {}),
        ...(opts.dbview ? { dbview: opts.dbview } : {}),
        ...(currentPlan ? { plan: currentPlan } : {}),
        ...(currentState ? { state: currentState } : {}),
        ...(currentReturnTo ? { returnTo: currentReturnTo } : {}),
      });
    },
    [activeWs, activeProject, resolveNavTarget, route, navigate],
  );

  const buildEntityHref = useCallback(
    (rawId: string, tab?: string): string => {
      if (!activeWs) return "/";
      const resolved = resolveNavTarget(rawId);
      const planSlug = route.kind === "entity" ? route.plan : route.kind === "plans" ? route.plan : undefined;
      return buildHref({
        kind: "entity",
        ws: activeWs,
        ...(activeProject ? { project: activeProject } : {}),
        entityId: resolved.entityId,
        ...(tab ?? resolved.tab ? { tab: tab ?? resolved.tab } : {}),
        ...(resolved.endpoint ? { endpoint: resolved.endpoint } : {}),
        ...(resolved.table ? { table: resolved.table } : {}),
        ...(planSlug ? { plan: planSlug } : {}),
      });
    },
    [activeWs, activeProject, resolveNavTarget, route],
  );

  const goBack = useCallback(() => {
    if (window.history.length > 1) {
      window.history.back();
    } else if (activeWs) {
      navigate({ kind: "map", ws: activeWs, ...(activeProject ? { project: activeProject } : {}) });
    } else {
      navigate({ kind: "landing" });
    }
  }, [activeWs, activeProject, navigate]);

  const currentWsMeta = workspaces.find((w) => w.id === activeWs || w.id === `workspace:${activeWs}`);
  const effectiveProject = activeProject ?? (currentWsMeta?.mode === "multi-project" ? currentWsMeta.projects[0] : undefined);
  const planCount = space?.plans.length ?? (currentWsMeta?.mode === "multi-project"
    ? currentWsMeta.project_summaries?.find(p => p.id === effectiveProject)?.plans_count
    : currentWsMeta?.plans_count);

  const activePlan = useMemo(() => {
    if (!space || space.plans.length === 0) return null;
    if (route.kind === "plans" && route.plan) {
      return space.plans.find((p) => p.slug === route.plan || p.id === route.plan) ?? space.plans[0]!;
    }
    return space.plans[0]!;
  }, [space, route]);

  const originPlan = useMemo(() => {
    if (!space || route.kind !== "entity" || !route.plan) return undefined;
    return space.plans.find((p) => p.slug === route.plan || p.id === route.plan || p.id === `plan:${route.plan}`);
  }, [space, route]);

  const handleSearchSelect = (hit: SearchHit) => {
    if (!activeWs) return;
    if (hit.kind === "plan") {
      navigate({
        kind: "plans",
        ws: activeWs,
        ...(activeProject ? { project: activeProject } : {}),
        plan: hit.id.replace(/^plan:/, ""),
      });
      return;
    }
    openEntity(hit.targetNodeId, hit.navOptions);
  };

  const navLink = (target: AppRoute, active: boolean, children: React.ReactNode, className = "nav-tab") => {
    const href = buildHref(target);
    return (
      <a
        href={href}
        className={`${className} ${active ? "active" : ""}`}
        style={{ textDecoration: "none" }}
        onClick={(e) => {
          if (isModifiedClick(e)) return;
          e.preventDefault();
          navigate(target);
        }}
      >
        {children}
      </a>
    );
  };

  return (
    <LinkContext.Provider value={buildEntityHref}>
      <div className="app-shell">
        <header className="topbar">
          <div className="topbar-left">
            <a
              href={buildHref({ kind: "landing" })}
              className="brand"
              style={{ textDecoration: "none", color: "inherit" }}
              onClick={(e) => {
                if (isModifiedClick(e)) return;
                e.preventDefault();
                navigate({ kind: "landing" });
                loadWorkspaces();
              }}
              title="All Workspaces"
            >
              <span className="brand-mark">G</span>
              <span className="brand-wordmark">Groundwork</span>
            </a>

            {activeWs && (
              <>
                <span className="topbar-slash" aria-hidden="true">/</span>
                <select
                  className="select"
                  aria-label="Workspace"
                  value={currentWsMeta?.id ?? activeWs}
                  onChange={(e) => {
                    if (e.target.value === "__all__") {
                      navigate({ kind: "landing" });
                      loadWorkspaces();
                      return;
                    }
                    const nextWs = workspaces.find((w) => w.id === e.target.value);
                    const nextProj = nextWs?.mode === "multi-project" ? nextWs.projects[0] : undefined;
                    navigate({ kind: "map", ws: e.target.value, ...(nextProj ? { project: nextProj } : {}) });
                  }}
                >
                  {workspaces.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                  <option value="__all__">All workspaces…</option>
                </select>

                {currentWsMeta?.mode === "multi-project" && (
                  <select
                    className="select"
                    aria-label="Project"
                    value={activeProject ?? ""}
                    onChange={(e) => navigate({ kind: "map", ws: activeWs, project: e.target.value })}
                  >
                    {currentWsMeta.projects.map((p) => (
                      <option key={p} value={p}>
                        {p.replace(/^project:/, "")}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}
          </div>

          {activeWs && (() => {
            const fmtCount = (n: number | undefined) => {
              if (!n || n <= 0) return null;
              const label = n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n);
              return <span className="nav-tab-count">{label}</span>;
            };
            return (
              <nav className="nav-tabs" aria-label="Primary">
                {navLink(
                  { kind: "map", ws: activeWs, ...(activeProject ? { project: activeProject } : {}) },
                  route.kind === "map" || route.kind === "entity",
                  <><MapIcon size={13} /> System Map</>,
                )}
                {navLink(
                  { kind: "flows", ws: activeWs, ...(activeProject ? { project: activeProject } : {}) },
                  route.kind === "flows",
                  <><GitBranch size={13} /> Flows {fmtCount(space?.flows.length)}</>,
                )}
                {navLink(
                  {
                    kind: "plans",
                    ws: activeWs,
                    ...(activeProject ? { project: activeProject } : {}),
                    ...(space?.plans[0] ? { plan: space.plans[0].slug } : {}),
                  },
                  route.kind === "plans",
                  <><FileCode2 size={13} /> Plans {fmtCount(planCount)}</>,
                )}
                {navLink(
                  { kind: "gaps", ws: activeWs, ...(activeProject ? { project: activeProject } : {}) },
                  route.kind === "gaps",
                  <><AlertTriangle size={13} /> Gaps {fmtCount(space?.gaps.length)}</>,
                )}
              </nav>
            );
          })()}

          <div className="topbar-right">
            {activeWs && (
              <button className="cmd-btn" onClick={() => setCmdOpen(true)} title="Command Palette (⌘K)">
                <Search size={13} />
                <span className="cmd-btn-label">Search…</span>
                <kbd>⌘K</kbd>
              </button>
            )}
            <ThemeToggle />
          </div>
        </header>

        <main className="main-area">
          <Suspense fallback={<div className="map-working" role="status">Loading view…</div>}>
          {route.kind === "landing" ? (
            <WorkspaceLanding
              workspaces={workspaces}
              onOpen={(wsId, projId) =>
                navigate({ kind: "map", ws: wsId, ...(projId ? { project: projId } : {}) })
              }
              onOpenPlans={(wsId, projId) =>
                navigate({ kind: "plans", ws: wsId, ...(projId ? { project: projId } : {}) })
              }
            />
          ) : route.kind === "map" && liveMap ? (
            <MapWorkspace key={JSON.stringify([route.ws, effectiveProject])} route={route} project={effectiveProject}
              onNavigate={navigate} onOpenEntity={openEntity} />
          ) : route.kind === "gaps" && liveGaps ? (
            <IndexedGapsView key={spaceKey} workspace={route.ws} project={effectiveProject} onOpenEntity={openEntity} />
          ) : !space ? (
            <div className="map-working" role="status">{spaceError ?? "Loading workspace…"}</div>
          ) : route.kind === "entity" ? (
            <EntityDetailPage
              space={space}
              entityId={route.entityId}
              initialTab={route.tab}
              initialEndpoint={route.endpoint}
              initialHandler={route.handler}
              initialTable={route.table}
              initialDbView={route.dbview}
              fromPlan={originPlan}
              stateMode={route.state ?? "proposed"}
              onRoutePatch={(patch) => {
                navigate({ ...route, ...patch }, false);
              }}
              onBack={goBack}
              onBackToPlan={
                originPlan
                  ? () => {
                      if (route.returnTo) {
                        navigateRaw(route.returnTo);
                      } else {
                        navigate({
                          kind: "plans",
                          ws: route.ws,
                          ...(route.project ? { project: route.project } : {}),
                          plan: originPlan.slug,
                        });
                      }
                    }
                  : undefined
              }
              onOpenEntity={(id, t) => openEntity(id, t, route.plan)}
              onOpenMap={(selId) =>
                navigate({
                  kind: "map",
                  ws: route.ws,
                  ...(route.project ? { project: route.project } : {}),
                  ...(selId ? { select: selId } : {}),
                })
              }
            />
          ) : route.kind === "map" ? (() => {
            const inspectorNode = (
              <InspectorDrawer
                space={space}
                selectedId={selectedMapId}
                onClose={() =>
                  navigate(
                    {
                      kind: "map",
                      ws: route.ws,
                      ...(route.project ? { project: route.project } : {}),
                      ...(route.focus ? { focus: route.focus } : {}),
                    },
                    true,
                  )
                }
                onSelect={(id) => {
                  navigate({ ...route, select: id }, false);
                  const parentSys = space.systems.find(
                    (s) =>
                      s.components.some((c) => c.id === id) ||
                      s.stores.some((st) => st.id === id) ||
                      s.topics.some((t) => t.id === id),
                  );
                  if (parentSys) setExpandedSystems((prev) => new Set([...prev, parentSys.id]));
                }}
                onOpenFullView={(id, t) => openEntity(id, t)}
              />
            );
            return (
              <>
                <SystemMapCanvas
                  domains={space.domains}
                  systems={space.systems}
                  externals={space.externals}
                  unassignedStores={space.unassigned_stores}
                  unassignedTopics={space.unassigned_topics}
                  edges={space.edges}
                  evidence={space.evidence}
                  componentCodeInfo={space.component_code_info}
                  selectedId={selectedMapId}
                  onSelect={(id) => navigate({ ...route, select: id }, false)}
                  onClearSelection={() =>
                    navigate(
                      {
                        kind: "map",
                        ws: route.ws,
                        ...(route.project ? { project: route.project } : {}),
                        ...(route.focus ? { focus: route.focus } : {}),
                      },
                      true,
                    )
                  }
                  focusedSystemId={route.focus ?? null}
                  onFocusSystem={(sysId) =>
                    navigate(
                      {
                        kind: "map",
                        ws: route.ws,
                        ...(route.project ? { project: route.project } : {}),
                        ...(sysId ? { focus: sysId } : {}),
                      },
                      false,
                    )
                  }
                  onOpenFullView={(id) => openEntity(id)}
                  expandedSystems={expandedSystems}
                  onToggleExpand={(sysId) =>
                    setExpandedSystems((prev) => {
                      const next = new Set(prev);
                      if (next.has(sysId)) next.delete(sysId);
                      else next.add(sysId);
                      return next;
                    })
                  }
                  onExpandAll={() =>
                    setExpandedSystems(
                      new Set(
                        space.systems
                          .filter((s) => s.components.length + s.stores.length + s.topics.length > 0)
                          .map((s) => s.id),
                      ),
                    )
                  }
                  onCollapseAll={() => setExpandedSystems(new Set())}
                  fullscreenSide={inspectorNode}
                />
                {inspectorNode}
              </>
            );
          })() : route.kind === "plans" ? (
            activePlan ? (
              <PlanStudio
                space={space}
                plan={activePlan}
                initialTab={route.tab}
                initialOp={route.op}
                initialStep={route.step}
                initialMode={route.mode}
                onRouteSync={(patch, push = false) => {
                  const nextTab = patch.tab ?? route.tab ?? "overview";
                  const keepWalkthrough = nextTab === "walkthrough";
                  navigate(
                    {
                      kind: "plans",
                      ws: route.ws,
                      ...(route.project ? { project: route.project } : {}),
                      plan: activePlan.slug,
                      tab: nextTab,
                      ...(keepWalkthrough
                        ? {
                            op: patch.op ?? route.op,
                            step: patch.step ?? route.step,
                            mode: patch.mode ?? route.mode,
                          }
                        : {}),
                    },
                    !push,
                  );
                }}
                onRefresh={() => loadActiveSpace(route.ws, route.project, false)}
                onOpenEntity={(id, t, pid) => openEntity(id, t, pid ?? activePlan.slug)}
              />
            ) : (
              <div style={{ flex: 1, display: "grid", placeItems: "center", color: "var(--text-faint)" }}>
                No plans in this space yet.
              </div>
            )
          ) : route.kind === "flows" ? (
            <FlowsView space={space} onOpenEntity={(id, t) => openEntity(id, t)} />
          ) : (
            <GapsView space={space} onOpenEntity={(id, t) => openEntity(id, t)} />
          )}
          </Suspense>
        </main>

        <Suspense>
        {cmdOpen && (IS_STATIC_DEMO ? space && (
          <CommandPalette open space={space} onClose={() => setCmdOpen(false)} onSelect={handleSearchSelect} />
        ) : activeWs && (
          <IndexedCommandPalette key={spaceKey} workspace={activeWs} project={effectiveProject}
            onClose={() => setCmdOpen(false)} onSelect={handleSearchSelect} />
        ))}
        </Suspense>
      </div>
    </LinkContext.Provider>
  );
}
