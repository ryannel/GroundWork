# Scanner improvements from a workspace-wide modelling pass

The biggest improvement is to distinguish **what a component serves** from **what its files describe**. The write sync promoted 429 contracts and 26 screens and created 527 handlers after the source review. Most of those additions recreated copied client contracts, unmounted route fragments, retired spec entries or helper files. In several cases the generated steps were labelled `traced` even though they assigned writes to an unrelated store. Those errors cost more to untangle than a clearly reported gap.

## First priority: ownership and repeatable sync

| Opportunity | What the scanner or sync should do | Regression fixture |
| --- | --- | --- |
| Classify API declarations before promotion | Record whether a declaration is a served interface, an outbound client contract, a mock/test fixture, or spec-only with no confirmed implementation. Use evidence from server registration, stub construction, generated client configuration and deployable roots. Do not infer server ownership solely from a `.proto`, OpenAPI or GraphQL file. | One workspace with an implemented route, a retired route in a local spec, a client protobuf and a test stub defining the same method. Only the implemented route gets an inbound handler. The client contract remains discoverable as outbound evidence. |
| Resolve the deployed route, not each router fragment | Follow Express `use`, nested Go router groups, and Spring interface and implementation annotations. Combine mount prefixes, preserve feature or environment guards, and treat runtime middleware and router mounting differently from terminal request handlers. Keep the source locations for both the mount and the implementation. | A nested route mounted under `/api/v1` yields one canonical endpoint, not `ANY /api`, `GET /`, and a full-path endpoint. A development-only mount is labelled as such. |
| Make repeated sync converge | Keep scanner observations separate from reviewed model entities. A repeat sync must not re-promote the same client/mock declaration or duplicate an already modelled route because the scanner found a shorter alias. Emit a per-addition source and reason in the preview so reviewers can distinguish a new runtime surface from a rediscovered observation. | Run write sync twice on a curated mixed-source workspace. The second run adds no contracts, screens, handlers or procedures and preserves existing typed steps. |

These changes likely start in `packages/scanner/src/declarative.ts`, the route extractors, `packages/core/src/binding.ts` and `packages/core/src/handlers-brief.ts`. The ownership decision should be shared between coverage reporting and sync, not inferred separately by each.

## Second priority: trustworthy deterministic traces

- **Resolve the receiver before assigning an effect.** Infer a store write from a resolved repository, driver or client and its entity mapping. A collection operation such as `result.Remove` is in-memory, and an ambiguous `Save` must not fall back to the first store record in the system. Keep uncertain calls in the brief with their receiver, symbol and source span. Test the same method name on a list, a cache and a repository alongside an unrelated store.
- **Separate message channels from configuration syntax.** Resolve Kafka topic aliases, Spring property expressions and constant-backed routing where the value is available. Preserve an unresolved expression and its location when it is not. A property placeholder, event-secret setting or fragment such as `#{` is not a topic. For persistence, distinguish the physical collection from the document types mapped into it.
- **Follow common framework wrappers and explicit branches.** Follow registered handlers through shared middleware, dependency injection, React Query wrappers and generated SDK methods when the identity is unambiguous. Preserve source-proven terminal paths, such as a cache hit, redirect or skipped operation. Keep conditional activation as a condition, not an unconditional graph edge. Classify dataflow and reachability as unknown when analysis cannot prove them.
- **Use actual UI entrypoints to identify screens.** Prefer Next.js route conventions and React Router registrations over the presence of a file under `pages/`. Hooks, reducers, schemas, fixtures and reusable components can still appear in a screen’s blueprint without being promoted to routes. Extract loading/error/empty branches, event bindings and known navigation from JSX as evidence for the LLM.

## Make the LLM baseline easier to trust

- Emit a repo-root file, package root and bounded line span on each observation. Match through the component’s declared code home first. Re-anchor only to a unique file when the original path was package-relative. Verify both ends of a citation range. The workspace-relative checkout lookup was fixed during this pass. Repo-root citation provenance is still worth addressing in the scanner and sync output.
- Separate internal package dependencies, configuration-only base URLs, declared client operations, observed runtime calls and source-traced calls in the gap ledger. They are different kinds of evidence. A configured URL or a copied SDK specification should not look like dozens of verified missing runtime calls. Keep genuine unresolved destinations visible with the exact source location and what was insufficient to resolve them.
- Track precision as well as coverage. For the regression corpus, report false inbound promotions, duplicate routes, wrong-store effects, invalid citations and additions on a second sync. Keep business responsibilities, invariants, appropriate data classifications and genuinely cross-system journeys for human or LLM review.

**Suggested first implementation:** ship the mixed-source ownership fixture and repeat-sync test together. This gives the scanner a concrete acceptance test and stops it from undoing reviewed work while deeper call-graph precision improves.

## Checking scan completeness

Run `groundwork workspace check <workspace> --json` to see the number of findings by code in `scanner_findings_by_code`. Use `groundwork map gaps --workspace <workspace> --axis scanner` to see individual findings. Add `--blocking` to investigate failures that prevent a completeness claim.

| Finding | What to check |
| --- | --- |
| Missing, unreadable or mixed-generation evidence | Inspect the repository pin and the named artifact. Refresh the repository. An empty inventory from a successful scan is assessed separately. |
| No observed API connections | Check the service’s assigned code home and whether it receives requests, calls another service, or runs only in the background. This advisory requires scanned source. A modelled or detected job or subscription can explain the absence of an HTTP API. |
| No observed inbound or outbound API | Inspect the startup file or the cited client configuration. Package-level warnings use evidence of an API host or client, so an ordinary library need not expose an endpoint. |
| Dynamic calls, unresolved mounts or unresolved channel names | Inspect the cited registration, call or settings. The evidence can establish that a call exists while leaving its deployed destination unknown. |
| Partial syntax-tree coverage | Inspect the reported files for unsupported syntax or parser recovery. Other files in the package can still yield valid traces. |
| Endpoint cites a router mount | Check whether a terminal route also serves the modelled path. Review references to the existing endpoint before changing its ID or removing it. |

For a scanner regression, capture both the source that should produce a result and a plausible source that should be excluded. Assert the exact promotions, citations and unresolved observations. Run write sync twice and compare the resulting model, including reviewed steps and shared procedures. A quiet repeat sync measures convergence. Correctness still depends on checking the first sync against the source.

## Finding layers

The CLI and the Completeness & Gaps page use the same ledger. `workspace check <ws> --json` reports total and blocking counts in `by_layer`. Use `map gaps --workspace <ws> --layer warning` to investigate one layer. The blocking flag answers whether a finding prevents completion. The layer describes the work needed.

| Layer | Resolution |
| --- | --- |
| `scanner_error` | Repair an unreadable or incomplete scan, or demonstrate that extraction now preserves a field declared in source. |
| `warning` | Investigate an unusual observation. For a service with no observed callers, check gateways and consumers beyond the workspace. A cited verified exception can record a legitimate case. |
| `semantic` | Read source and tests to describe responsibilities, invariants, handler behaviour or data meaning. Full-depth components can record an explicit empty invariants list after review. |
| `maintenance` | Fix routine workspace issues such as broken references, stale citations or unapplied deterministic model changes. |

The counts are findings. A scaffold status and an empty handler body can produce two findings on one handler.
