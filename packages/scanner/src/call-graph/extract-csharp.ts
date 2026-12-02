import type {
  CallGraphEdge,
  CallGraphLogicNode,
  CallGraphSymbol,
  HttpWrapperDef,
} from "@groundwork/schema";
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

function isCsHttpCall(callee: string): boolean {
  return /(?:^|\.)(?:GetAsync|GetFromJsonAsync|GetStringAsync|PostAsync|PostAsJsonAsync|PutAsync|PutAsJsonAsync|PatchAsync|DeleteAsync|SendAsync)$/i.test(
    callee,
  );
}

function isCsPublishCall(callee: string): boolean {
  return /(?:^|\.)(?:PublishAsync|Publish|SendMessageAsync|ProduceAsync|EnqueueAsync)$/i.test(callee);
}

function isCsDbWriteCall(callee: string): boolean {
  return /(?:^|\.)(?:SaveChangesAsync|SaveChanges|AddAsync|Update|Remove|ExecuteAsync|InsertAsync|UpsertAsync|DeleteAsync)$/i.test(
    callee,
  );
}

function isCsDbReadCall(callee: string): boolean {
  return /(?:^|\.)(?:FirstOrDefaultAsync|SingleOrDefaultAsync|ToListAsync|FindAsync|QueryAsync|QueryFirstOrDefaultAsync|GetByIdAsync)$/i.test(
    callee,
  );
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
              if (isCsHttpCall(callee) && paramNames.length > 0 && !detectedWrapper) {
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
              if (scannedOutbound || isCsHttpCall(callee)) {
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
              } else if (scannedTopic || isCsPublishCall(callee)) {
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
              } else if (isCsDbWriteCall(callee)) {
                out.push({ kind: "db_write", line: lineNum, target: callee });
              } else if (isCsDbReadCall(callee)) {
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

export const csharpCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "csharp",
  extensions: new Set([".cs"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    return extractCSharpFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.surfaceIdx);
  },
};
