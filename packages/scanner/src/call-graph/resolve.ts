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
import { resolvePackageRoot } from "../package-roots.js";
import { extractHttpPathFromLiteral, inferMethodFromName } from "./shared.js";
import type { CallGraphBuildResult, FileImports } from "./types.js";

export interface ResolveCallGraphInput {
  readonly repoName: string;
  readonly commit: string;
  readonly scannedAt: string;
  readonly packageRoots: readonly PackageRoot[];
  readonly symbols: CallGraphSymbol[];
  readonly rawEdges: CallGraphEdge[];
  readonly wrappers: HttpWrapperDef[];
  readonly logicBySymbol: Record<string, CallGraphLogicNode[]>;
  readonly importsByFile: ReadonlyMap<string, FileImports>;
  readonly diRegistrations?: ReadonlyMap<string, readonly string[]>;
}

function pickBestCandidate(
  candidates: readonly CallGraphSymbol[] | undefined,
  fromSym: CallGraphSymbol | undefined,
): CallGraphSymbol | undefined {
  if (!candidates || candidates.length === 0) return undefined;
  const filtered = fromSym ? candidates.filter((s) => s.id !== fromSym.id) : candidates;
  if (filtered.length === 0) return undefined;
  if (filtered.length === 1) return filtered[0];
  if (fromSym) {
    // 1. Prefer same file
    const sameFile = filtered.find((s) => s.file === fromSym.file);
    if (sameFile) return sameFile;
    // 2. Prefer same package root
    const samePkg = filtered.filter((s) => s.package_root === fromSym.package_root);
    if (samePkg.length === 1) return samePkg[0];
    if (samePkg.length > 1) return samePkg[0];
  }
  return filtered[0];
}

/**
 * Runs Pass 2 (cross-file / DI / class-qualified edge resolution),
 * Pass 3 (HTTP wrapper argument propagation), and
 * Pass 4 (logic tree enrichment & pruning).
 */
export function resolveCallGraph(input: ResolveCallGraphInput): CallGraphBuildResult {
  const {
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
  } = input;

  // Build symbol lookup indexes for cross-file & DI resolution
  const symById = new Map<string, CallGraphSymbol>();
  const symsByFileAndName = new Map<string, CallGraphSymbol[]>();
  const symsByDirAndName = new Map<string, CallGraphSymbol[]>();
  const methodsByClassAndName = new Map<string, CallGraphSymbol[]>();
  const implClassesByInterface = new Map<string, string[]>();
  const exportedByName = new Map<string, CallGraphSymbol[]>();

  for (const sym of symbols) {
    symById.set(sym.id, sym);
    const fnKey = `${sym.file}|${sym.name}`;
    const arr = symsByFileAndName.get(fnKey) ?? [];
    arr.push(sym);
    symsByFileAndName.set(fnKey, arr);

    const dirKey = `${path.posix.dirname(sym.file)}|${sym.name}`;
    const dArr = symsByDirAndName.get(dirKey) ?? [];
    dArr.push(sym);
    symsByDirAndName.set(dirKey, dArr);

    if (sym.kind === "method" && sym.parent_class) {
      const cmKey = `${sym.parent_class}|${sym.name}`;
      const cmArr = methodsByClassAndName.get(cmKey) ?? [];
      cmArr.push(sym);
      methodsByClassAndName.set(cmKey, cmArr);
      const cmKeyLower = `${sym.parent_class.toLowerCase()}|${sym.name.toLowerCase()}`;
      if (cmKeyLower !== cmKey) {
        const cmArrLower = methodsByClassAndName.get(cmKeyLower) ?? [];
        cmArrLower.push(sym);
        methodsByClassAndName.set(cmKeyLower, cmArrLower);
      }
    }
    if (sym.kind === "class" && sym.implements) {
      for (const iface of sym.implements) {
        const list = implClassesByInterface.get(iface) ?? [];
        if (!list.includes(sym.name)) list.push(sym.name);
        implClassesByInterface.set(iface, list);
      }
    }
    if (sym.exported && (sym.kind === "function" || sym.kind === "arrow" || sym.kind === "method")) {
      const list = exportedByName.get(sym.name) ?? [];
      list.push(sym);
      exportedByName.set(sym.name, list);
    }
  }

  // Pass 2: resolve CallGraphEdge.to_symbol
  const resolvedEdges: CallGraphEdge[] = rawEdges.map((edge) => {
    const fromSym = symById.get(edge.from_symbol);
    const parts = edge.to_name.split(".");
    const methodPart = parts[parts.length - 1]!;
    const receiverPart = parts.length >= 2 ? parts[parts.length - 2]! : undefined;

    // 1. Same-file direct function call
    if (parts.length === 1) {
      const local = symsByFileAndName.get(`${edge.file}|${methodPart}`)?.find((s) => s.id !== edge.from_symbol);
      if (local) return { ...edge, to_symbol: local.id, resolved_via: "direct" as const };

      // Same-directory package function call (Go packages span multiple files in one directory)
      if (edge.file.endsWith(".go")) {
        const samePkg = symsByDirAndName
          .get(`${path.posix.dirname(edge.file)}|${methodPart}`)
          ?.find((s) => s.id !== edge.from_symbol && s.kind === "function");
        if (samePkg) return { ...edge, to_symbol: samePkg.id, resolved_via: "direct" as const };
      }

      // Same-class implicit this.Method() in C# / Java / Apex
      if (fromSym?.parent_class) {
        const sameCls =
          methodsByClassAndName.get(`${fromSym.parent_class}|${methodPart}`)?.[0] ??
          methodsByClassAndName.get(`${fromSym.parent_class.toLowerCase()}|${methodPart.toLowerCase()}`)?.[0];
        if (sameCls && sameCls.id !== edge.from_symbol) {
          return { ...edge, to_symbol: sameCls.id, resolved_via: "member" as const };
        }
      }

      // Import resolution (TS/JS/Python)
      const imp = importsByFile.get(edge.file)?.named.get(methodPart);
      if (imp) {
        const target = symsByFileAndName.get(`${imp.fromFile}|${imp.importedName}`)?.[0];
        if (target) return { ...edge, to_symbol: target.id, resolved_via: "import" as const };
      }
    }

    // 2. Receiver-based call: `this.foo()`, `self.foo()`, `_priceClient.GetPriceAsync()`, `apiClient.get()`
    if (receiverPart) {
      if ((receiverPart === "this" || receiverPart === "self") && fromSym?.parent_class) {
        const sameCls = methodsByClassAndName.get(`${fromSym.parent_class}|${methodPart}`)?.[0];
        if (sameCls && sameCls.id !== edge.from_symbol) {
          return { ...edge, to_symbol: sameCls.id, resolved_via: "member" as const };
        }
      }

      // DI / struct field lookup (e.g. `_priceClient` -> `IPriceClient` -> `PriceClient.GetPriceAsync`)
      const diType = fromSym?.di_fields?.[receiverPart];
      if (diType) {
        const directMethod = pickBestCandidate(methodsByClassAndName.get(`${diType}|${methodPart}`), fromSym);
        if (directMethod) return { ...edge, to_symbol: directMethod.id, resolved_via: "member" as const };

        // Prefer explicit DI container registrations (e.g. AddScoped<IFoo, Foo>) before interface-implements fallback
        const registeredImpls = diRegistrations?.get(diType) ?? [];
        for (const implClass of registeredImpls) {
          const implMethod = pickBestCandidate(methodsByClassAndName.get(`${implClass}|${methodPart}`), fromSym);
          if (implMethod) return { ...edge, to_symbol: implMethod.id, resolved_via: "di_interface" as const };
        }

        const impls = implClassesByInterface.get(diType) ?? [];
        const candidateMethods: CallGraphSymbol[] = [];
        for (const implClass of impls) {
          const ms = methodsByClassAndName.get(`${implClass}|${methodPart}`);
          if (ms) candidateMethods.push(...ms);
        }
        const bestImpl = pickBestCandidate(candidateMethods, fromSym);
        if (bestImpl) return { ...edge, to_symbol: bestImpl.id, resolved_via: "di_interface" as const };
      }

      // Direct static or class-qualified call (e.g. `BatchableRetentionDateUpdate.execute`, `Helper.Run()`)
      const directClassMethod =
        pickBestCandidate(methodsByClassAndName.get(`${receiverPart}|${methodPart}`), fromSym) ??
        pickBestCandidate(methodsByClassAndName.get(`${receiverPart.toLowerCase()}|${methodPart.toLowerCase()}`), fromSym);
      if (directClassMethod && directClassMethod.id !== edge.from_symbol) {
        return { ...edge, to_symbol: directClassMethod.id, resolved_via: "member" as const };
      }

      // Imported class/object/module method (e.g. `apiClient.get(...)`, `service.create_order(...)`, Go `config.GetDb(...)`)
      const imp = importsByFile.get(edge.file)?.named.get(receiverPart);
      if (imp) {
        if (imp.fromFile.endsWith("/*")) {
          const pkgDir = imp.fromFile.slice(0, -2);
          const dirTarget = pickBestCandidate(symsByDirAndName.get(`${pkgDir}|${methodPart}`), fromSym);
          if (dirTarget) return { ...edge, to_symbol: dirTarget.id, resolved_via: "import" as const };
        } else {
          const target = symsByFileAndName.get(`${imp.fromFile}|${methodPart}`)?.[0];
          if (target) return { ...edge, to_symbol: target.id, resolved_via: "import" as const };
        }
      }
    }

    // 3. Unique exported symbol fallback within same package root (bare calls only, never arbitrary receiver.method())
    if (!receiverPart) {
      const exportedCandidates = (exportedByName.get(methodPart) ?? []).filter(
        (s) => s.package_root === fromSym?.package_root && s.id !== edge.from_symbol,
      );
      if (exportedCandidates.length === 1) {
        return { ...edge, to_symbol: exportedCandidates[0]!.id, resolved_via: "import" as const };
      }
    }

    return edge;
  });

  // Pass 3: HTTP Wrapper Argument Propagation
  const wrapperBySymbol = new Map(wrappers.map((w) => [w.symbol_id, w]));
  const propagatedOutbounds: SurfaceRecord[] = [];
  const resolvedWrapperFiles = new Set<string>();
  const resolvedWrapperSpans: Array<{ readonly file: string; readonly startLine: number; readonly endLine: number }> = [];
  const seenWrapperSpan = new Set<string>();
  const propagatedByFileLine = new Map<string, { method: string; path: string; surface_id: string }>();
  const seenPropKey = new Set<string>();

  for (const edge of resolvedEdges) {
    if (!edge.to_symbol) continue;
    const wrapper = wrapperBySymbol.get(edge.to_symbol);
    if (!wrapper) continue;
    const rawArg = edge.arg_literals?.[wrapper.url_param_index];
    if (!rawArg) continue;
    const parsed = extractHttpPathFromLiteral(rawArg);
    if (!parsed) continue;

    const method = edge.method_hint ?? wrapper.method_hint ?? inferMethodFromName(edge.to_name) ?? "ANY";
    const fromSym = symById.get(edge.from_symbol);
    const pkgRoot = fromSym?.package_root ?? resolvePackageRoot(edge.file, packageRoots);
    const surfaceId = `outbound:${method}:${parsed.path}@${edge.file}#L${edge.line}`;
    const dedupeKey = `${edge.file}|${edge.line}|${method}|${parsed.path}`;
    if (seenPropKey.has(dedupeKey)) continue;
    seenPropKey.add(dedupeKey);

    resolvedWrapperFiles.add(wrapper.file);
    const wSym = symById.get(wrapper.symbol_id);
    if (wSym && !seenWrapperSpan.has(wrapper.symbol_id)) {
      seenWrapperSpan.add(wrapper.symbol_id);
      resolvedWrapperSpans.push({ file: wrapper.file, startLine: wSym.lines[0], endLine: wSym.lines[1] });
    }
    propagatedByFileLine.set(`${edge.file}|${edge.line}`, { method, path: parsed.path, surface_id: surfaceId });
    propagatedOutbounds.push({
      surface_id: surfaceId,
      kind: "outbound_call",
      facet: "outbound_calls",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor: "ast-wrapper-propagation",
      file: edge.file,
      lines: [edge.line, edge.line],
      ...(fromSym ? { symbol: fromSym.name } : {}),
      details: {
        method,
        path: parsed.path,
        ...(parsed.host ? { host: parsed.host } : {}),
        wrapper_symbol: wrapper.symbol_id,
      },
    });
  }

  // Pass 4: Enrich logic nodes with resolved to_symbol IDs and propagated wrapper HTTP calls, then prune
  const edgeByFromLineName = new Map<string, CallGraphEdge>();
  for (const e of resolvedEdges) {
    edgeByFromLineName.set(`${e.from_symbol}|${e.line}|${e.to_name}`, e);
  }

  const NON_DOMAIN_DI_TYPE_RX = /^(?:I?Logger(?:Factory)?|I?Mapper|IOptions|IOptionsSnapshot|IOptionsMonitor|IConfiguration|IHostEnvironment|IWebHostEnvironment|IHttpContextAccessor|ICorrelationContextAccessor|IServiceProvider|IMediator|TimeProvider|IClock|IDateTime)$/i;
  const ASYNC_JOB_CALL_RX = /^(?:Database\.executeBatch|System\.enqueueJob|System\.schedule|EventBus\.publish)$/i;

  const enrichAndPrune = (
    symId: string,
    file: string,
    diFields: Readonly<Record<string, string>> | undefined,
    nodes: readonly CallGraphLogicNode[],
  ): CallGraphLogicNode[] => {
    const out: CallGraphLogicNode[] = [];
    for (const n of nodes) {
      if (n.kind === "call" && n.target) {
        const prop = propagatedByFileLine.get(`${file}|${n.line}`);
        if (prop) {
          out.push({
            kind: "http_call",
            line: n.line,
            target: `${prop.method} ${prop.path}`,
            surface_id: prop.surface_id,
          });
          continue;
        }
        const resolved = edgeByFromLineName.get(`${symId}|${n.line}|${n.target}`);
        if (resolved?.to_symbol) {
          out.push({ ...n, target: resolved.to_symbol });
          continue;
        }
        // Preserve calls on domain DI fields (e.g. generic base-interface methods like _preOrderService.GetAllNoTracking)
        // and Salesforce async job invocations (Database.executeBatch, System.enqueueJob) when no in-repo target symbol exists.
        if (ASYNC_JOB_CALL_RX.test(n.target)) {
          out.push(n);
          continue;
        }
        if (diFields) {
          const dotIdx = n.target.indexOf(".");
          if (dotIdx > 0) {
            const recv = n.target.slice(0, dotIdx);
            const diType = diFields[recv];
            if (diType && !NON_DOMAIN_DI_TYPE_RX.test(diType)) {
              out.push(n);
            }
          }
        }
        continue;
      }

      if (n.kind === "if" || n.kind === "try" || n.kind === "each" || n.kind === "transaction") {
        const thenNodes = n.then ? enrichAndPrune(symId, file, diFields, n.then) : [];
        const elseNodes = n.else ? enrichAndPrune(symId, file, diFields, n.else) : [];
        const finNodes = n.finally ? enrichAndPrune(symId, file, diFields, n.finally) : [];
        if (thenNodes.length > 0 || elseNodes.length > 0 || finNodes.length > 0 || n.kind === "transaction") {
          out.push({
            ...n,
            ...(thenNodes.length > 0 ? { then: thenNodes } : { then: undefined }),
            ...(elseNodes.length > 0 ? { else: elseNodes } : { else: undefined }),
            ...(finNodes.length > 0 ? { finally: finNodes } : { finally: undefined }),
          });
        }
        continue;
      }

      if (n.kind === "parallel" && n.lanes) {
        const lanes = n.lanes.map((lane) => enrichAndPrune(symId, file, diFields, lane)).filter((l) => l.length > 0);
        if (lanes.length > 0) out.push({ ...n, lanes });
        continue;
      }

      out.push(n);
    }
    return out;
  };

  const prunedLogic: Record<string, CallGraphLogicNode[]> = {};
  for (const [symId, nodes] of Object.entries(logicBySymbol)) {
    const sym = symById.get(symId);
    if (!sym) continue;
    const cleaned = enrichAndPrune(symId, sym.file, sym.di_fields, nodes);
    if (cleaned.length > 0) prunedLogic[symId] = cleaned;
  }

  const cleanJson = JSON.parse(JSON.stringify(prunedLogic)) as Record<string, CallGraphLogicNode[]>;

  const seenEdgeKey = new Set<string>();
  const keptEdges: CallGraphEdge[] = [];
  for (const e of resolvedEdges) {
    if (!e.to_symbol) continue;
    const key = `${e.from_symbol}|${e.to_symbol}|${e.line}`;
    if (seenEdgeKey.has(key)) continue;
    seenEdgeKey.add(key);
    keptEdges.push(e);
  }
  keptEdges.sort((a, b) => a.from_symbol.localeCompare(b.from_symbol) || a.line - b.line || a.to_name.localeCompare(b.to_name));

  const callGraph: CallGraphEvidence = {
    schema_version: 1,
    repo_name: repoName,
    commit,
    scanned_at: scannedAt,
    symbols: symbols.sort((a, b) => a.id.localeCompare(b.id)),
    edges: keptEdges,
    wrappers: wrappers.sort((a, b) => a.symbol_id.localeCompare(b.symbol_id)),
    logic_by_symbol: cleanJson,
  };

  return { callGraph, propagatedOutbounds, resolvedWrapperFiles, resolvedWrapperSpans };
}
