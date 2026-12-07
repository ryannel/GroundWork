---
name: groundwork-plan
description: Turn a product or engineering brief (greenfield or brownfield) into a structured GroundWork v2 Initiative & Capability spec (Brief, Walkthroughs, Consumer Experience, Systems & Data, Delivery & Rollout, Proof), validate it with capability check, align visually in Capabilities Studio, and deliver cleanly.
---

# GroundWork Initiatives & Capabilities (v2)

> **Routing:** Use `groundwork-plan` for **brand-new Capabilities** (`capability init`) or initial greenfield shaping. To **revise, amend, rebase, accept, reject, or address review feedback on an existing Capability**, use `groundwork-amend-capability` instead.

Use this skill as the **primary planning workflow** whenever designing a new feature, product milestone, or architectural change on top of a GroundWork Space. (Legacy `plans/` v1 commands remain supported for older workspaces, but all new work should use **Initiatives & Capabilities v2**.)

## Workflow

1. **Scaffold the v2 Capability** (pre-populates `brief.system_context` from the Space's systems and components):
   ```bash
   groundwork capability init <slug> --title "<Human Title>" --disposition build --workspace <ws> [--project <id>] [--initiative <initiative-id>]
   ```
   Choose `--disposition build` (default, scaffolds full Tabs `1–6`), or `manual` / `buy` / `defer` (scaffolds lean `capability.yaml` + `walkthroughs.yaml` with `rationale` and `revisit_when`).
   When multiple capabilities belong to a shared product goal, group them under `initiatives/<slug>/initiative.yaml` (`0. Initiative` overview tab).

2. **Author the 6 Capability Tabs for a First-Time Viewer**:
   - **Tab `1. Brief` (`capability.yaml`):**
     - `brief.system_context`: 1–3 plain-English sentences explaining what the existing system/product does today for a reader with **zero prior context**.
     - `brief.problem`, `brief.context`, `brief.outcomes[]`, `brief.in_scope[]`, `brief.non_goals[]`, `brief.must_not_change[]`, `brief.invariants[]`.
     - Record **3–8 one-way or cross-cutting `decisions[]`** (`choice`, `rationale`, `rejected[]`, `affects[]`) and open human blockers in `questions[]` (`blocks_changes[]`).
   - **Tab `2. Walkthroughs` (`walkthroughs.yaml`):**
     - Walk through the main happy path and key failure/edge-case journeys step-by-step.
     - **Prefix every human actor with `actor:`** (e.g. `actor:shopper`, `actor:signer`) and use canonical modeled IDs (`screen:`, `service:`, `app:`, `store:`, `cache:`, `topic:`, `external:`) for `from` / `to` so human actors are never rendered as `+ Added` services.
   - **Tab `3. Consumer Experience` (`design/design.yaml`):**
     - Describe what end users or API consumers see before and after (`journey_summary`, `screens[]`, `interfaces[]`, `developer_experience`).
   - **Tab `4. Systems & Data` (`system/topology.yaml` + `system/data.yaml`):**
     - `topology.yaml`: List every touched or added component with a plain-English `role_summary` (what it does today) and `summary` (what changes and why), plus numbered `work_items[]` (`api_changes[]`, `data_changes[]`, `event_changes[]`, `logic_changes[]`). Every `added` or `modified` component, API change, and data change **must** have a plain-English `summary`.
     - `data.yaml`: Define `domain_concepts[]` (use branching `lifecycle.transitions` when terminal states diverge — never linear chains that imply `DELIVERED → DEAD_LETTER`), `at_rest[]` (with plain-English `summary` and `schema_changes`), `caches_and_ephemeral[]`, and `in_motion[]` (with plain-English `summary`, `audience[]`, and explicit `omits[]` for secret/private fields).
   - **Tab `5. Delivery & Rollout` (`delivery/delivery.yaml`):**
     - Organize `changes[]` into dependency waves (`wave: 0, 1, 2...`) and `milestones[]`, with accurate `migration.kind` (`none` for stateless API/event changes — only use `expand` for actual schema migrations), `rollout` flags/rollback plans, and `production_rollout[]` steps.
   - **Tab `6. Proof` (`proof/proof.yaml`):**
     - Map every touched service to `service_tests[]`, every cross-service seam to `contract_tests[]`, and every walkthrough to `end_to_end_tests[]` using clear `given` / `when` / `then` behavior statements and `slos[]`.

3. **Validate & Align Visually**:
   ```bash
   groundwork capability check <slug> --workspace <ws> [--project <id>]
   groundwork capability next <slug> --workspace <ws> [--project <id>]
   groundwork serve
   ```
   Resolve **all** errors (schema violations, projection secret leaks, broken DAG/test refs) **and** plain-English accessibility warnings (`yaml_comment_truncation`, `raw_id_in_prose`, `missing_change_summary`, `unknown_walkthrough_participant`).

## First-Time-Viewer Plain-English Checklist (Mandatory)

Before finishing any Initiative or Capability, verify every item below:

- [ ] **Zero-context intro:** `initiative.yaml` and `capability.yaml` (`brief.system_context`) explain what the system/product does today before describing what is changing.
- [ ] **Service role before change:** Every component in `topology.yaml` explains what the service does today (`role_summary`) and what changes (`summary`) in plain English.
- [ ] **No raw `prefix:slug` IDs in prose:** Never write `service:payment`, `store:openfga-db`, `topic:orders`, `endpoint:...`, `concept:...`, `table:...`, or `rule:...` inside `title`, `summary`, `problem`, `context`, `outcomes`, `given`, `when`, or `then`. Use human names (*Payment Service*, *OpenFGA Database*, *Orders Stream*) in prose and reserve canonical IDs for structured reference fields (`target`, `from`, `to`, `store`, `affects`).
- [ ] **No raw SQL dumps or internal jargon:** Summarize business rules and data changes in plain English instead of pasting `SELECT ... FOR UPDATE` SQL or unexplained acronyms.
- [ ] **Quote YAML strings containing `#`:** Always quote strings containing `#1`, `#2`, `Step #1`, `Recipient #2`, etc. (e.g. `"Recipient #1 has already signed"`), or YAML will silently truncate them as comments!
- [ ] **Prefix human actors with `actor:`:** Never use bare words like `Customer` or `Admin` in `walkthroughs.yaml` `from` / `to`.
