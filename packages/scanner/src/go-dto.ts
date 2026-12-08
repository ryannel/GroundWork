import fs from "node:fs";
import type { ExtractedDtoField } from "./csharp-dto.js";

export interface GoDtoDef {
  readonly name: string;
  readonly fields: readonly ExtractedDtoField[];
}

export interface GoDtoIndex {
  readonly byName: ReadonlyMap<string, readonly GoDtoDef[]>;
  /** Repo-wide map of Go handler function name -> first 80 lines of its body for cross-file route resolution. */
  readonly byFunc: ReadonlyMap<string, string>;
}

export interface GoActionContract {
  readonly parameters: readonly {
    readonly name: string;
    readonly in: "path" | "query" | "header" | "cookie";
    readonly required: boolean;
    readonly type: string;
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

const GO_PRIMITIVE_MAP: Readonly<Record<string, string>> = {
  string: "string",
  int: "integer",
  int8: "integer",
  int16: "integer",
  int32: "integer",
  int64: "integer",
  uint: "integer",
  uint8: "integer",
  uint16: "integer",
  uint32: "integer",
  uint64: "integer",
  float32: "number",
  float64: "number",
  bool: "boolean",
  "time.time": "datetime",
  "uuid.uuid": "uuid",
  any: "object",
  "interface{}": "object",
};

function normalizeGoType(raw: string): { display: string; dtoName?: string; isNullable: boolean; isArray: boolean } {
  let t = raw.trim();
  const isNullable = t.startsWith("*");
  t = t.replace(/^\*+/, "");
  if (t.startsWith("[]")) {
    const inner = normalizeGoType(t.slice(2));
    return { display: `${inner.display}[]`, dtoName: inner.dtoName, isNullable, isArray: true };
  }
  if (t.startsWith("map[")) {
    return { display: "object", isNullable, isArray: false };
  }
  const prim = GO_PRIMITIVE_MAP[t.toLowerCase()];
  if (prim) return { display: prim, isNullable, isArray: false };
  const simple = t.split(".").pop()?.replace(/[^A-Za-z0-9_]/g, "") ?? t;
  return { display: simple || "object", dtoName: simple || undefined, isNullable, isArray: false };
}

export function buildGoDtoIndex(
  files: readonly string[],
  readFile: (p: string) => string | undefined = (p) => fs.readFileSync(p, "utf8"),
): GoDtoIndex {
  const byName = new Map<string, GoDtoDef[]>();
  const byFunc = new Map<string, string>();

  for (const file of files) {
    let raw: string | undefined;
    try {
      raw = readFile(file);
    } catch {
      continue;
    }
    if (!raw || raw.length > 300_000) continue;
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const fnM = lines[i]!.match(/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (fnM && !byFunc.has(fnM[1]!)) {
        const slice = lines.slice(i, Math.min(lines.length, i + 80)).join("\n");
        if (/\.(?:Decode|ShouldBindJSON|BindJSON|ShouldBind|Bind|Unmarshal|Encode|JSON)\s*\(|json\.Unmarshal\s*\(/.test(slice)) {
          byFunc.set(fnM[1]!, slice);
        }
      }
      const m = lines[i]!.match(/^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+struct\s*\{/);
      if (!m) continue;
      const structName = m[1]!;
      const fields: ExtractedDtoField[] = [];
      let depth = 1;
      for (let j = i + 1; j < lines.length && depth > 0; j++) {
        const l = lines[j]!.replace(/\/\/.*$/, "").trim();
        for (const ch of l) {
          if (ch === "{") depth++;
          else if (ch === "}") depth--;
        }
        if (depth !== 1 || !l || l === "{" || l === "}") continue;
        // Field line: `ID string \`json:"id,omitempty"\``
        const fm = l.match(/^([A-Z][A-Za-z0-9_]*)\s+([^\s`]+)(?:\s+`([^`]*)`)?/);
        if (!fm) continue;
        const goFieldName = fm[1]!;
        const goType = fm[2]!;
        const tag = fm[3] ?? "";
        const jsonTag = tag.match(/json:"([^"]*)"/)?.[1];
        if (jsonTag === "-") continue;
        const jsonParts = jsonTag ? jsonTag.split(",") : [];
        const name = jsonParts[0] || goFieldName;
        const omitEmpty = jsonParts.includes("omitempty");
        const norm = normalizeGoType(goType);
        fields.push({
          name,
          type: norm.display,
          required: !omitEmpty && !norm.isNullable,
        });
      }
      if (fields.length > 0) {
        const list = byName.get(structName) ?? [];
        list.push({ name: structName, fields });
        byName.set(structName, list);
      }
    }
  }

  return { byName, byFunc };
}

function resolveGoDto(name: string | undefined, idx: GoDtoIndex | undefined): GoDtoDef | undefined {
  if (!name || !idx) return undefined;
  const simple = name.split(".").pop()!;
  return idx.byName.get(simple)?.[0];
}

/**
 * Extracts Go HTTP handler parameters, decoded request struct, and encoded response struct.
 * Supports both inline handler bodies and named handler functions in the same file.
 */
export function extractGoActionContract(
  fileContent: string,
  lines: readonly string[],
  routeLineIdx: number,
  httpMethod: string,
  routePath: string,
  dtoIndex: GoDtoIndex | undefined,
): GoActionContract {
  const parameters: GoActionContract["parameters"][number][] = [];
  const seenParams = new Set<string>();
  for (const pm of routePath.matchAll(/(?::([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)(?::[^}]*)?\})/g)) {
    const name = pm[1] ?? pm[2];
    if (!name || seenParams.has(name)) continue;
    seenParams.add(name);
    parameters.push({ name, in: "path", required: true, type: "string" });
  }

  // Locate handler body: either inline at routeLineIdx or a named func referenced on routeLineIdx
  const routeLine = lines[routeLineIdx] ?? "";
  let bodySlice = lines.slice(routeLineIdx, Math.min(lines.length, routeLineIdx + 70)).join("\n");
  const handlerRef = routeLine.match(/,\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)*([A-Za-z_][A-Za-z0-9_]*)\s*\)/)?.[1];
  if (handlerRef && handlerRef !== "func") {
    const fnRe = new RegExp(`func\\s+(?:\\([^)]*\\)\\s*)?${handlerRef}\\s*\\(`);
    const fnIdx = lines.findIndex((l) => fnRe.test(l));
    if (fnIdx >= 0) {
      bodySlice = lines.slice(fnIdx, Math.min(lines.length, fnIdx + 80)).join("\n");
    } else if (dtoIndex?.byFunc.has(handlerRef)) {
      bodySlice = dtoIndex.byFunc.get(handlerRef)!;
    }
  }

  let request_body: GoActionContract["request_body"];
  const responses: GoActionContract["responses"][number][] = [];
  const isMutating = httpMethod === "POST" || httpMethod === "PUT" || httpMethod === "PATCH";

  // Map local var declarations `var req CreateOrderReq` or `req := CreateOrderReq{}`
  const varTypes = new Map<string, string>();
  for (const vm of bodySlice.matchAll(/\bvar\s+([A-Za-z_][A-Za-z0-9_]*)\s+\*?([A-Za-z0-9_.]+)/g)) {
    varTypes.set(vm[1]!, vm[2]!);
  }
  for (const vm of bodySlice.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*:=\s*&?([A-Za-z0-9_.]+)\s*\{/g)) {
    varTypes.set(vm[1]!, vm[2]!);
  }

  // Request body decode: `Decode(&req)`, `ShouldBindJSON(&req)`, `BindJSON(&req)`, `Unmarshal(body, &req)`, `Bind(&req)`
  if (isMutating) {
    const decMatch =
      bodySlice.match(/\.(?:Decode|ShouldBindJSON|BindJSON|ShouldBind|Bind|Unmarshal)\s*\([^)]*&([A-Za-z_][A-Za-z0-9_]*)/) ??
      bodySlice.match(/json\.Unmarshal\s*\([^,]+,\s*&([A-Za-z_][A-Za-z0-9_]*)/);
    if (decMatch) {
      const varName = decMatch[1]!;
      const typeName = varTypes.get(varName);
      if (typeName) {
        const dto = resolveGoDto(typeName, dtoIndex);
        request_body = {
          content_type: "application/json",
          required: true,
          schema_name: typeName.split(".").pop(),
          fields: dto?.fields ?? [],
        };
      }
    }
  }

  // Response encode: `Encode(resp)`, `c.JSON(http.StatusOK, resp)`, `c.JSON(200, MyResp{...})`
  const encMatch =
    bodySlice.match(/\.Encode\s*\(\s*&?([A-Za-z_][A-Za-z0-9_.]*)/) ??
    bodySlice.match(/\.JSON\s*\(\s*[^,]+,\s*&?([A-Za-z_][A-Za-z0-9_.]*)/);
  if (encMatch) {
    const target = encMatch[1]!;
    const resolvedType = varTypes.get(target) ?? (/^[A-Z]/.test(target.split(".").pop()!) ? target : undefined);
    if (resolvedType) {
      const dto = resolveGoDto(resolvedType, dtoIndex);
      responses.push({
        status: "200",
        description: "OK",
        content_type: "application/json",
        schema_name: resolvedType.split(".").pop(),
        fields: dto?.fields ?? [],
      });
    }
  }

  // Suppress false positives when the Go file doesn't define structs locally (e.g. thin proxy/redirect)
  void fileContent;
  return { parameters, ...(request_body ? { request_body } : {}), responses };
}
