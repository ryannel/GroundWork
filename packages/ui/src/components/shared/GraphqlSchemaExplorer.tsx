import {
  ArrowLeft,
  ArrowUpRight,
  Braces,
  Check,
  ChevronRight,
  Code2,
  Copy,
  Layers,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { buildCurlExample, methodColor, type RichEndpointSpec } from "./ApiReferenceView";
import {
  buildGraphqlSchemaIndex,
  buildInteractiveGraphqlDocument,
  generateGraphqlSdl,
  generateTypeSdl,
  type GraphqlOperationEntry,
  type GraphqlTypeDef,
  unwrapGraphqlTypeName,
} from "./graphqlSchemaModel";

export type SchemaExplorerTarget =
  | { kind: "root"; rootType: "query" | "mutation" | "subscription" }
  | { kind: "operation"; operationKey: string }
  | { kind: "type"; typeName: string };

interface Props {
  endpoints: readonly RichEndpointSpec[];
  initialTarget?: SchemaExplorerTarget;
  onOpenOperationInEntrypoints?: (operationKey: string) => void;
}

function targetLabel(
  t: SchemaExplorerTarget,
  opsByKey: ReadonlyMap<string, GraphqlOperationEntry>,
): string {
  if (t.kind === "root") {
    return t.rootType === "mutation" ? "Mutation" : t.rootType === "subscription" ? "Subscription" : "Query";
  }
  if (t.kind === "operation") {
    return opsByKey.get(t.operationKey)?.name ?? t.operationKey;
  }
  return t.typeName;
}

function opVerb(opType: "query" | "mutation" | "subscription"): { label: string; method: string } {
  if (opType === "mutation") return { label: "MUT", method: "GQL_MUTATION" };
  if (opType === "subscription") return { label: "SUB", method: "GQL_SUBSCRIPTION" };
  return { label: "QUERY", method: "GQL_QUERY" };
}

function kindBadgeStyle(kind: GraphqlTypeDef["kind"]): { label: string; bg: string; fg: string } {
  if (kind === "input") {
    return {
      label: "input",
      bg: "color-mix(in oklab, var(--method-gql-mutation, #c026d3) 14%, transparent)",
      fg: "var(--method-gql-mutation, #c026d3)",
    };
  }
  if (kind === "enum") {
    return {
      label: "enum",
      bg: "var(--amber-soft)",
      fg: "var(--amber)",
    };
  }
  return {
    label: "type",
    bg: "color-mix(in oklab, var(--method-gql-query, #0284c7) 14%, transparent)",
    fg: "var(--method-gql-query, #0284c7)",
  };
}

export function GraphqlSchemaExplorer({
  endpoints,
  initialTarget,
  onOpenOperationInEntrypoints,
}: Props) {
  const index = useMemo(() => buildGraphqlSchemaIndex(endpoints), [endpoints]);
  const [selectedMount, setSelectedMount] = useState<string>("ALL");
  const [mode, setMode] = useState<"explorer" | "sdl">("explorer");
  const [search, setSearch] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [selectedFieldsByOp, setSelectedFieldsByOp] = useState<Record<string, ReadonlySet<string>>>({});

  const opsByKey = useMemo(() => {
    const m = new Map<string, GraphqlOperationEntry>();
    for (const op of index.operations) m.set(op.key, op);
    return m;
  }, [index.operations]);

  const defaultTarget = useMemo<SchemaExplorerTarget>(() => {
    if (initialTarget) return initialTarget;
    if (index.mounts.some((m) => m.queries.length > 0)) return { kind: "root", rootType: "query" };
    if (index.mounts.some((m) => m.mutations.length > 0)) return { kind: "root", rootType: "mutation" };
    if (index.mounts.some((m) => m.subscriptions.length > 0)) return { kind: "root", rootType: "subscription" };
    if (index.typeList[0]) return { kind: "type", typeName: index.typeList[0].name };
    return { kind: "root", rootType: "query" };
  }, [initialTarget, index]);

  const [history, setHistory] = useState<SchemaExplorerTarget[]>([defaultTarget]);

  useEffect(() => {
    if (initialTarget) {
      setHistory([initialTarget]);
      setMode("explorer");
    }
  }, [initialTarget]);

  const current = history[history.length - 1] ?? defaultTarget;

  const navigateTo = (target: SchemaExplorerTarget) => {
    setMode("explorer");
    setHistory((prev) => {
      const last = prev[prev.length - 1];
      if (last && JSON.stringify(last) === JSON.stringify(target)) return prev;
      return [...prev.slice(-7), target];
    });
  };

  const navigateRoot = (target: SchemaExplorerTarget) => {
    setMode("explorer");
    setHistory([target]);
  };

  const visibleMounts = useMemo(
    () => (selectedMount === "ALL" ? index.mounts : index.mounts.filter((m) => m.endpointPath === selectedMount)),
    [index.mounts, selectedMount],
  );

  const queries = useMemo(() => visibleMounts.flatMap((m) => m.queries), [visibleMounts]);
  const mutations = useMemo(() => visibleMounts.flatMap((m) => m.mutations), [visibleMounts]);
  const subscriptions = useMemo(() => visibleMounts.flatMap((m) => m.subscriptions), [visibleMounts]);

  const q = search.trim().toLowerCase();

  const filteredQueries = useMemo(
    () =>
      !q
        ? queries
        : queries.filter(
            (op) =>
              op.name.toLowerCase().includes(q) ||
              (op.returnType?.toLowerCase().includes(q) ?? false) ||
              op.arguments.some((a) => a.name.toLowerCase().includes(q) || a.type.toLowerCase().includes(q)),
          ),
    [queries, q],
  );

  const filteredMutations = useMemo(
    () =>
      !q
        ? mutations
        : mutations.filter(
            (op) =>
              op.name.toLowerCase().includes(q) ||
              (op.returnType?.toLowerCase().includes(q) ?? false) ||
              op.arguments.some((a) => a.name.toLowerCase().includes(q) || a.type.toLowerCase().includes(q)),
          ),
    [mutations, q],
  );

  const filteredSubscriptions = useMemo(
    () =>
      !q
        ? subscriptions
        : subscriptions.filter(
            (op) =>
              op.name.toLowerCase().includes(q) ||
              (op.returnType?.toLowerCase().includes(q) ?? false),
          ),
    [subscriptions, q],
  );

  const mountReferencedTypes = useMemo(() => {
    if (selectedMount === "ALL") return null;
    const set = new Set<string>();
    for (const op of [...queries, ...mutations, ...subscriptions]) {
      if (op.returnTypeBase) set.add(op.returnTypeBase);
      for (const a of op.arguments) set.add(unwrapGraphqlTypeName(a.type));
      if (op.endpoint.requestBody?.schemaId) set.add(unwrapGraphqlTypeName(op.endpoint.requestBody.schemaId));
    }
    return set;
  }, [selectedMount, queries, mutations, subscriptions]);

  const visibleTypes = useMemo(() => {
    return index.typeList.filter((t) => {
      if (mountReferencedTypes && !mountReferencedTypes.has(t.name)) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.fields.some((f) => f.name.toLowerCase().includes(q) || f.type.toLowerCase().includes(q))
      );
    });
  }, [index.typeList, mountReferencedTypes, q]);

  const objectTypes = useMemo(() => visibleTypes.filter((t) => t.kind === "object"), [visibleTypes]);
  const inputTypes = useMemo(() => visibleTypes.filter((t) => t.kind === "input"), [visibleTypes]);
  const enumTypes = useMemo(() => visibleTypes.filter((t) => t.kind === "enum"), [visibleTypes]);

  const fullSdl = useMemo(
    () => generateGraphqlSdl(index, selectedMount === "ALL" ? undefined : selectedMount),
    [index, selectedMount],
  );

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1400);
  };

  const renderTypeRef = (rawType?: string) => {
    if (!rawType) return <span className="mono" style={{ fontSize: 11.5, color: "var(--text-faint)" }}>unknown</span>;
    const base = unwrapGraphqlTypeName(rawType);
    const known = index.types.get(base);
    if (known) {
      return (
        <button
          type="button"
          className="mono"
          onClick={(e) => {
            e.stopPropagation();
            navigateTo({ kind: "type", typeName: known.name });
          }}
          style={{
            fontSize: 11.5,
            fontWeight: 600,
            padding: "1px 6px",
            borderRadius: 4,
            border: "1px solid color-mix(in oklab, var(--accent) 30%, transparent)",
            background: "var(--accent-soft)",
            color: "var(--accent)",
            cursor: "pointer",
          }}
          title={`Inspect ${known.kind} ${known.name} (${known.fields.length} fields)`}
        >
          {rawType}
        </button>
      );
    }
    return (
      <span
        className="mono"
        style={{
          fontSize: 11.5,
          padding: "1px 6px",
          borderRadius: 4,
          background: "var(--surface-muted)",
          color: "var(--text-muted)",
        }}
      >
        {rawType}
      </span>
    );
  };

  if (index.operations.length === 0 && index.typeList.length === 0) {
    return (
      <div className="section-card" style={{ fontSize: 13, color: "var(--text-faint)" }}>
        No GraphQL operations or types extracted for this service.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      {/* Top Schema Bar */}
      <div
        className="section-card"
        style={{
          padding: "10px 14px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700 }}>
            <Braces size={14} color="var(--accent)" />
            GraphQL Schema
          </span>
          <span className="badge" style={{ fontSize: 10.5 }}>
            {queries.length} queries · {mutations.length} mutations
            {subscriptions.length > 0 ? ` · ${subscriptions.length} subs` : ""}
          </span>
          <span className="badge" style={{ fontSize: 10.5 }}>
            {visibleTypes.length} types
          </span>
          {index.mounts.length > 1 && (
            <div className="pill-group" style={{ marginLeft: 4 }}>
              <button
                type="button"
                className={`icon-btn ${selectedMount === "ALL" ? "active" : ""}`}
                style={{ fontSize: 11, padding: "2px 8px" }}
                onClick={() => setSelectedMount("ALL")}
              >
                All mounts
              </button>
              {index.mounts.map((m) => (
                <button
                  key={m.endpointPath}
                  type="button"
                  className={`icon-btn mono ${selectedMount === m.endpointPath ? "active" : ""}`}
                  style={{ fontSize: 11, padding: "2px 8px" }}
                  onClick={() => setSelectedMount(m.endpointPath)}
                >
                  {m.endpointPath}
                </button>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ position: "relative", minWidth: 190 }}>
            <Search size={13} style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)", color: "var(--text-faint)" }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search types, fields, ops…"
              className="search-input"
              style={{ width: "100%", height: 28, paddingLeft: 28, fontSize: 12 }}
            />
          </div>
          <div className="pill-group">
            <button
              type="button"
              className={`icon-btn ${mode === "explorer" ? "active" : ""}`}
              style={{ fontSize: 11.5, padding: "4px 9px" }}
              onClick={() => setMode("explorer")}
            >
              <Layers size={12} /> Explorer
            </button>
            <button
              type="button"
              className={`icon-btn ${mode === "sdl" ? "active" : ""}`}
              style={{ fontSize: 11.5, padding: "4px 9px" }}
              onClick={() => setMode("sdl")}
            >
              <Code2 size={12} /> SDL
            </button>
          </div>
        </div>
      </div>

      {/* SDL Mode */}
      {mode === "sdl" ? (
        <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
          <div
            style={{
              padding: "10px 14px",
              background: "var(--bg)",
              borderBottom: "1px solid var(--border)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <span className="section-title" style={{ margin: 0 }}>
              Synthesized GraphQL Schema SDL ({selectedMount === "ALL" ? "All Mounts" : selectedMount})
            </span>
            <button
              type="button"
              className="icon-btn"
              style={{ fontSize: 11.5, padding: "3px 9px" }}
              onClick={() => copyText("sdl", fullSdl)}
            >
              {copiedKey === "sdl" ? <Check size={12} color="var(--emerald)" /> : <Copy size={12} />}
              {copiedKey === "sdl" ? "Copied SDL" : "Copy SDL"}
            </button>
          </div>
          <pre
            className="mono"
            style={{
              margin: 0,
              padding: "14px 16px",
              fontSize: 12,
              lineHeight: 1.55,
              maxHeight: "calc(100vh - 300px)",
              overflow: "auto",
              background: "var(--surface)",
              color: "var(--text)",
            }}
          >
            {fullSdl}
          </pre>
        </div>
      ) : (
        /* Interactive 2-Pane Schema Explorer */
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "260px minmax(0, 1fr)",
            gap: 14,
            alignItems: "start",
            minWidth: 0,
          }}
        >
          {/* Left Schema Tree */}
          <aside
            className="section-card"
            style={{
              padding: 10,
              maxHeight: "calc(100vh - 280px)",
              overflowY: "auto",
              position: "sticky",
              top: 12,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            {/* Root Types */}
            <div>
              <div className="section-title" style={{ padding: "0 6px", marginBottom: 6 }}>
                Root Types
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                {queries.length > 0 && (
                  <button
                    type="button"
                    className={`ep-rail-item ${current.kind === "root" && current.rootType === "query" ? "active" : ""}`}
                    onClick={() => navigateRoot({ kind: "root", rootType: "query" })}
                  >
                    <span className="ep-verb ep-verb-compact verb-gql-query">QUERY</span>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 600, flex: 1, textAlign: "left" }}>
                      Query
                    </span>
                    <span style={{ fontSize: 11, color: "var(--text-faint)" }}>{filteredQueries.length}</span>
                  </button>
                )}
                {mutations.length > 0 && (
                  <button
                    type="button"
                    className={`ep-rail-item ${current.kind === "root" && current.rootType === "mutation" ? "active" : ""}`}
                    onClick={() => navigateRoot({ kind: "root", rootType: "mutation" })}
                  >
                    <span className="ep-verb ep-verb-compact verb-gql-mutation">MUT</span>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 600, flex: 1, textAlign: "left" }}>
                      Mutation
                    </span>
                    <span style={{ fontSize: 11, color: "var(--text-faint)" }}>{filteredMutations.length}</span>
                  </button>
                )}
                {subscriptions.length > 0 && (
                  <button
                    type="button"
                    className={`ep-rail-item ${current.kind === "root" && current.rootType === "subscription" ? "active" : ""}`}
                    onClick={() => navigateRoot({ kind: "root", rootType: "subscription" })}
                  >
                    <span className="ep-verb ep-verb-compact verb-sub">SUB</span>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 600, flex: 1, textAlign: "left" }}>
                      Subscription
                    </span>
                    <span style={{ fontSize: 11, color: "var(--text-faint)" }}>{filteredSubscriptions.length}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Matching operations quick list when searching */}
            {q && (filteredQueries.length + filteredMutations.length + filteredSubscriptions.length) > 0 && (
              <div>
                <div className="section-title" style={{ padding: "0 6px", marginBottom: 6 }}>
                  Matching Operations
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  {[...filteredQueries, ...filteredMutations, ...filteredSubscriptions].slice(0, 15).map((op) => {
                    const v = opVerb(op.operationType);
                    const isSel = current.kind === "operation" && current.operationKey === op.key;
                    return (
                      <button
                        key={op.key}
                        type="button"
                        className={`ep-rail-item ${isSel ? "active" : ""}`}
                        onClick={() => navigateTo({ kind: "operation", operationKey: op.key })}
                      >
                        <span
                          className={`ep-verb ep-verb-compact ${
                            op.operationType === "mutation"
                              ? "verb-gql-mutation"
                              : op.operationType === "subscription"
                                ? "verb-sub"
                                : "verb-gql-query"
                          }`}
                        >
                          {v.label}
                        </span>
                        <span className="mono ep-rail-path" style={{ fontSize: 11.5 }}>
                          {op.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Object Types */}
            {objectTypes.length > 0 && (
              <div>
                <div className="section-title" style={{ padding: "0 6px", marginBottom: 6 }}>
                  Object Types ({objectTypes.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  {objectTypes.map((t) => {
                    const isSel = current.kind === "type" && current.typeName === t.name;
                    return (
                      <button
                        key={t.name}
                        type="button"
                        className={`ep-rail-item ${isSel ? "active" : ""}`}
                        onClick={() => navigateTo({ kind: "type", typeName: t.name })}
                      >
                        <span className="mono ep-rail-path" style={{ fontSize: 11.5, fontWeight: isSel ? 700 : 500 }}>
                          {t.name}
                        </span>
                        <span style={{ fontSize: 10.5, color: "var(--text-faint)", flexShrink: 0 }}>
                          {t.fields.length}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Input Types */}
            {inputTypes.length > 0 && (
              <div>
                <div className="section-title" style={{ padding: "0 6px", marginBottom: 6 }}>
                  Input Types ({inputTypes.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  {inputTypes.map((t) => {
                    const isSel = current.kind === "type" && current.typeName === t.name;
                    return (
                      <button
                        key={t.name}
                        type="button"
                        className={`ep-rail-item ${isSel ? "active" : ""}`}
                        onClick={() => navigateTo({ kind: "type", typeName: t.name })}
                      >
                        <span className="mono ep-rail-path" style={{ fontSize: 11.5, fontWeight: isSel ? 700 : 500 }}>
                          {t.name}
                        </span>
                        <span style={{ fontSize: 10.5, color: "var(--text-faint)", flexShrink: 0 }}>
                          {t.fields.length}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Enum Types */}
            {enumTypes.length > 0 && (
              <div>
                <div className="section-title" style={{ padding: "0 6px", marginBottom: 6 }}>
                  Enums ({enumTypes.length})
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  {enumTypes.map((t) => {
                    const isSel = current.kind === "type" && current.typeName === t.name;
                    return (
                      <button
                        key={t.name}
                        type="button"
                        className={`ep-rail-item ${isSel ? "active" : ""}`}
                        onClick={() => navigateTo({ kind: "type", typeName: t.name })}
                      >
                        <span className="mono ep-rail-path" style={{ fontSize: 11.5, fontWeight: isSel ? 700 : 500 }}>
                          {t.name}
                        </span>
                        <span style={{ fontSize: 10.5, color: "var(--text-faint)", flexShrink: 0 }}>
                          {t.fields.length}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </aside>

          {/* Right Schema Inspector */}
          <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
            {/* Breadcrumb History */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                flexWrap: "wrap",
                fontSize: 12,
                color: "var(--text-muted)",
              }}
            >
              {history.length > 1 && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ padding: "2px 6px", fontSize: 11, marginRight: 4 }}
                  onClick={() => setHistory((prev) => prev.slice(0, -1))}
                  title="Back"
                >
                  <ArrowLeft size={12} />
                </button>
              )}
              {history.map((h, i) => {
                const isLast = i === history.length - 1;
                return (
                  <span key={`${i}-${JSON.stringify(h)}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    {i > 0 && <ChevronRight size={12} color="var(--text-faint)" />}
                    <button
                      type="button"
                      disabled={isLast}
                      onClick={() => setHistory((prev) => prev.slice(0, i + 1))}
                      className="mono"
                      style={{
                        border: "none",
                        background: "transparent",
                        padding: "1px 4px",
                        fontSize: 12,
                        fontWeight: isLast ? 700 : 500,
                        color: isLast ? "var(--text)" : "var(--accent)",
                        cursor: isLast ? "default" : "pointer",
                      }}
                    >
                      {targetLabel(h, opsByKey)}
                    </button>
                  </span>
                );
              })}
            </div>

            {/* View 1: Root Type (Query / Mutation / Subscription) */}
            {current.kind === "root" && (() => {
              const list =
                current.rootType === "mutation"
                  ? filteredMutations
                  : current.rootType === "subscription"
                    ? filteredSubscriptions
                    : filteredQueries;
              const v = opVerb(current.rootType);
              const mc = methodColor(v.method);
              return (
                <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
                  <div
                    style={{
                      padding: "12px 16px",
                      background: "var(--bg)",
                      borderBottom: "1px solid var(--border)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span
                        className="mono"
                        style={{
                          fontSize: 10.5,
                          fontWeight: 800,
                          padding: "2px 7px",
                          borderRadius: 4,
                          background: mc.bg,
                          color: mc.fg,
                        }}
                      >
                        {v.label}
                      </span>
                      <span className="mono" style={{ fontSize: 15, fontWeight: 800 }}>
                        type {targetLabel(current, opsByKey)}
                      </span>
                    </div>
                    <span style={{ fontSize: 11.5, color: "var(--text-faint)" }}>
                      {list.length} {list.length === 1 ? "field" : "fields"}
                    </span>
                  </div>

                  {list.length === 0 ? (
                    <div style={{ padding: 16, fontSize: 12.5, color: "var(--text-faint)" }}>
                      No matching fields on {targetLabel(current, opsByKey)}.
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column" }}>
                      {list.map((op) => (
                        <div
                          key={op.key}
                          style={{
                            padding: "10px 16px",
                            borderBottom: "1px solid var(--border)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                              <button
                                type="button"
                                className="mono"
                                onClick={() => navigateTo({ kind: "operation", operationKey: op.key })}
                                style={{
                                  border: "none",
                                  background: "transparent",
                                  padding: 0,
                                  fontSize: 13,
                                  fontWeight: 700,
                                  color: "var(--text)",
                                  cursor: "pointer",
                                  textDecoration: "underline",
                                  textDecorationColor: "var(--border-strong)",
                                  textUnderlineOffset: 3,
                                }}
                              >
                                {op.name}
                              </button>
                              {op.arguments.length > 0 && (
                                <span className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)", display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                                  (
                                  {op.arguments.map((a, idx) => (
                                    <span key={a.name} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                                      {idx > 0 && ", "}
                                      <span>{a.name}:</span>
                                      {renderTypeRef(a.type)}
                                    </span>
                                  ))}
                                  )
                                </span>
                              )}
                              <span style={{ color: "var(--text-faint)", fontSize: 12 }}>:</span>
                              {renderTypeRef(op.returnType)}
                            </div>
                            <span className="mono" style={{ fontSize: 10.5, color: "var(--text-faint)", flexShrink: 0 }}>
                              {op.endpointPath}
                            </span>
                          </div>
                          {op.endpoint.description && op.endpoint.description !== op.endpoint.title && (
                            <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{op.endpoint.description}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* View 2: Operation Detail + Interactive Selection-Set Builder */}
            {current.kind === "operation" && (() => {
              const op = opsByKey.get(current.operationKey);
              if (!op) {
                return <div className="section-card">Operation not found.</div>;
              }
              const v = opVerb(op.operationType);
              const mc = methodColor(v.method);
              const respFields = op.endpoint.responses[0]?.fields ?? [];
              const activeSelection = selectedFieldsByOp[op.key];
              const effectiveSelection =
                activeSelection ?? new Set(respFields.slice(0, 8).map((f) => f.name));
              const docSnippet = buildInteractiveGraphqlDocument(op, effectiveSelection);
              const curlSnippet = buildCurlExample(op.endpoint);

              const toggleField = (name: string) => {
                setSelectedFieldsByOp((prev) => {
                  const next = new Set(prev[op.key] ?? respFields.slice(0, 8).map((f) => f.name));
                  if (next.has(name)) {
                    if (next.size > 1) next.delete(name);
                  } else {
                    next.add(name);
                  }
                  return { ...prev, [op.key]: next };
                });
              };

              return (
                <>
                  <div className="section-card" style={{ padding: 16 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span
                          className="mono"
                          style={{ fontSize: 10.5, fontWeight: 800, padding: "2px 7px", borderRadius: 4, background: mc.bg, color: mc.fg }}
                        >
                          {v.label}
                        </span>
                        <span className="mono" style={{ fontSize: 16, fontWeight: 800 }}>
                          {op.name}
                        </span>
                        {op.returnType && (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--text-faint)" }}>
                            → {renderTypeRef(op.returnType)}
                          </span>
                        )}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span className="badge mono" style={{ fontSize: 10.5 }}>
                          POST {op.endpointPath}
                        </span>
                        {onOpenOperationInEntrypoints && (
                          <button
                            type="button"
                            className="secondary-btn"
                            style={{ fontSize: 11.5, padding: "3px 9px" }}
                            onClick={() => onOpenOperationInEntrypoints(op.key)}
                          >
                            Open in Entrypoints <ArrowUpRight size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Arguments */}
                  {op.arguments.length > 0 && (
                    <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
                      <div style={{ padding: "9px 14px", background: "var(--bg)", borderBottom: "1px solid var(--border)" }}>
                        <span className="section-title" style={{ margin: 0 }}>
                          Arguments ({op.arguments.length})
                        </span>
                      </div>
                      {op.arguments.map((a) => (
                        <div
                          key={a.name}
                          style={{
                            padding: "9px 14px",
                            borderBottom: "1px solid var(--border)",
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            flexWrap: "wrap",
                          }}
                        >
                          <span className="mono" style={{ fontSize: 12.5, fontWeight: 700 }}>{a.name}</span>
                          {renderTypeRef(a.type)}
                          {a.required && (
                            <span style={{ fontSize: 10, fontWeight: 700, color: "var(--rose)", textTransform: "uppercase" }}>
                              required
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Return Type Interactive Field Picker */}
                  {respFields.length > 0 && (
                    <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
                      <div
                        style={{
                          padding: "9px 14px",
                          background: "var(--bg)",
                          borderBottom: "1px solid var(--border)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span className="section-title" style={{ margin: 0 }}>
                            Return Fields ({effectiveSelection.size}/{respFields.length} selected)
                          </span>
                          {op.returnType && renderTypeRef(op.returnType)}
                        </div>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ fontSize: 11, padding: "2px 7px" }}
                          onClick={() =>
                            setSelectedFieldsByOp((prev) => ({
                              ...prev,
                              [op.key]:
                                effectiveSelection.size === respFields.length
                                  ? new Set(respFields.slice(0, 5).map((f) => f.name))
                                  : new Set(respFields.map((f) => f.name)),
                            }))
                          }
                        >
                          {effectiveSelection.size === respFields.length ? "Select top 5" : "Select all"}
                        </button>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column" }}>
                        {respFields.map((f) => {
                          const checked = effectiveSelection.has(f.name);
                          return (
                            <label
                              key={f.name}
                              style={{
                                padding: "8px 14px",
                                borderBottom: "1px solid var(--border)",
                                display: "flex",
                                alignItems: "center",
                                gap: 8,
                                cursor: "pointer",
                                background: checked ? "color-mix(in oklab, var(--accent) 5%, transparent)" : "transparent",
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleField(f.name)}
                                style={{ accentColor: "var(--accent)" }}
                              />
                              <span className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
                                {f.name}
                              </span>
                              {renderTypeRef(f.type)}
                              {f.required && (
                                <span style={{ fontSize: 10, fontWeight: 700, color: "var(--rose)", textTransform: "uppercase" }}>
                                  non-null
                                </span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Live GraphQL Document + cURL */}
                  <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
                    <div
                      style={{
                        padding: "9px 14px",
                        background: "var(--bg)",
                        borderBottom: "1px solid var(--border)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <span className="section-title" style={{ margin: 0 }}>
                        GraphQL Document
                      </span>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ fontSize: 11, padding: "2px 8px" }}
                          onClick={() => copyText("doc", docSnippet)}
                        >
                          {copiedKey === "doc" ? <Check size={11} color="var(--emerald)" /> : <Copy size={11} />}
                          {copiedKey === "doc" ? "Copied" : "Copy query"}
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ fontSize: 11, padding: "2px 8px" }}
                          onClick={() => copyText("curl", curlSnippet)}
                        >
                          {copiedKey === "curl" ? <Check size={11} color="var(--emerald)" /> : <Copy size={11} />}
                          {copiedKey === "curl" ? "Copied cURL" : "Copy cURL"}
                        </button>
                      </div>
                    </div>
                    <pre
                      className="mono"
                      style={{
                        margin: 0,
                        padding: "12px 14px",
                        fontSize: 12,
                        lineHeight: 1.55,
                        overflowX: "auto",
                        background: "var(--surface)",
                      }}
                    >
                      {docSnippet}
                    </pre>
                  </div>
                </>
              );
            })()}

            {/* View 3: Type Definition (Object / Input / Enum) */}
            {current.kind === "type" && (() => {
              const typeDef = index.types.get(current.typeName);
              if (!typeDef) {
                return (
                  <div className="section-card" style={{ fontSize: 13, color: "var(--text-faint)" }}>
                    Type <code className="mono">{current.typeName}</code> has no extracted fields.
                  </div>
                );
              }
              const kb = kindBadgeStyle(typeDef.kind);
              const typeSdl = generateTypeSdl(typeDef);
              return (
                <>
                  <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
                    <div
                      style={{
                        padding: "12px 16px",
                        background: "var(--bg)",
                        borderBottom: "1px solid var(--border)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        flexWrap: "wrap",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span
                          className="mono"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 800,
                            padding: "2px 7px",
                            borderRadius: 4,
                            background: kb.bg,
                            color: kb.fg,
                          }}
                        >
                          {kb.label}
                        </span>
                        <span className="mono" style={{ fontSize: 16, fontWeight: 800 }}>
                          {typeDef.name}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ fontSize: 11, padding: "3px 8px" }}
                        onClick={() => copyText("type-sdl", typeSdl)}
                      >
                        {copiedKey === "type-sdl" ? <Check size={11} color="var(--emerald)" /> : <Copy size={11} />}
                        {copiedKey === "type-sdl" ? "Copied SDL" : "Copy SDL"}
                      </button>
                    </div>

                    {typeDef.fields.length === 0 ? (
                      <div style={{ padding: 14, fontSize: 12.5, color: "var(--text-faint)" }}>
                        No fields extracted for <code className="mono">{typeDef.name}</code>.
                      </div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column" }}>
                        {typeDef.fields.map((f) => (
                          <div
                            key={f.name}
                            style={{
                              padding: "9px 16px",
                              borderBottom: "1px solid var(--border)",
                              display: "flex",
                              alignItems: "center",
                              gap: 8,
                              flexWrap: "wrap",
                            }}
                          >
                            <span className="mono" style={{ fontSize: 12.5, fontWeight: 700 }}>
                              {f.name}
                            </span>
                            {typeDef.kind !== "enum" && renderTypeRef(f.type)}
                            {f.required && (
                              <span style={{ fontSize: 10, fontWeight: 700, color: "var(--rose)", textTransform: "uppercase" }}>
                                required
                              </span>
                            )}
                            {f.description && (
                              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{f.description}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Used By Backlinks */}
                  {typeDef.usedBy.length > 0 && (
                    <div className="section-card" style={{ padding: 0, overflow: "hidden" }}>
                      <div style={{ padding: "9px 14px", background: "var(--bg)", borderBottom: "1px solid var(--border)" }}>
                        <span className="section-title" style={{ margin: 0 }}>
                          Used By ({typeDef.usedBy.length})
                        </span>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column" }}>
                        {typeDef.usedBy.map((u) => {
                          const v = opVerb(u.operationType);
                          const mc = methodColor(v.method);
                          return (
                            <button
                              key={`${u.operationKey}:${u.role}`}
                              type="button"
                              onClick={() => navigateTo({ kind: "operation", operationKey: u.operationKey })}
                              style={{
                                border: "none",
                                borderBottom: "1px solid var(--border)",
                                background: "transparent",
                                padding: "9px 14px",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                cursor: "pointer",
                                textAlign: "left",
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <span
                                  className="mono"
                                  style={{
                                    fontSize: 9.5,
                                    fontWeight: 800,
                                    padding: "1px 5px",
                                    borderRadius: 4,
                                    background: mc.bg,
                                    color: mc.fg,
                                  }}
                                >
                                  {v.label}
                                </span>
                                <span className="mono" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)" }}>
                                  {u.operationName}
                                </span>
                                <span className="badge" style={{ fontSize: 10 }}>
                                  {u.role === "argument" ? "input" : "returns"}
                                </span>
                              </div>
                              <span className="mono" style={{ fontSize: 10.5, color: "var(--text-faint)" }}>
                                {u.endpointPath}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}

export type UnifiedSchemaBreadcrumb =
  | { kind: "op"; key: string; label: string }
  | { kind: "type"; typeName: string };

/**
 * Inline GraphQL Type Inspector rendered directly inside EntrypointsExplorer's unified detail canvas.
 */
export function GraphqlTypeInspectorView({
  index,
  typeName,
  trail,
  onSelectType,
  onSelectOperation,
  onSelectBreadcrumb,
  onBack,
}: {
  index: ReturnType<typeof buildGraphqlSchemaIndex>;
  typeName: string;
  trail: readonly UnifiedSchemaBreadcrumb[];
  onSelectType: (name: string) => void;
  onSelectOperation: (opKey: string) => void;
  onSelectBreadcrumb: (idx: number) => void;
  onBack: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const typeDef = index.types.get(typeName);

  const renderTypeRef = (rawType?: string) => {
    if (!rawType) return null;
    const base = unwrapGraphqlTypeName(rawType);
    const known = index.types.get(base);
    if (known) {
      return (
        <button
          type="button"
          className="mono"
          onClick={() => onSelectType(known.name)}
          style={{
            fontSize: 11,
            fontWeight: 600,
            padding: "1px 6px",
            borderRadius: 4,
            border: "1px solid color-mix(in oklab, var(--accent) 30%, transparent)",
            background: "var(--accent-soft)",
            color: "var(--accent)",
            cursor: "pointer",
          }}
        >
          {rawType}
        </button>
      );
    }
    return (
      <span
        className="mono"
        style={{
          fontSize: 11,
          padding: "1px 6px",
          borderRadius: 4,
          background: "var(--surface-muted)",
          color: "var(--text-muted)",
        }}
      >
        {rawType}
      </span>
    );
  };

  if (!typeDef) {
    return (
      <div className="ep-card" style={{ fontSize: 13, color: "var(--text-faint)" }}>
        Type <code className="mono">{typeName}</code> has no extracted fields.
      </div>
    );
  }

  const kb = kindBadgeStyle(typeDef.kind);
  const typeSdl = generateTypeSdl(typeDef);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      {/* Breadcrumb bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", fontSize: 12 }}>
        <button
          type="button"
          className="icon-btn"
          style={{ padding: "2px 7px", fontSize: 11 }}
          onClick={onBack}
          title="Back"
        >
          <ArrowLeft size={12} /> Back
        </button>
        {trail.map((crumb, idx) => {
          const isLast = idx === trail.length - 1;
          const label = crumb.kind === "op" ? crumb.label : crumb.typeName;
          return (
            <span key={`${idx}-${label}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <ChevronRight size={12} color="var(--text-faint)" />
              <button
                type="button"
                disabled={isLast}
                onClick={() => onSelectBreadcrumb(idx)}
                className="mono"
                style={{
                  border: "none",
                  background: "transparent",
                  padding: "1px 4px",
                  fontSize: 12,
                  fontWeight: isLast ? 700 : 500,
                  color: isLast ? "var(--text)" : "var(--accent)",
                  cursor: isLast ? "default" : "pointer",
                }}
              >
                {label}
              </button>
            </span>
          );
        })}
      </div>

      {/* Type Definition Card */}
      <div className="ep-card" style={{ padding: 0, overflow: "hidden" }}>
        <div
          style={{
            padding: "12px 16px",
            background: "var(--bg)",
            borderBottom: "1px solid var(--border)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span
              className="mono"
              style={{
                fontSize: 10.5,
                fontWeight: 800,
                padding: "2px 7px",
                borderRadius: 4,
                background: kb.bg,
                color: kb.fg,
              }}
            >
              {kb.label}
            </span>
            <span className="mono" style={{ fontSize: 16, fontWeight: 800 }}>
              {typeDef.name}
            </span>
            <span style={{ fontSize: 11.5, color: "var(--text-faint)" }}>
              {typeDef.fields.length} {typeDef.fields.length === 1 ? "field" : "fields"}
            </span>
          </div>
          <button
            type="button"
            className="icon-btn"
            style={{ fontSize: 11, padding: "3px 8px" }}
            onClick={() => {
              navigator.clipboard?.writeText(typeSdl).catch(() => {});
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
          >
            {copied ? <Check size={11} color="var(--emerald)" /> : <Copy size={11} />}
            {copied ? "Copied SDL" : "Copy SDL"}
          </button>
        </div>

        {typeDef.fields.length === 0 ? (
          <div style={{ padding: 14, fontSize: 12.5, color: "var(--text-faint)" }}>
            No fields extracted for <code className="mono">{typeDef.name}</code>.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column" }}>
            {typeDef.fields.map((f, idx) => (
              <div
                key={f.name}
                style={{
                  padding: "9px 16px",
                  borderBottom: idx < typeDef.fields.length - 1 ? "1px solid var(--border)" : "none",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <span className="mono" style={{ fontSize: 12.5, fontWeight: 700 }}>
                  {f.name}
                </span>
                {typeDef.kind !== "enum" && renderTypeRef(f.type)}
                {f.required && (
                  <span style={{ fontSize: 10, fontWeight: 700, color: "var(--rose)", textTransform: "uppercase" }}>
                    required
                  </span>
                )}
                {f.description && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{f.description}</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Used By Backlinks */}
      {typeDef.usedBy.length > 0 && (
        <div className="ep-card" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ padding: "9px 14px", background: "var(--bg)", borderBottom: "1px solid var(--border)" }}>
            <span className="section-title" style={{ margin: 0 }}>
              Used By ({typeDef.usedBy.length})
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {typeDef.usedBy.map((u, idx) => {
              const v = opVerb(u.operationType);
              const mc = methodColor(v.method);
              return (
                <button
                  key={`${u.operationKey}:${u.role}`}
                  type="button"
                  onClick={() => onSelectOperation(u.operationKey)}
                  style={{
                    border: "none",
                    borderBottom: idx < typeDef.usedBy.length - 1 ? "1px solid var(--border)" : "none",
                    background: "transparent",
                    padding: "9px 14px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span
                      className="mono"
                      style={{
                        fontSize: 9.5,
                        fontWeight: 800,
                        padding: "1px 5px",
                        borderRadius: 4,
                        background: mc.bg,
                        color: mc.fg,
                      }}
                    >
                      {v.label}
                    </span>
                    <span className="mono" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text)" }}>
                      {u.operationName}
                    </span>
                    <span className="badge" style={{ fontSize: 10 }}>
                      {u.role === "argument" ? "input" : "returns"}
                    </span>
                  </div>
                  <span className="mono" style={{ fontSize: 10.5, color: "var(--text-faint)" }}>
                    {u.endpointPath}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Inline GraphQL SDL panel rendered directly inside EntrypointsExplorer's unified detail canvas.
 */
export function GraphqlSdlView({
  index,
  onBack,
}: {
  index: ReturnType<typeof buildGraphqlSchemaIndex>;
  onBack: () => void;
}) {
  const [selectedMount, setSelectedMount] = useState<string>("ALL");
  const [copied, setCopied] = useState(false);
  const sdl = useMemo(
    () => generateGraphqlSdl(index, selectedMount === "ALL" ? undefined : selectedMount),
    [index, selectedMount],
  );

  return (
    <div className="ep-card" style={{ padding: 0, overflow: "hidden" }}>
      <div
        style={{
          padding: "10px 14px",
          background: "var(--bg)",
          borderBottom: "1px solid var(--border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="icon-btn"
            style={{ fontSize: 11, padding: "2px 7px" }}
            onClick={onBack}
          >
            <ArrowLeft size={12} /> Back
          </button>
          <span className="section-title" style={{ margin: 0 }}>
            GraphQL Schema SDL
          </span>
          {index.mounts.length > 1 && (
            <div className="pill-group">
              <button
                type="button"
                className={`icon-btn ${selectedMount === "ALL" ? "active" : ""}`}
                style={{ fontSize: 10.5, padding: "2px 7px" }}
                onClick={() => setSelectedMount("ALL")}
              >
                All mounts
              </button>
              {index.mounts.map((m) => (
                <button
                  key={m.endpointPath}
                  type="button"
                  className={`icon-btn mono ${selectedMount === m.endpointPath ? "active" : ""}`}
                  style={{ fontSize: 10.5, padding: "2px 7px" }}
                  onClick={() => setSelectedMount(m.endpointPath)}
                >
                  {m.endpointPath}
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          className="icon-btn"
          style={{ fontSize: 11.5, padding: "3px 9px" }}
          onClick={() => {
            navigator.clipboard?.writeText(sdl).catch(() => {});
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
        >
          {copied ? <Check size={12} color="var(--emerald)" /> : <Copy size={12} />}
          {copied ? "Copied SDL" : "Copy SDL"}
        </button>
      </div>
      <pre
        className="mono"
        style={{
          margin: 0,
          padding: "14px 16px",
          fontSize: 12,
          lineHeight: 1.55,
          maxHeight: "calc(100vh - 280px)",
          overflow: "auto",
          background: "var(--surface)",
          color: "var(--text)",
        }}
      >
        {sdl}
      </pre>
    </div>
  );
}
