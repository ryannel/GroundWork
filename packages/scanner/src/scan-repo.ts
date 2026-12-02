import fs from "node:fs";
import path from "node:path";
import {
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
  type SurfaceRecord,
} from "@groundwork/schema";
import { buildCallGraphEvidence } from "./call-graph.js";
import { buildCiteAnchors } from "./cite-anchors.js";
import { crossCheckRoutes } from "./cross-check.js";
import { extractDeclarativeSurfaces } from "./declarative.js";
import { buildRepoConfigIndex, enrichSurfacesWithConfig } from "./declarative-config.js";
import { readGitPin, resolveSubmodule } from "./git-pin.js";
import { extractHeuristicSurfaces } from "./heuristics.js";
import { detectPackageRoots, walkFiles } from "./package-roots.js";
import { buildScreenBlueprints } from "./screens.js";
import { buildStructureEvidence } from "./structure.js";
import { ensureTreeSitterLanguages } from "./tree-sitter.js";

export const SCANNER_VERSION = "0.4.0-screens";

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

export async function scanRepository(repoDir: string, options: ScanOptions = {}): Promise<ScanResult> {
  const absRepo = path.resolve(repoDir);
  if (!fs.existsSync(absRepo)) {
    throw new Error(`Repository path does not exist: ${absRepo}`);
  }

  const scanned_at = new Date().toISOString();
  const git = readGitPin(absRepo);
  const allFiles = walkFiles(absRepo);
  const package_roots = detectPackageRoots(absRepo, allFiles, git.repo_name, git.submodules);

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
    package_roots,
  };

  const fileCache = new Map<string, string>();
  const readFileCached = (absPath: string): string | undefined => {
    const hit = fileCache.get(absPath);
    if (hit !== undefined) return hit;
    try {
      const stat = fs.statSync(absPath);
      if (stat.size > 512_000) return undefined;
      const content = fs.readFileSync(absPath, "utf8");
      fileCache.set(absPath, content);
      return content;
    } catch {
      return undefined;
    }
  };

  const declarative = extractDeclarativeSurfaces(absRepo, allFiles, package_roots);
  const heuristics = extractHeuristicSurfaces(absRepo, allFiles, package_roots, readFileCached);
  const configIndex = buildRepoConfigIndex(absRepo, allFiles);
  const initialSurfaces = enrichSurfacesWithConfig([...declarative, ...heuristics], configIndex);
  const { callGraph, propagatedOutbounds, resolvedWrapperSpans } = buildCallGraphEvidence(
    absRepo,
    allFiles,
    package_roots,
    git.repo_name,
    git.commit,
    scanned_at,
    initialSurfaces,
    readFileCached,
  );
  // Drop only dynamic wrapper surfaces whose specific wrapper span was resolved via AST call-site propagation
  const isCoveredByResolvedWrapper = (s: SurfaceRecord): boolean => {
    if (s.kind !== "outbound_call" || s.details?.dynamic !== true) return false;
    const line = s.lines?.[0];
    return resolvedWrapperSpans.some(
      (span) => span.file === s.file && (line === undefined || (line >= span.startLine && line <= span.endLine)),
    );
  };
  const mergedSurfaces = [
    ...initialSurfaces.filter((s) => !isCoveredByResolvedWrapper(s)),
    ...propagatedOutbounds,
  ];
  const attributed = mergedSurfaces.map((s) => {
    const computed = deriveSurfaceKeyFromRecord(s);
    const withKey: SurfaceRecord = {
      ...s,
      surface_key: computed.surface_key,
      ...(computed.match_keys.length > 0 ? { match_keys: computed.match_keys } : {}),
    };
    if (withKey.repo_name) return withKey;
    const sm = resolveSubmodule(withKey.file, git.submodules);
    return { ...withKey, repo_name: sm ? sm.name : git.repo_name };
  });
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
  const screens = buildScreenBlueprints(
    absRepo,
    allFiles,
    git.repo_name,
    git.commit,
    scanned_at,
    surfaces,
    callGraph,
    readFileCached,
  );
  fileCache.clear();

  // Compute deterministic scan quality red-flag warnings (zero LLM)
  const warnings: string[] = [...treeSitterWarnings];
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

  // Self-validate every emitted artifact against @groundwork/schema
  const repoCheck = validateRepositoryPin(repository);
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
    fs.writeFileSync(path.join(out, "repository.json"), JSON.stringify(repository, null, 2) + "\n");
    fs.writeFileSync(path.join(out, "inventory.json"), JSON.stringify(inventory, null, 2) + "\n");
    fs.writeFileSync(path.join(out, "cite-anchors.json"), JSON.stringify(anchors, null, 2) + "\n");
    fs.writeFileSync(path.join(out, "structure.json"), JSON.stringify(structure, null, 2) + "\n");
    fs.writeFileSync(path.join(out, "call-graph.json"), JSON.stringify(callGraph, null, 2) + "\n");
    if (screens.screens.length > 0) {
      fs.writeFileSync(path.join(out, "screens.json"), JSON.stringify(screens, null, 2) + "\n");
    }
  }

  return { repository, inventory, anchors, structure, callGraph, screens, warnings };
}
