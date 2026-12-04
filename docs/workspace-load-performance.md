# Workspace load performance

The live map reads the committed workspace index through `GET /api/map`. An
overview contains system and external labels, child counts, unassigned assets,
and aggregated relationships. It contains no handlers, repository inventories,
or call graphs. Pass `expand` for the systems being examined. A `select`
parameter lets a direct link resolve a component or asset to its owning system.
The browser puts a limit on the number of systems expanded at once.

One background indexer per server coalesces file changes and runs one writer at
a time. The HTTP path opens the index read-only. It reads a consistent snapshot
from one SQLite transaction, and continues serving the last committed graph
during reindexing. A workspace without an index shows its authored system
catalogue and an indexing state. Scoped `map.index` events carry the published
overview version, so an unchanged overview is not fetched or laid out again.
The canvas runs ELK layout in a browser worker.

The map inspector, live command palette and quality view query the index on
demand. Rich entity, flow and plan views still use the legacy workspace
projection for compatibility. That projection is encoded in a separate worker with a bounded
cache. It is not a fallback for the live map. The static demo uses its packaged
snapshot.

## Regression checks

- The map projection tests exercise 34- and 68-system fixtures, including
  distinct components, a high-fan-out hub and embedded detail that must not be
  sent to the map. The overview budget is 100 KiB compressed at 2×.
- The background indexer test checks first publication, coalescing, a same-size
  edit with the same timestamp, last-good reads, and workspace isolation.
- When measuring in a browser, start the server with an existing index, load
  the map in a fresh tab, and wait until cards can be selected and the canvas
  can be panned. Inspect requests before the first interaction. A plain map
  open should not request `/api/space`, component evidence, or quality rows.
  Measure first-ever indexing separately from restart-with-index performance.
