import type {
  HandlerDef,
  HandlerStep,
  InterfaceDef,
  LoadedComponent,
  ScannedSurface,
  SchemaDef,
  SpacePayload,
} from "../../../types";
import { buildRichEndpoints, type RichEndpointSpec } from "../ApiReferenceView";

export type EntrypointKind = "graphql" | "http" | "websocket" | "subscription" | "job" | "screen" | "interaction" | "procedure";

export interface ResolvedTarget {
  readonly id: string;
  readonly owner: string;
  readonly ownerEntityId?: string;
  readonly label: string;
  readonly kind: "call" | "read" | "write" | "publish" | "procedure" | "other";
}

export interface TouchSummary {
  readonly owner: string;
  readonly targetId: string;
  readonly kind: "call" | "data" | "event";
  readonly count: number;
  readonly reads?: number;
  readonly writes?: number;
}

export interface SideEffectsSummary {
  readonly calls: readonly string[];
  readonly reads: readonly { readonly schema: string; readonly store?: string }[];
  readonly writes: readonly { readonly schema: string; readonly store?: string }[];
  readonly publishes: readonly string[];
  readonly runs: readonly string[];
  readonly returnStatuses: readonly string[];
}

export interface EntrypointItem {
  readonly key: string;
  readonly triggerId: string;
  readonly kind: EntrypointKind;
  readonly verb: string; // GET, POST, PUT, PATCH, DELETE, WS, SUB, JOB, UI, PROC
  readonly pathOrName: string; // e.g. /meetings/{id}/speaker-labels
  readonly signature: string; // e.g. POST /meetings/{id}/speaker-labels
  readonly title: string;
  readonly summary?: string;
  readonly group: string;
  readonly section: "graphql" | "realtime" | "events" | "jobs" | "screens" | "http" | "procedures";
  readonly triageDisposition?: string;
  readonly diffKind?: "added" | "modified" | "removed";
  readonly richEndpoint?: RichEndpointSpec;
  readonly handler?: HandlerDef;
  readonly isProcedure?: boolean;
  readonly calledBy: readonly { readonly handlerId: string; readonly label: string }[];
  readonly effects: SideEffectsSummary;
  readonly touches: readonly TouchSummary[];
  readonly schedule?: string;
  readonly consumerGroup?: string;
  readonly topicMessage?: string;
  readonly screenRoute?: string;
}

export interface UnifiedEntrypointsResult {
  readonly items: readonly EntrypointItem[];
  readonly proceduresById: ReadonlyMap<string, HandlerDef>;
  readonly resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget;
  readonly triggerCount: number;
  readonly modeledTriggerCount: number;
  readonly triagedCount: number;
}

export function verbClass(verb: string, kind: EntrypointKind): string {
  if (kind === "websocket") return "verb-ws";
  if (kind === "subscription") return "verb-sub";
  if (kind === "job") return "verb-job";
  if (kind === "screen" || kind === "interaction") return "verb-screen";
  if (kind === "procedure") return "verb-proc";
  switch (verb.toUpperCase()) {
    case "QUERY":
    case "GQL_QUERY":
      return "verb-gql-query";
    case "MUT":
    case "MUTATION":
    case "GQL_MUTATION":
      return "verb-gql-mutation";
    case "SUB":
      return "verb-sub";
    case "GET":
      return "verb-get";
    case "POST":
      return "verb-post";
    case "PUT":
      return "verb-put";
    case "PATCH":
      return "verb-patch";
    case "DELETE":
      return "verb-delete";
    default:
      return "verb-ws";
  }
}

function normalizePath(p: string): string {
  return p.replace(/\/+$/, "").replace(/\{[^}]+\}/g, "{}").replace(/:[a-zA-Z0-9_]+/g, "{}").toLowerCase() || "/";
}

function resolveEndpointDiffKind(
  diffByEntity: ReadonlyMap<string, "added" | "modified" | "removed"> | undefined,
  opts: {
    epId: string;
    handlerId?: string;
    surfaceId?: string;
    verb: string;
    pathOrName: string;
    hasFieldDiff?: boolean;
  },
): "added" | "modified" | "removed" | undefined {
  if (!diffByEntity || diffByEntity.size === 0) return undefined;
  const verbUp = opts.verb.toUpperCase();
  const direct =
    diffByEntity.get(opts.epId) ??
    (opts.handlerId ? diffByEntity.get(opts.handlerId) : undefined) ??
    (opts.surfaceId ? diffByEntity.get(opts.surfaceId) : undefined) ??
    diffByEntity.get(`${verbUp} ${opts.pathOrName}`);
  if (direct) return direct;

  const targetNormPath = normalizePath(opts.pathOrName);
  const isRpcVerb = verbUp === "RPC" || verbUp === "GRPC";
  for (const [k, kind] of diffByEntity.entries()) {
    const spaceIdx = k.indexOf(" ");
    if (spaceIdx <= 0) continue;
    const kVerb = k.slice(0, spaceIdx).trim().toUpperCase();
    const kPath = k.slice(spaceIdx + 1).trim();
    if (!kPath) continue;
    const verbMatches = kVerb === verbUp || (isRpcVerb && (kVerb === "RPC" || kVerb === "GRPC"));
    if (verbMatches && normalizePath(kPath) === targetNormPath) {
      return kind;
    }
  }

  return opts.hasFieldDiff ? "modified" : undefined;
}

function deriveGroup(rawPath: string | undefined, fallback: string): string {
  if (!rawPath) return fallback;
  const segs = rawPath
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^v\d+$/i.test(s) && s !== "api");
  const first = segs[0]?.replace(/^\{|\}$/g, "").toLowerCase();
  return first || fallback;
}

function sanitizeEndpointDisplay(
  rawVerb: string,
  rawPath: string,
  rawGroup: string,
): { verb: string; path: string; group: string } {
  let verb = rawVerb.toUpperCase();
  let path = rawPath.trim();
  let group = rawGroup;

  if (/^endpoint:/i.test(path)) {
    let slug = path.replace(/^endpoint:[^/]+\//i, "").replace(/^endpoint:/i, "");
    slug = slug.replace(/^op-route-/i, "").replace(/^route-/i, "");
    const methodMatch = slug.match(/^(get|post|put|patch|delete|head|options|any|grpc|rpc)[-_](.+)$/i);
    if (methodMatch) {
      const m = methodMatch[1]!.toUpperCase();
      const rest = methodMatch[2]!;
      if (m === "GRPC" || m === "RPC") {
        verb = m;
        const parts = rest.split(/[-_]+/).filter(Boolean);
        path = parts.length >= 2 ? `/${parts[0]}/${parts.slice(1).join("-")}` : `/${rest}`;
      } else {
        if (m !== "ANY" && (verb === "RPC" || verb === "ANY")) verb = m;
        path = `/${rest.replace(/[-_]+/g, "/")}`;
      }
    } else {
      path = `/${slug.replace(/[-_]+/g, "/")}`;
    }
  } else if (/^op-route-/i.test(path.replace(/^\//, ""))) {
    const slug = path.replace(/^\/?op-route-/i, "");
    const methodMatch = slug.match(/^(get|post|put|patch|delete|head|options|any|grpc|rpc)[-_](.+)$/i);
    if (methodMatch) {
      const m = methodMatch[1]!.toUpperCase();
      const rest = methodMatch[2]!;
      if (m === "GRPC" || m === "RPC") {
        verb = m;
        const parts = rest.split(/[-_]+/).filter(Boolean);
        path = parts.length >= 2 ? `/${parts[0]}/${parts.slice(1).join("-")}` : `/${rest}`;
      } else {
        if (m !== "ANY" && (verb === "RPC" || verb === "ANY")) verb = m;
        path = `/${rest.replace(/[-_]+/g, "/")}`;
      }
    } else {
      path = `/${slug.replace(/[-_]+/g, "/")}`;
    }
  }

  if (/endpoint:/i.test(group) || /op-route-/i.test(group)) {
    group = deriveGroup(path, "endpoints");
  }

  return { verb, path, group };
}

const EMPTY_EFFECTS: SideEffectsSummary = {
  calls: [],
  reads: [],
  writes: [],
  publishes: [],
  runs: [],
  returnStatuses: [],
};

export function collectTransitiveEffects(
  steps: readonly HandlerStep[],
  proceduresById: ReadonlyMap<string, HandlerDef>,
  failures?: readonly { readonly return?: string | number }[],
): SideEffectsSummary {
  const calls = new Set<string>();
  const reads = new Map<string, { schema: string; store?: string }>();
  const writes = new Map<string, { schema: string; store?: string }>();
  const publishes = new Set<string>();
  const runs = new Set<string>();
  const returnStatuses = new Set<string>();
  const seenProcs = new Set<string>();

  for (const f of failures ?? []) {
    if (f.return !== undefined) returnStatuses.add(String(f.return));
  }

  const walk = (list: readonly HandlerStep[]) => {
    for (const s of list) {
      if (s.call) calls.add(s.call);
      if (s.read) reads.set(`${s.read}|${s.from ?? ""}`, { schema: s.read, store: s.from });
      if (s.write) writes.set(`${s.write}|${s.to ?? ""}`, { schema: s.write, store: s.to });
      if (s.publish) publishes.add(s.publish);
      if (s.return !== undefined) returnStatuses.add(String(s.return));
      if (s.run) {
        runs.add(s.run);
        if (!seenProcs.has(s.run)) {
          seenProcs.add(s.run);
          const proc = proceduresById.get(s.run);
          if (proc) walk(proc.steps);
        }
      }
      if (s.then) walk(s.then);
      if (s.else) walk(s.else);
      if (s.steps) walk(s.steps);
      if (s.try) walk(s.try);
      if (s.catch) walk(s.catch);
      if (s.finally) walk(s.finally);
      if (s.retry?.exhausted) walk(s.retry.exhausted);
      if (s.parallel) {
        for (const lane of s.parallel) walk(lane.steps);
      }
    }
  };
  walk(steps);

  return {
    calls: [...calls],
    reads: [...reads.values()],
    writes: [...writes.values()],
    publishes: [...publishes],
    runs: [...runs],
    returnStatuses: [...returnStatuses],
  };
}

function buildTouches(
  effects: SideEffectsSummary,
  resolveTarget: (id: string, kind: ResolvedTarget["kind"]) => ResolvedTarget,
): TouchSummary[] {
  const map = new Map<string, { owner: string; targetId: string; kind: TouchSummary["kind"]; count: number; reads: number; writes: number }>();

  const bump = (owner: string, targetId: string, kind: TouchSummary["kind"], rw?: "r" | "w") => {
    const key = `${kind}:${owner}`;
    const cur = map.get(key);
    if (cur) {
      cur.count += 1;
      if (rw === "r") cur.reads += 1;
      if (rw === "w") cur.writes += 1;
    } else {
      map.set(key, {
        owner,
        targetId,
        kind,
        count: 1,
        reads: rw === "r" ? 1 : 0,
        writes: rw === "w" ? 1 : 0,
      });
    }
  };

  for (const c of effects.calls) {
    const r = resolveTarget(c, "call");
    bump(r.owner, r.ownerEntityId ?? c, "call");
  }
  for (const r of effects.reads) {
    const owner = (r.store ?? r.schema).replace(/^(store|schema):/, "").split("/")[0]!;
    bump(owner, r.store ?? r.schema, "data", "r");
  }
  for (const w of effects.writes) {
    const owner = (w.store ?? w.schema).replace(/^(store|schema):/, "").split("/")[0]!;
    bump(owner, w.store ?? w.schema, "data", "w");
  }
  for (const p of effects.publishes) {
    const r = resolveTarget(p, "publish");
    bump(r.owner, r.ownerEntityId ?? p, "event");
  }

  return [...map.values()].map((t) => ({
    owner: t.owner,
    targetId: t.targetId,
    kind: t.kind,
    count: t.count,
    ...(t.kind === "data" ? { reads: t.reads, writes: t.writes } : {}),
  }));
}

export function createTargetResolver(space?: SpacePayload) {
  const epLookup = new Map<string, { owner: string; ownerEntityId: string; label: string }>();
  const msgLookup = new Map<string, { owner: string; ownerEntityId: string; label: string }>();

  if (space) {
    for (const sys of space.systems) {
      for (const c of sys.components) {
        for (const iface of c.contracts.interfaces ?? []) {
          for (const ep of iface.entries) {
            const fullPath = ep.path ? `${iface.base_path ?? ""}${ep.path}` : ep.id;
            const isWs = iface.kind === "websocket";
            const verb = isWs ? "WS" : ep.method?.toUpperCase();
            const label = verb && ep.path ? `${verb} ${fullPath}` : ep.id.split("/").pop() ?? ep.id;
            epLookup.set(ep.id, { owner: c.slug, ownerEntityId: c.id, label });
          }
        }
      }
      for (const top of sys.topics) {
        for (const m of top.messages ?? []) {
          msgLookup.set(m.id, {
            owner: top.id.replace(/^topic:/, ""),
            ownerEntityId: top.id,
            label: m.id.split("/").pop() ?? m.id,
          });
        }
      }
    }
    for (const ext of space.externals) {
      for (const iface of ext.contracts.interfaces ?? []) {
        for (const ep of iface.entries) {
          const label = ep.method && ep.path ? `${ep.method.toUpperCase()} ${ep.path}` : ep.id.split("/").pop() ?? ep.id;
          epLookup.set(ep.id, { owner: ext.external.name, ownerEntityId: ext.id, label });
        }
      }
    }
  }

  return (id: string, kind: ResolvedTarget["kind"]): ResolvedTarget => {
    if (kind === "call") {
      const hit = epLookup.get(id);
      if (hit) return { id, owner: hit.owner, ownerEntityId: hit.ownerEntityId, label: hit.label, kind };
    }
    if (kind === "publish") {
      const hit = msgLookup.get(id);
      if (hit) return { id, owner: hit.owner, ownerEntityId: hit.ownerEntityId, label: hit.label, kind };
    }
    const clean = id.replace(/^(endpoint|schema|store|message|topic|procedure|handler):/, "");
    const parts = clean.split("/");
    const owner = parts.length > 1 ? parts[0]! : clean;
    const label = parts.length > 1 ? parts.slice(1).join("/") : clean;
    return { id, owner, label, kind };
  };
}

export function buildUnifiedEntrypoints(
  comp: LoadedComponent,
  space: SpacePayload | undefined,
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">,
): UnifiedEntrypointsResult {
  const resolveTarget = createTargetResolver(space);
  const proceduresById = new Map<string, HandlerDef>();
  for (const p of comp.handlers.procedures ?? []) proceduresById.set(p.id, p);

  // Build reverse lookup: procedureId -> handlers calling it via `run:`
  const callersByProc = new Map<string, Array<{ handlerId: string; label: string }>>();
  for (const h of comp.handlers.handlers) {
    const fx = collectTransitiveEffects(h.steps, new Map());
    for (const pid of fx.runs) {
      const arr = callersByProc.get(pid) ?? [];
      arr.push({ handlerId: h.id, label: h.id.replace(/^handler:[^/]+\//, "") });
      callersByProc.set(pid, arr);
    }
  }

  const handlerByOn = new Map<string, HandlerDef>();
  for (const h of comp.handlers.handlers) {
    if (h.on) handlerByOn.set(h.on, h);
  }
  const matchedHandlerIds = new Set<string>();

  const matchedSurfaces: readonly ScannedSurface[] = space?.component_code_info?.[comp.id]?.matched_surfaces ?? [];
  const richEndpoints = buildRichEndpoints(
    comp.contracts.interfaces ?? [],
    comp.contracts.schemas ?? [],
    matchedSurfaces,
    comp.component.triage ?? [],
    diffByEntity,
  );

  // Map WebSocket endpoint IDs so we identify them cleanly
  const wsEndpointIds = new Set<string>();
  const epRouteToId = new Map<string, string>();
  for (const iface of comp.contracts.interfaces ?? []) {
    for (const ep of iface.entries) {
      if (iface.kind === "websocket") wsEndpointIds.add(ep.id);
      if (ep.method && ep.path) {
        const fullPath = `${iface.base_path ?? ""}${ep.path}`;
        epRouteToId.set(`${ep.method.toUpperCase()} ${normalizePath(fullPath)}`, ep.id);
      }
    }
  }

  const items: EntrypointItem[] = [];

  // Build scanned surface lookup by normalized method+path so scanned routes match surface_id diffs
  const scannedSurfaceIdByRoute = new Map<string, string>();
  for (const s of matchedSurfaces) {
    if (s.kind !== "route" && s.kind !== "ws_channel") continue;
    const sMethod = s.kind === "ws_channel" ? "WS" : String(s.details?.method ?? "ANY").toUpperCase();
    const sPath = String(s.details?.path ?? s.details?.channel ?? s.surface_id);
    const rk = `${sMethod} ${normalizePath(sPath)}`;
    if (!scannedSurfaceIdByRoute.has(rk)) scannedSurfaceIdByRoute.set(rk, s.surface_id);
  }

  // 1. GraphQL, HTTP & WebSocket endpoints (authored + scanned)
  for (const ep of richEndpoints) {
    const isWs = wsEndpointIds.has(ep.id) || ep.method.toUpperCase() === "WS" || ep.path === "/ws";
    const gql = ep.graphql;
    const isGql = !isWs && Boolean(gql);
    const kind: EntrypointKind = isWs ? "websocket" : isGql ? "graphql" : "http";
    const cleaned = sanitizeEndpointDisplay(isWs ? "WS" : ep.method.toUpperCase(), ep.path, ep.group);
    const gqlVerb =
      gql?.operationType === "mutation"
        ? "MUT"
        : gql?.operationType === "subscription"
          ? "SUB"
          : gql?.operationType === "query"
            ? "QUERY"
            : cleaned.verb;
    const verb = isWs ? "WS" : isGql ? gqlVerb : cleaned.verb;
    const displayPath = isGql && gql?.operation ? gql.operation : isGql && gql ? gql.endpointPath : cleaned.path;
    const normKey = `${ep.method.toUpperCase()} ${normalizePath(ep.path)}`;
    const matchedId = epRouteToId.get(normKey) ?? ep.id;
    const h = handlerByOn.get(ep.id) ?? handlerByOn.get(matchedId);
    if (h) matchedHandlerIds.add(h.id);
    const surfaceId = scannedSurfaceIdByRoute.get(normKey) ?? (ep.source === "scanned" ? ep.id : undefined);
    const hasFieldDiff =
      Boolean(ep.requestBody?.fields.some((f) => Boolean(f.diffKind))) ||
      ep.responses.some((r) => r.fields.some((f) => Boolean(f.diffKind)));

    const effects = h ? collectTransitiveEffects(h.steps, proceduresById, h.failures) : EMPTY_EFFECTS;
    items.push({
      key: ep.id,
      triggerId: ep.id,
      kind,
      verb,
      pathOrName: displayPath,
      signature: isGql && gql?.operation ? `${gql.operationType} ${gql.operation}` : `${verb} ${displayPath}`,
      title: /^endpoint:/i.test(ep.title) ? displayPath : ep.title,
      summary: h?.summary ?? ep.description,
      group: isWs ? "realtime (ws)" : isGql ? ep.group : cleaned.group,
      section: isWs ? "realtime" : isGql ? "graphql" : "http",
      triageDisposition: ep.triageDisposition,
      diffKind: resolveEndpointDiffKind(diffByEntity, {
        epId: ep.id,
        handlerId: h?.id,
        surfaceId,
        verb,
        pathOrName: displayPath,
        hasFieldDiff,
      }),
      richEndpoint: ep,
      handler: h,
      calledBy: [],
      effects,
      touches: buildTouches(effects, resolveTarget),
    });
  }

  // 1b. Scanned GraphQL Subscriptions (surfaced under GraphQL API -> Subscriptions)
  const seenGqlSubs = new Set(items.filter((i) => i.kind === "graphql" && i.verb === "SUB").map((i) => i.pathOrName));
  for (const s of matchedSurfaces) {
    if (s.kind !== "subscription" || s.details?.protocol !== "graphql") continue;
    const op = String(s.details?.operation ?? s.symbol?.replace(/^Subscription\./, "") ?? s.surface_id);
    if (seenGqlSubs.has(op)) continue;
    seenGqlSubs.add(op);
    const schemaName = typeof s.details?.schema_name === "string" ? s.details.schema_name : undefined;
    const returnType = typeof s.details?.return_type === "string" ? s.details.return_type : undefined;
    const endpointPath = typeof s.details?.path === "string" ? s.details.path.split("#")[0] || "/graphql" : "/graphql";
    const group = schemaName && schemaName.toLowerCase() !== "default" ? `${schemaName} · Subscriptions` : "Subscriptions";
    const richSub: RichEndpointSpec = {
      key: s.surface_id,
      id: s.surface_id,
      method: "GQL_SUBSCRIPTION",
      path: `${endpointPath}#Subscription.${op}`,
      title: op,
      description: typeof s.details?.description === "string" ? s.details.description : undefined,
      group,
      knownFrom: s.extractor,
      source: "scanned",
      graphql: {
        operationType: "subscription",
        operation: op,
        endpointPath,
        ...(returnType ? { returnType } : {}),
        ...(schemaName ? { schemaName } : {}),
      },
      parameters: Array.isArray(s.details?.parameters) ? (s.details.parameters as RichEndpointSpec["parameters"]) : [],
      responses: returnType
        ? [{ status: "200", description: "Subscription event payload", contentType: "application/json", schemaId: returnType, fields: [] }]
        : [],
      hasPlanChange: false,
    };
    items.push({
      key: s.surface_id,
      triggerId: s.surface_id,
      kind: "graphql",
      verb: "SUB",
      pathOrName: op,
      signature: `subscription ${op}`,
      title: op,
      summary: richSub.description,
      group,
      section: "graphql",
      richEndpoint: richSub,
      calledBy: [],
      effects: EMPTY_EFFECTS,
      touches: [],
    });
  }

  // 2. Subscriptions (Events / Consumers)
  for (const sub of comp.contracts.subscriptions ?? []) {
    const h = handlerByOn.get(sub.id);
    if (h) matchedHandlerIds.add(h.id);
    const effects = h ? collectTransitiveEffects(h.steps, proceduresById, h.failures) : EMPTY_EFFECTS;
    const msgName = sub.message.split("/").pop() ?? sub.message;
    items.push({
      key: sub.id,
      triggerId: sub.id,
      kind: "subscription",
      verb: "SUB",
      pathOrName: msgName,
      signature: `SUB ${sub.message}`,
      title: msgName,
      summary: h?.summary ?? (sub.group ? `Consumer group: ${sub.group}` : undefined),
      group: "events",
      section: "events",
      diffKind: diffByEntity?.get(sub.id) ?? (h ? diffByEntity?.get(h.id) : undefined),
      handler: h,
      calledBy: [],
      effects,
      touches: buildTouches(effects, resolveTarget),
      consumerGroup: sub.group,
      topicMessage: sub.message,
    });
  }

  // 3. Jobs / Workers
  for (const job of comp.contracts.jobs ?? []) {
    const h = handlerByOn.get(job.id);
    if (h) matchedHandlerIds.add(h.id);
    const effects = h ? collectTransitiveEffects(h.steps, proceduresById, h.failures) : EMPTY_EFFECTS;
    const jobName = job.id.split("/").pop() ?? job.id;
    const sched = job.cron ?? job.every ?? job.trigger ?? jobName;
    items.push({
      key: job.id,
      triggerId: job.id,
      kind: "job",
      verb: "JOB",
      pathOrName: jobName,
      signature: `JOB ${sched}`,
      title: jobName,
      summary: h?.summary,
      group: "jobs",
      section: "jobs",
      diffKind: diffByEntity?.get(job.id) ?? (h ? diffByEntity?.get(h.id) : undefined),
      handler: h,
      calledBy: [],
      effects,
      touches: buildTouches(effects, resolveTarget),
      schedule: sched,
    });
  }

  // 4. Screens (Frontend App Triggers)
  for (const scr of comp.screens.screens ?? []) {
    const h = handlerByOn.get(scr.id);
    if (h) matchedHandlerIds.add(h.id);
    const effects = h ? collectTransitiveEffects(h.steps, proceduresById, h.failures) : EMPTY_EFFECTS;
    const route = scr.route ?? scr.name ?? scr.id;
    items.push({
      key: scr.id,
      triggerId: scr.id,
      kind: "screen",
      verb: "UI",
      pathOrName: route,
      signature: `SCREEN ${route}`,
      title: scr.name ?? route,
      summary: h?.summary ?? scr.name,
      group: deriveGroup(scr.route, "screens"),
      section: "screens",
      diffKind: diffByEntity?.get(scr.id) ?? (h ? diffByEntity?.get(h.id) : undefined),
      handler: h,
      calledBy: [],
      effects,
      touches: buildTouches(effects, resolveTarget),
      screenRoute: scr.route,
    });
  }

  // 5. Standalone handlers bound to external/other-component triggers (e.g. app WS client handler)
  for (const h of comp.handlers.handlers) {
    if (matchedHandlerIds.has(h.id)) continue;
    const isWs = Boolean(h.on?.includes("ws"));
    const effects = collectTransitiveEffects(h.steps, proceduresById, h.failures);
    const slug = h.id.replace(/^handler:[^/]+\//, "");
    items.push({
      key: h.id,
      triggerId: h.on ?? h.id,
      kind: isWs ? "websocket" : "interaction",
      verb: isWs ? "WS" : "UI",
      pathOrName: isWs ? `/ws · ${slug}` : slug,
      signature: isWs ? `WS /ws (${slug})` : slug,
      title: slug,
      summary: h.summary,
      group: isWs ? "realtime (ws)" : "screens",
      section: isWs ? "realtime" : "screens",
      diffKind: diffByEntity?.get(h.id),
      handler: h,
      calledBy: [],
      effects,
      touches: buildTouches(effects, resolveTarget),
    });
  }

  // 6. Callable Procedures (kept in a separate footer section)
  for (const p of comp.handlers.procedures ?? []) {
    const effects = collectTransitiveEffects(p.steps, proceduresById, p.failures);
    const slug = p.id.replace(/^procedure:[^/]+\//, "");
    items.push({
      key: p.id,
      triggerId: p.id,
      kind: "procedure",
      verb: "PROC",
      pathOrName: slug,
      signature: `PROC ${slug}`,
      title: slug,
      summary: p.summary,
      group: "procedures",
      section: "procedures",
      diffKind: diffByEntity?.get(p.id),
      handler: p,
      isProcedure: true,
      calledBy: callersByProc.get(p.id) ?? [],
      effects,
      touches: buildTouches(effects, resolveTarget),
    });
  }

  const businessTriggers = items.filter((i) => !i.isProcedure && !i.triageDisposition);
  const modeledTriggerCount = businessTriggers.filter((i) => hasModeledLogic(i)).length;
  const triagedCount = items.filter((i) => Boolean(i.triageDisposition)).length;

  return {
    items,
    proceduresById,
    resolveTarget,
    triggerCount: businessTriggers.length,
    modeledTriggerCount,
    triagedCount,
  };
}

/** Detects mechanical 1-2 step execute/respond placeholder stubs with no real execution logic. */
function isPlaceholderStubSteps(steps: readonly HandlerStep[] | undefined): boolean {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 2) return false;
  let hasMechanicalExecute = false;
  for (const raw of steps) {
    const s = raw as unknown as Record<string, unknown>;
    if (
      s.call ||
      s.read ||
      s.write ||
      s.publish ||
      s.run ||
      s.if ||
      s.each ||
      s.try ||
      s.parallel ||
      s.transaction ||
      s.navigate ||
      s.validate
    ) {
      return false;
    }
    const id = typeof s.id === "string" ? s.id.toLowerCase() : "";
    const idLeaf = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
    const kind = typeof s.kind === "string" ? s.kind.toLowerCase() : "";
    const label = String(s.label ?? s.say ?? s.does ?? "").trim();
    const hasCite = Boolean(s.cite || (Array.isArray(s.cites) && s.cites.length > 0));
    const isExecStub =
      idLeaf === "execute" ||
      idLeaf === "process" ||
      idLeaf === "process-request" ||
      idLeaf === "handle" ||
      idLeaf === "handle-request" ||
      (!hasCite &&
        (idLeaf === "load-view-data" ||
          idLeaf === "render-screen" ||
          idLeaf === "parse-event" ||
          idLeaf === "process-event")) ||
      /^Execute\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS)\b/i.test(label) ||
      /^Handles?\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS)\b/i.test(label) ||
      (steps.length === 1 && !hasCite && s.return === undefined);
    const isRespondStub =
      idLeaf === "respond" ||
      kind === "respond" ||
      (s.return !== undefined && !hasCite && !s.call && !s.read && !s.write);
    if (isExecStub) {
      hasMechanicalExecute = true;
    } else if (!isRespondStub) {
      return false;
    }
  }
  return hasMechanicalExecute;
}

/** Returns true only when a handler exists AND has real traced execution steps (excludes scaffolds and placeholder stubs). */
export function hasModeledLogic(item: Pick<EntrypointItem, "handler"> | null | undefined): boolean {
  const h = item?.handler;
  if (!h) return false;
  if (h.status === "scaffold") return false;
  if (!Array.isArray(h.steps) || h.steps.length === 0) return false;
  return !isPlaceholderStubSteps(h.steps);
}

/** Lightweight adapter for External 3rd-party & Unmapped Stub System views (no handlers). */
export function buildExternalEntrypoints(
  interfaces: readonly InterfaceDef[],
  schemas: readonly SchemaDef[] = [],
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">,
): UnifiedEntrypointsResult {
  const resolveTarget = createTargetResolver(undefined);
  const richEndpoints = buildRichEndpoints(interfaces, schemas, [], [], diffByEntity);
  const items: EntrypointItem[] = richEndpoints.map((ep) => {
    const isWs = ep.method.toUpperCase() === "WS";
    const cleaned = sanitizeEndpointDisplay(ep.method.toUpperCase(), ep.path, ep.group);
    return {
      key: ep.id,
      triggerId: ep.id,
      kind: isWs ? "websocket" : "http",
      verb: isWs ? "WS" : cleaned.verb,
      pathOrName: cleaned.path,
      signature: `${isWs ? "WS" : cleaned.verb} ${cleaned.path}`,
      title: /^endpoint:/i.test(ep.title) ? cleaned.path : ep.title,
      summary: ep.description,
      group: cleaned.group,
      section: isWs ? "realtime" : "http",
      triageDisposition: ep.triageDisposition,
      diffKind: resolveEndpointDiffKind(diffByEntity, {
        epId: ep.id,
        verb: isWs ? "WS" : cleaned.verb,
        pathOrName: cleaned.path,
        hasFieldDiff:
          Boolean(ep.requestBody?.fields.some((f) => Boolean(f.diffKind))) ||
          ep.responses.some((r) => r.fields.some((f) => Boolean(f.diffKind))),
      }),
      richEndpoint: ep,
      calledBy: [],
      effects: EMPTY_EFFECTS,
      touches: [],
    };
  });
  return {
    items,
    proceduresById: new Map(),
    resolveTarget,
    triggerCount: items.length,
    modeledTriggerCount: 0,
    triagedCount: 0,
  };
}
