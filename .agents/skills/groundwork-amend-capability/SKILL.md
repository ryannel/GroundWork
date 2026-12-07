---
name: groundwork-amend-capability
description: Amend, revise, propose a new Revision, address review feedback, rebase, accept, or reject an existing GroundWork Capability. Use whenever modifying an existing Capability spec rather than creating a brand-new one (use groundwork-plan for new Capabilities).
---

# GroundWork Capability Revisions & Amendments

Use this skill for all lifecycle work on an **existing** GroundWork Capability. For brand-new Capabilities (`capability init`), use `groundwork-plan`.

**Domain language (`GLOSSARY.md`):** Never call a spec modification a "change". Use **Revision** for a proposed or historical snapshot (`in_review`, `accepted`, `superseded`, `rejected`) and **Amendment** for an accepted Revision promoted to the baseline. Reserve **Change** strictly for deployable software units in `delivery/delivery.yaml`.

---

## 4-Job Playbook

### Job A — Propose a New Revision (PR 1, publishes to `in_review`)

1. **Inspect existing Revisions:** `groundwork capability revisions <cap> --workspace <ws> [--project <id>]`
2. **Branch inside the workspace repo** (`workspaces/<ws>/`, **not** the GroundWork engine repo).
3. **Scaffold the Revision snapshot:**
   ```bash
   groundwork capability propose <cap> <rev-slug> --summary "<why>" [--issue <num|url>] --workspace <ws> [--project <id>]
   ```
4. **Edit ONLY files under `capabilities/<cap>/revisions/<rev-slug>/`** — never touch the accepted root files.
5. **Propagate cross-tab ripples** across the snapshot:
   - `system/data.yaml`: update `domain_concepts[]`, `at_rest[]`, and every affected `in_motion[]` projection (verify `omits[]` keeps secrets/PII out of public payloads).
   - `system/topology.yaml`: update `components[]` summaries and `work_items[]` (`api_changes`, `data_changes`, `event_changes`, `logic_changes`).
   - `walkthroughs.yaml`: update affected steps and branching outcomes.
   - `delivery/delivery.yaml`: update deployable `changes[]`, waves, and `migration.kind` (`none` for stateless updates; `expand` only for actual schema migrations).
   - `proof/proof.yaml`: update `service_tests[]`, `contract_tests[]`, `end_to_end_tests[]`, and `slos[]`.
6. **Apply the Plain-English Checklist:**
   - Quote YAML strings containing `#` (e.g. `"Step #1"`, `"Recipient #2"`) so YAML does not truncate them as comments.
   - Prefix human actors in `walkthroughs.yaml` `from` / `to` with `actor:` (e.g. `actor:shopper`).
   - Keep raw `prefix:slug` IDs (`service:`, `store:`, `topic:`, `endpoint:`, `concept:`) out of prose; use human names in prose and canonical IDs only in structured ref fields.
   - Write plain-English `summary` fields on every added or modified component, API, and data item.
7. **Validate and diff for PR 1:**
   ```bash
   groundwork capability check <cap> --rev <rev-slug> --workspace <ws> [--project <id>]
   groundwork capability diff <cap> --rev <rev-slug> --format markdown --workspace <ws> [--project <id>]
   ```
   Paste the markdown diff into the PR 1 body and link the GitHub Issue with **`Refs #<issue>`** (never `Closes` on PR 1). Merging PR 1 publishes the Revision as `in_review` in the UI while the default view stays on the accepted baseline.

### Job B — Iterate on an Existing `in_review` Revision

1. Branch from latest `main` in `workspaces/<ws>/` and edit the existing `capabilities/<cap>/revisions/<rev-slug>/` in place — **never re-run `propose`**.
2. If another Revision was accepted in the meantime (base is stale), rebase first:
   ```bash
   groundwork capability rebase <cap> <rev-slug> --workspace <ws> [--project <id>]
   ```
3. Re-run `groundwork capability check <cap> --rev <rev-slug>` and `groundwork capability diff <cap> --rev <rev-slug> --format markdown`, then open or update the PR with **`Refs #<issue>`**.

### Job C — Accept or Reject a Revision (PR 2)

1. Branch from latest `main` in `workspaces/<ws>/`; if the Revision's base is stale, run `groundwork capability rebase <cap> <rev-slug>` first.
2. Record the decision:
   - **Accept** (archives old root as `superseded` and promotes the Revision to the accepted baseline as an **Amendment**):
     ```bash
     groundwork capability accept <cap> <rev-slug> [--note "<rationale>"] --workspace <ws> [--project <id>]
     ```
   - **Reject** (marks `rejected` with rationale and keeps the snapshot in history):
     ```bash
     groundwork capability reject <cap> <rev-slug> --note "<rationale>" --workspace <ws> [--project <id>]
     ```
3. Validate the full workspace (`groundwork workspace check <ws>`) and open PR 2 with **`Closes #<issue>`**.

### Job D — 1-PR Fast-Track

For small, pre-aligned Amendments that do not need a hosted `in_review` preview, run the full cycle on a single branch in `workspaces/<ws>/` (preserving full `superseded` history):

```bash
groundwork capability propose <cap> <rev-slug> --summary "<why>" [--issue <num|url>] --workspace <ws> [--project <id>]
# edit files under capabilities/<cap>/revisions/<rev-slug>/
groundwork capability check <cap> --rev <rev-slug> --workspace <ws> [--project <id>]
groundwork capability accept <cap> <rev-slug> [--note "<rationale>"] --workspace <ws> [--project <id>]
groundwork workspace check <ws>
```

---

## Mandatory Guardrails

- [ ] **Workspace repo only:** Always branch and commit inside `workspaces/<ws>/`, never inside the GroundWork engine repository.
- [ ] **Never edit root during a proposal:** All proposal edits stay strictly inside `capabilities/<cap>/revisions/<rev-slug>/`.
- [ ] **Never use `Closes #N` on PR 1:** Use `Refs #N` on PR 1 (`in_review`) and reserve `Closes #N` for PR 2 (`accept`/`reject`) or a 1-PR fast-track.
- [ ] **Never hand-edit archives:** Treat `superseded` and `rejected` Revision directories as immutable history.
- [ ] **Always validate:** Run `groundwork capability check <cap> --rev <rev-slug>` before PR 1 and `groundwork workspace check <ws>` before PR 2.
