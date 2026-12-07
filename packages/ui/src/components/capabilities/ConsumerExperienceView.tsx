import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Code2,
  Copy,
  KeyRound,
  Layout,
  Lock,
  Play,
  Repeat,
  ShieldAlert,
  Sparkles,
  Terminal,
  User,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type {
  CapabilityChangeKind,
  CapabilityDesignScreenSpec,
  CapabilitySemanticDiff,
  DesignInterfaceOperation,
  DesignInterfaceSpec,
  FieldDiffSpec,
  InterfaceOperationDelta,
  LoadedCapabilityPayload,
  SpacePayload,
} from "../../types";
import { humanizeId, renderInlineText, resolveEntityMeta, safeText } from "./humanize";
import { RevDeltaPill, RevTabSummaryStrip } from "./RevisionDiffChrome";
import { ScreenStage } from "./ScreenStage";
import "./walkthrough-ux.css";

export interface ConsumerExperienceViewProps {
  readonly space: SpacePayload;
  readonly capability: LoadedCapabilityPayload;
  readonly revDiff?: CapabilitySemanticDiff;
  readonly revAgainstLabel?: string;
  readonly activeRevId?: string;
  readonly baseRevId?: string;
  readonly theme: "light" | "dark";
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
  readonly onNavigateTab: (tab: string, opts?: { wt?: string; step?: number }) => void;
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

function methodClass(method?: string): string {
  const m = (method ?? "rpc").toLowerCase();
  if (m === "get" || m === "post" || m === "put" || m === "patch" || m === "delete") return m;
  return "rpc";
}

function CopyableCodeBlock({ label, code }: { readonly label: string; readonly code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="cx-code-box">
      <div className="cx-code-head">
        <span>{label}</span>
        <button
          type="button"
          className="icon-btn"
          style={{ padding: "2px 6px", fontSize: 10.5, color: "var(--code-text)" }}
          onClick={() => {
            navigator.clipboard?.writeText(code).catch(() => {});
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={11} color="#34d399" /> : <Copy size={11} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="cx-code-pre">{code}</pre>
    </div>
  );
}

function FieldDiffTable({
  title,
  fields,
}: {
  readonly title: string;
  readonly fields: readonly FieldDiffSpec[];
}) {
  if (fields.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div className="cx-side-label">{title}</div>
      <div className="wt-field-table-wrap">
        <table className="wt-field-table">
          <thead>
            <tr>
              <th>Field</th>
              <th>Type</th>
              <th>Change</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((f, idx) => (
              <tr key={`${f.name}-${idx}`} className={f.diff !== "unchanged" ? `diff-${f.diff}` : undefined}>
                <td className="mono" style={{ fontWeight: f.diff !== "unchanged" ? 700 : 500 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span>{f.name}</span>
                    {f.sensitivity === "secret" && (
                      <span
                        className="cx-sens-pill secret"
                        title="Sensitive value — stripped from logs, events, and responses"
                      >
                        <Lock size={10} /> Secret / Stripped
                      </span>
                    )}
                    {f.sensitivity === "pii" && (
                      <span className="cx-sens-pill pii">
                        <ShieldAlert size={10} /> PII
                      </span>
                    )}
                    {f.sensitivity === "internal" && (
                      <span className="cx-sens-pill internal">Internal</span>
                    )}
                  </div>
                </td>
                <td className="mono" style={{ color: "var(--text-muted)" }}>
                  {f.type ?? "—"}
                </td>
                <td>
                  <span className={`cx-diff-pill ${f.diff}`}>{diffLabel(f.diff)}</span>
                </td>
                <td style={{ color: "var(--text-muted)", fontSize: 11.5 }}>{f.note ? renderInlineText(f.note) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function OperationCard({
  op,
  revOpDelta,
}: {
  readonly op: DesignInterfaceOperation;
  readonly revOpDelta?: InterfaceOperationDelta;
}) {
  const methodLabel = op.method ? op.method.toUpperCase() : "RPC";
  const endpointLabel = op.path ?? op.rpc ?? "Operation";
  const hasHeaders = Boolean(op.response_headers && Object.keys(op.response_headers).length > 0);

  return (
    <div className={`cx-op-card ${revOpDelta ? "rev-delta-card" : ""}`}>
      <div className="cx-op-head">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className={`cx-method-badge ${methodClass(op.method)}`}>{methodLabel}</span>
          <span className="cx-op-path">{endpointLabel}</span>
          {op.change_kind && op.change_kind !== "unchanged" && (
            <span className={`cx-diff-pill ${op.change_kind}`}>{diffLabel(op.change_kind)}</span>
          )}
          {revOpDelta && <RevDeltaPill kind={revOpDelta.kind} />}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {op.idempotency_key && (
            <span className="badge" style={{ fontSize: 11 }}>
              Idempotency: <span className="mono">{op.idempotency_key}</span>
            </span>
          )}
        </div>
      </div>

      <div className="cx-op-body">
        {op.summary && (
          <p style={{ margin: 0, fontSize: 13, color: "var(--text)", lineHeight: 1.5 }}>{renderInlineText(op.summary)}</p>
        )}

        {op.headers && op.headers.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span className="cx-side-label" style={{ marginRight: 4 }}>Headers:</span>
            {op.headers.map((h, idx) => (
              <span key={idx} className="badge mono" style={{ fontSize: 11 }}>{h}</span>
            ))}
          </div>
        )}

        {op.request_fields && op.request_fields.length > 0 && (
          <FieldDiffTable title="Request Fields" fields={op.request_fields} />
        )}

        {op.response_fields && op.response_fields.length > 0 && (
          <FieldDiffTable title="Response Fields" fields={op.response_fields} />
        )}

        {(op.request_example || op.response_example) && (
          <div className="cx-code-grid">
            {op.request_example && <CopyableCodeBlock label="Request Example" code={op.request_example} />}
            {op.response_example && <CopyableCodeBlock label="Response Example" code={op.response_example} />}
          </div>
        )}

        {hasHeaders && op.response_headers && (
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <div className="cx-side-label">Response Headers</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {Object.entries(op.response_headers).map(([k, v]) => (
                <span key={k} className="badge mono" style={{ fontSize: 11 }}>
                  {k}: {v}
                </span>
              ))}
            </div>
          </div>
        )}

        {op.errors && op.errors.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div className="cx-side-label">Error Semantics</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {op.errors.map((err, idx) => (
                <div key={`${err.code}-${idx}`} className="cx-error-row">
                  <span className="cx-error-code">{safeText(err.code)}</span>
                  <span style={{ color: "var(--text)", lineHeight: 1.4 }}>{renderInlineText(err.meaning)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function opDeltaKey(op: DesignInterfaceOperation): string {
  if (op.rpc) return `RPC ${op.rpc}`;
  const method = op.method?.toUpperCase() ?? "";
  const p = op.path ?? "";
  return `${method} ${p}`.trim() || "operation";
}

export function ConsumerExperienceView({
  space,
  capability,
  revDiff,
  revAgainstLabel,
  activeRevId,
  baseRevId,
  theme,
  onOpenEntity,
  onNavigateTab,
}: ConsumerExperienceViewProps): React.JSX.Element {
  const design = capability.design;
  const screens: readonly CapabilityDesignScreenSpec[] = design?.screens ?? [];
  const interfaces: readonly DesignInterfaceSpec[] = design?.interfaces ?? [];
  const devex = design?.developer_experience;
  const walkthroughs = capability.walkthroughs?.walkthroughs ?? capability.manifest.walkthroughs ?? [];

  const screenDeltaById = useMemo(
    () => new Map((revDiff?.design.screens ?? []).map((s) => [s.id, s])),
    [revDiff],
  );
  const removedScreens = useMemo(
    () => (revDiff?.design.screens ?? []).filter((s) => s.kind === "removed"),
    [revDiff],
  );
  const ifaceDeltaById = useMemo(
    () => new Map((revDiff?.design.interfaces ?? []).map((i) => [i.id, i])),
    [revDiff],
  );

  const hasScreens = screens.length > 0;
  const hasInterfaces = interfaces.length > 0 || Boolean(devex);

  const [sectionMode, setSectionMode] = useState<"ui" | "dev">(hasScreens ? "ui" : "dev");
  const [selectedScreenId, setSelectedScreenId] = useState<string>(screens[0]?.screen ?? "");
  const [highlightedRegion, setHighlightedRegion] = useState<string | undefined>(undefined);
  const [selectedInterfaceIdx, setSelectedInterfaceIdx] = useState<number>(0);

  useEffect(() => {
    setSectionMode(hasScreens ? "ui" : "dev");
    setSelectedScreenId(screens[0]?.screen ?? "");
    setHighlightedRegion(undefined);
    setSelectedInterfaceIdx(0);
  }, [capability.id, hasScreens, screens]);

  const activeScreen = screens.find((s) => s.screen === selectedScreenId) ?? screens[0];
  const activeInterface = interfaces[selectedInterfaceIdx] ?? interfaces[0];

  // Find walkthrough steps referencing the active screen so users can jump straight to the flow!
  const relatedWalkthroughSteps = useMemo(() => {
    if (!activeScreen) return [];
    const hits: { wtId: string; wtTitle: string; stepIndex: number; stepNumber: string; stepLabel: string }[] = [];
    for (const wt of walkthroughs) {
      wt.steps.forEach((st, idx) => {
        const refScreen = st.screen_state?.screen ?? st.consumer?.screen;
        if (refScreen === activeScreen.screen) {
          const stepNumber = st.number_label ?? String(st.step ?? idx + 1);
          hits.push({
            wtId: wt.id,
            wtTitle: wt.title.replace(/\s*->\s*/g, " → "),
            stepIndex: idx,
            stepNumber,
            stepLabel: (st.title ?? st.label ?? st.action ?? `Step ${stepNumber}`).replace(/\s*->\s*/g, " → "),
          });
        }
      });
    }
    return hits;
  }, [activeScreen, walkthroughs]);

  // Summary counts for header pills
  const screenCounts = useMemo(() => {
    const c = { added: 0, modified: 0, removed: 0 };
    for (const s of screens) {
      if (s.change_kind === "added") c.added++;
      else if (s.change_kind === "modified") c.modified++;
      else if (s.change_kind === "removed") c.removed++;
    }
    return c;
  }, [screens]);

  const opCounts = useMemo(() => {
    const c = { added: 0, modified: 0, removed: 0 };
    for (const iface of interfaces) {
      for (const op of iface.operations ?? []) {
        if (op.change_kind === "added") c.added++;
        else if (op.change_kind === "modified") c.modified++;
        else if (op.change_kind === "removed") c.removed++;
      }
    }
    return c;
  }, [interfaces]);

  // Empty / non-applicable state
  if (!design || (design.applicable === false && !hasScreens && !hasInterfaces)) {
    return (
      <div className="cx-page">
        <div className="cx-empty-state">
          <Layout size={28} color="var(--text-faint)" />
          <h3 style={{ margin: 0, fontSize: 15, color: "var(--text)" }}>
            No Direct Consumer Surface
          </h3>
          <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)", lineHeight: 1.5 }}>
            {design?.reason ??
              "This capability operates behind the scenes without direct user-facing screens or public developer APIs."}
          </p>
          <button
            type="button"
            className="primary-btn"
            onClick={() => onNavigateTab("system")}
          >
            Inspect Systems & Data <ArrowRight size={14} />
          </button>
        </div>
      </div>
    );
  }

  const isViewingDev = hasInterfaces && (!hasScreens || sectionMode === "dev");

  const consumerPersona = isViewingDev
    ? (devex?.persona ?? "External Developer")
    : (walkthroughs[0]?.actor?.name ?? "End User");

  const consumerModeLabel = isViewingDev
    ? "Developer API & SDK"
    : hasScreens && hasInterfaces
      ? "UI Screens"
      : "UI Journey";

  const heroSummary = isViewingDev
    ? (devex?.onboarding_summary ?? design.journey_summary ?? capability.manifest.brief.problem)
    : (design.journey_summary ?? devex?.onboarding_summary ?? capability.manifest.brief.problem);

  return (
    <div className="cx-page">
      <div className="cx-container">
        <RevTabSummaryStrip tab="design" diff={revDiff} againstLabel={revAgainstLabel} />
        {/* Consumer Journey Header */}
        <section className="cx-hero">
          <div className="cx-hero-copy">
            <div className="cx-hero-title-row">
              <span className="wt-actor-chip">
                {isViewingDev ? <Terminal size={12} /> : <User size={12} />}
                {consumerPersona}
              </span>
              <span className="badge indigo">{consumerModeLabel}</span>
              {screenCounts.added > 0 && (
                <span className="cx-diff-pill added">+{screenCounts.added} Added {screenCounts.added === 1 ? "Screen" : "Screens"}</span>
              )}
              {screenCounts.modified > 0 && (
                <span className="cx-diff-pill modified">~{screenCounts.modified} Updated {screenCounts.modified === 1 ? "Screen" : "Screens"}</span>
              )}
              {screenCounts.removed > 0 && (
                <span className="cx-diff-pill removed">-{screenCounts.removed} Removed</span>
              )}
              {opCounts.added > 0 && (
                <span className="cx-diff-pill added">+{opCounts.added} Added {opCounts.added === 1 ? "Operation" : "Operations"}</span>
              )}
              {opCounts.modified > 0 && (
                <span className="cx-diff-pill modified">~{opCounts.modified} Updated {opCounts.modified === 1 ? "Operation" : "Operations"}</span>
              )}
            </div>
            <h2 className="cx-hero-title">What the Consumer Experiences</h2>
            <p className="cx-hero-summary">
              {renderInlineText(heroSummary)}
            </p>
          </div>

          <div className="cx-hero-actions">
            {hasScreens && hasInterfaces && (
              <div className="wt-segmented">
                <button
                  type="button"
                  className={`wt-segmented-btn ${sectionMode === "ui" ? "active" : ""}`}
                  onClick={() => setSectionMode("ui")}
                >
                  <Layout size={13} /> UI Screens ({screens.length})
                </button>
                <button
                  type="button"
                  className={`wt-segmented-btn ${sectionMode === "dev" ? "active" : ""}`}
                  onClick={() => setSectionMode("dev")}
                >
                  <Code2 size={13} /> Developer API & SDK ({interfaces.length})
                </button>
              </div>
            )}
            {walkthroughs.length > 0 && (
              <button
                type="button"
                className="secondary-btn"
                onClick={() => onNavigateTab("walkthroughs")}
              >
                <Play size={13} /> Walk Through End-to-End
              </button>
            )}
          </div>
        </section>

        {/* ── UI Screens Section ───────────────────────────────────────────── */}
        {hasScreens && (!hasInterfaces || sectionMode === "ui") && activeScreen && (
          <section style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {/* Screen Change Strip */}
            <div className="cx-screen-strip">
              {screens.map((sc) => {
                const isSelected = sc.screen === activeScreen.screen;
                const scTitle = sc.title ?? humanizeId(sc.screen);
                const scDelta = screenDeltaById.get(sc.screen);
                return (
                  <button
                    key={sc.screen}
                    type="button"
                    className={`cx-screen-card-btn ${isSelected ? "active" : ""} ${scDelta ? "rev-delta-card" : ""}`}
                    onClick={() => {
                      setSelectedScreenId(sc.screen);
                      setHighlightedRegion(undefined);
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 6, width: "100%" }}>
                      <strong className="cx-screen-card-title">
                        {scTitle}
                      </strong>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                        {scDelta && <RevDeltaPill kind={scDelta.kind} />}
                        {sc.change_kind !== "unchanged" && (
                          <span className={`cx-diff-pill ${sc.change_kind}`}>
                            {diffLabel(sc.change_kind)}
                          </span>
                        )}
                      </span>
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--text-faint)", minWidth: 0, width: "100%" }}>
                      {sc.route && (
                        <span className="mono cx-screen-route" title={sc.route}>
                          {sc.route}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
              {removedScreens.map((sc) => (
                <div
                  key={`rm-screen-${sc.id}`}
                  className="cx-screen-card-btn rev-delta-ghost"
                  style={{ cursor: "default" }}
                >
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 6, width: "100%" }}>
                    <strong className="cx-screen-card-title" style={{ textDecoration: "line-through" }}>
                      {sc.title ?? humanizeId(sc.id)}
                    </strong>
                    <RevDeltaPill kind="removed" />
                  </div>
                </div>
              ))}
            </div>

            {/* Main Split: ScreenStage + What Changed & Data Connections */}
            <div className="cx-screen-split">
              <ScreenStage
                space={space}
                capability={capability}
                screen={activeScreen}
                highlight={highlightedRegion}
                activeRevId={activeRevId}
                baseRevId={baseRevId}
                revDiffActive={Boolean(revDiff)}
                screenChanged={Boolean(screenDeltaById.get(activeScreen.screen))}
                theme={theme}
                onSelectRegion={(regionId) => setHighlightedRegion(regionId)}
              />

              <aside className="cx-side-card">
                <div className="cx-side-section">
                  <div className="cx-side-label">What Changed on This Screen</div>
                  <p style={{ margin: 0, fontSize: 13, color: "var(--text)", lineHeight: 1.5 }}>
                    {renderInlineText(activeScreen.summary)}
                  </p>
                  {activeScreen.what_changed && activeScreen.what_changed.length > 0 && (
                    <ul className="cx-bullet-list">
                      {activeScreen.what_changed.map((item, idx) => (
                        <li key={idx}>{renderInlineText(item)}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {activeScreen.regions && activeScreen.regions.length > 0 && (
                  <div className="cx-side-section">
                    <div className="cx-side-label">Annotated Screen Regions</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {activeScreen.regions.map((reg) => {
                        const isActive = highlightedRegion === reg.id;
                        return (
                          <button
                            key={reg.id}
                            type="button"
                            onClick={() => setHighlightedRegion(isActive ? undefined : reg.id)}
                            style={{
                              textAlign: "left",
                              padding: "8px 10px",
                              borderRadius: 8,
                              border: `1px solid ${isActive ? "var(--accent)" : "var(--border)"}`,
                              background: isActive ? "var(--accent-soft)" : "var(--surface-recessed)",
                              cursor: "pointer",
                              display: "flex",
                              flexDirection: "column",
                              gap: 4,
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                              <span style={{ fontWeight: 600, fontSize: 12.5, color: "var(--text)" }}>
                                {humanizeId(reg.id)}
                              </span>
                              {reg.diff !== "unchanged" && (
                                <span className={`cx-diff-pill ${reg.diff}`}>{diffLabel(reg.diff)}</span>
                              )}
                            </div>
                            <div style={{ fontSize: 11.5, color: "var(--text-muted)", display: "flex", flexWrap: "wrap", gap: 6 }}>
                              {reg.reads_projection && <span>Reads: {humanizeId(reg.reads_projection)}</span>}
                              {reg.calls && <span>Calls: {resolveEntityMeta(space, capability, reg.calls).name}</span>}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {((activeScreen.feeds_from && activeScreen.feeds_from.length > 0) ||
                  (activeScreen.triggers && activeScreen.triggers.length > 0)) && (
                  <div className="cx-side-section">
                    <div className="cx-side-label">Data & API Connections</div>
                    {activeScreen.feeds_from && activeScreen.feeds_from.length > 0 && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                        <span style={{ fontSize: 11.5, color: "var(--text-muted)", fontWeight: 500 }}>
                          Displays data from:
                        </span>
                        <div className="cx-chip-list">
                          {activeScreen.feeds_from.map((ref) => {
                            const meta = resolveEntityMeta(space, capability, ref);
                            const tab = meta.kind === "store" || meta.kind === "cache" ? "data" : "entrypoints";
                            return meta.existsInSpace ? (
                              <button
                                key={ref}
                                type="button"
                                className="cx-entity-chip"
                                onClick={() => onOpenEntity(meta.component?.id ?? meta.id, { tab })}
                              >
                                {meta.name} <ArrowUpRight size={11} />
                              </button>
                            ) : (
                              <span key={ref} className="cx-entity-chip static">
                                {meta.name}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {activeScreen.triggers && activeScreen.triggers.length > 0 && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 4 }}>
                        <span style={{ fontSize: 11.5, color: "var(--text-muted)", fontWeight: 500 }}>
                          User actions trigger:
                        </span>
                        <div className="cx-chip-list">
                          {activeScreen.triggers.map((ref) => {
                            const meta = resolveEntityMeta(space, capability, ref);
                            const tab = meta.kind === "store" || meta.kind === "cache" ? "data" : "entrypoints";
                            return meta.existsInSpace ? (
                              <button
                                key={ref}
                                type="button"
                                className="cx-entity-chip"
                                onClick={() => onOpenEntity(meta.component?.id ?? meta.id, { tab })}
                              >
                                {meta.name} <ArrowUpRight size={11} />
                              </button>
                            ) : (
                              <span key={ref} className="cx-entity-chip static">
                                {meta.name}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {relatedWalkthroughSteps.length > 0 && (
                  <div className="cx-side-section">
                    <div className="cx-side-label">See in Walkthrough</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                      {relatedWalkthroughSteps.map((hit, idx) => {
                        const fullLabel = `Step ${hit.stepNumber} · ${hit.wtTitle} — ${hit.stepLabel}`;
                        return (
                          <button
                            key={`${hit.wtId}-${hit.stepIndex}-${idx}`}
                            type="button"
                            className="secondary-btn"
                            style={{ justifyContent: "space-between", fontSize: 12 }}
                            title={fullLabel}
                            onClick={() => onNavigateTab("walkthroughs", { wt: hit.wtId, step: hit.stepIndex })}
                          >
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              <strong>Step {hit.stepNumber}</strong> · {hit.wtTitle}
                            </span>
                            <ArrowRight size={13} style={{ flexShrink: 0 }} />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </aside>
            </div>
          </section>
        )}

        {/* ── Developer API / SDK Section ──────────────────────────────────── */}
        {hasInterfaces && (!hasScreens || sectionMode === "dev") && (
          <section style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {/* Developer Experience Overview */}
            {devex && (
              <div className="cx-devex-grid">
                {devex.auth_and_ergonomics && devex.auth_and_ergonomics.length > 0 && (
                  <div className="cx-devex-card">
                    <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                      <KeyRound size={15} color="var(--accent)" />
                      <strong style={{ fontSize: 13.5, color: "var(--text)" }}>
                        Authentication & Ergonomics
                      </strong>
                    </div>
                    <ul className="cx-bullet-list">
                      {devex.auth_and_ergonomics.map((item, idx) => (
                        <li key={idx}>{renderInlineText(item)}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {devex.pagination_and_idempotency && devex.pagination_and_idempotency.length > 0 && (
                  <div className="cx-devex-card">
                    <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                      <Repeat size={15} color="var(--teal)" />
                      <strong style={{ fontSize: 13.5, color: "var(--text)" }}>
                        Pagination & Idempotency Guarantees
                      </strong>
                    </div>
                    <ul className="cx-bullet-list">
                      {devex.pagination_and_idempotency.map((item, idx) => (
                        <li key={idx}>{renderInlineText(item)}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Interface Switcher when >1 */}
            {interfaces.length > 1 && (
              <div className="cx-iface-tabs" role="tablist" aria-label="Developer interfaces">
                {interfaces.map((iface, idx) => {
                  const rawProto = iface.protocol ?? iface.kind ?? "";
                  return (
                    <button
                      key={`${iface.surface}-${idx}`}
                      type="button"
                      role="tab"
                      aria-selected={idx === selectedInterfaceIdx}
                      className={`cx-iface-tab ${idx === selectedInterfaceIdx ? "active" : ""}`}
                      onClick={() => setSelectedInterfaceIdx(idx)}
                      title={rawProto ? `${humanizeId(iface.surface)} (${rawProto})` : humanizeId(iface.surface)}
                    >
                      <span className="cx-iface-tab-name">{humanizeId(iface.surface)}</span>
                      {rawProto && (
                        <span className="cx-iface-proto">{rawProto}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Active Interface Detail */}
            {activeInterface && (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="cx-devex-card">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <Code2 size={16} color="var(--accent)" />
                      <strong style={{ fontSize: 15, color: "var(--text)" }}>
                        {humanizeId(activeInterface.surface)}
                      </strong>
                      {(activeInterface.protocol || activeInterface.kind) && (
                        <span className="badge indigo">
                          {activeInterface.protocol ?? activeInterface.kind}
                        </span>
                      )}
                      {activeInterface.compatibility && (
                        <span className="badge emerald">{activeInterface.compatibility}</span>
                      )}
                    </div>
                    {activeInterface.owner && (() => {
                      const ownerMeta = resolveEntityMeta(space, capability, activeInterface.owner);
                      return ownerMeta.existsInSpace ? (
                        <button
                          type="button"
                          className="primary-btn"
                          style={{ fontSize: 12, padding: "5px 11px" }}
                          onClick={() => onOpenEntity(ownerMeta.component?.id ?? ownerMeta.id, { tab: "entrypoints" })}
                        >
                          View Full Service API (With Capability Changes) <ArrowUpRight size={13} />
                        </button>
                      ) : (
                        <span className="cx-entity-chip static">Owned by {ownerMeta.name}</span>
                      );
                    })()}
                  </div>

                  {activeInterface.summary && (
                    <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)", lineHeight: 1.5 }}>
                      {renderInlineText(activeInterface.summary)}
                    </p>
                  )}

                  {activeInterface.principles && activeInterface.principles.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {activeInterface.principles.map((p, idx) => (
                        <span
                          key={idx}
                          className="cx-entity-chip static"
                          style={{ fontSize: 11.5, alignItems: "flex-start", lineHeight: 1.45 }}
                        >
                          <Sparkles size={11} color="var(--accent)" style={{ flexShrink: 0, marginTop: 3 }} />
                          <span>{renderInlineText(p)}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Operations */}
                {activeInterface.operations && activeInterface.operations.length > 0 && (() => {
                  const ifaceDelta = ifaceDeltaById.get(activeInterface.surface);
                  const opDeltaByKey = new Map((ifaceDelta?.operations ?? []).map((o) => [o.key, o]));
                  const removedOps = (ifaceDelta?.operations ?? []).filter((o) => o.kind === "removed");
                  return (
                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      {activeInterface.operations.map((op, idx) => (
                        <OperationCard
                          key={`${op.method ?? "rpc"}-${op.path ?? op.rpc ?? idx}`}
                          op={op}
                          revOpDelta={opDeltaByKey.get(opDeltaKey(op))}
                        />
                      ))}
                      {removedOps.map((rop) => (
                        <div key={`rm-op-${rop.key}`} className="cx-op-card rev-delta-ghost" style={{ padding: "10px 14px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <RevDeltaPill kind="removed" />
                            <span className="mono" style={{ textDecoration: "line-through", fontSize: 12.5 }}>
                              {rop.key}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })()}

                {/* Interface-level Call -> Response Examples */}
                {activeInterface.examples && activeInterface.examples.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div className="cx-side-label">Calling Examples</div>
                    {activeInterface.examples.map((ex, idx) => (
                      <div key={idx} className="cx-devex-card">
                        <strong style={{ fontSize: 13, color: "var(--text)" }}>{ex.name}</strong>
                        <div className="cx-code-grid">
                          <CopyableCodeBlock label="Call" code={ex.call} />
                          <CopyableCodeBlock label="Returns" code={ex.returns} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Envelope / Top-Level Request-Response Examples */}
                {(activeInterface.example_request || activeInterface.example_response || activeInterface.envelope_example) && (
                  <div className="cx-code-grid">
                    {activeInterface.example_request && (
                      <CopyableCodeBlock label="Example Request" code={activeInterface.example_request} />
                    )}
                    {activeInterface.example_response && (
                      <CopyableCodeBlock label="Example Response" code={activeInterface.example_response} />
                    )}
                    {activeInterface.envelope_example && (
                      <CopyableCodeBlock label="Event Envelope" code={activeInterface.envelope_example} />
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
