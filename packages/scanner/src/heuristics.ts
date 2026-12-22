import { parseWithTreeSitter } from "./tree-sitter.js";
import { extractExpressMounts } from "./express-mounts.js";
import fs from "node:fs";
import path from "node:path";
import type { PackageRoot, SurfaceRecord } from "@groundwork/schema";
import { indexSalesforceNamedCredentials, type SalesforceNamedCredentialInfo } from "./declarative.js";
import {
  extractCSharpClassColumnsAst,
  extractCSharpEntityTablesAst,
  extractJavaEntityTablesAst,
  extractKotlinEntityTables,
  extractPythonEntityTablesAst,
} from "./orm-ast.js";
import { resolvePackageRoot } from "./package-roots.js";
import { extractAzureTimerSchedule, extractHangfireSchedule, extractSpringSchedule } from "./schedule-extract.js";
import { buildCSharpDtoIndex, extractAspNetActionContract, type CSharpDtoIndex } from "./csharp-dto.js";
import { buildJavaDtoIndex, extractJavaActionContract, type JavaDtoIndex } from "./java-dto.js";
import { buildTsDtoIndex, extractNestActionContract, extractTsHandlerContract, type TsDtoIndex } from "./ts-dto.js";
import { buildGoDtoIndex, extractGoActionContract, type GoDtoIndex } from "./go-dto.js";
import { buildPythonDtoIndex, extractFastApiActionContract, extractFlaskActionContract, type PythonDtoIndex } from "./python-dto.js";
import {
  extractCSharpGraphqlAndCodeFirstSurfaces,
  extractGoGraphqlAndCodeFirstSurfaces,
  extractJavaGraphqlClientSurfaces,
  extractPythonGraphqlAndCodeFirstSurfaces,
  extractRustGraphqlAndCodeFirstSurfaces,
  extractTsJsGraphqlAndCodeFirstSurfaces,
} from "./graphql-heuristics.js";

function isTestFile(relFile: string): boolean {
  const lower = relFile.replace(/\\/g, "/").toLowerCase();
  const base = path.basename(lower);
  return (
    lower.endsWith("_test.go") ||
    lower.endsWith("_test.py") ||
    lower.endsWith(".d.ts") ||
    lower.includes(".test.") ||
    lower.includes(".spec.") ||
    lower.includes(".cy.") ||
    lower.includes(".stories.") ||
    lower.includes(".story.") ||
    lower.endsWith("test.java") ||
    lower.endsWith("tests.java") ||
    lower.endsWith("test.kt") ||
    lower.endsWith("tests.cs") ||
    lower.endsWith("test.cs") ||
    lower.endsWith("test.cls") ||
    lower.endsWith("tests.cls") ||
    lower.endsWith("_test.cls") ||
    lower.endsWith("testclass.cls") ||
    base === "mockserviceworker.js" ||
    lower.startsWith("test/") ||
    lower.includes("/test/") ||
    lower.startsWith("src/test/") ||
    lower.includes("/src/test/") ||
    lower.startsWith("tests/") ||
    lower.includes("/tests/") ||
    lower.includes(".tests/") ||
    lower.startsWith("__tests__/") ||
    lower.includes("/__tests__/") ||
    /(?:^|\/)(?:acceptance|integration|functional|smoke|perf|load|e2e)[-_]?tests?\//.test(lower) ||
    lower.startsWith("scripts/") ||
    lower.includes("/scripts/") ||
    lower.startsWith("tools/") ||
    lower.includes("/tools/") ||
    lower.startsWith("e2e/") ||
    lower.includes("/e2e/") ||
    lower.startsWith("cypress/") ||
    lower.includes("/cypress/") ||
    lower.startsWith("playwright/") ||
    lower.includes("/playwright/") ||
    lower.startsWith(".storybook/") ||
    lower.includes("/.storybook/") ||
    lower.startsWith("testdata/") ||
    lower.includes("/testdata/") ||
    lower.startsWith("fixtures/") ||
    lower.includes("/fixtures/") ||
    lower.includes("/__fixtures__/") ||
    lower.startsWith("mocks/") ||
    lower.includes("/mocks/") ||
    lower.startsWith("mock-server/") ||
    lower.includes("/mock-server/") ||
    base === "locustfile.py" ||
    lower.startsWith("load-generator/") ||
    lower.includes("/load-generator/") ||
    lower.startsWith("testutils/") ||
    lower.includes("/testutils/") ||
    lower.startsWith("testfixtures/") ||
    lower.includes("/testfixtures/") ||
    lower.endsWith("testsetup.go") ||
    base.startsWith("test_")
  );
}

/**
 * Extract the first top-level argument from a call expression starting at `openParenIdx`,
 * respecting nested parentheses, brackets, braces, and string/template quotes.
 */
function extractFirstCallArg(expr: string, openParenIdx: number): string | undefined {
  if (openParenIdx < 0 || expr[openParenIdx] !== "(") return undefined;
  let depth = 0;
  let inQuote: string | undefined;
  let i = openParenIdx + 1;
  while (i < expr.length && /\s/.test(expr[i]!)) i++;
  const start = i;
  for (; i < expr.length; i++) {
    const ch = expr[i]!;
    const prev = i > 0 ? expr[i - 1] : "";
    if (inQuote) {
      if (ch === inQuote && prev !== "\\") inQuote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inQuote = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth++;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0 && ch === ")") {
        const arg = expr.slice(start, i).trim();
        return arg || undefined;
      }
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      const arg = expr.slice(start, i).trim();
      return arg || undefined;
    }
  }
  const rest = expr.slice(start).trim();
  return rest || undefined;
}

function extractUrlHost(raw: string): string | undefined {
  const s = raw.trim().replace(/^["'`]|["'`]$/g, "");
  if (!/^https?:\/\//i.test(s)) return undefined;
  try {
    return new URL(s.replace(/\$\{[^}]+\}/g, "placeholder")).host;
  } catch {
    return undefined;
  }
}

function resolveLocalUrlVar(lines: readonly string[], lineIdx: number, varName: string): string | undefined {
  const rootVar = varName.split(/[.([]/)[0]!;
  if (!rootVar || rootVar.length < 2) return undefined;
  const escaped = rootVar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const assignRx = new RegExp(`(?:\\b(?:const|let|var|val|final\\s+String|readonly\\s+string|string)\\s+)?\\b${escaped}\\b\\s*(?::[^=\\n]*)?=\\s*(.+)`);
  const start = Math.max(0, lineIdx - 40);
  for (let j = lineIdx - 1; j >= start; j--) {
    const prev = lines[j]!;
    if (/^\s*(?:\/\/|#|\/\*|\*)/.test(prev)) continue;
    const m = prev.match(assignRx);
    if (!m) continue;
    const rhs = m[1]!.trim();
    // Direct string/template literal: `const url = \`${base}/v2/...\`` or `const url = "https://..."`
    const lit = rhs.match(/^(?:f|\$@?|\$)?[`"']([^`"'\n]+)[`"']/);
    if (lit?.[1]) return lit[1];
    // `formatPath('/api/...')`
    const fmtPath = rhs.match(/^formatPath\(\s*[`"']([^`"'\n]+)[`"']/);
    if (fmtPath?.[1]) return fmtPath[1];
    // `new URL('/path', base)` or `new URL('api/license', base).toString()` or `URI.create(...)`
    const newUrl = rhs.match(/^(?:new\s+URL|URI\.create|new\s+Uri)\(\s*(?:f|\$@?|\$)?[`"']([^`"'\n]+)[`"']/);
    if (newUrl?.[1]) return newUrl[1].startsWith("/") || /^https?:\/\//i.test(newUrl[1]) ? newUrl[1] : `/${newUrl[1]}`;
    // `fmt.Sprintf("%s/v1/...", base)` or `format!("{}/v1/...", base)` or `format!("{}{}", ..., "/getquote")`
    const fmt = rhs.match(/^(?:fmt\.Sprintf|format!)\(\s*"([^"\n]+)"/);
    if (fmt?.[1]) {
      if (/^(?:\{\}|%[sv])+$/.test(fmt[1])) {
        const joinedFmt = lines.slice(j, Math.min(j + 6, lineIdx)).join(" ");
        const trailingPath = joinedFmt.match(/,\s*"(\/[^"\n]+)"/);
        if (trailingPath?.[1]) return trailingPath[1];
      }
      return fmt[1];
    }
    // String concatenation: `baseUrl + "/v1/orders"` or `strings.TrimSuffix(x, "/") + "/.well-known/..."`
    const concat = rhs.match(/\+\s*(?:f|\$@?|\$)?[`"'](\/[^`"'\n]+)[`"']/);
    if (concat?.[1]) return concat[1];
    // Multiline template or expression on next line
    if (j + 1 < lineIdx) {
      const nextLit = lines[j + 1]!.trim().match(/^(?:f|\$@?|\$)?[`"']([^`"'\n]+)[`"']/);
      if (nextLit?.[1]) return nextLit[1];
    }
    break;
  }
  return undefined;
}

/**
 * Collect a balanced parenthesized/chained expression starting at `lineIdx` across up to `maxLines` lines,
 * stripping single-line `//` comments (outside strings) so multi-line calls can be matched cleanly.
 */
function collectMultiLineExpr(
  lines: readonly string[],
  lineIdx: number,
  maxLines = 12,
  stopOnSemicolon = true,
): string {
  const parts: string[] = [];
  let parenDepth = 0;
  let seenOpenParen = false;
  const end = Math.min(lines.length, lineIdx + maxLines);
  for (let k = lineIdx; k < end; k++) {
    const raw = lines[k]!;
    // Strip trailing // comments outside quotes
    let cleaned = "";
    let inQuote: string | undefined;
    for (let c = 0; c < raw.length; c++) {
      const ch = raw[c]!;
      const prev = c > 0 ? raw[c - 1] : "";
      if (inQuote) {
        cleaned += ch;
        if (ch === inQuote && prev !== "\\") inQuote = undefined;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        inQuote = ch;
        cleaned += ch;
      } else if (ch === "/" && raw[c + 1] === "/") {
        break;
      } else {
        if (ch === "(") {
          parenDepth++;
          seenOpenParen = true;
        } else if (ch === ")") {
          parenDepth = Math.max(0, parenDepth - 1);
        }
        cleaned += ch;
      }
    }
    const trimmed = cleaned.trim();
    if (trimmed) parts.push(trimmed);
    if (seenOpenParen && parenDepth === 0) {
      if (!stopOnSemicolon || trimmed.endsWith(";") || trimmed.endsWith("{") || trimmed.endsWith(")") || trimmed.endsWith(",")) {
        // If next line starts with a fluent dot `.`, keep chaining
        const nextTrim = k + 1 < end ? lines[k + 1]!.trim() : "";
        if (!nextTrim.startsWith(".")) break;
      }
    }
    if (stopOnSemicolon && !seenOpenParen && trimmed.endsWith(";")) break;
  }
  return parts.join(" ");
}

/** Extract a static URL/path from a string literal, template literal, f-string, format!, fmt.Sprintf, or concatenation. */
function extractUrlFromExpr(expr: string, lines: readonly string[], lineIdx: number, constants?: ReadonlyMap<string, string>): string | undefined {
  const s = expr.trim().replace(/\.toString\(\s*\)$|\.href$/, "");
  if (!s) return undefined;
  // Unwrap formatPath(...) helper (e.g. `formatPath('/api/locale')` or `formatPath(CSC_PATH)`)
  const fmtPathWrap = s.match(/^formatPath\s*\(\s*([^)]+)\s*\)$/);
  if (fmtPathWrap?.[1]) {
    return extractUrlFromExpr(fmtPathWrap[1], lines, lineIdx, constants);
  }
  // Direct quoted/template/f-string/C# interpolated/verbatim literal
  const direct = s.match(/^(?:f|r|\$@|@\$|\$|@)?(["'`])((?:\\.|(?!\1)[^\\])+)\1/);
  if (direct?.[2]) {
    let val = direct[2];
    // Unwrap `${formatPath('/api/...')}` or `${formatPath(CONST)}` inside template literals
    val = val.replace(/\$\{formatPath\(([^)]+)\)\}/g, (m, inner: string) => {
      const resolved = extractUrlFromExpr(inner.trim(), lines, lineIdx, constants);
      return resolved ?? m;
    });
    if (constants && constants.size > 0) {
      val = val.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k: string) => constants.get(k) ?? m);
      val = val.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k: string) => constants.get(k) ?? m);
    }
    return val;
  }
  // fmt.Sprintf("%s/v1/orders", ...) or format!("{}/v1/orders", ...) or format!("{}{}", ..., "/getquote")
  const fmt = s.match(/^(?:fmt\.Sprintf|format!|String\.format)\(\s*"([^"]+)"/);
  if (fmt?.[1]) {
    if (/^(?:\{\}|%[sv])+$/.test(fmt[1])) {
      const trailingPath = s.match(/,\s*"(\/[^"\n]+)"/);
      if (trailingPath?.[1]) return trailingPath[1];
    }
    return fmt[1];
  }
  // C# new Uri(baseUri, relativeUri): relative path is the 2nd argument when 1st doesn't resolve
  const csUriTwoArg = s.match(/^new\s+Uri\s*\(\s*([^,]+)\s*,\s*([^)]+)\)/);
  if (csUriTwoArg?.[1] && csUriTwoArg?.[2]) {
    const second = extractUrlFromExpr(csUriTwoArg[2], lines, lineIdx, constants);
    if (second) return second;
    const first = extractUrlFromExpr(csUriTwoArg[1], lines, lineIdx, constants);
    if (first) return first;
  }
  // new URL("/path", base) / new URL("api/license", base) / URI.create("...") / new Uri("...")
  const wrappedStart = s.match(/^(?:new\s+URL|URI\.create|new\s+Uri)\s*\(/);
  if (wrappedStart) {
    const firstArg = extractFirstCallArg(s, wrappedStart[0].length - 1);
    if (firstArg) {
      const inner = extractUrlFromExpr(firstArg, lines, lineIdx, constants);
      if (inner) {
        if (inner.startsWith("/") || /^https?:\/\//i.test(inner) || inner.includes("${")) return inner;
        if (/^[a-zA-Z0-9_.-]+\//.test(inner)) return `/${inner}`;
        return inner;
      }
    }
  }
  // Concatenation: baseUrl + "/v1/orders" + id + "/items"
  if (s.includes("+")) {
    const segs = s.split("+").map((p) => p.trim());
    let combined = "";
    for (const seg of segs) {
      const lit = seg.match(/^(?:f|\$@?|\$|@)?(["'`])((?:\\.|(?!\1)[^\\])*)\1/);
      if (lit?.[2] !== undefined) {
        combined += lit[2];
      } else if (constants?.has(seg)) {
        combined += constants.get(seg)!;
      } else if (/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(seg)) {
        const resolved = resolveLocalUrlVar(lines, lineIdx, seg);
        if (resolved) combined += resolved;
        else combined += combined.length === 0 ? "{base}" : "{param}";
      }
    }
    if (combined && combined !== "{base}") return combined;
  }
  // Constant / local variable identifier
  if (/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(s)) {
    const baseKey = s.includes(".") ? s.split(".").pop()! : s;
    if (constants?.has(s)) return constants.get(s);
    if (constants?.has(baseKey)) return constants.get(baseKey);
    return resolveLocalUrlVar(lines, lineIdx, s);
  }
  return undefined;
}

/** Normalize URLs/templates into a clean route path like `/meetings/{id}/tasks`. */
function normalizeRouteTarget(raw: string): string | undefined {
  let s = raw.trim().replace(/^["'`]|["'`]$/g, "");
  if (!s) return undefined;
  // Strip scheme+host or leading template base URL (e.g. `${BASE_URL}/meetings/${id}`, `{base}/v1/...`, `%s/v1/...`)
  s = s.replace(/^https?:\/\/[^/]+/i, "");
  s = s.replace(/^\$\{[^}]+\}/, "");
  s = s.replace(/^\{[^}]*\}(?=\/)/, "");
  s = s.replace(/^%[sv](?=\/)/, "");
  // Normalize JS `${id}` -> `{id}`, C# `{obj?.Id}` -> `{Id}`, Go `%s`/`%d`/`%v` -> `{param}`, Rust `{}` -> `{param}`
  // Run BEFORE stripping `?`/`#` so null-conditional expressions like `{opportunityMonitoring?.Id}` aren't truncated as query strings.
  s = s.replace(/\$\{([^}]+)\}/g, (_m, expr: string) => {
    const cleaned = expr.split(".").pop()?.replace(/[^a-zA-Z0-9_]/g, "") || "param";
    return `{${cleaned}}`;
  });
  s = s.replace(/\{([^}]+)\}/g, (_m, expr: string) => {
    if (/^[a-zA-Z0-9_]+$/.test(expr)) return `{${expr}}`;
    const cleaned = expr.split(".").pop()?.replace(/[^a-zA-Z0-9_]/g, "") || "param";
    return `{${cleaned}}`;
  });
  // Strip query string and fragment
  const qIdx = s.indexOf("?");
  if (qIdx >= 0) s = s.slice(0, qIdx);
  const hIdx = s.indexOf("#");
  if (hIdx >= 0) s = s.slice(0, hIdx);
  s = s.replace(/\{\}/g, "{param}");
  s = s.replace(/%[sdvf]/g, "{param}");
  if (!s.startsWith("/")) return undefined;
  return s.replace(/\/+/g, "/");
}

function joinPaths(prefix: string, sub: string): string {
  // Never corrupt an absolute URL scheme (https:// -> https:/)
  if (/^https?:\/\//i.test(sub)) return sub;
  if (/^https?:\/\//i.test(prefix)) {
    const p = prefix.replace(/\/+$/, "");
    const s = sub.startsWith("/") ? sub : `/${sub}`;
    return `${p}${s}`;
  }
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

function buildGoChiMountIndex(
  goFiles: readonly string[],
  readFile?: (absPath: string) => string | undefined,
): Map<string, string> {
  const mounts = new Map<string, string>();
  for (const absFile of goFiles) {
    let content: string | undefined;
    try {
      content = readFile ? readFile(absFile) : fs.readFileSync(absFile, "utf8");
    } catch {
      continue;
    }
    if (!content || !/\.(?:Route|Mount)\s*\(/.test(content)) continue;
    for (const m of content.matchAll(/\.(?:Route|Mount)\(\s*"([^"]+)"\s*,\s*(?:[a-zA-Z_][a-zA-Z0-9_]*\.)*([a-zA-Z_][a-zA-Z0-9_]*)\s*\)/g)) {
      const prefix = m[1]!;
      const fnName = m[2]!;
      if (!mounts.has(fnName)) mounts.set(fnName, prefix);
    }
  }
  return mounts;
}

function extractGoSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
  goChiMounts?: ReadonlyMap<string, string>,
  goDtoIndex?: GoDtoIndex,
): SurfaceRecord[] {
  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];

  // Track Gin/Echo/Fiber/Gorilla/Chi router group prefixes:
  //   - `v1 := r.Group("/v1")` / `v1 := r.PathPrefix("/v1")`
  //   - `r.Route("/v2", func(v2Router chi.Router) { ... })`
  //   - `r.Group(func(sub chi.Router) { ... })`
  const goGroups = new Map<string, string>();
  const chiCallbackParent = new Map<string, string>();
  for (const l of lines) {
    const gm = l.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*:?=\s*([a-zA-Z_][a-zA-Z0-9_.]*)\.(?:Group|PathPrefix)\(\s*"([^"]+)"/);
    if (gm) {
      const parent = goGroups.get(gm[2]!) ?? goGroups.get(gm[2]!.split(".").pop()!) ?? "";
      goGroups.set(gm[1]!, parent ? joinPaths(parent, gm[3]!) : gm[3]!);
      continue;
    }
    const chiRoute = l.match(/\b([a-zA-Z_][a-zA-Z0-9_.]*)\.Route\(\s*"([^"]+)"\s*,\s*func\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s+chi\.Router\s*\)/);
    if (chiRoute) {
      const parentExpr = chiRoute[1]!;
      const parentLeaf = parentExpr.split(".").pop()!;
      const parentPrefix = goGroups.get(parentExpr) ?? goGroups.get(parentLeaf) ?? "";
      const subPrefix = chiRoute[2]!;
      const param = chiRoute[3]!;
      goGroups.set(param, parentPrefix ? joinPaths(parentPrefix, subPrefix) : subPrefix);
      chiCallbackParent.set(param, parentLeaf);
      continue;
    }
    const chiGroup = l.match(/\b([a-zA-Z_][a-zA-Z0-9_.]*)\.Group\(\s*func\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s+chi\.Router\s*\)/);
    if (chiGroup) {
      const parentExpr = chiGroup[1]!;
      const parentLeaf = parentExpr.split(".").pop()!;
      const parentPrefix = goGroups.get(parentExpr) ?? goGroups.get(parentLeaf) ?? "";
      const param = chiGroup[2]!;
      if (parentPrefix) goGroups.set(param, parentPrefix);
      chiCallbackParent.set(param, parentLeaf);
    }
  }

  // Collect Go package-level / local string constants for URL & topic resolution
  const goConsts = new Map<string, string>();
  const goStringConsts = new Map<string, string>();
  for (const l of lines) {
    const cm = l.match(/^\s*(?:const\s+|var\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:string\s*)?=\s*"([^"\n]+)"/);
    if (cm?.[1] && cm[2]) {
      goStringConsts.set(cm[1], cm[2]);
      if (cm[2].startsWith("/") || /^https?:\/\//i.test(cm[2])) {
        goConsts.set(cm[1], cm[2]);
      }
    }
  }
  // Collect fallback string literals returned from `getTopic()` / `os.Getenv(...)` helpers in this file
  const goEnvFallbackTopic =
    content.match(/os\.Getenv\(\s*"[^"]*TOPIC[^"]*"\s*\)[\s\S]{0,160}?return\s+"([a-zA-Z0-9_.-]+)"/)?.[1] ??
    content.match(/topic\s*:?=\s*"([a-zA-Z0-9_.-]+)"/i)?.[1];

  // Detect generated Go protobuf/codegen files and whether this file has gRPC context
  const lowerRelGo = relFile.replace(/\\/g, "/").toLowerCase();
  const isGeneratedGoFile =
    lowerRelGo.endsWith(".pb.go") ||
    lowerRelGo.endsWith("_grpc.pb.go") ||
    lowerRelGo.endsWith("_gen.go");
  const hasGoGrpcContext =
    !isGeneratedGoFile &&
    (content.includes("google.golang.org/grpc") ||
      content.includes("grpc.ClientConnInterface") ||
      /\bgrpc\.NewServer\b|\bgrpc\.Dial\b|\bgrpc\.NewClient\b|\bRegister[A-Z]\w+Server\b|\bUnimplemented[A-Z]\w+Server\b/.test(content));
  const NON_GRPC_GO_CLIENT_RX =
    /^(?:Default|Http|HTTP|Rest|REST|Redis|Sql|SQL|Postgres|Mongo|Kafka|S3|OAuth2?|Flag|FeatureFlag|OpenFeature|Metrics|Tracer|Otel|Config|Vault|Consul|Etcd|Docker|K8s|Kubernetes|Auth|Mail|Smtp|GraphQL|Apollo|Ws|WebSocket|Socket|Nats|Amqp|PubSub|Storage|Blob|Cache|Search|Elastic|OpenSearch|ClickHouse|Influx|Prom|Prometheus)$/i;

  // Track Go gRPC client variables: `c := pb.NewProductCatalogServiceClient(conn)`
  const goGrpcClients = new Map<string, string>();
  if (hasGoGrpcContext) {
    for (const l of lines) {
      const gm = l.match(/\b([a-zA-Z_][a-zA-Z0-9_.]*)\s*:?=\s*(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?New([A-Z][a-zA-Z0-9_]+)Client\s*\(/);
      if (gm?.[1] && gm[2] && !NON_GRPC_GO_CLIENT_RX.test(gm[2])) {
        goGrpcClients.set(gm[1], gm[2]);
      }
    }
  }
  const seenGoGrpc = new Set<string>();
  const registeredGrpcServices = new Set<string>();

  // Only treat top-level Go function parameters (`func mount(r chi.Router)`) as injected routers,
  // not struct fields (`router chi.Router`) or inline `.Route(..., func(r chi.Router))` callbacks.
  // Propagate unresolved status to nested `.Route()`/`.Group()` callbacks only if their ancestor is injected.
  const injectedChiRouters = new Set<string>();
  for (const l of lines) {
    const fm = l.match(/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/);
    if (!fm?.[1] || !fm[2]) continue;
    const fnName = fm[1];
    const mountedPrefix = goChiMounts?.get(fnName);
    for (const pm of fm[2].matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s+chi\.Router\b/g)) {
      if (!pm[1]) continue;
      if (mountedPrefix !== undefined) {
        if (!goGroups.has(pm[1])) goGroups.set(pm[1], mountedPrefix);
      } else {
        injectedChiRouters.add(pm[1]);
      }
    }
  }
  const isUnresolvedChiReceiver = (recv: string): boolean => {
    if (goGroups.has(recv)) return false;
    const seen = new Set<string>();
    let cur: string | undefined = recv;
    while (cur && !seen.has(cur)) {
      if (injectedChiRouters.has(cur)) return true;
      seen.add(cur);
      cur = chiCallbackParent.get(cur);
    }
    return false;
  };
  const go122Mux = /\.(?:HandleFunc|Handle)\(\s*"(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+([^"]+)"/i;
  const classicMux = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(?:HandleFunc|Handle)\(\s*"(\/[^"]*)"/;
  const routerMethod = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(Get|Post|Put|Patch|Delete|GET|POST|PUT|PATCH|DELETE)\(\s*"(\/[^"]*)"/;
  const outboundHttpStart = /\bhttp\.NewRequest(?:WithContext)?\s*\(/;
  const goDirectHttpStart = /\bhttp\.(Get|Post|Head)\s*\(/;
  const restyCall = /\.\s*(Get|Post|Put|Patch|Delete)\(\s*([^,)]+)/;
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
      const goContract = extractGoActionContract(content, lines, i, method, routePath, goDtoIndex);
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
        details: {
          method,
          path: routePath,
          ...(goContract.parameters.length > 0 ? { parameters: goContract.parameters } : {}),
          ...(goContract.request_body ? { request_body: goContract.request_body } : {}),
          ...(goContract.responses.length > 0 ? { responses: goContract.responses } : {}),
        },
      });
      continue;
    }

    const mRouter = line.match(routerMethod);
    if (mRouter && !(content.includes("resty") && /\bR\(\s*\)/.test(line))) {
      const receiver = mRouter[1]!;
      const method = mRouter[2]!.toUpperCase();
      const prefix = goGroups.get(receiver) ?? "";
      const routePath = prefix ? joinPaths(prefix, mRouter[3]!) : mRouter[3]!;
      const sym = extractGoHandlerSymbol(line);
      const goContract = extractGoActionContract(content, lines, i, method, routePath, goDtoIndex);
      const noSchemaInSignature =
        goContract.parameters.length === 0 && !goContract.request_body && goContract.responses.length === 0;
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
        details: {
          method,
          path: routePath,
          ...(isUnresolvedChiReceiver(receiver) ? { unresolved_mount: true } : {}),
          ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
          ...(goContract.parameters.length > 0 ? { parameters: goContract.parameters } : {}),
          ...(goContract.request_body ? { request_body: goContract.request_body } : {}),
          ...(goContract.responses.length > 0 ? { responses: goContract.responses } : {}),
        },
      });
      continue;
    }

    const mClassic = line.match(classicMux);
    if (mClassic) {
      const receiver = mClassic[1]!;
      const prefix = goGroups.get(receiver) ?? "";
      const routePath = prefix ? joinPaths(prefix, mClassic[2]!) : mClassic[2]!;
      const sym = extractGoHandlerSymbol(line);
      const expr = collectMultiLineExpr(lines, i, 3, false);
      const mGorillaMethods = expr.match(/\.Methods\(\s*([^)]+)\)/);
      const methods = mGorillaMethods
        ? [...mGorillaMethods[1]!.matchAll(/"([A-Z]+)"/gi)].map((m) => m[1]!.toUpperCase())
        : ["ANY"];
      for (const method of methods.length > 0 ? methods : ["ANY"]) {
        const goContract = extractGoActionContract(content, lines, i, method, routePath, goDtoIndex);
        surfaces.push({
          surface_id: `route:${method}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: mGorillaMethods ? "go-gorilla-mux" : "go-http",
          file: relFile,
          lines: [i + 1, i + 1],
          ...(sym ? { symbol: sym } : {}),
          details: {
            method,
            path: routePath,
            ...(goContract.parameters.length > 0 ? { parameters: goContract.parameters } : {}),
            ...(goContract.request_body ? { request_body: goContract.request_body } : {}),
            ...(goContract.responses.length > 0 ? { responses: goContract.responses } : {}),
          },
        });
      }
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

    // Go Sarama Kafka producer: `sarama.ProducerMessage{ Topic: ... }`
    if (/\bsarama\.ProducerMessage\s*\{/.test(line)) {
      const block = lines.slice(i, Math.min(i + 10, lines.length)).join(" ");
      const mSaramaTopic = block.match(/\bTopic\s*:\s*(?:"([a-zA-Z0-9_.-]+)"|([a-zA-Z_][a-zA-Z0-9_.]*))/);
      if (mSaramaTopic) {
        const rawTopic = mSaramaTopic[1] ?? mSaramaTopic[2]!;
        const constKey = rawTopic.split(".").pop()!;
        const resolvedTopic =
          mSaramaTopic[1] ?? goStringConsts.get(rawTopic) ?? goStringConsts.get(constKey) ?? goEnvFallbackTopic;
        // Ignore bare unresolved struct field / generic identifier `Topic` (e.g. `Topic: kafka.Topic`)
        if (resolvedTopic || !/^(?:Topic|TopicName|KafkaTopic)$/i.test(constKey)) {
          const topic = resolvedTopic ?? constKey;
          surfaces.push({
            surface_id: `topic:${topic}`,
            kind: "topic",
            facet: "messages_published",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "go-sarama",
            file: relFile,
            lines: [i + 1, i + 1],
            details: { channel: topic, ...(mSaramaTopic[1] ? {} : { topic_expr: rawTopic }) },
          });
        }
      }
    }
    // Go Sarama Kafka consumer: `ConsumePartition("topic", ...)` or `Consume(ctx, []string{"topic"}, ...)`
    const mSaramaConsPart = line.match(/\.ConsumePartition\(\s*(?:"([a-zA-Z0-9_.-]+)"|([a-zA-Z_][a-zA-Z0-9_.]*))/);
    if (mSaramaConsPart) {
      const rawTopic = mSaramaConsPart[1] ?? mSaramaConsPart[2]!;
      const constKey = rawTopic.split(".").pop()!;
      const resolvedTopic =
        mSaramaConsPart[1] ?? goStringConsts.get(rawTopic) ?? goStringConsts.get(constKey) ?? goEnvFallbackTopic;
      if (resolvedTopic || !/^(?:Topic|TopicName|KafkaTopic)$/i.test(constKey)) {
        const topic = resolvedTopic ?? rawTopic;
        surfaces.push({
          surface_id: `subscription:${topic}`,
          kind: "subscription",
          facet: "messages_consumed",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "go-sarama",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { channel: topic },
        });
      }
    }
    const mSaramaGroup = line.match(/\.Consume\(\s*[^,]+,\s*\[\]string\{([^}]+)\}/);
    if (mSaramaGroup?.[1]) {
      for (const tm of mSaramaGroup[1].matchAll(/"([a-zA-Z0-9_.-]+)"/g)) {
        surfaces.push({
          surface_id: `subscription:${tm[1]!}`,
          kind: "subscription",
          facet: "messages_consumed",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "go-sarama",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { channel: tm[1]! },
        });
      }
    }

    // Go gRPC server registration: `pb.RegisterCheckoutServiceServer(s, srv)` & grpc-gateway `pb.Register*Handler(ctx, mux, conn)`
    const mGrpcReg = !isGeneratedGoFile
      ? line.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\.Register([A-Z][a-zA-Z0-9_]+)(Server|Handler)\s*\(/)
      : null;
    if (mGrpcReg) {
      const svcName = mGrpcReg[2]!;
      const regKind = mGrpcReg[3]!;
      registeredGrpcServices.add(svcName);
      const regKey = `grpc-reg:${svcName}:${regKind}`;
      if (!seenGoGrpc.has(regKey)) {
        seenGoGrpc.add(regKey);
        surfaces.push({
          surface_id: `route:gRPC:/${svcName}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: regKind === "Handler" ? "go-grpc-gateway" : "go-grpc-server",
          file: relFile,
          lines: [i + 1, i + 1],
          symbol: svcName,
          details: { method: "gRPC", path: `/${svcName}`, service: svcName, registration: `Register${svcName}${regKind}` },
        });
      }
    }

    // Go gRPC RPC handler method: `func (s *Server) Check(ctx context.Context, req *pb.CheckRequest) (*pb.CheckResponse, error)`
    // or server-streaming: `func (s *Server) StreamedListObjects(req *pb.Req, srv pb.Service_StreamServer) error`
    if (hasGoGrpcContext && /^\s*func\s*\(\s*\w+\s+\*?[A-Za-z_]\w*\s*\)\s*[A-Z]/.test(line)) {
      const sig = collectMultiLineExpr(lines, i, 4, false);
      const mUnary = sig.match(
        /^func\s*\(\s*\w+\s+\*?([A-Za-z_]\w*)\s*\)\s*([A-Z][A-Za-z0-9_]*)\s*\(\s*\w+\s+context\.Context\s*,\s*\w+\s+\*([a-zA-Z_]\w*)\.([A-Z]\w*)\s*\)\s*\(\s*\*([a-zA-Z_]\w*)\.([A-Z]\w*)\s*,\s*error\s*\)/,
      );
      const mStream = !mUnary
        ? sig.match(
            /^func\s*\(\s*\w+\s+\*?([A-Za-z_]\w*)\s*\)\s*([A-Z][A-Za-z0-9_]*)\s*\(\s*\w+\s+\*([a-zA-Z_]\w*)\.([A-Z]\w*)\s*,\s*\w+\s+[a-zA-Z_]\w*\.[A-Z]\w*Server\s*\)\s*error/,
          )
        : null;
      const mRpc = mUnary ?? mStream;
      if (mRpc) {
        const recvType = mRpc[1]!;
        const rpcName = mRpc[2]!;
        const pbPkg = mRpc[3]!;
        const isLocalHelperReceiver =
          registeredGrpcServices.size === 0 &&
          /(?:Command|Datastore|Repository|Repo|Cache|Client)$/i.test(recvType);
        if (!isLocalHelperReceiver) {
          const svcHint =
            registeredGrpcServices.size === 1
              ? [...registeredGrpcServices][0]!
              : recvType === "Server" || recvType === "server"
                ? pbPkg
                : recvType;
          const rpcPath = `/${svcHint}/${rpcName}`;
          const key = `grpc-rpc:${rpcPath}`;
          if (!seenGoGrpc.has(key)) {
            seenGoGrpc.add(key);
            surfaces.push({
              surface_id: `route:gRPC:${rpcPath}`,
              kind: "route",
              facet: "interfaces",
              package_root: pkgRoot,
              denominator: "source_heuristic",
              extractor: "go-grpc-server",
              file: relFile,
              lines: [i + 1, i + 1],
              symbol: `${svcHint}.${rpcName}`,
              details: {
                method: "gRPC",
                path: rpcPath,
                service: svcHint,
                rpc: rpcName,
                receiver: recvType,
                ...(mStream ? { streaming: "server" } : {}),
              },
            });
          }
        }
      }
    }

    // Go gRPC client calls: `pb.NewCartServiceClient(conn).GetCart(...)` or `pb.NewCartServiceClient(conn)`
    const mGrpcClientInline = hasGoGrpcContext
      ? line.match(
          /\b(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?New([A-Z][a-zA-Z0-9_]+)Client\s*\([^)]*\)(?:\s*\.\s*([A-Z][a-zA-Z0-9_]*)\s*\()?/
        )
      : null;
    if (mGrpcClientInline && !NON_GRPC_GO_CLIENT_RX.test(mGrpcClientInline[1]!)) {
      const svcName = mGrpcClientInline[1]!;
      const rpcName = mGrpcClientInline[2];
      const rpcPath = rpcName ? `/${svcName}/${rpcName}` : `/${svcName}`;
      surfaces.push({
        surface_id: `outbound:gRPC:${rpcPath}@${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-grpc-client",
        file: relFile,
        lines: [i + 1, i + 1],
        ...(rpcName ? { symbol: `${svcName}.${rpcName}` } : { symbol: svcName }),
        details: {
          method: "gRPC",
          path: rpcPath,
          service: svcName,
          ...(rpcName ? { rpc: rpcName } : {}),
          client_kind: "grpc-client",
        },
      });
    } else if (hasGoGrpcContext && goGrpcClients.size > 0) {
      for (const [varName, svcName] of goGrpcClients) {
        const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const mCall = line.match(new RegExp(`\\b${escaped}\\.([A-Z][a-zA-Z0-9_]*)\\s*\\(`));
        if (mCall?.[1]) {
          const rpcName = mCall[1];
          const rpcPath = `/${svcName}/${rpcName}`;
          surfaces.push({
            surface_id: `outbound:gRPC:${rpcPath}@${relFile}#L${i + 1}`,
            kind: "outbound_call",
            facet: "outbound_calls",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "go-grpc-client",
            file: relFile,
            lines: [i + 1, i + 1],
            symbol: `${svcName}.${rpcName}`,
            details: {
              method: "gRPC",
              path: rpcPath,
              service: svcName,
              rpc: rpcName,
              client_kind: "grpc-client",
            },
          });
        }
      }
    }

    // Multiline retryablehttp.NewRequestWithContext / retryablehttp.NewRequest
    if (/retryablehttp\.NewRequest(?:WithContext)?\(\s*$/.test(trimmed)) {
      const joined = lines.slice(i, Math.min(i + 5, lines.length)).join(" ");
      const mMultiReq = joined.match(/retryablehttp\.NewRequest(?:WithContext)?\(\s*(?:[^,]+,\s*)?(?:(http\.Method[A-Za-z]+)|"([A-Z]+)")\s*,\s*([^,\n)]+)/);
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
        details: { table: "azure-blob-storage", store_kind: "azure-blob", storage_provider: "azure-storage", storage_engine: "azure-blob" },
      });
    } else if (/\bmongo\.Connect\(/.test(line)) {
      surfaces.push({
        surface_id: `table:mongodb-db`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "go-mongodb",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: "mongodb-db", store_kind: "mongodb" },
      });
    }

    if (outboundHttpStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 10, false);
      const mOut = expr.match(/\bhttp\.NewRequest(?:WithContext)?\s*\(\s*(?:[^,]+,\s*)?(http\.Method[A-Za-z]+|"([A-Z]+)")\s*,\s*([^,)]+(?:\([^)]*\))?)/);
      if (mOut) {
        const method = mOut[2] ?? GO_HTTP_METHOD_MAP[mOut[1]!] ?? "ANY";
        const urlArg = mOut[3]!.trim();
        const extracted = extractUrlFromExpr(urlArg, lines, i, goConsts);
        let resolvedPath = extracted ? normalizeRouteTarget(extracted) : normalizeRouteTarget(urlArg);
        const host = extracted ? extractUrlHost(extracted) : extractUrlHost(urlArg);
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
            ...(host ? { host } : {}),
          },
        });
        continue;
      }
    }

    if (goDirectHttpStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 6, false);
      const mGoDirect = expr.match(/\bhttp\.(Get|Post|Head)\s*\(\s*([^,)]+(?:\([^)]*\))?)/);
      if (mGoDirect) {
        const method = mGoDirect[1]!.toUpperCase();
        const extracted = extractUrlFromExpr(mGoDirect[2]!.trim(), lines, i, goConsts);
        const resolvedPath = extracted ? normalizeRouteTarget(extracted) : undefined;
        const host = extracted ? extractUrlHost(extracted) : undefined;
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
            ...(host ? { host } : {}),
          },
        });
      }
    } else if (content.includes("resty") && restyCall.test(line) && !mRouter) {
      const expr = collectMultiLineExpr(lines, i, 6, false);
      const mResty = expr.match(restyCall);
      if (mResty) {
        const method = mResty[1]!.toUpperCase();
        const extracted = extractUrlFromExpr(mResty[2]!.trim(), lines, i, goConsts);
        const resolvedPath = extracted ? normalizeRouteTarget(extracted) : undefined;
        const host = extracted ? extractUrlHost(extracted) : undefined;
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
          details: {
            method,
            ...(resolvedPath ? { path: resolvedPath } : { dynamic: true }),
            ...(host ? { host } : {}),
          },
        });
      }
    }
  }

  surfaces.push(...extractGoGraphqlAndCodeFirstSurfaces(content, lines, relFile, pkgRoot));
  return surfaces;
}

// ── 2. Python ────────────────────────────────────────────────────────────────

function extractPythonSurfaces(absFile: string, relFile: string, pkgRoot: string, pyDtoIndex?: PythonDtoIndex): SurfaceRecord[] {
  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];

  // Map router variable names to their prefixes (APIRouter(prefix=...) and Blueprint(..., url_prefix=...))
  const routerPrefixes = new Map<string, string>();
  for (const m of content.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?:APIRouter|Blueprint)\([^)]*(?:url_)?prefix\s*=\s*["']([^"']+)["']/g)) {
    routerPrefixes.set(m[1]!, m[2]!.replace(/\/$/, ""));
  }
  const fallbackPrefixMatch = content.match(/APIRouter\([^)]*prefix\s*=\s*["']([^"']+)["']/);
  const fallbackRouterPrefix = fallbackPrefixMatch?.[1]?.replace(/\/$/, "") ?? "";

  // Collect module-level string constants (e.g. BASE_URL = "https://..." or ENDPOINT = "/v1/...")
  const pyConstants = new Map<string, string>();
  for (const l of lines) {
    const cm = l.match(/^([A-Z_][A-Z0-9_]*)\s*(?::\s*str)?\s*=\s*f?["']([^"'\n]+)["']/);
    if (cm?.[1] && cm[2]) pyConstants.set(cm[1], cm[2]);
  }

  const fastApiDecorator = /^\s*@([a-zA-Z_][a-zA-Z0-9_]*)\.(get|post|put|patch|delete|websocket)\(\s*["']([^"']+)["']/i;
  const fastApiMultiStart = /^\s*@([a-zA-Z_][a-zA-Z0-9_]*)\.(get|post|put|patch|delete|websocket)\(\s*$/i;
  const fastApiProgrammatic = /\b(?:self\.)?(?:app|router)\.(get|post|put|patch|delete)\(\s*["']([^"']+)["']\s*\)\s*\(\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*\)/i;
  const flaskDecorator = /^\s*@([a-zA-Z_][a-zA-Z0-9_]*)\.route\(\s*["']([^"']+)["']([^)]*)\)/;
  const djangoPathRx = /\b(?:path|re_path)\(\s*r?["']([^"']+)["']\s*,/;
  const drfRouterRx = /\b[a-zA-Z_][a-zA-Z0-9_]*\.register\(\s*r?["']([^"']+)["']\s*,/;
  const outboundPyStart = /\b(?:(?:self\.)?_?(?:httpx|requests|client|session|aiohttp|http_client)|(?:Async)?Client\(\))\.(get|post|put|patch|delete|request)\s*\(/i;
  const urllibCallStart = /\burllib\.request\.(?:urlopen|Request)\s*\(/;
  const pyTableRx = /^\s*(?:__tablename__|db_table)\s*=\s*["']([^"']+)["']/;

  // Tree-sitter Python AST extraction for SQLAlchemy / SQLModel entity columns, PKs, and FKs
  const astPyTables = extractPythonEntityTablesAst(content);
  const astPyTableNames = new Set<string>();
  for (const tbl of astPyTables) {
    astPyTableNames.add(tbl.table.toLowerCase());
    surfaces.push({
      surface_id: `table:${tbl.table}`,
      kind: "table",
      facet: "stores",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor: "python-orm",
      file: relFile,
      lines: [tbl.line, tbl.line],
      symbol: tbl.className,
      details: {
        table: tbl.table,
        ...(tbl.columns.length > 0
          ? {
              columns: tbl.columns.map((c) => c.name),
              column_defs: tbl.columns,
            }
          : {}),
      },
    });
  }

  const resolveLocalUrl = (name: string, callLine: number): string | undefined => {
    const trimmed = name.trim();
    if (!/^[a-zA-Z_]\w*$/.test(trimmed)) return undefined;
    const indent = lines[callLine]!.match(/^\s*/)?.[0] ?? "";
    let minIndent = indent.length;
    const assignment = new RegExp(`^\\s*${trimmed}\\s*(?::[^=]+)?(?:=|\\+=|-=|\\*=|/=)`);
    const literal = new RegExp(`^(\\s*)${trimmed}\\s*(?::[^=]+)?=\\s*f?(["'])([^"'\\\\]+)\\2\\s*(?:#.*)?$`);
    for (let j = callLine - 1; j >= 0; j--) {
      const previous = lines[j]!;
      if (!previous.trim() || previous.trimStart().startsWith("#")) continue;
      const previousIndent = previous.match(/^\s*/)?.[0] ?? "";
      if (/^\s*(?:async\s+)?(?:def|class)\s+/.test(previous)) break;
      if (previousIndent.length < minIndent) {
        minIndent = previousIndent.length;
      }
      if (!assignment.test(previous)) continue;
      if (previousIndent.length > minIndent) {
        // Assignment inside a sibling or nested branch: if same or deeper than call's enclosing block, treat as ambiguous
        if (previousIndent.length === indent.length) continue;
        return undefined;
      }
      const match = previous.match(literal);
      if (match && match[1]!.length <= minIndent) return match[3];
      return undefined;
    }
    return pyConstants.get(trimmed);
  };

  const emitPyOutbound = (method: string, rawArg: string, lineNum: number, extractor = "python-http-client") => {
    const cleanedArg = rawArg.trim().replace(/^url\s*=\s*/, "");
    const isBareIdent = /^[A-Za-z_][A-Za-z0-9_]*$/.test(cleanedArg);
    const target = isBareIdent
      ? (resolveLocalUrl(cleanedArg, lineNum - 1) ?? cleanedArg)
      : (extractUrlFromExpr(cleanedArg, lines, lineNum - 1, pyConstants) ?? cleanedArg.replace(/^f(?=["'])/, ""));
    const resolvedPath = normalizeRouteTarget(target);
    const host = extractUrlHost(target);
    surfaces.push({
      surface_id: resolvedPath
        ? `outbound:${method}:${resolvedPath}@${relFile}#L${lineNum}`
        : `outbound:${relFile}#L${lineNum}`,
      kind: "outbound_call",
      facet: "outbound_calls",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor,
      file: relFile,
      lines: [lineNum, lineNum],
      details: {
        method,
        ...(resolvedPath ? { path: resolvedPath } : { dynamic: true }),
        ...(host ? { host } : {}),
      },
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith("#")) continue;

    let mDec = line.match(fastApiDecorator);
    if (!mDec && fastApiMultiStart.test(line)) {
      const joined = lines.slice(i, Math.min(i + 5, lines.length)).join(" ");
      mDec = joined.match(/@([a-zA-Z_][a-zA-Z0-9_]*)\.(get|post|put|patch|delete|websocket)\(\s*(?:path\s*=\s*)?["']([^"']+)["']/i);
    }
    if (mDec) {
      const routerVar = mDec[1]!;
      const verb = mDec[2]!.toLowerCase();
      const rawPath = mDec[3]!;
      const prefix = routerPrefixes.get(routerVar) ?? (routerPrefixes.size === 0 ? fallbackRouterPrefix : "");
      const fullPath = prefix && !rawPath.startsWith(prefix) ? joinPaths(prefix, rawPath) : rawPath;
      let symbol: string | undefined;
      for (let j = i + 1; j < Math.min(i + 25, lines.length); j++) {
        const l = lines[j]!;
        const defMatch = l.match(/^\s*(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
        if (defMatch) {
          symbol = defMatch[1];
          break;
        }
        if (/^\s*class\s+/.test(l)) break;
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
        const pyContract = extractFastApiActionContract(lines, i, method, fullPath, pyDtoIndex);
        const noSchemaInSignature =
          pyContract.parameters.length === 0 && !pyContract.request_body && pyContract.responses.length === 0;
        surfaces.push({
          surface_id: `route:${method}:${fullPath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "fastapi",
          file: relFile,
          lines: [i + 1, i + 1],
          ...(symbol || pyContract.actionName ? { symbol: symbol ?? pyContract.actionName } : {}),
          details: {
            method,
            path: fullPath,
            ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
            ...(pyContract.parameters.length > 0 ? { parameters: pyContract.parameters } : {}),
            ...(pyContract.request_body ? { request_body: pyContract.request_body } : {}),
            ...(pyContract.responses.length > 0 ? { responses: pyContract.responses } : {}),
          },
        });
      }
      continue;
    }

    const mFlask = line.match(flaskDecorator);
    if (mFlask) {
      const routerVar = mFlask[1]!;
      const prefix = routerPrefixes.get(routerVar) ?? "";
      const routePath = prefix ? joinPaths(prefix, mFlask[2]!) : mFlask[2]!;
      const methodsMatch = mFlask[3]?.match(/methods\s*=\s*\[([^\]]+)\]/i);
      const methods = methodsMatch
        ? methodsMatch[1]!.split(",").map((x) => x.replace(/["'\s]/g, "").toUpperCase()).filter(Boolean)
        : ["GET"];
      for (const method of methods) {
        const flContract = extractFlaskActionContract(lines, i, method, routePath);
        surfaces.push({
          surface_id: `route:${method}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "flask",
          file: relFile,
          lines: [i + 1, i + 1],
          ...(flContract.actionName ? { symbol: flContract.actionName } : {}),
          details: {
            method,
            path: routePath,
            ...(flContract.parameters.length > 0 ? { parameters: flContract.parameters } : {}),
            ...(flContract.request_body ? { request_body: flContract.request_body } : {}),
            ...(flContract.responses.length > 0 ? { responses: flContract.responses } : {}),
          },
        });
      }
      continue;
    }

    // Django urls.py path()/re_path() & DRF router.register()
    if (relFile.endsWith("urls.py") || content.includes("urlpatterns")) {
      const mDjango = line.match(djangoPathRx);
      if (mDjango?.[1] !== undefined) {
        const cleanPath =
          "/" +
          mDjango[1]
            .replace(/^\^|\$$/g, "")
            .replace(/<(?:[a-z_]+:)?([a-zA-Z0-9_]+)>/g, "{$1}")
            .replace(/^\/+|\/+$/g, "");
        surfaces.push({
          surface_id: `route:ANY:${cleanPath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "django-urls",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { method: "ANY", path: cleanPath },
        });
        continue;
      }
      const mDrf = line.match(drfRouterRx);
      if (mDrf?.[1]) {
        const cleanPath = "/" + mDrf[1].replace(/^\/+/, "");
        surfaces.push({
          surface_id: `route:ANY:${cleanPath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "django-drf",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { method: "ANY", path: cleanPath },
        });
        continue;
      }
    }

    // SQLAlchemy / Django ORM table declarations (Tree-sitter AST first; regex fallback only if AST missed it)
    const mPyTable = line.match(pyTableRx);
    if (mPyTable?.[1] && !astPyTableNames.has(mPyTable[1].toLowerCase())) {
      surfaces.push({
        surface_id: `table:${mPyTable[1]}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "python-orm",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: mPyTable[1] },
      });
    }

    const mProgFastApi = line.match(fastApiProgrammatic);
    if (mProgFastApi) {
      const method = mProgFastApi[1]!.toUpperCase();
      const fullPath = mProgFastApi[2]!;
      const sym = mProgFastApi[3]!.split(".").pop();
      surfaces.push({
        surface_id: `route:${method}:${fullPath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "fastapi",
        file: relFile,
        lines: [i + 1, i + 1],
        ...(sym ? { symbol: sym } : {}),
        details: { method, path: fullPath },
      });
      continue;
    }

    // FastMCP tools: `@mcp.tool(...)` decorator or programmatic `self.mcp.tool("name")(fn)`
    const mMcpProg = line.match(/\b(?:self\.)?[a-zA-Z_][a-zA-Z0-9_]*\.tool\(\s*["']([^"']+)["']\s*\)\s*\(\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*\)/);
    if (mMcpProg?.[1]) {
      const toolName = mMcpProg[1];
      const sym = mMcpProg[2]?.split(".").pop();
      surfaces.push({
        surface_id: `route:MCP:/mcp/tools/${toolName}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "fastmcp",
        file: relFile,
        lines: [i + 1, i + 1],
        ...(sym ? { symbol: sym } : {}),
        details: { method: "MCP", path: `/mcp/tools/${toolName}`, tool: toolName },
      });
      continue;
    }
    const mMcpDec = line.match(/^\s*@[a-zA-Z_][a-zA-Z0-9_]*\.tool(?:\(\s*(?:name\s*=\s*)?(?:["']([^"']+)["'])?[^)]*\))?\s*$/);
    if (mMcpDec) {
      let fnSym: string | undefined;
      for (let j = i + 1; j < Math.min(i + 15, lines.length); j++) {
        const dm = lines[j]!.match(/^\s*(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
        if (dm) {
          fnSym = dm[1];
          break;
        }
        if (/^\s*class\s+/.test(lines[j]!)) break;
      }
      const toolName = mMcpDec[1] ?? fnSym;
      if (toolName) {
        surfaces.push({
          surface_id: `route:MCP:/mcp/tools/${toolName}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "fastmcp",
          file: relFile,
          lines: [i + 1, i + 1],
          ...(fnSym ? { symbol: fnSym } : {}),
          details: { method: "MCP", path: `/mcp/tools/${toolName}`, tool: toolName },
        });
      }
      continue;
    }

    // Gradio inbound UI / web routes: `gr.Blocks(...)`, `gr.ChatInterface(...)`, `gr.Interface(...)`
    const mGradio = line.match(/\b(?:gr|gradio)\.(Blocks|ChatInterface|Interface)\s*\(/);
    if (mGradio) {
      if (!surfaces.some(s => s.extractor === "gradio" && s.kind === "route")) {
        surfaces.push({
          surface_id: `route:GET:/`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "gradio",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { method: "GET", path: "/", gradio_component: mGradio[1]! },
        });
        surfaces.push({
          surface_id: `screen:/`,
          kind: "screen",
          facet: "screens",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "gradio",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { route: "/", gradio_component: mGradio[1]! },
        });
      }
    }

    // Multi-line Python HTTP client calls (requests, httpx, self._httpx, aiohttp, client, session)
    if (outboundPyStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 10, false);
      const mReq = expr.match(/\b(?:(?:self\.)?_?(?:httpx|requests|client|session|aiohttp|http_client)|(?:Async)?Client\(\))\.request\(\s*(?:method\s*=\s*)?["']([A-Z]+)["']\s*,\s*(?:url\s*=\s*)?([^,)]+)/i);
      if (mReq) {
        emitPyOutbound(mReq[1]!.toUpperCase(), mReq[2]!, i + 1);
        continue;
      }
      const mOut = expr.match(/\b((?:self\.)?_?(?:httpx|requests|client|session|aiohttp|http_client)|(?:Async)?Client\(\))\.(get|post|put|patch|delete)\(\s*([^,)]+)/i);
      if (mOut) {
        const pyRecv = mOut[1]!.toLowerCase();
        const isGenericClientRecv = /(?:^|\.)_?(?:client|session)$/.test(pyRecv);
        const hasPyHttpContext = /\b(?:requests|httpx|aiohttp|urllib3?|http\.client|ClientSession|AsyncClient|Session)\b/.test(content);
        if (!isGenericClientRecv || hasPyHttpContext) {
          emitPyOutbound(mOut[2]!.toUpperCase(), mOut[3]!, i + 1);
          continue;
        }
      }
    }

    // urllib.request.urlopen / urllib.request.Request
    if (urllibCallStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 8, false);
      const mUrllib = expr.match(/\burllib\.request\.(?:urlopen|Request)\(\s*([^,)]+)/);
      if (mUrllib?.[1]) {
        const mMethod = expr.match(/\bmethod\s*=\s*["']([A-Z]+)["']/i);
        emitPyOutbound((mMethod?.[1] ?? "GET").toUpperCase(), mUrllib[1], i + 1, "python-urllib");
      }
    }
  }

  surfaces.push(...extractPythonGraphqlAndCodeFirstSurfaces(content, lines, relFile, pkgRoot));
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
  nextPackage: boolean,
  generatedFiles: ReadonlySet<string>,
  readFile?: (p: string) => string | undefined,
  tsDtoIndex?: TsDtoIndex,
): SurfaceRecord[] {
  if (generatedFiles.has(relFile)) return [];
  const content = readFile ? (readFile(absFile) ?? fs.readFileSync(absFile, "utf8")) : fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];

  const normRel = relFile.replace(/\\/g, "/");
  const normPkg = pkgRoot.replace(/\\/g, "/");
  const relToPkg =
    normPkg === "." ? normRel : normRel.startsWith(normPkg + "/") ? normRel.slice(normPkg.length + 1) : normRel;

  const formatNextSegments = (rawPath: string): string => {
    const segs = rawPath
      .split("/")
      .filter((seg) => seg.length > 0 && !(seg.startsWith("(") && seg.endsWith(")")));
    return (
      "/" +
      segs
        .map((seg) =>
          seg
            .replace(/\[\[\.\.\.([^\]]+)\]\]/g, "{...$1}")
            .replace(/\[\.\.\.([^\]]+)\]/g, "{...$1}")
            .replace(/\[([^\]]+)\]/g, "{$1}"),
        )
        .join("/")
    );
  };

  // Next.js App Router route handlers: app/**/route.{ts,js} exporting GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS
  // Supports `export [async] function GET`, `export const GET = ...`, and `export { GET, POST }`
  const nextRouteMatch = relToPkg.match(/^(?:src\/)?app(\/.*)?\/route\.(?:ts|tsx|js|jsx|mjs|cjs)$/);
  if (nextRouteMatch) {
    const apiPath = formatNextSegments(nextRouteMatch[1] ?? "");
    const verbs = new Map<string, { line: number; symbol: string }>();
    const lineAt = (offset: number) => content.slice(0, offset).split("\n").length;
    for (const ev of content.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) {
      verbs.set(ev[1]!, { line: lineAt(ev.index!), symbol: ev[1]! });
    }
    for (const ev of content.matchAll(/export\s+(?:const|let|var)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) {
      verbs.set(ev[1]!, { line: lineAt(ev.index!), symbol: ev[1]! });
    }
    for (const ev of content.matchAll(/export\s+(?:const|let|var)\s*\{([^}]+)\}\s*=/g)) {
      for (const part of ev[1]!.split(",")) {
        const alias = part.trim().split(/\s*:\s*/);
        const exported = (alias[1] ?? alias[0] ?? "").trim();
        if (/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(exported)) {
          verbs.set(exported, { line: lineAt(ev.index!), symbol: exported });
        }
      }
    }
    for (const ev of content.matchAll(/export\s*\{([^}]+)\}/g)) {
      for (const part of ev[1]!.split(",")) {
        const alias = part.trim().split(/\s+as\s+/);
        const exported = (alias[1] ?? alias[0] ?? "").trim();
        if (/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(exported)) {
          verbs.set(exported, { line: lineAt(ev.index!), symbol: alias[0]!.trim() });
        }
      }
    }
    for (const [method, source] of verbs) {
      const tsContract = extractTsHandlerContract(lines, Math.max(0, source.line - 1), method, apiPath, tsDtoIndex);
      const noSchemaInSignature =
        tsContract.parameters.length === 0 && !tsContract.request_body && tsContract.responses.length === 0;
      surfaces.push({
        surface_id: `route:${method}:${apiPath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "nextjs-app-router",
        file: relFile,
        lines: [source.line, source.line],
        symbol: source.symbol,
        details: {
          method,
          path: apiPath,
          ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
          ...(tsContract.parameters.length > 0 ? { parameters: tsContract.parameters } : {}),
          ...(tsContract.request_body ? { request_body: tsContract.request_body } : {}),
          ...(tsContract.responses.length > 0 ? { responses: tsContract.responses } : {}),
        },
      });
    }
  }

  // Next.js App Router pages: app/**/page.{tsx,jsx,ts,js} -> screen:<route>
  const nextPageMatch = relToPkg.match(/^(?:src\/)?app(\/.*)?\/page\.(?:tsx|jsx|ts|js)$/);
  if (nextPageMatch) {
    const route = formatNextSegments(nextPageMatch[1] ?? "");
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

  // Next.js Pages Router API routes: pages/api/**/*.{ts,tsx,js,jsx}
  const pagesApiMatch = relToPkg.match(/^(?:src\/)?pages\/api\/(.+)\.(?:ts|tsx|js|jsx)$/);
  const exportsDefault = /\bexport\s+(?:default\b|\{[^}]*\bas\s+default\b)/.test(content);
  if (nextPackage && exportsDefault && pagesApiMatch) {
    const rawApi = pagesApiMatch[1]!.replace(/\/index$|^index$/, "");
    const apiPath = rawApi ? formatNextSegments(`/api/${rawApi}`) : "/api";
    const detectedMethods = new Set<string>();
    for (const mm of content.matchAll(/\bcase\s+["'](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["']\s*:/g)) {
      detectedMethods.add(mm[1]!.toUpperCase());
    }
    for (const mm of content.matchAll(/\b(?:req\.)?method\s*===?\s*["'](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["']/g)) {
      detectedMethods.add(mm[1]!.toUpperCase());
    }
    const methods = detectedMethods.size > 0 ? [...detectedMethods] : ["ANY"];
    for (const method of methods) {
      const tsContract = extractTsHandlerContract(lines, 0, method, apiPath, tsDtoIndex);
      const noSchemaInSignature =
        tsContract.parameters.length === 0 && !tsContract.request_body && tsContract.responses.length === 0;
      surfaces.push({
        surface_id: `route:${method}:${apiPath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "nextjs-pages-router",
        file: relFile,
        lines: [1, 1],
        details: {
          method,
          path: apiPath,
          ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
          ...(tsContract.parameters.length > 0 ? { parameters: tsContract.parameters } : {}),
          ...(tsContract.request_body ? { request_body: tsContract.request_body } : {}),
          ...(tsContract.responses.length > 0 ? { responses: tsContract.responses } : {}),
        },
      });
    }
  } else {
    // Next.js Pages Router screens: pages/**/*.{tsx,jsx,ts,js} (excluding _app, _document, _error, _* internals
    // and non-screen subcomponent/helper/hook/test directories commonly colocated under src/pages/ in React apps)
    const pagesScreenMatch = relToPkg.match(/^(?:src\/)?pages\/(.+)\.(tsx|jsx|ts|js)$/);
    if (nextPackage && exportsDefault && pagesScreenMatch) {
      const relPagePath = pagesScreenMatch[1]!;
      const ext = pagesScreenMatch[2]!;
      const segs = relPagePath.split("/");
      const baseName = segs[segs.length - 1] ?? "";
      const NON_SCREEN_DIRS = new Set([
        "components", "subcomponents", "hooks", "utils", "helpers", "cells", "dialogs", "modals",
        "forms", "types", "styles", "constants", "api", "services", "store", "state", "context",
        "contexts", "assets", "icons", "lib", "shared", "common", "partials", "fragments",
        "sections", "widgets", "tabs", "tests", "__tests__", "__mocks__", "fixtures", "stories",
        "queries", "mutations", "models", "schemas", "locales", "i18n",
      ]);
      const isInternal = segs.some((s) => s.startsWith("_"));
      const inNonScreenDir = segs.slice(0, -1).some((s) => NON_SCREEN_DIRS.has(s.toLowerCase()));
      const isNonScreenFile =
        /\.(?:test|spec|stories|story|styles|styled|css|scss|less|types|type|d|constants|const|utils|util|helpers|helper|hooks|hook|api|client|service|schema|mock|mocks|context|slice|reducer|selector|config|query|mutation|queries|mutations|model|models)$/i.test(baseName) ||
        /^use[A-Z]/.test(baseName);
      // Nested helper components inside pages/<PageName>/FooDialog.tsx are child blocks, not standalone routes
      const isNestedHelperComponent =
        segs.length >= 2 &&
        baseName.toLowerCase() !== "index" &&
        !baseName.startsWith("[") &&
        /(?:Dialog|Modal|Drawer|Cell|Button|Filter|Form|Menu|Tooltip|Icon|Badge|Card|Item|Row|Column|Header|Footer|Sidebar|Tab|Tabs|Accordion|Utils|Helper|Provider|Context|List|Table|Editor|Body|Panel|Banner|Section|Skeleton|Loader|Spinner|Popover|Flyout|Dropdown|Select|Input|Field|Toolbar|Navbar|Breadcrumb|Chip|Tag|Alert|Toast|EmptyState)$/i.test(baseName);
      // Plain .ts/.js files under pages/ without JSX or Next.js page exports are utility modules, not screens
      const isPlainUtilityModule =
        (ext === "ts" || ext === "js") &&
        !/\b(?:getServerSideProps|getStaticProps|getStaticPaths|createElement)\b|<[A-Z][A-Za-z0-9]*[\s/>]/.test(content);

      if (!isInternal && !inNonScreenDir && !isNonScreenFile && !isNestedHelperComponent && !isPlainUtilityModule) {
        const rawPage = relPagePath.replace(/\/index$|^index$/, "");
        const route = rawPage ? formatNextSegments(`/${rawPage}`) : "/";
        surfaces.push({
          surface_id: `screen:${route}`,
          kind: "screen",
          facet: "screens",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "nextjs-pages-router",
          file: relFile,
          lines: [1, 1],
          details: { route },
        });
      }
    }
  }

  // File-level string constants for URL resolution
  const tsConstants = new Map<string, string>();
  for (const l of lines) {
    const cm = l.match(/^\s*(?:export\s+)?(?:const|let)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?::\s*string)?\s*=\s*[`"']([^`"'\n]+)[`"']/);
    if (cm?.[1] && cm[2] && (cm[2].startsWith("/") || /^https?:\/\//i.test(cm[2]) || cm[2].includes("${"))) {
      tsConstants.set(cm[1], cm[2]);
    }
  }

  // Resolve literal, same-file mounts from the application down to each router.
  // Keep each registration: one router can serve more than one URL prefix.
  const localRouters = new Set(Array.from(
    content.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:express\.)?Router\s*\(/g),
    match => match[1]!,
  ));
  const appRoots = new Set(Array.from(
    content.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*express\s*\(/g),
    match => match[1]!,
  ));
  const mounts = new Map<string, { parent: string; prefix: string; line: number }[]>();
  const mountPattern = /\b([\w$]+)\.use\(\s*["'](\/[^"']*)["']\s*,\s*([\w$]+)\s*\)/g;
  for (const [index, source] of lines.entries()) {
    if (/^\s*(?:\/\/|\*)/.test(source)) continue;
    for (const match of source.matchAll(mountPattern)) {
      const child = match[3]!;
      const entries = mounts.get(child) ?? [];
      entries.push({ parent: match[1]!, prefix: match[2]!, line: index + 1 });
      mounts.set(child, entries);
    }
  }
  function routerMounts(receiver: string, ancestors = new Set<string>()): { path: string; lines: number[] }[] {
    if (ancestors.has(receiver)) return [];
    const registrations = mounts.get(receiver);
    if (!registrations) {
      const isRoot = appRoots.has(receiver) || (!localRouters.has(receiver) && /^(?:app|server|fastify)$/i.test(receiver));
      return isRoot ? [{ path: "", lines: [] }] : [];
    }
    const visited = new Set(ancestors).add(receiver);
    return registrations.flatMap(mount => routerMounts(mount.parent, visited).map(parent => ({
      path: joinPaths(parent.path, mount.prefix),
      lines: [...parent.lines, mount.line],
    })));
  }

  // NestJS @Controller("prefix") + @Get/@Post...
  const ctrlMatch = content.match(/@Controller\(\s*["']([^"']*)["']\s*\)/);
  const nestPrefix = ctrlMatch?.[1] ? (ctrlMatch[1].startsWith("/") ? ctrlMatch[1] : `/${ctrlMatch[1]}`) : "";
  const nestRouteRx = /^\s*@(Get|Post|Put|Patch|Delete)\(\s*(?:["']([^"']*)["'])?\s*\)/;
  const isRestDataSource = /\bextends\s+RESTDataSource\b/.test(content);

  const reactRoute = /<Route\b[^>]*\bpath\s*=\s*["']([^"']+)["']/;
  const expressRoute = /\b([a-zA-Z_$][a-zA-Z0-9_$]*)\.(get|post|put|patch|delete|all|use)\(\s*["'](\/[^"']*)["']/i;
  // Match only global/browser/undici fetch calls, excluding member `.fetch()` on tRPC utils or Hono apps (`utils.*.fetch`, `app.fetch`)
  const fetchCallStart = /(?:^|[^\w$.])(?:(?:globalThis|window|self|undici)\.)?fetch(?:<[^()\n]+>)?\s*\(/;
  const fetchMethodDef = /(?:^|[\s.])(?:async\s+)?function\s+fetch\b|\bfetch\s*\([^)]*\)\s*(?::\s*[^={\n]+)?\{/;
  const axiosKyStart = /\b(?:axios|ky|got|superagent|apiClient|httpClient|httpService|this\.httpService|this\.http)\.(get|post|put|patch|delete)(?:<[^()\n]+>)?\s*\(/i;
  const axiosConfigStart = /\baxios(?:\.request)?(?:<[^()\n]+>)?\s*\(\s*\{/;
  const restDataSourceStart = /\bthis\.(get|post|put|patch|delete)(?:<[^()\n]+>)?\s*\(/;
  const wsCall = /\bnew\s+WebSocket\(/;

  // Hono router & basePath tracking (including @hono/zod-openapi OpenAPIHono & createRoute)
  const isHonoFile = /\bnew\s+(?:OpenAPI)?Hono\b|from\s+['"](?:@hono\/|hono(?:\/[^'"]*)?['"])/.test(content);
  const honoBasePaths = new Map<string, string>();
  const honoMounts = new Map<string, string>();
  const honoOpenApiRoutes = new Map<string, { method: string; path: string; request_body?: Record<string, unknown>; responses?: Record<string, unknown>[] }>();
  if (isHonoFile) {
    for (const hm of content.matchAll(/\b(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*new\s+(?:OpenAPI)?Hono(?:<[^()]*>)?\s*\([^)]*\)(?:\s*\.basePath\(\s*["']([^"']+)["']\s*\))?/g)) {
      honoBasePaths.set(hm[1]!, hm[2] ?? "");
    }
    for (const bm of content.matchAll(/\b([\w$]+)\s*=\s*([\w$]+)\.basePath\(\s*["']([^"']+)["']\s*\)/g)) {
      const parent = honoBasePaths.get(bm[2]!) ?? "";
      honoBasePaths.set(bm[1]!, parent ? joinPaths(parent, bm[3]!) : bm[3]!);
    }
    for (const rm of content.matchAll(/\b([\w$]+)\.route\(\s*["']([^"']+)["']\s*,\s*([\w$]+)/g)) {
      const parentPrefix = honoBasePaths.get(rm[1]!) ?? "";
      const fullMount = parentPrefix ? joinPaths(parentPrefix, rm[2]!) : rm[2]!;
      honoMounts.set(rm[3]!, fullMount);
    }
    for (const cm of content.matchAll(/\b(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*createRoute\s*\(\s*\{([\s\S]{0,2500}?)\n\}\)/g)) {
      const body = cm[2]!;
      const mm = body.match(/\bmethod\s*:\s*['"]([a-zA-Z]+)['"]/);
      const pm = body.match(/\bpath\s*:\s*['"]([^'"]+)['"]/);
      if (mm?.[1] && pm?.[1]) {
        const reqIdx = body.indexOf("request:");
        const respIdx = body.indexOf("responses:");
        let reqBody: Record<string, unknown> | undefined;
        if (reqIdx >= 0) {
          const reqSlice = body.slice(reqIdx, respIdx > reqIdx ? respIdx : reqIdx + 900);
          const reqSchemaName = reqSlice.match(/\bschema\s*:\s*([A-Z][A-Za-z0-9_]*|[a-z][A-Za-z0-9_]*Schema)\b/)?.[1];
          if (reqSchemaName) {
            const dto = tsDtoIndex?.byName.get(reqSchemaName)?.[0] ?? tsDtoIndex?.byName.get(reqSchemaName.replace(/Schema$/, ""))?.[0];
            reqBody = { content_type: "application/json", required: true, schema_name: reqSchemaName, fields: dto?.fields ?? [] };
          }
        }
        const resps: Record<string, unknown>[] = [];
        if (respIdx >= 0) {
          const respSlice = body.slice(respIdx);
          for (const rm of respSlice.matchAll(/\b(2\d\d|4\d\d)\s*:\s*\{[\s\S]{0,300}?\bschema\s*:\s*(?:apiSuccessSchema\s*\(\s*)?([A-Z][A-Za-z0-9_]*|[a-z][A-Za-z0-9_]*Schema)\b/g)) {
            const st = rm[1]!;
            const sName = rm[2]!;
            if (resps.some((r) => r.status === st)) continue;
            const dto = tsDtoIndex?.byName.get(sName)?.[0] ?? tsDtoIndex?.byName.get(sName.replace(/Schema$/, ""))?.[0];
            resps.push({ status: st, description: st.startsWith("2") ? "OK" : "Error", content_type: "application/json", schema_name: sName, fields: dto?.fields ?? [] });
          }
        }
        honoOpenApiRoutes.set(cm[1]!, {
          method: mm[1].toUpperCase(),
          path: pm[1],
          ...(reqBody ? { request_body: reqBody } : {}),
          ...(resps.length > 0 ? { responses: resps } : {}),
        });
      }
    }
  }
  let activeHonoVar: string | undefined;
  const hasTsGrpcImport =
    /(?:from\s+|require\s*\(\s*)["'](?:@grpc\/|@connectrpc\/|nice-grpc|grpc(?=["'/-])|[^"']*[_/-]grpc(?:[_/-]|(?=["'])))/.test(content);
  const NON_GRPC_TS_CLIENT_RX =
    /^(?:Query|TRPC|Trpc|GraphQL|Apollo|S3|SES|Plain|Stripe|Http|HTTP|WebSocket|Prisma|Redis|Mongo|Cosmos|Storage|PubSub|OAuth2?|Api|API|Fetch|Axios|Supabase|Firebase|OpenAI|Anthropic|Socket|Mqtt|Amqp|Kafka|Nats|Elasticsearch|OpenSearch|Elastic|ClickHouse|Sql|Db|Database|Cache|Auth|Mail|Email|Smtp)$/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

    // Hono routes: `app.get("/path", ...)`, `new Hono().post("/path", ...)`, chained `.get("/path", ...)`, `.openapi(routeDef, ...)`, and `.route("/prefix", sub)`
    if (isHonoFile) {
      const mHonoAssign = line.match(/\b(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*new\s+(?:OpenAPI)?Hono\b/);
      if (mHonoAssign) activeHonoVar = mHonoAssign[1];

      const mHonoOpenApi = line.match(/\b([\w$]+)\.openapi\(\s*([\w$]+)\s*,/);
      if (mHonoOpenApi) {
        const routeDef = honoOpenApiRoutes.get(mHonoOpenApi[2]!);
        if (routeDef) {
          const receiver = mHonoOpenApi[1]!;
          const prefix = honoMounts.get(receiver) ?? honoBasePaths.get(receiver) ?? "";
          const normSub = normalizeRouteTarget(routeDef.path) ?? (routeDef.path.startsWith("/") ? routeDef.path : `/${routeDef.path}`);
          const routePath = prefix ? joinPaths(prefix, normSub) : normSub;
          const method = routeDef.method === "ALL" ? "ANY" : routeDef.method;
          surfaces.push({
            surface_id: `route:${method}:${routePath}`,
            kind: "route",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "hono",
            file: relFile,
            lines: [i + 1, i + 1],
            symbol: mHonoOpenApi[2]!,
            details: {
              method,
              path: routePath,
              openapi_route: mHonoOpenApi[2]!,
              ...(routeDef.request_body ? { request_body: routeDef.request_body } : {}),
              ...(routeDef.responses && routeDef.responses.length > 0 ? { responses: routeDef.responses } : {}),
            },
          });
          continue;
        }
      }

      const mHonoRoute =
        line.match(/\b([\w$]+)\.(get|post|put|patch|delete|all)\(\s*([`"'][^`"'\n]+[`"'])/i) ??
        (activeHonoVar ? line.match(/^\s*\.(get|post|put|patch|delete|all)\(\s*([`"'][^`"'\n]+[`"'])/i) : null);
      if (mHonoRoute) {
        const isChained = mHonoRoute.length === 3;
        const receiver = isChained ? activeHonoVar! : mHonoRoute[1]!;
        const rawVerb = (isChained ? mHonoRoute[1]! : mHonoRoute[2]!).toUpperCase();
        const rawPathExpr = isChained ? mHonoRoute[2]! : mHonoRoute[3]!;
        if (isChained || honoBasePaths.has(receiver) || honoMounts.has(receiver) || /^(?:app|router|hono)$/i.test(receiver)) {
          const resolvedRaw = extractUrlFromExpr(rawPathExpr, lines, i, tsConstants) ?? rawPathExpr.replace(/^[`"']|[`"']$/g, "");
          const normSub = normalizeRouteTarget(resolvedRaw) ?? (resolvedRaw.startsWith("/") ? resolvedRaw : `/${resolvedRaw}`);
          const prefix = honoMounts.get(receiver) ?? honoBasePaths.get(receiver) ?? "";
          const routePath = prefix ? joinPaths(prefix, normSub) : normSub;
          const method = rawVerb === "ALL" ? "ANY" : rawVerb;
          const tsContract = extractTsHandlerContract(lines, i, method, routePath, tsDtoIndex);
          surfaces.push({
            surface_id: `route:${method}:${routePath}`,
            kind: "route",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "hono",
            file: relFile,
            lines: [i + 1, i + 1],
            details: {
              method,
              path: routePath,
              ...(tsContract.parameters.length > 0 ? { parameters: tsContract.parameters } : {}),
              ...(tsContract.request_body ? { request_body: tsContract.request_body } : {}),
              ...(tsContract.responses.length > 0 ? { responses: tsContract.responses } : {}),
            },
          });
          continue;
        }
      }

      // Hono `.route("/api/auth", authRouter)` mount registration when subRouter is imported from another file
      const mHonoMount = line.match(/\b([\w$]+)\.route\(\s*["'](\/[^"']*)["']\s*,\s*([\w$]+)/);
      if (mHonoMount && !honoBasePaths.has(mHonoMount[3]!)) {
        const parentPrefix = honoBasePaths.get(mHonoMount[1]!) ?? "";
        const mountPath = parentPrefix ? joinPaths(parentPrefix, mHonoMount[2]!) : mHonoMount[2]!;
        surfaces.push({
          surface_id: `route:ANY:${mountPath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "hono",
          file: relFile,
          lines: [i + 1, i + 1],
          symbol: mHonoMount[3]!,
          details: { method: "ANY", path: mountPath, mount_target: mHonoMount[3]! },
        });
      }
    }

    // Node.js @grpc/grpc-js server: `server.addService(pkg.PaymentService.service, { charge, ... })`
    if (/\.addService\s*\(/.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 8, true);
      const mAddSvc = expr.match(/\.addService\s*\(\s*([a-zA-Z0-9_.$]+?)\.service\s*,\s*(\{[^}]*\}|[a-zA-Z_$][\w$.]*)/);
      if (mAddSvc?.[1]) {
        const svcName = mAddSvc[1].split(".").pop()!;
        const implArg = mAddSvc[2] ?? "";
        const rpcNames: string[] = [];
        if (implArg.startsWith("{")) {
          const inner = implArg.slice(1, -1);
          for (const part of inner.split(",")) {
            const key = part.trim().split(":")[0]?.trim();
            if (key && /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)) rpcNames.push(key);
          }
        }
        if (rpcNames.length > 0) {
          for (const rpc of rpcNames) {
            const rpcPath = `/${svcName}/${rpc}`;
            surfaces.push({
              surface_id: `route:gRPC:${rpcPath}`,
              kind: "route",
              facet: "interfaces",
              package_root: pkgRoot,
              denominator: "source_heuristic",
              extractor: "ts-grpc-server",
              file: relFile,
              lines: [i + 1, i + 1],
              symbol: `${svcName}.${rpc}`,
              details: { method: "gRPC", path: rpcPath, service: svcName, rpc },
            });
          }
        } else {
          surfaces.push({
            surface_id: `route:gRPC:/${svcName}`,
            kind: "route",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "ts-grpc-server",
            file: relFile,
            lines: [i + 1, i + 1],
            symbol: svcName,
            details: { method: "gRPC", path: `/${svcName}`, service: svcName },
          });
        }
      }
    }

    // Node.js @grpc/grpc-js client: `new AdServiceClient(AD_ADDR, ...)`
    const mGrpcJsClient = line.match(/\bnew\s+(?:[a-zA-Z_$][\w$.]*\.)?([A-Z][a-zA-Z0-9_]+)Client\s*\(/);
    if (
      mGrpcJsClient?.[1] &&
      !NON_GRPC_TS_CLIENT_RX.test(mGrpcJsClient[1]) &&
      (hasTsGrpcImport || /(?:Service|Grpc)$/.test(mGrpcJsClient[1]))
    ) {
      const svcName = mGrpcJsClient[1];
      surfaces.push({
        surface_id: `outbound:gRPC:/${svcName}@${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "ts-grpc-client",
        file: relFile,
        lines: [i + 1, i + 1],
        symbol: svcName,
        details: { method: "gRPC", path: `/${svcName}`, service: svcName, client_kind: "grpc-client" },
      });
    }

    if (ctrlMatch) {
      const mNest = line.match(nestRouteRx);
      if (mNest) {
        const method = mNest[1]!.toUpperCase();
        const routePath = joinPaths(nestPrefix, mNest[2] ?? "");
        const nestContract = extractNestActionContract(lines, i, method, routePath, tsDtoIndex);
        const noSchemaInSignature =
          nestContract.parameters.length === 0 && !nestContract.request_body && nestContract.responses.length === 0;
        surfaces.push({
          surface_id: `route:${method}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "nestjs",
          file: relFile,
          lines: [i + 1, i + 1],
          ...(nestContract.actionName ? { symbol: nestContract.actionName } : {}),
          details: {
            method,
            path: routePath,
            ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
            ...(nestContract.parameters.length > 0 ? { parameters: nestContract.parameters } : {}),
            ...(nestContract.request_body ? { request_body: nestContract.request_body } : {}),
            ...(nestContract.responses.length > 0 ? { responses: nestContract.responses } : {}),
          },
        });
        continue;
      }
    }

    const mExpr = line.match(expressRoute);
    if (mExpr && (/^(?:app|router|fastify|server)$/i.test(mExpr[1]!) || mounts.has(mExpr[1]!) || localRouters.has(mExpr[1]!) || appRoots.has(mExpr[1]!))) {
      const receiver = mExpr[1]!;
      const rawVerb = mExpr[2]!.toUpperCase();
      // A middleware mount supplies a prefix, not a second terminal endpoint.
      // The tRPC adapter explicitly serves the mounted RPC wildcard.
      if (rawVerb === "USE" && !/,[\s]*trpcServer\s*\(/.test(line.slice(mExpr.index))) continue;
      const method = rawVerb === "USE" || rawVerb === "ALL" ? "ANY" : rawVerb;
      const paths = routerMounts(receiver);
      for (const mount of paths.length ? paths : [{ path: "", lines: [] }]) {
        const routePath = mount.path ? joinPaths(mount.path, mExpr[3]!) : mExpr[3]!;
        const tsContract = extractTsHandlerContract(lines, i, method, routePath, tsDtoIndex);
        const hasSchemaInSignature =
          Boolean(tsContract.request_body) ||
          tsContract.responses.some(
            (resp) => (Array.isArray(resp.fields) && resp.fields.length > 0) || Boolean(resp.schema_name),
          );
        const noSchemaInSignature = !hasSchemaInSignature;
        surfaces.push({
          surface_id: `route:${method}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "ts-router",
          file: relFile,
          lines: [i + 1, i + 1],
          details: {
            method, path: routePath,
            ...(mount.lines.length ? { mount_lines: mount.lines } : {}),
            ...(!paths.length ? { unresolved_mount: true } : {}),
            ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
            ...(tsContract.parameters.length > 0 ? { parameters: tsContract.parameters } : {}),
            ...(tsContract.request_body ? { request_body: tsContract.request_body } : {}),
            ...(tsContract.responses.length > 0 ? { responses: tsContract.responses } : {}),
          },
        });
      }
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

    if (!fetchMethodDef.test(line) && fetchCallStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 15, true);
      const mFetchStart = expr.match(/(?:^|[^\w$.])(?:(?:globalThis|window|self|undici)\.)?fetch(?:<[^()]+>)?\s*\(/);
      const openParenIdx = mFetchStart ? mFetchStart.index! + mFetchStart[0].length - 1 : -1;
      const arg = openParenIdx >= 0 ? extractFirstCallArg(expr, openParenIdx) : undefined;
      if (arg) {
        const mMethod = expr.match(/\bmethod\s*:\s*["']([A-Z]+)["']/i);
        const method = mMethod?.[1]?.toUpperCase();
        const resolvedRaw = extractUrlFromExpr(arg, lines, i, tsConstants);
        let normPath = resolvedRaw ? normalizeRouteTarget(resolvedRaw) : undefined;
        // Resolve relative static asset paths like `'config.json'` or `'./images.json'`
        if (!normPath && resolvedRaw && /^(?:\.\/)?[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\.[a-z0-9]{2,5}$/i.test(resolvedRaw)) {
          normPath = `/${resolvedRaw.replace(/^\.\//, "")}`;
        }
        const host = resolvedRaw ? extractUrlHost(resolvedRaw) : undefined;
        if (resolvedRaw && (normPath || host)) {
          const effMethod = method ?? "GET";
          surfaces.push({
            surface_id: normPath
              ? `outbound:${effMethod}:${normPath}@${relFile}#L${i + 1}`
              : `outbound:${effMethod}:${host}@${relFile}#L${i + 1}`,
            kind: "outbound_call",
            facet: "outbound_calls",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "ts-fetch",
            file: relFile,
            lines: [i + 1, i + 1],
            details: {
              method: effMethod,
              target: resolvedRaw,
              ...(normPath ? { path: normPath } : {}),
              ...(host ? { host } : {}),
            },
          });
        } else if (!relFile.endsWith("fetcher.ts")) {
          surfaces.push({
            surface_id: `outbound:fetch-dynamic:${relFile}#L${i + 1}`,
            kind: "outbound_call",
            facet: "outbound_calls",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "ts-fetch",
            file: relFile,
            lines: [i + 1, i + 1],
            details: { dynamic: true, ...(method ? { method } : {}) },
          });
        }
      }
    }

    if (axiosKyStart.test(line) || (isRestDataSource && restDataSourceStart.test(line))) {
      const expr = collectMultiLineExpr(lines, i, 10, true);
      const mAxios = expr.match(
        /\b(?:axios|ky|got|superagent|apiClient|httpClient|httpService|this\.httpService|this\.http|this)\.(get|post|put|patch|delete)(?:<[^()]+>)?\s*\(\s*([^,)]+)/i,
      );
      if (mAxios) {
        const method = mAxios[1]!.toUpperCase();
        const rawArg = mAxios[2]!.trim();
        const resolvedRaw = extractUrlFromExpr(rawArg, lines, i, tsConstants);
        const normPath = resolvedRaw ? normalizeRouteTarget(resolvedRaw) : undefined;
        const host = resolvedRaw ? extractUrlHost(resolvedRaw) : undefined;
        surfaces.push({
          surface_id: normPath
            ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}`
            : `outbound:http-client:${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: isRestDataSource && restDataSourceStart.test(line) ? "apollo-rest-datasource" : "ts-http-client",
          file: relFile,
          lines: [i + 1, i + 1],
          details: {
            method,
            ...(normPath ? { path: normPath } : { dynamic: true }),
            ...(host ? { host } : {}),
          },
        });
      }
    } else if (axiosConfigStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 12, true);
      const mUrl = expr.match(/\burl\s*:\s*([^,}\n]+)/);
      if (mUrl?.[1]) {
        const mMethod = expr.match(/\bmethod\s*:\s*["']([A-Z]+)["']/i);
        const method = (mMethod?.[1] ?? "GET").toUpperCase();
        const resolvedRaw = extractUrlFromExpr(mUrl[1].trim(), lines, i, tsConstants);
        const normPath = resolvedRaw ? normalizeRouteTarget(resolvedRaw) : undefined;
        const host = resolvedRaw ? extractUrlHost(resolvedRaw) : undefined;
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
          details: {
            method,
            ...(normPath ? { path: normPath } : { dynamic: true }),
            ...(host ? { host } : {}),
          },
        });
      }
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

    // GraphQL clients: graphql-request (new GraphQLClient / standalone request()), ApolloClient ({ uri }), createHttpLink / new HttpLink ({ uri }), urql (createClient({ url })), and GraphQL wrapper helpers (createGqlQuery / graphqlFetch / gqlFetch)
    // Supports multiline calls by inspecting up to 12 lines ahead when a client constructor starts on this line.
    const isGraphqlCtor =
      !/\bfunction\s+(?:createGqlQuery|graphqlFetch|gqlFetch|fetchGraphQuery)\b/.test(line) &&
      /\b(?:new\s+GraphQLClient|new\s+ApolloClient|createHttpLink|new\s+HttpLink|createGqlQuery|graphqlFetch|gqlFetch|fetchGraphQuery)\s*(?:<[^()\n]+>)?\s*\(|\binitGraphQLTada\s*(?:<|\()/.test(line);
    const isGraphqlRequestImport =
      /\brequest\s*(?:<[^()\n]+>)?\s*\(/.test(line) &&
      /from\s+['"]graphql-request['"]/.test(content);
    if (isGraphqlCtor || isGraphqlRequestImport) {
      const gqlSnippet = lines.slice(i, Math.min(lines.length, i + 12)).join(" ");
      const mGqlClient =
        gqlSnippet.match(/\bnew\s+GraphQLClient\(\s*([`"'][^`"']+[`"']|[a-zA-Z_$][a-zA-Z0-9_$.]*)/) ??
        gqlSnippet.match(/\b(?:new\s+ApolloClient|createHttpLink|new\s+HttpLink)\(\s*\{[^}]*\buri\s*:\s*([`"'][^`"']+[`"']|[a-zA-Z_$][a-zA-Z0-9_$.]*)/) ??
        gqlSnippet.match(/\b(?:createGqlQuery|graphqlFetch|gqlFetch)\s*(?:<[^()]+>)?\(\s*\{[^}]*\b(?:apiUrl|url|uri|endpoint)\s*:\s*([`"'][^`"']+[`"']|[a-zA-Z_$][a-zA-Z0-9_$.]*)/) ??
        (isGraphqlRequestImport ? gqlSnippet.match(/\brequest\s*(?:<[^()]+>)?\(\s*([`"'][^`"']+[`"']|[a-zA-Z_$][a-zA-Z0-9_$.]*)/) : null);

      // Even if a GraphQL wrapper/client call uses a variable or default config URL (e.g. createGqlQuery({ clientName })),
      // it is still a concrete POST /graphql call.
      let rawUrl = mGqlClient?.[1]?.replace(/^[`"']|[`"']$/g, "") ?? "";
      if (rawUrl && !/^https?:\/\//i.test(rawUrl) && !rawUrl.startsWith("/")) {
        const localResolved = resolveLocalUrlVar(lines, i, rawUrl);
        if (localResolved) {
          rawUrl = localResolved;
        } else {
          const escapedId = rawUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const exactConst = content.match(new RegExp(`\\bconst\\s+${escapedId}\\s*=\\s*[\`"'](https?:\\/\\/[^\`"']+)[\`"']`));
          if (exactConst?.[1]) {
            rawUrl = exactConst[1];
          } else {
            const constUrlMatch = content.match(/\bconst\s+[A-Z0-9_]*URL[A-Z0-9_]*\s*=\s*[`"'](https?:\/\/[^`"']+)[`"']/);
            if (constUrlMatch?.[1]) rawUrl = constUrlMatch[1];
          }
        }
      }
      // Avoid emitting duplicate surfaces when ApolloClient wraps a createHttpLink/HttpLink in the same file
      const isApolloWithoutUri = /\bnew\s+ApolloClient\s*\(/.test(line) && !mGqlClient;
      if (!isApolloWithoutUri || !/\b(?:createHttpLink|new\s+HttpLink)\s*\(/.test(content)) {
        const resolvedPath = rawUrl ? normalizeRouteTarget(rawUrl) : undefined;
        const normPath = resolvedPath ?? "/graphql";
        const host = rawUrl ? extractUrlHost(rawUrl) : undefined;
        surfaces.push({
          surface_id: `outbound:POST:${normPath}@${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "ts-graphql-client",
          file: relFile,
          lines: [i + 1, i + 1],
          details: {
            method: "POST",
            path: normPath,
            ...(host ? { host, url: rawUrl } : {}),
            client_kind: "graphql-client",
          },
        });
      }
    }
  }

  // @trpc/server procedures (`.query(...)` / `.mutation(...)` and `.meta({ openapi: { method, path } })`)
  if (
    /\b(?:Procedure|publicProcedure|protectedProcedure|authenticatedProcedure|adminProcedure|procedure)\b/.test(content) &&
    /\.(?:query|mutation)\s*\(/.test(content)
  ) {
    const lineAt = (offset: number) => content.slice(0, offset).split("\n").length;
    // 1. OpenAPI-exposed tRPC procedures via `.meta({ openapi: { method, path } })`
    const openApiRx = /openapi\s*:\s*\{[^}]*?\bmethod\s*:\s*['"]([A-Z]+)['"][^}]*?\bpath\s*:\s*['"]([^'"]+)['"]|openapi\s*:\s*\{[^}]*?\bpath\s*:\s*['"]([^'"]+)['"][^}]*?\bmethod\s*:\s*['"]([A-Z]+)['"]/g;
    const seenTrpcOpenApi = new Set<string>();
    let om: RegExpExecArray | null;
    while ((om = openApiRx.exec(content)) !== null) {
      const method = (om[1] ?? om[4] ?? "POST").toUpperCase();
      const rawPath = om[2] ?? om[3] ?? "";
      if (!rawPath) continue;
      const routePath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
      const key = `${method}:${routePath}`;
      if (seenTrpcOpenApi.has(key)) continue;
      seenTrpcOpenApi.add(key);
      const lineNum = lineAt(om.index);
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "trpc-openapi",
        file: relFile,
        lines: [lineNum, lineNum],
        details: { method, path: routePath },
      });
    }
    // 2. Named tRPC procedures: `export const createDoc = authenticatedProcedure...mutation(` or `getUser: publicProcedure...query(`
    const procRx = /(?:export\s+const\s+([a-zA-Z_$][\w$]*)\s*=|([a-zA-Z_$][\w$]*)\s*:)\s*[a-zA-Z_$][\w$]*[Pp]rocedure\b[\s\S]{0,600}?\.(query|mutation)\s*\(/g;
    const seenTrpcProc = new Set<string>();
    let pm: RegExpExecArray | null;
    while ((pm = procRx.exec(content)) !== null) {
      const procName = pm[1] ?? pm[2];
      const procKind = pm[3]!;
      if (!procName || seenTrpcProc.has(procName)) continue;
      seenTrpcProc.add(procName);
      const method = procKind === "mutation" ? "POST" : "GET";
      const routePath = `/trpc/${procName}`;
      const lineNum = lineAt(pm.index);
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "trpc-server",
        file: relFile,
        lines: [lineNum, lineNum],
        symbol: procName,
        details: { method, path: routePath, procedure: procName, procedure_kind: procKind },
      });
    }
  }

  // @ts-rest contracts & routers (`@ts-rest/core`, `initContract()`, `c.router({ ... })`)
  if (/@ts-rest\/|initContract\s*\(/.test(content)) {
    const lineAt = (offset: number) => content.slice(0, offset).split("\n").length;
    const tsRestRx = /\bmethod\s*:\s*['"](GET|POST|PUT|PATCH|DELETE)['"][\s\S]{0,160}?\bpath\s*:\s*['"](\/[^'"]+)['"]|\bpath\s*:\s*['"](\/[^'"]+)['"][\s\S]{0,160}?\bmethod\s*:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/g;
    const seenTsRest = new Set<string>();
    let tm: RegExpExecArray | null;
    while ((tm = tsRestRx.exec(content)) !== null) {
      const method = (tm[1] ?? tm[4] ?? "GET").toUpperCase();
      const routePath = tm[2] ?? tm[3] ?? "";
      if (!routePath) continue;
      const key = `${method}:${routePath}`;
      if (seenTsRest.has(key)) continue;
      seenTsRest.add(key);
      const lineNum = lineAt(tm.index);
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "ts-rest",
        file: relFile,
        lines: [lineNum, lineNum],
        details: { method, path: routePath },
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

  surfaces.push(...extractTsJsGraphqlAndCodeFirstSurfaces(content, lines, relFile, pkgRoot));
  return surfaces;
}

// ── 4. Rust ──────────────────────────────────────────────────────────────────

function extractRustSurfaces(absFile: string, relFile: string, pkgRoot: string, crateName: string): SurfaceRecord[] {
  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];

  const isLibRs = relFile.endsWith("/src/lib.rs") || relFile === "src/lib.rs";
  const isAwcFile = /\bawc::/.test(content);
  const httpExtractor = isAwcFile ? "rust-awc" : "rust-reqwest";
  const httpFallbackPrefix = isAwcFile ? "awc" : "reqwest";
  const pubModRx = /^\s*pub\s+mod\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*;/;
  const actixRocketAttr = /^\s*#\[(get|post|put|patch|delete)\(\s*"([^"]+)"/i;
  const axumRouteStart = /\.route\s*\(/;
  const reqwestVerbStart = /\b(?:reqwest|client|http_client)\s*\.\s*(get|post|put|patch|delete)\s*\(/i;
  const reqwestReqStart = /\b(?:reqwest|client|http_client)\s*\.\s*request\s*\(/i;
  const reqwestFnStart = /\breqwest::get\s*\(/;

  // Collect Rust string constants (`const URL: &str = "...";`)
  const rustConsts = new Map<string, string>();
  for (const l of lines) {
    const cm = l.match(/\b(?:const|static)\s+([A-Z_][A-Z0-9_]*)\s*:\s*&str\s*=\s*"([^"\n]+)"/);
    if (cm?.[1] && cm[2]) rustConsts.set(cm[1], cm[2]);
  }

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

    // Multi-line Axum `.route("/orders", get(list).post(create))` and Actix `.route("/orders", web::post().to(...))`
    if (axumRouteStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 8, false);
      const mPath = expr.match(/\.route\s*\(\s*"([^"]+)"\s*,([\s\S]*)/);
      if (mPath?.[1] && mPath[2]) {
        const routePath = mPath[1];
        const rest = mPath[2];
        const verbSet = new Set<string>();
        for (const vm of rest.matchAll(/(?:web::|routing::|\b|\.)(get|post|put|patch|delete)\s*\(/gi)) {
          verbSet.add(vm[1]!.toUpperCase());
        }
        for (const method of verbSet) {
          surfaces.push({
            surface_id: `route:${method}:${routePath}`,
            kind: "route",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: rest.includes("web::") ? "rust-actix" : "rust-axum",
            file: relFile,
            lines: [i + 1, i + 1],
            details: { method, path: routePath },
          });
        }
      }
    }

    // Multi-line reqwest `.get/.post/.put/.patch/.delete(...)`, `.request(Method::POST, ...)`, `reqwest::get(...)`
    const nextTrim = i + 1 < lines.length ? lines[i + 1]!.trim() : "";
    const isMultiLineReqwestStart =
      /\b(?:reqwest|client|http_client)\s*$/.test(line.trim()) && /^\.\s*(?:get|post|put|patch|delete|request)\s*\(/i.test(nextTrim);
    if (reqwestVerbStart.test(line) || reqwestFnStart.test(line) || (isMultiLineReqwestStart && !/^\.\s*request\s*\(/i.test(nextTrim))) {
      const expr = collectMultiLineExpr(lines, i, 8, true);
      const mReq =
        expr.match(/\b(?:reqwest|client|http_client)\s*\.\s*(get|post|put|patch|delete)\s*\(\s*([^;)]+(?:\([^)]*\))?)/i) ??
        expr.match(/\breqwest::(get)\s*\(\s*([^;)]+(?:\([^)]*\))?)/);
      if (mReq) {
        const method = mReq[1]!.toUpperCase();
        const rawUrl = mReq[2]!.trim().replace(/^&/, "");
        const extracted = extractUrlFromExpr(rawUrl, lines, i, rustConsts);
        const normPath = extracted ? normalizeRouteTarget(extracted) : undefined;
        const host = extracted ? extractUrlHost(extracted) : undefined;
        surfaces.push({
          surface_id: normPath
            ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}`
            : `outbound:${httpFallbackPrefix}:${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: httpExtractor,
          file: relFile,
          lines: [i + 1, i + 1],
          details: {
            method,
            ...(normPath ? { path: normPath } : { dynamic: true }),
            ...(host ? { host } : {}),
          },
        });
      }
    } else if (reqwestReqStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 8, true);
      const mReq = expr.match(/\b(?:reqwest|client|http_client)\s*\.\s*request\s*\(\s*(?:reqwest::)?Method::(GET|POST|PUT|PATCH|DELETE)\s*,\s*([^;)]+(?:\([^)]*\))?)/i);
      if (mReq) {
        const method = mReq[1]!.toUpperCase();
        const rawUrl = mReq[2]!.trim().replace(/^&/, "");
        const extracted = extractUrlFromExpr(rawUrl, lines, i, rustConsts);
        const normPath = extracted ? normalizeRouteTarget(extracted) : undefined;
        const host = extracted ? extractUrlHost(extracted) : undefined;
        surfaces.push({
          surface_id: normPath
            ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}`
            : `outbound:${httpFallbackPrefix}:${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: httpExtractor,
          file: relFile,
          lines: [i + 1, i + 1],
          details: {
            method,
            ...(normPath ? { path: normPath } : { dynamic: true }),
            ...(host ? { host } : {}),
          },
        });
      }
    }

    // Rust ORM / SQL table declarations (Diesel #[diesel(table_name = ...)], SeaORM #[sea_orm(table_name = "...")])
    const mRustTable =
      line.match(/#\[(?:diesel|sea_orm)\([^)]*table_name\s*=\s*"?([a-zA-Z_][a-zA-Z0-9_]*)"?/) ??
      line.match(/^\s*diesel::table!\s*\{\s*([a-zA-Z_][a-zA-Z0-9_]*)/);
    if (mRustTable?.[1]) {
      surfaces.push({
        surface_id: `table:${mRustTable[1]}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "rust-orm",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: mRustTable[1] },
      });
    }
  }
  surfaces.push(...extractRustGraphqlAndCodeFirstSurfaces(content, lines, relFile, pkgRoot));
  return surfaces;
}

// ── 5. Java & Kotlin ─────────────────────────────────────────────────────────

function buildJavaStringConstIndex(
  javaFiles: readonly string[],
  readFile?: (absPath: string) => string | undefined,
): Map<string, string> {
  const qualified = new Map<string, string>();
  const unqualified = new Map<string, string | null>();
  const constRx = /\b(?:(?:public|protected|private|static|final)\s+)*String\s+([A-Z_][A-Z0-9_]{2,})\s*=\s*"((?:[^"\\]|\\.)*)"/g;
  for (const absFile of javaFiles) {
    let content: string | undefined;
    try {
      content = readFile ? readFile(absFile) : fs.readFileSync(absFile, "utf8");
    } catch {
      continue;
    }
    if (!content || !content.includes("String")) continue;
    const clsName = content.match(/\b(?:class|interface)\s+([A-Za-z_][A-Za-z0-9_]*)/)?.[1];
    let m: RegExpExecArray | null;
    constRx.lastIndex = 0;
    while ((m = constRx.exec(content)) !== null) {
      const name = m[1]!;
      const val = m[2]!;
      if (clsName) qualified.set(`${clsName}.${name}`, val);
      const prev = unqualified.get(name);
      if (prev === undefined) unqualified.set(name, val);
      else if (prev !== val) unqualified.set(name, null);
    }
  }
  for (const [k, v] of unqualified) {
    if (v !== null && !qualified.has(k)) qualified.set(k, v);
  }
  return qualified;
}

function resolveJavaStringExpr(expr: string, consts: ReadonlyMap<string, string>): string | undefined {
  const parts = expr.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return undefined;
  let out = "";
  for (const part of parts) {
    const lit = part.match(/^"((?:[^"\\]|\\.)*)"$/);
    if (lit) {
      out += lit[1]!;
      continue;
    }
    const val = consts.get(part) ?? (part.includes(".") ? consts.get(part.split(".").pop()!) : undefined);
    if (val === undefined) return undefined;
    out += val;
  }
  return out;
}

/**
 * Collects interfaces implemented by `@RestController` / `@Controller` classes across the repo,
 * mapping each interface simple name to any class-level `@RequestMapping` prefix on the implementation.
 */
function buildSpringInterfaceImplIndex(
  javaFiles: readonly string[],
  readFile?: (absPath: string) => string | undefined,
): Map<string, string> {
  const impls = new Map<string, string>();
  for (const absFile of javaFiles) {
    let content: string | undefined;
    try {
      content = readFile ? readFile(absFile) : fs.readFileSync(absFile, "utf8");
    } catch {
      continue;
    }
    if (!content || !/@(?:RestController|Controller)\b/.test(content) || !/\bimplements\b/.test(content)) continue;
    const mClass = content.match(/\bclass\s+[A-Za-z_][A-Za-z0-9_]*(?:\s+extends\s+[A-Za-z0-9_.<>]+)?\s+implements\s+([^{]+)/);
    if (!mClass?.[1]) continue;
    const implPrefix =
      content.match(/@RequestMapping\(\s*(?:[^)"']*(?:value|path)\s*=\s*\{?\s*)?["']([^"']+)["']/)?.[1] ?? "";
    for (const rawIface of mClass[1].split(",")) {
      const simple = rawIface.replace(/<[^>]*>/g, "").trim().split(".").pop();
      if (simple && /^[A-Z][A-Za-z0-9_]*$/.test(simple)) {
        if (!impls.has(simple) || (!impls.get(simple) && implPrefix)) {
          impls.set(simple, implPrefix);
        }
      }
    }
  }
  return impls;
}

function extractJavaKotlinSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
  repoJavaConsts?: ReadonlyMap<string, string>,
  springInterfaceImpls?: ReadonlyMap<string, string>,
  javaDtoIndex?: JavaDtoIndex,
): SurfaceRecord[] {
  const content = fs.readFileSync(absFile, "utf8");
  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];
  const isKotlin = relFile.endsWith(".kt") || relFile.endsWith(".kts");
  const javaImports = lines
    .map((l) => l.match(/^\s*import\s+(?:static\s+)?([A-Za-z0-9_.*]+)\s*;?/)?.[1])
    .filter((x): x is string => Boolean(x));

  // Collect class-level string constants (e.g. `private static final String CHECK_PATH = "/check";`, Kotlin `const val`)
  // merged over unambiguous repo-wide Java `static final String` constants.
  const stringConsts = new Map<string, string>(repoJavaConsts);
  for (const l of lines) {
    const cm = l.match(/\b(?:(?:final\s+)?String|(?:const\s+)?val|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*String)?\s*=\s*(?:[^\n]*?\?:\s*)?["']([^"'\n]+)["']/);
    if (cm) stringConsts.set(cm[1]!, cm[2]!);
  }

  const isFeignClient = /@FeignClient\b/.test(content) || /\binterface\s+\w*FeignClient\b/.test(content);
  const classPrefixMatch =
    content.match(/@RequestMapping\(\s*(?:[^)"']*(?:value|path)\s*=\s*\{?\s*)?["']([^"']+)["']/) ??
    content.match(/@Path\(\s*["']([^"']+)["']\s*\)/);
  let classPrefix = classPrefixMatch?.[1] ?? "";
  if (!classPrefix) {
    const classConstMatch =
      content.match(/@(?:Path|RequestMapping)\(\s*(?:(?:value|path)\s*=\s*)?([^)\n]+)\s*\)\s*(?:\r?\n\s*(?:@\w+[^\n]*\r?\n\s*)*)(?:public\s+|protected\s+)?(?:abstract\s+|final\s+)?(?:class|interface)\b/);
    if (classConstMatch?.[1]) {
      classPrefix = resolveJavaStringExpr(classConstMatch[1].trim(), stringConsts) ?? "";
    }
  }

  const springMapping = /@(Get|Post|Put|Patch|Delete)Mapping(?:\(\s*(?:(?:value|path)\s*=\s*\{?\s*)?(?:["']([^"']*)["'])?)?/;
  const springReqMappingMethod = /@RequestMapping\(/;
  const springHttpExchange = /@(Get|Post|Put|Patch|Delete)Exchange(?:\(\s*(?:(?:value|url)\s*=\s*)?(?:["']([^"']*)["'])?)?/;
  const springGraphQl = /@(QueryMapping|MutationMapping|SubscriptionMapping|SchemaMapping|DgsQuery|DgsMutation|DgsData|DgsSubscription|GraphQLQuery|GraphQLMutation|GraphQLSubscription)\b/;
  const isQuarkusGraphQlApi = /@GraphQLApi\b/.test(content);
  const springKafkaSub = /\b(?:topics|queues|destination|value)\s*=\s*(\{(?:\s*"(?:[^"\\]|\\.)*"\s*,?)+\s*\}|(?:(?:"(?:[^"\\]|\\.)*"|[\w.]+)\s*(?:\+\s*(?:"(?:[^"\\]|\\.)*"|[\w.]+)\s*)*))/;
  const springKafkaPub = /\b(?:kafkaTemplate\.send|rabbitTemplate\.convertAndSend|jmsTemplate\.convertAndSend)\(\s*([^,)]+)/i;
  const springScheduled = /@Scheduled\(/;
  const jpaTable = /@(?:Table|Document|Container)\(\s*(?:[^)"']*(?:name|value|collection|containerName)\s*=\s*)?["']([^"']+)["']/;
  const retrofitAnnot = /@(GET|POST|PUT|PATCH|DELETE)\(\s*["']([^"']+)["']\s*\)/;
  const jaxRsVerbAnnot = /^\s*@(GET|POST|PUT|PATCH|DELETE)\s*$/;
  const isJaxRs = /@Path\s*\(/.test(content) && !/import\s+retrofit2\./.test(content);
  const webClientVerb = `(?:\\.(get|post|put|patch|delete)\\(\\)|\\.method\\(\\s*HttpMethod\\.(GET|POST|PUT|PATCH|DELETE)\\s*\\))`;
  const webClientCall = new RegExp(`${webClientVerb}\\s*\\.uri\\(\\s*(?:URI\\.create\\(\\s*)?["']([^"']+)["']`, "i");
  const webClientStart = new RegExp(`${webClientVerb}\\s*$`, "i");
  const webClientUriStart = new RegExp(`${webClientVerb}\\s*\\.uri\\s*[({]`, "i");
  const webClientBuilderCall = new RegExp(`${webClientVerb}\\s*\\.uri\\s*(?:\\(\\s*[a-zA-Z_]\\w*\\s*->|\\{)[\\s\\S]*?\\.path\\(\\s*["']([^"']+)["']`, "i");
  const webClientConstCall = new RegExp(`${webClientVerb}\\s*\\.uri\\(\\s*([A-Z_][A-Z0-9_]*)\\b`, "i");
  const restTemplateStart = /\b(?:restTemplate|restClient)\.(exchange|getForObject|getForEntity|postForObject|postForEntity|patchForObject|put|delete|get|post)\s*\(/i;
  const requestEntityStart = /\bRequestEntity\.(get|post|put|patch|delete)\s*\(/i;
  const javaHttpReqStart = /\bHttpRequest\.newBuilder\s*\(/;
  const okHttpBuilderStart = /\bnew\s+Request\.Builder\s*\(/;
  const apacheHttpStart = /\bnew\s+Http(Get|Post|Put|Patch|Delete)\s*\(/;

  // Tree-sitter AST extraction for Java & Kotlin JPA / Spring Data entities (columns + PKs + FKs)
  const astJavaTables = relFile.endsWith(".java")
    ? extractJavaEntityTablesAst(content)
    : relFile.endsWith(".kt")
      ? extractKotlinEntityTables(content)
      : [];
  const astJavaTableNames = new Set<string>();
  for (const tbl of astJavaTables) {
    astJavaTableNames.add(tbl.table.toLowerCase());
    surfaces.push({
      surface_id: `table:${tbl.table}`,
      kind: "table",
      facet: "stores",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor: "spring-data-entity",
      file: relFile,
      lines: [tbl.line, tbl.line],
      symbol: tbl.className,
      details: {
        table: tbl.table,
        ...(tbl.schema ? { schema: tbl.schema } : {}),
        ...(tbl.superclass ? { extends: tbl.superclass } : {}),
        ...(tbl.columns.length > 0
          ? {
              columns: tbl.columns.map((c) => c.name),
              column_defs: tbl.columns,
            }
          : {}),
      },
    });
  }

  // Java/Kotlin gRPC server ImplBase detection
  const grpcImplBaseMatch =
    content.match(/\bextends\s+(?:[a-zA-Z0-9_.]+\.)?([A-Z][a-zA-Z0-9_]*)ImplBase\b/) ??
    content.match(/:\s*(?:[a-zA-Z0-9_.]+\.)?([A-Z][a-zA-Z0-9_]*)ImplBase\s*\(/);
  const grpcServerService = grpcImplBaseMatch?.[1];
  const seenJavaGrpc = new Set<string>();

  const emitJavaOutbound = (method: string, rawPath: string | undefined, lineNum: number, extractor: string, extra?: Record<string, unknown>) => {
    const normPath = rawPath ? normalizeRouteTarget(rawPath) : undefined;
    const host = rawPath ? extractUrlHost(rawPath) : undefined;
    surfaces.push({
      surface_id: normPath
        ? `outbound:${method}:${normPath}@${relFile}#L${lineNum}`
        : `outbound:${extractor}:${relFile}#L${lineNum}`,
      kind: "outbound_call",
      facet: "outbound_calls",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor,
      file: relFile,
      lines: [lineNum, lineNum],
      details: {
        method,
        ...(normPath ? { path: normPath } : { dynamic: true }),
        ...(host ? { host } : {}),
        ...(extra ?? {}),
      },
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith("//")) continue;

    // Core OpenFeign @RequestLine("POST /v1/quotes?foo={bar}"), concatenated constants, or pathless @RequestLine("POST")
    if (line.includes("@RequestLine")) {
      const joined = collectMultiLineExpr(lines, i, 6, false);
      const mArg = joined.match(/@RequestLine\s*\(\s*(?:value\s*=\s*)?([^)]+)\)/);
      const argExpr = mArg?.[1]?.trim();
      const resolved = argExpr ? resolveJavaStringExpr(argExpr, stringConsts) : undefined;
      const mRequestLine =
        (resolved ?? "").match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)(?:\s+([^\s?]+))?/i) ??
        joined.match(/@RequestLine\s*\(\s*(?:value\s*=\s*)?"(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)(?:\s+([^"\s?]+))?/i);
      if (mRequestLine) {
        const method = mRequestLine[1]!.toUpperCase();
        const rawPath = mRequestLine[2];
        const normalizedRaw = rawPath && !rawPath.startsWith("/") && !/^https?:\/\//i.test(rawPath) ? `/${rawPath}` : rawPath;
        const routePath = normalizedRaw ? joinPaths(classPrefix, normalizedRaw) : classPrefix || undefined;
        emitJavaOutbound(method, routePath, i + 1, "java-feign", { client_kind: "openfeign-requestline" });
        continue;
      }
    }

    let mSpring = line.match(springMapping);
    if (mSpring && mSpring[2] === undefined && line.includes("(") && !line.includes(")")) {
      const joined = collectMultiLineExpr(lines, i, 6, false);
      mSpring = joined.match(/@(Get|Post|Put|Patch|Delete)Mapping\(\s*(?:[^)"']*(?:value|path)\s*=\s*\{?\s*)?["']([^"']*)["']/) ?? mSpring;
    }
    if (mSpring) {
      const method = mSpring[1]!.toUpperCase();
      const annotation = collectMultiLineExpr(lines, i, 6, false).match(/@(?:Get|Post|Put|Patch|Delete)Mapping\s*(?:\(([^)]*)\))?/);
      const args = annotation?.[1]?.trim() ?? "";
      const arrayMatch = args.match(/^(?:(?:value|path)\s*=\s*)?\{([^}]+)\}/);
      const arrayPaths = arrayMatch?.[1]
        ? [...arrayMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]!)
        : [];
      const localConstant = args.match(/^(?:(?:value|path)\s*=\s*)?([A-Za-z_][\w.]*)\b/)?.[1];
      const resolvedConst = localConstant ? resolveJavaStringExpr(localConstant, stringConsts) : undefined;
      const suffixes = arrayPaths.length > 0
        ? arrayPaths
        : [mSpring[2] ?? resolvedConst];
      const unknownPath = arrayPaths.length === 0 && suffixes[0] === undefined && args !== "" && !/^(?:produces|consumes|params|headers)\s*=/.test(args);
      const unknownPrefix = /@RequestMapping\(\s*(?:[\w.]+\s*=\s*)?[A-Z_][\w.]*/.test(content) && !classPrefix;
      const ifaceMatch = content.match(/\binterface\s+([A-Za-z_][A-Za-z0-9_]*)/);
      const isInterfaceOnly = Boolean(ifaceMatch) && !/\bclass\s+\w+/.test(content);
      const implPrefix = isInterfaceOnly && ifaceMatch?.[1] ? springInterfaceImpls?.get(ifaceMatch[1]) : undefined;
      const interfaceOnly = isInterfaceOnly && implPrefix === undefined && !classPrefix;
      const effectivePrefix = implPrefix && !classPrefix.startsWith(implPrefix) ? joinPaths(implPrefix, classPrefix) : classPrefix;
      for (const sfx of suffixes) {
        const routePath = joinPaths(effectivePrefix, sfx ?? "");
        if (isFeignClient) {
          emitJavaOutbound(method, routePath, i + 1, "java-feign", { client_kind: "feign" });
        } else {
          const actionContract = extractJavaActionContract(lines, i, method, isKotlin, false, javaImports, javaDtoIndex);
          const noSchemaInSignature =
            actionContract.parameters.length === 0 &&
            !actionContract.request_body &&
            actionContract.responses.length === 0;
          surfaces.push({
            surface_id: `route:${method}:${routePath}`,
            kind: "route",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "spring-web",
            file: relFile,
            lines: [i + 1, i + 1],
            ...(actionContract.actionName ? { symbol: actionContract.actionName } : {}),
            details: {
              method,
              path: routePath,
              ...((unknownPath || unknownPrefix || interfaceOnly) ? { unresolved_mount: true } : {}),
              ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
              ...(actionContract.parameters.length > 0 ? { parameters: actionContract.parameters } : {}),
              ...(actionContract.request_body ? { request_body: actionContract.request_body } : {}),
              ...(actionContract.responses.length > 0 ? { responses: actionContract.responses } : {}),
            },
          });
        }
      }
      continue;
    }

    // Method-level @RequestMapping(method = RequestMethod.POST, path = "/...")
    if (springReqMappingMethod.test(line)) {
      const joined = collectMultiLineExpr(lines, i, 6, false);
      const mReqMethod = joined.match(/\bmethod\s*=\s*\{?\s*RequestMethod\.(GET|POST|PUT|PATCH|DELETE)\b/);
      if (mReqMethod) {
        const method = mReqMethod[1]!.toUpperCase();
        const mReqPath = joined.match(/(?:value|path)\s*=\s*\{?\s*["']([^"']*)["']/) ?? joined.match(/@RequestMapping\(\s*["']([^"']*)["']/);
        const routePath = joinPaths(classPrefix, mReqPath?.[1] ?? "");
        if (isFeignClient) {
          emitJavaOutbound(method, routePath, i + 1, "java-feign", { client_kind: "feign" });
        } else {
          const actionContract = extractJavaActionContract(lines, i, method, isKotlin, false, javaImports, javaDtoIndex);
          const noSchemaInSignature =
            actionContract.parameters.length === 0 &&
            !actionContract.request_body &&
            actionContract.responses.length === 0;
          surfaces.push({
            surface_id: `route:${method}:${routePath}`,
            kind: "route",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "spring-web",
            file: relFile,
            lines: [i + 1, i + 1],
            ...(actionContract.actionName ? { symbol: actionContract.actionName } : {}),
            details: {
              method,
              path: routePath,
              ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
              ...(actionContract.parameters.length > 0 ? { parameters: actionContract.parameters } : {}),
              ...(actionContract.request_body ? { request_body: actionContract.request_body } : {}),
              ...(actionContract.responses.length > 0 ? { responses: actionContract.responses } : {}),
            },
          });
        }
        continue;
      }
    }

    let mExch = line.match(springHttpExchange);
    if (mExch && mExch[2] === undefined && line.includes("(") && !line.includes(")")) {
      const joined = collectMultiLineExpr(lines, i, 5, false);
      mExch = joined.match(/@(Get|Post|Put|Patch|Delete)Exchange\(\s*(?:(?:value|url)\s*=\s*)?["']([^"']*)["']/) ?? mExch;
    }
    if (mExch) {
      const method = mExch[1]!.toUpperCase();
      const routePath = joinPaths(classPrefix, mExch[2] ?? "");
      emitJavaOutbound(method, routePath, i + 1, "spring-http-exchange", { client_kind: "http-exchange" });
      continue;
    }

    // JAX-RS / Quarkus / Micronaut @GET/@POST + optional @Path on adjacent line
    if (isJaxRs && jaxRsVerbAnnot.test(line)) {
      const method = line.match(jaxRsVerbAnnot)![1]!.toUpperCase();
      let subPath = "";
      for (const offset of [1, 2, 3, -1]) {
        const idx = i + offset;
        if (idx < 0 || idx >= lines.length) continue;
        const l = lines[idx]!;
        if (offset < 0 && /\b(?:class|interface|record)\b/.test(lines.slice(idx, i).join(" "))) continue;
        const mPath = l.match(/@Path\(\s*["']([^"']+)["']\s*\)/);
        if (mPath?.[1]) {
          subPath = mPath[1];
          break;
        }
        const mPathConst = l.match(/@Path\(\s*([^)\n]+)\s*\)/);
        if (mPathConst?.[1]) {
          const expr = mPathConst[1].trim();
          const resolved = resolveJavaStringExpr(expr, stringConsts);
          if (resolved) {
            subPath = resolved;
            break;
          }
          if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(expr)) {
            subPath = `/{${expr.split(".").pop()}}`;
            break;
          }
        }
      }
      const routePath = subPath && subPath !== classPrefix ? joinPaths(classPrefix, subPath) : (classPrefix || "/");
      const actionContract = extractJavaActionContract(lines, i, method, isKotlin, true, javaImports, javaDtoIndex);
      const noSchemaInSignature =
        actionContract.parameters.length === 0 &&
        !actionContract.request_body &&
        actionContract.responses.length === 0;
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "jax-rs",
        file: relFile,
        lines: [i + 1, i + 1],
        ...(actionContract.actionName ? { symbol: actionContract.actionName } : {}),
        details: {
          method,
          path: routePath,
          ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
          ...(actionContract.parameters.length > 0 ? { parameters: actionContract.parameters } : {}),
          ...(actionContract.request_body ? { request_body: actionContract.request_body } : {}),
          ...(actionContract.responses.length > 0 ? { responses: actionContract.responses } : {}),
        },
      });
      continue;
    }

    const mGql = line.match(springGraphQl) ?? (isQuarkusGraphQlApi ? line.match(/@(Query|Mutation|Subscription)\b/) : null);
    if (mGql) {
      const ann = mGql[1]!;
      const annFull = collectMultiLineExpr(lines, i, 3, false);
      const nextSig = lines
        .slice(i + 1, Math.min(i + 10, lines.length))
        .filter((l) => {
          const t = l.trim();
          return t.length > 0 && !t.startsWith("@") && !t.startsWith("//") && !t.startsWith("*");
        })
        .join(" ");
      const explicitName =
        annFull.match(/\b(?:name|field|value)\s*=\s*"([^"]+)"/)?.[1] ??
        annFull.match(/@(?:Query|Mutation|Subscription|QueryMapping|MutationMapping|SubscriptionMapping)\s*\(\s*"([^"]+)"\s*\)/)?.[1];
      const fnName = explicitName ?? nextSig.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/)?.[1] ?? ann;
      const parentType = annFull.match(/\b(?:typeName|parentType)\s*=\s*"(Query|Mutation|Subscription)"/)?.[1];
      const isSub = /Subscription/i.test(ann) || parentType === "Subscription";
      const isMut = /Mutation/i.test(ann) || parentType === "Mutation";
      const rootKind: "Query" | "Mutation" | "Subscription" = isSub ? "Subscription" : isMut ? "Mutation" : "Query";
      const gqlExtractor = ann.startsWith("GraphQL")
        ? "graphql-spqr"
        : isQuarkusGraphQlApi && /^(?:Query|Mutation|Subscription)$/.test(ann)
          ? "quarkus-graphql"
          : "spring-graphql";
      const gqlContract = extractJavaActionContract(lines, i, "POST", isKotlin, javaDtoIndex);
      if (rootKind === "Subscription") {
        surfaces.push({
          surface_id: `subscription:gql:${fnName}`,
          kind: "subscription",
          facet: "messages_consumed",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: gqlExtractor,
          file: relFile,
          lines: [i + 1, i + 1],
          symbol: `Subscription.${fnName}`,
          details: {
            channel: `Subscription.${fnName}`,
            operation: fnName,
            operation_type: "subscription",
            protocol: "graphql",
            path: `/graphql#Subscription.${fnName}`,
            annotation: ann,
            ...(gqlContract.parameters.length > 0 ? { parameters: gqlContract.parameters } : {}),
          },
        });
      } else {
        const method = rootKind === "Mutation" ? "GQL_MUTATION" : "GQL_QUERY";
        const gqlPath = `/graphql#${rootKind}.${fnName}`;
        surfaces.push({
          surface_id: `route:${method}:${gqlPath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: gqlExtractor,
          file: relFile,
          lines: [i + 1, i + 1],
          symbol: `${rootKind}.${fnName}`,
          details: {
            method,
            path: gqlPath,
            protocol: "graphql",
            operation_type: rootKind.toLowerCase(),
            operation: fnName,
            annotation: ann,
            ...(gqlContract.parameters.length > 0 ? { parameters: gqlContract.parameters } : {}),
            ...(gqlContract.request_body ? { request_body: gqlContract.request_body } : {}),
            ...(gqlContract.responses.length > 0 ? { responses: gqlContract.responses } : {}),
          },
        });
      }
      continue;
    }

    if (/@(?:KafkaListener|RabbitListener|JmsListener|SqsListener)\b/.test(line)) {
      const joined = collectMultiLineExpr(lines, i, 6, false);
      const mKafkaSub = joined.match(springKafkaSub);
      if (mKafkaSub?.[1]) {
        const rawList = mKafkaSub[1].trim();
        let literals: string[] = [];
        if (rawList.startsWith("{")) {
          literals = [...rawList.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]!);
        } else if (rawList.includes("+")) {
          const resolved = resolveJavaStringExpr(rawList, stringConsts);
          if (resolved) literals = [resolved];
        } else {
          const lit = rawList.match(/^"((?:[^"\\]|\\.)*)"$/);
          if (lit) literals = [lit[1]!];
          else {
            const resolved = resolveJavaStringExpr(rawList, stringConsts);
            if (resolved) literals = [resolved];
          }
        }
        literals = literals.map(raw => {
          // Resolve Spring property placeholder default: "${my.topic:actual-topic-name}" -> "actual-topic-name"
          const mDefault = raw.match(/^\$\{[^:}]+:([^}]+)\}$/);
          return mDefault?.[1] ? mDefault[1].trim() : raw;
        });
        if (literals.length > 0) {
          for (const ch of literals) {
            surfaces.push({
              surface_id: `subscription:${ch}`,
              kind: "subscription",
              facet: "messages_consumed",
              package_root: pkgRoot,
              denominator: "source_heuristic",
              extractor: "spring-kafka",
              file: relFile,
              lines: [i + 1, i + 1],
              details: { channel: ch },
            });
          }
        }
      }
    }

    if (/\b(?:kafkaTemplate\.send|rabbitTemplate\.convertAndSend|jmsTemplate\.convertAndSend)\s*\(/i.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 5, true);
      const mPub = expr.match(springKafkaPub);
      if (mPub?.[1]) {
        const arg = mPub[1].trim();
        const ch = arg.match(/^["']([^"']+)["']$/)?.[1] ?? stringConsts.get(arg);
        if (ch) {
          surfaces.push({
            surface_id: `topic:${ch}`,
            kind: "topic",
            facet: "messages_published",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "spring-kafka",
            file: relFile,
            lines: [i + 1, i + 1],
            details: { channel: ch },
          });
        }
      }
    }

    if (springScheduled.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 3, false);
      const sched = extractSpringSchedule(expr);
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
        details: {
          name: fnName,
          ...(sched.cron ? { cron: sched.cron } : {}),
          ...(sched.every ? { every: sched.every } : {}),
        },
      });
    }

    const mTbl = line.match(jpaTable) ?? (/@(?:Table|Document|Container)\s*\(/.test(line) ? collectMultiLineExpr(lines, i, 4, false).match(jpaTable) : null);
    if (mTbl && !astJavaTableNames.has(mTbl[1]!.toLowerCase())) {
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

    const mRetro = line.match(retrofitAnnot) ?? (/@(?:GET|POST|PUT|PATCH|DELETE)\s*\(/.test(line) ? collectMultiLineExpr(lines, i, 4, false).match(retrofitAnnot) : null);
    if (mRetro) {
      const method = mRetro[1]!.toUpperCase();
      const routePath = normalizeRouteTarget(mRetro[2]!) ?? `/${mRetro[2]!.replace(/^\/+/, "")}`;
      emitJavaOutbound(method, routePath, i + 1, "java-retrofit", { client_kind: "retrofit" });
      continue;
    }

    let mWc = line.match(webClientCall);
    let wcMethod: string | undefined = (mWc?.[1] ?? mWc?.[2])?.toUpperCase();
    let wcRawPath: string | undefined = mWc?.[3];
    if (!mWc && (webClientStart.test(line) || webClientUriStart.test(line))) {
      const windowLines: string[] = [];
      for (let j = i; j < Math.min(i + 12, lines.length); j++) {
        windowLines.push(lines[j]!);
        if (j > i && (lines[j]!.includes(".retrieve(") || lines[j]!.includes(".exchange") || lines[j]!.includes(";"))) {
          break;
        }
      }
      const joined = windowLines.join(" ");
      mWc = joined.match(webClientCall) ?? joined.match(webClientBuilderCall);
      if (mWc) {
        wcMethod = (mWc[1] ?? mWc[2])!.toUpperCase();
        wcRawPath = mWc[3]!;
      } else {
        const mConst = joined.match(webClientConstCall);
        const constName = mConst?.[3];
        if (mConst && constName && stringConsts.has(constName)) {
          wcMethod = (mConst[1] ?? mConst[2])!.toUpperCase();
          wcRawPath = stringConsts.get(constName);
        }
      }
    }
    if (wcMethod && wcRawPath !== undefined) {
      emitJavaOutbound(wcMethod, wcRawPath, i + 1, "spring-webclient");
      continue;
    }

    // Multi-line RestTemplate / RestClient (exchange, getForObject, postForObject, patchForObject, put, delete, ...)
    if (restTemplateStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 10, true);
      const mRt = expr.match(/\b(?:restTemplate|restClient)\.(exchange|getForObject|getForEntity|postForObject|postForEntity|patchForObject|put|delete|get|post)\s*\(\s*([^,)]+)(?:\s*,\s*HttpMethod\.(GET|POST|PUT|PATCH|DELETE))?/i);
      if (mRt) {
        const fn = mRt[1]!.toLowerCase();
        const method = mRt[3]
          ? mRt[3].toUpperCase()
          : fn.startsWith("post") ? "POST" : fn.startsWith("put") ? "PUT" : fn.startsWith("patch") ? "PATCH" : fn.startsWith("delete") ? "DELETE" : "GET";
        const resolved = extractUrlFromExpr(mRt[2]!.trim(), lines, i, stringConsts);
        emitJavaOutbound(method, resolved, i + 1, "spring-resttemplate");
        continue;
      }
    }

    // RequestEntity.post(url) / RequestEntity.get(url)
    if (requestEntityStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 6, true);
      const mRe = expr.match(/\bRequestEntity\.(get|post|put|patch|delete)\s*\(\s*([^,)]+)/i);
      if (mRe) {
        const resolved = extractUrlFromExpr(mRe[2]!.trim(), lines, i, stringConsts);
        emitJavaOutbound(mRe[1]!.toUpperCase(), resolved, i + 1, "spring-request-entity");
        continue;
      }
    }

    // java.net.http.HttpRequest.newBuilder().uri(...).POST(...)
    if (javaHttpReqStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 12, true);
      const mUri = expr.match(/\.uri\(\s*([^)]+\)?)\s*\)/);
      const mVerb = expr.match(/\.(GET|POST|PUT|DELETE)\s*\(|\.method\(\s*["'](GET|POST|PUT|PATCH|DELETE)["']/);
      if (mUri?.[1]) {
        const method = (mVerb?.[1] ?? mVerb?.[2] ?? "GET").toUpperCase();
        const resolved = extractUrlFromExpr(mUri[1].trim(), lines, i, stringConsts);
        emitJavaOutbound(method, resolved, i + 1, "java-httpclient");
        continue;
      }
    }

    // OkHttp: new Request.Builder().url(...).post(...)
    if (okHttpBuilderStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 12, true);
      const mUrl = expr.match(/\.url\(\s*([^)]+)\)/);
      if (mUrl?.[1]) {
        const mVerb = expr.match(/\.(get|post|put|patch|delete)\s*\(/i);
        const method = (mVerb?.[1] ?? "GET").toUpperCase();
        const resolved = extractUrlFromExpr(mUrl[1].trim(), lines, i, stringConsts);
        emitJavaOutbound(method, resolved, i + 1, "java-okhttp");
        continue;
      }
    }

    // Apache HttpClient: new HttpPost(url), new HttpGet(url), ...
    if (apacheHttpStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 5, true);
      const mAp = expr.match(/\bnew\s+Http(Get|Post|Put|Patch|Delete)\s*\(\s*([^)]+)\)/);
      if (mAp) {
        const resolved = extractUrlFromExpr(mAp[2]!.trim(), lines, i, stringConsts);
        emitJavaOutbound(mAp[1]!.toUpperCase(), resolved, i + 1, "java-apache-http");
      }
    }

    // Java/Kotlin gRPC server RPC methods inside `*ImplBase` subclasses
    if (grpcServerService) {
      const mJavaRpc =
        line.match(/\bpublic\s+void\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\([^)]*StreamObserver\b/) ??
        line.match(/\boverride\s+(?:suspend\s+)?fun\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
      if (!mJavaRpc && /\bpublic\s+void\s+[a-zA-Z_][a-zA-Z0-9_]*\s*\(/.test(line)) {
        const sig = collectMultiLineExpr(lines, i, 4, false);
        const mMultiRpc = sig.match(/\bpublic\s+void\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\([^)]*StreamObserver\b/);
        if (mMultiRpc?.[1]) {
          const rpcName = mMultiRpc[1];
          const rpcPath = `/${grpcServerService}/${rpcName}`;
          if (!seenJavaGrpc.has(rpcPath)) {
            seenJavaGrpc.add(rpcPath);
            surfaces.push({
              surface_id: `route:gRPC:${rpcPath}`,
              kind: "route",
              facet: "interfaces",
              package_root: pkgRoot,
              denominator: "source_heuristic",
              extractor: "java-grpc-server",
              file: relFile,
              lines: [i + 1, i + 1],
              symbol: `${grpcServerService}.${rpcName}`,
              details: { method: "gRPC", path: rpcPath, service: grpcServerService, rpc: rpcName },
            });
          }
        }
      } else if (mJavaRpc?.[1]) {
        const rpcName = mJavaRpc[1];
        const rpcPath = `/${grpcServerService}/${rpcName}`;
        if (!seenJavaGrpc.has(rpcPath)) {
          seenJavaGrpc.add(rpcPath);
          surfaces.push({
            surface_id: `route:gRPC:${rpcPath}`,
            kind: "route",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "java-grpc-server",
            file: relFile,
            lines: [i + 1, i + 1],
            symbol: `${grpcServerService}.${rpcName}`,
            details: { method: "gRPC", path: rpcPath, service: grpcServerService, rpc: rpcName },
          });
        }
      }
    }

    // Java/Kotlin gRPC clients: `@ImportGrpcClients(... types = FooBlockingStub.class)` & `FooGrpc.newBlockingStub(...)`
    const mImportGrpc = line.match(/@ImportGrpcClients\b/);
    if (mImportGrpc) {
      const expr = collectMultiLineExpr(lines, i, 5, false);
      for (const sm of expr.matchAll(/\b([A-Z][a-zA-Z0-9_]*?)(?:Blocking|Future|Async)?Stub\.class\b/g)) {
        const svcName = sm[1]!;
        surfaces.push({
          surface_id: `outbound:gRPC:/${svcName}@${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "java-grpc-client",
          file: relFile,
          lines: [i + 1, i + 1],
          symbol: svcName,
          details: { method: "gRPC", path: `/${svcName}`, service: svcName, client_kind: "grpc-client" },
        });
      }
    }
    const mGrpcStub = line.match(/\b([A-Z][a-zA-Z0-9_]*)Grpc\.new(?:Blocking|Future|Async)?Stub\s*\(/);
    if (mGrpcStub?.[1]) {
      const svcName = mGrpcStub[1];
      surfaces.push({
        surface_id: `outbound:gRPC:/${svcName}@${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "java-grpc-client",
        file: relFile,
        lines: [i + 1, i + 1],
        symbol: svcName,
        details: { method: "gRPC", path: `/${svcName}`, service: svcName, client_kind: "grpc-client" },
      });
    }

    // Raw org.apache.kafka:kafka-clients consumer `.subscribe(listOf(topic))` & producer `new ProducerRecord<>(topic, ...)`
    const mRawKafkaSub = line.match(/\bsubscribe\(\s*(?:listOf|Collections\.singletonList|Arrays\.asList|List\.of)\(\s*(?:"([a-zA-Z0-9_.-]+)"|([a-zA-Z_][a-zA-Z0-9_]*))\s*\)/);
    if (mRawKafkaSub) {
      const rawTopic = mRawKafkaSub[1] ?? mRawKafkaSub[2]!;
      const topic = mRawKafkaSub[1] ?? stringConsts.get(rawTopic) ?? resolveLocalUrlVar(lines, i, rawTopic) ?? rawTopic;
      surfaces.push({
        surface_id: `subscription:${topic}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "kafka-clients",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: topic },
      });
    }
    const mRawKafkaPub = line.match(/\b(?:new\s+)?ProducerRecord(?:<[^>]*>)?\(\s*(?:"([a-zA-Z0-9_.-]+)"|([a-zA-Z_][a-zA-Z0-9_]*))\s*,/);
    if (mRawKafkaPub) {
      const rawTopic = mRawKafkaPub[1] ?? mRawKafkaPub[2]!;
      const topic = mRawKafkaPub[1] ?? stringConsts.get(rawTopic) ?? resolveLocalUrlVar(lines, i, rawTopic) ?? rawTopic;
      surfaces.push({
        surface_id: `topic:${topic}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "kafka-clients",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: topic },
      });
    }
  }

  surfaces.push(...extractJavaGraphqlClientSurfaces(content, lines, relFile, pkgRoot));
  return surfaces;
}

// ── 6. C# (.NET) ─────────────────────────────────────────────────────────────

function buildDotnetAppSettingsMap(allFiles: readonly string[]): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const rank = (name: string): number => {
    const l = name.toLowerCase();
    if (l === "appsettings.production.json" || l === "appsettings.prod.json") return 0;
    if (l === "appsettings.json") return 1;
    if (l === "appsettings.qa.json" || l === "appsettings.staging.json") return 2;
    if (l === "appsettings.development.json" || l === "appsettings.dev.json") return 3;
    if (l === "local.settings.json") return 4;
    return 5;
  };
  const cfgFiles = allFiles
    .filter((f) => {
      const base = path.basename(f).toLowerCase();
      return (base.startsWith("appsettings") && base.endsWith(".json")) || base === "local.settings.json";
    })
    .sort((a, b) => rank(path.basename(a)) - rank(path.basename(b)));

  const flatten = (obj: unknown, prefix: string): void => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const fullKey = prefix ? `${prefix}:${k}` : k;
      if (typeof v === "string" && v.trim()) {
        const lk = fullKey.toLowerCase();
        if (!map.has(lk)) map.set(lk, v.trim());
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        flatten(v, fullKey);
      }
    }
  };

  for (const abs of cfgFiles) {
    try {
      const raw = fs.readFileSync(abs, "utf8").replace(/^\uFEFF/, "");
      const doc = JSON.parse(raw) as Record<string, unknown>;
      if (path.basename(abs).toLowerCase() === "local.settings.json" && doc.Values && typeof doc.Values === "object") {
        flatten(doc.Values, "");
      } else {
        flatten(doc, "");
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return map;
}

function extractCSharpSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
  csDtoIndex?: CSharpDtoIndex,
  csAppSettingsMap?: ReadonlyMap<string, string>,
): SurfaceRecord[] {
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

  // ── EF Core ModelSnapshot: authoritative current tables + columns + PKs + FKs ──
  if (isModelSnapshot) {
    interface SnapshotCol {
      name: string;
      propName: string;
      type: string;
      required?: boolean;
      primary_key?: boolean;
      references?: string;
    }
    interface SnapshotEntity {
      entityType: string;
      table: string;
      schema?: string;
      lineNum: number;
      columns: SnapshotCol[];
      pkProps: string[];
    }

    const entitiesByType = new Map<string, SnapshotEntity>();
    const entityBlockRx = /modelBuilder\.Entity\(\s*"([^"]+)"\s*,\s*b\s*=>\s*\{([\s\S]*?)^\s*\}\);/gm;
    let eb: RegExpExecArray | null;
    while ((eb = entityBlockRx.exec(content)) !== null) {
      const entityType = eb[1]!;
      const block = eb[2]!;
      const tblMatch = block.match(/b\.ToTable\(\s*"([^"]+)"(?:\s*,\s*"([^"]+)")?/);
      if (!tblMatch) continue;
      const tbl = tblMatch[1]!;
      const schemaName = tblMatch[2];
      const key = `table:${tbl.toLowerCase()}`;
      if (seenLocal.has(key)) continue;
      seenLocal.add(key);

      const pkProps: string[] = [];
      const hasKeyMatch = block.match(/b\.HasKey\(([^)]+)\)/);
      if (hasKeyMatch?.[1]) {
        const keyStrRx = /"([^"]+)"/g;
        let km: RegExpExecArray | null;
        while ((km = keyStrRx.exec(hasKeyMatch[1])) !== null) {
          pkProps.push(km[1]!);
        }
      }
      const pkSet = new Set(pkProps.map((p) => p.toLowerCase()));

      const propRx = /b\.Property<([^>]+)>\(\s*"([^"]+)"\s*\)([\s\S]*?);/g;
      const columnDefs: SnapshotCol[] = [];
      const seenProps = new Set<string>();
      let pm: RegExpExecArray | null;
      while ((pm = propRx.exec(block)) !== null) {
        const clrType = pm[1]!.trim();
        const propName = pm[2]!;
        if (seenProps.has(propName.toLowerCase())) continue;
        seenProps.add(propName.toLowerCase());
        const chain = pm[3]!;
        const colNameOverride = chain.match(/\.HasColumnName\(\s*"([^"]+)"\s*\)/)?.[1];
        const colTypeOverride = chain.match(/\.HasColumnType\(\s*"([^"]+)"\s*\)/)?.[1];
        const isPk = pkSet.has(propName.toLowerCase());
        const required = isPk || chain.includes(".IsRequired()");
        columnDefs.push({
          name: colNameOverride ?? propName,
          propName,
          type: colTypeOverride ?? clrType.replace(/\?$/, ""),
          ...(required ? { required: true } : {}),
          ...(isPk ? { primary_key: true } : {}),
        });
      }
      const lineNum = content.slice(0, eb.index).split("\n").length;
      entitiesByType.set(entityType, {
        entityType,
        table: tbl,
        schema: schemaName,
        lineNum,
        columns: columnDefs,
        pkProps,
      });
    }

    // Second pass: resolve EF Core HasOne(...).WithMany/WithOne(...).HasForeignKey(...) blocks
    const relBlockRx = /modelBuilder\.Entity\(\s*"([^"]+)"\s*,\s*b\s*=>\s*\{([\s\S]*?)^\s*\}\);/gm;
    let rb: RegExpExecArray | null;
    while ((rb = relBlockRx.exec(content)) !== null) {
      const dependentType = rb[1]!;
      const block = rb[2]!;
      if (!block.includes(".HasOne(")) continue;
      const depEntity = entitiesByType.get(dependentType);
      if (!depEntity) continue;

      const hasOneRx = /b\.HasOne\(\s*"([^"]+)"[^;]*?\.HasForeignKey\(([^)]+)\)[^;]*;/g;
      let hm: RegExpExecArray | null;
      while ((hm = hasOneRx.exec(block)) !== null) {
        const principalType = hm[1]!;
        const fkArgsRaw = hm[2]!;
        const principalEntity = entitiesByType.get(principalType);
        const principalTable = principalEntity?.table ?? principalType.split(".").pop()!;
        const principalPk = principalEntity?.columns.find((c) => c.primary_key)?.name ?? "id";

        const fkArgs: string[] = [];
        const argRx = /"([^"]+)"/g;
        let am: RegExpExecArray | null;
        while ((am = argRx.exec(fkArgsRaw)) !== null) {
          fkArgs.push(am[1]!);
        }
        // In WithOne().HasForeignKey("Dependent.Type", "FkProp"), skip leading type arg
        const fkProps =
          fkArgs.length >= 2 && fkArgs[0]!.includes(".") ? fkArgs.slice(1) : fkArgs;
        for (const fkProp of fkProps) {
          const col = depEntity.columns.find(
            (c) =>
              c.propName.toLowerCase() === fkProp.toLowerCase() ||
              c.name.toLowerCase() === fkProp.toLowerCase(),
          );
          if (col && !col.references) {
            col.references = `${principalTable}.${principalPk}`;
          }
        }
      }
    }

    const snapshotContext = content.match(/\[DbContext\(typeof\(([\w.]+)\)\)\]/)?.[1]?.split(".").pop();
    for (const ent of entitiesByType.values()) {
      const serializedCols = ent.columns.map(({ propName: _p, ...rest }) => rest);
      surfaces.push({
        surface_id: `table:${ent.table}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "declarative_spec",
        extractor: "efcore-snapshot",
        file: relFile,
        lines: [ent.lineNum, ent.lineNum],
        details: {
          table: ent.table,
          entity: ent.entityType,
          ...(snapshotContext ? { context: snapshotContext } : {}),
          ...(ent.schema ? { schema: ent.schema } : {}),
          columns: serializedCols.map((c) => c.name),
          column_defs: serializedCols,
        },
      });
    }
    return surfaces;
  }

  // ── Tree-sitter AST extraction for C# [Table("...")] entity classes (columns + PKs + FKs) ──
  const astCsTables = extractCSharpEntityTablesAst(content);
  for (const tbl of astCsTables) {
    const key = `table:${tbl.table.toLowerCase()}`;
    if (seenLocal.has(key)) continue;
    seenLocal.add(key);
    surfaces.push({
      surface_id: `table:${tbl.table}`,
      kind: "table",
      facet: "stores",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor: "efcore-entity",
      file: relFile,
      lines: [tbl.line, tbl.line],
      symbol: tbl.className,
      details: {
        table: tbl.table,
        ...(tbl.schema ? { schema: tbl.schema } : {}),
        ...(tbl.columns.length > 0
          ? {
              columns: tbl.columns.map((c) => c.name),
              column_defs: tbl.columns,
            }
          : {}),
      },
    });
  }

  const routeAttrMatch = content.match(/\[Route\(\s*"([^"]+)"\s*\)\]/);
  const ctrlNameMatch =
    content.match(/class\s+([A-Za-z0-9_]+)Controller\b/) ??
    content.match(/class\s+([A-Za-z0-9_]+)\s*:\s*(?:ControllerBase|Controller)\b/);
  const ctrlPrefix = routeAttrMatch?.[1]
    ? routeAttrMatch[1].replace(/\[controller\]/i, (ctrlNameMatch?.[1] ?? "").toLowerCase())
    : "";

  // Collect class-level string constants & readonly fields for C# URL & Kafka topic resolution
  const csConsts = new Map<string, string>();
  for (const l of lines) {
    const cm =
      l.match(/\b(?:const|(?:static\s+)?readonly)\s+string\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\$@|@\$|\$|@)?"([^"\n]+)"/) ??
      l.match(/\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*Environment\.GetEnvironmentVariable\([^)]+\)\s*\?\?\s*"([^"\n]+)"/);
    if (cm?.[1]) {
      const rawVal = cm[3] ?? cm[2];
      if (!rawVal) continue;
      const isInterp = cm[3] ? (cm[2]?.includes("$") ?? false) : false;
      const val = isInterp
        ? rawVal.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (full, ident: string) => csConsts.get(ident) ?? full)
        : rawVal;
      csConsts.set(cm[1], val);
    }
  }

  // Detect C# gRPC server implementation class (`class CartService : CartService.CartServiceBase` or `: Basket.BasketBase`)
  const csGrpcBaseMatch = content.match(/\bclass\s+([A-Za-z_]\w*)(?:\s*\([^)]*\))?\s*:[^{]*\b(?:[A-Za-z_]\w*\.)?([A-Za-z_]\w*)Base\b/);
  const csGrpcService = csGrpcBaseMatch?.[2];

  // Detect injected/field gRPC clients (`Basket.BasketClient client` or `Grpc.*Client`)
  const csGrpcClientVars = new Map<string, string>();
  const fileUsesGrpc = /\b(?:Grpc|ServerCallContext|CallOptions|GrpcChannel|AsyncUnaryCall)\b/.test(content);
  for (const cm of content.matchAll(/\b(([A-Za-z_]\w*\.)?([A-Z][A-Za-z0-9_]*)Client)\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/g)) {
    const hasQualifier = Boolean(cm[2]);
    const svc = cm[3]!;
    const varName = cm[4]!;
    if (!hasQualifier && !fileUsesGrpc) continue;
    if (/^I[A-Z]/.test(svc)) continue;
    if (!/^(?:Http|Rest|Web|GraphQL|Cosmos|Redis|S3|Blob|Queue|Table|ServiceBus|EventHub|SignalR|OAuth|OpenAI)$/.test(svc)) {
      csGrpcClientVars.set(varName, svc);
    }
  }

  const aspNetAttr = /\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*"([^"]*)"\s*\))?\]/i;
  const aspNetAttrStart = /\[Http(Get|Post|Put|Patch|Delete)\s*\(/i;
  const azHttpTriggerStart = /\[HttpTrigger\s*\(/i;
  const minimalApiStart = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(MapGet|MapPost|MapPut|MapPatch|MapDelete)\s*\(/i;
  const refitAttr = /\[(Get|Post|Put|Patch|Delete)\(\s*"([^"]+)"\s*\)\]/i;
  const httpClientStart = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(GetAsync|GetFromJsonAsync|GetStringAsync|GetStreamAsync|PostAsync|PostAsJsonAsync|PutAsync|PutAsJsonAsync|PatchAsync|DeleteAsync)(?:<[^()\n]+>)?\s*\(/;
  const httpReqMsgStart = /\b(?:new\s+HttpRequestMessage|HttpRequestMessage\s+[a-zA-Z_][a-zA-Z0-9_]*\s*=\s*new)\s*\(/;
  const fluentHttpMethodStart = /\.WithMethod\(\s*HttpMethod\.(Get|Post|Put|Patch|Delete|Head)\s*\)/i;
  const restRequestStart = /\bnew\s+RestRequest\s*\(/;
  const nonHttpReceiverRx = /(?:repo|repository|store|db|context|collection|container|cache|redis|blob|table|queue|cosmos|mongo|set|dao|dal|storage|bus|broker|producer|publisher|mediator|sender|servicebus|eventhub|kafka|rabbitmq)$/i;
  const httpClientReceiverRx = /(?:http|rest|web|api|client|flurl|refit)/i;
  const fileUsesHttpClient = /\b(?:HttpClient|IHttpClientFactory|System\.Net\.Http|HttpRequestMessage|HttpResponseMessage)\b/.test(content);

  // EF Core fluent/attribute table mappings (non-migration files)
  const toTableCall = /\.ToTable\(\s*"([a-zA-Z0-9_.-]+)"/;
  const tableAttr = /\[Table\(\s*"([a-zA-Z0-9_.-]+)"/;
  const isDbContext = /:\s*(?:[A-Za-z0-9_.]+\.)?DbContext\b/.test(content);
  const contextBySetLine = new Map<number, string>();
  if (isDbContext && content.includes("DbSet<")) {
    const tree = parseWithTreeSitter(".cs", content);
    try {
      for (const cls of tree?.rootNode.descendantsOfType("class_declaration") ?? []) {
        const name = cls.childForFieldName("name")?.text;
        if (!name || !cls.namedChildren.some(n => n.type === "base_list" && /\bDbContext\b/.test(n.text))) continue;
        for (const member of cls.childForFieldName("body")?.namedChildren ?? []) {
          if (member.type === "property_declaration") contextBySetLine.set(member.startPosition.row, name);
        }
      }
    } finally { tree?.delete(); }
  }
  const dbSetProp = /\bDbSet<([A-Za-z0-9_]+)>\s+([A-Za-z0-9_]+)\b/;

  // Non-EF document stores: MongoDB & Azure Cosmos DB
  const mongoCollection = /\.GetCollection(?:<[^>]+>)?\(\s*"([a-zA-Z0-9_.-]+)"/;
  const cosmosContainer = /\.GetContainer\(\s*(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)\s*,\s*(?:"([a-zA-Z0-9_.-]+)"|([a-zA-Z_][a-zA-Z0-9_.]*))/;
  const cosmosClientCtor = /\bnew\s+CosmosClient\(/;

  // Messaging: Confluent.Kafka, MassTransit, WolverineFx, Azure Service Bus, RabbitMQ, CAP, NServiceBus, Azure Functions
  const kafkaProduceStart = /\.Produce(?:Batch)?(?:Async)?\s*\(/;
  const kafkaProduce = /\.Produce(?:Batch)?(?:Async)?\s*\(\s*(?:"([a-zA-Z0-9_.-]+)"|([A-Za-z_][A-Za-z0-9_.]*))/;
  const kafkaSubscribe = /\.Subscribe\(\s*(?:"([a-zA-Z0-9_.-]+)"|([A-Za-z_][A-Za-z0-9_.]*))/;
  const eventBusAddSub = /\.AddSubscription<\s*([A-Za-z0-9_.]+)\s*,\s*([A-Za-z0-9_.]+)\s*>\s*\(/;
  // Custom Kafka consumer wrappers: MessageConsumerBase<TKey, TMsg>, DynamicMessageConsumerBase, *KafkaConsumerBase, IKafkaConsumer, IMessageConsumer
  const csharpCustomKafkaConsumer =
    /\bclass\s+([A-Za-z0-9_]+)\s*:[^{]*\b((?:Dynamic)?(?:Message|Kafka)ConsumerBase|I(?:Kafka|Message)Consumer)\b(?:<([^>]+)>)?/;
  const wolverineKafkaSub = /\.ListenToKafkaTopic\(\s*(?:"([a-zA-Z0-9_.-]+)"|([A-Za-z_][A-Za-z0-9_.]*))/;
  const wolverineKafkaPub = /\.ToKafkaTopic\(\s*(?:"([a-zA-Z0-9_.-]+)"|([A-Za-z_][A-Za-z0-9_.]*))/;
  const massTransitConsumer = /:\s*[^{]*\b(?:IConsumer|IHandleMessages|I(?:Async|Integration|Domain)?EventHandler)<([A-Za-z0-9_.]+)>/;
  const hasCSharpGraphQLClient = /\b(?:GraphQLHttpClient|IGraphQLClient|GraphQL\.Client)\b/.test(content);
  const csharpGraphQLSend = /\.Send(Query|Mutation)Async(?:<([A-Za-z0-9_.?]+)>)?\s*\(/;
  const massTransitPublish = /\.Publish(?:<([A-Za-z0-9_.]+)>)?\(\s*(?:new\s+([A-Za-z0-9_.]+)\b)?/;
  const serviceBusSender = /\.CreateSender\(\s*"([a-zA-Z0-9_.-]+)"/;
  const serviceBusSub = /(?:\.CreateProcessor|\[ServiceBusTrigger)\(\s*(?:(?:queueName|topicName)\s*:\s*)?"([a-zA-Z0-9_.:%-]+)"/;
  const azFuncKafkaSub = /\[KafkaTrigger\(\s*(?:brokerList\s*:\s*)?"[^"]+"\s*,\s*(?:topic\s*:\s*)?"([a-zA-Z0-9_.:%-]+)"/;
  const azFuncQueueSub = /\[(?:QueueTrigger|EventHubTrigger|CosmosDBTrigger|BlobTrigger)\(\s*(?:(?:queueName|eventHubName|databaseName|blobPath)\s*:\s*)?"([a-zA-Z0-9_./:%{}-]+)"/;
  const azFuncOutTopic = /\[(?:ServiceBusOutput|EventHubOutput|QueueOutput)\(\s*(?:(?:queueOrTopicName|eventHubName|queueName)\s*:\s*)?"([a-zA-Z0-9_.:%-]+)"/;
  const azFuncEventGridOut = /\[EventGridOutput\([^)]*?(?:Connection|TopicEndpointUri)\s*=\s*"([^"]+)"/;
  const azFuncEventGridSub = /\[EventGridTrigger\b/;
  const azEventGridClientPub = /\.(?:PublishEventsAsync|PublishEventAsync|SendEventsAsync|SendEventAsync)\s*\(/;
  const azFuncOutCosmos = /\[CosmosDBOutput\(\s*(?:databaseName\s*:\s*)?"([a-zA-Z0-9_.:%-]+)"\s*,\s*(?:containerName\s*:\s*)?"([a-zA-Z0-9_.:%-]+)"/;

  const resolveAzBindingName = (raw: string): { channel: string; configKey?: string } => {
    const mPct = raw.match(/^%([^%]+)%$/);
    const cfgKey = mPct ? mPct[1]!.trim() : raw.includes(":") && !/\s/.test(raw) ? raw.trim() : undefined;
    if (!cfgKey) return { channel: raw };
    const resolved = csAppSettingsMap?.get(cfgKey.toLowerCase());
    if (resolved && !resolved.startsWith("%") && !resolved.startsWith("$")) {
      return { channel: resolved, configKey: cfgKey };
    }
    const fallback = cfgKey
      .toLowerCase()
      .replace(/(?::(?:queuename|topicname|kafkatopic|topic|subscriptionname|containername|containerid|container|databasename|databaseid|database|name|connectionstring|connection))$/i, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return { channel: fallback || cfgKey.toLowerCase().replace(/[^a-z0-9]+/g, "-"), configKey: cfgKey };
  };
  const rabbitPublish = /\.BasicPublish(?:Async)?\([^)]*routingKey\s*:\s*"([a-zA-Z0-9_.-]+)"/;
  const rabbitConsume = /\.BasicConsume(?:Async)?\([^)]*queue\s*:\s*"([a-zA-Z0-9_.-]+)"/;
  const capSubscribe = /\[CapSubscribe\(\s*"([a-zA-Z0-9_.-]+)"/;
  const capPublish = /\.PublishAsync\(\s*"([a-zA-Z0-9_.-]+)"/;

  // SignalR WebSocket hubs & Minimal API MapGroup
  const signalRHub = /\.MapHub<([A-Za-z0-9_.]+)>\(\s*"([^"]+)"/;
  const mapGroupRx = /\b(?:var\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([a-zA-Z_][a-zA-Z0-9_.]*)\.MapGroup\(\s*"([^"]+)"/;
  const mapGroups = new Map<string, string>();
  for (const l of lines) {
    const mg = l.match(mapGroupRx);
    if (mg) {
      const parentPrefix = mapGroups.get(mg[2]!) ?? "";
      mapGroups.set(mg[1]!, parentPrefix ? joinPaths(parentPrefix, mg[3]!) : mg[3]!);
    }
  }

  // Jobs: Hangfire, Quartz, Azure Functions TimerTrigger
  const hangfireJob = /RecurringJob\.AddOrUpdate(?:<[^>]+>)?\(\s*"([a-zA-Z0-9_.-]+)"/;
  const quartzJob = /class\s+([A-Za-z0-9_]+)\s*:[^{]*\b(?:IJob|[A-Z][A-Za-z0-9_]*QuartzJob)\b/;
  const azFuncTimer = /\[TimerTrigger\(/;

  const isApiController = /\[ApiController\b/.test(content);
  const usingNamespaces = [...content.matchAll(/^\s*using\s+([A-Za-z_][A-Za-z0-9_.]*)\s*;/gm)].map((m) => m[1]!);

  const pushUnique = (rec: SurfaceRecord) => {
    if (seenLocal.has(rec.surface_id)) return;
    seenLocal.add(rec.surface_id);
    surfaces.push(rec);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith("//")) continue;

    let mAsp = line.match(aspNetAttr);
    if (!mAsp && aspNetAttrStart.test(line)) {
      const joined = collectMultiLineExpr(lines, i, 5, false);
      mAsp = joined.match(aspNetAttr);
    }
    if (mAsp) {
      const method = mAsp[1]!.toUpperCase();
      const actionPath = mAsp[2] ?? "";
      // Leading "/" or "~/" in ASP.NET Core overrides the controller-level [Route] prefix
      let routePath =
        actionPath.startsWith("/") || actionPath.startsWith("~/")
          ? actionPath.replace(/^~/, "")
          : joinPaths(ctrlPrefix, actionPath);
      const findActionName = (): string | undefined => {
        const nextSig = lines
          .slice(i + 1, Math.min(i + 12, lines.length))
          .filter((l) => {
            const t = l.trim();
            return t.length > 0 && !t.startsWith("[") && !t.startsWith("//") && !t.startsWith("///");
          })
          .join(" ");
        const actionMatch = nextSig.match(
          /\b(?:public|private|protected|internal|async|virtual|override|static|sealed|new)\s+(?:[\w<>,?.\[\]\s]+?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(/,
        ) ?? nextSig.match(/\b([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(/);
        const actionName = actionMatch?.[1];
        return actionName && !/^(if|for|while|switch|catch|return|new|await)$/i.test(actionName) ? actionName : undefined;
      };
      if (/\[action\]/i.test(routePath)) {
        const actionName = findActionName();
        if (actionName) {
          routePath = routePath.replace(/\[action\]/gi, actionName);
        }
      } else if (!ctrlPrefix && !actionPath && ctrlNameMatch?.[1]) {
        // Conventional MVC routing (app.MapDefaultControllerRoute()): /{Controller}/{Action}
        const actionName = findActionName();
        routePath = actionName ? `/${ctrlNameMatch[1]}/${actionName}` : `/${ctrlNameMatch[1]}`;
      }
      const actionContract = extractAspNetActionContract(
        lines,
        i,
        method,
        isApiController,
        usingNamespaces,
        csDtoIndex,
      );
      const noSchemaInSignature =
        actionContract.parameters.length === 0 &&
        !actionContract.request_body &&
        actionContract.responses.length === 0;
      surfaces.push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "aspnetcore",
        file: relFile,
        lines: [i + 1, i + 1],
        ...(actionContract.actionName ? { symbol: actionContract.actionName } : {}),
        details: {
          method,
          path: routePath,
          ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
          ...(actionContract.parameters.length > 0 ? { parameters: actionContract.parameters } : {}),
          ...(actionContract.request_body ? { request_body: actionContract.request_body } : {}),
          ...(actionContract.responses.length > 0 ? { responses: actionContract.responses } : {}),
        },
      });
    }

    // Azure Functions [HttpTrigger(..., "get", "post", Route = "orders/{id}")]
    if (azHttpTriggerStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 6, false);
      const routeMatch = expr.match(/\bRoute\s*=\s*"([^"]+)"/i);
      const fnNameMatch = lines
        .slice(Math.max(0, i - 4), i + 1)
        .join(" ")
        .match(/\[Function(?:Name)?\(\s*(?:"([^"]+)"|nameof\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\))\s*\)\]/);
      const rawRoute = routeMatch?.[1] ?? fnNameMatch?.[1] ?? fnNameMatch?.[2];
      if (rawRoute) {
        const routePath = rawRoute.startsWith("/") ? rawRoute : `/api/${rawRoute.replace(/^\/+/, "")}`;
        const verbMatches = [...expr.matchAll(/"(get|post|put|patch|delete|head|options)"/gi)].map((m) => m[1]!.toUpperCase());
        const methods = verbMatches.length > 0 ? [...new Set(verbMatches)] : ["ANY"];
        for (const method of methods) {
          const fnContract = extractAspNetActionContract(lines, Math.max(0, i - 3), method, true, usingNamespaces, csDtoIndex);
          const noSchemaInSignature =
            fnContract.parameters.length === 0 && !fnContract.request_body && fnContract.responses.length === 0;
          pushUnique({
            surface_id: `route:${method}:${routePath}`,
            kind: "route",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "azure-functions-http",
            file: relFile,
            lines: [i + 1, i + 1],
            ...(fnContract.actionName ? { symbol: fnContract.actionName } : {}),
            details: {
              method,
              path: routePath,
              ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
              ...(fnContract.parameters.length > 0 ? { parameters: fnContract.parameters } : {}),
              ...(fnContract.request_body ? { request_body: fnContract.request_body } : {}),
              ...(fnContract.responses.length > 0 ? { responses: fnContract.responses } : {}),
            },
          });
        }
      }
    }

    if (minimalApiStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 6, true);
      const mMin = expr.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\.(MapGet|MapPost|MapPut|MapPatch|MapDelete)\s*\(\s*"([^"]+)"/i);
      if (mMin) {
        const receiver = mMin[1]!;
        const method = mMin[2]!.replace(/^Map/i, "").toUpperCase();
        const groupPrefix = mapGroups.get(receiver) ?? "";
        const routePath = groupPrefix ? joinPaths(groupPrefix, mMin[3]!) : mMin[3]!;
        // Extract minimal API lambda / named handler method DTO param & TypedResults/Produces<T> response
        const namedHandler = expr.match(/,\s*([A-Z][A-Za-z0-9_]*)\s*\)/)?.[1];
        let fnContract: ReturnType<typeof extractAspNetActionContract> | undefined;
        if (namedHandler) {
          const fnRe = new RegExp(`\\b${namedHandler}\\s*\\(`);
          const fnIdx = lines.findIndex((l) => fnRe.test(l) && !/\.\s*Map(?:Get|Post|Put|Patch|Delete)\b/i.test(l));
          if (fnIdx > 0) {
            fnContract = extractAspNetActionContract(lines, fnIdx - 1, method, true, usingNamespaces, csDtoIndex);
          }
        }
        const minBodyCandidates: string[] = [];
        const minParamRe = /(?:[A-Z][A-Za-z0-9_]*\.)*([A-Z][A-Za-z0-9_]*)(?:\[\])?\s+[a-z_][A-Za-z0-9_]*\s*(?:,|\)\s*=>)/g;
        let pm: RegExpExecArray | null;
        while ((pm = minParamRe.exec(expr)) !== null) {
          const typeName = pm[1]!;
          if (/^(?:HttpContext|HttpRequest|HttpResponse|CancellationToken|ClaimsPrincipal|IServiceProvider|IHttpClientFactory|IMessageBus|ILogger|IConfiguration)$/.test(typeName)) continue;
          if (/^I[A-Z]/.test(typeName)) continue;
          minBodyCandidates.push(typeName);
        }
        const matchedMinDto = csDtoIndex
          ? minBodyCandidates.map((n) => csDtoIndex.byName.get(n)?.[0]).find(Boolean)
          : undefined;
        const fallbackMinType = !matchedMinDto && /^(POST|PUT|PATCH)$/.test(method) ? minBodyCandidates[0] : undefined;
        const prodMatch = lines.slice(i, Math.min(lines.length, i + 6)).join(" ").match(/\.Produces\s*<\s*(?:[A-Z][A-Za-z0-9_]*\.)*([A-Z][A-Za-z0-9_]*)\s*>\s*\(\s*(\d{3})?/);
        const respDto = prodMatch?.[1] && csDtoIndex ? csDtoIndex.byName.get(prodMatch[1])?.[0] : undefined;
        const reqBody = fnContract?.request_body ?? (matchedMinDto
          ? { content_type: "application/json", required: true, schema_name: matchedMinDto.name, fields: matchedMinDto.fields }
          : fallbackMinType
            ? { content_type: "application/json", required: true, schema_name: fallbackMinType, fields: [] }
            : undefined);
        const resps = (fnContract?.responses.length ? fnContract.responses : null) ?? (prodMatch?.[1]
          ? [{ status: prodMatch[2] ?? "200", description: "OK", content_type: "application/json", schema_name: prodMatch[1], fields: respDto?.fields ?? [] }]
          : []);
        const params = fnContract?.parameters ?? [];
        const noSchemaInSignature = params.length === 0 && !reqBody && resps.length === 0;
        surfaces.push({
          surface_id: `route:${method}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "aspnetcore-minimal",
          file: relFile,
          lines: [i + 1, i + 1],
          ...(namedHandler ? { symbol: namedHandler } : {}),
          details: {
            method,
            path: routePath,
            ...(noSchemaInSignature ? { no_schema_in_signature: true } : {}),
            ...(params.length > 0 ? { parameters: params } : {}),
            ...(reqBody ? { request_body: reqBody } : {}),
            ...(resps.length > 0 ? { responses: resps } : {}),
          },
        });
        continue;
      }
    }

    const mRefit = line.match(refitAttr) ?? (/\[(Get|Post|Put|Patch|Delete)\s*\(/i.test(line) ? collectMultiLineExpr(lines, i, 4, false).match(refitAttr) : null);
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

    // YARP MapForwarder(pattern, destinationPrefix, transformerPath?)
    const mFwd = line.match(/\.MapForwarder\(\s*"([^"]+)"\s*,\s*"([^"]+)"(?:\s*,\s*"([^"]+)")?/);
    if (mFwd) {
      const inPath = mFwd[1]!.startsWith("/") ? mFwd[1]! : `/${mFwd[1]!}`;
      const destHost = mFwd[2]!;
      const destPath = mFwd[3] ? (mFwd[3].startsWith("/") ? mFwd[3] : `/${mFwd[3]}`) : inPath;
      pushUnique({
        surface_id: `route:ANY:${inPath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "yarp-forwarder",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method: "ANY", path: inPath, forward_to: destHost },
      });
      pushUnique({
        surface_id: `outbound:ANY:${destPath}@${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "yarp-forwarder",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method: "ANY", path: destPath, target: destHost },
      });
    }

    // ASP.NET Core MapHealthChecks("/health")
    const mHealth = line.match(/\.MapHealthChecks\(\s*"([^"]+)"/);
    if (mHealth?.[1]) {
      const healthPath = mHealth[1].startsWith("/") ? mHealth[1] : `/${mHealth[1]}`;
      pushUnique({
        surface_id: `route:GET:${healthPath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "aspnetcore-health",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method: "GET", path: healthPath },
      });
    }

    // C# gRPC server registration: `app.MapGrpcService<BasketService>()`
    const mMapGrpc = line.match(/\.MapGrpcService<\s*([A-Za-z0-9_.]+)\s*>\s*\(/);
    if (mMapGrpc?.[1]) {
      const svcName = mMapGrpc[1].split(".").pop()!;
      pushUnique({
        surface_id: `route:gRPC:/${svcName}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "csharp-grpc-server",
        file: relFile,
        lines: [i + 1, i + 1],
        symbol: svcName,
        details: { method: "gRPC", path: `/${svcName}`, service: svcName },
      });
    }

    // C# gRPC server RPC override inside `*Base` class: `public override Task<...> GetBasket(..., ServerCallContext context)`
    if (csGrpcService && /\boverride\b/.test(line)) {
      const sig = collectMultiLineExpr(lines, i, 4, false);
      const mRpc = sig.match(/\boverride\s+(?:async\s+)?Task(?:<[^>]+>)?\s+([A-Z][A-Za-z0-9_]*)\s*\([^)]*ServerCallContext\b/);
      if (mRpc?.[1]) {
        const rpcName = mRpc[1];
        const rpcPath = `/${csGrpcService}/${rpcName}`;
        pushUnique({
          surface_id: `route:gRPC:${rpcPath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "csharp-grpc-server",
          file: relFile,
          lines: [i + 1, i + 1],
          symbol: `${csGrpcService}.${rpcName}`,
          details: { method: "gRPC", path: rpcPath, service: csGrpcService, rpc: rpcName },
        });
      }
    }

    // C# gRPC client DI registration: `AddGrpcClient<Basket.BasketClient>(o => o.Address = new("http://basket-api"))`
    const mAddGrpcClient = line.match(/\.AddGrpcClient<\s*([A-Za-z0-9_.]+)\s*>\s*\(/);
    if (mAddGrpcClient?.[1]) {
      const rawType = mAddGrpcClient[1].split(".").pop()!;
      const svcName = rawType.replace(/Client$/, "") || rawType;
      const expr = collectMultiLineExpr(lines, i, 5, true);
      const addrMatch = expr.match(/Address\s*=\s*new(?:\s+Uri)?\(\s*"([^"]+)"/);
      pushUnique({
        surface_id: `outbound:gRPC:/${svcName}@${relFile}#L${i + 1}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "csharp-grpc-client",
        file: relFile,
        lines: [i + 1, i + 1],
        symbol: svcName,
        details: {
          method: "gRPC",
          path: `/${svcName}`,
          service: svcName,
          client_kind: "grpc-client",
          ...(addrMatch?.[1] ? { target: addrMatch[1] } : {}),
        },
      });
    }

    // C# gRPC `*Client` method invocations: `basketClient.GetBasketAsync(...)`
    if (csGrpcClientVars.size > 0) {
      for (const [varName, svcName] of csGrpcClientVars) {
        const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const mGrpcCall = line.match(new RegExp(`\\b${escaped}\\.([A-Z][A-Za-z0-9_]*Async)\\s*\\(`));
        if (mGrpcCall?.[1]) {
          const rpcName = mGrpcCall[1].replace(/Async$/, "");
          const rpcPath = `/${svcName}/${rpcName}`;
          pushUnique({
            surface_id: `outbound:gRPC:${rpcPath}@${relFile}#L${i + 1}`,
            kind: "outbound_call",
            facet: "outbound_calls",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "csharp-grpc-client",
            file: relFile,
            lines: [i + 1, i + 1],
            symbol: `${svcName}.${rpcName}`,
            details: { method: "gRPC", path: rpcPath, service: svcName, rpc: rpcName, client_kind: "grpc-client" },
          });
        }
      }
    }

    if (httpClientStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 8, true);
      const mHc = expr.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\.(GetAsync|GetFromJsonAsync|GetStringAsync|GetStreamAsync|PostAsync|PostAsJsonAsync|PutAsync|PutAsJsonAsync|PatchAsync|DeleteAsync)(?:<[^()]+>)?\s*\(\s*([^,)]+)/);
      if (mHc) {
        const receiver = mHc[1]!;
        const fn = mHc[2]!.toLowerCase();
        const rawArg = mHc[3]!.trim();
        const isJsonHttp = fn.includes("fromjson") || fn.includes("asjson") || fn.includes("getstring") || fn.includes("getstream");
        const isNonHttpReceiver = nonHttpReceiverRx.test(receiver);
        const resolved = extractUrlFromExpr(rawArg, lines, i, csConsts);
        const hasUrlArg = Boolean(resolved && /\/|https?:\/\//i.test(resolved));
        if (!isNonHttpReceiver && (isJsonHttp || hasUrlArg || (fileUsesHttpClient && httpClientReceiverRx.test(receiver)))) {
          const method = fn.startsWith("post")
            ? "POST"
            : fn.startsWith("put")
              ? "PUT"
              : fn.startsWith("patch")
                ? "PATCH"
                : fn.startsWith("delete")
                  ? "DELETE"
                  : "GET";
          const normalizedInput = resolved && !resolved.startsWith("/") && !/^https?:\/\//i.test(resolved) && /^[a-zA-Z0-9_.-]+(?:\/|$)/.test(resolved)
            ? `/${resolved}`
            : resolved;
          const normPath = normalizedInput ? normalizeRouteTarget(normalizedInput) : undefined;
          const host = resolved ? extractUrlHost(resolved) : undefined;
          surfaces.push({
            surface_id: normPath ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}` : `outbound:httpclient:${relFile}#L${i + 1}`,
            kind: "outbound_call",
            facet: "outbound_calls",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "csharp-httpclient",
            file: relFile,
            lines: [i + 1, i + 1],
            details: {
              method,
              ...(normPath ? { path: normPath } : { dynamic: true }),
              ...(host ? { host } : {}),
            },
          });
        }
      }
    } else if (httpReqMsgStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 8, true);
      const mReq = expr.match(
        /\b(?:new\s+HttpRequestMessage|HttpRequestMessage\s+[a-zA-Z_][a-zA-Z0-9_]*\s*=\s*new)\s*\(\s*HttpMethod\.(Get|Post|Put|Patch|Delete|Head)\s*,\s*(new\s+Uri\s*\([^)]*\)|[^,)]+)/i,
      );
      if (mReq) {
        const method = mReq[1]!.toUpperCase();
        const resolved = extractUrlFromExpr(mReq[2]!.trim(), lines, i, csConsts);
        const normPath = resolved ? normalizeRouteTarget(resolved) : undefined;
        const host = resolved ? extractUrlHost(resolved) : undefined;
        surfaces.push({
          surface_id: normPath ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}` : `outbound:httpclient:${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "csharp-httpclient",
          file: relFile,
          lines: [i + 1, i + 1],
          details: {
            method,
            ...(normPath ? { path: normPath } : { dynamic: true }),
            ...(host ? { host } : {}),
          },
        });
      }
    } else if (fluentHttpMethodStart.test(line)) {
      const mMethod = line.match(fluentHttpMethodStart);
      if (mMethod?.[1]) {
        const method = mMethod[1].toUpperCase();
        const chainWindow = lines.slice(Math.max(0, i - 2), Math.min(lines.length, i + 10)).join(" ");
        const mUri = chainWindow.match(/\.With(?:Uri|Url|RequestUri|Endpoint)\(\s*(new\s+Uri\s*\([^)]*\)|[^,)]+)/i);
        const rawUri = mUri?.[1]?.trim();
        const resolved = rawUri ? extractUrlFromExpr(rawUri, lines, i, csConsts) : undefined;
        const normalizedInput = resolved && !resolved.startsWith("/") && !/^https?:\/\//i.test(resolved) && /^[a-zA-Z0-9_.-]+\//.test(resolved)
          ? `/${resolved}`
          : resolved;
        const normPath = normalizedInput ? normalizeRouteTarget(normalizedInput) : undefined;
        const host = resolved ? extractUrlHost(resolved) : undefined;
        surfaces.push({
          surface_id: normPath ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}` : `outbound:httpclient:${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "csharp-httpclient",
          file: relFile,
          lines: [i + 1, i + 1],
          details: {
            method,
            ...(normPath ? { path: normPath } : { dynamic: true }),
            ...(host ? { host } : {}),
            client_kind: "fluent-http-builder",
          },
        });
      }
    } else if (restRequestStart.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 6, true);
      const mRest = expr.match(/\bnew\s+RestRequest\s*\(\s*([^,)]+)(?:\s*,\s*Method\.(Get|Post|Put|Patch|Delete))?/i);
      if (mRest) {
        const method = (mRest[2] ?? "GET").toUpperCase();
        const resolved = extractUrlFromExpr(mRest[1]!.trim(), lines, i, csConsts);
        const normPath = resolved ? normalizeRouteTarget(resolved) : undefined;
        const host = resolved ? extractUrlHost(resolved) : undefined;
        surfaces.push({
          surface_id: normPath ? `outbound:${method}:${normPath}@${relFile}#L${i + 1}` : `outbound:restsharp:${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "csharp-restsharp",
          file: relFile,
          lines: [i + 1, i + 1],
          details: {
            method,
            ...(normPath ? { path: normPath } : { dynamic: true }),
            ...(host ? { host } : {}),
          },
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
          details: { table: tbl, entity: mDbSet[1]!, context: contextBySetLine.get(i) },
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
        details: { table: tbl, store_kind: "cosmosdb-sql", storage_provider: "azure-cosmosdb", storage_engine: "cosmos-sql", storage_api: "nosql" },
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
        details: { table: "cosmos-db", store_kind: "cosmosdb-sql", storage_provider: "azure-cosmosdb", storage_engine: "cosmos-sql", storage_api: "nosql" },
      });
    }

    // Messaging: Kafka / WolverineFx / MassTransit / NServiceBus / Azure Service Bus / RabbitMQ / EventBus / CAP
    if (kafkaProduceStart.test(line)) {
      const kpExpr = collectMultiLineExpr(lines, i, 5, true);
      const mKp = kpExpr.match(kafkaProduce);
      if (mKp) {
        const ch = mKp[1] ?? (mKp[2] ? (csConsts.get(mKp[2]) ?? csConsts.get(mKp[2].split(".").pop()!)) : undefined);
        if (ch) {
          pushUnique({
            surface_id: `topic:${ch}`,
            kind: "topic",
            facet: "messages_published",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "confluent-kafka",
            file: relFile,
            lines: [i + 1, i + 1],
            details: { channel: ch },
          });
        }
      }
    }
    const mKs = line.match(kafkaSubscribe);
    if (mKs && (/Kafka|IConsumer|ConsumerBuilder|Confluent/i.test(content) || Boolean(mKs[1]))) {
      const ch = mKs[1] ?? (mKs[2] ? (csConsts.get(mKs[2]) ?? csConsts.get(mKs[2].split(".").pop()!)) : undefined);
      if (ch) {
        pushUnique({
          surface_id: `subscription:${ch}`,
          kind: "subscription",
          facet: "messages_consumed",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "confluent-kafka",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { channel: ch },
        });
      }
    }
    // RabbitMQ / EventBus `AddSubscription<TEvent, THandler>()`
    const mEbSub = line.match(eventBusAddSub);
    if (mEbSub?.[1] && mEbSub[2]) {
      const eventName = mEbSub[1].split(".").pop()!;
      const handlerName = mEbSub[2].split(".").pop()!;
      pushUnique({
        surface_id: `subscription:${eventName}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "rabbitmq-eventbus",
        file: relFile,
        lines: [i + 1, i + 1],
        symbol: handlerName,
        details: { channel: eventName, event: eventName, handler: handlerName },
      });
    }
    // RabbitMQ / EventBus `eventBus.PublishAsync(new OrderStartedIntegrationEvent(...))`
    if (/\b(?:IEventBus|eventBus|_eventBus)\b/.test(content) && /\.PublishAsync\s*\(/.test(line)) {
      const mNewEvt = line.match(/\.PublishAsync\s*\(\s*new\s+([A-Za-z0-9_.]+)\s*\(/);
      const evtName = mNewEvt?.[1]?.split(".").pop();
      if (evtName) {
        pushUnique({
          surface_id: `topic:${evtName}`,
          kind: "topic",
          facet: "messages_published",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "rabbitmq-eventbus",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { channel: evtName, event: evtName },
        });
      }
    }
    const mCustomKafka = line.match(csharpCustomKafkaConsumer);
    if (mCustomKafka) {
      const className = mCustomKafka[1]!;
      const baseName = mCustomKafka[2]!;
      const genericArgs = mCustomKafka[3]
        ?.split(",")
        .map((a) => a.trim())
        .filter(Boolean);
      const msgType = genericArgs && genericArgs.length > 0 ? genericArgs[genericArgs.length - 1]!.split(".").pop() : undefined;
      pushUnique({
        surface_id: `subscription:consumer:${className}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "csharp-kafka-consumer",
        file: relFile,
        lines: [i + 1, i + 1],
        symbol: className,
        details: {
          consumer_class: className,
          base_class: baseName,
          ...(msgType ? { message_type: msgType } : {}),
          channel_source: "config",
          dynamic: true,
        },
      });
    }
    if (hasCSharpGraphQLClient) {
      const mGql = line.match(csharpGraphQLSend);
      if (mGql) {
        const opKind = mGql[1]!.toLowerCase();
        const rawRespType = mGql[2]?.replace(/\?$/, "").split(".").pop();
        const respType = rawRespType && !/^[A-Z]$/.test(rawRespType) ? rawRespType : undefined;
        const opLabel = respType ?? `${path.basename(relFile, ".cs")}:${opKind}:${i + 1}`;
        pushUnique({
          surface_id: `outbound:GRAPHQL:${opKind}:${opLabel}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "csharp-graphql-client",
          file: relFile,
          lines: [i + 1, i + 1],
          ...(respType ? { symbol: respType } : {}),
          details: {
            method: "POST",
            protocol: "graphql",
            path: "/graphql",
            operation_kind: opKind,
            ...(respType ? { response_type: respType } : {}),
            client_kind: "graphql-client",
            dynamic: true,
            dynamic_query: true,
            dynamic_reason: "dynamic_document",
          },
        });
      }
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
    const azWindow =
      /\[(?:KafkaTrigger|ServiceBusTrigger|QueueTrigger|EventHubTrigger|CosmosDBTrigger|BlobTrigger|ServiceBusOutput|EventHubOutput|QueueOutput|EventGridOutput|CosmosDBOutput)\b/.test(line)
        ? lines.slice(i, Math.min(lines.length, i + 10)).join(" ")
        : line;

    const mAzKafka = azWindow.match(azFuncKafkaSub);
    if (mAzKafka) {
      const { channel: rawResolved, configKey } = resolveAzBindingName(mAzKafka[1]!);
      const channel = rawResolved.replace(/^(?:dev|test|qa|stg|stage|staging|prod|local)\./i, "");
      pushUnique({
        surface_id: `subscription:${channel}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "azure-functions-kafka",
        file: relFile,
        lines: [i + 1, i + 1],
        details: {
          channel,
          ...(rawResolved !== channel ? { raw_channel: rawResolved } : {}),
          ...(configKey ? { config_key: configKey } : {}),
          transport: "kafka",
        },
      });
    }

    const mSbSub = azWindow.match(serviceBusSub);
    if (mSbSub) {
      const { channel, configKey } = resolveAzBindingName(mSbSub[1]!);
      pushUnique({
        surface_id: `subscription:${channel}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "azure-servicebus",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel, ...(configKey ? { config_key: configKey } : {}) },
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
    const mAzQ = azWindow.match(azFuncQueueSub);
    if (mAzQ) {
      const { channel, configKey } = resolveAzBindingName(mAzQ[1]!);
      pushUnique({
        surface_id: `subscription:${channel}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "azure-functions",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel, ...(configKey ? { config_key: configKey } : {}) },
      });
    }

    if (azFuncEventGridSub.test(line)) {
      const fnNameMatch = lines.slice(Math.max(0, i - 4), Math.min(lines.length, i + 4)).join(" ")
        .match(/\[Function(?:Name)?\(\s*(?:nameof\(([A-Za-z0-9_]+)\)|"([^"]+)")/);
      const channel = (fnNameMatch?.[1] ?? fnNameMatch?.[2] ?? path.basename(relFile, ".cs"))
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-");
      pushUnique({
        surface_id: `subscription:eventgrid-${channel}`,
        kind: "subscription",
        facet: "messages_consumed",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "azure-functions",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel: `eventgrid-${channel}`, transport: "eventgrid" },
      });
    }

    const mAzOutTopic = azWindow.match(azFuncOutTopic);
    if (mAzOutTopic) {
      const { channel, configKey } = resolveAzBindingName(mAzOutTopic[1]!);
      pushUnique({
        surface_id: `topic:${channel}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "azure-functions",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel, ...(configKey ? { config_key: configKey } : {}) },
      });
    }

    const mAzEgOut = azWindow.match(azFuncEventGridOut);
    if (mAzEgOut) {
      const rawConn = mAzEgOut[1]!.trim();
      const channel = rawConn.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      if (channel) {
        pushUnique({
          surface_id: `topic:${channel}`,
          kind: "topic",
          facet: "messages_published",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "azure-functions",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { channel, config_key: rawConn, transport: "eventgrid" },
        });
      }
    }

    if (azEventGridClientPub.test(line) && /EventGrid/i.test(content)) {
      const stem = path
        .basename(relFile, ".cs")
        .toLowerCase()
        .replace(/(?:repository|service|publisher|client|sender)$/i, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      const channel = stem && stem !== "eventgrid" ? `eventgrid-${stem}` : "eventgrid-events";
      pushUnique({
        surface_id: `topic:${channel}`,
        kind: "topic",
        facet: "messages_published",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "azure-eventgrid",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { channel, transport: "eventgrid" },
      });
    }

    const mAzOutCosmos = azWindow.match(azFuncOutCosmos);
    if (mAzOutCosmos) {
      const db = resolveAzBindingName(mAzOutCosmos[1]!).channel;
      const container = resolveAzBindingName(mAzOutCosmos[2]!).channel;
      pushUnique({
        surface_id: `table:${container}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "azure-functions",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { table: container, database: db, store_kind: "cosmosdb-sql", storage_provider: "azure-cosmosdb", storage_engine: "cosmos-sql", storage_api: "nosql" },
      });
    }

    // SignalR hubs (Minimal API MapGroup prefixes are already resolved in the pre-pass)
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
      const hfSched = extractHangfireSchedule(lines.slice(i, Math.min(lines.length, i + 3)).join(" "));
      pushUnique({
        surface_id: `job:${mHf[1]!}`,
        kind: "job",
        facet: "jobs",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "hangfire",
        file: relFile,
        lines: [i + 1, i + 1],
        details: {
          name: mHf[1]!,
          ...(hfSched.cron ? { cron: hfSched.cron } : {}),
          ...(hfSched.every ? { every: hfSched.every } : {}),
        },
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
      const fnNameMatch = lines
        .slice(Math.max(0, i - 4), i + 1)
        .join("\n")
        .match(/\[Function(?:Name)?\(\s*(?:"([^"]+)"|nameof\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\))/);
      const fnName = fnNameMatch?.[1] ?? fnNameMatch?.[2];
      if (fnName) {
        const azSched = extractAzureTimerSchedule(line);
        pushUnique({
          surface_id: `job:${fnName}`,
          kind: "job",
          facet: "jobs",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "azure-functions",
          file: relFile,
          lines: [i + 1, i + 1],
          details: {
            name: fnName,
            ...(azSched.cron ? { cron: azSched.cron } : {}),
            ...(azSched.every ? { every: azSched.every } : {}),
          },
        });
      }
    }
  }

  surfaces.push(...extractCSharpGraphqlAndCodeFirstSurfaces(content, lines, relFile, pkgRoot, csDtoIndex));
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

// ── 7. Salesforce Apex (.cls / .trigger) ────────────────────────────────────

function resolveApexCalloutExpr(
  expr: string,
  constants: ReadonlyMap<string, string>,
  namedCreds: ReadonlyMap<string, SalesforceNamedCredentialInfo>,
): { host?: string; path?: string; url?: string; namedCredential?: string; raw?: string } | undefined {
  // Expand leading identifier constants joined with `+`, e.g. NAMED_CREDENTIAL + USER_ACCOUNT_PATH + ...
  const parts = expr.split("+").map((p) => p.trim());
  let resolved = "";
  for (const part of parts) {
    const lit = part.match(/^'([^']*)'$/);
    if (lit) {
      resolved += lit[1]!;
      continue;
    }
    const id = part.match(/^([A-Za-z_][A-Za-z0-9_]*)$/);
    if (id && constants.has(id[1]!)) {
      resolved += constants.get(id[1]!)!;
      continue;
    }
    // Dynamic segment (variable/method call) -> placeholder if we already have a prefix
    if (resolved) {
      resolved += "{param}";
    } else {
      return undefined;
    }
  }
  if (!resolved) return undefined;

  const calloutMatch = resolved.match(/^callout:([A-Za-z0-9_]+)(\/.*)?$/i);
  if (calloutMatch) {
    const credName = calloutMatch[1]!;
    const suffix = calloutMatch[2] ?? "";
    const cred = namedCreds.get(credName.toLowerCase());
    if (cred) {
      const combinedPath = joinPaths(cred.basePath === "/" ? "" : cred.basePath, suffix) || "/";
      return {
        host: cred.host,
        path: normalizeRouteTarget(combinedPath) ?? combinedPath,
        url: cred.url,
        namedCredential: cred.name,
        raw: resolved,
      };
    }
    const normSuffix = suffix ? normalizeRouteTarget(suffix) ?? suffix : "/";
    return {
      path: normSuffix,
      namedCredential: credName,
      raw: resolved,
    };
  }

  if (/^https?:\/\//i.test(resolved)) {
    const host = extractUrlHost(resolved);
    const normPath = normalizeRouteTarget(resolved) ?? "/";
    return { host, path: normPath, url: resolved, raw: resolved };
  }

  return undefined;
}

function extractApexClassSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
  namedCreds: ReadonlyMap<string, SalesforceNamedCredentialInfo>,
  readFile?: (p: string) => string | undefined,
): SurfaceRecord[] {
  const content = readFile ? readFile(absFile) : fs.readFileSync(absFile, "utf8");
  if (!content) return [];
  // Skip Apex test classes authoritatively marked with @isTest
  if (/@istest\b/i.test(content.slice(0, 2000))) return [];

  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];

  // Index string constants in this class for callout/path resolution
  const constants = new Map<string, string>();
  const calloutConstants: Array<{ name: string; value: string; line: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const mConst = line.match(/\bString\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*'([^']+)'/i);
    if (mConst) {
      constants.set(mConst[1]!, mConst[2]!);
      if (/^callout:/i.test(mConst[2]!)) {
        calloutConstants.push({ name: mConst[1]!, value: mConst[2]!, line: i + 1 });
      }
    }
  }

  // 1. @RestResource inbound HTTP endpoints
  const restMatch = content.match(/@RestResource\s*\(\s*urlMapping\s*=\s*['"]([^'"]+)['"]\s*\)/i);
  if (restMatch) {
    const rawMapping = restMatch[1]!.trim();
    const fullPath = `/services/apexrest${rawMapping.startsWith("/") ? rawMapping : `/${rawMapping}`}`;
    for (let i = 0; i < lines.length; i++) {
      const mVerb = lines[i]!.match(/@Http(Get|Post|Put|Patch|Delete)\b/i);
      if (!mVerb) continue;
      const method = mVerb[1]!.toUpperCase();
      const sig = lines.slice(i + 1, Math.min(lines.length, i + 5)).join(" ");
      const sigMatch = sig.match(/\b(?:global|public)\s+static\s+([A-Za-z0-9_<>,.\s]+?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/i);
      const fnName = sigMatch?.[2] ?? sig.match(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/)?.[1];
      const retType = sigMatch?.[1]?.trim();
      const rawParams = sigMatch?.[3]?.trim() ?? "";
      const apexFields = rawParams
        ? rawParams.split(",").map((p) => {
            const pm = p.trim().match(/^([A-Za-z0-9_<>.,]+)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
            return pm ? { name: pm[2]!, type: pm[1]!, required: true } : null;
          }).filter((f): f is { name: string; type: string; required: boolean } => f !== null)
        : [];
      const apexReqBody = (method === "POST" || method === "PUT" || method === "PATCH") && apexFields.length > 0
        ? { content_type: "application/json", required: true, schema_name: `${fnName ?? "apex"}Request`, fields: apexFields }
        : undefined;
      const apexResps = retType && !/^void$/i.test(retType)
        ? [{ status: "200", description: "OK", content_type: "application/json", schema_name: retType, fields: [] }]
        : [];
      surfaces.push({
        surface_id: `route:${method}:${fullPath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "apex-rest-resource",
        file: relFile,
        lines: [i + 1, i + 1],
        ...(fnName ? { symbol: fnName } : {}),
        details: {
          method,
          path: fullPath,
          url_mapping: rawMapping,
          ...(apexReqBody ? { request_body: apexReqBody } : {}),
          ...(apexResps.length > 0 ? { responses: apexResps } : {}),
        },
      });
    }
  }

  // 2. Scheduled / Batch Apex jobs (strip comments first while preserving line numbers so prose like "class is for ..." never matches)
  const apexCodeOnly = content
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
  const jobMatch = apexCodeOnly.match(/\bclass\s+([A-Za-z_][A-Za-z0-9_]*)[^{]*\bimplements\s+[^{]*\b(Schedulable|Database\.Batchable)\b/i);
  if (jobMatch) {
    const className = jobMatch[1]!;
    const jobKind = jobMatch[2]!;
    const lineNum = apexCodeOnly.slice(0, jobMatch.index ?? 0).split("\n").length;
    surfaces.push({
      surface_id: `job:${className}`,
      kind: "job",
      facet: "jobs",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor: "apex-job",
      file: relFile,
      lines: [lineNum, lineNum],
      symbol: className,
      details: { name: className, job_kind: jobKind },
    });
  }

  // 3. Outbound HTTP callouts (setEndpoint) & Platform Event publishes (EventBus.publish)
  const emittedCreds = new Set<string>();
  const emittedEvents = new Set<string>();
  let hasSetEndpoint = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

    let mEp = line.match(/\.setEndpoint\s*\(\s*([^)]+)\)/i);
    if (!mEp && /\.setEndpoint\s*\(/i.test(line)) {
      const expr = collectMultiLineExpr(lines, i, 8, true);
      mEp = expr.match(/\.setEndpoint\s*\(\s*([^;)]+)\)/i);
    }
    if (mEp) {
      hasSetEndpoint = true;
      const snippet = lines.slice(Math.max(0, i - 6), Math.min(lines.length, i + 10)).join(" ");
      const mMethod = snippet.match(/\.setMethod\s*\(\s*'([A-Z]+)'\s*\)/i);
      const method = (mMethod?.[1] ?? "HTTP").toUpperCase();
      const resolved = resolveApexCalloutExpr(mEp[1]!.trim(), constants, namedCreds);
      if (resolved) {
        if (resolved.namedCredential) emittedCreds.add(resolved.namedCredential.toLowerCase());
        const targetKey = resolved.host
          ? `${resolved.host}${resolved.path ?? "/"}`
          : resolved.namedCredential
            ? `callout:${resolved.namedCredential}${resolved.path && resolved.path !== "/" ? resolved.path : ""}`
            : resolved.path ?? "/";
        surfaces.push({
          surface_id: `outbound:${method}:${targetKey}@${relFile}#L${i + 1}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "apex-http-callout",
          file: relFile,
          lines: [i + 1, i + 1],
          details: {
            method,
            path: resolved.path ?? "/",
            ...(resolved.host ? { host: resolved.host } : {}),
            ...(resolved.url ? { url: resolved.url } : {}),
            ...(resolved.namedCredential ? { named_credential: resolved.namedCredential } : {}),
            client_kind: "apex-http-callout",
          },
        });
      }
    }

    const mPub = line.match(/\bEventBus\.publish\s*\(\s*(?:new\s+([A-Za-z_][A-Za-z0-9_]*__e)\b|([A-Za-z_][A-Za-z0-9_]*))/i);
    if (mPub) {
      let eventType = mPub[1];
      if (!eventType && mPub[2]) {
        const varEsc = mPub[2].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const declMatch = content.match(
          new RegExp(`(?:List<\\s*)?([A-Za-z_][A-Za-z0-9_]*__e)(?:\\s*>)?\\s+${varEsc}\\b`, "i"),
        );
        eventType = declMatch?.[1];
      }
      if (eventType && !emittedEvents.has(eventType.toLowerCase())) {
        emittedEvents.add(eventType.toLowerCase());
        surfaces.push({
          surface_id: `topic:${eventType}`,
          kind: "topic",
          facet: "messages_published",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "apex-platform-event",
          file: relFile,
          lines: [i + 1, i + 1],
          details: { channel: eventType },
        });
      }
    }
  }

  // If this class has `setEndpoint(dynamicVar)` AND defines `callout:<Cred>` constants, emit resolved outbound calls for those credentials
  if (hasSetEndpoint && calloutConstants.length > 0) {
    for (const cc of calloutConstants) {
      const resolved = resolveApexCalloutExpr(`'${cc.value}'`, constants, namedCreds);
      if (!resolved?.namedCredential) continue;
      if (emittedCreds.has(resolved.namedCredential.toLowerCase())) continue;
      emittedCreds.add(resolved.namedCredential.toLowerCase());
      const targetKey = resolved.host
        ? `${resolved.host}${resolved.path ?? "/"}`
        : `callout:${resolved.namedCredential}`;
      surfaces.push({
        surface_id: `outbound:HTTP:${targetKey}@${relFile}#L${cc.line}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "apex-http-callout",
        file: relFile,
        lines: [cc.line, cc.line],
        symbol: cc.name,
        details: {
          method: "HTTP",
          path: resolved.path ?? "/",
          ...(resolved.host ? { host: resolved.host } : {}),
          ...(resolved.url ? { url: resolved.url } : {}),
          named_credential: resolved.namedCredential,
          client_kind: "apex-http-callout",
        },
      });
    }
  }

  return surfaces;
}

function extractApexTriggerSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
  readFile?: (p: string) => string | undefined,
): SurfaceRecord[] {
  const content = readFile ? readFile(absFile) : fs.readFileSync(absFile, "utf8");
  if (!content) return [];
  const m = content.match(/\btrigger\s+([A-Za-z_][A-Za-z0-9_]*)\s+on\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/i);
  if (!m) return [];
  const triggerName = m[1]!;
  const sobject = m[2]!;
  if (!sobject.toLowerCase().endsWith("__e")) return [];
  const lineNum = content.slice(0, m.index ?? 0).split("\n").length;
  return [
    {
      surface_id: `subscription:${sobject}`,
      kind: "subscription",
      facet: "messages_consumed",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor: "apex-platform-event-trigger",
      file: relFile,
      lines: [lineNum, lineNum],
      symbol: triggerName,
      details: { channel: sobject, trigger: triggerName },
    },
  ];
}

// ── Main Entrypoint ──────────────────────────────────────────────────────────

export function extractHeuristicSurfaces(
  repoDir: string,
  allFiles: readonly string[],
  packageRoots: readonly PackageRoot[],
  readFile?: (p: string) => string | undefined,
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const pkgByPath = new Map(packageRoots.map((p) => [p.path, p]));
  const sfNamedCreds = indexSalesforceNamedCredentials(allFiles);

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
    if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") {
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

  const expressRegistrations = new Set<string>();
  const mountedFilePrefixes = new Map<string, string>();
  for (const [pkg, files] of tsFilesByPkg) {
    const result = extractExpressMounts(files.filter(f => !generatedFileSet.has(f.rel)), pkg,
      readFile ?? (file => fs.readFileSync(file, "utf8")));
    surfaces.push(...result.surfaces);
    for (const key of result.covered) expressRegistrations.add(key);
    for (const [rel, prefix] of result.filePrefixes) mountedFilePrefixes.set(rel, prefix);
  }

  const nonTestCsFiles = allFiles.filter(
    (absFile) => path.extname(absFile).toLowerCase() === ".cs" && !isTestFile(path.relative(repoDir, absFile)),
  );
  const csDtoIndex = nonTestCsFiles.length > 0 ? buildCSharpDtoIndex(nonTestCsFiles, readFile) : undefined;
  const csAppSettingsMap = nonTestCsFiles.length > 0 ? buildDotnetAppSettingsMap(allFiles) : undefined;
  const nonTestJavaFiles = allFiles.filter(
    (absFile) => path.extname(absFile).toLowerCase() === ".java" && !isTestFile(path.relative(repoDir, absFile)),
  );
  const nonTestJavaKtFiles = allFiles.filter(
    (absFile) => {
      const rel = path.relative(repoDir, absFile);
      const e = path.extname(absFile).toLowerCase();
      return (e === ".java" || e === ".kt") && !isTestFile(rel) && !generatedFileSet.has(rel);
    },
  );
  const repoJavaConsts = nonTestJavaFiles.length > 0 ? buildJavaStringConstIndex(nonTestJavaFiles, readFile) : undefined;
  const springInterfaceImpls = nonTestJavaFiles.length > 0 ? buildSpringInterfaceImplIndex(nonTestJavaFiles, readFile) : undefined;
  const javaDtoIndex = nonTestJavaKtFiles.length > 0 ? buildJavaDtoIndex(nonTestJavaKtFiles, readFile) : undefined;

  const nonTestGoFiles = allFiles.filter((absFile) => {
    const rel = path.relative(repoDir, absFile);
    return path.extname(absFile).toLowerCase() === ".go" && !isTestFile(rel) && !generatedFileSet.has(rel);
  });
  const goChiMounts = nonTestGoFiles.length > 0 ? buildGoChiMountIndex(nonTestGoFiles, readFile) : undefined;
  const goDtoIndex = nonTestGoFiles.length > 0 ? buildGoDtoIndex(nonTestGoFiles, readFile) : undefined;

  const nonTestTsFiles = allFiles.filter((absFile) => {
    const rel = path.relative(repoDir, absFile);
    const e = path.extname(absFile).toLowerCase();
    return (e === ".ts" || e === ".tsx") && !isTestFile(rel) && !generatedFileSet.has(rel);
  });
  const tsDtoIndex = nonTestTsFiles.length > 0 ? buildTsDtoIndex(nonTestTsFiles, readFile) : undefined;

  // Enrich Express/Hono mount-resolved route surfaces with TypeScript/Zod request & response contracts
  if (tsDtoIndex && expressRegistrations.size > 0) {
    const fileLinesCache = new Map<string, readonly string[]>();
    for (let idx = 0; idx < surfaces.length; idx++) {
      const s = surfaces[idx]!;
      if (s.kind !== "route" || (s.extractor !== "ts-router" && s.extractor !== "hono")) continue;
      if (s.details?.request_body || (Array.isArray(s.details?.responses) && s.details.responses.length > 0)) continue;
      const lineNum = s.lines?.[0];
      if (!lineNum) continue;
      let fileLines = fileLinesCache.get(s.file);
      if (!fileLines) {
        const abs = path.join(repoDir, s.file);
        const content = readFile ? readFile(abs) : (fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : undefined);
        fileLines = content ? content.split(/\r?\n/) : [];
        fileLinesCache.set(s.file, fileLines);
      }
      if (fileLines.length === 0) continue;
      const method = String(s.details?.method ?? "ANY").toUpperCase();
      const routePath = typeof s.details?.path === "string" ? s.details.path : "/";
      const tsContract = extractTsHandlerContract(fileLines, Math.max(0, lineNum - 1), method, routePath, tsDtoIndex);
      const hasSchemaInSignature =
        Boolean(tsContract.request_body) ||
        tsContract.responses.some(
          (resp) => (Array.isArray(resp.fields) && resp.fields.length > 0) || Boolean(resp.schema_name),
        );
      surfaces[idx] = {
        ...s,
        details: {
          ...s.details,
          ...(!hasSchemaInSignature ? { no_schema_in_signature: true } : {}),
          ...(tsContract.parameters.length > 0 && !s.details?.parameters ? { parameters: tsContract.parameters } : {}),
          ...(tsContract.request_body ? { request_body: tsContract.request_body } : {}),
          ...(tsContract.responses.length > 0 ? { responses: tsContract.responses } : {}),
        },
      };
    }
  }

  const nonTestPyFiles = allFiles.filter((absFile) => {
    const rel = path.relative(repoDir, absFile);
    return path.extname(absFile).toLowerCase() === ".py" && !isTestFile(rel) && !generatedFileSet.has(rel);
  });
  const pyDtoIndex = nonTestPyFiles.length > 0 ? buildPythonDtoIndex(nonTestPyFiles, readFile) : undefined;

  for (const absFile of allFiles) {
    const relFile = path.relative(repoDir, absFile);
    if (isTestFile(relFile)) continue;

    const ext = path.extname(absFile).toLowerCase();
    const pkgRoot = resolvePackageRoot(relFile, packageRoots);

    if (ext === ".go") {
      if (!generatedFileSet.has(relFile)) {
        surfaces.push(...extractGoSurfaces(absFile, relFile, pkgRoot, goChiMounts, goDtoIndex));
      }
    } else if (ext === ".py") {
      surfaces.push(...extractPythonSurfaces(absFile, relFile, pkgRoot, pyDtoIndex));
    } else if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") {
      const found = extractTsJsSurfaces(absFile, relFile, pkgRoot, pkgByPath.get(pkgRoot)?.frameworks.some(f => f.name === "next") ?? false, generatedFileSet, readFile, tsDtoIndex);
      const mountPrefix = mountedFilePrefixes.get(relFile);
      // File-based Express/TS routing: `src/router/api/v1/customers/[customerId]/get.ts` with `router.get('/', ...)`
      const fileRouteMatch = !mountPrefix
        ? relFile.replace(/\\/g, "/").match(/(?:^|\/)(?:router|routes)\/(.+)\/(?:get|post|put|patch|delete|head|options)\.(?:[cm]?[jt]sx?)$/i)
        : undefined;
      const fileRoutePrefix = fileRouteMatch?.[1]
        ? "/" + fileRouteMatch[1].replace(/\[([^\]]+)\]/g, ":$1")
        : undefined;
      for (const s of found) {
        if ((s.extractor === "ts-router" || s.extractor === "hono") && expressRegistrations.has(`${s.file}:${s.lines?.[0]}`)) continue;
        if (s.kind === "route" && (s.extractor === "hono" || s.extractor === "ts-router") && !s.details?.mount_target) {
          const curPath = typeof s.details?.path === "string" ? s.details.path : "";
          const prefix = mountPrefix ?? (curPath === "/" ? fileRoutePrefix : undefined);
          if (prefix && !curPath.startsWith(prefix)) {
            const fullPath = joinPaths(prefix, curPath);
            const method = String(s.details?.method ?? "ANY");
            surfaces.push({
              ...s,
              surface_id: `route:${method}:${fullPath}`,
              details: { ...s.details, path: fullPath, ...(fileRoutePrefix && !mountPrefix ? { unresolved_mount: undefined } : {}) },
            });
            continue;
          }
        }
        surfaces.push(s);
      }
    } else if (ext === ".rs") {
      const crateName = pkgByPath.get(pkgRoot)?.name ?? path.basename(pkgRoot);
      surfaces.push(...extractRustSurfaces(absFile, relFile, pkgRoot, crateName));
    } else if (ext === ".java" || ext === ".kt") {
      surfaces.push(...extractJavaKotlinSurfaces(absFile, relFile, pkgRoot, repoJavaConsts, springInterfaceImpls, javaDtoIndex));
    } else if (ext === ".cs") {
      surfaces.push(...extractCSharpSurfaces(absFile, relFile, pkgRoot, csDtoIndex, csAppSettingsMap));
    } else if (ext === ".cls") {
      surfaces.push(...extractApexClassSurfaces(absFile, relFile, pkgRoot, sfNamedCreds, readFile));
    } else if (ext === ".trigger") {
      surfaces.push(...extractApexTriggerSurfaces(absFile, relFile, pkgRoot, readFile));
    }
  }

  // 1. Cross-file Tree-sitter AST enrichment for column-less EF Core `DbSet<Entity>` tables
  const hasCols = (s: SurfaceRecord) => {
    const cd = s.details?.column_defs;
    const c = s.details?.columns;
    return (Array.isArray(cd) && cd.length > 0) || (Array.isArray(c) && c.length > 0);
  };
  const neededCsEntities = new Set<string>();
  for (const s of surfaces) {
    if (s.kind === "table" && s.extractor === "efcore-dbset" && !hasCols(s)) {
      const ent = typeof s.details?.entity === "string" ? s.details.entity.replace(/^.*\./, "").trim() : "";
      if (ent) neededCsEntities.add(ent);
    }
  }
  if (neededCsEntities.size > 0) {
    const resolvedByClass = new Map<string, ReturnType<typeof extractCSharpClassColumnsAst> extends Map<string, infer V> ? V : never>();
    const definedClasses = new Set<string>();
    const baseClassByEntity = new Map<string, string>();
    const scanCsClasses = (targets: Set<string>): void => {
      for (const absFile of allFiles) {
        if (!absFile.endsWith(".cs")) continue;
        const relFile = path.relative(repoDir, absFile);
        if (isTestFile(relFile)) continue;
        let content: string | undefined;
        try {
          content = readFile ? readFile(absFile) : fs.readFileSync(absFile, "utf8");
        } catch {
          content = undefined;
        }
        if (!content) continue;
        let hasCandidate = false;
        for (const name of targets) {
          if (content.includes(name)) {
            const declMatch = content.match(new RegExp(`\\b(?:class|record|struct)\\s+${name}(?:<[^>]+>)?(?:\\s*:\\s*([A-Za-z_][A-Za-z0-9_.]*))?`));
            if (declMatch) {
              definedClasses.add(name);
              const baseName = declMatch[1]?.replace(/^.*\./, "").trim();
              if (baseName && !/^I[A-Z]/.test(baseName)) {
                baseClassByEntity.set(name, baseName);
              }
            }
            if (!resolvedByClass.has(name)) {
              hasCandidate = true;
            }
          }
        }
        if (!hasCandidate) continue;
        const extracted = extractCSharpClassColumnsAst(content, targets);
        for (const [clsName, cols] of extracted) {
          if (!resolvedByClass.has(clsName)) resolvedByClass.set(clsName, cols);
        }
      }
    };
    scanCsClasses(neededCsEntities);
    // Resolve inherited columns for subclasses that declare no own properties (e.g. `class Sub : Base {}`)
    const neededBaseClasses = new Set<string>();
    for (const name of neededCsEntities) {
      if (!resolvedByClass.has(name)) {
        const base = baseClassByEntity.get(name);
        if (base && !resolvedByClass.has(base)) neededBaseClasses.add(base);
      }
    }
    if (neededBaseClasses.size > 0) {
      scanCsClasses(neededBaseClasses);
    }
    // Fallback: extract EF Core Fluent API columns from OnModelCreating `Entity<T>().Property(e => e.Prop)`
    // when entity classes live in an external package (e.g. NuGet) not present in this repo.
    const stillUnresolvedCs = new Set([...neededCsEntities].filter((n) => !resolvedByClass.has(n)));
    if (stillUnresolvedCs.size > 0) {
      for (const absFile of allFiles) {
        if (!absFile.endsWith(".cs")) continue;
        const relFile = path.relative(repoDir, absFile);
        if (isTestFile(relFile)) continue;
        let content: string | undefined;
        try {
          content = readFile ? readFile(absFile) : fs.readFileSync(absFile, "utf8");
        } catch {
          content = undefined;
        }
        if (!content || !content.includes("Entity<") || !content.includes(".Property(")) continue;
        for (const entName of stillUnresolvedCs) {
          if (!content.includes(`Entity<${entName}>`)) continue;
          const cols: Array<{ name: string; type?: string; nullable?: boolean }> = [];
          const seen = new Set<string>();
          const propRx = new RegExp(
            `Entity<${entName}>\\s*\\([^)]*\\)\\s*\\.Property\\s*\\(\\s*[A-Za-z_][A-Za-z0-9_]*\\s*=>\\s*[A-Za-z_][A-Za-z0-9_]*\\.([A-Za-z_][A-Za-z0-9_]*)\\s*\\)([\\s\\S]{0,180}?);`,
            "g",
          );
          let pm: RegExpExecArray | null;
          while ((pm = propRx.exec(content)) !== null) {
            const propName = pm[1]!;
            if (seen.has(propName)) continue;
            seen.add(propName);
            const chain = pm[2] ?? "";
            const colType = chain.match(/\.HasColumnType\(\s*["']([^"']+)["']\s*\)/)?.[1];
            const isRequired = /\.IsRequired\(\s*\)/.test(chain);
            cols.push({
              name: propName,
              type: colType ?? "unknown",
              ...(isRequired ? { nullable: false } : {}),
            });
          }
          if (cols.length > 0 && !resolvedByClass.has(entName)) {
            resolvedByClass.set(entName, cols);
          }
        }
      }
    }
    for (let idx = 0; idx < surfaces.length; idx++) {
      const s = surfaces[idx]!;
      if (s.kind === "table" && s.extractor === "efcore-dbset" && !hasCols(s)) {
        const ent = typeof s.details?.entity === "string" ? s.details.entity.replace(/^.*\./, "").trim() : "";
        const base = ent ? baseClassByEntity.get(ent) : undefined;
        const cols = ent ? (resolvedByClass.get(ent) ?? (base ? resolvedByClass.get(base) : undefined)) : undefined;
        if (cols && cols.length > 0) {
          surfaces[idx] = {
            ...s,
            symbol: s.symbol ?? ent,
            details: {
              ...(s.details ?? {}),
              columns: cols.map((c) => c.name),
              column_defs: cols,
            },
          };
        } else if (ent && !definedClasses.has(ent)) {
          // Entity class is imported from an external package (e.g. NuGet) not present in this repo
          surfaces[idx] = {
            ...s,
            symbol: s.symbol ?? ent,
            details: {
              ...(s.details ?? {}),
              external_entity: true,
            },
          };
        }
      }
    }
  }

  // Inherit columns from parent @Entity/@MappedSuperclass for Java/Kotlin single-table subclasses
  const tableColsBySymbol = new Map<string, { columns: unknown; column_defs: unknown }>();
  for (const s of surfaces) {
    if (s.kind === "table" && s.symbol && hasCols(s) && !tableColsBySymbol.has(s.symbol)) {
      tableColsBySymbol.set(s.symbol, {
        columns: s.details?.columns,
        column_defs: s.details?.column_defs,
      });
    }
  }
  for (let idx = 0; idx < surfaces.length; idx++) {
    const s = surfaces[idx]!;
    if (s.kind !== "table" || hasCols(s)) continue;
    const parent = typeof s.details?.extends === "string" ? s.details.extends : undefined;
    const parentCols = parent ? tableColsBySymbol.get(parent) : undefined;
    if (parentCols) {
      surfaces[idx] = {
        ...s,
        details: {
          ...(s.details ?? {}),
          columns: parentCols.columns,
          column_defs: parentCols.column_defs,
        },
      };
    }
  }

  // 2. If a package root has an authoritative EF Core ModelSnapshot, suppress fallback DbSet<T>
  // property-name tables in that package root. Also suppress column-less efcore-entity / efcore-dbset
  // stubs whenever a richer table surface with column_defs exists for the same normalized (or singular/plural)
  // table name in the repo.
  // Preserve the concrete DbSet-to-snapshot mapping before discarding convention-only tables.
  const snapshotSets = new Map<string, SurfaceRecord[]>();
  for (const record of surfaces) {
    if (record.extractor !== "efcore-dbset" || !record.details?.context) continue;
    const key = JSON.stringify([record.package_root, record.details.context, record.details.entity]);
    const sets = snapshotSets.get(key) ?? [];
    sets.push(record);
    snapshotSets.set(key, sets);
  }
  for (const [i, record] of surfaces.entries()) {
    if (record.extractor !== "efcore-snapshot" || !record.details?.context) continue;
    const entity = String(record.details.entity).split(".").pop();
    const sets = snapshotSets.get(JSON.stringify([record.package_root, record.details.context, entity]));
    if (sets?.length !== 1) continue;
    const set = sets[0]!;
    surfaces[i] = { ...record, details: { ...record.details, dbset: set.details?.table,
      dbset_file: set.file, dbset_line: set.lines?.[0] } };
  }
  const pkgsWithEfSnapshot = new Set(
    surfaces
      .filter((s) => s.kind === "table" && s.extractor === "efcore-snapshot")
      .map((s) => s.package_root),
  );
  const normTbl = (name: string) => name.toLowerCase().replace(/^[^.]+\./, "").replace(/[^a-z0-9]/g, "");
  const singularize = (n: string) =>
    n.endsWith("ies") ? `${n.slice(0, -3)}y` : n.endsWith("ses") ? n.slice(0, -2) : n.endsWith("s") && n.length > 3 ? n.slice(0, -1) : n;
  const entityTablesByPkg = new Map<string, Set<string>>();
  const entityClassesByPkg = new Map<string, Set<string>>();
  const richTablesGlobal = new Set<string>();
  for (const s of surfaces) {
    if (s.kind !== "table") continue;
    const rawName = String(s.details?.table ?? s.surface_id.replace(/^table:/, ""));
    const n = normTbl(rawName);
    if (s.extractor === "efcore-entity") {
      const set = entityTablesByPkg.get(s.package_root) ?? new Set<string>();
      set.add(n);
      entityTablesByPkg.set(s.package_root, set);
      if (s.symbol) {
        const clsSet = entityClassesByPkg.get(s.package_root) ?? new Set<string>();
        clsSet.add(s.symbol.toLowerCase());
        entityClassesByPkg.set(s.package_root, clsSet);
      }
    }
    if (hasCols(s)) {
      richTablesGlobal.add(n);
      richTablesGlobal.add(singularize(n));
    }
  }
  if (surfaces.some((s) => s.kind === "table")) {
    const allTableNorms = new Set<string>();
    for (const s of surfaces) {
      if (s.kind !== "table") continue;
      const rawName = String(s.details?.table ?? s.surface_id.replace(/^table:/, ""));
      const n = normTbl(rawName);
      if (!rawName.endsWith("Entity") && !/EntityTypeConfiguration$/i.test(rawName)) {
        allTableNorms.add(n);
        allTableNorms.add(singularize(n));
      }
    }
    const GENERIC_DB_HANDLES = new Set(["postgres-db", "sql-db"]);
    const filtered = surfaces.filter((s) => {
      if (s.kind !== "table") return true;
      const rawName = String(s.details?.table ?? s.surface_id.replace(/^table:/, ""));
      const n = normTbl(rawName);
      // Exclude generic DB connection handles and EF Core EntityTypeConfiguration classes from table surfaces
      if (GENERIC_DB_HANDLES.has(rawName.toLowerCase())) return false;
      if (/EntityTypeConfiguration$/i.test(rawName) || (s.symbol && /EntityTypeConfiguration$/i.test(s.symbol))) {
        return false;
      }
      // Deduplicate C# *Entity pseudo-table names when a matching lowercase SQL table exists (e.g. OrderEntity vs order)
      if (/Entity$/i.test(rawName) && rawName.length > 6) {
        const stem = normTbl(rawName.replace(/Entity$/i, ""));
        if (allTableNorms.has(stem) || allTableNorms.has(singularize(stem))) return false;
      }
      if (s.extractor === "efcore-dbset") {
        if (pkgsWithEfSnapshot.has(s.package_root)) return false;
        const pkgSet = entityTablesByPkg.get(s.package_root);
        if (pkgSet && pkgSet.has(n)) return false;
        // Reconcile DbSet<OrderEntity> Orders against [Table("order")] on OrderEntity
        const entCls = typeof s.details?.entity === "string" ? s.details.entity.split(".").pop()?.toLowerCase() : undefined;
        const pkgClsSet = entityClassesByPkg.get(s.package_root);
        if (entCls && pkgClsSet && pkgClsSet.has(entCls)) return false;
        if (!hasCols(s) && (richTablesGlobal.has(n) || richTablesGlobal.has(singularize(n)))) return false;
      } else if (s.extractor === "efcore-entity" && !hasCols(s)) {
        if (richTablesGlobal.has(n) || richTablesGlobal.has(singularize(n))) return false;
      }
      return true;
    });
    surfaces.length = 0;
    surfaces.push(...filtered);
  }

  return surfaces;
}
