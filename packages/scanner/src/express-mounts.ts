import path from "node:path";
import ts from "typescript";
import type { SurfaceRecord } from "@groundwork/schema";

interface SourceAnchor { file: string; line: number }
interface Guard extends SourceAnchor { expression: string }
interface Mount extends SourceAnchor { parent: ts.Symbol; prefix: string; guards: Guard[] }
interface Registration extends SourceAnchor { receiver: ts.Symbol; method: string; route: string; guards: Guard[] }

/** Resolve local ES module bindings without reading node_modules or executing application code. */
export function extractExpressMounts(
  files: readonly { abs: string; rel: string }[],
  pkg: string,
  read: (file: string) => string | undefined,
): { surfaces: SurfaceRecord[]; covered: Set<string> } {
  const sources = new Map<string, ts.SourceFile>();
  const relative = new Map(files.map(f => [f.abs, f.rel]));
  for (const { abs } of files) {
    const source = read(abs);
    if (!source || !/['"]express['"]|\.use\s*\(|export\s+(?:\*|\{)/.test(source)) continue;
    sources.set(abs, ts.createSourceFile(abs, source, ts.ScriptTarget.Latest, true));
  }
  const surfaces: SurfaceRecord[] = [];
  const covered = new Set<string>();
  if (![...sources.values()].some(s => /['"]express['"]/.test(s.text))) return { surfaces, covered };
  const options = { allowJs: true, noLib: true, types: [], module: ts.ModuleKind.ESNext };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = name => sources.get(name);
  host.resolveModuleNames = (names, from) => names.map(name => {
    if (!name.startsWith(".")) return undefined;
    const base = path.resolve(path.dirname(from), name);
    const stem = base.replace(/\.js$/, "");
    const targets = [base, ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].flatMap(ext => [stem + ext, path.join(base, "index" + ext)])];
    const found = [...new Set(targets.filter(f => sources.has(f)))];
    return found.length === 1 ? { resolvedFileName: found[0]! } : undefined;
  });
  const checker = ts.createProgram([...sources.keys()], options, host).getTypeChecker();
  function symbol(node: ts.Node): ts.Symbol | undefined {
    const sym = checker.getSymbolAtLocation(node);
    return sym && sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
  }
  const roots = new Set<ts.Symbol>();
  const routers = new Set<ts.Symbol>();
  const mounts = new Map<ts.Symbol, Mount[]>();
  const endpoints: Registration[] = [];

  for (const [file, source] of sources) {
    const factories = new Map<ts.Symbol, "app" | "router">();
    for (const stmt of source.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== "express") continue;
      const clause = stmt.importClause;
      const remember = (id: ts.Identifier, kind: "app" | "router") => {
        const sym = checker.getSymbolAtLocation(id);
        if (sym) factories.set(sym, kind);
      };
      if (clause?.name) remember(clause.name, "app");
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) remember(bindings.name, "app");
      if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
        if ((item.propertyName ?? item.name).text === "Router") remember(item.name, "router");
      }
    }
    const anchor = (n: ts.Node) => ({ file: relative.get(file)!, line: source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1 });
    function walk(node: ts.Node, guards: Guard[]): void {
      if (ts.isIfStatement(node)) {
        const condition = node.expression.getText(source);
        walk(node.thenStatement, [...guards, { ...anchor(node), expression: condition }]);
        if (node.elseStatement) walk(node.elseStatement, [...guards, { ...anchor(node), expression: `!(${condition})` }]);
        return;
      }
      if (ts.isConditionalExpression(node)) {
        const condition = node.condition.getText(source);
        walk(node.whenTrue, [...guards, { ...anchor(node), expression: condition }]);
        walk(node.whenFalse, [...guards, { ...anchor(node), expression: `!(${condition})` }]);
        return;
      }
      if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          node.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
        walk(node.left, guards);
        const lhs = node.left.getText(source);
        walk(node.right, [...guards, { ...anchor(node), expression:
          node.operatorToken.kind === ts.SyntaxKind.BarBarToken ? `!(${lhs})` : lhs }]);
        return;
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
        const expr = node.initializer.expression;
        const member = ts.isPropertyAccessExpression(expr) && expr.name.text === "Router";
        const factory = checker.getSymbolAtLocation(member ? expr.expression : expr);
        const binding = symbol(node.name);
        const kind = factory && factories.get(factory);
        if (binding && kind) (member || kind === "router" ? routers : roots).add(binding);
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression)) {
        const receiver = symbol(node.expression.expression);
        const verb = node.expression.name.text;
        const args = [...node.arguments];
        const prefix = args[0] && ts.isStringLiteralLike(args[0]) ? args.shift() as ts.StringLiteralLike : undefined;
        if (receiver && verb === "use") {
          // Middleware may precede the child, and several routers can share one prefix.
          // Dynamic prefixes cannot establish a mounted URL.
          if (prefix || args.length === 1 && ts.isIdentifier(args[0]!)) for (const arg of args) {
            if (!ts.isIdentifier(arg)) continue;
            const child = symbol(arg);
            if (!child) continue;
            const list = mounts.get(child) ?? [];
            list.push({ parent: receiver, prefix: prefix?.text ?? "", ...anchor(node), guards });
            mounts.set(child, list);
          }
        } else if (receiver && prefix && /^(get|post|put|delete|patch|head|options|all)$/.test(verb) && args.length) {
          endpoints.push({ receiver, route: prefix.text, method: verb === "all" ? "ANY" : verb.toUpperCase(), ...anchor(node), guards });
        }
      }
      ts.forEachChild(node, child => walk(child, guards));
    }
    walk(source, []);
  }
  function paths(receiver: ts.Symbol, seen: Set<ts.Symbol>): Mount[][] {
    if (roots.has(receiver)) return [[]];
    if (!routers.has(receiver) || seen.has(receiver)) return [];
    const visited = new Set(seen).add(receiver);
    return (mounts.get(receiver) ?? []).flatMap(m => paths(m.parent, visited).map(chain => [...chain, m]));
  }
  for (const ep of endpoints) {
    if (!routers.has(ep.receiver) && !roots.has(ep.receiver)) continue;
    covered.add(`${ep.file}:${ep.line}`);
    const chains = paths(ep.receiver, new Set());
    for (const chain of chains.length ? chains : [[]]) {
      const route = ("/" + [...chain.map(m => m.prefix), ep.route].join("/")).replace(/\/+/g, "/").replace(/\/$/, "") || "/";
      const guards = [...chain.flatMap(m => m.guards), ...ep.guards];
      surfaces.push({
        surface_id: `route:${ep.method}:${route}`, kind: "route", facet: "interfaces", denominator: "source_heuristic",
        extractor: "ts-router", file: ep.file, package_root: pkg, lines: [ep.line, ep.line],
        details: { method: ep.method, path: route,
          ...(chain.length ? { mounts: chain.map(({ file, line, prefix }) => ({ file, line, prefix })) } : {}),
          ...(chain.length && chain.every(m => m.file === ep.file) ? { mount_lines: chain.map(m => m.line) } : {}),
          ...(guards.length ? { guards } : {}), ...(!chains.length ? { unresolved_mount: true } : {}),
        },
      });
    }
  }
  return { surfaces, covered };
}
