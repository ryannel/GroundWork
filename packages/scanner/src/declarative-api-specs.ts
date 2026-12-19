import fs from "node:fs";
import path from "node:path";
import { apiObservationRole } from "@groundwork/schema";
import type { SurfaceRecord } from "@groundwork/schema";

function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
}

/**
 * Checks ancestor `.csproj` files (up to 4 levels up) for `<Protobuf Include="..." GrpcServices="..." />`
 * referencing this `.proto` file. Returns `"client"` if all matching entries declare `GrpcServices="Client"`,
 * `"none"` if all declare `GrpcServices="None"`, or `"server"` / `undefined` otherwise.
 */
function detectCsprojProtobufRole(absFile: string): "client" | "none" | "server" | undefined {
  const fileName = path.basename(absFile).toLowerCase();
  const normAbs = absFile.replace(/\\/g, "/").toLowerCase();
  let dir = path.dirname(absFile);
  let sawClient = false;
  let sawServer = false;
  let sawNone = false;

  for (let depth = 0; depth < 5; depth++) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      break;
    }
    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith(".csproj")) continue;
      let text: string;
      try {
        text = fs.readFileSync(path.join(dir, entry), "utf8");
      } catch {
        continue;
      }
      const protoRx = /<Protobuf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Protobuf>)/gi;
      let pm: RegExpExecArray | null;
      while ((pm = protoRx.exec(text)) !== null) {
        const attrs = pm[1] ?? "";
        const body = pm[2] ?? "";
        const inc = attrs.match(/\bInclude\s*=\s*["']([^"']+)["']/i)?.[1];
        if (!inc) continue;
        const normInc = inc.replace(/\\/g, "/").toLowerCase().replace(/^\.\//, "");
        const matches =
          normInc === fileName ||
          normInc.endsWith(`/${fileName}`) ||
          normAbs.endsWith(`/${normInc}`);
        if (!matches) continue;

        const grpcServices = (
          attrs.match(/\bGrpcServices\s*=\s*["']([^"']+)["']/i)?.[1] ??
          body.match(/<GrpcServices>\s*([^<]+?)\s*<\/GrpcServices>/i)?.[1] ??
          ""
        ).trim().toLowerCase();

        if (grpcServices === "client") {
          sawClient = true;
        } else if (grpcServices === "none") {
          sawNone = true;
        } else if (grpcServices === "server" || grpcServices === "both" || grpcServices === "") {
          sawServer = true;
        }
      }
    }
    if (sawServer || sawClient || sawNone) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  if (sawServer) return "server";
  if (sawClient) return "client";
  if (sawNone) return "none";
  return undefined;
}

/**
 * Extracts gRPC service RPC methods from `.proto` files as deterministic `route` surfaces.
 */
export function extractProtoSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const csprojRole = detectCsprojProtobufRole(absFile);
  if (csprojRole === "none") return [];

  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8");
  } catch {
    return [];
  }

  const lines = raw.split(/\r?\n/);
  const cleaned = stripComments(raw);
  const pkgMatch = cleaned.match(/\bpackage\s+([a-zA-Z0-9_.]+)\s*;/);
  const protoPkg = pkgMatch?.[1];

  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();

  const serviceRx = /\bservice\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let sm: RegExpExecArray | null;
  while ((sm = serviceRx.exec(cleaned)) !== null) {
    const serviceName = sm[1]!;
    // Find matching closing brace for this service block
    let depth = 1;
    let pos = sm.index + sm[0].length;
    while (pos < cleaned.length && depth > 0) {
      const ch = cleaned[pos]!;
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      pos++;
    }
    const body = cleaned.slice(sm.index + sm[0].length, pos - 1);

    const rpcRx = /\brpc\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*(stream\s+)?([A-Za-z0-9_.]+)\s*\)\s*returns\s*\(\s*(stream\s+)?([A-Za-z0-9_.]+)\s*\)/g;
    let rm: RegExpExecArray | null;
    while ((rm = rpcRx.exec(body)) !== null) {
      const rpcName = rm[1]!;
      const reqStream = Boolean(rm[2]);
      const reqType = rm[3]!;
      const resStream = Boolean(rm[4]);
      const resType = rm[5]!;
      const fullService = protoPkg ? `${protoPkg}.${serviceName}` : serviceName;
      const rpcPath = `/${fullService}/${rpcName}`;
      const surfaceId = `route:gRPC:${rpcPath}`;
      if (seen.has(surfaceId)) continue;
      seen.add(surfaceId);

      // Approximate 1-based line number from raw file
      const lineIdx = lines.findIndex((l) => new RegExp(`\\brpc\\s+${rpcName}\\b`).test(l));
      surfaces.push({
        surface_id: surfaceId,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "declarative_spec",
        extractor: "protobuf-grpc",
        file: relFile,
        ...(lineIdx >= 0 ? { lines: [lineIdx + 1, lineIdx + 1] } : {}),
        symbol: `${serviceName}.${rpcName}`,
        details: {
          method: "gRPC",
          path: rpcPath,
          service: fullService,
          rpc: rpcName,
          request_type: reqType,
          response_type: resType,
          ...(reqStream || resStream ? { streaming: reqStream && resStream ? "bidi" : reqStream ? "client" : "server" } : {}),
        },
      });
    }
  }

  return surfaces.map((s) => (csprojRole === "client" || apiObservationRole(s) === "client_contract") ? {
    ...s,
    kind: "outbound_call",
    facet: "outbound_calls",
    surface_id: `outbound:gRPC:${s.details?.path}@${relFile}`,
    details: { ...s.details, client_kind: "protobuf-client-spec" },
  } : s);
}

/**
 * Parses GraphQL SDL text (`type Query / Mutation / Subscription`) into `SurfaceRecord`s.
 * Shared between `.graphql`/`.gql`/`.graphqls` files and inline code-first SDL (e.g. Apollo/Yoga `gql` template literals).
 */
export function extractGraphqlSdlSurfaces(
  raw: string,
  relFile: string,
  pkgRoot: string,
  opts?: {
    extractor?: string;
    denominator?: "declarative_spec" | "source_heuristic";
    lineOffset?: number;
  },
): SurfaceRecord[] {
  const extractor = opts?.extractor ?? "graphql-schema";
  const denominator = opts?.denominator ?? "declarative_spec";
  const lineOffset = opts?.lineOffset ?? 0;

  // Strip triple-quoted descriptions and # comments while preserving line count
  const stripped = raw
    .replace(/"""[\s\S]*?"""/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/#[^\n]*/g, "");
  const lines = stripped.split(/\r?\n/);

  // Parse standalone SDL type / input / interface / enum definitions so operations carry resolved field schemas
  type SdlField = { name: string; type: string; required: boolean };
  const sdlTypeFields = new Map<string, SdlField[]>();
  const typeDefRx = /\b(?:extend\s+)?(type|input|interface|enum)\s+([A-Za-z_][A-Za-z0-9_]*)\b[^{]*\{/g;
  let dm: RegExpExecArray | null;
  while ((dm = typeDefRx.exec(stripped)) !== null) {
    const kind = dm[1]!;
    const typeName = dm[2]!;
    if (typeName === "Query" || typeName === "Mutation" || typeName === "Subscription") continue;
    let d = 1;
    let p = dm.index + dm[0].length;
    while (p < stripped.length && d > 0) {
      if (stripped[p] === "{") d++;
      else if (stripped[p] === "}") d--;
      p++;
    }
    const tBody = stripped.slice(dm.index + dm[0].length, p - 1);
    const parsed: SdlField[] = [];
    if (kind === "enum") {
      for (const line of tBody.split(/\r?\n/)) {
        const em = line.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\b/);
        if (em?.[1] && !em[1].startsWith("__")) {
          parsed.push({ name: em[1], type: "enum", required: false });
        }
      }
    } else {
      const fRx = /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\([^)]*\))?\s*:\s*(\[[^\]]+\]!?|[a-zA-Z_][a-zA-Z0-9_]*!?)/gm;
      let fm: RegExpExecArray | null;
      while ((fm = fRx.exec(tBody)) !== null) {
        if (fm[1]!.startsWith("__")) continue;
        const ft = fm[2]!.trim();
        parsed.push({ name: fm[1]!, type: ft, required: ft.endsWith("!") });
      }
    }
    if (parsed.length > 0) {
      const existing = sdlTypeFields.get(typeName) ?? [];
      sdlTypeFields.set(typeName, [...existing, ...parsed]);
    }
  }
  const unwrapGqlTypeName = (t: string): string => t.replace(/[\[\]!\s]/g, "");

  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();

  const rootRx = /\b(?:extend\s+)?type\s+(Query|Mutation|Subscription)\b[^{]*\{/g;
  let tm: RegExpExecArray | null;
  while ((tm = rootRx.exec(stripped)) !== null) {
    const rootKind = tm[1] as "Query" | "Mutation" | "Subscription";
    let depth = 1;
    let pos = tm.index + tm[0].length;
    while (pos < stripped.length && depth > 0) {
      const ch = stripped[pos]!;
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      pos++;
    }
    const body = stripped.slice(tm.index + tm[0].length, pos - 1);

    // Parse top-level fields preserving optional argument list `(...)`
    const bodyFields: Array<{ name: string; argsRaw: string; returnType: string }> = [];
    let idx = 0;
    while (idx < body.length) {
      // Skip whitespace
      while (idx < body.length && /\s/.test(body[idx]!)) idx++;
      if (idx >= body.length) break;
      const nameMatch = body.slice(idx).match(/^([a-zA-Z_][a-zA-Z0-9_]*)/);
      if (!nameMatch) {
        // Skip to next line
        const nl = body.indexOf("\n", idx);
        if (nl < 0) break;
        idx = nl + 1;
        continue;
      }
      const fieldName = nameMatch[1]!;
      idx += fieldName.length;
      while (idx < body.length && /\s/.test(body[idx]!)) idx++;

      let argsRaw = "";
      if (body[idx] === "(") {
        let pDepth = 1;
        const startArgs = idx + 1;
        idx++;
        while (idx < body.length && pDepth > 0) {
          if (body[idx] === "(") pDepth++;
          else if (body[idx] === ")") pDepth--;
          idx++;
        }
        argsRaw = body.slice(startArgs, idx - 1);
        while (idx < body.length && /\s/.test(body[idx]!)) idx++;
      }

      if (body[idx] !== ":") {
        const nl = body.indexOf("\n", idx);
        if (nl < 0) break;
        idx = nl + 1;
        continue;
      }
      idx++; // skip ':'
      const restLine = body.slice(idx).match(/^\s*([^\n@]+)/);
      const returnType = (restLine?.[1] ?? "").trim();
      const nl = body.indexOf("\n", idx);
      idx = nl < 0 ? body.length : nl + 1;

      if (fieldName.startsWith("__") || !returnType) continue;
      bodyFields.push({ name: fieldName, argsRaw, returnType });
    }

    for (const { name: fieldName, argsRaw, returnType } of bodyFields) {
      const lineIdx = lines.findIndex((l) => new RegExp(`^\\s*${fieldName}\\s*(?:\\(|:)`).test(l));
      const lineNum = lineIdx >= 0 ? lineOffset + lineIdx + 1 : undefined;

      // Parse GraphQL arguments like `id: ID!, marketId: String = "SE"`
      const parameters: Array<{ name: string; in: string; type: string; required: boolean }> = [];
      if (argsRaw.trim()) {
        const argRx = /([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(\[[^\]]+\]!?|[a-zA-Z_][a-zA-Z0-9_]*!?)/g;
        let am: RegExpExecArray | null;
        while ((am = argRx.exec(argsRaw)) !== null) {
          const argType = am[2]!.trim();
          parameters.push({
            name: am[1]!,
            in: "argument",
            type: argType,
            required: argType.endsWith("!"),
          });
        }
      }

      // Resolve input argument object type & return type fields from parsed SDL type definitions
      const inputArg = parameters.find((p) => sdlTypeFields.has(unwrapGqlTypeName(p.type)));
      const inputTypeName = inputArg ? unwrapGqlTypeName(inputArg.type) : undefined;
      const inputFields = inputTypeName ? sdlTypeFields.get(inputTypeName) : undefined;
      const retTypeName = unwrapGqlTypeName(returnType);
      const retFields = sdlTypeFields.get(retTypeName);

      if (rootKind === "Subscription") {
        const surfaceId = `subscription:gql:${fieldName}`;
        if (seen.has(surfaceId)) continue;
        seen.add(surfaceId);
        surfaces.push({
          surface_id: surfaceId,
          kind: "subscription",
          facet: "messages_consumed",
          package_root: pkgRoot,
          denominator,
          extractor,
          file: relFile,
          ...(lineNum !== undefined ? { lines: [lineNum, lineNum] } : {}),
          symbol: `Subscription.${fieldName}`,
          details: {
            channel: `Subscription.${fieldName}`,
            operation: fieldName,
            operation_type: "subscription",
            return_type: returnType,
            protocol: "graphql",
            ...(parameters.length > 0 ? { parameters } : {}),
            ...(retFields && retFields.length > 0
              ? {
                  responses: [
                    {
                      status: "200",
                      description: returnType,
                      content_type: "application/json",
                      schema_name: returnType,
                      fields: retFields,
                    },
                  ],
                }
              : {}),
          },
        });
      } else {
        const method = rootKind === "Mutation" ? "GQL_MUTATION" : "GQL_QUERY";
        const gqlPath = `/graphql#${rootKind}.${fieldName}`;
        const surfaceId = `route:${method}:${gqlPath}`;
        if (seen.has(surfaceId)) continue;
        seen.add(surfaceId);
        surfaces.push({
          surface_id: surfaceId,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator,
          extractor,
          file: relFile,
          ...(lineNum !== undefined ? { lines: [lineNum, lineNum] } : {}),
          symbol: `${rootKind}.${fieldName}`,
          details: {
            method,
            path: gqlPath,
            protocol: "graphql",
            operation_type: rootKind.toLowerCase(),
            operation: fieldName,
            return_type: returnType,
            ...(parameters.length > 0 ? { parameters } : {}),
            ...(inputFields && inputFields.length > 0 && inputTypeName
              ? {
                  request_body: {
                    content_type: "application/graphql",
                    required: inputArg?.required ?? true,
                    schema_name: inputTypeName,
                    fields: inputFields,
                  },
                }
              : {}),
            ...(retFields && retFields.length > 0
              ? {
                  responses: [
                    {
                      status: "200",
                      description: returnType,
                      content_type: "application/json",
                      schema_name: returnType,
                      fields: retFields,
                    },
                  ],
                }
              : {}),
          },
        });
      }
    }
  }

  return surfaces;
}

/**
 * Parses GraphQL client operation documents (`query Foo { field }`, `mutation Bar { field }`,
 * `subscription Baz { field }`) into concrete `outbound_call` `SurfaceRecord`s with resolved
 * `/graphql#Query.<field>` paths. Shared between `.graphql`/`.gql` operation files and inline
 * `gql\`...\`` / `graphql(...)` literals in source code.
 */
export function extractGraphqlClientOperationSurfaces(
  raw: string,
  relFile: string,
  pkgRoot: string,
  opts?: {
    extractor?: string;
    denominator?: "declarative_spec" | "source_heuristic";
    lineOffset?: number;
    basePath?: string;
  },
): SurfaceRecord[] {
  const extractor = opts?.extractor ?? "graphql-operation";
  const denominator = opts?.denominator ?? "declarative_spec";
  const lineOffset = opts?.lineOffset ?? 0;
  const basePath = opts?.basePath ?? "/graphql";

  // Strip # comments while preserving line numbers
  const stripped = raw.replace(/#[^\n]*/g, "");
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();

  const opRx = /(?:^|[\s;}])(query|mutation|subscription)(?:\s+([A-Za-z_][A-Za-z0-9_]*))?\s*(?:\([^)]*\))?(?:\s*@[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?)*\s*\{/g;
  let om: RegExpExecArray | null;
  while ((om = opRx.exec(stripped)) !== null) {
    const opKind = om[1] as "query" | "mutation" | "subscription";
    const opName = om[2];
    const rootKind = opKind === "mutation" ? "Mutation" : opKind === "subscription" ? "Subscription" : "Query";

    const bodyStart = om.index + om[0].length;
    let depth = 1;
    let pos = bodyStart;
    while (pos < stripped.length && depth > 0) {
      const ch = stripped[pos]!;
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      pos++;
    }
    if (depth !== 0) continue;
    const body = stripped.slice(bodyStart, pos - 1);
    const bodyLineOffset = lineOffset + stripped.slice(0, bodyStart).split("\n").length - 1;

    // Extract top-level root field names from the operation's selection set
    let i = 0;
    while (i < body.length) {
      // Skip whitespace and commas
      while (i < body.length && /[\s,]/.test(body[i]!)) i++;
      if (i >= body.length) break;

      // Skip fragment spreads `...Frag` and inline fragments `... on Type { ... }`
      if (body.startsWith("...", i)) {
        i += 3;
        while (i < body.length && /\s/.test(body[i]!)) i++;
        if (body.startsWith("on", i) && /\s/.test(body[i + 2] ?? "")) {
          i += 2;
          while (i < body.length && /\s/.test(body[i]!)) i++;
          const typeM = body.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
          if (typeM) i += typeM[0].length;
        } else {
          const fragM = body.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
          if (fragM) i += fragM[0].length;
        }
        // Skip directives and nested selection set if present
        while (i < body.length && /\s/.test(body[i]!)) i++;
        while (body[i] === "@") {
          const dirM = body.slice(i).match(/^@[A-Za-z_][A-Za-z0-9_]*/);
          i += dirM ? dirM[0].length : 1;
          while (i < body.length && /\s/.test(body[i]!)) i++;
          if (body[i] === "(") {
            let pDepth = 1;
            i++;
            while (i < body.length && pDepth > 0) {
              if (body[i] === "(") pDepth++;
              else if (body[i] === ")") pDepth--;
              i++;
            }
          }
          while (i < body.length && /\s/.test(body[i]!)) i++;
        }
        if (body[i] === "{") {
          let bDepth = 1;
          i++;
          while (i < body.length && bDepth > 0) {
            if (body[i] === "{") bDepth++;
            else if (body[i] === "}") bDepth--;
            i++;
          }
        }
        continue;
      }

      const fieldStart = i;
      const identM = body.slice(i).match(/^([A-Za-z_][A-Za-z0-9_]*)/);
      if (!identM) {
        i++;
        continue;
      }
      let fieldName = identM[1]!;
      i += fieldName.length;
      while (i < body.length && /\s/.test(body[i]!)) i++;

      // Handle alias `myAlias: actualField`
      if (body[i] === ":") {
        i++;
        while (i < body.length && /\s/.test(body[i]!)) i++;
        const realM = body.slice(i).match(/^([A-Za-z_][A-Za-z0-9_]*)/);
        if (realM) {
          fieldName = realM[1]!;
          i += fieldName.length;
          while (i < body.length && /\s/.test(body[i]!)) i++;
        }
      }

      // Skip arguments `(...)`
      if (body[i] === "(") {
        let pDepth = 1;
        i++;
        while (i < body.length && pDepth > 0) {
          if (body[i] === "(") pDepth++;
          else if (body[i] === ")") pDepth--;
          i++;
        }
        while (i < body.length && /\s/.test(body[i]!)) i++;
      }

      // Skip directives `@dir(...)`
      while (body[i] === "@") {
        const dirM = body.slice(i).match(/^@[A-Za-z_][A-Za-z0-9_]*/);
        i += dirM ? dirM[0].length : 1;
        while (i < body.length && /\s/.test(body[i]!)) i++;
        if (body[i] === "(") {
          let pDepth = 1;
          i++;
          while (i < body.length && pDepth > 0) {
            if (body[i] === "(") pDepth++;
            else if (body[i] === ")") pDepth--;
            i++;
          }
        }
        while (i < body.length && /\s/.test(body[i]!)) i++;
      }

      // Skip nested selection set `{ ... }`
      if (body[i] === "{") {
        let bDepth = 1;
        i++;
        while (i < body.length && bDepth > 0) {
          if (body[i] === "{") bDepth++;
          else if (body[i] === "}") bDepth--;
          i++;
        }
      }

      if (fieldName.startsWith("__")) continue;
      const lineNum = bodyLineOffset + body.slice(0, fieldStart).split("\n").length;
      const surfaceId = `outbound:GRAPHQL:${opKind}:${fieldName}@${relFile}#L${lineNum}`;
      if (seen.has(surfaceId)) continue;
      seen.add(surfaceId);

      surfaces.push({
        surface_id: surfaceId,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator,
        extractor,
        file: relFile,
        lines: [lineNum, lineNum],
        symbol: `${rootKind}.${fieldName}`,
        details: {
          method: "POST",
          protocol: "graphql",
          path: `${basePath}#${rootKind}.${fieldName}`,
          operation_type: opKind,
          operation: fieldName,
          ...(opName ? { operation_name: opName } : {}),
          client_kind: "graphql-operation",
        },
      });
    }
  }

  return surfaces;
}

const CLIENT_GRAPHQL_PATH_RX =
  /(?:^|\/)(?:tools\/generatequeryrequests|graphql-codegen|codegen|__generated__|generated\/graphql|gql\/client)\//i;

/**
 * Extracts Query, Mutation, and Subscription operations from `.graphql` / `.gql` / `.graphqls` schema
 * and client operation files.
 * Downloaded client-side schemas (under `clients/`, `providers/`, `sdks/`, `codegen/`, etc.) are classified
 * as outbound client contracts rather than server routes.
 */
export function extractGraphqlSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8");
  } catch {
    return [];
  }

  const sdlSurfaces = extractGraphqlSdlSurfaces(raw, relFile, pkgRoot);
  const normRel = relFile.replace(/\\/g, "/");
  const isClientPath = CLIENT_GRAPHQL_PATH_RX.test(normRel);

  const mappedSdl: SurfaceRecord[] = sdlSurfaces.map((s) => {
    if (isClientPath || apiObservationRole(s) === "client_contract") {
      const opType = typeof s.details?.operation_type === "string" ? s.details.operation_type : "query";
      const opName = typeof s.details?.operation === "string" ? s.details.operation : s.symbol ?? "operation";
      return {
        ...s,
        kind: "outbound_call",
        facet: "outbound_calls",
        surface_id: `outbound:GRAPHQL:${opType}:${opName}@${relFile}`,
        details: {
          ...s.details,
          method: "POST",
          protocol: "graphql",
          client_kind: "graphql-client-spec",
        },
      };
    }
    return s;
  });

  const clientOpSurfaces = extractGraphqlClientOperationSurfaces(raw, relFile, pkgRoot);
  return [...mappedSdl, ...clientOpSurfaces];
}

export function isApiSpecExtension(ext: string): boolean {
  return ext === ".proto" || ext === ".graphql" || ext === ".gql" || ext === ".graphqls";
}

export function extractApiSpecSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const ext = path.extname(absFile).toLowerCase();
  if (ext === ".proto") return extractProtoSurfaces(absFile, relFile, pkgRoot);
  if (ext === ".graphql" || ext === ".gql" || ext === ".graphqls") return extractGraphqlSurfaces(absFile, relFile, pkgRoot);
  return [];
}
