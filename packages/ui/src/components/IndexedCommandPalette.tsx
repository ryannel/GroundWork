import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Crosshair } from "lucide-react";
import { fetchSearch, type IndexedSearchHit } from "../api";
import type { LoadedCapabilityPayload, LoadedInitiativePayload } from "../types";
import type { SearchHit } from "./CommandPalette";

const MAP_LOCATABLE_KINDS = new Set([
  "domain",
  "system",
  "component",
  "service",
  "app",
  "module",
  "library",
  "worker",
  "gateway",
  "external",
  "store",
  "database",
  "topic",
  "queue",
]);

const MAP_KIND_RANK: Record<string, number> = {
  domain: 0,
  system: 1,
  external: 2,
  component: 3,
  service: 3,
  app: 3,
  gateway: 3,
  worker: 3,
  module: 3,
  library: 3,
  store: 4,
  database: 4,
  topic: 4,
  queue: 4,
  initiative: 5,
  capability: 5,
};

function mapRankOf(hit: SearchHit): number {
  if (hit.navOptions) return 6;
  return MAP_KIND_RANK[hit.kind] ?? 6;
}

export function isMapLocatableHit(hit: SearchHit): boolean {
  if (hit.navOptions) return false;
  if (
    hit.targetNodeId.startsWith("domain:") ||
    hit.targetNodeId.startsWith("system:") ||
    hit.targetNodeId.startsWith("comp:") ||
    hit.targetNodeId.startsWith("service:") ||
    hit.targetNodeId.startsWith("svc:") ||
    hit.targetNodeId.startsWith("app:") ||
    hit.targetNodeId.startsWith("module:") ||
    hit.targetNodeId.startsWith("external:") ||
    hit.targetNodeId.startsWith("store:") ||
    hit.targetNodeId.startsWith("topic:")
  ) {
    return true;
  }
  return MAP_LOCATABLE_KINDS.has(hit.kind);
}

function toSearchHit(hit: IndexedSearchHit): SearchHit {
  const component = hit.component_id ?? hit.system_id ?? hit.id;
  const base = { id: hit.id, kind: hit.kind, name: hit.name, subtitle: hit.system_id ?? undefined };
  switch (hit.kind) {
    case "initiative":
      return { ...base, targetNodeId: hit.id.replace(/^initiative:/, "") };
    case "capability":
      return { ...base, targetNodeId: hit.id.replace(/^capability:/, "") };
    case "endpoint":
      return { ...base, targetNodeId: component, navOptions: { tab: "entrypoints", endpoint: hit.id } };
    case "handler":
    case "procedure":
      return { ...base, targetNodeId: component, navOptions: { tab: "entrypoints", handler: hit.id } };
    case "subscription":
    case "job":
      return { ...base, targetNodeId: component, navOptions: { tab: "entrypoints", endpoint: hit.id } };
    case "screen":
    case "screen_blueprint":
      return { ...base, targetNodeId: component, navOptions: { tab: "screens" } };
    case "record": {
      const match = /^schema:([^/]+)\/(.+)$/.exec(hit.id);
      if (match) return { ...base, targetNodeId: `store:${match[1]}`, navOptions: { table: hit.name } };
      return { ...base, targetNodeId: component };
    }
    default:
      return { ...base, targetNodeId: hit.id };
  }
}

interface Props {
  workspace: string;
  project?: string;
  initiatives?: readonly LoadedInitiativePayload[];
  capabilities?: readonly LoadedCapabilityPayload[];
  isOnMap?: boolean;
  onClose: () => void;
  onSelect: (hit: SearchHit, options?: { openPage?: boolean }) => void;
}

export function IndexedCommandPalette({ workspace, project, initiatives, capabilities, isOnMap, onClose, onSelect }: Props) {
  const [query, setQuery] = useState("");
  const [serverHits, setServerHits] = useState<SearchHit[]>([]);
  const [status, setStatus] = useState<string>();
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setServerHits([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const queries = [
        fetchSearch(workspace, project, trimmed, controller.signal, { kind: "domain", limit: 8 }),
        fetchSearch(workspace, project, trimmed, controller.signal, { kind: "system", limit: 12 }),
        fetchSearch(workspace, project, trimmed, controller.signal, { kind: "component", limit: 12 }),
        fetchSearch(workspace, project, trimmed, controller.signal, { kind: "external", limit: 8 }),
        fetchSearch(workspace, project, trimmed, controller.signal, { limit: 24 }),
      ];
      Promise.all(queries).then(results => {
        if (controller.signal.aborted) return;
        const unavailable = new Set(["glossary", "message", "flow"]);
        const seen = new Set<string>();
        const mapped: SearchHit[] = [];
        for (const res of results) {
          for (const raw of res.hits) {
            if (unavailable.has(raw.kind)) continue;
            const key = `${raw.kind}:${raw.id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            mapped.push(toSearchHit(raw));
          }
        }
        mapped.sort((a, b) => mapRankOf(a) - mapRankOf(b));
        setServerHits(mapped);
        setStatus(undefined);
      }, error => {
        if (controller.signal.aborted) return;
        setServerHits([]);
        setStatus(error.message);
      });
    }, 120);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, workspace, project, isOnMap]);

  const localHits = useMemo<SearchHit[]>(() => {
    const out: SearchHit[] = [];
    for (const init of initiatives ?? []) {
      out.push({
        id: init.id,
        kind: "initiative",
        name: init.manifest.title,
        subtitle: `${init.capability_summaries.length} ${init.capability_summaries.length === 1 ? "capability" : "capabilities"}${init.manifest.posture ? ` · ${init.manifest.posture}` : ""}`,
        targetNodeId: init.slug,
      });
    }
    for (const cap of capabilities ?? []) {
      out.push({
        id: cap.id,
        kind: "capability",
        name: cap.manifest.title,
        subtitle: `${cap.manifest.approach.disposition.toUpperCase()} · ${cap.manifest.posture}`,
        targetNodeId: cap.slug,
      });
    }
    const q = query.trim().toLowerCase();
    if (!q) return out.slice(0, 8);
    return out.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.kind.includes(q) ||
        (item.subtitle?.toLowerCase().includes(q) ?? false),
    );
  }, [initiatives, capabilities, query]);

  const hits = useMemo(() => {
    const seen = new Set<string>();
    const merged: SearchHit[] = [];
    const ordered = isOnMap ? [...serverHits, ...localHits] : [...localHits, ...serverHits];
    for (const h of ordered) {
      const key = `${h.kind}:${h.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(h);
    }
    return merged.slice(0, 24);
  }, [localHits, serverHits, isOnMap]);

  useEffect(() => {
    setActiveIdx(0);
  }, [hits.length, query]);

  useEffect(() => {
    const el = listRef.current?.children[activeIdx] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  function select(hit: SearchHit, openPage = false) {
    onSelect(hit, { openPage });
    onClose();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="cmd-modal" role="dialog" aria-label="Search workspace" onClick={e => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="cmd-input"
          aria-label="Search workspace"
          placeholder={
            isOnMap
              ? "Find a domain, system, component, external, or endpoint…"
              : "Search services, endpoints, tables, capabilities, and initiatives…"
          }
          value={query}
          onChange={event => {
            setQuery(event.target.value);
            setServerHits([]);
            setStatus(event.target.value.trim() ? "Searching…" : undefined);
          }}
          onKeyDown={event => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              if (hits.length) setActiveIdx(i => (i + 1) % hits.length);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              if (hits.length) setActiveIdx(i => (i - 1 + hits.length) % hits.length);
            } else if (event.key === "Enter" && hits[activeIdx]) {
              event.preventDefault();
              select(hits[activeIdx], event.metaKey || event.ctrlKey);
            }
          }}
        />
        <div className="cmd-list" ref={listRef}>
          {hits.length ? hits.map((hit, idx) => {
            const locatable = Boolean(isOnMap && isMapLocatableHit(hit));
            const isActive = idx === activeIdx;
            return (
              <div
                key={`${hit.kind}:${hit.id}`}
                className={`cmd-item ${isActive ? "active" : ""}`}
                role="option"
                aria-selected={isActive}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => select(hit, false)}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {hit.name}
                  </div>
                  {hit.subtitle && (
                    <div className="mono" style={{ color: "var(--text-faint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {hit.subtitle}
                    </div>
                  )}
                </div>
                <div className="cmd-item-actions">
                  {locatable && (
                    <span className="cmd-item-locate" title="Locate on System Map (Enter)">
                      <Crosshair size={11} /> Locate
                    </span>
                  )}
                  {locatable && hit.kind !== "domain" && (
                    <button
                      type="button"
                      className="cmd-item-open"
                      title="Open full page (⌘Enter)"
                      onClick={(e) => {
                        e.stopPropagation();
                        select(hit, true);
                      }}
                    >
                      <ArrowUpRight size={12} />
                    </button>
                  )}
                  <span className="badge" style={{ flexShrink: 0 }}>{hit.kind}</span>
                </div>
              </div>
            );
          }) : <div className="cmd-empty" role="status">{status ?? (query.trim() ? "No matches" : "Type to search this workspace")}</div>}
        </div>
        <div className="cmd-footer">
          <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
          <span><kbd>↵</kbd> {isOnMap ? "Locate on map" : "Open"}</span>
          {isOnMap && <span><kbd>⌘↵</kbd> Open page</span>}
          <span><kbd>Esc</kbd> Close</span>
        </div>
      </div>
    </div>
  );
}
