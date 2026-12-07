import { ArrowLeft, Layers } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import type { EntityNavOptions } from "../../router";
import type { DerivedEdge, LoadedCapabilityPayload, LoadedSystem, SpacePayload, TopicFile } from "../../types";
import { EntityLink } from "../shared/EntityLink";
import { humanizeId, renderInlineBackticks } from "./entityHelpers";

export interface TopicDetailViewProps {
  readonly space: SpacePayload;
  readonly sys: LoadedSystem | null;
  readonly topic: TopicFile;
  readonly activeEdges: readonly DerivedEdge[];
  readonly diffMap: ReadonlyMap<string, "added" | "modified" | "removed">;
  readonly showingProposed: boolean;
  readonly fromCapability?: LoadedCapabilityPayload;
  readonly planContextBanner: ReactNode;
  readonly entityDiffBadge: (id: string) => ReactNode;
  readonly entityDisplayName: (id: string) => string;
  readonly onBack: () => void;
  readonly onOpenEntity: (entityId: string, opts?: string | EntityNavOptions) => void;
  readonly onOpenMap: (selectedId?: string) => void;
}

export function TopicDetailView({
  space,
  sys,
  topic,
  activeEdges,
  diffMap,
  showingProposed,
  fromCapability,
  planContextBanner,
  entityDiffBadge,
  entityDisplayName,
  onBack,
  onOpenEntity,
  onOpenMap,
}: TopicDetailViewProps) {
  const { uniquePublisherIds, uniqueConsumerIds, baselinePublisherIds, baselineConsumerIds } = useMemo(() => {
    const pubs = new Set<string>();
    const cons = new Set<string>();
    for (const e of activeEdges) {
      if (e.to === topic.id && e.kind === "publish") pubs.add(e.from);
      else if (e.from === topic.id && e.kind === "consume") cons.add(e.to);
    }
    const basePubs = new Set<string>();
    const baseCons = new Set<string>();
    for (const e of space.edges) {
      if (e.to === topic.id && e.kind === "publish") basePubs.add(e.from);
      else if (e.from === topic.id && e.kind === "consume") baseCons.add(e.to);
    }
    return {
      uniquePublisherIds: [...pubs],
      uniqueConsumerIds: [...cons],
      baselinePublisherIds: basePubs,
      baselineConsumerIds: baseCons,
    };
  }, [activeEdges, space.edges, topic.id]);

  const sortedMessages = useMemo(
    () =>
      [...(topic.messages ?? [])].sort((a, b) => {
        const aChanged = diffMap.has(a.id) ? 1 : 0;
        const bChanged = diffMap.has(b.id) ? 1 : 0;
        return bChanged - aChanged;
      }),
    [topic.messages, diffMap],
  );

  const topicEventChanges = useMemo(
    () =>
      showingProposed
        ? (fromCapability?.topology?.components ?? []).flatMap((c) =>
            (c.work_items ?? []).flatMap((wi) =>
              (wi.event_changes ?? [])
                .filter(
                  (ec) =>
                    ec.topic === topic.id ||
                    ec.topic === topic.id.replace(/^topic:/, "") ||
                    ec.event.startsWith(`message:${topic.id.replace(/^topic:/, "")}/`),
                )
                .map((ec) => ({ ...ec, ownerId: c.target })),
            ),
          )
        : [],
    [showingProposed, fromCapability, topic.id],
  );

  const showSystemCrumb = Boolean(sys && space.config.name.trim().toLowerCase() !== sys.system.name.trim().toLowerCase());

  return (
    <div className="detail-page">
      {planContextBanner}
      <div className="breadcrumb-bar">
        <div className="breadcrumbs">
          <button className="breadcrumb-btn" onClick={() => onOpenMap()}>{space.config.name}</button>
          {showSystemCrumb && sys && (
            <>
              <span>/</span>
              <button className="breadcrumb-btn" onClick={() => onOpenEntity(sys.id)}>{sys.system.name}</button>
            </>
          )}
          <span>/</span>
          <strong style={{ color: "var(--text)" }}>{topic.name}</strong>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="secondary-btn" onClick={onBack}><ArrowLeft size={14} /> Back</button>
        </div>
      </div>

      <div className="detail-hero" style={{ paddingBottom: 20 }}>
        <div className="detail-hero-inner">
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
            <div>
              <div style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                <span className="badge violet">Event Stream · {topic.form}</span>
                {showingProposed ? entityDiffBadge(topic.id) : <span className="badge">Current System</span>}
                {topic.tech && <span className="badge">{renderInlineBackticks(topic.tech)}</span>}
                {topic.owner !== "unknown" && <EntityLink id={topic.owner} label={`Owner: ${entityDisplayName(topic.owner)}`} variant="neutral" onOpen={(id) => onOpenEntity(id)} />}
              </div>
              <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }} title={topic.id}>{topic.name}</h1>
            </div>
            <button className="secondary-btn" onClick={() => onOpenMap(topic.id)}>
              <Layers size={14} /> Show on System Map
            </button>
          </div>
        </div>
      </div>

      <div className="detail-body">
        <div className="detail-inner">
          {topicEventChanges.length > 0 && (
            <div
              className="section-card"
              style={{
                borderLeft: "4px solid var(--accent)",
                background: "var(--accent-soft)",
                borderColor: "var(--accent-border)",
              }}
            >
              <div className="section-title" style={{ color: "var(--accent-ink)" }}>
                Planned Event Changes in This Capability ({topicEventChanges.length})
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {topicEventChanges.map((ec, i) => (
                  <div
                    key={`${ec.event}-${ec.topic}-${i}`}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      flexWrap: "wrap",
                      padding: "7px 10px",
                      borderRadius: 7,
                      background: "var(--surface)",
                      border: "1px solid var(--border)",
                      fontSize: 12.5,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span className={`badge ${ec.change_kind === "added" ? "emerald" : ec.change_kind === "removed" ? "rose" : "amber"}`}>
                        {ec.change_kind === "added" ? "+ Added" : ec.change_kind === "removed" ? "- Removed" : "~ Updated"}
                      </span>
                      <strong>{ec.event ? humanizeId(ec.event) : topic.name}</strong>
                      <span className="badge" style={{ fontSize: 10 }}>{ec.direction}</span>
                      {ec.summary && <span style={{ color: "var(--text-muted)" }}>{renderInlineBackticks(ec.summary)}</span>}
                    </div>
                    <EntityLink id={ec.ownerId} label={entityDisplayName(ec.ownerId)} variant="neutral" onOpen={(x) => onOpenEntity(x)} />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid-2">
            <div className="section-card">
              <div className="section-title">Publishers ({uniquePublisherIds.length})</div>
              {uniquePublisherIds.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No services currently publish to this stream.</div>
              ) : (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {uniquePublisherIds.map((id) => {
                    const isNewPub = showingProposed && !baselinePublisherIds.has(id);
                    return (
                      <span key={id} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <EntityLink id={id} label={entityDisplayName(id)} onOpen={(x) => onOpenEntity(x)} />
                        {isNewPub && <span className="badge emerald" style={{ fontSize: 10 }}>+ Added</span>}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="section-card">
              <div className="section-title">Consumers ({uniqueConsumerIds.length})</div>
              {uniqueConsumerIds.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No services currently consume from this stream.</div>
              ) : (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {uniqueConsumerIds.map((id) => {
                    const isNewCon = showingProposed && !baselineConsumerIds.has(id);
                    return (
                      <span key={id} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <EntityLink id={id} label={entityDisplayName(id)} onOpen={(x) => onOpenEntity(x)} />
                        {isNewCon && <span className="badge emerald" style={{ fontSize: 10 }}>+ Added</span>}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="section-card">
            <div className="section-title">Events &amp; Messages ({sortedMessages.length})</div>
            {sortedMessages.map((m) => {
              const msgDiff = diffMap.get(m.id);
              const msgTitle = (m as { name?: string }).name ?? humanizeId(m.id);
              return (
                <div
                  key={m.id}
                  style={{
                    padding: "10px 8px",
                    borderBottom: "1px solid var(--border)",
                    background:
                      msgDiff === "added"
                        ? "var(--emerald-soft)"
                        : msgDiff === "modified"
                          ? "var(--amber-soft)"
                          : msgDiff === "removed"
                            ? "var(--rose-soft)"
                            : undefined,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span
                      style={{
                        fontWeight: 700,
                        fontSize: 13.5,
                        textDecoration: msgDiff === "removed" ? "line-through" : undefined,
                        color: msgDiff === "removed" ? "var(--rose-ink)" : undefined,
                      }}
                      title={m.id}
                    >
                      {msgTitle}
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {msgDiff && (
                        <span className={`badge ${msgDiff === "added" ? "emerald" : msgDiff === "modified" ? "amber" : "rose"}`}>
                          {msgDiff === "added" ? "+ Added" : msgDiff === "modified" ? "~ Updated" : "- Removed"}
                        </span>
                      )}
                      <span className="badge indigo">{m.semantics}</span>
                    </div>
                  </div>
                  {m.summary && <p style={{ margin: "4px 0 0 0", fontSize: 13, color: "var(--text-muted)" }}>{renderInlineBackticks(m.summary)}</p>}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
