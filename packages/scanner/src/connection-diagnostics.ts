import path from "node:path";
import { apiObservationRole, isApiFixtureFile, isDeclarationOnlyOutbound } from "@groundwork/schema";
import type { PackageRoot, PackageStructure, ScanIssue, SurfaceRecord } from "@groundwork/schema";

const serverFrameworks = new Set([
  "express", "fastify", "hono", "@nestjs/core", "aspnetcore", "spring-web", "fastapi", "django",
  "flask", "gin", "go-chi", "echo", "fiber", "gorilla-mux", "go-httpserver", "go-huma", "axum", "actix-web",
]);

const UI_CLIENT_FRAMEWORK_RX = /^(?:maui|dotnet-maui|blazor|expo|expo-router|react-native)$/i;
const UI_CLIENT_DEP_RX = /^(?:expo|expo-router|react-native|microsoft\.maui|microsoft\.aspnetcore\.components)/i;

const STATIC_ASSET_EXT_RX =
  /\.(?:json|wasm|png|jpe?g|svg|webp|gif|ico|css|html?|txt|bin|glb|gltf|mp3|wav|ogg|woff2?|ttf|otf|csv|xml|ya?ml)(?:[?#].*)?$/i;

const RELATIVE_ASSET_FETCH_LINE_RX =
  /\bfetch\s*\(\s*["'`](?:\.\/)?(?!https?:\/\/|\/api\/)[^"'`:/?#\s][^"'`\s]*\.(?:json|wasm|png|jpe?g|svg|webp|gif|ico|css|html?|txt|bin|glb|gltf|mp3|wav|ogg|woff2?|ttf|otf)(?:[?#][^"'`\s]*)?["'`]/i;

/** Returns true for test, load-generator, example, fixture, or dev-preview paths that should not emit production runtime surfaces/errors. */
export function isNonProductionPath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  if (!norm || norm === ".") return false;
  return (
    /(?:^|\/)(?:\.github|\.agents|\.claude|testutils|testfixtures|tests?|__tests__|__mocks__|e2e|load-generator|load_generator|loadgen|examples|samples|preview|benchmarks?|fixtures?|mocks?)(?:\/|$)/i.test(norm) ||
    /(?:^|\/)[^/]+\.(?:[a-z0-9]*tests?)(?:\/|$)/i.test(norm) ||
    /(?:^|\/)(?:locustfile\.py|.*testsetup.*\.go|.*_test\.go|.*\.(?:test|spec)\.[a-z0-9]+)$/i.test(norm)
  );
}

/** Returns true for generated OpenAPI client SDK folders (e.g. openapi-python-client). */
export function isGeneratedClientSdkPath(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  if (!norm || norm === ".") return false;
  return (
    /(?:^|\/)(?:openapi[_-]?client|openapi[_-]?python[_-]?client)(?:\/|$)/i.test(norm) ||
    /(?:^|\/)providers\/[^/]+\/client\/(?:api|models)(?:\/|$)/i.test(norm)
  );
}

/** Returns true when an outbound_call represents a relative static asset fetch (e.g. fetch('config.json'), fetch('./images.json')). */
export function isRelativeAssetFetch(
  surface: SurfaceRecord,
  absRepo?: string,
  readFile?: (absPath: string) => string | undefined,
): boolean {
  const details = (surface.details ?? {}) as Record<string, unknown>;
  if (details.asset_fetch === true) return true;
  const candidate =
    typeof details.url === "string"
      ? details.url.trim()
      : typeof details.path === "string"
        ? details.path.trim()
        : "";
  if (candidate && !/^https?:\/\//i.test(candidate) && !candidate.startsWith("/api/") && STATIC_ASSET_EXT_RX.test(candidate)) {
    return true;
  }
  if (absRepo && readFile && surface.file && surface.lines?.[0]) {
    const content = readFile(path.join(absRepo, surface.file));
    if (content) {
      const lineText = content.split("\n")[surface.lines[0] - 1] ?? "";
      if (RELATIVE_ASSET_FETCH_LINE_RX.test(lineText)) return true;
    }
  }
  return false;
}

function hasConcreteOutboundPath(surface: SurfaceRecord): boolean {
  const details = (surface.details ?? {}) as Record<string, unknown>;
  if (details.dynamic !== true) return true;
  const p = typeof details.path === "string" ? details.path.trim() : "";
  if (p.startsWith("/") && p.length > 1) return true;
  const rp = typeof details.resolved_path === "string" ? details.resolved_path.trim() : "";
  if (rp.startsWith("/") && rp.length > 1) return true;
  return false;
}

export interface ConnectionDiagnosticsOptions {
  readonly absRepo?: string;
  readonly readFile?: (absPath: string) => string | undefined;
}

/** Report missing directions only where there is independent evidence to expect them. */
export function connectionDiagnostics(
  packages: readonly PackageRoot[],
  surfaces: readonly SurfaceRecord[],
  structure: readonly PackageStructure[],
  opts?: ConnectionDiagnosticsOptions,
): ScanIssue[] {
  const issues: ScanIssue[] = [];
  const byPackage = new Map<string, SurfaceRecord[]>();
  for (const s of surfaces) {
    if (isApiFixtureFile(s.file)) continue;
    if (s.kind === "outbound_call" && (isNonProductionPath(s.file) || isGeneratedClientSdkPath(s.file))) continue;
    const records = byPackage.get(s.package_root) ?? [];
    records.push(s);
    byPackage.set(s.package_root, records);
  }
  const structures = new Map(structure.map(p => [p.package_root, p]));
  const pkgNamesWithOutboundCalls = new Set<string>();
  for (const p of packages) {
    const pRecords = byPackage.get(p.path) ?? [];
    if (
      pRecords.some(
        s => s.kind === "outbound_call" && s.denominator === "source_heuristic" && !isDeclarationOnlyOutbound(s),
      )
    ) {
      pkgNamesWithOutboundCalls.add(p.name.toLowerCase());
    }
  }
  for (const pkg of packages) {
    const pkgStructure = structures.get(pkg.path);
    if (
      !pkgStructure?.source_files ||
      isApiFixtureFile(pkg.manifest) ||
      isNonProductionPath(pkg.path) ||
      isGeneratedClientSdkPath(pkg.path) ||
      /(?:^|\/)(?:examples?|samples?|benchmarks?|tools)(?:\/|$)/i.test(pkg.path)
    ) {
      continue;
    }
    const records = byPackage.get(pkg.path) ?? [];
    const inbound = records.filter(s => (s.kind === "route" || s.kind === "ws_channel") && ["implementation", "conditional"].includes(apiObservationRole(s) ?? ""));
    const declarations = records.filter(s => apiObservationRole(s) === "spec_only");
    const fragments = records.filter(s => apiObservationRole(s) === "router_fragment");
    const clients = records.filter(s => s.kind === "outbound_call");
    const calls = clients.filter(s => s.denominator === "source_heuristic" && !isDeclarationOnlyOutbound(s));
    const hints = clients.filter(s => s.denominator !== "source_heuristic" || isDeclarationOnlyOutbound(s));

    // Check manifest & entrypoints for UI client/host (.NET MAUI, Blazor) or background worker (BackgroundService/IHostedService)
    let isMauiOrBlazorManifest = false;
    let hasHostedWorkerCode = false;
    let hasBlazorHostCode = false;
    if (opts?.absRepo && opts?.readFile) {
      if (pkg.manifest && pkg.manifest.toLowerCase().endsWith(".csproj")) {
        const csproj = opts.readFile(path.join(opts.absRepo, pkg.manifest));
        if (csproj && (/<UseMaui>\s*true\s*<\/UseMaui>/i.test(csproj) || /Microsoft\.NET\.Sdk\.BlazorWebAssembly/i.test(csproj))) {
          isMauiOrBlazorManifest = true;
        }
      }
      for (const ep of pkgStructure.entrypoints) {
        if (!ep.path) continue;
        const epContent = opts.readFile(path.join(opts.absRepo, ep.path));
        if (!epContent) continue;
        if (/\b(?:BackgroundService|IHostedService|AddHostedService|AddSubscription)\b/.test(epContent)) {
          hasHostedWorkerCode = true;
        }
        if (/\bMapRazorComponents\b/.test(epContent)) {
          hasBlazorHostCode = true;
        }
      }
    }

    const hasScreens = records.some(s => s.kind === "screen");
    const isUiClientOrHost =
      hasScreens ||
      isMauiOrBlazorManifest ||
      hasBlazorHostCode ||
      pkg.frameworks.some(f => UI_CLIENT_FRAMEWORK_RX.test(f.name)) ||
      (pkg.key_dependencies ?? []).some(d => UI_CLIENT_DEP_RX.test(d));
    const background =
      hasHostedWorkerCode ||
      records.some(
        s =>
          s.kind === "job" ||
          s.facet === "jobs" ||
          s.facet === "messages_consumed" ||
          (s.kind === "subscription" && apiObservationRole(s) !== "spec_only"),
      );
    const framework = pkg.frameworks.find(f => serverFrameworks.has(f.name.toLowerCase()));
    const deployed = pkgStructure.entrypoints.some(ep => ep.kind === "binary" || ep.kind === "container" ||
      ep.kind === "script" && /^(?:npm run )?(?:start|dev)$/.test(ep.name));
    const hostEvidence = deployed || !!inbound.length || !!fragments.length;
    const issue = (code: ScanIssue["code"], message: string, file: string, line?: number) =>
      issues.push({ code, package_root: pkg.path, file, ...(line !== undefined ? { line } : {}), message });
    if (framework && hostEvidence && !inbound.length && !isUiClientOrHost && (!background || declarations.length || fragments.length)) {
      if (!background) {
        issue("no_observed_inbound_api",
          `Detected ${framework.name} and ${pkgStructure.source_files} source files, but no implemented API route. Found ${declarations.length} declaration(s) and ${fragments.length} unresolved router registration(s). Check server startup and route mounts.`,
          fragments[0]?.file ?? declarations[0]?.file ?? pkg.manifest);
      }
    }
    const nonAssetCalls = calls.filter(c => !isRelativeAssetFetch(c, opts?.absRepo, opts?.readFile));
    const hasSiblingDepOutbound = (pkg.declared_dependencies ?? []).some(dep =>
      pkgNamesWithOutboundCalls.has(dep.toLowerCase()),
    );
    if (hostEvidence && hints.length && !calls.length && !hasSiblingDepOutbound) {
      issue("no_observed_outbound_api",
        `Found ${hints.length} client/configuration observation(s) but no outbound API call in source. Check whether the client is invoked or the configuration is unused.`, hints[0]!.file);
    } else if (nonAssetCalls.length && nonAssetCalls.every(c => !hasConcreteOutboundPath(c))) {
      issue("only_dynamic_api_calls", `All ${nonAssetCalls.length} outbound API call observation(s) have unresolved destinations. Inspect URL construction at the call sites.`, nonAssetCalls[0]!.file);
    }
    const dynamicGqlCalls = calls.filter(c => (c.details as Record<string, unknown> | undefined)?.dynamic_query === true);
    if (dynamicGqlCalls.length > 0) {
      const byFile = new Map<string, SurfaceRecord[]>();
      for (const c of dynamicGqlCalls) {
        const list = byFile.get(c.file) ?? [];
        list.push(c);
        byFile.set(c.file, list);
      }
      for (const [file, fileCalls] of byFile) {
        const reasons = [...new Set(
          fileCalls.map(c => {
            const d = (c.details ?? {}) as Record<string, unknown>;
            const builder = typeof d.query_builder === "string" ? d.query_builder : undefined;
            const reason = typeof d.dynamic_reason === "string" ? d.dynamic_reason : undefined;
            if (builder) return `query builder: ${builder}`;
            if (reason) return reason.replace(/_/g, " ");
            return "dynamic query";
          }),
        )];
        const firstLine = fileCalls[0]?.lines?.[0];
        issue(
          "dynamic_graphql_query",
          `Found ${fileCalls.length} dynamically compiled/constructed GraphQL query call(s) (${reasons.join(", ")}). Target GraphQL operations cannot be statically resolved; inspect the query construction and model target calls or triage.`,
          file,
          firstLine,
        );
      }
    }
    if (fragments.length) issue("unresolved_router_mount",
      `${fragments.length} router registration(s) have no resolved application mount. Inspect imports and dynamic registrations.`, fragments[0]!.file);
  }
  return issues;
}
