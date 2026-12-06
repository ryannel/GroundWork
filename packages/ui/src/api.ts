import type { ChangeRequestFile, SpacePayload, WorkspaceSummary } from "./types";

export const IS_STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === "true";

export function safeWorkspaceKey(wsId: string, projectId?: string): string {
  const raw = projectId ? `${wsId}__${projectId}` : wsId;
  return raw.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
}

export async function fetchWorkspaces(): Promise<{ workspaces: WorkspaceSummary[] }> {
  const url = IS_STATIC_DEMO ? "./demo-data/workspaces.json" : "/api/workspaces";
  const res = await fetch(url);
  return (await res.json()) as { workspaces: WorkspaceSummary[] };
}

export async function fetchSpace(wsId: string, projectId?: string, signal?: AbortSignal): Promise<SpacePayload> {
  const url = IS_STATIC_DEMO
    ? `./demo-data/space/${safeWorkspaceKey(wsId, projectId)}.json`
    : `/api/space?workspace=${encodeURIComponent(wsId)}${projectId ? `&project=${encodeURIComponent(projectId)}` : ""}`;
  return requestJson<SpacePayload>(url, signal);
}

export function buildPrototypeUrl(
  wsId: string,
  projectId: string | null | undefined,
  planSlug: string,
  file: string,
  xray: boolean,
  state: string,
  theme?: "light" | "dark",
  tokens?: string,
): string {
  const themeQuery = theme ? `&theme=${encodeURIComponent(theme)}` : "";
  const tokensQuery = tokens ? `&tokens=${encodeURIComponent(tokens)}` : "";
  if (IS_STATIC_DEMO) {
    const fileName = file.replace(/^\.\//, "").replace(/^prototypes\//, "");
    const key = safeWorkspaceKey(wsId, projectId ?? undefined);
    return `./demo-data/prototypes/${key}/${encodeURIComponent(planSlug)}/${encodeURIComponent(fileName)}?xray=${xray ? "1" : "0"}&state=${encodeURIComponent(state)}${themeQuery}${tokensQuery}`;
  }
  return `/api/prototype?workspace=${encodeURIComponent(wsId)}${projectId ? `&project=${encodeURIComponent(projectId)}` : ""}&plan=${encodeURIComponent(planSlug)}&file=${encodeURIComponent(file)}&xray=${xray ? "1" : "0"}&state=${encodeURIComponent(state)}${themeQuery}${tokensQuery}`;
}

export interface CapabilityPrototypeUrlOptions {
  readonly state?: string;
  readonly xray?: boolean;
  readonly highlight?: string;
  readonly theme?: "light" | "dark";
  readonly tokens?: string;
}

export function buildCapabilityPrototypeUrl(
  ws: string,
  capabilitySlug: string,
  file: string,
  project?: string,
  opts?: CapabilityPrototypeUrlOptions,
): string {
  const params = new URLSearchParams();
  params.set("workspace", ws);
  if (project) params.set("project", project);
  params.set("capability", capabilitySlug);
  params.set("file", file);
  params.set("xray", opts?.xray ? "1" : "0");
  params.set("state", opts?.state ?? "default");
  if (opts?.highlight) params.set("highlight", opts.highlight);
  if (opts?.theme) params.set("theme", opts.theme);
  if (opts?.tokens) params.set("tokens", opts.tokens);
  if (IS_STATIC_DEMO) {
    const fileName = file.replace(/^\.\//, "").replace(/^prototypes\//, "");
    const key = safeWorkspaceKey(ws, project);
    return `./demo-data/capabilities/${key}/${encodeURIComponent(capabilitySlug)}/${encodeURIComponent(fileName)}?${params.toString()}`;
  }
  return `/api/prototype?${params.toString()}`;
}

export function buildCapabilityAssetUrl(
  ws: string,
  capabilitySlug: string,
  file: string,
  project?: string,
): string {
  if (IS_STATIC_DEMO) {
    const key = safeWorkspaceKey(ws, project);
    const clean = file.replace(/^\.\//, "");
    return `./demo-data/capabilities/${key}/${encodeURIComponent(capabilitySlug)}/${clean}`;
  }
  const params = new URLSearchParams();
  params.set("workspace", ws);
  if (project) params.set("project", project);
  params.set("capability", capabilitySlug);
  params.set("file", file);
  return `/api/capability-asset?${params.toString()}`;
}

export interface PostCapabilityReviewInput {
  readonly workspace: string;
  readonly project?: string;
  readonly capability_slug: string;
  readonly target_id: string;
  readonly author: string;
  readonly body: string;
  readonly kind?: "note" | "change_request";
  readonly affects?: readonly string[];
  readonly proposed_amendment?: string;
}

export async function postCapabilityReview(
  input: PostCapabilityReviewInput,
): Promise<{ readonly note: ChangeRequestFile }> {
  const res = await fetch("/api/reviews", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => undefined)) as { error?: string } | undefined;
    throw new Error(body?.error ?? `Failed to post capability review (${res.status})`);
  }
  return (await res.json()) as { readonly note: ChangeRequestFile };
}

export function spaceQuery(workspace: string, project?: string): URLSearchParams {
  const params = new URLSearchParams({ workspace });
  if (project) params.set("project", project);
  return params;
}

async function requestJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => undefined) as { error?: string } | undefined;
    throw new Error(body?.error ?? `Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

export function fetchMap(
  ws: string, project: string | undefined, expand: readonly string[], selected: string | undefined, signal: AbortSignal,
) {
  const params = spaceQuery(ws, project);
  for (const id of expand) params.append("expand", id);
  if (selected) params.set("select", selected);
  return requestJson<import("@groundwork/schema").MapView>(`/api/map?${params}`, signal);
}

export interface MapEntityEndpointSummary {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly name: string;
  readonly summary: string | null;
  readonly interface_kind?: string;
  readonly auth?: string;
}

export interface MapEntityJobSummary {
  readonly id: string;
  readonly name: string;
  readonly schedule: string | null;
  readonly summary: string | null;
}

export interface MapEntitySubscriptionSummary {
  readonly id: string;
  readonly name: string;
  readonly surface: string | null;
  readonly message: string | null;
  readonly summary: string | null;
}

export interface MapEntityScreenSummary {
  readonly id: string;
  readonly name: string;
  readonly route: string | null;
  readonly kind: string | null;
}

export interface MapEntityRecordSummary {
  readonly id: string;
  readonly name: string;
  readonly table: string;
  readonly field_count: number;
  readonly summary: string | null;
}

export interface MapEntityMessageSummary {
  readonly id: string;
  readonly name: string;
  readonly surface: string | null;
  readonly field_count: number;
  readonly summary: string | null;
}

export interface MapEntityChildSummary {
  readonly id: string;
  readonly kind: "component" | "store" | "topic";
  readonly component_kind?: string;
  readonly name: string;
  readonly summary: string | null;
  readonly tech?: string;
}

export interface MapEntityFinding {
  readonly id: string;
  readonly severity: string;
  readonly blocking: boolean;
  readonly code: string;
  readonly axis: string;
  readonly message: string;
}

export interface MapEntityDetail {
  readonly id: string;
  readonly kind: string;
  readonly component_kind?: string;
  readonly name: string;
  readonly summary: string | null;
  readonly system_id: string | null;
  readonly domain_id: string | null;
  readonly tech?: string;
  readonly team?: string;
  readonly depth?: string;
  readonly mapped?: boolean;
  readonly owner?: string;
  readonly form?: string;
  readonly doc_root?: string;
  readonly organisation?: string;
  readonly data_classes?: readonly string[];
  readonly retention?: string;
  readonly invariants?: readonly string[];
  readonly zones?: readonly { readonly id: string; readonly name: string; readonly summary: string }[];
  readonly metrics?: {
    readonly accounted_pct: number;
    readonly total_surfaces: number;
    readonly bound_surfaces: number;
    readonly handler_count: number;
    readonly blocking_gaps: number;
    readonly warning_gaps: number;
  };
  readonly endpoints?: readonly MapEntityEndpointSummary[];
  readonly jobs?: readonly MapEntityJobSummary[];
  readonly subscriptions?: readonly MapEntitySubscriptionSummary[];
  readonly screens?: readonly MapEntityScreenSummary[];
  readonly records?: readonly MapEntityRecordSummary[];
  readonly messages?: readonly MapEntityMessageSummary[];
  readonly children?: readonly MapEntityChildSummary[];
  readonly gaps: number;
  readonly findings: readonly MapEntityFinding[];
}

export function fetchMapEntity(ws: string, project: string | undefined, id: string, signal: AbortSignal) {
  const params = spaceQuery(ws, project);
  params.set("id", id);
  return requestJson<MapEntityDetail>(`/api/map/entity?${params}`, signal);
}

export interface IndexedSearchHit {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly component_id: string | null;
  readonly system_id: string | null;
}

export function fetchSearch(ws: string, project: string | undefined, query: string, signal: AbortSignal) {
  const params = spaceQuery(ws, project);
  params.set("q", query);
  params.set("limit", "24");
  return requestJson<{ hits: IndexedSearchHit[] }>(`/api/search?${params}`, signal);
}
