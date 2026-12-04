import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { LegacySpaceCache } from "../src/legacy-space-cache.js";

it("encodes legacy views in a worker and deduplicates requests for the same space", async () => {
  const cache = new LegacySpaceCache();
  const job = { groundworkRoot: process.cwd(), workspace: "workspace:acme-studios" };
  try {
    const request = cache.get(job);
    expect(cache.get(job)).toBe(request);
    const result = await request;
    expect(JSON.parse(gunzipSync(result.gzip).toString()).workspace.id).toBe(job.workspace);
    expect(await cache.get(job)).toBe(result);
    cache.invalidate("workspace:another", undefined);
    expect(await cache.get(job)).toBe(result);
    cache.invalidate(job.workspace, undefined);
    expect(await cache.get(job)).not.toBe(result);
  } finally {
    cache.close();
  }
}, 15_000);
