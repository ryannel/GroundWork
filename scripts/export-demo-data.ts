import fs from "node:fs";
import path from "node:path";
import { discoverWorkspaces, loadSpace } from "@groundwork/core";
import { serializeSpace } from "../packages/cli/src/server.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const OUT_DIR = path.join(REPO_ROOT, "site/dist/demo/demo-data");
const ALLOWED_WORKSPACES = ["workspace:acme-studios"];

function safeWorkspaceKey(wsId: string, projectId?: string): string {
  const raw = projectId ? `${wsId}__${projectId}` : wsId;
  return raw.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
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
      let html = fs.readFileSync(path.join(protoDir, file), "utf8");
      html = html.includes("</head>")
        ? html.replace("</head>", `${STATIC_PROTO_INJECTION}</head>`)
        : html + STATIC_PROTO_INJECTION;
      fs.writeFileSync(path.join(outProtoDir, file), html, "utf8");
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
