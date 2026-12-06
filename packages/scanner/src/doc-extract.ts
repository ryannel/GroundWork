/**
 * Shared doc-comment extraction and license-header filtering utilities for GroundWork scanners.
 */

const LICENSE_BOILERPLATE_RE =
  /(?:^\s*copyright\b|\bcopyright\s+(?:\(c\)|©|\d{4}|the\b)|\bSPDX-License-Identifier\s*:|\bLicensed under the (?:Apache|MIT|BSD|GNU|Mozilla|Eclipse|ISC|GPL|LGPL)\b|\bApache License,?\s*Version\b|\bMIT License\b|\bPermission is hereby granted,\s*free of charge\b|\bRedistribution and use in source and binary forms\b|\bYou may obtain a copy of the License at\b|\bUnless required by applicable law or agreed to in writing\b|\bWITHOUT WARRANTIES OR CONDITIONS OF ANY KIND\b|\bThis source code is licensed under\b|\bAll rights reserved\.?\b)/i;

const NOISY_COMMENT_RE =
  /^(?:TODO|FIXME|HACK|XXX|NOTE|WARNING|CAUTION|NOLINT|eslint-|@ts-|prettier-ignore|istanbul|c8|v8|go:|pragma:|type:|noqa|pylint:|mypy:|fmt:|rubocop:|noinspection|SuppressWarnings|ReSharper|pragma\s+warning)/i;

const COMMENTED_CODE_RE =
  /^(?:const|let|var|return|import|export|if\s*\(|for\s*\(|while\s*\(|func\s+|def\s+|class\s+|public\s+|private\s+|protected\s+|using\s+|package\s+|#include\b)/;

/** Returns true if a comment or doc text is a copyright / SPDX / license header rather than a description. */
export function isLicenseBoilerplate(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return LICENSE_BOILERPLATE_RE.test(trimmed);
}

/** Collapse whitespace, take the first clean sentence, and enforce a max length. */
export function cleanOneSentenceSummary(raw: string, maxLen = 200): string | undefined {
  const collapsed = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!collapsed || collapsed.length < 4) return undefined;
  if (isLicenseBoilerplate(collapsed)) return undefined;
  if (NOISY_COMMENT_RE.test(collapsed)) return undefined;
  if (COMMENTED_CODE_RE.test(collapsed)) return undefined;
  // Ignore separator bars like "--------" or "========"
  if (/^[-=*#_~/\\.\s]+$/.test(collapsed)) return undefined;

  // Take first sentence (ending with . ! or ? followed by space or end)
  const sentenceMatch = collapsed.match(/^(.+?[.!?])(?:\s|$)/);
  let sentence = sentenceMatch?.[1] ?? collapsed;
  sentence = sentence.trim();
  if (sentence.length > maxLen) {
    sentence = sentence.slice(0, maxLen - 1).trimEnd() + "…";
  }
  return sentence;
}

function isDecoratorOrAttributeLine(trimmed: string): boolean {
  if (!trimmed) return false;
  // Python / Java / TS / Kotlin decorators
  if (trimmed.startsWith("@")) return true;
  // C# attributes: [HttpGet(...)], [Authorize], etc.
  if (/^\[[A-Za-z_][^\]]*\]$/.test(trimmed)) return true;
  // Rust attributes: #[get(...)], #[allow(...)]
  if (/^#\[[^\]]*\]$/.test(trimmed)) return true;
  // Go build/directive comments: //go:generate
  if (trimmed.startsWith("//go:")) return true;
  return false;
}

function extractPythonBodyDocstring(lines: readonly string[], declLineIdx: number): string | undefined {
  // Walk forward from decorator/def line to find `def ...:` or `async def ...:`
  let defIdx = -1;
  for (let i = declLineIdx; i < Math.min(lines.length, declLineIdx + 12); i++) {
    const trimmed = lines[i]!.trim();
    if (/^(?:async\s+)?def\s+/.test(trimmed)) {
      defIdx = i;
      break;
    }
    if (i > declLineIdx && trimmed && !trimmed.startsWith("@") && !trimmed.startsWith("#") && !trimmed.endsWith(",") && !trimmed.endsWith("(") && !trimmed.endsWith(")")) {
      // Could be multiline decorator args; keep scanning up to closing paren
      continue;
    }
  }
  if (defIdx < 0) return undefined;

  // Find the line ending with `:` that closes the def signature
  let colonIdx = defIdx;
  for (let i = defIdx; i < Math.min(lines.length, defIdx + 10); i++) {
    const trimmed = lines[i]!.trim();
    if (trimmed.endsWith(":")) {
      colonIdx = i;
      break;
    }
  }

  // Look at first non-empty line inside the function body
  for (let i = colonIdx + 1; i < Math.min(lines.length, colonIdx + 4); i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    const singleLine = trimmed.match(/^(?:[rRuUfF]{0,2})(?:"""([^"]+)"""|'''([^']+)''')/);
    if (singleLine) {
      return cleanOneSentenceSummary(singleLine[1] ?? singleLine[2] ?? "");
    }
    const multiOpen = trimmed.match(/^(?:[rRuUfF]{0,2})("""|''')(.*)$/);
    if (multiOpen) {
      const delim = multiOpen[1]!;
      const parts: string[] = [];
      if (multiOpen[2]?.trim()) parts.push(multiOpen[2].trim());
      for (let j = i + 1; j < Math.min(lines.length, i + 20); j++) {
        const l = lines[j]!.trim();
        const endPos = l.indexOf(delim);
        if (endPos >= 0) {
          const before = l.slice(0, endPos).trim();
          if (before) parts.push(before);
          break;
        }
        if (!l && parts.length > 0) break;
        if (l) parts.push(l);
      }
      return cleanOneSentenceSummary(parts.join(" "));
    }
    break;
  }
  return undefined;
}

/**
 * Extracts a cleaned 1-sentence leading doc comment immediately above a route,
 * gRPC RPC, job, or message handler declaration (or Python function docstring).
 * Supports C# XML `/// <summary>`, JSDoc/JavaDoc `/** ... *\/`, `//` / `#` line comments,
 * and Python `"""..."""` docstrings. Always skips SPDX / copyright license headers.
 */
export function extractLeadingDocSummary(
  content: string,
  line1Based: number,
  filePath: string,
): string | undefined {
  if (!content || line1Based < 1) return undefined;
  const lines = content.split(/\r?\n/);
  const idx = line1Based - 1;
  if (idx >= lines.length) return undefined;

  const isPython = filePath.toLowerCase().endsWith(".py");

  // For Python, prefer the function docstring right below the decorator/def
  if (isPython) {
    const pyDoc = extractPythonBodyDocstring(lines, idx);
    if (pyDoc) return pyDoc;
  }

  // Walk upward past decorators/attributes (and at most 1 blank line) to find a leading comment
  let cur = idx - 1;
  let blankBudget = 1;
  while (cur >= 0) {
    const trimmed = lines[cur]!.trim();
    if (!trimmed) {
      if (blankBudget > 0) {
        blankBudget -= 1;
        cur -= 1;
        continue;
      }
      break;
    }
    if (isDecoratorOrAttributeLine(trimmed)) {
      cur -= 1;
      continue;
    }
    break;
  }
  if (cur < 0) return undefined;

  const anchor = lines[cur]!.trim();

  // Case 1: Block comment ending with `*/` (JSDoc, JavaDoc, C/Go/Rust/TS block comment)
  if (anchor.endsWith("*/")) {
    const blockLines: string[] = [];
    for (let j = cur; j >= Math.max(0, cur - 30); j--) {
      const t = lines[j]!.trim();
      blockLines.unshift(t);
      if (t.startsWith("/*")) break;
    }
    if (blockLines.length === 0 || !blockLines[0]!.startsWith("/*")) return undefined;
    const rawBlock = blockLines.join("\n");
    if (isLicenseBoilerplate(rawBlock)) return undefined;
    const inner = rawBlock
      .replace(/^\/\*\*?/, "")
      .replace(/\*\/$/, "")
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*\*\s?/, "").trim())
      .filter((l) => !l.startsWith("@"));
    // Stop at first blank line (first paragraph)
    const para: string[] = [];
    for (const l of inner) {
      if (!l) {
        if (para.length > 0) break;
        continue;
      }
      para.push(l);
    }
    return cleanOneSentenceSummary(para.join(" "));
  }

  // Case 2: C# XML doc comments `///` or Rust `///` or line comments `//`
  if (anchor.startsWith("///") || anchor.startsWith("//")) {
    const isTriple = anchor.startsWith("///");
    const commentLines: string[] = [];
    for (let j = cur; j >= Math.max(0, cur - 25); j--) {
      const t = lines[j]!.trim();
      if (isTriple && t.startsWith("///")) {
        commentLines.unshift(t.slice(3).trim());
      } else if (!isTriple && t.startsWith("//") && !t.startsWith("//go:")) {
        commentLines.unshift(t.slice(2).trim());
      } else {
        break;
      }
    }
    if (commentLines.length === 0) return undefined;
    const joined = commentLines.join(" ");
    if (isLicenseBoilerplate(joined)) return undefined;

    // If C# XML doc `<summary>...</summary>`, extract inside `<summary>` tag
    const summaryMatch = joined.match(/<summary>([\s\S]*?)<\/summary>/i);
    if (summaryMatch?.[1]) {
      return cleanOneSentenceSummary(summaryMatch[1]);
    }
    // Filter out XML tags like <param>, <returns>, <remarks> if no <summary> wrapper
    const nonTagLines = commentLines.filter((l) => !/^<(?:param|returns|remarks|exception|typeparam)\b/i.test(l));
    return cleanOneSentenceSummary(nonTagLines.join(" "));
  }

  // Case 3: Python / Ruby / Shell `#` leading comments
  if (isPython && anchor.startsWith("#")) {
    const hashLines: string[] = [];
    for (let j = cur; j >= Math.max(0, cur - 15); j--) {
      const t = lines[j]!.trim();
      if (t.startsWith("#") && !t.startsWith("#!")) {
        hashLines.unshift(t.slice(1).trim());
      } else {
        break;
      }
    }
    const joined = hashLines.join(" ");
    if (isLicenseBoilerplate(joined)) return undefined;
    return cleanOneSentenceSummary(joined);
  }

  return undefined;
}
