import type {
  CallGraphEvidence,
  CallGraphLogicNode,
  CallGraphSymbol,
  HandlerFailure,
  HandlerStep,
  ProcedureDef,
} from "@groundwork/schema";
import type { LoadedComponent, LoadedSystem, SpaceModel } from "./model.js";
import type { ResolvedComponentEvidence } from "./orientation.js";

export interface TargetEndpointMatch {
  readonly componentId: string;
  readonly endpointId: string;
  readonly label: string;
}

export interface SynthesisContext {
  readonly callGraph: CallGraphEvidence;
  readonly sys: LoadedSystem;
  readonly comp: LoadedComponent;
  readonly resolved: ResolvedComponentEvidence;
  readonly targetEndpointsByRoute: ReadonlyMap<string, TargetEndpointMatch>;
  readonly topicMessagesByChannel: ReadonlyMap<string, string>;
}

const NOISY_CALL_RECEIVER_RX =
  /^(?:_?logger|log|console|telemetry|metrics|tracer|activity|string|char|int|long|decimal|double|bool|math|task|guid|datetime|datetimeoffset|timespan|enum|object|array|list|dictionary|enumerable|jsonserializer|jsonconvert|encoding|path|regex|cancellationtoken|httpcontext|modelstate|configuration|options)$/i;

const NOISY_CALL_METHOD_RX =
  /^(?:log\w*|trace\w*|debug|info|warn|warning|error|fatal|tostring|equals|gethashcode|gettype|dispose|disposeasync|configureawait|throwifcancellationrequested|isnullempty|isnullorempty|isnullorwhitespace|tolist|toarray|todictionary|tohashset|select|where|first|firstordefault|single|singleordefault|any|all|count|orderby|groupby|concat|join|format|trim|split|replace|contains|startswith|endswith|append|clear|add|remove|trygetvalue|parse|tryparse|serialize|deserialize|fromresult|completedtask|whenall|delay)$/i;

function isNoisyMethodName(name: string): boolean {
  const leaf = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
  return leaf.length <= 2 || NOISY_CALL_METHOD_RX.test(leaf);
}

const DOMAIN_RECEIVER_SUFFIX_RX =
  /(?:Service|Repository|Repo|Client|Manager|Handler|Provider|Store|Adapter|Gateway|Facade|Mediator|Bus|Publisher|Producer|Engine|Processor|Controller)$/i;

const DOMAIN_CRUD_VERB_RX = /^(?:add|remove|get|put|set|update|delete|create|save|find|list|fetch|load|send|publish|emit|run|execute|start|stop)$/i;

function isMeaningfulExternalCall(target: string, callerSym?: CallGraphSymbol): boolean {
  if (!target.includes(".")) return false;
  const parts = target.split(".");
  const rawReceiver = parts[0]!.replace(/^this\./, "");
  const receiver = rawReceiver.replace(/^_/, "");
  const method = parts[parts.length - 1]!;
  if (!receiver || !method) return false;
  if (NOISY_CALL_RECEIVER_RX.test(receiver)) return false;
  const isDomainReceiver =
    DOMAIN_RECEIVER_SUFFIX_RX.test(receiver) ||
    Boolean(callerSym?.di_fields && (callerSym.di_fields[rawReceiver] || callerSym.di_fields[receiver]));
  if (isDomainReceiver && DOMAIN_CRUD_VERB_RX.test(method)) return true;
  if (NOISY_CALL_METHOD_RX.test(method)) return false;
  // Keep async/domain service calls (PascalCase or camelCase method names > 3 chars)
  return /^[A-Za-z][A-Za-z0-9_]{3,}$/.test(method);
}

function formatCallStepLabel(sym: CallGraphSymbol | undefined, rawTarget: string): string {
  if (sym) {
    return sym.parent_class ? `Call ${sym.parent_class}.${sym.name}` : `Call ${sym.name}`;
  }
  return `Call ${rawTarget}`;
}

export function normalizeRoutePath(p: string): string {
  return (
    p
      .replace(/\/v\{[^}]+\}/gi, "/v*")
      .replace(/\/v\d+(?:\.\d+)?(?=\/|$)/gi, "/v*")
      .replace(/\{[^}]+\}/g, ":param")
      .replace(/:[A-Za-z0-9_]+/g, ":param")
      .replace(/\/+$/, "")
      .toLowerCase() || "/"
  );
}

export function buildTargetEndpointMap(
  model: SpaceModel,
  excludeCompId: string,
): Map<string, TargetEndpointMatch> {
  const map = new Map<string, TargetEndpointMatch>();
  const register = (compId: string, labelName: string, method: string, fullPath: string, epId: string) => {
    const key = `${method.toUpperCase()} ${normalizeRoutePath(fullPath)}`;
    if (!map.has(key)) {
      map.set(key, {
        componentId: compId,
        endpointId: epId,
        label: `${labelName} (${method.toUpperCase()} ${fullPath})`,
      });
    }
  };
  for (const sys of model.systems) {
    for (const c of sys.components) {
      if (c.id === excludeCompId || c.component.kind === "module") continue;
      for (const iface of c.contracts.interfaces ?? []) {
        for (const ep of iface.entries) {
          if (ep.method && ep.path) {
            register(c.id, c.component.name, ep.method, `${iface.base_path ?? ""}${ep.path}`, ep.id);
          }
        }
      }
    }
  }
  for (const ext of model.externals) {
    for (const iface of ext.contracts.interfaces ?? []) {
      for (const ep of iface.entries) {
        if (ep.method && ep.path) {
          register(ext.id, ext.external.name, ep.method, `${iface.base_path ?? ""}${ep.path}`, ep.id);
        }
      }
    }
  }
  return map;
}

export function buildTopicMessageMap(model: SpaceModel): Map<string, string> {
  const map = new Map<string, string>();
  for (const sys of model.systems) {
    for (const top of sys.topics) {
      for (const m of top.messages ?? []) {
        if (m.surface) {
          const ch = m.surface.replace(/^topic:/, "").toLowerCase();
          map.set(ch, m.id);
        }
        const slug = m.id.split("/").pop()?.toLowerCase();
        if (slug) map.set(slug, m.id);
      }
    }
  }
  return map;
}

export interface CallGraphLookup {
  readonly symbolsByFile: ReadonlyMap<string, readonly CallGraphSymbol[]>;
  readonly symbolsById: ReadonlyMap<string, CallGraphSymbol>;
  readonly wrappersBySymbol: ReadonlyMap<string, CallGraphEvidence["wrappers"][number]>;
  readonly edgesByFrom: ReadonlyMap<string, readonly CallGraphEvidence["edges"][number][]>;
}

export function buildCallGraphLookup(callGraph: CallGraphEvidence): CallGraphLookup {
  const symbolsByFile = new Map<string, CallGraphSymbol[]>();
  const symbolsById = new Map<string, CallGraphSymbol>();
  for (const symbol of callGraph.symbols) {
    symbolsById.set(symbol.id, symbol);
    if (symbol.kind !== "function" && symbol.kind !== "method" && symbol.kind !== "arrow") continue;
    const symbols = symbolsByFile.get(symbol.file) ?? [];
    symbols.push(symbol);
    symbolsByFile.set(symbol.file, symbols);
  }
  const edgesByFrom = new Map<string, CallGraphEvidence["edges"][number][]>();
  for (const edge of callGraph.edges) {
    const edges = edgesByFrom.get(edge.from_symbol) ?? [];
    edges.push(edge);
    edgesByFrom.set(edge.from_symbol, edges);
  }
  return {
    symbolsByFile,
    symbolsById,
    wrappersBySymbol: new Map(callGraph.wrappers.map((w) => [w.symbol_id, w])),
    edgesByFrom,
  };
}

export function findTriggerSymbol(
  callGraph: CallGraphEvidence,
  file?: string,
  lines?: readonly [number, number],
  symbolName?: string,
  lookup?: CallGraphLookup,
): CallGraphSymbol | undefined {
  if (!file) return undefined;
  const inFile = lookup?.symbolsByFile.get(file) ?? (lookup ? [] : callGraph.symbols.filter(
    (s) => s.file === file && (s.kind === "function" || s.kind === "method" || s.kind === "arrow"),
  ));

  const hasSymbolBody = (s: CallGraphSymbol): boolean => {
    const edges = lookup
      ? lookup.edgesByFrom.get(s.id)
      : callGraph.edges.filter((e) => e.from_symbol === s.id);
    return (edges?.length ?? 0) > 0 || (s.logic_tree?.length ?? 0) > 0;
  };

  const maybeResolveInterfaceImpl = (cand: CallGraphSymbol | undefined): CallGraphSymbol | undefined => {
    if (!cand) return undefined;
    // If the matched symbol is an abstract/interface method (no outgoing edges and no logic_tree),
    // resolve to its concrete `*Impl` / implementing-class method in the same call graph
    // (e.g. Spring `PricingController.calculate` -> `PricingControllerImpl.calculate`).
    if (hasSymbolBody(cand) || !cand.parent_class) return cand;
    const parent = cand.parent_class;
    const implCandidates = callGraph.symbols.filter(
      (s) =>
        s.id !== cand.id &&
        s.name === cand.name &&
        hasSymbolBody(s) &&
        Boolean(s.parent_class) &&
        (s.parent_class === `${parent}Impl` ||
          s.parent_class === `${parent}ControllerImpl` ||
          s.parent_class!.toLowerCase() === `${parent}impl`.toLowerCase() ||
          (parent.startsWith("I") && s.parent_class === parent.slice(1))),
    );
    if (implCandidates.length === 1) return implCandidates[0];
    if (implCandidates.length > 1) {
      const candDir = cand.file.includes("/") ? cand.file.slice(0, cand.file.lastIndexOf("/") + 1) : "";
      const sameSubtree = candDir ? implCandidates.filter((s) => s.file.startsWith(candDir)) : [];
      if (sameSubtree.length === 1) return sameSubtree[0];
    }
    return cand;
  };

  if (symbolName) {
    const exact = inFile.filter(s => s.name === symbolName || (s.parent_class && `${s.parent_class}.${s.name}` === symbolName));
    if (exact.length === 1) return maybeResolveInterfaceImpl(exact[0]);
    if (exact.length && lines) {
      const atLine = exact.find(s => s.lines[0] <= lines[0] && lines[0] <= s.lines[1]);
      if (atLine) return maybeResolveInterfaceImpl(atLine);
    }
    // Receiver-qualified handler reference (e.g. Go `h.removeCartLine`, TS `ctrl.update`): match leaf method name
    if (symbolName.includes(".")) {
      const leaf = symbolName.slice(symbolName.lastIndexOf(".") + 1);
      if (leaf) {
        const inFileLeaf = inFile.filter((s) => s.name === leaf);
        if (inFileLeaf.length === 1) return maybeResolveInterfaceImpl(inFileLeaf[0]);
        const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : "";
        const repoLeaf = callGraph.symbols.filter(
          (s) => (s.kind === "function" || s.kind === "method") && s.name === leaf,
        );
        if (repoLeaf.length === 1) return maybeResolveInterfaceImpl(repoLeaf[0]);
        const sameDirLeaf = dir ? repoLeaf.filter((s) => s.file.startsWith(dir)) : [];
        if (sameDirLeaf.length === 1) return maybeResolveInterfaceImpl(sameDirLeaf[0]);
      }
    }
    // Class-level job/consumer triggers expose a framework-defined entry method.
    const methods = inFile.filter(s => s.parent_class?.toLowerCase() === symbolName.toLowerCase());
    for (const entryName of ["execute", "executeasync", "consume", "consumeasync", "process", "processasync", "handle", "handleasync", "start", "run", "runasync"]) {
      const entries = methods.filter(s => s.name.toLowerCase() === entryName);
      if (entries.length === 1) return maybeResolveInterfaceImpl(entries[0]);
    }
    // Do NOT return undefined yet — fall through to line-based lookup for inline arrow handlers
    // (e.g. Hono `.openapi(updateRoute, async (c) => { ... })` where symbolName is the route config var).
  }
  if (inFile.length === 0) return undefined;
  if (lines) {
    // Prefer tightest enclosing function/method around the trigger line
    const containing = inFile
      .filter((s) => lines[0] >= s.lines[0] && lines[0] <= s.lines[1])
      .sort((a, b) => (a.lines[1] - a.lines[0]) - (b.lines[1] - b.lines[0]));
    if (containing[0]) return maybeResolveInterfaceImpl(containing[0]);
    // File-level screen/page citation (e.g. Next.js `page.tsx#L1`): resolve to the default export or sole exported component
    if (lines[0] === 1 && /\.(?:tsx|jsx|ts|js)$/i.test(file)) {
      const defSym = inFile.find((s) => s.name === "default");
      if (defSym) return defSym;
      const exported = inFile.filter((s) => s.exported);
      if (exported.length === 1) return exported[0];
      const pascalExported = exported.filter((s) => /^[A-Z]/.test(s.name));
      if (pascalExported.length === 1) return pascalExported[0];
    }
    // Or closest function starting right after an attribute/decorator line (e.g. C# [HttpGet] above method)
    if (!/\.(?:cs|java|kt|py)$/i.test(file)) return undefined;
    const nearby = inFile
      .filter((s) => s.lines[0] >= lines[0] && s.lines[0] <= lines[0] + 6)
      .sort((a, b) => a.lines[0] - b.lines[0]);
    if (nearby[0]) return maybeResolveInterfaceImpl(nearby[0]);
  }
  return undefined;
}

function makeCite(
  file: string,
  line: number,
  resolved: ResolvedComponentEvidence,
  compSlug: string,
): string {
  return `${resolved.home_repo ?? compSlug}:${file}#L${line}`;
}

function slugifyStep(raw: string, fallback = "step"): string {
  const s = raw
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return s.slice(0, 48) || fallback;
}

function nextUniqueId(base: string, used: Set<string>): string {
  const clean = slugifyStep(base);
  let candidate = clean;
  let i = 2;
  while (used.has(candidate)) {
    candidate = `${clean}-${i}`;
    i++;
  }
  used.add(candidate);
  return candidate;
}

function matchHttpTarget(
  target: string | undefined,
  targetEndpointsByRoute: ReadonlyMap<string, TargetEndpointMatch>,
): TargetEndpointMatch | undefined {
  if (!target) return undefined;
  const m = target.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY)\s+(\S+)$/i);
  if (!m) return undefined;
  const method = m[1]!.toUpperCase();
  const np = normalizeRoutePath(m[2]!);
  const stripped = np.replace(/^\/[^/]+(?=\/api\/)/, "");
  return (
    targetEndpointsByRoute.get(`${method} ${np}`) ??
    targetEndpointsByRoute.get(`${method} ${stripped}`) ??
    (method === "ANY"
      ? ["GET", "POST", "PUT", "PATCH", "DELETE"]
          .map((verb) => targetEndpointsByRoute.get(`${verb} ${np}`) ?? targetEndpointsByRoute.get(`${verb} ${stripped}`))
          .find(Boolean)
      : undefined)
  );
}

function matchStoreForCallee(
  sys: LoadedSystem,
  owner: string,
  callee: string | undefined,
  surfaceId?: string,
): { storeId: string; schemaId: string; tableName: string } | undefined {
  if (!callee) return undefined;
  // Current logic nodes encode concrete object names for Apex. Other extractors
  // report a callee, without proving which persistent record its receiver maps to.
  const mappedTable = surfaceId?.startsWith("table:") ? surfaceId.slice(6).toLowerCase() : undefined;
  const object = mappedTable ?? /^(?:SOQL:|DML:[^:]+:)([a-z][a-z0-9_]*)$/i.exec(callee)?.[1]?.toLowerCase();
  if (!object || object === "sobject") return undefined;
  const matches = sys.stores.filter(store => store.owner === owner).flatMap((store) =>
    (store.records ?? []).flatMap((record) => {
      const table = record.table ?? record.id.split("/").pop();
      return table?.toLowerCase() === object
        ? [{ storeId: store.id, schemaId: record.id, tableName: table }]
        : [];
    }),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function formatUnboundDataOpSay(target: string): { idBase: string; say: string } | null {
  if (target.startsWith("SOQL-describe:")) {
    const ref = target.slice("SOQL-describe:".length);
    return { idBase: `describe-${ref}`, say: `Read picklist/schema metadata for ${ref}` };
  }
  if (target.startsWith("SOQL:dynamic(")) {
    const expr = target.slice("SOQL:dynamic(".length).replace(/\)$/, "");
    return { idBase: "query-dynamic-sobject", say: `Query target sObject dynamically via ${expr} (dynamic SOQL)` };
  }
  if (target.startsWith("SOQL:")) {
    const obj = target.slice("SOQL:".length);
    return { idBase: `query-${obj}`, say: `Query ${obj} records (SOQL)` };
  }
  if (target.startsWith("DML:")) {
    const [, op = "write", obj = "sObject"] = target.split(":");
    const verb = op.charAt(0).toUpperCase() + op.slice(1);
    return { idBase: `${op}-${obj}`, say: `${verb} ${obj} records (DML:${op})` };
  }
  const cleanTarget = target.trim();
  if (!cleanTarget) return null;
  return { idBase: `call-${cleanTarget}`, say: `Call ${cleanTarget}` };
}

export interface SynthesizedHandlerResult {
  readonly steps: HandlerStep[];
  readonly failures: HandlerFailure[];
}

/**
 * Synthesizes ordered HandlerStep[] (including if/try/each/parallel/transaction/call/publish/read/write/return)
 * and HandlerFailure[] from call-graph.json starting at `triggerSymbolId`.
 */
export function synthesizeHandlerLogic(
  ctx: SynthesisContext,
  triggerSymbolId: string,
  sharedProcedureMap?: ReadonlyMap<string, { procSlug: string; procId: string; symName: string }>,
): SynthesizedHandlerResult {
  const symById = new Map(ctx.callGraph.symbols.map((s) => [s.id, s]));
  const usedStepIds = new Set<string>();
  const usedFailIds = new Set<string>();
  const failures: HandlerFailure[] = [];

  const convertNodes = (
    symId: string,
    nodes: readonly CallGraphLogicNode[],
    visited: Set<string>,
    depth: number,
  ): HandlerStep[] => {
    const sym = symById.get(symId);
    const file = sym?.file ?? "";
    const steps: HandlerStep[] = [];

    for (const node of nodes) {
      const cite = file ? makeCite(file, node.line, ctx.resolved, ctx.comp.slug) : undefined;

      if (node.kind === "http_call") {
        const matched = matchHttpTarget(node.target, ctx.targetEndpointsByRoute);
        if (matched) {
          const targetSlug = matched.componentId.replace(/^[a-z]+:/, "");
          steps.push({
            id: nextUniqueId(`call-${targetSlug}`, usedStepIds),
            say: `Call ${matched.label}`,
            call: matched.endpointId,
            ...(cite ? { cites: [cite] } : {}),
          });
        } else if (node.target) {
          const hint = node.target.trim();
          const slug = slugifyStep(hint);
          steps.push({
            id: nextUniqueId(`call-${slug}`, usedStepIds),
            say: `Call ${hint} (unmodeled target)`,
            unresolved_call: {
              target_hint: hint,
              gap_id: `gap-call-${slug}`,
            },
            ...(cite ? { cites: [cite] } : {}),
          });
        }
        continue;
      }

      if (node.kind === "publish") {
        const rawChan = (node.target ?? "").replace(/^topic:/, "").trim();
        const slugChan = slugifyStep(rawChan);
        const msgId =
          ctx.topicMessagesByChannel.get(rawChan.toLowerCase()) ??
          ctx.topicMessagesByChannel.get(slugChan);
        if (msgId) {
          steps.push({
            id: nextUniqueId(`publish-${slugChan}`, usedStepIds),
            say: `Publish ${rawChan || msgId}`,
            publish: msgId,
            ...(cite ? { cites: [cite] } : {}),
          });
        } else if (rawChan) {
          steps.push({
            id: nextUniqueId(`publish-${slugChan}`, usedStepIds),
            say: `Publish event to ${rawChan} (unmodeled topic)`,
            ...(cite ? { cites: [cite] } : {}),
          });
        }
        continue;
      }

      if (node.kind === "db_read" || node.kind === "db_write") {
        const st = matchStoreForCallee(ctx.sys, ctx.comp.id, node.target, node.surface_id);
        if (st) {
          if (node.kind === "db_read") {
            steps.push({
              id: nextUniqueId(`read-${st.tableName}`, usedStepIds),
              say: `Read ${st.tableName} (${node.target ?? "db"})`,
              read: st.schemaId,
              from: st.storeId,
              ...(cite ? { cites: [cite] } : {}),
            });
          } else {
            steps.push({
              id: nextUniqueId(`write-${st.tableName}`, usedStepIds),
              say: `Write ${st.tableName} (${node.target ?? "db"})`,
              write: st.schemaId,
              to: st.storeId,
              ...(cite ? { cites: [cite] } : {}),
            });
          }
        } else if (node.target) {
          const unbound = formatUnboundDataOpSay(node.target);
          if (unbound) {
            steps.push({
              id: nextUniqueId(unbound.idBase, usedStepIds),
              say: unbound.say,
              ...(cite ? { cites: [cite] } : {}),
            });
          }
        }
        continue;
      }

      if (node.kind === "call" && node.target) {
        // Shared procedure reference?
        const shared = sharedProcedureMap?.get(node.target);
        if (shared && node.target !== triggerSymbolId) {
          steps.push({
            id: nextUniqueId(`run-${shared.procSlug}`, usedStepIds),
            say: `Run ${shared.symName}`,
            run: shared.procId,
            ...(cite ? { cites: [cite] } : {}),
          });
          continue;
        }
        // Inline expand callee symbol (depth-bounded, cycle-safe)
        if (depth < 6 && !visited.has(node.target)) {
          const calleeSym = symById.get(node.target);
          const calleeLogic = ctx.callGraph.logic_by_symbol[node.target];
          // Note cross-class batch/job handoff (e.g. Schedulable -> Batchable.start)
          if (
            calleeSym?.parent_class &&
            calleeSym.parent_class !== sym?.parent_class &&
            calleeSym.name.toLowerCase() === "start"
          ) {
            steps.push({
              id: nextUniqueId(`dispatch-${calleeSym.parent_class}`, usedStepIds),
              say: `Execute batch job ${calleeSym.parent_class}`,
              ...(cite ? { cites: [cite] } : {}),
            });
          }
          if (calleeLogic && calleeLogic.length > 0) {
            const nextVisited = new Set(visited);
            nextVisited.add(node.target);
            const childSteps = convertNodes(node.target, calleeLogic, nextVisited, depth + 1);
            if (childSteps.length > 0) {
              steps.push(...childSteps);
            } else if (calleeSym && depth <= 2 && !isNoisyMethodName(calleeSym.name)) {
              steps.push({
                id: nextUniqueId(calleeSym.name, usedStepIds),
                say: formatCallStepLabel(calleeSym, node.target),
                ...(cite ? { cites: [cite] } : {}),
              });
            }
          } else if (calleeSym && depth <= 2 && !isNoisyMethodName(calleeSym.name)) {
            steps.push({
              id: nextUniqueId(calleeSym.name, usedStepIds),
              say: formatCallStepLabel(calleeSym, node.target),
              ...(cite ? { cites: [cite] } : {}),
            });
          } else if (!calleeSym && depth <= 2 && isMeaningfulExternalCall(node.target, sym)) {
            steps.push({
              id: nextUniqueId(node.target.split(".").pop() ?? "call", usedStepIds),
              say: formatCallStepLabel(undefined, node.target),
              ...(cite ? { cites: [cite] } : {}),
            });
          }
        }
        continue;
      }

      if (node.kind === "if") {
        const thenSteps = node.then ? convertNodes(symId, node.then, visited, depth) : [];
        const elseSteps = node.else ? convertNodes(symId, node.else, visited, depth) : [];
        if (thenSteps.length > 0) {
          steps.push({
            id: nextUniqueId(`if-${node.condition ?? "branch"}`, usedStepIds),
            if: node.condition ?? "condition",
            then: thenSteps,
            ...(elseSteps.length > 0 ? { else: elseSteps } : {}),
            ...(cite ? { cites: [cite] } : {}),
          });
        } else if (elseSteps.length > 0) {
          const cond = node.condition ?? "condition";
          steps.push({
            id: nextUniqueId(`if-not-${cond}`, usedStepIds),
            if: `!(${cond})`,
            then: elseSteps,
            ...(cite ? { cites: [cite] } : {}),
          });
        }
        continue;
      }

      if (node.kind === "try") {
        const trySteps = node.then ? convertNodes(symId, node.then, visited, depth) : [];
        const catchSteps = node.else ? convertNodes(symId, node.else, visited, depth) : [];
        const finSteps = node.finally ? convertNodes(symId, node.finally, visited, depth) : [];
        if (trySteps.length > 0) {
          steps.push({
            id: nextUniqueId("try-block", usedStepIds),
            try: trySteps,
            ...(catchSteps.length > 0 ? { catch: catchSteps } : {}),
            ...(finSteps.length > 0 ? { finally: finSteps } : {}),
            ...(cite ? { cites: [cite] } : {}),
          });
        } else if (finSteps.length > 0) {
          steps.push(...finSteps);
        }
        continue;
      }

      if (node.kind === "each") {
        const bodySteps = node.then ? convertNodes(symId, node.then, visited, depth) : [];
        if (bodySteps.length > 0) {
          steps.push({
            id: nextUniqueId(`each-${node.condition ?? "item"}`, usedStepIds),
            each: node.condition ?? "items",
            steps: bodySteps,
            ...(cite ? { cites: [cite] } : {}),
          });
        }
        continue;
      }

      if (node.kind === "parallel" && node.lanes) {
        const lanes = node.lanes
          .map((lane, idx) => ({
            lane: `lane-${idx + 1}`,
            steps: convertNodes(symId, lane, visited, depth),
          }))
          .filter((l) => l.steps.length > 0);
        if (lanes.length > 0) {
          steps.push({
            id: nextUniqueId("parallel", usedStepIds),
            parallel: lanes,
            ...(cite ? { cites: [cite] } : {}),
          });
        }
        continue;
      }

      if (node.kind === "transaction") {
        const txSteps = node.then ? convertNodes(symId, node.then, visited, depth) : [];
        if (txSteps.length > 0) {
          steps.push({
            id: nextUniqueId("transaction", usedStepIds),
            transaction: true,
            steps: txSteps,
            ...(cite ? { cites: [cite] } : {}),
          });
        }
        continue;
      }

      if (node.kind === "throw") {
        const errText = (node.condition ?? "Error thrown").trim();
        failures.push({
          id: nextUniqueId(`err-${errText}`, usedFailIds),
          when: errText,
          ...(cite ? { cites: [cite] } : {}),
        });
        steps.push({
          id: nextUniqueId(`throw-${errText.slice(0, 32)}`, usedStepIds),
          say: `Throw ${errText}`,
          ...(cite ? { cites: [cite] } : {}),
        });
        continue;
      }

      if (node.kind === "return" && node.target) {
        const code = Number(node.target);
        if (!Number.isNaN(code) && code >= 400) {
          failures.push({
            id: nextUniqueId(`http-${code}`, usedFailIds),
            when: `Returns HTTP ${code}`,
            return: code,
            ...(cite ? { cites: [cite] } : {}),
          });
          steps.push({
            id: nextUniqueId(`return-${code}`, usedStepIds),
            return: code,
            ...(cite ? { cites: [cite] } : {}),
          });
        } else if (!Number.isNaN(code)) {
          steps.push({
            id: nextUniqueId(`return-${code}`, usedStepIds),
            return: code,
            ...(cite ? { cites: [cite] } : {}),
          });
        }
      }
    }

    return steps;
  };

  const triggerSym = symById.get(triggerSymbolId);
  const steps: HandlerStep[] = [];
  // For Batchable jobs whose entry symbol is `execute`, also include sibling `start` method logic first
  if (triggerSym?.parent_class && triggerSym.name.toLowerCase() === "execute") {
    const siblingStart = ctx.callGraph.symbols.find(
      (s) =>
        s.file === triggerSym.file &&
        s.parent_class === triggerSym.parent_class &&
        s.name.toLowerCase() === "start",
    );
    if (siblingStart) {
      const startNodes = ctx.callGraph.logic_by_symbol[siblingStart.id] ?? [];
      if (startNodes.length > 0) {
        steps.push(...convertNodes(siblingStart.id, startNodes, new Set([siblingStart.id, triggerSymbolId]), 0));
      }
    }
  }
  const rootNodes = ctx.callGraph.logic_by_symbol[triggerSymbolId] ?? [];
  steps.push(...convertNodes(triggerSymbolId, rootNodes, new Set([triggerSymbolId]), 0));
  return { steps, failures };
}

/**
 * Identifies internal helper/service symbols called by >= 2 triggers in the same component
 * that contain real effects, so they can be emitted once as shared `procedures:`.
 */
export function identifySharedProcedures(
  ctx: SynthesisContext,
  triggerSymbolIds: readonly string[],
  existingProcSlugs: Set<string>,
): {
  readonly procedures: ProcedureDef[];
  readonly sharedMap: Map<string, { procSlug: string; procId: string; symName: string }>;
} {
  const symById = new Map(ctx.callGraph.symbols.map((s) => [s.id, s]));
  const triggerSet = new Set(triggerSymbolIds);
  const callersPerCallee = new Map<string, Set<string>>();

  const collectDirectCallees = (rootTrigger: string, symId: string, visited: Set<string>, depth: number) => {
    if (depth > 4) return;
    const nodes = ctx.callGraph.logic_by_symbol[symId] ?? [];
    const walk = (arr: readonly CallGraphLogicNode[]) => {
      for (const n of arr) {
        if (n.kind === "call" && n.target && !triggerSet.has(n.target)) {
          const set = callersPerCallee.get(n.target) ?? new Set<string>();
          set.add(rootTrigger);
          callersPerCallee.set(n.target, set);
          if (!visited.has(n.target)) {
            const next = new Set(visited);
            next.add(n.target);
            collectDirectCallees(rootTrigger, n.target, next, depth + 1);
          }
        }
        if (n.then) walk(n.then);
        if (n.else) walk(n.else);
        if (n.finally) walk(n.finally);
        if (n.lanes) for (const l of n.lanes) walk(l);
      }
    };
    walk(nodes);
  };

  for (const tid of triggerSymbolIds) {
    collectDirectCallees(tid, tid, new Set([tid]), 0);
  }

  const procedures: ProcedureDef[] = [];
  const sharedMap = new Map<string, { procSlug: string; procId: string; symName: string }>();

  for (const [calleeId, callers] of callersPerCallee.entries()) {
    if (callers.size < 2) continue;
    const sym = symById.get(calleeId);
    if (!sym) continue;
    const synth = synthesizeHandlerLogic(ctx, calleeId);
    if (synth.steps.length === 0) continue;

    const baseSlug = slugifyStep(sym.parent_class ? `${sym.parent_class}-${sym.name}` : sym.name, "proc");
    let procSlug = baseSlug;
    let i = 2;
    while (existingProcSlugs.has(procSlug)) {
      procSlug = `${baseSlug}-${i}`;
      i++;
    }
    existingProcSlugs.add(procSlug);

    const procId = `procedure:${ctx.comp.slug}/${procSlug}`;
    sharedMap.set(calleeId, { procSlug, procId, symName: sym.parent_class ? `${sym.parent_class}.${sym.name}` : sym.name });
    procedures.push({
      id: procSlug,
      summary: `Shared logic from ${sym.parent_class ? `${sym.parent_class}.${sym.name}` : sym.name}.`,
      cites: [makeCite(sym.file, sym.lines[0], ctx.resolved, ctx.comp.slug)],
      steps: synth.steps,
      ...(synth.failures.length > 0 ? { failures: synth.failures } : {}),
    });
  }

  return { procedures, sharedMap };
}

// ── Structural Reachability Verification (for `workspace check`) ────────────

export interface ReachabilityReport {
  readonly reachableSymbols: ReadonlySet<string>;
  readonly reachableFiles: ReadonlySet<string>;
  /** Normalized `METHOD /path` HTTP calls reachable from the trigger */
  readonly reachableHttpKeys: ReadonlySet<string>;
  /** Whether any dynamic/unresolved HTTP call is reachable (suppresses false-positive unreachable warnings) */
  readonly hasDynamicHttpCall: boolean;
  /** Lowercased topic channels reachable from the trigger */
  readonly reachablePublishChannels: ReadonlySet<string>;
}

export function computeTriggerReachability(
  callGraph: CallGraphEvidence,
  triggerSymbolId: string,
  maxDepth = 8,
  lookup: CallGraphLookup = buildCallGraphLookup(callGraph),
): ReachabilityReport {
  const reachableSymbols = new Set<string>();
  const reachableFiles = new Set<string>();
  const reachableHttpKeys = new Set<string>();
  const reachablePublishChannels = new Set<string>();
  let hasDynamicHttpCall = false;

  const queue: Array<{ id: string; depth: number }> = [{ id: triggerSymbolId, depth: 0 }];
  while (queue.length > 0) {
    const { id, depth } = queue.shift()!;
    if (reachableSymbols.has(id) || depth > maxDepth) continue;
    reachableSymbols.add(id);

    const sym = lookup.symbolsById.get(id);
    if (sym) reachableFiles.add(sym.file);

    const visitLogic = (nodes: readonly CallGraphLogicNode[]) => {
      for (const n of nodes) {
        if (n.kind === "http_call") {
          const m = n.target?.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY)\s+(\S+)$/i);
          if (m && (m[2]!.startsWith("/") || /^https?:\/\//i.test(m[2]!))) {
            const method = m[1]!.toUpperCase();
            const np = normalizeRoutePath(m[2]!);
            reachableHttpKeys.add(`${method} ${np}`);
            const stripped = np.replace(/^\/[^/]+(?=\/api\/)/, "");
            if (stripped !== np) reachableHttpKeys.add(`${method} ${stripped}`);
            const withoutBaseVar = np.replace(/^\/(?::[^/]+|\{[^}]+\})(?=\/)/, "");
            if (withoutBaseVar !== np) reachableHttpKeys.add(`${method} ${withoutBaseVar}`);
          } else {
            hasDynamicHttpCall = true;
          }
        } else if (n.kind === "publish" && n.target) {
          const raw = n.target.replace(/^topic:/, "").trim().toLowerCase();
          if (raw) {
            reachablePublishChannels.add(raw);
            reachablePublishChannels.add(slugifyStep(raw));
          }
        } else if (n.kind === "call" && n.target && !reachableSymbols.has(n.target)) {
          queue.push({ id: n.target, depth: depth + 1 });
        }
        if (n.then) visitLogic(n.then);
        if (n.else) visitLogic(n.else);
        if (n.finally) visitLogic(n.finally);
        if (n.lanes) for (const l of n.lanes) visitLogic(l);
      }
    };

    const logic = callGraph.logic_by_symbol[id];
    if (logic) visitLogic(logic);

    for (const e of lookup.edgesByFrom.get(id) ?? []) {
      if (!e.to_symbol || reachableSymbols.has(e.to_symbol)) continue;
      const wrapper = lookup.wrappersBySymbol.get(e.to_symbol);
      // If this edge calls an HTTP wrapper with a concrete literal URL, its resolved
      // http_call is already propagated onto the caller; don't walk into the wrapper's
      // generic dynamic fetch(base + path) body.
      if (wrapper && e.arg_literals?.[wrapper.url_param_index]) continue;
      queue.push({ id: e.to_symbol, depth: depth + 1 });
    }
  }

  return {
    reachableSymbols,
    reachableFiles,
    reachableHttpKeys,
    hasDynamicHttpCall,
    reachablePublishChannels,
  };
}
