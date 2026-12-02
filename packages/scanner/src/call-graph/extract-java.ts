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

function isRepoOrDbReceiver(receiver: string, diFields: Record<string, string>): boolean {
  const rLower = receiver.toLowerCase();
  const tLower = (diFields[receiver] ?? "").toLowerCase();
  return (
    /(?:repo|repository|dao|store|jdbc|entitymanager|dsl|db|mapper|template)$/.test(rLower) ||
    /(?:repository|dao|store|jdbctemplate|entitymanager|dslcontext|mapper|mongotemplate)$/.test(tLower)
  );
}

function isMessagingReceiver(receiver: string, diFields: Record<string, string>): boolean {
  const rLower = receiver.toLowerCase();
  const tLower = (diFields[receiver] ?? "").toLowerCase();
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

export const javaCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "java-kotlin",
  extensions: new Set([".java", ".kt"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    return extractJavaOrKotlinFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.surfaceIdx);
  },
};
