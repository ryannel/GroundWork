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

const JAVA_STDLIB_METHODS = new Set([
  "get", "set", "add", "addAll", "remove", "put", "putAll", "contains", "containsKey", "containsValue",
  "size", "isEmpty", "clear", "keySet", "values", "entrySet", "stream", "map", "flatMap", "filter",
  "collect", "forEach", "findFirst", "findAny", "orElse", "orElseThrow", "orElseGet", "isPresent",
  "isEmpty", "of", "ofNullable", "empty", "toList", "toSet", "toArray", "toString", "equals",
  "hashCode", "valueOf", "format", "trim", "strip", "split", "replace", "replaceAll", "substring",
  "startsWith", "endsWith", "toLowerCase", "toUpperCase", "length", "charAt", "indexOf", "join",
  "append", "build", "builder", "now", "plusDays", "minusDays", "atZone", "toInstant",
  "info", "debug", "warn", "error", "trace", "println", "print", "printf",
  "ok", "status", "body", "noContent", "badRequest", "notFound", "created", "accepted",
  "requireNonNull", "nonNull", "isNull", "let", "apply", "also", "run", "with", "takeIf",
]);

const JAVA_KEYWORDS = new Set([
  "if", "else", "for", "while", "switch", "catch", "try", "finally", "return", "throw", "new",
  "super", "this", "synchronized", "when", "class", "interface", "enum", "record", "object",
]);

const JAVA_DB_READ_RX =
  /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(find[A-Za-z0-9_]*|getBy[A-Za-z0-9_]*|getOne|getReferenceById|exists[A-Za-z0-9_]*|count[A-Za-z0-9_]*|query[A-Za-z0-9_]*|createQuery|createNativeQuery|select[A-Za-z0-9_]*)\s*\(/;

const JAVA_DB_WRITE_RX =
  /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(save[A-Za-z0-9_]*|delete[A-Za-z0-9_]*|remove[A-Za-z0-9_]*|persist|merge|flush|update[A-Za-z0-9_]*|insert[A-Za-z0-9_]*|upsert[A-Za-z0-9_]*|batchUpdate|executeUpdate)\s*\(/;

const JAVA_HTTP_CALL_RX =
  /\b([a-zA-Z_][a-zA-Z0-9_]*(?:Client|Template|Http|WebClient)?)\.(getForObject|getForEntity|postForObject|postForEntity|put|patchForObject|delete|exchange|uri|get|post|retrieve)\s*\(([^;]*)/;

const JAVA_PUBLISH_RX =
  /\b([a-zA-Z_][a-zA-Z0-9_]*)\.(send|convertAndSend|publishEvent|publish|sendMessage|sendBatch)\s*\(([^)]*)\)/;

const JAVA_CALL_RX = /\b(?:([a-zA-Z_][a-zA-Z0-9_]*)\.)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)/g;

function lookupDiField(diFields: Record<string, string>, receiver: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(diFields, receiver) ? diFields[receiver] : undefined;
}

function isRepoOrDbReceiver(receiver: string, diFields: Record<string, string>): boolean {
  const rLower = receiver.toLowerCase();
  const tLower = (lookupDiField(diFields, receiver) ?? "").toLowerCase();
  return (
    /(?:repo|repository|dao|store|jdbc|entitymanager|dsl|db|mapper|template)$/.test(rLower) ||
    /(?:repository|dao|store|jdbctemplate|entitymanager|dslcontext|mapper|mongotemplate)$/.test(tLower)
  );
}

function isMessagingReceiver(receiver: string, diFields: Record<string, string>): boolean {
  const rLower = receiver.toLowerCase();
  const tLower = (lookupDiField(diFields, receiver) ?? "").toLowerCase();
  return (
    /(?:kafka|rabbit|jms|event|publisher|producer|bus|topic|queue|sqs|sns|pubsub|stream)/.test(rLower) ||
    /(?:kafkatemplate|rabbittemplate|jmstemplate|eventpublisher|producer|servicebus|sqs|sns|streambridge)/.test(tLower)
  );
}

function parseJavaBlock(
  lines: readonly string[],
  startIdx: number,
  endIdx: number,
  relFile: string,
  symId: string,
  diFields: Record<string, string>,
  surfaceIdx: FileSurfaceIndex,
  edges: CallGraphEdge[],
  depth: number,
): CallGraphLogicNode[] {
  if (depth > 8) return [];
  const nodes: CallGraphLogicNode[] = [];

  for (let i = startIdx; i <= endIdx; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
    const lineNo = i + 1;

    // Control flow: if / else
    const mIf = trimmed.match(/^if\s*\((.+)\)\s*\{?\s*$/);
    if (mIf && (trimmed.endsWith("{") || lines[i + 1]?.trim().startsWith("{"))) {
      const openIdx = trimmed.endsWith("{") ? i : i + 1;
      const blockEnd = Math.min(endIdx, findBraceBlockEnd(lines, openIdx));
      const thenNodes = parseJavaBlock(lines, openIdx + 1, blockEnd - 1, relFile, symId, diFields, surfaceIdx, edges, depth + 1);
      let elseNodes: CallGraphLogicNode[] | undefined;
      let nextIdx = blockEnd;
      const afterText = lines[blockEnd]?.trim() ?? "";
      const nextTrim = lines[blockEnd + 1]?.trim() ?? "";
      if (/\belse\s*\{/.test(afterText)) {
        const elseEnd = Math.min(endIdx, findBraceBlockEnd(lines, blockEnd));
        elseNodes = parseJavaBlock(lines, blockEnd + 1, elseEnd - 1, relFile, symId, diFields, surfaceIdx, edges, depth + 1);
        nextIdx = elseEnd;
      } else if (/^else\s*\{/.test(nextTrim)) {
        const elseEnd = Math.min(endIdx, findBraceBlockEnd(lines, blockEnd + 1));
        elseNodes = parseJavaBlock(lines, blockEnd + 2, elseEnd - 1, relFile, symId, diFields, surfaceIdx, edges, depth + 1);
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

    // Control flow: try / catch
    if (/^try\s*(?:\([^)]*\))?\s*\{/.test(trimmed)) {
      const tryEnd = Math.min(endIdx, findBraceBlockEnd(lines, i));
      const tryNodes = parseJavaBlock(lines, i + 1, tryEnd - 1, relFile, symId, diFields, surfaceIdx, edges, depth + 1);
      let catchNodes: CallGraphLogicNode[] | undefined;
      let nextIdx = tryEnd;
      const afterTry = lines[tryEnd]?.trim() ?? "";
      if (/catch\s*\(/.test(afterTry) && afterTry.includes("{")) {
        const catchEnd = Math.min(endIdx, findBraceBlockEnd(lines, tryEnd));
        catchNodes = parseJavaBlock(lines, tryEnd + 1, catchEnd - 1, relFile, symId, diFields, surfaceIdx, edges, depth + 1);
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
    const mFor = trimmed.match(/^for\s*\((.+)\)\s*\{/);
    if (mFor) {
      const forEnd = Math.min(endIdx, findBraceBlockEnd(lines, i));
      const bodyNodes = parseJavaBlock(lines, i + 1, forEnd - 1, relFile, symId, diFields, surfaceIdx, edges, depth + 1);
      if (bodyNodes.length > 0) {
        nodes.push({ kind: "each", line: lineNo, condition: mFor[1]!.slice(0, 80), then: bodyNodes });
      }
      i = forEnd;
      continue;
    }

    // Throw
    const mThrow = trimmed.match(/^throw\s+new\s+([A-Za-z0-9_]+)/);
    if (mThrow) {
      nodes.push({ kind: "throw", line: lineNo, condition: mThrow[1]! });
      continue;
    }

    // Scanned outbound_call surface on this line
    const outSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["outbound_call"]);
    if (outSurf) {
      const method = String(outSurf.details?.method ?? "HTTP");
      const urlPath = String(outSurf.details?.path ?? outSurf.details?.url ?? "");
      nodes.push({ kind: "http_call", line: lineNo, target: `${method} ${urlPath}`.trim(), surface_id: outSurf.surface_id });
    } else {
      // Heuristic HTTP client call
      const mHttp = trimmed.match(JAVA_HTTP_CALL_RX);
      if (mHttp && /(?:client|template|http|webclient|rest)/i.test(mHttp[1]!)) {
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

    // Event publish (KafkaTemplate, RabbitTemplate, JmsTemplate, ApplicationEventPublisher)
    const mPub = trimmed.match(JAVA_PUBLISH_RX);
    if (mPub && isMessagingReceiver(mPub[1]!, diFields)) {
      const argLits = extractLiteralCallArgs(mPub[3]!);
      const topic = argLits[0] ?? mPub[3]!.split(",")[0]?.trim().replace(/^new\s+/, "").replace(/\(.*$/, "") ?? mPub[2]!;
      const topicSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["topic"]);
      nodes.push({
        kind: "publish",
        line: lineNo,
        target: topic,
        ...(topicSurf ? { surface_id: topicSurf.surface_id } : {}),
      });
    }

    // DB read / write (Spring Data Repository, JPA EntityManager, JdbcTemplate)
    const mDbWrite = trimmed.match(JAVA_DB_WRITE_RX);
    if (mDbWrite && isRepoOrDbReceiver(mDbWrite[1]!, diFields)) {
      const typeName = diFields[mDbWrite[1]!] ?? mDbWrite[1]!;
      nodes.push({ kind: "db_write", line: lineNo, target: `${typeName}.${mDbWrite[2]!}` });
    } else {
      const mDbRead = trimmed.match(JAVA_DB_READ_RX);
      if (mDbRead && isRepoOrDbReceiver(mDbRead[1]!, diFields)) {
        const typeName = diFields[mDbRead[1]!] ?? mDbRead[1]!;
        nodes.push({ kind: "db_read", line: lineNo, target: `${typeName}.${mDbRead[2]!}` });
      }
    }

    // General method / service calls for cross-file edge resolution
    JAVA_CALL_RX.lastIndex = 0;
    let mCall: RegExpExecArray | null;
    while ((mCall = JAVA_CALL_RX.exec(trimmed)) !== null) {
      const receiver = mCall[1];
      const method = mCall[2]!;
      if (JAVA_KEYWORDS.has(method) || JAVA_STDLIB_METHODS.has(method)) continue;
      if (receiver && (receiver === "log" || receiver === "logger" || receiver === "LOGGER" || receiver === "System" || receiver === "Objects" || receiver === "Collections" || receiver === "Arrays" || receiver === "Optional" || receiver === "String" || receiver === "Math")) {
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

function extractJavaOrKotlinFile(
  relFile: string,
  content: string,
  pkgRoot: string,
  surfaceIdx: FileSurfaceIndex,
): FileExtractionResult {
  const lines = content.split("\n");
  const isKotlin = relFile.endsWith(".kt");
  const symbols: CallGraphSymbol[] = [];
  const edges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logic: Record<string, CallGraphLogicNode[]> = {};

  const classRx = isKotlin
    ? /^(?:(?:public|internal|private|open|abstract|final|data|sealed)\s+)*(?:class|object|interface)\s+([A-Z][A-Za-z0-9_]*)(?:\s*<[^>]+>)?(?:\s*\(([^)]*)\))?(?:\s*:\s*([^{]+))?/
    : /^(?:(?:public|protected|private|abstract|final|static|sealed)\s+)*(?:class|record|interface)\s+([A-Z][A-Za-z0-9_]*)(?:\s*<[^>]+>)?(?:\s*\(([^)]*)\))?(?:\s+(?:extends|implements)\s+([^{]+))?/;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    const mClass = trimmed.match(classRx);
    if (!mClass) continue;
    if (/\binterface\s+/.test(trimmed)) continue;

    const className = mClass[1]!;
    const ctorParams = mClass[2] ?? "";
    const superClause = mClass[3] ?? "";
    const impls = superClause
      .replace(/\b(?:extends|implements)\b/g, ",")
      .split(",")
      .map((s) => s.trim().replace(/<.*$/, "").replace(/\(.*$/, "").trim())
      .filter((s) => /^[A-Z][A-Za-z0-9_]*$/.test(s));

    const classStartLine = i + 1;
    const hasBrace = trimmed.includes("{") || lines[i + 1]?.trim().startsWith("{");
    const classEndIdx = hasBrace ? findBraceBlockEnd(lines, trimmed.includes("{") ? i : i + 1) : i;

    symbols.push({
      id: `${relFile}::${className}`,
      name: className,
      kind: "class",
      file: relFile,
      lines: [classStartLine, classEndIdx + 1],
      package_root: pkgRoot,
      exported: !trimmed.startsWith("private "),
      ...(impls.length > 0 ? { implements: impls } : {}),
    });

    // Collect DI fields from primary constructor (Kotlin/Java record) and class field declarations
    const diFields: Record<string, string> = {};
    if (ctorParams) {
      for (const p of ctorParams.split(",")) {
        if (isKotlin) {
          const mk = p.match(/(?:val|var)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([A-Z][A-Za-z0-9_]*)/);
          if (mk) diFields[mk[1]!] = mk[2]!;
        } else {
          const mj = p.match(/([A-Z][A-Za-z0-9_]*)(?:<[^>]+>)?\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*$/);
          if (mj) diFields[mj[2]!] = mj[1]!;
        }
      }
    }

    for (let j = i + 1; j < classEndIdx; j++) {
      const fl = lines[j]!.trim();
      if (isKotlin) {
        const mk = fl.match(/^(?:(?:private|protected|internal|public|lateinit)\s+)*(?:val|var)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([A-Z][A-Za-z0-9_]*)/);
        if (mk) diFields[mk[1]!] = mk[2]!;
      } else {
        const mf = fl.match(/^(?:(?:private|protected|public|final|static)\s+)*([A-Z][A-Za-z0-9_]*)(?:<[^>]+>)?\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:=|;)/);
        if (mf) diFields[mf[2]!] = mf[1]!;
      }
    }

    // Scan methods inside the class
    const methodRx = isKotlin
      ? /^(?:(?:public|protected|private|internal|override|suspend|open|final)\s+)*fun\s+(?:<[^>]+>\s*)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)/
      : /^(?:(?:public|protected|private|static|final|synchronized|abstract|default)\s+)*(?:<[^>]+>\s*)?(?:[A-Za-z0-9_<>, ?\[\]]+?)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)(?:\s+throws\s+[^{]+)?\s*\{/;

    let braceDepthInClass = 0;
    for (let j = i; j <= classEndIdx; j++) {
      const ml = lines[j]!.trim();
      if (j > i && braceDepthInClass === 1) {
        const mMeth = ml.match(methodRx);
        if (mMeth) {
          const mName = mMeth[1]!;
          if (!JAVA_KEYWORDS.has(mName) && mName !== className) {
            const hasMethodBrace = ml.includes("{") || lines[j + 1]?.trim().startsWith("{");
            if (hasMethodBrace) {
              const openIdx = ml.includes("{") ? j : j + 1;
              const mEndIdx = Math.min(classEndIdx, findBraceBlockEnd(lines, openIdx));
              const symId = `${relFile}::${className}.${mName}`;
              const hasTransactional = lines.slice(Math.max(i, j - 4), j + 1).some((l) => /@Transactional\b/.test(l));

              symbols.push({
                id: symId,
                name: mName,
                kind: "method",
                parent_class: className,
                file: relFile,
                lines: [j + 1, mEndIdx + 1],
                package_root: pkgRoot,
                exported: !ml.startsWith("private "),
                ...(Object.keys(diFields).length > 0 ? { di_fields: diFields } : {}),
              });

              const bodyNodes = parseJavaBlock(lines, openIdx + 1, mEndIdx - 1, relFile, symId, diFields, surfaceIdx, edges, 0);
              if (bodyNodes.length > 0) {
                logic[symId] = hasTransactional
                  ? [{ kind: "transaction", line: j + 1, then: bodyNodes }]
                  : bodyNodes;
              }
              j = mEndIdx;
              continue;
            }
          }
        }
      }
      // Track brace depth inside class so nested anonymous classes don't confuse method matching
      for (const ch of ml) {
        if (ch === "{") braceDepthInClass++;
        else if (ch === "}") braceDepthInClass--;
      }
    }

    i = classEndIdx;
  }

  return { symbols, edges, wrappers, logic };
}

const JAVA_DB_READ_METHOD_RX =
  /^(find[A-Za-z0-9_]*|getBy[A-Za-z0-9_]*|getOne|getReferenceById|exists[A-Za-z0-9_]*|count[A-Za-z0-9_]*|query[A-Za-z0-9_]*|createQuery|createNativeQuery|select[A-Za-z0-9_]*)$/;
const JAVA_DB_WRITE_METHOD_RX =
  /^(save[A-Za-z0-9_]*|delete[A-Za-z0-9_]*|remove[A-Za-z0-9_]*|persist|merge|flush|update[A-Za-z0-9_]*|insert[A-Za-z0-9_]*|upsert[A-Za-z0-9_]*|batchUpdate|executeUpdate)$/;
const JAVA_HTTP_METHOD_RX =
  /^(getForObject|getForEntity|postForObject|postForEntity|put|patchForObject|delete|exchange|uri|get|post|retrieve)$/;
const JAVA_PUBLISH_METHOD_RX =
  /^(send|convertAndSend|publishEvent|publish|sendMessage|sendBatch)$/;
const JAVA_IGNORED_RECEIVERS = new Set([
  "log", "logger", "LOGGER", "System", "Objects", "Collections", "Arrays", "Optional", "String", "Math",
]);

function extractAstStringArgs(argListNode: Parser.SyntaxNode | null | undefined): (string | null)[] {
  if (!argListNode) return [];
  const out: (string | null)[] = [];
  for (const child of argListNode.namedChildren) {
    const inner = child.type === "value_argument" ? (child.namedChildren[child.namedChildCount - 1] ?? child) : child;
    if (
      inner.type === "string_literal" ||
      inner.type === "line_string_literal" ||
      inner.type === "multi_line_string_literal" ||
      inner.type === "text_block"
    ) {
      out.push(unquoteAstString(inner.text));
    } else {
      out.push(null);
    }
  }
  return out;
}

function stripGeneric(typeText: string): string {
  return typeText.replace(/<.*$/, "").replace(/\?$/, "").replace(/\[\]$/, "").trim();
}

function recordJavaOrKotlinCall(
  receiver: string | undefined,
  method: string,
  argLits: (string | null)[],
  rawArgsText: string,
  lineNo: number,
  relFile: string,
  symId: string,
  diFields: Record<string, string>,
  surfaceIdx: FileSurfaceIndex,
  edges: CallGraphEdge[],
  nodes: CallGraphLogicNode[],
): void {
  const outSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["outbound_call"]);
  if (outSurf) {
    const httpMethod = String(outSurf.details?.method ?? "HTTP");
    const urlPath = String(outSurf.details?.path ?? outSurf.details?.url ?? "");
    if (!nodes.some((n) => n.kind === "http_call" && n.line === lineNo && n.surface_id === outSurf.surface_id)) {
      nodes.push({ kind: "http_call", line: lineNo, target: `${httpMethod} ${urlPath}`.trim(), surface_id: outSurf.surface_id });
    }
  } else if (receiver && /(?:client|template|http|webclient|rest)/i.test(receiver) && JAVA_HTTP_METHOD_RX.test(method)) {
    const urlLit = argLits.find((a) => a && (a.startsWith("/") || a.startsWith("http")));
    if (urlLit) {
      const parsed = extractHttpPathFromLiteral(urlLit);
      if (parsed) {
        const httpMethod = inferMethodFromName(method) ?? "HTTP";
        nodes.push({ kind: "http_call", line: lineNo, target: `${httpMethod} ${parsed.path}` });
      }
    }
  }

  if (receiver && JAVA_PUBLISH_METHOD_RX.test(method) && isMessagingReceiver(receiver, diFields)) {
    const topic = argLits[0] ?? rawArgsText.split(",")[0]?.trim().replace(/^new\s+/, "").replace(/\(.*$/, "") ?? method;
    const topicSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["topic"]);
    nodes.push({
      kind: "publish",
      line: lineNo,
      target: topic,
      ...(topicSurf ? { surface_id: topicSurf.surface_id } : {}),
    });
  }

  // Static SQL literal detection (JdbcTemplate, EntityManager, JOOQ, raw SQL)
  let emittedSql = false;
  for (const lit of argLits) {
    if (!lit) continue;
    const sqlRefs = extractSqlTableRefs(lit);
    for (const ref of sqlRefs) {
      nodes.push({ kind: ref.op, line: lineNo, target: ref.table });
      emittedSql = true;
    }
  }

  if (!emittedSql && receiver && isRepoOrDbReceiver(receiver, diFields)) {
    const typeName = lookupDiField(diFields, receiver) ?? receiver;
    if (JAVA_DB_WRITE_METHOD_RX.test(method)) {
      nodes.push({ kind: "db_write", line: lineNo, target: `${typeName}.${method}` });
    } else if (JAVA_DB_READ_METHOD_RX.test(method)) {
      nodes.push({ kind: "db_read", line: lineNo, target: `${typeName}.${method}` });
    }
  }

  if (JAVA_KEYWORDS.has(method) || JAVA_STDLIB_METHODS.has(method)) return;
  if (receiver && JAVA_IGNORED_RECEIVERS.has(receiver)) return;
  const toName = receiver ? `${receiver}.${method}` : method;
  edges.push({
    from_symbol: symId,
    to_name: toName,
    file: relFile,
    line: lineNo,
    ...(argLits.some((a) => a !== null) ? { arg_literals: argLits } : {}),
  });
  nodes.push({ kind: "call", line: lineNo, target: toName });
}

function walkJavaOrKotlinAstNodes(
  node: Parser.SyntaxNode,
  isKotlin: boolean,
  relFile: string,
  symId: string,
  diFields: Record<string, string>,
  surfaceIdx: FileSurfaceIndex,
  edges: CallGraphEdge[],
  depth: number,
): CallGraphLogicNode[] {
  if (depth > 12) return [];
  const out: CallGraphLogicNode[] = [];

  for (const child of node.namedChildren) {
    const t = child.type;
    const lineNo = nodeStartLine(child);

    if (t === "if_statement" || t === "if_expression") {
      const condNode = child.childForFieldName("condition") ?? child.namedChildren[0];
      const condText = condNode ? condNode.text.replace(/^\(|\)$/g, "").replace(/\s+/g, " ").slice(0, 80) : "condition";
      const consequence = child.childForFieldName("consequence") ?? child.namedChildren[1];
      const alternative = child.childForFieldName("alternative") ?? child.namedChildren[2];
      const thenNodes = consequence
        ? walkJavaOrKotlinAstNodes(consequence, isKotlin, relFile, symId, diFields, surfaceIdx, edges, depth + 1)
        : [];
      const elseNodes = alternative
        ? walkJavaOrKotlinAstNodes(alternative, isKotlin, relFile, symId, diFields, surfaceIdx, edges, depth + 1)
        : [];
      if (thenNodes.length > 0 || elseNodes.length > 0) {
        out.push({
          kind: "if",
          line: lineNo,
          condition: condText,
          ...(thenNodes.length > 0 ? { then: thenNodes } : {}),
          ...(elseNodes.length > 0 ? { else: elseNodes } : {}),
        });
      }
      continue;
    }

    if (t === "try_statement" || t === "try_with_resources_statement" || t === "try_expression") {
      const tryBody = child.childForFieldName("body") ?? child.namedChildren.find((c) => c.type === "block" || c.type === "statements");
      const tryNodes = tryBody
        ? walkJavaOrKotlinAstNodes(tryBody, isKotlin, relFile, symId, diFields, surfaceIdx, edges, depth + 1)
        : [];
      const catchClauses = child.namedChildren.filter((c) => c.type === "catch_clause" || c.type === "catch_block");
      const catchNodes: CallGraphLogicNode[] = [];
      const catchTypes: string[] = [];
      for (const cc of catchClauses) {
        const catchTypeNode = cc.namedChildren.find(
          (c) => c.type === "catch_formal_parameter" || c.type === "user_type" || c.type === "type_identifier",
        );
        if (catchTypeNode) {
          const typeMatch = catchTypeNode.text.match(/\b([A-Z][A-Za-z0-9_]*Exception|[A-Z][A-Za-z0-9_]*Error|Throwable)\b/);
          if (typeMatch) catchTypes.push(typeMatch[1]!);
        }
        const ccBody = cc.childForFieldName("body") ?? cc.namedChildren.find((c) => c.type === "block" || c.type === "statements");
        if (ccBody) {
          catchNodes.push(
            ...walkJavaOrKotlinAstNodes(ccBody, isKotlin, relFile, symId, diFields, surfaceIdx, edges, depth + 1),
          );
        }
      }
      if (tryNodes.length > 0 || catchNodes.length > 0) {
        out.push({
          kind: "try",
          line: lineNo,
          ...(catchTypes.length > 0 ? { condition: `catch(${catchTypes.join(" | ")})` } : {}),
          ...(tryNodes.length > 0 ? { then: tryNodes } : {}),
          ...(catchNodes.length > 0 ? { else: catchNodes } : {}),
        });
      }
      continue;
    }

    if (t === "for_statement" || t === "enhanced_for_statement" || t === "for_statement" || t === "for_expression" || t === "while_statement") {
      const body = child.childForFieldName("body") ?? child.namedChildren[child.namedChildCount - 1];
      const cond = child.childForFieldName("condition") ?? child.childForFieldName("value") ?? child.namedChildren[0];
      const bodyNodes = body
        ? walkJavaOrKotlinAstNodes(body, isKotlin, relFile, symId, diFields, surfaceIdx, edges, depth + 1)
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

    if (t === "throw_statement" || t === "throw_expression") {
      const mEx = child.text.match(/\b(?:new\s+)?([A-Z][A-Za-z0-9_]*)/);
      out.push({ kind: "throw", line: lineNo, condition: mEx ? mEx[1]! : "error" });
      continue;
    }

    if (t === "return_statement" || t === "jump_expression") {
      const mResp = child.text.match(
        /\b(?:ResponseEntity|Response|ObjectResponse)\.(ok|created|accepted|noContent|badRequest|notFound|unprocessableEntity|internalServerError|status|simple|of|error)\s*\(([^)]*)\)/,
      );
      if (mResp?.[1]) {
        const map: Record<string, string> = {
          ok: "200",
          created: "201",
          accepted: "202",
          noContent: "204",
          badRequest: "400",
          notFound: "404",
          unprocessableEntity: "422",
          internalServerError: "500",
        };
        const code =
          mResp[1] === "status" || mResp[1] === "simple" || mResp[1] === "of" || mResp[1] === "error"
            ? mResp[2]?.match(/\b([1-5]\d{2})\b/)?.[1] ?? (/OK\b/.test(mResp[2] ?? "") ? "200" : /NOT_FOUND\b/.test(mResp[2] ?? "") ? "404" : /CREATED\b/.test(mResp[2] ?? "") ? "201" : "200")
            : map[mResp[1]] ?? "200";
        out.push({ kind: "return", line: lineNo, target: code });
      }
      // Continue descending into return expression so `return service.get(...)` records the call
    }

    // Java method invocation
    if (!isKotlin && t === "method_invocation") {
      const nameNode = child.childForFieldName("name");
      const objNode = child.childForFieldName("object");
      const argsNode = child.childForFieldName("arguments");
      const method = nameNode?.text;
      let receiver: string | undefined;
      if (objNode) {
        if (objNode.type === "identifier") receiver = objNode.text;
        else if (objNode.type === "field_access") {
          const field = objNode.childForFieldName("field");
          receiver = field?.text ?? objNode.text;
        } else if (objNode.type === "this") {
          receiver = "this";
        } else {
          // Chained call: recurse into object expression first
          out.push(...walkJavaOrKotlinAstNodes(objNode, isKotlin, relFile, symId, diFields, surfaceIdx, edges, depth + 1));
          const mTail = objNode.text.match(/([a-zA-Z_][a-zA-Z0-9_]*)$/);
          receiver = mTail?.[1];
        }
      }
      if (method) {
        const argLits = extractAstStringArgs(argsNode);
        recordJavaOrKotlinCall(
          receiver,
          method,
          argLits,
          argsNode?.text.slice(1, -1) ?? "",
          lineNo,
          relFile,
          symId,
          diFields,
          surfaceIdx,
          edges,
          out,
        );
      }
      if (argsNode) {
        out.push(...walkJavaOrKotlinAstNodes(argsNode, isKotlin, relFile, symId, diFields, surfaceIdx, edges, depth + 1));
      }
      continue;
    }

    // Kotlin call_expression
    if (isKotlin && t === "call_expression") {
      const callee = child.namedChildren[0];
      const suffix = child.namedChildren.find((c) => c.type === "call_suffix");
      const valueArgs = suffix?.namedChildren.find((c) => c.type === "value_arguments");
      let receiver: string | undefined;
      let method: string | undefined;
      if (callee?.type === "navigation_expression") {
        const navChildren = callee.namedChildren;
        const left = navChildren[0];
        const right = navChildren[navChildren.length - 1];
        if (left?.type === "simple_identifier") receiver = left.text;
        else if (left?.type === "this_expression") receiver = "this";
        else if (left) {
          out.push(...walkJavaOrKotlinAstNodes(left, isKotlin, relFile, symId, diFields, surfaceIdx, edges, depth + 1));
        }
        method = right?.text.replace(/^\./, "");
      } else if (callee?.type === "simple_identifier") {
        method = callee.text;
      }
      if (method) {
        const argLits = extractAstStringArgs(valueArgs);
        recordJavaOrKotlinCall(
          receiver,
          method,
          argLits,
          valueArgs?.text.slice(1, -1) ?? "",
          lineNo,
          relFile,
          symId,
          diFields,
          surfaceIdx,
          edges,
          out,
        );
      }
      if (valueArgs) {
        out.push(...walkJavaOrKotlinAstNodes(valueArgs, isKotlin, relFile, symId, diFields, surfaceIdx, edges, depth + 1));
      }
      continue;
    }

    // Skip nested class declarations when walking a method body
    if (t === "class_declaration" || t === "object_declaration" || t === "record_declaration") continue;

    if (child.namedChildCount > 0) {
      out.push(...walkJavaOrKotlinAstNodes(child, isKotlin, relFile, symId, diFields, surfaceIdx, edges, depth + 1));
    }
  }

  return out;
}

function extractJavaOrKotlinFromTree(
  tree: Parser.Tree,
  relFile: string,
  pkgRoot: string,
  surfaceIdx: FileSurfaceIndex,
): FileExtractionResult {
  const isKotlin = relFile.endsWith(".kt");
  const symbols: CallGraphSymbol[] = [];
  const edges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logic: Record<string, CallGraphLogicNode[]> = {};

  function visitClass(classNode: Parser.SyntaxNode): void {
    const isInterface =
      classNode.type === "interface_declaration" ||
      (isKotlin && /^\s*(?:[a-z]+\s+)*interface\b/.test(classNode.text));

    const nameNode =
      classNode.childForFieldName("name") ??
      classNode.namedChildren.find((c) => c.type === "type_identifier" || c.type === "identifier");
    if (!nameNode) return;
    const className = nameNode.text;

    if (isInterface) {
      symbols.push({
        id: `${relFile}::${className}`,
        name: className,
        kind: "interface",
        file: relFile,
        lines: [nodeStartLine(classNode), nodeEndLine(classNode)],
        package_root: pkgRoot,
        exported: true,
      });
      const ifaceBody =
        classNode.childForFieldName("body") ??
        classNode.namedChildren.find((c) => c.type === "interface_body" || c.type === "class_body");
      if (ifaceBody) {
        for (const member of ifaceBody.namedChildren) {
          if (member.type === "method_declaration" || member.type === "function_declaration") {
            const mName =
              member.childForFieldName("name")?.text ??
              member.namedChildren.find((c) => c.type === "simple_identifier" || c.type === "identifier")?.text;
            if (!mName || JAVA_KEYWORDS.has(mName)) continue;
            const symId = `${relFile}::${className}.${mName}`;
            symbols.push({
              id: symId,
              name: mName,
              kind: "method",
              parent_class: className,
              file: relFile,
              lines: [nodeStartLine(member), nodeEndLine(member)],
              package_root: pkgRoot,
              exported: true,
            });
            const mBody = member.childForFieldName("body");
            if (mBody) {
              const bodyNodes = walkJavaOrKotlinAstNodes(mBody, isKotlin, relFile, symId, {}, surfaceIdx, edges, 0);
              if (bodyNodes.length > 0) logic[symId] = bodyNodes;
            }
          }
        }
      }
      return;
    }

    const impls: string[] = [];
    if (isKotlin) {
      for (const child of classNode.namedChildren) {
        if (child.type === "delegation_specifier") {
          const base = stripGeneric(child.text.replace(/\(.*$/, ""));
          if (/^[A-Z][A-Za-z0-9_]*$/.test(base)) impls.push(base);
        }
      }
    } else {
      const superNode = classNode.childForFieldName("superclass");
      const ifacesNode = classNode.childForFieldName("interfaces");
      for (const src of [superNode, ifacesNode]) {
        if (!src) continue;
        for (const match of src.text.matchAll(/\b([A-Z][A-Za-z0-9_]*)\b/g)) {
          if (match[1] !== className) impls.push(match[1]!);
        }
      }
    }

    const modifiers = classNode.namedChildren.find((c) => c.type === "modifiers");
    const isPrivate = modifiers ? /\bprivate\b/.test(modifiers.text) : false;

    symbols.push({
      id: `${relFile}::${className}`,
      name: className,
      kind: "class",
      file: relFile,
      lines: [nodeStartLine(classNode), nodeEndLine(classNode)],
      package_root: pkgRoot,
      exported: !isPrivate,
      ...(impls.length > 0 ? { implements: impls } : {}),
    });

    const diFields: Record<string, string> = {};
    // Kotlin primary_constructor / Java record formal_parameters
    const primaryCtor = classNode.namedChildren.find((c) => c.type === "primary_constructor" || c.type === "formal_parameters");
    if (primaryCtor) {
      for (const param of primaryCtor.namedChildren) {
        if (isKotlin && param.type === "class_parameter") {
          const pName = param.namedChildren.find((c) => c.type === "simple_identifier")?.text;
          const pType = param.namedChildren.find((c) => c.type === "user_type" || c.type === "nullable_type")?.text;
          if (pName && pType) diFields[pName] = stripGeneric(pType);
        } else if (!isKotlin && param.type === "formal_parameter") {
          const pType = param.childForFieldName("type")?.text;
          const pName = param.childForFieldName("name")?.text;
          if (pName && pType && /^[A-Z]/.test(pType)) diFields[pName] = stripGeneric(pType);
        }
      }
    }

    const bodyNode =
      classNode.childForFieldName("body") ??
      classNode.namedChildren.find((c) => c.type === "class_body" || c.type === "record_body");
    if (!bodyNode) return;

    // Pass 1: collect field declarations for DI
    for (const member of bodyNode.namedChildren) {
      if (!isKotlin && member.type === "field_declaration") {
        const fType = member.childForFieldName("type")?.text;
        const decl = member.namedChildren.find((c) => c.type === "variable_declarator");
        const fName = decl?.childForFieldName("name")?.text;
        if (fName && fType && /^[A-Z]/.test(fType)) diFields[fName] = stripGeneric(fType);
      } else if (isKotlin && member.type === "property_declaration") {
        const varDecl = member.namedChildren.find((c) => c.type === "variable_declaration");
        const fName = varDecl?.namedChildren.find((c) => c.type === "simple_identifier")?.text;
        const fType = varDecl?.namedChildren.find((c) => c.type === "user_type" || c.type === "nullable_type")?.text;
        if (fName && fType) diFields[fName] = stripGeneric(fType);
      }
    }

    // Pass 2: methods / functions
    for (const member of bodyNode.namedChildren) {
      if (!isKotlin && member.type === "method_declaration") {
        const mName = member.childForFieldName("name")?.text;
        const mBody = member.childForFieldName("body");
        if (!mName || !mBody || JAVA_KEYWORDS.has(mName)) continue;
        const mMods = member.namedChildren.find((c) => c.type === "modifiers");
        const hasTransactional = mMods ? /@Transactional\b/.test(mMods.text) : false;
        const symId = `${relFile}::${className}.${mName}`;
        symbols.push({
          id: symId,
          name: mName,
          kind: "method",
          parent_class: className,
          file: relFile,
          lines: [nodeStartLine(member), nodeEndLine(member)],
          package_root: pkgRoot,
          exported: !(mMods && /\bprivate\b/.test(mMods.text)),
          ...(Object.keys(diFields).length > 0 ? { di_fields: diFields } : {}),
        });
        const bodyNodes = walkJavaOrKotlinAstNodes(mBody, false, relFile, symId, diFields, surfaceIdx, edges, 0);
        if (bodyNodes.length > 0) {
          logic[symId] = hasTransactional
            ? [{ kind: "transaction", line: nodeStartLine(member), then: bodyNodes }]
            : bodyNodes;
        }
      } else if (isKotlin && member.type === "function_declaration") {
        const mName = member.namedChildren.find((c) => c.type === "simple_identifier")?.text;
        const mBody = member.namedChildren.find((c) => c.type === "function_body");
        if (!mName || !mBody || JAVA_KEYWORDS.has(mName)) continue;
        const mMods = member.namedChildren.find((c) => c.type === "modifiers");
        const hasTransactional = mMods ? /@Transactional\b/.test(mMods.text) : false;
        const symId = `${relFile}::${className}.${mName}`;
        symbols.push({
          id: symId,
          name: mName,
          kind: "method",
          parent_class: className,
          file: relFile,
          lines: [nodeStartLine(member), nodeEndLine(member)],
          package_root: pkgRoot,
          exported: !(mMods && /\bprivate\b/.test(mMods.text)),
          ...(Object.keys(diFields).length > 0 ? { di_fields: diFields } : {}),
        });
        // Handles both block bodies `{ ... }` and expression bodies `= repo.save(id)`
        const bodyNodes = walkJavaOrKotlinAstNodes(mBody, true, relFile, symId, diFields, surfaceIdx, edges, 0);
        if (bodyNodes.length > 0) {
          logic[symId] = hasTransactional
            ? [{ kind: "transaction", line: nodeStartLine(member), then: bodyNodes }]
            : bodyNodes;
        }
      } else if (
        member.type === "class_declaration" ||
        member.type === "interface_declaration" ||
        member.type === "record_declaration" ||
        member.type === "object_declaration"
      ) {
        visitClass(member);
      }
    }
  }

  for (const top of tree.rootNode.namedChildren) {
    if (
      top.type === "class_declaration" ||
      top.type === "interface_declaration" ||
      top.type === "record_declaration" ||
      top.type === "object_declaration"
    ) {
      visitClass(top);
    } else if (isKotlin && top.type === "function_declaration") {
      // Top-level Kotlin function
      const fnName = top.namedChildren.find((c) => c.type === "simple_identifier")?.text;
      const fnBody = top.namedChildren.find((c) => c.type === "function_body");
      if (!fnName || !fnBody) continue;
      const symId = `${relFile}::${fnName}`;
      symbols.push({
        id: symId,
        name: fnName,
        kind: "function",
        file: relFile,
        lines: [nodeStartLine(top), nodeEndLine(top)],
        package_root: pkgRoot,
        exported: !/\bprivate\b/.test(top.namedChildren.find((c) => c.type === "modifiers")?.text ?? ""),
      });
      const bodyNodes = walkJavaOrKotlinAstNodes(fnBody, true, relFile, symId, {}, surfaceIdx, edges, 0);
      if (bodyNodes.length > 0) logic[symId] = bodyNodes;
    }
  }

  return { symbols, edges, wrappers, logic };
}

export const javaCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "java-kotlin",
  extensions: new Set([".java", ".kt"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    if (ctx.tree) {
      return extractJavaOrKotlinFromTree(ctx.tree, ctx.relFile, ctx.pkgRoot, ctx.surfaceIdx);
    }
    return extractJavaOrKotlinFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.surfaceIdx);
  },
};
