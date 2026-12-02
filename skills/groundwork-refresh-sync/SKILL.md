---
name: groundwork-refresh-sync
description: Refresh scanned repository evidence after code changes, detect stale citations or drifted surfaces, reanchor moved citations, and sync the SQLite index.
---

# GroundWork Refresh & Sync

Use this skill after code changes in one or more mapped repositories to bring GroundWork evidence, citations, and `.groundwork/index.db` back into sync.

## Workflow

1. **Refresh repository evidence**:
   ```bash
   groundwork scan <space-dir>
   ```
   Re-scans each configured repository, regenerating `evidence/<repo>/inventory.json`, `cite-anchors.json`, and `screens.json`, and checks citation anchor freshness.

2. **Inspect freshness & drift gaps**:
   ```bash
   groundwork map gaps <space-dir> --axis freshness --json
   groundwork map gaps <space-dir> --axis coverage --json
   ```

3. **Auto-reanchor moved citations** (line-number shifts where the symbol/code hash still matches):
   ```bash
   groundwork cites reanchor <space-dir> --dry-run
   groundwork cites reanchor <space-dir>
   ```
   This preserves YAML comments and formatting while updating moved line ranges.

4. **Verify and report remaining drift**:
   ```bash
   groundwork workspace check <space-dir>
   groundwork map gaps <space-dir> --blocking
   ```
   If new routes, tables, topics, screens, or broken citations remain, hand off to `groundwork-map-close-gaps`.

## Rules

- Never silently delete citations whose code changed; inspect the new code and update the model accurately.
- Always run `--dry-run` before writing reanchored citations when reviewing large refactors.
