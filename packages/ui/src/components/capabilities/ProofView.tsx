import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Box,
  CheckCircle2,
  Compass,
  Database,
  Filter,
  Gauge,
  GitCompareArrows,
  Globe,
  Play,
  Radio,
  Server,
  ShieldCheck,
  Smartphone,
  Terminal,
  User,
  X,
  Zap,
} from "lucide-react";
import type React from "react";
import { useMemo, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type {
  CapabilitySemanticDiff,
  ContractTestSpec,
  CoverageGapItem,
  EndToEndTestSpec,
  LoadedCapabilityPayload,
  ProofTestCategory,
  ServiceTestSpec,
  SpacePayload,
} from "../../types";
import { EntityLink } from "../shared/EntityLink";
import { InteractiveViewport } from "../shared/InteractiveViewport";
import "./delivery-proof.css";
import { humanizeId, renderInlineText, resolveEntityMeta } from "./humanize";
import { RevDeltaPill, RevTabSummaryStrip, RevWasNow } from "./RevisionDiffChrome";

export interface ProofViewProps {
  readonly space: SpacePayload;
  readonly capability: LoadedCapabilityPayload;
  readonly revDiff?: CapabilitySemanticDiff;
  readonly revAgainstLabel?: string;
  readonly onOpenEntity: (entityId: string, navOptions?: EntityNavOptions) => void;
  readonly onNavigateTab: (tab: string, opts?: { wt?: string; step?: number }) => void;
}

type LayerFilter = "all" | "service" | "contract" | "e2e";
type MapSelection =
  | { readonly kind: "all" }
  | { readonly kind: "node"; readonly entityId: string }
  | { readonly kind: "edge"; readonly from: string; readonly to: string }
  | { readonly kind: "journey"; readonly walkthroughId: string };

const CATEGORY_META: Record<
  ProofTestCategory,
  { label: string; tone: "emerald" | "amber" | "rose" | "violet" | "teal" }
> = {
  "happy-path": { label: "Happy Path", tone: "emerald" },
  "edge-case": { label: "Edge Case", tone: "amber" },
  "failure-recovery": { label: "Failure Recovery", tone: "rose" },
  "security-invariant": { label: "Security Invariant", tone: "violet" },
  compatibility: { label: "Compatibility", tone: "teal" },
};

function verificationModeLabel(kind: string | undefined): string {
  if (kind === "inspect") return "Visual Inspection";
  if (kind === "ask") return "Live Trial";
  return "Automated";
}

function cleanTestTitle(title: string | undefined, statement: string, fallbackId: string): string {
  if (title && title.trim()) {
    return title.replace(/\b(?:service-test|contract-test|e2e|change|walkthrough):([a-zA-Z0-9_./-]+)/g, (_m, slug: string) =>
      humanizeId(slug),
    );
  }
  const cleanStmt = statement.trim();
  if (cleanStmt.length > 0 && cleanStmt.length <= 84) {
    return cleanStmt.replace(/\.$/, "");
  }
  const humanized = humanizeId(fallbackId);
  return humanized || cleanStmt.slice(0, 78) + "…";
}

function formatArrows(text: string): string {
  return text.replace(/\s*->\s*/g, " → ");
}

function sanitizeGapLabel(gap: CoverageGapItem, space: SpacePayload, capability: LoadedCapabilityPayload): string {
  if (gap.kind === "component" && gap.entity_id) {
    return formatArrows(`Uncovered component: ${resolveEntityMeta(space, capability, gap.entity_id).name}`);
  }
  if (gap.kind === "connection" && gap.from && gap.to) {
    const fromName = resolveEntityMeta(space, capability, gap.from).name;
    const toName = resolveEntityMeta(space, capability, gap.to).name;
    return formatArrows(`Uncovered seam: ${fromName} → ${toName}`);
  }
  if (gap.kind === "journey") {
    return formatArrows(`Uncovered journey: ${gap.label.replace(/\bwalkthrough:/g, "")}`);
  }
  return formatArrows(
    gap.label.replace(/\b(?:service|app|store|topic|external|walkthrough|change):([a-zA-Z0-9_./-]+)/g, (match) =>
      resolveEntityMeta(space, capability, match).name,
    ),
  );
}

function resolveOutcomeOrRule(ref: string, capability: LoadedCapabilityPayload): string {
  for (const inv of capability.manifest.brief.invariants ?? []) {
    if (typeof inv !== "string" && inv.id === ref) return inv.rule;
  }
  for (const rule of capability.topology?.business_rules ?? []) {
    if (rule.id === ref) return rule.logic;
  }
  if (ref.includes(" ") && !/^[a-z-]+:/.test(ref)) return ref;
  return humanizeId(ref);
}

function formatSloMetric(raw: string): string {
  const humanized = humanizeId(raw);
  return humanized
    .replace(/\bP(50|90|95|99)\s+Ms\b/gi, (_m, pct: string) => `p${pct} Latency`)
    .replace(/\bP(50|90|95|99)\s+Duration\b/gi, (_m, pct: string) => `p${pct} Latency`)
    .replace(/\bP(50|90|95|99)\b/g, (_m, pct: string) => `p${pct}`)
    .replace(/\bSeconds\b/g, "Time")
    .replace(/\bMs\b/g, "Latency")
    .replace(/\s+/g, " ")
    .trim();
}

function NodeKindIcon({ kind }: { kind: "actor" | "app" | "service" | "module" | "external" | "store" | "cache" | "topic" }) {
  switch (kind) {
    case "actor":
      return <User size={14} />;
    case "app":
      return <Smartphone size={14} />;
    case "module":
      return <Box size={14} />;
    case "external":
      return <Globe size={14} />;
    case "store":
      return <Database size={14} />;
    case "cache":
      return <Zap size={14} />;
    case "topic":
      return <Radio size={14} />;
    default:
      return <Server size={14} />;
  }
}

function renderGwtBlock(test: {
  readonly given?: string;
  readonly when?: string;
  readonly then?: string | readonly string[];
  readonly statement: string;
}): React.JSX.Element {
  const hasGwt = Boolean(test.given || test.when || test.then);
  if (hasGwt) {
    const thenList = Array.isArray(test.then) ? test.then : test.then ? [test.then] : [];
    return (
      <div className="dp-gwt-table">
        {test.given && (
          <div className="dp-gwt-row">
            <span className="dp-gwt-kw given">GIVEN</span>
            <span className="dp-gwt-text">{renderInlineText(test.given)}</span>
          </div>
        )}
        {test.when && (
          <div className="dp-gwt-row">
            <span className="dp-gwt-kw when">WHEN</span>
            <span className="dp-gwt-text">{renderInlineText(test.when)}</span>
          </div>
        )}
        {thenList.length > 0 && (
          <div className="dp-gwt-row">
            <span className="dp-gwt-kw then">THEN</span>
            <span className="dp-gwt-text">
              {thenList.length === 1 ? (
                renderInlineText(thenList[0])
              ) : (
                <ul className="dp-gwt-then-list">
                  {thenList.map((item, idx) => (
                    <li key={idx}>{renderInlineText(item)}</li>
                  ))}
                </ul>
              )}
            </span>
          </div>
        )}
      </div>
    );
  }

  // Fallback for legacy tests that only provide `statement`
  return (
    <div className="dp-gwt-table">
      <div className="dp-gwt-row">
        <span className="dp-gwt-kw then">THEN</span>
        <span className="dp-gwt-text">{renderInlineText(test.statement)}</span>
      </div>
    </div>
  );
}

export function ProofView({
  space,
  capability,
  revDiff,
  revAgainstLabel,
  onOpenEntity,
  onNavigateTab,
}: ProofViewProps): React.JSX.Element {
  const proof = capability.proof;
  const serviceTests = proof?.service_tests ?? [];
  const contractTests = proof?.contract_tests ?? [];
  const e2eTests = proof?.end_to_end_tests ?? [];
  const slos = proof?.slos ?? [];
  const coverage = capability.coverage;

  const proofDiff = revDiff?.proof;
  const serviceDeltaById = useMemo(
    () => new Map((proofDiff?.service_tests ?? []).map((t) => [t.id, t])),
    [proofDiff],
  );
  const contractDeltaById = useMemo(
    () => new Map((proofDiff?.contract_tests ?? []).map((t) => [t.id, t])),
    [proofDiff],
  );
  const e2eDeltaById = useMemo(
    () => new Map((proofDiff?.end_to_end_tests ?? []).map((t) => [t.id, t])),
    [proofDiff],
  );
  const sloDeltaByMetric = useMemo(
    () => new Map((proofDiff?.slos ?? []).map((s) => [s.metric, s])),
    [proofDiff],
  );
  const removedServiceTests = useMemo(
    () => (proofDiff?.service_tests ?? []).filter((t) => t.kind === "removed"),
    [proofDiff],
  );
  const removedContractTests = useMemo(
    () => (proofDiff?.contract_tests ?? []).filter((t) => t.kind === "removed"),
    [proofDiff],
  );
  const removedE2eTests = useMemo(
    () => (proofDiff?.end_to_end_tests ?? []).filter((t) => t.kind === "removed"),
    [proofDiff],
  );
  const removedSlos = useMemo(
    () => (proofDiff?.slos ?? []).filter((s) => s.kind === "removed"),
    [proofDiff],
  );

  const [mapSelection, setMapSelection] = useState<MapSelection>({ kind: "all" });
  const [layerFilter, setLayerFilter] = useState<LayerFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<ProofTestCategory | "all">("all");

  // Map change_id -> target entity_id so service tests linked via `change` resolve to their component
  const changeTargetMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const chg of capability.delivery?.changes ?? []) {
      m.set(chg.id, chg.target);
    }
    return m;
  }, [capability.delivery]);

  const resolveServiceTestComponent = (t: ServiceTestSpec): string | undefined => {
    if (t.component) return t.component;
    if (t.change) return changeTargetMap.get(t.change);
    return undefined;
  };

  // Coverage summary stats
  const compCovered = coverage.components.filter((c) => c.covered).length;
  const compTotal = coverage.components.length;
  const connCovered = coverage.connections.filter((c) => c.covered).length;
  const connTotal = coverage.connections.length;
  const journeyCovered = coverage.journeys.filter((j) => j.covered).length;
  const journeyTotal = coverage.journeys.length;

  // Build Visual Coverage Map Nodes & Connections
  const diagramModel = useMemo(() => {
    const nodeMap = new Map<
      string,
      {
        id: string;
        name: string;
        subtitle: string;
        kind: "actor" | "app" | "service" | "module" | "external" | "store" | "cache" | "topic";
        covered: boolean;
        testCount: number;
      }
    >();

    const ensureNode = (entityId: string, coveredHint?: boolean, testCountHint?: number) => {
      const existing = nodeMap.get(entityId);
      if (existing) {
        if (coveredHint !== undefined) existing.covered = existing.covered || coveredHint;
        if (testCountHint !== undefined) existing.testCount = Math.max(existing.testCount, testCountHint);
        return;
      }
      const meta = resolveEntityMeta(space, capability, entityId);
      const isActor = entityId.startsWith("actor:") || meta.kind === "actor";
      const normalizedKind = isActor
        ? "actor"
        : meta.kind === "store" || meta.kind === "cache" || meta.kind === "topic" || meta.kind === "external" || meta.kind === "app" || meta.kind === "module"
          ? meta.kind
          : "service";
      nodeMap.set(entityId, {
        id: entityId,
        name: meta.name,
        subtitle: normalizedKind === "actor" ? "Caller" : meta.subtitle,
        kind: normalizedKind,
        covered: coveredHint ?? false,
        testCount: testCountHint ?? 0,
      });
    };

    // 1. Seed from coverage.components
    for (const item of coverage.components) {
      ensureNode(item.entity_id, item.covered, item.test_ids.length);
    }
    // 2. Seed from touched stores/caches in data.yaml if not already present
    for (const st of capability.data?.at_rest ?? []) {
      const matchingTests = serviceTests.filter((t) => resolveServiceTestComponent(t) === st.store);
      ensureNode(st.store, matchingTests.length > 0, matchingTests.length);
    }
    for (const cache of capability.data?.caches_and_ephemeral ?? []) {
      const matchingTests = serviceTests.filter((t) => resolveServiceTestComponent(t) === cache.id);
      ensureNode(cache.id, matchingTests.length > 0, matchingTests.length);
    }
    // 3. Seed from service_tests
    for (const st of serviceTests) {
      const compId = resolveServiceTestComponent(st);
      if (compId) {
        const existing = nodeMap.get(compId);
        if (existing) {
          existing.covered = true;
          existing.testCount = Math.max(existing.testCount, 1);
        } else {
          ensureNode(compId, true, 1);
        }
      }
    }

    // 4. Build connections from coverage.connections + contract_tests
    const edgeMap = new Map<
      string,
      {
        key: string;
        from: string;
        to: string;
        covered: boolean;
        testCount: number;
        structural?: boolean;
      }
    >();

    for (const conn of coverage.connections) {
      ensureNode(conn.from);
      ensureNode(conn.to);
      const key = `${conn.from}::${conn.to}`;
      edgeMap.set(key, {
        key,
        from: conn.from,
        to: conn.to,
        covered: conn.covered,
        testCount: conn.test_ids.length,
      });
    }

    for (const ct of contractTests) {
      ensureNode(ct.from);
      ensureNode(ct.to);
      const key = `${ct.from}::${ct.to}`;
      const existing = edgeMap.get(key);
      if (existing) {
        existing.covered = true;
        existing.testCount = Math.max(existing.testCount, 1);
      } else {
        edgeMap.set(key, {
          key,
          from: ct.from,
          to: ct.to,
          covered: true,
          testCount: 1,
        });
      }
    }

    // 5. Connect stores/caches/topics to their owning or reading/writing services so bottom-row infra isn't floating disconnected
    const addStructuralEdge = (from: string | undefined, to: string | undefined) => {
      if (!from || !to || from === to) return;
      if (!nodeMap.has(from) || !nodeMap.has(to)) return;
      const fwdKey = `${from}::${to}`;
      const revKey = `${to}::${from}`;
      if (edgeMap.has(fwdKey) || edgeMap.has(revKey)) return;
      edgeMap.set(fwdKey, {
        key: fwdKey,
        from,
        to,
        covered: false,
        testCount: 0,
        structural: true,
      });
    };

    for (const st of capability.data?.at_rest ?? []) {
      if (st.owner && st.owner !== "unknown") {
        addStructuralEdge(st.owner, st.store);
      }
    }
    for (const sys of capability.after_systems ?? []) {
      for (const st of sys.stores) {
        if (st.owner && st.owner !== "unknown") {
          addStructuralEdge(st.owner, st.id);
        }
      }
    }
    for (const cache of capability.data?.caches_and_ephemeral ?? []) {
      const whereMeta = resolveEntityMeta(space, capability, cache.where);
      addStructuralEdge(whereMeta.id, cache.id);
      if (cache.source_of_truth && cache.source_of_truth !== cache.where) {
        const sotMeta = resolveEntityMeta(space, capability, cache.source_of_truth);
        if (nodeMap.has(sotMeta.id) && nodeMap.get(sotMeta.id)?.kind !== "store" && nodeMap.get(sotMeta.id)?.kind !== "cache") {
          addStructuralEdge(sotMeta.id, cache.id);
        }
      }
    }
    for (const tc of capability.topology?.components ?? []) {
      for (const sl of tc.work_items ?? []) {
        for (const dc of sl.data_changes ?? []) {
          addStructuralEdge(tc.target, dc.store);
        }
      }
    }
    for (const ae of capability.after_edges ?? []) {
      if (nodeMap.has(ae.from) && nodeMap.has(ae.to)) {
        const fromKind = nodeMap.get(ae.from)?.kind;
        const toKind = nodeMap.get(ae.to)?.kind;
        if (
          toKind === "store" ||
          toKind === "cache" ||
          toKind === "topic" ||
          fromKind === "store" ||
          fromKind === "cache" ||
          fromKind === "topic"
        ) {
          addStructuralEdge(ae.from, ae.to);
        }
      }
    }

    // Separate top spine (actors, apps, services, modules, externals) and bottom row (stores, caches, topics)
    const allNodes = [...nodeMap.values()];
    const spineNodes = allNodes
      .filter((n) => n.kind !== "store" && n.kind !== "cache" && n.kind !== "topic")
      .sort((a, b) => {
        const order = { actor: 0, app: 1, service: 2, module: 3, external: 4 };
        return (order[a.kind as keyof typeof order] ?? 2) - (order[b.kind as keyof typeof order] ?? 2);
      });
    const bottomNodes = allNodes.filter(
      (n) => n.kind === "store" || n.kind === "cache" || n.kind === "topic",
    );

    // Crisp, generous coordinates for <foreignObject> HTML cards with full 2-line wrapped titles
    const boxW = 224;
    const boxH = 118;
    const gapX = 136;
    const startX = 48;
    const spineY = 58;
    const bottomY = spineY + boxH + 116;

    const pos = new Map<string, { x: number; y: number; w: number; h: number; cx: number; cy: number }>();
    spineNodes.forEach((n, idx) => {
      const x = startX + idx * (boxW + gapX);
      pos.set(n.id, { x, y: spineY, w: boxW, h: boxH, cx: x + boxW / 2, cy: spineY + boxH / 2 });
    });

    const spineCenter =
      spineNodes.length > 0
        ? startX + ((spineNodes.length - 1) * (boxW + gapX) + boxW) / 2
        : startX + boxW / 2;
    const bottomSpacing = 252;
    const bottomStartX = Math.max(
      48,
      spineCenter - ((bottomNodes.length - 1) * bottomSpacing) / 2 - 108,
    );
    bottomNodes.forEach((n, idx) => {
      const w = 216;
      const h = 104;
      const x = bottomStartX + idx * bottomSpacing;
      pos.set(n.id, { x, y: bottomY, w, h, cx: x + w / 2, cy: bottomY + h / 2 });
    });

    const spineSpanW =
      startX * 2 + spineNodes.length * boxW + Math.max(0, spineNodes.length - 1) * gapX;
    const bottomSpanW =
      bottomNodes.length > 0 ? bottomStartX + bottomNodes.length * bottomSpacing + 48 : 0;
    const svgW = Math.max(720, spineSpanW, bottomSpanW);
    const svgH = (bottomNodes.length > 0 ? bottomY + 124 : spineY + boxH + 48) + 56;

    const uncoveredNodeIds = new Set(
      coverage.uncovered_gaps
        .filter((g) => g.kind === "component" && Boolean(g.entity_id))
        .map((g) => g.entity_id!),
    );
    const uncoveredEdgeKeys = new Set(
      coverage.uncovered_gaps
        .filter((g) => g.kind === "connection" && Boolean(g.from) && Boolean(g.to))
        .map((g) => `${g.from}::${g.to}`),
    );
    const coveredByContractIds = new Set<string>();
    for (const e of edgeMap.values()) {
      if (e.covered) {
        coveredByContractIds.add(e.from);
        coveredByContractIds.add(e.to);
      }
    }

    return {
      spineNodes,
      bottomNodes,
      edges: [...edgeMap.values()],
      pos,
      bounds: { minX: 0, minY: 0, width: svgW, height: svgH },
      uncoveredNodeIds,
      uncoveredEdgeKeys,
      coveredByContractIds,
    };
  }, [coverage, capability, space, serviceTests, contractTests]);

  // Available categories present across all tests
  const presentCategories = useMemo(() => {
    const set = new Set<ProofTestCategory>();
    for (const t of serviceTests) if (t.category) set.add(t.category);
    for (const t of contractTests) if (t.category) set.add(t.category);
    for (const t of e2eTests) if (t.category) set.add(t.category);
    return [...set];
  }, [serviceTests, contractTests, e2eTests]);

  // Filter tests by mapSelection + categoryFilter
  const filteredServiceTests = useMemo(() => {
    if (layerFilter !== "all" && layerFilter !== "service") return [];
    return serviceTests.filter((t) => {
      if (categoryFilter !== "all" && t.category !== categoryFilter) return false;
      if (mapSelection.kind === "node") {
        return resolveServiceTestComponent(t) === mapSelection.entityId;
      }
      if (mapSelection.kind === "edge" || mapSelection.kind === "journey") return false;
      return true;
    });
  }, [serviceTests, layerFilter, categoryFilter, mapSelection, changeTargetMap]);

  const filteredContractTests = useMemo(() => {
    if (layerFilter !== "all" && layerFilter !== "contract") return [];
    return contractTests.filter((t) => {
      if (categoryFilter !== "all" && t.category !== categoryFilter) return false;
      if (mapSelection.kind === "node") {
        return t.from === mapSelection.entityId || t.to === mapSelection.entityId;
      }
      if (mapSelection.kind === "edge") {
        return t.from === mapSelection.from && t.to === mapSelection.to;
      }
      if (mapSelection.kind === "journey") return false;
      return true;
    });
  }, [contractTests, layerFilter, categoryFilter, mapSelection]);

  const filteredE2eTests = useMemo(() => {
    if (layerFilter !== "all" && layerFilter !== "e2e") return [];
    return e2eTests.filter((t) => {
      if (categoryFilter !== "all" && t.category !== categoryFilter) return false;
      if (mapSelection.kind === "journey") {
        const wts = [
          ...(t.walkthrough ? [t.walkthrough] : []),
          ...(t.walkthroughs ?? []),
        ];
        return wts.includes(mapSelection.walkthroughId);
      }
      if (mapSelection.kind === "edge") return false;
      if (mapSelection.kind === "node") return false;
      return true;
    });
  }, [e2eTests, layerFilter, categoryFilter, mapSelection]);

  const activeSelectionLabel = useMemo(() => {
    if (mapSelection.kind === "node") {
      return resolveEntityMeta(space, capability, mapSelection.entityId).name;
    }
    if (mapSelection.kind === "edge") {
      return `${resolveEntityMeta(space, capability, mapSelection.from).name} → ${resolveEntityMeta(space, capability, mapSelection.to).name}`;
    }
    if (mapSelection.kind === "journey") {
      const j = coverage.journeys.find((item) => item.walkthrough_id === mapSelection.walkthroughId);
      return formatArrows(j?.title ?? humanizeId(mapSelection.walkthroughId));
    }
    return null;
  }, [mapSelection, space, capability, coverage.journeys]);

  const handleGapClick = (gap: CoverageGapItem) => {
    if (gap.kind === "component" && gap.entity_id) {
      setMapSelection({ kind: "node", entityId: gap.entity_id });
      setLayerFilter("all");
    } else if (gap.kind === "connection" && gap.from && gap.to) {
      setMapSelection({ kind: "edge", from: gap.from, to: gap.to });
      setLayerFilter("all");
    } else if (gap.kind === "journey") {
      const match = coverage.journeys.find((j) => j.title === gap.label || j.walkthrough_id === gap.entity_id);
      if (match) {
        setMapSelection({ kind: "journey", walkthroughId: match.walkthrough_id });
        setLayerFilter("all");
      }
    }
  };

  const totalTests = serviceTests.length + contractTests.length + e2eTests.length;
  const totalFiltered =
    filteredServiceTests.length + filteredContractTests.length + filteredE2eTests.length;
  const trackedTotal = compTotal + connTotal + journeyTotal;
  const trackedCovered = compCovered + connCovered + journeyCovered;
  const readinessPct = trackedTotal > 0 ? Math.round((trackedCovered / trackedTotal) * 100) : totalTests > 0 ? 100 : 0;

  return (
    <div className="dp-shell">
      <RevTabSummaryStrip tab="proof" diff={revDiff} againstLabel={revAgainstLabel} />
      {/* 1. Sleek Top Confidence & Coverage Summary Strip */}
      <section className="dp-cov-strip-card" aria-label="Verification confidence summary">
        <div className="dp-cov-strip-grid">
          <div className="dp-cov-metric">
            <div className="dp-cov-metric-top">
              <span className="dp-cov-metric-label">
                <Server size={13} color="var(--emerald)" /> Service Tests
              </span>
              <span className="dp-cov-metric-val">
                {compTotal > 0 ? `${compCovered} / ${compTotal}` : serviceTests.length}
              </span>
            </div>
            <div className="dp-cov-track">
              <div
                className={`dp-cov-fill ${compTotal === 0 || compCovered === compTotal ? "emerald" : "amber"}`}
                style={{ width: `${compTotal > 0 ? Math.round((compCovered / compTotal) * 100) : 100}%` }}
              />
            </div>
            <div className="dp-cov-sub">
              {compTotal > 0
                ? `${compCovered} of ${compTotal} ${compTotal === 1 ? "service" : "services"} verified · ${serviceTests.length} ${serviceTests.length === 1 ? "test" : "tests"}`
                : `${serviceTests.length} isolated ${serviceTests.length === 1 ? "test" : "tests"}`}
            </div>
          </div>

          <div className="dp-cov-metric">
            <div className="dp-cov-metric-top">
              <span className="dp-cov-metric-label">
                <GitCompareArrows size={13} color="var(--accent)" /> Contract Seams
              </span>
              <span className="dp-cov-metric-val">
                {connTotal > 0 ? `${connCovered} / ${connTotal}` : contractTests.length}
              </span>
            </div>
            <div className="dp-cov-track">
              <div
                className={`dp-cov-fill ${connTotal === 0 || connCovered === connTotal ? "indigo" : "amber"}`}
                style={{ width: `${connTotal > 0 ? Math.round((connCovered / connTotal) * 100) : 100}%` }}
              />
            </div>
            <div className="dp-cov-sub">
              {connTotal > 0
                ? `${connCovered} of ${connTotal} ${connTotal === 1 ? "connection" : "connections"} verified · ${contractTests.length} contract ${contractTests.length === 1 ? "test" : "tests"}`
                : `${contractTests.length} contract ${contractTests.length === 1 ? "test" : "tests"}`}
            </div>
          </div>

          <div className="dp-cov-metric">
            <div className="dp-cov-metric-top">
              <span className="dp-cov-metric-label">
                <Compass size={13} color="var(--violet)" /> End-to-End Journeys
              </span>
              <span className="dp-cov-metric-val">
                {journeyTotal > 0 ? `${journeyCovered} / ${journeyTotal}` : e2eTests.length}
              </span>
            </div>
            <div className="dp-cov-track">
              <div
                className={`dp-cov-fill ${journeyTotal === 0 || journeyCovered === journeyTotal ? "violet" : "amber"}`}
                style={{ width: `${journeyTotal > 0 ? Math.round((journeyCovered / journeyTotal) * 100) : 100}%` }}
              />
            </div>
            <div className="dp-cov-sub">
              {journeyTotal > 0
                ? `${journeyCovered} of ${journeyTotal} ${journeyTotal === 1 ? "journey" : "journeys"} verified · ${e2eTests.length} end-to-end ${e2eTests.length === 1 ? "test" : "tests"}`
                : `${e2eTests.length} end-to-end ${e2eTests.length === 1 ? "test" : "tests"}`}
            </div>
          </div>

          <div className="dp-cov-metric">
            <div className="dp-cov-metric-top">
              <span className="dp-cov-metric-label">
                <ShieldCheck size={13} color={coverage.uncovered_gaps.length === 0 ? "var(--emerald)" : "var(--amber)"} /> Coverage Readiness
              </span>
              <span className="dp-cov-metric-val">{readinessPct}%</span>
            </div>
            <div className="dp-cov-track">
              <div
                className={`dp-cov-fill ${coverage.uncovered_gaps.length === 0 ? "emerald" : "amber"}`}
                style={{ width: `${readinessPct}%` }}
              />
            </div>
            <div className="dp-cov-sub">
              {coverage.uncovered_gaps.length === 0
                ? "All touched surfaces verified"
                : `${coverage.uncovered_gaps.length} uncovered ${coverage.uncovered_gaps.length === 1 ? "gap" : "gaps"}`}
            </div>
          </div>
        </div>

        {/* SLO Budgets Strip */}
        {(slos.length > 0 || removedSlos.length > 0) && (
          <div className="dp-slo-strip">
            <span className="dp-slo-label">
              <Gauge size={13} /> Performance & SLO Budgets
            </span>
            {slos.map((slo, idx) => {
              const sd = sloDeltaByMetric.get(slo.metric);
              return (
                <span key={idx} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <span className="dp-pill accent">
                    {formatSloMetric(slo.metric)}: <strong>{slo.budget}</strong>
                  </span>
                  {sd && sd.budget_from && sd.budget_to ? (
                    <RevWasNow from={sd.budget_from} to={sd.budget_to} />
                  ) : sd ? (
                    <RevDeltaPill kind={sd.kind} />
                  ) : null}
                </span>
              );
            })}
            {removedSlos.map((rs, idx) => (
              <span key={`rm-slo-${idx}`} className="rev-delta-pill removed">
                {formatSloMetric(rs.metric)}{rs.budget_from ? `: ${rs.budget_from}` : ""}
              </span>
            ))}
          </div>
        )}

        {/* Gap / All-Clear Notice */}
        {coverage.uncovered_gaps.length > 0 && (
          <div className="dp-gap-strip">
            <div className="dp-gap-strip-head">
              <AlertTriangle size={14} />
              <span>
                {coverage.uncovered_gaps.length} uncovered verification{" "}
                {coverage.uncovered_gaps.length === 1 ? "gap" : "gaps"} — click to inspect:
              </span>
            </div>
            <div className="dp-gap-chips">
              {coverage.uncovered_gaps.map((gap, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="dp-gap-chip"
                  onClick={() => handleGapClick(gap)}
                >
                  <AlertTriangle size={11} color="var(--amber)" />
                  <span>{sanitizeGapLabel(gap, space, capability)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 2. Interactive Visual Coverage Map */}
      {(diagramModel.spineNodes.length > 0 || diagramModel.bottomNodes.length > 0 || coverage.journeys.length > 0) && (
        <section className="dp-map-section" aria-label="Interactive visual coverage map">
          <div className="dp-map-header">
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>
                Visual Coverage Map on System Topology
              </div>
              <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
                Click any service, store, connection pill, or journey ribbon to filter the Given / When / Then cases below.
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {mapSelection.kind !== "all" && (
                <button
                  type="button"
                  className="dp-action-btn accent"
                  onClick={() => setMapSelection({ kind: "all" })}
                >
                  <X size={13} /> Show All Coverage
                </button>
              )}
            </div>
          </div>

          {/* End-to-End Journeys Ribbon */}
          {coverage.journeys.length > 0 && (
            <div className="dp-journey-ribbon">
              <span style={{ fontSize: 11.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em", color: "var(--text-faint)" }}>
                End-to-End Journeys:
              </span>
              {coverage.journeys.map((j) => {
                const isSelected =
                  mapSelection.kind === "journey" && mapSelection.walkthroughId === j.walkthrough_id;
                return (
                  <button
                    key={j.walkthrough_id}
                    type="button"
                    className={`dp-journey-pill ${j.covered ? "covered" : "uncovered"} ${isSelected ? "active" : ""}`}
                    onClick={() =>
                      setMapSelection((prev) =>
                        prev.kind === "journey" && prev.walkthroughId === j.walkthrough_id
                          ? { kind: "all" }
                          : { kind: "journey", walkthroughId: j.walkthrough_id },
                      )
                    }
                  >
                    {j.covered ? (
                      <CheckCircle2 size={13} color="var(--emerald)" />
                    ) : (
                      <AlertTriangle size={13} color="var(--amber)" />
                    )}
                    <span>{formatArrows(j.title)}</span>
                    <span className="dp-seg-count">
                      {j.test_ids.length} {j.test_ids.length === 1 ? "E2E" : "E2E"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Interactive SVG Canvas */}
          {(diagramModel.spineNodes.length > 0 || diagramModel.bottomNodes.length > 0) && (
            <div className="dp-map-viewport">
              <InteractiveViewport
                bounds={diagramModel.bounds}
                fitKey={`${capability.slug}-${diagramModel.spineNodes.length}-${diagramModel.bottomNodes.length}`}
                maxFitZoom={1.08}
                style={{ flex: 1, minHeight: 420, width: "100%", height: 440 }}
                onBackgroundClick={() => setMapSelection({ kind: "all" })}
                legend={
                  <>
                    <span className="legend-item">
                      <span style={{ width: 10, height: 10, borderRadius: 99, background: "var(--emerald)", display: "inline-block" }} />
                      Covered Component
                    </span>
                    <span className="legend-item">
                      <span style={{ width: 10, height: 10, borderRadius: 99, background: "var(--accent)", display: "inline-block" }} />
                      Covered Seam
                    </span>
                    <span className="legend-item">
                      <span style={{ width: 10, height: 10, borderRadius: 99, border: "1.5px dashed var(--amber)", display: "inline-block" }} />
                      Uncovered Gap
                    </span>
                  </>
                }
                svgDefs={
                  <defs>
                    <marker
                      id="dp-arrow-covered"
                      viewBox="0 0 10 10"
                      refX="8.5"
                      refY="5"
                      markerWidth="7"
                      markerHeight="7"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--accent)" />
                    </marker>
                    <marker
                      id="dp-arrow-gap"
                      viewBox="0 0 10 10"
                      refX="8.5"
                      refY="5"
                      markerWidth="7"
                      markerHeight="7"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--amber)" />
                    </marker>
                    <marker
                      id="dp-arrow-muted"
                      viewBox="0 0 10 10"
                      refX="8.5"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 9 5 L 0 9 z" fill="var(--border-strong)" />
                    </marker>
                  </defs>
                }
              >
                {/* Connection Arrows & Seam Pills (staggered along curves with 2D overlap avoidance) */}
                {(() => {
                  const tSlots = [0.32, 0.5, 0.68];
                  const targetCounters = new Map<string, number>();
                  const computed = diagramModel.edges.flatMap((edge, idx) => {
                    const src = diagramModel.pos.get(edge.from);
                    const dst = diagramModel.pos.get(edge.to);
                    if (!src || !dst) return [];

                    const isSelected =
                      mapSelection.kind === "edge" &&
                      mapSelection.from === edge.from &&
                      mapSelection.to === edge.to;
                    const isStructural = Boolean(edge.structural);
                    const isGap = !isStructural && !edge.covered && diagramModel.uncoveredEdgeKeys.has(edge.key);
                    const isSameRow = Math.abs(src.cy - dst.cy) < 20;
                    const strokeColor = isSelected
                      ? "var(--accent)"
                      : edge.covered
                        ? "var(--accent)"
                        : isGap
                          ? "var(--amber)"
                          : "var(--border-strong)";

                    const slotCount = targetCounters.get(edge.to) ?? 0;
                    targetCounters.set(edge.to, slotCount + 1);
                    const t = tSlots[slotCount % tSlots.length]!;

                    let pathD = "";
                    let labelX = 0;
                    let labelY = 0;

                    if (isSameRow) {
                      const goingRight = dst.cx >= src.cx;
                      const startX = goingRight ? src.x + src.w : src.x;
                      const endX = goingRight ? dst.x : dst.x + dst.w;
                      const span = Math.abs(endX - startX);
                      const isAdjacent = span < 188;
                      if (isAdjacent) {
                        const y = src.cy;
                        pathD = `M ${startX} ${y} L ${endX} ${y}`;
                        labelX = (startX + endX) / 2;
                        labelY = y - 18;
                      } else {
                        const arcLift = 46 + (slotCount % 3) * 24;
                        const sy = src.y;
                        const ey = dst.y;
                        const midX = (src.cx + dst.cx) / 2;
                        const cy = sy - arcLift;
                        pathD = `M ${src.cx} ${sy} Q ${midX} ${cy} ${dst.cx} ${ey}`;
                        // Evaluate quadratic Bezier at parameter t
                        const mt = 1 - t;
                        labelX = mt * mt * src.cx + 2 * mt * t * midX + t * t * dst.cx;
                        labelY = mt * mt * sy + 2 * mt * t * cy + t * t * ey;
                      }
                    } else {
                      const fromTop = src.cy < dst.cy;
                      const sy = fromTop ? src.y + src.h : src.y;
                      const ey = fromTop ? dst.y : dst.y + dst.h;
                      const midY = sy + (ey - sy) * (0.36 + (slotCount % 3) * 0.14);
                      pathD = `M ${src.cx} ${sy} C ${src.cx} ${midY}, ${dst.cx} ${midY}, ${dst.cx} ${ey}`;
                      // Evaluate cubic Bezier at staggered t (0.32, 0.5, 0.68)
                      const mt = 1 - t;
                      labelX =
                        mt * mt * mt * src.cx +
                        3 * mt * mt * t * src.cx +
                        3 * mt * t * t * dst.cx +
                        t * t * t * dst.cx;
                      labelY =
                        mt * mt * mt * sy +
                        3 * mt * mt * t * midY +
                        3 * mt * t * t * midY +
                        t * t * t * ey;
                    }

                    const pillText = isStructural
                      ? ""
                      : edge.covered
                        ? `✓ ${edge.testCount} ${edge.testCount === 1 ? "Contract" : "Contracts"}`
                        : isGap
                          ? "Uncovered Seam"
                          : "Connected";
                    const pillW = pillText ? Math.max(106, pillText.length * 7.2 + 20) : 0;

                    return [
                      {
                        edge,
                        idx,
                        isSelected,
                        isStructural,
                        isGap,
                        strokeColor,
                        pathD,
                        labelX,
                        labelY,
                        pillText,
                        pillW,
                      },
                    ];
                  });

                  // Lightweight 2D collision-avoidance pass so no two seam pills overlap
                  const placed: Array<{ x1: number; x2: number; y: number }> = [];
                  for (const item of computed) {
                    if (!item.pillText) continue;
                    const halfW = item.pillW / 2 + 4;
                    let y = item.labelY;
                    for (let attempt = 0; attempt < 6; attempt++) {
                      const collides = placed.some(
                        (p) =>
                          item.labelX + halfW > p.x1 &&
                          item.labelX - halfW < p.x2 &&
                          Math.abs(y - p.y) < 28,
                      );
                      if (!collides) break;
                      y += attempt % 2 === 0 ? 30 : -30;
                    }
                    item.labelY = y;
                    placed.push({ x1: item.labelX - halfW, x2: item.labelX + halfW, y });
                  }

                  return computed.map((item) => {
                    const { edge, isSelected, isStructural, isGap, strokeColor, pathD, labelX, labelY, pillText, pillW } = item;
                    return (
                      <g
                        key={edge.key}
                        data-no-pan
                        style={{ cursor: isStructural ? "default" : "pointer" }}
                        onClick={(e) => {
                          if (isStructural) return;
                          e.stopPropagation();
                          setMapSelection((prev) =>
                            prev.kind === "edge" && prev.from === edge.from && prev.to === edge.to
                              ? { kind: "all" }
                              : { kind: "edge", from: edge.from, to: edge.to },
                          );
                        }}
                      >
                        {!isStructural && (
                          <path d={pathD} fill="none" stroke="transparent" strokeWidth={16} />
                        )}
                        <path
                          d={pathD}
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth={isSelected ? 3 : isStructural ? 1.5 : 2}
                          strokeDasharray={isGap ? "6 4" : isStructural ? "4 4" : undefined}
                          opacity={isStructural ? 0.65 : 1}
                          markerEnd={
                            isStructural
                              ? "url(#dp-arrow-muted)"
                              : isGap
                                ? "url(#dp-arrow-gap)"
                                : "url(#dp-arrow-covered)"
                          }
                        />
                        {pillText && (
                          <g transform={`translate(${labelX - pillW / 2}, ${labelY - 13})`}>
                            <rect
                              width={pillW}
                              height={26}
                              rx={13}
                              fill={
                                isSelected
                                  ? "var(--accent-soft)"
                                  : edge.covered
                                    ? "var(--surface)"
                                    : isGap
                                      ? "var(--amber-soft)"
                                      : "var(--surface)"
                              }
                              stroke={strokeColor}
                              strokeWidth={isSelected ? 2 : 1.25}
                              strokeDasharray={isGap ? "4 3" : undefined}
                            />
                            <text
                              x={pillW / 2}
                              y={16.5}
                              textAnchor="middle"
                              fontSize={11}
                              fontWeight={700}
                              fill={edge.covered ? "var(--accent-ink)" : isGap ? "var(--amber-ink)" : "var(--text-muted)"}
                            >
                              {pillText}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  });
                })()}

                {/* Top Spine Nodes (Actors / Apps / Services / Externals) — Crisp <foreignObject> HTML Cards */}
                {diagramModel.spineNodes.map((node) => {
                  const box = diagramModel.pos.get(node.id);
                  if (!box) return null;
                  const isSelected = mapSelection.kind === "node" && mapSelection.entityId === node.id;
                  const isGap = !node.covered && diagramModel.uncoveredNodeIds.has(node.id);
                  const isSeamCovered = !node.covered && diagramModel.coveredByContractIds.has(node.id);
                  const isCallerNode = node.kind === "actor" || node.kind === "external";
                  const stateCls = isSelected
                    ? "selected"
                    : node.covered
                      ? "covered"
                      : isGap
                        ? "gap"
                        : isSeamCovered
                          ? "seam"
                          : "neutral";
                  const badgeText = node.covered
                    ? `✓ Isolated (${node.testCount})`
                    : isGap
                      ? "Gap"
                      : isSeamCovered
                        ? "✓ Seam Tested"
                        : node.kind === "actor"
                          ? "Caller"
                          : node.kind === "external"
                            ? "External"
                            : "Supporting";

                  return (
                    <foreignObject
                      key={node.id}
                      x={box.x}
                      y={box.y}
                      width={box.w}
                      height={box.h}
                      data-no-pan
                      style={{ overflow: "visible" }}
                    >
                      <div
                        className={`dp-cov-node-card ${stateCls}`}
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          setMapSelection((prev) =>
                            prev.kind === "node" && prev.entityId === node.id
                              ? { kind: "all" }
                              : { kind: "node", entityId: node.id },
                          );
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setMapSelection((prev) =>
                              prev.kind === "node" && prev.entityId === node.id
                                ? { kind: "all" }
                                : { kind: "node", entityId: node.id },
                            );
                          }
                        }}
                      >
                        <div className="dp-cov-node-top">
                          <span className={`dp-cov-node-icon ${node.kind}`}>
                            <NodeKindIcon kind={node.kind} />
                          </span>
                          <div className="dp-cov-node-titles">
                            <div className="dp-cov-node-name" title={node.name}>
                              {node.name}
                            </div>
                            <div className="dp-cov-node-sub">{node.subtitle}</div>
                          </div>
                        </div>
                        <div className="dp-cov-node-foot">
                          <span className={`dp-cov-node-badge ${stateCls}`}>{badgeText}</span>
                          {!isCallerNode && (
                            <button
                              type="button"
                              className="dp-cov-node-open"
                              title="View full service in plan context"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenEntity(node.id, { tab: "entrypoints" });
                              }}
                            >
                              <span>View Service</span>
                              <ArrowUpRight size={11} />
                            </button>
                          )}
                        </div>
                      </div>
                    </foreignObject>
                  );
                })}

                {/* Bottom Row Nodes (Databases, Caches, Event Streams) — Crisp <foreignObject> HTML Cards */}
                {diagramModel.bottomNodes.map((node) => {
                  const box = diagramModel.pos.get(node.id);
                  if (!box) return null;
                  const isSelected = mapSelection.kind === "node" && mapSelection.entityId === node.id;
                  const isTopic = node.kind === "topic";
                  const isStore = node.kind === "store";
                  const isGap = !node.covered && diagramModel.uncoveredNodeIds.has(node.id);
                  const isSeamCovered = !node.covered && diagramModel.coveredByContractIds.has(node.id);
                  const stateCls = isSelected
                    ? "selected"
                    : node.covered
                      ? "covered"
                      : isGap
                        ? "gap"
                        : isSeamCovered
                          ? "seam"
                          : "neutral";
                  const kindLabel = isTopic ? "Event Stream" : node.kind === "cache" ? "Cache" : "Database";
                  const badgeText = node.covered
                    ? `✓ Isolated (${node.testCount})`
                    : isGap
                      ? "Gap"
                      : isSeamCovered
                        ? "✓ Seam Tested"
                        : kindLabel;

                  return (
                    <foreignObject
                      key={node.id}
                      x={box.x}
                      y={box.y}
                      width={box.w}
                      height={box.h}
                      data-no-pan
                      style={{ overflow: "visible" }}
                    >
                      <div
                        className={`dp-cov-node-card infra ${node.kind} ${stateCls}`}
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          setMapSelection((prev) =>
                            prev.kind === "node" && prev.entityId === node.id
                              ? { kind: "all" }
                              : { kind: "node", entityId: node.id },
                          );
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setMapSelection((prev) =>
                              prev.kind === "node" && prev.entityId === node.id
                                ? { kind: "all" }
                                : { kind: "node", entityId: node.id },
                            );
                          }
                        }}
                      >
                        <div className="dp-cov-node-top">
                          <span className={`dp-cov-node-icon ${node.kind}`}>
                            <NodeKindIcon kind={node.kind} />
                          </span>
                          <div className="dp-cov-node-titles">
                            <div className="dp-cov-node-name" title={node.name}>
                              {node.name}
                            </div>
                            <div className="dp-cov-node-sub">{kindLabel}</div>
                          </div>
                        </div>
                        <div className="dp-cov-node-foot">
                          <span className={`dp-cov-node-badge ${stateCls}`}>{badgeText}</span>
                          {isStore && (
                            <button
                              type="button"
                              className="dp-cov-node-open"
                              title="View full database in plan context"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenEntity(node.id, { dbview: "tables" });
                              }}
                            >
                              <span>View DB</span>
                              <ArrowUpRight size={11} />
                            </button>
                          )}
                        </div>
                      </div>
                    </foreignObject>
                  );
                })}
              </InteractiveViewport>
            </div>
          )}
        </section>
      )}

      {/* 3. Filter Bar for Given / When / Then Suites */}
      <div className="dp-view-bar">
        <div className="dp-segmented" role="tablist" aria-label="Proof layers">
          {(
            [
              { id: "all", label: "All", count: totalTests },
              { id: "service", label: "Service Isolation", count: serviceTests.length },
              { id: "contract", label: "Contract Seams", count: contractTests.length },
              { id: "e2e", label: "End-to-End Journeys", count: e2eTests.length },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={layerFilter === tab.id}
              className={`dp-seg-btn ${layerFilter === tab.id ? "active" : ""}`}
              onClick={() => setLayerFilter(tab.id)}
            >
              <span>{tab.label}</span>
              <span className="dp-seg-count">{tab.count}</span>
            </button>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {activeSelectionLabel && (
            <button
              type="button"
              className="dp-filter-pill active"
              onClick={() => setMapSelection({ kind: "all" })}
              title="Clear topology filter"
            >
              <span>Focus: {activeSelectionLabel}</span>
              <X size={12} />
            </button>
          )}
          {presentCategories.length > 0 && (
            <>
              <Filter size={12} color="var(--text-faint)" />
              <button
                type="button"
                className={`dp-filter-pill ${categoryFilter === "all" ? "active" : ""}`}
                onClick={() => setCategoryFilter("all")}
              >
                All Categories
              </button>
              {presentCategories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`dp-filter-pill ${categoryFilter === cat ? "active" : ""}`}
                  onClick={() => setCategoryFilter(cat)}
                >
                  {CATEGORY_META[cat].label}
                </button>
              ))}
            </>
          )}
        </div>
      </div>

      {/* Uncovered Gap Explanation Banner OR generic empty state if filters yield zero cases */}
      {totalFiltered === 0 && (() => {
        const isUncoveredEdge =
          mapSelection.kind === "edge" &&
          diagramModel.uncoveredEdgeKeys.has(`${mapSelection.from}::${mapSelection.to}`);
        const isUncoveredNode =
          mapSelection.kind === "node" && diagramModel.uncoveredNodeIds.has(mapSelection.entityId);
        const isUncoveredJourney =
          mapSelection.kind === "journey" &&
          coverage.journeys.some((j) => j.walkthrough_id === mapSelection.walkthroughId && !j.covered);

        if (isUncoveredEdge || isUncoveredNode || isUncoveredJourney) {
          const gapSubject = activeSelectionLabel ?? "this surface";
          const gapCopy = isUncoveredEdge
            ? `No contract test currently covers ${gapSubject}. Adding a contract test here will verify the wire schema and error handling across this connection and raise Coverage Readiness toward 100%.`
            : isUncoveredNode
              ? `No isolated service test currently covers ${gapSubject}. Adding a service test here will verify its domain logic and edge cases in isolation and raise Coverage Readiness toward 100%.`
              : `No end-to-end test currently covers ${gapSubject}. Adding an end-to-end test here will verify the full user journey across all services and raise Coverage Readiness toward 100%.`;
          return (
            <div className="dp-gap-explain-card" role="status">
              <div className="dp-gap-explain-icon">
                <AlertTriangle size={18} />
              </div>
              <div className="dp-gap-explain-body">
                <div className="dp-gap-explain-title">
                  Verification Gap: {gapSubject}
                </div>
                <p className="dp-gap-explain-desc">{gapCopy}</p>
              </div>
              <button
                type="button"
                className="dp-action-btn"
                onClick={() => {
                  setMapSelection({ kind: "all" });
                  setLayerFilter("all");
                  setCategoryFilter("all");
                }}
              >
                Show All Verification Cases
              </button>
            </div>
          );
        }

        return (
          <div className="dp-empty-state">
            <div style={{ fontWeight: 700, fontSize: 14, color: "var(--text)", marginBottom: 6 }}>
              {totalTests === 0
                ? "No verification cases authored yet"
                : "No verification cases match the current selection"}
            </div>
            {totalTests > 0 && (
              <button
                type="button"
                className="dp-action-btn accent"
                style={{ marginTop: 8 }}
                onClick={() => {
                  setMapSelection({ kind: "all" });
                  setLayerFilter("all");
                  setCategoryFilter("all");
                }}
              >
                Reset Filters
              </button>
            )}
          </div>
        );
      })()}

      {/* 4. Layer 1 — Isolated Service & Data Behavior */}
      {filteredServiceTests.length > 0 && (
        <section className="dp-layer-section">
          <div className="dp-layer-header">
            <div>
              <h3 className="dp-layer-title">
                <Server size={16} color="var(--emerald)" />
                Layer 1 — Isolated Service & Data Behavior
              </h3>
              <p className="dp-layer-sub">
                Proves each component’s domain logic, validation, and state transitions in isolation.
              </p>
            </div>
            <span className="dp-pill emerald">
              {filteredServiceTests.length} {filteredServiceTests.length === 1 ? "case" : "cases"}
            </span>
          </div>

          <div className="dp-test-grid">
            {filteredServiceTests.map((t) => {
              const compId = resolveServiceTestComponent(t);
              const compMeta = compId ? resolveEntityMeta(space, capability, compId) : null;
              const cat = t.category ? CATEGORY_META[t.category] : null;
              const linkedOutcomes = [...(t.proves_outcomes ?? []), ...(t.enforces ?? [])];
              const testDelta = serviceDeltaById.get(t.id);

              return (
                <article key={t.id} className={`dp-test-card ${testDelta ? "rev-delta-card" : ""}`}>
                  <div className="dp-test-card-header">
                    <div className="dp-test-head">
                      <div className="dp-tag-group">
                        <span className="dp-tier-badge service">Service Test</span>
                        {testDelta && <RevDeltaPill kind={testDelta.kind} />}
                        {cat && <span className={`dp-pill ${cat.tone}`}>{cat.label}</span>}
                        <span className="dp-pill">{verificationModeLabel(t.kind)}</span>
                      </div>
                      {compId && compMeta && (
                        <EntityLink
                          id={compId}
                          label={compMeta.name}
                          onOpen={(id) =>
                            onOpenEntity(id, id.startsWith("store:") ? { dbview: "tables" } : { tab: "entrypoints" })
                          }
                        />
                      )}
                    </div>
                    <h4 className="dp-test-title">{renderInlineText(cleanTestTitle(t.title, t.statement, t.id))}</h4>
                  </div>

                  {renderGwtBlock(t)}

                  {linkedOutcomes.length > 0 && (
                    <div className="dp-outcome-row">
                      <span style={{ fontWeight: 600, color: "var(--text-faint)", paddingTop: 3 }}>Proves:</span>
                      {linkedOutcomes.map((ref, idx) => (
                        <span key={idx} className="dp-proves-pill">
                          {renderInlineText(resolveOutcomeOrRule(ref, capability))}
                        </span>
                      ))}
                    </div>
                  )}

                  {t.command && (
                    <details className="dp-tech-details">
                      <summary>
                        <Terminal size={12} /> Technical Runner
                      </summary>
                      <div className="dp-tech-body">
                        <pre className="dp-code-block">{t.command}</pre>
                      </div>
                    </details>
                  )}
                </article>
              );
            })}
            {removedServiceTests.map((rt) => (
              <article key={`rm-svc-${rt.id}`} className="dp-test-card rev-delta-ghost">
                <div className="dp-test-card-header">
                  <div className="dp-test-head">
                    <div className="dp-tag-group">
                      <span className="dp-tier-badge service">Service Test</span>
                      <RevDeltaPill kind="removed" />
                    </div>
                  </div>
                  <h4 className="dp-test-title" style={{ textDecoration: "line-through" }}>
                    {rt.title ?? humanizeId(rt.id)}
                  </h4>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* 5. Layer 2 — API & Event Connection Contracts */}
      {filteredContractTests.length > 0 && (
        <section className="dp-layer-section">
          <div className="dp-layer-header">
            <div>
              <h3 className="dp-layer-title">
                <GitCompareArrows size={16} color="var(--accent)" />
                Layer 2 — API & Event Connection Contracts
              </h3>
              <p className="dp-layer-sub">
                Proves caller and provider (or producer and consumer) agree on wire schemas, errors, and backwards compatibility.
              </p>
            </div>
            <span className="dp-pill accent">
              {filteredContractTests.length} {filteredContractTests.length === 1 ? "case" : "cases"}
            </span>
          </div>

          <div className="dp-test-grid">
            {filteredContractTests.map((t: ContractTestSpec) => {
              const fromMeta = resolveEntityMeta(space, capability, t.from);
              const toMeta = resolveEntityMeta(space, capability, t.to);
              const cat = t.category ? CATEGORY_META[t.category] : null;
              const linkedOutcomes = [...(t.proves_outcomes ?? []), ...(t.enforces ?? [])];
              const testDelta = contractDeltaById.get(t.id);

              return (
                <article key={t.id} className={`dp-test-card ${testDelta ? "rev-delta-card" : ""}`}>
                  <div className="dp-test-card-header">
                    <div className="dp-test-head">
                      <div className="dp-tag-group">
                        <span className="dp-tier-badge contract">Contract Test</span>
                        {testDelta && <RevDeltaPill kind={testDelta.kind} />}
                        {cat && <span className={`dp-pill ${cat.tone}`}>{cat.label}</span>}
                        <span className="dp-pill">{verificationModeLabel(t.kind)}</span>
                      </div>
                      <div className="dp-seam-badge">
                        <button
                          type="button"
                          className="dp-seam-entity-btn"
                          onClick={() =>
                            onOpenEntity(t.from, t.from.startsWith("store:") ? { dbview: "tables" } : { tab: "entrypoints" })
                          }
                        >
                          {fromMeta.name}
                        </button>
                        <ArrowRight size={12} />
                        <button
                          type="button"
                          className="dp-seam-entity-btn"
                          onClick={() =>
                            onOpenEntity(t.to, t.to.startsWith("store:") ? { dbview: "tables" } : { tab: "entrypoints" })
                          }
                        >
                          {toMeta.name}
                        </button>
                      </div>
                    </div>
                    <h4 className="dp-test-title">{renderInlineText(cleanTestTitle(t.title, t.statement, t.id))}</h4>
                  </div>

                  {renderGwtBlock(t)}

                  {linkedOutcomes.length > 0 && (
                    <div className="dp-outcome-row">
                      <span style={{ fontWeight: 600, color: "var(--text-faint)", paddingTop: 3 }}>Proves:</span>
                      {linkedOutcomes.map((ref, idx) => (
                        <span key={idx} className="dp-proves-pill">
                          {renderInlineText(resolveOutcomeOrRule(ref, capability))}
                        </span>
                      ))}
                    </div>
                  )}

                  {t.command && (
                    <details className="dp-tech-details">
                      <summary>
                        <Terminal size={12} /> Technical Runner
                      </summary>
                      <div className="dp-tech-body">
                        <pre className="dp-code-block">{t.command}</pre>
                      </div>
                    </details>
                  )}
                </article>
              );
            })}
            {removedContractTests.map((rt) => (
              <article key={`rm-con-${rt.id}`} className="dp-test-card rev-delta-ghost">
                <div className="dp-test-card-header">
                  <div className="dp-test-head">
                    <div className="dp-tag-group">
                      <span className="dp-tier-badge contract">Contract Test</span>
                      <RevDeltaPill kind="removed" />
                    </div>
                  </div>
                  <h4 className="dp-test-title" style={{ textDecoration: "line-through" }}>
                    {rt.title ?? humanizeId(rt.id)}
                  </h4>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* 6. Layer 3 — End-to-End Journeys, Edge Cases & SLOs */}
      {filteredE2eTests.length > 0 && (
        <section className="dp-layer-section">
          <div className="dp-layer-header">
            <div>
              <h3 className="dp-layer-title">
                <Compass size={16} color="var(--violet)" />
                Layer 3 — End-to-End Journeys, Edge Cases & SLOs
              </h3>
              <p className="dp-layer-sub">
                Full-system scenarios locking down happy paths, failure compensation, and latency budgets.
              </p>
            </div>
            <span className="dp-pill violet">
              {filteredE2eTests.length} {filteredE2eTests.length === 1 ? "suite" : "suites"}
            </span>
          </div>

          <div className="dp-test-grid">
            {filteredE2eTests.map((t: EndToEndTestSpec) => {
              const cat = t.category ? CATEGORY_META[t.category] : null;
              const linkedWalkthrough = t.walkthrough ?? t.walkthroughs?.[0];
              const walkthroughTitle = linkedWalkthrough
                ? formatArrows(
                    (capability.walkthroughs?.walkthroughs ?? capability.manifest.walkthroughs ?? []).find(
                      (w) => w.id === linkedWalkthrough,
                    )?.title ?? humanizeId(linkedWalkthrough),
                  )
                : null;
              const linkedOutcomes = [...(t.proves_outcomes ?? []), ...(t.enforces ?? [])];
              const testDelta = e2eDeltaById.get(t.id);

              return (
                <article key={t.id} className={`dp-test-card ${testDelta ? "rev-delta-card" : ""}`}>
                  <div className="dp-test-card-header">
                    <div className="dp-test-head">
                      <div className="dp-tag-group">
                        <span className="dp-tier-badge e2e">End-to-End Test</span>
                        {testDelta && <RevDeltaPill kind={testDelta.kind} />}
                        {cat && <span className={`dp-pill ${cat.tone}`}>{cat.label}</span>}
                        <span className="dp-pill">{verificationModeLabel(t.kind)}</span>
                      </div>
                      {linkedWalkthrough && (
                        <button
                          type="button"
                          className="dp-action-btn accent dp-walkthrough-link"
                          onClick={() => onNavigateTab("walkthroughs", { wt: linkedWalkthrough })}
                          title={walkthroughTitle ?? "Replay Walkthrough"}
                        >
                          <Play size={11} style={{ flexShrink: 0 }} />
                          <span className="dp-walkthrough-link-text">
                            {walkthroughTitle ?? "Replay Walkthrough"}
                          </span>
                          <ArrowRight size={11} style={{ flexShrink: 0 }} />
                        </button>
                      )}
                    </div>
                    <h4 className="dp-test-title">{renderInlineText(cleanTestTitle(t.title, t.statement, t.id))}</h4>
                  </div>

                  {renderGwtBlock(t)}

                  {t.budgets && t.budgets.length > 0 && (
                    <div className="dp-tag-group">
                      {t.budgets.map((b, idx) => (
                        <span key={idx} className="dp-pill accent">
                          <Gauge size={11} /> {formatSloMetric(b.metric)}: ≤ {b.target}
                          {b.unit}
                        </span>
                      ))}
                    </div>
                  )}

                  {linkedOutcomes.length > 0 && (
                    <div className="dp-outcome-row">
                      <span style={{ fontWeight: 600, color: "var(--text-faint)", paddingTop: 3 }}>Proves:</span>
                      {linkedOutcomes.map((ref, idx) => (
                        <span key={idx} className="dp-proves-pill">
                          {renderInlineText(resolveOutcomeOrRule(ref, capability))}
                        </span>
                      ))}
                    </div>
                  )}

                  {t.command && (
                    <details className="dp-tech-details">
                      <summary>
                        <Terminal size={12} /> Technical Runner
                      </summary>
                      <div className="dp-tech-body">
                        <pre className="dp-code-block">{t.command}</pre>
                      </div>
                    </details>
                  )}
                </article>
              );
            })}
            {removedE2eTests.map((rt) => (
              <article key={`rm-e2e-${rt.id}`} className="dp-test-card rev-delta-ghost">
                <div className="dp-test-card-header">
                  <div className="dp-test-head">
                    <div className="dp-tag-group">
                      <span className="dp-tier-badge e2e">End-to-End Test</span>
                      <RevDeltaPill kind="removed" />
                    </div>
                  </div>
                  <h4 className="dp-test-title" style={{ textDecoration: "line-through" }}>
                    {rt.title ?? humanizeId(rt.id)}
                  </h4>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
