---
name: groundwork-plan
description: Turn a project brief (greenfield or brownfield/hybrid) into a structured GroundWork 4-Pillar Plan (Scope & ADRs, Architecture, Design, Execution, Proof), validate it with plan check, align visually in Plan Studio, and export to GitHub Issues, Orchestrate, or direct execution.
---

# GroundWork Plan & Delivery

Use this skill when designing a new application, game, CLI/SDK, or a major milestone on top of an existing mapped GroundWork Space.

## Workflow

1. **Scaffold the 4-pillar plan**:
   ```bash
   groundwork plan init <slug> --workspace <ws> --template simple|distributed|game|cli
   ```
   Choose the template matching the solution shape (`simple` for 1 FE + 1 BE, `distributed` for multi-repo/multi-FE, `game` for game engine/native visual apps, `cli` for non-UI CLI/SDK/MCP platforms).

2. **Author `plan.yaml` (Lean Scope, Mini-ADRs & Assumptions)**:
   - Fill `problem.outcomes` (3–7 concrete deliverables), `problem.non_goals`, and `problem.must_not_change` (invariants builders must preserve).
   - Record **3–8 one-way / cross-cutting `decisions`** with `choice`, `rejected` (alternatives ruled out and why), and `affects` (canonical entity IDs).
   - List open agent guesses in `assumptions[]` and human-only access/hardware gates in `questions[]` using `blocks_milestone` so local Wave 0/1 work is never blocked by prod credentials.

3. **Author the 4 Pillars**:
   - **1. Architecture (`architecture/`):** Place net-new systems, components, stores, topics, externals, domains/glossary, and flows under `architecture/additions/`. Use surgical ops (`add`, `modify`, `remove`, `insert_step`, `wrap_step`) in `architecture/changes.yaml` for edits to existing entities, and link additions via `adds:`. Tag sensitive fields with `sensitivity: secret` / `audience:` so security boundaries are checked statically.
   - **2. Design (`design/`):** For greenfield UI, lock W3C DTCG tokens (`design-system/tokens.json` or `tokens_patch`) + anti-slop `direction.yaml`, optionally compare `explorations[]`, and build token-driven multi-screen HTML prototypes with states (`default`, `loading`, `error`, `empty`) and X-Ray `bindings`. For brownfield UI, attach optional `baseline` screenshots or region-scoped prototypes. For games/native, use `artifacts[]` (images, lookdev sheets, shader/audio refs). For CLI/SDK/MCP, keep `design.applicable: false`.
   - **3. Execution (`execution/execution.yaml`):** Decompose into DAG waves (Wave 0 shared contracts → Wave 1 disjoint parallel tracks with `owns:` → Wave 2 integration/proof → Wave 3 rollout). Mark human-gated tasks with `needs: [access | human_feedback | hardware]`.
   - **4. Proof (`proof/proof.yaml`):** Map every change and requirement to `check` (automated command), `inspect` (visual/UX review), or `ask` (architectural audit) tests, including `budgets` for latency or frame-time targets.

4. **Validate & Align Visually**:
   ```bash
   groundwork plan check <plan-id> --workspace <ws> --gate draft
   groundwork serve
   ```
   Review Before/After System Map, ER diagram, prototypes, Program Board, ADRs, and Proof matrix in Plan Studio. Address pinned `reviews/*.yaml` notes until `groundwork plan check <plan-id> --workspace <ws> --gate ready` passes with named human sign-offs.

5. **Deliver & Reconcile**:
   - **GitHub Issues / Projects:** `groundwork plan export <plan-id> --format github --workspace <ws>` (add `--apply` to create issues via `gh`).
   - **Orchestrate:** `groundwork plan export <plan-id> --format orchestrate --out <dir> --workspace <ws>`.
   - **Direct Execution:** `groundwork plan next <plan-id> --workspace <ws>` and `groundwork design brief <plan-id> --workspace <ws>`.
   - **Close the loop:** After building, run `groundwork workspace refresh <ws>` and `groundwork plan land <plan-id> --workspace <ws>`.

## Rules

- Keep `plan.yaml` lean — never duplicate System Map details in prose, and never write ADRs for reversible local implementation details.
- Never silently drop security boundaries or human prerequisites; model them explicitly via `sensitivity`/`audience` and `needs`/`blocks_milestone`.
