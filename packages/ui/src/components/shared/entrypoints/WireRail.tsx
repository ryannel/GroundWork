import { Check, Clock, Copy, Database, Layers, MessageSquare, Monitor, Radio, Send, Zap } from "lucide-react";
import { useState } from "react";
import type { SpacePayload } from "../../../types";
import { buildCurlExample, buildSampleJson } from "../ApiReferenceView";
import { EntityLink } from "../EntityLink";
import type { EntrypointItem } from "./model";

function CopyBtn({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard?.writeText(text).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        background: "transparent",
        border: "1px solid var(--code-border)",
        borderRadius: 5,
        padding: "2px 7px",
        color: copied ? "var(--emerald)" : "var(--code-text)",
        fontSize: 10.5,
        cursor: "pointer",
      }}
    >
      {copied ? <Check size={11} /> : <Copy size={11} />}
      {copied ? "Copied" : label}
    </button>
  );
}

/**
 * Bottom Contextual Wire Strip — adapts per trigger kind in a responsive 2-column grid
 * below Execution Logic so the main contract & timeline views get full width:
 * - HTTP: Copyable cURL + synced Response JSON + Request JSON (using theme --code-bg tokens)
 * - WebSocket: Handshake / wscat snippet + Downstream Touches
 * - Subscription: Event envelope, consumer group, and Publishers
 * - Job: Schedule & policy + Downstream Touches
 * - Screen: Route + API Calls Triggered
 * - Procedure: Called By handlers + Downstream Touches
 */
export function WireRail({
  item,
  space,
  activeStatus,
  onSelectStatus,
  onNavigate,
  onSelectEntryKey,
}: {
  item: EntrypointItem;
  space?: SpacePayload;
  activeStatus: string;
  onSelectStatus?: (status: string) => void;
  onNavigate: (id: string) => void;
  onSelectEntryKey?: (key: string) => void;
}) {
  const [reqTab, setReqTab] = useState<"curl" | "json">("curl");

  // 1. HTTP / GraphQL / gRPC / RPC: Tabbed Request (cURL | JSON) + Status-tabbed Response JSON (synced with activeStatus)
  if ((item.kind === "http" || item.kind === "graphql") && item.richEndpoint) {
    const ep = item.richEndpoint;
    if (ep.graphql?.operationType === "endpoint") {
      const endpointPath = ep.graphql.endpointPath.startsWith("/")
        ? ep.graphql.endpointPath
        : `/${ep.graphql.endpointPath}`;
      const gqlCurl = `curl -X POST "https://api.example.com${endpointPath}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"query":"{ __typename }"}'`;
      return (
        <div className="ep-wire-rail">
          <div className="ep-code-card">
            <div className="ep-code-hdr">
              <span>GraphQL Endpoint (cURL)</span>
              <CopyBtn text={gqlCurl} />
            </div>
            <pre className="ep-code-pre">{gqlCurl}</pre>
          </div>
          <DownstreamLinksCard item={item} onNavigate={onNavigate} />
        </div>
      );
    }

    const activeResp = ep.responses.find((r) => r.status === activeStatus) ?? ep.responses[0];
    const reqJson = ep.requestBody && ep.requestBody.fields.length > 0 ? buildSampleJson(ep.requestBody.fields) : null;
    const respJson = activeResp && activeResp.fields.length > 0 ? buildSampleJson(activeResp.fields) : null;
    const verbUp = item.verb.toUpperCase();
    const isGraphql = item.kind === "graphql";
    const isRpc = !isGraphql && (verbUp === "GRPC" || verbUp === "RPC" || !item.pathOrName.startsWith("/"));
    const rpcTarget = item.pathOrName.replace(/^\/+/, "");
    const requestExample = isGraphql
      ? buildCurlExample(ep)
      : isRpc
        ? `grpcurl -d '${reqJson ? reqJson.replace(/\s+/g, " ").trim() : "{}"}' \\\n  localhost:50051 \\\n  ${rpcTarget}`
        : buildCurlExample({ ...ep, method: verbUp, path: item.pathOrName });

    const effectiveReqTab = reqTab === "json" && !reqJson ? "curl" : reqTab;
    const reqSnippet = effectiveReqTab === "json" && reqJson ? reqJson : requestExample;

    return (
      <div className="ep-wire-rail">
        <div className="ep-code-card">
          <div className="ep-code-hdr">
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                className={`ep-code-tab ${effectiveReqTab === "curl" ? "active" : ""}`}
                onClick={() => setReqTab("curl")}
              >
                {isGraphql ? "GraphQL cURL" : isRpc ? "gRPC" : "cURL"}
              </button>
              {reqJson && (
                <button
                  type="button"
                  className={`ep-code-tab ${effectiveReqTab === "json" ? "active" : ""}`}
                  onClick={() => setReqTab("json")}
                >
                  {isGraphql ? "Input Variables" : "Request JSON"}
                </button>
              )}
            </div>
            <CopyBtn text={reqSnippet} />
          </div>
          <pre className="ep-code-pre">{reqSnippet}</pre>
        </div>

        {activeResp && (
          <div className="ep-code-card">
            <div className="ep-code-hdr">
              <div style={{ display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                <span style={{ marginRight: 2 }}>Response</span>
                {ep.responses.map((r) => {
                  const selected = r.status === activeResp.status;
                  return (
                    <button
                      key={r.status}
                      type="button"
                      className={`ep-code-tab mono ${selected ? "active" : ""}`}
                      onClick={() => onSelectStatus?.(r.status)}
                    >
                      {r.status}
                    </button>
                  );
                })}
              </div>
              {respJson && <CopyBtn text={respJson} />}
            </div>
            {respJson ? (
              <pre className="ep-code-pre">{respJson}</pre>
            ) : (
              <div style={{ padding: "12px 14px", fontSize: 11.5, color: "var(--text-faint)" }}>
                {activeResp.schemaId
                  ? `${activeResp.status} ${activeResp.description} (${activeResp.schemaId} — no fields extracted)`
                  : `${activeResp.status} ${activeResp.description} — no body fields documented`}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // 2. WebSocket: handshake snippet + touches
  if (item.kind === "websocket") {
    const wsSnippet = `wscat -c "wss://api.example.com${item.pathOrName.split(" ")[0]}" \\\n  -H "Authorization: Bearer <TOKEN>"`;
    return (
      <div className="ep-wire-rail">
        <div className="ep-code-card">
          <div className="ep-code-hdr">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Radio size={12} /> WebSocket Handshake
              <span className="ep-inferred-tag">sample</span>
            </span>
            <CopyBtn text={wsSnippet} />
          </div>
          <pre className="ep-code-pre">{wsSnippet}</pre>
        </div>
        <DownstreamLinksCard item={item} onNavigate={onNavigate} />
      </div>
    );
  }

  // 3. Subscription: Event details + Publishers
  if (item.kind === "subscription") {
    const publishers = (space?.edges ?? []).filter(
      (e) => e.kind === "publish" && (e.via === item.topicMessage || e.to === item.topicMessage),
    );
    return (
      <div className="ep-wire-rail">
        <div className="ep-card">
          <div className="section-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <MessageSquare size={12} /> Event Subscription
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12.5 }}>
            {item.topicMessage && (
              <div>
                <div style={{ fontSize: 10.5, color: "var(--text-faint)", marginBottom: 3 }}>Message</div>
                <EntityLink id={item.topicMessage} onOpen={onNavigate} />
              </div>
            )}
            {item.consumerGroup && (
              <div>
                <div style={{ fontSize: 10.5, color: "var(--text-faint)", marginBottom: 2 }}>Consumer Group</div>
                <span className="mono">{item.consumerGroup}</span>
              </div>
            )}
            {publishers.length > 0 && (
              <div>
                <div style={{ fontSize: 10.5, color: "var(--text-faint)", marginBottom: 4 }}>Published By</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {[...new Set(publishers.map((p) => p.from))].map((fromId) => (
                    <EntityLink key={fromId} id={fromId} variant="neutral" onOpen={onNavigate} />
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
        <DownstreamLinksCard item={item} onNavigate={onNavigate} />
      </div>
    );
  }

  // 4. Job: Schedule & policy
  if (item.kind === "job") {
    return (
      <div className="ep-wire-rail">
        <div className="ep-card">
          <div className="section-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Clock size={12} /> Schedule &amp; Trigger
          </div>
          <div className="mono" style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>
            {item.schedule ?? item.title}
          </div>
        </div>
        <DownstreamLinksCard item={item} onNavigate={onNavigate} />
      </div>
    );
  }

  // 5. Procedure: Called By + Downstream Touches
  if (item.kind === "procedure") {
    return (
      <div className="ep-wire-rail">
        <div className="ep-card">
          <div className="section-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Layers size={12} /> Called By ({item.calledBy.length})
          </div>
          {item.calledBy.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--text-faint)" }}>
              Not currently invoked by any handler.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {item.calledBy.map((c) => (
                <button
                  key={c.handlerId}
                  type="button"
                  className="entity-link"
                  style={{ justifyContent: "space-between", width: "100%" }}
                  onClick={() => (onSelectEntryKey ? onSelectEntryKey(c.handlerId) : onNavigate(c.handlerId))}
                >
                  <span>{c.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <DownstreamLinksCard item={item} onNavigate={onNavigate} />
      </div>
    );
  }

  // 6. Screen / Interaction
  return (
    <div className="ep-wire-rail">
      <div className="ep-card">
        <div className="section-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Monitor size={12} /> Screen Trigger
        </div>
        <div className="mono" style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>
          {item.screenRoute ?? item.pathOrName}
        </div>
      </div>
      <DownstreamLinksCard item={item} onNavigate={onNavigate} />
    </div>
  );
}

function DownstreamLinksCard({ item, onNavigate }: { item: EntrypointItem; onNavigate: (id: string) => void }) {
  if (item.touches.length === 0) return null;
  return (
    <div className="ep-card">
      <div className="section-title">Downstream Targets ({item.touches.length})</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
        {item.touches.map((t) => (
          <div key={`${t.kind}:${t.owner}`} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <EntityLink id={t.targetId} label={t.owner} variant="neutral" onOpen={onNavigate} />
            <span className="mono" style={{ fontSize: 11, color: "var(--text-faint)", fontVariantNumeric: "tabular-nums" }}>
              {t.kind === "data"
                ? `${t.reads ? `R${t.reads}` : ""}${t.reads && t.writes ? " " : ""}${t.writes ? `W${t.writes}` : ""}`
                : t.kind === "call"
                  ? `${t.count} call${t.count === 1 ? "" : "s"}`
                  : `${t.count} pub`}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
