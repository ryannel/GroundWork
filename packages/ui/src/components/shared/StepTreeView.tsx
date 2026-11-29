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
import type { HandlerDef, HandlerStep } from "../../types";

export interface ResolvedTarget {
  readonly id: string;
  readonly owner: string;
  readonly label: string;
  readonly kind: "call" | "read" | "write" | "publish" | "procedure" | "other";
}

interface Props {
  steps: readonly HandlerStep[];
  citeBase?: string;
  onNavigate?: (id: string) => void;
  diffByStepId?: ReadonlyMap<string, "added" | "modified" | "removed">;
  resolveTarget?: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget;
  proceduresById?: ReadonlyMap<string, HandlerDef>;
  highlightTargetOwner?: string | null;
  depth?: number;
}

function defaultResolve(id: string, kind: ResolvedTarget["kind"]): ResolvedTarget {
  const withoutPrefix = id.replace(/^(endpoint|schema|store|message|topic|procedure|handler):/, "");
  const parts = withoutPrefix.split("/");
  const owner = parts.length > 1 ? parts[0]! : withoutPrefix;
  const label = parts.length > 1 ? parts.slice(1).join("/") : withoutPrefix;
  return { id, owner, label, kind };
}

function stepMeta(step: HandlerStep): {
  color: string;
  kindLabel: string;
  targetKind: ResolvedTarget["kind"];
  targetId?: string;
  icon: React.ReactNode;
} {
  if (step.call) {
    return { color: "#6366f1", kindLabel: "CALL", targetKind: "call", targetId: step.call, icon: <Zap size={11} /> };
  }
  if (step.unresolved_call) {
    return { color: "#f59e0b", kindLabel: "UNRESOLVED", targetKind: "other", icon: <Zap size={11} /> };
  }
  if (step.publish) {
    return { color: "#a855f7", kindLabel: "PUBLISH", targetKind: "publish", targetId: step.publish, icon: <Send size={11} /> };
  }
  if (step.write) {
    return { color: "#14b8a6", kindLabel: "WRITE", targetKind: "write", targetId: step.to ?? step.write, icon: <Database size={11} /> };
  }
  if (step.read) {
    return { color: "#06b6d4", kindLabel: "READ", targetKind: "read", targetId: step.from ?? step.read, icon: <Database size={11} /> };
  }
  if (step.run) {
    return { color: "#818cf8", kindLabel: "FLOW", targetKind: "procedure", targetId: step.run, icon: <Layers size={11} /> };
  }
  if (step.return !== undefined) {
    return { color: "#10b981", kindLabel: `RETURN ${step.return}`, targetKind: "other", icon: <Check size={11} /> };
  }
  if (step.if) {
    return { color: "#f59e0b", kindLabel: "IF", targetKind: "other", icon: <GitBranch size={11} /> };
  }
  if (step.try) {
    return { color: "#f59e0b", kindLabel: "TRY", targetKind: "other", icon: <GitBranch size={11} /> };
  }
  if (step.parallel) {
    return { color: "#6366f1", kindLabel: "PARALLEL", targetKind: "other", icon: <GitBranch size={11} /> };
  }
  if (step.retry) {
    return { color: "#f59e0b", kindLabel: "RETRY", targetKind: "other", icon: <GitBranch size={11} /> };
  }
  if (step.each) {
    return { color: "#64748b", kindLabel: "EACH", targetKind: "other", icon: <GitBranch size={11} /> };
  }
  return { color: "#64748b", kindLabel: "STEP", targetKind: "other", icon: <GitBranch size={11} /> };
}

function StepRow({
  step,
  isLast,
  citeBase,
  onNavigate,
  diffByStepId,
  resolveTarget,
  proceduresById,
  highlightTargetOwner,
  depth = 0,
}: {
  step: HandlerStep;
  isLast: boolean;
  citeBase?: string;
  onNavigate?: (id: string) => void;
  diffByStepId?: ReadonlyMap<string, "added" | "modified" | "removed">;
  resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget;
  proceduresById?: ReadonlyMap<string, HandlerDef>;
  highlightTargetOwner?: string | null;
  depth: number;
}) {
  const [expandedDetail, setExpandedDetail] = useState(false);
  const [expandedProc, setExpandedProc] = useState(true);
  const [copiedId, setCopiedId] = useState(false);

  const meta = stepMeta(step);
  const diff = diffByStepId?.get(step.id);

  // Resolve human-readable target
  const rawPrimaryId = step.call ?? step.publish ?? step.run ?? step.write ?? step.read;
  const resolved = rawPrimaryId ? resolveTarget(rawPrimaryId, meta.targetKind) : null;
  const storeTarget = step.to ?? step.from;
  const resolvedOwner =
    step.write || step.read
      ? (storeTarget ? storeTarget.replace(/^store:/, "") : resolved?.owner)
      : resolved?.owner;

  const matchedProc = step.run ? proceduresById?.get(step.run) : undefined;
  const isHighlighted =
    Boolean(highlightTargetOwner) &&
    Boolean(resolvedOwner) &&
    resolvedOwner === highlightTargetOwner;
  const isDimmed =
    Boolean(highlightTargetOwner) &&
    !isHighlighted &&
    !matchedProc;

  const hasSubBranches = Boolean(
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
      style={{
        position: "relative",
        paddingLeft: 22,
        paddingBottom: isLast ? 2 : 10,
        opacity: isDimmed ? 0.35 : 1,
        transition: "opacity 120ms ease",
      }}
    >
      {/* Vertical spine connector */}
      {!isLast && (
        <span
          aria-hidden
          style={{
            position: "absolute",
            left: 7,
            top: 16,
            bottom: 0,
            width: 2,
            background: "var(--border-strong, rgba(148,163,184,0.22))",
            borderRadius: 1,
          }}
        />
      )}

      {/* Colored timeline node dot */}
      <span
        aria-hidden
        style={{
          position: "absolute",
          left: 1,
          top: 5,
          width: 14,
          height: 14,
          borderRadius: "50%",
          background: "var(--surface)",
          border: `2px solid ${meta.color}`,
          display: "grid",
          placeItems: "center",
          color: meta.color,
          boxShadow: isHighlighted ? `0 0 0 3px ${meta.color}33` : undefined,
        }}
      >
        <span style={{ width: 5, height: 5, borderRadius: "50%", background: meta.color }} />
      </span>

      {/* Compact step body */}
      <div
        onClick={() => setExpandedDetail((v) => !v)}
        style={{
          padding: "5px 8px",
          borderRadius: 8,
          cursor: "pointer",
          background: isHighlighted
            ? `${meta.color}18`
            : diff === "added"
              ? "var(--emerald-soft)"
              : diff === "modified"
                ? "var(--amber-soft)"
                : expandedDetail
                  ? "rgba(148,163,184,0.08)"
                  : "transparent",
          border: isHighlighted
            ? `1px solid ${meta.color}66`
            : diff === "added"
              ? "1px solid var(--emerald)"
              : diff === "modified"
                ? "1px solid var(--amber)"
                : "1px solid transparent",
          transition: "background 120ms ease",
        }}
      >
        {/* Row 1: Action label + subtle diff badge */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 6 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)", lineHeight: 1.35, minWidth: 0, flex: 1 }}>
            {primaryText}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0, marginTop: 1 }}>
            {diff && (
              <span className={`badge ${diff === "added" ? "emerald" : diff === "modified" ? "amber" : "rose"}`} style={{ fontSize: 9.5 }}>
                {diff}
              </span>
            )}
            {step.return !== undefined && (
              <span className="badge emerald" style={{ fontSize: 10, padding: "1px 6px" }}>
                {step.return}
              </span>
            )}
          </div>
        </div>

        {/* Row 2: Compact human-readable target chip (service · route / store · table / inline procedure toggle) */}
        {resolved && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
            {matchedProc ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setExpandedProc((v) => !v);
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "2px 7px",
                  borderRadius: 6,
                  border: `1px solid ${meta.color}44`,
                  background: `${meta.color}14`,
                  color: "var(--text)",
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {expandedProc ? <ChevronDown size={11} color={meta.color} /> : <ChevronRight size={11} color={meta.color} />}
                <Layers size={11} color={meta.color} />
                <span className="mono">{resolved.label}</span>
                <span style={{ color: "var(--text-faint)", fontWeight: 500 }}>
                  ({matchedProc.steps.length} {matchedProc.steps.length === 1 ? "step" : "steps"})
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (onNavigate && rawPrimaryId) onNavigate(meta.targetId ?? rawPrimaryId);
                }}
                title={`Jump to ${rawPrimaryId}`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "2px 7px",
                  borderRadius: 6,
                  border: `1px solid ${meta.color}40`,
                  background: `${meta.color}12`,
                  color: "var(--text)",
                  fontSize: 11,
                  cursor: onNavigate ? "pointer" : "default",
                  maxWidth: "100%",
                }}
              >
                <span style={{ color: meta.color, display: "inline-flex", flexShrink: 0 }}>{meta.icon}</span>
                <span style={{ fontWeight: 700, color: meta.color, flexShrink: 0 }}>{resolvedOwner}</span>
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
                {onNavigate && <ArrowUpRight size={10} color="var(--text-faint)" style={{ flexShrink: 0 }} />}
              </button>
            )}
          </div>
        )}

        {/* Progressive disclosure: click row to inspect #step-id, source citation, notes, raw canonical ID */}
        {expandedDetail && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              marginTop: 7,
              paddingTop: 6,
              borderTop: "1px dashed var(--border)",
              display: "flex",
              flexDirection: "column",
              gap: 4,
              fontSize: 11,
              color: "var(--text-muted)",
            }}
          >
            {step.does && <div style={{ lineHeight: 1.45 }}>{step.does}</div>}
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(`#${step.id}`).catch(() => {});
                  setCopiedId(true);
                  setTimeout(() => setCopiedId(false), 1200);
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: 5,
                  padding: "1px 6px",
                  color: "var(--text-faint)",
                  fontSize: 10.5,
                  cursor: "pointer",
                }}
                title="Copy step anchor ID"
              >
                <span className="mono">#{step.id}</span>
                {copiedId ? <Check size={10} color="#10b981" /> : <Copy size={10} />}
              </button>
              {rawPrimaryId && <span className="mono" style={{ color: "var(--text-faint)", fontSize: 10.5 }}>{rawPrimaryId}</span>}
            </div>
            {citeText && (
              <div className="mono" style={{ color: "var(--text-faint)", fontSize: 10.5 }}>
                {citeText}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Inline-expanded Procedure sub-spine (Trace Waterfall pattern!) */}
      {matchedProc && expandedProc && depth < 3 && (
        <div
          style={{
            marginTop: 6,
            marginLeft: 6,
            paddingLeft: 10,
            borderLeft: "2px dashed rgba(129, 140, 248, 0.35)",
          }}
        >
          <StepTreeView
            steps={matchedProc.steps}
            citeBase={matchedProc.cite_base}
            onNavigate={onNavigate}
            diffByStepId={diffByStepId}
            resolveTarget={resolveTarget}
            proceduresById={proceduresById}
            highlightTargetOwner={highlightTargetOwner}
            depth={depth + 1}
          />
        </div>
      )}

      {/* Control-flow sub-branches */}
      {hasSubBranches && (
        <div style={{ marginTop: 6, marginLeft: 4 }}>
          {step.then && step.then.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", marginBottom: 4, letterSpacing: "0.04em" }}>THEN</div>
              <StepTreeView
                steps={step.then}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                depth={depth + 1}
              />
            </div>
          )}
          {step.else && step.else.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", marginBottom: 4, letterSpacing: "0.04em" }}>ELSE</div>
              <StepTreeView
                steps={step.else}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                depth={depth + 1}
              />
            </div>
          )}
          {step.steps && step.steps.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              {step.each && (
                <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", marginBottom: 4 }}>
                  FOR EACH {step.each}
                </div>
              )}
              <StepTreeView
                steps={step.steps}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                depth={depth + 1}
              />
            </div>
          )}
          {step.try && step.try.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", marginBottom: 4 }}>TRY</div>
              <StepTreeView
                steps={step.try}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                depth={depth + 1}
              />
            </div>
          )}
          {step.catch && step.catch.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "var(--amber)", marginBottom: 4 }}>CATCH</div>
              <StepTreeView
                steps={step.catch}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                depth={depth + 1}
              />
            </div>
          )}
          {step.finally && step.finally.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-faint)", marginBottom: 4 }}>FINALLY</div>
              <StepTreeView
                steps={step.finally}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                depth={depth + 1}
              />
            </div>
          )}
          {step.parallel && step.parallel.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              {step.parallel.map((lane, lIdx) => (
                <div key={lIdx} style={{ marginBottom: 6 }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: "var(--accent)", marginBottom: 4 }}>
                    LANE {lane.lane ?? lIdx + 1}
                  </div>
                  <StepTreeView
                    steps={lane.steps}
                    citeBase={citeBase}
                    onNavigate={onNavigate}
                    diffByStepId={diffByStepId}
                    resolveTarget={resolveTarget}
                    proceduresById={proceduresById}
                    highlightTargetOwner={highlightTargetOwner}
                    depth={depth + 1}
                  />
                </div>
              ))}
            </div>
          )}
          {step.retry?.exhausted && step.retry.exhausted.length > 0 && (
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "var(--amber)", marginBottom: 4 }}>
                RETRY EXHAUSTED{step.retry.times ? ` (${step.retry.times}x)` : ""}
              </div>
              <StepTreeView
                steps={step.retry.exhausted}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                depth={depth + 1}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function StepTreeView({
  steps,
  citeBase,
  onNavigate,
  diffByStepId,
  resolveTarget = defaultResolve,
  proceduresById,
  highlightTargetOwner,
  depth = 0,
}: Props) {
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {steps.map((step, idx) => (
        <StepRow
          key={`${step.id}-${idx}`}
          step={step}
          isLast={idx === steps.length - 1}
          citeBase={citeBase}
          onNavigate={onNavigate}
          diffByStepId={diffByStepId}
          resolveTarget={resolveTarget}
          proceduresById={proceduresById}
          highlightTargetOwner={highlightTargetOwner}
          depth={depth}
        />
      ))}
    </div>
  );
}
