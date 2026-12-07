import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ExternalLink,
  GitBranch,
  GitCompareArrows,
  History,
  MessageSquare,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchCapabilityRevision } from "../../api";
import type { EntityNavOptions } from "../../router";
import type {
  CapabilityRevisionPayload,
  CapabilityRevisionSummary,
  CapabilityTabId,
  LoadedCapabilityPayload,
  SpacePayload,
} from "../../types";
import { BriefView } from "./BriefView";
import { ConsumerExperienceView } from "./ConsumerExperienceView";
import { DeliveryAndRolloutView } from "./DeliveryAndRolloutView";
import {
  dispositionPillClass,
  formatDispositionLabel,
  formatPostureLabel,
  formatPostureTooltip,
  posturePillClass,
} from "./InitiativeView";
import { ProofView } from "./ProofView";
import { ReviewNotesDrawer } from "./ReviewNotesDrawer";
import {
  buildGitHubFeedbackUrl,
  countTabChanges,
  parseIssueNumber,
  resolveIssueHref,
} from "./RevisionDiffChrome";
import { RevisionHistoryDrawer } from "./RevisionHistoryDrawer";
import { SystemsAndDataView } from "./SystemsAndDataView";
import { WalkthroughsView } from "./WalkthroughsView";
import "./revision-diff.css";

export type { CapabilityTabId };

export interface CapabilityStudioProps {
  readonly space: SpacePayload;
  readonly capability: LoadedCapabilityPayload;
  readonly activeTab?: string;
  readonly activeWalkthroughId?: string;
  readonly activeStepIndex?: number;
  readonly activeRev?: string;
  readonly activeDiff?: "base" | "accepted" | "off";
  readonly theme: "light" | "dark";
  readonly onSelectInitiative: (initiativeSlug: string) => void;
  readonly onSelectTab: (
    tab: string,
    opts?: { wt?: string; step?: number; pushHistory?: boolean },
  ) => void;
  readonly onSelectRevision: (
    revId: string | undefined,
    diff?: "base" | "accepted" | "off",
  ) => void;
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
  readonly onRefresh: () => void;
}

interface StudioTabDef {
  readonly id: CapabilityTabId;
  readonly num: string;
  readonly label: string;
  readonly droppedByDisposition?: boolean;
}

function normalizeTabId(raw?: string): CapabilityTabId {
  if (!raw) return "brief";
  const lower = raw.toLowerCase();
  if (lower === "experience" || lower === "design") return "design";
  if (lower === "walkthroughs" || lower === "walkthrough") return "walkthroughs";
  if (lower === "system" || lower === "systems") return "system";
  if (lower === "delivery" || lower === "rollout") return "delivery";
  if (lower === "proof") return "proof";
  return "brief";
}

function formatRevOptionLabel(rev: CapabilityRevisionSummary): string {
  const statusLabel =
    rev.status === "in_review"
      ? "In Review"
      : rev.status === "superseded"
        ? "Superseded"
        : rev.status === "rejected"
          ? "Rejected"
          : "Accepted";
  const prefix = rev.seq ? `v${rev.seq}` : "Rev";
  return `${prefix} · ${statusLabel}`;
}

export function CapabilityStudio({
  space,
  capability,
  activeTab,
  activeWalkthroughId,
  activeStepIndex,
  activeRev,
  activeDiff,
  theme,
  onSelectInitiative,
  onSelectTab,
  onSelectRevision,
  onOpenEntity,
  onRefresh,
}: CapabilityStudioProps) {
  const [notesOpen, setNotesOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revMenuOpen, setRevMenuOpen] = useState(false);
  const revMenuRef = useRef<HTMLDivElement | null>(null);

  const [revPayload, setRevPayload] = useState<CapabilityRevisionPayload | null>(null);
  const [revLoading, setRevLoading] = useState(false);
  const [revError, setRevError] = useState<string | null>(null);

  const revisions = capability.revisions ?? [];
  const inReviewRevisions = useMemo(
    () => revisions.filter((r) => r.status === "in_review"),
    [revisions],
  );
  const matchedSummary = useMemo(
    () => (activeRev ? revisions.find((r) => r.id === activeRev) : undefined),
    [revisions, activeRev],
  );
  const isExplicitAcceptedRev = Boolean(
    activeRev && !matchedSummary && capability.revision?.id === activeRev,
  );
  const isNonDefaultRevision = Boolean(activeRev && !isExplicitAcceptedRev);

  // Default diff mode: ON ("base") for in_review, OFF for superseded/rejected
  const effectiveDiffMode = useMemo<"base" | "accepted" | "off">(() => {
    if (!isNonDefaultRevision) return "off";
    if (activeDiff) return activeDiff;
    if (matchedSummary?.status === "in_review") return "base";
    return "off";
  }, [isNonDefaultRevision, activeDiff, matchedSummary?.status]);

  const diffTarget = effectiveDiffMode === "accepted" ? "accepted" : "base";
  const diffEnabled = isNonDefaultRevision && effectiveDiffMode !== "off";

  // Close revision dropdown on outside click or Escape
  useEffect(() => {
    if (!revMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (revMenuRef.current && !revMenuRef.current.contains(e.target as Node)) {
        setRevMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRevMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [revMenuOpen]);

  // Hydrate revision snapshot & semantic diff when viewing a non-default revision
  useEffect(() => {
    if (!activeRev || isExplicitAcceptedRev) {
      setRevPayload(null);
      setRevError(null);
      setRevLoading(false);
      return;
    }

    const controller = new AbortController();
    setRevLoading(true);
    setRevError(null);

    fetchCapabilityRevision({
      workspace: space.workspace.id,
      ...(space.project_id ? { project: space.project_id } : {}),
      capability: capability.slug,
      rev: activeRev,
      against: diffTarget,
      signal: controller.signal,
    })
      .then((payload) => {
        if (!controller.signal.aborted) {
          setRevPayload(payload);
          setRevLoading(false);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setRevPayload(null);
          setRevError(err instanceof Error ? err.message : "Failed to load revision");
          setRevLoading(false);
        }
      });

    return () => controller.abort();
  }, [space.workspace.id, space.project_id, capability.slug, activeRev, isExplicitAcceptedRev, diffTarget]);

  const effectiveCapability = useMemo<LoadedCapabilityPayload>(() => {
    if (isNonDefaultRevision && revPayload && revPayload.revision.id === activeRev) {
      return revPayload.capability;
    }
    return capability;
  }, [isNonDefaultRevision, revPayload, activeRev, capability]);

  const activeRevSummary =
    revPayload?.revision ?? matchedSummary;
  const activeRevDiff =
    diffEnabled && revPayload && revPayload.revision.id === activeRev
      ? revPayload.diff
      : undefined;
  const revAgainstLabel = revPayload?.against_label ?? (diffTarget === "accepted" ? "Accepted" : "Base");
  const activeRevIdForAssets =
    isNonDefaultRevision && activeRev ? activeRev : undefined;
  const baseRevIdForAssets =
    revPayload?.against_rev_id && revPayload.against_rev_id !== capability.revision?.id && revPayload.against_rev_id !== "initial"
      ? revPayload.against_rev_id
      : undefined;

  const disposition = effectiveCapability.manifest.approach.disposition;
  const posture = effectiveCapability.manifest.posture;

  const visibleTabs = useMemo<readonly StudioTabDef[]>(() => {
    const tabs: StudioTabDef[] = [{ id: "brief", num: "1", label: "Brief" }];

    const walkthroughCount =
      effectiveCapability.walkthroughs?.walkthroughs?.length ??
      effectiveCapability.manifest.walkthroughs?.length ??
      0;
    const wtChanged = Boolean(activeRevDiff && countTabChanges("walkthroughs", activeRevDiff) > 0);
    if (walkthroughCount > 0 || wtChanged) {
      tabs.push({
        id: "walkthroughs",
        num: "2",
        label: "Walkthroughs",
        ...(walkthroughCount === 0 && wtChanged ? { droppedByDisposition: true } : {}),
      });
    }

    const dispositionDroppedBuild = Boolean(
      activeRevDiff?.summary.disposition_changed &&
        activeRevDiff.summary.disposition_changed.from === "build" &&
        disposition !== "build",
    );

    if (disposition === "build" || dispositionDroppedBuild) {
      const design = effectiveCapability.design;
      const showConsumerExperience =
        Boolean(design) &&
        design?.applicable !== false &&
        design?.consumer_kind !== "none" &&
        ((design?.screens?.length ?? 0) > 0 ||
          (design?.interfaces?.length ?? 0) > 0 ||
          Boolean(design?.developer_experience));
      const designChanged = Boolean(activeRevDiff && countTabChanges("design", activeRevDiff) > 0);

      if (showConsumerExperience || (dispositionDroppedBuild && designChanged)) {
        tabs.push({
          id: "design",
          num: "3",
          label: "Consumer Experience",
          ...(dispositionDroppedBuild ? { droppedByDisposition: true } : {}),
        });
      }

      const sysChanged = Boolean(activeRevDiff && countTabChanges("system", activeRevDiff) > 0);
      if (effectiveCapability.topology || effectiveCapability.data || (dispositionDroppedBuild && sysChanged)) {
        tabs.push({
          id: "system",
          num: "4",
          label: "Systems & Data",
          ...(dispositionDroppedBuild ? { droppedByDisposition: true } : {}),
        });
      }

      const delChanged = Boolean(activeRevDiff && countTabChanges("delivery", activeRevDiff) > 0);
      if (effectiveCapability.delivery || (dispositionDroppedBuild && delChanged)) {
        tabs.push({
          id: "delivery",
          num: "5",
          label: "Delivery & Rollout",
          ...(dispositionDroppedBuild ? { droppedByDisposition: true } : {}),
        });
      }

      const proofChanged = Boolean(activeRevDiff && countTabChanges("proof", activeRevDiff) > 0);
      if (effectiveCapability.proof || (dispositionDroppedBuild && proofChanged)) {
        tabs.push({
          id: "proof",
          num: "6",
          label: "Proof",
          ...(dispositionDroppedBuild ? { droppedByDisposition: true } : {}),
        });
      }
    }

    return tabs;
  }, [effectiveCapability, disposition, activeRevDiff]);

  const resolvedTab = useMemo<CapabilityTabId>(() => {
    const normalized = normalizeTabId(activeTab);
    if (visibleTabs.some((t) => t.id === normalized)) {
      return normalized;
    }
    return "brief";
  }, [activeTab, visibleTabs]);

  const handleOpenEntity = useCallback(
    (entityId: string, navOptions?: EntityNavOptions) => {
      onOpenEntity(entityId, {
        fromCapability: effectiveCapability.slug,
        ...navOptions,
      });
    },
    [onOpenEntity, effectiveCapability.slug],
  );

  const handleNavigateTab = useCallback(
    (tab: string, opts?: { wt?: string; step?: number }) => {
      const normalized = normalizeTabId(tab);
      onSelectTab(normalized, opts);
    },
    [onSelectTab],
  );

  const handleSelectWalkthroughStep = useCallback(
    (walkthroughId: string, stepIndex: number, pushHistory?: boolean) => {
      onSelectTab("walkthroughs", {
        wt: walkthroughId,
        step: stepIndex,
        pushHistory,
      });
    },
    [onSelectTab],
  );

  const reviewCount = effectiveCapability.reviews?.length ?? 0;

  // Header revision button label
  const acceptedButtonLabel = capability.revision
    ? `v${capability.revision.seq} · Accepted`
    : "Accepted";
  const switcherLabel = activeRevSummary
    ? formatRevOptionLabel(activeRevSummary)
    : acceptedButtonLabel;
  const switcherStatus = activeRevSummary?.status ?? "accepted";

  // Subtle GitHub link: Join Discussion (#N) when viewing in_review with issue, else Feedback ↗
  const inReviewIssueHref =
    activeRevSummary?.status === "in_review"
      ? resolveIssueHref(space, activeRevSummary.issue)
      : null;
  const inReviewIssueNum =
    activeRevSummary?.status === "in_review"
      ? parseIssueNumber(activeRevSummary.issue)
      : null;
  const genericFeedbackHref = useMemo(
    () => buildGitHubFeedbackUrl(space, effectiveCapability, resolvedTab, activeRevIdForAssets),
    [space, effectiveCapability, resolvedTab, activeRevIdForAssets],
  );

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <header className="cap-studio-header">
        <div className="cap-studio-header-top">
          <div className="cap-studio-title-block">
            {effectiveCapability.parent_initiative && (
              <button
                type="button"
                className="cap-parent-crumb"
                onClick={() =>
                  onSelectInitiative(effectiveCapability.parent_initiative!.slug)
                }
              >
                <ArrowLeft size={12} style={{ flexShrink: 0 }} />
                <span>{effectiveCapability.parent_initiative.title}</span>
              </button>
            )}
            <div className="cap-studio-title-row">
              <h1 className="cap-studio-title">{effectiveCapability.manifest.title}</h1>
              <span className="cap-studio-badges">
                <span className={`cap-pill ${dispositionPillClass(disposition)}`}>
                  <span className="cap-pill-dot" aria-hidden="true" />
                  {formatDispositionLabel(disposition)}
                </span>
                <span
                  className={`cap-pill ${posturePillClass(posture)}`}
                  title={formatPostureTooltip(posture)}
                >
                  {formatPostureLabel(posture)}
                </span>
              </span>
            </div>
          </div>

          <div className="cap-studio-actions">
            <div className="cap-rev-controls">
              {/* Discovery pill when viewing Accepted while >=1 in_review revision exists */}
              {!isNonDefaultRevision && inReviewRevisions.length > 0 && (
                <button
                  type="button"
                  className="cap-rev-discovery-pill"
                  onClick={() => onSelectRevision(inReviewRevisions[0]!.id, "base")}
                  title={`Review proposed revision: ${inReviewRevisions[0]!.summary}`}
                >
                  <span className="cap-rev-dot in_review" aria-hidden="true" />
                  {inReviewRevisions.length} in review
                </button>
              )}

              {/* Compact Revision Switcher */}
              {(revisions.length > 0 || capability.revision) && (
                <div className="cap-rev-switcher-wrap" ref={revMenuRef}>
                  <button
                    type="button"
                    className={`cap-rev-switcher-btn ${
                      switcherStatus === "in_review"
                        ? "is-in-review"
                        : switcherStatus === "superseded" || switcherStatus === "rejected"
                          ? "is-archived"
                          : ""
                    }`}
                    aria-haspopup="menu"
                    aria-expanded={revMenuOpen}
                    onClick={() => setRevMenuOpen((o) => !o)}
                  >
                    <span className={`cap-rev-dot ${switcherStatus}`} aria-hidden="true" />
                    <span>{switcherLabel}</span>
                    <ChevronDown size={13} />
                  </button>

                  {revMenuOpen && (
                    <div className="cap-rev-menu" role="menu">
                      <div className="cap-rev-menu-section">Canonical</div>
                      <button
                        type="button"
                        role="menuitem"
                        className={`cap-rev-menu-item ${!isNonDefaultRevision ? "active" : ""}`}
                        onClick={() => {
                          setRevMenuOpen(false);
                          onSelectRevision(undefined, undefined);
                        }}
                      >
                        <span className="cap-rev-menu-item-main">
                          <span className="cap-rev-menu-item-title">
                            <span className="cap-rev-dot accepted" aria-hidden="true" />
                            {acceptedButtonLabel}
                          </span>
                          {capability.revision?.summary && (
                            <span className="cap-rev-menu-item-sub">
                              {capability.revision.summary}
                            </span>
                          )}
                        </span>
                      </button>

                      {inReviewRevisions.length > 0 && (
                        <>
                          <div className="cap-rev-menu-section">In Review</div>
                          {inReviewRevisions.map((rev) => (
                            <button
                              key={rev.id}
                              type="button"
                              role="menuitem"
                              className={`cap-rev-menu-item ${activeRev === rev.id ? "active" : ""}`}
                              onClick={() => {
                                setRevMenuOpen(false);
                                onSelectRevision(rev.id, "base");
                              }}
                            >
                              <span className="cap-rev-menu-item-main">
                                <span className="cap-rev-menu-item-title">
                                  <span className="cap-rev-dot in_review" aria-hidden="true" />
                                  <span className="mono" style={{ fontSize: 11.5 }}>{rev.id}</span>
                                </span>
                                <span className="cap-rev-menu-item-sub">{rev.summary}</span>
                              </span>
                              {rev.changed_count !== undefined && rev.changed_count > 0 && (
                                <span className="rev-tab-badge">{rev.changed_count} Δ</span>
                              )}
                            </button>
                          ))}
                        </>
                      )}

                      {revisions.some((r) => r.status !== "in_review") && (
                        <>
                          <div className="cap-rev-menu-section">History</div>
                          {revisions
                            .filter((r) => r.status !== "in_review")
                            .slice(0, 4)
                            .map((rev) => (
                              <button
                                key={rev.id}
                                type="button"
                                role="menuitem"
                                className={`cap-rev-menu-item ${activeRev === rev.id ? "active" : ""}`}
                                onClick={() => {
                                  setRevMenuOpen(false);
                                  onSelectRevision(rev.id, "off");
                                }}
                              >
                                <span className="cap-rev-menu-item-main">
                                  <span className="cap-rev-menu-item-title">
                                    <span className={`cap-rev-dot ${rev.status}`} aria-hidden="true" />
                                    <span>{formatRevOptionLabel(rev)}</span>
                                  </span>
                                  <span className="cap-rev-menu-item-sub">{rev.summary}</span>
                                </span>
                              </button>
                            ))}
                        </>
                      )}

                      <div className="cap-rev-menu-divider" />
                      <button
                        type="button"
                        className="cap-rev-menu-footer-btn"
                        onClick={() => {
                          setRevMenuOpen(false);
                          setHistoryOpen(true);
                        }}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <History size={13} />
                          View Revision History…
                        </span>
                        <span style={{ fontSize: 11, opacity: 0.75 }}>{revisions.length + 1}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Subtle GitHub Feedback / Join Discussion link */}
              {inReviewIssueHref ? (
                <a
                  href={inReviewIssueHref}
                  target="_blank"
                  rel="noreferrer"
                  className="cap-github-link is-discussion"
                  title="Join revision discussion on GitHub"
                >
                  <span>Join Discussion{inReviewIssueNum ? ` (${inReviewIssueNum})` : ""}</span>
                  <ExternalLink size={12} />
                </a>
              ) : genericFeedbackHref ? (
                <a
                  href={genericFeedbackHref}
                  target="_blank"
                  rel="noreferrer"
                  className="cap-github-link"
                  title="Open a GitHub issue with feedback on this capability"
                >
                  <span>Feedback</span>
                  <ExternalLink size={12} />
                </a>
              ) : null}

              {/* Legacy read-only Archived Notes only when reviews exist */}
              {reviewCount > 0 && (
                <button
                  type="button"
                  className="cap-github-link"
                  onClick={() => setNotesOpen(true)}
                  title="View archived legacy review notes"
                >
                  <MessageSquare size={13} />
                  <span>Archived Notes ({reviewCount})</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Sticky Non-Default Revision Banner */}
        {isNonDefaultRevision && (
          <div
            className={`cap-rev-banner ${
              activeRevSummary?.status === "in_review" ? "" : "is-archived"
            }`}
            role="region"
            aria-label="Active revision banner"
          >
            <div className="cap-rev-banner-left">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
                <GitBranch size={13} style={{ color: "var(--rev-delta)" }} />
                {activeRevSummary?.status === "in_review"
                  ? "Proposed Revision"
                  : activeRevSummary?.status === "rejected"
                    ? "Rejected Revision"
                    : "Superseded Revision"}
              </span>
              <span className="cap-rev-banner-id">{activeRev}</span>

              {activeRevSummary && (
                <>
                  <span className="cap-rev-banner-summary">{activeRevSummary.summary}</span>
                  <span className="cap-rev-banner-meta">by {activeRevSummary.author}</span>
                </>
              )}

              {activeRevSummary?.status === "rejected" && activeRevSummary.decision_note && (
                <span className="cap-rev-banner-note">
                  <strong>Reason:</strong> {activeRevSummary.decision_note}
                </span>
              )}

              {activeRevSummary?.is_stale && (
                <span className="cap-rev-stale-pill">
                  <AlertTriangle size={11} />
                  Based on {activeRevSummary.base_rev_id} — behind Accepted
                </span>
              )}

              {revLoading && <span className="cap-rev-banner-meta">Loading revision…</span>}
              {revError && (
                <span style={{ color: "var(--rose, #e11d48)", fontWeight: 600 }}>
                  {revError}
                </span>
              )}
            </div>

            <div className="cap-rev-banner-right">
              <button
                type="button"
                className={`cap-rev-diff-toggle ${diffEnabled ? "active" : ""}`}
                onClick={() => {
                  if (diffEnabled) {
                    onSelectRevision(activeRev, "off");
                  } else {
                    const defaultTarget =
                      activeRevSummary?.status === "in_review" ? "base" : "accepted";
                    onSelectRevision(activeRev, defaultTarget);
                  }
                }}
              >
                <GitCompareArrows size={12} />
                {diffEnabled
                  ? `Diff vs ${diffTarget === "accepted" ? "Accepted" : "Base"}`
                  : activeRevSummary?.status === "in_review"
                    ? "Diff vs Base"
                    : "Diff vs Accepted"}
              </button>

              {diffEnabled && activeRevSummary?.is_stale && (
                <div className="cap-rev-target-seg" role="group" aria-label="Diff comparison target">
                  <button
                    type="button"
                    className={diffTarget === "base" ? "active" : ""}
                    onClick={() => onSelectRevision(activeRev, "base")}
                  >
                    vs Base
                  </button>
                  <button
                    type="button"
                    className={diffTarget === "accepted" ? "active" : ""}
                    onClick={() => onSelectRevision(activeRev, "accepted")}
                  >
                    vs Accepted
                  </button>
                </div>
              )}

              {inReviewIssueHref && (
                <a
                  href={inReviewIssueHref}
                  target="_blank"
                  rel="noreferrer"
                  className="cap-github-link is-discussion"
                  style={{ height: 26, fontSize: 11.5 }}
                >
                  Join Discussion <ExternalLink size={11} />
                </a>
              )}

              <button
                type="button"
                className="secondary-btn"
                style={{ padding: "3px 9px", fontSize: 11.5 }}
                onClick={() => onSelectRevision(undefined, undefined)}
              >
                Back to Accepted
              </button>
            </div>
          </div>
        )}

        <nav className="cap-studio-tabs" aria-label="Capability sections">
          {visibleTabs.map((tab) => {
            const deltaCount = activeRevDiff ? countTabChanges(tab.id, activeRevDiff) : 0;
            const isUnchangedInDiff = Boolean(activeRevDiff && deltaCount === 0 && !tab.droppedByDisposition);
            return (
              <button
                key={tab.id}
                type="button"
                className={`cap-studio-tab ${resolvedTab === tab.id ? "active" : ""} ${
                  isUnchangedInDiff ? "rev-unchanged" : ""
                }`}
                aria-current={resolvedTab === tab.id ? "page" : undefined}
                title={isUnchangedInDiff ? "No changes in this revision" : undefined}
                onClick={() => onSelectTab(tab.id)}
              >
                <span className="cap-tab-num">{tab.num}</span>
                <span>{tab.label}</span>
                {tab.droppedByDisposition ? (
                  <span className="rev-tab-badge dropped">Rev Δ · Dropped</span>
                ) : (
                  deltaCount > 0 && <span className="rev-tab-badge">{deltaCount} Δ</span>
                )}
              </button>
            );
          })}
        </nav>
      </header>

      <div className="cap-studio-body">
        {resolvedTab === "brief" && (
          <BriefView
            space={space}
            capability={effectiveCapability}
            revDiff={activeRevDiff}
            revAgainstLabel={revAgainstLabel}
            isNonDefaultRevision={isNonDefaultRevision}
            onSelectInitiative={onSelectInitiative}
            onNavigateTab={handleNavigateTab}
            onOpenEntity={handleOpenEntity}
          />
        )}

        {resolvedTab === "walkthroughs" && (
          <WalkthroughsView
            space={space}
            capability={effectiveCapability}
            activeWalkthroughId={activeWalkthroughId}
            activeStepIndex={activeStepIndex}
            revDiff={activeRevDiff}
            revAgainstLabel={revAgainstLabel}
            activeRevId={activeRevIdForAssets}
            baseRevId={baseRevIdForAssets}
            theme={theme}
            onSelectWalkthroughStep={handleSelectWalkthroughStep}
            onOpenEntity={handleOpenEntity}
            onNavigateTab={(tab: string) => handleNavigateTab(tab)}
          />
        )}

        {resolvedTab === "design" && (
          <ConsumerExperienceView
            space={space}
            capability={effectiveCapability}
            revDiff={activeRevDiff}
            revAgainstLabel={revAgainstLabel}
            activeRevId={activeRevIdForAssets}
            baseRevId={baseRevIdForAssets}
            theme={theme}
            onOpenEntity={handleOpenEntity}
            onNavigateTab={handleNavigateTab}
          />
        )}

        {resolvedTab === "system" && (
          <SystemsAndDataView
            space={space}
            capability={effectiveCapability}
            revDiff={activeRevDiff}
            revAgainstLabel={revAgainstLabel}
            onOpenEntity={handleOpenEntity}
            onNavigateTab={(tab: string) => handleNavigateTab(tab)}
          />
        )}

        {resolvedTab === "delivery" && (
          <DeliveryAndRolloutView
            space={space}
            capability={effectiveCapability}
            revDiff={activeRevDiff}
            revAgainstLabel={revAgainstLabel}
            onOpenEntity={handleOpenEntity}
            onNavigateTab={(tab: string) => handleNavigateTab(tab)}
          />
        )}

        {resolvedTab === "proof" && (
          <ProofView
            space={space}
            capability={effectiveCapability}
            revDiff={activeRevDiff}
            revAgainstLabel={revAgainstLabel}
            onOpenEntity={handleOpenEntity}
            onNavigateTab={handleNavigateTab}
          />
        )}
      </div>

      <ReviewNotesDrawer
        open={notesOpen}
        onClose={() => setNotesOpen(false)}
        space={space}
        capability={effectiveCapability}
        onRefresh={onRefresh}
      />

      <RevisionHistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        space={space}
        capability={capability}
        activeRevId={activeRev}
        onSelectRevision={onSelectRevision}
      />
    </div>
  );
}
