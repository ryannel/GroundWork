import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { performance } from "node:perf_hooks";
import zlib from "node:zlib";

export const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const requestStartTimes = new WeakMap<http.ServerResponse, number>();

export function recordRequestStart(res: http.ServerResponse): void {
  requestStartTimes.set(res, performance.now());
}

export function serverTimingHeader(res: http.ServerResponse): Record<string, string> {
  const start = requestStartTimes.get(res);
  if (start === undefined) return {};
  const dur = (performance.now() - start).toFixed(1);
  return { "Server-Timing": `total;dur=${dur}` };
}

export function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
    ...serverTimingHeader(res),
  });
  res.end(body);
}

const evidenceJsonCache = new Map<string, { mtimeMs: number; size: number; value: unknown }>();
const MAX_EVIDENCE_CACHE_ENTRIES = 24;

export function readCachedEvidenceJson<T>(filePath: string): T {
  const stat = fs.statSync(filePath);
  const hit = evidenceJsonCache.get(filePath);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
    evidenceJsonCache.delete(filePath);
    evidenceJsonCache.set(filePath, hit);
    return hit.value as T;
  }
  const raw = filePath.endsWith(".gz")
    ? zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8")
    : fs.readFileSync(filePath, "utf8");
  const value = JSON.parse(raw) as T;
  if (evidenceJsonCache.size >= MAX_EVIDENCE_CACHE_ENTRIES) {
    const oldestKey = evidenceJsonCache.keys().next().value;
    if (oldestKey) evidenceJsonCache.delete(oldestKey);
  }
  evidenceJsonCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, value });
  return value;
}

export function listSubdirNames(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const names: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) names.push(entry.name);
  }
  return names;
}

export function countSubdirs(dir: string): number {
  return listSubdirNames(dir).length;
}

export function isPathInside(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export interface CodeTreeNode {
  readonly name: string;
  readonly path: string;
  readonly kind: "dir" | "file";
  readonly children?: readonly CodeTreeNode[];
}

const TREE_SKIP = new Set([
  ".git", "node_modules", "dist", "build", ".next", ".venv", "venv",
  "__pycache__", "vendor", ".dev", ".groundwork", "target", "tmp", ".DS_Store",
]);

export function readCodeTree(rootDir: string, maxDepth = 2): CodeTreeNode[] {
  const walk = (dir: string, relBase: string, depth: number): CodeTreeNode[] => {
    if (depth > maxDepth || !fs.existsSync(dir)) return [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const filtered = entries
      .filter((e) => !TREE_SKIP.has(e.name) && !e.name.startsWith("."))
      .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1))
      .slice(0, 40);

    return filtered.map((e) => {
      const rel = relBase ? `${relBase}/${e.name}` : e.name;
      if (e.isDirectory()) {
        return {
          name: e.name,
          path: rel,
          kind: "dir",
          children: depth < maxDepth ? walk(path.join(dir, e.name), rel, depth + 1) : [],
        };
      }
      return { name: e.name, path: rel, kind: "file" };
    });
  };
  return walk(rootDir, "", 0);
}
