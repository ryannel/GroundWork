import fs from "node:fs";
import path from "node:path";
import type { PackageRoot, SurfaceRecord } from "@groundwork/schema";
import { resolvePackageRoot } from "./package-roots.js";

function isTestFile(relFile: string): boolean {
  const lower = relFile.toLowerCase();
  return (
    lower.endsWith("_test.go") ||
    lower.endsWith("_test.py") ||
    lower.includes(".test.") ||
    lower.includes(".spec.") ||
    lower.endsWith("test.java") ||
    lower.endsWith("tests.java") ||
    lower.endsWith("test.kt") ||
    lower.endsWith("tests.cs") ||
    lower.startsWith("test/") ||
    lower.includes("/test/") ||
    lower.startsWith("src/test/") ||
    lower.includes("/src/test/") ||
    lower.startsWith("tests/") ||
    lower.includes("/tests/") ||
    lower.includes(".tests/") ||
    lower.includes("/__tests__/") ||
    lower.startsWith("testdata/") ||
    lower.includes("/testdata/") ||
    lower.startsWith("mocks/") ||
    lower.includes("/mocks/") ||
    path.basename(lower).startsWith("test_")
  );
}

/** Normalize URLs/templates into a clean route path like `/meetings/{id}/tasks`. */
function normalizeRouteTarget(raw: string): string | undefined {
  let s = raw.trim().replace(/^["'`]|["'`]$/g, "");
  if (!s) return undefined;
  // Strip scheme+host or leading template base URL (e.g. `${BASE_URL}/meetings/${id}`)
  s = s.replace(/^https?:\/\/[^/]+/i, "");
  s = s.replace(/^\$\{[^}]+\}/, "");
  s = s.replace(/^\{[^}]+\}(?=\/)/, "");
  // Strip query string
  const qIdx = s.indexOf("?");
  if (qIdx >= 0) s = s.slice(0, qIdx);
  // Normalize JS `${id}` -> `{id}`, Go `%s`/`%d`/`%v` -> `{param}`
  s = s.replace(/\$\{([^}]+)\}/g, (_m, expr: string) => {
    const cleaned = expr.split(".").pop()?.replace(/[^a-zA-Z0-9_]/g, "") || "param";
    return `{${cleaned}}`;
  });
  s = s.replace(/%[sdvf]/g, "{param}");
  if (!s.startsWith("/")) return undefined;
  return s.replace(/\/+/g, "/");
}

function joinPaths(prefix: string, sub: string): string {
  const p = prefix.replace(/\/+$/, "");
  const s = sub.startsWith("/") ? sub : `/${sub}`;
  const combined = `${p}${s}`.replace(/\/+/g, "/");
  return combined.startsWith("/") ? combined : `/${combined}`;
}

// ── 1. Go ────────────────────────────────────────────────────────────────────

const GO_HTTP_METHOD_MAP: Record<string, string> = {
  "http.MethodGet": "GET",
  "http.MethodPost": "POST",
  "http.MethodPut": "PUT",
  "http.MethodPatch": "PATCH",
  "http.MethodDelete": "DELETE",
  "http.MethodHead": "HEAD",
  "http.MethodOptions": "OPTIONS",
};

function extractGoSurfaces(absFile: string, relFile: string, pkgRoot: string): SurfaceRecord[] {
  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];

  const go122Mux = /\.(?:HandleFunc|Handle)\(\s*"(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+([^"]+)"/i;
  const classicMux = /\.(?:HandleFunc|Handle)\(\s*"(\/[^"]*)"/;
  const routerMethod = /\b[a-zA-Z_][a-zA-Z0-9_]*\.(Get|Post|Put|Patch|Delete|GET|POST|PUT|PATCH|DELETE)\(\s*"(\/[^"]*)"/;
  const outboundHttp = /http\.NewRequest(?:WithContext)?\(\s*(?:[^,]+,\s*)?(http\.Method[A-Za-z]+|"([A-Z]+)")\s*,\s*([^,)]+)/;
  const goDirectHttp = /\bhttp\.(Get|Post|Head)\(\s*([^,)]+)/;
  const restyCall = /\.\s*(Get|Post|Put|Patch|Delete)\(\s*"([^"]+)"/;
  const pubsubTopic = /\.Topic\(\s*"([^"]+)"\s*\)/;
  const pubsubSub = /\.Subscription\(\s*"([^"]+)"\s*\)/;
  const humaOpStart = /huma\.Operation\s*\{/;
  const humaShorthand = /\bhuma\.(Get|Post|Put|Patch|Delete)\(\s*[^,]+,\s*"(\/[^"]*)"/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("//")) continue;

    if (humaOpStart.test(line)) {
      let method: string | undefined;
      let routePath: string | undefined;
      let operationId: string | undefined;
      let endLine = i;
      for (let j = i; j < Math.min(i + 25, lines.length); j++) {
        const l = lines[j]!;
        const mMethod = l.match(/\bMethod:\s*(http\.Method[A-Za-z]+|"([A-Z]+)")/);
        if (mMethod) method = mMethod[2] ?? GO_HTTP_METHOD_MAP[mMethod[1]!];
        const mPath = l.match(/\bPath:\s*"([^"]+)"/);
        if (mPath) routePath = mPath[1];
        const mOpId = l.match(/\bOperationID:\s*"([^"]+)"/);
        if (mOpId) operationId = mOpId[1];
        if (j > i && l.includes("}")) {
          endLine = j;
          break;
        }
      }
      if (method && routePath) {
        surfaces.push({
          surface_id: `route:${method}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "go-huma",
          file: relFile,
          lines: [i + 1, endLine + 1],
          ...(operationId ? { symbol: operationId } : {}),
          details: { method, path: routePath, ...(operationId ? { operation_id: operationId } : {}) },
        });
      }
      continue;
    }

    const mHumaShort = line.match(humaShorthand);
    if (mHumaShort) {
      const method = mHumaShort[1]!.toUpperCase();
      const routePath = mHumaShort[2]!;
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-huma",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, path: routePath },
      });
      continue;
    }

    const extractGoHandlerSymbol = (l: string): string | undefined => {
      const mSym = l.match(/,\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*\)\s*$/);
      return mSym?.[1];
    };

    const m122 = line.match(go122Mux);
    if (m122) {
      const method = m122[1]!.toUpperCase();
      const routePath = m122[2]!;
      const sym = extractGoHandlerSymbol(line);
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-http",
        file: relFile,
        lines: [i + 1, i + 1],
        ...(sym ? { symbol: sym } : {}),
        details: { method, path: routePath },
      });
      continue;
    }

    const mRouter = line.match(routerMethod);
    if (mRouter) {
      const method = mRouter[1]!.toUpperCase();
      const routePath = mRouter[2]!;
      const sym = extractGoHandlerSymbol(line);
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-router",
        file: relFile,
        lines: [i + 1, i + 1],
        ...(sym ? { symbol: sym } : {}),
        details: { method, path: routePath },
      });
      continue;
    }

    const mClassic = line.match(classicMux);
    if (mClassic) {
      const routePath = mClassic[1]!;
      const sym = extractGoHandlerSymbol(line);
      surfaces.push({
        surface_id: `route:ANY:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-http",
        file: relFile,
        lines: [i + 1, i + 1],
        ...(sym ? { symbol: sym } : {}),
        details: { method: "ANY", path: routePath },
      });
    }

    const mGoWs = line.match(/\b(?:websocket\.Accept|upgrader\.Upgrade)\s*\(/);
    if (mGoWs) {
      surfaces.push({
        surface_id: `ws:${relFile}#L${i + 1}`,
        kind: "ws_channel",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-websocket",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: relFile },
      });
    }

    const mGoCron = line.match(/\.(?:AddFunc|AddJob)\(\s*["']([^"']+)["']/);
    if (mGoCron) {
      surfaces.push({
        surface_id: `job:cron:${mGoCron[1]!}@${relFile}#L${i + 1}`,
        kind: "job",
        facet: "jobs",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-cron",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { cron: mGoCron[1]! },
      });
    }

    const mTopic = line.match(pubsubTopic);
    if (mTopic) {
      surfaces.push({
        surface_id: `topic:${mTopic[1]!}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-pubsub",
        file: relFile,
        lines: [i + 1, i + 1],
      });
    }

    const mSub = line.match(pubsubSub);
    if (mSub) {
      surfaces.push({
        surface_id: `subscription:${mSub[1]!}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-pubsub",
        file: relFile,
        lines: [i + 1, i + 1],
      });
    }

    // Watermill / Kafka Go pub/sub
    const mWmPub = line.match(/\b(?:publisher|pub)\.Publish\(\s*"([^"]+)"/);
    if (mWmPub) {
      surfaces.push({
        surface_id: `topic:${mWmPub[1]!}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-watermill",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mWmPub[1]! },
      });
    }
    const mWmSub = line.match(/\.Add(?:NoPublisher)?Handler\(\s*"[^"]+"\s*,\s*"([^"]+)"/) ??
      line.match(/\b(?:subscriber|sub)\.Subscribe\(\s*[^,]+,\s*"([^"]+)"/);
    if (mWmSub) {
      surfaces.push({
        surface_id: `subscription:${mWmSub[1]!}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-watermill",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mWmSub[1]! },
      });
    }

    // Multiline http.NewRequestWithContext / http.NewRequest / retryablehttp.NewRequest
    if (/(?:http|retryablehttp)\.NewRequest(?:WithContext)?\(\s*$/.test(trimmed)) {
      const joined = lines.slice(i, Math.min(i + 5, lines.length)).join(" ");
      const mMultiReq = joined.match(outboundHttp) ?? joined.match(/retryablehttp\.NewRequest(?:WithContext)?\(\s*(?:[^,]+,\s*)?(?:(http\.Method[A-Za-z]+)|"([A-Z]+)")\s*,\s*([^,\n)]+)/);
      if (mMultiReq) {
        const rawMethod = mMultiReq[1]!;
        const method = GO_HTTP_METHOD_MAP[rawMethod] ?? mMultiReq[2] ?? "ANY";
        const normPath = normalizeRouteTarget(mMultiReq[3]!);
        surfaces.push({
          surface_id: normPath ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}` : `outbound:go-http:${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "go-http-client",
          file: relFile,
          lines: [i + 1, Math.min(i + 5, lines.length)],
          details: { method, ...(normPath ? { path: normPath } : { dynamic: true }) },
        });
      }
    }

    // Single-line retryablehttp.NewRequest / httputil.NewSingleHostReverseProxy
    const mRetry = line.match(/retryablehttp\.(?:NewRequest(?:WithContext)?\(\s*(?:[^,]+,\s*)?(?:(http\.Method[A-Za-z]+)|"([A-Z]+)")\s*,\s*([^,\n)]+)|(Get|Post|Head)\(\s*([^,\n)]+))/);
    if (mRetry) {
      const method = (mRetry[4] ?? mRetry[2] ?? GO_HTTP_METHOD_MAP[mRetry[1]!] ?? "ANY").toUpperCase();
      const urlArg = (mRetry[5] ?? mRetry[3] ?? "").trim();
      const resolvedPath = normalizeRouteTarget(urlArg);
      surfaces.push({
        surface_id: resolvedPath ? `outbound:${method}:${resolvedPath}@${relFile}#L${i + 1}` : `outbound:go-retryablehttp:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-http-client",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, ...(resolvedPath ? { path: resolvedPath } : { dynamic: true }) },
      });
    } else if (/httputil\.NewSingleHostReverseProxy\(/.test(line)) {
      surfaces.push({
        surface_id: `outbound:go-reverse-proxy:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-reverse-proxy",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method: "ANY", dynamic: true },
      });
    }

    // Go data stores: go-redis, Azure Blob Storage, pgxpool, database/sql, MongoDB
    if (/\bredis\.New(?:Client|ClusterClient|UniversalClient|FailoverClient)\(/.test(line)) {
      surfaces.push({
        surface_id: `table:redis`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-redis",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: "redis", store_kind: "redis" },
      });
    } else if (/\bazblob\.NewClient(?:WithSharedKeyCredential|FromConnectionString|WithNoCredential)?\(/.test(line)) {
      surfaces.push({
        surface_id: `table:azure-blob-storage`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-azblob",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: "azure-blob-storage", store_kind: "blob" },
      });
    } else if (/\b(?:pgxpool\.New(?:WithConfig)?|sql\.Open|sqlx\.Connect|mongo\.Connect)\(/.test(line)) {
      const storeKind = line.includes("mongo.") ? "mongodb" : line.includes("pgx") ? "postgres" : "sql";
      surfaces.push({
        surface_id: `table:${storeKind}-db`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: `go-${storeKind}`,
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: `${storeKind}-db`, store_kind: storeKind },
      });
    }

    const mOut = line.match(outboundHttp);
    if (mOut) {
      const method = mOut[2] ?? GO_HTTP_METHOD_MAP[mOut[1]!] ?? "ANY";
      const urlArg = mOut[3]!.trim();
      let resolvedPath = normalizeRouteTarget(urlArg);
      // Look up to 16 lines above for `operationPath := fmt.Sprintf("/...")` (oapi-codegen & standard Go clients)
      if (!resolvedPath) {
        for (let k = Math.max(0, i - 16); k < i; k++) {
          const prev = lines[k]!;
          const mOp = prev.match(/(?:operationPath|path|endpoint|url)\s*:?=\s*(?:fmt\.Sprintf\(\s*)?"([^"]+)"/);
          if (mOp) {
            resolvedPath = normalizeRouteTarget(mOp[1]!);
            if (resolvedPath) break;
          }
        }
      }
      surfaces.push({
        surface_id: resolvedPath
          ? `outbound:${method}:${resolvedPath}@${relFile}#L${i + 1}`
          : `outbound:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-http-client",
        file: relFile,
        lines: [i + 1, i + 1],
        details: {
          method,
          ...(resolvedPath ? { path: resolvedPath } : { dynamic: true }),
        },
      });
      continue;
    }

    const mGoDirect = line.match(goDirectHttp);
    if (mGoDirect) {
      const method = mGoDirect[1]!.toUpperCase();
      const resolvedPath = normalizeRouteTarget(mGoDirect[2]!);
      surfaces.push({
        surface_id: resolvedPath
          ? `outbound:${method}:${resolvedPath}@${relFile}#L${i + 1}`
          : `outbound:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-http-client",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, ...(resolvedPath ? { path: resolvedPath } : { dynamic: true }) },
      });
    } else if (content.includes("resty") && restyCall.test(line) && !mRouter) {
      const mResty = line.match(restyCall);
      if (mResty) {
        const method = mResty[1]!.toUpperCase();
        const resolvedPath = normalizeRouteTarget(mResty[2]!);
        surfaces.push({
          surface_id: resolvedPath
            ? `outbound:${method}:${resolvedPath}@${relFile}#L${i + 1}`
            : `outbound:${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "go-resty",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { method, ...(resolvedPath ? { path: resolvedPath } : { dynamic: true }) },
        });
      }
    }
  }

  return surfaces;
}

// ── 2. Python ────────────────────────────────────────────────────────────────

function extractPythonSurfaces(absFile: string, relFile: string, pkgRoot: string): SurfaceRecord[] {
  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];

  const prefixMatch = content.match(/APIRouter\([^)]*prefix\s*=\s*["']([^"']+)["']/);
  const routerPrefix = prefixMatch?.[1]?.replace(/\/$/, "") ?? "";

  const fastApiDecorator = /^\s*@[a-zA-Z_][a-zA-Z0-9_]*\.(get|post|put|patch|delete|websocket)\(\s*["']([^"']+)["']/i;
  const fastApiMultiStart = /^\s*@[a-zA-Z_][a-zA-Z0-9_]*\.(get|post|put|patch|delete|websocket)\(\s*$/i;
  const flaskDecorator = /^\s*@[a-zA-Z_][a-zA-Z0-9_]*\.route\(\s*["']([^"']+)["']([^)]*)\)/;
  const outboundPy = /\b(?:httpx|requests|client|session|aiohttp)\.(get|post|put|patch|delete)\(\s*([^,)]+)/i;
  const urllibCall = /\burllib\.request\.urlopen\(\s*([^,)]+)/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith("#")) continue;

    let mDec = line.match(fastApiDecorator);
    if (!mDec && fastApiMultiStart.test(line)) {
      const joined = lines.slice(i, Math.min(i + 5, lines.length)).join(" ");
      mDec = joined.match(/@[a-zA-Z_][a-zA-Z0-9_]*\.(get|post|put|patch|delete|websocket)\(\s*(?:path\s*=\s*)?["']([^"']+)["']/i);
    }
    if (mDec) {
      const verb = mDec[1]!.toLowerCase();
      const rawPath = mDec[2]!;
      const fullPath = routerPrefix && !rawPath.startsWith(routerPrefix) ? `${routerPrefix}${rawPath}` : rawPath;
      let symbol: string | undefined;
      for (let j = i + 1; j < Math.min(i + 5, lines.length); j++) {
        const defMatch = lines[j]!.match(/^\s*(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
        if (defMatch) {
          symbol = defMatch[1];
          break;
        }
      }
      if (verb === "websocket") {
        surfaces.push({
          surface_id: `ws:${fullPath}`,
          kind: "ws_channel",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "fastapi",
          file: relFile,
          lines: [i + 1, i + 1],
          ...(symbol ? { symbol } : {}),
          details: { path: fullPath },
        });
      } else {
        const method = verb.toUpperCase();
        surfaces.push({
          surface_id: `route:${method}:${fullPath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "fastapi",
          file: relFile,
          lines: [i + 1, i + 1],
          ...(symbol ? { symbol } : {}),
          details: { method, path: fullPath },
        });
      }
      continue;
    }

    const mFlask = line.match(flaskDecorator);
    if (mFlask) {
      const routePath = mFlask[1]!;
      const methodsMatch = mFlask[2]?.match(/methods\s*=\s*\[([^\]]+)\]/i);
      const methods = methodsMatch
        ? methodsMatch[1]!.split(",").map((x) => x.replace(/["'\s]/g, "").toUpperCase()).filter(Boolean)
        : ["GET"];
      for (const method of methods) {
        surfaces.push({
          surface_id: `route:${method}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "flask",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { method, path: routePath },
        });
      }
      continue;
    }

    const mOut = line.match(outboundPy);
    if (mOut) {
      const method = mOut[1]!.toUpperCase();
      const rawUrl = mOut[2]!.replace(/^f(?=["'])/, "");
      const resolvedPath = normalizeRouteTarget(rawUrl);
      surfaces.push({
        surface_id: resolvedPath
          ? `outbound:${method}:${resolvedPath}@${relFile}#L${i + 1}`
          : `outbound:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "python-http-client",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, ...(resolvedPath ? { path: resolvedPath } : { dynamic: true }) },
      });
    }
  }

  return surfaces;
}

// ── 3. TypeScript / JavaScript (including OpenAPI / Orval codegen tracing!) ──

interface GeneratedClientOp {
  readonly fnName: string;
  readonly method: string;
  readonly path: string;
  readonly file: string;
  readonly line: number;
  readonly pkgRoot: string;
}

function extractOrvalGeneratedClientOps(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): GeneratedClientOp[] {
  const content = fs.readFileSync(absFile, "utf8");
  if (!content.includes("Generated by orval") && !content.includes("export const get") && !content.includes("customFetch")) {
    return [];
  }

  // 1. Collect URL helper functions: `export const getCreateAIThreadUrl = (...) => { ... return `/ai/threads` }`
  const urlByHelper = new Map<string, string>();
  const urlFnRx = /export\s+const\s+(get[A-Za-z0-9_]+Url)\s*=\s*\([^)]*\)\s*=>\s*\{([\s\S]*?)\n\}/g;
  let m: RegExpExecArray | null;
  while ((m = urlFnRx.exec(content)) !== null) {
    const helperName = m[1]!;
    const body = m[2]!;
    const retMatch = body.match(/return\s+[`"']([^`"'\n]+)[`"']/);
    if (retMatch) {
      const norm = normalizeRouteTarget(retMatch[1]!);
      if (norm) urlByHelper.set(helperName, norm);
    }
  }

  if (urlByHelper.size === 0) return [];

  // 2. Match exported endpoint functions calling those URL helpers + HTTP method
  const ops: GeneratedClientOp[] = [];
  const fnRx = /export\s+const\s+([a-zA-Z0-9_]+)\s*=\s*async\s*\(/g;
  while ((m = fnRx.exec(content)) !== null) {
    const fnName = m[1]!;
    const startIdx = m.index;
    const snippet = content.slice(startIdx, startIdx + 900);
    const helperMatch = snippet.match(/\b(get[A-Za-z0-9_]+Url)\s*\(/);
    if (!helperMatch) continue;
    const routePath = urlByHelper.get(helperMatch[1]!);
    if (!routePath) continue;
    const methodMatch = snippet.match(/method:\s*['"]([A-Z]+)['"]/i);
    const method = (methodMatch?.[1] ?? "GET").toUpperCase();
    const lineNum = content.slice(0, startIdx).split("\n").length;
    ops.push({ fnName, method, path: routePath, file: relFile, line: lineNum, pkgRoot });
  }

  return ops;
}

function extractHeyApiGeneratedClientOps(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): GeneratedClientOp[] {
  const content = fs.readFileSync(absFile, "utf8");
  if (!content.includes("@hey-api/openapi-ts")) return [];

  const ops: GeneratedClientOp[] = [];
  const fnRx = /export\s+const\s+([a-zA-Z0-9_]+)\s*=\s*<[\s\S]*?\.(get|post|put|patch|delete|head|options)\s*(?:<[\s\S]*?>)?\(\s*\{([\s\S]*?)\}\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = fnRx.exec(content)) !== null) {
    const fnName = m[1]!;
    const method = m[2]!.toUpperCase();
    const body = m[3]!;
    const urlMatch = body.match(/\burl\s*:\s*['"`]([^'"`\n]+)['"`]/);
    if (!urlMatch) continue;
    const norm = normalizeRouteTarget(urlMatch[1]!);
    if (!norm) continue;
    const lineNum = content.slice(0, m.index).split("\n").length;
    ops.push({ fnName, method, path: norm, file: relFile, line: lineNum, pkgRoot });
  }
  return ops;
}

function extractTsJsSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
  generatedFiles: ReadonlySet<string>,
): SurfaceRecord[] {
  if (generatedFiles.has(relFile)) return [];
  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];

  // Next.js App Router API routes: app/api/**/route.ts exporting GET/POST/PUT/PATCH/DELETE
  const normRel = relFile.replace(/\\/g, "/");
  const nextApiMatch = normRel.match(/(?:^|\/)app(\/api\/.+)\/route\.(?:ts|js)$/);
  if (nextApiMatch) {
    const apiPath = nextApiMatch[1]!.replace(/\[([^\]]+)\]/g, "{$1}");
    const exportedVerbs = [...content.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)];
    for (const ev of exportedVerbs) {
      const method = ev[1]!;
      surfaces.push({
        surface_id: `route:${method}:${apiPath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "nextjs-app-router",
        file: relFile,
        lines: [1, 1],
        details: { method, path: apiPath },
      });
    }
  }

  // Next.js App Router pages: app/**/page.tsx -> screen:<route>
  const nextPageMatch = normRel.match(/(?:^|\/)app(\/.*)?\/page\.(?:tsx|jsx|ts|js)$/);
  if (nextPageMatch) {
    const rawSegs = (nextPageMatch[1] ?? "")
      .split("/")
      .filter((seg) => seg.length > 0 && !(seg.startsWith("(") && seg.endsWith(")")));
    const route =
      "/" +
      rawSegs
        .map((seg) => seg.replace(/\[\[\.\.\.([^\]]+)\]\]/g, "{...$1}").replace(/\[\.\.\.([^\]]+)\]/g, "{...$1}").replace(/\[([^\]]+)\]/g, "{$1}"))
        .join("/");
    surfaces.push({
      surface_id: `screen:${route}`,
      kind: "screen",
      facet: "screens",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor: "nextjs-app-router",
      file: relFile,
      lines: [1, 1],
      details: { route },
    });
  }

  // NestJS @Controller("prefix") + @Get/@Post...
  const ctrlMatch = content.match(/@Controller\(\s*["']([^"']*)["']\s*\)/);
  const nestPrefix = ctrlMatch?.[1] ? (ctrlMatch[1].startsWith("/") ? ctrlMatch[1] : `/${ctrlMatch[1]}`) : "";
  const nestRouteRx = /^\s*@(Get|Post|Put|Patch|Delete)\(\s*(?:["']([^"']*)["'])?\s*\)/;

  const reactRoute = /<Route\b[^>]*\bpath\s*=\s*["']([^"']+)["']/;
  const expressRoute = /\b(?:app|router|fastify|server)\.(get|post|put|patch|delete)\(\s*["'](\/[^"']*)["']/i;
  const fetchLiteral = /\bfetch\(\s*[`"']([^`"'\n]+)[`"']/;
  const fetchDynamic = /\bfetch\(\s*([a-zA-Z_][a-zA-Z0-9_.?()]*)\s*(?:,|\))/;
  const axiosKyCall = /\b(?:axios|ky|apiClient|httpClient)\.(get|post|put|patch|delete)\(\s*([`"'][^`"'\n]+[`"']|[a-zA-Z_][a-zA-Z0-9_.]*)/i;
  const wsCall = /\bnew\s+WebSocket\(/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

    if (ctrlMatch) {
      const mNest = line.match(nestRouteRx);
      if (mNest) {
        const method = mNest[1]!.toUpperCase();
        const routePath = joinPaths(nestPrefix, mNest[2] ?? "");
        surfaces.push({
          surface_id: `route:${method}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "nestjs",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { method, path: routePath },
        });
        continue;
      }
    }

    const mExpr = line.match(expressRoute);
    if (mExpr) {
      const method = mExpr[1]!.toUpperCase();
      const routePath = mExpr[2]!;
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "ts-router",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, path: routePath },
      });
      continue;
    }

    const mRoute = line.match(reactRoute);
    if (mRoute) {
      surfaces.push({
        surface_id: `screen:${mRoute[1]!}`,
        kind: "screen",
        facet: "screens",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "react-router",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { route: mRoute[1]! },
      });
    }

    const mTsJob = line.match(/\b(?:new\s+Worker|cron\.schedule)\(\s*["']([^"']+)["']/);
    if (mTsJob) {
      surfaces.push({
        surface_id: `job:${mTsJob[1]!}@${relFile}#L${i + 1}`,
        kind: "job",
        facet: "jobs",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "ts-worker-cron",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { trigger: mTsJob[1]! },
      });
    }

    const mFetch = line.match(fetchLiteral);
    if (mFetch) {
      const snippet = lines.slice(i, Math.min(lines.length, i + 5)).join(" ");
      const mMethod = snippet.match(/method:\s*["']([A-Z]+)["']/i);
      const method = (mMethod?.[1] ?? "GET").toUpperCase();
      const normPath = normalizeRouteTarget(mFetch[1]!);
      surfaces.push({
        surface_id: normPath
          ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}`
          : `outbound:fetch:${mFetch[1]!}@${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "ts-fetch",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, target: mFetch[1]!, ...(normPath ? { path: normPath } : {}) },
      });
    } else if (fetchDynamic.test(line) && !relFile.endsWith("fetcher.ts")) {
      surfaces.push({
        surface_id: `outbound:fetch-dynamic:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "ts-fetch",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { dynamic: true },
      });
    }

    const mAxios = line.match(axiosKyCall);
    if (mAxios) {
      const method = mAxios[1]!.toUpperCase();
      const rawArg = mAxios[2]!;
      const normPath = /^[`"']/.test(rawArg) ? normalizeRouteTarget(rawArg) : undefined;
      surfaces.push({
        surface_id: normPath
          ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}`
          : `outbound:http-client:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "ts-http-client",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, ...(normPath ? { path: normPath } : { dynamic: true }) },
      });
    }

    if (wsCall.test(line)) {
      surfaces.push({
        surface_id: `outbound:ws:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "ts-websocket",
        file: relFile,
        lines: [i + 1, i + 1],
      });
    }

    // GraphQL clients: graphql-request (new GraphQLClient), ApolloClient ({ uri }), urql (createClient({ url }))
    const mGqlClient =
      line.match(/\bnew\s+GraphQLClient\(\s*([`"'][^`"']+[`"']|[a-zA-Z_$][a-zA-Z0-9_$.]*)/) ??
      line.match(/\bnew\s+ApolloClient\(\s*\{[^}]*\buri\s*:\s*([`"'][^`"']+[`"']|[a-zA-Z_$][a-zA-Z0-9_$.]*)/);
    if (mGqlClient) {
      let rawUrl = mGqlClient[1]!.replace(/^[`"']|[`"']$/g, "");
      if (!/^https?:\/\//i.test(rawUrl) && !rawUrl.startsWith("/")) {
        // Resolve same-file `const *_URL = 'https://...'` constant if present
        const constUrlMatch = content.match(/\bconst\s+[A-Z0-9_]*URL[A-Z0-9_]*\s*=\s*[`"'](https?:\/\/[^`"']+)[`"']/);
        if (constUrlMatch?.[1]) rawUrl = constUrlMatch[1];
      }
      const normPath = normalizeRouteTarget(rawUrl);
      let host: string | undefined;
      if (/^https?:\/\//i.test(rawUrl)) {
        try { host = new URL(rawUrl).host; } catch { /* ignore */ }
      }
      surfaces.push({
        surface_id: normPath
          ? `outbound:POST:${normPath}@${relFile}#L${i + 1}`
          : `outbound:graphql-client:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "ts-graphql-client",
        file: relFile,
        lines: [i + 1, i + 1],
        details: {
          method: "POST",
          ...(normPath ? { path: normPath } : { dynamic: true }),
          ...(host ? { host, url: rawUrl } : {}),
          client_kind: "graphql-client",
        },
      });
    }
  }

  // Mappersmith / HttpServiceDataSource resource definitions:
  // { path: `api/v1/market-settings/{market}`, method: 'GET' }
  if (content.includes("mappersmith") || content.includes("HttpServiceDataSource") || content.includes("createService")) {
    const msRx = /\{\s*(?:path\s*:\s*[`'"]([^`'"\n]+)[`'"]\s*,\s*method\s*:\s*['"]([A-Za-z]+)['"]|method\s*:\s*['"]([A-Za-z]+)['"]\s*,\s*path\s*:\s*[`'"]([^`'"\n]+)[`'"])/g;
    let mm: RegExpExecArray | null;
    while ((mm = msRx.exec(content)) !== null) {
      const rawPath = mm[1] ?? mm[4];
      const method = (mm[2] ?? mm[3] ?? "GET").toUpperCase();
      if (!rawPath) continue;
      const normPath = normalizeRouteTarget(rawPath.startsWith("/") ? rawPath : `/${rawPath}`);
      if (!normPath) continue;
      const lineNum = content.slice(0, mm.index).split("\n").length;
      surfaces.push({
        surface_id: `outbound:${method}:${normPath}@${relFile}#L${lineNum}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "ts-mappersmith",
        file: relFile,
        lines: [lineNum, lineNum],
        details: { method, path: normPath, client_kind: "mappersmith" },
      });
    }
  }

  return surfaces;
}

// ── 4. Rust ──────────────────────────────────────────────────────────────────

function extractRustSurfaces(absFile: string, relFile: string, pkgRoot: string, crateName: string): SurfaceRecord[] {
  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];

  const isLibRs = relFile.endsWith("/src/lib.rs") || relFile === "src/lib.rs";
  const pubModRx = /^\s*pub\s+mod\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*;/;
  const actixRocketAttr = /^\s*#\[(get|post|put|patch|delete)\(\s*"([^"]+)"/i;
  const axumRoute = /\.route\(\s*"([^"]+)"\s*,\s*(get|post|put|patch|delete)\(/i;
  const reqwestCall = /\b(?:reqwest|client|http_client)\.(get|post|put|patch|delete)\(\s*([^)]+)\)/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith("//")) continue;

    if (isLibRs) {
      const m = line.match(pubModRx);
      if (m) {
        surfaces.push({
          surface_id: `module_export:${crateName}::${m[1]!}`,
          kind: "module_export",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "rust-lib-exports",
          file: relFile,
          lines: [i + 1, i + 1],
          symbol: m[1]!,
          details: { crate: crateName, module: m[1]! },
        });
      }
    }

    const mAttr = line.match(actixRocketAttr);
    if (mAttr) {
      const method = mAttr[1]!.toUpperCase();
      const routePath = mAttr[2]!;
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "rust-http",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, path: routePath },
      });
      continue;
    }

    const mAxum = line.match(axumRoute);
    if (mAxum) {
      const routePath = mAxum[1]!;
      const method = mAxum[2]!.toUpperCase();
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "rust-axum",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, path: routePath },
      });
    }

    const mReq = line.match(reqwestCall);
    if (mReq) {
      const method = mReq[1]!.toUpperCase();
      const rawUrl = mReq[2]!.trim();
      const litMatch = rawUrl.match(/"([^"]+)"/);
      const normPath = litMatch ? normalizeRouteTarget(litMatch[1]!) : undefined;
      surfaces.push({
        surface_id: normPath
          ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}`
          : `outbound:reqwest:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "rust-reqwest",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, ...(normPath ? { path: normPath } : { dynamic: true }) },
      });
    }
  }
  return surfaces;
}

// ── 5. Java & Kotlin ─────────────────────────────────────────────────────────

function extractJavaKotlinSurfaces(absFile: string, relFile: string, pkgRoot: string): SurfaceRecord[] {
  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];

  const isFeignClient = /@FeignClient\b/.test(content);
  const classPrefixMatch =
    content.match(/@RequestMapping\(\s*(?:[^)"']*(?:value|path)\s*=\s*\{?\s*)?["']([^"']+)["']/) ??
    content.match(/@Path\(\s*["']([^"']+)["']\s*\)/);
  const classPrefix = classPrefixMatch?.[1] ?? "";

  const springMapping = /@(Get|Post|Put|Patch|Delete)Mapping(?:\(\s*(?:(?:value|path)\s*=\s*\{?\s*)?(?:["']([^"']*)["'])?)?/;
  const springHttpExchange = /@(Get|Post|Put|Patch|Delete)Exchange(?:\(\s*(?:(?:value|url)\s*=\s*)?(?:["']([^"']*)["'])?)?/;
  const springGraphQl = /@(QueryMapping|MutationMapping|SchemaMapping|DgsQuery|DgsMutation|DgsData|DgsSubscription)\b/;
  const springKafkaSub = /@(?:KafkaListener|RabbitListener|JmsListener)\([^)]*(?:topics|queues|destination)\s*=\s*\{?\s*["']([^"']+)["']/;
  const springKafkaPub = /\bkafkaTemplate\.send\(\s*["']([^"']+)["']/i;
  const springScheduled = /@Scheduled\(/;
  const jpaTable = /@(?:Table|Document|Container)\(\s*(?:[^)"']*(?:name|value|collection|containerName)\s*=\s*)?["']([^"']+)["']/;
  const retrofitAnnot = /@(GET|POST|PUT|PATCH|DELETE)\(\s*["']([^"']+)["']\s*\)/;
  const webClientCall = /\.(get|post|put|patch|delete)\(\)\s*\.uri\(\s*["']([^"']+)["']/i;
  const restTemplateCall = /(?:restTemplate|restClient)\.(getForObject|getForEntity|postForObject|postForEntity|put|delete|get|post)\(\s*["']([^"']+)["']/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith("//")) continue;

    let mSpring = line.match(springMapping);
    if (mSpring && mSpring[2] === undefined && line.includes("(") && !line.includes(")")) {
      const joined = lines.slice(i, Math.min(i + 5, lines.length)).join(" ");
      mSpring = joined.match(/@(Get|Post|Put|Patch|Delete)Mapping\(\s*(?:[^)"']*(?:value|path)\s*=\s*\{?\s*)?["']([^"']*)["']/) ?? mSpring;
    }
    if (mSpring) {
      const method = mSpring[1]!.toUpperCase();
      const routePath = joinPaths(classPrefix, mSpring[2] ?? "");
      if (isFeignClient) {
        surfaces.push({
          surface_id: `outbound:${method}:${routePath}@${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "java-feign",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { method, path: routePath, client_kind: "feign" },
        });
      } else {
        surfaces.push({
          surface_id: `route:${method}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "spring-web",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { method, path: routePath },
        });
      }
      continue;
    }

    const mExch = line.match(springHttpExchange);
    if (mExch) {
      const method = mExch[1]!.toUpperCase();
      const routePath = joinPaths(classPrefix, mExch[2] ?? "");
      surfaces.push({
        surface_id: `outbound:${method}:${routePath}@${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "spring-http-exchange",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, path: routePath, client_kind: "http-exchange" },
      });
      continue;
    }

    const mGql = line.match(springGraphQl);
    if (mGql) {
      const nextSig = lines.slice(i + 1, Math.min(i + 5, lines.length)).join(" ");
      const fnName = nextSig.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/)?.[1] ?? mGql[1]!;
      surfaces.push({
        surface_id: `route:GRAPHQL:${fnName}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "spring-graphql",
        file: relFile,
        lines: [i + 1, i + 1],
        symbol: fnName,
        details: { method: "POST", path: `/graphql#${fnName}`, annotation: mGql[1]! },
      });
      continue;
    }

    const mKafkaSub = line.match(springKafkaSub) ?? (line.includes("@KafkaListener") ? lines.slice(i, Math.min(i + 5, lines.length)).join(" ").match(springKafkaSub) : null);
    if (mKafkaSub) {
      surfaces.push({
        surface_id: `subscription:${mKafkaSub[1]!}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "spring-kafka",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mKafkaSub[1]! },
      });
    }

    const mKafkaPub = line.match(springKafkaPub);
    if (mKafkaPub) {
      surfaces.push({
        surface_id: `topic:${mKafkaPub[1]!}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "spring-kafka",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mKafkaPub[1]! },
      });
    }

    if (springScheduled.test(line)) {
      const nextSig = lines.slice(i + 1, Math.min(i + 4, lines.length)).join(" ");
      const fnName = nextSig.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/)?.[1] ?? `scheduled-${i + 1}`;
      surfaces.push({
        surface_id: `job:${fnName}`,
        kind: "job",
        facet: "jobs",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "spring-scheduled",
        file: relFile,
        lines: [i + 1, i + 1],
        symbol: fnName,
        details: { name: fnName },
      });
    }

    const mTbl = line.match(jpaTable);
    if (mTbl) {
      surfaces.push({
        surface_id: `table:${mTbl[1]!}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "spring-data-entity",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: mTbl[1]! },
      });
    }

    const mRetro = line.match(retrofitAnnot);
    if (mRetro) {
      const method = mRetro[1]!.toUpperCase();
      const routePath = normalizeRouteTarget(mRetro[2]!) ?? `/${mRetro[2]!.replace(/^\/+/, "")}`;
      surfaces.push({
        surface_id: `outbound:${method}:${routePath}@${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "java-retrofit",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, path: routePath, client_kind: "retrofit" },
      });
      continue;
    }

    const mWc = line.match(webClientCall);
    if (mWc) {
      const method = mWc[1]!.toUpperCase();
      const normPath = normalizeRouteTarget(mWc[2]!);
      surfaces.push({
        surface_id: normPath ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}` : `outbound:webclient:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "spring-webclient",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, ...(normPath ? { path: normPath } : { dynamic: true }) },
      });
      continue;
    }

    const mRt = line.match(restTemplateCall);
    if (mRt) {
      const fn = mRt[1]!.toLowerCase();
      const method = fn.startsWith("post") ? "POST" : fn.startsWith("put") ? "PUT" : fn.startsWith("delete") ? "DELETE" : "GET";
      const normPath = normalizeRouteTarget(mRt[2]!);
      surfaces.push({
        surface_id: normPath ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}` : `outbound:resttemplate:${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "spring-resttemplate",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, ...(normPath ? { path: normPath } : { dynamic: true }) },
      });
    }
  }

  return surfaces;
}

// ── 6. C# (.NET) ─────────────────────────────────────────────────────────────

function extractCSharpSurfaces(absFile: string, relFile: string, pkgRoot: string): SurfaceRecord[] {
  const normRel = relFile.replace(/\\/g, "/");
  // Skip historical EF Core migration files (keep *ModelSnapshot.cs as authoritative current schema)
  const isModelSnapshot = /ModelSnapshot\.cs$/i.test(normRel);
  if (/(?:^|\/)Migrations\//i.test(normRel) && !isModelSnapshot) {
    return [];
  }

  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];
  const seenLocal = new Set<string>();

  // ── EF Core ModelSnapshot: authoritative current tables + columns ──────────
  if (isModelSnapshot) {
    const entityBlockRx = /modelBuilder\.Entity\(\s*"[^"]+"\s*,\s*b\s*=>\s*\{([\s\S]*?)^\s*\}\);/gm;
    let eb: RegExpExecArray | null;
    while ((eb = entityBlockRx.exec(content)) !== null) {
      const block = eb[1]!;
      const tblMatch = block.match(/b\.ToTable\(\s*"([^"]+)"(?:\s*,\s*"([^"]+)")?/);
      if (!tblMatch) continue;
      const tbl = tblMatch[1]!;
      const schemaName = tblMatch[2];
      const key = `table:${tbl.toLowerCase()}`;
      if (seenLocal.has(key)) continue;
      seenLocal.add(key);

      const propRx = /b\.Property<([^>]+)>\(\s*"([^"]+)"\s*\)([\s\S]*?);/g;
      const columnDefs: Array<{ name: string; type: string; required?: boolean }> = [];
      let pm: RegExpExecArray | null;
      while ((pm = propRx.exec(block)) !== null) {
        const clrType = pm[1]!.trim();
        const colName = pm[2]!;
        const chain = pm[3]!;
        const colNameOverride = chain.match(/\.HasColumnName\(\s*"([^"]+)"\s*\)/)?.[1];
        const colTypeOverride = chain.match(/\.HasColumnType\(\s*"([^"]+)"\s*\)/)?.[1];
        const required = chain.includes(".IsRequired()");
        columnDefs.push({
          name: colNameOverride ?? colName,
          type: colTypeOverride ?? clrType.replace(/\?$/, ""),
          ...(required ? { required: true } : {}),
        });
      }
      const lineNum = content.slice(0, eb.index).split("\n").length;
      surfaces.push({
        surface_id: `table:${tbl}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "declarative_spec",
        extractor: "efcore-snapshot",
        file: relFile,
        lines: [lineNum, lineNum],
        details: {
          table: tbl,
          ...(schemaName ? { schema: schemaName } : {}),
          columns: columnDefs.map((c) => c.name),
          column_defs: columnDefs,
        },
      });
    }
    return surfaces;
  }

  const routeAttrMatch = content.match(/\[Route\(\s*"([^"]+)"\s*\)\]/);
  const ctrlNameMatch = content.match(/class\s+([A-Za-z0-9_]+)Controller\b/);
  const ctrlPrefix = routeAttrMatch?.[1]
    ? routeAttrMatch[1].replace(/\[controller\]/i, (ctrlNameMatch?.[1] ?? "").toLowerCase())
    : "";

  const aspNetAttr = /\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)"\s*\))?\]/i;
  const minimalApi = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(MapGet|MapPost|MapPut|MapPatch|MapDelete)\(\s*"([^"]+)"/i;
  const refitAttr = /\[(Get|Post|Put|Patch|Delete)\(\s*"([^"]+)"\s*\)\]/i;
  const httpClientCall = /([a-zA-Z_][a-zA-Z0-9_]*)\.(GetAsync|GetFromJsonAsync|PostAsync|PostAsJsonAsync|PutAsync|PutAsJsonAsync|PatchAsync|DeleteAsync)\(\s*(\$?"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)/;
  const nonHttpReceiverRx = /(?:repo|repository|store|db|context|collection|container|cache|redis|blob|table|queue|cosmos|mongo|set|dao|dal|storage)$/i;
  const fileUsesHttpClient = /\b(?:HttpClient|IHttpClientFactory|System\.Net\.Http|HttpRequestMessage|HttpResponseMessage)\b/.test(content);

  // EF Core fluent/attribute table mappings (non-migration files)
  const toTableCall = /\.ToTable\(\s*"([a-zA-Z0-9_.-]+)"/;
  const tableAttr = /\[Table\(\s*"([a-zA-Z0-9_.-]+)"/;
  const isDbContext = /:\s*(?:[A-Za-z0-9_.]+\.)?DbContext\b/.test(content);
  const dbSetProp = /\bDbSet<([A-Za-z0-9_]+)>\s+([A-Za-z0-9_]+)\b/;

  // Non-EF document stores: MongoDB & Azure Cosmos DB
  const mongoCollection = /\.GetCollection(?:<[^>]+>)?\(\s*"([a-zA-Z0-9_.-]+)"/;
  const cosmosContainer = /\.GetContainer\(\s*(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)\s*,\s*(?:"([a-zA-Z0-9_.-]+)"|([a-zA-Z_][a-zA-Z0-9_.]*))/;
  const cosmosClientCtor = /\bnew\s+CosmosClient\(/;

  // Messaging: Confluent.Kafka, MassTransit, WolverineFx, Azure Service Bus, RabbitMQ, CAP, NServiceBus, Azure Functions
  const kafkaProduce = /\.Produce(?:Async)?\(\s*"([a-zA-Z0-9_.-]+)"/;
  const kafkaSubscribe = /\.Subscribe\(\s*"([a-zA-Z0-9_.-]+)"/;
  const wolverineKafkaSub = /\.ListenToKafkaTopic\(\s*(?:"([a-zA-Z0-9_.-]+)"|([A-Za-z_][A-Za-z0-9_.]*))/;
  const wolverineKafkaPub = /\.ToKafkaTopic\(\s*(?:"([a-zA-Z0-9_.-]+)"|([A-Za-z_][A-Za-z0-9_.]*))/;
  const massTransitConsumer = /:\s*[^{]*\b(?:IConsumer|IHandleMessages)<([A-Za-z0-9_.]+)>/;
  const massTransitPublish = /\.Publish(?:<([A-Za-z0-9_.]+)>)?\(\s*(?:new\s+([A-Za-z0-9_.]+)\b)?/;
  const serviceBusSender = /\.CreateSender\(\s*"([a-zA-Z0-9_.-]+)"/;
  const serviceBusSub = /(?:\.CreateProcessor|\[ServiceBusTrigger)\(\s*"([a-zA-Z0-9_.-]+)"/;
  const azFuncQueueSub = /\[(?:QueueTrigger|EventHubTrigger)\(\s*"([a-zA-Z0-9_.-]+)"/;
  const rabbitPublish = /\.BasicPublish\([^)]*routingKey\s*:\s*"([a-zA-Z0-9_.-]+)"/;
  const rabbitConsume = /\.BasicConsume\([^)]*queue\s*:\s*"([a-zA-Z0-9_.-]+)"/;
  const capSubscribe = /\[CapSubscribe\(\s*"([a-zA-Z0-9_.-]+)"/;
  const capPublish = /\.PublishAsync\(\s*"([a-zA-Z0-9_.-]+)"/;

  // SignalR WebSocket hubs & Minimal API MapGroup
  const signalRHub = /\.MapHub<([A-Za-z0-9_.]+)>\(\s*"([^"]+)"/;
  const mapGroupRx = /\b(?:var\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*[a-zA-Z_][a-zA-Z0-9_.]*\.MapGroup\(\s*"([^"]+)"/;
  const mapGroups = new Map<string, string>();

  // Jobs: Hangfire, Quartz, Azure Functions TimerTrigger
  const hangfireJob = /RecurringJob\.AddOrUpdate(?:<[^>]+>)?\(\s*"([a-zA-Z0-9_.-]+)"/;
  const quartzJob = /class\s+([A-Za-z0-9_]+)\s*:[^{]*\b(?:IJob|[A-Z][A-Za-z0-9_]*QuartzJob)\b/;
  const azFuncTimer = /\[TimerTrigger\(/;

  const pushUnique = (rec: SurfaceRecord) => {
    if (seenLocal.has(rec.surface_id)) return;
    seenLocal.add(rec.surface_id);
    surfaces.push(rec);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith("//")) continue;

    const mAsp = line.match(aspNetAttr);
    if (mAsp) {
      const method = mAsp[1]!.toUpperCase();
      const routePath = joinPaths(ctrlPrefix, mAsp[2] ?? "");
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "aspnetcore",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, path: routePath },
      });
    }

    const mMin = line.match(minimalApi);
    if (mMin) {
      const receiver = mMin[1]!;
      const method = mMin[2]!.replace(/^Map/i, "").toUpperCase();
      const groupPrefix = mapGroups.get(receiver) ?? "";
      const routePath = groupPrefix ? joinPaths(groupPrefix, mMin[3]!) : mMin[3]!;
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "aspnetcore-minimal",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, path: routePath },
      });
      continue;
    }

    const mRefit = line.match(refitAttr);
    if (mRefit && /\binterface\b/.test(content)) {
      const method = mRefit[1]!.toUpperCase();
      const routePath = normalizeRouteTarget(mRefit[2]!) ?? `/${mRefit[2]!.replace(/^\/+/, "")}`;
      surfaces.push({
        surface_id: `outbound:${method}:${routePath}@${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "csharp-refit",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, path: routePath, client_kind: "refit" },
      });
      continue;
    }

    const mHc = line.match(httpClientCall);
    if (mHc) {
      const receiver = mHc[1]!;
      const fn = mHc[2]!.toLowerCase();
      const rawArg = mHc[3]!.replace(/^\$/, "");
      const isJsonHttp = fn.includes("fromjson") || fn.includes("asjson");
      const isNonHttpReceiver = nonHttpReceiverRx.test(receiver);
      if (!isNonHttpReceiver && (isJsonHttp || fileUsesHttpClient || (rawArg.startsWith('"') && /\/|https?:\/\//i.test(rawArg)))) {
        const method = fn.startsWith("post")
          ? "POST"
          : fn.startsWith("put")
            ? "PUT"
            : fn.startsWith("patch")
              ? "PATCH"
              : fn.startsWith("delete")
                ? "DELETE"
                : "GET";
        const normPath = rawArg.startsWith('"') ? normalizeRouteTarget(rawArg) : undefined;
        surfaces.push({
          surface_id: normPath ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}` : `outbound:httpclient:${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "csharp-httpclient",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { method, ...(normPath ? { path: normPath } : { dynamic: true }) },
        });
      }
    }

    // EF Core table mappings
    const mToTbl = line.match(toTableCall) ?? line.match(tableAttr);
    if (mToTbl) {
      const tbl = mToTbl[1]!;
      pushUnique({
        surface_id: `table:${tbl}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "efcore-entity",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: tbl },
      });
    } else if (isDbContext) {
      const mDbSet = line.match(dbSetProp);
      if (mDbSet) {
        const tbl = mDbSet[2]!;
        pushUnique({
          surface_id: `table:${tbl}`,
          kind: "table",
          facet: "stores",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "efcore-dbset",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { table: tbl, entity: mDbSet[1]! },
        });
      }
    }

    const mCosmos = line.match(cosmosContainer);
    if (mCosmos) {
      const tbl = mCosmos[1] ?? (mCosmos[2] ? mCosmos[2].split(".").pop()! : "cosmos-container");
      pushUnique({
        surface_id: `table:${tbl}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "cosmos-dotnet",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: tbl, store_kind: "cosmosdb" },
      });
    } else if (cosmosClientCtor.test(line)) {
      pushUnique({
        surface_id: `table:cosmos-db`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "cosmos-dotnet",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: "cosmos-db", store_kind: "cosmosdb" },
      });
    }

    // Messaging: Kafka / WolverineFx / MassTransit / NServiceBus / Azure Service Bus / RabbitMQ / CAP
    const mKp = line.match(kafkaProduce);
    if (mKp) {
      pushUnique({
        surface_id: `topic:${mKp[1]!}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "confluent-kafka",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mKp[1]! },
      });
    }
    const mKs = line.match(kafkaSubscribe);
    if (mKs) {
      pushUnique({
        surface_id: `subscription:${mKs[1]!}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "confluent-kafka",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mKs[1]! },
      });
    }
    const mWolvSub = line.match(wolverineKafkaSub);
    if (mWolvSub) {
      const ch = mWolvSub[1] ?? mWolvSub[2]!;
      pushUnique({
        surface_id: `subscription:${ch}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "wolverine-kafka",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: ch },
      });
    }
    const mWolvPub = line.match(wolverineKafkaPub);
    if (mWolvPub) {
      const ch = mWolvPub[1] ?? mWolvPub[2]!;
      pushUnique({
        surface_id: `topic:${ch}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "wolverine-kafka",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: ch },
      });
    }
    const mMtCons = line.match(massTransitConsumer);
    if (mMtCons) {
      const msg = mMtCons[1]!.split(".").pop()!;
      pushUnique({
        surface_id: `subscription:${msg}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "masstransit",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: msg },
      });
    }
    if (content.includes("MassTransit") || content.includes("IPublishEndpoint") || content.includes("IBus")) {
      const mMtPub = line.match(massTransitPublish);
      const msgType = mMtPub?.[1] ?? mMtPub?.[2];
      if (msgType) {
        const msg = msgType.split(".").pop()!;
        pushUnique({
          surface_id: `topic:${msg}`,
          kind: "topic",
          facet: "messages_published",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "masstransit",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { channel: msg },
        });
      }
    }
    const mSbSend = line.match(serviceBusSender);
    if (mSbSend) {
      pushUnique({
        surface_id: `topic:${mSbSend[1]!}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "azure-servicebus",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mSbSend[1]! },
      });
    }
    const mSbSub = line.match(serviceBusSub);
    if (mSbSub) {
      pushUnique({
        surface_id: `subscription:${mSbSub[1]!}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "azure-servicebus",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mSbSub[1]! },
      });
    }
    const mRbPub = line.match(rabbitPublish);
    if (mRbPub) {
      pushUnique({
        surface_id: `topic:${mRbPub[1]!}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "rabbitmq-dotnet",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mRbPub[1]! },
      });
    }
    const mRbSub = line.match(rabbitConsume);
    if (mRbSub) {
      pushUnique({
        surface_id: `subscription:${mRbSub[1]!}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "rabbitmq-dotnet",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mRbSub[1]! },
      });
    }
    const mCap = line.match(capSubscribe);
    if (mCap) {
      pushUnique({
        surface_id: `subscription:${mCap[1]!}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "dotnetcore-cap",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mCap[1]! },
      });
    }
    const mCapPub = line.match(capPublish);
    if (mCapPub && /Cap|ICapPublisher/i.test(content)) {
      pushUnique({
        surface_id: `topic:${mCapPub[1]!}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "dotnetcore-cap",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mCapPub[1]! },
      });
    }
    const mAzQ = line.match(azFuncQueueSub);
    if (mAzQ) {
      pushUnique({
        surface_id: `subscription:${mAzQ[1]!}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "azure-functions",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: mAzQ[1]! },
      });
    }

    // SignalR hubs & Minimal API MapGroup
    const mGrp = line.match(mapGroupRx);
    if (mGrp) {
      mapGroups.set(mGrp[1]!, mGrp[2]!);
    }
    const mHub = line.match(signalRHub);
    if (mHub) {
      pushUnique({
        surface_id: `ws:${mHub[2]!}`,
        kind: "ws_channel",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "signalr-hub",
        file: relFile,
        lines: [i + 1, i + 1],
        symbol: mHub[1]!,
        details: { path: mHub[2]!, hub: mHub[1]! },
      });
    }

    // Non-EF document stores: MongoDB & Cosmos DB
    const mMongo = line.match(mongoCollection);
    if (mMongo) {
      pushUnique({
        surface_id: `table:${mMongo[1]!}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "mongodb-dotnet",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: mMongo[1]! },
      });
    }

    // Jobs: Hangfire, Quartz, Azure Functions TimerTrigger
    const mHf = line.match(hangfireJob);
    if (mHf) {
      pushUnique({
        surface_id: `job:${mHf[1]!}`,
        kind: "job",
        facet: "jobs",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "hangfire",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { name: mHf[1]! },
      });
    }
    const mQz = !/\babstract\s+class\b/.test(line) ? line.match(quartzJob) : null;
    if (mQz) {
      pushUnique({
        surface_id: `job:${mQz[1]!}`,
        kind: "job",
        facet: "jobs",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "quartz-dotnet",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { name: mQz[1]! },
      });
    }
    if (azFuncTimer.test(line)) {
      const fnName = lines.slice(Math.max(0, i - 3), i + 1).join("\n").match(/\[Function(?:Name)?\(\s*"([^"]+)"/)?.[1];
      if (fnName) {
        pushUnique({
          surface_id: `job:${fnName}`,
          kind: "job",
          facet: "jobs",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "azure-functions",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { name: fnName },
        });
      }
    }
  }

  return surfaces;
}

function extractGoOapiCodegenOps(absFile: string, relFile: string, pkgRoot: string): GeneratedClientOp[] {
  const text = fs.readFileSync(absFile, "utf8");
  const head = text.slice(0, 600);
  if (!/oapi-codegen/i.test(head)) return [];

  const lines = text.split(/\r?\n/);
  const opsByName = new Map<string, GeneratedClientOp>();
  const funcRx = /^func\s+New([A-Z][A-Za-z0-9_]+)Request(?:WithBody)?\s*\(/;
  const reqRx = /http\.NewRequest(?:WithContext)?\(\s*(?:[^,]+,\s*)?(?:http\.Method(Get|Post|Put|Patch|Delete|Head|Options)|"(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)")/;

  for (let i = 0; i < lines.length; i++) {
    const mFn = lines[i]!.match(funcRx);
    if (!mFn) continue;
    const opName = mFn[1]!;
    if (opsByName.has(opName)) continue;

    let resolvedPath: string | undefined;
    let method: string | undefined;
    let reqLine = i + 1;
    for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
      const l = lines[j]!;
      if (/^func\s/.test(l)) break;
      if (!resolvedPath) {
        const mOp = l.match(/(?:operationPath|path|endpoint|url)\s*:?=\s*(?:fmt\.Sprintf\(\s*)?"([^"]+)"/);
        if (mOp) {
          resolvedPath = normalizeRouteTarget(mOp[1]!);
        }
      }
      const mReq = l.match(reqRx);
      if (mReq) {
        method = (mReq[1] ?? mReq[2] ?? "ANY").toUpperCase();
        reqLine = j + 1;
        break;
      }
    }
    if (resolvedPath && method) {
      opsByName.set(opName, {
        fnName: opName,
        method,
        path: resolvedPath,
        file: relFile,
        line: reqLine,
        pkgRoot,
      });
    }
  }
  return [...opsByName.values()];
}

// ── Main Entrypoint ──────────────────────────────────────────────────────────

export function extractHeuristicSurfaces(
  repoDir: string,
  allFiles: readonly string[],
  packageRoots: readonly PackageRoot[],
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const pkgByPath = new Map(packageRoots.map((p) => [p.path, p]));

  // Pre-pass: detect Orval / OpenAPI generated TS clients and Go oapi-codegen clients,
  // and trace real call-site usage across the same package!
  const generatedClientOps: GeneratedClientOp[] = [];
  const generatedGoOps: GeneratedClientOp[] = [];
  const generatedFileSet = new Set<string>();
  const tsFilesByPkg = new Map<string, Array<{ abs: string; rel: string }>>();
  const goFilesByPkg = new Map<string, Array<{ abs: string; rel: string }>>();

  for (const absFile of allFiles) {
    const relFile = path.relative(repoDir, absFile);
    if (isTestFile(relFile)) continue;
    const ext = path.extname(absFile).toLowerCase();
    if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx") {
      const pkgRoot = resolvePackageRoot(relFile, packageRoots);
      const arr = tsFilesByPkg.get(pkgRoot) ?? [];
      arr.push({ abs: absFile, rel: relFile });
      tsFilesByPkg.set(pkgRoot, arr);

      if (
        /\.gen\.(?:ts|tsx|js|jsx)$/i.test(relFile) ||
        (/(?:^|\/)index\.(?:ts|js)$/i.test(relFile) && fs.readFileSync(absFile, "utf8").slice(0, 120).includes("auto-generated"))
      ) {
        generatedFileSet.add(relFile);
      }
      if (relFile.toLowerCase().includes("generated") || /(?:^|\/)sdk\.gen\.(?:ts|js)$/i.test(relFile)) {
        const ops = [
          ...extractOrvalGeneratedClientOps(absFile, relFile, pkgRoot),
          ...extractHeyApiGeneratedClientOps(absFile, relFile, pkgRoot),
        ];
        if (ops.length > 0) {
          generatedFileSet.add(relFile);
          generatedClientOps.push(...ops);
        }
      }
    } else if (ext === ".go") {
      const pkgRoot = resolvePackageRoot(relFile, packageRoots);
      const arr = goFilesByPkg.get(pkgRoot) ?? [];
      arr.push({ abs: absFile, rel: relFile });
      goFilesByPkg.set(pkgRoot, arr);

      if (/(?:_gen|\.gen)\.go$/i.test(relFile)) {
        const ops = extractGoOapiCodegenOps(absFile, relFile, pkgRoot);
        if (ops.length > 0) {
          generatedFileSet.add(relFile);
          generatedGoOps.push(...ops);
        }
      }
    }
  }

  // Trace which generated TS client functions are actually imported/called in non-generated package files!
  if (generatedClientOps.length > 0) {
    const opsByPkg = new Map<string, GeneratedClientOp[]>();
    for (const op of generatedClientOps) {
      const arr = opsByPkg.get(op.pkgRoot) ?? [];
      arr.push(op);
      opsByPkg.set(op.pkgRoot, arr);
    }

    for (const [pkgRoot, ops] of opsByPkg.entries()) {
      const pkgFiles = (tsFilesByPkg.get(pkgRoot) ?? []).filter((f) => !generatedFileSet.has(f.rel));
      const fileContents = pkgFiles.map((f) => ({ rel: f.rel, text: fs.readFileSync(f.abs, "utf8") }));

      for (const op of ops) {
        const callRx = new RegExp(`\\b${op.fnName}\\b`);
        const usedIn: string[] = [];
        for (const fc of fileContents) {
          if (callRx.test(fc.text)) usedIn.push(fc.rel);
        }
        surfaces.push({
          surface_id: `outbound:${op.method}:${op.path}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: op.pkgRoot,
          denominator: "source_heuristic",
          extractor: "ts-openapi-client",
          file: op.file,
          lines: [op.line, op.line],
          symbol: op.fnName,
          details: {
            method: op.method,
            path: op.path,
            function: op.fnName,
            client_kind: "openapi-codegen",
            usage_count: usedIn.length,
            used_in_files: usedIn.slice(0, 10),
          },
        });
      }
    }
  }

  // Trace which generated Go oapi-codegen client methods are actually invoked in non-generated package files!
  if (generatedGoOps.length > 0) {
    const opsByPkg = new Map<string, GeneratedClientOp[]>();
    for (const op of generatedGoOps) {
      const arr = opsByPkg.get(op.pkgRoot) ?? [];
      arr.push(op);
      opsByPkg.set(op.pkgRoot, arr);
    }

    for (const [pkgRoot, ops] of opsByPkg.entries()) {
      const pkgFiles = (goFilesByPkg.get(pkgRoot) ?? []).filter((f) => !generatedFileSet.has(f.rel));
      const fileContents = pkgFiles.map((f) => ({ rel: f.rel, text: fs.readFileSync(f.abs, "utf8") }));

      for (const op of ops) {
        const callRx = new RegExp(`\\b(?:New)?${op.fnName}(?:WithBody|WithResponse|WithBodyWithResponse|Request|RequestWithBody)?\\b`);
        const usedIn: string[] = [];
        for (const fc of fileContents) {
          if (callRx.test(fc.text)) usedIn.push(fc.rel);
        }
        surfaces.push({
          surface_id: `outbound:${op.method}:${op.path}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: op.pkgRoot,
          denominator: "source_heuristic",
          extractor: "go-oapi-codegen",
          file: op.file,
          lines: [op.line, op.line],
          symbol: op.fnName,
          details: {
            method: op.method,
            path: op.path,
            function: op.fnName,
            client_kind: "openapi-codegen",
            usage_count: usedIn.length,
            used_in_files: usedIn.slice(0, 10),
          },
        });
      }
    }
  }

  for (const absFile of allFiles) {
    const relFile = path.relative(repoDir, absFile);
    if (isTestFile(relFile)) continue;

    const ext = path.extname(absFile).toLowerCase();
    const pkgRoot = resolvePackageRoot(relFile, packageRoots);

    if (ext === ".go") {
      if (!generatedFileSet.has(relFile)) {
        surfaces.push(...extractGoSurfaces(absFile, relFile, pkgRoot));
      }
    } else if (ext === ".py") {
      surfaces.push(...extractPythonSurfaces(absFile, relFile, pkgRoot));
    } else if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx") {
      surfaces.push(...extractTsJsSurfaces(absFile, relFile, pkgRoot, generatedFileSet));
    } else if (ext === ".rs") {
      const crateName = pkgByPath.get(pkgRoot)?.name ?? path.basename(pkgRoot);
      surfaces.push(...extractRustSurfaces(absFile, relFile, pkgRoot, crateName));
    } else if (ext === ".java" || ext === ".kt") {
      surfaces.push(...extractJavaKotlinSurfaces(absFile, relFile, pkgRoot));
    } else if (ext === ".cs") {
      surfaces.push(...extractCSharpSurfaces(absFile, relFile, pkgRoot));
    }
  }

  // If a package root has an authoritative EF Core ModelSnapshot, suppress fallback DbSet<T>
  // property-name tables in that package root. For efcore-entity (explicit ToTable), only suppress
  // a DbSet<T> when a matching normalized table name already exists in the same package root.
  const pkgsWithEfSnapshot = new Set(
    surfaces
      .filter((s) => s.kind === "table" && s.extractor === "efcore-snapshot")
      .map((s) => s.package_root),
  );
  const normTbl = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const entityTablesByPkg = new Map<string, Set<string>>();
  for (const s of surfaces) {
    if (s.kind === "table" && s.extractor === "efcore-entity") {
      const set = entityTablesByPkg.get(s.package_root) ?? new Set<string>();
      set.add(normTbl(String(s.details?.table ?? s.surface_id.replace(/^table:/, ""))));
      entityTablesByPkg.set(s.package_root, set);
    }
  }
  if (pkgsWithEfSnapshot.size > 0 || entityTablesByPkg.size > 0) {
    return surfaces.filter((s) => {
      if (s.kind !== "table" || s.extractor !== "efcore-dbset") return true;
      if (pkgsWithEfSnapshot.has(s.package_root)) return false;
      const pkgSet = entityTablesByPkg.get(s.package_root);
      if (pkgSet && pkgSet.has(normTbl(String(s.details?.table ?? s.surface_id.replace(/^table:/, ""))))) return false;
      return true;
    });
  }

  return surfaces;
}
