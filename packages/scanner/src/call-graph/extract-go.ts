import type {
  CallGraphEdge,
  CallGraphLogicNode,
  CallGraphSymbol,
  HttpWrapperDef,
} from "@groundwork/schema";
import {
  extractHttpPathFromLiteral,
  extractLiteralCallArgs,
  findBraceBlockEnd,
  findSurfaceOnLine,
  inferMethodFromName,
} from "./shared.js";
import type {
  FileExtractionContext,
  FileExtractionResult,
  FileSurfaceIndex,
  LanguageCallGraphExtractor,
} from "./types.js";

const GO_STDLIB_METHODS = new Set([
  "Println", "Printf", "Print", "Sprintf", "Errorf", "Fprint", "Fprintf", "Sprint",
  "New", "Error", "Unwrap", "Is", "As", "Wrap", "Wrapf",
  "Marshal", "Unmarshal", "NewEncoder", "NewDecoder", "Encode", "Decode",
  "Background", "TODO", "WithTimeout", "WithCancel", "WithValue", "Done", "Err",
  "Now", "Since", "Until", "Parse", "Format", "Sleep", "After",
  "Split", "Join", "TrimSpace", "Contains", "HasPrefix", "HasSuffix", "ToLower", "ToUpper", "Replace", "ReplaceAll",
  "Atoi", "Itoa", "FormatInt", "ParseInt",
  "Info", "Debug", "Warn", "Warning", "Error", "Fatal", "WithField", "WithFields", "WithError",
  "Status", "JSON", "String", "Bind", "ShouldBindJSON", "Param", "Query", "Header", "WriteHeader", "Write",
  "append", "len", "cap", "make", "new", "delete", "copy", "close", "panic", "recover",
]);

const GO_KEYWORDS = new Set([
  "if", "else", "for", "switch", "select", "case", "return", "defer", "go", "func", "type", "struct", "interface", "range",
]);

const GO_DB_READ_RX = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(Query|QueryRow|QueryContext|QueryRowContext|Get|GetContext|Select|SelectContext|Find|First|Last|Take|Count|Scan)\s*\(/;
const GO_DB_WRITE_RX = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(Exec|ExecContext|Create|Save|Update|Updates|Delete|Insert|Upsert|PutItem|DeleteItem|UpdateItem)\s*\(/;
const GO_HTTP_RX = /\b(?:http|client|[a-zA-Z_][a-zA-Z0-9_]*(?:Client|HTTP|Http))\.(Get|Post|PostForm|Head|Do|NewRequest|NewRequestWithContext)\s*\(([^)]*)\)/;
const GO_PUBLISH_RX = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(Publish|Produce|WriteMessages|SendMessage|Send|Emit)\s*\(([^)]*)\)/;
const GO_CALL_RX = /\b(?:([a-zA-Z_][a-zA-Z0-9_]*)\.)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)/g;

function parseGoBlock(
  lines: readonly string[],
  startIdx: number,
  endIdx: number,
  relFile: string,
  symId: string,
  receiverName: string | undefined,
  structFields: Record<string, string>,
  surfaceIdx: FileSurfaceIndex,
  edges: CallGraphEdge[],
  depth: number,
): CallGraphLogicNode[] {
  if (depth > 8) return [];
  const nodes: CallGraphLogicNode[] = [];

  for (let i = startIdx; i <= endIdx; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*")) continue;
    const lineNo = i + 1;

    // Control flow: if / else
    const mIf = trimmed.match(/^if\s+(.+)\s*\{$/);
    if (mIf) {
      const ifEnd = Math.min(endIdx, findBraceBlockEnd(lines, i));
      const thenNodes = parseGoBlock(lines, i + 1, ifEnd - 1, relFile, symId, receiverName, structFields, surfaceIdx, edges, depth + 1);
      let elseNodes: CallGraphLogicNode[] | undefined;
      let nextIdx = ifEnd;
      if (/\}\s*else\s*\{/.test(lines[ifEnd] ?? "")) {
        const elseEnd = Math.min(endIdx, findBraceBlockEnd(lines, ifEnd));
        elseNodes = parseGoBlock(lines, ifEnd + 1, elseEnd - 1, relFile, symId, receiverName, structFields, surfaceIdx, edges, depth + 1);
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

    // Control flow: for loop
    const mFor = trimmed.match(/^for\s*(.*)\s*\{$/);
    if (mFor) {
      const forEnd = Math.min(endIdx, findBraceBlockEnd(lines, i));
      const bodyNodes = parseGoBlock(lines, i + 1, forEnd - 1, relFile, symId, receiverName, structFields, surfaceIdx, edges, depth + 1);
      if (bodyNodes.length > 0) {
        nodes.push({ kind: "each", line: lineNo, condition: (mFor[1] || "loop").slice(0, 80), then: bodyNodes });
      }
      i = forEnd;
      continue;
    }

    // Scanned outbound_call surface on this line
    const outSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["outbound_call"]);
    if (outSurf) {
      const method = String(outSurf.details?.method ?? "HTTP");
      const urlPath = String(outSurf.details?.path ?? outSurf.details?.url ?? "");
      nodes.push({ kind: "http_call", line: lineNo, target: `${method} ${urlPath}`.trim(), surface_id: outSurf.surface_id });
    } else {
      const mHttp = trimmed.match(GO_HTTP_RX);
      if (mHttp) {
        const argLits = extractLiteralCallArgs(mHttp[2]!);
        const urlLit = argLits.find((a) => a && (a.startsWith("/") || a.startsWith("http")));
        if (urlLit) {
          const parsed = extractHttpPathFromLiteral(urlLit);
          if (parsed) {
            const method =
              argLits.find((a) => a && /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/i.test(a))?.toUpperCase() ??
              inferMethodFromName(mHttp[1]!) ??
              "HTTP";
            nodes.push({ kind: "http_call", line: lineNo, target: `${method} ${parsed.path}` });
          }
        }
      }
    }

    // Event publishing
    const mPub = trimmed.match(GO_PUBLISH_RX);
    if (mPub) {
      const argLits = extractLiteralCallArgs(mPub[3]!);
      const topic = argLits.find((a) => a !== null) ?? mPub[1]!;
      const topicSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["topic"]);
      nodes.push({
        kind: "publish",
        line: lineNo,
        target: topic,
        ...(topicSurf ? { surface_id: topicSurf.surface_id } : {}),
      });
    }

    // DB read / write
    const mDbWrite = trimmed.match(GO_DB_WRITE_RX);
    if (mDbWrite && /(?:db|tx|conn|pool|sql|gorm|repo|store|dynamo|mongo|collection)/i.test(mDbWrite[1]!)) {
      nodes.push({ kind: "db_write", line: lineNo, target: `${mDbWrite[1]!}.${mDbWrite[2]!}` });
    } else {
      const mDbRead = trimmed.match(GO_DB_READ_RX);
      if (mDbRead && /(?:db|tx|conn|pool|sql|gorm|repo|store|dynamo|mongo|collection)/i.test(mDbRead[1]!)) {
        nodes.push({ kind: "db_read", line: lineNo, target: `${mDbRead[1]!}.${mDbRead[2]!}` });
      }
    }

    // Calls: normalize `receiver.field.Method(...)` to `field.Method` so Pass 2 DI resolution works!
    const recvFieldRx = receiverName
      ? new RegExp(`\\b${receiverName}\\.([a-zA-Z_][a-zA-Z0-9_]*)\\.([a-zA-Z_][a-zA-Z0-9_]*)\\s*\\(([^)]*)\\)`, "g")
      : null;
    const handledCols = new Set<number>();
    if (recvFieldRx) {
      let mf: RegExpExecArray | null;
      while ((mf = recvFieldRx.exec(trimmed)) !== null) {
        const field = mf[1]!;
        const method = mf[2]!;
        if (GO_STDLIB_METHODS.has(method)) continue;
        handledCols.add(mf.index);
        const toName = `${field}.${method}`;
        const argLits = extractLiteralCallArgs(mf[3]!);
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

    GO_CALL_RX.lastIndex = 0;
    let mCall: RegExpExecArray | null;
    while ((mCall = GO_CALL_RX.exec(trimmed)) !== null) {
      if (handledCols.has(mCall.index)) continue;
      const rawRecv = mCall[1];
      const method = mCall[2]!;
      if (GO_KEYWORDS.has(method) || GO_STDLIB_METHODS.has(method)) continue;
      if (rawRecv && (rawRecv === "fmt" || rawRecv === "log" || rawRecv === "slog" || rawRecv === "errors" || rawRecv === "strings" || rawRecv === "strconv" || rawRecv === "time" || rawRecv === "json" || rawRecv === "context" || rawRecv === "os" || rawRecv === "io" || rawRecv === "bytes" || rawRecv === "math" || rawRecv === "sort" || rawRecv === "sync")) {
        continue;
      }
      const receiver = rawRecv === receiverName ? "this" : rawRecv;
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

function extractGoFile(
  relFile: string,
  content: string,
  pkgRoot: string,
  surfaceIdx: FileSurfaceIndex,
): FileExtractionResult {
  const lines = content.split("\n");
  const symbols: CallGraphSymbol[] = [];
  const edges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logic: Record<string, CallGraphLogicNode[]> = {};

  // Pass A: collect struct definitions and their typed fields for DI resolution
  const structFieldsByType = new Map<string, Record<string, string>>();
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    const mStruct = trimmed.match(/^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+struct\s*\{/);
    if (!mStruct) continue;
    const typeName = mStruct[1]!;
    const endIdx = findBraceBlockEnd(lines, i);
    const fields: Record<string, string> = {};
    for (let j = i + 1; j < endIdx; j++) {
      const fl = lines[j]!.trim();
      const mf = fl.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+\*?(?:[a-zA-Z0-9_]+\.)?([A-Za-z_][A-Za-z0-9_]*)/);
      if (mf) fields[mf[1]!] = mf[2]!;
    }
    structFieldsByType.set(typeName, fields);
    symbols.push({
      id: `${relFile}::${typeName}`,
      name: typeName,
      kind: "class",
      file: relFile,
      lines: [i + 1, endIdx + 1],
      package_root: pkgRoot,
      exported: /^[A-Z]/.test(typeName),
    });
    i = endIdx;
  }

  // Pass B: extract functions and receiver methods
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    const mFunc = trimmed.match(/^func\s+(?:\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s+\*?([A-Za-z_][A-Za-z0-9_]*)\s*\)\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
    if (!mFunc) continue;
    if (!trimmed.includes("{")) {
      // Multi-line signature: find opening brace within next 4 lines
      let braceLine = -1;
      for (let k = i + 1; k <= Math.min(lines.length - 1, i + 4); k++) {
        if (lines[k]!.includes("{")) {
          braceLine = k;
          break;
        }
      }
      if (braceLine === -1) continue;
    }

    const receiverVar = mFunc[1];
    const receiverType = mFunc[2];
    const funcName = mFunc[3]!;
    const endIdx = findBraceBlockEnd(lines, i);
    const symId = receiverType ? `${relFile}::${receiverType}.${funcName}` : `${relFile}::${funcName}`;
    const fields = receiverType ? (structFieldsByType.get(receiverType) ?? {}) : {};

    symbols.push({
      id: symId,
      name: funcName,
      kind: receiverType ? "method" : "function",
      ...(receiverType ? { parent_class: receiverType } : {}),
      file: relFile,
      lines: [i + 1, endIdx + 1],
      package_root: pkgRoot,
      exported: /^[A-Z]/.test(funcName),
      ...(Object.keys(fields).length > 0 ? { di_fields: fields } : {}),
    });

    const bodyNodes = parseGoBlock(lines, i + 1, endIdx - 1, relFile, symId, receiverVar, fields, surfaceIdx, edges, 0);
    if (bodyNodes.length > 0) {
      logic[symId] = bodyNodes;
    }
    i = endIdx;
  }

  return { symbols, edges, wrappers, logic };
}

export const goCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "go",
  extensions: new Set([".go"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    return extractGoFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.surfaceIdx);
  },
};
