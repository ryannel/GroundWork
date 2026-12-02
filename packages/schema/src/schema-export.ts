import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AnySchema } from "ajv";
import {
  componentFileSchema,
  contractsFileSchema,
  domainsFileSchema,
  externalFileSchema,
  flowFileSchema,
  handlersFileSchema,
  orientationFileSchema,
  screensFileSchema,
  storeFileSchema,
  systemFileSchema,
  topicFileSchema,
  workspaceFileSchema,
  workspacePointerSchema,
} from "./model-schemas.js";
import { ENTITY_PREFIXES } from "./ids.js";

export interface SchemaCatalogEntry {
  readonly filename: string;
  readonly yamlPath: string;
  readonly schema: AnySchema;
}

export const MODEL_SCHEMA_CATALOG: readonly SchemaCatalogEntry[] = [
  { filename: "workspace.schema.json", yamlPath: "space.yaml / workspace.yaml", schema: workspaceFileSchema },
  { filename: "workspace-pointer.schema.json", yamlPath: ".groundwork.yaml", schema: workspacePointerSchema },
  { filename: "domains.schema.json", yamlPath: "domains.yaml", schema: domainsFileSchema },
  { filename: "system.schema.json", yamlPath: "systems/<system>/system.yaml", schema: systemFileSchema },
  { filename: "component.schema.json", yamlPath: "systems/<system>/components/<component>/component.yaml", schema: componentFileSchema },
  { filename: "contracts.schema.json", yamlPath: "systems/<system>/components/<component>/contracts.yaml", schema: contractsFileSchema },
  { filename: "handlers.schema.json", yamlPath: "systems/<system>/components/<component>/handlers/*.yaml", schema: handlersFileSchema },
  { filename: "screens.schema.json", yamlPath: "systems/<system>/components/<component>/screens.yaml", schema: screensFileSchema },
  { filename: "orientation.schema.json", yamlPath: "systems/<system>/components/<component>/orientation.yaml", schema: orientationFileSchema },
  { filename: "store.schema.json", yamlPath: "systems/<system>/stores/<store>.yaml", schema: storeFileSchema },
  { filename: "topic.schema.json", yamlPath: "systems/<system>/topics/<topic>.yaml", schema: topicFileSchema },
  { filename: "external.schema.json", yamlPath: "externals/<external>/external.yaml", schema: externalFileSchema },
  { filename: "flow.schema.json", yamlPath: "flows/<flow>.yaml", schema: flowFileSchema },
];

/** Write all authored YAML JSON Schemas to `outDir` (for editor autocomplete via yaml-language-server). */
export function exportJsonSchemas(outDir: string): string[] {
  mkdirSync(outDir, { recursive: true });
  const written: string[] = [];
  for (const entry of MODEL_SCHEMA_CATALOG) {
    const target = join(outDir, entry.filename);
    const doc = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      ...(entry.schema as Record<string, unknown>),
    };
    writeFileSync(target, JSON.stringify(doc, null, 2) + "\n", "utf8");
    written.push(target);
  }
  return written;
}

function summarizeSchemaType(prop: Record<string, unknown>): string {
  if (Array.isArray(prop.enum)) return (prop.enum as unknown[]).map((v) => `\`${String(v)}\``).join(" \\| ");
  if (prop.const !== undefined) return `\`${String(prop.const)}\``;
  if (prop.type === "array") {
    const items = prop.items as Record<string, unknown> | undefined;
    if (items?.type === "string") return "`string[]`";
    if (items?.type === "object") return "`object[]`";
    return "`array`";
  }
  if (prop.type === "object") return "`object`";
  if (typeof prop.type === "string") return `\`${prop.type}\``;
  if (Array.isArray(prop.oneOf)) return "`oneOf`";
  if (Array.isArray(prop.anyOf)) return "`anyOf`";
  return "`any`";
}

/** Generate a single-page Markdown schema reference directly from the live Ajv JSON Schemas. */
export function generateSchemaMarkdown(): string {
  const lines: string[] = [];
  lines.push("# GroundWork YAML Schema Reference");
  lines.push("");
  lines.push("> Auto-generated from `@groundwork/schema` (`packages/schema/src/model-schemas.ts`). Do not edit by hand; run `groundwork schema docs` to regenerate.");
  lines.push("");
  lines.push("## Canonical ID Grammar");
  lines.push("");
  lines.push("- **Local slugs** inside a file: lowercase kebab-case (`[a-z0-9][a-z0-9-]*`), e.g. `orders-api`, `create-lead`.");
  lines.push("- **Cross-file references** are always **fully qualified** `<prefix>:<path>`:");
  lines.push(`  - Prefixes: ${ENTITY_PREFIXES.map((p) => `\`${p}:\``).join(", ")}`);
  lines.push("  - Examples: `domain:leads`, `service:leads-api`, `endpoint:leads-api/http/create-lead`, `schema:leads-db/lead`, `message:lead-events/lead-created`, `job:sf-emea-gearset/retention-calc`, `external:salesforce-crm`.");
  lines.push("- **Citations (`cites`)**:");
  lines.push("  - Code string: `\"<repo-key>:<path>#L<start>-L<end>\"` (always include repo key and file path; avoid `cite_base` + `#L` fragments).");
  lines.push("  - Structured objects: `{ code, symbol? }`, `{ evidence }`, `{ doc, title, retrieved_at }`, `{ catalog, source, ref, snapshot_at }`.");
  lines.push("");
  lines.push("## File Layout");
  lines.push("");
  lines.push("| File | JSON Schema | Purpose |");
  lines.push("| --- | --- | --- |");
  for (const entry of MODEL_SCHEMA_CATALOG) {
    const obj = entry.schema as Record<string, unknown>;
    const desc = typeof obj.description === "string" ? obj.description : "";
    lines.push(`| \`${entry.yamlPath}\` | \`schemas/${entry.filename}\` | ${desc} |`);
  }
  lines.push("");
  lines.push("## Key Conventions");
  lines.push("");
  lines.push("- **YAML 1.1 safety:** Use `trigger:` (not `on:`) in `handlers/*.yaml` so PyYAML/YAML 1.1 parsers never coerce `on` into boolean `true`.");
  lines.push("- **Explicit scaffold status:** Generated handler stubs set `status: scaffold` and `steps: []`. Replace with `status: traced` (or `verified`) once steps are traced from source code.");
  lines.push("- **One effect per step:** A `HandlerStep` may declare at most one effect key (`read`, `write`, `call`, `unresolved_call`, `publish`, `run`, `wait`, `return`).");
  lines.push("- **Implicit store inference:** `read: schema:<store>/<record>` and `write: schema:<store>/<record>` automatically infer `from:` / `to:` as `store:<store>` when omitted.");
  lines.push("- **Domain discovery & governance:** Use `aka:` aliases, `domains.yaml` `glossary:`, and entity-level `data_classes:` + `retention:` on stores, records, topics, and messages.");
  lines.push("");
  lines.push("## File Schemas");
  lines.push("");

  for (const entry of MODEL_SCHEMA_CATALOG) {
    const obj = entry.schema as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title : entry.filename;
    const desc = typeof obj.description === "string" ? obj.description : "";
    const required = new Set(Array.isArray(obj.required) ? (obj.required as string[]) : []);
    const props = (obj.properties ?? {}) as Record<string, Record<string, unknown>>;

    lines.push(`### ${title} (\`${entry.yamlPath}\`)`);
    lines.push("");
    if (desc) {
      lines.push(desc);
      lines.push("");
    }
    lines.push("| Field | Type | Required | Description |");
    lines.push("| --- | --- | --- | --- |");
    for (const [key, prop] of Object.entries(props)) {
      const req = required.has(key) ? "yes" : "no";
      const typeStr = summarizeSchemaType(prop);
      const propDesc = typeof prop.description === "string" ? prop.description : "";
      lines.push(`| \`${key}\` | ${typeStr} | ${req} | ${propDesc} |`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
