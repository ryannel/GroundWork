import type Parser from "web-tree-sitter";
import { parseWithTreeSitter } from "./tree-sitter.js";

export interface AstColumnDef {
  readonly name: string;
  readonly type: string;
  readonly required?: boolean;
  readonly primary_key?: boolean;
  readonly references?: string;
}

export interface AstEntityTable {
  readonly table: string;
  readonly schema?: string;
  readonly className: string;
  readonly superclass?: string;
  readonly line: number;
  readonly columns: readonly AstColumnDef[];
}

const CSHARP_SCALAR_TYPES = new Set([
  "string",
  "int",
  "int32",
  "int64",
  "long",
  "short",
  "byte",
  "sbyte",
  "uint",
  "ulong",
  "ushort",
  "bool",
  "boolean",
  "decimal",
  "double",
  "float",
  "single",
  "guid",
  "datetime",
  "datetimeoffset",
  "dateonly",
  "timeonly",
  "timespan",
  "char",
  "byte[]",
  "jsonnode",
  "jsondocument",
]);

const CSHARP_COLLECTION_PREFIXES = [
  "ICollection<",
  "IList<",
  "IEnumerable<",
  "List<",
  "HashSet<",
  "ISet<",
  "Collection<",
  "IReadOnlyCollection<",
  "IReadOnlyList<",
];

const JAVA_SCALAR_TYPES = new Set([
  "string",
  "int",
  "integer",
  "long",
  "short",
  "byte",
  "boolean",
  "double",
  "float",
  "bigdecimal",
  "biginteger",
  "uuid",
  "localdate",
  "localdatetime",
  "offsetdatetime",
  "zoneddatetime",
  "instant",
  "timestamp",
  "date",
  "char",
  "character",
  "byte[]",
]);

function stripQuotes(raw: string): string {
  return raw.trim().replace(/^["'`]|["'`]$/g, "");
}

function collectNodes(root: Parser.SyntaxNode, predicate: (n: Parser.SyntaxNode) => boolean): Parser.SyntaxNode[] {
  const out: Parser.SyntaxNode[] = [];
  const stack: Parser.SyntaxNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (predicate(node)) out.push(node);
    for (let i = node.namedChildCount - 1; i >= 0; i--) {
      const child = node.namedChild(i);
      if (child) stack.push(child);
    }
  }
  return out;
}

function getDirectChildren(node: Parser.SyntaxNode, type: string): Parser.SyntaxNode[] {
  const out: Parser.SyntaxNode[] = [];
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c && c.type === type) out.push(c);
  }
  return out;
}

/**
 * Extracts C# EF Core entity classes (`[Table("...")]`) using Tree-sitter AST.
 * Captures scalar columns, `[Column("...")]`, `[Key]`, `[Required]`, `[ForeignKey("...")]`,
 * and navigation-property FK pairs (e.g. `OrderId` + `Order` navigation property).
 */
export function extractCSharpEntityTablesAst(content: string): AstEntityTable[] {
  if (!content.includes("[Table") && !content.includes("[Key]") && !content.includes(".ToTable(")) return [];
  const tree = parseWithTreeSitter(".cs", content);
  if (!tree) return [];

  try {
    const tables: AstEntityTable[] = [];
    const classes = collectNodes(tree.rootNode, (n) => n.type === "class_declaration" || n.type === "record_declaration");

    const isEfConfigClass = (cls: Parser.SyntaxNode, name: string): boolean => {
      if (/EntityTypeConfiguration$/i.test(name)) return true;
      const header = cls.text.slice(0, 400);
      return /\bIEntityTypeConfiguration\s*</.test(header);
    };

    for (const cls of classes) {
      const declClassName = cls.childForFieldName("name")?.text ?? "";
      if (isEfConfigClass(cls, declClassName)) continue;

      const attrLists = getDirectChildren(cls, "attribute_list");
      let tableName: string | undefined;
      let schemaName: string | undefined;

      for (const al of attrLists) {
        const attrs = collectNodes(al, (n) => n.type === "attribute");
        for (const attr of attrs) {
          const nameNode = attr.childForFieldName("name") ?? attr.namedChild(0);
          const attrName = nameNode?.text?.replace(/^.*\./, "") ?? "";
          if (attrName === "Table" || attrName === "TableAttribute") {
            const argList = getDirectChildren(attr, "attribute_argument_list")[0];
            if (argList) {
              const args = getDirectChildren(argList, "attribute_argument");
              for (const arg of args) {
                const txt = arg.text.trim();
                const schemaMatch = txt.match(/^Schema\s*=\s*"([^"]+)"/);
                if (schemaMatch?.[1]) {
                  schemaName = schemaMatch[1];
                } else if (!txt.includes("=")) {
                  const strLit = txt.match(/^"([^"]+)"/);
                  if (strLit?.[1]) tableName = strLit[1];
                }
              }
            }
          }
        }
      }

      if (!tableName) continue;

      const className = cls.childForFieldName("name")?.text ?? tableName;
      const body = cls.childForFieldName("body") ?? getDirectChildren(cls, "declaration_list")[0];
      if (!body) continue;

      const propNodes = getDirectChildren(body, "property_declaration");
      const rawCols: Array<{
        propName: string;
        colName: string;
        type: string;
        nullable: boolean;
        required: boolean;
        primaryKey: boolean;
        explicitFkTarget?: string;
      }> = [];
      const navProps = new Map<string, string>(); // navPropName -> targetClassName
      const navFkOverrides = new Map<string, string>(); // fkPropName -> targetClassName

      for (const prop of propNodes) {
        const typeNode = prop.childForFieldName("type");
        const nameNode = prop.childForFieldName("name");
        if (!typeNode || !nameNode) continue;

        const propName = nameNode.text;
        const rawType = typeNode.text.trim();
        const isNullable = rawType.endsWith("?") || rawType.startsWith("Nullable<");
        const cleanType = rawType
          .replace(/\?$/, "")
          .replace(/^Nullable<(.+)>$/, "$1")
          .replace(/^System\./, "");

        const pAttrs = getDirectChildren(prop, "attribute_list").flatMap((al) =>
          collectNodes(al, (n) => n.type === "attribute"),
        );

        let isNotMapped = false;
        let isKey = false;
        let isRequired = false;
        let colName = propName;
        let colType = cleanType;
        let fkAttrArg: string | undefined;

        for (const attr of pAttrs) {
          const aName = (attr.childForFieldName("name") ?? attr.namedChild(0))?.text?.replace(/^.*\./, "") ?? "";
          if (aName === "NotMapped") isNotMapped = true;
          if (aName === "Key") isKey = true;
          if (aName === "Required") isRequired = true;
          if (aName === "Column") {
            const argList = getDirectChildren(attr, "attribute_argument_list")[0];
            if (argList) {
              for (const arg of getDirectChildren(argList, "attribute_argument")) {
                const txt = arg.text.trim();
                const typeM = txt.match(/^TypeName\s*=\s*"([^"]+)"/);
                if (typeM?.[1]) colType = typeM[1];
                else if (!txt.includes("=")) {
                  const nameM = txt.match(/^"([^"]+)"/);
                  if (nameM?.[1]) colName = nameM[1];
                }
              }
            }
          }
          if (aName === "ForeignKey") {
            const argList = getDirectChildren(attr, "attribute_argument_list")[0];
            const firstArg = argList ? getDirectChildren(argList, "attribute_argument")[0]?.text.trim() : undefined;
            if (firstArg) {
              const strM = firstArg.match(/^"([^"]+)"/) ?? firstArg.match(/^nameof\(\s*([A-Za-z0-9_]+)\s*\)/);
              if (strM?.[1]) fkAttrArg = strM[1];
            }
          }
        }

        if (isNotMapped) continue;

        // Skip collection navigation properties (one-to-many)
        if (CSHARP_COLLECTION_PREFIXES.some((p) => cleanType.startsWith(p))) continue;

        const isScalar = CSHARP_SCALAR_TYPES.has(cleanType.toLowerCase());
        if (!isScalar) {
          // Reference navigation property (e.g. `public Order Order { get; set; }`)
          navProps.set(propName, cleanType);
          if (fkAttrArg) {
            navFkOverrides.set(fkAttrArg.toLowerCase(), cleanType);
          }
          continue;
        }

        const primaryKey = isKey || propName.toLowerCase() === "id" || propName.toLowerCase() === `${className.toLowerCase()}id`;
        rawCols.push({
          propName,
          colName,
          type: colType,
          nullable: isNullable,
          required: isRequired || primaryKey || (!isNullable && cleanType.toLowerCase() !== "string"),
          primaryKey,
          explicitFkTarget: fkAttrArg,
        });
      }

      const columns: AstColumnDef[] = rawCols.map((c) => {
        let ref: string | undefined;
        if (c.explicitFkTarget) {
          const targetEntity = navProps.get(c.explicitFkTarget) ?? c.explicitFkTarget;
          ref = `${targetEntity}.id`;
        } else if (navFkOverrides.has(c.propName.toLowerCase())) {
          ref = `${navFkOverrides.get(c.propName.toLowerCase())!}.id`;
        } else if (c.propName.endsWith("Id") && c.propName.length > 2) {
          const stem = c.propName.slice(0, -2);
          const navTarget = navProps.get(stem);
          if (navTarget) ref = `${navTarget}.id`;
        }
        return {
          name: c.colName,
          type: c.type,
          ...(c.required ? { required: true } : {}),
          ...(c.primaryKey ? { primary_key: true } : {}),
          ...(ref ? { references: ref } : {}),
        };
      });

      tables.push({
        table: tableName,
        ...(schemaName ? { schema: schemaName } : {}),
        className,
        line: cls.startPosition.row + 1,
        columns,
      });
    }

    // Also parse EF Core fluent `.ToTable("...")` in DbContext.OnModelCreating and
    // `IEntityTypeConfiguration<T>` classes (using `<T>` rather than the *Configuration class as symbol).
    if (content.includes(".ToTable(")) {
      const seenTables = new Set(tables.map((t) => t.table.toLowerCase()));
      for (const cls of classes) {
        const cfgClassName = cls.childForFieldName("name")?.text ?? "";
        const isConfig = isEfConfigClass(cls, cfgClassName);
        const clsText = cls.text;
        const toTblM = clsText.match(/\.ToTable\(\s*@?"([^"]+)"(?:\s*,\s*@?"([^"]+)")?/);
        if (!toTblM?.[1]) continue;
        const tblName = toTblM[1];
        if (seenTables.has(tblName.toLowerCase())) continue;
        seenTables.add(tblName.toLowerCase());

        const colMap = new Map<string, { name: string; type: string; required?: boolean; primary_key?: boolean; references?: string }>();
        // Extract HasKey(x => x.Id) or HasKey(x => new { x.A, x.B })
        const pkSet = new Set<string>();
        const hasKeyRx = /\.HasKey\(\s*[a-zA-Z_]\w*\s*=>\s*([^)]+)\)/g;
        let hm: RegExpExecArray | null;
        while ((hm = hasKeyRx.exec(clsText)) !== null) {
          for (const pm of hm[1]!.matchAll(/\.[A-Za-z_][A-Za-z0-9_]*/g)) {
            pkSet.add(pm[0].slice(1).toLowerCase());
          }
        }
        // Extract Property(x => x.PropName)...
        const propRx = /\.Property\(\s*[a-zA-Z_]\w*\s*=>\s*[a-zA-Z_]\w*\.([A-Za-z_][A-Za-z0-9_]*)\s*\)([^;]*);/g;
        let pm: RegExpExecArray | null;
        while ((pm = propRx.exec(clsText)) !== null) {
          const propName = pm[1]!;
          const chain = pm[2]!;
          const colName = chain.match(/\.HasColumnName\(\s*@?"([^"]+)"\s*\)/)?.[1] ?? propName;
          const colType = chain.match(/\.HasColumnType\(\s*@?"([^"]+)"\s*\)/)?.[1] ?? "sql";
          const isPk = pkSet.has(propName.toLowerCase()) || pkSet.has(colName.toLowerCase());
          const required = isPk || chain.includes(".IsRequired(");
          colMap.set(propName.toLowerCase(), {
            name: colName,
            type: colType,
            ...(required ? { required: true } : {}),
            ...(isPk ? { primary_key: true } : {}),
          });
        }
        // Ensure PK columns exist even if not configured via .Property()
        for (const pk of pkSet) {
          if (!colMap.has(pk)) {
            colMap.set(pk, { name: pk, type: "sql", required: true, primary_key: true });
          }
        }
        // Extract HasOne(x => x.Nav).WithMany(...).HasForeignKey(x => x.NavId)
        const fkRx = /\.HasOne(?:<([^>]+)>)?\(\s*(?:[a-zA-Z_]\w*\s*=>\s*[a-zA-Z_]\w*\.([A-Za-z_][A-Za-z0-9_]*))?[^;]*?\.HasForeignKey(?:<[^>]+>)?\(\s*[a-zA-Z_]\w*\s*=>\s*[a-zA-Z_]\w*\.([A-Za-z_][A-Za-z0-9_]*)\s*\)/g;
        let fm: RegExpExecArray | null;
        while ((fm = fkRx.exec(clsText)) !== null) {
          const targetEntity = fm[1] ?? fm[2];
          const fkProp = fm[3];
          if (!targetEntity || !fkProp) continue;
          const existing = colMap.get(fkProp.toLowerCase());
          if (existing) {
            existing.references = `${targetEntity}.id`;
          } else {
            colMap.set(fkProp.toLowerCase(), {
              name: fkProp,
              type: "sql",
              references: `${targetEntity}.id`,
            });
          }
        }

        if (colMap.size > 0) {
          const entityArg = isConfig
            ? clsText.match(/IEntityTypeConfiguration<\s*([A-Za-z_][A-Za-z0-9_.]*)\s*>/)?.[1]?.replace(/^.*\./, "")
            : undefined;
          const resolvedClassName = isConfig ? (entityArg ?? tblName) : (cfgClassName || tblName);
          tables.push({
            table: tblName,
            ...(toTblM[2] ? { schema: toTblM[2] } : {}),
            className: resolvedClassName,
            line: cls.startPosition.row + 1,
            columns: [...colMap.values()],
          });
        }
      }
    }

    return tables;
  } finally {
    tree.delete();
  }
}

/**
 * Extracts Java JPA / Spring Data entity classes (`@Entity` / `@Table` / `@Document`)
 * using Tree-sitter AST, including columns (`@Column`, `@Id`) and foreign-key
 * relationships (`@ManyToOne` / `@OneToOne` + `@JoinColumn`).
 */
export function extractJavaEntityTablesAst(content: string): AstEntityTable[] {
  if (!/@(?:Entity|Table|Document|Container)\b/.test(content)) return [];
  const tree = parseWithTreeSitter(".java", content);
  if (!tree) return [];

  try {
    const tables: AstEntityTable[] = [];
    const classes = collectNodes(
      tree.rootNode,
      (n) => n.type === "class_declaration" || n.type === "record_declaration",
    );

    for (const cls of classes) {
      const modifiers = getDirectChildren(cls, "modifiers")[0];
      if (!modifiers) continue;

      const annotations = collectNodes(
        modifiers,
        (n) => n.type === "annotation" || n.type === "marker_annotation",
      );

      let isEntity = false;
      let isDocument = false;
      let tableName: string | undefined;
      let schemaName: string | undefined;

      for (const ann of annotations) {
        const aName = (ann.childForFieldName("name") ?? ann.namedChild(0))?.text?.replace(/^.*\./, "") ?? "";
        if (aName === "Entity") isEntity = true;
        if (aName === "Document" || aName === "Container") {
          isEntity = true;
          isDocument = true;
        }
        if (aName === "Table" || aName === "Document" || aName === "Container") {
          const text = ann.text;
          const nameM = text.match(/\b(?:name|value|collection|containerName)\s*=\s*"([^"]+)"/) ?? text.match(/\(\s*"([^"]+)"\s*\)/);
          if (nameM?.[1]) tableName = nameM[1];
          const schemaM = text.match(/\bschema\s*=\s*"([^"]+)"/);
          if (schemaM?.[1]) schemaName = schemaM[1];
        }
      }

      if (!tableName && !isEntity) continue;
      const className = cls.childForFieldName("name")?.text ?? tableName ?? "unknown";
      const resolvedTable = tableName ?? className;

      const columns: AstColumnDef[] = [];

      // Java 17+ record components: `public record Cart(@Id String id, Instant updatedAt)`
      if (cls.type === "record_declaration") {
        const paramsNode = cls.childForFieldName("parameters") ?? getDirectChildren(cls, "formal_parameters")[0];
        if (paramsNode) {
          for (const p of getDirectChildren(paramsNode, "formal_parameter")) {
            const pType = p.childForFieldName("type")?.text.trim();
            const pName = p.childForFieldName("name")?.text.trim();
            if (!pType || !pName) continue;
            const pMods = getDirectChildren(p, "modifiers")[0]?.text ?? "";
            const isId = /@(?:Id|EmbeddedId)\b/.test(pMods) || pName.toLowerCase() === "id";
            const isReq = isId || /@(?:NotNull|NonNull)\b/.test(pMods);
            const baseType = pType.replace(/<.*>$/, "").replace(/^.*\./, "");
            columns.push({
              name: pName,
              type: baseType,
              ...(isId ? { primary_key: true } : {}),
              ...(isReq ? { required: true } : {}),
            });
          }
        }
      }

      const body = cls.childForFieldName("body") ?? getDirectChildren(cls, "class_body")[0] ?? getDirectChildren(cls, "record_body")[0];
      const fields = body ? getDirectChildren(body, "field_declaration") : [];

      for (const field of fields) {
        const fMods = getDirectChildren(field, "modifiers")[0];
        if (fMods && /\bstatic\b|\btransient\b/.test(fMods.text)) continue;

        const fAnns = fMods
          ? collectNodes(fMods, (n) => n.type === "annotation" || n.type === "marker_annotation")
          : [];

        let isTransient = false;
        let isId = false;
        let isRelationToOne = false;
        let isRelationToMany = false;
        let colName: string | undefined;
        let nullable: boolean | undefined;
        let joinColName: string | undefined;
        let refColName: string | undefined;

        for (const ann of fAnns) {
          const aName = (ann.childForFieldName("name") ?? ann.namedChild(0))?.text?.replace(/^.*\./, "") ?? "";
          const txt = ann.text;
          if (aName === "Transient") isTransient = true;
          if (aName === "Id" || aName === "EmbeddedId") isId = true;
          if (aName === "ManyToOne" || aName === "OneToOne") isRelationToOne = true;
          if (aName === "OneToMany" || aName === "ManyToMany") isRelationToMany = true;
          if (aName === "NotNull" || aName === "NonNull") nullable = false;
          if (aName === "Column") {
            const nm = txt.match(/\bname\s*=\s*"([^"]+)"/);
            if (nm?.[1]) colName = nm[1];
            if (/\bnullable\s*=\s*false\b/.test(txt)) nullable = false;
          }
          if (aName === "JoinColumn") {
            const nm = txt.match(/\bname\s*=\s*"([^"]+)"/);
            if (nm?.[1]) joinColName = nm[1];
            const rc = txt.match(/\breferencedColumnName\s*=\s*"([^"]+)"/);
            if (rc?.[1]) refColName = rc[1];
            if (/\bnullable\s*=\s*false\b/.test(txt)) nullable = false;
          }
        }

        if (isTransient || isRelationToMany) continue;

        const typeNode = field.childForFieldName("type");
        const declarator = getDirectChildren(field, "variable_declarator")[0];
        const fieldName = declarator?.childForFieldName("name")?.text;
        if (!typeNode || !fieldName) continue;

        const rawType = typeNode.text.trim();
        const baseType = rawType.replace(/<.*>$/, "").replace(/^.*\./, "");

        if (isRelationToOne) {
          const fkCol = joinColName ?? `${fieldName}_id`;
          const targetRef = `${baseType}.${refColName ?? "id"}`;
          columns.push({
            name: fkCol,
            type: baseType,
            ...(nullable === false ? { required: true } : {}),
            references: targetRef,
          });
          continue;
        }

        // For relational @Entity/@Table, skip unannotated collections & non-scalar nav props;
        // for NoSQL @Document/@Container entities, all instance fields are stored inline as document properties.
        if (!isDocument) {
          if (/^(?:List|Set|Collection|Map)$/.test(baseType)) continue;
          const isScalar = JAVA_SCALAR_TYPES.has(baseType.toLowerCase()) || /^[a-z]/.test(baseType);
          if (!isScalar && !colName && !isId) continue;
        }

        columns.push({
          name: stripQuotes(colName ?? fieldName),
          type: rawType,
          ...(isId || nullable === false ? { required: true } : {}),
          ...(isId ? { primary_key: true } : {}),
        });
      }

      const superclassNode = cls.childForFieldName("superclass");
      const rawSuper = superclassNode?.text.replace(/^\s*extends\s+/, "").replace(/<.*>$/, "").trim();
      const superclass = rawSuper ? rawSuper.replace(/^.*\./, "") : undefined;

      tables.push({
        table: resolvedTable,
        ...(schemaName ? { schema: schemaName } : {}),
        className,
        ...(superclass ? { superclass } : {}),
        line: cls.startPosition.row + 1,
        columns,
      });
    }

    return tables;
  } finally {
    tree.delete();
  }
}

/**
 * Extract Kotlin JPA / Spring Data `@Entity`, `@Table`, `@Document`, `@Container` classes
 * (including `data class` primary constructor `val`/`var` properties and class body properties).
 */
export function extractKotlinEntityTables(content: string): AstEntityTable[] {
  if (!/@(?:Entity|Table|Document|Container)\b/.test(content)) return [];
  const tables: AstEntityTable[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!/@(?:Entity|Table|Document|Container)\b/.test(line)) continue;

    // Collect consecutive annotation lines + class header
    let headerEnd = i;
    while (headerEnd < Math.min(i + 12, lines.length)) {
      if (/\b(?:data\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)/.test(lines[headerEnd]!)) break;
      headerEnd++;
    }
    if (headerEnd >= lines.length) continue;

    const annBlock = lines.slice(i, headerEnd + 1).join("\n");
    const classM = lines[headerEnd]!.match(/\b(?:data\s+)?class\s+([A-Za-z_][A-Za-z0-9_]*)/);
    if (!classM?.[1]) continue;
    const className = classM[1];

    const tableNameM =
      annBlock.match(/@(?:Table|Document|Container)\s*\([^)]*\b(?:name|value|collection|containerName)\s*=\s*"([^"]+)"/) ??
      annBlock.match(/@(?:Table|Document|Container)\s*\(\s*"([^"]+)"\s*\)/);
    const resolvedTable = tableNameM?.[1] ?? className;
    const schemaM = annBlock.match(/@Table\s*\([^)]*\bschema\s*=\s*"([^"]+)"/);

    // Collect primary constructor (...) and body {...} up to balanced delimiter
    const restText = lines.slice(headerEnd).join("\n");
    const columns: AstColumnDef[] = [];
    const seenCols = new Set<string>();

    const extractPropsFromSegment = (seg: string) => {
      const propRx = /(?:@[A-Za-z0-9_]+(?:\([^)]*\))?\s*)*\b(?:val|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z0-9_<>?., ]+?)(?=[,=)\n]|$)/g;
      let m: RegExpExecArray | null;
      while ((m = propRx.exec(seg)) !== null) {
        const full = m[0]!;
        const propName = m[1]!;
        const rawType = m[2]!.trim();
        const isNullable = rawType.endsWith("?");
        const baseType = rawType.replace(/\?$/, "").replace(/<.*>$/, "").replace(/^.*\./, "").trim();
        if (/^(?:List|MutableList|Set|MutableSet|Map|MutableMap|Collection)$/.test(baseType)) continue;
        if (seenCols.has(propName.toLowerCase())) continue;
        seenCols.add(propName.toLowerCase());
        const isId = /@(?:Id|EmbeddedId)\b/.test(full) || propName.toLowerCase() === "id";
        const colNameM = full.match(/@Column\s*\([^)]*\bname\s*=\s*"([^"]+)"/);
        const fkM = full.match(/@JoinColumn\s*\([^)]*\bname\s*=\s*"([^"]+)"/);
        columns.push({
          name: fkM?.[1] ?? colNameM?.[1] ?? propName,
          type: baseType,
          ...(isId ? { primary_key: true } : {}),
          ...(isId || !isNullable ? { required: true } : {}),
          ...(fkM ? { references: `${baseType}.id` } : {}),
        });
      }
    };

    const parenIdx = restText.indexOf("(");
    const braceIdx = restText.indexOf("{");
    if (parenIdx >= 0 && (braceIdx === -1 || parenIdx < braceIdx)) {
      let depth = 0;
      let endIdx = parenIdx;
      for (let k = parenIdx; k < restText.length; k++) {
        if (restText[k] === "(") depth++;
        else if (restText[k] === ")") {
          depth--;
          if (depth === 0) {
            endIdx = k;
            break;
          }
        }
      }
      extractPropsFromSegment(restText.slice(parenIdx + 1, endIdx));
    }
    if (braceIdx >= 0) {
      let depth = 0;
      let endIdx = braceIdx;
      for (let k = braceIdx; k < restText.length; k++) {
        if (restText[k] === "{") depth++;
        else if (restText[k] === "}") {
          depth--;
          if (depth === 0) {
            endIdx = k;
            break;
          }
        }
      }
      extractPropsFromSegment(restText.slice(braceIdx + 1, endIdx));
    }

    tables.push({
      table: resolvedTable,
      ...(schemaM?.[1] ? { schema: schemaM[1] } : {}),
      className,
      line: i + 1,
      columns,
    });
    i = headerEnd;
  }

  return tables;
}

/**
 * Extract Python SQLAlchemy / SQLModel / ORM table models using Tree-sitter Python AST.
 * Parses `class_definition` nodes defining `__tablename__ = "..."` and extracts columns from
 * `mapped_column(...)`, `Column(...)`, `Field(...)`, and `Mapped[...]` annotations including
 * explicit `name="..."`, `primary_key=True`, `nullable=False`, and `ForeignKey("table.col")`.
 */
export function extractPythonEntityTablesAst(content: string): AstEntityTable[] {
  if (!content.includes("__tablename__")) return [];
  const tree = parseWithTreeSitter(".py", content);
  if (!tree) return [];

  try {
    const tables: AstEntityTable[] = [];
    const classes = collectNodes(tree.rootNode, (n) => n.type === "class_definition");

    for (const cls of classes) {
      const className = cls.childForFieldName("name")?.text ?? "Unknown";
      const body = cls.childForFieldName("body");
      if (!body) continue;

      let tableName: string | undefined;
      const columns: AstColumnDef[] = [];

      for (const stmt of body.namedChildren) {
        const assign = stmt.type === "expression_statement" ? stmt.namedChild(0) : stmt;
        if (!assign || assign.type !== "assignment") continue;

        const left = assign.childForFieldName("left");
        const right = assign.childForFieldName("right");
        const typeAnn = assign.childForFieldName("type");
        if (!left) continue;
        const propName = left.text.trim();

        if (propName === "__tablename__" && right) {
          const t = stripQuotes(right.text);
          if (t) tableName = t;
          continue;
        }

        if (propName.startsWith("_")) continue;
        const rightText = right?.text ?? "";
        const isColCall = /\b(?:mapped_column|Column|Field)\s*\(/.test(rightText);
        const hasMappedAnn = Boolean(typeAnn && /\bMapped\s*\[/.test(typeAnn.text));
        if (!isColCall && !hasMappedAnn) continue;

        // Column name override: `name="cover_image"` or first string arg in Column("col_name", String)
        let colName = propName;
        const kwNameM = rightText.match(/\bname\s*=\s*["']([^"']+)["']/);
        if (kwNameM?.[1]) {
          colName = kwNameM[1];
        } else if (/\bColumn\s*\(\s*["']([^"']+)["']/.test(rightText)) {
          const posNameM = rightText.match(/\bColumn\s*\(\s*["']([^"']+)["']/);
          if (posNameM?.[1]) colName = posNameM[1];
        }

        // Column type: prefer SQLAlchemy type inside mapped_column/Column, fallback to Mapped[...] annotation
        let colType = "any";
        const saTypeM = rightText.match(
          /\b(?:mapped_column|Column)\s*\(\s*(?:["'][^"']+["']\s*,\s*)?([A-Z][A-Za-z0-9_]*(?:\([^)]*\))?)/,
        );
        if (saTypeM?.[1] && !/^ForeignKey/i.test(saTypeM[1])) {
          colType = saTypeM[1];
        } else if (typeAnn) {
          const mappedInner = typeAnn.text.match(/\bMapped\s*\[(.+)\]/);
          colType = (mappedInner?.[1] ?? typeAnn.text).trim();
        }

        const primaryKey = /\bprimary_key\s*=\s*True\b/.test(rightText) || propName === "id";
        const nullableFalse = /\bnullable\s*=\s*False\b/.test(rightText);
        const fkM = rightText.match(/\bForeignKey\s*\(\s*["']([^"']+)["']/);

        columns.push({
          name: colName,
          type: colType,
          ...(primaryKey ? { primary_key: true } : {}),
          ...(primaryKey || nullableFalse ? { required: true } : {}),
          ...(fkM?.[1] ? { references: fkM[1] } : {}),
        });
      }

      if (tableName) {
        tables.push({
          table: tableName,
          className,
          line: cls.startPosition.row + 1,
          columns,
        });
      }
    }

    return tables;
  } finally {
    tree.delete();
  }
}

/**
 * Extract C# columns from plain POCO/entity classes or records (without `[Table]`)
 * when referenced by a cross-file `DbSet<Entity>` declaration, using Tree-sitter C# AST.
 */
export function extractCSharpClassColumnsAst(
  content: string,
  targetClassNames: ReadonlySet<string>,
): Map<string, AstColumnDef[]> {
  const out = new Map<string, AstColumnDef[]>();
  if (targetClassNames.size === 0) return out;
  const tree = parseWithTreeSitter(".cs", content);
  if (!tree) return out;

  try {
    const decls = collectNodes(
      tree.rootNode,
      (n) => n.type === "class_declaration" || n.type === "record_declaration",
    );

    for (const decl of decls) {
      const className = decl.childForFieldName("name")?.text;
      if (!className || !targetClassNames.has(className)) continue;

      const columns: AstColumnDef[] = [];
      const seen = new Set<string>();

      // Positional record parameters: `public record Foo(Guid Id, string Name)`
      const paramList = decl.childForFieldName("parameters") ?? getDirectChildren(decl, "parameter_list")[0];
      if (decl.type === "record_declaration" && paramList) {
        for (const p of getDirectChildren(paramList, "parameter")) {
          const pType = p.childForFieldName("type")?.text.trim();
          const pName = p.childForFieldName("name")?.text.trim();
          if (!pType || !pName) continue;
          const isNullable = pType.endsWith("?") || pType.startsWith("Nullable<");
          const cleanType = pType.replace(/\?$/, "").replace(/^Nullable<(.+)>$/, "$1").replace(/^System\./, "");
          if (CSHARP_COLLECTION_PREFIXES.some((pr) => cleanType.startsWith(pr))) continue;
          if (!CSHARP_SCALAR_TYPES.has(cleanType.toLowerCase())) continue;
          seen.add(pName.toLowerCase());
          const pk = pName.toLowerCase() === "id" || pName.toLowerCase() === `${className.toLowerCase()}id`;
          columns.push({
            name: pName,
            type: cleanType,
            ...(pk ? { primary_key: true } : {}),
            ...(pk || !isNullable ? { required: true } : {}),
          });
        }
      }

      const body = decl.childForFieldName("body") ?? getDirectChildren(decl, "declaration_list")[0];
      if (body) {
        const navProps = new Map<string, string>();
        const propNodes = getDirectChildren(body, "property_declaration");
        const rawProps: Array<{
          propName: string;
          colName: string;
          type: string;
          required: boolean;
          primaryKey: boolean;
        }> = [];

        for (const prop of propNodes) {
          const typeNode = prop.childForFieldName("type");
          const nameNode = prop.childForFieldName("name");
          if (!typeNode || !nameNode) continue;
          const propName = nameNode.text;
          if (seen.has(propName.toLowerCase())) continue;
          const rawType = typeNode.text.trim();
          const isNullable = rawType.endsWith("?") || rawType.startsWith("Nullable<");
          const cleanType = rawType.replace(/\?$/, "").replace(/^Nullable<(.+)>$/, "$1").replace(/^System\./, "");
          if (CSHARP_COLLECTION_PREFIXES.some((pr) => cleanType.startsWith(pr))) continue;

          const pAttrs = getDirectChildren(prop, "attribute_list").flatMap((al) =>
            collectNodes(al, (n) => n.type === "attribute"),
          );
          let isNotMapped = false;
          let isKey = false;
          let isRequired = false;
          let colName = propName;
          for (const attr of pAttrs) {
            const aName = (attr.childForFieldName("name") ?? attr.namedChild(0))?.text?.replace(/^.*\./, "") ?? "";
            if (aName === "NotMapped") isNotMapped = true;
            if (aName === "Key") isKey = true;
            if (aName === "Required") isRequired = true;
            if (aName === "Column") {
              const nm = attr.text.match(/\(\s*"([^"]+)"/);
              if (nm?.[1]) colName = nm[1];
            }
          }
          if (isNotMapped) continue;
          if (!CSHARP_SCALAR_TYPES.has(cleanType.toLowerCase())) {
            navProps.set(propName, cleanType);
            continue;
          }
          seen.add(propName.toLowerCase());
          const pk = isKey || propName.toLowerCase() === "id" || propName.toLowerCase() === `${className.toLowerCase()}id`;
          rawProps.push({
            propName,
            colName,
            type: cleanType,
            required: isRequired || pk || (!isNullable && cleanType.toLowerCase() !== "string"),
            primaryKey: pk,
          });
        }

        for (const c of rawProps) {
          let ref: string | undefined;
          if (c.propName.endsWith("Id") && c.propName.length > 2) {
            const stem = c.propName.slice(0, -2);
            const target = navProps.get(stem);
            if (target) ref = `${target}.id`;
          }
          columns.push({
            name: c.colName,
            type: c.type,
            ...(c.primaryKey ? { primary_key: true } : {}),
            ...(c.required ? { required: true } : {}),
            ...(ref ? { references: ref } : {}),
          });
        }
      }

      if (columns.length > 0) {
        out.set(className, columns);
      }
    }
    return out;
  } finally {
    tree.delete();
  }
}
