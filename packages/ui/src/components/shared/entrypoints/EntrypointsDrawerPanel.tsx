import {
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Database,
  Search,
  Send,
  Zap,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { EntityNavOptions } from "../../../router";
import type { LoadedComponent, SpacePayload } from "../../../types";
import { ExecutionSpine } from "./ExecutionSpine";
import {
  EntrypointEffectIcons,
  EntrypointFilterBar,
  type EntrypointEffectFilter,
  type EntrypointTypeFilter,
  matchesEffectFilter,
  matchesTypeFilter,
} from "./EffectBadges";
import { buildUnifiedEntrypoints, type EntrypointItem, verbClass } from "./model";

interface Props {
  comp: LoadedComponent;
  space?: SpacePayload;
  onNavigate: (id: string, opts?: EntityNavOptions) => void;
  onOpenFullExplorer: (entryKey?: string) => void;
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">;
}

/**
 * Linear-style List -> Drill-In Entrypoints panel for narrow 420px Map Inspector & Quick Peek drawers.
 * Zero nested scrollboxes, zero cramped curl/field tables — shows trigger list, drills into top-level
 * execution spine + Touches + 1-line contract signature with sibling `< >` navigation.
 */
export function EntrypointsDrawerPanel({
  comp,
  space,
  onNavigate,
  onOpenFullExplorer,
  diffByEntity,
}: Props) {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<EntrypointTypeFilter>("all");
  const [effectFilter, setEffectFilter] = useState<EntrypointEffectFilter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [highlightOwner, setHighlightOwner] = useState<string | null>(null);

  const data = useMemo(
    () => buildUnifiedEntrypoints(comp, space, diffByEntity),
    [comp, space, diffByEntity],
  );

  const mainItems = useMemo(
    () => data.items.filter((i) => !i.isProcedure && !i.triageDisposition),
    [data.items],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return mainItems.filter((it) => {
      if (!matchesTypeFilter(it, typeFilter)) return false;
      if (!matchesEffectFilter(it, effectFilter)) return false;
      if (!q) return true;
      return (
        it.signature.toLowerCase().includes(q) ||
        it.title.toLowerCase().includes(q) ||
        it.group.toLowerCase().includes(q) ||
        it.touches.some((t) => t.owner.toLowerCase().includes(q))
      );
    });
  }, [mainItems, query, typeFilter, effectFilter]);

  const grouped = useMemo(() => {
    const order: Record<string, number> = { realtime: 0, events: 1, jobs: 2, screens: 3, http: 4 };
    const map = new Map<string, { section: string; items: EntrypointItem[] }>();
    for (const it of filtered) {
      const k = `${it.section}:${it.group}`;
      const existing = map.get(k);
      if (existing) existing.items.push(it);
      else map.set(k, { section: it.section, items: [it] });
    }
    return [...map.entries()]
      .sort(([, a], [, b]) => {
        const d = (order[a.section] ?? 9) - (order[b.section] ?? 9);
        if (d !== 0) return d;
        return (a.items[0]?.group ?? "").localeCompare(b.items[0]?.group ?? "");
      })
      .map(([, val]) => ({ group: val.items[0]!.group, items: val.items }));
  }, [filtered]);

  const flatFiltered = useMemo(() => grouped.flatMap((g) => g.items), [grouped]);
  const activeItem = selectedKey ? data.items.find((i) => i.key === selectedKey) ?? null : null;

  // ── Drill-In Detail Level ──
  if (activeItem) {
    const idx = flatFiltered.findIndex((i) => i.key === activeItem.key);
    const goSibling = (delta: number) => {
      if (flatFiltered.length === 0) return;
      const next = (idx + delta + flatFiltered.length) % flatFiltered.length;
      setSelectedKey(flatFiltered[next]!.key);
      setHighlightOwner(null);
    };

    const reqParts: string[] = [];
    if (activeItem.richEndpoint?.requestBody) {
      reqParts.push(activeItem.richEndpoint.requestBody.schemaId ?? "JSON");
    }
    const respCodes = (activeItem.richEndpoint?.responses ?? []).map((r) => r.status).slice(0, 4);

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {/* Sticky Linear-style drill-in header */}
        <div className="ep-drawer-bar">
          <button
            type="button"
            className="icon-btn"
            style={{ fontSize: 11.5, padding: "3px 6px" }}
            onClick={() => {
              setSelectedKey(null);
              setHighlightOwner(null);
            }}
          >
            <ArrowLeft size={12} /> All ({mainItems.length})
          </button>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <button type="button" className="icon-btn" style={{ padding: 3 }} onClick={() => goSibling(-1)} title="Previous entrypoint">
              <ChevronLeft size={14} />
            </button>
            <button type="button" className="icon-btn" style={{ padding: 3 }} onClick={() => goSibling(1)} title="Next entrypoint">
              <ChevronRight size={14} />
            </button>
          </div>
        </div>

        {/* Trigger title & signature */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <span className={`ep-verb ${verbClass(activeItem.verb, activeItem.kind)}`}>{activeItem.verb}</span>
            <span className="mono" style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)", wordBreak: "break-word" }}>
              {activeItem.pathOrName}
            </span>
          </div>
          {activeItem.summary && (
            <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: "var(--text-muted)" }}>
              {activeItem.summary}
            </p>
          )}
          {(reqParts.length > 0 || respCodes.length > 0) && (
            <div className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>
              {reqParts.length > 0 ? `${reqParts.join(" · ")} → ` : ""}
              {respCodes.join(" · ")}
            </div>
          )}
        </div>

        {/* Compact Touches Strip */}
        {activeItem.touches.length > 0 && (
          <div className="ep-touches" style={{ marginTop: 0 }}>
            {activeItem.touches.map((t) => {
              const active = highlightOwner === t.owner;
              return (
                <button
                  key={`${t.kind}:${t.owner}`}
                  type="button"
                  className={`ep-touch-pill kind-${t.kind} ${active ? "active" : ""}`}
                  style={{ fontSize: 11, padding: "2px 8px" }}
                  onClick={() => setHighlightOwner((cur) => (cur === t.owner ? null : t.owner))}
                >
                  {t.kind === "call" ? (
                    <Zap size={10} color="var(--step-call)" />
                  ) : t.kind === "data" ? (
                    <Database size={10} color="var(--step-write)" />
                  ) : (
                    <Send size={10} color="var(--step-publish)" />
                  )}
                  <span>{t.owner}</span>
                  <span style={{ color: "var(--text-faint)" }}>
                    {t.kind === "data"
                      ? `${t.reads ? `R${t.reads}` : ""}${t.reads && t.writes ? " " : ""}${t.writes ? `W${t.writes}` : ""}`
                      : t.count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Top-level Execution Spine (procedures collapsed, max 8 rows) */}
        {activeItem.handler && activeItem.handler.steps.length > 0 ? (
          <div className="section-card" style={{ padding: "10px 10px 8px 6px" }}>
            <ExecutionSpine
              steps={activeItem.handler.steps}
              citeBase={activeItem.handler.cite_base}
              onNavigate={(id) => onNavigate(id)}
              resolveTarget={data.resolveTarget}
              proceduresById={data.proceduresById}
              highlightTargetOwner={highlightOwner}
              topLevelOnly
              maxRows={8}
            />
          </div>
        ) : (
          <div className="section-card" style={{ borderStyle: "dashed", fontSize: 12, color: "var(--text-muted)" }}>
            No execution logic modeled yet for this entrypoint.
          </div>
        )}

        <button
          type="button"
          className="primary-btn"
          style={{ width: "100%", justifyContent: "center" }}
          onClick={() => onOpenFullExplorer(activeItem.key)}
        >
          Open in Entrypoints Explorer <ArrowUpRight size={13} />
        </button>
      </div>
    );
  }

  // ── List Level (scrolls naturally inside the drawer body — zero nested scrollboxes!) ──
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span className={`badge ${data.modeledTriggerCount === data.triggerCount ? "emerald" : "indigo"}`} style={{ fontVariantNumeric: "tabular-nums" }}>
          {data.modeledTriggerCount}/{data.triggerCount} triggers modeled
        </span>
        <button
          type="button"
          className="icon-btn"
          style={{ fontSize: 11, padding: "2px 7px" }}
          onClick={() => onOpenFullExplorer()}
        >
          Full Explorer <ArrowUpRight size={11} />
        </button>
      </div>

      <div style={{ position: "relative" }}>
        <Search size={13} style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)", color: "var(--text-faint)" }} />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter endpoints, WS, tables…"
          className="search-input"
          style={{ width: "100%", height: 30, paddingLeft: 28, fontSize: 12 }}
        />
      </div>

      <EntrypointFilterBar
        items={mainItems}
        filteredCount={filtered.length}
        typeFilter={typeFilter}
        effectFilter={effectFilter}
        onTypeChange={setTypeFilter}
        onEffectChange={setEffectFilter}
        hasSearchQuery={query.trim().length > 0}
        onResetAll={() => {
          setTypeFilter("all");
          setEffectFilter("all");
          setQuery("");
        }}
        showEffects
      />

      {grouped.length === 0 && (
        <div style={{ fontSize: 12, color: "var(--text-faint)", padding: "8px 4px" }}>
          No matching entrypoints.
        </div>
      )}

      {grouped.map((g) => (
        <div key={g.group} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <div className="ep-rail-group-hdr">
            <span>{g.group}</span>
            <span>{g.items.length}</span>
          </div>
          {g.items.map((it) => (
            <button
              key={it.key}
              type="button"
              className="ep-rail-item"
              onClick={() => setSelectedKey(it.key)}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, flex: 1 }}>
                <span className={`ep-verb ${verbClass(it.verb, it.kind)}`}>{it.verb}</span>
                <span
                  className="mono"
                  style={{
                    fontSize: 11.5,
                    fontWeight: 500,
                    color: "var(--text)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {it.pathOrName}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                <EntrypointEffectIcons item={it} showUnmodeled />
                <ChevronRight size={12} color="var(--text-faint)" />
              </div>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
