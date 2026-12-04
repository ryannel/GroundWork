import { createRequire } from "node:module";
import path from "node:path";
import type Parser from "web-tree-sitter";

const require = createRequire(import.meta.url);

export type TreeSitterLangId = "c_sharp" | "java" | "kotlin" | "go" | "python" | "rust";

const EXT_TO_LANG: Readonly<Record<string, TreeSitterLangId>> = {
  ".cs": "c_sharp",
  ".java": "java",
  ".kt": "kotlin",
  ".go": "go",
  ".py": "python",
  ".rs": "rust",
};

const MAX_AST_BYTES = 512 * 1024;

let parserCtorPromise: Promise<typeof Parser | null> | null = null;
let parserCtor: typeof Parser | null = null;
let wasmDir: string | null = null;

const loadedLanguages = new Map<TreeSitterLangId, Parser.Language | null>();
const loadingLanguages = new Map<TreeSitterLangId, Promise<Parser.Language | null>>();
const parserPool = new Map<TreeSitterLangId, Parser>();
const loadWarnings = new Set<string>();

function resolveWasmDir(): string | null {
  if (wasmDir !== null) return wasmDir;
  try {
    const pkgJson = require.resolve("tree-sitter-wasms/package.json");
    wasmDir = path.join(path.dirname(pkgJson), "out");
    return wasmDir;
  } catch {
    return null;
  }
}

async function initRuntime(): Promise<typeof Parser | null> {
  if (parserCtor) return parserCtor;
  if (!parserCtorPromise) {
    parserCtorPromise = (async () => {
      try {
        const mod = (await import("web-tree-sitter")) as { default?: typeof Parser } & typeof Parser;
        const Ctor = (mod.default ?? mod) as typeof Parser;
        await Ctor.init();
        parserCtor = Ctor;
        return Ctor;
      } catch (err) {
        loadWarnings.add(`Tree-sitter runtime unavailable (${err instanceof Error ? err.message : String(err)}); using heuristic fallback.`);
        return null;
      }
    })();
  }
  return parserCtorPromise;
}

export function extToTreeSitterLang(ext: string): TreeSitterLangId | undefined {
  return EXT_TO_LANG[ext.toLowerCase()];
}

/**
 * Initializes web-tree-sitter once and lazily loads only the grammar WASMs
 * needed for the file extensions actually present in the repository.
 */
export async function ensureTreeSitterLanguages(extensions: Iterable<string>): Promise<readonly string[]> {
  const needed = new Set<TreeSitterLangId>();
  for (const ext of extensions) {
    const lang = extToTreeSitterLang(ext);
    if (lang) needed.add(lang);
  }
  if (needed.size === 0) return [];

  const Ctor = await initRuntime();
  if (!Ctor) return [...loadWarnings];

  const dir = resolveWasmDir();
  if (!dir) {
    loadWarnings.add("tree-sitter-wasms package not found; using heuristic fallback.");
    return [...loadWarnings];
  }

  await Promise.all(
    [...needed].map(async (langId) => {
      if (loadedLanguages.has(langId)) return;
      let p = loadingLanguages.get(langId);
      if (!p) {
        p = (async () => {
          try {
            const wasmPath = path.join(dir, `tree-sitter-${langId}.wasm`);
            const lang = await Ctor.Language.load(wasmPath);
            loadedLanguages.set(langId, lang);
            const parser = new Ctor();
            parser.setLanguage(lang);
            parserPool.set(langId, parser);
            return lang;
          } catch (err) {
            loadedLanguages.set(langId, null);
            loadWarnings.add(`Tree-sitter grammar '${langId}' failed to load (${err instanceof Error ? err.message : String(err)}); using heuristic fallback.`);
            return null;
          }
        })();
        loadingLanguages.set(langId, p);
      }
      await p;
    }),
  );

  return [...loadWarnings].filter(w => {
    const grammar = w.match(/grammar '([^']+)'/);
    return !grammar || needed.has(grammar[1] as TreeSitterLangId);
  });
}

/**
 * Synchronously parses source code with a preloaded Tree-sitter grammar.
 * Caller MUST call `tree.delete()` when finished to release WASM heap memory.
 */
export function parseWithTreeSitter(ext: string, content: string): Parser.Tree | null {
  if (content.length > MAX_AST_BYTES) return null;
  const langId = extToTreeSitterLang(ext);
  if (!langId) return null;
  const parser = parserPool.get(langId);
  if (!parser) return null;
  try {
    return parser.parse(content);
  } catch {
    return null;
  }
}

export type AstNode = Parser.SyntaxNode;

export function nodeStartLine(node: AstNode): number {
  return node.startPosition.row + 1;
}

export function nodeEndLine(node: AstNode): number {
  return node.endPosition.row + 1;
}

export function unquoteAstString(raw: string): string {
  const s = raw.trim().replace(/^(?:\$@|@\$|\$|@|f|r|b|u)/, "");
  if (s.startsWith('"""') && s.endsWith('"""') && s.length >= 6) return s.slice(3, -3);
  if (s.startsWith("'''") && s.endsWith("'''") && s.length >= 6) return s.slice(3, -3);
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'")) ||
    (s.startsWith("`") && s.endsWith("`"))
  ) {
    return s.slice(1, -1);
  }
  return s;
}

export interface SqlTableRef {
  readonly op: "db_read" | "db_write";
  readonly table: string;
}

/**
 * Extracts concrete table names from static SQL query literals (`SELECT ... FROM tbl`,
 * `INSERT INTO tbl`, `UPDATE tbl`, `DELETE FROM tbl`).
 */
export function extractSqlTableRefs(sql: string): SqlTableRef[] {
  const refs: SqlTableRef[] = [];
  const seen = new Set<string>();
  const add = (op: "db_read" | "db_write", rawTable: string): void => {
    const clean = rawTable.replace(/["`[\]]/g, "").split(".").pop()?.trim();
    if (!clean || clean.length < 2 || /^(?:select|where|set|values|from|join|dual|unnest|lateral)$/i.test(clean)) return;
    const key = `${op}|${clean.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ op, table: clean });
  };

  for (const m of sql.matchAll(/\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+([a-zA-Z0-9_."`[\]]+)/gi)) {
    if (m[1]) add("db_write", m[1]);
  }
  for (const m of sql.matchAll(/\bUPDATE\s+([a-zA-Z0-9_."`[\]]+)\s+SET\b/gi)) {
    if (m[1]) add("db_write", m[1]);
  }
  for (const m of sql.matchAll(/\bDELETE\s+FROM\s+([a-zA-Z0-9_."`[\]]+)/gi)) {
    if (m[1]) add("db_write", m[1]);
  }
  for (const m of sql.matchAll(/\b(?:FROM|JOIN)\s+([a-zA-Z0-9_."`[\]]+)/gi)) {
    if (m[1]) {
      // Avoid double-counting the target of DELETE FROM as a db_read
      const alreadyWrite = refs.some((r) => r.op === "db_write" && r.table.toLowerCase() === m[1]!.replace(/["`[\]]/g, "").split(".").pop()?.toLowerCase());
      if (!alreadyWrite) add("db_read", m[1]);
    }
  }
  return refs;
}
