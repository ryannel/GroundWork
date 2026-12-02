import type { FacetName, SurfaceKind, SurfaceRecord } from "./types.js";

/**
 * Canonical, location-free logical surface key shared across scanner, core, CLI, and UI.
 *
 * Examples:
 * - route:POST:/v1/orders/{}
 * - route:GRAPHQL:createorder
 * - route:GRPC:orders/create
 * - ws:/ws  (or ws:unscoped)
 * - table:orders
 * - topic:order.created
 * - subscription:order.created
 * - job:cleanup-expired-carts
 * - screen:/orders/{}
 * - outbound:http:POST:/v1/charges
 * - outbound:client:host:billing.internal/api
 * - outbound:ws:/ws
 * - outbound:dynamic:fetch
 * - module_export:thrum-core::ecs
 * - module_dep:thrum-render->thrum-core
 */
export type SurfaceKey = string;

export type SurfaceResolution = "concrete" | "unscoped" | "dynamic";

export interface CanonicalizePathOptions {
  readonly stripVersion?: boolean;
  readonly stripGatewayPrefix?: boolean;
}

/**
 * Single canonical URL/route path normalizer used by scanner cross-checks,
 * completeness binding, outbound route resolution, screen blueprints, and UI.
 */
export function canonicalizePath(raw: string, opts: CanonicalizePathOptions = {}): string {
  let s = raw.trim().replace(/^["'`]|["'`]$/g, "");
  s = s
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/^\$\{[^}]+\}/, "")
    .replace(/^\{[^}]*\}(?=\/)/, "")
    .replace(/^%[sv](?=\/)/, "")
    .split(/[?#]/)[0]!;

  if (!s.startsWith("/")) s = `/${s}`;

  s = s
    // Preserve framework catch-all segments distinctly (e.g. Next.js [...slug])
    .replace(/\{\.\.\.[^}]+\}/g, "{...}")
    .replace(/\[\.\.\.[^\]]+\]/g, "{...}")
    // Normalize single-segment parameter syntaxes across TS/Go/Python/C#/Rust/OpenAPI
    .replace(/\$\{[^}]+\}/g, "{}")
    .replace(/\{[^}.][^}]*\}/g, "{}")
    .replace(/\[[^\].][^\]]*\]/g, "{}")
    .replace(/:[a-zA-Z_][a-zA-Z0-9_]*/g, "{}")
    .replace(/<[^>]+>/g, "{}")
    .replace(/%[sdvf]/g, "{}")
    .replace(/\/+/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();

  if (opts.stripVersion) {
    s = s.replace(/\/v(?:\d+(?:\.\d+)?|\{\})(?=\/|$)/g, "/v{}");
  }
  if (opts.stripGatewayPrefix) {
    s = s.replace(/^\/[^/]+(?=\/api\/)/, "").replace(/^\/api(?=\/graphql(?:\/|$))/, "");
  }

  return s || "/";
}

/** Normalize broker/topic/queue channel names by stripping common env prefixes. */
export function canonicalizeChannel(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:dev|test|qa|stg|stage|staging|prod|local)\./i, "")
    .toLowerCase();
}

export function slugifySurfaceToken(raw: string, fallback = "item"): string {
  const s = raw
    .trim()
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return s || fallback;
}

export interface ComputedSurfaceKey {
  readonly surface_key: SurfaceKey;
  readonly match_keys: readonly SurfaceKey[];
  readonly resolution: SurfaceResolution;
}

export interface SurfaceKeyInput {
  readonly kind: SurfaceKind;
  readonly method?: string;
  readonly path?: string;
  readonly field?: string;
  readonly rpc?: string;
  readonly table?: string;
  readonly schema?: string;
  readonly channel?: string;
  readonly job_name?: string;
  readonly cron?: string;
  readonly client_kind?: string;
  readonly target?: string;
  readonly extractor?: string;
  readonly package_slug?: string;
  readonly export_name?: string;
  readonly from_pkg?: string;
  readonly to_pkg?: string;
  readonly is_dynamic?: boolean;
}

function dedupeKeys(primary: SurfaceKey, extras: readonly (SurfaceKey | undefined)[]): readonly SurfaceKey[] {
  const seen = new Set<SurfaceKey>([primary]);
  const out: SurfaceKey[] = [];
  for (const k of extras) {
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

/** Compute canonical SurfaceKey + secondary match keys from structured inputs. */
export function computeSurfaceKey(input: SurfaceKeyInput): ComputedSurfaceKey {
  switch (input.kind) {
    case "route": {
      if (input.field) {
        const key = `route:GRAPHQL:${input.field.trim().toLowerCase()}`;
        return { surface_key: key, match_keys: [], resolution: "concrete" };
      }
      if (input.rpc) {
        const key = `route:GRPC:${input.rpc.trim().toLowerCase()}`;
        return { surface_key: key, match_keys: [], resolution: "concrete" };
      }
      const method = (input.method ?? "ANY").trim().toUpperCase();
      const norm = canonicalizePath(input.path ?? "/");
      const primary = `route:${method}:${norm}`;
      const vNorm = canonicalizePath(input.path ?? "/", { stripVersion: true });
      const gwNorm = canonicalizePath(input.path ?? "/", { stripVersion: true, stripGatewayPrefix: true });
      return {
        surface_key: primary,
        match_keys: dedupeKeys(primary, [`route:${method}:${vNorm}`, `route:${method}:${gwNorm}`]),
        resolution: "concrete",
      };
    }

    case "ws_channel": {
      const raw = input.path?.trim();
      if (!raw || raw.includes("#L") || /\.[a-z0-9]+$/i.test(raw)) {
        return { surface_key: "ws:unscoped", match_keys: [], resolution: "unscoped" };
      }
      return {
        surface_key: `ws:${canonicalizePath(raw)}`,
        match_keys: [],
        resolution: "concrete",
      };
    }

    case "table": {
      const tbl = (input.table ?? "unknown").trim().toLowerCase();
      const primary = `table:${tbl}`;
      const withSchema = input.schema ? `table:${input.schema.trim().toLowerCase()}.${tbl}` : undefined;
      return {
        surface_key: primary,
        match_keys: dedupeKeys(primary, [withSchema, `table:${slugifySurfaceToken(tbl)}`]),
        resolution: "concrete",
      };
    }

    case "topic": {
      const ch = canonicalizeChannel(input.channel ?? "unknown");
      const primary = `topic:${ch}`;
      return {
        surface_key: primary,
        match_keys: dedupeKeys(primary, [`topic:${slugifySurfaceToken(ch)}`]),
        resolution: "concrete",
      };
    }

    case "subscription": {
      const ch = canonicalizeChannel(input.channel ?? "unknown");
      const primary = `subscription:${ch}`;
      return {
        surface_key: primary,
        match_keys: dedupeKeys(primary, [`subscription:${slugifySurfaceToken(ch)}`]),
        resolution: "concrete",
      };
    }

    case "job": {
      if (input.job_name) {
        const primary = `job:${slugifySurfaceToken(input.job_name)}`;
        const cronKey = input.cron ? `job:cron:${input.cron.trim().replace(/\s+/g, "_")}` : undefined;
        return {
          surface_key: primary,
          match_keys: dedupeKeys(primary, [cronKey]),
          resolution: "concrete",
        };
      }
      if (input.cron) {
        return {
          surface_key: `job:cron:${input.cron.trim().replace(/\s+/g, "_")}`,
          match_keys: [],
          resolution: "concrete",
        };
      }
      return { surface_key: "job:unscoped", match_keys: [], resolution: "unscoped" };
    }

    case "screen": {
      const norm = canonicalizePath(input.path ?? "/");
      return {
        surface_key: `screen:${norm}`,
        match_keys: [],
        resolution: "concrete",
      };
    }

    case "outbound_call": {
      if (input.is_dynamic) {
        const ext = slugifySurfaceToken(input.extractor ?? "http");
        return { surface_key: `outbound:dynamic:${ext}`, match_keys: [], resolution: "dynamic" };
      }
      if (input.client_kind === "websocket" || input.method?.toUpperCase() === "WS") {
        const raw = input.path?.trim();
        if (!raw || raw.includes("#L")) {
          return { surface_key: "outbound:ws:unscoped", match_keys: [], resolution: "unscoped" };
        }
        return { surface_key: `outbound:ws:${canonicalizePath(raw)}`, match_keys: [], resolution: "concrete" };
      }
      if (input.path) {
        const method = (input.method ?? "ANY").trim().toUpperCase();
        const norm = canonicalizePath(input.path);
        const primary = `outbound:http:${method}:${norm}`;
        const vNorm = canonicalizePath(input.path, { stripVersion: true });
        const gwNorm = canonicalizePath(input.path, { stripVersion: true, stripGatewayPrefix: true });
        return {
          surface_key: primary,
          match_keys: dedupeKeys(primary, [`outbound:http:${method}:${vNorm}`, `outbound:http:${method}:${gwNorm}`]),
          resolution: "concrete",
        };
      }
      if (input.target) {
        const ckind = slugifySurfaceToken(input.client_kind ?? "host");
        const normTarget = input.target
          .trim()
          .replace(/^https?:\/\//i, "")
          .replace(/\/+$/, "")
          .toLowerCase();
        return {
          surface_key: `outbound:client:${ckind}:${normTarget}`,
          match_keys: [],
          resolution: "concrete",
        };
      }
      return {
        surface_key: `outbound:dynamic:${slugifySurfaceToken(input.extractor ?? "unknown")}`,
        match_keys: [],
        resolution: "dynamic",
      };
    }

    case "module_export": {
      const pkg = slugifySurfaceToken(input.package_slug ?? "pkg");
      const name = (input.export_name ?? "default").trim();
      return { surface_key: `module_export:${pkg}::${name}`, match_keys: [], resolution: "concrete" };
    }

    case "module_dep": {
      const from = slugifySurfaceToken(input.from_pkg ?? "from");
      const to = slugifySurfaceToken(input.to_pkg ?? "to");
      return { surface_key: `module_dep:${from}->${to}`, match_keys: [], resolution: "concrete" };
    }
  }
}

/**
 * Deterministic fallback for legacy `SurfaceRecord`s in `inventory.json` that do not yet
 * carry a precomputed `surface_key`.
 */
export function deriveSurfaceKeyFromRecord(record: SurfaceRecord): ComputedSurfaceKey {
  const details = (record.details ?? {}) as Record<string, unknown>;
  const sid = record.surface_id;

  switch (record.kind) {
    case "route": {
      if (typeof details.field === "string") {
        return computeSurfaceKey({ kind: "route", field: details.field });
      }
      if (typeof details.rpc === "string") {
        return computeSurfaceKey({ kind: "route", rpc: details.rpc });
      }
      const m = sid.match(/^route:([A-Z]+):(.+)$/i);
      const method = typeof details.method === "string" ? details.method : m?.[1] ?? "ANY";
      const rawPath = typeof details.path === "string" ? details.path : m?.[2] ?? "/";
      return computeSurfaceKey({ kind: "route", method, path: rawPath });
    }

    case "ws_channel": {
      const rawPath =
        typeof details.path === "string"
          ? details.path
          : sid.startsWith("ws:")
            ? sid.slice(3)
            : undefined;
      return computeSurfaceKey({ kind: "ws_channel", path: rawPath });
    }

    case "table": {
      const table =
        typeof details.table === "string" ? details.table : sid.replace(/^table:/i, "");
      const schema = typeof details.schema === "string" ? details.schema : undefined;
      return computeSurfaceKey({ kind: "table", table, schema });
    }

    case "topic": {
      const channel =
        typeof details.channel === "string" ? details.channel : sid.replace(/^topic:/i, "");
      return computeSurfaceKey({ kind: "topic", channel });
    }

    case "subscription": {
      const channel =
        typeof details.channel === "string"
          ? details.channel
          : sid.replace(/^subscription:/i, "");
      return computeSurfaceKey({ kind: "subscription", channel });
    }

    case "job": {
      const jobName =
        typeof details.name === "string"
          ? details.name
          : sid.startsWith("job:") && !sid.startsWith("job:cron:")
            ? sid.slice(4).split("@")[0]
            : undefined;
      const cron =
        typeof details.cron === "string"
          ? details.cron
          : sid.startsWith("job:cron:")
            ? sid.slice(9).split("@")[0]
            : undefined;
      return computeSurfaceKey({ kind: "job", job_name: jobName, cron });
    }

    case "screen": {
      const rawPath =
        typeof details.route === "string"
          ? details.route
          : typeof details.path === "string"
            ? details.path
            : sid.replace(/^screen:/i, "");
      return computeSurfaceKey({ kind: "screen", path: rawPath });
    }

    case "outbound_call": {
      const isDynamic = Boolean(details.dynamic) || sid.startsWith("outbound:dynamic:");
      const method = typeof details.method === "string" ? details.method : undefined;
      const rawPath = typeof details.path === "string" ? details.path : undefined;
      const clientKind = typeof details.client_kind === "string" ? details.client_kind : undefined;
      const target =
        typeof details.target === "string"
          ? details.target
          : typeof details.host === "string"
            ? details.host
            : typeof details.service === "string"
              ? details.service
              : undefined;
      if (isDynamic) {
        return computeSurfaceKey({ kind: "outbound_call", is_dynamic: true, extractor: record.extractor });
      }
      if (rawPath) {
        return computeSurfaceKey({ kind: "outbound_call", method, path: rawPath, client_kind: clientKind });
      }
      if (target) {
        return computeSurfaceKey({ kind: "outbound_call", client_kind: clientKind ?? "host", target });
      }
      const m = sid.match(/^outbound:([A-Z]+):([^@]+)/i);
      if (m && m[2]!.startsWith("/")) {
        return computeSurfaceKey({ kind: "outbound_call", method: m[1], path: m[2] });
      }
      return computeSurfaceKey({
        kind: "outbound_call",
        client_kind: clientKind ?? "other",
        target: sid.replace(/^outbound:/i, "").split("@")[0]!,
      });
    }

    case "module_export": {
      const m = sid.match(/^module_export:([^:]+)::(.+)$/);
      return computeSurfaceKey({
        kind: "module_export",
        package_slug: m?.[1] ?? record.package_root,
        export_name: m?.[2] ?? sid,
      });
    }

    case "module_dep": {
      const m = sid.match(/^module_dep:(.+?)->(.+)$/);
      return computeSurfaceKey({
        kind: "module_dep",
        from_pkg: m?.[1] ?? record.package_root,
        to_pkg: m?.[2] ?? sid,
      });
    }
  }
}

/**
 * Matches a SurfaceKey (or legacy surface_id) against an exact key or glob pattern
 * (e.g., "route:*:/actuator/**", "outbound:http:GET:/health*").
 */
export function matchSurfaceKey(surfaceKey: string, pattern: string): boolean {
  if (surfaceKey === pattern) return true;
  if (!pattern.includes("*")) return false;
  const escaped = pattern
    .replace(/\*\*/g, "__GLOBSTAR__")
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/__GLOBSTAR__/g, ".*");
  return new RegExp(`^${escaped}$`).test(surfaceKey);
}

/**
 * Project a served endpoint route key (`route:POST:/v1/orders/{}`) into its matching
 * outbound HTTP key (`outbound:http:POST:/v1/orders/{}`) for O(1) cross-component joins.
 */
export function routeKeyToOutboundKey(routeKey: SurfaceKey): SurfaceKey | undefined {
  if (!routeKey.startsWith("route:")) return undefined;
  return `outbound:http:${routeKey.slice("route:".length)}`;
}

/** Map SurfaceKind to its default FacetName. */
export function defaultFacetForSurfaceKind(kind: SurfaceKind): FacetName {
  switch (kind) {
    case "route":
    case "ws_channel":
    case "module_export":
      return "interfaces";
    case "table":
      return "stores";
    case "topic":
      return "messages_published";
    case "subscription":
      return "messages_consumed";
    case "job":
      return "jobs";
    case "screen":
      return "screens";
    case "outbound_call":
    case "module_dep":
      return "outbound_calls";
  }
}
