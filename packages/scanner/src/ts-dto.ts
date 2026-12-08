import fs from "node:fs";
import type { ExtractedDtoField } from "./csharp-dto.js";

export interface TsDtoDef {
  readonly name: string;
  readonly fields: readonly ExtractedDtoField[];
}

export interface TsDtoIndex {
  readonly byName: ReadonlyMap<string, readonly TsDtoDef[]>;
}

export interface TsActionContract {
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
  readonly has_untyped_body_or_response?: boolean;
}

const TS_PRIMITIVE_MAP: Readonly<Record<string, string>> = {
  string: "string",
  number: "number",
  bigint: "integer",
  boolean: "boolean",
  date: "datetime",
  any: "object",
  unknown: "object",
  object: "object",
  record: "object",
};

const TS_VOID_TYPES = new Set(["void", "undefined", "never", "null", "Response", "NextResponse"]);
const TS_RESPONSE_WRAPPERS = new Set(["Promise", "Observable", "NextResponse", "NextApiResponse", "TypedResponse"]);

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, "");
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
    if (ch === '"' || ch === "'" || ch === "`") {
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

function normalizeTsType(raw: string): { display: string; dtoName?: string; isNullable: boolean; isArray: boolean } {
  let t = raw.trim().replace(/;$/, "").trim();
  const isNullable = /\|\s*(?:null|undefined)\b/.test(t);
  t = t.replace(/\|\s*(?:null|undefined)\b/g, "").replace(/\b(?:null|undefined)\s*\|/g, "").trim();

  if (t.endsWith("[]")) {
    const inner = normalizeTsType(t.slice(0, -2));
    return { display: `${inner.display}[]`, dtoName: inner.dtoName, isNullable, isArray: true };
  }
  const arrMatch = t.match(/^(?:Array|ReadonlyArray)<\s*(.+)\s*>$/);
  if (arrMatch) {
    const inner = normalizeTsType(arrMatch[1]!);
    return { display: `${inner.display}[]`, dtoName: inner.dtoName, isNullable, isArray: true };
  }
  if (/^Record<|^\{/.test(t)) {
    return { display: "object", isNullable, isArray: false };
  }
  const base = t.split("<")[0]!.trim();
  const prim = TS_PRIMITIVE_MAP[base.toLowerCase()];
  if (prim) return { display: prim, isNullable, isArray: false };
  const simple = base.replace(/[^A-Za-z0-9_]/g, "");
  return { display: simple || "object", dtoName: simple || undefined, isNullable, isArray: false };
}

function parseTsObjectFields(bodySrc: string): ExtractedDtoField[] {
  const fields: ExtractedDtoField[] = [];
  const lines = bodySrc.split(/\r?\n/);
  let braceDepth = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (braceDepth === 0) {
      // Property declaration: `readonly foo?: string;` or `foo: Bar;` (skip methods with `(` before `:`)
      const m = line.match(
        /^(?:public\s+|private\s+|protected\s+)?(?:readonly\s+)?["']?([A-Za-z_$][A-Za-z0-9_$-]*)["']?\s*(\??)\s*:\s*([^;=]+?)(?:\s*=.*)?[;,]?$/,
      );
      if (m && !m[1]!.startsWith("@") && !line.startsWith("return ")) {
        const name = m[1]!;
        const optional = m[2] === "?";
        const typeStr = m[3]!.trim();
        if (!typeStr.startsWith("(") && !typeStr.includes("=>")) {
          const norm = normalizeTsType(typeStr);
          fields.push({
            name,
            type: norm.display,
            required: !optional && !norm.isNullable,
          });
        }
      }
    }
    for (const ch of line) {
      if (ch === "{") braceDepth++;
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    }
  }
  return fields;
}

function parseZodObjectFields(bodySrc: string): ExtractedDtoField[] {
  const fields: ExtractedDtoField[] = [];
  const lines = bodySrc.split(/\r?\n/);
  let depth = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (depth === 0) {
      const m = line.match(/^["']?([A-Za-z_$][A-Za-z0-9_$-]*)["']?\s*:\s*z\.([a-zA-Z]+)\(/);
      if (m) {
        const name = m[1]!;
        const zKind = m[2]!.toLowerCase();
        const type =
          zKind === "string" || zKind === "enum" || zKind === "literal"
            ? "string"
            : zKind === "number" || zKind === "bigint"
              ? "number"
              : zKind === "boolean"
                ? "boolean"
                : zKind === "date"
                  ? "datetime"
                  : zKind === "array"
                    ? "array"
                    : "object";
        const optional = /\.optional\s*\(|\.nullable\s*\(|\.nullish\s*\(|\.default\s*\(/.test(line);
        fields.push({ name, type, required: !optional });
      }
    }
    for (const ch of line) {
      if (ch === "{" || ch === "(") depth++;
      else if (ch === "}" || ch === ")") depth = Math.max(0, depth - 1);
    }
  }
  return fields;
}

export function buildTsDtoIndex(
  files: readonly string[],
  readFile: (p: string) => string | undefined = (p) => fs.readFileSync(p, "utf8"),
): TsDtoIndex {
  const byName = new Map<string, TsDtoDef[]>();
  const addDef = (def: TsDtoDef) => {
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
    const src = stripTsComments(raw);

    // interface Foo { ... } and class Foo { ... }
    const ifaceOrClass = /\b(?:interface|class)\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]*>)?(?:\s+extends\s+[^{]+)?(?:\s+implements\s+[^{]+)?\s*\{/g;
    let m: RegExpExecArray | null;
    while ((m = ifaceOrClass.exec(src)) !== null) {
      const name = m[1]!;
      const openIdx = src.indexOf("{", m.index + m[0].length - 1);
      if (openIdx === -1) continue;
      const body = extractMatchingBlock(src, openIdx, "{", "}");
      if (!body) continue;
      const fields = parseTsObjectFields(body);
      if (fields.length > 0) addDef({ name, fields });
    }

    // type Foo = { ... }
    const typeAlias = /\btype\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]*>)?\s*=\s*\{/g;
    while ((m = typeAlias.exec(src)) !== null) {
      const name = m[1]!;
      const openIdx = src.indexOf("{", m.index + m[0].length - 1);
      if (openIdx === -1) continue;
      const body = extractMatchingBlock(src, openIdx, "{", "}");
      if (!body) continue;
      const fields = parseTsObjectFields(body);
      if (fields.length > 0) addDef({ name, fields });
    }

    // const FooSchema = z.object({ ... })
    const zodObj = /\b(?:const|export\s+const)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*z\.object\s*\(\s*\{/g;
    while ((m = zodObj.exec(src)) !== null) {
      const name = m[1]!;
      const openIdx = src.indexOf("{", m.index + m[0].length - 1);
      if (openIdx === -1) continue;
      const body = extractMatchingBlock(src, openIdx, "{", "}");
      if (!body) continue;
      const fields = parseZodObjectFields(body);
      if (fields.length > 0) addDef({ name, fields });
    }
  }

  return { byName };
}

function resolveTsDto(name: string | undefined, idx: TsDtoIndex | undefined): TsDtoDef | undefined {
  if (!name || !idx) return undefined;
  return idx.byName.get(name)?.[0];
}

function extractPathParams(routePath: string): TsActionContract["parameters"][number][] {
  const params: TsActionContract["parameters"][number][] = [];
  const seen = new Set<string>();
  for (const m of routePath.matchAll(/(?::([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\}|\[(?:\.\.\.)?([A-Za-z_][A-Za-z0-9_]*)\])/g)) {
    const name = m[1] ?? m[2] ?? m[3];
    if (!name || seen.has(name)) continue;
    seen.add(name);
    params.push({ name, in: "path", required: true, type: "string" });
  }
  return params;
}

function unwrapTsReturnType(raw: string): { dtoName?: string; display: string; isArray: boolean; isVoid: boolean } {
  let t = raw.trim();
  for (let d = 0; d < 3; d++) {
    const lt = t.indexOf("<");
    if (lt > 0 && t.endsWith(">")) {
      const outer = t.slice(0, lt).trim();
      const inner = t.slice(lt + 1, -1).trim();
      if (TS_RESPONSE_WRAPPERS.has(outer)) {
        t = inner;
        continue;
      }
    }
    break;
  }
  const simple = t.split("<")[0]!.trim();
  if (!simple || TS_VOID_TYPES.has(simple)) return { display: "void", isArray: false, isVoid: true };
  const norm = normalizeTsType(t);
  return { dtoName: norm.dtoName, display: norm.display, isArray: norm.isArray, isVoid: false };
}

/**
 * Extracts NestJS controller method contract (`@Body()`, `@Param()`, `@Query()`, return type).
 */
export function extractNestActionContract(
  lines: readonly string[],
  decoratorLineIdx: number,
  httpMethod: string,
  routePath: string,
  dtoIndex: TsDtoIndex | undefined,
): TsActionContract {
  const parameters = extractPathParams(routePath);
  const paramSeen = new Set(parameters.map((p) => `${p.in}:${p.name}`));
  let request_body: TsActionContract["request_body"];
  const responses: TsActionContract["responses"][number][] = [];

  const maxScan = Math.min(lines.length, decoratorLineIdx + 35);
  let sigStart = -1;
  for (let idx = decoratorLineIdx + 1; idx < maxScan; idx++) {
    const t = lines[idx]!.trim();
    if (!t || t.startsWith("@") || t.startsWith("//") || t.startsWith("*")) continue;
    sigStart = idx;
    break;
  }
  if (sigStart === -1) return { parameters, responses };

  let sigBuf = "";
  let pDepth = 0;
  let seenParen = false;
  for (let idx = sigStart; idx < Math.min(lines.length, sigStart + 18); idx++) {
    const line = lines[idx]!.replace(/\/\/[^\n]*/, "");
    sigBuf += " " + line;
    for (const ch of line) {
      if (ch === "(") { pDepth++; seenParen = true; }
      else if (ch === ")") pDepth = Math.max(0, pDepth - 1);
      else if (seenParen && pDepth === 0 && ch === "{") { idx = lines.length; break; }
    }
  }

  const openParen = sigBuf.indexOf("(");
  if (openParen === -1) return { parameters, responses };
  const paramsStr = extractMatchingBlock(sigBuf, openParen, "(", ")");
  if (paramsStr === null) return { parameters, responses };
  const before = sigBuf.slice(0, openParen).trim();
  const after = sigBuf.slice(openParen + paramsStr.length + 2).trim();
  const actionName = before.match(/([A-Za-z_$][A-Za-z0-9_$]*)\s*$/)?.[1];

  // Parse `@Body() dto: CreateDto`, `@Param('id') id: string`, `@Query('q') q?: string`
  const bodyMatch = paramsStr.match(/@Body\s*\([^)]*\)\s*[A-Za-z_$][A-Za-z0-9_$]*\s*(\??)\s*:\s*([^,)]+)/);
  if (bodyMatch) {
    const norm = normalizeTsType(bodyMatch[2]!);
    const dto = resolveTsDto(norm.dtoName, dtoIndex);
    request_body = {
      content_type: "application/json",
      required: bodyMatch[1] !== "?" && !norm.isNullable,
      schema_name: norm.isArray && norm.dtoName ? `${norm.dtoName}[]` : (norm.dtoName ?? norm.display),
      fields: dto?.fields ?? [],
    };
  }
  for (const pm of paramsStr.matchAll(/@(Param|Query|Headers)\s*\(\s*(?:["']([^"']+)["'])?\s*\)\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*(\??)\s*:\s*([^,)]+)/g)) {
    const loc = pm[1] === "Param" ? "path" : pm[1] === "Query" ? "query" : "header";
    const name = pm[2] ?? pm[3]!;
    if (paramSeen.has(`${loc}:${name}`)) continue;
    paramSeen.add(`${loc}:${name}`);
    const norm = normalizeTsType(pm[5]!);
    parameters.push({ name, in: loc, required: loc === "path" || (pm[4] !== "?" && !norm.isNullable), type: norm.display });
  }

  const retMatch = after.match(/^:\s*([^{]+)/);
  if (retMatch) {
    const unwrapped = unwrapTsReturnType(retMatch[1]!);
    if (!unwrapped.isVoid) {
      const dto = resolveTsDto(unwrapped.dtoName, dtoIndex);
      responses.push({
        status: httpMethod === "POST" ? "201" : "200",
        description: httpMethod === "POST" ? "Created" : "OK",
        content_type: "application/json",
        schema_name: unwrapped.isArray && unwrapped.dtoName ? `${unwrapped.dtoName}[]` : (unwrapped.dtoName ?? unwrapped.display),
        fields: dto?.fields ?? [],
      });
    }
  }

  return { actionName, parameters, ...(request_body ? { request_body } : {}), responses };
}

/**
 * Extracts contract info from a TS/JS HTTP handler body (Next.js App/Pages Router, Express, Fastify, Hono).
 */
export function extractTsHandlerContract(
  lines: readonly string[],
  startLineIdx: number,
  httpMethod: string,
  routePath: string,
  dtoIndex: TsDtoIndex | undefined,
): TsActionContract {
  const parameters = extractPathParams(routePath);
  const windowEnd = Math.min(lines.length, startLineIdx + 80);
  const slice = lines.slice(startLineIdx, windowEnd).join("\n");
  const isMutating = httpMethod === "POST" || httpMethod === "PUT" || httpMethod === "PATCH";

  let request_body: TsActionContract["request_body"];
  const responses: TsActionContract["responses"][number][] = [];

  // 1. Typed body cast or annotation: `await req.json() as Foo`, `const body: Foo = await req.json()`, `c.req.json<Foo>()`
  const typedBodyMatch =
    slice.match(/\b(?:req|request|c\.req)\.json\s*<\s*([A-Za-z_][A-Za-z0-9_<>\[\]]*)\s*>\s*\(/) ??
    slice.match(/\b(?:req|request|c\.req)\.json\s*\(\s*\)\s+as\s+([A-Za-z_][A-Za-z0-9_<>\[\]]*)/) ??
    slice.match(/\bconst\s+[A-Za-z_$][A-Za-z0-9_$]*\s*:\s*([A-Za-z_][A-Za-z0-9_<>\[\]]*)\s*=\s*(?:await\s+)?(?:req|request|c\.req)\.(?:json\s*\(\)|body)\b/) ??
    slice.match(/\b(?:req|request)\.body\s+as\s+([A-Za-z_][A-Za-z0-9_<>\[\]]*)/);
  if (typedBodyMatch) {
    const norm = normalizeTsType(typedBodyMatch[1]!);
    const dto = resolveTsDto(norm.dtoName, dtoIndex);
    request_body = {
      content_type: "application/json",
      required: true,
      schema_name: norm.isArray && norm.dtoName ? `${norm.dtoName}[]` : (norm.dtoName ?? norm.display),
      fields: dto?.fields ?? [],
    };
  }

  // 2. Zod schema parse or validation middleware: `MySchema.parse(...)`, `parseRouteRequest(updateFooRequestSchema)`, `zValidator('json', MySchema)`
  if (!request_body && isMutating) {
    const zodMatch =
      slice.match(/\b([A-Za-z_][A-Za-z0-9_]*)\.(?:safeParse|parse|parseAsync|safeParseAsync)\s*\(/) ??
      slice.match(/\b(?:parseRouteRequest|validateRequest|validateBody|validate|zValidator)\s*\([^)]*\b([A-Za-z_][A-Za-z0-9_]*Schema)\b/);
    if (zodMatch) {
      const dto = resolveTsDto(zodMatch[1]!, dtoIndex) ?? resolveTsDto(zodMatch[1]!.replace(/Schema$/, ""), dtoIndex);
      request_body = {
        content_type: "application/json",
        required: true,
        schema_name: dto?.name ?? zodMatch[1]!,
        fields: dto?.fields ?? [],
      };
    }
  }

  // 3. Destructured body fields: `const { a, b, c } = await req.json()` or `const { a, b } = req.body`
  if (!request_body && isMutating) {
    const destrMatch = slice.match(/\b(?:const|let|var)\s*\{\s*([^}]{1,200})\}\s*=\s*(?:await\s+)?(?:req|request|c\.req)\.(?:json\s*\(\)|body)\b/);
    if (destrMatch) {
      const fieldNames = destrMatch[1]!
        .split(",")
        .map((s) => s.trim().split(/[:=]/)[0]?.trim())
        .filter((n): n is string => Boolean(n && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(n)));
      if (fieldNames.length > 0) {
        request_body = {
          content_type: "application/json",
          required: true,
          fields: fieldNames.map((name) => ({ name, type: "unknown", required: false })),
        };
      }
    }
  }

  // 4. Query params: `searchParams.get("foo")` or `req.query.foo`
  const qSeen = new Set<string>();
  for (const qm of slice.matchAll(/(?:searchParams\.get\(\s*["']([^"']+)["']\s*\)|req\.query\.([A-Za-z_$][A-Za-z0-9_$]*)|c\.req\.query\(\s*["']([^"']+)["']\s*\))/g)) {
    const qName = qm[1] ?? qm[2] ?? qm[3];
    if (!qName || qSeen.has(qName)) continue;
    qSeen.add(qName);
    parameters.push({ name: qName, in: "query", required: false, type: "string" });
  }

  // 5. Typed response: `NextResponse.json<RespType>(...)`, `NextApiResponse<RespType>`, or function return type `Promise<RespType>`
  const respTypeMatch =
    slice.match(/\bNextResponse\.json\s*<\s*([A-Za-z_][A-Za-z0-9_<>\[\]]*)\s*>/) ??
    slice.match(/\bNextApiResponse\s*<\s*([A-Za-z_][A-Za-z0-9_<>\[\]]*)\s*>/) ??
    lines[startLineIdx]?.match(/\)\s*:\s*Promise\s*<\s*(?:NextResponse\s*<\s*)?([A-Za-z_][A-Za-z0-9_<>\[\]]*)/);
  if (respTypeMatch) {
    const unwrapped = unwrapTsReturnType(respTypeMatch[1]!);
    if (!unwrapped.isVoid) {
      const dto = resolveTsDto(unwrapped.dtoName, dtoIndex);
      responses.push({
        status: "200",
        description: "OK",
        content_type: "application/json",
        schema_name: unwrapped.isArray && unwrapped.dtoName ? `${unwrapped.dtoName}[]` : (unwrapped.dtoName ?? unwrapped.display),
        fields: dto?.fields ?? [],
      });
    }
  }

  // 6. Inline JSON response object literal keys: `return NextResponse.json({ id, status })` / `res.json({ ok: true })` / `c.json({ data })`
  if (responses.length === 0) {
    const jsonLitMatch = slice.match(/\b(?:NextResponse|Response|res|reply|c)\.json\s*\(\s*\{\s*([^}]{1,200})\}/);
    if (jsonLitMatch) {
      const keys = jsonLitMatch[1]!
        .split(",")
        .map((s) => s.trim().split(":")[0]?.trim().replace(/^["']|["']$/g, ""))
        .filter((n): n is string => Boolean(n && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(n)));
      if (keys.length > 0) {
        responses.push({
          status: "200",
          description: "OK",
          content_type: "application/json",
          fields: keys.map((name) => ({ name, type: "unknown", required: true })),
        });
      }
    }
  }

  // 7. Explicit status-only responses (e.g. `new NextResponse(null, { status: 204 })`, `res.sendStatus(204)`)
  if (responses.length === 0) {
    const statusMatch =
      slice.match(/\bsendStatus\s*\(\s*(\d{3})\s*\)/) ??
      slice.match(/\bstatus\s*:\s*(200|201|202|204)\b/) ??
      slice.match(/\.status\s*\(\s*(200|201|202|204)\s*\)/);
    if (statusMatch) {
      responses.push({
        status: statusMatch[1]!,
        description: statusMatch[1] === "204" ? "No Content" : statusMatch[1] === "201" ? "Created" : "OK",
        fields: [],
      });
    }
  }

  const readsUntypedBody = !request_body && isMutating && /\b(?:req|request|c\.req)\.(?:json\s*\(|body\b|text\s*\(|formData\s*\()/.test(slice);
  const sendsUntypedJson = responses.length === 0 && /\b(?:NextResponse|Response|res|reply|c)\.json\s*\(/.test(slice);

  return {
    parameters,
    ...(request_body ? { request_body } : {}),
    responses,
    has_untyped_body_or_response: readsUntypedBody || sendsUntypedJson,
  };
}
