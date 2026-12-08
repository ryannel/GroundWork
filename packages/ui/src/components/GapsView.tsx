import { spaceQuery } from "../api";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bug,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Layers,
  Search,
  ShieldAlert,
  Sparkles,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  classifyGapClass,
  type GapClass,
  type GapClassCounts,
} from "@groundwork/schema/gap-ledger";
import type { SpacePayload } from "../types";
import { EntityLink } from "./shared/EntityLink";

type QualityView = Pick<SpacePayload, "completeness" | "quality" | "project_id"> & {
  workspace: Pick<SpacePayload["workspace"], "id">;
};

interface Props {
  space: QualityView;
  onOpenEntity: (entityId: string, tab?: string) => void;
}

type ActiveSection = "quality" | "depth";
type LedgerSortKey = "accounted_pct" | "unpromoted_observed_edges" | "component_id" | "depth";

interface FindingItem {
  readonly id: string;
  readonly code?: string;
  readonly severity?: string;
  readonly blocking: boolean;
  readonly subject_id?: string;
  readonly component_id?: string;
  readonly system_id?: string;
  readonly message: string;
  readonly action: string;
  readonly command?: string;
}

interface CodeCount {
  readonly code: string;
  readonly total: number;
  readonly blocking: number;
}

const GAP_CLASS_ORDER: readonly GapClass[] = [
  "expected",
  "unexpected_scanner",
  "unexpected_llm",
  "possible_pattern",
];

const GAP_CLASS_META: Record<
  GapClass,
  {
    readonly eyebrow: string;
    readonly title: string;
    readonly actionLabel: string;
    readonly tone: "teal" | "rose" | "indigo" | "amber";
    readonly desc: string;
    readonly guidance: string;
    readonly icon: typeof Bug;
  }
> = {
  expected: {
    eyebrow: "Expected",
    title: "Depth Backlog",
    actionLabel: "Deepen scan",
    tone: "teal",
    desc: "Normal gaps at current scan depth; deeper scanning or modeling fills these.",
    guidance: "Promote components from Module Boundary to Contract-Only or Full Depth to close expected backlog.",
    icon: Layers,
  },
  unexpected_scanner: {
    eyebrow: "Unexpected · Script",
    title: "Scanner Improvements",
    actionLabel: "Fix scanner",
    tone: "rose",
    desc: "Extraction gaps that deterministic parser fixes resolve cheaply across repos.",
    guidance: "Improve extractor or parser rules in packages/scanner and re-scan — fast and reusable across repositories.",
    icon: Bug,
  },
  unexpected_llm: {
    eyebrow: "Unexpected · AI",
    title: "Needs AI Investigation",
    actionLabel: "Run agent",
    tone: "indigo",
    desc: "Structural, logic, or semantic gaps that need an agent to trace and resolve.",
    guidance: "Requires agent reasoning to trace unresolved calls, broken step effects, invariants, or store semantics.",
    icon: Sparkles,
  },
  possible_pattern: {
    eyebrow: "Possible Anomalies",
    title: "Anomalies to Review",
    actionLabel: "Verify & close",
    tone: "amber",
    desc: "Unlikely structures (orphan tables, one-way topics, isolated services) to verify.",
    guidance: "Have an agent inspect each case — either wire the missing link or attest and close off as intentional.",
    icon: ShieldAlert,
  },
};

const DEPTH_LEVELS = [
  {
    key: "module-boundary",
    step: "Level 1 · Baseline",
    name: "Module Boundary",
    costLabel: "Cheap · Script (seconds)",
    costTone: "cheap" as const,
    color: "var(--teal)",
    have: [
      "Repo inventory, packages & ownership",
      "Static routes, jobs, tables & topics",
    ],
    missing: [
      "Modeled API & event contracts",
      "Traced handler logic & ERDs",
    ],
  },
  {
    key: "contract-only",
    step: "Level 2 · Interface",
    name: "Contract-Only",
    costLabel: "Moderate · Sync + light review",
    costTone: "medium" as const,
    color: "var(--accent)",
    have: [
      "Everything in Module Boundary",
      "Modeled APIs, topics & stores",
    ],
    missing: [
      "Verified handler execution steps",
      "Control flow & domain invariants",
    ],
  },
  {
    key: "full",
    step: "Level 3 · Complete",
    name: "Full Depth",
    costLabel: "Deep · AI + human verify",
    costTone: "high" as const,
    color: "var(--emerald)",
    have: [
      "Contracts, ERDs & cross-service edges",
      "Verified handler logic & orientation",
    ],
    missing: [
      "None expected — remaining are unexpected or anomalies",
    ],
  },
] as const;

function displaySystemName(sysId: string): string {
  return sysId.startsWith("system:") ? sysId.slice("system:".length) : sysId;
}

const NAVIGABLE_ENTITY_RX = /^(?:service|app|job|worker|module|store|topic|system|domain|endpoint|handler|procedure|external|flow|screen):/;

function resolveNavigableEntity(f: FindingItem): string | undefined {
  if (f.component_id && NAVIGABLE_ENTITY_RX.test(f.component_id)) return f.component_id;
  if (f.subject_id && NAVIGABLE_ENTITY_RX.test(f.subject_id)) return f.subject_id;
  if (f.system_id && NAVIGABLE_ENTITY_RX.test(f.system_id)) return f.system_id;
  return undefined;
}

function pctTone(pct: number): "emerald" | "amber" | "rose" {
  if (pct >= 90) return "emerald";
  if (pct >= 50) return "amber";
  return "rose";
}

function pctColor(pct: number): string {
  if (pct >= 90) return "var(--emerald)";
  if (pct >= 50) return "var(--amber)";
  return "var(--rose)";
}

/**
 * Completeness & Gaps Dashboard:
 * 1) Scan Depth across all systems (what data is available, what gaps are expected, and refresh cost)
 * 2) Independent data-structure Gap Classification:
 *    A (Expected), B1 (Unexpected · Fix Scanner), B2 (Unexpected · Needs LLM), C (Possible Gaps · Unlikely Patterns)
 */
export function GapsView({ space, onOpenEntity }: Props) {
  const [section, setSection] = useState<ActiveSection>(
    space.quality ? "quality" : "depth",
  );
  const [gapClass, setGapClass] = useState<GapClass>("unexpected_scanner");
  const [codeFilter, setCodeFilter] = useState<string>("ALL");
  const [systemGapFilter, setSystemGapFilter] = useState<string>("ALL");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [findingQuery, setFindingQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [showAllCodes, setShowAllCodes] = useState(false);
  const [expandedFindingIds, setExpandedFindingIds] = useState<Set<string>>(() => new Set());
  const [page, setPage] = useState(0);
  const pageSize = 25;
  const queueRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(findingQuery);
      setPage(0);
    }, 180);
    return () => clearTimeout(t);
  }, [findingQuery]);

  const [remotePage, setRemotePage] = useState<{
    key: string;
    rows: FindingItem[];
    totalMatching: number;
    byCode: CodeCount[];
    error?: string;
  }>();

  const params = new URLSearchParams({
    workspace: space.workspace.id,
    gap_class: gapClass,
    limit: String(pageSize),
    offset: String(page * pageSize),
  });
  if (space.project_id) params.set("project", space.project_id);
  if (codeFilter !== "ALL") params.set("code", codeFilter);
  if (systemGapFilter !== "ALL") params.set("system", systemGapFilter);
  if (errorsOnly) params.set("severity", "error");
  if (debouncedQuery.trim()) params.set("q", debouncedQuery.trim());
  const pageKey = params.toString();

  useEffect(() => {
    if (section !== "quality" || !space.quality || space.quality.findings) return;
    const controller = new AbortController();
    fetch(`/api/gaps?${pageKey}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Could not load findings (HTTP ${res.status}).`);
        const result = (await res.json()) as {
          total?: number;
          total_matching?: number;
          by_code?: CodeCount[];
          gaps: {
            id: string;
            code?: string;
            severity?: string;
            blocking: number;
            subject_id?: string;
            component_id?: string;
            system_id?: string;
            message: string;
            remediation_json: string;
          }[];
        };
        if (!controller.signal.aborted) {
          setRemotePage({
            key: pageKey,
            totalMatching: result.total_matching ?? result.total ?? result.gaps.length,
            byCode: result.by_code ?? [],
            rows: result.gaps.map((g) => {
              const rem = JSON.parse(g.remediation_json ?? "null") as { summary?: string; command?: string } | null;
              return {
                id: g.id,
                code: g.code,
                severity: g.severity,
                blocking: Boolean(g.blocking),
                subject_id: g.subject_id,
                component_id: g.component_id,
                system_id: g.system_id,
                message: g.message,
                action: rem?.summary ?? "",
                command: rem?.command,
              };
            }),
          });
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setRemotePage({ key: pageKey, rows: [], totalMatching: 0, byCode: [], error: String(err) });
        }
      });
    return () => controller.abort();
  }, [pageKey, section, space.quality]);

  const resultPage = remotePage?.key === pageKey ? remotePage : undefined;

  // Compute class counts from server `by_class`, static `findings`, or fallback from legacy `counts`
  const classCounts: GapClassCounts = useMemo(() => {
    if (space.quality?.by_class) return space.quality.by_class;
    const out: GapClassCounts = {
      expected: { total: 0, blocking: 0 },
      unexpected_scanner: { total: 0, blocking: 0 },
      unexpected_llm: { total: 0, blocking: 0 },
      possible_pattern: { total: 0, blocking: 0 },
    };
    if (space.quality?.findings) {
      for (const f of space.quality.findings) {
        const cls = f.code
          ? classifyGapClass(f.code, f.axis)
          : f.layer === "scanner_error"
            ? "unexpected_scanner"
            : f.layer === "semantic"
              ? "unexpected_llm"
              : f.layer === "warning"
                ? "possible_pattern"
                : "expected";
        out[cls].total += 1;
        if (f.blocking) out[cls].blocking += 1;
      }
      return out;
    }
    if (space.quality?.counts) {
      out.expected = { ...space.quality.counts.maintenance };
      out.unexpected_scanner = { ...space.quality.counts.scanner_error };
      out.unexpected_llm = { ...space.quality.counts.semantic };
      out.possible_pattern = { ...space.quality.counts.warning };
    }
    return out;
  }, [space.quality]);

  const staticFiltered = useMemo(() => {
    if (!space.quality?.findings) return undefined;
    const q = debouncedQuery.trim().toLowerCase();
    return space.quality.findings.filter((f) => {
      const cls = f.code
        ? classifyGapClass(f.code, f.axis)
        : f.layer === "scanner_error"
          ? "unexpected_scanner"
          : f.layer === "semantic"
            ? "unexpected_llm"
            : f.layer === "warning"
              ? "possible_pattern"
              : "expected";
      if (cls !== gapClass) return false;
      if (codeFilter !== "ALL" && f.code !== codeFilter) return false;
      if (errorsOnly && f.severity !== "error" && !f.blocking) return false;
      if (q && !f.message.toLowerCase().includes(q) && !f.action.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [space.quality?.findings, gapClass, codeFilter, errorsOnly, debouncedQuery]);

  const findings: readonly FindingItem[] | undefined = staticFiltered
    ? staticFiltered.slice(page * pageSize, (page + 1) * pageSize)
    : resultPage?.rows;

  const totalMatching = staticFiltered
    ? staticFiltered.length
    : resultPage?.totalMatching ?? classCounts[gapClass].total;

  const byCode: readonly CodeCount[] = resultPage?.byCode ?? [];

  const [ledgerQuery, setLedgerQuery] = useState("");
  const [depthFilter, setDepthFilter] = useState("ALL");
  const [systemLedgerFilter, setSystemLedgerFilter] = useState("ALL");
  const [systemMatrixQuery, setSystemMatrixQuery] = useState("");
  const [systemMatrixExpanded, setSystemMatrixExpanded] = useState(false);
  const [ledgerExpanded, setLedgerExpanded] = useState(false);
  const [sortKey, setSortKey] = useState<LedgerSortKey>("accounted_pct");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const depthStats = useMemo(() => {
    const map = new Map<string, { count: number; pctSum: number; high: number; low: number }>();
    for (const c of space.completeness.components) {
      const cur = map.get(c.depth) ?? { count: 0, pctSum: 0, high: 0, low: 0 };
      cur.count += 1;
      cur.pctSum += c.accounted_pct;
      if (c.accounted_pct >= 90) cur.high += 1;
      else if (c.accounted_pct < 50) cur.low += 1;
      map.set(c.depth, cur);
    }
    return map;
  }, [space.completeness.components]);

  // System-by-System Scan Depth Matrix
  const systemDepthRows = useMemo(() => {
    const map = new Map<
      string,
      {
        system_id: string;
        total: number;
        moduleBoundary: number;
        contractOnly: number;
        full: number;
        pctSum: number;
        unpromoted: number;
      }
    >();
    for (const c of space.completeness.components) {
      const sysId = c.system_id || "unassigned";
      const cur = map.get(sysId) ?? {
        system_id: sysId,
        total: 0,
        moduleBoundary: 0,
        contractOnly: 0,
        full: 0,
        pctSum: 0,
        unpromoted: 0,
      };
      cur.total += 1;
      if (c.depth === "full") cur.full += 1;
      else if (c.depth === "contract-only") cur.contractOnly += 1;
      else cur.moduleBoundary += 1;
      cur.pctSum += c.accounted_pct;
      cur.unpromoted += c.unpromoted_observed_edges;
      map.set(sysId, cur);
    }
    return [...map.values()]
      .map((r) => ({ ...r, avgPct: r.total > 0 ? Math.round(r.pctSum / r.total) : 0 }))
      .sort((a, b) => b.total - a.total || a.system_id.localeCompare(b.system_id));
  }, [space.completeness.components]);

  const filteredSystems = useMemo(() => {
    const q = systemMatrixQuery.trim().toLowerCase();
    if (!q) return systemDepthRows;
    return systemDepthRows.filter((s) => s.system_id.toLowerCase().includes(q));
  }, [systemDepthRows, systemMatrixQuery]);

  const visibleSystems =
    systemMatrixExpanded || systemMatrixQuery.trim().length > 0
      ? filteredSystems
      : filteredSystems.slice(0, 12);

  const coverageBuckets = useMemo(() => {
    let high = 0;
    let mid = 0;
    let low = 0;
    for (const c of space.completeness.components) {
      if (c.accounted_pct >= 90) high++;
      else if (c.accounted_pct >= 50) mid++;
      else low++;
    }
    return { high, mid, low, total: space.completeness.components.length };
  }, [space.completeness.components]);

  const filteredComponents = useMemo(() => {
    const q = ledgerQuery.trim().toLowerCase();
    const list = space.completeness.components.filter((c) => {
      if (depthFilter !== "ALL" && c.depth !== depthFilter) return false;
      if (systemLedgerFilter !== "ALL" && c.system_id !== systemLedgerFilter) return false;
      if (!q) return true;
      return (
        c.component_id.toLowerCase().includes(q) ||
        c.system_id.toLowerCase().includes(q) ||
        c.depth.toLowerCase().includes(q)
      );
    });
    const dir = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortKey === "accounted_pct") {
        if (a.accounted_pct !== b.accounted_pct) return (a.accounted_pct - b.accounted_pct) * dir;
        if (a.unpromoted_observed_edges !== b.unpromoted_observed_edges) {
          return b.unpromoted_observed_edges - a.unpromoted_observed_edges;
        }
        return a.component_id.localeCompare(b.component_id);
      }
      if (sortKey === "unpromoted_observed_edges") {
        if (a.unpromoted_observed_edges !== b.unpromoted_observed_edges) {
          return (a.unpromoted_observed_edges - b.unpromoted_observed_edges) * dir;
        }
        return a.accounted_pct - b.accounted_pct;
      }
      if (sortKey === "depth") {
        const cmp = a.depth.localeCompare(b.depth);
        return cmp !== 0 ? cmp * dir : a.accounted_pct - b.accounted_pct;
      }
      return a.component_id.localeCompare(b.component_id) * dir;
    });
  }, [space.completeness.components, ledgerQuery, depthFilter, systemLedgerFilter, sortKey, sortDir]);

  const DEFAULT_LEDGER_LIMIT = 20;
  const visibleComponents =
    ledgerExpanded || ledgerQuery.trim().length > 0 || depthFilter !== "ALL" || systemLedgerFilter !== "ALL"
      ? filteredComponents
      : filteredComponents.slice(0, DEFAULT_LEDGER_LIMIT);

  const avgAccounted = useMemo(() => {
    const comps = space.completeness.components;
    if (comps.length === 0) return 100;
    const sum = comps.reduce((a, c) => a + c.accounted_pct, 0);
    return Math.round(sum / comps.length);
  }, [space.completeness.components]);

  const totalErrors = useMemo(
    () => GAP_CLASS_ORDER.reduce((sum, key) => sum + classCounts[key].blocking, 0),
    [classCounts],
  );

  const totalQualityFindings = useMemo(
    () => GAP_CLASS_ORDER.reduce((sum, key) => sum + classCounts[key].total, 0),
    [classCounts],
  );

  const toggleSort = (key: LedgerSortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "unpromoted_observed_edges" ? "desc" : "asc");
    }
  };

  const renderSortIcon = (key: LedgerSortKey) => {
    if (sortKey !== key) return null;
    return sortDir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />;
  };

  const selectGapClass = (next: GapClass) => {
    setGapClass(next);
    setCodeFilter("ALL");
    setErrorsOnly(false);
    setShowAllCodes(false);
    setPage(0);
    setExpandedFindingIds(new Set());
  };

  const toggleFinding = (id: string) => {
    setExpandedFindingIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openDepthLedger = (depth: string) => {
    setDepthFilter(depth);
    setSystemLedgerFilter("ALL");
    setSection("depth");
  };

  const filterSystemInGaps = (sysId: string) => {
    setSystemGapFilter(sysId);
    setPage(0);
    setSection("quality");
  };

  const jumpToErrors = (preferredClass?: GapClass) => {
    const targetClass =
      preferredClass && classCounts[preferredClass].blocking > 0
        ? preferredClass
        : GAP_CLASS_ORDER.find((k) => classCounts[k].blocking > 0) ?? gapClass;
    setSection("quality");
    setGapClass(targetClass);
    setCodeFilter("ALL");
    setErrorsOnly(true);
    setShowAllCodes(false);
    setPage(0);
    setExpandedFindingIds(new Set());
    requestAnimationFrame(() => {
      queueRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const totalComps = space.completeness.components.length;
  const activeMeta = GAP_CLASS_META[gapClass];
  const totalPages = Math.max(1, Math.ceil(totalMatching / pageSize));
  const rangeStart = totalMatching === 0 ? 0 : page * pageSize + 1;
  const rangeEnd = Math.min(totalMatching, (page + 1) * pageSize);

  return (
    <div className="studio-content" style={{ flex: 1 }}>
      <div className="gaps-page">
        {/* Clean Header + Segmented View Switcher */}
        <div className="gaps-hero">
          <div>
            <div className="gaps-hero-title-row">
              <h2 className="gaps-hero-title">Completeness &amp; Gaps</h2>
              {space.quality && (
                totalErrors > 0 ? (
                  <button
                    type="button"
                    className={`gaps-blocking-pill-btn ${section === "quality" && errorsOnly ? "active" : ""}`}
                    title="Hard scan or integrity errors that fail `workspace check`. Click to view."
                    onClick={() => jumpToErrors()}
                  >
                    <span>{totalErrors.toLocaleString()} {totalErrors === 1 ? "error" : "errors"}</span>
                    <ArrowRight size={11} />
                  </button>
                ) : (
                  <span className="badge emerald">0 errors</span>
                )
              )}
            </div>
            <p className="gaps-hero-sub">
              Model coverage, scan depth across systems, and prioritized gap triage.
            </p>
          </div>

          <div className="gaps-tabs" role="tablist">
            {space.quality && (
              <button
                type="button"
                role="tab"
                aria-selected={section === "quality"}
                className={`gaps-tab ${section === "quality" ? "active" : ""}`}
                onClick={() => setSection("quality")}
              >
                Triage
                <span className="gaps-tab-count">{totalQualityFindings.toLocaleString()}</span>
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={section === "depth"}
              className={`gaps-tab ${section === "depth" ? "active" : ""}`}
              onClick={() => setSection("depth")}
            >
              Scan Depth
              <span className="gaps-tab-count">{systemDepthRows.length} sys</span>
            </button>
          </div>
        </div>

        {/* Compact Depth Telemetry Strip when on Triage or Surface Gaps */}
        {section !== "depth" && (
          <div className="gaps-summary-strip">
            <div className="gaps-summary-metrics">
              <span className="gaps-summary-metric">
                <strong style={{ color: pctColor(avgAccounted), fontSize: 13 }}>{avgAccounted}%</strong>
                <span>coverage across {systemDepthRows.length} systems</span>
              </span>
              <span className="gaps-summary-sep" />
              {DEPTH_LEVELS.map((lvl) => {
                const stat = depthStats.get(lvl.key) ?? { count: 0, pctSum: 0, high: 0, low: 0 };
                return (
                  <span key={lvl.key} className="gaps-summary-metric">
                    <span className="gaps-summary-dot" style={{ background: lvl.color }} />
                    <strong style={{ color: "var(--text)" }}>{stat.count.toLocaleString()}</strong>
                    <span>{lvl.name}</span>
                  </span>
                );
              })}
              <span className="gaps-summary-sep" />
              <span className="gaps-summary-metric">
                <strong style={{ color: space.completeness.summary.total_unaccounted_surfaces === 0 ? "var(--emerald)" : "var(--amber)" }}>
                  {space.completeness.summary.total_unaccounted_surfaces.toLocaleString()}
                </strong>
                <span>unaccounted</span>
              </span>
            </div>
            <button
              type="button"
              className="secondary-btn"
              style={{ padding: "4px 10px", fontSize: 11.5 }}
              onClick={() => setSection("depth")}
            >
              Depth &amp; systems <ArrowRight size={11} />
            </button>
          </div>
        )}

        {/* Active Tab 1: Triage */}
        {section === "quality" && space.quality && (
          <>
            {/* Proportional Composition Bar */}
            {totalQualityFindings > 0 && (
              <div className="gaps-dist-bar" role="presentation">
                {GAP_CLASS_ORDER.map((key) => {
                  const meta = GAP_CLASS_META[key];
                  const count = classCounts[key].total;
                  if (count === 0) return null;
                  const pct = (count / totalQualityFindings) * 100;
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`gaps-dist-seg tone-${meta.tone} ${key === gapClass ? "active" : ""}`}
                      style={{ width: `${Math.max(pct, 1.5)}%` }}
                      title={`${meta.title}: ${count.toLocaleString()} (${Math.round(pct)}%)`}
                      onClick={() => selectGapClass(key)}
                    />
                  );
                })}
              </div>
            )}

            {/* 4-Card Triage Selector */}
            <div className="gaps-layer-grid" role="group" aria-label="Gap categories">
              {GAP_CLASS_ORDER.map((key) => {
                const meta = GAP_CLASS_META[key];
                const Icon = meta.icon;
                const count = classCounts[key];
                const share = totalQualityFindings > 0 ? Math.round((count.total / totalQualityFindings) * 100) : 0;
                const isActive = key === gapClass;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={isActive}
                    className={`gaps-layer-card tone-${meta.tone} ${isActive ? "active" : ""}`}
                    onClick={() => selectGapClass(key)}
                  >
                    <div className="gaps-layer-top">
                      <span className={`gaps-layer-eyebrow tone-${meta.tone}`}>
                        <Icon size={12} />
                        {meta.eyebrow}
                      </span>
                      <span className="gaps-layer-share">{share}%</span>
                    </div>
                    <div className="gaps-layer-count-row">
                      <span className="gaps-layer-count">{count.total.toLocaleString()}</span>
                      {count.blocking > 0 && (
                        <span
                          role="button"
                          tabIndex={0}
                          className="gaps-blocking-dot"
                          title="Click to filter to hard errors in this category"
                          onClick={(e) => {
                            e.stopPropagation();
                            jumpToErrors(key);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.stopPropagation();
                              jumpToErrors(key);
                            }
                          }}
                        >
                          {count.blocking.toLocaleString()} {count.blocking === 1 ? "error" : "errors"}
                        </span>
                      )}
                    </div>
                    <div className="gaps-layer-title">{meta.title}</div>
                    <div className="gaps-layer-desc">{meta.desc}</div>
                  </button>
                );
              })}
            </div>

            {/* Triage Queue Panel */}
            <section className="gaps-queue" ref={queueRef}>
              <div className="gaps-queue-header">
                {errorsOnly && (
                  <div className="gaps-blocking-banner">
                    <div>
                      <strong>Errors only:</strong> showing hard scan failures and model integrity errors that fail <code>workspace check</code>. Expand any row below for remediation details.
                    </div>
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: "3px 9px", fontSize: 11, whiteSpace: "nowrap" }}
                      onClick={() => {
                        setErrorsOnly(false);
                        setPage(0);
                      }}
                    >
                      Show all in category
                    </button>
                  </div>
                )}
                <div className="gaps-queue-toolbar">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span className={`gaps-finding-dot tone-${activeMeta.tone}`} />
                      <span style={{ fontSize: 14, fontWeight: 650, color: "var(--text)" }}>
                        {activeMeta.title}
                      </span>
                      <span style={{ fontSize: 12, color: "var(--text-faint)", fontVariantNumeric: "tabular-nums" }}>
                        {totalMatching.toLocaleString()} findings
                      </span>
                      {systemGapFilter !== "ALL" && (
                        <button
                          type="button"
                          className="gaps-code-chip active"
                          onClick={() => {
                            setSystemGapFilter("ALL");
                            setPage(0);
                          }}
                          title="Clear system filter"
                        >
                          {displaySystemName(systemGapFilter)} ×
                        </button>
                      )}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
                      {activeMeta.guidance}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    {classCounts[gapClass].blocking > 0 && (
                      <button
                        type="button"
                        className={`icon-btn ${errorsOnly ? "active" : ""}`}
                        onClick={() => {
                          setErrorsOnly((v) => !v);
                          setPage(0);
                        }}
                      >
                        Errors only ({classCounts[gapClass].blocking.toLocaleString()})
                      </button>
                    )}
                    <div style={{ position: "relative", minWidth: 230 }}>
                      <Search
                        size={13}
                        style={{ position: "absolute", left: 9, top: 8.5, color: "var(--text-faint)" }}
                      />
                      <input
                        className="search-input"
                        style={{ width: "100%", paddingLeft: 28, height: 30 }}
                        placeholder="Filter findings, entities, codes…"
                        value={findingQuery}
                        onChange={(e) => setFindingQuery(e.target.value)}
                      />
                    </div>
                  </div>
                </div>

                {/* Compact Issue Code Filter Chips */}
                {byCode.length > 1 && (
                  <div className="gaps-code-chips">
                    <button
                      type="button"
                      className={`gaps-code-chip ${codeFilter === "ALL" ? "active" : ""}`}
                      onClick={() => {
                        setCodeFilter("ALL");
                        setPage(0);
                      }}
                    >
                      All
                      <span className="gaps-code-chip-count">
                        {byCode.reduce((s, c) => s + c.total, 0).toLocaleString()}
                      </span>
                    </button>
                    {(showAllCodes ? byCode : byCode.slice(0, 6)).map((c) => (
                      <button
                        key={c.code}
                        type="button"
                        className={`gaps-code-chip ${codeFilter === c.code ? "active" : ""}`}
                        onClick={() => {
                          setCodeFilter(c.code === codeFilter ? "ALL" : c.code);
                          setPage(0);
                        }}
                      >
                        <span style={{ fontFamily: "var(--mono)", fontSize: 10.5 }}>{c.code}</span>
                        <span className="gaps-code-chip-count">{c.total.toLocaleString()}</span>
                      </button>
                    ))}
                    {byCode.length > 6 && (
                      <button
                        type="button"
                        className="gaps-code-chip"
                        onClick={() => setShowAllCodes((v) => !v)}
                      >
                        {showAllCodes ? "Show fewer" : `+${byCode.length - 6} more`}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {resultPage?.error && (
                <div style={{ padding: 16, color: "var(--rose)", fontSize: 13 }} role="alert">
                  {resultPage.error}
                </div>
              )}

              {!findings && !resultPage?.error && (
                <div style={{ padding: 20, fontSize: 13, color: "var(--text-muted)" }} role="status">
                  Loading findings…
                </div>
              )}

              {findings && findings.length === 0 && (
                <div
                  style={{
                    padding: 20,
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    color: "var(--emerald)",
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  <CheckCircle2 size={16} />
                  {classCounts[gapClass].total === 0
                    ? `No findings in ${activeMeta.title}.`
                    : "No findings match the current filter."}
                </div>
              )}

              {findings && findings.length > 0 && (
                <div className="gaps-finding-list">
                  {findings.map((f) => {
                    const isOpen = expandedFindingIds.has(f.id);
                    const navEntity = resolveNavigableEntity(f);
                    return (
                      <div key={f.id} className="gaps-finding-row">
                        <div
                          className="gaps-finding-main"
                          onClick={() => toggleFinding(f.id)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              toggleFinding(f.id);
                            }
                          }}
                        >
                          <div className="gaps-finding-left">
                            <ChevronRight
                              size={14}
                              className={`gaps-finding-chevron ${isOpen ? "open" : ""}`}
                            />
                            <div className="gaps-finding-content">
                              <div className="gaps-finding-meta">
                                <span
                                  className={`gaps-finding-dot tone-${f.severity === "error" || f.blocking ? "rose" : activeMeta.tone}`}
                                  title={f.severity === "error" || f.blocking ? "Error" : activeMeta.title}
                                />
                                {(f.severity === "error" || f.blocking) && (
                                  <span className="badge rose" style={{ fontSize: 10, padding: "1px 6px" }}>
                                    Error
                                  </span>
                                )}
                                {f.code && (
                                  <button
                                    type="button"
                                    className="gaps-finding-code"
                                    title={`Filter by ${f.code}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setCodeFilter(f.code === codeFilter ? "ALL" : f.code!);
                                      setPage(0);
                                    }}
                                  >
                                    {f.code}
                                  </button>
                                )}
                                {navEntity && (
                                  <span onClick={(e) => e.stopPropagation()}>
                                    <EntityLink id={navEntity} variant="neutral" onOpen={(id) => onOpenEntity(id)} />
                                  </span>
                                )}
                              </div>
                              <div className="gaps-finding-msg">{f.message}</div>
                            </div>
                          </div>

                          {navEntity && (
                            <div className="gaps-finding-actions" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                className="secondary-btn"
                                style={{ padding: "4px 9px", fontSize: 11.5 }}
                                onClick={() => onOpenEntity(navEntity)}
                              >
                                Inspect <ArrowRight size={11} />
                              </button>
                            </div>
                          )}
                        </div>

                        {isOpen && (
                          <div className="gaps-finding-detail">
                            <div className="gaps-remediation-box">
                              <span className="gaps-remediation-label">
                                {f.severity === "error" || f.blocking
                                  ? `Error · How to Resolve (${activeMeta.actionLabel})`
                                  : `How to Resolve · ${activeMeta.actionLabel}`}
                              </span>
                              <span>{f.action || activeMeta.guidance}</span>
                              {f.command && (
                                <code
                                  style={{
                                    marginTop: 4,
                                    padding: "4px 8px",
                                    borderRadius: 5,
                                    background: "var(--surface)",
                                    border: "1px solid var(--border)",
                                    fontFamily: "var(--mono)",
                                    fontSize: 11,
                                    color: "var(--text)",
                                    width: "fit-content",
                                  }}
                                >
                                  {f.command}
                                </code>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {totalMatching > 0 && (
                <div className="gaps-pagination">
                  <span style={{ fontVariantNumeric: "tabular-nums" }}>
                    Showing {rangeStart.toLocaleString()}–{rangeEnd.toLocaleString()} of{" "}
                    {totalMatching.toLocaleString()}
                  </span>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: "4px 10px", fontSize: 12 }}
                      disabled={page === 0}
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                    >
                      Previous
                    </button>
                    <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 12 }}>
                      {page + 1} / {totalPages.toLocaleString()}
                    </span>
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ padding: "4px 10px", fontSize: 12 }}
                      disabled={(page + 1) * pageSize >= totalMatching}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}

        {/* Active Tab 2: Scan Depth Across Systems + Cost to Re-scan + Component Coverage Ledger */}
        {section === "depth" && (
          <>
            {/* 3-Column Scan Depth Progression Ladder */}
            <div className="gaps-depth-panel">
              <div className="gaps-depth-header">
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text)" }}>
                    Scan Depth, Data Availability &amp; Refresh Cost
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>
                    What data is available at each scan depth, which gaps are expected at that depth, and what is cheap to re-scan vs expensive to model.
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
                    <div style={{ fontSize: 11, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: "0.05em", fontWeight: 600 }}>
                      Accounted Coverage
                    </div>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                      <span style={{ fontSize: 18, fontWeight: 700, color: pctColor(avgAccounted), fontVariantNumeric: "tabular-nums" }}>
                        {avgAccounted}%
                      </span>
                      <span style={{ fontSize: 11.5, color: "var(--text-faint)", fontVariantNumeric: "tabular-nums" }}>
                        {coverageBuckets.high} high · {coverageBuckets.mid} partial · {coverageBuckets.low} low
                      </span>
                    </div>
                  </div>
                  <div style={{ width: 1, height: 28, background: "var(--border)" }} />
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
                    <div style={{ fontSize: 11, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: "0.05em", fontWeight: 600 }}>
                      Unaccounted Surfaces
                    </div>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
                      <span
                        style={{
                          fontSize: 18,
                          fontWeight: 700,
                          color: space.completeness.summary.total_unaccounted_surfaces === 0 ? "var(--emerald)" : "var(--amber)",
                          fontVariantNumeric: "tabular-nums",
                        }}
                      >
                        {space.completeness.summary.total_unaccounted_surfaces.toLocaleString()}
                      </span>
                      <span style={{ fontSize: 11.5, color: "var(--text-faint)" }}>pending</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="gaps-depth-grid">
                {DEPTH_LEVELS.map((lvl) => {
                  const stat = depthStats.get(lvl.key) ?? { count: 0, pctSum: 0, high: 0, low: 0 };
                  const sharePct = totalComps > 0 ? Math.round((stat.count / totalComps) * 100) : 0;
                  const avgPct = stat.count > 0 ? Math.round(stat.pctSum / stat.count) : 0;
                  return (
                    <div key={lvl.key} className="gaps-depth-col">
                      <div className="gaps-depth-col-head">
                        <div>
                          <div className="gaps-depth-step">{lvl.step}</div>
                          <div className="gaps-depth-name">{lvl.name}</div>
                        </div>
                        <div className="gaps-depth-stat">
                          <div className="gaps-depth-num" style={{ color: lvl.color }}>
                            {stat.count.toLocaleString()}
                          </div>
                          <div className="gaps-depth-pct">
                            {sharePct}% of workspace
                          </div>
                        </div>
                      </div>

                      <span className={`gaps-cost-pill ${lvl.costTone}`}>
                        <Zap size={10} />
                        {lvl.costLabel}
                      </span>

                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--text-faint)", marginBottom: 4 }}>
                          <span>Avg surface coverage</span>
                          <span style={{ fontWeight: 600, color: stat.count > 0 ? pctColor(avgPct) : "var(--text-faint)", fontVariantNumeric: "tabular-nums" }}>
                            {stat.count > 0 ? `${avgPct}%` : "—"}
                          </span>
                        </div>
                        <div className="gaps-depth-bar">
                          <div
                            style={{
                              width: `${stat.count > 0 ? avgPct : 0}%`,
                              height: "100%",
                              background: lvl.color,
                              borderRadius: 999,
                            }}
                          />
                        </div>
                      </div>

                      <div className="gaps-depth-checklist">
                        {lvl.have.map((item) => (
                          <div key={item} className="gaps-depth-item have">
                            <Check size={13} style={{ color: "var(--emerald)" }} />
                            <span>{item}</span>
                          </div>
                        ))}
                        {lvl.missing.map((item) => (
                          <div key={item} className="gaps-depth-item miss">
                            <CircleDashed size={13} style={{ color: "var(--amber)" }} />
                            <span>Expected gap: {item}</span>
                          </div>
                        ))}
                      </div>

                      <div className="gaps-depth-footer">
                        <span>
                          {stat.count > 0
                            ? `${stat.high} ≥90% · ${stat.low} <50%`
                            : "No components at this depth"}
                        </span>
                        {stat.count > 0 && (
                          <button
                            type="button"
                            className="secondary-btn"
                            style={{ padding: "3px 8px", fontSize: 11, whiteSpace: "nowrap" }}
                            onClick={() => openDepthLedger(lvl.key)}
                          >
                            View {stat.count}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* System-by-System Scan Depth Matrix */}
            <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
              <div
                style={{
                  padding: "10px 14px",
                  background: "var(--surface-elevated)",
                  borderBottom: "1px solid var(--border)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <span className="section-title" style={{ margin: 0 }}>
                    Scan Depth by System ({filteredSystems.length} systems)
                  </span>
                  <div style={{ fontSize: 11.5, color: "var(--text-faint)", marginTop: 2 }}>
                    Compare which systems are only at baseline Module Boundary vs promoted to Full Depth.
                  </div>
                </div>
                <div style={{ position: "relative", minWidth: 210 }}>
                  <Search size={13} style={{ position: "absolute", left: 9, top: 8.5, color: "var(--text-faint)" }} />
                  <input
                    className="search-input"
                    style={{ width: "100%", paddingLeft: 28, height: 30 }}
                    placeholder="Filter systems…"
                    value={systemMatrixQuery}
                    onChange={(e) => setSystemMatrixQuery(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ overflowX: "auto" }}>
                <table className="gw-table">
                  <thead>
                    <tr>
                      <th>System</th>
                      <th style={{ width: 220 }}>Depth Mix (Mod / Con / Full)</th>
                      <th style={{ width: 140 }}>Avg Coverage</th>
                      <th style={{ textAlign: "right" }}>Components</th>
                      <th style={{ textAlign: "right" }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleSystems.map((s) => (
                      <tr key={s.system_id}>
                        <td>
                          {s.system_id.startsWith("system:") ? (
                            <button
                              type="button"
                              className="gaps-sys-link"
                              onClick={() => onOpenEntity(s.system_id)}
                            >
                              <Layers size={13} style={{ color: "var(--accent)", flexShrink: 0 }} />
                              <span>{displaySystemName(s.system_id)}</span>
                            </button>
                          ) : (
                            <span style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--text-muted)" }}>
                              {s.system_id}
                            </span>
                          )}
                        </td>
                        <td>
                          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <div className="gaps-sys-bar">
                              {s.moduleBoundary > 0 && (
                                <div style={{ width: `${(s.moduleBoundary / s.total) * 100}%`, background: "var(--teal)" }} />
                              )}
                              {s.contractOnly > 0 && (
                                <div style={{ width: `${(s.contractOnly / s.total) * 100}%`, background: "var(--accent)" }} />
                              )}
                              {s.full > 0 && (
                                <div style={{ width: `${(s.full / s.total) * 100}%`, background: "var(--emerald)" }} />
                              )}
                            </div>
                            <div style={{ fontSize: 11, color: "var(--text-faint)", fontVariantNumeric: "tabular-nums" }}>
                              {s.moduleBoundary} mod · {s.contractOnly} con · {s.full} full
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className="gaps-cov-cell">
                            <span className="gaps-cov-track">
                              <span
                                style={{
                                  display: "block",
                                  height: "100%",
                                  width: `${s.avgPct}%`,
                                  background: pctColor(s.avgPct),
                                  borderRadius: 999,
                                }}
                              />
                            </span>
                            <span style={{ color: pctColor(s.avgPct) }}>{s.avgPct}%</span>
                          </span>
                        </td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>
                          {s.total}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <div style={{ display: "inline-flex", gap: 6 }}>
                            <button
                              type="button"
                              className="secondary-btn"
                              style={{ padding: "3px 8px", fontSize: 11 }}
                              onClick={() => setSystemLedgerFilter(s.system_id === systemLedgerFilter ? "ALL" : s.system_id)}
                            >
                              {systemLedgerFilter === s.system_id ? "Showing" : "Components"}
                            </button>
                            {space.quality && s.system_id.startsWith("system:") && (
                              <button
                                type="button"
                                className="secondary-btn"
                                style={{ padding: "3px 8px", fontSize: 11 }}
                                onClick={() => filterSystemInGaps(s.system_id)}
                              >
                                Gaps <ArrowRight size={10} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {filteredSystems.length > 12 && !systemMatrixQuery.trim() && (
                <div style={{ padding: 10, borderTop: "1px solid var(--border)", display: "flex", justifyContent: "center" }}>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setSystemMatrixExpanded((v) => !v)}
                  >
                    {systemMatrixExpanded
                      ? "Show top 12 systems"
                      : `Show all ${filteredSystems.length} systems`}
                  </button>
                </div>
              )}
            </div>

            {/* Component Coverage Ledger */}
            <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
              <div
                style={{
                  padding: "10px 14px",
                  background: "var(--surface-elevated)",
                  borderBottom: "1px solid var(--border)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span className="section-title" style={{ margin: 0 }}>
                    Component Coverage Ledger ({filteredComponents.length}
                    {filteredComponents.length !== totalComps ? ` of ${totalComps}` : ""})
                  </span>
                  {systemLedgerFilter !== "ALL" && (
                    <button
                      type="button"
                      className="gaps-code-chip active"
                      onClick={() => setSystemLedgerFilter("ALL")}
                    >
                      {systemLedgerFilter} ×
                    </button>
                  )}
                  {depthStats.size > 1 && (
                    <div className="pill-group" style={{ boxShadow: "none" }}>
                      <button
                        type="button"
                        className={`icon-btn ${depthFilter === "ALL" ? "active" : ""}`}
                        onClick={() => setDepthFilter("ALL")}
                      >
                        All ({totalComps})
                      </button>
                      {[...depthStats.entries()].map(([depth, stat]) => (
                        <button
                          type="button"
                          key={depth}
                          className={`icon-btn ${depthFilter === depth ? "active" : ""}`}
                          onClick={() => setDepthFilter(depth)}
                        >
                          {depth} ({stat.count})
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {totalComps > 0 && (
                  <div style={{ position: "relative", minWidth: 210 }}>
                    <Search size={13} style={{ position: "absolute", left: 9, top: 8.5, color: "var(--text-faint)" }} />
                    <input
                      className="search-input"
                      style={{ width: "100%", paddingLeft: 28, height: 30 }}
                      placeholder="Filter components…"
                      value={ledgerQuery}
                      onChange={(e) => setLedgerQuery(e.target.value)}
                    />
                  </div>
                )}
              </div>

              {visibleComponents.length === 0 ? (
                <div style={{ padding: 18, fontSize: 13, color: "var(--text-faint)" }}>
                  {totalComps === 0
                    ? "No components registered in this space yet."
                    : "No components match the current filter."}
                </div>
              ) : (
                <>
                  <div style={{ overflowX: "auto" }}>
                    <table className="gw-table">
                      <thead>
                        <tr>
                          <th>
                            <button
                              type="button"
                              onClick={() => toggleSort("component_id")}
                              style={{ all: "unset", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}
                            >
                              Component {renderSortIcon("component_id")}
                            </button>
                          </th>
                          <th>
                            <button
                              type="button"
                              onClick={() => toggleSort("depth")}
                              style={{ all: "unset", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}
                            >
                              Scan Depth {renderSortIcon("depth")}
                            </button>
                          </th>
                          <th style={{ width: 220 }}>
                            <button
                              type="button"
                              onClick={() => toggleSort("accounted_pct")}
                              style={{ all: "unset", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}
                            >
                              Surface Coverage {renderSortIcon("accounted_pct")}
                            </button>
                          </th>
                          <th style={{ textAlign: "right" }}>
                            <button
                              type="button"
                              onClick={() => toggleSort("unpromoted_observed_edges")}
                              style={{ all: "unset", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}
                            >
                              Unpromoted Edges {renderSortIcon("unpromoted_observed_edges")}
                            </button>
                          </th>
                          <th style={{ textAlign: "right" }}>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleComponents.map((c) => (
                          <tr key={c.component_id}>
                            <td>
                              <EntityLink id={c.component_id} onOpen={(id) => onOpenEntity(id)} />
                            </td>
                            <td>
                              <span
                                className={`badge ${c.depth === "full" ? "emerald" : c.depth === "module-boundary" ? "teal" : "indigo"}`}
                              >
                                {c.depth}
                              </span>
                            </td>
                            <td>
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <div style={{ flex: 1, height: 5, borderRadius: 99, background: "var(--surface-muted)", overflow: "hidden" }}>
                                  <div
                                    style={{
                                      width: `${c.accounted_pct}%`,
                                      height: "100%",
                                      background: pctColor(c.accounted_pct),
                                      borderRadius: 99,
                                    }}
                                  />
                                </div>
                                <span
                                  className={`badge ${pctTone(c.accounted_pct)}`}
                                  style={{ minWidth: 42, justifyContent: "center", fontVariantNumeric: "tabular-nums" }}
                                >
                                  {c.accounted_pct}%
                                </span>
                              </div>
                            </td>
                            <td
                              style={{
                                textAlign: "right",
                                fontVariantNumeric: "tabular-nums",
                                color: c.unpromoted_observed_edges > 0 ? "var(--amber)" : "var(--text-faint)",
                                fontWeight: c.unpromoted_observed_edges > 0 ? 600 : 400,
                              }}
                            >
                              {c.unpromoted_observed_edges}
                            </td>
                            <td style={{ textAlign: "right" }}>
                              <button
                                type="button"
                                className="secondary-btn"
                                style={{ padding: "4px 9px", fontSize: 11.5 }}
                                onClick={() => onOpenEntity(c.component_id, c.accounted_pct < 100 ? "code" : undefined)}
                              >
                                Inspect <ArrowRight size={12} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {filteredComponents.length > DEFAULT_LEDGER_LIMIT && !ledgerQuery.trim() && depthFilter === "ALL" && systemLedgerFilter === "ALL" && (
                    <div style={{ padding: 10, borderTop: "1px solid var(--border)", display: "flex", justifyContent: "center" }}>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setLedgerExpanded((v) => !v)}
                      >
                        {ledgerExpanded
                          ? `Show top ${DEFAULT_LEDGER_LIMIT} (lowest coverage)`
                          : `Show all ${filteredComponents.length} components`}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

interface IndexedGapsProps extends Pick<Props, "onOpenEntity"> {
  workspace: string;
  project?: string;
}

export function IndexedGapsView({ workspace, project, onOpenEntity }: IndexedGapsProps) {
  const [view, setView] = useState<QualityView>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let flight: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      clearTimeout(retry);
      flight?.abort();
      const request = new AbortController();
      flight = request;
      void fetch(`/api/quality?${spaceQuery(workspace, project)}`, { signal: request.signal }).then(async response => {
        if (request.signal.aborted) return;
        if (response.status === 503) {
          retry = setTimeout(load, 1500);
          return;
        }
        if (!response.ok) throw new Error("Could not load workspace quality");
        const data = (await response.json()) as QualityView;
        if (!request.signal.aborted) {
          setView(data);
          setError(undefined);
        }
      }).catch(e => {
        if (!request.signal.aborted) setError(e.message);
      });
    };
    const events = new EventSource("/api/events");
    events.onmessage = event => {
      try {
        const message = JSON.parse(event.data) as { type: string; workspace?: string; project?: string; status?: string };
        if (message.type !== "map.index" ||
            message.workspace?.replace(/^workspace:/, "") !== workspace.replace(/^workspace:/, "") ||
            (project && message.project?.replace(/^project:/, "") !== project.replace(/^project:/, ""))) return;
        load();
      } catch {
        // Ignore malformed live-reload events.
      }
    };
    load();
    return () => {
      flight?.abort();
      clearTimeout(retry);
      events.close();
    };
  }, [workspace, project]);
  return view
    ? <GapsView space={view} onOpenEntity={onOpenEntity} />
    : <div className="map-working" role="status">{error ?? "Loading quality findings…"}</div>;
}
