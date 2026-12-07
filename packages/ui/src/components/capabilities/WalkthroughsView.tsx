import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Database,
  GitBranch,
  Globe,
  Layers,
  Layout,
  Lock,
  Radio,
  Server,
  ShieldAlert,
  Terminal,
  User,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type {
  CapabilityChangeKind,
  CapabilityDesignScreenSpec,
  CapabilitySemanticDiff,
  FieldDiffSpec,
  HandlerDef,
  LoadedCapabilityPayload,
  LoadedComponent,
  SchemaDef,
  SpacePayload,
  WalkthroughDef,
  WalkthroughStep,
} from "../../types";
import { InteractiveViewport, type ViewportFocusTarget } from "../shared/InteractiveViewport";
import { StepTreeView, type ResolvedTarget } from "../shared/StepTreeView";
import { cleanFieldRef, humanizeId, renderInlineText, resolveEntityMeta, safeText, type ResolvedEntityMeta, type ResolvedNodeKind } from "./humanize";
import { RevDeltaPill, RevTabSummaryStrip } from "./RevisionDiffChrome";
import { ScreenStage } from "./ScreenStage";
import "./walkthrough-ux.css";

export interface WalkthroughsViewProps {
  readonly space: SpacePayload;
  readonly capability: LoadedCapabilityPayload;
  readonly activeWalkthroughId?: string;
  readonly activeStepIndex?: number;
  readonly revDiff?: CapabilitySemanticDiff;
  readonly revAgainstLabel?: string;
  readonly activeRevId?: string;
  readonly baseRevId?: string;
  readonly theme: "light" | "dark";
  readonly onSelectWalkthroughStep: (walkthroughId: string, stepIndex: number, pushHistory?: boolean) => void;
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
  readonly onNavigateTab: (tab: string) => void;
}

interface NormalizedParticipant {
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly kind: ResolvedNodeKind;
  readonly changeKind?: CapabilityChangeKind;
  readonly meta: ResolvedEntityMeta;
  readonly isDeveloperActor?: boolean;
}

interface NormalizedHop {
  readonly index: number;
  readonly numberLabel: string;
  readonly title: string;
  readonly detail?: string;
  readonly fromId: string;
  readonly toId: string;
  readonly diff: CapabilityChangeKind;
  readonly branchText?: string;
  readonly branchOutcome?: string;
  readonly isReturn: boolean;
  readonly isRead: boolean;
  readonly isAsync: boolean;
  readonly screenId?: string;
  readonly raw: WalkthroughStep;
}

type InspectorState =
  | { readonly kind: "step"; readonly stepIndex: number }
  | {
      readonly kind: "screen";
      readonly screenId: string;
      readonly state?: string;
      readonly highlight?: string;
      readonly userSees?: string;
      readonly changesSummary?: string;
    }
  | { readonly kind: "infra"; readonly entityId: string; readonly stepIndex?: number }
  | { readonly kind: "service"; readonly entityId: string }
  | null;

function diffBadgeText(kind?: CapabilityChangeKind): string {
  switch (kind) {
    case "added":
      return "+ Added";
    case "modified":
      return "~ Updated";
    case "removed":
      return "- Removed";
    default:
      return "Unchanged";
  }
}

function diffShortText(kind?: CapabilityChangeKind): string {
  switch (kind) {
    case "added":
      return "+ Added";
    case "modified":
      return "~ Updated";
    case "removed":
      return "- Removed";
    default:
      return "";
  }
}

function diffStrokeColor(kind?: CapabilityChangeKind): string | null {
  switch (kind) {
    case "added":
      return "var(--emerald)";
    case "modified":
      return "var(--amber)";
    case "removed":
      return "var(--rose)";
    default:
      return null;
  }
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatScenarioTitle(title: string): string {
  return title.replace(/\s*->\s*/g, " → ");
}

function slugifyActor(name: string): string {
  return `actor:${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "user"}`;
}

function methodBadgeClass(method?: string): string {
  const m = (method ?? "rpc").toLowerCase();
  if (m === "get" || m === "post" || m === "put" || m === "patch" || m === "delete") return m;
  return "rpc";
}

function isInfraKind(kind: ResolvedNodeKind): boolean {
  return kind === "store" || kind === "cache" || kind === "topic";
}

function formatBranchBadge(
  branchCondition: string | undefined,
  ruleRef: string | undefined,
  capability: LoadedCapabilityPayload,
): { readonly label: string; readonly isRule: boolean } | undefined {
  if (branchCondition) {
    const cleaned = safeText(branchCondition).trim().replace(/^if\s+/i, "").trim();
    if (cleaned) return { label: `if ${cleaned}`, isRule: false };
  }
  if (ruleRef) {
    const raw = safeText(ruleRef).trim();
    if (!raw) return undefined;
    if (raw.startsWith("rule:")) {
      const matched = capability.topology?.business_rules?.find((r) => r.id === raw);
      return { label: `Rule: ${humanizeId(matched?.id ?? raw)}`, isRule: true };
    }
    const cleaned = raw.replace(/^if\s+/i, "").trim();
    return { label: `if ${cleaned}`, isRule: false };
  }
  return undefined;
}

// ── Derive Normalized Participants & Hops (shared by Flow, Mermaid & Export) ─

function normalizeWalkthroughGraph(
  walkthrough: WalkthroughDef,
  space: SpacePayload,
  capability: LoadedCapabilityPayload,
): {
  readonly participants: readonly NormalizedParticipant[];
  readonly hops: readonly NormalizedHop[];
  readonly leadInEdge: { readonly fromId: string; readonly toId: string; readonly label: string } | null;
} {
  const defaultActorName = walkthrough.actor?.name ?? "User";
  const defaultActorId = walkthrough.actor?.id ?? slugifyActor(defaultActorName);
  const isDevActor = walkthrough.actor?.kind === "developer";

  const participantMap = new Map<string, NormalizedParticipant>();
  const appearanceOrder: string[] = [];

  const ensureParticipant = (rawId: string, overrideName?: string, overrideKind?: ResolvedNodeKind): string => {
    if (participantMap.has(rawId)) return rawId;
    const meta = resolveEntityMeta(space, capability, rawId);
    const isDefaultActor = rawId === defaultActorId;
    const name = overrideName ?? (isDefaultActor ? defaultActorName : meta.name);
    const kind = overrideKind ?? meta.kind;
    participantMap.set(rawId, {
      id: rawId,
      name,
      subtitle: kind === "actor" ? "User / Persona" : meta.subtitle,
      kind,
      changeKind: kind === "actor" ? undefined : meta.changeKind,
      meta,
      isDeveloperActor: kind === "actor" && (isDevActor || /dev|partner|sdk|api/i.test(name)),
    });
    appearanceOrder.push(rawId);
    return rawId;
  };

  const outHops: NormalizedHop[] = [];
  let firstScreenId: string | undefined;
  let hasExplicitActorToScreen = false;

  for (let i = 0; i < walkthrough.steps.length; i++) {
    const st = walkthrough.steps[i]!;
    const screenId = st.screen_state?.screen ?? st.consumer?.screen;
    if (screenId && !firstScreenId) firstScreenId = screenId;

    const stepActorName = st.actor;
    const stepActorId = stepActorName
      ? stepActorName.startsWith("actor:")
        ? stepActorName
        : slugifyActor(stepActorName)
      : defaultActorId;

    const rawFrom = st.from ?? st.system?.from;
    const rawTo =
      st.to ??
      st.system?.to ??
      st.store_diff?.store ??
      st.system?.writes ??
      st.system?.reads ??
      st.system?.busts_cache;

    let fromId: string;
    let toId: string;

    if (screenId && (st.kind === "ui" || st.consumer?.kind === "ui")) {
      if (!rawFrom && !rawTo) {
        fromId = ensureParticipant(
          stepActorId,
          stepActorName && !stepActorName.startsWith("actor:") ? stepActorName : undefined,
          "actor",
        );
        toId = ensureParticipant(screenId, undefined, "screen");
        hasExplicitActorToScreen = true;
      } else if (rawFrom && rawTo) {
        fromId = ensureParticipant(rawFrom);
        toId = ensureParticipant(rawTo);
        ensureParticipant(screenId, undefined, "screen");
        if (fromId.startsWith("actor:") && toId === screenId) hasExplicitActorToScreen = true;
      } else {
        fromId = ensureParticipant(rawFrom ?? stepActorId);
        toId = ensureParticipant(rawTo ?? screenId);
      }
    } else {
      const fallbackFrom = i === 0 ? (firstScreenId ?? stepActorId) : (outHops[i - 1]?.toId ?? stepActorId);
      fromId = ensureParticipant(rawFrom ?? fallbackFrom);
      toId = ensureParticipant(rawTo ?? screenId ?? fromId);
      if (screenId) ensureParticipant(screenId, undefined, "screen");
    }

    if (fromId.startsWith("actor:") && toId === screenId) {
      hasExplicitActorToScreen = true;
    }

    const numLabel = st.number_label ?? String(st.step ?? i + 1);
    const title =
      st.title ??
      st.label ??
      st.action ??
      (st.api_diff?.method && st.api_diff?.path
        ? `${st.api_diff.method} ${st.api_diff.path}`
        : `Step ${numLabel}`);

    const detail =
      st.api_diff?.summary ??
      st.store_diff?.summary ??
      st.screen_state?.user_sees ??
      st.consumer?.action ??
      (st.title && st.action && st.action !== st.title ? st.action : undefined);

    const branchFormatted = formatBranchBadge(st.branch?.condition, st.rule ?? st.system?.rule, capability);

    outHops.push({
      index: i,
      numberLabel: numLabel,
      title,
      detail,
      fromId,
      toId,
      diff: st.diff ?? "unchanged",
      branchText: branchFormatted?.label,
      branchOutcome: st.branch?.outcome,
      isReturn: st.kind === "return",
      isRead: st.kind === "read",
      isAsync: st.kind === "publish" || st.kind === "consume",
      screenId,
      raw: st,
    });
  }

  // Ensure actor is present leftmost if a screen exists without an explicit actor node
  let synthLeadIn: { fromId: string; toId: string; label: string } | null = null;
  if (firstScreenId && !hasExplicitActorToScreen) {
    const hasAnyActor = appearanceOrder.some((id) => participantMap.get(id)?.kind === "actor");
    const actorId = hasAnyActor
      ? appearanceOrder.find((id) => participantMap.get(id)?.kind === "actor")!
      : ensureParticipant(defaultActorId, defaultActorName, "actor");
    const firstHopUsesActorToScreen = outHops.some((h) => h.fromId === actorId && h.toId === firstScreenId);
    if (!firstHopUsesActorToScreen) {
      synthLeadIn = { fromId: actorId, toId: firstScreenId, label: "Uses" };
    }
  }

  // Order participants: Actors leftmost -> Screens next -> Services/Apps/Externals -> Infra
  const rankKind = (k: ResolvedNodeKind): number => {
    if (k === "actor") return 0;
    if (k === "screen") return 1;
    if (!isInfraKind(k)) return 2;
    return 3;
  };

  const sorted = [...appearanceOrder]
    .sort((a, b) => {
      const pa = participantMap.get(a)!;
      const pb = participantMap.get(b)!;
      const rk = rankKind(pa.kind) - rankKind(pb.kind);
      if (rk !== 0) return rk;
      return appearanceOrder.indexOf(a) - appearanceOrder.indexOf(b);
    })
    .map((id) => participantMap.get(id)!);

  return { participants: sorted, hops: outHops, leadInEdge: synthLeadIn };
}

// ── Standard Mermaid `sequenceDiagram` Generator ─────────────────────────────

export interface MermaidSequenceHopRow {
  readonly kind: "hop";
  readonly rowIndex: number;
  readonly hop: NormalizedHop;
  readonly activatesCallee: boolean;
  readonly deactivatesAfter: readonly string[];
  readonly closesCallRowIndex?: number;
}

export interface MermaidSequenceResponseRow {
  readonly kind: "response";
  readonly rowIndex: number;
  readonly hop: NormalizedHop;
  readonly fromId: string;
  readonly toId: string;
  readonly label: string;
  readonly opensCallRowIndex: number;
  readonly deactivatesAfter: readonly string[];
}

export type MermaidSequenceRow = MermaidSequenceHopRow | MermaidSequenceResponseRow;

export interface MermaidActivationSpan {
  readonly participantId: string;
  readonly startRowIndex: number;
  readonly endRowIndex: number;
  readonly hopIndex: number;
}

function buildSyncResponseLabel(hop: NormalizedHop): string {
  if (hop.raw.store_diff) {
    const op = hop.raw.store_diff.op?.toUpperCase() || "WRITE";
    const table = hop.raw.store_diff.table;
    return table ? `${op} OK (${table})` : `${op} OK`;
  }
  const respFields = (hop.raw.api_diff?.response_fields ?? []).filter((f) => f.diff !== "removed");
  if (respFields.length > 0) {
    const names = respFields.slice(0, 3).map((f) => f.name);
    const suffix = respFields.length > 3 ? ", …" : "";
    return `Response (${names.join(", ")}${suffix})`;
  }
  const deltaEntries = hop.raw.data_delta?.fields
    ? Object.entries(hop.raw.data_delta.fields).filter(([, v]) => !String(v).toUpperCase().startsWith("OMITTED"))
    : [];
  if (deltaEntries.length > 0) {
    const summary = deltaEntries
      .slice(0, 2)
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join(", ");
    return `Response (${truncateText(summary, 42)})`;
  }
  return "Response (OK)";
}

function isSyncRequestHop(hop: NormalizedHop): boolean {
  if (hop.fromId === hop.toId) return false;
  if (hop.isAsync || hop.isReturn) return false;
  const k = hop.raw.kind;
  if (k === "call" || k === "read" || k === "write") return true;
  if (k === "ui" || k === "publish" || k === "consume") return false;
  return Boolean(hop.raw.api_diff?.response_fields?.length || hop.raw.store_diff);
}

function activatesHandlerWithoutResponse(hop: NormalizedHop): boolean {
  if (hop.fromId === hop.toId) return false;
  if (hop.raw.kind === "consume") return true;
  if (hop.raw.kind === "ui") return true;
  return false;
}

function buildMermaidSequenceRows(hops: readonly NormalizedHop[]): {
  readonly rows: readonly MermaidSequenceRow[];
  readonly activationSpans: readonly MermaidActivationSpan[];
  readonly hopToRowIndex: ReadonlyMap<number, number>;
} {
  type MutableHopRow = {
    kind: "hop";
    rowIndex: number;
    hop: NormalizedHop;
    activatesCallee: boolean;
    deactivatesAfter: string[];
    closesCallRowIndex?: number;
  };
  type MutableResponseRow = {
    kind: "response";
    rowIndex: number;
    hop: NormalizedHop;
    fromId: string;
    toId: string;
    label: string;
    opensCallRowIndex: number;
    deactivatesAfter: string[];
  };
  const rows: Array<MutableHopRow | MutableResponseRow> = [];
  const activationSpans: MermaidActivationSpan[] = [];
  const hopToRowIndex = new Map<number, number>();
  const callStack: Array<{
    callerId: string;
    calleeId: string;
    hop: NormalizedHop;
    callRowIndex: number;
    expectsResponse: boolean;
    lastActiveRowIndex: number;
  }> = [];

  const appendDeactivateToLastRow = (participantId: string) => {
    const last = rows[rows.length - 1];
    if (last) last.deactivatesAfter.push(participantId);
  };

  for (const hop of hops) {
    const deactivatesAfter: string[] = [];
    let closesCallRowIndex: number | undefined;

    // Close any open frames whose active participant is no longer the sender
    while (callStack.length > 0) {
      const top = callStack[callStack.length - 1]!;
      if (top.expectsResponse && hop.isReturn && hop.fromId === top.calleeId && hop.toId === top.callerId) {
        // Explicit return step closes the open call without duplicating a synthetic response
        callStack.pop();
        deactivatesAfter.push(top.calleeId);
        closesCallRowIndex = top.callRowIndex;
        break;
      }
      if (hop.fromId === top.calleeId) {
        // Active participant is making a nested call/publish/write/return while still active
        top.lastActiveRowIndex = rows.length;
        break;
      }
      callStack.pop();
      if (top.expectsResponse) {
        const respRowIndex = rows.length;
        rows.push({
          kind: "response",
          rowIndex: respRowIndex,
          hop: top.hop,
          fromId: top.calleeId,
          toId: top.callerId,
          label: buildSyncResponseLabel(top.hop),
          opensCallRowIndex: top.callRowIndex,
          deactivatesAfter: [top.calleeId],
        });
        // Update parent's lastActiveRowIndex since the response returned to top.callerId
        const parent = callStack[callStack.length - 1];
        if (parent && parent.calleeId === top.callerId) {
          parent.lastActiveRowIndex = respRowIndex;
        }
        activationSpans.push({
          participantId: top.calleeId,
          startRowIndex: top.callRowIndex,
          endRowIndex: respRowIndex,
          hopIndex: top.hop.index,
        });
      } else {
        // Async consumer or UI handler finished — deactivate without emitting a fake response
        appendDeactivateToLastRow(top.calleeId);
        activationSpans.push({
          participantId: top.calleeId,
          startRowIndex: top.callRowIndex,
          endRowIndex: top.lastActiveRowIndex,
          hopIndex: top.hop.index,
        });
      }
    }

    const rowIndex = rows.length;
    const isSyncReq = isSyncRequestHop(hop);
    const isHandlerStart = !isSyncReq && activatesHandlerWithoutResponse(hop);
    const activatesCallee = isSyncReq || isHandlerStart;

    const currentRow: MutableHopRow = {
      kind: "hop",
      rowIndex,
      hop,
      activatesCallee,
      deactivatesAfter,
      closesCallRowIndex,
    };
    rows.push(currentRow);
    hopToRowIndex.set(hop.index, rowIndex);

    if (closesCallRowIndex !== undefined) {
      activationSpans.push({
        participantId: hop.fromId,
        startRowIndex: closesCallRowIndex,
        endRowIndex: rowIndex,
        hopIndex: hop.index,
      });
    }

    // If a non-response handler (e.g. UI app) just emitted a return to a screen, close its frame
    if (hop.isReturn && closesCallRowIndex === undefined && callStack.length > 0) {
      const top = callStack[callStack.length - 1]!;
      if (!top.expectsResponse && top.calleeId === hop.fromId) {
        callStack.pop();
        currentRow.deactivatesAfter.push(top.calleeId);
        activationSpans.push({
          participantId: top.calleeId,
          startRowIndex: top.callRowIndex,
          endRowIndex: rowIndex,
          hopIndex: top.hop.index,
        });
      }
    }

    if (activatesCallee) {
      callStack.push({
        callerId: hop.fromId,
        calleeId: hop.toId,
        hop,
        callRowIndex: rowIndex,
        expectsResponse: isSyncReq,
        lastActiveRowIndex: rowIndex,
      });
    }
  }

  // Drain any remaining open frames at the end of the walkthrough
  while (callStack.length > 0) {
    const top = callStack.pop()!;
    if (top.expectsResponse) {
      const respRowIndex = rows.length;
      rows.push({
        kind: "response",
        rowIndex: respRowIndex,
        hop: top.hop,
        fromId: top.calleeId,
        toId: top.callerId,
        label: buildSyncResponseLabel(top.hop),
        opensCallRowIndex: top.callRowIndex,
        deactivatesAfter: [top.calleeId],
      });
      const parent = callStack[callStack.length - 1];
      if (parent && parent.calleeId === top.callerId) {
        parent.lastActiveRowIndex = respRowIndex;
      }
      activationSpans.push({
        participantId: top.calleeId,
        startRowIndex: top.callRowIndex,
        endRowIndex: respRowIndex,
        hopIndex: top.hop.index,
      });
    } else {
      appendDeactivateToLastRow(top.calleeId);
      activationSpans.push({
        participantId: top.calleeId,
        startRowIndex: top.callRowIndex,
        endRowIndex: top.lastActiveRowIndex,
        hopIndex: top.hop.index,
      });
    }
  }

  return { rows, activationSpans, hopToRowIndex };
}

function sanitizeMermaidAlias(name: string, used: Set<string>): string {
  const base =
    name
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^([0-9])/, "P_$1") || "Participant";
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${n++}`;
  }
  used.add(candidate);
  return candidate;
}

function sanitizeMermaidText(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/;/g, ",").replace(/:/g, " -").trim();
}

export function buildWalkthroughMermaid(
  walkthrough: WalkthroughDef,
  space: SpacePayload,
  capability: LoadedCapabilityPayload,
): string {
  const { participants, hops, leadInEdge } = normalizeWalkthroughGraph(walkthrough, space, capability);
  const { rows } = buildMermaidSequenceRows(hops);
  const lines: string[] = ["sequenceDiagram"];
  const usedAliases = new Set<string>();
  const aliasById = new Map<string, string>();

  for (const p of participants) {
    const alias = sanitizeMermaidAlias(p.name, usedAliases);
    aliasById.set(p.id, alias);
    const decl = p.kind === "actor" ? "actor" : "participant";
    lines.push(`  ${decl} ${alias} as ${sanitizeMermaidText(p.name)}`);
  }

  if (rows.length > 0 || leadInEdge) lines.push("");

  if (leadInEdge) {
    const fromAlias = aliasById.get(leadInEdge.fromId);
    const toAlias = aliasById.get(leadInEdge.toId);
    if (fromAlias && toAlias) {
      lines.push(`  ${fromAlias}->>${toAlias}: ${sanitizeMermaidText(leadInEdge.label)}`);
    }
  }

  for (const row of rows) {
    if (row.kind === "response") {
      const fromAlias = aliasById.get(row.fromId) ?? "Service";
      const toAlias = aliasById.get(row.toId) ?? "Caller";
      lines.push(`  ${fromAlias}-->>${toAlias}: ${sanitizeMermaidText(row.label)}`);
      for (const deactId of row.deactivatesAfter) {
        const deactAlias = aliasById.get(deactId);
        if (deactAlias) lines.push(`  deactivate ${deactAlias}`);
      }
      continue;
    }

    const { hop } = row;
    const fromAlias = aliasById.get(hop.fromId) ?? "User";
    const toAlias = aliasById.get(hop.toId) ?? fromAlias;
    // Keep `alt ... else ... end` strictly balanced: only wrap in `alt` when the hop does not leave an activation open past `end`
    const wrapInAlt = Boolean(hop.branchText) && !row.activatesCallee;
    const indent = wrapInAlt ? "    " : "  ";

    if (wrapInAlt && hop.branchText) {
      lines.push(`  alt ${sanitizeMermaidText(hop.branchText)}`);
    }

    const op = hop.isAsync ? "-)" : hop.isReturn ? "-->>" : "->>";
    const method = hop.raw.api_diff?.method;
    const path = hop.raw.api_diff?.path;
    const endpointSuffix =
      method && path && !hop.title.includes(path) ? ` (${method.toUpperCase()} ${path})` : "";
    const diffSuffix = hop.diff !== "unchanged" ? ` [${diffShortText(hop.diff)}]` : "";
    const msg = `${hop.numberLabel}. ${sanitizeMermaidText(hop.title)}${endpointSuffix}${diffSuffix}`;

    lines.push(`${indent}${fromAlias}${op}${toAlias}: ${msg}`);
    if (row.activatesCallee) {
      lines.push(`${indent}activate ${toAlias}`);
    }

    if (hop.branchText && !wrapInAlt) {
      const noteText = hop.branchOutcome
        ? `${hop.branchText} -> ${hop.branchOutcome}`
        : hop.branchText;
      lines.push(`${indent}Note over ${fromAlias},${toAlias}: ${sanitizeMermaidText(noteText)}`);
    }

    if (hop.raw.store_diff) {
      const sd = hop.raw.store_diff;
      const parts = [sd.op?.toUpperCase(), sd.table, sd.summary].filter(Boolean);
      const noteBody = sanitizeMermaidText(parts.join(" · ") || "State mutation");
      lines.push(`${indent}Note right of ${toAlias}: ${noteBody}`);
    } else if (hop.raw.data_delta?.fields && Object.keys(hop.raw.data_delta.fields).length > 0 && !row.activatesCallee) {
      const keys = Object.keys(hop.raw.data_delta.fields).slice(0, 4).join(", ");
      lines.push(`${indent}Note right of ${toAlias}: Updates (${keys})`);
    }

    if (wrapInAlt) {
      if (hop.branchOutcome) {
        lines.push(`  else ${sanitizeMermaidText(hop.branchOutcome)}`);
        lines.push(`    Note over ${fromAlias},${toAlias}: ${sanitizeMermaidText(hop.branchOutcome)}`);
      }
      lines.push("  end");
    }

    for (const deactId of row.deactivatesAfter) {
      const deactAlias = aliasById.get(deactId);
      if (deactAlias) lines.push(`  deactivate ${deactAlias}`);
    }
  }

  return lines.join("\n");
}

// ── High-Craft <foreignObject> Flow Diagram Node Cards ──────────────────────

function ActorNodeCard({
  x,
  y,
  w,
  h,
  name,
  isDeveloper,
  isActive,
  isDimmed,
  onClick,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  name: string;
  isDeveloper?: boolean;
  isActive: boolean;
  isDimmed: boolean;
  onClick: () => void;
}) {
  return (
    <g
      data-no-pan
      style={{ cursor: "pointer", opacity: isDimmed ? 0.52 : 1, transition: "opacity 150ms ease" }}
      onClick={onClick}
    >
      <foreignObject x={x} y={y} width={w} height={h} style={{ overflow: "visible" }}>
        <div className={`wt-fo-actor ${isActive ? "active" : ""}`} title={name}>
          <div className="wt-fo-actor-avatar">
            {isDeveloper ? <Terminal size={20} strokeWidth={1.8} /> : <User size={21} strokeWidth={1.8} />}
            {isDeveloper && <span className="wt-fo-actor-dev-tag">{"</>"}</span>}
          </div>
          <div className="wt-fo-actor-name">{name}</div>
        </div>
      </foreignObject>
    </g>
  );
}

function ScreenNodeCard({
  x,
  y,
  w,
  h,
  name,
  subtitle,
  changeKind,
  isActive,
  isInspected,
  isDimmed,
  onClick,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  name: string;
  subtitle: string;
  changeKind?: CapabilityChangeKind;
  isActive: boolean;
  isInspected: boolean;
  isDimmed: boolean;
  onClick: () => void;
}) {
  const diffClass = changeKind && changeKind !== "unchanged" ? `diff-${changeKind}` : "";
  return (
    <g
      data-no-pan
      style={{ cursor: "pointer", opacity: isDimmed ? 0.52 : 1, transition: "opacity 150ms ease" }}
      onClick={onClick}
    >
      <foreignObject x={x} y={y} width={w} height={h} style={{ overflow: "visible" }}>
        <div style={{ position: "relative", width: "100%", height: "100%" }}>
          {isInspected && <span className="wt-fo-inspect-pill">Inspecting</span>}
          <div
            className={`wt-fo-card ${diffClass} ${isActive ? "active" : ""} ${isInspected ? "inspected" : ""}`}
            title={`${name} — Click to preview screen`}
          >
            <div className="wt-fo-screen-chrome">
              <span className="wt-fo-dots">
                <span className="wt-fo-dot r" />
                <span className="wt-fo-dot y" />
                <span className="wt-fo-dot g" />
              </span>
              {changeKind && changeKind !== "unchanged" && (
                <span className={`wt-fo-micro-diff ${changeKind}`}>{diffShortText(changeKind)}</span>
              )}
            </div>
            <div className="wt-fo-screen-body">
              <div className="wt-fo-title">{name}</div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <span className="wt-fo-sub mono">{subtitle}</span>
                <span style={{ fontSize: 9.5, fontWeight: 600, color: "var(--accent)", flexShrink: 0 }}>
                  Preview
                </span>
              </div>
            </div>
          </div>
        </div>
      </foreignObject>
    </g>
  );
}

function ServiceNodeCard({
  x,
  y,
  w,
  h,
  name,
  subtitle,
  kind,
  changeKind,
  isActive,
  isInspected,
  isDimmed,
  onClick,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  name: string;
  subtitle: string;
  kind: ResolvedNodeKind;
  changeKind?: CapabilityChangeKind;
  isActive: boolean;
  isInspected: boolean;
  isDimmed: boolean;
  onClick: () => void;
}) {
  const diffClass = changeKind && changeKind !== "unchanged" ? `diff-${changeKind}` : "";
  const isExternal = kind === "external";
  return (
    <g
      data-no-pan
      style={{ cursor: "pointer", opacity: isDimmed ? 0.52 : 1, transition: "opacity 150ms ease" }}
      onClick={onClick}
    >
      <foreignObject x={x} y={y} width={w} height={h} style={{ overflow: "visible" }}>
        <div style={{ position: "relative", width: "100%", height: "100%" }}>
          {isInspected && <span className="wt-fo-inspect-pill">Inspecting</span>}
          <div
            className={`wt-fo-card ${isExternal ? "external" : ""} ${diffClass} ${isActive ? "active" : ""} ${isInspected ? "inspected" : ""}`}
            title={`${name} (${subtitle}) — Click to inspect service`}
          >
            <div className="wt-fo-service-inner">
              <div className="wt-fo-service-top">
                <div className="wt-fo-squircle">
                  {isExternal ? (
                    <Globe size={14} strokeWidth={2} />
                  ) : kind === "app" ? (
                    <Layers size={14} strokeWidth={2} />
                  ) : (
                    <Server size={14} strokeWidth={2} />
                  )}
                </div>
                {changeKind && changeKind !== "unchanged" && (
                  <span className={`wt-fo-micro-diff ${changeKind}`}>{diffShortText(changeKind)}</span>
                )}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                <div className="wt-fo-title">{name}</div>
                <div className="wt-fo-sub">{subtitle}</div>
              </div>
            </div>
          </div>
        </div>
      </foreignObject>
    </g>
  );
}

function DatabaseCylinderNode({
  x,
  y,
  w,
  h,
  name,
  subtitle,
  isCache,
  changeKind,
  isActive,
  isInspected,
  isDimmed,
  onClick,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  name: string;
  subtitle: string;
  isCache: boolean;
  changeKind?: CapabilityChangeKind;
  isActive: boolean;
  isInspected: boolean;
  isDimmed: boolean;
  onClick: () => void;
}) {
  const rx = w / 2;
  const ry = 13;
  const diffColor = diffStrokeColor(changeKind);
  const stroke = isInspected ? "var(--sky)" : isActive ? "var(--accent)" : diffColor ?? "var(--border-strong)";
  const strokeW = isInspected || isActive ? 2.2 : diffColor ? 1.8 : 1.5;

  return (
    <g
      data-no-pan
      style={{ cursor: "pointer", opacity: isDimmed ? 0.52 : 1, transition: "opacity 150ms ease" }}
      onClick={onClick}
    >
      {isActive && (
        <rect x={x - 5} y={y - 5} width={w + 10} height={h + 10} rx={16} fill="var(--accent-soft)" />
      )}
      {isInspected && (
        <rect
          x={x - 7}
          y={y - 7}
          width={w + 14}
          height={h + 14}
          rx={18}
          fill="color-mix(in srgb, var(--sky) 14%, transparent)"
          stroke="var(--sky)"
          strokeWidth={1.75}
        />
      )}
      <path
        d={`M ${x} ${y + ry} L ${x} ${y + h - ry} A ${rx} ${ry} 0 0 0 ${x + w} ${y + h - ry} L ${x + w} ${y + ry} Z`}
        fill="var(--card-store-bg)"
        stroke={stroke}
        strokeWidth={strokeW}
      />
      <ellipse cx={x + rx} cy={y + ry} rx={rx} ry={ry} fill="var(--surface-muted)" stroke={stroke} strokeWidth={strokeW} />
      {isCache && (
        <text x={x + rx} y={y + ry + 3} textAnchor="middle" fontSize={8.5} fontWeight={800} letterSpacing="0.06em" fill="var(--teal)">
          CACHE
        </text>
      )}
      {isInspected && (
        <g transform={`translate(${x + w - 74}, ${y - 14})`}>
          <rect width={68} height={16} rx={8} fill="var(--sky)" />
          <text x={34} y={11} textAnchor="middle" fontSize={8.5} fontWeight={700} fill="#fff" letterSpacing="0.03em">
            INSPECTING
          </text>
        </g>
      )}
      <foreignObject x={x + 6} y={y + ry * 2 - 2} width={w - 12} height={h - ry * 2 - 6}>
        <div className="wt-fo-infra-inner" title={`${name} — Click to inspect ${isCache ? "cache rules" : "table schema"}`}>
          <div className="wt-fo-infra-title">{name}</div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 5, maxWidth: "100%" }}>
            <span className="wt-fo-infra-sub">{subtitle}</span>
            {changeKind && changeKind !== "unchanged" && (
              <span className={`wt-fo-micro-diff ${changeKind}`}>{diffShortText(changeKind)}</span>
            )}
          </div>
        </div>
      </foreignObject>
    </g>
  );
}

function MessageQueuePipeNode({
  x,
  y,
  w,
  h,
  name,
  subtitle,
  changeKind,
  isActive,
  isInspected,
  isDimmed,
  onClick,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  name: string;
  subtitle: string;
  changeKind?: CapabilityChangeKind;
  isActive: boolean;
  isInspected: boolean;
  isDimmed: boolean;
  onClick: () => void;
}) {
  const rx = 13;
  const ry = h / 2;
  const diffColor = diffStrokeColor(changeKind);
  const stroke = isInspected ? "var(--sky)" : isActive ? "var(--accent)" : diffColor ?? "var(--border-strong)";
  const strokeW = isInspected || isActive ? 2.2 : diffColor ? 1.8 : 1.5;

  return (
    <g
      data-no-pan
      style={{ cursor: "pointer", opacity: isDimmed ? 0.52 : 1, transition: "opacity 150ms ease" }}
      onClick={onClick}
    >
      {isActive && (
        <rect x={x - 5} y={y - 5} width={w + 10} height={h + 10} rx={16} fill="var(--accent-soft)" />
      )}
      {isInspected && (
        <rect
          x={x - 7}
          y={y - 7}
          width={w + 14}
          height={h + 14}
          rx={18}
          fill="color-mix(in srgb, var(--sky) 14%, transparent)"
          stroke="var(--sky)"
          strokeWidth={1.75}
        />
      )}
      <path
        d={`M ${x + rx} ${y} L ${x + w - rx} ${y} A ${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h} L ${x + rx} ${y + h} Z`}
        fill="var(--card-topic-bg)"
        stroke={stroke}
        strokeWidth={strokeW}
      />
      <ellipse cx={x + rx} cy={y + ry} rx={rx} ry={ry} fill="var(--surface-muted)" stroke={stroke} strokeWidth={strokeW} />
      {isInspected && (
        <g transform={`translate(${x + w - 74}, ${y - 14})`}>
          <rect width={68} height={16} rx={8} fill="var(--sky)" />
          <text x={34} y={11} textAnchor="middle" fontSize={8.5} fontWeight={700} fill="#fff" letterSpacing="0.03em">
            INSPECTING
          </text>
        </g>
      )}
      <foreignObject x={x + rx * 2 + 2} y={y + 4} width={w - rx * 2 - 12} height={h - 8}>
        <div className="wt-fo-infra-inner" title={`${name} — Click to inspect queue & events`}>
          <div className="wt-fo-infra-title">{name}</div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 5, maxWidth: "100%" }}>
            <span className="wt-fo-infra-sub">{subtitle}</span>
            {changeKind && changeKind !== "unchanged" && (
              <span className={`wt-fo-micro-diff ${changeKind}`}>{diffShortText(changeKind)}</span>
            )}
          </div>
        </div>
      </foreignObject>
    </g>
  );
}

// ── Helper: Merge System Map Endpoint Schema + Step API Diff ────────────────

function mergeFieldsWithSchema(
  schema: SchemaDef | undefined,
  diffFields: readonly FieldDiffSpec[] | undefined,
): FieldDiffSpec[] {
  const result: FieldDiffSpec[] = [];
  const byName = new Map<string, FieldDiffSpec>();

  for (const f of diffFields ?? []) {
    byName.set(f.name.toLowerCase(), f);
  }

  for (const sf of schema?.fields ?? []) {
    const override = byName.get(sf.name.toLowerCase());
    if (override) {
      result.push(override);
      byName.delete(sf.name.toLowerCase());
    } else {
      result.push({
        name: sf.name,
        type: typeof sf.type === "string" ? sf.type : JSON.stringify(sf.type),
        diff: "unchanged",
      });
    }
  }

  for (const remaining of byName.values()) {
    result.push(remaining);
  }

  return result;
}

function findEndpointAndHandler(
  capability: LoadedCapabilityPayload,
  targetComponent: LoadedComponent | undefined,
  step: WalkthroughStep,
): {
  endpointMethod?: string;
  endpointPath?: string;
  endpointSummary?: string;
  requestSchema?: SchemaDef;
  responseSchema?: SchemaDef;
  handler?: HandlerDef;
} {
  const systems = capability.after_systems;
  const surfaceRef = step.api_diff?.surface ?? step.system?.edge ?? step.system?.calls_downstream;
  const pathRef = step.api_diff?.path;
  const methodRef = step.api_diff?.method?.toUpperCase();

  const candidateComponents: LoadedComponent[] = [];
  if (targetComponent) candidateComponents.push(targetComponent);
  for (const sys of systems) {
    for (const c of sys.components) {
      if (!targetComponent || c.id !== targetComponent.id) candidateComponents.push(c);
    }
  }

  for (const comp of candidateComponents) {
    for (const iface of comp.contracts.interfaces ?? []) {
      for (const ep of iface.entries) {
        const matchesId = surfaceRef && ep.id === surfaceRef;
        const matchesPath =
          pathRef &&
          ep.path &&
          ep.path.toLowerCase() === pathRef.toLowerCase() &&
          (!methodRef || !ep.method || ep.method.toUpperCase() === methodRef);
        if (matchesId || matchesPath) {
          const reqSchema = ep.request ? (comp.contracts.schemas ?? []).find((s) => s.id === ep.request) : undefined;
          const resSchema = ep.response ? (comp.contracts.schemas ?? []).find((s) => s.id === ep.response) : undefined;
          const handler = comp.handlers.handlers.find((h) => h.on === ep.id);
          return {
            endpointMethod: ep.method,
            endpointPath: ep.path,
            endpointSummary: ep.summary,
            requestSchema: reqSchema,
            responseSchema: resSchema,
            handler,
          };
        }
      }
    }
  }

  if (targetComponent && surfaceRef) {
    const h = targetComponent.handlers.handlers.find((x) => x.id === surfaceRef || x.on === surfaceRef);
    if (h) return { handler: h };
  }

  return {};
}

// ── Main Component ──────────────────────────────────────────────────────────

export function WalkthroughsView({
  space,
  capability,
  activeWalkthroughId,
  activeStepIndex,
  revDiff,
  revAgainstLabel,
  activeRevId,
  baseRevId,
  theme,
  onSelectWalkthroughStep,
  onOpenEntity,
  onNavigateTab,
}: WalkthroughsViewProps): React.JSX.Element {
  const walkthroughs: readonly WalkthroughDef[] = useMemo(
    () => capability.walkthroughs?.walkthroughs ?? capability.manifest.walkthroughs ?? [],
    [capability.walkthroughs, capability.manifest.walkthroughs],
  );

  const activeWalkthrough = useMemo(
    () => walkthroughs.find((w) => w.id === activeWalkthroughId) ?? walkthroughs[0],
    [walkthroughs, activeWalkthroughId],
  );

  const wtDeltaById = useMemo(
    () => new Map((revDiff?.walkthroughs.walkthroughs ?? []).map((w) => [w.id, w])),
    [revDiff],
  );
  const activeWtDelta = activeWalkthrough ? wtDeltaById.get(activeWalkthrough.id) : undefined;
  const stepDeltaByNum = useMemo(
    () => new Map((activeWtDelta?.steps ?? []).map((s) => [s.step, s])),
    [activeWtDelta],
  );
  const removedSteps = useMemo(
    () => (activeWtDelta?.steps ?? []).filter((s) => s.kind === "removed"),
    [activeWtDelta],
  );

  const rawSteps = activeWalkthrough?.steps ?? [];
  const clampedStepIdx = Math.max(0, Math.min(rawSteps.length - 1, activeStepIndex ?? 0));

  const [viewMode, setViewMode] = useState<"flow" | "mermaid">("flow");
  const [showMermaidCode, setShowMermaidCode] = useState(false);
  const [copiedMermaid, setCopiedMermaid] = useState(false);
  const [inspector, setInspector] = useState<InspectorState>(null);
  const [focusTarget, setFocusTarget] = useState<ViewportFocusTarget | null>(null);
  const activeStepBtnRef = useRef<HTMLButtonElement | null>(null);

  const openInspector = (next: InspectorState) => {
    setInspector(next);
    if (next !== null) {
      setShowMermaidCode(false);
    }
  };

  const toggleMermaidCode = () => {
    setShowMermaidCode((prev) => {
      const next = !prev;
      if (next) setInspector(null);
      return next;
    });
  };

  // Close inspector when switching capability or walkthrough
  useEffect(() => {
    setInspector(null);
  }, [capability.id, activeWalkthrough?.id]);

  // Keep open Step Inspector synced whenever active step changes (click, Prev/Next, or keyboard arrows)
  useEffect(() => {
    setInspector((prev) =>
      prev?.kind === "step" && prev.stepIndex !== clampedStepIdx
        ? { kind: "step", stepIndex: clampedStepIdx }
        : prev,
    );
  }, [clampedStepIdx]);

  const handleSwitchViewMode = (nextMode: "flow" | "mermaid") => {
    setViewMode(nextMode);
    if (nextMode === "flow") {
      setShowMermaidCode(false);
    }
    setInspector((prev) =>
      prev && (prev.kind === "screen" || prev.kind === "step") ? null : prev,
    );
  };

  // Keep active step visible in left rail
  useEffect(() => {
    activeStepBtnRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [clampedStepIdx, activeWalkthrough?.id]);

  // Keyboard navigation: Left/Right/Up/Down arrows & Esc to close inspector
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape" && inspector) {
        e.preventDefault();
        setInspector(null);
        return;
      }
      if (!activeWalkthrough || rawSteps.length === 0) return;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        const next = Math.min(rawSteps.length - 1, clampedStepIdx + 1);
        if (next !== clampedStepIdx) onSelectWalkthroughStep(activeWalkthrough.id, next, false);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        const prev = Math.max(0, clampedStepIdx - 1);
        if (prev !== clampedStepIdx) onSelectWalkthroughStep(activeWalkthrough.id, prev, false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeWalkthrough, rawSteps.length, clampedStepIdx, inspector, onSelectWalkthroughStep]);

  // ── Derive Participants & Normalized Hops ─────────────────────────────────
  const { participants, hops, leadInEdge } = useMemo(() => {
    if (!activeWalkthrough) {
      return {
        participants: [] as NormalizedParticipant[],
        hops: [] as NormalizedHop[],
        leadInEdge: null as { fromId: string; toId: string; label: string } | null,
      };
    }
    return normalizeWalkthroughGraph(activeWalkthrough, space, capability);
  }, [activeWalkthrough, space, capability]);

  // ── Generate Standard Mermaid Source ──────────────────────────────────────
  const mermaidCode = useMemo(() => {
    if (!activeWalkthrough) return "";
    return buildWalkthroughMermaid(activeWalkthrough, space, capability);
  }, [activeWalkthrough, space, capability]);

  const handleCopyMermaid = () => {
    if (!mermaidCode) return;
    navigator.clipboard?.writeText(mermaidCode).catch(() => {});
    setCopiedMermaid(true);
    setTimeout(() => setCopiedMermaid(false), 1800);
  };

  // ── Compute Flow Diagram Layout Coordinates (Generous H_GAP >= 300px) ─────
  const layout = useMemo(() => {
    const spine = participants.filter((p) => !isInfraKind(p.kind));
    const infra = participants.filter((p) => isInfraKind(p.kind));

    const pos = new Map<string, { x: number; y: number; w: number; h: number; cx: number; cy: number }>();

    // Stack multiple screens vertically in a single screen column so 2+ screens stay compact
    const columns: NormalizedParticipant[][] = [];
    let screenCol: NormalizedParticipant[] | null = null;
    for (const p of spine) {
      if (p.kind === "screen") {
        if (!screenCol) {
          screenCol = [p];
          columns.push(screenCol);
        } else {
          screenCol.push(p);
        }
      } else {
        columns.push([p]);
      }
    }

    const startX = 48;
    const colGapX = 148; // Plus node width (~210px) -> H_GAP pitch ~358px >= 300px
    const hasOverArcs = hops.some((h) => {
      const si = spine.findIndex((p) => p.id === h.fromId);
      const di = spine.findIndex((p) => p.id === h.toId);
      return si !== -1 && di !== -1 && Math.abs(si - di) > 1;
    });
    const hasSelfLoops = hops.some((h) => h.fromId === h.toId);
    const row1Y = hasOverArcs ? 124 : hasSelfLoops ? 104 : 64;

    const colDims = (col: NormalizedParticipant[]) => {
      const primary = col[0]!;
      const w = primary.kind === "actor" ? 116 : primary.kind === "screen" ? 204 : 212;
      const h = primary.kind === "actor" ? 98 : primary.kind === "screen" ? 100 : 98;
      return { w, h };
    };

    const maxColsPerRow = columns.length > 5 ? Math.ceil(columns.length / 2) : columns.length;
    const rows: NormalizedParticipant[][][] = [];
    for (let i = 0; i < columns.length; i += maxColsPerRow) {
      rows.push(columns.slice(i, i + maxColsPerRow));
    }

    let currentRowY = row1Y;
    let deepestSpineBottom = row1Y + 104;

    for (const rowCols of rows) {
      let cursorX = startX;
      let maxRowH = 100;
      for (const col of rowCols) {
        const { w, h } = colDims(col);
        const colTotalH = col.length * h + (col.length - 1) * 24;
        maxRowH = Math.max(maxRowH, colTotalH);
        col.forEach((p, stackIdx) => {
          const y = currentRowY + stackIdx * (h + 24);
          pos.set(p.id, { x: cursorX, y, w, h, cx: cursorX + w / 2, cy: y + h / 2 });
        });
        cursorX += w + colGapX;
      }
      deepestSpineBottom = currentRowY + maxRowH;
      currentRowY = deepestSpineBottom + 116;
    }

    // Dock each infra node beneath the spine service that interacts with it
    const infraY = deepestSpineBottom + 128;
    const desiredInfra = infra.map((p, idx) => {
      const connectedHop = hops.find(
        (h) => (h.toId === p.id && pos.has(h.fromId)) || (h.fromId === p.id && pos.has(h.toId)),
      );
      const anchorId = connectedHop
        ? connectedHop.toId === p.id
          ? connectedHop.fromId
          : connectedHop.toId
        : undefined;
      const anchorPos = anchorId ? pos.get(anchorId) : undefined;
      const w = p.kind === "topic" ? 224 : 196;
      const h = p.kind === "topic" ? 90 : 102;
      const idealCx = anchorPos ? anchorPos.cx : startX + 210 + idx * 240;
      return { p, w, h, idealCx };
    });

    desiredInfra.sort((a, b) => a.idealCx - b.idealCx);
    let lastRight = 32;
    for (const item of desiredInfra) {
      let x = Math.round(item.idealCx - item.w / 2);
      if (x < lastRight + 36) x = lastRight + 36;
      const y = item.p.kind === "topic" ? infraY + 10 : infraY;
      pos.set(item.p.id, { x, y, w: item.w, h: item.h, cx: x + item.w / 2, cy: y + item.h / 2 });
      lastRight = x + item.w;
    }

    let maxX = 820;
    let maxY = deepestSpineBottom + 96;
    for (const r of pos.values()) {
      maxX = Math.max(maxX, r.x + r.w + 56);
      maxY = Math.max(maxY, r.y + r.h + 84);
    }

    const pairBuckets = new Map<string, number[]>();
    hops.forEach((h, idx) => {
      if (h.fromId === h.toId) return;
      const key = [h.fromId, h.toId].sort().join("|");
      const arr = pairBuckets.get(key) ?? [];
      arr.push(idx);
      pairBuckets.set(key, arr);
    });
    const pairOffset = new Map<number, number>();
    for (const idxs of pairBuckets.values()) {
      const mid = (idxs.length - 1) / 2;
      idxs.forEach((stepIdx, posInPair) => {
        pairOffset.set(stepIdx, (posInPair - mid) * 48);
      });
    }

    return { spine, infra, pos, width: maxX, height: maxY, pairOffset };
  }, [participants, hops]);

  // ── Visual Mermaid Sequence Diagram Geometry (Requests + Responses) ───────
  const mermaidSequence = useMemo(() => buildMermaidSequenceRows(hops), [hops]);

  const mermaidLayout = useMemo(() => {
    const colW = 176;
    const startX = 36;
    const headerY = 20;
    const headerH = 62;
    const leadInH = leadInEdge ? 38 : 0;
    const firstRowY = headerY + headerH + 34 + leadInH;
    const colX = new Map<string, number>();
    participants.forEach((p, idx) => colX.set(p.id, startX + idx * colW + colW / 2));

    // Compute per-row Y positions with extra room for `alt` frames, DB notes & compact response rows
    const rowTops: number[] = [];
    const rowHeights: number[] = [];
    const rowArrowYs: number[] = [];
    let cursorY = firstRowY;
    for (const row of mermaidSequence.rows) {
      if (row.kind === "response") {
        const h = 42;
        rowTops.push(cursorY);
        rowHeights.push(h);
        rowArrowYs.push(cursorY + 24);
        cursorY += h;
      } else {
        const hasBranch = Boolean(row.hop.branchText);
        const hasNote = Boolean(row.hop.raw.store_diff);
        const h = 62 + (hasBranch ? 30 : 0) + (hasNote ? 24 : 0);
        rowTops.push(cursorY);
        rowHeights.push(h);
        rowArrowYs.push(cursorY + (hasBranch ? 44 : 28) + 4);
        cursorY += h;
      }
    }

    const footerY = cursorY + 20;
    const width = Math.max(760, startX * 2 + participants.length * colW);
    const height = footerY + headerH + 30;

    return {
      colW,
      headerY,
      headerH,
      leadInY: leadInEdge ? headerY + headerH + 26 : null,
      firstRowY,
      rowTops,
      rowHeights,
      rowArrowYs,
      footerY,
      colX,
      width,
      height,
    };
  }, [participants, mermaidSequence, leadInEdge]);

  const activeHop = hops[clampedStepIdx] ?? hops[0];

  // Enforce readable initial zoom (>= 0.62 on Flow, >= 0.68 on Sequence) anchored on Step 1 / top-left
  // right after InteractiveViewport's initial fitToView runs, while keeping the Fit button able to fit-all.
  useEffect(() => {
    if (!activeWalkthrough || hops.length === 0) return;
    const timer = window.setTimeout(() => {
      if (viewMode === "flow") {
        const firstHop = hops[clampedStepIdx] ?? hops[0];
        const src = firstHop ? layout.pos.get(firstHop.fromId) : undefined;
        const dst = firstHop ? layout.pos.get(firstHop.toId) : undefined;
        const anchorX = src && dst ? Math.min(src.x, dst.x) : 24;
        const anchorY = src && dst ? Math.min(src.y, dst.y) : 24;
        const boxW = src && dst ? Math.min(640, Math.max(360, Math.max(src.x + src.w, dst.x + dst.w) - anchorX + 80)) : 520;
        const boxH = src && dst ? Math.min(360, Math.max(220, Math.max(src.y + src.h, dst.y + dst.h) - anchorY + 80)) : 280;
        setFocusTarget({
          x: Math.max(0, anchorX - 24),
          y: Math.max(0, anchorY - 32),
          width: boxW,
          height: boxH,
          zoom: 0.72,
          animate: false,
          seq: Date.now(),
        });
      } else {
        setFocusTarget({
          x: 24,
          y: 12,
          width: Math.min(mermaidLayout.width - 48, 680),
          height: Math.min(mermaidLayout.height - 24, 340),
          zoom: 0.78,
          animate: false,
          seq: Date.now(),
        });
      }
    }, 45);
    return () => window.clearTimeout(timer);
  }, [capability.id, activeWalkthrough?.id, viewMode]);

  // Gently keep active hop in view when stepping
  useEffect(() => {
    if (!activeHop) return;
    if (viewMode === "flow") {
      const src = layout.pos.get(activeHop.fromId);
      const dst = layout.pos.get(activeHop.toId);
      if (!src || !dst) return;
      const minX = Math.min(src.x, dst.x) - 48;
      const minY = Math.min(src.y, dst.y) - 48;
      const maxX = Math.max(src.x + src.w, dst.x + dst.w) + 48;
      const maxY = Math.max(src.y + src.h, dst.y + dst.h) + 48;
      setFocusTarget({
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
        onlyIfOffscreen: true,
        animate: true,
        seq: Date.now(),
      });
    } else {
      const targetRowIdx = mermaidSequence.hopToRowIndex.get(clampedStepIdx) ?? clampedStepIdx;
      const rowY = mermaidLayout.rowTops[targetRowIdx];
      const rowH = mermaidLayout.rowHeights[targetRowIdx] ?? 64;
      if (rowY === undefined) return;
      setFocusTarget({
        x: 24,
        y: Math.max(0, rowY - 40),
        width: mermaidLayout.width - 48,
        height: rowH + 80,
        onlyIfOffscreen: true,
        animate: true,
        seq: Date.now(),
      });
    }
  }, [clampedStepIdx, activeWalkthrough?.id, viewMode]);

  const handleSelectStep = (idx: number, shouldOpenInspector = false) => {
    if (!activeWalkthrough) return;
    onSelectWalkthroughStep(activeWalkthrough.id, idx, false);
    if (shouldOpenInspector) {
      openInspector({ kind: "step", stepIndex: idx });
    }
  };

  const handleClickParticipant = (p: NormalizedParticipant) => {
    if (p.kind === "screen") {
      const stepMatchingScreen =
        activeHop?.screenId === p.id
          ? activeHop.raw
          : hops.find((h) => h.screenId === p.id)?.raw;
      openInspector({
        kind: "screen",
        screenId: p.id,
        state: stepMatchingScreen?.screen_state?.state ?? stepMatchingScreen?.consumer?.state,
        highlight: stepMatchingScreen?.screen_state?.highlight ?? stepMatchingScreen?.consumer?.highlight,
        userSees: stepMatchingScreen?.screen_state?.user_sees,
        changesSummary: stepMatchingScreen?.screen_state?.changes_summary,
      });
    } else if (isInfraKind(p.kind)) {
      const matchingHopIdx =
        activeHop && (activeHop.toId === p.id || activeHop.fromId === p.id)
          ? activeHop.index
          : hops.find((h) => h.toId === p.id || h.fromId === p.id)?.index;
      openInspector({ kind: "infra", entityId: p.id, stepIndex: matchingHopIdx });
    } else if (p.kind === "actor") {
      openInspector({ kind: "step", stepIndex: clampedStepIdx });
    } else {
      openInspector({ kind: "service", entityId: p.id });
    }
  };

  const resolveStepTarget = (id: string, kind: ResolvedTarget["kind"]): ResolvedTarget => {
    const meta = resolveEntityMeta(space, capability, id);
    return {
      id,
      owner: meta.component?.component.name ?? meta.system?.system.name ?? meta.subtitle,
      label: meta.name,
      kind,
    };
  };

  if (!activeWalkthrough || rawSteps.length === 0) {
    return (
      <div className="wt-shell">
        <div className="wt-empty-state">
          <Workflow size={28} color="var(--text-faint)" />
          <h3 style={{ margin: 0, fontSize: 15, color: "var(--text)" }}>
            No Walkthrough Scenarios Defined Yet
          </h3>
          <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)", lineHeight: 1.5 }}>
            Add an end-to-end walkthrough to trace how users, screens, services, databases, and queues collaborate step by step.
          </p>
        </div>
      </div>
    );
  }

  // ── Render Contextual Slide-Over Inspector ────────────────────────────────
  const renderInspector = () => {
    if (!inspector) return null;

    // MODE A: Arrow / Step / API & Logic Inspector
    if (inspector.kind === "step") {
      const hop = hops[inspector.stepIndex] ?? activeHop;
      if (!hop) return null;
      const st = hop.raw;
      const fromMeta = resolveEntityMeta(space, capability, hop.fromId);
      const toMeta = resolveEntityMeta(space, capability, hop.toId);
      const lookedUp = findEndpointAndHandler(capability, toMeta.component, st);

      const method = st.api_diff?.method ?? lookedUp.endpointMethod;
      const path = st.api_diff?.path ?? lookedUp.endpointPath;
      const reqFields = mergeFieldsWithSchema(lookedUp.requestSchema, st.api_diff?.request_fields);
      const resFields = mergeFieldsWithSchema(lookedUp.responseSchema, st.api_diff?.response_fields);
      const dataDeltaEntries = st.data_delta?.fields ? Object.entries(st.data_delta.fields) : [];

      const matchingRules = (capability.topology?.business_rules ?? []).filter(
        (r) =>
          r.where === hop.toId ||
          r.where === hop.fromId ||
          (st.rule && (r.id === st.rule || r.logic.toLowerCase().includes(st.rule.toLowerCase()))),
      );

      const procMap = new Map<string, HandlerDef>();
      for (const proc of toMeta.component?.handlers.procedures ?? []) {
        procMap.set(proc.id, proc);
      }

      // Resolve inline Consumer UI preview if step references a screen
      const inlineScreenSpec: CapabilityDesignScreenSpec | null = hop.screenId
        ? (() => {
            const found = capability.design?.screens?.find((s) => s.screen === hop.screenId);
            if (found) return found;
            const sMeta = resolveEntityMeta(space, capability, hop.screenId);
            return {
              screen: hop.screenId,
              title: sMeta.name,
              change_kind: sMeta.changeKind ?? "unchanged",
              summary: st.screen_state?.changes_summary ?? sMeta.summary ?? `${sMeta.name} in the consumer journey.`,
              medium: { kind: "ast-blueprint", note: st.screen_state?.user_sees ?? sMeta.summary },
            };
          })()
        : null;

      // Determine best entity for "View Full Service (With Plan)" CTA
      const targetMeta =
        toMeta.existsInSpace && toMeta.kind !== "actor"
          ? toMeta
          : fromMeta.existsInSpace && fromMeta.kind !== "actor"
            ? fromMeta
            : null;
      const targetOpenTab =
        targetMeta && (targetMeta.kind === "store" || targetMeta.kind === "cache") ? "data" : "entrypoints";

      return (
        <aside className="wt-inspector" data-no-pan>
          <div className="wt-inspector-header">
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 4 }}>
                <span className="badge indigo">Step {hop.numberLabel}</span>
                {hop.diff !== "unchanged" && (
                  <span className={`wt-diff-pill ${hop.diff}`}>{diffBadgeText(hop.diff)}</span>
                )}
                {stepDeltaByNum.get(st.step) && (
                  <RevDeltaPill kind={stepDeltaByNum.get(st.step)!.kind} />
                )}
              </div>
              <div style={{ fontWeight: 700, fontSize: 14.5, color: "var(--text)", lineHeight: 1.3 }}>
                {renderInlineText(hop.title)}
              </div>
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 3 }}>
                {fromMeta.name} → {toMeta.name}
              </div>
            </div>
            <button type="button" className="icon-btn" onClick={() => setInspector(null)} title="Close inspector">
              <X size={16} />
            </button>
          </div>

          <div className="wt-inspector-body">
            {stepDeltaByNum.get(st.step) && (() => {
              const sd = stepDeltaByNum.get(st.step)!;
              return (
                <div className="wt-inspector-section rev-delta-card">
                  <div className="wt-inspector-section-title" style={{ color: "var(--rev-delta-ink)" }}>
                    <span>Changed in this Revision</span>
                    <RevDeltaPill kind={sd.kind} />
                  </div>
                  {sd.changed_fields && sd.changed_fields.length > 0 ? (
                    <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                      {sd.changed_fields.map((f) => (
                        <span key={f} className="rev-was-now">
                          {f} updated
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p style={{ margin: 0, fontSize: 12, color: "var(--text-muted)" }}>
                      {sd.kind === "added"
                        ? "New step added in this revision."
                        : "Step updated in this revision."}
                    </p>
                  )}
                </div>
              );
            })()}

            {/* Plain-English Step Summary */}
            {hop.detail && !st.api_diff?.summary && (
              <div className="wt-inspector-section">
                <div className="wt-inspector-section-title">What Happens Here</div>
                <p style={{ margin: 0, fontSize: 12.5, color: "var(--text)", lineHeight: 1.5 }}>
                  {renderInlineText(hop.detail)}
                </p>
              </div>
            )}

            {/* Business Rule / Branch Condition callout (if / then / else) */}
            {hop.branchText && (
              <div
                className="wt-inspector-section"
                style={{ background: "var(--amber-soft)", borderColor: "var(--amber-border)" }}
              >
                <div className="wt-inspector-section-title" style={{ color: "var(--amber-ink)" }}>
                  <span>
                    <GitBranch size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                    Business Rule / Branch
                  </span>
                </div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)" }}>
                  {renderInlineText(hop.branchText)}
                </div>
                {hop.branchOutcome && (
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    <strong>Otherwise:</strong> {renderInlineText(hop.branchOutcome)}
                  </div>
                )}
              </div>
            )}

            {/* Inline Consumer UI Preview when screen_ref is present */}
            {inlineScreenSpec && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="wt-inspector-section-title" style={{ padding: "0 2px" }}>
                  <span>Consumer UI Preview</span>
                  <button
                    type="button"
                    className="wt-bar-btn"
                    style={{ padding: "2px 8px", fontSize: 11 }}
                    onClick={() => onNavigateTab("design")}
                  >
                    Open in Consumer Experience <ArrowRight size={11} />
                  </button>
                </div>
                <ScreenStage
                  space={space}
                  capability={capability}
                  screen={inlineScreenSpec}
                  initialState={st.screen_state?.state ?? st.consumer?.state}
                  highlight={st.screen_state?.highlight ?? st.consumer?.highlight}
                  activeRevId={activeRevId}
                  baseRevId={baseRevId}
                  revDiffActive={Boolean(revDiff)}
                  theme={theme}
                  compact
                  userSees={st.screen_state?.user_sees}
                  changesSummary={st.screen_state?.changes_summary}
                />
              </div>
            )}

            {/* 1. API Request / Response Diff */}
            {(method || path || reqFields.length > 0 || resFields.length > 0 || st.api_diff?.summary) && (
              <div className="wt-inspector-section">
                <div className="wt-inspector-section-title">
                  <span>API Contract & Diff</span>
                  {toMeta.component && (
                    <span style={{ fontWeight: 500, textTransform: "none" }}>{toMeta.name}</span>
                  )}
                </div>

                {(method || path) && (
                  <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                    {method && <span className={`wt-method-badge ${methodBadgeClass(method)}`}>{method}</span>}
                    {path && <span className="mono" style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>{path}</span>}
                  </div>
                )}

                {(st.api_diff?.summary ?? lookedUp.endpointSummary) && (
                  <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
                    {renderInlineText(st.api_diff?.summary ?? lookedUp.endpointSummary)}
                  </p>
                )}

                {reqFields.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-faint)" }}>Request Fields</div>
                    <div className="wt-field-table-wrap">
                      <table className="wt-field-table">
                        <thead>
                          <tr>
                            <th>Field</th>
                            <th>Type</th>
                            <th>Change</th>
                          </tr>
                        </thead>
                        <tbody>
                          {reqFields.map((f, i) => (
                            <tr key={`req-${f.name}-${i}`} className={f.diff !== "unchanged" ? `diff-${f.diff}` : undefined}>
                              <td className="mono" style={{ fontWeight: f.diff !== "unchanged" ? 700 : 500 }}>
                                <div>{f.name}</div>
                                {f.sensitivity === "secret" && (
                                  <span className="wt-sens-pill secret" title="Sensitive value — stripped from logs, events, and responses"><Lock size={9} /> Secret / Stripped</span>
                                )}
                                {f.sensitivity === "pii" && (
                                  <span className="wt-sens-pill pii"><ShieldAlert size={9} /> PII</span>
                                )}
                                {f.note && <div style={{ fontFamily: "var(--sans)", fontSize: 11, color: "var(--text-muted)", fontWeight: 400 }}>{f.note}</div>}
                              </td>
                              <td className="mono" style={{ color: "var(--text-muted)", fontSize: 11.5 }}>{f.type ?? "—"}</td>
                              <td><span className={`wt-diff-pill ${f.diff}`}>{diffBadgeText(f.diff)}</span></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {resFields.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-faint)" }}>Response Fields</div>
                    <div className="wt-field-table-wrap">
                      <table className="wt-field-table">
                        <thead>
                          <tr>
                            <th>Field</th>
                            <th>Type</th>
                            <th>Change</th>
                          </tr>
                        </thead>
                        <tbody>
                          {resFields.map((f, i) => (
                            <tr key={`res-${f.name}-${i}`} className={f.diff !== "unchanged" ? `diff-${f.diff}` : undefined}>
                              <td className="mono" style={{ fontWeight: f.diff !== "unchanged" ? 700 : 500 }}>
                                <div>{f.name}</div>
                                {f.sensitivity === "secret" && (
                                  <span className="wt-sens-pill secret" title="Sensitive value — stripped from logs, events, and responses"><Lock size={9} /> Secret / Stripped</span>
                                )}
                                {f.sensitivity === "pii" && (
                                  <span className="wt-sens-pill pii"><ShieldAlert size={9} /> PII</span>
                                )}
                                {f.note && <div style={{ fontFamily: "var(--sans)", fontSize: 11, color: "var(--text-muted)", fontWeight: 400 }}>{f.note}</div>}
                              </td>
                              <td className="mono" style={{ color: "var(--text-muted)", fontSize: 11.5 }}>{f.type ?? "—"}</td>
                              <td><span className={`wt-diff-pill ${f.diff}`}>{diffBadgeText(f.diff)}</span></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Inline Database / Store Diff when present */}
            {st.store_diff && (
              <div className="wt-inspector-section">
                <div className="wt-inspector-section-title">
                  <span>
                    <Database size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                    Database Change · {st.store_diff.table ?? resolveEntityMeta(space, capability, st.store_diff.store).name}
                  </span>
                  {st.store_diff.op && <span className="badge">{st.store_diff.op}</span>}
                </div>
                {st.store_diff.summary && (
                  <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
                    {renderInlineText(st.store_diff.summary)}
                  </p>
                )}
                {st.store_diff.columns && st.store_diff.columns.length > 0 && (
                  <div className="wt-field-table-wrap">
                    <table className="wt-field-table">
                      <thead>
                        <tr>
                          <th>Column</th>
                          <th>Type</th>
                          <th>Change</th>
                        </tr>
                      </thead>
                      <tbody>
                        {st.store_diff.columns.map((c, idx) => (
                          <tr key={idx} className={c.diff !== "unchanged" ? `diff-${c.diff}` : undefined}>
                            <td className="mono" style={{ fontWeight: c.diff !== "unchanged" ? 700 : 500 }}>
                              {c.name}
                              {c.note && <div style={{ fontFamily: "var(--sans)", fontSize: 11, color: "var(--text-muted)", fontWeight: 400 }}>{c.note}</div>}
                            </td>
                            <td className="mono" style={{ color: "var(--text-muted)" }}>{c.type ?? "—"}</td>
                            <td><span className={`wt-diff-pill ${c.diff}`}>{diffBadgeText(c.diff)}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Data Delta flowing on this hop */}
            {dataDeltaEntries.length > 0 && (
              <div className="wt-inspector-section">
                <div className="wt-inspector-section-title">
                  <span>Data Flowing on This Hop</span>
                  {st.data_delta?.concept && <span>{humanizeId(st.data_delta.concept)}</span>}
                </div>
                <div className="wt-kv-grid">
                  {dataDeltaEntries.map(([k, v]) => (
                    <div key={k} style={{ display: "contents" }}>
                      <div className="wt-kv-label mono">{k}</div>
                      <div className="wt-kv-value mono" style={{ fontSize: 11.5 }}>
                        {typeof v === "string" ? v : JSON.stringify(v)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 2. Underlying Logic */}
            {(st.api_diff?.logic_summary ||
              (st.api_diff?.logic_steps && st.api_diff.logic_steps.length > 0) ||
              matchingRules.length > 0 ||
              lookedUp.handler) && (
              <div className="wt-inspector-section">
                <div className="wt-inspector-section-title">
                  <span>Underlying Logic in {toMeta.name}</span>
                </div>

                {st.api_diff?.logic_summary && (
                  <p style={{ margin: 0, fontSize: 12.5, color: "var(--text)", lineHeight: 1.5 }}>
                    {renderInlineText(st.api_diff.logic_summary)}
                  </p>
                )}

                {st.api_diff?.logic_steps && st.api_diff.logic_steps.length > 0 && (
                  <ol className="wt-logic-list">
                    {st.api_diff.logic_steps.map((ls, idx) => (
                      <li key={idx} className="wt-logic-item">
                        <span className="wt-logic-idx">{idx + 1}</span>
                        <span>{renderInlineText(ls)}</span>
                      </li>
                    ))}
                  </ol>
                )}

                {matchingRules.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-faint)" }}>Business Rules</div>
                    {matchingRules.map((r) => (
                      <div key={r.id} className="wt-work-slice">
                        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>{humanizeId(r.id)}</div>
                        <div className="wt-work-slice-summary">{renderInlineText(r.logic)}</div>
                      </div>
                    ))}
                  </div>
                )}

                {lookedUp.handler && lookedUp.handler.steps.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-faint)" }}>
                      Service Handler Flow ({humanizeId(lookedUp.handler.id)})
                    </div>
                    <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: 8 }}>
                      <StepTreeView
                        steps={lookedUp.handler.steps}
                        resolveTarget={resolveStepTarget}
                        proceduresById={procMap}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Quick cross-links & Primary "View Full Service (With Plan)" CTA */}
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              {st.store_diff && (
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ width: "100%", justifyContent: "center" }}
                  onClick={() =>
                    setInspector({ kind: "infra", entityId: st.store_diff!.store, stepIndex: hop.index })
                  }
                >
                  <Database size={14} /> Inspect {resolveEntityMeta(space, capability, st.store_diff.store).name} Schema
                </button>
              )}
              {targetMeta && (
                <button
                  type="button"
                  className="primary-btn"
                  style={{ width: "100%", justifyContent: "center" }}
                  onClick={() =>
                    onOpenEntity(targetMeta.component?.id ?? targetMeta.id, { tab: targetOpenTab })
                  }
                >
                  View Full Service (With Capability Changes) <ArrowUpRight size={14} />
                </button>
              )}
            </div>
          </div>
        </aside>
      );
    }

    // MODE B: Screen Node Inspector
    if (inspector.kind === "screen") {
      const meta = resolveEntityMeta(space, capability, inspector.screenId);
      const foundDesignScreen = capability.design?.screens?.find((s) => s.screen === inspector.screenId);
      const screenSpec: CapabilityDesignScreenSpec = foundDesignScreen ?? {
        screen: inspector.screenId,
        title: meta.name,
        change_kind: meta.changeKind ?? "unchanged",
        summary: inspector.changesSummary ?? meta.summary ?? `${meta.name} in the consumer journey.`,
        medium: { kind: "ast-blueprint", note: inspector.userSees ?? meta.summary },
      };

      return (
        <aside className="wt-inspector" data-no-pan>
          <div className="wt-inspector-header">
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                <span className="badge indigo">Screen Preview</span>
                {screenSpec.change_kind !== "unchanged" && (
                  <span className={`wt-diff-pill ${screenSpec.change_kind}`}>
                    {diffBadgeText(screenSpec.change_kind)}
                  </span>
                )}
              </div>
              <div style={{ fontWeight: 700, fontSize: 15, color: "var(--text)" }}>
                {screenSpec.title ?? meta.name}
              </div>
              {screenSpec.route && (
                <div className="mono" style={{ fontSize: 11.5, color: "var(--text-faint)", marginTop: 2 }}>
                  {screenSpec.route}
                </div>
              )}
            </div>
            <button type="button" className="icon-btn" onClick={() => setInspector(null)} title="Close inspector">
              <X size={16} />
            </button>
          </div>

          <div className="wt-inspector-body">
            <ScreenStage
              space={space}
              capability={capability}
              screen={screenSpec}
              initialState={inspector.state}
              highlight={inspector.highlight}
              activeRevId={activeRevId}
              baseRevId={baseRevId}
              revDiffActive={Boolean(revDiff)}
              theme={theme}
              compact
              userSees={inspector.userSees}
              changesSummary={inspector.changesSummary}
            />

            {screenSpec.what_changed && screenSpec.what_changed.length > 0 && (
              <div className="wt-inspector-section">
                <div className="wt-inspector-section-title">What Changed on This Screen</div>
                <ul className="cx-bullet-list">
                  {screenSpec.what_changed.map((item, idx) => (
                    <li key={idx}>{renderInlineText(item)}</li>
                  ))}
                </ul>
              </div>
            )}

            <button
              type="button"
              className="primary-btn"
              style={{ width: "100%", justifyContent: "center" }}
              onClick={() => onNavigateTab("design")}
            >
              Open Full Screen in Consumer Experience <ArrowRight size={14} />
            </button>
          </div>
        </aside>
      );
    }

    // MODE C: Database Cylinder / Cache / Queue Inspector
    if (inspector.kind === "infra") {
      const meta = resolveEntityMeta(space, capability, inspector.entityId);
      const stepStoreDiff =
        inspector.stepIndex !== undefined ? hops[inspector.stepIndex]?.raw.store_diff : undefined;

      // Cache inspector
      if (meta.kind === "cache") {
        const cacheSpec = capability.data?.caches_and_ephemeral?.find((c) => c.id === inspector.entityId);
        return (
          <aside className="wt-inspector" data-no-pan>
            <div className="wt-inspector-header">
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                  <span className="badge teal">Cache / Ephemeral</span>
                  {cacheSpec?.change_kind && cacheSpec.change_kind !== "unchanged" && (
                    <span className={`wt-diff-pill ${cacheSpec.change_kind}`}>
                      {diffBadgeText(cacheSpec.change_kind)}
                    </span>
                  )}
                </div>
                <div style={{ fontWeight: 700, fontSize: 15, color: "var(--text)" }}>{meta.name}</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>{meta.subtitle}</div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setInspector(null)} title="Close inspector">
                <X size={16} />
              </button>
            </div>

            <div className="wt-inspector-body">
              {cacheSpec ? (
                <div className="wt-inspector-section">
                  <div className="wt-inspector-section-title">Cache Contract & Invalidation</div>
                  <div className="wt-kv-grid">
                    <div className="wt-kv-label">Holds</div>
                    <div className="wt-kv-value">{cacheSpec.holds}</div>
                    <div className="wt-kv-label">Source of Truth</div>
                    <div className="wt-kv-value">{resolveEntityMeta(space, capability, cacheSpec.source_of_truth).name}</div>
                    <div className="wt-kv-label">TTL & Invalidation</div>
                    <div className="wt-kv-value">{cacheSpec.ttl_and_invalidation}</div>
                    {cacheSpec.cold_start_recovery && (
                      <>
                        <div className="wt-kv-label">Cold Start</div>
                        <div className="wt-kv-value">{cacheSpec.cold_start_recovery}</div>
                      </>
                    )}
                    {cacheSpec.key_pattern && (
                      <>
                        <div className="wt-kv-label">Key Pattern</div>
                        <div className="wt-kv-value mono" style={{ fontSize: 11.5 }}>{cacheSpec.key_pattern}</div>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="wt-inspector-section">
                  <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)" }}>
                    {meta.summary ?? "Ephemeral cache used during this walkthrough."}
                  </p>
                </div>
              )}

              <button
                type="button"
                className="secondary-btn"
                style={{ width: "100%", justifyContent: "center" }}
                onClick={() => onNavigateTab("system")}
              >
                See Data & Caches in Systems & Data <ArrowRight size={14} />
              </button>
              {meta.existsInSpace && (
                <button
                  type="button"
                  className="primary-btn"
                  style={{ width: "100%", justifyContent: "center" }}
                  onClick={() => onOpenEntity(inspector.entityId, { tab: "data" })}
                >
                  View Full Service (With Capability Changes) <ArrowUpRight size={14} />
                </button>
              )}
            </div>
          </aside>
        );
      }

      // Queue / Topic inspector
      if (meta.kind === "topic") {
        const topic = meta.topic;
        const projections = (capability.data?.in_motion ?? []).filter(
          (p) => p.transport === inspector.entityId || p.id === inspector.entityId,
        );
        const eventChanges = (capability.topology?.components ?? []).flatMap((c) => {
          const serviceName = resolveEntityMeta(space, capability, c.target).name;
          return (c.work_items ?? []).flatMap((w) =>
            (w.event_changes ?? [])
              .filter((e) => e.topic === inspector.entityId)
              .map((ev) => ({ ...ev, serviceName })),
          );
        });

        return (
          <aside className="wt-inspector" data-no-pan>
            <div className="wt-inspector-header">
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                  <span className="badge violet">Message Queue / Event Stream</span>
                  {meta.changeKind && meta.changeKind !== "unchanged" && (
                    <span className={`wt-diff-pill ${meta.changeKind}`}>
                      {diffBadgeText(meta.changeKind)}
                    </span>
                  )}
                </div>
                <div style={{ fontWeight: 700, fontSize: 15, color: "var(--text)" }}>{meta.name}</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>{meta.subtitle}</div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setInspector(null)} title="Close inspector">
                <X size={16} />
              </button>
            </div>

            <div className="wt-inspector-body">
              {eventChanges.map((ev, idx) => (
                <div key={idx} className="wt-inspector-section">
                  <div className="wt-inspector-section-title">
                    <span style={{ textTransform: "none", letterSpacing: 0, fontSize: 12, color: "var(--text)" }}>
                      <strong>{ev.serviceName}</strong>{" "}
                      {ev.direction === "publishes" ? "publishes" : "consumes"}{" "}
                      {humanizeId(ev.event)}
                    </span>
                    <span className={`wt-diff-pill ${ev.change_kind}`}>{diffBadgeText(ev.change_kind)}</span>
                  </div>
                  {ev.summary && <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)" }}>{renderInlineText(ev.summary)}</p>}
                  {ev.fields && ev.fields.length > 0 && (
                    <div className="wt-field-table-wrap">
                      <table className="wt-field-table">
                        <thead>
                          <tr>
                            <th>Field</th>
                            <th>Type</th>
                            <th>Change</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ev.fields.map((f, fi) => (
                            <tr key={fi} className={f.diff !== "unchanged" ? `diff-${f.diff}` : undefined}>
                              <td className="mono">
                                {f.name}
                                {f.sensitivity === "secret" && (
                                  <div>
                                    <span
                                      className="wt-sens-pill secret"
                                      title="Sensitive value — stripped from logs, events, and responses"
                                    >
                                      <Lock size={9} /> Secret / Stripped
                                    </span>
                                  </div>
                                )}
                              </td>
                              <td className="mono" style={{ color: "var(--text-muted)" }}>{f.type ?? "—"}</td>
                              <td><span className={`wt-diff-pill ${f.diff}`}>{diffBadgeText(f.diff)}</span></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}

              {projections.map((proj) => {
                const includedFields = Array.from(
                  new Set([
                    ...(proj.fields ?? []).map((f) => cleanFieldRef(f.name).field),
                    ...(proj.projects ?? []).flatMap((p) => (p.picks ?? []).map((pk) => cleanFieldRef(pk).field)),
                  ]),
                );
                const strippedFields = Array.from(
                  new Set((proj.projects ?? []).flatMap((p) => (p.omits ?? []).map((om) => cleanFieldRef(om).field))),
                );
                return (
                  <div key={proj.id} className="wt-inspector-section">
                    <div className="wt-inspector-section-title">
                      <span>Event Payload: {humanizeId(proj.id)}</span>
                      {proj.change_kind && proj.change_kind !== "unchanged" && (
                        <span className={`wt-diff-pill ${proj.change_kind}`}>{diffBadgeText(proj.change_kind)}</span>
                      )}
                    </div>
                    <div className="wt-kv-grid">
                      {proj.audience && proj.audience.length > 0 && (
                        <>
                          <div className="wt-kv-label">Read by</div>
                          <div className="wt-kv-value">
                            {proj.audience.map((a) => resolveEntityMeta(space, capability, a).name).join(", ")}
                          </div>
                        </>
                      )}
                      {includedFields.length > 0 && (
                        <>
                          <div className="wt-kv-label">Fields sent</div>
                          <div className="wt-kv-value mono">{includedFields.join(", ")}</div>
                        </>
                      )}
                      {proj.partition_key && (
                        <>
                          <div className="wt-kv-label">Ordered per</div>
                          <div className="wt-kv-value mono">{proj.partition_key}</div>
                        </>
                      )}
                      {proj.idempotency_key && (
                        <>
                          <div className="wt-kv-label">Deduplicated</div>
                          <div className="wt-kv-value mono">{proj.idempotency_key}</div>
                        </>
                      )}
                    </div>
                    {strippedFields.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 4 }}>
                        {strippedFields.map((om) => (
                          <span key={om} className="wt-sens-pill secret">
                            <Lock size={9} /> Kept private: {om}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {topic && (topic.messages ?? []).length > 0 && (
                <div className="wt-inspector-section">
                  <div className="wt-inspector-section-title">Messages on This Stream</div>
                  {(topic.messages ?? []).map((m) => (
                    <div key={m.id} className="wt-work-slice">
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <strong style={{ fontSize: 12.5 }}>{humanizeId(m.id)}</strong>
                        <span className="badge">{m.semantics}</span>
                      </div>
                      {m.summary && <div className="wt-work-slice-summary">{m.summary}</div>}
                    </div>
                  ))}
                </div>
              )}

              {meta.existsInSpace && (
                <button
                  type="button"
                  className="primary-btn"
                  style={{ width: "100%", justifyContent: "center" }}
                  onClick={() => onOpenEntity(inspector.entityId)}
                >
                  View Full Service (With Capability Changes) <ArrowUpRight size={14} />
                </button>
              )}
            </div>
          </aside>
        );
      }

      // Database / Store inspector
      const atRest = capability.data?.at_rest?.find((d) => d.store === inspector.entityId);
      const storeRecords = meta.store?.records ?? [];
      const dataWorkChanges = (capability.topology?.components ?? []).flatMap((c) =>
        (c.work_items ?? []).flatMap((w) =>
          (w.data_changes ?? []).filter((d) => d.store === inspector.entityId),
        ),
      );

      return (
        <aside className="wt-inspector" data-no-pan>
          <div className="wt-inspector-header">
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                <span className="badge teal">Database / Store</span>
                {meta.changeKind && meta.changeKind !== "unchanged" && (
                  <span className={`wt-diff-pill ${meta.changeKind}`}>
                    {diffBadgeText(meta.changeKind)}
                  </span>
                )}
              </div>
              <div style={{ fontWeight: 700, fontSize: 15, color: "var(--text)" }}>{meta.name}</div>
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>{meta.subtitle}</div>
            </div>
            <button type="button" className="icon-btn" onClick={() => setInspector(null)} title="Close inspector">
              <X size={16} />
            </button>
          </div>

          <div className="wt-inspector-body">
            {stepStoreDiff && stepStoreDiff.store === inspector.entityId && (
              <div className="wt-inspector-section">
                <div className="wt-inspector-section-title">
                  <span>Changed in This Step{stepStoreDiff.table ? ` · ${stepStoreDiff.table}` : ""}</span>
                  {stepStoreDiff.op && <span className="badge">{stepStoreDiff.op}</span>}
                </div>
                {stepStoreDiff.summary && (
                  <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)" }}>{stepStoreDiff.summary}</p>
                )}
                {stepStoreDiff.columns && stepStoreDiff.columns.length > 0 && (
                  <div className="wt-field-table-wrap">
                    <table className="wt-field-table">
                      <thead>
                        <tr>
                          <th>Column</th>
                          <th>Type</th>
                          <th>Change</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stepStoreDiff.columns.map((c, idx) => (
                          <tr key={idx} className={c.diff !== "unchanged" ? `diff-${c.diff}` : undefined}>
                            <td className="mono" style={{ fontWeight: c.diff !== "unchanged" ? 700 : 500 }}>
                              {c.name}
                              {c.note && <div style={{ fontFamily: "var(--sans)", fontSize: 11, color: "var(--text-muted)", fontWeight: 400 }}>{c.note}</div>}
                            </td>
                            <td className="mono" style={{ color: "var(--text-muted)" }}>{c.type ?? "—"}</td>
                            <td><span className={`wt-diff-pill ${c.diff}`}>{diffBadgeText(c.diff)}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {atRest?.schema_changes && atRest.schema_changes.length > 0 && (
              <div className="wt-inspector-section">
                <div className="wt-inspector-section-title">Schema Changes</div>
                {atRest.schema_changes.map((sc, idx) => (
                  <div key={idx} className="wt-work-slice">
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                      <strong className="mono" style={{ fontSize: 12.5 }}>{sc.table}</strong>
                      {sc.op && <span className="wt-diff-pill added">{sc.op}</span>}
                    </div>
                    {sc.add_columns && sc.add_columns.length > 0 && (
                      <div className="wt-field-table-wrap" style={{ marginTop: 4 }}>
                        <table className="wt-field-table">
                          <tbody>
                            {sc.add_columns.map((col, ci) => (
                              <tr key={ci} className="diff-added">
                                <td className="mono" style={{ fontWeight: 700 }}>{col.name}</td>
                                <td className="mono" style={{ color: "var(--text-muted)" }}>{col.type}</td>
                                <td><span className="wt-diff-pill added">+ Added</span></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {sc.add_indexes && sc.add_indexes.length > 0 && (
                      <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 4 }}>
                        <strong>Indexes:</strong> {sc.add_indexes.map((ix) => `${ix.name} (${ix.columns.join(", ")})`).join(" · ")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {dataWorkChanges.map((dc, idx) => (
              <div key={idx} className="wt-inspector-section">
                <div className="wt-inspector-section-title">
                  <span>Table: {dc.table}</span>
                  <span className={`wt-diff-pill ${dc.change_kind}`}>{diffBadgeText(dc.change_kind)}</span>
                </div>
                {dc.summary && <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)" }}>{dc.summary}</p>}
                {dc.columns && dc.columns.length > 0 && (
                  <div className="wt-field-table-wrap">
                    <table className="wt-field-table">
                      <tbody>
                        {dc.columns.map((c, ci) => (
                          <tr key={ci} className={c.diff !== "unchanged" ? `diff-${c.diff}` : undefined}>
                            <td className="mono" style={{ fontWeight: 600 }}>{c.name}</td>
                            <td className="mono" style={{ color: "var(--text-muted)" }}>{c.type ?? "—"}</td>
                            <td><span className={`wt-diff-pill ${c.diff}`}>{diffBadgeText(c.diff)}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}

            {storeRecords.length > 0 && (
              <div className="wt-inspector-section">
                <div className="wt-inspector-section-title">
                  <span>Modeled Tables ({storeRecords.length})</span>
                </div>
                {storeRecords.slice(0, 4).map((rec) => (
                  <div key={rec.id} className="wt-work-slice">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong className="mono" style={{ fontSize: 12.5 }}>{rec.table ?? humanizeId(rec.id)}</strong>
                      <span className="badge">{rec.fields.length} cols</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                      {rec.fields.slice(0, 6).map((f) => f.name).join(", ")}
                      {rec.fields.length > 6 ? ` +${rec.fields.length - 6} more` : ""}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {meta.existsInSpace && (
              <button
                type="button"
                className="primary-btn"
                style={{ width: "100%", justifyContent: "center" }}
                onClick={() => onOpenEntity(inspector.entityId, { tab: "data" })}
              >
                View Full Service (With Capability Changes) <ArrowUpRight size={14} />
              </button>
            )}
          </div>
        </aside>
      );
    }

    // MODE D: Service / App / External / System Inspector
    const meta = resolveEntityMeta(space, capability, inspector.entityId);
    const topoSpec = capability.topology?.components.find((c) => c.target === inspector.entityId);
    const compRules = (capability.topology?.business_rules ?? []).filter((r) => r.where === inspector.entityId);

    return (
      <aside className="wt-inspector" data-no-pan>
        <div className="wt-inspector-header">
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
              <span className="badge indigo">{meta.kind === "external" ? "External System" : meta.kind === "app" ? "Application" : "Service"}</span>
              {meta.changeKind && meta.changeKind !== "unchanged" && (
                <span className={`wt-diff-pill ${meta.changeKind}`}>{diffBadgeText(meta.changeKind)}</span>
              )}
            </div>
            <div style={{ fontWeight: 700, fontSize: 15, color: "var(--text)" }}>{meta.name}</div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
              {meta.system ? `${meta.system.system.name} · ` : ""}
              {meta.subtitle}
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={() => setInspector(null)} title="Close inspector">
            <X size={16} />
          </button>
        </div>

        <div className="wt-inspector-body">
          <div className="wt-inspector-section">
            <div className="wt-inspector-section-title">What It Does & Why It Exists</div>
            <p style={{ margin: 0, fontSize: 13, color: "var(--text)", lineHeight: 1.5 }}>
              {renderInlineText(
                meta.component?.component.does ??
                  meta.external?.external.summary ??
                  meta.summary ??
                  "Participates in this capability walkthrough.",
              )}
            </p>
            {meta.system?.system.purpose && (
              <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.45, paddingTop: 4, borderTop: "1px solid var(--border)" }}>
                <strong>Owning System ({meta.system.system.name}):</strong> {renderInlineText(meta.system.system.purpose)}
              </div>
            )}
          </div>

          {topoSpec && (
            <div className="wt-inspector-section">
              <div className="wt-inspector-section-title">How This Capability Changes It</div>
              {topoSpec.summary && (
                <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
                  {renderInlineText(topoSpec.summary)}
                </p>
              )}
              {topoSpec.work_items && topoSpec.work_items.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                  {topoSpec.work_items.map((w) => (
                    <div key={w.number} className="wt-work-slice">
                      <div className="wt-work-slice-head">
                        <span className="wt-work-slice-num">{w.number}</span>
                        <span>{w.title}</span>
                      </div>
                      <div className="wt-work-slice-summary">{renderInlineText(w.summary)}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {compRules.length > 0 && (
            <div className="wt-inspector-section">
              <div className="wt-inspector-section-title">Business Rules Enforced Here</div>
              {compRules.map((r) => (
                <div key={r.id} className="wt-work-slice">
                  <strong style={{ fontSize: 12 }}>{humanizeId(r.id)}</strong>
                  <div className="wt-work-slice-summary">{renderInlineText(r.logic)}</div>
                </div>
              ))}
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            <button
              type="button"
              className="secondary-btn"
              style={{ width: "100%", justifyContent: "center" }}
              onClick={() => onNavigateTab("system")}
            >
              See Full Work Breakdown in Systems & Data <ArrowRight size={14} />
            </button>
            {meta.existsInSpace && (
              <button
                type="button"
                className="primary-btn"
                style={{ width: "100%", justifyContent: "center" }}
                onClick={() => onOpenEntity(inspector.entityId, { tab: "entrypoints" })}
              >
                View Full Service (With Capability Changes) <ArrowUpRight size={14} />
              </button>
            )}
          </div>
        </div>
      </aside>
    );
  };

  // ── SVG Arrowhead Markers ─────────────────────────────────────────────────
  const svgDefs = (
    <defs>
      <marker id="wt-arrow-active" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto">
        <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--accent)" />
      </marker>
      <marker id="wt-arrow-muted" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto">
        <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--text-faint)" />
      </marker>
      <marker id="wt-arrow-async" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto">
        <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--violet)" />
      </marker>
      <marker id="wt-arrow-added" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto">
        <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--emerald)" />
      </marker>
      <marker id="wt-arrow-modified" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto">
        <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--amber)" />
      </marker>
      <marker id="wt-arrow-removed" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto">
        <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--rose)" />
      </marker>
      {/* UML Open Stick Arrowheads for Mermaid dashed returns (-->>) and async messages (-)) */}
      <marker id="wt-arrow-open-active" markerWidth="10" markerHeight="10" refX="8.5" refY="5" orient="auto">
        <path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5" fill="none" stroke="var(--accent)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </marker>
      <marker id="wt-arrow-open-muted" markerWidth="10" markerHeight="10" refX="8.5" refY="5" orient="auto">
        <path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5" fill="none" stroke="var(--text-faint)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </marker>
      <marker id="wt-arrow-open-async" markerWidth="10" markerHeight="10" refX="8.5" refY="5" orient="auto">
        <path d="M 1.5 1.5 L 8.5 5 L 1.5 8.5" fill="none" stroke="var(--violet)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </marker>
    </defs>
  );

  const inspectedEntityId =
    inspector?.kind === "service" || inspector?.kind === "infra"
      ? inspector.entityId
      : inspector?.kind === "screen"
        ? inspector.screenId
        : null;

  // Floating subtle legend inside bottom-left of canvas
  const canvasLegend = (
    <div className="wt-legend-row">
      <span className="wt-legend-item" title="The step currently selected in the walkthrough">
        <span className="wt-legend-dot" style={{ background: "var(--accent)" }} /> Active Step
      </span>
      <span className="wt-legend-item" title="The service, screen, database, or stream currently open in the inspector">
        <span className="wt-legend-dot" style={{ background: "var(--sky)" }} /> Inspecting
      </span>
      <span className="wt-legend-item" title="New step, service, or data store added by this capability">
        <span className="wt-legend-dot" style={{ background: "var(--emerald)" }} /> Added
      </span>
      <span className="wt-legend-item" title="Existing step, service, or data store modified by this capability">
        <span className="wt-legend-dot" style={{ background: "var(--amber)" }} /> Updated
      </span>
      <span className="wt-legend-item" title="Synchronous call — caller waits for a reply before continuing">
        <span className="wt-legend-line" /> Sync
      </span>
      <span className="wt-legend-item" title="Data returned to the caller or read from a store">
        <span className="wt-legend-line dashed" /> Return / Read
      </span>
      <span className="wt-legend-item" title="Asynchronous event — sent in the background via a message stream or queue">
        <span className="wt-legend-line async" /> Async Event
      </span>
    </div>
  );

  // ── Render Flow Diagram Canvas ────────────────────────────────────────────
  const renderFlowCanvas = () => {
    const activeSrcId = activeHop?.fromId;
    const activeDstId = activeHop?.toId;

    return (
      <InteractiveViewport
        bounds={{ minX: 0, minY: 0, width: layout.width, height: layout.height }}
        fitKey={`${capability.id}:${activeWalkthrough.id}:flow`}
        focusTarget={focusTarget}
        svgDefs={svgDefs}
        style={{ flex: 1, minHeight: 460, display: "flex", flexDirection: "column" }}
        fullscreenSide={renderInspector()}
        hint="Click any arrow to inspect API & logic diffs · Click any screen, service, DB, or queue to drill down · Scroll/pinch to pan & zoom"
        legend={canvasLegend}
      >
        {/* Subtle synthetic Actor -> Screen lead-in */}
        {leadInEdge && (() => {
          const src = layout.pos.get(leadInEdge.fromId);
          const dst = layout.pos.get(leadInEdge.toId);
          if (!src || !dst) return null;
          const x1 = src.x + src.w + 4;
          const x2 = dst.x - 6;
          const y = src.cy;
          return (
            <g opacity={0.6}>
              <line
                x1={x1}
                y1={y}
                x2={x2}
                y2={y}
                stroke="var(--text-faint)"
                strokeWidth={1.5}
                strokeDasharray="4 4"
                markerEnd="url(#wt-arrow-muted)"
              />
            </g>
          );
        })()}

        {/* Numbered Directed Step Edges */}
        {hops.map((hop) => {
          const src = layout.pos.get(hop.fromId);
          const dst = layout.pos.get(hop.toId);
          if (!src || !dst) return null;

          const isActive = hop.index === clampedStepIdx;
          const isFuture = hop.index > clampedStepIdx;
          const stroke = isActive
            ? "var(--accent)"
            : hop.isAsync
              ? "var(--violet)"
              : hop.diff === "added"
                ? "var(--emerald)"
                : hop.diff === "modified"
                  ? "var(--amber)"
                  : hop.diff === "removed"
                    ? "var(--rose)"
                    : "var(--text-faint)";
          const marker = isActive
            ? "url(#wt-arrow-active)"
            : hop.isAsync
              ? "url(#wt-arrow-async)"
              : hop.diff === "added"
                ? "url(#wt-arrow-added)"
                : hop.diff === "modified"
                  ? "url(#wt-arrow-modified)"
                  : hop.diff === "removed"
                    ? "url(#wt-arrow-removed)"
                    : "url(#wt-arrow-muted)";
          const opacity = isActive ? 1 : isFuture ? 0.45 : 0.88;
          const strokeWidth = isActive ? 2.5 : 1.65;
          const dashArray = hop.isAsync ? "5 4" : hop.isReturn || hop.isRead ? "6 4" : undefined;

          const shortLabel = `${hop.numberLabel} · ${truncateText(hop.title, 20)}`;
          const pillW = Math.min(156, Math.max(82, shortLabel.length * 6.1 + 20));

          // Self-loop above node
          if (hop.fromId === hop.toId) {
            const loopY = src.y - 44;
            const d = `M ${src.cx - 28} ${src.y} C ${src.cx - 28} ${loopY}, ${src.cx + 28} ${loopY}, ${src.cx + 28} ${src.y - 2}`;
            return (
              <g
                key={hop.index}
                data-no-pan
                style={{ cursor: "pointer", opacity, transition: "opacity 150ms ease" }}
                onClick={() => handleSelectStep(hop.index, true)}
              >
                <path d={d} fill="none" stroke="transparent" strokeWidth={18} />
                <path d={d} fill="none" stroke={stroke} strokeWidth={strokeWidth} strokeDasharray={dashArray} markerEnd={marker} />
                <g transform={`translate(${src.cx - pillW / 2}, ${loopY - 14})`}>
                  <rect width={pillW} height={22} rx={11} fill="var(--canvas-bg)" stroke="var(--canvas-bg)" strokeWidth={4} />
                  <rect
                    width={pillW}
                    height={22}
                    rx={11}
                    fill={isActive ? "var(--accent)" : "var(--surface)"}
                    stroke={stroke}
                    strokeWidth={isActive ? 1.5 : 1.1}
                  />
                  <text
                    x={pillW / 2}
                    y={14.5}
                    textAnchor="middle"
                    fontSize={10.5}
                    fontWeight={isActive ? 700 : 600}
                    fill={isActive ? "#fff" : "var(--text)"}
                  >
                    {shortLabel}
                  </text>
                </g>
                <title>{`Step ${hop.numberLabel}: ${hop.title} — Click to inspect`}</title>
              </g>
            );
          }

          const offset = layout.pairOffset.get(hop.index) ?? 0;
          const sameRow = Math.abs(src.cy - dst.cy) < 28;

          let pathD: string;
          let labelX: number;
          let labelY: number;

          if (sameRow) {
            const srcSpineIdx = layout.spine.findIndex((p) => p.id === hop.fromId);
            const dstSpineIdx = layout.spine.findIndex((p) => p.id === hop.toId);
            const isNonAdjacent =
              srcSpineIdx !== -1 && dstSpineIdx !== -1 && Math.abs(srcSpineIdx - dstSpineIdx) > 1;

            if (isNonAdjacent) {
              const goRight = dst.cx > src.cx;
              const x1 = src.cx + (goRight ? 24 : -24);
              const x2 = dst.cx + (goRight ? -24 : 24);
              const y1 = src.y - 2;
              const y2 = dst.y - 2;
              const arcY = Math.min(y1, y2) - 82 - Math.abs(offset) * 1.15 - (hop.index % 3) * 28;
              const midX = (x1 + x2) / 2;
              pathD = `M ${x1} ${y1} Q ${midX} ${arcY} ${x2} ${y2}`;
              labelX = midX;
              labelY = (y1 + arcY) / 2 - 4;
            } else {
              const goRight = dst.cx > src.cx;
              const x1 = goRight ? src.x + src.w + 2 : src.x - 2;
              const x2 = goRight ? dst.x - 6 : dst.x + dst.w + 6;
              const y = src.cy + offset;
              pathD = `M ${x1} ${y} L ${x2} ${y}`;
              labelX = (x1 + x2) / 2;
              labelY = offset > 0 ? y + 16 : y - 16;
            }
          } else {
            const goDown = dst.cy > src.cy;
            const x1 = src.cx + offset * 0.7;
            const y1 = goDown ? src.y + src.h + 2 : src.y - 2;
            const x2 = dst.cx + offset * 0.7;
            const y2 = goDown ? dst.y - 6 : dst.y + dst.h + 6;
            const midY = (y1 + y2) / 2;
            // Clean smooth cubic curve when horizontally offset, straight when aligned
            if (Math.abs(x1 - x2) > 14) {
              pathD = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
            } else {
              pathD = `M ${x1} ${y1} L ${x2} ${y2}`;
            }
            labelX = (x1 + x2) / 2;
            labelY = midY + (offset !== 0 ? offset * 0.75 : 0);
          }

          return (
            <g
              key={hop.index}
              data-no-pan
              style={{ cursor: "pointer", opacity, transition: "opacity 150ms ease" }}
              onClick={() => handleSelectStep(hop.index, true)}
            >
              <path d={pathD} fill="none" stroke="transparent" strokeWidth={18} />
              <path
                d={pathD}
                fill="none"
                stroke={stroke}
                strokeWidth={strokeWidth}
                strokeDasharray={dashArray}
                markerEnd={marker}
              />
              <g transform={`translate(${labelX - pillW / 2}, ${labelY - 11})`}>
                {/* Surface halo prevents text/pill collision with underlying lines */}
                <rect width={pillW} height={22} rx={11} fill="var(--canvas-bg)" stroke="var(--canvas-bg)" strokeWidth={4} />
                <rect
                  width={pillW}
                  height={22}
                  rx={11}
                  fill={isActive ? "var(--accent)" : "var(--surface)"}
                  stroke={stroke}
                  strokeWidth={isActive ? 1.5 : 1.1}
                />
                <text
                  x={pillW / 2}
                  y={14.5}
                  textAnchor="middle"
                  fontSize={10.5}
                  fontWeight={isActive ? 700 : 600}
                  fill={isActive ? "#fff" : "var(--text)"}
                >
                  {shortLabel}
                </text>
              </g>
              <title>{`Step ${hop.numberLabel}: ${hop.title} — Click to inspect API & logic`}</title>
            </g>
          );
        })}

        {/* Participant High-Craft Cards */}
        {participants.map((p) => {
          const box = layout.pos.get(p.id);
          if (!box) return null;
          const isActive = p.id === activeSrcId || p.id === activeDstId;
          const isInspected = p.id === inspectedEntityId;
          const isDimmed = Boolean(activeHop) && !isActive && !isInspected;

          if (p.kind === "actor") {
            return (
              <ActorNodeCard
                key={p.id}
                x={box.x}
                y={box.y}
                w={box.w}
                h={box.h}
                name={p.name}
                isDeveloper={p.isDeveloperActor}
                isActive={isActive}
                isDimmed={isDimmed}
                onClick={() => handleClickParticipant(p)}
              />
            );
          }

          if (p.kind === "screen") {
            return (
              <ScreenNodeCard
                key={p.id}
                x={box.x}
                y={box.y}
                w={box.w}
                h={box.h}
                name={p.name}
                subtitle={p.subtitle}
                changeKind={p.changeKind}
                isActive={isActive}
                isInspected={isInspected}
                isDimmed={isDimmed}
                onClick={() => handleClickParticipant(p)}
              />
            );
          }

          if (p.kind === "store" || p.kind === "cache") {
            return (
              <DatabaseCylinderNode
                key={p.id}
                x={box.x}
                y={box.y}
                w={box.w}
                h={box.h}
                name={p.name}
                subtitle={p.subtitle}
                isCache={p.kind === "cache"}
                changeKind={p.changeKind}
                isActive={isActive}
                isInspected={isInspected}
                isDimmed={isDimmed}
                onClick={() => handleClickParticipant(p)}
              />
            );
          }

          if (p.kind === "topic") {
            return (
              <MessageQueuePipeNode
                key={p.id}
                x={box.x}
                y={box.y}
                w={box.w}
                h={box.h}
                name={p.name}
                subtitle={p.subtitle}
                changeKind={p.changeKind}
                isActive={isActive}
                isInspected={isInspected}
                isDimmed={isDimmed}
                onClick={() => handleClickParticipant(p)}
              />
            );
          }

          return (
            <ServiceNodeCard
              key={p.id}
              x={box.x}
              y={box.y}
              w={box.w}
              h={box.h}
              name={p.name}
              subtitle={p.subtitle}
              kind={p.kind}
              changeKind={p.changeKind}
              isActive={isActive}
              isInspected={isInspected}
              isDimmed={isDimmed}
              onClick={() => handleClickParticipant(p)}
            />
          );
        })}
      </InteractiveViewport>
    );
  };

  // ── Render First-Class Visual Mermaid Sequence Diagram Canvas ─────────────
  const renderMermaidCanvas = () => {
    const { headerY, headerH, leadInY, rowTops, rowHeights, rowArrowYs, footerY, colX, width, height } = mermaidLayout;
    const boxW = 158;

    const renderParticipantBox = (p: NormalizedParticipant, yPos: number, keySuffix: string) => {
      const cx = colX.get(p.id) ?? 0;
      const isActive = Boolean(activeHop && (p.id === activeHop.fromId || p.id === activeHop.toId));
      const isInspected = p.id === inspectedEntityId;
      const kindClass =
        p.kind === "actor"
          ? "actor"
          : p.kind === "store" || p.kind === "cache"
            ? "store"
            : p.kind === "topic"
              ? "topic"
              : p.kind === "external"
                ? "external"
                : "";
      return (
        <g
          key={`${p.id}-${keySuffix}`}
          data-no-pan
          style={{ cursor: "pointer" }}
          onClick={() => handleClickParticipant(p)}
        >
          <foreignObject x={cx - boxW / 2} y={yPos} width={boxW} height={headerH} style={{ overflow: "visible" }}>
            <div
              className={`wt-mm-participant ${kindClass} ${isActive ? "active" : ""} ${isInspected ? "inspected" : ""}`}
              title={p.name}
            >
              {isInspected && keySuffix === "top" && <span className="wt-fo-inspect-pill">Inspecting</span>}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 5, maxWidth: "100%" }}>
                {p.kind === "actor" && (
                  <User size={12} color="var(--accent)" style={{ flexShrink: 0 }} />
                )}
                {p.kind === "screen" && (
                  <Layout size={12} color="var(--sky)" style={{ flexShrink: 0 }} />
                )}
                {(p.kind === "store" || p.kind === "cache") && (
                  <Database size={12} color="var(--teal)" style={{ flexShrink: 0 }} />
                )}
                {p.kind === "topic" && (
                  <Radio size={12} color="var(--violet)" style={{ flexShrink: 0 }} />
                )}
                <span className="wt-fo-infra-title" style={{ fontSize: 12 }}>
                  {p.name}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 4, maxWidth: "100%" }}>
                <span className="wt-fo-infra-sub">{p.subtitle}</span>
                {p.changeKind && p.changeKind !== "unchanged" && (
                  <span className={`wt-fo-micro-diff ${p.changeKind}`}>{diffShortText(p.changeKind)}</span>
                )}
              </div>
            </div>
          </foreignObject>
        </g>
      );
    };

    return (
      <InteractiveViewport
        bounds={{ minX: 0, minY: 0, width, height }}
        fitKey={`${capability.id}:${activeWalkthrough.id}:mermaid`}
        focusTarget={focusTarget}
        svgDefs={svgDefs}
        style={{ flex: 1, minHeight: 460, display: "flex", flexDirection: "column" }}
        fullscreenSide={renderInspector()}
        hint="Sequence Diagram · Shows requests, responses & async events · Click any participant or arrow to inspect"
        legend={canvasLegend}
      >
        {/* Subtle Column Highlight for Inspected Participant */}
        {inspectedEntityId && (() => {
          const cx = colX.get(inspectedEntityId);
          if (cx === undefined) return null;
          return (
            <rect
              x={cx - boxW / 2 - 4}
              y={headerY - 4}
              width={boxW + 8}
              height={footerY + headerH - headerY + 8}
              rx={12}
              fill="color-mix(in srgb, var(--sky) 7%, transparent)"
              stroke="color-mix(in srgb, var(--sky) 28%, transparent)"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
          );
        })()}

        {/* Vertical Dashed Lifelines (Top box -> Bottom box) */}
        {participants.map((p) => {
          const cx = colX.get(p.id) ?? 0;
          const isActive = Boolean(activeHop && (p.id === activeHop.fromId || p.id === activeHop.toId));
          const isInspected = p.id === inspectedEntityId;
          return (
            <line
              key={`lifeline-${p.id}`}
              x1={cx}
              y1={headerY + headerH}
              x2={cx}
              y2={footerY}
              stroke={isInspected ? "var(--sky)" : isActive ? "var(--accent-border)" : "var(--border-strong)"}
              strokeWidth={isInspected ? 2.2 : isActive ? 2 : 1.35}
              strokeDasharray="6 5"
            />
          );
        })}

        {/* Top Participant Boxes */}
        {participants.map((p) => renderParticipantBox(p, headerY, "top"))}

        {/* Continuous Activation Bars spanning synchronous request -> response */}
        {mermaidSequence.activationSpans.map((span, sIdx) => {
          const cx = colX.get(span.participantId);
          const yStart = rowArrowYs[span.startRowIndex];
          const yEnd = rowArrowYs[span.endRowIndex];
          if (cx === undefined || yStart === undefined || yEnd === undefined) return null;
          const isActive = span.hopIndex === clampedStepIdx;
          return (
            <rect
              key={`act-${span.participantId}-${sIdx}`}
              x={cx - 5}
              y={yStart - 6}
              width={10}
              height={Math.max(20, yEnd - yStart + 12)}
              rx={3}
              fill={isActive ? "var(--accent-soft)" : "var(--surface-elevated)"}
              stroke={isActive ? "var(--accent)" : "var(--border-strong)"}
              strokeWidth={1.25}
            />
          );
        })}

        {/* Synthetic Actor -> First Screen lead-in */}
        {leadInEdge && leadInY !== null && (() => {
          const x1 = colX.get(leadInEdge.fromId);
          const x2 = colX.get(leadInEdge.toId);
          if (x1 === undefined || x2 === undefined) return null;
          const midX = (x1 + x2) / 2;
          return (
            <g opacity={0.72}>
              <line
                x1={x1}
                y1={leadInY}
                x2={x2 > x1 ? x2 - 8 : x2 + 8}
                y2={leadInY}
                stroke="var(--text-faint)"
                strokeWidth={1.4}
                markerEnd="url(#wt-arrow-muted)"
              />
              <text
                x={midX}
                y={leadInY - 6}
                textAnchor="middle"
                fontSize={11}
                fontWeight={500}
                fill="var(--text-muted)"
                stroke="var(--canvas-bg)"
                strokeWidth={4}
                paintOrder="stroke"
              >
                {leadInEdge.label}
              </text>
            </g>
          );
        })()}

        {/* Sequence Rows: Requests, Async Events, and Synchronous Responses */}
        {mermaidSequence.rows.map((row) => {
          const rowTop = rowTops[row.rowIndex] ?? 120;
          const rowH = rowHeights[row.rowIndex] ?? 64;
          const arrowLineY = rowArrowYs[row.rowIndex] ?? rowTop + 28;
          const hasActivationAt = (participantId: string) =>
            mermaidSequence.activationSpans.some(
              (s) => s.participantId === participantId && row.rowIndex >= s.startRowIndex && row.rowIndex <= s.endRowIndex,
            );

          if (row.kind === "response") {
            const rawX1 = colX.get(row.fromId) ?? 0;
            const rawX2 = colX.get(row.toId) ?? 0;
            const dir = rawX2 > rawX1 ? 1 : -1;
            const x1 = rawX1 + (hasActivationAt(row.fromId) ? dir * 5 : 0);
            const x2 = rawX2 - dir * (hasActivationAt(row.toId) ? 7 : 4);
            const midX = (x1 + x2) / 2;
            const isActive = row.hop.index === clampedStepIdx;
            const isFuture = row.hop.index > clampedStepIdx;
            const stroke = isActive ? "var(--accent)" : "var(--text-faint)";
            const marker = isActive ? "url(#wt-arrow-open-active)" : "url(#wt-arrow-open-muted)";
            return (
              <g
                key={`resp-${row.rowIndex}`}
                data-no-pan
                style={{ cursor: "pointer", opacity: isActive ? 1 : isFuture ? 0.42 : 0.85, transition: "opacity 140ms ease" }}
                onClick={() => handleSelectStep(row.hop.index, true)}
              >
                {isActive && (
                  <rect
                    x={16}
                    y={rowTop}
                    width={width - 32}
                    height={rowH - 4}
                    rx={8}
                    fill="color-mix(in srgb, var(--accent-soft) 55%, transparent)"
                    stroke="var(--accent-border)"
                    strokeWidth={0.8}
                    strokeDasharray="3 3"
                  />
                )}
                <line
                  x1={x1}
                  y1={arrowLineY}
                  x2={x2}
                  y2={arrowLineY}
                  stroke={stroke}
                  strokeWidth={isActive ? 1.9 : 1.35}
                  strokeDasharray="5 4"
                  markerEnd={marker}
                />
                <text
                  x={midX}
                  y={arrowLineY - 7}
                  textAnchor="middle"
                  fontSize={11}
                  fontStyle="italic"
                  fontWeight={isActive ? 600 : 500}
                  fill={isActive ? "var(--accent-ink)" : "var(--text-muted)"}
                  stroke="var(--canvas-bg)"
                  strokeWidth={4}
                  paintOrder="stroke"
                >
                  {truncateText(row.label, 52)}
                </text>
              </g>
            );
          }

          const { hop } = row;
          const idx = hop.index;
          const hasBranch = Boolean(hop.branchText);
          const hasNote = Boolean(hop.raw.store_diff);
          const arrowY = arrowLineY - 4;

          const rawX1 = colX.get(hop.fromId) ?? 0;
          const rawX2 = colX.get(hop.toId) ?? 0;
          const isSelf = hop.fromId === hop.toId;
          const dir = rawX2 > rawX1 ? 1 : -1;
          const x1 = isSelf ? rawX1 : rawX1 + (hasActivationAt(hop.fromId) ? dir * 5 : 0);
          const x2 = isSelf ? rawX2 : rawX2 - dir * (hasActivationAt(hop.toId) ? 7 : 5);
          const isActive = idx === clampedStepIdx;
          const isFuture = idx > clampedStepIdx;

          const stroke = isActive
            ? "var(--accent)"
            : hop.isAsync
              ? "var(--violet)"
              : hop.diff === "added"
                ? "var(--emerald)"
                : hop.diff === "modified"
                  ? "var(--amber)"
                  : hop.diff === "removed"
                    ? "var(--rose)"
                    : "var(--text-faint)";
          const useOpenHead = hop.isAsync || hop.isReturn;
          const marker = isActive
            ? useOpenHead
              ? "url(#wt-arrow-open-active)"
              : "url(#wt-arrow-active)"
            : hop.isAsync
              ? "url(#wt-arrow-open-async)"
              : hop.isReturn
                ? "url(#wt-arrow-open-muted)"
                : hop.diff === "added"
                  ? "url(#wt-arrow-added)"
                  : hop.diff === "modified"
                    ? "url(#wt-arrow-modified)"
                    : hop.diff === "removed"
                      ? "url(#wt-arrow-removed)"
                      : "url(#wt-arrow-muted)";
          const dashArray = hop.isAsync ? "5 4" : hop.isReturn ? "6 4" : undefined;

          const method = hop.raw.api_diff?.method;
          const path = hop.raw.api_diff?.path;
          const epHint = method && path && !hop.title.includes(path) ? ` (${method.toUpperCase()} ${path})` : "";
          const label = `${hop.numberLabel}. ${truncateText(`${hop.title}${epHint}`, 48)}`;
          const midX = isSelf ? x1 + 66 : (x1 + x2) / 2;

          // Alt frame bounds
          const frameLeft = Math.max(24, Math.min(rawX1, rawX2) - 84);
          const frameRight = Math.min(width - 24, Math.max(rawX1, rawX2) + (isSelf ? 160 : 84));
          const frameW = Math.max(240, frameRight - frameLeft);

          return (
            <g
              key={`hop-${row.rowIndex}`}
              data-no-pan
              style={{ cursor: "pointer", opacity: isActive ? 1 : isFuture ? 0.5 : 0.9, transition: "opacity 140ms ease" }}
              onClick={() => handleSelectStep(idx, true)}
            >
              {/* Active Step Spotlight Band */}
              {isActive && (
                <rect
                  x={16}
                  y={rowTop}
                  width={width - 32}
                  height={rowH - 4}
                  rx={9}
                  fill="var(--accent-soft)"
                  stroke="var(--accent-border)"
                  strokeWidth={1}
                />
              )}

              {/* Classic Mermaid `alt [condition]` Frame */}
              {hasBranch && (
                <g>
                  <rect
                    x={frameLeft}
                    y={rowTop + 4}
                    width={frameW}
                    height={rowH - 12}
                    rx={6}
                    fill="color-mix(in srgb, var(--amber-soft) 45%, transparent)"
                    stroke="var(--amber-border)"
                    strokeWidth={1.2}
                    strokeDasharray="4 3"
                  />
                  {/* Pentagon corner tab "alt" */}
                  <path
                    d={`M ${frameLeft} ${rowTop + 4} L ${frameLeft + 34} ${rowTop + 4} L ${frameLeft + 34} ${rowTop + 16} L ${frameLeft + 26} ${rowTop + 22} L ${frameLeft} ${rowTop + 22} Z`}
                    fill="var(--amber)"
                  />
                  <text
                    x={frameLeft + 15}
                    y={rowTop + 16}
                    textAnchor="middle"
                    fontSize={9.5}
                    fontWeight={800}
                    fill="#fff"
                    fontFamily="var(--mono)"
                  >
                    alt
                  </text>
                  <text
                    x={frameLeft + 42}
                    y={rowTop + 16.5}
                    fontSize={10.5}
                    fontWeight={600}
                    fill="var(--amber-ink)"
                  >
                    [{truncateText(hop.branchText ?? "", 52)}]
                  </text>
                </g>
              )}

              {/* Message Arrow or Self-Loop */}
              {isSelf ? (
                <path
                  d={`M ${x1} ${arrowY - 4} L ${x1 + 56} ${arrowY - 4} L ${x1 + 56} ${arrowY + 14} L ${x1 + 7} ${arrowY + 14}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isActive ? 2.4 : 1.6}
                  strokeDasharray={dashArray}
                  markerEnd={marker}
                />
              ) : (
                <line
                  x1={x1}
                  y1={arrowLineY}
                  x2={x2}
                  y2={arrowLineY}
                  stroke={stroke}
                  strokeWidth={isActive ? 2.4 : 1.6}
                  strokeDasharray={dashArray}
                  markerEnd={marker}
                />
              )}

              {/* Crisp Message Label with Surface Halo */}
              <g>
                <text
                  x={midX}
                  y={arrowY - 5}
                  textAnchor={isSelf ? "start" : "middle"}
                  fontSize={12.5}
                  fontWeight={isActive ? 700 : 600}
                  fill={isActive ? "var(--accent-ink)" : "var(--text)"}
                  stroke="var(--canvas-bg)"
                  strokeWidth={4}
                  paintOrder="stroke"
                >
                  {label}
                </text>
                {hop.diff !== "unchanged" && (
                  <text
                    x={midX}
                    y={arrowY + 19}
                    textAnchor={isSelf ? "start" : "middle"}
                    fontSize={9.5}
                    fontWeight={700}
                    fill={
                      hop.diff === "added"
                        ? "var(--emerald-ink)"
                        : hop.diff === "modified"
                          ? "var(--amber-ink)"
                          : "var(--rose-ink)"
                    }
                  >
                    {diffShortText(hop.diff)}
                  </text>
                )}
              </g>

              {/* Mermaid Note right of target for DB/state mutations */}
              {hasNote && hop.raw.store_diff && (
                <g transform={`translate(${Math.min(width - 210, x2 + 16)}, ${arrowY + 12})`}>
                  <rect
                    width={186}
                    height={22}
                    rx={4}
                    fill="var(--surface)"
                    stroke="var(--teal-border)"
                    strokeWidth={1.1}
                  />
                  <text x={8} y={14.5} fontSize={10} fontWeight={600} fill="var(--teal)" fontFamily="var(--mono)">
                    {truncateText(
                      `${hop.raw.store_diff.op ? `${hop.raw.store_diff.op.toUpperCase()} ` : ""}${hop.raw.store_diff.table ?? "state"}`,
                      26,
                    )}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {/* Bottom Participant Boxes (classic Mermaid grammar) */}
        {participants.map((p) => renderParticipantBox(p, footerY, "bottom"))}
      </InteractiveViewport>
    );
  };

  const combinedScenarioLen = walkthroughs.reduce((sum, wt) => sum + wt.title.length, 0);
  const useScenarioSelect = walkthroughs.length > 3 || (walkthroughs.length > 1 && combinedScenarioLen > 55);

  return (
    <div className="wt-shell">
      {revDiff && revDiff.walkthroughs.walkthroughs.length > 0 && (
        <div style={{ padding: "8px 16px 0" }}>
          <RevTabSummaryStrip tab="walkthroughs" diff={revDiff} againstLabel={revAgainstLabel} />
        </div>
      )}
      {/* Consolidated Single-Row Studio Bar (~48px) */}
      <div className="wt-studio-bar">
        <div className="wt-studio-left">
          {useScenarioSelect ? (
            <select
              className="wt-scenario-select"
              value={activeWalkthrough.id}
              onChange={(e) => onSelectWalkthroughStep(e.target.value, 0, true)}
              aria-label="Select walkthrough scenario"
            >
              {walkthroughs.map((wt) => (
                <option key={wt.id} value={wt.id}>
                  {formatScenarioTitle(wt.title)} ({wt.steps.length} steps)
                </option>
              ))}
            </select>
          ) : walkthroughs.length > 1 ? (
            <div className="wt-scenario-tabs">
              {walkthroughs.map((wt) => {
                const isSelected = wt.id === activeWalkthrough.id;
                const displayTitle = formatScenarioTitle(wt.title);
                const wtDelta = wtDeltaById.get(wt.id);
                return (
                  <button
                    key={wt.id}
                    type="button"
                    className={`wt-scenario-tab ${isSelected ? "active" : ""}`}
                    onClick={() => onSelectWalkthroughStep(wt.id, 0, true)}
                    title={displayTitle}
                  >
                    <span className="wt-scenario-tab-label">{displayTitle}</span>
                    <span className="wt-scenario-count">{wt.steps.length}</span>
                    {wtDelta && (
                      <span className="rev-tab-badge" style={{ marginLeft: 2 }}>
                        {wtDelta.kind === "added" ? "New" : `${wtDelta.steps.length || 1} Δ`}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <strong
              style={{ fontSize: 13.5, color: "var(--text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
              title={formatScenarioTitle(activeWalkthrough.title)}
            >
              {formatScenarioTitle(activeWalkthrough.title)}
            </strong>
          )}

          {activeWalkthrough.summary && (
            <>
              <span className="wt-studio-divider" aria-hidden />
              <span className="wt-studio-goal" title={activeWalkthrough.summary}>
                {renderInlineText(activeWalkthrough.summary)}
              </span>
            </>
          )}
        </div>

        <div className="wt-studio-right">
          <div className="wt-segmented" role="tablist" aria-label="Walkthrough diagram view">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "flow"}
              className={`wt-segmented-btn ${viewMode === "flow" ? "active" : ""}`}
              onClick={() => handleSwitchViewMode("flow")}
            >
              <Workflow size={13} /> Flow Diagram
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "mermaid"}
              className={`wt-segmented-btn ${viewMode === "mermaid" ? "active" : ""}`}
              onClick={() => handleSwitchViewMode("mermaid")}
            >
              <GitBranch size={13} /> Sequence Diagram
            </button>
          </div>

          <button
            type="button"
            className={`wt-bar-btn ${copiedMermaid ? "copied" : ""}`}
            onClick={handleCopyMermaid}
            title="Copy standard Mermaid sequenceDiagram to clipboard"
          >
            {copiedMermaid ? <Check size={13} /> : <Copy size={13} />}
            {copiedMermaid ? "Copied" : "Copy Mermaid"}
          </button>

          {viewMode === "mermaid" && (
            <button
              type="button"
              className={`wt-bar-btn ${showMermaidCode ? "active" : ""}`}
              onClick={toggleMermaidCode}
              title="Toggle Mermaid sequenceDiagram source code"
            >
              <Code2 size={13} /> Mermaid Code
            </button>
          )}
        </div>
      </div>

      {/* Main Split: Left Step-by-Step Rail + Center Canvas (+ Optional Mermaid Code Split) + Right Inspector */}
      <div className="wt-body">
        <aside className="wt-sidebar">
          <div className="wt-sidebar-controls">
            <div className="wt-step-nav-btns">
              <button
                type="button"
                className="secondary-btn"
                style={{ padding: "4px 9px", fontSize: 12 }}
                disabled={clampedStepIdx <= 0}
                onClick={() => handleSelectStep(Math.max(0, clampedStepIdx - 1))}
              >
                <ChevronLeft size={13} /> Prev
              </button>
              <button
                type="button"
                className="secondary-btn"
                style={{ padding: "4px 9px", fontSize: 12 }}
                disabled={clampedStepIdx >= hops.length - 1}
                onClick={() => handleSelectStep(Math.min(hops.length - 1, clampedStepIdx + 1))}
              >
                Next <ChevronRight size={13} />
              </button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="wt-step-counter">
                {clampedStepIdx + 1} / {hops.length}
              </span>
              <span className="wt-kbd-hint" title="Use Left / Right arrow keys to step">← →</span>
            </div>
          </div>

          <div className="wt-step-list">
            {hops.map((hop, idx) => {
              const isActive = hop.index === clampedStepIdx;
              const isPast = hop.index < clampedStepIdx;
              const isLast = idx === hops.length - 1;
              const fromMeta = resolveEntityMeta(space, capability, hop.fromId);
              const toMeta = resolveEntityMeta(space, capability, hop.toId);
              const diffClass = hop.diff !== "unchanged" ? `diff-${hop.diff}` : "";

              const hasUi = Boolean(hop.screenId || hop.raw.kind === "ui");
              const hasApi = Boolean(hop.raw.api_diff || hop.raw.kind === "call" || hop.raw.kind === "return");
              const hasDb = Boolean(hop.raw.store_diff || toMeta.kind === "store" || toMeta.kind === "cache");
              const hasEvent = Boolean(hop.isAsync || toMeta.kind === "topic");
              const hasRule = Boolean(hop.branchText || hop.raw.rule);

              const stepDelta = stepDeltaByNum.get(hop.raw.step);

              return (
                <button
                  key={hop.index}
                  ref={isActive ? activeStepBtnRef : undefined}
                  type="button"
                  className={`wt-step-item ${isActive ? "active" : ""} ${isPast ? "past" : ""} ${diffClass} ${stepDelta ? "rev-delta-ring" : ""}`}
                  onClick={() => handleSelectStep(hop.index)}
                >
                  <div className="wt-step-num-col">
                    <span className="wt-step-num">{hop.numberLabel}</span>
                    {!isLast && <span className="wt-step-rail-line" aria-hidden />}
                  </div>
                  <div className="wt-step-content">
                    <div className="wt-step-title-row">
                      <span className="wt-step-title">{renderInlineText(hop.title)}</span>
                      {stepDelta && <RevDeltaPill kind={stepDelta.kind} />}
                      {hop.diff !== "unchanged" && (
                        <span className={`wt-diff-pill ${hop.diff}`} style={{ fontSize: 9.5, padding: "1px 5px" }}>
                          {diffShortText(hop.diff)}
                        </span>
                      )}
                    </div>
                    <div className="wt-step-route">
                      <span>{fromMeta.name}</span>
                      {hop.fromId !== hop.toId && (
                        <>
                          <span>→</span>
                          <span>{toMeta.name}</span>
                        </>
                      )}
                    </div>
                    {(hasUi || hasApi || hasDb || hasEvent || hasRule) && (
                      <div className="wt-step-tags">
                        {hasUi && <span className="wt-kind-pill ui">UI</span>}
                        {hasApi && <span className="wt-kind-pill api">API</span>}
                        {hasDb && <span className="wt-kind-pill db">DB</span>}
                        {hasEvent && <span className="wt-kind-pill event">Event</span>}
                        {hasRule && <span className="wt-kind-pill rule">Rule</span>}
                      </div>
                    )}
                    {hop.branchText && (
                      <span className="wt-branch-badge">
                        <GitBranch size={10} /> {truncateText(hop.branchText, 36)}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
            {removedSteps.map((rs) => (
              <div
                key={`rm-step-${rs.step}`}
                className="wt-step-item rev-delta-ghost"
                style={{ cursor: "default" }}
              >
                <div className="wt-step-num-col">
                  <span className="wt-step-num">{rs.step}</span>
                </div>
                <div className="wt-step-content">
                  <div className="wt-step-title-row">
                    <span className="wt-step-title" style={{ textDecoration: "line-through" }}>
                      {renderInlineText(rs.label)}
                    </span>
                    <RevDeltaPill kind="removed" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </aside>

        {/* Center Canvas + Optional Mermaid Code Split + Active Step Bottom Banner */}
        <div className="wt-canvas-column">
          <div className="wt-canvas-split">
            <div className="wt-canvas-wrap">
              {viewMode === "flow" ? renderFlowCanvas() : renderMermaidCanvas()}
            </div>

            {viewMode === "mermaid" && showMermaidCode && (
              <aside className="wt-mermaid-code-pane" data-no-pan>
                <div className="wt-mermaid-code-head">
                  <span className="wt-mermaid-code-title">
                    <Code2 size={13} color="var(--accent)" /> sequenceDiagram.mmd
                  </span>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ padding: "3px 8px", fontSize: 11, color: "var(--code-text)" }}
                      onClick={handleCopyMermaid}
                    >
                      {copiedMermaid ? <Check size={11} color="#34d399" /> : <Copy size={11} />}
                      {copiedMermaid ? "Copied" : "Copy"}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ padding: "3px", color: "var(--code-text)" }}
                      onClick={() => setShowMermaidCode(false)}
                      title="Close Mermaid code"
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
                <pre className="wt-mermaid-code-pre">{mermaidCode}</pre>
              </aside>
            )}
          </div>

          {activeHop && !inspector && (
            <div className="wt-step-banner">
              <div className="wt-step-banner-info">
                <div className="wt-step-banner-headline">
                  <span className="badge indigo">Step {activeHop.numberLabel}</span>
                  {activeHop.diff !== "unchanged" && (
                    <span className={`wt-diff-pill ${activeHop.diff}`}>{diffBadgeText(activeHop.diff)}</span>
                  )}
                  <span>{renderInlineText(activeHop.title)}</span>
                </div>
                {activeHop.detail && <div className="wt-step-banner-sub">{renderInlineText(activeHop.detail)}</div>}
              </div>

              <div className="wt-step-banner-actions">
                {activeHop.screenId && (
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ fontSize: 12 }}
                    onClick={() =>
                      openInspector({
                        kind: "screen",
                        screenId: activeHop.screenId!,
                        state: activeHop.raw.screen_state?.state ?? activeHop.raw.consumer?.state,
                        highlight: activeHop.raw.screen_state?.highlight ?? activeHop.raw.consumer?.highlight,
                        userSees: activeHop.raw.screen_state?.user_sees,
                        changesSummary: activeHop.raw.screen_state?.changes_summary,
                      })
                    }
                  >
                    <Layout size={13} /> Preview Screen
                  </button>
                )}
                {activeHop.raw.store_diff && (
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ fontSize: 12 }}
                    onClick={() =>
                      openInspector({
                        kind: "infra",
                        entityId: activeHop.raw.store_diff!.store,
                        stepIndex: activeHop.index,
                      })
                    }
                  >
                    <Database size={13} /> Inspect Table
                  </button>
                )}
                <button
                  type="button"
                  className="primary-btn"
                  style={{ fontSize: 12 }}
                  onClick={() => openInspector({ kind: "step", stepIndex: activeHop.index })}
                >
                  <Zap size={13} /> Inspect Step Details
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Slide-Over Drill-Down Inspector */}
        {renderInspector()}
      </div>
    </div>
  );
}
