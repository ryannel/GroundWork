---
name: groundwork-explore-system
description: Answer architecture, blast-radius, data-flow, and UI questions using GroundWork's SQLite-backed query commands (find, impact, trace, context, gaps) before opening raw source files.
---

# GroundWork Explore System

Use this skill whenever asked "how does X work?", "what breaks if we change Y?", "where is Z stored?", or "which screens call endpoint E?".

## Workflow

1. **Locate relevant entities via FTS5 search** (millisecond lookup, zero raw YAML scanning):
   ```bash
   groundwork map find <space-dir> "<query>" --json
   ```
   Filter by `--kind endpoint|record|handler|screen|screen_blueprint|component|message` when helpful.

2. **Load a token-budgeted context packet**:
   ```bash
   groundwork map context <space-dir> <entity-id> --focus all --budget 3500 --json
   ```
   Use `--focus behavior`, `--focus contracts`, `--focus data`, `--focus ui`, or `--focus gaps` to keep responses tight and high-signal.

3. **Answer blast-radius / dependency questions**:
   ```bash
   groundwork map impact <space-dir> <entity-id> --direction upstream --depth 4 --json
   groundwork map impact <space-dir> <entity-id> --direction downstream --depth 4 --json
   ```

4. **Trace end-to-end execution paths**:
   ```bash
   groundwork map trace <space-dir> <from-entity-id> --to <to-entity-id> --json
   ```
   Or omit `--to` to trace forward from an entry endpoint, screen, or job.

5. **Verify against source code only when needed**:
   - Use the `cite` (`repo:path:line`) returned in the context packet to read the exact lines of code instead of grepping entire repositories.
   - Check `groundwork map gaps <space-dir> --component <component-id>` so you explicitly flag any known unmodeled or stale areas in your answer.

## Rules

- Always start with `map find` / `map context` / `map impact` / `map trace` rather than reading raw YAML files by hand.
- Cite exact entity IDs (`comp:...`, `ep:...`, `store:...`, `handler:...`) and source citations in your final explanation.
- Mention any relevant blocking or freshness gaps if they affect confidence in the answer.
