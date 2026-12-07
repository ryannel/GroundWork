import ELK from "elkjs/lib/elk-api.js";
import ElkWorker from "elkjs/lib/elk-worker.min.js?worker";

type ElkInstance = InstanceType<typeof ELK>;

let sharedElk: ElkInstance | null = null;

/**
 * Returns a shared, lazily-initialized ELK instance backed by a Web Worker.
 * Avoids pulling the 1.4 MB `elk.bundled.js` into the main UI bundle or blocking
 * the main thread during graph layout.
 */
export function getSharedElk(): ElkInstance {
  if (!sharedElk) {
    sharedElk = new ELK({ workerFactory: () => new ElkWorker() });
  }
  return sharedElk;
}
