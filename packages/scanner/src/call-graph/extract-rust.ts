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

const RUST_STDLIB_METHODS = new Set([
  "unwrap", "expect", "unwrap_or", "unwrap_or_else", "unwrap_or_default", "ok", "err", "is_ok",
  "is_err", "is_some", "is_none", "map", "map_err", "and_then", "or_else", "cloned", "copied",
  "into", "from", "clone", "to_string", "to_owned", "as_str", "as_ref", "len", "is_empty",
  "push", "pop", "iter", "into_iter", "collect", "filter", "format", "println", "eprintln",
  "info", "debug", "warn", "error", "trace",
]);

const RUST_KEYWORDS = new Set([
  "if", "else", "for", "while", "loop", "match", "return", "fn", "pub", "async", "struct", "impl", "enum", "trait",
]);

const RUST_DB_READ_RX = /\b(?:sqlx::query(?:_as|_scalar)?!?\s*\(|([a-zA-Z_][a-zA-Z0-9_]*)\.(fetch_one|fetch_all|fetch_optional|load|first|find)\s*\()/;
const RUST_DB_WRITE_RX = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(execute|insert_into|update|delete|save)\s*\(/;
const RUST_HTTP_RX = /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(get|post|put|patch|delete|send)\s*\(([^)]*)\)/;
const RUST_CALL_RX = /\b(?:([a-zA-Z_][a-zA-Z0-9_]*)(?:\.|::))?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)/g;

function parseRustBlock(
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
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith("//")) continue;
    const lineNo = i + 1;

    const mIf = trimmed.match(/^if\s+(.+)\s*\{$/);
    if (mIf) {
      const ifEnd = Math.min(endIdx, findBraceBlockEnd(lines, i));
      const thenNodes = parseRustBlock(lines, i + 1, ifEnd - 1, relFile, symId, surfaceIdx, edges, depth + 1);
      if (thenNodes.length > 0) {
        nodes.push({ kind: "if", line: lineNo, condition: mIf[1]!.slice(0, 80), then: thenNodes });
      }
      i = ifEnd;
      continue;
    }

    const mFor = trimmed.match(/^for\s+(.+)\s*\{$/);
    if (mFor) {
      const forEnd = Math.min(endIdx, findBraceBlockEnd(lines, i));
      const bodyNodes = parseRustBlock(lines, i + 1, forEnd - 1, relFile, symId, surfaceIdx, edges, depth + 1);
      if (bodyNodes.length > 0) {
        nodes.push({ kind: "each", line: lineNo, condition: mFor[1]!.slice(0, 80), then: bodyNodes });
      }
      i = forEnd;
      continue;
    }

    const outSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["outbound_call"]);
    if (outSurf) {
      const method = String(outSurf.details?.method ?? "HTTP");
      const urlPath = String(outSurf.details?.path ?? outSurf.details?.url ?? "");
      nodes.push({ kind: "http_call", line: lineNo, target: `${method} ${urlPath}`.trim(), surface_id: outSurf.surface_id });
    } else {
      const mHttp = trimmed.match(RUST_HTTP_RX);
      if (mHttp && /(?:client|reqwest|http)/i.test(mHttp[1]!)) {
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

    const mDbWrite = trimmed.match(RUST_DB_WRITE_RX);
    if (mDbWrite && /(?:db|pool|conn|tx|repo|diesel)/i.test(mDbWrite[1]!)) {
      nodes.push({ kind: "db_write", line: lineNo, target: `${mDbWrite[1]!}.${mDbWrite[2]!}` });
    } else if (RUST_DB_READ_RX.test(trimmed)) {
      const mDbRead = trimmed.match(RUST_DB_READ_RX);
      const target = mDbRead?.[1] ? `${mDbRead[1]}.${mDbRead[2]}` : "sqlx.query";
      nodes.push({ kind: "db_read", line: lineNo, target });
    }

    RUST_CALL_RX.lastIndex = 0;
    let mCall: RegExpExecArray | null;
    while ((mCall = RUST_CALL_RX.exec(trimmed)) !== null) {
      const receiver = mCall[1];
      const method = mCall[2]!;
      if (RUST_KEYWORDS.has(method) || RUST_STDLIB_METHODS.has(method)) continue;
      if (receiver === "Ok" || receiver === "Err" || receiver === "Some" || receiver === "Vec" || receiver === "String") continue;
      const toName = receiver ? `${receiver}.${method}` : method;
      edges.push({ from_symbol: symId, to_name: toName, file: relFile, line: lineNo });
      nodes.push({ kind: "call", line: lineNo, target: toName });
    }
  }

  return nodes;
}

function extractRustFile(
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

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();

    const mImpl = trimmed.match(/^impl(?:<[^>]+>)?\s+(?:[A-Za-z0-9_:<>]+\s+for\s+)?([A-Z][A-Za-z0-9_]*)/);
    if (mImpl && trimmed.includes("{")) {
      const typeName = mImpl[1]!;
      const implEnd = findBraceBlockEnd(lines, i);
      for (let j = i + 1; j < implEnd; j++) {
        const ml = lines[j]!.trim();
        const mFn = ml.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:<[^>]+>)?\s*\(/);
        if (!mFn) continue;
        const fnEnd = Math.min(implEnd, findBraceBlockEnd(lines, j));
        const fnName = mFn[1]!;
        const symId = `${relFile}::${typeName}.${fnName}`;
        symbols.push({
          id: symId,
          name: fnName,
          kind: "method",
          parent_class: typeName,
          file: relFile,
          lines: [j + 1, fnEnd + 1],
          package_root: pkgRoot,
          exported: ml.startsWith("pub"),
        });
        const bodyNodes = parseRustBlock(lines, j + 1, fnEnd - 1, relFile, symId, surfaceIdx, edges, 0);
        if (bodyNodes.length > 0) logic[symId] = bodyNodes;
        j = fnEnd;
      }
      i = implEnd;
      continue;
    }

    const mFn = trimmed.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:<[^>]+>)?\s*\(/);
    if (mFn) {
      const fnEnd = findBraceBlockEnd(lines, i);
      const fnName = mFn[1]!;
      const symId = `${relFile}::${fnName}`;
      symbols.push({
        id: symId,
        name: fnName,
        kind: "function",
        file: relFile,
        lines: [i + 1, fnEnd + 1],
        package_root: pkgRoot,
        exported: trimmed.startsWith("pub"),
      });
      const bodyNodes = parseRustBlock(lines, i + 1, fnEnd - 1, relFile, symId, surfaceIdx, edges, 0);
      if (bodyNodes.length > 0) logic[symId] = bodyNodes;
      i = fnEnd;
    }
  }

  return { symbols, edges, wrappers, logic };
}

export const rustCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "rust",
  extensions: new Set([".rs"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    return extractRustFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.surfaceIdx);
  },
};
