import fs from "node:fs";
import path from "node:path";
import type { ExtractorSupport, FacetName, FrameworkDetection, PackageRoot, SubmodulePin } from "@groundwork/schema";
import { extractTerraformProviders } from "./declarative-terraform.js";
import { resolveSubmodule } from "./git-pin.js";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  "_next",
  ".nuxt",
  ".svelte-kit",
  ".yarn",
  ".turbo",
  ".cache",
  ".pnpm-store",
  ".venv",
  "venv",
  "__pycache__",
  "vendor",
  ".dev",
  ".groundwork",
  ".repos",
  ".cache",
  ".gradle",
  ".idea",
  ".vscode",
  ".orchestrate",
  "tmp",
  ".claude",
  ".codex",
  ".agents",
  ".air",
  ".junie",
  "coverage",
  "target",
  "bin",
  "obj",
]);

export function walkFiles(rootDir: string, maxDepth = 20, onSkip?: (dir: string, reason: string) => void): string[] {
  const results: string[] = [];

  function walk(currentDir: string, depth: number): void {
    if (depth > maxDepth) {
      onSkip?.(currentDir, `Directory exceeds scan depth ${maxDepth}`);
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      onSkip?.(currentDir, "Directory could not be read");
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        // Yarn Plug'n'Play generates these dependency loaders from its lockfile.
        if (entry.name === ".pnp.cjs" || entry.name === ".pnp.loader.mjs") continue;
        results.push(fullPath);
      }
    }
  }

  walk(rootDir, 0);
  return results;
}

function emptyCapabilities(): Record<FacetName, ExtractorSupport> {
  return {
    interfaces: "unsupported",
    stores: "unsupported",
    messages_published: "unsupported",
    messages_consumed: "unsupported",
    jobs: "unsupported",
    screens: "unsupported",
    outbound_calls: "unsupported",
  };
}

function upgradeSupport(current: ExtractorSupport, next: ExtractorSupport): ExtractorSupport {
  const rank: Record<ExtractorSupport, number> = { unsupported: 0, partial: 1, supported: 2 };
  return rank[next] > rank[current] ? next : current;
}

function dedupeFrameworks(frameworks: readonly FrameworkDetection[]): FrameworkDetection[] {
  const seen = new Map<string, FrameworkDetection>();
  for (const fw of frameworks) {
    const key = `${fw.name}::${fw.facet}`;
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, fw);
    } else if (fw.support !== existing.support && upgradeSupport(existing.support, fw.support) === fw.support) {
      seen.set(key, fw);
    }
  }
  return [...seen.values()];
}

function goDepFrameworkName(dep: string): string {
  const stripped = dep.replace(/\/v[2-9]\d*$/, "");
  return path.basename(stripped);
}

function parseGoMod(filePath: string, relManifest: string): {
  name: string;
  frameworks: FrameworkDetection[];
  keyDeps: string[];
  declaredDeps: string[];
} {
  const content = fs.readFileSync(filePath, "utf8");
  const modMatch = content.match(/^module\s+(\S+)/m);
  const name = modMatch?.[1] ?? path.basename(path.dirname(filePath));
  const frameworks: FrameworkDetection[] = [];
  const keyDeps: string[] = [];
  const declaredDeps: string[] = [];

  const depRegex = /^\s*(?:require\s+)?([a-zA-Z0-9._\-/]+)\s+(v[0-9][^\s]*)/gm;
  let match: RegExpExecArray | null;
  while ((match = depRegex.exec(content)) !== null) {
    const dep = match[1]!;
    const ver = match[2]!;
    if (!/^(?:golang\.org|google\.golang\.org|gopkg\.in|go\.uber\.org|go\.opentelemetry\.io)\//i.test(dep)) {
      declaredDeps.push(dep);
    }
    if (dep.includes("danielgtaylor/huma")) {
      frameworks.push({ name: "go-huma", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("go-chi/chi")) {
      frameworks.push({ name: "go-chi", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("gin-gonic/gin")) {
      frameworks.push({ name: "gin", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("labstack/echo")) {
      frameworks.push({ name: "echo", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("gorilla/mux")) {
      frameworks.push({ name: "gorilla-mux", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("gofiber/fiber")) {
      frameworks.push({ name: "fiber", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("go-httpserver")) {
      frameworks.push({ name: "go-httpserver", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("99designs/gqlgen")) {
      frameworks.push({ name: "gqlgen", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("graphql-go/graphql")) {
      frameworks.push({ name: "graphql-go", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("connectrpc.com/connect") || dep.includes("bufbuild/connect-go")) {
      frameworks.push({ name: "connect-rpc", version: ver, facet: "interfaces", support: "partial", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("grpc-ecosystem/grpc-gateway")) {
      frameworks.push({ name: "grpc-gateway", version: ver, facet: "interfaces", support: "partial", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("gorilla/websocket") || dep.includes("coder/websocket") || dep.includes("nhooyr.io/websocket")) {
      frameworks.push({ name: "go-websocket", version: ver, facet: "interfaces", support: "partial", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (
      dep.includes("jackc/pgx") ||
      dep.includes("lib/pq") ||
      dep.includes("go-sql-driver/mysql") ||
      dep.includes("modernc.org/sqlite") ||
      dep.includes("gorm.io/gorm") ||
      dep.includes("sqlx") ||
      dep.includes("redis/go-redis") ||
      dep.includes("go-redis/redis") ||
      dep.includes("mongo-driver")
    ) {
      frameworks.push({ name: goDepFrameworkName(dep), version: ver, facet: "stores", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (
      dep.includes("cloud.google.com/go/pubsub") ||
      dep.includes("segmentio/kafka-go") ||
      dep.includes("IBM/sarama") ||
      dep.includes("confluentinc/confluent-kafka-go") ||
      dep.includes("twmb/franz-go") ||
      dep.includes("ThreeDotsLabs/watermill")
    ) {
      const fwName = goDepFrameworkName(dep);
      frameworks.push({ name: fwName, version: ver, facet: "messages_published", support: "partial", source: relManifest });
      frameworks.push({ name: fwName, version: ver, facet: "messages_consumed", support: "partial", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (
      dep.includes("cloud.google.com/go/storage") ||
      dep.includes("cloud.google.com/go/firestore") ||
      dep.includes("cloud.google.com/go/bigquery") ||
      dep.includes("cloud.google.com/go/spanner") ||
      dep.includes("aws-sdk-go") ||
      dep.includes("azure-sdk-for-go/sdk/storage/azblob") ||
      dep.includes("azure-sdk-for-go/sdk/data/azcosmos") ||
      dep.includes("azure-sdk-for-go/sdk/data/aztables") ||
      dep.includes("elastic/go-elasticsearch") ||
      dep.includes("opensearch-project/opensearch-go")
    ) {
      frameworks.push({ name: goDepFrameworkName(dep), version: ver, facet: "stores", support: "partial", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("robfig/cron")) {
      frameworks.push({ name: "robfig/cron", version: ver, facet: "jobs", support: "partial", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("oapi-codegen")) {
      frameworks.push({ name: "oapi-codegen", version: ver, facet: "outbound_calls", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep === "google.golang.org/grpc") {
      frameworks.push({ name: "go-grpc", version: ver, facet: "interfaces", support: "partial", source: relManifest });
      frameworks.push({ name: "go-grpc-client", version: ver, facet: "outbound_calls", support: "partial", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    } else if (dep.includes("go-resty/resty") || dep.includes("retryablehttp")) {
      frameworks.push({ name: goDepFrameworkName(dep), version: ver, facet: "outbound_calls", support: "supported", source: relManifest });
      keyDeps.push(`${dep}@${ver}`);
    }
  }

  // Go stdlib net/http is always available
  frameworks.push({ name: "net/http", facet: "interfaces", support: "partial", source: relManifest });
  frameworks.push({ name: "net/http-client", facet: "outbound_calls", support: "partial", source: relManifest });

  return { name, frameworks, keyDeps: [...new Set(keyDeps)].sort(), declaredDeps: [...new Set(declaredDeps)].sort() };
}

function parsePythonDeps(content: string, relManifest: string): {
  frameworks: FrameworkDetection[];
  keyDeps: string[];
} {
  const frameworks: FrameworkDetection[] = [];
  const keyDeps: string[] = [];

  const lower = content.toLowerCase();
  const checkDep = (pkg: string, facet: FacetName, support: ExtractorSupport) => {
    const rx = new RegExp(`["']?${pkg}(?:\\[[^\\]]+\\])?\\s*(?:[><=~!^]+\\s*([0-9][^"',\\s]*))?`, "i");
    const m = content.match(rx);
    if (m) {
      frameworks.push({ name: pkg, version: m[1], facet, support, source: relManifest });
      keyDeps.push(m[1] ? `${pkg}@${m[1]}` : pkg);
    }
  };

  if (lower.includes("fastapi")) checkDep("fastapi", "interfaces", "supported");
  if (lower.includes("fastmcp")) checkDep("fastmcp", "interfaces", "partial");
  if (lower.includes("flask")) checkDep("flask", "interfaces", "supported");
  if (lower.includes("django")) checkDep("django", "interfaces", "supported");
  if (lower.includes("starlette")) checkDep("starlette", "interfaces", "supported");
  if (lower.includes("litestar")) checkDep("litestar", "interfaces", "supported");
  if (lower.includes("strawberry-graphql")) checkDep("strawberry-graphql", "interfaces", "supported");
  if (lower.includes("graphene")) checkDep("graphene", "interfaces", "supported");
  if (lower.includes("ariadne")) checkDep("ariadne", "interfaces", "supported");
  if (lower.includes("gradio")) checkDep("gradio", "screens", "partial");
  if (lower.includes("httpx")) checkDep("httpx", "outbound_calls", "supported");
  if (lower.includes("requests")) checkDep("requests", "outbound_calls", "supported");
  if (lower.includes("aiohttp")) checkDep("aiohttp", "outbound_calls", "supported");
  if (lower.includes("grpcio")) {
    checkDep("grpcio", "interfaces", "partial");
    checkDep("grpcio", "outbound_calls", "partial");
  }
  if (lower.includes("sqlalchemy") || lower.includes("psycopg") || lower.includes("asyncpg")) checkDep("sqlalchemy", "stores", "partial");
  if (lower.includes("pymongo") || lower.includes("motor")) checkDep("pymongo", "stores", "partial");
  if (lower.includes("azure-cosmos")) checkDep("azure-cosmos", "stores", "partial");
  if (lower.includes("azure-data-tables")) checkDep("azure-data-tables", "stores", "partial");
  if (lower.includes("redis")) checkDep("redis", "stores", "partial");
  if (lower.includes("azure-storage-blob")) checkDep("azure-storage-blob", "stores", "partial");
  if (lower.includes("boto3")) checkDep("boto3", "stores", "partial");
  if (lower.includes("google-cloud-firestore")) checkDep("google-cloud-firestore", "stores", "partial");
  if (lower.includes("google-cloud-bigquery")) checkDep("google-cloud-bigquery", "stores", "partial");
  if (lower.includes("google-cloud-spanner")) checkDep("google-cloud-spanner", "stores", "partial");
  if (lower.includes("elasticsearch")) checkDep("elasticsearch", "stores", "partial");
  if (lower.includes("opensearch-py")) checkDep("opensearch-py", "stores", "partial");
  if (lower.includes("snowflake-connector-python")) checkDep("snowflake-connector-python", "stores", "partial");
  if (lower.includes("pymysql") || lower.includes("mysql-connector")) checkDep("pymysql", "stores", "partial");
  if (lower.includes("google-cloud-pubsub")) {
    checkDep("google-cloud-pubsub", "messages_published", "partial");
    checkDep("google-cloud-pubsub", "messages_consumed", "partial");
  }
  if (lower.includes("confluent-kafka") || lower.includes("aiokafka")) {
    checkDep("kafka", "messages_published", "partial");
    checkDep("kafka", "messages_consumed", "partial");
  }
  if (lower.includes("azure-servicebus") || lower.includes("azure-eventhub")) {
    checkDep("azure-messaging", "messages_published", "partial");
    checkDep("azure-messaging", "messages_consumed", "partial");
  }
  if (lower.includes("google-cloud-storage")) checkDep("google-cloud-storage", "stores", "partial");
  if (lower.includes("celery") || lower.includes("apscheduler")) checkDep("celery", "jobs", "partial");

  return { frameworks, keyDeps: [...new Set(keyDeps)].sort() };
}

function parsePyproject(filePath: string, relManifest: string): {
  name: string;
  frameworks: FrameworkDetection[];
  keyDeps: string[];
} {
  const content = fs.readFileSync(filePath, "utf8");
  const nameMatch = content.match(/^name\s*=\s*["']([^"']+)["']/m);
  const name = nameMatch?.[1] ?? path.basename(path.dirname(filePath));
  const parsed = parsePythonDeps(content, relManifest);
  return { name, ...parsed };
}

function parseRequirementsTxt(filePath: string, relManifest: string): {
  name: string;
  frameworks: FrameworkDetection[];
  keyDeps: string[];
} {
  const content = fs.readFileSync(filePath, "utf8");
  const name = path.basename(path.dirname(filePath));
  const parsed = parsePythonDeps(content, relManifest);
  return { name, ...parsed };
}

function parsePackageJson(filePath: string, relManifest: string): {
  name: string;
  language: "typescript" | "javascript";
  frameworks: FrameworkDetection[];
  keyDeps: string[];
  declaredDeps: string[];
} {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
    name?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };
  const allDeps: Record<string, string> = {
    ...(raw.dependencies ?? {}),
    ...(raw.devDependencies ?? {}),
  };
  const runtimeDeps = Object.keys({ ...(raw.dependencies ?? {}), ...(raw.peerDependencies ?? {}) }).filter(
    (d) => !d.startsWith("@types/"),
  );
  const name = raw.name ?? path.basename(path.dirname(filePath));
  const pkgDir = path.dirname(filePath);
  const hasTsConfig = fs.existsSync(path.join(pkgDir, "tsconfig.json"));
  const language: "typescript" | "javascript" = "typescript" in allDeps || hasTsConfig ? "typescript" : "javascript";
  const frameworks: FrameworkDetection[] = [];
  const keyDeps: string[] = [];

  const check = (pkg: string, facet: FacetName, support: ExtractorSupport) => {
    if (pkg in allDeps) {
      const ver = allDeps[pkg];
      frameworks.push({ name: pkg, version: ver, facet, support, source: relManifest });
      keyDeps.push(`${pkg}@${ver}`);
    }
  };

  check("express", "interfaces", "supported");
  check("fastify", "interfaces", "supported");
  check("hono", "interfaces", "supported");
  check("@nestjs/core", "interfaces", "supported");
  check("@nestjs/graphql", "interfaces", "supported");
  check("@apollo/server", "interfaces", "supported");
  check("apollo-server", "interfaces", "supported");
  check("graphql-yoga", "interfaces", "supported");
  check("type-graphql", "interfaces", "supported");
  check("@pothos/core", "interfaces", "supported");
  check("nexus", "interfaces", "supported");
  check("mercurius", "interfaces", "supported");
  check("@grpc/grpc-js", "interfaces", "partial");
  check("@grpc/grpc-js", "outbound_calls", "partial");
  check("@trpc/server", "interfaces", "partial");
  check("@ts-rest/core", "interfaces", "partial");
  check("@ts-rest/serverless", "interfaces", "partial");
  check("next", "screens", "supported");
  check("next", "interfaces", "supported");
  check("react", "screens", "partial");
  check("react-router", "screens", "partial");
  check("@react-router/dev", "screens", "partial");
  check("react-router-dom", "screens", "partial");
  check("vite", "screens", "partial");
  check("prisma", "stores", "supported");
  check("@prisma/client", "stores", "supported");
  check("kysely", "stores", "partial");
  check("drizzle-orm", "stores", "partial");
  check("pg", "stores", "partial");
  check("mysql2", "stores", "partial");
  check("mssql", "stores", "partial");
  check("better-sqlite3", "stores", "partial");
  check("@azure/cosmos", "stores", "partial");
  check("@azure/storage-blob", "stores", "partial");
  check("@azure/data-tables", "stores", "partial");
  check("mongodb", "stores", "partial");
  check("mongoose", "stores", "partial");
  check("redis", "stores", "partial");
  check("ioredis", "stores", "partial");
  check("@aws-sdk/client-dynamodb", "stores", "partial");
  check("@aws-sdk/lib-dynamodb", "stores", "partial");
  check("@aws-sdk/client-s3", "stores", "partial");
  check("@google-cloud/firestore", "stores", "partial");
  check("@google-cloud/storage", "stores", "partial");
  check("@google-cloud/bigquery", "stores", "partial");
  check("@google-cloud/spanner", "stores", "partial");
  check("@elastic/elasticsearch", "stores", "partial");
  check("@opensearch-project/opensearch", "stores", "partial");
  check("bullmq", "jobs", "partial");
  check("inngest", "jobs", "partial");
  check("kafkajs", "messages_published", "partial");
  check("kafkajs", "messages_consumed", "partial");
  check("axios", "outbound_calls", "supported");
  check("ky", "outbound_calls", "supported");
  check("got", "outbound_calls", "supported");
  check("orval", "outbound_calls", "supported");
  check("openapi-fetch", "outbound_calls", "supported");
  check("@hey-api/openapi-ts", "outbound_calls", "supported");
  check("@trpc/client", "outbound_calls", "partial");
  check("graphql-request", "outbound_calls", "supported");
  check("@apollo/client", "outbound_calls", "supported");
  check("urql", "outbound_calls", "partial");
  check("@urql/core", "outbound_calls", "partial");

  if ("react" in allDeps || "next" in allDeps || "vite" in allDeps) {
    frameworks.push({ name: "browser-fetch-ws", facet: "outbound_calls", support: "partial", source: relManifest });
  }

  return { name, language, frameworks, keyDeps: [...new Set(keyDeps)].sort(), declaredDeps: [...new Set(runtimeDeps)].sort() };
}

function parseCargoToml(filePath: string, relManifest: string): {
  name?: string;
  isVirtualWorkspace: boolean;
  workspaceDeps: string[];
  frameworks: FrameworkDetection[];
  keyDeps: string[];
} {
  const content = fs.readFileSync(filePath, "utf8");
  const hasPackageSection = /^\[package\]/m.test(content);
  if (!hasPackageSection) {
    return { isVirtualWorkspace: true, workspaceDeps: [], frameworks: [], keyDeps: [] };
  }

  const nameMatch = content.match(/^\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m);
  const name = nameMatch?.[1] ?? path.basename(path.dirname(filePath));
  const workspaceDeps: string[] = [];
  const keyDeps: string[] = [];
  const frameworks: FrameworkDetection[] = [
    { name: "cargo-crate", facet: "interfaces", support: "supported", source: relManifest },
    { name: "cargo-deps", facet: "outbound_calls", support: "supported", source: relManifest },
  ];

  // Parse [dependencies] and [target.*.dependencies] sections line-by-line
  let inDeps = false;
  for (const rawLine of content.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("[")) {
      inDeps = trimmed === "[dependencies]" || /^\[target\.[^\]]+\.dependencies\]$/.test(trimmed);
      continue;
    }
    if (!inDeps) continue;
    const m = trimmed.match(/^([a-zA-Z0-9_-]+)\s*=\s*(.+)$/);
    if (!m) continue;
    const depName = m[1]!;
    const rhs = m[2]!;
    if (rhs.includes("path =") || rhs.includes("path=") || rhs.includes("workspace = true")) {
      workspaceDeps.push(depName);
    } else {
      keyDeps.push(depName);
      if (depName === "wgpu") {
        frameworks.push({ name: "wgpu", facet: "screens", support: "partial", source: relManifest });
      } else if (depName === "quinn" || depName === "web-transport-quinn") {
        frameworks.push({ name: depName, facet: "messages_published", support: "partial", source: relManifest });
      } else if (depName === "axum" || depName === "actix-web" || depName === "rocket" || depName === "warp") {
        frameworks.push({ name: depName, facet: "interfaces", support: "supported", source: relManifest });
      } else if (depName === "async-graphql" || depName === "juniper") {
        frameworks.push({ name: depName, facet: "interfaces", support: "supported", source: relManifest });
      } else if (depName === "reqwest") {
        frameworks.push({ name: "reqwest", facet: "outbound_calls", support: "supported", source: relManifest });
      } else if (depName === "tonic") {
        frameworks.push({ name: "tonic", facet: "interfaces", support: "partial", source: relManifest });
        frameworks.push({ name: "tonic", facet: "outbound_calls", support: "partial", source: relManifest });
      } else if (depName === "sqlx" || depName === "diesel" || depName === "sea-orm") {
        frameworks.push({ name: depName, facet: "stores", support: "partial", source: relManifest });
      } else if (depName === "rdkafka" || depName === "lapin" || depName === "async-nats") {
        frameworks.push({ name: depName, facet: "messages_published", support: "partial", source: relManifest });
        frameworks.push({ name: depName, facet: "messages_consumed", support: "partial", source: relManifest });
      }
    }
  }

  return {
    name,
    isVirtualWorkspace: false,
    workspaceDeps: [...new Set(workspaceDeps)].sort(),
    frameworks,
    keyDeps: [...new Set(keyDeps)].sort(),
  };
}

function parseJavaManifest(filePath: string, relManifest: string): {
  name: string;
  frameworks: FrameworkDetection[];
  keyDeps: string[];
  declaredDeps: string[];
} {
  const content = fs.readFileSync(filePath, "utf8");
  const lower = content.toLowerCase();
  const base = path.basename(filePath);
  const xmlNoComments = base === "pom.xml" ? content.replace(/<!--[\s\S]*?-->/g, "") : content;
  const pomProjectLevel =
    base === "pom.xml"
      ? xmlNoComments.replace(
          /<(parent|dependencies|dependencyManagement|build|profiles|reporting|distributionManagement|pluginRepositories|repositories|scm)\b[^>]*>[\s\S]*?<\/\1>/gi,
          "",
        )
      : content;
  const artifactMatch =
    base === "pom.xml"
      ? pomProjectLevel.match(/<artifactId>([^<]+)<\/artifactId>/)
      : content.match(/rootProject\.name\s*=\s*["']([^"']+)["']/);
  const name = artifactMatch?.[1]?.trim() || path.basename(path.dirname(filePath));
  const frameworks: FrameworkDetection[] = [];
  const keyDeps: string[] = [];
  const declaredDeps: string[] = [];
  if (base === "pom.xml") {
    const xmlWithoutDepMgmt = xmlNoComments.replace(
      /<dependencyManagement\b[^>]*>[\s\S]*?<\/dependencyManagement>/gi,
      "",
    );
    const depBlockRx = /<dependency\b[^>]*>([\s\S]*?)<\/dependency>/gi;
    let dm: RegExpExecArray | null;
    while ((dm = depBlockRx.exec(xmlWithoutDepMgmt)) !== null) {
      const block = dm[1]!;
      const gid = block.match(/<groupId>([^<]+)<\/groupId>/i)?.[1]?.trim();
      const aid = block.match(/<artifactId>([^<]+)<\/artifactId>/i)?.[1]?.trim();
      if (!gid || !aid) continue;
      if (!/^(?:org\.springframework|org\.apache|org\.junit|org\.mockito|org\.slf4j|ch\.qos|com\.fasterxml|io\.micrometer|io\.opentelemetry|jakarta\.|javax\.|org\.projectlombok)/i.test(gid)) {
        declaredDeps.push(aid);
      }
    }
  } else {
    const gRx = /(?:implementation|api|compileOnly)\s*\(?["']([^"':]+):([^"':]+)(?::[^"']*)?["']\)?/gi;
    let gm: RegExpExecArray | null;
    while ((gm = gRx.exec(content)) !== null) {
      const gid = gm[1]!.trim();
      const aid = gm[2]!.trim();
      if (!/^(?:org\.springframework|org\.apache|org\.junit|org\.mockito|org\.slf4j|ch\.qos|com\.fasterxml|io\.micrometer|io\.opentelemetry|jakarta\.|javax\.|org\.projectlombok)/i.test(gid)) {
        declaredDeps.push(aid);
      }
    }
  }

  const check = (needle: string, fwName: string, facet: FacetName, support: ExtractorSupport) => {
    if (lower.includes(needle)) {
      frameworks.push({ name: fwName, facet, support, source: relManifest });
      keyDeps.push(fwName);
    }
  };

  check("spring-boot-starter-web", "spring-web", "interfaces", "supported");
  check("spring-boot-starter-webflux", "spring-webflux", "interfaces", "supported");
  check("spring-boot-starter-graphql", "spring-graphql", "interfaces", "supported");
  check("graphql-dgs", "netflix-dgs", "interfaces", "supported");
  check("quarkus-smallrye-graphql", "quarkus-graphql", "interfaces", "supported");
  check("graphql-spqr", "graphql-spqr", "interfaces", "supported");
  check("quarkus-rest", "quarkus-rest", "interfaces", "supported");
  check("micronaut-http", "micronaut-http", "interfaces", "supported");
  check("jakarta.ws.rs", "jax-rs", "interfaces", "supported");
  check("spring-cloud-starter-openfeign", "openfeign", "outbound_calls", "supported");
  check("feign-core", "openfeign", "outbound_calls", "supported");
  check("retrofit", "retrofit", "outbound_calls", "supported");
  check("okhttp", "okhttp", "outbound_calls", "partial");
  check("spring-web", "spring-http-client", "outbound_calls", "supported");
  check("grpc-netty", "grpc-java", "interfaces", "partial");
  check("spring-boot-starter-grpc-server", "grpc-java", "interfaces", "partial");
  check("grpc-spring-boot-starter", "grpc-java", "interfaces", "partial");
  check("spring-grpc-spring-boot-starter", "grpc-java", "interfaces", "partial");
  check("grpc-stub", "grpc-java", "outbound_calls", "partial");
  check("spring-boot-starter-grpc-client", "grpc-java", "outbound_calls", "partial");
  check("spring-data-jpa", "spring-data-jpa", "stores", "partial");
  check("spring-data-mongodb", "spring-data-mongodb", "stores", "partial");
  check("mongodb-driver", "mongodb-driver", "stores", "partial");
  check("spring-data-redis", "spring-data-redis", "stores", "partial");
  check("spring-data-elasticsearch", "spring-data-elasticsearch", "stores", "partial");
  check("spring-cloud-azure-starter-data-cosmos", "spring-data-cosmos", "stores", "partial");
  check("azure-cosmos", "azure-cosmos", "stores", "partial");
  check("azure-storage-blob", "azure-storage-blob", "stores", "partial");
  check("software.amazon.awssdk", "aws-sdk-java", "stores", "partial");
  check("postgresql", "postgresql", "stores", "partial");
  check("mysql-connector", "mysql", "stores", "partial");
  check("mssql-jdbc", "sqlserver", "stores", "partial");
  check("flyway", "flyway", "stores", "supported");
  check("liquibase", "liquibase", "stores", "supported");
  check("spring-kafka", "spring-kafka", "messages_published", "partial");
  check("spring-kafka", "spring-kafka", "messages_consumed", "partial");
  check("kafka-clients", "kafka-clients", "messages_published", "partial");
  check("kafka-clients", "kafka-clients", "messages_consumed", "partial");
  check("spring-cloud-stream", "spring-cloud-stream", "messages_published", "partial");
  check("spring-cloud-stream", "spring-cloud-stream", "messages_consumed", "partial");
  check("spring-boot-starter-amqp", "spring-amqp", "messages_published", "partial");
  check("spring-boot-starter-amqp", "spring-amqp", "messages_consumed", "partial");

  return { name, frameworks, keyDeps: [...new Set(keyDeps)].sort(), declaredDeps: [...new Set(declaredDeps)].sort() };
}

function loadCentralPackageVersions(startDir: string): Map<string, string> {
  const map = new Map<string, string>();
  let dir = startDir;
  for (let depth = 0; depth < 6; depth++) {
    const propsPath = path.join(dir, "Directory.Packages.props");
    if (fs.existsSync(propsPath)) {
      try {
        const text = fs.readFileSync(propsPath, "utf8");
        const pvRx = /<PackageVersion\b([^>]*?)(?:\/>|>([\s\S]*?)<\/PackageVersion>)/gi;
        let pm: RegExpExecArray | null;
        while ((pm = pvRx.exec(text)) !== null) {
          const attrs = pm[1] ?? "";
          const body = pm[2] ?? "";
          const inc = attrs.match(/\bInclude\s*=\s*["']([^"']+)["']/i)?.[1];
          const ver =
            attrs.match(/\bVersion\s*=\s*["']([^"']+)["']/i)?.[1] ??
            body.match(/<Version>([^<]+)<\/Version>/i)?.[1]?.trim();
          if (inc && ver) map.set(inc.toLowerCase(), ver);
        }
      } catch {
        // ignore unreadable props
      }
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return map;
}

function parseCsproj(
  filePath: string,
  relManifest: string,
  allFiles: readonly string[] = [],
): {
  name: string;
  frameworks: FrameworkDetection[];
  keyDeps: string[];
  declaredDeps: string[];
} {
  const content = fs.readFileSync(filePath, "utf8");
  const lower = content.toLowerCase();
  const asmMatch = content.match(/<AssemblyName>([^<]+)<\/AssemblyName>/i);
  const name = asmMatch?.[1] ?? path.basename(filePath, ".csproj");
  const frameworks: FrameworkDetection[] = [];
  const keyDeps: string[] = [];
  const declaredDeps: string[] = [];
  const pkgDir = path.dirname(filePath);
  const centralVersions = loadCentralPackageVersions(pkgDir);

  const isMaui = /<usemaui>\s*true\s*<\/usemaui>/i.test(content) || lower.includes("microsoft.maui.controls");
  const isWorkerSdk = lower.includes("microsoft.net.sdk.worker");

  if (isMaui) {
    frameworks.push({ name: "dotnet-maui", facet: "screens", support: "partial", source: relManifest });
    keyDeps.push("dotnet-maui");
    if (lower.includes("microsoft.net.sdk.razor")) {
      frameworks.push({ name: "blazor-hybrid", facet: "screens", support: "partial", source: relManifest });
      keyDeps.push("blazor-hybrid");
    }
  } else if (
    lower.includes("microsoft.net.sdk.web") ||
    /<frameworkreference\b[^>]*include\s*=\s*["']microsoft\.aspnetcore\.app["']/i.test(content)
  ) {
    frameworks.push({ name: "aspnetcore", facet: "interfaces", support: "supported", source: relManifest });
    keyDeps.push("aspnetcore");
  }

  if (isWorkerSdk) {
    frameworks.push({ name: "dotnet-worker", facet: "jobs", support: "partial", source: relManifest });
    keyDeps.push("dotnet-worker");
  }

  const pkgRx = /<PackageReference\b([^>]*?)(?:\/>|>([\s\S]*?)<\/PackageReference>)/gi;
  let m: RegExpExecArray | null;
  while ((m = pkgRx.exec(content)) !== null) {
    const attrs = m[1] ?? "";
    const body = m[2] ?? "";
    const pkg = attrs.match(/\bInclude\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!pkg) continue;
    if (!/^(?:System\.|Microsoft\.|Azure\.|Newtonsoft\.|xunit|NUnit|Moq|coverlet\.|StyleCop\.|SonarAnalyzer\.|Swashbuckle\.|Serilog|AutoMapper|FluentValidation|MediatR|Polly|HotChocolate|GraphQL|Grpc\.|Google\.|Amazon\.)/i.test(pkg)) {
      declaredDeps.push(pkg);
    }
    const ver =
      attrs.match(/\bVersion\s*=\s*["']([^"']+)["']/i)?.[1] ??
      body.match(/<Version>([^<]+)<\/Version>/i)?.[1]?.trim() ??
      centralVersions.get(pkg.toLowerCase());
    const lp = pkg.toLowerCase();
    if (lp.includes("refit")) {
      frameworks.push({ name: "refit", version: ver, facet: "outbound_calls", support: "supported", source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (lp.includes("restsharp") || lp.includes("flurl")) {
      frameworks.push({ name: pkg.toLowerCase(), version: ver, facet: "outbound_calls", support: "supported", source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (lp.includes("microsoft.extensions.http") || lp.includes("microsoft.kiota") || lp.includes("nswag")) {
      frameworks.push({ name: pkg, version: ver, facet: "outbound_calls", support: "supported", source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (lp.startsWith("hotchocolate")) {
      frameworks.push({ name: "hotchocolate", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (lp.startsWith("graphql.server") || lp === "graphql") {
      frameworks.push({ name: "graphql-dotnet", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (lp === "fastendpoints" || lp.startsWith("fastendpoints.")) {
      frameworks.push({ name: "fastendpoints", version: ver, facet: "interfaces", support: "supported", source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (lp.includes("grpc.aspnetcore")) {
      frameworks.push({ name: "grpc-dotnet", version: ver, facet: "interfaces", support: "partial", source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (lp.includes("grpc.net.client")) {
      frameworks.push({ name: "grpc-dotnet", version: ver, facet: "outbound_calls", support: "partial", source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (
      lp.includes("entityframeworkcore") ||
      lp.includes("npgsql") ||
      lp.includes("sqlclient") ||
      lp.includes("dapper") ||
      lp.includes("mysqlconnector") ||
      lp.includes("snowflake.data") ||
      lp.includes("mongodb.driver") ||
      lp.includes("microsoft.azure.cosmos") ||
      lp.includes("microsoft.azure.documentdb") ||
      lp.includes("stackexchange.redis") ||
      lp.includes("azure.storage.blobs") ||
      lp.includes("azure.data.tables") ||
      lp.includes("awssdk.s3") ||
      lp.includes("awssdk.dynamodbv2") ||
      lp.includes("elastic.clients.elasticsearch") ||
      lp === "nest" ||
      lp.includes("opensearch.client") ||
      lp.includes("google.cloud.firestore") ||
      lp.includes("google.cloud.storage")
    ) {
      const support: ExtractorSupport = lp.includes("entityframeworkcore") ? "supported" : "partial";
      frameworks.push({ name: pkg, version: ver, facet: "stores", support, source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (
      lp.includes("masstransit") ||
      lp.includes("confluent.kafka") ||
      lp.includes("azure.messaging.servicebus") ||
      lp.includes("azure.messaging.eventhubs") ||
      lp.includes("rabbitmq.client") ||
      lp.includes("nservicebus") ||
      lp.includes("rebus") ||
      lp.includes("wolverine") ||
      lp.includes("dotnetcore.cap") ||
      lp.includes("awssdk.sqs") ||
      lp.includes("awssdk.simplenotificationservice")
    ) {
      const support: ExtractorSupport =
        lp.includes("confluent.kafka") ||
        lp.includes("masstransit") ||
        lp.includes("azure.messaging.servicebus") ||
        lp.includes("rabbitmq.client") ||
        lp.includes("nservicebus") ||
        lp.includes("dotnetcore.cap")
          ? "supported"
          : "partial";
      frameworks.push({ name: pkg, version: ver, facet: "messages_published", support, source: relManifest });
      frameworks.push({ name: pkg, version: ver, facet: "messages_consumed", support, source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (lp.includes("hangfire") || lp.includes("quartz")) {
      frameworks.push({ name: pkg, version: ver, facet: "jobs", support: "supported", source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    } else if (lp.includes("microsoft.extensions.hosting")) {
      frameworks.push({ name: "dotnet-worker", version: ver, facet: "jobs", support: "partial", source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    }
  }

  // Detect BackgroundService / IHostedService workers in this project's C# sources
  const pkgPrefix = pkgDir + path.sep;
  let hasHostedService = false;
  for (const f of allFiles) {
    if (!f.endsWith(".cs") || !f.startsWith(pkgPrefix)) continue;
    try {
      const cs = fs.readFileSync(f, "utf8");
      if (/\b(?:BackgroundService|IHostedService)\b|\bAddHostedService\s*</.test(cs)) {
        hasHostedService = true;
        break;
      }
    } catch {
      // ignore unreadable file
    }
  }
  if (hasHostedService) {
    frameworks.push({ name: "dotnet-hosted-service", facet: "jobs", support: "partial", source: relManifest });
    keyDeps.push("dotnet-hosted-service");
  }

  // System.Net.Http.HttpClient is built into .NET BCL
  frameworks.push({ name: "dotnet-httpclient", facet: "outbound_calls", support: "supported", source: relManifest });

  return { name, frameworks, keyDeps: [...new Set(keyDeps)].sort(), declaredDeps: [...new Set(declaredDeps)].sort() };
}

function parseCmakeLists(filePath: string, relManifest: string): {
  name: string;
  frameworks: FrameworkDetection[];
  keyDeps: string[];
} {
  const content = fs.readFileSync(filePath, "utf8");
  const lower = content.toLowerCase();
  const projMatch = content.match(/\bproject\s*\(\s*([A-Za-z0-9_.-]+)/i);
  const name = projMatch?.[1] ?? path.basename(path.dirname(filePath));
  const frameworks: FrameworkDetection[] = [];
  const keyDeps: string[] = [];

  if (lower.includes("grpc")) {
    frameworks.push({ name: "grpc-cpp", facet: "interfaces", support: "partial", source: relManifest });
    frameworks.push({ name: "grpc-cpp", facet: "outbound_calls", support: "partial", source: relManifest });
    keyDeps.push("grpc");
  }
  if (lower.includes("protobuf")) keyDeps.push("protobuf");
  if (lower.includes("opentelemetry")) keyDeps.push("opentelemetry-cpp");

  return { name, frameworks, keyDeps: [...new Set(keyDeps)].sort() };
}

function parseGemfile(filePath: string, relManifest: string): {
  name: string;
  frameworks: FrameworkDetection[];
  keyDeps: string[];
} {
  const content = fs.readFileSync(filePath, "utf8");
  const lower = content.toLowerCase();
  const name = path.basename(path.dirname(filePath));
  const frameworks: FrameworkDetection[] = [];
  const keyDeps: string[] = [];

  const checkGem = (gem: string, facet: FacetName, support: ExtractorSupport) => {
    if (new RegExp(`\\bgem\\s+['"]${gem}['"]`, "i").test(lower)) {
      frameworks.push({ name: gem, facet, support, source: relManifest });
      keyDeps.push(gem);
    }
  };

  checkGem("sinatra", "interfaces", "partial");
  checkGem("rails", "interfaces", "partial");
  checkGem("grape", "interfaces", "partial");
  checkGem("faraday", "outbound_calls", "partial");
  checkGem("httparty", "outbound_calls", "partial");
  checkGem("sidekiq", "jobs", "partial");
  checkGem("activerecord", "stores", "partial");
  checkGem("pg", "stores", "partial");
  checkGem("redis", "stores", "partial");

  return { name, frameworks, keyDeps: [...new Set(keyDeps)].sort() };
}

function parseComposerJson(filePath: string, relManifest: string): {
  name: string;
  frameworks: FrameworkDetection[];
  keyDeps: string[];
} {
  let raw: { name?: string; require?: Record<string, string> } = {};
  try {
    raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as { name?: string; require?: Record<string, string> };
  } catch {
    // ignore malformed json
  }
  const deps = raw.require ?? {};
  const name = raw.name ?? path.basename(path.dirname(filePath));
  const frameworks: FrameworkDetection[] = [];
  const keyDeps: string[] = [];

  const checkPkg = (pkg: string, fwName: string, facet: FacetName, support: ExtractorSupport) => {
    if (pkg in deps) {
      const ver = deps[pkg];
      frameworks.push({ name: fwName, version: ver, facet, support, source: relManifest });
      keyDeps.push(ver ? `${pkg}@${ver}` : pkg);
    }
  };

  checkPkg("slim/slim", "slim", "interfaces", "partial");
  checkPkg("laravel/framework", "laravel", "interfaces", "partial");
  checkPkg("symfony/framework-bundle", "symfony", "interfaces", "partial");
  checkPkg("guzzlehttp/guzzle", "guzzle", "outbound_calls", "partial");
  checkPkg("doctrine/orm", "doctrine", "stores", "partial");

  return { name, frameworks, keyDeps: [...new Set(keyDeps)].sort() };
}

function parseMixExs(filePath: string, relManifest: string): {
  name: string;
  frameworks: FrameworkDetection[];
  keyDeps: string[];
} {
  const content = fs.readFileSync(filePath, "utf8");
  const appMatch = content.match(/\bapp\s*:\s*:([a-zA-Z0-9_]+)/);
  const name = appMatch?.[1] ?? path.basename(path.dirname(filePath));
  const frameworks: FrameworkDetection[] = [];
  const keyDeps: string[] = [];

  const checkDep = (dep: string, fwName: string, facet: FacetName, support: ExtractorSupport) => {
    if (new RegExp(`\\{:${dep}\\b`).test(content)) {
      frameworks.push({ name: fwName, facet, support, source: relManifest });
      keyDeps.push(dep);
    }
  };

  checkDep("phoenix", "phoenix", "interfaces", "partial");
  checkDep("phoenix_live_view", "phoenix-liveview", "screens", "partial");
  checkDep("plug", "plug", "interfaces", "partial");
  checkDep("ecto", "ecto", "stores", "partial");
  checkDep("ecto_sql", "ecto", "stores", "partial");
  checkDep("req", "req", "outbound_calls", "partial");
  checkDep("tesla", "tesla", "outbound_calls", "partial");
  checkDep("finch", "finch", "outbound_calls", "partial");
  checkDep("oban", "oban", "jobs", "partial");

  return { name, frameworks, keyDeps: [...new Set(keyDeps)].sort() };
}

function parseSfdxProject(filePath: string, relManifest: string, fallbackName: string): {
  name: string;
  frameworks: FrameworkDetection[];
  keyDeps: string[];
} {
  let name = fallbackName;
  let apiVersion: string | undefined;
  const keyDeps: string[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    if (typeof raw.name === "string" && raw.name.trim()) name = raw.name.trim();
    if (typeof raw.sourceApiVersion === "string" && raw.sourceApiVersion.trim()) {
      apiVersion = raw.sourceApiVersion.trim();
      keyDeps.push(`salesforce-api@${apiVersion}`);
    }
  } catch {
    // ignore malformed json
  }
  const frameworks: FrameworkDetection[] = [
    { name: "salesforce-apex-rest", version: apiVersion, facet: "interfaces", support: "supported", source: relManifest },
    { name: "salesforce-callout", version: apiVersion, facet: "outbound_calls", support: "supported", source: relManifest },
    { name: "salesforce-platform-events", version: apiVersion, facet: "messages_published", support: "supported", source: relManifest },
    { name: "salesforce-platform-events", version: apiVersion, facet: "messages_consumed", support: "supported", source: relManifest },
    { name: "salesforce-apex-jobs", version: apiVersion, facet: "jobs", support: "supported", source: relManifest },
  ];
  return { name, frameworks, keyDeps };
}

export function detectPackageRoots(
  repoDir: string,
  allFiles: readonly string[],
  repoName: string,
  submodules: readonly SubmodulePin[] = [],
): PackageRoot[] {
  const roots: PackageRoot[] = [];
  const seenDirs = new Set<string>();

  for (const absFile of allFiles) {
    const base = path.basename(absFile);
    const isCsproj = base.endsWith(".csproj");
    const isJava = base === "pom.xml" || base === "build.gradle" || base === "build.gradle.kts";
    const isSfdx = base === "sfdx-project.json";
    const isRequirements = base === "requirements.txt";
    const isCmake = base === "CMakeLists.txt";
    const isGemfile = base === "Gemfile";
    const isComposer = base === "composer.json";
    const isMix = base === "mix.exs";
    if (
      base !== "go.mod" &&
      base !== "pyproject.toml" &&
      base !== "package.json" &&
      base !== "Cargo.toml" &&
      !isJava &&
      !isCsproj &&
      !isSfdx &&
      !isRequirements &&
      !isCmake &&
      !isGemfile &&
      !isComposer &&
      !isMix
    ) {
      continue;
    }

    const dir = path.dirname(absFile);
    const relDir = path.relative(repoDir, dir) || ".";
    const relManifest = path.relative(repoDir, absFile);

    // Avoid duplicate root entry if a directory somehow has multiple manifests
    if (seenDirs.has(relDir)) continue;
    // In SFDX repos, a root package.json is typically dev tooling (prettier/eslint/sf CLI); defer to sfdx-project.json
    if (base === "package.json" && fs.existsSync(path.join(dir, "sfdx-project.json"))) continue;
    // Defer requirements.txt when pyproject.toml exists in the same directory
    if (isRequirements && fs.existsSync(path.join(dir, "pyproject.toml"))) continue;

    const sm = resolveSubmodule(relDir, submodules);
    const owningRepo = sm ? sm.name : repoName;
    const caps = emptyCapabilities();
    let pkg: PackageRoot;

    if (base === "Cargo.toml") {
      const parsed = parseCargoToml(absFile, relManifest);
      if (parsed.isVirtualWorkspace) continue;
      seenDirs.add(relDir);
      for (const fw of parsed.frameworks) {
        caps[fw.facet] = upgradeSupport(caps[fw.facet], fw.support);
      }
      pkg = {
        path: relDir,
        name: parsed.name!,
        language: "rust",
        manifest: relManifest,
        ...(sm ? { submodule_path: sm.path } : {}),
        repo_name: owningRepo,
        workspace_dependencies: parsed.workspaceDeps,
        frameworks: parsed.frameworks,
        capabilities: caps,
        key_dependencies: parsed.keyDeps,
      };
    } else if (base === "go.mod") {
      seenDirs.add(relDir);
      const parsed = parseGoMod(absFile, relManifest);
      for (const fw of parsed.frameworks) {
        caps[fw.facet] = upgradeSupport(caps[fw.facet], fw.support);
      }
      pkg = {
        path: relDir,
        name: parsed.name,
        language: "go",
        manifest: relManifest,
        ...(sm ? { submodule_path: sm.path } : {}),
        repo_name: owningRepo,
        frameworks: parsed.frameworks,
        capabilities: caps,
        key_dependencies: parsed.keyDeps,
        ...(parsed.declaredDeps.length > 0 ? { declared_dependencies: parsed.declaredDeps } : {}),
      };
    } else if (base === "pyproject.toml" || isRequirements) {
      seenDirs.add(relDir);
      const parsed = isRequirements ? parseRequirementsTxt(absFile, relManifest) : parsePyproject(absFile, relManifest);
      for (const fw of parsed.frameworks) {
        caps[fw.facet] = upgradeSupport(caps[fw.facet], fw.support);
      }
      pkg = {
        path: relDir,
        name: parsed.name,
        language: "python",
        manifest: relManifest,
        ...(sm ? { submodule_path: sm.path } : {}),
        repo_name: owningRepo,
        frameworks: parsed.frameworks,
        capabilities: caps,
        key_dependencies: parsed.keyDeps,
      };
    } else if (isJava) {
      seenDirs.add(relDir);
      const parsed = parseJavaManifest(absFile, relManifest);
      for (const fw of parsed.frameworks) {
        caps[fw.facet] = upgradeSupport(caps[fw.facet], fw.support);
      }
      pkg = {
        path: relDir,
        name: parsed.name,
        language: "java",
        manifest: relManifest,
        ...(sm ? { submodule_path: sm.path } : {}),
        repo_name: owningRepo,
        frameworks: parsed.frameworks,
        capabilities: caps,
        key_dependencies: parsed.keyDeps,
        ...(parsed.declaredDeps.length > 0 ? { declared_dependencies: parsed.declaredDeps } : {}),
      };
    } else if (isCsproj) {
      seenDirs.add(relDir);
      const parsed = parseCsproj(absFile, relManifest, allFiles);
      for (const fw of parsed.frameworks) {
        caps[fw.facet] = upgradeSupport(caps[fw.facet], fw.support);
      }
      pkg = {
        path: relDir,
        name: parsed.name,
        language: "csharp",
        manifest: relManifest,
        ...(sm ? { submodule_path: sm.path } : {}),
        repo_name: owningRepo,
        frameworks: parsed.frameworks,
        capabilities: caps,
        key_dependencies: parsed.keyDeps,
        ...(parsed.declaredDeps.length > 0 ? { declared_dependencies: parsed.declaredDeps } : {}),
      };
    } else if (isSfdx) {
      seenDirs.add(relDir);
      const fallbackName = relDir === "." ? owningRepo : path.basename(dir);
      const parsed = parseSfdxProject(absFile, relManifest, fallbackName);
      for (const fw of parsed.frameworks) {
        caps[fw.facet] = upgradeSupport(caps[fw.facet], fw.support);
      }
      pkg = {
        path: relDir,
        name: parsed.name,
        language: "apex",
        manifest: relManifest,
        ...(sm ? { submodule_path: sm.path } : {}),
        repo_name: owningRepo,
        frameworks: parsed.frameworks,
        capabilities: caps,
        key_dependencies: parsed.keyDeps,
      };
    } else if (isCmake || isGemfile || isComposer || isMix) {
      seenDirs.add(relDir);
      const parsed = isCmake
        ? parseCmakeLists(absFile, relManifest)
        : isGemfile
          ? parseGemfile(absFile, relManifest)
          : isComposer
            ? parseComposerJson(absFile, relManifest)
            : parseMixExs(absFile, relManifest);
      for (const fw of parsed.frameworks) {
        caps[fw.facet] = upgradeSupport(caps[fw.facet], fw.support);
      }
      pkg = {
        path: relDir,
        name: parsed.name,
        language: "unknown",
        manifest: relManifest,
        ...(sm ? { submodule_path: sm.path } : {}),
        repo_name: owningRepo,
        frameworks: parsed.frameworks,
        capabilities: caps,
        key_dependencies: parsed.keyDeps,
      };
    } else {
      seenDirs.add(relDir);
      const parsed = parsePackageJson(absFile, relManifest);
      for (const fw of parsed.frameworks) {
        caps[fw.facet] = upgradeSupport(caps[fw.facet], fw.support);
      }
      pkg = {
        path: relDir,
        name: parsed.name,
        language: parsed.language,
        manifest: relManifest,
        ...(sm ? { submodule_path: sm.path } : {}),
        repo_name: owningRepo,
        frameworks: parsed.frameworks,
        capabilities: caps,
        key_dependencies: parsed.keyDeps,
        ...(parsed.declaredDeps.length > 0 ? { declared_dependencies: parsed.declaredDeps } : {}),
      };
    }

    roots.push({
      ...pkg,
      frameworks: dedupeFrameworks(pkg.frameworks),
      key_dependencies: [...new Set(pkg.key_dependencies)].sort(),
    });
  }

  // Detect Terraform / Terragrunt infrastructure package roots (for pure IaC repos and dedicated infra dirs).
  const TF_TEST_DIR_RX = /(?:^|\/)(?:tests?|__tests__|fixtures?|mocks?|examples?)\//i;
  const tfFilesByDir = new Map<string, string[]>();
  for (const absFile of allFiles) {
    const rel = path.relative(repoDir, absFile).replace(/\\/g, "/");
    if (TF_TEST_DIR_RX.test(rel)) continue;
    const lower = absFile.toLowerCase();
    const base = path.basename(lower);
    if (lower.endsWith(".tf") || lower.endsWith(".tf.json") || base === "terragrunt.hcl") {
      const relDir = path.relative(repoDir, path.dirname(absFile)).replace(/\\/g, "/") || ".";
      const list = tfFilesByDir.get(relDir) ?? [];
      list.push(absFile);
      tfFilesByDir.set(relDir, list);
    }
  }

  if (tfFilesByDir.size > 0) {
    const sortedTfDirs = [...tfFilesByDir.keys()].sort((a, b) => {
      const depthA = a === "." ? 0 : a.split("/").length;
      const depthB = b === "." ? 0 : b.split("/").length;
      return depthA - depthB || a.localeCompare(b);
    });
    const acceptedTfRoots: string[] = [];

    for (const relDir of sortedTfDirs) {
      // Skip if this directory already has a non-Terraform manifest
      if (seenDirs.has(relDir)) continue;
      // Skip if already inside a non-root non-Terraform package (e.g. a service's internal scripts)
      const coveredByNonRootPkg = roots.some(
        (r) => r.path !== "." && (relDir === r.path || relDir.startsWith(r.path + "/")),
      );
      if (coveredByNonRootPkg) continue;
      // Collapse nested child modules (e.g. modules/cosmos) under an already-registered ancestor Terraform root
      const coveredByAncestorTf = acceptedTfRoots.some(
        (parent) => parent === "." || relDir.startsWith(parent + "/"),
      );
      if (coveredByAncestorTf) continue;

      acceptedTfRoots.push(relDir);
      seenDirs.add(relDir);

      // Collect all .tf / .tf.json files under this Terraform root (including child modules) to discover providers
      const rootPrefix = relDir === "." ? "" : `${relDir}/`;
      const ownedTfFiles: string[] = [];
      for (const [d, files] of tfFilesByDir.entries()) {
        if (relDir === "." || d === relDir || d.startsWith(rootPrefix)) {
          ownedTfFiles.push(...files);
        }
      }
      const directFiles = tfFilesByDir.get(relDir) ?? ownedTfFiles;
      const pickManifest = (): string => {
        const preferred = ["versions.tf", "terraform.tf", "providers.tf", "main.tf", "terragrunt.hcl"];
        for (const pref of preferred) {
          const hit = directFiles.find((f) => path.basename(f).toLowerCase() === pref);
          if (hit) return path.relative(repoDir, hit);
        }
        return path.relative(repoDir, directFiles[0]!);
      };

      const relManifest = pickManifest();
      const providers = extractTerraformProviders(ownedTfFiles);
      const frameworks: FrameworkDetection[] = [
        { name: "terraform", facet: "stores", support: "supported", source: relManifest },
        { name: "terraform", facet: "messages_published", support: "supported", source: relManifest },
        { name: "terraform", facet: "messages_consumed", support: "supported", source: relManifest },
        { name: "terraform", facet: "jobs", support: "supported", source: relManifest },
      ];
      const keyDeps: string[] = ["terraform"];
      for (const p of providers) {
        const fwName = `terraform-provider-${p}`;
        frameworks.push({ name: fwName, facet: "stores", support: "supported", source: relManifest });
        keyDeps.push(fwName);
      }

      const caps = emptyCapabilities();
      for (const fw of frameworks) {
        caps[fw.facet] = upgradeSupport(caps[fw.facet], fw.support);
      }
      const sm = resolveSubmodule(relDir, submodules);
      const owningRepo = sm ? sm.name : repoName;
      const pkgName = relDir === "." ? owningRepo : path.basename(relDir);

      roots.push({
        path: relDir,
        name: pkgName,
        language: "terraform",
        manifest: relManifest,
        ...(sm ? { submodule_path: sm.path } : {}),
        repo_name: owningRepo,
        frameworks: dedupeFrameworks(frameworks),
        capabilities: caps,
        key_dependencies: [...new Set(keyDeps)].sort(),
      });
    }
  }

  return roots.sort((a, b) => a.path.localeCompare(b.path));
}

export function resolvePackageRoot(relFile: string, packageRoots: readonly PackageRoot[]): string {
  // Longest matching prefix wins (excluding "." unless nothing else matches)
  let best = ".";
  for (const root of packageRoots) {
    if (root.path === ".") continue;
    if (relFile === root.path || relFile.startsWith(root.path + "/") || relFile.startsWith(root.path + path.sep)) {
      if (root.path.length > best.length || best === ".") {
        best = root.path;
      }
    }
  }
  return best;
}
