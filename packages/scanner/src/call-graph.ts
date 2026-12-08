import path from "node:path";
import type {
  CallGraphEdge,
  CallGraphLogicNode,
  CallGraphSymbol,
  HttpWrapperDef,
  PackageRoot,
  SurfaceRecord,
} from "@groundwork/schema";
import { resolvePackageRoot } from "./package-roots.js";
import { MAX_AST_BYTES, extToTreeSitterLang, parseWithTreeSitter } from "./tree-sitter.js";
import { apexCallGraphExtractor } from "./call-graph/extract-apex.js";
import { csharpCallGraphExtractor } from "./call-graph/extract-csharp.js";
import { goCallGraphExtractor } from "./call-graph/extract-go.js";
import { javaCallGraphExtractor } from "./call-graph/extract-java.js";
import { pythonCallGraphExtractor } from "./call-graph/extract-python.js";
import { rustCallGraphExtractor } from "./call-graph/extract-rust.js";
import { tsCallGraphExtractor } from "./call-graph/extract-ts.js";
import { resolveCallGraph } from "./call-graph/resolve.js";
import { buildSurfaceIndex, isTestOrIgnoredFile } from "./call-graph/shared.js";
import type { CallGraphBuildResult, FileImports, LanguageCallGraphExtractor } from "./call-graph/types.js";

export type { CallGraphBuildResult, LanguageCallGraphExtractor } from "./call-graph/types.js";

const EXTRACTORS: readonly LanguageCallGraphExtractor[] = [
  tsCallGraphExtractor,
  csharpCallGraphExtractor,
  apexCallGraphExtractor,
  javaCallGraphExtractor,
  goCallGraphExtractor,
  pythonCallGraphExtractor,
  rustCallGraphExtractor,
];

const EXTRACTOR_BY_EXT = new Map<string, LanguageCallGraphExtractor>();
for (const ext of EXTRACTORS) {
  for (const suffix of ext.extensions) {
    EXTRACTOR_BY_EXT.set(suffix, ext);
  }
}

export function buildCallGraphEvidence(
  absRepo: string,
  allFiles: readonly string[],
  packageRoots: readonly PackageRoot[],
  repoName: string,
  commit: string,
  scannedAt: string,
  surfaces: readonly SurfaceRecord[],
  readFileCached: (absPath: string) => string | undefined,
  onPartialParse?: (pkg: string, file: string) => void,
): CallGraphBuildResult {
  const relFiles = allFiles.map((f) =>
    path.isAbsolute(f) ? path.relative(absRepo, f).replace(/\\/g, "/") : f.replace(/\\/g, "/"),
  );
  const fileSet = new Set(relFiles);
  const surfaceIdx = buildSurfaceIndex(surfaces);

  const symbols: CallGraphSymbol[] = [];
  const rawEdges: CallGraphEdge[] = [];
  const wrappers: HttpWrapperDef[] = [];
  const logicBySymbol: Record<string, CallGraphLogicNode[]> = {};
  const importsByFile = new Map<string, FileImports>();
  const diRegistrations = new Map<string, string[]>();

  for (let fi = 0; fi < allFiles.length; fi++) {
    const absFile = path.isAbsolute(allFiles[fi]!) ? allFiles[fi]! : path.join(absRepo, allFiles[fi]!);
    const relFile = relFiles[fi]!;
    if (isTestOrIgnoredFile(relFile)) continue;
    const ext = path.extname(relFile).toLowerCase();
    const extractor = EXTRACTOR_BY_EXT.get(ext);
    if (!extractor) continue;
    const content = readFileCached(absFile);
    if (!content) continue;
    const pkgRoot = resolvePackageRoot(relFile, packageRoots);

    const tree = parseWithTreeSitter(ext, content);
    try {
      const res = extractor.extract({ relFile, content, pkgRoot, fileSet, surfaceIdx, tree });
      if (extToTreeSitterLang(ext) && content.length <= MAX_AST_BYTES && (!tree || (tree.rootNode.hasError() && res.symbols.length === 0))) {
        onPartialParse?.(pkgRoot, relFile);
      }
      symbols.push(...res.symbols);
      rawEdges.push(...res.edges);
      wrappers.push(...res.wrappers);
      Object.assign(logicBySymbol, res.logic);
      if (res.imports) importsByFile.set(relFile, res.imports);
      if (res.diRegistrations) {
        for (const [iface, impls] of res.diRegistrations.entries()) {
          const list = diRegistrations.get(iface) ?? [];
          for (const impl of impls) {
            if (!list.includes(impl)) list.push(impl);
          }
          diRegistrations.set(iface, list);
        }
      }
    } finally {
      tree?.delete();
    }
  }

  return resolveCallGraph({
    repoName,
    commit,
    scannedAt,
    packageRoots,
    symbols,
    rawEdges,
    wrappers,
    logicBySymbol,
    importsByFile,
    diRegistrations,
  });
}
