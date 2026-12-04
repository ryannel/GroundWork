import type Parser from "web-tree-sitter";
import type {
  CallGraphEdge,
  CallGraphEvidence,
  CallGraphLogicNode,
  CallGraphSymbol,
  HttpWrapperDef,
  SurfaceRecord,
} from "@groundwork/schema";

export interface FileImports {
  /** localName -> { fromFile: string; importedName: string } */
  readonly named: Map<string, { fromFile: string; importedName: string }>;
}

export interface FileSurfaceIndex {
  readonly efSets?: ReadonlyMap<string, SurfaceRecord | null>;
  readonly byFileLine: Map<string, SurfaceRecord[]>;
}

export interface FileExtractionContext {
  readonly relFile: string;
  readonly content: string;
  readonly pkgRoot: string;
  readonly fileSet: ReadonlySet<string>;
  readonly surfaceIdx: FileSurfaceIndex;
  /** Pre-parsed Tree-sitter AST for this file when a grammar is available; null otherwise. */
  readonly tree?: Parser.Tree | null;
}

export interface FileExtractionResult {
  readonly symbols: CallGraphSymbol[];
  readonly edges: CallGraphEdge[];
  readonly wrappers: HttpWrapperDef[];
  readonly logic: Record<string, CallGraphLogicNode[]>;
  readonly imports?: FileImports;
  /** Explicit DI container bindings (e.g. C# `AddScoped<IFoo, Foo>`) discovered in this file. */
  readonly diRegistrations?: ReadonlyMap<string, readonly string[]>;
}

export interface LanguageCallGraphExtractor {
  readonly id: string;
  readonly extensions: ReadonlySet<string>;
  extract(ctx: FileExtractionContext): FileExtractionResult;
}

export interface CallGraphBuildResult {
  readonly callGraph: CallGraphEvidence;
  /** Newly resolved concrete outbound_call surfaces propagated from HTTP wrappers */
  readonly propagatedOutbounds: readonly SurfaceRecord[];
  /** Files where a dynamic outbound_call was resolved via wrapper call-site propagation */
  readonly resolvedWrapperFiles: ReadonlySet<string>;
  /** Specific wrapper symbol spans (`file|startLine|endLine`) resolved via call-site propagation */
  readonly resolvedWrapperSpans: readonly { readonly file: string; readonly startLine: number; readonly endLine: number }[];
}
