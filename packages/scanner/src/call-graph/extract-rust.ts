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

const RUST_DB_READ_METHODS = new Set(["fetch_one", "fetch_all", "fetch_optional", "load", "first", "find"]);
const RUST_DB_WRITE_METHODS = new Set(["execute", "insert_into", "update", "delete", "save"]);
const RUST_HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "send"]);
const RUST_IGNORED_RECVS = new Set(["Ok", "Err", "Some", "Vec", "String", "Box", "Arc", "Option", "Result"]);

function extractRustAstStringArgs(argList: Parser.SyntaxNode | null | undefined): (string | null)[] {
  if (!argList) return [];
  const out: (string | null)[] = [];
  for (const child of argList.namedChildren) {
    if (child.type === "string_literal" || child.type === "raw_string_literal") {
      out.push(unquoteAstString(child.text));
    } else {
      out.push(null);
    }
  }
  return out;
}

function walkRustAstNodes(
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

    if (t === "if_expression") {
      const cond = child.childForFieldName("condition");
      const consequence = child.childForFieldName("consequence");
      const alternative = child.childForFieldName("alternative");
      const thenNodes = consequence
        ? walkRustAstNodes(consequence, relFile, symId, surfaceIdx, edges, depth + 1)
        : [];
      const elseNodes = alternative
        ? walkRustAstNodes(alternative, relFile, symId, surfaceIdx, edges, depth + 1)
        : [];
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

    if (t === "for_expression" || t === "while_expression") {
      const body = child.childForFieldName("body");
      const cond = child.childForFieldName("value") ?? child.childForFieldName("condition");
      const bodyNodes = body
        ? walkRustAstNodes(body, relFile, symId, surfaceIdx, edges, depth + 1)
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

    if (t === "macro_invocation") {
      const macroName = child.childForFieldName("macro")?.text ?? "";
      if (/sqlx::query|query(?:_as|_scalar)?/.test(macroName)) {
        const sqlRefs = extractSqlTableRefs(child.text);
        if (sqlRefs.length > 0) {
          for (const ref of sqlRefs) out.push({ kind: ref.op, line: lineNo, target: ref.table });
        } else {
          out.push({ kind: "db_read", line: lineNo, target: "sqlx.query" });
        }
      }
      continue;
    }

    if (t === "call_expression") {
      const fnNode = child.childForFieldName("function");
      const argsNode = child.childForFieldName("arguments");
      const argLits = extractRustAstStringArgs(argsNode);

      let receiver: string | undefined;
      let method: string | undefined;
      if (fnNode?.type === "field_expression") {
        const val = fnNode.childForFieldName("value");
        const field = fnNode.childForFieldName("field");
        method = field?.text;
        if (val?.type === "identifier" || val?.type === "self") {
          receiver = val.text === "self" ? "this" : val.text;
        } else if (val?.type === "field_expression") {
          receiver = val.childForFieldName("field")?.text;
        } else if (val) {
          out.push(...walkRustAstNodes(val, relFile, symId, surfaceIdx, edges, depth + 1));
        }
      } else if (fnNode?.type === "scoped_identifier") {
        receiver = fnNode.childForFieldName("path")?.text;
        method = fnNode.childForFieldName("name")?.text;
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
        } else if (receiver && /(?:client|reqwest|http)/i.test(receiver) && RUST_HTTP_METHODS.has(method)) {
          const urlLit = argLits.find((a) => a && (a.startsWith("/") || a.startsWith("http")));
          if (urlLit) {
            const parsed = extractHttpPathFromLiteral(urlLit);
            if (parsed) {
              const httpMethod = inferMethodFromName(method) ?? "HTTP";
              out.push({ kind: "http_call", line: lineNo, target: `${httpMethod} ${parsed.path}` });
            }
          }
        }

        // Static SQL literals (e.g. sqlx::query("DELETE FROM orders ..."))
        let emittedSql = false;
        for (const lit of argLits) {
          if (!lit) continue;
          for (const ref of extractSqlTableRefs(lit)) {
            out.push({ kind: ref.op, line: lineNo, target: ref.table });
            emittedSql = true;
          }
        }

        if (!emittedSql) {
          if (receiver === "sqlx" && /^query/.test(method)) {
            out.push({ kind: "db_read", line: lineNo, target: "sqlx.query" });
          } else if (receiver && /(?:db|pool|conn|tx|repo|diesel)/i.test(receiver)) {
            if (RUST_DB_WRITE_METHODS.has(method)) {
              out.push({ kind: "db_write", line: lineNo, target: `${receiver}.${method}` });
            } else if (RUST_DB_READ_METHODS.has(method)) {
              out.push({ kind: "db_read", line: lineNo, target: `${receiver}.${method}` });
            }
          }
        }

        if (!RUST_KEYWORDS.has(method) && !RUST_STDLIB_METHODS.has(method) && !(receiver && RUST_IGNORED_RECVS.has(receiver))) {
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
        out.push(...walkRustAstNodes(argsNode, relFile, symId, surfaceIdx, edges, depth + 1));
      }
      continue;
    }

    if (child.namedChildCount > 0) {
      out.push(...walkRustAstNodes(child, relFile, symId, surfaceIdx, edges, depth + 1));
    }
  }

  return out;
}

function extractRustFromTree(
  tree: Parser.Tree,
  relFile: string,
  pkgRoot: string,
  surfaceIdx: FileSurfaceIndex,
): FileExtractionResult {
  const symbols: CallGraphSymbol[] = [];
  const edges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logic: Record<string, CallGraphLogicNode[]> = {};

  for (const top of tree.rootNode.namedChildren) {
    if (top.type === "impl_item") {
      const typeNode = top.childForFieldName("type");
      const typeName = typeNode?.text.replace(/<.*$/, "").trim();
      const body = top.childForFieldName("body");
      if (!typeName || !body) continue;

      for (const item of body.namedChildren) {
        if (item.type !== "function_item") continue;
        const fnName = item.childForFieldName("name")?.text;
        const fnBody = item.childForFieldName("body");
        if (!fnName || !fnBody) continue;
        const symId = `${relFile}::${typeName}.${fnName}`;
        const isPub = item.namedChildren.some((c) => c.type === "visibility_modifier");
        symbols.push({
          id: symId,
          name: fnName,
          kind: "method",
          parent_class: typeName,
          file: relFile,
          lines: [nodeStartLine(item), nodeEndLine(item)],
          package_root: pkgRoot,
          exported: isPub,
        });
        const bodyNodes = walkRustAstNodes(fnBody, relFile, symId, surfaceIdx, edges, 0);
        if (bodyNodes.length > 0) logic[symId] = bodyNodes;
      }
    } else if (top.type === "function_item") {
      const fnName = top.childForFieldName("name")?.text;
      const fnBody = top.childForFieldName("body");
      if (!fnName || !fnBody) continue;
      const symId = `${relFile}::${fnName}`;
      const isPub = top.namedChildren.some((c) => c.type === "visibility_modifier");
      symbols.push({
        id: symId,
        name: fnName,
        kind: "function",
        file: relFile,
        lines: [nodeStartLine(top), nodeEndLine(top)],
        package_root: pkgRoot,
        exported: isPub,
      });
      const bodyNodes = walkRustAstNodes(fnBody, relFile, symId, surfaceIdx, edges, 0);
      if (bodyNodes.length > 0) logic[symId] = bodyNodes;
    }
  }

  return { symbols, edges, wrappers, logic };
}

export const rustCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "rust",
  extensions: new Set([".rs"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    if (ctx.tree) {
      return extractRustFromTree(ctx.tree, ctx.relFile, ctx.pkgRoot, ctx.surfaceIdx);
    }
    return extractRustFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.surfaceIdx);
  },
};
