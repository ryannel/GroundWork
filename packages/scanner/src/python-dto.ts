import fs from "node:fs";
import type { ExtractedDtoField } from "./csharp-dto.js";

export interface PythonDtoDef {
  readonly name: string;
  readonly fields: readonly ExtractedDtoField[];
}

export interface PythonDtoIndex {
  readonly byName: ReadonlyMap<string, readonly PythonDtoDef[]>;
}

export interface PythonActionContract {
  readonly actionName?: string;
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

const PY_PRIMITIVE_MAP: Readonly<Record<string, string>> = {
  str: "string",
  int: "integer",
  float: "number",
  decimal: "number",
  bool: "boolean",
  uuid: "uuid",
  datetime: "datetime",
  date: "date",
  time: "time",
  dict: "object",
  any: "object",
};

const PY_NON_BODY_TYPES = new Set([
  "request",
  "response",
  "backgroundtasks",
  "websocket",
  "session",
  "asyncsession",
  "uploadfile",
  "str",
  "int",
  "float",
  "bool",
  "uuid",
  "date",
  "datetime",
]);

function normalizePyType(raw: string): { display: string; dtoName?: string; isNullable: boolean; isArray: boolean } {
  let t = raw.trim();
  let isNullable = false;
  const opt = t.match(/^Optional\[(.+)\]$/);
  if (opt) {
    isNullable = true;
    t = opt[1]!.trim();
  }
  if (/\|\s*None\b/.test(t)) {
    isNullable = true;
    t = t.replace(/\|\s*None\b/g, "").trim();
  }
  const listM = t.match(/^(?:list|List|Sequence)\[(.+)\]$/);
  if (listM) {
    const inner = normalizePyType(listM[1]!);
    return { display: `${inner.display}[]`, dtoName: inner.dtoName, isNullable, isArray: true };
  }
  const simple = t.split("[")[0]!.split(".").pop()?.trim() ?? t;
  const prim = PY_PRIMITIVE_MAP[simple.toLowerCase()];
  if (prim) return { display: prim, isNullable, isArray: false };
  return { display: simple || "object", dtoName: simple || undefined, isNullable, isArray: false };
}

export function buildPythonDtoIndex(
  files: readonly string[],
  readFile: (p: string) => string | undefined = (p) => fs.readFileSync(p, "utf8"),
): PythonDtoIndex {
  const byName = new Map<string, PythonDtoDef[]>();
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
      const m = lines[i]!.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*:/);
      if (!m) continue;
      const clsName = m[1]!;
      const bases = m[2]!;
      if (!/\b(?:BaseModel|TypedDict|SQLModel|Schema|BaseSettings)\b/.test(bases) && !/@dataclass/.test(lines[i - 1] ?? "")) {
        continue;
      }
      const fields: ExtractedDtoField[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j]!;
        if (l.trim() && !/^\s+/.test(l)) break;
        const trimmed = l.trim();
        if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("def ") || trimmed.startsWith("async def ") || trimmed.startsWith("class ") || trimmed.startsWith("@")) continue;
        const fm = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([^=#]+?)(?:\s*=\s*(.+))?$/);
        if (!fm || fm[1]!.startsWith("_") || fm[1] === "model_config") continue;
        const norm = normalizePyType(fm[2]!);
        const hasDefault = Boolean(fm[3] && !/^Field\(\s*\.\.\./.test(fm[3].trim()));
        fields.push({
          name: fm[1]!,
          type: norm.display,
          required: !norm.isNullable && !hasDefault,
        });
      }
      if (fields.length > 0) {
        const list = byName.get(clsName) ?? [];
        list.push({ name: clsName, fields });
        byName.set(clsName, list);
      }
    }
  }
  return { byName };
}

export function extractFastApiActionContract(
  lines: readonly string[],
  decoratorLineIdx: number,
  httpMethod: string,
  routePath: string,
  dtoIndex: PythonDtoIndex | undefined,
): PythonActionContract {
  const parameters: PythonActionContract["parameters"][number][] = [];
  const pathParamNames = new Set<string>();
  for (const pm of routePath.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)(?::[^}]*)?\}/g)) {
    pathParamNames.add(pm[1]!);
    parameters.push({ name: pm[1]!, in: "path", required: true, type: "string" });
  }

  const decoratorBlock = lines.slice(decoratorLineIdx, Math.min(lines.length, decoratorLineIdx + 8)).join(" ");
  let defIdx = -1;
  for (let i = decoratorLineIdx + 1; i < Math.min(lines.length, decoratorLineIdx + 12); i++) {
    if (/^\s*(?:async\s+)?def\s+/.test(lines[i]!)) {
      defIdx = i;
      break;
    }
  }
  if (defIdx === -1) return { parameters, responses: [] };

  let sigBuf = "";
  for (let i = defIdx; i < Math.min(lines.length, defIdx + 15); i++) {
    sigBuf += " " + lines[i]!.replace(/#.*$/, "");
    if (lines[i]!.includes("):") || /->\s*[^:]+:/.test(sigBuf)) break;
  }

  const fnMatch = sigBuf.match(/\bdef\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*?)\)(?:\s*->\s*([^:]+))?\s*:/);
  if (!fnMatch) return { parameters, responses: [] };
  const actionName = fnMatch[1];
  const paramsStr = fnMatch[2] ?? "";
  const returnTypeRaw = fnMatch[3]?.trim();

  let request_body: PythonActionContract["request_body"];
  const responses: PythonActionContract["responses"][number][] = [];
  const isMutating = httpMethod === "POST" || httpMethod === "PUT" || httpMethod === "PATCH";

  for (const rawP of paramsStr.split(",")) {
    const p = rawP.trim();
    if (!p || p === "self" || p === "cls" || p.includes("Depends(")) continue;
    const pm = p.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^=]+?)(?:\s*=\s*(.+))?$/);
    if (!pm) continue;
    const name = pm[1]!;
    const norm = normalizePyType(pm[2]!);
    const defVal = pm[3]?.trim();
    const baseLower = (norm.dtoName ?? norm.display.replace(/\[\]$/, "")).toLowerCase();

    if (pathParamNames.has(name)) continue;
    if (isMutating && !PY_NON_BODY_TYPES.has(baseLower) && (norm.dtoName || /Body\(/.test(defVal ?? ""))) {
      const dto = norm.dtoName ? dtoIndex?.byName.get(norm.dtoName)?.[0] : undefined;
      request_body = {
        content_type: "application/json",
        required: !norm.isNullable && !defVal,
        schema_name: norm.isArray && norm.dtoName ? `${norm.dtoName}[]` : (norm.dtoName ?? norm.display),
        fields: dto?.fields ?? [],
      };
    } else if (!PY_NON_BODY_TYPES.has(baseLower) || ["str", "int", "float", "bool", "uuid"].includes(baseLower)) {
      parameters.push({
        name,
        in: "query",
        required: !norm.isNullable && !defVal,
        type: norm.display,
      });
    }
  }

  const respModelName = decoratorBlock.match(/response_model\s*=\s*([A-Za-z0-9_.\[\]]+)/)?.[1];
  const respRaw = respModelName ?? returnTypeRaw;
  if (respRaw && respRaw !== "None") {
    const norm = normalizePyType(respRaw);
    const dto = norm.dtoName ? dtoIndex?.byName.get(norm.dtoName)?.[0] : undefined;
    responses.push({
      status: httpMethod === "POST" ? "201" : "200",
      description: httpMethod === "POST" ? "Created" : "OK",
      content_type: "application/json",
      schema_name: norm.isArray && norm.dtoName ? `${norm.dtoName}[]` : (norm.dtoName ?? norm.display),
      fields: dto?.fields ?? [],
    });
  }

  return { actionName, parameters, ...(request_body ? { request_body } : {}), responses };
}

/**
 * Extracts Flask route parameters (`request.args.get(...)`) and JSON body fields (`data["field"]` / `data.get("field")`).
 */
export function extractFlaskActionContract(
  lines: readonly string[],
  decoratorLineIdx: number,
  httpMethod: string,
  routePath: string,
): PythonActionContract {
  const parameters: PythonActionContract["parameters"][number][] = [];
  const seenParams = new Set<string>();
  for (const pm of routePath.matchAll(/<(?:[a-zA-Z_]+:)?([A-Za-z_][A-Za-z0-9_]*)>/g)) {
    const name = pm[1]!;
    if (seenParams.has(`path:${name}`)) continue;
    seenParams.add(`path:${name}`);
    parameters.push({ name, in: "path", required: true, type: "string" });
  }

  let defIdx = -1;
  let actionName: string | undefined;
  for (let i = decoratorLineIdx + 1; i < Math.min(lines.length, decoratorLineIdx + 12); i++) {
    const m = lines[i]!.match(/^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
    if (m) { defIdx = i; actionName = m[1]; break; }
  }
  if (defIdx === -1) return { parameters, responses: [] };

  const body = lines.slice(defIdx, Math.min(lines.length, defIdx + 60)).join("\n");
  for (const qm of body.matchAll(/request\.args\.get\(\s*["']([^"']+)["']/g)) {
    const name = qm[1]!;
    if (seenParams.has(`query:${name}`)) continue;
    seenParams.add(`query:${name}`);
    parameters.push({ name, in: "query", required: false, type: "string" });
  }

  let request_body: PythonActionContract["request_body"];
  const isMutating = httpMethod === "POST" || httpMethod === "PUT" || httpMethod === "PATCH";
  if (isMutating) {
    const jsonVar = body.match(/\b([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*request\.(?:get_json\s*\([^)]*\)|json)\b/)?.[1];
    if (jsonVar) {
      const fields: ExtractedDtoField[] = [];
      const seenF = new Set<string>();
      const accessRe = new RegExp(`\\b${jsonVar}(?:\\[\\s*["']([^"']+)["']\\s*\\]|\\.get\\(\\s*["']([^"']+)["'])`, "g");
      for (const fm of body.matchAll(accessRe)) {
        const fname = fm[1] ?? fm[2];
        if (!fname || seenF.has(fname)) continue;
        seenF.add(fname);
        fields.push({ name: fname, type: "any", required: Boolean(fm[1]) });
      }
      request_body = { content_type: "application/json", required: true, schema_name: `${actionName ?? "request"}Body`, fields };
    }
  }

  const responses: PythonActionContract["responses"][number][] = [];
  if (/\b(?:jsonify|Response)\s*\(/.test(body)) {
    responses.push({ status: "200", description: "OK", content_type: "application/json", schema_name: `${actionName ?? "response"}Response`, fields: [] });
  }

  return { ...(actionName ? { actionName } : {}), parameters, ...(request_body ? { request_body } : {}), responses };
}
