import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Compass,
  Database,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  GitFork,
  Globe,
  Layers,
  Layout,
  Network,
  Server,
  ShieldAlert,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { EntityNavOptions } from "../router";
import type { LoadedCapabilityPayload, LoadedPlanPayload, SpacePayload } from "../types";
import { getComponentRichEndpoints, getStoreTables } from "../utils/spaceLookup";
import { CallGraphView } from "./shared/CallGraphView";
import { buildGitHubUrl, CodebaseGuideView, roleStyle } from "./shared/CodebaseGuideView";
import { DatabaseSchemaView } from "./shared/DatabaseSchemaView";
import { EntityLink } from "./shared/EntityLink";
import { EntrypointsExplorer } from "./shared/entrypoints/EntrypointsExplorer";
import { buildUnifiedEntrypoints } from "./shared/entrypoints/model";
import { schemaDefToRows, SchemaTableView } from "./shared/SchemaTableView";
import { ScreensExplorer } from "./shared/ScreensExplorer";

interface Props {
  space: SpacePayload;
  entityId: string;
  initialTab?: string;
  initialEndpoint?: string;
  initialHandler?: string;
  initialTable?: string;
  initialDbView?: "tables" | "er";
  fromPlan?: LoadedPlanPayload;
  fromCapability?: LoadedCapabilityPayload;
  stateMode?: "proposed" | "as-is";
  onRoutePatch?: (patch: { tab?: string; endpoint?: string; handler?: string; table?: string; dbview?: "tables" | "er"; state?: "proposed" | "as-is" }) => void;
  onBack: () => void;
  onBackToPlan?: () => void;
  onBackToCapability?: () => void;
  onOpenEntity: (entityId: string, opts?: string | EntityNavOptions) => void;
  onOpenMap: (selectedId?: string) => void;
}

function renderInlineBackticks(text: string) {
  if (!text.includes("`")) return text;
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={idx} className="inline-code">
        {part.slice(1, -1)}
      </code>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

function humanizeId(raw: string): string {
  const withoutPrefix = raw.replace(/^(service|app|module|store|cache|topic|message|schema|system|external|endpoint|handler|screen):/i, "");
  const leaf = withoutPrefix.includes("/") ? withoutPrefix.split("/").pop()! : withoutPrefix;
  return leaf
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ") || raw;
}

/**
 * Cohesive Full-Page Entity View for Services, Apps, Modules, Databases, Queues, Externals, and Systems.
 * Reuses ContractCatalog, SchemaTableView, TriggerLogicExplorer, and EntityLink across the entire app.
 */
export function EntityDetailPage({
  space,
  entityId,
  initialTab,
  initialEndpoint,
  initialHandler,
  initialTable,
  initialDbView,
  fromPlan,
  fromCapability,
  stateMode = "proposed",
  onRoutePatch,
  onBack,
  onBackToPlan,
  onBackToCapability,
  onOpenEntity,
  onOpenMap,
}: Props) {
  const normalizeTab = (t?: string) => (t === "api" || t === "logic" ? "entrypoints" : t ?? "overview");
  const [tab, setTab] = useState(normalizeTab(initialTab));
  const [selectedEndpoint, setSelectedEndpoint] = useState<string | undefined>(initialEndpoint);
  const [selectedHandler, setSelectedHandler] = useState<string | undefined>(initialHandler);
  const [selectedTableName, setSelectedTableName] = useState<string | undefined>(initialTable);
  const [dbView, setDbView] = useState<"tables" | "er">(initialDbView ?? "tables");
  const [viewState, setViewState] = useState<"proposed" | "as-is">(stateMode);

  useEffect(() => {
    setTab(normalizeTab(initialTab));
  }, [entityId, initialTab]);

  useEffect(() => {
    setSelectedEndpoint(initialEndpoint);
  }, [entityId, initialEndpoint]);

  useEffect(() => {
    setSelectedHandler(initialHandler);
  }, [entityId, initialHandler]);

  useEffect(() => {
    setSelectedTableName(initialTable);
  }, [entityId, initialTable]);

  useEffect(() => {
    setDbView(initialDbView ?? "tables");
  }, [entityId, initialDbView]);

  useEffect(() => {
    setViewState(stateMode);
  }, [stateMode]);

  const changeTab = (next: string) => {
    setTab(next);
    onRoutePatch?.({ tab: next });
  };

  const changeViewState = (next: "proposed" | "as-is") => {
    setViewState(next);
    onRoutePatch?.({ state: next });
  };

  const hasPlanContext = Boolean(fromCapability || fromPlan);
  const showingProposed = Boolean(hasPlanContext && viewState === "proposed");
  const activeSystems = showingProposed
    ? (fromCapability?.after_systems ?? fromPlan?.after_systems ?? space.systems)
    : space.systems;
  const activeEdges = showingProposed
    ? (fromCapability?.after_edges ?? fromPlan?.after_edges ?? space.edges)
    : space.edges;
  const rawPlanDiffs = fromCapability?.diff ?? fromPlan?.diff ?? [];

  const diffMap = useMemo(() => {
    const m = new Map<string, "added" | "modified" | "removed">();
    if (showingProposed) {
      for (const d of rawPlanDiffs) m.set(d.entity_id, d.kind);
    }
    return m;
  }, [showingProposed, rawPlanDiffs]);

  const capCompSpec = useMemo(
    () => fromCapability?.topology?.components.find((c) => c.target === entityId),
    [fromCapability, entityId],
  );

  // Resolve entity across all kinds
  const compMatch = useMemo(() => {
    for (const sys of activeSystems) {
      const c = sys.components.find((x) => x.id === entityId);
      if (c) return { sys, comp: c };
    }
    return null;
  }, [activeSystems, entityId]);

  const storeMatch = useMemo(() => {
    for (const sys of activeSystems) {
      const s = sys.stores.find((x) => x.id === entityId);
      if (s) return { sys, store: s };
    }
    const un = space.unassigned_stores.find((x) => x.id === entityId);
    if (un) return { sys: null, store: un };
    return null;
  }, [activeSystems, space.unassigned_stores, entityId]);

  const topicMatch = useMemo(() => {
    for (const sys of activeSystems) {
      const t = sys.topics.find((x) => x.id === entityId);
      if (t) return { sys, topic: t };
    }
    const un = space.unassigned_topics.find((x) => x.id === entityId);
    if (un) return { sys: null, topic: un };
    return null;
  }, [activeSystems, space.unassigned_topics, entityId]);

  const externalMatch = space.externals.find((e) => e.id === entityId) ?? null;
  const systemMatch = activeSystems.find((s) => s.id === entityId) ?? null;

  const outgoing = activeEdges.filter((e) => e.from === entityId || e.from_system === entityId);
  const incoming = activeEdges.filter((e) => e.to === entityId || e.to_system === entityId);

  // Count plan changes scoped to this entity so the toggle badge is concrete and accurate
  const entityPlanChangeCount = useMemo(() => {
    if (!hasPlanContext) return 0;
    const allDiffs = new Map(rawPlanDiffs.map((d) => [d.entity_id, d.kind]));
    if (capCompSpec) {
      let count = 0;
      for (const wi of capCompSpec.work_items ?? []) {
        count += (wi.api_changes?.length ?? 0) + (wi.data_changes?.length ?? 0) + (wi.event_changes?.length ?? 0);
      }
      if (count > 0) return count;
      const surfaceCount = (capCompSpec.adds_surfaces?.length ?? 0) + (capCompSpec.modifies_surfaces?.length ?? 0);
      if (surfaceCount > 0) return surfaceCount;
      if (capCompSpec.work_items && capCompSpec.work_items.length > 0) return capCompSpec.work_items.length;
    }
    if (storeMatch) {
      const prefix = `schema:${storeMatch.store.id.replace(/^(store|cache):/, "")}/`;
      let colOrTableCount = 0;
      for (const key of allDiffs.keys()) {
        if (key.startsWith(prefix)) colOrTableCount += 1;
      }
      if (colOrTableCount > 0) return colOrTableCount;
    }
    if (topicMatch) {
      const prefix = `message:${topicMatch.topic.id.replace(/^topic:/, "")}/`;
      let msgCount = 0;
      for (const key of allDiffs.keys()) {
        if (key.startsWith(prefix)) msgCount += 1;
      }
      if (msgCount > 0) return msgCount;
    }
    return allDiffs.has(entityId) ? 1 : 0;
  }, [hasPlanContext, rawPlanDiffs, capCompSpec, storeMatch, topicMatch, entityId]);

  const entityNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const sys of activeSystems) {
      map.set(sys.id, sys.system.name);
      for (const c of sys.components) map.set(c.id, c.component.name);
      for (const st of sys.stores) map.set(st.id, st.name);
      for (const tp of sys.topics) map.set(tp.id, tp.name);
    }
    for (const ext of space.externals) map.set(ext.id, ext.external.name);
    return map;
  }, [activeSystems, space.externals]);

  const entityDisplayName = (id: string): string => entityNameMap.get(id) ?? humanizeId(id);

  const resolveEntityDiff = (id: string): "added" | "modified" | "removed" | undefined => {
    const direct = diffMap.get(id);
    if (direct) return direct;
    if (!showingProposed) return undefined;
    // Check if a store/topic/component has child diffs or is listed in capability topology
    if (fromCapability?.topology?.components.some((c) => c.target === id)) return "modified";
    const slug = id.replace(/^(store|cache|topic|service|app|module):/, "");
    const prefixes = id.startsWith("store:") || id.startsWith("cache:")
      ? [`schema:${slug}/`]
      : id.startsWith("topic:")
        ? [`message:${slug}/`]
        : [`endpoint:${slug}/`, `handler:${slug}/`, `screen:${slug}/`];
    for (const key of diffMap.keys()) {
      if (prefixes.some((p) => key.startsWith(p))) return "modified";
    }
    return undefined;
  };

  const entityDiffBadge = (id: string) => {
    const dk = resolveEntityDiff(id);
    if (!dk) return null;
    if (dk === "added") return <span className="badge emerald">+ Added</span>;
    if (dk === "modified") return <span className="badge amber">~ Updated</span>;
    return <span className="badge rose">- Removed</span>;
  };

  const hideExternalToggle = Boolean(externalMatch) && entityPlanChangeCount === 0;
  const toggleProposedLabel = fromCapability ? "With Capability Changes" : "With Plan Changes";

  // Sticky Plan Context Bar when inspecting an entity from a Capability or Plan
  const planContextBanner = hasPlanContext ? (
    <div className={`plan-context-bar ${showingProposed ? "is-proposed" : "is-current"}`}>
      <div className="plan-context-left">
        {fromCapability && onBackToCapability && (
          <button
            type="button"
            className="secondary-btn"
            style={{ padding: "4px 10px", fontSize: 12, fontWeight: 600 }}
            onClick={onBackToCapability}
          >
            <ArrowLeft size={13} /> Back to Capability
          </button>
        )}
        {!fromCapability && fromPlan && onBackToPlan && (
          <button
            type="button"
            className="secondary-btn"
            style={{ padding: "4px 10px", fontSize: 12, fontWeight: 600 }}
            onClick={onBackToPlan}
          >
            <ArrowLeft size={13} /> Return to Plan
          </button>
        )}
        <div className="plan-context-label">
          {fromCapability ? (
            <Compass size={14} color={showingProposed ? "var(--accent)" : "var(--text-muted)"} />
          ) : (
            <GitCompare size={14} color={showingProposed ? "var(--accent)" : "var(--text-muted)"} />
          )}
          <span style={{ color: "var(--text-muted)" }}>Viewing in context of:</span>
          <strong style={{ color: showingProposed ? "var(--accent-ink)" : "var(--text)" }}>
            {fromCapability ? fromCapability.manifest.title : fromPlan!.manifest.title}
          </strong>
          {!showingProposed && !hideExternalToggle && (
            <span className="badge" style={{ fontSize: 10.5 }}>Current system only</span>
          )}
        </div>
      </div>

      {!hideExternalToggle && (
        <div className="plan-context-right">
          <div className="pill-group plan-context-seg" role="group" aria-label="System view mode">
            <button
              type="button"
              className={`icon-btn ${showingProposed ? "active" : ""}`}
              onClick={() => changeViewState("proposed")}
            >
              {toggleProposedLabel}{entityPlanChangeCount > 0 ? ` (${entityPlanChangeCount})` : ""}
            </button>
            <button
              type="button"
              className={`icon-btn ${!showingProposed ? "active" : ""}`}
              onClick={() => changeViewState("as-is")}
            >
              Current System (As-Is)
            </button>
          </div>
        </div>
      )}
    </div>
  ) : null;

  const dedupeEdges = (list: typeof outgoing, targetField: "to" | "from") => {
    const map = new Map<string, { id: string; kind: string; count: number }>();
    for (const e of list) {
      const target = e[targetField];
      if (target === entityId) continue;
      const k = `${target}|${e.kind}`;
      const cur = map.get(k);
      if (cur) cur.count += 1;
      else map.set(k, { id: target, kind: e.kind, count: 1 });
    }
    return [...map.values()];
  };

  // ── 1. FULL SERVICE / APP / MODULE VIEW ───────────────────────────────────
  if (compMatch) {
    const { sys, comp } = compMatch;
    const compComplete = space.completeness.components.find((c) => c.component_id === comp.id);
    const codeInfo = space.component_code_info?.[comp.id];
    const uniqueOutgoing = dedupeEdges(outgoing, "to");
    const uniqueIncoming = dedupeEdges(incoming, "from");

    // Owned or accessed databases & topics
    const relatedStores = sys.stores.filter(
      (s) => s.owner === comp.id || outgoing.some((e) => e.to === s.id),
    );
    const relatedTopics = sys.topics.filter(
      (t) => t.owner === comp.id || outgoing.some((e) => e.to === t.id) || incoming.some((e) => e.from === t.id),
    );

    const matchedSubmodule = codeInfo?.submodule;
    const githubUrl = buildGitHubUrl(codeInfo);
    const totalHandlers = comp.handlers.handlers.length + (comp.handlers.procedures?.length ?? 0);
    const totalData = relatedStores.length + relatedTopics.length;

    const endpointSummary = getComponentRichEndpoints(space, sys, comp, diffMap);
    const totalApis = endpointSummary.displayCount;
    const unifiedEntrypoints = buildUnifiedEntrypoints(comp, space, diffMap);

    const isModule = comp.component.kind === "module";
    const showApiTab = !isModule || totalApis > 0;
    const showLogicTab = !isModule || totalHandlers > 0;
    const showDataTab = !isModule || totalData > 0;
    const zones = comp.orientation?.zones ?? [];
    const traps = comp.orientation?.traps ?? [];
    const pkgStruct = codeInfo?.package_structure;

    const parseTech = (raw?: string): { primary: string; extras: string[] } | null => {
      if (!raw) return null;
      const m = raw.match(/^([^(]+?)\s*\(([^)]+)\)\s*$/);
      if (!m) return { primary: raw.trim(), extras: [] };
      const extras = m[2]!.split(",").map((s) => s.trim()).filter(Boolean);
      return { primary: m[1]!.trim(), extras };
    };
    const techInfo = parseTech(comp.component.tech);
    const entryCount = unifiedEntrypoints.triggerCount;
    const showSystemCrumb = space.config.name.trim().toLowerCase() !== sys.system.name.trim().toLowerCase();

    return (
      <div className="detail-page">
        {planContextBanner}

        <div className="detail-hero" style={{ paddingTop: 12 }}>
          <div className="detail-hero-inner">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 10 }}>
              <div className="breadcrumbs">
                <button className="breadcrumb-btn" onClick={() => onOpenMap()}>{space.config.name}</button>
                {showSystemCrumb && (
                  <>
                    <span>/</span>
                    <button className="breadcrumb-btn" onClick={() => onOpenEntity(sys.id)}>{sys.system.name}</button>
                  </>
                )}
                <span>/</span>
                <strong style={{ color: "var(--text)" }}>{comp.component.name}</strong>
              </div>
              <button className="secondary-btn" style={{ padding: "4px 9px", fontSize: 12 }} onClick={onBack}>
                <ArrowLeft size={13} /> Back
              </button>
            </div>

            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.025em", lineHeight: 1.2 }} title={comp.id}>
                    {comp.component.name}
                  </h1>
                  <span className="badge indigo">{comp.component.kind}</span>
                  {showingProposed && entityDiffBadge(comp.id)}
                </div>

                {(techInfo || pkgStruct || matchedSubmodule) && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                      marginTop: 6,
                      fontSize: 12,
                      color: "var(--text-muted)",
                    }}
                  >
                    {techInfo && (
                      <>
                        <span>{techInfo.primary}</span>
                        {techInfo.extras.length > 0 && (
                          <span
                            className="badge"
                            style={{ fontSize: 10.5, padding: "1px 6px" }}
                            title={techInfo.extras.join(", ")}
                          >
                            {techInfo.extras[0]}
                            {techInfo.extras.length > 1 ? ` +${techInfo.extras.length - 1}` : ""}
                          </span>
                        )}
                      </>
                    )}
                    {pkgStruct && (
                      <>
                        {techInfo && <span style={{ color: "var(--border-strong)" }}>·</span>}
                        <span style={{ fontVariantNumeric: "tabular-nums" }}>{pkgStruct.source_files} files</span>
                      </>
                    )}
                    {matchedSubmodule && (
                      <>
                        {(techInfo || pkgStruct) && <span style={{ color: "var(--border-strong)" }}>·</span>}
                        <span className="mono" style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5 }}>
                          <GitCommitHorizontal size={12} /> {matchedSubmodule.name}@{matchedSubmodule.commit.slice(0, 8)}
                        </span>
                      </>
                    )}
                  </div>
                )}

                {comp.component.does && (
                  <p style={{ margin: "8px 0 0 0", fontSize: 13.5, color: "var(--text-muted)", maxWidth: 780, lineHeight: 1.5 }}>
                    {renderInlineBackticks(comp.component.does)}
                  </p>
                )}
              </div>

              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", flexShrink: 0 }}>
                {githubUrl && (
                  <a
                    href={githubUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="secondary-btn"
                    style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 6 }}
                  >
                    <ExternalLink size={13} /> GitHub
                  </a>
                )}
                <button className="secondary-btn" onClick={() => onOpenMap(comp.id)}>
                  <Layers size={13} /> Show on System Map
                </button>
              </div>
            </div>

            <div className="studio-subtabs" style={{ padding: 0, borderBottom: "none", marginTop: 14 }}>
              <button className={`subtab ${tab === "overview" ? "active" : ""}`} onClick={() => changeTab("overview")}>
                <Server size={13} /> Overview
              </button>
              {(comp.component.kind === "app" ||
                (codeInfo?.screens_summary?.screens_count ?? 0) > 0 ||
                (comp.screens?.screens?.length ?? 0) > 0) && (
                <button
                  className={`subtab ${tab === "screens" ? "active" : ""}`}
                  onClick={() => changeTab("screens")}
                >
                  <Layout size={13} /> Screens ({Math.max(codeInfo?.screens_summary?.screens_count ?? 0, comp.screens?.screens?.length ?? 0)})
                </button>
              )}
              {isModule && (
                <button className={`subtab ${tab === "code" ? "active" : ""}`} onClick={() => changeTab("code")}>
                  <Compass size={13} /> Codebase Guide {zones.length > 0 ? `(${zones.length})` : ""}
                </button>
              )}
              {(showApiTab || showLogicTab) && (
                <button
                  className={`subtab ${tab === "entrypoints" ? "active" : ""} ${entryCount === 0 ? "is-empty" : ""}`}
                  onClick={() => changeTab("entrypoints")}
                >
                  <Zap size={13} /> Entrypoints ({entryCount})
                </button>
              )}
              {showDataTab && (
                <button
                  className={`subtab ${tab === "data" ? "active" : ""} ${totalData === 0 ? "is-empty" : ""}`}
                  onClick={() => changeTab("data")}
                >
                  <Database size={13} /> Data &amp; Messages ({totalData})
                </button>
              )}
              {codeInfo?.call_graph_summary && (
                <button
                  className={`subtab ${tab === "callgraph" ? "active" : ""}`}
                  onClick={() => changeTab("callgraph")}
                >
                  <Network size={13} /> Call Graph ({codeInfo.call_graph_summary.symbols_count.toLocaleString()})
                </button>
              )}
              {!isModule && (
                <button
                  className={`subtab ${tab === "code" ? "active" : ""} ${zones.length === 0 ? "is-empty" : ""}`}
                  onClick={() => changeTab("code")}
                >
                  <Compass size={13} /> Codebase Guide {zones.length > 0 ? `(${zones.length} zones)` : ""}
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="detail-body">
          <div className="detail-inner">
            {tab === "overview" && (
              <>
                {fromCapability && showingProposed && (capCompSpec || diffMap.has(comp.id)) && (() => {
                  const workItems = capCompSpec?.work_items ?? [];
                  const apiChangesCount =
                    workItems.reduce((sum, wi) => sum + (wi.api_changes?.length ?? 0), 0) +
                    (capCompSpec?.adds_surfaces?.filter((s) => !s.startsWith("screen:")).length ?? 0) +
                    (capCompSpec?.modifies_surfaces?.filter((s) => !s.surface.startsWith("screen:")).length ?? 0);
                  const dataChangesCount = workItems.reduce(
                    (sum, wi) => sum + (wi.data_changes?.length ?? 0) + (wi.event_changes?.length ?? 0),
                    0,
                  );
                  const summaryText = capCompSpec?.role_summary ?? capCompSpec?.summary;
                  return (
                    <div
                      className="section-card"
                      style={{
                        borderLeft: "4px solid var(--accent)",
                        background: "var(--accent-soft)",
                        borderColor: "var(--accent-border)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 12,
                          flexWrap: "wrap",
                          marginBottom: workItems.length > 0 || summaryText ? 10 : 0,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <Compass size={15} color="var(--accent)" />
                          <span style={{ fontSize: 13.5, fontWeight: 700, color: "var(--accent-ink)" }}>
                            Planned Work in This Capability
                          </span>
                          {entityDiffBadge(comp.id)}
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          {(apiChangesCount > 0 || endpointSummary.all.some((e) => e.hasPlanChange)) && (
                            <button
                              type="button"
                              className="primary-btn"
                              style={{ padding: "4px 10px", fontSize: 12 }}
                              onClick={() => changeTab("entrypoints")}
                            >
                              Inspect API Changes
                              {apiChangesCount > 0 ? ` (${apiChangesCount})` : ""} <ArrowRight size={12} />
                            </button>
                          )}
                          {(dataChangesCount > 0 || totalData > 0) && (
                            <button
                              type="button"
                              className="secondary-btn"
                              style={{ padding: "4px 10px", fontSize: 12 }}
                              onClick={() => changeTab("data")}
                            >
                              Inspect Data Changes <ArrowRight size={12} />
                            </button>
                          )}
                        </div>
                      </div>

                      {summaryText && (
                        <p style={{ margin: "0 0 10px 0", fontSize: 13, color: "var(--text)", lineHeight: 1.5 }}>
                          {renderInlineBackticks(summaryText)}
                        </p>
                      )}

                      {workItems.length > 0 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          {workItems.map((wi) => {
                            const wiApis = wi.api_changes?.length ?? 0;
                            const wiData = wi.data_changes?.length ?? 0;
                            const wiEvents = wi.event_changes?.length ?? 0;
                            return (
                              <div
                                key={`${wi.number}-${wi.title}`}
                                style={{
                                  padding: "9px 12px",
                                  borderRadius: 8,
                                  background: "var(--surface)",
                                  border: "1px solid var(--border)",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 4,
                                }}
                              >
                                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                                    <span className="badge indigo mono" style={{ fontSize: 10.5 }}>{wi.number}</span>
                                    <strong style={{ fontSize: 13, color: "var(--text)" }}>{wi.title}</strong>
                                  </div>
                                  <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                                    {wiApis > 0 && <span className="badge emerald">{wiApis} API</span>}
                                    {wiData > 0 && <span className="badge teal">{wiData} DB</span>}
                                    {wiEvents > 0 && <span className="badge violet">{wiEvents} Event</span>}
                                  </div>
                                </div>
                                {wi.summary && (
                                  <div style={{ fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.45 }}>
                                    {renderInlineBackticks(wi.summary)}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div className="stat-strip">
                  {(showApiTab || showLogicTab) && (
                    <button className="stat-card" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => changeTab("entrypoints")}>
                      <div className="stat-label">APIs &amp; Triggers</div>
                      <div className="stat-value" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <span>{entryCount}</span>
                        <ArrowRight size={15} color="var(--text-faint)" />
                      </div>
                    </button>
                  )}
                  {showDataTab && (
                    <button className="stat-card" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => changeTab("data")}>
                      <div className="stat-label">Databases &amp; Queues</div>
                      <div className="stat-value" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <span>{totalData}</span>
                        <ArrowRight size={15} color="var(--text-faint)" />
                      </div>
                    </button>
                  )}
                  <button className="stat-card" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => changeTab("code")}>
                    <div className="stat-label">Codebase Footprint</div>
                    <div className="stat-value" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <span>
                        {zones.length > 0
                          ? `${zones.length} zones · ${pkgStruct?.source_files ?? 0} files`
                          : pkgStruct
                            ? `${pkgStruct.source_files} files`
                            : "Guide"}
                      </span>
                      <ArrowRight size={15} color="var(--text-faint)" />
                    </div>
                  </button>
                  <div className="stat-card" style={{ textAlign: "left" }}>
                    <div className="stat-label">Dependencies</div>
                    <div className="stat-value">
                      {uniqueOutgoing.length} out · {uniqueIncoming.length} in
                    </div>
                  </div>
                </div>

                {comp.orientation?.lifecycle && (
                  <div className="section-card" style={{ borderLeft: "4px solid #0ea5e9" }}>
                    <div className="section-title">Execution Lifecycle</div>
                    <div style={{ fontSize: 13.5, color: "var(--text)", fontWeight: 500, lineHeight: 1.5 }}>
                      {comp.orientation.lifecycle}
                    </div>
                  </div>
                )}

                {((comp.component.invariants && comp.component.invariants.length > 0) || traps.length > 0) && (
                  <div className="section-card" style={{ borderLeft: "4px solid #4f46e5" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <div className="section-title" style={{ margin: 0 }}>Key Rules &amp; Gotchas</div>
                        {showingProposed && (
                          <span className="badge" style={{ fontSize: 10.5 }}>Current system rules</span>
                        )}
                      </div>
                      {traps.length > 0 && (
                        <button className="secondary-btn" style={{ padding: "3px 10px", fontSize: 11.5 }} onClick={() => changeTab("code")}>
                          <AlertTriangle size={12} /> {traps.length} {traps.length === 1 ? "gotcha" : "gotchas"} in Codebase Guide
                        </button>
                      )}
                    </div>
                    {(comp.component.invariants ?? []).map((inv, i) => (
                      <div key={i} style={{ fontSize: 13, color: "var(--text)", marginBottom: 4 }}>• {inv}</div>
                    ))}
                    {traps.map((t, i) => (
                      <div key={`trap-${i}`} style={{ fontSize: 13, color: "#b45309", marginBottom: 4 }}>
                        ⚠ <strong>{t.title}:</strong> {t.detail}
                      </div>
                    ))}
                  </div>
                )}

                {endpointSummary.groups.length > 0 && (
                  <div className="section-card">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                      <div className="section-title" style={{ margin: 0 }}>
                        API Resource Groups ({endpointSummary.displayCount} endpoints)
                      </div>
                      <button className="secondary-btn" style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => changeTab("entrypoints")}>
                        Open API Reference <ArrowRight size={12} />
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {endpointSummary.groups.map((g) => (
                        <button
                          key={g.name}
                          type="button"
                          className="entity-link neutral"
                          style={{ padding: "5px 10px", fontSize: 12.5 }}
                          onClick={() => {
                            const firstKey = g.endpoints[0]?.key;
                            setSelectedEndpoint(firstKey);
                            setTab("entrypoints");
                            onRoutePatch?.({ tab: "entrypoints", endpoint: firstKey });
                          }}
                          title={`Jump to ${g.name} endpoints in API Reference`}
                        >
                          {g.name} <span style={{ opacity: 0.65 }}>({g.endpoints.length})</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {zones.length > 0 ? (
                  <div className="section-card">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                      <div className="section-title" style={{ margin: 0 }}>Architecture Zones ({zones.length})</div>
                      <button className="secondary-btn" style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => changeTab("code")}>
                        Open Codebase Guide <ArrowRight size={12} />
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {zones.map((z) => {
                        const rs = roleStyle(z.role);
                        return (
                          <button
                            key={z.id}
                            type="button"
                            onClick={() => changeTab("code")}
                            style={{
                              cursor: "pointer",
                              background: rs.bg,
                              color: rs.fg,
                              border: `1px solid ${rs.border}`,
                              borderRadius: 8,
                              padding: "6px 10px",
                              fontSize: 12.5,
                              fontWeight: 600,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                            }}
                            title={z.summary}
                          >
                            <span>{z.name}</span>
                            <span style={{ opacity: 0.75, fontWeight: 400, fontSize: 11 }}>{z.paths.length} {z.paths.length === 1 ? "path" : "paths"}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : comp.component.public_modules && comp.component.public_modules.length > 0 ? (
                  <div className="section-card">
                    <div className="section-title">Public Module Surface ({comp.component.public_modules.length} exports)</div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {comp.component.public_modules.map((m) => (
                        <button
                          key={m.name}
                          className="entity-link"
                          onClick={() => changeTab("code")}
                          title={`Browse ${m.name} in Codebase Guide`}
                        >
                          pub mod {m.name}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="grid-2">
                  <div className="section-card">
                    <div className="section-title">Depends On ({uniqueOutgoing.length})</div>
                    {uniqueOutgoing.length === 0 ? (
                      <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No outgoing dependencies recorded.</div>
                    ) : (
                      uniqueOutgoing.map((e) => (
                        <div key={`${e.id}|${e.kind}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "7px 0", borderBottom: "1px solid var(--border)" }}>
                          <span className="badge">{e.kind}{e.count > 1 ? ` ×${e.count}` : ""}</span>
                          <EntityLink id={e.id} label={entityDisplayName(e.id)} onOpen={(id) => onOpenEntity(id)} />
                        </div>
                      ))
                    )}
                  </div>

                  <div className="section-card">
                    <div className="section-title">Used By ({uniqueIncoming.length})</div>
                    {uniqueIncoming.length === 0 ? (
                      <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No incoming callers recorded.</div>
                    ) : (
                      uniqueIncoming.map((e) => (
                        <div key={`${e.id}|${e.kind}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "7px 0", borderBottom: "1px solid var(--border)" }}>
                          <EntityLink id={e.id} label={entityDisplayName(e.id)} onOpen={(id) => onOpenEntity(id)} />
                          <span className="badge">{e.kind}{e.count > 1 ? ` ×${e.count}` : ""}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}

            {tab === "entrypoints" && (
              <EntrypointsExplorer
                comp={comp}
                space={space}
                selectedEntryKey={selectedHandler ?? selectedEndpoint}
                onSelectEntry={(key) => {
                  setSelectedEndpoint(key);
                  setSelectedHandler(key);
                  onRoutePatch?.({ endpoint: key });
                }}
                onNavigate={(id, opts) => onOpenEntity(id, opts)}
                diffByEntity={diffMap}
              />
            )}

            {tab === "data" && (
              <div className="grid-2">
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="section-title">Databases &amp; Stores ({relatedStores.length})</div>
                  {relatedStores.length === 0 ? (
                    <div className="section-card" style={{ color: "var(--text-faint)", fontSize: 13 }}>No databases owned or accessed by this component.</div>
                  ) : (
                    relatedStores.map((st) => {
                      const stTables = getStoreTables(space, st, diffMap);
                      return (
                        <div key={st.id} className="section-card">
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                            <div>
                              <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                                <span style={{ fontWeight: 700, fontSize: 15 }}>{st.name}</span>
                                {showingProposed && entityDiffBadge(st.id)}
                              </div>
                              <div style={{ color: "var(--text-faint)", fontSize: 11.5, marginTop: 2 }}>
                                {st.tech ?? (st.form === "cache" ? "Cache" : "Database")} · {stTables.length} {stTables.length === 1 ? "table" : "tables"}
                              </div>
                            </div>
                            <div style={{ display: "flex", gap: 6 }}>
                              <button className="secondary-btn" style={{ padding: "6px 10px", fontSize: 12 }} onClick={() => onOpenEntity(st.id, { dbview: "er" })}>
                                <GitFork size={13} /> ER Diagram
                              </button>
                              <button className="primary-btn" onClick={() => onOpenEntity(st.id)}>
                                Open Database <ArrowRight size={13} />
                              </button>
                            </div>
                          </div>
                          {st.notes && <p style={{ fontSize: 12.5, color: "var(--text-muted)", margin: "0 0 10px 0" }}>{st.notes}</p>}
                          {(st.records ?? []).map((rec) => (
                            <SchemaTableView
                              key={rec.id}
                              title={`Table: ${rec.table ?? rec.id}`}
                              schemaId={rec.id}
                              columns={schemaDefToRows(rec, diffMap)}
                              tableDiffKind={diffMap.get(rec.id)}
                            />
                          ))}
                          {stTables.length > (st.records?.length ?? 0) && (
                            <div style={{ marginTop: 10 }}>
                              <div className="section-title">All Tables ({stTables.length}) — click to inspect</div>
                              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                {stTables.map((t) => (
                                  <button
                                    key={t.name}
                                    type="button"
                                    className="entity-link neutral mono"
                                    style={{ fontSize: 11.5, padding: "3px 8px" }}
                                    onClick={() => onOpenEntity(st.id, { table: t.name })}
                                    title={`Inspect "${t.name}" (${t.columns.length} columns)`}
                                  >
                                    {t.name}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="section-title">Message Queues &amp; Async Channels ({relatedTopics.length})</div>
                  {relatedTopics.length === 0 ? (
                    <div className="section-card" style={{ color: "var(--text-faint)", fontSize: 13 }}>No message queues or topics linked to this component.</div>
                  ) : (
                    relatedTopics.map((top) => (
                      <div key={top.id} className="section-card">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                          <div>
                            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                              <span style={{ fontWeight: 700, fontSize: 15 }}>{top.name}</span>
                              {showingProposed && entityDiffBadge(top.id)}
                            </div>
                            <div style={{ color: "var(--text-faint)", fontSize: 11.5, marginTop: 2 }}>
                              {renderInlineBackticks(top.tech ?? top.form)}
                            </div>
                          </div>
                          <button className="secondary-btn" onClick={() => onOpenEntity(top.id)}>
                            Open Queue <ArrowRight size={13} />
                          </button>
                        </div>
                        {(top.messages ?? []).map((m) => {
                          const msgDiff = diffMap.get(m.id);
                          const msgTitle = (m as { name?: string }).name ?? humanizeId(m.id);
                          return (
                            <div key={m.id} style={{ padding: "8px 0", borderTop: "1px solid var(--border)", fontSize: 12.5 }}>
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                                <span style={{ fontWeight: 600 }} title={m.id}>{msgTitle}</span>
                                <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                                  {msgDiff && (
                                    <span className={`badge ${msgDiff === "added" ? "emerald" : msgDiff === "modified" ? "amber" : "rose"}`}>
                                      {msgDiff === "added" ? "+ Added" : msgDiff === "modified" ? "~ Updated" : "- Removed"}
                                    </span>
                                  )}
                                  <span className="badge">{m.semantics}</span>
                                </div>
                              </div>
                              {m.summary && <div style={{ color: "var(--text-muted)", marginTop: 3 }}>{renderInlineBackticks(m.summary)}</div>}
                            </div>
                          );
                        })}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {tab === "screens" && (
              <ScreensExplorer
                space={space}
                comp={comp}
                codeInfo={codeInfo}
                diffByEntity={diffMap}
                fromCapability={showingProposed ? fromCapability : undefined}
                onOpenCallGraph={codeInfo?.call_graph_summary ? () => changeTab("callgraph") : undefined}
              />
            )}

            {tab === "code" && (
              <CodebaseGuideView
                comp={comp}
                codeInfo={codeInfo}
                orientationStats={compComplete?.orientation}
              />
            )}

            {tab === "callgraph" && (
              <CallGraphView
                space={space}
                codeInfo={codeInfo}
                mode="component"
              />
            )}
          </div>
        </div>
      </div>
    );
  }

  // ── 2. FULL DATABASE VIEW (`store:*`) ─────────────────────────────────────
  if (storeMatch) {
    const { sys, store } = storeMatch;
    const combinedTables = getStoreTables(space, store, diffMap);

    const writers = activeEdges.filter((e) => e.to === store.id && e.kind === "write");
    const readers = activeEdges.filter((e) => e.to === store.id && e.kind === "read");
    const uniqueWriterIds = [...new Set(writers.map((w) => w.from))];
    const uniqueReaderIds = [...new Set(readers.map((r) => r.from))];
    const showSystemCrumb = Boolean(sys && space.config.name.trim().toLowerCase() !== sys.system.name.trim().toLowerCase());
    const storeKindLabel =
      store.form === "cache"
        ? "Cache"
        : store.form === "database"
          ? "Database"
          : `Database · ${store.form}`;

    return (
      <div className="detail-page">
        {planContextBanner}
        <div className="breadcrumb-bar">
          <div className="breadcrumbs">
            <button className="breadcrumb-btn" onClick={() => onOpenMap()}>{space.config.name}</button>
            {showSystemCrumb && sys && (
              <>
                <span>/</span>
                <button className="breadcrumb-btn" onClick={() => onOpenEntity(sys.id)}>{sys.system.name}</button>
              </>
            )}
            <span>/</span>
            <strong style={{ color: "var(--text)" }}>{store.name}</strong>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="secondary-btn" onClick={onBack}>
              <ArrowLeft size={14} /> Back
            </button>
          </div>
        </div>

        <div className="detail-hero" style={{ paddingBottom: 20 }}>
          <div className="detail-hero-inner">
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16 }}>
              <div>
                <div style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                  <span className="badge teal">{storeKindLabel}</span>
                  {showingProposed ? entityDiffBadge(store.id) : <span className="badge">Current System</span>}
                  {store.tech && <span className="badge">{store.tech}</span>}
                  <span className="badge">{combinedTables.length} {combinedTables.length === 1 ? "table" : "tables"}</span>
                  {store.owner === "unknown" ? (
                    <span className="badge amber"><ShieldAlert size={12} /> owner: unknown</span>
                  ) : (
                    <EntityLink id={store.owner} label={`Owner: ${entityDisplayName(store.owner)}`} variant="neutral" onOpen={(id) => onOpenEntity(id)} />
                  )}
                </div>
                <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }} title={store.id}>{store.name}</h1>
                {store.notes && <p style={{ margin: "8px 0 0 0", fontSize: 13.5, color: "var(--text-muted)" }}>{renderInlineBackticks(store.notes)}</p>}
              </div>
              <button className="secondary-btn" onClick={() => onOpenMap(store.id)}>
                <Layers size={14} /> Show on System Map
              </button>
            </div>
          </div>
        </div>

        <div className="detail-body">
          <div className="detail-inner">
            <div className="grid-2">
              <div className="section-card">
                <div className="section-title">Writers ({uniqueWriterIds.length})</div>
                {uniqueWriterIds.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No services currently write directly to this store.</div>
                ) : (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {uniqueWriterIds.map((id) => (
                      <EntityLink key={id} id={id} label={entityDisplayName(id)} onOpen={(x) => onOpenEntity(x)} />
                    ))}
                  </div>
                )}
              </div>
              <div className="section-card">
                <div className="section-title">Readers ({uniqueReaderIds.length})</div>
                {uniqueReaderIds.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No services currently read directly from this store.</div>
                ) : (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {uniqueReaderIds.map((id) => (
                      <EntityLink key={id} id={id} label={entityDisplayName(id)} onOpen={(x) => onOpenEntity(x)} />
                    ))}
                  </div>
                )}
              </div>
            </div>

            <DatabaseSchemaView
              tables={combinedTables}
              viewMode={dbView}
              onChangeViewMode={(m) => {
                setDbView(m);
                onRoutePatch?.({ dbview: m });
              }}
              selectedTableName={selectedTableName}
              onSelectTable={(t) => {
                setSelectedTableName(t);
                onRoutePatch?.({ table: t });
              }}
              onInspectTable={(t) => {
                setSelectedTableName(t);
                setDbView("tables");
                onRoutePatch?.({ table: t, dbview: "tables" });
              }}
              diffByEntity={diffMap}
            />
          </div>
        </div>
      </div>
    );
  }

  // ── 3. FULL MESSAGE QUEUE / TOPIC VIEW (`topic:*`) ────────────────────────
  if (topicMatch) {
    const { sys, topic } = topicMatch;
    const publishers = activeEdges.filter((e) => e.to === topic.id && e.kind === "publish");
    const consumers = activeEdges.filter((e) => e.from === topic.id && e.kind === "consume");
    const uniquePublisherIds = [...new Set(publishers.map((p) => p.from))];
    const uniqueConsumerIds = [...new Set(consumers.map((c) => c.to))];
    const baselinePublisherIds = new Set(
      space.edges.filter((e) => e.to === topic.id && e.kind === "publish").map((e) => e.from),
    );
    const baselineConsumerIds = new Set(
      space.edges.filter((e) => e.from === topic.id && e.kind === "consume").map((e) => e.to),
    );
    const showSystemCrumb = Boolean(sys && space.config.name.trim().toLowerCase() !== sys.system.name.trim().toLowerCase());
    const sortedMessages = [...(topic.messages ?? [])].sort((a, b) => {
      const aChanged = diffMap.has(a.id) ? 1 : 0;
      const bChanged = diffMap.has(b.id) ? 1 : 0;
      return bChanged - aChanged;
    });
    const topicEventChanges = showingProposed
      ? (fromCapability?.topology?.components ?? []).flatMap((c) =>
          (c.work_items ?? []).flatMap((wi) =>
            (wi.event_changes ?? [])
              .filter(
                (ec) =>
                  ec.topic === topic.id ||
                  ec.topic === topic.id.replace(/^topic:/, "") ||
                  ec.event.startsWith(`message:${topic.id.replace(/^topic:/, "")}/`),
              )
              .map((ec) => ({ ...ec, ownerId: c.target })),
          ),
        )
      : [];

    return (
      <div className="detail-page">
        {planContextBanner}
        <div className="breadcrumb-bar">
          <div className="breadcrumbs">
            <button className="breadcrumb-btn" onClick={() => onOpenMap()}>{space.config.name}</button>
            {showSystemCrumb && sys && (
              <>
                <span>/</span>
                <button className="breadcrumb-btn" onClick={() => onOpenEntity(sys.id)}>{sys.system.name}</button>
              </>
            )}
            <span>/</span>
            <strong style={{ color: "var(--text)" }}>{topic.name}</strong>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="secondary-btn" onClick={onBack}><ArrowLeft size={14} /> Back</button>
          </div>
        </div>

        <div className="detail-hero" style={{ paddingBottom: 20 }}>
          <div className="detail-hero-inner">
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
              <div>
                <div style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                  <span className="badge violet">Event Stream · {topic.form}</span>
                  {showingProposed ? entityDiffBadge(topic.id) : <span className="badge">Current System</span>}
                  {topic.tech && <span className="badge">{renderInlineBackticks(topic.tech)}</span>}
                  {topic.owner !== "unknown" && <EntityLink id={topic.owner} label={`Owner: ${entityDisplayName(topic.owner)}`} variant="neutral" onOpen={(id) => onOpenEntity(id)} />}
                </div>
                <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }} title={topic.id}>{topic.name}</h1>
              </div>
              <button className="secondary-btn" onClick={() => onOpenMap(topic.id)}>
                <Layers size={14} /> Show on System Map
              </button>
            </div>
          </div>
        </div>

        <div className="detail-body">
          <div className="detail-inner">
            {topicEventChanges.length > 0 && (
              <div
                className="section-card"
                style={{
                  borderLeft: "4px solid var(--accent)",
                  background: "var(--accent-soft)",
                  borderColor: "var(--accent-border)",
                }}
              >
                <div className="section-title" style={{ color: "var(--accent-ink)" }}>
                  Planned Event Changes in This Capability ({topicEventChanges.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {topicEventChanges.map((ec, i) => (
                    <div
                      key={`${ec.event}-${ec.topic}-${i}`}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        flexWrap: "wrap",
                        padding: "7px 10px",
                        borderRadius: 7,
                        background: "var(--surface)",
                        border: "1px solid var(--border)",
                        fontSize: 12.5,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span className={`badge ${ec.change_kind === "added" ? "emerald" : ec.change_kind === "removed" ? "rose" : "amber"}`}>
                          {ec.change_kind === "added" ? "+ Added" : ec.change_kind === "removed" ? "- Removed" : "~ Updated"}
                        </span>
                        <strong>{ec.event ? humanizeId(ec.event) : topic.name}</strong>
                        <span className="badge" style={{ fontSize: 10 }}>{ec.direction}</span>
                        {ec.summary && <span style={{ color: "var(--text-muted)" }}>{renderInlineBackticks(ec.summary)}</span>}
                      </div>
                      <EntityLink id={ec.ownerId} label={entityDisplayName(ec.ownerId)} variant="neutral" onOpen={(x) => onOpenEntity(x)} />
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid-2">
              <div className="section-card">
                <div className="section-title">Publishers ({uniquePublisherIds.length})</div>
                {uniquePublisherIds.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No services currently publish to this stream.</div>
                ) : (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {uniquePublisherIds.map((id) => {
                      const isNewPub = showingProposed && !baselinePublisherIds.has(id);
                      return (
                        <span key={id} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <EntityLink id={id} label={entityDisplayName(id)} onOpen={(x) => onOpenEntity(x)} />
                          {isNewPub && <span className="badge emerald" style={{ fontSize: 10 }}>+ Added</span>}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="section-card">
                <div className="section-title">Consumers ({uniqueConsumerIds.length})</div>
                {uniqueConsumerIds.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No services currently consume from this stream.</div>
                ) : (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {uniqueConsumerIds.map((id) => {
                      const isNewCon = showingProposed && !baselineConsumerIds.has(id);
                      return (
                        <span key={id} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <EntityLink id={id} label={entityDisplayName(id)} onOpen={(x) => onOpenEntity(x)} />
                          {isNewCon && <span className="badge emerald" style={{ fontSize: 10 }}>+ Added</span>}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="section-card">
              <div className="section-title">Events &amp; Messages ({sortedMessages.length})</div>
              {sortedMessages.map((m) => {
                const msgDiff = diffMap.get(m.id);
                const msgTitle = (m as { name?: string }).name ?? humanizeId(m.id);
                return (
                  <div
                    key={m.id}
                    style={{
                      padding: "10px 8px",
                      borderBottom: "1px solid var(--border)",
                      background:
                        msgDiff === "added"
                          ? "var(--emerald-soft)"
                          : msgDiff === "modified"
                            ? "var(--amber-soft)"
                            : msgDiff === "removed"
                              ? "var(--rose-soft)"
                              : undefined,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <span
                        style={{
                          fontWeight: 700,
                          fontSize: 13.5,
                          textDecoration: msgDiff === "removed" ? "line-through" : undefined,
                          color: msgDiff === "removed" ? "var(--rose-ink)" : undefined,
                        }}
                        title={m.id}
                      >
                        {msgTitle}
                      </span>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {msgDiff && (
                          <span className={`badge ${msgDiff === "added" ? "emerald" : msgDiff === "modified" ? "amber" : "rose"}`}>
                            {msgDiff === "added" ? "+ Added" : msgDiff === "modified" ? "~ Updated" : "- Removed"}
                          </span>
                        )}
                        <span className="badge indigo">{m.semantics}</span>
                      </div>
                    </div>
                    {m.summary && <p style={{ margin: "4px 0 0 0", fontSize: 13, color: "var(--text-muted)" }}>{renderInlineBackticks(m.summary)}</p>}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── 4. FULL EXTERNAL OR SYSTEM VIEW ───────────────────────────────────────
  if (externalMatch || systemMatch) {
    const title = externalMatch?.external.name ?? systemMatch!.system.name;
    const summary = externalMatch?.external.summary ?? systemMatch!.system.purpose;
    const interfaces = externalMatch?.contracts.interfaces ?? systemMatch?.stub_contracts?.interfaces ?? [];

    return (
      <div className="detail-page">
        {planContextBanner}
        <div className="breadcrumb-bar">
          <div className="breadcrumbs">
            <button className="breadcrumb-btn" onClick={() => onOpenMap()}>{space.config.name}</button>
            <span>/</span>
            <strong style={{ color: "var(--text)" }}>{title}</strong>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="secondary-btn" onClick={onBack}><ArrowLeft size={14} /> Back</button>
          </div>
        </div>

        <div className="detail-hero" style={{ paddingBottom: 20 }}>
          <div className="detail-hero-inner">
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
              <div>
                <div style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                  {externalMatch ? (
                    <span className="badge"><Globe size={12} /> External 3rd-Party</span>
                  ) : (
                    <span className={`badge ${systemMatch!.system.mapped ? "indigo" : "amber"}`}>
                      {systemMatch!.system.mapped ? "System" : "Unmapped Stub System"}
                    </span>
                  )}
                  {!showingProposed && <span className="badge">Current System</span>}
                  {externalMatch?.external.doc_root && (
                    <a href={externalMatch.external.doc_root} target="_blank" rel="noreferrer" className="entity-link neutral">
                      Documentation <ExternalLink size={11} />
                    </a>
                  )}
                </div>
                <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }} title={entityId}>{title}</h1>
                <p style={{ margin: "8px 0 0 0", fontSize: 13.5, color: "var(--text-muted)", maxWidth: 740 }}>{summary}</p>
              </div>
              <button className="secondary-btn" onClick={() => onOpenMap(entityId)}>
                <Layers size={14} /> Show on System Map
              </button>
            </div>
          </div>
        </div>

        <div className="detail-body">
          <div className="detail-inner">
            {systemMatch && systemMatch.components.length > 0 && (
              <div className="section-card">
                <div className="section-title">Components ({systemMatch.components.length})</div>
                <div className="grid-2">
                  {systemMatch.components.map((c) => {
                    const cDiff = showingProposed ? resolveEntityDiff(c.id) : undefined;
                    return (
                      <button
                        key={c.id}
                        className="section-card"
                        style={{
                          textAlign: "left",
                          cursor: "pointer",
                          background: "var(--bg)",
                          borderLeft:
                            cDiff === "added"
                              ? "3px solid var(--emerald)"
                              : cDiff === "modified"
                                ? "3px solid var(--amber)"
                                : cDiff === "removed"
                                  ? "3px solid var(--rose)"
                                  : undefined,
                        }}
                        onClick={() => onOpenEntity(c.id)}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong>{c.component.name}</strong>
                          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                            {showingProposed && entityDiffBadge(c.id)}
                            <span className="badge">{c.component.kind}</span>
                          </div>
                        </div>
                        {c.component.tech && (
                          <div style={{ color: "var(--text-faint)", fontSize: 11.5, marginTop: 2 }}>{c.component.tech}</div>
                        )}
                        {c.component.does && <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 6 }}>{renderInlineBackticks(c.component.does)}</div>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {systemMatch && (systemMatch.stores.length > 0 || systemMatch.topics.length > 0) && (
              <div className="grid-2">
                {systemMatch.stores.length > 0 && (
                  <div className="section-card">
                    <div className="section-title">Databases &amp; Stores ({systemMatch.stores.length})</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {systemMatch.stores.map((st) => {
                        const tblCount = getStoreTables(space, st, diffMap).length;
                        const stDiff = showingProposed ? resolveEntityDiff(st.id) : undefined;
                        return (
                          <button
                            key={st.id}
                            className="section-card"
                            style={{
                              textAlign: "left",
                              cursor: "pointer",
                              background: "var(--bg)",
                              borderLeft:
                                stDiff === "added"
                                  ? "3px solid var(--emerald)"
                                  : stDiff === "modified"
                                    ? "3px solid var(--amber)"
                                    : stDiff === "removed"
                                      ? "3px solid var(--rose)"
                                      : undefined,
                            }}
                            onClick={() => onOpenEntity(st.id)}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <strong>{st.name}</strong>
                              <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                                {showingProposed && entityDiffBadge(st.id)}
                                <span className="badge teal">{tblCount} {tblCount === 1 ? "table" : "tables"}</span>
                              </div>
                            </div>
                            {st.tech && (
                              <div style={{ color: "var(--text-faint)", fontSize: 11.5, marginTop: 2 }}>
                                {st.tech}
                              </div>
                            )}
                            {st.notes && <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 5 }}>{renderInlineBackticks(st.notes)}</div>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {systemMatch.topics.length > 0 && (
                  <div className="section-card">
                    <div className="section-title">Message Queues &amp; Streams ({systemMatch.topics.length})</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {systemMatch.topics.map((top) => {
                        const topDiff = showingProposed ? resolveEntityDiff(top.id) : undefined;
                        return (
                          <button
                            key={top.id}
                            className="section-card"
                            style={{
                              textAlign: "left",
                              cursor: "pointer",
                              background: "var(--bg)",
                              borderLeft:
                                topDiff === "added"
                                  ? "3px solid var(--emerald)"
                                  : topDiff === "modified"
                                    ? "3px solid var(--amber)"
                                    : topDiff === "removed"
                                      ? "3px solid var(--rose)"
                                      : undefined,
                            }}
                            onClick={() => onOpenEntity(top.id)}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <strong>{top.name}</strong>
                              <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                                {showingProposed && entityDiffBadge(top.id)}
                                <span className="badge violet">{top.messages?.length ?? 0} msgs</span>
                              </div>
                            </div>
                            {top.tech && (
                              <div style={{ color: "var(--text-faint)", fontSize: 11.5, marginTop: 2 }}>
                                {renderInlineBackticks(top.tech)}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {interfaces.length > 0 && (
              <div>
                <div className="section-title">Known API Contracts</div>
                <EntrypointsExplorer
                  interfaces={interfaces}
                  schemas={
                    (externalMatch?.contracts as { readonly schemas?: readonly import("../types").SchemaDef[] } | undefined)?.schemas ??
                    (systemMatch?.stub_contracts as { readonly schemas?: readonly import("../types").SchemaDef[] } | undefined)?.schemas ??
                    []
                  }
                  diffByEntity={diffMap}
                  selectedEntryKey={selectedEndpoint}
                  onSelectEntry={(key) => {
                    setSelectedEndpoint(key);
                    onRoutePatch?.({ endpoint: key });
                  }}
                  onNavigate={(id, opts) => onOpenEntity(id, opts)}
                />
              </div>
            )}

            {(() => {
              const externalCallers = [
                ...new Set(
                  incoming
                    .filter((e) => !systemMatch || e.from_system !== systemMatch.id)
                    .map((e) => e.from),
                ),
              ];
              return (
                <div className="section-card">
                  <div className="section-title">Called By ({externalCallers.length})</div>
                  {externalCallers.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No external callers recorded.</div>
                  ) : (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {externalCallers.map((id) => (
                        <EntityLink key={id} id={id} label={entityDisplayName(id)} onOpen={(x) => onOpenEntity(x)} />
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="detail-page">
      {planContextBanner}
      <div className="breadcrumb-bar">
        <button className="secondary-btn" onClick={onBack}><ArrowLeft size={14} /> Back</button>
      </div>
      <div className="detail-body">
        <div className="detail-inner">
          {hasPlanContext && !showingProposed ? (
            <div className="section-card" style={{ display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>
                <code className="mono">{entityId}</code> does not exist in the current system yet.
              </div>
              <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                This entity is newly added by{" "}
                <strong>{fromCapability ? fromCapability.manifest.title : fromPlan!.manifest.title}</strong>.
              </p>
              <button type="button" className="primary-btn" onClick={() => changeViewState("proposed")}>
                Switch to {toggleProposedLabel}
              </button>
            </div>
          ) : (
            <div className="section-card">Entity <code className="mono">{entityId}</code> was not found in this space.</div>
          )}
        </div>
      </div>
    </div>
  );
}
