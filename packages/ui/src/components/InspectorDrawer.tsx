import { ArrowUpRight, ExternalLink, GitBranch, GitFork, Layers, Package, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { EntityNavOptions } from "../router";
import type { HandlerDef, SpacePayload } from "../types";
import { computeSystemGrouping } from "../utils/mapGrouping";
import { getComponentRichEndpoints, getStoreTables } from "../utils/spaceLookup";
import { buildRichEndpoints } from "./shared/ApiReferenceView";
import { DrawerEndpointExplorer, DrawerTableExplorer } from "./shared/DrawerExplorers";
import { EntityLink } from "./shared/EntityLink";
import { EntrypointsDrawerPanel } from "./shared/entrypoints/EntrypointsDrawerPanel";

interface Props {
  space: SpacePayload;
  selectedId: string | null;
  onClose: () => void;
  onSelect: (id: string) => void;
  onOpenFullView: (entityId: string, opts?: string | EntityNavOptions) => void;
}

export function InspectorDrawer({ space, selectedId, onClose, onSelect, onOpenFullView }: Props) {
  const [tab, setTab] = useState<"overview" | "contracts" | "flows">("overview");

  const sys = useMemo(() => space.systems.find((s) => s.id === selectedId), [space, selectedId]);
  const compMatch = useMemo(() => {
    for (const s of space.systems) {
      const c = s.components.find((x) => x.id === selectedId);
      if (c) return { sys: s, comp: c };
    }
    return null;
  }, [space, selectedId]);
  const comp = compMatch?.comp;
  const store = useMemo(
    () => [...space.systems.flatMap((s) => s.stores), ...space.unassigned_stores].find((s) => s.id === selectedId),
    [space, selectedId],
  );
  const topic = useMemo(
    () => [...space.systems.flatMap((s) => s.topics), ...space.unassigned_topics].find((t) => t.id === selectedId),
    [space, selectedId],
  );
  const ext = useMemo(() => space.externals.find((e) => e.id === selectedId), [space, selectedId]);

  const endpointSummary = useMemo(() => {
    if (compMatch) {
      return getComponentRichEndpoints(space, compMatch.sys, compMatch.comp);
    }
    const stubIfaces = sys?.stub_contracts?.interfaces ?? ext?.contracts.interfaces ?? [];
    if (stubIfaces.length === 0) return null;
    const all = buildRichEndpoints(stubIfaces);
    const map = new Map<string, typeof all>();
    for (const ep of all) {
      const arr = map.get(ep.group) ?? [];
      arr.push(ep);
      map.set(ep.group, arr);
    }
    return {
      all,
      business: all,
      triagedCount: 0,
      displayCount: all.length,
      groups: [...map.entries()].map(([name, endpoints]) => ({ name, endpoints })),
    };
  }, [space, compMatch, sys, ext]);

  const storeTables = useMemo(() => (store ? getStoreTables(space, store) : []), [space, store]);
  const allFlows: HandlerDef[] = useMemo(
    () => (comp ? [...comp.handlers.handlers, ...(comp.handlers.procedures ?? [])] : []),
    [comp],
  );

  const hasContractsTab = Boolean((endpointSummary && endpointSummary.all.length > 0) || store || topic);
  const triggerCount = useMemo(() => {
    if (!comp) return 0;
    const eps = (comp.contracts.interfaces ?? []).reduce((n, i) => n + i.entries.length, 0);
    const subs = comp.contracts.subscriptions?.length ?? 0;
    const jobs = comp.contracts.jobs?.length ?? 0;
    const scrs = comp.screens.screens?.length ?? 0;
    return eps + subs + jobs + scrs;
  }, [comp]);
  const hasLogicTab = Boolean(comp && (allFlows.length > 0 || triggerCount > 0));

  useEffect(() => {
    if (tab === "contracts" && !hasContractsTab) setTab("overview");
    if (tab === "flows" && !hasLogicTab) setTab("overview");
  }, [selectedId, hasContractsTab, hasLogicTab, tab]);

  if (!selectedId) return null;

  // Dedicated Edge Inspector when clicking any arrow or `( N )` count pill on the System Map!
  if (selectedId.startsWith("edge:")) {
    const [fromId = "", toId = "", kind = "call"] = selectedId.slice(5).split("|");
    const domainSystemsById = new Map<string, Set<string>>();
    for (const s of space.systems) {
      const dom = s.system.domain ?? "domain:general";
      let set = domainSystemsById.get(dom);
      if (!set) {
        set = new Set();
        domainSystemsById.set(dom, set);
      }
      set.add(s.id);
    }
    const matchesSide = (entityId: string, sysId: string | undefined, targetId: string) =>
      entityId === targetId ||
      sysId === targetId ||
      (targetId.startsWith("domain:") && Boolean(sysId && domainSystemsById.get(targetId)?.has(sysId)));
    const isBundle = kind === "bundle";
    const matchingEdges = space.edges.filter((e) =>
      isBundle
        ? (matchesSide(e.from, e.from_system, fromId) && matchesSide(e.to, e.to_system, toId)) ||
          (matchesSide(e.from, e.from_system, toId) && matchesSide(e.to, e.to_system, fromId))
        : e.kind === kind && matchesSide(e.from, e.from_system, fromId) && matchesSide(e.to, e.to_system, toId),
    );
    const callerScannerGaps = space.gaps.filter((g) => g.kind === "scanner_gap" && g.entity_id === fromId);
    const unmodeledGaps = space.gaps.filter(
      (g) => g.kind === "unmodeled_connection" && g.entity_id === fromId && g.detail.includes(`-> ${toId}:`),
    );

    const findTargetComp = () => {
      for (const s of space.systems) {
        const c = s.components.find((x) => x.id === toId);
        if (c) return { sys: s, comp: c };
      }
      return null;
    };
    const targetCompMatch = findTargetComp();
    const targetEpSummary = targetCompMatch
      ? getComponentRichEndpoints(space, targetCompMatch.sys, targetCompMatch.comp)
      : null;

    return (
      <aside className="inspector">
        <div className="inspector-header">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4, flexWrap: "wrap" }}>
              <span className="badge indigo">{isBundle ? "grouped" : kind}</span>
              {matchingEdges.length > 0 && <span className="badge">{matchingEdges.length} modeled</span>}
              {unmodeledGaps.length > 0 && <span className="badge rose">{unmodeledGaps.length} unmodeled</span>}
            </div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>Connection Details</div>
          </div>
          <button className="icon-btn" onClick={onClose} title="Close inspector">
            <X size={16} />
          </button>
        </div>

        <div className="inspector-body">
          <div className="section-card">
            <div className="section-title">Endpoints</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 11.5, color: "var(--text-faint)" }}>From</span>
                <EntityLink id={fromId} variant="neutral" onOpen={(id) => onSelect(id)} />
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 11.5, color: "var(--text-faint)" }}>To</span>
                <EntityLink id={toId} variant="neutral" onOpen={(id) => onSelect(id)} />
              </div>
            </div>
          </div>

          {matchingEdges.length > 0 && (
            <div className="section-card">
              <div className="section-title">Modeled {isBundle ? "connections" : `${kind}s`} ({matchingEdges.length})</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {matchingEdges.map((e, idx) => (
                  <div
                    key={`m:${e.via}:${idx}`}
                    style={{
                      padding: "8px 10px",
                      border: "1px solid var(--border)",
                      borderRadius: 8,
                      background: "var(--bg)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 5,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span className="badge">{e.kind}</span>
                      {e.label && e.label !== e.kind && (
                        <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>{e.label}</span>
                      )}
                    </div>
                    <EntityLink id={e.via} onOpen={(id) => onOpenFullView(id)} />
                    {e.source_handler && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--text-faint)" }}>
                        <span>from</span>
                        <EntityLink id={e.source_handler} variant="neutral" onOpen={(id) => onOpenFullView(id)} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {unmodeledGaps.length > 0 && (
            <div className="section-card" style={{ borderColor: "var(--amber-border)", background: "var(--amber-soft)" }}>
              <div className="section-title" style={{ color: "var(--amber)" }}>Unmodeled Connections ({unmodeledGaps.length})</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 340, overflowY: "auto" }}>
                {unmodeledGaps.map((g, idx) => (
                  <div key={`ug:${idx}`} style={{ fontSize: 11.5, color: "var(--amber-ink)", lineHeight: 1.45 }}>
                    {g.detail}
                  </div>
                ))}
              </div>
            </div>
          )}

          {callerScannerGaps.length > 0 && (
            <div className="section-card" style={{ borderColor: "var(--amber-border)", background: "var(--amber-soft)" }}>
              <div className="section-title" style={{ color: "var(--amber)" }}>Scanner Trust Warning ({callerScannerGaps.length})</div>
              {callerScannerGaps.map((g, i) => (
                <div key={i} style={{ fontSize: 12, color: "var(--amber-ink)", lineHeight: 1.45, marginBottom: i < callerScannerGaps.length - 1 ? 6 : 0 }}>
                  {g.detail}
                </div>
              ))}
            </div>
          )}

          {targetCompMatch && targetEpSummary && targetEpSummary.displayCount > matchingEdges.length && kind === "call" && (
            <div className="section-card" style={{ borderLeft: "3px solid var(--accent)" }}>
              <div className="section-title">API Surface Coverage</div>
              <p style={{ margin: "0 0 10px 0", fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
                Showing <strong style={{ color: "var(--text)" }}>{matchingEdges.length} modeled</strong> calls from{" "}
                <code className="mono">{fromId}</code>.{" "}
                <strong style={{ color: "var(--text)" }}>{targetCompMatch.comp.component.name}</strong> exposes{" "}
                <strong style={{ color: "var(--text)" }}>{targetEpSummary.displayCount} total API endpoints</strong>.
              </p>
              <button
                type="button"
                className="secondary-btn"
                style={{ width: "100%", justifyContent: "center", fontSize: 12 }}
                onClick={() => onOpenFullView(targetCompMatch.comp.id, { tab: "api" })}
              >
                Browse all {targetEpSummary.displayCount} API endpoints <ArrowUpRight size={13} />
              </button>
            </div>
          )}
        </div>
      </aside>
    );
  }

  // Dedicated Domain Inspector when selecting a Domain card or container header on the System Map
  if (selectedId.startsWith("domain:")) {
    const domSystems = space.systems.filter((s) => (s.system.domain ?? "domain:general") === selectedId);
    const domSysIds = new Set(domSystems.map((s) => s.id));
    const domTitle = selectedId
      .replace(/^domain:/, "")
      .split(/[-_]+/)
      .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : ""))
      .join(" ");
    const totalComps = domSystems.reduce((sum, s) => sum + s.components.length, 0);
    const totalData = domSystems.reduce((sum, s) => sum + s.stores.length + s.topics.length, 0);

    const rollUp = (dir: "out" | "in") => {
      const map = new Map<string, { id: string; kind: string; count: number }>();
      for (const e of space.edges) {
        const fromInDom = Boolean(e.from_system && domSysIds.has(e.from_system));
        const toInDom = Boolean(e.to_system && domSysIds.has(e.to_system));
        if (dir === "out" && fromInDom && !toInDom) {
          const target = e.to_system ?? e.to;
          const k = `${target}|${e.kind}`;
          const cur = map.get(k);
          if (cur) cur.count += 1;
          else map.set(k, { id: target, kind: e.kind, count: 1 });
        } else if (dir === "in" && toInDom && !fromInDom) {
          const source = e.from_system ?? e.from;
          const k = `${source}|${e.kind}`;
          const cur = map.get(k);
          if (cur) cur.count += 1;
          else map.set(k, { id: source, kind: e.kind, count: 1 });
        }
      }
      return [...map.values()];
    };
    const outEdges = rollUp("out");
    const inEdges = rollUp("in");

    return (
      <aside className="inspector">
        <div className="inspector-header">
          <div>
            <div className="mono" style={{ color: "var(--accent)", marginBottom: 3 }}>{selectedId}</div>
            <div style={{ fontWeight: 700, fontSize: 16 }}>{domTitle}</div>
          </div>
          <button className="icon-btn" onClick={onClose} title="Close inspector">
            <X size={16} />
          </button>
        </div>

        <div className="inspector-body">
          <div className="section-card">
            <div className="section-title">Domain Overview</div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <span className="badge indigo">{domSystems.length} {domSystems.length === 1 ? "system" : "systems"}</span>
              <span className="badge">{totalComps} {totalComps === 1 ? "component" : "components"}</span>
              {totalData > 0 && <span className="badge teal">{totalData} data</span>}
            </div>
          </div>

          <div className="section-card">
            <div className="section-title">Systems ({domSystems.length})</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {domSystems.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="secondary-btn"
                  style={{ justifyContent: "space-between", width: "100%", textAlign: "left", padding: "7px 10px" }}
                  onClick={() => onSelect(s.id)}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <Layers size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.system.name}</span>
                  </span>
                  <span style={{ fontSize: 11, color: "var(--text-faint)", flexShrink: 0 }}>
                    {s.components.length} comp
                  </span>
                </button>
              ))}
            </div>
          </div>

          {outEdges.length > 0 && (
            <div className="section-card">
              <div className="section-title">Cross-Domain Outgoing ({outEdges.length})</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {outEdges.map((e) => (
                  <div key={`do:${e.id}:${e.kind}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <EntityLink
                      id={e.id}
                      variant="neutral"
                      onOpen={(id) => (id.startsWith("endpoint:") ? onOpenFullView(id) : onSelect(id))}
                    />
                    <span className="badge">{e.kind} ×{e.count}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {inEdges.length > 0 && (
            <div className="section-card">
              <div className="section-title">Cross-Domain Incoming ({inEdges.length})</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {inEdges.map((e) => (
                  <div key={`di:${e.id}:${e.kind}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <EntityLink id={e.id} variant="neutral" onOpen={(id) => onSelect(id)} />
                    <span className="badge">{e.kind} ×{e.count}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </aside>
    );
  }

  // Dedicated Service Group (conceptual unit) Inspector
  if (selectedId.startsWith("unit:")) {
    let matchedUnit: { name: string; reason: string; componentIds: readonly string[]; docked: readonly { id: string; title: string; kind: string }[] } | null = null;
    let unitSys: SpacePayload["systems"][number] | null = null;
    for (const s of space.systems) {
      const grp = computeSystemGrouping(s, space.edges);
      const found = grp.units.find((u) => u.id === selectedId);
      if (found) {
        matchedUnit = found;
        unitSys = s;
        break;
      }
    }
    if (matchedUnit && unitSys) {
      const memberSet = new Set(matchedUnit.componentIds);
      const members = unitSys.components.filter((c) => memberSet.has(c.id));
      const rollUpUnit = (dir: "out" | "in") => {
        const map = new Map<string, { id: string; kind: string; count: number }>();
        for (const e of space.edges) {
          const fromIn = memberSet.has(e.from);
          const toIn = memberSet.has(e.to);
          if (dir === "out" && fromIn && !toIn) {
            const k = `${e.to}|${e.kind}`;
            const cur = map.get(k);
            if (cur) cur.count += 1;
            else map.set(k, { id: e.to, kind: e.kind, count: 1 });
          } else if (dir === "in" && toIn && !fromIn) {
            const k = `${e.from}|${e.kind}`;
            const cur = map.get(k);
            if (cur) cur.count += 1;
            else map.set(k, { id: e.from, kind: e.kind, count: 1 });
          }
        }
        return [...map.values()];
      };
      const outEdges = rollUpUnit("out");
      const inEdges = rollUpUnit("in");

      return (
        <aside className="inspector">
          <div className="inspector-header">
            <div>
              <div className="mono" style={{ color: "var(--accent)", marginBottom: 3 }}>service group</div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>{matchedUnit.name}</div>
            </div>
            <button className="icon-btn" onClick={onClose} title="Close inspector">
              <X size={16} />
            </button>
          </div>
          <div className="inspector-body">
            <div className="section-card">
              <div className="section-title">Group Members ({members.length})</div>
              <p style={{ margin: "0 0 10px 0", fontSize: 12, color: "var(--text-muted)" }}>
                {matchedUnit.reason === "shared_store"
                  ? "Automatically grouped via shared captive data store."
                  : "Explicitly grouped components."}
              </p>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {members.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className="secondary-btn"
                    style={{ justifyContent: "space-between", width: "100%", textAlign: "left", padding: "7px 10px" }}
                    onClick={() => onOpenFullView(m.id)}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <Package size={13} color="var(--accent)" style={{ flexShrink: 0 }} />
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.component.name}</span>
                    </span>
                    <ArrowUpRight size={13} style={{ flexShrink: 0 }} />
                  </button>
                ))}
              </div>
            </div>
            {outEdges.length > 0 && (
              <div className="section-card">
                <div className="section-title">Outgoing ({outEdges.length})</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {outEdges.map((e) => (
                    <div key={`uo:${e.id}:${e.kind}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <EntityLink id={e.id} variant="neutral" onOpen={(id) => onSelect(id)} />
                      <span className="badge">{e.kind} ×{e.count}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {inEdges.length > 0 && (
              <div className="section-card">
                <div className="section-title">Incoming ({inEdges.length})</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {inEdges.map((e) => (
                    <div key={`ui:${e.id}:${e.kind}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <EntityLink id={e.id} variant="neutral" onOpen={(id) => onSelect(id)} />
                      <span className="badge">{e.kind} ×{e.count}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      );
    }
  }

  const title =
    sys?.system.name ??
    comp?.component.name ??
    store?.name ??
    topic?.name ??
    ext?.external.name ??
    selectedId;

  const fullViewLabel = store
    ? "Open Full Database View"
    : topic
      ? "Open Full Queue View"
      : comp
        ? comp.component.kind === "module"
          ? "Open Full Module View"
          : comp.component.kind === "app"
            ? "Open Full App View"
            : "Open Full Service View"
        : ext
          ? "Open Provider View"
          : "Open Full System View";

  const dedupeEdges = (list: typeof space.edges, field: "to" | "from") => {
    const map = new Map<string, { id: string; kind: string; count: number }>();
    for (const e of list) {
      const target = e[field];
      if (target === selectedId) continue;
      if (sys && field === "from" && e.from_system === sys.id) continue;
      if (sys && field === "to" && e.to_system === sys.id) continue;
      const k = `${target}|${e.kind}`;
      const cur = map.get(k);
      if (cur) cur.count += 1;
      else map.set(k, { id: target, kind: e.kind, count: 1 });
    }
    return [...map.values()];
  };

  const outgoing = dedupeEdges(
    space.edges.filter((e) => e.from === selectedId || e.from_system === selectedId),
    "to",
  );
  const incoming = dedupeEdges(
    space.edges.filter((e) => e.to === selectedId || e.to_system === selectedId),
    "from",
  );
  const entityGaps = space.gaps.filter((g) => g.entity_id === selectedId || g.entity_id.startsWith(`${selectedId}/`));
  const compComplete = space.completeness.components.find((c) => c.component_id === selectedId);

  return (
    <aside className="inspector">
      <div className="inspector-header">
        <div>
          <div style={{ fontWeight: 700, fontSize: 16 }} title={selectedId}>{title}</div>
        </div>
        <button className="icon-btn" onClick={onClose} title="Close inspector">
          <X size={16} />
        </button>
      </div>

      {/* Prominent one-click jump to Full Service / Database / Queue View */}
      <div style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)", background: "var(--surface)", display: "flex", gap: 8 }}>
        <button
          className="primary-btn"
          style={{ flex: 1, justifyContent: "center" }}
          onClick={() => onOpenFullView(selectedId)}
        >
          {fullViewLabel} <ArrowUpRight size={14} />
        </button>
        {store && (
          <button
            className="secondary-btn"
            style={{ padding: "7px 10px", fontSize: 12, flexShrink: 0 }}
            onClick={() => onOpenFullView(store.id, { dbview: "er" })}
            title="Open Entity Relationship Diagram"
          >
            <GitFork size={13} /> ER
          </button>
        )}
      </div>

      <div className="inspector-tabs">
        <button className={`icon-btn ${tab === "overview" ? "active" : ""}`} onClick={() => setTab("overview")}>
          Overview
        </button>
        {!comp && hasContractsTab && (
          <button className={`icon-btn ${tab === "contracts" ? "active" : ""}`} onClick={() => setTab("contracts")}>
            {store
              ? `Tables (${storeTables.length})`
              : topic
                ? `Messages (${topic.messages?.length ?? 0})`
                : `Contracts (${endpointSummary?.displayCount ?? 0})`}
          </button>
        )}
        {comp && (hasLogicTab || hasContractsTab) && (
          <button className={`icon-btn ${tab === "flows" ? "active" : ""}`} onClick={() => setTab("flows")}>
            <GitBranch size={13} /> Entrypoints ({Math.max(endpointSummary?.displayCount ?? 0, triggerCount)})
          </button>
        )}
      </div>

      <div className="inspector-body">
        {tab === "overview" && (
          <>
            <div className="section-card">
              <div className="section-title">Summary</div>
              <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)", lineHeight: 1.5 }}>
                {sys?.system.purpose ?? comp?.component.does ?? store?.notes ?? ext?.external.summary ?? "No description recorded."}
              </p>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
                {comp?.component.tech && <span className="badge">{comp.component.tech}</span>}
                {sys?.system.team && <span className="badge">{sys.system.team}</span>}
                {sys && !sys.system.mapped && <span className="badge amber">External / unmapped system</span>}
                {store && <span className="badge teal">{storeTables.length} {storeTables.length === 1 ? "table" : "tables"}</span>}
                {store && store.owner === "unknown" && <span className="badge amber">owner: unknown</span>}
                {store && store.owner !== "unknown" && (
                  <EntityLink id={store.owner} label={`owner: ${store.owner}`} variant="neutral" onOpen={(id) => onOpenFullView(id)} />
                )}
                {topic && topic.owner === "unknown" && <span className="badge amber">owner: unknown</span>}
                {topic && topic.owner !== "unknown" && (
                  <EntityLink id={topic.owner} label={`owner: ${topic.owner}`} variant="neutral" onOpen={(id) => onOpenFullView(id)} />
                )}
              </div>
              {ext?.external.doc_root && (
                <div style={{ marginTop: 10 }}>
                  <a href={ext.external.doc_root} target="_blank" rel="noreferrer" className="entity-link neutral">
                    External API Docs <ExternalLink size={12} />
                  </a>
                </div>
              )}
            </div>

            {endpointSummary && endpointSummary.groups.length > 0 && (
              <div className="section-card">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                  <div className="section-title" style={{ margin: 0 }}>
                    APIs ({endpointSummary.displayCount})
                  </div>
                  <button
                    type="button"
                    className="entity-link"
                    style={{ fontSize: 11, padding: "2px 7px" }}
                    onClick={() => setTab(comp ? "flows" : "contracts")}
                  >
                    Browse all →
                  </button>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {endpointSummary.groups.map((g) => (
                    <button
                      key={g.name}
                      type="button"
                      className="entity-link neutral"
                      style={{ fontSize: 11.5, padding: "3px 8px" }}
                      onClick={() =>
                        onOpenFullView(selectedId, {
                          tab: comp ? "entrypoints" : undefined,
                          endpoint: g.endpoints[0]?.key,
                        })
                      }
                      title={`Jump directly to ${g.name} endpoints (${g.endpoints.length})`}
                    >
                      {g.name} <span style={{ opacity: 0.65 }}>({g.endpoints.length})</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {store && storeTables.length > 0 && (
              <div className="section-card">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                  <div className="section-title" style={{ margin: 0 }}>
                    Tables ({storeTables.length})
                  </div>
                  <button
                    type="button"
                    className="entity-link"
                    style={{ fontSize: 11, padding: "2px 7px" }}
                    onClick={() => setTab("contracts")}
                  >
                    Filter tables →
                  </button>
                </div>
                <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                  {storeTables.slice(0, 14).map((t) => (
                    <button
                      key={t.name}
                      type="button"
                      className="entity-link neutral mono"
                      style={{ fontSize: 11, padding: "2px 7px" }}
                      onClick={() => onOpenFullView(store.id, { table: t.name })}
                      title={`Open table "${t.name}" (${t.columns.length} columns)`}
                    >
                      {t.name}
                    </button>
                  ))}
                  {storeTables.length > 14 && (
                    <button
                      type="button"
                      className="entity-link"
                      style={{ fontSize: 11, padding: "2px 7px" }}
                      onClick={() => setTab("contracts")}
                    >
                      +{storeTables.length - 14} more
                    </button>
                  )}
                </div>
              </div>
            )}

            {sys && (sys.components.length > 0 || sys.stores.length > 0 || sys.topics.length > 0) && (
              <div className="section-card">
                <div className="section-title">
                  Inside {sys.system.name} ({sys.components.length + sys.stores.length + sys.topics.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {sys.components.map((c) => (
                    <div key={c.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <EntityLink id={c.id} label={c.component.name} variant="neutral" onOpen={(id) => onOpenFullView(id)} />
                      <span className="badge">{c.component.kind}</span>
                    </div>
                  ))}
                  {sys.stores.map((st) => (
                    <div key={st.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <EntityLink id={st.id} label={st.name} variant="neutral" onOpen={(id) => onOpenFullView(id)} />
                      <span className="badge teal">database</span>
                    </div>
                  ))}
                  {sys.topics.map((t) => (
                    <div key={t.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <EntityLink id={t.id} label={t.name} variant="neutral" onOpen={(id) => onOpenFullView(id)} />
                      <span className="badge violet">queue</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {comp?.component.invariants && comp.component.invariants.length > 0 && (
              <div className="section-card" style={{ borderLeft: "3px solid var(--accent)" }}>
                <div className="section-title">Architectural Invariants</div>
                {comp.component.invariants.map((inv, i) => (
                  <div key={i} style={{ fontSize: 12.5, color: "var(--text)", marginBottom: 4 }}>• {inv}</div>
                ))}
              </div>
            )}

            {comp?.orientation?.zones && comp.orientation.zones.length > 0 ? (
              <div className="section-card">
                <div className="section-title">Architecture Zones ({comp.orientation.zones.length})</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {comp.orientation.zones.map((z) => (
                    <button
                      key={z.id}
                      type="button"
                      className="badge indigo"
                      style={{ cursor: "pointer" }}
                      title={z.summary}
                      onClick={() => onOpenFullView(comp.id, { tab: "code" })}
                    >
                      {z.name}
                    </button>
                  ))}
                </div>
              </div>
            ) : comp?.component.public_modules && comp.component.public_modules.length > 0 ? (
              <div className="section-card">
                <div className="section-title">Public Module Surface ({comp.component.public_modules.length})</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {comp.component.public_modules.map((m) => (
                    <button
                      key={m.name}
                      type="button"
                      className="badge indigo mono"
                      style={{ cursor: "pointer" }}
                      onClick={() => onOpenFullView(comp.id, { tab: "code" })}
                    >
                      pub mod {m.name}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {entityGaps.length > 0 && (
              <div className="section-card" style={{ borderColor: "var(--amber-border)", background: "var(--amber-soft)" }}>
                <div className="section-title" style={{ color: "var(--amber)" }}>Explicit Gaps ({entityGaps.length})</div>
                {entityGaps.map((g, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => onOpenFullView(g.entity_id, g.kind.includes("surface") ? { tab: "code" } : undefined)}
                    style={{
                      display: "block",
                      width: "100%",
                      textAlign: "left",
                      background: "transparent",
                      border: "none",
                      padding: "4px 0",
                      cursor: "pointer",
                      fontSize: 12,
                      color: "var(--amber-ink)",
                    }}
                    title="Inspect this gap"
                  >
                    <strong>[{g.kind}]</strong> {g.detail}
                  </button>
                ))}
              </div>
            )}

            <div className="section-card">
              <div className="section-title">Depends On ({outgoing.length})</div>
              {outgoing.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-faint)" }}>No outgoing edges recorded.</div>
              ) : (
                outgoing.map((e) => (
                  <div key={`${e.id}|${e.kind}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid var(--border)", fontSize: 12 }}>
                    <span className="badge">{e.kind}{e.count > 1 ? ` ×${e.count}` : ""}</span>
                    <EntityLink id={e.id} variant="neutral" onOpen={onSelect} />
                  </div>
                ))
              )}
            </div>

            <div className="section-card">
              <div className="section-title">Used By ({incoming.length})</div>
              {incoming.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-faint)" }}>No incoming callers recorded.</div>
              ) : (
                incoming.map((e) => (
                  <div key={`${e.id}|${e.kind}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid var(--border)", fontSize: 12 }}>
                    <EntityLink id={e.id} variant="neutral" onOpen={onSelect} />
                    <span className="badge">{e.kind}{e.count > 1 ? ` ×${e.count}` : ""}</span>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === "contracts" && (
          <>
            {endpointSummary && endpointSummary.all.length > 0 && (
              <DrawerEndpointExplorer
                summary={endpointSummary}
                onOpenEndpoint={(endpointKey) =>
                  onOpenFullView(selectedId, {
                    tab: comp ? "api" : undefined,
                    endpoint: endpointKey,
                  })
                }
                onOpenAllApis={() => onOpenFullView(selectedId, { tab: comp ? "api" : undefined })}
              />
            )}

            {store && (
              <DrawerTableExplorer
                tables={storeTables}
                onOpenTable={(tableName) => onOpenFullView(store.id, { table: tableName })}
                onOpenErDiagram={() => onOpenFullView(store.id, { dbview: "er" })}
              />
            )}

            {topic && (topic.messages ?? []).map((m) => (
              <div key={m.id} className="section-card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="mono" style={{ fontWeight: 700 }}>{m.id}</span>
                  <span className="badge">{m.semantics}</span>
                </div>
                {m.summary && <p style={{ fontSize: 12.5, color: "var(--text-muted)", margin: "6px 0 0 0" }}>{m.summary}</p>}
              </div>
            ))}
          </>
        )}

        {tab === "flows" && comp && (
          <EntrypointsDrawerPanel
            comp={comp}
            space={space}
            onNavigate={(id, opts) => onOpenFullView(id, opts)}
            onOpenFullExplorer={(entryKey) =>
              onOpenFullView(comp.id, { tab: "entrypoints", ...(entryKey ? { endpoint: entryKey } : {}) })
            }
          />
        )}
      </div>
    </aside>
  );
}
