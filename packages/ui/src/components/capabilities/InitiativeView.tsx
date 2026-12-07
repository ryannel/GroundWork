import {
  ArrowRight,
  CheckCircle2,
  Compass,
  Cpu,
  GitBranch,
  Info,
  Layers,
  MessageSquare,
  Milestone,
  Rocket,
  Scale,
  Search,
  Target,
  User,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type {
  CapabilityDisposition,
  CapabilityPosture,
  LoadedCapabilityPayload,
  LoadedInitiativePayload,
  SpacePayload,
} from "../../types";
import {
  type DecisionLogEntry,
  DecisionLogPanel,
  decisionToLogEntry,
  questionToLogEntry,
} from "./DecisionLogPanel";
import { humanizeId, renderInlineText, resolveEntityMeta, safeText } from "./humanize";
import { ReviewNotesDrawer } from "./ReviewNotesDrawer";

export type InitiativeTabId =
  | "brief"
  | "capabilities"
  | "journeys"
  | "decisions";

export interface InitiativeViewProps {
  readonly space: SpacePayload;
  readonly initiative: LoadedInitiativePayload;
  readonly activeTab?: string;
  readonly onSelectTab?: (tab: string) => void;
  readonly onSelectCapability: (
    capabilitySlug: string,
    opts?: { initiative?: string; tab?: string; rev?: string; diff?: "base" | "accepted" | "off" },
  ) => void;
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
  readonly onRefresh?: () => void;
}

export function formatPostureLabel(posture?: CapabilityPosture): string {
  switch (posture) {
    case "exploring":
      return "Exploring";
    case "shaping":
      return "Shaping";
    case "building":
      return "Building";
    case "rolling-out":
      return "Rolling Out";
    case "landed":
      return "Landed";
    default:
      return "Shaping";
  }
}

export function formatPostureTooltip(posture?: CapabilityPosture): string {
  switch (posture) {
    case "exploring":
      return "Exploring — Early discovery: problem framing and approach options are still open.";
    case "shaping":
      return "Shaping — Design, contracts, and scope are actively being refined and reviewed.";
    case "building":
      return "Building — Ready and actively being implemented by engineering.";
    case "rolling-out":
      return "Rolling Out — Deployed progressively behind flags or canary stages.";
    case "landed":
      return "Landed — Live in production and verified against success outcomes.";
    default:
      return "Shaping — Design, contracts, and scope are actively being refined and reviewed.";
  }
}

export function formatReversibilityLabel(
  reversibility: "one-way" | "two-way",
): { readonly label: string; readonly tooltip: string } {
  if (reversibility === "one-way") {
    return {
      label: "Hard to reverse",
      tooltip: "One-way door: costly or difficult to undo once shipped.",
    };
  }
  return {
    label: "Reversible",
    tooltip: "Two-way door: easy to adjust or roll back later.",
  };
}

export function SystemContextPrimer({
  space,
  authoredContext,
}: {
  readonly space: SpacePayload;
  readonly authoredContext?: string;
}) {
  const summary = safeText(authoredContext).trim();
  if (!summary) return null;

  const spaceName = space.config.name || space.workspace.name;

  return (
    <div className="cap-system-primer" role="note" aria-label="System context">
      <div className="cap-system-primer-head">
        <Info size={13} className="cap-system-primer-icon" aria-hidden="true" />
        <span className="cap-system-primer-label">
          System Context — {spaceName}
        </span>
      </div>
      <p className="cap-system-primer-text">{renderInlineText(summary)}</p>
    </div>
  );
}

export function posturePillClass(posture?: CapabilityPosture): string {
  switch (posture) {
    case "building":
      return "cap-pill-accent";
    case "rolling-out":
      return "cap-pill-amber";
    case "landed":
      return "cap-pill-emerald";
    default:
      return "cap-pill-neutral";
  }
}

export function formatDispositionLabel(disposition?: CapabilityDisposition): string {
  switch (disposition) {
    case "build":
      return "Build";
    case "manual":
      return "Manual";
    case "buy":
      return "Buy";
    case "defer":
      return "Defer";
    default:
      return "Build";
  }
}

function formatDispositionPortfolioLabel(disposition?: CapabilityDisposition): string {
  switch (disposition) {
    case "build":
      return "Build";
    case "manual":
      return "Manual";
    case "buy":
      return "Buy / Configure";
    case "defer":
      return "Defer";
    default:
      return "Build";
  }
}

export function dispositionPillClass(disposition?: CapabilityDisposition): string {
  switch (disposition) {
    case "manual":
      return "cap-pill-manual";
    case "buy":
      return "cap-pill-buy";
    case "defer":
      return "cap-pill-defer";
    default:
      return "cap-pill-build";
  }
}

function firstSentence(text?: unknown): string | undefined {
  const str = safeText(text).trim();
  if (!str) return undefined;
  const match = str.match(/^(.+?[.!?])(\s|$)/);
  return match ? match[1] : str;
}

function splitParagraphs(text: unknown): string[] {
  return safeText(text)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function resolveActorName(space: SpacePayload, rawActor: string): string {
  if (rawActor.startsWith("actor:")) {
    return resolveEntityMeta(space, undefined, rawActor).name;
  }
  return rawActor;
}

function splitMetricTarget(raw: string): { baseline?: string; target: string } {
  const text = safeText(raw).trim();
  const arrowMatch = text.match(/^(.+?)\s*(?:→|->)\s*(.+)$/);
  if (arrowMatch) {
    return {
      baseline: arrowMatch[1]!.trim(),
      target: arrowMatch[2]!.trim(),
    };
  }
  return { target: text };
}

function countTouchedSystems(cap?: LoadedCapabilityPayload): number {
  if (!cap) return 0;
  const ids = new Set<string>();
  for (const tc of cap.topology?.components ?? []) {
    if (tc.change_kind !== "unchanged") {
      ids.add(tc.target);
    }
  }
  if (ids.size === 0) {
    for (const d of cap.diff ?? []) {
      if (
        d.entity_id.startsWith("service:") ||
        d.entity_id.startsWith("app:") ||
        d.entity_id.startsWith("module:") ||
        d.entity_id.startsWith("store:")
      ) {
        ids.add(d.entity_id);
      }
    }
  }
  return ids.size;
}

function normalizeInitiativeTab(raw?: string): {
  readonly tab: InitiativeTabId;
  readonly filterOpen?: boolean;
} {
  if (!raw) return { tab: "brief" };
  const lower = raw.toLowerCase();
  if (lower === "capabilities" || lower === "portfolio") {
    return { tab: "capabilities" };
  }
  if (lower === "journeys") {
    return { tab: "journeys" };
  }
  if (lower === "questions") {
    return { tab: "decisions", filterOpen: true };
  }
  if (lower === "decisions" || lower === "governance" || lower === "log") {
    return { tab: "decisions" };
  }
  return { tab: "brief" };
}

interface InitiativeTabDef {
  readonly id: InitiativeTabId;
  readonly num: string;
  readonly label: string;
  readonly count?: number;
  readonly alertCount?: number;
}

export function InitiativeView({
  space,
  initiative,
  activeTab,
  onSelectTab,
  onSelectCapability,
  onOpenEntity,
  onRefresh,
}: InitiativeViewProps) {
  const { manifest } = initiative;
  const capabilities = space.capabilities ?? [];
  const [notesOpen, setNotesOpen] = useState(false);
  const [localTab, setLocalTab] = useState<string | undefined>(undefined);

  // Capabilities tab filters
  const [capSearch, setCapSearch] = useState("");
  const [capDispFilter, setCapDispFilter] = useState<CapabilityDisposition | "all">("all");

  // Journeys tab filter
  const [journeySearch, setJourneySearch] = useState("");

  const capabilityByRef = useMemo(() => {
    const map = new Map<string, LoadedCapabilityPayload>();
    for (const cap of capabilities) {
      map.set(cap.id, cap);
      map.set(cap.slug, cap);
      map.set(`capability:${cap.slug}`, cap);
    }
    return map;
  }, [capabilities]);

  const initiativeCapabilities = useMemo(() => {
    const list: LoadedCapabilityPayload[] = [];
    const seen = new Set<string>();
    for (const ref of manifest.capabilities) {
      const cap = capabilityByRef.get(ref.capability);
      if (cap && !seen.has(cap.id)) {
        seen.add(cap.id);
        list.push(cap);
      }
    }
    for (const cap of capabilities) {
      if (seen.has(cap.id)) continue;
      if (
        cap.parent_initiative?.id === initiative.id ||
        cap.manifest.initiative === initiative.id ||
        cap.manifest.initiative === initiative.slug
      ) {
        seen.add(cap.id);
        list.push(cap);
      }
    }
    return list;
  }, [manifest.capabilities, capabilityByRef, capabilities, initiative.id, initiative.slug]);

  const totalReviewCount = useMemo(
    () => initiativeCapabilities.reduce((sum, c) => sum + (c.reviews?.length ?? 0), 0),
    [initiativeCapabilities],
  );

  const summaryByRef = useMemo(() => {
    const map = new Map<string, (typeof initiative.capability_summaries)[number]>();
    for (const s of initiative.capability_summaries) {
      map.set(s.capability_id, s);
      if (s.slug) map.set(s.slug, s);
    }
    return map;
  }, [initiative.capability_summaries]);

  const capRefByRef = useMemo(() => {
    const map = new Map<string, (typeof manifest.capabilities)[number]>();
    for (const ref of manifest.capabilities) {
      map.set(ref.capability, ref);
      const loaded = capabilityByRef.get(ref.capability);
      if (loaded) {
        map.set(loaded.id, ref);
        map.set(loaded.slug, ref);
        map.set(`capability:${loaded.slug}`, ref);
      }
    }
    return map;
  }, [manifest.capabilities, capabilityByRef]);

  const outcomes = manifest.outcomes ?? [];
  const successMetrics = manifest.success_metrics ?? [];
  const journeys = manifest.journeys ?? [];
  const decisions = manifest.decisions ?? [];
  const questions = manifest.questions ?? [];
  const contextParagraphs = manifest.business_context
    ? splitParagraphs(manifest.business_context)
    : [];

  const decisionEntries = useMemo<readonly DecisionLogEntry[]>(
    () => [
      ...decisions.map((d) => decisionToLogEntry(d)),
      ...questions.map((q) => questionToLogEntry(q)),
    ],
    [decisions, questions],
  );

  const openDecisionsCount = useMemo(
    () => decisionEntries.filter((e) => e.status === "open").length,
    [decisionEntries],
  );

  // Scoped list of components/stores actually touched across this initiative's capabilities
  const affectedEntities = useMemo(() => {
    const seen = new Map<
      string,
      { readonly id: string; readonly name: string; readonly existsInSpace: boolean }
    >();
    for (const cap of initiativeCapabilities) {
      for (const tc of cap.topology?.components ?? []) {
        if (tc.change_kind === "unchanged") continue;
        if (seen.has(tc.target)) continue;
        const meta = resolveEntityMeta(space, cap, tc.target);
        seen.set(tc.target, {
          id: meta.id,
          name: meta.name || humanizeId(tc.target),
          existsInSpace: meta.existsInSpace,
        });
      }
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [initiativeCapabilities, space]);

  const dispositionCounts = useMemo(() => {
    const counts: Record<CapabilityDisposition, number> = {
      build: 0,
      manual: 0,
      buy: 0,
      defer: 0,
    };
    for (const capRef of manifest.capabilities) {
      const loaded = capabilityByRef.get(capRef.capability);
      const sum = summaryByRef.get(capRef.capability);
      const disp =
        loaded?.manifest.approach.disposition ??
        capRef.disposition ??
        sum?.disposition ??
        "build";
      counts[disp] = (counts[disp] ?? 0) + 1;
    }
    return counts;
  }, [manifest.capabilities, capabilityByRef, summaryByRef]);

  const dispositionBreakdown = useMemo(() => {
    const parts: string[] = [];
    if (dispositionCounts.build > 0) parts.push(`${dispositionCounts.build} Build`);
    if (dispositionCounts.manual > 0) parts.push(`${dispositionCounts.manual} Manual`);
    if (dispositionCounts.buy > 0) parts.push(`${dispositionCounts.buy} Buy`);
    if (dispositionCounts.defer > 0) parts.push(`${dispositionCounts.defer} Defer`);
    return parts.join(" · ");
  }, [dispositionCounts]);

  const visibleTabs = useMemo<readonly InitiativeTabDef[]>(() => {
    const tabs: InitiativeTabDef[] = [
      { id: "brief", num: "1", label: "Brief" },
      {
        id: "capabilities",
        num: "2",
        label: "Capabilities",
        count: manifest.capabilities.length,
      },
    ];

    if (journeys.length > 0) {
      tabs.push({
        id: "journeys",
        num: String(tabs.length + 1),
        label: "Journeys",
        count: journeys.length,
      });
    }

    if (decisionEntries.length > 0) {
      tabs.push({
        id: "decisions",
        num: String(tabs.length + 1),
        label: "Decisions",
        count: decisionEntries.length,
        ...(openDecisionsCount > 0 ? { alertCount: openDecisionsCount } : {}),
      });
    }

    return tabs;
  }, [
    manifest.capabilities.length,
    journeys.length,
    decisionEntries.length,
    openDecisionsCount,
  ]);

  const effectiveRawTab = activeTab ?? localTab;
  const parsedTab = normalizeInitiativeTab(effectiveRawTab);

  const resolvedTab: InitiativeTabId = useMemo(() => {
    if (visibleTabs.some((t) => t.id === parsedTab.tab)) {
      return parsedTab.tab;
    }
    return "brief";
  }, [parsedTab.tab, visibleTabs]);

  const navigateTab = (tab: InitiativeTabId) => {
    if (onSelectTab) {
      onSelectTab(tab);
    } else {
      setLocalTab(tab);
    }
  };

  // Filtered capabilities for Tab 2
  const normalizedCapSearch = capSearch.trim().toLowerCase();
  const filteredCapRefs = useMemo(() => {
    return manifest.capabilities.filter((capRef) => {
      const loaded = capabilityByRef.get(capRef.capability);
      const sum = summaryByRef.get(capRef.capability);
      const disp =
        loaded?.manifest.approach.disposition ??
        capRef.disposition ??
        sum?.disposition ??
        "build";
      if (capDispFilter !== "all" && disp !== capDispFilter) return false;
      if (normalizedCapSearch) {
        const title =
          loaded?.manifest.title ?? sum?.title ?? humanizeId(capRef.capability);
        const hay = [
          title,
          safeText(capRef.role),
          safeText(capRef.summary),
          safeText(sum?.summary),
          safeText(loaded?.manifest.approach.rationale),
          formatDispositionLabel(disp),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(normalizedCapSearch)) return false;
      }
      return true;
    });
  }, [manifest.capabilities, capabilityByRef, summaryByRef, capDispFilter, normalizedCapSearch]);

  // Filtered journeys for Tab 3
  const normalizedJourneySearch = journeySearch.trim().toLowerCase();
  const filteredJourneys = useMemo(() => {
    if (!normalizedJourneySearch) return journeys;
    return journeys.filter((j) => {
      const actor = resolveActorName(space, j.actor);
      const hay = [j.name, actor, safeText(j.goal), safeText(j.summary)]
        .join(" ")
        .toLowerCase();
      return hay.includes(normalizedJourneySearch);
    });
  }, [journeys, normalizedJourneySearch, space]);

  const scrollToOutcomes = () => {
    document
      .getElementById("init-outcomes")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
      {/* Sticky Initiative Studio Header + Tab Bar */}
      <header className="cap-studio-header">
        <div className="cap-studio-header-top">
          <div className="cap-studio-title-block">
            <div className="cap-hero-eyebrow">
              <Compass size={13} style={{ color: "var(--accent)" }} />
              <span>Initiative</span>
              <span
                className={`cap-pill sm ${posturePillClass(manifest.posture)}`}
                title={formatPostureTooltip(manifest.posture)}
              >
                {formatPostureLabel(manifest.posture)}
              </span>
            </div>
            <div className="cap-studio-title-row">
              <h1 className="cap-studio-title">{manifest.title}</h1>
            </div>
          </div>

          <div className="cap-studio-actions">
            {totalReviewCount > 0 && (
              <button
                type="button"
                className="cap-github-link"
                onClick={() => setNotesOpen(true)}
                title="View archived legacy review notes"
              >
                <MessageSquare size={13} />
                <span>Archived Notes ({totalReviewCount})</span>
              </button>
            )}
          </div>
        </div>

        <nav className="cap-studio-tabs" aria-label="Initiative sections">
          {visibleTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`cap-studio-tab ${resolvedTab === tab.id ? "active" : ""}`}
              aria-current={resolvedTab === tab.id ? "page" : undefined}
              onClick={() => navigateTab(tab.id)}
            >
              <span className="cap-tab-num">{tab.num}</span>
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span className="cap-tab-badge">{tab.count}</span>
              )}
              {tab.alertCount !== undefined && tab.alertCount > 0 && (
                <span
                  className="cap-tab-alert-dot"
                  title={`${tab.alertCount} open ${tab.alertCount === 1 ? "decision" : "decisions"}`}
                  aria-label={`${tab.alertCount} open decisions`}
                />
              )}
            </button>
          ))}
        </nav>
      </header>

      {/* Active Tab Body */}
      <div className="cap-studio-body">
        {/* TAB 1: Brief */}
        {resolvedTab === "brief" && (
          <div className="cap-doc-scroll">
            <div className="cap-doc">
              <div className="cap-hero">
                <p className="cap-hero-lead">{renderInlineText(manifest.summary)}</p>

                <div className="cap-exec-strip" aria-label="Initiative summary metrics">
                  <button
                    type="button"
                    className="cap-exec-stat cap-exec-stat-btn"
                    onClick={() => navigateTab("capabilities")}
                    title="Open Capabilities Portfolio tab"
                  >
                    <span className="cap-exec-stat-label">Capabilities</span>
                    <span className="cap-exec-stat-value">{manifest.capabilities.length}</span>
                    {dispositionBreakdown && (
                      <span className="cap-exec-stat-sub">{dispositionBreakdown}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="cap-exec-stat cap-exec-stat-btn"
                    onClick={scrollToOutcomes}
                    disabled={outcomes.length === 0 && successMetrics.length === 0}
                    title="Jump to Target Outcomes & Success Metrics"
                  >
                    <span className="cap-exec-stat-label">Target KPIs</span>
                    <span className="cap-exec-stat-value">{successMetrics.length}</span>
                    <span className="cap-exec-stat-sub">
                      {outcomes.length > 0
                        ? `${outcomes.length} expected ${outcomes.length === 1 ? "outcome" : "outcomes"}`
                        : "Success measures"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="cap-exec-stat cap-exec-stat-btn"
                    onClick={() => navigateTab("decisions")}
                    disabled={decisionEntries.length === 0}
                    title="Open Decisions tab"
                  >
                    <span className="cap-exec-stat-label">Decisions</span>
                    <span className="cap-exec-stat-value">{decisionEntries.length}</span>
                    <span className="cap-exec-stat-sub">
                      {openDecisionsCount > 0
                        ? `${openDecisionsCount} open`
                        : "Architecture & scope"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="cap-exec-stat cap-exec-stat-btn"
                    onClick={() => navigateTab("journeys")}
                    disabled={journeys.length === 0}
                    title="Open Cross-Capability Journeys tab"
                  >
                    <span className="cap-exec-stat-label">Cross-Capability Journeys</span>
                    <span className="cap-exec-stat-value">{journeys.length}</span>
                    <span className="cap-exec-stat-sub">End-to-end flows</span>
                  </button>
                </div>

                {contextParagraphs.length > 0 && (
                  <div className="cap-callout">
                    <span className="cap-callout-label">Business Context &amp; Why Now</span>
                    {contextParagraphs.map((para, i) => (
                      <p key={i} className="cap-prose">
                        {renderInlineText(para)}
                      </p>
                    ))}
                  </div>
                )}
              </div>

              {(outcomes.length > 0 || successMetrics.length > 0) && (
                <section id="init-outcomes" className="cap-section">
                  <div className="cap-section-header">
                    <h2 className="cap-section-title">
                      <Target size={16} className="cap-section-title-icon" />
                      Target Outcomes &amp; Success Metrics
                    </h2>
                  </div>

                  {successMetrics.length > 0 && (
                    <div className="cap-metrics-grid">
                      {successMetrics.map((m, idx) => {
                        const parsed = splitMetricTarget(m.target);
                        return (
                          <div key={idx} className="cap-metric-card">
                            <span className="cap-metric-card-label">
                              {renderInlineText(m.metric)}
                            </span>
                            <div className="cap-metric-card-value">
                              {parsed.baseline && (
                                <>
                                  <span className="cap-metric-baseline">
                                    {renderInlineText(parsed.baseline)}
                                  </span>
                                  <span className="cap-metric-arrow" aria-hidden="true">
                                    →
                                  </span>
                                </>
                              )}
                              <span className="cap-metric-target-val">
                                {renderInlineText(parsed.target)}
                              </span>
                            </div>
                            {m.how_measured && (
                              <span className="cap-metric-measured">
                                {renderInlineText(m.how_measured)}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {outcomes.length > 0 && (
                    <div className="cap-card">
                      <h3 className="cap-card-subheading">How We Know We&apos;re Done</h3>
                      <ul className="cap-checklist">
                        {outcomes.map((outcome, idx) => (
                          <li key={idx} className="cap-checklist-item">
                            <CheckCircle2
                              size={15}
                              className="cap-checklist-icon emerald"
                            />
                            <span>{renderInlineText(outcome)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}

              {(affectedEntities.length > 0 ||
                Boolean((manifest as unknown as { system_context?: string }).system_context)) && (
                <section className="cap-section">
                  <div className="cap-section-header">
                    <h2 className="cap-section-title">
                      <Cpu size={16} className="cap-section-title-icon" />
                      Affected Systems
                    </h2>
                    {affectedEntities.length > 0 && (
                      <span className="cap-section-count">
                        {affectedEntities.length}{" "}
                        {affectedEntities.length === 1 ? "component" : "components"}
                      </span>
                    )}
                  </div>

                  <SystemContextPrimer
                    space={space}
                    authoredContext={
                      (manifest as unknown as { system_context?: string }).system_context
                    }
                  />

                  {affectedEntities.length > 0 && (
                    <div className="cap-chip-row">
                      {affectedEntities.map((ent) =>
                        ent.existsInSpace ? (
                          <button
                            key={ent.id}
                            type="button"
                            className="cap-entity-chip"
                            onClick={() => onOpenEntity(ent.id)}
                          >
                            {ent.name}
                          </button>
                        ) : (
                          <span key={ent.id} className="cap-entity-chip static">
                            {ent.name}
                          </span>
                        ),
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: Capabilities Portfolio */}
        {resolvedTab === "capabilities" && (
          <div className="cap-doc-scroll">
            <div className="cap-doc wide">
              <section className="cap-section first">
                <div className="cap-section-header">
                  <h2 className="cap-section-title">
                    <Layers size={16} className="cap-section-title-icon" />
                    Capabilities Portfolio
                  </h2>
                  <span className="cap-section-count">
                    {filteredCapRefs.length === manifest.capabilities.length
                      ? `${manifest.capabilities.length} ${manifest.capabilities.length === 1 ? "capability" : "capabilities"}`
                      : `${filteredCapRefs.length} of ${manifest.capabilities.length}`}
                  </span>
                </div>

                {manifest.capabilities.length > 2 && (
                  <div className="cap-filter-bar">
                    <div className="cap-filter-pills" role="group" aria-label="Filter by disposition">
                      <button
                        type="button"
                        className={`cap-filter-pill ${capDispFilter === "all" ? "active" : ""}`}
                        onClick={() => setCapDispFilter("all")}
                      >
                        All <span className="cap-filter-count">{manifest.capabilities.length}</span>
                      </button>
                      {(["build", "manual", "buy", "defer"] as const).map((disp) =>
                        dispositionCounts[disp] > 0 ? (
                          <button
                            key={disp}
                            type="button"
                            className={`cap-filter-pill ${capDispFilter === disp ? "active" : ""}`}
                            onClick={() =>
                              setCapDispFilter((cur) => (cur === disp ? "all" : disp))
                            }
                          >
                            {formatDispositionLabel(disp)}{" "}
                            <span className="cap-filter-count">{dispositionCounts[disp]}</span>
                          </button>
                        ) : null,
                      )}
                    </div>

                    <div className="cap-rail-search cap-filter-search">
                      <Search size={13} className="cap-rail-search-icon" />
                      <input
                        type="text"
                        className="cap-rail-search-input"
                        placeholder="Filter capabilities…"
                        aria-label="Filter capabilities"
                        value={capSearch}
                        onChange={(e) => setCapSearch(e.target.value)}
                      />
                      {capSearch && (
                        <button
                          type="button"
                          className="cap-rail-search-clear"
                          onClick={() => setCapSearch("")}
                          aria-label="Clear filter"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {filteredCapRefs.length === 0 ? (
                  <div className="cap-dl-list-empty" style={{ padding: "40px 16px" }}>
                    <p>No capabilities match the current filter.</p>
                    <button
                      type="button"
                      className="cap-link-inline"
                      onClick={() => {
                        setCapSearch("");
                        setCapDispFilter("all");
                      }}
                    >
                      Reset filters
                    </button>
                  </div>
                ) : (
                  <div className="cap-portfolio-grid">
                    {filteredCapRefs.map((capRef) => {
                      const loaded = capabilityByRef.get(capRef.capability);
                      const sum = summaryByRef.get(capRef.capability);
                      const title =
                        loaded?.manifest.title ??
                        sum?.title ??
                        humanizeId(capRef.capability);
                      const disposition =
                        loaded?.manifest.approach.disposition ??
                        capRef.disposition ??
                        sum?.disposition ??
                        "build";
                      const posture = loaded?.manifest.posture ?? sum?.posture;
                      const summaryText =
                        capRef.summary ??
                        sum?.summary ??
                        firstSentence(loaded?.manifest.brief.problem);
                      const revisitWhen = loaded?.manifest.approach.revisit_when ?? [];
                      const targetSlug = loaded?.slug ?? sum?.slug;

                      const touchedCount = countTouchedSystems(loaded);
                      const walkthroughCount =
                        loaded?.walkthroughs?.walkthroughs?.length ??
                        loaded?.manifest.walkthroughs?.length ??
                        0;
                      const changeCount = loaded?.delivery?.changes?.length ?? 0;
                      const capDecisionCount = loaded?.manifest.decisions?.length ?? 0;
                      const capOpenQuestions = (loaded?.manifest.questions ?? []).filter(
                        (q) => q.status !== "answered",
                      ).length;
                      const inReviewRevs =
                        summary?.in_review_revisions ??
                        (loaded?.revisions ?? [])
                          .filter((r) => r.status === "in_review")
                          .map((r) => ({ id: r.id, summary: r.summary, author: r.author, is_stale: r.is_stale }));
                      const inReviewCount = summary?.in_review_count ?? inReviewRevs.length;
                      const firstInReview = inReviewRevs[0];

                      return (
                        <div
                          key={capRef.capability}
                          role={targetSlug ? "button" : undefined}
                          tabIndex={targetSlug ? 0 : -1}
                          className={`cap-portfolio-card ${disposition}`}
                          onClick={() => {
                            if (targetSlug) {
                              onSelectCapability(targetSlug, {
                                initiative: initiative.slug,
                              });
                            }
                          }}
                          onKeyDown={(e) => {
                            if (targetSlug && (e.key === "Enter" || e.key === " ")) {
                              e.preventDefault();
                              onSelectCapability(targetSlug, {
                                initiative: initiative.slug,
                              });
                            }
                          }}
                          aria-disabled={!targetSlug || undefined}
                        >
                          <div className="cap-pcard-top">
                            <div className="cap-pcard-badges">
                              <span
                                className={`cap-pill sm ${dispositionPillClass(disposition)}`}
                              >
                                <span className="cap-pill-dot" aria-hidden="true" />
                                {formatDispositionPortfolioLabel(disposition)}
                              </span>
                              {posture && (
                                <span
                                  className={`cap-pill sm ${posturePillClass(posture)}`}
                                  title={formatPostureTooltip(posture)}
                                >
                                  {formatPostureLabel(posture)}
                                </span>
                              )}
                              {inReviewCount > 0 && firstInReview && targetSlug && (
                                <button
                                  type="button"
                                  className="init-cap-review-pill"
                                  title={`Open proposed revision: ${firstInReview.summary}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSelectCapability(targetSlug, {
                                      initiative: initiative.slug,
                                      rev: firstInReview.id,
                                      diff: "base",
                                    });
                                  }}
                                >
                                  <span className="cap-rev-dot in_review" aria-hidden="true" />
                                  {inReviewCount === 1 ? "In Review" : `${inReviewCount} In Review`}
                                </button>
                              )}
                            </div>

                            {capOpenQuestions > 0 && (
                              <span className="cap-pill sm cap-pill-amber">
                                <span className="cap-pill-dot" aria-hidden="true" />
                                {capOpenQuestions} open {capOpenQuestions === 1 ? "question" : "questions"}
                              </span>
                            )}
                          </div>

                          <div className="cap-pcard-heading">
                            <h3 className="cap-pcard-title">{title}</h3>
                            {capRef.role && (
                              <p className="cap-pcard-role">
                                {renderInlineText(capRef.role)}
                              </p>
                            )}
                          </div>

                          {summaryText && summaryText !== capRef.role && (
                            <p className="cap-pcard-summary">
                              {renderInlineText(summaryText)}
                            </p>
                          )}

                          {disposition !== "build" && revisitWhen.length > 0 && (
                            <div className="cap-revisit-box">
                              <span className="cap-revisit-label">
                                Revisit when
                              </span>
                              <ul className="cap-revisit-list">
                                {revisitWhen.map((trigger, i) => (
                                  <li key={i}>{renderInlineText(trigger)}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          <div className="cap-pcard-foot">
                            <div className="cap-pcard-stats">
                              {touchedCount > 0 && (
                                <span className="cap-pcard-stat">
                                  <Cpu size={12} aria-hidden="true" />
                                  {touchedCount} {touchedCount === 1 ? "service" : "services"}
                                </span>
                              )}
                              {walkthroughCount > 0 && (
                                <span className="cap-pcard-stat">
                                  <GitBranch size={12} aria-hidden="true" />
                                  {walkthroughCount} {walkthroughCount === 1 ? "walkthrough" : "walkthroughs"}
                                </span>
                              )}
                              {changeCount > 0 && (
                                <span className="cap-pcard-stat">
                                  <Rocket size={12} aria-hidden="true" />
                                  {changeCount} {changeCount === 1 ? "change" : "changes"}
                                </span>
                              )}
                              {capDecisionCount > 0 && (
                                <span className="cap-pcard-stat">
                                  <Scale size={12} aria-hidden="true" />
                                  {capDecisionCount} {capDecisionCount === 1 ? "decision" : "decisions"}
                                </span>
                              )}
                            </div>

                            {targetSlug && (
                              <span className="cap-portfolio-open">
                                Open <ArrowRight size={13} />
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        {/* TAB 3: Cross-Capability Journeys */}
        {resolvedTab === "journeys" && (
          <div className="cap-doc-scroll">
            <div className="cap-doc wide">
              <section className="cap-section first">
                <div className="cap-section-header">
                  <h2 className="cap-section-title">
                    <Milestone size={16} className="cap-section-title-icon" />
                    Cross-Capability Journeys
                  </h2>
                  <span className="cap-section-count">
                    {filteredJourneys.length === journeys.length
                      ? `${journeys.length} ${journeys.length === 1 ? "journey" : "journeys"}`
                      : `${filteredJourneys.length} of ${journeys.length}`}
                  </span>
                </div>

                {journeys.length > 3 && (
                  <div className="cap-filter-bar">
                    <div className="cap-rail-search cap-filter-search">
                      <Search size={13} className="cap-rail-search-icon" />
                      <input
                        type="text"
                        className="cap-rail-search-input"
                        placeholder="Search journeys or actors…"
                        aria-label="Search journeys"
                        value={journeySearch}
                        onChange={(e) => setJourneySearch(e.target.value)}
                      />
                      {journeySearch && (
                        <button
                          type="button"
                          className="cap-rail-search-clear"
                          onClick={() => setJourneySearch("")}
                          aria-label="Clear journey search"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {filteredJourneys.length === 0 ? (
                  <div className="cap-dl-list-empty" style={{ padding: "40px 16px" }}>
                    <p>No journeys match &ldquo;{journeySearch.trim()}&rdquo;.</p>
                    <button
                      type="button"
                      className="cap-link-inline"
                      onClick={() => setJourneySearch("")}
                    >
                      Clear search
                    </button>
                  </div>
                ) : (
                  <div className="cap-journey-list">
                    {filteredJourneys.map((journey) => {
                      const actorName = resolveActorName(space, journey.actor);
                      const stages = journey.touches.map((touchRef, idx) => {
                        const cap = capabilityByRef.get(touchRef);
                        const capRefItem = capRefByRef.get(touchRef);
                        const capSummary = summaryByRef.get(touchRef);
                        const meta = cap
                          ? null
                          : resolveEntityMeta(space, undefined, touchRef);
                        const label =
                          cap?.manifest.title ??
                          capSummary?.title ??
                          meta?.name ??
                          humanizeId(touchRef);
                        const disp =
                          cap?.manifest.approach.disposition ??
                          capRefItem?.disposition ??
                          capSummary?.disposition;
                        const role =
                          capRefItem?.role ??
                          capSummary?.summary ??
                          firstSentence(cap?.manifest.brief.problem);
                        const walkthroughCount =
                          cap?.walkthroughs?.walkthroughs?.length ??
                          cap?.manifest.walkthroughs?.length ??
                          0;
                        const touchedCount = countTouchedSystems(cap);
                        return {
                          key: `${touchRef}-${idx}`,
                          stepNum: String(idx + 1).padStart(2, "0"),
                          cap,
                          meta,
                          label,
                          disp,
                          role,
                          walkthroughCount,
                          touchedCount,
                        };
                      });

                      const hasManualStage = stages.some((s) => s.disp === "manual");
                      const hasBuyStage = stages.some((s) => s.disp === "buy");

                      return (
                        <article key={journey.id} className="cap-journey-card">
                          <div className="cap-jcard-header">
                            <div className="cap-jcard-eyebrow">
                              <span className="cap-pill sm cap-pill-accent">
                                <User size={11} />
                                {actorName}
                              </span>
                              <span className="cap-jcard-meta-dot" aria-hidden="true">·</span>
                              <span className="cap-jcard-meta-text">
                                {stages.length} {stages.length === 1 ? "stage" : "stages"}
                              </span>
                              {hasManualStage && (
                                <>
                                  <span className="cap-jcard-meta-dot" aria-hidden="true">·</span>
                                  <span className="cap-pill sm cap-pill-manual">
                                    Includes manual handoff
                                  </span>
                                </>
                              )}
                              {hasBuyStage && (
                                <>
                                  <span className="cap-jcard-meta-dot" aria-hidden="true">·</span>
                                  <span className="cap-pill sm cap-pill-buy">
                                    Includes third-party tool
                                  </span>
                                </>
                              )}
                            </div>

                            <h3 className="cap-jcard-title">{journey.name}</h3>

                            {journey.goal && (
                              <div className="cap-jcard-goal">
                                <span className="cap-jcard-goal-label">Goal</span>
                                <p className="cap-jcard-goal-text">
                                  {renderInlineText(journey.goal)}
                                </p>
                              </div>
                            )}

                            {journey.summary && journey.summary !== journey.goal && (
                              <p className="cap-jcard-summary">
                                {renderInlineText(journey.summary)}
                              </p>
                            )}
                          </div>

                          {stages.length > 0 && (
                            <div className="cap-jcard-track-wrap">
                              <div className="cap-jcard-track-label">
                                Capability sequence
                              </div>
                              <div
                                className="cap-jcard-track"
                                role="list"
                                aria-label="Journey stages"
                              >
                                {stages.map((stage, idx) => {
                                  const isInteractive = Boolean(
                                    stage.cap || stage.meta?.existsInSpace,
                                  );
                                  const handleClick = () => {
                                    if (stage.cap) {
                                      onSelectCapability(stage.cap.slug, {
                                        initiative: initiative.slug,
                                        ...(stage.walkthroughCount > 0
                                          ? { tab: "walkthroughs" }
                                          : {}),
                                      });
                                    } else if (stage.meta?.existsInSpace) {
                                      onOpenEntity(stage.meta.id);
                                    }
                                  };

                                  const cardBody = (
                                    <>
                                      <div className="cap-jstage-top">
                                        <span className="cap-jstage-num">
                                          Stage {stage.stepNum}
                                        </span>
                                        {stage.disp && (
                                          <span
                                            className={`cap-pill sm ${dispositionPillClass(stage.disp)}`}
                                          >
                                            <span className="cap-pill-dot" aria-hidden="true" />
                                            {formatDispositionLabel(stage.disp)}
                                          </span>
                                        )}
                                      </div>

                                      <div className="cap-jstage-title">{stage.label}</div>

                                      {stage.role && (
                                        <p className="cap-jstage-role">
                                          {renderInlineText(stage.role)}
                                        </p>
                                      )}

                                      <div className="cap-jstage-foot">
                                        <span className="cap-jstage-stat">
                                          {stage.disp === "manual" ? (
                                            "Manual workflow"
                                          ) : stage.touchedCount > 0 ? (
                                            <>
                                              <Cpu size={11} aria-hidden="true" />
                                              {stage.touchedCount}{" "}
                                              {stage.touchedCount === 1 ? "service" : "services"}
                                            </>
                                          ) : (
                                            ""
                                          )}
                                        </span>
                                        {isInteractive && (
                                          <span className="cap-jstage-action">
                                            {stage.walkthroughCount > 0
                                              ? "Walkthrough"
                                              : "Open"}{" "}
                                            <ArrowRight size={12} />
                                          </span>
                                        )}
                                      </div>
                                    </>
                                  );

                                  return (
                                    <div
                                      key={stage.key}
                                      className="cap-jstage-slot"
                                      role="listitem"
                                    >
                                      {idx > 0 && (
                                        <div
                                          className="cap-jstage-connector"
                                          aria-hidden="true"
                                        >
                                          <span className="cap-jstage-connector-line" />
                                          <span className="cap-jstage-connector-arrow">
                                            <ArrowRight size={13} />
                                          </span>
                                        </div>
                                      )}

                                      {isInteractive ? (
                                        <button
                                          type="button"
                                          className={`cap-jstage-card ${stage.disp ?? "build"}`}
                                          onClick={handleClick}
                                          title={
                                            stage.walkthroughCount > 0
                                              ? `Open walkthrough for ${stage.label}`
                                              : `Open ${stage.label}`
                                          }
                                        >
                                          {cardBody}
                                        </button>
                                      ) : (
                                        <div
                                          className={`cap-jstage-card static ${stage.disp ?? "build"}`}
                                        >
                                          {cardBody}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        {/* TAB 4: Decisions (including open/undecided items) */}
        {resolvedTab === "decisions" && (
          <DecisionLogPanel
            entries={decisionEntries}
            space={space}
            initiativeSlug={initiative.slug}
            capabilityByRef={capabilityByRef}
            initialStatusFilter={parsedTab.filterOpen ? "open" : "all"}
            onSelectCapability={onSelectCapability}
            onOpenEntity={onOpenEntity}
            mode="fill"
          />
        )}
      </div>

      <ReviewNotesDrawer
        open={notesOpen}
        onClose={() => setNotesOpen(false)}
        space={space}
        initiative={initiative}
        initiativeCapabilities={initiativeCapabilities}
        onRefresh={() => onRefresh?.()}
      />
    </div>
  );
}
