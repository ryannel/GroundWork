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

export const MAX_AST_BYTES = 512 * 1024;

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

function preserveNewlines(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

function findMatchingDelim(src: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 0;
  let inStr: string | null = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i]!;
    if (inStr) {
      if (ch === "\\" && inStr !== "`") {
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
    if (ch === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      if (nl === -1) return -1;
      i = nl;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function normalizeCSharpForTreeSitter(content: string): string {
  // Strip UTF-8 BOM so tree-sitter-c-sharp doesn't emit a leading ERROR node
  let out = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;

  // 1. C# 11 raw string literals: $"""...""" or """...""" (3+ quotes)
  {
    let res = "";
    let i = 0;
    while (i < out.length) {
      const ch = out[i]!;
      // Skip line comments
      if (ch === "/" && out[i + 1] === "/") {
        const nl = out.indexOf("\n", i);
        if (nl === -1) { res += out.slice(i); break; }
        res += out.slice(i, nl + 1);
        i = nl + 1;
        continue;
      }
      // Skip block comments
      if (ch === "/" && out[i + 1] === "*") {
        const end = out.indexOf("*/", i + 2);
        if (end === -1) { res += out.slice(i); break; }
        res += out.slice(i, end + 2);
        i = end + 2;
        continue;
      }
      // Skip verbatim strings (@"...", $@"...", @$"...") so embedded ""..."" doesn't look like raw """
      if ((ch === "@" && out[i + 1] === '"') ||
          (ch === "$" && out[i + 1] === "@" && out[i + 2] === '"') ||
          (ch === "@" && out[i + 1] === "$" && out[i + 2] === '"')) {
        const qStart = out.indexOf('"', i);
        let k = qStart + 1;
        while (k < out.length) {
          if (out[k] === '"') {
            if (out[k + 1] === '"') { k += 2; continue; }
            k++;
            break;
          }
          k++;
        }
        res += out.slice(i, k);
        i = k;
        continue;
      }
      // Check for optional $+ followed by 3+ quotes
      let j = i;
      while (j < out.length && out[j] === "$") j++;
      let q = j;
      while (q < out.length && out[q] === '"') q++;
      const quoteCount = q - j;
      if (quoteCount >= 3) {
        const closeToken = '"'.repeat(quoteCount);
        const closeIdx = out.indexOf(closeToken, q);
        if (closeIdx !== -1) {
          const rawBody = out.slice(i, closeIdx + quoteCount);
          const nlCount = (rawBody.match(/\n/g) ?? []).length;
          res += nlCount > 0 ? `""/*${"\n".repeat(nlCount)}*/` : '""';
          i = closeIdx + quoteCount;
          continue;
        }
      }
      // Skip regular/interpolated single-quoted strings ("..." / $"...") so trailing quotes aren't misread
      if (quoteCount === 1) {
        let k = q;
        while (k < out.length && out[k] !== "\n") {
          if (out[k] === "\\") { k += 2; continue; }
          if (out[k] === '"') { k++; break; }
          k++;
        }
        res += out.slice(i, k);
        i = k;
        continue;
      }
      res += ch;
      i++;
    }
    out = res;
  }

  // 2. C# 12 primary constructors on class / struct / record:
  //    `class Foo(Bar b) : Base(b) {` -> `class Foo : Base {`
  //    `record Foo(int X) : IBase;` -> `record Foo : IBase {}`
  {
    const headerRx = /\b(class|struct|record(?:\s+(?:class|struct))?)\s+([A-Za-z_]\w*(?:<[^>{};]+>)?)\s*\(/g;
    let match: RegExpExecArray | null;
    const edits: Array<{ start: number; end: number; replacement: string }> = [];
    while ((match = headerRx.exec(out)) !== null) {
      const openParen = match.index + match[0].length - 1;
      const closeParen = findMatchingDelim(out, openParen, "(", ")");
      if (closeParen === -1) continue;
      const after = out.slice(closeParen + 1);
      const afterTrim = after.match(/^(\s*)(:|where\b|\{|;)/);
      if (!afterTrim) continue;

      edits.push({
        start: openParen,
        end: closeParen + 1,
        replacement: preserveNewlines(out.slice(openParen, closeParen + 1)),
      });
      // Older tree-sitter-c-sharp fails on `record Foo : IBase {}`; normalize `record` -> `class`
      if (match[1]!.startsWith("record")) {
        edits.push({
          start: match.index,
          end: match.index + match[1]!.length,
          replacement: "class" + " ".repeat(Math.max(0, match[1]!.length - 5)),
        });
      }

      let bodyEndIdx = closeParen + 1 + afterTrim[1]!.length;
      if (afterTrim[2] === ":") {
        const colonPos = bodyEndIdx;
        // Scan past base-class constructor args `Base(...)` (which may contain `{}` in interpolated strings)
        let scan = colonPos + 1;
        let baseEnd = -1;
        while (scan < out.length) {
          const ch = out[scan]!;
          if (ch === "(") {
            const close = findMatchingDelim(out, scan, "(", ")");
            if (close !== -1) {
              edits.push({
                start: scan,
                end: close + 1,
                replacement: preserveNewlines(out.slice(scan, close + 1)),
              });
              scan = close + 1;
              continue;
            }
          }
          if (ch === "{" || ch === ";") { baseEnd = scan; break; }
          if (ch === "w" && out.slice(scan, scan + 6).match(/^where\b/)) { baseEnd = scan; break; }
          scan++;
        }
        if (baseEnd !== -1 && out[baseEnd] === ";") {
          edits.push({ start: baseEnd, end: baseEnd + 1, replacement: "{}" });
        }
      } else if (afterTrim[2] === ";") {
        edits.push({ start: bodyEndIdx, end: bodyEndIdx + 1, replacement: "{}" });
      }
    }
    if (edits.length > 0) {
      edits.sort((a, b) => b.start - a.start);
      for (const e of edits) {
        out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
      }
    }
  }

  // 2b. C# 12 semicolon-terminated empty type declarations without primary constructor:
  //     `public class ConsumerEventLog : EventLog;` / `public interface ICommandHandler;` -> `... {}`
  out = out.replace(
    /\b(class|struct|interface|record(?:\s+(?:class|struct))?)\s+([A-Za-z_]\w*(?:<[^>{};]+>)?(?:\s*:\s*[^{};]+)?)\s*;/g,
    (_m, kw: string, rest: string) => {
      const normKw = kw.startsWith("record") ? "class" + " ".repeat(Math.max(0, kw.length - 5)) : kw;
      return `${normKw} ${rest} {}`;
    },
  );

  // 3. C# 12 collection expressions: `[]` / `[a, b]` in expression positions
  out = out.replace(/((?:return|=>|\?\?|=|\(|,|:|\?)\s*)\[\s*\]/g, "$1new object[0]");
  {
    const collRx = /(return|=>|\?\?|=|\?)\s*\[/g;
    let m: RegExpExecArray | null;
    const edits: Array<{ start: number; end: number; replacement: string }> = [];
    while ((m = collRx.exec(out)) !== null) {
      const openBracket = m.index + m[0].length - 1;
      const closeBracket = findMatchingDelim(out, openBracket, "[", "]");
      if (closeBracket === -1) continue;
      const inner = out.slice(openBracket + 1, closeBracket);
      if (!inner.trim()) continue;
      const cleanedInner = inner.replace(/\.\.\s*/g, "");
      edits.push({
        start: openBracket,
        end: closeBracket + 1,
        replacement: `new[] {${cleanedInner}}`,
      });
    }
    if (edits.length > 0) {
      edits.sort((a, b) => b.start - a.start);
      for (const e of edits) {
        out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
      }
    }
  }

  // 4. C# 10 explicit return type on async lambda: `async Task<Results<...>> (params) =>` -> `async (params) =>`
  {
    const asyncRetRx = /\basync\s+[A-Za-z_][\w.]*/g;
    let m: RegExpExecArray | null;
    const edits: Array<{ start: number; end: number; replacement: string }> = [];
    while ((m = asyncRetRx.exec(out)) !== null) {
      let pos = m.index + m[0].length;
      if (out[pos] === "<") {
        const closeAngle = findMatchingDelim(out, pos, "<", ">");
        if (closeAngle === -1) continue;
        pos = closeAngle + 1;
      }
      if (out[pos] === "?") pos++;
      const wsMatch = out.slice(pos).match(/^(\s*)\(/);
      if (!wsMatch) continue;
      const parenPos = pos + wsMatch[1]!.length;
      const closeParen = findMatchingDelim(out, parenPos, "(", ")");
      if (closeParen === -1) continue;
      if (!/^\s*=>/.test(out.slice(closeParen + 1))) continue;
      edits.push({
        start: m.index + "async".length,
        end: parenPos,
        replacement: preserveNewlines(out.slice(m.index + "async".length, parenPos)),
      });
    }
    if (edits.length > 0) {
      edits.sort((a, b) => b.start - a.start);
      for (const e of edits) {
        out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
      }
    }
  }

  return out;
}

function normalizeRustForTreeSitter(content: string): string {
  let out = content;

  // 1. Rust 2024 `unsafe extern` blocks: `unsafe extern "C" {` -> `      extern "C" {`
  out = out.replace(/\bunsafe(\s+extern\b)/g, "      $1");

  // 2. Rust 2024 precise capturing `+ use<...>`: strip balanced `+ use<...>`
  {
    const useRx = /\+\s*use\s*</g;
    let m: RegExpExecArray | null;
    const edits: Array<{ start: number; end: number; replacement: string }> = [];
    while ((m = useRx.exec(out)) !== null) {
      const openAngle = m.index + m[0].length - 1;
      const closeAngle = findMatchingDelim(out, openAngle, "<", ">");
      if (closeAngle !== -1) {
        edits.push({
          start: m.index,
          end: closeAngle + 1,
          replacement: preserveNewlines(out.slice(m.index, closeAngle + 1)),
        });
      }
    }
    if (edits.length > 0) {
      edits.sort((a, b) => b.start - a.start);
      for (const e of edits) {
        out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
      }
    }
  }

  // 3. Rust 1.81+ lint `reason = "..."` in attributes (`#![expect(..., reason = "...")]`, `#[allow(..., reason = "...")]`),
  //    multiline lint attributes (tree-sitter-rust 0.1.13 fails on multiline `#![...]` / `#[expect(..., reason = "...")]`),
  //    and Rust 2024 unsafe attributes (`#[unsafe(no_mangle)]`, `#[unsafe(export_name = "...")]`)
  {
    const lintAttrRx = /#!?\[(?:expect|allow|deny|warn|cfg_attr)\(/g;
    let m: RegExpExecArray | null;
    const edits: Array<{ start: number; end: number; replacement: string }> = [];
    while ((m = lintAttrRx.exec(out)) !== null) {
      const openBracket = out.indexOf("[", m.index);
      const closeBracket = findMatchingDelim(out, openBracket, "[", "]");
      if (closeBracket !== -1) {
        const body = out.slice(m.index, closeBracket + 1);
        if (body.includes("\n") || body.includes("reason")) {
          edits.push({ start: m.index, end: closeBracket + 1, replacement: preserveNewlines(body) });
        }
      }
    }
    if (edits.length > 0) {
      edits.sort((a, b) => b.start - a.start);
      for (const e of edits) {
        out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
      }
    }
  }
  out = out.replace(/,\s*reason\s*=\s*"(?:[^"\\]|\\.)*"\s*(?=\))/g, (m) => preserveNewlines(m));
  out = out.replace(/\breason\s*=\s*"(?:[^"\\]|\\.)*"\s*,?/g, (m) => preserveNewlines(m));
  out = out.replace(/(#!?\s*\[\s*)unsafe\s*\(([^)]+)\)/g, "$1$2");

  // 3b. Rust 1.77+ C-string literals (`c"..."`, `cr"..."`, `cr#"..."#`) -> byte string literals (`b"..."`)
  out = out.replace(/(?<![A-Za-z0-9_])c(?=r?#*")/g, "b");

  // 4. Rust 2024 async closures: `async ||` / `async move ||` / `async |x|` -> `      ||`
  out = out.replace(/\basync(\s+(?:move\s+)?\|)/g, "     $1");

  // 5. Rust 1.82+ raw borrow operators: `&raw const` -> `&         `, `&raw mut` -> `&mut    `
  out = out.replace(/&raw\s+const\b/g, "&         ");
  out = out.replace(/&raw\s+mut\b/g, "&mut    ");

  // 6. Default value on const generic parameter ONLY inside `<...>`: `<const AXES: usize = 3>` -> `<const AXES: usize>`
  out = out.replace(
    /([<,]\s*const\s+[A-Z_][A-Z0-9_]*\s*:\s*[A-Za-z_]\w*)\s*=\s*[^,>\n;]+(?=[,>])/g,
    "$1",
  );

  // 7. Rust 1.80+ exclusive range patterns in match arms / tuples: `a..b =>`, `(_, 24..48) =>` -> `a..=b`
  out = out.replace(
    /(\b\d+(?:_[0-9]+)*(?:[iu]\d+|usize|isize)?|'[^']'|[A-Z_][A-Z0-9_:]*)\.\.(?!=)(\d+(?:_[0-9]+)*(?:[iu]\d+|usize|isize)?|'[^']'|[A-Z_][A-Z0-9_:]*)(\s*(?:=>|\||\)|,|if\b))/g,
    "$1..=$2$3",
  );
  // Half-open range patterns: `..b =>` or `a.. =>`
  out = out.replace(/(\s|\||\(|,)\.\.(?!=)(\d+(?:_[0-9]+)*)(\s*(?:=>|\||\)|,|if\b))/g, "$1..=$2$3");
  out = out.replace(/(\b\d+(?:_[0-9]+)*)\.\.(?!=)(\s*(?:=>|\||\)|,|if\b))/g, "$1..=$1$2");

  // 8. Rust 1.79+ associated type bounds in generics: `Game<World: Send, Scene: Send>` -> `Game<World = Send, Scene = Send>`
  out = out.replace(/<[^<>;{}]+>/g, (genericBlock) =>
    genericBlock.replace(/([<,]\s*[A-Z]\w*)\s*:\s*([A-Z][\w:<>+\s']+?)(?=[,>])/g, "$1 = $2"),
  );

  // 9. Parenthesized `impl Trait + ?Sized` in reference types: `&mut (impl Foo + ?Sized)` -> `&mut dyn Foo`
  out = out.replace(/&\s*(?:mut\s+)?\(\s*impl\s+([^)]+)\)/g, (m, inner: string) => {
    const isMut = /&\s*mut\b/.test(m);
    const cleaned = inner.replace(/\+\s*\?Sized/g, "").trim();
    return `${isMut ? "&mut " : "&"}dyn ${cleaned}`;
  });

  // 10. Inline `#[cfg(...)]` inside expressions/arrays/patterns (strip `#[cfg(...)]` preserving newlines)
  {
    const cfgRx = /#\[cfg\(/g;
    let m: RegExpExecArray | null;
    const edits: Array<{ start: number; end: number; replacement: string }> = [];
    while ((m = cfgRx.exec(out)) !== null) {
      const openBracket = m.index + 1;
      const closeBracket = findMatchingDelim(out, openBracket, "[", "]");
      if (closeBracket !== -1) {
        edits.push({
          start: m.index,
          end: closeBracket + 1,
          replacement: preserveNewlines(out.slice(m.index, closeBracket + 1)),
        });
      }
    }
    if (edits.length > 0) {
      edits.sort((a, b) => b.start - a.start);
      for (const e of edits) {
        out = out.slice(0, e.start) + e.replacement + out.slice(e.end);
      }
    }
  }

  return out;
}

function normalizeGoForTreeSitter(content: string): string {
  // Go 1.24 generic type aliases: `type A[T any] = B[T]` or inside `type ( A[T any] = B[T] )`
  // Strip `[T any]` on the LHS of `=` so older tree-sitter-go parses it as a standard type alias.
  return content.replace(
    /^(\s*(?:type\s+)?[A-Za-z_]\w*)\[[^\]\n]+\](\s*=\s*)/gm,
    "$1$2",
  );
}

function normalizePythonForTreeSitter(content: string): string {
  let out = content;
  // 1. Python 3.14 PEP 758: unparenthesized multi-exception `except A, B:` / `except A, B as e:`
  out = out.replace(
    /^(\s*except\*?\s+)([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)+)(\s*(?:as\s+[A-Za-z_]\w*)?\s*:)/gm,
    "$1($2)$3",
  );
  // 2. Python 3.14 PEP 750: template string literals `t"..."`, `t'...'`, `rt"..."`, `tr"..."`
  out = out.replace(/(?<![A-Za-z0-9_])([rR]?)[tT](?=["'])/g, "$1f");
  out = out.replace(/(?<![A-Za-z0-9_])[tT]([rR])(?=["'])/g, "f$1");
  return out;
}

function normalizeJavaForTreeSitter(content: string): string {
  // Java 21 record deconstruction patterns: `x instanceof Foo.Bar(String a, int b)` -> `x instanceof Foo.Bar`
  return content.replace(
    /(\binstanceof\s+[A-Za-z_][A-Za-z0-9_.]*(?:<[^>()\n]+>)?)\s*\([^()\n]*\)/g,
    "$1",
  );
}

function normalizeKotlinForTreeSitter(content: string): string {
  // Kotlin 1.4+ SAM `fun interface Foo` -> `    interface Foo`
  return content.replace(/\bfun(\s+interface\b)/g, "   $1");
}

/**
 * Line-preserving syntax normalizer for modern language constructs that exceed
 * the grammar version bundled in `tree-sitter-wasms@0.1.13`.
 * Strictly preserves newline counts so line numbers remain exact for citations.
 */
export function normalizeForTreeSitter(langId: TreeSitterLangId, content: string): string {
  switch (langId) {
    case "c_sharp":
      return normalizeCSharpForTreeSitter(content);
    case "java":
      return normalizeJavaForTreeSitter(content);
    case "kotlin":
      return normalizeKotlinForTreeSitter(content);
    case "rust":
      return normalizeRustForTreeSitter(content);
    case "go":
      return normalizeGoForTreeSitter(content);
    case "python":
      return normalizePythonForTreeSitter(content);
    default:
      return content;
  }
}

function countTreeErrors(node: Parser.SyntaxNode, limit = 32): number {
  let count = 0;
  const stack: Parser.SyntaxNode[] = [node];
  while (stack.length > 0 && count < limit) {
    const cur = stack.pop()!;
    if (cur.type === "ERROR" || cur.isMissing()) {
      count++;
      continue;
    }
    if (cur.hasError()) {
      for (let i = cur.childCount - 1; i >= 0; i--) {
        const child = cur.child(i);
        if (child && child.hasError()) stack.push(child);
      }
    }
  }
  return count;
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
  const clean = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  try {
    const tree = parser.parse(clean);
    if (!tree.rootNode.hasError()) return tree;
    const normalized = normalizeForTreeSitter(langId, clean);
    if (normalized === clean) return tree;
    const alt = parser.parse(normalized);
    if (!alt.rootNode.hasError() || countTreeErrors(alt.rootNode) < countTreeErrors(tree.rootNode)) {
      tree.delete();
      return alt;
    }
    alt.delete();
    return tree;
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
