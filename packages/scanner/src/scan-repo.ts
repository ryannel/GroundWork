import {
  connectionDiagnostics,
  isGeneratedClientSdkPath,
  isNonProductionPath,
} from "./connection-diagnostics.js";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  apiObservationRole,
  deriveSurfaceKeyFromRecord,
  validateCallGraphEvidence,
  validateCiteAnchors,
  validateRepositoryPin,
  validateScreenBlueprintEvidence,
  validateStructureEvidence,
  validateSurfaceInventory,
  type CallGraphEvidence,
  type CiteAnchorsFile,
  type DenominatorSource,
  type RepositoryPin,
  type ScreenBlueprintEvidence,
  type StructureEvidence,
  type SurfaceInventory,
  type ScanIssue,
  type SurfaceRecord,
  type WorkspaceMemberRef,
} from "@groundwork/schema";
import { buildCallGraphEvidence, type IncrementalCallGraphInput } from "./call-graph.js";
import { buildCiteAnchors } from "./cite-anchors.js";
import { crossCheckRoutes } from "./cross-check.js";
import { extractDeclarativeSurfaces } from "./declarative.js";
import { detectUnparsedConfigUrlFiles } from "./declarative-k8s.js";
import {
  buildRepoConfigIndex,
  resolveSpringChannels,
  enrichSurfacesWithConfig,
  extractConfigServiceUrlSurfaces,
  extractConfigStoreSurfaces,
} from "./declarative-config.js";
import { isNonRelationalStoreKind } from "./storage-classifier.js";
import {
  ArchivedRepositoryError,
  isGitHubRepoArchived,
  parseGitHubRepoSlug,
  readGitPin,
  resolveSubmodule,
} from "./git-pin.js";
import { extractHeuristicSurfaces } from "./heuristics.js";
import { detectPackageRoots, walkFiles } from "./package-roots.js";
import { buildScreenBlueprints } from "./screens.js";
import { extractLeadingDocSummary } from "./doc-extract.js";
import { buildStructureEvidence } from "./structure.js";
import { ensureTreeSitterLanguages } from "./tree-sitter.js";

export const SCANNER_VERSION = "0.6.1-gitops-wiring";

export interface ScanResult {
  readonly repository: RepositoryPin;
  readonly inventory: SurfaceInventory;
  readonly anchors: CiteAnchorsFile;
  readonly structure: StructureEvidence;
  readonly callGraph: CallGraphEvidence;
  readonly screens: ScreenBlueprintEvidence;
  readonly warnings: readonly string[];
}

export interface ScanOptions {
  readonly outDir?: string;
  /** Skip checking whether the repository is archived on GitHub (not recommended outside tests). */
  readonly skipArchivedCheck?: boolean;
  /** Optional override for archived-repo detection (primarily for testing). */
  readonly checkArchived?: (remote: string) => boolean;
  /** Optional incremental call-graph reuse input (re-parses only changed files). */
  readonly incrementalCallGraph?: IncrementalCallGraphInput;
}

function sortSurfaces(surfaces: SurfaceRecord[]): SurfaceRecord[] {
  return [...surfaces].sort((a, b) =>
    a.package_root.localeCompare(b.package_root) ||
    a.kind.localeCompare(b.kind) ||
    a.surface_id.localeCompare(b.surface_id) ||
    a.denominator.localeCompare(b.denominator) ||
    a.file.localeCompare(b.file),
  );
}

function stripJsoncSafe(raw: string): string {
  // String-aware JSONC comment and trailing-comma stripper
  let out = "";
  let inString = false;
  let escape = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  // Remove trailing commas outside strings
  let cleaned = "";
  inString = false;
  escape = false;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j]!;
    if (inString) {
      cleaned += ch;
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k]!)) k++;
      if (out[k] === "}" || out[k] === "]") continue;
    }
    cleaned += ch;
  }
  return cleaned;
}

function extractCodeWorkspaceMembers(absRepo: string, allFiles: readonly string[]): WorkspaceMemberRef[] {
  const members: WorkspaceMemberRef[] = [];
  const seen = new Set<string>();
  for (const absFile of allFiles) {
    const rel = path.relative(absRepo, absFile).replace(/\\/g, "/");
    if (rel.includes("/") || !rel.toLowerCase().endsWith(".code-workspace")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripJsoncSafe(fs.readFileSync(absFile, "utf8")));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const folders = (parsed as Record<string, unknown>).folders;
    if (!Array.isArray(folders)) continue;
    for (const entry of folders) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const rawPath = typeof obj.path === "string" ? obj.path.trim() : "";
      if (!rawPath || rawPath === "." || rawPath === "./") continue;
      const rawName = typeof obj.name === "string" ? obj.name.trim() : undefined;
      const normalized = rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
      // Only treat a direct sibling repo path ("../<repo>") or single-segment name as a whole-repo reference;
      // nested subpaths like "../repo/sub" or absolute paths do not imply grouping every component in the repo.
      let repoName: string | undefined;
      const siblingMatch = normalized.match(/^\.\.\/([^/]+)$/);
      if (siblingMatch?.[1] && siblingMatch[1] !== "." && siblingMatch[1] !== "..") {
        repoName = siblingMatch[1];
      }
      const dedupeKey = `${rel}|${normalized}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      members.push({
        ...(rawName ? { name: rawName } : {}),
        path: rawPath,
        ...(repoName ? { repo_name: repoName } : {}),
        source: rel,
      });
    }
  }
  return members;
}

export async function scanRepository(repoDir: string, options: ScanOptions = {}): Promise<ScanResult> {
  const absRepo = path.resolve(repoDir);
  if (!fs.existsSync(absRepo)) {
    throw new Error(`Repository path does not exist: ${absRepo}`);
  }

  const scanned_at = new Date().toISOString();
  const git = readGitPin(absRepo);
  if (!options.skipArchivedCheck && git.remote) {
    const checker = options.checkArchived ?? isGitHubRepoArchived;
    if (checker(git.remote)) {
      throw new ArchivedRepositoryError(git.remote, parseGitHubRepoSlug(git.remote) ?? git.remote);
    }
  }
  if (!fs.statSync(absRepo).isDirectory()) throw new Error(`Repository path is not a directory: ${absRepo}`);
  const issues: ScanIssue[] = [];
  const allFiles = walkFiles(absRepo, 20, (dir, reason) => {
    if (dir === absRepo) throw new Error(`${reason}: ${absRepo}`);
    issues.push({ code: "incomplete_file_walk", package_root: ".", file: path.relative(absRepo, dir), message: reason });
  });
  const package_roots = detectPackageRoots(absRepo, allFiles, git.repo_name, git.submodules);
  const workspace_members = extractCodeWorkspaceMembers(absRepo, allFiles);

  // Lazily initialize Tree-sitter grammars only for extensions actually present in this repo
  const presentExts = new Set(allFiles.map((f) => path.extname(f).toLowerCase()));
  const treeSitterWarnings = await ensureTreeSitterLanguages(presentExts);

  const repository: RepositoryPin = {
    schema_version: 1,
    repo_name: git.repo_name,
    ...(git.remote ? { remote: git.remote } : {}),
    commit: git.commit,
    branch: git.branch,
    dirty: git.dirty,
    scanned_at,
    scanner_version: SCANNER_VERSION,
    ...(git.submodules.length > 0 ? { submodules: git.submodules } : {}),
    ...(workspace_members.length > 0 ? { workspace_members } : {}),
    package_roots,
  };

  const SOURCE_OR_SPEC_EXTS = new Set([
    ".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs",
    ".cs", ".java", ".kt", ".go", ".py", ".rs", ".cls", ".trigger",
    ".sql", ".prisma", ".graphql", ".gql", ".graphqls", ".proto", ".tf", ".hcl", ".tfvars",
  ]);
  const skippedLargeFilesSet = new Set<string>();
  const fileCache = new Map<string, string>();
  const readFileCached = (absPath: string): string | undefined => {
    const hit = fileCache.get(absPath);
    if (hit !== undefined) return hit;
    try {
      const stat = fs.statSync(absPath);
      if (stat.size > 1_024_000) {
        const ext = path.extname(absPath).toLowerCase();
        const base = path.basename(absPath).toLowerCase();
        const rel = path.relative(absRepo, absPath).replace(/\\/g, "/");
        const isGeneratedOrTest =
          /(?:^|\/)(?:\.storybook|mocks?|fixtures?|tests?|__tests__|generated|staticresources|assets|vendor|inmemory|federated-graph-types|static\/docs)\//i.test(rel) ||
          /(?:mock|generated|proxy|_tests?|tests?|-types|-env)\.[a-z0-9]+$/i.test(base) ||
          base.startsWith("swagger-ui") ||
          base.endsWith(".min.js") ||
          base.endsWith(".bundle.js") ||
          base.endsWith(".d.ts") ||
          ext === ".graphql" ||
          ext === ".gql" ||
          ext === ".graphqls";
        if (SOURCE_OR_SPEC_EXTS.has(ext) && !isGeneratedOrTest) {
          skippedLargeFilesSet.add(rel);
        }
        return undefined;
      }
      const content = fs.readFileSync(absPath, "utf8");
      fileCache.set(absPath, content);
      return content;
    } catch {
      return undefined;
    }
  };

  const declarative = extractDeclarativeSurfaces(absRepo, allFiles, package_roots, (file, pkg, empty) => {
    issues.push(empty
      ? { code: "empty_api_spec", package_root: pkg, file, message: "API specification file is empty or contains only comments. Populate or remove it and rescan." }
      : { code: "invalid_api_spec", package_root: pkg, file, message: "API specification could not be parsed as a JSON or YAML object. Check its syntax and rescan." });
  });
  const declarativeOutboundKeys = new Set(
    declarative
      .filter((s) => s.kind === "outbound_call")
      .map((s) => `${s.file}|${String(s.details?.host ?? "")}|${String(s.details?.path ?? "")}`),
  );
  const configUrls = extractConfigServiceUrlSurfaces(absRepo, allFiles, package_roots).filter(
    (s) => !declarativeOutboundKeys.has(`${s.file}|${String(s.details?.host ?? "")}|${String(s.details?.path ?? "")}`),
  );
  const declarativeStoreKeys = new Set(
    declarative
      .filter((s) => s.kind === "table")
      .map((s) => `${s.file}|${s.surface_id}`),
  );
  const configStores = extractConfigStoreSurfaces(absRepo, allFiles, package_roots).filter(
    (s) => !declarativeStoreKeys.has(`${s.file}|${s.surface_id}`),
  );
  issues.push(...detectUnparsedConfigUrlFiles(absRepo, allFiles, package_roots, [...declarative, ...configUrls]));
  const heuristics = extractHeuristicSurfaces(absRepo, allFiles, package_roots, readFileCached);
  const configIndex = buildRepoConfigIndex(absRepo, allFiles);
  const enriched = enrichSurfacesWithConfig([...declarative, ...configUrls, ...configStores, ...heuristics], configIndex);
  const initialSurfaces = resolveSpringChannels(absRepo, allFiles, package_roots, enriched, issues);
  const partialFiles = new Map<string, string[]>();
  const { callGraph, propagatedOutbounds, resolvedWrapperSpans } = buildCallGraphEvidence(
    absRepo,
    allFiles,
    package_roots,
    git.repo_name,
    git.commit,
    scanned_at,
    initialSurfaces,
    readFileCached,
    (pkg, file) => {
      if (isNonProductionPath(file) || isGeneratedClientSdkPath(file)) return;
      const files = partialFiles.get(pkg) ?? [];
      files.push(file);
      partialFiles.set(pkg, files);
    },
    options.incrementalCallGraph,
  );
  for (const [pkg, files] of partialFiles) {
    issues.push({ code: "partial_ast_coverage", package_root: pkg, file: files[0]!,
      message: `The call-graph parser used fallback or recovered from syntax errors in ${files.length} file(s). Traces may be incomplete. Inspect ${files.slice(0, 3).join(", ")}.` });
  }
  // Drop only dynamic wrapper surfaces whose specific wrapper span was resolved via AST call-site propagation
  const isCoveredByResolvedWrapper = (s: SurfaceRecord): boolean => {
    if (s.kind !== "outbound_call" || s.details?.dynamic !== true) return false;
    const line = s.lines?.[0];
    return resolvedWrapperSpans.some(
      (span) => span.file === s.file && (line === undefined || (line >= span.startLine && line <= span.endLine)),
    );
  };
  // Published self-client SDK submodules (e.g. foo-api-client / foo-client inside a multi-module server repo):
  // when a sibling package serves inbound routes and no non-test sibling package depends on this *-client submodule,
  // its client interfaces are published for other repos to call this service, not outbound calls made by this service.
  const publishedSelfClientPkgRoots = new Set<string>();
  const nonTestPackages = package_roots.filter(
    (p) => !isNonProductionPath(p.path) && !/(?:^|[-_/])(?:api[-_]?|integration[-_]?|e2e[-_]?)?tests?$/i.test(p.path),
  );
  const pkgPathsWithRoutes = new Set(
    initialSurfaces.filter((s) => s.kind === "route" && !isNonProductionPath(s.file)).map((s) => s.package_root),
  );
  if (pkgPathsWithRoutes.size > 0 && nonTestPackages.length > 1) {
    const nonTestSiblingDeps = new Set<string>();
    for (const p of nonTestPackages) {
      for (const dep of p.declared_dependencies ?? []) nonTestSiblingDeps.add(dep.toLowerCase());
    }
    for (const p of nonTestPackages) {
      if (p.path === ".") continue;
      if (pkgPathsWithRoutes.has(p.path)) continue;
      const looksLikeClientSdk =
        /(?:^|[-_/])(?:api[-_]?)?client$/i.test(p.name) || /(?:^|[-_/])(?:api[-_]?)?client$/i.test(p.path);
      if (looksLikeClientSdk && !nonTestSiblingDeps.has(p.name.toLowerCase())) {
        publishedSelfClientPkgRoots.add(p.path);
      }
    }
  }
  const isNonProdFilteredSurface = (s: SurfaceRecord): boolean => {
    const norm = s.file.replace(/\\/g, "/");
    if (
      s.kind === "outbound_call" &&
      (isNonProductionPath(norm) || isGeneratedClientSdkPath(norm) || publishedSelfClientPkgRoots.has(s.package_root))
    ) {
      return true;
    }
    if (
      s.kind === "table" &&
      s.denominator === "source_heuristic" &&
      (/(?:^|\/)(?:testutils|testfixtures)(?:\/|$)/i.test(norm) || /(?:^|\/).*testsetup.*\.go$/i.test(norm))
    ) {
      return true;
    }
    return false;
  };
  const rawMergedSurfaces = [
    ...initialSurfaces.filter((s) => !isCoveredByResolvedWrapper(s) && !isNonProdFilteredSurface(s)),
    ...propagatedOutbounds.filter((s) => !isNonProdFilteredSurface(s)),
  ];
  // Cross-extractor table hygiene: drop generic DB handles, EF Core *EntityTypeConfiguration classes,
  // and C# *Entity pseudo-table duplicates when a matching SQL table exists (e.g. OrderEntity vs order).
  const canonicalTableNorms = new Set<string>();
  const normSqlTable = (name: string) => name.toLowerCase().replace(/^[^.]+\./, "").replace(/[^a-z0-9]/g, "");
  for (const s of rawMergedSurfaces) {
    if (s.kind !== "table") continue;
    const raw = String(s.details?.table ?? s.surface_id.replace(/^table:/, ""));
    if (!/Entity$/i.test(raw) && !/EntityTypeConfiguration$/i.test(raw) && !/^(?:postgres-db|sql-db)$/i.test(raw)) {
      const n = normSqlTable(raw);
      canonicalTableNorms.add(n);
      if (n.endsWith("s") && n.length > 3) canonicalTableNorms.add(n.slice(0, -1));
    }
  }
  const mergedSurfaces = rawMergedSurfaces.filter((s) => {
    if (s.kind !== "table") return true;
    const raw = String(s.details?.table ?? s.surface_id.replace(/^table:/, ""));
    if (/^(?:postgres-db|sql-db)$/i.test(raw)) return false;
    if (/EntityTypeConfiguration$/i.test(raw) || (s.symbol && /EntityTypeConfiguration$/i.test(s.symbol))) {
      return false;
    }
    if (/Entity$/i.test(raw) && raw.length > 6) {
      const stem = normSqlTable(raw.replace(/Entity$/i, ""));
      if (canonicalTableNorms.has(stem)) return false;
    }
    return true;
  });
  const DOC_SUMMARY_KINDS = new Set(["route", "job", "subscription", "topic"]);
  const attributeSurface = (s: SurfaceRecord): SurfaceRecord => {
    const computed = deriveSurfaceKeyFromRecord(s);
    const role = apiObservationRole(s);
    let docSummary: string | undefined;
    if (
      DOC_SUMMARY_KINDS.has(s.kind) &&
      typeof s.details?.summary !== "string" &&
      s.lines?.[0] &&
      s.file
    ) {
      const content = readFileCached(path.join(absRepo, s.file));
      if (content) {
        docSummary = extractLeadingDocSummary(content, s.lines[0], s.file);
      }
    }
    const nextDetails =
      role || docSummary
        ? {
            ...s.details,
            ...(role ? { api_role: role } : {}),
            ...(docSummary ? { summary: docSummary } : {}),
          }
        : s.details;
    const withKey: SurfaceRecord = {
      ...s,
      ...(nextDetails ? { details: nextDetails } : {}),
      surface_key: computed.surface_key,
      ...(computed.match_keys.length > 0 ? { match_keys: computed.match_keys } : {}),
    };
    if (withKey.repo_name) return withKey;
    const sm = resolveSubmodule(withKey.file, git.submodules);
    return { ...withKey, repo_name: sm ? sm.name : git.repo_name };
  };
  const attributed = mergedSurfaces.map(attributeSurface);

  // Build screen blueprints before finalizing inventory so non-TS screens (e.g. Blazor .razor, Remix routes)
  // are mirrored uniformly into inventory.surfaces for Sitemaps, sync, ScreensExplorer, and diagnostics.
  const screens = buildScreenBlueprints(
    absRepo,
    allFiles,
    git.repo_name,
    git.commit,
    scanned_at,
    attributed,
    callGraph,
    readFileCached,
  );
  const existingScreenKeys = new Set<string>();
  for (const s of attributed) {
    if (s.kind !== "screen") continue;
    existingScreenKeys.add(`${s.package_root}|${s.surface_id}`);
    if (s.surface_key) existingScreenKeys.add(`${s.package_root}|${s.surface_key}`);
    existingScreenKeys.add(`${s.package_root}|${s.file.replace(/\\/g, "/")}`);
  }
  for (const sb of screens.screens) {
    const normFile = sb.file.replace(/\\/g, "/");
    if (
      existingScreenKeys.has(`${sb.package_root}|${sb.surface_id}`) ||
      existingScreenKeys.has(`${sb.package_root}|${normFile}`)
    ) {
      continue;
    }
    const extractor = normFile.toLowerCase().endsWith(".razor")
      ? "blazor-razor"
      : sb.framework === "react-router"
        ? "react-router-screen"
        : `${sb.framework}-screen`;
    const mirrored: SurfaceRecord = attributeSurface({
      surface_id: sb.surface_id,
      kind: "screen",
      facet: "screens",
      package_root: sb.package_root,
      denominator: "source_heuristic",
      extractor,
      file: normFile,
      lines: [1, 1],
      details: {
        route: sb.route,
        title: sb.title,
        framework: sb.framework,
        rendering: sb.rendering,
      },
    });
    attributed.push(mirrored);
    existingScreenKeys.add(`${sb.package_root}|${sb.surface_id}`);
    existingScreenKeys.add(`${sb.package_root}|${normFile}`);
  }

  const surfaces = sortSurfaces(attributed);
  const cross_checks = crossCheckRoutes(surfaces);

  const by_kind: Record<string, number> = {};
  const by_denominator: Record<DenominatorSource, number> = {
    declarative_spec: 0,
    source_heuristic: 0,
    infra_manifest: 0,
  };
  const by_package: Record<string, number> = {};

  for (const s of surfaces) {
    by_kind[s.kind] = (by_kind[s.kind] ?? 0) + 1;
    by_denominator[s.denominator] = (by_denominator[s.denominator] ?? 0) + 1;
    by_package[s.package_root] = (by_package[s.package_root] ?? 0) + 1;
  }

  const inventory: SurfaceInventory = {
    schema_version: 1,
    repo_name: git.repo_name,
    commit: git.commit,
    scanned_at,
    summary: {
      total_surfaces: surfaces.length,
      by_kind,
      by_denominator,
      by_package,
    },
    surfaces,
    cross_checks,
  };

  const anchors = buildCiteAnchors(absRepo, git.repo_name, git.commit, surfaces, readFileCached);
  const structure = buildStructureEvidence(absRepo, allFiles, repository, readFileCached);

  // Compute deterministic scan quality red-flag warnings (zero LLM)
  issues.push(
    ...connectionDiagnostics(package_roots, surfaces, structure.packages, {
      absRepo,
      readFile: readFileCached,
    }),
  );
  fileCache.clear();
  const warnings: string[] = [...treeSitterWarnings, ...issues.map(issue => `${issue.code} [${issue.file}] ${issue.message}`)];
  if (git.sparse_checkout) {
    warnings.push(
      "git core.sparsecheckout is enabled — many packages may have 0 source files on disk. Run `git sparse-checkout disable` to scan the full repository.",
    );
  }
  const emptyPkgs = structure.packages.filter((p) => p.package_root !== "." && p.source_files === 0);
  if (structure.packages.length >= 5 && emptyPkgs.length / structure.packages.length >= 0.3) {
    warnings.push(
      `${emptyPkgs.length}/${structure.packages.length} packages have 0 source files (possible sparse checkout, generated-only packages, or ignored source extensions).`,
    );
  }
  const outboundSurfaces = surfaces.filter((s) => s.kind === "outbound_call");
  const dynamicOutbound = outboundSurfaces.filter((s) => s.details?.dynamic === true);
  if (outboundSurfaces.length >= 10 && dynamicOutbound.length / outboundSurfaces.length >= 0.5) {
    const pct = Math.round((dynamicOutbound.length / outboundSurfaces.length) * 100);
    warnings.push(
      `${dynamicOutbound.length}/${outboundSurfaces.length} (${pct}%) outbound_call surfaces are dynamic (no literal path/host resolved).`,
    );
  }
  const webFrameworks = new Set(["next", "express", "fastify", "hono", "@nestjs/core", "react-router-dom"]);
  const pkgByRoot = new Map(package_roots.map((p) => [p.path, p]));
  const zeroSurfaceWebApps = structure.packages.filter((p) => {
    if (p.source_files < 20) return false;
    const pr = pkgByRoot.get(p.package_root);
    if (!pr || !pr.frameworks.some((f) => webFrameworks.has(f.name))) return false;
    return (by_package[p.package_root] ?? 0) === 0;
  });
  if (zeroSurfaceWebApps.length > 0) {
    const sample = zeroSurfaceWebApps.slice(0, 5).map((p) => p.package_root).join(", ");
    warnings.push(
      `${zeroSurfaceWebApps.length} web/API package(s) with >=20 source files emitted 0 surfaces: ${sample}${zeroSurfaceWebApps.length > 5 ? "…" : ""}`,
    );
  }
  if (allFiles.length > 0 && (package_roots.length === 0 || surfaces.length === 0)) {
    warnings.push(
      `Repository '${git.repo_name}' (${allFiles.length} files) detected ${package_roots.length} package root(s) and ${surfaces.length} surface(s) — layout or framework may not be recognized.`,
    );
  }
  const NON_TABLE_EXTRACTORS = new Set([
    "terraform",
    "dotnet-appsettings-store",
    "spring-config-store",
    "config-store-connection",
    "k8s-store-connection",
    "cosmos-dotnet",
    "go-redis",
    "go-azblob",
    "go-postgres",
    "go-sql",
    "otel-collector-exporter",
  ]);
  const relTableSurfaces = surfaces.filter((s) => {
    if (s.kind !== "table" || NON_TABLE_EXTRACTORS.has(s.extractor)) return false;
    const storeKind = typeof s.details?.store_kind === "string" ? s.details.store_kind.toLowerCase() : undefined;
    if (isNonRelationalStoreKind(storeKind)) return false;
    return true;
  });
  const emptyTables = relTableSurfaces.filter((s) => {
    if (s.details?.external_entity === true) return false;
    const colDefs = s.details?.column_defs;
    const cols = s.details?.columns;
    return (!Array.isArray(colDefs) || colDefs.length === 0) && (!Array.isArray(cols) || cols.length === 0);
  });
  if (emptyTables.length > 0) {
    const sample = emptyTables.slice(0, 5).map((s) => String(s.details?.table ?? s.symbol ?? s.surface_id)).join(", ");
    warnings.push(
      `${emptyTables.length}/${relTableSurfaces.length} scanned relational table(s) have 0 columns (${sample}${emptyTables.length > 5 ? "…" : ""}).`,
    );
  }
  if (relTableSurfaces.length >= 3) {
    const fkCount = relTableSurfaces.reduce((acc, s) => {
      const colDefs = Array.isArray(s.details?.column_defs)
        ? (s.details.column_defs as Array<{ references?: string }>)
        : [];
      return acc + colDefs.filter((c) => Boolean(c.references)).length;
    }, 0);
    if (fkCount === 0) {
      warnings.push(
        `Scanned ${relTableSurfaces.length} relational tables with 0 foreign-key relationships (disconnected ERD).`,
      );
    }
  }

  const skippedLargeFiles = [...skippedLargeFilesSet].sort();
  if (skippedLargeFiles.length > 0) {
    const sample = skippedLargeFiles.slice(0, 5).join(", ");
    warnings.push(
      `Skipped ${skippedLargeFiles.length} large source/spec file(s) (>1,024,000 bytes): ${sample}${skippedLargeFiles.length > 5 ? "…" : ""}`,
    );
  }

  const hasDiagnostics =
    warnings.length > 0 ||
    treeSitterWarnings.length > 0 ||
    skippedLargeFiles.length > 0 ||
    Boolean(git.sparse_checkout);
  const finalRepository: RepositoryPin = hasDiagnostics
    ? {
        ...repository,
        diagnostics: {
          ...(issues.length ? { issues } : {}),
          ...(warnings.length > 0 ? { warnings } : {}),
          ...(treeSitterWarnings.length > 0 ? { tree_sitter_errors: [...treeSitterWarnings] } : {}),
          ...(skippedLargeFiles.length > 0 ? { skipped_large_files: skippedLargeFiles } : {}),
          ...(git.sparse_checkout ? { sparse_checkout: true } : {}),
        },
      }
    : repository;

  // Self-validate every emitted artifact against @groundwork/schema
  const repoCheck = validateRepositoryPin(finalRepository);
  if (!repoCheck.valid) {
    throw new Error(`Invalid repository.json output:\n${repoCheck.errors.join("\n")}`);
  }
  const invCheck = validateSurfaceInventory(inventory);
  if (!invCheck.valid) {
    throw new Error(`Invalid inventory.json output:\n${invCheck.errors.join("\n")}`);
  }
  const ancCheck = validateCiteAnchors(anchors);
  if (!ancCheck.valid) {
    throw new Error(`Invalid cite-anchors.json output:\n${ancCheck.errors.join("\n")}`);
  }
  const structCheck = validateStructureEvidence(structure);
  if (!structCheck.valid) {
    throw new Error(`Invalid structure.json output:\n${structCheck.errors.join("\n")}`);
  }
  const cgCheck = validateCallGraphEvidence(callGraph);
  if (!cgCheck.valid) {
    throw new Error(`Invalid call-graph.json output:\n${cgCheck.errors.join("\n")}`);
  }
  const scrCheck = validateScreenBlueprintEvidence(screens);
  if (!scrCheck.valid) {
    throw new Error(`Invalid screens.json output:\n${scrCheck.errors.join("\n")}`);
  }

  if (options.outDir) {
    const out = path.resolve(options.outDir);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "inventory.json"), JSON.stringify(inventory, null, 2) + "\n");
    fs.writeFileSync(path.join(out, "cite-anchors.json"), JSON.stringify(anchors, null, 2) + "\n");
    fs.writeFileSync(path.join(out, "structure.json"), JSON.stringify(structure, null, 2) + "\n");
    const cgPlainPath = path.join(out, "call-graph.json");
    const cgGzPath = path.join(out, "call-graph.json.gz");
    const cgMinified = JSON.stringify(callGraph);
    // Keep large call-graph artifacts well under GitHub's 100 MB file limit by gzipping when > 50 MB
    if (Buffer.byteLength(cgMinified, "utf8") > 50_000_000) {
      fs.writeFileSync(cgGzPath, zlib.gzipSync(Buffer.from(cgMinified, "utf8")));
      if (fs.existsSync(cgPlainPath)) fs.rmSync(cgPlainPath);
    } else {
      fs.writeFileSync(cgPlainPath, JSON.stringify(callGraph, null, 2) + "\n");
      if (fs.existsSync(cgGzPath)) fs.rmSync(cgGzPath);
    }
    if (screens.screens.length > 0) {
      fs.writeFileSync(path.join(out, "screens.json"), JSON.stringify(screens, null, 2) + "\n");
    } else {
      fs.rmSync(path.join(out, "screens.json"), { force: true });
    }
    // Publish the scan pin after its artefacts so a partial generation is detectable.
    fs.writeFileSync(path.join(out, "repository.json"), JSON.stringify(finalRepository, null, 2) + "\n");
  }

  return { repository: finalRepository, inventory, anchors, structure, callGraph, screens, warnings };
}
