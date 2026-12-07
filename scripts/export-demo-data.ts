import fs from "node:fs";
import path from "node:path";
import { diffCapabilitySnapshots, discoverWorkspaces, loadSpace } from "@groundwork/core";
import { serializeCapabilityRevision, serializeSpace } from "../packages/cli/src/server.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const OUT_DIR = path.join(REPO_ROOT, "site/dist/demo/demo-data");
const ALLOWED_WORKSPACES = ["workspace:acme-studios"];

function safeWorkspaceKey(wsId: string, projectId?: string): string {
  const raw = projectId ? `${wsId}__${projectId}` : wsId;
  return raw.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
}

function copyTreeWithHtmlInjection(srcDir: string, dstDir: string, injectHtml: (html: string) => string): void {
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) return;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeWithHtmlInjection(srcPath, dstPath, injectHtml);
    } else if (entry.isFile()) {
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      if (entry.name.toLowerCase().endsWith(".html")) {
        const html = fs.readFileSync(srcPath, "utf8");
        fs.writeFileSync(dstPath, injectHtml(html), "utf8");
      } else {
        fs.copyFileSync(srcPath, dstPath);
      }
    }
  }
}

const STATIC_PROTO_INJECTION = `<style>
  [data-gw-state] { display: none !important; }
  [data-gw-state-active="true"] { display: block !important; }
  button[data-gw-state-active="true"], span[data-gw-state-active="true"], a[data-gw-state-active="true"] { display: inline-flex !important; }
  html[data-gw-xray="1"] [data-gw-region],
  html[data-gw-xray="1"] [data-gw-endpoint],
  html[data-gw-xray="1"] [data-gw-schema] {
    outline: 2px dashed #6366f1 !important;
    outline-offset: 3px;
    position: relative;
  }
  html[data-gw-xray="1"] [data-gw-region]::after,
  html[data-gw-xray="1"] [data-gw-endpoint]::after {
    content: attr(data-gw-endpoint) " " attr(data-gw-schema);
    position: absolute;
    top: -22px;
    left: 0;
    background: #312e81;
    color: #e0e7ff;
    font: 600 10px/1.4 ui-monospace, monospace;
    padding: 2px 6px;
    border-radius: 4px;
    white-space: nowrap;
    max-width: calc(100% - 8px);
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    z-index: 9999;
  }
</style>
<script>
  (function() {
    var params = new URLSearchParams(window.location.search);
    var state = params.get("state") || "default";
    var xray = params.get("xray") === "1" ? "1" : "0";
    document.documentElement.dataset.gwState = state;
    document.documentElement.dataset.gwXray = xray;
    function apply() {
      if (document.body) document.body.dataset.state = state;
      var nodes = document.querySelectorAll("[data-gw-state]");
      for (var i = 0; i < nodes.length; i++) {
        var allowed = (nodes[i].getAttribute("data-gw-state") || "").split(/\\s+/);
        if (allowed.indexOf(state) !== -1) nodes[i].setAttribute("data-gw-state-active", "true");
        else nodes[i].removeAttribute("data-gw-state-active");
      }
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply);
    else apply();
  })();
</script>`;

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT_DIR, "space"), { recursive: true });
fs.mkdirSync(path.join(OUT_DIR, "prototypes"), { recursive: true });
fs.mkdirSync(path.join(OUT_DIR, "revisions"), { recursive: true });
fs.mkdirSync(path.join(OUT_DIR, "capabilities"), { recursive: true });

function injectStaticProtoHelper(html: string): string {
  return html.includes("</head>")
    ? html.replace("</head>", `${STATIC_PROTO_INJECTION}</head>`)
    : html + STATIC_PROTO_INJECTION;
}

const allWorkspaces = discoverWorkspaces(REPO_ROOT);
const selected = ALLOWED_WORKSPACES
  .map((id) => allWorkspaces.find((w) => w.id === id))
  .filter((w): w is NonNullable<typeof w> => Boolean(w));

const enriched = selected.map((ws) => {
  const space = loadSpace(ws.root_dir);
  const payload = serializeSpace(REPO_ROOT, ws.id);
  const key = safeWorkspaceKey(ws.id);

  // Strip local filesystem paths from public demo JSON
  const sanitizedPayload = {
    ...payload,
    workspace: {
      ...payload.workspace,
      root_dir: `examples/${path.basename(ws.root_dir)}`,
    },
  };

  const serialized = JSON.stringify(sanitizedPayload).replaceAll(`${REPO_ROOT}/`, "");
  fs.writeFileSync(
    path.join(OUT_DIR, "space", `${key}.json`),
    serialized,
    "utf8",
  );

  // Copy HTML prototypes with client-side X-Ray + state switcher support
  for (const plan of space.plans) {
    const protoDir = path.join(ws.root_dir, "plans", plan.slug, "design", "prototypes");
    if (!fs.existsSync(protoDir)) continue;
    const outProtoDir = path.join(OUT_DIR, "prototypes", key, plan.slug);
    fs.mkdirSync(outProtoDir, { recursive: true });
    for (const file of fs.readdirSync(protoDir)) {
      if (!file.endsWith(".html")) continue;
      const html = fs.readFileSync(path.join(protoDir, file), "utf8");
      fs.writeFileSync(path.join(outProtoDir, file), injectStaticProtoHelper(html), "utf8");
    }
  }

  // Export v2 capability root + per-revision HTML prototypes, assets, and per-revision JSON payloads
  for (const cap of space.capabilities) {
    const outCapDir = path.join(OUT_DIR, "capabilities", key, cap.slug);
    copyTreeWithHtmlInjection(path.join(cap.dir, "design"), path.join(outCapDir, "design"), injectStaticProtoHelper);
    copyTreeWithHtmlInjection(path.join(cap.dir, "assets"), path.join(outCapDir, "assets"), injectStaticProtoHelper);

    for (const rev of cap.revisions) {
      const revPayload = serializeCapabilityRevision(REPO_ROOT, ws.id, cap.slug, rev.meta.id, {
        against: "base",
      });
      const diffVsAccepted = diffCapabilitySnapshots(cap, rev.snapshot, {
        baseDir: cap.dir,
        targetDir: rev.dir,
      });
      const outRevJsonPath = path.join(OUT_DIR, "revisions", key, cap.slug, `${rev.meta.id}.json`);
      fs.mkdirSync(path.dirname(outRevJsonPath), { recursive: true });
      const revSerialized = JSON.stringify({
        revision: revPayload.revision,
        capability: revPayload.capability,
        diff_vs_base: revPayload.diff,
        diff_vs_accepted: diffVsAccepted,
      }).replaceAll(`${REPO_ROOT}/`, "");
      fs.writeFileSync(outRevJsonPath, revSerialized, "utf8");

      copyTreeWithHtmlInjection(
        path.join(rev.dir, "design"),
        path.join(outCapDir, "revisions", rev.meta.id, "design"),
        injectStaticProtoHelper,
      );
    }
  }

  return {
    ...ws,
    root_dir: `examples/${path.basename(ws.root_dir)}`,
    description: space.config.description ?? "",
    systems_count: space.systems.length,
    components_count: space.systems.reduce((a, s) => a + s.components.length, 0),
    plans_count: space.plans.length,
    repos_count: Object.keys(space.config.repos ?? {}).length,
    project_summaries: [],
  };
});

fs.writeFileSync(
  path.join(OUT_DIR, "workspaces.json"),
  JSON.stringify({ workspaces: enriched }, null, 2),
  "utf8",
);

console.log(`Exported ${enriched.length} public demo workspaces to ${OUT_DIR}`);
