import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SITE_SRC = path.join(REPO_ROOT, "site");
const SITE_DIST = path.join(REPO_ROOT, "site/dist");
const DEMO_DIST = path.join(SITE_DIST, "demo");
const UI_DIST = path.join(REPO_ROOT, "packages/ui/dist");

console.log("1/3 Building Groundwork UI in static demo mode...");
execFileSync("npm", ["--workspace", "@groundwork/ui", "run", "build"], {
  cwd: REPO_ROOT,
  stdio: "inherit",
  env: { ...process.env, VITE_STATIC_DEMO: "true" },
});

console.log("2/3 Assembling static site in site/dist/...");
fs.rmSync(SITE_DIST, { recursive: true, force: true });
fs.mkdirSync(DEMO_DIST, { recursive: true });
for (const entry of fs.readdirSync(SITE_SRC, { withFileTypes: true })) {
  if (entry.name === "dist") continue;
  const srcPath = path.join(SITE_SRC, entry.name);
  const destPath = path.join(SITE_DIST, entry.name);
  if (entry.isDirectory()) {
    fs.cpSync(srcPath, destPath, { recursive: true });
  } else {
    fs.copyFileSync(srcPath, destPath);
  }
}
fs.copyFileSync(path.join(REPO_ROOT, "packages/ui/public/favicon.svg"), path.join(SITE_DIST, "favicon.svg"));
fs.cpSync(UI_DIST, DEMO_DIST, { recursive: true });
fs.writeFileSync(path.join(SITE_DIST, ".nojekyll"), "", "utf8");

console.log("3/3 Exporting public demo workspace (Acme Studios)...");
execFileSync("npx", ["tsx", "scripts/export-demo-data.ts"], {
  cwd: REPO_ROOT,
  stdio: "inherit",
});

console.log(`\nStatic site ready at ${SITE_DIST}`);
