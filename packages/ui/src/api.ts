import type { SpacePayload, WorkspaceSummary } from "./types";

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

export function fetchMapEntity(ws: string, project: string | undefined, id: string, signal: AbortSignal) {
  const params = spaceQuery(ws, project);
  params.set("id", id);
  return requestJson<{ name: string; summary: string | null; gaps: number }>(`/api/map/entity?${params}`, signal);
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
