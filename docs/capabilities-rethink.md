# GroundWork Capabilities & Initiatives — Ground-Up Holistic Rethink

> [!IMPORTANT]
> **Core Shift:** Stop misusing **"Plan"** as a catch-all word for everything. Under a **Space**, there is **one universal unit — a `Capability`** — and an optional **`Initiative`** (`0. Initiative`) that frames business context, outcomes, success metrics, cross-capability journeys, and shared shaping decisions. Every Capability starts with an accessible **1. Brief** (what & why, scope, inherited + local decisions) and **2. Walkthroughs** (unified Actor → Screen → Service → DB/Cache/Queue flow with click-to-inspect System Map diffs); when we choose `build`, it unfolds into **3. Consumer Experience** (UI journeys or developer API/SDK ergonomics) → **4. Systems & Data** (service-by-service `1.1, 1.2…` work breakdown + API/DB/Event surface diffs) → **5. Delivery & Rollout** (contracts-first Program Board + migrations & compatibility) → **6. Proof** (visual topology coverage + `Given / When / Then` suites).

---

## 1. Radically Clean Top-Level Model: Just `Capability` (and Optional `Initiative`)

Previously, having `Standalone Plan`, `Programme`, *and* `Capability → Plan` created three overlapping concepts and an awkward asymmetry. Collapsing them leaves **two concepts total**:

1. **`Capability` (the universal building block):** Works identically whether it stands alone (e.g. *Tell Our Story Live Stage* or a single checkout feature) or sits inside an Initiative.
2. **`Initiative` (optional collection of Capabilities):** Sums up multiple Capabilities into one strategic whole — combining `build` Capabilities, `manual` operational Capabilities, and `deferred` Capabilities under shared outcomes and cross-channel **Journeys**.

```mermaid
flowchart TD
    S["Space (e.g. Commercial Digital)\nSystem Map · Domain Concepts · Journeys · Design System"]

    C_SOLO["Capability (standalone — the common case)\ne.g. Tell Our Story Live Stage"]

    I["Initiative (optional collection of Capabilities)\ne.g. Omnichannel Order Flexibility\nSums up combined value, Journeys & status"]

    CA["Capability A: Online Mixed-Cart Checkout\nHigh volume (18% drop-off) -> BUILD"]
    CB["Capability B: Retailer Backorder Handling\nLow volume (~12/wk) -> MANUAL OPS\n(Phone call + ERP note; revisit if >80/wk)"]
    CC["Capability C: Self-Serve Order Change\nMedium value -> DEFER to Phase 2"]

    BUILD_FLOW["Brief + ★ Walkthroughs\n+ Design + System & Data + Delivery Plan + Proof"]
    MANUAL_FLOW["Brief + ★ Operational Walkthrough\n+ Revisit Trigger (stops here — zero dead tabs)"]
    DEFER_FLOW["Brief + Value/Deferral Reasoning\n(stops here)"]

    S --> C_SOLO --> BUILD_FLOW
    S --> I
    I --> CA & CB & CC
    CA --> BUILD_FLOW
    CB --> MANUAL_FLOW
    CC --> DEFER_FLOW
```

### Why this is so much cleaner
- **Zero asymmetry:** A standalone piece of work is just **one `Capability`**. An `Initiative` is just **a group of `Capabilities`**.
- **"Plan" goes back to meaning an actual plan:** Inside a `build` Capability, the **Delivery Plan** is literally the execution and rollout plan (milestones, waves, feature flags, expand/migrate/contract, deployable **Changes**).
- **Non-build choices are first-class citizens:** `Capability B` (*Retailer Backorder Handling*) has a real **Brief** (why 12 orders/week doesn't justify custom software), a real **Walkthrough** (the manual phone + ERP workflow so end-to-end Journeys have no blind spots), and a concrete **`revisit_when`** threshold — without carrying empty System/Delivery/Proof boilerplate.

---

## 2. Capability Studio IA: Outside-In Order + Walkthrough as Crown Jewel

Replacing the old inside-out tab bar (`Overview → 1. Architecture → Walkthrough → 2. Design → 3. Execution → 4. Proof`):

```mermaid
flowchart LR
    B["Brief\nWhy, Value/Volume, Approach,\nDecisions, Questions & What Changed"]
    W["★ Walkthroughs (Hero)\nEnd-to-end Scenarios uniting\nScreen/API/Manual + System + Data + Proof"]
    D["1. Design (if consumer-facing)\nUI Screens & Prototypes OR\nConsumer API / CLI Ergonomics"]
    SY["2. System & Data (if build)\nDomain Concepts, Data at Rest/Cache/Motion,\nTopology & Business Rules"]
    DL["3. Delivery Plan (if build)\nMilestones, Wave DAG, Rollout\n(Flags / Expand-Contract) & Readiness"]
    PR["4. Proof (if build)\nSpec -> CI -> Staging -> Prod\nVerification & Evidence Receipts"]

    B --> W --> D --> SY --> DL --> PR
```

### Key Upgrades per View

1. **Brief (replaces messy `Overview`):**
   - Clean reading flow: **Problem & Outcomes** → **Boundaries (`non_goals`, `must_not_change`)** → **Key Decisions (ADRs)** → **Open Questions & Risks** → **"What Changed" Revision Banner**.
   - Directly embeds clickable cards for the Plan's **Walkthroughs** ("Start here to understand this plan in 3 minutes").

2. **★ Walkthroughs (The Crown Jewel — Multi-Layer Synthesis Across Changed & Untouched Steps):**
   - A Capability has **named Walkthroughs** (e.g., *1. Happy Path*, *2. Edge Case / Conflict*, *3. Revocation / Rollback*).
   - **Freely traverses untouched brownfield context:** In real brownfield work, ~50% of steps in a story traverse existing untouched screens or services (`diff: unchanged`, rendered via scanned `ast-blueprint` or screenshot) to frame the modified and new steps.
   - Stepping `1 → 2 → 3` shows a **synchronized split view** across `ui`, `interface` (API/CLI/MCP), or `manual` steps seamlessly inside the same story:
     - **Left / Top (Consumer Lens):** Renders the active visual medium (`ast-blueprint`, annotated screenshot/Figma hotspot, `html-mockup`, or `real-ui`) at the step's state, **or** the concrete HTTP/CLI/MCP call, **or** the human operational action.
     - **Right / Bottom (System, Data & Logic Lens):** Highlights the active System Map edge, shows the **2–4 key fields in `data_delta`** (including explicit `⛔ OMITTED` boundary proofs), highlights the active **Business Rule**, and links to the **End-to-End Test** proving the chain.

3. **1. Design — Broadened to *Consumer Design*, Pluggable & Composable (`UI` + `Interface` Together):**
   - **Composable in Hybrid Capabilities (`mode: ui | interface | mixed`):** Dogfooding proved a single Capability often combines **both** human UI screens *and* headless caller ergonomics (e.g., an MCP server or public webhook alongside an admin UI), so `design.yaml` supports `screens:` and `interfaces:` side by side.
   - **Pluggable UI Sources (Enterprise-Pragmatic "Hot Mix"):** Booting an enterprise app locally often requires SSO/Okta, mTLS certs, VPNs, and seeded backends, so GroundWork **keeps `groundwork scan` untouched** and accepts *any* mix of screen mediums per screen (even mixing `ast-blueprint` for a minor Home feed tweak with `html-mockup` for a new flow inside the same Capability!):
     - **`ast-blueprint` (Zero-lift default from scan):** Existing TSX/JSX schematic wireframe + declarative block target — zero certs, zero HTML busywork for small brownfield tweaks.
     - **`image` / `figma` (Screenshots, Figma PNG/SVG exports, sketches):** Static frames with optional percentage bounding-box hotspots (`box: [x, y, w, h]`) for Walkthrough spotlights, X-Ray bindings, and pinned review notes.
     - **`html-mockup` (Agent-built wireframe or hi-fi HTML/CSS/JS):** Self-contained interactive `.html` using `data-gw-region` / `data-gw-state` hooks and sample `Projection` fixtures.
     - **`real-ui` (Captured DOM/screenshots or live preview/Storybook, when feasible):** Used opportunistically when buildable — never a gate.
   - **Consumer API / CLI / SDK (`interfaces`):** Caller ergonomics — example requests/commands, forgiving error payloads, idempotency, and backwards compatibility.
   - **Internal-Only (`applicable: false`):** Cleanly omitted for pure internal refactors with a one-line reason.

4. **2. System (Data-First System Design + Topology + Rules):**
   - Put **Data + Domain Language first**, because data shapes APIs, tables, caches, events, and agent alignment (detailed in Section 3 below), backed by component topology and **Business Rules** (`if / then / else`, state transitions, conflict fallbacks).

---

## 3. Data-First System Design — Without Overwhelming People

> *"Show me your flowcharts and conceal your tables, and I shall continue to be mystified. Show me your tables, and I won't usually need your flowcharts; they'll be obvious."* — Fred Brooks

With AI coding agents, boxes-and-arrows ("Service A calls Service B") are not enough: parallel agents drift immediately if they invent their own field names, IDs, states, cache TTLs, or secret boundaries. Yet dumping 50 SQL columns and 12 JSON DTOs onto a screen overwhelms humans in seconds.

The way to get **both human clarity and agent precision** is a **3-Layer Data Spine** with strict **progressive disclosure** and **Projections instead of copy-paste**:

```mermaid
flowchart TD
    UL["1. Domain Concepts & Ubiquitous Language\nNouns, Identity, Cardinality (1 Order -> 1..N ShipmentGroups),\nState Lifecycles, Sensitivity (secret / pii) & System of Record"]

    REST["2A. Data at Rest (Stores)\nTables/Docs · Keys & Access-Pattern Indexes ·\nMutability (mutable vs append-only) · Expand/Contract"]
    CACHE["2B. Cached & Ephemeral State\nRedis / In-Memory / CDN · Backing Source ·\nTTL & Invalidation Trigger · Cold-Start Recovery"]
    MOTION["3. Data in Motion (APIs, WS, Events)\nNamed Projections (picks / omits) · Idempotency & Ordering Keys ·\nStatic Audience / Secret Boundary Checks"]

    UL --> REST & CACHE & MOTION
```

### How Each Layer Stays Lean and High-Signal

1. **Layer 1 — Conceptual Domain Model (Human-Scale, 1:1 with Domain Language):**
   - Models the **10–20 core `Domain Concepts`** (`Campaign`, `Episode`, `NPC`, `Room`, `Screen` — or `Order`, `ShipmentGroup`), **zero physical noise** (no `created_at`, `updated_at`, `varchar(255)`).
   - Captures: **Identity**, **Cardinality**, **Lifecycle State Machine** (`pending_review → approved | rejected`), **Authoritative Owner**, and **Field Sensitivity / Audience** (`gm_secret_notes`: `secret`, `audience: [gm]`).
   - *Result:* Any human understands the domain nouns, relationships, and state transitions on a single clean diagram in 60 seconds.

2. **Layer 2 — Data at Rest & In Cache (Physical Decisions That Actually Matter):**
   - **Persistence (`stores`):** Links back to the Domain Concept (`realises: concept:npc`) and surfaces the *architectural* decisions: primary/partition keys, **access-pattern indexes** (*how is it queried?*), mutability (`mutable` state vs `append-only` ledger), retention, and `expand → migrate → contract` diffs. Boilerplate audit columns collapse behind a `Show physical schema` toggle.
   - **Caches & Ephemeral State (`cache` / `memory` / `cdn`):** Every non-authoritative store explicitly answers four questions agents otherwise guess wrong:
     1. **What projection is cached?** (e.g. `Realtime Service` in-memory `LiveSessionState`)
     2. **Authoritative source?** (`campaigns-db` presentable episode)
     3. **TTL & invalidation trigger?** (*Immutable during session; evicted 15m after close*)
     4. **Staleness / cold-start recovery?** (*Rehydrate from `presentable_episode` + `session_logs` on Cloud Run restart*)

3. **Layer 3 — Data in Motion via *Projections* (No Repeated Field Lists):**
   - Instead of re-declaring the same 15 fields across DB tables, REST DTOs, WebSocket frames, and Kafka messages, wire payloads declare **Projections** of Domain Concepts (`from: concept:npc`, `picks: [id, name, public_bio, portrait]`, `omits: [gm_secret_notes]`) plus transport mechanics (**idempotency key**, **partition/ordering key**, **backwards-compatibility rule**).
   - GroundWork statically verifies that `sensitivity: secret` or restricted-audience fields never leak into a public/player Projection.

### How Progressive Disclosure Prevents Overwhelm in the UI

| Where the human is looking | What data detail is shown |
|---|---|
| **★ Walkthroughs** | **Concrete Example + Key-Field Delta Only:** Shows 2–4 changed/key fields with real example values (`Old Maren` or `Order #9042`, e.g. `shipment_group_id: "sg_parcel"`, `🔒 gm_secret_notes stripped`) — never a 40-field schema dump. Click any field to inspect its full definition. |
| **System → Domain Lens** | Conceptual ER & Lifecycle diagram (nouns, cardinalities, states, glossary definitions). |
| **System → Data Lineage Lens** | Click one concept (`ShipmentGroup` or `NPC`) to see its entire life on one card: **At Rest** (`npcs` table) → **Cached** (`Realtime` memory + CDN) → **In Motion** (`PUT /npcs` full vs `WS scene` presentable projection). |
| **Agent `Change` Brief** | Full machine-exact schema, types, constraints, indexes, cache keys, and DTO projections for the exact paths that `Change` `owns:`. |

---

## 4. Fluid Evolution, Per-Change Readiness & Amendments (No Fake Stages)

Real engineering is messy and overlapping: foundational `expand` **Changes** deploy while UI edge cases are still in exploration, and implementation *always* uncovers surprises mid-build. Rigid capability-wide stage gates lie about reality.

### A. Two-Layer Signal Instead of Rigid Linear Gates

1. **Descriptive Posture Badge (Human Context, Zero Bureaucracy):**
   - A lightweight tag on the Capability (`exploring` · `shaping` · `building` · `rolling-out` · `landed`) telling readers the current *focus*, without locking editing or forcing waterfall gates.
2. **Per-Change Readiness (Computed per Deployable `Change`):**
   - Instead of "Is the entire Capability 100% signed off?", GroundWork answers: **"Which deployable `Changes` are concrete and safe enough to build and ship *right now*?"**
   - A `Change` is **Ready** when:
     - Its upstream `depends_on` Changes are deployed (or its boundary contract is locked),
     - Zero `open` Questions block it,
     - The Data Projections, Contracts, and Screens it touches pass validation,
     - Its **Service Tests** and **Contract Tests** are specified, and
     - Its touched slice has human sign-off.

### B. Change Requests, Amendments & "What Do I Need to Re-Read?"

```mermaid
sequenceDiagram
    participant B as Builder / Reviewer
    participant GW as GroundWork Capability (Git)
    participant R as Stakeholders / Signers

    B->>GW: Hits reality in build -> opens Change Request (reviews/cr-004.yaml)
    Note over B,GW: "Cloud Run drops WS at 60m; add resume token + heartbeat"
    R->>GW: Reviews impact radius (1 ADR, 1 Handler, 1 Service Test) & accepts
    GW->>GW: Applies Amendment (rev 4, commit sha, summary)
    GW-->>R: Scoped Diff: "Since your rev 2 sign-off: 2 items updated.\nRe-read Walkthrough #2 & ADR-06 (untouched Changes stay signed off)."
```

---

## 5. Decomposing Delivery & Honeycomb Proof: Deployable `Changes` → Connected Chains

At the Capability level, **never list unit tests** — mocked unit tests create massive clutter and a false sense of security while services break at the seams. Instead, Delivery breaks the Capability into ordered, independently deployable per-service **`Changes`**, and **Proof** connects them together using **Spotify's Testing Honeycomb**:

```mermaid
flowchart LR
    subgraph Chain["End-to-End Test (Anchored to Walkthrough — UI or Full-Chain API)"]
        direction LR
        C1["Change 1: orders-api\n(Expand DB + Partition)\n✓ Service Test"]
        C2["Change 2: payments-api\n(Partial Stripe Capture)\n✓ Service Test"]
        C3["Change 3: checkout-web\n(Split Cards behind Flag)\n✓ Service Test"]

        C3 -- "Contract Test\n(HTTP DTO)" --> C1
        C1 -- "Contract Test\n(Event Schema)" --> C2
    end
```

### A. The Three Honeycomb Verification Tiers
1. **`Service Test` (on each deployable `Change`):** Exercises the single service's real HTTP/WS/event entrypoint against its real local DB/cache with external neighbours stubbed — *"Does this service's API do what it should?"* Allows `Change 1` to merge and deploy safely before `Change 3` exists.
2. **`Contract Test` (on each seam `X → Y`):** Verifies consumer `X` and provider `Y` agree on wire payloads, status codes, event envelopes, and idempotency — *"Does X talk to Y properly?"* Prevents parallel builders' stubs from drifting.
3. **`End-to-End Test` (across each `Walkthrough` chain):** Drives the UI or outer API across the assembled services (`check` automated E2E/benchmark, `inspect` visual review, or `ask` live trial) — *"Does the connected chain work end-to-end?"*

### B. Safe Production Rollout & The Delivery Harness Bridge

Every `Change` declares both its component `target:` **and** explicit `repo:` (critical in nested/polyglot multi-repo workspaces so PR boundaries and OpenAPI/Pact `Contract Test` ownership are unambiguous), how it enters production without breaking live callers (**Parallel Change** `expand → migrate → contract`, **Feature Flag** posture, backwards-compatibility guardrails), and plugs cleanly into external **Delivery Harnesses** with **direct 1-hop Honeycomb links** (retiring the old 4-hop `change → requirement → work-item → test` ceremony):

```mermaid
flowchart LR
    subgraph GroundWork["GroundWork (The Contract & Map)"]
        CH["Ready Changes (target + repo)\n+ Data Spine + Rollout"]
        PF["Honeycomb Proof\n(Service · Contract · E2E)"]
        LAND["Reconciliation\n(groundwork land)"]
    end

    subgraph Harness["External Delivery Harness (Orchestrate / Agents / CI / GitHub)"]
        EXEC["Builder Session / PR\n(1 Change in 1 Repo/Service)"]
        CI["CI: Service + Contract Tests"]
        PROD["Staging & Prod Canary:\nEnd-to-End Tests"]
    end

    CH -- "scoped context pack" --> EXEC
    EXEC --> CI
    CI -- "Service & Contract Evidence" --> PF
    CI --> PROD
    PROD -- "End-to-End Evidence" --> PF
    PROD -- "groundwork scan" --> LAND
```

---

## 6. Canonical File Layout & Unified Space ↔ Capability Schema

Dogfooding across greenfield + brownfield hybrids highlighted a vital rule: **`Domain Concepts`, `Caches`, `Projections`, and `Business Rules` must share one canonical schema across both the permanent Space Map and Capabilities** (*One fact, one home*), so landing a Capability never translates between two YAML dialects:

```text
<space>/
  domains.yaml                         # Domains + canonical Domain Concepts & Ubiquitous Language
  initiatives/<slug>/
    initiative.yaml                    # Optional cohesive rollup across build, manual & deferred Capabilities
  capabilities/<slug>/
    capability.yaml                    # Brief, value/volume, approach (build|manual|buy|defer), invariants, ADRs, questions, amendments
    walkthroughs.yaml                  # ★ Multi-layer scenarios (UI/interface/manual + system + data_delta + E2E links)
    design/                            # Present when consumer-facing (UI screens, headless interfaces, or mixed)
      design.yaml
      prototypes/                      # Optional HTML mockups, screenshots/Figma frames, or Projection fixtures
    system/                            # Present when approach == build
      data.yaml                        # Domain Concept diffs/additions, Store/Cache specs & In-Motion Projections
      topology.yaml                    # Brownfield surface modifications, greenfield additions & if/then Business Rules
    delivery/
      delivery.yaml                    # Milestones + ordered per-service/repo deployable Changes & Rollout strategy
    proof/
      proof.yaml                       # Honeycomb verification: service_tests, contract_tests & end_to_end_tests
    reviews/
      <id>.yaml                        # Pinned UI/entity review notes & Change Requests
```
*(For `manual`, `buy`, or `defer` Capabilities, the entire Capability is just `capability.yaml` plus an optional `walkthroughs.yaml` — zero empty subfolders.)*

---

## 7. Empirically Validated Findings Across 6 Dogfood Systems

Before implementing Capabilities v2, we dogfooded the model end-to-end across **6 real systems** spanning personal greenfield/brownfield repos and 4 polyglot OSS codebases (**5 Initiatives + 16 Capabilities**, 80+ validated YAML files, and 7 interactive HTML prototypes):

| Space | Initiative / Standalone | Capabilities Authored | Key Stress-Test Pattern |
|---|---|---|---|
| **`tell-our-story`** *(Next.js + Go + MCP)* | `tell-our-story-launch` | `live-multi-room-stage` (`build`), `campaign-prep-and-mcp` (`build`, `mode: mixed`), `voice-call-and-tv-casting` (`manual`), `interactive-map-and-polish` (`defer`) | Greenfield + brownfield hybrid, GM secret stripping (`gm_secret_notes`), MCP + UI in one capability |
| **`wordloop-platform`** *(5-repo Next.js / Go / Python)* | *(standalone)* | `shareable-meeting-recaps` (`build`, `mode: ui`) | Hot-mixing `ast-blueprint` (`InteractionFeed` on `/`) with `html-mockup` (`/meetings/{id}`, `/share/{token}`) |
| **`astronomy-shop`** *(15-service polyglot + Kafka + `flagd`)* | `b2b-tax-and-high-value-order-controls` | `async-fraud-hold-before-capture` (`build`, `mode: mixed`), `b2b-tax-exemption-verifier` (`build`, `mode: mixed`), `multi-currency-quote-rate-cache` (`build`, `mode: interface`), `institutional-wire-manual-desk` (`manual`) | Polyglot Kafka saga, greenfield Go `tax-verifier` + Next.js checkout, Valkey DB 1 quote cache |
| **`documenso`** *(Remix + Hono + tRPC + Prisma)* | `enterprise-signing-governance` | `sequential-signer-delegation` (`build`, `mode: mixed`), `rfc3161-timestamp-authority-failover` (`build`, `mode: interface`), `bespoke-wet-ink-notarisation-desk` (`manual`) | Remix screens + Hono/tRPC API, headless TSA failover + 60s in-memory circuit breaker |
| **`openfga`** *(Go gRPC + SQL + multi-tier cache)* | `high-throughput-multi-tenant-scale` | `object-type-scoped-cache-invalidation` (`build`, `mode: interface`), `conditional-expiring-tuples-reaper` (`build`, `mode: interface`), `zero-downtime-cross-region-store-cutover` (`manual`) | Pure headless gRPC, `FOR UPDATE SKIP LOCKED` reaper, partial index expand-migrate-contract |
| **`eshop`** *(.NET 9 + Blazor + EF Core + RabbitMQ + Redis)* | `resilient-order-fulfillment-saga` | `soft-stock-reservation-with-ttl-release` (`build`, `mode: mixed`), `webhook-dead-letter-and-hmac-replay` (`build`, `mode: interface`), `oversize-pallet-freight-manual-quote` (`manual`) | Blazor `.razor` `ast-blueprint` + `html-mockup` + REST API, Postgres webhook outbox + dual-secret HMAC rotation |

### 1. `mode: mixed` Is the Brownfield Default
Real brownfield capabilities rarely touch *only* UI or *only* backend APIs:
- **`eShop` (`soft-stock-reservation-with-ttl-release`)** combines an interactive `html-mockup` for `Checkout.razor` (409 stock-conflict banner), a zero-lift `ast-blueprint` for `Orders.razor` (15m hold badge), and the new `POST`/`DELETE /api/catalog/reservations` REST contract inside one `design/design.yaml`.
- **`Documenso` (`sequential-signer-delegation`)** pairs Remix signing/lineage screens (`sign.$token`, `documents.$id`) with Hono/tRPC delegation endpoints.
- **`Astronomy Shop` (`b2b-tax-exemption-verifier` & `async-fraud-hold-before-capture`)** pairs Next.js `CheckoutForm` prototypes (`data-gw-region` / `data-gw-state`) with a greenfield Go `service:tax-verifier` gRPC contract and Kafka fraud-hold saga.
- **Schema & UX Rule:** `design.yaml` treats `mode: mixed` as a first-class default whenever both `screens:` and `interfaces:` are present, rendering Screens and Consumer Interfaces together under **1. Design** without forcing artificial capability splits.

### 2. Disposition-Aware File Ergonomics & Zero Dead Tabs
Across all 5 manual/deferred capabilities (`voice-call-and-tv-casting`, `bespoke-wet-ink-notarisation-desk`, `zero-downtime-cross-region-store-cutover`, `oversize-pallet-freight-manual-quote`, `institutional-wire-manual-desk`):
- Keeping `manual`, `buy`, and `defer` capabilities to **`capability.yaml` (+ optional `walkthroughs.yaml` or inline operational walkthrough)** with concrete **`revisit_when`** thresholds eliminated empty `design/`, `system/`, `delivery/`, and `proof/` folders.
- **Schema & UX Rule:** Validation requires `system/`, `delivery/`, and `proof/` **only** when `approach.disposition == "build"`. Capability Studio dynamically hides inapplicable tabs so non-build capabilities show only **Brief** (and **★ Walkthroughs** when present) with zero dead tabs or empty states.

### 3. Pure-Backend & Caching Capabilities
Four pure-backend capabilities validated `mode: interface`, the 4-question cache contract, and static secret-boundary verification:
- **`OpenFGA`** (`object-type-scoped-cache-invalidation`, `conditional-expiring-tuples-reaper`): proved `mode: interface` (`screens: []`) cleanly captures gRPC API contracts, `tuple.expires_at` partial-index expand-migrate-contract rollouts, and `FOR UPDATE SKIP LOCKED` background workers without fake UI boilerplate.
- **`Documenso`** (`rfc3161-timestamp-authority-failover`): modeled an in-process 60s circuit breaker (`cache:tsa-endpoint-health`) with zero Redis dependency and explicit `omits: [rawAuthHeader, urlCredentials]` so TSA URL credentials never leak into `DocumentAuditLog`.
- **`eShop`** (`webhook-dead-letter-and-hmac-replay`): modeled a Postgres `WebhookDeliveries` outbox (`SKIP LOCKED` retry/backoff) and dual-secret HMAC-SHA256 rotation (`concept:webhook-signing-credential` with `sensitivity: secret`) verified by `projection:subscription-public-view` (`omits: [signing_secret_primary, signing_secret_secondary]`).
- **`Astronomy Shop`** (`multi-currency-quote-rate-cache`): modeled a polyglot Rust/PHP/C++ Valkey DB 1 cache (`cache:valkey-quote-and-fx-rates`) answering all four cache questions (cached projection, authoritative PHP/C++ sources, 300s TTL + version-prefix invalidation, and >50ms timeout cold-start fallback).
- **Schema & UX Rule:** `capability-check` statically verifies that fields marked `sensitivity: secret` (or restricted `audience`) in `domain_concepts` are explicitly listed in `omits:` and never appear in `picks:` on broader-audience `projections`, surfacing green **`Boundary Verified`** / red **`Leak`** badges directly in **★ Walkthroughs** and **2. System & Data**.

### 4. Legacy v1 `plans/` Coexistence & Superseding Rule
During incremental migration (e.g., `eshop`, `documenso`, `openfga`, `astronomy-shop`), a Space can temporarily contain both a legacy `plans/<slug>/plan.yaml` and a migrated `capabilities/<slug>/capability.yaml`:
- **Loader & UI Rule:** When `capabilities/<slug>` exists, it **supersedes** `plans/<slug>` in the Space index, API payload (`superseded_by_capability`), and Studio UI so teams migrating incrementally never see duplicate entries. Non-superseded legacy `plans/` remain browsable and validated until retired.
- **Validation Rule:** `groundwork workspace check` validates all v2 `initiatives/*` and `capabilities/*` (schema, cross-references, acyclic `delivery.changes` DAG, per-Change readiness, and `Projection` secret-boundary checks) alongside non-superseded legacy `plans/` so YAML syntax or ref drift is caught automatically.
