import fs from "node:fs";
import type { ExtractedDtoField } from "./csharp-dto.js";

export interface JavaDtoDef {
  readonly name: string;
  readonly pkg?: string;
  readonly fields: readonly ExtractedDtoField[];
}

export interface JavaDtoIndex {
  readonly byName: ReadonlyMap<string, readonly JavaDtoDef[]>;
}

export interface JavaActionContract {
  readonly actionName?: string;
  readonly parameters: readonly {
    readonly name: string;
    readonly in: "path" | "query" | "header" | "cookie";
    readonly required: boolean;
    readonly type: string;
    readonly description?: string;
  }[];
  readonly request_body?: {
    readonly content_type: string;
    readonly required: boolean;
    readonly schema_name?: string;
    readonly fields: readonly ExtractedDtoField[];
  };
  readonly responses: readonly {
    readonly status: string;
    readonly description: string;
    readonly content_type?: string;
    readonly schema_name?: string;
    readonly fields: readonly ExtractedDtoField[];
  }[];
}

const JAVA_PRIMITIVE_MAP: Readonly<Record<string, string>> = {
  string: "string",
  charsequence: "string",
  character: "string",
  char: "string",
  int: "integer",
  integer: "integer",
  long: "integer",
  short: "integer",
  byte: "integer",
  biginteger: "integer",
  float: "number",
  double: "number",
  bigdecimal: "number",
  number: "number",
  boolean: "boolean",
  bool: "boolean",
  uuid: "uuid",
  instant: "datetime",
  localdatetime: "datetime",
  offsetdatetime: "datetime",
  zoneddatetime: "datetime",
  date: "datetime",
  localdate: "date",
  localtime: "time",
  duration: "duration",
  uri: "uri",
  url: "uri",
  object: "object",
  any: "object",
  jsonnode: "object",
  objectnode: "object",
  map: "object",
};

const JAVA_NON_BODY_TYPES = new Set([
  "httpservletrequest",
  "httpservletresponse",
  "serverhttprequest",
  "serverhttpresponse",
  "serverwebexchange",
  "principal",
  "authentication",
  "jwt",
  "userdetails",
  "httpheaders",
  "multivaluemap",
  "uriinfo",
  "securitycontext",
  "containerrequestcontext",
  "asyncresponse",
  "bindingresult",
  "errors",
  "model",
  "modelmap",
  "modelandview",
  "pageable",
  "sort",
  "locale",
  "timezone",
  "multipartfile",
  "inputstream",
  "outputstream",
  "writer",
  "reader",
  "string",
  "int",
  "integer",
  "long",
  "short",
  "byte",
  "float",
  "double",
  "bigdecimal",
  "biginteger",
  "boolean",
  "uuid",
  "localdate",
  "localdatetime",
  "instant",
]);

const JAVA_RESPONSE_WRAPPERS = new Set([
  "ResponseEntity",
  "HttpEntity",
  "Mono",
  "Flux",
  "CompletableFuture",
  "CompletionStage",
  "Future",
  "Optional",
  "Uni",
  "Multi",
  "RestResponse",
  "BaseResponse",
  "ApiResponse",
  "DataResponse",
  "ListResponse",
  "UnpaginatedListResponse",
  "PaginatedListResponse",
  "ResponseWrapper",
  "Page",
  "Slice",
  "DeferredResult",
  "Callable",
]);

const JAVA_COLLECTION_WRAPPERS = new Set([
  "List",
  "ArrayList",
  "LinkedList",
  "Set",
  "HashSet",
  "LinkedHashSet",
  "Collection",
  "Iterable",
  "Sequence",
  "MutableList",
  "MutableSet",
  "Flux",
  "Multi",
  "Page",
  "Slice",
]);

const JAVA_VOID_TYPES = new Set(["void", "Void", "Unit", "Response", "ResponseEntity", "HttpEntity"]);

function stripJavaComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "");
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depthAngle = 0;
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let inStr: string | null = null;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inStr) {
      if (ch === "\\" && i + 1 < input.length) {
        i++;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      continue;
    }
    if (ch === "<") depthAngle++;
    else if (ch === ">") depthAngle = Math.max(0, depthAngle - 1);
    else if (ch === "(") depthParen++;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "{") depthBrace++;
    else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (
      ch === "," &&
      depthAngle === 0 &&
      depthParen === 0 &&
      depthBrace === 0 &&
      depthBracket === 0
    ) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  const tail = input.slice(start);
  if (tail.trim()) parts.push(tail);
  return parts;
}

function unwrapGenericArg(typeExpr: string): { outer: string; inner?: string } {
  const cleaned = typeExpr.trim().replace(/\?$/, "").trim();
  const lt = cleaned.indexOf("<");
  if (lt === -1 || !cleaned.endsWith(">")) {
    return { outer: cleaned.split(".").pop() ?? cleaned };
  }
  const outer = (cleaned.slice(0, lt).trim().split(".").pop() ?? cleaned.slice(0, lt).trim());
  const inner = cleaned.slice(lt + 1, -1).trim();
  return { outer, inner };
}

function normalizeJavaType(rawType: string): {
  display: string;
  dtoName?: string;
  isNullable: boolean;
  isArray: boolean;
} {
  let t = rawType.trim();
  const isNullable = t.endsWith("?");
  t = t.replace(/\?$/, "").trim();
  t = t.replace(/^@\w+(?:\([^)]*\))?\s+/g, "").trim();

  if (t.endsWith("[]")) {
    const inner = normalizeJavaType(t.slice(0, -2));
    return {
      display: `${inner.display}[]`,
      dtoName: inner.dtoName,
      isNullable,
      isArray: true,
    };
  }

  const { outer, inner } = unwrapGenericArg(t);
  if (JAVA_COLLECTION_WRAPPERS.has(outer) && inner) {
    const elem = normalizeJavaType(inner);
    return {
      display: `${elem.display}[]`,
      dtoName: elem.dtoName,
      isNullable,
      isArray: true,
    };
  }
  if (outer === "Optional" && inner) {
    const elem = normalizeJavaType(inner);
    return { ...elem, isNullable: true };
  }
  if (outer === "Map" || outer === "HashMap" || outer === "LinkedHashMap" || outer === "MutableMap") {
    return { display: "object", isNullable, isArray: false };
  }
  const prim = JAVA_PRIMITIVE_MAP[outer.toLowerCase()];
  if (prim) {
    return { display: prim, isNullable, isArray: false };
  }
  const simple = outer.replace(/[^A-Za-z0-9_]/g, "");
  return {
    display: simple || "object",
    dtoName: simple || undefined,
    isNullable,
    isArray: false,
  };
}

function extractMatchingBlock(src: string, openIdx: number, openChar: string, closeChar: string): string | null {
  let depth = 0;
  let inStr: string | null = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i]!;
    if (inStr) {
      if (ch === "\\" && i + 1 < src.length) {
        i++;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      continue;
    }
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return src.slice(openIdx + 1, i);
    }
  }
  return null;
}

function parseJavaFieldsFromRecordParams(paramsSrc: string): ExtractedDtoField[] {
  const fields: ExtractedDtoField[] = [];
  for (const part of splitTopLevelCommas(paramsSrc)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const isRequired = /@(?:NotNull|NotBlank|NotEmpty|NonNull)\b/.test(trimmed);
    const jsonProp = trimmed.match(/@JsonProperty\(\s*(?:value\s*=\s*)?"([^"]+)"/)?.[1];
    const schemaDesc = trimmed.match(/@Schema\([^)]*description\s*=\s*"([^"]+)"/)?.[1];
    const withoutAnnots = stripJavaAnnotations(trimmed)
      .replace(/\s+/g, " ")
      .trim();
    const m = withoutAnnots.match(/^(.+?)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
    if (!m) continue;
    const norm = normalizeJavaType(m[1]!);
    fields.push({
      name: jsonProp ?? m[2]!,
      type: norm.display,
      required: isRequired || (!norm.isNullable && /^[a-z]/.test(m[1]!.trim())),
      ...(schemaDesc ? { description: schemaDesc } : {}),
    });
  }
  return fields;
}

function stripJavaAnnotations(input: string): string {
  // Linear-time O(n) annotation stripper handling arbitrarily nested parentheses without regex backtracking.
  let out = "";
  let i = 0;
  const n = input.length;
  while (i < n) {
    if (input[i] === "@") {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_.:]/.test(input[j]!)) j++;
      if (j > i + 1) {
        let k = j;
        while (k < n && /\s/.test(input[k]!)) k++;
        if (k < n && input[k] === "(") {
          let depth = 0;
          let inStr: string | null = null;
          let esc = false;
          while (k < n) {
            const ch = input[k]!;
            if (inStr) {
              if (esc) esc = false;
              else if (ch === "\\") esc = true;
              else if (ch === inStr) inStr = null;
            } else {
              if (ch === '"' || ch === "'") inStr = ch;
              else if (ch === "(") depth++;
              else if (ch === ")") {
                depth--;
                if (depth === 0) { k++; break; }
              }
            }
            k++;
          }
          out += " ";
          i = k;
          continue;
        }
        out += " ";
        i = j;
        continue;
      }
    }
    out += input[i]!;
    i++;
  }
  return out;
}

function parseKotlinConstructorFields(paramsSrc: string): ExtractedDtoField[] {
  const fields: ExtractedDtoField[] = [];
  for (const part of splitTopLevelCommas(paramsSrc)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const jsonProp = trimmed.match(/@(?:field:)?JsonProperty\(\s*(?:value\s*=\s*)?"([^"]+)"/)?.[1];
    const schemaDesc = trimmed.match(/@(?:field:)?Schema\([^)]*description\s*=\s*"([^"]+)"/)?.[1];
    const withoutAnnots = stripJavaAnnotations(trimmed)
      .replace(/\s+/g, " ")
      .trim();
    const m = withoutAnnots.match(/^(?:override\s+)?(?:private\s+|protected\s+|internal\s+|public\s+)?(?:val|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^=]+?)(?:\s*=.*)?$/);
    if (!m) continue;
    const hasDefault = /=/.test(withoutAnnots);
    const norm = normalizeJavaType(m[2]!);
    fields.push({
      name: jsonProp ?? m[1]!,
      type: norm.display,
      required: !norm.isNullable && !hasDefault,
      ...(schemaDesc ? { description: schemaDesc } : {}),
    });
  }
  return fields;
}

function parseJavaClassFields(bodySrc: string): ExtractedDtoField[] {
  const fields: ExtractedDtoField[] = [];
  const lines = bodySrc.split(/\r?\n/);
  let braceDepth = 0;
  let pendingAnnots: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Only parse top-level class fields (braceDepth === 0)
    if (braceDepth === 0) {
      if (line.startsWith("@")) {
        pendingAnnots.push(line);
      } else {
        // Skip methods, inner classes, static/final constants
        const isDecl =
          !line.includes("(") &&
          !line.startsWith("class ") &&
          !line.startsWith("interface ") &&
          !line.startsWith("enum ") &&
          !line.startsWith("record ") &&
          !/\bstatic\b/.test(line) &&
          line.endsWith(";");
        if (isDecl) {
          const annotText = pendingAnnots.join(" ") + " " + line;
          const isRequired = /@(?:NotNull|NotBlank|NotEmpty|NonNull)\b/.test(annotText);
          const jsonProp = annotText.match(/@JsonProperty\(\s*(?:value\s*=\s*)?"([^"]+)"/)?.[1];
          const schemaDesc = annotText.match(/@Schema\([^)]*description\s*=\s*"([^"]+)"/)?.[1];
          const stripped = line
            .replace(/@[A-Za-z_][A-Za-z0-9_.]*(?:\s*\([^)]*\))?/g, " ")
            .replace(/\b(?:private|protected|public|final|transient|volatile)\b/g, " ")
            .replace(/\s*=.*$/, "")
            .replace(/;\s*$/, "")
            .replace(/\s+/g, " ")
            .trim();
          const m = stripped.match(/^(.+?)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
          if (m && !m[1]!.includes("=") && !/\b(?:return|throw|new)\b/.test(m[1]!)) {
            const norm = normalizeJavaType(m[1]!);
            fields.push({
              name: jsonProp ?? m[2]!,
              type: norm.display,
              required: isRequired || (!norm.isNullable && /^[a-z]/.test(m[1]!.trim())),
              ...(schemaDesc ? { description: schemaDesc } : {}),
            });
          }
        }
        pendingAnnots = [];
      }
    }

    for (const ch of line) {
      if (ch === "{") braceDepth++;
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    }
  }
  return fields;
}

export function buildJavaDtoIndex(
  files: readonly string[],
  readFile: (p: string) => string | undefined = (p) => fs.readFileSync(p, "utf8"),
): JavaDtoIndex {
  const byName = new Map<string, JavaDtoDef[]>();
  const addDef = (def: JavaDtoDef) => {
    if (def.fields.length === 0) return;
    const list = byName.get(def.name) ?? [];
    list.push(def);
    byName.set(def.name, list);
  };

  for (const file of files) {
    let raw: string | undefined;
    try {
      raw = readFile(file);
    } catch {
      continue;
    }
    if (!raw || raw.length > 300_000) continue;
    const isKotlin = file.endsWith(".kt") || file.endsWith(".kts");
    const src = stripJavaComments(raw);
    const pkg = src.match(/^\s*package\s+([A-Za-z0-9_.]+)/m)?.[1];

    if (isKotlin) {
      const ktDecl = /\b(?:data\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]*>)?\s*(?:@[A-Za-z_][\w.]*\s*)?(?:constructor\s*)?\(/g;
      let m: RegExpExecArray | null;
      while ((m = ktDecl.exec(src)) !== null) {
        const name = m[1]!;
        const openIdx = src.indexOf("(", m.index + m[0].length - 1);
        if (openIdx === -1) continue;
        const params = extractMatchingBlock(src, openIdx, "(", ")");
        if (!params) continue;
        const fields = parseKotlinConstructorFields(params);
        if (fields.length > 0) addDef({ name, pkg, fields });
      }
      continue;
    }

    // Java records: `record Foo(String a, int b) { ... }`
    const recDecl = /\brecord\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]*>)?\s*\(/g;
    let rm: RegExpExecArray | null;
    while ((rm = recDecl.exec(src)) !== null) {
      const name = rm[1]!;
      const openIdx = src.indexOf("(", rm.index + rm[0].length - 1);
      if (openIdx === -1) continue;
      const params = extractMatchingBlock(src, openIdx, "(", ")");
      if (!params) continue;
      const fields = parseJavaFieldsFromRecordParams(params);
      if (fields.length > 0) addDef({ name, pkg, fields });
    }

    // Java classes: `class Foo { ... }`
    const clsDecl = /\bclass\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]*>)?(?:\s+extends\s+[^{]+)?(?:\s+implements\s+[^{]+)?\s*\{/g;
    let cm: RegExpExecArray | null;
    while ((cm = clsDecl.exec(src)) !== null) {
      const name = cm[1]!;
      const openIdx = src.indexOf("{", cm.index + cm[0].length - 1);
      if (openIdx === -1) continue;
      const body = extractMatchingBlock(src, openIdx, "{", "}");
      if (!body) continue;
      const fields = parseJavaClassFields(body);
      if (fields.length > 0) addDef({ name, pkg, fields });
    }
  }

  return { byName };
}

function resolveJavaDto(
  dtoName: string | undefined,
  imports: readonly string[],
  dtoIndex: JavaDtoIndex | undefined,
): JavaDtoDef | undefined {
  if (!dtoName || !dtoIndex) return undefined;
  const candidates = dtoIndex.byName.get(dtoName);
  if (!candidates || candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];
  for (const imp of imports) {
    for (const c of candidates) {
      if (c.pkg && (imp === `${c.pkg}.${c.name}` || imp === `${c.pkg}.*`)) return c;
    }
  }
  return candidates[0];
}

function unwrapJavaReturnType(rawReturn: string): { dtoName?: string; display: string; isArray: boolean; isVoid: boolean } {
  let t = rawReturn.trim();
  for (let depth = 0; depth < 4; depth++) {
    const { outer, inner } = unwrapGenericArg(t);
    if (JAVA_RESPONSE_WRAPPERS.has(outer) && inner) {
      if (JAVA_COLLECTION_WRAPPERS.has(outer)) {
        const elem = normalizeJavaType(inner);
        return { dtoName: elem.dtoName, display: `${elem.display}[]`, isArray: true, isVoid: false };
      }
      t = inner;
      continue;
    }
    break;
  }
  const cleaned = t.replace(/\?$/, "").trim();
  const simple = cleaned.split("<")[0]!.split(".").pop() ?? cleaned;
  if (!simple || JAVA_VOID_TYPES.has(simple) || simple === "?") {
    return { display: "void", isArray: false, isVoid: true };
  }
  const norm = normalizeJavaType(cleaned);
  return { dtoName: norm.dtoName, display: norm.display, isArray: norm.isArray, isVoid: false };
}

function parseJavaApiResponses(
  annotBlock: string,
  imports: readonly string[],
  dtoIndex: JavaDtoIndex | undefined,
): JavaActionContract["responses"][number][] {
  const results: JavaActionContract["responses"][number][] = [];
  const seen = new Set<string>();
  const re = /@ApiResponse\s*\(|@APIResponse\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(annotBlock)) !== null) {
    const openIdx = annotBlock.indexOf("(", m.index);
    if (openIdx === -1) continue;
    const inside = extractMatchingBlock(annotBlock, openIdx, "(", ")");
    if (!inside) continue;
    const code = inside.match(/responseCode\s*=\s*"(\d{3})"/)?.[1];
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const desc = inside.match(/description\s*=\s*"([^"]*)"/)?.[1] ?? (code.startsWith("2") ? "OK" : "Error");
    const implType = inside.match(/implementation\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\.(?:class|java)/)?.[1];
    const dto = resolveJavaDto(implType, imports, dtoIndex);
    results.push({
      status: code,
      description: desc,
      ...(implType ? { content_type: "application/json", schema_name: implType } : {}),
      fields: dto?.fields ?? [],
    });
  }
  return results;
}

/**
 * Extracts parameters, request_body, and responses from a Spring Web or JAX-RS
 * controller/interface method starting at or just after `mappingLineIdx`.
 */
export function extractJavaActionContract(
  lines: readonly string[],
  mappingLineIdx: number,
  httpMethod: string,
  isKotlin: boolean,
  isJaxRs: boolean,
  imports: readonly string[],
  dtoIndex: JavaDtoIndex | undefined,
): JavaActionContract {
  const maxScan = Math.min(lines.length, mappingLineIdx + 70);
  // Also look slightly above mappingLineIdx for @ApiResponse / @ResponseStatus placed before @PostMapping
  const annotStart = Math.max(0, mappingLineIdx - 12);
  let sigStart = -1;
  let annotParenDepth = 0;

  for (let idx = mappingLineIdx; idx < maxScan; idx++) {
    const raw = lines[idx]!;
    const t = raw.trim();
    if (!t || t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue;
    if (idx > mappingLineIdx && annotParenDepth === 0 && /^(?:class|interface|record|enum)\b/.test(t)) break;

    if (annotParenDepth > 0) {
      for (const ch of t) {
        if (ch === "(") annotParenDepth++;
        else if (ch === ")") annotParenDepth = Math.max(0, annotParenDepth - 1);
      }
      continue;
    }

    if (t.startsWith("@")) {
      for (const ch of t) {
        if (ch === "(") annotParenDepth++;
        else if (ch === ")") annotParenDepth = Math.max(0, annotParenDepth - 1);
      }
      continue;
    }

    sigStart = idx;
    break;
  }

  if (sigStart === -1) {
    return { parameters: [], responses: [] };
  }

  // Collect full method signature up to `{`, `;`, or `=` (Kotlin single-expression) at paren depth 0
  let sigBuf = "";
  let pDepth = 0;
  let seenOpenParen = false;
  for (let idx = sigStart; idx < Math.min(lines.length, sigStart + 20); idx++) {
    const line = lines[idx]!.replace(/\/\/[^\n]*/, "");
    sigBuf += " " + line;
    for (const ch of line) {
      if (ch === "(") {
        pDepth++;
        seenOpenParen = true;
      } else if (ch === ")") {
        pDepth = Math.max(0, pDepth - 1);
      } else if (seenOpenParen && pDepth === 0 && (ch === "{" || ch === ";" || (isKotlin && ch === "="))) {
        idx = lines.length;
        break;
      }
    }
  }

  const annotBlock = lines.slice(annotStart, sigStart).join("\n");
  const openParenIdx = sigBuf.indexOf("(");
  if (openParenIdx === -1) return { parameters: [], responses: [] };
  const paramsStr = extractMatchingBlock(sigBuf, openParenIdx, "(", ")");
  if (paramsStr === null) return { parameters: [], responses: [] };
  const closeParenIdx = openParenIdx + paramsStr.length + 1;
  const beforeParen = sigBuf.slice(0, openParenIdx).trim();
  const afterParen = sigBuf.slice(closeParenIdx + 1).trim();

  let actionName: string | undefined;
  let returnTypeRaw = "";

  if (isKotlin) {
    const fnMatch = beforeParen.match(/\bfun\s+(?:<[^>]+>\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*$/);
    if (!fnMatch) return { parameters: [], responses: [] };
    actionName = fnMatch[1];
    const retMatch = afterParen.match(/^:\s*([^={]+)/);
    returnTypeRaw = retMatch?.[1]?.trim() ?? "";
  } else {
    const cleanedBefore = beforeParen
      .replace(/@[A-Za-z_][A-Za-z0-9_.]*(?:\s*\([^)]*\))?/g, " ")
      .replace(/\b(?:public|protected|private|default|abstract|static|final|synchronized)\b/g, " ")
      .replace(/^\s*<[^>]+>\s+/, "") // method-level type params `<T> ResponseEntity<T>`
      .replace(/\s+/g, " ")
      .trim();
    const m = cleanedBefore.match(/^(.+?)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
    if (!m) return { parameters: [], responses: [] };
    returnTypeRaw = m[1]!.trim();
    actionName = m[2];
  }

  const parameters: JavaActionContract["parameters"][number][] = [];
  let request_body: JavaActionContract["request_body"];
  const isMutating = httpMethod === "POST" || httpMethod === "PUT" || httpMethod === "PATCH";

  for (const rawParam of splitTopLevelCommas(paramsStr)) {
    const p = rawParam.trim();
    if (!p) continue;
    const isBodyAnnot = /@(?:RequestBody|Argument)\b/.test(p);
    const isPathAnnot = /@(?:PathVariable|PathParam)\b/.test(p);
    const isQueryAnnot = /@(?:RequestParam|QueryParam)\b/.test(p);
    const isHeaderAnnot = /@(?:RequestHeader|HeaderParam)\b/.test(p);
    const isCookieAnnot = /@(?:CookieValue|CookieParam)\b/.test(p);
    const isExplicitRequiredFalse = /required\s*=\s*false/.test(p);

    const annotName = p.match(/@(?:PathVariable|PathParam|RequestParam|QueryParam|RequestHeader|HeaderParam|CookieValue|CookieParam)\(\s*(?:(?:value|name)\s*=\s*)?"([^"]+)"/)?.[1];

    const stripped = stripJavaAnnotations(p)
      .replace(/\b(?:final)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    let paramName = "";
    let paramTypeRaw = "";
    if (isKotlin) {
      const km = stripped.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^=]+?)(?:\s*=.*)?$/);
      if (!km) continue;
      paramName = km[1]!;
      paramTypeRaw = km[2]!.trim();
    } else {
      const jm = stripped.match(/^(.+?)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
      if (!jm) continue;
      paramTypeRaw = jm[1]!.trim();
      paramName = jm[2]!;
    }

    const norm = normalizeJavaType(paramTypeRaw);
    const baseLower = (norm.dtoName ?? norm.display.replace(/\[\]$/, "")).toLowerCase();

    if (isPathAnnot) {
      parameters.push({
        name: annotName ?? paramName,
        in: "path",
        required: true,
        type: norm.display,
      });
    } else if (isQueryAnnot) {
      parameters.push({
        name: annotName ?? paramName,
        in: "query",
        required: !isExplicitRequiredFalse && !norm.isNullable && !/=/.test(stripped),
        type: norm.display,
      });
    } else if (isHeaderAnnot) {
      parameters.push({
        name: annotName ?? paramName,
        in: "header",
        required: !isExplicitRequiredFalse && !norm.isNullable,
        type: norm.display,
      });
    } else if (isCookieAnnot) {
      parameters.push({
        name: annotName ?? paramName,
        in: "cookie",
        required: !isExplicitRequiredFalse && !norm.isNullable,
        type: norm.display,
      });
    } else if (isBodyAnnot || (isJaxRs && isMutating && !JAVA_NON_BODY_TYPES.has(baseLower))) {
      const dto = resolveJavaDto(norm.dtoName, imports, dtoIndex);
      request_body = {
        content_type: "application/json",
        required: !isExplicitRequiredFalse && !norm.isNullable,
        schema_name: norm.isArray && norm.dtoName ? `${norm.dtoName}[]` : (norm.dtoName ?? norm.display),
        fields: dto?.fields ?? [],
      };
    }
  }

  // Responses: combine @ApiResponse annotations + return type
  const responses = parseJavaApiResponses(annotBlock, imports, dtoIndex);
  const unwrappedReturn = unwrapJavaReturnType(returnTypeRaw);
  const statusFromAnnot = annotBlock.match(/@ResponseStatus\(\s*(?:(?:value|code)\s*=\s*)?HttpStatus\.([A-Z_]+)/)?.[1];
  const defaultStatus =
    statusFromAnnot === "CREATED"
      ? "201"
      : statusFromAnnot === "ACCEPTED"
        ? "202"
        : statusFromAnnot === "NO_CONTENT"
          ? "204"
          : httpMethod === "POST"
            ? "200"
            : "200";

  if (!unwrappedReturn.isVoid) {
    const dto = resolveJavaDto(unwrappedReturn.dtoName, imports, dtoIndex);
    const schemaName = unwrappedReturn.isArray && unwrappedReturn.dtoName
      ? `${unwrappedReturn.dtoName}[]`
      : (unwrappedReturn.dtoName ?? unwrappedReturn.display);
    const existing2xx = responses.find((r) => r.status.startsWith("2"));
    if (existing2xx) {
      if (!existing2xx.schema_name) {
        const idx = responses.indexOf(existing2xx);
        responses[idx] = {
          ...existing2xx,
          content_type: "application/json",
          schema_name: schemaName,
          fields: dto?.fields ?? [],
        };
      }
    } else {
      responses.unshift({
        status: defaultStatus,
        description: defaultStatus === "201" ? "Created" : "OK",
        content_type: "application/json",
        schema_name: schemaName,
        fields: dto?.fields ?? [],
      });
    }
  }

  return {
    actionName,
    parameters,
    ...(request_body ? { request_body } : {}),
    responses,
  };
}
