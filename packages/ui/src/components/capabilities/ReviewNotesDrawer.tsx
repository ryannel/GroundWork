import { MessageSquare, Send, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { IS_STATIC_DEMO, postCapabilityReview } from "../../api";
import type {
  ChangeRequestFile,
  LoadedCapabilityPayload,
  LoadedInitiativePayload,
  SpacePayload,
} from "../../types";
import { humanizeId, renderInlineText, resolveEntityMeta } from "./humanize";

export interface ReviewNotesDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly space: SpacePayload;
  readonly capability?: LoadedCapabilityPayload;
  readonly initiative?: LoadedInitiativePayload;
  readonly initiativeCapabilities?: readonly LoadedCapabilityPayload[];
  readonly onRefresh: () => void;
}

function formatDate(raw: string): string {
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return raw;
  return new Date(parsed).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function authorInitials(author: string): string {
  const cleaned = author.trim();
  if (!cleaned) return "R";
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

function resolveRefLabel(
  space: SpacePayload,
  capability: LoadedCapabilityPayload,
  ref: string,
): string {
  if (ref === capability.id || ref === capability.slug) {
    return capability.manifest.title;
  }
  const change = capability.delivery?.changes.find((c) => c.id === ref);
  if (change) return change.title;
  const dec =
    capability.manifest.decisions?.find((d) => d.id === ref) ??
    capability.inherited_decisions.find((d) => d.id === ref);
  if (dec) return dec.title;
  const wt =
    capability.walkthroughs?.walkthroughs.find((w) => w.id === ref) ??
    capability.manifest.walkthroughs?.find((w) => w.id === ref);
  if (wt) return wt.title;
  const meta = resolveEntityMeta(space, capability, ref);
  return meta.name || humanizeId(ref);
}

export function ReviewNotesDrawer({
  open,
  onClose,
  space,
  capability,
  initiative,
  initiativeCapabilities = [],
  onRefresh,
}: ReviewNotesDrawerProps) {
  const [author, setAuthor] = useState("");
  const [kind, setKind] = useState<"note" | "change_request">("note");
  const [body, setBody] = useState("");
  const [proposedAmendment, setProposedAmendment] = useState("");
  const [selectedCapSlug, setSelectedCapSlug] = useState<string>(
    capability?.slug ?? initiativeCapabilities[0]?.slug ?? "",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedCapSlug(capability?.slug ?? initiativeCapabilities[0]?.slug ?? "");
  }, [capability?.slug, initiative?.id, initiativeCapabilities]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const targetCapability = useMemo(
    () =>
      capability ??
      initiativeCapabilities.find((c) => c.slug === selectedCapSlug) ??
      initiativeCapabilities[0],
    [capability, initiativeCapabilities, selectedCapSlug],
  );

  const reviews = useMemo<
    readonly { readonly note: ChangeRequestFile; readonly cap: LoadedCapabilityPayload }[]
  >(() => {
    if (capability) {
      return (capability.reviews ?? []).map((note) => ({ note, cap: capability }));
    }
    return initiativeCapabilities.flatMap((cap) =>
      (cap.reviews ?? []).map((note) => ({ note, cap })),
    );
  }, [capability, initiativeCapabilities]);

  if (!open) return null;

  const subjectTitle =
    capability?.manifest.title ?? initiative?.manifest.title ?? "Capability";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedBody = body.trim();
    if (!trimmedBody) {
      setError("Please enter your feedback or note.");
      return;
    }
    if (!targetCapability) {
      setError("Select a capability to attach this note to.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await postCapabilityReview({
        workspace: space.workspace.id,
        ...(space.project_id ? { project: space.project_id } : {}),
        capability_slug: targetCapability.slug,
        target_id: initiative && !capability ? initiative.id : targetCapability.id,
        author: author.trim() || "Reviewer",
        body: trimmedBody,
        kind,
        ...(kind === "change_request" && proposedAmendment.trim()
          ? { proposed_amendment: proposedAmendment.trim() }
          : {}),
      });
      setBody("");
      setProposedAmendment("");
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save note.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="cap-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Feedback and Notes"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="cap-drawer">
        <div className="cap-drawer-header">
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <MessageSquare size={15} style={{ color: "var(--accent)", flexShrink: 0 }} />
              <h2 className="cap-drawer-title">Feedback &amp; Notes</h2>
              {reviews.length > 0 && (
                <span className="cap-notes-count">{reviews.length}</span>
              )}
            </div>
            <span className="cap-drawer-subtitle">{subjectTitle}</span>
          </div>
          <button
            type="button"
            className="cap-drawer-close"
            onClick={onClose}
            aria-label="Close feedback drawer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="cap-drawer-body">
          {reviews.length === 0 ? (
            <div className="cap-drawer-empty">
              <span className="cap-drawer-empty-icon" aria-hidden="true">
                <MessageSquare size={16} />
              </span>
              <p className="cap-prose-muted" style={{ fontSize: 13.5, maxWidth: 320 }}>
                No feedback or change requests recorded for{" "}
                <strong style={{ color: "var(--text)" }}>
                  {subjectTitle}
                </strong>{" "}
                yet.
              </p>
              <p className="cap-prose-muted" style={{ fontSize: 12, maxWidth: 320, marginTop: 4 }}>
                Saved to this workspace&apos;s{" "}
                <code style={{ fontFamily: "var(--mono)", fontSize: "0.9em" }}>reviews/</code>{" "}
                files in Git so teammates and coding agents see your feedback.
              </p>
            </div>
          ) : (
            reviews.map(({ note, cap }) => (
              <article key={`${cap.id}-${note.id}`} className="cap-drawer-note">
                <div className="cap-drawer-note-head">
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="cap-drawer-avatar" aria-hidden="true">
                      {authorInitials(note.author)}
                    </span>
                    <span className="cap-drawer-note-author">{note.author}</span>
                    <span className="cap-drawer-note-date">
                      {formatDate(note.created_at)}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {note.kind === "change_request" && (
                      <span className="cap-pill sm cap-pill-amber">
                        Change Request
                      </span>
                    )}
                    <span
                      className={`cap-pill sm ${
                        note.status === "resolved"
                          ? "cap-pill-emerald"
                          : "cap-pill-neutral"
                      }`}
                    >
                      <span className="cap-pill-dot" aria-hidden="true" />
                      {note.status === "resolved" ? "Resolved" : "Open"}
                    </span>
                  </div>
                </div>

                {!capability && (
                  <div style={{ fontSize: 11.5, color: "var(--text-faint)" }}>
                    On <strong style={{ color: "var(--text-muted)" }}>{cap.manifest.title}</strong>
                  </div>
                )}

                <p className="cap-prose" style={{ fontSize: 13.5 }}>
                  {renderInlineText(note.body)}
                </p>

                {note.proposed_amendment && (
                  <div className="cap-drawer-amendment">
                    <strong style={{ color: "var(--text)" }}>
                      Proposed update:{" "}
                    </strong>
                    {renderInlineText(note.proposed_amendment)}
                  </div>
                )}

                {note.affects && note.affects.length > 0 && (
                  <div className="cap-chip-row">
                    <span className="cap-chip-label">Touches</span>
                    {note.affects.map((ref) => (
                      <span key={ref} className="cap-entity-chip static">
                        {resolveRefLabel(space, cap, ref)}
                      </span>
                    ))}
                  </div>
                )}
              </article>
            ))
          )}
        </div>

        <form className="cap-drawer-form" onSubmit={handleSubmit}>
          {IS_STATIC_DEMO ? (
            <p className="cap-prose-muted" style={{ fontSize: 12.5 }}>
              Posting new notes is available when running Groundwork locally.
            </p>
          ) : (
            <>
              {!capability && initiativeCapabilities.length > 1 && (
                <select
                  className="cap-input"
                  aria-label="Capability to attach note to"
                  value={selectedCapSlug}
                  onChange={(e) => setSelectedCapSlug(e.target.value)}
                  disabled={submitting}
                >
                  {initiativeCapabilities.map((c) => (
                    <option key={c.slug} value={c.slug}>
                      Attach to: {c.manifest.title}
                    </option>
                  ))}
                </select>
              )}

              <div className="cap-drawer-row">
                <input
                  type="text"
                  className="cap-input"
                  placeholder="Your name (optional)"
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  disabled={submitting}
                />
                <select
                  className="cap-input"
                  style={{ width: 165, flexShrink: 0 }}
                  aria-label="Feedback kind"
                  value={kind}
                  onChange={(e) =>
                    setKind(e.target.value as "note" | "change_request")
                  }
                  disabled={submitting}
                >
                  <option value="note">Review Note</option>
                  <option value="change_request">Change Request</option>
                </select>
              </div>

              <textarea
                className="cap-textarea"
                placeholder={
                  kind === "change_request"
                    ? "Describe what needs to change and why…"
                    : "Share a comment, question, or observation…"
                }
                value={body}
                onChange={(e) => setBody(e.target.value)}
                disabled={submitting}
              />

              {kind === "change_request" && (
                <input
                  type="text"
                  className="cap-input"
                  placeholder="Proposed amendment summary (optional)"
                  value={proposedAmendment}
                  onChange={(e) => setProposedAmendment(e.target.value)}
                  disabled={submitting}
                />
              )}

              {error && <div className="cap-form-error">{error}</div>}

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 11, color: "var(--text-faint)" }}>
                  Saved to <code style={{ fontFamily: "var(--mono)" }}>reviews/</code> in Git
                </span>
                <button
                  type="submit"
                  className="primary-btn"
                  disabled={submitting || !body.trim() || !targetCapability}
                >
                  <Send size={13} />
                  {submitting ? "Saving…" : "Add Feedback"}
                </button>
              </div>
            </>
          )}
        </form>
      </aside>
    </div>
  );
}
