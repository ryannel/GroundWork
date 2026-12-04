import { parentPort, workerData } from "node:worker_threads";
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

const job = workerData as LegacySpaceJob;
const payload = serializeSpace(job.groundworkRoot, job.workspace, job.project, false);
const json = new TextEncoder().encode(JSON.stringify(payload));
const gzip = Uint8Array.from(gzipSync(json, { level: 1 }));
parentPort!.postMessage({ json, gzip } satisfies EncodedSpace, [json.buffer, gzip.buffer]);
