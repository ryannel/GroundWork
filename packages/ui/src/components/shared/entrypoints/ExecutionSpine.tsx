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
import { useEffect, useState } from "react";
import type { HandlerDef, HandlerStep } from "../../../types";
import { parseLinqExpression } from "./linqExpression";
import { collectTransitiveEffects, type ResolvedTarget } from "./model";

export interface BranchControl {
  expanded: boolean;
  version: number;
}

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
  branchControl?: BranchControl;
  topLevelOnly?: boolean;
  maxRows?: number;
  ordinalPrefix?: string;
  depth?: number;
}

function countStepsRecursive(steps: readonly HandlerStep[]): number {
  let n = 0;
  for (const s of steps) {
    n += 1;
    if (s.then) n += countStepsRecursive(s.then);
    if (s.else) n += countStepsRecursive(s.else);
    if (s.steps) n += countStepsRecursive(s.steps);
    if (s.try) n += countStepsRecursive(s.try);
    if (s.catch) n += countStepsRecursive(s.catch);
    if (s.finally) n += countStepsRecursive(s.finally);
    if (s.parallel) {
      for (const lane of s.parallel) n += countStepsRecursive(lane.steps);
    }
    if (s.retry?.exhausted) n += countStepsRecursive(s.retry.exhausted);
  }
  return n;
}

function summarizeBranchEffects(
  steps: readonly HandlerStep[],
  proceduresById?: ReadonlyMap<string, HandlerDef>,
): string {
  const total = countStepsRecursive(steps);
  const parts: string[] = [`${total} ${total === 1 ? "step" : "steps"}`];
  if (proceduresById) {
    const fx = collectTransitiveEffects(steps, proceduresById);
    if (fx.calls.length > 0) parts.push(`${fx.calls.length} call${fx.calls.length === 1 ? "" : "s"}`);
    if (fx.reads.length + fx.writes.length > 0) parts.push(`${fx.reads.length + fx.writes.length} DB`);
    if (fx.publishes.length > 0) parts.push(`${fx.publishes.length} pub`);
  }
  return parts.join(" · ");
}

function stepsContainMatch(
  steps: readonly HandlerStep[],
  resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget,
  highlightTargetOwner?: string | null,
  highlightStatus?: string | null,
): boolean {
  if (!highlightTargetOwner && !highlightStatus) return false;
  for (const s of steps) {
    if (highlightStatus && s.return !== undefined && String(s.return) === highlightStatus) return true;
    if (highlightTargetOwner) {
      const meta = classifyStep(s);
      const rawPrimaryId = s.call ?? s.publish ?? s.run ?? s.write ?? s.read;
      const resolved = rawPrimaryId ? resolveTarget(rawPrimaryId, meta.targetKind) : null;
      const storeTarget = s.to ?? s.from;
      const owner = s.write || s.read ? (storeTarget ? storeTarget.replace(/^store:/, "") : resolved?.owner) : resolved?.owner;
      if (owner && owner === highlightTargetOwner) return true;
    }
    if (s.then && stepsContainMatch(s.then, resolveTarget, highlightTargetOwner, highlightStatus)) return true;
    if (s.else && stepsContainMatch(s.else, resolveTarget, highlightTargetOwner, highlightStatus)) return true;
    if (s.steps && stepsContainMatch(s.steps, resolveTarget, highlightTargetOwner, highlightStatus)) return true;
    if (s.try && stepsContainMatch(s.try, resolveTarget, highlightTargetOwner, highlightStatus)) return true;
    if (s.catch && stepsContainMatch(s.catch, resolveTarget, highlightTargetOwner, highlightStatus)) return true;
    if (s.finally && stepsContainMatch(s.finally, resolveTarget, highlightTargetOwner, highlightStatus)) return true;
    if (s.parallel?.some((l) => stepsContainMatch(l.steps, resolveTarget, highlightTargetOwner, highlightStatus))) return true;
    if (s.retry?.exhausted && stepsContainMatch(s.retry.exhausted, resolveTarget, highlightTargetOwner, highlightStatus)) return true;
  }
  return false;
}

type BranchTone = "then" | "else" | "try" | "fail" | "neutral" | "accent";

function BranchBlock({
  label,
  detail,
  tone,
  steps,
  citeBase,
  onNavigate,
  diffByStepId,
  resolveTarget,
  proceduresById,
  highlightTargetOwner,
  highlightStatus,
  onSelectStatus,
  branchControl,
  ordinalPrefix,
  depth,
}: {
  label: string;
  detail?: string;
  tone: BranchTone;
  steps: readonly HandlerStep[];
  citeBase?: string;
  onNavigate?: (id: string) => void;
  diffByStepId?: ReadonlyMap<string, "added" | "modified" | "removed">;
  resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget;
  proceduresById?: ReadonlyMap<string, HandlerDef>;
  highlightTargetOwner?: string | null;
  highlightStatus?: string | null;
  onSelectStatus?: (status: string) => void;
  branchControl?: BranchControl;
  ordinalPrefix: string;
  depth: number;
}) {
  const hasMatch = stepsContainMatch(steps, resolveTarget, highlightTargetOwner, highlightStatus);
  const [open, setOpen] = useState(depth < 3);

  useEffect(() => {
    if (branchControl && branchControl.version > 0) {
      setOpen(branchControl.expanded);
    }
  }, [branchControl?.version, branchControl?.expanded]);

  const effectiveOpen = open || hasMatch;
  const summary = summarizeBranchEffects(steps, proceduresById);
  const directCount = steps.length;

  return (
    <div className={`ep-branch-box tone-${tone} ${depth >= 3 ? "is-deep" : ""}`}>
      <button
        type="button"
        className="ep-branch-hdr"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={effectiveOpen}
      >
        <span className="ep-branch-hdr-left">
          {effectiveOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span className={`ep-branch-label tone-${tone}`}>{label}</span>
          {detail && <span className="ep-branch-detail mono">{detail}</span>}
        </span>
        <span className="ep-branch-meta">
          {effectiveOpen ? `${directCount} ${directCount === 1 ? "step" : "steps"}` : summary}
        </span>
      </button>
      {effectiveOpen && (
        <div className="ep-branch-body">
          <ExecutionSpine
            steps={steps}
            citeBase={citeBase}
            onNavigate={onNavigate}
            diffByStepId={diffByStepId}
            resolveTarget={resolveTarget}
            proceduresById={proceduresById}
            highlightTargetOwner={highlightTargetOwner}
            highlightStatus={highlightStatus}
            onSelectStatus={onSelectStatus}
            branchControl={branchControl}
            ordinalPrefix={ordinalPrefix}
            depth={depth + 1}
          />
        </div>
      )}
    </div>
  );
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
  branchControl,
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
  branchControl?: BranchControl;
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
  const boundQuery = (step.read || step.write) && step.say?.match(/^(Read|Write) ([^\n(]+) \(([\s\S]+)\)$/);
  const linq = boundQuery
    ? parseLinqExpression(boundQuery[3]!)
    : step.say?.startsWith("Call ") ? parseLinqExpression(step.say) : null;
  const linqTitle = boundQuery ? `${boundQuery[1]} ${boundQuery[2]}` : `LINQ query · ${linq?.source}`;

  const rawCite =
    step.cites && step.cites.length > 0
      ? typeof step.cites[0] === "string"
        ? step.cites[0]
        : JSON.stringify(step.cites[0])
      : null;
  const citeText = rawCite
    ? rawCite.startsWith("#") && citeBase
      ? `${citeBase}${rawCite}`
      : rawCite
    : null;

  const isNested = depth > 0;
  const isControlFlow = Boolean(step.if || step.try || step.parallel || step.retry || step.each);

  return (
    <div
      className={`ep-step-wrap ${isNested ? "is-nested" : ""} ${isLast && !hasSubBranches && !(matchedProc && expandedProc) ? "is-last" : ""} ${isDimmed ? "is-dimmed" : ""}`}
      style={{ ["--step-color" as string]: meta.colorVar }}
    >
      {/* Left ordinal gutter (top-level only so nested branches stay compact and readable) */}
      {!isNested && <div className="ep-step-ord">{ordinal}</div>}

      {/* Vertical connector & node */}
      <div className="ep-step-track">
        {!isNested && (meta.isSideEffect || meta.icon) ? (
          <span className="ep-step-node-lg">{meta.icon}</span>
        ) : (
          <span className="ep-step-node-sm" />
        )}
      </div>

      {/* Step content */}
      <div style={{ minWidth: 0 }}>
        <div
          className={`ep-step-body ${isControlFlow ? "is-control" : ""} ${isHighlighted ? "is-highlighted" : ""}`}
          style={
            diff === "added"
              ? { borderColor: "var(--emerald)", background: "var(--emerald-soft)" }
              : diff === "modified"
                ? { borderColor: "var(--amber)", background: "var(--amber-soft)" }
                : undefined
          }
        >
          {/* Line 1: Type badge + human action (full width — actions overlay on hover) */}
          <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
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
            <span className="ep-step-title">
              {linq ? linqTitle : primaryText}
            </span>
            {diff && (
              <span className={`badge ${diff === "added" ? "emerald" : diff === "modified" ? "amber" : "rose"}`} style={{ fontSize: 9.5 }}>
                {diff}
              </span>
            )}
          </div>

          {linq && (
            <details className="ep-linq">
              <summary>{linq.summary ? `${linq.summary} · ` : ""}View captured LINQ</summary>
              <pre className="ep-code-pre"><code>{linq.formatted}</code></pre>
              {!linq.hasFinalArguments && <div className="ep-linq-cite">Final call arguments were not captured.</div>}
              {citeText && !resolved && <div className="ep-linq-cite mono">{citeText}</div>}
            </details>
          )}

          <div className="ep-step-actions">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(`#${step.id}`).catch(() => {});
                setCopiedId(true);
                setTimeout(() => setCopiedId(false), 1200);
              }}
              title={`Copy step anchor #${step.id}`}
              className="ep-step-id-btn"
            >
              <span className="mono ep-step-id-text">#{step.id}</span>
              {copiedId ? <Check size={9} color="var(--emerald)" style={{ flexShrink: 0 }} /> : <Copy size={9} style={{ flexShrink: 0 }} />}
            </button>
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
              branchControl={branchControl}
              ordinalPrefix={`${ordinal}.`}
              depth={depth + 1}
            />
          </div>
        )}

        {/* Control-flow sub-branches */}
        {hasSubBranches && (
          <div className="ep-branches-group">
            {step.then && step.then.length > 0 && (
              <BranchBlock
                label="THEN"
                tone="then"
                steps={step.then}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                highlightStatus={highlightStatus}
                onSelectStatus={onSelectStatus}
                branchControl={branchControl}
                ordinalPrefix={`${ordinal}.`}
                depth={depth}
              />
            )}
            {step.else && step.else.length > 0 && (
              <BranchBlock
                label="ELSE"
                tone="else"
                steps={step.else}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                highlightStatus={highlightStatus}
                onSelectStatus={onSelectStatus}
                branchControl={branchControl}
                ordinalPrefix={`${ordinal}.`}
                depth={depth}
              />
            )}
            {step.steps && step.steps.length > 0 && (
              <BranchBlock
                label={step.each ? "FOR EACH" : "STEPS"}
                detail={step.each}
                tone="accent"
                steps={step.steps}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                highlightStatus={highlightStatus}
                onSelectStatus={onSelectStatus}
                branchControl={branchControl}
                ordinalPrefix={`${ordinal}.`}
                depth={depth}
              />
            )}
            {step.try && step.try.length > 0 && (
              <BranchBlock
                label="TRY"
                tone="try"
                steps={step.try}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                highlightStatus={highlightStatus}
                onSelectStatus={onSelectStatus}
                branchControl={branchControl}
                ordinalPrefix={`${ordinal}.`}
                depth={depth}
              />
            )}
            {step.catch && step.catch.length > 0 && (
              <BranchBlock
                label="CATCH"
                tone="fail"
                steps={step.catch}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                highlightStatus={highlightStatus}
                onSelectStatus={onSelectStatus}
                branchControl={branchControl}
                ordinalPrefix={`${ordinal}.`}
                depth={depth}
              />
            )}
            {step.finally && step.finally.length > 0 && (
              <BranchBlock
                label="FINALLY"
                tone="neutral"
                steps={step.finally}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                highlightStatus={highlightStatus}
                onSelectStatus={onSelectStatus}
                branchControl={branchControl}
                ordinalPrefix={`${ordinal}.`}
                depth={depth}
              />
            )}
            {step.parallel && step.parallel.length > 0 && (
              <>
                {step.parallel.map((lane, lIdx) => (
                  <BranchBlock
                    key={lIdx}
                    label="LANE"
                    detail={String(lane.lane ?? lIdx + 1)}
                    tone="accent"
                    steps={lane.steps}
                    citeBase={citeBase}
                    onNavigate={onNavigate}
                    diffByStepId={diffByStepId}
                    resolveTarget={resolveTarget}
                    proceduresById={proceduresById}
                    highlightTargetOwner={highlightTargetOwner}
                    highlightStatus={highlightStatus}
                    onSelectStatus={onSelectStatus}
                    branchControl={branchControl}
                    ordinalPrefix={`${ordinal}.${lIdx + 1}.`}
                    depth={depth}
                  />
                ))}
              </>
            )}
            {step.retry?.exhausted && step.retry.exhausted.length > 0 && (
              <BranchBlock
                label="RETRY EXHAUSTED"
                detail={step.retry.times ? `${step.retry.times}x` : undefined}
                tone="fail"
                steps={step.retry.exhausted}
                citeBase={citeBase}
                onNavigate={onNavigate}
                diffByStepId={diffByStepId}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightTargetOwner}
                highlightStatus={highlightStatus}
                onSelectStatus={onSelectStatus}
                branchControl={branchControl}
                ordinalPrefix={`${ordinal}.`}
                depth={depth}
              />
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
  branchControl,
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
          branchControl={branchControl}
          topLevelOnly={topLevelOnly}
          depth={depth}
        />
      ))}
      {hiddenCount > 0 && (
        <div style={{ paddingLeft: 48, fontSize: 11.5, color: "var(--text-faint)", fontStyle: "italic" }}>
          +{hiddenCount} more {hiddenCount === 1 ? "step" : "steps"} in full explorer
        </div>
      )}
    </div>
  );
}
