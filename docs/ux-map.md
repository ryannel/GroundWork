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
