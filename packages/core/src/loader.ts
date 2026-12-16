import fs from "node:fs";
import path from "node:path";
import {
  qualifyId,
  validateCallGraphEvidence,
  validateCapabilityDataFile,
  validateCapabilityDeliveryFile,
  validateCapabilityDesignFile,
  validateCapabilityFile,
  validateCapabilityProofFile,
  validateCapabilityRevisionFile,
  validateCapabilityTopologyFile,
  validateChangeRequestFile,
  validateCiteAnchors,
  validateComponentFile,
  validateContractsFile,
  validateDomainsFile,
  validateExternalFile,
  validateFlowFile,
  validateHandlersFile,
  validateInitiativeFile,
  validateOrientationFile,
  validatePlanChanges,
  validatePlanDesign,
  validatePlanExecution,
  validatePlanManifest,
  validatePlanProof,
  validateRepositoryPin,
  validateReviewNote,
  validateScreenBlueprintEvidence,
  validateScreensFile,
  validateStoreFile,
  validateStructureEvidence,
  validateSurfaceInventory,
  validateSystemFile,
  validateTopicFile,
  validateWalkthroughsFile,
  validateWorkspaceFile,
  type CallGraphEvidence,
  type CapabilityDataFile,
  type CapabilityDeliveryFile,
  type CapabilityDesignFile,
  type CapabilityFile,
  type CapabilityProofFile,
  type CapabilityRevisionFile,
  type CapabilityTopologyFile,
  type ChangeRequestFile,
  type CiteAnchorsFile,
  type ComponentFile,
  type ContractsFile,
  type DesignSystemComponentsFile,
  type DesignSystemDirection,
  type DomainDef,
  type DomainsFile,
  type ExternalFile,
  type GlossaryEntry,
  type FlowFile,
  type HandlersFile,
  type InitiativeFile,
  type OrientationFile,
  type PlanBaseLockFile,
  type PlanChangesFile,
  type PlanDesignFile,
  type PlanExecutionFile,
  type PlanManifestFile,
  type PlanProgressFile,
  type PlanProofFile,
  type RepositoryPin,
  type ReviewNoteFile,
  type ScreenBlueprintEvidence,
  type ScreensFile,
  type SpaceConfig,
  type StoreFile,
  type StructureEvidence,
  type SurfaceInventory,
  type SystemFile,
  type TopicFile,
  type WalkthroughsFile,
} from "@groundwork/schema";
import { computeCapabilityTreeSha256 } from "./capability-tree-hash.js";
import { defaultFileCache, type IncrementalFileCache } from "./file-cache.js";
import type {
  LoadedCapability,
  LoadedCapabilityRevision,
  LoadedCapabilitySnapshot,
  LoadedComponent,
  LoadedExternal,
  LoadedInitiative,
  LoadedPlan,
  LoadedSystem,
  RepoEvidence,
  SpaceModel,
  SpaceProblem,
} from "./model.js";

const validationResultCache = new WeakMap<object, { valid: boolean; errors: readonly string[] }>();

function validateCached<T extends object>(
  value: T,
  validator: (v: unknown) => { valid: boolean; errors: readonly string[] },
): { valid: boolean; errors: readonly string[] } {
  const cached = validationResultCache.get(value);
  if (cached) return cached;
  const res = validator(value);
  validationResultCache.set(value, res);
  return res;
}

function listSubdirs(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function listYamlFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && (f.name.endsWith(".yaml") || f.name.endsWith(".yml")))
    .map((f) => f.name)
    .sort();
}

function qualifyContracts(contracts: ContractsFile, scopeSlug: string): ContractsFile {
  return {
    interfaces: (contracts.interfaces ?? []).map((iface) => ({
      ...iface,
      id: qualifyId("interface", iface.id, scopeSlug),
      entries: iface.entries.map((entry) => ({
        ...entry,
        id: qualifyId("endpoint", entry.id, scopeSlug),
      })),
    })),
    subscriptions: (contracts.subscriptions ?? []).map((sub) => ({
      ...sub,
      id: qualifyId("subscription", sub.id, scopeSlug),
    })),
    jobs: (contracts.jobs ?? []).map((job) => ({
      ...job,
      id: qualifyId("job", job.id, scopeSlug),
    })),
    interactions: (contracts.interactions ?? []).map((inter) => ({
      ...inter,
      id: qualifyId("interaction", inter.id, scopeSlug),
    })),
    schemas: (contracts.schemas ?? []).map((sch) => ({
      ...sch,
      id: qualifyId("schema", sch.id, scopeSlug),
    })),
  };
}

function qualifyStore(store: StoreFile): StoreFile {
  const id = qualifyId("store", store.id);
  const storeSlug = id.replace(/^store:/, "");
  return {
    ...store,
    id,
    records: (store.records ?? []).map((r) => ({
      ...r,
      id: qualifyId("schema", r.id, storeSlug),
    })),
  };
}

function qualifyTopic(topic: TopicFile): TopicFile {
  const id = qualifyId("topic", topic.id);
  const topicSlug = id.replace(/^topic:/, "");
  return {
    ...topic,
    id,
    messages: (topic.messages ?? []).map((m) => ({
      ...m,
      id: qualifyId("message", m.id, topicSlug),
    })),
  };
}

function collectStepIds(
  steps: readonly import("@groundwork/schema").HandlerStep[],
  seen: Set<string>,
  dups: Set<string>,
): void {
  for (const s of steps) {
    if (seen.has(s.id)) dups.add(s.id);
    else seen.add(s.id);
    if (s.then) collectStepIds(s.then, seen, dups);
    if (s.else) collectStepIds(s.else, seen, dups);
    if (s.steps) collectStepIds(s.steps, seen, dups);
    if (s.try) collectStepIds(s.try, seen, dups);
    if (s.catch) collectStepIds(s.catch, seen, dups);
    if (s.finally) collectStepIds(s.finally, seen, dups);
    if (s.retry?.exhausted) collectStepIds(s.retry.exhausted, seen, dups);
    if (s.parallel) {
      for (const lane of s.parallel) collectStepIds(lane.steps, seen, dups);
    }
  }
}

function qualifyHandlers(handlers: HandlersFile, compSlug: string): HandlersFile {
  return {
    procedures: (handlers.procedures ?? []).map((p) => ({
      ...p,
      id: qualifyId("procedure", p.id, compSlug),
    })),
    handlers: (handlers.handlers ?? []).map((h) => {
      const trig = h.trigger ?? h.on;
      return {
        ...h,
        id: qualifyId("handler", h.id, compSlug),
        trigger: trig,
        on: trig,
      };
    }),
  };
}

function qualifyScreens(screens: ScreensFile, compSlug: string): ScreensFile {
  return {
    screens: (screens.screens ?? []).map((s) => ({
      ...s,
      id: qualifyId("screen", s.id, compSlug),
    })),
  };
}

function loadSingleSystemFromDir(
  sysDir: string,
  sysSlug: string,
  cache: IncrementalFileCache,
  problems: SpaceProblem[],
): LoadedSystem | null {
  const sysYamlPath = path.join(sysDir, "system.yaml");
  const rawSys = cache.readYaml<SystemFile>(sysYamlPath);
  if (!rawSys) {
    problems.push({
      severity: "error",
      code: "missing_system_yaml",
      file: sysYamlPath,
      message: `System directory ${sysSlug} is missing system.yaml`,
    });
    return null;
  }
  const sysCheck = validateSystemFile(rawSys);
  if (!sysCheck.valid) {
    problems.push({
      severity: "error",
      code: "invalid_system_yaml",
      file: sysYamlPath,
      message: sysCheck.errors.join("; "),
    });
  }
  const systemId = qualifyId("system", rawSys.id);
  const system: SystemFile = { ...rawSys, id: systemId };

  // Optional stub contracts for mapped: false systems
  let stub_contracts: ContractsFile | undefined;
  const stubContractsPath = path.join(sysDir, "contracts.yaml");
  const rawStubContracts = cache.readYaml<ContractsFile>(stubContractsPath);
  if (rawStubContracts) {
    const cCheck = validateContractsFile(rawStubContracts);
    if (!cCheck.valid) {
      problems.push({
        severity: "error",
        code: "invalid_contracts_yaml",
        file: stubContractsPath,
        message: cCheck.errors.join("; "),
      });
    }
    stub_contracts = qualifyContracts(rawStubContracts, sysSlug);
  }

  // Components
  const components: LoadedComponent[] = [];
  const componentsDir = path.join(sysDir, "components");
  for (const compSlug of listSubdirs(componentsDir)) {
    const compDir = path.join(componentsDir, compSlug);
    const compYamlPath = path.join(compDir, "component.yaml");
    const rawComp = cache.readYaml<ComponentFile>(compYamlPath);
    if (!rawComp) {
      problems.push({
        severity: "error",
        code: "missing_component_yaml",
        file: compYamlPath,
        message: `Component directory ${compSlug} is missing component.yaml`,
      });
      continue;
    }
    const compCheck = validateComponentFile(rawComp);
      if (!compCheck.valid) {
        problems.push({
          severity: "error",
          code: "invalid_component_yaml",
          file: compYamlPath,
          message: compCheck.errors.join("; "),
        });
      }
      const compPrefix = rawComp.kind === "app" ? "app" : rawComp.kind === "module" ? "module" : "service";
      const compId = qualifyId(compPrefix, rawComp.id);
      const canonicalSlug = compId.replace(/^(?:service|app|module):/, "");

      const contractsPath = path.join(compDir, "contracts.yaml");
      const rawContracts = cache.readYaml<ContractsFile>(contractsPath);
      if (rawContracts) {
        const res = validateContractsFile(rawContracts);
        if (!res.valid) {
          problems.push({ severity: "error", code: "invalid_contracts_yaml", file: contractsPath, message: res.errors.join("; ") });
        }
      }
      const contracts = qualifyContracts(rawContracts ?? {}, canonicalSlug);

      const screensPath = path.join(compDir, "screens.yaml");
      const rawScreens = cache.readYaml<ScreensFile>(screensPath);
      if (rawScreens) {
        const res = validateScreensFile(rawScreens);
        if (!res.valid) {
          problems.push({ severity: "error", code: "invalid_screens_yaml", file: screensPath, message: res.errors.join("; ") });
        }
      }
      const screens = qualifyScreens(rawScreens ?? { screens: [] }, canonicalSlug);

      // Load handlers.yaml plus optional handlers/*.yaml (split by resource/domain)
      const handlersPath = path.join(compDir, "handlers.yaml");
      const rawHandlers = cache.readYaml<HandlersFile>(handlersPath);
      if (rawHandlers) {
        const res = validateHandlersFile(rawHandlers);
        if (!res.valid) {
          problems.push({ severity: "error", code: "invalid_handlers_yaml", file: handlersPath, message: res.errors.join("; ") });
        }
      }
      const mergedHandlers: { procedures: import("@groundwork/schema").ProcedureDef[]; handlers: import("@groundwork/schema").HandlerDef[] } = {
        procedures: (rawHandlers?.procedures ?? []).map((p) => ({ ...p, source_file: "handlers.yaml" })),
        handlers: (rawHandlers?.handlers ?? []).map((h) => ({ ...h, source_file: "handlers.yaml" })),
      };
      const splitHandlersDir = path.join(compDir, "handlers");
      for (const hf of listYamlFiles(splitHandlersDir)) {
        const hPath = path.join(splitHandlersDir, hf);
        const relSource = `handlers/${hf}`;
        const splitRaw = cache.readYaml<HandlersFile>(hPath);
        if (splitRaw) {
          const res = validateHandlersFile(splitRaw);
          if (!res.valid) {
            problems.push({ severity: "error", code: "invalid_handlers_yaml", file: hPath, message: res.errors.join("; ") });
          }
          mergedHandlers.procedures.push(...(splitRaw.procedures ?? []).map((p) => ({ ...p, source_file: relSource })));
          mergedHandlers.handlers.push(...(splitRaw.handlers ?? []).map((h) => ({ ...h, source_file: relSource })));
        }
      }
      const handlers = qualifyHandlers(mergedHandlers, canonicalSlug);

      // Integrity checks across merged handlers.yaml + handlers/*.yaml
      const seenHandlerIds = new Set<string>();
      const seenTriggerOns = new Set<string>();
      for (const h of handlers.handlers) {
        const hFile = h.source_file ? path.join(compDir, h.source_file) : handlersPath;
        if (seenHandlerIds.has(h.id)) {
          problems.push({
            severity: "error",
            code: "duplicate_handler_id",
            file: hFile,
            entity_id: h.id,
            message: `Duplicate handler id '${h.id}' in ${h.source_file ?? "handlers.yaml"}`,
          });
        } else {
          seenHandlerIds.add(h.id);
        }
        if (seenTriggerOns.has(h.on)) {
          problems.push({
            severity: "error",
            code: "duplicate_handler_trigger",
            file: hFile,
            entity_id: h.id,
            message: `Multiple handlers bound to trigger '${h.on}' (duplicate in ${h.source_file ?? "handlers.yaml"})`,
          });
        } else {
          seenTriggerOns.add(h.on);
        }
        const seenSteps = new Set<string>();
        const dupSteps = new Set<string>();
        collectStepIds(h.steps, seenSteps, dupSteps);
        for (const sid of dupSteps) {
          problems.push({
            severity: "error",
            code: "duplicate_step_id",
            file: hFile,
            entity_id: `${h.id}#${sid}`,
            message: `Duplicate step id '#${sid}' inside ${h.id} (${h.source_file ?? "handlers.yaml"})`,
          });
        }
      }
      const seenProcIds = new Set<string>();
      for (const p of handlers.procedures ?? []) {
        const pFile = p.source_file ? path.join(compDir, p.source_file) : handlersPath;
        if (seenProcIds.has(p.id)) {
          problems.push({
            severity: "error",
            code: "duplicate_procedure_id",
            file: pFile,
            entity_id: p.id,
            message: `Duplicate procedure id '${p.id}' in ${p.source_file ?? "handlers.yaml"}`,
          });
        } else {
          seenProcIds.add(p.id);
        }
        const seenSteps = new Set<string>();
        const dupSteps = new Set<string>();
        collectStepIds(p.steps, seenSteps, dupSteps);
        for (const sid of dupSteps) {
          problems.push({
            severity: "error",
            code: "duplicate_step_id",
            file: pFile,
            entity_id: `${p.id}#${sid}`,
            message: `Duplicate step id '#${sid}' inside ${p.id} (${p.source_file ?? "handlers.yaml"})`,
          });
        }
      }

      const orientationPath = path.join(compDir, "orientation.yaml");
      const rawOrientation = cache.readYaml<OrientationFile>(orientationPath);
      if (rawOrientation) {
        const res = validateOrientationFile(rawOrientation);
        if (!res.valid) {
          problems.push({
            severity: "error",
            code: "invalid_orientation_yaml",
            file: orientationPath,
            entity_id: compId,
            message: res.errors.join("; "),
          });
        }
      }

      components.push({
        id: compId,
        slug: canonicalSlug,
        system_id: systemId,
        dir: compDir,
        component: { ...rawComp, id: compId },
        contracts,
        screens,
        handlers,
        ...(rawOrientation ? { orientation: rawOrientation } : {}),
      });
    }

    // Stores
    const stores: StoreFile[] = [];
    const storesDir = path.join(sysDir, "stores");
    for (const sf of listYamlFiles(storesDir)) {
      const sPath = path.join(storesDir, sf);
      const rawStore = cache.readYaml<StoreFile>(sPath);
      if (!rawStore) continue;
      const res = validateStoreFile(rawStore);
      if (!res.valid) {
        problems.push({ severity: "error", code: "invalid_store_yaml", file: sPath, message: res.errors.join("; ") });
      }
      stores.push(qualifyStore(rawStore));
    }

    // Topics
    const topics: TopicFile[] = [];
    const topicsDir = path.join(sysDir, "topics");
    for (const tf of listYamlFiles(topicsDir)) {
      const tPath = path.join(topicsDir, tf);
      const rawTopic = cache.readYaml<TopicFile>(tPath);
      if (!rawTopic) continue;
      const res = validateTopicFile(rawTopic);
      if (!res.valid) {
        problems.push({ severity: "error", code: "invalid_topic_yaml", file: tPath, message: res.errors.join("; ") });
      }
      topics.push(qualifyTopic(rawTopic));
    }

    return {
      id: systemId,
      slug: sysSlug,
      dir: sysDir,
      system,
      ...(stub_contracts ? { stub_contracts } : {}),
      components,
      stores,
      topics,
    };
}

export function loadSingleSystem(
  spaceDir: string,
  sysSlug: string,
  cache: IncrementalFileCache = defaultFileCache,
): { system: LoadedSystem | null; problems: SpaceProblem[] } {
  const problems: SpaceProblem[] = [];
  const sysDir = path.join(path.resolve(spaceDir), "systems", sysSlug);
  if (!fs.existsSync(sysDir)) return { system: null, problems };
  return { system: loadSingleSystemFromDir(sysDir, sysSlug, cache, problems), problems };
}

function loadSystemsDir(
  systemsDir: string,
  cache: IncrementalFileCache,
  problems: SpaceProblem[],
): LoadedSystem[] {
  const systems: LoadedSystem[] = [];
  for (const sysSlug of listSubdirs(systemsDir)) {
    const loaded = loadSingleSystemFromDir(path.join(systemsDir, sysSlug), sysSlug, cache, problems);
    if (loaded) systems.push(loaded);
  }
  return systems;
}

export function loadSingleExternal(
  spaceDir: string,
  extSlug: string,
  cache: IncrementalFileCache = defaultFileCache,
): { external: LoadedExternal | null; problems: SpaceProblem[] } {
  const problems: SpaceProblem[] = [];
  const absDir = path.resolve(spaceDir);
  const candidates = [path.join(absDir, "externals", extSlug)];
  if (path.basename(path.dirname(absDir)) === "projects") {
    candidates.push(path.resolve(absDir, "..", "..", "shared", "externals", extSlug));
  }
  for (const extDir of candidates) {
    const extPath = path.join(extDir, "external.yaml");
    const rawExt = cache.readYaml<ExternalFile>(extPath);
    if (!rawExt) continue;
    const res = validateExternalFile(rawExt);
    if (!res.valid) {
      problems.push({ severity: "error", code: "invalid_external_yaml", file: extPath, message: res.errors.join("; ") });
    }
    const extId = qualifyId("external", rawExt.id);
    const contractsPath = path.join(extDir, "contracts.yaml");
    const rawContracts = cache.readYaml<ContractsFile>(contractsPath);
    if (rawContracts) {
      const cRes = validateContractsFile(rawContracts);
      if (!cRes.valid) {
        problems.push({ severity: "error", code: "invalid_contracts_yaml", file: contractsPath, message: cRes.errors.join("; ") });
      }
    }
    return {
      external: {
        id: extId,
        slug: extSlug,
        external: { ...rawExt, id: extId },
        contracts: qualifyContracts(rawContracts ?? {}, extSlug),
      },
      problems,
    };
  }
  return { external: null, problems };
}

export function loadSingleRepoEvidence(
  spaceDir: string,
  repoKey: string,
  cache: IncrementalFileCache = defaultFileCache,
  options: LoadSpaceOptions = {},
): RepoEvidence | null {
  const includeHeavyEvidence = options.includeHeavyEvidence ?? false;
  const rDir = path.join(path.resolve(spaceDir), "evidence", repoKey);
  if (!fs.existsSync(rDir)) return null;
  const readEvidence = <T,>(file: string): T | undefined => {
    try {
      const value = cache.readJson<T>(file);
      if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) {
        return undefined;
      }
      return value;
    } catch {
      return undefined;
    }
  };
  const repoPin = readEvidence<RepositoryPin>(path.join(rDir, "repository.json"));
  if (!repoPin || !Array.isArray(repoPin.package_roots)) return null;
  const inventory = readEvidence<SurfaceInventory>(path.join(rDir, "inventory.json"));
  const anchors = readEvidence<CiteAnchorsFile>(path.join(rDir, "cite-anchors.json"));
  const structure = readEvidence<StructureEvidence>(path.join(rDir, "structure.json"));
  const call_graph = includeHeavyEvidence ? readEvidence<CallGraphEvidence>(path.join(rDir, "call-graph.json")) : undefined;
  const screens = includeHeavyEvidence ? readEvidence<ScreenBlueprintEvidence>(path.join(rDir, "screens.json")) : undefined;
  return {
    repo_key: repoKey,
    repository: repoPin,
    inventory,
    structure,
    screens,
    call_graph,
    anchors,
  };
}

function loadExternalsDir(
  externalsDir: string,
  cache: IncrementalFileCache,
  problems: SpaceProblem[],
): LoadedExternal[] {
  const results: LoadedExternal[] = [];
  for (const flatFile of listYamlFiles(externalsDir)) {
    const flatPath = path.join(externalsDir, flatFile);
    problems.push({
      severity: "warning",
      code: "unrecognized_model_file",
      file: flatPath,
      message: `Unrecognized flat file '${flatFile}' in externals/. External systems must live at externals/<slug>/external.yaml (this file is ignored).`,
    });
  }
  for (const slug of listSubdirs(externalsDir)) {
    const extDir = path.join(externalsDir, slug);
    const extPath = path.join(extDir, "external.yaml");
    const rawExt = cache.readYaml<ExternalFile>(extPath);
    if (!rawExt) continue;
    const res = validateExternalFile(rawExt);
    if (!res.valid) {
      problems.push({ severity: "error", code: "invalid_external_yaml", file: extPath, message: res.errors.join("; ") });
    }
    const extId = qualifyId("external", rawExt.id);
    const contractsPath = path.join(extDir, "contracts.yaml");
    const rawContracts = cache.readYaml<ContractsFile>(contractsPath);
    if (rawContracts) {
      const cRes = validateContractsFile(rawContracts);
      if (!cRes.valid) {
        problems.push({ severity: "error", code: "invalid_contracts_yaml", file: contractsPath, message: cRes.errors.join("; ") });
      }
    }
    results.push({
      id: extId,
      slug,
      external: { ...rawExt, id: extId },
      contracts: qualifyContracts(rawContracts ?? {}, slug),
    });
  }
  return results;
}

function loadFlowsDir(
  flowsDir: string,
  cache: IncrementalFileCache,
  problems: SpaceProblem[],
): FlowFile[] {
  const flows: FlowFile[] = [];
  for (const ff of listYamlFiles(flowsDir)) {
    const fPath = path.join(flowsDir, ff);
    const raw = cache.readYaml<FlowFile>(fPath);
    if (!raw) continue;
    const res = validateFlowFile(raw);
    if (!res.valid) {
      problems.push({ severity: "error", code: "invalid_flow_yaml", file: fPath, message: res.errors.join("; ") });
    }
    flows.push({ ...raw, id: qualifyId("flow", raw.id) });
  }
  return flows;
}

function loadPlansDir(
  plansDir: string,
  cache: IncrementalFileCache,
  problems: SpaceProblem[],
): LoadedPlan[] {
  const plans: LoadedPlan[] = [];
  for (const slug of listSubdirs(plansDir)) {
    const planDir = path.join(plansDir, slug);
    const manifestPath = path.join(planDir, "plan.yaml");
    const rawManifest = cache.readYaml<PlanManifestFile>(manifestPath);
    if (!rawManifest) {
      problems.push({ severity: "error", code: "missing_plan_yaml", file: manifestPath, message: `Plan ${slug} missing plan.yaml` });
      continue;
    }
    const mRes = validatePlanManifest(rawManifest);
    if (!mRes.valid) {
      problems.push({ severity: "error", code: "invalid_plan_yaml", file: manifestPath, message: mRes.errors.join("; ") });
    }
    const planId = qualifyId("plan", rawManifest.id);

    const changesPath = path.resolve(planDir, rawManifest.pillars.architecture.file);
    const changes = cache.readYaml<PlanChangesFile>(changesPath) ?? { schema_version: 1, changes: [] };
    const chRes = validatePlanChanges(changes);
    if (!chRes.valid) {
      problems.push({ severity: "error", code: "invalid_plan_changes", file: changesPath, message: chRes.errors.join("; ") });
    }

    let additions_systems: LoadedSystem[] = [];
    let additions_flows: FlowFile[] = [];
    let additions_externals: LoadedExternal[] = [];
    let additions_domains: DomainDef[] = [];
    let additions_glossary: GlossaryEntry[] = [];
    if (rawManifest.pillars.architecture.additions) {
      const addDir = path.resolve(planDir, rawManifest.pillars.architecture.additions);
      additions_systems = loadSystemsDir(path.join(addDir, "systems"), cache, problems);
      additions_flows = loadFlowsDir(path.join(addDir, "flows"), cache, problems);
      additions_externals = loadExternalsDir(path.join(addDir, "externals"), cache, problems);
      const addDomainsPath = path.join(addDir, "domains.yaml");
      const rawAddDomains = cache.readYaml<DomainsFile>(addDomainsPath);
      if (rawAddDomains) {
        const dRes = validateDomainsFile(rawAddDomains);
        if (!dRes.valid) {
          problems.push({ severity: "error", code: "invalid_domains_yaml", file: addDomainsPath, message: dRes.errors.join("; ") });
        }
        additions_domains = (rawAddDomains.domains ?? []).map((d) => ({ ...d, id: qualifyId("domain", d.id) }));
        additions_glossary = [...(rawAddDomains.glossary ?? [])];
      }
    }

    const baseLockPath = path.join(path.dirname(changesPath), ".base-lock.json");
    const base_lock = cache.readJson<PlanBaseLockFile>(baseLockPath);

    let design: PlanDesignFile | undefined;
    if (rawManifest.pillars.design.applicable) {
      const designPath = path.resolve(planDir, rawManifest.pillars.design.file);
      const rawDesign = cache.readYaml<PlanDesignFile>(designPath);
      if (rawDesign) {
        const dRes = validatePlanDesign(rawDesign);
        if (!dRes.valid) {
          problems.push({ severity: "error", code: "invalid_plan_design", file: designPath, message: dRes.errors.join("; ") });
        }
        design = rawDesign;
      } else {
        problems.push({ severity: "error", code: "missing_plan_design", file: designPath, message: `Design pillar file missing: ${designPath}` });
      }
    }

    const execPath = path.resolve(planDir, rawManifest.pillars.execution.file);
    const execution = cache.readYaml<PlanExecutionFile>(execPath) ?? { schema_version: 1, milestones: [], work_items: [] };
    const eRes = validatePlanExecution(execution);
    if (!eRes.valid) {
      problems.push({ severity: "error", code: "invalid_plan_execution", file: execPath, message: eRes.errors.join("; ") });
    }

    const progressPath = rawManifest.pillars.execution.progress
      ? path.resolve(planDir, rawManifest.pillars.execution.progress)
      : path.join(path.dirname(execPath), "progress.yaml");
    const progress = cache.readYaml<PlanProgressFile>(progressPath);

    const proofPath = path.resolve(planDir, rawManifest.pillars.proof.file);
    const proof = cache.readYaml<PlanProofFile>(proofPath) ?? { schema_version: 1, tests: [] };
    const pRes = validatePlanProof(proof);
    if (!pRes.valid) {
      problems.push({ severity: "error", code: "invalid_plan_proof", file: proofPath, message: pRes.errors.join("; ") });
    }

    const reviews: ReviewNoteFile[] = [];
    const reviewsDir = path.join(planDir, "reviews");
    for (const rf of listYamlFiles(reviewsDir)) {
      const rPath = path.join(reviewsDir, rf);
      const rawRev = cache.readYaml<ReviewNoteFile>(rPath);
      if (!rawRev) continue;
      const rRes = validateReviewNote(rawRev);
      if (!rRes.valid) {
        problems.push({ severity: "error", code: "invalid_review_note", file: rPath, message: rRes.errors.join("; ") });
      }
      reviews.push(rawRev);
    }

    plans.push({
      id: planId,
      slug,
      dir: planDir,
      manifest: { ...rawManifest, id: planId },
      changes,
      additions_systems,
      additions_flows,
      additions_externals,
      additions_domains,
      additions_glossary,
      ...(base_lock ? { base_lock } : {}),
      ...(design ? { design } : {}),
      execution,
      ...(progress ? { progress } : {}),
      proof,
      reviews,
    });
  }
  return plans;
}

export function loadInitiativesDir(
  initiativesDir: string,
  cache: IncrementalFileCache,
  problems: SpaceProblem[],
): LoadedInitiative[] {
  const initiatives: LoadedInitiative[] = [];
  for (const slug of listSubdirs(initiativesDir)) {
    const dir = path.join(initiativesDir, slug);
    const manifestPath = path.join(dir, "initiative.yaml");
    const raw = cache.readYaml<InitiativeFile>(manifestPath);
    if (!raw) {
      problems.push({
        severity: "error",
        code: "missing_initiative_yaml",
        file: manifestPath,
        message: `Initiative directory ${slug} is missing initiative.yaml`,
      });
      continue;
    }
    const res = validateInitiativeFile(raw);
    if (!res.valid) {
      problems.push({
        severity: "error",
        code: "invalid_initiative_yaml",
        file: manifestPath,
        message: res.errors.join("; "),
      });
    }
    const id = qualifyId("initiative", raw.id);
    initiatives.push({
      id,
      slug,
      dir,
      manifest: { ...raw, id },
    });
  }
  return initiatives;
}

export function loadCapabilitySnapshot(
  dir: string,
  slug: string,
  expectedCapId: string | undefined,
  cache: IncrementalFileCache,
  problems: SpaceProblem[],
  options: { readonly validateSchema?: boolean } = {},
): LoadedCapabilitySnapshot | undefined {
  const shouldValidate = options.validateSchema !== false;
  const manifestPath = path.join(dir, "capability.yaml");
  const rawManifest = cache.readYaml<CapabilityFile>(manifestPath);
  if (!rawManifest) {
    if (shouldValidate) {
      problems.push({
        severity: "error",
        code: "missing_capability_yaml",
        file: manifestPath,
        message: `Capability directory ${slug} is missing capability.yaml`,
      });
    }
    return undefined;
  }
  if (shouldValidate) {
    const mRes = validateCapabilityFile(rawManifest);
    if (!mRes.valid) {
      problems.push({
        severity: "error",
        code: "invalid_capability_yaml",
        file: manifestPath,
        message: mRes.errors.join("; "),
      });
    }
  }
  const capId = qualifyId("capability", rawManifest.id);
  if (expectedCapId && capId !== expectedCapId) {
    problems.push({
      severity: "error",
      code: "mismatch_revision_capability_id",
      file: manifestPath,
      entity_id: capId,
      message: `Revision capability.yaml declares id '${capId}' which does not match parent capability '${expectedCapId}'.`,
    });
  }

  // Optional walkthroughs.yaml with fallback to inline manifest.walkthroughs
  const wtPath = path.join(dir, "walkthroughs.yaml");
  let walkthroughs = cache.readYaml<WalkthroughsFile>(wtPath);
  if (walkthroughs) {
    if (shouldValidate) {
      const wRes = validateWalkthroughsFile(walkthroughs);
      if (!wRes.valid) {
        problems.push({
          severity: "error",
          code: "invalid_walkthroughs_yaml",
          file: wtPath,
          message: wRes.errors.join("; "),
        });
      }
    }
  } else if (rawManifest.walkthroughs && rawManifest.walkthroughs.length > 0) {
    walkthroughs = {
      schema_version: 2,
      capability: capId,
      walkthroughs: rawManifest.walkthroughs,
    };
  }

  // Optional design/design.yaml
  const designPath = path.join(dir, "design", "design.yaml");
  const design = cache.readYaml<CapabilityDesignFile>(designPath);
  if (design && shouldValidate) {
    const dRes = validateCapabilityDesignFile(design);
    if (!dRes.valid) {
      problems.push({
        severity: "error",
        code: "invalid_capability_design",
        file: designPath,
        message: dRes.errors.join("; "),
      });
    }
  }

  // Optional system/data.yaml
  const dataPath = path.join(dir, "system", "data.yaml");
  const data = cache.readYaml<CapabilityDataFile>(dataPath);
  if (data && shouldValidate) {
    const dataRes = validateCapabilityDataFile(data);
    if (!dataRes.valid) {
      problems.push({
        severity: "error",
        code: "invalid_capability_data",
        file: dataPath,
        message: dataRes.errors.join("; "),
      });
    }
  }

  // Optional system/topology.yaml
  const topologyPath = path.join(dir, "system", "topology.yaml");
  const topology = cache.readYaml<CapabilityTopologyFile>(topologyPath);
  if (topology && shouldValidate) {
    const tRes = validateCapabilityTopologyFile(topology);
    if (!tRes.valid) {
      problems.push({
        severity: "error",
        code: "invalid_capability_topology",
        file: topologyPath,
        message: tRes.errors.join("; "),
      });
    }
  }

  // Optional delivery/delivery.yaml
  const deliveryPath = path.join(dir, "delivery", "delivery.yaml");
  const delivery = cache.readYaml<CapabilityDeliveryFile>(deliveryPath);
  if (delivery && shouldValidate) {
    const delRes = validateCapabilityDeliveryFile(delivery);
    if (!delRes.valid) {
      problems.push({
        severity: "error",
        code: "invalid_capability_delivery",
        file: deliveryPath,
        message: delRes.errors.join("; "),
      });
    }
  }

  // Optional proof/proof.yaml
  const proofPath = path.join(dir, "proof", "proof.yaml");
  const proof = cache.readYaml<CapabilityProofFile>(proofPath);
  if (proof && shouldValidate) {
    const pRes = validateCapabilityProofFile(proof);
    if (!pRes.valid) {
      problems.push({
        severity: "error",
        code: "invalid_capability_proof",
        file: proofPath,
        message: pRes.errors.join("; "),
      });
    }
  }

  return {
    id: capId,
    slug,
    dir,
    manifest: { ...rawManifest, id: capId },
    ...(walkthroughs ? { walkthroughs } : {}),
    ...(design ? { design } : {}),
    ...(data ? { data } : {}),
    ...(topology ? { topology } : {}),
    ...(delivery ? { delivery } : {}),
    ...(proof ? { proof } : {}),
  };
}

export function loadCapabilitiesDir(
  capabilitiesDir: string,
  cache: IncrementalFileCache,
  problems: SpaceProblem[],
): LoadedCapability[] {
  const capabilities: LoadedCapability[] = [];
  for (const slug of listSubdirs(capabilitiesDir)) {
    const dir = path.join(capabilitiesDir, slug);
    const rootSnapshot = loadCapabilitySnapshot(dir, slug, undefined, cache, problems);
    if (!rootSnapshot) continue;

    const capId = rootSnapshot.id;
    const rootTreeSha = computeCapabilityTreeSha256(dir);

    // Optional legacy reviews/*.yaml (read-only on root only; never loaded inside revisions/*/)
    const reviews: ChangeRequestFile[] = [];
    const reviewsDir = path.join(dir, "reviews");
    for (const rf of listYamlFiles(reviewsDir)) {
      const rPath = path.join(reviewsDir, rf);
      const rawRev = cache.readYaml<ChangeRequestFile>(rPath);
      if (!rawRev) continue;
      const rRes = validateChangeRequestFile(rawRev);
      if (!rRes.valid) {
        problems.push({
          severity: "error",
          code: "invalid_change_request",
          file: rPath,
          message: rRes.errors.join("; "),
        });
      }
      reviews.push(rawRev);
    }

    // Optional revisions/<rev-slug>/
    const revisions: LoadedCapabilityRevision[] = [];
    const revisionsDir = path.join(dir, "revisions");
    for (const revSlug of listSubdirs(revisionsDir)) {
      const revDir = path.join(revisionsDir, revSlug);
      const revMetaPath = path.join(revDir, "revision.yaml");
      const rawMeta = cache.readYaml<CapabilityRevisionFile>(revMetaPath);
      if (!rawMeta) {
        problems.push({
          severity: "error",
          code: "missing_revision_yaml",
          file: revMetaPath,
          entity_id: capId,
          message: `Revision directory '${revSlug}' under '${slug}' is missing revision.yaml`,
        });
        continue;
      }
      const metaRes = validateCapabilityRevisionFile(rawMeta);
      if (!metaRes.valid) {
        problems.push({
          severity: "error",
          code: "invalid_revision_yaml",
          file: revMetaPath,
          entity_id: capId,
          message: metaRes.errors.join("; "),
        });
      }
      if (rawMeta.capability && qualifyId("capability", rawMeta.capability) !== capId) {
        problems.push({
          severity: "error",
          code: "mismatch_revision_capability_id",
          file: revMetaPath,
          entity_id: capId,
          message: `Revision '${revSlug}' revision.yaml declares capability '${rawMeta.capability}' which does not match '${capId}'.`,
        });
      }

      const isArchived = rawMeta.status === "superseded" || rawMeta.status === "rejected";
      const revSnapshot = loadCapabilitySnapshot(revDir, slug, capId, cache, problems, {
        validateSchema: !isArchived,
      });
      if (!revSnapshot) continue;

      const revTreeSha = computeCapabilityTreeSha256(revDir);
      const isStale = rawMeta.status === "in_review" && rawMeta.base_tree_sha256 !== rootTreeSha;
      revisions.push({
        meta: {
          ...rawMeta,
          capability: qualifyId("capability", rawMeta.capability),
        },
        snapshot: revSnapshot,
        dir: revDir,
        tree_sha256: revTreeSha,
        is_stale: isStale,
      });
    }

    capabilities.push({
      ...rootSnapshot,
      reviews,
      tree_sha256: rootTreeSha,
      revisions,
    });
  }
  return capabilities;
}

export function loadDesignSystemDir(
  spaceDir: string,
  cache: IncrementalFileCache = defaultFileCache,
): import("./model.js").LoadedDesignSystem | undefined {
  const dsDir = path.join(spaceDir, "design-system");
  if (!fs.existsSync(dsDir) || !fs.statSync(dsDir).isDirectory()) return undefined;
  const tokens = cache.readJson<Record<string, unknown>>(path.join(dsDir, "tokens.json"));
  const direction = cache.readYaml<DesignSystemDirection>(path.join(dsDir, "direction.yaml"));
  const compsFile = cache.readYaml<DesignSystemComponentsFile>(path.join(dsDir, "components.yaml"));
  if (!tokens && !direction && !compsFile) return undefined;
  return {
    dir: dsDir,
    ...(tokens ? { tokens } : {}),
    ...(direction ? { direction } : {}),
    ...(compsFile?.components ? { components: compsFile.components } : {}),
  };
}

export interface LoadSpaceOptions {
  /** When false, skips reading & validating heavy on-demand evidence files
   * (`call-graph.json`, `screens.json`). Defaults to true. */
  readonly includeHeavyEvidence?: boolean;
}

export function readSpaceConfig(
  spaceDir: string,
  cache: IncrementalFileCache = defaultFileCache,
): { configPath: string; config: SpaceConfig } {
  const absDir = path.resolve(spaceDir);
  const configPath = fs.existsSync(path.join(absDir, "space.yaml"))
    ? path.join(absDir, "space.yaml")
    : fs.existsSync(path.join(absDir, "project.yaml"))
      ? path.join(absDir, "project.yaml")
      : path.join(absDir, "workspace.yaml");
  const rawConfig = cache.readYaml<SpaceConfig>(configPath);
  if (!rawConfig) {
    throw new Error(`No space.yaml, workspace.yaml, or project.yaml found in ${absDir}`);
  }
  return { configPath, config: rawConfig };
}

export function loadSpace(
  spaceDir: string,
  cache: IncrementalFileCache = defaultFileCache,
  options: LoadSpaceOptions = {},
): SpaceModel {
  const absDir = path.resolve(spaceDir);
  const problems: SpaceProblem[] = [];
  const includeHeavyEvidence = options.includeHeavyEvidence ?? true;

  const { configPath, config: rawConfig } = readSpaceConfig(absDir, cache);
  const cfgRes = validateWorkspaceFile(rawConfig);
  if (!cfgRes.valid) {
    problems.push({ severity: "error", code: "invalid_space_config", file: configPath, message: cfgRes.errors.join("; ") });
  }

  // Domains & Glossary
  const domainsPath = path.join(absDir, "domains.yaml");
  let domains: DomainDef[] = [];
  let glossary: readonly import("@groundwork/schema").GlossaryEntry[] = [];
  const rawDomains = cache.readYaml<DomainsFile>(domainsPath);
  if (rawDomains) {
    const dRes = validateDomainsFile(rawDomains);
    if (!dRes.valid) {
      problems.push({ severity: "error", code: "invalid_domains_yaml", file: domainsPath, message: dRes.errors.join("; ") });
    }
    domains = rawDomains.domains.map((d) => ({ ...d, id: qualifyId("domain", d.id) }));
    glossary = rawDomains.glossary ?? [];
  }

  // Systems
  const systems = loadSystemsDir(path.join(absDir, "systems"), cache, problems);

  // Externals (space-local + optional parent workspace shared/externals for multi-project spaces)
  const externalsById = new Map<string, LoadedExternal>();
  const parentSharedExternals = path.resolve(absDir, "..", "..", "shared", "externals");
  if (path.basename(path.dirname(absDir)) === "projects" && fs.existsSync(parentSharedExternals)) {
    for (const ext of loadExternalsDir(parentSharedExternals, cache, problems)) {
      externalsById.set(ext.id, ext);
    }
  }
  for (const ext of loadExternalsDir(path.join(absDir, "externals"), cache, problems)) {
    externalsById.set(ext.id, ext);
  }
  const externals = [...externalsById.values()].sort((a, b) => a.id.localeCompare(b.id));

  // Unassigned stores & topics
  const unassigned_stores: StoreFile[] = [];
  const unassignedStoresDir = path.join(absDir, "unassigned", "stores");
  for (const sf of listYamlFiles(unassignedStoresDir)) {
    const sPath = path.join(unassignedStoresDir, sf);
    const rawStore = cache.readYaml<StoreFile>(sPath);
    if (rawStore) {
      const res = validateStoreFile(rawStore);
      if (!res.valid) problems.push({ severity: "error", code: "invalid_store_yaml", file: sPath, message: res.errors.join("; ") });
      unassigned_stores.push(qualifyStore(rawStore));
    }
  }

  const unassigned_topics: TopicFile[] = [];
  const unassignedTopicsDir = path.join(absDir, "unassigned", "topics");
  for (const tf of listYamlFiles(unassignedTopicsDir)) {
    const tPath = path.join(unassignedTopicsDir, tf);
    const rawTopic = cache.readYaml<TopicFile>(tPath);
    if (rawTopic) {
      const res = validateTopicFile(rawTopic);
      if (!res.valid) problems.push({ severity: "error", code: "invalid_topic_yaml", file: tPath, message: res.errors.join("; ") });
      unassigned_topics.push(qualifyTopic(rawTopic));
    }
  }

  // Flows
  const flows = loadFlowsDir(path.join(absDir, "flows"), cache, problems);

  // Evidence
  const evidence: Record<string, RepoEvidence> = {};
  const evidenceDir = path.join(absDir, "evidence");
  for (const repoKey of listSubdirs(evidenceDir)) {
    const rDir = path.join(evidenceDir, repoKey);
    function readEvidence<T>(file: string): T | undefined {
      try {
        const value = cache.readJson<T>(file);
        if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) {
          throw new Error("Expected an evidence object");
        }
        return value;
      }
      catch (err) {
        problems.push({ severity: "error", code: "invalid_evidence_json", file,
          message: `Cannot read evidence: ${err instanceof Error ? err.message : String(err)}` });
        return undefined;
      }
    }
    const repoPin = readEvidence<RepositoryPin>(path.join(rDir, "repository.json"));
    if (!repoPin || !Array.isArray(repoPin.package_roots)) {
      problems.push({ severity: "error", code: "invalid_repository_json", file: path.join(rDir, "repository.json"),
        message: "Missing or unreadable repository pin. Scan coverage cannot be assessed." });
      continue;
    }
    const rpRes = validateCached(repoPin, validateRepositoryPin);
    if (!rpRes.valid) {
      problems.push({ severity: "error", code: "invalid_repository_json", file: path.join(rDir, "repository.json"), message: rpRes.errors.join("; ") });
    }
    let inventory = readEvidence<SurfaceInventory>(path.join(rDir, "inventory.json"));
    if (inventory) {
      const iRes = validateCached(inventory, validateSurfaceInventory);
      if (!iRes.valid) {
        problems.push({ severity: "error", code: "invalid_inventory_json", file: path.join(rDir, "inventory.json"), message: iRes.errors.join("; ") });
        if (!Array.isArray(inventory.surfaces) || iRes.errors.some(error => error.startsWith("/surfaces/"))) inventory = undefined;
      }
    }
    let anchors = readEvidence<CiteAnchorsFile>(path.join(rDir, "cite-anchors.json"));
    if (anchors) {
      const aRes = validateCached(anchors, validateCiteAnchors);
      if (!aRes.valid) {
        problems.push({ severity: "error", code: "invalid_cite_anchors", file: path.join(rDir, "cite-anchors.json"), message: aRes.errors.join("; ") });
        anchors = undefined;
      }
    }
    let structure = readEvidence<StructureEvidence>(path.join(rDir, "structure.json"));
    if (structure) {
      const sRes = validateCached(structure, validateStructureEvidence);
      if (!sRes.valid) {
        problems.push({ severity: "error", code: "invalid_structure_json", file: path.join(rDir, "structure.json"), message: sRes.errors.join("; ") });
        if (!Array.isArray(structure.packages) || sRes.errors.some(error => error.startsWith("/packages/"))) structure = undefined;
      }
    }
    let call_graph = includeHeavyEvidence
      ? readEvidence<CallGraphEvidence>(path.join(rDir, "call-graph.json"))
      : undefined;
    if (call_graph) {
      const cgRes = validateCached(call_graph, validateCallGraphEvidence);
      if (!cgRes.valid) {
        problems.push({ severity: "error", code: "invalid_call_graph_json", file: path.join(rDir, "call-graph.json"), message: cgRes.errors.join("; ") });
        if (!Array.isArray(call_graph.symbols) || cgRes.errors.some(error => error.startsWith("/symbols/"))) call_graph = undefined;
      }
    }
    let screens = includeHeavyEvidence
      ? readEvidence<ScreenBlueprintEvidence>(path.join(rDir, "screens.json"))
      : undefined;
    if (screens) {
      const scrRes = validateCached(screens, validateScreenBlueprintEvidence);
      if (!scrRes.valid) {
        problems.push({ severity: "error", code: "invalid_screens_json", file: path.join(rDir, "screens.json"), message: scrRes.errors.join("; ") });
        if (!Array.isArray(screens.screens) || scrRes.errors.some(error => error.startsWith("/screens/"))) screens = undefined;
      }
    }
    const artifacts = { inventory, structure, screens, call_graph, anchors };
    for (const key of Object.keys(artifacts)) {
      const name = key as keyof typeof artifacts;
      const artifact = artifacts[name];
      if (!artifact) continue;
      if ((artifact.commit && repoPin.commit && artifact.commit !== repoPin.commit) ||
          ("scanned_at" in artifact && artifact.scanned_at && repoPin.scanned_at && artifact.scanned_at !== repoPin.scanned_at)) {
        artifacts[name] = undefined;
        problems.push({ severity: "error", code: "mixed_scan_generation", file: rDir,
          message: `${name} and repository.json identify different scans. Refresh '${repoKey}' before using this evidence.` });
      }
    }
    evidence[repoKey] = {
      repo_key: repoKey,
      repository: repoPin,
      ...artifacts,
    };
  }

  // Design System (optional Space-level design-system/)
  const design_system = loadDesignSystemDir(absDir, cache);

  // Plans (v1 legacy)
  const plans = loadPlansDir(path.join(absDir, "plans"), cache, problems);

  // Initiatives & Capabilities (v2)
  const initiatives = loadInitiativesDir(path.join(absDir, "initiatives"), cache, problems);
  const capabilities = loadCapabilitiesDir(path.join(absDir, "capabilities"), cache, problems);

  return {
    root_dir: absDir,
    config: rawConfig,
    domains,
    glossary,
    ...(design_system ? { design_system } : {}),
    systems,
    externals,
    unassigned_stores,
    unassigned_topics,
    flows,
    evidence,
    plans,
    initiatives,
    capabilities,
    problems,
  };
}
