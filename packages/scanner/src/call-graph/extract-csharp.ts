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
  findSurfaceOnLine,
  inferMethodFromName,
  normalizeTemplateText,
} from "./shared.js";
import type {
  FileExtractionContext,
  FileExtractionResult,
  FileSurfaceIndex,
  LanguageCallGraphExtractor,
} from "./types.js";

// ── C# Zero-Build Brace-Balanced Symbol, DI & Control-Flow Extractor ────────

function findMatchingBraceLine(lines: readonly string[], startLineIdx: number): number {
  let depth = 0;
  let seenOpen = false;
  for (let i = startLineIdx; i < lines.length; i++) {
    const line = lines[i]!.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/\/\/.*$/, "");
    for (const ch of line) {
      if (ch === "{") {
        depth++;
        seenOpen = true;
      } else if (ch === "}") {
        depth--;
        if (seenOpen && depth <= 0) return i;
      }
    }
  }
  return Math.min(lines.length - 1, startLineIdx);
}

function extractCSharpCallArgs(argStr: string): (string | null)[] {
  const args: (string | null)[] = [];
  let cur = "";
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < argStr.length; i++) {
    const ch = argStr[i]!;
    if (ch === '"' && argStr[i - 1] !== "\\") inStr = !inStr;
    if (!inStr) {
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") depth--;
      else if (ch === "," && depth === 0) {
        args.push(parseCSharpStringArg(cur.trim()));
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) args.push(parseCSharpStringArg(cur.trim()));
  return args;
}

function parseCSharpStringArg(raw: string): string | null {
  const m = raw.match(/^(?:\$@?|@\$?)"([^"]*)"$/);
  if (m?.[1] !== undefined) return normalizeTemplateText(m[1]);
  return null;
}

const CS_BUS_RECEIVER_RX =
  /(?:^|_)(?:bus|servicebus|eventbus|messagebus|eventhub|eventgrid|kafka|rabbitmq|producer|publisher|broker|sender|queue|topic)(?:$|_|\b)|(?:ServiceBus|EventHub|EventGrid|Kafka|RabbitMq|Producer|Publisher|MessageBroker|MessageSender|IBus|IMessageSession)/i;
const CS_MEDIATOR_RECEIVER_RX = /(?:^|_)(?:mediator|mediatr)(?:$|_|\b)|(?:IMediator|ISender)/i;
const CS_DATA_RECEIVER_RX =
  /(?:cache|redis|repo|repository|store|db|database|context|cosmos|mongo|table|collection|blob|storage|secret|keyvault)/i;
const CS_NON_HTTP_CLIENT_RX =
  /(?:servicebus|eventhub|eventgrid|kafka|rabbitmq|redis|blob|queue|table|cosmos|mongo|sql|secret|keyvault|storage|cache|repo|repository|store|db|graph)/i;
const CS_HTTP_CLIENT_RX = /(?:http|rest|api|web|graphql|flurl|refit|client)/i;

function getCsReceiverAndType(callee: string, receiverTypes?: Record<string, string>): { receiver: string; typeName: string } {
  const clean = callee.replace(/\s+/g, "");
  const dot = clean.indexOf(".");
  if (dot < 0) return { receiver: "", typeName: "" };
  const receiver = clean.slice(0, dot);
  const typeName = receiverTypes?.[receiver] ?? "";
  return { receiver, typeName };
}

function isCsHttpCall(callee: string, receiverTypes?: Record<string, string>, argLiterals?: readonly (string | null)[]): boolean {
  const clean = callee.replace(/\s+/g, "");
  if (/(?:^|\.)(?:GetFromJsonAsync|GetStringAsync|PostAsJsonAsync|PutAsJsonAsync)$/i.test(clean)) {
    return true;
  }
  if (/(?:^|\.)ExecuteRequest(?:Async)?$/i.test(clean)) {
    const { receiver, typeName } = getCsReceiverAndType(clean, receiverTypes);
    return /http|requestbuilder/i.test(`${clean} ${receiver} ${typeName}`);
  }
  if (!/(?:^|\.)(?:GetAsync|PostAsync|PutAsync|PatchAsync|DeleteAsync|SendAsync)$/i.test(clean)) {
    return false;
  }
  const { receiver, typeName } = getCsReceiverAndType(clean, receiverTypes);
  const combined = `${receiver} ${typeName}`;
  if (CS_BUS_RECEIVER_RX.test(combined) || CS_MEDIATOR_RECEIVER_RX.test(combined)) return false;
  if (CS_DATA_RECEIVER_RX.test(combined) && !/httpclient/i.test(combined)) return false;
  const firstLit = argLiterals?.find((x) => x !== null);
  if (firstLit && /^(?:https?:\/\/|\/[a-z0-9_.-])/i.test(firstLit.trim())) return true;
  if (!receiver) return false;
  if (CS_NON_HTTP_CLIENT_RX.test(combined) && !/httpclient|graphqlhttpclient|restclient/i.test(combined)) return false;
  return CS_HTTP_CLIENT_RX.test(combined);
}

function isCsPublishCall(callee: string, receiverTypes?: Record<string, string>): boolean {
  const clean = callee.replace(/\s+/g, "");
  if (
    /(?:^|\.)(?:PublishAsync|Publish|PublishEventsAsync|PublishEventAsync|SendEventsAsync|SendEventAsync|SendMessageAsync|SendMessagesAsync|SendMessageBatchAsync|SendMessageBatch|ProduceAsync|ProduceBatchAsync|ProduceBatch|EnqueueAsync)$/i.test(
      clean,
    )
  ) {
    return true;
  }
  if (/(?:^|\.)SendAsync$/i.test(clean)) {
    const { receiver, typeName } = getCsReceiverAndType(clean, receiverTypes);
    const combined = `${receiver} ${typeName}`;
    return CS_BUS_RECEIVER_RX.test(combined) && !CS_MEDIATOR_RECEIVER_RX.test(combined);
  }
  return false;
}

function isCsDbWriteCall(callee: string, receiverTypes?: Record<string, string>): boolean {
  const clean = callee.replace(/\s+/g, "");
  if (/(?:^|\.)(?:SaveChangesAsync|SaveChanges|AddAsync|Update|Remove|ExecuteAsync|ExecuteDeleteAsync|ExecuteUpdateAsync|InsertAsync|UpsertAsync|StringSetAsync|StringSet|HashSetAsync|HashSet|HashDeleteAsync|KeyDeleteAsync|KeyExpireAsync|SetAddAsync|ListRightPushAsync|ListLeftPushAsync|SetStringAsync|CreateItemAsync|ReplaceItemAsync)$/i.test(clean)) {
    return true;
  }
  if (/(?:^|\.)(?:DeleteAsync|SetAsync|PutAsync)$/i.test(clean)) {
    const { receiver, typeName } = getCsReceiverAndType(clean, receiverTypes);
    return CS_DATA_RECEIVER_RX.test(`${receiver} ${typeName}`);
  }
  return false;
}

function isCsDbReadCall(callee: string, receiverTypes?: Record<string, string>): boolean {
  const clean = callee.replace(/\s+/g, "");
  if (/(?:^|\.)(?:FirstOrDefaultAsync|SingleOrDefaultAsync|ToListAsync|FindAsync|QueryAsync|QueryFirstOrDefaultAsync|GetByIdAsync|StringGetAsync|StringGet|HashGetAsync|HashGetAllAsync|HashGet|SetMembersAsync|ListRangeAsync|SortedSetRangeByRankAsync|KeyExistsAsync|GetRecordAsync|ReadItemAsync)$/i.test(clean)) {
    return true;
  }
  if (/(?:^|\.)GetAsync$/i.test(clean)) {
    const { receiver, typeName } = getCsReceiverAndType(clean, receiverTypes);
    return CS_DATA_RECEIVER_RX.test(`${receiver} ${typeName}`);
  }
  return false;
}

const EF_QUERY_OPERATORS = new Set([
  "AsNoTracking", "AsNoTrackingWithIdentityResolution", "AsTracking", "AsQueryable",
  "Include", "ThenInclude", "Where", "Select", "OrderBy", "OrderByDescending",
  "ThenBy", "ThenByDescending", "Skip", "Take", "Distinct", "TagWith",
  "IgnoreQueryFilters", "AsSplitQuery", "AsSingleQuery",
]);
const EF_TERMINAL_RX = /^(Find|Any|All|Count|LongCount|First|FirstOrDefault|Single|SingleOrDefault|ToList|ToArray|ExecuteDelete|ExecuteUpdate)(?:Async)?$/;

function efQuerySource(fn: Parser.SyntaxNode | null | undefined): { receiver: string; set: string; method: string } | undefined {
  if (fn?.type !== "member_access_expression") return undefined;
  const method = fn.childForFieldName("name")?.text;
  if (!method || !EF_TERMINAL_RX.test(method)) return undefined;
  let source = fn.childForFieldName("expression");
  while (source?.type === "invocation_expression") {
    const operation = source.childForFieldName("function");
    const name = operation?.childForFieldName("name")?.text;
    if (operation?.type !== "member_access_expression" || !name || !EF_QUERY_OPERATORS.has(name)) return undefined;
    source = operation.childForFieldName("expression");
  }
  const match = /^(?:this\s*\.\s*)?([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)$/.exec(source?.text ?? "");
  return match ? { receiver: match[1]!, set: match[2]!, method } : undefined;
}

function csCalleeText(fn: Parser.SyntaxNode | null | undefined): string {
  if (!fn) return "";
  const name = fn.type === "generic_name" ? fn : fn.childForFieldName("name");
  if (name?.type !== "generic_name") return fn.text;
  const identifier = name.namedChildren.find((child) => child.type === "identifier");
  return identifier ? `${fn.text.slice(0, -name.text.length)}${identifier.text}` : fn.text;
}

/**
 * Extract C# 12 primary constructor parameters directly from raw source lines.
 * Required because `normalizeCSharpForTreeSitter` strips primary constructor
 * parameter lists before tree-sitter parses (to keep older grammars error-free).
 */
function extractPrimaryCtorDiFields(
  rawLines: readonly string[],
  className: string,
  startLine1Based: number,
): Record<string, string> {
  const out: Record<string, string> = {};
  const startIdx = Math.max(0, startLine1Based - 1);
  const snippet = rawLines.slice(startIdx, Math.min(rawLines.length, startIdx + 25)).join("\n");
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headerRx = new RegExp(`\\b(?:class|record|struct)\\s+${escaped}(?:<[^>]+>)?\\s*\\(`);
  const m = headerRx.exec(snippet);
  if (!m) return out;

  // Walk balanced parentheses from the opening '('
  let idx = m.index + m[0].length;
  let depth = 1;
  while (idx < snippet.length && depth > 0) {
    const ch = snippet[idx]!;
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    idx++;
  }
  if (depth !== 0) return out;
  const paramBody = snippet.slice(m.index + m[0].length, idx - 1);

  // Split top-level commas (respecting generics <...> and nested attributes [...])
  const parts: string[] = [];
  let angle = 0;
  let bracket = 0;
  let paren = 0;
  let cur = "";
  for (const ch of paramBody) {
    if (ch === "<") angle++;
    else if (ch === ">") angle = Math.max(0, angle - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "," && angle === 0 && bracket === 0 && paren === 0) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);

  for (const rawPart of parts) {
    // Strip leading attributes like [FromKeyedServices("x")], comments, and default values
    const cleaned = rawPart
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\[[^\]]*\]/g, "")
      .replace(/=[\s\S]*$/, "")
      .trim();
    const pm = cleaned.match(/^(?:(?:in|out|ref|params|scoped)\s+)*([A-Za-z_][A-Za-z0-9_.<>?,\s]*?)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
    if (pm?.[1] && pm[2]) {
      out[pm[2]] = stripCsType(pm[1].trim());
    }
  }
  return out;
}

function extractCSharpFile(
  relFile: string,
  content: string,
  pkgRoot: string,
  surfaceIdx: FileSurfaceIndex,
): {
  symbols: CallGraphSymbol[];
  edges: CallGraphEdge[];
  wrappers: HttpWrapperDef[];
  logic: Record<string, CallGraphLogicNode[]>;
} {
  const lines = content.split("\n");
  const symbols: CallGraphSymbol[] = [];
  const edges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logic: Record<string, CallGraphLogicNode[]> = {};

  interface CsClassCtx {
    name: string;
    endIdx: number;
    diFields: Record<string, string>;
  }
  const classStack: CsClassCtx[] = [];

  for (let i = 0; i < lines.length; i++) {
    while (classStack.length > 0 && i > classStack[classStack.length - 1]!.endIdx) {
      classStack.pop();
    }
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

    // Interface declaration
    const ifaceM = trimmed.match(/^(?:public|internal|private|protected)?\s*(?:partial\s+)?interface\s+([A-Za-z_][A-Za-z0-9_]*)/);
    if (ifaceM?.[1]) {
      const endIdx = findMatchingBraceLine(lines, i);
      symbols.push({
        id: `${relFile}::${ifaceM[1]}`,
        name: ifaceM[1],
        kind: "interface",
        file: relFile,
        package_root: pkgRoot,
        lines: [i + 1, endIdx + 1],
        exported: trimmed.startsWith("public"),
      });
      continue;
    }

    // Class / record declaration (including C# 12 primary constructor params and `: IFoo, IBar`)
    const classM = trimmed.match(
      /^(?:(?:public|internal|private|protected)\s+)?(?:(?:sealed|abstract|static|partial)\s+)*(?:class|record)\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]+>)?(?:\(([^)]*)\))?(?:\s*:\s*([^{]+))?/,
    );
    if (classM?.[1]) {
      const className = classM[1];
      const endIdx = findMatchingBraceLine(lines, i);
      const impls = classM[3]
        ? classM[3]
            .split(",")
            .map((s) => s.trim().replace(/<.*>$/, "").replace(/\(.*$/, "").trim())
            .filter((s) => /^[A-Z][A-Za-z0-9_]*$/.test(s))
        : [];
      const diFields: Record<string, string> = {};

      // Primary constructor DI params
      if (classM[2]) {
        for (const param of classM[2].split(",")) {
          const pm = param.trim().match(/([A-Za-z_][A-Za-z0-9_<>?]*)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
          if (pm?.[1] && pm[2]) diFields[pm[2]] = pm[1].replace(/<.*>$/, "").replace(/\?$/, "");
        }
      }

      // Scan class body for `private readonly IFoo _foo;` fields and constructor params
      for (let j = i + 1; j <= endIdx; j++) {
        const fl = lines[j]!.trim();
        const fieldM = fl.match(/^(?:private|protected|internal)\s+(?:readonly\s+)?([A-Za-z_][A-Za-z0-9_<>?]*)\s+(_?[A-Za-z][A-Za-z0-9_]*)\s*[;=]/);
        if (fieldM?.[1] && fieldM[2]) {
          diFields[fieldM[2]] = fieldM[1].replace(/<.*>$/, "").replace(/\?$/, "");
        }
      }

      symbols.push({
        id: `${relFile}::${className}`,
        name: className,
        kind: "class",
        file: relFile,
        package_root: pkgRoot,
        lines: [i + 1, endIdx + 1],
        ...(impls.length > 0 ? { implements: impls } : {}),
        ...(Object.keys(diFields).length > 0 ? { di_fields: diFields } : {}),
        exported: trimmed.startsWith("public"),
      });
      classStack.push({ name: className, endIdx, diFields });
      continue;
    }

    // Method declaration inside a class
    if (classStack.length > 0 && trimmed.includes("(")) {
      const ctx = classStack[classStack.length - 1]!;
      const methodM = trimmed.match(
        /^(?:public|private|protected|internal)\s+(?:(?:static|virtual|override|async|sealed|new|partial)\s+)*([A-Za-z_][A-Za-z0-9_<>,?\[\]]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(([^)]*)\)/,
      );
      if (
        methodM?.[2] &&
        methodM[2] !== ctx.name &&
        !["if", "for", "foreach", "while", "switch", "catch", "using", "lock"].includes(methodM[2])
      ) {
        const methodName = methodM[2];
        const paramsRaw = methodM[3] ?? "";
        const paramNames = paramsRaw
          .split(",")
          .map((p) => {
            const pm = p.trim().match(/([A-Za-z_][A-Za-z0-9_]*)(?:\s*=\s*[^,]+)?$/);
            return pm?.[1] ?? "";
          })
          .filter(Boolean);

        // Confirm it has a brace body on this line or the next few lines
        let openLine = -1;
        for (let k = i; k <= Math.min(i + 4, ctx.endIdx); k++) {
          if (lines[k]!.includes("{")) {
            openLine = k;
            break;
          }
          if (lines[k]!.trim().endsWith(";")) break;
        }
        if (openLine < 0) continue;

        const endIdx = findMatchingBraceLine(lines, openLine);
        const symId = `${relFile}::${ctx.name}.${methodName}`;
        symbols.push({
          id: symId,
          name: methodName,
          kind: "method",
          file: relFile,
          package_root: pkgRoot,
          lines: [i + 1, endIdx + 1],
          parent_class: ctx.name,
          ...(Object.keys(ctx.diFields).length > 0 ? { di_fields: ctx.diFields } : {}),
          exported: trimmed.startsWith("public"),
        });

        let detectedWrapper: { index: number; methodHint?: string } | undefined;

        const parseCsBlock = (startIdx: number, stopIdx: number): CallGraphLogicNode[] => {
          const out: CallGraphLogicNode[] = [];
          for (let l = startIdx; l <= stopIdx; l++) {
            const rawLine = lines[l]!;
            const t = rawLine.trim();
            if (!t || t.startsWith("//") || t.startsWith("*")) continue;
            const lineNum = l + 1;

            // if (...) { ... } [else { ... }]
            const ifM = t.match(/^if\s*\((.+)\)\s*\{?$/);
            if (ifM?.[1]) {
              const blockEnd = t.includes("{") || lines[l + 1]?.trim().startsWith("{")
                ? findMatchingBraceLine(lines, t.includes("{") ? l : l + 1)
                : l + 1;
              const thenNodes = parseCsBlock(l + 1, blockEnd);
              let elseNodes: CallGraphLogicNode[] = [];
              let jumpTo = blockEnd;
              const nextTrim = lines[blockEnd + 1]?.trim() ?? "";
              if (nextTrim.startsWith("else")) {
                const elseEnd = findMatchingBraceLine(lines, blockEnd + 1);
                elseNodes = parseCsBlock(blockEnd + 2, elseEnd);
                jumpTo = elseEnd;
              }
              if (thenNodes.length > 0 || elseNodes.length > 0) {
                out.push({
                  kind: "if",
                  line: lineNum,
                  end_line: jumpTo + 1,
                  condition: ifM[1].slice(0, 120),
                  ...(thenNodes.length > 0 ? { then: thenNodes } : {}),
                  ...(elseNodes.length > 0 ? { else: elseNodes } : {}),
                });
              }
              l = jumpTo;
              continue;
            }

            // try { ... } catch { ... }
            if (/^try\b/.test(t)) {
              const tryEnd = findMatchingBraceLine(lines, l);
              const tryNodes = parseCsBlock(l + 1, tryEnd);
              let catchNodes: CallGraphLogicNode[] = [];
              let jumpTo = tryEnd;
              if (lines[tryEnd + 1]?.trim().startsWith("catch")) {
                const catchEnd = findMatchingBraceLine(lines, tryEnd + 1);
                catchNodes = parseCsBlock(tryEnd + 2, catchEnd);
                jumpTo = catchEnd;
              }
              if (tryNodes.length > 0 || catchNodes.length > 0) {
                out.push({
                  kind: "try",
                  line: lineNum,
                  end_line: jumpTo + 1,
                  ...(tryNodes.length > 0 ? { then: tryNodes } : {}),
                  ...(catchNodes.length > 0 ? { else: catchNodes } : {}),
                });
              }
              l = jumpTo;
              continue;
            }

            // foreach / for
            const loopM = t.match(/^(?:foreach|for)\s*\((.+)\)/);
            if (loopM?.[1] && (t.includes("{") || lines[l + 1]?.trim().startsWith("{"))) {
              const loopEnd = findMatchingBraceLine(lines, t.includes("{") ? l : l + 1);
              const bodyNodes = parseCsBlock(l + 1, loopEnd);
              if (bodyNodes.length > 0) {
                out.push({ kind: "each", line: lineNum, end_line: loopEnd + 1, condition: loopM[1].slice(0, 80), then: bodyNodes });
              }
              l = loopEnd;
              continue;
            }

            // TransactionScope / BeginTransaction
            if (/\b(?:TransactionScope|BeginTransaction(?:Async)?)\b/.test(t)) {
              out.push({ kind: "transaction", line: lineNum });
            }

            // Task.WhenAll
            if (/\bTask\.WhenAll\s*\(/.test(t)) {
              out.push({ kind: "parallel", line: lineNum });
            }

            // throw
            const throwM = t.match(/^throw\s+(.+?);?$/);
            if (throwM?.[1]) {
              out.push({ kind: "throw", line: lineNum, condition: throwM[1].slice(0, 120) });
              continue;
            }

            // HTTP return status helpers (NotFound(), BadRequest(), StatusCode(404), Ok())
            const retStatus = t.match(/^return\s+(NotFound|BadRequest|Unauthorized|Forbid|Conflict|NoContent|Created|Ok|StatusCode)\s*\(([^)]*)\)/);
            if (retStatus?.[1]) {
              const statusMap: Record<string, string> = {
                Ok: "200",
                Created: "201",
                NoContent: "204",
                BadRequest: "400",
                Unauthorized: "401",
                Forbid: "403",
                NotFound: "404",
                Conflict: "409",
              };
              const code =
                retStatus[1] === "StatusCode"
                  ? retStatus[2]?.match(/\d{3}/)?.[0] ?? "500"
                  : statusMap[retStatus[1]] ?? "200";
              out.push({ kind: "return", line: lineNum, target: code });
            }

            // Method invocations: `_foo.BarAsync(args)` or `Helper(args)`
            const callRx = /\b([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\s*\(([^;]*?)\)/g;
            let cm: RegExpExecArray | null;
            while ((cm = callRx.exec(t)) !== null) {
              const callee = cm[1]!;
              if (
                ["if", "for", "foreach", "while", "switch", "catch", "using", "return", "throw", "new", "typeof", "nameof", "Task.WhenAll"].includes(
                  callee,
                )
              ) {
                continue;
              }
              const argsStr = cm[2] ?? "";
              const argLiterals = extractCSharpCallArgs(argsStr);

              // Detect HTTP wrapper method
              if (isCsHttpCall(callee, ctx.diFields, argLiterals) && paramNames.length > 0 && !detectedWrapper) {
                const matchedIdx = paramNames.findIndex((pn) =>
                  new RegExp(`\\b${pn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(argsStr),
                );
                if (matchedIdx >= 0) {
                  detectedWrapper = {
                    index: matchedIdx,
                    methodHint: inferMethodFromName(callee) ?? inferMethodFromName(methodName),
                  };
                }
              }

              edges.push({
                from_symbol: symId,
                to_name: callee,
                file: relFile,
                line: lineNum,
                ...(argLiterals.some((x) => x !== null) ? { arg_literals: argLiterals } : {}),
              });

              const scannedOutbound = findSurfaceOnLine(surfaceIdx, relFile, lineNum, ["outbound_call"]);
              const scannedTopic = findSurfaceOnLine(surfaceIdx, relFile, lineNum, ["topic"]);
              if (scannedOutbound || isCsHttpCall(callee, ctx.diFields, argLiterals)) {
                const lit = argLiterals.find((x) => x !== null);
                const parsed = lit ? extractHttpPathFromLiteral(lit) : null;
                const method =
                  (typeof scannedOutbound?.details?.method === "string" ? scannedOutbound.details.method : undefined) ??
                  inferMethodFromName(callee) ??
                  "ANY";
                const targetPath =
                  (typeof scannedOutbound?.details?.path === "string" ? scannedOutbound.details.path : undefined) ??
                  parsed?.path;
                out.push({
                  kind: "http_call",
                  line: lineNum,
                  ...(targetPath ? { target: `${method} ${targetPath}` } : { target: callee }),
                  ...(scannedOutbound ? { surface_id: scannedOutbound.surface_id } : {}),
                });
              } else if (scannedTopic || isCsPublishCall(callee, ctx.diFields)) {
                const chan =
                  (typeof scannedTopic?.details?.channel === "string" ? scannedTopic.details.channel : undefined) ??
                  argLiterals.find((x) => x !== null) ??
                  callee;
                out.push({
                  kind: "publish",
                  line: lineNum,
                  target: chan,
                  ...(scannedTopic ? { surface_id: scannedTopic.surface_id } : {}),
                });
              } else if (isCsDbWriteCall(callee, ctx.diFields)) {
                out.push({ kind: "db_write", line: lineNum, target: callee });
              } else if (isCsDbReadCall(callee, ctx.diFields)) {
                out.push({ kind: "db_read", line: lineNum, target: callee });
              } else {
                out.push({ kind: "call", line: lineNum, target: callee });
              }
            }
          }
          return out;
        };

        const bodyNodes = parseCsBlock(openLine + 1, endIdx - 1);
        if (bodyNodes.length > 0) logic[symId] = bodyNodes;
        if (detectedWrapper) {
          wrappers.push({
            symbol_id: symId,
            name: methodName,
            file: relFile,
            url_param_index: detectedWrapper.index,
            ...(detectedWrapper.methodHint ? { method_hint: detectedWrapper.methodHint } : {}),
          });
        }
        i = endIdx;
      }
    }
  }

  return { symbols, edges, wrappers, logic };
}

const CS_STATUS_MAP: Record<string, string> = {
  Ok: "200",
  File: "200",
  PhysicalFile: "200",
  VirtualFile: "200",
  Content: "200",
  Json: "200",
  Created: "201",
  CreatedAtAction: "201",
  CreatedAtRoute: "201",
  Accepted: "202",
  AcceptedAtAction: "202",
  NoContent: "204",
  Redirect: "302",
  LocalRedirect: "302",
  BadRequest: "400",
  ValidationProblem: "400",
  Unauthorized: "401",
  Challenge: "401",
  Forbid: "403",
  NotFound: "404",
  Conflict: "409",
  UnprocessableEntity: "422",
  Problem: "500",
};

const CS_DI_REG_METHODS = new Set([
  "AddScoped", "AddSingleton", "AddTransient",
  "TryAddScoped", "TryAddSingleton", "TryAddTransient",
]);

function stripCsType(raw: string): string {
  return raw.replace(/<.*$/, "").replace(/\?$/, "").trim();
}

function extractCsAstStringArgs(argList: Parser.SyntaxNode | null | undefined): (string | null)[] {
  if (!argList) return [];
  const out: (string | null)[] = [];
  for (const arg of argList.namedChildren) {
    const val = arg.type === "argument" ? (arg.namedChildren[arg.namedChildCount - 1] ?? arg) : arg;
    if (
      val.type === "string_literal" ||
      val.type === "verbatim_string_literal" ||
      val.type === "interpolated_string_expression"
    ) {
      out.push(normalizeTemplateText(unquoteAstString(val.text)));
    } else {
      out.push(null);
    }
  }
  return out;
}

function collectCSharpDiRegistrations(
  root: Parser.SyntaxNode,
  diRegistrations: Map<string, string[]>,
): void {
  const stack: Parser.SyntaxNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "invocation_expression") {
      const fn = node.childForFieldName("function") ?? node.namedChildren[0];
      // Look for `services.AddScoped<IFoo, Foo>()` -> member_access_expression -> generic_name
      const genericNode =
        fn?.type === "member_access_expression"
          ? fn.namedChildren.find((c) => c.type === "generic_name")
          : fn?.type === "generic_name"
            ? fn
            : undefined;
      if (genericNode) {
        const regName = genericNode.namedChildren.find((c) => c.type === "identifier")?.text;
        const typeArgList = genericNode.namedChildren.find((c) => c.type === "type_argument_list");
        if (regName && CS_DI_REG_METHODS.has(regName) && typeArgList && typeArgList.namedChildCount >= 2) {
          const iface = stripCsType(typeArgList.namedChild(0)!.text);
          const impl = stripCsType(typeArgList.namedChild(1)!.text);
          if (/^[A-Z]/.test(iface) && /^[A-Z]/.test(impl)) {
            const list = diRegistrations.get(iface) ?? [];
            if (!list.includes(impl)) list.push(impl);
            diRegistrations.set(iface, list);
          }
        }
      }
    }
    for (let i = node.namedChildCount - 1; i >= 0; i--) {
      stack.push(node.namedChild(i)!);
    }
  }
}

function extractCSharpFromTree(
  tree: Parser.Tree,
  rawContent: string,
  relFile: string,
  pkgRoot: string,
  surfaceIdx: FileSurfaceIndex,
): FileExtractionResult {
  const rawLines = rawContent.split("\n");
  const symbols: CallGraphSymbol[] = [];
  const edges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logic: Record<string, CallGraphLogicNode[]> = {};
  const diRegistrations = new Map<string, string[]>();

  collectCSharpDiRegistrations(tree.rootNode, diRegistrations);
  let receiverTypes: Record<string, string> = {};

  function walkCsMethodNodes(
    node: Parser.SyntaxNode,
    symId: string,
    methodName: string,
    paramNames: readonly string[],
    wrapperState: { detected?: { index: number; methodHint?: string } },
    depth: number,
  ): CallGraphLogicNode[] {
    if (depth > 12) return [];
    const out: CallGraphLogicNode[] = [];

    for (const child of node.namedChildren) {
      const t = child.type;
      const lineNum = nodeStartLine(child);

      if (t === "if_statement") {
        const cond = child.childForFieldName("condition");
        const consequence = child.childForFieldName("consequence");
        const alternative = child.childForFieldName("alternative");
        const thenNodes = consequence
          ? walkCsMethodNodes(consequence, symId, methodName, paramNames, wrapperState, depth + 1)
          : [];
        const elseNodes = alternative
          ? walkCsMethodNodes(alternative, symId, methodName, paramNames, wrapperState, depth + 1)
          : [];
        if (thenNodes.length > 0 || elseNodes.length > 0) {
          out.push({
            kind: "if",
            line: lineNum,
            end_line: nodeEndLine(child),
            condition: (cond?.text ?? "condition").replace(/\s+/g, " ").slice(0, 120),
            ...(thenNodes.length > 0 ? { then: thenNodes } : {}),
            ...(elseNodes.length > 0 ? { else: elseNodes } : {}),
          });
        }
        continue;
      }

      if (t === "try_statement") {
        const tryBody = child.childForFieldName("body");
        const tryNodes = tryBody
          ? walkCsMethodNodes(tryBody, symId, methodName, paramNames, wrapperState, depth + 1)
          : [];
        const catchNodes: CallGraphLogicNode[] = [];
        const catchTypes: string[] = [];
        for (const sub of child.namedChildren) {
          if (sub.type === "catch_clause") {
            const decl = sub.namedChildren.find((c) => c.type === "catch_declaration");
            if (decl) {
              const m = decl.text.match(/\b([A-Z][A-Za-z0-9_]*Exception|[A-Z][A-Za-z0-9_]*)\b/);
              if (m) catchTypes.push(m[1]!);
            }
            const subBody = sub.childForFieldName("body") ?? sub.namedChildren.find((c) => c.type === "block");
            if (subBody) {
              catchNodes.push(...walkCsMethodNodes(subBody, symId, methodName, paramNames, wrapperState, depth + 1));
            }
          }
        }
        if (tryNodes.length > 0 || catchNodes.length > 0) {
          out.push({
            kind: "try",
            line: lineNum,
            end_line: nodeEndLine(child),
            ...(catchTypes.length > 0 ? { condition: `catch(${catchTypes.join(" | ")})` } : {}),
            ...(tryNodes.length > 0 ? { then: tryNodes } : {}),
            ...(catchNodes.length > 0 ? { else: catchNodes } : {}),
          });
        }
        continue;
      }

      if (t === "for_statement" || t === "for_each_statement" || t === "foreach_statement" || t === "while_statement") {
        const body = child.childForFieldName("body");
        const cond = child.childForFieldName("right") ?? child.childForFieldName("condition");
        const bodyNodes = body
          ? walkCsMethodNodes(body, symId, methodName, paramNames, wrapperState, depth + 1)
          : [];
        if (bodyNodes.length > 0) {
          out.push({
            kind: "each",
            line: lineNum,
            end_line: nodeEndLine(child),
            condition: (cond?.text ?? "loop").replace(/\s+/g, " ").slice(0, 80),
            then: bodyNodes,
          });
        }
        continue;
      }

      if (t === "throw_statement") {
        const trimmedThrow = child.text.trim();
        // Skip bare C# re-throws (`throw;`) inside catch blocks to avoid noisy "Throw throw" steps.
        if (/^throw\s*;?$/.test(trimmedThrow)) continue;
        out.push({
          kind: "throw",
          line: lineNum,
          condition: trimmedThrow.replace(/^throw\s+/, "").replace(/;$/, "").slice(0, 120),
        });
        continue;
      }

      if (t === "return_statement") {
        const retM = child.text.match(
          /^return\s+(?:(?:Results|TypedResults)\.)?(NotFound|BadRequest|ValidationProblem|Unauthorized|Challenge|Forbid|Conflict|UnprocessableEntity|NoContent|Created|CreatedAtAction|CreatedAtRoute|Accepted|AcceptedAtAction|Ok|File|PhysicalFile|VirtualFile|Content|Json|Redirect|LocalRedirect|Problem|StatusCode)\s*\(([^)]*)\)/,
        );
        if (retM?.[1]) {
          const code =
            retM[1] === "StatusCode"
              ? retM[2]?.match(/\d{3}/)?.[0] ?? "500"
              : CS_STATUS_MAP[retM[1]] ?? "200";
          out.push({ kind: "return", line: lineNum, target: code });
        }
        // Still descend into return expression so `return _repo.Find(id);` records the call!
      }

      if (t === "object_creation_expression" && /\bTransactionScope\b/.test(child.text)) {
        out.push({ kind: "transaction", line: lineNum });
      }

      if (t === "invocation_expression") {
        const fnNode = child.childForFieldName("function") ?? child.namedChildren[0];
        const argsNode = child.childForFieldName("arguments") ?? child.namedChildren.find((c) => c.type === "argument_list");
        const rawCallee = csCalleeText(fnNode);
        const callee = rawCallee.replace(/^this\./, "");

        if (callee === "Task.WhenAll") {
          out.push({ kind: "parallel", line: lineNum });
        } else if (/\bBeginTransaction(?:Async)?$/.test(callee)) {
          out.push({ kind: "transaction", line: lineNum });
        }

        if (callee && !["Task.WhenAll", "nameof", "typeof"].includes(callee)) {
          const cleanCallee = callee.replace(/\s*\n\s*/g, "");
          const argLiterals = extractCsAstStringArgs(argsNode);
          const argsText = argsNode?.text ?? "";

          // HTTP wrapper detection
          if (isCsHttpCall(cleanCallee, receiverTypes, argLiterals) && paramNames.length > 0 && !wrapperState.detected) {
            const matchedIdx = paramNames.findIndex((pn) =>
              new RegExp(`\\b${pn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(argsText),
            );
            if (matchedIdx >= 0) {
              wrapperState.detected = {
                index: matchedIdx,
                methodHint: inferMethodFromName(cleanCallee) ?? inferMethodFromName(methodName),
              };
            }
          }

          edges.push({
            from_symbol: symId,
            to_name: cleanCallee,
            file: relFile,
            line: lineNum,
            ...(argLiterals.some((x) => x !== null) ? { arg_literals: argLiterals } : {}),
          });

          const scannedOutbound = findSurfaceOnLine(surfaceIdx, relFile, lineNum, ["outbound_call"]);
          const scannedTopic = findSurfaceOnLine(surfaceIdx, relFile, lineNum, ["topic"]);

          const efCall = efQuerySource(fnNode);
          const efSet = efCall && surfaceIdx.efSets?.get(JSON.stringify([pkgRoot, receiverTypes[efCall.receiver], efCall.set]));
          const dbTarget = efCall && fnNode?.childForFieldName("expression")?.type === "invocation_expression"
            ? `${cleanCallee}${argsNode?.text ?? ""}`
            : cleanCallee;
          if (efCall && efSet) {
            out.push({ kind: efCall.method.startsWith("Execute") ? "db_write" : "db_read", line: lineNum,
              target: dbTarget, surface_id: efSet.surface_id });
          }
          // Static SQL literal extraction (Dapper / ADO.NET / EF FromSqlRaw)
          let emittedSql = false;
          for (const lit of argLiterals) {
            if (!lit) continue;
            for (const ref of extractSqlTableRefs(lit)) {
              out.push({ kind: ref.op, line: lineNum, target: ref.table });
              emittedSql = true;
            }
          }

          if (scannedOutbound || isCsHttpCall(cleanCallee, receiverTypes, argLiterals)) {
            const lit = argLiterals.find((x) => x !== null);
            const parsed = lit ? extractHttpPathFromLiteral(lit) : null;
            const method =
              (typeof scannedOutbound?.details?.method === "string" ? scannedOutbound.details.method : undefined) ??
              inferMethodFromName(cleanCallee) ??
              "ANY";
            const targetPath =
              (typeof scannedOutbound?.details?.path === "string" ? scannedOutbound.details.path : undefined) ??
              parsed?.path;
            out.push({
              kind: "http_call",
              line: lineNum,
              ...(targetPath ? { target: `${method} ${targetPath}` } : { target: cleanCallee }),
              ...(scannedOutbound ? { surface_id: scannedOutbound.surface_id } : {}),
            });
          } else if (scannedTopic || isCsPublishCall(cleanCallee, receiverTypes)) {
            const chan =
              (typeof scannedTopic?.details?.channel === "string" ? scannedTopic.details.channel : undefined) ??
              argLiterals.find((x) => x !== null) ??
              cleanCallee;
            out.push({
              kind: "publish",
              line: lineNum,
              target: chan,
              ...(scannedTopic ? { surface_id: scannedTopic.surface_id } : {}),
            });
          } else if (!efSet && !emittedSql && isCsDbWriteCall(cleanCallee, receiverTypes)) {
            out.push({ kind: "db_write", line: lineNum, target: dbTarget });
          } else if (!efSet && !emittedSql && isCsDbReadCall(cleanCallee, receiverTypes)) {
            out.push({ kind: "db_read", line: lineNum, target: dbTarget });
          } else if (!efSet && !emittedSql) {
            out.push({ kind: "call", line: lineNum, target: cleanCallee });
          }
        }

        if (argsNode) {
          const argLogic = walkCsMethodNodes(argsNode, symId, methodName, paramNames, wrapperState, depth + 1);
          out.push(...argLogic);
          if (
            argLogic.length === 0 &&
            /(?:^|\.)(?:MapGet|MapPost|MapPut|MapDelete|MapPatch|MapMethods|MapHealthChecks)$/.test(callee)
          ) {
            out.push({ kind: "return", line: lineNum, target: "200" });
          }
        }
        // Expression-bodied / switch-arm HTTP result helpers (e.g. `=> Ok(...)`, `_ => BadRequest(...)`)
        const bareCallee = callee.replace(/^(?:Results|TypedResults)\./, "");
        if (CS_STATUS_MAP[bareCallee]) {
          out.push({ kind: "return", line: lineNum, target: CS_STATUS_MAP[bareCallee]! });
        }
        continue;
      }

      if (t === "class_declaration" || t === "record_declaration" || t === "interface_declaration") continue;

      if (child.namedChildCount > 0) {
        out.push(...walkCsMethodNodes(child, symId, methodName, paramNames, wrapperState, depth + 1));
      }
    }
    return out;
  }

  function visitContainer(node: Parser.SyntaxNode): void {
    for (const child of node.namedChildren) {
      if (child.type === "namespace_declaration" || child.type === "file_scoped_namespace_declaration" || child.type === "declaration_list") {
        visitContainer(child);
        continue;
      }

      if (child.type === "interface_declaration") {
        const name = child.childForFieldName("name")?.text;
        if (!name) continue;
        const isPublic = child.namedChildren.some((c) => c.type === "modifier" && c.text === "public");
        symbols.push({
          id: `${relFile}::${name}`,
          name,
          kind: "interface",
          file: relFile,
          package_root: pkgRoot,
          lines: [nodeStartLine(child), nodeEndLine(child)],
          exported: isPublic,
        });
        continue;
      }

      if (child.type === "class_declaration" || child.type === "record_declaration") {
        const className = child.childForFieldName("name")?.text;
        if (!className) continue;
        const isPublic = child.namedChildren.some((c) => c.type === "modifier" && c.text === "public");

        const baseList = child.namedChildren.find((c) => c.type === "base_list");
        const impls = baseList
          ? baseList.namedChildren
              .map((c) => stripCsType(c.text.replace(/\(.*$/, "")))
              .filter((s) => /^[A-Z][A-Za-z0-9_]*$/.test(s))
          : [];

        const diFields: Record<string, string> = {};
        // Primary constructor parameters (C# 12 classes / records)
        const primaryParams = child.namedChildren.find((c) => c.type === "parameter_list");
        if (primaryParams) {
          for (const p of primaryParams.namedChildren) {
            if (p.type !== "parameter") continue;
            const pType = p.childForFieldName("type")?.text;
            const pName = p.childForFieldName("name")?.text;
            if (pType && pName) diFields[pName] = stripCsType(pType);
          }
        }
        // Fallback: `normalizeCSharpForTreeSitter` strips C# 12 primary constructor params
        // before parsing, so recover them from the raw source lines.
        if (Object.keys(diFields).length === 0) {
          Object.assign(diFields, extractPrimaryCtorDiFields(rawLines, className, nodeStartLine(child)));
        }

        const declList = child.childForFieldName("body") ?? child.namedChildren.find((c) => c.type === "declaration_list");
        if (declList) {
          for (const member of declList.namedChildren) {
            if (member.type === "field_declaration") {
              const varDecl = member.namedChildren.find((c) => c.type === "variable_declaration");
              const fType = varDecl?.childForFieldName("type")?.text ?? varDecl?.namedChildren[0]?.text;
              for (const vd of varDecl?.namedChildren.filter((c) => c.type === "variable_declarator") ?? []) {
                const fName = vd.childForFieldName("name")?.text ?? vd.namedChildren[0]?.text;
                if (fType && fName) diFields[fName] = stripCsType(fType);
              }
            }
          }
        }

        symbols.push({
          id: `${relFile}::${className}`,
          name: className,
          kind: "class",
          file: relFile,
          package_root: pkgRoot,
          lines: [nodeStartLine(child), nodeEndLine(child)],
          ...(impls.length > 0 ? { implements: impls } : {}),
          ...(Object.keys(diFields).length > 0 ? { di_fields: diFields } : {}),
          exported: isPublic,
        });

        if (declList) {
          for (const member of declList.namedChildren) {
            if (member.type === "method_declaration") {
              const methodName = member.childForFieldName("name")?.text;
              const body =
                member.childForFieldName("body") ??
                member.namedChildren.find((c) => c.type === "block" || c.type === "arrow_expression_clause");
              if (!methodName || !body) continue;

              const paramsNode = member.childForFieldName("parameters") ?? member.namedChildren.find((c) => c.type === "parameter_list");
              const paramNames = (paramsNode?.namedChildren ?? [])
                .filter((p) => p.type === "parameter")
                .map((p) => p.childForFieldName("name")?.text ?? "")
                .filter(Boolean);

              const mPublic = member.namedChildren.some((c) => c.type === "modifier" && c.text === "public");
              const symId = `${relFile}::${className}.${methodName}`;

              const wrapperState: { detected?: { index: number; methodHint?: string } } = {};
              const methodDiFields: Record<string, string> = { ...diFields };
              receiverTypes = { ...diFields };
              for (const param of paramsNode?.namedChildren ?? []) {
                const name = param.childForFieldName("name")?.text;
                const rawType = param.childForFieldName("type")?.text;
                if (name && rawType) {
                  const clean = stripCsType(rawType);
                  receiverTypes[name] = clean;
                  if (/^[A-Z]/.test(clean)) methodDiFields[name] = clean;
                }
              }
              for (const local of body.descendantsOfType(["variable_declarator"])) {
                const name = local.childForFieldName("name")?.text ?? local.namedChildren[0]?.text;
                if (!name) continue;
                const initText = local.text;
                const diMatch = initText.match(/\bGet(?:Required)?Service<\s*([A-Za-z_][A-Za-z0-9_]*)\s*>\s*\(/);
                const newMatch = initText.match(/=\s*new\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]+>)?\s*\(/);
                const inferred = diMatch?.[1] ?? newMatch?.[1];
                if (inferred) {
                  receiverTypes[name] = inferred;
                  methodDiFields[name] = inferred;
                } else {
                  delete receiverTypes[name];
                }
              }

              symbols.push({
                id: symId,
                name: methodName,
                kind: "method",
                file: relFile,
                package_root: pkgRoot,
                lines: [nodeStartLine(member), nodeEndLine(member)],
                parent_class: className,
                ...(Object.keys(methodDiFields).length > 0 ? { di_fields: methodDiFields } : {}),
                exported: mPublic,
              });
              const bodyNodes = walkCsMethodNodes(body, symId, methodName, paramNames, wrapperState, 0);
              if (bodyNodes.length > 0) logic[symId] = bodyNodes;
              if (wrapperState.detected) {
                wrappers.push({
                  symbol_id: symId,
                  name: methodName,
                  file: relFile,
                  url_param_index: wrapperState.detected.index,
                  ...(wrapperState.detected.methodHint ? { method_hint: wrapperState.detected.methodHint } : {}),
                });
              }
            }
          }
        }
      }
    }
  }

  visitContainer(tree.rootNode);

  // Support C# top-level statements (e.g. ASP.NET Core Minimal API Program.cs with `app.MapGet(...)`)
  const globalStmts = tree.rootNode.namedChildren.filter((c) => c.type === "global_statement");
  if (globalStmts.length > 0) {
    const startLine = nodeStartLine(globalStmts[0]!);
    const endLine = nodeEndLine(globalStmts[globalStmts.length - 1]!);
    const symId = `${relFile}::Program.Main`;
    symbols.push({
      id: symId,
      name: "Main",
      kind: "function",
      parent_class: "Program",
      file: relFile,
      package_root: pkgRoot,
      lines: [startLine, endLine],
      exported: true,
    });
    const topLogic: CallGraphLogicNode[] = [];
    for (const gs of globalStmts) {
      topLogic.push(...walkCsMethodNodes(gs, symId, "Main", [], {}, 0));
    }
    if (topLogic.length > 0) logic[symId] = topLogic;
  }

  return {
    symbols,
    edges,
    wrappers,
    logic,
    ...(diRegistrations.size > 0 ? { diRegistrations } : {}),
  };
}

export const csharpCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "csharp",
  extensions: new Set([".cs"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    if (ctx.tree) {
      const res = extractCSharpFromTree(ctx.tree, ctx.content, ctx.relFile, ctx.pkgRoot, ctx.surfaceIdx);
      if (res.symbols.length > 0 || !ctx.tree.rootNode.hasError) {
        return res;
      }
    }
    return extractCSharpFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.surfaceIdx);
  },
};
