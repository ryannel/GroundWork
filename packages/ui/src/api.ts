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

export async function fetchSpace(wsId: string, projectId?: string): Promise<SpacePayload> {
  const url = IS_STATIC_DEMO
    ? `./demo-data/space/${safeWorkspaceKey(wsId, projectId)}.json`
    : `/api/space?workspace=${encodeURIComponent(wsId)}${projectId ? `&project=${encodeURIComponent(projectId)}` : ""}`;
  const res = await fetch(url);
  return (await res.json()) as SpacePayload;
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
