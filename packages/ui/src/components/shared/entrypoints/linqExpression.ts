const QUERY_OPERATORS = new Set([
  "Where", "Select", "SelectMany", "Include", "ThenInclude", "AsNoTracking",
  "OrderBy", "OrderByDescending", "ThenBy", "ThenByDescending", "GroupBy",
  "Skip", "Take", "Distinct", "Join", "GroupJoin",
]);

interface LinqExpression {
  readonly source: string;
  readonly formatted: string;
  readonly summary: string;
  readonly hasFinalArguments: boolean;
}

export function parseLinqExpression(text: string): LinqExpression | null {
  const expression = text.startsWith("Call ") ? text.slice(5).trim() : text.trim();
  if (/\$@?"/.test(expression) || expression.includes('"""') || /\/[/*]/.test(expression)) return null;

  const calls: { index: number; name: string }[] = [];
  const brackets: string[] = [];
  let quote: "'" | '"' | null = null;
  let verbatim = false;
  for (let i = 0; i < expression.length; i++) {
    const ch = expression[i]!;
    if (quote) {
      if (verbatim && ch === '"' && expression[i + 1] === '"') i++;
      else if (!verbatim && ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      verbatim = ch === '"' && expression[i - 1] === "@";
    } else if (ch === "(" || ch === "[" || ch === "{") {
      brackets.push(ch);
    } else if (ch === ")" || ch === "]" || ch === "}") {
      const expected = ch === ")" ? "(" : ch === "]" ? "[" : "{";
      if (brackets.pop() !== expected) return null;
    } else if (ch === "." && brackets.length === 0) {
      const match = /^\.\s*([A-Za-z_]\w*)\s*(?=\(|$)/.exec(expression.slice(i));
      if (match) calls.push({ index: i, name: match[1]! });
    }
  }
  if (quote || brackets.length || calls.length < 2 || !calls.some((call) => QUERY_OPERATORS.has(call.name))) return null;

  const source = expression.slice(0, calls[0]!.index).trim();
  if (!/^(?:this\.)?[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(source)) return null;

  const names = calls.map((call) => call.name);
  const includes = names.filter((name) => name === "Include").length;
  const parts = [
    names.includes("Where") ? "filtered" : "",
    includes ? `${includes} ${includes === 1 ? "include" : "includes"}` : "",
    names.some((name) => /^(?:OrderBy|ThenBy)/.test(name)) ? "sorted" : "",
  ].filter(Boolean);

  const indents = calls.map((call) => {
    const prefix = expression.slice(expression.lastIndexOf("\n", call.index - 1) + 1, call.index);
    return /^[ \t]+$/.test(prefix) ? prefix.length : 0;
  }).filter((indent) => indent > 0);
  const baseIndent = indents.length ? Math.min(...indents) : 0;
  let includeDepth = 0;
  const formattedCalls = calls.map((call, i) => {
    includeDepth = call.name === "ThenInclude" ? includeDepth + 1 : 0;
    const segment = expression.slice(call.index, calls[i + 1]?.index).trim();
    const dedented = expression.includes('@"') ? segment : segment.replace(/\n([ \t]*)/g, (_, indent: string) =>
      `\n  ${indent.slice(Math.min(baseIndent, indent.length))}`,
    );
    return `${"  ".repeat(1 + includeDepth)}${dedented}`;
  });
  return {
    source,
    formatted: [source, ...formattedCalls].join("\n"),
    summary: parts.join(" · "),
    hasFinalArguments: expression.endsWith(")"),
  };
}
