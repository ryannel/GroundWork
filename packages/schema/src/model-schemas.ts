import type { AnySchema } from "ajv";

const citeSchema = {
  oneOf: [
    { type: "string", minLength: 1 },
    {
      type: "object",
      additionalProperties: false,
      required: ["code"],
      properties: {
        code: { type: "string", minLength: 1 },
        symbol: { type: "string", minLength: 1 },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["evidence"],
      properties: {
        evidence: { type: "string", minLength: 1 },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["doc", "title", "retrieved_at"],
      properties: {
        doc: { type: "string", minLength: 1 },
        title: { type: "string", minLength: 1 },
        section: { type: "string" },
        version: { type: "string" },
        retrieved_at: { type: "string", minLength: 1 },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["catalog", "source", "ref", "snapshot_at"],
      properties: {
        catalog: { type: "string", minLength: 1 },
        source: { type: "string", minLength: 1 },
        ref: { type: "string", minLength: 1 },
        snapshot_at: { type: "string", minLength: 1 },
        digest: { type: "string" },
      },
    },
  ],
};

const retentionSchema = {
  type: "object",
  additionalProperties: false,
  description: "Data retention policy and enforcement metadata.",
  properties: {
    period: { type: "string", minLength: 1, description: "ISO-8601 duration (e.g. P2Y, P90D) or policy (indefinite, session)." },
    basis: { type: "string", minLength: 1, description: "Legal or business basis (e.g. GDPR consent, statutory tax retention)." },
    mechanism: { type: "string", minLength: 1, description: "How data is expired (e.g. anonymise, hard-delete, archive)." },
    job: { type: "string", minLength: 1, description: "Canonical job:... or handler:... enforcing this retention policy." },
    summary: { type: "string" },
    cite: citeSchema,
  },
};

const dataClassesSchema = {
  type: "array",
  items: { type: "string", minLength: 1 },
  description: "Data classification tags (e.g. pii, financial, auth-secret, public).",
};

const akaSchema = {
  type: "array",
  items: { type: "string", minLength: 1 },
  description: "Human aliases, acronyms, and legacy names for search and discovery.",
};

const STEP_EFFECT_KEYS = ["read", "write", "call", "unresolved_call", "publish", "run", "wait", "return"] as const;

const mutuallyExclusiveStepEffects = STEP_EFFECT_KEYS.map((effect) => ({
  if: { required: [effect] },
  then: {
    not: {
      anyOf: STEP_EFFECT_KEYS.filter((other) => other !== effect).map((other) => ({
        required: [other],
      })),
    },
  },
}));

export const workspacePointerSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/workspace-pointer.schema.json",
  title: "Workspace Pointer",
  description: "Pointer file (.groundwork.yaml) locating the GroundWork workspace root.",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "id", "root"],
  properties: {
    schema_version: { const: 1 },
    id: { type: "string", minLength: 1 },
    name: { type: "string" },
    root: { type: "string", minLength: 1 },
    repo: { type: "string" },
  },
};

export const workspaceFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/workspace.schema.json",
  title: "Workspace / Space Configuration",
  description: "Root configuration (space.yaml or workspace.yaml) defining repos, teams, actors, and organisations.",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "id", "name"],
  properties: {
    schema_version: { const: 1 },
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    aka: akaSchema,
    summary: { type: "string" },
    description: { type: "string" },
    private: { type: "boolean" },
    github: {
      type: "object",
      additionalProperties: false,
      properties: {
        repo: { type: "string", minLength: 1 },
        issues_url: { type: "string", minLength: 1 },
      },
    },
    ui_url: { type: "string", minLength: 1 },
    projects: { type: "array", items: { type: "string", minLength: 1 } },
    repos: {
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string" },
          remote: { type: "string" },
          default_branch: { type: "string" },
        },
      },
    },
    teams: { type: "array", items: { type: "object", required: ["id", "name"] } },
    actors: { type: "array", items: { type: "object", required: ["id", "name", "summary"] } },
    organisations: { type: "array", items: { type: "object", required: ["id", "name"] } },
  },
};

export const domainsFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/domains.schema.json",
  title: "Domains & Glossary",
  description: "Business domain hierarchy and shared terminology glossary (domains.yaml).",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "domains"],
  properties: {
    schema_version: { const: 1 },
    domains: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "name"],
        anyOf: [{ required: ["summary"] }, { required: ["purpose"] }],
        properties: {
          id: { type: "string", minLength: 1 },
          name: { type: "string", minLength: 1 },
          aka: akaSchema,
          parent: { type: "string", minLength: 1, description: "Optional parent domain ID (domain:<slug>)." },
          org_scope: {
            enum: ["in_org", "other_org"],
            description: "Whether this domain belongs to the primary organization (in_org, default) or a sister/other organization within the company (other_org).",
          },
          summary: { type: "string", minLength: 1 },
          purpose: { type: "string", minLength: 1 },
        },
      },
    },
    glossary: {
      type: "array",
      description: "Domain vocabulary mapping human terms and acronyms to canonical GroundWork entities.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["term", "definition"],
        properties: {
          term: { type: "string", minLength: 1 },
          definition: { type: "string", minLength: 1 },
          aka: akaSchema,
          refers_to: { type: "string", minLength: 1, description: "Optional canonical entity ID (e.g. domain:leads)." },
          system_id: { type: "string", minLength: 1 },
        },
      },
    },
  },
};

export const systemFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/system.schema.json",
  title: "System",
  description: "A logical system grouping components, stores, topics, and code homes (system.yaml).",
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "mapped"],
  anyOf: [{ required: ["summary"] }, { required: ["purpose"] }],
  properties: {
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    aka: akaSchema,
    summary: { type: "string", minLength: 1 },
    purpose: { type: "string", minLength: 1 },
    domain: { type: "string", minLength: 1, description: "Canonical domain:<slug> reference." },
    team: { type: "string", minLength: 1, description: "Canonical team:<slug> reference." },
    mapped: { type: "boolean" },
    runs_on: { type: "array", items: { type: "string", minLength: 1 } },
    homes: {
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        required: ["repo"],
        properties: {
          repo: { type: "string", minLength: 1 },
          path: { type: "string" },
        },
      },
    },
    connections: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["to", "says", "backs"],
        properties: {
          to: { type: "string", minLength: 1 },
          says: { type: "string", minLength: 1 },
          backs: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
        },
      },
    },
  },
};

const redFlagAttestationsSchema: AnySchema = {
  type: "array",
  description:
    "Explicit, code-verified exceptions clearing technically-possible-but-rare red flags (isolated_component, disconnected_erd, orphan_table, dead_end_service, unused_store, one_way_topic, orphan_topic, screen_without_api_or_nav). Cannot bypass scanner errors or incomplete-model errors.",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["code", "state", "checked", "reason"],
    properties: {
      code: {
        enum: [
          "no_observed_callers",
          "isolated_component",
          "disconnected_erd",
          "orphan_table",
          "dead_end_service",
          "unused_store",
          "unused_external",
          "one_way_topic",
          "orphan_topic",
          "screen_without_api_or_nav",
          "no_observed_outbound_api",
          "no_observed_inbound_api",
          "no_observed_api_connections",
          "empty_api_spec",
          "invalid_api_spec",
        ],
      },
      target: { type: "string", minLength: 1 },
      state: { const: "verified_exception" },
      checked: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
      reason: { type: "string", minLength: 1 },
    },
  },
};

export const componentFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/component.schema.json",
  title: "Component",
  description: "A deployable service, application, or in-process module (component.yaml).",
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "kind"],
  properties: {
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    aka: akaSchema,
    kind: { enum: ["service", "app", "module"] },
    form: { enum: ["web", "mobile", "admin", "cli", "library", "runtime", "tool", "desktop", "game"] },
    tech: { type: "string" },
    home: { type: "string" },
    depth: { enum: ["stub", "contract-only", "module-boundary", "full"] },
    infrastructure: { type: "boolean" },
    supports: { type: "string", minLength: 1, description: "Parent component ID when this repo is a supporting repo (gitops/tests/infra)." },
    role: { enum: ["gitops", "tests", "local-dev", "infra"] },
    group: { type: "string", minLength: 1 },
    uses: { type: "array", items: { type: "string", minLength: 1 } },
    depends_on: { type: "array", items: { type: "string", minLength: 1 } },
    public_modules: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name"],
        properties: {
          name: { type: "string", minLength: 1 },
          summary: { type: "string" },
          cites: { type: "array", items: citeSchema },
        },
      },
    },
    invariants: { type: "array", items: { type: "string", minLength: 1 } },
    summary: { type: "string" },
    does: { type: "string" },
    cites: { type: "array", items: citeSchema },
    triage: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["surface", "disposition", "reason"],
        properties: {
          surface: { type: "string", minLength: 1 },
          disposition: { enum: ["operational", "dead_code", "test_only", "deferred"] },
          reason: { type: "string", minLength: 1 },
        },
      },
    },
    attestations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["facet", "state", "checked", "reason"],
        properties: {
          facet: {
            enum: ["interfaces", "stores", "messages_published", "messages_consumed", "jobs", "screens", "outbound_calls"],
          },
          state: { const: "verified_none" },
          checked: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
          reason: { type: "string", minLength: 1 },
        },
      },
    },
    red_flag_attestations: redFlagAttestationsSchema,
    observed_edges: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "to", "kind", "says", "reason", "cites"],
        properties: {
          id: { type: "string", minLength: 1 },
          to: { type: "string", minLength: 1 },
          kind: { enum: ["call", "publish", "consume", "read", "write"] },
          says: { type: "string", minLength: 1 },
          status: { enum: ["unpromoted", "unused_registration"] },
          reason: { type: "string", minLength: 1 },
          cites: { type: "array", minItems: 1, items: citeSchema },
        },
      },
    },
  },
};

export const contractsFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/contracts.schema.json",
  title: "Contracts",
  description: "Component entrypoints and contracts: interfaces, subscriptions, jobs, interactions, and schemas (contracts.yaml).",
  type: "object",
  additionalProperties: false,
  properties: {
    interfaces: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "kind", "known_from", "entries"],
        properties: {
          id: { type: "string", minLength: 1 },
          kind: { enum: ["rest", "graphql", "grpc", "sdk", "websocket", "cli", "mcp"] },
          known_from: { enum: ["implementation", "declared-spec", "consumer-observed", "vendor-doc"] },
          version: { type: "string" },
          base_path: { type: "string" },
          auth: { type: "string" },
          pipeline: { type: "array", items: { type: "string", minLength: 1 } },
          entries: {
            type: "array",
            items: {
              type: "object",
              required: ["id"],
              properties: {
                id: { type: "string", minLength: 1 },
                name: { type: "string", description: "Native symbol name in source code (e.g. Controller.CreateLead)." },
                method: { type: "string" },
                path: { type: "string" },
                command: { type: "string" },
                mcp_kind: { enum: ["tool", "resource", "prompt"] },
                field: { type: "string" },
                signature: { type: "string" },
                rpc: { type: "string" },
                call: { type: "string" },
                summary: { type: "string" },
                auth: { type: "string" },
                audience: { type: "array", items: { type: "string", minLength: 1 } },
                stability: { enum: ["experimental", "stable", "deprecated"] },
                breaking: { type: "boolean" },
                idempotent: { type: "boolean" },
                request: { type: "string" },
                response: { type: "string" },
                surface: { type: "string" },
                errors: { type: "array" },
                cites: { type: "array", items: citeSchema },
              },
            },
          },
        },
      },
    },
    subscriptions: { type: "array", items: { type: "object", required: ["id", "message"] } },
    jobs: { type: "array", items: { type: "object", required: ["id"] } },
    interactions: { type: "array", items: { type: "object", required: ["id", "on", "action"] } },
    schemas: { type: "array", items: { type: "object", required: ["id", "kind", "fields"] } },
  },
};

export const storeFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/store.schema.json",
  title: "Store",
  description: "A data store (database, cache, bucket, warehouse, managed SaaS store) with records, classification, and retention (stores/<id>.yaml).",
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "form", "owner"],
  properties: {
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    aka: akaSchema,
    form: { enum: ["database", "cache", "bucket", "warehouse", "vector", "managed", "filesystem", "memory", "archive"] },
    tech: { type: "string" },
    owner: { type: "string", minLength: 1, description: "Canonical component ID (service:/app:/component:) or 'unknown'." },
    owner_cites: { type: "array", items: citeSchema },
    summary: { type: "string" },
    notes: { type: "string" },
    data_classes: dataClassesSchema,
    retention: retentionSchema,
    cites: { type: "array", items: citeSchema },
    records: { type: "array", items: { type: "object", required: ["id", "kind", "fields"] } },
    red_flag_attestations: redFlagAttestationsSchema,
  },
};

export const topicFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/topic.schema.json",
  title: "Topic",
  description: "An asynchronous event stream or message queue with message contracts (topics/<id>.yaml).",
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "form", "owner"],
  properties: {
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    aka: akaSchema,
    form: { enum: ["stream", "queue", "in-process"] },
    tech: { type: "string" },
    owner: { type: "string", minLength: 1, description: "Canonical component ID (service:/app:/component:) or 'unknown'." },
    owner_cites: { type: "array", items: citeSchema },
    summary: { type: "string" },
    data_classes: dataClassesSchema,
    retention: retentionSchema,
    cites: { type: "array", items: citeSchema },
    red_flag_attestations: redFlagAttestationsSchema,
    messages: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "semantics"],
        properties: {
          id: { type: "string", minLength: 1 },
          name: { type: "string", description: "Native event/topic message name." },
          payload: { type: "string" },
          key: { type: "string" },
          semantics: { enum: ["event", "command", "state"] },
          summary: { type: "string" },
          data_classes: dataClassesSchema,
          retention: retentionSchema,
          schema: { type: "object" },
          surface: { type: "string" },
          cites: { type: "array", items: citeSchema },
        },
      },
    },
  },
};

export const screensFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/screens.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["screens"],
  properties: {
    screens: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "kind"],
        properties: {
          id: { type: "string", minLength: 1 },
          name: { type: "string" },
          kind: { enum: ["page", "modal", "sheet", "print", "email", "hud", "overlay", "viewport"] },
          device: { type: "string" },
          route: { type: "string" },
          audience: { type: "array", items: { type: "string", minLength: 1 } },
          surface: { type: "string" },
          regions: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "name"],
              properties: { id: { type: "string" }, name: { type: "string" } },
            },
          },
          cites: { type: "array", items: citeSchema },
        },
      },
    },
  },
};

const handlerFailureSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "when"],
  properties: {
    id: { type: "string", minLength: 1 },
    when: { type: "string", minLength: 1 },
    return: { anyOf: [{ type: "string" }, { type: "number" }] },
    cites: { type: "array", items: citeSchema },
  },
};

export const handlersFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/handlers.schema.json",
  title: "Handlers & Procedures",
  description: "Execution logic tracing what happens when an endpoint, subscription, job, or interaction fires (handlers/*.yaml).",
  type: "object",
  additionalProperties: false,
  anyOf: [{ required: ["handlers"] }, { required: ["procedures"] }],
  $defs: {
    step: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      allOf: mutuallyExclusiveStepEffects,
      properties: {
        id: { type: "string", minLength: 1 },
        say: { type: "string", description: "Human-readable description of what this step does." },
        does: { type: "string", description: "Deprecated alias for 'say'." },
        when: { type: "string" },
        async: { type: "boolean" },
        causes: { type: "string" },
        cites: { type: "array", items: citeSchema },
        read: { type: "string", minLength: 1, description: "Canonical schema:<store>/<record> read by this step." },
        from: { type: "string", minLength: 1, description: "Optional store:<id> (inferred from read schema if omitted)." },
        write: { type: "string", minLength: 1, description: "Canonical schema:<store>/<record> written by this step." },
        to: { type: "string", minLength: 1, description: "Optional store:<id> (inferred from write schema if omitted)." },
        call: { type: "string", minLength: 1, description: "Canonical endpoint:... or external:<id> called by this step." },
        instance: { type: "string", minLength: 1, description: "Optional deployed instance identifier for multi-org external APIs." },
        unresolved_call: {
          type: "object",
          additionalProperties: false,
          required: ["target_hint", "gap_id"],
          properties: {
            target_hint: { type: "string", minLength: 1 },
            gap_id: { type: "string", minLength: 1 },
          },
        },
        publish: { type: "string", minLength: 1, description: "Canonical message:<topic>/<id> published by this step." },
        run: { type: "string", minLength: 1, description: "Canonical procedure:<component>/<id> invoked by this step." },
        wait: { type: "string", minLength: 1 },
        return: { anyOf: [{ type: "string" }, { type: "number" }] },
        if: { type: "string", minLength: 1 },
        then: { type: "array", items: { $ref: "#/$defs/step" } },
        else: { type: "array", items: { $ref: "#/$defs/step" } },
        dispatch: {
          type: "object",
          additionalProperties: false,
          required: ["on", "cases"],
          properties: {
            on: { type: "string", minLength: 1 },
            cases: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["match", "run"],
                properties: {
                  match: { type: "string", minLength: 1 },
                  run: { type: "string", minLength: 1 },
                },
              },
            },
          },
        },
        each: { type: "string", minLength: 1 },
        steps: { type: "array", items: { $ref: "#/$defs/step" } },
        parallel: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["steps"],
            properties: {
              lane: { type: "string" },
              steps: { type: "array", items: { $ref: "#/$defs/step" } },
            },
          },
        },
        try: { type: "array", items: { $ref: "#/$defs/step" } },
        catch: { type: "array", items: { $ref: "#/$defs/step" } },
        finally: { type: "array", items: { $ref: "#/$defs/step" } },
        transaction: { type: "boolean" },
        retry: {
          type: "object",
          additionalProperties: false,
          properties: {
            until: { type: "string" },
            description: { type: "string" },
            times: { type: "number" },
            exhausted: { type: "array", items: { $ref: "#/$defs/step" } },
          },
        },
      },
    },
  },
  properties: {
    procedures: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "summary", "steps"],
        properties: {
          id: { type: "string", minLength: 1 },
          summary: { type: "string", minLength: 1 },
          cite_base: { type: "string" },
          cites: { type: "array", items: citeSchema },
          steps: { type: "array", items: { $ref: "#/$defs/step" } },
          failures: { type: "array", items: handlerFailureSchema },
        },
      },
    },
    handlers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "summary", "steps"],
        anyOf: [{ required: ["trigger"] }, { required: ["on"] }],
        properties: {
          id: { type: "string", minLength: 1 },
          trigger: { type: "string", minLength: 1, description: "Canonical trigger ref (endpoint:, subscription:, job:, interaction:, screen:)." },
          on: { type: "string", minLength: 1, description: "Legacy alias for 'trigger' (avoid in YAML 1.1; use 'trigger')." },
          status: { enum: ["scaffold", "traced", "verified"], description: "Modeling maturity: scaffold (untraced placeholder), traced, or verified." },
          summary: { type: "string", minLength: 1 },
          cite_base: { type: "string" },
          cites: { type: "array", items: citeSchema },
          steps: { type: "array", items: { $ref: "#/$defs/step" } },
          failures: { type: "array", items: handlerFailureSchema },
        },
      },
    },
  },
};

export const externalFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/external.schema.json",
  title: "External System",
  description: "A third-party vendor or out-of-space external system (externals/<id>/external.yaml).",
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "summary"],
  properties: {
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    aka: akaSchema,
    organisation: { type: "string" },
    boundary: {
      type: "string",
      enum: ["third_party", "internal_unmapped", "unclassified"],
      description:
        "Ownership boundary: third_party (external vendor/SaaS that cannot be scanned), internal_unmapped (company-owned edge system outside this org/space), or unclassified.",
    },
    vendor: {
      type: "string",
      minLength: 1,
      description: "Canonical vendor or provider name for third_party externals (e.g. Microsoft, LaunchDarkly, Santander).",
    },
    role: {
      type: "string",
      enum: ["business", "infrastructure"],
      description:
        "Whether this external is part of active business logic (business, shown by default) or platform/auth/feature-flag/observability infrastructure (infrastructure, hidden by default behind a toggle).",
    },
    access: {
      type: "string",
      enum: ["scan_gap", "no_access", "out_of_scope"],
      description:
        "For internal_unmapped edge systems: whether this is an open scan gap (scan_gap) or an accepted boundary we live with (no_access, out_of_scope).",
    },
    access_note: {
      type: "string",
      minLength: 1,
      description: "Optional note explaining access status or why this internal edge system is not scanned.",
    },
    summary: { type: "string", minLength: 1 },
    doc_root: { type: "string" },
    same_as: { type: "string", minLength: 1, description: "Optional canonical internal component ID if this external shadows an internally modeled component." },
    red_flag_attestations: redFlagAttestationsSchema,
  },
};

export const flowFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/flow.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "summary", "steps"],
  properties: {
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    summary: { type: "string", minLength: 1 },
    actor: { type: "string" },
    steps: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "label", "ref"],
        properties: {
          id: { type: "string", minLength: 1 },
          label: { type: "string", minLength: 1 },
          ref: { type: "string", minLength: 1 },
          note: { type: "string" },
        },
      },
    },
  },
};

export const orientationFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/orientation.schema.json",
  type: "object",
  additionalProperties: false,
  properties: {
    lifecycle: { type: "string", minLength: 1 },
    zones: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "name", "role", "summary", "paths"],
        properties: {
          id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]*$" },
          name: { type: "string", minLength: 1 },
          role: { enum: ["core", "contract", "feature", "adapter", "infra", "diagnostic"] },
          summary: { type: "string", minLength: 1 },
          paths: {
            type: "array",
            minItems: 1,
            items: { type: "string", minLength: 1 },
          },
        },
      },
    },
    start_here: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["path", "why"],
        properties: {
          path: { type: "string", minLength: 1 },
          symbol: { type: "string", minLength: 1 },
          why: { type: "string", minLength: 1 },
        },
      },
    },
    traps: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "detail", "cite"],
        properties: {
          title: { type: "string", minLength: 1 },
          detail: { type: "string", minLength: 1 },
          cite: citeSchema,
        },
      },
    },
    tasks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label"],
        properties: {
          label: { type: "string", minLength: 1 },
          path: { type: "string", minLength: 1 },
          command: { type: "string", minLength: 1 },
          note: { type: "string" },
        },
      },
    },
  },
};
