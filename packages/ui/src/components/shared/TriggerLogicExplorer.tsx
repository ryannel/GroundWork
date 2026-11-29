import {
  ArrowUpRight,
  Clock,
  Database,
  GitBranch,
  Globe,
  Layers,
  ListTree,
  MessageSquare,
  Monitor,
  Radio,
  Search,
  Send,
  Workflow,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { EntityNavOptions } from "../../router";
import type { HandlerDef, HandlerStep, LoadedComponent, SpacePayload } from "../../types";
import { type ResolvedTarget, StepTreeView } from "./StepTreeView";

type TriggerKind = "http" | "websocket" | "subscription" | "job" | "interaction" | "screen" | "procedure";

interface TouchSummary {
  readonly owner: string;
  readonly targetId: string;
  readonly kind: "call" | "data" | "event";
  readonly count: number;
}

interface SideEffects {
  readonly calls: readonly string[];
  readonly reads: readonly { readonly schema: string; readonly store?: string }[];
  readonly writes: readonly { readonly schema: string; readonly store?: string }[];
  readonly publishes: readonly string[];
  readonly runs: readonly string[];
}

interface TriggerLogicItem {
  readonly key: string;
  readonly triggerId: string;
  readonly triggerKind: TriggerKind;
  readonly method?: string;
  readonly label: string;
  readonly subtitle?: string;
  readonly group: string;
  readonly handler?: HandlerDef;
  readonly isProcedure?: boolean;
  readonly effects: SideEffects;
}

function collectSideEffects(
  steps: readonly HandlerStep[],
  proceduresById: ReadonlyMap<string, HandlerDef>,
  seenProcs = new Set<string>(),
): SideEffects {
  const calls = new Set<string>();
  const reads = new Map<string, { schema: string; store?: string }>();
  const writes = new Map<string, { schema: string; store?: string }>();
  const publishes = new Set<string>();
  const runs = new Set<string>();

  const walk = (list: readonly HandlerStep[]) => {
    for (const s of list) {
      if (s.call) calls.add(s.call);
      if (s.read) reads.set(`${s.read}|${s.from ?? ""}`, { schema: s.read, store: s.from });
      if (s.write) writes.set(`${s.write}|${s.to ?? ""}`, { schema: s.write, store: s.to });
      if (s.publish) publishes.add(s.publish);
      if (s.run) {
        runs.add(s.run);
        if (!seenProcs.has(s.run)) {
          seenProcs.add(s.run);
          const proc = proceduresById.get(s.run);
          if (proc) walk(proc.steps);
        }
      }
      if (s.then) walk(s.then);
      if (s.else) walk(s.else);
      if (s.steps) walk(s.steps);
      if (s.try) walk(s.try);
      if (s.catch) walk(s.catch);
      if (s.finally) walk(s.finally);
      if (s.retry?.exhausted) walk(s.retry.exhausted);
      if (s.parallel) {
        for (const lane of s.parallel) walk(lane.steps);
      }
    }
  };
  walk(steps);

  return {
    calls: [...calls],
    reads: [...reads.values()],
    writes: [...writes.values()],
    publishes: [...publishes],
    runs: [...runs],
  };
}

const EMPTY_EFFECTS: SideEffects = { calls: [], reads: [], writes: [], publishes: [], runs: [] };

function deriveGroup(rawPath: string | undefined, fallback: string): string {
  if (!rawPath) return fallback;
  const segs = rawPath
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^v\d+$/i.test(s) && s !== "api");
  const first = segs[0]?.replace(/^\{|\}$/g, "").toLowerCase();
  return first || fallback;
}

function TriggerKindIcon({ kind }: { kind: TriggerKind }) {
  switch (kind) {
    case "http":
      return <Globe size={12} />;
    case "websocket":
      return <Radio size={12} />;
    case "subscription":
      return <MessageSquare size={12} />;
    case "job":
      return <Clock size={12} />;
    case "screen":
    case "interaction":
      return <Monitor size={12} />;
    case "procedure":
      return <Layers size={12} />;
  }
}

function methodColor(method?: string): string {
  switch (method?.toUpperCase()) {
    case "GET":
      return "#10b981";
    case "POST":
      return "#6366f1";
    case "PATCH":
    case "PUT":
      return "#f59e0b";
    case "DELETE":
      return "#ef4444";
    default:
      return "#a855f7";
  }
}

interface SequenceStep {
  readonly index: number;
  readonly targetOwner: string;
  readonly targetId?: string;
  readonly label: string;
  readonly color: string;
  readonly isReturn?: boolean;
}

function flattenSequenceSteps(
  steps: readonly HandlerStep[],
  proceduresById: ReadonlyMap<string, HandlerDef>,
  resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget,
): SequenceStep[] {
  const out: SequenceStep[] = [];
  const seenProcs = new Set<string>();

  const walk = (list: readonly HandlerStep[]) => {
    for (const s of list) {
      if (s.call) {
        const r = resolveTarget(s.call, "call");
        out.push({ index: out.length + 1, targetOwner: r.owner, targetId: s.call, label: r.label, color: "#6366f1" });
      } else if (s.write) {
        const owner = (s.to ?? s.write).replace(/^(store|schema):/, "").split("/")[0]!;
        const tbl = s.write.split("/").pop() ?? s.write;
        out.push({ index: out.length + 1, targetOwner: owner, targetId: s.to ?? s.write, label: `WRITE ${tbl}`, color: "#14b8a6" });
      } else if (s.read) {
        const owner = (s.from ?? s.read).replace(/^(store|schema):/, "").split("/")[0]!;
        const tbl = s.read.split("/").pop() ?? s.read;
        out.push({ index: out.length + 1, targetOwner: owner, targetId: s.from ?? s.read, label: `READ ${tbl}`, color: "#06b6d4" });
      } else if (s.publish) {
        const r = resolveTarget(s.publish, "publish");
        out.push({ index: out.length + 1, targetOwner: r.owner, targetId: s.publish, label: `PUB ${r.label}`, color: "#a855f7" });
      } else if (s.run && !seenProcs.has(s.run)) {
        seenProcs.add(s.run);
        const proc = proceduresById.get(s.run);
        if (proc) walk(proc.steps);
      } else if (s.return !== undefined) {
        out.push({
          index: out.length + 1,
          targetOwner: "__trigger__",
          label: `HTTP ${s.return}`,
          color: "#10b981",
          isReturn: true,
        });
      }
      if (s.then) walk(s.then);
      if (s.else) walk(s.else);
      if (s.steps) walk(s.steps);
      if (s.try) walk(s.try);
      if (s.catch) walk(s.catch);
      if (s.parallel) {
        for (const lane of s.parallel) walk(lane.steps);
      }
    }
  };
  walk(steps);
  return out;
}

function MiniSequenceView({
  compName,
  triggerLabel,
  steps,
  proceduresById,
  resolveTarget,
  onNavigate,
}: {
  compName: string;
  triggerLabel: string;
  steps: readonly HandlerStep[];
  proceduresById: ReadonlyMap<string, HandlerDef>;
  resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget;
  onNavigate: (id: string) => void;
}) {
  const seqSteps = useMemo(
    () => flattenSequenceSteps(steps, proceduresById, resolveTarget),
    [steps, proceduresById, resolveTarget],
  );

  const downstreamLanes = useMemo(() => {
    const owners: string[] = [];
    for (const s of seqSteps) {
      if (s.targetOwner !== "__trigger__" && !owners.includes(s.targetOwner)) {
        owners.push(s.targetOwner);
      }
    }
    return owners;
  }, [seqSteps]);

  const lanes = ["Trigger", compName, ...downstreamLanes];
  const colW = 190;
  const padX = 24;
  const headerH = 44;
  const rowH = 44;
  const svgW = Math.max(540, lanes.length * colW + padX * 2);
  const svgH = headerH + Math.max(2, seqSteps.length + 1) * rowH + 24;
  const laneX = (idx: number) => padX + idx * colW + colW / 2;

  return (
    <div style={{ overflowX: "auto", padding: "6px 0" }}>
      <svg width={svgW} height={svgH} style={{ display: "block", minWidth: "100%" }}>
        <defs>
          <marker id="seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor" />
          </marker>
        </defs>

        {/* Lane headers & vertical lifelines */}
        {lanes.map((name, idx) => {
          const cx = laneX(idx);
          const isSelf = idx === 1;
          const isTrigger = idx === 0;
          return (
            <g key={name}>
              <line
                x1={cx}
                y1={headerH}
                x2={cx}
                y2={svgH - 12}
                stroke="var(--border-strong, rgba(148,163,184,0.22))"
                strokeDasharray="4 4"
                strokeWidth={1.5}
              />
              <rect
                x={cx - 76}
                y={8}
                width={152}
                height={30}
                rx={8}
                fill={isSelf ? "rgba(99,102,241,0.16)" : isTrigger ? "rgba(16,185,129,0.14)" : "var(--bg)"}
                stroke={isSelf ? "#6366f1" : isTrigger ? "#10b981" : "var(--border-strong)"}
                strokeWidth={1.25}
              />
              <text
                x={cx}
                y={23}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11.5}
                fontWeight={700}
                fill="var(--text)"
              >
                {name.length > 20 ? `${name.slice(0, 19)}…` : name}
              </text>
            </g>
          );
        })}

        {/* Initial trigger arrow: Trigger -> Service */}
        <g style={{ color: "#10b981" }}>
          <line
            x1={laneX(0)}
            y1={headerH + 26}
            x2={laneX(1) - 6}
            y2={headerH + 26}
            stroke="#10b981"
            strokeWidth={2}
            markerEnd="url(#seq-arrow)"
          />
          <text
            x={(laneX(0) + laneX(1)) / 2}
            y={headerH + 16}
            textAnchor="middle"
            fontSize={10.5}
            fontWeight={700}
            fill="#10b981"
            className="mono"
          >
            {triggerLabel.length > 24 ? `${triggerLabel.slice(0, 23)}…` : triggerLabel}
          </text>
        </g>

        {/* Sequence arrows for each step */}
        {seqSteps.map((s, i) => {
          const y = headerH + (i + 1) * rowH + 26;
          const fromX = laneX(1);
          const targetLaneIdx = s.isReturn ? 0 : lanes.indexOf(s.targetOwner);
          const toX = laneX(targetLaneIdx >= 0 ? targetLaneIdx : 1);
          const dir = toX >= fromX ? 1 : -1;
          const midX = (fromX + toX) / 2;
          return (
            <g
              key={`${s.index}-${s.label}`}
              style={{ color: s.color, cursor: s.targetId ? "pointer" : "default" }}
              onClick={() => s.targetId && onNavigate(s.targetId)}
            >
              <line
                x1={fromX}
                y1={y}
                x2={toX - dir * 6}
                y2={y}
                stroke={s.color}
                strokeWidth={1.8}
                strokeDasharray={s.isReturn ? "5 4" : undefined}
                markerEnd="url(#seq-arrow)"
              />
              <circle cx={fromX} cy={y} r={3.5} fill={s.color} />
              <text
                x={midX}
                y={y - 9}
                textAnchor="middle"
                fontSize={10.5}
                fontWeight={600}
                fill={s.color}
                className="mono"
              >
                {`${s.index}. ${s.label.length > 34 ? `${s.label.slice(0, 33)}…` : s.label}`}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

interface Props {
  comp: LoadedComponent;
  space?: SpacePayload;
  selectedHandlerId?: string;
  onSelectHandler?: (id: string) => void;
  onNavigate: (id: string, opts?: EntityNavOptions) => void;
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">;
  compact?: boolean;
}

export function TriggerLogicExplorer({
  comp,
  space,
  selectedHandlerId,
  onSelectHandler,
  onNavigate,
  diffByEntity,
  compact = false,
}: Props) {
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "modeled" | "missing" | "ws" | "calls" | "writes" | "publishes">("all");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [highlightOwner, setHighlightOwner] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"timeline" | "sequence">("timeline");

  const proceduresById = useMemo(() => {
    const m = new Map<string, HandlerDef>();
    for (const p of comp.handlers.procedures ?? []) m.set(p.id, p);
    return m;
  }, [comp]);

  // Human-readable target resolver using SpacePayload (turns endpoint:wordloop-ml/chat -> wordloop-ml · POST /chat)
  const resolveTarget = useMemo(() => {
    const epLookup = new Map<string, { owner: string; label: string }>();
    const msgLookup = new Map<string, { owner: string; label: string }>();
    if (space) {
      for (const sys of space.systems) {
        for (const c of sys.components) {
          for (const iface of c.contracts.interfaces ?? []) {
            for (const ep of iface.entries) {
              const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : ep.id;
              const label = ep.method && ep.path ? `${ep.method.toUpperCase()} ${fullPath}` : ep.id.split("/").pop() ?? ep.id;
              epLookup.set(ep.id, { owner: c.slug, label });
            }
          }
        }
        for (const top of sys.topics) {
          for (const m of top.messages ?? []) {
            msgLookup.set(m.id, { owner: top.id.replace(/^topic:/, ""), label: m.id.split("/").pop() ?? m.id });
          }
        }
      }
      for (const ext of space.externals) {
        for (const iface of ext.contracts.interfaces ?? []) {
          for (const ep of iface.entries) {
            const label = ep.method && ep.path ? `${ep.method.toUpperCase()} ${ep.path}` : ep.id.split("/").pop() ?? ep.id;
            epLookup.set(ep.id, { owner: ext.external.name, label });
          }
        }
      }
    }

    return (id: string, kind: ResolvedTarget["kind"]): ResolvedTarget => {
      if (kind === "call") {
        const hit = epLookup.get(id);
        if (hit) return { id, owner: hit.owner, label: hit.label, kind };
      }
      if (kind === "publish") {
        const hit = msgLookup.get(id);
        if (hit) return { id, owner: hit.owner, label: hit.label, kind };
      }
      const clean = id.replace(/^(endpoint|schema|store|message|topic|procedure|handler):/, "");
      const parts = clean.split("/");
      const owner = parts.length > 1 ? parts[0]! : clean;
      const label = parts.length > 1 ? parts.slice(1).join("/") : clean;
      return { id, owner, label, kind };
    };
  }, [space]);

  const items = useMemo<TriggerLogicItem[]>(() => {
    const out: TriggerLogicItem[] = [];
    const handlerByOn = new Map<string, HandlerDef>();
    for (const h of comp.handlers.handlers) {
      if (h.on) handlerByOn.set(h.on, h);
    }
    const matchedHandlerIds = new Set<string>();

    for (const iface of comp.contracts.interfaces ?? []) {
      const kind: TriggerKind = iface.kind === "websocket" ? "websocket" : "http";
      for (const ep of iface.entries) {
        const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : ep.id;
        const h = handlerByOn.get(ep.id);
        if (h) matchedHandlerIds.add(h.id);
        const displayMethod = kind === "websocket" ? "WS" : ep.method?.toUpperCase();
        out.push({
          key: h?.id ?? ep.id,
          triggerId: ep.id,
          triggerKind: kind,
          method: displayMethod,
          label: ep.path ? `${displayMethod ? `${displayMethod} ` : ""}${fullPath}` : ep.id,
          subtitle: h?.summary ?? ep.summary,
          group: kind === "websocket" ? "realtime (ws)" : deriveGroup(fullPath, iface.id),
          handler: h,
          effects: h ? collectSideEffects(h.steps, proceduresById) : EMPTY_EFFECTS,
        });
      }
    }

    for (const sub of comp.contracts.subscriptions ?? []) {
      const h = handlerByOn.get(sub.id);
      if (h) matchedHandlerIds.add(h.id);
      out.push({
        key: h?.id ?? sub.id,
        triggerId: sub.id,
        triggerKind: "subscription",
        label: sub.message,
        subtitle: h?.summary ?? (sub.group ? `Consumer group: ${sub.group}` : undefined),
        group: "subscriptions",
        handler: h,
        effects: h ? collectSideEffects(h.steps, proceduresById) : EMPTY_EFFECTS,
      });
    }

    for (const job of comp.contracts.jobs ?? []) {
      const h = handlerByOn.get(job.id);
      if (h) matchedHandlerIds.add(h.id);
      out.push({
        key: h?.id ?? job.id,
        triggerId: job.id,
        triggerKind: "job",
        label: job.cron ?? job.every ?? job.trigger ?? job.id,
        subtitle: h?.summary,
        group: "jobs",
        handler: h,
        effects: h ? collectSideEffects(h.steps, proceduresById) : EMPTY_EFFECTS,
      });
    }

    for (const scr of comp.screens.screens ?? []) {
      const h = handlerByOn.get(scr.id);
      if (h) matchedHandlerIds.add(h.id);
      out.push({
        key: h?.id ?? scr.id,
        triggerId: scr.id,
        triggerKind: "screen",
        label: scr.route ?? scr.name ?? scr.id,
        subtitle: h?.summary ?? scr.name,
        group: deriveGroup(scr.route, "screens"),
        handler: h,
        effects: h ? collectSideEffects(h.steps, proceduresById) : EMPTY_EFFECTS,
      });
    }

    for (const h of comp.handlers.handlers) {
      if (matchedHandlerIds.has(h.id)) continue;
      const isWs = Boolean(h.on?.includes("ws"));
      out.push({
        key: h.id,
        triggerId: h.on ?? h.id,
        triggerKind: h.on?.startsWith("screen:") ? "screen" : isWs ? "websocket" : "interaction",
        method: isWs ? "WS" : undefined,
        label: isWs ? `WS /ws · ${h.id.replace(/^handler:[^/]+\//, "")}` : h.id.replace(/^handler:[^/]+\//, ""),
        subtitle: h.summary,
        group: isWs ? "realtime (ws)" : "handlers",
        handler: h,
        effects: collectSideEffects(h.steps, proceduresById),
      });
    }

    for (const p of comp.handlers.procedures ?? []) {
      out.push({
        key: p.id,
        triggerId: p.id,
        triggerKind: "procedure",
        label: p.id.replace(/^procedure:[^/]+\//, ""),
        subtitle: p.summary,
        group: "procedures",
        handler: p,
        isProcedure: true,
        effects: collectSideEffects(p.steps, proceduresById),
      });
    }

    return out;
  }, [comp, proceduresById]);

  useEffect(() => {
    if (!selectedHandlerId) return;
    const match = items.find(
      (it) =>
        it.key === selectedHandlerId ||
        it.handler?.id === selectedHandlerId ||
        it.triggerId === selectedHandlerId,
    );
    if (match) setActiveKey(match.key);
  }, [selectedHandlerId, items]);

  // Reset highlight filter when switching triggers
  useEffect(() => {
    setHighlightOwner(null);
  }, [activeKey]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (filterMode === "modeled" && !it.handler) return false;
      if (filterMode === "missing" && (it.handler || it.isProcedure)) return false;
      if (filterMode === "ws" && it.triggerKind !== "websocket") return false;
      if (filterMode === "calls" && it.effects.calls.length === 0) return false;
      if (filterMode === "writes" && it.effects.writes.length === 0 && it.effects.reads.length === 0) return false;
      if (filterMode === "publishes" && it.effects.publishes.length === 0) return false;
      if (!q) return true;
      return (
        it.label.toLowerCase().includes(q) ||
        it.triggerId.toLowerCase().includes(q) ||
        (it.handler?.id.toLowerCase().includes(q) ?? false) ||
        (it.subtitle?.toLowerCase().includes(q) ?? false) ||
        it.group.toLowerCase().includes(q) ||
        it.effects.calls.some((c) => c.toLowerCase().includes(q)) ||
        it.effects.writes.some((w) => w.schema.toLowerCase().includes(q)) ||
        it.effects.publishes.some((p) => p.toLowerCase().includes(q))
      );
    });
  }, [items, query, filterMode]);

  const grouped = useMemo(() => {
    const map = new Map<string, TriggerLogicItem[]>();
    for (const it of filteredItems) {
      const arr = map.get(it.group) ?? [];
      arr.push(it);
      map.set(it.group, arr);
    }
    return [...map.entries()].sort(([a], [b]) => {
      if (a === "realtime (ws)") return -1;
      if (b === "realtime (ws)") return 1;
      if (a === "procedures") return 1;
      if (b === "procedures") return -1;
      return a.localeCompare(b);
    });
  }, [filteredItems]);

  const triggerOnlyItems = items.filter((i) => !i.isProcedure);
  const modeledCount = triggerOnlyItems.filter((i) => Boolean(i.handler)).length;
  const missingCount = triggerOnlyItems.length - modeledCount;

  const activeItem =
    filteredItems.find((i) => i.key === activeKey) ??
    items.find((i) => i.key === activeKey) ??
    filteredItems.find((i) => Boolean(i.handler)) ??
    filteredItems[0] ??
    null;

  // Compute compact "Touches" blast-radius strip (distinct downstream systems/stores/topics)
  const touches = useMemo<TouchSummary[]>(() => {
    if (!activeItem?.handler) return [];
    const map = new Map<string, TouchSummary>();
    const bump = (owner: string, targetId: string, kind: TouchSummary["kind"]) => {
      const key = `${kind}:${owner}`;
      const cur = map.get(key);
      if (cur) map.set(key, { ...cur, count: cur.count + 1 });
      else map.set(key, { owner, targetId, kind, count: 1 });
    };
    for (const c of activeItem.effects.calls) {
      const r = resolveTarget(c, "call");
      bump(r.owner, c, "call");
    }
    for (const r of activeItem.effects.reads) {
      const owner = (r.store ?? r.schema).replace(/^(store|schema):/, "").split("/")[0]!;
      bump(owner, r.store ?? r.schema, "data");
    }
    for (const w of activeItem.effects.writes) {
      const owner = (w.store ?? w.schema).replace(/^(store|schema):/, "").split("/")[0]!;
      bump(owner, w.store ?? w.schema, "data");
    }
    for (const p of activeItem.effects.publishes) {
      const r = resolveTarget(p, "publish");
      bump(r.owner, p, "event");
    }
    return [...map.values()];
  }, [activeItem, resolveTarget]);

  const activeStepDiff = useMemo(() => {
    const map = new Map<string, "added" | "modified" | "removed">();
    if (!diffByEntity || !activeItem?.handler) return map;
    for (const [k, v] of diffByEntity.entries()) {
      if (k.startsWith(`${activeItem.handler.id}#`)) {
        map.set(k.split("#")[1]!, v);
      }
    }
    return map;
  }, [diffByEntity, activeItem]);

  const selectItem = (item: TriggerLogicItem) => {
    setActiveKey(item.key);
    if (item.handler && onSelectHandler) onSelectHandler(item.handler.id);
  };

  if (items.length === 0) {
    return (
      <div className="section-card">
        <div className="section-title">Triggers &amp; Logic</div>
        <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-muted)" }}>
          No runtime triggers or handlers declared for this component.
        </p>
      </div>
    );
  }

  const filterBar = (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
        <span className="badge indigo">{modeledCount}/{triggerOnlyItems.length} modeled</span>
        {missingCount > 0 && <span className="badge amber">{missingCount} unhandled</span>}
      </div>

      <div style={{ position: "relative" }}>
        <Search size={13} style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)", color: "var(--text-faint)" }} />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter triggers, endpoints, tables…"
          style={{
            width: "100%",
            padding: "6px 10px 6px 28px",
            fontSize: 12,
            borderRadius: 7,
            border: "1px solid var(--border)",
            background: "var(--bg)",
            color: "var(--text)",
            outline: "none",
          }}
        />
      </div>

      <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
        {(
          [
            ["all", `All (${items.length})`],
            ...(items.some((i) => i.triggerKind === "websocket")
              ? [["ws", `WS (${items.filter((i) => i.triggerKind === "websocket").length})`]]
              : []),
            ...(missingCount > 0 ? [["missing", `Unhandled (${missingCount})`]] : []),
            ["calls", "Calls"],
            ["writes", "DB"],
            ["publishes", "Events"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`icon-btn ${filterMode === id ? "active" : ""}`}
            style={{ fontSize: 11, padding: "3px 9px", border: "1px solid var(--border)" }}
            onClick={() => setFilterMode(id as typeof filterMode)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );

  const triggerList = (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 10,
        maxHeight: compact ? 220 : "calc(100vh - 300px)",
        overflowY: "auto",
        paddingRight: 2,
      }}
    >
      {grouped.length === 0 && (
        <div style={{ fontSize: 12, color: "var(--text-faint)", padding: "10px 4px" }}>
          No triggers match the current filter.
        </div>
      )}
      {grouped.map(([group, groupItems]) => (
        <div key={group} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <div
            style={{
              fontSize: 10,
              fontWeight: 700,
              textTransform: "uppercase",
              letterSpacing: "0.06em",
              color: "var(--text-faint)",
              display: "flex",
              justifyContent: "space-between",
              padding: "2px 4px",
            }}
          >
            <span>{group}</span>
            <span>{groupItems.length}</span>
          </div>
          {groupItems.map((it) => {
            const isSelected = activeItem?.key === it.key;
            return (
              <button
                key={it.key}
                type="button"
                onClick={() => selectItem(it)}
                style={{
                  textAlign: "left",
                  padding: "6px 8px",
                  borderRadius: 7,
                  border: `1px solid ${isSelected ? "var(--accent)" : "transparent"}`,
                  background: isSelected ? "rgba(99,102,241,0.14)" : "transparent",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      flexShrink: 0,
                      background: it.handler ? "#10b981" : "#f59e0b",
                    }}
                  />
                  {it.method ? (
                    <span className="mono" style={{ fontSize: 10, fontWeight: 700, color: methodColor(it.method), flexShrink: 0 }}>
                      {it.method}
                    </span>
                  ) : (
                    <span style={{ color: "var(--text-faint)", display: "inline-flex", flexShrink: 0 }}>
                      <TriggerKindIcon kind={it.triggerKind} />
                    </span>
                  )}
                  <span
                    className="mono"
                    style={{
                      fontSize: 11.5,
                      fontWeight: isSelected ? 700 : 500,
                      color: isSelected ? "var(--text)" : "var(--text-muted)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {it.method ? it.label.replace(new RegExp(`^${it.method}\\s+`, "i"), "") : it.label}
                  </span>
                </div>
                {it.handler && (
                  <div style={{ display: "flex", gap: 3, flexShrink: 0 }}>
                    {it.effects.calls.length > 0 && (
                      <span title={`${it.effects.calls.length} outgoing calls`} style={{ color: "#6366f1", display: "inline-flex" }}>
                        <Zap size={11} />
                      </span>
                    )}
                    {(it.effects.reads.length > 0 || it.effects.writes.length > 0) && (
                      <span title="Database access" style={{ color: "#14b8a6", display: "inline-flex" }}>
                        <Database size={11} />
                      </span>
                    )}
                    {it.effects.publishes.length > 0 && (
                      <span title="Publishes events" style={{ color: "#a855f7", display: "inline-flex" }}>
                        <Send size={11} />
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );

  const detailPane = activeItem ? (
    <div className="section-card" style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      {/* Unified Trigger Header */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingBottom: 12, borderBottom: "1px solid var(--border)" }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              {activeItem.method ? (
                <span
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 800,
                    padding: "2px 6px",
                    borderRadius: 5,
                    background: `${methodColor(activeItem.method)}1f`,
                    color: methodColor(activeItem.method),
                  }}
                >
                  {activeItem.method}
                </span>
              ) : (
                <span className="badge indigo" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <TriggerKindIcon kind={activeItem.triggerKind} /> {activeItem.triggerKind.toUpperCase()}
                </span>
              )}
              <span className="mono" style={{ fontSize: 13, fontWeight: 700, color: "var(--text)", wordBreak: "break-word" }}>
                {activeItem.method ? activeItem.label.replace(new RegExp(`^${activeItem.method}\\s+`, "i"), "") : activeItem.label}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {!compact && activeItem.handler && (
              <div className="pill-group" style={{ display: "inline-flex" }}>
                <button
                  type="button"
                  className={`icon-btn ${viewMode === "timeline" ? "active" : ""}`}
                  style={{ fontSize: 11, padding: "3px 8px" }}
                  onClick={() => setViewMode("timeline")}
                  title="Connected vertical execution timeline"
                >
                  <ListTree size={12} /> Timeline
                </button>
                <button
                  type="button"
                  className={`icon-btn ${viewMode === "sequence" ? "active" : ""}`}
                  style={{ fontSize: 11, padding: "3px 8px" }}
                  onClick={() => setViewMode("sequence")}
                  title="Swimlane sequence diagram"
                >
                  <Workflow size={12} /> Sequence
                </button>
              </div>
            )}
            {activeItem.triggerKind === "http" && (
              <button
                type="button"
                className="icon-btn"
                style={{ fontSize: 11, padding: "3px 8px", border: "1px solid var(--border)" }}
                onClick={() => onNavigate(comp.id, { tab: "api", endpoint: activeItem.triggerId })}
                title="View API Contract"
              >
                API <ArrowUpRight size={11} />
              </button>
            )}
          </div>
        </div>

        {activeItem.subtitle && (
          <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: "var(--text-muted)" }}>
            {activeItem.subtitle}
          </p>
        )}

        {/* Compact 1-line "Touches" blast-radius strip (replaces redundant Dependencies card!) */}
        {touches.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 2 }}>
            <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-faint)" }}>
              Touches
            </span>
            {touches.map((t) => {
              const isSelected = highlightOwner === t.owner;
              const accent = t.kind === "call" ? "#6366f1" : t.kind === "data" ? "#14b8a6" : "#a855f7";
              return (
                <button
                  key={`${t.kind}:${t.owner}`}
                  type="button"
                  onClick={() => setHighlightOwner((cur) => (cur === t.owner ? null : t.owner))}
                  title={`Highlight ${t.owner} steps in timeline`}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "2px 7px",
                    borderRadius: 99,
                    border: `1px solid ${isSelected ? accent : `${accent}44`}`,
                    background: isSelected ? `${accent}28` : `${accent}12`,
                    color: "var(--text)",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  <span style={{ color: accent, display: "inline-flex" }}>
                    {t.kind === "call" ? <Zap size={10} /> : t.kind === "data" ? <Database size={10} /> : <Send size={10} />}
                  </span>
                  <span>{t.owner}</span>
                  <span style={{ color: "var(--text-faint)", fontWeight: 500 }}>· {t.count}</span>
                </button>
              );
            })}
            {highlightOwner && (
              <button
                type="button"
                onClick={() => setHighlightOwner(null)}
                style={{ background: "none", border: "none", color: "var(--text-faint)", fontSize: 11, cursor: "pointer", padding: "0 4px" }}
              >
                Clear
              </button>
            )}
          </div>
        )}

        {/* Quiet metadata footer: source citation */}
        {activeItem.handler?.cite_base && (
          <div className="mono" style={{ fontSize: 10.5, color: "var(--text-faint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {activeItem.handler.cite_base}
            {activeItem.handler.cites?.[0] && typeof activeItem.handler.cites[0] === "string" ? activeItem.handler.cites[0] : ""}
          </div>
        )}
      </div>

      {/* Connected Vertical Timeline OR Mini Sequence View */}
      {activeItem.handler ? (
        <>
          {!compact && viewMode === "sequence" ? (
            <MiniSequenceView
              compName={comp.slug}
              triggerLabel={activeItem.label}
              steps={activeItem.handler.steps}
              proceduresById={proceduresById}
              resolveTarget={resolveTarget}
              onNavigate={(id) => onNavigate(id)}
            />
          ) : (
            <div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 8,
                  fontSize: 10.5,
                  color: "var(--text-faint)",
                }}
              >
                <span style={{ fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <GitBranch size={11} /> Execution Spine
                </span>
                <span>Click any step for #id &amp; source</span>
              </div>
              <StepTreeView
                steps={activeItem.handler.steps}
                citeBase={activeItem.handler.cite_base}
                onNavigate={(id) => onNavigate(id)}
                diffByStepId={activeStepDiff}
                resolveTarget={resolveTarget}
                proceduresById={proceduresById}
                highlightTargetOwner={highlightOwner}
              />
            </div>
          )}

          {activeItem.handler.failures && activeItem.handler.failures.length > 0 && (
            <div style={{ paddingTop: 10, borderTop: "1px solid var(--border)" }}>
              <div className="section-title">Failure Modes ({activeItem.handler.failures.length})</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                {activeItem.handler.failures.map((f) => (
                  <div
                    key={f.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 8,
                      fontSize: 12,
                      padding: "5px 8px",
                      borderRadius: 6,
                      background: "var(--bg)",
                    }}
                  >
                    <span style={{ color: "var(--text-muted)" }}>{f.when}</span>
                    {f.return !== undefined && <span className="badge amber">HTTP {f.return}</span>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <div style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid var(--amber-border)", background: "var(--amber-soft)" }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: "var(--amber)", marginBottom: 4 }}>No Logic Modeled Yet</div>
          <p style={{ margin: 0, fontSize: 12, color: "var(--amber-ink)", lineHeight: 1.45 }}>
            Run <code className="mono">groundwork handlers scaffold {comp.id} --write</code> to scaffold <code className="mono">handlers/{activeItem.group}.yaml</code>.
          </p>
        </div>
      )}
    </div>
  ) : null;

  if (compact) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div className="section-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {filterBar}
          {triggerList}
        </div>
        {detailPane}
      </div>
    );
  }

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(260px, 320px) minmax(0, 1fr)",
        gap: 16,
        alignItems: "start",
      }}
    >
      <div
        className="section-card"
        style={{
          position: "sticky",
          top: 16,
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        {filterBar}
        {triggerList}
      </div>
      {detailPane}
    </div>
  );
}
