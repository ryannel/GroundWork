export function isApiFixtureFile(path: string): boolean {
  const file = path.replace(/\\/g, "/");
  return /(?:^|\/)(?:tests?(?:-e2e)?|__tests__|fixtures?|mocks?|__mocks__|[^/]+\.tests?)(?:\/|$)|(?:\.test|\.spec|_test)\.[^/]+$/i.test(file);
}

interface ApiObservation {
  readonly kind: string;
  readonly denominator: string;
  readonly extractor: string;
  readonly file: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** Classify the observation itself. A matching implementation can corroborate a declaration. */
export function apiObservationRole(s: ApiObservation):
  "implementation" | "client_contract" | "fixture" | "spec_only" | "router_fragment" | "conditional" | undefined {
  const declaration = /^(?:dotnet-appsettings-(?:kafka|servicebus|rabbitmq|messaging)$|asyncapi(?:-|$)|openapi(?:-|$)|swagger(?:-|$)|protobuf-grpc$|graphql-schema$)/i.test(s.extractor)
    && s.denominator === "declarative_spec";
  if (!declaration && s.kind !== "route" && s.kind !== "ws_channel") return undefined;
  const file = s.file.replace(/\\/g, "/");
  if (isApiFixtureFile(file)) return "fixture";
  if (s.details?.unresolved_mount === true) return "router_fragment";
  if (s.extractor === "ts-router" && Array.isArray(s.details?.guards) && s.details.guards.length) return "conditional";
  if (declaration && (s.kind === "outbound_call" || /(?:^|\/)(?:providers?|clients?|sdks?)\//i.test(file))) return "client_contract";
  if (declaration || (s.denominator === "declarative_spec" && /(?:^|\/)(?:out|dist|build)\//i.test(file))) return "spec_only";
  if (s.denominator === "source_heuristic") return "implementation";
  return undefined;
}

// A copied client contract stays searchable in the inventory. Only usage evidence
// admits it to runtime call coverage, gaps, or generated handler steps.
export function isDeclarationOnlyOutbound(s: ApiObservation): boolean {
  if (s.kind !== "outbound_call") return false;
  const role = apiObservationRole(s);
  if (role === "fixture") return true;
  const usage = s.details?.usage_count;
  if (role === "client_contract" || s.details?.client_kind === "openapi-client-spec") {
    return !(typeof usage === "number" && usage > 0);
  }
  return s.details?.client_kind === "openapi-codegen" && usage === 0;
}

const configuredClients = new Set(["appsettings-http-client", "spring-config-http-client", "apollo-router-subgraph",
  "nswag-client", "config-service-url", "ocelot-gateway", "k8s-config-url", "k8s-env-url", "helm-release-url"]);

export function isConfiguredApiClient(s: ApiObservation): boolean {
  return s.kind === "outbound_call" && s.denominator !== "source_heuristic" &&
    (configuredClients.has(String(s.details?.client_kind)) || configuredClients.has(s.extractor));
}
