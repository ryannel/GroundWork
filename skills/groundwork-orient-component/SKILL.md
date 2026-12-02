---
name: groundwork-orient-component
description: Author a high-signal orientation.yaml and improve mechanical does/invariants in component.yaml for a single GroundWork service, app, or module using its deterministic orient brief and targeted source reads.
---

# GroundWork Orient Component

Use this skill to author or refresh `orientation.yaml` and tighten `component.yaml` (`does` and `invariants`) for a single component.

## Workflow

1. **Pull the component's context and orientation brief**:
   ```bash
   groundwork map context <component-id> --workspace <ws> --focus all --budget 4000
   groundwork orient brief <component-id> --workspace <ws>
   ```

2. **Do targeted source reads**:
   - Read the component's entrypoint, configuration/env wiring, core domain module, and 1–2 representative handlers or screens.
   - For UI apps, also inspect `map context <component-id> --workspace <ws> --focus ui` to see scanned `screens.json` blueprints and child components.

3. **Author `orientation.yaml`** under `systems/<sys>/components/<comp>/orientation.yaml`:
   - `responsibilities`: 3–6 crisp bullets stating what this component owns (and explicitly what it does *not* own).
   - `key_concepts`: domain terms, IDs, or state machines an engineer needs to understand first.
   - `reading_order`: ordered list of 3–6 real files with `why` explanations.
   - `gotchas`: non-obvious invariants, coupling, retry/idempotency traps, or environment assumptions.

4. **Refine `component.yaml`**:
   - Tighten `does` to a concrete 1–2 sentence description.
   - Ensure `invariants` captures verifiable runtime/data guarantees rather than generic platitudes.

5. **Validate**:
   ```bash
   groundwork workspace check <ws>
   groundwork map gaps --workspace <ws> --component <component-id> --axis orientation
   ```
