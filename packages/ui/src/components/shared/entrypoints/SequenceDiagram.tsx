import { useMemo } from "react";
import type { HandlerDef, HandlerStep } from "../../../types";
import type { EntrypointKind, ResolvedTarget } from "./model";

interface SeqEvent {
  readonly ordinal: string;
  readonly targetOwner: string;
  readonly targetKind: "call" | "data" | "event" | "return";
  readonly targetId?: string;
  readonly label: string;
  readonly colorVar: string;
  readonly isReturn?: boolean;
  readonly frame?: { readonly kind: "alt" | "else" | "loop" | "par"; readonly label: string };
}

function buildSequenceEvents(
  steps: readonly HandlerStep[],
  triggerKind: EntrypointKind,
  proceduresById: ReadonlyMap<string, HandlerDef>,
  resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget,
): SeqEvent[] {
  const out: SeqEvent[] = [];

  const walk = (
    list: readonly HandlerStep[],
    prefix: string,
    callStack: Set<string>,
    frame?: SeqEvent["frame"],
  ) => {
    list.forEach((s, idx) => {
      const ord = `${prefix}${idx + 1}`;
      if (s.call) {
        const r = resolveTarget(s.call, "call");
        out.push({
          ordinal: ord,
          targetOwner: r.owner,
          targetKind: "call",
          targetId: s.call,
          label: r.label,
          colorVar: "var(--step-call)",
          frame,
        });
      } else if (s.write) {
        const owner = (s.to ?? s.write).replace(/^(store|schema):/, "").split("/")[0]!;
        const tbl = s.write.split("/").pop() ?? s.write;
        out.push({
          ordinal: ord,
          targetOwner: owner,
          targetKind: "data",
          targetId: s.to ?? s.write,
          label: `WRITE ${tbl}`,
          colorVar: "var(--step-write)",
          frame,
        });
      } else if (s.read) {
        const owner = (s.from ?? s.read).replace(/^(store|schema):/, "").split("/")[0]!;
        const tbl = s.read.split("/").pop() ?? s.read;
        out.push({
          ordinal: ord,
          targetOwner: owner,
          targetKind: "data",
          targetId: s.from ?? s.read,
          label: `READ ${tbl}`,
          colorVar: "var(--step-read)",
          frame,
        });
      } else if (s.publish) {
        const r = resolveTarget(s.publish, "publish");
        out.push({
          ordinal: ord,
          targetOwner: r.owner,
          targetKind: "event",
          targetId: s.publish,
          label: `PUB ${r.label}`,
          colorVar: "var(--step-publish)",
          frame,
        });
      } else if (s.run && !callStack.has(s.run)) {
        const proc = proceduresById.get(s.run);
        if (proc) {
          const nextStack = new Set(callStack);
          nextStack.add(s.run);
          walk(proc.steps, `${ord}.`, nextStack, frame);
        }
      } else if (s.return !== undefined) {
        const retLabel =
          triggerKind === "http"
            ? `HTTP ${s.return}`
            : triggerKind === "subscription"
              ? `ACK (${s.return})`
              : `${s.return}`;
        const code = Number(s.return);
        out.push({
          ordinal: ord,
          targetOwner: "__trigger__",
          targetKind: "return",
          label: retLabel,
          colorVar: code >= 400 ? "var(--step-fail)" : "var(--step-return)",
          isReturn: true,
          frame,
        });
      }

      if (s.then && s.then.length > 0) {
        walk(s.then, `${ord}.`, callStack, { kind: "alt", label: `if ${s.if ?? "condition"}` });
      }
      if (s.else && s.else.length > 0) {
        walk(s.else, `${ord}.`, callStack, { kind: "else", label: "else" });
      }
      if (s.steps && s.steps.length > 0) {
        walk(s.steps, `${ord}.`, callStack, s.each ? { kind: "loop", label: `each ${s.each}` } : frame);
      }
      if (s.try && s.try.length > 0) walk(s.try, `${ord}.`, callStack, frame);
      if (s.catch && s.catch.length > 0) walk(s.catch, `${ord}.`, callStack, { kind: "else", label: "catch" });
      if (s.parallel) {
        s.parallel.forEach((lane, lIdx) =>
          walk(lane.steps, `${ord}.${lIdx + 1}.`, callStack, { kind: "par", label: `par ${lane.lane ?? lIdx + 1}` }),
        );
      }
    });
  };

  walk(steps, "", new Set());
  return out;
}

export function SequenceDiagram({
  compName,
  triggerLabel,
  triggerKind,
  steps,
  proceduresById,
  resolveTarget,
  onNavigate,
}: {
  compName: string;
  triggerLabel: string;
  triggerKind: EntrypointKind;
  steps: readonly HandlerStep[];
  proceduresById: ReadonlyMap<string, HandlerDef>;
  resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget;
  onNavigate: (id: string) => void;
}) {
  const events = useMemo(
    () => buildSequenceEvents(steps, triggerKind, proceduresById, resolveTarget),
    [steps, triggerKind, proceduresById, resolveTarget],
  );

  const downstreamLanes = useMemo(() => {
    const map = new Map<string, SeqEvent["targetKind"]>();
    for (const e of events) {
      if (e.targetOwner !== "__trigger__" && !map.has(e.targetOwner)) {
        map.set(e.targetOwner, e.targetKind);
      }
    }
    return [...map.entries()].map(([name, kind]) => ({ name, kind }));
  }, [events]);

  const lanes = [
    { name: "Trigger", kind: "trigger" as const },
    { name: compName, kind: "self" as const },
    ...downstreamLanes,
  ];

  const colW = Math.max(170, Math.min(220, Math.floor(820 / Math.max(lanes.length, 2))));
  const padX = 20;
  const headerH = 48;
  const rowH = 46;
  const svgW = Math.max(520, lanes.length * colW + padX * 2);
  const svgH = headerH + Math.max(2, events.length + 1) * rowH + 28;
  const laneX = (idx: number) => padX + idx * colW + colW / 2;

  const laneStyle = (kind: string) => {
    if (kind === "self") return { fill: "var(--accent-soft)", stroke: "var(--accent)" };
    if (kind === "trigger") return { fill: "var(--emerald-soft)", stroke: "var(--emerald)" };
    if (kind === "data") return { fill: "var(--teal-soft)", stroke: "var(--teal)" };
    if (kind === "event") return { fill: "var(--violet-soft)", stroke: "var(--violet)" };
    return { fill: "var(--bg)", stroke: "var(--border-strong)" };
  };

  return (
    <div style={{ overflowX: "auto", padding: "4px 0" }}>
      <svg width={svgW} height={svgH} style={{ display: "block", minWidth: "100%" }}>
        <defs>
          <marker id="ep-seq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor" />
          </marker>
        </defs>

        {/* Lifelines & Headers */}
        {lanes.map((lane, idx) => {
          const cx = laneX(idx);
          const st = laneStyle(lane.kind);
          return (
            <g key={lane.name}>
              <line
                x1={cx}
                y1={headerH}
                x2={cx}
                y2={svgH - 12}
                stroke="var(--border-strong)"
                strokeDasharray="4 4"
                strokeWidth={1.5}
              />
              {/* Activation bar on service's own lifeline */}
              {lane.kind === "self" && (
                <rect
                  x={cx - 4}
                  y={headerH + 20}
                  width={8}
                  height={Math.max(40, (events.length + 1) * rowH - 12)}
                  rx={3}
                  fill="var(--accent-soft)"
                  stroke="var(--accent)"
                  strokeWidth={1}
                />
              )}
              <rect
                x={cx - 74}
                y={8}
                width={148}
                height={32}
                rx={8}
                fill={st.fill}
                stroke={st.stroke}
                strokeWidth={1.25}
              />
              <text
                x={cx}
                y={24}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11.5}
                fontWeight={700}
                fill="var(--text)"
              >
                {lane.name.length > 19 ? `${lane.name.slice(0, 18)}…` : lane.name}
              </text>
            </g>
          );
        })}

        {/* Trigger -> Service */}
        <g style={{ color: "var(--emerald)" }}>
          <line
            x1={laneX(0)}
            y1={headerH + 26}
            x2={laneX(1) - 8}
            y2={headerH + 26}
            stroke="var(--emerald)"
            strokeWidth={2}
            markerEnd="url(#ep-seq-arrow)"
          />
          <text
            x={(laneX(0) + laneX(1)) / 2}
            y={headerH + 15}
            textAnchor="middle"
            fontSize={10.5}
            fontWeight={700}
            fill="var(--emerald)"
            className="mono"
          >
            {triggerLabel.length > 26 ? `${triggerLabel.slice(0, 25)}…` : triggerLabel}
          </text>
        </g>

        {/* Sequence arrows */}
        {events.map((ev, i) => {
          const y = headerH + (i + 1) * rowH + 26;
          const fromX = laneX(1);
          const toIdx = ev.isReturn ? 0 : lanes.findIndex((l) => l.name === ev.targetOwner);
          const toX = laneX(toIdx >= 0 ? toIdx : 1);
          const dir = toX >= fromX ? 1 : -1;
          const midX = (fromX + toX) / 2;
          return (
            <g
              key={`${ev.ordinal}-${ev.label}-${i}`}
              style={{ color: ev.colorVar, cursor: ev.targetId ? "pointer" : "default" }}
              onClick={() => ev.targetId && onNavigate(ev.targetId)}
            >
              {ev.frame && (
                <text
                  x={Math.min(fromX, toX) + 8}
                  y={y - 21}
                  fontSize={9.5}
                  fontWeight={700}
                  fill="var(--text-faint)"
                  className="mono"
                >
                  [{ev.frame.kind}] {ev.frame.label}
                </text>
              )}
              <line
                x1={fromX + dir * 4}
                y1={y}
                x2={toX - dir * 7}
                y2={y}
                stroke={ev.colorVar}
                strokeWidth={1.8}
                strokeDasharray={ev.isReturn ? "5 4" : undefined}
                markerEnd="url(#ep-seq-arrow)"
              />
              <text
                x={midX}
                y={y - 9}
                textAnchor="middle"
                fontSize={10.5}
                fontWeight={600}
                fill={ev.colorVar}
                className="mono"
              >
                {`${ev.ordinal}. ${ev.label.length > 34 ? `${ev.label.slice(0, 33)}…` : ev.label}`}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
