import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import type { ApiFieldSpec, ApiParamSpec, RichEndpointSpec } from "../ApiReferenceView";
import type { EntrypointItem } from "./model";

type DisplayField = ApiFieldSpec | ApiParamSpec;

function formatFieldType(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof parsed.array === "string") return `${parsed.array}[]`;
      if (parsed.array && typeof parsed.array === "object") return "object[]";
      if (parsed.type === "array" && typeof parsed.items === "string") return `${parsed.items}[]`;
      if (typeof parsed.ref === "string") return parsed.ref.replace(/^schema:[^/]+\//, "");
      if (typeof parsed.map === "string") return `Record<string, ${parsed.map}>`;
    } catch {
      // fall through
    }
  }
  return raw;
}

/**
 * Return a short, human-meaningful domain type name (e.g. `PlaceOrderRequest`) when the schema ID
 * is a real domain type, or `undefined` when it's an auto-generated synthetic route slug
 * like `schema:payment/payment-grpc-oteldemo-paymentservice-authorizehold-request`.
 */
function meaningfulSchemaLabel(schemaId?: string): string | undefined {
  if (!schemaId) return undefined;
  const stripped = schemaId.replace(/^schema:[^/]+\//, "").replace(/^schema:/, "").trim();
  if (!stripped) return undefined;
  // Synthetic slugs contain HTTP/gRPC verbs or long hyphenated route segments
  const lower = stripped.toLowerCase();
  if (
    /(^|[-_])(get|post|put|patch|delete|grpc|rpc|op-route|api)([-_]|$)/.test(lower) ||
    stripped.length > 36
  ) {
    return undefined;
  }
  // If already PascalCase / camelCase with no hyphens (e.g. PlaceOrderRequest), keep it as-is
  if (/^[A-Za-z][A-Za-z0-9]+$/.test(stripped) && /[A-Z]/.test(stripped)) {
    return stripped;
  }
  const tokens = stripped.split(/[-_]+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 3) return undefined;
  return tokens.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

function diffMeta(kind?: "added" | "modified" | "removed"): {
  label: string;
  badgeClass: string;
  accentColor: string;
  bg: string;
} | null {
  if (kind === "added") {
    return { label: "+ Added", badgeClass: "emerald", accentColor: "var(--emerald)", bg: "var(--emerald-soft)" };
  }
  if (kind === "modified") {
    return { label: "~ Updated", badgeClass: "amber", accentColor: "var(--amber)", bg: "var(--amber-soft)" };
  }
  if (kind === "removed") {
    return { label: "- Removed", badgeClass: "rose", accentColor: "var(--rose)", bg: "var(--rose-soft)" };
  }
  return null;
}

function FieldRows({ fields }: { fields: readonly DisplayField[] }) {
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {fields.map((f, idx) => {
        const diffKind = "diffKind" in f ? f.diffKind : undefined;
        const dm = diffMeta(diffKind);
        const isRemoved = diffKind === "removed";
        return (
          <div
            key={`${f.name}-${idx}`}
            style={{
              padding: dm ? "8px 10px" : "8px 4px",
              borderBottom: idx < fields.length - 1 ? "1px solid var(--border)" : "none",
              borderLeft: dm ? `3px solid ${dm.accentColor}` : "none",
              background: dm ? dm.bg : undefined,
              borderRadius: dm ? 4 : undefined,
              marginBottom: dm && idx < fields.length - 1 ? 3 : undefined,
              display: "flex",
              flexDirection: "column",
              gap: 3,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              <span
                className="mono"
                style={{
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: isRemoved ? "var(--rose-ink)" : "var(--text)",
                  textDecoration: isRemoved ? "line-through" : undefined,
                  opacity: isRemoved ? 0.85 : 1,
                }}
              >
                {f.name}
              </span>
              <span
                className="mono"
                style={{
                  fontSize: 10.5,
                  padding: "1px 6px",
                  borderRadius: 4,
                  background: "var(--surface-muted)",
                  color: "var(--text-muted)",
                }}
              >
                {formatFieldType(f.type)}
              </span>
              {f.required && !isRemoved && (
                <span style={{ fontSize: 10, fontWeight: 700, color: "var(--rose)", textTransform: "uppercase", letterSpacing: "0.03em" }}>
                  required
                </span>
              )}
              {dm && (
                <span className={`badge ${dm.badgeClass}`} style={{ fontSize: 10, padding: "1px 6px" }}>
                  {dm.label}
                </span>
              )}
            </div>
            {f.description && (
              <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.45 }}>{f.description}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Compact 1-line Request Signature bar that expands in place to show Parameters & Request Body
 * without pushing the Execution Spine off-screen.
 */
export function RequestSignatureCard({ ep }: { ep: RichEndpointSpec }) {
  const reqDiffCount = (ep.requestBody?.fields ?? []).filter((f) => Boolean(f.diffKind)).length;
  const hasRequestDiff = reqDiffCount > 0;
  const [expanded, setExpanded] = useState(hasRequestDiff);

  useEffect(() => {
    if (hasRequestDiff) setExpanded(true);
  }, [ep.id, hasRequestDiff]);

  const params = ep.parameters ?? [];
  const pathParams = params.filter((p) => p.in === "path");
  const queryParams = params.filter((p) => p.in === "query");
  const headerParams = params.filter((p) => p.in === "header" || p.in === "cookie");

  const paramCount = pathParams.length + queryParams.length + headerParams.length;
  const bodyFieldCount = ep.requestBody?.fields.length ?? 0;
  const hasDetails = paramCount > 0 || Boolean(ep.requestBody);

  if (!hasDetails) return null;

  const summaryParts: string[] = [];
  if (pathParams.length > 0) summaryParts.push(`${pathParams.length} path`);
  if (queryParams.length > 0) summaryParts.push(`${queryParams.length} query`);
  if (headerParams.length > 0) summaryParts.push(`${headerParams.length} header`);
  const reqSchemaLabel = meaningfulSchemaLabel(ep.requestBody?.schemaId);
  if (ep.requestBody) {
    const fieldLabel = bodyFieldCount > 0 ? `${bodyFieldCount} ${bodyFieldCount === 1 ? "field" : "fields"}` : "body";
    summaryParts.push(reqSchemaLabel ? `${reqSchemaLabel} (${fieldLabel})` : `Request Fields (${bodyFieldCount})`);
  }

  return (
    <div className="ep-card" style={{ padding: "11px 16px" }}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        style={{
          width: "100%",
          background: "none",
          border: "none",
          padding: 0,
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          textAlign: "left",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0 }}>
          {expanded ? <ChevronDown size={14} color="var(--text-faint)" /> : <ChevronRight size={14} color="var(--text-faint)" />}
          <span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-faint)" }}>
            Request
          </span>
          <span className="mono" style={{ fontSize: 12, color: "var(--text)", fontWeight: 600 }}>
            {summaryParts.join(" · ")}
          </span>
          {hasRequestDiff && (
            <span className="badge amber" style={{ fontSize: 10, padding: "1px 6px" }}>
              {reqDiffCount} {reqDiffCount === 1 ? "field change" : "field changes"}
            </span>
          )}
        </div>
        <span style={{ fontSize: 11, color: "var(--text-faint)", flexShrink: 0 }}>
          {expanded ? "Hide schema" : "Inspect fields"}
        </span>
      </button>

      {expanded && (
        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 14 }}>
          {pathParams.length > 0 && (
            <div>
              <div className="section-title">Path Parameters</div>
              <FieldRows fields={pathParams} />
            </div>
          )}
          {queryParams.length > 0 && (
            <div>
              <div className="section-title">Query Parameters</div>
              <FieldRows fields={queryParams} />
            </div>
          )}
          {headerParams.length > 0 && (
            <div>
              <div className="section-title">Headers</div>
              <FieldRows fields={headerParams} />
            </div>
          )}
          {ep.requestBody && (
            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 6 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flexWrap: "wrap" }}>
                  <div className="section-title" style={{ margin: 0 }}>
                    Request Fields ({ep.requestBody.fields.length})
                  </div>
                  {reqSchemaLabel && (
                    <span className="badge mono" style={{ fontSize: 10.5 }} title={ep.requestBody.schemaId}>
                      {reqSchemaLabel}
                    </span>
                  )}
                </div>
                <span
                  className="mono"
                  style={{ fontSize: 10.5, color: "var(--text-faint)", whiteSpace: "nowrap", flexShrink: 0 }}
                >
                  {ep.requestBody.contentType}
                </span>
              </div>
              {ep.requestBody.fields.length > 0 ? (
                <FieldRows fields={ep.requestBody.fields} />
              ) : (
                <div style={{ fontSize: 12, color: "var(--text-faint)" }}>Untyped / binary payload.</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Unified Responses & Failure Modes section: combines OpenAPI responses + handler failures,
 * highlights matching RETURN steps in the Execution Spine, and tags synthesized errors as `inferred`.
 */
export function ResponsesSection({
  item,
  activeStatus,
  onSelectStatus,
}: {
  item: EntrypointItem;
  activeStatus: string;
  onSelectStatus: (status: string) => void;
}) {
  const responses = item.richEndpoint?.responses ?? [];
  const failures = item.handler?.failures ?? [];

  if (responses.length === 0 && failures.length === 0) return null;

  const activeResp = responses.find((r) => r.status === activeStatus) ?? responses[0];
  const isInferredResp =
    activeResp &&
    activeResp.fields.length === 0 &&
    (activeResp.status === "400" || activeResp.status === "401") &&
    !failures.some((f) => String(f.return) === activeResp.status);

  const statusTone = (code: string) => {
    const n = Number(code);
    if (n >= 200 && n < 300) return "emerald";
    if (n >= 400 && n < 500) return "amber";
    if (n >= 500) return "rose";
    return "";
  };

  return (
    <div className="ep-card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
        <div className="section-title" style={{ margin: 0 }}>
          Responses &amp; Failure Modes
        </div>
        {responses.length > 0 && (
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
            {responses.map((r) => {
              const selected = activeResp?.status === r.status;
              return (
                <button
                  key={r.status}
                  type="button"
                  onClick={() => onSelectStatus(r.status)}
                  className={`badge ${selected ? statusTone(r.status) : ""}`}
                  style={{
                    cursor: "pointer",
                    border: selected ? "1px solid currentColor" : "1px solid var(--border)",
                    background: selected ? undefined : "var(--bg)",
                    fontFamily: "var(--mono)",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {r.status}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {activeResp && (() => {
        const respSchemaLabel = meaningfulSchemaLabel(activeResp.schemaId);
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span className={`badge ${statusTone(activeResp.status)} mono`}>{activeResp.status}</span>
              <span style={{ fontSize: 12.5, color: "var(--text-muted)" }}>{activeResp.description}</span>
              {activeResp.fields.length > 0 && (
                <span style={{ fontSize: 11.5, color: "var(--text-faint)", fontWeight: 600 }}>
                  · Response Fields ({activeResp.fields.length})
                </span>
              )}
              {respSchemaLabel && (
                <span className="badge mono" style={{ fontSize: 10.5 }} title={activeResp.schemaId}>
                  {respSchemaLabel}
                </span>
              )}
              {isInferredResp && <span className="ep-inferred-tag" title="Default status code">default</span>}
            </div>
            {activeResp.fields.length > 0 && <FieldRows fields={activeResp.fields} />}
          </div>
        );
      })()}

      {failures.length > 0 && (
        <div style={{ marginTop: responses.length > 0 ? 12 : 0, paddingTop: responses.length > 0 ? 12 : 0, borderTop: responses.length > 0 ? "1px solid var(--border)" : "none" }}>
          <div className="section-title" style={{ color: "var(--step-fail)" }}>
            Failure Cases ({failures.length})
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {failures.map((f) => (
              <div
                key={f.id}
                onClick={() => f.return !== undefined && onSelectStatus(String(f.return))}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 10px",
                  borderRadius: 7,
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  fontSize: 12,
                  cursor: f.return !== undefined ? "pointer" : "default",
                }}
              >
                <span style={{ color: "var(--text-muted)" }}>
                  <span className="mono" style={{ color: "var(--step-fail)", marginRight: 6 }}>#!{f.id}</span>
                  {f.when}
                </span>
                {f.return !== undefined && <span className="badge rose mono">{f.return}</span>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
