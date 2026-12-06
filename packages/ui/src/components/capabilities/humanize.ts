import React from "react";
import type { LoadedCapabilityPayload, LoadedComponent, LoadedExternal, LoadedSystem, SpacePayload, StoreFile, TopicFile } from "../../types";

const ACRONYMS = new Set([
  "API", "APIs", "REST", "HTTP", "HTTPS", "GRPC", "GraphQL", "MCP", "SDK", "CLI", "FFI",
  "UI", "UX", "DB", "SQL", "DDL", "ER", "PK", "FK", "TTL", "LRU", "FIFO",
  "B2B", "B2C", "PO", "POs", "FX", "CRM", "SSO", "SAML", "SCIM", "OAuth", "OIDC", "JWT", "JWKS",
  "HMAC", "SHA256", "PKCS7", "RFC3161", "TSA", "TLS", "MTLS", "PII", "PCI", "GMV",
  "SLO", "SLOs", "SLA", "P50", "P95", "P99", "CPU", "GPU", "FPS", "CDN", "DNS", "URL", "ID", "IDs", "QR",
  "JSON", "YAML", "HTML", "CSS", "CSV", "PDF", "UUID", "UUIDs", "ULID", "ULIDs",
  "OpenFGA", "tRPC", "PostgreSQL", "CLM", "ERP", "MSA", "ACH", "EDI", "VP", "PM", "CEO", "CTO", "CFO",
  "RBAC", "ABAC", "CEL", "OK",
]);

const ACRONYM_MAP = new Map<string, string>(
  Array.from(ACRONYMS).map((a) => [a.toLowerCase(), a === "GRPC" ? "gRPC" : a]),
);

const ACTOR_ROLE_PATTERN =
  /(?:^|[-_\s])(vp[-_\s]?legal|enterprise[-_\s]?sender|recipient|buyer|shopper|signer|counsel|operator|admin|developer|partner|customer|user|reviewer|approver|analyst|manager|sender|finance[-_\s]?ops|risk[-_\s]?ops|desk)(?:$|[-_\s])/i;

/** Extract a clean field name and optional human source model name from references like `concept:payment-authorization.card_last4`. */
export function cleanFieldRef(raw: string): { readonly field: string; readonly sourceModel?: string } {
  const trimmed = raw.trim().replace(/^`+|`+$/g, "");
  const m = trimmed.match(/^(?:concept|projection|schema|table|record):([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_]+)$/);
  if (m) {
    return { field: m[2]!, sourceModel: humanizeId(m[1]!) };
  }
  if (trimmed.includes(":")) {
    const afterColon = trimmed.slice(trimmed.indexOf(":") + 1);
    if (afterColon.includes(".")) {
      const dot = afterColon.lastIndexOf(".");
      return {
        field: afterColon.slice(dot + 1),
        sourceModel: humanizeId(afterColon.slice(0, dot)),
      };
    }
    return { field: afterColon };
  }
  return { field: trimmed };
}

/** Replace stray internal `prefix:slug` or `concept:slug.field` tokens inside human-facing prose strings. */
export function humanizeProseIds(input: string): string {
  if (!input) return "";
  return input
    // `concept:payment-authorization.card_last4` -> `` `card_last4` ``
    .replace(
      /\b(?:concept|projection|schema):([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_]+)\b/g,
      (_m, _slug: string, field: string) => `\`${field}\``,
    )
    // `table:changelog` -> `` `changelog` table ``
    .replace(/\btable:([a-zA-Z0-9_.-]+)\b/g, (_m, tbl: string) => `\`${tbl}\` table`)
    // `service:checkout`, `store:accounting-db`, `topic:orders`, `actor:shopper`, `rule:...`, `invariant:...`
    .replace(
      /\b(actor|service|app|module|store|topic|cache|external|system|concept|projection|rule|invariant|question|risk|decision|change|e2e|contract-test|service-test):([a-zA-Z0-9_/-]+)\b/g,
      (_m, prefix: string, slug: string) => {
        const base = humanizeId(`${prefix}:${slug}`);
        if (prefix === "store" && !/\b(db|database|store|postgres|postgresql|redis|valkey|sqlite)\b/i.test(base)) {
          return `${base} Database`;
        }
        return base;
      },
    )
    .replace(/\bexpand-migrate-contract\b/gi, "Expand → Migrate → Contract")
    .replace(/\s->\s/g, " → ");
}
export function humanizeId(raw: string | undefined | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  const withoutPrefix = trimmed.includes(":") ? trimmed.slice(trimmed.indexOf(":") + 1) : trimmed;
  // Preserve route-like paths if starts with /
  if (withoutPrefix.startsWith("/")) return withoutPrefix;
  const leaf = withoutPrefix.includes("/") ? withoutPrefix.split("/").pop()! : withoutPrefix;
  // Split camelCase / PascalCase boundaries unless the token itself is a known mixed-case acronym
  const rawTokens = leaf.split(/[-_.\s]+/).filter(Boolean);
  const words: string[] = [];
  for (const tok of rawTokens) {
    if (ACRONYM_MAP.has(tok.toLowerCase())) {
      words.push(tok);
    } else {
      const split = tok
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .split(/\s+/)
        .filter(Boolean);
      words.push(...split);
    }
  }
  return words
    .map((word, idx) => {
      const mapped = ACRONYM_MAP.get(word.toLowerCase());
      if (mapped) return mapped;
      if (/^\d+$/.test(word)) return word;
      if (idx > 0 && ["and", "or", "to", "in", "on", "of", "for", "with", "via", "by"].includes(word.toLowerCase())) {
        return word.toLowerCase();
      }
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(" ");
}

export function isLikelyActorId(entityId: string): boolean {
  const trimmed = entityId.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("actor:")) return true;
  if (trimmed.includes(":")) return false;
  return ACTOR_ROLE_PATTERN.test(trimmed);
}

export type ResolvedNodeKind =
  | "actor"
  | "screen"
  | "app"
  | "service"
  | "module"
  | "store"
  | "cache"
  | "topic"
  | "external"
  | "system";

export interface ResolvedEntityMeta {
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly summary?: string;
  readonly kind: ResolvedNodeKind;
  readonly existsInSpace: boolean;
  readonly changeKind?: "added" | "modified" | "removed" | "unchanged";
  readonly system?: LoadedSystem;
  readonly component?: LoadedComponent;
  readonly store?: StoreFile;
  readonly topic?: TopicFile;
  readonly external?: LoadedExternal;
}

/**
 * Resolve any entity reference (`actor:*`, `screen:*`, `service:*`, `app:*`, `store:*`, `cache:*`, `topic:*`, `external:*`, `endpoint:*`)
 * against `capability.after_systems` + `space` into plain-English labels, summaries, and drill-down objects.
 */
export function resolveEntityMeta(
  space: SpacePayload,
  capability: LoadedCapabilityPayload | undefined,
  entityId: string,
): ResolvedEntityMeta {
  const baseIdsInSpace = new Set<string>();
  for (const sys of space.systems) {
    baseIdsInSpace.add(sys.id);
    for (const c of sys.components) {
      baseIdsInSpace.add(c.id);
      for (const sc of c.screens.screens ?? []) baseIdsInSpace.add(sc.id);
      for (const iface of c.contracts.interfaces ?? []) {
        baseIdsInSpace.add(iface.id);
        for (const ep of iface.entries) baseIdsInSpace.add(ep.id);
      }
    }
    for (const st of sys.stores) baseIdsInSpace.add(st.id);
    for (const tp of sys.topics) baseIdsInSpace.add(tp.id);
  }
  for (const ext of space.externals) baseIdsInSpace.add(ext.id);
  for (const st of space.unassigned_stores) baseIdsInSpace.add(st.id);
  for (const tp of space.unassigned_topics) baseIdsInSpace.add(tp.id);

  const diffMap = new Map<string, "added" | "modified" | "removed">();
  for (const d of capability?.diff ?? []) diffMap.set(d.entity_id, d.kind);
  for (const tc of capability?.topology?.components ?? []) {
    if (tc.change_kind !== "unchanged") diffMap.set(tc.target, tc.change_kind);
  }

  // Actor
  if (entityId.startsWith("actor:")) {
    const actor = space.config.actors?.find((a) => a.id === entityId);
    return {
      id: entityId,
      name: actor?.name ?? humanizeId(entityId),
      subtitle: "User / Caller",
      summary: actor?.summary,
      kind: "actor",
      existsInSpace: Boolean(actor),
    };
  }

  // Cache
  if (entityId.startsWith("cache:")) {
    const cache = capability?.data?.caches_and_ephemeral?.find((c) => c.id === entityId);
    return {
      id: entityId,
      name: humanizeId(entityId),
      subtitle: cache?.where ? `Cache (${humanizeId(cache.where)})` : "Cache",
      summary: cache ? `${cache.holds} · ${cache.ttl_and_invalidation}` : undefined,
      kind: "cache",
      existsInSpace: false,
      changeKind: cache?.change_kind ?? "added",
    };
  }

  const systems = capability?.after_systems ?? space.systems;

  // Screen (either in capability.design.screens or in component.screens)
  if (entityId.startsWith("screen:")) {
    const designScreen = capability?.design?.screens?.find((s) => s.screen === entityId);
    for (const sys of systems) {
      for (const comp of sys.components) {
        const sc = (comp.screens.screens ?? []).find((s) => s.id === entityId);
        if (sc) {
          return {
            id: entityId,
            name: designScreen?.title ?? sc.name ?? sc.route ?? humanizeId(entityId),
            subtitle: sc.route ? `Screen · ${sc.route}` : `Screen · ${comp.component.name}`,
            summary: designScreen?.summary,
            kind: "screen",
            existsInSpace: baseIdsInSpace.has(entityId) || baseIdsInSpace.has(comp.id),
            changeKind: designScreen?.change_kind ?? diffMap.get(entityId),
            system: sys,
            component: comp,
          };
        }
      }
    }
    return {
      id: entityId,
      name: designScreen?.title ?? humanizeId(entityId),
      subtitle: designScreen?.route ? `Screen · ${designScreen.route}` : "UI Screen",
      summary: designScreen?.summary,
      kind: "screen",
      existsInSpace: baseIdsInSpace.has(entityId),
      changeKind: designScreen?.change_kind ?? "added",
    };
  }

  // System / Component / Store / Topic
  const topoSpec = capability?.topology?.components.find((c) => c.target === entityId);
  for (const sys of systems) {
    if (sys.id === entityId) {
      return {
        id: entityId,
        name: sys.system.name,
        subtitle: "System",
        summary: sys.system.purpose,
        kind: "system",
        existsInSpace: baseIdsInSpace.has(entityId),
        changeKind: diffMap.get(entityId),
        system: sys,
      };
    }
    for (const comp of sys.components) {
      if (comp.id === entityId) {
        const compKind: ResolvedNodeKind =
          comp.component.kind === "app" ? "app" : comp.component.kind === "module" ? "module" : "service";
        return {
          id: entityId,
          name: topoSpec?.title ?? comp.component.name,
          subtitle: comp.component.tech ?? (compKind === "app" ? "Application" : compKind === "module" ? "Library / Module" : "Service"),
          summary: topoSpec?.role_summary ?? topoSpec?.summary ?? comp.component.does,
          kind: compKind,
          existsInSpace: baseIdsInSpace.has(entityId),
          changeKind: topoSpec?.change_kind !== "unchanged" ? topoSpec?.change_kind ?? diffMap.get(entityId) : undefined,
          system: sys,
          component: comp,
        };
      }
      // Endpoint on component -> resolve to owning component metadata with endpoint title
      for (const iface of comp.contracts.interfaces ?? []) {
        const ep = iface.entries.find((e) => e.id === entityId);
        if (ep) {
          return {
            id: entityId,
            name: ep.method && ep.path ? `${ep.method} ${ep.path}` : ep.summary ?? humanizeId(entityId),
            subtitle: comp.component.name,
            summary: ep.summary,
            kind: comp.component.kind === "app" ? "app" : "service",
            existsInSpace: baseIdsInSpace.has(comp.id),
            changeKind: diffMap.get(entityId),
            system: sys,
            component: comp,
          };
        }
      }
    }
    for (const st of sys.stores) {
      if (st.id === entityId) {
        return {
          id: entityId,
          name: st.name,
          subtitle: st.tech ?? st.form ?? "Database / Store",
          summary: st.notes,
          kind: "store",
          existsInSpace: baseIdsInSpace.has(entityId),
          changeKind: diffMap.get(entityId),
          system: sys,
          store: st,
        };
      }
    }
    for (const tp of sys.topics) {
      if (tp.id === entityId) {
        return {
          id: entityId,
          name: tp.name,
          subtitle: tp.tech ?? "Message Queue / Stream",
          kind: "topic",
          existsInSpace: baseIdsInSpace.has(entityId),
          changeKind: diffMap.get(entityId),
          system: sys,
          topic: tp,
        };
      }
    }
  }

  for (const st of space.unassigned_stores) {
    if (st.id === entityId) {
      return {
        id: entityId,
        name: st.name,
        subtitle: st.tech ?? "Database / Store",
        summary: st.notes,
        kind: "store",
        existsInSpace: true,
        changeKind: diffMap.get(entityId),
        store: st,
      };
    }
  }
  for (const tp of space.unassigned_topics) {
    if (tp.id === entityId) {
      return {
        id: entityId,
        name: tp.name,
        subtitle: tp.tech ?? "Message Queue / Stream",
        kind: "topic",
        existsInSpace: true,
        changeKind: diffMap.get(entityId),
        topic: tp,
      };
    }
  }
  for (const ext of space.externals) {
    if (ext.id === entityId) {
      return {
        id: entityId,
        name: ext.external.name,
        subtitle: "External System",
        summary: ext.external.summary,
        kind: "external",
        existsInSpace: true,
        changeKind: diffMap.get(entityId),
        external: ext,
      };
    }
  }

  // Bare slug fallback (e.g. `frontend` -> `app:frontend`, `payment` -> `service:payment`, `player` -> `actor:player`)
  if (!entityId.includes(":") && !entityId.includes(" ")) {
    const bare = entityId.trim().toLowerCase();
    const actorHit = space.config.actors?.find((a) => a.id === `actor:${bare}` || a.id.toLowerCase().endsWith(`:${bare}`));
    if (actorHit) {
      return {
        id: actorHit.id,
        name: actorHit.name,
        subtitle: "User / Caller",
        summary: actorHit.summary,
        kind: "actor",
        existsInSpace: true,
      };
    }
    for (const sys of systems) {
      for (const comp of sys.components) {
        if (comp.slug.toLowerCase() === bare || comp.id.toLowerCase().endsWith(`:${bare}`)) {
          return resolveEntityMeta(space, capability, comp.id);
        }
      }
      for (const st of sys.stores) {
        if (st.id.toLowerCase().endsWith(`:${bare}`)) return resolveEntityMeta(space, capability, st.id);
      }
      for (const tp of sys.topics) {
        if (tp.id.toLowerCase().endsWith(`:${bare}`)) return resolveEntityMeta(space, capability, tp.id);
      }
    }
  }

  // Bare actor role fallback (e.g. `vp-legal`, `VP Legal`, `enterprise-sender`, `recipient`, `buyer`, `signer`)
  if (!topoSpec && isLikelyActorId(entityId)) {
    return {
      id: entityId,
      name: humanizeId(entityId),
      subtitle: "User / Persona",
      kind: "actor",
      existsInSpace: false,
      changeKind: undefined,
    };
  }

  const inferredKind: ResolvedNodeKind = entityId.startsWith("store:")
    ? "store"
    : entityId.startsWith("topic:")
      ? "topic"
      : entityId.startsWith("external:")
        ? "external"
        : entityId.startsWith("app:")
          ? "app"
          : entityId.startsWith("module:")
            ? "module"
            : "service";

  return {
    id: entityId,
    name: topoSpec?.title ?? humanizeProseIds(entityId.includes(":") ? humanizeId(entityId) : entityId),
    subtitle: topoSpec?.tech ?? (inferredKind === "store" ? "Database" : inferredKind === "topic" ? "Message Queue" : inferredKind === "external" ? "External API" : "Service"),
    summary: topoSpec?.role_summary ?? topoSpec?.summary,
    kind: inferredKind,
    existsInSpace: baseIdsInSpace.has(entityId),
    changeKind: topoSpec?.change_kind !== "unchanged" ? topoSpec?.change_kind ?? "added" : undefined,
  };
}

/** Defensively coerce any YAML value (including accidental `{ key: value }` objects from unquoted colons) into a safe string. */
export function safeText(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return humanizeProseIds(val);
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) return val.map(safeText).join(", ");
  if (typeof val === "object") {
    return Object.entries(val as Record<string, unknown>)
      .map(([k, v]) => (v === null || v === undefined || v === "" ? k : `${k}: ${safeText(v)}`))
      .join(", ");
  }
  return String(val);
}

/** Render inline markdown (`code` and **bold**) cleanly as React elements without raw ASCII backticks or raw prefix:slug IDs. */
export function renderInlineText(val: unknown): React.ReactNode {
  const str = safeText(val);
  if (!str || (!str.includes("`") && !str.includes("**"))) return str;
  const tokens = str.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return React.createElement(
        "code",
        {
          key: i,
          style: {
            fontFamily: "var(--mono)",
            fontSize: "0.88em",
            padding: "1px 5px",
            borderRadius: 4,
            background: "var(--surface-muted)",
            border: "1px solid var(--border)",
          },
        },
        tok.slice(1, -1),
      );
    }
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return React.createElement("strong", { key: i }, tok.slice(2, -2));
    }
    return tok;
  });
}
