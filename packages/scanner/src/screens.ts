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
  "ul",
  "ol",
  "dl",
  "dt",
  "dd",
  "tr",
  "td",
  "th",
  "thead",
  "tbody",
  "tfoot",
  "pre",
  "code",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "footer",
  "a",
  "Link",
  "NextLink",
  "Box",
  "Stack",
  "VStack",
  "HStack",
  "Flex",
  "Grid",
  "Row",
  "Col",
  "Column",
  "Center",
  "Container",
  "Content",
  "Wrapper",
  "Spacer",
  "Divider",
  "Fragment",
  "React.Fragment",
  "Typography",
  "Text",
  "Title",
  "SubTitle",
  "Subtitle",
  "Heading",
  "Image",
  "AddressText",
  "Icon",
  "Tooltip",
  "Portal",
  "Suspense",
  "ErrorBoundary",
  "View",
  "ScrollView",
  "SafeAreaView",
  "ThemedView",
  "ThemedText",
]);

const WRAPPER_SHELL_TAGS = new Set([
  "PageStructure",
  "PageLayout",
  "Layout",
  "AppShell",
  "MainLayout",
  "Shell",
  "SWRProvider",
  "QueryClientProvider",
  "ThemeProvider",
]);

const ICON_PACKAGE_RE =
  /^(?:lucide-react|@heroicons\/|react-icons(?:\/|$)|@radix-ui\/react-icons|@tabler\/icons-react|react-feather|@expo\/vector-icons|phosphor-react)/;

const STATIC_ASSET_EXT_RE =
  /\.(?:png|jpe?g|gif|svg|ico|webp|avif|css|scss|less|js|mjs|cjs|map|woff2?|ttf|eot|pdf|xml|txt|json|mp4|webm|mp3|wav)$/i;

const CLERK_WIDGET_LABELS: Record<string, { kind: ScreenBlockKind; label: string }> = {
  SignIn: { kind: "form", label: "Clerk Sign In" },
  SignUp: { kind: "form", label: "Clerk Sign Up" },
  UserProfile: { kind: "form", label: "Clerk User Profile" },
  OrganizationProfile: { kind: "form", label: "Clerk Organization Profile" },
  CreateOrganization: { kind: "form", label: "Clerk Create Organization" },
};

const FUMADOCS_WIDGET_LABELS: Record<string, { kind: ScreenBlockKind; label: string }> = {
  DocsPage: { kind: "section", label: "Fumadocs Page" },
  DocsBody: { kind: "section", label: "Fumadocs Content" },
  DocsTitle: { kind: "header", label: "Fumadocs Title" },
  DocsDescription: { kind: "header", label: "Fumadocs Description" },
  DocsLayout: { kind: "nav", label: "Fumadocs Navigation" },
};

function posix(p: string): string {
  return p.split(path.sep).join("/");
}

function getLine(sf: ts.SourceFile, pos: number): number {
  return Math.max(1, sf.getLineAndCharacterOfPosition(pos).line + 1);
}

function isSkippedTag(tag: string, externalImports?: ReadonlyMap<string, string>): boolean {
  // Dynamic property access like svc.icon (lowercase root)
  if (/^[a-z].*\./.test(tag)) return true;
  if (SKIP_LAYOUT_TAGS.has(tag)) return true;
  const leaf = tag.includes(".") ? tag.split(".").pop()! : tag;
  if (SKIP_LAYOUT_TAGS.has(leaf)) return true;
  if (externalImports) {
    const pkg = externalImports.get(tag) ?? externalImports.get(tag.split(".")[0]!);
    if (pkg && ICON_PACKAGE_RE.test(pkg)) return true;
  }
  return false;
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
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" && node.arguments?.[0]) {
    return extractStringLiteral(node.arguments[0]);
  }
  if (ts.isCallExpression(node)) {
    const fn = node.expression.getText().trim();
    if (/(?:^|\.)(?:formatPath|buildUrl|withBasePath|resolveUrl)$/i.test(fn) && node.arguments[0]) {
      return extractStringLiteral(node.arguments[0]);
    }
  }
  return undefined;
}

function extractPathnameFromRouterArg(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  const lit = extractStringLiteral(node);
  if (lit) return lit;
  if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const pname = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : "";
        if (pname === "pathname" || pname === "path" || pname === "href") {
          const val = extractStringLiteral(prop.initializer);
          if (val) return val;
        }
      }
    }
  }
  return undefined;
}

function extractJsxText(node: ts.JsxElement | ts.JsxFragment, depth = 0): string {
  if (depth > 6) return "";
  const parts: string[] = [];
  for (const child of node.children) {
    if (ts.isJsxText(child)) {
      const t = child.getText().replace(/\s+/g, " ").trim();
      if (t) parts.push(t);
    } else if (ts.isJsxExpression(child) && child.expression) {
      const lit = extractStringLiteral(child.expression);
      if (lit) {
        const cleaned = lit.replace(/\s+/g, " ").trim();
        if (cleaned) parts.push(cleaned);
      }
    } else if (ts.isJsxElement(child)) {
      const childTag = child.openingElement.tagName.getText().toLowerCase();
      if (childTag === "svg" || childTag === "style" || childTag === "script") continue;
      const inner = extractJsxText(child, depth + 1);
      if (inner) parts.push(inner);
    } else if (ts.isJsxFragment(child)) {
      const inner = extractJsxText(child, depth + 1);
      if (inner) parts.push(inner);
    }
  }
  return parts
    .join(" ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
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

function classifyBlock(
  tagName: string,
  isDynamicOverlay: boolean,
  externalPkg?: string,
): { kind: ScreenBlockKind; overlay: boolean; labelOverride?: string } {
  const leaf = tagName.includes(".") ? tagName.split(".").pop()! : tagName;
  if (externalPkg && /^@clerk\//.test(externalPkg) && CLERK_WIDGET_LABELS[leaf]) {
    const info = CLERK_WIDGET_LABELS[leaf]!;
    return { kind: info.kind, overlay: false, labelOverride: info.label };
  }
  if (externalPkg && /^fumadocs/.test(externalPkg) && FUMADOCS_WIDGET_LABELS[leaf]) {
    const info = FUMADOCS_WIDGET_LABELS[leaf]!;
    return { kind: info.kind, overlay: false, labelOverride: info.label };
  }
  const lower = leaf.toLowerCase();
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
  if (lower === "form" || /form|editor|creator|wizard|setup|editform/.test(lower)) {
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

function normalizeRoutePath(raw: string, allowRelative = false): string | undefined {
  const trimmed = raw.trim();
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:") ||
    trimmed.startsWith("javascript:") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("@")
  ) {
    return undefined;
  }
  if (!trimmed) {
    return allowRelative ? "/" : undefined;
  }
  let candidate = trimmed;
  if (!candidate.startsWith("/")) {
    if (!allowRelative) return undefined;
    candidate = `/${candidate}`;
  }
  const noQuery = candidate.split(/[?#]/)[0] || "/";
  if (STATIC_ASSET_EXT_RE.test(noQuery)) return undefined;
  const collapsed = noQuery.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
  return collapsed;
}

function routeSegments(route: string): string[] {
  return route.replace(/^\//, "").split("/").filter(Boolean);
}

function isCatchAllSegment(seg: string): boolean {
  return (seg.startsWith("{...") && seg.endsWith("}")) || seg === "*";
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
    const hasTrailingCatchAll = cSegs.length > 0 && isCatchAllSegment(cSegs[cSegs.length - 1]!);

    if (hasTrailingCatchAll) {
      const prefixLen = cSegs.length - 1;
      if (targetSegs.length < prefixLen) continue;
      let score = 0;
      let ok = true;
      for (let i = 0; i < prefixLen; i++) {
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
      if (ok) {
        // Prefer deeper prefix catch-alls, but always score lower than fixed-length exact/param matches
        const catchAllScore = score + 0.5;
        if (!best || catchAllScore > best.score) {
          best = { surface_id: c.surface_id, score: catchAllScore };
        }
      }
      continue;
    }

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
  const stripped = candidateBase.replace(/\.(?:tsx|ts|jsx|js|mjs|cjs)$/, "");
  const exts = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];
  for (const base of [candidateBase, stripped]) {
    for (const ext of exts) {
      const full = `${base}${ext}`;
      if (fileSet.has(full)) return full;
    }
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
    // <Link href="...">, <a href="/...">, <S.Link href="...">, <FeatureCard href="/docs/...">, etc.
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      for (const attr of node.attributes.properties) {
        if (ts.isJsxAttribute(attr)) {
          const attrName = attr.name.getText(sf);
          if (attrName === "href" || attrName === "to") {
            const val = attr.initializer
              ? ts.isStringLiteral(attr.initializer)
                ? attr.initializer.text
                : ts.isJsxExpression(attr.initializer)
                  ? extractStringLiteral(attr.initializer.expression)
                  : undefined
              : undefined;
            if (val && val.startsWith("/")) {
              const parentEl = ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent) ? node.parent : undefined;
              const label = parentEl ? extractJsxText(parentEl).slice(0, 60) || undefined : undefined;
              addNav(val, "link", getLine(sf, node.getStart(sf)), label);
            }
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
        addNav(extractPathnameFromRouterArg(firstArg), "redirect", line);
      } else if (
        (/\.(push|replace|navigate)$/.test(exprText) && /router|nav/i.test(exprText)) ||
        (usesRouter && (exprText === "push" || exprText === "replace" || exprText === "navigate"))
      ) {
        const via = exprText.endsWith("replace") ? "router_replace" : "router_push";
        addNav(extractPathnameFromRouterArg(firstArg), via, line);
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

function isValidApiPath(p: string): boolean {
  if (!p) return false;
  if (p.startsWith("/") || /^https?:\/\//i.test(p)) return true;
  return false;
}

function isGenericProxyOrDynamicPath(p: string): boolean {
  return (
    p === "fetch-dynamic" ||
    p === "/api/proxy{url}" ||
    p === "/api/proxy{param}" ||
    /^outbound:/.test(p)
  );
}

// ── Package root inference for discovered screen frameworks ─────────────────

function buildManifestDirs(relFiles: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const f of relFiles) {
    const base = path.basename(f);
    if (
      base === "package.json" ||
      base.endsWith(".csproj") ||
      base === "mix.exs" ||
      base === "go.mod" ||
      base === "Cargo.toml" ||
      base === "pyproject.toml"
    ) {
      const dir = posix(path.dirname(f));
      dirs.add(dir === "" ? "." : dir);
    }
  }
  return [...dirs].sort((a, b) => b.length - a.length);
}

function inferPackageRoot(relFile: string, manifestDirs: readonly string[]): string {
  for (const dir of manifestDirs) {
    if (dir === ".") return ".";
    if (relFile === dir || relFile.startsWith(`${dir}/`)) return dir;
  }
  return ".";
}

// ── Remix / React Router v7 (remix-flat-routes) discovery ───────────────────

interface DiscoveredScreenEntry {
  readonly surface_id: string;
  readonly route: string;
  readonly file: string;
  readonly package_root: string;
  readonly framework: ScreenBlueprint["framework"];
  readonly kind: "ts" | "blazor" | "phoenix" | "streamlit";
  readonly layout_group?: string;
  readonly extra_layout_files?: readonly string[];
  readonly rendering_hint?: ScreenBlueprint["rendering"];
  readonly phoenix_module?: string;
}

const REMIX_NON_ROUTE_DIRS = new Set([
  "components",
  "component",
  "hooks",
  "utils",
  "helpers",
  "lib",
  "types",
  "styles",
  "constants",
  "schemas",
  "models",
  "services",
  "tests",
  "__tests__",
  "__mocks__",
  "fixtures",
  "stories",
]);

function parseRemixFlatRoute(relToRoutes: string): {
  route: string;
  isLayout: boolean;
  isApi: boolean;
  layoutGroup?: string;
} | null {
  const withoutExt = relToRoutes.replace(/\.(?:tsx|ts|jsx|js)$/, "");
  const parts = withoutExt.split("/");
  if (parts.some((p) => p.startsWith("."))) return null;

  // Check for api+ or non-route colocated directories
  const firstDir = parts[0]?.replace(/\+$/, "").toLowerCase();
  if (firstDir === "api") {
    return { route: "", isLayout: false, isApi: true };
  }
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!;
    const cleanSeg = seg.replace(/\+$/, "").toLowerCase();
    if (REMIX_NON_ROUTE_DIRS.has(cleanSeg)) return null;
  }

  const baseName = parts[parts.length - 1]!;
  if (/\.(?:test|spec|stories|story|d)$/i.test(baseName)) return null;

  const tokens: string[] = [];
  for (const part of parts) {
    const cleanPart = part.replace(/\+$/, "");
    for (const tok of cleanPart.split(".")) {
      if (tok) tokens.push(tok);
    }
  }
  if (tokens.length === 0) return null;

  const lastTok = tokens[tokens.length - 1]!;
  if (lastTok === "_layout" || lastTok === "layout") {
    return { route: "", isLayout: true, isApi: false };
  }

  let layoutGroup: string | undefined;
  const urlSegs: string[] = [];
  for (const tok of tokens) {
    if (tok === "_index" || tok === "index" || tok === "route") continue;
    if (tok.startsWith("_")) {
      if (!layoutGroup) layoutGroup = tok;
      continue;
    }
    if (tok === "$") {
      urlSegs.push("{...splat}");
    } else if (tok.startsWith("$")) {
      urlSegs.push(`{${tok.slice(1)}}`);
    } else {
      urlSegs.push(tok);
    }
  }

  const route = urlSegs.length > 0 ? `/${urlSegs.join("/")}` : "/";
  return { route, isLayout: false, isApi: false, layoutGroup };
}

function discoverRemixFlatRoutes(
  absRepo: string,
  relFiles: readonly string[],
  fileSet: ReadonlySet<string>,
  manifestDirs: readonly string[],
  existingKeys: ReadonlySet<string>,
  readFile: (absPath: string) => string | undefined,
): DiscoveredScreenEntry[] {
  // Detect packages using react-router / remix / remix-flat-routes
  const remixPkgs = new Set<string>();
  for (const f of relFiles) {
    const base = path.basename(f);
    if (base === "react-router.config.ts" || base === "react-router.config.js" || base === "remix.config.js" || base === "remix.config.ts") {
      remixPkgs.add(inferPackageRoot(f, manifestDirs));
    } else if (base === "package.json") {
      const raw = readFile(path.join(absRepo, f));
      if (raw && /"(?:remix-flat-routes|@react-router\/dev|@remix-run\/react|@remix-run\/node|react-router)"/.test(raw)) {
        const pkg = inferPackageRoot(f, manifestDirs);
        // Only treat as file-based Remix/RRv7 if app/routes/ exists in this package
        const prefix = pkg === "." ? "app/routes/" : `${pkg}/app/routes/`;
        if (relFiles.some((rf) => rf.startsWith(prefix))) {
          remixPkgs.add(pkg);
        }
      }
    }
  }

  if (remixPkgs.size === 0) return [];

  const entries: DiscoveredScreenEntry[] = [];
  const seenPkgRoute = new Set<string>(existingKeys);

  for (const pkg of remixPkgs) {
    const routesPrefix = pkg === "." ? "app/routes/" : `${pkg}/app/routes/`;
    const rootCandidates = [
      pkg === "." ? "app/root.tsx" : `${pkg}/app/root.tsx`,
      pkg === "." ? "app/root.jsx" : `${pkg}/app/root.jsx`,
    ].filter((r) => fileSet.has(r));

    for (const relFile of relFiles) {
      if (!relFile.startsWith(routesPrefix)) continue;
      if (!/\.(?:tsx|ts|jsx|js)$/.test(relFile)) continue;
      const relToRoutes = relFile.slice(routesPrefix.length);
      const parsed = parseRemixFlatRoute(relToRoutes);
      if (!parsed || parsed.isApi || parsed.isLayout) continue;

      const content = readFile(path.join(absRepo, relFile));
      if (!content) continue;
      // Loader/action-only resource routes without a default component export are not UI screens
      const hasDefaultExport = /\bexport\s+(?:default\b|\{[^}]*\bas\s+default\b)/.test(content);
      if (!hasDefaultExport) continue;

      const key = `${pkg}|${parsed.route}`;
      if (seenPkgRoute.has(key)) continue;
      seenPkgRoute.add(key);

      // Collect ancestor _layout.tsx files + app/root.tsx
      const layoutFiles: string[] = [];
      let curDir = posix(path.dirname(relFile));
      const routesDir = routesPrefix.replace(/\/$/, "");
      while (curDir && curDir.startsWith(routesDir)) {
        for (const lay of ["_layout.tsx", "_layout.ts", "_layout.jsx", "_layout.js"]) {
          const lp = `${curDir}/${lay}`;
          if (fileSet.has(lp)) layoutFiles.push(lp);
        }
        if (curDir === routesDir) break;
        const parent = posix(path.dirname(curDir));
        if (parent === curDir) break;
        curDir = parent;
      }
      layoutFiles.push(...rootCandidates);

      entries.push({
        surface_id: `screen:${parsed.route}`,
        route: parsed.route,
        file: relFile,
        package_root: pkg,
        framework: "react-router",
        kind: "ts",
        ...(parsed.layoutGroup ? { layout_group: parsed.layoutGroup } : {}),
        ...(layoutFiles.length > 0 ? { extra_layout_files: layoutFiles } : {}),
        rendering_hint: "client",
      });
    }
  }

  return entries;
}

// ── Expo Router discovery ───────────────────────────────────────────────────

function formatExpoSegments(relToApp: string): { route: string; layoutGroup?: string } {
  const withoutExt = relToApp.replace(/\.(?:tsx|ts|jsx|js)$/, "");
  const segs = withoutExt.split("/").filter(Boolean);
  let layoutGroup: string | undefined;
  const out: string[] = [];
  for (const s of segs) {
    if (s.startsWith("(") && s.endsWith(")")) {
      if (!layoutGroup) layoutGroup = s;
      continue;
    }
    if (s === "index") continue;
    if (s.startsWith("[...") && s.endsWith("]")) {
      out.push(`{...${s.slice(4, -1)}}`);
    } else if (s.startsWith("[") && s.endsWith("]")) {
      out.push(`{${s.slice(1, -1)}}`);
    } else {
      out.push(s);
    }
  }
  return { route: out.length > 0 ? `/${out.join("/")}` : "/", layoutGroup };
}

function discoverExpoRouterScreens(
  absRepo: string,
  relFiles: readonly string[],
  fileSet: ReadonlySet<string>,
  manifestDirs: readonly string[],
  existingKeys: ReadonlySet<string>,
  readFile: (absPath: string) => string | undefined,
): DiscoveredScreenEntry[] {
  const expoPkgs = new Set<string>();
  for (const f of relFiles) {
    if (path.basename(f) !== "package.json") continue;
    const raw = readFile(path.join(absRepo, f));
    if (raw && /"expo-router"/.test(raw)) {
      expoPkgs.add(inferPackageRoot(f, manifestDirs));
    }
  }
  if (expoPkgs.size === 0) return [];

  const entries: DiscoveredScreenEntry[] = [];
  const seenPkgRoute = new Set<string>(existingKeys);

  for (const pkg of expoPkgs) {
    const appPrefixes = pkg === "." ? ["app/", "src/app/"] : [`${pkg}/app/`, `${pkg}/src/app/`];
    for (const relFile of relFiles) {
      const matchedPrefix = appPrefixes.find((p) => relFile.startsWith(p));
      if (!matchedPrefix) continue;
      if (!/\.(?:tsx|jsx|ts|js)$/.test(relFile)) continue;
      const base = path.basename(relFile);
      if (/^_layout\.|^\+|\.(?:test|spec|d)\./i.test(base)) continue;
      const relToApp = relFile.slice(matchedPrefix.length);
      const dirSegs = relToApp.split("/").slice(0, -1);
      if (dirSegs.some((d) => REMIX_NON_ROUTE_DIRS.has(d.toLowerCase()) || d.toLowerCase() === "api")) continue;

      const content = readFile(path.join(absRepo, relFile));
      if (!content) continue;
      if (!/\bexport\s+(?:default\b|\{[^}]*\bas\s+default\b)/.test(content)) continue;

      const { route, layoutGroup } = formatExpoSegments(relToApp);
      const key = `${pkg}|${route}`;
      if (seenPkgRoute.has(key)) continue;
      seenPkgRoute.add(key);

      // Collect ancestor _layout.tsx files
      const layoutFiles: string[] = [];
      let curDir = posix(path.dirname(relFile));
      const appDir = matchedPrefix.replace(/\/$/, "");
      while (curDir && curDir.startsWith(appDir)) {
        for (const lay of ["_layout.tsx", "_layout.ts", "_layout.jsx", "_layout.js"]) {
          const lp = `${curDir}/${lay}`;
          if (fileSet.has(lp)) layoutFiles.push(lp);
        }
        if (curDir === appDir) break;
        const parent = posix(path.dirname(curDir));
        if (parent === curDir) break;
        curDir = parent;
      }

      entries.push({
        surface_id: `screen:${route}`,
        route,
        file: relFile,
        package_root: pkg,
        framework: "other",
        kind: "ts",
        ...(layoutGroup ? { layout_group: layoutGroup } : {}),
        ...(layoutFiles.length > 0 ? { extra_layout_files: layoutFiles } : {}),
        rendering_hint: "client",
      });
    }
  }

  return entries;
}

// ── Blazor (.razor) discovery & blueprint builder ───────────────────────────

function normalizeBlazorRoute(raw: string): string {
  const trimmed = raw.trim();
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  // Strip Blazor route constraints like {itemId:int} or {id:guid?} -> {itemId}, {id}
  return withSlash.replace(/\{([A-Za-z_][A-Za-z0-9_]*)(?::[^}?]+)?\??\}/g, "{$1}");
}

function discoverBlazorScreens(
  absRepo: string,
  relFiles: readonly string[],
  manifestDirs: readonly string[],
  existingKeys: ReadonlySet<string>,
  readFile: (absPath: string) => string | undefined,
): DiscoveredScreenEntry[] {
  const entries: DiscoveredScreenEntry[] = [];
  const seenPkgRoute = new Set<string>(existingKeys);

  for (const relFile of relFiles) {
    if (!relFile.endsWith(".razor")) continue;
    if (/(?:^|\/)(?:obj|bin|tests?|__tests__)\//i.test(relFile)) continue;
    const raw = readFile(path.join(absRepo, relFile));
    if (!raw) continue;
    const content = raw.replace(/^\uFEFF/, "");

    const pageRe = /^\s*@page\s+"([^"]+)"/gm;
    let m: RegExpExecArray | null;
    while ((m = pageRe.exec(content)) !== null) {
      const route = normalizeBlazorRoute(m[1]!);
      const pkg = inferPackageRoot(relFile, manifestDirs);
      const key = `${pkg}|${route}`;
      if (seenPkgRoute.has(key)) continue;
      seenPkgRoute.add(key);

      entries.push({
        surface_id: `screen:${route}`,
        route,
        file: relFile,
        package_root: pkg,
        framework: "other",
        kind: "blazor",
        rendering_hint: "server",
      });
    }
  }

  return entries;
}

const BLAZOR_SKIP_COMPONENTS = new Set([
  "PageTitle",
  "SectionContent",
  "SectionOutlet",
  "AntiforgeryToken",
  "AuthorizeView",
  "Authorized",
  "NotAuthorized",
  "CascadingValue",
  "NavLink",
  "DataAnnotationsValidator",
  "ValidationSummary",
  "ValidationMessage",
  "HeadContent",
]);

function extractBlazorNavLinks(
  content: string,
  relFile: string,
  candidates: readonly { readonly route: string; readonly surface_id: string }[],
  navLinks: ScreenNavLink[],
): void {
  const seen = new Set(navLinks.map((n) => `${n.via}:${n.target_route}`));
  const lines = content.split("\n");

  const addNav = (raw: string, via: ScreenNavLink["via"], line: number, label?: string) => {
    const normalized = normalizeRoutePath(raw, true);
    if (!normalized) return;
    const key = `${via}:${normalized}`;
    if (seen.has(key)) return;
    seen.add(key);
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

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!;
    const lineNo = i + 1;

    // <a href="..."> or <NavLink href="...">
    const hrefRe = /<(?:a|NavLink)\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>(?:([^<]{1,60})<\/(?:a|NavLink)>)?/gi;
    let hm: RegExpExecArray | null;
    while ((hm = hrefRe.exec(lineText)) !== null) {
      const rawHref = hm[1] ?? "";
      const label = hm[2]?.replace(/\s+/g, " ").trim() || undefined;
      addNav(rawHref, "link", lineNo, label);
    }

    // Nav.NavigateTo("...") / NavigationManager.NavigateTo("...")
    const navToRe = /\b(?:Nav|Navigation|NavigationManager)\.NavigateTo\s*\(\s*"([^"]*)"/g;
    let nm: RegExpExecArray | null;
    while ((nm = navToRe.exec(lineText)) !== null) {
      addNav(nm[1]!, "router_push", lineNo);
    }
  }
}

function buildBlazorBlueprint(
  entry: DiscoveredScreenEntry,
  absRepo: string,
  relFiles: readonly string[],
  candidates: readonly { readonly route: string; readonly surface_id: string }[],
  readFile: (absPath: string) => string | undefined,
): ScreenBlueprint {
  const raw = readFile(path.join(absRepo, entry.file)) ?? "";
  const content = raw.replace(/^\uFEFF/, "");
  const lines = content.split("\n");

  // Title from <PageTitle>, <SectionContent SectionName="page-header-title">, or <h1>
  let title: string | undefined;
  const pageTitleMatch = content.match(/<PageTitle>([^<]+)<\/PageTitle>/i);
  if (pageTitleMatch?.[1]) {
    title = pageTitleMatch[1].replace(/\s+/g, " ").trim();
  }
  if (!title) {
    const secTitleMatch = content.match(/<SectionContent\s+SectionName="page-header-title">([^<]+)<\/SectionContent>/i);
    if (secTitleMatch?.[1]) title = secTitleMatch[1].replace(/\s+/g, " ").trim();
  }
  if (!title) {
    const h1Match = content.match(/<h1[^>]*>([^<]+)<\/h1>/i);
    if (h1Match?.[1]) title = h1Match[1].replace(/\s+/g, " ").trim();
  }

  // Blocks & child components from Razor markup
  const blocks: ScreenBlueprintBlock[] = [];
  const seenBlockKeys = new Set<string>();
  const childComponents = new Map<string, ScreenChildComponent>();

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!;
    const lineNo = i + 1;

    // PascalCase Razor components
    const compRe = /<([A-Z][A-Za-z0-9_]*)\b/g;
    let cm: RegExpExecArray | null;
    while ((cm = compRe.exec(lineText)) !== null) {
      const tag = cm[1]!;
      if (BLAZOR_SKIP_COMPONENTS.has(tag) || SKIP_LAYOUT_TAGS.has(tag)) continue;
      const { kind, overlay } = classifyBlock(tag, false);
      if (!childComponents.has(tag)) {
        childComponents.set(tag, { name: tag, ...(overlay ? { overlay: true } : {}) });
      }
      const key = `${kind}:${tag}`;
      if (!seenBlockKeys.has(key) && blocks.length < 40) {
        seenBlockKeys.add(key);
        blocks.push({ kind, label: tag, component: tag, line: lineNo, ...(overlay ? { overlay: true } : {}) });
      }
    }

    // Structural HTML tags (<form>, <table>, <nav>)
    const htmlRe = /<(form|table|nav)\b/gi;
    let hm: RegExpExecArray | null;
    while ((hm = htmlRe.exec(lineText)) !== null) {
      const tag = hm[1]!.toLowerCase();
      const { kind } = classifyBlock(tag, false);
      const key = `${kind}:${tag}:${lineNo}`;
      if (!seenBlockKeys.has(key) && blocks.length < 40) {
        seenBlockKeys.add(key);
        blocks.push({ kind, label: tag, component: tag, line: lineNo });
      }
    }
  }

  if (blocks.length === 0) {
    blocks.push({
      kind: "section",
      label: title || humanizeRoute(entry.route),
      component: path.basename(entry.file, ".razor"),
      line: 1,
    });
  }

  // Nav links from page + shared layout files in same package
  const nav_links: ScreenNavLink[] = [];
  extractBlazorNavLinks(content, entry.file, candidates, nav_links);

  const pkgPrefix = entry.package_root === "." ? "" : `${entry.package_root}/`;
  const layoutFiles = relFiles.filter(
    (f) =>
      f.startsWith(pkgPrefix) &&
      f.endsWith(".razor") &&
      /(?:^|\/)(?:Layout|Shared)\/[^/]+\.razor$/i.test(f),
  );
  for (const lf of layoutFiles.slice(0, 6)) {
    const lRaw = readFile(path.join(absRepo, lf));
    if (!lRaw) continue;
    extractBlazorNavLinks(lRaw.replace(/^\uFEFF/, ""), lf, candidates, nav_links);
  }

  return {
    surface_id: entry.surface_id,
    route: entry.route,
    file: entry.file,
    package_root: entry.package_root,
    framework: "other",
    rendering: "server",
    ...(layoutFiles.length > 0 ? { layout_files: layoutFiles } : {}),
    title: title || humanizeRoute(entry.route),
    blocks,
    nav_links,
    api_calls: [],
    child_components: [...childComponents.values()],
  };
}

// ── Phoenix LiveView discovery & blueprint builder ──────────────────────────

function discoverPhoenixLiveViewScreens(
  absRepo: string,
  relFiles: readonly string[],
  manifestDirs: readonly string[],
  existingKeys: ReadonlySet<string>,
  readFile: (absPath: string) => string | undefined,
): DiscoveredScreenEntry[] {
  const entries: DiscoveredScreenEntry[] = [];
  const seenPkgRoute = new Set<string>(existingKeys);

  // Build defmodule -> relFile index for .ex files
  const moduleToFile = new Map<string, string>();
  const exFiles = relFiles.filter((f) => f.endsWith(".ex") && !/(?:^|\/)(?:deps|_build|test)\//.test(f));
  for (const f of exFiles) {
    const text = readFile(path.join(absRepo, f));
    if (!text) continue;
    const modMatch = text.match(/^\s*defmodule\s+([A-Z][A-Za-z0-9_.]*)\s+do/m);
    if (modMatch?.[1]) {
      moduleToFile.set(modMatch[1], f);
    }
  }

  for (const routerFile of exFiles) {
    if (!routerFile.endsWith("/router.ex") && routerFile !== "router.ex") continue;
    const text = readFile(path.join(absRepo, routerFile));
    if (!text) continue;
    const pkg = inferPackageRoot(routerFile, manifestDirs);
    const lines = text.split("\n");

    let currentScopePrefix = "";
    let currentScopeModule = "";
    let scopeDepth = 0;

    for (const line of lines) {
      const scopeMatch = line.match(/^\s*scope\s+"([^"]+)"(?:\s*,\s*([A-Z][A-Za-z0-9_.]*))?\s+do\b/);
      if (scopeMatch) {
        currentScopePrefix = scopeMatch[1] === "/" ? "" : scopeMatch[1]!.replace(/\/$/, "");
        currentScopeModule = scopeMatch[2] ?? "";
        scopeDepth = 1;
        continue;
      }
      if (scopeDepth > 0 && /^\s*end\b/.test(line)) {
        scopeDepth = 0;
        currentScopePrefix = "";
        currentScopeModule = "";
        continue;
      }

      const liveMatch = line.match(/^\s*live\s+"([^"]+)"\s*,\s*([A-Z][A-Za-z0-9_.]*)/);
      if (liveMatch) {
        const rawPath = liveMatch[1]!;
        const modShort = liveMatch[2]!;
        const fullRoute = `${currentScopePrefix}${rawPath.startsWith("/") ? rawPath : `/${rawPath}`}`
          .replace(/\/+/g, "/")
          .replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, "{$1}");
        const normalizedRoute = fullRoute.length > 1 ? fullRoute.replace(/\/$/, "") : fullRoute;

        const fullMod = currentScopeModule ? `${currentScopeModule}.${modShort}` : modShort;
        const resolvedFile = moduleToFile.get(fullMod) ?? moduleToFile.get(modShort) ?? routerFile;
        const key = `${pkg}|${normalizedRoute}`;
        if (seenPkgRoute.has(key)) continue;
        seenPkgRoute.add(key);

        entries.push({
          surface_id: `screen:${normalizedRoute}`,
          route: normalizedRoute,
          file: resolvedFile,
          package_root: pkg,
          framework: "other",
          kind: "phoenix",
          rendering_hint: "server",
          phoenix_module: fullMod,
        });
      }
    }
  }

  return entries;
}

function extractPhoenixNavLinks(
  content: string,
  relFile: string,
  candidates: readonly { readonly route: string; readonly surface_id: string }[],
  navLinks: ScreenNavLink[],
): void {
  const seen = new Set(navLinks.map((n) => `${n.via}:${n.target_route}`));
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!;
    const lineNo = i + 1;
    const linkRe = /(?:navigate|patch|href)\s*=\s*\{?\s*~p"([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = linkRe.exec(lineText)) !== null) {
      const normalized = normalizeRoutePath(m[1]!);
      if (!normalized) continue;
      const key = `link:${normalized}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const target_surface_id = matchRouteToSurface(normalized, candidates);
      navLinks.push({
        target_route: normalized,
        ...(target_surface_id ? { target_surface_id } : {}),
        via: "link",
        file: relFile,
        line: lineNo,
      });
    }
  }
}

function buildPhoenixBlueprint(
  entry: DiscoveredScreenEntry,
  absRepo: string,
  relFiles: readonly string[],
  candidates: readonly { readonly route: string; readonly surface_id: string }[],
  readFile: (absPath: string) => string | undefined,
): ScreenBlueprint {
  const content = readFile(path.join(absRepo, entry.file)) ?? "";
  const lines = content.split("\n");

  const blocks: ScreenBlueprintBlock[] = [];
  const seenBlockKeys = new Set<string>();
  const childComponents = new Map<string, ScreenChildComponent>();

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!;
    const lineNo = i + 1;

    // Function components like <.form>, <.table>, <Navbar.navbar />
    const compRe = /<(\.[a-z_][a-z0-9_]*|[A-Z][A-Za-z0-9_.]*\.[a-z_][a-z0-9_]*)\b/g;
    let cm: RegExpExecArray | null;
    while ((cm = compRe.exec(lineText)) !== null) {
      const rawTag = cm[1]!;
      const cleanName = rawTag.replace(/^\./, "");
      if (cleanName === "link") continue;
      const { kind, overlay } = classifyBlock(cleanName, false);
      if (!childComponents.has(cleanName)) {
        childComponents.set(cleanName, { name: cleanName, ...(overlay ? { overlay: true } : {}) });
      }
      const key = `${kind}:${cleanName}`;
      if (!seenBlockKeys.has(key) && blocks.length < 40) {
        seenBlockKeys.add(key);
        blocks.push({ kind, label: cleanName, component: cleanName, line: lineNo });
      }
    }
  }

  if (blocks.length === 0) {
    const compName = entry.phoenix_module?.split(".").pop() ?? humanizeRoute(entry.route);
    blocks.push({ kind: "section", label: humanizeRoute(entry.route), component: compName, line: 1 });
  }

  const nav_links: ScreenNavLink[] = [];
  extractPhoenixNavLinks(content, entry.file, candidates, nav_links);

  // Follow aliased component modules (e.g. alias FlagdUiWeb.Components.Navbar) for nav links
  const pkgPrefix = entry.package_root === "." ? "" : `${entry.package_root}/`;
  const aliasMatches = [...content.matchAll(/^\s*alias\s+([A-Z][A-Za-z0-9_.]*)/gm)].map((m) => m[1]!);
  for (const mod of aliasMatches) {
    const shortSnake = mod
      .split(".")
      .pop()!
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .toLowerCase();
    const compFile = relFiles.find(
      (f) => f.startsWith(pkgPrefix) && f.endsWith(`/${shortSnake}.ex`),
    );
    if (compFile) {
      const cText = readFile(path.join(absRepo, compFile));
      if (cText) extractPhoenixNavLinks(cText, compFile, candidates, nav_links);
    }
  }

  return {
    surface_id: entry.surface_id,
    route: entry.route,
    file: entry.file,
    package_root: entry.package_root,
    framework: "other",
    rendering: "server",
    title: humanizeRoute(entry.route),
    blocks,
    nav_links,
    api_calls: [],
    child_components: [...childComponents.values()],
  };
}

// ── Angular Router discovery ────────────────────────────────────────────────

function discoverAngularScreens(
  absRepo: string,
  relFiles: readonly string[],
  fileSet: ReadonlySet<string>,
  manifestDirs: readonly string[],
  existingKeys: ReadonlySet<string>,
  readFile: (absPath: string) => string | undefined,
): DiscoveredScreenEntry[] {
  const hasAngularJson = relFiles.some((f) => /(?:^|\/)angular\.json$/.test(f));
  const routingCandidates = relFiles.filter(
    (f) =>
      f.endsWith(".ts") &&
      !f.endsWith(".spec.ts") &&
      !f.endsWith(".d.ts") &&
      /(?:rout(?:e|es|ing)|app\.config|app\.module)\b/i.test(path.basename(f)),
  );
  if (!hasAngularJson && routingCandidates.length === 0) return [];

  const entries: DiscoveredScreenEntry[] = [];
  const seenPkgRoute = new Set<string>(existingKeys);

  for (const relFile of routingCandidates) {
    const text = readFile(path.join(absRepo, relFile));
    if (!text || !text.includes("@angular/router")) continue;
    const pkgRoot = inferPackageRoot(relFile, manifestDirs);
    const sf = ts.createSourceFile(relFile, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

    const importMap = new Map<string, string>();
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.importClause) {
        const spec = stmt.moduleSpecifier.text;
        if (!spec.startsWith(".")) continue;
        const resolved = resolveImportToRepoFile(spec, relFile, fileSet, new Map());
        if (!resolved) continue;
        if (stmt.importClause.name) importMap.set(stmt.importClause.name.text, resolved);
        if (stmt.importClause.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
          for (const el of stmt.importClause.namedBindings.elements) {
            importMap.set(el.name.text, resolved);
          }
        }
      }
    }

    const walkRoutes = (node: ts.Node, prefix: string): void => {
      if (ts.isObjectLiteralExpression(node)) {
        let routePath: string | undefined;
        let compName: string | undefined;
        let hasRedirect = false;
        let childrenExpr: ts.Expression | undefined;
        let loadTargetFile: string | undefined;

        for (const prop of node.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const propName = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : undefined;
          if (!propName) continue;
          if (propName === "path") {
            routePath = extractStringLiteral(prop.initializer);
          } else if (propName === "redirectTo") {
            hasRedirect = true;
          } else if (propName === "component" && ts.isIdentifier(prop.initializer)) {
            compName = prop.initializer.text;
          } else if (propName === "children") {
            childrenExpr = prop.initializer;
          } else if (propName === "loadComponent" || propName === "loadChildren") {
            const m = prop.initializer.getText(sf).match(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/);
            if (m?.[1]) loadTargetFile = resolveImportToRepoFile(m[1], relFile, fileSet, new Map());
          }
        }

        if (routePath !== undefined && routePath !== "**" && !hasRedirect) {
          const joined = [prefix.replace(/\/+$/, ""), routePath.replace(/^\/+/, "")].filter(Boolean).join("/");
          const fullRoute = "/" + joined;
          if (compName || loadTargetFile) {
            const targetFile = (compName ? importMap.get(compName) : undefined) ?? loadTargetFile ?? relFile;
            const key = `${pkgRoot}|${fullRoute}`;
            if (!seenPkgRoute.has(key)) {
              seenPkgRoute.add(key);
              entries.push({
                surface_id: `screen:${fullRoute}`,
                route: fullRoute,
                file: targetFile,
                package_root: pkgRoot,
                framework: "other",
                kind: "ts",
                rendering_hint: "client",
              });
            }
          }
          if (childrenExpr) {
            walkRoutes(childrenExpr, fullRoute === "/" ? "" : fullRoute);
            return;
          }
        }
      }
      ts.forEachChild(node, (child) => walkRoutes(child, prefix));
    };

    walkRoutes(sf, "");
  }

  return entries;
}

// ── Streamlit multi-page app discovery ──────────────────────────────────────

function discoverStreamlitScreens(
  absRepo: string,
  relFiles: readonly string[],
  manifestDirs: readonly string[],
  existingKeys: ReadonlySet<string>,
  readFile: (absPath: string) => string | undefined,
): DiscoveredScreenEntry[] {
  const hasStreamlitDir = relFiles.some((f) => /(?:^|\/)\.streamlit\//.test(f));
  const rootEntryFiles = relFiles.filter((f) => /^(?:[^/]+\/)?(?:Home|app|main|streamlit_app)\.py$/i.test(f));
  const verifiedRoots: string[] = [];
  for (const rf of rootEntryFiles) {
    const txt = readFile(path.join(absRepo, rf));
    if (txt && /\bimport\s+streamlit\b|\bfrom\s+streamlit\b/.test(txt)) {
      verifiedRoots.push(rf);
    }
  }
  if (!hasStreamlitDir && verifiedRoots.length === 0) return [];

  const entries: DiscoveredScreenEntry[] = [];
  const seenPkgRoute = new Set<string>(existingKeys);

  for (const rf of verifiedRoots) {
    const pkgRoot = inferPackageRoot(rf, manifestDirs);
    const key = `${pkgRoot}|/`;
    if (!seenPkgRoute.has(key)) {
      seenPkgRoute.add(key);
      entries.push({
        surface_id: "screen:/",
        route: "/",
        file: rf,
        package_root: pkgRoot,
        framework: "other",
        kind: "streamlit",
        rendering_hint: "server",
      });
    }
  }

  for (const f of relFiles) {
    const m = f.match(/(?:^|\/)pages\/(.+)\.py$/);
    if (!m?.[1] || path.basename(f).startsWith("__")) continue;
    const slug = m[1]
      .split("/")
      .map((seg) => seg.replace(/^\d+[_-]?/, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase())
      .filter(Boolean)
      .join("/");
    if (!slug) continue;
    const route = `/${slug}`;
    const pkgRoot = inferPackageRoot(f, manifestDirs);
    const key = `${pkgRoot}|${route}`;
    if (!seenPkgRoute.has(key)) {
      seenPkgRoute.add(key);
      entries.push({
        surface_id: `screen:${route}`,
        route,
        file: f,
        package_root: pkgRoot,
        framework: "other",
        kind: "streamlit",
        rendering_hint: "server",
      });
    }
  }

  return entries;
}

function buildStreamlitScreenBlueprint(
  entry: DiscoveredScreenEntry,
  absRepo: string,
  readFile: (absPath: string) => string | undefined,
): ScreenBlueprint {
  const content = readFile(path.join(absRepo, entry.file)) ?? "";
  const lines = content.split("\n");
  const blocks: ScreenBlueprint["blocks"][number][] = [];
  let title: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const titleM = l.match(/\bst\.(?:title|header|subheader|set_page_config)\s*\(\s*(?:page_title\s*=\s*)?['"]([^'"]+)['"]/);
    if (titleM?.[1]) {
      if (!title) title = titleM[1];
      if (blocks.length < 30) {
        blocks.push({ kind: "section", label: titleM[1], component: "StreamlitSection", line: i + 1 });
      }
      continue;
    }
    const widgetM = l.match(/\bst\.(dataframe|table|plotly_chart|pyplot|altair_chart|line_chart|bar_chart|form|tabs)\s*\(/);
    if (widgetM?.[1] && blocks.length < 30) {
      const kind: ScreenBlueprint["blocks"][number]["kind"] =
        widgetM[1] === "dataframe" || widgetM[1] === "table"
          ? "table"
          : widgetM[1] === "form"
            ? "form"
            : widgetM[1] === "tabs"
              ? "tabs"
              : "component";
      blocks.push({ kind, label: widgetM[1], component: `st.${widgetM[1]}`, line: i + 1 });
    }
  }

  if (blocks.length === 0) {
    blocks.push({ kind: "section", label: humanizeRoute(entry.route), component: "StreamlitPage", line: 1 });
  }

  return {
    surface_id: entry.surface_id,
    route: entry.route,
    file: entry.file,
    package_root: entry.package_root,
    framework: "other",
    rendering: "server",
    title: title || humanizeRoute(entry.route),
    blocks,
    nav_links: [],
    api_calls: [],
    child_components: [],
  };
}

// ── Main entry point ────────────────────────────────────────────────────────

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
  const relFiles = allFiles.map((f) => posix(path.isAbsolute(f) ? path.relative(absRepo, f) : f));
  const fileSet = new Set(relFiles);
  const manifestDirs = buildManifestDirs(relFiles);

  // Existing screen surfaces from heuristics.ts (Next.js App/Pages, React Router <Route>, etc.)
  const existingScreenSurfaces = surfaces.filter((s) => s.kind === "screen");
  const existingKeys = new Set(
    existingScreenSurfaces.map((s) => `${s.package_root}|${s.surface_id.replace(/^screen:/, "")}`),
  );

  // Discover additional screen frameworks directly from allFiles
  const remixEntries = discoverRemixFlatRoutes(absRepo, relFiles, fileSet, manifestDirs, existingKeys, readFile);
  for (const e of remixEntries) existingKeys.add(`${e.package_root}|${e.route}`);

  const expoEntries = discoverExpoRouterScreens(absRepo, relFiles, fileSet, manifestDirs, existingKeys, readFile);
  for (const e of expoEntries) existingKeys.add(`${e.package_root}|${e.route}`);

  const blazorEntries = discoverBlazorScreens(absRepo, relFiles, manifestDirs, existingKeys, readFile);
  for (const e of blazorEntries) existingKeys.add(`${e.package_root}|${e.route}`);

  const phoenixEntries = discoverPhoenixLiveViewScreens(absRepo, relFiles, manifestDirs, existingKeys, readFile);
  for (const e of phoenixEntries) existingKeys.add(`${e.package_root}|${e.route}`);

  const angularEntries = discoverAngularScreens(absRepo, relFiles, fileSet, manifestDirs, existingKeys, readFile);
  for (const e of angularEntries) existingKeys.add(`${e.package_root}|${e.route}`);

  const streamlitEntries = discoverStreamlitScreens(absRepo, relFiles, manifestDirs, existingKeys, readFile);

  const tsEntries: DiscoveredScreenEntry[] = [
    ...existingScreenSurfaces.map((s): DiscoveredScreenEntry => {
      const relFile = posix(s.file);
      const route = s.surface_id.replace(/^screen:/, "");
      const framework: ScreenBlueprint["framework"] =
        /(?:^|\/)app\/.+\/page\.[tj]sx?$/.test(relFile)
          ? "nextjs-app"
          : /(?:^|\/)pages\/.+\.[tj]sx?$/.test(relFile)
            ? "nextjs-pages"
            : s.extractor === "react-router"
              ? "react-router"
              : "other";
      return {
        surface_id: s.surface_id,
        route,
        file: relFile,
        package_root: s.package_root,
        framework,
        kind: "ts",
      };
    }),
    ...remixEntries,
    ...expoEntries,
    ...angularEntries,
  ];

  const allEntries = [...tsEntries, ...blazorEntries, ...phoenixEntries, ...streamlitEntries];
  if (allEntries.length === 0) {
    return {
      schema_version: 1,
      repo_name: repoName,
      commit,
      scanned_at: scannedAt,
      screens: [],
    };
  }

  const aliases = loadTsConfigAliases(absRepo, allFiles, readFile);

  // Build route candidate list per package_root (across all discovered screens)
  const routesByPkg = new Map<string, { route: string; surface_id: string }[]>();
  for (const e of allEntries) {
    const list = routesByPkg.get(e.package_root) ?? [];
    list.push({ route: e.route, surface_id: e.surface_id });
    routesByPkg.set(e.package_root, list);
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

  // Index outbound_call surfaces by file AND by details.used_in_files (e.g. Orval ts-openapi-client)
  const outboundsByFile = new Map<string, SurfaceRecord[]>();
  const outboundsByUsedFile = new Map<string, SurfaceRecord[]>();
  for (const s of surfaces) {
    if (s.kind !== "outbound_call") continue;
    const list = outboundsByFile.get(s.file) ?? [];
    list.push(s);
    outboundsByFile.set(s.file, list);
    const usedIn = s.details?.used_in_files;
    if (Array.isArray(usedIn)) {
      for (const uf of usedIn) {
        if (typeof uf === "string") {
          const normUf = posix(uf);
          const ulist = outboundsByUsedFile.get(normUf) ?? [];
          ulist.push(s);
          outboundsByUsedFile.set(normUf, ulist);
        }
      }
    }
  }

  // Cache parsed TS SourceFiles across screens so shared layouts/components are parsed once
  const sfCache = new Map<string, ts.SourceFile>();
  const getSourceFile = (relFile: string): ts.SourceFile | undefined => {
    const cached = sfCache.get(relFile);
    if (cached) return cached;
    const text = readFile(path.join(absRepo, relFile));
    if (!text) return undefined;
    const scriptKind = relFile.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : relFile.endsWith(".jsx")
        ? ts.ScriptKind.JSX
        : relFile.endsWith(".ts")
          ? ts.ScriptKind.TS
          : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(relFile, text, ts.ScriptTarget.Latest, true, scriptKind);
    sfCache.set(relFile, sf);
    return sf;
  };

  const expandBarrel = (barrelFile: string): string[] => {
    const bsf = getSourceFile(barrelFile);
    if (!bsf) return [];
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

  const parseFileImports = (sf: ts.SourceFile, relFile: string) => {
    const importMap = new Map<string, string>(); // identifier -> repo-relative file
    const externalImportMap = new Map<string, string>(); // identifier -> external package specifier
    const dynamicComponents = new Map<string, { file?: string; overlay: boolean }>();
    const localHookFiles = new Set<string>();
    const coLocatedClientFiles = new Set<string>();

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
          if (spec.startsWith(".") && /hook|state|action|api|service|fetch|query|provider/i.test(spec)) {
            localHookFiles.add(resolved);
          }
          if (spec.startsWith("./") && /(?:^|\/|\.)client(?:\.[tj]sx?)?$/i.test(resolved)) {
            coLocatedClientFiles.add(resolved);
          }
        } else if (!resolved && stmt.importClause && !spec.startsWith(".")) {
          if (stmt.importClause.name) {
            externalImportMap.set(stmt.importClause.name.text, spec);
          }
          if (stmt.importClause.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
            for (const el of stmt.importClause.namedBindings.elements) {
              externalImportMap.set(el.name.text, spec);
            }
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
    return { importMap, externalImportMap, dynamicComponents, localHookFiles, coLocatedClientFiles };
  };

  const screens: ScreenBlueprint[] = [];

  // Process Blazor & Phoenix screens
  for (const entry of blazorEntries) {
    const pkgCandidates = routesByPkg.get(entry.package_root) ?? [];
    screens.push(buildBlazorBlueprint(entry, absRepo, relFiles, pkgCandidates, readFile));
  }
  for (const entry of phoenixEntries) {
    const pkgCandidates = routesByPkg.get(entry.package_root) ?? [];
    screens.push(buildPhoenixBlueprint(entry, absRepo, relFiles, pkgCandidates, readFile));
  }
  for (const entry of streamlitEntries) {
    screens.push(buildStreamlitScreenBlueprint(entry, absRepo, readFile));
  }

  // Process TS/JSX screens (Next.js App/Pages, Remix/React Router, Expo Router)
  for (const entry of tsEntries) {
    const relFile = entry.file;
    const route = entry.route;
    const framework = entry.framework;
    const pkgCandidates = routesByPkg.get(entry.package_root) ?? [];

    // Extract Next.js route group e.g. (common), (no-appbar), (empty)
    const groupMatch = relFile.match(/\/app\/(\([^/]+\))\//);
    const layout_group = entry.layout_group ?? (groupMatch ? groupMatch[1] : undefined);

    // Collect ancestor layout files (excluding loading/error files)
    const layout_files: string[] = [...(entry.extra_layout_files ?? [])];
    if (framework === "nextjs-app") {
      let curDir = posix(path.dirname(relFile));
      while (curDir && curDir !== ".") {
        for (const lay of ["layout.tsx", "layout.ts", "layout.jsx", "layout.js"]) {
          const layPath = `${curDir}/${lay}`;
          if (fileSet.has(layPath) && !layout_files.includes(layPath)) layout_files.push(layPath);
        }
        if (curDir.endsWith("/app") || curDir === "app") break;
        const parent = posix(path.dirname(curDir));
        if (parent === curDir) break;
        curDir = parent;
      }
    }

    const sf = getSourceFile(relFile);
    if (!sf) {
      screens.push({
        surface_id: entry.surface_id,
        route,
        file: relFile,
        package_root: entry.package_root,
        framework,
        rendering: entry.rendering_hint ?? "unknown",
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

    const sourceText = sf.text;

    // Detect rendering directive
    let rendering: ScreenBlueprint["rendering"] =
      entry.rendering_hint ?? (framework === "nextjs-app" ? "server" : "unknown");
    const firstStmt = sf.statements[0];
    if (firstStmt && ts.isExpressionStatement(firstStmt) && ts.isStringLiteral(firstStmt.expression)) {
      if (firstStmt.expression.text === "use client") rendering = "client";
      else if (firstStmt.expression.text === "use server") rendering = "server";
    }

    const { importMap, externalImportMap, dynamicComponents, localHookFiles, coLocatedClientFiles } =
      parseFileImports(sf, relFile);

    let inferredTitle: string | undefined;
    let breadcrumbs: string[] | undefined;
    const tabs: { label: string; value?: string }[] = [];
    const blocks: ScreenBlueprintBlock[] = [];
    const seenBlockKeys = new Set<string>();
    const usedComponents = new Map<string, ScreenChildComponent>();
    const wrapperComponentFiles = new Set<string>();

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

    const analyzeJsxInFile = (
      targetSf: ts.SourceFile,
      targetRelFile: string,
      targetImportMap: ReadonlyMap<string, string>,
      targetExternalMap: ReadonlyMap<string, string>,
      targetDynamicMap: ReadonlyMap<string, { file?: string; overlay: boolean }>,
      isPrimaryPage: boolean,
    ): string[] => {
      const nextHopFiles: string[] = [];

      const extractPropsMeta = (attrs: ts.JsxAttributes) => {
        let handlerProp: string | undefined;
        let titleProp: string | undefined;
        let labelProp: string | undefined;
        let propBreadcrumbs: string[] | undefined;
        let propTabs: { label: string; value?: string }[] | undefined;

        for (const attr of attrs.properties) {
          if (!ts.isJsxAttribute(attr)) continue;
          const name = attr.name.getText(targetSf);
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
                    const pn = p.name.getText(targetSf);
                    if (pn === "label" || pn === "title") l = extractStringLiteral(p.initializer);
                    if (pn === "value" || pn === "id") v = extractStringLiteral(p.initializer);
                  }
                }
                if (l) items.push({ label: l, ...(v ? { value: v } : {}) });
              }
            }
            if (items.length > 0) propTabs = items;
          } else if (/^on[A-Z]/.test(name) && !handlerProp && ts.isJsxExpression(init) && init.expression) {
            const raw = init.expression.getText(targetSf).replace(/\s+/g, " ").trim();
            const cleaned = raw.length > 48 ? `${raw.slice(0, 45)}…` : raw;
            handlerProp = `${name} → ${cleaned}`;
          }
        }
        return { handlerProp, titleProp, labelProp, propBreadcrumbs, propTabs };
      };

      const simplifyCondition = (expr: ts.Expression): string => {
        const raw = expr.getText(targetSf).replace(/\s+/g, " ").trim();
        const short = raw.replace(/^state\.searchParams\./, "").replace(/^state\./, "");
        return short.length > 48 ? `${short.slice(0, 45)}…` : short;
      };

      const walkJsx = (node: ts.Node, conditional?: string) => {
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
          const tag = opening.tagName.getText(targetSf);
          const line = getLine(targetSf, opening.getStart(targetSf));
          const meta = extractPropsMeta(opening.attributes);
          const extPkg = targetExternalMap.get(tag) ?? targetExternalMap.get(tag.split(".")[0]!);

          if (meta.propBreadcrumbs && !breadcrumbs) breadcrumbs = meta.propBreadcrumbs;
          if (meta.propTabs && tabs.length === 0) tabs.push(...meta.propTabs);
          if (tag === "h1" && ts.isJsxElement(node) && !inferredTitle) {
            const h1Text = extractJsxText(node);
            if (h1Text) inferredTitle = h1Text;
          }
          if (WRAPPER_SHELL_TAGS.has(tag)) {
            if (meta.titleProp && !inferredTitle) inferredTitle = meta.titleProp;
            const wrapperFile = targetImportMap.get(tag);
            if (wrapperFile) {
              wrapperComponentFiles.add(wrapperFile);
              nextHopFiles.push(wrapperFile);
            }
          }

          const skipped = isSkippedTag(tag, targetExternalMap) || WRAPPER_SHELL_TAGS.has(tag);

          // Track PascalCase child components
          if (/^[A-Z]/.test(tag) && !skipped) {
            const dyn = targetDynamicMap.get(tag);
            const resolvedFile = dyn?.file ?? targetImportMap.get(tag);
            const classified = classifyBlock(tag, Boolean(dyn?.overlay), extPkg);
            if (resolvedFile) nextHopFiles.push(resolvedFile);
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
          if (!skipped && blocks.length < 40) {
            const dyn = targetDynamicMap.get(tag);
            const { kind, overlay, labelOverride } = classifyBlock(tag, Boolean(dyn?.overlay), extPkg);
            const jsxText = ts.isJsxElement(node) ? extractJsxText(node).slice(0, 60) : "";
            const label =
              meta.titleProp ||
              meta.labelProp ||
              labelOverride ||
              jsxText ||
              (kind === "tabs" && meta.propTabs ? meta.propTabs.map((t) => t.label).join(" | ") : "") ||
              tag;
            const resolvedFile = dyn?.file ?? targetImportMap.get(tag) ?? (isPrimaryPage ? undefined : targetRelFile);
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

      walkJsx(targetSf);
      return nextHopFiles;
    };

    const hop1Candidates = analyzeJsxInFile(sf, relFile, importMap, externalImportMap, dynamicComponents, true);
    for (const cf of coLocatedClientFiles) hop1Candidates.unshift(cf);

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

    // Navigation & direct API calls in page
    const nav_links: ScreenNavLink[] = [];
    const api_calls: ScreenApiCall[] = [];
    extractNavAndApiFromSource(sf, relFile, "direct", pkgCandidates, nav_links, api_calls);

    // Traverse 1–2 hops into co-located ./client.tsx and imported local client/widget components
    const inspectedFiles = new Set<string>([relFile]);
    const traversedCompFiles = new Set<string>();
    const allHookFiles = new Set<string>(localHookFiles);

    const traverseComponentQueue: { file: string; depth: number; mergeBlocks: boolean }[] = [];
    const enqueueComp = (file: string, depth: number, mergeBlocks: boolean) => {
      if (traversedCompFiles.has(file) || file === relFile) return;
      if (traversedCompFiles.size >= 16) return;
      traversedCompFiles.add(file);
      traverseComponentQueue.push({ file, depth, mergeBlocks });
    };

    // Prioritize co-located client.tsx and direct local components (depth 1)
    for (const f of hop1Candidates) {
      const isBarrel = /\/index\.[tj]sx?$/.test(f);
      if (isBarrel) {
        for (const sub of expandBarrel(f).slice(0, 6)) {
          enqueueComp(sub, 1, !wrapperComponentFiles.has(f));
        }
      } else {
        enqueueComp(f, 1, !wrapperComponentFiles.has(f));
      }
    }

    // Enclosing layout.tsx files (for nav bars & layout links, 1 hop into layout's shell/header/nav)
    for (const lf of layout_files.slice(0, 4)) {
      enqueueComp(lf, 1, false);
    }

    while (traverseComponentQueue.length > 0) {
      const item = traverseComponentQueue.shift()!;
      const compSf = getSourceFile(item.file);
      if (!compSf) continue;
      inspectedFiles.add(item.file);

      const compImports = parseFileImports(compSf, item.file);
      for (const hf of compImports.localHookFiles) allHookFiles.add(hf);
      extractNavAndApiFromSource(compSf, item.file, "hook", pkgCandidates, nav_links, api_calls);

      const isClientOrWidget = item.mergeBlocks && item.depth <= 1;
      let nextFiles: string[] = [];
      if (isClientOrWidget) {
        nextFiles = analyzeJsxInFile(
          compSf,
          item.file,
          compImports.importMap,
          compImports.externalImportMap,
          compImports.dynamicComponents,
          false,
        );
      } else {
        // For layout/wrapper/depth-2 files, follow imported Header/Nav/Sidebar/AppShell/ProductCard components
        for (const [ident, resolved] of compImports.importMap.entries()) {
          if (/^[A-Z]/.test(ident) && !isSkippedTag(ident, compImports.externalImportMap)) {
            nextFiles.push(resolved);
          }
        }
      }

      if (item.depth < 2) {
        for (const nf of nextFiles.slice(0, 6)) {
          if (/\/index\.[tj]sx?$/.test(nf)) {
            for (const sub of expandBarrel(nf).slice(0, 4)) {
              enqueueComp(sub, item.depth + 1, false);
            }
          } else {
            enqueueComp(nf, item.depth + 1, false);
          }
        }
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

    // Expand barrel hooks and inspect hook files for nav & API calls
    const expandedHooks = new Set<string>(allHookFiles);
    for (const hf of [...allHookFiles]) {
      if (/\/index\.[tj]sx?$/.test(hf)) {
        for (const sub of expandBarrel(hf)) expandedHooks.add(sub);
      }
    }

    for (const hookFile of [...expandedHooks].slice(0, 16)) {
      if (inspectedFiles.has(hookFile)) continue;
      inspectedFiles.add(hookFile);
      const hookSf = getSourceFile(hookFile);
      if (!hookSf) continue;
      extractNavAndApiFromSource(hookSf, hookFile, "hook", pkgCandidates, nav_links, api_calls);
    }

    // Build reachFiles from page + traversed components + local hooks
    const reachFiles = new Set<string>(inspectedFiles);
    for (const comp of usedComponents.values()) {
      if (comp.file) {
        reachFiles.add(comp.file);
        if (/\/index\.[tj]sx?$/.test(comp.file)) {
          for (const sub of expandBarrel(comp.file)) reachFiles.add(sub);
        }
      }
    }

    // Direct outbound_call surfaces in reachFiles AND Orval/ts-openapi-client used_in_files
    const seenApiKey = new Set(api_calls.map((a) => `${a.method ?? ""}:${a.path}`));
    const addOutboundSurface = (ob: SurfaceRecord, viaFile: string) => {
      const detailPath = typeof ob.details?.path === "string" ? ob.details.path : undefined;
      const detailMethod = typeof ob.details?.method === "string" ? ob.details.method : undefined;
      let method = detailMethod;
      let p = detailPath;
      if (!p) {
        const clean = ob.surface_id.replace(/^outbound:/, "");
        const [maybeMethod, ...rest] = clean.split(" ");
        method = rest.length > 0 ? maybeMethod : undefined;
        p = rest.length > 0 ? rest.join(" ") : clean;
      }
      if (!p || !isValidApiPath(p)) return;
      const key = `${method ?? ""}:${p}`;
      if (!seenApiKey.has(key)) {
        seenApiKey.add(key);
        api_calls.push({
          ...(method ? { method } : {}),
          path: p,
          via: viaFile === relFile ? "direct" : "hook",
          file: viaFile,
          ...(ob.lines?.[0] ? { line: ob.lines[0] } : {}),
        });
      }
    };

    for (const f of reachFiles) {
      for (const ob of outboundsByFile.get(f) ?? []) {
        addOutboundSurface(ob, f);
      }
      for (const ob of outboundsByUsedFile.get(f) ?? []) {
        addOutboundSurface(ob, f);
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
      // Never leak bare non-path identifiers like `fetch` or `searchParams.toString` into api_calls
      if (!isValidApiPath(p)) continue;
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

    // If concrete API calls were resolved, drop generic proxy/dynamic wrapper placeholders
    const hasConcreteApiCalls = api_calls.some((a) => !isGenericProxyOrDynamicPath(a.path));
    const finalApiCalls = hasConcreteApiCalls
      ? api_calls.filter((a) => !isGenericProxyOrDynamicPath(a.path))
      : api_calls;

    screens.push({
      surface_id: entry.surface_id,
      route,
      file: relFile,
      package_root: entry.package_root,
      framework,
      rendering,
      ...(layout_group ? { layout_group } : {}),
      ...(layout_files.length > 0 ? { layout_files } : {}),
      title: inferredTitle || humanizeRoute(route),
      ...(breadcrumbs && breadcrumbs.length > 0 ? { breadcrumbs } : {}),
      ...(tabs.length > 0 ? { tabs } : {}),
      blocks,
      nav_links,
      api_calls: finalApiCalls,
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
