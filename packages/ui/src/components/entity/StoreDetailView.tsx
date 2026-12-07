import { ArrowLeft, Layers, ShieldAlert } from "lucide-react";
import { lazy, Suspense, useMemo, type ReactNode } from "react";
import type { EntityNavOptions } from "../../router";
import type { DerivedEdge, LoadedSystem, SpacePayload, StoreFile } from "../../types";
import { getStoreTables } from "../../utils/spaceLookup";
import { EntityLink } from "../shared/EntityLink";
import { renderInlineBackticks } from "./entityHelpers";

const DatabaseSchemaView = lazy(() =>
  import("../shared/DatabaseSchemaView").then((m) => ({ default: m.DatabaseSchemaView })),
);

export interface StoreDetailViewProps {
  readonly space: SpacePayload;
  readonly sys: LoadedSystem | null;
  readonly store: StoreFile;
  readonly activeEdges: readonly DerivedEdge[];
  readonly diffMap: ReadonlyMap<string, "added" | "modified" | "removed">;
  readonly showingProposed: boolean;
  readonly planContextBanner: ReactNode;
  readonly entityDiffBadge: (id: string) => ReactNode;
  readonly entityDisplayName: (id: string) => string;
  readonly dbView: "tables" | "er";
  readonly onChangeDbView: (mode: "tables" | "er") => void;
  readonly selectedTableName?: string;
  readonly onSelectTable: (table: string) => void;
  readonly onInspectTable: (table: string) => void;
  readonly onBack: () => void;
  readonly onOpenEntity: (entityId: string, opts?: string | EntityNavOptions) => void;
  readonly onOpenMap: (selectedId?: string) => void;
}

export function StoreDetailView({
  space,
  sys,
  store,
  activeEdges,
  diffMap,
  showingProposed,
  planContextBanner,
  entityDiffBadge,
  entityDisplayName,
  dbView,
  onChangeDbView,
  selectedTableName,
  onSelectTable,
  onInspectTable,
  onBack,
  onOpenEntity,
  onOpenMap,
}: StoreDetailViewProps) {
  const combinedTables = useMemo(() => getStoreTables(space, store, diffMap), [space, store, diffMap]);

  const { uniqueWriterIds, uniqueReaderIds } = useMemo(() => {
    const writers = new Set<string>();
    const readers = new Set<string>();
    for (const e of activeEdges) {
      if (e.to === store.id && e.kind === "write") writers.add(e.from);
      else if (e.to === store.id && e.kind === "read") readers.add(e.from);
    }
    return { uniqueWriterIds: [...writers], uniqueReaderIds: [...readers] };
  }, [activeEdges, store.id]);

  const showSystemCrumb = Boolean(sys && space.config.name.trim().toLowerCase() !== sys.system.name.trim().toLowerCase());
  const storeKindLabel =
    store.form === "cache"
      ? "Cache"
      : store.form === "database"
        ? "Database"
        : `Database · ${store.form}`;

  return (
    <div className="detail-page">
      {planContextBanner}
      <div className="breadcrumb-bar">
        <div className="breadcrumbs">
          <button className="breadcrumb-btn" onClick={() => onOpenMap()}>{space.config.name}</button>
          {showSystemCrumb && sys && (
            <>
              <span>/</span>
              <button className="breadcrumb-btn" onClick={() => onOpenEntity(sys.id)}>{sys.system.name}</button>
            </>
          )}
          <span>/</span>
          <strong style={{ color: "var(--text)" }}>{store.name}</strong>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="secondary-btn" onClick={onBack}>
            <ArrowLeft size={14} /> Back
          </button>
        </div>
      </div>

      <div className="detail-hero" style={{ paddingBottom: 20 }}>
        <div className="detail-hero-inner">
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16 }}>
            <div>
              <div style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                <span className="badge teal">{storeKindLabel}</span>
                {showingProposed ? entityDiffBadge(store.id) : <span className="badge">Current System</span>}
                {store.tech && <span className="badge">{store.tech}</span>}
                <span className="badge">{combinedTables.length} {combinedTables.length === 1 ? "table" : "tables"}</span>
                {store.owner === "unknown" ? (
                  <span className="badge amber"><ShieldAlert size={12} /> owner: unknown</span>
                ) : (
                  <EntityLink id={store.owner} label={`Owner: ${entityDisplayName(store.owner)}`} variant="neutral" onOpen={(id) => onOpenEntity(id)} />
                )}
              </div>
              <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }} title={store.id}>{store.name}</h1>
              {store.notes && <p style={{ margin: "8px 0 0 0", fontSize: 13.5, color: "var(--text-muted)" }}>{renderInlineBackticks(store.notes)}</p>}
            </div>
            <button className="secondary-btn" onClick={() => onOpenMap(store.id)}>
              <Layers size={14} /> Show on System Map
            </button>
          </div>
        </div>
      </div>

      <div className="detail-body">
        <div className="detail-inner">
          <div className="grid-2">
            <div className="section-card">
              <div className="section-title">Writers ({uniqueWriterIds.length})</div>
              {uniqueWriterIds.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No services currently write directly to this store.</div>
              ) : (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {uniqueWriterIds.map((id) => (
                    <EntityLink key={id} id={id} label={entityDisplayName(id)} onOpen={(x) => onOpenEntity(x)} />
                  ))}
                </div>
              )}
            </div>
            <div className="section-card">
              <div className="section-title">Readers ({uniqueReaderIds.length})</div>
              {uniqueReaderIds.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--text-faint)" }}>No services currently read directly from this store.</div>
              ) : (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {uniqueReaderIds.map((id) => (
                    <EntityLink key={id} id={id} label={entityDisplayName(id)} onOpen={(x) => onOpenEntity(x)} />
                  ))}
                </div>
              )}
            </div>
          </div>

          <Suspense fallback={<div className="map-working" role="status">Loading database schema…</div>}>
            <DatabaseSchemaView
              tables={combinedTables}
              viewMode={dbView}
              onChangeViewMode={onChangeDbView}
              selectedTableName={selectedTableName}
              onSelectTable={onSelectTable}
              onInspectTable={onInspectTable}
              diffByEntity={diffMap}
            />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
