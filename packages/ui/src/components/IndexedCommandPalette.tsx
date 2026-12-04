import { useEffect, useRef, useState } from "react";
import { fetchSearch, type IndexedSearchHit } from "../api";
import type { SearchHit } from "./CommandPalette";

function toSearchHit(hit: IndexedSearchHit): SearchHit {
  const component = hit.component_id ?? hit.system_id ?? hit.id;
  const base = { id: hit.id, kind: hit.kind, name: hit.name, subtitle: hit.system_id ?? undefined };
  switch (hit.kind) {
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
  onClose: () => void;
  onSelect: (hit: SearchHit) => void;
}

export function IndexedCommandPalette({ workspace, project, onClose, onSelect }: Props) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [status, setStatus] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchSearch(workspace, project, trimmed, controller.signal).then(result => {
        if (controller.signal.aborted) return;
        const unavailable = new Set(["domain", "glossary", "message", "flow"]);
        setHits(result.hits.filter(hit => !unavailable.has(hit.kind)).map(toSearchHit));
        setStatus(undefined);
      }, error => {
        if (controller.signal.aborted) return;
        setHits([]);
        setStatus(error.message);
      });
    }, 140);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, workspace, project]);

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
          placeholder="Search services, endpoints, tables and more…"
          value={query}
          onChange={event => {
            setQuery(event.target.value);
            setHits([]);
            setStatus(event.target.value.trim() ? "Searching…" : undefined);
          }}
          onKeyDown={event => {
            if (event.key === "Escape") onClose();
            if (event.key === "Enter" && hits[0]) select(hits[0]);
          }}
        />
        <div className="cmd-list">
          {hits.length ? hits.map(hit => (
            <button type="button" className="cmd-item" key={hit.id} onClick={() => select(hit)}>
              <span className="badge">{hit.kind}</span> <strong>{hit.name}</strong> {hit.subtitle && <span>{hit.subtitle}</span>}
            </button>
          )) : <div className="cmd-empty" role="status">{status ?? (query.trim() ? "No matches" : "Type to search this workspace")}</div>}
        </div>
      </div>
    </div>
  );
}
