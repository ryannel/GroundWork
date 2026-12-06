---
name: groundwork-map-close-gaps
description: Investigates and closes GroundWork model gaps using cited source evidence. Use when a workspace fails completeness checks, a service shows no API connections, or scanner warnings suggest missing or misleading data.
---

# Investigate GroundWork gaps

Read `by_layer` in `groundwork workspace check <ws> --json` for total and blocking counts. Filter `groundwork map gaps --workspace <ws>` with `--layer scanner_error` for failed or contradictory scans, `--layer warning` for findings to investigate, or `--layer semantic` for source-backed modelling. Routine workspace tasks appear under `maintenance`. Use `groundwork map gaps --workspace <ws> --blocking --json` for completion gates. Include `--axis scanner` without `--blocking` to see advisories. Narrow a model investigation with `--component <component-id>`.

| Finding | Evidence to inspect |
| --- | --- |
| Missing artifact, mixed generation or skipped source | Check the repository pin, named artifact and source scope. Refresh the affected repo before interpreting the absence of routes. |
| No observed callers | The service exposes a route. Check incoming calls across the workspace, including gateways and external consumers. Its own outbound calls cannot establish who uses it. |
| No observed API connections | Verify the component’s code home and startup. Look for an HTTP host, an invoked client, a scheduled job or a message consumer. A worker can legitimately have no HTTP API. |
| Only dynamic calls or unresolved channel names | Follow the receiver or configuration expression from its cited location. Keep the destination open when deployment settings or runtime data determine it. |
| Endpoint cites a router mount | Follow the mount to a terminal handler, check prefixes and guards, then review references to the existing endpoint before changing its ID. |
| Partial syntax-tree coverage | Inspect the listed files for unsupported syntax or parser recovery. Check affected traces directly against source. |

Use each gap’s `blocking`, `tier` and `remediation` fields. For a blocking scanner error, correct the extraction or scan input and regenerate evidence. For an incomplete model, add the source-proven contract, screen, store or handler step in the workspace YAML. A scaffold marks work still to investigate. A generic save or collection operation needs a resolved receiver and entity mapping before it can establish a typed store effect.

For a structural red flag, trace the missing relationship. When the source confirms an intentional exception, record a cited `verified_exception` attestation and identify the target for table or screen findings. For triaged surfaces, use a canonical surface key, an applicable disposition (`operational`, `dead_code`, `test_only` or `deferred`) and a reason.

When closing model gaps, always write plain-English prose for first-time viewers: replace mechanical `component.does` templates or license-header scrapes with real 1–2 sentence domain descriptions, add clear `store.notes` and human `name` + `summary` on `topic.messages[]`, and never leak raw `prefix:slug` IDs into human-facing summaries.

Rerun the workspace check after edits. Report which findings cleared, which remain blocking, and where the evidence runs out. Generate evidence and the SQLite index through GroundWork.
