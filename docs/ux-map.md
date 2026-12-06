# Groundwork Static Site & Demo — Living UX Map

Verified against `http://localhost:4173/` (static build of `site/dist/` + read-only `packages/ui` demo) in Light and Dark themes on **2026-12-02**.

### Landing Page (`/`)
- **Shows:** Groundwork brand mark & design system (shared `gw-theme` with `/demo/`), hero + 4-stage workflow, core principles, Quick Start CLI snippets, and the **Acme Studios** interactive demo card (7 Domains, 12 Systems incl. 2 stubs, 23 Components, 11 Data Stores, 6 Event Topics, 6 External Partners).
- **Questions → Destinations:**
  - "Let me explore the whole architecture" → `./demo/#/w/workspace%3Aacme-studios`
  - "How does a 4-pillar plan look?" → `./demo/#/w/workspace%3Aacme-studios/plans/mixed-cart-split-fulfillment`
  - "What is Architecture X-Ray?" → `./demo/#/w/workspace%3Aacme-studios/plans/mixed-cart-split-fulfillment?tab=design`
  - "Show cross-system flows / explicit gaps / ER diagrams" → direct jump cards to `/flows`, `/gaps`, `/entity/store%3Aorders-db?tab=schema&dbview=er`
- **Verified:** Light & Dark, 1280px & 390px mobile, 0 console/network errors.

### Demo — Workspace Switcher (`./demo/#/`)
- **Shows:** Only the public bundled showcase workspace (`workspace:acme-studios`); zero private workspaces or local paths.
- **Questions → Destinations:**
  - "Open Acme Studios" → `./demo/#/w/workspace%3Aacme-studios`

### Demo — System Map (`./demo/#/w/workspace%3Aacme-studios`)
- **Shows:** Orthogonal ELK map across domains, systems (including unmapped stubs), components, docked infra, externals, and unassigned stores.
- **Interaction model:**
  - **Single-click any card or expanded container header** (domain, system, service group, component, store, topic, external, edge) → selects it, locks 1-hop relationship spotlight (dimming unrelated nodes *and* edges), nudges the card into view if covered by the Inspector Drawer, and opens the Inspector Drawer (including dedicated Domain & Service Group views). Clicking the already-selected card toggles selection off.
  - **`Expand` / `Collapse` button or double-click on containers** (domain, service group, collapsed system) → expands/collapses in place while preserving pan & zoom.
  - **Double-click on leaf entities** (component, store, topic, external, docked chip) or expanded system header → opens Full View (`/entity/:id`).
  - **Full-Screen** → renders Inspector Drawer inside the Full-Screen overlay (`fullscreenSide`).
  - **`Find node…`** → searches across all entities (including inside collapsed domains/systems); `Enter` / `Shift+Enter` cycles matches, auto-expanding and panning to the match.
  - **Legend** → independently toggles Sync Call, Module Dep, Async Event, Data Access, and Unresolved edge layers.
- **Questions → Destinations:**
  - "Highlight a domain's or system's relationships without expanding" → Single-click card → locks spotlight + opens Domain/System Inspector (`?select=...`)
  - "Drill into a domain or system" → Click `Expand` or double-click card → expands in place without camera jump
  - "Take me back" → Browser Back closes drawer / restores previous selection
- **Verified:** Light & Dark, 2026-12-02 (0 console/page errors).

### Demo — 4-Pillar Plan Studio (`./demo/#/w/workspace%3Aacme-studios/plans/mixed-cart-split-fulfillment`)
- **Shows:** Overview + Review Annotations (local demo persistence), `1. Architecture` (4 surgical ops + Before/Diff/After), `Walkthrough & Flows`, `2. Design` (sandboxed HTML prototype + client-side X-Ray + `default`/`loading`/`error-409` states), `3. Execution` (DAG), `4. Proof` (Given/When/Then tests).
- **Questions → Destinations:**
  - "Test leaving feedback" → Pin Review Note updates list locally (`Demo Reviewer (local)`) with 0 network errors.
  - "Step back across tabs" → Browser Back steps cleanly through `?tab=proof` → `?tab=execution` → `?tab=design`.

### Demo — Flows, Gaps, & Database ER Diagram
- **Shows:** 3 cross-system flows (`/flows`), 24 explicit gaps including 2 unmapped stubs + 1 unowned store (`/gaps`), and `store:orders-db` Schema & ER Diagram with FK relationship (`order_lines.order_id → orders.id`).

### Remaining Polish Items (Tracked for Next Pass)
- Plan Studio sub-nav tab bar on narrow container widths (`~770px`).

## Full Queue, System & External Views (`/entity/topic:*`, `system:*`, `external:*`)
- **Shows:** Queue (publishers, consumers, authored messages + deduplicated Scanned AsyncAPI Channels); System (Components, Databases & Stores, Message Queues & Streams, external callers); External (vendor docs, known API contracts).
- **Verified:** Light & Dark, 2026-11-28.

## Cross-System Flows (`/flows`) & Gaps Scorecard (`/gaps`)
- **Shows:** Flows (responsive step grid, keyboard `← →` stepper, `QuickPeekDrawer`, 1-click full page); Gaps (3-axis completeness scorecard with full Modeling Depth breakdown including `Full`, `Contract`, `Module`, and `Stubs`; searchable/filterable/collapsible Component Accounting Ledger defaulting to 12 rows so the Explicit Gaps queue is immediately reachable).
- **Verified:** Light & Dark (Commercial Digital, Acme Commerce), 2026-04-17.

## Plan Studio (`/plans/:slug?tab=overview|architecture|walkthrough|design|execution|proof`)
- **Shows:**
  - `Overview`: 4-pillar jump strip, balanced 2-column layout with Scope & Problem (`outcomes`, `must_not_change`, `non_goals`), Decision Records (`choice`, `rejected`, clickable `affects`), Affected Entities (`EntityLink` → `/entity/:id?plan=...` + Browser Back restores Overview), Maturity Gate (PASS + phased milestone warnings), Named Pillar Sign-Offs (with notes), Questions (answered + phased milestone blockers), Risks & Mitigations, Assumptions, and Inline Review Notes form.
  - `1. Architecture`: `BEFORE | DIFF | AFTER` map toolbar + clickable Overlay Diff cards (23 ops + hybrid `additions/flows/mixed-cart-split-dispatch.yaml`) jumping straight to exact table/endpoint under `Plan Preview`.
  - `Walkthrough & Flows`: Architecture Flow (with accurate HTTP verb + path resolution for `GET`/`POST`/`subscription:`/`screen:`/`job:` triggers) + Sequence (Mermaid) + Full Screen + `QuickPeekDrawer` with 1-click deep-link and Browser Back restoring exact step.
  - `2. Design`: Multi-screen switcher (`summary` & `order-tracking`), `flows[]`, `explorations[]` side-by-side compare (`Option A · Locked` vs `Option B`), Desktop/Mobile/Light-Dark/X-Ray prototype iframe (`620px` height with W3C DTCG `tokens.json` + `tokens.patch.json` Light & Dark injection), Baseline PNG upload + Before/After split view, Screen States (`default`, `loading`, `error-409`, `trade-net30`, `error-carrier`), clickable X-Ray bindings, Accessibility Contract, and Design System Specimen.
  - `3. Execution`: View switcher (`Program Board` default | `DAG Graph` | `Table`); Program Board supports `DAG Waves` (Waves 0–3) vs `Milestones` (4 milestones) columns, `Repo/Target` | `Team` | `Owned Surface` swimlanes, `All` / `Ready Now` / `Critical Path` / `Waiting on Human` filters, `rollout_phase` (`expand` / `migrate` / `contract`) badges, `needs` (`access` / `human_feedback`) badges, hover/click upstream & downstream highlighting, same-wave `owns` overlap warnings, and cross-linked `implements` ↔ `1. Architecture` + `verified_by` ↔ `4. Proof` with Browser Back return. Table wrapped in dedicated horizontal scroll container with concise IDs.
  - `4. Proof`: Verification Matrix (`check` / `inspect` / `ask` kind badges, quantitative `budgets[]` pills, `Given / When / Then`, clickable `change:` and `work-item:` links, dedicated scroll container with zero right-edge clipping).
- **Verified:** Light & Dark (`workspace:acme-studios` / `plan:mixed-cart-split-fulfillment`, Chromium 1440×900, 0 console/page/HTTP errors), 2026-12-02.

---

# Groundwork Local Studio — Multi-Project, Initiatives & Capabilities Living UX Map

Verified against `http://localhost:3457/` in Playwright Chromium (`1440×900` Dark & Light + `1024×800` narrow desktop) across `workspace:acme-studios`, `workspace:oss-dogfood` (`astronomy-shop`, `documenso`, `eshop`), and `workspace:personal` (`wordloop-platform`, `thrum`, `tell-our-story`) on **2026-12-05** (`0` console errors, `0` page errors, `0` HTTP `>= 400` responses).

## Workspace Switcher & Multi-Project Cards (`/`)
- **Shows:** Registered single-space org workspaces (`Acme Studios`, natural card height via `alignItems: start`) alongside multi-project workspaces (`OSS Dogfood Corpus`, `Personal Projects`) with clean wrapping project metadata pill badges (`systems`, `components`, `repo`, `initiative`, `capabilities`) and direct `Capabilities` jump buttons per project.
- **Questions → Destinations:**
  - "Explore a single-space org workspace" → `Open <Workspace> →` (`/w/:ws`) or `Legacy Plans` (`/w/:ws/plans`)
  - "Open a specific project's System Map" → Click project card (`/w/:ws/p/:project`)
  - "Jump straight to a project's Initiatives & Capabilities" → `Capabilities` pill (`/w/:ws/p/:project/capabilities`)
  - "Switch workspace or project from anywhere" → Top bar Workspace & Project dropdown switchers + `⌘K` Command Palette
- **Verified:** Light & Dark (`1440×900`), 2026-12-05.

## Initiative Rollup View (`0. Initiative` — `/w/:ws[/p/:project]/initiatives/:slug`)
- **Shows:** `272px` Linear-style left Initiatives & Capabilities rail (filter input, full 2-line capability titles, semantic disposition dots + quiet `Build` / `Manual` / `Buy` / `Defer` micro-tags), hairline-divided **Executive Metrics Strip** (`Capabilities`, `Target KPIs`, `Decisions`, `Shared Journeys`), Business Context & Why Now callout, Stripe-style **Target Outcomes & Success Metrics** cards (`Baseline → Target`), **Capabilities Portfolio** rows (plain-English goal, touched-service count, disposition rationale, `Open Capability →` hover affordance), **Cross-Capability Journeys**, and 2-column **Initiative Decision Log** (inherited down into child capabilities).
- **Questions → Destinations:**
  - "Inspect a specific capability in this initiative" → Click any capability row, journey chip, or sidebar item (`/capabilities/:slug?initiative=:slug`)
  - "Return to the initiative landing page" → Click the `← <Initiative Name>` breadcrumb pill at the top of Capability Studio, the initiative header in the left rail, or native Browser Back
- **Verified:** Light & Dark (`1440×900`) + Narrow (`1024×800`) across `astronomy-shop`, `eshop`, `documenso`, and `openfga`, 2026-12-05.

## Capability Studio (`/w/:ws[/p/:project]/capabilities/:slug?tab=brief|walkthroughs|design|system|delivery|proof`)
- **Disposition- & Consumer-Aware Tab Bar:**
  - **`build` (with UI or Developer API/SDK/MCP):** Full 6-tab architectural underline studio (`1 Brief`, `2 Walkthroughs`, `3 Consumer Experience`, `4 Systems & Data`, `5 Delivery & Rollout`, `6 Proof` — responsive down to `1024×800`) + Title Case `Build` / posture pills + `Feedback & Notes` slide-over drawer (`ReviewNotesDrawer`).
  - **`build` (pure internal plumbing, e.g. `openfga` cache invalidation, `documenso` TSA failover):** Cleanly hides `3 Consumer Experience`.
  - **`manual`, `buy`, `defer`:** Lean studio (`1 Brief` + `2 Walkthroughs` where applicable) with zero empty engineering tabs.
- **Tabs & Surfaces:**
  - **`1. Brief` (`?tab=brief`):** Editorial `1040px` specification layout — Problem & Business Context, semantic left-accented Chosen Approach (`Why Build` / `Manual Playbook` / `Buy & Configure` / `Defer Trigger`), Stripe-style Success Outcomes grid, hairline-divided 3-column Scope Boundaries (`In Scope`, `Explicit Non-Goals`, `Must-Not-Break Invariants`), Inherited & Local Architectural Decisions, severity-tagged Open Questions / Assumptions / Risks, and bottom **"Explore This Capability"** jump strip.
  - **`2. Walkthroughs` (`?tab=walkthroughs`):** Single-row studio bar (`Scenario` switcher + **`[ Flow Diagram | Mermaid Diagram ]`** segmented control + **`Copy Mermaid`** + **`</> Mermaid Code`** split view), atomic 5–8 step playback rail (`← Prev` / `Next →` + keyboard `← →` with `UI` / `API` / `DB` / `Event` / `Rule` micro-pills), and dual interactive canvases:
    - **`Flow Diagram`:** `<foreignObject>` HTML/CSS cards for Actors, Browser Screens (traffic-light window chrome), Services (squircle icons, 2-line wrapped titles, `+ Added` / `~ Updated` badges), DB/Cache cylinders, and Event Streams, with staggered numbered step pills (`Sync`, `Return / Read`, `Async Event`).
    - **`Mermaid Diagram`:** Theme-matched visual Mermaid `sequenceDiagram` renderer (top & bottom participant boxes, dashed lifelines, `10px` activation bars, `alt [Condition]` rule frames, DB mutation note callouts, bidirectional active-step spotlight) plus toggleable `sequenceDiagram.mmd` source pane and 1-click `Copy Mermaid`.
    - **Right Contextual Inspector:** Step summary, inline `<ScreenStage />` preview, Stripe/GitHub-style `3px` left-accent API & DB diff tables (`+ Added`, `~ Updated`, `- Removed`), Business Rules, and **`View Full Service (With Plan) ↗`** / **`Inspect Database Schema ↗`** drill-downs.
  - **`3. Consumer Experience` (`?tab=design`):**
    - **UI Capabilities:** 2-line screen selector cards, `<ScreenStage />` browser chrome with numbered callout pins (`1`, `2`…) across HTML mockups (`eshop`, `documenso`), Figma/SVG hotspots (`wordloop-platform`), and scanned AST blueprints.
    - **Developer API / SDK / MCP Capabilities:** Stripe-docs-grade endpoint cards (`openfga`, `eshop`) with `3px` left-accent field diff tables and **`View Full Service API (With Plan) ↗`** buttons.
  - **`4. Systems & Data` (`?tab=system`):** Categorized topology rail (`Services`, `Databases & Caches`, `Event Streams`, `Information Architecture`), expandable **`Topology Map: Before | Diff | After`**, prominent **`View Full Service (With Plan) ↗`** / **`View Full Database (With Plan) ↗`** CTAs, and Stripe/GitHub-style schema diff tables across `Work Summary`, `API Surface`, `Databases & Caches`, `Events & Payloads`, and `Logic`.
  - **`5. Delivery & Rollout` (`?tab=delivery`):** Contracts-first strategy header, **`Program Board`** (`Parallel Waves` × Service swimlanes with clickable `Needs …` / `Unblocks …` dependency highlighting and `View Service ↗` links), **`Migrations & Compatibility`** (`Expand → Migrate & Gate → Contract` horizontal stepper), and **`Production Rollout Sequence`** (connected timeline rail + verification signals + instant rollback playbook).
  - **`6. Proof` (`?tab=proof`):** Hairline-divided 4-metric Confidence & Coverage Summary Strip (`Service Tests`, `Contract Seams`, `End-to-End Journeys`, `Coverage Readiness`), interactive `<foreignObject>` **Visual Coverage Map on System Topology** (zero mid-word title truncation, clickable services/stores/seams/journeys), and glossary-aligned **`Service Test` / `Contract Test` / `End-to-End Test`** `GIVEN` / `WHEN` / `THEN` specification cards.

## Full Service, Database & Queue Views in Plan Context (`/w/:ws[/p/:project]/entity/:id?capability=:slug&state=proposed|as-is`)
- **Shows:**
  - **Sticky Plan Context Bar:** `← Back to Capability` button, plain-English `Viewing in context of: <Capability Title>`, and **`[ With Plan Changes (N) | Without Plan (Current) ]`** segmented toggle (`?state=proposed` vs `?state=as-is`) while keeping `Capabilities` highlighted in the primary topbar.
  - **Service `Overview` (`With Plan Changes`):** Top **"Planned Work in This Capability"** summary card listing the component's work slices with `Inspect API Changes (N) →` and `Inspect Data Changes →` quick jumps.
  - **Service `Entrypoints` (`With Plan Changes` vs `Without Plan`):** Auto-activates **`Changed in Plan (N)`** filter and selects the first changed endpoint on capability step-out; renders **`+ Added`** (emerald), **`~ Updated`** (amber), and **`- Removed`** (rose + strikethrough) badges on endpoints AND auto-expanded request/response field schemas (`ContractSections`). Toggling **`Without Plan (Current)`** cleanly strips all capability additions/diffs back to the baseline `As-Is` service.
  - **Database `Schema Tables` & `ER Diagram` (`With Plan Changes` vs `Without Plan`):** Preserves capability context when clicking from Service → Database (`Open Database`), displaying humanized `owner` / `Writers` / `Readers` links and `+ Added` / `~ Updated` / `- Removed` table and column diffs.
- **Return Paths:**
  - `← Back to Capability` and native Browser Back (`page.goBack()`) cleanly step through `?state=as-is` ↔ `?state=proposed`, Database → Service, and back to the exact Capability tab and Walkthrough step.
- **Verified:** Light & Dark (`1440×900`) + Narrow (`1024×800`) across `astronomy-shop`, `openfga`, `eshop`, `documenso`, `tell-our-story`, `wordloop-platform`, 2026-12-05 — **0 console errors, 0 page errors, 0 HTTP `>= 400`, 0 blocking defects**.
