import { AlertTriangle, ExternalLink, GitBranch, GitCompareArrows, History, X } from "lucide-react";
import { useEffect, useMemo } from "react";
import type {
  CapabilityRevisionSummary,
  LoadedCapabilityPayload,
  SpacePayload,
} from "../../types";
import { parseIssueNumber, resolveIssueHref } from "./RevisionDiffChrome";

export interface RevisionHistoryDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly space: SpacePayload;
  readonly capability: LoadedCapabilityPayload;
  readonly activeRevId?: string;
  readonly onSelectRevision: (revId: string | undefined, diff?: "base" | "accepted" | "off") => void;
}

function formatDateTime(raw?: string): string {
  if (!raw) return "";
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return raw;
  return new Date(parsed).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function statusPillLabel(status: CapabilityRevisionSummary["status"]): string {
  switch (status) {
    case "in_review":
      return "In Review";
    case "accepted":
      return "Accepted";
    case "superseded":
      return "Superseded";
    case "rejected":
      return "Rejected";
  }
}

function statusPillClass(status: CapabilityRevisionSummary["status"]): string {
  switch (status) {
    case "in_review":
      return "cap-pill-accent";
    case "accepted":
      return "cap-pill-emerald";
    case "rejected":
      return "cap-pill-rose";
    default:
      return "cap-pill-neutral";
  }
}

export function RevisionHistoryDrawer({
  open,
  onClose,
  space,
  capability,
  activeRevId,
  onSelectRevision,
}: RevisionHistoryDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const sortedRevisions = useMemo(() => {
    const revs = [...(capability.revisions ?? [])];
    const rank = (s: CapabilityRevisionSummary["status"]) => {
      if (s === "in_review") return 0;
      if (s === "superseded") return 1;
      if (s === "rejected") return 2;
      return 3;
    };
    revs.sort((a, b) => {
      const r = rank(a.status) - rank(b.status);
      if (r !== 0) return r;
      return (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0);
    });
    return revs;
  }, [capability.revisions]);

  if (!open) return null;

  const acceptedMeta = capability.revision;
  const acceptedLabel = acceptedMeta ? `v${acceptedMeta.seq} · ${acceptedMeta.id}` : "Current Accepted";
  const isViewingAccepted = !activeRevId || activeRevId === acceptedMeta?.id;

  return (
    <div
      className="cap-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Revision History"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="cap-drawer">
        <div className="cap-drawer-header">
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <History size={15} style={{ color: "var(--rev-delta)", flexShrink: 0 }} />
              <h2 className="cap-drawer-title">Revision History</h2>
            </div>
            <span className="cap-drawer-subtitle">{capability.manifest.title}</span>
          </div>
          <button
            type="button"
            className="cap-drawer-close"
            onClick={onClose}
            aria-label="Close revision history"
          >
            <X size={16} />
          </button>
        </div>

        <div className="cap-drawer-body">
          {/* Accepted Root Card */}
          <article className={`rev-history-card ${isViewingAccepted ? "is-active" : ""}`}>
            <div className="rev-history-head">
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span className="cap-rev-dot accepted" />
                <strong style={{ fontSize: 13 }}>{acceptedLabel}</strong>
              </div>
              <span className="cap-pill sm cap-pill-emerald">Accepted</span>
            </div>
            {acceptedMeta?.summary && (
              <p className="cap-prose" style={{ fontSize: 12.5, margin: 0 }}>
                {acceptedMeta.summary}
              </p>
            )}
            <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11.5, color: "var(--text-muted)" }}>
              {acceptedMeta?.accepted_at && <span>Accepted {formatDateTime(acceptedMeta.accepted_at)}</span>}
              {!acceptedMeta && <span>Canonical baseline specification</span>}
            </div>
            <div className="rev-history-actions">
              {isViewingAccepted ? (
                <span className="badge" style={{ fontSize: 11 }}>Currently viewing</span>
              ) : (
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ fontSize: 11.5, padding: "4px 9px" }}
                  onClick={() => {
                    onSelectRevision(undefined, undefined);
                    onClose();
                  }}
                >
                  View Accepted
                </button>
              )}
            </div>
          </article>

          {/* Revision Snapshots */}
          {sortedRevisions.length === 0 ? (
            <div className="cap-drawer-empty" style={{ padding: "24px 12px" }}>
              <GitBranch size={18} style={{ color: "var(--text-faint)" }} />
              <p className="cap-prose-muted" style={{ fontSize: 13 }}>
                No proposed or archived revisions yet.
              </p>
            </div>
          ) : (
            sortedRevisions.map((rev) => {
              const isActive = activeRevId === rev.id;
              const issueHref = resolveIssueHref(space, rev.issue);
              const issueNum = parseIssueNumber(rev.issue);
              return (
                <article
                  key={rev.id}
                  className={`rev-history-card ${isActive ? "is-active" : ""}`}
                >
                  <div className="rev-history-head">
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <span className={`cap-rev-dot ${rev.status}`} />
                      <strong className="mono" style={{ fontSize: 12.5 }}>
                        {rev.seq ? `v${rev.seq} · ` : ""}
                        {rev.id}
                      </strong>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {rev.is_stale && (
                        <span className="cap-rev-stale-pill" title={`Based on ${rev.base_rev_id}, behind Accepted`}>
                          <AlertTriangle size={10} /> Stale
                        </span>
                      )}
                      <span className={`cap-pill sm ${statusPillClass(rev.status)}`}>
                        {statusPillLabel(rev.status)}
                      </span>
                    </div>
                  </div>

                  <p className="cap-prose" style={{ fontSize: 12.5, margin: 0 }}>
                    {rev.summary}
                  </p>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11.5, color: "var(--text-muted)" }}>
                    <span>By {rev.author}</span>
                    <span>·</span>
                    <span>{formatDateTime(rev.created_at)}</span>
                    {rev.changed_count !== undefined && rev.changed_count > 0 && (
                      <>
                        <span>·</span>
                        <span style={{ color: "var(--rev-delta-ink)", fontWeight: 600 }}>
                          {rev.changed_count} Δ
                        </span>
                      </>
                    )}
                    {issueHref && (
                      <a
                        href={issueHref}
                        target="_blank"
                        rel="noreferrer"
                        className="cap-link-inline"
                        style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
                      >
                        {issueNum ?? "Discussion"} <ExternalLink size={10} />
                      </a>
                    )}
                  </div>

                  {rev.decision_note && (
                    <div className="cap-drawer-amendment" style={{ fontSize: 12 }}>
                      <strong style={{ color: "var(--text)" }}>Decision note: </strong>
                      {rev.decision_note}
                    </div>
                  )}

                  <div className="rev-history-actions">
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ fontSize: 11.5, padding: "4px 9px" }}
                      onClick={() => {
                        onSelectRevision(rev.id, rev.status === "in_review" ? "base" : "off");
                        onClose();
                      }}
                    >
                      {isActive ? "Viewing" : "View Revision"}
                    </button>
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ fontSize: 11.5, padding: "4px 9px" }}
                      onClick={() => {
                        onSelectRevision(rev.id, rev.status === "in_review" ? "base" : "accepted");
                        onClose();
                      }}
                    >
                      <GitCompareArrows size={12} />
                      {rev.status === "in_review" ? "Compare vs Base" : "Compare vs Accepted"}
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
}
