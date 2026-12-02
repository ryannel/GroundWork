import fs from "node:fs";
import yaml from "js-yaml";
import type { SurfaceRecord } from "@groundwork/schema";

const IGNORE_URL_HOST_RX = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|schemas\.|www\.w3\.org|json-schema\.org|example\.(?:com|org))/i;
const SERVICE_URL_KEY_RX = /(?:url|endpoint|uri|host|base_?url|api|service|webhook|broker)/i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function extractUrlOutbound(
  keyName: string,
  val: string,
  relFile: string,
  pkgRoot: string,
  extractor: string,
  seen: Set<string>,
  out: SurfaceRecord[],
): void {
  const trimmed = val.trim();
  if (!/^https?:\/\/[a-zA-Z0-9._-]+/i.test(trimmed)) return;
  if (trimmed.includes("{{") || trimmed.includes("${")) return;
  let host = "";
  let pathname = "/";
  try {
    const u = new URL(trimmed);
    host = u.host;
    pathname = u.pathname || "/";
  } catch {
    return;
  }
  if (!host || IGNORE_URL_HOST_RX.test(host)) return;
  const dedupeKey = `${host}|${pathname}`;
  if (seen.has(dedupeKey)) return;
  seen.add(dedupeKey);

  out.push({
    surface_id: `outbound:HTTP:${host}${pathname}@${relFile}`,
    kind: "outbound_call",
    facet: "outbound_calls",
    package_root: pkgRoot,
    denominator: "declarative_spec",
    extractor,
    file: relFile,
    symbol: keyName,
    details: {
      method: "HTTP",
      path: pathname,
      host,
      url: trimmed,
      config_key: keyName,
    },
  });
}

function collectK8sEnvUrls(
  obj: unknown,
  relFile: string,
  pkgRoot: string,
  seen: Set<string>,
  out: SurfaceRecord[],
  depth = 0,
): void {
  if (depth > 8 || !obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (isRecord(item) && typeof item.name === "string" && typeof item.value === "string") {
        if (SERVICE_URL_KEY_RX.test(item.name)) {
          extractUrlOutbound(item.name, item.value, relFile, pkgRoot, "k8s-env-url", seen, out);
        }
      } else {
        collectK8sEnvUrls(item, relFile, pkgRoot, seen, out, depth + 1);
      }
    }
    return;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof v === "string" && SERVICE_URL_KEY_RX.test(k)) {
      extractUrlOutbound(k, v, relFile, pkgRoot, "k8s-config-url", seen, out);
    } else if (v && typeof v === "object") {
      collectK8sEnvUrls(v, relFile, pkgRoot, seen, out, depth + 1);
    }
  }
}

/**
 * Extracts Kubernetes `CronJob` schedules (`job` surfaces with `cron`) and service URL
 * environment variables (`outbound_call` surfaces) from K8s manifests and Helm values files.
 */
export function extractK8sAndHelmSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8");
  } catch {
    return [];
  }

  // Fast pre-check so we don't YAML-parse unrelated files
  const looksLikeK8s = /\bapiVersion\s*:/.test(raw) && /\bkind\s*:/.test(raw);
  const looksLikeHelmValues = /(?:^|\/)values(?:[.-][a-zA-Z0-9_-]+)?\.ya?ml$/i.test(relFile);
  if (!looksLikeK8s && !looksLikeHelmValues) return [];

  let docs: unknown[] = [];
  try {
    docs = yaml.loadAll(raw);
  } catch {
    return [];
  }

  const surfaces: SurfaceRecord[] = [];
  const seenUrls = new Set<string>();

  for (const doc of docs) {
    if (!isRecord(doc)) continue;

    if (looksLikeK8s && typeof doc.kind === "string") {
      const kind = doc.kind;
      const meta = isRecord(doc.metadata) ? doc.metadata : undefined;
      const name = typeof meta?.name === "string" ? meta.name : undefined;
      const spec = isRecord(doc.spec) ? doc.spec : undefined;

      if (kind === "CronJob" && name) {
        const schedule = typeof spec?.schedule === "string" ? spec.schedule.trim() : undefined;
        surfaces.push({
          surface_id: `job:${name}`,
          kind: "job",
          facet: "jobs",
          package_root: pkgRoot,
          denominator: "declarative_spec",
          extractor: "k8s-cronjob",
          file: relFile,
          symbol: name,
          details: {
            name,
            ...(schedule ? { cron: schedule } : {}),
          },
        });
      }

      if (kind === "Deployment" || kind === "StatefulSet" || kind === "CronJob" || kind === "Job" || kind === "ConfigMap") {
        collectK8sEnvUrls(doc, relFile, pkgRoot, seenUrls, surfaces);
      }
    } else if (looksLikeHelmValues) {
      collectK8sEnvUrls(doc, relFile, pkgRoot, seenUrls, surfaces);
    }
  }

  return surfaces;
}
