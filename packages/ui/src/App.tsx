import { AlertTriangle, ArrowLeft, Compass, FileCode2, Map as MapIcon, Search } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { SearchHit } from "./components/CommandPalette";
import { IndexedCommandPalette } from "./components/IndexedCommandPalette";
import { ThemeToggle } from "./components/shared/ThemeToggle";
import { WorkspaceLanding } from "./components/WorkspaceLanding";
import { fetchEntityDetail, fetchSpace, fetchWorkspaces, IS_STATIC_DEMO } from "./api";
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
import type { LoadedSystem, SpacePayload, WorkspaceSummary } from "./types";

const CapabilitiesWorkspace = lazy(() =>
  import("./components/capabilities/CapabilitiesWorkspace").then(module => ({ default: module.CapabilitiesWorkspace })),
);
const CommandPalette = lazy(() => import("./components/CommandPalette").then(module => ({ default: module.CommandPalette })));
const EntityDetailPage = lazy(() => import("./components/EntityDetailPage").then(module => ({ default: module.EntityDetailPage })));
const IndexedGapsView = lazy(() => import("./components/GapsView").then(module => ({ default: module.IndexedGapsView })));
const GapsView = lazy(() => import("./components/GapsView").then(module => ({ default: module.GapsView })));
const InspectorDrawer = lazy(() => import("./components/InspectorDrawer").then(module => ({ default: module.InspectorDrawer })));
const MapWorkspace = lazy(() => import("./components/MapWorkspace").then(module => ({ default: module.MapWorkspace })));
const PlanStudio = lazy(() => import("./components/PlanStudio").then(module => ({ default: module.PlanStudio })));
const SystemMapCanvas = lazy(() => import("./components/SystemMapCanvas").then(module => ({ default: module.SystemMapCanvas })));

export function App() {
  const [route, setRoute] = useState<AppRoute>(() => getCurrentRoute());
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [loadedSpace, setLoadedSpace] = useState<{ key: string; payload: SpacePayload } | null>(null);
  const [spaceError, setSpaceError] = useState<string>();
  const [loadedEntity, setLoadedEntity] = useState<{ key: string; payload: SpacePayload } | null>(null);
  const [entityError, setEntityError] = useState<string>();
  const hasMapCapability = route.kind === "map" && Boolean(route.capability);
  const liveMap = !IS_STATIC_DEMO && route.kind === "map" && !hasMapCapability;
  const liveGaps = !IS_STATIC_DEMO && route.kind === "gaps";
  const liveEntity =
    !IS_STATIC_DEMO &&
    route.kind === "entity" &&
    !route.plan &&
    !route.capability &&
    !route.fromCapability;
  const useLegacySpace = !liveMap && !liveGaps && !liveEntity;
  const [expandedSystems, setExpandedSystems] = useState<Set<string>>(new Set());
  const [cmdOpen, setCmdOpen] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );

  useEffect(() => {
    const sync = () => {
      setTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  const activeWs = route.kind === "landing" ? null : route.ws;
  const activeProject = route.kind === "landing" ? undefined : route.project;
  const selectedMapId = route.kind === "map" ? route.select ?? null : null;
  const spaceKey = JSON.stringify([activeWs, activeProject]);
  const entityKey = route.kind === "entity" ? JSON.stringify([activeWs, activeProject, route.entityId]) : "";
  const space = liveEntity
    ? (loadedEntity?.key === entityKey ? loadedEntity.payload : null)
    : (useLegacySpace && loadedSpace?.key === spaceKey ? loadedSpace.payload : null);
  const activeError = liveEntity ? entityError : spaceError;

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
    if (!activeWs || !liveEntity || route.kind !== "entity") return;
    const entityId = route.entityId;
    const key = JSON.stringify([activeWs, activeProject, entityId]);
    const controller = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const loadEntity = async () => {
      try {
        const data = await fetchEntityDetail(activeWs, entityId, activeProject, controller.signal);
        if (controller.signal.aborted) return;
        setLoadedEntity({ key, payload: data });
        setEntityError(undefined);
      } catch (error) {
        if (controller.signal.aborted) return;
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.includes("being built") || msg.includes("503")) {
          setEntityError("Indexing workspace…");
          retryTimer = setTimeout(() => { void loadEntity(); }, 1200);
        } else {
          setEntityError(msg);
        }
      }
    };

    setEntityError(undefined);
    void loadEntity();

    const events = new EventSource("/api/events");
    events.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data) as { type: string; workspace?: string; project?: string | null; status?: string };
        const sameWs = message.workspace?.replace(/^workspace:/, "") === activeWs.replace(/^workspace:/, "");
        if (!sameWs) return;
        if (activeProject && message.project?.replace(/^project:/, "") !== activeProject.replace(/^project:/, "")) return;
        if (message.type === "reload" || (message.type === "map.index" && message.status === "ready")) {
          void loadEntity();
        }
      } catch {
        // Ignore malformed live-reload events.
      }
    };
    return () => {
      clearTimeout(retryTimer);
      controller.abort();
      events.close();
    };
  }, [activeWs, activeProject, liveEntity, route.kind === "entity" ? route.entityId : ""]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Capture ⌘K / Ctrl+K reliably (both key and physical code for non-US layouts)
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key.toLowerCase() === "k" || e.code === "KeyK")) {
        e.preventDefault();
        e.stopPropagation();
        setCmdOpen((o) => !o);
        return;
      }
      // Universal "/" shortcut (never captured by macOS / desktop app shells)
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
        if (!activeWs) return;
        e.preventDefault();
        e.stopPropagation();
        setCmdOpen(true);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [activeWs]);

  const navTargetIndex = useMemo(() => {
    const map = new Map<string, { entityId: string; tab?: string; endpoint?: string; table?: string; handler?: string }>();
    if (!space) return map;
    for (const sys of space.systems) {
      map.set(sys.id, { entityId: sys.id });
      for (const st of sys.stores) {
        map.set(st.id, { entityId: st.id });
        for (const rec of st.records ?? []) {
          if (!map.has(rec.id)) {
            map.set(rec.id, { entityId: st.id, table: rec.table ?? rec.id.replace(/^schema:/, "") });
          }
        }
      }
      for (const top of sys.topics) {
        map.set(top.id, { entityId: top.id });
        for (const msg of top.messages ?? []) {
          if (!map.has(msg.id)) map.set(msg.id, { entityId: top.id });
        }
      }
      for (const comp of sys.components) {
        map.set(comp.id, { entityId: comp.id });
        const schemaToEp = new Map<string, string>();
        for (const iface of comp.contracts.interfaces ?? []) {
          if (!map.has(iface.id)) map.set(iface.id, { entityId: comp.id, tab: "entrypoints" });
          for (const ep of iface.entries) {
            if (!map.has(ep.id)) map.set(ep.id, { entityId: comp.id, tab: "entrypoints", endpoint: ep.id });
            if (ep.request && !schemaToEp.has(ep.request)) schemaToEp.set(ep.request, ep.id);
            if (ep.response && !schemaToEp.has(ep.response)) schemaToEp.set(ep.response, ep.id);
          }
        }
        for (const schema of comp.contracts.schemas ?? []) {
          if (!map.has(schema.id)) {
            const refEp = schemaToEp.get(schema.id);
            map.set(schema.id, { entityId: comp.id, tab: "entrypoints", ...(refEp ? { endpoint: refEp } : {}) });
          }
        }
        for (const h of comp.handlers.handlers) {
          if (!map.has(h.id)) map.set(h.id, { entityId: comp.id, tab: "entrypoints", handler: h.id });
        }
        for (const p of comp.handlers.procedures ?? []) {
          if (!map.has(p.id)) map.set(p.id, { entityId: comp.id, tab: "entrypoints", handler: p.id });
        }
        for (const s of space.component_code_info?.[comp.id]?.matched_surfaces ?? []) {
          if ((s.surface_id.startsWith("route:") || s.surface_id.startsWith("ws:")) && !map.has(s.surface_id)) {
            map.set(s.surface_id, { entityId: comp.id, tab: "entrypoints", endpoint: s.surface_id });
          }
        }
      }
      for (const iface of sys.stub_contracts?.interfaces ?? []) {
        if (!map.has(iface.id)) map.set(iface.id, { entityId: sys.id });
        for (const ep of iface.entries) {
          if (!map.has(ep.id)) map.set(ep.id, { entityId: sys.id, endpoint: ep.id });
        }
      }
    }
    for (const ext of space.externals) {
      map.set(ext.id, { entityId: ext.id });
      for (const iface of ext.contracts.interfaces ?? []) {
        if (!map.has(iface.id)) map.set(iface.id, { entityId: ext.id });
        for (const ep of iface.entries) {
          if (!map.has(ep.id)) map.set(ep.id, { entityId: ext.id, endpoint: ep.id });
        }
      }
    }
    return map;
  }, [space]);

  const componentSlugIndex = useMemo(() => {
    const map = new Map<string, string>();
    if (!space) return map;
    for (const sys of space.systems) {
      for (const comp of sys.components) {
        if (!map.has(comp.slug)) map.set(comp.slug, comp.id);
      }
    }
    return map;
  }, [space]);

  const resolveNavTarget = useCallback(
    (
      rawId: string,
      extraSystems?: readonly LoadedSystem[],
    ): { entityId: string; tab?: string; endpoint?: string; table?: string; handler?: string } => {
      const base = rawId.split("#")[0]!;
      if (!space) return { entityId: base };

      if (extraSystems && extraSystems.length > 0) {
        for (const sys of extraSystems) {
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
          }
          for (const iface of sys.stub_contracts?.interfaces ?? []) {
            if (iface.id === base) return { entityId: sys.id };
            const ep = iface.entries.find((e) => e.id === base);
            if (ep) return { entityId: sys.id, endpoint: ep.id };
          }
        }
      }

      const direct = navTargetIndex.get(base);
      if (direct) return direct;
      if (base.startsWith("screen:")) {
        const slug = base.slice("screen:".length).split("/")[0];
        const compId = slug ? componentSlugIndex.get(slug) : undefined;
        if (compId) return { entityId: compId };
      }
      return { entityId: base };
    },
    [space, navTargetIndex, componentSlugIndex],
  );

  const openEntity = useCallback(
    (rawId: string, preferred?: string | EntityNavOptions, originPlanIdOrSlug?: string) => {
      if (!activeWs) return;
      const opts: EntityNavOptions = typeof preferred === "string" ? { tab: preferred } : (preferred ?? {});
      const explicitPlan = opts.plan ?? originPlanIdOrSlug;
      const currentPlan =
        explicitPlan?.replace(/^plan:/, "") ??
        (route.kind === "entity" ? route.plan : undefined);
      const explicitCapability = opts.fromCapability ?? opts.capability;
      const currentCapability =
        explicitCapability?.replace(/^capability:/, "") ??
        (route.kind === "entity"
          ? (route.fromCapability ?? route.capability)
          : route.kind === "map"
            ? route.capability
            : undefined);

      const capObj = currentCapability
        ? (space?.capabilities ?? []).find(
            (c) => c.slug === currentCapability || c.id === currentCapability || c.id === `capability:${currentCapability}`,
          )
        : undefined;
      const planObj = currentPlan
        ? space?.plans.find(
            (p) => p.slug === currentPlan || p.id === currentPlan || p.id === `plan:${currentPlan}`,
          )
        : undefined;
      const extraSystems = capObj?.after_systems ?? planObj?.after_systems;

      const resolved = resolveNavTarget(rawId, extraSystems);
      const currentReturnTo =
        opts.returnTo ??
        ((explicitPlan && route.kind === "plans") || (explicitCapability && route.kind === "capabilities")
          ? getCurrentHref()
          : route.kind === "entity" || route.kind === "map"
            ? route.returnTo
            : undefined);
      const currentState =
        opts.state ?? (route.kind === "entity" || route.kind === "map" ? route.state : undefined);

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
        ...(currentCapability ? { capability: currentCapability, fromCapability: currentCapability } : {}),
        ...(currentState ? { state: currentState } : {}),
        ...(currentReturnTo ? { returnTo: currentReturnTo } : {}),
      });
    },
    [activeWs, activeProject, space, resolveNavTarget, route, navigate],
  );

  const buildEntityHref = useCallback(
    (rawId: string, tab?: string): string => {
      if (!activeWs) return "/";
      const planSlug = route.kind === "entity" ? route.plan : route.kind === "plans" ? route.plan : undefined;
      const capSlug =
        route.kind === "entity"
          ? (route.fromCapability ?? route.capability)
          : route.kind === "capabilities" || route.kind === "map"
            ? route.capability
            : undefined;
      const capObj = capSlug
        ? (space?.capabilities ?? []).find(
            (c) => c.slug === capSlug || c.id === capSlug || c.id === `capability:${capSlug}`,
          )
        : undefined;
      const planObj = planSlug
        ? space?.plans.find((p) => p.slug === planSlug || p.id === planSlug || p.id === `plan:${planSlug}`)
        : undefined;
      const resolved = resolveNavTarget(rawId, capObj?.after_systems ?? planObj?.after_systems);
      const currentState = route.kind === "entity" || route.kind === "map" ? route.state : undefined;
      const currentReturnTo =
        route.kind === "entity" || route.kind === "map"
          ? route.returnTo
          : route.kind === "capabilities" && capSlug
            ? getCurrentHref()
            : undefined;
      return buildHref({
        kind: "entity",
        ws: activeWs,
        ...(activeProject ? { project: activeProject } : {}),
        entityId: resolved.entityId,
        ...(tab ?? resolved.tab ? { tab: tab ?? resolved.tab } : {}),
        ...(resolved.endpoint ? { endpoint: resolved.endpoint } : {}),
        ...(resolved.table ? { table: resolved.table } : {}),
        ...(planSlug ? { plan: planSlug } : {}),
        ...(capSlug ? { capability: capSlug, fromCapability: capSlug } : {}),
        ...(currentState ? { state: currentState } : {}),
        ...(currentReturnTo ? { returnTo: currentReturnTo } : {}),
      });
    },
    [activeWs, activeProject, space, resolveNavTarget, route],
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
  const capabilityCount = space?.capabilities?.length ?? (currentWsMeta?.mode === "multi-project"
    ? currentWsMeta.project_summaries?.find(p => p.id === effectiveProject)?.capabilities_count
    : currentWsMeta?.capabilities_count);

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

  const originCapability = useMemo(() => {
    if (!space || (route.kind !== "entity" && route.kind !== "map")) return undefined;
    const capRef = route.kind === "entity" ? (route.fromCapability ?? route.capability) : route.capability;
    if (!capRef) return undefined;
    return (space.capabilities ?? []).find(
      (c) => c.slug === capRef || c.id === capRef || c.id === `capability:${capRef}`,
    );
  }, [space, route]);

  // Auto-expand the parent system when jumping to a specific child node on the capability/legacy map
  useEffect(() => {
    if (route.kind !== "map" || !selectedMapId || !space) return;
    const systemsToCheck =
      originCapability && route.state !== "as-is"
        ? (originCapability.after_systems ?? space.systems)
        : space.systems;
    const parentSys = systemsToCheck.find(
      (s) =>
        s.components.some((c) => c.id === selectedMapId) ||
        s.stores.some((st) => st.id === selectedMapId) ||
        s.topics.some((t) => t.id === selectedMapId),
    );
    if (parentSys) {
      setExpandedSystems((prev) => (prev.has(parentSys.id) ? prev : new Set([...prev, parentSys.id])));
    }
  }, [route, selectedMapId, space, originCapability]);

  const handleSearchSelect = (hit: SearchHit, options?: { openPage?: boolean }) => {
    if (!activeWs) return;
    if (hit.kind === "initiative") {
      navigate({
        kind: "capabilities",
        ws: activeWs,
        ...(activeProject ? { project: activeProject } : {}),
        initiative: hit.targetNodeId.replace(/^initiative:/, ""),
      });
      return;
    }
    if (hit.kind === "capability") {
      navigate({
        kind: "capabilities",
        ws: activeWs,
        ...(activeProject ? { project: activeProject } : {}),
        capability: hit.targetNodeId.replace(/^capability:/, ""),
      });
      return;
    }
    if (hit.kind === "plan") {
      navigate({
        kind: "plans",
        ws: activeWs,
        ...(activeProject ? { project: activeProject } : {}),
        plan: hit.id.replace(/^plan:/, ""),
      });
      return;
    }
    const canLocateOnMap =
      route.kind === "map" &&
      !options?.openPage &&
      !hit.navOptions &&
      (hit.kind === "domain" ||
        hit.targetNodeId.startsWith("domain:") ||
        hit.targetNodeId.startsWith("system:") ||
        hit.targetNodeId.startsWith("comp:") ||
        hit.targetNodeId.startsWith("external:") ||
        hit.targetNodeId.startsWith("store:") ||
        hit.targetNodeId.startsWith("topic:"));
    if (canLocateOnMap) {
      navigate({
        ...route,
        select: hit.targetNodeId,
      });
      return;
    }
    if (hit.kind === "domain" || hit.targetNodeId.startsWith("domain:")) {
      navigate({
        kind: "map",
        ws: activeWs,
        ...(activeProject ? { project: activeProject } : {}),
        select: hit.targetNodeId,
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
                  (route.kind === "map" && !route.capability) ||
                    (route.kind === "entity" && !route.capability && !route.fromCapability && !route.plan),
                  <><MapIcon size={13} /> System Map</>,
                )}
                {navLink(
                  {
                    kind: "capabilities",
                    ws: activeWs,
                    ...(activeProject ? { project: activeProject } : {}),
                  },
                  route.kind === "capabilities" ||
                    (route.kind === "map" && Boolean(route.capability)) ||
                    (route.kind === "entity" && Boolean(route.capability || route.fromCapability)),
                  <><Compass size={13} /> Capabilities {fmtCount(capabilityCount)}</>,
                )}
                {navLink(
                  { kind: "gaps", ws: activeWs, ...(activeProject ? { project: activeProject } : {}) },
                  route.kind === "gaps",
                  <><AlertTriangle size={13} /> Gaps {fmtCount(space?.gaps.length)}</>,
                )}
                {((planCount ?? 0) > 0 || route.kind === "plans") && navLink(
                  {
                    kind: "plans",
                    ws: activeWs,
                    ...(activeProject ? { project: activeProject } : {}),
                    ...(space?.plans[0] ? { plan: space.plans[0].slug } : {}),
                  },
                  route.kind === "plans" ||
                    (route.kind === "entity" && Boolean(route.plan) && !route.capability && !route.fromCapability),
                  <><FileCode2 size={13} /> Legacy Plans {fmtCount(planCount)}</>,
                )}
              </nav>
            );
          })()}

          <div className="topbar-right">
            {activeWs && (
              <button className="cmd-btn" onClick={() => setCmdOpen(true)} title="Search workspace (/ or ⌘K)">
                <Search size={13} />
                <span className="cmd-btn-label">Search…</span>
                <kbd>/</kbd>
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
              onOpenCapabilities={(wsId, projId) =>
                navigate({ kind: "capabilities", ws: wsId, ...(projId ? { project: projId } : {}) })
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
            <div className="map-working" role="status">{activeError ?? "Loading workspace…"}</div>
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
              fromCapability={originCapability}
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
              onBackToCapability={
                originCapability
                  ? () => {
                      if (route.returnTo) {
                        navigateRaw(route.returnTo);
                      } else {
                        navigate({
                          kind: "capabilities",
                          ws: route.ws,
                          ...(route.project ? { project: route.project } : {}),
                          capability: originCapability.slug,
                        });
                      }
                    }
                  : undefined
              }
              onOpenEntity={(id, t) => openEntity(id, t, route.plan)}
              onOpenMap={(selId) => {
                const capRef = route.fromCapability ?? route.capability;
                navigate({
                  kind: "map",
                  ws: route.ws,
                  ...(route.project ? { project: route.project } : {}),
                  ...(selId ? { select: selId } : {}),
                  ...(capRef ? { capability: capRef } : {}),
                  ...(route.state ? { state: route.state } : {}),
                  ...(route.returnTo ? { returnTo: route.returnTo } : {}),
                });
              }}
            />
          ) : route.kind === "map" ? (() => {
            const mapShowingProposed = Boolean(originCapability && route.state !== "as-is");
            const effectiveSystems = mapShowingProposed
              ? (originCapability?.after_systems ?? space.systems)
              : space.systems;
            const effectiveEdges = mapShowingProposed
              ? (originCapability?.after_edges ?? space.edges)
              : space.edges;
            const mapDiffByEntity = mapShowingProposed && originCapability?.diff
              ? new Map(originCapability.diff.map((d) => [d.entity_id, d.kind]))
              : undefined;
            const effectiveSpace: SpacePayload = mapShowingProposed
              ? { ...space, systems: effectiveSystems, edges: effectiveEdges }
              : space;
            const mapCapCtx = {
              ...(route.capability ? { capability: route.capability } : {}),
              ...(route.state ? { state: route.state } : {}),
              ...(route.returnTo ? { returnTo: route.returnTo } : {}),
            };
            const inspectorNode = (
              <InspectorDrawer
                space={effectiveSpace}
                selectedId={selectedMapId}
                onClose={() =>
                  navigate(
                    {
                      kind: "map",
                      ws: route.ws,
                      ...(route.project ? { project: route.project } : {}),
                      ...(route.focus ? { focus: route.focus } : {}),
                      ...mapCapCtx,
                    },
                    true,
                  )
                }
                onSelect={(id) => {
                  navigate({ ...route, select: id }, false);
                  const parentSys = effectiveSystems.find(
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
            const mapContent = (
              <>
                <SystemMapCanvas
                  domains={space.domains}
                  systems={effectiveSystems}
                  externals={space.externals}
                  unassignedStores={space.unassigned_stores}
                  unassignedTopics={space.unassigned_topics}
                  edges={effectiveEdges}
                  evidence={space.evidence}
                  componentCodeInfo={space.component_code_info}
                  diffByEntity={mapDiffByEntity}
                  selectedId={selectedMapId}
                  onSelect={(id) => navigate({ ...route, select: id }, false)}
                  onClearSelection={() =>
                    navigate(
                      {
                        kind: "map",
                        ws: route.ws,
                        ...(route.project ? { project: route.project } : {}),
                        ...(route.focus ? { focus: route.focus } : {}),
                        ...mapCapCtx,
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
                        ...mapCapCtx,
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
                        effectiveSystems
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
            if (!originCapability) return mapContent;
            return (
              <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, minWidth: 0, overflow: "hidden" }}>
                <div className={`plan-context-bar ${mapShowingProposed ? "is-proposed" : "is-current"}`}>
                  <div className="plan-context-left">
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: "4px 10px", fontSize: 12, fontWeight: 600 }}
                      onClick={() => {
                        if (route.returnTo) {
                          navigateRaw(route.returnTo);
                        } else {
                          navigate({
                            kind: "capabilities",
                            ws: route.ws,
                            ...(route.project ? { project: route.project } : {}),
                            capability: originCapability.slug,
                          });
                        }
                      }}
                    >
                      <ArrowLeft size={13} /> Back to Capability
                    </button>
                    <div className="plan-context-label">
                      <Compass size={14} color={mapShowingProposed ? "var(--accent)" : "var(--text-muted)"} />
                      <span style={{ color: "var(--text-muted)" }}>Viewing System Map with Capability:</span>
                      <strong style={{ color: mapShowingProposed ? "var(--accent-ink)" : "var(--text)" }}>
                        {originCapability.manifest.title}
                      </strong>
                      {!mapShowingProposed && (
                        <span className="badge" style={{ fontSize: 10.5 }}>Current system only</span>
                      )}
                    </div>
                  </div>
                  <div className="plan-context-right">
                    <div className="pill-group plan-context-seg" role="group" aria-label="System map view mode">
                      <button
                        type="button"
                        className={`icon-btn ${mapShowingProposed ? "active" : ""}`}
                        onClick={() => navigate({ ...route, state: "proposed" }, false)}
                      >
                        With Capability Changes
                      </button>
                      <button
                        type="button"
                        className={`icon-btn ${!mapShowingProposed ? "active" : ""}`}
                        onClick={() => navigate({ ...route, state: "as-is" }, false)}
                      >
                        Current System
                      </button>
                    </div>
                  </div>
                </div>
                <div style={{ flex: 1, display: "flex", minHeight: 0, minWidth: 0, overflow: "hidden", position: "relative" }}>
                  {mapContent}
                </div>
              </div>
            );
          })() : route.kind === "capabilities" ? (
            <CapabilitiesWorkspace
              space={space}
              activeCapabilitySlug={route.capability}
              activeInitiativeSlug={route.initiative}
              activeTab={route.tab}
              activeWalkthroughId={route.wt}
              activeStepIndex={route.step}
              activeRev={route.rev}
              activeDiff={route.diff}
              theme={theme}
              onSelectInitiative={(initiativeSlug, opts) =>
                navigate(
                  {
                    kind: "capabilities",
                    ws: route.ws,
                    ...(route.project ? { project: route.project } : {}),
                    initiative: initiativeSlug,
                    ...(opts?.tab && opts.tab !== "brief" ? { tab: opts.tab } : {}),
                  },
                  opts?.pushHistory === false,
                )
              }
              onSelectCapability={(capabilitySlug, opts) =>
                navigate(
                  {
                    kind: "capabilities",
                    ws: route.ws,
                    ...(route.project ? { project: route.project } : {}),
                    capability: capabilitySlug,
                    ...(opts?.initiative ? { initiative: opts.initiative } : {}),
                    ...(opts?.tab ? { tab: opts.tab } : {}),
                    ...(opts?.wt ? { wt: opts.wt } : {}),
                    ...(opts?.step !== undefined ? { step: opts.step } : {}),
                    ...(opts?.rev ? { rev: opts.rev } : {}),
                    ...(opts?.diff ? { diff: opts.diff } : {}),
                  },
                  opts?.pushHistory === false,
                )
              }
              onOpenEntity={(id, navOptions) => openEntity(id, navOptions)}
              onRefresh={() => loadActiveSpace(route.ws, route.project, false)}
            />
          ) : route.kind === "plans" ? (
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
          ) : (
            <GapsView space={space} onOpenEntity={(id, t) => openEntity(id, t)} />
          )}
          </Suspense>
        </main>

        <Suspense>
        {cmdOpen && (IS_STATIC_DEMO ? space && (
          <CommandPalette open space={space} onClose={() => setCmdOpen(false)} onSelect={handleSearchSelect} />
        ) : activeWs && (
          <IndexedCommandPalette
            key={spaceKey}
            workspace={activeWs}
            project={effectiveProject}
            initiatives={space?.initiatives}
            capabilities={space?.capabilities}
            isOnMap={route.kind === "map"}
            onClose={() => setCmdOpen(false)}
            onSelect={handleSearchSelect}
          />
        ))}
        </Suspense>
      </div>
    </LinkContext.Provider>
  );
}
