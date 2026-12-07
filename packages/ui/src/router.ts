import { IS_STATIC_DEMO } from "./api";

export interface EntityNavOptions {
  readonly tab?: string;
  readonly endpoint?: string;
  readonly handler?: string;
  readonly table?: string;
  readonly dbview?: "tables" | "er";
  readonly plan?: string;
  readonly capability?: string;
  readonly fromCapability?: string;
  readonly state?: "proposed" | "as-is";
  readonly returnTo?: string;
}

export type AppRoute =
  | { readonly kind: "landing" }
  | {
      readonly kind: "map";
      readonly ws: string;
      readonly project?: string;
      readonly select?: string;
      readonly focus?: string;
      readonly capability?: string;
      readonly state?: "proposed" | "as-is";
      readonly returnTo?: string;
    }
  | {
      readonly kind: "gaps";
      readonly ws: string;
      readonly project?: string;
    }
  | {
      readonly kind: "plans";
      readonly ws: string;
      readonly project?: string;
      readonly plan?: string;
      readonly tab?: string;
      readonly op?: string;
      readonly step?: number;
      readonly mode?: "architecture" | "sequence";
    }
  | {
      readonly kind: "capabilities";
      readonly ws: string;
      readonly project?: string;
      readonly capability?: string;
      readonly initiative?: string;
      readonly tab?: string;
      readonly wt?: string;
      readonly step?: number;
      readonly rev?: string;
      readonly diff?: "base" | "accepted" | "off";
    }
  | {
      readonly kind: "entity";
      readonly ws: string;
      readonly project?: string;
      readonly entityId: string;
      readonly tab?: string;
      readonly endpoint?: string;
      readonly handler?: string;
      readonly table?: string;
      readonly dbview?: "tables" | "er";
      readonly plan?: string;
      readonly capability?: string;
      readonly fromCapability?: string;
      readonly state?: "proposed" | "as-is";
      readonly returnTo?: string;
    };

function wsPrefix(ws: string, project?: string): string {
  const base = `/w/${encodeURIComponent(ws)}`;
  return project ? `${base}/p/${encodeURIComponent(project)}` : base;
}

export function buildHref(route: AppRoute): string {
  const wrap = (raw: string) => (IS_STATIC_DEMO ? `#${raw}` : raw);
  if (route.kind === "landing") return wrap("/");

  const prefix = wsPrefix(route.ws, route.project);
  const qs = new URLSearchParams();

  if (route.kind === "map") {
    if (route.focus) qs.set("focus", route.focus);
    if (route.select) qs.set("select", route.select);
    if (route.capability) qs.set("capability", route.capability);
    if (route.state && route.state !== "proposed") qs.set("state", route.state);
    if (route.returnTo) qs.set("returnTo", route.returnTo);
    const q = qs.toString();
    return wrap(q ? `${prefix}?${q}` : prefix);
  }

  if (route.kind === "gaps") return wrap(`${prefix}/gaps`);

  if (route.kind === "plans") {
    const path = route.plan ? `${prefix}/plans/${encodeURIComponent(route.plan)}` : `${prefix}/plans`;
    if (route.tab && route.tab !== "overview") qs.set("tab", route.tab);
    if (route.op) qs.set("op", route.op);
    if (route.step !== undefined && route.step >= 0) qs.set("step", String(route.step));
    if (route.mode && route.mode !== "architecture") qs.set("mode", route.mode);
    const q = qs.toString();
    return wrap(q ? `${path}?${q}` : path);
  }

  if (route.kind === "capabilities") {
    const path =
      route.initiative && !route.capability
        ? `${prefix}/initiatives/${encodeURIComponent(route.initiative)}`
        : route.capability
          ? `${prefix}/capabilities/${encodeURIComponent(route.capability)}`
          : `${prefix}/capabilities`;
    if (route.initiative && route.capability) qs.set("initiative", route.initiative);
    if (route.tab && route.tab !== "overview") qs.set("tab", route.tab);
    if (route.wt) qs.set("wt", route.wt);
    if (route.step !== undefined && route.step >= 0) qs.set("step", String(route.step));
    if (route.rev) qs.set("rev", route.rev);
    if (route.diff) qs.set("diff", route.diff);
    const q = qs.toString();
    return wrap(q ? `${path}?${q}` : path);
  }

  // entity
  const path = `${prefix}/entity/${encodeURIComponent(route.entityId)}`;
  if (route.tab && route.tab !== "overview") qs.set("tab", route.tab);
  if (route.endpoint) qs.set("endpoint", route.endpoint);
  if (route.handler) qs.set("handler", route.handler);
  if (route.table) qs.set("table", route.table);
  if (route.dbview && route.dbview !== "tables") qs.set("dbview", route.dbview);
  if (route.plan) qs.set("plan", route.plan);
  const capRef = route.capability ?? route.fromCapability;
  if (capRef) qs.set("capability", capRef);
  if (route.state && route.state !== "proposed") qs.set("state", route.state);
  if (route.returnTo) qs.set("returnTo", route.returnTo);
  const q = qs.toString();
  return wrap(q ? `${path}?${q}` : path);
}

export function parseRoute(pathname: string, search: string): AppRoute {
  const cleanPath = pathname.replace(/\/+$/, "") || "/";
  if (cleanPath === "/") return { kind: "landing" };

  const segs = cleanPath.split("/").filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });

  if (segs[0] !== "w" || !segs[1]) return { kind: "landing" };

  const ws = segs[1];
  let idx = 2;
  let project: string | undefined;
  if (segs[idx] === "p" && segs[idx + 1]) {
    project = segs[idx + 1];
    idx += 2;
  }

  const qs = new URLSearchParams(search);
  const section = segs[idx];

  if (!section) {
    const capRef = qs.get("capability") ?? qs.get("fromCapability") ?? undefined;
    const stateRaw = qs.get("state");
    return {
      kind: "map",
      ws,
      ...(project ? { project } : {}),
      ...(qs.get("focus") ? { focus: qs.get("focus")! } : {}),
      ...(qs.get("select") ? { select: qs.get("select")! } : {}),
      ...(capRef ? { capability: capRef } : {}),
      ...(stateRaw === "as-is" ? { state: "as-is" } : {}),
      ...(qs.get("returnTo") ? { returnTo: qs.get("returnTo")! } : {}),
    };
  }

  if (section === "gaps") {
    return { kind: "gaps", ws, ...(project ? { project } : {}) };
  }

  if (section === "plans") {
    const plan = segs[idx + 1];
    const stepRaw = qs.get("step");
    const stepNum = stepRaw !== null && /^\d+$/.test(stepRaw) ? Number(stepRaw) : undefined;
    const modeRaw = qs.get("mode");
    return {
      kind: "plans",
      ws,
      ...(project ? { project } : {}),
      ...(plan ? { plan } : {}),
      ...(qs.get("tab") ? { tab: qs.get("tab")! } : {}),
      ...(qs.get("op") ? { op: qs.get("op")! } : {}),
      ...(stepNum !== undefined ? { step: stepNum } : {}),
      ...(modeRaw === "sequence" ? { mode: "sequence" } : {}),
    };
  }

  if (section === "capabilities") {
    const capability = segs[idx + 1];
    const stepRaw = qs.get("step");
    const stepNum = stepRaw !== null && /^\d+$/.test(stepRaw) ? Number(stepRaw) : undefined;
    const revRaw = qs.get("rev")?.trim() || undefined;
    const diffRaw = qs.get("diff");
    const diffVal = diffRaw === "base" || diffRaw === "accepted" || diffRaw === "off" ? diffRaw : undefined;
    return {
      kind: "capabilities",
      ws,
      ...(project ? { project } : {}),
      ...(capability ? { capability } : {}),
      ...(qs.get("initiative") ? { initiative: qs.get("initiative")! } : {}),
      ...(qs.get("tab") ? { tab: qs.get("tab")! } : {}),
      ...(qs.get("wt") ? { wt: qs.get("wt")! } : {}),
      ...(stepNum !== undefined ? { step: stepNum } : {}),
      ...(revRaw ? { rev: revRaw } : {}),
      ...(diffVal ? { diff: diffVal } : {}),
    };
  }

  if (section === "initiatives") {
    const initiative = segs[idx + 1];
    return {
      kind: "capabilities",
      ws,
      ...(project ? { project } : {}),
      ...(initiative ? { initiative } : {}),
      ...(qs.get("tab") ? { tab: qs.get("tab")! } : {}),
    };
  }

  if (section === "entity" && segs[idx + 1]) {
    // Support entity IDs that may contain slashes if unencoded, or single encoded segment
    const entityId = segs.slice(idx + 1).join("/");
    const dbviewRaw = qs.get("dbview");
    const stateRaw = qs.get("state");
    const capRef = qs.get("capability") ?? qs.get("fromCapability") ?? undefined;
    return {
      kind: "entity",
      ws,
      ...(project ? { project } : {}),
      entityId,
      ...(qs.get("tab") ? { tab: qs.get("tab")! } : {}),
      ...(qs.get("endpoint") ? { endpoint: qs.get("endpoint")! } : {}),
      ...(qs.get("handler") ? { handler: qs.get("handler")! } : {}),
      ...(qs.get("table") ? { table: qs.get("table")! } : {}),
      ...(dbviewRaw === "er" ? { dbview: "er" } : {}),
      ...(qs.get("plan") ? { plan: qs.get("plan")! } : {}),
      ...(capRef ? { capability: capRef, fromCapability: capRef } : {}),
      ...(stateRaw === "as-is" ? { state: "as-is" } : {}),
      ...(qs.get("returnTo") ? { returnTo: qs.get("returnTo")! } : {}),
    };
  }

  return { kind: "map", ws, ...(project ? { project } : {}) };
}

export function getCurrentHref(): string {
  if (IS_STATIC_DEMO) {
    const h = window.location.hash.replace(/^#/, "");
    return h.startsWith("/") ? h : "/";
  }
  return `${window.location.pathname}${window.location.search}`;
}

export function getCurrentRoute(): AppRoute {
  const href = getCurrentHref();
  const u = new URL(href, window.location.origin);
  return parseRoute(u.pathname, u.search);
}

export function pushRoute(route: AppRoute, replace = false): void {
  const href = buildHref(route);
  const raw = href.replace(/^#/, "");
  if (raw === getCurrentHref()) return;
  if (IS_STATIC_DEMO) {
    if (replace) {
      window.history.replaceState(null, "", `#${raw}`);
    } else {
      window.history.pushState(null, "", `#${raw}`);
    }
    return;
  }
  if (replace) {
    window.history.replaceState(null, "", href);
  } else {
    window.history.pushState(null, "", href);
  }
}

export function pushRawHref(href: string, replace = false): void {
  const raw = href.replace(/^#/, "");
  if (raw === getCurrentHref()) return;
  const target = IS_STATIC_DEMO ? `#${raw}` : raw;
  if (replace) {
    window.history.replaceState(null, "", target);
  } else {
    window.history.pushState(null, "", target);
  }
}

/** Helper for `<a href>` click handlers so Cmd/Ctrl/Shift/Middle-click open new tabs natively! */
export function isModifiedClick(e: React.MouseEvent): boolean {
  return e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
}
