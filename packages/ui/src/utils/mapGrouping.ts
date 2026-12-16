import type { MapComponent, MapEdge, MapStore, MapSystem, MapTopic } from "@groundwork/schema";
import type { LoadedSystem, StoreFile, TopicFile } from "../types";

export type CanvasSystem = LoadedSystem | MapSystem;
export type CanvasComponent = LoadedSystem["components"][number] | MapComponent;
export type CanvasStore = StoreFile | MapStore;
export type CanvasTopic = TopicFile | MapTopic;

export function systemCounts(system: CanvasSystem) {
  return "component_count" in system
    ? { components: system.component_count, stores: system.store_count, topics: system.topic_count }
    : { components: system.components.length, stores: system.stores.length, topics: system.topics.length };
}

export function systemChildCount(system: CanvasSystem): number {
  const { components, stores, topics } = systemCounts(system);
  return components + stores + topics;
}

export function systemChildrenLoaded(system: CanvasSystem): boolean {
  const counts = systemCounts(system);
  return system.components.length >= counts.components &&
    system.stores.length >= counts.stores &&
    system.topics.length >= counts.topics;
}

export interface DockedInfraItem {
  readonly id: string;
  readonly kind: "store" | "topic" | "module";
  readonly title: string;
  readonly subtitle: string;
  readonly badge?: string;
}

export interface ServiceUnit {
  readonly id: string;
  readonly name: string;
  readonly reason: "explicit" | "shared_store";
  readonly componentIds: readonly string[];
  readonly docked: readonly DockedInfraItem[];
}

export interface SystemGroupingResult {
  readonly units: readonly ServiceUnit[];
  readonly unitByComponent: ReadonlyMap<string, ServiceUnit>;
  readonly dockedByComponent: ReadonlyMap<string, readonly DockedInfraItem[]>;
  readonly dockedStoreOwner: ReadonlyMap<string, string>; // storeId -> componentId or unitId
  readonly dockedTopicOwner: ReadonlyMap<string, string>; // topicId -> componentId or unitId
  readonly dockedLibraryIds: ReadonlySet<string>; // module IDs folded as chips when hideLibraries=true
  readonly standaloneStores: readonly CanvasStore[];
  readonly standaloneTopics: readonly CanvasTopic[];
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function humanizeUnitName(raw: string): string {
  return raw
    .replace(/^store:/, "")
    .replace(/[\s_-]+(db|database|store|cache|warehouse|bucket)$/i, "")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function toDockedStore(s: CanvasStore): DockedInfraItem {
  return {
    id: s.id,
    kind: "store",
    title: s.name,
    subtitle: `${s.form}${s.tech ? ` · ${s.tech}` : ""}`,
    badge: s.tech ?? s.form,
  };
}

function toDockedTopic(t: CanvasTopic): DockedInfraItem {
  return {
    id: t.id,
    kind: "topic",
    title: t.name,
    subtitle: `${t.form}${t.tech ? ` · ${t.tech}` : ""}`,
    badge: t.tech ?? t.form,
  };
}

/**
 * Deterministically groups a system's components, stores, and topics into:
 * 1. Conceptual service units (explicit `component.group`, or closed 1-writer + 1..2-reader CQRS/listener+DB+API triads).
 * 2. Captive stores docked onto their sole owning service (or unit).
 * 3. Single-publisher topics docked onto their publisher service (or unit) so consume edges route cleanly from the publisher.
 */
export function computeSystemGrouping(
  sys: CanvasSystem,
  edges: readonly MapEdge[],
  opts?: { hideLibraries?: boolean },
): SystemGroupingResult {
  const compIds = new Set(sys.components.map((c) => c.id));
  const compById = new Map(sys.components.map((c) => [c.id, c]));

  // Index store readers/writers and topic publishers/consumers across the whole workspace
  // so cross-system readers/writers prevent false "captive" docking.
  const storeWriters = new Map<string, Set<string>>();
  const storeReaders = new Map<string, Set<string>>();
  const storeTouchers = new Map<string, Set<string>>();
  const topicPublishers = new Map<string, Set<string>>();
  const topicConsumers = new Map<string, Set<string>>();

  const add = (map: Map<string, Set<string>>, key: string, val: string) => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(val);
  };

  for (const e of edges) {
    if (e.kind === "write") {
      add(storeWriters, e.to, e.from);
      add(storeTouchers, e.to, e.from);
    } else if (e.kind === "read") {
      add(storeReaders, e.to, e.from);
      add(storeTouchers, e.to, e.from);
    } else if (e.kind === "publish") {
      add(topicPublishers, e.to, e.from);
    } else if (e.kind === "consume") {
      add(topicConsumers, e.from, e.to);
    }
  }

  const units: ServiceUnit[] = [];
  const unitByComponent = new Map<string, ServiceUnit>();
  const dockedStoreOwner = new Map<string, string>();
  const dockedTopicOwner = new Map<string, string>();
  const unitDocked = new Map<string, DockedInfraItem[]>();

  // Step 1a: Explicit `component.group` units
  const explicitGroups = new Map<string, string[]>();
  for (const c of sys.components) {
    const grp = c.component.group?.trim();
    if (!grp) continue;
    const list = explicitGroups.get(grp) ?? [];
    list.push(c.id);
    explicitGroups.set(grp, list);
  }
  for (const [grpName, members] of explicitGroups) {
    if (members.length < 2) continue;
    const unitId = `unit:${sys.id}:${slugify(grpName)}`;
    const docked: DockedInfraItem[] = [];
    unitDocked.set(unitId, docked);
    const unit: ServiceUnit = {
      id: unitId,
      name: grpName,
      reason: "explicit",
      componentIds: members,
      docked,
    };
    units.push(unit);
    for (const m of members) unitByComponent.set(m, unit);
  }

  // Step 1b: Deterministic CQRS / Listener + Store + Reader conceptual unit detection
  // When a store has exactly 1 writer and 1..2 distinct readers, all inside this system,
  // none already grouped, and the writer is a listener/worker (subscriptions/jobs, no HTTP APIs)
  // or no other external component touches the store: group them into one conceptual service unit.
  for (const s of sys.stores) {
    const writers = storeWriters.get(s.id) ?? new Set<string>();
    const readers = storeReaders.get(s.id) ?? new Set<string>();
    const touchers = storeTouchers.get(s.id) ?? new Set<string>();
    if (writers.size !== 1 || readers.size < 1 || readers.size > 2) continue;
    if (touchers.size < 2 || touchers.size > 3) continue;

    const allInSystem = [...touchers].every((id) => compIds.has(id) && !unitByComponent.has(id));
    if (!allInSystem) continue;

    const writerId = [...writers][0]!;
    if (readers.has(writerId)) continue; // writer also reads -> not a split writer/reader pair

    const writerComp = compById.get(writerId);
    const writerHasSubOrJob = writerComp && ("job_count" in writerComp
      ? writerComp.subscription_count + writerComp.job_count > 0
      : Boolean(writerComp.contracts.subscriptions?.length || writerComp.contracts.jobs?.length));
    const writerHasHttpApi = writerComp && ("api_count" in writerComp
      ? writerComp.api_count > 0
      : Boolean(writerComp.contracts.interfaces?.length));
    const isDedicatedIngestor = writerHasSubOrJob && !writerHasHttpApi;
    if (!isDedicatedIngestor) continue;

    const members = [...touchers];
    const unitId = `unit:${sys.id}:${slugify(s.id.replace(/^store:/, ""))}`;
    const docked: DockedInfraItem[] = [toDockedStore(s)];
    unitDocked.set(unitId, docked);
    const unit: ServiceUnit = {
      id: unitId,
      name: humanizeUnitName(s.name),
      reason: "shared_store",
      componentIds: members,
      docked,
    };
    units.push(unit);
    for (const m of members) unitByComponent.set(m, unit);
    dockedStoreOwner.set(s.id, unitId);
  }

  // Step 2: Dock captive stores onto their sole owning service (or unit)
  const dockedByComponent = new Map<string, DockedInfraItem[]>();
  const addCompDock = (compId: string, item: DockedInfraItem) => {
    const list = dockedByComponent.get(compId) ?? [];
    list.push(item);
    dockedByComponent.set(compId, list);
  };

  const standaloneStores: CanvasStore[] = [];
  for (const s of sys.stores) {
    if (dockedStoreOwner.has(s.id)) continue; // already docked in a CQRS unit
    const touchers = storeTouchers.get(s.id) ?? new Set<string>();

    if (touchers.size === 1) {
      const sole = [...touchers][0]!;
      if (compIds.has(sole)) {
        addCompDock(sole, toDockedStore(s));
        dockedStoreOwner.set(s.id, sole);
        continue;
      }
    } else if (touchers.size === 0 && s.owner && compIds.has(s.owner)) {
      addCompDock(s.owner, toDockedStore(s));
      dockedStoreOwner.set(s.id, s.owner);
      continue;
    } else if (touchers.size >= 2) {
      // If every toucher belongs to the same conceptual unit, dock the store on that unit!
      const touchedUnits = new Set([...touchers].map((id) => unitByComponent.get(id)?.id));
      if (touchedUnits.size === 1) {
        const onlyUnitId = [...touchedUnits][0];
        if (onlyUnitId) {
          unitDocked.get(onlyUnitId)?.push(toDockedStore(s));
          dockedStoreOwner.set(s.id, onlyUnitId);
          continue;
        }
      }
    }
    standaloneStores.push(s);
  }

  // Step 3: Dock single-publisher topics onto their publisher service (or unit)
  const standaloneTopics: CanvasTopic[] = [];
  for (const t of sys.topics) {
    const pubs = topicPublishers.get(t.id) ?? new Set<string>();
    const cons = topicConsumers.get(t.id) ?? new Set<string>();

    if (pubs.size === 1) {
      const pub = [...pubs][0]!;
      if (compIds.has(pub)) {
        addCompDock(pub, toDockedTopic(t));
        dockedTopicOwner.set(t.id, pub);
        continue;
      }
    } else if (pubs.size === 0 && cons.size === 0 && t.owner && compIds.has(t.owner)) {
      addCompDock(t.owner, toDockedTopic(t));
      dockedTopicOwner.set(t.id, t.owner);
      continue;
    } else if (pubs.size >= 2) {
      const pubUnits = new Set([...pubs].map((id) => unitByComponent.get(id)?.id));
      if (pubUnits.size === 1) {
        const onlyUnitId = [...pubUnits][0];
        if (onlyUnitId) {
          unitDocked.get(onlyUnitId)?.push(toDockedTopic(t));
          dockedTopicOwner.set(t.id, onlyUnitId);
          continue;
        }
      }
    }
    standaloneTopics.push(t);
  }

  // Step 4: Optionally fold shared library modules (`kind === "module"`) that only receive `depends` edges
  // into compact clickable library chips on their consumers, removing fan-in spiderweb lines.
  const dockedLibraryIds = new Set<string>();
  if (opts?.hideLibraries) {
    const nonDependsTargets = new Set<string>();
    const dependsByTarget = new Map<string, Set<string>>();
    for (const e of edges) {
      if (e.kind === "depends") {
        add(dependsByTarget, e.to, e.from);
      } else {
        nonDependsTargets.add(e.to);
        nonDependsTargets.add(e.from);
      }
    }
    for (const c of sys.components) {
      if (c.component.kind !== "module") continue;
      if (unitByComponent.has(c.id)) continue;
      if (nonDependsTargets.has(c.id)) continue; // keep standalone if it has runtime edges
      const consumers = dependsByTarget.get(c.id);
      if (!consumers || consumers.size === 0) continue;
      // Only fold if all consumers are inside this system (or at least one is inside this system)
      const inSysConsumers = [...consumers].filter((cid) => compIds.has(cid));
      if (inSysConsumers.length === 0) continue;
      dockedLibraryIds.add(c.id);
      const chip: DockedInfraItem = {
        id: c.id,
        kind: "module",
        title: c.component.name,
        subtitle: c.component.does ?? c.component.tech ?? "shared library",
        badge: "lib",
      };
      for (const cid of inSysConsumers) {
        addCompDock(cid, chip);
      }
    }
  }

  return {
    units,
    unitByComponent,
    dockedByComponent,
    dockedStoreOwner,
    dockedTopicOwner,
    dockedLibraryIds,
    standaloneStores,
    standaloneTopics,
  };
}

export function getFullDetailProgress({
  systems, expandedSystems, expandedUnits, focusedSystemId, edges, hideLibraries,
}: {
  systems: readonly CanvasSystem[];
  expandedSystems: ReadonlySet<string>;
  expandedUnits: ReadonlySet<string>;
  focusedSystemId: string | null;
  edges: readonly MapEdge[];
  hideLibraries: boolean;
}): { pending: boolean; unitsToExpand: string[] } {
  let waitingForSystems = false;
  const unitsToExpand: string[] = [];
  for (const system of systems) {
    if (!expandedSystems.has(system.id) && focusedSystemId !== system.id) continue;
    if (!systemChildrenLoaded(system)) {
      waitingForSystems = true;
      continue;
    }
    if (system.components.length > 0) {
      for (const unit of computeSystemGrouping(system, edges, { hideLibraries }).units) {
        if (!expandedUnits.has(unit.id)) unitsToExpand.push(unit.id);
      }
    }
  }
  return { pending: waitingForSystems || unitsToExpand.length > 0, unitsToExpand };
}

/**
 * Computes deterministic left-to-right ELK partition index for architectural tiers:
 * 0 = Apps/UIs, 1 = Gateways/Routers, 2 = Services/Units, 3 = Shared Stores/Topics, 4 = Modules
 */
export function getComponentPartition(
  comp: CanvasComponent,
  appCalledTargets: ReadonlySet<string>,
): number {
  if (comp.component.kind === "app") return 0;
  if (comp.component.kind === "module") return 4;
  if (
    appCalledTargets.has(comp.id) ||
    /(router|gateway|bff|federation|proxy|ingress)/i.test(`${comp.id} ${comp.component.name}`)
  ) {
    return 1;
  }
  return 2;
}
