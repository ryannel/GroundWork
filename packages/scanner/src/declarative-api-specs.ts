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
 * Extracts Query, Mutation, and Subscription operations from `.graphql` / `.gql` schema files.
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

  // Strip triple-quoted descriptions and # comments while preserving line count
  const stripped = raw
    .replace(/"""[\s\S]*?"""/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/#[^\n]*/g, "");
  const lines = stripped.split(/\r?\n/);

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

    // Strip argument lists `(...)` (which may span multiple lines) so we only match top-level field names
    let noArgs = "";
    let parenDepth = 0;
    for (let i = 0; i < body.length; i++) {
      const ch = body[i]!;
      if (ch === "(") parenDepth++;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (parenDepth === 0) noArgs += ch;
    }

    const fieldRx = /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*([^\n@]+)/gm;
    let fm: RegExpExecArray | null;
    while ((fm = fieldRx.exec(noArgs)) !== null) {
      const fieldName = fm[1]!;
      if (fieldName.startsWith("__")) continue;
      const returnType = fm[2]!.trim();
      const lineIdx = lines.findIndex((l) => new RegExp(`^\\s*${fieldName}\\s*(?:\\(|:)`).test(l));

      if (rootKind === "Subscription") {
        const surfaceId = `subscription:gql:${fieldName}`;
        if (seen.has(surfaceId)) continue;
        seen.add(surfaceId);
        surfaces.push({
          surface_id: surfaceId,
          kind: "subscription",
          facet: "messages_consumed",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor: "graphql-schema",
          file: relFile,
          ...(lineIdx >= 0 ? { lines: [lineIdx + 1, lineIdx + 1] } : {}),
          symbol: `Subscription.${fieldName}`,
          details: {
            channel: `Subscription.${fieldName}`,
            operation: fieldName,
            return_type: returnType,
            protocol: "graphql",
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
          denominator: "declarative_spec",
          extractor: "graphql-schema",
          file: relFile,
          ...(lineIdx >= 0 ? { lines: [lineIdx + 1, lineIdx + 1] } : {}),
          symbol: `${rootKind}.${fieldName}`,
          details: {
            method,
            path: gqlPath,
            operation_type: rootKind.toLowerCase(),
            operation: fieldName,
            return_type: returnType,
          },
        });
      }
    }
  }

  return surfaces;
}

export function isApiSpecExtension(ext: string): boolean {
  return ext === ".proto" || ext === ".graphql" || ext === ".gql";
}

export function extractApiSpecSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const ext = path.extname(absFile).toLowerCase();
  if (ext === ".proto") return extractProtoSurfaces(absFile, relFile, pkgRoot);
  if (ext === ".graphql" || ext === ".gql") return extractGraphqlSurfaces(absFile, relFile, pkgRoot);
  return [];
}
