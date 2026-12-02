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

export function findTriggerSymbol(
  callGraph: CallGraphEvidence,
  file?: string,
  lines?: readonly [number, number],
  symbolName?: string,
): CallGraphSymbol | undefined {
  if (!file) return undefined;
  const inFile = callGraph.symbols.filter(
    (s) => s.file === file && (s.kind === "function" || s.kind === "method" || s.kind === "arrow"),
  );
  if (inFile.length === 0) return undefined;

  if (symbolName) {
    const exact = inFile.find((s) => s.name === symbolName || `${s.parent_class}.${s.name}` === symbolName);
    if (exact) return exact;
    // Class-level job triggers (e.g. Apex Schedulable / Database.Batchable / Queueable)
    const classMethods = inFile.filter(
      (s) => s.parent_class && s.parent_class.toLowerCase() === symbolName.toLowerCase(),
    );
    if (classMethods.length > 0) {
      const entry =
        classMethods.find((s) => s.name.toLowerCase() === "execute") ??
        classMethods.find((s) => s.name.toLowerCase() === "start") ??
        classMethods[0];
      if (entry) return entry;
    }
  }
  if (lines) {
    // Prefer tightest enclosing function/method around the trigger line
    const containing = inFile
      .filter((s) => lines[0] >= s.lines[0] && lines[0] <= s.lines[1])
      .sort((a, b) => (a.lines[1] - a.lines[0]) - (b.lines[1] - b.lines[0]));
    if (containing[0]) return containing[0];
    // Or closest function starting right after an attribute/decorator line (e.g. C# [HttpGet] above method)
    const nearby = inFile
      .filter((s) => s.lines[0] >= lines[0] && s.lines[0] <= lines[0] + 6)
      .sort((a, b) => a.lines[0] - b.lines[0]);
    if (nearby[0]) return nearby[0];
  }
  return undefined;
}

function makeCite(
  file: string,
  line: number,
  resolved: ResolvedComponentEvidence,
  compSlug: string,
): string {
  const repoPrefix = resolved.home_repo ?? compSlug;
  let rel = file;
  const stripPrefix =
    resolved.package_root?.path && resolved.package_root.path !== "."
      ? resolved.package_root.path
      : resolved.repo_subpath;
  if (stripPrefix && rel.startsWith(`${stripPrefix}/`)) {
    rel = rel.slice(stripPrefix.length + 1);
  }
  return `${repoPrefix}:${rel}#L${line}`;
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
  callee: string | undefined,
): { storeId: string; schemaId: string; tableName: string } | undefined {
  if (!callee) return undefined;
  const isApexDataOp = /^(?:SOQL(?:-describe)?:|DML:)/i.test(callee);
  // Extract the concrete object name from `SOQL:Lead`, `SOQL-describe:Obj.Field`, `DML:update:Lead`
  let searchToken = callee.toLowerCase();
  if (isApexDataOp) {
    const parts = callee.split(":");
    const rawObj = (parts[parts.length - 1] ?? "").split(".")[0] ?? "";
    if (!rawObj || rawObj.startsWith("dynamic(") || rawObj.toLowerCase() === "sobject") {
      return undefined;
    }
    searchToken = rawObj.toLowerCase();
  }
  for (const st of sys.stores) {
    for (const rec of st.records ?? []) {
      const tbl = (rec.table ?? rec.id.split("/").pop() ?? "").toLowerCase();
      if (!tbl) continue;
      const singular = tbl.endsWith("s") ? tbl.slice(0, -1) : tbl;
      if (searchToken.includes(tbl) || (singular.length >= 3 && searchToken.includes(singular))) {
        return { storeId: st.id, schemaId: rec.id, tableName: tbl };
      }
    }
  }
  // Never misattribute explicit Apex SOQL/DML object names to an unrelated default store
  if (isApexDataOp) return undefined;
  // Fallback to first owned database record if any
  const firstStore = sys.stores[0];
  const firstRec = firstStore?.records?.[0];
  if (firstStore && firstRec) {
    return { storeId: firstStore.id, schemaId: firstRec.id, tableName: firstRec.table ?? firstRec.id.split("/").pop() ?? "records" };
  }
  return undefined;
}

function formatUnboundDataOpSay(kind: "db_read" | "db_write", target: string): { idBase: string; say: string } | null {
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
  if (kind === "db_read") {
    return { idBase: `read-${cleanTarget}`, say: `Query data via ${cleanTarget}` };
  }
  return { idBase: `write-${cleanTarget}`, say: `Persist data via ${cleanTarget}` };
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
        const st = matchStoreForCallee(ctx.sys, node.target);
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
          const unbound = formatUnboundDataOpSay(node.kind, node.target);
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
            steps.push(...convertNodes(node.target, calleeLogic, nextVisited, depth + 1));
          }
        }
        continue;
      }

      if (node.kind === "if") {
        const thenSteps = node.then ? convertNodes(symId, node.then, visited, depth) : [];
        const elseSteps = node.else ? convertNodes(symId, node.else, visited, depth) : [];
        if (thenSteps.length > 0 || elseSteps.length > 0) {
          steps.push({
            id: nextUniqueId(`if-${node.condition ?? "branch"}`, usedStepIds),
            if: node.condition ?? "condition",
            ...(thenSteps.length > 0 ? { then: thenSteps } : {}),
            ...(elseSteps.length > 0 ? { else: elseSteps } : {}),
            ...(cite ? { cites: [cite] } : {}),
          });
        }
        continue;
      }

      if (node.kind === "try") {
        const trySteps = node.then ? convertNodes(symId, node.then, visited, depth) : [];
        const catchSteps = node.else ? convertNodes(symId, node.else, visited, depth) : [];
        const finSteps = node.finally ? convertNodes(symId, node.finally, visited, depth) : [];
        if (trySteps.length > 0 || catchSteps.length > 0 || finSteps.length > 0) {
          steps.push({
            id: nextUniqueId("try-block", usedStepIds),
            try: trySteps,
            ...(catchSteps.length > 0 ? { catch: catchSteps } : {}),
            ...(finSteps.length > 0 ? { finally: finSteps } : {}),
            ...(cite ? { cites: [cite] } : {}),
          });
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
        failures.push({
          id: nextUniqueId(`err-${node.condition ?? "throw"}`, usedFailIds),
          when: node.condition ?? "Error thrown",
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
): ReachabilityReport {
  const symById = new Map(callGraph.symbols.map((s) => [s.id, s]));
  const wrapperBySymbol = new Map(callGraph.wrappers.map((w) => [w.symbol_id, w]));
  const edgesByFrom = new Map<string, typeof callGraph.edges[number][]>();
  for (const e of callGraph.edges) {
    const arr = edgesByFrom.get(e.from_symbol) ?? [];
    arr.push(e);
    edgesByFrom.set(e.from_symbol, arr);
  }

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

    const sym = symById.get(id);
    if (sym) reachableFiles.add(sym.file);

    const visitLogic = (nodes: readonly CallGraphLogicNode[]) => {
      for (const n of nodes) {
        if (n.kind === "http_call") {
          const m = n.target?.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY)\s+(\S+)$/i);
          if (m) {
            const method = m[1]!.toUpperCase();
            const np = normalizeRoutePath(m[2]!);
            reachableHttpKeys.add(`${method} ${np}`);
            const stripped = np.replace(/^\/[^/]+(?=\/api\/)/, "");
            if (stripped !== np) reachableHttpKeys.add(`${method} ${stripped}`);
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

    for (const e of edgesByFrom.get(id) ?? []) {
      if (!e.to_symbol || reachableSymbols.has(e.to_symbol)) continue;
      const wrapper = wrapperBySymbol.get(e.to_symbol);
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
