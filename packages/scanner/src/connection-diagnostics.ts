import { apiObservationRole, isApiFixtureFile, isDeclarationOnlyOutbound } from "@groundwork/schema";
import type { PackageRoot, PackageStructure, ScanIssue, SurfaceRecord } from "@groundwork/schema";

const serverFrameworks = new Set([
  "express", "fastify", "hono", "@nestjs/core", "aspnetcore", "spring-web", "fastapi", "django",
  "flask", "gin", "go-chi", "echo", "fiber", "gorilla-mux", "go-httpserver", "go-huma", "axum", "actix-web",
]);

/** Report missing directions only where there is independent evidence to expect them. */
export function connectionDiagnostics(packages: readonly PackageRoot[], surfaces: readonly SurfaceRecord[],
  structure: readonly PackageStructure[]): ScanIssue[] {
  const issues: ScanIssue[] = [];
  const byPackage = new Map<string, SurfaceRecord[]>();
  for (const s of surfaces) {
    if (isApiFixtureFile(s.file)) continue;
    const records = byPackage.get(s.package_root) ?? [];
    records.push(s);
    byPackage.set(s.package_root, records);
  }
  const structures = new Map(structure.map(p => [p.package_root, p]));
  for (const pkg of packages) {
    const pkgStructure = structures.get(pkg.path);
    if (!pkgStructure?.source_files || isApiFixtureFile(pkg.manifest) || /(?:^|\/)(?:examples?|samples?|benchmarks?|tools)(?:\/|$)/i.test(pkg.path)) continue;
    const records = byPackage.get(pkg.path) ?? [];
    const inbound = records.filter(s => (s.kind === "route" || s.kind === "ws_channel") && ["implementation", "conditional"].includes(apiObservationRole(s) ?? ""));
    const declarations = records.filter(s => apiObservationRole(s) === "spec_only");
    const fragments = records.filter(s => apiObservationRole(s) === "router_fragment");
    const clients = records.filter(s => s.kind === "outbound_call");
    const calls = clients.filter(s => s.denominator === "source_heuristic" && !isDeclarationOnlyOutbound(s));
    const hints = clients.filter(s => s.denominator !== "source_heuristic" || isDeclarationOnlyOutbound(s));
    const background = records.some(s => s.kind === "job" || s.kind === "subscription" && s.denominator === "source_heuristic");
    const framework = pkg.frameworks.find(f => serverFrameworks.has(f.name.toLowerCase()));
    const deployed = pkgStructure.entrypoints.some(ep => ep.kind === "binary" || ep.kind === "container" ||
      ep.kind === "script" && /^(?:npm run )?(?:start|dev)$/.test(ep.name));
    const hostEvidence = deployed || !!inbound.length || !!fragments.length;
    const issue = (code: ScanIssue["code"], message: string, file: string) =>
      issues.push({ code, package_root: pkg.path, file, message });
    if (framework && hostEvidence && !inbound.length && (!background || declarations.length || fragments.length)) {
      issue("no_observed_inbound_api",
        `Detected ${framework.name} and ${pkgStructure.source_files} source files, but no implemented API route. Found ${declarations.length} declaration(s) and ${fragments.length} unresolved router registration(s). Check server startup and route mounts.`,
        fragments[0]?.file ?? declarations[0]?.file ?? pkg.manifest);
    }
    if (hostEvidence && hints.length && !calls.length) {
      issue("no_observed_outbound_api",
        `Found ${hints.length} client/configuration observation(s) but no outbound API call in source. Check whether the client is invoked or the configuration is unused.`, hints[0]!.file);
    } else if (calls.length && calls.every(c => c.details?.dynamic === true)) {
      issue("only_dynamic_api_calls", `All ${calls.length} outbound API call observation(s) have unresolved destinations. Inspect URL construction at the call sites.`, calls[0]!.file);
    }
    if (fragments.length) issue("unresolved_router_mount",
      `${fragments.length} router registration(s) have no resolved application mount. Inspect imports and dynamic registrations.`, fragments[0]!.file);
  }
  return issues;
}
