import type { MapDomain, MapEdge } from "@groundwork/schema";
import { computeSystemGrouping, type CanvasSystem } from "./mapGrouping";

export type FocusTargetKind = "domain" | "system" | "unit";

export interface MapFocusScope {
  readonly kind: FocusTargetKind;
  readonly id: string;
  /** For domain focus: the focused domain and all descendant sub-domains. */
  readonly focusedDomainIds: ReadonlySet<string>;
  /** For domain focus: collapsed neighbor domain/sub-domain cards outside the focused domain. */
  readonly neighborDomainIds?: ReadonlySet<string>;
  /** For domain focus: maps each neighbor system ID to its collapsed neighbor domain card ID. */
  readonly neighborDomainBySystem?: ReadonlyMap<string, string>;
  /** Systems owned by the focused target (all descendant systems for domain; single system for system/unit). */
  readonly ownedSystemIds: ReadonlySet<string>;
  /** All systems visible on the canvas (owned systems + direct cross-system neighbors). */
  readonly visibleSystemIds: ReadonlySet<string>;
  /** Direct neighbor external IDs visible on the canvas. */
  readonly visibleExternalIds: ReadonlySet<string>;
  /** For unit focus: owning system ID. */
  readonly unitOwnerSystemId?: string;
  /** For unit focus: unit ID, member IDs, docked IDs, and direct in-system neighbor visible IDs. */
  readonly unitVisibleInternalIds?: ReadonlySet<string>;
  /** True when focusing a unit whose owning system hasn't loaded its components yet. */
  readonly pending?: boolean;
}

/**
 * Extracts the owning system ID from a deterministic service-unit ID (`unit:<sysId>:<slug>`).
 * Because `<slug>` never contains colons, everything between `"unit:"` and the last `":"` is the system ID.
 */
export function parseUnitOwnerSystem(unitId: string): string | null {
  if (!unitId.startsWith("unit:")) return null;
  const lastColon = unitId.lastIndexOf(":");
  if (lastColon <= "unit:".length) return null;
  return unitId.slice("unit:".length, lastColon);
}

/**
 * Determines which system IDs `fetchMap` should expand for a given focus target and user-expanded set.
 * - System focus: expand just that system.
 * - Unit focus: expand the unit's owning system so its components & grouping are loaded.
 * - Domain focus (or no focus): keep user-expanded systems so users can expand/collapse systems inside a focused domain.
 */
export function getMapFetchExpandIds(
  focus: string | undefined,
  expanded: ReadonlySet<string>,
): string[] {
  if (!focus) return [...expanded];
  if (focus.startsWith("domain:")) return [...expanded];
  if (focus.startsWith("unit:")) {
    const owner = parseUnitOwnerSystem(focus);
    return owner ? [owner] : [...expanded];
  }
  return [focus];
}

export function collectDomainDescendants(
  rootDomainId: string,
  domains: readonly MapDomain[] | undefined,
): Set<string> {
  const result = new Set<string>([rootDomainId]);
  if (!domains || domains.length === 0) return result;
  let added = true;
  while (added) {
    added = false;
    for (const d of domains) {
      if (d.parent && result.has(d.parent) && !result.has(d.id)) {
        result.add(d.id);
        added = true;
      }
    }
  }
  return result;
}

export function computeFocusScope(
  focusedId: string | null,
  domains: readonly MapDomain[] | undefined,
  systems: readonly CanvasSystem[],
  edges: readonly MapEdge[],
  opts?: { hideLibraries?: boolean },
): MapFocusScope | null {
  if (!focusedId) return null;

  // 1. Domain or sub-domain focus
  if (focusedId.startsWith("domain:")) {
    const focusedDomainIds = collectDomainDescendants(focusedId, domains);
    const ownedSystemIds = new Set<string>();
    for (const sys of systems) {
      const domId = sys.system.domain ?? "domain:general";
      if (focusedDomainIds.has(domId)) ownedSystemIds.add(sys.id);
    }
    const domainDeclared = Boolean(domains?.some((d) => d.id === focusedId));
    if (ownedSystemIds.size === 0 && !domainDeclared) return null;

    const visibleSystemIds = new Set<string>(ownedSystemIds);
    const visibleExternalIds = new Set<string>();

    for (const e of edges) {
      if (e.kind === "observed") continue;
      const fromIn = ownedSystemIds.has(e.from_system);
      const toIn = Boolean(e.to_system && ownedSystemIds.has(e.to_system));
      if (fromIn && !toIn) {
        if (e.to_system) visibleSystemIds.add(e.to_system);
        if (e.to.startsWith("external:")) visibleExternalIds.add(e.to);
      } else if (toIn && !fromIn) {
        if (e.from_system) visibleSystemIds.add(e.from_system);
        if (e.from.startsWith("external:")) visibleExternalIds.add(e.from);
      }
    }

    const domainById = new Map<string, MapDomain>();
    for (const d of domains ?? []) domainById.set(d.id, d);
    const getAncestors = (domId: string): string[] => {
      const chain: string[] = [];
      const seen = new Set<string>();
      let curr: string | undefined = domId;
      while (curr && !seen.has(curr)) {
        seen.add(curr);
        chain.push(curr);
        const parent: string | undefined = domainById.get(curr)?.parent;
        curr = parent && parent !== curr ? parent : undefined;
      }
      return chain;
    };

    const focusedAncestors = new Set<string>(getAncestors(focusedId));
    const neighborDomainIds = new Set<string>();
    const neighborDomainBySystem = new Map<string, string>();

    for (const sys of systems) {
      if (!visibleSystemIds.has(sys.id) || ownedSystemIds.has(sys.id)) continue;
      const domId = sys.system.domain ?? "domain:general";
      const chain = getAncestors(domId);
      // Roll neighbor systems up to their outermost domain that is not an ancestor of the focused domain
      for (let i = chain.length - 1; i >= 0; i--) {
        const anc = chain[i]!;
        if (!focusedAncestors.has(anc)) {
          neighborDomainIds.add(anc);
          neighborDomainBySystem.set(sys.id, anc);
          break;
        }
      }
    }

    return {
      kind: "domain",
      id: focusedId,
      focusedDomainIds,
      neighborDomainIds,
      neighborDomainBySystem,
      ownedSystemIds,
      visibleSystemIds,
      visibleExternalIds,
    };
  }

  // 2. Service group / unit focus
  if (focusedId.startsWith("unit:")) {
    const ownerSysId = parseUnitOwnerSystem(focusedId);
    if (!ownerSysId) return null;
    const ownerSys = systems.find((s) => s.id === ownerSysId);
    if (!ownerSys) return null;

    // Wait for owning system's components to load before validating the unit
    if (ownerSys.components.length === 0) {
      return {
        kind: "unit",
        id: focusedId,
        focusedDomainIds: new Set<string>(),
        ownedSystemIds: new Set<string>([ownerSysId]),
        visibleSystemIds: new Set<string>([ownerSysId]),
        visibleExternalIds: new Set<string>(),
        unitOwnerSystemId: ownerSysId,
        pending: true,
      };
    }

    const grouping = computeSystemGrouping(ownerSys, edges, { hideLibraries: opts?.hideLibraries });
    const unit = grouping.units.find((u) => u.id === focusedId);
    if (!unit) return null;

    const unitEntityIds = new Set<string>(unit.componentIds);
    for (const d of unit.docked) unitEntityIds.add(d.id);
    for (const cid of unit.componentIds) {
      for (const d of grouping.dockedByComponent.get(cid) ?? []) {
        unitEntityIds.add(d.id);
      }
    }

    const unitVisibleInternalIds = new Set<string>([unit.id, ...unitEntityIds]);
    const visibleSystemIds = new Set<string>([ownerSysId]);
    const visibleExternalIds = new Set<string>();

    const addInternalNeighbor = (entityId: string) => {
      const nbrUnit = grouping.unitByComponent.get(entityId);
      if (nbrUnit) {
        unitVisibleInternalIds.add(nbrUnit.id);
        return;
      }
      const storeOwner = grouping.dockedStoreOwner.get(entityId);
      if (storeOwner) {
        const ownerUnit = grouping.unitByComponent.get(storeOwner);
        unitVisibleInternalIds.add(ownerUnit ? ownerUnit.id : storeOwner);
        return;
      }
      const topicOwner = grouping.dockedTopicOwner.get(entityId);
      if (topicOwner) {
        const ownerUnit = grouping.unitByComponent.get(topicOwner);
        unitVisibleInternalIds.add(ownerUnit ? ownerUnit.id : topicOwner);
        return;
      }
      unitVisibleInternalIds.add(entityId);
    };

    for (const e of edges) {
      if (e.kind === "observed") continue;
      const fromIn = unitEntityIds.has(e.from);
      const toIn = unitEntityIds.has(e.to);
      if (fromIn && !toIn) {
        if (e.to.startsWith("external:")) visibleExternalIds.add(e.to);
        else if (e.to_system && e.to_system !== ownerSysId) visibleSystemIds.add(e.to_system);
        else addInternalNeighbor(e.to);
      } else if (toIn && !fromIn) {
        if (e.from.startsWith("external:")) visibleExternalIds.add(e.from);
        else if (e.from_system && e.from_system !== ownerSysId) visibleSystemIds.add(e.from_system);
        else addInternalNeighbor(e.from);
      }
    }

    return {
      kind: "unit",
      id: focusedId,
      focusedDomainIds: new Set<string>(),
      ownedSystemIds: new Set<string>([ownerSysId]),
      visibleSystemIds,
      visibleExternalIds,
      unitOwnerSystemId: ownerSysId,
      unitVisibleInternalIds,
    };
  }

  // 3. System focus
  if (!systems.some((s) => s.id === focusedId)) return null;

  const ownedSystemIds = new Set<string>([focusedId]);
  const visibleSystemIds = new Set<string>([focusedId]);
  const visibleExternalIds = new Set<string>();

  for (const e of edges) {
    if (e.kind === "observed") continue;
    if (e.from_system === focusedId) {
      if (e.to_system) visibleSystemIds.add(e.to_system);
      if (e.to.startsWith("external:")) visibleExternalIds.add(e.to);
    }
    if (e.to_system === focusedId) {
      if (e.from_system) visibleSystemIds.add(e.from_system);
      if (e.from.startsWith("external:")) visibleExternalIds.add(e.from);
    }
  }

  return {
    kind: "system",
    id: focusedId,
    focusedDomainIds: new Set<string>(),
    ownedSystemIds,
    visibleSystemIds,
    visibleExternalIds,
  };
}
