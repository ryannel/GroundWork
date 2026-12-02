# GroundWork YAML Schema Reference

> Auto-generated from `@groundwork/schema` (`packages/schema/src/model-schemas.ts`). Do not edit by hand; run `groundwork schema docs` to regenerate.

## Canonical ID Grammar

- **Local slugs** inside a file: lowercase kebab-case (`[a-z0-9][a-z0-9-]*`), e.g. `orders-api`, `create-lead`.
- **Cross-file references** are always **fully qualified** `<prefix>:<path>`:
  - Prefixes: `workspace:`, `project:`, `domain:`, `system:`, `component:`, `service:`, `app:`, `module:`, `store:`, `topic:`, `interface:`, `endpoint:`, `message:`, `subscription:`, `job:`, `interaction:`, `schema:`, `screen:`, `handler:`, `procedure:`, `flow:`, `external:`, `library:`, `team:`, `actor:`, `organisation:`, `evidence:`, `plan:`, `change:`, `requirement:`, `milestone:`, `work-item:`, `test:`, `decision:`, `question:`, `risk:`, `review:`
  - Examples: `domain:leads`, `service:leads-api`, `endpoint:leads-api/http/create-lead`, `schema:leads-db/lead`, `message:lead-events/lead-created`, `job:sf-emea-gearset/retention-calc`, `external:salesforce-crm`.
- **Citations (`cites`)**:
  - Code string: `"<repo-key>:<path>#L<start>-L<end>"` (always include repo key and file path; avoid `cite_base` + `#L` fragments).
  - Structured objects: `{ code, symbol? }`, `{ evidence }`, `{ doc, title, retrieved_at }`, `{ catalog, source, ref, snapshot_at }`.

## File Layout

| File | JSON Schema | Purpose |
| --- | --- | --- |
| `space.yaml / workspace.yaml` | `schemas/workspace.schema.json` | Root configuration (space.yaml or workspace.yaml) defining repos, teams, actors, and organisations. |
| `.groundwork.yaml` | `schemas/workspace-pointer.schema.json` | Pointer file (.groundwork.yaml) locating the GroundWork workspace root. |
| `domains.yaml` | `schemas/domains.schema.json` | Business domain hierarchy and shared terminology glossary (domains.yaml). |
| `systems/<system>/system.yaml` | `schemas/system.schema.json` | A logical system grouping components, stores, topics, and code homes (system.yaml). |
| `systems/<system>/components/<component>/component.yaml` | `schemas/component.schema.json` | A deployable service, application, or in-process module (component.yaml). |
| `systems/<system>/components/<component>/contracts.yaml` | `schemas/contracts.schema.json` | Component entrypoints and contracts: interfaces, subscriptions, jobs, interactions, and schemas (contracts.yaml). |
| `systems/<system>/components/<component>/handlers/*.yaml` | `schemas/handlers.schema.json` | Execution logic tracing what happens when an endpoint, subscription, job, or interaction fires (handlers/*.yaml). |
| `systems/<system>/components/<component>/screens.yaml` | `schemas/screens.schema.json` |  |
| `systems/<system>/components/<component>/orientation.yaml` | `schemas/orientation.schema.json` |  |
| `systems/<system>/stores/<store>.yaml` | `schemas/store.schema.json` | A data store (database, cache, bucket, warehouse, managed SaaS store) with records, classification, and retention (stores/<id>.yaml). |
| `systems/<system>/topics/<topic>.yaml` | `schemas/topic.schema.json` | An asynchronous event stream or message queue with message contracts (topics/<id>.yaml). |
| `externals/<external>/external.yaml` | `schemas/external.schema.json` | A third-party or out-of-space external system (externals/<id>/external.yaml). |
| `flows/<flow>.yaml` | `schemas/flow.schema.json` |  |

## Key Conventions

- **YAML 1.1 safety:** Use `trigger:` (not `on:`) in `handlers/*.yaml` so PyYAML/YAML 1.1 parsers never coerce `on` into boolean `true`.
- **Explicit scaffold status:** Generated handler stubs set `status: scaffold` and `steps: []`. Replace with `status: traced` (or `verified`) once steps are traced from source code.
- **One effect per step:** A `HandlerStep` may declare at most one effect key (`read`, `write`, `call`, `unresolved_call`, `publish`, `run`, `wait`, `return`).
- **Implicit store inference:** `read: schema:<store>/<record>` and `write: schema:<store>/<record>` automatically infer `from:` / `to:` as `store:<store>` when omitted.
- **Domain discovery & governance:** Use `aka:` aliases, `domains.yaml` `glossary:`, and entity-level `data_classes:` + `retention:` on stores, records, topics, and messages.

## File Schemas

### Workspace / Space Configuration (`space.yaml / workspace.yaml`)

Root configuration (space.yaml or workspace.yaml) defining repos, teams, actors, and organisations.

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `schema_version` | `1` | yes |  |
| `id` | `string` | yes |  |
| `name` | `string` | yes |  |
| `aka` | `string[]` | no | Human aliases, acronyms, and legacy names for search and discovery. |
| `summary` | `string` | no |  |
| `description` | `string` | no |  |
| `private` | `boolean` | no |  |
| `projects` | `string[]` | no |  |
| `repos` | `object` | no |  |
| `teams` | `object[]` | no |  |
| `actors` | `object[]` | no |  |
| `organisations` | `object[]` | no |  |

### Workspace Pointer (`.groundwork.yaml`)

Pointer file (.groundwork.yaml) locating the GroundWork workspace root.

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `schema_version` | `1` | yes |  |
| `id` | `string` | yes |  |
| `name` | `string` | no |  |
| `root` | `string` | yes |  |
| `repo` | `string` | no |  |

### Domains & Glossary (`domains.yaml`)

Business domain hierarchy and shared terminology glossary (domains.yaml).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `schema_version` | `1` | yes |  |
| `domains` | `object[]` | yes |  |
| `glossary` | `object[]` | no | Domain vocabulary mapping human terms and acronyms to canonical GroundWork entities. |

### System (`systems/<system>/system.yaml`)

A logical system grouping components, stores, topics, and code homes (system.yaml).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | yes |  |
| `name` | `string` | yes |  |
| `aka` | `string[]` | no | Human aliases, acronyms, and legacy names for search and discovery. |
| `summary` | `string` | no |  |
| `purpose` | `string` | no |  |
| `domain` | `string` | no | Canonical domain:<slug> reference. |
| `team` | `string` | no | Canonical team:<slug> reference. |
| `mapped` | `boolean` | yes |  |
| `runs_on` | `string[]` | no |  |
| `homes` | `object` | no |  |
| `connections` | `object[]` | no |  |

### Component (`systems/<system>/components/<component>/component.yaml`)

A deployable service, application, or in-process module (component.yaml).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | yes |  |
| `name` | `string` | yes |  |
| `aka` | `string[]` | no | Human aliases, acronyms, and legacy names for search and discovery. |
| `kind` | `service` \| `app` \| `module` | yes |  |
| `form` | `web` \| `mobile` \| `admin` \| `cli` \| `library` \| `runtime` \| `tool` \| `desktop` \| `game` | no |  |
| `tech` | `string` | no |  |
| `home` | `string` | no |  |
| `depth` | `stub` \| `contract-only` \| `module-boundary` \| `full` | no |  |
| `infrastructure` | `boolean` | no |  |
| `supports` | `string` | no | Parent component ID when this repo is a supporting repo (gitops/tests/infra). |
| `role` | `gitops` \| `tests` \| `local-dev` \| `infra` | no |  |
| `group` | `string` | no |  |
| `uses` | `string[]` | no |  |
| `depends_on` | `string[]` | no |  |
| `public_modules` | `object[]` | no |  |
| `invariants` | `string[]` | no |  |
| `summary` | `string` | no |  |
| `does` | `string` | no |  |
| `cites` | `array` | no |  |
| `triage` | `object[]` | no |  |
| `attestations` | `object[]` | no |  |
| `observed_edges` | `object[]` | no |  |

### Contracts (`systems/<system>/components/<component>/contracts.yaml`)

Component entrypoints and contracts: interfaces, subscriptions, jobs, interactions, and schemas (contracts.yaml).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `interfaces` | `object[]` | no |  |
| `subscriptions` | `object[]` | no |  |
| `jobs` | `object[]` | no |  |
| `interactions` | `object[]` | no |  |
| `schemas` | `object[]` | no |  |

### Handlers & Procedures (`systems/<system>/components/<component>/handlers/*.yaml`)

Execution logic tracing what happens when an endpoint, subscription, job, or interaction fires (handlers/*.yaml).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `procedures` | `object[]` | no |  |
| `handlers` | `object[]` | no |  |

### screens.schema.json (`systems/<system>/components/<component>/screens.yaml`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `screens` | `object[]` | yes |  |

### orientation.schema.json (`systems/<system>/components/<component>/orientation.yaml`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `lifecycle` | `string` | no |  |
| `zones` | `object[]` | no |  |
| `start_here` | `object[]` | no |  |
| `traps` | `object[]` | no |  |
| `tasks` | `object[]` | no |  |

### Store (`systems/<system>/stores/<store>.yaml`)

A data store (database, cache, bucket, warehouse, managed SaaS store) with records, classification, and retention (stores/<id>.yaml).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | yes |  |
| `name` | `string` | yes |  |
| `aka` | `string[]` | no | Human aliases, acronyms, and legacy names for search and discovery. |
| `form` | `database` \| `cache` \| `bucket` \| `warehouse` \| `vector` \| `managed` \| `filesystem` \| `memory` \| `archive` | yes |  |
| `tech` | `string` | no |  |
| `owner` | `string` | yes | Canonical component ID (service:/app:/component:) or 'unknown'. |
| `owner_cites` | `array` | no |  |
| `summary` | `string` | no |  |
| `notes` | `string` | no |  |
| `data_classes` | `string[]` | no | Data classification tags (e.g. pii, financial, auth-secret, public). |
| `retention` | `object` | no | Data retention policy and enforcement metadata. |
| `cites` | `array` | no |  |
| `records` | `object[]` | no |  |

### Topic (`systems/<system>/topics/<topic>.yaml`)

An asynchronous event stream or message queue with message contracts (topics/<id>.yaml).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | yes |  |
| `name` | `string` | yes |  |
| `aka` | `string[]` | no | Human aliases, acronyms, and legacy names for search and discovery. |
| `form` | `stream` \| `queue` \| `in-process` | yes |  |
| `tech` | `string` | no |  |
| `owner` | `string` | yes | Canonical component ID (service:/app:/component:) or 'unknown'. |
| `owner_cites` | `array` | no |  |
| `summary` | `string` | no |  |
| `data_classes` | `string[]` | no | Data classification tags (e.g. pii, financial, auth-secret, public). |
| `retention` | `object` | no | Data retention policy and enforcement metadata. |
| `cites` | `array` | no |  |
| `messages` | `object[]` | no |  |

### External System (`externals/<external>/external.yaml`)

A third-party or out-of-space external system (externals/<id>/external.yaml).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | yes |  |
| `name` | `string` | yes |  |
| `aka` | `string[]` | no | Human aliases, acronyms, and legacy names for search and discovery. |
| `organisation` | `string` | no |  |
| `summary` | `string` | yes |  |
| `doc_root` | `string` | no |  |
| `same_as` | `string` | no | Optional canonical internal component ID if this external shadows an internally modeled component. |

### flow.schema.json (`flows/<flow>.yaml`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | yes |  |
| `name` | `string` | yes |  |
| `summary` | `string` | yes |  |
| `actor` | `string` | no |  |
| `steps` | `object[]` | yes |  |
