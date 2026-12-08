import path from "node:path";
import type Parser from "web-tree-sitter";
import type {
  CallGraphEdge,
  CallGraphLogicNode,
  CallGraphSymbol,
  HttpWrapperDef,
} from "@groundwork/schema";
import {
  extractSqlTableRefs,
  nodeEndLine,
  nodeStartLine,
  unquoteAstString,
} from "../tree-sitter.js";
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

function resolvePythonImport(
  fromFile: string,
  modulePath: string,
  fileSet: ReadonlySet<string>,
  pkgRoot?: string,
): string | undefined {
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
  } else if (relParts.length > 0) {
    const joined = relParts.join("/");
    // 1. Walk up ancestor directories of fromFile (handles monorepo layouts like services/api/src/amsoh/...)
    let dir = path.posix.dirname(fromFile);
    while (dir && dir !== ".") {
      candidates.push(`${dir}/${joined}.py`, `${dir}/${joined}/__init__.py`);
      const parent = path.posix.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    // 2. Package root relative (e.g. services/api/src/<mod>.py)
    if (pkgRoot && pkgRoot !== ".") {
      candidates.push(
        `${pkgRoot}/${joined}.py`,
        `${pkgRoot}/src/${joined}.py`,
        `${pkgRoot}/app/${joined}.py`,
        `${pkgRoot}/${joined}/__init__.py`,
        `${pkgRoot}/src/${joined}/__init__.py`,
      );
    }
    // 3. Repo root relative
    candidates.push(
      `${joined}.py`,
      `src/${joined}.py`,
      `app/${joined}.py`,
      `${joined}/__init__.py`,
      `src/${joined}/__init__.py`,
    );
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
      const modText = mFrom[1]!;
      const targetFile = resolvePythonImport(relFile, modText, fileSet, pkgRoot);
      for (const spec of mFrom[2]!.split(",")) {
        const parts = spec.trim().split(/\s+as\s+/);
        const orig = parts[0]?.trim();
        const local = (parts[1] ?? orig)?.trim();
        if (!orig || !local) continue;
        const subMod = modText.endsWith(".") ? `${modText}${orig}` : `${modText}.${orig}`;
        const subFile = resolvePythonImport(relFile, subMod, fileSet, pkgRoot);
        if (subFile) {
          imports.named.set(local, { fromFile: subFile, importedName: "*" });
        } else if (targetFile) {
          imports.named.set(local, { fromFile: targetFile, importedName: orig });
        }
      }
      continue;
    }
    const mImp = trimmed.match(/^import\s+([a-zA-Z0-9_.]+)(?:\s+as\s+([a-zA-Z0-9_]+))?$/);
    if (mImp?.[1]) {
      const targetFile = resolvePythonImport(relFile, mImp[1], fileSet, pkgRoot);
      if (targetFile) {
        const alias = mImp[2] ?? mImp[1].split(".").pop()!;
        imports.named.set(alias, { fromFile: targetFile, importedName: "*" });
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

const PY_DB_READ_METHODS = new Set([
  "query", "select", "execute", "scalar", "scalars", "fetchall", "fetchone", "fetchmany",
  "filter", "filter_by", "all", "first", "one", "one_or_none", "get_or_404", "find", "find_one",
]);
const PY_DB_WRITE_METHODS = new Set([
  "add", "add_all", "merge", "delete", "commit", "flush", "create", "update",
  "bulk_create", "bulk_update", "save", "insert_one", "insert_many", "update_one", "delete_one",
]);
const PY_HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "request"]);
const PY_PUBLISH_METHODS = new Set(["publish", "produce", "send", "send_message", "delay", "apply_async", "enqueue"]);
const PY_IGNORED_RECEIVERS = new Set(["logger", "logging", "json", "os", "sys", "re", "datetime", "time", "math"]);

function extractPyAstStringArgs(argList: Parser.SyntaxNode | null | undefined): (string | null)[] {
  if (!argList) return [];
  const out: (string | null)[] = [];
  for (const child of argList.namedChildren) {
    const val = child.type === "keyword_argument" ? child.childForFieldName("value") : child;
    if (val?.type === "string" || val?.type === "concatenated_string") {
      out.push(unquoteAstString(val.text));
    } else {
      out.push(null);
    }
  }
  return out;
}

function walkPythonAstNodes(
  node: Parser.SyntaxNode,
  relFile: string,
  symId: string,
  surfaceIdx: FileSurfaceIndex,
  edges: CallGraphEdge[],
  depth: number,
): CallGraphLogicNode[] {
  if (depth > 12) return [];
  const out: CallGraphLogicNode[] = [];

  for (const child of node.namedChildren) {
    const t = child.type;
    const lineNo = nodeStartLine(child);

    if (t === "if_statement") {
      const cond = child.childForFieldName("condition");
      const consequence = child.childForFieldName("consequence");
      const thenNodes = consequence
        ? walkPythonAstNodes(consequence, relFile, symId, surfaceIdx, edges, depth + 1)
        : [];
      const elseNodes: CallGraphLogicNode[] = [];
      for (const alt of child.namedChildren) {
        if (alt.type === "elif_clause" || alt.type === "else_clause") {
          const altBody = alt.childForFieldName("consequence") ?? alt.childForFieldName("body");
          if (altBody) elseNodes.push(...walkPythonAstNodes(altBody, relFile, symId, surfaceIdx, edges, depth + 1));
        }
      }
      if (thenNodes.length > 0 || elseNodes.length > 0) {
        out.push({
          kind: "if",
          line: lineNo,
          condition: (cond?.text ?? "condition").replace(/\s+/g, " ").slice(0, 80),
          ...(thenNodes.length > 0 ? { then: thenNodes } : {}),
          ...(elseNodes.length > 0 ? { else: elseNodes } : {}),
        });
      }
      continue;
    }

    if (t === "try_statement") {
      const tryBody = child.childForFieldName("body");
      const tryNodes = tryBody
        ? walkPythonAstNodes(tryBody, relFile, symId, surfaceIdx, edges, depth + 1)
        : [];
      const catchNodes: CallGraphLogicNode[] = [];
      const catchTypes: string[] = [];
      for (const sub of child.namedChildren) {
        if (sub.type === "except_clause") {
          const exType = sub.namedChildren.find((c) => c.type !== "block");
          if (exType) {
            const m = exType.text.match(/\b([A-Z][A-Za-z0-9_]*)\b/);
            if (m) catchTypes.push(m[1]!);
          }
          const subBody = sub.namedChildren.find((c) => c.type === "block");
          if (subBody) catchNodes.push(...walkPythonAstNodes(subBody, relFile, symId, surfaceIdx, edges, depth + 1));
        }
      }
      if (tryNodes.length > 0 || catchNodes.length > 0) {
        out.push({
          kind: "try",
          line: lineNo,
          ...(catchTypes.length > 0 ? { condition: `except(${catchTypes.join(" | ")})` } : {}),
          ...(tryNodes.length > 0 ? { then: tryNodes } : {}),
          ...(catchNodes.length > 0 ? { else: catchNodes } : {}),
        });
      }
      continue;
    }

    if (t === "for_statement" || t === "while_statement") {
      const body = child.childForFieldName("body");
      const cond = child.childForFieldName("right") ?? child.childForFieldName("condition");
      const bodyNodes = body
        ? walkPythonAstNodes(body, relFile, symId, surfaceIdx, edges, depth + 1)
        : [];
      if (bodyNodes.length > 0) {
        out.push({
          kind: "each",
          line: lineNo,
          condition: (cond?.text ?? "loop").replace(/\s+/g, " ").slice(0, 80),
          then: bodyNodes,
        });
      }
      continue;
    }

    if (t === "raise_statement") {
      const m = child.text.match(/^raise\s+([A-Za-z0-9_]+)/);
      out.push({ kind: "throw", line: lineNo, condition: m ? m[1]! : "Exception" });
      continue;
    }

    if (t === "call") {
      const fnNode = child.childForFieldName("function");
      const argsNode = child.childForFieldName("arguments");
      const argLits = extractPyAstStringArgs(argsNode);

      let fullReceiver: string | undefined;
      let receiver: string | undefined;
      let method: string | undefined;
      if (fnNode?.type === "attribute") {
        const obj = fnNode.childForFieldName("object");
        const attr = fnNode.childForFieldName("attribute");
        method = attr?.text;
        fullReceiver = obj?.text;
        if (obj?.type === "identifier") {
          receiver = obj.text;
        } else if (obj?.type === "attribute") {
          receiver = obj.childForFieldName("attribute")?.text ?? obj.text;
        }
      } else if (fnNode?.type === "identifier") {
        method = fnNode.text;
      }

      if (method) {
        const outSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["outbound_call"]);
        if (outSurf) {
          const httpMethod = String(outSurf.details?.method ?? "HTTP");
          const urlPath = String(outSurf.details?.path ?? outSurf.details?.url ?? "");
          if (!out.some((n) => n.kind === "http_call" && n.line === lineNo && n.surface_id === outSurf.surface_id)) {
            out.push({ kind: "http_call", line: lineNo, target: `${httpMethod} ${urlPath}`.trim(), surface_id: outSurf.surface_id });
          }
        } else if (fullReceiver && /(?:requests|httpx|aiohttp|client|session|http)/i.test(fullReceiver) && PY_HTTP_METHODS.has(method)) {
          const urlLit = argLits.find((a) => a && (a.startsWith("/") || a.startsWith("http")));
          if (urlLit) {
            const parsed = extractHttpPathFromLiteral(urlLit);
            if (parsed) {
              const httpMethod = inferMethodFromName(method) ?? "HTTP";
              out.push({ kind: "http_call", line: lineNo, target: `${httpMethod} ${parsed.path}` });
            }
          }
        }

        if (fullReceiver && PY_PUBLISH_METHODS.has(method)) {
          const topic = argLits[0] ?? fullReceiver;
          const topicSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["topic"]);
          out.push({
            kind: "publish",
            line: lineNo,
            target: topic,
            ...(topicSurf ? { surface_id: topicSurf.surface_id } : {}),
          });
        }

        // Static SQL literal extraction (psycopg, sqlite3, sqlalchemy text/execute)
        let emittedSql = false;
        for (const lit of argLits) {
          if (!lit) continue;
          for (const ref of extractSqlTableRefs(lit)) {
            out.push({ kind: ref.op, line: lineNo, target: ref.table });
            emittedSql = true;
          }
        }

        if (!emittedSql && fullReceiver && /(?:db|session|cursor|cur|conn|objects|repo|store|collection|model)/i.test(fullReceiver)) {
          if (PY_DB_WRITE_METHODS.has(method)) {
            out.push({ kind: "db_write", line: lineNo, target: `${fullReceiver}.${method}` });
          } else if (PY_DB_READ_METHODS.has(method)) {
            out.push({ kind: "db_read", line: lineNo, target: `${fullReceiver}.${method}` });
          }
        }

        if (!PY_KEYWORDS.has(method) && !PY_STDLIB_METHODS.has(method) && !(receiver && PY_IGNORED_RECEIVERS.has(receiver))) {
          const toName = receiver ? `${receiver}.${method}` : method;
          edges.push({
            from_symbol: symId,
            to_name: toName,
            file: relFile,
            line: lineNo,
            ...(argLits.some((a) => a !== null) ? { arg_literals: argLits } : {}),
          });
          out.push({ kind: "call", line: lineNo, target: toName });
        }
      }

      if (argsNode) {
        out.push(...walkPythonAstNodes(argsNode, relFile, symId, surfaceIdx, edges, depth + 1));
      }
      continue;
    }

    if (t === "class_definition" || t === "function_definition") continue;

    if (child.namedChildCount > 0) {
      out.push(...walkPythonAstNodes(child, relFile, symId, surfaceIdx, edges, depth + 1));
    }
  }

  return out;
}

function extractPythonFromTree(
  tree: Parser.Tree,
  relFile: string,
  pkgRoot: string,
  fileSet: ReadonlySet<string>,
  surfaceIdx: FileSurfaceIndex,
): FileExtractionResult {
  const symbols: CallGraphSymbol[] = [];
  const edges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logic: Record<string, CallGraphLogicNode[]> = {};
  const imports: FileImports = { named: new Map() };

  // Pass A: collect single-line and multi-line `from ... import (...)` and `import ...`
  for (const top of tree.rootNode.namedChildren) {
    if (top.type === "import_from_statement") {
      const modNode = top.childForFieldName("module_name") ?? top.namedChildren[0];
      const modText = modNode?.text;
      if (!modText) continue;
      const targetFile = resolvePythonImport(relFile, modText, fileSet, pkgRoot);
      for (let i = 1; i < top.namedChildCount; i++) {
        const spec = top.namedChild(i);
        if (!spec || spec === modNode) continue;
        let orig: string | undefined;
        let alias: string | undefined;
        if (spec.type === "aliased_import") {
          orig = spec.childForFieldName("name")?.text;
          alias = spec.childForFieldName("alias")?.text ?? orig;
        } else if (spec.type === "dotted_name" || spec.type === "identifier") {
          orig = spec.text;
          alias = orig;
        }
        if (!orig || !alias) continue;
        const subMod = modText.endsWith(".") ? `${modText}${orig}` : `${modText}.${orig}`;
        const subFile = resolvePythonImport(relFile, subMod, fileSet, pkgRoot);
        if (subFile) {
          imports.named.set(alias, { fromFile: subFile, importedName: "*" });
        } else if (targetFile) {
          imports.named.set(alias, { fromFile: targetFile, importedName: orig });
        }
      }
    } else if (top.type === "import_statement") {
      for (const spec of top.namedChildren) {
        let modName: string | undefined;
        let alias: string | undefined;
        if (spec.type === "aliased_import") {
          modName = spec.childForFieldName("name")?.text;
          alias = spec.childForFieldName("alias")?.text ?? modName?.split(".").pop();
        } else if (spec.type === "dotted_name" || spec.type === "identifier") {
          modName = spec.text;
          alias = modName.split(".").pop();
        }
        if (!modName || !alias) continue;
        const targetFile = resolvePythonImport(relFile, modName, fileSet, pkgRoot);
        if (targetFile) {
          imports.named.set(alias, { fromFile: targetFile, importedName: "*" });
        }
      }
    }
  }

  function unwrapDecorated(node: Parser.SyntaxNode): Parser.SyntaxNode {
    if (node.type === "decorated_definition") {
      return node.childForFieldName("definition") ?? node.namedChildren[node.namedChildCount - 1] ?? node;
    }
    return node;
  }

  // Pass B: classes, methods, and top-level functions
  for (const rawTop of tree.rootNode.namedChildren) {
    const top = unwrapDecorated(rawTop);
    if (top.type === "class_definition") {
      const className = top.childForFieldName("name")?.text;
      const body = top.childForFieldName("body");
      if (!className || !body) continue;
      const superNode = top.childForFieldName("superclasses");
      const impls = superNode
        ? superNode.namedChildren
            .map((c) => c.text.trim())
            .filter((s) => /^[A-Z][A-Za-z0-9_]*$/.test(s))
        : [];
      symbols.push({
        id: `${relFile}::${className}`,
        name: className,
        kind: "class",
        file: relFile,
        lines: [nodeStartLine(rawTop), nodeEndLine(rawTop)],
        package_root: pkgRoot,
        exported: !className.startsWith("_"),
        ...(impls.length > 0 ? { implements: impls } : {}),
      });

      for (const rawMember of body.namedChildren) {
        const member = unwrapDecorated(rawMember);
        if (member.type !== "function_definition") continue;
        const mName = member.childForFieldName("name")?.text;
        const mBody = member.childForFieldName("body");
        if (!mName || !mBody) continue;
        const symId = `${relFile}::${className}.${mName}`;
        symbols.push({
          id: symId,
          name: mName,
          kind: "method",
          parent_class: className,
          file: relFile,
          lines: [nodeStartLine(rawMember), nodeEndLine(rawMember)],
          package_root: pkgRoot,
          exported: !mName.startsWith("_"),
        });
        const bodyNodes = walkPythonAstNodes(mBody, relFile, symId, surfaceIdx, edges, 0);
        if (bodyNodes.length > 0) logic[symId] = bodyNodes;
      }
    } else if (top.type === "function_definition") {
      const fnName = top.childForFieldName("name")?.text;
      const fnBody = top.childForFieldName("body");
      if (!fnName || !fnBody) continue;
      const symId = `${relFile}::${fnName}`;
      symbols.push({
        id: symId,
        name: fnName,
        kind: "function",
        file: relFile,
        lines: [nodeStartLine(rawTop), nodeEndLine(rawTop)],
        package_root: pkgRoot,
        exported: !fnName.startsWith("_"),
      });
      const bodyNodes = walkPythonAstNodes(fnBody, relFile, symId, surfaceIdx, edges, 0);
      if (bodyNodes.length > 0) logic[symId] = bodyNodes;
    }
  }

  return { symbols, edges, wrappers, logic, imports };
}

export const pythonCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "python",
  extensions: new Set([".py"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    if (ctx.tree) {
      return extractPythonFromTree(ctx.tree, ctx.relFile, ctx.pkgRoot, ctx.fileSet, ctx.surfaceIdx);
    }
    return extractPythonFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.fileSet, ctx.surfaceIdx);
  },
};
