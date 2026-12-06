import { useEffect, useMemo, useRef, useState } from "react";
import { fetchSearch, type IndexedSearchHit } from "../api";
import type { LoadedCapabilityPayload, LoadedInitiativePayload } from "../types";
import type { SearchHit } from "./CommandPalette";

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
      return { ...base, targetNodeId: component, navOptions: { tab: "entrypoints" } };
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
  onClose: () => void;
  onSelect: (hit: SearchHit) => void;
}

export function IndexedCommandPalette({ workspace, project, initiatives, capabilities, onClose, onSelect }: Props) {
  const [query, setQuery] = useState("");
  const [serverHits, setServerHits] = useState<SearchHit[]>([]);
  const [status, setStatus] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setServerHits([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchSearch(workspace, project, trimmed, controller.signal).then(result => {
        if (controller.signal.aborted) return;
        const unavailable = new Set(["domain", "glossary", "message", "flow"]);
        setServerHits(result.hits.filter(hit => !unavailable.has(hit.kind)).map(toSearchHit));
        setStatus(undefined);
      }, error => {
        if (controller.signal.aborted) return;
        setServerHits([]);
        setStatus(error.message);
      });
    }, 140);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, workspace, project]);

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
    for (const h of [...localHits, ...serverHits]) {
      const key = `${h.kind}:${h.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(h);
    }
    return merged.slice(0, 24);
  }, [localHits, serverHits]);

  function select(hit: SearchHit) {
    onSelect(hit);
    onClose();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="cmd-modal" role="dialog" aria-label="Search workspace" onClick={e => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="cmd-input"
          aria-label="Search workspace"
          placeholder="Search services, endpoints, tables, capabilities, and initiatives…"
          value={query}
          onChange={event => {
            setQuery(event.target.value);
            setServerHits([]);
            setStatus(event.target.value.trim() ? "Searching…" : undefined);
          }}
          onKeyDown={event => {
            if (event.key === "Escape") onClose();
            if (event.key === "Enter" && hits[0]) select(hits[0]);
          }}
        />
        <div className="cmd-list">
          {hits.length ? hits.map(hit => (
            <button type="button" className="cmd-item" key={`${hit.kind}:${hit.id}`} onClick={() => select(hit)}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {hit.name}
                </div>
                {hit.subtitle && (
                  <div className="mono" style={{ color: "var(--text-faint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {hit.subtitle}
                  </div>
                )}
              </div>
              <span className="badge" style={{ flexShrink: 0 }}>{hit.kind}</span>
            </button>
          )) : <div className="cmd-empty" role="status">{status ?? (query.trim() ? "No matches" : "Type to search this workspace")}</div>}
        </div>
      </div>
    </div>
  );
}
