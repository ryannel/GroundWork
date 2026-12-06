import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { IndexJob, IndexResult } from "./index-workspace-worker.js";

export interface IndexedSpace {
  readonly spaceDir: string;
  readonly workspace: string;
  readonly project?: string;
}

export interface IndexState {
  readonly status: "indexing" | "ready" | "error";
  readonly message?: string;
}

interface Slot {
  readonly space: IndexedSpace;
  readonly paths: Set<string>;
  state: IndexState;
  pending: boolean;
  attempts: number;
  due: number;
}

const WORKER_PATH = fileURLToPath(new URL("./index-workspace-worker.ts", import.meta.url));
const EDIT_DEBOUNCE_MS = 250;
const MAX_ATTEMPTS = 3;
const NON_MAP_DIRS = ["plans/", "initiatives/", "capabilities/"] as const;

function isInside(dir: string, file: string): boolean {
  const relative = path.relative(dir, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function workspaceIncludesFile(space: IndexedSpace, file: string): boolean {
  return isInside(space.spaceDir, file) ||
    Boolean(space.project && isInside(path.resolve(space.spaceDir, "../../shared"), file));
}

export function isIndexInput(file: string): boolean {
  return /\.(?:ya?ml|json(?:\.gz)?)$/i.test(file)
    && !file.split(path.sep).some(part => part === ".git" || part === ".groundwork" || part === "node_modules");
}

/** One bounded background writer for the server. Requests never call sync(). */
export class WorkspaceIndexer {
  private readonly slots = new Map<string, Slot>();
  private timer?: ReturnType<typeof setTimeout>;
  private active?: ChildProcess;
  private closed = false;

  constructor(private readonly onPublished: (space: IndexedSpace, state: IndexState, result: IndexResult) => void) {}

  observe(space: IndexedSpace): IndexState {
    const existing = this.slots.get(space.spaceDir);
    if (existing) return existing.state;
    const slot: Slot = {
      space, paths: new Set(), pending: true, attempts: 0,
      due: Date.now(), state: { status: "indexing" },
    };
    this.slots.set(space.spaceDir, slot);
    this.pump();
    return slot.state;
  }

  changed(file: string): void {
    if (!isIndexInput(file)) return;
    for (const slot of this.slots.values()) {
      if (!workspaceIncludesFile(slot.space, file)) continue;
      const relative = path.relative(slot.space.spaceDir, file).split(path.sep).join("/");
      if (NON_MAP_DIRS.some((prefix) => relative.startsWith(prefix))) continue;
      slot.paths.add(relative);
      slot.pending = true;
      slot.attempts = 0;
      slot.due = Date.now() + EDIT_DEBOUNCE_MS;
      slot.state = { status: "indexing" };
    }
    this.pump();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.active?.kill();
    this.slots.clear();
  }

  private pump(): void {
    if (this.closed || this.active) return;
    clearTimeout(this.timer);
    const pending = [...this.slots.values()].filter(slot => slot.pending).sort((a, b) => a.due - b.due);
    const slot = pending[0];
    if (!slot) return;
    const delay = slot.due - Date.now();
    if (delay > 0) {
      this.timer = setTimeout(() => this.pump(), delay);
      return;
    }

    slot.pending = false;
    const verifyPaths = [...slot.paths];
    slot.paths.clear();
    const job: IndexJob = { spaceDir: slot.space.spaceDir, verifyPaths };
    const child = fork(WORKER_PATH, [], { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"] });
    this.active = child;
    let result: IndexResult | undefined;
    child.once("message", (message: IndexResult) => { result = message; });
    child.once("error", error => { result = { ok: false, retry: false, message: error.message }; });
    child.once("close", (code, signal) => {
      this.active = undefined;
      if (this.closed) return;
      const outcome = result ?? { ok: false, retry: false, message: `Index worker exited (${signal ?? code})` };
      if (!outcome.ok && outcome.retry && !slot.pending && ++slot.attempts < MAX_ATTEMPTS) {
        for (const file of verifyPaths) slot.paths.add(file);
        slot.pending = true;
        slot.due = Date.now() + EDIT_DEBOUNCE_MS * slot.attempts;
      }
      slot.state = slot.pending ? { status: "indexing" }
        : outcome.ok ? { status: "ready" }
          : { status: "error", message: outcome.message };
      if (!slot.pending || outcome.ok) this.onPublished(slot.space, slot.state, outcome);
      this.pump();
    });
    child.send(job, error => {
      if (!error) return;
      result = { ok: false, retry: false, message: error.message };
      child.kill();
    });
  }
}
