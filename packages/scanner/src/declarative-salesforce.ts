import fs from "node:fs";
import path from "node:path";
import type { PackageRoot, SurfaceRecord } from "@groundwork/schema";
import { resolvePackageRoot } from "./package-roots.js";

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<${tag}>([^<]+)</${tag}>`));
  return m?.[1] ? decodeXmlEntities(m[1].trim()) : undefined;
}

/** Matches a direct child tag of the root Salesforce metadata element (2-4 spaces indent) before nested blocks. */
function extractTopLevelXmlTag(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`^[ \\t]{1,4}<${tag}>([^<]+)</${tag}>`, "m"));
  return m?.[1] ? decodeXmlEntities(m[1].trim()) : extractXmlTag(xml, tag);
}

function extractAllXmlTags(xml: string, tag: string): string[] {
  const out: string[] = [];
  const rx = new RegExp(`<${tag}>([^<]+)</${tag}>`, "g");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(xml)) !== null) {
    const val = m[1]?.trim();
    if (val) out.push(val);
  }
  return out;
}

function extractXmlBlock(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m?.[1];
}

function extractAllXmlBlocks(xml: string, tag: string): string[] {
  const out: string[] = [];
  const rx = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(xml)) !== null) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}

/**
 * Extracts Salesforce SObject schemas (`*.object-meta.xml`), Platform Events (`*__e.object-meta.xml`),
 * Global Value Sets (`*.globalValueSet-meta.xml`), and Flows (`*.flow-meta.xml`).
 */
export function extractSalesforceMetadataSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const base = path.basename(relFile);

  if (base.endsWith(".object-meta.xml")) {
    let raw: string;
    try {
      raw = fs.readFileSync(absFile, "utf8");
    } catch {
      return [];
    }
    const objName = base.replace(/\.object-meta\.xml$/i, "");
    if (!objName) return [];
    const label = extractXmlTag(raw, "label");
    const description = extractXmlTag(raw, "description");

    // Salesforce Platform Events end with `__e` -> emit as `topic` instead of `table`
    if (objName.endsWith("__e")) {
      return [
        {
          surface_id: `topic:${objName}`,
          kind: "topic",
          facet: "messages_published",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor: "salesforce-platform-event",
          file: relFile,
          symbol: objName,
          details: {
            channel: objName,
            broker: "salesforce-platform-event",
            ...(label ? { label } : {}),
            ...(description ? { summary: description.slice(0, 200) } : {}),
          },
        },
      ];
    }

    // Read sibling fields/*.field-meta.xml (SFDX / Gearset layout) for columns and Lookup/MasterDetail FKs
    const columnDefs: Array<{ name: string; type: string; required?: boolean; primary_key?: boolean; references?: string }> = [];
    const fieldsDir = path.join(path.dirname(absFile), "fields");
    if (fs.existsSync(fieldsDir)) {
      try {
        const fieldFiles = fs.readdirSync(fieldsDir).filter((f) => f.endsWith(".field-meta.xml")).sort();
        for (const ff of fieldFiles.slice(0, 150)) {
          try {
            const fRaw = fs.readFileSync(path.join(fieldsDir, ff), "utf8");
            const fName = extractXmlTag(fRaw, "fullName") ?? ff.replace(/\.field-meta\.xml$/i, "");
            const fType = extractXmlTag(fRaw, "type") ?? "Text";
            const fReq = extractXmlTag(fRaw, "required")?.toLowerCase() === "true";
            const refTo = extractXmlTag(fRaw, "referenceTo");
            columnDefs.push({
              name: fName,
              type: fType,
              ...(fReq ? { required: true } : {}),
              ...(refTo ? { references: `${refTo}.Id` } : {}),
            });
          } catch {
            // ignore unreadable field xml
          }
        }
      } catch {
        // ignore unreadable fields dir
      }
    }
    // Also check inline <fields> blocks (classic Metadata API .object format)
    if (columnDefs.length === 0 && raw.includes("<fields>")) {
      const fieldBlockRx = /<fields>([\s\S]*?)<\/fields>/gi;
      let fm: RegExpExecArray | null;
      while ((fm = fieldBlockRx.exec(raw)) !== null && columnDefs.length < 150) {
        const blk = fm[1]!;
        const fName = extractXmlTag(blk, "fullName");
        if (!fName) continue;
        const fType = extractXmlTag(blk, "type") ?? "Text";
        const fReq = extractXmlTag(blk, "required")?.toLowerCase() === "true";
        const refTo = extractXmlTag(blk, "referenceTo");
        columnDefs.push({
          name: fName,
          type: fType,
          ...(fReq ? { required: true } : {}),
          ...(refTo ? { references: `${refTo}.Id` } : {}),
        });
      }
    }
    if (columnDefs.length === 0) {
      // Standard Salesforce SObjects always carry Id + Name system fields even when only overrides exist in source
      columnDefs.push(
        { name: "Id", type: "Id", required: true, primary_key: true },
        { name: "Name", type: "Text" },
      );
    }

    return [
      {
        surface_id: `table:${objName}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "declarative_spec",
        extractor: "salesforce-sobject",
        file: relFile,
        symbol: objName,
        details: {
          table: objName,
          ...(label ? { label } : {}),
          ...(description ? { summary: description.slice(0, 200) } : {}),
          columns: columnDefs.map((c) => c.name),
          column_defs: columnDefs,
        },
      },
    ];
  }

  if (base.endsWith(".globalValueSet-meta.xml")) {
    let raw: string;
    try {
      raw = fs.readFileSync(absFile, "utf8");
    } catch {
      return [];
    }
    const setName = base.replace(/\.globalValueSet-meta\.xml$/i, "");
    if (!setName) return [];
    const masterLabel = extractXmlTag(raw, "masterLabel");
    const values = extractAllXmlTags(raw, "fullName");
    return [
      {
        surface_id: `table:valueset:${setName}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "declarative_spec",
        extractor: "salesforce-valueset",
        file: relFile,
        symbol: setName,
        details: {
          table: setName,
          ...(masterLabel ? { label: masterLabel } : {}),
          ...(values.length > 0 ? { values: values.slice(0, 50) } : {}),
          columns: ["value"],
          column_defs: [{ name: "value", type: "Picklist", required: true, primary_key: true }],
        },
      },
    ];
  }

  if (base.endsWith(".flow-meta.xml")) {
    let raw: string;
    try {
      raw = fs.readFileSync(absFile, "utf8");
    } catch {
      return [];
    }
    const status = extractXmlTag(raw, "status");
    if (status && /^(?:Obsolete|InvalidDraft)$/i.test(status)) return [];

    const flowName = base.replace(/\.flow-meta\.xml$/i, "");
    const label = extractTopLevelXmlTag(raw, "label");
    const description = extractTopLevelXmlTag(raw, "description");
    const processType = extractTopLevelXmlTag(raw, "processType");
    const startBlock = extractXmlBlock(raw, "start") ?? "";
    const triggerObj = extractXmlTag(startBlock, "object");
    const triggerType = extractXmlTag(startBlock, "triggerType");
    const recordTriggerType = extractXmlTag(startBlock, "recordTriggerType");
    const scheduleBlock = extractXmlBlock(startBlock, "schedule");
    const frequency = scheduleBlock ? extractXmlTag(scheduleBlock, "frequency") : undefined;
    const startTime = scheduleBlock ? extractXmlTag(scheduleBlock, "startTime") : undefined;

    const reads = new Set<string>();
    const writes = new Set<string>();
    for (const blk of extractAllXmlBlocks(raw, "recordLookups")) {
      const obj = extractXmlTag(blk, "object");
      if (obj) reads.add(obj);
    }
    for (const tag of ["recordCreates", "recordUpdates", "recordDeletes"]) {
      for (const blk of extractAllXmlBlocks(raw, tag)) {
        const obj = extractXmlTag(blk, "object");
        if (obj) writes.add(obj);
      }
    }

    const commonDetails: Record<string, unknown> = {
      ...(label ? { label } : {}),
      ...(description ? { summary: description.slice(0, 200) } : {}),
      ...(status ? { status } : {}),
      ...(processType ? { process_type: processType } : {}),
      ...(triggerObj ? { object: triggerObj } : {}),
      ...(triggerType ? { trigger_type: triggerType } : {}),
      ...(recordTriggerType ? { record_trigger_type: recordTriggerType } : {}),
      ...(reads.size > 0 ? { reads: [...reads].sort() } : {}),
      ...(writes.size > 0 ? { writes: [...writes].sort() } : {}),
    };

    if (scheduleBlock || triggerType === "Scheduled") {
      return [
        {
          surface_id: `job:flow:${flowName}`,
          kind: "job",
          facet: "jobs",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor: "salesforce-flow",
          file: relFile,
          symbol: flowName,
          details: {
            ...commonDetails,
            ...(frequency ? { every: frequency } : {}),
            ...(startTime ? { start_time: startTime } : {}),
          },
        },
      ];
    }

    if (triggerObj && triggerType) {
      return [
        {
          surface_id: `subscription:flow:${flowName}`,
          kind: "subscription",
          facet: "messages_consumed",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor: "salesforce-flow",
          file: relFile,
          symbol: flowName,
          details: {
            channel: `${triggerObj}:${recordTriggerType ?? triggerType}`,
            ...commonDetails,
          },
        },
      ];
    }

    if (reads.size > 0 || writes.size > 0) {
      return [
        {
          surface_id: `job:flow:${flowName}`,
          kind: "job",
          facet: "jobs",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor: "salesforce-flow",
          file: relFile,
          symbol: flowName,
          details: commonDetails,
        },
      ];
    }
  }

  return [];
}

const HIGH_SIGNAL_MDT_FIELD_RX =
  /(?:retention|ttl|expir|period|days|months|years|duration|interval|cron|schedule|frequency|batch|limit|status|decision|object|country|market|nsc|active|enabled)/i;

/**
 * Groups Salesforce Custom Metadata records (`<Type>.<Record>.md-meta.xml`) by metadata type
 * into one compact `table` surface per type, preserving record counts, field names, and distinct
 * values for retention/schedule/config fields without flooding inventory.
 */
export function extractSalesforceCustomMetadataSummaries(
  repoDir: string,
  allFiles: readonly string[],
  packageRoots: readonly PackageRoot[],
): SurfaceRecord[] {
  interface MdtGroup {
    pkgRoot: string;
    firstFile: string;
    recordCount: number;
    sampleRecords: string[];
    fields: Set<string>;
    fieldValues: Map<string, Set<string>>;
  }

  const groups = new Map<string, MdtGroup>();

  for (const absFile of allFiles) {
    const base = path.basename(absFile);
    if (!base.endsWith(".md-meta.xml")) continue;
    const stem = base.slice(0, -".md-meta.xml".length);
    const dotIdx = stem.indexOf(".");
    if (dotIdx <= 0) continue;
    const typeName = stem.slice(0, dotIdx);
    const recName = stem.slice(dotIdx + 1);
    const relFile = path.relative(repoDir, absFile);

    let grp = groups.get(typeName);
    if (!grp) {
      grp = {
        pkgRoot: resolvePackageRoot(relFile, packageRoots),
        firstFile: relFile,
        recordCount: 0,
        sampleRecords: [],
        fields: new Set(),
        fieldValues: new Map(),
      };
      groups.set(typeName, grp);
    }

    grp.recordCount++;
    if (grp.sampleRecords.length < 10) grp.sampleRecords.push(recName);

    let raw: string;
    try {
      raw = fs.readFileSync(absFile, "utf8");
    } catch {
      continue;
    }

    for (const valBlk of extractAllXmlBlocks(raw, "values")) {
      const field = extractXmlTag(valBlk, "field");
      if (!field) continue;
      grp.fields.add(field);
      if (HIGH_SIGNAL_MDT_FIELD_RX.test(field)) {
        const val = valBlk.match(/<value[^>]*>([^<]+)<\/value>/)?.[1]?.trim();
        if (val) {
          let set = grp.fieldValues.get(field);
          if (!set) {
            set = new Set();
            grp.fieldValues.set(field, set);
          }
          if (set.size < 25) set.add(val);
        }
      }
    }
  }

  const surfaces: SurfaceRecord[] = [];
  for (const [typeName, grp] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const configValues: Record<string, string[]> = {};
    for (const [f, vals] of grp.fieldValues.entries()) {
      if (vals.size > 0) configValues[f] = [...vals].sort();
    }
    const sortedFields = [...grp.fields].sort();
    const colDefs = sortedFields.length > 0
      ? sortedFields.map((f) => ({ name: f, type: "Metadata" }))
      : [{ name: "DeveloperName", type: "Text", required: true, primary_key: true }, { name: "Label", type: "Text" }];
    surfaces.push({
      surface_id: `table:mdt:${typeName}`,
      kind: "table",
      facet: "stores",
      package_root: grp.pkgRoot,
      denominator: "declarative_spec",
      extractor: "salesforce-custom-metadata",
      file: grp.firstFile,
      symbol: `${typeName}__mdt`,
      details: {
        table: `${typeName}__mdt`,
        store_kind: "custom_metadata",
        record_count: grp.recordCount,
        fields: sortedFields,
        columns: colDefs.map((c) => c.name),
        column_defs: colDefs,
        sample_records: grp.sampleRecords,
        ...(Object.keys(configValues).length > 0 ? { config_values: configValues } : {}),
      },
    });
  }

  return surfaces;
}
