import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  GitBranch,
  Layers,
  Send,
  Zap,
} from "lucide-react";
import { useState } from "react";
import type { HandlerDef, HandlerStep } from "../../../types";
import { collectTransitiveEffects, type ResolvedTarget } from "./model";

interface Props {
  steps: readonly HandlerStep[];
  citeBase?: string;
  onNavigate?: (id: string) => void;
  diffByStepId?: ReadonlyMap<string, "added" | "modified" | "removed">;
  resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget;
  proceduresById?: ReadonlyMap<string, HandlerDef>;
  highlightTargetOwner?: string | null;
  highlightStatus?: string | null;
  onSelectStatus?: (status: string) => void;
  topLevelOnly?: boolean;
  maxRows?: number;
  ordinalPrefix?: string;
  depth?: number;
}

function classifyStep(step: HandlerStep): {
  colorVar: string;
  kindLabel?: string;
  targetKind: ResolvedTarget["kind"];
  targetId?: string;
  isSideEffect: boolean;
  icon?: React.ReactNode;
} {
  if (step.call) {
    return { colorVar: "var(--step-call)", kindLabel: "CALL", targetKind: "call", targetId: step.call, isSideEffect: true, icon: <Zap size={10} /> };
  }
  if (step.unresolved_call) {
    return { colorVar: "var(--step-warn)", kindLabel: "UNRESOLVED", targetKind: "other", isSideEffect: true, icon: <Zap size={10} /> };
  }
  if (step.publish) {
    return { colorVar: "var(--step-publish)", kindLabel: "PUB", targetKind: "publish", targetId: step.publish, isSideEffect: true, icon: <Send size={10} /> };
  }
  if (step.write) {
    return { colorVar: "var(--step-write)", kindLabel: "WRITE", targetKind: "write", targetId: step.to ?? step.write, isSideEffect: true, icon: <Database size={10} /> };
  }
  if (step.read) {
    return { colorVar: "var(--step-read)", kindLabel: "READ", targetKind: "read", targetId: step.from ?? step.read, isSideEffect: true, icon: <Database size={10} /> };
  }
  if (step.run) {
    return { colorVar: "var(--accent)", kindLabel: "FLOW", targetKind: "procedure", targetId: step.run, isSideEffect: true, icon: <Layers size={10} /> };
  }
  if (step.return !== undefined) {
    const code = Number(step.return);
    const colorVar = code >= 400 ? "var(--step-fail)" : "var(--step-return)";
    return { colorVar, kindLabel: `RETURN ${step.return}`, targetKind: "other", isSideEffect: false, icon: <Check size={10} /> };
  }
  if (step.if) return { colorVar: "var(--step-control)", kindLabel: "IF", targetKind: "other", isSideEffect: false, icon: <GitBranch size={10} /> };
  if (step.try) return { colorVar: "var(--step-control)", kindLabel: "TRY", targetKind: "other", isSideEffect: false, icon: <GitBranch size={10} /> };
  if (step.parallel) return { colorVar: "var(--step-control)", kindLabel: "PARALLEL", targetKind: "other", isSideEffect: false, icon: <GitBranch size={10} /> };
  if (step.retry) return { colorVar: "var(--step-control)", kindLabel: "RETRY", targetKind: "other", isSideEffect: false, icon: <GitBranch size={10} /> };
  if (step.each) return { colorVar: "var(--step-control)", kindLabel: "EACH", targetKind: "other", isSideEffect: false };
  return { colorVar: "var(--step-control)", targetKind: "other", isSideEffect: false };
}

function StepRow({
  step,
  ordinal,
  isLast,
  citeBase,
  onNavigate,
  diffByStepId,
  resolveTarget,
  proceduresById,
  highlightTargetOwner,
  highlightStatus,
  onSelectStatus,
  topLevelOnly,
  depth,
}: {
  step: HandlerStep;
  ordinal: string;
  isLast: boolean;
  citeBase?: string;
  onNavigate?: (id: string) => void;
  diffByStepId?: ReadonlyMap<string, "added" | "modified" | "removed">;
  resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget;
  proceduresById?: ReadonlyMap<string, HandlerDef>;
  highlightTargetOwner?: string | null;
  highlightStatus?: string | null;
  onSelectStatus?: (status: string) => void;
  topLevelOnly?: boolean;
  depth: number;
}) {
  const matchedProc = step.run ? proceduresById?.get(step.run) : undefined;
  // Auto-expand small procedures (<= 4 steps) on full page; collapse in drawer or when large
  const [expandedProc, setExpandedProc] = useState(!topLevelOnly && Boolean(matchedProc && matchedProc.steps.length <= 4));
  const [copiedId, setCopiedId] = useState(false);

  const meta = classifyStep(step);
  const diff = diffByStepId?.get(step.id);

  const rawPrimaryId = step.call ?? step.publish ?? step.run ?? step.write ?? step.read;
  const resolved = rawPrimaryId ? resolveTarget(rawPrimaryId, meta.targetKind) : null;
  const storeTarget = step.to ?? step.from;
  const resolvedOwner =
    step.write || step.read
      ? (storeTarget ? storeTarget.replace(/^store:/, "") : resolved?.owner)
      : resolved?.owner;

  const matchesOwner =
    Boolean(highlightTargetOwner) &&
    Boolean(resolvedOwner) &&
    resolvedOwner === highlightTargetOwner;
  const matchesStatus =
    Boolean(highlightStatus) &&
    step.return !== undefined &&
    String(step.return) === highlightStatus;
  const isHighlighted = matchesOwner || matchesStatus;
  const isDimmed =
    (Boolean(highlightTargetOwner) && !matchesOwner && !matchedProc) ||
    (Boolean(highlightStatus) && !matchesStatus && !matchedProc);

  const procSummaryPills = matchedProc && proceduresById
    ? (() => {
        const fx = collectTransitiveEffects(matchedProc.steps, proceduresById);
        const parts: string[] = [`${matchedProc.steps.length} ${matchedProc.steps.length === 1 ? "step" : "steps"}`];
        if (fx.calls.length > 0) parts.push(`${fx.calls.length} call${fx.calls.length === 1 ? "" : "s"}`);
        if (fx.reads.length + fx.writes.length > 0) parts.push(`${fx.reads.length + fx.writes.length} DB`);
        if (fx.publishes.length > 0) parts.push(`${fx.publishes.length} pub`);
        return parts.join(" · ");
      })()
    : null;

  const hasSubBranches =
    !topLevelOnly &&
    Boolean(
      (step.then && step.then.length > 0) ||
        (step.else && step.else.length > 0) ||
        (step.steps && step.steps.length > 0) ||
        (step.try && step.try.length > 0) ||
        (step.catch && step.catch.length > 0) ||
        (step.finally && step.finally.length > 0) ||
        (step.parallel && step.parallel.length > 0) ||
        (step.retry?.exhausted && step.retry.exhausted.length > 0),
    );

  const primaryText =
    step.say ??
    (step.if ? `If ${step.if}` : step.each ? `For each ${step.each}` : step.return !== undefined ? `Return ${step.return}` : step.id);

  const citeText =
    step.cites && step.cites.length > 0
      ? `${citeBase ?? ""}${typeof step.cites[0] === "string" ? step.cites[0] : JSON.stringify(step.cites[0])}`
      : null;

  return (
    <div
      className={`ep-step-wrap ${isLast && !hasSubBranches && !(matchedProc && expandedProc) ? "is-last" : ""} ${isDimmed ? "is-dimmed" : ""}`}
      style={{ ["--step-color" as string]: meta.colorVar }}
    >
      {/* Left ordinal gutter */}
      <div className="ep-step-ord">{ordinal}</div>

      {/* Vertical connector & node */}
      <div className="ep-step-track">
        {meta.isSideEffect || meta.icon ? (
          <span className="ep-step-node-lg">{meta.icon}</span>
        ) : (
          <span className="ep-step-node-sm" />
        )}
      </div>

      {/* Step content */}
      <div style={{ minWidth: 0 }}>
        <div
          className={`ep-step-body ${isHighlighted ? "is-highlighted" : ""}`}
          style={
            diff === "added"
              ? { borderColor: "var(--emerald)", background: "var(--emerald-soft)" }
              : diff === "modified"
                ? { borderColor: "var(--amber)", background: "var(--amber-soft)" }
                : undefined
          }
        >
          {/* Line 1: Type badge + human action + hover copy/#id actions */}
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap", minWidth: 0, flex: 1 }}>
              {meta.kindLabel && (
                <span
                  className="ep-step-kind"
                  style={step.return !== undefined && onSelectStatus ? { cursor: "pointer" } : undefined}
                  onClick={() => {
                    if (step.return !== undefined && onSelectStatus) onSelectStatus(String(step.return));
                  }}
                >
                  {meta.kindLabel}
                </span>
              )}
              <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text)", lineHeight: 1.4 }}>
                {primaryText}
              </span>
              {diff && (
                <span className={`badge ${diff === "added" ? "emerald" : diff === "modified" ? "amber" : "rose"}`} style={{ fontSize: 9.5 }}>
                  {diff}
                </span>
              )}
            </div>

            <div className="ep-step-actions">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(`#${step.id}`).catch(() => {});
                  setCopiedId(true);
                  setTimeout(() => setCopiedId(false), 1200);
                }}
                title={`Copy step anchor #${step.id}`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: 5,
                  padding: "1px 5px",
                  color: "var(--text-faint)",
                  fontSize: 10,
                  cursor: "pointer",
                }}
              >
                <span className="mono">#{step.id}</span>
                {copiedId ? <Check size={9} color="var(--emerald)" /> : <Copy size={9} />}
              </button>
            </div>
          </div>

          {step.does && (
            <div
              style={{
                fontSize: 12,
                color: "var(--text-muted)",
                marginTop: 3,
                lineHeight: 1.45,
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
              }}
            >
              {step.does}
            </div>
          )}

          {/* Line 2: Human-readable target chip or inline procedure expander */}
          {resolved && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 5 }}>
              {matchedProc ? (
                <button
                  type="button"
                  className="ep-step-chip"
                  onClick={() => setExpandedProc((v) => !v)}
                  title={expandedProc ? "Collapse procedure steps" : "Expand procedure steps inline"}
                >
                  {expandedProc ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  <Layers size={11} style={{ color: "var(--accent)", flexShrink: 0 }} />
                  <span className="mono" style={{ fontWeight: 700 }}>{resolved.label}</span>
                  {procSummaryPills && (
                    <span style={{ color: "var(--text-faint)", fontSize: 11 }}>{procSummaryPills}</span>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  className="ep-step-chip"
                  onClick={() => onNavigate && rawPrimaryId && onNavigate(meta.targetId ?? rawPrimaryId)}
                  title={rawPrimaryId}
                >
                  <span style={{ fontWeight: 700, color: meta.colorVar, flexShrink: 0 }}>{resolvedOwner}</span>
                  <span style={{ color: "var(--text-faint)" }}>·</span>
                  <span
                    className="mono"
                    style={{
                      color: "var(--text-muted)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {resolved.label}
                  </span>
                  {onNavigate && <ArrowUpRight size={11} color="var(--text-faint)" style={{ flexShrink: 0 }} />}
                </button>
              )}
              {citeText && (
                <span className="mono" style={{ fontSize: 10.5, color: "var(--text-faint)" }}>
                  {citeText}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Inline expanded procedure band (Datadog Trace style) */}
        {matchedProc && expandedProc && !topLevelOnly && depth < 3 && (
          <div className="ep-proc-band">
            <ExecutionSpine
              steps={matchedProc.steps}
              citeBase={matchedProc.cite_base}
              onNavigate={onNavigate}
              diffByStepId={diffByStepId}
              resolveTarget={resolveTarget}
              proceduresById={proceduresById}
              highlightTargetOwner={highlightTargetOwner}
              highlightStatus={highlightStatus}
              onSelectStatus={onSelectStatus}
              ordinalPrefix={`${ordinal}.`}
              depth={depth + 1}
            />
          </div>
        )}

        {/* Control-flow sub-branches */}
        {hasSubBranches && (
          <div style={{ marginTop: 4 }}>
            {step.then && step.then.length > 0 && (
              <div className="ep-branch-box">
                <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", paddingLeft: 6, marginBottom: 4, letterSpacing: "0.05em" }}>
                  THEN
                </div>
                <ExecutionSpine
                  steps={step.then}
                  citeBase={citeBase}
                  onNavigate={onNavigate}
                  diffByStepId={diffByStepId}
                  resolveTarget={resolveTarget}
                  proceduresById={proceduresById}
                  highlightTargetOwner={highlightTargetOwner}
                  highlightStatus={highlightStatus}
                  onSelectStatus={onSelectStatus}
                  ordinalPrefix={`${ordinal}.`}
                  depth={depth + 1}
                />
              </div>
            )}
            {step.else && step.else.length > 0 && (
              <div className="ep-branch-box is-muted">
                <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", paddingLeft: 6, marginBottom: 4, letterSpacing: "0.05em" }}>
                  ELSE
                </div>
                <ExecutionSpine
                  steps={step.else}
                  citeBase={citeBase}
                  onNavigate={onNavigate}
                  diffByStepId={diffByStepId}
                  resolveTarget={resolveTarget}
                  proceduresById={proceduresById}
                  highlightTargetOwner={highlightTargetOwner}
                  highlightStatus={highlightStatus}
                  onSelectStatus={onSelectStatus}
                  ordinalPrefix={`${ordinal}.`}
                  depth={depth + 1}
                />
              </div>
            )}
            {step.steps && step.steps.length > 0 && (
              <div className="ep-branch-box">
                {step.each && (
                  <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", paddingLeft: 6, marginBottom: 4 }}>
                    FOR EACH {step.each}
                  </div>
                )}
                <ExecutionSpine
                  steps={step.steps}
                  citeBase={citeBase}
                  onNavigate={onNavigate}
                  diffByStepId={diffByStepId}
                  resolveTarget={resolveTarget}
                  proceduresById={proceduresById}
                  highlightTargetOwner={highlightTargetOwner}
                  highlightStatus={highlightStatus}
                  onSelectStatus={onSelectStatus}
                  ordinalPrefix={`${ordinal}.`}
                  depth={depth + 1}
                />
              </div>
            )}
            {step.try && step.try.length > 0 && (
              <div className="ep-branch-box">
                <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", paddingLeft: 6, marginBottom: 4 }}>TRY</div>
                <ExecutionSpine
                  steps={step.try}
                  citeBase={citeBase}
                  onNavigate={onNavigate}
                  diffByStepId={diffByStepId}
                  resolveTarget={resolveTarget}
                  proceduresById={proceduresById}
                  highlightTargetOwner={highlightTargetOwner}
                  highlightStatus={highlightStatus}
                  onSelectStatus={onSelectStatus}
                  ordinalPrefix={`${ordinal}.`}
                  depth={depth + 1}
                />
              </div>
            )}
            {step.catch && step.catch.length > 0 && (
              <div className="ep-branch-box is-fail">
                <div style={{ fontSize: 10, fontWeight: 700, color: "var(--step-fail)", paddingLeft: 6, marginBottom: 4 }}>CATCH</div>
                <ExecutionSpine
                  steps={step.catch}
                  citeBase={citeBase}
                  onNavigate={onNavigate}
                  diffByStepId={diffByStepId}
                  resolveTarget={resolveTarget}
                  proceduresById={proceduresById}
                  highlightTargetOwner={highlightTargetOwner}
                  highlightStatus={highlightStatus}
                  onSelectStatus={onSelectStatus}
                  ordinalPrefix={`${ordinal}.`}
                  depth={depth + 1}
                />
              </div>
            )}
            {step.finally && step.finally.length > 0 && (
              <div className="ep-branch-box">
                <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", paddingLeft: 6, marginBottom: 4 }}>FINALLY</div>
                <ExecutionSpine
                  steps={step.finally}
                  citeBase={citeBase}
                  onNavigate={onNavigate}
                  diffByStepId={diffByStepId}
                  resolveTarget={resolveTarget}
                  proceduresById={proceduresById}
                  highlightTargetOwner={highlightTargetOwner}
                  highlightStatus={highlightStatus}
                  onSelectStatus={onSelectStatus}
                  ordinalPrefix={`${ordinal}.`}
                  depth={depth + 1}
                />
              </div>
            )}
            {step.parallel && step.parallel.length > 0 && (
              <div className="ep-branch-box">
                {step.parallel.map((lane, lIdx) => (
                  <div key={lIdx} style={{ marginBottom: 6 }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: "var(--accent)", paddingLeft: 6, marginBottom: 4 }}>
                      LANE {lane.lane ?? lIdx + 1}
                    </div>
                    <ExecutionSpine
                      steps={lane.steps}
                      citeBase={citeBase}
                      onNavigate={onNavigate}
                      diffByStepId={diffByStepId}
                      resolveTarget={resolveTarget}
                      proceduresById={proceduresById}
                      highlightTargetOwner={highlightTargetOwner}
                      highlightStatus={highlightStatus}
                      onSelectStatus={onSelectStatus}
                      ordinalPrefix={`${ordinal}.${lIdx + 1}.`}
                      depth={depth + 1}
                    />
                  </div>
                ))}
              </div>
            )}
            {step.retry?.exhausted && step.retry.exhausted.length > 0 && (
              <div className="ep-branch-box is-fail">
                <div style={{ fontSize: 10, fontWeight: 700, color: "var(--step-fail)", paddingLeft: 6, marginBottom: 4 }}>
                  RETRY EXHAUSTED{step.retry.times ? ` (${step.retry.times}x)` : ""}
                </div>
                <ExecutionSpine
                  steps={step.retry.exhausted}
                  citeBase={citeBase}
                  onNavigate={onNavigate}
                  diffByStepId={diffByStepId}
                  resolveTarget={resolveTarget}
                  proceduresById={proceduresById}
                  highlightTargetOwner={highlightTargetOwner}
                  highlightStatus={highlightStatus}
                  onSelectStatus={onSelectStatus}
                  ordinalPrefix={`${ordinal}.`}
                  depth={depth + 1}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function ExecutionSpine({
  steps,
  citeBase,
  onNavigate,
  diffByStepId,
  resolveTarget,
  proceduresById,
  highlightTargetOwner,
  highlightStatus,
  onSelectStatus,
  topLevelOnly = false,
  maxRows,
  ordinalPrefix = "",
  depth = 0,
}: Props) {
  const visible = maxRows && steps.length > maxRows ? steps.slice(0, maxRows) : steps;
  const hiddenCount = steps.length - visible.length;

  return (
    <div className="ep-spine">
      {visible.map((step, idx) => (
        <StepRow
          key={`${step.id}-${idx}`}
          step={step}
          ordinal={`${ordinalPrefix}${idx + 1}`}
          isLast={idx === visible.length - 1 && hiddenCount === 0}
          citeBase={citeBase}
          onNavigate={onNavigate}
          diffByStepId={diffByStepId}
          resolveTarget={resolveTarget}
          proceduresById={proceduresById}
          highlightTargetOwner={highlightTargetOwner}
          highlightStatus={highlightStatus}
          onSelectStatus={onSelectStatus}
          topLevelOnly={topLevelOnly}
          depth={depth}
        />
      ))}
      {hiddenCount > 0 && (
        <div style={{ paddingLeft: 52, fontSize: 11.5, color: "var(--text-faint)", fontStyle: "italic" }}>
          +{hiddenCount} more {hiddenCount === 1 ? "step" : "steps"} in full explorer
        </div>
      )}
    </div>
  );
}
