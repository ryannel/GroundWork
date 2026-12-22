import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { PackageRoot, ScanIssue, SurfaceRecord } from "@groundwork/schema";
import { resolvePackageRoot } from "./package-roots.js";
import {
  classifyCloudStorageHost,
  classifyStorageConnection,
  storageDetailsFields,
} from "./storage-classifier.js";

const TEST_DIR_RX = /(^|\/)(?:__tests__|tests?|spec|fixtures?|mocks?|e2e)\//i;

const IGNORED_URL_HOST_RX =
  /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|example\.com|schema\.org|json-schema\.org|json\.schemastore\.org|www\.w3\.org|schemas\.microsoft\.com|docs\.microsoft\.com|learn\.microsoft\.com|github\.com|raw\.githubusercontent\.com|npmjs\.org|registry\.npmjs\.org|nuget\.org|api\.nuget\.org|pypi\.org|maven\.org|repo\.maven\.apache\.org|login\.microsoftonline\.com|sts\.windows\.net|graph\.microsoft\.com|opentelemetry\.io|prometheus\.io)$/i;

const SERVICE_CONFIG_KEY_RX =
  /(?:service|client|api|endpoint|baseurl|base_url|baseaddress|host|url|uri|downstream|upstream|gateway|facade|backend|proxy|target|subgraph|router)/i;

export const NON_SERVICE_CONFIG_KEY_RX =
  /(?:schema|swagger|openapi|cors|origin|allowedorigin|redirect|callback|logout|authority|issuer|jwks|metadata|telemetry|otlp|otel|sentry|datadog|appinsights|instrumentation|logging|serilog|license|homepage|repository|docs|documentation|health|liveness|readiness|elastic_apm|apm_api)/i;

function setConfigValue(out: Map<string, string>, key: string, str: string): void {
  const k = key.toLowerCase();
  const prev = out.get(k);
  if (prev && !prev.includes("${") && str.includes("${")) return;
  out.set(k, str);
}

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
      if (str) setConfigValue(out, key, str);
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
    setConfigValue(out, m[1].trim(), m[2].trim());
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
        const docs: unknown[] = [];
        yaml.loadAll(raw, (doc) => {
          if (doc && typeof doc === "object") docs.push(doc);
        });
        // Load profile-gated documents first so base (unconditional) documents win on conflicts.
        const isProfileDoc = (d: unknown): boolean => {
          const spring = (d as Record<string, unknown>)?.spring as Record<string, unknown> | undefined;
          const config = spring?.config as Record<string, unknown> | undefined;
          const activate = config?.activate as Record<string, unknown> | undefined;
          return Boolean(activate?.["on-profile"] ?? spring?.profiles);
        };
        const ordered = [...docs.filter(isProfileDoc), ...docs.filter((d) => !isProfileDoc(d))];
        for (const doc of ordered) flattenObject(doc, "", index);
      } catch {
        // ignore invalid yaml
      }
    }
  }
  return index;
}

/** Resolve channel names only when the package's (or repo's) non-test config files agree. */
export function resolveSpringChannels(
  repoDir: string, allFiles: readonly string[], packages: readonly PackageRoot[],
  observations: readonly SurfaceRecord[], issues: ScanIssue[],
): SurfaceRecord[] {
  const hasExpression = (s: SurfaceRecord) => s.extractor === "spring-kafka" &&
    typeof s.details?.channel === "string" && /[#$]\{/.test(s.details.channel);
  if (!observations.some(hasExpression)) return [...observations];

  type ChannelSetting = { authoritative: boolean; values: Set<string> };
  const pkgSettings = new Map<string, ChannelSetting>();
  const repoSettings = new Map<string, ChannelSetting>();

  const recordSetting = (
    map: Map<string, ChannelSetting>,
    id: string,
    value: string,
    authoritative: boolean,
  ): void => {
    const setting = map.get(id) ?? { authoritative: false, values: new Set<string>() };
    setting.authoritative ||= authoritative;
    setting.values.add(value);
    map.set(id, setting);
  };

  for (const file of allFiles) {
    const rel = path.relative(repoDir, file).replace(/\\/g, "/");
    if (TEST_DIR_RX.test(rel)) continue;
    const name = path.basename(file);
    if (!/^(?:application|bootstrap)(?:-[\w-]+)?\.(?:ya?ml|properties)$/i.test(name)) continue;
    if (/-(?:test[\w-]*|local[\w-]*|debug[\w-]*|example|sample|template)\b/i.test(name)) continue;
    // Base application.*, application-prod*, or domain-specific profile files (e.g. application-interface.yaml)
    // are authoritative; dev/qa/stg-only files cannot resolve a channel on their own.
    const authoritative = !/-(?:dev|it|qa|stg|stage)\b/i.test(name);
    const pkg = resolvePackageRoot(rel, packages);
    for (const [key, value] of buildRepoConfigIndex(repoDir, [file])) {
      recordSetting(pkgSettings, `${pkg}:${key}`, value, authoritative);
      recordSetting(repoSettings, key, value, authoritative);
    }
  }

  const lookupSetting = (pkgRoot: string, prop: string): ChannelSetting | undefined => {
    const key = prop.toLowerCase();
    const direct = pkgSettings.get(`${pkgRoot}:${key}`) ?? repoSettings.get(key);
    if (direct) return direct;
    // Fallback: match suffixed variant keys in the same package (e.g. `integration.interfaces.int714-vcc1922.inbound-queue` for `integration.interfaces.int714.inbound-queue`)
    const parts = key.split(".");
    if (parts.length >= 2) {
      const last = parts[parts.length - 1]!;
      const prefix = parts.slice(0, -1).join(".");
      const matches: ChannelSetting[] = [];
      for (const [k, v] of pkgSettings) {
        if (!k.startsWith(`${pkgRoot}:${prefix}-`) || !k.endsWith(`.${last}`)) continue;
        matches.push(v);
      }
      if (matches.length === 1) return matches[0];
    }
    return undefined;
  };

  // Lazy lookup for Spring bean property SpEL expressions like `#{@searchConsumerProperties.requestQueue}`
  const resolveBeanField = (beanName: string, fieldName: string): string | undefined => {
    const className = beanName.charAt(0).toUpperCase() + beanName.slice(1);
    const fieldRx = new RegExp(`\\b${fieldName}\\s*=\\s*["']([^"']+)["']`);
    for (const f of allFiles) {
      const base = path.basename(f);
      if (base !== `${className}.java` && base !== `${className}.kt`) continue;
      try {
        const content = fs.readFileSync(f, "utf8");
        const m = content.match(fieldRx);
        if (m?.[1]) return m[1];
      } catch {
        // ignore unreadable file
      }
    }
    return undefined;
  };

  return observations.flatMap(s => {
    if (!hasExpression(s)) return [s];
    const expression = String(s.details?.channel);
    const splitMatch = expression.match(/^#\{'(\$\{[^}]+\})'\.split\(','\)\}$/);
    const spelWrapped = expression.match(/^#\{'(\$\{[^}]+\})'\}$/);
    const beanSpelMatch = expression.match(/^#\{@([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\}$/);
    const inner = splitMatch?.[1] ?? spelWrapped?.[1] ?? expression;
    const propMatch = inner.match(/^\$\{([\w.-]+)(?::([^}]*))?\}$/);
    const property = propMatch?.[1];
    const fallbackDefault = propMatch?.[2]?.trim();
    const setting = property && !/secret|password|credential|token/i.test(property)
      ? lookupSetting(s.package_root, property)
      : undefined;

    let resolvedValue: string | undefined;
    const pickSingleValue = (st: ChannelSetting | undefined): string | undefined => {
      if (!st?.authoritative) return undefined;
      if (st.values.size === 1) return [...st.values][0];
      const concrete = [...st.values].filter((v) => !/[#$]\{/.test(v));
      return concrete.length === 1 ? concrete[0] : undefined;
    };
    if (beanSpelMatch?.[1] && beanSpelMatch[2]) {
      resolvedValue = resolveBeanField(beanSpelMatch[1], beanSpelMatch[2]);
    } else if (pickSingleValue(setting)) {
      resolvedValue = pickSingleValue(setting);
      // Resolve one hop of nested `${other.key:default}` inside the config value
      const nested = resolvedValue?.match(/^\$\{([\w.-]+)(?::([^}]*))?\}$/);
      if (nested?.[1]) {
        const nestedSetting = lookupSetting(s.package_root, nested[1]);
        const nestedVal = pickSingleValue(nestedSetting);
        if (nestedVal) {
          resolvedValue = nestedVal;
        } else if (nested[2]?.trim()) {
          resolvedValue = nested[2].trim();
        } else {
          resolvedValue = undefined;
        }
      }
    } else if (!setting && fallbackDefault && !/[#$]\{/.test(fallbackDefault)) {
      resolvedValue = fallbackDefault;
    }

    if (resolvedValue) {
      const channels = splitMatch ? resolvedValue.split(",").map(x => x.trim()).filter(Boolean) : [resolvedValue.trim()];
      const normalizeChannel = (c: string): { channel: string; parameterized: boolean } | undefined => {
        if (/^[\w.-]+$/.test(c)) return { channel: c, parameterized: false };
        // Environment-parameterized template with concrete literal segments (e.g. "orders.${ENV}.events")
        if (/^(?:[\w.-]*\$\{[\w.-]+(?::[^}]*)?\}[\w.-]*)+$/.test(c)) {
          const literalOnly = c.replace(/\$\{[^}]+\}/g, "").replace(/[._-]+/g, "");
          if (literalOnly.length >= 4) {
            return {
              channel: c.replace(/\$\{([\w.-]+)(?::[^}]*)?\}/g, "{$1}"),
              parameterized: true,
            };
          }
        }
        return undefined;
      };
      const normalized = channels.map(normalizeChannel);
      if (normalized.length > 0 && normalized.every((n): n is { channel: string; parameterized: boolean } => Boolean(n))) {
        return normalized.map(({ channel, parameterized }) => ({
          ...s,
          surface_id: `${s.kind}:${channel}`,
          details: { ...s.details, channel, expression, ...(parameterized ? { parameterized: true } : {}) },
        }));
      }
    }
    if (/(?:^|\/)test-[^/]+(?:\/|$)/i.test(s.package_root) || /(?:^|\/)test-[^/]+(?:\/|$)/i.test(s.file)) {
      return [];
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

  // Pre-collect config-backed HTTP base URLs per package_root and by config key leaf
  // so relative-path HTTP calls or interpolated `{BaseUrl}/v1/...` targets can be resolved deterministically.
  const configUrlByLeaf = new Map<string, Set<string>>();
  for (const [k, v] of configIndex.entries()) {
    if (!/^https?:\/\//i.test(v)) continue;
    if (NON_SERVICE_CONFIG_KEY_RX.test(k)) continue;
    try {
      const u = new URL(v);
      if (IGNORED_URL_HOST_RX.test(u.hostname)) continue;
    } catch {
      continue;
    }
    const leaf = k.split(".").pop()!;
    const set = configUrlByLeaf.get(leaf) ?? new Set<string>();
    set.add(v);
    configUrlByLeaf.set(leaf, set);
  }

  const CONFIG_URL_EXTRACTORS = new Set([
    "config-service-url",
    "dotnet-appsettings-http-client",
    "appsettings-http-client",
    "spring-config-http-client",
  ]);
  const pkgConfigHosts = new Map<string, Set<string>>();
  const pkgConfigEntries = new Map<string, Array<{ key: string; host: string }>>();
  for (const s of surfaces) {
    if (s.kind !== "outbound_call" || !CONFIG_URL_EXTRACTORS.has(s.extractor)) continue;
    const host = typeof s.details?.host === "string" ? s.details.host : undefined;
    if (!host || IGNORED_URL_HOST_RX.test(host.split(":")[0]!)) continue;
    const hSet = pkgConfigHosts.get(s.package_root) ?? new Set<string>();
    hSet.add(host);
    pkgConfigHosts.set(s.package_root, hSet);
    const cfgKey = String(s.details?.config_key ?? s.details?.section ?? s.symbol ?? "").toLowerCase();
    if (cfgKey) {
      const list = pkgConfigEntries.get(s.package_root) ?? [];
      list.push({ key: cfgKey, host });
      pkgConfigEntries.set(s.package_root, list);
    }
  }

  const lookupConfigUrl = (rawKey: string): string | undefined => {
    const key = rawKey.toLowerCase().replace(/:/g, ".");
    const direct =
      configIndex.get(key) ??
      configIndex.get(key.replace(/_/g, ".")) ??
      configIndex.get(`values.${key}`);
    if (direct && /^https?:\/\//i.test(direct)) return direct;
    const leaf = key.split(".").pop()!;
    const byLeaf = configUrlByLeaf.get(leaf);
    if (byLeaf && byLeaf.size === 1) return [...byLeaf][0];
    return undefined;
  };

  return surfaces.map((s) => {
    if (s.kind === "outbound_call") {
      const details = { ...(s.details ?? {}) };
      const rawTarget = typeof details.target === "string" ? details.target : undefined;
      if (rawTarget && (rawTarget.includes("${") || rawTarget.includes("{") || rawTarget.includes("%"))) {
        let changed = false;
        const resolvedTarget = rawTarget
          .replace(
            /\$\{(?:process\.env\.|import\.meta\.env\.|env\.|config\.)?([A-Za-z0-9_.:-]+)\}/g,
            (full, rawKey: string) => {
              const val = lookupConfigUrl(rawKey);
              if (val) {
                changed = true;
                return val.replace(/\/+$/, "");
              }
              return full;
            },
          )
          .replace(
            /(?<!\$)\{(?:this\.|_options\.|options\.|config\.|_config\.)?([A-Za-z0-9_.:-]+)\}/g,
            (full, rawKey: string) => {
              const val = lookupConfigUrl(rawKey);
              if (val) {
                changed = true;
                return val.replace(/\/+$/, "");
              }
              return full;
            },
          )
          .replace(/%([A-Za-z0-9_.:-]+)%/g, (full, rawKey: string) => {
            const val = lookupConfigUrl(rawKey);
            if (val) {
              changed = true;
              return val.replace(/\/+$/, "");
            }
            return full;
          });
        if (changed && /^https?:\/\//i.test(resolvedTarget)) {
          try {
            const parsed = new URL(resolvedTarget.replace(/\$\{[^}]+\}|\{[^}]+\}/g, "param"));
            if (!IGNORED_URL_HOST_RX.test(parsed.hostname)) {
              details.target = resolvedTarget;
              details.host = parsed.host;
              details.resolved_via_config = true;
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

      // Link relative-path source HTTP calls (no host) to an unambiguous package config host
      // (either a unique file-stem match in config keys, or the sole configured service host in the package).
      if (
        s.denominator === "source_heuristic" &&
        !details.host &&
        typeof details.path === "string" &&
        details.path.startsWith("/")
      ) {
        const fileStem = path
          .basename(s.file, path.extname(s.file))
          .toLowerCase()
          .replace(/(?:client|service|api|adapter|gateway|http|proxy|controller|handler|helper)$/g, "")
          .replace(/[^a-z0-9]/g, "");
        let matchedHost: string | undefined;
        const candidateEntries = pkgConfigEntries.get(s.package_root) ?? pkgConfigEntries.get(".") ?? [];
        if (fileStem.length >= 3) {
          const stemMatches = new Set(
            candidateEntries
              .filter((e) => e.key.replace(/[^a-z0-9]/g, "").includes(fileStem))
              .map((e) => e.host),
          );
          if (stemMatches.size === 1) matchedHost = [...stemMatches][0];
        }
        if (!matchedHost) {
          const allPkgHosts = pkgConfigHosts.get(s.package_root) ?? pkgConfigHosts.get(".");
          if (allPkgHosts && allPkgHosts.size === 1) matchedHost = [...allPkgHosts][0];
        }
        if (matchedHost) {
          details.host = matchedHost;
          details.resolved_via_config = true;
          return { ...s, details };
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
      if (classifyCloudStorageHost(parsed.hostname)) continue;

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

const STRONG_STORAGE_VALUE_RX =
  /^(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|mariadb|sqlserver|mssql|jdbc:|r2dbc:|rediss?|valkeys?|memcached|s3a?|gs|sqlite):/i;
const STRONG_STORAGE_CONN_STR_RX =
  /(?:AccountEndpoint\s*=|DefaultEndpointsProtocol\s*=|(?:Server|Data Source|Host)\s*=[^;]+;\s*(?:Database|Initial Catalog)\s*=)/i;
const NON_STORE_ENV_KEY_RX =
  /(?:servicebus|eventhub|eventgrid|rabbitmq|amqp|kafka|appinsights|applicationinsights|instrumentation|sentry|otel|telemetry|datadog|logging|serilog|smtp|mail)/i;

/**
 * Extracts exact database/storage connection surfaces (e.g. Cosmos DB SQL vs Cosmos DB Mongo
 * vs MongoDB Atlas vs AWS RDS/DocumentDB vs Azure SQL/Redis/Blob) from `.env*` and
 * `local.settings.json` files.
 */
export function extractConfigStoreSurfaces(
  repoDir: string,
  allFiles: readonly string[],
  packageRoots: readonly PackageRoot[],
): SurfaceRecord[] {
  const surfaces: SurfaceRecord[] = [];
  const seen = new Set<string>();

  const candidates = allFiles.filter((abs) => {
    const rel = path.relative(repoDir, abs).replace(/\\/g, "/");
    if (TEST_DIR_RX.test(rel)) return false;
    const base = path.basename(abs).toLowerCase();
    return isDotEnvFile(base) || base === "local.settings.json";
  });

  // Load prod/base files first so real production endpoints win over .env.example / .env.local
  const prio = (f: string): number => {
    const b = path.basename(f).toLowerCase();
    if (/prod|production/.test(b)) return 0;
    if (b === ".env") return 1;
    if (/staging|stage/.test(b)) return 2;
    if (b === "local.settings.json") return 3;
    return 4;
  };
  candidates.sort((a, b) => prio(a) - prio(b) || a.localeCompare(b));

  for (const absFile of candidates) {
    const relFile = path.relative(repoDir, absFile).replace(/\\/g, "/");
    const base = path.basename(absFile).toLowerCase();
    let raw: string;
    try {
      raw = fs.readFileSync(absFile, "utf8");
    } catch {
      continue;
    }

    const flat = new Map<string, string>();
    if (isDotEnvFile(base)) {
      parseDotEnvFlat(raw, flat);
    } else {
      const doc = parseJsonWithComments(raw);
      if (doc) flattenObject(doc, "", flat);
    }

    const pkgRoot = resolvePackageRoot(relFile, packageRoots);
    for (const [key, val] of flat.entries()) {
      const trimmed = val.trim();
      if (!trimmed || trimmed.includes("${") || trimmed.includes("{{")) continue;
      if (NON_STORE_ENV_KEY_RX.test(key) || /^(?:amqps?|sb):\/\//i.test(trimmed)) continue;

      const isStrong =
        STRONG_STORAGE_VALUE_RX.test(trimmed) ||
        STRONG_STORAGE_CONN_STR_RX.test(trimmed) ||
        Boolean(classifyCloudStorageHost(trimmed));
      if (!isStrong) continue;

      const cls = classifyStorageConnection(trimmed, key);
      if (!cls) continue;

      const keyLeaf = key.split(".").pop() ?? key;
      const tbl =
        (cls.database ??
          cls.account_host?.split(".")[0] ??
          keyLeaf.replace(/(?:_?(?:uri|url|connection_?string|conn_?str|endpoint|host|dsn))$/i, "")) ||
        cls.store_kind;
      const dedupeKey = `${pkgRoot}|${tbl.toLowerCase()}|${cls.store_kind}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      surfaces.push({
        surface_id: `table:${tbl}`,
        kind: "table",
        facet: "stores",
        package_root: pkgRoot,
        denominator: "declarative_spec",
        extractor: "config-store-connection",
        file: relFile,
        symbol: key,
        details: {
          table: tbl,
          config_key: key,
          ...storageDetailsFields(cls),
          ...(cls.database && cls.database !== tbl ? { database: cls.database } : {}),
        },
      });
    }
  }

  return surfaces;
}
