import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverWorkspaces, loadSpace, openSpaceStore } from "@groundwork/core";
import { serializeEntityDetail } from "../src/entity-detail.js";
import { readCachedEvidenceJson } from "../src/server-utils.js";

const REPO_ROOT = process.cwd();
const ACME_DIR = path.join(REPO_ROOT, "examples", "acme-studios");
const ACME_WORKSPACE = discoverWorkspaces(REPO_ROOT).find((w) => w.id === "workspace:acme-studios")!;

function walkFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

describe("Performance & maintainability guardrails", () => {
  it("serializeEntityDetail returns a single-system slice much smaller than full loadSpace", () => {
    const store = openSpaceStore(ACME_DIR, { sync: true });
    try {
      const slice = serializeEntityDetail({
        spaceDir: ACME_DIR,
        workspace: ACME_WORKSPACE,
        entityId: "system:commerce",
        store,
        readCachedEvidenceJson,
      });
      expect(slice).not.toBeNull();
      const systems = slice!.systems as Array<{ id: string }>;
      expect(systems).toHaveLength(1);
      expect(systems[0]?.id).toBe("system:commerce");
      const entityNames = slice!.entity_names as Record<string, string>;
      expect(Object.keys(entityNames).length).toBeGreaterThan(0);

      // Compare serialized size against a full workspace load
      const fullSpace = loadSpace(ACME_DIR, undefined, { includeHeavyEvidence: false });
      const sliceBytes = Buffer.byteLength(JSON.stringify(slice));
      const fullSystemsBytes = Buffer.byteLength(JSON.stringify(fullSpace.systems));
      expect(sliceBytes).toBeLessThan(fullSystemsBytes);
    } finally {
      store.close();
    }
  }, 15_000);

  it("serializeEntityDetail resolves component, store, and topic slices and returns null for unknown IDs", () => {
    const store = openSpaceStore(ACME_DIR, { sync: true });
    try {
      const storeSlice = serializeEntityDetail({
        spaceDir: ACME_DIR,
        workspace: ACME_WORKSPACE,
        entityId: "store:orders-db",
        store,
        readCachedEvidenceJson,
      });
      expect(storeSlice).not.toBeNull();
      const storeSystems = storeSlice!.systems as Array<{ stores: Array<{ id: string }> }>;
      expect(storeSystems).toHaveLength(1);
      expect(storeSystems[0]?.stores.some((s) => s.id === "store:orders-db")).toBe(true);

      const topicSlice = serializeEntityDetail({
        spaceDir: ACME_DIR,
        workspace: ACME_WORKSPACE,
        entityId: "topic:order-events",
        store,
        readCachedEvidenceJson,
      });
      expect(topicSlice).not.toBeNull();
      const topicSystems = topicSlice!.systems as Array<{ topics: Array<{ id: string }> }>;
      expect(topicSystems[0]?.topics.some((t) => t.id === "topic:order-events")).toBe(true);

      const missing = serializeEntityDetail({
        spaceDir: ACME_DIR,
        workspace: ACME_WORKSPACE,
        entityId: "system:does-not-exist-xyz",
        store,
        readCachedEvidenceJson,
      });
      expect(missing).toBeNull();
    } finally {
      store.close();
    }
  }, 15_000);

  it("UI source never imports main-thread elkjs/lib/elk.bundled.js", () => {
    const uiSrc = path.join(REPO_ROOT, "packages", "ui", "src");
    const files = walkFiles(uiSrc, new Set([".ts", ".tsx"]));
    const offenders = files.filter((file) => {
      const text = fs.readFileSync(file, "utf8");
      return text.includes("elkjs/lib/elk.bundled.js");
    });
    expect(offenders).toEqual([]);
  });

  it("/api/code-tree uses readSpaceConfig instead of full loadSpace", () => {
    const serverSrc = fs.readFileSync(path.join(REPO_ROOT, "packages", "cli", "src", "server.ts"), "utf8");
    const codeTreeIdx = serverSrc.indexOf('pathname === "/api/code-tree"');
    expect(codeTreeIdx).toBeGreaterThan(-1);
    const snippet = serverSrc.slice(codeTreeIdx, codeTreeIdx + 800);
    expect(snippet).toContain("readSpaceConfig(");
    expect(snippet).not.toContain("loadSpace(");
  });
});
