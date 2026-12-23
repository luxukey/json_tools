/**
 * Local JSON -> type definitions generator.
 *
 * Supported targets: TypeScript, Go, Rust, Python, Java, Kotlin, C#, Swift,
 * Dart, Ruby and PHP. The generator is deterministic and never leaves the app.
 */

export type TypeTarget =
  | "typescript"
  | "go"
  | "rust"
  | "python"
  | "java"
  | "kotlin"
  | "csharp"
  | "swift"
  | "dart"
  | "ruby"
  | "php";

export interface GenerateTypesOptions {
  target: TypeTarget;
  rootName?: string;
  /** Emit all object fields as optional where the target supports it. */
  optional?: boolean;
}

export interface TypegenResult {
  code: string;
  warnings: string[];
}

export const TYPE_TARGETS: TypeTarget[] = [
  "typescript",
  "go",
  "rust",
  "python",
  "java",
  "kotlin",
  "csharp",
  "swift",
  "dart",
  "ruby",
  "php",
];

interface ObjectNode {
  kind: "object";
  name: string;
  fields: Field[];
}

interface Field {
  name: string;
  type: TypeNode;
  optional: boolean;
}

type PrimitiveKind = "string" | "integer" | "float" | "boolean" | "null" | "any";

type TypeNode =
  | { kind: PrimitiveKind }
  | { kind: "array"; item: TypeNode }
  | { kind: "nullable"; inner: TypeNode }
  | { kind: "union"; options: TypeNode[] }
  | ObjectNode;

interface Context {
  objects: ObjectNode[];
  usedNames: Map<string, number>;
  warnings: string[];
  rootName: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function splitWords(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

/** Pascal-cased fragment used for type names and field-name components. */
function pascalPart(value: string): string {
  const words = splitWords(value);
  if (words.length === 0) return "Field";
  const joined = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  return /^[0-9]/.test(joined) ? `N${joined}` : joined;
}

/** Pascal-cased identifier (Go, C#). */
function pascalField(value: string): string {
  const words = splitWords(value);
  if (words.length === 0) return "Field";
  const joined = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  return /^[0-9]/.test(joined) ? `Field${joined}` : joined;
}

function sanitizeTypeName(raw: string, fallback: string): { name: string; changed: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { name: fallback, changed: raw !== fallback };
  const words = splitWords(trimmed);
  const joined = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  let name = joined || fallback;
  if (/^[0-9]/.test(name)) name = `Type${name}`;
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) name = `Type${name.replace(/[^A-Za-z0-9_$]/g, "")}`;
  return { name, changed: name !== trimmed };
}

function camelField(value: string): string {
  const words = splitWords(value);
  if (words.length === 0) return "field";
  const first = words[0].charAt(0).toLowerCase() + words[0].slice(1);
  const rest = words.slice(1).map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  let result = first + rest.join("");
  if (/^[0-9]/.test(result)) result = `_${result}`;
  return result;
}

function snakeField(value: string): string {
  const words = splitWords(value).map((word) => word.toLowerCase());
  let result = words.join("_");
  if (!result) result = "field";
  if (/^[0-9]/.test(result)) result = `_${result}`;
  return result;
}

const RESERVED: Record<string, Set<string>> = {
  typescript: new Set([
    "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete",
    "do", "else", "enum", "export", "extends", "false", "finally", "for", "function", "if",
    "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "package",
    "private", "protected", "public", "return", "static", "super", "switch", "this", "throw",
    "true", "try", "typeof", "var", "void", "while", "with", "yield", "await",
  ]),
  go: new Set(["break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for", "func", "go", "goto", "if", "import", "interface", "map", "package", "range", "return", "select", "struct", "switch", "type", "var"]),
  rust: new Set(["as", "break", "const", "continue", "crate", "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type", "unsafe", "use", "where", "while", "async", "await", "dyn", "abstract", "become", "box", "do", "final", "macro", "override", "priv", "typeof", "unsized", "virtual", "yield", "try"]),
  python: new Set(["False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield"]),
  java: new Set(["abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default", "do", "double", "else", "enum", "extends", "final", "finally", "float", "for", "goto", "if", "implements", "import", "instanceof", "int", "interface", "long", "native", "new", "package", "private", "protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this", "throw", "throws", "transient", "try", "void", "volatile", "while", "true", "false", "null"]),
  kotlin: new Set(["as", "break", "class", "continue", "do", "else", "false", "for", "fun", "if", "in", "interface", "is", "null", "object", "package", "return", "super", "this", "throw", "true", "try", "typealias", "typeof", "val", "var", "when", "while"]),
  csharp: new Set(["abstract", "as", "base", "bool", "break", "byte", "case", "catch", "char", "checked", "class", "const", "continue", "decimal", "default", "delegate", "do", "double", "else", "enum", "event", "explicit", "extern", "false", "finally", "fixed", "float", "for", "foreach", "goto", "if", "implicit", "in", "int", "interface", "internal", "is", "lock", "long", "namespace", "new", "null", "object", "operator", "out", "override", "params", "private", "protected", "public", "readonly", "ref", "return", "sbyte", "sealed", "short", "sizeof", "stackalloc", "static", "string", "struct", "switch", "this", "throw", "true", "try", "typeof", "uint", "ulong", "unchecked", "unsafe", "ushort", "using", "virtual", "void", "volatile", "while"]),
  swift: new Set(["associatedtype", "class", "deinit", "enum", "extension", "fileprivate", "func", "import", "init", "inout", "internal", "let", "open", "operator", "private", "protocol", "public", "rethrows", "static", "struct", "subscript", "typealias", "var", "break", "case", "continue", "default", "defer", "do", "else", "fallthrough", "for", "guard", "if", "in", "repeat", "return", "switch", "where", "while", "as", "Any", "catch", "false", "is", "nil", "super", "self", "Self", "throw", "throws", "true", "try"]),
  dart: new Set(["abstract", "as", "assert", "async", "await", "break", "case", "catch", "class", "const", "continue", "covariant", "default", "deferred", "do", "dynamic", "else", "enum", "export", "extends", "extension", "external", "factory", "false", "final", "finally", "for", "Function", "get", "hide", "if", "implements", "import", "in", "interface", "is", "late", "library", "mixin", "new", "null", "on", "operator", "part", "required", "rethrow", "return", "set", "show", "static", "super", "switch", "sync", "this", "throw", "true", "try", "typedef", "var", "void", "while", "with", "yield"]),
  ruby: new Set(["BEGIN", "END", "alias", "and", "begin", "break", "case", "class", "def", "defined?", "do", "else", "elsif", "end", "ensure", "false", "for", "if", "in", "module", "next", "nil", "not", "or", "redo", "rescue", "retry", "return", "self", "super", "then", "true", "undef", "unless", "until", "when", "while", "yield"]),
  php: new Set(["abstract", "and", "array", "as", "break", "callable", "case", "catch", "class", "clone", "const", "continue", "declare", "default", "die", "do", "echo", "else", "elseif", "empty", "enddeclare", "endfor", "endforeach", "endif", "endswitch", "endwhile", "eval", "exit", "extends", "final", "finally", "fn", "for", "foreach", "function", "global", "goto", "if", "implements", "include", "include_once", "instanceof", "insteadof", "interface", "isset", "list", "match", "namespace", "new", "or", "print", "private", "protected", "public", "readonly", "require", "require_once", "return", "static", "switch", "throw", "trait", "try", "unset", "use", "var", "while", "xor", "yield", "true", "false", "null"]),
};

type LangKey = keyof typeof RESERVED;

function collisionSuffix(lang: string, count: number): string {
  return lang === "python" || lang === "rust" || lang === "ruby" ? `_${count}` : `${count}`;
}

interface FieldPlan {
  field: Field;
  ident: string;
}

function baseIdent(raw: string, lang: string): { ident: string; invalid: boolean } {
  let ident: string;
  switch (lang) {
    case "typescript": {
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(raw)) return { ident: raw, invalid: false };
      const cleaned = raw.replace(/[^A-Za-z0-9_$]+/g, "_").replace(/^_+|_+$/g, "");
      ident = cleaned || "field";
      if (/^[0-9]/.test(ident)) ident = `_${ident}`;
      return { ident, invalid: ident !== raw };
    }
    case "go":
    case "csharp":
      ident = pascalField(raw);
      return { ident, invalid: ident !== raw && pascalField(raw) !== raw };
    case "rust":
    case "python":
    case "ruby":
      ident = snakeField(raw);
      return { ident, invalid: ident !== raw };
    default:
      ident = camelField(raw);
      return { ident, invalid: ident !== raw };
  }
}

function fieldNames(node: ObjectNode, lang: string, ctx: Context): FieldPlan[] {
  const reserved = RESERVED[lang] ?? new Set<string>();
  const used = new Set<string>();
  const plans: FieldPlan[] = [];
  for (const field of node.fields) {
    const base = baseIdent(field.name, lang);
    let ident = base.ident;
    let reservedHit = false;
    if (reserved.has(ident)) {
      ident = `${ident}_`;
      reservedHit = true;
    }
    const original = ident;
    let count = 2;
    let collided = false;
    while (used.has(ident)) {
      ident = `${original}${collisionSuffix(lang, count)}`;
      count += 1;
      collided = true;
    }
    used.add(ident);
    if (base.invalid) {
      ctx.warnings.push(
        `${node.name}.${field.name}: "${field.name}" is not a valid ${lang} identifier; emitted as "${ident}".`
      );
    }
    if (reservedHit) {
      ctx.warnings.push(
        `${node.name}.${field.name}: reserved keyword renamed to "${ident}" for ${lang}.`
      );
    }
    if (collided) {
      ctx.warnings.push(
        `${node.name}.${field.name}: "${original}" collides with another field; renamed to "${ident}".`
      );
    }
    plans.push({ field, ident });
  }
  return plans;
}

function uniqueName(base: string, ctx: Context): string {
  const clean = pascalPart(base);
  const count = ctx.usedNames.get(clean) ?? 0;
  ctx.usedNames.set(clean, count + 1);
  return count === 0 ? clean : `${clean}${count + 1}`;
}

function typeKey(node: TypeNode): string {
  switch (node.kind) {
    case "integer":
    case "float":
      return "number";
    case "object":
      return `object:${node.name}`;
    case "array":
      return `array:${typeKey(node.item)}`;
    case "nullable":
      return `nullable:${typeKey(node.inner)}`;
    case "union":
      return `union:${node.options.map(typeKey).sort().join("|")}`;
    default:
      return node.kind;
  }
}

function dedupeTypes(nodes: TypeNode[]): TypeNode[] {
  const seen = new Map<string, TypeNode>();
  for (const node of nodes) {
    const normalized: TypeNode =
      node.kind === "float" ? node : node;
    const key = typeKey(normalized);
    if (!seen.has(key)) seen.set(key, normalized);
  }
  return [...seen.values()];
}

function mergedUnion(options: TypeNode[]): TypeNode {
  const flat: TypeNode[] = [];
  for (const option of options) {
    if (option.kind === "union") flat.push(...option.options);
    else flat.push(option);
  }
  const unique = dedupeTypes(flat);
  if (unique.length === 1) return unique[0];
  return { kind: "union", options: unique };
}

function wrapNullable(node: TypeNode, nullable: boolean): TypeNode {
  if (!nullable || node.kind === "null" || node.kind === "nullable") return node;
  if (node.kind === "union") {
    if (node.options.some((option) => option.kind === "null")) return node;
    return { kind: "union", options: [...node.options, { kind: "null" }] };
  }
  return { kind: "nullable", inner: node };
}

/**
 * Infers one type node from a group of sample values (array items share one type).
 */
function inferMerged(
  samples: unknown[],
  suggestedName: string,
  ctx: Context,
  rootArray = false,
  rootSelf = false
): TypeNode {
  const present = samples.filter((value) => value !== null && value !== undefined);
  const hadNull = present.length !== samples.length;

  if (present.length === 0) {
    return hadNull ? { kind: "null" } : { kind: "any" };
  }

  if (present.every((value) => typeof value === "string")) {
    return wrapNullable({ kind: "string" }, hadNull);
  }
  if (present.every((value) => typeof value === "boolean")) {
    return wrapNullable({ kind: "boolean" }, hadNull);
  }
  if (present.every((value) => typeof value === "number")) {
    const allInt = present.every((value) => Number.isInteger(value as number));
    return wrapNullable({ kind: allInt ? "integer" : "float" }, hadNull);
  }

  if (present.every((value) => Array.isArray(value))) {
    const items = present.flat() as unknown[];
    let item: TypeNode;
    if (items.length === 0) {
      item = { kind: "any" };
      ctx.warnings.push(`Empty array at ${suggestedName}; item type defaults to any.`);
    } else {
      const itemName = rootArray ? `${suggestedName}Item` : suggestedName;
      item = inferMerged(items, itemName, ctx, false);
    }
    return wrapNullable({ kind: "array", item }, hadNull);
  }

  if (present.every((value) => isPlainObject(value))) {
    const objects = present as Record<string, unknown>[];
    const objectName = rootSelf ? suggestedName : uniqueName(suggestedName, ctx);
    ctx.usedNames.set(objectName, Math.max(ctx.usedNames.get(objectName) ?? 0, 1));
    const object: ObjectNode = { kind: "object", name: objectName, fields: [] };
    ctx.objects.push(object);
    const keys: string[] = [];
    const seenKeys = new Set<string>();
    for (const item of objects) {
      for (const key of Object.keys(item)) {
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          keys.push(key);
        }
      }
    }
    const ownerPrefix = object.name === `${ctx.rootName}Item` ? ctx.rootName : object.name;
    for (const key of keys) {
      const values = objects.filter((item) => key in item).map((item) => item[key]);
      const optional = values.length < objects.length;
      object.fields.push({
        name: key,
        type: inferMerged(values, `${ownerPrefix}${pascalPart(key)}`, ctx, false),
        optional,
      });
    }
    return wrapNullable(object, hadNull);
  }

  // Mixed primitive / structural types.
  const groups = new Map<string, unknown[]>();
  for (const value of present) {
    const kind = Array.isArray(value) ? "array" : typeof value;
    const list = groups.get(kind) ?? [];
    list.push(value);
    groups.set(kind, list);
  }
  const options: TypeNode[] = [];
  let structuralMixed = false;
  for (const [kind, group] of groups) {
    if (kind === "string" || kind === "boolean") {
      options.push({ kind } as TypeNode);
    } else if (kind === "number") {
      const allInt = group.every((value) => Number.isInteger(value as number));
      options.push({ kind: allInt ? "integer" : "float" });
    } else if (kind === "array" || kind === "object") {
      options.push({ kind: "any" });
      structuralMixed = true;
    }
  }
  if (structuralMixed) {
    ctx.warnings.push(
      `Mixed value kinds at ${suggestedName}; structured values were widened to any.`
    );
  }
  if (options.length === 0) options.push({ kind: "any" });
  return wrapNullable(mergedUnion(options), hadNull);
}

function collectObjects(root: TypeNode, out: ObjectNode[]): void {
  const visit = (node: TypeNode) => {
    if (node.kind === "object") {
      if (out.includes(node)) return;
      out.push(node);
      for (const field of node.fields) visit(field.type);
    } else if (node.kind === "array") visit(node.item);
    else if (node.kind === "nullable") visit(node.inner);
    else if (node.kind === "union") node.options.forEach(visit);
  };
  visit(root);
}

function containsArray(node: TypeNode): boolean {
  switch (node.kind) {
    case "array":
      return true;
    case "nullable":
      return containsArray(node.inner);
    case "union":
      return node.options.some(containsArray);
    case "object":
      return node.fields.some((field) => containsArray(field.type));
    default:
      return false;
  }
}

function warnMixedUnions(root: TypeNode, target: TypeTarget, ctx: Context): void {
  const widened = target === "go" ? "any" : target === "rust" ? "serde_json::Value" : "Object";
  const visit = (node: TypeNode) => {
    if (node.kind === "union") {
      const kinds = [...new Set(node.options.map((option) => typeKey(option)))];
      if (kinds.length > 1) {
        ctx.warnings.push(
          `${target}: mixed-type union (${kinds.join(" | ")}) was widened to ${widened}.`
        );
      }
      node.options.forEach(visit);
    } else if (node.kind === "array") {
      visit(node.item);
    } else if (node.kind === "nullable") {
      visit(node.inner);
    } else if (node.kind === "object") {
      node.fields.forEach((field) => visit(field.type));
    }
  };
  visit(root);
}

// ---------------------------------------------------------------------------
// Type rendering per target
// ---------------------------------------------------------------------------

function tsType(node: TypeNode): string {
  switch (node.kind) {
    case "string":
      return "string";
    case "integer":
    case "float":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "any":
      return "unknown";
    case "array":
      return `Array<${tsType(node.item)}>`;
    case "nullable": {
      const inner = tsType(node.inner);
      if (inner === "unknown" || inner === "null" || inner.endsWith(" | null")) return inner === "unknown" ? inner : inner;
      return `${inner} | null`;
    }
    case "union": {
      const rendered: string[] = [];
      for (const option of node.options) {
        const text = tsType(option);
        if (!rendered.includes(text)) rendered.push(text);
      }
      if (rendered.includes("unknown")) return "unknown";
      if (rendered.length === 1) return rendered[0];
      return rendered.join(" | ");
    }
    case "object":
      return node.name;
  }
}

function emitTypeScript(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const interfaces: ObjectNode[] = [];
  collectObjects(root, interfaces);
  const blocks: string[] = [];
  for (const object of interfaces) {
    const fields = fieldNames(object, "typescript", ctx);
    if (fields.length === 0) {
      blocks.push(`export interface ${object.name} {}`);
      continue;
    }
    const lines = [`export interface ${object.name} {`];
    for (const { field, ident } of fields) {
      const optionalMark = field.optional || optional ? "?" : "";
      lines.push(`  ${ident}${optionalMark}: ${tsType(field.type)};`);
    }
    lines.push("}");
    blocks.push(lines.join("\n"));
  }
  if (root.kind !== "object") {
    const alias = root;
    blocks.push(`export type ${rootName} = ${tsType(alias)};`);
  }
  return `${blocks.join("\n\n")}\n`;
}

function goType(node: TypeNode): string {
  switch (node.kind) {
    case "string":
      return "string";
    case "integer":
      return "int64";
    case "float":
      return "float64";
    case "boolean":
      return "bool";
    case "null":
    case "any":
    case "union":
      return "any";
    case "array":
      return `[]${goType(node.item)}`;
    case "nullable":
      return node.inner.kind === "any" ? "any" : `*${goType(node.inner)}`;
    case "object":
      return node.name;
  }
}

function emitGo(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const objects: ObjectNode[] = [];
  collectObjects(root, objects);
  const lines: string[] = ["package types", ""];
  for (const object of objects) {
    const fields = fieldNames(object, "go", ctx);
    lines.push(`type ${object.name} struct {`);
    for (const { field, ident } of fields) {
      const isOptional = field.optional || optional;
      let type = goType(field.type);
      if (isOptional && !type.startsWith("*") && type !== "any") type = `*${type}`;
      const tag = `\`json:${JSON.stringify(field.name + (isOptional ? ",omitempty" : ""))}\``;
      lines.push(`\t${ident} ${type} ${tag}`);
    }
    lines.push("}", "");
  }
  if (root.kind !== "object") {
    const alias = root;
    lines.push(`type ${rootName} = ${goType(alias)}`);
  }
  warnMixedUnions(root, "go", ctx);
  return `${lines.join("\n").trimEnd()}\n`;
}

function rustBaseType(node: TypeNode): string {
  switch (node.kind) {
    case "string":
      return "String";
    case "integer":
      return "i64";
    case "float":
      return "f64";
    case "boolean":
      return "bool";
    case "null":
    case "any":
    case "union":
      return "serde_json::Value";
    case "array":
      return `Vec<${rustType(node.item)}>`;
    case "nullable":
      return rustType(node.inner, true);
    case "object":
      return node.name;
  }
}

function rustType(node: TypeNode, forceOption = false): string {
  if (node.kind === "nullable") {
    const inner = rustBaseType(node.inner);
    return inner.startsWith("Option<") ? inner : `Option<${inner}>`;
  }
  const base = rustBaseType(node);
  if (forceOption && !base.startsWith("Option<")) return `Option<${base}>`;
  return base;
}

function emitRust(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const objects: ObjectNode[] = [];
  collectObjects(root, objects);
  const lines: string[] = [];
  if (objects.length > 0) lines.push("use serde::{Deserialize, Serialize};", "");
  for (const object of objects) {
    lines.push("#[derive(Debug, Clone, Serialize, Deserialize)]");
    lines.push(`pub struct ${object.name} {`);
    for (const { field, ident } of fieldNames(object, "rust", ctx)) {
      if (ident !== field.name) lines.push(`    #[serde(rename = ${JSON.stringify(field.name)})]`);
      const type = rustType(field.type, field.optional || optional);
      lines.push(`    pub ${ident}: ${type},`);
    }
    lines.push("}", "");
  }
  if (root.kind !== "object") {
    const alias = root;
    lines.push(`pub type ${rootName} = ${rustType(alias)};`);
  }
  warnMixedUnions(root, "rust", ctx);
  return `${lines.join("\n").trimEnd()}\n`;
}

function pythonType(node: TypeNode): string {
  switch (node.kind) {
    case "string":
      return "str";
    case "integer":
      return "int";
    case "float":
      return "float";
    case "boolean":
      return "bool";
    case "null":
      return "None";
    case "any":
      return "Any";
    case "array":
      return `List[${pythonType(node.item)}]`;
    case "nullable": {
      const inner = pythonType(node.inner);
      return inner.startsWith("Optional[") ? inner : `Optional[${inner}]`;
    }
    case "union": {
      const hasNull = node.options.some((option) => option.kind === "null");
      const rendered: string[] = [];
      for (const option of node.options) {
        if (option.kind === "null") continue;
        const text = pythonType(option);
        if (!rendered.includes(text)) rendered.push(text);
      }
      if (rendered.length === 0) return "None";
      const core = rendered.length === 1 ? rendered[0] : `Union[${rendered.join(", ")}]`;
      if (hasNull) return core.startsWith("Optional[") ? core : `Optional[${core}]`;
      return core;
    }
    case "object":
      return node.name;
  }
}

function emitPython(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const objects: ObjectNode[] = [];
  collectObjects(root, objects);
  const bodies: string[] = [];
  for (const object of objects) {
    const lines = ["@dataclass", `class ${object.name}:`];
    const fields = fieldNames(object, "python", ctx);
    if (fields.length === 0) lines.push("    pass");
    for (const { field, ident } of fields) {
      let type = pythonType(field.type);
      if ((field.optional || optional) && !type.startsWith("Optional[")) {
        type = `Optional[${type}]`;
      }
      const alias = ident !== field.name ? `  # json: ${field.name}` : "";
      lines.push(`    ${ident}: ${type}${alias}`);
    }
    bodies.push(lines.join("\n"));
  }
  const aliasNode = root.kind !== "object" ? root : null;
  const aliasLine = aliasNode ? `${rootName} = ${pythonType(aliasNode)}` : "";
  const allBody = `${bodies.join("\n\n")}\n${aliasLine}`;
  const typing: string[] = [];
  if (/\bAny\b/.test(allBody)) typing.push("Any");
  if (/\bList\[/.test(allBody)) typing.push("List");
  if (/\bOptional\[/.test(allBody)) typing.push("Optional");
  if (/\bUnion\[/.test(allBody)) typing.push("Union");
  const header = ["from __future__ import annotations", "", "from dataclasses import dataclass"];
  if (typing.length > 0) header.push(`from typing import ${typing.sort().join(", ")}`);
  const parts = [header.join("\n"), bodies.join("\n\n")];
  if (aliasLine) parts.push(aliasLine);
  return `${parts.join("\n\n")}\n`;
}

function javaType(node: TypeNode): string {
  switch (node.kind) {
    case "string":
      return "String";
    case "integer":
      return "Long";
    case "float":
      return "Double";
    case "boolean":
      return "Boolean";
    case "null":
    case "any":
    case "union":
      return "Object";
    case "array":
      return `List<${javaType(node.item)}>`;
    case "nullable":
      return javaType(node.inner);
    case "object":
      return node.name;
  }
}

function emitJava(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const objects: ObjectNode[] = [];
  collectObjects(root, objects);
  const lines: string[] = [];
  if (containsArray(root)) lines.push("import java.util.List;", "");
  const rootIsObject = root.kind === "object";
  if (!rootIsObject) {
    lines.push(`// ${rootName} type: ${javaType(root)}`);
  }
  objects.forEach((object, index) => {
    const isRootObject = rootIsObject && index === 0;
    lines.push(`${isRootObject ? "public " : ""}class ${object.name} {`);
    for (const { field, ident } of fieldNames(object, "java", ctx)) {
      const notes: string[] = [];
      if (field.optional || optional) notes.push("optional");
      else if (field.type.kind === "nullable") notes.push("nullable");
      if (ident !== field.name) notes.push(`json: ${field.name}`);
      const comment = notes.length > 0 ? ` // ${notes.join("; ")}` : "";
      lines.push(`    public ${javaType(field.type)} ${ident};${comment}`);
    }
    lines.push("}", "");
  });
  if (!rootIsObject) {
    lines.push(`public class ${rootName} {`, `    public ${javaType(root)} value;`, "}");
  }
  warnMixedUnions(root, "java", ctx);
  return `${lines.join("\n").trimEnd()}\n`;
}

function kotlinType(node: TypeNode): string {
  switch (node.kind) {
    case "string":
      return "String";
    case "integer":
      return "Long";
    case "float":
      return "Double";
    case "boolean":
      return "Boolean";
    case "null":
    case "any":
    case "union":
      return "Any?";
    case "array":
      return `List<${kotlinType(node.item)}>`;
    case "nullable": {
      const inner = kotlinType(node.inner);
      return inner.endsWith("?") ? inner : `${inner}?`;
    }
    case "object":
      return node.name;
  }
}

function emitKotlin(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const objects: ObjectNode[] = [];
  collectObjects(root, objects);
  const lines: string[] = [];
  for (const object of objects) {
    const fields = fieldNames(object, "kotlin", ctx);
    if (fields.length === 0) {
      lines.push(`class ${object.name}`, "");
      continue;
    }
    lines.push(`data class ${object.name}(`);
    for (const { field, ident } of fields) {
      let type = kotlinType(field.type);
      const isOptional = field.optional || optional;
      if (isOptional && !type.endsWith("?")) type = `${type}?`;
      const defaultValue = isOptional ? " = null" : "";
      const comment = ident !== field.name ? ` // json: ${field.name}` : "";
      lines.push(`    val ${ident}: ${type}${defaultValue},${comment}`);
    }
    lines.push(")", "");
  }
  if (root.kind !== "object") lines.push(`typealias ${rootName} = ${kotlinType(root)}`);
  return `${lines.join("\n").trimEnd()}\n`;
}

function csharpType(node: TypeNode): string {
  switch (node.kind) {
    case "string":
      return "string";
    case "integer":
      return "long";
    case "float":
      return "double";
    case "boolean":
      return "bool";
    case "null":
    case "any":
    case "union":
      return "object?";
    case "array":
      return `List<${csharpType(node.item).replace(/\?$/, "")}>`;
    case "nullable": {
      const inner = csharpType(node.inner);
      return inner.endsWith("?") ? inner : `${inner}?`;
    }
    case "object":
      return node.name;
  }
}

function emitCSharp(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const objects: ObjectNode[] = [];
  collectObjects(root, objects);
  const lines: string[] = ["using System.Collections.Generic;", "using System.Text.Json.Serialization;", ""];
  const emitClass = (name: string, fields: FieldPlan[], isRoot: boolean) => {
    lines.push(`public class ${name}`, "{");
    for (const { field, ident } of fields) {
      if (ident !== field.name) lines.push(`    [JsonPropertyName(${JSON.stringify(field.name)})]`);
      let type = csharpType(field.type);
      if ((field.optional || optional) && !type.endsWith("?")) type = `${type}?`;
      lines.push(`    public ${type} ${ident} { get; set; }`);
    }
    lines.push("}", "");
    void isRoot;
  };
  for (const object of objects) {
    emitClass(object.name, fieldNames(object, "csharp", ctx), object === objects[0]);
  }
  if (root.kind !== "object") {
    lines.push(`public class ${rootName}`, "{", `    public ${csharpType(root)} Value { get; set; }`, "}");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function swiftType(node: TypeNode): string {
  switch (node.kind) {
    case "string":
      return "String";
    case "integer":
      return "Int";
    case "float":
      return "Double";
    case "boolean":
      return "Bool";
    case "null":
      return "AnyCodable?";
    case "any":
    case "union":
      return "AnyCodable";
    case "array":
      return `[${swiftType(node.item)}]`;
    case "nullable": {
      const inner = swiftType(node.inner);
      return inner.endsWith("?") ? inner : `${inner}?`;
    }
    case "object":
      return node.name;
  }
}

function emitSwift(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const objects: ObjectNode[] = [];
  collectObjects(root, objects);
  const lines: string[] = [];
  const serialized = JSON.stringify(root);
  if (serialized.includes('"union"') || serialized.includes('"any"') || serialized.includes('"null"')) {
    lines.push("struct AnyCodable: Codable {}", "");
    ctx.warnings.push("Swift output uses a placeholder AnyCodable for dynamic values; replace it with your decoding strategy.");
  }
  for (const object of objects) {
    lines.push(`struct ${object.name}: Codable {`);
    const fields = fieldNames(object, "swift", ctx);
    let hasRename = false;
    for (const { field, ident } of fields) {
      let type = swiftType(field.type);
      if ((field.optional || optional) && !type.endsWith("?")) type = `${type}?`;
      lines.push(`    let ${ident}: ${type}`);
      if (ident !== field.name) hasRename = true;
    }
    if (hasRename) {
      lines.push("", "    enum CodingKeys: String, CodingKey {");
      for (const { field, ident } of fields) {
        lines.push(ident === field.name ? `        case ${ident}` : `        case ${ident} = ${JSON.stringify(field.name)}`);
      }
      lines.push("    }");
    }
    lines.push("}", "");
  }
  if (root.kind !== "object") {
    lines.push(`typealias ${rootName} = ${swiftType(root)}`);
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function dartType(node: TypeNode): string {
  switch (node.kind) {
    case "string":
      return "String";
    case "integer":
      return "int";
    case "float":
      return "double";
    case "boolean":
      return "bool";
    case "null":
    case "any":
    case "union":
      return "dynamic";
    case "array":
      return `List<${dartType(node.item)}>`;
    case "nullable": {
      const inner = dartType(node.inner);
      return inner.endsWith("?") || inner === "dynamic" ? inner : `${inner}?`;
    }
    case "object":
      return node.name;
  }
}

function dartCast(node: TypeNode, expr: string): string {
  switch (node.kind) {
    case "string":
      return `${expr} as String`;
    case "integer":
      return `${expr} as int`;
    case "float":
      return `(${expr} as num).toDouble()`;
    case "boolean":
      return `${expr} as bool`;
    case "null":
    case "any":
    case "union":
      return expr;
    case "nullable":
      return `${expr} == null ? null : ${dartCast(node.inner, expr)}`;
    case "array":
      return `(${expr} as List<dynamic>).map((item) => ${dartCast(node.item, "item")}).toList()`;
    case "object":
      return `${node.name}.fromJson(${expr} as Map<String, dynamic>)`;
  }
}

function emitDart(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const objects: ObjectNode[] = [];
  collectObjects(root, objects);
  const blocks: string[] = [];
  for (const object of objects) {
    const fields = fieldNames(object, "dart", ctx);
    const lines: string[] = [`class ${object.name} {`];
    for (const { field, ident } of fields) {
      const type = dartType(field.type);
      const comment = ident !== field.name ? ` // json: ${field.name}` : "";
      lines.push(`  final ${type} ${ident};${comment}`);
    }
    lines.push("", `  ${object.name}({`);
    for (const { field, ident } of fields) {
      const isOptional = field.optional || optional;
      lines.push(isOptional ? `    this.${ident},` : `    required this.${ident},`);
    }
    lines.push("  });", "", `  factory ${object.name}.fromJson(Map<String, dynamic> json) {`);
    lines.push(`    return ${object.name}(`);
    for (const { field, ident } of fields) {
      const access = `json[${JSON.stringify(field.name)}]`;
      const isOptional = field.optional || optional;
      if (isOptional) {
        const inner = field.type.kind === "nullable" ? field.type.inner : field.type;
        lines.push(`      ${ident}: ${access} == null ? null : ${dartCast(inner, access)},`);
      } else {
        lines.push(`      ${ident}: ${dartCast(field.type, access)},`);
      }
    }
    lines.push("    );", "  }", "}", "");
    blocks.push(lines.join("\n"));
  }
  const serialized = JSON.stringify(root);
  if (serialized.includes('"union"') || serialized.includes('"any"')) {
    ctx.warnings.push("Dart output uses dynamic for heterogeneous or nullable values.");
  }
  if (root.kind !== "object") blocks.push(`typedef ${rootName} = ${dartType(root)};`);
  return `${blocks.join("\n").trimEnd()}\n`;
}

function emitRuby(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const objects: ObjectNode[] = [];
  collectObjects(root, objects);
  if (root.kind !== "object") {
    return `# frozen_string_literal: true\n\n${rootName} = nil # root value type: ${root.kind}\n`;
  }
  const blocks: string[] = ["# frozen_string_literal: true"];
  for (const object of objects) {
    const fields = fieldNames(object, "ruby", ctx);
    blocks.push("", `class ${object.name}`);
    if (fields.length === 0) {
      blocks.push("end");
      continue;
    }
    blocks.push(`  attr_accessor ${fields.map(({ ident }) => `:${ident}`).join(", ")}`, "");
    blocks.push("  def initialize(args = {})");
    for (const { field, ident } of fields) {
      blocks.push(`    # json: ${field.name}`);
      blocks.push(`    @${ident} = args[${JSON.stringify(field.name)}]`);
      if (!field.optional && !optional) blocks.push(`    @${ident} = args[:${ident}] if @${ident}.nil?`);
    }
    blocks.push("  end", "end");
  }
  return `${blocks.join("\n").trimEnd()}\n`;
}

function emitPhp(root: TypeNode, rootName: string, ctx: Context, optional: boolean): string {
  const objects: ObjectNode[] = [];
  collectObjects(root, objects);
  if (root.kind !== "object") {
    return `<?php\n\n// ${rootName} root value type: ${root.kind}\n$${camelField(rootName)} = $data[${JSON.stringify(rootName)}] ?? null;\n`;
  }
  const lines: string[] = ["<?php", ""];
  for (const object of objects) {
    const fields = fieldNames(object, "php", ctx);
    lines.push(`class ${object.name}`, "{");
    for (const { field, ident } of fields) {
      lines.push(`    /** json: ${field.name} */`);
      lines.push(`    public $${ident};`);
    }
    lines.push("", "    public function __construct(array $data = [])", "    {");
    for (const { field, ident } of fields) {
      lines.push(`        $this->${ident} = $data[${JSON.stringify(field.name)}] ?? null;`);
    }
    lines.push("    }", "}", "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function generateTypes(value: unknown, options: GenerateTypesOptions): TypegenResult {
  if (!options || !TYPE_TARGETS.includes(options.target)) {
    return { code: "", warnings: [`Unsupported type target: ${String(options?.target)}`] };
  }
  const requestedRoot = options.rootName?.trim() || "Root";
  const sanitized = sanitizeTypeName(requestedRoot, "Root");
  const ctx: Context = { objects: [], usedNames: new Map(), warnings: [], rootName: sanitized.name };
  if (options.rootName !== undefined && sanitized.changed) {
    ctx.warnings.push(
      `Root name "${options.rootName}" is not a valid identifier; using "${sanitized.name}".`
    );
  }
  const rootName = sanitized.name;
  const root = inferMerged([value], rootName, ctx, true, true);
  const optional = !!options.optional;
  let code = "";
  switch (options.target) {
    case "typescript":
      code = emitTypeScript(root, rootName, ctx, optional);
      break;
    case "go":
      code = emitGo(root, rootName, ctx, optional);
      break;
    case "rust":
      code = emitRust(root, rootName, ctx, optional);
      break;
    case "python":
      code = emitPython(root, rootName, ctx, optional);
      break;
    case "java":
      code = emitJava(root, rootName, ctx, optional);
      break;
    case "kotlin":
      code = emitKotlin(root, rootName, ctx, optional);
      break;
    case "csharp":
      code = emitCSharp(root, rootName, ctx, optional);
      break;
    case "swift":
      code = emitSwift(root, rootName, ctx, optional);
      break;
    case "dart":
      code = emitDart(root, rootName, ctx, optional);
      break;
    case "ruby":
      code = emitRuby(root, rootName, ctx, optional);
      break;
    case "php":
      code = emitPhp(root, rootName, ctx, optional);
      break;
  }
  if (value === null || typeof value !== "object") {
    ctx.warnings.push(`Root value is ${value === null ? "null" : typeof value}; generated a type alias.`);
  }
  return { code, warnings: [...new Set(ctx.warnings)] };
}
