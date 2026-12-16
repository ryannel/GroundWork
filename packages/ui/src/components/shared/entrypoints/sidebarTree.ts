import { cleanPathParamConstraints, stripGroupPrefix } from "../ApiReferenceView";
import type { EntrypointItem } from "./model";

export interface SidebarSubGroup {
  readonly id: string;
  readonly label: string;
  readonly items: readonly EntrypointItem[];
}

export interface SidebarGroup {
  readonly id: string;
  readonly section: string;
  readonly label: string;
  readonly isFlatSingletons?: boolean;
  readonly totalCount: number;
  /** Direct items at the root of this group (not placed in a sub-group). */
  readonly directItems: readonly EntrypointItem[];
  /** Nested sub-resource folders (only created when a group is large enough to benefit from nesting). */
  readonly subGroups: readonly SidebarSubGroup[];
}

export interface SidebarSection {
  readonly section: string;
  readonly label: string;
  readonly totalCount: number;
  readonly groups: readonly SidebarGroup[];
}

const SECTION_ORDER: Record<string, number> = {
  graphql: 0,
  http: 1,
  realtime: 2,
  events: 3,
  jobs: 4,
  screens: 5,
};

const SECTION_LABELS: Record<string, string> = {
  graphql: "GraphQL API",
  http: "HTTP API",
  realtime: "Realtime",
  events: "Event Subscriptions",
  jobs: "Background Jobs",
  screens: "Screens",
};

const BOILERPLATE_PREFIXES = new Set([
  "api",
  "rest",
  "public",
  "private",
  "internal",
  "external",
  "v",
  "version",
  "default",
]);

function isBoilerplateSegment(seg: string): boolean {
  const lower = seg.toLowerCase();
  if (BOILERPLATE_PREFIXES.has(lower)) return true;
  if (/^v\d+(\.\d+)?$/i.test(seg)) return true;
  if (/^v?\{[^}]*(?:version|apiversion)[^}]*\}$/i.test(seg)) return true;
  if (/^:v(?:ersion)?$/i.test(seg)) return true;
  return false;
}

function isParamSegment(seg: string): boolean {
  return (seg.startsWith("{") && seg.endsWith("}")) || seg.startsWith(":");
}

/**
 * Strip leading boilerplate segments (`/api/v{version:apiVersion}`, `/api/v1`, etc.)
 * so flat endpoint rows read cleanly (e.g. `/carPrice` instead of `/api/v{version:apiVersion}/carPrice/`).
 */
export function compactRoutePath(routePath: string): string {
  const clean = cleanPathParamConstraints(routePath).replace(/\/+$/, "");
  const segs = clean.split("/").filter(Boolean);
  let idx = 0;
  while (idx < segs.length - 1 && isBoilerplateSegment(segs[idx]!)) {
    idx++;
  }
  const rest = segs.slice(idx);
  return rest.length > 0 ? `/${rest.join("/")}` : "/";
}

/**
 * Extract the sub-resource key from a relative path inside a group.
 * Example: `/{id}/item-values/by-engine` -> `item-values`
 * Example: `/global-pno12-mappings/candidates` -> `global-pno12-mappings`
 * Example: `/` or `/{id}` -> null (stays as a root CRUD item)
 */
function extractSubResourceKey(relPath: string): string | null {
  const segs = cleanPathParamConstraints(relPath).split("/").filter(Boolean);
  if (segs.length === 0) return null;
  let idx = 0;
  // Skip leading path param like `{id}` so `/{id}/item-values` groups under `item-values`
  while (idx < segs.length && isParamSegment(segs[idx]!)) {
    idx++;
  }
  if (idx >= segs.length) return null;
  return segs[idx]!.toLowerCase();
}

/**
 * Format display path for an item inside a sidebar group or sub-group.
 */
export function formatSidebarItemPath(
  item: EntrypointItem,
  group: SidebarGroup,
  subGroup?: SidebarSubGroup,
): string {
  if (item.kind !== "http") return item.pathOrName;
  if (group.isFlatSingletons) {
    return compactRoutePath(item.pathOrName);
  }
  const rel = cleanPathParamConstraints(stripGroupPrefix(item.pathOrName, group.label));
  if (!subGroup) return rel;

  // Inside a sub-group, strip the sub-resource segment while preserving any leading param (like `/{id}`)
  const segs = rel.split("/").filter(Boolean);
  const subLower = subGroup.label.toLowerCase();
  const matchIdx = segs.findIndex((s) => s.toLowerCase() === subLower);
  if (matchIdx === -1) return rel;
  const remaining = [...segs.slice(0, matchIdx), ...segs.slice(matchIdx + 1)];
  return remaining.length === 0 ? "/" : `/${remaining.join("/")}`;
}

/**
 * Build a clean, hierarchical sidebar tree for EntrypointsExplorer:
 * - Collapses 1-item HTTP groups into a single flat "Endpoints" group so services like
 *   gpe-pretax show `POST /carPrice` instead of `/CARPRICE -> POST /`.
 * - Nests large HTTP groups (> 6 routes) into collapsible sub-resource folders
 *   (e.g. `/bcm` -> `item-values`, `global-pno12-mappings`, `pno12-mappings`, etc.).
 */
export function buildSidebarTree(items: readonly EntrypointItem[]): SidebarGroup[] {
  const byGroup = new Map<string, { section: string; group: string; items: EntrypointItem[] }>();
  for (const it of items) {
    const gKey = `${it.section}:${it.group}`;
    const existing = byGroup.get(gKey);
    if (existing) existing.items.push(it);
    else byGroup.set(gKey, { section: it.section, group: it.group, items: [it] });
  }

  const httpMultiGroups: Array<{ section: string; group: string; items: EntrypointItem[] }> = [];
  const httpSingletonItems: EntrypointItem[] = [];
  const otherGroups: Array<{ section: string; group: string; items: EntrypointItem[] }> = [];

  for (const entry of byGroup.values()) {
    if (entry.section === "http") {
      if (entry.items.length === 1) {
        httpSingletonItems.push(entry.items[0]!);
      } else {
        httpMultiGroups.push(entry);
      }
    } else {
      otherGroups.push(entry);
    }
  }

  // If there is only 1 singleton HTTP group and multi-item HTTP groups exist, keep it in a flat
  // "Other Endpoints" group; if ALL HTTP groups are singletons, name it "Endpoints".
  const result: SidebarGroup[] = [];

  // 1. Multi-item HTTP resource groups (with automatic sub-resource nesting for large groups)
  httpMultiGroups
    .sort((a, b) => a.group.localeCompare(b.group))
    .forEach((entry) => {
      const shouldNest = entry.items.length > 6;
      if (!shouldNest) {
        result.push({
          id: `http:${entry.group}`,
          section: "http",
          label: entry.group,
          totalCount: entry.items.length,
          directItems: entry.items,
          subGroups: [],
        });
        return;
      }

      const buckets = new Map<string, { displayLabel: string; items: EntrypointItem[] }>();
      const directItems: EntrypointItem[] = [];

      for (const it of entry.items) {
        const rel = stripGroupPrefix(it.pathOrName, entry.group);
        const subKey = extractSubResourceKey(rel);
        if (!subKey) {
          directItems.push(it);
          continue;
        }
        const existing = buckets.get(subKey);
        if (existing) {
          existing.items.push(it);
        } else {
          // Preserve original casing from first segment match
          const segs = cleanPathParamConstraints(rel).split("/").filter(Boolean);
          const origLabel = segs.find((s) => s.toLowerCase() === subKey) ?? subKey;
          buckets.set(subKey, { displayLabel: origLabel, items: [it] });
        }
      }

      const subGroups: SidebarSubGroup[] = [];
      for (const [subKey, bucket] of [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        if (bucket.items.length >= 2) {
          subGroups.push({
            id: `http:${entry.group}/${subKey}`,
            label: bucket.displayLabel,
            items: bucket.items,
          });
        } else {
          directItems.push(bucket.items[0]!);
        }
      }

      result.push({
        id: `http:${entry.group}`,
        section: "http",
        label: entry.group,
        totalCount: entry.items.length,
        directItems,
        subGroups,
      });
    });

  // 2. Flat single-route HTTP endpoints
  if (httpSingletonItems.length > 0) {
    httpSingletonItems.sort((a, b) =>
      compactRoutePath(a.pathOrName).localeCompare(compactRoutePath(b.pathOrName)) ||
      a.verb.localeCompare(b.verb),
    );
    result.push({
      id: "http:__flat__",
      section: "http",
      label: httpMultiGroups.length > 0 ? "Other Endpoints" : "Endpoints",
      isFlatSingletons: true,
      totalCount: httpSingletonItems.length,
      directItems: httpSingletonItems,
      subGroups: [],
    });
  }

  // 3. Non-HTTP groups (graphql, realtime, events, jobs, screens)
  const graphqlGroupRank = (group: string): number => {
    const isNamedSchema = group.includes(" · ");
    const base = isNamedSchema ? group.split(" · ").pop() ?? group : group;
    const kindRank =
      base === "Queries" ? 0 : base === "Mutations" ? 1 : base === "Subscriptions" ? 2 : 3;
    return (isNamedSchema ? 10 : 0) + kindRank;
  };
  otherGroups
    .sort((a, b) => {
      const diff = (SECTION_ORDER[a.section] ?? 9) - (SECTION_ORDER[b.section] ?? 9);
      if (diff !== 0) return diff;
      if (a.section === "graphql") {
        const gDiff = graphqlGroupRank(a.group) - graphqlGroupRank(b.group);
        if (gDiff !== 0) return gDiff;
      }
      return a.group.localeCompare(b.group);
    })
    .forEach((entry) => {
      result.push({
        id: `${entry.section}:${entry.group}`,
        section: entry.section,
        label: entry.group,
        totalCount: entry.items.length,
        directItems: entry.items,
        subGroups: [],
      });
    });

  return result;
}

/**
 * Group a flat list of SidebarGroups into top-level category sections
 * (HTTP API, Realtime, Event Subscriptions, Background Jobs, Screens)
 * so non-HTTP entrypoints are never mixed alongside REST route folders.
 */
export function buildSidebarSections(groups: readonly SidebarGroup[]): SidebarSection[] {
  const bySection = new Map<string, SidebarGroup[]>();
  for (const g of groups) {
    const list = bySection.get(g.section);
    if (list) list.push(g);
    else bySection.set(g.section, [g]);
  }
  return [...bySection.entries()]
    .sort(([a], [b]) => (SECTION_ORDER[a] ?? 9) - (SECTION_ORDER[b] ?? 9))
    .map(([section, secGroups]) => ({
      section,
      label: SECTION_LABELS[section] ?? section,
      totalCount: secGroups.reduce((acc, g) => acc + g.totalCount, 0),
      groups: secGroups,
    }));
}

/** Return flat selectable item order matching visual sidebar order. */
export function flattenSidebarTree(groups: readonly SidebarGroup[]): EntrypointItem[] {
  const out: EntrypointItem[] = [];
  for (const g of groups) {
    out.push(...g.directItems);
    for (const sg of g.subGroups) {
      out.push(...sg.items);
    }
  }
  return out;
}
