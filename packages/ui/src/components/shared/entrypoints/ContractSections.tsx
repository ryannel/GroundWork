import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import type { RichEndpointSpec, RichFieldSpec } from "../ApiReferenceView";
import type { EntrypointItem } from "./model";

function FieldRows({ fields }: { fields: readonly RichFieldSpec[] }) {
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {fields.map((f, idx) => (
        <div
          key={`${f.name}-${idx}`}
          style={{
            padding: "8px 4px",
            borderBottom: idx < fields.length - 1 ? "1px solid var(--border)" : "none",
            display: "flex",
            flexDirection: "column",
            gap: 3,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <span className="mono" style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>{f.name}</span>
            <span className="mono" style={{ fontSize: 10.5, padding: "1px 6px", borderRadius: 4, background: "var(--surface-muted)", color: "var(--text-muted)" }}>
              {f.type}
            </span>
            {f.required && (
              <span style={{ fontSize: 10, fontWeight: 700, color: "var(--rose)", textTransform: "uppercase", letterSpacing: "0.03em" }}>
                required
              </span>
            )}
            {f.enumValues && f.enumValues.length > 0 && (
              <span className="mono" style={{ fontSize: 10.5, color: "var(--text-faint)" }}>
                [{f.enumValues.slice(0, 5).join(" | ")}{f.enumValues.length > 5 ? " | …" : ""}]
              </span>
            )}
          </div>
          {f.description && (
            <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.45 }}>{f.description}</div>
          )}
          {f.children && f.children.length > 0 && (
            <div style={{ marginLeft: 14, paddingLeft: 10, borderLeft: "1.5px solid var(--border-strong)", marginTop: 4 }}>
              <FieldRows fields={f.children} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Compact 1-line Request Signature bar that expands in place to show Parameters & Request Body
 * without pushing the Execution Spine off-screen.
 */
export function RequestSignatureCard({ ep }: { ep: RichEndpointSpec }) {
  const [expanded, setExpanded] = useState(false);

  const paramCount = ep.pathParams.length + ep.queryParams.length + ep.headerParams.length;
  const bodyFieldCount = ep.requestBody?.fields.length ?? 0;
  const hasDetails = paramCount > 0 || Boolean(ep.requestBody);

  if (!hasDetails) return null;

  const summaryParts: string[] = [];
  if (ep.pathParams.length > 0) summaryParts.push(`${ep.pathParams.length} path`);
  if (ep.queryParams.length > 0) summaryParts.push(`${ep.queryParams.length} query`);
  if (ep.headerParams.length > 0) summaryParts.push(`${ep.headerParams.length} header`);
  if (ep.requestBody) {
    summaryParts.push(
      `${ep.requestBody.schemaName ?? "JSON body"}${bodyFieldCount > 0 ? ` {${bodyFieldCount}}` : ""}`,
    );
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
        </div>
        <span style={{ fontSize: 11, color: "var(--text-faint)", flexShrink: 0 }}>
          {expanded ? "Hide schema" : "Inspect fields"}
        </span>
      </button>

      {expanded && (
        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 14 }}>
          {ep.pathParams.length > 0 && (
            <div>
              <div className="section-title">Path Parameters</div>
              <FieldRows fields={ep.pathParams} />
            </div>
          )}
          {ep.queryParams.length > 0 && (
            <div>
              <div className="section-title">Query Parameters</div>
              <FieldRows fields={ep.queryParams} />
            </div>
          )}
          {ep.headerParams.length > 0 && (
            <div>
              <div className="section-title">Headers</div>
              <FieldRows fields={ep.headerParams} />
            </div>
          )}
          {ep.requestBody && (
            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                <div className="section-title" style={{ margin: 0 }}>
                  Request Body {ep.requestBody.schemaName ? `· ${ep.requestBody.schemaName}` : ""}
                </div>
                <span className="mono" style={{ fontSize: 10.5, color: "var(--text-faint)" }}>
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

      {activeResp && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className={`badge ${statusTone(activeResp.status)} mono`}>{activeResp.status}</span>
            <span style={{ fontSize: 12.5, color: "var(--text-muted)" }}>{activeResp.description}</span>
            {activeResp.schemaName && (
              <span className="mono" style={{ fontSize: 11, color: "var(--text-faint)" }}>
                · {activeResp.schemaName}
              </span>
            )}
            {isInferredResp && <span className="ep-inferred-tag" title="Synthesized default status, not explicitly declared in OpenAPI">inferred</span>}
          </div>
          {activeResp.fields.length > 0 && <FieldRows fields={activeResp.fields} />}
        </div>
      )}

      {failures.length > 0 && (
        <div style={{ marginTop: responses.length > 0 ? 12 : 0, paddingTop: responses.length > 0 ? 12 : 0, borderTop: responses.length > 0 ? "1px solid var(--border)" : "none" }}>
          <div className="section-title" style={{ color: "var(--step-fail)" }}>
            Modeled Failure Paths ({failures.length})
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
