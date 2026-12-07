import { MessageSquare, X } from "lucide-react";
import { useEffect, useMemo } from "react";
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
  readonly onRefresh?: () => void;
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
}: ReviewNotesDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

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

  if (!open || reviews.length === 0) return null;

  const subjectTitle =
    capability?.manifest.title ?? initiative?.manifest.title ?? "Capability";

  return (
    <div
      className="cap-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Archived Review Notes"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="cap-drawer">
        <div className="cap-drawer-header">
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <MessageSquare size={15} style={{ color: "var(--accent)", flexShrink: 0 }} />
              <h2 className="cap-drawer-title">Archived Notes</h2>
              <span className="cap-notes-count">{reviews.length}</span>
            </div>
            <span className="cap-drawer-subtitle">{subjectTitle} · Read-only</span>
          </div>
          <button
            type="button"
            className="cap-drawer-close"
            onClick={onClose}
            aria-label="Close archived notes drawer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="cap-drawer-body">
          {reviews.map(({ note, cap }) => (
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
          ))}
        </div>
      </aside>
    </div>
  );
}
