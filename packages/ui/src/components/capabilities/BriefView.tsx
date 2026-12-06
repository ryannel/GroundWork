import {
  AlertCircle,
  ArrowRight,
  Ban,
  BookOpen,
  CheckCircle2,
  Cpu,
  FlaskConical,
  GitBranch,
  History,
  Layout,
  Lightbulb,
  Rocket,
  Scale,
  ShieldCheck,
  Target,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type {
  CapabilityDisposition,
  CapabilityInvariant,
  LoadedCapabilityPayload,
  SpacePayload,
} from "../../types";
import {
  type DecisionLogEntry,
  DecisionLogPanel,
  decisionToLogEntry,
  questionToLogEntry,
} from "./DecisionLogPanel";
import { renderInlineText, safeText } from "./humanize";
import {
  dispositionPillClass,
  formatDispositionLabel,
  SystemContextPrimer,
} from "./InitiativeView";

export interface BriefViewProps {
  readonly space: SpacePayload;
  readonly capability: LoadedCapabilityPayload;
  readonly onSelectInitiative: (initiativeSlug: string) => void;
  readonly onNavigateTab: (
    tab: string,
    opts?: { wt?: string; step?: number },
  ) => void;
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
}

function splitParagraphs(text: unknown): string[] {
  return safeText(text)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function invariantText(inv: CapabilityInvariant): string {
  return typeof inv === "string" ? inv : safeText(inv.rule);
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

function approachHeading(disposition: CapabilityDisposition): string {
  switch (disposition) {
    case "manual":
      return "Manual Playbook";
    case "buy":
      return "Buy & Configure";
    case "defer":
      return "Defer Trigger";
    default:
      return "Why Build";
  }
}

interface ExploreCardDef {
  readonly tab: string;
  readonly num: string;
  readonly title: string;
  readonly desc: string;
  readonly icon: React.ReactNode;
  readonly opts?: { wt?: string; step?: number };
}

export function BriefView({
  space,
  capability,
  onSelectInitiative,
  onNavigateTab,
  onOpenEntity,
}: BriefViewProps) {
  const { manifest } = capability;
  const { brief, approach } = manifest;

  const [showRevisionHistory, setShowRevisionHistory] = useState(false);
  const [focusedId, setFocusedId] = useState<string | null>(null);

  // Smooth-scroll & highlight support via sessionStorage "gw-cap-focus"
  useEffect(() => {
    let targetId: string | null = null;
    try {
      targetId = window.sessionStorage.getItem("gw-cap-focus");
    } catch {
      return;
    }
    if (!targetId) return;

    const el = document.getElementById(`gw-focus-${targetId}`);
    if (!el) return;

    try {
      window.sessionStorage.removeItem("gw-cap-focus");
    } catch {
      // ignore storage errors
    }

    setFocusedId(targetId);
    const scrollTimer = window.setTimeout(() => {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    const clearTimer = window.setTimeout(() => {
      setFocusedId((curr) => (curr === targetId ? null : curr));
    }, 2400);

    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [capability.id]);

  const amendments = manifest.amendments ?? [];
  const latestAmendment = useMemo(() => {
    if (amendments.length === 0) return undefined;
    return [...amendments].sort((a, b) => b.rev - a.rev)[0];
  }, [amendments]);

  const walkthroughs =
    capability.walkthroughs?.walkthroughs ?? manifest.walkthroughs ?? [];

  const outcomes = brief.outcomes ?? [];
  const successMetrics = brief.success_metrics ?? [];
  const inScope =
    brief.in_scope && brief.in_scope.length > 0 ? brief.in_scope : outcomes;
  const outOfScope = brief.non_goals ?? [];
  const mustNotBreak = useMemo(() => {
    const items: string[] = [];
    for (const rule of brief.must_not_change ?? []) {
      items.push(rule);
    }
    for (const inv of brief.invariants ?? []) {
      const text = invariantText(inv);
      if (text && !items.includes(text)) {
        items.push(text);
      }
    }
    return items;
  }, [brief.must_not_change, brief.invariants]);

  const inheritedDecisions = capability.inherited_decisions ?? [];
  const localDecisions = manifest.decisions ?? [];
  const questions = manifest.questions ?? [];
  const decisionEntries = useMemo<readonly DecisionLogEntry[]>(() => {
    const local: DecisionLogEntry[] = [
      ...localDecisions.map((d) =>
        decisionToLogEntry(d, { keyPrefix: "local-", source: "local" }),
      ),
      ...questions.map((q) =>
        questionToLogEntry(q, { keyPrefix: "local-q-", source: "local" }),
      ),
    ];
    const inherited: DecisionLogEntry[] = inheritedDecisions.map((d) =>
      decisionToLogEntry(d, {
        keyPrefix: "inh-",
        source: "inherited",
        ...(capability.parent_initiative
          ? { inheritedFrom: capability.parent_initiative }
          : {}),
      }),
    );
    return [...local, ...inherited];
  }, [localDecisions, questions, inheritedDecisions, capability.parent_initiative]);
  const localDecisionCount = localDecisions.length + questions.length;
  const openDecisionCount = useMemo(
    () => decisionEntries.filter((e) => e.status === "open").length,
    [decisionEntries],
  );
  const assumptions = manifest.assumptions ?? [];
  const risks = manifest.risks ?? [];

  const changeTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ch of capability.delivery?.changes ?? []) {
      map.set(ch.id, ch.title);
    }
    return map;
  }, [capability.delivery?.changes]);

  const exploreCards = useMemo<readonly ExploreCardDef[]>(() => {
    const cards: ExploreCardDef[] = [];

    if (walkthroughs.length > 0) {
      const firstTitle = safeText(walkthroughs[0]!.title).replace(/\s*->\s*/g, " → ");
      const surfacePhrase =
        approach.disposition === "manual"
          ? "across people and teams"
          : "across screens and services";
      cards.push({
        tab: "walkthroughs",
        num: "2",
        title: "Walkthroughs",
        desc:
          walkthroughs.length === 1
            ? `Step through "${firstTitle}" ${surfacePhrase}.`
            : `${walkthroughs.length} step-by-step journeys ${surfacePhrase}.`,
        icon: <GitBranch size={15} />,
        opts: { wt: walkthroughs[0]?.id, step: 0 },
      });
    }

    if (approach.disposition === "build") {
      const design = capability.design;
      const hasDesign =
        Boolean(design) &&
        design?.applicable !== false &&
        design?.consumer_kind !== "none" &&
        ((design?.screens?.length ?? 0) > 0 ||
          (design?.interfaces?.length ?? 0) > 0 ||
          Boolean(design?.developer_experience));

      if (hasDesign) {
        const screenCount = design?.screens?.length ?? 0;
        const ifaceCount = design?.interfaces?.length ?? 0;
        const parts: string[] = [];
        if (screenCount > 0) parts.push(`${screenCount} ${screenCount === 1 ? "screen" : "screens"}`);
        if (ifaceCount > 0) parts.push(`${ifaceCount} ${ifaceCount === 1 ? "interface" : "interfaces"}`);
        cards.push({
          tab: "design",
          num: "3",
          title: "Consumer Experience",
          desc:
            parts.length > 0
              ? `Inspect ${parts.join(" and ")} and user-facing states.`
              : "Review consumer-facing experience and contracts.",
          icon: <Layout size={15} />,
        });
      }

      if (capability.topology || capability.data) {
        const compCount = capability.topology?.components?.length ?? 0;
        const storeCount = capability.data?.at_rest?.length ?? 0;
        const sysParts: string[] = [];
        if (compCount > 0) sysParts.push(`${compCount} ${compCount === 1 ? "service" : "services"}`);
        if (storeCount > 0) sysParts.push(`${storeCount} ${storeCount === 1 ? "database" : "databases"}`);
        cards.push({
          tab: "system",
          num: "4",
          title: "Systems & Data",
          desc:
            sysParts.length > 0
              ? `${sysParts.join(" and ")} touched.`
              : "Explore services, contracts, and data changes.",
          icon: <Cpu size={15} />,
        });
      }

      if (capability.delivery) {
        const changeCount = capability.delivery.changes?.length ?? 0;
        cards.push({
          tab: "delivery",
          num: "5",
          title: "Delivery & Rollout",
          desc:
            changeCount > 0
              ? `${changeCount} planned ${changeCount === 1 ? "change" : "changes"}, rollout phases, and readiness.`
              : "Review rollout sequence, flags, and delivery milestones.",
          icon: <Rocket size={15} />,
        });
      }

      if (capability.proof) {
        const testCount =
          (capability.proof.service_tests?.length ?? 0) +
          (capability.proof.contract_tests?.length ?? 0) +
          (capability.proof.end_to_end_tests?.length ?? 0);
        cards.push({
          tab: "proof",
          num: "6",
          title: "Proof",
          desc:
            testCount > 0
              ? `${testCount} Given / When / Then test ${testCount === 1 ? "scenario" : "scenarios"}.`
              : "Review verification strategy, test scenarios, and invariants.",
          icon: <FlaskConical size={15} />,
        });
      }
    }

    return cards;
  }, [capability, walkthroughs, approach.disposition]);

  const hasScopeContent =
    inScope.length > 0 || outOfScope.length > 0 || mustNotBreak.length > 0;
  const hasDecisions = decisionEntries.length > 0;
  const hasAssumptionsOrRisks = assumptions.length > 0 || risks.length > 0;

  return (
    <div className="cap-doc-scroll">
      <div className="cap-doc">
        {/* Revision Callout */}
        {latestAmendment && (
          <div className="cap-revision-banner" role="note">
            <div className="cap-revision-top">
              <div className="cap-revision-headline">
                <History size={14} style={{ color: "var(--accent)", flexShrink: 0 }} />
                <span>
                  <strong>Updated in Revision {latestAmendment.rev}</strong> —{" "}
                  {renderInlineText(latestAmendment.summary)}
                </span>
              </div>
              {amendments.length > 1 && (
                <button
                  type="button"
                  className="cap-link-inline"
                  onClick={() => setShowRevisionHistory((v) => !v)}
                >
                  {showRevisionHistory
                    ? "Hide history"
                    : `View all ${amendments.length} revisions`}
                </button>
              )}
            </div>
            {showRevisionHistory && amendments.length > 1 && (
              <ul className="cap-revision-history">
                {[...amendments]
                  .sort((a, b) => b.rev - a.rev)
                  .map((am) => (
                    <li key={am.rev}>
                      <strong style={{ color: "var(--text)" }}>
                        Revision {am.rev}
                      </strong>
                      {am.at ? ` (${am.at})` : ""}: {renderInlineText(am.summary)}
                    </li>
                  ))}
              </ul>
            )}
          </div>
        )}

        {/* Section 1 — Problem & Business Context + Chosen Approach */}
        <section className="cap-section first">
          <div className="cap-section-header">
            <h2 className="cap-section-title">
              <BookOpen size={16} className="cap-section-title-icon" />
              Problem &amp; Business Context
            </h2>
          </div>

          <div className="cap-prose-editorial">
            {splitParagraphs(brief.problem).map((para, idx) => (
              <p key={`prob-${idx}`} className="cap-prose">
                {renderInlineText(para)}
              </p>
            ))}

            {brief.context &&
              splitParagraphs(brief.context).map((para, idx) => (
                <p key={`ctx-${idx}`} className="cap-prose-muted">
                  {renderInlineText(para)}
                </p>
              ))}

            {brief.value_and_volume && (
              <div className="cap-scale-strip">
                <span className="cap-decision-field-label">Value &amp; Scale</span>
                <p className="cap-prose" style={{ fontSize: 13.75 }}>
                  {renderInlineText(brief.value_and_volume)}
                </p>
              </div>
            )}
          </div>

          {/* Chosen Approach Callout */}
          <div className={`cap-callout ${approach.disposition}`}>
            <div className="cap-callout-label">
              <span>{approachHeading(approach.disposition)}</span>
              <span
                className={`cap-pill sm ${dispositionPillClass(approach.disposition)}`}
              >
                <span className="cap-pill-dot" aria-hidden="true" />
                {formatDispositionLabel(approach.disposition)}
              </span>
            </div>
            <p className="cap-prose">{renderInlineText(approach.rationale)}</p>

            {approach.volume_context &&
              approach.volume_context !== brief.value_and_volume && (
                <p className="cap-prose-muted" style={{ fontSize: 13.5 }}>
                  <strong style={{ color: "var(--text)" }}>Volume context: </strong>
                  {renderInlineText(approach.volume_context)}
                </p>
              )}

            {approach.revisit_when && approach.revisit_when.length > 0 && (
              <div className="cap-revisit-box">
                <span className="cap-revisit-label">
                  When we would revisit this approach
                </span>
                <ul className="cap-revisit-list">
                  {approach.revisit_when.map((trigger, i) => (
                    <li key={i}>{renderInlineText(trigger)}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Authored System Context (only shown when explicitly written) */}
          <SystemContextPrimer
            space={space}
            authoredContext={
              (brief as unknown as { system_context?: string }).system_context ??
              (manifest as unknown as { system_context?: string }).system_context
            }
          />
        </section>

        {/* Section 2 — Success Outcomes */}
        {(outcomes.length > 0 || successMetrics.length > 0) && (
          <section className="cap-section">
            <div className="cap-section-header">
              <h2 className="cap-section-title">
                <Target size={16} className="cap-section-title-icon" />
                Success Outcomes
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
                    </div>
                  );
                })}
              </div>
            )}

            {outcomes.length > 0 && (
              <div className="cap-card">
                <h3 className="cap-card-subheading">Expected Outcomes</h3>
                <ul className="cap-checklist">
                  {outcomes.map((item, idx) => (
                    <li key={idx} className="cap-checklist-item">
                      <CheckCircle2
                        size={15}
                        className="cap-checklist-icon emerald"
                      />
                      <span>{renderInlineText(item)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        {/* Section 3 — Scope Boundaries */}
        {hasScopeContent && (
          <section className="cap-section">
            <div className="cap-section-header">
              <h2 className="cap-section-title">
                <ShieldCheck size={16} className="cap-section-title-icon" />
                Scope Boundaries
              </h2>
            </div>

            <div className="cap-scope-grid">
              <div className="cap-scope-col">
                <h3 className="cap-card-subheading">
                  <CheckCircle2 size={13} style={{ color: "var(--emerald)" }} />
                  In Scope
                </h3>
                {inScope.length > 0 ? (
                  <ul className="cap-checklist">
                    {inScope.map((item, idx) => (
                      <li key={idx} className="cap-checklist-item">
                        <CheckCircle2
                          size={14}
                          className="cap-checklist-icon emerald"
                        />
                        <span>{renderInlineText(item)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="cap-prose-muted" style={{ fontSize: 13 }}>
                    Defined in Expected Outcomes above.
                  </p>
                )}
              </div>

              <div className="cap-scope-col">
                <h3 className="cap-card-subheading">
                  <Ban size={13} style={{ color: "var(--text-faint)" }} />
                  Explicit Non-Goals
                </h3>
                {outOfScope.length > 0 ? (
                  <ul className="cap-checklist">
                    {outOfScope.map((item, idx) => (
                      <li key={idx} className="cap-checklist-item">
                        <Ban size={14} className="cap-checklist-icon muted" />
                        <span>{renderInlineText(item)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="cap-prose-muted" style={{ fontSize: 13 }}>
                    No explicit exclusions recorded.
                  </p>
                )}
              </div>

              <div className="cap-scope-col">
                <h3 className="cap-card-subheading">
                  <ShieldCheck size={13} style={{ color: "var(--amber)" }} />
                  Must-Not-Break Invariants
                </h3>
                {mustNotBreak.length > 0 ? (
                  <ul className="cap-checklist">
                    {mustNotBreak.map((rule, idx) => (
                      <li key={idx} className="cap-checklist-item">
                        <ShieldCheck
                          size={14}
                          className="cap-checklist-icon amber"
                        />
                        <span>{renderInlineText(rule)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="cap-prose-muted" style={{ fontSize: 13 }}>
                    No explicit invariants recorded.
                  </p>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Section 4 — Decisions (including open/undecided items) */}
        {hasDecisions && (
          <section className="cap-section">
            <div className="cap-section-header">
              <h2 className="cap-section-title">
                <Scale size={16} className="cap-section-title-icon" />
                Decisions
              </h2>
              <span className="cap-section-count">
                {[
                  openDecisionCount > 0 ? `${openDecisionCount} open` : null,
                  localDecisionCount > 0 && inheritedDecisions.length > 0
                    ? `${localDecisionCount} local · ${inheritedDecisions.length} inherited`
                    : `${decisionEntries.length} total`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>

            <DecisionLogPanel
              entries={decisionEntries}
              space={space}
              capability={capability}
              changeTitleById={changeTitleById}
              focusedId={focusedId}
              onSelectInitiative={onSelectInitiative}
              onNavigateDelivery={() => onNavigateTab("delivery")}
              onOpenEntity={onOpenEntity}
              mode="embedded"
            />
          </section>
        )}

        {/* Section 5 — Assumptions & Risks */}
        {hasAssumptionsOrRisks && (
          <section className="cap-section">
            <div className="cap-section-header">
              <h2 className="cap-section-title">
                <AlertCircle size={16} className="cap-section-title-icon" />
                {assumptions.length > 0 && risks.length > 0
                  ? "Assumptions & Risks"
                  : assumptions.length > 0
                    ? "Assumptions"
                    : "Risks & Mitigations"}
              </h2>
            </div>

            {assumptions.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="cap-decision-group-label">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Lightbulb size={12} style={{ color: "var(--accent)" }} />
                    Assumptions
                  </span>
                </div>
                <div className="cap-editorial-list">
                  {assumptions.map((a, idx) => (
                    <div
                      key={a.id ?? idx}
                      id={a.id ? `gw-focus-${a.id}` : undefined}
                      className={`cap-question-row ${
                        a.id && focusedId === a.id ? "is-focused" : ""
                      }`}
                    >
                      <p className="cap-prose">{renderInlineText(a.statement)}</p>
                      {a.impact_if_wrong && (
                        <div className="cap-assumption-impact">
                          <strong style={{ color: "var(--text)" }}>
                            If this turns out to be wrong:{" "}
                          </strong>
                          {renderInlineText(a.impact_if_wrong)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {risks.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="cap-decision-group-label">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <AlertCircle size={12} style={{ color: "var(--amber)" }} />
                    Risks &amp; Mitigations
                  </span>
                </div>
                <div className="cap-editorial-list">
                  {risks.map((r) => (
                    <div key={r.id} className="cap-question-row">
                      <div className="cap-question-head">
                        <p className="cap-prose">
                          {renderInlineText(r.description)}
                        </p>
                        {r.severity && (
                          <span
                            className={`cap-pill sm ${
                              r.severity === "high"
                                ? "cap-pill-rose"
                                : r.severity === "medium"
                                  ? "cap-pill-amber"
                                  : "cap-pill-neutral"
                            }`}
                          >
                            <span className="cap-pill-dot" aria-hidden="true" />
                            {r.severity.charAt(0).toUpperCase() + r.severity.slice(1)}{" "}
                            risk
                          </span>
                        )}
                      </div>
                      {r.mitigation && (
                        <div className="cap-assumption-impact">
                          <strong style={{ color: "var(--text)" }}>
                            Mitigation:{" "}
                          </strong>
                          {renderInlineText(r.mitigation)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Section 6 — Explore This Capability */}
        {exploreCards.length > 0 && (
          <section className="cap-section">
            <div className="cap-section-header">
              <h2 className="cap-section-title">Explore This Capability</h2>
            </div>

            <div className="cap-explore-grid">
              {exploreCards.map((card) => (
                <button
                  key={card.tab}
                  type="button"
                  className="cap-explore-card"
                  onClick={() => onNavigateTab(card.tab, card.opts)}
                >
                  <div className="cap-explore-card-top">
                    <span className="cap-explore-card-icon" aria-hidden="true">
                      {card.icon}
                    </span>
                    <ArrowRight
                      size={14}
                      className="cap-explore-card-arrow"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="cap-explore-card-title">
                    <span className="cap-explore-card-num">{card.num}</span>
                    <span>{card.title}</span>
                  </div>
                  <div className="cap-explore-card-desc">{card.desc}</div>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
