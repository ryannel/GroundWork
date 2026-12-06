import { ArrowLeft, MessageSquare } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type { LoadedCapabilityPayload, SpacePayload } from "../../types";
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
import { SystemsAndDataView } from "./SystemsAndDataView";
import { WalkthroughsView } from "./WalkthroughsView";

export type CapabilityTabId =
  | "brief"
  | "walkthroughs"
  | "design"
  | "system"
  | "delivery"
  | "proof";

export interface CapabilityStudioProps {
  readonly space: SpacePayload;
  readonly capability: LoadedCapabilityPayload;
  readonly activeTab?: string;
  readonly activeWalkthroughId?: string;
  readonly activeStepIndex?: number;
  readonly theme: "light" | "dark";
  readonly onSelectInitiative: (initiativeSlug: string) => void;
  readonly onSelectTab: (
    tab: string,
    opts?: { wt?: string; step?: number; pushHistory?: boolean },
  ) => void;
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
  readonly onRefresh: () => void;
}

interface StudioTabDef {
  readonly id: CapabilityTabId;
  readonly num: string;
  readonly label: string;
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

export function CapabilityStudio({
  space,
  capability,
  activeTab,
  activeWalkthroughId,
  activeStepIndex,
  theme,
  onSelectInitiative,
  onSelectTab,
  onOpenEntity,
  onRefresh,
}: CapabilityStudioProps) {
  const [notesOpen, setNotesOpen] = useState(false);

  const disposition = capability.manifest.approach.disposition;
  const posture = capability.manifest.posture;

  const visibleTabs = useMemo<readonly StudioTabDef[]>(() => {
    const tabs: StudioTabDef[] = [{ id: "brief", num: "1", label: "Brief" }];

    const walkthroughCount =
      capability.walkthroughs?.walkthroughs?.length ??
      capability.manifest.walkthroughs?.length ??
      0;
    if (walkthroughCount > 0) {
      tabs.push({ id: "walkthroughs", num: "2", label: "Walkthroughs" });
    }

    if (disposition === "build") {
      const design = capability.design;
      const showConsumerExperience =
        Boolean(design) &&
        design?.applicable !== false &&
        design?.consumer_kind !== "none" &&
        ((design?.screens?.length ?? 0) > 0 ||
          (design?.interfaces?.length ?? 0) > 0 ||
          Boolean(design?.developer_experience));

      if (showConsumerExperience) {
        tabs.push({ id: "design", num: "3", label: "Consumer Experience" });
      }

      if (capability.topology || capability.data) {
        tabs.push({ id: "system", num: "4", label: "Systems & Data" });
      }

      if (capability.delivery) {
        tabs.push({ id: "delivery", num: "5", label: "Delivery & Rollout" });
      }

      if (capability.proof) {
        tabs.push({ id: "proof", num: "6", label: "Proof" });
      }
    }

    return tabs;
  }, [capability, disposition]);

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
        fromCapability: capability.slug,
        ...navOptions,
      });
    },
    [onOpenEntity, capability.slug],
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

  const reviewCount = capability.reviews?.length ?? 0;

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <header className="cap-studio-header">
        <div className="cap-studio-header-top">
          <div className="cap-studio-title-block">
            {capability.parent_initiative && (
              <button
                type="button"
                className="cap-parent-crumb"
                onClick={() =>
                  onSelectInitiative(capability.parent_initiative!.slug)
                }
              >
                <ArrowLeft size={12} style={{ flexShrink: 0 }} />
                <span>{capability.parent_initiative.title}</span>
              </button>
            )}
            <div className="cap-studio-title-row">
              <h1 className="cap-studio-title">{capability.manifest.title}</h1>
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
            <button
              type="button"
              className="cap-notes-btn"
              onClick={() => setNotesOpen(true)}
            >
              <MessageSquare size={14} />
              <span>Feedback &amp; Notes</span>
              {reviewCount > 0 && (
                <span className="cap-notes-count">{reviewCount}</span>
              )}
            </button>
          </div>
        </div>

        <nav className="cap-studio-tabs" aria-label="Capability sections">
          {visibleTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`cap-studio-tab ${resolvedTab === tab.id ? "active" : ""}`}
              aria-current={resolvedTab === tab.id ? "page" : undefined}
              onClick={() => onSelectTab(tab.id)}
            >
              <span className="cap-tab-num">{tab.num}</span>
              <span>{tab.label}</span>
            </button>
          ))}
        </nav>
      </header>

      <div className="cap-studio-body">
        {resolvedTab === "brief" && (
          <BriefView
            space={space}
            capability={capability}
            onSelectInitiative={onSelectInitiative}
            onNavigateTab={handleNavigateTab}
            onOpenEntity={handleOpenEntity}
          />
        )}

        {resolvedTab === "walkthroughs" && (
          <WalkthroughsView
            space={space}
            capability={capability}
            activeWalkthroughId={activeWalkthroughId}
            activeStepIndex={activeStepIndex}
            theme={theme}
            onSelectWalkthroughStep={handleSelectWalkthroughStep}
            onOpenEntity={handleOpenEntity}
            onNavigateTab={(tab: string) => handleNavigateTab(tab)}
          />
        )}

        {resolvedTab === "design" && (
          <ConsumerExperienceView
            space={space}
            capability={capability}
            theme={theme}
            onOpenEntity={handleOpenEntity}
            onNavigateTab={handleNavigateTab}
          />
        )}

        {resolvedTab === "system" && (
          <SystemsAndDataView
            space={space}
            capability={capability}
            onOpenEntity={handleOpenEntity}
            onNavigateTab={(tab: string) => handleNavigateTab(tab)}
          />
        )}

        {resolvedTab === "delivery" && (
          <DeliveryAndRolloutView
            space={space}
            capability={capability}
            onOpenEntity={handleOpenEntity}
            onNavigateTab={(tab: string) => handleNavigateTab(tab)}
          />
        )}

        {resolvedTab === "proof" && (
          <ProofView
            space={space}
            capability={capability}
            onOpenEntity={handleOpenEntity}
            onNavigateTab={handleNavigateTab}
          />
        )}
      </div>

      <ReviewNotesDrawer
        open={notesOpen}
        onClose={() => setNotesOpen(false)}
        space={space}
        capability={capability}
        onRefresh={onRefresh}
      />
    </div>
  );
}
