import path from "node:path";
import type {
  CallGraphEdge,
  CallGraphLogicNode,
  CallGraphSymbol,
  HttpWrapperDef,
} from "@groundwork/schema";
import {
  extractHttpPathFromLiteral,
  extractLiteralCallArgs,
  findSurfaceOnLine,
  inferMethodFromName,
} from "./shared.js";
import type {
  FileExtractionContext,
  FileExtractionResult,
  FileImports,
  FileSurfaceIndex,
  LanguageCallGraphExtractor,
} from "./types.js";

const PY_STDLIB_METHODS = new Set([
  "len", "str", "int", "float", "bool", "dict", "list", "set", "tuple", "range", "enumerate",
  "zip", "map", "filter", "sorted", "reversed", "sum", "min", "max", "any", "all", "abs",
  "isinstance", "issubclass", "hasattr", "getattr", "setattr", "type", "super", "print",
  "get", "items", "keys", "values", "append", "extend", "pop", "strip", "lstrip", "rstrip",
  "split", "join", "replace", "lower", "upper", "startswith", "endswith", "format",
  "info", "debug", "warning", "warn", "error", "exception", "critical",
  "dumps", "loads", "model_dump", "dict", "from_orm", "model_validate",
]);

const PY_KEYWORDS = new Set([
  "if", "elif", "else", "for", "while", "try", "except", "finally", "with", "return", "raise",
  "yield", "pass", "break", "continue", "def", "async", "class", "import", "from", "assert",
]);

const PY_DB_READ_RX = /\b([a-zA-Z_][a-zA-Z0-9_.]*)\.(query|select|execute|scalar|scalars|fetchall|fetchone|fetchmany|filter|filter_by|all|first|one|one_or_none|get_or_404|find|find_one)\s*\(/;
const PY_DB_WRITE_RX = /\b([a-zA-Z_][a-zA-Z0-9_.]*)\.(add|add_all|merge|delete|commit|flush|create|update|bulk_create|bulk_update|save|insert_one|insert_many|update_one|delete_one)\s*\(/;
const PY_HTTP_RX = /\b([a-zA-Z_][a-zA-Z0-9_.]*)\.(get|post|put|patch|delete|request)\s*\(([^)]*)\)/;
const PY_PUBLISH_RX = /\b([a-zA-Z_][a-zA-Z0-9_.]*)\.(publish|produce|send|send_message|delay|apply_async|enqueue)\s*\(([^)]*)\)/;
const PY_CALL_RX = /\b(?:([a-zA-Z_][a-zA-Z0-9_]*)\.)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)/g;

function indentOf(line: string): number {
  let n = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === " ") n++;
    else if (line[i] === "\t") n += 4;
    else break;
  }
  return n;
}

function findPythonBlockEnd(lines: readonly string[], defLineIdx: number, baseIndent: number): number {
  let lastNonEmpty = defLineIdx;
  for (let i = defLineIdx + 1; i < lines.length; i++) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const ind = indentOf(raw);
    if (ind <= baseIndent) break;
    lastNonEmpty = i;
  }
  return lastNonEmpty;
}

function resolvePythonImport(fromFile: string, modulePath: string, fileSet: ReadonlySet<string>): string | undefined {
  const dotsMatch = modulePath.match(/^(\.+)(.*)$/);
  let baseDir = path.posix.dirname(fromFile);
  let mod = modulePath;
  if (dotsMatch) {
    const upLevels = dotsMatch[1]!.length - 1;
    for (let u = 0; u < upLevels; u++) baseDir = path.posix.dirname(baseDir);
    mod = dotsMatch[2]!;
  }
  const relParts = mod ? mod.split(".").filter(Boolean) : [];
  const candidates: string[] = [];
  if (dotsMatch) {
    const joined = path.posix.normalize(path.posix.join(baseDir, ...relParts));
    candidates.push(`${joined}.py`, `${joined}/__init__.py`);
  } else {
    const joined = relParts.join("/");
    candidates.push(`${joined}.py`, `src/${joined}.py`, `app/${joined}.py`, `${joined}/__init__.py`);
  }
  for (const c of candidates) {
    if (fileSet.has(c)) return c;
  }
  return undefined;
}

function parsePythonBlock(
  lines: readonly string[],
  startIdx: number,
  endIdx: number,
  relFile: string,
  symId: string,
  surfaceIdx: FileSurfaceIndex,
  edges: CallGraphEdge[],
  depth: number,
): CallGraphLogicNode[] {
  if (depth > 8) return [];
  const nodes: CallGraphLogicNode[] = [];

  for (let i = startIdx; i <= endIdx; i++) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const lineNo = i + 1;
    const curIndent = indentOf(raw);

    // Control flow: if / else
    const mIf = trimmed.match(/^if\s+(.+):\s*$/);
    if (mIf) {
      const ifEnd = Math.min(endIdx, findPythonBlockEnd(lines, i, curIndent));
      const thenNodes = parsePythonBlock(lines, i + 1, ifEnd, relFile, symId, surfaceIdx, edges, depth + 1);
      let elseNodes: CallGraphLogicNode[] | undefined;
      let nextIdx = ifEnd;
      const nextRaw = lines[ifEnd + 1];
      if (nextRaw && indentOf(nextRaw) === curIndent && /^else\s*:\s*$/.test(nextRaw.trim())) {
        const elseEnd = Math.min(endIdx, findPythonBlockEnd(lines, ifEnd + 1, curIndent));
        elseNodes = parsePythonBlock(lines, ifEnd + 2, elseEnd, relFile, symId, surfaceIdx, edges, depth + 1);
        nextIdx = elseEnd;
      }
      if (thenNodes.length > 0 || (elseNodes && elseNodes.length > 0)) {
        nodes.push({
          kind: "if",
          line: lineNo,
          condition: mIf[1]!.slice(0, 80),
          ...(thenNodes.length > 0 ? { then: thenNodes } : {}),
          ...(elseNodes && elseNodes.length > 0 ? { else: elseNodes } : {}),
        });
      }
      i = nextIdx;
      continue;
    }

    // Control flow: try / except
    if (/^try\s*:\s*$/.test(trimmed)) {
      const tryEnd = Math.min(endIdx, findPythonBlockEnd(lines, i, curIndent));
      const tryNodes = parsePythonBlock(lines, i + 1, tryEnd, relFile, symId, surfaceIdx, edges, depth + 1);
      let catchNodes: CallGraphLogicNode[] | undefined;
      let nextIdx = tryEnd;
      const nextRaw = lines[tryEnd + 1];
      if (nextRaw && indentOf(nextRaw) === curIndent && /^except\b.*:\s*$/.test(nextRaw.trim())) {
        const catchEnd = Math.min(endIdx, findPythonBlockEnd(lines, tryEnd + 1, curIndent));
        catchNodes = parsePythonBlock(lines, tryEnd + 2, catchEnd, relFile, symId, surfaceIdx, edges, depth + 1);
        nextIdx = catchEnd;
      }
      if (tryNodes.length > 0 || (catchNodes && catchNodes.length > 0)) {
        nodes.push({
          kind: "try",
          line: lineNo,
          ...(tryNodes.length > 0 ? { then: tryNodes } : {}),
          ...(catchNodes && catchNodes.length > 0 ? { else: catchNodes } : {}),
        });
      }
      i = nextIdx;
      continue;
    }

    // Control flow: for loop
    const mFor = trimmed.match(/^(?:async\s+)?for\s+(.+):\s*$/);
    if (mFor) {
      const forEnd = Math.min(endIdx, findPythonBlockEnd(lines, i, curIndent));
      const bodyNodes = parsePythonBlock(lines, i + 1, forEnd, relFile, symId, surfaceIdx, edges, depth + 1);
      if (bodyNodes.length > 0) {
        nodes.push({ kind: "each", line: lineNo, condition: mFor[1]!.slice(0, 80), then: bodyNodes });
      }
      i = forEnd;
      continue;
    }

    // Raise
    const mRaise = trimmed.match(/^raise\s+([A-Za-z0-9_]+)/);
    if (mRaise) {
      nodes.push({ kind: "throw", line: lineNo, condition: mRaise[1]! });
      continue;
    }

    // Scanned outbound_call surface on this line
    const outSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["outbound_call"]);
    if (outSurf) {
      const method = String(outSurf.details?.method ?? "HTTP");
      const urlPath = String(outSurf.details?.path ?? outSurf.details?.url ?? "");
      nodes.push({ kind: "http_call", line: lineNo, target: `${method} ${urlPath}`.trim(), surface_id: outSurf.surface_id });
    } else {
      const mHttp = trimmed.match(PY_HTTP_RX);
      if (mHttp && /(?:requests|httpx|aiohttp|client|session|http)/i.test(mHttp[1]!)) {
        const argLits = extractLiteralCallArgs(mHttp[3]!);
        const urlLit = argLits.find((a) => a && (a.startsWith("/") || a.startsWith("http")));
        if (urlLit) {
          const parsed = extractHttpPathFromLiteral(urlLit);
          if (parsed) {
            const method = inferMethodFromName(mHttp[2]!) ?? "HTTP";
            nodes.push({ kind: "http_call", line: lineNo, target: `${method} ${parsed.path}` });
          }
        }
      }
    }

    // Event publish / task enqueue
    const mPub = trimmed.match(PY_PUBLISH_RX);
    if (mPub) {
      const argLits = extractLiteralCallArgs(mPub[3]!);
      const topic = argLits[0] ?? mPub[1]!;
      const topicSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["topic"]);
      nodes.push({
        kind: "publish",
        line: lineNo,
        target: topic,
        ...(topicSurf ? { surface_id: topicSurf.surface_id } : {}),
      });
    }

    // DB read / write (SQLAlchemy, Django ORM, psycopg/pymongo)
    const mDbWrite = trimmed.match(PY_DB_WRITE_RX);
    if (mDbWrite && /(?:db|session|cursor|conn|objects|repo|store|collection|model)/i.test(mDbWrite[1]!)) {
      nodes.push({ kind: "db_write", line: lineNo, target: `${mDbWrite[1]!}.${mDbWrite[2]!}` });
    } else {
      const mDbRead = trimmed.match(PY_DB_READ_RX);
      if (mDbRead && /(?:db|session|cursor|conn|objects|repo|store|collection|model)/i.test(mDbRead[1]!)) {
        nodes.push({ kind: "db_read", line: lineNo, target: `${mDbRead[1]!}.${mDbRead[2]!}` });
      }
    }

    // Function & method calls
    PY_CALL_RX.lastIndex = 0;
    let mCall: RegExpExecArray | null;
    while ((mCall = PY_CALL_RX.exec(trimmed)) !== null) {
      const receiver = mCall[1];
      const method = mCall[2]!;
      if (PY_KEYWORDS.has(method) || PY_STDLIB_METHODS.has(method)) continue;
      if (receiver && (receiver === "logger" || receiver === "logging" || receiver === "json" || receiver === "os" || receiver === "sys" || receiver === "re" || receiver === "datetime" || receiver === "time" || receiver === "math")) {
        continue;
      }
      const toName = receiver ? `${receiver}.${method}` : method;
      const argLits = extractLiteralCallArgs(mCall[3]!);
      edges.push({
        from_symbol: symId,
        to_name: toName,
        file: relFile,
        line: lineNo,
        ...(argLits.some((a) => a !== null) ? { arg_literals: argLits } : {}),
      });
      nodes.push({ kind: "call", line: lineNo, target: toName });
    }
  }

  return nodes;
}

function extractPythonFile(
  relFile: string,
  content: string,
  pkgRoot: string,
  fileSet: ReadonlySet<string>,
  surfaceIdx: FileSurfaceIndex,
): FileExtractionResult {
  const lines = content.split("\n");
  const symbols: CallGraphSymbol[] = [];
  const edges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logic: Record<string, CallGraphLogicNode[]> = {};
  const imports: FileImports = { named: new Map() };

  // Pass A: collect imports
  for (const line of lines) {
    const trimmed = line.trim();
    const mFrom = trimmed.match(/^from\s+([.a-zA-Z0-9_]+)\s+import\s+(.+)$/);
    if (mFrom) {
      const targetFile = resolvePythonImport(relFile, mFrom[1]!, fileSet);
      if (targetFile) {
        for (const spec of mFrom[2]!.split(",")) {
          const parts = spec.trim().split(/\s+as\s+/);
          const orig = parts[0]?.trim();
          const local = (parts[1] ?? orig)?.trim();
          if (orig && local) {
            imports.named.set(local, { fromFile: targetFile, importedName: orig });
          }
        }
      }
    }
  }

  // Pass B: extract classes, methods, and top-level functions
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    const ind = indentOf(raw);

    const mClass = trimmed.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)(?:\(([^)]*)\))?\s*:/);
    if (mClass && ind === 0) {
      const className = mClass[1]!;
      const classEnd = findPythonBlockEnd(lines, i, ind);
      const impls = (mClass[2] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => /^[A-Z][A-Za-z0-9_]*$/.test(s));

      symbols.push({
        id: `${relFile}::${className}`,
        name: className,
        kind: "class",
        file: relFile,
        lines: [i + 1, classEnd + 1],
        package_root: pkgRoot,
        exported: !className.startsWith("_"),
        ...(impls.length > 0 ? { implements: impls } : {}),
      });

      // Scan methods inside class
      for (let j = i + 1; j <= classEnd; j++) {
        const mRaw = lines[j]!;
        const mTrim = mRaw.trim();
        const mInd = indentOf(mRaw);
        const mDef = mTrim.match(/^(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
        if (mDef && mInd > ind) {
          const mName = mDef[1]!;
          const mEnd = Math.min(classEnd, findPythonBlockEnd(lines, j, mInd));
          const symId = `${relFile}::${className}.${mName}`;
          symbols.push({
            id: symId,
            name: mName,
            kind: "method",
            parent_class: className,
            file: relFile,
            lines: [j + 1, mEnd + 1],
            package_root: pkgRoot,
            exported: !mName.startsWith("_"),
          });
          const bodyNodes = parsePythonBlock(lines, j + 1, mEnd, relFile, symId, surfaceIdx, edges, 0);
          if (bodyNodes.length > 0) logic[symId] = bodyNodes;
          j = mEnd;
        }
      }
      i = classEnd;
      continue;
    }

    const mDef = trimmed.match(/^(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
    if (mDef && ind === 0) {
      const fnName = mDef[1]!;
      const fnEnd = findPythonBlockEnd(lines, i, ind);
      const symId = `${relFile}::${fnName}`;
      symbols.push({
        id: symId,
        name: fnName,
        kind: "function",
        file: relFile,
        lines: [i + 1, fnEnd + 1],
        package_root: pkgRoot,
        exported: !fnName.startsWith("_"),
      });
      const bodyNodes = parsePythonBlock(lines, i + 1, fnEnd, relFile, symId, surfaceIdx, edges, 0);
      if (bodyNodes.length > 0) logic[symId] = bodyNodes;
      i = fnEnd;
    }
  }

  return { symbols, edges, wrappers, logic, imports };
}

export const pythonCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "python",
  extensions: new Set([".py"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    return extractPythonFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.fileSet, ctx.surfaceIdx);
  },
};
