---
name: groundwork-curate-flows
description: Author and maintain curated end-to-end user and business journeys under flows/*.yaml anchored to real modeled screens, endpoints, handlers, and messages.
---

# GroundWork Curate Flows

Use this skill to capture high-value end-to-end journeys (e.g., checkout, onboarding, webhook ingestion) in `flows/<slug>.yaml`.

## Workflow

1. **Discover the entry point and downstream path**:
   ```bash
   groundwork map find <space-dir> "<journey keyword>" --json
   groundwork map trace <space-dir> <entry-entity-id> --json
   ```
   For user-facing flows, also inspect UI screen blueprints via:
   ```bash
   groundwork map context <space-dir> <frontend-component-id> --focus ui --json
   ```

2. **Author `flows/<slug>.yaml`**:
   - Give the flow a stable `id: flow:<slug>`, clear `name`, `summary`, and `entry` entity ID.
   - List ordered `steps` referencing real modeled entities (`screen:...`, `ep:...`, `handler:...`, `msg:...`, `store:...`) so every hop validates against `SpaceIndex`.
   - Call out failure modes, retries, and asynchronous boundaries explicitly.

3. **Validate integrity**:
   ```bash
   groundwork workspace check <space-dir>
   groundwork map gaps <space-dir> --axis integrity
   ```

## Rules

- Do not duplicate low-level handler internals in `flows/*.yaml`; reference the modeled `handler:` or `ep:` IDs instead.
- Every entity ID referenced in a flow must exist in the workspace model.
