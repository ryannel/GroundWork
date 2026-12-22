import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { PackageRoot, ScanIssue, SurfaceRecord } from "@groundwork/schema";
import { inferTargetServiceFromUrlAndKey, NON_SERVICE_CONFIG_KEY_RX } from "./declarative-config.js";
import { resolvePackageRoot } from "./package-roots.js";
import {
  classifyCloudStorageHost,
  classifyStorageConnection,
  storageDetailsFields,
} from "./storage-classifier.js";

const IGNORE_URL_HOST_RX = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|opensearch|elasticsearch|solr|mongodb|mongo|redis|postgres|postgresql|mysql|mariadb|rabbitmq|kafka|zookeeper|localstack|azurite|mitmproxy|schemas\.|www\.w3\.org|json-schema\.org|example\.(?:com|org)|github\.com|raw\.githubusercontent\.com|login\.microsoftonline\.com|sts\.windows\.net|graph\.microsoft\.com|kubernetes\.default\.svc|observability-receiver\.|elastic-cloud\.|(?:[a-z0-9-]+\.)*(?:jaeger|zipkin|otel|opentelemetry|prometheus|grafana|alloy|loki|tempo|datadog|newrelic|sentry)[a-z0-9-]*\.|[a-z0-9-]+\.(?:monitoring|observability)\.svc\b)/i;
const SERVICE_URL_KEY_RX = /(?:url|endpoint|uri|host|base_?url|base_?path|api|service|webhook|broker|facade|backend|gateway|subgraph|router|downstream|upstream)/i;
const IGNORED_YAML_PATH_RX = /(?:^|\/)(?:\.github|tests?|__tests__|fixtures?|mocks?|docs?|node_modules|integration-test)\//i;
const IGNORED_YAML_FILE_RX = /(?:^|\/)(?:chart|mkdocs|renovate|dependabot|codecov|pre-commit|catalog-info)\.ya?ml$/i;
const COMPOSE_FILE_RX = /(?:^|\/)(?:docker-)?compose(?:[.-][a-z0-9._-]+)?\.ya?ml$/i;
const HELM_RELEASE_PATH_RX = /(?:^|\/)(?:helm-releases|helm-envs|releases|environments|envs|overlays?|deploy|deployments|apps|services|kustomize)\//i;
const GENERIC_DIR_SEGMENTS = new Set([
  "azure", "aws", "gcp", "k8s", "kubernetes", "helm", "helm-releases", "helm-envs", "helm-base",
  "releases", "overlays", "base", "environments", "envs", "charts", "templates", "config", "configs",
  "deployments", "services", "apps", "manifests", "clusters", "namespaces", "shared", "common",
  "weu-prod", "weu-production", "weu-dev", "weu-development", "weu-qa", "weu-staging", "weu-stage",
  "prod", "production", "staging", "stage", "dev", "development", "qa", "test", "local", "ecp",
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function normalizeServiceSlug(raw: string): string | undefined {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^.*\//, "") // strip container registry prefix
    .replace(/:.*$/, "") // strip image tag
    .replace(/-(?:configmap|config|cm|deployment|deploy|service|svc|env|secrets?|values|base|overlay|ecp)$/i, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (cleaned.length < 3 || GENERIC_DIR_SEGMENTS.has(cleaned)) return undefined;
  return cleaned;
}

function inferSourceService(doc: Record<string, unknown>, relFile: string): string | undefined {
  // 1. Helm release `image.repository` (e.g. ghcr.io/volvo-cars/graphql-federation/environmental-dgs)
  if (isRecord(doc.image) && typeof doc.image.repository === "string") {
    const slug = normalizeServiceSlug(doc.image.repository);
    if (slug) return slug;
  }
  // 2. K8s Deployment/StatefulSet/Job container image or metadata labels/name
  if (isRecord(doc.metadata)) {
    const labels = isRecord(doc.metadata.labels) ? doc.metadata.labels : undefined;
    const labelName =
      (typeof labels?.["app.kubernetes.io/name"] === "string" && labels["app.kubernetes.io/name"]) ||
      (typeof labels?.app === "string" && labels.app);
    if (labelName) {
      const slug = normalizeServiceSlug(labelName);
      if (slug) return slug;
    }
    if (typeof doc.metadata.name === "string") {
      const slug = normalizeServiceSlug(doc.metadata.name);
      if (slug) return slug;
    }
  }
  // 3. Top-level `name` (e.g. helm release descriptor)
  if (typeof doc.name === "string") {
    const slug = normalizeServiceSlug(doc.name);
    if (slug) return slug;
  }
  // 4. Meaningful parent directory segment in relFile (walk from nearest parent upward)
  const parts = relFile.replace(/\\/g, "/").split("/");
  for (let i = parts.length - 2; i >= 0; i--) {
    const seg = parts[i]!.toLowerCase();
    if (GENERIC_DIR_SEGMENTS.has(seg) || /^(?:weu|neu|eus|wus|ap|cn)-[a-z0-9-]+$/.test(seg)) continue;
    const slug = normalizeServiceSlug(seg);
    if (slug) return slug;
  }
  return undefined;
}

const K8S_STORAGE_SIGNAL_RX =
  /(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|sqlserver|mssql|jdbc:|r2dbc:|rediss?|valkeys?|s3a?|gs):\/\/|AccountEndpoint\s*=|DefaultEndpointsProtocol\s*=|\.(?:mongodb\.net|cosmos\.azure\.com|documents\.azure\.com|docdb(?:-elastic)?\.[a-z0-9-]+\.amazonaws\.com|rds\.amazonaws\.com|database\.windows\.net|database\.azure\.com|redis\.cache\.windows\.net|cache\.amazonaws\.com|blob\.core\.windows\.net|table\.core\.windows\.net|snowflakecomputing\.com|neon\.tech|psdb\.cloud|upstash\.io)\b/i;

function extractK8sStorageConnection(
  keyName: string,
  val: string,
  relFile: string,
  pkgRoot: string,
  sourceService: string | undefined,
  seen: Set<string>,
  out: SurfaceRecord[],
): boolean {
  const trimmed = val.trim();
  if (!trimmed || trimmed.includes("{{") || trimmed.includes("${")) return false;
  if (/^(?:amqps?|sb):\/\//i.test(trimmed)) return false;
  if (!K8S_STORAGE_SIGNAL_RX.test(trimmed)) return false;

  const cls = classifyStorageConnection(trimmed, keyName);
  if (!cls) return false;

  const tbl =
    (cls.database ??
      cls.account_host?.split(".")[0] ??
      keyName.replace(/(?:_?(?:uri|url|connection_?string|conn_?str|endpoint|host|dsn))$/i, "")) ||
    cls.store_kind;
  const dedupeKey = `store|${sourceService ?? ""}|${tbl.toLowerCase()}|${cls.store_kind}`;
  if (seen.has(dedupeKey)) return true;
  seen.add(dedupeKey);

  out.push({
    surface_id: `table:${tbl}`,
    kind: "table",
    facet: "stores",
    package_root: pkgRoot,
    denominator: "declarative_spec",
    extractor: "k8s-store-connection",
    file: relFile,
    symbol: keyName,
    details: {
      table: tbl,
      config_key: keyName,
      ...(sourceService ? { source_service: sourceService } : {}),
      ...storageDetailsFields(cls),
      ...(cls.database && cls.database !== tbl ? { database: cls.database } : {}),
    },
  });
  return true;
}

function extractUrlOutbound(
  keyName: string,
  val: string,
  relFile: string,
  pkgRoot: string,
  extractor: string,
  sourceService: string | undefined,
  seen: Set<string>,
  out: SurfaceRecord[],
): void {
  const trimmed = val.trim();
  if (extractK8sStorageConnection(keyName, trimmed, relFile, pkgRoot, sourceService, seen, out)) {
    return;
  }
  if (!/^https?:\/\/[a-zA-Z0-9._-]+/i.test(trimmed)) return;
  if (trimmed.includes("{{") || trimmed.includes("${")) return;
  if (NON_SERVICE_CONFIG_KEY_RX.test(keyName)) return;
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return;
  }
  const host = u.host;
  const pathname = u.pathname || "/";
  if (!host || IGNORE_URL_HOST_RX.test(u.hostname)) return;
  if (classifyCloudStorageHost(u.hostname)) return;
  const targetService = inferTargetServiceFromUrlAndKey(u, keyName);
  const dedupeKey = `${sourceService ?? ""}|${host}|${pathname}|${keyName.toLowerCase()}`;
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
      ...(sourceService ? { source_service: sourceService } : {}),
      ...(targetService ? { target_service: targetService } : {}),
    },
  });
}

function collectK8sEnvUrls(
  obj: unknown,
  relFile: string,
  pkgRoot: string,
  extractor: string,
  sourceService: string | undefined,
  seen: Set<string>,
  out: SurfaceRecord[],
  depth = 0,
): void {
  if (depth > 12 || !obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (typeof item === "string") {
        // Kustomization configMapGenerator literals: "KEY=https://..."
        const eqIdx = item.indexOf("=");
        if (eqIdx > 0) {
          const k = item.slice(0, eqIdx).trim();
          const v = item.slice(eqIdx + 1).trim();
          if (SERVICE_URL_KEY_RX.test(k) || K8S_STORAGE_SIGNAL_RX.test(v)) {
            extractUrlOutbound(k, v, relFile, pkgRoot, extractor, sourceService, seen, out);
          }
        }
      } else {
        collectK8sEnvUrls(item, relFile, pkgRoot, extractor, sourceService, seen, out, depth + 1);
      }
    }
    return;
  }
  const rec = obj as Record<string, unknown>;
  if (typeof rec.name === "string" && typeof rec.value === "string") {
    if (SERVICE_URL_KEY_RX.test(rec.name) || K8S_STORAGE_SIGNAL_RX.test(rec.value)) {
      extractUrlOutbound(rec.name, rec.value, relFile, pkgRoot, "k8s-env-url", sourceService, seen, out);
    }
    return;
  }
  for (const [k, v] of Object.entries(rec)) {
    if (typeof v === "string") {
      if (SERVICE_URL_KEY_RX.test(k) || K8S_STORAGE_SIGNAL_RX.test(v)) {
        extractUrlOutbound(k, v, relFile, pkgRoot, extractor, sourceService, seen, out);
      } else if (
        /https?:\/\/[a-zA-Z0-9._-]+/i.test(v) &&
        (/(?:\.ya?ml|\.json|\.properties|\.conf|\.env)$/i.test(k) || v.trimStart().startsWith("{"))
      ) {
        try {
          const parsed = yaml.load(v);
          if (parsed && typeof parsed === "object") {
            collectK8sEnvUrls(parsed, relFile, pkgRoot, extractor, sourceService, seen, out, depth + 1);
          }
        } catch {
          // Fallback: scan KEY=https://... lines inside embedded properties/env blobs
          for (const line of v.split(/\r?\n/)) {
            const eqIdx = line.indexOf("=");
            if (eqIdx > 0) {
              const pk = line.slice(0, eqIdx).trim();
              const pv = line.slice(eqIdx + 1).trim();
              if (SERVICE_URL_KEY_RX.test(pk)) {
                extractUrlOutbound(pk, pv, relFile, pkgRoot, extractor, sourceService, seen, out);
              }
            }
          }
        }
      }
    } else if (v && typeof v === "object") {
      collectK8sEnvUrls(v, relFile, pkgRoot, extractor, sourceService, seen, out, depth + 1);
    }
  }
}

function extractComposeSurfaces(
  doc: Record<string, unknown>,
  relFile: string,
  pkgRoot: string,
  seenUrls: Set<string>,
  out: SurfaceRecord[],
): void {
  if (!isRecord(doc.services)) return;
  const seenDep = new Set<string>();
  for (const [svcName, svcVal] of Object.entries(doc.services)) {
    if (!isRecord(svcVal)) continue;

    // depends_on: array of strings or object map
    const deps: string[] = [];
    if (Array.isArray(svcVal.depends_on)) {
      for (const d of svcVal.depends_on) {
        if (typeof d === "string" && d.trim()) deps.push(d.trim());
      }
    } else if (isRecord(svcVal.depends_on)) {
      for (const d of Object.keys(svcVal.depends_on)) {
        if (d.trim()) deps.push(d.trim());
      }
    }
    for (const dep of deps) {
      if (dep === svcName) continue;
      const depKey = `${svcName}->${dep}`;
      if (seenDep.has(depKey)) continue;
      seenDep.add(depKey);
      out.push({
        surface_id: `module_dep:${svcName}->${dep}`,
        kind: "module_dep",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "infra_manifest",
        extractor: "docker-compose",
        file: relFile,
        symbol: svcName,
        details: { from: svcName, to: dep, source_service: svcName, target_service: dep },
      });
    }

    // environment: array of "KEY=VAL" or object map
    const envPairs: Array<[string, string]> = [];
    if (Array.isArray(svcVal.environment)) {
      for (const item of svcVal.environment) {
        if (typeof item !== "string") continue;
        const eq = item.indexOf("=");
        if (eq > 0) envPairs.push([item.slice(0, eq).trim(), item.slice(eq + 1).trim()]);
      }
    } else if (isRecord(svcVal.environment)) {
      for (const [k, v] of Object.entries(svcVal.environment)) {
        if (typeof v === "string" || typeof v === "number") envPairs.push([k, String(v)]);
      }
    }

    for (const [k, v] of envPairs) {
      if (!SERVICE_URL_KEY_RX.test(k) && !K8S_STORAGE_SIGNAL_RX.test(v)) continue;
      const beforeLen = out.length;
      extractUrlOutbound(k, v, relFile, pkgRoot, "docker-compose-env", svcName, seenUrls, out);
      for (let i = beforeLen; i < out.length; i++) {
        out[i] = { ...out[i]!, denominator: "infra_manifest" };
      }
    }
  }
}

function extractOtelCollectorSurfaces(
  doc: Record<string, unknown>,
  relFile: string,
  pkgRoot: string,
  seenUrls: Set<string>,
  out: SurfaceRecord[],
): void {
  const sourceService = "otel-collector";

  const emitEndpoint = (
    exporterKey: string,
    rawEndpoint: string,
    extractor: string,
    defaultProtocol: "HTTP" | "gRPC" | "WS",
  ) => {
    const trimmed = rawEndpoint.trim();
    if (!trimmed || trimmed.includes("{{") || trimmed.includes("${")) return;

    // Full URL: http(s)://... or ws(s)://...
    if (/^(?:https?|wss?):\/\/[a-zA-Z0-9._-]+/i.test(trimmed)) {
      let u: URL;
      try {
        u = new URL(trimmed);
      } catch {
        return;
      }
      if (!u.host || IGNORE_URL_HOST_RX.test(u.hostname)) return;
      const pathname = u.pathname || "/";
      const targetService = inferTargetServiceFromUrlAndKey(u, exporterKey);
      const method = /^wss?:/i.test(trimmed) ? "WS" : defaultProtocol;
      const dedupeKey = `${sourceService}|${u.host}|${pathname}|${exporterKey.toLowerCase()}`;
      if (seenUrls.has(dedupeKey)) return;
      seenUrls.add(dedupeKey);
      out.push({
        surface_id: `outbound:${method}:${u.host}${pathname}@${relFile}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "infra_manifest",
        extractor,
        file: relFile,
        symbol: exporterKey,
        details: {
          method,
          path: pathname,
          host: u.host,
          url: trimmed,
          config_key: exporterKey,
          source_service: sourceService,
          ...(targetService ? { target_service: targetService } : {}),
        },
      });
      return;
    }

    // Bare host:port (e.g. "jaeger:4317", "firepit:4317")
    const hostPort = trimmed.match(/^([a-zA-Z0-9][a-zA-Z0-9._-]*):(\d{2,5})$/);
    if (hostPort?.[1] && hostPort[2]) {
      const hostname = hostPort[1];
      if (IGNORE_URL_HOST_RX.test(hostname)) return;
      const host = `${hostname}:${hostPort[2]}`;
      const targetService = hostname.split(".")[0]?.toLowerCase();
      const dedupeKey = `${sourceService}|${host}|/|${exporterKey.toLowerCase()}`;
      if (seenUrls.has(dedupeKey)) return;
      seenUrls.add(dedupeKey);
      out.push({
        surface_id: `outbound:${defaultProtocol}:${host}@${relFile}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "infra_manifest",
        extractor,
        file: relFile,
        symbol: exporterKey,
        details: {
          method: defaultProtocol,
          path: "/",
          host,
          url: trimmed,
          config_key: exporterKey,
          source_service: sourceService,
          ...(targetService ? { target_service: targetService } : {}),
        },
      });
    }
  };

  if (isRecord(doc.exporters)) {
    for (const [expName, expVal] of Object.entries(doc.exporters)) {
      if (!isRecord(expVal)) continue;
      const isGrpc = /grpc/i.test(expName) && !/http/i.test(expName);
      if (typeof expVal.endpoint === "string") {
        emitEndpoint(`exporters.${expName}.endpoint`, expVal.endpoint, "otel-collector-exporter", isGrpc ? "gRPC" : "HTTP");
      }
      if (isRecord(expVal.http) && typeof expVal.http.endpoint === "string") {
        emitEndpoint(`exporters.${expName}.http.endpoint`, expVal.http.endpoint, "otel-collector-exporter", "HTTP");
      }
      if (isRecord(expVal.grpc) && typeof expVal.grpc.endpoint === "string") {
        emitEndpoint(`exporters.${expName}.grpc.endpoint`, expVal.grpc.endpoint, "otel-collector-exporter", "gRPC");
      }
      if (typeof expVal.logs_index === "string" && expVal.logs_index.trim()) {
        const idx = expVal.logs_index.trim();
        out.push({
          surface_id: `table:${idx}`,
          kind: "table",
          facet: "stores",
          package_root: pkgRoot,
          denominator: "infra_manifest",
          extractor: "otel-collector-exporter",
          file: relFile,
          symbol: `exporters.${expName}.logs_index`,
          details: { table: idx, store_kind: expName.toLowerCase().includes("opensearch") ? "opensearch" : "search" },
        });
      }
    }
  }

  // Extensions (e.g. extensions.opamp.server.ws.endpoint)
  if (isRecord(doc.extensions)) {
    for (const [extName, extVal] of Object.entries(doc.extensions)) {
      if (!isRecord(extVal)) continue;
      const server = isRecord(extVal.server) ? extVal.server : undefined;
      const ws = server && isRecord(server.ws) ? server.ws : undefined;
      if (ws && typeof ws.endpoint === "string") {
        emitEndpoint(`extensions.${extName}.server.ws.endpoint`, ws.endpoint, "otel-collector-extension", "WS");
      } else if (typeof extVal.endpoint === "string") {
        emitEndpoint(`extensions.${extName}.endpoint`, extVal.endpoint, "otel-collector-extension", "HTTP");
      }
    }
  }
}

/**
 * Extracts Kubernetes `CronJob` schedules (`job` surfaces with `cron`), Docker Compose
 * service dependencies/URLs, OTel Collector exporter endpoints, and service URL
 * environment variables (`outbound_call` surfaces) from K8s manifests, Helm values,
 * and GitOps Helm release / environment YAML files.
 */
export function extractK8sAndHelmSurfaces(
  absFile: string,
  relFile: string,
  pkgRoot: string,
): SurfaceRecord[] {
  const normRel = relFile.replace(/\\/g, "/");
  if (IGNORED_YAML_PATH_RX.test(normRel) || IGNORED_YAML_FILE_RX.test(normRel)) return [];

  let raw: string;
  try {
    raw = fs.readFileSync(absFile, "utf8");
  } catch {
    return [];
  }

  // Fast pre-check so we don't YAML-parse unrelated files
  const looksLikeCompose = COMPOSE_FILE_RX.test(normRel) && /(?:^|\n)services\s*:/m.test(raw);
  const looksLikeOtelCol =
    (/(?:^|\n)exporters\s*:/m.test(raw) && /(?:^|\n)(?:service|receivers|extensions|processors)\s*:/m.test(raw)) ||
    /otelcol/i.test(normRel);
  const looksLikeK8s = /\bapiVersion\s*:/.test(raw) && /\bkind\s*:/.test(raw);
  const looksLikeHelmValues = /(?:^|\/)values(?:[.-][a-zA-Z0-9_-]+)?\.ya?ml$/i.test(normRel);
  const hasHttpUrl = /https?:\/\/[a-zA-Z0-9._-]+/i.test(raw);
  const hasStorageSignal = K8S_STORAGE_SIGNAL_RX.test(raw);
  const looksLikeHelmRelease =
    (hasHttpUrl || hasStorageSignal) &&
    (HELM_RELEASE_PATH_RX.test(normRel) ||
      /(?:^|\/)configs?\//i.test(normRel) ||
      /(?:^|\n)(?:config|values|env|envVars|image|- op)\s*:/m.test(raw));
  if (!looksLikeCompose && !looksLikeOtelCol && !looksLikeK8s && !looksLikeHelmValues && !looksLikeHelmRelease) return [];

  let docs: unknown[] = [];
  try {
    docs = yaml.loadAll(raw);
  } catch {
    return [];
  }

  const surfaces: SurfaceRecord[] = [];
  const seenUrls = new Set<string>();

  for (const doc of docs) {
    if (Array.isArray(doc)) {
      // Kustomize JSON-6902 patch arrays: [{ op: "add", path: ".../env/-", value: { name: "...", value: "https://..." } }]
      const sourceService = inferSourceService({}, normRel);
      collectK8sEnvUrls(doc, relFile, pkgRoot, "k8s-env-url", sourceService, seenUrls, surfaces);
      continue;
    }
    if (!isRecord(doc)) continue;
    const sourceService = inferSourceService(doc, normRel);

    if (looksLikeCompose && isRecord(doc.services)) {
      extractComposeSurfaces(doc, relFile, pkgRoot, seenUrls, surfaces);
      continue;
    }

    if (looksLikeOtelCol && (isRecord(doc.exporters) || isRecord(doc.extensions))) {
      extractOtelCollectorSurfaces(doc, relFile, pkgRoot, seenUrls, surfaces);
      continue;
    }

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

      if (
        kind === "Deployment" ||
        kind === "DeploymentConfig" ||
        kind === "ContainerDeployment" ||
        kind === "Rollout" ||
        kind === "StatefulSet" ||
        kind === "CronJob" ||
        kind === "Job" ||
        kind === "ConfigMap" ||
        kind === "HelmRelease" ||
        kind === "Application" ||
        kind === "Kustomization"
      ) {
        collectK8sEnvUrls(doc, relFile, pkgRoot, "k8s-config-url", sourceService, seenUrls, surfaces);
      }
    } else if (looksLikeHelmValues) {
      collectK8sEnvUrls(doc, relFile, pkgRoot, "k8s-config-url", sourceService, seenUrls, surfaces);
    } else if (looksLikeHelmRelease) {
      collectK8sEnvUrls(doc, relFile, pkgRoot, "helm-release-url", sourceService, seenUrls, surfaces);
    }
  }

  return surfaces;
}

const SERVICE_URL_LINE_RX =
  /^\s*([A-Za-z0-9_.-]*(?:API|API_URL|SERVICE_URL|BASE_URL|BASE_PATH|ENDPOINT|FACADE|BACKEND|SUBGRAPH|ROUTER)[A-Za-z0-9_.-]*)\s*:\s*["']?(https?:\/\/[a-zA-Z0-9._-]+[^\s"']*)/i;
const CLUSTER_SVC_URL_RX = /(https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*\.svc(?:\.cluster\.local)?)\b[^\s"']*)/i;

function hasUnfilteredServiceUrlLine(raw: string): boolean {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.includes("{{") || trimmed.includes("${")) continue;

    const mKey = SERVICE_URL_LINE_RX.exec(line);
    if (mKey) {
      const key = mKey[1]!;
      const urlStr = mKey[2]!;
      if (NON_SERVICE_CONFIG_KEY_RX.test(key)) continue;
      try {
        const u = new URL(urlStr);
        if (!IGNORE_URL_HOST_RX.test(u.hostname)) return true;
      } catch {
        continue;
      }
    }

    const mSvc = CLUSTER_SVC_URL_RX.exec(line);
    if (mSvc) {
      const host = mSvc[2]!;
      if (NON_SERVICE_CONFIG_KEY_RX.test(line)) continue;
      if (!IGNORE_URL_HOST_RX.test(host)) return true;
    }
  }
  return false;
}

/**
 * Scanner self-check: detects non-test, non-doc YAML files that contain genuine
 * non-telemetry service URLs but yielded zero `outbound_call` surfaces (e.g. a new
 * GitOps directory layout or malformed YAML), so silent extractor blind spots surface
 * as explicit scan issues.
 */
export function detectUnparsedConfigUrlFiles(
  repoDir: string,
  allFiles: readonly string[],
  packageRoots: readonly PackageRoot[],
  extractedSurfaces: readonly SurfaceRecord[],
): ScanIssue[] {
  const coveredFiles = new Set<string>();
  for (const s of extractedSurfaces) {
    if (s.kind === "outbound_call") coveredFiles.add(s.file.replace(/\\/g, "/"));
  }

  const missedByPkg = new Map<string, string[]>();
  for (const absFile of allFiles) {
    const ext = path.extname(absFile).toLowerCase();
    if (ext !== ".yaml" && ext !== ".yml") continue;
    const relFile = path.relative(repoDir, absFile).replace(/\\/g, "/");
    if (coveredFiles.has(relFile)) continue;
    if (IGNORED_YAML_PATH_RX.test(relFile) || IGNORED_YAML_FILE_RX.test(relFile)) continue;
    if (/(?:^|\/)(?:openapi|swagger|asyncapi|pnpm-lock|yarn\.lock)/i.test(relFile)) continue;

    let raw: string;
    try {
      raw = fs.readFileSync(absFile, "utf8");
    } catch {
      continue;
    }
    if (!hasUnfilteredServiceUrlLine(raw)) continue;

    const pkgRoot = resolvePackageRoot(relFile, packageRoots);
    const list = missedByPkg.get(pkgRoot) ?? [];
    list.push(relFile);
    missedByPkg.set(pkgRoot, list);
  }

  const issues: ScanIssue[] = [];
  for (const [pkgRoot, files] of missedByPkg) {
    issues.push({
      code: "unparsed_config_urls",
      package_root: pkgRoot,
      file: files[0]!,
      message: `${files.length} YAML config file(s) contain service URLs but yielded no outbound_call surfaces (e.g. ${files.slice(0, 3).join(", ")}). Check YAML syntax or add support in declarative-k8s.ts.`,
    });
  }
  return issues;
}
