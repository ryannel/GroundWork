import path from "node:path";
import ts from "typescript";
import type { SurfaceRecord } from "@groundwork/schema";

interface SourceAnchor { file: string; line: number }
interface Guard extends SourceAnchor { expression: string }
interface Mount extends SourceAnchor { parent: ts.Symbol; prefix: string; guards: Guard[] }
interface Registration extends SourceAnchor { receiver: ts.Symbol; method: string; route: string; guards: Guard[]; extractor: "ts-router" | "hono" }

/** Resolve local ES module bindings without reading node_modules or executing application code. */
export function extractExpressMounts(
  files: readonly { abs: string; rel: string }[],
  pkg: string,
  read: (file: string) => string | undefined,
): { surfaces: SurfaceRecord[]; covered: Set<string>; filePrefixes: Map<string, string> } {
  const sources = new Map<string, ts.SourceFile>();
  const relative = new Map(files.map(f => [f.abs, f.rel]));
  for (const { abs } of files) {
    const source = read(abs);
    if (!source || !/['"](?:express|hono|@hono\/zod-openapi|@slack\/bolt)['"]|\.(?:use|route)\s*\(|export\s+(?:\*|\{|default)/.test(source)) continue;
    sources.set(abs, ts.createSourceFile(abs, source, ts.ScriptTarget.Latest, true));
  }
  const surfaces: SurfaceRecord[] = [];
  const covered = new Set<string>();
  const filePrefixes = new Map<string, string>();
  const hasExpressOrHono = [...sources.values()].some(s => /['"](?:express|hono|@hono\/zod-openapi|@slack\/bolt)['"]/.test(s.text));
  if (!hasExpressOrHono) return { surfaces, covered, filePrefixes };
  const options = { allowJs: true, noLib: true, types: [], module: ts.ModuleKind.ESNext };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = name => sources.get(name);
  const tryResolveTargets = (base: string): { resolvedFileName: string } | undefined => {
    const stem = base.replace(/\.js$/, "");
    const targets = [base, ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].flatMap(ext => [stem + ext, path.join(base, "index" + ext)])];
    const found = [...new Set(targets.filter(f => sources.has(f)))];
    return found.length === 1 ? { resolvedFileName: found[0]! } : undefined;
  };
  host.resolveModuleNames = (names, from) => names.map(name => {
    if (name.startsWith(".")) {
      return tryResolveTargets(path.resolve(path.dirname(from), name));
    }
    // Resolve `@/...` alias or `baseUrl: "src"` bare imports against ancestor `src/` directories
    const subPath = name.startsWith("@/") ? name.slice(2) : name;
    let dir = path.dirname(from);
    for (let depth = 0; depth < 8; depth++) {
      const candidate = tryResolveTargets(path.resolve(dir, "src", subPath)) ?? tryResolveTargets(path.resolve(dir, subPath));
      if (candidate) return candidate;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return undefined;
  });
  const checker = ts.createProgram([...sources.keys()], options, host).getTypeChecker();
  function symbol(node: ts.Node): ts.Symbol | undefined {
    const sym = checker.getSymbolAtLocation(node);
    return sym && sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
  }
  const roots = new Set<ts.Symbol>();
  const routers = new Set<ts.Symbol>();
  const honoInstances = new Set<ts.Symbol>();
  const honoBasePaths = new Map<ts.Symbol, string>();
  const mounts = new Map<ts.Symbol, Mount[]>();
  const endpoints: Registration[] = [];

  for (const [file, source] of sources) {
    const factories = new Map<ts.Symbol, "app" | "router" | "hono">();
    for (const stmt of source.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      const mod = stmt.moduleSpecifier.text;
      if (mod !== "express" && mod !== "hono" && mod !== "@hono/zod-openapi" && mod !== "@slack/bolt") continue;
      const clause = stmt.importClause;
      const remember = (id: ts.Identifier, kind: "app" | "router" | "hono") => {
        const sym = checker.getSymbolAtLocation(id);
        if (sym) factories.set(sym, kind);
      };
      if (mod === "express") {
        if (clause?.name) remember(clause.name, "app");
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) remember(bindings.name, "app");
        if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
          if ((item.propertyName ?? item.name).text === "Router") remember(item.name, "router");
        }
      } else if (mod === "@slack/bolt") {
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
          if ((item.propertyName ?? item.name).text === "ExpressReceiver") remember(item.name, "app");
        }
      } else {
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
          const orig = (item.propertyName ?? item.name).text;
          if (orig === "Hono" || orig === "OpenAPIHono") remember(item.name, "hono");
        }
      }
    }
    const anchor = (n: ts.Node) => ({ file: relative.get(file)!, line: source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1 });
    // Unwrap chained Hono calls like `router.get("/a", h1).post("/b", h2)` to find the root identifier
    function rootIdentifier(expr: ts.Expression): ts.Identifier | undefined {
      let cur: ts.Expression = expr;
      while (ts.isCallExpression(cur) && ts.isPropertyAccessExpression(cur.expression)) {
        cur = cur.expression.expression;
      }
      return ts.isIdentifier(cur) ? cur : undefined;
    }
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
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const binding = symbol(node.name);
        if (binding && ts.isCallExpression(node.initializer)) {
          const expr = node.initializer.expression;
          // `new Hono().basePath("/api/v1")`
          if (ts.isPropertyAccessExpression(expr) && expr.name.text === "basePath" &&
              ts.isNewExpression(expr.expression) && ts.isIdentifier(expr.expression.expression) &&
              factories.get(checker.getSymbolAtLocation(expr.expression.expression)!) === "hono") {
            honoInstances.add(binding);
            routers.add(binding);
            const bpArg = node.initializer.arguments[0];
            if (bpArg && ts.isStringLiteralLike(bpArg)) honoBasePaths.set(binding, bpArg.text);
          } else {
            const member = ts.isPropertyAccessExpression(expr) && expr.name.text === "Router";
            const factory = checker.getSymbolAtLocation(member ? expr.expression : expr);
            const kind = factory && factories.get(factory);
            if (kind === "app" || kind === "router") (member || kind === "router" ? routers : roots).add(binding);
          }
        } else if (binding && ts.isNewExpression(node.initializer) && ts.isIdentifier(node.initializer.expression)) {
          const factory = checker.getSymbolAtLocation(node.initializer.expression);
          const kind = factory && factories.get(factory);
          if (kind === "hono") {
            honoInstances.add(binding);
            routers.add(binding);
          } else if (kind === "app") {
            roots.add(binding);
          }
        } else if (binding && ts.isIdentifier(node.initializer)) {
          const target = symbol(node.initializer);
          if (target && target !== binding) {
            const list = mounts.get(target) ?? [];
            list.push({ parent: binding, prefix: "", ...anchor(node), guards });
            mounts.set(target, list);
          }
        }
      }
      if (ts.isCallExpression(node) && !ts.isPropertyAccessExpression(node.expression) && node.arguments.length > 0) {
        const calleeSym = symbol(node.expression);
        const decl = calleeSym?.valueDeclaration ?? calleeSym?.declarations?.[0];
        let fnLike: ts.FunctionLikeDeclaration | undefined;
        if (decl && (ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl) || ts.isArrowFunction(decl))) {
          fnLike = decl;
        } else if (decl && ts.isVariableDeclaration(decl) && decl.initializer &&
            (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
          fnLike = decl.initializer;
        }
        if (fnLike) {
          for (let k = 0; k < Math.min(node.arguments.length, fnLike.parameters.length); k++) {
            const arg = node.arguments[k]!;
            const param = fnLike.parameters[k]!;
            if (!ts.isIdentifier(arg) || !ts.isIdentifier(param.name)) continue;
            const argSym = symbol(arg);
            const paramSym = symbol(param.name);
            if (argSym && paramSym && argSym !== paramSym) {
              const list = mounts.get(paramSym) ?? [];
              list.push({ parent: argSym, prefix: "", ...anchor(node), guards });
              mounts.set(paramSym, list);
            }
          }
        }
      }
      if (ts.isReturnStatement(node) && node.expression && ts.isIdentifier(node.expression)) {
        const retSym = symbol(node.expression);
        // Link returned router variable to its enclosing function symbol so `app.use(buildRouter(...))` resolves
        let parent: ts.Node | undefined = node.parent;
        while (parent && !ts.isFunctionLike(parent)) parent = parent.parent;
        let fnSym: ts.Symbol | undefined;
        if (parent && ts.isFunctionDeclaration(parent) && parent.name) {
          fnSym = symbol(parent.name);
        } else if (parent && (ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) &&
            parent.parent && ts.isVariableDeclaration(parent.parent) && ts.isIdentifier(parent.parent.name)) {
          fnSym = symbol(parent.parent.name);
        } else if (parent && (ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) &&
            parent.parent && ts.isExportAssignment(parent.parent)) {
          fnSym = checker.getSymbolAtLocation(source)?.exports?.get("default" as ts.__String);
        }
        if (retSym && fnSym && retSym !== fnSym) {
          const list = mounts.get(retSym) ?? [];
          list.push({ parent: fnSym, prefix: "", ...anchor(node), guards });
          mounts.set(retSym, list);
        }
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const exprTarget = node.expression.expression;
        const recvId = ts.isIdentifier(exprTarget)
          ? exprTarget
          : (ts.isPropertyAccessExpression(exprTarget) && exprTarget.name.text === "router" && ts.isIdentifier(exprTarget.expression))
            ? exprTarget.expression
            : rootIdentifier(exprTarget);
        const receiver = recvId ? symbol(recvId) : undefined;
        const verb = node.expression.name.text;
        const args = [...node.arguments];
        const resolveStringConst = (expr: ts.Expression): string | undefined => {
          if (ts.isStringLiteralLike(expr)) return expr.text;
          if (ts.isIdentifier(expr)) {
            const s = symbol(expr);
            const decl = s?.valueDeclaration ?? s?.declarations?.[0];
            if (decl && ts.isVariableDeclaration(decl) && decl.initializer && ts.isStringLiteralLike(decl.initializer)) {
              return decl.initializer.text;
            }
          }
          return undefined;
        };
        const firstConst = args[0] ? resolveStringConst(args[0]) : undefined;
        const prefixText = firstConst !== undefined ? (args.shift(), firstConst) : undefined;
        if (receiver && (verb === "use" || verb === "route")) {
          // Middleware may precede the child, and several routers can share one prefix.
          // Dynamic prefixes cannot establish a mounted URL.
          const singleMount = args.length === 1 && (ts.isIdentifier(args[0]!) || ts.isCallExpression(args[0]!) || ts.isArrayLiteralExpression(args[0]!));
          const mountItems = args.flatMap(a => ts.isArrayLiteralExpression(a) ? [...a.elements] : [a]);
          if (prefixText !== undefined || singleMount) for (const arg of mountItems) {
            const childExpr = ts.isIdentifier(arg) ? arg : ts.isCallExpression(arg) ? arg.expression : undefined;
            if (!childExpr || !ts.isIdentifier(childExpr)) continue;
            const child = symbol(childExpr);
            if (!child) continue;
            const list = mounts.get(child) ?? [];
            list.push({ parent: receiver, prefix: prefixText ?? "", ...anchor(node), guards });
            mounts.set(child, list);
            if (verb === "route") {
              const loc = anchor(node);
              covered.add(`${loc.file}:${loc.line}`);
            }
          }
        } else if (receiver && prefixText !== undefined && /^(get|post|put|delete|patch|head|options|all)$/.test(verb) && args.length) {
          endpoints.push({
            receiver, route: prefixText,
            method: verb === "all" ? "ANY" : verb.toUpperCase(),
            extractor: honoInstances.has(receiver) ? "hono" : "ts-router",
            ...anchor(node), guards,
          });
        }
      }
      ts.forEachChild(node, child => walk(child, guards));
    }
    walk(source, []);
  }
  // Any symbol mounted as a child of a router is itself a router (even when created by a helper like createRouter()).
  for (const child of mounts.keys()) routers.add(child);
  // Any Hono instance that is never mounted into another Hono instance is an application root.
  for (const h of honoInstances) {
    if (!mounts.has(h)) roots.add(h);
  }
  // Factory functions that return an app/Hono instance (e.g. `function createApp() { const app = new OpenAPIHono(); return app; }`)
  // and are never mounted into another router act as application roots.
  for (const mountList of mounts.values()) {
    for (const m of mountList) {
      if (!mounts.has(m.parent) && !routers.has(m.parent)) {
        roots.add(m.parent);
      }
    }
  }
  function paths(receiver: ts.Symbol, seen: Set<ts.Symbol>): Mount[][] {
    if (roots.has(receiver)) {
      const bp = honoBasePaths.get(receiver);
      return bp ? [[{ parent: receiver, prefix: bp, file: "", line: 0, guards: [] }]] : [[]];
    }
    if (!routers.has(receiver) || seen.has(receiver)) return [];
    const visited = new Set(seen).add(receiver);
    const bp = honoBasePaths.get(receiver);
    const bpPrefix = bp ? [{ parent: receiver, prefix: bp, file: "", line: 0, guards: [] }] : [];
    return (mounts.get(receiver) ?? []).flatMap(m => paths(m.parent, visited).map(chain => [...chain, m, ...bpPrefix]));
  }
  // Record unambiguous file-level mount prefixes for Hono/OpenAPIHono sub-routers whose routes use `.openapi(...)`.
  const prefixesByFile = new Map<string, Set<string>>();
  for (const child of mounts.keys()) {
    const declFile = child.valueDeclaration?.getSourceFile().fileName ?? child.declarations?.[0]?.getSourceFile().fileName;
    const rel = declFile ? relative.get(declFile) : undefined;
    if (!rel) continue;
    for (const chain of paths(child, new Set())) {
      const fullPrefix = ("/" + chain.map(m => m.prefix).join("/")).replace(/\/+/g, "/").replace(/\/$/, "");
      if (!fullPrefix) continue;
      const set = prefixesByFile.get(rel) ?? new Set<string>();
      set.add(fullPrefix);
      prefixesByFile.set(rel, set);
    }
  }
  for (const [rel, set] of prefixesByFile) {
    if (set.size === 1) filePrefixes.set(rel, [...set][0]!);
  }
  for (const ep of endpoints) {
    if (!routers.has(ep.receiver) && !roots.has(ep.receiver)) continue;
    covered.add(`${ep.file}:${ep.line}`);
    const chains = paths(ep.receiver, new Set());
    // File-based Express routing (e.g. `src/router/api/v1/customers/[customerId]/get.ts` or root `src/router/get.ts` with `router.get('/', ...)`)
    const fileRouteMatch = !chains.length && ep.route === "/"
      ? ep.file.replace(/\\/g, "/").match(/(?:^|\/)(?:router|routes)(?:\/(.+))?\/(?:get|post|put|patch|delete|head|options)\.(?:[cm]?[jt]sx?)$/i)
      : undefined;
    const fileRoutePrefix = fileRouteMatch
      ? (fileRouteMatch[1] ? "/" + fileRouteMatch[1].replace(/\[([^\]]+)\]/g, ":$1") : "/")
      : undefined;
    for (const chain of chains.length ? chains : [[]]) {
      const route = ("/" + [...(fileRoutePrefix ? [fileRoutePrefix] : chain.map(m => m.prefix)), ep.route].join("/")).replace(/\/+/g, "/").replace(/\/$/, "") || "/";
      const guards = [...chain.flatMap(m => m.guards), ...ep.guards];
      const realMounts = chain.filter(m => m.file !== "");
      surfaces.push({
        surface_id: `route:${ep.method}:${route}`, kind: "route", facet: "interfaces", denominator: "source_heuristic",
        extractor: ep.extractor, file: ep.file, package_root: pkg, lines: [ep.line, ep.line],
        details: { method: ep.method, path: route,
          ...(realMounts.length ? { mounts: realMounts.map(({ file, line, prefix }) => ({ file, line, prefix })) } : {}),
          ...(realMounts.length && realMounts.every(m => m.file === ep.file) ? { mount_lines: realMounts.map(m => m.line) } : {}),
          ...(guards.length ? { guards } : {}), ...(!chains.length && !fileRoutePrefix ? { unresolved_mount: true } : {}),
        },
      });
    }
  }
  return { surfaces, covered, filePrefixes };
}
