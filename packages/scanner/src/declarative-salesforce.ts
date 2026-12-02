import fs from "node:fs";
import path from "node:path";
import type { SurfaceRecord } from "@groundwork/schema";

function extractXmlTag(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<${tag}>([^<]+)</${tag}>`));
  return m?.[1]?.trim();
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

/**
 * Extracts Salesforce SObject schemas (`*.object-meta.xml`) and Global Value Sets
 * (`*.globalValueSet-meta.xml`) as deterministic `table` surfaces.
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
        },
      },
    ];
  }

  return [];
}
