import fs from "node:fs";
import path from "node:path";
import type { Cite, CodeHome, Freshness, FreshnessStatus, ResolvedCite } from "@groundwork/schema";
import { combineFreshnessStatus } from "@groundwork/schema";

const DEFAULT_DOC_STALE_DAYS = 180;

export interface CiteResolutionContext {
  readonly homes?: Readonly<Record<string, CodeHome>>;
  readonly default_home_key?: string;
  readonly cite_base?: string;
  readonly doc_stale_days?: number;
  readonly now_ms?: number;
}

/**
 * Parse a compact code citation string into structured components.
 * Supports:
 * - "<home>:<path>#L<a>-<b> [symbol]"
 * - "<home>:<path>#L<a> [symbol]"
 * - "<home>:<path>"
 * - "#L<a>-<b> [symbol]" (resolved against cite_base)
 */
export function parseCodeCiteString(
  raw: string,
  ctx: CiteResolutionContext = {},
): {
  repo_key?: string;
  code_file?: string;
  lines?: readonly [number, number];
  symbol?: string;
  valid: boolean;
} {
  let text = raw.trim();
  if (!text) return { valid: false };

  let symbol: string | undefined;
  const bracketSym = text.match(/\s+\[([^\]]+)\]\s*$/);
  if (bracketSym) {
    symbol = bracketSym[1]!.trim();
    text = text.slice(0, bracketSym.index).trim();
  } else {
    const bareSym = text.match(/(#L\d+(?:-L?\d+)?)\s+(\S+)\s*$/);
    if (bareSym) {
      symbol = bareSym[2]!.trim();
      text = text.slice(0, bareSym.index! + bareSym[1]!.length).trim();
    }
  }

  // Handle cite_base shorthand "#L12-20"
  if (text.startsWith("#")) {
    if (!ctx.cite_base) return { valid: false };
    text = `${ctx.cite_base}${text}`;
  }

  let lines: readonly [number, number] | undefined;
  const lineMatch = text.match(/#L(\d+)(?:-L?(\d+))?$/);
  if (lineMatch) {
    const start = Number(lineMatch[1]);
    const end = lineMatch[2] ? Number(lineMatch[2]) : start;
    lines = [start, Math.max(start, end)];
    text = text.slice(0, lineMatch.index);
  }

  const colonIdx = text.indexOf(":");
  let homeKey: string | undefined;
  let relFile: string;
  if (colonIdx > 0) {
    homeKey = text.slice(0, colonIdx);
    relFile = text.slice(colonIdx + 1);
  } else {
    homeKey = ctx.default_home_key;
    relFile = text;
  }

  relFile = relFile.replace(/^\/+/, "");
  if (!relFile) return { valid: false };

  const home = homeKey && ctx.homes ? ctx.homes[homeKey] : undefined;
  const repoKey = home?.repo ?? homeKey;
  const codeFile =
    home?.path && home.path !== "." && !relFile.startsWith(`${home.path}/`)
      ? `${home.path.replace(/\/+$/, "")}/${relFile}`
      : relFile;

  return {
    ...(repoKey ? { repo_key: repoKey } : {}),
    code_file: codeFile,
    ...(lines ? { lines } : {}),
    ...(symbol ? { symbol } : {}),
    valid: true,
  };
}

/** Resolve any of the 4 Cite variants into a normalized ResolvedCite with freshness status. */
export function resolveCite(raw: Cite, ctx: CiteResolutionContext = {}): ResolvedCite {
  const nowMs = ctx.now_ms ?? Date.now();
  const staleDays = ctx.doc_stale_days ?? DEFAULT_DOC_STALE_DAYS;

  if (typeof raw === "string") {
    const parsed = parseCodeCiteString(raw, ctx);
    return {
      raw,
      kind: "code",
      ...(parsed.repo_key ? { repo_key: parsed.repo_key } : {}),
      ...(parsed.code_file ? { code_file: parsed.code_file } : {}),
      ...(parsed.lines ? { lines: parsed.lines } : {}),
      ...(parsed.symbol ? { symbol: parsed.symbol } : {}),
      status: parsed.valid ? "unverified" : "stale",
      ...(parsed.valid ? {} : { reason: `Invalid code citation format: ${raw}` }),
    };
  }

  if ("code" in raw) {
    const parsed = parseCodeCiteString(raw.code, ctx);
    return {
      raw,
      kind: "code",
      ...(parsed.repo_key ? { repo_key: parsed.repo_key } : {}),
      ...(parsed.code_file ? { code_file: parsed.code_file } : {}),
      ...(parsed.lines ? { lines: parsed.lines } : {}),
      ...(raw.symbol ?? parsed.symbol ? { symbol: raw.symbol ?? parsed.symbol } : {}),
      status: parsed.valid ? "unverified" : "stale",
      ...(parsed.valid ? {} : { reason: `Invalid code citation format: ${raw.code}` }),
    };
  }

  if ("evidence" in raw) {
    return {
      raw,
      kind: "evidence",
      url_or_ref: raw.evidence,
      status: "fresh",
    };
  }

  if ("doc" in raw) {
    const parsedMs = Date.parse(raw.retrieved_at);
    const isStale = Number.isFinite(parsedMs) && nowMs - parsedMs > staleDays * 86_400_000;
    return {
      raw,
      kind: "doc",
      url_or_ref: raw.doc,
      retrieved_at: raw.retrieved_at,
      status: isStale ? "stale" : "fresh",
      ...(isStale ? { reason: `Doc citation retrieved_at ${raw.retrieved_at} exceeds ${staleDays}d TTL` } : {}),
    };
  }

  const parsedMs = Date.parse(raw.snapshot_at);
  const isStale = Number.isFinite(parsedMs) && nowMs - parsedMs > staleDays * 86_400_000;
  return {
    raw,
    kind: "catalog",
    url_or_ref: `${raw.source}:${raw.ref}`,
    retrieved_at: raw.snapshot_at,
    status: isStale ? "stale" : "fresh",
    ...(isStale ? { reason: `Catalog snapshot_at ${raw.snapshot_at} exceeds ${staleDays}d TTL` } : {}),
  };
}

/** Summarize an array of ResolvedCites into an entity/edge Freshness object. */
export function summarizeFreshness(
  cites: readonly ResolvedCite[],
  meta: { readonly checked_at_commit?: string; readonly head_commit?: string } = {},
): Freshness {
  if (cites.length === 0) {
    return {
      status: "unverified",
      ...(meta.checked_at_commit ? { checked_at_commit: meta.checked_at_commit } : {}),
      ...(meta.head_commit ? { head_commit: meta.head_commit } : {}),
      moved_cites: 0,
      stale_cites: 0,
      unverified_cites: 0,
    };
  }

  let moved = 0;
  let stale = 0;
  let unverified = 0;
  const statuses: FreshnessStatus[] = [];

  for (const c of cites) {
    statuses.push(c.status);
    if (c.status === "moved") moved++;
    else if (c.status === "stale") stale++;
    else if (c.status === "unverified") unverified++;
  }

  return {
    status: combineFreshnessStatus(statuses),
    ...(meta.checked_at_commit ? { checked_at_commit: meta.checked_at_commit } : {}),
    ...(meta.head_commit ? { head_commit: meta.head_commit } : {}),
    moved_cites: moved,
    stale_cites: stale,
    unverified_cites: unverified,
  };
}

export interface MovedCiteRewrite {
  readonly yaml_file: string;
  readonly old_range: string;
  readonly new_range: string;
  readonly code_file: string;
}

/**
 * Deterministically rewrites moved `#L<a>-<b>` line ranges in workspace YAML files
 * without re-serializing YAML (preserving all comments, formatting, and ordering).
 */
export function reanchorMovedCitesInSpace(
  spaceDir: string,
  moves: readonly {
    readonly code_file: string;
    readonly old_lines: readonly [number, number];
    readonly new_lines: readonly [number, number];
  }[],
  write: boolean,
): readonly MovedCiteRewrite[] {
  if (moves.length === 0) return [];
  const rewrites: MovedCiteRewrite[] = [];

  const yamlFiles: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === ".groundwork" || ent.name === "evidence" || ent.name === "plans") {
        continue;
      }
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && (ent.name.endsWith(".yaml") || ent.name.endsWith(".yml"))) {
        yamlFiles.push(full);
      }
    }
  };
  walk(spaceDir);

  for (const absFile of yamlFiles) {
    let text = fs.readFileSync(absFile, "utf8");
    let modified = false;
    const relYaml = path.relative(spaceDir, absFile).split(path.sep).join("/");

    for (const m of moves) {
      const oldSpan = m.old_lines[0] === m.old_lines[1] ? `#L${m.old_lines[0]}` : `#L${m.old_lines[0]}-${m.old_lines[1]}`;
      const newSpan = m.new_lines[0] === m.new_lines[1] ? `#L${m.new_lines[0]}` : `#L${m.new_lines[0]}-${m.new_lines[1]}`;
      if (oldSpan === newSpan) continue;

      const escapedFile = m.code_file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const escapedOld = oldSpan.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(${escapedFile})${escapedOld}(?=\\b|\\s|["'\\]]|$)`, "g");
      if (re.test(text)) {
        text = text.replace(re, `$1${newSpan}`);
        modified = true;
        rewrites.push({
          yaml_file: relYaml,
          old_range: `${m.code_file}${oldSpan}`,
          new_range: `${m.code_file}${newSpan}`,
          code_file: m.code_file,
        });
      }
    }

    if (modified && write) {
      fs.writeFileSync(absFile, text, "utf8");
    }
  }

  return rewrites;
}
