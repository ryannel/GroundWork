import fs from "node:fs";
import path from "node:path";
import type { SurfaceRecord } from "@groundwork/schema";
import {
  classifyStorageConnection,
  storageDetailsFields,
  type StorageClassification,
} from "./storage-classifier.js";

// ── HCL2 Lexical Parser (comment, string, interpolation, and heredoc safe) ──

interface HclBlock {
  readonly type: string;
  readonly labels: readonly string[];
  readonly body: string;
  readonly startLine: number;
  readonly endLine: number;
}

function countNewlines(text: string, from: number, to: number): number {
  let n = 0;
  for (let i = from; i < to; i++) {
    if (text.charCodeAt(i) === 10) n++;
  }
  return n;
}

function skipHclWhitespaceAndComments(src: string, start: number): number {
  let i = start;
  const len = src.length;
  while (i < len) {
    const ch = src[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "#") {
      while (i < len && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < len && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < len && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i = Math.min(len, i + 2);
      continue;
    }
    break;
  }
  return i;
}

function skipHclQuotedString(src: string, start: number): number {
  let i = start + 1; // skip opening "
  const len = src.length;
  while (i < len) {
    const ch = src[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "$" && src[i + 1] === "{") {
      i += 2;
      let interpDepth = 1;
      while (i < len && interpDepth > 0) {
        if (src[i] === '"') {
          i = skipHclQuotedString(src, i);
          continue;
        }
        if (src[i] === "{") interpDepth++;
        else if (src[i] === "}") interpDepth--;
        i++;
      }
      continue;
    }
    if (ch === '"') {
      return i + 1;
    }
    i++;
  }
  return len;
}

function skipHclHeredoc(src: string, start: number): number {
  // Matches <<EOF or <<-EOF
  const headerMatch = src.slice(start).match(/^<<-?([A-Za-z_][A-Za-z0-9_-]*)[ \t]*\r?\n/);
  if (!headerMatch) return start + 2;
  const delim = headerMatch[1]!;
  let i = start + headerMatch[0].length;
  const len = src.length;
  while (i < len) {
    const nl = src.indexOf("\n", i);
    const lineEnd = nl === -1 ? len : nl;
    const line = src.slice(i, lineEnd).replace(/\r$/, "").trim();
    i = nl === -1 ? len : nl + 1;
    if (line === delim) return i;
  }
  return len;
}

function findMatchingBrace(src: string, openBraceIdx: number): number {
  let i = openBraceIdx + 1;
  let depth = 1;
  const len = src.length;
  while (i < len && depth > 0) {
    const ch = src[i]!;
    if (ch === "#") {
      while (i < len && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < len && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < len && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i = Math.min(len, i + 2);
      continue;
    }
    if (ch === '"') {
      i = skipHclQuotedString(src, i);
      continue;
    }
    if (ch === "<" && src[i + 1] === "<") {
      i = skipHclHeredoc(src, i);
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    i++;
  }
  return depth === 0 ? i - 1 : len;
}

function scanHclBlocks(src: string): HclBlock[] {
  const blocks: HclBlock[] = [];
  const len = src.length;
  let i = 0;

  while (i < len) {
    i = skipHclWhitespaceAndComments(src, i);
    if (i >= len) break;

    const blockStart = i;
    if (!/[A-Za-z_]/.test(src[i]!)) {
      while (i < len && src[i] !== "\n") i++;
      continue;
    }
    let idEnd = i;
    while (idEnd < len && /[A-Za-z0-9_-]/.test(src[idEnd]!)) idEnd++;
    const blockType = src.slice(i, idEnd);
    i = skipHclWhitespaceAndComments(src, idEnd);

    // If followed by `=`, this is a top-level attribute (e.g. in .tfvars or terragrunt.hcl), not a block
    if (src[i] === "=") {
      i = skipHclExpression(src, i + 1);
      continue;
    }

    const labels: string[] = [];
    let foundBrace = false;
    while (i < len) {
      i = skipHclWhitespaceAndComments(src, i);
      if (i >= len) break;
      if (src[i] === '"') {
        const strEnd = skipHclQuotedString(src, i);
        labels.push(src.slice(i + 1, strEnd - 1));
        i = strEnd;
      } else if (/[A-Za-z_]/.test(src[i]!)) {
        let lEnd = i;
        while (lEnd < len && /[A-Za-z0-9_-]/.test(src[lEnd]!)) lEnd++;
        labels.push(src.slice(i, lEnd));
        i = lEnd;
      } else if (src[i] === "{") {
        foundBrace = true;
        break;
      } else {
        break;
      }
    }

    if (!foundBrace) {
      while (i < len && src[i] !== "\n") i++;
      continue;
    }

    const closeIdx = findMatchingBrace(src, i);
    const body = src.slice(i + 1, closeIdx);
    const startLine = 1 + countNewlines(src, 0, blockStart);
    const endLine = startLine + countNewlines(src, blockStart, Math.min(len, closeIdx + 1));
    blocks.push({ type: blockType, labels, body, startLine, endLine });
    i = closeIdx + 1;
  }

  return blocks;
}

function skipHclExpression(src: string, start: number): number {
  let i = skipHclWhitespaceAndComments(src, start);
  const len = src.length;
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;

  while (i < len) {
    const ch = src[i]!;
    if (ch === "#") {
      while (i < len && src[i] !== "\n") i++;
      if (braceDepth === 0 && bracketDepth === 0 && parenDepth === 0) return i;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < len && src[i] !== "\n") i++;
      if (braceDepth === 0 && bracketDepth === 0 && parenDepth === 0) return i;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < len && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i = Math.min(len, i + 2);
      continue;
    }
    if (ch === '"') {
      i = skipHclQuotedString(src, i);
      continue;
    }
    if (ch === "<" && src[i + 1] === "<") {
      i = skipHclHeredoc(src, i);
      continue;
    }
    if (ch === "{") braceDepth++;
    else if (ch === "}") {
      if (braceDepth === 0) return i;
      braceDepth--;
    } else if (ch === "[") bracketDepth++;
    else if (ch === "]") {
      if (bracketDepth === 0) return i;
      bracketDepth--;
    } else if (ch === "(") parenDepth++;
    else if (ch === ")") {
      if (parenDepth === 0) return i;
      parenDepth--;
    } else if (ch === "\n" && braceDepth === 0 && bracketDepth === 0 && parenDepth === 0) {
      return i + 1;
    }
    i++;
  }
  return len;
}

/**
 * Extracts top-level `key = rawValueExpr` assignments inside an HCL block body (ignoring nested blocks).
 */
function extractHclAttributes(body: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const len = body.length;
  let i = 0;

  while (i < len) {
    i = skipHclWhitespaceAndComments(body, i);
    if (i >= len) break;

    let key: string;
    if (body[i] === '"') {
      const kEnd = skipHclQuotedString(body, i);
      key = body.slice(i + 1, kEnd - 1);
      i = kEnd;
    } else if (/[A-Za-z_]/.test(body[i]!)) {
      let kEnd = i;
      while (kEnd < len && /[A-Za-z0-9_.-]/.test(body[kEnd]!)) kEnd++;
      key = body.slice(i, kEnd);
      i = kEnd;
    } else {
      i++;
      continue;
    }

    i = skipHclWhitespaceAndComments(body, i);
    if (body[i] === "=") {
      const valStart = skipHclWhitespaceAndComments(body, i + 1);
      const valEnd = skipHclExpression(body, valStart);
      const rawVal = body.slice(valStart, valEnd).trim().replace(/,$/, "").trim();
      if (rawVal) attrs.set(key, rawVal);
      i = valEnd;
      continue;
    }

    // Nested block: skip labels + `{ ... }`
    while (i < len && body[i] !== "{" && body[i] !== "\n") {
      if (body[i] === '"') i = skipHclQuotedString(body, i);
      else i++;
    }
    if (body[i] === "{") {
      i = findMatchingBrace(body, i) + 1;
    }
  }
  return attrs;
}

/**
 * Extracts nested blocks of a given type inside an HCL block body (e.g. `capabilities { name = "EnableMongo" }`).
 */
function extractHclSubBlocks(body: string, wantedType?: string): HclBlock[] {
  const all = scanHclBlocks(body);
  return wantedType ? all.filter((b) => b.type === wantedType) : all;
}

function unquoteHclString(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (/^(?:true|false|\d+(?:\.\d+)?)$/.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

// ── Module Context (variables, locals, tfvars, parent resources) ──

interface ParentAccountInfo {
  readonly resourceType: string;
  readonly tfName: string;
  readonly name?: string;
  readonly engine?: string;
  readonly databaseVersion?: string;
  readonly kind?: string;
  readonly capabilities: readonly string[];
  readonly isHnsEnabled?: boolean;
  readonly cloudProvider?: string;
  readonly classification?: StorageClassification;
}

interface TfModuleContext {
  readonly vars: Map<string, string>;
  readonly locals: Map<string, string>;
  readonly parents: Map<string, ParentAccountInfo>;
}

function resolveHclValue(
  rawExpr: string | undefined,
  ctx: TfModuleContext,
  depth = 0,
): string | undefined {
  if (!rawExpr || depth > 4) return undefined;
  const trimmed = rawExpr.trim();
  if (!trimmed) return undefined;

  // Direct variable reference: var.foo
  const varMatch = trimmed.match(/^var\.([A-Za-z0-9_-]+)$/);
  if (varMatch?.[1]) {
    return ctx.vars.get(varMatch[1]);
  }

  // Direct local reference: local.bar
  const localMatch = trimmed.match(/^local\.([A-Za-z0-9_-]+)$/);
  if (localMatch?.[1]) {
    const rawLocal = ctx.locals.get(localMatch[1]);
    return rawLocal ? resolveHclValue(rawLocal, ctx, depth + 1) : undefined;
  }

  // Cross-resource reference: azurerm_cosmosdb_account.main.name or data.azurerm_cosmosdb_account.main.name
  const resRefMatch = trimmed.match(/^(?:data\.)?([a-zA-Z0-9_]+)\.([a-zA-Z0-9_-]+)\.(?:name|id|cluster_identifier|identifier|bucket|endpoint)$/);
  if (resRefMatch?.[1] && resRefMatch[2]) {
    const parent = ctx.parents.get(`${resRefMatch[1]}.${resRefMatch[2]}`);
    if (parent?.name) return parent.name;
    return resRefMatch[2];
  }

  // Quoted string (possibly with ${...} interpolations)
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    if (!inner.includes("${")) return inner.trim() || undefined;
    const replaced = inner.replace(/\$\{([^}]+)\}/g, (full, expr: string) => {
      const resolved = resolveHclValue(expr.trim(), ctx, depth + 1);
      return resolved ?? full;
    });
    return replaced.trim() || undefined;
  }

  // Bare boolean or number
  if (/^(?:true|false|\d+(?:\.\d+)?)$/.test(trimmed)) return trimmed;

  return undefined;
}

function cleanResolvedName(resolved: string | undefined, fallback: string): string {
  if (!resolved) return fallback;
  const trimmed = resolved.trim();
  if (!trimmed) return fallback;
  if (trimmed.includes("${")) {
    const stripped = trimmed
      .replace(/\$\{[^}]+\}/g, "")
      .replace(/^[-_./]+|[-_./]+$/g, "")
      .replace(/[-_]{2,}/g, "-");
    return stripped.length >= 3 ? stripped : fallback;
  }
  return trimmed;
}

// ── Terraform Resource & Storage Classification Rules ──

interface TfStaticRule {
  readonly kind: "table" | "topic" | "subscription" | "job";
  readonly facet: "stores" | "messages_published" | "messages_consumed" | "jobs";
  readonly storeKind?: string;
  readonly storageProvider?: string;
  readonly storageEngine?: string;
  readonly storageApi?: string;
  readonly broker?: string;
  readonly nameAttrs?: readonly string[];
}

const TF_RESOURCE_RULES: Readonly<Record<string, TfStaticRule>> = {
  // ── Azure Cosmos DB (exact APIs!) ──
  azurerm_cosmosdb_account: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-sql",
    storageProvider: "azure-cosmosdb",
    storageEngine: "cosmos-sql",
    storageApi: "nosql",
  },
  azurerm_cosmosdb_sql_database: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-sql",
    storageProvider: "azure-cosmosdb",
    storageEngine: "cosmos-sql",
    storageApi: "nosql",
  },
  azurerm_cosmosdb_sql_container: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-sql",
    storageProvider: "azure-cosmosdb",
    storageEngine: "cosmos-sql",
    storageApi: "nosql",
  },
  azurerm_cosmosdb_mongo_database: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-mongodb",
    storageProvider: "azure-cosmosdb",
    storageEngine: "mongodb",
    storageApi: "mongodb",
  },
  azurerm_cosmosdb_mongo_collection: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-mongodb",
    storageProvider: "azure-cosmosdb",
    storageEngine: "mongodb",
    storageApi: "mongodb",
  },
  azurerm_mongo_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-mongodb-vcore",
    storageProvider: "azure-cosmosdb",
    storageEngine: "mongodb",
    storageApi: "mongodb-vcore",
  },
  azurerm_cosmosdb_mongo_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-mongodb-vcore",
    storageProvider: "azure-cosmosdb",
    storageEngine: "mongodb",
    storageApi: "mongodb-vcore",
  },
  azurerm_cosmosdb_cassandra_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-cassandra",
    storageProvider: "azure-cosmosdb",
    storageEngine: "cassandra",
    storageApi: "cassandra",
  },
  azurerm_cosmosdb_cassandra_keyspace: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-cassandra",
    storageProvider: "azure-cosmosdb",
    storageEngine: "cassandra",
    storageApi: "cassandra",
  },
  azurerm_cosmosdb_cassandra_table: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-cassandra",
    storageProvider: "azure-cosmosdb",
    storageEngine: "cassandra",
    storageApi: "cassandra",
  },
  azurerm_cosmosdb_gremlin_database: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-gremlin",
    storageProvider: "azure-cosmosdb",
    storageEngine: "gremlin",
    storageApi: "gremlin",
  },
  azurerm_cosmosdb_gremlin_graph: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-gremlin",
    storageProvider: "azure-cosmosdb",
    storageEngine: "gremlin",
    storageApi: "gremlin",
  },
  azurerm_cosmosdb_table: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-table",
    storageProvider: "azure-cosmosdb",
    storageEngine: "azure-table",
    storageApi: "table",
  },
  azurerm_cosmosdb_postgresql_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "cosmosdb-postgresql",
    storageProvider: "azure-cosmosdb",
    storageEngine: "postgresql",
    storageApi: "postgresql",
  },

  // ── MongoDB Atlas ──
  mongodbatlas_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "mongodb-atlas",
    storageProvider: "mongodb-atlas",
    storageEngine: "mongodb",
    storageApi: "mongodb",
  },
  mongodbatlas_advanced_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "mongodb-atlas",
    storageProvider: "mongodb-atlas",
    storageEngine: "mongodb",
    storageApi: "mongodb",
  },
  mongodbatlas_serverless_instance: {
    kind: "table",
    facet: "stores",
    storeKind: "mongodb-atlas",
    storageProvider: "mongodb-atlas",
    storageEngine: "mongodb",
    storageApi: "mongodb",
  },
  mongodbatlas_flex_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "mongodb-atlas",
    storageProvider: "mongodb-atlas",
    storageEngine: "mongodb",
    storageApi: "mongodb",
  },
  mongodbatlas_search_index: {
    kind: "table",
    facet: "stores",
    storeKind: "mongodb-atlas",
    storageProvider: "mongodb-atlas",
    storageEngine: "mongodb",
    storageApi: "atlas-search",
    nameAttrs: ["name", "collection_name"],
  },
  mongodbatlas_online_archive: {
    kind: "table",
    facet: "stores",
    storeKind: "mongodb-atlas",
    storageProvider: "mongodb-atlas",
    storageEngine: "mongodb",
    storageApi: "mongodb",
    nameAttrs: ["coll_name", "db_name", "cluster_name"],
  },

  // ── Azure Storage, Relational, Cache, Search, Analytics ──
  azurerm_storage_account: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-storage",
    storageProvider: "azure-storage",
    storageEngine: "azure-storage",
  },
  azurerm_storage_container: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-blob",
    storageProvider: "azure-storage",
    storageEngine: "azure-blob",
  },
  azurerm_storage_table: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-table",
    storageProvider: "azure-storage",
    storageEngine: "azure-table",
  },
  azurerm_storage_queue: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-queue",
    storageProvider: "azure-storage",
    storageEngine: "azure-queue",
  },
  azurerm_storage_share: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-files",
    storageProvider: "azure-storage",
    storageEngine: "azure-files",
  },
  azurerm_storage_data_lake_gen2_filesystem: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-adls",
    storageProvider: "azure-storage",
    storageEngine: "adls-gen2",
  },
  azurerm_postgresql_flexible_server: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-postgresql",
    storageProvider: "azure-postgresql",
    storageEngine: "postgresql",
  },
  azurerm_postgresql_flexible_server_database: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-postgresql",
    storageProvider: "azure-postgresql",
    storageEngine: "postgresql",
  },
  azurerm_postgresql_server: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-postgresql",
    storageProvider: "azure-postgresql",
    storageEngine: "postgresql",
  },
  azurerm_postgresql_database: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-postgresql",
    storageProvider: "azure-postgresql",
    storageEngine: "postgresql",
  },
  azurerm_mysql_flexible_server: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-mysql",
    storageProvider: "azure-mysql",
    storageEngine: "mysql",
  },
  azurerm_mysql_flexible_server_database: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-mysql",
    storageProvider: "azure-mysql",
    storageEngine: "mysql",
  },
  azurerm_mysql_server: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-mysql",
    storageProvider: "azure-mysql",
    storageEngine: "mysql",
  },
  azurerm_mysql_database: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-mysql",
    storageProvider: "azure-mysql",
    storageEngine: "mysql",
  },
  azurerm_mariadb_server: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-mariadb",
    storageProvider: "azure-mariadb",
    storageEngine: "mariadb",
  },
  azurerm_mariadb_database: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-mariadb",
    storageProvider: "azure-mariadb",
    storageEngine: "mariadb",
  },
  azurerm_mssql_server: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-sql",
    storageProvider: "azure-sql",
    storageEngine: "sqlserver",
  },
  azurerm_mssql_database: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-sql",
    storageProvider: "azure-sql",
    storageEngine: "sqlserver",
  },
  azurerm_sql_server: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-sql",
    storageProvider: "azure-sql",
    storageEngine: "sqlserver",
  },
  azurerm_sql_database: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-sql",
    storageProvider: "azure-sql",
    storageEngine: "sqlserver",
  },
  azurerm_redis_cache: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-redis",
    storageProvider: "azure-redis",
    storageEngine: "redis",
  },
  azurerm_redis_enterprise_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-redis",
    storageProvider: "azure-redis",
    storageEngine: "redis",
  },
  azurerm_redis_enterprise_database: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-redis",
    storageProvider: "azure-redis",
    storageEngine: "redis",
  },
  azurerm_managed_redis: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-redis",
    storageProvider: "azure-redis",
    storageEngine: "redis",
  },
  azurerm_search_service: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-ai-search",
    storageProvider: "azure-ai-search",
    storageEngine: "search",
  },
  azurerm_kusto_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-kusto",
    storageProvider: "azure-data-explorer",
    storageEngine: "kusto",
  },
  azurerm_kusto_database: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-kusto",
    storageProvider: "azure-data-explorer",
    storageEngine: "kusto",
  },
  azurerm_synapse_workspace: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-synapse",
    storageProvider: "azure-synapse",
    storageEngine: "sqlserver",
  },
  azurerm_synapse_sql_pool: {
    kind: "table",
    facet: "stores",
    storeKind: "azure-synapse",
    storageProvider: "azure-synapse",
    storageEngine: "sqlserver",
  },

  // ── AWS Storage, Relational, NoSQL, Cache, Search, Analytics ──
  aws_s3_bucket: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-s3",
    storageProvider: "aws-s3",
    storageEngine: "s3",
    nameAttrs: ["bucket", "bucket_prefix", "name"],
  },
  aws_dynamodb_table: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-dynamodb",
    storageProvider: "aws-dynamodb",
    storageEngine: "dynamodb",
  },
  aws_db_instance: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-rds",
    storageProvider: "aws-rds",
    storageEngine: "sql",
    nameAttrs: ["db_name", "identifier", "name"],
  },
  aws_rds_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-aurora",
    storageProvider: "aws-aurora",
    storageEngine: "sql",
    nameAttrs: ["database_name", "cluster_identifier", "name"],
  },
  aws_docdb_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-documentdb",
    storageProvider: "aws-documentdb",
    storageEngine: "mongodb",
    storageApi: "mongodb",
    nameAttrs: ["cluster_identifier", "name"],
  },
  aws_elasticache_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-elasticache-redis",
    storageProvider: "aws-elasticache",
    storageEngine: "redis",
    nameAttrs: ["cluster_id", "name"],
  },
  aws_elasticache_replication_group: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-elasticache-redis",
    storageProvider: "aws-elasticache",
    storageEngine: "redis",
    nameAttrs: ["replication_group_id", "name"],
  },
  aws_elasticache_serverless_cache: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-elasticache-redis",
    storageProvider: "aws-elasticache",
    storageEngine: "redis",
  },
  aws_memorydb_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-memorydb",
    storageProvider: "aws-memorydb",
    storageEngine: "redis",
  },
  aws_opensearch_domain: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-opensearch",
    storageProvider: "aws-opensearch",
    storageEngine: "opensearch",
    nameAttrs: ["domain_name", "name"],
  },
  aws_opensearchserverless_collection: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-opensearch",
    storageProvider: "aws-opensearch",
    storageEngine: "opensearch",
  },
  aws_elasticsearch_domain: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-elasticsearch",
    storageProvider: "aws-elasticsearch",
    storageEngine: "elasticsearch",
    nameAttrs: ["domain_name", "name"],
  },
  aws_redshift_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-redshift",
    storageProvider: "aws-redshift",
    storageEngine: "redshift",
    nameAttrs: ["database_name", "cluster_identifier", "name"],
  },
  aws_redshiftserverless_namespace: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-redshift",
    storageProvider: "aws-redshift",
    storageEngine: "redshift",
    nameAttrs: ["db_name", "namespace_name", "name"],
  },
  aws_neptune_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-neptune",
    storageProvider: "aws-neptune",
    storageEngine: "neptune",
    nameAttrs: ["cluster_identifier", "name"],
  },
  aws_keyspaces_keyspace: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-keyspaces",
    storageProvider: "aws-keyspaces",
    storageEngine: "cassandra",
  },
  aws_keyspaces_table: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-keyspaces",
    storageProvider: "aws-keyspaces",
    storageEngine: "cassandra",
    nameAttrs: ["table_name", "name"],
  },
  aws_efs_file_system: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-efs",
    storageProvider: "aws-efs",
    storageEngine: "nfs",
    nameAttrs: ["creation_token", "name"],
  },
  aws_timestreamwrite_database: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-timestream",
    storageProvider: "aws-timestream",
    storageEngine: "timestream",
    nameAttrs: ["database_name", "name"],
  },
  aws_timestreamwrite_table: {
    kind: "table",
    facet: "stores",
    storeKind: "aws-timestream",
    storageProvider: "aws-timestream",
    storageEngine: "timestream",
    nameAttrs: ["table_name", "name"],
  },

  // ── GCP Storage, Relational, NoSQL, Cache, Analytics ──
  google_storage_bucket: {
    kind: "table",
    facet: "stores",
    storeKind: "gcs",
    storageProvider: "gcp-gcs",
    storageEngine: "gcs",
  },
  google_sql_database_instance: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-cloud-sql",
    storageProvider: "gcp-cloud-sql",
    storageEngine: "sql",
  },
  google_sql_database: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-cloud-sql",
    storageProvider: "gcp-cloud-sql",
    storageEngine: "sql",
  },
  google_alloydb_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-alloydb",
    storageProvider: "gcp-alloydb",
    storageEngine: "postgresql",
    nameAttrs: ["cluster_id", "name"],
  },
  google_alloydb_instance: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-alloydb",
    storageProvider: "gcp-alloydb",
    storageEngine: "postgresql",
    nameAttrs: ["instance_id", "name"],
  },
  google_spanner_instance: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-spanner",
    storageProvider: "gcp-spanner",
    storageEngine: "spanner",
  },
  google_spanner_database: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-spanner",
    storageProvider: "gcp-spanner",
    storageEngine: "spanner",
  },
  google_bigtable_instance: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-bigtable",
    storageProvider: "gcp-bigtable",
    storageEngine: "bigtable",
  },
  google_bigtable_table: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-bigtable",
    storageProvider: "gcp-bigtable",
    storageEngine: "bigtable",
  },
  google_bigquery_dataset: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-bigquery",
    storageProvider: "gcp-bigquery",
    storageEngine: "bigquery",
    nameAttrs: ["dataset_id", "name"],
  },
  google_bigquery_table: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-bigquery",
    storageProvider: "gcp-bigquery",
    storageEngine: "bigquery",
    nameAttrs: ["table_id", "name"],
  },
  google_firestore_database: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-firestore",
    storageProvider: "gcp-firestore",
    storageEngine: "firestore",
  },
  google_redis_instance: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-memorystore-redis",
    storageProvider: "gcp-memorystore",
    storageEngine: "redis",
  },
  google_redis_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-memorystore-redis",
    storageProvider: "gcp-memorystore",
    storageEngine: "redis",
  },
  google_memorystore_instance: {
    kind: "table",
    facet: "stores",
    storeKind: "gcp-memorystore-valkey",
    storageProvider: "gcp-memorystore",
    storageEngine: "valkey",
    nameAttrs: ["instance_id", "name"],
  },

  // ── Managed SaaS Data Providers ──
  ec_deployment: {
    kind: "table",
    facet: "stores",
    storeKind: "elastic-cloud",
    storageProvider: "elastic-cloud",
    storageEngine: "elasticsearch",
  },
  snowflake_database: {
    kind: "table",
    facet: "stores",
    storeKind: "snowflake",
    storageProvider: "snowflake",
    storageEngine: "snowflake",
  },
  snowflake_schema: {
    kind: "table",
    facet: "stores",
    storeKind: "snowflake",
    storageProvider: "snowflake",
    storageEngine: "snowflake",
  },
  snowflake_table: {
    kind: "table",
    facet: "stores",
    storeKind: "snowflake",
    storageProvider: "snowflake",
    storageEngine: "snowflake",
  },
  snowflake_warehouse: {
    kind: "table",
    facet: "stores",
    storeKind: "snowflake",
    storageProvider: "snowflake",
    storageEngine: "snowflake",
  },
  neon_project: {
    kind: "table",
    facet: "stores",
    storeKind: "neon",
    storageProvider: "neon",
    storageEngine: "postgresql",
  },
  neon_database: {
    kind: "table",
    facet: "stores",
    storeKind: "neon",
    storageProvider: "neon",
    storageEngine: "postgresql",
  },
  supabase_project: {
    kind: "table",
    facet: "stores",
    storeKind: "supabase",
    storageProvider: "supabase",
    storageEngine: "postgresql",
  },
  planetscale_database: {
    kind: "table",
    facet: "stores",
    storeKind: "planetscale",
    storageProvider: "planetscale",
    storageEngine: "mysql",
  },
  cockroach_cluster: {
    kind: "table",
    facet: "stores",
    storeKind: "cockroachdb",
    storageProvider: "cockroachdb-cloud",
    storageEngine: "cockroachdb",
  },
  cockroach_database: {
    kind: "table",
    facet: "stores",
    storeKind: "cockroachdb",
    storageProvider: "cockroachdb-cloud",
    storageEngine: "cockroachdb",
  },
  upstash_redis_database: {
    kind: "table",
    facet: "stores",
    storeKind: "upstash-redis",
    storageProvider: "upstash",
    storageEngine: "redis",
    nameAttrs: ["database_name", "name"],
  },
  aiven_pg: {
    kind: "table",
    facet: "stores",
    storeKind: "aiven-pg",
    storageProvider: "aiven",
    storageEngine: "postgresql",
    nameAttrs: ["service_name", "name"],
  },
  aiven_mysql: {
    kind: "table",
    facet: "stores",
    storeKind: "aiven-mysql",
    storageProvider: "aiven",
    storageEngine: "mysql",
    nameAttrs: ["service_name", "name"],
  },
  aiven_redis: {
    kind: "table",
    facet: "stores",
    storeKind: "aiven-redis",
    storageProvider: "aiven",
    storageEngine: "redis",
    nameAttrs: ["service_name", "name"],
  },
  aiven_valkey: {
    kind: "table",
    facet: "stores",
    storeKind: "aiven-valkey",
    storageProvider: "aiven",
    storageEngine: "valkey",
    nameAttrs: ["service_name", "name"],
  },
  aiven_opensearch: {
    kind: "table",
    facet: "stores",
    storeKind: "aiven-opensearch",
    storageProvider: "aiven",
    storageEngine: "opensearch",
    nameAttrs: ["service_name", "name"],
  },
  aiven_cassandra: {
    kind: "table",
    facet: "stores",
    storeKind: "aiven-cassandra",
    storageProvider: "aiven",
    storageEngine: "cassandra",
    nameAttrs: ["service_name", "name"],
  },
  aiven_clickhouse: {
    kind: "table",
    facet: "stores",
    storeKind: "aiven-clickhouse",
    storageProvider: "aiven",
    storageEngine: "clickhouse",
    nameAttrs: ["service_name", "name"],
  },
  clickhouse_service: {
    kind: "table",
    facet: "stores",
    storeKind: "clickhouse",
    storageProvider: "clickhouse-cloud",
    storageEngine: "clickhouse",
  },
  pinecone_index: {
    kind: "table",
    facet: "stores",
    storeKind: "pinecone",
    storageProvider: "pinecone",
    storageEngine: "pinecone",
  },
  astra_database: {
    kind: "table",
    facet: "stores",
    storeKind: "datastax-astra",
    storageProvider: "datastax-astra",
    storageEngine: "cassandra",
  },

  // ── Topics / Queues / Event Streams ──
  azurerm_servicebus_namespace: { kind: "topic", facet: "messages_published", broker: "azure-servicebus" },
  azurerm_servicebus_topic: { kind: "topic", facet: "messages_published", broker: "azure-servicebus" },
  azurerm_servicebus_queue: { kind: "topic", facet: "messages_published", broker: "azure-servicebus" },
  azurerm_servicebus_subscription: { kind: "subscription", facet: "messages_consumed", broker: "azure-servicebus" },
  azurerm_eventhub_namespace: { kind: "topic", facet: "messages_published", broker: "azure-eventhub" },
  azurerm_eventhub: { kind: "topic", facet: "messages_published", broker: "azure-eventhub" },
  azurerm_eventgrid_topic: { kind: "topic", facet: "messages_published", broker: "azure-eventgrid" },
  azurerm_eventgrid_event_subscription: { kind: "subscription", facet: "messages_consumed", broker: "azure-eventgrid" },
  aws_sqs_queue: { kind: "topic", facet: "messages_published", broker: "aws-sqs" },
  aws_sns_topic: { kind: "topic", facet: "messages_published", broker: "aws-sns" },
  aws_kinesis_stream: { kind: "topic", facet: "messages_published", broker: "aws-kinesis" },
  aws_msk_cluster: { kind: "topic", facet: "messages_published", broker: "aws-msk", nameAttrs: ["cluster_name", "name"] },
  aws_msk_serverless_cluster: { kind: "topic", facet: "messages_published", broker: "aws-msk", nameAttrs: ["cluster_name", "name"] },
  confluent_kafka_topic: { kind: "topic", facet: "messages_published", broker: "kafka", nameAttrs: ["topic_name", "name"] },
  kafka_topic: { kind: "topic", facet: "messages_published", broker: "kafka" },
  aiven_kafka_topic: { kind: "topic", facet: "messages_published", broker: "kafka", nameAttrs: ["topic_name", "name"] },
  upstash_kafka_topic: { kind: "topic", facet: "messages_published", broker: "kafka", nameAttrs: ["topic_name", "name"] },
  rabbitmq_queue: { kind: "topic", facet: "messages_published", broker: "rabbitmq" },
  rabbitmq_exchange: { kind: "topic", facet: "messages_published", broker: "rabbitmq" },
  google_pubsub_topic: { kind: "topic", facet: "messages_published", broker: "gcp-pubsub" },
  google_pubsub_subscription: { kind: "subscription", facet: "messages_consumed", broker: "gcp-pubsub" },

  // ── Scheduled Jobs / Triggers ──
  aws_cloudwatch_event_rule: { kind: "job", facet: "jobs" },
  aws_scheduler_schedule: { kind: "job", facet: "jobs" },
  google_cloud_scheduler_job: { kind: "job", facet: "jobs" },
  azurerm_logic_app_trigger_recurrence: { kind: "job", facet: "jobs" },
  azurerm_automation_schedule: { kind: "job", facet: "jobs" },
};

// ── Dynamic Classification Refiners (inspect kind/capabilities/engine/database_version) ──

function classifyCosmosAccount(
  kindVal: string | undefined,
  capabilities: readonly string[],
  accountName?: string,
): StorageClassification {
  const lk = (kindVal ?? "").toLowerCase();
  const capSet = new Set(capabilities.map((c) => c.toLowerCase()));

  if (lk === "mongodb" || lk === "parse" || capSet.has("enablemongo") || capSet.has("enablemongodb")) {
    return {
      store_kind: "cosmosdb-mongodb",
      storage_provider: "azure-cosmosdb",
      storage_engine: "mongodb",
      storage_api: "mongodb",
      ...(accountName ? { account_host: `${accountName}.mongo.cosmos.azure.com`.toLowerCase() } : {}),
      non_relational: true,
    };
  }
  if (capSet.has("enablecassandra")) {
    return {
      store_kind: "cosmosdb-cassandra",
      storage_provider: "azure-cosmosdb",
      storage_engine: "cassandra",
      storage_api: "cassandra",
      ...(accountName ? { account_host: `${accountName}.cassandra.cosmos.azure.com`.toLowerCase() } : {}),
      non_relational: true,
    };
  }
  if (capSet.has("enablegremlin")) {
    return {
      store_kind: "cosmosdb-gremlin",
      storage_provider: "azure-cosmosdb",
      storage_engine: "gremlin",
      storage_api: "gremlin",
      ...(accountName ? { account_host: `${accountName}.gremlin.cosmos.azure.com`.toLowerCase() } : {}),
      non_relational: true,
    };
  }
  if (capSet.has("enabletable")) {
    return {
      store_kind: "cosmosdb-table",
      storage_provider: "azure-cosmosdb",
      storage_engine: "azure-table",
      storage_api: "table",
      ...(accountName ? { account_host: `${accountName}.table.cosmos.azure.com`.toLowerCase() } : {}),
      non_relational: true,
    };
  }
  return {
    store_kind: "cosmosdb-sql",
    storage_provider: "azure-cosmosdb",
    storage_engine: "cosmos-sql",
    storage_api: "nosql",
    ...(accountName ? { account_host: `${accountName}.documents.azure.com`.toLowerCase() } : {}),
    non_relational: true,
  };
}

function classifyAwsRdsEngine(engineVal: string | undefined, isCluster: boolean): StorageClassification {
  const e = (engineVal ?? "").toLowerCase();
  if (e === "docdb") {
    return {
      store_kind: "aws-documentdb",
      storage_provider: "aws-documentdb",
      storage_engine: "mongodb",
      storage_api: "mongodb",
      non_relational: true,
    };
  }
  if (e === "neptune") {
    return {
      store_kind: "aws-neptune",
      storage_provider: "aws-neptune",
      storage_engine: "neptune",
      non_relational: true,
    };
  }
  if (e.includes("aurora-postgresql")) {
    return {
      store_kind: "aws-aurora-postgres",
      storage_provider: "aws-aurora",
      storage_engine: "postgresql",
      non_relational: false,
    };
  }
  if (e.includes("aurora-mysql") || e === "aurora") {
    return {
      store_kind: "aws-aurora-mysql",
      storage_provider: "aws-aurora",
      storage_engine: "mysql",
      non_relational: false,
    };
  }
  if (e.startsWith("postgres")) {
    return {
      store_kind: isCluster ? "aws-aurora-postgres" : "aws-rds-postgres",
      storage_provider: isCluster ? "aws-aurora" : "aws-rds",
      storage_engine: "postgresql",
      non_relational: false,
    };
  }
  if (e.startsWith("mysql")) {
    return {
      store_kind: isCluster ? "aws-aurora-mysql" : "aws-rds-mysql",
      storage_provider: isCluster ? "aws-aurora" : "aws-rds",
      storage_engine: "mysql",
      non_relational: false,
    };
  }
  if (e.startsWith("mariadb")) {
    return {
      store_kind: "aws-rds-mariadb",
      storage_provider: "aws-rds",
      storage_engine: "mariadb",
      non_relational: false,
    };
  }
  if (e.startsWith("sqlserver")) {
    return {
      store_kind: "aws-rds-sqlserver",
      storage_provider: "aws-rds",
      storage_engine: "sqlserver",
      non_relational: false,
    };
  }
  if (e.startsWith("oracle")) {
    return {
      store_kind: "aws-rds-oracle",
      storage_provider: "aws-rds",
      storage_engine: "oracle",
      non_relational: false,
    };
  }
  return {
    store_kind: isCluster ? "aws-aurora" : "aws-rds",
    storage_provider: isCluster ? "aws-aurora" : "aws-rds",
    storage_engine: e || "sql",
    non_relational: false,
  };
}

function classifyAwsElasticacheEngine(engineVal: string | undefined): StorageClassification {
  const e = (engineVal ?? "").toLowerCase();
  if (e === "valkey") {
    return {
      store_kind: "aws-elasticache-valkey",
      storage_provider: "aws-elasticache",
      storage_engine: "valkey",
      non_relational: true,
    };
  }
  if (e === "memcached") {
    return {
      store_kind: "aws-elasticache-memcached",
      storage_provider: "aws-elasticache",
      storage_engine: "memcached",
      non_relational: true,
    };
  }
  return {
    store_kind: "aws-elasticache-redis",
    storage_provider: "aws-elasticache",
    storage_engine: "redis",
    non_relational: true,
  };
}

function classifyGcpCloudSqlVersion(dbVersion: string | undefined): StorageClassification {
  const v = (dbVersion ?? "").toUpperCase();
  if (v.startsWith("POSTGRES")) {
    return {
      store_kind: "gcp-cloud-sql-postgres",
      storage_provider: "gcp-cloud-sql",
      storage_engine: "postgresql",
      non_relational: false,
    };
  }
  if (v.startsWith("MYSQL")) {
    return {
      store_kind: "gcp-cloud-sql-mysql",
      storage_provider: "gcp-cloud-sql",
      storage_engine: "mysql",
      non_relational: false,
    };
  }
  if (v.startsWith("SQLSERVER")) {
    return {
      store_kind: "gcp-cloud-sql-sqlserver",
      storage_provider: "gcp-cloud-sql",
      storage_engine: "sqlserver",
      non_relational: false,
    };
  }
  return {
    store_kind: "gcp-cloud-sql",
    storage_provider: "gcp-cloud-sql",
    storage_engine: "sql",
    non_relational: false,
  };
}

// ── External Terraform Module Source Matcher ──

function classifyExternalTerraformModule(
  source: string,
  attrs: Map<string, string>,
  body: string,
  ctx: TfModuleContext,
): StorageClassification | undefined {
  const srcLower = source.toLowerCase();

  // MongoDB Atlas modules
  if (/(?:^|\/|-)mongodbatlas(?:\/|-|$)|mongodb\/atlas/.test(srcLower)) {
    return {
      store_kind: "mongodb-atlas",
      storage_provider: "mongodb-atlas",
      storage_engine: "mongodb",
      storage_api: "mongodb",
      non_relational: true,
    };
  }

  // Azure Cosmos DB modules (registry, AVM avm-res-documentdb-databaseaccount, git repos)
  if (/cosmos[-_]?db|avm-res-documentdb-databaseaccount/.test(srcLower)) {
    const kind = resolveHclValue(attrs.get("kind") ?? attrs.get("cosmos_kind") ?? attrs.get("api"), ctx);
    const caps: string[] = [];
    const capsRaw = attrs.get("capabilities") ?? "";
    for (const cm of capsRaw.matchAll(/"([^"]+)"/g)) {
      if (cm[1]) caps.push(cm[1]);
    }
    if (/mongo/i.test(srcLower) || /\b(?:mongo_databases|mongo_collections|enable_mongo)\b/i.test(body)) {
      caps.push("EnableMongo");
    }
    return classifyCosmosAccount(kind, caps);
  }

  // AWS RDS / Aurora modules
  if (/terraform-aws-modules\/rds(?:-aurora)?\/aws|\/rds(?:-aurora)?(?:\.git|\/|$)/.test(srcLower)) {
    const engine = resolveHclValue(attrs.get("engine"), ctx);
    return classifyAwsRdsEngine(engine, srcLower.includes("aurora"));
  }

  // AWS DocumentDB
  if (/documentdb|docdb/.test(srcLower)) {
    return {
      store_kind: "aws-documentdb",
      storage_provider: "aws-documentdb",
      storage_engine: "mongodb",
      storage_api: "mongodb",
      non_relational: true,
    };
  }

  // AWS DynamoDB
  if (/dynamodb/.test(srcLower)) {
    return {
      store_kind: "aws-dynamodb",
      storage_provider: "aws-dynamodb",
      storage_engine: "dynamodb",
      non_relational: true,
    };
  }

  // AWS S3
  if (/s3-bucket|\/s3\/aws/.test(srcLower)) {
    return {
      store_kind: "aws-s3",
      storage_provider: "aws-s3",
      storage_engine: "s3",
      non_relational: true,
    };
  }

  // AWS ElastiCache
  if (/elasticache/.test(srcLower)) {
    const engine = resolveHclValue(attrs.get("engine"), ctx);
    return classifyAwsElasticacheEngine(engine);
  }

  // AWS OpenSearch
  if (/opensearch/.test(srcLower)) {
    return {
      store_kind: "aws-opensearch",
      storage_provider: "aws-opensearch",
      storage_engine: "opensearch",
      non_relational: true,
    };
  }

  // Azure Storage / PostgreSQL / SQL / Redis modules (incl. Azure Verified Modules)
  if (/avm-res-storage-storageaccount|storage[-_]?account/.test(srcLower)) {
    return {
      store_kind: "azure-storage",
      storage_provider: "azure-storage",
      storage_engine: "azure-storage",
      non_relational: true,
    };
  }
  if (/avm-res-dbforpostgresql|azurerm.*postgres/.test(srcLower)) {
    return {
      store_kind: "azure-postgresql",
      storage_provider: "azure-postgresql",
      storage_engine: "postgresql",
      non_relational: false,
    };
  }
  if (/avm-res-dbformysql|azurerm.*mysql/.test(srcLower)) {
    return {
      store_kind: "azure-mysql",
      storage_provider: "azure-mysql",
      storage_engine: "mysql",
      non_relational: false,
    };
  }
  if (/avm-res-sql-server|azurerm.*(?:mssql|sql-database)/.test(srcLower)) {
    return {
      store_kind: "azure-sql",
      storage_provider: "azure-sql",
      storage_engine: "sqlserver",
      non_relational: false,
    };
  }
  if (/avm-res-cache-redis|azurerm.*redis/.test(srcLower)) {
    return {
      store_kind: "azure-redis",
      storage_provider: "azure-redis",
      storage_engine: "redis",
      non_relational: true,
    };
  }

  // GCP Cloud SQL / GCS / Memorystore / BigQuery modules
  if (/terraform-google-modules\/sql-db\/google|google.*cloud-sql/.test(srcLower)) {
    const ver = resolveHclValue(attrs.get("database_version"), ctx);
    return classifyGcpCloudSqlVersion(ver);
  }
  if (/terraform-google-modules\/cloud-storage\/google/.test(srcLower)) {
    return {
      store_kind: "gcs",
      storage_provider: "gcp-gcs",
      storage_engine: "gcs",
      non_relational: true,
    };
  }
  if (/terraform-google-modules\/memorystore\/google/.test(srcLower)) {
    return {
      store_kind: "gcp-memorystore-redis",
      storage_provider: "gcp-memorystore",
      storage_engine: "redis",
      non_relational: true,
    };
  }
  if (/terraform-google-modules\/bigquery\/google/.test(srcLower)) {
    return {
      store_kind: "gcp-bigquery",
      storage_provider: "gcp-bigquery",
      storage_engine: "bigquery",
      non_relational: false,
    };
  }

  return undefined;
}

// ── .tf.json Converter ──

function jsonToHclBlocks(doc: Record<string, unknown>): HclBlock[] {
  const blocks: HclBlock[] = [];

  const stringifyAttrs = (obj: Record<string, unknown>): string => {
    const lines: string[] = [];
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "string") {
        lines.push(`${k} = ${JSON.stringify(v)}`);
      } else if (typeof v === "number" || typeof v === "boolean") {
        lines.push(`${k} = ${String(v)}`);
      } else if (Array.isArray(v)) {
        if (v.every((item) => item && typeof item === "object" && !Array.isArray(item))) {
          for (const item of v as Record<string, unknown>[]) {
            lines.push(`${k} {\n${stringifyAttrs(item)}\n}`);
          }
        } else {
          lines.push(`${k} = ${JSON.stringify(v)}`);
        }
      } else if (v && typeof v === "object") {
        lines.push(`${k} {\n${stringifyAttrs(v as Record<string, unknown>)}\n}`);
      }
    }
    return lines.join("\n");
  };

  for (const blockKind of ["resource", "data"] as const) {
    const section = doc[blockKind];
    if (!section || typeof section !== "object" || Array.isArray(section)) continue;
    for (const [resType, instances] of Object.entries(section as Record<string, unknown>)) {
      if (!instances || typeof instances !== "object" || Array.isArray(instances)) continue;
      for (const [tfName, cfg] of Object.entries(instances as Record<string, unknown>)) {
        if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) continue;
        blocks.push({
          type: blockKind,
          labels: [resType, tfName],
          body: stringifyAttrs(cfg as Record<string, unknown>),
          startLine: 1,
          endLine: 1,
        });
      }
    }
  }

  for (const blockKind of ["module", "variable", "provider"] as const) {
    const section = doc[blockKind];
    if (!section || typeof section !== "object" || Array.isArray(section)) continue;
    for (const [label, cfg] of Object.entries(section as Record<string, unknown>)) {
      if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) continue;
      blocks.push({
        type: blockKind,
        labels: [label],
        body: stringifyAttrs(cfg as Record<string, unknown>),
        startLine: 1,
        endLine: 1,
      });
    }
  }

  if (doc.locals && typeof doc.locals === "object") {
    const entries = Array.isArray(doc.locals) ? doc.locals : [doc.locals];
    for (const entry of entries) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        blocks.push({
          type: "locals",
          labels: [],
          body: stringifyAttrs(entry as Record<string, unknown>),
          startLine: 1,
          endLine: 1,
        });
      }
    }
  }

  if (doc.terraform && typeof doc.terraform === "object" && !Array.isArray(doc.terraform)) {
    blocks.push({
      type: "terraform",
      labels: [],
      body: stringifyAttrs(doc.terraform as Record<string, unknown>),
      startLine: 1,
      endLine: 1,
    });
  }

  return blocks;
}

// ── Public Provider Discovery (used by package-roots.ts) ──

const KNOWN_STORAGE_OR_CLOUD_TF_PROVIDERS = new Set([
  "azurerm",
  "azuread",
  "azapi",
  "aws",
  "google",
  "google-beta",
  "mongodbatlas",
  "confluent",
  "kafka",
  "snowflake",
  "aiven",
  "neon",
  "supabase",
  "planetscale",
  "cockroach",
  "upstash",
  "ec",
  "elasticstack",
  "clickhouse",
  "pinecone",
  "astra",
  "kubernetes",
  "helm",
  "datadog",
  "cloudflare",
  "rabbitmq",
]);

/**
 * Extracts declared Terraform provider names (`required_providers`, `provider "..."`, and resource type prefixes)
 * from a list of `.tf` / `.tf.json` files.
 */
export function extractTerraformProviders(absFiles: readonly string[]): string[] {
  const providers = new Set<string>();

  for (const absFile of absFiles) {
    let raw: string;
    try {
      raw = fs.readFileSync(absFile, "utf8");
    } catch {
      continue;
    }

    let blocks: HclBlock[];
    if (absFile.toLowerCase().endsWith(".tf.json")) {
      try {
        const doc = JSON.parse(raw) as Record<string, unknown>;
        blocks = jsonToHclBlocks(doc);
      } catch {
        continue;
      }
    } else {
      blocks = scanHclBlocks(raw);
    }

    for (const block of blocks) {
      if (block.type === "provider" && block.labels[0]) {
        providers.add(block.labels[0].toLowerCase());
      } else if (block.type === "terraform") {
        for (const sub of extractHclSubBlocks(block.body, "required_providers")) {
          for (const [provName, val] of extractHclAttributes(sub.body).entries()) {
            const pLower = provName.toLowerCase();
            providers.add(pLower);
            const srcMatch = val.match(/source\s*=\s*"([^"]+)"/);
            if (srcMatch?.[1]) {
              const tail = srcMatch[1].split("/").pop()?.toLowerCase();
              if (tail) providers.add(tail);
            }
          }
        }
      } else if ((block.type === "resource" || block.type === "data") && block.labels[0]) {
        const prefix = block.labels[0].split("_")[0]?.toLowerCase();
        if (prefix && KNOWN_STORAGE_OR_CLOUD_TF_PROVIDERS.has(prefix)) {
          providers.add(prefix);
        }
      }
    }
  }

  return [...providers].sort();
}

// ── File Parsing Helpers ──

interface ParsedTfFile {
  readonly absFile: string;
  readonly relFile: string;
  readonly pkgRoot: string;
  readonly blocks: readonly HclBlock[];
}

function parseTfFile(absFile: string, relFile: string, pkgRoot: string): ParsedTfFile | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8");
  } catch {
    return undefined;
  }

  const lower = absFile.toLowerCase();
  if (lower.endsWith(".tf.json")) {
    try {
      const doc = JSON.parse(raw) as Record<string, unknown>;
      return { absFile, relFile, pkgRoot, blocks: jsonToHclBlocks(doc) };
    } catch {
      return undefined;
    }
  }
  return { absFile, relFile, pkgRoot, blocks: scanHclBlocks(raw) };
}

function loadTfvarsIntoContext(absFile: string, vars: Map<string, string>): void {
  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8");
  } catch {
    return;
  }

  if (absFile.toLowerCase().endsWith(".tfvars.json")) {
    try {
      const doc = JSON.parse(raw) as Record<string, unknown>;
      for (const [k, v] of Object.entries(doc)) {
        if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
          vars.set(k, String(v));
        }
      }
    } catch {
      // ignore invalid json
    }
    return;
  }

  for (const [k, rawVal] of extractHclAttributes(raw).entries()) {
    const val = unquoteHclString(rawVal);
    if (val !== undefined) vars.set(k, val);
  }
}

function tfvarsPriority(absFile: string): number {
  const b = path.basename(absFile).toLowerCase();
  if (/prod|production/.test(b)) return 3;
  if (b === "terraform.tfvars" || b === "terraform.tfvars.json") return 2;
  if (b.endsWith(".auto.tfvars") || b.endsWith(".auto.tfvars.json")) return 1;
  return 0;
}

// ── Main Directory-Scoped & Single-File Terraform Extractors ──

function extractCapabilities(body: string): string[] {
  const caps: string[] = [];
  for (const sub of extractHclSubBlocks(body, "capabilities")) {
    const subAttrs = extractHclAttributes(sub.body);
    const name = unquoteHclString(subAttrs.get("name") ?? "");
    if (name) caps.push(name);
  }
  return caps;
}

function extractAtlasCloudProvider(body: string, attrs: Map<string, string>, ctx: TfModuleContext): string | undefined {
  const direct =
    resolveHclValue(attrs.get("backing_provider_name"), ctx) ??
    resolveHclValue(attrs.get("provider_name"), ctx);
  if (direct && direct.toUpperCase() !== "TENANT") return direct.toUpperCase();

  for (const spec of extractHclSubBlocks(body, "replication_specs")) {
    for (const rc of extractHclSubBlocks(spec.body, "region_configs")) {
      const rcAttrs = extractHclAttributes(rc.body);
      const backing =
        resolveHclValue(rcAttrs.get("backing_provider_name"), ctx) ??
        resolveHclValue(rcAttrs.get("provider_name"), ctx);
      if (backing && backing.toUpperCase() !== "TENANT") return backing.toUpperCase();
    }
  }
  return direct?.toUpperCase();
}

function extractEmbeddedStorageConnectionsFromBlock(
  block: HclBlock,
  relFile: string,
  pkgRoot: string,
  ctx: TfModuleContext,
  seen: Set<string>,
  surfaces: SurfaceRecord[],
): void {
  const resType = block.labels[0] ?? block.type;
  const tfName = block.labels[1] ?? block.labels[0] ?? "block";

  const candidateContainers: string[] = [];
  const topAttrs = extractHclAttributes(block.body);
  for (const mapAttr of ["app_settings", "environment_variables", "data", "string_data", "env", "variables"]) {
    const raw = topAttrs.get(mapAttr);
    if (raw && raw.startsWith("{") && raw.endsWith("}")) {
      candidateContainers.push(raw.slice(1, -1));
    }
  }
  for (const sub of extractHclSubBlocks(block.body)) {
    if (["app_settings", "environment", "connection_string", "data", "string_data", "variables"].includes(sub.type)) {
      candidateContainers.push(sub.body);
    }
  }

  for (const containerBody of candidateContainers) {
    const kv = extractHclAttributes(containerBody);
    // Azure App Service `connection_string { name = "..." type = "..." value = "..." }`
    if (kv.has("value") && kv.has("name")) {
      const connName = resolveHclValue(kv.get("name"), ctx);
      const connVal = resolveHclValue(kv.get("value"), ctx);
      if (connVal) {
        const cls = classifyStorageConnection(connVal, connName);
        if (cls) {
          const tbl = cls.database ?? connName ?? tfName;
          const surfaceId = `table:${tbl}`;
          if (!seen.has(surfaceId)) {
            seen.add(surfaceId);
            surfaces.push({
              surface_id: surfaceId,
              kind: "table",
              facet: "stores",
              package_root: pkgRoot,
              denominator: "declarative_spec",
              extractor: "terraform",
              file: relFile,
              lines: [block.startLine, block.endLine],
              symbol: `${resType}.${tfName}`,
              details: {
                table: tbl,
                terraform_resource: `${resType}.${tfName}`,
                ...storageDetailsFields(cls),
                ...(cls.database && cls.database !== tbl ? { database: cls.database } : {}),
              },
            });
          }
        }
      }
      continue;
    }

    for (const [k, rawV] of kv.entries()) {
      const resolved = resolveHclValue(rawV, ctx);
      if (!resolved || resolved.includes("${")) continue;
      const isStrongStorageUri =
        /^(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|sqlserver|mssql|jdbc:|r2dbc:|rediss?|valkeys?|s3a?|gs):/i.test(resolved) ||
        /AccountEndpoint\s*=/i.test(resolved) ||
        /DefaultEndpointsProtocol\s*=/i.test(resolved) ||
        /\.(?:mongodb\.net|cosmos\.azure\.com|documents\.azure\.com|docdb(?:-elastic)?\.[a-z0-9-]+\.amazonaws\.com|rds\.amazonaws\.com|database\.windows\.net|postgres\.database\.azure\.com|mysql\.database\.azure\.com|redis\.cache\.windows\.net|cache\.amazonaws\.com|blob\.core\.windows\.net|table\.core\.windows\.net|snowflakecomputing\.com|neon\.tech|psdb\.cloud|upstash\.io)\b/i.test(
          resolved,
        );
      if (!isStrongStorageUri) continue;
      const cls = classifyStorageConnection(resolved, k);
      if (!cls) continue;
      const tbl = cls.database ?? cls.account_host?.split(".")[0] ?? k;
      const surfaceId = `table:${tbl}`;
      if (seen.has(surfaceId)) continue;
      seen.add(surfaceId);
      surfaces.push({
        surface_id: surfaceId,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "declarative_spec",
        extractor: "terraform",
        file: relFile,
        lines: [block.startLine, block.endLine],
        symbol: `${resType}.${tfName}.${k}`,
        details: {
          table: tbl,
          terraform_resource: `${resType}.${tfName}`,
          config_key: k,
          ...storageDetailsFields(cls),
          ...(cls.database && cls.database !== tbl ? { database: cls.database } : {}),
        },
      });
    }
  }
}

export interface TerraformDirFile {
  readonly absFile: string;
  readonly relFile: string;
  readonly pkgRoot: string;
}

/**
 * Extracts cloud databases, exact storage engines/providers (e.g. Cosmos DB SQL vs Cosmos DB Mongo
 * vs MongoDB Atlas vs AWS RDS/DocumentDB/DynamoDB/S3 vs GCP), modules, data sources, messaging
 * topics/subscriptions, and scheduled jobs from a Terraform module directory (`.tf`, `.tf.json`,
 * `*.tfvars`, `*.tfvars.json`, `terragrunt.hcl`).
 */
export function extractTerraformDirectorySurfaces(
  files: readonly TerraformDirFile[],
): SurfaceRecord[] {
  const tfFiles: ParsedTfFile[] = [];
  const tfvarsFiles: TerraformDirFile[] = [];
  const terragruntFiles: TerraformDirFile[] = [];

  for (const f of files) {
    const lower = f.absFile.toLowerCase();
    const base = path.basename(lower);
    if (base === "terragrunt.hcl") {
      terragruntFiles.push(f);
    } else if (lower.endsWith(".tfvars") || lower.endsWith(".tfvars.json")) {
      tfvarsFiles.push(f);
    } else if (lower.endsWith(".tf") || lower.endsWith(".tf.json")) {
      const parsed = parseTfFile(f.absFile, f.relFile, f.pkgRoot);
      if (parsed) tfFiles.push(parsed);
    }
  }

  // Pass 1: Build module context (variable defaults, tfvars overrides, locals, parent resources)
  const ctx: TfModuleContext = {
    vars: new Map<string, string>(),
    locals: new Map<string, string>(),
    parents: new Map<string, ParentAccountInfo>(),
  };

  for (const tf of tfFiles) {
    for (const block of tf.blocks) {
      if (block.type === "variable" && block.labels[0]) {
        const attrs = extractHclAttributes(block.body);
        const def = unquoteHclString(attrs.get("default") ?? "");
        if (def !== undefined) ctx.vars.set(block.labels[0], def);
      } else if (block.type === "locals") {
        for (const [k, rawVal] of extractHclAttributes(block.body).entries()) {
          ctx.locals.set(k, rawVal);
        }
      }
    }
  }

  tfvarsFiles.sort((a, b) => tfvarsPriority(a.absFile) - tfvarsPriority(b.absFile) || a.absFile.localeCompare(b.absFile));
  for (const tv of tfvarsFiles) {
    loadTfvarsIntoContext(tv.absFile, ctx.vars);
  }

  // Index parent account/server/cluster resources so child resources inherit exact engine/API/host
  for (const tf of tfFiles) {
    for (const block of tf.blocks) {
      if ((block.type !== "resource" && block.type !== "data") || block.labels.length < 2) continue;
      const resType = block.labels[0]!;
      const tfName = block.labels[1]!;
      const attrs = extractHclAttributes(block.body);

      if (resType === "azurerm_cosmosdb_account") {
        const resolvedName = resolveHclValue(attrs.get("name"), ctx);
        const cleanName = resolvedName && !resolvedName.includes("${") ? resolvedName : undefined;
        const kind = resolveHclValue(attrs.get("kind"), ctx);
        const caps = extractCapabilities(block.body);
        const classification = classifyCosmosAccount(kind, caps, cleanName);
        ctx.parents.set(`${resType}.${tfName}`, {
          resourceType: resType,
          tfName,
          ...(cleanName ? { name: cleanName } : {}),
          ...(kind ? { kind } : {}),
          capabilities: caps,
          classification,
        });
      } else if (resType === "azurerm_storage_account") {
        const resolvedName = resolveHclValue(attrs.get("name"), ctx);
        const cleanName = resolvedName && !resolvedName.includes("${") ? resolvedName : undefined;
        const isHns = resolveHclValue(attrs.get("is_hns_enabled"), ctx) === "true";
        ctx.parents.set(`${resType}.${tfName}`, {
          resourceType: resType,
          tfName,
          ...(cleanName ? { name: cleanName } : {}),
          capabilities: [],
          isHnsEnabled: isHns,
        });
      } else if (resType === "aws_db_instance" || resType === "aws_rds_cluster") {
        const resolvedName = resolveHclValue(
          attrs.get("db_name") ?? attrs.get("database_name") ?? attrs.get("cluster_identifier") ?? attrs.get("identifier") ?? attrs.get("name"),
          ctx,
        );
        const engine = resolveHclValue(attrs.get("engine"), ctx);
        ctx.parents.set(`${resType}.${tfName}`, {
          resourceType: resType,
          tfName,
          ...(resolvedName && !resolvedName.includes("${") ? { name: resolvedName } : {}),
          ...(engine ? { engine } : {}),
          capabilities: [],
        });
      } else if (resType === "google_sql_database_instance") {
        const resolvedName = resolveHclValue(attrs.get("name"), ctx);
        const dbVer = resolveHclValue(attrs.get("database_version"), ctx);
        ctx.parents.set(`${resType}.${tfName}`, {
          resourceType: resType,
          tfName,
          ...(resolvedName && !resolvedName.includes("${") ? { name: resolvedName } : {}),
          ...(dbVer ? { databaseVersion: dbVer } : {}),
          capabilities: [],
        });
      } else if (
        resType === "azurerm_postgresql_flexible_server" ||
        resType === "azurerm_postgresql_server" ||
        resType === "azurerm_mysql_flexible_server" ||
        resType === "azurerm_mysql_server" ||
        resType === "azurerm_mssql_server" ||
        resType === "azurerm_sql_server"
      ) {
        const resolvedName = resolveHclValue(attrs.get("name"), ctx);
        ctx.parents.set(`${resType}.${tfName}`, {
          resourceType: resType,
          tfName,
          ...(resolvedName && !resolvedName.includes("${") ? { name: resolvedName } : {}),
          capabilities: [],
        });
      } else if (
        resType === "mongodbatlas_cluster" ||
        resType === "mongodbatlas_advanced_cluster" ||
        resType === "mongodbatlas_serverless_instance" ||
        resType === "mongodbatlas_flex_cluster"
      ) {
        const resolvedName = resolveHclValue(attrs.get("name"), ctx);
        const cloudProv = extractAtlasCloudProvider(block.body, attrs, ctx);
        ctx.parents.set(`${resType}.${tfName}`, {
          resourceType: resType,
          tfName,
          ...(resolvedName && !resolvedName.includes("${") ? { name: resolvedName } : {}),
          ...(cloudProv ? { cloudProvider: cloudProv } : {}),
          capabilities: [],
        });
      }
    }
  }

  // Pass 2: Emit surfaces from resources, data sources, external modules, and embedded connections
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();

  for (const tf of tfFiles) {
    const dir = path.dirname(tf.absFile);

    for (const block of tf.blocks) {
      if ((block.type === "resource" || block.type === "data") && block.labels.length >= 2) {
        const resType = block.labels[0]!;
        const tfName = block.labels[1]!;
        const rule = TF_RESOURCE_RULES[resType];

        if (!rule) {
          extractEmbeddedStorageConnectionsFromBlock(block, tf.relFile, tf.pkgRoot, ctx, seen, surfaces);
          continue;
        }

        const attrs = extractHclAttributes(block.body);

        // For aws_cloudwatch_event_rule, only emit as job if it actually has a schedule_expression
        const scheduleExpr =
          resolveHclValue(attrs.get("schedule_expression"), ctx) ??
          resolveHclValue(attrs.get("schedule"), ctx) ??
          resolveHclValue(attrs.get("frequency"), ctx);
        if (resType === "aws_cloudwatch_event_rule" && !scheduleExpr) continue;

        let rawName: string | undefined;
        for (const attrKey of rule.nameAttrs ?? ["name", "topic_name"]) {
          rawName = resolveHclValue(attrs.get(attrKey), ctx);
          if (rawName) break;
        }
        const cleanName = cleanResolvedName(rawName, tfName);

        const surfaceId =
          rule.kind === "table"
            ? `table:${cleanName}`
            : rule.kind === "topic"
              ? `topic:${cleanName}`
              : rule.kind === "subscription"
                ? `subscription:${cleanName}`
                : `job:${cleanName}`;
        if (seen.has(surfaceId)) continue;
        seen.add(surfaceId);

        const details: Record<string, unknown> = {
          terraform_resource: `${resType}.${tfName}`,
          ...(block.type === "data" ? { terraform_block: "data" } : {}),
        };

        if (rule.kind === "table") {
          details.table = cleanName;

          let classification: StorageClassification | undefined;
          if (resType === "azurerm_cosmosdb_account") {
            const parent = ctx.parents.get(`${resType}.${tfName}`);
            classification =
              parent?.classification ??
              classifyCosmosAccount(
                resolveHclValue(attrs.get("kind"), ctx),
                extractCapabilities(block.body),
                cleanName !== tfName ? cleanName : undefined,
              );
            const mongoVer = resolveHclValue(attrs.get("mongo_server_version"), ctx);
            if (mongoVer) details.engine_version = mongoVer;
          } else if (resType === "azurerm_storage_account") {
            const isHns = resolveHclValue(attrs.get("is_hns_enabled"), ctx) === "true";
            classification = {
              store_kind: isHns ? "azure-adls" : "azure-storage",
              storage_provider: "azure-storage",
              storage_engine: isHns ? "adls-gen2" : "azure-storage",
              ...(cleanName !== tfName ? { account_host: `${cleanName}.blob.core.windows.net`.toLowerCase() } : {}),
              non_relational: true,
            };
          } else if (resType === "aws_db_instance" || resType === "aws_rds_cluster") {
            const engine = resolveHclValue(attrs.get("engine"), ctx);
            classification = classifyAwsRdsEngine(engine, resType === "aws_rds_cluster");
            const engineVer = resolveHclValue(attrs.get("engine_version"), ctx);
            if (engineVer) details.engine_version = engineVer;
          } else if (
            resType === "aws_elasticache_cluster" ||
            resType === "aws_elasticache_replication_group" ||
            resType === "aws_elasticache_serverless_cache"
          ) {
            const engine = resolveHclValue(attrs.get("engine"), ctx);
            classification = classifyAwsElasticacheEngine(engine);
            const engineVer = resolveHclValue(attrs.get("engine_version"), ctx);
            if (engineVer) details.engine_version = engineVer;
          } else if (resType === "google_sql_database_instance") {
            const dbVer = resolveHclValue(attrs.get("database_version"), ctx);
            classification = classifyGcpCloudSqlVersion(dbVer);
            if (dbVer) details.engine_version = dbVer;
          } else if (resType === "google_sql_database") {
            const instExpr = attrs.get("instance") ?? "";
            const instRef = instExpr.match(/(?:data\.)?(google_sql_database_instance\.[a-zA-Z0-9_-]+)/)?.[1];
            const parent = instRef ? ctx.parents.get(instRef) : undefined;
            classification = classifyGcpCloudSqlVersion(parent?.databaseVersion);
            if (parent?.name) details.server = parent.name;
          } else if (resType === "google_memorystore_instance" || resType === "google_redis_instance" || resType === "google_redis_cluster") {
            const engVer = resolveHclValue(attrs.get("engine_version") ?? attrs.get("redis_version"), ctx);
            const isValkey = resType === "google_memorystore_instance" || /valkey/i.test(engVer ?? "");
            classification = {
              store_kind: isValkey ? "gcp-memorystore-valkey" : "gcp-memorystore-redis",
              storage_provider: "gcp-memorystore",
              storage_engine: isValkey ? "valkey" : "redis",
              non_relational: true,
            };
            if (engVer) details.engine_version = engVer;
          }

          if (classification) {
            Object.assign(details, storageDetailsFields(classification));
          } else {
            if (rule.storeKind) details.store_kind = rule.storeKind;
            if (rule.storageProvider) details.storage_provider = rule.storageProvider;
            if (rule.storageEngine) details.storage_engine = rule.storageEngine;
            if (rule.storageApi) details.storage_api = rule.storageApi;
          }

          const dbAttr =
            resolveHclValue(attrs.get("database_name"), ctx) ??
            resolveHclValue(attrs.get("db_name"), ctx) ??
            resolveHclValue(attrs.get("keyspace_name"), ctx);
          if (dbAttr && !dbAttr.includes("${") && dbAttr !== cleanName) {
            details.database = dbAttr;
          }
          const acctAttr =
            resolveHclValue(attrs.get("account_name"), ctx) ??
            resolveHclValue(attrs.get("storage_account_name"), ctx);
          if (acctAttr && !acctAttr.includes("${")) {
            details.account = acctAttr;
            if (!details.account_host) {
              if (resType.startsWith("azurerm_cosmosdb_mongo_")) {
                details.account_host = `${acctAttr}.mongo.cosmos.azure.com`.toLowerCase();
              } else if (resType.startsWith("azurerm_cosmosdb_sql_")) {
                details.account_host = `${acctAttr}.documents.azure.com`.toLowerCase();
              } else if (resType.startsWith("azurerm_cosmosdb_cassandra_")) {
                details.account_host = `${acctAttr}.cassandra.cosmos.azure.com`.toLowerCase();
              } else if (resType.startsWith("azurerm_cosmosdb_gremlin_")) {
                details.account_host = `${acctAttr}.gremlin.cosmos.azure.com`.toLowerCase();
              } else if (resType === "azurerm_cosmosdb_table") {
                details.account_host = `${acctAttr}.table.cosmos.azure.com`.toLowerCase();
              } else if (resType === "azurerm_storage_container") {
                details.account_host = `${acctAttr}.blob.core.windows.net`.toLowerCase();
              } else if (resType === "azurerm_storage_table") {
                details.account_host = `${acctAttr}.table.core.windows.net`.toLowerCase();
              } else if (resType === "azurerm_storage_queue") {
                details.account_host = `${acctAttr}.queue.core.windows.net`.toLowerCase();
              }
            }
          }
          if (
            (resType === "azurerm_mongo_cluster" || resType === "azurerm_cosmosdb_mongo_cluster") &&
            cleanName !== tfName &&
            !details.account_host
          ) {
            details.account_host = `${cleanName}.mongocluster.cosmos.azure.com`.toLowerCase();
          }

          if (resType.startsWith("mongodbatlas_")) {
            const cloudProv = extractAtlasCloudProvider(block.body, attrs, ctx);
            if (cloudProv) details.cloud_provider = cloudProv;
            const clusterType = resolveHclValue(attrs.get("cluster_type"), ctx);
            if (clusterType) details.cluster_type = clusterType;
            const mongoVer = resolveHclValue(attrs.get("mongo_db_major_version"), ctx);
            if (mongoVer) details.engine_version = mongoVer;
          }
        } else if (rule.kind === "topic" || rule.kind === "subscription") {
          details.channel = cleanName;
          if (rule.broker) details.broker = rule.broker;
        } else if (rule.kind === "job") {
          if (scheduleExpr) details.cron = scheduleExpr;
        }

        surfaces.push({
          surface_id: surfaceId,
          kind: rule.kind,
          facet: rule.facet,
          package_root: tf.pkgRoot,
          denominator: "declarative_spec",
          extractor: "terraform",
          file: tf.relFile,
          lines: [block.startLine, block.endLine],
          symbol: `${block.type === "data" ? "data." : ""}${resType}.${tfName}`,
          details,
        });
      } else if (block.type === "module" && block.labels[0]) {
        const modName = block.labels[0];
        const attrs = extractHclAttributes(block.body);
        const source = resolveHclValue(attrs.get("source"), ctx);
        if (!source) continue;

        if ((source.startsWith("./") || source.startsWith("../")) && fs.existsSync(path.resolve(dir, source))) {
          continue;
        }

        const cls = classifyExternalTerraformModule(source, attrs, block.body, ctx);
        if (!cls) continue;

        const modResName = cleanResolvedName(
          resolveHclValue(
            attrs.get("name") ??
              attrs.get("cluster_name") ??
              attrs.get("db_name") ??
              attrs.get("database_name") ??
              attrs.get("identifier") ??
              attrs.get("bucket"),
            ctx,
          ),
          modName,
        );
        const surfaceId = `table:${modResName}`;
        if (seen.has(surfaceId)) continue;
        seen.add(surfaceId);

        surfaces.push({
          surface_id: surfaceId,
          kind: "table",
          facet: "stores",
          package_root: tf.pkgRoot,
          denominator: "declarative_spec",
          extractor: "terraform",
          file: tf.relFile,
          lines: [block.startLine, block.endLine],
          symbol: `module.${modName}`,
          details: {
            table: modResName,
            terraform_module: modName,
            terraform_module_source: source,
            ...storageDetailsFields(cls),
          },
        });
      }
    }
  }

  // Pass 3: Terragrunt `terragrunt.hcl` remote module sources & inputs
  for (const tg of terragruntFiles) {
    let raw: string;
    try {
      raw = fs.readFileSync(tg.absFile, "utf8");
    } catch {
      continue;
    }
    const blocks = scanHclBlocks(raw);
    const tfBlock = blocks.find((b) => b.type === "terraform");
    if (!tfBlock) continue;
    const tfAttrs = extractHclAttributes(tfBlock.body);
    const source = unquoteHclString(tfAttrs.get("source") ?? "");
    if (!source) continue;

    const topAttrs = extractHclAttributes(raw);
    const inputsRaw = topAttrs.get("inputs");
    const inputsBody = inputsRaw && inputsRaw.startsWith("{") && inputsRaw.endsWith("}")
      ? inputsRaw.slice(1, -1)
      : "";
    const inputAttrs = inputsBody ? extractHclAttributes(inputsBody) : new Map<string, string>();
    const cls = classifyExternalTerraformModule(source, inputAttrs, inputsBody, ctx);
    if (!cls) continue;

    const dirName = path.basename(path.dirname(tg.absFile));
    const resName = cleanResolvedName(
      resolveHclValue(
        inputAttrs.get("name") ??
          inputAttrs.get("cluster_name") ??
          inputAttrs.get("db_name") ??
          inputAttrs.get("database_name") ??
          inputAttrs.get("identifier") ??
          inputAttrs.get("bucket"),
        ctx,
      ),
      dirName,
    );
    const surfaceId = `table:${resName}`;
    if (seen.has(surfaceId)) continue;
    seen.add(surfaceId);

    surfaces.push({
      surface_id: surfaceId,
      kind: "table",
      facet: "stores",
      package_root: tg.pkgRoot,
      denominator: "declarative_spec",
      extractor: "terraform",
      file: tg.relFile,
      lines: [tfBlock.startLine, tfBlock.endLine],
      symbol: `terragrunt:${dirName}`,
      details: {
        table: resName,
        terraform_module_source: source,
        ...storageDetailsFields(cls),
      },
    });
  }

  return surfaces;
}

/**
 * Single-file wrapper around `extractTerraformDirectorySurfaces` for direct callers.
 */
export function extractTerraformSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  return extractTerraformDirectorySurfaces([{ absFile, relFile, pkgRoot }]);
}
