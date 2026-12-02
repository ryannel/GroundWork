import fs from "node:fs";

export interface CompiledToken {
  readonly path: string;
  readonly cssVar: string;
  readonly type: string;
  readonly light: string;
  readonly dark?: string;
  readonly description?: string;
}

export interface CompiledDesignTokens {
  readonly tokens: readonly CompiledToken[];
  readonly css: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function deepMerge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (isPlainObject(v) && isPlainObject(out[k]) && !("$value" in v)) {
      out[k] = deepMerge(out[k] as Record<string, unknown>, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function stringifyTokenValue(val: unknown): string {
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") return String(val);
  if (isPlainObject(val) && typeof val.value === "number" && typeof val.unit === "string") {
    return `${val.value}${val.unit}`;
  }
  return JSON.stringify(val);
}

/**
 * Compiles W3C DTCG (2025.10) design tokens (with optional patch overlay) into
 * resolved CSS custom properties for light (:root) and dark ([data-gw-theme="dark"]).
 */
export function compileDtcgTokens(
  baseTokens?: Record<string, unknown>,
  patchTokens?: Record<string, unknown>,
): CompiledDesignTokens {
  const merged =
    baseTokens && patchTokens
      ? deepMerge(baseTokens, patchTokens)
      : patchTokens ?? baseTokens ?? {};

  const rawByPath = new Map<string, { value: unknown; type: string; description?: string }>();

  const walk = (node: Record<string, unknown>, prefix: string[], inheritedType?: string) => {
    const groupType = typeof node.$type === "string" ? node.$type : inheritedType;
    if ("$value" in node) {
      const p = prefix.join(".");
      rawByPath.set(p, {
        value: node.$value,
        type: groupType ?? "other",
        ...(typeof node.$description === "string" ? { description: node.$description } : {}),
      });
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith("$")) continue;
      if (isPlainObject(v)) {
        walk(v, [...prefix, k], groupType);
      }
    }
  };
  walk(merged, []);

  const resolveValue = (val: unknown, mode: "light" | "dark", depth = 0): string => {
    if (depth > 8) return stringifyTokenValue(val);
    if (isPlainObject(val) && ("light" in val || "dark" in val)) {
      const picked = mode === "dark" && "dark" in val ? val.dark : val.light ?? val.dark;
      return resolveValue(picked, mode, depth + 1);
    }
    const str = stringifyTokenValue(val);
    const aliasMatch = str.match(/^\{([^}]+)\}$/);
    if (aliasMatch) {
      const ref = rawByPath.get(aliasMatch[1]!);
      if (ref) return resolveValue(ref.value, mode, depth + 1);
    }
    return str;
  };

  const tokens: CompiledToken[] = [];
  const lightLines: string[] = [];
  const darkLines: string[] = [];

  for (const [tokPath, entry] of [...rawByPath.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const cssVar = `--${tokPath.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase()}`;
    const light = resolveValue(entry.value, "light");
    const dark = resolveValue(entry.value, "dark");
    const hasDarkDiff = dark !== light;
    tokens.push({
      path: tokPath,
      cssVar,
      type: entry.type,
      light,
      ...(hasDarkDiff ? { dark } : {}),
      ...(entry.description ? { description: entry.description } : {}),
    });
    lightLines.push(`  ${cssVar}: ${light};`);
    if (hasDarkDiff) {
      darkLines.push(`  ${cssVar}: ${dark};`);
    }
  }

  const cssParts: string[] = [];
  if (lightLines.length > 0) {
    cssParts.push(`:root {\n${lightLines.join("\n")}\n}`);
  }
  if (darkLines.length > 0) {
    cssParts.push(`[data-gw-theme="dark"] {\n${darkLines.join("\n")}\n}`);
  }

  return { tokens, css: cssParts.join("\n\n") };
}

export function loadJsonObjectSafe(filePath: string): Record<string, unknown> | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return isPlainObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}
