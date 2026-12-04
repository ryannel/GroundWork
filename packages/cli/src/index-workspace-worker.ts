import { mapGraphVersion, openSpaceStore, readIndexedMap, StaleIndexInputsError } from "@groundwork/core";
import type { SyncDelta } from "@groundwork/core";

export interface IndexJob {
  readonly spaceDir: string;
  readonly verifyPaths: readonly string[];
}

export type IndexResult =
  | { readonly ok: true; readonly delta: SyncDelta; readonly overviewVersion?: string }
  | { readonly ok: false; readonly retry: boolean; readonly message: string };

process.once("message", (job: IndexJob) => {
  let result: IndexResult;
  try {
    const store = openSpaceStore(job.spaceDir, { sync: false });
    try {
      const delta = store.sync({
        force: store.getMeta("quality_overview") === undefined && store.getRevision() > 0,
        verifyPaths: new Set(job.verifyPaths),
        deferUnstableInputs: true,
      });
      // Serialize just the delta. The parsed model dies with this process.
      const overview = readIndexedMap(job.spaceDir, { expanded: [] });
      result = { ok: true, delta, overviewVersion: overview ? mapGraphVersion(overview.graph) : undefined };
    } finally {
      store.close();
    }
  } catch (error) {
    result = {
      ok: false,
      retry: error instanceof StaleIndexInputsError || (error as { errcode?: number })?.errcode === 5,
      message: error instanceof Error ? error.message : String(error),
    };
  }
  process.send?.(result, () => process.disconnect());
});
