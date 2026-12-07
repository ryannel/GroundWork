import type { AnySchema } from "ajv";

const NON_EMPTY_STR = { type: "string", minLength: 1 } as const;
const STR_ARRAY = { type: "array", items: NON_EMPTY_STR } as const;
const BOX_4 = {
  type: "array",
  minItems: 4,
  maxItems: 4,
  items: { type: "number" },
} as const;

const POSTURE_ENUM = ["exploring", "shaping", "building", "rolling-out", "landed"] as const;
const DISPOSITION_ENUM = ["build", "manual", "buy", "defer"] as const;
const CHANGE_KIND_ENUM = ["added", "modified", "unchanged", "removed"] as const;
const MEDIUM_KIND_ENUM = ["ast-blueprint", "image", "figma", "html-mockup", "real-ui"] as const;
const ROLLOUT_PHASE_ENUM = ["expand", "migrate", "contract", "flag"] as const;
const SENSITIVITY_ENUM = ["public", "internal", "pii", "secret"] as const;
const WALKTHROUGH_STEP_KIND_ENUM = [
  "ui",
  "call",
  "read",
  "write",
  "cache",
  "publish",
  "consume",
  "return",
  "manual",
] as const;
const CONSUMER_KIND_ENUM = ["ui", "developer-api", "mixed", "none"] as const;
const MIGRATION_KIND_ENUM = ["expand", "backfill", "dual-write", "cutover", "contract", "none"] as const;
const PROOF_TEST_CATEGORY_ENUM = [
  "happy-path",
  "edge-case",
  "failure-recovery",
  "security-invariant",
  "compatibility",
] as const;
const REVISION_STATUS_ENUM = ["in_review", "accepted", "superseded", "rejected"] as const;

const fieldDiffSpecSchema: AnySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "diff"],
  properties: {
    name: NON_EMPTY_STR,
    type: { type: "string" },
    diff: { enum: CHANGE_KIND_ENUM },
    sensitivity: { enum: SENSITIVITY_ENUM },
    note: { type: "string" },
  },
};

const decisionItemSchema: AnySchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "status"],
  properties: {
    id: NON_EMPTY_STR,
    title: NON_EMPTY_STR,
    status: { enum: ["proposed", "accepted", "superseded"] },
    reversibility: { enum: ["one-way", "two-way"] },
    choice: { type: "string" },
    rationale: { type: "string" },
    rejected: {
      type: "array",
      items: {
        oneOf: [
          NON_EMPTY_STR,
          {
            type: "object",
            additionalProperties: false,
            required: ["option", "why_not"],
            properties: {
              option: NON_EMPTY_STR,
              why_not: NON_EMPTY_STR,
            },
          },
        ],
      },
    },
    affects: STR_ARRAY,
    applies_to: STR_ARRAY,
  },
};

const questionItemSchema: AnySchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "text", "status"],
  properties: {
    id: NON_EMPTY_STR,
    text: NON_EMPTY_STR,
    owner: { type: "string" },
    status: { enum: ["open", "answered"] },
    answer: { type: "string" },
    blocks_changes: STR_ARRAY,
  },
};

const walkthroughStepSchema: AnySchema = {
  type: "object",
  additionalProperties: false,
  required: ["step"],
  properties: {
    step: { type: "integer", minimum: 1 },
    number_label: { type: "string" },
    title: { type: "string" },
    label: { type: "string" },
    actor: { type: "string" },
    action: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    kind: { enum: WALKTHROUGH_STEP_KIND_ENUM },
    diff: { enum: CHANGE_KIND_ENUM },
    rule: { type: "string" },
    branch: {
      type: "object",
      additionalProperties: false,
      required: ["condition"],
      properties: {
        condition: NON_EMPTY_STR,
        outcome: { type: "string" },
      },
    },
    screen_state: {
      type: "object",
      additionalProperties: false,
      required: ["screen"],
      properties: {
        screen: NON_EMPTY_STR,
        state: { type: "string" },
        highlight: { type: "string" },
        user_sees: { type: "string" },
        changes_summary: { type: "string" },
      },
    },
    api_diff: {
      type: "object",
      additionalProperties: false,
      properties: {
        surface: { type: "string" },
        method: { type: "string" },
        path: { type: "string" },
        summary: { type: "string" },
        request_fields: { type: "array", items: fieldDiffSpecSchema },
        response_fields: { type: "array", items: fieldDiffSpecSchema },
        logic_summary: { type: "string" },
        logic_steps: STR_ARRAY,
      },
    },
    store_diff: {
      type: "object",
      additionalProperties: false,
      required: ["store"],
      properties: {
        store: NON_EMPTY_STR,
        table: { type: "string" },
        op: { type: "string" },
        summary: { type: "string" },
        columns: { type: "array", items: fieldDiffSpecSchema },
      },
    },
    consumer: {
      type: "object",
      additionalProperties: false,
      required: ["kind"],
      properties: {
        kind: { enum: ["ui", "interface", "manual"] },
        screen: { type: "string" },
        state: { type: "string" },
        highlight: { type: "string" },
        region: { type: "string" },
        box: BOX_4,
        medium: { enum: MEDIUM_KIND_ENUM },
        prototype: { type: "string" },
        surface: { type: "string" },
        example: { type: "string" },
        actor: { type: "string" },
        action: { type: "string" },
        cites: STR_ARRAY,
      },
    },
    system: {
      type: "object",
      additionalProperties: false,
      properties: {
        from: { type: "string" },
        to: { type: "string" },
        edge: { type: "string" },
        reads: { type: "string" },
        writes: { type: "string" },
        calls_downstream: { type: "string" },
        busts_cache: { type: "string" },
        rule: { type: "string" },
        cites: STR_ARRAY,
      },
    },
    data_delta: {
      type: "object",
      additionalProperties: false,
      required: ["fields"],
      properties: {
        concept: { type: "string" },
        projection: { type: "string" },
        cache: { type: "string" },
        fixture: { type: "string" },
        fields: { type: "object" },
      },
    },
  },
};

const walkthroughDefSchema: AnySchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "summary", "steps"],
  properties: {
    id: NON_EMPTY_STR,
    title: NON_EMPTY_STR,
    updated_in_rev: { type: "integer", minimum: 1 },
    summary: NON_EMPTY_STR,
    actor: {
      type: "object",
      additionalProperties: false,
      required: ["name"],
      properties: {
        id: { type: "string" },
        name: NON_EMPTY_STR,
        kind: { enum: ["user", "developer", "operator", "system"] },
      },
    },
    verified_by: STR_ARRAY,
    steps: { type: "array", items: walkthroughStepSchema },
  },
};

// ── Initiative ──────────────────────────────────────────────────────────────

export const initiativeFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v2/initiative.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "id", "title", "summary", "outcomes", "capabilities"],
  properties: {
    schema_version: { const: 2 },
    id: NON_EMPTY_STR,
    title: NON_EMPTY_STR,
    posture: { enum: POSTURE_ENUM },
    summary: NON_EMPTY_STR,
    system_context: { type: "string" },
    business_context: { type: "string" },
    outcomes: STR_ARRAY,
    success_metrics: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["metric", "target"],
        properties: {
          metric: NON_EMPTY_STR,
          target: NON_EMPTY_STR,
          how_measured: { type: "string" },
        },
      },
    },
    journeys: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "name", "actor", "touches"],
        properties: {
          id: NON_EMPTY_STR,
          name: NON_EMPTY_STR,
          actor: NON_EMPTY_STR,
          goal: { type: "string" },
          summary: { type: "string" },
          touches: STR_ARRAY,
        },
      },
    },
    capabilities: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["capability", "role"],
        properties: {
          capability: NON_EMPTY_STR,
          role: NON_EMPTY_STR,
          disposition: { enum: DISPOSITION_ENUM },
          summary: { type: "string" },
        },
      },
    },
    decisions: { type: "array", items: decisionItemSchema },
    questions: { type: "array", items: questionItemSchema },
  },
};

// ── Capability Manifest ─────────────────────────────────────────────────────

export const capabilityFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v2/capability.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "id", "title", "posture", "approach", "brief"],
  properties: {
    schema_version: { const: 2 },
    id: NON_EMPTY_STR,
    initiative: NON_EMPTY_STR,
    builds_on: STR_ARRAY,
    title: NON_EMPTY_STR,
    posture: { enum: POSTURE_ENUM },
    approach: {
      type: "object",
      additionalProperties: false,
      required: ["disposition", "rationale"],
      properties: {
        disposition: { enum: DISPOSITION_ENUM },
        rationale: NON_EMPTY_STR,
        volume_context: { type: "string" },
        revisit_when: STR_ARRAY,
      },
    },
    brief: {
      type: "object",
      additionalProperties: false,
      required: ["problem"],
      properties: {
        problem: NON_EMPTY_STR,
        system_context: { type: "string" },
        context: { type: "string" },
        value_and_volume: { type: "string" },
        outcomes: STR_ARRAY,
        success_metrics: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["metric", "target"],
            properties: {
              metric: NON_EMPTY_STR,
              target: NON_EMPTY_STR,
            },
          },
        },
        in_scope: STR_ARRAY,
        non_goals: STR_ARRAY,
        must_not_change: STR_ARRAY,
        invariants: {
          type: "array",
          items: {
            oneOf: [
              NON_EMPTY_STR,
              {
                type: "object",
                additionalProperties: false,
                required: ["id", "rule"],
                properties: {
                  id: NON_EMPTY_STR,
                  rule: NON_EMPTY_STR,
                },
              },
            ],
          },
        },
      },
    },
    decisions: {
      type: "array",
      items: decisionItemSchema,
    },
    revision: {
      type: "object",
      additionalProperties: false,
      required: ["id", "seq"],
      properties: {
        id: NON_EMPTY_STR,
        seq: { type: "integer", minimum: 1 },
        accepted_at: { type: "string" },
        tree_sha256: { type: "string" },
        issue: { type: "string" },
        pr: { type: "string" },
        summary: { type: "string" },
      },
    },
    questions: {
      type: "array",
      items: questionItemSchema,
    },
    assumptions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["statement"],
        properties: {
          id: { type: "string" },
          statement: NON_EMPTY_STR,
          impact_if_wrong: { type: "string" },
        },
      },
    },
    risks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "description"],
        properties: {
          id: NON_EMPTY_STR,
          description: NON_EMPTY_STR,
          severity: { enum: ["low", "medium", "high"] },
          mitigation: { type: "string" },
        },
      },
    },
    amendments: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["rev", "summary", "affects"],
        properties: {
          rev: { type: "integer", minimum: 1 },
          at: { type: "string" },
          summary: NON_EMPTY_STR,
          commit: { type: "string" },
          affects: { type: "array", items: { type: "string" } },
        },
      },
    },
    walkthroughs: { type: "array", items: walkthroughDefSchema },
  },
};

// ── Walkthroughs File ───────────────────────────────────────────────────────

export const walkthroughsFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v2/walkthroughs.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "walkthroughs"],
  properties: {
    schema_version: { const: 2 },
    capability: NON_EMPTY_STR,
    walkthroughs: { type: "array", items: walkthroughDefSchema },
  },
};

// ── 1. Consumer Design ──────────────────────────────────────────────────────

export const capabilityDesignFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v2/design.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version"],
  properties: {
    schema_version: { const: 2 },
    capability: NON_EMPTY_STR,
    applicable: { type: "boolean" },
    reason: { type: "string" },
    mode: { enum: ["ui", "interface", "mixed"] },
    consumer_kind: { enum: CONSUMER_KIND_ENUM },
    journey_summary: { type: "string" },
    developer_experience: {
      type: "object",
      additionalProperties: false,
      properties: {
        persona: { type: "string" },
        onboarding_summary: { type: "string" },
        auth_and_ergonomics: STR_ARRAY,
        pagination_and_idempotency: STR_ARRAY,
      },
    },
    screens: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["screen", "change_kind", "medium", "summary"],
        properties: {
          screen: NON_EMPTY_STR,
          title: { type: "string" },
          change_kind: { enum: CHANGE_KIND_ENUM },
          route: { type: "string" },
          file: { type: "string" },
          cites: STR_ARRAY,
          medium: {
            type: "object",
            additionalProperties: false,
            required: ["kind"],
            properties: {
              kind: { enum: MEDIUM_KIND_ENUM },
              path: { type: "string" },
              url: { type: "string" },
              surface: { type: "string" },
              block_target: { type: "string" },
              note: { type: "string" },
              hotspots: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["id", "label", "box"],
                  properties: {
                    id: NON_EMPTY_STR,
                    label: NON_EMPTY_STR,
                    box: BOX_4,
                    region: { type: "string" },
                  },
                },
              },
            },
          },
          summary: NON_EMPTY_STR,
          what_changed: STR_ARRAY,
          feeds_from: STR_ARRAY,
          triggers: STR_ARRAY,
          states: {
            type: "array",
            items: {
              oneOf: [
                NON_EMPTY_STR,
                {
                  type: "object",
                  additionalProperties: false,
                  required: ["id"],
                  properties: {
                    id: NON_EMPTY_STR,
                    label: { type: "string" },
                  },
                },
              ],
            },
          },
          regions: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["id", "diff"],
              properties: {
                id: NON_EMPTY_STR,
                diff: { enum: CHANGE_KIND_ENUM },
                selector: { type: "string" },
                reads_projection: { type: "string" },
                binds_to: { type: "string" },
                calls: { type: "string" },
                states: STR_ARRAY,
                box: BOX_4,
              },
            },
          },
        },
      },
    },
    interfaces: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["surface"],
        properties: {
          surface: NON_EMPTY_STR,
          kind: { type: "string" },
          protocol: { type: "string" },
          owner: { type: "string" },
          caller: { type: "string" },
          summary: { type: "string" },
          compatibility: { type: "string" },
          topic: { type: "string" },
          partition_key: { type: "string" },
          cites: STR_ARRAY,
          principles: STR_ARRAY,
          examples: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["name", "call", "returns"],
              properties: {
                name: NON_EMPTY_STR,
                call: { type: "string" },
                returns: { type: "string" },
              },
            },
          },
          operations: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                method: { type: "string" },
                path: { type: "string" },
                rpc: { type: "string" },
                change_kind: { enum: CHANGE_KIND_ENUM },
                summary: { type: "string" },
                idempotency_key: { type: "string" },
                headers: STR_ARRAY,
                request_fields: { type: "array", items: fieldDiffSpecSchema },
                response_fields: { type: "array", items: fieldDiffSpecSchema },
                request_example: { type: "string" },
                response_example: { type: "string" },
                response_headers: { type: "object", additionalProperties: { type: "string" } },
                errors: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["code", "meaning"],
                    properties: {
                      code: { oneOf: [{ type: "string" }, { type: "number" }] },
                      meaning: NON_EMPTY_STR,
                    },
                  },
                },
              },
            },
          },
          envelope_example: { type: "string" },
          example_request: { type: "string" },
          example_response: { type: "string" },
        },
      },
    },
  },
};

// ── 2A. Data Spine ──────────────────────────────────────────────────────────

const conceptAttributeSchema: AnySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "type"],
  properties: {
    name: NON_EMPTY_STR,
    type: NON_EMPTY_STR,
    sensitivity: { enum: SENSITIVITY_ENUM },
    audience: STR_ARRAY,
    note: { type: "string" },
  },
};

const schemaChangeColumnSchema: AnySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "type"],
  properties: {
    name: NON_EMPTY_STR,
    type: NON_EMPTY_STR,
    nullable: { type: "boolean" },
    default: {},
  },
};

const schemaChangeIndexSchema: AnySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "columns"],
  properties: {
    name: NON_EMPTY_STR,
    columns: STR_ARRAY,
    where: { type: "string" },
    purpose: { type: "string" },
  },
};

export const capabilityDataFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v2/data.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version"],
  properties: {
    schema_version: { const: 2 },
    capability: NON_EMPTY_STR,
    domain_concepts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: NON_EMPTY_STR,
          name: { type: "string" },
          change_kind: { enum: CHANGE_KIND_ENUM },
          owner: { type: "string" },
          cites: STR_ARRAY,
          summary: { type: "string" },
          identity: { type: "string" },
          cardinality: { oneOf: [{ type: "string" }, STR_ARRAY] },
          lifecycle: {
            oneOf: [
              { type: "string" },
              STR_ARRAY,
              {
                type: "object",
                additionalProperties: false,
                properties: {
                  initial: { type: "string" },
                  states: STR_ARRAY,
                  transitions: {
                    type: "array",
                    items: {
                      type: "object",
                      additionalProperties: false,
                      required: ["from", "to", "on"],
                      properties: {
                        from: NON_EMPTY_STR,
                        to: NON_EMPTY_STR,
                        on: NON_EMPTY_STR,
                      },
                    },
                  },
                },
              },
            ],
          },
          attributes: { type: "array", items: conceptAttributeSchema },
          added_attributes: { type: "array", items: conceptAttributeSchema },
          audience_split: {
            type: "object",
            additionalProperties: false,
            properties: {
              shareable_when_published: STR_ARRAY,
              owner_private_always: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["field", "sensitivity"],
                  properties: {
                    field: NON_EMPTY_STR,
                    sensitivity: { enum: SENSITIVITY_ENUM },
                    audience: STR_ARRAY,
                    note: { type: "string" },
                  },
                },
              },
            },
          },
          notes: { type: "string" },
        },
      },
    },
    at_rest: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["store"],
        properties: {
          store: NON_EMPTY_STR,
          change_kind: { enum: CHANGE_KIND_ENUM },
          summary: { type: "string" },
          tech: { type: "string" },
          owner: { type: "string" },
          realises: { type: "string" },
          mutability: { type: "string" },
          retention: { type: "string" },
          cites: STR_ARRAY,
          notes: { type: "string" },
          tables: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["table"],
              properties: {
                table: NON_EMPTY_STR,
                realises: { type: "string" },
                mutability: { type: "string" },
                keys_and_indexes: STR_ARRAY,
                physical_notes: { type: "string" },
              },
            },
          },
          schema_changes: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["table"],
              properties: {
                table: NON_EMPTY_STR,
                op: { type: "string" },
                realises: { type: "string" },
                keys_and_indexes: STR_ARRAY,
                columns: {
                  type: "array",
                  items: { oneOf: [NON_EMPTY_STR, schemaChangeColumnSchema] },
                },
                add_columns: { type: "array", items: schemaChangeColumnSchema },
                add_indexes: { type: "array", items: schemaChangeIndexSchema },
              },
            },
          },
          expand_changes: STR_ARRAY,
          indexes: {
            type: "array",
            items: { oneOf: [NON_EMPTY_STR, schemaChangeIndexSchema] },
          },
          primary_key: STR_ARRAY,
          migrations: STR_ARRAY,
          rollout: {
            oneOf: [
              { type: "string" },
              {
                type: "object",
                additionalProperties: false,
                properties: {
                  strategy: { type: "string" },
                  expand: { type: "string" },
                },
              },
            ],
          },
        },
      },
    },
    caches_and_ephemeral: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "where", "holds", "source_of_truth", "ttl_and_invalidation"],
        properties: {
          id: NON_EMPTY_STR,
          change_kind: { enum: CHANGE_KIND_ENUM },
          where: NON_EMPTY_STR,
          holds: NON_EMPTY_STR,
          source_of_truth: NON_EMPTY_STR,
          ttl_and_invalidation: NON_EMPTY_STR,
          cold_start_recovery: { type: "string" },
          key_pattern: { type: "string" },
          interaction: { type: "string" },
          cites: STR_ARRAY,
        },
      },
    },
    in_motion: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "transport"],
        properties: {
          id: NON_EMPTY_STR,
          change_kind: { enum: CHANGE_KIND_ENUM },
          summary: { type: "string" },
          transport: NON_EMPTY_STR,
          audience: STR_ARRAY,
          compatibility: { type: "string" },
          idempotency_key: { type: "string" },
          ordering_key: { type: "string" },
          partition_key: { type: "string" },
          boundary_check: { type: "string" },
          projects: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["from"],
              properties: {
                from: NON_EMPTY_STR,
                picks: STR_ARRAY,
                omits: STR_ARRAY,
                computed: STR_ARRAY,
                filter: { type: "string" },
              },
            },
          },
          fields: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["name", "type"],
              properties: {
                name: NON_EMPTY_STR,
                type: NON_EMPTY_STR,
                note: { type: "string" },
              },
            },
          },
        },
      },
    },
  },
};

// ── 2B. Topology & Business Rules ───────────────────────────────────────────

export const capabilityTopologyFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v2/topology.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "components"],
  properties: {
    schema_version: { const: 2 },
    capability: NON_EMPTY_STR,
    components: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["target", "change_kind"],
        properties: {
          target: NON_EMPTY_STR,
          title: { type: "string" },
          role_summary: { type: "string" },
          change_kind: { enum: CHANGE_KIND_ENUM },
          kind: { type: "string" },
          system: { type: "string" },
          repo: { type: "string" },
          tech: { type: "string" },
          owner: { type: "string" },
          cites: STR_ARRAY,
          summary: { type: "string" },
          adds_surfaces: STR_ARRAY,
          modifies_surfaces: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["surface", "summary"],
              properties: {
                surface: NON_EMPTY_STR,
                summary: NON_EMPTY_STR,
              },
            },
          },
          file_changes: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["file", "summary"],
              properties: {
                file: NON_EMPTY_STR,
                summary: NON_EMPTY_STR,
              },
            },
          },
          work_items: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["number", "title", "summary"],
              properties: {
                number: NON_EMPTY_STR,
                title: NON_EMPTY_STR,
                summary: NON_EMPTY_STR,
                api_changes: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["path", "change_kind"],
                    properties: {
                      surface: { type: "string" },
                      method: { type: "string" },
                      path: NON_EMPTY_STR,
                      change_kind: { enum: CHANGE_KIND_ENUM },
                      summary: { type: "string" },
                      request_fields: { type: "array", items: fieldDiffSpecSchema },
                      response_fields: { type: "array", items: fieldDiffSpecSchema },
                    },
                  },
                },
                data_changes: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["store", "table", "change_kind"],
                    properties: {
                      store: NON_EMPTY_STR,
                      table: NON_EMPTY_STR,
                      change_kind: { enum: CHANGE_KIND_ENUM },
                      summary: { type: "string" },
                      columns: { type: "array", items: fieldDiffSpecSchema },
                    },
                  },
                },
                event_changes: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["topic", "event", "direction", "change_kind"],
                    properties: {
                      topic: NON_EMPTY_STR,
                      event: NON_EMPTY_STR,
                      direction: { enum: ["publishes", "consumes"] },
                      change_kind: { enum: CHANGE_KIND_ENUM },
                      summary: { type: "string" },
                      fields: { type: "array", items: fieldDiffSpecSchema },
                    },
                  },
                },
                logic_changes: STR_ARRAY,
              },
            },
          },
        },
      },
    },
    business_rules: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "where", "logic"],
        properties: {
          id: NON_EMPTY_STR,
          where: NON_EMPTY_STR,
          enforces: STR_ARRAY,
          logic: NON_EMPTY_STR,
        },
      },
    },
  },
};

// ── 3. Delivery Plan ────────────────────────────────────────────────────────

export const capabilityDeliveryFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v2/delivery.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "milestones", "changes"],
  properties: {
    schema_version: { const: 2 },
    capability: NON_EMPTY_STR,
    strategy_summary: { type: "string" },
    milestones: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "name"],
        properties: {
          id: NON_EMPTY_STR,
          name: NON_EMPTY_STR,
          after: STR_ARRAY,
          changes: STR_ARRAY,
        },
      },
    },
    changes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "title", "target"],
        properties: {
          id: NON_EMPTY_STR,
          title: NON_EMPTY_STR,
          target: NON_EMPTY_STR,
          repo: { type: "string" },
          milestone: { type: "string" },
          wave: { type: "integer", minimum: 0 },
          team: { type: "string" },
          plain_summary: { type: "string" },
          implements_slices: STR_ARRAY,
          unblocks: STR_ARRAY,
          migration: {
            type: "object",
            additionalProperties: false,
            required: ["kind", "summary"],
            properties: {
              kind: { enum: MIGRATION_KIND_ENUM },
              summary: NON_EMPTY_STR,
            },
          },
          backwards_compatibility: { type: "string" },
          updated_in_rev: { type: "integer", minimum: 1 },
          depends_on: STR_ARRAY,
          needs: STR_ARRAY,
          owns: STR_ARRAY,
          rollout: {
            type: "object",
            additionalProperties: false,
            required: ["phase"],
            properties: {
              phase: { enum: ROLLOUT_PHASE_ENUM },
              feature_flag: { type: "string" },
              compatibility: { type: "string" },
              rollback_plan: { type: "string" },
            },
          },
          service_tests: STR_ARRAY,
          contract_tests: STR_ARRAY,
          end_to_end_tests: STR_ARRAY,
        },
      },
    },
    production_rollout: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["step", "title", "detail"],
        properties: {
          step: { type: "integer", minimum: 1 },
          title: NON_EMPTY_STR,
          detail: NON_EMPTY_STR,
          verification_signal: { type: "string" },
          rollback: { type: "string" },
        },
      },
    },
  },
};

// ── 4. Honeycomb Proof ──────────────────────────────────────────────────────

const THEN_SCHEMA: AnySchema = {
  oneOf: [{ type: "string" }, STR_ARRAY],
};

export const capabilityProofFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v2/proof.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version"],
  properties: {
    schema_version: { const: 2 },
    capability: NON_EMPTY_STR,
    service_tests: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "statement"],
        properties: {
          id: NON_EMPTY_STR,
          title: { type: "string" },
          change: NON_EMPTY_STR,
          component: NON_EMPTY_STR,
          category: { enum: PROOF_TEST_CATEGORY_ENUM },
          given: { type: "string" },
          when: { type: "string" },
          then: THEN_SCHEMA,
          proves_outcomes: STR_ARRAY,
          enforces: STR_ARRAY,
          kind: { type: "string" },
          command: { type: "string" },
          statement: NON_EMPTY_STR,
        },
      },
    },
    contract_tests: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "from", "to", "surface", "statement"],
        properties: {
          id: NON_EMPTY_STR,
          title: { type: "string" },
          from: NON_EMPTY_STR,
          to: NON_EMPTY_STR,
          surface: NON_EMPTY_STR,
          change: { type: "string" },
          category: { enum: PROOF_TEST_CATEGORY_ENUM },
          given: { type: "string" },
          when: { type: "string" },
          then: THEN_SCHEMA,
          proves_outcomes: STR_ARRAY,
          enforces: STR_ARRAY,
          kind: { type: "string" },
          command: { type: "string" },
          statement: NON_EMPTY_STR,
        },
      },
    },
    end_to_end_tests: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "kind", "statement"],
        properties: {
          id: NON_EMPTY_STR,
          title: { type: "string" },
          walkthrough: { type: "string" },
          walkthroughs: STR_ARRAY,
          category: { enum: PROOF_TEST_CATEGORY_ENUM },
          given: { type: "string" },
          when: { type: "string" },
          then: THEN_SCHEMA,
          proves_outcomes: STR_ARRAY,
          enforces: STR_ARRAY,
          kind: { enum: ["check", "inspect", "ask"] },
          env: { type: "string" },
          command: { type: "string" },
          reference: { type: "string" },
          budgets: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["metric", "target", "unit"],
              properties: {
                metric: NON_EMPTY_STR,
                target: { type: "number" },
                unit: NON_EMPTY_STR,
              },
            },
          },
          statement: NON_EMPTY_STR,
        },
      },
    },
    slos: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["metric", "budget"],
        properties: {
          metric: NON_EMPTY_STR,
          budget: NON_EMPTY_STR,
        },
      },
    },
  },
};

// ── Capability Revision (revisions/<rev-slug>/revision.yaml) ────────────────

export const capabilityRevisionFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v2/revision.schema.json",
  type: "object",
  additionalProperties: false,
  required: [
    "schema_version",
    "id",
    "capability",
    "status",
    "base_rev_id",
    "base_tree_sha256",
    "summary",
    "author",
    "created_at",
  ],
  properties: {
    schema_version: { const: 2 },
    id: NON_EMPTY_STR,
    capability: NON_EMPTY_STR,
    status: { enum: REVISION_STATUS_ENUM },
    seq: { type: "integer", minimum: 1 },
    base_rev_id: NON_EMPTY_STR,
    base_tree_sha256: NON_EMPTY_STR,
    summary: NON_EMPTY_STR,
    author: NON_EMPTY_STR,
    created_at: NON_EMPTY_STR,
    issue: { type: "string" },
    propose_pr: { type: "string" },
    decided_at: { type: "string" },
    decided_by: { type: "string" },
    decision_note: { type: "string" },
    superseded_by: { type: "string" },
  },
};

// ── Change Request (reviews/cr-*.yaml) ──────────────────────────────────────

export const changeRequestFileSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v2/change-request.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "id", "target", "author", "created_at", "status", "body"],
  properties: {
    schema_version: { enum: [1, 2] },
    id: NON_EMPTY_STR,
    kind: { enum: ["note", "change_request"] },
    target: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "id"],
      properties: {
        kind: { enum: ["screen", "entity", "step", "requirement", "work-item", "general"] },
        id: NON_EMPTY_STR,
        screen: { type: "string" },
        state: { type: "string" },
        region: { type: "string" },
        box: BOX_4,
      },
    },
    author: NON_EMPTY_STR,
    created_at: NON_EMPTY_STR,
    status: { enum: ["open", "resolved"] },
    body: NON_EMPTY_STR,
    affects: STR_ARRAY,
    proposed_amendment: { type: "string" },
    replies: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["author", "at", "body"],
        properties: {
          author: NON_EMPTY_STR,
          at: NON_EMPTY_STR,
          body: NON_EMPTY_STR,
        },
      },
    },
  },
};
