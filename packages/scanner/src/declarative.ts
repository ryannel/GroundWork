import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { isApiFixtureFile } from "@groundwork/schema";
import type { PackageRoot, SurfaceRecord } from "@groundwork/schema";
import { extractApiSpecSurfaces, isApiSpecExtension } from "./declarative-api-specs.js";
import {
  applySqlAlterColumnsToSurfaces,
  applySqlForeignKeysToSurfaces,
  deduplicateSqlDdlSurfaces,
  detectSqlDialectFromPath,
  extractAvroSchemaSurfaces,
  extractOcelotGatewaySurfaces,
  extractPrismaSchemaSurfaces,
  extractSqlAlterColumns,
  extractSqlAlterForeignKeys,
  extractSqlDdlSurfaces,
  type SqlAlterColumnClause,
  type SqlForeignKeyClause,
} from "./declarative-data-and-gateway.js";
import { extractK8sAndHelmSurfaces } from "./declarative-k8s.js";
import {
  extractSalesforceCustomMetadataSummaries,
  extractSalesforceMetadataSurfaces,
} from "./declarative-salesforce.js";
import {
  extractTerraformDirectorySurfaces,
  type TerraformDirFile,
} from "./declarative-terraform.js";
import { resolvePackageRoot } from "./package-roots.js";
import {
  classifyCloudStorageHost,
  classifyStorageConnection,
  storageDetailsFields,
  type StorageClassification,
} from "./storage-classifier.js";

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

function stripJsonc(raw: string): string {
  // Strip UTF-8 BOM, // line comments, /* block comments */, and trailing commas outside strings
  const text = raw.replace(/^\uFEFF/, "");
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      if (i < text.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function parseStructuredDoc(absFile: string): Record<string, unknown> | undefined {
  const ext = path.extname(absFile).toLowerCase();
  try {
    const raw = fs.readFileSync(absFile, "utf8");
    const parsed = ext === ".json" || ext === ".nswag" ? JSON.parse(stripJsonc(raw)) : yaml.load(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

interface ExtractedField {
  readonly name: string;
  readonly type: string;
  readonly required?: boolean;
  readonly description?: string;
}

function resolveRef(doc: Record<string, unknown>, schema: unknown, depth = 0): Record<string, unknown> | undefined {
  if (!schema || typeof schema !== "object" || depth > 6) return undefined;
  const obj = schema as Record<string, unknown>;
  if (typeof obj.$ref === "string" && obj.$ref.startsWith("#/")) {
    const parts = obj.$ref.slice(2).split("/");
    let cur: unknown = doc;
    for (const p of parts) {
      if (cur && typeof cur === "object" && p in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[p];
      } else {
        return undefined;
      }
    }
    return resolveRef(doc, cur, depth + 1);
  }
  return obj;
}

function describeSchemaType(doc: Record<string, unknown>, raw: unknown): string {
  const s = resolveRef(doc, raw);
  if (!s) return "any";
  if (Array.isArray(s.type)) return s.type.join(" | ");
  if (s.type === "array") {
    return `${describeSchemaType(doc, s.items)}[]`;
  }
  if (typeof s.format === "string" && typeof s.type === "string") {
    return `${s.type} (${s.format})`;
  }
  if (Array.isArray(s.enum)) {
    return `enum(${s.enum.slice(0, 4).map(String).join(" | ")}${s.enum.length > 4 ? " | …" : ""})`;
  }
  if (typeof s.type === "string") return s.type;
  if (s.properties) return "object";
  if (Array.isArray(s.anyOf)) return s.anyOf.slice(0, 3).map((x) => describeSchemaType(doc, x)).join(" | ");
  if (Array.isArray(s.oneOf)) return s.oneOf.slice(0, 3).map((x) => describeSchemaType(doc, x)).join(" | ");
  return "object";
}

function extractSchemaFields(doc: Record<string, unknown>, raw: unknown): ExtractedField[] {
  const s = resolveRef(doc, raw);
  if (!s) return [];
  if (s.type === "array" && s.items) {
    return extractSchemaFields(doc, s.items);
  }
  const props = s.properties;
  if (!props || typeof props !== "object") return [];
  const reqSet = new Set(Array.isArray(s.required) ? s.required.map(String) : []);
  const fields: ExtractedField[] = [];
  for (const [name, propSchema] of Object.entries(props as Record<string, unknown>).slice(0, 24)) {
    const resolved = resolveRef(doc, propSchema);
    fields.push({
      name,
      type: describeSchemaType(doc, propSchema),
      required: reqSet.has(name),
      ...(typeof resolved?.description === "string" ? { description: resolved.description.slice(0, 140) } : {}),
    });
  }
  return fields;
}

const CLIENT_SPEC_DIR_RX = /(^|\/)(?:[^/]*(?:provider|proxy|proxies|client|sdk|integration)s?|openapis?)\//i;
const TEST_SPEC_DIR_RX = /(^|\/)([^/]*\.tests?|testcommon|testproducer|fixtures?|mocks?|__mocks__)\//i;

function isFrontendClientOpenApiSpec(normRel: string, absFile?: string): boolean {
  if (!absFile || !/(?:^|\/)src\/api\/[^/]+\//i.test(normRel)) return false;
  try {
    let dir = path.dirname(absFile);
    for (let depth = 0; depth < 6; depth++) {
      const pkgPath = path.join(dir, "package.json");
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
        };
        const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
        const hasFrontend =
          "react" in deps || "vue" in deps || "@angular/core" in deps || "svelte" in deps || "vite" in deps || "react-scripts" in deps || "next" in deps;
        const hasBackend =
          "express" in deps || "fastify" in deps || "hono" in deps || "koa" in deps || "@nestjs/core" in deps;
        return hasFrontend && !hasBackend;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // ignore
  }
  return false;
}

function dirHasAspNetController(dir: string): boolean {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".cs")) {
        const text = fs.readFileSync(path.join(dir, entry.name), "utf8");
        if (/\[ApiController\]|\b:\s*(?:ControllerBase|Controller)\b/.test(text)) return true;
      } else if (entry.isDirectory() && entry.name.toLowerCase() === "controllers") {
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

function isCsprojOpenApiClientDir(absFile: string): boolean {
  try {
    const fileName = path.basename(absFile).toLowerCase();
    const specDir = path.dirname(absFile);
    let dir = specDir;
    for (let depth = 0; depth < 2; depth++) {
      const entries = fs.readdirSync(dir);
      for (const e of entries) {
        if (e.endsWith(".csproj")) {
          const text = fs.readFileSync(path.join(dir, e), "utf8");
          // 1. Explicit <OpenApiReference Include="...fileName...">
          const refRx = /<OpenApiReference\b[^>]*Include\s*=\s*["']([^"']+)["']/gi;
          let rm: RegExpExecArray | null;
          while ((rm = refRx.exec(text)) !== null) {
            const normalized = rm[1]!.replace(/\\/g, "/").toLowerCase();
            if (normalized === fileName || normalized.endsWith(`/${fileName}`)) return true;
          }
          // 2. Non-Web SDK library project in the exact spec directory referencing client-only OpenAPI codegen packages
          if (depth === 0) {
            const isWebOrHostSdk = /<Project\b[^>]*Sdk\s*=\s*["']Microsoft\.NET\.Sdk\.(?:Web|Worker)["']/i.test(text);
            const hasClientCodegenPkg =
              /<PackageReference\b[^>]*Include\s*=\s*["'](?:NSwag\.ApiDescription\.Client|Microsoft\.Extensions\.ApiDescription\.Client)["']/i.test(
                text,
              );
            if (!isWebOrHostSdk && hasClientCodegenPkg && !dirHasAspNetController(dir)) {
              return true;
            }
          }
        } else if (e.endsWith(".nswag")) {
          // 3. Sibling .nswag generating a C# client from this spec file
          const doc = parseStructuredDoc(path.join(dir, e));
          const codeGens = doc?.codeGenerators as Record<string, unknown> | undefined;
          const hasCSharpClient = Boolean(codeGens?.openApiToCSharpClient && typeof codeGens.openApiToCSharpClient === "object");
          const hasCSharpController = Boolean(
            codeGens?.openApiToCSharpController && typeof codeGens.openApiToCSharpController === "object",
          );
          if (hasCSharpClient && !hasCSharpController) {
            const docGen = doc?.documentGenerator as Record<string, unknown> | undefined;
            const fromDoc = docGen?.fromDocument as Record<string, unknown> | undefined;
            const rawUrl = typeof fromDoc?.url === "string" ? fromDoc.url.replace(/\\/g, "/").toLowerCase() : "";
            if (rawUrl && (rawUrl === fileName || rawUrl.endsWith(`/${fileName}`))) {
              return true;
            }
          }
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // ignore
  }
  return false;
}

function isClientOpenApiSpecPath(relFile: string, absFile?: string): boolean {
  const norm = relFile.replace(/\\/g, "/");
  if (TEST_SPEC_DIR_RX.test(norm)) return false;
  if (CLIENT_SPEC_DIR_RX.test(norm)) return true;
  if (isFrontendClientOpenApiSpec(norm, absFile)) return true;
  if (absFile && isCsprojOpenApiClientDir(absFile)) return true;
  return false;
}

function looksLikeOpenApiOrAsyncApiFile(absFile: string): boolean {
  try {
    const fd = fs.openSync(absFile, "r");
    const buf = Buffer.alloc(512);
    const bytesRead = fs.readSync(fd, buf, 0, 512, 0);
    fs.closeSync(fd);
    const head = buf.toString("utf8", 0, bytesRead);
    return /["']?(?:openapi|swagger|asyncapi)["']?\s*:/i.test(head);
  } catch {
    return false;
  }
}

function extractOpenApiSurfaces(
  doc: Record<string, unknown>,
  relFile: string,
  pkgRoot: string,
  absFile?: string,
): SurfaceRecord[] {
  const version =
    typeof doc.openapi === "string"
      ? `openapi-${doc.openapi}`
      : typeof doc.swagger === "string"
        ? `swagger-${doc.swagger}`
        : undefined;
  if (!version) return [];
  const isClientSpec = isClientOpenApiSpecPath(relFile, absFile);
  const specTitle =
    doc.info && typeof doc.info === "object" && typeof (doc.info as Record<string, unknown>).title === "string"
      ? String((doc.info as Record<string, unknown>).title)
      : undefined;

  const pathsObj = doc.paths;
  if (!pathsObj || typeof pathsObj !== "object") return [];

  const surfaces: SurfaceRecord[] = [];
  for (const [routePath, methodsObj] of Object.entries(pathsObj as Record<string, unknown>)) {
    if (!methodsObj || typeof methodsObj !== "object") continue;
    const pathParams = Array.isArray((methodsObj as Record<string, unknown>).parameters)
      ? ((methodsObj as Record<string, unknown>).parameters as unknown[])
      : [];

    for (const [method, opObj] of Object.entries(methodsObj as Record<string, unknown>)) {
      const m = method.toLowerCase();
      if (!HTTP_METHODS.has(m)) continue;
      const op = (opObj && typeof opObj === "object" ? opObj : {}) as Record<string, unknown>;
      const upper = m.toUpperCase();

      // Parameters (path, query, header)
      const rawParams = [...pathParams, ...(Array.isArray(op.parameters) ? (op.parameters as unknown[]) : [])];
      const parameters = rawParams
        .map((p) => resolveRef(doc, p))
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p.name === "string"))
        .map((p) => ({
          name: String(p.name),
          in: String(p.in ?? "query"),
          required: Boolean(p.required || p.in === "path"),
          type: describeSchemaType(doc, p.schema),
          ...(typeof p.description === "string" ? { description: p.description.slice(0, 140) } : {}),
        }));

      // Request body
      let requestBody: { content_type: string; required: boolean; fields: ExtractedField[] } | undefined;
      const rb = resolveRef(doc, op.requestBody);
      if (rb && rb.content && typeof rb.content === "object") {
        const contentEntries = Object.entries(rb.content as Record<string, unknown>);
        const jsonEntry =
          contentEntries.find(([ct]) => ct.includes("json")) ?? contentEntries[0];
        if (jsonEntry) {
          const [ct, mediaObj] = jsonEntry;
          const schema = mediaObj && typeof mediaObj === "object" ? (mediaObj as Record<string, unknown>).schema : undefined;
          requestBody = {
            content_type: ct,
            required: Boolean(rb.required),
            fields: extractSchemaFields(doc, schema),
          };
        }
      }

      // Responses
      const responses: Array<{ status: string; description: string; content_type?: string; fields?: ExtractedField[] }> = [];
      if (op.responses && typeof op.responses === "object") {
        for (const [status, respRaw] of Object.entries(op.responses as Record<string, unknown>).slice(0, 8)) {
          const resp = resolveRef(doc, respRaw);
          if (!resp) continue;
          let ct: string | undefined;
          let fields: ExtractedField[] | undefined;
          if (resp.content && typeof resp.content === "object") {
            const entries = Object.entries(resp.content as Record<string, unknown>);
            const jsonEntry = entries.find(([k]) => k.includes("json")) ?? entries[0];
            if (jsonEntry) {
              ct = jsonEntry[0];
              const schema =
                jsonEntry[1] && typeof jsonEntry[1] === "object"
                  ? (jsonEntry[1] as Record<string, unknown>).schema
                  : undefined;
              const extracted = extractSchemaFields(doc, schema);
              if (extracted.length > 0) fields = extracted;
            }
          }
          responses.push({
            status,
            description: typeof resp.description === "string" ? resp.description.slice(0, 140) : "",
            ...(ct ? { content_type: ct } : {}),
            ...(fields ? { fields } : {}),
          });
        }
      }

      const tags = Array.isArray(op.tags) ? op.tags.map(String) : undefined;
      const security = Array.isArray(op.security)
        ? op.security.flatMap((s) => (s && typeof s === "object" ? Object.keys(s as Record<string, unknown>) : []))
        : undefined;

      if (isClientSpec) {
        surfaces.push({
          surface_id: `outbound:${upper}:${routePath}@${relFile}`,
          kind: "outbound_call",
          facet: "outbound_calls",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor: version,
          file: relFile,
          details: {
            method: upper,
            path: routePath,
            client_kind: "openapi-client-spec",
            ...(specTitle ? { spec_title: specTitle } : {}),
            ...(typeof op.operationId === "string" ? { operation_id: op.operationId } : {}),
            ...(typeof op.summary === "string" ? { summary: op.summary } : {}),
          },
        });
      } else {
        surfaces.push({
          surface_id: `route:${upper}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor: version,
          file: relFile,
          details: {
            method: upper,
            path: routePath,
            ...(typeof op.operationId === "string" ? { operation_id: op.operationId } : {}),
            ...(typeof op.summary === "string" ? { summary: op.summary } : {}),
            ...(typeof op.description === "string" ? { description: op.description.slice(0, 300) } : {}),
            ...(tags && tags.length > 0 ? { tags } : {}),
            ...(security && security.length > 0 ? { security } : {}),
            ...(parameters.length > 0 ? { parameters } : {}),
            ...(requestBody ? { request_body: requestBody } : {}),
            ...(responses.length > 0 ? { responses } : {}),
          },
        });
      }
    }
  }
  return surfaces;
}

function isAsyncApiWsDocument(doc: Record<string, unknown>, relFile: string): boolean {
  if (/(?:^|[-_./])ws(?:[-_./]|$)/i.test(relFile)) return true;
  if (doc.servers && typeof doc.servers === "object") {
    for (const srv of Object.values(doc.servers as Record<string, unknown>)) {
      if (srv && typeof srv === "object") {
        const proto = String((srv as Record<string, unknown>).protocol ?? "").toLowerCase();
        const url = String((srv as Record<string, unknown>).url ?? (srv as Record<string, unknown>).host ?? "").toLowerCase();
        if (proto === "ws" || proto === "wss" || proto === "websocket" || url.startsWith("ws://") || url.startsWith("wss://")) {
          return true;
        }
      }
    }
  }
  return false;
}

function isWsChannelName(channelName: string): boolean {
  return /^\/?(?:ws|websocket)(?:\/|$)/i.test(channelName.trim());
}

function extractAsyncApiSurfaces(
  doc: Record<string, unknown>,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  if (typeof doc.asyncapi !== "string") return [];
  const asyncVersion = doc.asyncapi.trim();
  const isV2 = asyncVersion.startsWith("2.");
  const extractor = `asyncapi-${asyncVersion}`;
  const channels = doc.channels;
  if (!channels || typeof channels !== "object") return [];

  const isWsDoc = isAsyncApiWsDocument(doc, relFile);

  const surfaces: SurfaceRecord[] = [];
  const emittedChannels = new Set<string>();

  // AsyncAPI v3: operations map references channels via { $ref: "#/channels/<name>" } and action: "send" | "receive"
  const operations = doc.operations;
  if (operations && typeof operations === "object") {
    for (const [opName, opObj] of Object.entries(operations as Record<string, unknown>)) {
      const op = (opObj && typeof opObj === "object" ? opObj : {}) as Record<string, unknown>;
      const action = typeof op.action === "string" ? op.action.toLowerCase() : "";
      const chRef = op.channel && typeof op.channel === "object" ? (op.channel as Record<string, unknown>).$ref : undefined;
      let channelName = opName;
      if (typeof chRef === "string" && chRef.startsWith("#/channels/")) {
        const key = decodeURIComponent(chRef.slice("#/channels/".length));
        const chDef = (channels as Record<string, unknown>)[key] as Record<string, unknown> | undefined;
        channelName = (typeof chDef?.address === "string" && chDef.address) ? chDef.address : key;
      }
      if (isWsDoc || isWsChannelName(channelName)) {
        const id = `ws:${channelName}`;
        if (!emittedChannels.has(id)) {
          emittedChannels.add(id);
          surfaces.push({
            surface_id: id,
            kind: "ws_channel",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor,
            file: relFile,
            details: { channel: channelName, operation: opName },
          });
        }
        continue;
      }
      if (action === "send") {
        const id = `topic:${channelName}`;
        if (!emittedChannels.has(id)) {
          emittedChannels.add(id);
          surfaces.push({
            surface_id: id,
            kind: "topic",
            facet: "messages_published",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor,
            file: relFile,
            details: { channel: channelName, operation: opName },
          });
        }
      } else if (action === "receive") {
        const id = `subscription:${channelName}`;
        if (!emittedChannels.has(id)) {
          emittedChannels.add(id);
          surfaces.push({
            surface_id: id,
            kind: "subscription",
            facet: "messages_consumed",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor,
            file: relFile,
            details: { channel: channelName, operation: opName },
          });
        }
      }
    }
    if (surfaces.length > 0) return surfaces;
  }

  for (const [channelName, chObj] of Object.entries(channels as Record<string, unknown>)) {
    const ch = (chObj && typeof chObj === "object" ? chObj : {}) as Record<string, unknown>;
    const resolvedChannel = (typeof ch.address === "string" && ch.address) ? ch.address : channelName;
    if (isWsDoc || isWsChannelName(resolvedChannel)) {
      const id = `ws:${resolvedChannel}`;
      if (!emittedChannels.has(id)) {
        emittedChannels.add(id);
        surfaces.push({
          surface_id: id,
          kind: "ws_channel",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor,
          file: relFile,
          details: {
            channel: resolvedChannel,
            has_publish: Boolean(ch.publish),
            has_subscribe: Boolean(ch.subscribe),
          },
        });
      }
    } else if (isV2) {
      // AsyncAPI 2.x defines operations from the client's perspective:
      // - `subscribe`: clients subscribe -> this application PUBLISHES to the channel (`topic`)
      // - `publish`: clients publish -> this application CONSUMES from the channel (`subscription`)
      if (ch.subscribe || (!ch.publish && !ch.subscribe)) {
        const id = `topic:${resolvedChannel}`;
        if (!emittedChannels.has(id)) {
          emittedChannels.add(id);
          surfaces.push({
            surface_id: id,
            kind: "topic",
            facet: "messages_published",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor,
            file: relFile,
            details: { channel: resolvedChannel },
          });
        }
      }
      if (ch.publish) {
        const id = `subscription:${resolvedChannel}`;
        if (!emittedChannels.has(id)) {
          emittedChannels.add(id);
          surfaces.push({
            surface_id: id,
            kind: "subscription",
            facet: "messages_consumed",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor,
            file: relFile,
            details: { channel: resolvedChannel },
          });
        }
      }
    } else {
      if (ch.publish || (!ch.publish && !ch.subscribe)) {
        const id = `topic:${resolvedChannel}`;
        if (!emittedChannels.has(id)) {
          emittedChannels.add(id);
          surfaces.push({
            surface_id: id,
            kind: "topic",
            facet: "messages_published",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor,
            file: relFile,
            details: { channel: resolvedChannel },
          });
        }
      }
      if (ch.subscribe) {
        const id = `subscription:${resolvedChannel}`;
        if (!emittedChannels.has(id)) {
          emittedChannels.add(id);
          surfaces.push({
            surface_id: id,
            kind: "subscription",
            facet: "messages_consumed",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor,
            file: relFile,
            details: { channel: resolvedChannel },
          });
        }
      }
    }
  }
  return surfaces;
}

function extractSqlTableSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  let content: string;
  try {
    content = fs.readFileSync(absFile, "utf8");
  } catch {
    return [];
  }

  const lines = content.split("\n");
  const surfaces: SurfaceRecord[] = [];
  const createTableRegex = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:["`]?[a-zA-Z0-9_]+["`]?\.)?["`]?([a-zA-Z0-9_]+)["`]?/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const match = line.match(createTableRegex);
    if (!match) continue;
    const tableName = match[1]!;

    // Find end of CREATE TABLE statement
    let endLine = i;
    while (endLine < lines.length && !lines[endLine]!.includes(";")) {
      endLine++;
    }
    const block = lines.slice(i, Math.min(endLine + 1, lines.length)).join("\n");
    const colLines = block
      .split("\n")
      .slice(1)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("--") && !l.startsWith(")") && !/^(PRIMARY|FOREIGN|UNIQUE|CONSTRAINT|CHECK|INDEX|KEY)\b/i.test(l));

    const columnDefs: Array<{
      name: string;
      type: string;
      required: boolean;
      primary_key?: boolean;
      references?: string;
      notes?: string;
    }> = [];

    for (const rawLine of colLines) {
      const commentIdx = rawLine.indexOf("--");
      const comment = commentIdx >= 0 ? rawLine.slice(commentIdx + 2).trim() : undefined;
      const code = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).replace(/,\s*$/, "").trim();
      if (!code || code.startsWith(")")) continue;

      const nameMatch = code.match(/^["`]?([a-zA-Z0-9_]+)["`]?\s+(.+)$/);
      if (!nameMatch) continue;
      const colName = nameMatch[1]!;
      const rest = nameMatch[2]!.trim();

      // Match SQL type before constraints (NOT NULL, PRIMARY KEY, DEFAULT, REFERENCES, UNIQUE, CHECK, GENERATED, NULL)
      const typeMatch = rest.match(
        /^((?:double\s+precision|character\s+varying(?:\s*\([^)]+\))?|timestamp(?:\s*\([^)]+\))?\s+(?:with|without)\s+time\s+zone|time(?:\s*\([^)]+\))?\s+(?:with|without)\s+time\s+zone|[a-zA-Z0-9_."]+(?:\s*\([^)]+\))?(?:\[\])*))/i,
      );
      const colType = typeMatch ? typeMatch[1]!.replace(/\s+/g, " ") : "sql";
      const isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
      const isNotNull = isPk || /\bNOT\s+NULL\b/i.test(rest);
      const refMatch = rest.match(/\bREFERENCES\s+([a-zA-Z0-9_."]+(?:\s*\([^)]+\))?)/i);
      const notesParts: string[] = [];
      if (isPk) notesParts.push("PRIMARY KEY");
      if (/\bUNIQUE\b/i.test(rest)) notesParts.push("UNIQUE");
      if (refMatch) notesParts.push(`FK → ${refMatch[1]!.replace(/\s+/g, "")}`);
      if (comment) notesParts.push(comment);

      columnDefs.push({
        name: colName,
        type: colType,
        required: isNotNull,
        ...(isPk ? { primary_key: true } : {}),
        ...(refMatch ? { references: refMatch[1]!.replace(/\s+/g, "") } : {}),
        ...(notesParts.length > 0 ? { notes: notesParts.join(" · ") } : {}),
      });
    }

    const columns = columnDefs.map((c) => c.name);

    surfaces.push({
      surface_id: `table:${tableName}`,
      kind: "table",
      facet: "stores",
      package_root: pkgRoot,
      denominator: "declarative_spec",
      extractor: "sql-ddl",
      file: relFile,
      lines: [i + 1, Math.min(endLine + 1, lines.length)],
      symbol: tableName,
      details: { table: tableName, columns, column_defs: columnDefs },
    });
  }

  return surfaces;
}

function normalizeBrokerChannel(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:dev|test|qa|stg|stage|staging|prod|local)\./i, "");
}

const NON_STORE_CONN_KEY_RX =
  /(?:appinsights|applicationinsights|servicebus|eventhub|eventbus|rabbitmq|kafka|masstransit|nats|amqp)/i;
const NON_STORE_CONN_VAL_RX =
  /^(?:amqps?|sb|kafka):\/\//i;
const REDIS_CONN_KEY_RX = /(?:redis|valkey|cache)/i;
const REDIS_CONN_VAL_RX = /^rediss?:\/\/|\b(?:abortConnect|allowAdmin|syncTimeout)\s*=|:6379\b/i;

function extractDotNetAppSettingsSurfaces(
  doc: Record<string, unknown>,
  relFile: string,
  pkgRoot: string,
  options?: { storesOnly?: boolean },
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();
  let hasBrokerSection = false;

  const emitTopic = (rawChannel: string, extractor: string) => {
    const channel = normalizeBrokerChannel(rawChannel);
    if (channel.length < 2 || /[#$]\{|\s|^(?:1pwd|changeme|placeholder)$/i.test(channel)) return;
    const key = `topic:${channel}`;
    if (seen.has(key)) return;
    seen.add(key);
    surfaces.push({
      surface_id: key,
      kind: "topic",
      facet: "messages_published",
      package_root: pkgRoot,
      denominator: "declarative_spec",
      extractor,
      file: relFile,
      details: { channel, raw_channel: rawChannel },
    });
  };

  const emitSub = (rawChannel: string, extractor: string, consumerName?: string) => {
    const channel = normalizeBrokerChannel(rawChannel);
    if (channel.length < 2 || /[#$]\{|\s|^(?:1pwd|changeme|placeholder)$/i.test(channel)) return;
    const key = `subscription:${channel}`;
    if (seen.has(key)) return;
    seen.add(key);
    surfaces.push({
      surface_id: key,
      kind: "subscription",
      facet: "messages_consumed",
      package_root: pkgRoot,
      denominator: "declarative_spec",
      extractor,
      file: relFile,
      details: { channel, raw_channel: rawChannel, ...(consumerName ? { consumer: consumerName } : {}) },
    });
  };

  const walkBrokerSection = (node: unknown, role: "unknown" | "consumer" | "producer", parentKey: string, extractor: string) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const obj = node as Record<string, unknown>;
    if (obj.Enabled === false) return;
    // Detect consumer/producer role from sibling keys in the same section object
    // (e.g. { "ConsumerGroup": "app1922-cg-1", "KafkaTopic": "app5981.fae-external" }).
    let effectiveRole = role;
    if (effectiveRole === "unknown") {
      const keys = Object.keys(obj);
      const hasConsumerSibling = keys.some((key) =>
        /^(?:consumergroup|consumergroupid|groupid|subscriptionname|subscription|consumername|subscribername|listenergroup)$/i.test(key),
      );
      const hasProducerSibling = keys.some((key) =>
        /^(?:producername|acks|batchsize|lingerms|compressiontype)$/i.test(key),
      );
      if (hasConsumerSibling && !hasProducerSibling) {
        effectiveRole = "consumer";
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      const lk = k.toLowerCase();
      if (typeof v === "string" && v.trim().length > 0) {
        if (
          (/(?:topic|topicname|queuename|queue|destination|channel)$/i.test(k) || /topicname/i.test(k)) &&
          !/connection|endpoint|namespace|url|uri|key|secret|prefix|suffix/i.test(k)
        ) {
          if (effectiveRole === "consumer") emitSub(v, extractor, parentKey);
          else emitTopic(v, extractor);
        }
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        const nextRole =
          lk.includes("consumer") || lk.includes("listener") || lk.includes("subscri")
            ? "consumer"
            : lk.includes("producer") || lk.includes("publish") || lk.includes("sender")
              ? "producer"
              : effectiveRole;
        walkBrokerSection(v, nextRole, k, extractor);
      }
    }
  };

  if (!options?.storesOnly) {
    for (const [k, v] of Object.entries(doc)) {
      const lk = k.toLowerCase();
      if (lk.includes("kafka") || lk.includes("servicebus") || lk.includes("eventhub") || lk.includes("rabbitmq") || lk.includes("masstransit")) {
        hasBrokerSection = true;
        const extractor = lk.includes("kafka")
          ? "dotnet-appsettings-kafka"
          : lk.includes("servicebus")
            ? "dotnet-appsettings-servicebus"
            : lk.includes("rabbitmq")
              ? "dotnet-appsettings-rabbitmq"
              : "dotnet-appsettings-messaging";
        walkBrokerSection(v, "unknown", k, extractor);
      }
    }

    if (hasBrokerSection) {
      for (const [k, v] of Object.entries(doc)) {
        if (k.toLowerCase().includes("notification") && v && typeof v === "object" && !Array.isArray(v)) {
          const dest = (v as Record<string, unknown>).NotificationDestination;
          if (typeof dest === "string" && dest.trim()) {
            emitTopic(dest, "dotnet-appsettings-kafka");
          }
        }
      }
    }
  }

  // Pre-collect ConnectionStrings values so sibling sections (e.g. MongoDb/CosmosDb) can resolve their exact host/provider
  const docConnectionStrings: Record<string, string> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k.toLowerCase() === "connectionstrings" && v && typeof v === "object" && !Array.isArray(v)) {
      for (const [ck, cv] of Object.entries(v as Record<string, unknown>)) {
        if (typeof cv === "string" && cv.trim()) docConnectionStrings[ck.toLowerCase()] = cv.trim();
      }
    }
  }

  // Extract configured CosmosDB / MongoDB / SQL / Blob / Cache / Search store sections from appsettings.json
  for (const [sectionKey, sectionVal] of Object.entries(doc)) {
    if (!sectionVal || typeof sectionVal !== "object" || Array.isArray(sectionVal)) continue;
    const lk = sectionKey.toLowerCase();
    const obj = sectionVal as Record<string, unknown>;
    if (lk.includes("cosmos")) {
      const extractCosmosEntry = (entryKey: string, entryObj: Record<string, unknown>) => {
        const container = entryObj.ContainerName ?? entryObj.ContainerId ?? entryObj.Container ?? entryObj.CollectionName;
        const database = entryObj.DatabaseName ?? entryObj.DatabaseId ?? entryObj.Database;
        const endpoint =
          entryObj.AccountEndpoint ?? entryObj.Endpoint ?? entryObj.EndpointUri ?? entryObj.Url ?? entryObj.Uri;
        const connStr = entryObj.ConnectionString ?? entryObj.ConnectionUri;
        const apiHint = entryObj.Api ?? entryObj.Kind ?? entryObj.Mode;

        let cls: StorageClassification | undefined;
        if (typeof connStr === "string" && connStr.trim()) {
          cls = classifyStorageConnection(connStr.trim(), entryKey);
        }
        if (!cls && typeof endpoint === "string" && endpoint.trim()) {
          cls = classifyStorageConnection(endpoint.trim(), entryKey);
        }
        if (!cls) {
          const hintStr = typeof apiHint === "string" ? apiHint.toLowerCase() : "";
          if (hintStr.includes("mongo") || lk.includes("mongo")) {
            cls = {
              store_kind: hintStr.includes("vcore") ? "cosmosdb-mongodb-vcore" : "cosmosdb-mongodb",
              storage_provider: "azure-cosmosdb",
              storage_engine: "mongodb",
              storage_api: hintStr.includes("vcore") ? "mongodb-vcore" : "mongodb",
              non_relational: true,
            };
          } else if (hintStr.includes("cassandra")) {
            cls = {
              store_kind: "cosmosdb-cassandra",
              storage_provider: "azure-cosmosdb",
              storage_engine: "cassandra",
              storage_api: "cassandra",
              non_relational: true,
            };
          } else if (hintStr.includes("gremlin")) {
            cls = {
              store_kind: "cosmosdb-gremlin",
              storage_provider: "azure-cosmosdb",
              storage_engine: "gremlin",
              storage_api: "gremlin",
              non_relational: true,
            };
          } else if (hintStr.includes("table")) {
            cls = {
              store_kind: "cosmosdb-table",
              storage_provider: "azure-cosmosdb",
              storage_engine: "azure-table",
              storage_api: "table",
              non_relational: true,
            };
          } else {
            cls = {
              store_kind: "cosmosdb-sql",
              storage_provider: "azure-cosmosdb",
              storage_engine: "cosmos-sql",
              storage_api: "nosql",
              non_relational: true,
            };
          }
        }

        let accountHost = cls.account_host;
        if (!accountHost && typeof endpoint === "string" && /^https?:\/\//i.test(endpoint.trim())) {
          try {
            accountHost = new URL(endpoint.trim()).hostname.toLowerCase();
          } catch {
            // ignore malformed URL
          }
        }
        const rawTbl = container ?? database ?? cls.database;
        const tbl =
          typeof rawTbl === "string" && rawTbl.trim() && !/^\$\{/.test(rawTbl.trim())
            ? rawTbl.trim()
            : "cosmos-db";
        const surfaceId = `table:${tbl}`;
        if (!seen.has(surfaceId)) {
          seen.add(surfaceId);
          surfaces.push({
            surface_id: surfaceId,
            kind: "table",
            facet: "stores",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor: "dotnet-appsettings-store",
            file: relFile,
            symbol: entryKey,
            details: {
              table: tbl,
              ...storageDetailsFields(cls),
              ...(typeof database === "string" && database.trim() ? { database: database.trim() } : {}),
              ...(typeof container === "string" && container.trim() ? { container: container.trim() } : {}),
              ...(accountHost ? { account_host: accountHost } : {}),
            },
          });
        }
      };

      const hasDirectCosmosField =
        "ContainerName" in obj || "ContainerId" in obj || "Container" in obj || "CollectionName" in obj ||
        "DatabaseName" in obj || "DatabaseId" in obj || "Database" in obj ||
        "AccountEndpoint" in obj || "Endpoint" in obj || "ConnectionString" in obj;
      if (hasDirectCosmosField) {
        extractCosmosEntry(sectionKey, obj);
      } else {
        let foundNested = false;
        for (const [subKey, subVal] of Object.entries(obj)) {
          if (subVal && typeof subVal === "object" && !Array.isArray(subVal)) {
            extractCosmosEntry(`${sectionKey}.${subKey}`, subVal as Record<string, unknown>);
            foundNested = true;
          }
        }
        if (!foundNested) extractCosmosEntry(sectionKey, obj);
      }
    } else if (lk.includes("mongo") || lk.includes("atlas")) {
      const connVal =
        obj.ConnectionString ?? obj.ConnectionUri ?? obj.Uri ?? obj.Url ?? obj.Host ?? obj.Endpoint ?? obj.ClusterUrl;
      let mongoCls: StorageClassification | undefined;
      if (typeof connVal === "string" && connVal.trim()) {
        mongoCls = classifyStorageConnection(connVal.trim(), sectionKey);
      }
      if (!mongoCls) {
        for (const [ck, cv] of Object.entries(docConnectionStrings)) {
          if (ck.includes("mongo") || ck.includes("atlas") || /mongodb(?:\+srv)?:\/\//i.test(cv)) {
            mongoCls = classifyStorageConnection(cv, ck);
            if (mongoCls) break;
          }
        }
      }
      if (!mongoCls) {
        mongoCls = lk.includes("atlas")
          ? {
              store_kind: "mongodb-atlas",
              storage_provider: "mongodb-atlas",
              storage_engine: "mongodb",
              storage_api: "mongodb",
              non_relational: true,
            }
          : {
              store_kind: "mongodb",
              storage_engine: "mongodb",
              storage_api: "mongodb",
              non_relational: true,
            };
      }
      const db = obj.DatabaseName ?? obj.Database ?? obj.CollectionName ?? mongoCls.database;
      const dbName = typeof db === "string" && db.trim() ? db.trim() : "mongodb";
      const collectionEntries: Array<{ key: string; name: string }> = [];
      for (const [ck, cv] of Object.entries(obj)) {
        if (typeof cv !== "string" || !cv.trim()) continue;
        if (/collection/i.test(ck) && !/connection|url|uri|host|endpoint|secret|key/i.test(ck)) {
          const val = cv.trim();
          if (val && !/^\$\{|^@|^\{\{/.test(val)) {
            collectionEntries.push({ key: ck, name: val });
          }
        }
      }
      if (collectionEntries.length > 0) {
        for (const col of collectionEntries) {
          const surfaceId = `table:${col.name}`;
          if (!seen.has(surfaceId)) {
            seen.add(surfaceId);
            surfaces.push({
              surface_id: surfaceId,
              kind: "table",
              facet: "stores",
              package_root: pkgRoot,
              denominator: "declarative_spec",
              extractor: "dotnet-appsettings-store",
              file: relFile,
              symbol: `${sectionKey}.${col.key}`,
              details: {
                table: col.name,
                ...storageDetailsFields(mongoCls),
                ...(dbName !== "mongodb" && dbName !== col.name ? { database: dbName } : {}),
              },
            });
          }
        }
      } else {
        const surfaceId = `table:${dbName}`;
        if (!seen.has(surfaceId)) {
          seen.add(surfaceId);
          surfaces.push({
            surface_id: surfaceId,
            kind: "table",
            facet: "stores",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor: "dotnet-appsettings-store",
            file: relFile,
            symbol: sectionKey,
            details: { table: dbName, ...storageDetailsFields(mongoCls) },
          });
        }
      }
    } else if (lk.includes("elasticsearch") || lk.includes("opensearch")) {
      const connVal = obj.Uri ?? obj.Url ?? obj.Endpoint ?? obj.CloudId ?? obj.ConnectionString;
      const cls =
        (typeof connVal === "string" && connVal.trim() ? classifyStorageConnection(connVal.trim(), sectionKey) : undefined) ?? {
          store_kind: lk.includes("opensearch") ? "opensearch" : "elasticsearch",
          storage_engine: lk.includes("opensearch") ? "opensearch" : "elasticsearch",
          non_relational: true,
        };
      const rawIndex = obj.IndexName ?? obj.DefaultIndex ?? obj.Index ?? obj.AliasName;
      const idxName = typeof rawIndex === "string" && rawIndex.trim() && !/^\$\{|^@/.test(rawIndex.trim())
        ? rawIndex.trim()
        : cls.store_kind;
      const surfaceId = `table:${idxName}`;
      if (!seen.has(surfaceId)) {
        seen.add(surfaceId);
        surfaces.push({
          surface_id: surfaceId,
          kind: "table",
          facet: "stores",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor: "dotnet-appsettings-store",
          file: relFile,
          symbol: sectionKey,
          details: { table: idxName, ...storageDetailsFields(cls) },
        });
      }
    } else if (lk.includes("tablestorage") || lk.includes("storagetable")) {
      const rawTbl = obj.TableName ?? obj.Table;
      if (typeof rawTbl === "string" && rawTbl.trim() && !/^\$\{|^@/.test(rawTbl.trim())) {
        const tbl = rawTbl.trim();
        const surfaceId = `table:${tbl}`;
        if (!seen.has(surfaceId)) {
          seen.add(surfaceId);
          surfaces.push({
            surface_id: surfaceId,
            kind: "table",
            facet: "stores",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor: "dotnet-appsettings-store",
            file: relFile,
            symbol: sectionKey,
            details: {
              table: tbl,
              store_kind: "azure-table",
              storage_provider: "azure-storage",
              storage_engine: "azure-table",
            },
          });
        }
      }
    } else if (lk.includes("blobstorage") || lk.includes("azureblob")) {
      const rawCont = obj.ContainerName ?? obj.Container ?? obj.AccountName;
      const connVal = obj.ConnectionString ?? obj.ServiceUri ?? obj.Endpoint ?? obj.Url;
      const cls =
        (typeof connVal === "string" && connVal.trim() ? classifyStorageConnection(connVal.trim(), sectionKey) : undefined) ?? {
          store_kind: "azure-blob",
          storage_provider: "azure-storage",
          storage_engine: "azure-blob",
          non_relational: true,
        };
      if (typeof rawCont === "string" && rawCont.trim() && !/^\$\{|^@/.test(rawCont.trim())) {
        const tbl = rawCont.trim();
        const surfaceId = `table:${tbl}`;
        if (!seen.has(surfaceId)) {
          seen.add(surfaceId);
          surfaces.push({
            surface_id: surfaceId,
            kind: "table",
            facet: "stores",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor: "dotnet-appsettings-store",
            file: relFile,
            symbol: sectionKey,
            details: { table: tbl, ...storageDetailsFields(cls) },
          });
        }
      }
    } else if (lk === "connectionstrings") {
      for (const [connKey, connVal] of Object.entries(obj)) {
        if (typeof connVal !== "string" || !connVal.trim()) continue;
        const trimmedVal = connVal.trim();
        const cl = connKey.toLowerCase();
        // Skip telemetry and message brokers (EventBus, RabbitMQ, Kafka, ServiceBus, amqp://)
        if (NON_STORE_CONN_KEY_RX.test(cl) || NON_STORE_CONN_VAL_RX.test(trimmedVal)) continue;
        const isRedis = REDIS_CONN_KEY_RX.test(cl) || REDIS_CONN_VAL_RX.test(trimmedVal);
        const cls = classifyStorageConnection(trimmedVal, connKey);
        const isCacheKind =
          isRedis ||
          cls?.storage_engine === "redis" ||
          cls?.storage_engine === "valkey" ||
          cls?.storage_engine === "memcached";
        const mDb = !isCacheKind ? trimmedVal.match(/(?:Database|Initial Catalog)\s*=\s*([^;]+)/i) : null;
        const tbl = mDb?.[1]?.trim() || (!isCacheKind ? cls?.database : undefined) || connKey;
        const fallbackCls: StorageClassification = isRedis
          ? { store_kind: "redis", storage_engine: "redis", non_relational: true }
          : cl.includes("cosmos")
            ? {
                store_kind: "cosmosdb-sql",
                storage_provider: "azure-cosmosdb",
                storage_engine: "cosmos-sql",
                storage_api: "nosql",
                non_relational: true,
              }
            : { store_kind: "sql", storage_engine: "sql", non_relational: false };
        const effectiveCls = cls ?? fallbackCls;
        const surfaceId = `table:${tbl}`;
        if (!seen.has(surfaceId)) {
          seen.add(surfaceId);
          surfaces.push({
            surface_id: surfaceId,
            kind: "table",
            facet: "stores",
            package_root: pkgRoot,
            denominator: "declarative_spec",
            extractor: "dotnet-appsettings-store",
            file: relFile,
            symbol: `ConnectionStrings.${connKey}`,
            details: {
              table: tbl,
              ...storageDetailsFields(effectiveCls),
            },
          });
        }
      }
    }
  }

  if (options?.storesOnly) return surfaces;

  // Extract configured HTTP service client BaseUrl / BaseURL / ServiceUrl / ApiUrl sections
  const ignoredSections = new Set([
    "serilog", "logging", "azuread", "authentication", "identity", "kestrel", "endpoints",
    "schemaregistry", "otel", "opentelemetry", "launchdarkly", "swagger", "allowedhosts",
    "connectionstrings", "kafkaconfig", "kafka", "cors", "applicationinsights",
  ]);
  for (const [sectionKey, sectionVal] of Object.entries(doc)) {
    if (!sectionVal || typeof sectionVal !== "object" || Array.isArray(sectionVal)) continue;
    const lk = sectionKey.toLowerCase();
    if (ignoredSections.has(lk) || lk.includes("kafka") || lk.includes("serilog") || lk.includes("telemetry") || lk.includes("logging")) {
      continue;
    }
    const obj = sectionVal as Record<string, unknown>;
    const rawGrpc = obj.GrpcEndpoint ?? obj.GrpcUrl ?? obj.GrpcAddress;
    if (typeof rawGrpc === "string") {
      const trimmedGrpc = rawGrpc.trim();
      if (
        trimmedGrpc &&
        !/^(?:@|\$\{|\{\{)/.test(trimmedGrpc) &&
        !/github\.com|slack\.com|localhost|127\.0\.0\.1|login\.microsoftonline\.com/i.test(trimmedGrpc)
      ) {
        const normalized = /^https?:\/\//i.test(trimmedGrpc) ? trimmedGrpc : `https://${trimmedGrpc}`;
        try {
          const parsed = new URL(normalized);
          if (parsed.hostname && parsed.hostname.includes(".")) {
            const surfaceId = `outbound:gRPC:${parsed.host}`;
            if (!seen.has(surfaceId)) {
              seen.add(surfaceId);
              surfaces.push({
                surface_id: surfaceId,
                kind: "outbound_call",
                facet: "outbound_calls",
                package_root: pkgRoot,
                denominator: "declarative_spec",
                extractor: "dotnet-appsettings-http-client",
                file: relFile,
                symbol: sectionKey,
                details: {
                  method: "gRPC",
                  protocol: "grpc",
                  path: "/",
                  url: trimmedGrpc,
                  host: parsed.host,
                  section: sectionKey,
                  client_kind: "appsettings-grpc-client",
                },
              });
            }
          }
        } catch {
          // ignore invalid gRPC endpoint
        }
      }
    }
    const rawUrl = obj.BaseUrl ?? obj.BaseURL ?? obj.ServiceUrl ?? obj.ApiUrl ?? obj.Url ?? obj.Endpoint ?? obj.OAuth2Url ?? obj.TokenUrl;
    if (typeof rawUrl !== "string") continue;
    const trimmed = rawUrl.trim();
    if (!/^https?:\/\/[a-z0-9.-]+/i.test(trimmed)) continue;
    if (/github\.com|slack\.com|localhost|127\.0\.0\.1|login\.microsoftonline\.com/i.test(trimmed)) continue;
    try {
      const parsed = new URL(trimmed);
      const urlPath = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "/";
      const surfaceId = `outbound:HTTP:${parsed.host}${urlPath}`;
      if (seen.has(surfaceId)) continue;
      seen.add(surfaceId);
      surfaces.push({
        surface_id: surfaceId,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "declarative_spec",
        extractor: "dotnet-appsettings-http-client",
        file: relFile,
        symbol: sectionKey,
        details: {
          method: "HTTP",
          path: urlPath,
          url: trimmed,
          host: parsed.host,
          section: sectionKey,
          client_kind: "appsettings-http-client",
        },
      });
    } catch {
      // ignore malformed URLs
    }
  }

  return surfaces;
}

/** Parse a Java `.properties` file into a nested Record<string, unknown> so Spring config extractors work identically for YAML and properties. */
function parseJavaProperties(absFile: string): Record<string, unknown> | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8");
  } catch {
    return undefined;
  }
  const root: Record<string, unknown> = {};
  // Join Java `.properties` backslash continuation lines
  const logicalLines: string[] = [];
  let buf = "";
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = buf ? rawLine.trimStart() : rawLine.trim();
    if (!buf && (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!"))) continue;
    if (trimmed.endsWith("\\") && !trimmed.endsWith("\\\\")) {
      buf += trimmed.slice(0, -1);
    } else {
      logicalLines.push(buf + trimmed);
      buf = "";
    }
  }
  if (buf) logicalLines.push(buf);

  for (const line of logicalLines) {
    const sepMatch = line.match(/^([^=:\s]+)\s*(?:[=:]|\s)\s*(.*)$/);
    if (!sepMatch) continue;
    const key = sepMatch[1]!.trim();
    const val = sepMatch[2]!.trim();
    if (!key || !val) continue;
    const parts = key.split(".");
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts[i]!;
      const existing = cur[p];
      if (existing && typeof existing === "object" && !Array.isArray(existing)) {
        cur = existing as Record<string, unknown>;
      } else {
        const next: Record<string, unknown> = {};
        cur[p] = next;
        cur = next;
      }
    }
    cur[parts[parts.length - 1]!] = val;
  }
  return Object.keys(root).length > 0 ? root : undefined;
}

function extractSpringApplicationConfigSurfaces(
  doc: Record<string, unknown>,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();
  const ignoredSections = new Set([
    "logging", "management", "server", "springdoc", "swagger", "actuator",
    "otel", "opentelemetry", "sentry", "datadog", "micrometer", "cors",
    "security", "oauth2", "jwt", "azuread", "entra", "keycloak",
  ]);
  const urlKeyRx = /(?:^|[-_.])(?:url|uri|base[-_]?url|endpoint|host|service[-_]?url|api[-_]?url)$/i;
  const kafkaTopicKeyRx = /(?:^|[-_.])(?:topic|topics|destination|queue|channel)s?$/i;

  // Pre-collect Spring structured storage configs so paired keys (e.g. mongodb.uri + mongodb.database,
  // azure.cosmos.endpoint + azure.cosmos.database) resolve together with exact cloud provider & API.
  const springFlat = new Map<string, string>();
  const collectSpringFlat = (node: unknown, parts: string[]): void => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const next = [...parts, k];
      if (typeof v === "string") {
        springFlat.set(next.join(".").toLowerCase(), v.trim().replace(/\$\{[^:}]+:([^}]+)\}/g, "$1"));
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        collectSpringFlat(v, next);
      }
    }
  };
  collectSpringFlat(doc, []);

  const emitSpringStore = (tblName: string, symbol: string, cls: StorageClassification, extra?: Record<string, unknown>) => {
    const surfaceId = `table:${tblName}`;
    if (seen.has(surfaceId)) return;
    seen.add(surfaceId);
    surfaces.push({
      surface_id: surfaceId,
      kind: "table",
      facet: "stores",
      package_root: pkgRoot,
      denominator: "declarative_spec",
      extractor: "spring-config-store",
      file: relFile,
      symbol,
      details: {
        table: tblName,
        ...storageDetailsFields(cls),
        ...(extra ?? {}),
      },
    });
  };

  // Spring Data MongoDB (can be MongoDB Atlas, Azure Cosmos DB Mongo API/vCore, AWS DocumentDB, or self-hosted MongoDB)
  const mongoUri = springFlat.get("spring.data.mongodb.uri");
  const mongoHost = springFlat.get("spring.data.mongodb.host");
  const mongoDb = springFlat.get("spring.data.mongodb.database");
  if (mongoUri || mongoHost || mongoDb) {
    const cls =
      (mongoUri ? classifyStorageConnection(mongoUri, "spring.data.mongodb.uri") : undefined) ??
      (mongoHost ? classifyCloudStorageHost(mongoHost) : undefined) ?? {
        store_kind: "mongodb",
        storage_engine: "mongodb",
        storage_api: "mongodb",
        non_relational: true,
      };
    const resolvedDb =
      (mongoDb && /^[a-zA-Z0-9_.-]+$/.test(mongoDb) ? mongoDb : undefined) ??
      cls.database ??
      "mongodb-db";
    emitSpringStore(resolvedDb, mongoUri ? "spring.data.mongodb.uri" : "spring.data.mongodb.database", cls);
  }

  // Spring Cloud Azure Cosmos DB
  const cosmosEndpoint = springFlat.get("spring.cloud.azure.cosmos.endpoint");
  const cosmosDb = springFlat.get("spring.cloud.azure.cosmos.database");
  if (cosmosEndpoint || cosmosDb) {
    const cls =
      (cosmosEndpoint ? classifyStorageConnection(cosmosEndpoint, "spring.cloud.azure.cosmos.endpoint") : undefined) ?? {
        store_kind: "cosmosdb-sql",
        storage_provider: "azure-cosmosdb",
        storage_engine: "cosmos-sql",
        storage_api: "nosql",
        non_relational: true,
      };
    const tbl =
      (cosmosDb && /^[a-zA-Z0-9_.-]+$/.test(cosmosDb) ? cosmosDb : undefined) ??
      cls.account_host?.split(".")[0] ??
      "cosmos-db";
    emitSpringStore(tbl, cosmosEndpoint ? "spring.cloud.azure.cosmos.endpoint" : "spring.cloud.azure.cosmos.database", cls);
  }

  // Spring Datasource / R2DBC
  for (const dsKey of ["spring.datasource.url", "spring.r2dbc.url"] as const) {
    const dsVal = springFlat.get(dsKey);
    if (!dsVal) continue;
    const cls = classifyStorageConnection(dsVal, dsKey) ?? {
      store_kind: "sql",
      storage_engine: "sql",
      non_relational: false,
    };
    const mDb = dsVal.match(/\/([a-zA-Z0-9_-]+)(?:\?|;|$)/);
    const tbl = cls.database ?? (mDb?.[1] && !/^\$\{/.test(mDb[1]) ? mDb[1] : `${cls.store_kind}-db`);
    emitSpringStore(tbl, dsKey, cls);
  }

  // Spring Data Redis
  const redisUrl = springFlat.get("spring.data.redis.url") ?? springFlat.get("spring.redis.url");
  const redisHost = springFlat.get("spring.data.redis.host") ?? springFlat.get("spring.redis.host");
  if (redisUrl || redisHost) {
    const cls =
      (redisUrl ? classifyStorageConnection(redisUrl, "spring.data.redis.url") : undefined) ??
      (redisHost ? classifyCloudStorageHost(redisHost) : undefined) ?? {
        store_kind: "redis",
        storage_engine: "redis",
        non_relational: true,
      };
    const tbl = cls.account_host?.split(".")[0] ?? "redis";
    emitSpringStore(tbl, redisUrl ? "spring.data.redis.url" : "spring.data.redis.host", cls);
  }

  // Spring Cloud Azure Storage Blob
  const blobEndpoint = springFlat.get("spring.cloud.azure.storage.blob.endpoint");
  const blobContainer = springFlat.get("spring.cloud.azure.storage.blob.container-name");
  const blobAccount = springFlat.get("spring.cloud.azure.storage.blob.account-name");
  if (blobEndpoint || blobContainer || blobAccount) {
    const cls =
      (blobEndpoint ? classifyStorageConnection(blobEndpoint, "spring.cloud.azure.storage.blob.endpoint") : undefined) ?? {
        store_kind: "azure-blob",
        storage_provider: "azure-storage",
        storage_engine: "azure-blob",
        ...(blobAccount ? { account_host: `${blobAccount}.blob.core.windows.net`.toLowerCase() } : {}),
        non_relational: true,
      };
    const tbl = blobContainer ?? blobAccount ?? cls.account_host?.split(".")[0] ?? "azure-blob";
    emitSpringStore(tbl, "spring.cloud.azure.storage.blob", cls);
  }

  const SPRING_HANDLED_STORE_KEYS = new Set([
    "spring.data.mongodb.uri",
    "spring.data.mongodb.host",
    "spring.data.mongodb.database",
    "spring.datasource.url",
    "spring.r2dbc.url",
    "spring.cloud.azure.cosmos.endpoint",
    "spring.cloud.azure.cosmos.database",
    "spring.data.redis.url",
    "spring.data.redis.host",
    "spring.redis.url",
    "spring.redis.host",
    "spring.cloud.azure.storage.blob.endpoint",
    "spring.cloud.azure.storage.blob.container-name",
    "spring.cloud.azure.storage.blob.account-name",
  ]);

  const walk = (node: unknown, pathParts: string[], inKafka: boolean): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, pathParts, inKafka);
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const lk = k.toLowerCase();
      if (ignoredSections.has(lk)) continue;
      const nextPath = [...pathParts, k];
      const joinedPath = nextPath.join(".").toLowerCase();
      const nextInKafka = inKafka || lk.includes("kafka") || lk.includes("eventhub") || lk.includes("servicebus") || lk.includes("stream");

      if (typeof v === "string") {
        const trimmed = v.trim();
        const resolved = trimmed.replace(/\$\{[^:}]+:([^}]+)\}/g, "$1");

        if (SPRING_HANDLED_STORE_KEYS.has(joinedPath)) {
          continue;
        }

        if (urlKeyRx.test(k) && /^https?:\/\/[a-zA-Z0-9._-]+/i.test(resolved)) {
          try {
            const parsed = new URL(resolved);
            const h = parsed.hostname.toLowerCase();
            if (
              h === "localhost" ||
              h === "127.0.0.1" ||
              h === "0.0.0.0" ||
              h.includes("example.") ||
              h.includes("login.microsoftonline.com") ||
              h.includes("w3.org") ||
              h.includes("schema.org")
            ) {
              continue;
            }
            const urlPath = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "/";
            const surfaceId = `outbound:HTTP:${parsed.host}${urlPath}`;
            if (seen.has(surfaceId)) continue;
            seen.add(surfaceId);
            surfaces.push({
              surface_id: surfaceId,
              kind: "outbound_call",
              facet: "outbound_calls",
              package_root: pkgRoot,
              denominator: "declarative_spec",
              extractor: "spring-config-http-client",
              file: relFile,
              symbol: nextPath.join("."),
              details: {
                method: "HTTP",
                path: urlPath,
                url: resolved,
                host: parsed.host,
                section: nextPath.join("."),
                client_kind: "spring-config-http-client",
              },
            });
          } catch {
            // ignore malformed URLs
          }
        } else if (nextInKafka && kafkaTopicKeyRx.test(k) && /^[a-zA-Z0-9._-]+$/.test(resolved) && resolved.length > 2) {
          const isConsumer = nextPath.some((p) => /consum|subscrib|listen|input|in$/i.test(p));
          const kind = isConsumer ? "subscription" : "topic";
          const facet = isConsumer ? "messages_consumed" : "messages_published";
          const surfaceId = `${kind}:${resolved}`;
          if (!seen.has(surfaceId)) {
            seen.add(surfaceId);
            surfaces.push({
              surface_id: surfaceId,
              kind,
              facet,
              package_root: pkgRoot,
              denominator: "declarative_spec",
              extractor: "spring-config-kafka",
              file: relFile,
              symbol: nextPath.join("."),
              details: { channel: resolved },
            });
          }
        }
      } else if (v && typeof v === "object") {
        walk(v, nextPath, nextInKafka);
      }
    }
  };

  walk(doc, [], false);
  return surfaces;
}

export interface SalesforceNamedCredentialInfo {
  readonly name: string;
  readonly url: string;
  readonly host: string;
  readonly basePath: string;
  readonly label?: string;
  readonly disabled?: boolean;
}

export function parseSalesforceNamedCredentialXml(
  credName: string,
  xml: string,
): SalesforceNamedCredentialInfo | undefined {
  const disabled = /<calloutStatus>\s*Disabled\s*<\/calloutStatus>/i.test(xml);
  const label = xml.match(/<label>\s*([^<]+?)\s*<\/label>/i)?.[1]?.trim();

  // Legacy NamedCredential: <endpoint>https://...</endpoint>
  let rawUrl = xml.match(/<endpoint>\s*([^<]+?)\s*<\/endpoint>/i)?.[1]?.trim();

  // Modern NamedCredential (API 56+): <namedCredentialParameters> block with <parameterType>Url</parameterType>
  if (!rawUrl) {
    const paramBlocks = xml.match(/<namedCredentialParameters>[\s\S]*?<\/namedCredentialParameters>/gi) ?? [];
    for (const block of paramBlocks) {
      if (/<parameterType>\s*Url\s*<\/parameterType>/i.test(block)) {
        const val = block.match(/<parameterValue>\s*([^<]+?)\s*<\/parameterValue>/i)?.[1]?.trim();
        if (val) {
          rawUrl = val;
          break;
        }
      }
    }
  }

  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return undefined;
  try {
    const u = new URL(rawUrl);
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h.includes("example.")) {
      return undefined;
    }
    return {
      name: credName,
      url: rawUrl,
      host: u.host,
      basePath: u.pathname && u.pathname !== "/" ? u.pathname.replace(/\/+$/, "") : "/",
      ...(label ? { label } : {}),
      ...(disabled ? { disabled: true } : {}),
    };
  } catch {
    return undefined;
  }
}

export function indexSalesforceNamedCredentials(
  allFiles: readonly string[],
): Map<string, SalesforceNamedCredentialInfo> {
  const map = new Map<string, SalesforceNamedCredentialInfo>();
  for (const absFile of allFiles) {
    const base = path.basename(absFile);
    if (!base.toLowerCase().endsWith(".namedcredential-meta.xml")) continue;
    const credName = base.slice(0, -".namedCredential-meta.xml".length);
    try {
      const xml = fs.readFileSync(absFile, "utf8");
      const info = parseSalesforceNamedCredentialXml(credName, xml);
      if (info && !info.disabled) {
        map.set(credName.toLowerCase(), info);
      }
    } catch {
      // ignore unreadable xml
    }
  }
  return map;
}

function extractSalesforceNamedCredentialSurface(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const base = path.basename(absFile);
  const credName = base.slice(0, -".namedCredential-meta.xml".length);
  let xml: string;
  try {
    xml = fs.readFileSync(absFile, "utf8");
  } catch {
    return [];
  }
  const info = parseSalesforceNamedCredentialXml(credName, xml);
  if (!info || info.disabled) return [];
  return [
    {
      surface_id: `outbound:HTTP:${info.host}${info.basePath}`,
      kind: "outbound_call",
      facet: "outbound_calls",
      package_root: pkgRoot,
      denominator: "declarative_spec",
      extractor: "salesforce-named-credential",
      file: relFile,
      symbol: credName,
      details: {
        method: "HTTP",
        path: info.basePath,
        url: info.url,
        host: info.host,
        named_credential: credName,
        ...(info.label ? { label: info.label } : {}),
        client_kind: "salesforce-named-credential",
      },
    },
  ];
}

function extractSalesforceRemoteSiteSurface(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const base = path.basename(absFile);
  const siteName = base.slice(0, -".remoteSite-meta.xml".length);
  let xml: string;
  try {
    xml = fs.readFileSync(absFile, "utf8");
  } catch {
    return [];
  }
  if (/<isActive>\s*false\s*<\/isActive>/i.test(xml)) return [];
  const rawUrl = xml.match(/<url>\s*([^<]+?)\s*<\/url>/i)?.[1]?.trim();
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return [];
  const desc = xml.match(/<description>\s*([^<]+?)\s*<\/description>/i)?.[1]?.trim();
  try {
    const u = new URL(rawUrl);
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h.includes("example.")) {
      return [];
    }
    const urlPath = u.pathname && u.pathname !== "/" ? u.pathname.replace(/\/+$/, "") : "/";
    return [
      {
        surface_id: `outbound:HTTP:${u.host}${urlPath}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "declarative_spec",
        extractor: "salesforce-remote-site",
        file: relFile,
        symbol: siteName,
        details: {
          method: "HTTP",
          path: urlPath,
          url: rawUrl,
          host: u.host,
          remote_site: siteName,
          ...(desc ? { description: desc } : {}),
          client_kind: "salesforce-remote-site",
        },
      },
    ];
  } catch {
    return [];
  }
}

export function extractDeclarativeSurfaces(
  repoDir: string,
  allFiles: readonly string[],
  packageRoots: readonly PackageRoot[],
  onInvalidSpec?: (file: string, pkg: string, empty: boolean) => void,
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seenSpecHashes = new Set<string>();

  // 1. Emit workspace-internal / org-internal module dependency surfaces from package manifests (declarative!)
  const seenModDep = new Set<string>();
  const pushModDep = (pkg: PackageRoot, depName: string, extractor: string) => {
    const cleanDep = depName.trim();
    if (!cleanDep || cleanDep === pkg.name) return;
    const key = `${pkg.path}|${pkg.name}->${cleanDep}`;
    if (seenModDep.has(key)) return;
    seenModDep.add(key);
    surfaces.push({
      surface_id: `module_dep:${pkg.name}->${cleanDep}`,
      kind: "module_dep",
      facet: "outbound_calls",
      package_root: pkg.path,
      ...(pkg.repo_name ? { repo_name: pkg.repo_name } : {}),
      denominator: "declarative_spec",
      extractor,
      file: pkg.manifest,
      details: { from: pkg.name, to: cleanDep },
    });
  };

  for (const pkg of packageRoots) {
    if (pkg.language === "rust" && pkg.workspace_dependencies) {
      for (const dep of pkg.workspace_dependencies) {
        pushModDep(pkg, dep, "cargo-toml");
      }
      continue;
    }

    const absManifest = path.join(repoDir, pkg.manifest);
    let raw: string;
    try {
      raw = fs.readFileSync(absManifest, "utf8");
    } catch {
      continue;
    }

    if (pkg.language === "csharp" && pkg.manifest.toLowerCase().endsWith(".csproj")) {
      // Internal project references (<ProjectReference Include="..\Foo\Foo.csproj" />)
      const projRefRx = /<ProjectReference\s+[^>]*Include="([^"]+)"/gi;
      let m: RegExpExecArray | null;
      while ((m = projRefRx.exec(raw)) !== null) {
        const refName = path.basename(m[1]!.replace(/\\/g, "/"), ".csproj");
        if (refName) pushModDep(pkg, refName, "csproj-ref");
      }
      // Same-org NuGet packages (matching prefix of this project's root namespace, e.g. VolvoCars.*)
      const nsPrefix = pkg.name.includes(".") ? pkg.name.split(".")[0]! : undefined;
      if (nsPrefix && nsPrefix.length >= 4 && !/^(?:System|Microsoft|Azure|Google|Amazon)$/i.test(nsPrefix)) {
        const pkgRefRx = /<PackageReference\s+[^>]*Include="([^"]+)"/gi;
        while ((m = pkgRefRx.exec(raw)) !== null) {
          if (m[1]!.startsWith(`${nsPrefix}.`)) {
            pushModDep(pkg, m[1]!, "csproj-pkg");
          }
        }
      }
    } else if ((pkg.language === "typescript" || pkg.language === "javascript") && pkg.manifest.endsWith("package.json")) {
      try {
        const doc = JSON.parse(raw) as Record<string, unknown>;
        const ownScope = pkg.name.startsWith("@") ? pkg.name.split("/")[0] : undefined;
        for (const section of ["dependencies", "peerDependencies"]) {
          const deps = doc[section];
          if (!deps || typeof deps !== "object") continue;
          for (const [depName, depVer] of Object.entries(deps as Record<string, unknown>)) {
            const verStr = typeof depVer === "string" ? depVer : "";
            const isWorkspace = /^(?:workspace:|file:|link:)/i.test(verStr);
            const isSameScope = Boolean(ownScope && depName.startsWith(`${ownScope}/`));
            if (isWorkspace || isSameScope) {
              pushModDep(pkg, depName, "package-json-dep");
            }
          }
        }
      } catch {
        // ignore invalid package.json
      }
    } else if (pkg.language === "go" && pkg.manifest.endsWith("go.mod")) {
      const modMatch = raw.match(/^module\s+(\S+)/m);
      const modParts = modMatch?.[1]?.split("/") ?? [];
      const orgPrefix = modParts.length >= 2 ? `${modParts[0]}/${modParts[1]}/` : undefined;
      if (orgPrefix) {
        const reqRx = /^\s*(?:require\s+)?([a-zA-Z0-9._\-/]+)\s+v[0-9]/gm;
        let m: RegExpExecArray | null;
        while ((m = reqRx.exec(raw)) !== null) {
          const dep = m[1]!;
          if (dep.startsWith(orgPrefix) && dep !== modMatch?.[1]) {
            const shortName = dep.slice(orgPrefix.length).split("/")[0] ?? dep;
            pushModDep(pkg, shortName, "go-mod-dep");
          }
        }
      }
    }
  }

  // Prefer canonical specs/ files before generated docs copies when deduplicating by SHA-256
  const sortedFiles = [...allFiles].sort((a, b) => {
    const aIsDocs = a.includes("docs/") ? 1 : 0;
    const bIsDocs = b.includes("docs/") ? 1 : 0;
    return aIsDocs - bIsDocs || a.localeCompare(b);
  });

  // Pre-pass: extract authoritative Prisma schemas (`*.prisma`) so we know which packages/dirs
  // have an authoritative schema and should skip historical `migrations/*.sql` CREATE TABLE noise.
  const prismaPkgRoots = new Set<string>();
  const prismaDirs = new Set<string>();
  for (const absFile of sortedFiles) {
    if (path.extname(absFile).toLowerCase() !== ".prisma") continue;
    const relFile = path.relative(repoDir, absFile);
    const normRel = relFile.replace(/\\/g, "/");
    if (TEST_SPEC_DIR_RX.test(normRel)) continue;
    const pkgRoot = resolvePackageRoot(relFile, packageRoots);
    const prismaSurfaces = extractPrismaSchemaSurfaces(absFile, relFile, pkgRoot);
    if (prismaSurfaces.length > 0) {
      surfaces.push(...prismaSurfaces);
      prismaPkgRoots.add(pkgRoot);
      const dir = path.dirname(normRel);
      prismaDirs.add(dir === "." ? "" : dir);
    }
  }

  const isShadowedByPrisma = (normRel: string, pkgRoot: string): boolean => {
    if (!/(?:^|\/)migrations\//i.test(normRel)) return false;
    if (prismaPkgRoots.has(pkgRoot)) return true;
    for (const pDir of prismaDirs) {
      if (pDir === "" || normRel.startsWith(`${pDir}/`)) return true;
    }
    return false;
  };

  const hasNonRootPackages = packageRoots.some((p) => p.path !== ".");
  const rootPkg = packageRoots.find((p) => p.path === ".");
  const rootHasBackendServer = Boolean(
    rootPkg?.frameworks.some(
      (f) => f.facet === "interfaces" && f.name !== "next" && f.name !== "cargo-crate" && f.name !== "net/http",
    ),
  );
  const isStaticDocsOrUnmountedSpec = (normRel: string, pkgRoot: string): boolean => {
    if (/(?:^|\/)(?:public|static)\//i.test(normRel)) return true;
    if (/^specs?\//i.test(normRel) && pkgRoot === ".") {
      if (hasNonRootPackages || !rootPkg || !rootHasBackendServer) return true;
    }
    return false;
  };

  const crossFileSqlAlters: SqlAlterColumnClause[] = [];
  const crossFileSqlFks: SqlForeignKeyClause[] = [];
  const devAppSettingsFiles: Array<{ absFile: string; relFile: string; pkgRoot: string }> = [];
  const terraformFilesByDir = new Map<string, TerraformDirFile[]>();

  for (const absFile of sortedFiles) {
    const relFile = path.relative(repoDir, absFile);
    const normRel = relFile.replace(/\\/g, "/");
    const ext = path.extname(absFile).toLowerCase();
    const base = path.basename(absFile).toLowerCase();
    const pkgRoot = resolvePackageRoot(relFile, packageRoots);

    if (ext === ".prisma") continue;

    if (ext === ".sql" && !TEST_SPEC_DIR_RX.test(normRel)) {
      if (isShadowedByPrisma(normRel, pkgRoot)) continue;
      surfaces.push(...extractSqlDdlSurfaces(absFile, relFile, pkgRoot));
      try {
        const rawSql = fs.readFileSync(absFile, "utf8");
        const dialect = detectSqlDialectFromPath(normRel);
        crossFileSqlAlters.push(...extractSqlAlterColumns(rawSql, pkgRoot, dialect));
        crossFileSqlFks.push(...extractSqlAlterForeignKeys(rawSql));
      } catch {
        // ignore unreadable SQL file
      }
      continue;
    }

    if (base.endsWith(".namedcredential-meta.xml")) {
      surfaces.push(...extractSalesforceNamedCredentialSurface(absFile, relFile, pkgRoot));
      continue;
    }

    if (base.endsWith(".remotesite-meta.xml")) {
      surfaces.push(...extractSalesforceRemoteSiteSurface(absFile, relFile, pkgRoot));
      continue;
    }

    if (
      base.endsWith(".object-meta.xml") ||
      base.endsWith(".globalvalueset-meta.xml") ||
      base.endsWith(".flow-meta.xml")
    ) {
      surfaces.push(...extractSalesforceMetadataSurfaces(absFile, relFile, pkgRoot));
      continue;
    }

    if (isApiSpecExtension(ext)) {
      surfaces.push(...extractApiSpecSurfaces(absFile, relFile, pkgRoot));
      continue;
    }

    if (
      (ext === ".tf" ||
        base.endsWith(".tf.json") ||
        ext === ".tfvars" ||
        base.endsWith(".tfvars.json") ||
        base === "terragrunt.hcl") &&
      !TEST_SPEC_DIR_RX.test(normRel)
    ) {
      const dirKey = path.dirname(absFile);
      const list = terraformFilesByDir.get(dirKey) ?? [];
      list.push({ absFile, relFile, pkgRoot });
      terraformFilesByDir.set(dirKey, list);
      continue;
    }

    if (ext === ".avsc" && !TEST_SPEC_DIR_RX.test(normRel)) {
      surfaces.push(...extractAvroSchemaSurfaces(absFile, relFile, pkgRoot));
      continue;
    }

    if ((base === "catalog-info.yaml" || base === "catalog-info.yml") && !TEST_SPEC_DIR_RX.test(normRel)) {
      try {
        const raw = fs.readFileSync(absFile, "utf8");
        const docs = yaml.loadAll(raw);
        for (const d of docs) {
          if (!d || typeof d !== "object" || Array.isArray(d)) continue;
          const doc = d as Record<string, unknown>;
          const meta = (doc.metadata && typeof doc.metadata === "object" ? doc.metadata : {}) as Record<string, unknown>;
          const spec = (doc.spec && typeof doc.spec === "object" ? doc.spec : {}) as Record<string, unknown>;
          const fromName = typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : pkgRoot;
          const rawRefs: string[] = [];
          if (Array.isArray(spec.dependsOn)) {
            for (const item of spec.dependsOn) {
              if (typeof item === "string") rawRefs.push(item);
            }
          }
          if (Array.isArray(spec.consumesApis)) {
            for (const item of spec.consumesApis) {
              if (typeof item === "string") rawRefs.push(item);
            }
          }
          for (const ref of rawRefs) {
            // Strip Backstage entity ref prefix: "component:default/foo" -> "foo", "api:bar" -> "bar"
            const stripped = ref.replace(/^[a-z]+:/i, "").split("/").pop()?.trim();
            if (!stripped || stripped.toLowerCase() === fromName.toLowerCase()) continue;
            const depKey = `${pkgRoot}|${fromName}->${stripped}`;
            if (seenModDep.has(depKey)) continue;
            seenModDep.add(depKey);
            surfaces.push({
              surface_id: `module_dep:${fromName}->${stripped}`,
              kind: "module_dep",
              facet: "outbound_calls",
              package_root: pkgRoot,
              denominator: "declarative_spec",
              extractor: "backstage-catalog",
              file: relFile,
              details: {
                from: fromName,
                to: stripped,
                ...(typeof spec.system === "string" ? { backstage_system: spec.system } : {}),
                ...(typeof spec.owner === "string" ? { backstage_owner: spec.owner } : {}),
              },
            });
          }
        }
      } catch {
        // ignore invalid catalog-info.yaml
      }
      continue;
    }

    if (ext === ".json" && /^ocelot(?:\.[a-z0-9_-]+)?\.json$/i.test(base) && !TEST_SPEC_DIR_RX.test(normRel)) {
      surfaces.push(...extractOcelotGatewaySurfaces(absFile, relFile, pkgRoot));
      continue;
    }

    // Azure Functions declarative bindings (function.json)
    if (base === "function.json" && !TEST_SPEC_DIR_RX.test(normRel)) {
      const doc = parseStructuredDoc(absFile);
      const bindings = Array.isArray(doc?.bindings) ? (doc.bindings as Record<string, unknown>[]) : [];
      if (bindings.length > 0) {
        const funcName = path.basename(path.dirname(normRel)) || "function";
        for (const b of bindings) {
          if (!b || typeof b !== "object") continue;
          const bType = String(b.type ?? "").toLowerCase();
          const direction = String(b.direction ?? "in").toLowerCase();
          if (bType === "httptrigger") {
            const rawRoute = typeof b.route === "string" && b.route.trim() ? b.route.trim() : funcName;
            const normPath = rawRoute.startsWith("/") ? rawRoute : `/api/${rawRoute}`;
            const methods = Array.isArray(b.methods) && b.methods.length > 0
              ? b.methods.map((m) => String(m).toUpperCase())
              : ["GET", "POST"];
            for (const method of methods) {
              surfaces.push({
                surface_id: `route:${method}:${normPath}`,
                kind: "route",
                facet: "interfaces",
                package_root: pkgRoot,
                denominator: "declarative_spec",
                extractor: "azure-functions-json",
                file: relFile,
                symbol: funcName,
                details: { method, path: normPath },
              });
            }
          } else if (bType === "timertrigger") {
            surfaces.push({
              surface_id: `job:${funcName}`,
              kind: "job",
              facet: "jobs",
              package_root: pkgRoot,
              denominator: "declarative_spec",
              extractor: "azure-functions-json",
              file: relFile,
              symbol: funcName,
              details: {
                name: funcName,
                ...(typeof b.schedule === "string" ? { cron: b.schedule } : {}),
              },
            });
          } else if (
            bType === "servicebustrigger" ||
            bType === "eventhubtrigger" ||
            bType === "queuetrigger" ||
            bType === "kafkatrigger" ||
            bType === "rabbitmqtrigger" ||
            bType === "blobtrigger"
          ) {
            const channel = String(
              b.topicName ?? b.queueName ?? b.eventHubName ?? b.topic ?? b.path ?? funcName,
            ).trim();
            if (channel) {
              surfaces.push({
                surface_id: `sub:${channel}`,
                kind: "subscription",
                facet: "messages_consumed",
                package_root: pkgRoot,
                denominator: "declarative_spec",
                extractor: "azure-functions-json",
                file: relFile,
                symbol: funcName,
                details: { channel, binding_type: bType },
              });
            }
          } else if (bType === "cosmosdbtrigger") {
            const tbl = String(b.containerName ?? b.collectionName ?? b.databaseName ?? funcName).trim();
            if (tbl) {
              surfaces.push({
                surface_id: `sub:${tbl}`,
                kind: "subscription",
                facet: "messages_consumed",
                package_root: pkgRoot,
                denominator: "declarative_spec",
                extractor: "azure-functions-json",
                file: relFile,
                symbol: funcName,
                details: { channel: tbl, binding_type: bType },
              });
              surfaces.push({
                surface_id: `table:${tbl}`,
                kind: "table",
                facet: "stores",
                package_root: pkgRoot,
                denominator: "declarative_spec",
                extractor: "azure-functions-json",
                file: relFile,
                symbol: funcName,
                details: {
                  table: tbl,
                  store_kind: "cosmosdb-sql",
                  storage_provider: "azure-cosmosdb",
                  storage_engine: "cosmos-sql",
                  storage_api: "nosql",
                },
              });
            }
          } else if (
            direction === "out" &&
            (bType === "servicebus" || bType === "eventhub" || bType === "queue" || bType === "kafka" || bType === "rabbitmq")
          ) {
            const channel = String(b.topicName ?? b.queueName ?? b.eventHubName ?? b.topic ?? "").trim();
            if (channel) {
              surfaces.push({
                surface_id: `topic:${channel}`,
                kind: "topic",
                facet: "messages_published",
                package_root: pkgRoot,
                denominator: "declarative_spec",
                extractor: "azure-functions-json",
                file: relFile,
                symbol: funcName,
                details: { channel, binding_type: bType },
              });
            }
          } else if (bType === "cosmosdb" || bType === "table" || bType === "sql") {
            const tbl = String(b.containerName ?? b.collectionName ?? b.tableName ?? b.commandText ?? b.databaseName ?? "").trim();
            if (tbl && !/\s/.test(tbl)) {
              const storeDetails =
                bType === "cosmosdb"
                  ? {
                      store_kind: "cosmosdb-sql",
                      storage_provider: "azure-cosmosdb",
                      storage_engine: "cosmos-sql",
                      storage_api: "nosql",
                    }
                  : bType === "table"
                    ? {
                        store_kind: "azure-table",
                        storage_provider: "azure-storage",
                        storage_engine: "azure-table",
                      }
                    : { store_kind: "sql", storage_engine: "sql" };
              surfaces.push({
                surface_id: `table:${tbl}`,
                kind: "table",
                facet: "stores",
                package_root: pkgRoot,
                denominator: "declarative_spec",
                extractor: "azure-functions-json",
                file: relFile,
                symbol: funcName,
                details: { table: tbl, ...storeDetails },
              });
            }
          }
        }
      }
      continue;
    }

    if (base === "sfdx-project.json" && !TEST_SPEC_DIR_RX.test(normRel)) {
      const doc = parseStructuredDoc(absFile);
      const apiVersion = typeof doc?.sourceApiVersion === "string" && doc.sourceApiVersion.trim()
        ? doc.sourceApiVersion.trim()
        : "60.0";
      const sfPlatformRoutes: Array<{ method: string; path: string; summary: string }> = [
        { method: "POST", path: "/services/data/v{version}/composite", summary: "Salesforce Composite REST API" },
        { method: "GET", path: "/services/data/v{version}/query", summary: "Salesforce SOQL Query REST API" },
        { method: "POST", path: "/services/data/v{version}/sobjects/{sobject}", summary: "Salesforce SObject create REST API" },
        { method: "GET", path: "/services/data/v{version}/sobjects/{sobject}/{id}", summary: "Salesforce SObject read REST API" },
        { method: "PATCH", path: "/services/data/v{version}/sobjects/{sobject}/{id}", summary: "Salesforce SObject update REST API" },
        { method: "DELETE", path: "/services/data/v{version}/sobjects/{sobject}/{id}", summary: "Salesforce SObject delete REST API" },
        { method: "POST", path: "/services/oauth2/token", summary: "Salesforce OAuth 2.0 token endpoint" },
      ];
      for (const r of sfPlatformRoutes) {
        surfaces.push({
          surface_id: `route:${r.method}:${r.path}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor: "salesforce-platform-api",
          file: relFile,
          details: { method: r.method, path: r.path, source_api_version: apiVersion, summary: r.summary },
        });
      }
      continue;
    }

    if (/^appsettings(?:\.(?:prod|production))?\.json$/i.test(base) && !TEST_SPEC_DIR_RX.test(normRel)) {
      const doc = parseStructuredDoc(absFile);
      if (doc) {
        surfaces.push(...extractDotNetAppSettingsSurfaces(doc, relFile, pkgRoot));
      }
      continue;
    }

    if (/^appsettings\.(?:dev|development)\.json$/i.test(base) && !TEST_SPEC_DIR_RX.test(normRel)) {
      devAppSettingsFiles.push({ absFile, relFile, pkgRoot });
      continue;
    }

    if (/^(?:application|bootstrap)(?:-[a-z0-9_-]+)?\.(?:yml|yaml|properties)$/i.test(base) && !TEST_SPEC_DIR_RX.test(normRel)) {
      const doc = ext === ".properties" ? parseJavaProperties(absFile) : parseStructuredDoc(absFile);
      if (doc) {
        surfaces.push(...extractSpringApplicationConfigSurfaces(doc, relFile, pkgRoot));
      }
      continue;
    }

    // NSwag (.nswag) HTTP client generator specs (common in .NET Providers/)
    if (ext === ".nswag" && !TEST_SPEC_DIR_RX.test(normRel)) {
      const doc = parseStructuredDoc(absFile);
      if (doc) {
        const codeGens = doc.codeGenerators as Record<string, unknown> | undefined;
        const csharpGen = codeGens?.openApiToCSharpClient as Record<string, unknown> | undefined;
        if (csharpGen && typeof csharpGen === "object") {
          const docGen = doc.documentGenerator as Record<string, unknown> | undefined;
          const fromDoc = docGen?.fromDocument as Record<string, unknown> | undefined;
          const rawUrl = typeof fromDoc?.url === "string" ? fromDoc.url.trim() : "";
          const className = typeof csharpGen.className === "string" ? csharpGen.className : path.basename(relFile, ".nswag");
          let host: string | undefined;
          let basePath = "/";
          let targetService: string | undefined;
          try {
            if (/^https?:\/\//i.test(rawUrl)) {
              const parsed = new URL(rawUrl);
              host = parsed.host;
              const stripped = parsed.pathname
                .replace(/\/(?:swagger|openapi|api-docs)(?:\/.*)?$/i, "")
                .replace(/\/+$/, "");
              if (stripped && stripped !== "/") {
                basePath = stripped.startsWith("/") ? stripped : `/${stripped}`;
                const firstSeg = stripped.replace(/^\/+/, "").split("/")[0];
                if (firstSeg && /^[a-z0-9][a-z0-9-]{2,}$/i.test(firstSeg) && !/^v\d+$/i.test(firstSeg) && firstSeg.toLowerCase() !== "api") {
                  targetService = firstSeg.toLowerCase();
                }
              }
            }
          } catch {
            // ignore
          }
          if (className) {
            surfaces.push({
              surface_id: `outbound:HTTP:nswag:${targetService ?? className}`,
              kind: "outbound_call",
              facet: "outbound_calls",
              package_root: pkgRoot,
              denominator: "declarative_spec",
              extractor: "nswag-client",
              file: relFile,
              symbol: className,
              details: {
                method: "HTTP",
                path: basePath,
                ...(rawUrl ? { url: rawUrl } : {}),
                ...(host ? { host } : {}),
                ...(targetService ? { target_service: targetService } : {}),
                client_class: className,
                client_kind: "nswag-client",
              },
            });
          }
        }
      }
      continue;
    }

    // Apollo Federation Router config (router.yaml / supergraph.yaml)
    if ((base === "router.yaml" || base === "router.yml" || base === "supergraph.yaml" || base === "supergraph.yml") && !TEST_SPEC_DIR_RX.test(normRel)) {
      const doc = parseStructuredDoc(absFile);
      if (doc) {
        const seenSg = new Set<string>();
        for (const mapVal of [doc.subgraphs, doc.override_subgraph_url]) {
          if (!mapVal || typeof mapVal !== "object" || Array.isArray(mapVal)) continue;
          for (const [sgName, sgVal] of Object.entries(mapVal as Record<string, unknown>)) {
            if (sgName === "all" || seenSg.has(sgName)) continue;
            seenSg.add(sgName);
            const sgUrl =
              typeof sgVal === "string"
                ? sgVal
                : sgVal && typeof sgVal === "object" && typeof (sgVal as Record<string, unknown>).routing_url === "string"
                  ? ((sgVal as Record<string, unknown>).routing_url as string)
                  : undefined;
            let sgPath = "/graphql";
            let sgHost: string | undefined;
            if (sgUrl && /^https?:\/\//i.test(sgUrl)) {
              try {
                const u = new URL(sgUrl);
                sgHost = u.host;
                sgPath = u.pathname || "/graphql";
              } catch {
                // ignore
              }
            }
            surfaces.push({
              surface_id: `outbound:GRAPHQL:subgraph:${sgName}`,
              kind: "outbound_call",
              facet: "outbound_calls",
              package_root: pkgRoot,
              denominator: "declarative_spec",
              extractor: "apollo-router-subgraph",
              file: relFile,
              symbol: sgName,
              details: {
                method: "POST",
                path: sgPath,
                subgraph: sgName,
                ...(sgUrl ? { url: sgUrl } : {}),
                ...(sgHost ? { host: sgHost } : {}),
                client_kind: "apollo-router-subgraph",
              },
            });
          }
        }
      }
      continue;
    }

    if (
      (ext === ".json" || ext === ".yaml" || ext === ".yml") &&
      (base.includes("openapi") ||
        base.includes("swagger") ||
        base.includes("asyncapi") ||
        (isClientOpenApiSpecPath(relFile, absFile) && looksLikeOpenApiOrAsyncApiFile(absFile)))
    ) {
      const role = isApiFixtureFile(relFile) ? "fixture" : isClientOpenApiSpecPath(relFile, absFile) ? "client" : "spec";
      if (role === "spec" && isStaticDocsOrUnmountedSpec(normRel, pkgRoot)) {
        continue;
      }
      const rawBytes = fs.readFileSync(absFile);
      const hashKey = `${pkgRoot}|${role}|${crypto.createHash("sha256").update(rawBytes).digest("hex")}`;
      if (seenSpecHashes.has(hashKey)) continue; // Deduplicate identical copies within the same package & role
      seenSpecHashes.add(hashKey);

      const doc = parseStructuredDoc(absFile);
      if (!doc) {
        onInvalidSpec?.(relFile, pkgRoot, rawBytes.toString("utf8").split(/\r?\n/).every(line => /^\s*(?:#.*)?$/.test(line)));
        continue;
      }
      surfaces.push(...extractOpenApiSurfaces(doc, relFile, pkgRoot, absFile));
      surfaces.push(...extractAsyncApiSurfaces(doc, relFile, pkgRoot));
      continue;
    }

    if ((ext === ".yaml" || ext === ".yml") && !TEST_SPEC_DIR_RX.test(normRel)) {
      surfaces.push(...extractK8sAndHelmSurfaces(absFile, relFile, pkgRoot));
    }
  }

  // Extract directory-scoped Terraform & Terragrunt surfaces (resolving variables, locals, tfvars, and parent accounts)
  for (const dirKey of [...terraformFilesByDir.keys()].sort()) {
    const dirFiles = terraformFilesByDir.get(dirKey);
    if (dirFiles && dirFiles.length > 0) {
      surfaces.push(...extractTerraformDirectorySurfaces(dirFiles));
    }
  }

  // Fallback to appsettings.Development.json for packages whose appsettings.json lacked a DB connection
  if (devAppSettingsFiles.length > 0) {
    const existingAppSettingsStoreKeys = new Set(
      surfaces
        .filter((s) => s.extractor === "dotnet-appsettings-store")
        .map((s) => `${s.package_root}::${s.surface_id}`),
    );
    for (const devFile of devAppSettingsFiles) {
      const doc = parseStructuredDoc(devFile.absFile);
      if (!doc) continue;
      const devStores = extractDotNetAppSettingsSurfaces(doc, devFile.relFile, devFile.pkgRoot, { storesOnly: true });
      for (const s of devStores) {
        const key = `${devFile.pkgRoot}::${s.surface_id}`;
        if (existingAppSettingsStoreKeys.has(key)) continue;
        existingAppSettingsStoreKeys.add(key);
        surfaces.push(s);
      }
    }
  }

  // Apply cross-file ALTER TABLE ... ADD COLUMN and FOREIGN KEY constraints, then deduplicate multi-dialect SQL tables
  applySqlAlterColumnsToSurfaces(surfaces, crossFileSqlAlters);
  applySqlForeignKeysToSurfaces(surfaces, crossFileSqlFks);
  const dedupedSql = deduplicateSqlDdlSurfaces(surfaces);

  // Deduplicate AsyncAPI 3.x vs 2.x surfaces per package_root (prefer AsyncAPI 3.x when both exist)
  const asyncV3Channels = new Set<string>();
  for (const s of dedupedSql) {
    if (s.extractor.startsWith("asyncapi-3.")) {
      const ch = String(s.details?.channel ?? s.surface_id);
      asyncV3Channels.add(`${s.package_root}::${ch}`);
    }
  }
  const seenAsyncSurface = new Set<string>();
  const finalSurfaces = dedupedSql.filter((s) => {
    if (!s.extractor.startsWith("asyncapi-")) return true;
    const ch = String(s.details?.channel ?? s.surface_id);
    if (s.extractor.startsWith("asyncapi-2.") && asyncV3Channels.has(`${s.package_root}::${ch}`)) {
      return false;
    }
    const key = `${s.package_root}::${s.surface_id}`;
    if (seenAsyncSurface.has(key)) return false;
    seenAsyncSurface.add(key);
    return true;
  });

  // Group Salesforce Custom Metadata (*.md-meta.xml) by type into compact summary surfaces
  finalSurfaces.push(...extractSalesforceCustomMetadataSummaries(repoDir, allFiles, packageRoots));

  return finalSurfaces;
}
