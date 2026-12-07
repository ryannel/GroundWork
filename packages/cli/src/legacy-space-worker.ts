import { parentPort } from "node:worker_threads";
import { gzipSync } from "node:zlib";
import { serializeSpace } from "./server.js";

export interface LegacySpaceJob {
  readonly groundworkRoot: string;
  readonly workspace: string;
  readonly project?: string;
}

export interface EncodedSpace {
  readonly json: Uint8Array;
  readonly gzip: Uint8Array;
}

export interface LegacySpaceWorkerRequest {
  readonly id: number;
  readonly job: LegacySpaceJob;
}

export type LegacySpaceWorkerResponse =
  | { readonly id: number; readonly ok: true; readonly result: EncodedSpace }
  | { readonly id: number; readonly ok: false; readonly error: string };

// Persistent worker loop so @groundwork/core's defaultFileCache stays warm across invalidations.
parentPort!.on("message", (msg: LegacySpaceWorkerRequest) => {
  try {
    const payload = serializeSpace(msg.job.groundworkRoot, msg.job.workspace, msg.job.project, false);
    const json = new TextEncoder().encode(JSON.stringify(payload));
    const gzip = Uint8Array.from(gzipSync(json, { level: 1 }));
    parentPort!.postMessage(
      { id: msg.id, ok: true, result: { json, gzip } } satisfies LegacySpaceWorkerResponse,
      [json.buffer, gzip.buffer],
    );
  } catch (err) {
    parentPort!.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies LegacySpaceWorkerResponse);
  }
});
