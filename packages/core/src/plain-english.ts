import type { SpaceModel } from "./model.js";

const ACRONYMS = new Set([
  "API",
  "ID",
  "IDS",
  "URL",
  "URI",
  "HTTP",
  "HTTPS",
  "GRPC",
  "RPC",
  "SQL",
  "DB",
  "TTL",
  "HMAC",
  "JWT",
  "OAuth",
  "OIDC",
  "SSO",
  "MFA",
  "PII",
  "PDF",
  "UI",
  "UX",
  "WS",
  "B2B",
  "B2C",
  "SLO",
  "SLA",
  "CSV",
  "JSON",
  "XML",
  "CEL",
  "ULID",
  "UUID",
  "UTC",
]);

const RAW_ENTITY_ID_RE =
  /\b(?:endpoint|service|app|module|store|cache|topic|message|screen|schema|table|concept|projection|rule|invariant|job|subscription):[a-z0-9_./-]+/i;

/** Splits camelCase, PascalCase, kebab-case, and snake_case into space-separated words. */
export function splitWords(raw: string): string[] {
  const withoutPrefix = raw.includes(":") ? raw.slice(raw.indexOf(":") + 1) : raw;
  const lastSeg = withoutPrefix.includes("/") ? withoutPrefix.split("/").filter(Boolean).pop() ?? withoutPrefix : withoutPrefix;
  return lastSeg
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function formatWordTitle(word: string): string {
  const upper = word.toUpperCase();
  if (ACRONYMS.has(upper)) return upper === "GRPC" ? "gRPC" : upper;
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function formatWordLower(word: string): string {
  const upper = word.toUpperCase();
  if (ACRONYMS.has(upper)) return upper === "GRPC" ? "gRPC" : upper;
  return word.toLowerCase();
}

/** Converts a slug, camelCase, or PascalCase identifier into a clean Title Case display name. */
export function humanizeIdentifier(raw: string): string {
  const words = splitWords(raw);
  if (words.length === 0) return raw.trim() || "Item";
  return words.map(formatWordTitle).join(" ");
}

/** Converts a topic channel / event name into a clean human-readable message name. */
export function humanizeMessageName(channel: string): string {
  const cleaned = channel
    .replace(/^message:[^/]+\//i, "")
    .replace(/^topic:/i, "")
    .replace(/(?:IntegrationEvent|DomainEvent|Event|Message)$/i, "");
  return humanizeIdentifier(cleaned || channel);
}

/** Converts a URL route into a clean human-readable screen name (stripping framework route groups). */
export function humanizeScreenName(route: string, scannedTitle?: string): string {
  if (scannedTitle) {
    const t = scannedTitle.trim();
    if (
      t.length >= 2 &&
      !t.startsWith("_") &&
      !t.includes("[") &&
      !RAW_ENTITY_ID_RE.test(t)
    ) {
      return t;
    }
  }
  const cleanRoute = route.trim();
  if (!cleanRoute || cleanRoute === "/") return "Home";
  const segments = cleanRoute
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith("_") && !/^\(.+\)$/.test(s) && !/^\[__/.test(s));
  if (segments.length === 0) return "Home";

  const humanized = segments.map((seg) => {
    if (seg.startsWith(":") || (seg.startsWith("{") && seg.endsWith("}")) || (seg.startsWith("[") && seg.endsWith("]"))) {
      const param = seg.replace(/^[:{\[]+|[}\]]+$/g, "");
      if (/^(?:id|slug|key)$/i.test(param)) return "Detail";
      return `By ${humanizeIdentifier(param)}`;
    }
    return humanizeIdentifier(seg);
  });
  return humanized.join(" — ");
}

function singularizePhrase(phrase: string): string {
  const parts = phrase.split(" ");
  const last = parts[parts.length - 1] ?? "";
  if (last.length > 3 && last.endsWith("ies")) {
    parts[parts.length - 1] = `${last.slice(0, -3)}y`;
  } else if (last.length > 3 && last.endsWith("ses")) {
    parts[parts.length - 1] = last.slice(0, -2);
  } else if (last.length > 3 && last.endsWith("s") && !last.endsWith("ss") && !last.endsWith("us")) {
    parts[parts.length - 1] = last.slice(0, -1);
  }
  return parts.join(" ");
}

function articleFor(phrase: string): "a" | "an" {
  return /^[aeiou]/i.test(phrase) ? "an" : "a";
}

function cleanScannedSummary(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 4) return undefined;
  if (RAW_ENTITY_ID_RE.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * Deterministically synthesizes a clean plain-English summary for an HTTP, gRPC, or WebSocket endpoint.
 * Always prefers a scanned doc-comment summary when present.
 */
export function synthesizeEndpointSummary(opts: {
  readonly scannedSummary?: string;
  readonly method?: string;
  readonly path?: string;
  readonly symbol?: string;
}): string {
  const scanned = cleanScannedSummary(opts.scannedSummary);
  if (scanned) return scanned;

  const method = (opts.method ?? "GET").toUpperCase();
  const rawPath = (opts.path ?? "").trim();

  // gRPC / RPC endpoints: e.g. `/oteldemo.PaymentService/AuthorizeHold`
  if (method === "GRPC" || method === "RPC" || /^\/?[a-z0-9_.]+\.[A-Za-z0-9_]+\/[A-Za-z0-9_]+$/.test(rawPath)) {
    const clean = rawPath.replace(/^\/+/, "");
    const parts = clean.split("/");
    const rpcMethod = parts[1] ?? opts.symbol ?? parts[0] ?? "operation";
    const svcPart = parts[0]?.split(".").pop()?.replace(/Service$/i, "");
    const rpcPhrase = splitWords(rpcMethod).map(formatWordLower).join(" ");
    if (svcPart && rpcPhrase) {
      const svcName = humanizeIdentifier(svcPart);
      return `Handles ${rpcPhrase} requests on the ${svcName} service.`;
    }
    return `Handles ${rpcPhrase || "RPC"} requests.`;
  }

  if (method === "WS") {
    const resource = extractPathResource(rawPath).phrase;
    return resource ? `Streams real-time ${resource} updates over WebSocket.` : "Streams real-time updates over WebSocket.";
  }

  const { phrase, hasTrailingParam, isCollection } = extractPathResource(rawPath);
  if (!phrase) {
    if (opts.symbol && !RAW_ENTITY_ID_RE.test(opts.symbol)) {
      const symPhrase = splitWords(opts.symbol).map(formatWordLower).join(" ");
      return `Handles ${symPhrase} requests.`;
    }
    return `Handles ${method} requests.`;
  }

  const singular = singularizePhrase(phrase);
  if (method === "GET") {
    if (hasTrailingParam) return `Retrieves ${articleFor(singular)} ${singular} by ID.`;
    if (isCollection) return `Lists ${phrase}.`;
    return `Retrieves ${phrase}.`;
  }
  if (method === "POST") {
    return `Creates ${articleFor(singular)} ${singular}.`;
  }
  if (method === "PUT" || method === "PATCH") {
    return `Updates ${articleFor(singular)} ${singular}.`;
  }
  if (method === "DELETE") {
    return `Deletes ${articleFor(singular)} ${singular}.`;
  }
  return `Handles ${phrase} requests.`;
}

function extractPathResource(rawPath: string): {
  phrase: string;
  hasTrailingParam: boolean;
  isCollection: boolean;
} {
  if (!rawPath || rawPath === "/" || RAW_ENTITY_ID_RE.test(rawPath)) {
    return { phrase: "", hasTrailingParam: false, isCollection: false };
  }
  const rawSegs = rawPath
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^(?:api|v\d+|internal|public)$/i.test(s));

  if (rawSegs.length === 0) {
    return { phrase: "", hasTrailingParam: false, isCollection: false };
  }

  const isParam = (seg: string) =>
    seg.startsWith(":") || (seg.startsWith("{") && seg.endsWith("}")) || (seg.startsWith("[") && seg.endsWith("]"));

  const hasTrailingParam = isParam(rawSegs[rawSegs.length - 1]!);
  const literalSegs = rawSegs.filter((s) => !isParam(s));
  if (literalSegs.length === 0) {
    return { phrase: "", hasTrailingParam, isCollection: false };
  }

  // Keep up to the last 2 meaningful literal segments (e.g. "catalog" + "reservations" -> "catalog reservations")
  const relevant = literalSegs.slice(-2);
  const words = relevant.flatMap((seg) => splitWords(seg).map(formatWordLower));
  const phrase = words.join(" ");
  const lastWord = words[words.length - 1] ?? "";
  const isCollection = !hasTrailingParam && lastWord.length > 3 && lastWord.endsWith("s") && !lastWord.endsWith("ss") && !lastWord.endsWith("status");
  return { phrase, hasTrailingParam, isCollection };
}

/** Synthesizes a plain-English summary for an event/message subscription. */
export function synthesizeSubscriptionSummary(rawMsg: string, scannedSummary?: string): string {
  const scanned = cleanScannedSummary(scannedSummary);
  if (scanned) return scanned;
  const eventName = rawMsg
    .replace(/^message:[^/]+\//i, "")
    .replace(/^subscription:/i, "")
    .replace(/^topic:/i, "")
    .replace(/(?:IntegrationEvent|DomainEvent|Event)$/i, "");
  const cleanLabel = eventName ? splitWords(eventName).map(formatWordTitle).join("") : humanizeMessageName(rawMsg);
  return `Processes ${cleanLabel || "incoming"} events.`;
}

/** Synthesizes a plain-English summary for a background / scheduled job. */
export function synthesizeJobSummary(rawLabel: string, scannedSummary?: string): string {
  const scanned = cleanScannedSummary(scannedSummary);
  if (scanned) return scanned;
  const label = rawLabel.replace(/^job:[^/]+\//i, "").replace(/^job:/i, "");
  const name = humanizeIdentifier(label);
  return `Runs the ${name} background job.`;
}

/** Synthesizes a plain-English summary for a published topic message. */
export function synthesizeTopicMessageSummary(channel: string, scannedSummary?: string): string {
  const scanned = cleanScannedSummary(scannedSummary);
  if (scanned) return scanned;
  const name = humanizeMessageName(channel);
  return `Publishes ${name} events.`;
}

/**
 * Synthesizes a 1–3 sentence plain-English introduction to what the system/product does today
 * from a SpaceModel's systems and components (used by `groundwork capability init`).
 */
export function synthesizeSpaceSystemContext(space: SpaceModel): string {
  const spaceName = space.config.name || humanizeIdentifier(space.config.id);
  const systems = space.systems.filter((s) => s.system.mapped !== false);
  const systemPurposes = systems
    .map((s) => ({ name: s.system.name, purpose: s.system.purpose?.trim() }))
    .filter((s) => Boolean(s.purpose));

  const runtimeComps = systems.flatMap((s) =>
    s.components.filter((c) => c.component.kind !== "module"),
  );
  const compNames = runtimeComps.slice(0, 6).map((c) => c.component.name);

  if (systemPurposes.length === 1) {
    const first = systemPurposes[0]!;
    const purpose = first.purpose!.endsWith(".") ? first.purpose! : `${first.purpose!}.`;
    if (compNames.length > 0) {
      const more = runtimeComps.length > compNames.length ? ` and ${runtimeComps.length - compNames.length} more` : "";
      return `${spaceName} — ${purpose} Today it is powered by ${compNames.join(", ")}${more}.`;
    }
    return `${spaceName} — ${purpose}`;
  }

  if (systemPurposes.length > 1) {
    const sysNames = systems.slice(0, 4).map((s) => s.system.name);
    const moreSys = systems.length > sysNames.length ? ` and ${systems.length - sysNames.length} other subsystems` : "";
    const firstPurpose = systemPurposes[0]!.purpose!.replace(/\.$/, "");
    return `${spaceName} spans ${sysNames.join(", ")}${moreSys} (including ${firstPurpose.charAt(0).toLowerCase()}${firstPurpose.slice(1)}). Today it runs ${runtimeComps.length} services and applications across these subsystems.`;
  }

  if (compNames.length > 0) {
    const more = runtimeComps.length > compNames.length ? ` and ${runtimeComps.length - compNames.length} more` : "";
    return `${spaceName} consists of ${compNames.join(", ")}${more}.`;
  }

  return `${spaceName} is a software system modeled in GroundWork.`;
}
