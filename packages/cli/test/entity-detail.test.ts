import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { discoverWorkspaces, loadSpace, openSpaceStore, type SpaceStore } from "@groundwork/core";
import { resolveCanonicalEntityTarget, serializeEntityDetail } from "../src/entity-detail.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const EXAMPLE_DIR = path.join(REPO_ROOT, "examples", "acme-studios");

describe("entity-detail canonical target resolution", () => {
  let store: SpaceStore;
  let acmeWorkspace: NonNullable<ReturnType<typeof discoverWorkspaces>[number]>;

  beforeAll(() => {
    const workspaces = discoverWorkspaces(REPO_ROOT);
    const found = workspaces.find((w) => w.id === "acme-studios" || w.id === "workspace:acme-studios");
    if (!found) throw new Error("acme-studios example workspace not found");
    acmeWorkspace = found;
    store = openSpaceStore(EXAMPLE_DIR);
    if (store.getStats().entities === 0) {
      store.rebuild(loadSpace(EXAMPLE_DIR));
    }
  });

  afterAll(() => {
    store?.close();
  });

  it("resolves component endpoint, handler, and procedure IDs to their owning component", () => {
    const ep = store.listEntities({ kind: "endpoint", limit: 50 }).find((r) => !r.system_id?.startsWith("external:"));
    expect(ep).toBeDefined();
    const resolvedEp = resolveCanonicalEntityTarget(ep!.id, store);
    expect(resolvedEp?.targetRow.kind).toBe("component");
    expect(resolvedEp?.resolvedTarget).toEqual({
      entity_id: ep!.component_id,
      tab: "entrypoints",
      endpoint: ep!.id,
    });

    const detail = serializeEntityDetail({
      spaceDir: EXAMPLE_DIR,
      workspace: acmeWorkspace,
      entityId: ep!.id,
      store,
      readCachedEvidenceJson: <T,>(p: string) => JSON.parse(fs.readFileSync(p, "utf8")) as T,
    });
    expect(detail).not.toBeNull();
    expect(detail?.resolved_target).toEqual(resolvedEp?.resolvedTarget);
    const systems = detail?.systems as { components: { id: string }[] }[];
    expect(systems.some((s) => s.components.some((c) => c.id === ep!.component_id))).toBe(true);

    const handler = store.listEntities({ kind: "handler", limit: 1 })[0];
    expect(handler).toBeDefined();
    const resolvedHandler = resolveCanonicalEntityTarget(handler!.id, store);
    expect(resolvedHandler?.resolvedTarget).toEqual({
      entity_id: handler!.component_id,
      tab: "entrypoints",
      handler: handler!.id,
    });
  });

  it("loads external entities and resolves external endpoints to their owning external", () => {
    const ext = store.listEntities({ kind: "external", limit: 1 })[0];
    expect(ext).toBeDefined();

    const extDetail = serializeEntityDetail({
      spaceDir: EXAMPLE_DIR,
      workspace: acmeWorkspace,
      entityId: ext!.id,
      store,
      readCachedEvidenceJson: <T,>(p: string) => JSON.parse(fs.readFileSync(p, "utf8")) as T,
    });
    expect(extDetail).not.toBeNull();
    const externals = extDetail?.externals as { id: string }[];
    expect(externals.map((e) => e.id)).toContain(ext!.id);

    const extEp = store
      .listEntities({ kind: "endpoint", limit: 100 })
      .find((r) => r.component_id === ext!.id || r.system_id === ext!.id);
    expect(extEp).toBeDefined();
    const resolved = resolveCanonicalEntityTarget(extEp!.id, store);
    expect(resolved?.targetRow.id).toBe(ext!.id);
    expect(resolved?.resolvedTarget).toEqual({
      entity_id: ext!.id,
      endpoint: extEp!.id,
    });

    const epDetail = serializeEntityDetail({
      spaceDir: EXAMPLE_DIR,
      workspace: acmeWorkspace,
      entityId: extEp!.id,
      store,
      readCachedEvidenceJson: <T,>(p: string) => JSON.parse(fs.readFileSync(p, "utf8")) as T,
    });
    expect(epDetail).not.toBeNull();
    expect((epDetail?.externals as { id: string }[]).map((e) => e.id)).toContain(ext!.id);
  });

  it("resolves store records and topic messages to their owning store/topic", () => {
    const record = store.listEntities({ kind: "record", limit: 1 })[0];
    expect(record).toBeDefined();
    const resolvedRec = resolveCanonicalEntityTarget(record!.id, store);
    expect(resolvedRec?.targetRow.kind).toBe("store");
    expect(resolvedRec?.resolvedTarget.entity_id).toMatch(/^(store|cache):/);
    expect(resolvedRec?.resolvedTarget.table).toBeTruthy();

    const message = store.listEntities({ kind: "message", limit: 1 })[0];
    expect(message).toBeDefined();
    const resolvedMsg = resolveCanonicalEntityTarget(message!.id, store);
    expect(resolvedMsg?.targetRow.kind).toBe("topic");
    expect(resolvedMsg?.resolvedTarget.entity_id).toMatch(/^topic:/);
  });

  it("falls back by prefix for unindexed interface/schema child IDs", () => {
    const comp = store.listEntities({ kind: "component", limit: 1 })[0];
    expect(comp).toBeDefined();
    const slug = comp!.id.replace(/^[^:]+:/, "");
    const resolvedIface = resolveCanonicalEntityTarget(`interface:${slug}/http-v1`, store);
    expect(resolvedIface?.resolvedTarget).toEqual({
      entity_id: comp!.id,
      tab: "entrypoints",
    });
  });
});
