import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Clock,
  Code2,
  Database,
  Flag,
  GitBranch,
  Layers,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type {
  CapabilityChangeSpec,
  CapabilitySemanticDiff,
  ChangeBlockerPayload,
  LoadedCapabilityPayload,
  ProductionRolloutStep,
  SpacePayload,
} from "../../types";
import { EntityKindIcon, EntityLink } from "../shared/EntityLink";
import "./delivery-proof.css";
import { humanizeId, renderInlineText, resolveEntityMeta } from "./humanize";
import { RevDeltaPill, RevTabSummaryStrip, RevWasNow } from "./RevisionDiffChrome";

export interface DeliveryAndRolloutViewProps {
  readonly space: SpacePayload;
  readonly capability: LoadedCapabilityPayload;
  readonly revDiff?: CapabilitySemanticDiff;
  readonly revAgainstLabel?: string;
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
  readonly onNavigateTab: (tab: string) => void;
}

type ViewTab = "board" | "migrations" | "rollout";
type ColumnMode = "waves" | "milestones";
type FilterMode = "all" | "ready" | "critical" | "blocked";

/** Strip raw `prefix:slug` tokens or leading `NEW src/... — ` noise from legacy titles. */
function cleanPlainTitle(raw: string, fallbackEntityName?: string): string {
  const trimmed = raw.trim();
  // Legacy titles sometimes look like "NEW src/tax-verifier (Go + Postgres) — Greenfield TaxVerifierService"
  const dashSplit = trimmed.match(/^(?:NEW\s+)?(?:src|packages|apps|services)\/[^\s—–-]+(?:\s*\([^)]*\))?\s*(?:\+\s*(?:src|packages)\/[^\s—–-]+)?\s*[—–-]\s*(.+)$/i);
  const base = dashSplit?.[1] ? dashSplit[1].trim() : trimmed;
  // Replace any inline prefix:slug references like `change:foo-bar` or `flagd:myFlag`
  const sanitized = base.replace(/\b(?:change|service|app|store|topic|question|decision|milestone|flagd|e2e|service-test|contract-test):([a-zA-Z0-9_./-]+)/g, (_m, slug: string) =>
    humanizeId(slug),
  );
  return sanitized || fallbackEntityName || humanizeId(raw);
}

function humanizeRolloutJargon(raw: string): string {
  return raw
    .replace(/\(\s*Dark\s*\)/gi, "(inactive behind feature flag)")
    .replace(/\bDeploy\s+Dark\s+Contracts\b/gi, "Deploy Behind Feature Flag (Inactive)")
    .replace(/\bdark\s+API\s+contracts\b/gi, "inactive API contracts")
    .replace(/\bdark\s+launch\b/gi, "feature-flagged launch (inactive)");
}

function changeModifiesDatabase(
  chg: CapabilityChangeSpec,
  capability: LoadedCapabilityPayload,
): boolean {
  if (chg.target.startsWith("store:")) return true;
  const targetComp = (capability.topology?.components ?? []).find((c) => c.target === chg.target);
  if (targetComp?.work_items?.length) {
    const sliceSet = chg.implements_slices?.length ? new Set(chg.implements_slices) : null;
    const relevantSlices = sliceSet
      ? targetComp.work_items.filter((sl) => sliceSet.has(sl.number))
      : targetComp.work_items;
    if (relevantSlices.some((sl) => (sl.data_changes?.length ?? 0) > 0)) return true;
  }
  const migText = `${chg.migration?.summary ?? ""} ${chg.title ?? ""}`
    .toLowerCase()
    .replace(/\b(?:zero|no|without|none)\s+(?:db\s+|database\s+|sql\s+)?(?:schema|table|tables|column|columns|database|db|migration|migrations)\b/g, "");
  if (/\b(table|tables|column|columns|index|indexes|database|postgres|postgresql|mysql|sqlite|sql|prisma|alembic|flyway|ddl)\b/.test(migText)) {
    return true;
  }
  return false;
}

function formatMigrationTag(
  chg: CapabilityChangeSpec,
  capability: LoadedCapabilityPayload,
): { label: string; tone: "teal" | "amber" | "violet" | "sky" | "emerald" } | null {
  const kind = chg.migration?.kind;
  const phase = chg.rollout?.phase;
  const isDb = changeModifiesDatabase(chg, capability);

  if (kind && kind !== "none") {
    switch (kind) {
      case "expand":
        return isDb
          ? { label: "Additive DB Expand", tone: "teal" }
          : { label: "Additive Contract", tone: "sky" };
      case "backfill":
        return { label: "Online Backfill", tone: "sky" };
      case "dual-write":
        return { label: "Dual-Write", tone: "violet" };
      case "cutover":
        return { label: "Cutover", tone: "amber" };
      case "contract":
        return isDb
          ? { label: "Schema Cleanup", tone: "emerald" }
          : { label: "Cleanup / Retire", tone: "emerald" };
    }
  }
  if (phase) {
    switch (phase) {
      case "expand":
        return isDb
          ? { label: "Additive DB Expand", tone: "teal" }
          : { label: "Backwards-Compatible", tone: "sky" };
      case "migrate":
        return { label: "Zero-Downtime Migrate", tone: "sky" };
      case "flag":
        return { label: "Feature Flag Rollout", tone: "violet" };
      case "contract":
        return { label: "Cleanup / Contract", tone: "emerald" };
    }
  }
  return null;
}

function cleanFlagLabel(raw: string | undefined): string | null {
  if (!raw) return null;
  const stripped = raw.includes(":") ? raw.slice(raw.indexOf(":") + 1) : raw;
  // Strip trailing parenthetical defaults like "(default false)" so duplicate flag pills collapse cleanly
  const normalized = stripped.replace(/\s*\([^)]*\)\s*$/g, "").trim();
  return normalized || stripped.trim() || null;
}

function sanitizeBlockerText(
  blocker: ChangeBlockerPayload,
  capability: LoadedCapabilityPayload,
  space: SpacePayload,
): string {
  if (blocker.kind === "open_question") {
    const q = (capability.manifest.questions ?? []).find((item) => item.id === blocker.ref);
    if (q) return q.text;
  }
  return blocker.message
    .replace(/\b(?:question|change|service|app|store|topic|service-test|contract-test|e2e|projection):([a-zA-Z0-9_./-]+)/g, (match) => {
      if (match.startsWith("service:") || match.startsWith("app:") || match.startsWith("store:") || match.startsWith("topic:")) {
        return resolveEntityMeta(space, capability, match).name;
      }
      return humanizeId(match);
    })
    .replace(/\s+/g, " ")
    .trim();
}

function waveMeta(waveIdx: number, maxWave: number): { badge: string; goal: string } {
  if (waveIdx === 0) return { badge: "Wave 0", goal: "Align Contracts & Schemas" };
  if (waveIdx === 1) return { badge: "Wave 1", goal: "Parallel Build" };
  if (waveIdx === maxWave && maxWave >= 2) return { badge: `Wave ${waveIdx}`, goal: "Cutover & Verification" };
  return { badge: `Wave ${waveIdx}`, goal: "Integration & Wiring" };
}

function cardAccentKind(chg: CapabilityChangeSpec, wave: number, isDb: boolean): "db" | "api" | "flag" | "feat" {
  if (isDb && ((chg.migration?.kind && chg.migration.kind !== "none") || chg.rollout?.phase === "expand" || chg.rollout?.phase === "contract")) {
    return "db";
  }
  if (chg.rollout?.feature_flag || chg.rollout?.phase === "flag") return "flag";
  if (wave === 0) return "api";
  return "feat";
}

export function DeliveryAndRolloutView({
  space,
  capability,
  revDiff,
  revAgainstLabel,
  onOpenEntity,
  onNavigateTab,
}: DeliveryAndRolloutViewProps): React.JSX.Element {
  const delivery = capability.delivery;
  const changes = delivery?.changes ?? [];
  const milestones = delivery?.milestones ?? [];

  const delDiff = revDiff?.delivery;
  const changeDeltaById = useMemo(
    () => new Map((delDiff?.changes ?? []).map((c) => [c.id, c])),
    [delDiff],
  );
  const removedChanges = useMemo(
    () => (delDiff?.changes ?? []).filter((c) => c.kind === "removed"),
    [delDiff],
  );
  const rolloutDeltaByStep = useMemo(
    () => new Map((delDiff?.production_rollout ?? []).map((r) => [r.step, r])),
    [delDiff],
  );
  const removedRolloutSteps = useMemo(
    () => (delDiff?.production_rollout ?? []).filter((r) => r.kind === "removed"),
    [delDiff],
  );

  const [activeView, setActiveView] = useState<ViewTab>("board");
  const [columnMode, setColumnMode] = useState<ColumnMode>("waves");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [selectedChangeId, setSelectedChangeId] = useState<string | null>(null);
  const [hoveredChangeId, setHoveredChangeId] = useState<string | null>(null);
  const [pinnedDepId, setPinnedDepId] = useState<string | null>(null);

  // Close the slide-over step inspector on Escape
  useEffect(() => {
    if (!selectedChangeId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedChangeId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedChangeId]);

  // Listen for cross-tab service jump from 4. Systems & Data ("Delivery Plan →")
  useEffect(() => {
    const applyDeliveryTarget = (targetId: unknown) => {
      if (typeof targetId !== "string" || !targetId) return;
      const match = changes.find((c) => c.target === targetId);
      if (match) {
        setActiveView("board");
        setSelectedChangeId(match.id);
        try {
          sessionStorage.removeItem("gw-cap-delivery-target");
        } catch {
          // ignore
        }
      }
    };
    try {
      const pending = sessionStorage.getItem("gw-cap-delivery-target");
      if (pending) applyDeliveryTarget(pending);
    } catch {
      // ignore
    }
    const onEv = (ev: Event) => applyDeliveryTarget((ev as CustomEvent).detail);
    window.addEventListener("gw-cap-delivery-target", onEv);
    return () => window.removeEventListener("gw-cap-delivery-target", onEv);
  }, [changes]);

  const jumpToSystemsService = (targetId: string, sliceNumber?: string) => {
    try {
      sessionStorage.setItem("gw-cap-systems-target", JSON.stringify({ targetId, sliceNumber }));
    } catch {
      // ignore
    }
    window.dispatchEvent(new CustomEvent("gw-cap-systems-target", { detail: { targetId, sliceNumber } }));
    onNavigateTab("systems");
  };

  // Map readiness items by change_id
  const readinessById = useMemo(() => {
    const map = new Map<string, LoadedCapabilityPayload["readiness"][number]>();
    for (const item of capability.readiness) map.set(item.change_id, item);
    return map;
  }, [capability.readiness]);

  // Compute DAG waves, upstream/downstream adjacency, critical path, and same-wave ownership conflicts
  const graph = useMemo(() => {
    const idSet = new Set(changes.map((c) => c.id));
    const depsOf = new Map<string, string[]>();
    const blocksOf = new Map<string, string[]>();

    for (const chg of changes) {
      const localDeps = (chg.depends_on ?? []).filter((d) => idSet.has(d));
      depsOf.set(chg.id, [...localDeps]);
      for (const d of localDeps) {
        const arr = blocksOf.get(d) ?? [];
        if (!arr.includes(chg.id)) arr.push(chg.id);
        blocksOf.set(d, arr);
      }
      for (const u of chg.unblocks ?? []) {
        if (idSet.has(u)) {
          const arr = blocksOf.get(chg.id) ?? [];
          if (!arr.includes(u)) arr.push(u);
          blocksOf.set(chg.id, arr);
          const uDeps = depsOf.get(u) ?? [];
          if (!uDeps.includes(chg.id)) {
            uDeps.push(chg.id);
            depsOf.set(u, uDeps);
          }
        }
      }
    }

    const waveById = new Map<string, number>();
    const visiting = new Set<string>();
    const getWave = (id: string): number => {
      const cached = waveById.get(id);
      if (cached !== undefined) return cached;
      const chg = changes.find((c) => c.id === id);
      if (chg?.wave !== undefined && Number.isFinite(chg.wave)) {
        waveById.set(id, chg.wave);
        return chg.wave;
      }
      if (visiting.has(id)) return 0;
      visiting.add(id);
      const deps = depsOf.get(id) ?? [];
      const w = deps.length === 0 ? 0 : Math.max(...deps.map(getWave)) + 1;
      visiting.delete(id);
      waveById.set(id, w);
      return w;
    };
    for (const chg of changes) getWave(chg.id);

    // Longest path length from each node to any sink -> critical path
    const longestFrom = new Map<string, number>();
    const longestVisiting = new Set<string>();
    const getLongest = (id: string): number => {
      const cached = longestFrom.get(id);
      if (cached !== undefined) return cached;
      if (longestVisiting.has(id)) return 1;
      longestVisiting.add(id);
      const children = blocksOf.get(id) ?? [];
      const len = children.length === 0 ? 1 : 1 + Math.max(...children.map(getLongest));
      longestVisiting.delete(id);
      longestFrom.set(id, len);
      return len;
    };

    let maxTotal = 0;
    for (const chg of changes) {
      const l = (waveById.get(chg.id) ?? 0) + getLongest(chg.id);
      if (l > maxTotal) maxTotal = l;
    }
    const criticalIds = new Set<string>();
    for (const chg of changes) {
      if ((waveById.get(chg.id) ?? 0) + getLongest(chg.id) === maxTotal && maxTotal > 1) {
        criticalIds.add(chg.id);
      }
    }

    // Same-wave ownership overlap detection
    const conflictIds = new Map<string, string[]>();
    const byWave = new Map<number, CapabilityChangeSpec[]>();
    for (const chg of changes) {
      const w = waveById.get(chg.id) ?? 0;
      const arr = byWave.get(w) ?? [];
      arr.push(chg);
      byWave.set(w, arr);
    }
    for (const waveItems of byWave.values()) {
      for (let i = 0; i < waveItems.length; i++) {
        for (let j = i + 1; j < waveItems.length; j++) {
          const a = waveItems[i]!;
          const b = waveItems[j]!;
          if (!a.owns?.length || !b.owns?.length) continue;
          const overlap = a.owns.filter((o) => b.owns!.includes(o));
          if (overlap.length > 0) {
            conflictIds.set(a.id, [...(conflictIds.get(a.id) ?? []), ...overlap]);
            conflictIds.set(b.id, [...(conflictIds.get(b.id) ?? []), ...overlap]);
          }
        }
      }
    }

    const maxWave = Math.max(0, ...changes.map((c) => waveById.get(c.id) ?? 0));
    return { depsOf, blocksOf, waveById, criticalIds, conflictIds, maxWave };
  }, [changes]);

  // Deduplicated active blockers across all readiness items
  const activeBlockers = useMemo(() => {
    const grouped = new Map<
      string,
      {
        blocker: ChangeBlockerPayload;
        plainMessage: string;
        blockedChangeTitles: string[];
      }
    >();
    for (const r of capability.readiness) {
      const chg = changes.find((c) => c.id === r.change_id);
      const targetMeta = chg ? resolveEntityMeta(space, capability, chg.target) : undefined;
      const chgTitle = chg ? cleanPlainTitle(chg.title, targetMeta?.name) : cleanPlainTitle(r.title);
      for (const b of r.blockers) {
        const key = `${b.kind}::${b.ref}`;
        const existing = grouped.get(key);
        if (existing) {
          if (!existing.blockedChangeTitles.includes(chgTitle)) {
            existing.blockedChangeTitles.push(chgTitle);
          }
        } else {
          grouped.set(key, {
            blocker: b,
            plainMessage: sanitizeBlockerText(b, capability, space),
            blockedChangeTitles: [chgTitle],
          });
        }
      }
    }
    return [...grouped.values()];
  }, [capability, changes, space]);

  // Summary counts — Ready in Wave 0 ONLY counts unblocked Wave 0 steps with zero upstream dependencies
  const waveCount = changes.length > 0 ? graph.maxWave + 1 : 0;
  const readyNowCount = useMemo(() => {
    return changes.filter((c) => {
      const r = readinessById.get(c.id);
      const hasBlockers = (r?.blockers.length ?? 0) > 0 || (c.needs?.length ?? 0) > 0;
      const isRootWave = (graph.waveById.get(c.id) ?? 0) === 0;
      const hasDeps = (graph.depsOf.get(c.id)?.length ?? 0) > 0;
      return isRootWave && !hasDeps && !hasBlockers;
    }).length;
  }, [changes, readinessById, graph.waveById, graph.depsOf]);

  const blockedCount = useMemo(() => {
    return changes.filter((c) => {
      const r = readinessById.get(c.id);
      return (r?.blockers.length ?? 0) > 0 || (c.needs?.length ?? 0) > 0;
    }).length;
  }, [changes, readinessById]);

  // Synthesized strategy summary if delivery.strategy_summary is absent
  const strategySummary = useMemo(() => {
    if (delivery?.strategy_summary) return delivery.strategy_summary;
    if (changes.length === 0) {
      return "No deployable steps are defined for this capability yet.";
    }
    const wave0 = changes.filter((c) => (graph.waveById.get(c.id) ?? 0) === 0);
    const downstream = changes.length - wave0.length;
    if (downstream > 0) {
      return `Wave 0 locks shared APIs, event schemas, and additive database changes first (${wave0.length} ${wave0.length === 1 ? "step" : "steps"}) so ${downstream} downstream ${downstream === 1 ? "track unblocks" : "parallel tracks unblock"} immediately without waiting on each other.`;
    }
    return `All ${changes.length} deployable ${changes.length === 1 ? "step is" : "steps are"} independent and can be built and deployed in parallel behind safe, backwards-compatible boundaries.`;
  }, [delivery?.strategy_summary, changes, graph.waveById]);

  // Active hover/selection/pinned dependency sets
  const focusChangeId = hoveredChangeId ?? pinnedDepId ?? selectedChangeId;
  const activeUpstream = useMemo(
    () => new Set(focusChangeId ? graph.depsOf.get(focusChangeId) ?? [] : []),
    [focusChangeId, graph.depsOf],
  );
  const activeDownstream = useMemo(
    () => new Set(focusChangeId ? graph.blocksOf.get(focusChangeId) ?? [] : []),
    [focusChangeId, graph.blocksOf],
  );

  const changeById = useMemo(() => {
    const m = new Map<string, CapabilityChangeSpec>();
    for (const c of changes) m.set(c.id, c);
    return m;
  }, [changes]);

  // Filtered changes
  const filteredChanges = useMemo(() => {
    return changes.filter((c) => {
      const r = readinessById.get(c.id);
      const isBlocked = (r?.blockers.length ?? 0) > 0 || (c.needs?.length ?? 0) > 0;
      const isWave0 = (graph.waveById.get(c.id) ?? 0) === 0;
      const hasDeps = (graph.depsOf.get(c.id)?.length ?? 0) > 0;
      if (filterMode === "ready") return isWave0 && !hasDeps && !isBlocked;
      if (filterMode === "critical") return graph.criticalIds.has(c.id);
      if (filterMode === "blocked") return isBlocked;
      return true;
    });
  }, [changes, filterMode, readinessById, graph.waveById, graph.depsOf, graph.criticalIds]);

  // Columns (Waves or Milestones)
  const columns = useMemo(() => {
    if (columnMode === "milestones" && milestones.length > 0) {
      return milestones.map((m, idx) => {
        const count = filteredChanges.filter(
          (c) => c.milestone === m.id || (m.changes ?? []).includes(c.id),
        ).length;
        return {
          id: m.id,
          badge: `Phase ${idx + 1}`,
          goal: cleanPlainTitle(m.name),
          count,
          isWave0: idx === 0,
        };
      });
    }
    return Array.from({ length: graph.maxWave + 1 }, (_, idx) => {
      const count = filteredChanges.filter((c) => (graph.waveById.get(c.id) ?? 0) === idx).length;
      const meta = waveMeta(idx, graph.maxWave);
      return {
        id: `wave-${idx}`,
        badge: meta.badge,
        goal: meta.goal,
        count,
        isWave0: idx === 0,
      };
    });
  }, [columnMode, milestones, filteredChanges, graph.maxWave, graph.waveById]);

  // Swimlanes grouped by touched service/app target (resolved via resolveEntityMeta)
  const swimlanes = useMemo(() => {
    const laneMap = new Map<
      string,
      {
        targetId: string;
        name: string;
        subtitle: string;
        team?: string;
        changes: CapabilityChangeSpec[];
      }
    >();
    for (const chg of filteredChanges) {
      const meta = resolveEntityMeta(space, capability, chg.target);
      const existing = laneMap.get(chg.target);
      if (existing) {
        existing.changes.push(chg);
        if (!existing.team && chg.team) existing.team = chg.team;
      } else {
        laneMap.set(chg.target, {
          targetId: chg.target,
          name: meta.name,
          subtitle: meta.subtitle,
          team: chg.team,
          changes: [chg],
        });
      }
    }
    return [...laneMap.values()].sort((a, b) => {
      const aMinWave = Math.min(...a.changes.map((c) => graph.waveById.get(c.id) ?? 0));
      const bMinWave = Math.min(...b.changes.map((c) => graph.waveById.get(c.id) ?? 0));
      return aMinWave - bMinWave || a.name.localeCompare(b.name);
    });
  }, [filteredChanges, space, capability, graph.waveById]);

  const selectedChange = useMemo(
    () => changes.find((c) => c.id === selectedChangeId) ?? null,
    [changes, selectedChangeId],
  );

  // Synthesized production rollout sequence when delivery.production_rollout is not authored
  const rolloutSteps: readonly ProductionRolloutStep[] = useMemo(() => {
    if (delivery?.production_rollout && delivery.production_rollout.length > 0) {
      return delivery.production_rollout;
    }
    if (changes.length === 0) return [];

    const expandChanges = changes.filter(
      (c) => c.migration?.kind === "expand" || c.rollout?.phase === "expand" || (graph.waveById.get(c.id) ?? 0) === 0,
    );
    const migrateChanges = changes.filter(
      (c) => !expandChanges.includes(c) && c.migration?.kind !== "contract" && c.rollout?.phase !== "contract",
    );
    const contractChanges = changes.filter(
      (c) => c.migration?.kind === "contract" || c.rollout?.phase === "contract",
    );
    const flags = [...new Set(changes.map((c) => cleanFlagLabel(c.rollout?.feature_flag)).filter(Boolean))] as string[];

    const steps: ProductionRolloutStep[] = [];
    if (expandChanges.length > 0) {
      const names = expandChanges.map((c) => resolveEntityMeta(space, capability, c.target).name);
      const uniqueNames = [...new Set(names)].join(", ");
      steps.push({
        step: steps.length + 1,
        title: "Expand Schemas & Deploy Behind Feature Flag (Inactive)",
        detail: `Apply additive database migrations and deploy backwards-compatible contracts for ${uniqueNames} with zero impact on live traffic.`,
        verification_signal: "Health checks green, schema migration succeeds without table locks, and existing endpoints maintain baseline error rates.",
        rollback: "No live traffic depends on the new columns or endpoints yet; stop deployment safely with zero customer impact.",
      });
    }
    if (migrateChanges.length > 0) {
      const names = [...new Set(migrateChanges.map((c) => resolveEntityMeta(space, capability, c.target).name))].join(", ");
      steps.push({
        step: steps.length + 1,
        title: flags.length > 0 ? "Deploy Application Wiring Behind Feature Flag" : "Roll Out Service & Consumer Wiring",
        detail: `Deploy updated application logic across ${names}${flags.length > 0 ? ` gated behind ${flags.join(", ")}` : ""}, preserving backwards compatibility for in-flight requests.`,
        verification_signal: "Canary instances pass automated contract & smoke checks with zero unexpected 4xx/5xx spikes.",
        rollback:
          flags.length > 0
            ? `Toggle ${flags.join(", ")} off immediately (< 60s) to route 100% of traffic back to the previous path.`
            : "Roll back service deployment to the previous image; additive schema remains compatible.",
      });
    }
    if (flags.length > 0) {
      steps.push({
        step: steps.length + 1,
        title: "Progressive Feature-Flag Cutover",
        detail: `Enable ${flags.join(", ")} progressively (internal cohort → 10% → 50% → 100%) while monitoring latency SLOs and business guardrails.`,
        verification_signal: "End-to-end journeys succeed at target SLO budgets and zero guardrail regressions appear across telemetry.",
        rollback: `Flip ${flags.join(", ")} back to off in < 60 seconds; no database rollback required.`,
      });
    }
    if (contractChanges.length > 0) {
      const names = [...new Set(contractChanges.map((c) => resolveEntityMeta(space, capability, c.target).name))].join(", ");
      steps.push({
        step: steps.length + 1,
        title: "Cleanup & Retire Legacy Paths",
        detail: `After bake-in confirms zero legacy callers, remove deprecated fields and temporary flags across ${names}.`,
        verification_signal: "Zero references to retired fields in logs or metrics over the bake-in window.",
        rollback: "Revert cleanup PR before dropping any deprecated storage artifacts.",
      });
    }
    return steps;
  }, [delivery?.production_rollout, changes, graph.waveById, space, capability]);

  const handleBlockerJump = (blocker: ChangeBlockerPayload) => {
    if (blocker.kind === "open_question") {
      try {
        sessionStorage.setItem("gw-cap-focus", blocker.ref);
      } catch {
        // ignore storage errors
      }
      window.dispatchEvent(new CustomEvent("gw-cap-focus", { detail: blocker.ref }));
      onNavigateTab("brief");
      return;
    }
    if (
      blocker.kind === "missing_service_test" ||
      blocker.kind === "missing_contract_test" ||
      blocker.kind === "missing_e2e_test"
    ) {
      onNavigateTab("proof");
      return;
    }
    onNavigateTab("systems");
  };

  if (!delivery || changes.length === 0) {
    return (
      <div className="dp-shell">
        <div className="dp-empty-state">
          <div style={{ fontWeight: 700, fontSize: 15, color: "var(--text)", marginBottom: 6 }}>
            No delivery plan yet
          </div>
          <div>
            This capability does not have deployable waves or rollout steps defined yet.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="dp-shell">
      <RevTabSummaryStrip tab="delivery" diff={revDiff} againstLabel={revAgainstLabel} />
      {/* 1. Top Unblocking & Sequencing Strategy Callout */}
      <section className="dp-strategy-banner">
        <div className="dp-strategy-top">
          <div className="dp-strategy-copy">
            <div className="dp-eyebrow">
              <Sparkles size={13} /> Contracts-First Delivery Strategy
            </div>
            <h2 className="dp-strategy-title">Unblocking Parallel Delivery & Safe Production Rollout</h2>
            <p className="dp-strategy-summary">{renderInlineText(strategySummary)}</p>
          </div>
          <div className="dp-kpi-row">
            <div className="dp-kpi-card">
              <span className="dp-kpi-value">{waveCount}</span>
              <span className="dp-kpi-label">{waveCount === 1 ? "Delivery Wave" : "Parallel Waves"}</span>
            </div>
            <div className="dp-kpi-card emerald">
              <span className="dp-kpi-value">{readyNowCount}</span>
              <span className="dp-kpi-label">Ready in Wave 0</span>
            </div>
            <div className={`dp-kpi-card ${blockedCount > 0 ? "amber" : "emerald"}`}>
              <span className="dp-kpi-value">{blockedCount}</span>
              <span className="dp-kpi-label">
                {blockedCount === 0 ? "Blockers" : "Waiting on Decision"}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Prominent Action Needed to Unblock Parallel Work Bar */}
      {activeBlockers.length > 0 && (
        <section className="dp-blocker-bar" aria-label="Action needed to unblock parallel work">
          <div className="dp-blocker-header">
            <AlertTriangle size={16} />
            <span>
              Action Needed to Unblock Parallel Work ({activeBlockers.length}{" "}
              {activeBlockers.length === 1 ? "item" : "items"})
            </span>
          </div>
          <div className="dp-blocker-list">
            {activeBlockers.map((entry) => {
              const jumpLabel =
                entry.blocker.kind === "open_question"
                  ? "Answer in Brief"
                  : entry.blocker.kind.startsWith("missing_")
                    ? "Review in Proof"
                    : "Inspect in Systems";
              return (
                <div key={`${entry.blocker.kind}:${entry.blocker.ref}`} className="dp-blocker-item">
                  <div className="dp-blocker-text">
                    <span className="dp-blocker-msg">{renderInlineText(entry.plainMessage)}</span>
                    <span className="dp-blocker-meta">
                      Blocks: {entry.blockedChangeTitles.join(" · ")}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="dp-action-btn"
                    onClick={() => handleBlockerJump(entry.blocker)}
                  >
                    <span>{jumpLabel}</span>
                    <ArrowRight size={13} />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 3. View Switcher */}
      <div className="dp-view-bar">
        <div className="dp-segmented" role="tablist" aria-label="Delivery views">
          <button
            type="button"
            role="tab"
            aria-selected={activeView === "board"}
            className={`dp-seg-btn ${activeView === "board" ? "active" : ""}`}
            onClick={() => setActiveView("board")}
          >
            <Layers size={14} />
            <span>Program Board</span>
            <span className="dp-seg-count">{changes.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeView === "migrations"}
            className={`dp-seg-btn ${activeView === "migrations" ? "active" : ""}`}
            onClick={() => setActiveView("migrations")}
          >
            <Database size={14} />
            <span>Migrations & Compatibility</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeView === "rollout"}
            className={`dp-seg-btn ${activeView === "rollout" ? "active" : ""}`}
            onClick={() => setActiveView("rollout")}
          >
            <Clock size={14} />
            <span>Production Rollout Sequence</span>
            <span className="dp-seg-count">{rolloutSteps.length}</span>
          </button>
        </div>

        {activeView === "board" && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--text-muted)" }}>
            <span>Hover or click any card to trace dependencies</span>
          </div>
        )}
      </div>

      {/* 4A. Program Board View */}
      {activeView === "board" && (
        <>
          <div className="dp-board-card">
            <div className="dp-board-toolbar">
              <div className="dp-board-toolbar-group">
                <div className="dp-segmented" style={{ padding: 2 }}>
                  <button
                    type="button"
                    className={`dp-seg-btn ${columnMode === "waves" ? "active" : ""}`}
                    style={{ padding: "4px 10px", fontSize: 12 }}
                    onClick={() => setColumnMode("waves")}
                  >
                    <GitBranch size={12} /> Parallel Waves
                  </button>
                  {milestones.length > 0 && (
                    <button
                      type="button"
                      className={`dp-seg-btn ${columnMode === "milestones" ? "active" : ""}`}
                      style={{ padding: "4px 10px", fontSize: 12 }}
                      onClick={() => setColumnMode("milestones")}
                    >
                      Milestones
                    </button>
                  )}
                </div>
              </div>

              <div className="dp-board-toolbar-group">
                {pinnedDepId && (
                  <button
                    type="button"
                    className="dp-filter-pill active"
                    onClick={() => setPinnedDepId(null)}
                    title="Clear dependency highlight"
                  >
                    <span>Tracing dependencies</span>
                    <X size={11} />
                  </button>
                )}
                {(["all", "ready", "critical", "blocked"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    className={`dp-filter-pill ${filterMode === mode ? "active" : ""}`}
                    onClick={() => setFilterMode(mode)}
                  >
                    {mode === "all"
                      ? "All Steps"
                      : mode === "ready"
                        ? "Ready in Wave 0"
                        : mode === "critical"
                          ? "Critical Path"
                          : "Needs Decision"}
                  </button>
                ))}
              </div>
            </div>

            <div className="dp-board-scroll">
              {swimlanes.length === 0 ? (
                <div style={{ padding: 28, textAlign: "center", color: "var(--text-muted)", fontSize: 13 }}>
                  No deployable steps match the current filter.
                </div>
              ) : (
                <table
                  className="dp-board-table"
                  style={{ minWidth: Math.max(760, 224 + columns.length * 268) }}
                >
                  <thead>
                    <tr>
                      <th className="dp-board-th-lane">Service / Team</th>
                      {columns.map((col) => (
                        <th key={col.id} className={`dp-board-th-col ${col.isWave0 ? "wave0" : ""}`}>
                          <div className="dp-col-head-row">
                            <span className={`dp-col-phase-pill ${col.isWave0 ? "wave0" : ""}`}>
                              {col.badge}
                            </span>
                            <span className="dp-col-count-pill">
                              {col.count} {col.count === 1 ? "card" : "cards"}
                            </span>
                          </div>
                          <div className="dp-col-goal">{col.goal}</div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {swimlanes.map((lane) => {
                      const isStore = lane.targetId.startsWith("store:");
                      return (
                      <tr key={lane.targetId}>
                        <td className="dp-lane-cell">
                          <div className="dp-lane-top">
                            <span className={`dp-lane-icon ${isStore ? "store" : "service"}`}>
                              <EntityKindIcon id={lane.targetId} size={14} />
                            </span>
                            <div className="dp-lane-text">
                              <div className="dp-lane-title">{lane.name}</div>
                              <div className="dp-lane-sub">
                                {lane.team ? `${lane.team} · ${lane.subtitle}` : lane.subtitle}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            className="dp-lane-jump"
                            onClick={() =>
                              onOpenEntity(
                                lane.targetId,
                                isStore ? { dbview: "tables" } : { tab: "entrypoints" },
                              )
                            }
                          >
                            <span>{isStore ? "View Database" : "View Service"}</span>
                            <ArrowUpRight size={12} />
                          </button>
                        </td>
                        {columns.map((col) => {
                          const cellChanges = lane.changes.filter((c) => {
                            if (columnMode === "milestones" && milestones.length > 0) {
                              const m = milestones.find((ms) => ms.id === col.id);
                              return c.milestone === col.id || Boolean(m?.changes?.includes(c.id));
                            }
                            return `wave-${graph.waveById.get(c.id) ?? 0}` === col.id;
                          });

                          return (
                            <td key={col.id} className="dp-grid-cell">
                              <div className="dp-cell-stack">
                                {cellChanges.map((chg) => {
                                  const readiness = readinessById.get(chg.id);
                                  const isBlocked =
                                    (readiness?.blockers.length ?? 0) > 0 || (chg.needs?.length ?? 0) > 0;
                                  const isSelected = selectedChangeId === chg.id;
                                  const isPinned = pinnedDepId === chg.id;
                                  const isUp = activeUpstream.has(chg.id);
                                  const isDown = activeDownstream.has(chg.id);
                                  const isCritical = graph.criticalIds.has(chg.id);
                                  const isDimmed = Boolean(
                                    focusChangeId && focusChangeId !== chg.id && !isUp && !isDown,
                                  );
                                  const depIds = graph.depsOf.get(chg.id) ?? [];
                                  const blockIds = graph.blocksOf.get(chg.id) ?? [];
                                  const depsCount = depIds.length;
                                  const blocksCount = blockIds.length;
                                  const firstDepSlice =
                                    depsCount === 1
                                      ? changeById.get(depIds[0]!)?.implements_slices?.[0]
                                      : undefined;
                                  const waveIdx = graph.waveById.get(chg.id) ?? 0;
                                  const isDbChange = changeModifiesDatabase(chg, capability);
                                  const accent = cardAccentKind(chg, waveIdx, isDbChange);
                                  const migTag = formatMigrationTag(chg, capability);
                                  const flagName = cleanFlagLabel(chg.rollout?.feature_flag);
                                  const isWave0Ready = !isBlocked && waveIdx === 0 && depsCount === 0;
                                  const hasCompat = Boolean(
                                    chg.backwards_compatibility || chg.rollout?.compatibility,
                                  );
                                  const hasConflict = (graph.conflictIds.get(chg.id)?.length ?? 0) > 0;

                                  const chgDelta = changeDeltaById.get(chg.id);
                                  const cardClasses = [
                                    "dp-step-card",
                                    `accent-${accent}`,
                                    chgDelta ? "rev-delta-card" : "",
                                    isSelected || isPinned ? "selected" : "",
                                    isUp ? "upstream" : "",
                                    isDown ? "downstream" : "",
                                    isCritical ? "critical" : "",
                                    isDimmed ? "dimmed" : "",
                                  ]
                                    .filter(Boolean)
                                    .join(" ");

                                  return (
                                    <div
                                      key={chg.id}
                                      className={cardClasses}
                                      role="button"
                                      tabIndex={0}
                                      onClick={() =>
                                        setSelectedChangeId((prev) => (prev === chg.id ? null : chg.id))
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter" || e.key === " ") {
                                          e.preventDefault();
                                          setSelectedChangeId((prev) => (prev === chg.id ? null : chg.id));
                                        }
                                      }}
                                      onMouseEnter={() => setHoveredChangeId(chg.id)}
                                      onMouseLeave={() => setHoveredChangeId(null)}
                                    >
                                      <div className="dp-card-tags">
                                        <span className={`dp-pill ${isBlocked ? "amber" : isWave0Ready ? "emerald" : "sky"}`}>
                                          {isBlocked ? "Needs Decision" : isWave0Ready ? "Ready (Wave 0)" : `After Wave ${Math.max(0, waveIdx - 1)}`}
                                        </span>
                                        <div className="dp-tag-group">
                                          {chgDelta && <RevDeltaPill kind={chgDelta.kind} />}
                                          {isUp && <span className="dp-pill rose">Depends On</span>}
                                          {isDown && <span className="dp-pill emerald">Unblocks</span>}
                                          {isCritical && !isUp && !isDown && (
                                            <span className="dp-pill amber">Critical Path</span>
                                          )}
                                        </div>
                                      </div>

                                      {chgDelta && (chgDelta.wave_from !== undefined || chgDelta.migration_changed || chgDelta.rollout_changed || (chgDelta.depends_on_added?.length ?? 0) > 0 || (chgDelta.depends_on_removed?.length ?? 0) > 0) && (
                                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                                          {chgDelta.wave_from !== undefined && chgDelta.wave_to !== undefined && (
                                            <RevWasNow label="Wave" from={chgDelta.wave_from} to={chgDelta.wave_to} />
                                          )}
                                          {chgDelta.migration_changed && (
                                            <span className="rev-was-now">Migration Δ</span>
                                          )}
                                          {chgDelta.rollout_changed && (
                                            <span className="rev-was-now">Rollout / Flag Δ</span>
                                          )}
                                          {chgDelta.depends_on_added && chgDelta.depends_on_added.length > 0 && (
                                            <span className="rev-was-now">+dep: {chgDelta.depends_on_added.map(humanizeId).join(", ")}</span>
                                          )}
                                          {chgDelta.depends_on_removed && chgDelta.depends_on_removed.length > 0 && (
                                            <span className="rev-was-now">-dep: {chgDelta.depends_on_removed.map(humanizeId).join(", ")}</span>
                                          )}
                                        </div>
                                      )}

                                      <div className="dp-card-title">
                                        {renderInlineText(cleanPlainTitle(chg.title, lane.name))}
                                      </div>

                                      {(chg.plain_summary || chg.migration?.summary || chg.rollout?.compatibility) && (
                                        <div className="dp-card-summary">
                                          {renderInlineText(
                                            chg.plain_summary ?? chg.migration?.summary ?? chg.rollout?.compatibility,
                                          )}
                                        </div>
                                      )}

                                      {/* Migration, Feature Flag, Compatibility Tags */}
                                      {(migTag || flagName || hasCompat) && (
                                        <div className="dp-tag-group">
                                          {migTag && (
                                            <span className={`dp-pill ${migTag.tone}`}>{migTag.label}</span>
                                          )}
                                          {flagName && (
                                            <span className="dp-pill violet">
                                              <Flag size={10} /> Feature Flag
                                            </span>
                                          )}
                                          {hasCompat && (
                                            <span className="dp-pill sky">Backwards-Compatible</span>
                                          )}
                                        </div>
                                      )}

                                      {/* Linked Tab 4 Work Slices */}
                                      {chg.implements_slices && chg.implements_slices.length > 0 && (
                                        <div className="dp-slice-row">
                                          {chg.implements_slices.map((sl) => (
                                            <button
                                              key={sl}
                                              type="button"
                                              className="dp-slice-btn"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                jumpToSystemsService(chg.target, sl);
                                              }}
                                              title={`View Slice ${sl} for ${lane.name} in Systems & Data`}
                                            >
                                              Slice {sl}
                                            </button>
                                          ))}
                                        </div>
                                      )}

                                      {hasConflict && (
                                        <div style={{ fontSize: 11, color: "var(--amber-ink)", display: "flex", alignItems: "center", gap: 4 }}>
                                          <AlertTriangle size={11} /> Shared code area with another step in this wave
                                        </div>
                                      )}

                                      <div className="dp-card-footer">
                                        <div className="dp-dep-pills">
                                          {depsCount > 0 ? (
                                            <button
                                              type="button"
                                              className={`dp-dep-chip needs ${isPinned ? "active" : ""}`}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setPinnedDepId((prev) => (prev === chg.id ? null : chg.id));
                                              }}
                                              title="Highlight upstream dependencies"
                                            >
                                              Needs {firstDepSlice ?? depsCount}
                                            </button>
                                          ) : (
                                            <span className="dp-dep-root">Starts Wave 0</span>
                                          )}
                                          {blocksCount > 0 && (
                                            <button
                                              type="button"
                                              className={`dp-dep-chip unblocks ${isPinned ? "active" : ""}`}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setPinnedDepId((prev) => (prev === chg.id ? null : chg.id));
                                              }}
                                              title="Highlight downstream cards unblocked by this step"
                                            >
                                              Unblocks {blocksCount}
                                            </button>
                                          )}
                                        </div>
                                        <span className="dp-inspect-cue">
                                          {isSelected ? "Hide" : "Inspect"}
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {removedChanges.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--rev-violet-ink)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                Removed in this Revision ({removedChanges.length})
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 10 }}>
                {removedChanges.map((rc) => (
                  <div key={`rm-chg-${rc.id}`} className="dp-step-card rev-delta-ghost" style={{ cursor: "default" }}>
                    <div className="dp-card-tags">
                      <RevDeltaPill kind="removed" />
                      {rc.wave_from !== undefined && (
                        <span className="badge" style={{ fontSize: 10.5 }}>Was Wave {rc.wave_from}</span>
                      )}
                    </div>
                    <div className="dp-card-title" style={{ textDecoration: "line-through" }}>
                      {renderInlineText(cleanPlainTitle(rc.title))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Selected Step Right-Hand Slide-Over Inspector Drawer */}
          {selectedChange && (() => {
            const targetMeta = resolveEntityMeta(space, capability, selectedChange.target);
            const upstreamChanges = (graph.depsOf.get(selectedChange.id) ?? [])
              .map((id) => changes.find((c) => c.id === id))
              .filter((c): c is CapabilityChangeSpec => Boolean(c));
            const downstreamChanges = (graph.blocksOf.get(selectedChange.id) ?? [])
              .map((id) => changes.find((c) => c.id === id))
              .filter((c): c is CapabilityChangeSpec => Boolean(c));
            const migTag = formatMigrationTag(selectedChange, capability);
            const flagName = cleanFlagLabel(selectedChange.rollout?.feature_flag);
            const compatText = selectedChange.backwards_compatibility ?? selectedChange.rollout?.compatibility;

            return (
              <div
                className="dp-drawer-backdrop"
                onClick={() => setSelectedChangeId(null)}
                role="presentation"
              >
                <aside
                  className="dp-detail-drawer"
                  role="dialog"
                  aria-modal="true"
                  aria-label="Selected deployable step details"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="dp-detail-header">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="dp-eyebrow">
                        Wave {graph.waveById.get(selectedChange.id) ?? 0} · Deployable Step Details
                      </div>
                      <h3 style={{ margin: "0 0 8px", fontSize: 16, fontWeight: 700, color: "var(--text)", lineHeight: 1.35 }}>
                        {renderInlineText(cleanPlainTitle(selectedChange.title, targetMeta.name))}
                      </h3>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <EntityLink
                          id={selectedChange.target}
                          label={targetMeta.name}
                          onOpen={(id) =>
                            onOpenEntity(id, id.startsWith("store:") ? { dbview: "tables" } : { tab: "entrypoints" })
                          }
                        />
                        {migTag && <span className={`dp-pill ${migTag.tone}`}>{migTag.label}</span>}
                        {flagName && (
                          <span className="dp-pill violet">
                            <Flag size={10} /> Flag: {flagName}
                          </span>
                        )}
                        {selectedChange.implements_slices?.map((sl) => (
                          <button
                            key={sl}
                            type="button"
                            className="dp-slice-btn"
                            onClick={() => jumpToSystemsService(selectedChange.target, sl)}
                          >
                            Slice {sl} <ChevronRight size={11} />
                          </button>
                        ))}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setSelectedChangeId(null)}
                      title="Close details (Esc)"
                      aria-label="Close step inspector"
                    >
                      <X size={15} /> Close
                    </button>
                  </div>

                  <div className="dp-drawer-body">
                    {selectedChange.plain_summary && (
                      <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: "var(--text)" }}>
                        {renderInlineText(selectedChange.plain_summary)}
                      </p>
                    )}

                    <div className="dp-drawer-stack">
                      <div className="dp-detail-box">
                        <span className="dp-detail-box-title">
                          <Database size={13} /> Migration & Data Safety
                        </span>
                        <div className="dp-detail-box-body">
                          {renderInlineText(
                            selectedChange.migration?.summary ??
                              "No destructive schema change required for this step.",
                          )}
                        </div>
                      </div>

                      <div className="dp-detail-box">
                        <span className="dp-detail-box-title">
                          <ShieldCheck size={13} /> Backwards Compatibility
                        </span>
                        <div className="dp-detail-box-body">
                          {renderInlineText(
                            compatText ??
                              "Compatible with currently deployed versions during rolling upgrade.",
                          )}
                        </div>
                      </div>

                      <div className="dp-detail-box">
                        <span className="dp-detail-box-title">
                          <RotateCcw size={13} /> Rollback Plan
                        </span>
                        <div className="dp-detail-box-body">
                          {renderInlineText(
                            selectedChange.rollout?.rollback_plan ??
                              (flagName
                                ? `Disable feature flag "${flagName}" to revert traffic in under 60 seconds.`
                                : "Redeploy previous version; additive changes remain safe."),
                          )}
                        </div>
                      </div>
                    </div>

                    {(upstreamChanges.length > 0 || downstreamChanges.length > 0) && (
                      <div className="dp-drawer-stack">
                        {upstreamChanges.length > 0 && (
                          <div className="dp-detail-box">
                            <span className="dp-detail-box-title">Depends On ({upstreamChanges.length})</span>
                            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              {upstreamChanges.map((u) => {
                                const um = resolveEntityMeta(space, capability, u.target);
                                return (
                                  <button
                                    key={u.id}
                                    type="button"
                                    className="dp-filter-pill"
                                    style={{ justifyContent: "space-between", borderRadius: 8, padding: "6px 10px", textAlign: "left" }}
                                    onClick={() => setSelectedChangeId(u.id)}
                                  >
                                    <span>{cleanPlainTitle(u.title, um.name)}</span>
                                    <span style={{ fontSize: 11, color: "var(--text-faint)", flexShrink: 0 }}>{um.name}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                        {downstreamChanges.length > 0 && (
                          <div className="dp-detail-box">
                            <span className="dp-detail-box-title">Unblocks ({downstreamChanges.length})</span>
                            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              {downstreamChanges.map((d) => {
                                const dm = resolveEntityMeta(space, capability, d.target);
                                return (
                                  <button
                                    key={d.id}
                                    type="button"
                                    className="dp-filter-pill"
                                    style={{ justifyContent: "space-between", borderRadius: 8, padding: "6px 10px", textAlign: "left" }}
                                    onClick={() => setSelectedChangeId(d.id)}
                                  >
                                    <span>{cleanPlainTitle(d.title, dm.name)}</span>
                                    <span style={{ fontSize: 11, color: "var(--text-faint)", flexShrink: 0 }}>{dm.name}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Collapsed Agent File Scope & Technical Details */}
                    {((selectedChange.owns && selectedChange.owns.length > 0) || selectedChange.repo) && (
                      <details className="dp-tech-details">
                        <summary>
                          <Code2 size={13} /> Agent Scope & Technical Details
                        </summary>
                        <div className="dp-tech-body">
                          {selectedChange.repo && (
                            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                              Repository: <strong style={{ color: "var(--text)" }}>{selectedChange.repo}</strong>
                            </div>
                          )}
                          {selectedChange.owns && selectedChange.owns.length > 0 && (
                            <div>
                              <div style={{ fontSize: 11.5, color: "var(--text-faint)", marginBottom: 6 }}>
                                Owned paths for parallel build isolation:
                              </div>
                              <ul className="dp-path-list">
                                {selectedChange.owns.map((path) => (
                                  <li key={path} className="dp-path-chip">
                                    {path}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      </details>
                    )}
                  </div>
                </aside>
              </div>
            );
          })()}

          {/* Quick next-step link to Production Rollout Sequence */}
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              className="dp-action-btn accent"
              onClick={() => setActiveView("rollout")}
            >
              <span>Review Production Rollout Sequence ({rolloutSteps.length} steps)</span>
              <ArrowRight size={13} />
            </button>
          </div>
        </>
      )}

      {/* 4B. Migrations & Compatibility View */}
      {activeView === "migrations" && (() => {
        const expandCount = changes.filter(
          (c) => c.migration?.kind === "expand" || c.rollout?.phase === "expand" || (graph.waveById.get(c.id) ?? 0) === 0,
        ).length;
        const migrateCount = changes.filter(
          (c) =>
            c.migration?.kind === "backfill" ||
            c.migration?.kind === "dual-write" ||
            c.migration?.kind === "cutover" ||
            c.rollout?.phase === "migrate" ||
            c.rollout?.phase === "flag" ||
            Boolean(c.rollout?.feature_flag),
        ).length;
        const contractCount = changes.filter(
          (c) => c.migration?.kind === "contract" || c.rollout?.phase === "contract",
        ).length;
        const featureFlags = [...new Set(changes.map((c) => cleanFlagLabel(c.rollout?.feature_flag)).filter(Boolean))] as string[];

        return (
        <section style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          {/* Visual Expand → Migrate → Contract Stepper */}
          <div className="dp-emc-card">
            <div className="dp-emc-header">
              <div className="dp-eyebrow" style={{ marginBottom: 0 }}>
                <ShieldCheck size={13} /> Zero-Downtime Rollout Pattern
              </div>
              {featureFlags.length > 0 && (
                <div className="dp-tag-group">
                  {featureFlags.map((fl) => (
                    <span key={fl} className="dp-pill violet">
                      <Flag size={10} /> {fl}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="dp-emc-stepper">
              <div className={`dp-emc-step ${expandCount > 0 ? "active teal" : ""}`}>
                <div className="dp-emc-step-top">
                  <span className="dp-emc-num teal">1</span>
                  <span className="dp-emc-label">Expand</span>
                  <span className="dp-emc-count">{expandCount} {expandCount === 1 ? "change" : "changes"}</span>
                </div>
                <p className="dp-emc-desc">
                  Add nullable columns, tables, and inactive API contracts with zero impact on live callers.
                </p>
              </div>
              <div className="dp-emc-arrow" aria-hidden="true">
                <ArrowRight size={15} />
              </div>
              <div className={`dp-emc-step ${migrateCount > 0 ? "active violet" : ""}`}>
                <div className="dp-emc-step-top">
                  <span className="dp-emc-num violet">2</span>
                  <span className="dp-emc-label">Migrate & Gate</span>
                  <span className="dp-emc-count">{migrateCount} {migrateCount === 1 ? "change" : "changes"}</span>
                </div>
                <p className="dp-emc-desc">
                  Dual-write or backfill safely, then shift traffic progressively behind feature flags.
                </p>
              </div>
              <div className="dp-emc-arrow" aria-hidden="true">
                <ArrowRight size={15} />
              </div>
              <div className={`dp-emc-step ${contractCount > 0 ? "active emerald" : ""}`}>
                <div className="dp-emc-step-top">
                  <span className="dp-emc-num emerald">3</span>
                  <span className="dp-emc-label">Contract</span>
                  <span className="dp-emc-count">{contractCount} {contractCount === 1 ? "change" : "changes"}</span>
                </div>
                <p className="dp-emc-desc">
                  After bake-in confirms zero legacy readers, retire temporary flags and old paths.
                </p>
              </div>
            </div>
          </div>

          <div className="dp-migration-grid">
            {changes.map((chg) => {
              const targetMeta = resolveEntityMeta(space, capability, chg.target);
              const migTag = formatMigrationTag(chg, capability);
              const flagName = cleanFlagLabel(chg.rollout?.feature_flag);
              const compat = chg.backwards_compatibility ?? chg.rollout?.compatibility;
              return (
                <div key={chg.id} className="dp-migration-card">
                  <div className="dp-migration-head">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <EntityLink
                        id={chg.target}
                        label={targetMeta.name}
                        onOpen={(id) =>
                          onOpenEntity(id, id.startsWith("store:") ? { dbview: "tables" } : { tab: "entrypoints" })
                        }
                      />
                      <div className="dp-tag-group">
                        <span className="dp-pill">Wave {graph.waveById.get(chg.id) ?? 0}</span>
                        {migTag && <span className={`dp-pill ${migTag.tone}`}>{migTag.label}</span>}
                      </div>
                    </div>
                    <div className="dp-migration-title">
                      {renderInlineText(cleanPlainTitle(chg.title, targetMeta.name))}
                    </div>
                  </div>

                  <div className="dp-spec-rows">
                    {chg.migration?.summary && (
                      <div className="dp-spec-row">
                        <span className="dp-spec-row-label">
                          <Database size={12} /> Migration Approach
                        </span>
                        <div className="dp-spec-row-body">{renderInlineText(chg.migration.summary)}</div>
                      </div>
                    )}

                    <div className="dp-spec-row">
                      <span className="dp-spec-row-label">
                        <ShieldCheck size={12} /> Backwards Compatibility
                      </span>
                      <div className="dp-spec-row-body">
                        {renderInlineText(
                          compat ?? "Safe to roll out alongside existing callers and event consumers.",
                        )}
                      </div>
                    </div>

                    {(flagName || chg.rollout?.rollback_plan) && (
                      <div className="dp-spec-row">
                        <span className="dp-spec-row-label">
                          <RotateCcw size={12} /> Feature Flag & Instant Rollback
                        </span>
                        <div className="dp-spec-row-body">
                          {flagName && (
                            <div style={{ marginBottom: chg.rollout?.rollback_plan ? 4 : 0 }}>
                              <span className="dp-pill violet" style={{ marginRight: 6 }}>
                                <Flag size={10} /> {flagName}
                              </span>
                            </div>
                          )}
                          {chg.rollout?.rollback_plan && (
                            <div>{renderInlineText(chg.rollout.rollback_plan)}</div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Data-at-rest & Event projection compatibility callouts from data.yaml */}
          {((capability.data?.at_rest?.length ?? 0) > 0 || (capability.data?.in_motion?.length ?? 0) > 0) && (
            <div className="dp-board-card">
              <div className="dp-board-toolbar">
                <div className="dp-eyebrow" style={{ marginBottom: 0 }}>
                  <Database size={13} /> Store & Wire Contract Compatibility Guarantees
                </div>
              </div>
              <div className="dp-compat-list">
                {(capability.data?.at_rest ?? []).map((st) => {
                  const meta = resolveEntityMeta(space, capability, st.store);
                  const rawStrategy = typeof st.rollout === "object" ? st.rollout?.strategy : undefined;
                  const humanStrategy =
                    rawStrategy === "expand-migrate-contract"
                      ? "Expand → Migrate → Contract: add new tables/columns first, migrate traffic behind feature flag, then clean up."
                      : rawStrategy;
                  const rolloutNote =
                    typeof st.rollout === "string"
                      ? st.rollout
                      : st.rollout?.expand ?? humanStrategy;
                  return (
                    <div key={st.store} className="dp-compat-row">
                      <div className="dp-compat-entity">
                        <EntityLink
                          id={st.store}
                          label={meta.name}
                          onOpen={(id) => onOpenEntity(id, { dbview: "tables" })}
                        />
                      </div>
                      <div className="dp-compat-desc">
                        {renderInlineText(
                          rolloutNote ??
                            st.notes ??
                            (st.expand_changes?.length
                              ? st.expand_changes.join(" · ")
                              : "Additive storage updates applied before application cutover."),
                        )}
                      </div>
                    </div>
                  );
                })}
                {(capability.data?.in_motion ?? []).map((proj) => (
                  <div key={proj.id} className="dp-compat-row">
                    <div className="dp-compat-entity">
                      <span className="dp-compat-name">{humanizeId(proj.id)}</span>
                    </div>
                    <div className="dp-compat-desc">
                      {renderInlineText(
                        proj.compatibility ??
                          "Additive fields only; existing consumers ignore unknown properties safely.",
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
        );
      })()}

      {/* 4C. Production Rollout Sequence View */}
      {activeView === "rollout" && (
        <section className="dp-timeline" aria-label="Production rollout sequence">
          {rolloutSteps.map((step, idx) => {
            const stepDelta = rolloutDeltaByStep.get(step.step);
            return (
              <div key={step.step} className={`dp-timeline-step ${stepDelta ? "rev-delta-card" : ""}`} style={stepDelta ? { paddingLeft: 10, borderRadius: 8 } : undefined}>
                <div className="dp-timeline-rail-col">
                  <div className="dp-step-num">{step.step}</div>
                  {idx < rolloutSteps.length - 1 && <div className="dp-timeline-connector" aria-hidden="true" />}
                </div>
                <div className="dp-step-content">
                  <div className="dp-step-title" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span>{renderInlineText(humanizeRolloutJargon(step.title))}</span>
                    {stepDelta && <RevDeltaPill kind={stepDelta.kind} />}
                  </div>
                  <div className="dp-step-detail">{renderInlineText(humanizeRolloutJargon(step.detail))}</div>
                  {(step.verification_signal || step.rollback) && (
                    <div className="dp-step-signals">
                      {step.verification_signal && (
                        <div className="dp-signal-box verify">
                          <div className="dp-signal-label">
                            <CheckCircle2 size={13} /> Production Verification Signal
                          </div>
                          <div className="dp-signal-body">{renderInlineText(step.verification_signal)}</div>
                        </div>
                      )}
                      {step.rollback && (
                        <div className="dp-signal-box rollback">
                          <div className="dp-signal-label">
                            <RotateCcw size={13} /> Instant Rollback Playbook
                          </div>
                          <div className="dp-signal-body">{renderInlineText(step.rollback)}</div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          {removedRolloutSteps.map((rs) => (
            <div key={`rm-rollout-${rs.step}`} className="dp-timeline-step rev-delta-ghost" style={{ padding: "8px 12px", borderRadius: 8 }}>
              <div className="dp-timeline-rail-col">
                <div className="dp-step-num">{rs.step}</div>
              </div>
              <div className="dp-step-content">
                <div className="dp-step-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ textDecoration: "line-through" }}>{renderInlineText(rs.title)}</span>
                  <RevDeltaPill kind="removed" />
                </div>
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
