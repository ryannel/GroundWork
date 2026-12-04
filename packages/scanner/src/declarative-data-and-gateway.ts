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

export interface SqlColumnDef {
  name: string;
  type: string;
  required?: boolean;
  primary_key?: boolean;
  references?: string;
}

export interface SqlForeignKeyClause {
  readonly sourceTable: string;
  readonly sourceColumn: string;
  readonly targetTable: string;
  readonly targetColumn: string;
}

function splitTopLevelSqlClauses(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quote) {
      if (ch === quote && body[i - 1] !== "\\") {
        // Handle SQL doubled single-quote escape ''
        if (ch === "'" && body[i + 1] === "'") {
          i++;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      const piece = body.slice(start, i).trim();
      if (piece) parts.push(piece);
      start = i + 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function extractBalancedParenBlock(text: string, openParenIdx: number): { body: string; endIdx: number } | null {
  if (text[openParenIdx] !== "(") return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = openParenIdx; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote && text[i - 1] !== "\\") {
        if (ch === "'" && text[i + 1] === "'") {
          i++;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return { body: text.slice(openParenIdx + 1, i), endIdx: i };
      }
    }
  }
  return null;
}

function parseSqlTableBody(body: string): SqlColumnDef[] {
  const clauses = splitTopLevelSqlClauses(body);
  const cols: SqlColumnDef[] = [];
  const colByLower = new Map<string, SqlColumnDef>();
  const pkCols = new Set<string>();
  const fkAssignments: Array<{ col: string; ref: string }> = [];

  for (const rawClause of clauses) {
    const clause = rawClause.replace(/\s+/g, " ").trim();
    if (!clause) continue;

    // Table-level PRIMARY KEY (col1, col2)
    const tblPk = clause.match(/^(?:CONSTRAINT\s+\S+\s+)?PRIMARY\s+KEY\s*(?:CLUSTERED|NONCLUSTERED)?\s*\(([^)]+)\)/i);
    if (tblPk?.[1]) {
      for (const c of tblPk[1].split(",")) {
        const cleaned = unquoteSqlIdent(c.trim().split(/\s+/)[0] ?? "");
        if (cleaned) pkCols.add(cleaned.toLowerCase());
      }
      continue;
    }

    // Table-level FOREIGN KEY (col) REFERENCES [schema.]target[(target_col)]
    const tblFk = clause.match(
      /^(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+(?:([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)\s*\.\s*)?([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)(?:\s*\(([^)]+)\))?/i,
    );
    if (tblFk?.[1] && tblFk[3]) {
      const srcCols = tblFk[1].split(",").map((c) => unquoteSqlIdent(c.trim()));
      const targetTbl = unquoteSqlIdent(tblFk[3]);
      const targetCols = tblFk[4]
        ? tblFk[4].split(",").map((c) => unquoteSqlIdent(c.trim()))
        : ["id"];
      for (let i = 0; i < srcCols.length; i++) {
        const sc = srcCols[i];
        if (sc) {
          fkAssignments.push({
            col: sc.toLowerCase(),
            ref: `${targetTbl}.${targetCols[i] ?? targetCols[0] ?? "id"}`,
          });
        }
      }
      continue;
    }

    // Skip other table-level constraints (UNIQUE, CHECK, INDEX, KEY, EXCLUDE, PERIOD, LIKE)
    if (/^(?:CONSTRAINT|UNIQUE|CHECK|INDEX|KEY|FULLTEXT|SPATIAL|EXCLUDE|PERIOD|LIKE)\b/i.test(clause)) {
      continue;
    }

    // Column definition: <ident> <type...> [NOT NULL] [PRIMARY KEY] [REFERENCES target(col)]
    const colStart = clause.match(/^("(?:[^"]|"")*"|`[^`]+`|\[[^\]]+\]|[\p{L}_][\p{L}\p{N}_$]*)\s+(.+)$/u);
    if (!colStart?.[1] || !colStart[2]) continue;

    const colName = unquoteSqlIdent(colStart[1]).replace(/""/g, '"');
    const rest = colStart[2];

    // Extract SQL data type up to first column constraint keyword
    const typeMatch = rest.match(
      /^((?:character\s+varying|double\s+precision|timestamp(?:\s*\(\d+\))?(?:\s+with(?:out)?\s+time\s+zone)?|time(?:\s*\(\d+\))?(?:\s+with(?:out)?\s+time\s+zone)?|bit\s+varying|[A-Za-z_][A-Za-z0-9_ ]*?(?:\s*\([^)]+\))?(?:\s*\[\])?))(?=\s+(?:NOT\s+NULL|NULL|PRIMARY\s+KEY|UNIQUE|DEFAULT|REFERENCES|CHECK|CONSTRAINT|GENERATED|COLLATE|IDENTITY|AUTO_INCREMENT|COMMENT|ON\s+UPDATE)\b|$)/i,
    );
    const colType = (typeMatch?.[1] ?? rest.split(/\s+/)[0] ?? "sql").trim();
    const isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
    const isRequired = isPk || /\bNOT\s+NULL\b/i.test(rest);

    const inlineRef = rest.match(
      /\bREFERENCES\s+(?:([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)\s*\.\s*)?([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)(?:\s*\(([^)]+)\))?/i,
    );
    const refStr = inlineRef?.[2]
      ? `${unquoteSqlIdent(inlineRef[2])}.${inlineRef[3] ? unquoteSqlIdent(inlineRef[3].split(",")[0]!) : "id"}`
      : undefined;

    const def: SqlColumnDef = {
      name: colName,
      type: colType,
      ...(isRequired ? { required: true } : {}),
      ...(isPk ? { primary_key: true } : {}),
      ...(refStr ? { references: refStr } : {}),
    };
    cols.push(def);
    colByLower.set(colName.toLowerCase(), def);
  }

  for (const pk of pkCols) {
    const col = colByLower.get(pk);
    if (col) {
      col.primary_key = true;
      col.required = true;
    }
  }
  for (const fk of fkAssignments) {
    const col = colByLower.get(fk.col);
    if (col && !col.references) {
      col.references = fk.ref;
    }
  }

  return cols;
}

/**
 * Extracts `ALTER TABLE ... ADD [CONSTRAINT ...] FOREIGN KEY (...) REFERENCES ...` clauses
 * from a SQL migration file so cross-file foreign keys can be attached to `CREATE TABLE` surfaces.
 */
export function extractSqlAlterForeignKeys(raw: string): SqlForeignKeyClause[] {
  if (!/\balter\b/i.test(raw) || !/\breferences\b/i.test(raw)) return [];
  const cleaned = stripSqlComments(raw);
  const fks: SqlForeignKeyClause[] = [];
  const alterFkRx =
    /\bALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?(?:([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)\s*\.\s*)?([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)\s+ADD\s+(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+(?:([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)\s*\.\s*)?([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)(?:\s*\(([^)]+)\))?/gi;
  let m: RegExpExecArray | null;
  while ((m = alterFkRx.exec(cleaned)) !== null) {
    const sourceTable = unquoteSqlIdent(m[2]!);
    const srcCols = m[3]!.split(",").map((c) => unquoteSqlIdent(c.trim()));
    const targetTable = unquoteSqlIdent(m[5]!);
    const tgtCols = m[6] ? m[6].split(",").map((c) => unquoteSqlIdent(c.trim())) : ["id"];
    for (let i = 0; i < srcCols.length; i++) {
      const sc = srcCols[i];
      if (sc && sourceTable && targetTable) {
        fks.push({
          sourceTable,
          sourceColumn: sc,
          targetTable,
          targetColumn: tgtCols[i] ?? tgtCols[0] ?? "id",
        });
      }
    }
  }
  return fks;
}

/**
 * Attaches cross-file `ALTER TABLE ... FOREIGN KEY` clauses onto matching `sql-ddl` table surfaces.
 */
export function applySqlForeignKeysToSurfaces(
  surfaces: SurfaceRecord[],
  fks: readonly SqlForeignKeyClause[],
): void {
  if (fks.length === 0) return;
  const byTableLower = new Map<string, SurfaceRecord[]>();
  for (const s of surfaces) {
    if (s.kind !== "table") continue;
    const tName = String(s.details?.table ?? s.symbol ?? "").split(".").pop()?.toLowerCase();
    if (!tName) continue;
    const list = byTableLower.get(tName) ?? [];
    list.push(s);
    byTableLower.set(tName, list);
  }
  for (const fk of fks) {
    const matches = byTableLower.get(fk.sourceTable.toLowerCase());
    if (!matches) continue;
    for (const surf of matches) {
      const colDefs = surf.details?.column_defs as SqlColumnDef[] | undefined;
      if (!Array.isArray(colDefs)) continue;
      const col = colDefs.find((c) => c.name.toLowerCase() === fk.sourceColumn.toLowerCase());
      if (col && !col.references) {
        col.references = `${fk.targetTable}.${fk.targetColumn}`;
      }
    }
  }
}

/**
 * Extracts SQL `CREATE TABLE` definitions with full columns, primary keys, and foreign keys
 * from `.sql` migration/DDL files. Skips temporary tables (`TEMP`/`TEMPORARY`/`#...`).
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
    /\bCREATE\s+(?:(GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED)\s+)*TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)\s*\.\s*)?([A-Za-z_#"`\[][A-Za-z0-9_#$`"\]]*)\s*\(/gi;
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

    const openParenIdx = m.index + m[0].length - 1;
    const block = extractBalancedParenBlock(cleaned, openParenIdx);
    const columnDefs = block ? parseSqlTableBody(block.body) : [];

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
        ...(block && !block.body.trim() ? { explicitly_empty: true } : {}),
        ...(block && splitTopLevelSqlClauses(block.body).some(clause =>
          /^(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[\p{L}_][\p{L}\p{N}_$]*)\s+(?:smallint|int(?:eger)?|bigint|varchar|text|uuid|numeric|boolean|date|timestamp)\b/iu.test(clause)
        ) ? { source_declares_columns: true } : {}),
        ...(columnDefs.length > 0
          ? {
              columns: columnDefs.map((c) => c.name),
              column_defs: columnDefs,
            }
          : {}),
      },
    });
  }

  // Apply any same-file ALTER TABLE ... FOREIGN KEY constraints
  const sameFileFks = extractSqlAlterForeignKeys(raw);
  applySqlForeignKeysToSurfaces(surfaces, sameFileFks);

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
