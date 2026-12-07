# GroundWork Glossary

Shared ubiquitous language for GroundWork's workspace, mapping, initiative, capability, and delivery model.

---

### Space

An isolated architectural world (either a single-organisation workspace root or one project inside a multi-project workspace) holding its own repositories, **System Map**, **Domain Concepts**, **Journeys**, **Design System**, **Capabilities**, and optional **Initiatives**.

- **Not:**
  - **Workspace**: a workspace is the Git repository container on disk; a single-space workspace has one Space, while a multi-project workspace holds several isolated Spaces.
- **Source:** GroundWork `docs/architecture.md`.

### Initiative

An optional cohesive collection of **Capabilities** pursuing a shared multi-part outcome across channels or domains — summing up their combined value, cross-capability **Journeys**, dependencies, and status whether each Capability is built in software, run manually, bought, or deferred.

- **Not:**
  - **Capability**: a Capability is a single unit of outcome (which can stand alone without an Initiative); an Initiative groups several Capabilities into one whole.
  - **Space**: a Space is permanent (the organisation or product); an Initiative unites the Capabilities needed for a specific strategic outcome.
- **Avoid:**
  - programme / program: heavier corporate connotations and UK/US spelling split.
  - epic: overloaded in Jira/Scrum and assumes everything inside it is a software backlog item.
- **Source:** Modern product & engineering planning (Linear *Initiatives*).

### Capability

The universal unit of change and outcome in a **Space** — either standalone (the common case) or one part of an **Initiative**. Every Capability starts with a **Brief** (problem, value/volume context, and chosen approach: `build`, `manual` ops process, `buy/configure`, or `defer` + revisit trigger) and **Walkthroughs**; when `build` is chosen, it unfolds into **Consumer Design**, **System & Data**, **Delivery Plan**, and **Proof**.

- **Not:**
  - **Initiative**: an Initiative is a collection of Capabilities summed up as a cohesive whole.
  - **Delivery Plan**: the Delivery Plan is specifically the execution/rollout schedule (milestones, deployable **Changes**, feature flags) *inside* a `build` Capability — not the whole Capability itself.
- **Avoid:**
  - standalone plan: calling the whole specification a "plan" obscured that a standalone item and a part of an Initiative are the exact same concept, and misused "plan" for things that are really designs, data models, or manual processes.
- **Source:** Capability-Based Planning (Business Architecture) & DDD Strategic Design.

### Journey

An end-to-end goal an **Actor** (customer, store associate, operator, Game Master) accomplishes across touchpoints and channels over time, independent of internal service boundaries.

- **Not:**
  - **Flow**: a Flow traces technical execution across internal services, stores, and topics; a Journey describes the actor's experience across one or more Flows and Capabilities.
  - **Walkthrough**: a Walkthrough teaches a Capability's scenario across both Consumer Design and System layers; a Journey is a lasting actor experience in the Space or Initiative.
- **Source:** Service Design & Jeff Patton, *User Story Mapping*.
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Flow

A traced technical path of calls, handler steps, store reads/writes, and async messages across **Components** in the **System Map**.

- **Not:**
  - **Journey**: a Journey is actor-centric across touchpoints; a Flow is component-centric across system boundaries.
  - **Walkthrough**: a Walkthrough is a curated teaching story inside a Capability uniting UI/API/manual actions with underlying Flows, data, and rules.
- **Source:** GroundWork `flows/*.yaml`.

### Delivery Plan

The execution and safe-rollout schedule inside a `build` **Capability**: milestones, dependency-ordered deployable **Changes**, repository ownership, **Rollout Strategy** (`expand → migrate → contract`, feature flags), and progress tracking.

- **Not:**
  - **Capability**: the Capability is the whole unit (Brief, Walkthroughs, Design, System & Data, Delivery Plan, Proof); Delivery Plan is strictly *how we sequence and ship the build*.
- **Avoid:**
  - bare "plan" for the whole Capability: calling the entire specification a "plan" confuses the execution schedule with the domain/data design and excludes non-build (manual/deferred) Capabilities.
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Brief

The opening framing of a **Capability**: the problem, value/volume context, chosen disposition (`build` | `manual` | `buy` | `defer`), target outcomes, explicit non-goals, must-not-change invariants, architectural decisions (ADRs), open questions, and risks.

- **Avoid:**
  - overview: vague, and previously overloaded to mix executive problem framing with gate checklists and dashboards.
- **Source:** Product Brief / Google Design Doc & Basecamp *Shape Up* pitch framing.
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Walkthrough

A curated, human-first narrative that teaches one scenario of a **Capability** end to end — stepping synchronously through what the user, operator, or API caller sees and triggers (**Consumer Design** or manual step), how **Components** communicate and branch (**System** + **Business Rules**), what data changes, and which **Proof** verifies it.

- **Not:**
  - **Pillar**: Walkthrough is not a separate data silo; it is the synthesis lens that weaves the Capability's layers together so humans can understand it.
  - **Flow**: a Flow only shows backend component-to-component movement; a Walkthrough unites screen/API/manual states, key data fields, branching rules, and system steps in one story.
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Consumer Design

The outside-in specification of how humans or external callers interact with a **Capability**: pluggable UI visuals (scanned AST wireframes, annotated screenshots, Figma exports, interactive HTML mockups, or real-app captures when runnable) bound to regions and states for human-facing apps, **and/or** API/CLI/SDK/MCP request-response shapes and error ergonomics for headless callers (`mode: ui | interface | mixed`; omitted only for purely internal changes).

- **Not:**
  - **Surface**: in GroundWork's scanner, `Surface` (`SurfaceKey`) already means a low-level scanned code facet (`route`, `table`, `topic`, `screen`, `outbound`).
  - **System**: System covers internal component topology, persistence, async messaging, and handler internals behind the consumer boundary.
- **Source:** UX Design + API-First Design (Stripe API Review / Google AIP).
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Domain Concept

A named noun in a **Space**'s ubiquitous language (e.g. `Order`, `Shipment Group`, `Episode`, `NPC`) defining its plain-English meaning, identity, cardinality to other concepts, lifecycle states, field sensitivity (`pii`, `secret`), and authoritative owning component — before physical database columns or wire formats.

- **Not:**
  - **Record (Table)** or **DTO**: a single Domain Concept (`NPC`) may be stored across physical tables (`npcs`), cached in memory, and carried in several API/WebSocket **Projections**; modeling the concept once keeps names and meanings aligned across all of them.
- **Source:** Eric Evans, *Domain-Driven Design* (Entities & Value Objects in the Domain Model).
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Projection

A shaped view of one or more **Domain Concepts** for a specific consumer, cache, or message in motion — declaring which attributes are picked, derived, or explicitly omitted (for example, `PresentableEpisode` projecting `NPC` while stripping `gm_secret_notes`) so payloads don't repeat field definitions from scratch and security boundaries are checkable.

- **Source:** Relational Algebra, GraphQL/API Design & CQRS Read Models.
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Business Rule

Explicit conditional, branching, or state-transition logic (`if / then / else`, conflict fallbacks, domain invariants, validation policies) modeled inside a **Capability** and its **Handlers** so system design captures critical behaviour rather than only static box-and-arrow topology.

- **Not:**
  - **ADR (Architectural Decision)**: an ADR records why the team chose one technical design over rejected alternatives; a Business Rule is runtime domain logic executed by the software itself.
- **Avoid:**
  - implementation detail: burying domain branching rules in prose hides edge cases from Walkthroughs and Proof tests.
- **Source:** Domain-Driven Design (Policies / Specifications) & Specification by Example.
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Revision

An immutable proposed or historical snapshot of a **Capability** stored under `capabilities/<slug>/revisions/<rev>/`, carrying its lifecycle status (`in_review`, `accepted`, `superseded`, `rejected`), `base_rev`, summary, author, and optional linked GitHub Issue so reviewers can walk through all 6 tabs and inspect a semantic diff before any **Amendment** updates the accepted baseline.

- **Not:**
  - **Amendment**: a Revision is a proposed or archived snapshot of the Capability; an Amendment is an accepted Revision once promoted to the baseline.
  - **Change**: a Revision snapshots the Capability specification; a Change is an independently deployable unit of software in the Delivery Plan.
- **Avoid:**
  - change (for spec modifications): calling a spec edit a "change" collides with deployable **Changes** in `delivery/delivery.yaml`.
- **Source:** GroundWork Capability Revisions (`capabilities/<slug>/revisions/<rev>/`) & Oxide Computer RFDs.
- **Proposed:** by the agent, 2026-12-07. Not yet agreed by the user.

### Amendment

An accepted **Revision** promoted to a **Capability**'s baseline (typically discussed via a linked GitHub Issue and reviewed through a semantic diff), archiving the prior baseline as `superseded` and highlighting exactly which Walkthroughs, Decisions, Data Schemas, or deployable **Changes** shifted since a reader last reviewed or signed off.

- **Not:**
  - **Revision**: a Revision is a proposed (`in_review`) or historical (`accepted`, `superseded`, `rejected`) snapshot; an Amendment is the accepted Revision promoted to the Capability baseline.
  - **Change**: an Amendment updates the Capability specification; a Change is a deployable unit of software shipped to production.
- **Avoid:**
  - stage gate reset: Capabilities evolve continuously while work is underway; Amendments show a scoped semantic delta to re-read rather than forcing the whole Capability back to square one.
  - change (for spec modifications): use **Revision** or **Amendment** instead so **Change** stays unambiguous.
- **Source:** Oxide Computer RFDs / IETF RFC revision tracking.
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Change

One independently buildable, safely deployable piece of work targeting a single service, app, or shared package in a **Capability**'s **Delivery Plan** — ordered via `depends_on`, scoped by owned paths, paired with a **Rollout Strategy** (`expand`, `migrate`, `contract`, or feature flag), and verified at its boundary by **Service Tests** and **Contract Tests**.

- **Not:**
  - **Capability**: a Capability spans the whole user/business outcome and ships as an ordered graph of one or more deployable Changes connected into working chains.
  - **Amendment**: an Amendment revises the Capability specification itself; a Change is a deployable unit of software shipped to production.
- **Avoid:**
  - work item / task: Jira/backlog words that do not imply a bounded, independently deployable unit in one service.
- **Source:** Google SRE Production Change Management & Martin Fowler (*Parallel Change*).

### Rollout Strategy

The production safety pattern attached to a **Capability** or **Change** — such as **Parallel Change** (`expand` → `migrate` → `contract`), **Feature Flag** gating, dark launch, or backwards-compatibility invariants — ensuring each Change deploys safely without breaking live traffic.

- **Source:** Martin Fowler (*Parallel Change* / *Expand-Contract*) & Jez Humble, *Continuous Delivery*.
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Service Test

An integrated boundary test attached to a single deployable **Change** that exercises one service's real entrypoint (HTTP, WebSocket, or message consumer) against its real local store/cache with external neighbours stubbed — proving the service does what it should without coupling to internal implementation details.

- **Not:**
  - **Unit test**: low-level unit tests are left to builders inside the codebase and never tracked in a Capability, where mocked unit tests create clutter and false security.
  - **Contract Test**: a Service Test stubs neighbours; a Contract Test proves the seam between two neighbours matches reality.
- **Source:** Spotify *Testing Honeycomb* & Martin Fowler (*Microservice Testing*).

### Contract Test

A boundary verification attached to the seam (`X → Y`) between two communicating components, proving that what caller/publisher `X` sends or expects matches what provider/consumer `Y` actually accepts or emits (payload schemas, status codes, event envelopes, idempotency).

- **Not:**
  - **Service Test**: tests one service in isolation; a Contract Test verifies the bridge between two services so stubs cannot drift.
  - **End-to-End Test**: exercises the entire assembled chain rather than a single pair's wire contract.
- **Source:** Consumer-Driven Contracts (Pact) & Spotify *Testing Honeycomb*.

### End-to-End Test

A full-chain verification anchored to a **Walkthrough**, driving the real UI or outer API entrypoint across all connected services to prove the integrated chain works together (`check` automated run/benchmark, `inspect` visual UX review, or `ask` live trial).

- **Not:**
  - **Service Test** or **Contract Test**: those verify individual deployable Changes and pairwise seams before the full chain is connected.
- **Source:** Spotify *Testing Honeycomb*.

### Delivery Harness

An external execution system (such as Orchestrate, coding agent loops, GitHub Issues/Actions, or release pipelines) that pulls ready **Changes** and constraints from GroundWork and reports build status, PR commits, and **Proof** evidence back through production.

- **Not:**
  - **Delivery Plan**: GroundWork's Delivery Plan defines the dependency graph of Changes, ownership boundaries, rollout constraints, and Honeycomb tests; the Delivery Harness executes the work and feeds evidence back.
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.

### Proof

The verification spine of a **Capability**, following the **Testing Honeycomb** (**Service Tests** on each **Change**, **Contract Tests** across each seam, and **End-to-End Tests** across each **Walkthrough** chain, plus domain invariants and SLO budgets) tracked from specification through CI, staging, and production evidence.

- **Avoid:**
  - unit test inventories: capturing unit tests in plans creates maintenance noise and false confidence while missing integration seams.
- **Source:** Spotify *Testing Honeycomb* & Specification by Example.
- **Proposed:** by the agent, 2026-12-05. Not yet agreed by the user.
