import fs from "node:fs";

export interface ExtractedDtoField {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly description?: string;
}

export interface CSharpDtoDef {
  readonly name: string;
  readonly namespace?: string;
  readonly description?: string;
  readonly fields: readonly ExtractedDtoField[];
}

export interface CSharpDtoIndex {
  readonly byName: ReadonlyMap<string, readonly CSharpDtoDef[]>;
}

export interface AspNetActionContract {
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

const CS_PRIMITIVE_MAP: Readonly<Record<string, string>> = {
  string: "string",
  char: "string",
  int: "integer",
  int32: "integer",
  int64: "integer",
  long: "integer",
  short: "integer",
  int16: "integer",
  byte: "integer",
  sbyte: "integer",
  uint: "integer",
  ulong: "integer",
  ushort: "integer",
  float: "number",
  single: "number",
  double: "number",
  decimal: "number",
  bool: "boolean",
  boolean: "boolean",
  guid: "uuid",
  datetime: "datetime",
  datetimeoffset: "datetime",
  dateonly: "date",
  timeonly: "time",
  timespan: "duration",
  uri: "uri",
  object: "object",
};

const CS_NON_BODY_TYPES = new Set([
  "cancellationtoken",
  "httpcontext",
  "httprequest",
  "httpresponse",
  "claimsprincipal",
  "iformfile",
  "iformcollection",
  "ilogger",
  "string",
  "int",
  "int32",
  "int64",
  "long",
  "short",
  "decimal",
  "double",
  "float",
  "bool",
  "boolean",
  "guid",
  "datetime",
  "datetimeoffset",
  "dateonly",
  "timeonly",
]);

const CS_GENERIC_RETURN_WRAPPERS = new Set([
  "IActionResult",
  "ActionResult",
  "Task",
  "ValueTask",
  "void",
  "HttpResponseMessage",
  "IResult",
]);

const CS_COLLECTION_WRAPPERS = new Set([
  "List",
  "IList",
  "ICollection",
  "IEnumerable",
  "IReadOnlyList",
  "IReadOnlyCollection",
  "HashSet",
  "ISet",
  "Collection",
  "Array",
]);

function normalizeCSharpType(raw: string): { display: string; baseTypeName?: string; isNullable: boolean; isCollection: boolean } {
  const trimmed = raw.trim();
  const isNullable = trimmed.endsWith("?") || /^Nullable<.+>$/.test(trimmed);
  let inner = trimmed.replace(/\?$/, "").trim();
  const nullableWrap = inner.match(/^Nullable<(.+)>$/);
  if (nullableWrap?.[1]) inner = nullableWrap[1].trim();

  // Array syntax: Foo[]
  if (inner.endsWith("[]")) {
    const elemRaw = inner.slice(0, -2).trim().replace(/\?$/, "");
    const elemNorm = normalizeCSharpType(elemRaw);
    return {
      display: `${elemNorm.display}[]`,
      baseTypeName: elemNorm.baseTypeName,
      isNullable,
      isCollection: true,
    };
  }

  // Generic collection: List<Foo>, IEnumerable<Foo>, ICollection<Foo>, etc.
  const genMatch = inner.match(/^([A-Za-z_][A-Za-z0-9_.]*)<(.+)>$/);
  if (genMatch?.[1] && genMatch[2]) {
    const outerSimple = genMatch[1].split(".").pop()!;
    const arg = genMatch[2].trim();
    if (CS_COLLECTION_WRAPPERS.has(outerSimple)) {
      const elemNorm = normalizeCSharpType(arg);
      return {
        display: `${elemNorm.display}[]`,
        baseTypeName: elemNorm.baseTypeName,
        isNullable,
        isCollection: true,
      };
    }
    if (outerSimple === "Dictionary" || outerSimple === "IDictionary" || outerSimple === "IReadOnlyDictionary") {
      return { display: "object", isNullable, isCollection: false };
    }
    return { display: outerSimple, baseTypeName: outerSimple, isNullable, isCollection: false };
  }

  const simple = inner.split(".").pop() ?? inner;
  const prim = CS_PRIMITIVE_MAP[simple.toLowerCase()];
  if (prim) {
    return { display: prim, isNullable, isCollection: false };
  }
  return { display: simple, baseTypeName: simple, isNullable, isCollection: false };
}

function extractXmlDocSummary(lines: readonly string[], beforeIdx: number): string | undefined {
  const docLines: string[] = [];
  for (let i = beforeIdx - 1; i >= Math.max(0, beforeIdx - 15); i--) {
    const t = lines[i]!.trim();
    if (t.startsWith("///")) {
      docLines.unshift(t.replace(/^\/\/\/\s?/, ""));
    } else if (t.startsWith("[") || t === "") {
      // Skip attributes or blank lines between XML doc and declaration
      if (docLines.length > 0 && t === "") break;
      continue;
    } else {
      break;
    }
  }
  if (docLines.length === 0) return undefined;
  const joined = docLines.join(" ");
  const m = joined.match(/<summary>([\s\S]*?)<\/summary>/i);
  const raw = m ? m[1]! : joined;
  const cleaned = raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || undefined;
}

function extractXmlParamDocs(lines: readonly string[], beforeIdx: number): Map<string, string> {
  const map = new Map<string, string>();
  const docLines: string[] = [];
  for (let i = beforeIdx - 1; i >= Math.max(0, beforeIdx - 25); i--) {
    const t = lines[i]!.trim();
    if (t.startsWith("///")) {
      docLines.unshift(t.replace(/^\/\/\/\s?/, ""));
    } else if (t.startsWith("[") || t === "") {
      if (docLines.length > 0 && t === "") break;
      continue;
    } else {
      break;
    }
  }
  if (docLines.length === 0) return map;
  const joined = docLines.join(" ");
  const rx = /<param\s+name="([^"]+)">([\s\S]*?)<\/param>/gi;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(joined)) !== null) {
    const cleaned = m[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (m[1] && cleaned) map.set(m[1], cleaned);
  }
  return map;
}

function findBlockEnd(lines: readonly string[], startIdx: number): number {
  let depth = 0;
  let seenOpen = false;
  for (let i = startIdx; i < lines.length; i++) {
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
  return startIdx;
}

function splitTopLevelParams(raw: string): string[] {
  const out: string[] = [];
  let cur = "";
  let angle = 0;
  let paren = 0;
  let bracket = 0;
  let inStr = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '"' && raw[i - 1] !== "\\") inStr = !inStr;
    if (!inStr) {
      if (ch === "<") angle++;
      else if (ch === ">") angle = Math.max(0, angle - 1);
      else if (ch === "(") paren++;
      else if (ch === ")") paren = Math.max(0, paren - 1);
      else if (ch === "[") bracket++;
      else if (ch === "]") bracket = Math.max(0, bracket - 1);
      else if (ch === "," && angle === 0 && paren === 0 && bracket === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Extracts C# DTO definitions (`record`, `class`, `struct`) from source text.
 */
export function extractCSharpDtosFromSource(content: string): CSharpDtoDef[] {
  const lines = content.split("\n");
  const nsMatch = content.match(/^\s*namespace\s+([A-Za-z_][A-Za-z0-9_.]*)/m);
  const namespace = nsMatch?.[1];
  const defs: CSharpDtoDef[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

    const declMatch = trimmed.match(
      /^(?:(?:public|internal)\s+)?(?:(?:sealed|partial|readonly)\s+)*(?:record(?:\s+class|\s+struct)?|class|struct)\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]+>)?/,
    );
    if (!declMatch?.[1]) continue;
    const typeName = declMatch[1];
    // Skip controllers, services, tests, exceptions, validators, handlers, middleware
    if (/(?:Controller|Service|Provider|Repository|Middleware|Startup|Program|Extension|Extensions|Helper|Helpers|Mapper|Factory|Client|Handler|Consumer|Worker|Job|Validator|Fixture|Tests?)$/i.test(typeName)) {
      continue;
    }

    const description = extractXmlDocSummary(lines, i);
    const fields: ExtractedDtoField[] = [];
    const seenFields = new Set<string>();

    // Collect header up to `{` or `;` (for positional records)
    let headerText = "";
    let headerEndIdx = i;
    let hasBody = false;
    for (let k = i; k < Math.min(lines.length, i + 12); k++) {
      const l = lines[k]!.replace(/\/\/.*$/, "");
      headerText += " " + l;
      headerEndIdx = k;
      if (l.includes("{")) {
        hasBody = true;
        break;
      }
      if (l.includes(";")) break;
    }

    // Positional record parameters: `public record Foo(string Bar, int? Baz)`
    const posMatch = headerText.match(/\brecord(?:\s+class|\s+struct)?\s+[A-Za-z_][A-Za-z0-9_]*(?:<[^>]+>)?\s*\(([\s\S]*?)\)/);
    if (posMatch?.[1]) {
      for (const rawParam of splitTopLevelParams(posMatch[1])) {
        const hasRequiredAttr = /\[Required\b/.test(rawParam);
        const cleanParam = rawParam.replace(/\[[^\]]*\]/g, "").replace(/=[\s\S]*$/, "").trim();
        const pm = cleanParam.match(/^([A-Za-z_][A-Za-z0-9_<>,.?\[\]\s]*?)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
        if (pm?.[1] && pm[2]) {
          const norm = normalizeCSharpType(pm[1]);
          const hasDefault = rawParam.includes("=");
          const required = hasRequiredAttr || (!norm.isNullable && !hasDefault);
          if (!seenFields.has(pm[2])) {
            seenFields.add(pm[2]);
            fields.push({ name: pm[2], type: norm.display, required });
          }
        }
      }
    }

    // Body properties: `public [required] Type Name { get; set/init; }`
    if (hasBody) {
      const bodyEnd = findBlockEnd(lines, headerEndIdx);
      let attrHasRequired = false;
      for (let j = headerEndIdx + 1; j < bodyEnd; j++) {
        const t = lines[j]!.trim();
        if (!t || t.startsWith("//")) continue;
        if (t.startsWith("[")) {
          if (/\[Required\b/.test(t)) attrHasRequired = true;
          continue;
        }
        // Skip nested type declarations and methods
        if (/^(?:public|private|protected|internal)\s+(?:(?:static|sealed|abstract|partial|readonly)\s+)*(?:class|record|struct|enum|interface)\b/.test(t)) {
          attrHasRequired = false;
          continue;
        }
        const propM = t.match(
          /^public\s+(?:(required|virtual|override|new)\s+)*([A-Za-z_][A-Za-z0-9_<>,.?\[\]\s]*?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/,
        );
        if (propM?.[2] && propM[3]) {
          const isRequiredKw = /\brequired\b/.test(t.slice(0, t.indexOf(propM[3])));
          const rawType = propM[2].trim();
          const propName = propM[3];
          if (rawType.startsWith("static ") || rawType.includes("(")) {
            attrHasRequired = false;
            continue;
          }
          const norm = normalizeCSharpType(rawType);
          const required = isRequiredKw || attrHasRequired || !norm.isNullable;
          const propDesc = extractXmlDocSummary(lines, j);
          if (!seenFields.has(propName)) {
            seenFields.add(propName);
            fields.push({
              name: propName,
              type: norm.display,
              required,
              ...(propDesc ? { description: propDesc } : {}),
            });
          }
        }
        attrHasRequired = false;
      }
    }

    if (fields.length > 0) {
      defs.push({
        name: typeName,
        ...(namespace ? { namespace } : {}),
        ...(description ? { description } : {}),
        fields,
      });
    }
  }

  return defs;
}

/**
 * Builds a repository-wide index of C# DTOs from all non-test `.cs` files.
 */
export function buildCSharpDtoIndex(
  csFiles: readonly string[],
  readFile?: (absPath: string) => string | undefined,
): CSharpDtoIndex {
  const byName = new Map<string, CSharpDtoDef[]>();
  for (const absFile of csFiles) {
    let content: string | undefined;
    try {
      content = readFile ? readFile(absFile) : fs.readFileSync(absFile, "utf8");
    } catch {
      continue;
    }
    if (!content) continue;
    for (const dto of extractCSharpDtosFromSource(content)) {
      const list = byName.get(dto.name) ?? [];
      list.push(dto);
      byName.set(dto.name, list);
    }
  }
  return { byName };
}

function resolveDto(
  dtoIndex: CSharpDtoIndex | undefined,
  typeName: string | undefined,
  usingNamespaces: readonly string[],
): CSharpDtoDef | undefined {
  if (!dtoIndex || !typeName) return undefined;
  const simple = typeName.replace(/\?$/, "").split(".").pop()?.trim();
  if (!simple) return undefined;
  const candidates = dtoIndex.byName.get(simple);
  if (!candidates || candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];
  // Prefer a candidate whose namespace is imported via `using ...;` in the controller file
  for (const ns of usingNamespaces) {
    const hit = candidates.find((c) => c.namespace === ns);
    if (hit) return hit;
  }
  // Prefer namespace prefix match
  for (const ns of usingNamespaces) {
    const hit = candidates.find((c) => c.namespace && (c.namespace.startsWith(ns) || ns.startsWith(c.namespace)));
    if (hit) return hit;
  }
  return candidates[0];
}

function unwrapReturnType(rawReturnType: string): { typeName?: string; isCollection: boolean } {
  let inner = rawReturnType.trim().replace(/\?$/, "");
  // Unwrap Task<...>, ValueTask<...>, ActionResult<...>
  for (let pass = 0; pass < 3; pass++) {
    const m = inner.match(/^(?:Task|ValueTask|ActionResult)<(.+)>$/);
    if (m?.[1]) {
      inner = m[1].trim().replace(/\?$/, "");
    } else {
      break;
    }
  }
  const simple = inner.split(".").pop()?.replace(/<.*$/, "").trim() ?? "";
  if (!simple || CS_GENERIC_RETURN_WRAPPERS.has(simple)) {
    return { isCollection: false };
  }
  const norm = normalizeCSharpType(inner);
  return { typeName: norm.baseTypeName ?? simple, isCollection: norm.isCollection };
}

const HTTP_STATUS_NAME_MAP: Readonly<Record<string, string>> = {
  ok: "200",
  created: "201",
  accepted: "202",
  nocontent: "204",
  badrequest: "400",
  unauthorized: "401",
  forbidden: "403",
  notfound: "404",
  conflict: "409",
  unprocessableentity: "422",
  internalservererror: "500",
};

function parseCSharpStatusCode(raw: string): string | undefined {
  const numM = raw.match(/(?:StatusCodes\.Status)?(\d{3})/);
  if (numM?.[1]) return numM[1];
  const enumM = raw.match(/HttpStatusCode\.([A-Za-z]+)/);
  if (enumM?.[1]) return HTTP_STATUS_NAME_MAP[enumM[1].toLowerCase()];
  return undefined;
}

const HTTP_STATUS_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "200": "OK",
  "201": "Created",
  "202": "Accepted",
  "204": "No Content",
  "400": "Bad Request",
  "401": "Unauthorized",
  "403": "Forbidden",
  "404": "Not Found",
  "409": "Conflict",
  "422": "Unprocessable Entity",
  "500": "Internal Server Error",
};

/**
 * Extracts ASP.NET Core action parameters, request body schema, and response schemas
 * from attributes (`[SwaggerResponse]`, `[ProducesResponseType]`, `[FromBody]`, `[FromQuery]`, etc.)
 * and the C# method signature following `[HttpPost]` / `[HttpGet]` / etc.
 */
export function extractAspNetActionContract(
  lines: readonly string[],
  attrLineIdx: number,
  httpMethod: string,
  isApiController: boolean,
  usingNamespaces: readonly string[],
  dtoIndex?: CSharpDtoIndex,
): AspNetActionContract {
  // Scan attributes around attrLineIdx (up to 6 lines before, up to 12 lines after until method signature)
  const attrBlockLines: string[] = [];
  for (let j = Math.max(0, attrLineIdx - 6); j < attrLineIdx; j++) {
    const t = lines[j]!.trim();
    if (t.startsWith("[")) attrBlockLines.push(t);
    else if (t && !t.startsWith("//") && !t.startsWith("///")) attrBlockLines.length = 0;
  }

  let sigStartIdx = -1;
  let attrBracketDepth = 0;
  let currentAttr = "";
  for (let j = attrLineIdx; j < Math.min(lines.length, attrLineIdx + 35); j++) {
    const t = lines[j]!.trim();
    if (!t || t.startsWith("//") || t.startsWith("///")) continue;
    if (attrBracketDepth > 0) {
      currentAttr += " " + t;
      for (const ch of t.replace(/"(?:\\.|[^"\\])*"/g, '""')) {
        if (ch === "[") attrBracketDepth++;
        else if (ch === "]") attrBracketDepth = Math.max(0, attrBracketDepth - 1);
      }
      if (attrBracketDepth === 0) {
        attrBlockLines.push(currentAttr);
        currentAttr = "";
      }
      continue;
    }
    if (t.startsWith("[")) {
      currentAttr = t;
      for (const ch of t.replace(/"(?:\\.|[^"\\])*"/g, '""')) {
        if (ch === "[") attrBracketDepth++;
        else if (ch === "]") attrBracketDepth = Math.max(0, attrBracketDepth - 1);
      }
      if (attrBracketDepth === 0) {
        attrBlockLines.push(currentAttr);
        currentAttr = "";
      }
      continue;
    }
    sigStartIdx = j;
    break;
  }

  // Collect full multi-line method signature up to the closing `)` of parameters
  let sigText = "";
  if (sigStartIdx >= 0) {
    let parenDepth = 0;
    let seenParen = false;
    for (let j = sigStartIdx; j < Math.min(lines.length, sigStartIdx + 12); j++) {
      const l = lines[j]!.replace(/\/\/.*$/, "");
      sigText += " " + l.trim();
      for (const ch of l) {
        if (ch === "(") {
          parenDepth++;
          seenParen = true;
        } else if (ch === ")") {
          parenDepth--;
        }
      }
      if (seenParen && parenDepth <= 0) break;
      if (l.includes("{") || l.includes("=>")) break;
    }
  }

  const paramDocs = extractXmlParamDocs(lines, attrLineIdx);
  const sigMatch = sigText.match(
    /\b(?:public|private|protected|internal)\s+(?:(?:static|virtual|override|async|sealed|new)\s+)*([A-Za-z_][A-Za-z0-9_<>,.?\[\]\s]*?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(([\s\S]*?)\)/,
  );
  const returnTypeRaw = sigMatch?.[1]?.trim();
  const actionName = sigMatch?.[2]?.trim();
  const paramsRaw = sigMatch?.[3]?.trim() ?? "";

  const parameters: Array<{
    name: string;
    in: "path" | "query" | "header" | "cookie";
    required: boolean;
    type: string;
    description?: string;
  }> = [];

  let requestBody: AspNetActionContract["request_body"];
  const methodAllowsBody = httpMethod === "POST" || httpMethod === "PUT" || httpMethod === "PATCH";

  if (paramsRaw) {
    for (const rawParam of splitTopLevelParams(paramsRaw)) {
      const hasFromBody = /\[FromBody\b/i.test(rawParam);
      const hasFromQuery = /\[FromQuery\b/i.test(rawParam);
      const hasFromHeader = /\[FromHeader\b/i.test(rawParam);
      const hasFromRoute = /\[FromRoute\b/i.test(rawParam);
      const hasFromServices = /\[FromServices\b/i.test(rawParam);
      if (hasFromServices) continue;

      const hasRequiredAttr = /\[Required\b/i.test(rawParam);
      const headerNameMatch = rawParam.match(/\[FromHeader\s*\(\s*Name\s*=\s*"([^"]+)"\s*\)\]/i);
      const queryNameMatch = rawParam.match(/\[FromQuery\s*\(\s*Name\s*=\s*"([^"]+)"\s*\)\]/i);
      const cleanParam = rawParam.replace(/\[[^\]]*\]/g, "").replace(/=[\s\S]*$/, "").trim();
      const pm = cleanParam.match(/^([A-Za-z_][A-Za-z0-9_<>,.?\[\]\s]*?)\s+([A-Za-z_][A-Za-z0-9_]*)$/);
      if (!pm?.[1] || !pm[2]) continue;

      const pTypeRaw = pm[1].trim();
      const pName = pm[2].trim();
      const norm = normalizeCSharpType(pTypeRaw);
      const simpleLower = (norm.baseTypeName ?? norm.display).toLowerCase();
      if (simpleLower === "cancellationtoken" || simpleLower === "httpcontext") continue;

      const hasDefault = rawParam.includes("=");
      const isRequired = hasRequiredAttr || (!norm.isNullable && !hasDefault);
      const desc = paramDocs.get(pName);

      if (hasFromBody || (!hasFromQuery && !hasFromHeader && !hasFromRoute && methodAllowsBody && !CS_NON_BODY_TYPES.has(simpleLower) && (isApiController || Boolean(norm.baseTypeName)))) {
        if (!requestBody) {
          const dto = resolveDto(dtoIndex, norm.baseTypeName, usingNamespaces);
          requestBody = {
            content_type: "application/json",
            required: isRequired,
            ...(norm.baseTypeName ? { schema_name: norm.baseTypeName } : {}),
            fields: dto ? [...dto.fields] : [],
          };
        }
      } else if (hasFromHeader) {
        parameters.push({
          name: headerNameMatch?.[1] ?? pName,
          in: "header",
          required: isRequired,
          type: norm.display,
          ...(desc ? { description: desc } : {}),
        });
      } else if (hasFromRoute) {
        parameters.push({
          name: pName,
          in: "path",
          required: true,
          type: norm.display,
          ...(desc ? { description: desc } : {}),
        });
      } else if (hasFromQuery || (!hasFromBody && !hasFromHeader && !hasFromRoute && CS_NON_BODY_TYPES.has(simpleLower))) {
        parameters.push({
          name: queryNameMatch?.[1] ?? pName,
          in: "query",
          required: isRequired,
          type: norm.display,
          ...(desc ? { description: desc } : {}),
        });
      }
    }
  }

  // Extract responses from [SwaggerResponse(...)] and [ProducesResponseType(...)]
  const responsesByStatus = new Map<
    string,
    {
      status: string;
      description: string;
      content_type?: string;
      schema_name?: string;
      fields: readonly ExtractedDtoField[];
    }
  >();

  for (const attr of attrBlockLines) {
    // [SwaggerResponse(200, "Success", typeof(CalculateCartResponse))]
    // [SwaggerResponse(StatusCodes.Status200OK, type: typeof(bool))]
    // [SwaggerResponse(HttpStatusCode.OK, typeof(UploadPricesResponse), Description = "Success")]
    // [SwaggerResponse(200, Type = typeof(MyDto))]
    const swCallM = attr.match(/\[SwaggerResponse\s*\(([\s\S]*)\)\s*\]/);
    if (swCallM?.[1]) {
      const inner = swCallM[1];
      const status = parseCSharpStatusCode(inner);
      if (status) {
        const typeM = inner.match(/\btypeof\s*\(\s*([^)]+?)\s*\)/);
        const descM =
          inner.match(/\bDescription\s*(?:=|:)\s*"([^"]*)"/i) ??
          inner.match(/(?:^|,)\s*"([^"]*)"/);
        const desc = descM?.[1]?.trim() || HTTP_STATUS_DESCRIPTIONS[status] || "Response";
        const rawType = typeM?.[1]?.trim();
        const norm = rawType ? normalizeCSharpType(rawType) : undefined;
        const schemaName = norm?.baseTypeName ?? (norm ? norm.display : undefined);
        const dto = norm?.baseTypeName ? resolveDto(dtoIndex, norm.baseTypeName, usingNamespaces) : undefined;
        responsesByStatus.set(status, {
          status,
          description: desc,
          ...(rawType ? { content_type: "application/json" } : {}),
          ...(schemaName ? { schema_name: schemaName } : {}),
          fields: dto ? [...dto.fields] : [],
        });
        continue;
      }
    }

    // [ProducesResponseType<CalculateCartResponse>(200)]
    const prGenM = attr.match(
      /\[ProducesResponseType\s*<\s*([^>]+)\s*>\s*\(([\s\S]*?)\)\s*\]/,
    );
    if (prGenM?.[1] && prGenM[2]) {
      const status = parseCSharpStatusCode(prGenM[2]);
      if (status) {
        const norm = normalizeCSharpType(prGenM[1].trim());
        const schemaName = norm.baseTypeName ?? norm.display;
        const dto = norm.baseTypeName ? resolveDto(dtoIndex, norm.baseTypeName, usingNamespaces) : undefined;
        responsesByStatus.set(status, {
          status,
          description: HTTP_STATUS_DESCRIPTIONS[status] || "Response",
          content_type: "application/json",
          ...(schemaName ? { schema_name: schemaName } : {}),
          fields: dto ? [...dto.fields] : [],
        });
        continue;
      }
    }

    // [ProducesResponseType(typeof(CalculateCartResponse), 200)] or [ProducesResponseType(StatusCodes.Status204NoContent)]
    const prCallM = attr.match(/\[ProducesResponseType\s*\(([\s\S]*)\)\s*\]/);
    if (prCallM?.[1]) {
      const inner = prCallM[1];
      const status = parseCSharpStatusCode(inner);
      if (status) {
        const typeM = inner.match(/\btypeof\s*\(\s*([^)]+?)\s*\)/);
        const rawType = typeM?.[1]?.trim();
        const norm = rawType ? normalizeCSharpType(rawType) : undefined;
        const schemaName = norm?.baseTypeName ?? (norm ? norm.display : undefined);
        const dto = norm?.baseTypeName ? resolveDto(dtoIndex, norm.baseTypeName, usingNamespaces) : undefined;
        responsesByStatus.set(status, {
          status,
          description: HTTP_STATUS_DESCRIPTIONS[status] || "Response",
          ...(rawType ? { content_type: "application/json" } : {}),
          ...(schemaName ? { schema_name: schemaName } : {}),
          fields: dto ? [...dto.fields] : [],
        });
      }
    }
  }

  // Fallback / enrichment from the C# method return type (e.g. `Task<CalculateCartResponse>`, `ActionResult<Foo>`)
  if (returnTypeRaw) {
    const ret = unwrapReturnType(returnTypeRaw);
    if (ret.typeName) {
      const successEntry = responsesByStatus.get("200") ?? responsesByStatus.get("201");
      if (!successEntry) {
        const dto = resolveDto(dtoIndex, ret.typeName, usingNamespaces);
        responsesByStatus.set("200", {
          status: "200",
          description: "OK",
          content_type: "application/json",
          schema_name: ret.typeName,
          fields: dto ? [...dto.fields] : [],
        });
      } else if (successEntry.fields.length === 0 && !successEntry.schema_name) {
        const dto = resolveDto(dtoIndex, ret.typeName, usingNamespaces);
        responsesByStatus.set(successEntry.status, {
          ...successEntry,
          content_type: successEntry.content_type ?? "application/json",
          schema_name: ret.typeName,
          fields: dto ? [...dto.fields] : [],
        });
      }
    }
  }

  return {
    ...(actionName ? { actionName } : {}),
    parameters,
    ...(requestBody ? { request_body: requestBody } : {}),
    responses: [...responsesByStatus.values()].sort((a, b) => Number(a.status) - Number(b.status)),
  };
}
