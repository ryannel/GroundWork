import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { apiObservationRole } from "@groundwork/schema";
import type { ContractsFile, StoreFile, TopicFile } from "@groundwork/schema";
import { matchesTriagePattern } from "./completeness.js";
import {
  scaffoldComponentHandlers,
  type ScaffoldSkippedTrigger,
  type UnmodeledScannedTrigger,
} from "./handlers-brief.js";
import { loadSpace } from "./loader.js";
import type { LoadedComponent, LoadedSystem, SpaceModel } from "./model.js";
import { resolveComponentEvidence } from "./orientation.js";
import {
  humanizeIdentifier,
  humanizeMessageName,
  synthesizeTopicMessageSummary,
} from "./plain-english.js";

export interface ComponentSyncResult {
  readonly component_id: string;
  readonly written: boolean;
  readonly tables_added: readonly string[];
  readonly store_file?: string;
  readonly topic_messages_added: readonly string[];
  readonly topic_file?: string;
  readonly subscriptions_linked: number;
  readonly trigger_additions: readonly UnmodeledScannedTrigger[];
  readonly promoted_contracts: number;
  readonly promoted_screens: number;
  readonly handlers_created: number;
  readonly handlers_skipped_untraced: readonly ScaffoldSkippedTrigger[];
  readonly handler_files: readonly {
    readonly file: string;
    readonly handlers_added: readonly string[];
  }[];
}

function slugify(raw: string, fallback = "item"): string {
  const s = raw
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return s || fallback;
}

function buildCite(
  file: string,
  lines: readonly [number, number] | undefined,
  resolved: ReturnType<typeof resolveComponentEvidence>,
  compSlug: string,
): string {
  return `${resolved.home_repo ?? compSlug}:${file}${lines ? `#L${lines[0]}` : ""}`;
}

function findMessageIdByChannel(model: SpaceModel, channel: string): string | undefined {
  const targetSurface = `topic:${channel}`;
  const targetSlug = slugify(channel);
  const exact = new Set<string>();
  const bySlug = new Set<string>();
  for (const sys of model.systems) {
    for (const top of sys.topics) {
      for (const message of top.messages ?? []) {
        if (message.surface === targetSurface || message.name === channel) exact.add(message.id);
        else if (!message.surface && message.id.split("/").pop()?.toLowerCase() === targetSlug) bySlug.add(message.id);
      }
    }
  }
  const matches = exact.size ? exact : bySlug;
  return matches.size === 1 ? [...matches][0] : undefined;
}

function syncComponentStoresAndTopics(
  model: SpaceModel,
  sys: LoadedSystem,
  comp: LoadedComponent,
  write: boolean,
): {
  tables_added: string[];
  store_file?: string;
  topic_messages_added: string[];
  topic_file?: string;
} {
  const resolved = resolveComponentEvidence(model, sys, comp);
  const triageRules = comp.component.triage ?? [];
  const isTriaged = (candidates: readonly (string | undefined)[]): boolean =>
    triageRules.some(
      (r) =>
        r.disposition !== "deferred" &&
        candidates.some((c) => Boolean(c) && matchesTriagePattern(c!, r.surface)),
    );

  // 1. Sync SQL / ORM tables into owned store YAML
  const ownedTables = new Set<string>();
  for (const st of sys.stores) {
    if (st.owner !== comp.id) continue;
    for (const rec of st.records ?? []) {
      if (rec.table) ownedTables.add(rec.table.toLowerCase());
      const slug = rec.id.split("/").pop()?.toLowerCase();
      if (slug) ownedTables.add(slug);
    }
  }

  const missingTableSurfaces = new Map<string, (typeof resolved.surfaces)[number]>();
  for (const s of resolved.surfaces) {
    if (s.kind !== "table") continue;
    const tbl = (typeof s.details?.table === "string" ? s.details.table : s.surface_id.replace(/^table:/, "")).trim();
    const key = tbl.toLowerCase();
    if (!key || ownedTables.has(key)) continue;
    if (key === "postgres-db" || key === "sql-db" || /entitytypeconfiguration$/i.test(key)) continue;
    if (s.symbol && /entitytypeconfiguration$/i.test(s.symbol)) continue;
    if (isTriaged([s.surface_id, `table:${tbl}`])) continue;
    const columns = s.details?.column_defs;
    if (!Array.isArray(columns) || !columns.length) continue;
    const previous = missingTableSurfaces.get(key)?.details?.column_defs;
    if (Array.isArray(previous) && previous.length >= columns.length) continue;
    missingTableSurfaces.set(key, s);
  }

  const tables_added: string[] = [];
  let store_file: string | undefined;

  const ownedDatabases = sys.stores.filter(st => st.owner === comp.id && st.form === "database");
  if (missingTableSurfaces.size > 0 && ownedDatabases.length <= 1) {
    const ownedDb = ownedDatabases[0];
    const storeSlug = ownedDb ? ownedDb.id.replace(/^store:/, "") : `${comp.slug}-db`;
    const targetPath = path.join(sys.dir, "stores", `${storeSlug}.yaml`);
    store_file = `stores/${storeSlug}.yaml`;

    const newRecords: Array<Record<string, unknown>> = [];
    for (const [, s] of [...missingTableSurfaces.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const tbl = (typeof s.details?.table === "string" ? s.details.table : s.surface_id.replace(/^table:/, "")).trim();
      const rawDefs = Array.isArray(s.details?.column_defs)
        ? (s.details.column_defs as Array<{ name: string; type?: string; required?: boolean; references?: string; notes?: string }>)
        : [];
      const fields =
        rawDefs.length > 0
          ? rawDefs.map((c) => ({
              id: c.name,
              name: c.name,
              type: String(c.type ?? "text").toLowerCase(),
              ...(c.required ? { required: true } : {}),
              ...(c.references ? { references: c.references } : {}),
              ...(c.notes ? { note: c.notes } : {}),
            }))
          : [];
      newRecords.push({
        id: tbl,
        name: humanizeIdentifier(tbl),
        kind: "record",
        table: tbl,
        summary: `Stores ${humanizeIdentifier(tbl).toLowerCase()} records.`,
        fields,
      });
      tables_added.push(tbl);
    }

    if (write && newRecords.length > 0) {
      let doc: Record<string, unknown>;
      if (fs.existsSync(targetPath)) {
        const parsed = yaml.load(fs.readFileSync(targetPath, "utf8")) as StoreFile | null;
        doc = parsed && typeof parsed === "object" ? { ...parsed } : {};
        const existing = Array.isArray(doc.records) ? [...(doc.records as unknown[])] : [];
        doc.records = [...existing, ...newRecords];
      } else {
        doc = {
          id: storeSlug,
          name: `${comp.component.name} Database`,
          form: "database",
          owner: comp.id,
          records: newRecords,
        };
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, yaml.dump(doc, { lineWidth: 120, noRefs: true }), "utf8");
    }
  }

  // 1b. Enrich existing owned database store records with scanned foreign-key `references`
  if (write) {
    const fkByTableCol = new Map<string, string>();
    for (const s of resolved.surfaces) {
      if (s.kind !== "table" || !Array.isArray(s.details?.column_defs)) continue;
      const tbl = String(s.details?.table ?? s.surface_id.replace(/^table:/, "")).split(".").pop()!.toLowerCase();
      for (const c of s.details.column_defs as Array<{ name: string; references?: string }>) {
        if (c.references) {
          fkByTableCol.set(`${tbl}|${c.name.toLowerCase()}`, c.references);
        }
      }
    }
    if (fkByTableCol.size > 0) {
      for (const st of sys.stores) {
        if (st.owner !== comp.id || st.form !== "database") continue;
        const stSlug = st.id.replace(/^store:/, "");
        const stPath = path.join(sys.dir, "stores", `${stSlug}.yaml`);
        if (!fs.existsSync(stPath)) continue;
        const parsed = yaml.load(fs.readFileSync(stPath, "utf8")) as Record<string, unknown> | null;
        if (!parsed || !Array.isArray(parsed.records)) continue;
        let updated = false;
        for (const rec of parsed.records as Array<Record<string, unknown>>) {
          const tbl = String(rec.table ?? rec.id ?? "").split(".").pop()!.toLowerCase();
          if (!Array.isArray(rec.fields)) continue;
          for (const f of rec.fields as Array<Record<string, unknown>>) {
            if (f.references) continue;
            const col = String(f.name ?? f.id ?? "").toLowerCase();
            const ref = fkByTableCol.get(`${tbl}|${col}`);
            if (ref) {
              f.references = ref;
              updated = true;
            }
          }
        }
        if (updated) {
          fs.writeFileSync(stPath, yaml.dump(parsed, { lineWidth: 120, noRefs: true }), "utf8");
        }
      }
    }
  }

  // 2. Sync published topic channels into owned topic YAML
  const ownedTopicSurfaces = new Set<string>();
  const ownedTopicSlugs = new Set<string>();
  for (const top of sys.topics) {
    if (top.owner !== comp.id) continue;
    for (const m of top.messages ?? []) {
      if (m.surface) ownedTopicSurfaces.add(m.surface);
      const slug = m.id.split("/").pop()?.toLowerCase();
      if (slug) ownedTopicSlugs.add(slug);
    }
  }

  const missingTopicSurfaces = new Map<string, (typeof resolved.surfaces)[number]>();
  for (const s of resolved.surfaces) {
    if (s.kind !== "topic" && s.facet !== "messages_published") continue;
    if (apiObservationRole(s) === "spec_only" || apiObservationRole(s) === "fixture") continue;
    const channel = (typeof s.details?.channel === "string" ? s.details.channel : s.surface_id.replace(/^topic:/, "")).trim();
    const slug = slugify(channel);
    if (!channel || ownedTopicSurfaces.has(s.surface_id) || ownedTopicSlugs.has(slug) || missingTopicSurfaces.has(slug)) {
      continue;
    }
    if (isTriaged([s.surface_id, `topic:${channel}`])) continue;
    missingTopicSurfaces.set(slug, s);
  }

  const topic_messages_added: string[] = [];
  let topic_file: string | undefined;

  if (missingTopicSurfaces.size > 0) {
    const ownedTopic = sys.topics.find((t) => t.owner === comp.id);
    const topicSlug = ownedTopic ? ownedTopic.id.replace(/^topic:/, "") : `${comp.slug}-events`;
    const targetPath = path.join(sys.dir, "topics", `${topicSlug}.yaml`);
    topic_file = `topics/${topicSlug}.yaml`;

    const newMessages: Array<Record<string, unknown>> = [];
    for (const [slug, s] of [...missingTopicSurfaces.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const channel = (typeof s.details?.channel === "string" ? s.details.channel : s.surface_id.replace(/^topic:/, "")).trim();
      const summary = synthesizeTopicMessageSummary(
        channel,
        typeof s.details?.summary === "string" ? s.details.summary : undefined,
      );
      const cite = buildCite(s.file, s.lines, resolved, comp.slug);
      newMessages.push({
        id: slug,
        name: humanizeMessageName(channel),
        semantics: "event",
        surface: s.surface_id,
        summary,
        cites: [cite],
      });
      topic_messages_added.push(slug);
    }

    if (write && newMessages.length > 0) {
      let doc: Record<string, unknown>;
      if (fs.existsSync(targetPath)) {
        const parsed = yaml.load(fs.readFileSync(targetPath, "utf8")) as TopicFile | null;
        doc = parsed && typeof parsed === "object" ? { ...parsed } : {};
        const existing = Array.isArray(doc.messages) ? [...(doc.messages as unknown[])] : [];
        doc.messages = [...existing, ...newMessages];
      } else {
        doc = {
          id: topicSlug,
          name: `${comp.component.name} Events`,
          form: "stream",
          owner: comp.id,
          messages: newMessages,
        };
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, yaml.dump(doc, { lineWidth: 120, noRefs: true }), "utf8");
    }
  }

  return {
    tables_added,
    ...(store_file ? { store_file } : {}),
    topic_messages_added,
    ...(topic_file ? { topic_file } : {}),
  };
}

function linkSubscriptionsToTopicMessages(
  model: SpaceModel,
  sys: LoadedSystem,
  comp: LoadedComponent,
  write: boolean,
): number {
  const contractsPath = path.join(comp.dir, "contracts.yaml");
  if (!fs.existsSync(contractsPath)) return 0;
  const parsed = yaml.load(fs.readFileSync(contractsPath, "utf8")) as ContractsFile | null;
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.subscriptions) || parsed.subscriptions.length === 0) {
    return 0;
  }

  let linked = 0;
  const newlyCreatedMsgs: Array<{ slug: string; rawChannel: string }> = [];
  const fallbackTopicSlug = `${comp.slug}-inbound-events`;

  const updatedSubs = parsed.subscriptions.map((sub) => {
    if (sub.message.startsWith("message:")) return sub;
    const resolved = findMessageIdByChannel(model, sub.message);
    if (resolved) {
      linked++;
      return { ...sub, message: resolved };
    }
    // Auto-create canonical topic message entry so synced subscriptions never leave dangling unresolved_ref
    const msgSlug = sub.message
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "event";
    newlyCreatedMsgs.push({ slug: msgSlug, rawChannel: sub.message });
    linked++;
    return { ...sub, message: `message:${fallbackTopicSlug}/${msgSlug}` };
  });

  if (write && newlyCreatedMsgs.length > 0) {
    const topicPath = path.join(sys.dir, "topics", `${fallbackTopicSlug}.yaml`);
    let doc: Record<string, unknown>;
    if (fs.existsSync(topicPath)) {
      const existing = yaml.load(fs.readFileSync(topicPath, "utf8")) as TopicFile | null;
      doc = existing && typeof existing === "object" ? { ...existing } : {};
    } else {
      doc = {
        id: fallbackTopicSlug,
        name: `${comp.component.name} Inbound Events`,
        form: "stream",
        owner: "unknown",
        messages: [],
      };
    }
    const existingMsgs = Array.isArray(doc.messages) ? [...(doc.messages as Array<Record<string, unknown>>)] : [];
    const seenIds = new Set(existingMsgs.map((m) => String(m.id ?? "").split("/").pop()));
    for (const nm of newlyCreatedMsgs) {
      if (seenIds.has(nm.slug)) continue;
      seenIds.add(nm.slug);
      existingMsgs.push({
        id: nm.slug,
        name: humanizeMessageName(nm.rawChannel),
        semantics: "event",
        summary: synthesizeTopicMessageSummary(nm.rawChannel),
      });
    }
    doc.messages = existingMsgs;
    fs.mkdirSync(path.dirname(topicPath), { recursive: true });
    fs.writeFileSync(topicPath, yaml.dump(doc, { lineWidth: 120, noRefs: true }), "utf8");
  }

  if (write && linked > 0) {
    const nextDoc = { ...parsed, subscriptions: updatedSubs };
    fs.writeFileSync(contractsPath, yaml.dump(nextDoc, { lineWidth: 120, noRefs: true }), "utf8");
  }
  return linked;
}

/**
 * Deterministically syncs a single component from scanned evidence (zero LLM):
 *   1. Promotes scanned SQL tables into owned `stores/*.yaml`
 *   2. Promotes scanned published topics into owned `topics/*.yaml`
 *   3. Promotes scanned routes/WS/subscriptions/jobs/screens into `contracts.yaml` / `screens.yaml`
 *   4. Links subscription messages to canonical `message:<topic>/<id>` IDs
 *   5. Scaffolds missing handlers into `handlers/<group>.yaml` with matched DB steps
 *
 * Merge-only: never overwrites existing records, messages, endpoints, screens, or handlers.
 */
export function syncComponentFromEvidence(
  model: SpaceModel,
  componentId: string,
  opts: { write?: boolean } = {},
): ComponentSyncResult | null {
  const write = Boolean(opts.write);
  let targetSys: LoadedSystem | undefined;
  let targetComp: LoadedComponent | undefined;
  for (const sys of model.systems) {
    const c = sys.components.find((x) => x.id === componentId);
    if (c) {
      targetSys = sys;
      targetComp = c;
      break;
    }
  }
  if (!targetSys || !targetComp) return null;

  const stRes = syncComponentStoresAndTopics(model, targetSys, targetComp, write);

  // Reload model if stores/topics were written so handler scaffolding sees the newly synced tables & topic messages
  const activeModel =
    write && (stRes.tables_added.length > 0 || stRes.topic_messages_added.length > 0)
      ? loadSpace(model.root_dir)
      : model;

  const scaffoldRes = scaffoldComponentHandlers(activeModel, componentId, { write });

  // The linker reads newly written subscriptions directly from contracts.yaml.
  // Its topic lookup already includes this component's refreshed messages.
  const subscriptions_linked = linkSubscriptionsToTopicMessages(activeModel, targetSys, targetComp, write);

  return {
    component_id: componentId,
    written: write,
    tables_added: stRes.tables_added,
    ...(stRes.store_file ? { store_file: stRes.store_file } : {}),
    topic_messages_added: stRes.topic_messages_added,
    ...(stRes.topic_file ? { topic_file: stRes.topic_file } : {}),
    subscriptions_linked,
    trigger_additions: scaffoldRes?.trigger_additions ?? [],
    promoted_contracts: scaffoldRes?.promoted_contracts ?? 0,
    promoted_screens: scaffoldRes?.promoted_screens ?? 0,
    handlers_created: scaffoldRes?.created_count ?? 0,
    handlers_skipped_untraced: scaffoldRes?.skipped_untraced ?? [],
    handler_files: scaffoldRes?.files ?? [],
  };
}

/** Deterministically syncs every runtime component in a space from scanned evidence. */
export function syncSpaceFromEvidence(
  model: SpaceModel,
  opts: { write?: boolean } = {},
): ComponentSyncResult[] {
  const results: ComponentSyncResult[] = [];
  let currentModel = model;
  const compIds = model.systems.flatMap((s) =>
    s.components.filter((c) => c.component.kind !== "module" && s.system.mapped !== false).map((c) => c.id),
  );
  for (const compId of compIds) {
    const res = syncComponentFromEvidence(currentModel, compId, opts);
    if (res) {
      results.push(res);
      if (opts.write && (res.tables_added.length || res.topic_messages_added.length || res.subscriptions_linked ||
          res.promoted_contracts || res.promoted_screens || res.handlers_created)) {
        currentModel = loadSpace(model.root_dir);
      }
    }
  }
  return results;
}
