import { runUnifiedHierarchicalLayout } from "./mapLayoutEngine";
import type { MapLayoutResult, VisibleGraphModel } from "./types";

export interface LayoutWorkerRequest {
  readonly id: number;
  readonly model: VisibleGraphModel;
}

export type LayoutWorkerResponse =
  | { readonly id: number; readonly ok: true; readonly result: MapLayoutResult }
  | { readonly id: number; readonly ok: false; readonly error: string };

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<LayoutWorkerRequest>) => void) | null;
  postMessage: (message: LayoutWorkerResponse) => void;
};

workerScope.onmessage = (event: MessageEvent<LayoutWorkerRequest>) => {
  const { id, model } = event.data;
  try {
    const result = runUnifiedHierarchicalLayout(model);
    workerScope.postMessage({ id, ok: true, result });
  } catch (err) {
    workerScope.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
