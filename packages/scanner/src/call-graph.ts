import path from "node:path";
import type {
  CallGraphEdge,
  CallGraphEvidence,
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

export interface IncrementalCallGraphInput {
  readonly previousCallGraph: CallGraphEvidence;
  /** Repo-relative POSIX file paths that were added, modified, or deleted since previousCallGraph */
  readonly changedFiles: ReadonlySet<string>;
}

function extractSymbolSignature(content: string, startLine: number): string | undefined {
  if (!Number.isFinite(startLine) || startLine < 1) return undefined;
  const lines = content.split(/\r?\n/);
  const idx = startLine - 1;
  if (idx < 0 || idx >= lines.length) return undefined;
  // Combine up to 3 lines until an opening brace, colon, or arrow body starts
  const parts: string[] = [];
  for (let i = idx; i < Math.min(lines.length, idx + 3); i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) break;
    parts.push(trimmed);
    if (trimmed.includes("{") || trimmed.endsWith(":") || trimmed.includes("=>")) break;
  }
  if (parts.length === 0) return undefined;
  let sig = parts.join(" ").replace(/\s+/g, " ").trim();
  const braceIdx = sig.indexOf("{");
  if (braceIdx > 0) sig = sig.slice(0, braceIdx).trim();
  if (sig.length > 160) sig = `${sig.slice(0, 157)}...`;
  return sig || undefined;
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
  incremental?: IncrementalCallGraphInput,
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

  // Optional incremental reuse: keep previously extracted symbols/edges/wrappers/logic for unchanged files
  const reusedFiles = new Set<string>();
  if (incremental && incremental.changedFiles.size > 0) {
    const prev = incremental.previousCallGraph;
    const keepFile = (f: string) => fileSet.has(f) && !incremental.changedFiles.has(f);
    for (const sym of prev.symbols) {
      if (keepFile(sym.file)) {
        symbols.push(sym);
        reusedFiles.add(sym.file);
      }
    }
    const keptSymbolIds = new Set(symbols.map((s) => s.id));
    for (const edge of prev.edges) {
      if (keepFile(edge.file) && keptSymbolIds.has(edge.from_symbol)) {
        // Strip prior cross-file target resolution so resolveCallGraph re-resolves cleanly
        rawEdges.push({
          from_symbol: edge.from_symbol,
          to_name: edge.to_name,
          file: edge.file,
          line: edge.line,
          ...(edge.arg_literals ? { arg_literals: edge.arg_literals } : {}),
          ...(edge.method_hint ? { method_hint: edge.method_hint } : {}),
        });
      }
    }
    for (const w of prev.wrappers) {
      if (keepFile(w.file) && keptSymbolIds.has(w.symbol_id)) {
        wrappers.push(w);
      }
    }
    for (const [symId, nodes] of Object.entries(prev.logic_by_symbol ?? {})) {
      if (keptSymbolIds.has(symId)) {
        logicBySymbol[symId] = [...nodes];
      }
    }
  }

  for (let fi = 0; fi < allFiles.length; fi++) {
    const absFile = path.isAbsolute(allFiles[fi]!) ? allFiles[fi]! : path.join(absRepo, allFiles[fi]!);
    const relFile = relFiles[fi]!;
    if (reusedFiles.has(relFile)) continue;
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
      for (const sym of res.symbols) {
        if (sym.signature) {
          symbols.push(sym);
        } else {
          const sig = extractSymbolSignature(content, sym.lines[0]);
          symbols.push(sig ? { ...sym, signature: sig } : sym);
        }
      }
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
