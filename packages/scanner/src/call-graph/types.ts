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
  readonly byFileLine: Map<string, SurfaceRecord[]>;
}

export interface FileExtractionContext {
  readonly relFile: string;
  readonly content: string;
  readonly pkgRoot: string;
  readonly fileSet: ReadonlySet<string>;
  readonly surfaceIdx: FileSurfaceIndex;
}

export interface FileExtractionResult {
  readonly symbols: CallGraphSymbol[];
  readonly edges: CallGraphEdge[];
  readonly wrappers: HttpWrapperDef[];
  readonly logic: Record<string, CallGraphLogicNode[]>;
  readonly imports?: FileImports;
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
}
