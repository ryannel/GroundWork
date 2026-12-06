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

4. **Refine `component.yaml` & owned stores/topics (Plain-English Standard)**:
   - Write `does` as a concrete 1–2 sentence **plain-English** summary understandable by a non-author seeing this service for the first time. Never copy SPDX/Copyright license headers, mechanical crate templates (`Rust crate (...) — N engine deps`), or raw `prefix:slug` IDs into `does` or `orientation.yaml`.
   - Ensure `invariants` captures verifiable runtime/data guarantees in plain English rather than generic platitudes or raw SQL dumps.
   - If the component owns `stores/*.yaml` or `topics/*.yaml`, ensure `store.notes` and `topic.messages[].summary` (plus human `name`) explain what data/events flow through them in plain English.

5. **Validate**:
   ```bash
   groundwork workspace check <ws>
   groundwork map gaps --workspace <ws> --component <component-id> --axis orientation
   ```
