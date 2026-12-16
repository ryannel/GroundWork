import path from "node:path";
import ts from "typescript";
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
  resolveRelativeTsImport,
} from "./shared.js";
import type {
  FileExtractionContext,
  FileExtractionResult,
  FileImports,
  FileSurfaceIndex,
  LanguageCallGraphExtractor,
} from "./types.js";

// ── TypeScript / JavaScript AST Extractor (zero-build via ts.createSourceFile) ──

function getTsLine(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function tsExprToLiteral(node: ts.Expression, sf?: ts.SourceFile): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (let i = 0; i < node.templateSpans.length; i++) {
      const span = node.templateSpans[i]!;
      const isTrailingGlued =
        i === node.templateSpans.length - 1 &&
        span.literal.text === "" &&
        out.length > 1 &&
        !out.endsWith("/") &&
        !out.endsWith("?");
      const exprText = sf
        ? span.expression.getText(sf)
        : ts.isIdentifier(span.expression)
          ? span.expression.text
          : "";
      if (isTrailingGlued && /(?:query|search|qs|queryparams|querystring)/i.test(exprText)) {
        continue;
      }
      out += `{param}${span.literal.text}`;
    }
    return out;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = tsExprToLiteral(node.left, sf);
    const right = tsExprToLiteral(node.right, sf);
    if (left !== null && right !== null) return left + right;
    if (right !== null && right.startsWith("/")) return `{param}${right}`;
  }
  if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const pname = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text.toLowerCase() : "";
        if (pname === "url" || pname === "path" || pname === "endpoint" || pname === "uri") {
          const val = tsExprToLiteral(prop.initializer);
          if (val !== null) return val;
        }
      }
    }
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" && node.arguments?.[0]) {
    return tsExprToLiteral(node.arguments[0]);
  }
  if (ts.isCallExpression(node)) {
    const fn = tsCalleeName(node.expression);
    if (fn && /(?:^|\.)(?:formatPath|buildUrl|withBasePath|resolveUrl|encodeURI)$/i.test(fn) && node.arguments[0]) {
      return tsExprToLiteral(node.arguments[0]);
    }
  }
  return null;
}

function extractMethodFromArgs(args: readonly ts.Expression[]): string | undefined {
  for (const arg of args) {
    if (ts.isObjectLiteralExpression(arg)) {
      for (const prop of arg.properties) {
        if (ts.isPropertyAssignment(prop)) {
          const pname = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text.toLowerCase() : "";
          if (pname === "method") {
            const val = tsExprToLiteral(prop.initializer);
            if (val && /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(val.trim())) {
              return val.trim().toUpperCase();
            }
          }
        }
      }
    }
  }
  return undefined;
}

const NON_HTTP_HELPER_METHODS = new Set([
  "tostring", "valueof", "join", "split", "slice", "trim", "trimstart", "trimend",
  "replace", "replaceall", "match", "matchall", "test", "exec", "search",
  "encodeuricomponent", "decodeuricomponent", "encodeuri", "decodeuri",
  "map", "filter", "reduce", "reduceright", "foreach", "find", "findindex",
  "some", "every", "flat", "flatmap", "entries", "keys", "values", "from", "isarray",
  "stringify", "parse", "push", "pop", "shift", "unshift", "concat", "includes",
  "indexof", "lastindexof", "startswith", "endswith", "tolowercase", "touppercase",
  "charat", "padstart", "padend", "substring", "substr", "repeat",
  "assign", "freeze", "seal", "defineproperty", "hasownproperty",
  "now", "toisostring", "gettime", "log", "warn", "error", "debug", "info", "trace",
  "formatpath", "json", "text", "blob", "arraybuffer", "clone", "abort",
]);

const NON_HTTP_GLOBAL_CALLEES = new Set([
  "String", "Number", "Boolean", "Array", "Object", "JSON", "Math", "Date",
  "RegExp", "URL", "URLSearchParams", "Headers", "FormData", "AbortController",
  "Promise", "Error", "TypeError", "RangeError", "Map", "Set", "WeakMap", "WeakSet",
  "Symbol", "BigInt", "parseInt", "parseFloat", "isNaN", "isFinite", "setTimeout",
  "clearTimeout", "setInterval", "clearInterval", "encodeURIComponent", "decodeURIComponent",
]);

function isNonHttpHelperCallee(callee: string): boolean {
  if (NON_HTTP_GLOBAL_CALLEES.has(callee)) return true;
  const parts = callee.split(".");
  if (parts.length >= 2 && NON_HTTP_GLOBAL_CALLEES.has(parts[0]!)) return true;
  const leaf = parts[parts.length - 1]!.toLowerCase();
  if (NON_HTTP_HELPER_METHODS.has(leaf)) return true;
  if (parts.length >= 2 && /^(?:searchparams|params|queryparams|headers|url|formdata)$/i.test(parts[parts.length - 2]!)) {
    return true;
  }
  return false;
}

function matchesScannedOutbound(callee: string, extractor: string): boolean {
  if (isNonHttpHelperCallee(callee)) return false;
  if (extractor === "ts-fetch") {
    return /(?:^|\.)fetch$/i.test(callee) || isTsHttpClientCall(callee);
  }
  if (extractor === "ts-axios") {
    return /(?:^|\.)axios(?:\.|$)/i.test(callee) || isTsHttpClientCall(callee);
  }
  return true;
}

function tsCalleeName(expr: ts.Expression): string | undefined {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) {
    const base = tsCalleeName(expr.expression);
    return base ? `${base}.${expr.name.text}` : expr.name.text;
  }
  if (expr.kind === ts.SyntaxKind.ThisKeyword) return "this";
  return undefined;
}

function isTsHttpClientCall(callee: string): boolean {
  const lower = callee.toLowerCase();
  return (
    lower === "fetch" ||
    lower === "axios" ||
    /^axios\.(?:get|post|put|patch|delete|request|head)$/.test(lower) ||
    /(?:^|\.)(?:httpclient|apiclient|ky|got)\.(?:get|post|put|patch|delete|request)$/.test(lower)
  );
}

function isTsPublishCall(callee: string): boolean {
  return /(?:^|\.)(?:publish|emit|sendmessage|sendevent|produce|enqueue)(?:async)?$/i.test(callee);
}

function isTsDbReadCall(callee: string): boolean {
  return /(?:^|\.)(?:findmany|findunique|findfirst|findbyid|findone|select|query|getbyid|listby|count)$/i.test(callee);
}

function isTsDbWriteCall(callee: string): boolean {
  return /(?:^|\.)(?:create|createmany|update|updatemany|upsert|delete|deletemany|insert|save|execute)$/i.test(callee);
}

function isTsTransactionCall(callee: string): boolean {
  return /(?:^|\.)(?:\$transaction|transaction|withTransaction)$/i.test(callee);
}

function isTsParallelCall(callee: string): boolean {
  return callee === "Promise.all" || callee === "Promise.allSettled";
}

function extractTsStatusCode(node: ts.Expression, sf: ts.SourceFile): string | undefined {
  const txt = node.getText(sf);
  const statusOpt = txt.match(/status\s*:\s*(\d{3})/);
  if (statusOpt?.[1]) return statusOpt[1];
  const resStatus = txt.match(/\.status\(\s*(\d{3})\s*\)/);
  if (resStatus?.[1]) return resStatus[1];
  const sendStatus = txt.match(/\.sendStatus\(\s*(\d{3})\s*\)/);
  if (sendStatus?.[1]) return sendStatus[1];
  // Implicit 200 HTTP response builders (Next.js App Router, Fetch API, Express, Hono)
  if (/\b(?:NextResponse|Response)\.(?:json|redirect)\s*\(/.test(txt)) return "200";
  if (/\b(?:res|reply|c|ctx)\.(?:json|send|text|html|end)\s*\(/.test(txt)) return "200";
  return undefined;
}

function extractTsFile(
  relFile: string,
  content: string,
  pkgRoot: string,
  fileSet: ReadonlySet<string>,
  surfaceIdx: FileSurfaceIndex,
): {
  symbols: CallGraphSymbol[];
  edges: CallGraphEdge[];
  wrappers: HttpWrapperDef[];
  logic: Record<string, CallGraphLogicNode[]>;
  imports: FileImports;
} {
  const kind =
    relFile.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : relFile.endsWith(".jsx")
        ? ts.ScriptKind.JSX
        : relFile.endsWith(".js") || relFile.endsWith(".mjs") || relFile.endsWith(".cjs")
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;

  const sf = ts.createSourceFile(relFile, content, ts.ScriptTarget.Latest, true, kind);
  const symbols: CallGraphSymbol[] = [];
  const edges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logic: Record<string, CallGraphLogicNode[]> = {};
  const imports: FileImports = { named: new Map() };

  // Collect relative imports
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const target = resolveRelativeTsImport(relFile, stmt.moduleSpecifier.text, fileSet);
      if (!target || !stmt.importClause) continue;
      if (stmt.importClause.name) {
        imports.named.set(stmt.importClause.name.text, { fromFile: target, importedName: "default" });
      }
      const nb = stmt.importClause.namedBindings;
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          imports.named.set(el.name.text, {
            fromFile: target,
            importedName: (el.propertyName ?? el.name).text,
          });
        }
      }
    }
  }

  const hasExportModifier = (node: ts.Node): boolean =>
    ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));

  const ROUTE_REGISTRATION_METHODS = new Set([
    "get",
    "post",
    "put",
    "delete",
    "patch",
    "all",
    "use",
    "head",
    "options",
  ]);
  const seenRouteSymbolIds = new Set<string>();

  // Track top-level DI / constructor bindings (`const ctrl = container.resolve(Ctrl)` or `new Ctrl()`)
  const fileVarTypes: Record<string, string> = {};
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      if (ts.isNewExpression(decl.initializer) && ts.isIdentifier(decl.initializer.expression)) {
        fileVarTypes[decl.name.text] = decl.initializer.expression.text;
      } else if (ts.isCallExpression(decl.initializer)) {
        const fn = tsCalleeName(decl.initializer.expression);
        if (fn && /(?:^|\.)(?:resolve|get|inject)$/i.test(fn) && decl.initializer.arguments[0] && ts.isIdentifier(decl.initializer.arguments[0])) {
          fileVarTypes[decl.name.text] = decl.initializer.arguments[0].text;
        }
      }
    }
  }

  const analyzeFunctionBody = (
    symbolId: string,
    symbolName: string,
    params: readonly ts.ParameterDeclaration[],
    body: ts.ConciseBody | undefined,
  ) => {
    if (!body) return;
    const paramBindings: { index: number; names: string[] }[] = [];
    for (let pi = 0; pi < params.length; pi++) {
      const p = params[pi]!;
      if (ts.isIdentifier(p.name)) {
        paramBindings.push({ index: pi, names: [p.name.text] });
      } else if (ts.isObjectBindingPattern(p.name)) {
        const names: string[] = [];
        for (const el of p.name.elements) {
          if (ts.isIdentifier(el.name)) {
            const propName = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
            if (/^(?:url|path|endpoint|uri|href)$/i.test(propName)) {
              names.push(el.name.text);
            }
          }
        }
        if (names.length > 0) paramBindings.push({ index: pi, names });
      }
    }
    let detectedWrapperParam: { index: number; methodHint?: string } | undefined;

    const visitExprForCalls = (expr: ts.Node, outNodes: CallGraphLogicNode[]) => {
      if (ts.isCallExpression(expr)) {
        const callee = tsCalleeName(expr.expression);
        const line = getTsLine(sf, expr.getStart(sf));
        if (callee) {
          const argLiterals = expr.arguments.map((a) => tsExprToLiteral(a));

          // Check if this function wraps an HTTP client using one of its own parameters
          if (isTsHttpClientCall(callee) && paramBindings.length > 0 && !detectedWrapperParam) {
            for (let ai = 0; ai < Math.min(expr.arguments.length, 2); ai++) {
              const argTxt = expr.arguments[ai]!.getText(sf);
              const matched = paramBindings.find((pb) =>
                pb.names.some((pn) =>
                  new RegExp(`\\b${pn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(argTxt),
                ),
              );
              if (matched) {
                const explicitMethod = extractMethodFromArgs(expr.arguments);
                const passesOptions = expr.arguments.length >= 2 && /^(?:fetch|window\.fetch|globalThis\.fetch)$/i.test(callee);
                detectedWrapperParam = {
                  index: matched.index,
                  methodHint:
                    explicitMethod ??
                    (passesOptions ? undefined : inferMethodFromName(callee)) ??
                    inferMethodFromName(symbolName),
                };
                break;
              }
            }
          }

          // Special control-flow calls: Promise.all / $transaction
          if (isTsParallelCall(callee) && expr.arguments[0] && ts.isArrayLiteralExpression(expr.arguments[0])) {
            const lanes: CallGraphLogicNode[][] = [];
            for (const el of expr.arguments[0].elements) {
              const laneNodes: CallGraphLogicNode[] = [];
              visitExprForCalls(el, laneNodes);
              if (laneNodes.length > 0) lanes.push(laneNodes);
            }
            if (lanes.length > 0) {
              outNodes.push({ kind: "parallel", line, lanes });
              return;
            }
          }

          if (isTsTransactionCall(callee)) {
            const txNodes: CallGraphLogicNode[] = [];
            for (const a of expr.arguments) {
              if (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) {
                walkBlock(a.body, txNodes);
              }
            }
            if (txNodes.length > 0) {
              outNodes.push({ kind: "transaction", line, then: txNodes });
              return;
            }
          }

          // Record call edge
          const callArgMethod = extractMethodFromArgs(expr.arguments);
          edges.push({
            from_symbol: symbolId,
            to_name: callee,
            file: relFile,
            line,
            ...(argLiterals.some((x) => x !== null) ? { arg_literals: argLiterals } : {}),
            ...(callArgMethod ? { method_hint: callArgMethod } : {}),
          });

          // Classify effect node
          const rawScannedOutbound = findSurfaceOnLine(surfaceIdx, relFile, line, ["outbound_call"]);
          const scannedOutbound =
            rawScannedOutbound && matchesScannedOutbound(callee, rawScannedOutbound.extractor)
              ? rawScannedOutbound
              : undefined;
          const scannedTopic = findSurfaceOnLine(surfaceIdx, relFile, line, ["topic"]);
          if (scannedOutbound || isTsHttpClientCall(callee)) {
            const lit = argLiterals.find((x) => x !== null);
            const parsed = lit ? extractHttpPathFromLiteral(lit) : null;
            const argMethod = extractMethodFromArgs(expr.arguments);
            const scannedMethod =
              typeof scannedOutbound?.details?.method === "string" ? scannedOutbound.details.method : undefined;
            const method =
              (scannedMethod && scannedMethod !== "ANY" ? scannedMethod : undefined) ??
              argMethod ??
              scannedMethod ??
              inferMethodFromName(callee) ??
              "ANY";
            const targetPath =
              (typeof scannedOutbound?.details?.path === "string" ? scannedOutbound.details.path : undefined) ??
              parsed?.path;
            const fallbackTarget =
              !targetPath && !isTsHttpClientCall(callee) && !isNonHttpHelperCallee(callee)
                ? callee
                : undefined;
            outNodes.push({
              kind: "http_call",
              line,
              ...(targetPath ? { target: `${method} ${targetPath}` } : fallbackTarget ? { target: fallbackTarget } : {}),
              ...(scannedOutbound ? { surface_id: scannedOutbound.surface_id } : {}),
            });
          } else if (scannedTopic || isTsPublishCall(callee)) {
            const chan =
              (typeof scannedTopic?.details?.channel === "string" ? scannedTopic.details.channel : undefined) ??
              argLiterals.find((x) => x !== null) ??
              callee;
            outNodes.push({
              kind: "publish",
              line,
              target: chan,
              ...(scannedTopic ? { surface_id: scannedTopic.surface_id } : {}),
            });
          } else if (isTsDbWriteCall(callee)) {
            outNodes.push({ kind: "db_write", line, target: callee });
          } else if (isTsDbReadCall(callee)) {
            outNodes.push({ kind: "db_read", line, target: callee });
          } else {
            outNodes.push({ kind: "call", line, target: callee });
          }
        }
        // Also visit arguments for nested calls (skipping callback bodies already handled)
        for (const a of expr.arguments) {
          if (!ts.isArrowFunction(a) && !ts.isFunctionExpression(a)) {
            visitExprForCalls(a, outNodes);
          }
        }
        return;
      }
      ts.forEachChild(expr, (child) => {
        if (!ts.isFunctionDeclaration(child) && !ts.isFunctionExpression(child) && !ts.isArrowFunction(child)) {
          visitExprForCalls(child, outNodes);
        }
      });
    };

    const walkStmt = (stmt: ts.Statement, outNodes: CallGraphLogicNode[]) => {
      const line = getTsLine(sf, stmt.getStart(sf));
      const endLine = getTsLine(sf, stmt.getEnd());

      if (ts.isIfStatement(stmt)) {
        const cond = stmt.expression.getText(sf).replace(/\s+/g, " ").slice(0, 120);
        const thenNodes: CallGraphLogicNode[] = [];
        walkStmt(stmt.thenStatement, thenNodes);
        const elseNodes: CallGraphLogicNode[] = [];
        if (stmt.elseStatement) walkStmt(stmt.elseStatement, elseNodes);
        if (thenNodes.length > 0 || elseNodes.length > 0) {
          outNodes.push({
            kind: "if",
            line,
            end_line: endLine,
            condition: cond,
            ...(thenNodes.length > 0 ? { then: thenNodes } : {}),
            ...(elseNodes.length > 0 ? { else: elseNodes } : {}),
          });
        }
        return;
      }

      if (ts.isTryStatement(stmt)) {
        const tryNodes: CallGraphLogicNode[] = [];
        walkBlock(stmt.tryBlock, tryNodes);
        const catchNodes: CallGraphLogicNode[] = [];
        if (stmt.catchClause) walkBlock(stmt.catchClause.block, catchNodes);
        const finNodes: CallGraphLogicNode[] = [];
        if (stmt.finallyBlock) walkBlock(stmt.finallyBlock, finNodes);
        if (tryNodes.length > 0 || catchNodes.length > 0 || finNodes.length > 0) {
          outNodes.push({
            kind: "try",
            line,
            end_line: endLine,
            ...(tryNodes.length > 0 ? { then: tryNodes } : {}),
            ...(catchNodes.length > 0 ? { else: catchNodes } : {}),
            ...(finNodes.length > 0 ? { finally: finNodes } : {}),
          });
        }
        return;
      }

      if (ts.isForOfStatement(stmt) || ts.isForInStatement(stmt) || ts.isForStatement(stmt)) {
        const bodyNodes: CallGraphLogicNode[] = [];
        walkStmt(stmt.statement, bodyNodes);
        if (bodyNodes.length > 0) {
          const cond =
            ts.isForOfStatement(stmt) || ts.isForInStatement(stmt)
              ? stmt.expression.getText(sf).replace(/\s+/g, " ").slice(0, 80)
              : "items";
          outNodes.push({ kind: "each", line, end_line: endLine, condition: cond, then: bodyNodes });
        }
        return;
      }

      if (ts.isBlock(stmt)) {
        for (const s of stmt.statements) walkStmt(s, outNodes);
        return;
      }

      if (ts.isThrowStatement(stmt)) {
        const msg = stmt.expression.getText(sf).replace(/\s+/g, " ").slice(0, 120);
        outNodes.push({ kind: "throw", line, condition: msg });
        return;
      }

      if (ts.isReturnStatement(stmt)) {
        if (stmt.expression) {
          visitExprForCalls(stmt.expression, outNodes);
          const status = extractTsStatusCode(stmt.expression, sf);
          if (status) {
            outNodes.push({ kind: "return", line, target: status });
          }
        }
        return;
      }

      visitExprForCalls(stmt, outNodes);
    };

    const walkBlock = (b: ts.ConciseBody, outNodes: CallGraphLogicNode[]) => {
      if (ts.isBlock(b)) {
        for (const s of b.statements) walkStmt(s, outNodes);
      } else {
        visitExprForCalls(b, outNodes);
      }
    };

    const nodes: CallGraphLogicNode[] = [];
    walkBlock(body, nodes);
    if (nodes.length > 0) {
      logic[symbolId] = nodes;
    }
    if (detectedWrapperParam) {
      wrappers.push({
        symbol_id: symbolId,
        name: symbolName,
        file: relFile,
        url_param_index: detectedWrapperParam.index,
        ...(detectedWrapperParam.methodHint ? { method_hint: detectedWrapperParam.methodHint } : {}),
      });
    }
  };

  const honoOpenApiRoutes = new Map<string, { method: string; path: string }>();
  const extractCreateRouteSpec = (call: ts.Expression): { method: string; path: string } | undefined => {
    if (!ts.isCallExpression(call)) return undefined;
    const callee = tsCalleeName(call.expression);
    if (callee !== "createRoute" && !callee?.endsWith(".createRoute")) return undefined;
    const arg0 = call.arguments[0];
    if (!arg0 || !ts.isObjectLiteralExpression(arg0)) return undefined;
    let routeMethod: string | undefined;
    let routePath: string | undefined;
    for (const prop of arg0.properties) {
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) continue;
      const val = tsExprToLiteral(prop.initializer);
      if (prop.name.text === "method" && val) routeMethod = val.toUpperCase();
      if (prop.name.text === "path" && val) routePath = val;
    }
    return routeMethod && routePath ? { method: routeMethod, path: routePath } : undefined;
  };
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const spec = extractCreateRouteSpec(decl.initializer);
      if (spec) honoOpenApiRoutes.set(decl.name.text, spec);
    }
  }

  const extractRouteRegistrationCalls = (expr: ts.Expression) => {
    if (!ts.isCallExpression(expr) || !ts.isPropertyAccessExpression(expr.expression)) return;
    // Walk chained calls first so registrations are emitted in source order
    if (ts.isCallExpression(expr.expression.expression)) {
      extractRouteRegistrationCalls(expr.expression.expression);
    }
    const method = expr.expression.name.text.toLowerCase();
    let verb: string | undefined;
    let routePath: string | undefined;
    if (method === "openapi" && expr.arguments.length >= 2) {
      const first = expr.arguments[0]!;
      const spec = ts.isIdentifier(first) ? honoOpenApiRoutes.get(first.text) : extractCreateRouteSpec(first);
      if (!spec) return;
      verb = spec.method === "ALL" ? "ANY" : spec.method;
      routePath = spec.path;
    } else {
      if (!ROUTE_REGISTRATION_METHODS.has(method) || expr.arguments.length < 2) return;
      const firstArg = tsExprToLiteral(expr.arguments[0]!);
      if (!firstArg || (!firstArg.startsWith("/") && !firstArg.startsWith("*"))) return;
      verb = method === "all" || method === "use" ? "ANY" : method.toUpperCase();
      routePath = firstArg;
    }

    const callLine = getTsLine(sf, expr.expression.name.getStart(sf));
    const callEndLine = getTsLine(sf, expr.getEnd());
    const symName = `${verb} ${routePath}`;
    const baseId = `${relFile}::${symName}`;
    const id = seenRouteSymbolIds.has(baseId) ? `${baseId}@L${callLine}` : baseId;
    seenRouteSymbolIds.add(id);

    symbols.push({
      id,
      name: symName,
      kind: "function",
      file: relFile,
      package_root: pkgRoot,
      lines: [callLine, callEndLine],
      ...(Object.keys(fileVarTypes).length > 0 ? { di_fields: fileVarTypes } : {}),
    });

    let inlineHandler: ts.ArrowFunction | ts.FunctionExpression | undefined;
    for (let ai = expr.arguments.length - 1; ai >= 1; ai--) {
      const arg = expr.arguments[ai]!;
      if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) {
        inlineHandler = arg;
        break;
      }
    }
    if (inlineHandler) {
      analyzeFunctionBody(id, symName, inlineHandler.parameters, inlineHandler.body);
    } else {
      const lastArg = expr.arguments[expr.arguments.length - 1]!;
      // Unwrap `controller.method.bind(controller)` -> `controller.method`
      const bindTarget =
        ts.isCallExpression(lastArg) &&
        ts.isPropertyAccessExpression(lastArg.expression) &&
        lastArg.expression.name.text === "bind"
          ? tsCalleeName(lastArg.expression.expression)
          : undefined;
      if (bindTarget) {
        edges.push({ from_symbol: id, to_name: bindTarget, file: relFile, line: callLine });
        logic[id] = [{ kind: "call", line: callLine, target: bindTarget }];
      } else if (ts.isIdentifier(lastArg)) {
        edges.push({ from_symbol: id, to_name: lastArg.text, file: relFile, line: callLine });
        logic[id] = [{ kind: "call", line: callLine, target: lastArg.text }];
      } else if (ts.isPropertyAccessExpression(lastArg)) {
        const target = tsCalleeName(lastArg);
        if (target) {
          edges.push({ from_symbol: id, to_name: target, file: relFile, line: callLine });
          logic[id] = [{ kind: "call", line: callLine, target }];
        }
      } else if (ts.isCallExpression(lastArg)) {
        analyzeFunctionBody(id, symName, [], lastArg);
      }
    }
  };

  for (const stmt of sf.statements) {
    const startLine = getTsLine(sf, stmt.getStart(sf));
    const endLine = getTsLine(sf, stmt.getEnd());
    const exported = hasExportModifier(stmt);

    if (ts.isFunctionDeclaration(stmt) && (stmt.name || exported)) {
      const name = stmt.name?.text ?? "default";
      const id = `${relFile}::${name}`;
      symbols.push({
        id,
        name,
        kind: "function",
        file: relFile,
        package_root: pkgRoot,
        lines: [startLine, endLine],
        ...(exported ? { exported: true } : {}),
      });
      analyzeFunctionBody(id, name, stmt.parameters, stmt.body);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!decl.initializer) continue;
        if (exported && ts.isObjectBindingPattern(decl.name)) {
          // Destructured route handler exports: e.g. `export const { GET, POST } = createFromSource(...)`
          const declEndLine = getTsLine(sf, decl.getEnd());
          for (const el of decl.name.elements) {
            if (!ts.isIdentifier(el.name)) continue;
            const name = el.name.text;
            const id = `${relFile}::${name}`;
            symbols.push({
              id,
              name,
              kind: "function",
              file: relFile,
              package_root: pkgRoot,
              lines: [startLine, declEndLine],
              exported: true,
            });
            if (ts.isCallExpression(decl.initializer)) {
              analyzeFunctionBody(id, name, [], decl.initializer);
            } else if (ts.isIdentifier(decl.initializer)) {
              edges.push({
                from_symbol: id,
                to_name: decl.initializer.text,
                file: relFile,
                line: startLine,
              });
            }
          }
          continue;
        }
        if (!ts.isIdentifier(decl.name)) continue;
        if (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) {
          const name = decl.name.text;
          const id = `${relFile}::${name}`;
          symbols.push({
            id,
            name,
            kind: "arrow",
            file: relFile,
            package_root: pkgRoot,
            lines: [getTsLine(sf, decl.getStart(sf)), getTsLine(sf, decl.getEnd())],
            ...(exported ? { exported: true } : {}),
          });
          analyzeFunctionBody(id, name, decl.initializer.parameters, decl.initializer.body);
        } else if (ts.isCallExpression(decl.initializer)) {
          extractRouteRegistrationCalls(decl.initializer);
          // Wrapped handlers: e.g. `const handler = auth(async function(req) { ... })`,
          // `export const GET = withAuth(...)`, or curried HOCs like
          // `export const GET = createOpenApiHandler(OpenAPI)({ service: async (...) => { ... } })`
          const innerFns: Array<ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration> = [];
          const collectWrappedFns = (callExpr: ts.CallExpression) => {
            for (const arg of callExpr.arguments) {
              if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) {
                innerFns.push(arg);
              } else if (ts.isObjectLiteralExpression(arg)) {
                for (const prop of arg.properties) {
                  if (ts.isPropertyAssignment(prop)) {
                    if (ts.isArrowFunction(prop.initializer) || ts.isFunctionExpression(prop.initializer)) {
                      innerFns.push(prop.initializer);
                    }
                  } else if (ts.isMethodDeclaration(prop) && prop.body) {
                    innerFns.push(prop);
                  }
                }
              }
            }
          };
          collectWrappedFns(decl.initializer);
          if (ts.isCallExpression(decl.initializer.expression)) {
            collectWrappedFns(decl.initializer.expression);
          }
          if (exported || innerFns.length > 0) {
            const name = decl.name.text;
            const id = `${relFile}::${name}`;
            symbols.push({
              id,
              name,
              kind: "arrow",
              file: relFile,
              package_root: pkgRoot,
              lines: [getTsLine(sf, decl.getStart(sf)), getTsLine(sf, decl.getEnd())],
              ...(exported ? { exported: true } : {}),
            });
            if (innerFns.length > 0) {
              for (const fn of innerFns) {
                analyzeFunctionBody(id, name, fn.parameters, fn.body);
              }
            }
            // Also analyze the call expression itself so HOC-passed function references
            // (e.g. `createOpenApiHandler(OpenAPI)({ service: MyService.run })`) are captured
            analyzeFunctionBody(id, name, [], decl.initializer);
          }
        } else if (exported && ts.isIdentifier(decl.initializer)) {
          // Exported handler alias: e.g. `export const GET = handler; export const POST = handler;`
          const name = decl.name.text;
          const id = `${relFile}::${name}`;
          const lineNo = getTsLine(sf, decl.getStart(sf));
          symbols.push({
            id,
            name,
            kind: "arrow",
            file: relFile,
            package_root: pkgRoot,
            lines: [lineNo, getTsLine(sf, decl.getEnd())],
            exported: true,
          });
          edges.push({
            from_symbol: id,
            to_name: decl.initializer.text,
            file: relFile,
            line: lineNo,
          });
        }
      }
    } else if (ts.isExpressionStatement(stmt)) {
      extractRouteRegistrationCalls(stmt.expression);
    } else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      // Re-exported handlers: e.g. `export { GET, POST } from "./handler"` (skip type-only exports)
      const fromSpec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : undefined;
      for (const el of stmt.exportClause.elements) {
        if (el.isTypeOnly) continue;
        const expName = el.name.text;
        const origName = el.propertyName?.text ?? expName;
        const id = `${relFile}::${expName}`;
        const lineNo = getTsLine(sf, el.getStart(sf));
        symbols.push({
          id,
          name: expName,
          kind: "function",
          file: relFile,
          package_root: pkgRoot,
          lines: [lineNo, getTsLine(sf, el.getEnd())],
          exported: true,
        });
        if (fromSpec) {
          edges.push({
            from_symbol: id,
            to_name: origName,
            file: relFile,
            line: lineNo,
          });
        }
      }
    } else if (ts.isExportAssignment(stmt)) {
      // Next.js Pages Router `export default async function(req, res) {}` or `export default withAuth(handler)`
      const id = `${relFile}::default`;
      const lineNo = getTsLine(sf, stmt.getStart(sf));
      symbols.push({
        id,
        name: "default",
        kind: "function",
        file: relFile,
        package_root: pkgRoot,
        lines: [lineNo, getTsLine(sf, stmt.getEnd())],
        exported: true,
      });
      if (ts.isArrowFunction(stmt.expression) || ts.isFunctionExpression(stmt.expression)) {
        analyzeFunctionBody(id, "default", stmt.expression.parameters, stmt.expression.body);
      } else if (ts.isCallExpression(stmt.expression)) {
        extractRouteRegistrationCalls(stmt.expression);
        const innerFn = stmt.expression.arguments.find(
          (a): a is ts.ArrowFunction | ts.FunctionExpression =>
            ts.isArrowFunction(a) || ts.isFunctionExpression(a),
        );
        if (innerFn) analyzeFunctionBody(id, "default", innerFn.parameters, innerFn.body);
        else analyzeFunctionBody(id, "default", [], stmt.expression);
      } else if (ts.isIdentifier(stmt.expression)) {
        edges.push({ from_symbol: id, to_name: stmt.expression.text, file: relFile, line: lineNo });
      }
    } else if (ts.isInterfaceDeclaration(stmt)) {
      const name = stmt.name.text;
      symbols.push({
        id: `${relFile}::${name}`,
        name,
        kind: "interface",
        file: relFile,
        package_root: pkgRoot,
        lines: [startLine, endLine],
        ...(exported ? { exported: true } : {}),
      });
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      const className = stmt.name.text;
      const impls: string[] = [];
      for (const hc of stmt.heritageClauses ?? []) {
        for (const t of hc.types) {
          const tName = t.expression.getText(sf).trim();
          if (tName) impls.push(tName);
        }
      }
      const diFields: Record<string, string> = {};
      for (const m of stmt.members) {
        if (ts.isConstructorDeclaration(m)) {
          for (const p of m.parameters) {
            if (ts.isIdentifier(p.name) && p.type) {
              const typeName = p.type.getText(sf).replace(/<.*>$/, "").trim();
              if (typeName) diFields[p.name.text] = typeName;
            }
          }
        } else if (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && m.type) {
          const typeName = m.type.getText(sf).replace(/<.*>$/, "").trim();
          if (typeName) diFields[m.name.text] = typeName;
        }
      }
      symbols.push({
        id: `${relFile}::${className}`,
        name: className,
        kind: "class",
        file: relFile,
        package_root: pkgRoot,
        lines: [startLine, endLine],
        ...(impls.length > 0 ? { implements: impls } : {}),
        ...(Object.keys(diFields).length > 0 ? { di_fields: diFields } : {}),
        ...(exported ? { exported: true } : {}),
      });

      for (const m of stmt.members) {
        if (ts.isMethodDeclaration(m) && m.name) {
          const mName = m.name.getText(sf);
          const mId = `${relFile}::${className}.${mName}`;
          symbols.push({
            id: mId,
            name: mName,
            kind: "method",
            file: relFile,
            package_root: pkgRoot,
            lines: [getTsLine(sf, m.getStart(sf)), getTsLine(sf, m.getEnd())],
            parent_class: className,
            ...(Object.keys(diFields).length > 0 ? { di_fields: diFields } : {}),
            ...(exported ? { exported: true } : {}),
          });
          analyzeFunctionBody(mId, mName, m.parameters, m.body);
        }
      }
    }
  }

  return { symbols, edges, wrappers, logic, imports };
}

export const tsCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "typescript",
  extensions: new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    return extractTsFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.fileSet, ctx.surfaceIdx);
  },
};
