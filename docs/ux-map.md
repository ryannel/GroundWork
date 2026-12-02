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
- **Shows:** Orthogonal ELK map across 7 domains, 12 systems (including 2 unmapped partner stubs), 6 externals, and 1 unassigned legacy store.
- **Questions → Destinations:**
  - "Inspect a system" → Click node → Inspector Drawer (`?select=system%3Acommerce`)
  - "Take me back" → Browser Back closes drawer and restores `#/w/workspace%3Aacme-studios`
- **Verified:** Light & Dark, 2026-12-02.

### Demo — 4-Pillar Plan Studio (`./demo/#/w/workspace%3Aacme-studios/plans/mixed-cart-split-fulfillment`)
- **Shows:** Overview + Review Annotations (local demo persistence), `1. Architecture` (4 surgical ops + Before/Diff/After), `Walkthrough & Flows`, `2. Design` (sandboxed HTML prototype + client-side X-Ray + `default`/`loading`/`error-409` states), `3. Execution` (DAG), `4. Proof` (Given/When/Then tests).
- **Questions → Destinations:**
  - "Test leaving feedback" → Pin Review Note updates list locally (`Demo Reviewer (local)`) with 0 network errors.
  - "Step back across tabs" → Browser Back steps cleanly through `?tab=proof` → `?tab=execution` → `?tab=design`.

### Demo — Flows, Gaps, & Database ER Diagram
- **Shows:** 3 cross-system flows (`/flows`), 24 explicit gaps including 2 unmapped stubs + 1 unowned store (`/gaps`), and `store:orders-db` Schema & ER Diagram with FK relationship (`order_lines.order_id → orders.id`).

### Remaining Polish Items (Tracked for Next Pass)
- Card titles inside `.section-card:has(.gw-table)` scroll horizontally along with wide tables on `3. Execution` / `4. Proof` (wrap `<table className="gw-table">` in a dedicated scroll container if sticky headings are desired).
- Plan Studio sub-nav tab bar on narrow container widths (`~770px`).
