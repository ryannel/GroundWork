import fs from "node:fs";
import path from "node:path";
import type { SurfaceRecord } from "@groundwork/schema";

function stripSqlComments(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, "");
}

function unquoteSqlIdent(ident: string): string {
  return ident.replace(/^["`\[]|["`\]]$/g, "").trim();
}

/**
 * Extracts SQL `CREATE TABLE` definitions from `.sql` migration/DDL files.
 * Skips temporary tables (`TEMP`/`TEMPORARY`/`#...`).
 */
export function extractSqlDdlSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8");
  } catch {
    return [];
  }
  if (!/\bcreate\b/i.test(raw) || !/\btable\b/i.test(raw)) return [];

  const cleaned = stripSqlComments(raw);
  const lines = raw.split(/\r?\n/);
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();

  const createTableRx =
    /\bCREATE\s+(?:(GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED)\s+)*TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)\s*\.\s*)?([A-Za-z_#"`\[][A-Za-z0-9_#$`"\]]*)/gi;
  let m: RegExpExecArray | null;
  while ((m = createTableRx.exec(cleaned)) !== null) {
    const qualifier = (m[1] ?? "").toUpperCase();
    if (qualifier === "TEMP" || qualifier === "TEMPORARY") continue;
    const rawSchema = m[2] ? unquoteSqlIdent(m[2]) : undefined;
    const tableName = unquoteSqlIdent(m[3]!);
    if (!tableName || tableName.startsWith("#")) continue;

    const surfaceId = `table:${tableName}`;
    if (seen.has(surfaceId)) continue;
    seen.add(surfaceId);

    const lineIdx = lines.findIndex((l) =>
      new RegExp(`\\bTABLE\\b[^\\n]*\\b${tableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(l),
    );
    surfaces.push({
      surface_id: surfaceId,
      kind: "table",
      facet: "stores",
      package_root: pkgRoot,
      denominator: "declarative_spec",
      extractor: "sql-ddl",
      file: relFile,
      ...(lineIdx >= 0 ? { lines: [lineIdx + 1, lineIdx + 1] } : {}),
      symbol: rawSchema ? `${rawSchema}.${tableName}` : tableName,
      details: {
        table: tableName,
        ...(rawSchema ? { schema: rawSchema } : {}),
        store_kind: "sql",
      },
    });
  }

  return surfaces;
}

/**
 * Extracts upstream routes and downstream targets from Ocelot API Gateway (`ocelot*.json`) configs.
 */
export function extractOcelotGatewaySurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return [];
  }

  let doc: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return [];
    doc = parsed as Record<string, unknown>;
  } catch {
    return [];
  }

  const routes = Array.isArray(doc.Routes)
    ? doc.Routes
    : Array.isArray(doc.ReRoutes)
      ? doc.ReRoutes
      : [];
  if (routes.length === 0) return [];

  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();

  for (const entry of routes) {
    if (!entry || typeof entry !== "object") continue;
    const r = entry as Record<string, unknown>;
    const upstreamPath = typeof r.UpstreamPathTemplate === "string" ? r.UpstreamPathTemplate.trim() : undefined;
    const downstreamPath = typeof r.DownstreamPathTemplate === "string" ? r.DownstreamPathTemplate.trim() : undefined;
    const methodsRaw = Array.isArray(r.UpstreamHttpMethod) ? r.UpstreamHttpMethod : ["ANY"];
    const methods = methodsRaw
      .filter((m): m is string => typeof m === "string" && m.trim().length > 0)
      .map((m) => m.trim().toUpperCase());
    if (methods.length === 0) methods.push("ANY");

    const hosts = Array.isArray(r.DownstreamHostAndPorts)
      ? (r.DownstreamHostAndPorts as Array<Record<string, unknown>>)
          .map((h) => {
            const host = typeof h?.Host === "string" ? h.Host.trim() : "";
            const port = h?.Port !== undefined ? String(h.Port) : "";
            return host ? (port ? `${host}:${port}` : host) : "";
          })
          .filter(Boolean)
      : [];

    if (upstreamPath) {
      const normUp = upstreamPath.startsWith("/") ? upstreamPath : `/${upstreamPath}`;
      for (const method of methods) {
        const sid = `route:${method}:${normUp}`;
        if (!seen.has(sid)) {
          seen.add(sid);
          surfaces.push({
            surface_id: sid,
            kind: "route",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor: "ocelot-gateway",
            file: relFile,
            details: {
              method,
              path: normUp,
              ...(downstreamPath ? { downstream_path: downstreamPath } : {}),
              ...(hosts.length > 0 ? { downstream_hosts: hosts } : {}),
            },
          });
        }
      }
    }

    if (downstreamPath) {
      const normDown = downstreamPath.startsWith("/") ? downstreamPath : `/${downstreamPath}`;
      const primaryHost = hosts[0];
      const scheme = typeof r.DownstreamScheme === "string" ? r.DownstreamScheme : "https";
      for (const method of methods) {
        const sid = primaryHost
          ? `outbound:${method}:${primaryHost}${normDown}`
          : `outbound:${method}:ocelot:${normDown}`;
        if (!seen.has(sid)) {
          seen.add(sid);
          surfaces.push({
            surface_id: sid,
            kind: "outbound_call",
            facet: "outbound_calls",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor: "ocelot-gateway",
            file: relFile,
            details: {
              method,
              path: normDown,
              ...(primaryHost ? { host: primaryHost, url: `${scheme}://${primaryHost}${normDown}` } : {}),
              client_kind: "ocelot-gateway",
            },
          });
        }
      }
    }
  }

  return surfaces;
}

/**
 * Extracts Avro event schemas (`*.avsc`) as deterministic `topic` surfaces with schema metadata.
 */
export function extractAvroSchemaSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return [];
  }

  let doc: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return [];
    doc = parsed as Record<string, unknown>;
  } catch {
    return [];
  }

  const name = typeof doc.name === "string" && doc.name.trim() ? doc.name.trim() : path.basename(absFile, ".avsc");
  const namespace = typeof doc.namespace === "string" && doc.namespace.trim() ? doc.namespace.trim() : undefined;
  const fullName = namespace && !name.includes(".") ? `${namespace}.${name}` : name;
  const fields = Array.isArray(doc.fields)
    ? (doc.fields as Array<Record<string, unknown>>)
        .map((f) => (typeof f?.name === "string" ? f.name : undefined))
        .filter((f): f is string => Boolean(f))
        .slice(0, 30)
    : [];

  return [
    {
      surface_id: `topic:avro:${fullName}`,
      kind: "topic",
      facet: "messages_published",
      package_root: pkgRoot,
      denominator: "declarative_spec",
      extractor: "avro-schema",
      file: relFile,
      symbol: fullName,
      details: {
        channel: fullName,
        schema_name: name,
        ...(namespace ? { namespace } : {}),
        ...(typeof doc.doc === "string" && doc.doc.trim() ? { summary: doc.doc.trim().slice(0, 200) } : {}),
        ...(fields.length > 0 ? { fields } : {}),
        format: "avro",
      },
    },
  ];
}
