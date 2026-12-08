---
name: groundwork-refresh-sync
description: Refreshes GroundWork evidence and synchronises reviewed model data. Use when source or scanner changes require a rescan, citations have moved, or a repeated sync produces unexpected additions.
---

# Refresh and sync GroundWork

Run `groundwork workspace refresh <ws>`. For a single repository use `--repo <key>`. Use `--force` when testing extractor changes against unchanged source commits.

**Archived repositories:** `workspace refresh` and `scan` skip/refuse repositories that are archived on GitHub (`status: "archived"`). Archived repos are not live — if refresh flags any repo as `archived`, remove it from `workspace.yaml`, delete its `evidence/<repo-key>/`, and remove its components/stores from the service map.

Inspect `groundwork workspace check <ws> --json` and its `scanner_findings_by_code`. Investigate failures with `groundwork map gaps --workspace <ws> --axis scanner`. A missing inventory, unreadable artifact or mixed scan generation makes the affected coverage unknown. Regenerate the evidence before using it to update the model.

Preview additions with `groundwork sync --all --workspace <ws> --json`. For each proposed trigger, check its extractor, file, source span when available, and reason. A server registration establishes an inbound route. A copied client specification, fixture, router fragment or configured base URL alone cannot establish one. Check the mount chain for the deployed path and any activation conditions.

When updating model data, apply the reviewed scope with `groundwork sync --all --workspace <ws> --write --json` or substitute the component ID for `--all`. Repeat the preview against the same evidence. It should propose zero additions. For a convergence regression, repeat the write and compare the model files, including reviewed steps and shared procedures.

For citation drift, inspect `groundwork map gaps --workspace <ws> --axis freshness`. Preview moved anchors with `groundwork cites reanchor --workspace <ws> --dry-run` and apply verified moves by omitting `--dry-run`. Read changed source before revising a claim. Finish with `groundwork workspace check <ws>` and report remaining blocking findings separately from the sync result.
