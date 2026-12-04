import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { PackageRoot, ScanIssue, SurfaceRecord } from "@groundwork/schema";
import { resolvePackageRoot } from "./package-roots.js";

const TEST_DIR_RX = /(^|\/)(?:__tests__|tests?|spec|fixtures?|mocks?|e2e)\//i;

const IGNORED_URL_HOST_RX =
  /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|example\.com|schema\.org|json-schema\.org|json\.schemastore\.org|www\.w3\.org|schemas\.microsoft\.com|docs\.microsoft\.com|learn\.microsoft\.com|github\.com|raw\.githubusercontent\.com|npmjs\.org|registry\.npmjs\.org|nuget\.org|api\.nuget\.org|pypi\.org|maven\.org|repo\.maven\.apache\.org|login\.microsoftonline\.com|sts\.windows\.net|graph\.microsoft\.com|opentelemetry\.io|prometheus\.io)$/i;

const SERVICE_CONFIG_KEY_RX =
  /(?:service|client|api|endpoint|baseurl|base_url|baseaddress|host|url|uri|downstream|upstream|gateway|facade|backend|proxy|target|subgraph|router)/i;

export const NON_SERVICE_CONFIG_KEY_RX =
  /(?:schema|swagger|openapi|cors|origin|allowedorigin|redirect|callback|logout|authority|issuer|jwks|metadata|telemetry|otlp|otel|sentry|datadog|appinsights|instrumentation|logging|serilog|license|homepage|repository|docs|documentation|health|liveness|readiness|elastic_apm|apm_api)/i;

function flattenObject(
  node: unknown,
  prefix: string,
  out: Map<string, string>,
): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) return;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      const str = String(v).trim();
      if (str) out.set(key.toLowerCase(), str);
    } else if (v && typeof v === "object") {
      flattenObject(v, key, out);
    }
  }
}

function parsePropertiesFlat(raw: string, out: Map<string, string>): void {
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const m = line.match(/^([^=:\s]+)\s*[=:]\s*(.+)$/);
    if (!m?.[1] || !m[2]) continue;
    out.set(m[1].trim().toLowerCase(), m[2].trim());
  }
}

function parseJsonWithComments(raw: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    try {
      const stripped = raw.replace(/^\s*\/\/.*$/gm, "").replace(/,\s*([}\]])/g, "$1");
      return JSON.parse(stripped) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
}

function parseDotEnvFlat(raw: string, out: Map<string, string>): void {
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cleaned = line.replace(/^export\s+/, "");
    const m = cleaned.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m?.[1]) continue;
    const val = (m[2] ?? "").trim().replace(/^["']|["']$/g, "").trim();
    if (val) out.set(m[1].toLowerCase(), val);
  }
}

function isDotEnvFile(base: string): boolean {
  return /^\.env(?:\.(?:production|prod|staging|stage|default|example|sample|template|development|dev|local))?$/i.test(base);
}

/**
 * Indexes flattened config key -> value pairs from Spring `application*.yml/.properties`,
 * .NET `appsettings*.json`, and `.env*` files. Base and prod files take priority over dev/local.
 */
export function buildRepoConfigIndex(
  repoDir: string,
  allFiles: readonly string[],
): Map<string, string> {
  const configFiles = allFiles.filter((abs) => {
    const rel = path.relative(repoDir, abs).replace(/\\/g, "/");
    if (TEST_DIR_RX.test(rel)) return false;
    const base = path.basename(abs).toLowerCase();
    return (
      /^appsettings(?:\.[a-z0-9_-]+)?\.json$/i.test(base) ||
      base === "local.settings.json" ||
      /^(?:application|bootstrap)(?:-[a-z0-9_-]+)?\.(?:ya?ml|properties)$/i.test(base) ||
      isDotEnvFile(base)
    );
  });

  // Sort so dev/local/example load first and base/prod overwrite them (highest priority wins)
  const priority = (f: string): number => {
    const b = path.basename(f).toLowerCase();
    if (/prod|production/.test(b)) return 3;
    if (/^(?:appsettings\.json|application\.(?:ya?ml|properties)|\.env)$/.test(b)) return 2;
    if (/dev|local|test|example|sample|template/.test(b)) return 0;
    return 1;
  };
  configFiles.sort((a, b) => priority(a) - priority(b) || a.localeCompare(b));

  const index = new Map<string, string>();
  for (const abs of configFiles) {
    let raw: string;
    try {
      raw = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const base = path.basename(abs).toLowerCase();
    const ext = path.extname(abs).toLowerCase();
    if (isDotEnvFile(base)) {
      parseDotEnvFlat(raw, index);
    } else if (ext === ".properties") {
      parsePropertiesFlat(raw, index);
    } else if (ext === ".json") {
      const doc = parseJsonWithComments(raw);
      if (doc) flattenObject(doc, "", index);
    } else if (ext === ".yml" || ext === ".yaml") {
      try {
        const doc = yaml.load(raw);
        if (doc && typeof doc === "object") flattenObject(doc, "", index);
      } catch {
        // ignore invalid yaml
      }
    }
  }
  return index;
}

/** Resolve channel names only when the package's base and profile files agree. */
export function resolveSpringChannels(
  repoDir: string, allFiles: readonly string[], packages: readonly PackageRoot[],
  observations: readonly SurfaceRecord[], issues: ScanIssue[],
): SurfaceRecord[] {
  const hasExpression = (s: SurfaceRecord) => s.extractor === "spring-kafka" &&
    typeof s.details?.channel === "string" && /[#$]\{/.test(s.details.channel);
  if (!observations.some(hasExpression)) return [...observations];
  const settings = new Map<string, { base: boolean; values: Set<string> }>();
  for (const file of allFiles) {
    const name = path.basename(file);
    if (!/^application(?:-[\w-]+)?\.(?:ya?ml|properties)$/i.test(name)) continue;
    const pkg = resolvePackageRoot(path.relative(repoDir, file), packages);
    for (const [key, value] of buildRepoConfigIndex(repoDir, [file])) {
      const id = pkg + ":" + key;
      const setting = settings.get(id) ?? { base: false, values: new Set<string>() };
      setting.base ||= /^application\./i.test(name);
      setting.values.add(value);
      settings.set(id, setting);
    }
  }
  return observations.flatMap(s => {
    if (!hasExpression(s)) return [s];
    const expression = String(s.details?.channel);
    const list = expression.match(/^#\{'(\$\{[^}]+\})'\.split\(','\)\}$/);
    const property = (list?.[1] ?? expression).match(/^\$\{([\w.-]+)\}$/)?.[1];
    const setting = property && !/secret|password|credential|token/i.test(property) ?
      settings.get(s.package_root + ":" + property.toLowerCase()) : undefined;
    if (setting?.base && setting.values.size === 1) {
      const [value] = setting.values;
      const channels = list ? value!.split(",").map(x => x.trim()) : [value!];
      if (channels.every(c => /^[\w.-]+$/.test(c))) return channels.map(channel => ({
        ...s, surface_id: `${s.kind}:${channel}`, details: { ...s.details, channel, expression },
      }));
    }
    issues.push({ code: "unresolved_message_channel", package_root: s.package_root, file: s.file, line: s.lines?.[0],
      message: `Unresolved channel expression at line ${s.lines?.[0]}: ${expression}` });
    return [];
  });
}

/**
 * Resolves `${prop.key}` or `${prop.key:default}` placeholders against the repo's config index.
 */
export function resolveConfigPlaceholder(
  value: string,
  configIndex: ReadonlyMap<string, string>,
): string | undefined {
  // Spring ${prop.key} or ${prop.key:default}
  const mSpring = value.match(/^\$\{([^:}]+)(?::([^}]*))?\}$/);
  if (mSpring?.[1]) {
    const key = mSpring[1].trim().toLowerCase();
    const fromCfg = configIndex.get(key);
    if (fromCfg && !fromCfg.startsWith("${")) return fromCfg;
    if (mSpring[2] !== undefined && mSpring[2].trim()) return mSpring[2].trim();
    return undefined;
  }
  // Azure Functions %SettingName% (also matches Values.SettingName in local.settings.json)
  const mAz = value.match(/^%([^%]+)%$/);
  if (mAz?.[1]) {
    const key = mAz[1].trim().toLowerCase().replace(/:/g, ".");
    return configIndex.get(key) ?? configIndex.get(`values.${key}`);
  }
  return undefined;
}

/**
 * Enriches scanned surfaces using the repo's config index:
 * 1. Resolves `${...}` cron/every placeholders on `job` surfaces (e.g. Spring `@Scheduled(cron = "${...}")`)
 * 2. Matches unscheduled jobs to config keys like `<job>.cron` / `schedules.<job>.cron`
 */
export function enrichSurfacesWithConfig(
  surfaces: SurfaceRecord[],
  configIndex: ReadonlyMap<string, string>,
): SurfaceRecord[] {
  if (configIndex.size === 0) return surfaces;

  // Pre-collect all cron-like keys from config for fuzzy job matching
  const cronEntries: Array<{ key: string; val: string }> = [];
  for (const [k, v] of configIndex.entries()) {
    if (/(?:^|\.)(?:cron|schedule|cronexpression|timer)(?:$|\.)/i.test(k) && !v.startsWith("${")) {
      cronEntries.push({ key: k, val: v });
    }
  }

  return surfaces.map((s) => {
    if (s.kind === "outbound_call") {
      const details = { ...(s.details ?? {}) };
      const rawTarget = typeof details.target === "string" ? details.target : undefined;
      if (rawTarget && rawTarget.includes("${")) {
        let changed = false;
        const resolvedTarget = rawTarget.replace(
          /\$\{(?:process\.env\.|import\.meta\.env\.|env\.|config\.)?([A-Za-z0-9_.-]+)\}/g,
          (full, rawKey: string) => {
            const key = rawKey.toLowerCase();
            const val = configIndex.get(key) ?? configIndex.get(key.replace(/_/g, "."));
            if (val && /^https?:\/\//i.test(val)) {
              changed = true;
              return val.replace(/\/+$/, "");
            }
            return full;
          },
        );
        if (changed && /^https?:\/\//i.test(resolvedTarget)) {
          try {
            const parsed = new URL(resolvedTarget.replace(/\$\{[^}]+\}/g, "param"));
            if (!IGNORED_URL_HOST_RX.test(parsed.hostname)) {
              details.target = resolvedTarget;
              details.host = parsed.host;
              if (!details.path && parsed.pathname && parsed.pathname !== "/") {
                details.path = parsed.pathname;
              }
              delete details.dynamic;
              return { ...s, details };
            }
          } catch {
            // ignore malformed resolved URL
          }
        }
      }
      return s;
    }

    if (s.kind !== "job") return s;
    const details = { ...(s.details ?? {}) };
    let changed = false;

    if (typeof details.cron === "string" && details.cron.includes("${")) {
      const resolved = resolveConfigPlaceholder(details.cron, configIndex);
      if (resolved) {
        details.cron_placeholder = details.cron;
        details.cron = resolved;
        changed = true;
      }
    }

    if (typeof details.every === "string" && (details.every.includes("${") || /^%[^%]+%$/.test(details.every))) {
      const resolved = resolveConfigPlaceholder(details.every, configIndex);
      if (resolved) {
        details.every_placeholder = details.every;
        // If the resolved value is a cron expression (5-6 fields), promote to cron
        if (/^[\d*/,?-]+(?:\s+[\d*/,?-]+){4,5}$/.test(resolved)) {
          details.cron = resolved;
          delete details.every;
        } else {
          details.every = resolved;
        }
        changed = true;
      }
    }

    // If still unscheduled, try matching a config cron key containing the job's symbol name
    if (!details.cron && !details.every && s.symbol && cronEntries.length > 0) {
      const symNorm = s.symbol.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (symNorm.length >= 5) {
        const hit = cronEntries.find((e) => e.key.replace(/[^a-z0-9]/g, "").includes(symNorm));
        if (hit) {
          details.cron = hit.val;
          details.cron_config_key = hit.key;
          changed = true;
        }
      }
    }

    return changed ? { ...s, details } : s;
  });
}

const GENERIC_HOST_FIRST_LABEL_RX =
  /^(?:www|api|gateway|gw|gpe|dev|staging|stage|qa|test|prod|internal|external|federated-graph|cce|apim|ingress|proxy|edge|portal|app|web|cdn|static|auth|login|id|sso)$/i;

export function inferTargetServiceFromUrlAndKey(url: URL, configKey: string): string | undefined {
  const host = url.hostname.toLowerCase();
  const hostLabels = host.split(".");
  const firstLabel = hostLabels[0];

  // 1. Direct Kubernetes / internal service hostname (bare name like `cpam-facade` or `*.svc.cluster.local` / `*.svc`)
  const isBareK8sHost = hostLabels.length === 1;
  const isClusterSvcHost = host.endsWith(".svc.cluster.local") || host.endsWith(".svc");
  if ((isBareK8sHost || isClusterSvcHost) && firstLabel && /^[a-z0-9][a-z0-9-]{2,}$/i.test(firstLabel)) {
    return firstLabel;
  }

  // 2. Shared gateway / ingress domain: first meaningful path segment often names the target service
  //    (e.g. https://federated-graph.weu-prod.ecpaz.volvocars.biz/cpam-facade/cpam -> cpam-facade)
  const pathSegs = url.pathname
    .replace(/\/(?:swagger|openapi|api-docs)(?:\/.*)?$/i, "")
    .split("/")
    .filter(Boolean);
  for (const seg of pathSegs) {
    if (/^(?:api|v\d+|graphql|rest|public|private|internal|health|metrics|service|services)$/i.test(seg)) continue;
    if (/^[a-z0-9][a-z0-9-]{2,}$/i.test(seg)) return seg.toLowerCase();
    break;
  }

  // 3. Dedicated service subdomain (e.g. https://price-core.weu-prod.ecpaz.volvocars.biz)
  if (
    firstLabel &&
    /^[a-z0-9][a-z0-9-]{2,}$/i.test(firstLabel) &&
    !GENERIC_HOST_FIRST_LABEL_RX.test(firstLabel)
  ) {
    return firstLabel;
  }

  // 4. Fallback: extract meaningful service name from config key (e.g. services.product-configuration-facade.baseUrl)
  const keyParts = configKey.split(".").filter(Boolean);
  for (let i = keyParts.length - 1; i >= 0; i--) {
    const part = keyParts[i]!;
    if (/^(?:url|uri|baseurl|base_url|baseaddress|host|endpoint|address|services?|clients?|downstream|upstream|apis?|http|https|values|env|config)$/i.test(part)) {
      continue;
    }
    if (part.length >= 3) {
      return part
        .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
        .replace(/_/g, "-")
        .toLowerCase();
    }
  }
  return undefined;
}

/**
 * Extracts structured downstream service URLs from `appsettings*.json`, `application*.yml/.properties`,
 * `local.settings.json`, and Helm `values*.yaml` files (zero regex on source code).
 */
export function extractConfigServiceUrlSurfaces(
  repoDir: string,
  allFiles: readonly string[],
  packageRoots: readonly PackageRoot[],
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();

  for (const absFile of allFiles) {
    const relFile = path.relative(repoDir, absFile).replace(/\\/g, "/");
    if (TEST_DIR_RX.test(relFile)) continue;
    const base = path.basename(absFile).toLowerCase();
    const isConfigFile =
      /^appsettings(?:\.[a-z0-9_-]+)?\.json$/i.test(base) ||
      base === "local.settings.json" ||
      /^(?:application|bootstrap)(?:-[a-z0-9_-]+)?\.(?:ya?ml|properties)$/i.test(base) ||
      /^values(?:[.-][a-z0-9_-]+)?\.ya?ml$/i.test(base) ||
      isDotEnvFile(base);
    if (!isConfigFile) continue;

    let raw: string;
    try {
      raw = fs.readFileSync(absFile, "utf8");
    } catch {
      continue;
    }

    const flat = new Map<string, string>();
    const ext = path.extname(absFile).toLowerCase();
    if (isDotEnvFile(base)) {
      parseDotEnvFlat(raw, flat);
    } else if (ext === ".properties") {
      parsePropertiesFlat(raw, flat);
    } else if (ext === ".json") {
      const doc = parseJsonWithComments(raw);
      if (doc) flattenObject(doc, "", flat);
    } else if (ext === ".yml" || ext === ".yaml") {
      try {
        const doc = yaml.load(raw);
        if (doc && typeof doc === "object") flattenObject(doc, "", flat);
      } catch {
        continue;
      }
    }

    const pkgRoot = resolvePackageRoot(relFile, packageRoots);
    for (const [key, val] of flat.entries()) {
      if (!/^https?:\/\/[^\s${}<>]+$/i.test(val)) continue;
      if (NON_SERVICE_CONFIG_KEY_RX.test(key)) continue;
      if (!SERVICE_CONFIG_KEY_RX.test(key) && !val.includes(".svc.") && !val.includes(".volvocars.")) continue;

      let parsed: URL;
      try {
        parsed = new URL(val);
      } catch {
        continue;
      }
      if (IGNORED_URL_HOST_RX.test(parsed.hostname)) continue;

      const targetService = inferTargetServiceFromUrlAndKey(parsed, key);
      const normPath = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname.replace(/\/+$/, "") : "/";
      const dedupeKey = `${pkgRoot}|${parsed.host}|${normPath}|${targetService ?? ""}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      surfaces.push({
        surface_id: `outbound:HTTP:config:${targetService ?? parsed.host}`,
        kind: "outbound_call",
        facet: "outbound_calls",
        package_root: pkgRoot,
        denominator: "declarative_spec",
        extractor: "config-service-url",
        file: relFile,
        symbol: targetService ?? key,
        details: {
          method: "HTTP",
          path: normPath,
          url: val,
          host: parsed.host,
          config_key: key,
          ...(targetService ? { target_service: targetService } : {}),
          client_kind: "config-service-url",
        },
      });
    }
  }

  return surfaces;
}
