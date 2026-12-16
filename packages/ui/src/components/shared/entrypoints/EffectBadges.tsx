import { Database, Send, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip } from "../Tooltip";
import { hasModeledLogic, type EntrypointItem } from "./model";

export type EntrypointTypeFilter = "all" | "graphql" | "http" | "websocket" | "subscription" | "job" | "screen";
export type EntrypointEffectFilter = "all" | "calls" | "data" | "events" | "unhandled";

export function matchesTypeFilter(it: EntrypointItem, typeFilter: EntrypointTypeFilter): boolean {
  if (typeFilter === "all") return true;
  if (typeFilter === "screen") return it.kind === "screen" || it.kind === "interaction";
  return it.kind === typeFilter;
}

export function matchesEffectFilter(it: EntrypointItem, effectFilter: EntrypointEffectFilter): boolean {
  if (effectFilter === "all") return true;
  if (effectFilter === "calls") return it.effects.calls.length > 0;
  if (effectFilter === "data") return it.effects.reads.length > 0 || it.effects.writes.length > 0;
  if (effectFilter === "events") return it.effects.publishes.length > 0;
  if (effectFilter === "unhandled") return !hasModeledLogic(it) && !it.triageDisposition;
  return true;
}

const EFFECT_COPY: Record<
  Exclude<EntrypointEffectFilter, "all">,
  {
    label: string;
    tooltipTitle: string;
    tooltipBody: string;
    activeSummary: string;
  }
> = {
  calls: {
    label: "Calls API",
    tooltipTitle: "Outbound API / service calls",
    tooltipBody: "Entrypoints whose modeled logic calls another service or external API.",
    activeSummary: "makes outbound API or service calls",
  },
  data: {
    label: "Database",
    tooltipTitle: "Database & store access",
    tooltipBody: "Entrypoints whose modeled logic reads from or writes to a database or data store.",
    activeSummary: "reads or writes a database / data store",
  },
  events: {
    label: "Publishes",
    tooltipTitle: "Publishes events",
    tooltipBody: "Entrypoints whose modeled logic publishes events or messages to a topic.",
    activeSummary: "publishes events to a topic",
  },
  unhandled: {
    label: "Contract only",
    tooltipTitle: "Contract detected from source",
    tooltipBody: "API contract is known; step-by-step internal execution is not traced yet.",
    activeSummary: "contract only",
  },
};

const TYPE_META: Record<
  Exclude<EntrypointTypeFilter, "all">,
  { label: string; tooltip: string }
> = {
  graphql: { label: "GraphQL", tooltip: "GraphQL queries, mutations & subscriptions" },
  http: { label: "HTTP", tooltip: "HTTP / REST API routes" },
  websocket: { label: "WS", tooltip: "WebSocket realtime channels" },
  subscription: { label: "Subs", tooltip: "Event / message topic subscriptions" },
  job: { label: "Jobs", tooltip: "Scheduled or background worker jobs" },
  screen: { label: "Screens", tooltip: "UI screens & user interactions" },
};

function formatDataSummary(item: EntrypointItem): string {
  const dataTouches = item.touches.filter((t) => t.kind === "data");
  if (dataTouches.length > 0) {
    return dataTouches
      .slice(0, 3)
      .map((t) => {
        const parts: string[] = [];
        if (t.reads) parts.push(`${t.reads}R`);
        if (t.writes) parts.push(`${t.writes}W`);
        return parts.length > 0 ? `${t.owner} (${parts.join(" ")})` : t.owner;
      })
      .join(", ") + (dataTouches.length > 3 ? ` +${dataTouches.length - 3}` : "");
  }
  const r = item.effects.reads.length;
  const w = item.effects.writes.length;
  const parts: string[] = [];
  if (r > 0) parts.push(`${r} read${r === 1 ? "" : "s"}`);
  if (w > 0) parts.push(`${w} write${w === 1 ? "" : "s"}`);
  return parts.join(", ");
}

function formatCallSummary(item: EntrypointItem): string {
  const callTouches = item.touches.filter((t) => t.kind === "call");
  if (callTouches.length > 0) {
    return (
      callTouches
        .slice(0, 3)
        .map((t) => (t.count > 1 ? `${t.owner} (${t.count})` : t.owner))
        .join(", ") + (callTouches.length > 3 ? ` +${callTouches.length - 3}` : "")
    );
  }
  const n = item.effects.calls.length;
  return `${n} outbound call${n === 1 ? "" : "s"}`;
}

function formatPublishSummary(item: EntrypointItem): string {
  const pubTouches = item.touches.filter((t) => t.kind === "event");
  if (pubTouches.length > 0) {
    return (
      pubTouches
        .slice(0, 3)
        .map((t) => (t.count > 1 ? `${t.owner} (${t.count})` : t.owner))
        .join(", ") + (pubTouches.length > 3 ? ` +${pubTouches.length - 3}` : "")
    );
  }
  const n = item.effects.publishes.length;
  return `${n} published event${n === 1 ? "" : "s"}`;
}

/**
 * Right-side effect indicators for an entrypoint list row, each with an instant
 * portal tooltip explaining what the symbol means and the exact targets touched.
 */
export function EntrypointEffectIcons({
  item,
  showUnmodeled = false,
  showDiff = false,
}: {
  item: EntrypointItem;
  showUnmodeled?: boolean;
  showDiff?: boolean;
}) {
  const hasCalls = item.effects.calls.length > 0;
  const hasData = item.effects.reads.length > 0 || item.effects.writes.length > 0;
  const hasPublishes = item.effects.publishes.length > 0;
  const isUnmodeled = showUnmodeled && !hasModeledLogic(item) && !item.triageDisposition;

  return (
    <>
      {hasCalls && (
        <Tooltip
          content={
            <div className="gw-tooltip-stack">
              <div className="gw-tooltip-title">
                <Zap size={11} color="var(--step-call)" /> Outbound API / service call
              </div>
              <div className="gw-tooltip-detail">{formatCallSummary(item)}</div>
            </div>
          }
        >
          <span className="ep-effect-icon" aria-label={`Outbound API calls: ${formatCallSummary(item)}`}>
            <Zap size={11} color="var(--step-call)" />
          </span>
        </Tooltip>
      )}
      {hasData && (
        <Tooltip
          content={
            <div className="gw-tooltip-stack">
              <div className="gw-tooltip-title">
                <Database size={11} color="var(--step-write)" /> Database / data store
              </div>
              <div className="gw-tooltip-detail">{formatDataSummary(item)}</div>
            </div>
          }
        >
          <span className="ep-effect-icon" aria-label={`Database access: ${formatDataSummary(item)}`}>
            <Database size={11} color="var(--step-write)" />
          </span>
        </Tooltip>
      )}
      {hasPublishes && (
        <Tooltip
          content={
            <div className="gw-tooltip-stack">
              <div className="gw-tooltip-title">
                <Send size={11} color="var(--step-publish)" /> Publishes events
              </div>
              <div className="gw-tooltip-detail">{formatPublishSummary(item)}</div>
            </div>
          }
        >
          <span className="ep-effect-icon" aria-label={`Publishes events: ${formatPublishSummary(item)}`}>
            <Send size={11} color="var(--step-publish)" />
          </span>
        </Tooltip>
      )}
      {isUnmodeled && (
        <Tooltip
          content={
            <div className="gw-tooltip-stack">
              <div className="gw-tooltip-title">
                <span className="ep-unmodeled-dot" /> Contract only
              </div>
              <div className="gw-tooltip-detail">
                API contract is known; internal execution steps aren&apos;t traced yet.
              </div>
            </div>
          }
        >
          <span className="ep-effect-icon" aria-label="Contract only">
            <span className="ep-unmodeled-dot" />
          </span>
        </Tooltip>
      )}
      {showDiff && item.diffKind && (
        <Tooltip
          content={
            <div className="gw-tooltip-stack">
              <div className="gw-tooltip-title">Plan diff: {item.diffKind}</div>
            </div>
          }
        >
          <span className="ep-effect-icon" aria-label={`Plan: ${item.diffKind}`}>
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--emerald)", display: "inline-block" }} />
          </span>
        </Tooltip>
      )}
    </>
  );
}

interface FilterBarProps {
  items: readonly EntrypointItem[];
  filteredCount: number;
  typeFilter: EntrypointTypeFilter;
  effectFilter: EntrypointEffectFilter;
  onTypeChange: (next: EntrypointTypeFilter) => void;
  onEffectChange: (next: EntrypointEffectFilter) => void;
  hasSearchQuery: boolean;
  onlyChangedInPlan?: boolean;
  onResetAll: () => void;
  /** Show handler-based effect filters (Calls API, Database, Publishes, Contract only). */
  showEffects?: boolean;
}

/**
 * Two-tier filter bar that separates Trigger Types (mutually exclusive partition of All)
 * from Behavior / Touches filters (icon-paired legend + counts + active context bar).
 */
export function EntrypointFilterBar({
  items,
  filteredCount,
  typeFilter,
  effectFilter,
  onTypeChange,
  onEffectChange,
  hasSearchQuery,
  onlyChangedInPlan = false,
  onResetAll,
  showEffects = true,
}: FilterBarProps) {
  const typeOrder: Exclude<EntrypointTypeFilter, "all">[] = [
    "graphql",
    "http",
    "websocket",
    "subscription",
    "job",
    "screen",
  ];
  const presentTypes = typeOrder
    .map((id) => ({
      id,
      count: items.filter((it) => matchesTypeFilter(it, id)).length,
      ...TYPE_META[id],
    }))
    .filter((t) => t.count > 0);

  const showTypeRow = presentTypes.length > 1;

  // Effect counts are scoped to the currently selected trigger type so numbers always match what you'll get.
  const scopedItems = typeFilter === "all" ? items : items.filter((it) => matchesTypeFilter(it, typeFilter));
  const callsCount = scopedItems.filter((it) => matchesEffectFilter(it, "calls")).length;
  const dataCount = scopedItems.filter((it) => matchesEffectFilter(it, "data")).length;
  const eventsCount = scopedItems.filter((it) => matchesEffectFilter(it, "events")).length;
  const unhandledCount = scopedItems.filter((it) => matchesEffectFilter(it, "unhandled")).length;

  const effectPills: Array<{
    id: Exclude<EntrypointEffectFilter, "all">;
    count: number;
    icon: ReactNode;
  }> = [
    { id: "calls", count: callsCount, icon: <Zap size={10} color="var(--step-call)" /> },
    { id: "data", count: dataCount, icon: <Database size={10} color="var(--step-write)" /> },
    { id: "events", count: eventsCount, icon: <Send size={10} color="var(--step-publish)" /> },
    ...(unhandledCount > 0
      ? [{ id: "unhandled" as const, count: unhandledCount, icon: <span className="ep-unmodeled-dot" /> }]
      : []),
  ];

  const isFiltered = typeFilter !== "all" || effectFilter !== "all" || hasSearchQuery || onlyChangedInPlan;

  const contextReasonParts: string[] = [];
  if (onlyChangedInPlan) {
    contextReasonParts.push("in capability");
  }
  if (typeFilter !== "all") {
    contextReasonParts.push(TYPE_META[typeFilter].label);
  }
  if (effectFilter !== "all") {
    contextReasonParts.push(EFFECT_COPY[effectFilter].activeSummary);
  }
  if (hasSearchQuery) {
    contextReasonParts.push("matching search");
  }

  const showUnmodeledCaveat =
    showEffects &&
    unhandledCount > 0 &&
    (effectFilter === "calls" || effectFilter === "data" || effectFilter === "events");

  return (
    <div className="ep-filter-section">
      {showTypeRow && (
        <div className="ep-filter-row">
          <span className="ep-filter-label">Type</span>
          <div className="ep-filter-pills">
            <button
              type="button"
              className={`ep-filter-pill ${typeFilter === "all" && effectFilter === "all" ? "active" : ""}`}
              onClick={() => {
                onTypeChange("all");
                onEffectChange("all");
              }}
            >
              <span>All</span>
              <span className="ep-filter-pill-count">{items.length}</span>
            </button>
            {presentTypes.map((t) => (
              <Tooltip key={t.id} content={t.tooltip}>
                <button
                  type="button"
                  className={`ep-filter-pill ${typeFilter === t.id ? "active" : ""}`}
                  onClick={() => onTypeChange(typeFilter === t.id ? "all" : t.id)}
                >
                  <span>{t.label}</span>
                  <span className="ep-filter-pill-count">{t.count}</span>
                </button>
              </Tooltip>
            ))}
          </div>
        </div>
      )}

      {showEffects && (
        <div className="ep-filter-row">
          <span className="ep-filter-label">Touches</span>
          <div className="ep-filter-pills">
            {!showTypeRow && (
              <button
                type="button"
                className={`ep-filter-pill ${effectFilter === "all" ? "active" : ""}`}
                onClick={() => onEffectChange("all")}
              >
                <span>All</span>
                <span className="ep-filter-pill-count">{items.length}</span>
              </button>
            )}
            {effectPills.map((p) => {
              const meta = EFFECT_COPY[p.id];
              const isActive = effectFilter === p.id;
              return (
                <Tooltip
                  key={p.id}
                  content={
                    <div className="gw-tooltip-stack">
                      <div className="gw-tooltip-title">
                        {p.icon} {meta.tooltipTitle}
                      </div>
                      <div className="gw-tooltip-detail">{meta.tooltipBody}</div>
                    </div>
                  }
                >
                  <button
                    type="button"
                    className={`ep-filter-pill ${isActive ? "active" : ""} ${p.count === 0 && !isActive ? "empty" : ""}`}
                    onClick={() => onEffectChange(isActive ? "all" : p.id)}
                  >
                    {p.icon}
                    <span>{meta.label}</span>
                    <span className="ep-filter-pill-count">{p.count}</span>
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </div>
      )}

      {isFiltered && (
        <div className="ep-filter-context">
          <span>
            Showing <strong>{filteredCount}</strong> of {items.length}
            {contextReasonParts.length > 0 ? ` · ${contextReasonParts.join(" · ")}` : ""}
            {showUnmodeledCaveat ? ` (${unhandledCount} contract only)` : ""}
          </span>
          <button type="button" className="ep-filter-reset" onClick={onResetAll}>
            Reset
          </button>
        </div>
      )}
    </div>
  );
}
