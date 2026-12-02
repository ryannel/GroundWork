import ELK from "elkjs/lib/elk.bundled.js";
import { buildPrototypeUrl, IS_STATIC_DEMO } from "../api";
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  GitCompare,
  ListChecks,
  MessageSquarePlus,
  Monitor,
  Moon,
  Palette,
  ShieldCheck,
  Smartphone,
  Sun,
  Upload,
  Workflow,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { EntityNavOptions } from "../router";
import type { LoadedComponent, LoadedPlanPayload, ScreenBlueprintPayload, ScreensApiResponse, SpacePayload } from "../types";
import { FlowWalkthrough } from "./FlowWalkthrough";
import { ProgramBoard } from "./ProgramBoard";
import { EntityLink } from "./shared/EntityLink";
import { InteractiveViewport, type ContentBounds } from "./shared/InteractiveViewport";
import { ScreenWireframeCard } from "./shared/ScreensExplorer";
import { SystemMapCanvas } from "./SystemMapCanvas";

const elk = new ELK();

interface Props {
  space: SpacePayload;
  plan: LoadedPlanPayload;
  initialTab?: string;
  initialOp?: string;
  initialStep?: number;
  initialMode?: "architecture" | "sequence";
  onRouteSync?: (patch: { tab?: string; op?: string; step?: number; mode?: "architecture" | "sequence" }, push?: boolean) => void;
  onRefresh: () => void;
  onOpenEntity: (entityId: string, opts?: string | EntityNavOptions, fromPlanId?: string) => void;
}

function ExecutionDag({
  plan,
  selectedWiId,
  onSelectWi,
}: {
  plan: LoadedPlanPayload;
  selectedWiId: string | null;
  onSelectWi: (id: string) => void;
}) {
  const [nodes, setNodes] = useState<Array<{ id: string; x: number; y: number; w: number; h: number }>>([]);
  const [edges, setEdges] = useState<Array<{ id: string; points: { x: number; y: number }[] }>>([]);
  const [seq, setSeq] = useState(0);

  useEffect(() => {
    const wiSet = new Set(plan.execution.work_items.map((w) => w.id));
    const elkEdges: Array<{ id: string; sources: string[]; targets: string[] }> = [];
    for (const wi of plan.execution.work_items) {
      for (const dep of wi.depends_on ?? []) {
        if (wiSet.has(dep)) {
          elkEdges.push({ id: `${dep}->${wi.id}`, sources: [dep], targets: [wi.id] });
        }
      }
    }
    const graph = {
      id: "exec-dag",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "RIGHT",
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.spacing.nodeNode": "34",
        "elk.layered.spacing.nodeNodeBetweenLayers": "72",
      },
      children: plan.execution.work_items.map((w) => ({ id: w.id, width: 280, height: 118 })),
      edges: elkEdges,
    };
    elk.layout(graph as never).then((res) => {
      setNodes(
        ((res.children ?? []) as Array<{ id: string; x?: number; y?: number; width?: number; height?: number }>).map((n) => ({
          id: n.id,
          x: n.x ?? 0,
          y: n.y ?? 0,
          w: n.width ?? 280,
          h: n.height ?? 118,
        })),
      );
      setEdges(
        ((res.edges ?? []) as Array<{
          id: string;
          sections?: Array<{ startPoint: { x: number; y: number }; bendPoints?: { x: number; y: number }[]; endPoint: { x: number; y: number } }>;
        }>)
          .filter((e) => e.sections?.[0])
          .map((e) => ({
            id: e.id,
            points: [e.sections![0]!.startPoint, ...(e.sections![0]!.bendPoints ?? []), e.sections![0]!.endPoint],
          })),
      );
      setSeq((s) => s + 1);
    });
  }, [plan]);

  const statusByWi = useMemo(() => {
    const m = new Map<string, string>();
    for (const ev of plan.progress?.events ?? []) m.set(ev.work_item, ev.status);
    return m;
  }, [plan.progress]);

  const wiById = useMemo(() => new Map(plan.execution.work_items.map((w) => [w.id, w])), [plan.execution.work_items]);

  const bounds = useMemo<ContentBounds>(() => {
    if (nodes.length === 0) return { minX: 0, minY: 0, width: 700, height: 220 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    }
    return { minX, minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
  }, [nodes]);

  return (
    <div className="section-card" style={{ padding: 0, overflow: "hidden", marginBottom: 16 }}>
      <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span className="section-title" style={{ margin: 0 }}>Work Item Dependency DAG</span>
        <span className="badge">{plan.execution.work_items.length} deliveries</span>
      </div>
      <InteractiveViewport
        bounds={bounds}
        fitKey={seq}
        minZoom={0.4}
        maxFitZoom={1.05}
        style={{ flex: "none", height: 260, borderRadius: 0 }}
        hint="Two-finger pan · Pinch to zoom · Click work item to highlight"
        svgDefs={
          <defs>
            <marker id="dag-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#4f46e5" />
            </marker>
          </defs>
        }
      >
        {edges.map((e) => (
          <path
            key={e.id}
            d={e.points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ")}
            fill="none"
            stroke="#4f46e5"
            strokeWidth={2}
            markerEnd="url(#dag-arrow)"
          />
        ))}
        {nodes.map((n) => {
          const wi = wiById.get(n.id);
          if (!wi) return null;
          const status = statusByWi.get(wi.id) ?? "todo";
          const statusColor = status === "done" ? "emerald" : status === "in_progress" ? "amber" : "indigo";
          const targetText = wi.target.repo
            ? `repo: ${wi.target.repo}`
            : wi.target.new_repo
              ? `new_repo: ${wi.target.new_repo}`
              : `external: ${wi.target.external}`;
          return (
            <foreignObject key={n.id} x={n.x} y={n.y} width={n.w} height={n.h}>
              <div
                className={`node-card ${selectedWiId === wi.id ? "selected" : ""}`}
                onClick={() => onSelectWi(wi.id)}
              >
                <div>
                  <div className="node-header">
                    <span className={`badge ${statusColor}`}>{status}</span>
                    <span className="mono" style={{ fontSize: 10, color: "var(--text-faint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {targetText}
                    </span>
                  </div>
                  <div className="node-title" style={{ whiteSpace: "normal", marginTop: 4 }}>{wi.title}</div>
                </div>
                <div className="node-footer">
                  <span className="mono" style={{ fontSize: 10 }}>{wi.id.split("/").pop()}</span>
                  <span className="badge" style={{ fontSize: 10, flexShrink: 0 }}>{wi.milestone.split("/").pop()}</span>
                </div>
              </div>
            </foreignObject>
          );
        })}
      </InteractiveViewport>
    </div>
  );
}

type PlanTab = "overview" | "architecture" | "walkthrough" | "design" | "execution" | "proof";
const VALID_TABS = new Set<string>(["overview", "architecture", "walkthrough", "design", "execution", "proof"]);

function AffectedScreensPanel({
  space,
  plan,
  onOpenEntity,
}: {
  space: SpacePayload;
  plan: LoadedPlanPayload;
  onOpenEntity: (entityId: string, opts?: string | EntityNavOptions, fromPlanId?: string) => void;
}) {
  const [blueprintsByApp, setBlueprintsByApp] = useState<Record<string, readonly ScreenBlueprintPayload[]>>({});

  const affectedApps = useMemo(() => {
    const diffKinds = new Map<string, "added" | "modified" | "removed">();
    const touchedComps = new Set<string>();
    const touchedScreenIds = new Set<string>();

    for (const d of plan.diff) {
      diffKinds.set(d.entity_id, d.kind);
      if (d.entity_id.startsWith("app:") || d.entity_id.startsWith("service:")) {
        touchedComps.add(d.entity_id);
      } else if (d.entity_id.startsWith("screen:")) {
        touchedScreenIds.add(d.entity_id);
      } else {
        // e.g. handler:orders-api/create-order or endpoint:orders-api/...
        const m = d.entity_id.match(/^[a-z]+:([^/#]+)/);
        if (m) {
          touchedComps.add(`service:${m[1]}`);
          touchedComps.add(`app:${m[1]}`);
        }
      }
    }

    const results: Array<{ comp: LoadedComponent; kind: "added" | "modified" | "impacted"; matchedScreens: Set<string> }> = [];
    const seen = new Set<string>();

    for (const sys of plan.after_systems) {
      for (const comp of sys.components) {
        if (comp.component.kind !== "app") continue;
        const matchedScreens = new Set<string>();
        for (const sc of comp.screens?.screens ?? []) {
          const sid = `screen:${sc.route ?? sc.id}`;
          if (touchedScreenIds.has(sid) || touchedScreenIds.has(sc.id)) {
            matchedScreens.add(sid);
          }
        }
        const directDiff = diffKinds.get(comp.id);
        const directlyTouched = Boolean(directDiff) || touchedComps.has(comp.id) || matchedScreens.size > 0;
        const impactedViaEdge =
          !directlyTouched &&
          space.edges.some((e) => e.from === comp.id && touchedComps.has(e.to));

        if ((directlyTouched || impactedViaEdge) && !seen.has(comp.id)) {
          seen.add(comp.id);
          results.push({
            comp,
            kind: directDiff === "added" ? "added" : directlyTouched ? "modified" : "impacted",
            matchedScreens,
          });
        }
      }
    }
    return results;
  }, [plan.diff, plan.after_systems, space.edges]);

  useEffect(() => {
    let cancelled = false;
    for (const item of affectedApps) {
      const codeInfo = space.component_code_info[item.comp.id];
      if (!codeInfo?.home_repo) continue;
      const params = new URLSearchParams({
        workspace: space.workspace.id,
        repo: codeInfo.home_repo,
      });
      if (space.project_id) params.set("project", space.project_id);
      if (codeInfo.package_root?.path && codeInfo.package_root.path !== ".") {
        params.set("pkgRoot", codeInfo.package_root.path);
      }
      fetch(`/api/screens?${params.toString()}`)
        .then((r) => r.json() as Promise<ScreensApiResponse>)
        .then((res) => {
          if (!cancelled && res.available && res.screens.length > 0) {
            setBlueprintsByApp((prev) => ({ ...prev, [item.comp.id]: res.screens }));
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [affectedApps, space.workspace.id, space.project_id, space.component_code_info]);

  if (affectedApps.length === 0) return null;

  return (
    <div style={{ marginTop: 18, display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div>
          <div className="section-title" style={{ margin: 0 }}>
            Affected App Screens — Zero-Build Wireframes ({affectedApps.length}{" "}
            {affectedApps.length === 1 ? "app" : "apps"})
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
            Automatically traced from this plan&apos;s architecture diff and UI-to-API dependencies
          </div>
        </div>
      </div>

      {affectedApps.map(({ comp, kind, matchedScreens }) => {
        const codeInfo = space.component_code_info[comp.id];
        const allBlueprints = blueprintsByApp[comp.id] ?? [];
        const previewScreens =
          matchedScreens.size > 0
            ? allBlueprints.filter((b) => matchedScreens.has(b.surface_id))
            : allBlueprints.slice(0, 3);

        return (
          <div key={comp.id} className="section-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>{comp.component.name}</span>
                <span className="mono" style={{ fontSize: 11.5, color: "var(--text-faint)" }}>{comp.id}</span>
                <span className={`badge ${kind === "added" ? "emerald" : kind === "modified" ? "amber" : "indigo"}`}>
                  {kind === "added" ? "+ Added App" : kind === "modified" ? "Modified App" : "API Impacted"}
                </span>
              </div>
              <button
                className="secondary-btn"
                style={{ padding: "5px 10px", fontSize: 12 }}
                onClick={() => onOpenEntity(comp.id, { tab: "screens" }, plan.id)}
              >
                Open Full Sitemap ({allBlueprints.length || comp.screens?.screens?.length || 0} screens) <ArrowRight size={12} />
              </button>
            </div>

            {previewScreens.length > 0 ? (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 12 }}>
                {previewScreens.map((sc) => (
                  <ScreenWireframeCard
                    key={sc.surface_id}
                    screen={sc}
                    codeInfo={codeInfo}
                    diffKind={matchedScreens.has(sc.surface_id) ? kind : kind === "impacted" ? "impacted" : undefined}
                    compact
                  />
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                {comp.screens?.screens?.length
                  ? `${comp.screens.screens.length} modeled screens — run workspace refresh to extract zero-build AST wireframes.`
                  : "No scanned screen blueprints yet for this app."}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function PlanStudio({
  space,
  plan,
  initialTab,
  initialOp,
  initialStep,
  initialMode,
  onRouteSync,
  onRefresh,
  onOpenEntity,
}: Props) {
  const [tab, setTab] = useState<PlanTab>(
    initialTab && VALID_TABS.has(initialTab) ? (initialTab as PlanTab) : "overview",
  );

  useEffect(() => {
    const nextTab: PlanTab = initialTab && VALID_TABS.has(initialTab) ? (initialTab as PlanTab) : "overview";
    setTab((prev) => (prev === nextTab ? prev : nextTab));
  }, [initialTab]);

  const [selectedWiId, setSelectedWiId] = useState<string | null>(null);
  const [highlightedChangeId, setHighlightedChangeId] = useState<string | null>(null);
  const [highlightedTestId, setHighlightedTestId] = useState<string | null>(null);

  const changeTab = (next: PlanTab) => {
    setTab(next);
    onRouteSync?.({ tab: next }, true);
  };
  const [archMode, setArchMode] = useState<"diff" | "before" | "after">("diff");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(space.systems.filter((s) => s.system.mapped).map((s) => s.id)));
  const [selectedNode, setSelectedNode] = useState<string | null>(null);

  // Design prototype state
  const [activeScreenIdx, setActiveScreenIdx] = useState(0);
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [protoTheme, setProtoTheme] = useState<"light" | "dark">("light");
  const [xray, setXray] = useState(true);
  const [activeState, setActiveState] = useState("default");
  const [compareBaseline, setCompareBaseline] = useState(false);
  const [uploadingBaseline, setUploadingBaseline] = useState(false);

  // Execution view mode
  const [execView, setExecView] = useState<"board" | "dag" | "table">("board");

  // Listen for clickable Architecture X-Ray clicks inside prototype iframe
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.data && typeof ev.data === "object" && ev.data.type === "gw:xray-click" && typeof ev.data.target === "string") {
        const target = ev.data.target as string;
        if (target.includes(":")) {
          onOpenEntity(target, undefined, plan.id);
        }
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [onOpenEntity, plan.id]);

  // Inline review form
  const [reviewTarget, setReviewTarget] = useState(plan.diff[0]?.entity_id ?? plan.id);
  const [reviewBody, setReviewBody] = useState("");
  const [savingReview, setSavingReview] = useState(false);

  const diffMap = useMemo(() => {
    const m = new Map<string, "added" | "modified" | "removed">();
    for (const d of plan.diff) {
      const base = d.entity_id.split("#")[0]!;
      m.set(base, d.kind);
      if (base.startsWith("handler:") || base.startsWith("procedure:") || base.startsWith("schema:")) {
        const compSlug = base.split(":")[1]?.split("/")[0];
        if (compSlug) {
          m.set(`service:${compSlug}`, "modified");
          m.set(`app:${compSlug}`, "modified");
          m.set(`module:${compSlug}`, "modified");
          m.set(`store:${compSlug}`, "modified");
        }
      }
    }
    return m;
  }, [plan.diff]);

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewBody.trim()) return;
    setSavingReview(true);
    try {
      if (IS_STATIC_DEMO) {
        plan.reviews.push({
          id: `review:${plan.slug}/demo-${Date.now()}`,
          target_id: reviewTarget,
          author: "Demo Reviewer (local)",
          created_at: new Date().toISOString(),
          status: "open",
          body: reviewBody.trim(),
        });
        setReviewBody("");
        return;
      }
      await fetch("/api/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace: space.workspace.id,
          project: space.project_id ?? undefined,
          plan_slug: plan.slug,
          target_id: reviewTarget,
          author: "Human Reviewer",
          body: reviewBody.trim(),
        }),
      });
      setReviewBody("");
      onRefresh();
    } finally {
      setSavingReview(false);
    }
  };

  const designScreens = plan.design?.screens ?? [];
  const activeScreen = designScreens[Math.min(activeScreenIdx, Math.max(0, designScreens.length - 1))];
  const wsQuery = `workspace=${encodeURIComponent(space.workspace.id)}${space.project_id ? `&project=${encodeURIComponent(space.project_id)}` : ""}&plan=${encodeURIComponent(plan.slug)}`;
  const protoUrl = activeScreen
    ? buildPrototypeUrl(space.workspace.id, space.project_id, plan.slug, activeScreen.prototype, xray, activeState, protoTheme)
    : null;
  const baselineUrl = activeScreen?.baseline
    ? `/api/plan-asset?${wsQuery}&file=${encodeURIComponent(activeScreen.baseline)}`
    : null;

  const uploadBaselineFile = async (file: File) => {
    if (!activeScreen) return;
    setUploadingBaseline(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      await fetch("/api/plan-asset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace: space.workspace.id,
          project: space.project_id ?? undefined,
          plan_slug: plan.slug,
          screen_id: activeScreen.screen,
          data_url: dataUrl,
        }),
      });
      onRefresh();
    } finally {
      setUploadingBaseline(false);
    }
  };

  const compiledTokens = plan.compiled_tokens ?? space.design_system?.tokens ?? [];

  return (
    <div className="studio-shell">
      <div className="studio-header">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="mono" style={{ color: "var(--accent)", fontWeight: 600 }}>{plan.id}</span>
            <span className={`badge ${plan.gate_ready.passed ? "emerald" : "amber"}`}>
              {plan.gate_ready.passed ? "Gate: Ready PASS" : `Gate: ${plan.gate_ready.violations.length} items`}
            </span>
            <span className={`badge ${plan.drift.status === "clean_apply" ? "teal" : "rose"}`}>
              Drift: {plan.drift.status}
            </span>
          </div>
          <h2 style={{ margin: "4px 0 0 0", fontSize: 18 }}>{plan.manifest.title}</h2>
        </div>
      </div>

      <div className="studio-subtabs">
        <button className={`subtab ${tab === "overview" ? "active" : ""}`} onClick={() => changeTab("overview")}>
          <ClipboardCheck size={14} /> Overview
        </button>
        <button className={`subtab ${tab === "architecture" ? "active" : ""}`} onClick={() => changeTab("architecture")}>
          <GitCompare size={14} /> 1. Architecture ({plan.diff.length} ops)
        </button>
        <button className={`subtab ${tab === "walkthrough" ? "active" : ""}`} onClick={() => changeTab("walkthrough")}>
          <Workflow size={14} /> Walkthrough &amp; Flows
        </button>
        <button className={`subtab ${tab === "design" ? "active" : ""}`} onClick={() => changeTab("design")}>
          <Palette size={14} /> 2. Design ({plan.design?.screens.length ?? 0})
        </button>
        <button className={`subtab ${tab === "execution" ? "active" : ""}`} onClick={() => changeTab("execution")}>
          <ListChecks size={14} /> 3. Execution ({plan.execution.work_items.length})
        </button>
        <button className={`subtab ${tab === "proof" ? "active" : ""}`} onClick={() => changeTab("proof")}>
          <ShieldCheck size={14} /> 4. Proof ({plan.proof.tests.length})
        </button>
      </div>

      {tab === "walkthrough" ? (
        <FlowWalkthrough
          space={space}
          plan={plan}
          initialOp={initialOp}
          initialStep={initialStep}
          initialMode={initialMode}
          onStateChange={(st) => onRouteSync?.({ tab: "walkthrough", ...st }, false)}
          onOpenEntity={onOpenEntity}
        />
      ) : tab === "architecture" ? (
        <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>
          <div style={{ flex: 1, display: "flex", flexDirection: "column", position: "relative" }}>
            <SystemMapCanvas
              systems={archMode === "before" ? space.systems : plan.after_systems}
              externals={space.externals}
              unassignedStores={space.unassigned_stores}
              unassignedTopics={space.unassigned_topics}
              edges={archMode === "before" ? space.edges : plan.after_edges}
              evidence={space.evidence}
              componentCodeInfo={space.component_code_info}
              selectedId={selectedNode}
              onSelect={setSelectedNode}
              onClearSelection={() => setSelectedNode(null)}
              onOpenFullView={(id) => onOpenEntity(id, undefined, plan.id)}
              expandedSystems={expanded}
              onToggleExpand={(id) =>
                setExpanded((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                })
              }
              diffByEntity={archMode === "diff" ? diffMap : undefined}
              toolbarExtra={
                <div className="pill-group">
                  {(["before", "diff", "after"] as const).map((m) => (
                    <button key={m} className={`icon-btn ${archMode === m ? "active" : ""}`} onClick={() => setArchMode(m)}>
                      {m.toUpperCase()}
                    </button>
                  ))}
                </div>
              }
            />
          </div>
          <aside className="inspector" style={{ width: 400 }}>
            <div className="inspector-header">
              <div>
                <div className="section-title" style={{ margin: 0 }}>Overlay Diff ({plan.diff.length})</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>Surgical tree-aware ops + additions</div>
              </div>
            </div>
            <div className="inspector-body">
              {plan.diff.map((d, i) => {
                const isHl = highlightedChangeId === d.change_id;
                return (
                  <div
                    key={i}
                    role="button"
                    tabIndex={0}
                    className="section-card"
                    style={{
                      cursor: "pointer",
                      borderColor: isHl ? "var(--accent)" : undefined,
                      boxShadow: isHl ? "0 0 0 3px rgba(79,70,229,0.14)" : undefined,
                    }}
                    onClick={() => onOpenEntity(d.entity_id, undefined, plan.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenEntity(d.entity_id, undefined, plan.id);
                      }
                    }}
                    title={`Inspect ${d.entity_id} in Plan Preview`}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                      <span className={`badge ${d.kind === "added" ? "emerald" : d.kind === "modified" ? "amber" : "rose"}`}>
                        {d.kind === "added" ? "+ Added" : d.kind}
                      </span>
                      <span className="mono" style={{ fontSize: 10.5, color: "var(--text-faint)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {d.change_id} <ArrowUpRight size={11} />
                      </span>
                    </div>
                    <div className="mono" style={{ fontWeight: 600, color: "var(--accent)" }}>{d.entity_id}</div>
                    {d.detail && <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>{d.detail}</div>}
                  </div>
                );
              })}
              {(plan.changes.relies_on?.length ?? 0) > 0 && (
                <div className="section-card">
                  <div className="section-title">Relies On (Drift-Locked)</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {plan.changes.relies_on!.map((r) => (
                      <div key={r}>
                        <EntityLink id={r} variant="neutral" onOpen={(id) => onOpenEntity(id, undefined, plan.id)} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </aside>
        </div>
      ) : (
        <div className="studio-content">
          {tab === "overview" && (
            <div style={{ maxWidth: 1220, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
              {/* 4-Pillar Quick Jump Strip (Linear / GitHub PR Overview pattern) */}
              <div className="stat-strip">
                <button className="stat-card" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => changeTab("architecture")}>
                  <div className="stat-label">1. Architecture</div>
                  <div className="stat-value" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>{plan.diff.length} ops</span>
                    <ArrowRight size={15} color="var(--accent)" />
                  </div>
                </button>
                <button className="stat-card" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => changeTab("walkthrough")}>
                  <div className="stat-label">Interactive Walkthrough</div>
                  <div className="stat-value" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>Step Flow</span>
                    <ArrowRight size={15} color="var(--accent)" />
                  </div>
                </button>
                <button className="stat-card" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => changeTab("design")}>
                  <div className="stat-label">2. Design</div>
                  <div className="stat-value" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>
                      {designScreens.length} {designScreens.length === 1 ? "screen" : "screens"}
                      {(plan.design?.artifacts?.length ?? 0) > 0 ? ` · ${plan.design!.artifacts!.length} artifacts` : ""}
                    </span>
                    <ArrowRight size={15} color="var(--accent)" />
                  </div>
                </button>
                <button className="stat-card" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => changeTab("execution")}>
                  <div className="stat-label">3. Execution</div>
                  <div className="stat-value" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>{plan.execution.work_items.length} items</span>
                    <ArrowRight size={15} color="var(--accent)" />
                  </div>
                </button>
                <button className="stat-card" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => changeTab("proof")}>
                  <div className="stat-label">4. Proof</div>
                  <div className="stat-value" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>{plan.proof.tests.length} tests</span>
                    <ArrowRight size={15} color="var(--accent)" />
                  </div>
                </button>
              </div>

              <div className="grid-2">
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <div className="section-card">
                    <div className="section-title">Scope &amp; Problem</div>
                    <p style={{ margin: "0 0 8px 0", fontSize: 13.5, lineHeight: 1.55 }}>{plan.manifest.problem.summary}</p>
                    {plan.manifest.problem.why && (
                      <p style={{ margin: "0 0 10px 0", fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5 }}>{plan.manifest.problem.why}</p>
                    )}
                    {(plan.manifest.problem.outcomes?.length ?? 0) > 0 && (
                      <div style={{ marginTop: 8 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--emerald)", marginBottom: 4 }}>In-Scope Outcomes</div>
                        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.5 }}>
                          {plan.manifest.problem.outcomes!.map((o, i) => <li key={i}>{o}</li>)}
                        </ul>
                      </div>
                    )}
                    {(plan.manifest.problem.must_not_change?.length ?? 0) > 0 && (
                      <div style={{ marginTop: 8 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--amber)", marginBottom: 4 }}>Must Not Change (Invariants)</div>
                        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.5 }}>
                          {plan.manifest.problem.must_not_change!.map((m, i) => <li key={i}>{m}</li>)}
                        </ul>
                      </div>
                    )}
                    {(plan.manifest.problem.non_goals?.length ?? 0) > 0 && (
                      <div style={{ marginTop: 8 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--text-faint)", marginBottom: 4 }}>Non-Goals</div>
                        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
                          {plan.manifest.problem.non_goals!.map((ng, i) => <li key={i}>{ng}</li>)}
                        </ul>
                      </div>
                    )}
                  </div>

                  {(plan.manifest.decisions?.length ?? 0) > 0 && (
                    <div className="section-card">
                      <div className="section-title">Decision Records ({plan.manifest.decisions!.length})</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        {plan.manifest.decisions!.map((d) => (
                          <div key={d.id} style={{ padding: "8px 10px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface-muted)" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <span style={{ fontWeight: 700, fontSize: 13 }}>{d.title}</span>
                              <div style={{ display: "flex", gap: 4 }}>
                                {d.reversibility && (
                                  <span className={`badge ${d.reversibility === "one-way" ? "rose" : "teal"}`} style={{ fontSize: 10 }}>
                                    {d.reversibility}
                                  </span>
                                )}
                                <span className="badge indigo" style={{ fontSize: 10 }}>{d.status}</span>
                              </div>
                            </div>
                            {d.choice && <div style={{ fontSize: 12.5, marginTop: 4 }}>{d.choice}</div>}
                            {d.rationale && <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 3 }}>{d.rationale}</div>}
                            {(d.rejected?.length ?? 0) > 0 && (
                              <div style={{ marginTop: 6, fontSize: 11.5, color: "var(--text-muted)" }}>
                                <strong>Rejected:</strong>{" "}
                                {d.rejected!.map((r, i) => (
                                  <span key={i}>
                                    {i > 0 ? " · " : ""}
                                    <code>{r.option}</code> ({r.why_not})
                                  </span>
                                ))}
                              </div>
                            )}
                            {(d.affects?.length ?? 0) > 0 && (
                              <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 6 }}>
                                {d.affects!.map((a) => (
                                  <EntityLink key={a} id={a} variant="neutral" onOpen={(id) => onOpenEntity(id, undefined, plan.id)} />
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="section-card">
                    <div className="section-title">Affected Entities ({plan.diff.length})</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                      {plan.diff.map((d, idx) => (
                        <div key={idx} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <EntityLink id={d.entity_id} onOpen={(id) => onOpenEntity(id, undefined, plan.id)} />
                          <span className={`badge ${d.kind === "added" ? "emerald" : d.kind === "modified" ? "amber" : "rose"}`}>
                            {d.kind === "added" ? "+ Added" : d.kind}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <div className="section-card">
                    <div className="section-title">Maturity Gate (Ready)</div>
                    {plan.gate_ready.passed ? (
                      <div style={{ color: "var(--emerald)", fontSize: 13, fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                        <CheckCircle2 size={16} /> All 6 cross-pillar gates passed.
                      </div>
                    ) : (
                      plan.gate_ready.violations.filter((v) => v.severity === "error").map((v, i) => (
                        <div key={i} style={{ color: "var(--rose)", fontSize: 12.5, marginBottom: 4, display: "flex", alignItems: "center", gap: 6 }}>
                          <XCircle size={14} /> <strong>[{v.gate}]</strong> {v.message}
                        </div>
                      ))
                    )}
                    {plan.gate_ready.violations.filter((v) => v.severity === "warning").map((v, i) => (
                      <div key={`w-${i}`} style={{ color: "var(--amber)", fontSize: 12, marginTop: 6, lineHeight: 1.45 }}>
                        <strong>[{v.gate}]</strong> {v.message}
                      </div>
                    ))}
                  </div>

                  <div className="section-card">
                    <div className="section-title">Named Pillar Sign-Offs</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                      {Object.entries(plan.manifest.signoffs ?? {}).map(([pillar, s]) => (
                        <div key={pillar} style={{ padding: "7px 10px", borderRadius: 7, background: "var(--surface-muted)", border: "1px solid var(--border)" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span className="badge emerald">
                              <CheckCircle2 size={11} /> {pillar}: {s.by} ({s.at})
                            </span>
                          </div>
                          {s.note && <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4, lineHeight: 1.4 }}>{s.note}</div>}
                        </div>
                      ))}
                    </div>
                  </div>

                  {(plan.manifest.questions?.length ?? 0) > 0 && (
                    <div className="section-card">
                      <div className="section-title">Questions ({plan.manifest.questions!.length})</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {plan.manifest.questions!.map((q) => (
                          <div key={q.id} style={{ padding: "8px 10px", borderRadius: 8, background: "var(--surface-muted)", border: "1px solid var(--border)" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                              <span style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.4 }}>{q.text}</span>
                              <span className={`badge ${q.status === "answered" ? "emerald" : "amber"}`} style={{ fontSize: 10, flexShrink: 0 }}>
                                {q.status}
                              </span>
                            </div>
                            {q.answer && <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4, lineHeight: 1.45 }}>{q.answer}</div>}
                            {(q.blocks_milestone?.length ?? 0) > 0 && (
                              <div className="mono" style={{ fontSize: 11, color: "var(--amber)", marginTop: 4 }}>
                                Blocks milestone: {q.blocks_milestone!.map((m) => m.replace(/^milestone:[^/]+\//, "")).join(", ")}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {(plan.manifest.risks?.length ?? 0) > 0 && (
                    <div className="section-card">
                      <div className="section-title">Risks &amp; Mitigations ({plan.manifest.risks!.length})</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {plan.manifest.risks!.map((r) => (
                          <div key={r.id} style={{ padding: "8px 10px", borderRadius: 8, background: "var(--surface-muted)", border: "1px solid var(--border)" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                              <span style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.4 }}>{r.description}</span>
                              <span className={`badge ${r.severity === "high" ? "rose" : r.severity === "medium" ? "amber" : "teal"}`} style={{ fontSize: 10, flexShrink: 0 }}>
                                {r.severity}
                              </span>
                            </div>
                            {r.mitigation && (
                              <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4, lineHeight: 1.45 }}>
                                <strong>Mitigation:</strong> {r.mitigation}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {(plan.manifest.assumptions?.length ?? 0) > 0 && (
                    <div className="section-card">
                      <div className="section-title">Assumptions ({plan.manifest.assumptions!.length})</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {plan.manifest.assumptions!.map((a) => (
                          <div key={a.id} style={{ fontSize: 12.5, padding: "6px 8px", borderLeft: "3px solid var(--amber)", background: "var(--surface-muted)", borderRadius: 4 }}>
                            <div style={{ fontWeight: 600 }}>{a.statement}</div>
                            {a.if_wrong && <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>If wrong: {a.if_wrong}</div>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="section-card">
                    <div className="section-title">Inline Review Notes ({plan.reviews.length}) — Human → Agent Loop</div>
                    {plan.reviews.map((r) => (
                      <div key={r.id} style={{ padding: "10px 12px", background: "var(--bg)", borderRadius: 8, marginBottom: 8, border: "1px solid var(--border)" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <EntityLink id={r.target_id} onOpen={(id) => onOpenEntity(id, undefined, plan.id)} />
                          <span className="badge amber">{r.status}</span>
                        </div>
                        <div style={{ fontSize: 12.5, marginTop: 6, lineHeight: 1.5 }}>{r.body}</div>
                        <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 4 }}>— {r.author}</div>
                      </div>
                    ))}
                    <form onSubmit={handleSubmitReview} style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
                      <input
                        className="select mono"
                        style={{ width: "100%", maxWidth: "100%" }}
                        value={reviewTarget}
                        onChange={(e) => setReviewTarget(e.target.value)}
                        placeholder="Target canonical ID (e.g. handler:orders-api/create-order#save-hold-expiry)"
                      />
                      <textarea
                        rows={2}
                        value={reviewBody}
                        onChange={(e) => setReviewBody(e.target.value)}
                        placeholder="Pin a review note for the agent (saved directly to reviews/<note>.yaml)…"
                        style={{
                          border: "1px solid var(--border-strong)",
                          borderRadius: 7,
                          padding: 8,
                          fontFamily: "var(--sans)",
                          fontSize: 12.5,
                          background: "var(--bg)",
                          color: "var(--text)",
                        }}
                      />
                      <button
                        type="submit"
                        disabled={savingReview || !reviewBody.trim()}
                        className="primary-btn"
                        style={{ alignSelf: "flex-start" }}
                      >
                        <MessageSquarePlus size={14} /> {savingReview ? "Saving…" : "Pin Review Note"}
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === "design" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {!plan.manifest.pillars.design.applicable ? (
                <div className="section-card">
                  <div className="section-title">Design Pillar Not Applicable — Contract &amp; Surface Diff</div>
                  <p style={{ margin: "0 0 12px 0", fontSize: 13, color: "var(--text-muted)" }}>{plan.manifest.pillars.design.reason}</p>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {plan.diff.map((d, idx) => (
                      <div key={idx} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "6px 8px", border: "1px solid var(--border)", borderRadius: 6 }}>
                        <EntityLink id={d.entity_id} onOpen={(id) => onOpenEntity(id, undefined, plan.id)} />
                        <span className={`badge ${d.kind === "added" ? "emerald" : d.kind === "modified" ? "amber" : "rose"}`}>{d.kind}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {/* Multi-screen switcher & screen flows */}
                  {designScreens.length > 1 && (
                    <div className="section-card" style={{ padding: "10px 14px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--text-faint)", textTransform: "uppercase" }}>Screens ({designScreens.length})</span>
                        {designScreens.map((sc, idx) => (
                          <button
                            key={sc.screen}
                            className={`icon-btn ${idx === activeScreenIdx ? "active" : ""}`}
                            onClick={() => {
                              setActiveScreenIdx(idx);
                              setActiveState(sc.states[0]?.id ?? "default");
                              setCompareBaseline(false);
                            }}
                          >
                            <span className="mono">{sc.screen.replace(/^screen:[^/]+\//, "")}</span>
                          </button>
                        ))}
                      </div>
                      {(plan.design?.flows?.length ?? 0) > 0 && (
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                          <span style={{ fontSize: 11, color: "var(--text-faint)" }}>Flows:</span>
                          {plan.design!.flows!.map((fl) => (
                            <span key={fl.id} className="badge indigo" style={{ fontSize: 11 }}>
                              {fl.name} ({fl.transitions.length} steps)
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Greenfield Direction Explorations (side-by-side compare) */}
                  {(plan.design?.explorations?.length ?? 0) > 0 && (
                    <div className="section-card">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                        <div className="section-title" style={{ margin: 0 }}>Direction Explorations ({plan.design!.explorations!.length})</div>
                        {plan.design?.locked_direction && (
                          <span className="badge emerald">Locked: {plan.design.locked_direction}</span>
                        )}
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 12 }}>
                        {plan.design!.explorations!.map((exp) => {
                          const expUrl = `/api/prototype?${wsQuery}&file=${encodeURIComponent(exp.preview)}&theme=${protoTheme}${exp.tokens_candidate ? `&tokens=${encodeURIComponent(exp.tokens_candidate)}` : ""}`;
                          const isLocked = plan.design?.locked_direction === exp.id;
                          return (
                            <div key={exp.id} style={{ border: `1.5px solid ${isLocked ? "var(--emerald)" : "var(--border)"}`, borderRadius: 10, overflow: "hidden" }}>
                              <div style={{ padding: "8px 10px", background: "var(--surface-muted)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                <span style={{ fontWeight: 700, fontSize: 12.5 }}>{exp.label}</span>
                                {isLocked && <span className="badge emerald" style={{ fontSize: 10 }}>Selected</span>}
                              </div>
                              <iframe title={exp.label} src={expUrl} sandbox="allow-scripts" style={{ width: "100%", height: 240, border: "none", background: "#fff" }} />
                              {exp.rationale && <div style={{ padding: "6px 10px", fontSize: 11.5, color: "var(--text-muted)" }}>{exp.rationale}</div>}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Active Screen Prototype Stage */}
                  {activeScreen && protoUrl && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 340px", gap: 16 }}>
                      <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
                        <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span className="mono" style={{ fontWeight: 700 }}>{activeScreen.screen}</span>
                            <span className="badge indigo">fidelity: {activeScreen.fidelity}</span>
                          </div>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <button className={`icon-btn ${viewport === "desktop" ? "active" : ""}`} onClick={() => setViewport("desktop")}>
                              <Monitor size={14} /> Desktop
                            </button>
                            <button className={`icon-btn ${viewport === "mobile" ? "active" : ""}`} onClick={() => setViewport("mobile")}>
                              <Smartphone size={14} /> Mobile
                            </button>
                            <button className={`icon-btn ${protoTheme === "dark" ? "active" : ""}`} onClick={() => setProtoTheme((t) => (t === "light" ? "dark" : "light"))}>
                              {protoTheme === "dark" ? <Moon size={14} /> : <Sun size={14} />} {protoTheme === "dark" ? "Dark" : "Light"}
                            </button>
                            <button className={`icon-btn ${xray ? "active" : ""}`} onClick={() => setXray((x) => !x)}>
                              <Eye size={14} /> X-Ray
                            </button>
                            {baselineUrl && (
                              <button className={`icon-btn ${compareBaseline ? "active" : ""}`} onClick={() => setCompareBaseline((b) => !b)}>
                                <GitCompare size={14} /> {compareBaseline ? "Split" : "Baseline"}
                              </button>
                            )}
                            <label className="icon-btn" style={{ cursor: "pointer" }} title="Upload or drop brownfield baseline screenshot">
                              <Upload size={14} /> {uploadingBaseline ? "Saving…" : "Baseline PNG"}
                              <input
                                type="file"
                                accept="image/png,image/webp,image/jpeg"
                                style={{ display: "none" }}
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  if (f) void uploadBaselineFile(f);
                                }}
                              />
                            </label>
                          </div>
                        </div>
                        <div style={{ padding: 16, background: "var(--proto-stage)", display: "flex", justifyContent: "center", gap: 14, flexWrap: "wrap" }}>
                          {compareBaseline && baselineUrl && (
                            <div style={{ flex: "1 1 320px", display: "flex", flexDirection: "column", gap: 6 }}>
                              <div className="badge" style={{ alignSelf: "flex-start" }}>Before (Baseline)</div>
                              <img
                                src={baselineUrl}
                                alt={`${activeScreen.screen} baseline`}
                                style={{ width: "100%", maxHeight: 620, objectFit: "contain", border: "1px solid #cbd5e1", borderRadius: 10, background: "#fff" }}
                              />
                            </div>
                          )}
                          <div style={{ flex: compareBaseline ? "1 1 320px" : "0 1 auto", width: compareBaseline ? undefined : viewport === "mobile" ? 390 : "100%", display: "flex", flexDirection: "column", gap: 6 }}>
                            {compareBaseline && <div className="badge emerald" style={{ alignSelf: "flex-start" }}>After (Proposed)</div>}
                            <iframe
                              title={activeScreen.screen}
                              src={protoUrl}
                              sandbox="allow-scripts"
                              style={{
                                width: "100%",
                                height: 620,
                                border: "1px solid #cbd5e1",
                                borderRadius: 10,
                                background: protoTheme === "dark" ? "#0f172a" : "#fff",
                              }}
                            />
                          </div>
                        </div>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                        <div className="section-card">
                          <div className="section-title">Screen States</div>
                          {activeScreen.states.map((st) => (
                            <button
                              key={st.id}
                              className={`icon-btn ${activeState === st.id ? "active" : ""}`}
                              style={{
                                width: "100%",
                                height: "auto",
                                padding: "7px 10px",
                                justifyContent: "space-between",
                                alignItems: "flex-start",
                                gap: 10,
                                marginBottom: 4,
                                border: "1px solid var(--border)",
                                textAlign: "left",
                                whiteSpace: "normal",
                                lineHeight: 1.35,
                              }}
                              onClick={() => setActiveState(st.id)}
                            >
                              <span className="mono" style={{ whiteSpace: "nowrap", flexShrink: 0 }}>{st.id}</span>
                              <span style={{ fontSize: 11, textAlign: "right", wordBreak: "break-word" }}>{st.label}</span>
                            </button>
                          ))}
                        </div>
                        <div className="section-card">
                          <div className="section-title">Architecture X-Ray Bindings</div>
                          {(activeScreen.bindings ?? []).map((b, i) => (
                            <div key={i} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)", fontSize: 12, display: "flex", flexDirection: "column", gap: 6 }}>
                              <div className="mono" style={{ color: "var(--text)", fontWeight: 600 }}>{b.selector}</div>
                              {b.calls && (
                                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                  <span className="badge emerald" style={{ fontSize: 10 }}>calls →</span>
                                  <EntityLink id={b.calls} onOpen={(id) => onOpenEntity(id, undefined, plan.id)} />
                                </div>
                              )}
                              {b.reads?.map((r) => (
                                <div key={r} style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                  <span className="badge teal" style={{ fontSize: 10 }}>reads ←</span>
                                  <EntityLink id={r} onOpen={(id) => onOpenEntity(id, undefined, plan.id)} />
                                </div>
                              ))}
                            </div>
                          ))}
                        </div>
                        {activeScreen.a11y && (
                          <div className="section-card">
                            <div className="section-title">Accessibility Contract</div>
                            {(activeScreen.a11y.live_regions?.length ?? 0) > 0 && (
                              <div style={{ fontSize: 12, marginBottom: 6 }}>
                                <strong>Live regions:</strong> {activeScreen.a11y.live_regions!.join(", ")}
                              </div>
                            )}
                            {(activeScreen.a11y.keyboard_order?.length ?? 0) > 0 && (
                              <div style={{ fontSize: 12 }}>
                                <strong>Tab order:</strong> {activeScreen.a11y.keyboard_order!.join(" → ")}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Non-HTML Visual Artifacts (Games / Native / Lookdev) */}
                  {(plan.design?.artifacts?.length ?? 0) > 0 && (
                    <div className="section-card">
                      <div className="section-title">Visual &amp; Media Artifacts ({plan.design!.artifacts!.length})</div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
                        {plan.design!.artifacts!.map((art) => {
                          const artUrl = `/api/plan-asset?${wsQuery}&file=${encodeURIComponent(art.path)}`;
                          const isImg = art.kind === "image" || /\.(png|webp|jpe?g|svg)$/i.test(art.path);
                          return (
                            <div key={art.id} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                <span style={{ fontWeight: 700, fontSize: 12.5 }}>{art.label ?? art.id}</span>
                                <span className="badge indigo" style={{ fontSize: 10 }}>{art.kind}</span>
                              </div>
                              {isImg ? (
                                <img src={artUrl} alt={art.label ?? art.id} style={{ width: "100%", height: 150, objectFit: "cover", borderRadius: 6 }} />
                              ) : (
                                <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>{art.path}</div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Design System Specimen (DTCG Tokens + Direction Anti-Slop Rules) */}
                  {(compiledTokens.length > 0 || space.design_system?.direction) && (
                    <div className="section-card">
                      <div className="section-title">Design System Specimen ({plan.design?.design_system ?? "inherit"})</div>
                      {space.design_system?.direction && (
                        <div style={{ marginBottom: 12, fontSize: 12.5, display: "flex", flexDirection: "column", gap: 6 }}>
                          {space.design_system.direction.summary && <div>{space.design_system.direction.summary}</div>}
                          {(space.design_system.direction.anti_patterns?.length ?? 0) > 0 && (
                            <div style={{ color: "var(--rose)" }}>
                              <strong>Banned patterns:</strong> {space.design_system.direction.anti_patterns!.join(" · ")}
                            </div>
                          )}
                        </div>
                      )}
                      {compiledTokens.length > 0 && (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 8 }}>
                          {compiledTokens.slice(0, 24).map((tok) => (
                            <div key={tok.path} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 8, display: "flex", alignItems: "center", gap: 8 }}>
                              {tok.type === "color" && (
                                <span style={{ width: 22, height: 22, borderRadius: 6, background: tok.light, border: "1px solid var(--border-strong)", flexShrink: 0 }} />
                              )}
                              <div style={{ minWidth: 0 }}>
                                <div className="mono" style={{ fontSize: 10.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis" }}>{tok.cssVar}</div>
                                <div className="mono" style={{ fontSize: 10, color: "var(--text-faint)" }}>{tok.light}{tok.dark ? ` / ${tok.dark}` : ""}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
              <AffectedScreensPanel space={space} plan={plan} onOpenEntity={onOpenEntity} />
            </div>
          )}

          {tab === "execution" && (
            <div style={{ maxWidth: 1320, margin: "0 auto" }}>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginBottom: 10 }}>
                <button className={`icon-btn ${execView === "board" ? "active" : ""}`} onClick={() => setExecView("board")}>
                  Program Board
                </button>
                <button className={`icon-btn ${execView === "dag" ? "active" : ""}`} onClick={() => setExecView("dag")}>
                  DAG Graph
                </button>
                <button className={`icon-btn ${execView === "table" ? "active" : ""}`} onClick={() => setExecView("table")}>
                  Table
                </button>
              </div>
              {execView === "board" && (
                <ProgramBoard
                  plan={plan}
                  selectedWiId={selectedWiId}
                  onSelectWi={(id) => setSelectedWiId((cur) => (cur === id ? null : id))}
                  onJumpToChange={(chg) => {
                    setHighlightedChangeId(chg);
                    changeTab("architecture");
                  }}
                  onJumpToTest={(tst) => {
                    setHighlightedTestId(tst);
                    changeTab("proof");
                  }}
                />
              )}
              {execView === "dag" && (
                <ExecutionDag plan={plan} selectedWiId={selectedWiId} onSelectWi={(id) => setSelectedWiId((cur) => (cur === id ? null : id))} />
              )}
              {(execView === "table" || execView === "dag") && (
              <div className="section-card">
                <div className="section-title">Milestones &amp; Work Items</div>
                <div style={{ overflowX: "auto" }}>
                <table className="gw-table">
                  <thead>
                    <tr><th>Work Item</th><th>Milestone</th><th>Target</th><th>Implements</th><th>Verified By</th></tr>
                  </thead>
                  <tbody>
                    {plan.execution.work_items.map((wi) => (
                      <tr
                        key={wi.id}
                        style={selectedWiId === wi.id ? { background: "var(--accent-soft)" } : undefined}
                        onClick={() => setSelectedWiId(wi.id)}
                      >
                        <td>
                          <div style={{ fontWeight: 600 }}>{wi.title}</div>
                          <div className="mono" style={{ color: "var(--text-faint)", fontSize: 11 }} title={wi.id}>{wi.id.replace(/^work-item:[^/]+\//, "")}</div>
                        </td>
                        <td><span className="badge mono" title={wi.milestone}>{wi.milestone.replace(/^milestone:[^/]+\//, "")}</span></td>
                        <td className="mono">{wi.target.repo ?? wi.target.new_repo ?? wi.target.external}</td>
                        <td>
                          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                            {(wi.implements ?? []).map((chg) => (
                              <button
                                key={chg}
                                className="entity-link"
                                style={{ padding: "2px 7px", fontSize: 11 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setHighlightedChangeId(chg);
                                  changeTab("architecture");
                                }}
                                title={`Inspect ${chg} in 1. Architecture`}
                              >
                                {chg.replace(/^change:[^/]+\//, "")}
                              </button>
                            ))}
                          </div>
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                            {(wi.verified_by ?? []).map((tst) => (
                              <button
                                key={tst}
                                className="entity-link neutral"
                                style={{ padding: "2px 7px", fontSize: 11 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setHighlightedTestId(tst);
                                  changeTab("proof");
                                }}
                                title={`Inspect ${tst} in 4. Proof`}
                              >
                                ✓ {tst.replace(/^test:[^/]+\//, "")}
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </div>
              )}
            </div>
          )}

          {tab === "proof" && (
            <div style={{ maxWidth: 1260, margin: "0 auto" }}>
              <div className="section-card">
                <div className="section-title">Verification Matrix (Changes &amp; Requirements × Acceptance Tests)</div>
                <div style={{ overflowX: "auto" }}>
                <table className="gw-table">
                  <thead>
                    <tr><th>Test</th><th>Level / Kind / Env</th><th>Proves</th><th>Given / When / Then &amp; Budgets</th><th>Delivered By</th></tr>
                  </thead>
                  <tbody>
                    {plan.proof.tests.map((t) => {
                      const deliveringWis = plan.execution.work_items.filter((wi) => (wi.verified_by ?? []).includes(t.id));
                      return (
                        <tr
                          key={t.id}
                          style={highlightedTestId === t.id ? { background: "var(--accent-soft)" } : undefined}
                        >
                          <td style={{ minWidth: 210 }}>
                            <div style={{ fontWeight: 700 }}>{t.name}</div>
                            <div className="mono" style={{ color: "var(--text-faint)", fontSize: 11 }} title={t.id}>{t.id.replace(/^test:[^/]+\//, "")}</div>
                          </td>
                          <td style={{ whiteSpace: "nowrap" }}>
                            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                              <span className="badge indigo">{t.level}</span>
                              {t.kind && (
                                <span className={`badge ${t.kind === "check" ? "emerald" : t.kind === "inspect" ? "teal" : "amber"}`}>
                                  {t.kind}
                                </span>
                              )}
                              <span className="badge">{t.env}</span>
                            </div>
                          </td>
                          <td>
                            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                              {t.proves.map((p) =>
                                p.startsWith("change:") ? (
                                  <button
                                    key={p}
                                    className="entity-link"
                                    style={{ padding: "2px 7px", fontSize: 11, alignSelf: "flex-start" }}
                                    onClick={() => {
                                      setHighlightedChangeId(p);
                                      changeTab("architecture");
                                    }}
                                    title={`Inspect ${p} in 1. Architecture`}
                                  >
                                    ✓ {p.replace(/^change:[^/]+\//, "")}
                                  </button>
                                ) : (
                                  <span key={p} className="badge emerald mono" style={{ alignSelf: "flex-start" }} title={p}>
                                    ✓ {p.replace(/^requirement:[^/]+\//, "")}
                                  </span>
                                ),
                              )}
                            </div>
                          </td>
                          <td style={{ fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5, minWidth: 260 }}>
                            {!t.given && !t.when && !t.then && <span style={{ color: "var(--text-faint)" }}>—</span>}
                            {t.given && (
                              <div style={{ marginBottom: 4 }}>
                                <span className="badge" style={{ marginRight: 6, fontSize: 10 }}>GIVEN</span>
                                {t.given}
                              </div>
                            )}
                            {t.when && (
                              <div style={{ marginBottom: 4 }}>
                                <span className="badge indigo" style={{ marginRight: 6, fontSize: 10 }}>WHEN</span>
                                {t.when}
                              </div>
                            )}
                            {t.then && (
                              <div>
                                <span className="badge emerald" style={{ marginRight: 6, fontSize: 10 }}>THEN</span>
                                {Array.isArray(t.then) ? t.then.join("; ") : t.then}
                              </div>
                            )}
                            {(t.budgets?.length ?? 0) > 0 && (
                              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                                {t.budgets!.map((b, bi) => (
                                  <span key={bi} className="badge amber mono" style={{ fontSize: 10.5 }}>
                                    budget: {b.metric} ≤ {b.target}{b.unit ? ` ${b.unit}` : ""}{b.percentile ? ` (${b.percentile})` : ""}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td>
                            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                              {deliveringWis.map((wi) => (
                                <button
                                  key={wi.id}
                                  className="entity-link neutral"
                                  style={{ padding: "2px 7px", fontSize: 11, alignSelf: "flex-start" }}
                                  onClick={() => {
                                    setSelectedWiId(wi.id);
                                    changeTab("execution");
                                  }}
                                  title={`View ${wi.id} in 3. Execution`}
                                >
                                  {wi.id.replace(/^work-item:[^/]+\//, "")}
                                </button>
                              ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
