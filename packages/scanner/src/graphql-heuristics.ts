import type { SurfaceRecord } from "@groundwork/schema";
import { extractGraphqlClientOperationSurfaces, extractGraphqlSdlSurfaces } from "./declarative-api-specs.js";
import type { CSharpDtoIndex } from "./csharp-dto.js";

function makeDynamicGraphqlSurface(opts: {
  extractor: string;
  relFile: string;
  pkgRoot: string;
  line: number;
  reason: "query_builder" | "template_interpolation" | "string_assembly" | "dynamic_document" | "dynamic_payload";
  queryBuilder?: string;
  operationKind?: "query" | "mutation" | "subscription";
  symbol?: string;
  basePath?: string;
}): SurfaceRecord {
  const basePath = opts.basePath ?? "/graphql";
  return {
    surface_id: `outbound:GRAPHQL:dynamic:${opts.reason}@${opts.relFile}#L${opts.line}`,
    kind: "outbound_call",
    facet: "outbound_calls",
    package_root: opts.pkgRoot,
    denominator: "source_heuristic",
    extractor: opts.extractor,
    file: opts.relFile,
    lines: [opts.line, opts.line],
    ...(opts.symbol ? { symbol: opts.symbol } : {}),
    details: {
      method: "POST",
      protocol: "graphql",
      path: basePath,
      client_kind: opts.queryBuilder ? "graphql-query-builder" : "graphql-client",
      dynamic: true,
      dynamic_query: true,
      dynamic_reason: opts.reason,
      ...(opts.queryBuilder ? { query_builder: opts.queryBuilder } : {}),
      ...(opts.operationKind ? { operation_kind: opts.operationKind } : {}),
    },
  };
}

function toGraphqlFieldName(rawName: string, rootKind: "Query" | "Mutation" | "Subscription", stripGetPrefix = false): string {
  let name = rawName.replace(/Async$/, "");
  if (stripGetPrefix && rootKind === "Query" && /^Get[A-Z]/.test(name)) {
    name = name.slice(3);
  }
  if (!name) return rawName;
  return name.charAt(0).toLowerCase() + name.slice(1);
}

function makeGraphqlOperationSurface(opts: {
  rootKind: "Query" | "Mutation" | "Subscription";
  operation: string;
  extractor: string;
  relFile: string;
  pkgRoot: string;
  line: number;
  basePath?: string;
  returnType?: string;
  summary?: string;
  parameters?: readonly { name: string; in: string; type: string; required?: boolean; description?: string }[];
  requestBody?: { content_type: string; required: boolean; schema_name: string; fields: readonly unknown[] };
  responses?: readonly { status: string; description: string; content_type?: string; schema_name?: string; fields?: readonly unknown[] }[];
  extraDetails?: Record<string, unknown>;
}): SurfaceRecord {
  const { rootKind, operation, extractor, relFile, pkgRoot, line, returnType, summary, parameters, requestBody, responses, extraDetails } = opts;
  const basePath = opts.basePath ?? "/graphql";

  if (rootKind === "Subscription") {
    return {
      surface_id: `subscription:gql:${operation}`,
      kind: "subscription",
      facet: "messages_consumed",
      package_root: pkgRoot,
      denominator: "source_heuristic",
      extractor,
      file: relFile,
      lines: [line, line],
      symbol: `Subscription.${operation}`,
      details: {
        channel: `Subscription.${operation}`,
        operation,
        operation_type: "subscription",
        protocol: "graphql",
        path: `${basePath}#Subscription.${operation}`,
        ...(summary ? { summary, description: summary } : {}),
        ...(returnType ? { return_type: returnType } : {}),
        ...(parameters && parameters.length > 0 ? { parameters } : {}),
        ...(extraDetails ?? {}),
      },
    };
  }

  const method = rootKind === "Mutation" ? "GQL_MUTATION" : "GQL_QUERY";
  const gqlPath = `${basePath}#${rootKind}.${operation}`;
  return {
    surface_id: `route:${method}:${gqlPath}`,
    kind: "route",
    facet: "interfaces",
    package_root: pkgRoot,
    denominator: "source_heuristic",
    extractor,
    file: relFile,
    lines: [line, line],
    symbol: `${rootKind}.${operation}`,
    details: {
      method,
      path: gqlPath,
      protocol: "graphql",
      operation_type: rootKind.toLowerCase(),
      operation,
      ...(summary ? { summary, description: summary } : {}),
      ...(returnType ? { return_type: returnType } : {}),
      ...(parameters && parameters.length > 0 ? { parameters } : {}),
      ...(requestBody ? { request_body: requestBody } : {}),
      ...(responses && responses.length > 0 ? { responses } : {}),
      ...(extraDetails ?? {}),
    },
  };
}

// ── C# (HotChocolate, GraphQL.NET, FastEndpoints) ────────────────────────────

const CS_DI_PARAM_TYPE_RX =
  /^(?:CancellationToken|HttpContext|HttpRequest|HttpResponse|ClaimsPrincipal|IResolverContext|IObjectFieldDescriptor|PagingArguments|IHttpContextAccessor|IServiceProvider|ILogger|IConfiguration|ITopicEventSender|ITopicEventReceiver|IEventSender|I[A-Z]\w*(?:Handler|Service|Repository|Factory|Sender|Accessor|Provider|Client|Store|Context|Loader|Mediator|Bus|Publisher|Consumer|Validator|Mapper|Cache))$/;

function splitTopLevelParams(raw: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let angle = 0;
  let paren = 0;
  let bracket = 0;
  let inStr: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inStr) {
      cur += ch;
      if (ch === inStr && raw[i - 1] !== "\\") inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      cur += ch;
      continue;
    }
    if (ch === "<") angle++;
    else if (ch === ">") angle = Math.max(0, angle - 1);
    else if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "," && angle === 0 && paren === 0 && bracket === 0) {
      parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function firstGenericArg(raw: string): string {
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "<") depth++;
    else if (ch === ">") depth--;
    else if (ch === "," && depth === 0) return raw.slice(0, i).trim();
  }
  return raw.trim();
}

function unwrapCSharpGraphqlReturnType(rawReturn: string): { display: string; dtoName?: string } {
  let t = rawReturn.trim();
  // Unwrap Task<T> / ValueTask<T>
  const taskM = t.match(/^(?:Value)?Task<(.+)>$/);
  if (taskM?.[1]) t = taskM[1].trim();
  // Unwrap HotChocolate FieldResult<T, Err1, Err2> -> T (balanced generics)
  const fieldResM = t.match(/^FieldResult<(.+)>$/);
  if (fieldResM?.[1]) t = firstGenericArg(fieldResM[1]);
  // Unwrap Connection<T> -> [T]
  const connM = t.match(/^Connection<(.+)>$/);
  if (connM?.[1]) {
    const inner = connM[1].trim().replace(/\?$/, "");
    return { display: `[${inner}]`, dtoName: inner.split(".").pop() };
  }
  // Unwrap IEnumerable<T> / IQueryable<T> / List<T> / IReadOnlyList<T> / ICollection<T>
  const listM = t.match(/^(?:I?Enumerable|I?Queryable|I?ReadOnlyList|I?ReadOnlyCollection|I?Collection|List|HashSet)<(.+)>\??$/);
  if (listM?.[1]) {
    const inner = listM[1].trim().replace(/\?$/, "");
    return { display: `[${inner}]`, dtoName: inner.split(".").pop() };
  }
  const clean = t.replace(/\?$/, "");
  const shortName = clean.split(".").pop() ?? clean;
  const isPrimitive = /^(?:string|int|long|bool|boolean|double|float|decimal|void|object|Guid|DateTime|DateTimeOffset|DateOnly)$/i.test(shortName);
  return { display: clean, ...(!isPrimitive ? { dtoName: shortName } : {}) };
}

function findClassBlockRange(lines: readonly string[], classLineIdx: number): [number, number] {
  let depth = 0;
  let started = false;
  for (let i = classLineIdx; i < lines.length; i++) {
    const l = lines[i]!;
    for (let c = 0; c < l.length; c++) {
      if (l[c] === "{") {
        depth++;
        started = true;
      } else if (l[c] === "}") {
        depth--;
        if (started && depth === 0) return [classLineIdx, i];
      }
    }
  }
  return [classLineIdx, lines.length - 1];
}

export function extractCSharpGraphqlAndCodeFirstSurfaces(
  content: string,
  lines: readonly string[],
  relFile: string,
  pkgRoot: string,
  csDtoIndex?: CSharpDtoIndex,
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();
  const push = (s: SurfaceRecord) => {
    if (seen.has(s.surface_id)) return;
    seen.add(s.surface_id);
    surfaces.push(s);
  };

  // 1. HotChocolate / GraphQL.NET endpoint mounts: `app.MapGraphQL()` / `app.MapGraphQL("/public/graphql", "public")` / `app.UseGraphQL<TSchema>("/graphql")`
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const mMap = line.match(/\.MapGraphQL(?:<([^>]+)>)?\s*\(\s*(?:"([^"]+)")?(?:\s*,\s*"([^"]+)")?/);
    if (mMap && !/\.MapGraphQLVoyager\b|\.MapGraphQLSchema\b/.test(line)) {
      const mountPath = mMap[2] ? (mMap[2].startsWith("/") ? mMap[2] : `/${mMap[2]}`) : "/graphql";
      const schemaName = mMap[3] ?? mMap[1]?.split(".").pop();
      push({
        surface_id: `route:POST:${mountPath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: mMap[1] ? "graphql-dotnet" : "hotchocolate",
        file: relFile,
        lines: [i + 1, i + 1],
        ...(schemaName ? { symbol: `GraphQL:${schemaName}` } : { symbol: "GraphQL" }),
        details: {
          method: "POST",
          path: mountPath,
          protocol: "graphql",
          graphql_endpoint: true,
          no_schema_in_signature: true,
          ...(schemaName ? { schema_name: schemaName } : {}),
        },
      });
    }
    const mUse = line.match(/\.UseGraphQL<([^>]+)>\s*\(\s*(?:"([^"]+)")?/);
    if (mUse) {
      const mountPath = mUse[2] ? (mUse[2].startsWith("/") ? mUse[2] : `/${mUse[2]}`) : "/graphql";
      const schemaName = mUse[1]!.split(".").pop();
      push({
        surface_id: `route:POST:${mountPath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "graphql-dotnet",
        file: relFile,
        lines: [i + 1, i + 1],
        symbol: `GraphQL:${schemaName}`,
        details: {
          method: "POST",
          path: mountPath,
          protocol: "graphql",
          graphql_endpoint: true,
          schema_name: schemaName,
        },
      });
    }
  }

  // 2. HotChocolate code-first Query / Mutation / Subscription classes
  const isHotChocolateFile =
    /\b(?:HotChocolate|QueryType|MutationType|SubscriptionType|ExtendObjectType|GraphQLDescription|GraphQLName|GraphQLType|ObjectTypeExtension)\b/.test(content);

  if (isHotChocolateFile) {
    const isPublicGraph = /(?:^|\/|\.)PublicGraph(?:\/|\.)/i.test(relFile) || /\bnamespace\s+[^;\n]*\.PublicGraph\b/.test(content);
    const gqlBasePath = isPublicGraph ? "/public/graphql" : "/graphql";

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const classMatch = line.match(/^\s*public\s+(?:sealed\s+|partial\s+|static\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*:\s*([^\n{]+))?/);
      if (!classMatch) continue;
      const className = classMatch[1]!;
      const baseList = classMatch[2] ?? "";

      // Inspect up to 6 lines of attributes immediately preceding the class declaration
      const attrWindow = lines
        .slice(Math.max(0, i - 6), i)
        .filter((l) => !/^\s*\/\//.test(l))
        .join(" ");

      let rootKind: "Query" | "Mutation" | "Subscription" | undefined;
      if (/\[QueryType\b/.test(attrWindow) || /\[ExtendObjectType\s*\(\s*(?:"Query"|OperationTypeNames\.Query|typeof\s*\(\s*Query\s*\))/.test(attrWindow) || /\bObjectTypeExtension<\s*Query\s*>/.test(baseList)) {
        rootKind = "Query";
      } else if (/\[MutationType\b/.test(attrWindow) || /\[ExtendObjectType\s*\(\s*(?:"Mutation"|OperationTypeNames\.Mutation|typeof\s*\(\s*Mutation\s*\))/.test(attrWindow) || /\bObjectTypeExtension<\s*Mutation\s*>/.test(baseList)) {
        rootKind = "Mutation";
      } else if (/\[SubscriptionType\b/.test(attrWindow) || /\[ExtendObjectType\s*\(\s*(?:"Subscription"|OperationTypeNames\.Subscription|typeof\s*\(\s*Subscription\s*\))/.test(attrWindow) || /\bObjectTypeExtension<\s*Subscription\s*>/.test(baseList)) {
        rootKind = "Subscription";
      } else if (className === "Query" || className === "Mutation" || className === "Subscription") {
        rootKind = className;
      }

      if (!rootKind) continue;

      const [blockStart, blockEnd] = findClassBlockRange(lines, i);
      // Track brace depth inside the class so we only match top-level class methods (depth === 1)
      let braceDepth = 0;
      for (let m = blockStart; m <= blockEnd; m++) {
        const ml = lines[m]!;
        const depthBefore = braceDepth;
        for (let c = 0; c < ml.length; c++) {
          if (ml[c] === "{") braceDepth++;
          else if (ml[c] === "}") braceDepth--;
        }
        if (m === blockStart || depthBefore !== 1) continue;

        const trimmed = ml.trim();
        if (!trimmed.startsWith("public ")) continue;
        // Skip fields, properties, constructors, nested types
        if (/\b(?:class|record|struct|enum|interface|readonly\s+static|static\s+readonly|const)\b/.test(trimmed)) continue;

        // Collect multi-line method signature up to the closing ')'
        let sig = trimmed;
        let endIdx = m;
        let parenDepth = 0;
        let sawParen = false;
        for (let k = m; k <= Math.min(blockEnd, m + 16); k++) {
          const kl = lines[k]!;
          if (k > m) sig += " " + kl.trim();
          for (let c = 0; c < kl.length; c++) {
            if (kl[c] === "(") {
              parenDepth++;
              sawParen = true;
            } else if (kl[c] === ")") {
              parenDepth--;
            }
          }
          endIdx = k;
          if (sawParen && parenDepth <= 0) break;
        }
        if (!sawParen) continue;

        const mSig = sig.match(
          /^public\s+(?:(?:static|virtual|override|sealed|new)\s+)*(?:async\s+)?([A-Za-z0-9_<>,?.\[\]\s]+?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(([\s\S]*?)\)/,
        );
        if (!mSig) continue;

        const rawReturn = mSig[1]!.trim();
        const methodName = mSig[2]!;
        const rawParams = mSig[3] ?? "";
        if (methodName === className) continue; // constructor

        // Inspect attributes immediately above the method (up to 8 lines back while staying at class member level)
        const methodAttrLines: string[] = [];
        for (let a = m - 1; a >= Math.max(blockStart + 1, m - 8); a--) {
          const al = lines[a]!.trim();
          if (al === "" || al.startsWith("//")) continue;
          if (al.startsWith("[")) {
            methodAttrLines.unshift(al);
          } else {
            break;
          }
        }
        const methodAttrs = methodAttrLines.join(" ");
        if (/\[GraphQLIgnore\b/.test(methodAttrs)) continue;

        // For Subscription classes, skip helper topic-stream methods that aren't decorated with [Subscribe]
        // when the class has [Subscribe] methods (e.g. `SubscribeToOnJobChanged` referenced by `[Subscribe(With = ...)]`)
        const isSubscriptionHelper =
          rootKind === "Subscription" &&
          !/\[Subscribe\b/.test(methodAttrs) &&
          /^SubscribeTo/i.test(methodName);
        if (isSubscriptionHelper) continue;

        const explicitName = methodAttrs.match(/\[GraphQLName\s*\(\s*"([^"]+)"\s*\)\]/)?.[1];
        const description = methodAttrs.match(/\[GraphQLDescription\s*\(\s*"([^"]+)"\s*\)\]/)?.[1];
        const opName = explicitName ?? toGraphqlFieldName(methodName, rootKind, true);

        // Extract GraphQL arguments (filtering out DI services & framework params)
        const parameters: Array<{ name: string; in: string; type: string; required?: boolean; description?: string }> = [];
        let requestBody: { content_type: string; required: boolean; schema_name: string; fields: readonly unknown[] } | undefined;
        for (const p of splitTopLevelParams(rawParams)) {
          if (!p || /\[Service\b|\[GlobalState\b|\[EventMessage\b|\[Parent\b|\[ScopedState\b/.test(p)) continue;
          const pDesc = p.match(/\[GraphQLDescription\s*\(\s*"([^"]+)"\s*\)\]/)?.[1];
          // Strip leading attributes `[...]` (may be nested generics like `[GraphQLType(typeof(NonNullType<IdType>))]`)
          let cleaned = p;
          while (cleaned.trimStart().startsWith("[")) {
            const s = cleaned.trimStart();
            let bDepth = 0;
            let idx = 0;
            for (; idx < s.length; idx++) {
              if (s[idx] === "[") bDepth++;
              else if (s[idx] === "]") {
                bDepth--;
                if (bDepth === 0) {
                  idx++;
                  break;
                }
              }
            }
            cleaned = s.slice(idx).trimStart();
          }
          // Remove default value `= ...`
          const hasDefault = /=/.test(cleaned);
          cleaned = cleaned.replace(/\s*=.*$/, "").trim();
          const pm = cleaned.match(/^(.+?)\s+([a-zA-Z_@][a-zA-Z0-9_]*)$/);
          if (!pm) continue;
          const paramType = pm[1]!.trim();
          const paramName = pm[2]!.replace(/^@/, "");
          const baseTypeName = paramType.replace(/\?$/, "").replace(/<.*$/, "").split(".").pop() ?? paramType;
          if (CS_DI_PARAM_TYPE_RX.test(baseTypeName)) continue;

          const required = !paramType.endsWith("?") && !hasDefault;
          parameters.push({
            name: paramName,
            in: "argument",
            type: paramType,
            required,
            ...(pDesc ? { description: pDesc } : {}),
          });

          // If this is a mutation input DTO (e.g. `AddDiscountPlanInput input`), attach its fields as request_body
          if (rootKind === "Mutation" && !requestBody && csDtoIndex) {
            const dto = csDtoIndex.byName.get(baseTypeName)?.[0];
            if (dto) {
              requestBody = {
                content_type: "application/graphql",
                required,
                schema_name: dto.name,
                fields: dto.fields,
              };
            }
          }
        }

        const ret = unwrapCSharpGraphqlReturnType(rawReturn);
        const respDto = ret.dtoName && csDtoIndex ? csDtoIndex.byName.get(ret.dtoName)?.[0] : undefined;
        const responses = ret.display
          ? [
              {
                status: "200",
                description: "GraphQL response",
                content_type: "application/json",
                schema_name: ret.display,
                ...(respDto?.fields?.length ? { fields: respDto.fields } : {}),
              },
            ]
          : undefined;

        push(
          makeGraphqlOperationSurface({
            rootKind,
            operation: opName,
            extractor: "hotchocolate",
            relFile,
            pkgRoot,
            line: m + 1,
            basePath: gqlBasePath,
            returnType: ret.display,
            summary: description,
            parameters,
            requestBody,
            responses,
            extraDetails: {
              csharp_method: `${className}.${methodName}`,
              ...(isPublicGraph ? { schema_name: "public" } : {}),
            },
          }),
        );
        m = endIdx;
      }
    }
  }

  // 3. GraphQL.NET: `class AppQuery : ObjectGraphType` with `Field<...>("name")` / `FieldAsync<...>("name")`
  if (/\bObjectGraphType\b/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      const cm = lines[i]!.match(/^\s*public\s+(?:sealed\s+|partial\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*[^{]*\bObjectGraphType\b/);
      if (!cm) continue;
      const cls = cm[1]!;
      let rootKind: "Query" | "Mutation" | "Subscription" | undefined;
      if (/Mutation/i.test(cls)) rootKind = "Mutation";
      else if (/Subscription/i.test(cls)) rootKind = "Subscription";
      else if (/Query/i.test(cls)) rootKind = "Query";
      if (!rootKind) continue;

      const [blockStart, blockEnd] = findClassBlockRange(lines, i);
      for (let m = blockStart + 1; m <= blockEnd; m++) {
        const fm = lines[m]!.match(/\bField(?:Async)?(?:<[^>]+>)?\s*\(\s*"([a-zA-Z_][a-zA-Z0-9_]*)"/);
        if (fm?.[1]) {
          push(
            makeGraphqlOperationSurface({
              rootKind,
              operation: fm[1],
              extractor: "graphql-dotnet",
              relFile,
              pkgRoot,
              line: m + 1,
            }),
          );
        }
      }
    }
  }

  // 4. FastEndpoints (C# code-first HTTP): `class CreateOrderEndpoint : Endpoint<Req, Res>` with `Get("/orders")` / `Post("/orders")`
  if (/\bEndpoint(?:WithoutRequest)?\s*[<(\s]|\bFastEndpoints\b/.test(content)) {
    const isFastEndpoint = /:\s*[^{]*\bEndpoint(?:WithoutRequest)?(?:<[^>]+>)?\b/.test(content);
    if (isFastEndpoint) {
      for (let i = 0; i < lines.length; i++) {
        const mVerb = lines[i]!.match(/^\s*(Get|Post|Put|Patch|Delete)\s*\(\s*"([^"]+)"/);
        if (mVerb) {
          const method = mVerb[1]!.toUpperCase();
          const routePath = mVerb[2]!.startsWith("/") ? mVerb[2]! : `/${mVerb[2]!}`;
          push({
            surface_id: `route:${method}:${routePath}`,
            kind: "route",
            facet: "interfaces",
            package_root: pkgRoot,
            denominator: "source_heuristic",
            extractor: "fastendpoints",
            file: relFile,
            lines: [i + 1, i + 1],
            details: { method, path: routePath },
          });
        }
      }
    }
  }

  // 5. C# dynamic GraphQL query builders & string-assembled GraphQLRequest
  const hasCSharpQueryBuilder =
    /\busing\s+GraphQL\.Query\.Builder\b|\bIQuery<\w+>|\bnew\s+Query<\w+>\s*\(/.test(content);
  if (hasCSharpQueryBuilder) {
    for (let i = 0; i < lines.length; i++) {
      const mQb = lines[i]!.match(/\bnew\s+Query<([A-Za-z0-9_.]+)>\s*\(/);
      if (mQb) {
        push(
          makeDynamicGraphqlSurface({
            extractor: "csharp-graphql-builder",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: "query_builder",
            queryBuilder: "GraphQL.Query.Builder",
            operationKind: "query",
            symbol: mQb[1],
          }),
        );
      }
    }
  }
  if (/\bGraphQLRequest\b/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const mReq = line.match(/\bQuery\s*=\s*(.+?)(?:,|\}|;|$)/);
      if (!mReq) continue;
      const rhs = mReq[1]!.trim();
      if (/^(?:\$@"|\$@"""|\$"|\$""")/.test(rhs) || /\+/.test(rhs) || /\.(?:Build|ToString)\s*\(/.test(rhs)) {
        const isBuilder = /\.(?:Build)\s*\(/.test(rhs);
        push(
          makeDynamicGraphqlSurface({
            extractor: "csharp-graphql-client",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: isBuilder ? "query_builder" : "string_assembly",
          }),
        );
      }
    }
  }

  return surfaces;
}

// ── TypeScript / JavaScript (NestJS GraphQL, TypeGraphQL, Pothos, Nexus, inline SDL, client/dynamic queries, Fastify .route()) ──

export function extractTsJsGraphqlAndCodeFirstSurfaces(
  content: string,
  lines: readonly string[],
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();
  const push = (s: SurfaceRecord) => {
    if (seen.has(s.surface_id)) return;
    seen.add(s.surface_id);
    surfaces.push(s);
  };

  // 1. NestJS GraphQL & TypeGraphQL decorators: `@Query(...)`, `@Mutation(...)`, `@Subscription(...)`
  const hasGqlDecorators =
    /from\s+['"](?:@nestjs\/graphql|type-graphql)['"]/.test(content) ||
    (/\b@Resolver\s*\(/.test(content) && /\b@(?:Query|Mutation|Subscription)\s*\(/.test(content));

  if (hasGqlDecorators) {
    for (let i = 0; i < lines.length; i++) {
      const mDec = lines[i]!.match(/^\s*@(Query|Mutation|Subscription)\s*\(([^)]*)\)?/);
      if (!mDec) continue;
      const rootKind = mDec[1] as "Query" | "Mutation" | "Subscription";
      // Collect only the current decorator's balanced parentheses so we never bleed into the next method's decorator
      let decArgs = "";
      let pDepth = 0;
      let sawP = false;
      for (let d = i; d < Math.min(lines.length, i + 4); d++) {
        const dl = lines[d]!;
        decArgs += (d > i ? " " : "") + dl;
        for (let c = 0; c < dl.length; c++) {
          if (dl[c] === "(") {
            pDepth++;
            sawP = true;
          } else if (dl[c] === ")") {
            pDepth--;
          }
        }
        if (sawP && pDepth <= 0) break;
      }
      const explicitName = decArgs.match(/\bname\s*:\s*['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]/)?.[1];
      const retType = decArgs.match(/\(\s*\)\s*=>\s*(\[?\s*[A-Za-z_][A-Za-z0-9_]*\s*\]?)/)?.[1]?.replace(/\s+/g, "");

      // Find the method name on subsequent non-decorator lines
      let methodName: string | undefined;
      for (let k = i + 1; k < Math.min(lines.length, i + 10); k++) {
        const t = lines[k]!.trim();
        if (!t || t.startsWith("@") || t.startsWith("//") || t.startsWith("*")) continue;
        const mm = t.match(/^(?:(?:public|private|protected|async)\s+)*([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
        if (mm?.[1]) {
          methodName = mm[1];
          break;
        }
      }
      const opName = explicitName ?? methodName;
      if (!opName) continue;

      push(
        makeGraphqlOperationSurface({
          rootKind,
          operation: opName,
          extractor: content.includes("type-graphql") ? "type-graphql" : "nestjs-graphql",
          relFile,
          pkgRoot,
          line: i + 1,
          ...(retType ? { returnType: retType } : {}),
        }),
      );
    }
  }

  // 2. Pothos / Nexus code-first fields: `builder.queryField("name", ...)` / `queryField("name", ...)` / `mutationField("name", ...)`
  const hasPothosOrNexus =
    /from\s+['"](?:@pothos\/|nexus)['"]/.test(content) ||
    /\b(?:builder\.)?(?:queryField|mutationField|subscriptionField)\s*\(/.test(content);

  if (hasPothosOrNexus) {
    const fieldCallRx = /\b(?:[a-zA-Z_$][\w$]*\.)?(query|mutation|subscription)Field\s*\(\s*['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]/g;
    let fm: RegExpExecArray | null;
    while ((fm = fieldCallRx.exec(content)) !== null) {
      const kindLower = fm[1]!;
      const rootKind = (kindLower === "mutation" ? "Mutation" : kindLower === "subscription" ? "Subscription" : "Query") as
        | "Query"
        | "Mutation"
        | "Subscription";
      const lineNum = content.slice(0, fm.index).split("\n").length;
      push(
        makeGraphqlOperationSurface({
          rootKind,
          operation: fm[2]!,
          extractor: content.includes("@pothos/") ? "pothos-graphql" : "nexus-graphql",
          relFile,
          pkgRoot,
          line: lineNum,
        }),
      );
    }
  }

  // 3. Inline GraphQL SDL in Apollo Server / GraphQL Yoga / Mercurius: gql`type Query { ... }` or typeDefs = `...`
  if (/\b(?:extend\s+)?type\s+(?:Query|Mutation|Subscription)\b/.test(content)) {
    const tplRx = /(?:gql|\/\*+\s*GraphQL\s*\*+\/|\btypeDefs\s*(?::[^=]+)?=)\s*`([\s\S]*?)`/g;
    let tm: RegExpExecArray | null;
    while ((tm = tplRx.exec(content)) !== null) {
      const sdl = tm[1]!;
      if (!/\b(?:extend\s+)?type\s+(?:Query|Mutation|Subscription)\b/.test(sdl)) continue;
      const lineOffset = content.slice(0, tm.index).split("\n").length - 1;
      for (const s of extractGraphqlSdlSurfaces(sdl, relFile, pkgRoot, {
        extractor: "ts-graphql-sdl",
        denominator: "source_heuristic",
        lineOffset,
      })) {
        push(s);
      }
    }
  }

  // 4. Fastify object-style routes: `fastify.route({ method: 'GET', url: '/orders' })`
  if (/\.route\s*\(\s*\{/.test(content)) {
    const fastifyRouteRx = /\.route\s*\(\s*\{([\s\S]{0,400}?)\}/g;
    let rm: RegExpExecArray | null;
    while ((rm = fastifyRouteRx.exec(content)) !== null) {
      const block = rm[1]!;
      const urlM = block.match(/\burl\s*:\s*['"`]([^'"`\n]+)['"`]/);
      const methodSingle = block.match(/\bmethod\s*:\s*['"`]([A-Za-z]+)['"`]/);
      const methodArr = block.match(/\bmethod\s*:\s*\[([^\]]+)\]/);
      if (!urlM?.[1]) continue;
      const methods = methodSingle?.[1]
        ? [methodSingle[1].toUpperCase()]
        : methodArr?.[1]
          ? methodArr[1].split(",").map((x) => x.replace(/['"`\s]/g, "").toUpperCase()).filter(Boolean)
          : [];
      if (methods.length === 0) continue;
      const routePath = urlM[1].startsWith("/") ? urlM[1] : `/${urlM[1]}`;
      const lineNum = content.slice(0, rm.index).split("\n").length;
      for (const method of methods) {
        push({
          surface_id: `route:${method}:${routePath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "fastify",
          file: relFile,
          lines: [lineNum, lineNum],
          details: { method, path: routePath },
        });
      }
    }
  }

  // 5. TS/JS client GraphQL operations (static `gql\`query ...\``) & dynamically compiled/constructed queries
  const gqlTaggedLines = new Set<number>();

  // 5a. Dynamic GraphQL query-builder libraries
  const tsQueryBuilderLibs: Array<{ lib: string; importRx: RegExp; callRx: RegExp }> = [
    {
      lib: "gql-query-builder",
      importRx: /(?:from\s+|require\s*\(\s*)['"]gql-query-builder['"]/,
      callRx: /\b(?:[a-zA-Z_$][\w$]*\.)?(query|mutation|subscription)\s*\(\s*\{/g,
    },
    {
      lib: "json-to-graphql-query",
      importRx: /(?:from\s+|require\s*\(\s*)['"]json-to-graphql-query['"]/,
      callRx: /\bjsonToGraphQLQuery\s*\(/g,
    },
    {
      lib: "graphql-zeus",
      importRx: /(?:from\s+|require\s*\(\s*)['"][^'"]*zeus[^'"]*['"]/,
      callRx: /\b(?:Chain|Zeus|Thunder)\s*\(/g,
    },
    {
      lib: "genql",
      importRx: /(?:from\s+|require\s*\(\s*)['"](?:@genql\/|[^'"]*genql)[^'"]*['"]/,
      callRx: /\.(query|mutation)\s*\(\s*\{/g,
    },
    {
      lib: "gqty",
      importRx: /(?:from\s+|require\s*\(\s*)['"]gqty['"]/,
      callRx: /\b(?:resolved|useQuery|useMutation)\s*\(/g,
    },
  ];
  for (const qb of tsQueryBuilderLibs) {
    if (!qb.importRx.test(content)) continue;
    let m: RegExpExecArray | null;
    while ((m = qb.callRx.exec(content)) !== null) {
      const lineNum = content.slice(0, m.index).split("\n").length;
      const opKind =
        m[1] === "mutation" || m[1] === "subscription" || m[1] === "query"
          ? (m[1] as "query" | "mutation" | "subscription")
          : undefined;
      push(
        makeDynamicGraphqlSurface({
          extractor: "ts-graphql-builder",
          relFile,
          pkgRoot,
          line: lineNum,
          reason: "query_builder",
          queryBuilder: qb.lib,
          ...(opKind ? { operationKind: opKind } : {}),
        }),
      );
    }
  }

  // 5b. Inline `gql\`...\`` / `graphql\`...\`` / `/* GraphQL */ \`...\`` client operation templates
  if (/\b(?:gql|graphql)\s*`|\/\*+\s*GraphQL\s*\*+\/\s*`/.test(content)) {
    const clientTplRx = /(?:\b(?:gql|graphql)|\/\*+\s*GraphQL\s*\*+\/)\s*`([\s\S]*?)`/g;
    let cm: RegExpExecArray | null;
    while ((cm = clientTplRx.exec(content)) !== null) {
      const body = cm[1]!;
      // Skip SDL schema definitions (already handled as server SDL above)
      if (/\b(?:extend\s+)?type\s+(?:Query|Mutation|Subscription)\b/.test(body)) continue;
      // Skip pure fragment definitions with no operation
      if (/^\s*fragment\s+/i.test(body) && !/\b(?:query|mutation|subscription)\b/.test(body)) continue;

      const lineOffset = content.slice(0, cm.index).split("\n").length - 1;
      gqlTaggedLines.add(lineOffset + 1);

      const hasInterpolation = /\$\{[\s\S]*?\}/.test(body);
      if (!hasInterpolation) {
        for (const s of extractGraphqlClientOperationSurfaces(body, relFile, pkgRoot, {
          extractor: "ts-graphql-operation",
          denominator: "source_heuristic",
          lineOffset,
        })) {
          push(s);
        }
      } else {
        // Check whether static root operation(s) still exist when interpolations are masked.
        // Only treat as purely static if interpolations are trailing fragment spreads outside the operation block.
        const masked = body.replace(/\$\{[\s\S]*?\}/g, "__DYNAMIC__");
        const staticOps = extractGraphqlClientOperationSurfaces(masked, relFile, pkgRoot, {
          extractor: "ts-graphql-operation",
          denominator: "source_heuristic",
          lineOffset,
        });
        // Check if any `${...}` occurs inside an operation's `{ ... }` or operation header
        const opMatch = body.match(/\b(query|mutation|subscription)\b[\s\S]*?\{/);
        const hasOpHeaderOrBodyInterp =
          !opMatch ||
          /\$\{[\s\S]*?\}/.test(opMatch[0]) ||
          (() => {
            const openIdx = (opMatch.index ?? 0) + opMatch[0].length;
            let d = 1;
            let p = openIdx;
            while (p < body.length && d > 0) {
              if (body[p] === "{") d++;
              else if (body[p] === "}") d--;
              p++;
            }
            const opBlock = body.slice(openIdx, Math.max(openIdx, p - 1));
            return /\$\{[\s\S]*?\}/.test(opBlock);
          })();

        if (staticOps.length > 0 && !hasOpHeaderOrBodyInterp) {
          for (const s of staticOps) push(s);
        } else {
          for (const s of staticOps) push(s);
          const opKindMatch = body.match(/\b(query|mutation|subscription)\b/);
          push(
            makeDynamicGraphqlSurface({
              extractor: "ts-graphql-dynamic",
              relFile,
              pkgRoot,
              line: lineOffset + 1,
              reason: "template_interpolation",
              ...(opKindMatch ? { operationKind: opKindMatch[1] as "query" | "mutation" | "subscription" } : {}),
            }),
          );
        }
      }
    }
  }

  // 5c. Untagged dynamic GraphQL template strings & dynamic payload / client.request(expr) calls
  const fileMentionsGraphql =
    /\b(?:graphql|GraphQLClient|ApolloClient|useQuery|useMutation|gql-query-builder|urql)\b|\/graphql\b/i.test(content);
  if (fileMentionsGraphql) {
    // Untagged template literal containing a GraphQL operation + `${...}` interpolation
    const rawTplRx = /`([\s\S]*?)`/g;
    let rm: RegExpExecArray | null;
    while ((rm = rawTplRx.exec(content)) !== null) {
      const lineNum = content.slice(0, rm.index).split("\n").length;
      if (gqlTaggedLines.has(lineNum)) continue;
      const body = rm[1]!;
      if (/\b(?:extend\s+)?type\s+(?:Query|Mutation|Subscription)\b/.test(body)) continue;
      const opM = body.match(/(?:^|[\s{])(query|mutation|subscription)(?:\s+[A-Za-z_]\w*)?\s*(?:\([^)]*\))?\s*\{/);
      if (opM && /\$\{[\s\S]*?\}/.test(body)) {
        push(
          makeDynamicGraphqlSurface({
            extractor: "ts-graphql-dynamic",
            relFile,
            pkgRoot,
            line: lineNum,
            reason: "string_assembly",
            operationKind: opM[1] as "query" | "mutation" | "subscription",
          }),
        );
      }
    }

    // Dynamic `{ query: buildQuery(...) }` / `{ query: `${...}` }` / `{ query: a + b }` payloads
    // and `gqlClient.request(buildQuery(...))` calls
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const mPayload = line.match(
        /\bquery\s*:\s*([a-zA-Z_$][\w$.]*\s*\(|`[^`]*\$\{|[^,}\n]+\s*\+\s*[^,}\n]+)/,
      );
      if (mPayload && /\b(?:JSON\.stringify|body|data|axios|fetch|post|request)\b/i.test(lines.slice(Math.max(0, i - 3), i + 2).join(" "))) {
        push(
          makeDynamicGraphqlSurface({
            extractor: "ts-graphql-dynamic",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: "dynamic_payload",
          }),
        );
      }
      const mClientReq = line.match(
        /\b[a-zA-Z_$][\w$]*(?:gql|graphql|GraphQL|Gql)[a-zA-Z0-9_$]*\.request\s*(?:<[^>]+>)?\s*\(\s*([a-zA-Z_$][\w$.]*\s*\(|`[^`]*\$\{|[^,)\n]+\s*\+\s*[^,)\n]+)/,
      );
      if (mClientReq) {
        push(
          makeDynamicGraphqlSurface({
            extractor: "ts-graphql-dynamic",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: "dynamic_document",
          }),
        );
      }
    }
  }

  return surfaces;
}

// ── Python (Strawberry, Graphene, Ariadne, Litestar, sgqlc, gql client) ──────

export function extractPythonGraphqlAndCodeFirstSurfaces(
  content: string,
  lines: readonly string[],
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();
  const push = (s: SurfaceRecord) => {
    if (seen.has(s.surface_id)) return;
    seen.add(s.surface_id);
    surfaces.push(s);
  };

  // 1. Strawberry GraphQL
  if (/\bstrawberry\b/.test(content)) {
    let currentRoot: "Query" | "Mutation" | "Subscription" | undefined;
    let classIndent = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const indent = line.length - line.trimStart().length;

      const mCls = trimmed.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (mCls) {
        const prev = lines.slice(Math.max(0, i - 3), i).join(" ");
        const clsName = mCls[1]!;
        if (/@strawberry\.type\b/.test(prev)) {
          if (/Mutation/i.test(clsName)) currentRoot = "Mutation";
          else if (/Subscription/i.test(clsName)) currentRoot = "Subscription";
          else if (/Query/i.test(clsName)) currentRoot = "Query";
          else currentRoot = undefined;
          classIndent = indent;
        } else {
          currentRoot = undefined;
          classIndent = -1;
        }
        continue;
      }

      if (classIndent >= 0 && indent <= classIndent && !trimmed.startsWith("@")) {
        currentRoot = undefined;
        classIndent = -1;
      }

      const mDec = trimmed.match(/^@strawberry\.(field|mutation|subscription)\b(.*)$/);
      if (mDec) {
        const decKind = mDec[1]!;
        const rootKind: "Query" | "Mutation" | "Subscription" | undefined =
          decKind === "mutation"
            ? "Mutation"
            : decKind === "subscription"
              ? "Subscription"
              : currentRoot;
        if (!rootKind) continue;
        const explicitName = mDec[2]?.match(/\bname\s*=\s*['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]/)?.[1];
        for (let k = i + 1; k < Math.min(lines.length, i + 5); k++) {
          const dm = lines[k]!.trim().match(/^(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)(?:\s*->\s*([^:]+))?/);
          if (dm?.[1]) {
            push(
              makeGraphqlOperationSurface({
                rootKind,
                operation: explicitName ?? dm[1],
                extractor: "strawberry-graphql",
                relFile,
                pkgRoot,
                line: k + 1,
                ...(dm[3]?.trim() ? { returnType: dm[3].trim() } : {}),
              }),
            );
            break;
          }
        }
      }
    }
  }

  // 2. Graphene: `class Query(graphene.ObjectType):` with `def resolve_<field>`
  if (/\bgraphene\b/.test(content)) {
    let currentRoot: "Query" | "Mutation" | "Subscription" | undefined;
    let classIndent = -1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const indent = line.length - line.trimStart().length;

      const mCls = trimmed.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\b(?:graphene\.)?ObjectType\b/);
      if (mCls) {
        const clsName = mCls[1]!;
        if (/Mutation/i.test(clsName)) currentRoot = "Mutation";
        else if (/Subscription/i.test(clsName)) currentRoot = "Subscription";
        else if (/Query/i.test(clsName)) currentRoot = "Query";
        else currentRoot = undefined;
        classIndent = indent;
        continue;
      }
      if (classIndent >= 0 && indent <= classIndent) {
        currentRoot = undefined;
        classIndent = -1;
      }
      if (currentRoot) {
        const mRes = trimmed.match(/^(?:async\s+)?def\s+resolve_([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
        if (mRes?.[1]) {
          push(
            makeGraphqlOperationSurface({
              rootKind: currentRoot,
              operation: mRes[1],
              extractor: "graphene-graphql",
              relFile,
              pkgRoot,
              line: i + 1,
            }),
          );
        }
      }
    }
  }

  // 3. Ariadne: `@query.field("name")`, `@mutation.field("name")`, `@subscription.source("name")`
  if (/\bariadne\b/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      const mAri = lines[i]!.match(/^\s*@([a-zA-Z_]\w*)\.(?:field|source)\s*\(\s*['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]/);
      if (!mAri) continue;
      const target = mAri[1]!.toLowerCase();
      const rootKind: "Query" | "Mutation" | "Subscription" | undefined =
        target.includes("mutation")
          ? "Mutation"
          : target.includes("subscription")
            ? "Subscription"
            : target.includes("query")
              ? "Query"
              : undefined;
      if (!rootKind) continue;
      push(
        makeGraphqlOperationSurface({
          rootKind,
          operation: mAri[2]!,
          extractor: "ariadne-graphql",
          relFile,
          pkgRoot,
          line: i + 1,
        }),
      );
    }
  }

  // 4. Litestar: standalone `@get("/path")`, `@post("/path")`, etc.
  if (/\bfrom\s+litestar\b|\bimport\s+litestar\b/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      const mLit = lines[i]!.match(/^\s*@(get|post|put|patch|delete)\s*\(\s*(?:path\s*=\s*)?['"]([^'"]+)['"]/i);
      if (!mLit) continue;
      const method = mLit[1]!.toUpperCase();
      const routePath = mLit[2]!.startsWith("/") ? mLit[2]! : `/${mLit[2]!}`;
      push({
        surface_id: `route:${method}:${routePath}`,
        kind: "route",
        facet: "interfaces",
        package_root: pkgRoot,
        denominator: "source_heuristic",
        extractor: "litestar",
        file: relFile,
        lines: [i + 1, i + 1],
        details: { method, path: routePath },
      });
    }
  }

  // 5. Python GraphQL clients & dynamic query builders (sgqlc, gql, dynamic JSON payloads)
  if (/\bsgqlc\b/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      if (/\bOperation\s*\(/.test(lines[i]!)) {
        push(
          makeDynamicGraphqlSurface({
            extractor: "python-graphql-builder",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: "query_builder",
            queryBuilder: "sgqlc",
          }),
        );
      }
    }
  }
  if (/\b(?:from\s+gql\b|import\s+gql\b)/.test(content)) {
    // Static gql("""...""") / gql("...") -> extract concrete operations
    const staticGqlRx = /\bgql\s*\(\s*(?:r?"""([\s\S]*?)"""|r?'''([\s\S]*?)'''|r?"([^"\\\n]*)"|r?'([^'\\\n]*)')\s*\)/g;
    let sm: RegExpExecArray | null;
    while ((sm = staticGqlRx.exec(content)) !== null) {
      const body = sm[1] ?? sm[2] ?? sm[3] ?? sm[4] ?? "";
      const lineOffset = content.slice(0, sm.index).split("\n").length - 1;
      for (const s of extractGraphqlClientOperationSurfaces(body, relFile, pkgRoot, {
        extractor: "python-graphql-operation",
        denominator: "source_heuristic",
        lineOffset,
      })) {
        push(s);
      }
    }
    // Dynamic gql(f"...") / gql(...format(...)) / gql(a + b) / gql(build_query(...))
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const mDyn = line.match(/\bgql\s*\(\s*(f["']|[a-zA-Z_]\w*\s*\(|[^)\n]+\.format\s*\(|[^)\n]+\s*\+\s*[^)\n]+)/);
      if (mDyn) {
        const arg = mDyn[1]!;
        const isCall = /^[a-zA-Z_]\w*\s*\(/.test(arg) && !arg.includes(".format");
        push(
          makeDynamicGraphqlSurface({
            extractor: "python-graphql-dynamic",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: isCall ? "dynamic_document" : "string_assembly",
          }),
        );
      }
    }
  }

  return surfaces;
}

// ── Go (graphql-go, Connect-RPC) ─────────────────────────────────────────────

export function extractGoGraphqlAndCodeFirstSurfaces(
  content: string,
  lines: readonly string[],
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();
  const push = (s: SurfaceRecord) => {
    if (seen.has(s.surface_id)) return;
    seen.add(s.surface_id);
    surfaces.push(s);
  };

  // 1. graphql-go/graphql: `graphql.NewObject(graphql.ObjectConfig{ Name: "Query", Fields: graphql.Fields{ "user": ... } })`
  if (content.includes("graphql.NewObject") || content.includes("graphql.Fields")) {
    const objRx = /graphql\.ObjectConfig\s*\{[\s\S]{0,200}?\bName\s*:\s*"(Query|Mutation|Subscription)"[\s\S]{0,200}?\bFields\s*:\s*graphql\.Fields\s*\{/g;
    let om: RegExpExecArray | null;
    while ((om = objRx.exec(content)) !== null) {
      const rootKind = om[1] as "Query" | "Mutation" | "Subscription";
      let depth = 1;
      let pos = om.index + om[0].length;
      while (pos < content.length && depth > 0) {
        if (content[pos] === "{") depth++;
        else if (content[pos] === "}") depth--;
        pos++;
      }
      const fieldsBody = content.slice(om.index + om[0].length, pos - 1);
      const baseLineOffset = content.slice(0, om.index + om[0].length).split("\n").length - 1;
      // Match top-level `"fieldName": &graphql.Field{` entries
      let fDepth = 0;
      const bodyLines = fieldsBody.split("\n");
      for (let li = 0; li < bodyLines.length; li++) {
        const bl = bodyLines[li]!;
        if (fDepth === 0) {
          const fm = bl.match(/^\s*"([a-zA-Z_][a-zA-Z0-9_]*)"\s*:\s*&?graphql\.Field\b/);
          if (fm?.[1]) {
            push(
              makeGraphqlOperationSurface({
                rootKind,
                operation: fm[1],
                extractor: "go-graphql",
                relFile,
                pkgRoot,
                line: baseLineOffset + li + 1,
              }),
            );
          }
        }
        for (let c = 0; c < bl.length; c++) {
          if (bl[c] === "{") fDepth++;
          else if (bl[c] === "}") fDepth = Math.max(0, fDepth - 1);
        }
      }
    }
  }

  // 2. Connect-RPC server handler registration: `pkg.NewGreetServiceHandler(greeter)`
  if (/connectrpc\.com\/connect|bufbuild\/connect-go/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      const mConn = lines[i]!.match(/\b(?:[a-zA-Z_]\w*\.)?New([A-Z][A-Za-z0-9_]+?)Handler\s*\(/);
      if (mConn?.[1]) {
        const svcName = mConn[1];
        push({
          surface_id: `route:gRPC:/${svcName}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "go-connect-rpc",
          file: relFile,
          lines: [i + 1, i + 1],
          symbol: svcName,
          details: { method: "gRPC", path: `/${svcName}`, service: svcName, protocol: "connect-rpc" },
        });
      }
    }
  }

  // 3. Go GraphQL clients & dynamic/struct-compiled queries (shurcooL/graphql, hasura/go-graphql-client, machinebox/graphql)
  if (/shurcooL\/graphql|hasura\/go-graphql-client/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      const mGoGql = lines[i]!.match(/\.\s*(Query|Mutate|NamedQuery|NamedMutate)\s*\(/);
      if (mGoGql) {
        const isMut = /Mutate/.test(mGoGql[1]!);
        push(
          makeDynamicGraphqlSurface({
            extractor: "go-graphql-client",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: "query_builder",
            queryBuilder: "go-graphql-client",
            operationKind: isMut ? "mutation" : "query",
          }),
        );
      }
    }
  }
  if (/machinebox\/graphql/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      const mReq = lines[i]!.match(/\bgraphql\.NewRequest\s*\(\s*(.+?)\s*\)/);
      if (!mReq) continue;
      const arg = mReq[1]!.trim();
      if (/^["`]/.test(arg) && !/\+/.test(arg)) {
        const lit = arg.slice(1, -1);
        for (const s of extractGraphqlClientOperationSurfaces(lit, relFile, pkgRoot, {
          extractor: "go-graphql-operation",
          denominator: "source_heuristic",
          lineOffset: i,
        })) {
          push(s);
        }
      } else {
        push(
          makeDynamicGraphqlSurface({
            extractor: "go-graphql-dynamic",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: /fmt\.Sprintf|\+/.test(arg) ? "string_assembly" : "dynamic_document",
          }),
        );
      }
    }
  }

  return surfaces;
}

// ── Rust (async-graphql, Juniper, Tonic gRPC server) ─────────────────────────

export function extractRustGraphqlAndCodeFirstSurfaces(
  content: string,
  lines: readonly string[],
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();
  const push = (s: SurfaceRecord) => {
    if (seen.has(s.surface_id)) return;
    seen.add(s.surface_id);
    surfaces.push(s);
  };

  // 1. async-graphql (`#[Object]`, `#[Subscription]`) & Juniper (`#[graphql_object]`)
  if (/#\[(?:async_graphql::)?(?:Object|Subscription|graphql_object)\b/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      const mAttr = lines[i]!.match(/^\s*#\[(?:async_graphql::)?(Object|Subscription|graphql_object)\b/);
      if (!mAttr) continue;
      const attrKind = mAttr[1]!;
      // Find the following `impl ... <TypeName>` line
      let implLineIdx = -1;
      let implType = "";
      for (let k = i + 1; k < Math.min(lines.length, i + 5); k++) {
        const im = lines[k]!.match(/^\s*impl(?:<[^>]+>)?\s+([A-Za-z_][A-Za-z0-9_]*)/);
        if (im?.[1]) {
          implLineIdx = k;
          implType = im[1];
          break;
        }
      }
      if (implLineIdx < 0) continue;

      let rootKind: "Query" | "Mutation" | "Subscription" | undefined;
      if (attrKind === "Subscription" || /Subscription/i.test(implType)) rootKind = "Subscription";
      else if (/Mutation/i.test(implType)) rootKind = "Mutation";
      else if (/Query/i.test(implType)) rootKind = "Query";
      if (!rootKind) continue;

      const [blockStart, blockEnd] = findClassBlockRange(lines, implLineIdx);
      const extractor = attrKind === "graphql_object" ? "juniper-graphql" : "async-graphql";
      let depth = 0;
      for (let m = blockStart; m <= blockEnd; m++) {
        const ml = lines[m]!;
        const depthBefore = depth;
        for (let c = 0; c < ml.length; c++) {
          if (ml[c] === "{") depth++;
          else if (ml[c] === "}") depth--;
        }
        if (m === blockStart || depthBefore !== 1) continue;
        const fm = ml.trim().match(/^(?:pub\s+)?(?:async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
        if (!fm?.[1] || fm[1] === "new") continue;
        const prevAttrs = lines.slice(Math.max(blockStart + 1, m - 3), m).join(" ");
        const explicitName = prevAttrs.match(/#\[graphql\([^)]*\bname\s*=\s*"([^"]+)"/)?.[1];
        push(
          makeGraphqlOperationSurface({
            rootKind,
            operation: explicitName ?? fm[1],
            extractor,
            relFile,
            pkgRoot,
            line: m + 1,
          }),
        );
      }
    }
  }

  // 2. Tonic gRPC server: `#[tonic::async_trait] impl <Service> for <Struct>`
  if (/#\[tonic::async_trait\]/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      if (!/#\[tonic::async_trait\]/.test(lines[i]!)) continue;
      let implLineIdx = -1;
      let svcName = "";
      for (let k = i + 1; k < Math.min(lines.length, i + 4); k++) {
        const im = lines[k]!.match(/^\s*impl\s+(?:[A-Za-z0-9_]+::)*([A-Z][A-Za-z0-9_]*)\s+for\s+/);
        if (im?.[1]) {
          implLineIdx = k;
          svcName = im[1];
          break;
        }
      }
      if (implLineIdx < 0 || !svcName) continue;
      const [blockStart, blockEnd] = findClassBlockRange(lines, implLineIdx);
      let depth = 0;
      for (let m = blockStart; m <= blockEnd; m++) {
        const ml = lines[m]!;
        const depthBefore = depth;
        for (let c = 0; c < ml.length; c++) {
          if (ml[c] === "{") depth++;
          else if (ml[c] === "}") depth--;
        }
        if (m === blockStart || depthBefore !== 1) continue;
        const fm = ml.trim().match(/^async\s+fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
        if (!fm?.[1]) continue;
        const rpcName = fm[1];
        const rpcPath = `/${svcName}/${rpcName}`;
        push({
          surface_id: `route:gRPC:${rpcPath}`,
          kind: "route",
          facet: "interfaces",
          package_root: pkgRoot,
          denominator: "source_heuristic",
          extractor: "rust-tonic-grpc",
          file: relFile,
          lines: [m + 1, m + 1],
          symbol: `${svcName}.${rpcName}`,
          details: { method: "gRPC", path: rpcPath, service: svcName, rpc: rpcName },
        });
      }
    }
  }

  // 3. Rust dynamic GraphQL query builders (cynic) & format!-assembled queries
  if (/\bcynic\b/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      if (/\b(?:QueryBuilder|MutationBuilder)::build\s*\(|::build\s*\(/.test(lines[i]!)) {
        push(
          makeDynamicGraphqlSurface({
            extractor: "rust-graphql-builder",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: "query_builder",
            queryBuilder: "cynic",
          }),
        );
      }
    }
  }
  if (/graphql/i.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      const mFmt = lines[i]!.match(/\bformat!\s*\(\s*r?#*"[^"]*\b(query|mutation|subscription)\b[^"]*\{/);
      if (mFmt) {
        push(
          makeDynamicGraphqlSurface({
            extractor: "rust-graphql-dynamic",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: "string_assembly",
            operationKind: mFmt[1] as "query" | "mutation" | "subscription",
          }),
        );
      }
    }
  }

  return surfaces;
}

// ── Java / Kotlin (Spring GraphQlClient, Netflix DGS GraphQLQueryRequest) ────

export function extractJavaGraphqlClientSurfaces(
  content: string,
  lines: readonly string[],
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();
  const push = (s: SurfaceRecord) => {
    if (seen.has(s.surface_id)) return;
    seen.add(s.surface_id);
    surfaces.push(s);
  };

  if (/\b(?:HttpGraphQlClient|WebGraphQlClient|GraphQlClient)\b/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      const mDoc = lines[i]!.match(/\.document\s*\(\s*(.+?)\s*\)/);
      if (!mDoc) continue;
      const arg = mDoc[1]!.trim();
      if (/^"[^"$]*"$/.test(arg)) {
        const lit = arg.slice(1, -1);
        for (const s of extractGraphqlClientOperationSurfaces(lit, relFile, pkgRoot, {
          extractor: "spring-graphql-client",
          denominator: "source_heuristic",
          lineOffset: i,
        })) {
          push(s);
        }
      } else {
        const isStringAsm = /String\.format|\+|\$|\bStringBuilder\b/.test(arg);
        push(
          makeDynamicGraphqlSurface({
            extractor: "spring-graphql-client",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: isStringAsm ? "string_assembly" : "dynamic_document",
            queryBuilder: "spring-graphql-client",
          }),
        );
      }
    }
  }

  if (/\bGraphQLQueryRequest\b/.test(content)) {
    for (let i = 0; i < lines.length; i++) {
      if (/\bnew\s+GraphQLQueryRequest\s*\(|\bGraphQLQueryRequest\s*\(/.test(lines[i]!)) {
        push(
          makeDynamicGraphqlSurface({
            extractor: "dgs-graphql-client",
            relFile,
            pkgRoot,
            line: i + 1,
            reason: "query_builder",
            queryBuilder: "dgs-graphql-client",
          }),
        );
      }
    }
  }

  return surfaces;
}
