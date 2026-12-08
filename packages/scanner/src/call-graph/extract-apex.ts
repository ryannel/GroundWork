import type {
  CallGraphEdge,
  CallGraphLogicNode,
  CallGraphSymbol,
  HttpWrapperDef,
} from "@groundwork/schema";
import { findBraceBlockEnd as findMatchingBraceLine, findSurfaceOnLine } from "./shared.js";
import type {
  FileExtractionContext,
  FileExtractionResult,
  FileSurfaceIndex,
  LanguageCallGraphExtractor,
} from "./types.js";

// ── 3. Salesforce Apex (.cls / .trigger) Call-Graph & SOQL/DML Extractor ────

const APEX_SKIP_CALLEES = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "throw",
  "new",
  "System.debug",
  "system.debug",
  "String.valueOf",
  "String.isBlank",
  "String.isNotBlank",
  "String.isEmpty",
  "Id.valueOf",
  "Integer.valueOf",
  "Boolean.valueOf",
  "Date.today",
  "Datetime.now",
  "JSON.serialize",
  "JSON.deserialize",
  "Test.isRunningTest",
]);

const APEX_STDLIB_METHODS = new Set([
  "add", "addall", "put", "putall", "get", "set", "contains", "containskey",
  "keyset", "values", "size", "isempty", "clear", "clone", "remove", "removeend",
  "removestart", "sort", "split", "join", "trim", "tolowercase", "touppercase",
  "startswith", "endswith", "substring", "replace", "replaceall", "indexof",
  "equals", "equalsignorecase", "getvalue", "getlabel", "getpicklistvalues",
  "getsobject", "getsobjecttype", "getdescribe", "getfields", "getmap",
  "geterrors", "issuccess", "getid", "getstatuscode", "getmessage", "gettype",
  "addtag", "savelog", "debug", "info", "error", "warn", "format", "valueof",
  "tostring", "hashcode", "next", "hasnext", "iterator", "deepclone",
]);

const APEX_STDLIB_TYPES = new Set([
  "string", "integer", "boolean", "decimal", "double", "long", "date", "datetime",
  "time", "id", "object", "sobject", "blob", "map", "list", "set", "exception",
  "picklistentry", "describefieldresult", "describesobjectresult", "saveresult",
  "deleteresult", "upsertresult", "database", "system", "schema", "http",
  "httprequest", "httpresponse", "restrequest", "restresponse", "json", "matcher", "pattern",
]);

function unwrapApexType(rawType: string): string {
  const cleaned = rawType.trim();
  const mapM = cleaned.match(/^Map\s*<[^,]+,\s*([A-Za-z_][A-Za-z0-9_.]*)\s*>$/i);
  if (mapM?.[1]) return mapM[1];
  const collM = cleaned.match(/^(?:List|Set)\s*<\s*([A-Za-z_][A-Za-z0-9_.]*)\s*>$/i);
  if (collM?.[1]) return collM[1];
  return cleaned.replace(/\[\]$/, "");
}

function resolveApexExprType(
  expr: string,
  localTypes: ReadonlyMap<string, string>,
  classTypes: ReadonlyMap<string, string>,
  currentClass?: string,
): string | undefined {
  const t = expr.trim();
  if (!t) return undefined;
  if (t === "this" && currentClass) return currentClass;
  const newM = t.match(/^new\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(/i);
  if (newM?.[1]) return newM[1];
  const rootVar = t.match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\.values\(\)|\.keySet\(\))?/)?.[1];
  if (rootVar) {
    return localTypes.get(rootVar.toLowerCase()) ?? classTypes.get(rootVar.toLowerCase());
  }
  return undefined;
}

function extractApexFile(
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
  const symbols: CallGraphSymbol[] = [];
  const edges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logic: Record<string, CallGraphLogicNode[]> = {};

  // Skip @isTest classes
  if (/@istest\b/i.test(content.slice(0, 2000))) {
    return { symbols, edges, wrappers, logic };
  }

  const lines = content.split("\n");

  const parseApexBody = (
    symId: string,
    parentClass: string | undefined,
    startIdx: number,
    stopIdx: number,
    classFieldTypes: ReadonlyMap<string, string>,
    localVarTypes: Map<string, string>,
  ): CallGraphLogicNode[] => {
    const out: CallGraphLogicNode[] = [];

    for (let l = startIdx; l <= stopIdx; l++) {
      const rawLine = lines[l]!;
      const t = rawLine.trim();
      if (!t || t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue;
      const lineNum = l + 1;

      // Track local variable declarations for type resolution (e.g. `BatchableRetentionDateUpdate batch = new ...;`, `List<Lead> leads = ...;`)
      const varDecl = t.match(
        /^(?:final\s+)?((?:List|Set)\s*<[A-Za-z_][A-Za-z0-9_.]*>|Map\s*<[^,]+,\s*[A-Za-z_][A-Za-z0-9_.]*>|[A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|;)/i,
      );
      if (varDecl?.[1] && varDecl[2] && !/^(?:return|throw|insert|update|upsert|delete|undelete|merge|if|for|while|else|catch|try)$/i.test(varDecl[1])) {
        localVarTypes.set(varDecl[2].toLowerCase(), unwrapApexType(varDecl[1]));
      }

      // Control flow: if (...) { ... } [else { ... }]
      const ifM = t.match(/^if\s*\((.+)\)\s*\{?$/i);
      if (ifM?.[1] && (t.includes("{") || lines[l + 1]?.trim().startsWith("{"))) {
        const blockEnd = findMatchingBraceLine(lines, t.includes("{") ? l : l + 1);
        const thenNodes = parseApexBody(symId, parentClass, l + 1, blockEnd, classFieldTypes, new Map(localVarTypes));
        let elseNodes: CallGraphLogicNode[] = [];
        let jumpTo = blockEnd;
        const nextTrim = lines[blockEnd + 1]?.trim() ?? "";
        if (/^else\b/i.test(nextTrim) && (nextTrim.includes("{") || lines[blockEnd + 2]?.trim().startsWith("{"))) {
          const elseOpen = nextTrim.includes("{") ? blockEnd + 1 : blockEnd + 2;
          const elseEnd = findMatchingBraceLine(lines, elseOpen);
          elseNodes = parseApexBody(symId, parentClass, elseOpen + 1, elseEnd, classFieldTypes, new Map(localVarTypes));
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

      // Control flow: try { ... } catch { ... }
      if (/^try\b/i.test(t) && (t.includes("{") || lines[l + 1]?.trim().startsWith("{"))) {
        const tryOpen = t.includes("{") ? l : l + 1;
        const tryEnd = findMatchingBraceLine(lines, tryOpen);
        const tryNodes = parseApexBody(symId, parentClass, tryOpen + 1, tryEnd, classFieldTypes, new Map(localVarTypes));
        let catchNodes: CallGraphLogicNode[] = [];
        let jumpTo = tryEnd;
        const nextTrim = lines[tryEnd + 1]?.trim() ?? "";
        if (/^catch\b/i.test(nextTrim)) {
          const catchOpen = nextTrim.includes("{") ? tryEnd + 1 : tryEnd + 2;
          const catchEnd = findMatchingBraceLine(lines, catchOpen);
          catchNodes = parseApexBody(symId, parentClass, catchOpen + 1, catchEnd, classFieldTypes, new Map(localVarTypes));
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

      // Control flow: for (...) { ... }
      const forM = t.match(/^for\s*\((.+)\)\s*\{?$/i);
      if (forM?.[1] && (t.includes("{") || lines[l + 1]?.trim().startsWith("{"))) {
        const loopOpen = t.includes("{") ? l : l + 1;
        const loopEnd = findMatchingBraceLine(lines, loopOpen);
        const loopVars = new Map(localVarTypes);
        const iterDecl = forM[1].match(/^([A-Za-z_][A-Za-z0-9_.]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*:/);
        if (iterDecl?.[1] && iterDecl[2]) {
          loopVars.set(iterDecl[2].toLowerCase(), iterDecl[1]);
        }
        const bodyNodes = parseApexBody(symId, parentClass, loopOpen + 1, loopEnd, classFieldTypes, loopVars);
        if (bodyNodes.length > 0) {
          out.push({
            kind: "each",
            line: lineNum,
            end_line: loopEnd + 1,
            condition: forM[1].slice(0, 80),
            then: bodyNodes,
          });
        }
        l = loopEnd;
        continue;
      }

      // 1. Static SOQL query: `[SELECT ... FROM SObject ...]` (single or multi-line)
      if (/\[\s*SELECT\b/i.test(t) || (t.endsWith("[") && /^\s*SELECT\b/i.test(lines[l + 1] ?? ""))) {
        let soqlText = t;
        let endLine = l;
        if (!t.includes("]")) {
          for (let k = l + 1; k <= Math.min(stopIdx, l + 40); k++) {
            const nl = lines[k]!.trim();
            if (nl.startsWith("//")) continue;
            soqlText += " " + nl;
            endLine = k;
            if (nl.includes("]")) break;
          }
        }
        // Strip parenthesized subqueries `(SELECT ... FROM ChildRel)` so we capture the main FROM object
        const outerSoql = soqlText.replace(/\(\s*SELECT\b[^)]*\)/gi, " ");
        const fromM = outerSoql.match(/\bFROM\s+([A-Za-z_][A-Za-z0-9_]*)\b/i);
        if (fromM?.[1]) {
          out.push({ kind: "db_read", line: lineNum, target: `SOQL:${fromM[1]}` });
        }
        l = endLine;
        continue;
      }

      // 2. SObjectType.<Obj>.fields.<Field> metadata/picklist describe
      const descM = t.match(/\bSObjectType\.([A-Za-z_][A-Za-z0-9_]*)\.fields\.([A-Za-z_][A-Za-z0-9_]*)\b/i);
      if (descM?.[1] && descM[2]) {
        out.push({ kind: "db_read", line: lineNum, target: `SOQL-describe:${descM[1]}.${descM[2]}` });
      }

      // 3. Dynamic SOQL: Database.query(...) or Database.getQueryLocator(...)
      const dynSoqlM = t.match(/\bDatabase\.(?:query|getQueryLocator)\s*\(\s*([^)]+)\)/i);
      if (dynSoqlM?.[1]) {
        const arg = dynSoqlM[1].trim();
        const litFrom = arg.match(/\bFROM\s+([A-Za-z_][A-Za-z0-9_]*)\b/i);
        const target = litFrom?.[1] ? `SOQL:${litFrom[1]}` : `SOQL:dynamic(${arg.slice(0, 60)})`;
        out.push({ kind: "db_read", line: lineNum, target });
      }

      // 4. Database.executeBatch(batchExpr[, scopeSize])
      const execBatchM = t.match(/\bDatabase\.executeBatch\s*\(\s*([^,)]+)/i);
      if (execBatchM?.[1]) {
        const targetClass = resolveApexExprType(execBatchM[1], localVarTypes, classFieldTypes, parentClass);
        if (targetClass && targetClass !== parentClass) {
          edges.push({ from_symbol: symId, to_name: `${targetClass}.start`, file: relFile, line: lineNum });
          edges.push({ from_symbol: symId, to_name: `${targetClass}.execute`, file: relFile, line: lineNum });
          out.push({ kind: "call", line: lineNum, target: `${targetClass}.start` });
          out.push({ kind: "call", line: lineNum, target: `${targetClass}.execute` });
        }
        out.push({ kind: "call", line: lineNum, target: "Database.executeBatch" });
        continue;
      }

      // 5. System.enqueueJob(queueableExpr)
      const enqueueM = t.match(/\bSystem\.enqueueJob\s*\(\s*([^,)]+)/i);
      if (enqueueM?.[1]) {
        const targetClass = resolveApexExprType(enqueueM[1], localVarTypes, classFieldTypes, parentClass);
        if (targetClass && targetClass !== parentClass) {
          edges.push({ from_symbol: symId, to_name: `${targetClass}.execute`, file: relFile, line: lineNum });
          out.push({ kind: "call", line: lineNum, target: `${targetClass}.execute` });
        }
        out.push({ kind: "call", line: lineNum, target: "System.enqueueJob" });
        continue;
      }

      // 6. System.schedule(jobName, cronExpr, schedulableExpr)
      const schedM = t.match(/\bSystem\.schedule\s*\(\s*([^,]+),\s*([^,]+),\s*([^)]+)\)/i);
      if (schedM?.[3]) {
        const targetClass = resolveApexExprType(schedM[3], localVarTypes, classFieldTypes, parentClass);
        const cronLit = schedM[2]?.trim().replace(/^'|'$/g, "");
        if (targetClass && targetClass !== parentClass) {
          edges.push({
            from_symbol: symId,
            to_name: `${targetClass}.execute`,
            file: relFile,
            line: lineNum,
            ...(cronLit ? { arg_literals: [cronLit] } : {}),
          });
          out.push({ kind: "call", line: lineNum, target: `${targetClass}.execute` });
        }
        out.push({ kind: "call", line: lineNum, target: "System.schedule" });
        continue;
      }

      // 7. Database.<dmlOp>(expr, ...)
      const dbDmlM = t.match(/\bDatabase\.(insert|update|upsert|delete|undelete)\s*\(\s*([^,)]+)/i);
      if (dbDmlM?.[1] && dbDmlM[2]) {
        const op = dbDmlM[1].toLowerCase();
        const objType = resolveApexExprType(dbDmlM[2], localVarTypes, classFieldTypes, parentClass) ?? dbDmlM[2].trim().slice(0, 40);
        out.push({ kind: "db_write", line: lineNum, target: `DML:${op}:${objType}` });
        continue;
      }

      // 8. Standalone Apex DML: `insert expr;`, `update expr;`, `delete expr;`, `upsert expr;`, `undelete expr;`
      const stmtDmlM = t.match(/^(insert|update|upsert|delete|undelete|merge)\s+(?:as\s+(?:user|system)\s+)?([^;]+);/i);
      if (stmtDmlM?.[1] && stmtDmlM[2]) {
        const op = stmtDmlM[1].toLowerCase();
        const objType = resolveApexExprType(stmtDmlM[2], localVarTypes, classFieldTypes, parentClass) ?? stmtDmlM[2].trim().slice(0, 40);
        out.push({ kind: "db_write", line: lineNum, target: `DML:${op}:${objType}` });
        continue;
      }

      // 9. EventBus.publish(...)
      if (/\bEventBus\.publish\s*\(/i.test(t)) {
        const scannedTopic = findSurfaceOnLine(surfaceIdx, relFile, lineNum, ["topic"]);
        const chan =
          (typeof scannedTopic?.details?.channel === "string" ? scannedTopic.details.channel : undefined) ??
          "PlatformEvent";
        out.push({
          kind: "publish",
          line: lineNum,
          target: chan,
          ...(scannedTopic ? { surface_id: scannedTopic.surface_id } : {}),
        });
        continue;
      }

      // 10. HTTP callout (.setEndpoint)
      const scannedOutbound = findSurfaceOnLine(surfaceIdx, relFile, lineNum, ["outbound_call"]);
      if (scannedOutbound) {
        const method = typeof scannedOutbound.details?.method === "string" ? scannedOutbound.details.method : "HTTP";
        const targetPath = typeof scannedOutbound.details?.path === "string" ? scannedOutbound.details.path : "/";
        out.push({
          kind: "http_call",
          line: lineNum,
          target: `${method} ${targetPath}`,
          surface_id: scannedOutbound.surface_id,
        });
        continue;
      }

      // 11. throw
      const throwM = t.match(/^throw\s+(.+?);?$/i);
      if (throwM?.[1]) {
        out.push({ kind: "throw", line: lineNum, condition: throwM[1].slice(0, 120) });
        continue;
      }

      // 12. Method calls: `HelperClass.Method(...)` or `ConstructQueries(...)`
      const callRx = /\b([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\s*\(/g;
      let cm: RegExpExecArray | null;
      while ((cm = callRx.exec(t)) !== null) {
        const callee = cm[1]!;
        if (APEX_SKIP_CALLEES.has(callee)) continue;
        if (/^(?:Database|System|Nebula|Logger|Schema|JSON|String|Math|Date|Datetime|Limits|URL|EncodingUtil|Crypto|ApexPages|RestContext)\./i.test(callee)) {
          continue;
        }
        // Resolve local variable receiver to its class type if known (e.g. `helper.run()` -> `MyHelper.run`)
        let normalizedCallee = callee;
        if (callee.includes(".")) {
          const [recv, meth] = callee.split(".");
          if (recv && meth) {
            if (APEX_STDLIB_METHODS.has(meth.toLowerCase())) continue;
            const recvType = localVarTypes.get(recv.toLowerCase()) ?? classFieldTypes.get(recv.toLowerCase());
            if (recvType && APEX_STDLIB_TYPES.has(recvType.toLowerCase())) continue;
            if (recvType) {
              normalizedCallee = `${recvType}.${meth}`;
            }
          }
        }
        edges.push({ from_symbol: symId, to_name: normalizedCallee, file: relFile, line: lineNum });
        out.push({ kind: "call", line: lineNum, target: normalizedCallee });
      }
    }

    return out;
  };

  // Trigger file (.trigger)
  if (relFile.toLowerCase().endsWith(".trigger")) {
    const trigM = content.match(/\btrigger\s+([A-Za-z_][A-Za-z0-9_]*)\s+on\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)/i);
    if (trigM?.[1]) {
      const trigName = trigM[1];
      const startLineIdx = content.slice(0, trigM.index ?? 0).split("\n").length - 1;
      let openLine = -1;
      for (let k = startLineIdx; k <= Math.min(startLineIdx + 4, lines.length - 1); k++) {
        if (lines[k]!.includes("{")) {
          openLine = k;
          break;
        }
      }
      if (openLine >= 0) {
        const endIdx = findMatchingBraceLine(lines, openLine);
        const symId = `${relFile}::${trigName}`;
        symbols.push({
          id: symId,
          name: trigName,
          kind: "function",
          file: relFile,
          package_root: pkgRoot,
          lines: [startLineIdx + 1, endIdx + 1],
          exported: true,
        });
        const bodyNodes = parseApexBody(symId, undefined, openLine + 1, endIdx - 1, new Map(), new Map());
        if (bodyNodes.length > 0) logic[symId] = bodyNodes;
      }
    }
    return { symbols, edges, wrappers, logic };
  }

  // Class file (.cls)
  const classMatches: Array<{
    name: string;
    startIdx: number;
    endIdx: number;
    implementsList: string[];
    fieldTypes: Map<string, string>;
  }> = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    const cm = trimmed.match(
      /^(?:global|public|private)?\s*(?:with\s+sharing|without\s+sharing|inherited\s+sharing)?\s*(?:virtual|abstract)?\s*class\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+extends\s+[A-Za-z_][A-Za-z0-9_.]*)?(?:\s+implements\s+([^{]+))?/i,
    );
    if (!cm?.[1]) continue;
    let openLine = -1;
    for (let k = i; k <= Math.min(i + 4, lines.length - 1); k++) {
      if (lines[k]!.includes("{")) {
        openLine = k;
        break;
      }
    }
    if (openLine < 0) continue;
    const endIdx = findMatchingBraceLine(lines, openLine);
    const impls = (cm[2] ?? "")
      .split(",")
      .map((s) => s.trim().replace(/<[^>]+>/g, ""))
      .filter(Boolean);
    const fieldTypes = new Map<string, string>();
    // Scan class-level field declarations (excluding method signatures with `(`)
    for (let k = openLine + 1; k < endIdx; k++) {
      const fl = lines[k]!.trim();
      if (fl.includes("(") || fl.startsWith("//") || fl.startsWith("*")) continue;
      const fm = fl.match(
        /^(?:global|public|private|protected)?\s*(?:static\s+)?(?:final\s+)?((?:List|Set)\s*<[A-Za-z_][A-Za-z0-9_.]*>|Map\s*<[^,]+,\s*[A-Za-z_][A-Za-z0-9_.]*>|[A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|;|\{)/i,
      );
      if (fm?.[1] && fm[2]) {
        fieldTypes.set(fm[2].toLowerCase(), unwrapApexType(fm[1]));
      }
    }
    classMatches.push({
      name: cm[1],
      startIdx: openLine,
      endIdx,
      implementsList: impls,
      fieldTypes,
    });
    symbols.push({
      id: `${relFile}::${cm[1]}`,
      name: cm[1],
      kind: "class",
      file: relFile,
      package_root: pkgRoot,
      lines: [i + 1, endIdx + 1],
      ...(impls.length > 0 ? { implements: impls } : {}),
      exported: /^(?:global|public)\b/i.test(trimmed),
    });
    // Jump past outer class only if we don't need inner classes; inner classes are rare for jobs, scan top-level methods inside
    i = endIdx;
  }

  for (const ctx of classMatches) {
    const isBatchable = ctx.implementsList.some((x) => /batchable/i.test(x));
    const usedMethodNames = new Set<string>();

    for (let i = ctx.startIdx + 1; i < ctx.endIdx; i++) {
      const trimmed = lines[i]!.trim();
      if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
      // Match Apex method declaration: `(global|public|private|protected) [static] [override] <ReturnType> <MethodName>(<params>)`
      const mm = trimmed.match(
        /^(?:global|public|private|protected)\s+(?:static\s+)?(?:override\s+|virtual\s+)?(?:[A-Za-z_][A-Za-z0-9_.<>,\s]*?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/i,
      );
      if (!mm?.[1]) continue;
      let methodName = mm[1];
      if (methodName === ctx.name) continue; // skip constructor
      if (["if", "for", "while", "switch", "catch"].includes(methodName.toLowerCase())) continue;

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

      const rawParams = mm[2] ?? "";
      // Disambiguate Schedulable vs Batchable `execute` overload on classes that implement BOTH
      if (methodName.toLowerCase() === "execute" && isBatchable && /\bSchedulableContext\b/i.test(rawParams)) {
        methodName = "execute_schedulable";
      } else if (usedMethodNames.has(methodName.toLowerCase())) {
        let suffix = 2;
        while (usedMethodNames.has(`${methodName.toLowerCase()}_${suffix}`)) suffix++;
        methodName = `${methodName}_${suffix}`;
      }
      usedMethodNames.add(methodName.toLowerCase());

      // Seed local var types from method parameters
      const localVars = new Map<string, string>();
      for (const p of rawParams.split(",")) {
        const pm = p.trim().match(/^((?:List|Set)\s*<[A-Za-z_][A-Za-z0-9_.]*>|Map\s*<[^,]+,\s*[A-Za-z_][A-Za-z0-9_.]*>|[A-Za-z_][A-Za-z0-9_.]*)\s+([A-Za-z_][A-Za-z0-9_]*)$/i);
        if (pm?.[1] && pm[2]) {
          localVars.set(pm[2].toLowerCase(), unwrapApexType(pm[1]));
        }
      }

      const symId = `${relFile}::${ctx.name}.${methodName}`;
      symbols.push({
        id: symId,
        name: methodName,
        kind: "method",
        file: relFile,
        package_root: pkgRoot,
        lines: [i + 1, endIdx + 1],
        parent_class: ctx.name,
        exported: /^(?:global|public)\b/i.test(trimmed),
      });

      const bodyNodes = parseApexBody(symId, ctx.name, openLine + 1, endIdx - 1, ctx.fieldTypes, localVars);
      if (bodyNodes.length > 0) logic[symId] = bodyNodes;
      i = endIdx;
    }
  }

  return { symbols, edges, wrappers, logic };
}

export const apexCallGraphExtractor: LanguageCallGraphExtractor = {
  id: "apex",
  extensions: new Set([".cls", ".trigger"]),
  extract(ctx: FileExtractionContext): FileExtractionResult {
    return extractApexFile(ctx.relFile, ctx.content, ctx.pkgRoot, ctx.surfaceIdx);
  },
};
