import { Worker } from "node:worker_threads";
import type {
  EncodedSpace,
  LegacySpaceJob,
  LegacySpaceWorkerRequest,
  LegacySpaceWorkerResponse,
} from "./legacy-space-worker.js";

const WORKER_URL = new URL("./legacy-space-worker.ts", import.meta.url);
const MAX_CACHE_BYTES = 128 * 1024 * 1024;

function cacheKey(workspace: string, project: string | undefined): string {
  return JSON.stringify([workspace, project]);
}

/** Compatibility for rich views while they migrate to indexed projections.
 * Keeps synchronous YAML/evidence work off the HTTP event loop in a persistent
 * worker so IncrementalFileCache stays warm across invalidations. */
export class LegacySpaceCache {
  private readonly cache = new Map<string, EncodedSpace>();
  private readonly pending = new Map<string, Promise<EncodedSpace>>();
  private readonly inflight = new Map<number, { resolve: (v: EncodedSpace) => void; reject: (e: Error) => void }>();
  private nextRequestId = 1;
  private cacheBytes = 0;
  private queue = Promise.resolve();
  private worker?: Worker;
  private closed = false;

  get(job: LegacySpaceJob): Promise<EncodedSpace> {
    const key = cacheKey(job.workspace, job.project);
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return Promise.resolve(cached);
    }
    const existing = this.pending.get(key);
    if (existing) return existing;

    const pending = this.queue.then(() => this.run(job)).then(result => {
      if (this.pending.get(key) === pending) this.remember(key, result);
      return result;
    }).finally(() => {
      if (this.pending.get(key) === pending) this.pending.delete(key);
    });
    this.pending.set(key, pending);
    this.queue = pending.then(() => {}, () => {});
    return pending;
  }

  invalidate(workspace: string, project: string | undefined): void {
    const key = cacheKey(workspace, project);
    const previous = this.cache.get(key);
    if (previous) this.cacheBytes -= previous.json.byteLength + previous.gzip.byteLength;
    this.cache.delete(key);
    this.pending.delete(key);
  }

  close(): void {
    this.closed = true;
    this.cache.clear();
    this.pending.clear();
    this.cacheBytes = 0;
    this.rejectInflight(new Error("Workspace server is shutting down"));
    const w = this.worker;
    this.worker = undefined;
    void w?.terminate();
  }

  private remember(key: string, value: EncodedSpace): void {
    const bytes = value.json.byteLength + value.gzip.byteLength;
    if (bytes > MAX_CACHE_BYTES) return;
    while (this.cacheBytes + bytes > MAX_CACHE_BYTES) {
      const oldest = this.cache.entries().next().value;
      if (!oldest) break;
      this.cache.delete(oldest[0]);
      this.cacheBytes -= oldest[1].json.byteLength + oldest[1].gzip.byteLength;
    }
    this.cache.set(key, value);
    this.cacheBytes += bytes;
  }

  private rejectInflight(err: Error): void {
    for (const entry of this.inflight.values()) {
      entry.reject(err);
    }
    this.inflight.clear();
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(WORKER_URL, { execArgv: ["--import", "tsx"] });
    worker.unref();
    worker.on("message", (msg: LegacySpaceWorkerResponse) => {
      const entry = this.inflight.get(msg.id);
      if (!entry) return;
      this.inflight.delete(msg.id);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error));
    });
    worker.on("error", err => {
      if (this.worker === worker) this.worker = undefined;
      this.rejectInflight(err instanceof Error ? err : new Error(String(err)));
    });
    worker.on("exit", code => {
      if (this.worker === worker) this.worker = undefined;
      if (this.inflight.size > 0) {
        this.rejectInflight(new Error(`Workspace snapshot worker exited (${code})`));
      }
    });
    this.worker = worker;
    return worker;
  }

  private run(job: LegacySpaceJob): Promise<EncodedSpace> {
    if (this.closed) return Promise.reject(new Error("Workspace server is shutting down"));
    return new Promise((resolve, reject) => {
      const worker = this.ensureWorker();
      const id = this.nextRequestId++;
      this.inflight.set(id, { resolve, reject });
      worker.postMessage({ id, job } satisfies LegacySpaceWorkerRequest);
    });
  }
}
