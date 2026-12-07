import { Compass, PanelLeftClose, PanelLeftOpen, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type {
  CapabilityDisposition,
  LoadedCapabilityPayload,
  LoadedInitiativePayload,
  SpacePayload,
} from "../../types";
import { CapabilityStudio } from "./CapabilityStudio";
import { formatDispositionLabel, InitiativeView } from "./InitiativeView";
import "./studio-shell.css";

export interface CapabilitiesWorkspaceProps {
  readonly space: SpacePayload;
  readonly activeCapabilitySlug?: string;
  readonly activeInitiativeSlug?: string;
  readonly activeTab?: string;
  readonly activeWalkthroughId?: string;
  readonly activeStepIndex?: number;
  readonly activeRev?: string;
  readonly activeDiff?: "base" | "accepted" | "off";
  readonly theme: "light" | "dark";
  readonly onSelectInitiative: (
    initiativeSlug: string,
    opts?: { tab?: string; pushHistory?: boolean },
  ) => void;
  readonly onSelectCapability: (
    capabilitySlug: string,
    opts?: {
      initiative?: string;
      tab?: string;
      wt?: string;
      step?: number;
      rev?: string;
      diff?: "base" | "accepted" | "off";
      pushHistory?: boolean;
    },
  ) => void;
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
  readonly onRefresh: () => void;
}

function matchesInitiative(
  init: LoadedInitiativePayload,
  slugOrId: string,
): boolean {
  return (
    init.slug === slugOrId ||
    init.id === slugOrId ||
    init.id === `initiative:${slugOrId}`
  );
}

function matchesCapability(
  cap: LoadedCapabilityPayload,
  slugOrId: string,
): boolean {
  return (
    cap.slug === slugOrId ||
    cap.id === slugOrId ||
    cap.id === `capability:${slugOrId}`
  );
}

function dispositionDotClass(disposition?: CapabilityDisposition): string {
  switch (disposition) {
    case "manual":
      return "manual";
    case "buy":
      return "buy";
    case "defer":
      return "defer";
    default:
      return "build";
  }
}

export function CapabilitiesWorkspace({
  space,
  activeCapabilitySlug,
  activeInitiativeSlug,
  activeTab,
  activeWalkthroughId,
  activeStepIndex,
  activeRev,
  activeDiff,
  theme,
  onSelectInitiative,
  onSelectCapability,
  onOpenEntity,
  onRefresh,
}: CapabilitiesWorkspaceProps) {
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");

  const initiatives = space.initiatives ?? [];
  const capabilities = space.capabilities ?? [];

  const { initiativeGroups, standaloneCapabilities } = useMemo(() => {
    const capByRef = new Map<string, LoadedCapabilityPayload>();
    for (const cap of capabilities) {
      capByRef.set(cap.id, cap);
      capByRef.set(cap.slug, cap);
      capByRef.set(`capability:${cap.slug}`, cap);
    }

    const assignedCapIds = new Set<string>();
    const groups = initiatives.map((init) => {
      const members: LoadedCapabilityPayload[] = [];
      const seen = new Set<string>();

      // Preserve manifest order first
      for (const ref of init.manifest.capabilities) {
        const cap = capByRef.get(ref.capability);
        if (cap && !seen.has(cap.id)) {
          members.push(cap);
          seen.add(cap.id);
          assignedCapIds.add(cap.id);
        }
      }

      // Include any capability whose parent_initiative or manifest.initiative points here
      for (const cap of capabilities) {
        if (seen.has(cap.id)) continue;
        const pointsHere =
          cap.parent_initiative?.id === init.id ||
          cap.manifest.initiative === init.id ||
          cap.manifest.initiative === init.slug;
        if (pointsHere) {
          members.push(cap);
          seen.add(cap.id);
          assignedCapIds.add(cap.id);
        }
      }

      return { initiative: init, capabilities: members };
    });

    const standalone = capabilities.filter((c) => !assignedCapIds.has(c.id));
    return { initiativeGroups: groups, standaloneCapabilities: standalone };
  }, [initiatives, capabilities]);

  const normalizedQuery = filterQuery.trim().toLowerCase();

  const { filteredGroups, filteredStandalone } = useMemo(() => {
    if (!normalizedQuery) {
      return {
        filteredGroups: initiativeGroups,
        filteredStandalone: standaloneCapabilities,
      };
    }

    const groups = initiativeGroups
      .map(({ initiative, capabilities: members }) => {
        const initMatches = initiative.manifest.title
          .toLowerCase()
          .includes(normalizedQuery);
        const matchedMembers = initMatches
          ? members
          : members.filter(
              (c) =>
                c.manifest.title.toLowerCase().includes(normalizedQuery) ||
                formatDispositionLabel(c.manifest.approach.disposition)
                  .toLowerCase()
                  .includes(normalizedQuery),
            );
        if (!initMatches && matchedMembers.length === 0) return null;
        return { initiative, capabilities: matchedMembers };
      })
      .filter((g): g is NonNullable<typeof g> => g !== null);

    const standalone = standaloneCapabilities.filter(
      (c) =>
        c.manifest.title.toLowerCase().includes(normalizedQuery) ||
        formatDispositionLabel(c.manifest.approach.disposition)
          .toLowerCase()
          .includes(normalizedQuery),
    );

    return { filteredGroups: groups, filteredStandalone: standalone };
  }, [initiativeGroups, standaloneCapabilities, normalizedQuery]);

  // Resolve active view: explicit capability -> explicit initiative -> default first initiative -> default first capability
  const activeSelection = useMemo<
    | { readonly kind: "capability"; readonly capability: LoadedCapabilityPayload }
    | { readonly kind: "initiative"; readonly initiative: LoadedInitiativePayload }
    | null
  >(() => {
    if (activeCapabilitySlug) {
      const cap = capabilities.find((c) =>
        matchesCapability(c, activeCapabilitySlug),
      );
      if (cap) return { kind: "capability", capability: cap };
    }
    if (activeInitiativeSlug) {
      const init = initiatives.find((i) =>
        matchesInitiative(i, activeInitiativeSlug),
      );
      if (init) return { kind: "initiative", initiative: init };
    }
    if (initiatives.length > 0) {
      return { kind: "initiative", initiative: initiatives[0]! };
    }
    if (capabilities.length > 0) {
      return { kind: "capability", capability: capabilities[0]! };
    }
    return null;
  }, [activeCapabilitySlug, activeInitiativeSlug, initiatives, capabilities]);

  const hasAny = initiatives.length > 0 || capabilities.length > 0;
  const showSearch = initiatives.length + capabilities.length > 3;

  return (
    <div className="cap-workspace">
      {hasAny && (
        <aside
          className={`cap-rail ${railCollapsed ? "collapsed" : ""}`}
          aria-label="Initiatives and Capabilities navigation"
        >
          <div className="cap-rail-header">
            {!railCollapsed && (
              <span className="cap-rail-heading">Initiatives &amp; Capabilities</span>
            )}
            <button
              type="button"
              className="cap-rail-toggle"
              onClick={() => setRailCollapsed((c) => !c)}
              title={railCollapsed ? "Expand navigation" : "Collapse navigation"}
              aria-label={railCollapsed ? "Expand navigation" : "Collapse navigation"}
            >
              {railCollapsed ? (
                <PanelLeftOpen size={15} />
              ) : (
                <PanelLeftClose size={15} />
              )}
            </button>
          </div>

          {!railCollapsed && showSearch && (
            <div className="cap-rail-search-wrap">
              <div className="cap-rail-search">
                <Search size={13} className="cap-rail-search-icon" />
                <input
                  type="text"
                  className="cap-rail-search-input"
                  placeholder="Filter capabilities…"
                  aria-label="Filter initiatives and capabilities"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                />
                {filterQuery && (
                  <button
                    type="button"
                    className="cap-rail-search-clear"
                    onClick={() => setFilterQuery("")}
                    aria-label="Clear filter"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          )}

          {!railCollapsed && (
            <nav className="cap-rail-scroll">
              {filteredGroups.length > 0 && (
                <div className="cap-rail-group">
                  <div className="cap-rail-section-label">
                    <span>Initiatives</span>
                  </div>
                  {filteredGroups.map(({ initiative, capabilities: members }) => {
                    const isInitActive =
                      activeSelection?.kind === "initiative" &&
                      activeSelection.initiative.id === initiative.id;
                    return (
                      <div key={initiative.id} className="cap-rail-init-block">
                        <button
                          type="button"
                          className={`cap-rail-init-btn ${isInitActive ? "active" : ""}`}
                          onClick={() => onSelectInitiative(initiative.slug)}
                          title={initiative.manifest.title}
                        >
                          <Compass size={14} className="cap-rail-init-icon" />
                          <span className="cap-rail-init-title">
                            {initiative.manifest.title}
                          </span>
                          {members.length > 0 && (
                            <span className="cap-rail-init-count">
                              {members.length}
                            </span>
                          )}
                        </button>

                        {members.length > 0 && (
                          <div className="cap-rail-children">
                            {members.map((cap) => {
                              const isCapActive =
                                activeSelection?.kind === "capability" &&
                                activeSelection.capability.id === cap.id;
                              const disp = cap.manifest.approach.disposition;
                              return (
                                <button
                                  key={cap.id}
                                  type="button"
                                  className={`cap-rail-cap-btn ${isCapActive ? "active" : ""}`}
                                  onClick={() =>
                                    onSelectCapability(cap.slug, {
                                      initiative: initiative.slug,
                                    })
                                  }
                                  title={`${cap.manifest.title} (${formatDispositionLabel(disp)})`}
                                >
                                  <span
                                    className={`cap-rail-dot ${dispositionDotClass(disp)}`}
                                    aria-hidden="true"
                                  />
                                  <span className="cap-rail-cap-main">
                                    <span className="cap-rail-cap-title">
                                      {cap.manifest.title}
                                    </span>
                                    <span className="cap-rail-cap-tag">
                                      {formatDispositionLabel(disp)}
                                      {(cap.revisions ?? []).some((r) => r.status === "in_review") && (
                                        <span className="cap-rail-review-badge">· In Review</span>
                                      )}
                                    </span>
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {filteredStandalone.length > 0 && (
                <div className="cap-rail-group">
                  <div className="cap-rail-section-label">
                    <span>Standalone Capabilities</span>
                  </div>
                  {filteredStandalone.map((cap) => {
                    const isCapActive =
                      activeSelection?.kind === "capability" &&
                      activeSelection.capability.id === cap.id;
                    const disp = cap.manifest.approach.disposition;
                    return (
                      <button
                        key={cap.id}
                        type="button"
                        className={`cap-rail-cap-btn ${isCapActive ? "active" : ""}`}
                        onClick={() => onSelectCapability(cap.slug)}
                        title={`${cap.manifest.title} (${formatDispositionLabel(disp)})`}
                      >
                        <span
                          className={`cap-rail-dot ${dispositionDotClass(disp)}`}
                          aria-hidden="true"
                        />
                        <span className="cap-rail-cap-main">
                          <span className="cap-rail-cap-title">
                            {cap.manifest.title}
                          </span>
                          <span className="cap-rail-cap-tag">
                            {formatDispositionLabel(disp)}
                            {(cap.revisions ?? []).some((r) => r.status === "in_review") && (
                              <span className="cap-rail-review-badge">· In Review</span>
                            )}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {normalizedQuery &&
                filteredGroups.length === 0 &&
                filteredStandalone.length === 0 && (
                  <div className="cap-rail-empty-filter">
                    No matching capabilities for &ldquo;{filterQuery.trim()}&rdquo;.
                  </div>
                )}
            </nav>
          )}
        </aside>
      )}

      <section className="cap-stage">
        {!activeSelection ? (
          <div className="cap-empty-state">
            <div className="cap-empty-card">
              <Compass size={28} style={{ color: "var(--accent)" }} />
              <h2>No Initiatives or Capabilities Yet</h2>
              <p>
                This workspace doesn&apos;t have any shaped initiatives or
                capabilities yet. Create one to plan changes across your
                architecture.
              </p>
            </div>
          </div>
        ) : activeSelection.kind === "initiative" ? (
          <InitiativeView
            space={space}
            initiative={activeSelection.initiative}
            activeTab={activeTab}
            onSelectTab={(tab) =>
              onSelectInitiative(activeSelection.initiative.slug, { tab })
            }
            onSelectCapability={onSelectCapability}
            onOpenEntity={onOpenEntity}
            onRefresh={onRefresh}
          />
        ) : (
          <CapabilityStudio
            space={space}
            capability={activeSelection.capability}
            activeTab={activeTab}
            activeWalkthroughId={activeWalkthroughId}
            activeStepIndex={activeStepIndex}
            activeRev={activeRev}
            activeDiff={activeDiff}
            theme={theme}
            onSelectInitiative={onSelectInitiative}
            onSelectTab={(tab, opts) =>
              onSelectCapability(activeSelection.capability.slug, {
                ...(activeSelection.capability.parent_initiative
                  ? { initiative: activeSelection.capability.parent_initiative.slug }
                  : {}),
                tab,
                wt: opts?.wt,
                step: opts?.step,
                ...(activeRev ? { rev: activeRev } : {}),
                ...(activeDiff ? { diff: activeDiff } : {}),
                pushHistory: opts?.pushHistory,
              })
            }
            onSelectRevision={(revId, diffMode) =>
              onSelectCapability(activeSelection.capability.slug, {
                ...(activeSelection.capability.parent_initiative
                  ? { initiative: activeSelection.capability.parent_initiative.slug }
                  : {}),
                ...(activeTab ? { tab: activeTab } : {}),
                ...(revId ? { rev: revId } : {}),
                ...(diffMode ? { diff: diffMode } : {}),
              })
            }
            onOpenEntity={onOpenEntity}
            onRefresh={onRefresh}
          />
        )}
      </section>
    </div>
  );
}
