import { GitCompareArrows, ShieldAlert } from "lucide-react";
import type {
  CapabilitySemanticDiff,
  CapabilityTabId,
  LoadedCapabilityPayload,
  SemanticDeltaKind,
  SpacePayload,
} from "../../types";

export function revDeltaLabel(kind: SemanticDeltaKind): string {
  switch (kind) {
    case "added":
      return "Rev Δ · New";
    case "modified":
      return "Rev Δ · Modified";
    case "removed":
      return "Rev Δ · Dropped";
  }
}

export function RevDeltaPill({
  kind,
  label,
  title,
}: {
  readonly kind: SemanticDeltaKind;
  readonly label?: string;
  readonly title?: string;
}) {
  return (
    <span className={`rev-delta-pill ${kind}`} title={title ?? revDeltaLabel(kind)}>
      {label ?? revDeltaLabel(kind)}
    </span>
  );
}

export function RevWasNow({
  label,
  from,
  to,
}: {
  readonly label?: string;
  readonly from?: string | number;
  readonly to?: string | number;
}) {
  return (
    <span className="rev-was-now">
      {label && <span>{label}:</span>}
      {from !== undefined && from !== "" && <span className="rev-was">{String(from)}</span>}
      <span className="rev-arrow">→</span>
      <span>{to !== undefined && to !== "" ? String(to) : "none"}</span>
    </span>
  );
}

export function countTabChanges(tab: CapabilityTabId, diff: CapabilitySemanticDiff | undefined): number {
  if (!diff) return 0;
  switch (tab) {
    case "brief":
      return (
        diff.brief.field_deltas.length +
        diff.brief.list_deltas.reduce((n, d) => n + d.added.length + d.removed.length, 0) +
        diff.brief.decisions.length +
        diff.brief.questions.length
      );
    case "walkthroughs":
      return diff.walkthroughs.walkthroughs.length;
    case "design":
      return diff.design.screens.length + diff.design.interfaces.length;
    case "system":
      return (
        diff.system.components.length +
        diff.system.domain_concepts.length +
        diff.system.at_rest.length +
        diff.system.caches.length +
        diff.system.in_motion.length +
        diff.system.rules.length
      );
    case "delivery":
      return (
        diff.delivery.changes.length +
        diff.delivery.milestones.length +
        diff.delivery.production_rollout.length
      );
    case "proof":
      return (
        diff.proof.service_tests.length +
        diff.proof.contract_tests.length +
        diff.proof.end_to_end_tests.length +
        diff.proof.slos.length
      );
  }
}

export function RevTabSummaryStrip({
  tab,
  diff,
  againstLabel,
  summaryParts,
}: {
  readonly tab: CapabilityTabId;
  readonly diff?: CapabilitySemanticDiff;
  readonly againstLabel?: string;
  readonly summaryParts?: readonly string[];
}) {
  if (!diff) return null;
  const count = countTabChanges(tab, diff);
  const showSecurity =
    diff.summary.security_alerts.length > 0 && (tab === "system" || tab === "design" || tab === "brief");

  if (count === 0 && !showSecurity) return null;

  return (
    <div className="rev-summary-stack">
      {showSecurity && (
        <div className="rev-security-alert" role="alert">
          <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <div>
            <strong>Security &amp; Privacy Boundary Alert ({diff.summary.security_alerts.length})</strong>
            <ul>
              {diff.summary.security_alerts.map((alert, idx) => (
                <li key={idx}>{alert}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {count > 0 && (
        <div className="rev-summary-strip" role="note">
          <div className="rev-summary-strip-left">
            <GitCompareArrows size={14} style={{ flexShrink: 0 }} />
            <strong>Changed in this Revision</strong>
            <span>
              {count} {count === 1 ? "change" : "changes"} vs {againstLabel ?? "Base"}
            </span>
            {summaryParts && summaryParts.length > 0 && (
              <span style={{ opacity: 0.85 }}>· {summaryParts.join(" · ")}</span>
            )}
          </div>
          {diff.summary.disposition_changed && (
            <RevWasNow
              label="Disposition"
              from={diff.summary.disposition_changed.from}
              to={diff.summary.disposition_changed.to}
            />
          )}
          {diff.summary.posture_changed && (
            <RevWasNow
              label="Posture"
              from={diff.summary.posture_changed.from}
              to={diff.summary.posture_changed.to}
            />
          )}
        </div>
      )}
    </div>
  );
}

export function parseIssueNumber(issue?: string): string | null {
  if (!issue) return null;
  const m = issue.match(/(?:\/issues\/|#)(\d+)\b/);
  return m ? `#${m[1]}` : null;
}

export function resolveIssueHref(space: SpacePayload, issue?: string): string | null {
  if (!issue) return null;
  const trimmed = issue.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const numMatch = trimmed.match(/^#?(\d+)$/);
  if (numMatch) {
    const base =
      space.github?.issues_url?.replace(/\/+$/, "") ??
      (space.github?.repo ? `https://github.com/${space.github.repo}/issues` : null);
    if (base) return `${base}/${numMatch[1]}`;
  }
  return null;
}

export function buildGitHubFeedbackUrl(
  space: SpacePayload,
  capability: LoadedCapabilityPayload,
  activeTab: string,
  activeRevId?: string,
): string | null {
  const issuesBase =
    space.github?.issues_url?.replace(/\/+$/, "") ??
    (space.github?.repo ? `https://github.com/${space.github.repo}/issues` : null);
  if (!issuesBase) return null;

  const title = `[Capability: ${capability.manifest.title}] `;
  const revLine = activeRevId ?? capability.revision?.id ?? "accepted";
  const lines = [
    `**Capability:** \`${capability.id}\` (${capability.manifest.title})`,
    `**Section:** \`${activeTab}\``,
    `**Revision:** \`${revLine}\``,
  ];

  // Canonical link using space.github.ui_url if configured; NEVER leak localhost/127.0.0.1
  const uiUrl = space.github?.ui_url?.trim();
  if (uiUrl && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\b/i.test(uiUrl)) {
    const cleanUi = uiUrl.replace(/\/+$/, "");
    const pathPart = `/w/${encodeURIComponent(space.workspace.id)}${space.project_id ? `/p/${encodeURIComponent(space.project_id)}` : ""}/capabilities/${encodeURIComponent(capability.slug)}`;
    const qs = new URLSearchParams();
    if (activeTab && activeTab !== "brief") qs.set("tab", activeTab);
    if (activeRevId) qs.set("rev", activeRevId);
    const q = qs.toString();
    lines.push(`**Link:** ${cleanUi}${pathPart}${q ? `?${q}` : ""}`);
  }

  lines.push("", "### Feedback", "");

  const params = new URLSearchParams({
    title,
    body: lines.join("\n"),
  });
  return `${issuesBase}/new?${params.toString()}`;
}
