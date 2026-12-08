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
  findBraceBlockEnd,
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

function resolveGoImportDir(importPath: string, fileSet: ReadonlySet<string>): string | undefined {
  const clean = importPath.replace(/^["'`]|["'`]$/g, "").trim();
  if (!clean || !clean.includes("/")) return undefined;
  const parts = clean.split("/").filter(Boolean);
  // Try longest suffix first (e.g. "internal/config" from "github.com/org/repo/internal/config")
  for (let start = 0; start < parts.length; start++) {
    const candidate = parts.slice(start).join("/");
    const prefix = `${candidate}/`;
    for (const f of fileSet) {
      if (f.endsWith(".go") && f.startsWith(prefix) && !f.slice(prefix.length).includes("/")) {
        return candidate;
      }
    }
  }
  return undefined;
}

function collectGoImportsFromTree(tree: Parser.Tree, fileSet: ReadonlySet<string>): FileImports {
  const imports: FileImports = { named: new Map() };
  for (const top of tree.rootNode.namedChildren) {
    if (top.type !== "import_declaration") continue;
    const specs: Parser.SyntaxNode[] = [];
    for (const child of top.namedChildren) {
      if (child.type === "import_spec") specs.push(child);
      else if (child.type === "import_spec_list") {
        for (const s of child.namedChildren) {
          if (s.type === "import_spec") specs.push(s);
        }
      }
    }
    for (const spec of specs) {
      const pathNode = spec.childForFieldName("path") ?? spec.namedChildren.find((c) => c.type === "interpreted_string_literal");
      if (!pathNode) continue;
      const rawPath = unquoteAstString(pathNode.text);
      const aliasNode = spec.childForFieldName("name");
      const alias = aliasNode?.text ?? path.posix.basename(rawPath);
      if (!alias || alias === "_" || alias === ".") continue;
      const dir = resolveGoImportDir(rawPath, fileSet);
      if (dir) {
        imports.named.set(alias, { fromFile: `${dir}/*`, importedName: "*" });
      }
    }
  }
  return imports;
}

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

const GO_DB_READ_METHODS = new Set([
  "Query", "QueryRow", "QueryContext", "QueryRowContext", "Get", "GetContext", "Select", "SelectContext",
  "Find", "First", "Last", "Take", "Count", "Scan",
]);
const GO_DB_WRITE_METHODS = new Set([
  "Exec", "ExecContext", "Create", "Save", "Update", "Updates", "Delete", "Insert", "Upsert",
  "PutItem", "DeleteItem", "UpdateItem",
]);
const GO_HTTP_METHODS = new Set(["Get", "Post", "PostForm", "Head", "Do", "NewRequest", "NewRequestWithContext"]);
const GO_PUBLISH_METHODS = new Set(["Publish", "Produce", "WriteMessages", "SendMessage", "Send", "Emit"]);
const GO_IGNORED_PKGS = new Set([
  "fmt", "log", "slog", "errors", "strings", "strconv", "time", "json", "context", "os", "io",
  "bytes", "math", "sort", "sync",
]);

function extractGoAstStringArgs(argList: Parser.SyntaxNode | null | undefined): (string | null)[] {
  if (!argList) return [];
  const out: (string | null)[] = [];
  for (const child of argList.namedChildren) {
    if (child.type === "interpreted_string_literal" || child.type === "raw_string_literal") {
      out.push(unquoteAstString(child.text));
    } else {
      out.push(null);
    }
  }
  return out;
}

function unwrapGoTypeName(node: Parser.SyntaxNode | null | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === "type_identifier") return node.text;
  if (node.type === "pointer_type") return unwrapGoTypeName(node.namedChildren[0]);
  if (node.type === "qualified_type") return node.childForFieldName("name")?.text ?? node.namedChildren[node.namedChildCount - 1]?.text;
  return undefined;
}

function walkGoAstNodes(
  node: Parser.SyntaxNode,
  relFile: string,
  symId: string,
  receiverVar: string | undefined,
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
      const alternative = child.childForFieldName("alternative");
      const thenNodes = consequence
        ? walkGoAstNodes(consequence, relFile, symId, receiverVar, surfaceIdx, edges, depth + 1)
        : [];
      const elseNodes = alternative
        ? walkGoAstNodes(alternative, relFile, symId, receiverVar, surfaceIdx, edges, depth + 1)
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

    if (t === "for_statement") {
      const body = child.childForFieldName("body");
      const cond = child.namedChildren.find((c) => c !== body);
      const bodyNodes = body
        ? walkGoAstNodes(body, relFile, symId, receiverVar, surfaceIdx, edges, depth + 1)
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

    if (t === "call_expression") {
      const fnNode = child.childForFieldName("function");
      const argsNode = child.childForFieldName("arguments");
      const argLits = extractGoAstStringArgs(argsNode);

      let receiver: string | undefined;
      let method: string | undefined;
      if (fnNode?.type === "selector_expression") {
        const operand = fnNode.childForFieldName("operand");
        const field = fnNode.childForFieldName("field");
        method = field?.text;
        if (operand?.type === "selector_expression") {
          // e.g. s.repo.Save(...) -> receiver = "repo" when operand.operand === receiverVar
          const innerOp = operand.childForFieldName("operand");
          const innerField = operand.childForFieldName("field");
          if (receiverVar && innerOp?.text === receiverVar && innerField) {
            receiver = innerField.text;
          } else {
            receiver = innerField?.text ?? operand.text;
          }
        } else if (operand?.type === "identifier") {
          receiver = operand.text === receiverVar ? "this" : operand.text;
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
        } else if (receiver && /(?:^http$|client|http)/i.test(receiver) && GO_HTTP_METHODS.has(method)) {
          const urlLit = argLits.find((a) => a && (a.startsWith("/") || a.startsWith("http")));
          if (urlLit) {
            const parsed = extractHttpPathFromLiteral(urlLit);
            if (parsed) {
              const httpMethod =
                argLits.find((a) => a && /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/i.test(a))?.toUpperCase() ??
                inferMethodFromName(method) ??
                "HTTP";
              out.push({ kind: "http_call", line: lineNo, target: `${httpMethod} ${parsed.path}` });
            }
          }
        }

        if (receiver && GO_PUBLISH_METHODS.has(method)) {
          const topic = argLits.find((a) => a !== null) ?? receiver;
          const topicSurf = findSurfaceOnLine(surfaceIdx, relFile, lineNo, ["topic"]);
          out.push({
            kind: "publish",
            line: lineNo,
            target: topic,
            ...(topicSurf ? { surface_id: topicSurf.surface_id } : {}),
          });
        }

        // Static SQL literals in db.Query / db.Exec / sqlx calls
        let emittedSql = false;
        for (const lit of argLits) {
          if (!lit) continue;
          for (const ref of extractSqlTableRefs(lit)) {
            out.push({ kind: ref.op, line: lineNo, target: ref.table });
            emittedSql = true;
          }
        }

        if (!emittedSql && receiver && /(?:db|tx|conn|pool|sql|gorm|repo|store|dynamo|mongo|collection)/i.test(receiver)) {
          if (GO_DB_WRITE_METHODS.has(method)) {
            out.push({ kind: "db_write", line: lineNo, target: `${receiver}.${method}` });
          } else if (GO_DB_READ_METHODS.has(method)) {
            out.push({ kind: "db_read", line: lineNo, target: `${receiver}.${method}` });
          }
        }

        if (!GO_KEYWORDS.has(method) && !GO_STDLIB_METHODS.has(method) && !(receiver && GO_IGNORED_PKGS.has(receiver))) {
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
        out.push(...walkGoAstNodes(argsNode, relFile, symId, receiverVar, surfaceIdx, edges, depth + 1));
      }
      continue;
    }

    if (child.namedChildCount > 0) {
      out.push(...walkGoAstNodes(child, relFile, symId, receiverVar, surfaceIdx, edges, depth + 1));
    }
  }

  return out;
}

function extractGoFromTree(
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
  const imports = collectGoImportsFromTree(tree, fileSet);

  // Pass A: structs and their typed fields
  const structFieldsByType = new Map<string, Record<string, string>>();
  for (const top of tree.rootNode.namedChildren) {
    if (top.type !== "type_declaration") continue;
    for (const spec of top.namedChildren) {
      if (spec.type !== "type_spec") continue;
      const typeName = spec.childForFieldName("name")?.text;
      const typeNode = spec.childForFieldName("type");
      if (!typeName || typeNode?.type !== "struct_type") continue;
      const fields: Record<string, string> = {};
      const fieldList = typeNode.namedChildren.find((c) => c.type === "field_declaration_list");
      for (const fd of fieldList?.namedChildren ?? []) {
        if (fd.type !== "field_declaration") continue;
        const fieldName = fd.childForFieldName("name")?.text;
        const fieldType = unwrapGoTypeName(fd.childForFieldName("type"));
        if (fieldName && fieldType) fields[fieldName] = fieldType;
      }
      structFieldsByType.set(typeName, fields);
      symbols.push({
        id: `${relFile}::${typeName}`,
        name: typeName,
        kind: "class",
        file: relFile,
        lines: [nodeStartLine(spec), nodeEndLine(spec)],
        package_root: pkgRoot,
        exported: /^[A-Z]/.test(typeName),
      });
    }
  }

  // Pass B: functions and receiver methods
  for (const top of tree.rootNode.namedChildren) {
    if (top.type === "method_declaration") {
      const recvList = top.childForFieldName("receiver");
      const recvDecl = recvList?.namedChildren.find((c) => c.type === "parameter_declaration");
      const receiverVar = recvDecl?.childForFieldName("name")?.text;
      const receiverType = unwrapGoTypeName(recvDecl?.childForFieldName("type"));
      const funcName = top.childForFieldName("name")?.text;
      const body = top.childForFieldName("body");
      if (!funcName || !body) continue;

      const symId = receiverType ? `${relFile}::${receiverType}.${funcName}` : `${relFile}::${funcName}`;
      const fields = receiverType ? (structFieldsByType.get(receiverType) ?? {}) : {};
      symbols.push({
        id: symId,
        name: funcName,
        kind: receiverType ? "method" : "function",
        ...(receiverType ? { parent_class: receiverType } : {}),
        file: relFile,
        lines: [nodeStartLine(top), nodeEndLine(top)],
        package_root: pkgRoot,
        exported: /^[A-Z]/.test(funcName),
        ...(Object.keys(fields).length > 0 ? { di_fields: fields } : {}),
      });
      const bodyNodes = walkGoAstNodes(body, relFile, symId, receiverVar, surfaceIdx, edges, 0);
      if (bodyNodes.length > 0) logic[symId] = bodyNodes;
    } else if (top.type === "function_declaration") {
      const funcName = top.childForFieldName("name")?.text;
      const body = top.childForFieldName("body");
      if (!funcName || !body) continue;
      const symId = `${relFile}::${funcName}`;
      symbols.push({
        id: symId,
        name: funcName,
        kind: "function",
        file: relFile,
        lines: [nodeStartLine(top), nodeEndLine(top)],
        package_root: pkgRoot,
        exported: /^[A-Z]/.test(funcName),
      });
      const bodyNodes = walkGoAstNodes(body, relFile, symId, undefined, surfaceIdx, edges, 0);
      if (bodyNodes.length > 0) logic[symId] = bodyNodes;
    }
  }

  return { symbols, edges, wrappers, logic, imports };
}

export const goCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "go",
  extensions: new Set([".go"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    if (ctx.tree) {
      return extractGoFromTree(ctx.tree, ctx.relFile, ctx.pkgRoot, ctx.fileSet, ctx.surfaceIdx);
    }
    return extractGoFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.surfaceIdx);
  },
};
