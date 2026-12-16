import path from "node:path";
import type { SurfaceRecord } from "@groundwork/schema";
import type { FileSurfaceIndex } from "./types.js";

export function isTestOrIgnoredFile(relFile: string): boolean {
  const lower = relFile.replace(/\\/g, "/").toLowerCase();
  const base = path.basename(lower);
  return (
    lower.endsWith(".d.ts") ||
    lower.includes(".test.") ||
    lower.includes(".spec.") ||
    lower.includes(".stories.") ||
    lower.endsWith("tests.cs") ||
    lower.endsWith("test.cs") ||
    lower.endsWith("test.java") ||
    lower.endsWith("tests.java") ||
    lower.endsWith("it.java") ||
    lower.endsWith("test.kt") ||
    lower.endsWith("tests.kt") ||
    lower.endsWith("_test.go") ||
    lower.endsWith("_test.py") ||
    (lower.endsWith(".py") && base.startsWith("test_")) ||
    lower.endsWith("test.cls") ||
    lower.endsWith("_test.cls") ||
    lower.endsWith("_tests.cls") ||
    (lower.endsWith(".cls") && base.startsWith("test_")) ||
    lower.includes("/__tests__/") ||
    lower.startsWith("__tests__/") ||
    lower.includes("/tests/") ||
    lower.startsWith("tests/") ||
    lower.includes(".tests/") ||
    lower.includes("/test/") ||
    lower.startsWith("test/") ||
    lower.includes("/src/test/") ||
    lower.includes("/fixtures/") ||
    lower.includes("/mocks/") ||
    lower.startsWith("scripts/") ||
    lower.includes("/scripts/") ||
    base === "mockserviceworker.js"
  );
}

export function normalizeTemplateText(raw: string): string {
  return raw
    .replace(/\$\{[^}]+\}/g, "{param}")
    .replace(/\{[^}]+\}/g, "{param}")
    .trim();
}

export function extractHttpPathFromLiteral(raw: string): { method?: string; path: string; host?: string } | null {
  const unquoted = raw.trim().replace(/^["'`]|["'`]$/g, "");
  // Strip trailing glued query-string template expressions like `/cars${query}` or `/cars${queryString}`
  const withoutTrailingQuery = unquoted.replace(/(?<!\/)\$\{\s*[^}]*(?:query|search|qs|queryparams|querystring)\s*\}\s*$/i, "");
  const s = normalizeTemplateText(withoutTrailingQuery);
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s.replace(/\{param\}/g, "placeholder"));
      const pathname = u.pathname.replace(/placeholder/g, "{param}") || "/";
      return { path: pathname, host: u.host };
    } catch {
      const m = s.match(/^https?:\/\/([^/]+)(\/.*)?$/i);
      if (m) return { host: m[1], path: m[2] || "/" };
    }
  }
  if (s.startsWith("/")) {
    return { path: s.split("?")[0] || "/" };
  }
  const idx = s.indexOf("/");
  if (idx > 0 && (s.startsWith("{param}/") || /^(?:api|v\d+)\//i.test(s))) {
    const p = s.startsWith("{param}/") ? s.slice("{param}".length) : `/${s}`;
    return { path: p.split("?")[0] || "/" };
  }
  return null;
}

export function inferMethodFromName(name: string): string | undefined {
  const lower = name.toLowerCase();
  if (/(?:^|\.)(?:get|fetch|load|find|read|list)(?:async|json|data)?$/.test(lower)) return "GET";
  if (/(?:^|\.)(?:post|create|submit|send)(?:async|json|data)?$/.test(lower)) return "POST";
  if (/(?:^|\.)(?:put|replace|upsert)(?:async|json|data)?$/.test(lower)) return "PUT";
  if (/(?:^|\.)(?:patch|update)(?:async|json|data)?$/.test(lower)) return "PATCH";
  if (/(?:^|\.)(?:delete|remove|del)(?:async|json|data)?$/.test(lower)) return "DELETE";
  return undefined;
}

export function resolveRelativeTsImport(fromFile: string, specifier: string, fileSet: ReadonlySet<string>): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const dir = path.posix.dirname(fromFile);
  const raw = path.posix.normalize(path.posix.join(dir, specifier));
  const stripped = raw.replace(/\.(?:js|jsx|mjs|cjs|ts|tsx)$/, "");
  const candidates = [
    raw,
    `${stripped}.ts`,
    `${stripped}.tsx`,
    `${stripped}.js`,
    `${stripped}.jsx`,
    `${stripped}/index.ts`,
    `${stripped}/index.tsx`,
    `${stripped}/index.js`,
  ];
  for (const c of candidates) {
    if (fileSet.has(c)) return c;
  }
  return undefined;
}

export function buildSurfaceIndex(surfaces: readonly SurfaceRecord[]): FileSurfaceIndex {
  const efSets = new Map<string, SurfaceRecord | null>();
  const byFileLine = new Map<string, SurfaceRecord[]>();
  for (const s of surfaces) {
    if (s.extractor === "efcore-snapshot" && s.details?.dbset && s.details.context) {
      const key = JSON.stringify([s.package_root, s.details.context, s.details.dbset]);
      efSets.set(key, efSets.has(key) ? null : s);
    }
    if (!s.lines) continue;
    const arr = byFileLine.get(s.file) ?? [];
    arr.push(s);
    byFileLine.set(s.file, arr);
  }
  return { byFileLine, efSets };
}

export function findSurfaceOnLine(
  idx: FileSurfaceIndex,
  file: string,
  line: number,
  kinds: readonly SurfaceRecord["kind"][],
): SurfaceRecord | undefined {
  const arr = idx.byFileLine.get(file);
  if (!arr) return undefined;
  return arr.find((s) => kinds.includes(s.kind) && s.lines && line >= s.lines[0] && line <= s.lines[1]);
}

/**
 * Counts brace delta (`{` minus `}`) on a single line while ignoring strings and line comments.
 * Shared across brace-delimited languages (C#, Apex, Java/Kotlin, Go, Rust).
 */
export function countBraceDelta(line: string): number {
  let delta = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    const next = line[i + 1];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && (inSingle || inDouble)) {
      escaped = true;
      continue;
    }
    if (!inSingle && !inDouble && !inBacktick && ch === "/" && next === "/") {
      break;
    }
    if (ch === "'" && !inDouble && !inBacktick) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle && !inBacktick) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "`" && !inSingle && !inDouble) {
      inBacktick = !inBacktick;
      continue;
    }
    if (!inSingle && !inDouble && !inBacktick) {
      if (ch === "{") delta++;
      else if (ch === "}") delta--;
    }
  }
  return delta;
}

/**
 * Finds the 0-based closing line index for a brace-delimited block starting at `openLineIdx`.
 */
export function findBraceBlockEnd(lines: readonly string[], openLineIdx: number): number {
  let depth = 0;
  let seenOpen = false;
  for (let i = openLineIdx; i < lines.length; i++) {
    const d = countBraceDelta(lines[i]!);
    if (!seenOpen && lines[i]!.includes("{")) seenOpen = true;
    depth += d;
    if (seenOpen && depth <= 0) return i;
  }
  return Math.min(lines.length - 1, openLineIdx + 200);
}

/**
 * Splits a comma-separated argument list at top-level parentheses/brackets and returns
 * string literal values (or null for non-literal expressions).
 */
export function extractLiteralCallArgs(argStr: string): (string | null)[] {
  const args: (string | null)[] = [];
  let depth = 0;
  let cur = "";
  let inStr: string | null = null;
  let escaped = false;
  for (let i = 0; i < argStr.length; i++) {
    const ch = argStr[i]!;
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (inStr) {
      cur += ch;
      if (ch === "\\") escaped = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inStr = ch;
      cur += ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      args.push(parseSimpleStringLiteral(cur.trim()));
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) args.push(parseSimpleStringLiteral(cur.trim()));
  return args;
}

export function parseSimpleStringLiteral(expr: string): string | null {
  const trimmed = expr.replace(/^(?:\$@|@\$|\$|@|f|r|b)/, "").trim();
  const m = trimmed.match(/^(["'`])([\s\S]*)\1$/);
  if (m) return normalizeTemplateText(m[2]!);
  return null;
}
