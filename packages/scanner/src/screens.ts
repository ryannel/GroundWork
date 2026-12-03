import path from "node:path";
import ts from "typescript";
import type {
  CallGraphEvidence,
  CallGraphLogicNode,
  ScreenApiCall,
  ScreenBlockKind,
  ScreenBlueprint,
  ScreenBlueprintBlock,
  ScreenBlueprintEvidence,
  ScreenChildComponent,
  ScreenNavLink,
  SurfaceRecord,
} from "@groundwork/schema";

const SKIP_LAYOUT_TAGS = new Set([
  "div",
  "span",
  "p",
  "br",
  "hr",
  "svg",
  "path",
  "g",
  "circle",
  "rect",
  "img",
  "i",
  "b",
  "strong",
  "em",
  "small",
  "label",
  "input",
  "select",
  "option",
  "textarea",
  "li",
  "tr",
  "td",
  "th",
  "thead",
  "tbody",
  "tfoot",
  "Box",
  "Stack",
  "VStack",
  "HStack",
  "Flex",
  "Center",
  "Container",
  "Wrapper",
  "Spacer",
  "Divider",
  "Fragment",
  "React.Fragment",
  "Typography",
  "Text",
  "Heading",
  "Icon",
  "Tooltip",
  "Portal",
  "Suspense",
  "ErrorBoundary",
]);

const WRAPPER_SHELL_TAGS = new Set([
  "PageStructure",
  "PageLayout",
  "Layout",
  "AppShell",
  "MainLayout",
  "Shell",
]);

function posix(p: string): string {
  return p.split(path.sep).join("/");
}

function getLine(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function extractStringLiteral(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) {
      const exprText = span.expression.getText().trim();
      const paramName = exprText.split(".").pop()?.replace(/[^a-zA-Z0-9_]/g, "") || "param";
      out += `{${paramName}}${span.literal.text}`;
    }
    return out;
  }
  if (ts.isJsxExpression(node) && node.expression) {
    return extractStringLiteral(node.expression);
  }
  return undefined;
}

function extractJsxText(node: ts.JsxElement | ts.JsxFragment): string {
  const parts: string[] = [];
  for (const child of node.children) {
    if (ts.isJsxText(child)) {
      const t = child.getText().replace(/\s+/g, " ").trim();
      if (t) parts.push(t);
    } else if (ts.isJsxExpression(child) && child.expression) {
      const lit = extractStringLiteral(child.expression);
      if (lit) parts.push(lit);
    }
  }
  return parts.join(" ").trim();
}

function humanizeRoute(route: string): string {
  if (route === "/") return "Home";
  return route
    .replace(/^\//, "")
    .split("/")
    .map((seg) => {
      if (seg.startsWith("{") && seg.endsWith("}")) return seg;
      return seg
        .split(/[-_]+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
    })
    .join(" / ");
}

function classifyBlock(tagName: string, isDynamicOverlay: boolean): { kind: ScreenBlockKind; overlay: boolean } {
  const lower = tagName.toLowerCase();
  if (/drawer|sheet|popover|flyout/.test(lower)) {
    return { kind: "drawer", overlay: true };
  }
  if (isDynamicOverlay || /modal|dialog|confirm/.test(lower)) {
    return { kind: "modal", overlay: true };
  }
  if (/^tabs$|verticaltabs|tabbar|stepper|wizardsteps/.test(lower)) {
    return { kind: "tabs", overlay: false };
  }
  if (/actionbar|toolbar|bulkbar|filterbar|searchbar|commandbar/.test(lower)) {
    return { kind: "action_bar", overlay: false };
  }
  if (lower === "header" || /pageheader|appbar|topbar|hero|banner/.test(lower)) {
    return { kind: "header", overlay: false };
  }
  if (lower === "nav" || /navbar|sidebar|breadcrumb|navigation|menu/.test(lower)) {
    return { kind: "nav", overlay: false };
  }
  if (lower === "table" || /table|datagrid|gridview/.test(lower)) {
    return { kind: "table", overlay: false };
  }
  if (lower === "form" || /form|editor|creator|wizard|setup/.test(lower)) {
    return { kind: "form", overlay: false };
  }
  if (/list|feed|timeline|catalog|rows/.test(lower)) {
    return { kind: "list", overlay: false };
  }
  if (/card|tile|summary|metric|kpi|stat/.test(lower)) {
    return { kind: "cards", overlay: false };
  }
  if (lower === "button" || /^button$|iconbutton|submitbutton|cta/.test(lower)) {
    return { kind: "cta", overlay: false };
  }
  if (lower === "section" || lower === "main" || lower === "aside" || /section|panel|accordion/.test(lower)) {
    return { kind: "section", overlay: false };
  }
  return { kind: "component", overlay: false };
}

function normalizeRoutePath(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.startsWith("mailto:") || trimmed.startsWith("#")) {
    return undefined;
  }
  if (!trimmed.startsWith("/")) return undefined;
  const noQuery = trimmed.split(/[?#]/)[0] || "/";
  const collapsed = noQuery.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  return collapsed;
}

function routeSegments(route: string): string[] {
  return route.replace(/^\//, "").split("/").filter(Boolean);
}

function matchRouteToSurface(
  targetRoute: string,
  candidates: readonly { readonly route: string; readonly surface_id: string }[],
): string | undefined {
  const exact = candidates.find((c) => c.route === targetRoute);
  if (exact) return exact.surface_id;

  const targetSegs = routeSegments(targetRoute);
  let best: { surface_id: string; score: number } | undefined;
  for (const c of candidates) {
    const cSegs = routeSegments(c.route);
    if (cSegs.length !== targetSegs.length) continue;
    let score = 0;
    let ok = true;
    for (let i = 0; i < cSegs.length; i++) {
      const cs = cSegs[i]!;
      const tsSeg = targetSegs[i]!;
      const cIsParam = cs.startsWith("{") && cs.endsWith("}");
      const tIsParam = tsSeg.startsWith("{") && tsSeg.endsWith("}");
      if (cs === tsSeg) {
        score += 3;
      } else if (cIsParam && tIsParam) {
        score += 2;
      } else if (cIsParam) {
        score += 1;
      } else {
        ok = false;
        break;
      }
    }
    if (ok && (!best || score > best.score)) {
      best = { surface_id: c.surface_id, score };
    }
  }
  return best?.surface_id;
}

function loadTsConfigAliases(
  absRepo: string,
  allFiles: readonly string[],
  readFile: (absPath: string) => string | undefined,
): Map<string, string> {
  const aliases = new Map<string, string>();
  const tsConfigs = allFiles
    .filter((f) => path.basename(f).toLowerCase() === "tsconfig.json")
    .sort((a, b) => a.length - b.length);
  if (tsConfigs.length === 0) {
    tsConfigs.push(path.join(absRepo, "tsconfig.json"));
  }
  for (const cfgPath of tsConfigs) {
    const raw = readFile(cfgPath);
    if (!raw) continue;
    try {
      const cleaned = raw
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1")
        .replace(/,\s*([}\]])/g, "$1");
      const parsed = JSON.parse(cleaned) as {
        compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
      };
      const cfgDirRel = posix(path.relative(absRepo, path.dirname(cfgPath)));
      const baseUrl = parsed.compilerOptions?.baseUrl ?? ".";
      const paths = parsed.compilerOptions?.paths ?? {};
      for (const [key, targets] of Object.entries(paths)) {
        const target = targets[0];
        if (!target) continue;
        const prefix = key.replace(/\*$/, "");
        const targetPrefix = posix(path.join(cfgDirRel, baseUrl, target.replace(/\*$/, "")));
        if (!aliases.has(prefix)) aliases.set(prefix, targetPrefix);
      }
    } catch {
      // Ignore malformed tsconfig
    }
  }
  return aliases;
}

function resolveImportToRepoFile(
  specifier: string,
  fromRelFile: string,
  fileSet: ReadonlySet<string>,
  aliases: ReadonlyMap<string, string>,
): string | undefined {
  let candidateBase: string | undefined;
  if (specifier.startsWith(".")) {
    candidateBase = posix(path.join(path.dirname(fromRelFile), specifier));
  } else {
    for (const [prefix, targetPrefix] of aliases.entries()) {
      if (specifier.startsWith(prefix)) {
        candidateBase = posix(path.join(targetPrefix, specifier.slice(prefix.length)));
        break;
      }
    }
  }
  if (!candidateBase) return undefined;
  candidateBase = candidateBase.replace(/^\.\//, "");
  const exts = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];
  for (const ext of exts) {
    const full = `${candidateBase}${ext}`;
    if (fileSet.has(full)) return full;
  }
  return undefined;
}

function extractNavAndApiFromSource(
  sf: ts.SourceFile,
  relFile: string,
  viaApi: "direct" | "hook",
  candidates: readonly { readonly route: string; readonly surface_id: string }[],
  navLinks: ScreenNavLink[],
  apiCalls: ScreenApiCall[],
): void {
  const seenNav = new Set(navLinks.map((n) => `${n.via}:${n.target_route}`));
  const seenApi = new Set(apiCalls.map((a) => `${a.method ?? ""}:${a.path}`));
  const usesRouter = /\b(useRouter|useNavigation|useNavigate)\b/.test(sf.text);

  const addNav = (raw: string | undefined, via: ScreenNavLink["via"], line: number, label?: string) => {
    if (!raw) return;
    const normalized = normalizeRoutePath(raw);
    if (!normalized) return;
    const key = `${via}:${normalized}`;
    if (seenNav.has(key)) return;
    seenNav.add(key);
    const target_surface_id = matchRouteToSurface(normalized, candidates);
    navLinks.push({
      target_route: normalized,
      ...(target_surface_id ? { target_surface_id } : {}),
      via,
      ...(label ? { label } : {}),
      file: relFile,
      line,
    });
  };

  const visit = (node: ts.Node) => {
    // <Link href="..."> or <a href="/...">
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      if (tag === "Link" || tag === "NextLink" || tag === "a" || /link$/i.test(tag)) {
        for (const attr of node.attributes.properties) {
          if (ts.isJsxAttribute(attr) && (attr.name.getText(sf) === "href" || attr.name.getText(sf) === "to")) {
            const val = attr.initializer
              ? ts.isStringLiteral(attr.initializer)
                ? attr.initializer.text
                : ts.isJsxExpression(attr.initializer)
                  ? extractStringLiteral(attr.initializer.expression)
                  : undefined
              : undefined;
            const parentEl = ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent) ? node.parent : undefined;
            const label = parentEl ? extractJsxText(parentEl).slice(0, 60) || undefined : undefined;
            addNav(val, "link", getLine(sf, node.getStart(sf)), label);
          }
        }
      }
    }

    // router.push(...), router.replace(...), destructured push(...)/replace(...), redirect(...), fetch(...)
    if (ts.isCallExpression(node)) {
      const exprText = node.expression.getText(sf);
      const firstArg = node.arguments[0];
      const line = getLine(sf, node.getStart(sf));
      if (/\bredirect$/.test(exprText)) {
        addNav(extractStringLiteral(firstArg), "redirect", line);
      } else if (
        (/\.(push|replace|navigate)$/.test(exprText) && /router|nav/i.test(exprText)) ||
        (usesRouter && (exprText === "push" || exprText === "replace" || exprText === "navigate"))
      ) {
        const via = exprText.endsWith("replace") ? "router_replace" : "router_push";
        addNav(extractStringLiteral(firstArg), via, line);
      } else if (/\bfetch$/.test(exprText) || /\.(get|post|put|patch|delete)$/.test(exprText)) {
        const url = extractStringLiteral(firstArg);
        if (url && (url.startsWith("/") || url.startsWith("http"))) {
          const methodMatch = exprText.match(/\.(get|post|put|patch|delete)$/i);
          const method = methodMatch ? methodMatch[1]!.toUpperCase() : undefined;
          const apiKey = `${method ?? ""}:${url}`;
          if (!seenApi.has(apiKey)) {
            seenApi.add(apiKey);
            apiCalls.push({
              ...(method ? { method } : {}),
              path: url,
              via: viaApi,
              file: relFile,
              line,
            });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function collectLogicHttpCalls(nodes: readonly CallGraphLogicNode[] | undefined, out: Set<string>): void {
  if (!nodes) return;
  for (const n of nodes) {
    if (n.kind === "http_call" && n.target) out.add(n.target);
    collectLogicHttpCalls(n.then, out);
    collectLogicHttpCalls(n.else, out);
    collectLogicHttpCalls(n.finally, out);
    if (n.lanes) {
      for (const lane of n.lanes) collectLogicHttpCalls(lane, out);
    }
  }
}

export function buildScreenBlueprints(
  absRepo: string,
  allFiles: readonly string[],
  repoName: string,
  commit: string,
  scannedAt: string,
  surfaces: readonly SurfaceRecord[],
  callGraph: CallGraphEvidence,
  readFile: (absPath: string) => string | undefined,
): ScreenBlueprintEvidence {
  const screenSurfaces = surfaces.filter((s) => s.kind === "screen");
  if (screenSurfaces.length === 0) {
    return {
      schema_version: 1,
      repo_name: repoName,
      commit,
      scanned_at: scannedAt,
      screens: [],
    };
  }

  const relFiles = allFiles.map((f) => posix(path.isAbsolute(f) ? path.relative(absRepo, f) : f));
  const fileSet = new Set(relFiles);
  const aliases = loadTsConfigAliases(absRepo, allFiles, readFile);

  // Build route candidate list per package_root
  const routesByPkg = new Map<string, { route: string; surface_id: string }[]>();
  for (const s of screenSurfaces) {
    const route = s.surface_id.replace(/^screen:/, "");
    const list = routesByPkg.get(s.package_root) ?? [];
    list.push({ route, surface_id: s.surface_id });
    routesByPkg.set(s.package_root, list);
  }

  // Index call-graph symbols by file, by short name (for destructured store/hook calls), & adjacency list
  const symbolsByFile = new Map<string, string[]>();
  const symbolsByName = new Map<string, string[]>();
  for (const sym of callGraph.symbols) {
    const list = symbolsByFile.get(sym.file) ?? [];
    list.push(sym.id);
    symbolsByFile.set(sym.file, list);
    if (sym.name.length >= 4) {
      const byName = symbolsByName.get(sym.name) ?? [];
      byName.push(sym.id);
      symbolsByName.set(sym.name, byName);
    }
  }
  const edgesByFrom = new Map<string, string[]>();
  for (const edge of callGraph.edges) {
    if (!edge.to_symbol) continue;
    const list = edgesByFrom.get(edge.from_symbol) ?? [];
    list.push(edge.to_symbol);
    edgesByFrom.set(edge.from_symbol, list);
  }

  // Index outbound_call surfaces by file
  const outboundsByFile = new Map<string, SurfaceRecord[]>();
  for (const s of surfaces) {
    if (s.kind !== "outbound_call") continue;
    const list = outboundsByFile.get(s.file) ?? [];
    list.push(s);
    outboundsByFile.set(s.file, list);
  }

  const screens: ScreenBlueprint[] = [];

  for (const surface of screenSurfaces) {
    const relFile = posix(surface.file);
    const route = surface.surface_id.replace(/^screen:/, "");
    const absFile = path.join(absRepo, relFile);
    const sourceText = readFile(absFile);
    const pkgCandidates = routesByPkg.get(surface.package_root) ?? [];

    const framework: ScreenBlueprint["framework"] =
      /(?:^|\/)app\/.+\/page\.[tj]sx?$/.test(relFile)
        ? "nextjs-app"
        : /(?:^|\/)pages\/.+\.[tj]sx?$/.test(relFile)
          ? "nextjs-pages"
          : "other";

    // Extract Next.js route group e.g. (common), (no-appbar), (empty)
    const groupMatch = relFile.match(/\/app\/(\([^/]+\))\//);
    const layout_group = groupMatch ? groupMatch[1] : undefined;

    // Collect ancestor layout files + sibling loading/error files
    const layout_files: string[] = [];
    if (framework === "nextjs-app") {
      let curDir = posix(path.dirname(relFile));
      for (const sibling of ["loading.tsx", "loading.ts", "error.tsx", "error.ts"]) {
        const sibPath = `${curDir}/${sibling}`;
        if (fileSet.has(sibPath)) layout_files.push(sibPath);
      }
      while (curDir && curDir !== ".") {
        for (const lay of ["layout.tsx", "layout.ts", "layout.jsx", "layout.js"]) {
          const layPath = `${curDir}/${lay}`;
          if (fileSet.has(layPath)) layout_files.push(layPath);
        }
        if (curDir.endsWith("/app") || curDir === "app") break;
        const parent = posix(path.dirname(curDir));
        if (parent === curDir) break;
        curDir = parent;
      }
    }

    if (!sourceText) {
      screens.push({
        surface_id: surface.surface_id,
        route,
        file: relFile,
        package_root: surface.package_root,
        framework,
        rendering: "unknown",
        ...(layout_group ? { layout_group } : {}),
        ...(layout_files.length > 0 ? { layout_files } : {}),
        title: humanizeRoute(route),
        blocks: [],
        nav_links: [],
        api_calls: [],
        child_components: [],
      });
      continue;
    }

    const scriptKind = relFile.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : relFile.endsWith(".jsx")
        ? ts.ScriptKind.JSX
        : relFile.endsWith(".ts")
          ? ts.ScriptKind.TS
          : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(relFile, sourceText, ts.ScriptTarget.Latest, true, scriptKind);

    // Detect rendering directive
    let rendering: ScreenBlueprint["rendering"] = framework === "nextjs-app" ? "server" : "unknown";
    const firstStmt = sf.statements[0];
    if (firstStmt && ts.isExpressionStatement(firstStmt) && ts.isStringLiteral(firstStmt.expression)) {
      if (firstStmt.expression.text === "use client") rendering = "client";
      else if (firstStmt.expression.text === "use server") rendering = "server";
    }

    // Collect imports and dynamic() imports
    const importMap = new Map<string, string>(); // identifier -> repo-relative file
    const dynamicComponents = new Map<string, { file?: string; overlay: boolean }>();
    const localHookFiles = new Set<string>();

    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const spec = stmt.moduleSpecifier.text;
        const resolved = resolveImportToRepoFile(spec, relFile, fileSet, aliases);
        if (resolved && stmt.importClause) {
          if (stmt.importClause.name) {
            importMap.set(stmt.importClause.name.text, resolved);
          }
          if (stmt.importClause.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
            for (const el of stmt.importClause.namedBindings.elements) {
              importMap.set(el.name.text, resolved);
            }
          }
          if (spec.startsWith(".") && /hook|state|action|api|service|fetch|query/i.test(spec)) {
            localHookFiles.add(resolved);
          }
        }
      }
      // const FooModal = dynamic(() => import('./components/FooModal'), ...)
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.initializer && ts.isCallExpression(decl.initializer)) {
            const callee = decl.initializer.expression.getText(sf);
            if (callee === "dynamic" || callee === "lazy" || callee === "React.lazy") {
              const dynName = decl.name.text;
              const dynText = decl.initializer.getText(sf);
              const impMatch = dynText.match(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/);
              const resolved = impMatch ? resolveImportToRepoFile(impMatch[1]!, relFile, fileSet, aliases) : undefined;
              const isOverlay = /modal|drawer|dialog|sheet|popup|flyout/i.test(dynName);
              dynamicComponents.set(dynName, { file: resolved, overlay: isOverlay });
              if (resolved) importMap.set(dynName, resolved);
            }
          }
        }
      }
    }

    let inferredTitle: string | undefined;
    let breadcrumbs: string[] | undefined;
    const tabs: { label: string; value?: string }[] = [];
    const blocks: ScreenBlueprintBlock[] = [];
    const seenBlockKeys = new Set<string>();
    const usedComponents = new Map<string, ScreenChildComponent>();

    // Check export const metadata = { title: '...' }
    for (const stmt of sf.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === "metadata" && decl.initializer && ts.isObjectLiteralExpression(decl.initializer)) {
            for (const prop of decl.initializer.properties) {
              if (ts.isPropertyAssignment(prop) && prop.name.getText(sf) === "title") {
                const t = extractStringLiteral(prop.initializer);
                if (t) inferredTitle = t;
              }
            }
          }
        }
      }
    }

    const extractPropsMeta = (attrs: ts.JsxAttributes) => {
      let handlerProp: string | undefined;
      let titleProp: string | undefined;
      let labelProp: string | undefined;
      let propBreadcrumbs: string[] | undefined;
      let propTabs: { label: string; value?: string }[] | undefined;

      for (const attr of attrs.properties) {
        if (!ts.isJsxAttribute(attr)) continue;
        const name = attr.name.getText(sf);
        const init = attr.initializer;
        if (!init) continue;

        if (name === "title") {
          titleProp = ts.isStringLiteral(init)
            ? init.text
            : ts.isJsxExpression(init)
              ? extractStringLiteral(init.expression)
              : undefined;
        } else if (name === "label" || name === "heading" || name === "placeholder") {
          labelProp = ts.isStringLiteral(init)
            ? init.text
            : ts.isJsxExpression(init)
              ? extractStringLiteral(init.expression)
              : undefined;
        } else if (name === "breadcrumbs" && ts.isJsxExpression(init) && init.expression && ts.isArrayLiteralExpression(init.expression)) {
          const items = init.expression.elements
            .map((e) => (ts.isExpression(e) ? extractStringLiteral(e) : undefined))
            .filter((x): x is string => Boolean(x));
          if (items.length > 0) propBreadcrumbs = items;
        } else if (name === "tabs" && ts.isJsxExpression(init) && init.expression && ts.isArrayLiteralExpression(init.expression)) {
          const items: { label: string; value?: string }[] = [];
          for (const el of init.expression.elements) {
            if (ts.isObjectLiteralExpression(el)) {
              let l: string | undefined;
              let v: string | undefined;
              for (const p of el.properties) {
                if (ts.isPropertyAssignment(p)) {
                  const pn = p.name.getText(sf);
                  if (pn === "label" || pn === "title") l = extractStringLiteral(p.initializer);
                  if (pn === "value" || pn === "id") v = extractStringLiteral(p.initializer);
                }
              }
              if (l) items.push({ label: l, ...(v ? { value: v } : {}) });
            }
          }
          if (items.length > 0) propTabs = items;
        } else if (/^on[A-Z]/.test(name) && !handlerProp && ts.isJsxExpression(init) && init.expression) {
          const raw = init.expression.getText(sf).replace(/\s+/g, " ").trim();
          const cleaned = raw.length > 48 ? `${raw.slice(0, 45)}…` : raw;
          handlerProp = `${name} → ${cleaned}`;
        }
      }
      return { handlerProp, titleProp, labelProp, propBreadcrumbs, propTabs };
    };

    const simplifyCondition = (expr: ts.Expression): string => {
      const raw = expr.getText(sf).replace(/\s+/g, " ").trim();
      const short = raw.replace(/^state\.searchParams\./, "").replace(/^state\./, "");
      return short.length > 48 ? `${short.slice(0, 45)}…` : short;
    };

    const walkJsx = (node: ts.Node, conditional?: string) => {
      // Conditional rendering: cond && <Comp /> or cond ? <A /> : <B />
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        const cond = simplifyCondition(node.left);
        walkJsx(node.right, cond);
        return;
      }
      if (ts.isConditionalExpression(node)) {
        const cond = simplifyCondition(node.condition);
        walkJsx(node.whenTrue, cond);
        walkJsx(node.whenFalse, `!(${cond})`);
        return;
      }

      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = opening.tagName.getText(sf);
        const line = getLine(sf, opening.getStart(sf));
        const meta = extractPropsMeta(opening.attributes);

        if (meta.propBreadcrumbs && !breadcrumbs) breadcrumbs = meta.propBreadcrumbs;
        if (meta.propTabs && tabs.length === 0) tabs.push(...meta.propTabs);
        if (tag === "h1" && ts.isJsxElement(node) && !inferredTitle) {
          const h1Text = extractJsxText(node);
          if (h1Text) inferredTitle = h1Text;
        }
        if (WRAPPER_SHELL_TAGS.has(tag) && meta.titleProp && !inferredTitle) {
          inferredTitle = meta.titleProp;
        }

        // Track PascalCase child components
        if (/^[A-Z]/.test(tag) && !SKIP_LAYOUT_TAGS.has(tag) && !WRAPPER_SHELL_TAGS.has(tag)) {
          const dyn = dynamicComponents.get(tag);
          const resolvedFile = dyn?.file ?? importMap.get(tag);
          const classified = classifyBlock(tag, Boolean(dyn?.overlay));
          if (!usedComponents.has(tag)) {
            usedComponents.set(tag, {
              name: tag,
              ...(resolvedFile ? { file: resolvedFile } : {}),
              ...(dyn ? { dynamic: true } : {}),
              ...(classified.overlay ? { overlay: true } : {}),
            });
          }
        }

        // Emit wireframe block for non-layout, non-shell elements
        const isSkipped = SKIP_LAYOUT_TAGS.has(tag) || WRAPPER_SHELL_TAGS.has(tag);
        if (!isSkipped && blocks.length < 40) {
          const dyn = dynamicComponents.get(tag);
          const { kind, overlay } = classifyBlock(tag, Boolean(dyn?.overlay));
          const jsxText = ts.isJsxElement(node) ? extractJsxText(node).slice(0, 60) : "";
          const label =
            meta.titleProp ||
            meta.labelProp ||
            jsxText ||
            (kind === "tabs" && meta.propTabs ? meta.propTabs.map((t) => t.label).join(" | ") : "") ||
            tag;
          const resolvedFile = dyn?.file ?? importMap.get(tag);
          const blockKey = `${kind}:${tag}:${label}:${conditional ?? ""}`;
          if (!seenBlockKeys.has(blockKey)) {
            seenBlockKeys.add(blockKey);
            blocks.push({
              kind,
              label,
              component: tag,
              line,
              ...(resolvedFile ? { source_file: resolvedFile } : {}),
              ...(meta.handlerProp ? { handler_prop: meta.handlerProp } : {}),
              ...(conditional ? { conditional } : {}),
              ...(overlay ? { overlay: true } : {}),
            });
          }
        }

        // Recurse into JSX attribute values (e.g. Header={<Box>...</Box>}) and children
        for (const attr of opening.attributes.properties) {
          if (ts.isJsxAttribute(attr) && attr.initializer && ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
            walkJsx(attr.initializer.expression, conditional);
          }
        }
        if (ts.isJsxElement(node)) {
          for (const child of node.children) {
            walkJsx(child, conditional);
          }
        }
        return;
      }

      ts.forEachChild(node, (child) => walkJsx(child, conditional));
    };

    walkJsx(sf);

    // Ensure dynamic overlays declared in the file appear even if conditionally rendered in a helper
    for (const [dynName, dynInfo] of dynamicComponents.entries()) {
      if (!usedComponents.has(dynName)) {
        usedComponents.set(dynName, {
          name: dynName,
          ...(dynInfo.file ? { file: dynInfo.file } : {}),
          dynamic: true,
          ...(dynInfo.overlay ? { overlay: true } : {}),
        });
      }
      if (dynInfo.overlay && !blocks.some((b) => b.component === dynName)) {
        blocks.push({
          kind: /drawer|sheet/i.test(dynName) ? "drawer" : "modal",
          label: dynName,
          component: dynName,
          line: 1,
          ...(dynInfo.file ? { source_file: dynInfo.file } : {}),
          overlay: true,
        });
      }
    }

    // Ensure valid minimal/redirect/wrapper screens emit at least one wireframe block
    if (blocks.length === 0) {
      const isRedirect = /\b(?:redirect|permanentRedirect|useRouter\(\)\.replace|Navigate)\b/.test(sourceText);
      const isReExport = /^\s*export\s+\{\s*default\s*\}\s+from\b/m.test(sourceText);
      blocks.push({
        kind: "section",
        label: isRedirect ? "Redirect" : isReExport ? `${humanizeRoute(route)} (Delegated)` : humanizeRoute(route),
        component: isRedirect ? "Redirect" : isReExport ? "DelegatedPage" : "PageShell",
        line: 1,
      });
    }

    // Navigation & direct API calls in page + 1-hop local hooks
    const nav_links: ScreenNavLink[] = [];
    const api_calls: ScreenApiCall[] = [];
    extractNavAndApiFromSource(sf, relFile, "direct", pkgCandidates, nav_links, api_calls);

    const inspectedFiles = new Set<string>([relFile]);
    const expandBarrel = (barrelFile: string): string[] => {
      const text = readFile(path.join(absRepo, barrelFile));
      if (!text) return [];
      const bsf = ts.createSourceFile(barrelFile, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const out: string[] = [];
      for (const s of bsf.statements) {
        if ((ts.isExportDeclaration(s) || ts.isImportDeclaration(s)) && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier)) {
          const spec = s.moduleSpecifier.text;
          if (spec.startsWith(".")) {
            const res = resolveImportToRepoFile(spec, barrelFile, fileSet, aliases);
            if (res) out.push(res);
          }
        }
      }
      return out;
    };

    const expandedHooks = new Set<string>(localHookFiles);
    for (const hf of [...localHookFiles]) {
      if (/\/index\.[tj]sx?$/.test(hf)) {
        for (const sub of expandBarrel(hf)) expandedHooks.add(sub);
      }
    }

    for (const hookFile of [...expandedHooks].slice(0, 12)) {
      if (inspectedFiles.has(hookFile)) continue;
      inspectedFiles.add(hookFile);
      const hookText = readFile(path.join(absRepo, hookFile));
      if (!hookText) continue;
      const hookSf = ts.createSourceFile(hookFile, hookText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      extractNavAndApiFromSource(hookSf, hookFile, "hook", pkgCandidates, nav_links, api_calls);
    }

    // Also include local child component files (and their barrel targets) for call-graph HTTP reachability
    const reachFiles = new Set<string>(inspectedFiles);
    const pageDir = posix(path.dirname(relFile));
    for (const comp of usedComponents.values()) {
      if (comp.file && comp.file.startsWith(pageDir)) {
        reachFiles.add(comp.file);
        if (/\/index\.[tj]sx?$/.test(comp.file)) {
          for (const sub of expandBarrel(comp.file)) reachFiles.add(sub);
        }
      }
    }

    // Direct outbound_call surfaces in page / local hooks
    const seenApiKey = new Set(api_calls.map((a) => `${a.method ?? ""}:${a.path}`));
    for (const f of reachFiles) {
      for (const ob of outboundsByFile.get(f) ?? []) {
        const clean = ob.surface_id.replace(/^outbound:/, "");
        const [maybeMethod, ...rest] = clean.split(" ");
        const method = rest.length > 0 ? maybeMethod : undefined;
        const p = rest.length > 0 ? rest.join(" ") : clean;
        const key = `${method ?? ""}:${p}`;
        if (!seenApiKey.has(key)) {
          seenApiKey.add(key);
          api_calls.push({
            ...(method ? { method } : {}),
            path: p,
            via: f === relFile ? "direct" : "hook",
            file: f,
            ...(ob.lines?.[0] ? { line: ob.lines[0] } : {}),
          });
        }
      }
    }

    // Transitive call-graph HTTP reachability from symbols in reachFiles (+ destructured hook/store calls)
    const queue: { id: string; depth: number }[] = [];
    const visited = new Set<string>();
    const enqueueSym = (symId: string) => {
      if (!visited.has(symId)) {
        visited.add(symId);
        queue.push({ id: symId, depth: 0 });
      }
    };
    for (const f of reachFiles) {
      for (const symId of symbolsByFile.get(f) ?? []) enqueueSym(symId);
      const text = readFile(path.join(absRepo, f));
      if (text) {
        // Match destructured hook/store function calls (e.g. getCarsByStoreId(...), archiveLiveOffers(...))
        const callRe = /\b([a-z][A-Za-z0-9_]{4,})\s*\(/g;
        let cm: RegExpExecArray | null;
        while ((cm = callRe.exec(text)) !== null) {
          const matches = symbolsByName.get(cm[1]!);
          if (matches && matches.length <= 2) {
            for (const m of matches) enqueueSym(m);
          }
        }
      }
    }
    const reachableTargets = new Set<string>();
    while (queue.length > 0 && visited.size < 200) {
      const cur = queue.shift()!;
      collectLogicHttpCalls(callGraph.logic_by_symbol[cur.id], reachableTargets);
      if (cur.depth >= 5) continue;
      for (const next of edgesByFrom.get(cur.id) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push({ id: next, depth: cur.depth + 1 });
        }
      }
    }
    for (const target of [...reachableTargets].sort()) {
      const [maybeMethod, ...rest] = target.split(" ");
      const method = rest.length > 0 ? maybeMethod : undefined;
      const p = rest.length > 0 ? rest.join(" ") : target;
      const key = `${method ?? ""}:${p}`;
      if (!seenApiKey.has(key)) {
        seenApiKey.add(key);
        api_calls.push({
          ...(method ? { method } : {}),
          path: p,
          target,
          via: "call_graph",
          file: relFile,
        });
      }
    }

    screens.push({
      surface_id: surface.surface_id,
      route,
      file: relFile,
      package_root: surface.package_root,
      framework,
      rendering,
      ...(layout_group ? { layout_group } : {}),
      ...(layout_files.length > 0 ? { layout_files } : {}),
      title: inferredTitle || humanizeRoute(route),
      ...(breadcrumbs && breadcrumbs.length > 0 ? { breadcrumbs } : {}),
      ...(tabs.length > 0 ? { tabs } : {}),
      blocks,
      nav_links,
      api_calls,
      child_components: [...usedComponents.values()],
    });
  }

  screens.sort((a, b) => a.package_root.localeCompare(b.package_root) || a.route.localeCompare(b.route));

  return {
    schema_version: 1,
    repo_name: repoName,
    commit,
    scanned_at: scannedAt,
    screens,
  };
}
