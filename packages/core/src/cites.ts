import fs from "node:fs";
import path from "node:path";
import type {
  AnchorCheckResult,
  Cite,
  CodeHome,
  Freshness,
  FreshnessStatus,
  ResolvedCite,
} from "@groundwork/schema";
import { combineFreshnessStatus } from "@groundwork/schema";
import { isArchivedCapabilityRevisionDir } from "./capability-tree-hash.js";
import type { SpaceModel } from "./model.js";
import type { StepGraph } from "./step-graph.js";

const DEFAULT_DOC_STALE_DAYS = 180;

export interface CiteResolutionContext {
  readonly homes?: Readonly<Record<string, CodeHome>>;
  readonly default_home_key?: string;
  readonly cite_base?: string;
  readonly doc_stale_days?: number;
  readonly now_ms?: number;
  /** Optional map of repo_key -> local checkout path for on-disk file/line verification */
  readonly repo_dirs?: ReadonlyMap<string, string>;
  /** Optional map of `${repo_key}:${code_file}#L${start}-${end}` (or `${code_file}#L...`) -> AnchorCheckResult */
  readonly anchor_checks?: ReadonlyMap<string, AnchorCheckResult>;
  /** Optional shared cache of absFile -> line count (or -1 if missing) for fast verification */
  readonly file_line_cache?: Map<string, number>;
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
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) return { valid: false };
    lines = [start, end];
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

function getFileLineCount(absFile: string, cache?: Map<string, number>): number {
  if (cache?.has(absFile)) return cache.get(absFile)!;
  let count = -1;
  try {
    if (fs.existsSync(absFile) && fs.statSync(absFile).isFile()) {
      const content = fs.readFileSync(absFile, "utf8");
      count = content ? content.split("\n").length - Number(content.endsWith("\n")) : 0;
    }
  } catch {
    count = -1;
  }
  cache?.set(absFile, count);
  return count;
}

function verifyCodeCite(
  parsed: ReturnType<typeof parseCodeCiteString>,
  ctx: CiteResolutionContext,
): { status: FreshnessStatus; reason?: string; new_lines?: readonly [number, number] } {
  if (!parsed.valid || !parsed.code_file) {
    return { status: "stale", reason: "Invalid code citation format" };
  }

  // 1. Check precomputed cite-anchor results if available
  if (ctx.anchor_checks && parsed.lines) {
    const span = `#L${parsed.lines[0]}-${parsed.lines[1]}`;
    const hit =
      (parsed.repo_key ? ctx.anchor_checks.get(`${parsed.repo_key}:${parsed.code_file}${span}`) : undefined) ??
      ctx.anchor_checks.get(`${parsed.code_file}${span}`);
    if (hit) {
      if (hit.status === "unchanged") return { status: "fresh" };
      if (hit.status === "moved") {
        return {
          status: "moved",
          new_lines: hit.new_lines,
          reason: `Cited lines moved from L${hit.old_lines[0]}-${hit.old_lines[1]} to L${hit.new_lines?.[0]}-${hit.new_lines?.[1]}`,
        };
      }
      if (hit.status === "missing_file") {
        return { status: "stale", reason: `Cited file does not exist: ${parsed.code_file}` };
      }
      return { status: "stale", reason: `Cited lines changed in ${parsed.code_file}` };
    }
  }

  // 2. Check on-disk repository checkout if available
  const repoDir = parsed.repo_key ? ctx.repo_dirs?.get(parsed.repo_key) : undefined;
  if (repoDir) {
    const absFile = path.join(repoDir, parsed.code_file);
    const lineCount = getFileLineCount(absFile, ctx.file_line_cache);
    if (lineCount < 0) {
      return { status: "stale", reason: `Cited file does not exist: ${parsed.code_file}` };
    }
    if (parsed.lines && parsed.lines[1] > lineCount) {
      return {
        status: "stale",
        reason: `Cited line ${parsed.lines[1]} exceeds file length (${lineCount} lines) in ${parsed.code_file}`,
      };
    }
    return { status: "fresh" };
  }

  return { status: "unverified" };
}

/** Resolve any of the 4 Cite variants into a normalized ResolvedCite with freshness status. */
export function resolveCite(raw: Cite, ctx: CiteResolutionContext = {}): ResolvedCite {
  const nowMs = ctx.now_ms ?? Date.now();
  const staleDays = ctx.doc_stale_days ?? DEFAULT_DOC_STALE_DAYS;

  if (typeof raw === "string") {
    const parsed = parseCodeCiteString(raw, ctx);
    const checked = parsed.valid
      ? verifyCodeCite(parsed, ctx)
      : { status: "stale" as const, reason: `Invalid code citation format: ${raw}` };
    return {
      raw,
      kind: "code",
      ...(parsed.repo_key ? { repo_key: parsed.repo_key } : {}),
      ...(parsed.code_file ? { code_file: parsed.code_file } : {}),
      ...(parsed.lines ? { lines: parsed.lines } : {}),
      ...(parsed.symbol ? { symbol: parsed.symbol } : {}),
      status: checked.status,
      ...(checked.reason ? { reason: checked.reason } : {}),
    };
  }

  if ("code" in raw) {
    const parsed = parseCodeCiteString(raw.code, ctx);
    const checked = parsed.valid
      ? verifyCodeCite(parsed, ctx)
      : { status: "stale" as const, reason: `Invalid code citation format: ${raw.code}` };
    return {
      raw,
      kind: "code",
      ...(parsed.repo_key ? { repo_key: parsed.repo_key } : {}),
      ...(parsed.code_file ? { code_file: parsed.code_file } : {}),
      ...(parsed.lines ? { lines: parsed.lines } : {}),
      ...(raw.symbol ?? parsed.symbol ? { symbol: raw.symbol ?? parsed.symbol } : {}),
      status: checked.status,
      ...(checked.reason ? { reason: checked.reason } : {}),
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

export interface IndexedCitation {
  readonly entity_id: string;
  readonly system_id?: string;
  readonly component_id?: string;
  readonly model_file: string;
  readonly resolved: ResolvedCite;
}

/**
 * Collects and resolves all authored YAML citations across a SpaceModel against
 * local repository checkouts (when present) and cite-anchor checks.
 */
export function collectSpaceCitations(
  model: SpaceModel,
  stepGraph: StepGraph,
  opts: {
    readonly anchor_checks?: ReadonlyMap<string, AnchorCheckResult>;
    readonly doc_stale_days?: number;
    readonly now_ms?: number;
  } = {},
): readonly IndexedCitation[] {
  const repoDirs = new Map<string, string>();
  for (const [repoKey, repoCfg] of Object.entries(model.config.repos ?? {})) {
    if (repoCfg.path) {
      const abs = path.isAbsolute(repoCfg.path)
        ? repoCfg.path
        : path.resolve(model.root_dir, repoCfg.path);
      if (fs.existsSync(abs)) repoDirs.set(repoKey, abs);
    }
  }
  const fileLineCache = new Map<string, number>();
  const out: IndexedCitation[] = [];

  const pushCites = (
    cites: readonly Cite[] | undefined,
    singleCite: Cite | undefined,
    meta: {
      entity_id: string;
      system_id?: string;
      component_id?: string;
      model_file: string;
      homes?: Readonly<Record<string, CodeHome>>;
      default_home_key?: string;
      cite_base?: string;
    },
  ) => {
    const all: Cite[] = [];
    if (singleCite !== undefined) all.push(singleCite);
    if (cites) all.push(...cites);
    if (all.length === 0) return;

    const ctx: CiteResolutionContext = {
      homes: meta.homes,
      default_home_key: meta.default_home_key,
      cite_base: meta.cite_base,
      repo_dirs: repoDirs,
      anchor_checks: opts.anchor_checks,
      file_line_cache: fileLineCache,
      doc_stale_days: opts.doc_stale_days,
      now_ms: opts.now_ms,
    };

    for (const raw of all) {
      out.push({
        entity_id: meta.entity_id,
        ...(meta.system_id ? { system_id: meta.system_id } : {}),
        ...(meta.component_id ? { component_id: meta.component_id } : {}),
        model_file: meta.model_file,
        resolved: resolveCite(raw, ctx),
      });
    }
  };

  for (const sys of model.systems) {
    const homes = sys.system.homes;
    const defaultHomeKey = homes ? Object.keys(homes)[0] : undefined;

    for (const st of sys.stores) {
      const stFile = `systems/${sys.slug}/stores/${st.id.replace(/^store:/, "")}.yaml`;
      pushCites(st.cites, undefined, {
        entity_id: st.id,
        system_id: sys.id,
        model_file: stFile,
        homes,
        default_home_key: defaultHomeKey,
      });
      for (const rec of st.records ?? []) {
        pushCites(rec.cites, undefined, {
          entity_id: rec.id,
          system_id: sys.id,
          component_id: st.id,
          model_file: stFile,
          homes,
          default_home_key: defaultHomeKey,
        });
      }
    }

    for (const top of sys.topics) {
      const topFile = `systems/${sys.slug}/topics/${top.id.replace(/^topic:/, "")}.yaml`;
      pushCites(top.cites, undefined, {
        entity_id: top.id,
        system_id: sys.id,
        model_file: topFile,
        homes,
        default_home_key: defaultHomeKey,
      });
      for (const msg of top.messages ?? []) {
        pushCites(msg.cites, undefined, {
          entity_id: msg.id,
          system_id: sys.id,
          component_id: top.id,
          model_file: topFile,
          homes,
          default_home_key: defaultHomeKey,
        });
      }
    }

    for (const comp of sys.components) {
      const compDefaultHome = comp.component.home ?? defaultHomeKey;
      const compFile = `systems/${sys.slug}/components/${comp.slug}/component.yaml`;
      const contractsFile = `systems/${sys.slug}/components/${comp.slug}/contracts.yaml`;
      const screensFile = `systems/${sys.slug}/components/${comp.slug}/screens.yaml`;
      pushCites(comp.component.cites, undefined, {
        entity_id: comp.id,
        system_id: sys.id,
        component_id: comp.id,
        model_file: compFile,
        homes,
        default_home_key: compDefaultHome,
      });

      for (const iface of comp.contracts.interfaces ?? []) {
        for (const ep of iface.entries) {
          pushCites(ep.cites, undefined, {
            entity_id: ep.id,
            system_id: sys.id,
            component_id: comp.id,
            model_file: contractsFile,
            homes,
            default_home_key: compDefaultHome,
          });
        }
      }
      for (const sub of comp.contracts.subscriptions ?? []) {
        pushCites(sub.cites, undefined, {
          entity_id: sub.id,
          system_id: sys.id,
          component_id: comp.id,
          model_file: contractsFile,
          homes,
          default_home_key: compDefaultHome,
        });
      }
      for (const job of comp.contracts.jobs ?? []) {
        pushCites(job.cites, undefined, {
          entity_id: job.id,
          system_id: sys.id,
          component_id: comp.id,
          model_file: contractsFile,
          homes,
          default_home_key: compDefaultHome,
        });
      }
      for (const scr of comp.screens.screens ?? []) {
        pushCites(scr.cites, undefined, {
          entity_id: scr.id,
          system_id: sys.id,
          component_id: comp.id,
          model_file: screensFile,
          homes,
          default_home_key: compDefaultHome,
        });
      }

      for (const h of comp.handlers.handlers) {
        const hFile = h.source_file ?? `systems/${sys.slug}/components/${comp.slug}/handlers.yaml`;
        pushCites(h.cites, undefined, {
          entity_id: h.id,
          system_id: sys.id,
          component_id: comp.id,
          model_file: hFile,
          homes,
          default_home_key: compDefaultHome,
          cite_base: h.cite_base,
        });
        for (const step of stepGraph.byOwner.get(h.id) ?? []) {
          pushCites(step.raw.cites, undefined, {
            entity_id: step.id,
            system_id: sys.id,
            component_id: comp.id,
            model_file: step.source_file,
            homes,
            default_home_key: compDefaultHome,
            cite_base: step.cite_base,
          });
        }
      }
      for (const p of comp.handlers.procedures ?? []) {
        const pFile = p.source_file ?? `systems/${sys.slug}/components/${comp.slug}/handlers.yaml`;
        pushCites(p.cites, undefined, {
          entity_id: p.id,
          system_id: sys.id,
          component_id: comp.id,
          model_file: pFile,
          homes,
          default_home_key: compDefaultHome,
          cite_base: p.cite_base,
        });
        for (const step of stepGraph.byOwner.get(p.id) ?? []) {
          pushCites(step.raw.cites, undefined, {
            entity_id: step.id,
            system_id: sys.id,
            component_id: comp.id,
            model_file: step.source_file,
            homes,
            default_home_key: compDefaultHome,
            cite_base: step.cite_base,
          });
        }
      }
    }
  }

  return out;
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
 * in a single pass per file (avoiding A->B->C double-application, preventing `#L12`
 * from matching `#L12-20`, and handling `<home>:<path>` and `cite_base` shorthands)
 * without re-serializing YAML.
 */
export function reanchorMovedCitesInSpace(
  spaceDir: string,
  moves: readonly {
    readonly repo_key?: string;
    readonly code_file: string;
    readonly old_lines: readonly [number, number];
    readonly new_lines: readonly [number, number];
  }[],
  write: boolean,
): readonly MovedCiteRewrite[] {
  if (moves.length === 0) return [];
  const rewrites: MovedCiteRewrite[] = [];

  // Index moves by `${code_file}|${start}-${end}` and `${code_file}|${start}` for O(1) single-pass lookup
  const formatSpan = (lines: readonly [number, number]) =>
    lines[0] === lines[1] ? `#L${lines[0]}` : `#L${lines[0]}-${lines[1]}`;

  type MoveItem = (typeof moves)[number];
  const movesByFileAndSpan = new Map<string, MoveItem>();
  for (const m of moves) {
    if (m.old_lines[0] === m.new_lines[0] && m.old_lines[1] === m.new_lines[1]) continue;
    const normFile = m.code_file.replace(/^\/+/, "");
    movesByFileAndSpan.set(`${normFile}|${m.old_lines[0]}-${m.old_lines[1]}`, m);
  }
  if (movesByFileAndSpan.size === 0) return [];

  const lookupMove = (fileCandidate: string, start: number, end: number): MoveItem | undefined => {
    const clean = fileCandidate.replace(/^\/+/, "");
    const direct = movesByFileAndSpan.get(`${clean}|${start}-${end}`);
    if (direct) return direct;
    // Also support home-relative paths (e.g. `src/foo.ts` matching `packages/api/src/foo.ts`)
    for (const m of moves) {
      if (m.old_lines[0] !== start || m.old_lines[1] !== end) continue;
      if (m.code_file === clean || m.code_file.endsWith(`/${clean}`)) return m;
    }
    return undefined;
  };

  const yamlFiles: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === ".groundwork" || ent.name === "evidence" || ent.name === "plans") {
        continue;
      }
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (isArchivedCapabilityRevisionDir(full)) continue;
        walk(full);
      } else if (ent.isFile() && (ent.name.endsWith(".yaml") || ent.name.endsWith(".yml"))) {
        yamlFiles.push(full);
      }
    }
  };
  walk(spaceDir);

  // Match either `<optional-home:><path>#L<a>(-L?<b>)?` or standalone `#L<a>(-L?<b>)?` (for cite_base)
  const CITE_TOKEN_RE = /((?:[a-zA-Z0-9_-]+:)?[a-zA-Z0-9_./-]+)?#L(\d+)(?:-L?(\d+))?(?!-L?\d)/g;

  for (const absFile of yamlFiles) {
    const original = fs.readFileSync(absFile, "utf8");
    const relYaml = path.relative(spaceDir, absFile).split(path.sep).join("/");
    const lines = original.split("\n");
    let activeCiteBaseFile: string | undefined;
    let modified = false;

    const updatedLines = lines.map((line) => {
      const cbMatch = line.match(/^\s*cite_base:\s*["']?([^"'\s#]+)["']?/);
      if (cbMatch) {
        const rawBase = cbMatch[1]!;
        const colonIdx = rawBase.indexOf(":");
        activeCiteBaseFile = colonIdx > 0 ? rawBase.slice(colonIdx + 1) : rawBase;
        return line;
      }

      return line.replace(CITE_TOKEN_RE, (fullMatch, filePrefix: string | undefined, sStr: string, eStr: string | undefined) => {
        const start = Number(sStr);
        const end = eStr ? Number(eStr) : start;
        let filePath: string | undefined;
        if (filePrefix) {
          const colonIdx = filePrefix.indexOf(":");
          filePath = colonIdx > 0 ? filePrefix.slice(colonIdx + 1) : filePrefix;
        } else {
          filePath = activeCiteBaseFile;
        }
        if (!filePath) return fullMatch;

        const move = lookupMove(filePath, start, end);
        if (!move) return fullMatch;

        const newSpan = formatSpan(move.new_lines);
        const oldSpan = formatSpan(move.old_lines);
        modified = true;
        rewrites.push({
          yaml_file: relYaml,
          old_range: `${move.code_file}${oldSpan}`,
          new_range: `${move.code_file}${newSpan}`,
          code_file: move.code_file,
        });
        return `${filePrefix ?? ""}${newSpan}`;
      });
    });

    if (modified && write) {
      fs.writeFileSync(absFile, updatedLines.join("\n"), "utf8");
    }
  }

  return rewrites;
}
