/**
 * Unified storage technology classifier.
 *
 * Distinguishes exact storage products, cloud providers, database engines, and wire APIs
 * (for example Azure Cosmos DB SQL API vs Azure Cosmos DB for MongoDB vs MongoDB Atlas
 * vs AWS DocumentDB vs self-hosted MongoDB, Azure SQL vs AWS RDS Postgres vs Neon, etc.)
 * from connection strings, URIs, endpoints, hosts, and config key hints.
 */

export interface StorageClassification {
  /** Canonical exact store kind (e.g. `mongodb-atlas`, `cosmosdb-mongodb`, `cosmosdb-sql`, `aws-rds-postgres`, `azure-sql`, `azure-redis`, `aws-s3`). */
  readonly store_kind: string;
  /** Cloud/managed service or hosting provider (e.g. `azure-cosmosdb`, `mongodb-atlas`, `aws-documentdb`, `aws-rds`, `azure-sql`). */
  readonly storage_provider?: string;
  /** Underlying storage/database engine (e.g. `mongodb`, `cosmos-sql`, `postgresql`, `mysql`, `sqlserver`, `redis`, `valkey`, `s3`, `dynamodb`). */
  readonly storage_engine?: string;
  /** Wire API compatibility mode when distinct from provider (e.g. `mongodb`, `nosql`, `cassandra`, `gremlin`, `table`, `mongodb-vcore`). */
  readonly storage_api?: string;
  /** Extracted account or cluster hostname when present in the URI/connection string. */
  readonly account_host?: string;
  /** Extracted database or bucket/container name when present in the URI/connection string. */
  readonly database?: string;
  /** True for non-relational stores (document, key-value, cache, object/blob, search, graph, wide-column, vector, timeseries). */
  readonly non_relational: boolean;
}

const NON_RELATIONAL_STORE_KIND_EXACT = new Set([
  "opensearch",
  "elasticsearch",
  "elastic-cloud",
  "azure-ai-search",
  "aws-opensearch",
  "aws-elasticsearch",
  "search",
  "redis",
  "valkey",
  "memcached",
  "azure-redis",
  "aws-elasticache-redis",
  "aws-elasticache-valkey",
  "aws-elasticache-memcached",
  "aws-memorydb",
  "gcp-memorystore-redis",
  "gcp-memorystore-valkey",
  "upstash-redis",
  "aiven-redis",
  "aiven-valkey",
  "aiven-opensearch",
  "aiven-cassandra",
  "mongodb",
  "mongodb-atlas",
  "aws-documentdb",
  "cosmosdb",
  "cosmosdb-sql",
  "cosmosdb-mongodb",
  "cosmosdb-mongodb-vcore",
  "cosmosdb-cassandra",
  "cosmosdb-gremlin",
  "cosmosdb-table",
  "dynamodb",
  "aws-dynamodb",
  "aws-s3",
  "s3",
  "gcs",
  "blob",
  "azure-blob",
  "azure-table",
  "azure-queue",
  "azure-files",
  "azure-adls",
  "azure-storage",
  "aws-efs",
  "aws-neptune",
  "aws-keyspaces",
  "aws-timestream",
  "gcp-firestore",
  "gcp-bigtable",
  "firestore",
  "bigtable",
  "cassandra",
  "datastax-astra",
  "pinecone",
  "qdrant",
  "weaviate",
  "kv",
  "cache",
  "custom_metadata",
]);

/**
 * Returns true if the given `store_kind` represents a non-relational store
 * (so relational 0-column / foreign-key checks should not fire on it).
 */
export function isNonRelationalStoreKind(storeKind: string | undefined): boolean {
  if (!storeKind) return false;
  const k = storeKind.trim().toLowerCase();
  if (NON_RELATIONAL_STORE_KIND_EXACT.has(k)) return true;
  if (
    k.startsWith("cosmosdb-") &&
    k !== "cosmosdb-postgresql"
  ) {
    return true;
  }
  if (
    k.includes("mongo") ||
    k.includes("documentdb") ||
    k.includes("redis") ||
    k.includes("valkey") ||
    k.includes("memcached") ||
    k.includes("dynamo") ||
    k.includes("opensearch") ||
    k.includes("elasticsearch") ||
    k.includes("elastic-cloud") ||
    k.includes("blob") ||
    k.includes("firestore") ||
    k.includes("bigtable") ||
    k.includes("cassandra") ||
    k.includes("keyspaces") ||
    k.includes("neptune") ||
    k.includes("pinecone") ||
    k.includes("s3") ||
    k === "gcs"
  ) {
    return true;
  }
  return false;
}

/**
 * Normalizes a Prisma `datasource.provider` or SQL dialect string to a canonical storage classification.
 */
export function classifyDatabaseEngine(engineRaw: string): StorageClassification {
  const e = engineRaw.trim().toLowerCase();
  if (e === "postgresql" || e === "postgres" || e === "pg") {
    return { store_kind: "postgres", storage_engine: "postgresql", non_relational: false };
  }
  if (e === "mysql") {
    return { store_kind: "mysql", storage_engine: "mysql", non_relational: false };
  }
  if (e === "mariadb") {
    return { store_kind: "mariadb", storage_engine: "mariadb", non_relational: false };
  }
  if (e === "sqlserver" || e === "mssql") {
    return { store_kind: "mssql", storage_engine: "sqlserver", non_relational: false };
  }
  if (e === "sqlite" || e === "sqlite3") {
    return { store_kind: "sqlite", storage_engine: "sqlite", non_relational: false };
  }
  if (e === "oracle" || e.startsWith("oracle")) {
    return { store_kind: "oracle", storage_engine: "oracle", non_relational: false };
  }
  if (e === "h2") {
    return { store_kind: "h2", storage_engine: "h2", non_relational: false };
  }
  if (e === "cockroachdb") {
    return { store_kind: "cockroachdb", storage_engine: "cockroachdb", non_relational: false };
  }
  if (e === "mongodb" || e === "mongo") {
    return { store_kind: "mongodb", storage_engine: "mongodb", non_relational: true };
  }
  return { store_kind: "sql", storage_engine: e || "sql", non_relational: false };
}

function extractHostAndDbFromUri(raw: string): { host?: string; db?: string } {
  // Strip jdbc: or r2dbc: prefix so standard URL parsing works where possible
  const cleaned = raw
    .trim()
    .replace(/^(?:jdbc|r2dbc):/i, "")
    .replace(/\$\{[^}]+\}/g, "placeholder");

  // Handle SQL Server JDBC: sqlserver://host:1433;databaseName=foo
  const sqlServerMatch = cleaned.match(/^sqlserver:\/\/([^;/?\s]+)(?:;(.*))?$/i);
  if (sqlServerMatch) {
    const host = sqlServerMatch[1]?.split(":")[0]?.toLowerCase();
    const params = sqlServerMatch[2] ?? "";
    const dbMatch = params.match(/(?:databaseName|database)\s*=\s*([^;]+)/i);
    return {
      ...(host ? { host } : {}),
      ...(dbMatch?.[1]?.trim() ? { db: dbMatch[1].trim() } : {}),
    };
  }

  // Handle Oracle JDBC: oracle:thin:@host:1521:orcl or oracle:thin:@//host:1521/service
  const oracleMatch = cleaned.match(/^oracle:[^@]*@(?:\/\/)?([^:/\s]+)(?::\d+)?[:/]([^/?\s]+)/i);
  if (oracleMatch) {
    return {
      host: oracleMatch[1]?.toLowerCase(),
      db: oracleMatch[2]?.trim(),
    };
  }

  // Generic scheme://[user:pass@]host[,host2][:port][/db][?query]
  const schemeMatch = cleaned.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?([^/?\s]+)(?:\/([^?\s]*))?/i);
  if (schemeMatch) {
    const firstHostPort = schemeMatch[1]!.split(",")[0]!;
    const host = firstHostPort.split(":")[0]?.toLowerCase();
    const rawPath = schemeMatch[2]?.trim().replace(/^\/+|\/+$/g, "");
    const db =
      rawPath &&
      !rawPath.includes("/") &&
      rawPath !== "placeholder" &&
      /^[a-zA-Z0-9_.-]+$/.test(rawPath)
        ? rawPath
        : undefined;
    return {
      ...(host && host !== "placeholder" ? { host } : {}),
      ...(db ? { db } : {}),
    };
  }

  return {};
}

/**
 * Classifies a hostname belonging to a known managed cloud storage/database service.
 * Returns `undefined` when the host is generic/self-hosted or unrecognized.
 */
export function classifyCloudStorageHost(
  rawHost: string,
  engineHint?: string,
): StorageClassification | undefined {
  let cleaned = rawHost.trim();
  const schemeMatch = cleaned.match(/^[a-z][a-z0-9+.-]*:\/\/(.+)$/i);
  if (schemeMatch) cleaned = schemeMatch[1]!;
  cleaned = cleaned.replace(/^[^/@]+@/, "");
  cleaned = cleaned.split(/[/?#,]/)[0] ?? "";
  const host = cleaned.split(":")[0]!.toLowerCase();
  if (!host || host === "localhost" || host === "127.0.0.1") return undefined;

  // ── MongoDB Atlas vs Azure Cosmos DB vs AWS DocumentDB ──
  if (host.endsWith(".mongodb.net")) {
    return {
      store_kind: "mongodb-atlas",
      storage_provider: "mongodb-atlas",
      storage_engine: "mongodb",
      storage_api: "mongodb",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".mongocluster.cosmos.azure.com")) {
    return {
      store_kind: "cosmosdb-mongodb-vcore",
      storage_provider: "azure-cosmosdb",
      storage_engine: "mongodb",
      storage_api: "mongodb-vcore",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".mongo.cosmos.azure.com")) {
    return {
      store_kind: "cosmosdb-mongodb",
      storage_provider: "azure-cosmosdb",
      storage_engine: "mongodb",
      storage_api: "mongodb",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".cassandra.cosmos.azure.com")) {
    return {
      store_kind: "cosmosdb-cassandra",
      storage_provider: "azure-cosmosdb",
      storage_engine: "cassandra",
      storage_api: "cassandra",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".gremlin.cosmos.azure.com")) {
    return {
      store_kind: "cosmosdb-gremlin",
      storage_provider: "azure-cosmosdb",
      storage_engine: "gremlin",
      storage_api: "gremlin",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".table.cosmos.azure.com")) {
    return {
      store_kind: "cosmosdb-table",
      storage_provider: "azure-cosmosdb",
      storage_engine: "azure-table",
      storage_api: "table",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".postgres.cosmos.azure.com")) {
    return {
      store_kind: "cosmosdb-postgresql",
      storage_provider: "azure-cosmosdb",
      storage_engine: "postgresql",
      storage_api: "postgresql",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".documents.azure.com")) {
    if (engineHint === "mongodb") {
      return {
        store_kind: "cosmosdb-mongodb",
        storage_provider: "azure-cosmosdb",
        storage_engine: "mongodb",
        storage_api: "mongodb",
        account_host: host,
        non_relational: true,
      };
    }
    return {
      store_kind: "cosmosdb-sql",
      storage_provider: "azure-cosmosdb",
      storage_engine: "cosmos-sql",
      storage_api: "nosql",
      account_host: host,
      non_relational: true,
    };
  }
  if (/\.docdb(?:-elastic)?\.[a-z0-9-]+\.amazonaws\.com$/i.test(host)) {
    return {
      store_kind: "aws-documentdb",
      storage_provider: "aws-documentdb",
      storage_engine: "mongodb",
      storage_api: "mongodb",
      account_host: host,
      non_relational: true,
    };
  }

  // ── Azure Relational, Cache, Storage, Search ──
  if (host.endsWith(".postgres.database.azure.com")) {
    return {
      store_kind: "azure-postgresql",
      storage_provider: "azure-postgresql",
      storage_engine: "postgresql",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".mysql.database.azure.com")) {
    return {
      store_kind: "azure-mysql",
      storage_provider: "azure-mysql",
      storage_engine: "mysql",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".mariadb.database.azure.com")) {
    return {
      store_kind: "azure-mariadb",
      storage_provider: "azure-mariadb",
      storage_engine: "mariadb",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".database.windows.net")) {
    return {
      store_kind: "azure-sql",
      storage_provider: "azure-sql",
      storage_engine: "sqlserver",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".redis.cache.windows.net") || host.endsWith(".redisenterprise.cache.azure.net")) {
    return {
      store_kind: "azure-redis",
      storage_provider: "azure-redis",
      storage_engine: "redis",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".blob.core.windows.net")) {
    return {
      store_kind: "azure-blob",
      storage_provider: "azure-storage",
      storage_engine: "azure-blob",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".table.core.windows.net")) {
    return {
      store_kind: "azure-table",
      storage_provider: "azure-storage",
      storage_engine: "azure-table",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".queue.core.windows.net")) {
    return {
      store_kind: "azure-queue",
      storage_provider: "azure-storage",
      storage_engine: "azure-queue",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".file.core.windows.net")) {
    return {
      store_kind: "azure-files",
      storage_provider: "azure-storage",
      storage_engine: "azure-files",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".dfs.core.windows.net")) {
    return {
      store_kind: "azure-adls",
      storage_provider: "azure-storage",
      storage_engine: "adls-gen2",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".search.windows.net")) {
    return {
      store_kind: "azure-ai-search",
      storage_provider: "azure-ai-search",
      storage_engine: "search",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".kusto.windows.net")) {
    return {
      store_kind: "azure-kusto",
      storage_provider: "azure-data-explorer",
      storage_engine: "kusto",
      account_host: host,
      non_relational: false,
    };
  }

  // ── AWS Relational, Cache, Search, Warehouse, Object ──
  if (/\.rds\.amazonaws\.com$/i.test(host)) {
    const isAurora = /\.cluster-(?:ro-)?[a-z0-9-]+\.[a-z0-9-]+\.rds\.amazonaws\.com$/i.test(host);
    const provider = isAurora ? "aws-aurora" : "aws-rds";
    if (engineHint === "postgresql") {
      return {
        store_kind: isAurora ? "aws-aurora-postgres" : "aws-rds-postgres",
        storage_provider: provider,
        storage_engine: "postgresql",
        account_host: host,
        non_relational: false,
      };
    }
    if (engineHint === "mysql") {
      return {
        store_kind: isAurora ? "aws-aurora-mysql" : "aws-rds-mysql",
        storage_provider: provider,
        storage_engine: "mysql",
        account_host: host,
        non_relational: false,
      };
    }
    if (engineHint === "mariadb") {
      return {
        store_kind: "aws-rds-mariadb",
        storage_provider: "aws-rds",
        storage_engine: "mariadb",
        account_host: host,
        non_relational: false,
      };
    }
    if (engineHint === "sqlserver") {
      return {
        store_kind: "aws-rds-sqlserver",
        storage_provider: "aws-rds",
        storage_engine: "sqlserver",
        account_host: host,
        non_relational: false,
      };
    }
    if (engineHint === "oracle") {
      return {
        store_kind: "aws-rds-oracle",
        storage_provider: "aws-rds",
        storage_engine: "oracle",
        account_host: host,
        non_relational: false,
      };
    }
    return {
      store_kind: isAurora ? "aws-aurora" : "aws-rds",
      storage_provider: provider,
      storage_engine: engineHint ?? "sql",
      account_host: host,
      non_relational: false,
    };
  }
  if (/\.cache\.amazonaws\.com$/i.test(host)) {
    const isValkey = engineHint === "valkey";
    const isMemcached = engineHint === "memcached";
    return {
      store_kind: isValkey ? "aws-elasticache-valkey" : isMemcached ? "aws-elasticache-memcached" : "aws-elasticache-redis",
      storage_provider: "aws-elasticache",
      storage_engine: isValkey ? "valkey" : isMemcached ? "memcached" : "redis",
      account_host: host,
      non_relational: true,
    };
  }
  if (/\.memorydb\.[a-z0-9-]+\.amazonaws\.com$/i.test(host)) {
    return {
      store_kind: "aws-memorydb",
      storage_provider: "aws-memorydb",
      storage_engine: "redis",
      account_host: host,
      non_relational: true,
    };
  }
  if (/\.aoss\.amazonaws\.com$/i.test(host) || /\.es\.amazonaws\.com$/i.test(host)) {
    return {
      store_kind: "aws-opensearch",
      storage_provider: "aws-opensearch",
      storage_engine: "opensearch",
      account_host: host,
      non_relational: true,
    };
  }
  if (/\.redshift(?:-serverless)?\.amazonaws\.com$/i.test(host)) {
    return {
      store_kind: "aws-redshift",
      storage_provider: "aws-redshift",
      storage_engine: "redshift",
      account_host: host,
      non_relational: false,
    };
  }
  if (/\.neptune\.amazonaws\.com$/i.test(host)) {
    return {
      store_kind: "aws-neptune",
      storage_provider: "aws-neptune",
      storage_engine: "neptune",
      account_host: host,
      non_relational: true,
    };
  }
  if (/\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i.test(host)) {
    return {
      store_kind: "aws-s3",
      storage_provider: "aws-s3",
      storage_engine: "s3",
      account_host: host,
      non_relational: true,
    };
  }
  if (/^dynamodb\.[a-z0-9-]+\.amazonaws\.com$/i.test(host)) {
    return {
      store_kind: "aws-dynamodb",
      storage_provider: "aws-dynamodb",
      storage_engine: "dynamodb",
      account_host: host,
      non_relational: true,
    };
  }

  // ── GCP ──
  if (host === "storage.googleapis.com" || host.endsWith(".storage.googleapis.com")) {
    return {
      store_kind: "gcs",
      storage_provider: "gcp-gcs",
      storage_engine: "gcs",
      account_host: host,
      non_relational: true,
    };
  }
  if (host === "firestore.googleapis.com") {
    return {
      store_kind: "gcp-firestore",
      storage_provider: "gcp-firestore",
      storage_engine: "firestore",
      account_host: host,
      non_relational: true,
    };
  }
  if (host === "spanner.googleapis.com") {
    return {
      store_kind: "gcp-spanner",
      storage_provider: "gcp-spanner",
      storage_engine: "spanner",
      account_host: host,
      non_relational: false,
    };
  }
  if (host === "bigquery.googleapis.com") {
    return {
      store_kind: "gcp-bigquery",
      storage_provider: "gcp-bigquery",
      storage_engine: "bigquery",
      account_host: host,
      non_relational: false,
    };
  }

  // ── Third-party Managed Data SaaS ──
  if (host.endsWith(".snowflakecomputing.com")) {
    return {
      store_kind: "snowflake",
      storage_provider: "snowflake",
      storage_engine: "snowflake",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".neon.tech")) {
    return {
      store_kind: "neon",
      storage_provider: "neon",
      storage_engine: "postgresql",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".supabase.co") || host.endsWith(".supabase.com")) {
    return {
      store_kind: "supabase",
      storage_provider: "supabase",
      storage_engine: "postgresql",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".psdb.cloud")) {
    return {
      store_kind: "planetscale",
      storage_provider: "planetscale",
      storage_engine: "mysql",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".cockroachlabs.cloud")) {
    return {
      store_kind: "cockroachdb",
      storage_provider: "cockroachdb-cloud",
      storage_engine: "cockroachdb",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".upstash.io")) {
    return {
      store_kind: "upstash-redis",
      storage_provider: "upstash",
      storage_engine: "redis",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".elastic-cloud.com") || /\.es\.[a-z0-9-]+\.(?:gcp|aws|azure)\.elastic-cloud\.com$/i.test(host) || /\.found\.io$/i.test(host)) {
    return {
      store_kind: "elastic-cloud",
      storage_provider: "elastic-cloud",
      storage_engine: "elasticsearch",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".clickhouse.cloud")) {
    return {
      store_kind: "clickhouse",
      storage_provider: "clickhouse-cloud",
      storage_engine: "clickhouse",
      account_host: host,
      non_relational: false,
    };
  }
  if (host.endsWith(".pinecone.io")) {
    return {
      store_kind: "pinecone",
      storage_provider: "pinecone",
      storage_engine: "pinecone",
      account_host: host,
      non_relational: true,
    };
  }
  if (host.endsWith(".aivencloud.com")) {
    const engine = engineHint ?? "sql";
    const kind =
      engine === "postgresql"
        ? "aiven-pg"
        : engine === "mysql"
          ? "aiven-mysql"
          : engine === "redis"
            ? "aiven-redis"
            : engine === "valkey"
              ? "aiven-valkey"
              : engine === "opensearch"
                ? "aiven-opensearch"
                : "aiven";
    return {
      store_kind: kind,
      storage_provider: "aiven",
      storage_engine: engine,
      account_host: host,
      non_relational: isNonRelationalStoreKind(kind),
    };
  }

  return undefined;
}

/**
 * Classifies a database/storage connection string, URI, or endpoint value (with optional config key context).
 * Returns `undefined` when the string is clearly not a storage connection string (e.g., ordinary HTTP API URL).
 */
export function classifyStorageConnection(
  rawValue: string,
  keyHint?: string,
): StorageClassification | undefined {
  const val = rawValue.trim();
  if (!val) return undefined;
  const lower = val.toLowerCase();
  const keyLower = (keyHint ?? "").toLowerCase();

  // 1. Azure Cosmos DB ADO.NET style: AccountEndpoint=https://<acct>.documents.azure.com:443/;...
  const cosmosEndpointMatch = val.match(/AccountEndpoint\s*=\s*https?:\/\/([^/;:\s]+)/i);
  if (cosmosEndpointMatch?.[1]) {
    const host = cosmosEndpointMatch[1].toLowerCase();
    const dbMatch = val.match(/Database\s*=\s*([^;]+)/i);
    const byHost = classifyCloudStorageHost(host);
    if (byHost) {
      return { ...byHost, ...(dbMatch?.[1]?.trim() ? { database: dbMatch[1].trim() } : {}) };
    }
    return {
      store_kind: "cosmosdb-sql",
      storage_provider: "azure-cosmosdb",
      storage_engine: "cosmos-sql",
      storage_api: "nosql",
      account_host: host,
      ...(dbMatch?.[1]?.trim() ? { database: dbMatch[1].trim() } : {}),
      non_relational: true,
    };
  }

  // 2. Azure Storage connection string: DefaultEndpointsProtocol=https;AccountName=...;EndpointSuffix=core.windows.net
  if (/DefaultEndpointsProtocol\s*=/i.test(val) && /AccountName\s*=/i.test(val)) {
    const acct = val.match(/AccountName\s*=\s*([^;]+)/i)?.[1]?.trim();
    const suffix = val.match(/EndpointSuffix\s*=\s*([^;]+)/i)?.[1]?.trim() || "core.windows.net";
    const isTable = /table/i.test(keyLower) && !/blob/i.test(keyLower);
    const isQueue = /queue/i.test(keyLower) && !/blob/i.test(keyLower);
    const isFile = /file|share/i.test(keyLower) && !/blob/i.test(keyLower);
    const isBlob = /blob/i.test(keyLower);
    const sub = isTable ? "table" : isQueue ? "queue" : isFile ? "file" : "blob";
    const storeKind = isTable
      ? "azure-table"
      : isQueue
        ? "azure-queue"
        : isFile
          ? "azure-files"
          : isBlob
            ? "azure-blob"
            : "azure-storage";
    return {
      store_kind: storeKind,
      storage_provider: "azure-storage",
      storage_engine: storeKind,
      ...(acct ? { account_host: `${acct}.${sub}.${suffix}`.toLowerCase(), database: acct } : {}),
      non_relational: true,
    };
  }

  // 3. MongoDB URIs: mongodb:// and mongodb+srv://
  if (/^mongodb(?:\+srv)?:\/\//i.test(val)) {
    const { host, db } = extractHostAndDbFromUri(val);
    if (host) {
      const byHost = classifyCloudStorageHost(host, "mongodb");
      if (byHost) {
        return { ...byHost, ...(db ? { database: db } : {}) };
      }
    }
    if (keyLower.includes("atlas")) {
      return {
        store_kind: "mongodb-atlas",
        storage_provider: "mongodb-atlas",
        storage_engine: "mongodb",
        storage_api: "mongodb",
        ...(host ? { account_host: host } : {}),
        ...(db ? { database: db } : {}),
        non_relational: true,
      };
    }
    if (keyLower.includes("cosmos")) {
      return {
        store_kind: "cosmosdb-mongodb",
        storage_provider: "azure-cosmosdb",
        storage_engine: "mongodb",
        storage_api: "mongodb",
        ...(host ? { account_host: host } : {}),
        ...(db ? { database: db } : {}),
        non_relational: true,
      };
    }
    if (keyLower.includes("docdb") || keyLower.includes("documentdb")) {
      return {
        store_kind: "aws-documentdb",
        storage_provider: "aws-documentdb",
        storage_engine: "mongodb",
        storage_api: "mongodb",
        ...(host ? { account_host: host } : {}),
        ...(db ? { database: db } : {}),
        non_relational: true,
      };
    }
    return {
      store_kind: "mongodb",
      storage_engine: "mongodb",
      storage_api: "mongodb",
      ...(host ? { account_host: host } : {}),
      ...(db ? { database: db } : {}),
      non_relational: true,
    };
  }

  // 4. JDBC / R2DBC / SQL URI schemes
  const sqlSchemeMatch = val.match(
    /^(?:(?:jdbc|r2dbc):)?(postgresql|postgres|mysql|mariadb|sqlserver|mssql|oracle|sqlite|h2|cockroachdb|clickhouse|snowflake):/i,
  );
  if (sqlSchemeMatch?.[1]) {
    const base = classifyDatabaseEngine(sqlSchemeMatch[1]);
    const { host, db } = extractHostAndDbFromUri(val);
    if (host) {
      const byHost = classifyCloudStorageHost(host, base.storage_engine);
      if (byHost) {
        return { ...byHost, ...(db ? { database: db } : {}) };
      }
    }
    return {
      ...base,
      ...(host ? { account_host: host } : {}),
      ...(db ? { database: db } : {}),
    };
  }

  // 5. Redis / Valkey URI schemes
  if (/^(?:rediss?|valkeys?):\/\//i.test(val)) {
    const isValkey = /^valkeys?:\/\//i.test(val) || keyLower.includes("valkey");
    const { host } = extractHostAndDbFromUri(val);
    if (host) {
      const byHost = classifyCloudStorageHost(host, isValkey ? "valkey" : "redis");
      if (byHost) return byHost;
    }
    return {
      store_kind: isValkey ? "valkey" : "redis",
      storage_engine: isValkey ? "valkey" : "redis",
      ...(host ? { account_host: host } : {}),
      non_relational: true,
    };
  }

  // 6. Object storage URI schemes: s3://, gs://
  if (/^s3a?:\/\//i.test(val)) {
    const bucket = val.replace(/^s3a?:\/\//i, "").split("/")[0]?.trim();
    return {
      store_kind: "aws-s3",
      storage_provider: "aws-s3",
      storage_engine: "s3",
      ...(bucket ? { database: bucket } : {}),
      non_relational: true,
    };
  }
  if (/^gs:\/\//i.test(val)) {
    const bucket = val.replace(/^gs:\/\//i, "").split("/")[0]?.trim();
    return {
      store_kind: "gcs",
      storage_provider: "gcp-gcs",
      storage_engine: "gcs",
      ...(bucket ? { database: bucket } : {}),
      non_relational: true,
    };
  }

  // 7. HTTPS endpoint pointing directly to a known cloud storage host (Cosmos DB, Azure Blob/Table, S3, GCS, Elastic, OpenSearch, Snowflake)
  if (/^https?:\/\//i.test(val)) {
    try {
      const u = new URL(val.replace(/\$\{[^}]+\}/g, "placeholder"));
      const engineHint = keyLower.includes("mongo")
        ? "mongodb"
        : keyLower.includes("opensearch")
          ? "opensearch"
          : keyLower.includes("elastic")
            ? "elasticsearch"
            : undefined;
      const byHost = classifyCloudStorageHost(u.hostname, engineHint);
      if (byHost) {
        const firstPath = u.pathname.replace(/^\/+|\/+$/g, "").split("/")[0];
        return {
          ...byHost,
          ...(firstPath && firstPath !== "placeholder" && (byHost.store_kind === "azure-blob" || byHost.store_kind === "aws-s3" || byHost.store_kind === "gcs")
            ? { database: firstPath }
            : {}),
        };
      }
    } catch {
      // ignore unparseable URL
    }
    return undefined;
  }

  // 8. StackExchange.Redis / bare host:port Redis/Valkey strings (e.g. "mycache.redis.cache.windows.net:6380,ssl=True" or "valkey:6379,abortConnect=false")
  const redisLike =
    /(?:^|[,;\s])(?:abortConnect|allowAdmin|connectTimeout|ssl|defaultDatabase)\s*=/i.test(val) ||
    /:63(?:79|80)\b/.test(val) ||
    /\b(?:redis|valkey)\b/i.test(lower) ||
    /\b(?:redis|valkey|cache)\b/i.test(keyLower);
  if (redisLike && !/(?:Server|Data Source|Initial Catalog|Database)\s*=/i.test(val)) {
    const firstToken = val.split(/[,;\s]/)[0]?.trim() ?? "";
    const host = firstToken.split(":")[0]?.toLowerCase();
    const isValkey = /\bvalkey\b/i.test(lower) || /\bvalkey\b/i.test(keyLower);
    if (host) {
      const byHost = classifyCloudStorageHost(host, isValkey ? "valkey" : "redis");
      if (byHost) return byHost;
    }
    return {
      store_kind: isValkey ? "valkey" : "redis",
      storage_engine: isValkey ? "valkey" : "redis",
      ...(host && host !== "localhost" && host !== "127.0.0.1" ? { account_host: host } : {}),
      non_relational: true,
    };
  }

  // 9. Key-value ADO.NET / Npgsql / MySQL / SQLite connection strings
  const kvHostMatch = val.match(/(?:^|;)\s*(?:Server|Data Source|Host|Addr|Address)\s*=\s*(?:tcp:)?([^;,]+)/i);
  const kvDbMatch = val.match(/(?:^|;)\s*(?:Database|Initial Catalog)\s*=\s*([^;]+)/i);
  if (kvHostMatch || kvDbMatch) {
    const host = kvHostMatch?.[1]?.trim().split(":")[0]?.toLowerCase();
    const db = kvDbMatch?.[1]?.trim();

    // Detect engine from ADO.NET connection string markers or key hints
    let engineHint: string | undefined;
    if (
      /\b(?:Host|Username|Search Path|Ssl Mode)\s*=/i.test(val) ||
      /\b(?:postgres|pgsql|npgsql|pg)\b/i.test(keyLower) ||
      /Username\s*=\s*postgres\b/i.test(val)
    ) {
      engineHint = "postgresql";
    } else if (
      /\b(?:Initial Catalog|Trusted_Connection|Integrated Security|MultipleActiveResultSets|TrustServerCertificate)\s*=/i.test(val) ||
      /\b(?:mssql|sqlserver)\b/i.test(keyLower)
    ) {
      engineHint = "sqlserver";
    } else if (/\b(?:mysql|mariadb)\b/i.test(keyLower) || /\bCharSet\s*=\s*utf8mb4/i.test(val)) {
      engineHint = /\bmariadb\b/i.test(keyLower) ? "mariadb" : "mysql";
    } else if (/\.db\b|\.sqlite\b|:memory:/i.test(val) || /\bsqlite\b/i.test(keyLower)) {
      engineHint = "sqlite";
    }

    if (host) {
      const byHost = classifyCloudStorageHost(host, engineHint);
      if (byHost) {
        return { ...byHost, ...(db ? { database: db } : {}) };
      }
    }

    if (engineHint) {
      const base = classifyDatabaseEngine(engineHint);
      return {
        ...base,
        ...(host && host !== "localhost" && host !== "127.0.0.1" && host !== "." ? { account_host: host } : {}),
        ...(db ? { database: db } : {}),
      };
    }

    return {
      store_kind: "sql",
      storage_engine: "sql",
      ...(host && host !== "localhost" && host !== "127.0.0.1" && host !== "." ? { account_host: host } : {}),
      ...(db ? { database: db } : {}),
      non_relational: false,
    };
  }

  // 10. Bare known cloud storage host (e.g. Spring `spring.data.mongodb.host: cluster0.abc.mongodb.net` or `spring.data.redis.host: my.redis.cache.windows.net`)
  if (/^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}(?::\d{2,5})?$/i.test(val)) {
    const engineHint = keyLower.includes("mongo")
      ? "mongodb"
      : keyLower.includes("redis")
        ? "redis"
        : keyLower.includes("valkey")
          ? "valkey"
          : keyLower.includes("postgres")
            ? "postgresql"
            : keyLower.includes("mysql")
              ? "mysql"
              : undefined;
    return classifyCloudStorageHost(val, engineHint);
  }

  return undefined;
}

/**
 * Helper to merge non-undefined storage classification fields into a surface `details` object.
 */
export function storageDetailsFields(c: StorageClassification): Record<string, unknown> {
  return {
    store_kind: c.store_kind,
    ...(c.storage_provider ? { storage_provider: c.storage_provider } : {}),
    ...(c.storage_engine ? { storage_engine: c.storage_engine } : {}),
    ...(c.storage_api ? { storage_api: c.storage_api } : {}),
    ...(c.account_host ? { account_host: c.account_host } : {}),
  };
}
