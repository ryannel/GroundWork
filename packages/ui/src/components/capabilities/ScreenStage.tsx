import {
  ExternalLink,
  Eye,
  Figma,
  Globe,
  Layers,
  Monitor,
  Smartphone,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildCapabilityAssetUrl, buildCapabilityPrototypeUrl } from "../../api";
import type {
  CapabilityChangeKind,
  CapabilityDesignScreenSpec,
  DesignScreenRegion,
  LoadedCapabilityPayload,
  ScreenHotspot,
  SpacePayload,
} from "../../types";
import { humanizeId, renderInlineText, resolveEntityMeta } from "./humanize";
import "./walkthrough-ux.css";

export interface ScreenStageProps {
  readonly space: SpacePayload;
  readonly capability: LoadedCapabilityPayload;
  readonly screen: CapabilityDesignScreenSpec;
  readonly initialState?: string;
  readonly highlight?: string;
  readonly activeRevId?: string;
  readonly baseRevId?: string;
  readonly revDiffActive?: boolean;
  readonly screenChanged?: boolean;
  readonly theme: "light" | "dark";
  readonly compact?: boolean;
  readonly userSees?: string;
  readonly changesSummary?: string;
  readonly onSelectRegion?: (regionId: string) => void;
}

interface NormalizedState {
  readonly id: string;
  readonly label: string;
}

function diffLabel(kind: CapabilityChangeKind): string {
  switch (kind) {
    case "added":
      return "+ Added";
    case "modified":
      return "~ Updated";
    case "removed":
      return "- Removed";
    default:
      return "Unchanged";
  }
}

function normalizeStates(
  rawStates: CapabilityDesignScreenSpec["states"],
  initialState?: string,
): NormalizedState[] {
  const out: NormalizedState[] = [];
  const seen = new Set<string>();

  for (const st of rawStates ?? []) {
    const id = typeof st === "string" ? st : st.id;
    const label = typeof st === "string" ? humanizeId(st) : (st.label ?? humanizeId(st.id));
    if (!seen.has(id)) {
      seen.add(id);
      out.push({ id, label });
    }
  }

  if (initialState && !seen.has(initialState)) {
    out.unshift({ id: initialState, label: humanizeId(initialState) });
    seen.add(initialState);
  }

  if (out.length === 0) {
    out.push({ id: "default", label: "Default" });
  }
  return out;
}

function mediumBadgeLabel(kind: CapabilityDesignScreenSpec["medium"]["kind"]): string {
  switch (kind) {
    case "html-mockup":
      return "Interactive Mockup";
    case "figma":
      return "Figma Design";
    case "image":
      return "Design Visual";
    case "ast-blueprint":
      return "Screen Blueprint";
    case "real-ui":
      return "Live Preview";
  }
}

export function ScreenStage({
  space,
  capability,
  screen,
  initialState,
  highlight,
  activeRevId,
  baseRevId,
  revDiffActive = false,
  screenChanged = false,
  theme,
  compact = false,
  userSees,
  changesSummary,
  onSelectRegion,
}: ScreenStageProps): React.JSX.Element {
  const states = useMemo(
    () => normalizeStates(screen.states, initialState),
    [screen.states, initialState],
  );

  const [activeState, setActiveState] = useState<string>(initialState ?? states[0]?.id ?? "default");
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [xray, setXray] = useState(false);
  const [abMode, setAbMode] = useState<"rev" | "base">("rev");
  const [activeHotspotId, setActiveHotspotId] = useState<string | null>(highlight ?? null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    setAbMode("rev");
  }, [activeRevId, revDiffActive]);

  useEffect(() => {
    setActiveState(initialState ?? states[0]?.id ?? "default");
  }, [screen.screen, initialState, states]);

  useEffect(() => {
    if (highlight) setActiveHotspotId(highlight);
  }, [highlight]);

  const regionLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of screen.regions ?? []) {
      const explicitLabel = (r as unknown as { label?: string }).label;
      map.set(r.id, explicitLabel || humanizeId(r.id));
    }
    return map;
  }, [screen.regions]);

  const activeStateLabel = useMemo(
    () => states.find((s) => s.id === activeState)?.label ?? humanizeId(activeState),
    [states, activeState],
  );

  const syncIframeState = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const win = iframe.contentWindow;
    try {
      win?.postMessage({ type: "gw-state", state: activeState }, "*");
    } catch {
      // ignore cross-origin postMessage errors
    }
    let doc: Document | null = null;
    try {
      doc = iframe.contentDocument;
    } catch {
      return;
    }
    if (!doc) return;

    try {
      // 1. Inject style override to hide internal state switchers & humanize X-Ray region labels
      if (doc.head && !doc.head.querySelector("style[data-gw-stage-override]")) {
        const styleEl = doc.createElement("style");
        styleEl.setAttribute("data-gw-stage-override", "1");
        styleEl.textContent = `
          .state-switcher, [data-state-bar], .state-bar, .demo-states, [role="toolbar"][aria-label*="State" i] {
            display: none !important;
          }
          .modal-backdrop {
            inset: 0 !important;
          }
          [data-gw-region-label]::after {
            content: attr(data-gw-region-label) !important;
          }
        `;
        doc.head.appendChild(styleEl);
      }

      // Hide prototype .toolbar bars that only contain state-switching buttons
      doc.querySelectorAll<HTMLElement>(".toolbar").forEach((tb) => {
        const btns = tb.querySelectorAll("button");
        if (
          btns.length > 0 &&
          Array.from(btns).every(
            (b) =>
              (b.getAttribute("onclick") ?? "").includes("setState") ||
              b.hasAttribute("data-state"),
          )
        ) {
          tb.style.display = "none";
        }
      });

      // 2. Apply activeState inside the iframe DOM
      const setStateFn = (win as unknown as { setState?: (st: string) => void } | null)?.setState;
      if (typeof setStateFn === "function") {
        setStateFn(activeState);
      } else {
        const matchBtn = Array.from(doc.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) =>
            b.getAttribute("data-state") === activeState ||
            (b.getAttribute("onclick") ?? "").includes(`'${activeState}'`) ||
            (b.getAttribute("onclick") ?? "").includes(`"${activeState}"`),
        );
        if (matchBtn) {
          matchBtn.click();
        }
      }
      doc.body?.setAttribute("data-gw-state", activeState);
      doc.body?.setAttribute("data-state", activeState);

      // 3. Humanize X-Ray region labels and injected `state: ...` badges
      doc.querySelectorAll<HTMLElement>("[data-gw-region]").forEach((el) => {
        const regId = el.getAttribute("data-gw-region");
        if (regId) {
          el.setAttribute("data-gw-region-label", regionLabelMap.get(regId) ?? humanizeId(regId));
        }
      });

      doc.querySelectorAll<HTMLElement>("div, span").forEach((el) => {
        if (el.children.length === 0) {
          const txt = (el.textContent ?? "").trim();
          if (/^state:\s*\S+/i.test(txt)) {
            el.textContent = activeStateLabel;
          }
        }
      });
    } catch {
      // ignore DOM manipulation issues on restricted documents
    }
  }, [activeState, activeStateLabel, regionLabelMap]);

  useEffect(() => {
    syncIframeState();
  }, [syncIframeState, xray]);

  const title = screen.title ?? humanizeId(screen.screen);
  const medium = screen.medium;

  const combinedHotspots = useMemo<readonly (ScreenHotspot & { diff?: CapabilityChangeKind })[]>(() => {
    const list: (ScreenHotspot & { diff?: CapabilityChangeKind })[] = [];
    for (const h of medium.hotspots ?? []) {
      list.push(h);
    }
    for (const r of screen.regions ?? []) {
      if (r.box && !list.some((h) => h.id === r.id || h.region === r.id)) {
        list.push({
          id: r.id,
          label: humanizeId(r.id),
          box: r.box,
          region: r.id,
          diff: r.diff,
        });
      }
    }
    return list;
  }, [medium.hotspots, screen.regions]);

  const effectiveAssetRev = revDiffActive && abMode === "base" ? baseRevId : activeRevId;
  const showAbToggle = Boolean(
    revDiffActive && activeRevId && (medium.kind === "html-mockup" || medium.kind === "image") && medium.path,
  );

  const iframeKey = `${screen.screen}:${medium.path ?? medium.url ?? ""}:${effectiveAssetRev ?? "accepted"}:${theme}:${xray ? "1" : "0"}`;

  const iframeSrc = useMemo(() => {
    if (medium.kind === "html-mockup" && medium.path) {
      return buildCapabilityPrototypeUrl(
        space.workspace.id,
        capability.slug,
        medium.path,
        space.project_id ?? undefined,
        {
          state: activeState,
          xray,
          highlight: activeHotspotId ?? highlight,
          theme,
          ...(effectiveAssetRev ? { rev: effectiveAssetRev } : {}),
        },
      );
    }
    if (medium.kind === "real-ui" && medium.url) {
      return medium.url;
    }
    return null;
  }, [
    medium.kind,
    medium.path,
    medium.url,
    space.workspace.id,
    space.project_id,
    capability.slug,
    activeState,
    xray,
    activeHotspotId,
    highlight,
    theme,
    effectiveAssetRev,
  ]);

  const assetImageSrc = useMemo(() => {
    if ((medium.kind === "image" || medium.kind === "figma") && medium.path) {
      return buildCapabilityAssetUrl(
        space.workspace.id,
        capability.slug,
        medium.path,
        space.project_id ?? undefined,
        effectiveAssetRev,
      );
    }
    return null;
  }, [medium.kind, medium.path, space.workspace.id, space.project_id, capability.slug, effectiveAssetRev]);

  const showViewportToggle = Boolean(iframeSrc);
  const showXrayToggle = medium.kind === "html-mockup" && Boolean(medium.path);

  const renderBlueprint = (noteOverride?: string) => {
    const regions: readonly DesignScreenRegion[] = screen.regions ?? [];
    return (
      <div className="cx-blueprint-canvas">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingBottom: 10,
            borderBottom: "1px solid var(--border)",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Layers size={15} color="var(--accent)" />
            <strong style={{ fontSize: 13.5, color: "var(--text)" }}>{title}</strong>
            {screen.route && <span className="cx-stage-route">{screen.route}</span>}
          </div>
          <span className="badge" style={{ fontSize: 11 }}>
            State: {states.find((s) => s.id === activeState)?.label ?? humanizeId(activeState)}
          </span>
        </div>

        {(noteOverride ?? medium.note ?? screen.summary) && (
          <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
            {renderInlineText(noteOverride ?? medium.note ?? screen.summary)}
          </p>
        )}

        {regions.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {regions.map((region, idx) => {
              const isHighlighted = activeHotspotId === region.id || highlight === region.id;
              return (
                <button
                  key={region.id}
                  type="button"
                  className={`cx-blueprint-region diff-${region.diff} ${isHighlighted ? "highlighted" : ""}`}
                  onClick={() => {
                    setActiveHotspotId(region.id);
                    onSelectRegion?.(region.id);
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, width: "100%" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <span className="cx-region-pin">{idx + 1}</span>
                      <span style={{ fontWeight: 600, fontSize: 13, color: "var(--text)" }}>
                        {humanizeId(region.id)}
                      </span>
                    </div>
                    {region.diff !== "unchanged" && (
                      <span className={`cx-diff-pill ${region.diff}`}>{diffLabel(region.diff)}</span>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 11.5, color: "var(--text-muted)" }}>
                    {region.reads_projection && (
                      <span>Displays: {humanizeId(region.reads_projection)}</span>
                    )}
                    {region.calls && (
                      <span>Calls: {resolveEntityMeta(space, capability, region.calls).name}</span>
                    )}
                    {region.binds_to && (
                      <span>Bound to: {humanizeId(region.binds_to)}</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8 }}>
            {(screen.what_changed ?? []).map((item, idx) => (
              <div key={idx} className="cx-blueprint-region diff-modified" style={{ cursor: "default" }}>
                <span style={{ fontSize: 12, color: "var(--text)", lineHeight: 1.45 }}>{renderInlineText(item)}</span>
              </div>
            ))}
          </div>
        )}

        {medium.url && (
          <div style={{ paddingTop: 4 }}>
            <a
              href={medium.url}
              target="_blank"
              rel="noreferrer"
              className="secondary-btn"
              style={{ display: "inline-flex", textDecoration: "none", fontSize: 12 }}
            >
              {medium.kind === "figma" ? <Figma size={13} /> : <Globe size={13} />}
              {medium.kind === "figma" ? "Open Figma Frame" : "Open Live Preview"}
              <ExternalLink size={12} />
            </a>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={`cx-stage ${compact ? "compact" : ""}`}>
      {/* Browser Window Chrome */}
      <div className="cx-stage-chrome">
        <div className="cx-stage-title-group">
          <span className="cx-browser-dots" aria-hidden>
            <span className="cx-browser-dot red" />
            <span className="cx-browser-dot amber" />
            <span className="cx-browser-dot green" />
          </span>
          <strong style={{ fontSize: 13, color: "var(--text)" }}>{title}</strong>
          {screen.route && <span className="cx-stage-route">{screen.route}</span>}
          {screen.change_kind !== "unchanged" && (
            <span className={`cx-diff-pill ${screen.change_kind}`}>
              {diffLabel(screen.change_kind)}
            </span>
          )}
          <span className="badge" style={{ fontSize: 10.5 }}>
            {mediumBadgeLabel(medium.kind)}
          </span>
        </div>

        <div className="cx-stage-controls">
          {showAbToggle && (
            <div
              className="cap-rev-target-seg"
              role="group"
              aria-label="Compare revision vs base visual"
              title={screenChanged ? "Compare this revision's screen against base" : "Toggle between revision and base visual"}
            >
              <button
                type="button"
                className={abMode === "rev" ? "active" : ""}
                onClick={() => setAbMode("rev")}
              >
                Rev
              </button>
              <button
                type="button"
                className={abMode === "base" ? "active" : ""}
                onClick={() => setAbMode("base")}
              >
                Base
              </button>
            </div>
          )}
          {showXrayToggle && (
            <button
              type="button"
              className={`icon-btn ${xray ? "active" : ""}`}
              onClick={() => setXray((v) => !v)}
              title="Highlights screen regions added or changed by this capability"
            >
              <Eye size={13} /> X-Ray
            </button>
          )}
          {showViewportToggle && (
            <div className="pill-group">
              <button
                type="button"
                className={`icon-btn ${viewport === "desktop" ? "active" : ""}`}
                onClick={() => setViewport("desktop")}
                title="Desktop viewport"
              >
                <Monitor size={13} />
              </button>
              <button
                type="button"
                className={`icon-btn ${viewport === "mobile" ? "active" : ""}`}
                onClick={() => setViewport("mobile")}
                title="Mobile viewport"
              >
                <Smartphone size={13} />
              </button>
            </div>
          )}
          {medium.kind === "figma" && medium.url && (
            <a
              href={medium.url}
              target="_blank"
              rel="noreferrer"
              className="icon-btn"
              style={{ textDecoration: "none" }}
              title="Open in Figma"
            >
              <Figma size={13} /> Figma <ExternalLink size={11} />
            </a>
          )}
        </div>
      </div>

      {/* State Switcher Bar */}
      {states.length > 1 && (
        <div className="cx-state-bar">
          <span style={{ fontSize: 11, fontWeight: 600, color: "var(--text-faint)", marginRight: 4 }}>
            State:
          </span>
          {states.map((st) => (
            <button
              key={st.id}
              type="button"
              className={`cx-state-pill ${activeState === st.id ? "active" : ""}`}
              onClick={() => setActiveState(st.id)}
            >
              {st.label}
            </button>
          ))}
        </div>
      )}

      {/* Main Visual Stage */}
      <div className="cx-stage-viewport">
        {iframeSrc ? (
          <iframe
            ref={iframeRef}
            key={iframeKey}
            src={iframeSrc}
            onLoad={syncIframeState}
            title={`${title} (${activeStateLabel})`}
            className={`cx-iframe-frame ${viewport === "mobile" ? "mobile" : ""}`}
            sandbox="allow-scripts allow-same-origin"
          />
        ) : assetImageSrc ? (
          <div className="cx-image-stage">
            <img src={assetImageSrc} alt={title} />
            {combinedHotspots.map((hs, idx) => {
              const [x, y, w, h] = hs.box;
              const isSelected = activeHotspotId === hs.id || activeHotspotId === hs.region;
              return (
                <button
                  key={hs.id}
                  type="button"
                  className={`cx-hotspot-box ${isSelected ? "active" : ""}`}
                  style={{
                    left: `${x}%`,
                    top: `${y}%`,
                    width: `${w}%`,
                    height: `${h}%`,
                  }}
                  title={hs.label}
                  onClick={() => {
                    setActiveHotspotId(hs.id);
                    onSelectRegion?.(hs.region ?? hs.id);
                  }}
                >
                  <span className="cx-hotspot-pin">{idx + 1}</span>
                  <span className="cx-hotspot-tag">{hs.label}</span>
                </button>
              );
            })}
          </div>
        ) : (
          renderBlueprint()
        )}
      </div>

      {/* Optional Walkthrough Contextual Callout */}
      {(userSees || changesSummary) && (
        <div className="cx-stage-callout">
          {userSees && (
            <div style={{ display: "flex", alignItems: "flex-start", gap: 6 }}>
              <Sparkles size={13} color="var(--accent)" style={{ flexShrink: 0, marginTop: 2 }} />
              <span>
                <strong>What the user sees:</strong> {renderInlineText(userSees)}
              </span>
            </div>
          )}
          {changesSummary && (
            <div style={{ color: "var(--text-muted)", paddingLeft: userSees ? 19 : 0 }}>
              <strong>What changed:</strong> {renderInlineText(changesSummary)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
