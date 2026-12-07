import type { DbColumnSpec, DbTableSpec } from "../components/shared/DatabaseSchemaView";
import { buildRichEndpoints, type RichEndpointSpec } from "../components/shared/ApiReferenceView";
import type { LoadedComponent, LoadedSystem, ScannedSurface, SpacePayload, StoreFile } from "../types";

const scannedSurfacesCache = new WeakMap<SpacePayload, ScannedSurface[]>();

export function getAllScannedSurfaces(space: SpacePayload): ScannedSurface[] {
  const cached = scannedSurfacesCache.get(space);
  if (cached) return cached;
  const result = Object.values(space.evidence ?? {}).flatMap((ev) => ev.inventory?.surfaces ?? []);
  scannedSurfacesCache.set(space, result);
  return result;
}

export function getComponentHome(sys: LoadedSystem, comp: LoadedComponent): { repo: string; path?: string } | null {
  const homes = sys.system.homes ?? {};
  const key = comp.component.home ?? Object.keys(homes)[0];
  return key ? homes[key] ?? null : null;
}

/**
 * Single source of truth for matching scanned surfaces (OpenAPI, router, WS, Pub/Sub)
 * to a component across System Map, InspectorDrawer, QuickPeekDrawer, EntityDetailPage, and CommandPalette.
 */
export function getComponentScannedSurfaces(
  space: SpacePayload,
  sys: LoadedSystem,
  comp: LoadedComponent,
): readonly ScannedSurface[] {
  const fromCodeInfo = space.component_code_info?.[comp.id]?.matched_surfaces;
  if (fromCodeInfo && fromCodeInfo.length > 0) {
    return fromCodeInfo;
  }

  const all = getAllScannedSurfaces(space);
  const homeInfo = getComponentHome(sys, comp);
  const slug = comp.slug;
  const repoKey = homeInfo?.repo;
  const subPath = homeInfo?.path;

  return all.filter((s) => {
    if (repoKey && s.repo_name && s.repo_name !== repoKey) return false;
    if (subPath && (s.package_root === subPath || s.package_root.endsWith(`/${subPath}`))) return true;
    if (repoKey && !subPath && s.repo_name === repoKey) return true;
    if (s.package_root.includes(slug)) return true;
    if (s.package_root === "." && s.file.toLowerCase().includes(slug.toLowerCase())) return true;
    return false;
  });
}

export interface ComponentEndpointSummary {
  readonly all: readonly RichEndpointSpec[];
  readonly business: readonly RichEndpointSpec[];
  readonly triagedCount: number;
  readonly displayCount: number;
  readonly groups: ReadonlyArray<{ readonly name: string; readonly endpoints: readonly RichEndpointSpec[] }>;
}

export function getComponentRichEndpoints(
  space: SpacePayload,
  sys: LoadedSystem,
  comp: LoadedComponent,
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">,
): ComponentEndpointSummary {
  const matchedSurfaces = getComponentScannedSurfaces(space, sys, comp);
  const all = buildRichEndpoints(
    comp.contracts.interfaces ?? [],
    comp.contracts.schemas ?? [],
    matchedSurfaces,
    comp.component.triage ?? [],
    diffByEntity,
  );
  const business = all.filter((e) => !e.triageDisposition);
  const triagedCount = all.length - business.length;
  const primary = business.length > 0 ? business : all;

  const map = new Map<string, RichEndpointSpec[]>();
  for (const ep of primary) {
    const arr = map.get(ep.group) ?? [];
    arr.push(ep);
    map.set(ep.group, arr);
  }
  const groups = [...map.entries()].map(([name, endpoints]) => ({ name, endpoints }));

  return {
    all,
    business,
    triagedCount,
    displayCount: primary.length,
    groups,
  };
}

function parseTypeAnnotations(rawType: string): {
  cleanType: string;
  primaryKey?: boolean;
  required?: boolean;
  constraintNote?: string;
} {
  let t = rawType.trim();
  let primaryKey: boolean | undefined;
  let required: boolean | undefined;
  const notes: string[] = [];

  if (/\bPK\b/i.test(t) || /\bPRIMARY\s+KEY\b/i.test(t)) {
    primaryKey = true;
    required = true;
    t = t.replace(/\(\s*(?:PK|PRIMARY\s+KEY)\s*\)/gi, "").replace(/\bPRIMARY\s+KEY\b/gi, "").replace(/\bPK\b/gi, "");
  }
  if (/\bUNIQUE\b/i.test(t)) {
    notes.push("UNIQUE");
    t = t.replace(/\(\s*UNIQUE\s*\)/gi, "").replace(/\bUNIQUE\b/gi, "");
  }
  if (/\bNOT\s+NULL\b/i.test(t)) {
    required = true;
    t = t.replace(/\(\s*NOT\s+NULL\s*\)/gi, "").replace(/\bNOT\s+NULL\b/gi, "");
  }
  const cleanType = t.replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").trim() || rawType.trim();
  return {
    cleanType,
    ...(primaryKey ? { primaryKey } : {}),
    ...(required ? { required } : {}),
    ...(notes.length > 0 ? { constraintNote: notes.join(", ") } : {}),
  };
}

function parseScannedTableColumns(s: ScannedSurface): DbColumnSpec[] {
  const rawDefs = Array.isArray(s.details?.column_defs)
    ? (s.details.column_defs as Array<{
        name: string;
        type: string;
        required?: boolean;
        primary_key?: boolean;
        references?: string;
        notes?: string;
      }>)
    : null;
  if (rawDefs) {
    return rawDefs.map((c) => {
      const parsed = parseTypeAnnotations(c.type);
      return {
        id: c.name,
        name: c.name,
        type: parsed.cleanType,
        required: c.required ?? parsed.required,
        primaryKey: c.primary_key ?? parsed.primaryKey,
        references: c.references,
        notes: c.notes ?? parsed.constraintNote,
      };
    });
  }
  return (Array.isArray(s.details?.columns) ? (s.details.columns as string[]) : []).map((c) => ({
    id: c,
    name: c,
    type: "sql",
  }));
}

const NON_TABLE_STORE_EXTRACTORS = new Set([
  "terraform",
  "dotnet-appsettings-store",
  "spring-config-store",
  "cosmos-dotnet",
  "go-redis",
  "go-azblob",
  "go-postgres",
  "go-sql",
]);

function isTableSchemaSurface(s: ScannedSurface): boolean {
  if (s.kind !== "table") return false;
  if (NON_TABLE_STORE_EXTRACTORS.has(s.extractor)) return false;
  const rawName = (s.symbol ?? String(s.details?.table ?? s.surface_id.replace(/^table:/, ""))).trim();
  if (/(EntityTypeConfiguration|DbContext|Migration)$/i.test(rawName)) return false;
  if (/^(postgres|postgresql|sql|mysql|sqlite|mariadb|cockroach|mongo|redis)[-_]?db$/i.test(rawName)) return false;
  return true;
}

function normalizeTableLookupName(raw: string): string {
  const cleaned = raw.trim().replace(/^table:/i, "");
  const dotIdx = cleaned.lastIndexOf(".");
  return (dotIdx >= 0 ? cleaned.slice(dotIdx + 1) : cleaned).toLowerCase();
}

function canonicalOrmBaseName(raw: string): string {
  return normalizeTableLookupName(raw)
    .replace(/entity$/i, "")
    .replace(/[_-]+/g, "")
    .replace(/s$/, "");
}

function getStoreScopedScannedTables(space: SpacePayload, store: StoreFile): readonly ScannedSurface[] {
  if (store.form !== "database") return [];
  const ownerId = store.owner;
  if (ownerId && ownerId !== "unknown") {
    for (const sys of space.systems ?? []) {
      const comp = sys.components.find((c) => c.id === ownerId);
      if (comp) {
        return getComponentScannedSurfaces(space, sys, comp).filter(isTableSchemaSurface);
      }
    }
  }
  // Fallback: only allow tables from repos belonging to the system that declares this store
  for (const sys of space.systems ?? []) {
    if (!sys.stores.some((st) => st.id === store.id)) continue;
    const repoKeys = new Set(Object.values(sys.system.homes ?? {}).map((h) => h.repo));
    if (repoKeys.size > 0) {
      return getAllScannedSurfaces(space).filter(
        (s) => isTableSchemaSurface(s) && s.repo_name !== undefined && repoKeys.has(s.repo_name),
      );
    }
  }
  return [];
}

/**
 * Single source of truth for merging authored store records + scanned SQL DDL/ORM tables.
 * Scopes scanned tables to the store's owning component/system so unrelated repos never
 * leak into a database's ERD, and merges scanned columns, types, nullability, and foreign
 * keys with authored fields and plan diffs.
 */
export function getStoreTables(
  space: SpacePayload,
  store: StoreFile,
  diffByEntity?: ReadonlyMap<string, "added" | "modified" | "removed">,
): DbTableSpec[] {
  const scannedTables = getStoreScopedScannedTables(space, store);
  const scannedByNormName = new Map<string, { displayName: string; surface: ScannedSurface }>();
  for (const s of scannedTables) {
    const tName = s.symbol ?? String(s.details?.table ?? s.surface_id.replace(/^table:/, ""));
    const norm = normalizeTableLookupName(tName);
    const existing = scannedByNormName.get(norm);
    // Prefer a surface that actually has column definitions over a column-less stub
    const nextCols = parseScannedTableColumns(s);
    const prevCols = existing ? parseScannedTableColumns(existing.surface) : [];
    if (!existing || nextCols.length > prevCols.length) {
      scannedByNormName.set(norm, { displayName: tName, surface: s });
    }
  }

  // Deduplicate ORM *Entity / DbSet plural duplicates when a real SQL table with the same canonical stem exists
  const nonEntityStems = new Set<string>();
  for (const rec of store.records ?? []) {
    const n = rec.table ?? rec.id.replace(/^schema:/, "");
    if (!/entity$/i.test(n)) nonEntityStems.add(canonicalOrmBaseName(n));
  }
  for (const { displayName } of scannedByNormName.values()) {
    if (!/entity$/i.test(displayName)) nonEntityStems.add(canonicalOrmBaseName(displayName));
  }
  for (const [norm, { displayName }] of [...scannedByNormName.entries()]) {
    if (/entity$/i.test(displayName) && nonEntityStems.has(canonicalOrmBaseName(displayName))) {
      scannedByNormName.delete(norm);
    }
  }

  const combined: DbTableSpec[] = [];
  const seenNorm = new Set<string>();

  for (const rec of store.records ?? []) {
    const name = rec.table ?? rec.id.replace(/^schema:/, "");
    const norm = normalizeTableLookupName(name);
    seenNorm.add(norm);

    const scannedEntry = scannedByNormName.get(norm);
    const scannedMatch = scannedEntry?.surface;
    const rawTableDiff = diffByEntity?.get(rec.id);
    // If the table already exists in scanned DDL, a capability diff on it is an update, never "+ Added"
    const effectiveTableDiff: "added" | "modified" | "removed" | undefined =
      scannedMatch && rawTableDiff === "added" ? "modified" : rawTableDiff;
    const isBrandNewTable = effectiveTableDiff === "added" && !scannedMatch;

    const authoredCols: DbColumnSpec[] = rec.fields.map((f) => {
      const rawType = typeof f.type === "string" ? f.type : JSON.stringify(f.type);
      const parsed = parseTypeAnnotations(rawType);
      const rawColDiff = diffByEntity?.get(`${rec.id}#${f.id}`) ?? diffByEntity?.get(`${rec.id}#${f.name}`);
      // On a brand-new table, avoid showing a misleading "~ Updated" badge on its initial columns
      const colDiff = isBrandNewTable && rawColDiff === "modified" ? undefined : rawColDiff;
      return {
        id: f.id,
        name: f.name,
        type: parsed.cleanType,
        required: f.required ?? parsed.required,
        primaryKey: parsed.primaryKey ?? f.name === "id",
        references: (f as { references?: string }).references,
        notes: (f as { notes?: string }).notes ?? parsed.constraintNote,
        diffKind: colDiff,
      };
    });

    if (scannedMatch) {
      const scannedCols = parseScannedTableColumns(scannedMatch);
      const authoredByName = new Map(authoredCols.map((c) => [c.name.toLowerCase(), c]));
      const mergedCols: DbColumnSpec[] = scannedCols.map((sc) => {
        const auth = authoredByName.get(sc.name.toLowerCase());
        if (!auth) return sc;
        authoredByName.delete(sc.name.toLowerCase());
        return {
          ...sc,
          id: auth.id,
          // Only mark a scanned column as changed when diffByEntity explicitly names it
          diffKind: auth.diffKind,
          required: sc.required ?? auth.required,
          primaryKey: sc.primaryKey ?? auth.primaryKey,
          references: sc.references ?? auth.references,
          notes: sc.notes ?? auth.notes,
        };
      });
      // Append any authored-only columns (e.g. proposed capability additions not yet in scanned DDL)
      for (const remaining of authoredByName.values()) {
        mergedCols.push(remaining);
      }
      const anyColChanged = mergedCols.some((c) => Boolean(c.diffKind));
      combined.push({
        name,
        schemaId: rec.id,
        source: "merged",
        file: scannedMatch.file,
        columns: mergedCols,
        hasPlanChange: Boolean(effectiveTableDiff) || anyColChanged,
        diffKind: effectiveTableDiff ?? (anyColChanged ? "modified" : undefined),
      });
    } else {
      const anyColChanged = authoredCols.some((c) => Boolean(c.diffKind));
      combined.push({
        name,
        schemaId: rec.id,
        source: "authored",
        columns: authoredCols,
        hasPlanChange: Boolean(effectiveTableDiff) || anyColChanged,
        diffKind: effectiveTableDiff ?? (anyColChanged ? "modified" : undefined),
      });
    }
  }

  for (const [norm, { displayName, surface: s }] of scannedByNormName) {
    if (seenNorm.has(norm)) continue;
    seenNorm.add(norm);
    combined.push({
      name: displayName,
      source: "scanned",
      file: s.file,
      columns: parseScannedTableColumns(s),
      hasPlanChange: false,
    });
  }

  return combined.sort((a, b) => Number(b.hasPlanChange) - Number(a.hasPlanChange) || a.name.localeCompare(b.name));
}
