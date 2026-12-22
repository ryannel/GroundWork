import type { AnySchema } from "ajv";

export const repositoryPinSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/repository.schema.json",
  type: "object",
  additionalProperties: false,
  required: [
    "schema_version",
    "repo_name",
    "commit",
    "branch",
    "dirty",
    "scanned_at",
    "scanner_version",
    "package_roots",
  ],
  properties: {
    schema_version: { const: 1 },
    repo_name: { type: "string", minLength: 1 },
    remote: { type: "string" },
    commit: { type: "string", minLength: 7 },
    branch: { type: "string", minLength: 1 },
    dirty: { type: "boolean" },
    scanned_at: { type: "string", format: "date-time" },
    scanner_version: { type: "string", minLength: 1 },
    submodules: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["path", "name", "commit", "branch", "dirty"],
        properties: {
          path: { type: "string", minLength: 1 },
          name: { type: "string", minLength: 1 },
          remote: { type: "string" },
          commit: { type: "string", minLength: 7 },
          branch: { type: "string", minLength: 1 },
          dirty: { type: "boolean" },
        },
      },
    },
    workspace_members: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["path", "source"],
        properties: {
          name: { type: "string", minLength: 1 },
          path: { type: "string", minLength: 1 },
          repo_name: { type: "string", minLength: 1 },
          source: { type: "string", minLength: 1 },
        },
      },
    },
    package_roots: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["path", "name", "language", "manifest", "frameworks", "capabilities", "key_dependencies"],
        properties: {
          path: { type: "string", minLength: 1 },
          name: { type: "string", minLength: 1 },
          language: {
            enum: ["go", "typescript", "javascript", "python", "csharp", "java", "rust", "apex", "terraform", "unknown"],
          },
          manifest: { type: "string", minLength: 1 },
          submodule_path: { type: "string" },
          repo_name: { type: "string" },
          workspace_dependencies: { type: "array", items: { type: "string" } },
          frameworks: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["name", "facet", "support", "source"],
              properties: {
                name: { type: "string", minLength: 1 },
                version: { type: "string" },
                facet: {
                  enum: [
                    "interfaces",
                    "stores",
                    "messages_published",
                    "messages_consumed",
                    "jobs",
                    "screens",
                    "outbound_calls",
                  ],
                },
                support: { enum: ["supported", "partial", "unsupported"] },
                source: { type: "string", minLength: 1 },
              },
            },
          },
          capabilities: {
            type: "object",
            additionalProperties: false,
            required: [
              "interfaces",
              "stores",
              "messages_published",
              "messages_consumed",
              "jobs",
              "screens",
              "outbound_calls",
            ],
            properties: {
              interfaces: { enum: ["supported", "partial", "unsupported"] },
              stores: { enum: ["supported", "partial", "unsupported"] },
              messages_published: { enum: ["supported", "partial", "unsupported"] },
              messages_consumed: { enum: ["supported", "partial", "unsupported"] },
              jobs: { enum: ["supported", "partial", "unsupported"] },
              screens: { enum: ["supported", "partial", "unsupported"] },
              outbound_calls: { enum: ["supported", "partial", "unsupported"] },
            },
          },
          key_dependencies: {
            type: "array",
            items: { type: "string" },
          },
          declared_dependencies: {
            type: "array",
            items: { type: "string" },
          },
        },
      },
    },
    diagnostics: {
      type: "object",
      additionalProperties: false,
      properties: {
        warnings: { type: "array", items: { type: "string" } },
        issues: { type: "array", items: { type: "object", additionalProperties: false,
          required: ["code", "package_root", "file", "message"],
          properties: { line: { type: "integer", minimum: 1 }, code: { type: "string" }, package_root: { type: "string" }, file: { type: "string" }, message: { type: "string" } },
        } },
        tree_sitter_errors: { type: "array", items: { type: "string" } },
        skipped_large_files: { type: "array", items: { type: "string" } },
        parse_errors: { type: "array", items: { type: "string" } },
        sparse_checkout: { type: "boolean" },
      },
    },
  },
};

export const surfaceInventorySchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/inventory.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "repo_name", "commit", "scanned_at", "summary", "surfaces", "cross_checks"],
  properties: {
    schema_version: { const: 1 },
    repo_name: { type: "string", minLength: 1 },
    commit: { type: "string", minLength: 7 },
    scanned_at: { type: "string", format: "date-time" },
    summary: {
      type: "object",
      additionalProperties: false,
      required: ["total_surfaces", "by_kind", "by_denominator", "by_package"],
      properties: {
        total_surfaces: { type: "integer", minimum: 0 },
        by_kind: { type: "object", additionalProperties: { type: "integer", minimum: 0 } },
        by_denominator: {
          type: "object",
          additionalProperties: false,
          required: ["declarative_spec", "source_heuristic", "infra_manifest"],
          properties: {
            declarative_spec: { type: "integer", minimum: 0 },
            source_heuristic: { type: "integer", minimum: 0 },
            infra_manifest: { type: "integer", minimum: 0 },
          },
        },
        by_package: { type: "object", additionalProperties: { type: "integer", minimum: 0 } },
      },
    },
    surfaces: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["surface_id", "kind", "facet", "package_root", "denominator", "extractor", "file"],
        properties: {
          surface_id: { type: "string", minLength: 1 },
          surface_key: { type: "string", minLength: 1 },
          match_keys: { type: "array", items: { type: "string", minLength: 1 } },
          kind: {
            enum: ["route", "ws_channel", "topic", "subscription", "table", "job", "screen", "outbound_call", "module_export", "module_dep"],
          },
          facet: {
            enum: [
              "interfaces",
              "stores",
              "messages_published",
              "messages_consumed",
              "jobs",
              "screens",
              "outbound_calls",
            ],
          },
          package_root: { type: "string", minLength: 1 },
          repo_name: { type: "string" },
          denominator: { enum: ["declarative_spec", "source_heuristic", "infra_manifest"] },
          extractor: { type: "string", minLength: 1 },
          file: { type: "string", minLength: 1 },
          lines: {
            type: "array",
            minItems: 2,
            maxItems: 2,
            items: { type: "integer", minimum: 1 },
          },
          symbol: { type: "string" },
          details: { type: "object" },
        },
      },
    },
    cross_checks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["facet", "scope", "spec_count", "code_count", "matched", "spec_only", "code_only"],
        properties: {
          facet: {
            enum: [
              "interfaces",
              "stores",
              "messages_published",
              "messages_consumed",
              "jobs",
              "screens",
              "outbound_calls",
            ],
          },
          scope: { type: "string", minLength: 1 },
          spec_count: { type: "integer", minimum: 0 },
          code_count: { type: "integer", minimum: 0 },
          matched: { type: "integer", minimum: 0 },
          spec_only: { type: "array", items: { type: "object" } },
          code_only: { type: "array", items: { type: "object" } },
        },
      },
    },
  },
};

export const citeAnchorsSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/cite-anchors.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "repo_name", "commit", "anchors"],
  properties: {
    schema_version: { const: 1 },
    repo_name: { type: "string", minLength: 1 },
    commit: { type: "string", minLength: 7 },
    anchors: {
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        required: ["file", "lines", "content_sha256"],
        properties: {
          file: { type: "string", minLength: 1 },
          lines: {
            type: "array",
            minItems: 2,
            maxItems: 2,
            items: { type: "integer", minimum: 1 },
          },
          symbol: { type: "string" },
          content_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        },
      },
    },
  },
};

const structureEntrypointSchema = {
  type: "object",
  additionalProperties: false,
  required: ["path", "name", "kind"],
  properties: {
    path: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    kind: { enum: ["binary", "library", "script", "container", "harness"] },
    command: { type: "string" },
    summary: { type: "string" },
  },
};

export const structureEvidenceSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/structure.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "repo_name", "commit", "scanned_at", "packages"],
  properties: {
    schema_version: { const: 1 },
    repo_name: { type: "string", minLength: 1 },
    commit: { type: "string", minLength: 7 },
    scanned_at: { type: "string", format: "date-time" },
    workspace_harnesses: {
      type: "array",
      items: structureEntrypointSchema,
    },
    packages: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "package_root",
          "name",
          "language",
          "total_files",
          "source_files",
          "total_loc",
          "tier",
          "entrypoints",
          "modules",
          "tech_stack",
        ],
        properties: {
          package_root: { type: "string", minLength: 1 },
          name: { type: "string", minLength: 1 },
          language: {
            enum: ["go", "typescript", "javascript", "python", "csharp", "java", "rust", "apex", "terraform", "unknown"],
          },
          repo_name: { type: "string" },
          web_url: { type: "string" },
          git_ref: { type: "string" },
          repo_subpath: { type: "string" },
          doc_summary: { type: "string" },
          total_files: { type: "integer", minimum: 0 },
          source_files: { type: "integer", minimum: 0 },
          total_loc: { type: "integer", minimum: 0 },
          tier: { enum: ["compact", "standard", "deep"] },
          entrypoints: {
            type: "array",
            items: structureEntrypointSchema,
          },
          modules: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["path", "name", "kind", "visibility", "file_count", "source_files", "loc"],
              properties: {
                path: { type: "string", minLength: 1 },
                name: { type: "string", minLength: 1 },
                kind: { enum: ["dir", "file"] },
                visibility: { enum: ["public", "hidden", "internal", "test", "asset"] },
                file_count: { type: "integer", minimum: 0 },
                source_files: { type: "integer", minimum: 0 },
                loc: { type: "integer", minimum: 0 },
                asset_counts: {
                  type: "object",
                  additionalProperties: { type: "integer", minimum: 0 },
                },
                doc_summary: { type: "string" },
              },
            },
          },
          flags: {
            type: "array",
            items: { type: "string" },
          },
          tech_stack: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["category", "items"],
              properties: {
                category: { type: "string", minLength: 1 },
                items: { type: "array", items: { type: "string" } },
              },
            },
          },
        },
      },
    },
  },
};

export const callGraphEvidenceSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/call-graph.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "repo_name", "commit", "scanned_at", "symbols", "edges", "wrappers", "logic_by_symbol"],
  properties: {
    schema_version: { const: 1 },
    repo_name: { type: "string", minLength: 1 },
    commit: { type: "string", minLength: 7 },
    scanned_at: { type: "string", format: "date-time" },
    symbols: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "name", "kind", "file", "package_root", "lines"],
        properties: {
          id: { type: "string", minLength: 1 },
          name: { type: "string", minLength: 1 },
          kind: { enum: ["function", "method", "class", "interface", "arrow"] },
          file: { type: "string", minLength: 1 },
          package_root: { type: "string", minLength: 1 },
          lines: {
            type: "array",
            minItems: 2,
            maxItems: 2,
            items: { type: "integer", minimum: 1 },
          },
          parent_class: { type: "string" },
          implements: { type: "array", items: { type: "string" } },
          di_fields: {
            type: "object",
            additionalProperties: { type: "string" },
          },
          exported: { type: "boolean" },
          signature: { type: "string" },
        },
      },
    },
    edges: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from_symbol", "to_name", "file", "line"],
        properties: {
          from_symbol: { type: "string", minLength: 1 },
          to_name: { type: "string", minLength: 1 },
          to_symbol: { type: "string" },
          file: { type: "string", minLength: 1 },
          line: { type: "integer", minimum: 1 },
          arg_literals: {
            type: "array",
            items: { type: ["string", "null"] },
          },
          method_hint: { type: "string" },
          resolved_via: { enum: ["direct", "import", "member", "di_interface"] },
        },
      },
    },
    wrappers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["symbol_id", "name", "file", "url_param_index"],
        properties: {
          symbol_id: { type: "string", minLength: 1 },
          name: { type: "string", minLength: 1 },
          file: { type: "string", minLength: 1 },
          url_param_index: { type: "integer", minimum: 0 },
          method_hint: { type: "string" },
        },
      },
    },
    logic_by_symbol: {
      type: "object",
      additionalProperties: {
        type: "array",
        items: { type: "object" },
      },
    },
  },
};

export const screenBlueprintEvidenceSchema: AnySchema = {
  $id: "https://groundwork.local/schema/v1/screen-blueprints.schema.json",
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "repo_name", "commit", "scanned_at", "screens"],
  properties: {
    schema_version: { const: 1 },
    repo_name: { type: "string", minLength: 1 },
    commit: { type: "string", minLength: 7 },
    scanned_at: { type: "string", format: "date-time" },
    screens: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "surface_id",
          "route",
          "file",
          "package_root",
          "framework",
          "rendering",
          "title",
          "blocks",
          "nav_links",
          "api_calls",
          "child_components",
        ],
        properties: {
          surface_id: { type: "string", minLength: 1 },
          route: { type: "string", minLength: 1 },
          file: { type: "string", minLength: 1 },
          package_root: { type: "string", minLength: 1 },
          framework: { enum: ["nextjs-app", "nextjs-pages", "react-router", "other"] },
          rendering: { enum: ["client", "server", "unknown"] },
          layout_group: { type: "string" },
          layout_files: { type: "array", items: { type: "string" } },
          title: { type: "string" },
          breadcrumbs: { type: "array", items: { type: "string" } },
          tabs: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["label"],
              properties: {
                label: { type: "string" },
                value: { type: "string" },
              },
            },
          },
          blocks: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["kind", "label", "component", "line"],
              properties: {
                kind: {
                  enum: [
                    "header",
                    "tabs",
                    "nav",
                    "section",
                    "table",
                    "form",
                    "list",
                    "cards",
                    "drawer",
                    "modal",
                    "action_bar",
                    "cta",
                    "component",
                  ],
                },
                label: { type: "string" },
                component: { type: "string" },
                line: { type: "integer", minimum: 1 },
                source_file: { type: "string" },
                handler_prop: { type: "string" },
                conditional: { type: "string" },
                overlay: { type: "boolean" },
              },
            },
          },
          nav_links: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["target_route", "via", "file", "line"],
              properties: {
                target_route: { type: "string" },
                target_surface_id: { type: "string" },
                via: { enum: ["link", "router_push", "router_replace", "redirect"] },
                label: { type: "string" },
                file: { type: "string" },
                line: { type: "integer", minimum: 1 },
              },
            },
          },
          api_calls: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["path", "via", "file"],
              properties: {
                method: { type: "string" },
                path: { type: "string" },
                target: { type: "string" },
                via: { enum: ["direct", "hook", "call_graph"] },
                file: { type: "string" },
                line: { type: "integer", minimum: 1 },
              },
            },
          },
          child_components: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["name"],
              properties: {
                name: { type: "string" },
                file: { type: "string" },
                dynamic: { type: "boolean" },
                overlay: { type: "boolean" },
              },
            },
          },
        },
      },
    },
  },
};

