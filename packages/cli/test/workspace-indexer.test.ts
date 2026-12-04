import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { readIndexedMap } from "@groundwork/core";
import { WorkspaceIndexer } from "../src/workspace-indexer.js";
import type { IndexResult } from "../src/index-workspace-worker.js";

it("publishes indexed topology in the background and scopes updates to the changed workspace", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gw-indexer-"));
  const events: Array<{ workspace: string; result: IndexResult }> = [];
  const indexer = new WorkspaceIndexer((space, _state, result) => events.push({ workspace: space.workspace, result }));
  function setup(id: string) {
    const spaceDir = path.join(root, id);
    const systemDir = path.join(spaceDir, "systems", "payments");
    fs.mkdirSync(systemDir, { recursive: true });
    fs.writeFileSync(path.join(spaceDir, "workspace.yaml"), `schema_version: 1\nid: workspace:${id}\nname: Test\nrepos: {}\n`);
    const file = path.join(systemDir, "system.yaml");
    const write = (name: string) => {
      fs.writeFileSync(file, `id: payments\nname: ${name}\npurpose: Process payments\nmapped: true\n`);
      // Same-sized writes at the same mtime must still be checked when a watcher reports the path.
      fs.utimesSync(file, 1700000000, 1700000000);
    };
    write("Alpha");
    return { space: { spaceDir, workspace: id }, file, write };
  }
  try {
    const first = setup("first");
    const second = setup("second");
    expect(indexer.observe(first.space).status).toBe("indexing");
    expect(indexer.observe(second.space).status).toBe("indexing");
    await expect.poll(() => events.length, { timeout: 12_000 }).toBe(2);
    expect(events.every(e => e.result.ok)).toBe(true);
    expect(readIndexedMap(first.space.spaceDir, { expanded: [] })?.graph.systems[0]?.system.name).toBe("Alpha");

    first.write("Bravo");
    indexer.changed(first.file);
    indexer.changed(first.file);
    // Readers keep seeing the last committed revision while the reindex is pending.
    expect(readIndexedMap(first.space.spaceDir, { expanded: [] })?.graph.systems[0]?.system.name).toBe("Alpha");
    await expect.poll(() => events.length, { timeout: 12_000 }).toBe(3);
    expect(events[2]).toMatchObject({ workspace: "first", result: { ok: true, delta: { revision: 2 } } });
    expect(readIndexedMap(first.space.spaceDir, { expanded: [] })?.graph.systems[0]?.system.name).toBe("Bravo");
    expect(readIndexedMap(second.space.spaceDir, { expanded: [] })?.revision).toBe(1);
  } finally {
    indexer.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 25_000);
