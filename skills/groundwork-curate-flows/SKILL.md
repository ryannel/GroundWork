---
name: groundwork-curate-flows
description: Author and maintain curated end-to-end user and business journeys under flows/*.yaml anchored to real modeled screens, endpoints, handlers, and messages.
---

# GroundWork Curate Flows

Use this skill to capture high-value end-to-end journeys (e.g., checkout, onboarding, webhook ingestion) in `flows/<slug>.yaml`.

## Workflow

1. **Discover the entry point and downstream path**:
   ```bash
   groundwork map find "<journey keyword>" --workspace <ws> --json
   groundwork map trace <entry-entity-id> --workspace <ws> --json
   ```
   For user-facing flows, also inspect UI screen blueprints via:
   ```bash
   groundwork map context <frontend-component-id> --workspace <ws> --focus ui --json
   ```

2. **Author `flows/<slug>.yaml`**:
   - Give the flow a stable `id: flow:<slug>`, clear plain-English `name`, `summary` (written for a first-time viewer with zero prior codebase context — no raw `prefix:slug` IDs in prose), and `entry` entity ID.
   - List ordered `steps` referencing real modeled entities (`screen:...`, `ep:...`, `handler:...`, `msg:...`, `store:...`) in their structured reference fields so every hop validates against `SpaceIndex`, while keeping each step's `summary` / description in plain English.
   - Call out failure modes, retries, and asynchronous boundaries explicitly in readable language.

3. **Validate integrity**:
   ```bash
   groundwork workspace check <ws>
   groundwork map gaps --workspace <ws> --axis integrity
   ```

## Rules

- Do not duplicate low-level handler internals in `flows/*.yaml`; reference the modeled `handler:` or `ep:` IDs instead.
- Every entity ID referenced in a flow must exist in the workspace model.
