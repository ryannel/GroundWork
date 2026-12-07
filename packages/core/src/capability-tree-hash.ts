import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

const EXCLUDED_TOP_DIRS = new Set(["revisions", "reviews", "assets", ".git", "node_modules", ".groundwork"]);
const EXCLUDED_TOP_FILES = new Set(["revision.yaml", "revision.yml"]);

function toPosix(relPath: string): string {
  return relPath.split(path.sep).join("/");
}

function isIncludedSnapshotFile(relPosix: string): boolean {
  const lower = relPosix.toLowerCase();
  if (EXCLUDED_TOP_FILES.has(lower)) return false;
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return true;
  if (lower.startsWith("design/prototypes/") && lower.endsWith(".html")) return true;
  return false;
}

/**
 * Returns sorted canonical POSIX relative paths of all snapshot files in a capability
 * (or capability revision) directory: all YAML files + `design/prototypes/*.html`,
 * excluding `revision.yaml`, `revisions/`, `reviews/`, and `assets/`.
 */
export function listCapabilitySnapshotFiles(capDir: string): string[] {
  const absDir = path.resolve(capDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) return [];

  const files: string[] = [];
  const walk = (dir: string, isRoot: boolean) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (isRoot && entry.isDirectory() && EXCLUDED_TOP_DIRS.has(entry.name)) continue;
      if (!isRoot && entry.isDirectory() && (entry.name === ".git" || entry.name === "node_modules")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, false);
      } else if (entry.isFile()) {
        const relPosix = toPosix(path.relative(absDir, full));
        if (isIncludedSnapshotFile(relPosix)) {
          files.push(relPosix);
        }
      }
    }
  };

  walk(absDir, true);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return files;
}

/**
 * Computes a deterministic SHA-256 hash over the canonical sorted relative paths
 * and raw contents of all snapshot YAML files + `design/prototypes/*.html`
 * inside `capDir` (excluding `revision.yaml`, `revisions/`, `reviews/`, `assets/`).
 */
export function computeCapabilityTreeSha256(capDir: string): string {
  const absDir = path.resolve(capDir);
  const files = listCapabilitySnapshotFiles(absDir);
  const hash = crypto.createHash("sha256");
  for (const relPosix of files) {
    const full = path.join(absDir, ...relPosix.split("/"));
    hash.update(relPosix, "utf8");
    hash.update("\0", "utf8");
    hash.update(fs.readFileSync(full));
    hash.update("\0", "utf8");
  }
  return hash.digest("hex");
}

/**
 * Returns true if `dirPath` is a `capabilities/<slug>/revisions/<rev-id>` directory
 * whose `revision.yaml` declares `status: superseded` or `status: rejected`.
 * Used to protect archived historical revisions from collateral mutations (id-move, cite reanchor).
 */
export function isArchivedCapabilityRevisionDir(dirPath: string): boolean {
  const parentDir = path.dirname(dirPath);
  if (path.basename(parentDir) !== "revisions") return false;
  const grandParent = path.dirname(parentDir);
  const greatGrandParent = path.dirname(grandParent);
  if (path.basename(greatGrandParent) !== "capabilities") return false;

  const revMetaPath = path.join(dirPath, "revision.yaml");
  if (!fs.existsSync(revMetaPath)) return false;
  try {
    const raw = fs.readFileSync(revMetaPath, "utf8");
    const parsed = yaml.load(raw) as { status?: unknown } | null | undefined;
    if (parsed && typeof parsed === "object") {
      return parsed.status === "superseded" || parsed.status === "rejected";
    }
    return /^\s*status:\s*["']?(superseded|rejected)["']?\s*$/m.test(raw);
  } catch {
    return false;
  }
}
