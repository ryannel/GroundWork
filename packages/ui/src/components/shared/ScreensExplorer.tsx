import {
  ArrowRight,
  ArrowUpRight,
  Box,
  Compass,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitCompare,
  Globe,
  Layers,
  Layout,
  LayoutGrid,
  List,
  MousePointerClick,
  Network,
  PanelRight,
  Search,
  Sparkles,
  Table2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  ComponentCodeInfoPayload,
  LoadedCapabilityPayload,
  LoadedComponent,
  ScreenBlockKindPayload,
  ScreenBlueprintBlockPayload,
  ScreenBlueprintPayload,
  ScreensApiResponse,
  SpacePayload,
} from "../../types";
import { buildGitHubUrl } from "./CodebaseGuideView";
import { InteractiveViewport } from "./InteractiveViewport";

const BLOCK_STYLE: Record<
  ScreenBlockKindPayload,
  { bg: string; border: string; ink: string; label: string }
> = {
  header: { bg: "rgba(99,102,241,0.08)", border: "rgba(99,102,241,0.28)", ink: "#4338ca", label: "Header" },
  tabs: { bg: "rgba(14,165,233,0.08)", border: "rgba(14,165,233,0.28)", ink: "#0369a1", label: "Tabs" },
  nav: { bg: "rgba(99,102,241,0.06)", border: "rgba(99,102,241,0.22)", ink: "#4338ca", label: "Nav" },
  action_bar: { bg: "rgba(245,158,11,0.08)", border: "rgba(245,158,11,0.32)", ink: "#b45309", label: "Action Bar" },
  table: { bg: "rgba(16,185,129,0.07)", border: "rgba(16,185,129,0.28)", ink: "#047857", label: "Table" },
  form: { bg: "rgba(168,85,247,0.08)", border: "rgba(168,85,247,0.28)", ink: "#7e22ce", label: "Form" },
  list: { bg: "rgba(20,184,166,0.07)", border: "rgba(20,184,166,0.28)", ink: "#0f766e", label: "List" },
  cards: { bg: "rgba(59,130,246,0.07)", border: "rgba(59,130,246,0.26)", ink: "#1d4ed8", label: "Cards" },
  cta: { bg: "rgba(79,70,229,0.12)", border: "rgba(79,70,229,0.42)", ink: "#4338ca", label: "Action" },
  section: { bg: "var(--surface-muted)", border: "var(--border-strong)", ink: "var(--text)", label: "Section" },
  drawer: { bg: "rgba(236,72,153,0.08)", border: "rgba(236,72,153,0.32)", ink: "#be185d", label: "Drawer" },
  modal: { bg: "rgba(244,63,94,0.08)", border: "rgba(244,63,94,0.32)", ink: "#be123c", label: "Modal" },
  component: { bg: "var(--surface-muted)", border: "var(--border)", ink: "var(--text)", label: "Component" },
};

function blockMatchesTab(block: ScreenBlueprintBlockPayload, activeTabValue: string | undefined): boolean {
  if (!activeTabValue || !block.conditional) return true;
  const cond = block.conditional.toLowerCase();
  if (!cond.includes("tab")) return true;
  return cond.includes(`'${activeTabValue.toLowerCase()}'`) || cond.includes(`"${activeTabValue.toLowerCase()}"`);
}

function topRouteGroup(route: string): string {
  const seg = route.replace(/^\//, "").split("/").filter(Boolean)[0];
  return seg ? `/${seg}` : "/";
}

function humanizeRouteGroup(lg: string): string {
  const cleaned = lg.replace(/^_+/, "").replace(/[-_]+/g, " ").trim();
  if (!cleaned) return lg;
  if (/^v\d+$/i.test(cleaned)) return cleaned.toLowerCase();
  return cleaned
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function isInternalScreenRoute(route: string): boolean {
  return /\/\[__[^]]+\]|\/__[^/]+|__htmltopdf/i.test(route);
}

function normalizeScreenRoute(route: string): string {
  return (
    route
      .trim()
      .replace(/^screen:[^/]+\//i, "/")
      .replace(/^screen:/i, "/")
      .replace(/\/+/g, "/")
      .replace(/\/+$/, "")
      .replace(/\{[^}]+\}/g, ":param")
      .replace(/:[a-zA-Z0-9_]+/g, ":param")
      .replace(/\[[^\]]+\]/g, ":param")
      .toLowerCase() || "/"
  );
}

function WireframeSkeleton({ kind }: { kind: ScreenBlockKindPayload }) {
  if (kind === "table") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 8 }}>
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr", gap: 6 }}>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} style={{ height: 6, borderRadius: 3, background: "rgba(16,185,129,0.28)" }} />
          ))}
        </div>
        {[0, 1, 2].map((r) => (
          <div key={r} style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr", gap: 6 }}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} style={{ height: 5, borderRadius: 2, background: "var(--border)" }} />
            ))}
          </div>
        ))}
      </div>
    );
  }
  if (kind === "form") {
    return (
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 8 }}>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} style={{ height: 16, borderRadius: 4, border: "1px dashed rgba(168,85,247,0.35)", background: "var(--surface)" }} />
        ))}
      </div>
    );
  }
  if (kind === "list") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 8 }}>
        {[0, 1, 2].map((i) => (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div style={{ width: 6, height: 6, borderRadius: "50%", background: "rgba(20,184,166,0.5)" }} />
            <div style={{ height: 5, flex: 1, borderRadius: 2, background: "var(--border)" }} />
          </div>
        ))}
      </div>
    );
  }
  return null;
}

export interface ScreenWireframeCardProps {
  screen: ScreenBlueprintPayload;
  codeInfo?: ComponentCodeInfoPayload;
  diffKind?: "added" | "modified" | "removed" | "impacted";
  compact?: boolean;
  onOpenCallGraph?: (file: string) => void;
}

/**
 * Level 2: Zero-build interactive schematic wireframe rendered from TSX/JSX AST blocks.
 * Reused in both App Screens Explorer and Plan Studio (2. Design).
 */
export function ScreenWireframeCard({
  screen,
  codeInfo,
  diffKind,
  compact = false,
  onOpenCallGraph,
}: ScreenWireframeCardProps) {
  const [activeTab, setActiveTab] = useState<string | undefined>(
    screen.tabs && screen.tabs.length > 0 ? screen.tabs[0]!.value ?? screen.tabs[0]!.label : undefined,
  );
  const [activeOverlay, setActiveOverlay] = useState<ScreenBlueprintBlockPayload | null>(null);

  useEffect(() => {
    setActiveTab(screen.tabs && screen.tabs.length > 0 ? screen.tabs[0]!.value ?? screen.tabs[0]!.label : undefined);
    setActiveOverlay(null);
  }, [screen.surface_id]);

  const mainBlocks = useMemo(
    () => screen.blocks.filter((b) => !b.overlay && b.kind !== "tabs"),
    [screen.blocks],
  );
  const overlayBlocks = useMemo(
    () => screen.blocks.filter((b) => b.overlay),
    [screen.blocks],
  );
  const visibleMainBlocks = useMemo(
    () => mainBlocks.filter((b) => blockMatchesTab(b, activeTab)),
    [mainBlocks, activeTab],
  );

  const fileUrl = buildGitHubUrl(codeInfo, screen.file, "blob");

  return (
    <div
      style={{
        border:
          diffKind === "added"
            ? "1.5px solid #10b981"
            : diffKind === "modified"
              ? "1.5px solid #f59e0b"
              : diffKind === "impacted"
                ? "1.5px solid #6366f1"
                : "1px solid var(--border-strong)",
        borderRadius: 12,
        background: "var(--surface)",
        overflow: "hidden",
        boxShadow: "0 1px 3px rgba(15,23,42,0.05)",
      }}
    >
      {/* Browser chrome bar */}
      <div
        style={{
          padding: "8px 12px",
          background: "var(--surface-muted)",
          borderBottom: "1px solid var(--border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
            <span style={{ width: 9, height: 9, borderRadius: "50%", background: "#f87171", display: "inline-block" }} />
            <span style={{ width: 9, height: 9, borderRadius: "50%", background: "#fbbf24", display: "inline-block" }} />
            <span style={{ width: 9, height: 9, borderRadius: "50%", background: "#34d399", display: "inline-block" }} />
          </div>
          <div
            className="mono"
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "var(--text)",
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              padding: "3px 10px",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {screen.route}
          </div>
          {screen.layout_group && (
            <span className="badge slate" style={{ fontSize: 10.5 }}>
              {humanizeRouteGroup(screen.layout_group)}
            </span>
          )}
          <span className={`badge ${screen.rendering === "client" ? "indigo" : "emerald"}`} style={{ fontSize: 10.5 }}>
            {screen.rendering}
          </span>
          {diffKind && (
            <span
              className={`badge ${
                diffKind === "added"
                  ? "emerald"
                  : diffKind === "modified"
                    ? "amber"
                    : diffKind === "impacted"
                      ? "indigo"
                      : "rose"
              }`}
              style={{ fontSize: 10.5 }}
            >
              {diffKind === "added"
                ? "+ Added"
                : diffKind === "modified"
                  ? "~ Updated"
                  : diffKind === "removed"
                    ? "- Removed"
                    : "API Impacted"}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {onOpenCallGraph && (
            <button
              className="secondary-btn"
              style={{ padding: "3px 8px", fontSize: 11 }}
              onClick={() => onOpenCallGraph(screen.file)}
            >
              <Network size={11} /> Call Graph
            </button>
          )}
          {fileUrl && (
            <a
              href={fileUrl}
              target="_blank"
              rel="noreferrer"
              className="secondary-btn"
              style={{ padding: "3px 8px", fontSize: 11, textDecoration: "none" }}
              title={screen.file}
            >
              <ExternalLink size={11} /> Source
            </a>
          )}
        </div>
      </div>

      {/* Schematic Viewport */}
      <div style={{ position: "relative", padding: compact ? 14 : 18, background: "var(--bg)" }}>
        {/* Breadcrumbs + Title */}
        <div style={{ marginBottom: 12 }}>
          {screen.breadcrumbs && screen.breadcrumbs.length > 0 && (
            <div style={{ fontSize: 11, color: "var(--text-faint)", marginBottom: 3, display: "flex", alignItems: "center", gap: 4 }}>
              {screen.breadcrumbs.map((b, i) => (
                <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  {i > 0 && <span>›</span>}
                  <span>{b}</span>
                </span>
              ))}
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ fontSize: compact ? 14 : 16, fontWeight: 700, color: "var(--text)" }}>
              {screen.title}
            </div>
            <span className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>
              {screen.file}
            </span>
          </div>
        </div>

        {/* Interactive Tabs bar if detected */}
        {screen.tabs && screen.tabs.length > 0 && (
          <div
            style={{
              display: "flex",
              gap: 4,
              borderBottom: "1px solid var(--border)",
              marginBottom: 14,
              flexWrap: "wrap",
            }}
          >
            {screen.tabs.map((t) => {
              const val = t.value ?? t.label;
              const isAct = activeTab === val;
              return (
                <button
                  key={val}
                  onClick={() => setActiveTab(val)}
                  style={{
                    padding: "6px 12px",
                    fontSize: 12,
                    fontWeight: isAct ? 700 : 500,
                    color: isAct ? "var(--accent)" : "var(--text-muted)",
                    background: "transparent",
                    border: "none",
                    borderBottom: isAct ? "2px solid var(--accent)" : "2px solid transparent",
                    cursor: "pointer",
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Main Wireframe Blocks */}
        {visibleMainBlocks.length === 0 ? (
          <div
            style={{
              padding: "20px 14px",
              border: "1px dashed var(--border-strong)",
              borderRadius: 8,
              textAlign: "center",
              fontSize: 12,
              color: "var(--text-muted)",
            }}
          >
            No top-level JSX blocks extracted for this view — inspect child components or source file.
          </div>
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: compact ? "repeat(auto-fill, minmax(180px, 1fr))" : "repeat(auto-fill, minmax(220px, 1fr))",
              gap: 10,
            }}
          >
            {visibleMainBlocks.map((b, idx) => {
              const st = BLOCK_STYLE[b.kind] ?? BLOCK_STYLE.component;
              const srcUrl = b.source_file ? buildGitHubUrl(codeInfo, b.source_file, "blob") : undefined;
              const isWide = b.kind === "table" || b.kind === "action_bar" || b.kind === "header" || b.kind === "form";
              return (
                <div
                  key={`${b.component}-${b.line}-${idx}`}
                  style={{
                    gridColumn: isWide ? "1 / -1" : undefined,
                    background: st.bg,
                    border: `1px solid ${st.border}`,
                    borderRadius: 8,
                    padding: "10px 12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        textTransform: "uppercase",
                        letterSpacing: "0.04em",
                        color: st.ink,
                      }}
                    >
                      {st.label}
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                      <span className="mono" style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
                        &lt;{b.component} /&gt;
                      </span>
                      {srcUrl && (
                        <a
                          href={srcUrl}
                          target="_blank"
                          rel="noreferrer"
                          title={`Open ${b.source_file}`}
                          style={{ color: "var(--text-faint)", display: "inline-flex" }}
                        >
                          <ArrowUpRight size={11} />
                        </a>
                      )}
                    </div>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{b.label}</div>
                  {b.handler_prop && (
                    <div
                      className="mono"
                      style={{
                        fontSize: 10.5,
                        color: "var(--accent)",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        marginTop: 2,
                      }}
                    >
                      <MousePointerClick size={10} /> {b.handler_prop}
                    </div>
                  )}
                  {b.conditional && (
                    <div className="mono" style={{ fontSize: 10, color: "var(--text-faint)" }}>
                      when: {b.conditional}
                    </div>
                  )}
                  <WireframeSkeleton kind={b.kind} />
                </div>
              );
            })}
          </div>
        )}

        {/* Overlays Tray (Drawers & Modals) */}
        {overlayBlocks.length > 0 && (
          <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px dashed var(--border-strong)" }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-muted)", marginBottom: 6, display: "flex", alignItems: "center", gap: 5 }}>
              <PanelRight size={12} /> Overlays — Modals &amp; Drawers ({overlayBlocks.length})
              <span style={{ fontWeight: 400, color: "var(--text-faint)" }}>· click to preview</span>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {overlayBlocks.map((ov, idx) => {
                const isSel = activeOverlay?.component === ov.component;
                const st = BLOCK_STYLE[ov.kind];
                return (
                  <button
                    key={`${ov.component}-${idx}`}
                    onClick={() => setActiveOverlay(isSel ? null : ov)}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "5px 10px",
                      borderRadius: 6,
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: "pointer",
                      background: isSel ? st.ink : st.bg,
                      color: isSel ? "#fff" : st.ink,
                      border: `1px solid ${st.border}`,
                    }}
                  >
                    <span>{ov.kind === "drawer" ? "Drawer" : "Modal"}:</span>
                    <span className="mono">{ov.component}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Schematic Overlay Preview */}
        {activeOverlay && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(15,23,42,0.36)",
              display: "flex",
              justifyContent: activeOverlay.kind === "drawer" ? "flex-end" : "center",
              alignItems: activeOverlay.kind === "drawer" ? "stretch" : "center",
              padding: activeOverlay.kind === "drawer" ? 0 : 20,
              zIndex: 5,
            }}
            onClick={() => setActiveOverlay(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                width: activeOverlay.kind === "drawer" ? 320 : 380,
                maxWidth: "90%",
                background: "var(--surface)",
                borderLeft: activeOverlay.kind === "drawer" ? "2px solid #ec4899" : undefined,
                border: activeOverlay.kind === "drawer" ? undefined : "2px solid #f43f5e",
                borderRadius: activeOverlay.kind === "drawer" ? 0 : 10,
                padding: 16,
                boxShadow: "0 12px 32px rgba(15,23,42,0.22)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className="badge rose" style={{ fontSize: 10 }}>
                  {activeOverlay.kind === "drawer" ? "Side Drawer" : "Modal Dialog"}
                </span>
                <button className="icon-btn" onClick={() => setActiveOverlay(null)} aria-label="Close preview">
                  <X size={14} />
                </button>
              </div>
              <div className="mono" style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>
                &lt;{activeOverlay.component} /&gt;
              </div>
              {activeOverlay.handler_prop && (
                <div className="mono" style={{ fontSize: 11.5, color: "var(--accent)" }}>
                  {activeOverlay.handler_prop}
                </div>
              )}
              {activeOverlay.conditional && (
                <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  Trigger condition: {activeOverlay.conditional}
                </div>
              )}
              {activeOverlay.source_file && (
                <div className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>
                  {activeOverlay.source_file}
                </div>
              )}
              <WireframeSkeleton kind="form" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface ScreensExplorerProps {
  space: SpacePayload;
  comp: LoadedComponent;
  codeInfo?: ComponentCodeInfoPayload;
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">;
  fromCapability?: LoadedCapabilityPayload;
  onOpenCallGraph?: (file: string) => void;
}

export function ScreensExplorer({
  space,
  comp,
  codeInfo,
  diffByEntity,
  fromCapability,
  onOpenCallGraph,
}: ScreensExplorerProps) {
  const [apiData, setApiData] = useState<ScreensApiResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [viewMode, setViewMode] = useState<"wireframe" | "navmap">("wireframe");
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [onlyChangedInCap, setOnlyChangedInCap] = useState(false);
  const [selectedSurfaceId, setSelectedSurfaceId] = useState<string | null>(null);

  useEffect(() => {
    if (!codeInfo?.home_repo) {
      setApiData(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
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
      .then((data) => {
        if (!cancelled) {
          setApiData(data);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setApiData(null);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [space.workspace.id, space.project_id, codeInfo?.home_repo, codeInfo?.package_root?.path]);

  // Merge AST blueprints from /api/screens with any modeled screens.yaml entries as fallback
  const screens: readonly ScreenBlueprintPayload[] = useMemo(() => {
    if (apiData?.available && apiData.screens.length > 0) {
      return apiData.screens;
    }
    return (comp.screens?.screens ?? []).map((s) => ({
      surface_id: `screen:${s.route ?? s.id}`,
      route: s.route ?? `/${s.id}`,
      file: "",
      package_root: codeInfo?.package_root?.path ?? ".",
      framework: "other" as const,
      rendering: "unknown" as const,
      title: s.name ?? s.id,
      blocks: (s.regions ?? []).map((r, i) => ({
        kind: "section" as const,
        label: r.name,
        component: r.id,
        line: i + 1,
      })),
      nav_links: [],
      api_calls: [],
      child_components: [],
    }));
  }, [apiData, comp.screens, codeInfo?.package_root?.path]);

  // Reverse nav index (incoming links per screen)
  const incomingBySurface = useMemo(() => {
    const map = new Map<string, ScreenBlueprintPayload[]>();
    for (const s of screens) {
      for (const link of s.nav_links) {
        if (!link.target_surface_id) continue;
        const arr = map.get(link.target_surface_id) ?? [];
        if (!arr.some((x) => x.surface_id === s.surface_id)) arr.push(s);
        map.set(link.target_surface_id, arr);
      }
    }
    return map;
  }, [screens]);

  const layoutGroups = useMemo(() => {
    const set = new Set<string>();
    for (const s of screens) {
      if (s.layout_group) set.add(s.layout_group);
    }
    return [...set].sort();
  }, [screens]);

  // Resolve capability diff kind per screen (matching exact surface_id, normalized route, or capability topology surfaces)
  const screenDiffById = useMemo(() => {
    const map = new Map<string, "added" | "modified" | "removed">();
    const routeDiffs = new Map<string, "added" | "modified" | "removed">();
    if (diffByEntity) {
      for (const [k, v] of diffByEntity.entries()) {
        if (k.startsWith("screen:") || k.startsWith("/")) {
          routeDiffs.set(normalizeScreenRoute(k), v);
        }
      }
    }
    for (const ds of fromCapability?.design?.screens ?? []) {
      const dk: "added" | "modified" | "removed" =
        ds.change_kind === "added" || ds.change_kind === "removed" ? ds.change_kind : "modified";
      if (ds.route) routeDiffs.set(normalizeScreenRoute(ds.route), dk);
      if (ds.screen) routeDiffs.set(normalizeScreenRoute(ds.screen), dk);
    }
    const capComp = fromCapability?.topology?.components.find((c) => c.target === comp.id);
    if (capComp) {
      for (const s of capComp.adds_surfaces ?? []) {
        if (s.startsWith("screen:") || s.startsWith("/")) {
          routeDiffs.set(normalizeScreenRoute(s), "added");
        }
      }
      for (const m of capComp.modifies_surfaces ?? []) {
        if (m.surface.startsWith("screen:") || m.surface.startsWith("/")) {
          if (!routeDiffs.has(normalizeScreenRoute(m.surface))) {
            routeDiffs.set(normalizeScreenRoute(m.surface), "modified");
          }
        }
      }
    }
    for (const sc of screens) {
      const direct =
        diffByEntity?.get(sc.surface_id) ??
        diffByEntity?.get(`screen:${comp.slug}/${sc.route.replace(/^\//, "")}`) ??
        routeDiffs.get(normalizeScreenRoute(sc.route));
      if (direct) map.set(sc.surface_id, direct);
    }
    return map;
  }, [screens, diffByEntity, fromCapability, comp.id, comp.slug]);

  const changedScreenCount = screenDiffById.size;

  // Auto-select the first capability-changed screen when capability diffs touch screens
  useEffect(() => {
    if (changedScreenCount === 0) {
      setOnlyChangedInCap(false);
      return;
    }
    setOnlyChangedInCap(true);
    const firstChanged = screens.find((s) => screenDiffById.has(s.surface_id));
    if (firstChanged) setSelectedSurfaceId(firstChanged.surface_id);
  }, [changedScreenCount, comp.id, screens, screenDiffById]);

  const filteredScreens = useMemo(() => {
    const q = query.trim().toLowerCase();
    return screens.filter((s) => {
      if (onlyChangedInCap && !screenDiffById.has(s.surface_id)) return false;
      if (groupFilter !== "all" && (s.layout_group ?? "none") !== groupFilter) return false;
      if (!q) return true;
      return (
        s.route.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.blocks.some((b) => b.label.toLowerCase().includes(q) || b.component.toLowerCase().includes(q))
      );
    });
  }, [screens, query, groupFilter, onlyChangedInCap, screenDiffById]);

  const groupedSitemap = useMemo(() => {
    const groups = new Map<string, ScreenBlueprintPayload[]>();
    for (const s of filteredScreens) {
      const g = topRouteGroup(s.route);
      const arr = groups.get(g) ?? [];
      arr.push(s);
      groups.set(g, arr);
    }
    return [...groups.entries()].sort((a, b) => {
      const aInt = isInternalScreenRoute(a[0]) ? 1 : 0;
      const bInt = isInternalScreenRoute(b[0]) ? 1 : 0;
      if (aInt !== bInt) return aInt - bInt;
      return a[0].localeCompare(b[0]);
    });
  }, [filteredScreens]);

  const selectedScreen = useMemo(() => {
    if (selectedSurfaceId) {
      const hit = screens.find((s) => s.surface_id === selectedSurfaceId);
      if (hit) return hit;
    }
    const firstChanged = filteredScreens.find((s) => screenDiffById.has(s.surface_id));
    if (firstChanged) return firstChanged;
    const firstUserFacing = filteredScreens.find((s) => !isInternalScreenRoute(s.route));
    return firstUserFacing ?? filteredScreens[0] ?? screens[0] ?? null;
  }, [screens, filteredScreens, selectedSurfaceId, screenDiffById]);

  // Layout for interactive SVG Navigation Map
  const navGraph = useMemo(() => {
    const byGroup = new Map<string, ScreenBlueprintPayload[]>();
    for (const s of screens) {
      const g = topRouteGroup(s.route);
      const arr = byGroup.get(g) ?? [];
      arr.push(s);
      byGroup.set(g, arr);
    }
    const groups = [...byGroup.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const NODE_W = 220;
    const NODE_H = 62;
    const COL_GAP = 270;
    const ROW_GAP = 86;
    const nodes: { screen: ScreenBlueprintPayload; x: number; y: number }[] = [];
    const posById = new Map<string, { x: number; y: number }>();

    groups.forEach(([, list], colIdx) => {
      list.forEach((sc, rowIdx) => {
        const x = 40 + colIdx * COL_GAP;
        const y = 56 + rowIdx * ROW_GAP;
        nodes.push({ screen: sc, x, y });
        posById.set(sc.surface_id, { x, y });
      });
    });

    const edges: { from: string; to: string; via: string; x1: number; y1: number; x2: number; y2: number }[] = [];
    for (const s of screens) {
      const p1 = posById.get(s.surface_id);
      if (!p1) continue;
      for (const link of s.nav_links) {
        if (!link.target_surface_id || link.target_surface_id === s.surface_id) continue;
        const p2 = posById.get(link.target_surface_id);
        if (!p2) continue;
        edges.push({
          from: s.surface_id,
          to: link.target_surface_id,
          via: link.via,
          x1: p1.x + NODE_W / 2,
          y1: p1.y + NODE_H / 2,
          x2: p2.x + NODE_W / 2,
          y2: p2.y + NODE_H / 2,
        });
      }
    }

    const width = Math.max(760, groups.length * COL_GAP + 80);
    const maxRows = Math.max(1, ...groups.map(([, l]) => l.length));
    const height = Math.max(420, maxRows * ROW_GAP + 100);
    return { nodes, edges, groups, width, height, NODE_W, NODE_H, COL_GAP };
  }, [screens]);

  if (loading && screens.length === 0) {
    return (
      <div className="section-card" style={{ padding: 32, textAlign: "center", color: "var(--text-muted)" }}>
        Loading app screen blueprints…
      </div>
    );
  }

  if (screens.length === 0) {
    return (
      <div className="section-card" style={{ padding: 24 }}>
        <div className="section-title">No Screens Extracted Yet</div>
        <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
          {apiData?.reason ??
            "Run `groundwork workspace refresh` on this repository to extract Next.js / React screen blueprints and schematic wireframes."}
        </p>
      </div>
    );
  }

  const totalNavLinks = screens.reduce((a, s) => a + s.nav_links.length, 0);
  const totalOverlays = screens.reduce((a, s) => a + s.blocks.filter((b) => b.overlay).length, 0);
  const totalApis = screens.reduce((a, s) => a + s.api_calls.length, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Top Summary & Mode Bar */}
      <div
        className="section-card"
        style={{
          padding: "12px 16px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700 }}>
            <Layout size={15} color="var(--accent)" />
            <span>{screens.length} Screens</span>
          </div>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            <strong>{totalNavLinks}</strong> nav links · <strong>{totalOverlays}</strong> modals/drawers ·{" "}
            <strong>{totalApis}</strong> API calls
          </span>
        </div>

        <div className="pill-group">
          <button
            className={`icon-btn ${viewMode === "wireframe" ? "active" : ""}`}
            onClick={() => setViewMode("wireframe")}
          >
            <LayoutGrid size={13} /> Wireframe &amp; X-Ray
          </button>
          <button
            className={`icon-btn ${viewMode === "navmap" ? "active" : ""}`}
            onClick={() => setViewMode("navmap")}
          >
            <Compass size={13} /> Navigation Map ({navGraph.edges.length})
          </button>
        </div>
      </div>

      {viewMode === "navmap" ? (
        <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
          <div
            style={{
              padding: "10px 14px",
              borderBottom: "1px solid var(--border)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              fontSize: 12,
              color: "var(--text-muted)",
            }}
          >
            <span>Screen-to-Screen Navigation Graph — click any screen to inspect its schematic wireframe</span>
            <span className="mono">{navGraph.nodes.length} pages · {navGraph.edges.length} links</span>
          </div>
          <div style={{ height: 520, position: "relative", display: "flex", flexDirection: "column" }}>
            <InteractiveViewport
              bounds={{ minX: 0, minY: 0, width: navGraph.width, height: navGraph.height }}
              fitKey={navGraph.nodes.length}
              style={{ flex: 1, height: "100%", border: "none", borderRadius: 0 }}
              svgDefs={
                <defs>
                  <marker id="screen-nav-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#6366f1" />
                  </marker>
                </defs>
              }
            >
              <g>
                {/* Column headers */}
                {navGraph.groups.map(([gName], colIdx) => (
                  <text
                    key={gName}
                    x={40 + colIdx * navGraph.COL_GAP}
                    y={30}
                    fontSize={12}
                    fontWeight={700}
                    fill="var(--text-muted)"
                    fontFamily="var(--mono)"
                  >
                    {gName}
                  </text>
                ))}
                {/* Navigation edges */}
                {navGraph.edges.map((e, idx) => {
                  const mx = (e.x1 + e.x2) / 2;
                  const my = (e.y1 + e.y2) / 2 - 24;
                  const isSel = selectedScreen?.surface_id === e.from || selectedScreen?.surface_id === e.to;
                  return (
                    <path
                      key={idx}
                      d={`M ${e.x1} ${e.y1} Q ${mx} ${my} ${e.x2} ${e.y2}`}
                      fill="none"
                      stroke={isSel ? "#4f46e5" : "rgba(99,102,241,0.4)"}
                      strokeWidth={isSel ? 2.2 : 1.4}
                      strokeDasharray={e.via === "redirect" ? "5 3" : undefined}
                      markerEnd="url(#screen-nav-arrow)"
                    />
                  );
                })}
                {/* Screen nodes */}
                {navGraph.nodes.map(({ screen: sc, x, y }) => {
                  const isSel = selectedScreen?.surface_id === sc.surface_id;
                  return (
                    <g
                      key={sc.surface_id}
                      transform={`translate(${x}, ${y})`}
                      style={{ cursor: "pointer" }}
                      onClick={() => {
                        setSelectedSurfaceId(sc.surface_id);
                        setViewMode("wireframe");
                      }}
                    >
                      <rect
                        width={navGraph.NODE_W}
                        height={navGraph.NODE_H}
                        rx={8}
                        fill="var(--surface)"
                        stroke={isSel ? "#4f46e5" : "var(--border-strong)"}
                        strokeWidth={isSel ? 2 : 1}
                      />
                      <text x={10} y={22} fontSize={11.5} fontWeight={700} fill="var(--text)" fontFamily="var(--mono)">
                        {sc.route.length > 26 ? `${sc.route.slice(0, 24)}…` : sc.route}
                      </text>
                      <text x={10} y={39} fontSize={10.5} fill="var(--text-muted)">
                        {sc.title.length > 28 ? `${sc.title.slice(0, 26)}…` : sc.title}
                      </text>
                      <text x={10} y={54} fontSize={9.5} fill="var(--text-faint)" fontFamily="var(--mono)">
                        {sc.blocks.length} blocks · {sc.nav_links.length} links
                      </text>
                    </g>
                  );
                })}
              </g>
            </InteractiveViewport>
          </div>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "310px 1fr", gap: 16, alignItems: "start" }}>
          {/* Left Sitemap Pane */}
          <div className="section-card" style={{ padding: 0, overflow: "hidden", maxHeight: 760, display: "flex", flexDirection: "column" }}>
            <div style={{ padding: 12, borderBottom: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ position: "relative" }}>
                <Search size={13} style={{ position: "absolute", left: 9, top: 9, color: "var(--text-faint)" }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter routes, blocks, modals…"
                  style={{
                    width: "100%",
                    boxSizing: "border-box",
                    padding: "6px 10px 6px 28px",
                    fontSize: 12,
                    borderRadius: 7,
                    border: "1px solid var(--border-strong)",
                    background: "var(--bg)",
                    color: "var(--text)",
                  }}
                />
              </div>
              {changedScreenCount > 0 && (
                <button
                  type="button"
                  className={`ep-plan-filter-chip ${onlyChangedInCap ? "active" : ""}`}
                  onClick={() => setOnlyChangedInCap((v) => !v)}
                  title="Show only screens added or updated by this capability"
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <GitCompare size={12} />
                    <span>Changed in Capability</span>
                  </span>
                  <span className="ep-plan-filter-count">{changedScreenCount}</span>
                </button>
              )}
              {layoutGroups.length > 0 && (
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  <button
                    className={`icon-btn ${groupFilter === "all" ? "active" : ""}`}
                    style={{ fontSize: 10.5, padding: "2px 7px" }}
                    onClick={() => setGroupFilter("all")}
                  >
                    All ({screens.length})
                  </button>
                  {layoutGroups.map((lg) => (
                    <button
                      key={lg}
                      className={`icon-btn ${groupFilter === lg ? "active" : ""}`}
                      style={{ fontSize: 10.5, padding: "2px 7px" }}
                      onClick={() => setGroupFilter(lg)}
                    >
                      {humanizeRouteGroup(lg)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div style={{ overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 10 }}>
              {groupedSitemap.map(([groupName, groupScreens]) => (
                <div key={groupName}>
                  <div
                    className="mono"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      color: "var(--text-faint)",
                      padding: "2px 8px 4px",
                      textTransform: "uppercase",
                    }}
                  >
                    {groupName} ({groupScreens.length})
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    {groupScreens.map((sc) => {
                      const isSel = selectedScreen?.surface_id === sc.surface_id;
                      const ovCount = sc.blocks.filter((b) => b.overlay).length;
                      const diff = screenDiffById.get(sc.surface_id);
                      return (
                        <button
                          key={sc.surface_id}
                          onClick={() => setSelectedSurfaceId(sc.surface_id)}
                          style={{
                            textAlign: "left",
                            padding: "7px 9px",
                            borderRadius: 7,
                            border: isSel ? "1px solid var(--accent)" : "1px solid transparent",
                            background: isSel ? "var(--accent-soft)" : "transparent",
                            cursor: "pointer",
                            display: "flex",
                            flexDirection: "column",
                            gap: 2,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                            <span
                              className="mono"
                              style={{
                                fontSize: 11.5,
                                fontWeight: isSel ? 700 : 600,
                                color: isSel ? "var(--accent-ink)" : "var(--text)",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {sc.route}
                            </span>
                            {diff && (
                              <span
                                className={`badge ${diff === "added" ? "emerald" : diff === "removed" ? "rose" : "amber"}`}
                                style={{ fontSize: 9.5, flexShrink: 0 }}
                              >
                                {diff === "added" ? "+ Added" : diff === "removed" ? "- Removed" : "~ Updated"}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 10.5, color: "var(--text-faint)", display: "flex", gap: 8 }}>
                            <span>{sc.blocks.length} blocks</span>
                            {ovCount > 0 && <span>{ovCount} overlays</span>}
                            {sc.nav_links.length > 0 && <span>{sc.nav_links.length} links</span>}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Right Detail: Schematic Wireframe + Navigation & API Wiring */}
          {selectedScreen && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
              <ScreenWireframeCard
                screen={selectedScreen}
                codeInfo={codeInfo}
                diffKind={screenDiffById.get(selectedScreen.surface_id)}
                onOpenCallGraph={onOpenCallGraph}
              />

              {/* Navigation Wiring (Outgoing & Incoming) */}
              <div className="grid-2" style={{ gap: 14 }}>
                <div className="section-card">
                  <div className="section-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <ArrowRight size={13} color="var(--accent)" /> Navigates To ({selectedScreen.nav_links.length})
                  </div>
                  {selectedScreen.nav_links.length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--text-faint)" }}>No outgoing screen transitions detected.</div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {selectedScreen.nav_links.map((nl, i) => (
                        <div key={i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          {nl.target_surface_id ? (
                            <button
                              className="secondary-btn mono"
                              style={{ padding: "4px 8px", fontSize: 11.5 }}
                              onClick={() => setSelectedSurfaceId(nl.target_surface_id!)}
                            >
                              {nl.target_route} →
                            </button>
                          ) : (
                            <span className="mono" style={{ fontSize: 11.5, color: "var(--text)" }}>
                              {nl.target_route}
                            </span>
                          )}
                          <span className="badge slate" style={{ fontSize: 10 }}>
                            {nl.via.replace("_", " ")}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="section-card">
                  <div className="section-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <GitBranch size={13} color="#10b981" /> Reached From ({(incomingBySurface.get(selectedScreen.surface_id) ?? []).length})
                  </div>
                  {(incomingBySurface.get(selectedScreen.surface_id) ?? []).length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--text-faint)" }}>No other screens link directly here.</div>
                  ) : (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {(incomingBySurface.get(selectedScreen.surface_id) ?? []).map((src) => (
                        <button
                          key={src.surface_id}
                          className="secondary-btn mono"
                          style={{ padding: "4px 8px", fontSize: 11.5 }}
                          onClick={() => setSelectedSurfaceId(src.surface_id)}
                        >
                          ← {src.route}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* API Calls & Layout / Child Components */}
              <div className="grid-2" style={{ gap: 14 }}>
                <div className="section-card">
                  <div className="section-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <Globe size={13} color="#0ea5e9" /> API Calls ({selectedScreen.api_calls.length})
                  </div>
                  {selectedScreen.api_calls.length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--text-faint)" }}>
                      No backend API calls detected directly from this screen.
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                      {selectedScreen.api_calls.map((api, i) => (
                        <div key={i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                          <span className="mono" style={{ fontSize: 11.5, color: "var(--text)" }}>
                            {api.method ? <strong>{api.method} </strong> : null}
                            {api.path}
                          </span>
                          <span className="badge slate" style={{ fontSize: 10 }}>
                            {api.via}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="section-card">
                  <div className="section-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <FileCode2 size={13} color="#8b5cf6" /> Layout &amp; Child Components ({selectedScreen.child_components.length})
                  </div>
                  {selectedScreen.layout_files && selectedScreen.layout_files.length > 0 && (
                    <div style={{ marginBottom: 8, fontSize: 11.5, color: "var(--text-muted)" }}>
                      Layouts:{" "}
                      {selectedScreen.layout_files.map((lf, i) => (
                        <span key={lf} className="mono" style={{ fontSize: 11 }}>
                          {i > 0 ? " → " : ""}
                          {lf}
                        </span>
                      ))}
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {selectedScreen.child_components.map((cc) => {
                      const u = cc.file ? buildGitHubUrl(codeInfo, cc.file, "blob") : undefined;
                      return u ? (
                        <a
                          key={cc.name}
                          href={u}
                          target="_blank"
                          rel="noreferrer"
                          className={`badge ${cc.overlay ? "rose" : "slate"} mono`}
                          style={{ textDecoration: "none", fontSize: 11 }}
                        >
                          {cc.name} ↗
                        </a>
                      ) : (
                        <span key={cc.name} className={`badge ${cc.overlay ? "rose" : "slate"} mono`} style={{ fontSize: 11 }}>
                          {cc.name}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
