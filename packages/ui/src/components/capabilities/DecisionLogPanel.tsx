import {
  AlertCircle,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Scale,
  Search,
  User,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type {
  CapabilityDecision,
  CapabilityQuestion,
  LoadedCapabilityPayload,
  SpacePayload,
} from "../../types";
import { humanizeId, renderInlineText, resolveEntityMeta, safeText } from "./humanize";
import { formatReversibilityLabel } from "./InitiativeView";

export type UnifiedDecisionStatus = "open" | "proposed" | "accepted" | "superseded";

export interface DecisionLogEntry {
  readonly key: string;
  readonly id: string;
  readonly title: string;
  readonly status: UnifiedDecisionStatus;
  readonly reversibility?: "one-way" | "two-way";
  readonly choice?: string;
  readonly rationale?: string;
  readonly rejected?: CapabilityDecision["rejected"];
  readonly affects?: readonly string[];
  readonly applies_to?: readonly string[];
  readonly owner?: string;
  readonly blocks_changes?: readonly string[];
  readonly source: "local" | "inherited";
  readonly inheritedFrom?: { readonly slug: string; readonly title: string };
}

export function decisionToLogEntry(
  decision: CapabilityDecision,
  opts: {
    readonly keyPrefix?: string;
    readonly source?: "local" | "inherited";
    readonly inheritedFrom?: { readonly slug: string; readonly title: string };
  } = {},
): DecisionLogEntry {
  return {
    key: `${opts.keyPrefix ?? ""}${decision.id}`,
    id: decision.id,
    title: decision.title,
    status: decision.status,
    reversibility: decision.reversibility,
    choice: decision.choice,
    rationale: decision.rationale,
    rejected: decision.rejected,
    affects: decision.affects,
    applies_to: decision.applies_to,
    source: opts.source ?? "local",
    ...(opts.inheritedFrom ? { inheritedFrom: opts.inheritedFrom } : {}),
  };
}

export function questionToLogEntry(
  question: CapabilityQuestion,
  opts: {
    readonly keyPrefix?: string;
    readonly source?: "local" | "inherited";
    readonly inheritedFrom?: { readonly slug: string; readonly title: string };
  } = {},
): DecisionLogEntry {
  return {
    key: `${opts.keyPrefix ?? "q-"}${question.id}`,
    id: question.id,
    title: question.text,
    status: question.status === "answered" ? "accepted" : "open",
    choice: question.answer,
    owner: question.owner,
    blocks_changes: question.blocks_changes,
    source: opts.source ?? "local",
    ...(opts.inheritedFrom ? { inheritedFrom: opts.inheritedFrom } : {}),
  };
}

export interface DecisionLogPanelProps {
  readonly entries: readonly DecisionLogEntry[];
  readonly space: SpacePayload;
  readonly capability?: LoadedCapabilityPayload;
  readonly initiativeSlug?: string;
  readonly capabilityByRef?: ReadonlyMap<string, LoadedCapabilityPayload>;
  readonly changeTitleById?: ReadonlyMap<string, string>;
  readonly initialStatusFilter?: "all" | UnifiedDecisionStatus;
  readonly focusedId?: string | null;
  readonly onSelectInitiative?: (initiativeSlug: string) => void;
  readonly onSelectCapability?: (
    capabilitySlug: string,
    opts?: { initiative?: string; tab?: string },
  ) => void;
  readonly onNavigateDelivery?: () => void;
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
  readonly mode?: "fill" | "embedded";
  readonly emptyMessage?: string;
}

type StatusFilter = "all" | UnifiedDecisionStatus;

const STATUS_ORDER: Record<UnifiedDecisionStatus, number> = {
  open: 0,
  proposed: 1,
  accepted: 2,
  superseded: 3,
};

function statusLabel(status: UnifiedDecisionStatus): string {
  switch (status) {
    case "open":
      return "Open";
    case "proposed":
      return "Proposed";
    case "accepted":
      return "Accepted";
    case "superseded":
      return "Superseded";
  }
}

function statusPillClass(status: UnifiedDecisionStatus): string {
  switch (status) {
    case "open":
      return "cap-pill-amber";
    case "proposed":
      return "cap-pill-buy";
    case "accepted":
      return "cap-pill-emerald";
    case "superseded":
      return "cap-pill-neutral";
  }
}

function entryScopeRefs(entry: DecisionLogEntry): readonly string[] {
  const appliesTo = entry.applies_to ?? [];
  if (appliesTo.length > 0) return appliesTo;
  return entry.affects ?? [];
}

function matchesQuery(
  entry: DecisionLogEntry,
  query: string,
  resolveScopeLabel: (ref: string) => string,
): boolean {
  if (!query) return true;
  const haystacks: string[] = [
    entry.id,
    entry.title,
    safeText(entry.choice),
    safeText(entry.rationale),
    safeText(entry.owner),
    entry.inheritedFrom?.title ?? "",
  ];
  for (const ref of entryScopeRefs(entry)) {
    haystacks.push(ref, resolveScopeLabel(ref));
  }
  for (const ch of entry.blocks_changes ?? []) {
    haystacks.push(ch);
  }
  for (const alt of entry.rejected ?? []) {
    if (typeof alt === "string") {
      haystacks.push(alt);
    } else {
      haystacks.push(safeText(alt.option), safeText(alt.why_not));
    }
  }
  return haystacks.some((h) => h.toLowerCase().includes(query));
}

export function DecisionLogPanel({
  entries,
  space,
  capability,
  initiativeSlug,
  capabilityByRef,
  changeTitleById,
  initialStatusFilter = "all",
  focusedId,
  onSelectInitiative,
  onSelectCapability,
  onNavigateDelivery,
  onOpenEntity,
  mode = "fill",
  emptyMessage = "No decisions recorded yet.",
}: DecisionLogPanelProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(initialStatusFilter);
  const [onlyOneWay, setOnlyOneWay] = useState(false);
  const [scopeFilter, setScopeFilter] = useState<string>("all");

  // Sync status filter when parent deep-links (e.g. ?tab=questions -> "open")
  useEffect(() => {
    setStatusFilter(initialStatusFilter);
  }, [initialStatusFilter]);

  // Sort entries so Open & Proposed surface before Accepted & Superseded
  const sortedEntries = useMemo(
    () =>
      [...entries].sort(
        (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status],
      ),
    [entries],
  );

  const [selectedKey, setSelectedKey] = useState<string | null>(
    sortedEntries[0]?.key ?? null,
  );

  // Support deep-link focus (e.g., from Delivery blockers -> Brief)
  useEffect(() => {
    if (!focusedId) return;
    const match = sortedEntries.find((e) => e.id === focusedId);
    if (match) {
      setSelectedKey(match.key);
    }
  }, [focusedId, sortedEntries]);

  const localCount = useMemo(
    () => sortedEntries.filter((e) => e.source === "local").length,
    [sortedEntries],
  );
  const inheritedEntriesAll = useMemo(
    () => sortedEntries.filter((e) => e.source === "inherited"),
    [sortedEntries],
  );
  const hasBothSources = localCount > 0 && inheritedEntriesAll.length > 0;

  // Collapse inherited decisions by default when local decisions exist
  const [inheritedExpanded, setInheritedExpanded] = useState(localCount === 0);

  useEffect(() => {
    setInheritedExpanded(localCount === 0);
  }, [capability?.id, initiativeSlug, localCount]);

  const resolveScopeLabel = useCallback(
    (ref: string): string => {
      if (ref.toLowerCase() === "all") return "All capabilities";
      const cap = capabilityByRef?.get(ref);
      if (cap) return cap.manifest.title;
      const meta = resolveEntityMeta(space, capability, ref);
      return meta.name || humanizeId(ref);
    },
    [capabilityByRef, space, capability],
  );

  const scopeOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of sortedEntries) {
      for (const ref of entryScopeRefs(entry)) {
        if (ref.toLowerCase() === "all") continue;
        if (!map.has(ref)) {
          map.set(ref, resolveScopeLabel(ref));
        }
      }
    }
    return [...map.entries()]
      .map(([ref, label]) => ({ ref, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [sortedEntries, resolveScopeLabel]);

  const counts = useMemo(() => {
    let open = 0;
    let proposed = 0;
    let accepted = 0;
    let superseded = 0;
    let oneWay = 0;
    for (const entry of sortedEntries) {
      if (entry.status === "open") open += 1;
      else if (entry.status === "proposed") proposed += 1;
      else if (entry.status === "accepted") accepted += 1;
      else superseded += 1;
      if (entry.reversibility === "one-way") oneWay += 1;
    }
    return { open, proposed, accepted, superseded, oneWay };
  }, [sortedEntries]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const hasActiveFilter =
    Boolean(normalizedQuery) ||
    statusFilter !== "all" ||
    onlyOneWay ||
    scopeFilter !== "all";

  const filteredEntries = useMemo(() => {
    return sortedEntries.filter((entry) => {
      if (statusFilter !== "all" && entry.status !== statusFilter) return false;
      if (onlyOneWay && entry.reversibility !== "one-way") return false;
      if (scopeFilter !== "all") {
        const refs = entryScopeRefs(entry);
        const appliesToAll = refs.some((r) => r.toLowerCase() === "all");
        if (!appliesToAll && !refs.includes(scopeFilter)) return false;
      }
      if (!matchesQuery(entry, normalizedQuery, resolveScopeLabel)) return false;
      return true;
    });
  }, [
    sortedEntries,
    statusFilter,
    onlyOneWay,
    scopeFilter,
    normalizedQuery,
    resolveScopeLabel,
  ]);

  const filteredLocal = useMemo(
    () => filteredEntries.filter((e) => e.source === "local"),
    [filteredEntries],
  );
  const filteredInherited = useMemo(
    () => filteredEntries.filter((e) => e.source === "inherited"),
    [filteredEntries],
  );

  const showInheritedRows =
    !hasBothSources ||
    inheritedExpanded ||
    hasActiveFilter ||
    filteredLocal.length === 0;

  const visibleOrdered = useMemo(() => {
    if (!hasBothSources) return filteredEntries;
    return showInheritedRows
      ? [...filteredLocal, ...filteredInherited]
      : filteredLocal;
  }, [hasBothSources, filteredEntries, filteredLocal, filteredInherited, showInheritedRows]);

  useEffect(() => {
    if (visibleOrdered.length === 0) {
      setSelectedKey(null);
      return;
    }
    if (!selectedKey || !visibleOrdered.some((e) => e.key === selectedKey)) {
      setSelectedKey(visibleOrdered[0]!.key);
    }
  }, [visibleOrdered, selectedKey]);

  const selectedIndex = useMemo(
    () => visibleOrdered.findIndex((e) => e.key === selectedKey),
    [visibleOrdered, selectedKey],
  );

  const selectedEntry =
    selectedIndex >= 0 ? visibleOrdered[selectedIndex]! : visibleOrdered[0] ?? null;

  const handleResetFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
    setOnlyOneWay(false);
    setScopeFilter("all");
  };

  const handleListKeyDown = (e: React.KeyboardEvent) => {
    if (visibleOrdered.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = Math.min(visibleOrdered.length - 1, selectedIndex + 1);
      setSelectedKey(visibleOrdered[next]!.key);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = Math.max(0, selectedIndex - 1);
      setSelectedKey(visibleOrdered[prev]!.key);
    }
  };

  if (sortedEntries.length === 0) {
    return (
      <div className="cap-dl-empty-standalone">
        <Scale size={20} style={{ color: "var(--text-faint)" }} />
        <p>{emptyMessage}</p>
      </div>
    );
  }

  const inheritedTitle =
    inheritedEntriesAll[0]?.inheritedFrom?.title ?? "Parent Initiative";
  const inheritedSlug = inheritedEntriesAll[0]?.inheritedFrom?.slug;

  const renderMasterRow = (entry: DecisionLogEntry) => {
    const isSelected = selectedEntry?.key === entry.key;
    const scopeRefs = entryScopeRefs(entry);
    const scopeCount = scopeRefs.length;
    const isAllCaps = scopeRefs.some((r) => r.toLowerCase() === "all");
    const blocksCount = entry.blocks_changes?.length ?? 0;

    return (
      <button
        key={entry.key}
        id={`gw-focus-${entry.id}`}
        type="button"
        role="option"
        aria-selected={isSelected}
        className={`cap-dl-row ${isSelected ? "active" : ""} ${
          entry.source === "inherited" ? "inherited" : ""
        }`}
        onClick={() => setSelectedKey(entry.key)}
      >
        <span
          className={`cap-dl-dot ${entry.status}`}
          aria-hidden="true"
        />
        <span className="cap-dl-row-main">
          <span className="cap-dl-row-title">{entry.title}</span>
          <span className="cap-dl-row-meta">
            <span className={`cap-dl-meta-status ${entry.status}`}>
              {statusLabel(entry.status)}
            </span>
            {entry.reversibility === "one-way" && (
              <span className="cap-dl-meta-tag warn">Hard to reverse</span>
            )}
            {blocksCount > 0 && entry.status === "open" && (
              <span className="cap-dl-meta-tag warn">
                Blocks {blocksCount} {blocksCount === 1 ? "change" : "changes"}
              </span>
            )}
            {entry.source === "inherited" && (
              <span className="cap-dl-meta-tag accent">Inherited</span>
            )}
            {scopeCount > 0 && (
              <span className="cap-dl-meta-scope">
                {isAllCaps
                  ? "All capabilities"
                  : `${scopeCount} ${
                      entry.applies_to && entry.applies_to.length > 0
                        ? scopeCount === 1
                          ? "capability"
                          : "capabilities"
                        : scopeCount === 1
                          ? "target"
                          : "targets"
                    }`}
              </span>
            )}
          </span>
        </span>
      </button>
    );
  };

  const renderScopeChips = (
    refs: readonly string[],
    label: string,
  ) => {
    if (refs.length === 0) return null;
    return (
      <div className="cap-chip-row">
        <span className="cap-chip-label">{label}</span>
        {refs.map((ref) => {
          if (ref.toLowerCase() === "all") {
            return (
              <span key={ref} className="cap-entity-chip static">
                All capabilities in this initiative
              </span>
            );
          }
          const cap = capabilityByRef?.get(ref);
          if (cap && onSelectCapability) {
            return (
              <button
                key={ref}
                type="button"
                className="cap-entity-chip"
                onClick={() =>
                  onSelectCapability(cap.slug, {
                    ...(initiativeSlug ? { initiative: initiativeSlug } : {}),
                  })
                }
              >
                {cap.manifest.title}
              </button>
            );
          }
          const meta = resolveEntityMeta(space, capability, ref);
          const chipLabel = meta.name || humanizeId(ref);
          return meta.existsInSpace ? (
            <button
              key={ref}
              type="button"
              className="cap-entity-chip"
              onClick={() =>
                onOpenEntity(
                  meta.id,
                  capability ? { fromCapability: capability.slug } : undefined,
                )
              }
            >
              {chipLabel}
            </button>
          ) : (
            <span key={ref} className="cap-entity-chip static">
              {chipLabel}
            </span>
          );
        })}
      </div>
    );
  };

  return (
    <div className={`cap-dl-frame ${mode}`}>
      <div className={`cap-dl-card ${mode}`}>
        {/* Unified Horizontal Search & Filter Toolbar */}
        <div className="cap-dl-toolbar">
          <div className="cap-rail-search cap-dl-search">
            <Search size={13} className="cap-rail-search-icon" />
            <input
              type="text"
              className="cap-rail-search-input"
              placeholder="Search decisions…"
              aria-label="Search decisions"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="cap-rail-search-clear"
                onClick={() => setSearchQuery("")}
                aria-label="Clear decision search"
              >
                <X size={12} />
              </button>
            )}
          </div>

          <div className="cap-dl-filter-row" role="group" aria-label="Filter decisions">
            <button
              type="button"
              className={`cap-filter-pill ${statusFilter === "all" ? "active" : ""}`}
              onClick={() => setStatusFilter("all")}
            >
              All <span className="cap-filter-count">{sortedEntries.length}</span>
            </button>
            {counts.open > 0 && (
              <button
                type="button"
                className={`cap-filter-pill ${statusFilter === "open" ? "active" : ""}`}
                onClick={() =>
                  setStatusFilter((s) => (s === "open" ? "all" : "open"))
                }
              >
                Open <span className="cap-filter-count">{counts.open}</span>
              </button>
            )}
            {counts.proposed > 0 && (
              <button
                type="button"
                className={`cap-filter-pill ${statusFilter === "proposed" ? "active" : ""}`}
                onClick={() =>
                  setStatusFilter((s) => (s === "proposed" ? "all" : "proposed"))
                }
              >
                Proposed <span className="cap-filter-count">{counts.proposed}</span>
              </button>
            )}
            {counts.accepted > 0 && (
              <button
                type="button"
                className={`cap-filter-pill ${statusFilter === "accepted" ? "active" : ""}`}
                onClick={() =>
                  setStatusFilter((s) => (s === "accepted" ? "all" : "accepted"))
                }
              >
                Accepted <span className="cap-filter-count">{counts.accepted}</span>
              </button>
            )}
            {counts.superseded > 0 && (
              <button
                type="button"
                className={`cap-filter-pill ${statusFilter === "superseded" ? "active" : ""}`}
                onClick={() =>
                  setStatusFilter((s) => (s === "superseded" ? "all" : "superseded"))
                }
              >
                Superseded <span className="cap-filter-count">{counts.superseded}</span>
              </button>
            )}
            {counts.oneWay > 0 && (
              <button
                type="button"
                className={`cap-filter-pill ${onlyOneWay ? "active" : ""}`}
                onClick={() => setOnlyOneWay((v) => !v)}
                title="Show only one-way door decisions (hard to reverse)"
              >
                Hard to reverse <span className="cap-filter-count">{counts.oneWay}</span>
              </button>
            )}
          </div>

          {scopeOptions.length >= 2 && (
            <select
              className="cap-filter-select cap-dl-scope-select"
              aria-label="Filter by affected capability or entity"
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value)}
            >
              <option value="all">All scopes ({scopeOptions.length})</option>
              {scopeOptions.map((opt) => (
                <option key={opt.ref} value={opt.ref}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Master-Detail Split Body */}
        <div className="cap-dl-split">
          {/* Left Master List */}
          <div className="cap-dl-master">
            <div
              className="cap-dl-list"
              role="listbox"
              aria-label="Decision log list"
              tabIndex={0}
              onKeyDown={handleListKeyDown}
            >
              {filteredEntries.length === 0 ? (
                <div className="cap-dl-list-empty">
                  <p>No decisions match the current filters.</p>
                  <button
                    type="button"
                    className="cap-link-inline"
                    onClick={handleResetFilters}
                  >
                    Reset filters
                  </button>
                </div>
              ) : hasBothSources ? (
                <>
                  {filteredLocal.length > 0 && (
                    <div className="cap-dl-group">
                      <div className="cap-dl-group-header static">
                        <span>Capability Decisions</span>
                        <span className="cap-filter-count">{filteredLocal.length}</span>
                      </div>
                      {filteredLocal.map(renderMasterRow)}
                    </div>
                  )}

                  {filteredInherited.length > 0 && (
                    <div className="cap-dl-group">
                      <button
                        type="button"
                        className="cap-dl-group-header toggle"
                        onClick={() => setInheritedExpanded((v) => !v)}
                        aria-expanded={showInheritedRows}
                      >
                        <span className="cap-dl-group-header-left">
                          {showInheritedRows ? (
                            <ChevronDown size={13} />
                          ) : (
                            <ChevronRight size={13} />
                          )}
                          <Compass size={12} style={{ color: "var(--accent)", flexShrink: 0 }} />
                          <span>Inherited from {inheritedTitle}</span>
                        </span>
                        <span className="cap-filter-count">{filteredInherited.length}</span>
                      </button>
                      {showInheritedRows && filteredInherited.map(renderMasterRow)}
                    </div>
                  )}
                </>
              ) : (
                filteredEntries.map(renderMasterRow)
              )}
            </div>

            <div className="cap-dl-master-foot">
              <span>
                {hasActiveFilter
                  ? `Showing ${filteredEntries.length} of ${sortedEntries.length}`
                  : `${sortedEntries.length} ${sortedEntries.length === 1 ? "decision" : "decisions"}`}
              </span>
              {hasActiveFilter && (
                <button
                  type="button"
                  className="cap-link-inline"
                  onClick={handleResetFilters}
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {/* Right Reading Pane */}
          <div className="cap-dl-detail">
        {selectedEntry ? (
          <article className="cap-dl-detail-inner">
            <div className="cap-dl-detail-topbar">
              <div className="cap-dl-detail-badges">
                <span
                  className={`cap-pill sm ${statusPillClass(selectedEntry.status)}`}
                >
                  <span className="cap-pill-dot" aria-hidden="true" />
                  {statusLabel(selectedEntry.status)}
                </span>
                {selectedEntry.reversibility && (() => {
                  const rev = formatReversibilityLabel(selectedEntry.reversibility);
                  return (
                    <span className="cap-pill sm cap-pill-neutral" title={rev.tooltip}>
                      {rev.label}
                    </span>
                  );
                })()}
                {selectedEntry.owner && (
                  <span className="cap-pill sm cap-pill-neutral">
                    <User size={11} />
                    {selectedEntry.owner.includes(":")
                      ? humanizeId(selectedEntry.owner)
                      : selectedEntry.owner}
                  </span>
                )}
              </div>

              {visibleOrdered.length > 1 && (
                <div className="cap-dl-pager">
                  <span className="cap-dl-pager-count">
                    {selectedIndex + 1} / {visibleOrdered.length}
                  </span>
                  <button
                    type="button"
                    className="cap-dl-pager-btn"
                    disabled={selectedIndex <= 0}
                    onClick={() => {
                      if (selectedIndex > 0) {
                        setSelectedKey(visibleOrdered[selectedIndex - 1]!.key);
                      }
                    }}
                    title="Previous decision"
                    aria-label="Previous decision"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    type="button"
                    className="cap-dl-pager-btn"
                    disabled={selectedIndex >= visibleOrdered.length - 1}
                    onClick={() => {
                      if (selectedIndex < visibleOrdered.length - 1) {
                        setSelectedKey(visibleOrdered[selectedIndex + 1]!.key);
                      }
                    }}
                    title="Next decision"
                    aria-label="Next decision"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>

            {selectedEntry.source === "inherited" && (
              <div className="cap-dl-inherited-banner">
                <span className="cap-pill sm cap-pill-accent">
                  <Compass size={11} />
                  Inherited from {selectedEntry.inheritedFrom?.title ?? inheritedTitle}
                </span>
                {(selectedEntry.inheritedFrom?.slug ?? inheritedSlug) &&
                  onSelectInitiative && (
                    <button
                      type="button"
                      className="cap-link-inline"
                      onClick={() =>
                        onSelectInitiative(
                          (selectedEntry.inheritedFrom?.slug ?? inheritedSlug)!,
                        )
                      }
                    >
                      Open Initiative <ArrowRight size={12} />
                    </button>
                  )}
              </div>
            )}

            <h3 className="cap-dl-detail-title">{renderInlineText(selectedEntry.title)}</h3>

            {selectedEntry.status === "open" && !selectedEntry.choice && (
              <div className="cap-dl-pending-box" role="note">
                <AlertCircle size={15} className="cap-dl-pending-icon" aria-hidden="true" />
                <div>
                  <strong>Undecided</strong>
                  <p>
                    No decision has been recorded yet.
                    {selectedEntry.owner
                      ? ` Assigned to ${
                          selectedEntry.owner.includes(":")
                            ? humanizeId(selectedEntry.owner)
                            : selectedEntry.owner
                        }.`
                      : ""}
                  </p>
                </div>
              </div>
            )}

            {selectedEntry.choice && (
              <section className="cap-dl-detail-section">
                <h4 className="cap-decision-field-label">Decision</h4>
                <p className="cap-prose">
                  {renderInlineText(selectedEntry.choice)}
                </p>
              </section>
            )}

            {selectedEntry.rationale && (
              <section className="cap-dl-detail-section">
                <h4 className="cap-decision-field-label">Rationale</h4>
                <p className="cap-prose-muted">
                  {renderInlineText(selectedEntry.rationale)}
                </p>
              </section>
            )}

            {(selectedEntry.rejected?.length ?? 0) > 0 && (
              <section className="cap-dl-detail-section">
                <h4 className="cap-decision-field-label">
                  Alternatives Considered ({selectedEntry.rejected!.length})
                </h4>
                <ul className="cap-rejected-list">
                  {selectedEntry.rejected!.map((item, idx) => (
                    <li key={idx} className="cap-rejected-item">
                      {typeof item === "string" ? (
                        renderInlineText(item)
                      ) : (
                        <>
                          <strong>{renderInlineText(item.option)}</strong> —{" "}
                          {renderInlineText(item.why_not)}
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {(selectedEntry.blocks_changes?.length ?? 0) > 0 && (
              <section className="cap-dl-detail-section">
                <div className="cap-chip-row">
                  <span className="cap-chip-label">Blocks delivery</span>
                  {selectedEntry.blocks_changes!.map((changeId) =>
                    onNavigateDelivery ? (
                      <button
                        key={changeId}
                        type="button"
                        className="cap-entity-chip"
                        onClick={onNavigateDelivery}
                      >
                        {changeTitleById?.get(changeId) ?? humanizeId(changeId)}
                      </button>
                    ) : (
                      <span key={changeId} className="cap-entity-chip static">
                        {changeTitleById?.get(changeId) ?? humanizeId(changeId)}
                      </span>
                    ),
                  )}
                </div>
              </section>
            )}

            {(selectedEntry.applies_to?.length ?? 0) > 0 && (
              <section className="cap-dl-detail-section">
                {renderScopeChips(selectedEntry.applies_to!, "Inherited by")}
              </section>
            )}

            {(selectedEntry.affects?.length ?? 0) > 0 &&
              (selectedEntry.applies_to?.length ?? 0) === 0 && (
                <section className="cap-dl-detail-section">
                  {renderScopeChips(selectedEntry.affects!, "Affects")}
                </section>
              )}
          </article>
        ) : (
          <div className="cap-dl-detail-empty">
            <Scale size={20} style={{ color: "var(--text-faint)" }} />
            <p>Select a decision from the list to read its rationale and trade-offs.</p>
          </div>
        )}
          </div>
        </div>
      </div>
    </div>
  );
}
