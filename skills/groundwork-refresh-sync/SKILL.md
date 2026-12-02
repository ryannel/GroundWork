---
name: groundwork-refresh-sync
description: Refresh scanned repository evidence after code changes, detect stale citations or drifted surfaces, reanchor moved citations, and sync the SQLite index.
---

# GroundWork Refresh & Sync

Use this skill after code changes in one or more mapped repositories to bring GroundWork evidence, citations, and `.groundwork/index.db` back into sync.

## Workflow

1. **Refresh repository evidence**:
   ```bash
   groundwork workspace refresh <ws>
   ```
   Or scan a single repository directly:
   ```bash
   groundwork scan <repo-path> --out <space-dir>/evidence/<repo-key>
   ```
   Re-scans configured repositories, regenerating `evidence/<repo>/{repository.json,inventory.json,cite-anchors.json,structure.json,call-graph.json}` and checking citation anchor freshness.

2. **Inspect freshness & drift gaps**:
   ```bash
   groundwork map gaps --workspace <ws> --axis freshness --json
   groundwork map gaps --workspace <ws> --axis coverage --json
   ```

3. **Auto-reanchor moved citations** (line-number shifts where the symbol/code hash still matches):
   ```bash
   groundwork cites reanchor --workspace <ws> --dry-run
   groundwork cites reanchor --workspace <ws>
   ```
   This preserves YAML comments and formatting while updating moved line ranges.

4. **Verify and report remaining drift**:
   ```bash
   groundwork workspace check <ws>
   groundwork map gaps --workspace <ws> --blocking
   ```
   If new routes, tables, topics, screens, or broken citations remain, hand off to `groundwork-map-close-gaps`.

## Rules

- Never silently delete citations whose code changed; inspect the new code and update the model accurately.
- Always run `--dry-run` before writing reanchored citations when reviewing large refactors.
