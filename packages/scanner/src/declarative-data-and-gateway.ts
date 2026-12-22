import fs from "node:fs";
import path from "node:path";
import type { SurfaceRecord } from "@groundwork/schema";
import { classifyDatabaseEngine, storageDetailsFields } from "./storage-classifier.js";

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

export interface SqlAlterColumnClause {
  readonly table: string;
  readonly column: SqlColumnDef;
  readonly pkgRoot?: string;
  readonly dialect?: string;
}

const SQL_DIALECT_DIR_RX = /(?:^|\/)(postgres(?:ql)?|pg|mysql|mariadb|sqlite3?|mssql|sqlserver)(?:\/|$)/i;

export function detectSqlDialectFromPath(relFile: string): string | undefined {
  const m = relFile.replace(/\\/g, "/").match(SQL_DIALECT_DIR_RX);
  if (!m?.[1]) return undefined;
  const d = m[1].toLowerCase();
  if (d === "postgresql" || d === "pg") return "postgres";
  if (d === "mariadb") return "mysql";
  if (d === "sqlite3") return "sqlite";
  if (d === "sqlserver") return "mssql";
  return d;
}

function parseSqlColumnClause(clause: string): SqlColumnDef | undefined {
  const normalized = clause.replace(/\s+/g, " ").trim();
  if (!normalized) return undefined;
  if (/^(?:CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|CHECK|INDEX|KEY|FULLTEXT|SPATIAL|EXCLUDE|PERIOD|LIKE)\b/i.test(normalized)) {
    return undefined;
  }
  const colStart = normalized.match(/^("(?:[^"]|"")*"|`[^`]+`|\[[^\]]+\]|[\p{L}_][\p{L}\p{N}_$]*)\s+(.+)$/u);
  if (!colStart?.[1] || !colStart[2]) return undefined;

  const colName = unquoteSqlIdent(colStart[1]).replace(/""/g, '"');
  const rest = colStart[2];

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

  return {
    name: colName,
    type: colType,
    ...(isRequired ? { required: true } : {}),
    ...(isPk ? { primary_key: true } : {}),
    ...(refStr ? { references: refStr } : {}),
  };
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
 * Extracts `ALTER TABLE ... ADD [COLUMN] ...` clauses from a SQL migration file
 * so columns added in later migrations can be applied onto `CREATE TABLE` surfaces.
 */
export function extractSqlAlterColumns(
  raw: string,
  pkgRoot?: string,
  dialect?: string,
): SqlAlterColumnClause[] {
  if (!/\balter\b/i.test(raw) || !/\badd\b/i.test(raw)) return [];
  const cleaned = stripSqlComments(raw);
  const results: SqlAlterColumnClause[] = [];

  // Split into semicolon-delimited statements (ignoring semicolons inside quotes)
  const statements: string[] = [];
  let start = 0;
  let quote: string | null = null;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (quote) {
      if (ch === quote && cleaned[i - 1] !== "\\") {
        if (ch === "'" && cleaned[i + 1] === "'") {
          i++;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === ";") {
      const stmt = cleaned.slice(start, i).trim();
      if (stmt) statements.push(stmt);
      start = i + 1;
    }
  }
  const tail = cleaned.slice(start).trim();
  if (tail) statements.push(tail);

  for (const stmt of statements) {
    const header = stmt.match(
      /^\s*ALTER\s+TABLE\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?(?:([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)\s*\.\s*)?([A-Za-z_"`\[][A-Za-z0-9_$`"\]]*)\s+([\s\S]+)$/i,
    );
    if (!header?.[2] || !header[3]) continue;
    const table = unquoteSqlIdent(header[2]);
    if (!table) continue;

    const actions = splitTopLevelSqlClauses(header[3]);
    for (const action of actions) {
      const addMatch = action.match(
        /^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([\s\S]+)$/i,
      );
      if (!addMatch?.[1]) continue;
      const colBody = addMatch[1].trim();
      // Skip ADD CONSTRAINT / ADD PRIMARY KEY / ADD FOREIGN KEY / ADD UNIQUE / ADD CHECK / ADD INDEX
      if (/^(?:CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|CHECK|INDEX|KEY|FULLTEXT|SPATIAL|PARTITION)\b/i.test(colBody)) {
        continue;
      }
      const parsed = parseSqlColumnClause(colBody);
      if (parsed) {
        results.push({
          table,
          column: parsed,
          ...(pkgRoot ? { pkgRoot } : {}),
          ...(dialect ? { dialect } : {}),
        });
      }
    }
  }

  return results;
}

/**
 * Applies `ALTER TABLE ... ADD [COLUMN]` clauses onto matching `sql-ddl` table surfaces.
 */
export function applySqlAlterColumnsToSurfaces(
  surfaces: SurfaceRecord[],
  alters: readonly SqlAlterColumnClause[],
): void {
  if (alters.length === 0) return;
  const byTableLower = new Map<string, SurfaceRecord[]>();
  for (const s of surfaces) {
    if (s.kind !== "table" || s.extractor !== "sql-ddl") continue;
    const tName = String(s.details?.table ?? s.symbol ?? "").split(".").pop()?.toLowerCase();
    if (!tName) continue;
    const list = byTableLower.get(tName) ?? [];
    list.push(s);
    byTableLower.set(tName, list);
  }

  for (const alt of alters) {
    const matches = byTableLower.get(alt.table.toLowerCase());
    if (!matches) continue;
    for (const surf of matches) {
      if (alt.pkgRoot && surf.package_root !== alt.pkgRoot) continue;
      const surfDialect = detectSqlDialectFromPath(surf.file);
      if (alt.dialect && surfDialect && alt.dialect !== surfDialect) continue;

      const details = (surf.details ?? {}) as Record<string, unknown>;
      const colDefs: SqlColumnDef[] = Array.isArray(details.column_defs)
        ? (details.column_defs as SqlColumnDef[])
        : [];
      const exists = colDefs.some((c) => c.name.toLowerCase() === alt.column.name.toLowerCase());
      if (exists) continue;

      colDefs.push({ ...alt.column });
      details.column_defs = colDefs;
      details.columns = colDefs.map((c) => c.name);
      (surf as { details?: Record<string, unknown> }).details = details;
    }
  }
}

function sqlDialectPriority(relFile: string): number {
  const dialect = detectSqlDialectFromPath(relFile);
  if (dialect === "postgres") return 4;
  if (dialect === "mysql") return 3;
  if (dialect === "mssql") return 2;
  if (dialect === "sqlite") return 1;
  return 2;
}

/**
 * Deduplicates `sql-ddl` table surfaces per `package_root + table_name` when parallel
 * dialect folders (`migrations/postgres`, `migrations/mysql`, `migrations/sqlite`) or
 * repeated migrations define the same table. Prefers `postgres` types and merges any
 * additional columns / PKs / FKs from other copies.
 */
export function deduplicateSqlDdlSurfaces(surfaces: SurfaceRecord[]): SurfaceRecord[] {
  const grouped = new Map<string, SurfaceRecord[]>();
  const nonSqlIndices: number[] = [];

  for (let i = 0; i < surfaces.length; i++) {
    const s = surfaces[i]!;
    if (s.kind === "table" && s.extractor === "sql-ddl") {
      const tName = String(s.details?.table ?? s.symbol ?? "").split(".").pop()?.toLowerCase();
      if (tName) {
        const key = `${s.package_root}::${tName}`;
        const list = grouped.get(key) ?? [];
        list.push(s);
        grouped.set(key, list);
        continue;
      }
    }
    nonSqlIndices.push(i);
  }

  const result: SurfaceRecord[] = nonSqlIndices.map((idx) => surfaces[idx]!);

  for (const group of grouped.values()) {
    if (group.length === 1) {
      result.push(group[0]!);
      continue;
    }

    // Sort: highest dialect priority first (postgres > mysql > none/mssql > sqlite),
    // then more columns, then later file path (e.g. newer migration)
    const sorted = [...group].sort((a, b) => {
      const dp = sqlDialectPriority(b.file) - sqlDialectPriority(a.file);
      if (dp !== 0) return dp;
      const aCols = Array.isArray(a.details?.column_defs) ? (a.details!.column_defs as unknown[]).length : 0;
      const bCols = Array.isArray(b.details?.column_defs) ? (b.details!.column_defs as unknown[]).length : 0;
      if (bCols !== aCols) return bCols - aCols;
      return b.file.localeCompare(a.file);
    });

    const primary = sorted[0]!;
    const primaryCols: SqlColumnDef[] = Array.isArray(primary.details?.column_defs)
      ? (primary.details!.column_defs as SqlColumnDef[]).map((c) => ({ ...c }))
      : [];
    const colByLower = new Map<string, SqlColumnDef>(
      primaryCols.map((c) => [c.name.toLowerCase(), c]),
    );
    const dialects = new Set<string>();
    const pDialect = detectSqlDialectFromPath(primary.file);
    if (pDialect) dialects.add(pDialect);

    for (let i = 1; i < sorted.length; i++) {
      const other = sorted[i]!;
      const oDialect = detectSqlDialectFromPath(other.file);
      if (oDialect) dialects.add(oDialect);
      const otherCols = Array.isArray(other.details?.column_defs)
        ? (other.details!.column_defs as SqlColumnDef[])
        : [];
      for (const oc of otherCols) {
        const existing = colByLower.get(oc.name.toLowerCase());
        if (!existing) {
          const copy = { ...oc };
          primaryCols.push(copy);
          colByLower.set(oc.name.toLowerCase(), copy);
        } else {
          if (oc.primary_key && !existing.primary_key) existing.primary_key = true;
          if (oc.required && !existing.required) existing.required = true;
          if (oc.references && !existing.references) existing.references = oc.references;
        }
      }
    }

    result.push({
      ...primary,
      details: {
        ...(primary.details ?? {}),
        ...(primaryCols.length > 0
          ? {
              columns: primaryCols.map((c) => c.name),
              column_defs: primaryCols,
            }
          : {}),
        ...(dialects.size > 1 ? { dialects: [...dialects].sort() } : {}),
      },
    });
  }

  return result;
}

/**
 * Parses a Prisma `schema.prisma` file and extracts `model` blocks, columns,
 * `@id`/`@@id`, `@map`/`@@map`, and `@relation(fields: [...], references: [...])` FKs.
 */
export function extractPrismaSchemaSurfaces(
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
  if (!/\bmodel\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/.test(raw)) return [];

  const lines = raw.split(/\r?\n/);

  // Detect Prisma datasource provider (e.g. `datasource db { provider = "postgresql" | "mongodb" | "mysql" | "sqlserver" | "sqlite" | "cockroachdb" }`)
  const dsMatch = raw.match(/\bdatasource\s+[A-Za-z_][A-Za-z0-9_]*\s*\{([\s\S]*?)\}/);
  const providerMatch = dsMatch?.[1]?.match(/\bprovider\s*=\s*"([^"]+)"/);
  const prismaProvider = providerMatch?.[1]?.trim().toLowerCase();
  const prismaStoreCls = prismaProvider ? classifyDatabaseEngine(prismaProvider) : undefined;
  const prismaStoreFields = prismaStoreCls
    ? storageDetailsFields(prismaStoreCls)
    : { store_kind: "sql", storage_engine: "sql" };

  interface ParsedModel {
    readonly modelName: string;
    readonly tableName: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly bodyLines: string[];
  }

  const models: ParsedModel[] = [];
  const modelToTable = new Map<string, string>();
  const modelFieldToCol = new Map<string, Map<string, string>>();

  // Pass 1: locate all `model Name { ... }` blocks and their `@@map` / `@map` names
  for (let i = 0; i < lines.length; i++) {
    const strippedLine = lines[i]!.replace(/\/\/.*$/, "").trim();
    const m = strippedLine.match(/^model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/);
    if (!m?.[1]) continue;
    const modelName = m[1];
    const startLine = i + 1;
    let depth = (strippedLine.match(/\{/g)?.length ?? 0) - (strippedLine.match(/\}/g)?.length ?? 0);
    const bodyLines: string[] = [];
    let endLine = startLine;
    while (depth > 0 && i + 1 < lines.length) {
      i++;
      const cur = lines[i]!;
      const noComment = cur.replace(/\/\/.*$/, "");
      depth += (noComment.match(/\{/g)?.length ?? 0) - (noComment.match(/\}/g)?.length ?? 0);
      endLine = i + 1;
      if (depth > 0) {
        bodyLines.push(noComment);
      }
    }

    let tableName = modelName;
    const fieldMap = new Map<string, string>();
    for (const bl of bodyLines) {
      const trimmed = bl.trim();
      const mapTable = trimmed.match(/^@@map\(\s*(?:name\s*:\s*)?"([^"]+)"\s*\)/);
      if (mapTable?.[1]) {
        tableName = mapTable[1];
        continue;
      }
      if (!trimmed || trimmed.startsWith("@@")) continue;
      const fm = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\[\]|\?)?(?:\s+(.*))?$/);
      if (fm?.[1]) {
        const colMap = (fm[3] ?? "").match(/@map\(\s*(?:name\s*:\s*)?"([^"]+)"\s*\)/);
        fieldMap.set(fm[1], colMap?.[1] ?? fm[1]);
      }
    }

    models.push({ modelName, tableName, startLine, endLine, bodyLines });
    modelToTable.set(modelName, tableName);
    modelFieldToCol.set(modelName, fieldMap);
  }

  // Pass 2: parse columns, PKs, and @relation FKs per model
  const surfaces: SurfaceRecord[] = [];
  for (const mod of models) {
    const columnDefs: SqlColumnDef[] = [];
    const colByField = new Map<string, SqlColumnDef>();
    const compositePkFields = new Set<string>();
    const fkAssignments: Array<{ field: string; targetTable: string; targetCol: string }> = [];

    for (const bl of mod.bodyLines) {
      const trimmed = bl.trim();
      if (!trimmed) continue;

      // Composite primary key: @@id([a, b])
      const compId = trimmed.match(/^@@id\(\s*(?:fields\s*:\s*)?\[([^\]]+)\]/);
      if (compId?.[1]) {
        for (const f of compId[1].split(",")) {
          const clean = f.trim().replace(/\(.*\)$/, "").trim();
          if (clean) compositePkFields.add(clean);
        }
        continue;
      }

      if (trimmed.startsWith("@@")) continue;

      const fieldMatch = trimmed.match(
        /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(\[\]|\?)?(?:\s+(.*))?$/,
      );
      if (!fieldMatch?.[1] || !fieldMatch[2]) continue;

      const fieldName = fieldMatch[1];
      const baseType = fieldMatch[2];
      const modifier = fieldMatch[3] ?? "";
      const attrs = fieldMatch[4] ?? "";

      const isModelRef = modelToTable.has(baseType);
      const relMatch = attrs.match(/@relation\(([^)]*)\)/);

      if (relMatch?.[1]) {
        const relBody = relMatch[1];
        const fieldsMatch = relBody.match(/\bfields\s*:\s*\[([^\]]+)\]/);
        const refsMatch = relBody.match(/\breferences\s*:\s*\[([^\]]+)\]/);
        if (fieldsMatch?.[1] && refsMatch?.[1]) {
          const srcFields = fieldsMatch[1].split(",").map((s) => s.trim()).filter(Boolean);
          const tgtFields = refsMatch[1].split(",").map((s) => s.trim()).filter(Boolean);
          const targetTable = modelToTable.get(baseType) ?? baseType;
          const targetFieldMap = modelFieldToCol.get(baseType);
          for (let j = 0; j < srcFields.length; j++) {
            const sf = srcFields[j]!;
            const tfRaw = tgtFields[j] ?? tgtFields[0] ?? "id";
            const tf = targetFieldMap?.get(tfRaw) ?? tfRaw;
            fkAssignments.push({ field: sf, targetTable, targetCol: tf });
          }
        }
      }

      // Skip navigation/relation fields (not actual DB columns)
      if (isModelRef || relMatch) continue;

      const colMap = attrs.match(/@map\(\s*(?:name\s*:\s*)?"([^"]+)"\s*\)/);
      const colName = colMap?.[1] ?? fieldName;
      const isPk = /@id\b/.test(attrs);
      const isOptional = modifier === "?";
      const isRequired = isPk || !isOptional;
      const displayType = modifier === "[]" ? `${baseType}[]` : baseType;

      const def: SqlColumnDef = {
        name: colName,
        type: displayType,
        ...(isRequired ? { required: true } : {}),
        ...(isPk ? { primary_key: true } : {}),
      };
      columnDefs.push(def);
      colByField.set(fieldName, def);
    }

    for (const pkField of compositePkFields) {
      const col = colByField.get(pkField);
      if (col) {
        col.primary_key = true;
        col.required = true;
      }
    }

    for (const fk of fkAssignments) {
      const col = colByField.get(fk.field);
      if (col && !col.references) {
        col.references = `${fk.targetTable}.${fk.targetCol}`;
      }
    }

    surfaces.push({
      surface_id: `table:${mod.tableName}`,
      kind: "table",
      facet: "stores",
      package_root: pkgRoot,
      denominator: "declarative_spec",
      extractor: "prisma-schema",
      file: relFile,
      lines: [mod.startLine, mod.endLine],
      symbol: mod.modelName,
      details: {
        table: mod.tableName,
        ...(mod.tableName !== mod.modelName ? { model: mod.modelName } : {}),
        ...prismaStoreFields,
        columns: columnDefs.map((c) => c.name),
        column_defs: columnDefs,
      },
    });
  }

  return surfaces;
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
    if (
      !tableName ||
      tableName.startsWith("#") ||
      /^(?:postgres-db|sql-db)$/i.test(tableName) ||
      /EntityTypeConfiguration$/i.test(tableName)
    ) {
      continue;
    }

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

  // Apply any same-file ALTER TABLE ... ADD COLUMN and FOREIGN KEY constraints
  const sameFileAlters = extractSqlAlterColumns(raw, pkgRoot, detectSqlDialectFromPath(relFile));
  applySqlAlterColumnsToSurfaces(surfaces, sameFileAlters);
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
