import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { SurfaceRecord } from "@groundwork/schema";

const TEST_DIR_RX = /(^|\/)(?:__tests__|tests?|spec|fixtures?|mocks?|e2e)\//i;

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

/**
 * Indexes flattened config key -> value pairs from Spring `application*.yml/.properties`
 * and .NET `appsettings*.json` files. Base and prod files take priority over dev/local.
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
      /^(?:application|bootstrap)(?:-[a-z0-9_-]+)?\.(?:ya?ml|properties)$/i.test(base)
    );
  });

  // Sort so dev/local load first and base/prod overwrite them (highest priority wins)
  const priority = (f: string): number => {
    const b = path.basename(f).toLowerCase();
    if (/prod|production/.test(b)) return 3;
    if (/^(?:appsettings\.json|application\.(?:ya?ml|properties))$/.test(b)) return 2;
    if (/dev|local|test/.test(b)) return 0;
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
    const ext = path.extname(abs).toLowerCase();
    if (ext === ".properties") {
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
