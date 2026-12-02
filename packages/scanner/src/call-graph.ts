import path from "node:path";
import ts from "typescript";
import type {
  CallGraphEdge,
  CallGraphEvidence,
  CallGraphLogicNode,
  CallGraphSymbol,
  HttpWrapperDef,
  PackageRoot,
  SurfaceRecord,
} from "@groundwork/schema";
import { resolvePackageRoot } from "./package-roots.js";

const TS_JS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

function isTestOrIgnoredFile(relFile: string): boolean {
  const lower = relFile.replace(/\\/g, "/").toLowerCase();
  const base = path.basename(lower);
  return (
    lower.endsWith(".d.ts") ||
    lower.includes(".test.") ||
    lower.includes(".spec.") ||
    lower.includes(".stories.") ||
    lower.endsWith("tests.cs") ||
    lower.endsWith("test.cs") ||
    lower.includes("/__tests__/") ||
    lower.startsWith("__tests__/") ||
    lower.includes("/tests/") ||
    lower.startsWith("tests/") ||
    lower.includes(".tests/") ||
    lower.includes("/test/") ||
    lower.startsWith("test/") ||
    lower.includes("/fixtures/") ||
    lower.includes("/mocks/") ||
    lower.startsWith("scripts/") ||
    lower.includes("/scripts/") ||
    base === "mockserviceworker.js"
  );
}

function normalizeTemplateText(raw: string): string {
  return raw
    .replace(/\$\{[^}]+\}/g, "{param}")
    .replace(/\{[^}]+\}/g, "{param}")
    .trim();
}

function extractHttpPathFromLiteral(raw: string): { method?: string; path: string; host?: string } | null {
  const s = normalizeTemplateText(raw.trim().replace(/^["'`]|["'`]$/g, ""));
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s.replace(/\{param\}/g, "placeholder"));
      const pathname = u.pathname.replace(/placeholder/g, "{param}") || "/";
      return { path: pathname, host: u.host };
    } catch {
      const m = s.match(/^https?:\/\/([^/]+)(\/.*)?$/i);
      if (m) return { host: m[1], path: m[2] || "/" };
    }
  }
  if (s.startsWith("/")) {
    return { path: s.split("?")[0] || "/" };
  }
  // e.g. "{param}/api/v1/prices" or "api/v1/prices"
  const idx = s.indexOf("/");
  if (idx > 0 && (s.startsWith("{param}/") || /^(?:api|v\d+)\//i.test(s))) {
    const p = s.startsWith("{param}/") ? s.slice("{param}".length) : `/${s}`;
    return { path: p.split("?")[0] || "/" };
  }
  return null;
}

function inferMethodFromName(name: string): string | undefined {
  const lower = name.toLowerCase();
  if (/(?:^|\.)(?:get|fetch|load|find|read|list)(?:async|json|data)?$/.test(lower)) return "GET";
  if (/(?:^|\.)(?:post|create|submit|send)(?:async|json|data)?$/.test(lower)) return "POST";
  if (/(?:^|\.)(?:put|replace|upsert)(?:async|json|data)?$/.test(lower)) return "PUT";
  if (/(?:^|\.)(?:patch|update)(?:async|json|data)?$/.test(lower)) return "PATCH";
  if (/(?:^|\.)(?:delete|remove|del)(?:async|json|data)?$/.test(lower)) return "DELETE";
  return undefined;
}

interface FileImports {
  /** localName -> { fromPath: string; importedName: string } */
  readonly named: Map<string, { fromFile: string; importedName: string }>;
}

function resolveRelativeTsImport(fromFile: string, specifier: string, fileSet: Set<string>): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const dir = path.posix.dirname(fromFile);
  const raw = path.posix.normalize(path.posix.join(dir, specifier));
  const stripped = raw.replace(/\.(?:js|jsx|mjs|cjs|ts|tsx)$/, "");
  const candidates = [
    raw,
    `${stripped}.ts`,
    `${stripped}.tsx`,
    `${stripped}.js`,
    `${stripped}.jsx`,
    `${stripped}/index.ts`,
    `${stripped}/index.tsx`,
    `${stripped}/index.js`,
  ];
  for (const c of candidates) {
    if (fileSet.has(c)) return c;
  }
  return undefined;
}

// ── Surface lookup helper for linking AST lines to scanned surfaces ─────────

interface FileSurfaceIndex {
  readonly byFileLine: Map<string, SurfaceRecord[]>;
}

function buildSurfaceIndex(surfaces: readonly SurfaceRecord[]): FileSurfaceIndex {
  const byFileLine = new Map<string, SurfaceRecord[]>();
  for (const s of surfaces) {
    if (!s.lines) continue;
    const arr = byFileLine.get(s.file) ?? [];
    arr.push(s);
    byFileLine.set(s.file, arr);
  }
  return { byFileLine };
}

function findSurfaceOnLine(
  idx: FileSurfaceIndex,
  file: string,
  line: number,
  kinds: readonly SurfaceRecord["kind"][],
): SurfaceRecord | undefined {
  const arr = idx.byFileLine.get(file);
  if (!arr) return undefined;
  return arr.find((s) => kinds.includes(s.kind) && s.lines && line >= s.lines[0] && line <= s.lines[1]);
}

// ── TypeScript / JavaScript AST Extractor (zero-build via ts.createSourceFile) ──

function getTsLine(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function tsExprToLiteral(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) {
      out += `{param}${span.literal.text}`;
    }
    return out;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = tsExprToLiteral(node.left);
    const right = tsExprToLiteral(node.right);
    if (left !== null && right !== null) return left + right;
    if (right !== null && right.startsWith("/")) return `{param}${right}`;
  }
  return null;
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
  return undefined;
}

function extractTsFile(
  relFile: string,
  content: string,
  pkgRoot: string,
  fileSet: Set<string>,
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

  const analyzeFunctionBody = (
    symbolId: string,
    symbolName: string,
    params: readonly ts.ParameterDeclaration[],
    body: ts.ConciseBody | undefined,
  ) => {
    if (!body) return;
    const paramNames = params.map((p) => (ts.isIdentifier(p.name) ? p.name.text : "")).filter(Boolean);
    let detectedWrapperParam: { index: number; methodHint?: string } | undefined;

    const visitExprForCalls = (expr: ts.Node, outNodes: CallGraphLogicNode[]) => {
      if (ts.isCallExpression(expr)) {
        const callee = tsCalleeName(expr.expression);
        const line = getTsLine(sf, expr.getStart(sf));
        if (callee) {
          const argLiterals = expr.arguments.map((a) => tsExprToLiteral(a));

          // Check if this function wraps an HTTP client using one of its own parameters
          if (isTsHttpClientCall(callee) && paramNames.length > 0 && !detectedWrapperParam) {
            for (let ai = 0; ai < Math.min(expr.arguments.length, 2); ai++) {
              const argTxt = expr.arguments[ai]!.getText(sf);
              const matchedParamIdx = paramNames.findIndex((pn) =>
                new RegExp(`\\b${pn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(argTxt),
              );
              if (matchedParamIdx >= 0) {
                detectedWrapperParam = {
                  index: matchedParamIdx,
                  methodHint: inferMethodFromName(callee) ?? inferMethodFromName(symbolName),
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
          edges.push({
            from_symbol: symbolId,
            to_name: callee,
            file: relFile,
            line,
            ...(argLiterals.some((x) => x !== null) ? { arg_literals: argLiterals } : {}),
          });

          // Classify effect node
          const scannedOutbound = findSurfaceOnLine(surfaceIdx, relFile, line, ["outbound_call"]);
          const scannedTopic = findSurfaceOnLine(surfaceIdx, relFile, line, ["topic"]);
          if (scannedOutbound || isTsHttpClientCall(callee)) {
            const lit = argLiterals.find((x) => x !== null);
            const parsed = lit ? extractHttpPathFromLiteral(lit) : null;
            const method =
              (typeof scannedOutbound?.details?.method === "string" ? scannedOutbound.details.method : undefined) ??
              inferMethodFromName(callee) ??
              "ANY";
            const targetPath =
              (typeof scannedOutbound?.details?.path === "string" ? scannedOutbound.details.path : undefined) ??
              parsed?.path;
            outNodes.push({
              kind: "http_call",
              line,
              ...(targetPath ? { target: `${method} ${targetPath}` } : { target: callee }),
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

  for (const stmt of sf.statements) {
    const startLine = getTsLine(sf, stmt.getStart(sf));
    const endLine = getTsLine(sf, stmt.getEnd());
    const exported = hasExportModifier(stmt);

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      const name = stmt.name.text;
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
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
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
        }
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

// ── Cross-file + DI Edge Resolution & Wrapper Argument Propagation ──────────

export interface CallGraphBuildResult {
  readonly callGraph: CallGraphEvidence;
  /** Newly resolved concrete outbound_call surfaces propagated from HTTP wrappers */
  readonly propagatedOutbounds: readonly SurfaceRecord[];
  /** Files where a dynamic outbound_call was resolved via wrapper call-site propagation */
  readonly resolvedWrapperFiles: ReadonlySet<string>;
}

export function buildCallGraphEvidence(
  absRepo: string,
  allFiles: readonly string[],
  packageRoots: readonly PackageRoot[],
  repoName: string,
  commit: string,
  scannedAt: string,
  surfaces: readonly SurfaceRecord[],
  readFileCached: (absPath: string) => string | undefined,
): CallGraphBuildResult {
  const relFiles = allFiles.map((f) =>
    path.isAbsolute(f) ? path.relative(absRepo, f).replace(/\\/g, "/") : f.replace(/\\/g, "/"),
  );
  const fileSet = new Set(relFiles);
  const surfaceIdx = buildSurfaceIndex(surfaces);

  const symbols: CallGraphSymbol[] = [];
  const rawEdges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logicBySymbol: Record<string, CallGraphLogicNode[]> = {};
  const importsByFile = new Map<string, FileImports>();

  for (let fi = 0; fi < allFiles.length; fi++) {
    const absFile = path.isAbsolute(allFiles[fi]!) ? allFiles[fi]! : path.join(absRepo, allFiles[fi]!);
    const relFile = relFiles[fi]!;
    if (isTestOrIgnoredFile(relFile)) continue;
    const ext = path.extname(relFile).toLowerCase();
    if (!TS_JS_EXTS.has(ext) && ext !== ".cs") continue;
    const content = readFileCached(absFile);
    if (!content) continue;
    const pkgRoot = resolvePackageRoot(relFile, packageRoots);

    if (TS_JS_EXTS.has(ext)) {
      const res = extractTsFile(relFile, content, pkgRoot, fileSet, surfaceIdx);
      symbols.push(...res.symbols);
      rawEdges.push(...res.edges);
      wrappers.push(...res.wrappers);
      Object.assign(logicBySymbol, res.logic);
      importsByFile.set(relFile, res.imports);
    } else if (ext === ".cs") {
      const res = extractCSharpFile(relFile, content, pkgRoot, surfaceIdx);
      symbols.push(...res.symbols);
      rawEdges.push(...res.edges);
      wrappers.push(...res.wrappers);
      Object.assign(logicBySymbol, res.logic);
    }
  }

  // Build symbol lookup indexes for cross-file & DI resolution
  const symById = new Map<string, CallGraphSymbol>();
  const symsByFileAndName = new Map<string, CallGraphSymbol[]>();
  const methodsByClassAndName = new Map<string, CallGraphSymbol[]>();
  const implClassesByInterface = new Map<string, string[]>(); // interfaceName -> className[]
  const exportedByName = new Map<string, CallGraphSymbol[]>();

  for (const sym of symbols) {
    symById.set(sym.id, sym);
    const fnKey = `${sym.file}|${sym.name}`;
    const arr = symsByFileAndName.get(fnKey) ?? [];
    arr.push(sym);
    symsByFileAndName.set(fnKey, arr);

    if (sym.kind === "method" && sym.parent_class) {
      const cmKey = `${sym.parent_class}|${sym.name}`;
      const cmArr = methodsByClassAndName.get(cmKey) ?? [];
      cmArr.push(sym);
      methodsByClassAndName.set(cmKey, cmArr);
    }
    if (sym.kind === "class" && sym.implements) {
      for (const iface of sym.implements) {
        const list = implClassesByInterface.get(iface) ?? [];
        if (!list.includes(sym.name)) list.push(sym.name);
        implClassesByInterface.set(iface, list);
      }
    }
    if (sym.exported && (sym.kind === "function" || sym.kind === "arrow" || sym.kind === "method")) {
      const list = exportedByName.get(sym.name) ?? [];
      list.push(sym);
      exportedByName.set(sym.name, list);
    }
  }

  // Pass 2: resolve CallGraphEdge.to_symbol
  const resolvedEdges: CallGraphEdge[] = rawEdges.map((edge) => {
    const fromSym = symById.get(edge.from_symbol);
    const parts = edge.to_name.split(".");
    const methodPart = parts[parts.length - 1]!;
    const receiverPart = parts.length >= 2 ? parts[parts.length - 2]! : undefined;

    // 1. Same-file direct function call
    if (parts.length === 1) {
      const local = symsByFileAndName.get(`${edge.file}|${methodPart}`)?.find((s) => s.id !== edge.from_symbol);
      if (local) return { ...edge, to_symbol: local.id, resolved_via: "direct" as const };

      // Same-class implicit this.Method() in C#
      if (fromSym?.parent_class) {
        const sameCls = methodsByClassAndName.get(`${fromSym.parent_class}|${methodPart}`)?.[0];
        if (sameCls && sameCls.id !== edge.from_symbol) {
          return { ...edge, to_symbol: sameCls.id, resolved_via: "member" as const };
        }
      }

      // ES import resolution
      const imp = importsByFile.get(edge.file)?.named.get(methodPart);
      if (imp) {
        const target = symsByFileAndName.get(`${imp.fromFile}|${imp.importedName}`)?.[0];
        if (target) return { ...edge, to_symbol: target.id, resolved_via: "import" as const };
      }
    }

    // 2. Receiver-based call: `this.foo()`, `_priceClient.GetPriceAsync()`, `apiClient.get()`
    if (receiverPart) {
      if (receiverPart === "this" && fromSym?.parent_class) {
        const sameCls = methodsByClassAndName.get(`${fromSym.parent_class}|${methodPart}`)?.[0];
        if (sameCls) return { ...edge, to_symbol: sameCls.id, resolved_via: "member" as const };
      }

      // DI field lookup (e.g. `_priceClient` -> `IPriceClient` -> `PriceClient.GetPriceAsync`)
      const diType = fromSym?.di_fields?.[receiverPart];
      if (diType) {
        // Direct concrete class match
        const directMethod = methodsByClassAndName.get(`${diType}|${methodPart}`)?.[0];
        if (directMethod) return { ...edge, to_symbol: directMethod.id, resolved_via: "member" as const };

        // Interface -> single (or first same-package) implementation class match
        const impls = implClassesByInterface.get(diType) ?? [];
        for (const implClass of impls) {
          const implMethod = methodsByClassAndName.get(`${implClass}|${methodPart}`)?.[0];
          if (implMethod) return { ...edge, to_symbol: implMethod.id, resolved_via: "di_interface" as const };
        }
      }

      // Imported class/object method (e.g. `apiClient.get(...)` where `apiClient` is imported)
      const imp = importsByFile.get(edge.file)?.named.get(receiverPart);
      if (imp) {
        const target = symsByFileAndName.get(`${imp.fromFile}|${methodPart}`)?.[0];
        if (target) return { ...edge, to_symbol: target.id, resolved_via: "import" as const };
      }
    }

    // 3. Unique exported symbol fallback within same package root
    const exportedCandidates = (exportedByName.get(methodPart) ?? []).filter(
      (s) => s.package_root === fromSym?.package_root && s.id !== edge.from_symbol,
    );
    if (exportedCandidates.length === 1) {
      return { ...edge, to_symbol: exportedCandidates[0]!.id, resolved_via: "import" as const };
    }

    return edge;
  });

  // Pass 3: HTTP Wrapper Argument Propagation
  const wrapperBySymbol = new Map(wrappers.map((w) => [w.symbol_id, w]));
  const propagatedOutbounds: SurfaceRecord[] = [];
  const resolvedWrapperFiles = new Set<string>();
  const propagatedByFileLine = new Map<string, { method: string; path: string; surface_id: string }>();
  const seenPropKey = new Set<string>();

  for (const edge of resolvedEdges) {
    if (!edge.to_symbol) continue;
    const wrapper = wrapperBySymbol.get(edge.to_symbol);
    if (!wrapper) continue;
    const rawArg = edge.arg_literals?.[wrapper.url_param_index];
    if (!rawArg) continue;
    const parsed = extractHttpPathFromLiteral(rawArg);
    if (!parsed) continue;

    const method = wrapper.method_hint ?? inferMethodFromName(edge.to_name) ?? "ANY";
    const fromSym = symById.get(edge.from_symbol);
    const pkgRoot = fromSym?.package_root ?? resolvePackageRoot(edge.file, packageRoots);
    const surfaceId = `outbound:${method}:${parsed.path}@${edge.file}#L${edge.line}`;
    const dedupeKey = `${edge.file}|${edge.line}|${method}|${parsed.path}`;
    if (seenPropKey.has(dedupeKey)) continue;
    seenPropKey.add(dedupeKey);

    resolvedWrapperFiles.add(wrapper.file);
    propagatedByFileLine.set(`${edge.file}|${edge.line}`, { method, path: parsed.path, surface_id: surfaceId });
    propagatedOutbounds.push({
      surface_id: surfaceId,
      kind: "outbound_call",
      facet: "outbound_calls",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor: "ast-wrapper-propagation",
      file: edge.file,
      lines: [edge.line, edge.line],
      ...(fromSym ? { symbol: fromSym.name } : {}),
      details: {
        method,
        path: parsed.path,
        ...(parsed.host ? { host: parsed.host } : {}),
        wrapper_symbol: wrapper.symbol_id,
      },
    });
  }

  // Pass 4: Enrich logic nodes with resolved to_symbol IDs and propagated wrapper HTTP calls, then prune
  const edgeByFromLineName = new Map<string, CallGraphEdge>();
  for (const e of resolvedEdges) {
    edgeByFromLineName.set(`${e.from_symbol}|${e.line}|${e.to_name}`, e);
  }

  const enrichAndPrune = (symId: string, file: string, nodes: readonly CallGraphLogicNode[]): CallGraphLogicNode[] => {
    const out: CallGraphLogicNode[] = [];
    for (const n of nodes) {
      if (n.kind === "call" && n.target) {
        const prop = propagatedByFileLine.get(`${file}|${n.line}`);
        if (prop) {
          out.push({
            kind: "http_call",
            line: n.line,
            target: `${prop.method} ${prop.path}`,
            surface_id: prop.surface_id,
          });
          continue;
        }
        const resolved = edgeByFromLineName.get(`${symId}|${n.line}|${n.target}`);
        if (resolved?.to_symbol) {
          out.push({ ...n, target: resolved.to_symbol });
        }
        // Drop unresolved noise calls (e.g. console.log, Array.map, Math.max)
        continue;
      }

      if (n.kind === "if" || n.kind === "try" || n.kind === "each" || n.kind === "transaction") {
        const thenNodes = n.then ? enrichAndPrune(symId, file, n.then) : [];
        const elseNodes = n.else ? enrichAndPrune(symId, file, n.else) : [];
        const finNodes = n.finally ? enrichAndPrune(symId, file, n.finally) : [];
        if (thenNodes.length > 0 || elseNodes.length > 0 || finNodes.length > 0 || n.kind === "transaction") {
          out.push({
            ...n,
            ...(thenNodes.length > 0 ? { then: thenNodes } : { then: undefined }),
            ...(elseNodes.length > 0 ? { else: elseNodes } : { else: undefined }),
            ...(finNodes.length > 0 ? { finally: finNodes } : { finally: undefined }),
          });
        }
        continue;
      }

      if (n.kind === "parallel" && n.lanes) {
        const lanes = n.lanes.map((lane) => enrichAndPrune(symId, file, lane)).filter((l) => l.length > 0);
        if (lanes.length > 0) out.push({ ...n, lanes });
        continue;
      }

      out.push(n);
    }
    return out;
  };

  const prunedLogic: Record<string, CallGraphLogicNode[]> = {};
  for (const [symId, nodes] of Object.entries(logicBySymbol)) {
    const sym = symById.get(symId);
    if (!sym) continue;
    const cleaned = enrichAndPrune(symId, sym.file, nodes);
    if (cleaned.length > 0) prunedLogic[symId] = cleaned;
  }

  // Strip undefined properties from logic nodes for clean JSON schema compliance
  const cleanJson = JSON.parse(JSON.stringify(prunedLogic)) as Record<string, CallGraphLogicNode[]>;

  // Keep only resolved inter-symbol edges (unresolved stdlib/LINQ/logging calls add ~25x bloat with zero graph value)
  const seenEdgeKey = new Set<string>();
  const keptEdges: CallGraphEdge[] = [];
  for (const e of resolvedEdges) {
    if (!e.to_symbol) continue;
    const key = `${e.from_symbol}|${e.to_symbol}|${e.line}`;
    if (seenEdgeKey.has(key)) continue;
    seenEdgeKey.add(key);
    keptEdges.push(e);
  }
  keptEdges.sort((a, b) => a.from_symbol.localeCompare(b.from_symbol) || a.line - b.line || a.to_name.localeCompare(b.to_name));

  const callGraph: CallGraphEvidence = {
    schema_version: 1,
    repo_name: repoName,
    commit,
    scanned_at: scannedAt,
    symbols: symbols.sort((a, b) => a.id.localeCompare(b.id)),
    edges: keptEdges,
    wrappers: wrappers.sort((a, b) => a.symbol_id.localeCompare(b.symbol_id)),
    logic_by_symbol: cleanJson,
  };

  return { callGraph, propagatedOutbounds, resolvedWrapperFiles };
}
