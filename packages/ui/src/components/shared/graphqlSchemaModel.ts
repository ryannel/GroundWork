import type { ApiFieldSpec, ApiParamSpec, RichEndpointSpec } from "./ApiReferenceView";

export type GraphqlTypeKind = "object" | "input" | "enum" | "scalar";

export interface GraphqlTypeUsage {
  readonly operationKey: string;
  readonly operationName: string;
  readonly operationType: "query" | "mutation" | "subscription";
  readonly role: "argument" | "return";
  readonly endpointPath: string;
}

export interface GraphqlTypeDef {
  readonly name: string;
  readonly kind: GraphqlTypeKind;
  readonly fields: readonly ApiFieldSpec[];
  readonly usedBy: readonly GraphqlTypeUsage[];
}

export interface GraphqlOperationEntry {
  readonly key: string;
  readonly name: string;
  readonly operationType: "query" | "mutation" | "subscription";
  readonly endpointPath: string;
  readonly schemaName?: string;
  readonly returnType?: string;
  readonly returnTypeBase?: string;
  readonly arguments: readonly ApiParamSpec[];
  readonly endpoint: RichEndpointSpec;
}

export interface GraphqlSchemaMount {
  readonly endpointPath: string;
  readonly schemaName?: string;
  readonly queries: readonly GraphqlOperationEntry[];
  readonly mutations: readonly GraphqlOperationEntry[];
  readonly subscriptions: readonly GraphqlOperationEntry[];
}

export interface GraphqlSchemaIndex {
  readonly mounts: readonly GraphqlSchemaMount[];
  readonly operations: readonly GraphqlOperationEntry[];
  readonly types: ReadonlyMap<string, GraphqlTypeDef>;
  readonly typeList: readonly GraphqlTypeDef[];
}

const BUILTIN_SCALARS = new Set([
  "ID",
  "String",
  "Int",
  "Float",
  "Boolean",
  "DateTime",
  "DateTimeOffset",
  "DateOnly",
  "Date",
  "UUID",
  "Guid",
  "Decimal",
  "Long",
  "JSON",
  "Upload",
  "Void",
  "Any",
  "string",
  "int",
  "long",
  "bool",
  "boolean",
  "double",
  "float",
  "decimal",
  "number",
  "void",
  "object",
  "unknown",
]);

export function isBuiltinGraphqlScalar(name: string): boolean {
  return BUILTIN_SCALARS.has(name) || BUILTIN_SCALARS.has(name.toLowerCase());
}

/**
 * Strip GraphQL list/non-null wrappers (`[Type!]!`), C#/TS nullability (`?`),
 * array brackets (`Type[]`), and schema ID prefixes (`schema:svc/Type`) to get the base type name.
 */
export function unwrapGraphqlTypeName(raw?: string): string {
  if (!raw) return "";
  let s = raw.trim();
  s = s.replace(/^schema:[^/]+\//, "").replace(/^schema:/, "");
  // Unwrap Task<T>, IEnumerable<T>, List<T>, Array<T>, Promise<T>
  const genericM = s.match(/^(?:ValueTask|Task|Promise|Array|IEnumerable|IQueryable|IReadOnlyList|IReadOnlyCollection|ICollection|List|HashSet|Connection)<(.+)>\??$/);
  if (genericM?.[1]) s = genericM[1].trim();
  // Strip outer [...] / ! / ? / []
  s = s.replace(/^\[+/, "").replace(/[\]!?]+$/g, "").replace(/\[\]$/, "").replace(/[!?]+$/, "").trim();
  if (s.includes(".")) s = s.split(".").pop() ?? s;
  return s;
}

/** Format a type string as clean GraphQL SDL type syntax. */
export function toSdlType(raw?: string, required?: boolean): string {
  if (!raw) return "String";
  let t = raw.trim();
  // Normalize common C#/TS primitives to GraphQL scalars
  const lower = t.replace(/[!?]$/, "").toLowerCase();
  if (lower === "string") t = t.endsWith("!") ? "String!" : "String";
  else if (lower === "bool" || lower === "boolean") t = t.endsWith("!") ? "Boolean!" : "Boolean";
  else if (lower === "int" || lower === "int32" || lower === "integer") t = t.endsWith("!") ? "Int!" : "Int";
  else if (lower === "float" || lower === "double" || lower === "decimal" || lower === "number") {
    t = t.endsWith("!") ? "Float!" : "Float";
  } else if (lower === "guid" || lower === "uuid") {
    t = t.endsWith("!") ? "ID!" : "ID";
  } else if (t.endsWith("[]")) {
    t = `[${toSdlType(t.slice(0, -2))}]`;
  } else if (t.endsWith("?")) {
    t = t.slice(0, -1);
  }
  if (required && !t.endsWith("!")) t = `${t}!`;
  return t;
}

export function buildGraphqlSchemaIndex(endpoints: readonly RichEndpointSpec[]): GraphqlSchemaIndex {
  const mountMap = new Map<
    string,
    {
      endpointPath: string;
      schemaName?: string;
      queries: GraphqlOperationEntry[];
      mutations: GraphqlOperationEntry[];
      subscriptions: GraphqlOperationEntry[];
    }
  >();

  const operations: GraphqlOperationEntry[] = [];

  interface MutableType {
    name: string;
    kind: GraphqlTypeKind;
    fields: Map<string, ApiFieldSpec>;
    usedBy: GraphqlTypeUsage[];
    usedByKeys: Set<string>;
  }
  const typeMap = new Map<string, MutableType>();

  const ensureType = (name: string, suggestedKind: GraphqlTypeKind): MutableType | null => {
    const clean = unwrapGraphqlTypeName(name);
    if (!clean || isBuiltinGraphqlScalar(clean) || /\s/.test(clean) || clean.length > 80) return null;
    const existing = typeMap.get(clean);
    if (existing) {
      // Prefer explicit input/enum over generic object if we learned more
      if (existing.kind === "object" && suggestedKind === "input" && existing.fields.size === 0) {
        existing.kind = "input";
      }
      return existing;
    }
    const created: MutableType = {
      name: clean,
      kind: suggestedKind,
      fields: new Map(),
      usedBy: [],
      usedByKeys: new Set(),
    };
    typeMap.set(clean, created);
    return created;
  };

  const addFields = (t: MutableType | null, fields: readonly ApiFieldSpec[]) => {
    if (!t || fields.length === 0) return;
    const allEnum = fields.every((f) => f.type.toLowerCase() === "enum");
    if (allEnum) t.kind = "enum";
    for (const f of fields) {
      if (!t.fields.has(f.name)) {
        t.fields.set(f.name, f);
      }
    }
  };

  const addUsage = (t: MutableType | null, usage: GraphqlTypeUsage) => {
    if (!t) return;
    const key = `${usage.operationKey}:${usage.role}`;
    if (t.usedByKeys.has(key)) return;
    t.usedByKeys.add(key);
    t.usedBy.push(usage);
  };

  for (const ep of endpoints) {
    const gql = ep.graphql;
    if (!gql) continue;
    const endpointPath = gql.endpointPath || "/graphql";
    let mount = mountMap.get(endpointPath);
    if (!mount) {
      mount = {
        endpointPath,
        ...(gql.schemaName ? { schemaName: gql.schemaName } : {}),
        queries: [],
        mutations: [],
        subscriptions: [],
      };
      mountMap.set(endpointPath, mount);
    } else if (!mount.schemaName && gql.schemaName) {
      mount.schemaName = gql.schemaName;
    }

    if (gql.operationType === "endpoint" || !gql.operation) continue;

    const opType = gql.operationType;
    const args = ep.parameters.filter((p) => p.in === "argument");
    const returnType = gql.returnType || ep.responses[0]?.schemaId;
    const returnTypeBase = unwrapGraphqlTypeName(returnType);

    const entry: GraphqlOperationEntry = {
      key: ep.key,
      name: gql.operation,
      operationType: opType,
      endpointPath,
      ...(gql.schemaName ? { schemaName: gql.schemaName } : {}),
      ...(returnType ? { returnType } : {}),
      ...(returnTypeBase ? { returnTypeBase } : {}),
      arguments: args,
      endpoint: ep,
    };

    operations.push(entry);
    if (opType === "mutation") mount.mutations.push(entry);
    else if (opType === "subscription") mount.subscriptions.push(entry);
    else mount.queries.push(entry);

    // Register argument types & requestBody input fields
    for (const arg of args) {
      const argBase = unwrapGraphqlTypeName(arg.type);
      const t = ensureType(argBase, "input");
      addUsage(t, {
        operationKey: ep.key,
        operationName: gql.operation,
        operationType: opType,
        role: "argument",
        endpointPath,
      });
    }
    if (ep.requestBody) {
      const reqName = ep.requestBody.schemaId || (args.length === 1 ? args[0]!.type : undefined);
      if (reqName) {
        const t = ensureType(reqName, "input");
        addFields(t, ep.requestBody.fields);
        addUsage(t, {
          operationKey: ep.key,
          operationName: gql.operation,
          operationType: opType,
          role: "argument",
          endpointPath,
        });
      }
    }

    // Register return type & response fields
    const primaryResp = ep.responses[0];
    if (returnTypeBase) {
      const t = ensureType(returnTypeBase, "object");
      if (primaryResp?.fields) addFields(t, primaryResp.fields);
      addUsage(t, {
        operationKey: ep.key,
        operationName: gql.operation,
        operationType: opType,
        role: "return",
        endpointPath,
      });
    }
  }

  // Sort operations alphabetically inside each mount
  const mounts: GraphqlSchemaMount[] = [...mountMap.values()]
    .map((m) => ({
      endpointPath: m.endpointPath,
      ...(m.schemaName ? { schemaName: m.schemaName } : {}),
      queries: [...m.queries].sort((a, b) => a.name.localeCompare(b.name)),
      mutations: [...m.mutations].sort((a, b) => a.name.localeCompare(b.name)),
      subscriptions: [...m.subscriptions].sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .sort((a, b) => a.endpointPath.localeCompare(b.endpointPath));

  const types = new Map<string, GraphqlTypeDef>();
  for (const [name, mt] of typeMap.entries()) {
    types.set(name, {
      name,
      kind: mt.kind,
      fields: [...mt.fields.values()],
      usedBy: mt.usedBy,
    });
  }
  const typeList = [...types.values()].sort((a, b) => a.name.localeCompare(b.name));

  return { mounts, operations, types, typeList };
}

export function generateTypeSdl(typeDef: GraphqlTypeDef): string {
  if (typeDef.kind === "enum") {
    const vals = typeDef.fields.map((f) => `  ${f.name}`).join("\n");
    return `enum ${typeDef.name} {\n${vals}\n}`;
  }
  const keyword = typeDef.kind === "input" ? "input" : "type";
  if (typeDef.fields.length === 0) {
    return `${keyword} ${typeDef.name} {\n  # Fields not extracted from source\n}`;
  }
  const lines = typeDef.fields.map((f) => `  ${f.name}: ${toSdlType(f.type, f.required)}`);
  return `${keyword} ${typeDef.name} {\n${lines.join("\n")}\n}`;
}

function formatOpSdlLine(op: GraphqlOperationEntry): string {
  const args = op.arguments.map((a) => `${a.name}: ${toSdlType(a.type, a.required)}`).join(", ");
  const ret = toSdlType(op.returnType || "JSON");
  return args ? `  ${op.name}(${args}): ${ret}` : `  ${op.name}: ${ret}`;
}

export function generateGraphqlSdl(index: GraphqlSchemaIndex, mountPath?: string): string {
  const selectedMounts = mountPath
    ? index.mounts.filter((m) => m.endpointPath === mountPath)
    : index.mounts;

  const queries = selectedMounts.flatMap((m) => m.queries);
  const mutations = selectedMounts.flatMap((m) => m.mutations);
  const subscriptions = selectedMounts.flatMap((m) => m.subscriptions);

  const blocks: string[] = [];
  if (mountPath) {
    blocks.push(`# Endpoint: POST ${mountPath}`);
  }
  if (queries.length > 0) {
    blocks.push(`type Query {\n${queries.map(formatOpSdlLine).join("\n")}\n}`);
  }
  if (mutations.length > 0) {
    blocks.push(`type Mutation {\n${mutations.map(formatOpSdlLine).join("\n")}\n}`);
  }
  if (subscriptions.length > 0) {
    blocks.push(`type Subscription {\n${subscriptions.map(formatOpSdlLine).join("\n")}\n}`);
  }

  // Include referenced types for the selected mounts
  const referenced = new Set<string>();
  for (const op of [...queries, ...mutations, ...subscriptions]) {
    if (op.returnTypeBase) referenced.add(op.returnTypeBase);
    for (const a of op.arguments) referenced.add(unwrapGraphqlTypeName(a.type));
    if (op.endpoint.requestBody?.schemaId) referenced.add(unwrapGraphqlTypeName(op.endpoint.requestBody.schemaId));
  }
  const relevantTypes = mountPath
    ? index.typeList.filter((t) => referenced.has(t.name))
    : index.typeList;

  for (const t of relevantTypes) {
    blocks.push(generateTypeSdl(t));
  }

  return blocks.join("\n\n");
}

export function buildInteractiveGraphqlDocument(
  op: GraphqlOperationEntry,
  selectedFieldNames?: ReadonlySet<string>,
): string {
  const opHeaderName = op.name.charAt(0).toUpperCase() + op.name.slice(1);
  const varDecls = op.arguments.map((a) => `$${a.name}: ${toSdlType(a.type, a.required)}`).join(", ");
  const argCalls = op.arguments.map((a) => `${a.name}: $${a.name}`).join(", ");

  const allRespFields = op.endpoint.responses[0]?.fields ?? [];
  const chosenFields =
    selectedFieldNames && selectedFieldNames.size > 0
      ? allRespFields.filter((f) => selectedFieldNames.has(f.name))
      : allRespFields.slice(0, 8);

  const selection =
    chosenFields.length > 0
      ? ` {\n${chosenFields.map((f) => `    ${f.name}`).join("\n")}${!selectedFieldNames && allRespFields.length > 8 ? "\n    # ..." : ""}\n  }`
      : "";

  const header = varDecls ? `${op.operationType} ${opHeaderName}(${varDecls})` : `${op.operationType} ${opHeaderName}`;
  const call = argCalls ? `${op.name}(${argCalls})` : op.name;
  return `${header} {\n  ${call}${selection}\n}`;
}
